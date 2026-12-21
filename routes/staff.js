const express = require('express');
const bcrypt = require('bcryptjs');
const Staff = require('../models/Staff');
const asyncHandler = require('../middleware/asyncHandler');
const { requireTenantAuth, requireOwnerOnly } = require('../middleware/auth');
const { isValidId } = require('../utils/sql');

const router = express.Router();
router.use(requireTenantAuth, requireOwnerOnly);

router.use((req, res, next) => {
  if (!req.library.features?.staff_enabled) {
    return res.status(403).json({ message: 'Staff feature is not enabled for this organization' });
  }
  next();
});

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const staff = await Staff.findByLibrary(req.libraryId);
    res.json({ staff });
  })
);

router.post(
  '/',
  asyncHandler(async (req, res) => {
    const {
      name,
      phone,
      email = '',
      password,
      branch_ids = [],
      is_full_access = false,
      permissions = {},
    } = req.body;
    if (!name || !phone || !password) {
      return res.status(400).json({ message: 'Name, phone, and password are required' });
    }
    const cleanPhone = String(phone).trim();
    const exists = await Staff.findByPhone(cleanPhone);
    if (exists) {
      return res.status(400).json({ message: 'Phone already in use by another staff member' });
    }

    const password_hash = await bcrypt.hash(password, 10);
    const member = await Staff.create({
      library_id: req.libraryId,
      name,
      phone: cleanPhone,
      email,
      password_hash,
      branch_ids: Array.isArray(branch_ids) ? branch_ids : [],
      is_full_access: Boolean(is_full_access),
      permissions,
    });

    res.status(201).json({ staff: member });
  })
);

router.put(
  '/:id',
  asyncHandler(async (req, res) => {
    if (!isValidId(req.params.id)) {
      return res.status(400).json({ message: 'Invalid staff ID' });
    }
    const member = await Staff.findByIdAndLibrary(req.params.id, req.libraryId);
    if (!member) return res.status(404).json({ message: 'Staff not found' });

    const { name, is_active, branch_ids, is_full_access, permissions, password } = req.body;
    const patch = {};
    if (name !== undefined) patch.name = name;
    if (typeof is_active === 'boolean') patch.is_active = is_active;
    if (Array.isArray(branch_ids)) patch.branch_ids = branch_ids;
    if (typeof is_full_access === 'boolean') patch.is_full_access = is_full_access;
    if (permissions) patch.permissions = { ...member.permissions, ...permissions };
    if (password) patch.password_hash = await bcrypt.hash(password, 10);

    const updated = await Staff.updateById(member.id, req.libraryId, patch);
    res.json({ staff: updated });
  })
);

router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    if (!isValidId(req.params.id)) {
      return res.status(400).json({ message: 'Invalid staff ID' });
    }
    await Staff.deleteByIdAndLibrary(req.params.id, req.libraryId);
    res.json({ ok: true });
  })
);

module.exports = router;
