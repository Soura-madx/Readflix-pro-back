const express = require('express');
const Payment = require('../models/Payment');
const { execute } = require('../config/db');
const { toMySqlDateTime } = require('../utils/sql');
const asyncHandler = require('../middleware/asyncHandler');
const { requireTenantAuth, requirePermission } = require('../middleware/auth');

const router = express.Router();
router.use(requireTenantAuth);

router.get(
  '/report',
  requirePermission('can_view_payments'),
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

// Edit payment history record (amount, months, mode, start/expiry date)
router.put(
  '/:id',
  requirePermission('can_renew_fee'),
  asyncHandler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ message: 'Invalid payment ID' });
    }

    const { amount, months, payment_mode, join_date, expiry_date } = req.body;
    const fields = [];
    const values = [];

    if (amount !== undefined) {
      fields.push('amount = ?');
      values.push(Math.max(0, Number(amount) || 0));
    }
    if (months !== undefined) {
      fields.push('months = ?');
      values.push(Math.max(1, Math.min(24, Math.floor(Number(months) || 1))));
    }
    if (payment_mode !== undefined) {
      const mode = ['Cash', 'UPI', 'Bank'].includes(payment_mode) ? payment_mode : 'Cash';
      fields.push('payment_mode = ?');
      values.push(mode);
    }
    if (join_date) {
      fields.push('join_date = ?');
      values.push(toMySqlDateTime(new Date(join_date)));
    }
    if (expiry_date) {
      fields.push('expiry_date = ?');
      values.push(toMySqlDateTime(new Date(expiry_date)));
    }

    if (!fields.length) {
      return res.status(400).json({ message: 'Nothing to update' });
    }

    values.push(id, Number(req.libraryId));
    const result = await execute(
      `UPDATE payments SET ${fields.join(', ')} WHERE id = ? AND library_id = ?`,
      values
    );

    if (!result || result.affectedRows === 0) {
      return res.status(404).json({ message: 'Payment record not found' });
    }

    res.json({ ok: true, message: 'Payment updated' });
  })
);

module.exports = router;