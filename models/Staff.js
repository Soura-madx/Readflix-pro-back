const { query, execute, withTransaction } = require('../config/db');
const { toIntId, parseJson, toJson, withIdsAndTimestamps } = require('../utils/sql');

const DEFAULT_PERMISSIONS = {
  can_assign_student: true,
  can_renew_fee: true,
  can_vacate_student: false,
  can_reopen_student: true,
  can_view_payments: false,
  can_manage_seats: false,
  can_send_bulk_wa: false,
  can_edit_settings: false,
};

const FULL_PERMISSIONS = {
  can_assign_student: true,
  can_renew_fee: true,
  can_vacate_student: true,
  can_reopen_student: true,
  can_view_payments: true,
  can_manage_seats: true,
  can_send_bulk_wa: true,
  can_edit_settings: true,
};

function normalizePermissions(raw) {
  const p = parseJson(raw, {});
  const out = {};
  for (const key of Object.keys(DEFAULT_PERMISSIONS)) {
    out[key] = p?.[key] !== undefined ? Boolean(p[key]) : DEFAULT_PERMISSIONS[key];
  }
  return out;
}

function normalize(row, branchIds = [], { includePassword = false } = {}) {
  if (!row) return null;
  const obj = {
    ...withIdsAndTimestamps(row),
    library_id: String(row.library_id),
    name: row.name,
    phone: row.phone,
    email: row.email || '',
    is_active: Boolean(row.is_active),
    is_full_access: Boolean(row.is_full_access),
    branch_ids: (branchIds || []).map(String),
    permissions: normalizePermissions(row.permissions),
  };
  if (includePassword) obj.password_hash = row.password_hash;
  return obj;
}

async function attachBranchIds(rows, opts) {
  if (!rows || rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const placeholders = ids.map(() => '?').join(', ');
  const pivot = await query(
    `SELECT staff_id, branch_id FROM staff_branches WHERE staff_id IN (${placeholders})`,
    ids
  );
  const map = new Map();
  for (const p of pivot) {
    const k = String(p.staff_id);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(String(p.branch_id));
  }
  return rows.map((r) => normalize(r, map.get(String(r.id)) || [], opts));
}

async function replaceBranchLinks(conn, staffId, libraryId, branchIds) {
  await conn.execute('DELETE FROM staff_branches WHERE staff_id = ?', [staffId]);
  const cleanIds = [...new Set((branchIds || []).map(toIntId).filter(Boolean))];
  if (cleanIds.length === 0) return;

  // Validate that assigned branches belong to the same library
  const placeholders = cleanIds.map(() => '?').join(', ');
  const [validRows] = await conn.query(
    `SELECT id FROM branches WHERE library_id = ? AND id IN (${placeholders})`,
    [libraryId, ...cleanIds]
  );
  if (validRows.length === 0) return;
  const pairs = validRows.map((b) => [staffId, b.id]);
  await conn.query('INSERT IGNORE INTO staff_branches (staff_id, branch_id) VALUES ?', [pairs]);
}

const Staff = {
  DEFAULT_PERMISSIONS,
  FULL_PERMISSIONS,
  normalizePermissions,

  async findByIdAndLibrary(id, libraryId, opts) {
    const intId = toIntId(id);
    const libId = toIntId(libraryId);
    if (!intId || !libId) return null;
    const rows = await query(
      'SELECT * FROM staff WHERE id = ? AND library_id = ? LIMIT 1',
      [intId, libId]
    );
    if (!rows[0]) return null;
    const [item] = await attachBranchIds(rows, opts);
    return item;
  },

  async findActiveByIdAndLibrary(id, libraryId, opts) {
    const intId = toIntId(id);
    const libId = toIntId(libraryId);
    if (!intId || !libId) return null;
    const rows = await query(
      'SELECT * FROM staff WHERE id = ? AND library_id = ? AND is_active = 1 LIMIT 1',
      [intId, libId]
    );
    if (!rows[0]) return null;
    const [item] = await attachBranchIds(rows, opts);
    return item;
  },

  async findByPhone(phone) {
    const clean = String(phone || '').trim();
    if (!clean) return null;
    const rows = await query('SELECT * FROM staff WHERE phone = ? LIMIT 1', [clean]);
    if (!rows[0]) return null;
    const [item] = await attachBranchIds(rows);
    return item;
  },

  async findByIdentifier(identifier, opts) {
    const clean = String(identifier || '').trim();
    if (!clean) return null;
    const lower = clean.toLowerCase();
    const rows = await query(
      "SELECT * FROM staff WHERE phone = ? OR (email <> '' AND email = ?) LIMIT 1",
      [clean, lower]
    );
    if (!rows[0]) return null;
    const [item] = await attachBranchIds(rows, opts);
    return item;
  },

  async findByLibrary(libraryId) {
    const libId = toIntId(libraryId);
    if (!libId) return [];
    const rows = await query(
      'SELECT * FROM staff WHERE library_id = ? ORDER BY created_at DESC, id DESC',
      [libId]
    );
    return attachBranchIds(rows);
  },

  async create(data) {
    const libId = toIntId(data.library_id);
    const perms = normalizePermissions({ ...DEFAULT_PERMISSIONS, ...(data.permissions || {}) });
    const staffId = await withTransaction(async (conn) => {
      const [result] = await conn.execute(
        `INSERT INTO staff (library_id, name, phone, email, password_hash, is_active, is_full_access, permissions)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          libId,
          String(data.name || '').trim(),
          String(data.phone || '').trim(),
          String(data.email || '').toLowerCase().trim(),
          data.password_hash,
          data.is_active === false ? 0 : 1,
          data.is_full_access ? 1 : 0,
          toJson(perms, DEFAULT_PERMISSIONS),
        ]
      );
      if (Array.isArray(data.branch_ids) && data.branch_ids.length > 0) {
        await replaceBranchLinks(conn, result.insertId, libId, data.branch_ids);
      }
      return result.insertId;
    });
    return this.findByIdAndLibrary(staffId, libId);
  },

  async updateById(id, libraryId, patch) {
    const intId = toIntId(id);
    const libId = toIntId(libraryId);
    if (!intId || !libId) return null;

    await withTransaction(async (conn) => {
      const sets = [];
      const params = [];
      const push = (col, val) => {
        sets.push(`${col} = ?`);
        params.push(val);
      };

      if (patch.name !== undefined) push('name', String(patch.name).trim());
      if (typeof patch.is_active === 'boolean') push('is_active', patch.is_active ? 1 : 0);
      if (typeof patch.is_full_access === 'boolean') {
        push('is_full_access', patch.is_full_access ? 1 : 0);
      }
      if (patch.permissions !== undefined) {
        push('permissions', toJson(normalizePermissions(patch.permissions), DEFAULT_PERMISSIONS));
      }
      if (patch.password_hash !== undefined) push('password_hash', patch.password_hash);

      if (sets.length > 0) {
        params.push(intId, libId);
        await conn.execute(
          `UPDATE staff SET ${sets.join(', ')} WHERE id = ? AND library_id = ?`,
          params
        );
      }

      if (Array.isArray(patch.branch_ids)) {
        await replaceBranchLinks(conn, intId, libId, patch.branch_ids);
      }
    });

    return this.findByIdAndLibrary(intId, libId);
  },

  async deleteByIdAndLibrary(id, libraryId) {
    const intId = toIntId(id);
    const libId = toIntId(libraryId);
    if (!intId || !libId) return;
    await execute('DELETE FROM staff WHERE id = ? AND library_id = ?', [intId, libId]);
  },
};

module.exports = Staff;
