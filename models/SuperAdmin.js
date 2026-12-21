const { query, execute } = require('../config/db');
const { toIntId, withIdsAndTimestamps } = require('../utils/sql');

function normalize(row, { includePassword = false } = {}) {
  if (!row) return null;
  const obj = {
    ...withIdsAndTimestamps(row),
    name: row.name,
    email: row.email,
  };
  if (includePassword) obj.password_hash = row.password_hash;
  return obj;
}

const SuperAdmin = {
  async findById(id, opts) {
    const intId = toIntId(id);
    if (!intId) return null;
    const rows = await query('SELECT * FROM super_admins WHERE id = ? LIMIT 1', [intId]);
    return normalize(rows[0], opts);
  },

  async findByEmail(email, opts) {
    const clean = String(email || '').toLowerCase().trim();
    if (!clean) return null;
    const rows = await query('SELECT * FROM super_admins WHERE email = ? LIMIT 1', [clean]);
    return normalize(rows[0], opts);
  },

  async upsertByEmail({ name = 'Super Admin', email, password_hash }) {
    const cleanEmail = String(email || '').toLowerCase().trim();
    await execute(
      `INSERT INTO super_admins (name, email, password_hash)
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE
         name = VALUES(name),
         password_hash = VALUES(password_hash)`,
      [String(name || 'Super Admin').trim(), cleanEmail, password_hash]
    );
    return this.findByEmail(cleanEmail);
  },
};

module.exports = SuperAdmin;
