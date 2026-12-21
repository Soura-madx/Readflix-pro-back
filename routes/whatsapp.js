const express = require('express');
const asyncHandler = require('../middleware/asyncHandler');
const { requireTenantAuth, requirePermission } = require('../middleware/auth');
const {
  startWhatsAppBot,
  disconnectWhatsAppBot,
  getWhatsAppStatus,
} = require('../utils/whatsappBot');
const { runRemindersForLibrary } = require('../jobs/dailyReminder');

const router = express.Router();
router.use(requireTenantAuth);

function ensureWaAllowed(req, res, next) {
  const f = req.library.features || {};
  if (!f.whatsapp_automation && !f.whatsapp_bulk_only) {
    return res.status(403).json({ message: 'WhatsApp feature is not enabled on your plan' });
  }
  next();
}

router.use(ensureWaAllowed);

router.get('/status', (req, res) => {
  res.json(getWhatsAppStatus(req.libraryId));
});

router.post(
  '/connect',
  requirePermission('can_edit_settings'),
  asyncHandler(async (req, res) => {
    startWhatsAppBot(req.libraryId, Boolean(req.body.fresh));
    res.json(getWhatsAppStatus(req.libraryId));
  })
);

router.post(
  '/disconnect',
  requirePermission('can_edit_settings'),
  asyncHandler(async (req, res) => {
    await disconnectWhatsAppBot(req.libraryId);
    res.json(getWhatsAppStatus(req.libraryId));
  })
);

// One-Tap Bulk Reminder for all Due / Expired students
router.post(
  '/bulk-remind',
  requirePermission('can_send_bulk_wa'),
  asyncHandler(async (req, res) => {
    const st = getWhatsAppStatus(req.libraryId);
    if (st.status !== 'connected') {
      return res.status(400).json({ message: 'WhatsApp is not connected. Please scan QR in Settings first.' });
    }
    const force = Boolean(req.body.force);
    console.log(`[WA-BULK] lib="${req.library.name}" | branch=${req.body.branch_id || 'ALL'} | force=${force}`);
    const result = await runRemindersForLibrary(req.library, req.body.branch_id || null, {
      force,
      source: 'bulk-btn',
    });
    res.json(result);
  })
);

module.exports = router;
