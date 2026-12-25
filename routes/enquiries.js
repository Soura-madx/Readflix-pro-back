const express = require('express');
const Enquiry = require('../models/Enquiry');
const Branch = require('../models/Branch');
const asyncHandler = require('../middleware/asyncHandler');
const { requireTenantAuth, requirePermission } = require('../middleware/auth');
const { isValidId } = require('../utils/sql');

const router = express.Router();
router.use(requireTenantAuth);

function cleanPhone10(raw) {
  return String(raw || '').replace(/\D/g, '').slice(-10);
}

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const { branch_id, status = 'all', q = '' } = req.query;
    const enquiries = await Enquiry.find({
      library_id: req.libraryId,
      branch_id,
      status,
      q,
    });
    res.json({ enquiries });
  })
);

router.post(
  '/',
  requirePermission('can_assign_student'),
  asyncHandler(async (req, res) => {
    const {
      branch_id,
      name,
      phone,
      email = '',
      preferred_slot = '',
      source = 'walk_in',
      notes = '',
    } = req.body;

    const cleanName = String(name || '').trim();
    const safePhone = cleanPhone10(phone);
    if (!cleanName || safePhone.length !== 10) {
      return res.status(400).json({ message: 'Valid name and 10-digit phone number are required' });
    }

    let branchId = branch_id && isValidId(branch_id) ? String(branch_id) : null;
    if (!branchId) {
      const def = await Branch.findDefault(req.libraryId);
      branchId = def?.id || null;
    }
    if (!branchId) {
      return res.status(400).json({ message: 'No branch found for this organization' });
    }

    const enquiry = await Enquiry.create({
      library_id: req.libraryId,
      branch_id: branchId,
      name: cleanName,
      phone: safePhone,
      email,
      preferred_slot,
      source,
      notes,
    });

    res.status(201).json({ enquiry });
  })
);

router.put(
  '/:id',
  requirePermission('can_assign_student'),
  asyncHandler(async (req, res) => {
    if (!isValidId(req.params.id)) {
      return res.status(400).json({ message: 'Invalid enquiry ID' });
    }
    const existing = await Enquiry.findByIdAndLibrary(req.params.id, req.libraryId);
    if (!existing) return res.status(404).json({ message: 'Enquiry not found' });

    const patch = {};
    if (req.body.name !== undefined) patch.name = req.body.name;
    if (req.body.phone !== undefined) {
      const p = cleanPhone10(req.body.phone);
      if (p.length !== 10) return res.status(400).json({ message: 'Invalid 10-digit phone' });
      patch.phone = p;
    }
    if (req.body.email !== undefined) patch.email = req.body.email;
    if (req.body.preferred_slot !== undefined) patch.preferred_slot = req.body.preferred_slot;
    if (req.body.source !== undefined) patch.source = req.body.source;
    if (req.body.notes !== undefined) patch.notes = req.body.notes;
    if (['open', 'converted', 'closed'].includes(req.body.status)) patch.status = req.body.status;
    if (req.body.converted_student_id !== undefined) {
      patch.converted_student_id = req.body.converted_student_id;
    }

    const updated = await Enquiry.updateById(existing.id, req.libraryId, patch);
    res.json({ enquiry: updated });
  })
);

// Public Instagram/bio lead endpoint (no auth required)
router.post('/public', async (req, res) => {
  try {
    const { name, phone, libraryName, city } = req.body;
    if (!name || !phone) {
      return res.status(400).json({ message: 'Name and phone are required' });
    }
    console.log('[PUBLIC-ENQUIRY]', { name, phone, libraryName, city });
    // TODO: Apne Enquiry model / MySQL table ke schema ke hisaab se insert query yahan lagao
    return res.status(201).json({ ok: true });
  } catch (err) {
    console.error('[PUBLIC-ENQUIRY ERROR]', err);
    return res.status(500).json({ message: 'Failed to save enquiry' });
  }
});

module.exports = router;