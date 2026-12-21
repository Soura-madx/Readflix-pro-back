const express = require('express');
const Branch = require('../models/Branch');
const Seat = require('../models/Seat');
const { withTransaction } = require('../config/db');
const asyncHandler = require('../middleware/asyncHandler');
const { requireTenantAuth, requireOwnerOnly } = require('../middleware/auth');

const router = express.Router();
router.use(requireTenantAuth);

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const branches = await Branch.findByLibrary(
      req.libraryId,
      req.user.role === 'staff' ? req.user.branch_ids : null
    );
    res.json({ branches });
  })
);

router.post(
  '/',
  requireOwnerOnly,
  asyncHandler(async (req, res) => {
    if (!req.library.features?.multi_branch) {
      return res.status(403).json({ message: 'Multi-branch feature is not enabled on your plan' });
    }
    const { name, address = '', phone = '', total_seats = 30, max_non_reserved = 20 } = req.body;
    if (!name) return res.status(400).json({ message: 'Branch name is required' });

    const seatCount = Math.max(1, Math.min(500, Number(total_seats) || 30));

    const branch = await withTransaction(async (conn) => {
      const created = await Branch.create(
        {
          library_id: req.libraryId,
          name,
          address,
          phone,
          total_seats: seatCount,
          max_non_reserved: Number(max_non_reserved) || 20,
          is_default: false,
        },
        conn
      );

      const seatDocs = Array.from({ length: seatCount }, (_, idx) => ({
        library_id: req.libraryId,
        branch_id: created.id,
        seat_number: idx + 1,
      }));
      await Seat.insertMany(seatDocs, conn);
      return created;
    });

    res.status(201).json({ branch });
  })
);

module.exports = router;
