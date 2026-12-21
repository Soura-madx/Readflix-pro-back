const express = require('express');
const bcrypt = require('bcryptjs');
const SuperAdmin = require('../models/SuperAdmin');
const Library = require('../models/Library');
const Staff = require('../models/Staff');
const Branch = require('../models/Branch');
const asyncHandler = require('../middleware/asyncHandler');
const { signToken, requireTenantAuth } = require('../middleware/auth');

const router = express.Router();

// Super Admin Login
router.post(
  '/superadmin/login',
  asyncHandler(async (req, res) => {
    const { email, password } = req.body;
    const admin = await SuperAdmin.findByEmail(email, { includePassword: true });
    if (!admin || !(await bcrypt.compare(password || '', admin.password_hash))) {
      return res.status(401).json({ message: 'Invalid Super Admin credentials' });
    }
    const token = signToken({ id: admin.id, role: 'superadmin' });
    res.json({
      token,
      user: { id: admin.id, _id: admin._id, name: admin.name, email: admin.email, role: 'superadmin' },
    });
  })
);

// Unified Owner + Staff Login (phone or email)
router.post(
  '/login',
  asyncHandler(async (req, res) => {
    const { identifier, password } = req.body;
    const idClean = String(identifier || '').trim();
    if (!idClean) {
      return res.status(400).json({ message: 'Phone or email is required' });
    }

    // 1. Check Owner (Library)
    const lib = await Library.findByIdentifier(idClean, { includePassword: true });
    if (lib) {
      if (!lib.is_active) {
        return res.status(403).json({ message: 'Account disabled by Super Admin' });
      }
      const ok = await bcrypt.compare(password || '', lib.password_hash);
      if (!ok) return res.status(401).json({ message: 'Wrong password' });

      const branches = await Branch.findByLibrary(lib.id);
      const token = signToken({ id: lib.id, library_id: lib.id, role: 'owner' });

      const safeLib = { ...lib };
      delete safeLib.password_hash;

      return res.json({
        token,
        user: {
          id: lib.id,
          _id: lib._id,
          role: 'owner',
          name: lib.owner_name,
          phone: lib.phone,
          is_full_access: true,
          permissions: { ...Staff.FULL_PERMISSIONS },
        },
        library: safeLib,
        branches,
      });
    }

    // 2. Check Staff
    const staff = await Staff.findByIdentifier(idClean, { includePassword: true });
    if (!staff) return res.status(401).json({ message: 'Account not found' });
    if (!staff.is_active) return res.status(403).json({ message: 'Staff account is disabled' });

    const staffLib = await Library.findById(staff.library_id);
    if (!staffLib || !staffLib.is_active) {
      return res.status(403).json({ message: 'Organization is inactive' });
    }
    if (!staffLib.features?.staff_enabled) {
      return res.status(403).json({ message: 'Staff access is not enabled for this organization' });
    }

    const ok = await bcrypt.compare(password || '', staff.password_hash);
    if (!ok) return res.status(401).json({ message: 'Wrong password' });

    const branches = await Branch.findByLibrary(staffLib.id, staff.branch_ids);
    const token = signToken({ id: staff.id, library_id: staffLib.id, role: 'staff' });

    res.json({
      token,
      user: {
        id: staff.id,
        _id: staff._id,
        role: 'staff',
        name: staff.name,
        phone: staff.phone,
        is_full_access: Boolean(staff.is_full_access),
        permissions: staff.is_full_access ? { ...Staff.FULL_PERMISSIONS } : staff.permissions,
      },
      library: staffLib,
      branches,
    });
  })
);

// Session hydrate
router.get(
  '/me',
  requireTenantAuth,
  asyncHandler(async (req, res) => {
    const branches = await Branch.findByLibrary(
      req.libraryId,
      req.user.role === 'staff' ? req.user.branch_ids : null
    );
    res.json({ user: req.user, library: req.library, branches });
  })
);

module.exports = router;
