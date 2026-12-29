const { query, execute, withTransaction } = require('../config/db');
const { toIntId, parseJson, toJson, withIdsAndTimestamps } = require('../utils/sql');

const DEFAULT_BUSINESS_TYPES = ['library'];

const DEFAULT_FEATURES = {
  multi_branch: false,
  reserve_non_reserve: false,
  whatsapp_automation: false,
  whatsapp_bulk_only: false,
  staff_enabled: false,
};

const DEFAULT_SLOT_PLANS = [
  { hours: 6, monthly_fee: 600, non_reserved_fee: 450 },
  { hours: 12, monthly_fee: 900, non_reserved_fee: 700 },
  { hours: 24, monthly_fee: 1400, non_reserved_fee: 1000 },
];

const DEFAULT_OFFERS = [];

function normalizeFeatures(raw) {
  const f = parseJson(raw, {});
  const waAuto = Boolean(f?.whatsapp_automation);
  return {
    multi_branch: Boolean(f?.multi_branch),
    reserve_non_reserve: Boolean(f?.reserve_non_reserve),
    whatsapp_automation: waAuto,
    whatsapp_bulk_only: waAuto ? true : Boolean(f?.whatsapp_bulk_only),
    staff_enabled: Boolean(f?.staff_enabled),
  };
}

function normalizeBusinessTypes(raw, fallbackType = 'library') {
  const arr = parseJson(raw, null);
  if (Array.isArray(arr) && arr.length > 0) {
    return [...new Set(arr.filter((t) => ['library', 'hostel', 'coaching'].includes(t)))];
  }
  return [fallbackType || 'library'];
}

function normalizeSlotPlans(raw) {
  const arr = parseJson(raw, null);
  if (!Array.isArray(arr) || arr.length === 0) return DEFAULT_SLOT_PLANS.map((p) => ({ ...p }));
  return arr.map((p) => ({
    hours: Number(p.hours) || 12,
    monthly_fee: Number(p.monthly_fee) || 0,
    non_reserved_fee: Number(p.non_reserved_fee) || 0,
  }));
}

function normalizeOffers(raw) {
  const arr = parseJson(raw, []);
  if (!Array.isArray(arr)) return [];
  return arr.map((o) => ({
    label: String(o.label || '').trim(),
    type: ['percent', 'flat', 'fixed'].includes(o.type) ? o.type : 'percent',
    value: Number(o.value) || 0,
    hours: Number(o.hours) || 0,
    min_months: Math.max(1, Number(o.min_months) || 1),
    new_only: Boolean(o.new_only),
  }));
}

function sanitizePaymentQr(raw) {
  const str = String(raw || '').trim();
  if (!str) return '';
  if (!/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(str)) {
    throw Object.assign(new Error('Invalid QR image format. Please upload PNG, JPG, or WEBP.'), {
      status: 400,
    });
  }
  if (str.length > 600000) {
    throw Object.assign(new Error('QR image is too large. Please upload an image under 400 KB.'), {
      status: 400,
    });
  }
  return str;
}

function normalize(row, { includePassword = false } = {}) {
  if (!row) return null;
  const bType = ['library', 'hostel', 'coaching'].includes(row.business_type)
    ? row.business_type
    : 'library';
  const obj = {
    ...withIdsAndTimestamps(row),
    name: row.name,
    owner_name: row.owner_name,
    phone: row.phone,
    email: row.email || '',
    is_active: Boolean(row.is_active),
    business_type: bType,
    business_types: normalizeBusinessTypes(row.business_types, bType),
    features: normalizeFeatures(row.features),
    upi_id: row.upi_id || '',
    payment_qr: row.payment_qr || '',
    registration_fee: Number(row.registration_fee ?? 0),
    demo_enabled: Boolean(row.demo_enabled),
    demo_days: Number(row.demo_days ?? 2),
    late_fee_grace_days: Number(row.late_fee_grace_days ?? 5),
    late_fee_amount: Number(row.late_fee_amount ?? 100),
    auto_receipt_wa: Boolean(row.auto_receipt_wa),
    reminder_time: row.reminder_time || '17:00',
    last_auto_reminder_date: row.last_auto_reminder_date || '',
    slot_plans: normalizeSlotPlans(row.slot_plans),
    offers: normalizeOffers(row.offers),
  };
  if (includePassword) obj.password_hash = row.password_hash;
  return obj;
}

const Library = {
  DEFAULT_BUSINESS_TYPES,
  DEFAULT_FEATURES,
  DEFAULT_SLOT_PLANS,
  DEFAULT_OFFERS,
  normalizeFeatures,
  normalizeSlotPlans,
  normalizeOffers,

  async findById(id, opts) {
    const intId = toIntId(id);
    if (!intId) return null;
    const rows = await query('SELECT * FROM libraries WHERE id = ? LIMIT 1', [intId]);
    return normalize(rows[0], opts);
  },

  async findByPhone(phone, { excludeId = null, includePassword = false } = {}) {
    const clean = String(phone || '').trim();
    if (!clean) return null;
    if (excludeId !== null) {
      const exId = toIntId(excludeId);
      const rows = await query(
        'SELECT * FROM libraries WHERE phone = ? AND id <> ? LIMIT 1',
        [clean, exId || 0]
      );
      return normalize(rows[0], { includePassword });
    }
    const rows = await query('SELECT * FROM libraries WHERE phone = ? LIMIT 1', [clean]);
    return normalize(rows[0], { includePassword });
  },

  async findByIdentifier(identifier, opts) {
    const clean = String(identifier || '').trim();
    if (!clean) return null;
    const lower = clean.toLowerCase();
    const rows = await query(
      "SELECT * FROM libraries WHERE phone = ? OR (email <> '' AND email = ?) LIMIT 1",
      [clean, lower]
    );
    return normalize(rows[0], opts);
  },

  async findAll(opts) {
    const rows = await query('SELECT * FROM libraries ORDER BY created_at DESC, id DESC');
    return rows.map((r) => normalize(r, opts));
  },

  async findAllWaEnabled() {
    const rows = await query('SELECT * FROM libraries WHERE is_active = 1');
    return rows
      .map((r) => normalize(r))
      .filter((l) => l.features.whatsapp_automation || l.features.whatsapp_bulk_only);
  },

  async findDueForAutoReminder(todayIST) {
    const rows = await query(
      'SELECT * FROM libraries WHERE is_active = 1 AND last_auto_reminder_date <> ?',
      [String(todayIST || '')]
    );
    return rows
      .map((r) => normalize(r))
      .filter((l) => l.features.whatsapp_automation);
  },

  async create(data, conn = null) {
    const bTypes = normalizeBusinessTypes(data.business_types, data.business_type || 'library');
    const bType = ['library', 'hostel', 'coaching'].includes(data.business_type)
      ? data.business_type
      : bTypes[0];
    const features = normalizeFeatures(data.features || DEFAULT_FEATURES);
    const slotPlans = data.slot_plans ? normalizeSlotPlans(data.slot_plans) : DEFAULT_SLOT_PLANS;
    const offers = data.offers ? normalizeOffers(data.offers) : DEFAULT_OFFERS;
    const paymentQr = data.payment_qr ? sanitizePaymentQr(data.payment_qr) : '';

    const sql = `
      INSERT INTO libraries (
        name, owner_name, phone, email, password_hash, is_active,
        business_type, business_types, features,
        upi_id, payment_qr, registration_fee, demo_enabled, demo_days,
        late_fee_grace_days, late_fee_amount, auto_receipt_wa,
        reminder_time, last_auto_reminder_date, slot_plans, offers
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;
    const params = [
      String(data.name || '').trim(),
      String(data.owner_name || '').trim(),
      String(data.phone || '').trim(),
      String(data.email || '').toLowerCase().trim(),
      data.password_hash,
      data.is_active === false ? 0 : 1,
      bType,
      toJson(bTypes, DEFAULT_BUSINESS_TYPES),
      toJson(features, DEFAULT_FEATURES),
      String(data.upi_id || '').trim(),
      paymentQr,
      Number(data.registration_fee ?? 0),
      data.demo_enabled === false ? 0 : 1,
      Math.min(30, Math.max(1, Number(data.demo_days ?? 2) || 2)),
      Math.max(0, Number(data.late_fee_grace_days ?? 5) || 0),
      Math.max(0, Number(data.late_fee_amount ?? 100) || 0),
      data.auto_receipt_wa === false ? 0 : 1,
      String(data.reminder_time || '17:00').slice(0, 5),
      String(data.last_auto_reminder_date || ''),
      toJson(slotPlans, DEFAULT_SLOT_PLANS),
      toJson(offers, DEFAULT_OFFERS),
    ];

    if (conn) {
      const [result] = await conn.execute(sql, params);
      const [rows] = await conn.query('SELECT * FROM libraries WHERE id = ? LIMIT 1', [result.insertId]);
      return normalize(rows[0]);
    }
    const result = await execute(sql, params);
    return this.findById(result.insertId);
  },

  async updateById(id, patch) {
    const intId = toIntId(id);
    if (!intId) return null;

    const sets = [];
    const params = [];
    const push = (col, val) => {
      sets.push(`${col} = ?`);
      params.push(val);
    };

    if (patch.name !== undefined) push('name', String(patch.name).trim());
    if (patch.owner_name !== undefined) push('owner_name', String(patch.owner_name).trim());
    if (patch.phone !== undefined) push('phone', String(patch.phone).trim());
    if (patch.email !== undefined) push('email', String(patch.email).toLowerCase().trim());
    if (patch.password_hash !== undefined) push('password_hash', patch.password_hash);
    if (typeof patch.is_active === 'boolean') push('is_active', patch.is_active ? 1 : 0);

    if (patch.business_type !== undefined) push('business_type', patch.business_type);
    if (patch.business_types !== undefined) {
      const cleanTypes = normalizeBusinessTypes(patch.business_types, patch.business_type || 'library');
      push('business_types', toJson(cleanTypes, DEFAULT_BUSINESS_TYPES));
    }
    if (patch.features !== undefined) {
      push('features', toJson(normalizeFeatures(patch.features), DEFAULT_FEATURES));
    }

    if (patch.upi_id !== undefined) push('upi_id', String(patch.upi_id).trim());
    if (patch.payment_qr !== undefined) push('payment_qr', sanitizePaymentQr(patch.payment_qr));
    if (patch.registration_fee !== undefined) {
      push('registration_fee', Math.max(0, Number(patch.registration_fee) || 0));
    }
    if (patch.demo_enabled !== undefined) push('demo_enabled', patch.demo_enabled ? 1 : 0);
    if (patch.demo_days !== undefined) {
      push('demo_days', Math.min(30, Math.max(1, Number(patch.demo_days) || 2)));
    }
    if (patch.late_fee_grace_days !== undefined) {
      push('late_fee_grace_days', Math.max(0, Number(patch.late_fee_grace_days) || 0));
    }
    if (patch.late_fee_amount !== undefined) {
      push('late_fee_amount', Math.max(0, Number(patch.late_fee_amount) || 0));
    }
    if (patch.auto_receipt_wa !== undefined) push('auto_receipt_wa', patch.auto_receipt_wa ? 1 : 0);
    if (patch.reminder_time !== undefined) push('reminder_time', String(patch.reminder_time || '17:00').slice(0, 5));
    if (patch.last_auto_reminder_date !== undefined) {
      push('last_auto_reminder_date', String(patch.last_auto_reminder_date || '').slice(0, 10));
    }
    if (patch.slot_plans !== undefined) {
      push('slot_plans', toJson(normalizeSlotPlans(patch.slot_plans), DEFAULT_SLOT_PLANS));
    }
    if (patch.offers !== undefined) {
      push('offers', toJson(normalizeOffers(patch.offers), DEFAULT_OFFERS));
    }

    if (sets.length > 0) {
      params.push(intId);
      await execute(`UPDATE libraries SET ${sets.join(', ')} WHERE id = ?`, params);
    }
    return this.findById(intId);
  },

  async updateLastAutoReminderDate(id, dateStr) {
    const intId = toIntId(id);
    if (!intId) return;
    await execute('UPDATE libraries SET last_auto_reminder_date = ? WHERE id = ?', [
      String(dateStr || '').slice(0, 10),
      intId,
    ]);
  },

  async deleteById(id) {
    const intId = toIntId(id);
    if (!intId) return;
    await withTransaction(async (conn) => {
      await conn.execute('DELETE FROM payments WHERE library_id = ?', [intId]);
      await conn.execute('DELETE FROM students WHERE library_id = ?', [intId]);
      await conn.execute('DELETE FROM wa_auth WHERE library_id = ?', [intId]);
      await conn.execute('DELETE FROM staff WHERE library_id = ?', [intId]);
      await conn.execute('DELETE FROM seats WHERE library_id = ?', [intId]);
      await conn.execute('DELETE FROM branches WHERE library_id = ?', [intId]);
      await conn.execute('DELETE FROM libraries WHERE id = ?', [intId]);
    });
  },
};

module.exports = Library;
