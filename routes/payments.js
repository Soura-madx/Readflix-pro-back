const express = require('express');
const Payment = require('../models/Payment');
const asyncHandler = require('../middleware/asyncHandler');
const { requireTenantAuth, requirePermission } = require('../middleware/auth');

const router = express.Router();
router.use(requireTenantAuth, requirePermission('can_view_payments'));

router.get(
  '/report',
  asyncHandler(async (req, res) => {
    const { month, branch_id } = req.query;
    let startDate = null;
    let endDate = null;

    if (month && /^\d{4}-\d{2}$/.test(month)) {
      const [y, m] = month.split('-').map(Number);
      if (m >= 1 && m <= 12) {
        startDate = new Date(`${month}-01T00:00:00+05:30`);
        const nextY = m === 12 ? y + 1 : y;
        const nextM = m === 12 ? 1 : m + 1;
        endDate = new Date(`${nextY}-${String(nextM).padStart(2, '0')}-01T00:00:00+05:30`);
      }
    }

    const payments = await Payment.findReport({
      library_id: req.libraryId,
      branch_id,
      startDate,
      endDate,
    });

    const total_revenue = payments.reduce((acc, p) => acc + Number(p.amount || 0), 0);
    const new_admissions = payments
      .filter((p) => p.type === 'join' || p.type === 'reopen')
      .reduce((a, p) => a + Number(p.amount || 0), 0);
    const renewals = payments
      .filter((p) => p.type === 'renew')
      .reduce((a, p) => a + Number(p.amount || 0), 0);
    const late_fines = payments.reduce((a, p) => a + Number(p.late_fee || 0), 0);

    const cash = payments
      .filter((p) => p.payment_mode === 'Cash')
      .reduce((a, p) => a + Number(p.amount || 0), 0);
    const upi = payments
      .filter((p) => p.payment_mode === 'UPI')
      .reduce((a, p) => a + Number(p.amount || 0), 0);
    const bank = payments
      .filter((p) => p.payment_mode === 'Bank')
      .reduce((a, p) => a + Number(p.amount || 0), 0);

    res.json({
      total_revenue,
      new_admissions,
      renewals,
      late_fines,
      cash,
      upi,
      bank,
      count: payments.length,
      payments,
    });
  })
);

module.exports = router;
