const express = require('express');
const Seat = require('../models/Seat');
const Student = require('../models/Student');
const Branch = require('../models/Branch');
const { withTransaction } = require('../config/db');
const asyncHandler = require('../middleware/asyncHandler');
const { requireTenantAuth, requirePermission } = require('../middleware/auth');
const { buildSeatState } = require('../utils/seatLogic');
const { expiryInfo } = require('../utils/dates');
const { isValidId } = require('../utils/sql');

const router = express.Router();
router.use(requireTenantAuth);

async function resolveBranchId(req) {
  const requested = req.query.branch_id || req.body.branch_id;
  if (requested && isValidId(requested)) return String(requested);
  const def = await Branch.findDefault(req.libraryId);
  return def ? def.id : null;
}

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const branchId = await resolveBranchId(req);
    const filter = req.query.filter || 'all';
    if (!branchId) {
      return res.json({
        seats: [],
        non_reserved_students: [],
        summary: {
          total_seats: 0,
          active_students: 0,
          reserved_students: 0,
          non_reserved_count: 0,
          expiring_or_due: 0,
          demo_count: 0,
          pending_count: pendingCount
        },
      });
    }

    const [seats, activeStudents] = await Promise.all([
      Seat.findByBranch(req.libraryId, branchId),
      Student.find({ library_id: req.libraryId, branch_id: branchId, status: 'occupying' })
    ]);

    const bySeat = new Map();
    const allNonReserved = [];

    for (const st of activeStudents) {
      const info = expiryInfo(st.expiry_date);
      if (st.seat_type === 'non_reserved' || !st.seat_id) {
        allNonReserved.push({ ...st, ...info });
      } else {
        const k = String(st.seat_id);
        if (!bySeat.has(k)) bySeat.set(k, []);
        bySeat.get(k).push(st);
      }
    }

    let seatStates = seats.map((s) => buildSeatState(s, bySeat.get(String(s._id)) || []));
    let filteredNonReserved = [...allNonReserved];

    if (filter === 'available') {
      seatStates = seatStates.filter((s) => !s.is_fully_occupied);
    } else if (filter === 'expiring') {
      seatStates = seatStates.filter((s) => s.students.some((x) => x.color_status === 'expiring'));
      filteredNonReserved = filteredNonReserved.filter((x) => x.color_status === 'expiring');
    } else if (filter === 'expired') {
      seatStates = seatStates.filter((s) => s.students.some((x) => x.color_status === 'expired'));
      filteredNonReserved = filteredNonReserved.filter((x) => x.color_status === 'expired');
    } else if (filter === 'demo') {
      seatStates = seatStates.filter((s) => s.students.some((x) => x.is_demo));
      filteredNonReserved = filteredNonReserved.filter((x) => x.is_demo);
    } else if (filter === 'pending') {
  seatStates = seatStates.filter((s) => s.students.some((x) => x.status === 'pending'));
  filteredNonReserved = filteredNonReserved.filter((x) => x.status === 'pending');
}

    const expiringOrDue = activeStudents.filter((s) => {
      const { color_status } = expiryInfo(s.expiry_date);
      return color_status === 'expiring' || color_status === 'expired';
    }).length;
   const pendingCount = activeStudents.filter((s) => s.status === 'pending').length;
const demoCount = activeStudents.filter((s) => s.is_demo).length;

    res.json({
      seats: seatStates,
      non_reserved_students: filteredNonReserved,
      summary: {
        total_seats: seats.length,
        active_students: activeStudents.length,
        reserved_students: activeStudents.length - allNonReserved.length,
        non_reserved_count: allNonReserved.length,
        expiring_or_due: expiringOrDue,
        demo_count: demoCount,
      },
    });
  })
);

// Increase or decrease total seats for a branch safely
router.put(
  '/total',
  requirePermission('can_manage_seats'),
  asyncHandler(async (req, res) => {
    const branchId = await resolveBranchId(req);
    if (!branchId) return res.status(404).json({ message: 'Branch not found' });

    const target = Math.max(1, Math.min(500, Math.floor(Number(req.body.total_seats || 0))));
    if (!target) return res.status(400).json({ message: 'Valid total_seats is required' });

    const existing = await Seat.findByBranch(req.libraryId, branchId);
    const currentCount = existing.length;

    if (target > currentCount) {
      const startNum = (existing[currentCount - 1]?.seat_number || 0) + 1;
      const toAdd = target - currentCount;
      const docs = Array.from({ length: toAdd }, (_, i) => ({
        library_id: req.libraryId,
        branch_id: branchId,
        seat_number: startNum + i,
      }));
      await withTransaction(async (conn) => {
        await Seat.insertMany(docs, conn);
        await Branch.updateTotalSeats(branchId, target, conn);
      });
    } else if (target < currentCount) {
      const toRemove = existing.slice(target);
      const removeIds = toRemove.map((s) => s.id);
      const occupied = await Student.countActiveBySeatIds(removeIds);
      if (occupied > 0) {
        return res.status(400).json({
          message: `Cannot decrease to ${target}: ${occupied} active student(s) are sitting on seats above #${target}. Vacate them first.`,
        });
      }
      await withTransaction(async (conn) => {
        await Seat.deleteByIds(removeIds, conn);
        await Branch.updateTotalSeats(branchId, target, conn);
      });
    } else {
      await Branch.updateTotalSeats(branchId, target);
    }

    res.json({ total_seats: target });
  })
);

// Backward-compatible add seats endpoint
router.post(
  '/add',
  requirePermission('can_manage_seats'),
  asyncHandler(async (req, res) => {
    const branchId = await resolveBranchId(req);
    if (!branchId) return res.status(404).json({ message: 'Branch not found' });

    const count = Math.max(1, Math.min(200, Math.floor(Number(req.body.count || 1))));
    const result = await withTransaction(async (conn) => {
      const last = await Seat.findLastByBranch(branchId, conn);
      const startNum = (last?.seat_number || 0) + 1;
      const docs = Array.from({ length: count }, (_, i) => ({
        library_id: req.libraryId,
        branch_id: branchId,
        seat_number: startNum + i,
      }));
      await Seat.insertMany(docs, conn);
      await Branch.incrementTotalSeats(branchId, count, conn);
      return { added: count, last_seat_number: startNum + count - 1 };
    });

    res.status(201).json(result);
  })
);

module.exports = router;
