const express = require('express');
const db = require('../config/db');
const Student = require('../models/Student');
const Seat = require('../models/Seat');
const Branch = require('../models/Branch');
const Payment = require('../models/Payment');
const asyncHandler = require('../middleware/asyncHandler');
const { requireTenantAuth, requirePermission } = require('../middleware/auth');
const { buildSeatState, hasSlotConflict, normalizeShiftBlocks } = require('../utils/seatLogic');
const { expiryInfo } = require('../utils/dates');
const { buildReceiptMessage, generateReceiptNo } = require('../utils/messageTemplates');
const { sendWhatsAppMessage } = require('../utils/whatsappBot');
const { isValidId } = require('../utils/sql');

const router = express.Router();
router.use(requireTenantAuth);

const VALID_MODES = ['Cash', 'UPI', 'Bank'];

function sanitizeMode(mode) {
  return VALID_MODES.includes(mode) ? mode : 'Cash';
}

function buildPaymentParts(payment_splits, fallbackMode, totalAmount) {
  const total = Math.max(0, Math.round(Number(totalAmount) || 0));
  if (Array.isArray(payment_splits) && payment_splits.length > 0 && total > 0) {
    const clean = payment_splits
      .map((s) => ({
        mode: sanitizeMode(s?.mode),
        amount: Math.max(0, Math.round(Number(s?.amount) || 0)),
      }))
      .filter((s) => s.amount > 0);

    const sum = clean.reduce((acc, s) => acc + s.amount, 0);
    if (clean.length >= 2 && sum === total) {
      return {
        parts: clean,
        receiptModeLabel: clean.map((s) => `${s.mode} ₹${s.amount}`).join(' + '),
      };
    }
    throw Object.assign(
      new Error(`Split payment must have at least 2 modes and total ₹${total} (got ₹${sum}).`),
      { status: 400 }
    );
  }

  const mode = sanitizeMode(fallbackMode);
  return {
    parts: [{ mode, amount: total }],
    receiptModeLabel: mode,
  };
}

async function createSplitPayments({
  payment_splits,
  fallbackMode,
  totalAmount,
  lateFee = 0,
  receiptNo,
  basePayload,
}) {
  const { parts, receiptModeLabel } = buildPaymentParts(payment_splits, fallbackMode, totalAmount);
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    await Payment.create({
      ...basePayload,
      receipt_no: parts.length > 1 ? `${receiptNo}-${i + 1}` : receiptNo,
      amount: part.amount,
      ...(lateFee > 0 || i === 0 ? { late_fee: i === 0 ? lateFee : 0 } : {}),
      payment_mode: part.mode,
    });
  }
  return receiptModeLabel;
}

function cleanPhone10(raw) {
  return String(raw || '').replace(/\D/g, '').slice(-10);
}

function formatHourShort(h) {
  const hr = ((Number(h) % 24) + 24) % 24;
  if (hr === 0) return '12 AM';
  if (hr === 12) return '12 PM';
  return hr < 12 ? `${hr} AM` : `${hr - 12} PM`;
}

function formatShiftSummary(student) {
  const blocks =
    Array.isArray(student.shift_blocks) && student.shift_blocks.length > 0
      ? student.shift_blocks
      : [{ start_hour: student.start_hour, duration_hours: student.duration_hours || 12 }];

  const totalDur = blocks.reduce((s, b) => s + Number(b.duration_hours || 0), 0);
  if (totalDur >= 24) return '24h Full Day';

  const parts = blocks.map(
    (b) =>
      `${formatHourShort(b.start_hour)}–${formatHourShort(
        Number(b.start_hour || 0) + Number(b.duration_hours || 0)
      )}`
  );
  return `${parts.join(', ')} (${totalDur}h)`;
}

function parsePhysicalSeatNumber(body, fallbackSeatDoc) {
  const raw =
    body.physical_seat_number !== undefined && body.physical_seat_number !== ''
      ? body.physical_seat_number
      : body.seat_number;

  if (raw !== undefined && raw !== null && raw !== '') {
    const num = Number(raw);
    if (!Number.isInteger(num) || num < 1 || num > 9999) {
      throw Object.assign(new Error('Invalid physical seat_number'), { status: 400 });
    }
    return num;
  }
  return fallbackSeatDoc ? Number(fallbackSeatDoc.seat_number) : null;
}

async function trySendReceipt({
  library,
  branchId,
  student,
  amount,
  lateFee = 0,
  paymentMode,
  type,
  receiptNo,
  months = 1,
  offerLabel = '',
  discountAmount = 0,
  shiftSummary = '',
}) {
  if (
    !library.features?.whatsapp_automation ||
    !library.auto_receipt_wa ||
    (Number(amount) <= 0 && Number(lateFee) <= 0)
  ) {
    return false;
  }
  try {
    const branch = await Branch.findById(branchId);
    const msg = buildReceiptMessage({
      library,
      branch,
      student,
      amount,
      lateFee,
      paymentMode,
      type,
      receiptNo,
      months,
      offerLabel,
      discountAmount,
      shiftSummary,
    });
    const r = await sendWhatsAppMessage(library.id, student.phone, msg);
    return Boolean(r.sent);
  } catch (err) {
    console.error('[ReceiptWA] Failed to send receipt:', err.message);
    return false;
  }
}

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const { branch_id, status, q = '', seat_type } = req.query;
    const students = await Student.find({
      library_id: req.libraryId,
      branch_id,
      status,
      seat_type,
      q,
    });
    const enriched = students.map((s) => ({
      ...s,
      ...expiryInfo(s.expiry_date),
      shift_summary: formatShiftSummary(s),
    }));
    res.json({ students: enriched });
  })
);

router.get(
  '/:id/details',
  asyncHandler(async (req, res) => {
    if (!isValidId(req.params.id)) {
      return res.status(400).json({ message: 'Invalid student ID' });
    }
    const student = await Student.findByIdAndLibrary(req.params.id, req.libraryId);
    if (!student) return res.status(404).json({ message: 'Student not found' });

    const [payments, branch] = await Promise.all([
      Payment.findByStudent(student.id, req.libraryId),
      Branch.findById(student.branch_id),
    ]);

    res.json({
      student: {
        ...student,
        ...expiryInfo(student.expiry_date),
        shift_summary: formatShiftSummary(student),
      },
      branch,
      payments,
      total_paid: payments.reduce((sum, p) => sum + Number(p.amount || 0), 0),
    });
  })
);

// Assign new student (seat_id locks quota 1..10, seat_number stores physical seat e.g. 39)
router.post(
  '/',
  requirePermission('can_assign_student'),
  asyncHandler(async (req, res) => {
    const {
      branch_id,
      seat_type = 'reserved',
      seat_id,
      name,
      phone,
      email = '',
      notes = '',
      start_hour = 0,
      duration_hours = 12,
      shift_blocks = null,
      plan_months = 1,
      fee_amount = 0,
      registration_fee = 0,
      offer_label = '',
      discount_amount = 0,
      payment_mode = 'Cash',
      payment_splits = null,
      is_demo = false,
      admission_mode = 'paid', // 'paid' | 'pending'
      pending_days = 0,
      join_date,
      expiry_date,
    } = req.body;

    const cleanName = String(name || '').trim();
    const safePhone = cleanPhone10(phone);
    if (!cleanName || safePhone.length !== 10) {
      return res.status(400).json({ message: 'Valid name and 10-digit phone number are required' });
    }

    if (seat_type === 'non_reserved' && !req.library.features?.reserve_non_reserve) {
      return res.status(403).json({ message: 'Non-reserved seat mode is not enabled on this plan' });
    }

    const isOwner = req.user.role === 'owner';
    const isPending = !isOwner || admission_mode === 'pending';
    const shift = normalizeShiftBlocks(shift_blocks, start_hour, duration_hours);
    const safeMonths = Math.max(1, Math.min(24, Math.floor(Number(plan_months) || 1)));
    const safeFee = Math.max(0, Number(fee_amount) || 0);
    const safeRegFee = Math.max(0, Number(registration_fee) || 0);
    const safeMode = sanitizeMode(payment_mode);
    const cleanOffer = String(offer_label || '').trim().slice(0, 100);
    const cleanDiscount = Math.max(0, Number(discount_amount) || 0);
    const totalCollected = safeFee + safeRegFee;

    // Validate split payment before creating student
    if (!isPending && totalCollected > 0 && Array.isArray(payment_splits) && payment_splits.length > 0) {
      buildPaymentParts(payment_splits, safeMode, totalCollected);
    }

    let branchId = branch_id && isValidId(branch_id) ? String(branch_id) : null;
    let seatDoc = null;
    let physicalSeatNumber = null;

    if (seat_type === 'reserved') {
      if (!seat_id || !isValidId(seat_id)) {
        return res.status(400).json({ message: 'Please select a reserved seat_id from the quota list' });
      }
      seatDoc = await Seat.findByIdAndLibrary(seat_id, req.libraryId);
      if (!seatDoc) {
        return res.status(404).json({ message: 'Reserved quota seat not found' });
      }
      branchId = seatDoc.branch_id;
      physicalSeatNumber = parsePhysicalSeatNumber(req.body, seatDoc);

      const quotaOccupants = await Student.findBySeatActive(seatDoc.id);
      if (hasSlotConflict(quotaOccupants, shift.start_hour, shift.duration_hours, null, shift.shift_blocks)) {
        return res.status(400).json({ message: 'Selected reserved quota slot overlaps with an existing student' });
      }

      if (physicalSeatNumber !== null) {
        const seatOccupants = await Student.findByBranchAndSeatNumberActive(branchId, physicalSeatNumber);
        if (hasSlotConflict(seatOccupants, shift.start_hour, shift.duration_hours, null, shift.shift_blocks)) {
          return res.status(400).json({
            message: `Seat #${physicalSeatNumber} overlaps with an existing student in this time slot`,
          });
        }
      }
    } else if (!branchId) {
      const def = await Branch.findDefault(req.libraryId);
      branchId = def?.id || null;
    }

    if (!branchId) {
      return res.status(400).json({ message: 'No branch found for this organization' });
    }

    const joinDt = join_date ? new Date(join_date) : new Date();
    const expDt = expiry_date ? new Date(expiry_date) : new Date(joinDt);

    const student = await Student.create({
      library_id: req.libraryId,
      branch_id: branchId,
      seat_type,
      seat_id: seatDoc ? seatDoc.id : null,
      seat_number: seat_type === 'reserved' ? physicalSeatNumber : null,
      name: cleanName,
      phone: safePhone,
      email: String(email || '').trim(),
      notes: String(notes || '').trim(),
      start_hour: shift.start_hour,
      duration_hours: shift.duration_hours,
      shift_blocks: shift.shift_blocks,
      plan_months: safeMonths,
      fee_amount: safeFee,
      is_demo: isPending ? false : (isOwner && !isPending && Boolean(is_demo)),
      join_date: joinDt,
      expiry_date: expDt,
      status: isPending ? 'pending' : 'active',
      payment_status: isPending ? 'pending' : 'paid',
      pending_started_at: isPending ? joinDt : null,
      pending_days: isPending ? Math.max(0, Math.floor(Number(pending_days) || 0)) : 0,
    });

    let receipt_no = '';
    let receipt_sent = false;

    if (!isPending && totalCollected > 0) {
      const noteParts = [];
      if (cleanOffer) {
        noteParts.push(
          cleanDiscount > 0 ? `Offer: ${cleanOffer} (-₹${cleanDiscount})` : `Offer: ${cleanOffer}`
        );
      }
      if (safeRegFee > 0) noteParts.push(`Reg Fee: ₹${safeRegFee}`);
      if (is_demo) noteParts.push('Demo');

      receipt_no = generateReceiptNo();
      const receiptModeLabel = await createSplitPayments({
        payment_splits,
        fallbackMode: safeMode,
        totalAmount: totalCollected,
        receiptNo: receipt_no,
        basePayload: {
          library_id: req.libraryId,
          branch_id: branchId,
          student_id: student.id,
          student_name: student.name,
          student_phone: student.phone,
          seat_type,
          seat_number: student.seat_number,
          join_date: student.join_date,
          expiry_date: student.expiry_date,
          type: 'join',
          months: safeMonths,
          note: noteParts.join(' · '),
          collected_by: req.user.name,
        },
      });

      receipt_sent = await trySendReceipt({
        library: req.library,
        branchId,
        student,
        amount: totalCollected,
        paymentMode: receiptModeLabel,
        type: 'join',
        receiptNo: receipt_no,
        months: safeMonths,
        offerLabel: cleanOffer,
        discountAmount: cleanDiscount,
        shiftSummary: formatShiftSummary(student),
      });
    }

    let updatedSeat = null;
    if (seatDoc) {
      const allActive = await Student.findBySeatActive(seatDoc.id);
      updatedSeat = buildSeatState(seatDoc, allActive);
    }

    res.status(201).json({
      student: {
        ...student,
        ...expiryInfo(student.expiry_date),
        shift_summary: formatShiftSummary(student),
      },
      seat: updatedSeat,
      receipt_sent,
      receipt_no,
    });
  })
);

// Owner approves pending student after receiving fee (join_date stays unchanged)
router.post(
  '/:id/approve-payment',
  requirePermission('can_renew_fee'),
  asyncHandler(async (req, res) => {
    if (req.user.role !== 'owner') {
      return res.status(403).json({ message: 'Only the owner can approve pending payments.' });
    }
    if (!isValidId(req.params.id)) {
      return res.status(400).json({ message: 'Invalid student ID' });
    }
    const student = await Student.findByIdAndLibrary(req.params.id, req.libraryId);
    if (!student) return res.status(404).json({ message: 'Student not found' });
    if (student.status !== 'pending') {
      return res.status(400).json({ message: 'Only pending students can be approved' });
    }

    const {
      plan_months = student.plan_months || 1,
      amount = student.fee_amount || 0,
      registration_fee = 0,
      offer_label = '',
      discount_amount = 0,
      payment_mode = 'Cash',
      payment_splits = null,
      expiry_date,
    } = req.body;

    const safeMonths = Math.max(1, Math.min(24, Math.floor(Number(plan_months) || 1)));
    const safeFee = Math.max(0, Number(amount) || 0);
    const safeRegFee = Math.max(0, Number(registration_fee) || 0);
    const totalCollected = safeFee + safeRegFee;
    const safeMode = sanitizeMode(payment_mode);

    if (totalCollected > 0 && Array.isArray(payment_splits) && payment_splits.length > 0) {
      buildPaymentParts(payment_splits, safeMode, totalCollected);
    }

    let nextExpiry = expiry_date ? new Date(expiry_date) : new Date(student.join_date);
    if (!expiry_date) {
      nextExpiry.setMonth(nextExpiry.getMonth() + safeMonths);
    }

    const updated = await Student.updateById(student.id, req.libraryId, {
      status: 'active',
      payment_status: 'paid',
      is_demo: false,
      plan_months: safeMonths,
      fee_amount: safeFee,
      expiry_date: nextExpiry,
      last_reminded_date: '',
    });

    const noteParts = ['Approved from pending'];
    if (offer_label) {
      noteParts.push(
        Number(discount_amount) > 0
          ? `Offer: ${offer_label} (-₹${Number(discount_amount)})`
          : `Offer: ${offer_label}`
      );
    }
    if (safeRegFee > 0) noteParts.push(`Reg Fee: ₹${safeRegFee}`);

    const receipt_no = generateReceiptNo();
    let receiptModeLabel = safeMode;
    if (totalCollected > 0) {
      receiptModeLabel = await createSplitPayments({
        payment_splits,
        fallbackMode: safeMode,
        totalAmount: totalCollected,
        receiptNo: receipt_no,
        basePayload: {
          library_id: req.libraryId,
          branch_id: updated.branch_id,
          student_id: updated.id,
          student_name: updated.name,
          student_phone: updated.phone,
          seat_type: updated.seat_type,
          seat_number: updated.seat_number,
          join_date: updated.join_date,
          expiry_date: updated.expiry_date,
          type: 'join',
          months: safeMonths,
          note: noteParts.join(' · '),
          collected_by: req.user.name,
        },
      });
    }

    const receipt_sent = await trySendReceipt({
      library: req.library,
      branchId: updated.branch_id,
      student: updated,
      amount: totalCollected,
      paymentMode: receiptModeLabel,
      type: 'join',
      receiptNo: receipt_no,
      months: safeMonths,
      offerLabel: offer_label,
      discountAmount: discount_amount,
      shiftSummary: formatShiftSummary(updated),
    });

    let updatedSeat = null;
    if (updated.seat_id) {
      const seatDoc = await Seat.findById(updated.seat_id);
      const allActive = await Student.findBySeatActive(updated.seat_id);
      if (seatDoc) updatedSeat = buildSeatState(seatDoc, allActive);
    }

    res.json({
      student: {
        ...updated,
        ...expiryInfo(updated.expiry_date),
        shift_summary: formatShiftSummary(updated),
      },
      seat: updatedSeat,
      receipt_sent,
      receipt_no,
    });
  })
);

// Edit student profile fields
router.put(
  '/:id',
  requirePermission('can_assign_student'),
  asyncHandler(async (req, res) => {
    if (!isValidId(req.params.id)) {
      return res.status(400).json({ message: 'Invalid student ID' });
    }
    const student = await Student.findByIdAndLibrary(req.params.id, req.libraryId);
    if (!student) return res.status(404).json({ message: 'Student not found' });

    const { name, phone, email, notes } = req.body;
    const patch = {};

    if (name !== undefined) {
      const cleanName = String(name).trim();
      if (!cleanName) return res.status(400).json({ message: 'Name cannot be empty' });
      patch.name = cleanName;
    }
    if (phone !== undefined) {
      const safePhone = cleanPhone10(phone);
      if (safePhone.length !== 10) {
        return res.status(400).json({ message: 'Enter a valid 10-digit WhatsApp phone number' });
      }
      patch.phone = safePhone;
    }
    if (email !== undefined) patch.email = String(email).trim();
    if (notes !== undefined) patch.notes = String(notes).trim();

    const updated = await Student.updateById(student.id, req.libraryId, patch);
    await Payment.updateStudentSnapshot(updated.id, req.libraryId, {
      name: updated.name,
      phone: updated.phone,
    });

    let updatedSeat = null;
    if (updated.seat_id && updated.status !== 'vacated') {
      const seatDoc = await Seat.findById(updated.seat_id);
      const allActive = await Student.findBySeatActive(updated.seat_id);
      if (seatDoc) updatedSeat = buildSeatState(seatDoc, allActive);
    }

    res.json({
      student: { ...updated, ...expiryInfo(updated.expiry_date) },
      seat: updatedSeat,
    });
  })
);

// Vacate student
router.post(
  '/:id/vacate',
  requirePermission('can_vacate_student'),
  asyncHandler(async (req, res) => {
    if (!isValidId(req.params.id)) {
      return res.status(400).json({ message: 'Invalid student ID' });
    }
    const student = await Student.findByIdAndLibrary(req.params.id, req.libraryId);
    if (!student) return res.status(404).json({ message: 'Student not found' });

    const oldSeatId = student.seat_id;
    const updated = await Student.updateById(student.id, req.libraryId, {
      status: 'vacated',
      vacated_at: new Date(),
    });

    let updatedSeat = null;
    if (oldSeatId) {
      const seatDoc = await Seat.findById(oldSeatId);
      const allActive = await Student.findBySeatActive(oldSeatId);
      if (seatDoc) updatedSeat = buildSeatState(seatDoc, allActive);
    }

    res.json({ student: updated, seat: updatedSeat });
  })
);

// Reopen = FRESH New Admission (supports paid or pending, split shift_blocks, split payments)
router.post(
  '/:id/reopen',
  requirePermission('can_reopen_student'),
  asyncHandler(async (req, res) => {
    if (!isValidId(req.params.id)) {
      return res.status(400).json({ message: 'Invalid student ID' });
    }
    const student = await Student.findByIdAndLibrary(req.params.id, req.libraryId);
    if (!student) return res.status(404).json({ message: 'Student not found' });
    if (student.status !== 'vacated') {
      return res.status(400).json({ message: 'Only vacated students can be reopened' });
    }

    const {
      branch_id,
      seat_type = 'reserved',
      seat_id,
      name,
      phone,
      email,
      notes,
      start_hour = 0,
      duration_hours = 12,
      shift_blocks = null,
      plan_months = 1,
      fee_amount = 0,
      registration_fee = 0,
      offer_label = '',
      discount_amount = 0,
      payment_mode = 'Cash',
      payment_splits = null,
      admission_mode = 'paid', // 'paid' | 'pending'
      pending_days = 0,
      join_date,
      expiry_date,
    } = req.body;

    const isOwner = req.user.role === 'owner';
    const isPending = !isOwner || admission_mode === 'pending';
    const shift = normalizeShiftBlocks(shift_blocks, start_hour, duration_hours);
    const safeMonths = Math.max(1, Math.min(24, Math.floor(Number(plan_months) || 1)));
    const safeFee = Math.max(0, Number(fee_amount) || 0);
    const safeRegFee = Math.max(0, Number(registration_fee) || 0);
    const totalCollected = safeFee + safeRegFee;
    const safeMode = sanitizeMode(payment_mode);

    if (!isPending && totalCollected > 0 && Array.isArray(payment_splits) && payment_splits.length > 0) {
      buildPaymentParts(payment_splits, safeMode, totalCollected);
    }

    let seatDoc = null;
    let physicalSeatNumber = null;
    let targetBranchId = branch_id && isValidId(branch_id) ? String(branch_id) : student.branch_id;

    if (seat_type === 'reserved') {
      if (!seat_id || !isValidId(seat_id)) {
        return res.status(400).json({ message: 'Please select a reserved seat_id from the quota list' });
      }
      seatDoc = await Seat.findByIdAndLibrary(seat_id, req.libraryId);
      if (!seatDoc) {
        return res.status(404).json({ message: 'Reserved quota seat not found' });
      }
      targetBranchId = seatDoc.branch_id;
      physicalSeatNumber = parsePhysicalSeatNumber(req.body, seatDoc);

      const quotaOccupants = await Student.findBySeatActive(seatDoc.id);
      if (hasSlotConflict(quotaOccupants, shift.start_hour, shift.duration_hours, student.id, shift.shift_blocks)) {
        return res.status(400).json({ message: 'Selected reserved quota slot is already occupied' });
      }

      if (physicalSeatNumber !== null) {
        const seatOccupants = await Student.findByBranchAndSeatNumberActive(targetBranchId, physicalSeatNumber);
        if (hasSlotConflict(seatOccupants, shift.start_hour, shift.duration_hours, student.id, shift.shift_blocks)) {
          return res.status(400).json({
            message: `Seat #${physicalSeatNumber} overlaps with an existing student in this time slot`,
          });
        }
      }
    }

    const joinDt = join_date ? new Date(join_date) : new Date();
    const expDt = expiry_date ? new Date(expiry_date) : new Date(joinDt);

    const updated = await Student.updateById(student.id, req.libraryId, {
      branch_id: targetBranchId,
      seat_type,
      seat_id: seatDoc ? seatDoc.id : null,
      seat_number: seat_type === 'reserved' ? physicalSeatNumber : null,
      name: name !== undefined ? String(name).trim() : student.name,
      phone: phone !== undefined ? cleanPhone10(phone) : student.phone,
      email: email !== undefined ? String(email).trim() : student.email,
      notes: notes !== undefined ? String(notes).trim() : student.notes,
      start_hour: shift.start_hour,
      duration_hours: shift.duration_hours,
      shift_blocks: shift.shift_blocks,
      plan_months: safeMonths,
      fee_amount: safeFee,
      join_date: joinDt,
      expiry_date: expDt,
      status: isPending ? 'pending' : 'active',
      payment_status: isPending ? 'pending' : 'paid',
      pending_started_at: isPending ? joinDt : null,
      pending_days: isPending ? Math.max(0, Math.floor(Number(pending_days) || 0)) : 0,
      vacated_at: null,
      is_demo: false,
      last_reminded_date: '',
      reopen_count: Number(student.reopen_count || 0) + 1,
    });

    let receipt_no = '';
    let receipt_sent = false;

    if (!isPending && totalCollected > 0) {
      receipt_no = generateReceiptNo();
      const noteParts = [`Re-joined (#${updated.reopen_count})`];
      if (offer_label) {
        noteParts.push(
          Number(discount_amount) > 0
            ? `Offer: ${offer_label} (-₹${Number(discount_amount)})`
            : `Offer: ${offer_label}`
        );
      }
      if (safeRegFee > 0) noteParts.push(`Reg Fee: ₹${safeRegFee}`);

      const receiptModeLabel = await createSplitPayments({
        payment_splits,
        fallbackMode: safeMode,
        totalAmount: totalCollected,
        receiptNo: receipt_no,
        basePayload: {
          library_id: req.libraryId,
          branch_id: targetBranchId,
          student_id: updated.id,
          student_name: updated.name,
          student_phone: updated.phone,
          seat_type,
          seat_number: updated.seat_number,
          join_date: updated.join_date,
          expiry_date: updated.expiry_date,
          type: 'reopen',
          months: safeMonths,
          note: noteParts.join(' · '),
          collected_by: req.user.name,
        },
      });

      receipt_sent = await trySendReceipt({
        library: req.library,
        branchId: targetBranchId,
        student: updated,
        amount: totalCollected,
        paymentMode: receiptModeLabel,
        type: 'reopen',
        receiptNo: receipt_no,
        months: safeMonths,
        offerLabel: offer_label,
        discountAmount: discount_amount,
        shiftSummary: formatShiftSummary(updated),
      });
    }

    res.json({
      student: {
        ...updated,
        ...expiryInfo(updated.expiry_date),
        shift_summary: formatShiftSummary(updated),
      },
      receipt_sent,
      receipt_no,
    });
  })
);

// Renew Membership (Owner -> active + paid; Staff -> moves to pending for Owner approval)
router.post(
  '/:id/renew',
  requirePermission('can_renew_fee'),
  asyncHandler(async (req, res) => {
    const isOwner = req.user.role === 'owner';
    if (!isValidId(req.params.id)) {
      return res.status(400).json({ message: 'Invalid student ID' });
    }
    const student = await Student.findByIdAndLibrary(req.params.id, req.libraryId);
    if (!student) return res.status(404).json({ message: 'Student not found' });
    if (student.status !== 'active') {
      return res.status(400).json({ message: 'Only active students can be renewed' });
    }

    const {
      months = 1,
      amount = student.fee_amount || 0,
      late_fee = 0,
      payment_mode = 'Cash',
      payment_splits = null,
      offer_label = '',
      discount_amount = 0,
      join_date = null,
      expiry_date = null,
    } = req.body;

    const safeMonths = Math.max(1, Math.min(24, Math.floor(Number(months) || 1)));
    const safeFee = Math.max(0, Number(amount) || 0);
    const safeLate = Math.max(0, Number(late_fee) || 0);
    const totalCollected = safeFee + safeLate;
    const safeMode = sanitizeMode(payment_mode);
    const cleanOffer = String(offer_label || '').trim().slice(0, 100);
    const cleanDiscount = Math.max(0, Number(discount_amount) || 0);

    if (isOwner && totalCollected > 0 && Array.isArray(payment_splits) && payment_splits.length > 0) {
      buildPaymentParts(payment_splits, safeMode, totalCollected);
    }

    const now = new Date();
    const customStart = join_date ? new Date(join_date) : null;
    const customExpiry = expiry_date ? new Date(expiry_date) : null;

    const baseDate =
      customStart && !Number.isNaN(customStart.getTime())
        ? customStart
        : student.expiry_date && new Date(student.expiry_date) > now
        ? new Date(student.expiry_date)
        : now;

    let nextExpiry;
    if (customExpiry && !Number.isNaN(customExpiry.getTime())) {
      nextExpiry = customExpiry;
    } else {
      nextExpiry = new Date(baseDate);
      nextExpiry.setMonth(nextExpiry.getMonth() + safeMonths);
    }

    const updated = await Student.updateById(student.id, req.libraryId, {
      plan_months: safeMonths,
      fee_amount: safeFee,
      expiry_date: nextExpiry,
      is_demo: false,
      last_reminded_date: '',
      ...(!isOwner
        ? {
            status: 'pending',
            payment_status: 'pending',
            pending_started_at: baseDate,
          }
        : {}),
    });

    const noteParts = [];
    if (cleanOffer) {
      noteParts.push(
        cleanDiscount > 0 ? `Offer: ${cleanOffer} (-₹${cleanDiscount})` : `Offer: ${cleanOffer}`
      );
    }
    if (safeLate > 0) noteParts.push(`Late Fine: ₹${safeLate}`);

    let receipt_no = '';
    let receipt_sent = false;

    if (isOwner && totalCollected > 0) {
      receipt_no = generateReceiptNo();
      const receiptModeLabel = await createSplitPayments({
        payment_splits,
        fallbackMode: safeMode,
        totalAmount: totalCollected,
        lateFee: safeLate,
        receiptNo: receipt_no,
        basePayload: {
          library_id: req.libraryId,
          branch_id: updated.branch_id,
          student_id: updated.id,
          student_name: updated.name,
          student_phone: updated.phone,
          seat_type: updated.seat_type,
          seat_number: updated.seat_number,
          join_date: baseDate,
          expiry_date: updated.expiry_date,
          type: 'renew',
          months: safeMonths,
          note: noteParts.join(' · '),
          collected_by: req.user.name,
        },
      });

      receipt_sent = await trySendReceipt({
        library: req.library,
        branchId: updated.branch_id,
        student: updated,
        amount: safeFee,
        lateFee: safeLate,
        paymentMode: receiptModeLabel,
        type: 'renew',
        receiptNo: receipt_no,
        months: safeMonths,
        offerLabel: cleanOffer,
        discountAmount: cleanDiscount,
        shiftSummary: formatShiftSummary(updated),
      });
    }

    let updatedSeat = null;
    if (updated.seat_id) {
      const seatDoc = await Seat.findById(updated.seat_id);
      const allActive = await Student.findBySeatActive(updated.seat_id);
      if (seatDoc) updatedSeat = buildSeatState(seatDoc, allActive);
    }

    res.json({
      student: {
        ...updated,
        ...expiryInfo(updated.expiry_date),
        shift_summary: formatShiftSummary(updated),
      },
      seat: updatedSeat,
      receipt_sent,
      receipt_no,
    });
  })
);

// Change / Split Shift Timing
router.post(
  '/:id/change-shift',
  requirePermission('can_assign_student'),
  asyncHandler(async (req, res) => {
    if (!isValidId(req.params.id)) {
      return res.status(400).json({ message: 'Invalid student ID' });
    }
    const student = await Student.findByIdAndLibrary(req.params.id, req.libraryId);
    if (!student) return res.status(404).json({ message: 'Student not found' });
    if (student.status === 'vacated') {
      return res.status(400).json({ message: 'Vacated student cannot change shift' });
    }

    const {
      seat_type = student.seat_type || 'reserved',
      seat_id = student.seat_id,
      start_hour = student.start_hour,
      duration_hours = student.duration_hours,
      shift_blocks = null,
      extra_amount = 0,
      payment_mode = 'Cash',
    } = req.body;

    const shift = normalizeShiftBlocks(shift_blocks, start_hour, duration_hours);
    const oldSeatId = student.seat_id;

    let seatDoc = null;
    let physicalSeatNumber = null;

    if (seat_type === 'reserved') {
      if (!seat_id || !isValidId(seat_id)) {
        return res.status(400).json({ message: 'Valid reserved seat_id is required' });
      }
      seatDoc = await Seat.findByIdAndLibrary(seat_id, req.libraryId);
      if (!seatDoc) return res.status(404).json({ message: 'Reserved seat not found' });

      physicalSeatNumber = parsePhysicalSeatNumber(req.body, seatDoc);

      const quotaOccupants = await Student.findBySeatActive(seatDoc.id);
      if (hasSlotConflict(quotaOccupants, shift.start_hour, shift.duration_hours, student.id, shift.shift_blocks)) {
        return res.status(400).json({ message: 'Selected shift overlaps with another student on this slot' });
      }

      if (physicalSeatNumber !== null) {
        const seatOccupants = await Student.findByBranchAndSeatNumberActive(seatDoc.branch_id, physicalSeatNumber);
        if (hasSlotConflict(seatOccupants, shift.start_hour, shift.duration_hours, student.id, shift.shift_blocks)) {
          return res.status(400).json({
            message: `Seat #${physicalSeatNumber} overlaps with another student in this time slot`,
          });
        }
      }
    }

    const updated = await Student.updateById(student.id, req.libraryId, {
      seat_type,
      seat_id: seatDoc ? seatDoc.id : null,
      seat_number: seat_type === 'reserved' ? physicalSeatNumber : null,
      start_hour: shift.start_hour,
      duration_hours: shift.duration_hours,
      shift_blocks: shift.shift_blocks,
    });

    const extraNum = Math.max(0, Number(extra_amount) || 0);
    const safeMode = sanitizeMode(payment_mode);
    let receipt_no = '';
    let receipt_sent = false;

    if (extraNum > 0) {
      receipt_no = generateReceiptNo();
      await Payment.create({
        library_id: req.libraryId,
        branch_id: updated.branch_id,
        student_id: updated.id,
        receipt_no,
        student_name: updated.name,
        student_phone: updated.phone,
        seat_type: updated.seat_type,
        seat_number: updated.seat_number,
        join_date: updated.join_date,
        expiry_date: updated.expiry_date,
        type: 'shift_extra',
        amount: extraNum,
        payment_mode: safeMode,
        months: 1,
        note: `Shift updated: ${formatShiftSummary(updated)}`,
        collected_by: req.user.name,
      });

      receipt_sent = await trySendReceipt({
        library: req.library,
        branchId: updated.branch_id,
        student: updated,
        amount: extraNum,
        paymentMode: safeMode,
        type: 'shift_extra',
        receiptNo: receipt_no,
        shiftSummary: formatShiftSummary(updated),
      });
    }

    let updatedSeat = null;
    if (updated.seat_id) {
      const sDoc = await Seat.findById(updated.seat_id);
      const allActive = await Student.findBySeatActive(updated.seat_id);
      if (sDoc) updatedSeat = buildSeatState(sDoc, allActive);
    }

    let oldSeat = null;
    if (oldSeatId && String(oldSeatId) !== String(updated.seat_id)) {
      const oDoc = await Seat.findById(oldSeatId);
      const oActive = await Student.findBySeatActive(oldSeatId);
      if (oDoc) oldSeat = buildSeatState(oDoc, oActive);
    }

    res.json({
      student: {
        ...updated,
        ...expiryInfo(updated.expiry_date),
        shift_summary: formatShiftSummary(updated),
      },
      seat: updatedSeat,
      old_seat: oldSeat,
      receipt_sent,
      receipt_no,
    });
  })
);

// Permanent delete student & their payment records (Owner only)
router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    if (req.user.role !== 'owner') {
      return res.status(403).json({ message: 'Only the owner can permanently delete a student.' });
    }
    if (!isValidId(req.params.id)) {
      return res.status(400).json({ message: 'Invalid student ID' });
    }
    const student = await Student.findByIdAndLibrary(req.params.id, req.libraryId);
    if (!student) return res.status(404).json({ message: 'Student not found' });

    const oldSeatId = student.seat_id;

    await db.execute(
      'DELETE FROM payments WHERE student_id = ? AND library_id = ?',
      [student.id, req.libraryId]
    );
    await db.execute(
      'DELETE FROM students WHERE id = ? AND library_id = ?',
      [student.id, req.libraryId]
    );

    let updatedSeat = null;
    if (oldSeatId) {
      const seatDoc = await Seat.findById(oldSeatId);
      const allActive = await Student.findBySeatActive(oldSeatId);
      if (seatDoc) updatedSeat = buildSeatState(seatDoc, allActive);
    }

    res.json({ ok: true, message: 'Student permanently deleted.', seat: updatedSeat });
  })
);

module.exports = router;
