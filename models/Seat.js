const { query, execute } = require('../config/db');
const { toIntId, withIdsAndTimestamps } = require('../utils/sql');

function normalize(row) {
  if (!row) return null;
  return {
    ...withIdsAndTimestamps(row),
    library_id: String(row.library_id),
    branch_id: String(row.branch_id),
    seat_number: Number(row.seat_number),
    label: row.label || '',
  };
}

const Seat = {
  async findById(id) {
    const intId = toIntId(id);
    if (!intId) return null;
    const rows = await query('SELECT * FROM seats WHERE id = ? LIMIT 1', [intId]);
    return normalize(rows[0]);
  },

  async findByIdAndLibrary(id, libraryId) {
    const intId = toIntId(id);
    const libId = toIntId(libraryId);
    if (!intId || !libId) return null;
    const rows = await query(
      'SELECT * FROM seats WHERE id = ? AND library_id = ? LIMIT 1',
      [intId, libId]
    );
    return normalize(rows[0]);
  },

  async findByBranchAndNumber(libraryId, branchId, seatNumber) {
    const libId = toIntId(libraryId);
    const brId = toIntId(branchId);
    const num = Number(seatNumber);
    if (!libId || !brId || !Number.isInteger(num) || num < 1) return null;
    const rows = await query(
      'SELECT * FROM seats WHERE library_id = ? AND branch_id = ? AND seat_number = ? LIMIT 1',
      [libId, brId, num]
    );
    return normalize(rows[0]);
  },

  async findByBranch(libraryId, branchId) {
    const libId = toIntId(libraryId);
    const brId = toIntId(branchId);
    if (!libId || !brId) return [];
    const rows = await query(
      'SELECT * FROM seats WHERE library_id = ? AND branch_id = ? ORDER BY seat_number ASC',
      [libId, brId]
    );
    return rows.map(normalize);
  },

  async findLastByBranch(branchId, conn = null) {
    const brId = toIntId(branchId);
    if (!brId) return null;
    const sql = 'SELECT * FROM seats WHERE branch_id = ? ORDER BY seat_number DESC LIMIT 1';
    if (conn) {
      const [rows] = await conn.query(sql, [brId]);
      return normalize(rows[0]);
    }
    const rows = await query(sql, [brId]);
    return normalize(rows[0]);
  },

  async insertMany(docs, conn = null) {
    if (!Array.isArray(docs) || docs.length === 0) return [];
    const values = docs.map((d) => [
      toIntId(d.library_id),
      toIntId(d.branch_id),
      Number(d.seat_number),
      String(d.label || '').trim(),
    ]);
    const sql = 'INSERT INTO seats (library_id, branch_id, seat_number, label) VALUES ?';
    if (conn) {
      await conn.query(sql, [values]);
      const brId = toIntId(docs[0].branch_id);
      const seatNums = docs.map((d) => Number(d.seat_number));
      const placeholders = seatNums.map(() => '?').join(', ');
      const [rows] = await conn.query(
        `SELECT * FROM seats WHERE branch_id = ? AND seat_number IN (${placeholders}) ORDER BY seat_number ASC`,
        [brId, ...seatNums]
      );
      return rows.map(normalize);
    }
    await query(sql, [values]);
    const brId = toIntId(docs[0].branch_id);
    const seatNums = docs.map((d) => Number(d.seat_number));
    const placeholders = seatNums.map(() => '?').join(', ');
    const rows = await query(
      `SELECT * FROM seats WHERE branch_id = ? AND seat_number IN (${placeholders}) ORDER BY seat_number ASC`,
      [brId, ...seatNums]
    );
    return rows.map(normalize);
  },

  async deleteByIds(ids, conn = null) {
    const cleanIds = (ids || []).map(toIntId).filter(Boolean);
    if (cleanIds.length === 0) return;
    const placeholders = cleanIds.map(() => '?').join(', ');
    const sql = `DELETE FROM seats WHERE id IN (${placeholders})`;
    if (conn) return conn.execute(sql, cleanIds);
    return execute(sql, cleanIds);
  },
};

module.exports = Seat;
