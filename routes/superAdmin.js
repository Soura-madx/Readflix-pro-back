const express = require('express');
const bcrypt = require('bcryptjs');
const Library = require('../models/Library');
const Branch = require('../models/Branch');
const Seat = require('../models/Seat');
const { withTransaction } = require('../config/db');
const asyncHandler = require('../middleware/asyncHandler');
const { requireSuperAdmin } = require('../middleware/auth');
const { isValidId } = require('../utils/sql');

const router = express.Router();
router.use(requireSuperAdmin);

router.get(
  '/libraries',
  asyncHandler(async (req, res) => {
    const [libraries, countMap] = await Promise.all([
      Library.findAll(),
      Branch.countByLibraryMap(),
    ]);
    res.json({
      libraries: libraries.map((l) => ({
        ...l,
        business_types: l.business_types?.length ? l.business_types : [l.business_type || 'library'],
        branch_count: countMap.get(String(l._id)) || 0,
      })),
    });
  })
);

router.post(
  '/libraries',
  asyncHandler(async (req, res) => {
    const {
      name,
      owner_name,
      phone,
      email,
      password,
      total_seats = 30,
      business_type = 'library',
      business_types,
      features = {},
    } = req.body;

    if (!name || !owner_name || !phone || !password) {
      return res.status(400).json({ message: 'Name, owner name, phone, and password are required' });
    }

    const cleanPhone = String(phone).trim();
    const exists = await Library.findByPhone(cleanPhone);
    if (exists) return res.status(400).json({ message: 'Phone already registered' });

    const types = Array.isArray(business_types) && business_types.length
      ? [...new Set(business_types)]
      : [business_type || 'library'];

    const password_hash = await bcrypt.hash(password, 10);
    const waAuto = Boolean(features.whatsapp_automation);
    const seatCount = Math.max(1, Math.min(500, Number(total_seats) || 30));

    const { library, branch } = await withTransaction(async (conn) => {
      const createdLib = await Library.create(
        {
          name,
          owner_name,
          phone: cleanPhone,
          email,
          password_hash,
          business_type: types[0],
          business_types: types,
          features: {
            multi_branch: Boolean(features.multi_branch),
            reserve_non_reserve: Boolean(features.reserve_non_reserve),
            whatsapp_automation: waAuto,
            whatsapp_bulk_only: waAuto ? true : Boolean(features.whatsapp_bulk_only),
            staff_enabled: Boolean(features.staff_enabled),
          },
        },
        conn
      );

      const createdBranch = await Branch.create(
        {
          library_id: createdLib.id,
          name: 'Main Branch',
          total_seats: seatCount,
          is_default: true,
        },
        conn
      );

      const seatDocs = Array.from({ length: seatCount }, (_, idx) => ({
        library_id: createdLib.id,
        branch_id: createdBranch.id,
        seat_number: idx + 1,
      }));
      await Seat.insertMany(seatDocs, conn);

      return { library: createdLib, branch: createdBranch };
    });

    res.status(201).json({ library, default_branch: branch });
  })
);

router.put(
  '/libraries/:id',
  asyncHandler(async (req, res) => {
    if (!isValidId(req.params.id)) {
      return res.status(400).json({ message: 'Invalid organization ID' });
    }
    const lib = await Library.findById(req.params.id);
    if (!lib) return res.status(404).json({ message: 'Organization not found' });

    const { is_active, business_type, business_types, features } = req.body;
    const patch = {};

    if (typeof is_active === 'boolean') patch.is_active = is_active;
    if (Array.isArray(business_types) && business_types.length) {
      const uniqueTypes = [...new Set(business_types)];
      patch.business_types = uniqueTypes;
      patch.business_type = uniqueTypes[0];
    } else if (business_type) {
      patch.business_type = business_type;
      patch.business_types = [business_type];
    }
    if (features) {
      const waAuto = Boolean(features.whatsapp_automation);
      patch.features = {
        multi_branch: Boolean(features.multi_branch),
        reserve_non_reserve: Boolean(features.reserve_non_reserve),
        whatsapp_automation: waAuto,
        whatsapp_bulk_only: waAuto ? true : Boolean(features.whatsapp_bulk_only),
        staff_enabled: Boolean(features.staff_enabled),
      };
    }

    const updated = await Library.updateById(lib.id, patch);
    res.json({ library: updated });
  })
);

module.exports = router;
