const { query, execute } = require('../config/db');
const { toIntId, withIdsAndTimestamps } = require('../utils/sql');

function normalize(row) {
  if (!row) return null;
  return {
    ...withIdsAndTimestamps(row),
    library_id: String(row.library_id),
    name: row.name,
    address: row.address || '',
    phone: row.phone || '',
    total_seats: Number(row.total_seats ?? 30),
    max_non_reserved: Number(row.max_non_reserved ?? 20),
    is_default: Boolean(row.is_default),
  };
}

const Branch = {
  async findById(id) {
    const intId = toIntId(id);
    if (!intId) return null;
    const rows = await query('SELECT * FROM branches WHERE id = ? LIMIT 1', [intId]);
    return normalize(rows[0]);
  },

  async findByLibrary(libraryId, allowedBranchIds = null) {
    const libId = toIntId(libraryId);
    if (!libId) return [];

    if (Array.isArray(allowedBranchIds) && allowedBranchIds.length > 0) {
      const ids = allowedBranchIds.map(toIntId).filter(Boolean);
      if (ids.length === 0) return [];
      const placeholders = ids.map(() => '?').join(', ');
      const rows = await query(
        `SELECT * FROM branches WHERE library_id = ? AND id IN (${placeholders}) ORDER BY is_default DESC, created_at ASC, id ASC`,
        [libId, ...ids]
      );
      return rows.map(normalize);
    }

    const rows = await query(
      'SELECT * FROM branches WHERE library_id = ? ORDER BY is_default DESC, created_at ASC, id ASC',
      [libId]
    );
    return rows.map(normalize);
  },

  async findDefault(libraryId) {
    const libId = toIntId(libraryId);
    if (!libId) return null;
    const rows = await query(
      'SELECT * FROM branches WHERE library_id = ? ORDER BY is_default DESC, created_at ASC, id ASC LIMIT 1',
      [libId]
    );
    return normalize(rows[0]);
  },

  async countByLibraryMap() {
    const rows = await query(
      'SELECT library_id, COUNT(*) AS cnt FROM branches GROUP BY library_id'
    );
    return new Map(rows.map((r) => [String(r.library_id), Number(r.cnt)]));
  },

  async create(data, conn = null) {
    const sql = `
      INSERT INTO branches (library_id, name, address, phone, total_seats, max_non_reserved, is_default)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `;
    const params = [
      toIntId(data.library_id),
      String(data.name || '').trim(),
      String(data.address || '').trim(),
      String(data.phone || '').trim(),
      Math.max(0, Number(data.total_seats ?? 30)),
      Math.max(0, Number(data.max_non_reserved ?? 20)),
      data.is_default ? 1 : 0,
    ];

    if (conn) {
      const [result] = await conn.execute(sql, params);
      const [rows] = await conn.query('SELECT * FROM branches WHERE id = ? LIMIT 1', [result.insertId]);
      return normalize(rows[0]);
    }
    const result = await execute(sql, params);
    return this.findById(result.insertId);
  },

  async updateTotalSeats(branchId, totalSeats, conn = null) {
    const sql = 'UPDATE branches SET total_seats = ? WHERE id = ?';
    const params = [Math.max(0, Number(totalSeats) || 0), toIntId(branchId)];
    if (conn) return conn.execute(sql, params);
    return execute(sql, params);
  },

  async incrementTotalSeats(branchId, delta, conn = null) {
    const sql = 'UPDATE branches SET total_seats = total_seats + ? WHERE id = ?';
    const params = [Number(delta) || 0, toIntId(branchId)];
    if (conn) return conn.execute(sql, params);
    return execute(sql, params);
  },
};

module.exports = Branch;
