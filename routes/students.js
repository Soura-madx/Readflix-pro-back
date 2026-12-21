const express = require('express');
const Student = require('../models/Student');
const Seat = require('../models/Seat');
const Branch = require('../models/Branch');
const Payment = require('../models/Payment');
const asyncHandler = require('../middleware/asyncHandler');
const { requireTenantAuth, requirePermission } = require('../middleware/auth');
const { buildSeatState, hasSlotConflict } = require('../utils/seatLogic');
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
  const dur = Number(student.duration_hours || 12);
  if (dur >= 24) return '24h Full Day';
  return `${formatHourShort(student.start_hour)}–${formatHourShort(Number(student.start_hour || 0) + dur)} (${dur}h)`;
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
    const enriched = students.map((s) => ({ ...s, ...expiryInfo(s.expiry_date) }));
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
      student: { ...student, ...expiryInfo(student.expiry_date) },
      branch,
      payments,
      total_paid: payments.reduce((sum, p) => sum + Number(p.amount || 0), 0),
    });
  })
);

// Assign new student (Reserved or Non-Reserved) with months, offers & optional registration fee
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
      plan_months = 1,
      fee_amount = 0,
      registration_fee = 0,
      offer_label = '',
      discount_amount = 0,
      payment_mode = 'Cash',
      is_demo = false,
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

    const safeDur = Math.max(1, Math.min(24, Math.floor(Number(duration_hours) || 12)));
    const safeStart = safeDur >= 24 ? 0 : ((Math.floor(Number(start_hour) || 0) % 24) + 24) % 24;
    const safeMonths = Math.max(1, Math.min(24, Math.floor(Number(plan_months) || 1)));
    const safeFee = Math.max(0, Number(fee_amount) || 0);
    const safeRegFee = Math.max(0, Number(registration_fee) || 0);
    const safeMode = sanitizeMode(payment_mode);
    const cleanOffer = String(offer_label || '').trim().slice(0, 100);
    const cleanDiscount = Math.max(0, Number(discount_amount) || 0);

    let branchId = branch_id && isValidId(branch_id) ? String(branch_id) : null;
    let seatDoc = null;

    if (seat_type === 'reserved') {
      if (!isValidId(seat_id)) {
        return res.status(400).json({ message: 'Please select a valid seat' });
      }
      seatDoc = await Seat.findByIdAndLibrary(seat_id, req.libraryId);
      if (!seatDoc) return res.status(404).json({ message: 'Seat not found' });
      branchId = seatDoc.branch_id;

      const existing = await Student.findBySeatActive(seatDoc.id);
      if (hasSlotConflict(existing, safeStart, safeDur)) {
        return res.status(400).json({ message: 'Selected time slot overlaps with an existing student' });
      }
    } else if (!branchId) {
      const def = await Branch.findDefault(req.libraryId);
      branchId = def?.id || null;
    }

    if (!branchId) {
      return res.status(400).json({ message: 'No branch found for this organization' });
    }

    const student = await Student.create({
      library_id: req.libraryId,
      branch_id: branchId,
      seat_type,
      seat_id: seatDoc ? seatDoc.id : null,
      seat_number: seatDoc ? seatDoc.seat_number : null,
      name: cleanName,
      phone: safePhone,
      email: String(email || '').trim(),
      notes: String(notes || '').trim(),
      start_hour: safeStart,
      duration_hours: safeDur,
      plan_months: safeMonths,
      fee_amount: safeFee,
      is_demo: Boolean(is_demo),
      join_date: join_date ? new Date(join_date) : new Date(),
      expiry_date: expiry_date ? new Date(expiry_date) : new Date(),
      status: 'active',
    });

    const totalCollected = safeFee + safeRegFee;
    const noteParts = [];
    if (cleanOffer) {
      noteParts.push(
        cleanDiscount > 0 ? `Offer: ${cleanOffer} (-₹${cleanDiscount})` : `Offer: ${cleanOffer}`
      );
    }
    if (safeRegFee > 0) {
      noteParts.push(`Reg Fee: ₹${safeRegFee}`);
    }
    if (is_demo && totalCollected > 0) {
      noteParts.push('Demo');
    }

    const receipt_no = generateReceiptNo();
    if (totalCollected > 0) {
      await Payment.create({
        library_id: req.libraryId,
        branch_id: branchId,
        student_id: student.id,
        receipt_no,
        student_name: student.name,
        student_phone: student.phone,
        seat_type,
        seat_number: student.seat_number,
        join_date: student.join_date,
        expiry_date: student.expiry_date,
        type: 'join',
        amount: totalCollected,
        payment_mode: safeMode,
        months: safeMonths,
        note: noteParts.join(' · '),
        collected_by: req.user.name,
      });
    }

    const receipt_sent = await trySendReceipt({
      library: req.library,
      branchId,
      student,
      amount: totalCollected,
      paymentMode: safeMode,
      type: 'join',
      receiptNo: receipt_no,
      months: safeMonths,
      offerLabel: cleanOffer,
      discountAmount: cleanDiscount,
      shiftSummary: formatShiftSummary(student),
    });

    let updatedSeat = null;
    if (seatDoc) {
      const allActive = await Student.findBySeatActive(seatDoc.id);
      updatedSeat = buildSeatState(seatDoc, allActive);
    }

    res.status(201).json({
      student: { ...student, ...expiryInfo(student.expiry_date) },
      seat: updatedSeat,
      receipt_sent,
      receipt_no,
    });
  })
);

// Edit student essential profile fields (name, phone, email, notes)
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

    // Keep historical payment receipts in sync for search & WhatsApp links
    await Payment.updateStudentSnapshot(updated.id, req.libraryId, {
      name: updated.name,
      phone: updated.phone,
    });

    let updatedSeat = null;
    if (updated.seat_id && updated.status === 'active') {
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

router.post(
  '/:id/renew',
  requirePermission('can_renew_fee'),
  asyncHandler(async (req, res) => {
    if (!isValidId(req.params.id)) {
      return res.status(400).json({ message: 'Invalid student ID' });
    }
    const student = await Student.findByIdAndLibrary(req.params.id, req.libraryId);
    if (!student) return res.status(404).json({ message: 'Student not found' });
    if (student.status !== 'active') {
      return res.status(400).json({ message: 'Student is vacated. Please reopen the record instead.' });
    }

    const {
      months = 1,
      amount = 0,
      late_fee = 0,
      payment_mode = 'Cash',
      offer_label = '',
      discount_amount = 0,
      seat_type,
      seat_id,
      start_hour,
      duration_hours,
    } = req.body;

    const safeMonths = Math.floor(Number(months));
    if (!Number.isFinite(safeMonths) || safeMonths < 1 || safeMonths > 24) {
      return res.status(400).json({ message: 'Renewal duration must be between 1 and 24 months' });
    }

    const safeAmount = Number(amount);
    const safeLateFee = Number(late_fee);
    if (!Number.isFinite(safeAmount) || safeAmount < 0) {
      return res.status(400).json({ message: 'Renewal fee must be 0 or greater' });
    }
    if (!Number.isFinite(safeLateFee) || safeLateFee < 0) {
      return res.status(400).json({ message: 'Late fee must be 0 or greater' });
    }

    const safeMode = sanitizeMode(payment_mode);
    const cleanOffer = String(offer_label || '').trim().slice(0, 100);
    const cleanDiscount = Math.max(0, Number(discount_amount) || 0);

    const oldSeatId = student.seat_id ? String(student.seat_id) : null;
    const oldSeatType = student.seat_type || 'reserved';
    const oldSeatNumber = student.seat_number;
    const oldDuration = Number(student.duration_hours || 12);
    const oldStart = Number(student.start_hour || 0);

    const hasShiftUpdate =
      seat_type !== undefined ||
      seat_id !== undefined ||
      start_hour !== undefined ||
      duration_hours !== undefined;

    let shiftChanged = false;
    let shiftNote = '';
    const patch = {};

    if (hasShiftUpdate) {
      const nextType = seat_type || oldSeatType;
      if (nextType !== 'reserved' && nextType !== 'non_reserved') {
        return res.status(400).json({ message: 'Invalid seat type' });
      }

      const rawDur = duration_hours !== undefined ? Number(duration_hours) : oldDuration;
      if (!Number.isFinite(rawDur) || rawDur < 1 || rawDur > 24) {
        return res.status(400).json({ message: 'Shift duration must be between 1 and 24 hours' });
      }
      const nextDur = Math.floor(rawDur);

      const rawStart = start_hour !== undefined ? Number(start_hour) : oldStart;
      if (!Number.isFinite(rawStart)) {
        return res.status(400).json({ message: 'Invalid shift start hour' });
      }
      const nextStart = nextDur >= 24 ? 0 : ((Math.floor(rawStart) % 24) + 24) % 24;

      if (nextType === 'non_reserved') {
        if (!req.library.features?.reserve_non_reserve) {
          return res.status(403).json({ message: 'Non-reserved seat mode is not enabled on this plan' });
        }
        patch.seat_type = 'non_reserved';
        patch.seat_id = null;
        patch.seat_number = null;
        patch.start_hour = 0;
        patch.duration_hours = nextDur;
      } else {
        const targetSeatId = seat_id || student.seat_id;
        if (!isValidId(targetSeatId)) {
          return res.status(400).json({ message: 'Please select a valid seat' });
        }
        const seatDoc = await Seat.findByIdAndLibrary(targetSeatId, req.libraryId);
        if (!seatDoc) {
          return res.status(404).json({ message: 'Selected seat not found' });
        }

        const existing = await Student.findBySeatActive(seatDoc.id);
        if (hasSlotConflict(existing, nextStart, nextDur, student.id)) {
          return res.status(400).json({
            message: 'Selected seat/time slot overlaps with another student',
          });
        }

        patch.seat_type = 'reserved';
        patch.seat_id = seatDoc.id;
        patch.seat_number = seatDoc.seat_number;
        patch.branch_id = seatDoc.branch_id;
        patch.start_hour = nextStart;
        patch.duration_hours = nextDur;
      }

      const nextTypeEff = patch.seat_type;
      const nextSeatIdEff = patch.seat_id ? String(patch.seat_id) : null;
      const nextSeatNumEff = patch.seat_number;
      const nextDurEff = patch.duration_hours;
      const nextStartEff = patch.start_hour;

      const parts = [];
      if (oldSeatType !== nextTypeEff) {
        parts.push(
          nextTypeEff === 'non_reserved'
            ? 'Reserved → Non-Reserved'
            : `Non-Reserved → Seat #${nextSeatNumEff}`
        );
      } else if (oldSeatId !== nextSeatIdEff && nextTypeEff === 'reserved') {
        parts.push(`Seat #${oldSeatNumber ?? '-'} → #${nextSeatNumEff}`);
      }
      if (oldDuration !== nextDurEff || oldStart !== nextStartEff) {
        parts.push(
          `Shift: ${formatShiftSummary({ duration_hours: oldDuration, start_hour: oldStart })} → ${formatShiftSummary({ duration_hours: nextDurEff, start_hour: nextStartEff })}`
        );
      }
      if (parts.length > 0) {
        shiftChanged = true;
        shiftNote = parts.join(', ');
      }
    }

    const baseDate =
      student.expiry_date && new Date(student.expiry_date) > new Date()
        ? new Date(student.expiry_date)
        : new Date();
    baseDate.setMonth(baseDate.getMonth() + safeMonths);

    patch.expiry_date = baseDate;
    patch.is_demo = false;
    patch.plan_months = safeMonths;
    patch.fee_amount = safeAmount;
    patch.last_reminded_date = '';

    const updated = await Student.updateById(student.id, req.libraryId, patch);

    const noteParts = [];
    if (cleanOffer) {
      noteParts.push(
        cleanDiscount > 0 ? `Offer: ${cleanOffer} (-₹${cleanDiscount})` : `Offer: ${cleanOffer}`
      );
    }
    if (shiftNote) {
      noteParts.push(shiftNote);
    }

    const receipt_no = generateReceiptNo();
    if (safeAmount > 0 || safeLateFee > 0) {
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
        type: 'renew',
        amount: safeAmount,
        late_fee: safeLateFee,
        payment_mode: safeMode,
        months: safeMonths,
        note: noteParts.join(' · '),
        collected_by: req.user.name,
      });
    }

    const receipt_sent = await trySendReceipt({
      library: req.library,
      branchId: updated.branch_id,
      student: updated,
      amount: safeAmount,
      lateFee: safeLateFee,
      paymentMode: safeMode,
      type: 'renew',
      receiptNo: receipt_no,
      months: safeMonths,
      offerLabel: cleanOffer,
      discountAmount: cleanDiscount,
      shiftSummary: shiftChanged ? formatShiftSummary(updated) : '',
    });

    let updatedSeat = null;
    if (updated.seat_id) {
      const seatDoc = await Seat.findById(updated.seat_id);
      const allActive = await Student.findBySeatActive(updated.seat_id);
      if (seatDoc) updatedSeat = buildSeatState(seatDoc, allActive);
    }

    let oldUpdatedSeat = null;
    if (oldSeatId && oldSeatId !== String(updated.seat_id || '')) {
      const prevSeatDoc = await Seat.findById(oldSeatId);
      const prevActive = await Student.findBySeatActive(oldSeatId);
      if (prevSeatDoc) oldUpdatedSeat = buildSeatState(prevSeatDoc, prevActive);
    }

    res.json({
      student: { ...updated, ...expiryInfo(updated.expiry_date) },
      seat: updatedSeat,
      old_seat: oldUpdatedSeat,
      receipt_sent,
      receipt_no,
    });
  })
);

// Change Shift / Seat (Shift Badlo) — supports time slot, seat transfer, and Reserved ↔ Non-Reserved
router.post(
  '/:id/change-shift',
  requirePermission('can_assign_student'),
  asyncHandler(async (req, res) => {
    if (!isValidId(req.params.id)) {
      return res.status(400).json({ message: 'Invalid student ID' });
    }
    const student = await Student.findByIdAndLibrary(req.params.id, req.libraryId);
    if (!student) return res.status(404).json({ message: 'Student not found' });
    if (student.status !== 'active') {
      return res.status(400).json({ message: 'Cannot change shift of a vacated student' });
    }

    const {
      seat_type,
      seat_id,
      start_hour,
      duration_hours,
      fee_amount,
      extra_amount = 0,
      payment_mode = 'Cash',
    } = req.body;

    const oldSeatId = student.seat_id ? String(student.seat_id) : null;
    const oldSeatType = student.seat_type || 'reserved';
    const oldSeatNumber = student.seat_number;
    const oldDuration = Number(student.duration_hours || 12);
    const oldStart = Number(student.start_hour || 0);

    const nextType = seat_type || oldSeatType;
    if (nextType !== 'reserved' && nextType !== 'non_reserved') {
      return res.status(400).json({ message: 'Invalid seat type' });
    }

    const rawDur = duration_hours !== undefined ? Number(duration_hours) : oldDuration;
    if (!Number.isFinite(rawDur) || rawDur < 1 || rawDur > 24) {
      return res.status(400).json({ message: 'Shift duration must be between 1 and 24 hours' });
    }
    const nextDur = Math.floor(rawDur);

    const rawStart = start_hour !== undefined ? Number(start_hour) : oldStart;
    if (!Number.isFinite(rawStart)) {
      return res.status(400).json({ message: 'Invalid start hour' });
    }
    const nextStart = nextDur >= 24 ? 0 : ((Math.floor(rawStart) % 24) + 24) % 24;

    const safeExtra = Number(extra_amount) || 0;
    if (safeExtra < 0) {
      return res.status(400).json({ message: 'Extra fee cannot be negative' });
    }
    const safeMode = sanitizeMode(payment_mode);

    const patch = {};
    if (nextType === 'non_reserved') {
      if (!req.library.features?.reserve_non_reserve) {
        return res.status(403).json({ message: 'Non-reserved seat mode is not enabled on this plan' });
      }
      patch.seat_type = 'non_reserved';
      patch.seat_id = null;
      patch.seat_number = null;
      patch.start_hour = 0;
      patch.duration_hours = nextDur;
    } else {
      const targetSeatId = seat_id || student.seat_id;
      if (!isValidId(targetSeatId)) {
        return res.status(400).json({ message: 'Please select a valid seat' });
      }
      const seatDoc = await Seat.findByIdAndLibrary(targetSeatId, req.libraryId);
      if (!seatDoc) {
        return res.status(404).json({ message: 'Selected seat not found' });
      }

      const existing = await Student.findBySeatActive(seatDoc.id);
      if (hasSlotConflict(existing, nextStart, nextDur, student.id)) {
        return res.status(400).json({
          message: 'Selected seat/time slot overlaps with another student',
        });
      }

      patch.seat_type = 'reserved';
      patch.seat_id = seatDoc.id;
      patch.seat_number = seatDoc.seat_number;
      patch.branch_id = seatDoc.branch_id;
      patch.start_hour = nextStart;
      patch.duration_hours = nextDur;
    }

    if (fee_amount !== undefined && Number.isFinite(Number(fee_amount)) && Number(fee_amount) >= 0) {
      patch.fee_amount = Number(fee_amount);
    }

    const updated = await Student.updateById(student.id, req.libraryId, patch);

    const newSeatId = updated.seat_id ? String(updated.seat_id) : null;
    const parts = [];
    if (oldSeatType !== updated.seat_type) {
      parts.push(
        updated.seat_type === 'non_reserved'
          ? 'Reserved → Non-Reserved'
          : `Non-Reserved → Seat #${updated.seat_number}`
      );
    } else if (oldSeatId !== newSeatId && updated.seat_type === 'reserved') {
      parts.push(`Seat #${oldSeatNumber ?? '-'} → #${updated.seat_number}`);
    }
    if (oldDuration !== updated.duration_hours || oldStart !== updated.start_hour) {
      parts.push(
        `Shift: ${formatShiftSummary({ duration_hours: oldDuration, start_hour: oldStart })} → ${formatShiftSummary(updated)}`
      );
    }
    const shiftNote = parts.join(', ') || `Shift updated to ${formatShiftSummary(updated)}`;

    const receipt_no = generateReceiptNo();
    let receipt_sent = false;
    if (safeExtra > 0) {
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
        amount: safeExtra,
        payment_mode: safeMode,
        note: shiftNote,
        collected_by: req.user.name,
      });

      receipt_sent = await trySendReceipt({
        library: req.library,
        branchId: updated.branch_id,
        student: updated,
        amount: safeExtra,
        paymentMode: safeMode,
        type: 'shift_extra',
        receiptNo: receipt_no,
        shiftSummary: formatShiftSummary(updated),
      });
    }

    let updatedSeat = null;
    if (updated.seat_id) {
      const seatDoc = await Seat.findById(updated.seat_id);
      const allActive = await Student.findBySeatActive(updated.seat_id);
      if (seatDoc) updatedSeat = buildSeatState(seatDoc, allActive);
    }

    let oldUpdatedSeat = null;
    if (oldSeatId && oldSeatId !== newSeatId) {
      const prevSeatDoc = await Seat.findById(oldSeatId);
      const prevActive = await Student.findBySeatActive(oldSeatId);
      if (prevSeatDoc) oldUpdatedSeat = buildSeatState(prevSeatDoc, prevActive);
    }

    res.json({
      student: { ...updated, ...expiryInfo(updated.expiry_date) },
      seat: updatedSeat,
      old_seat: oldUpdatedSeat,
      receipt_sent,
      receipt_no: safeExtra > 0 ? receipt_no : '',
    });
  })
);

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

router.post(
  '/:id/reopen',
  requirePermission('can_reopen_student'),
  asyncHandler(async (req, res) => {
    if (!isValidId(req.params.id)) {
      return res.status(400).json({ message: 'Invalid student ID' });
    }
    const student = await Student.findByIdAndLibrary(req.params.id, req.libraryId);
    if (!student) return res.status(404).json({ message: 'Student not found' });
    if (student.status === 'active') {
      return res.status(400).json({ message: 'Student is already active' });
    }

    const {
      branch_id,
      seat_type = student.seat_type || 'reserved',
      seat_id,
      start_hour = student.start_hour,
      duration_hours = student.duration_hours,
      plan_months = 1,
      fee_amount = student.fee_amount,
      payment_mode = 'Cash',
      join_date,
      expiry_date,
    } = req.body;

    const safeMode = sanitizeMode(payment_mode);
    let seatDoc = null;
    let targetBranchId = branch_id && isValidId(branch_id) ? String(branch_id) : student.branch_id;

    if (seat_type === 'reserved') {
      if (!isValidId(seat_id)) {
        return res.status(400).json({ message: 'Please select an available seat to reopen' });
      }
      seatDoc = await Seat.findByIdAndLibrary(seat_id, req.libraryId);
      if (!seatDoc) {
        return res.status(404).json({ message: 'Please select an available seat to reopen' });
      }
      targetBranchId = seatDoc.branch_id;

      const existing = await Student.findBySeatActive(seatDoc.id);
      if (hasSlotConflict(existing, Number(start_hour), Number(duration_hours))) {
        return res.status(400).json({ message: 'Selected seat/time slot is already occupied' });
      }
    }

    const updated = await Student.updateById(student.id, req.libraryId, {
      branch_id: targetBranchId,
      seat_type,
      seat_id: seatDoc ? seatDoc.id : null,
      seat_number: seatDoc ? seatDoc.seat_number : null,
      start_hour: Number(duration_hours) >= 24 ? 0 : Number(start_hour),
      duration_hours: Number(duration_hours),
      plan_months: Number(plan_months),
      fee_amount: Number(fee_amount),
      join_date: join_date ? new Date(join_date) : new Date(),
      expiry_date: expiry_date ? new Date(expiry_date) : new Date(),
      status: 'active',
      vacated_at: null,
      is_demo: false,
      last_reminded_date: '',
      reopen_count: Number(student.reopen_count || 0) + 1,
    });

    const receipt_no = generateReceiptNo();
    if (Number(fee_amount) > 0) {
      await Payment.create({
        library_id: req.libraryId,
        branch_id: targetBranchId,
        student_id: updated.id,
        receipt_no,
        student_name: updated.name,
        student_phone: updated.phone,
        seat_type,
        seat_number: updated.seat_number,
        join_date: updated.join_date,
        expiry_date: updated.expiry_date,
        type: 'reopen',
        amount: Number(fee_amount),
        payment_mode: safeMode,
        months: Number(plan_months),
        note: `Re-joined (#${updated.reopen_count})`,
        collected_by: req.user.name,
      });
    }

    const receipt_sent = await trySendReceipt({
      library: req.library,
      branchId: targetBranchId,
      student: updated,
      amount: fee_amount,
      paymentMode: safeMode,
      type: 'reopen',
      receiptNo: receipt_no,
      months: Number(plan_months),
    });

    res.json({
      student: { ...updated, ...expiryInfo(updated.expiry_date) },
      receipt_sent,
      receipt_no,
    });
  })
);

module.exports = router;
