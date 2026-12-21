const { query, execute } = require('../config/db');
const { toIntId, toIdStr, toMySqlDateTime, toIsoDate, withIdsAndTimestamps } = require('../utils/sql');

function normalize(row) {
  if (!row) return null;
  return {
    ...withIdsAndTimestamps(row),
    library_id: String(row.library_id),
    branch_id: String(row.branch_id),
    student_id: toIdStr(row.student_id),
    receipt_no: row.receipt_no,
    student_name: row.student_name,
    student_phone: row.student_phone || '',
    seat_type: row.seat_type === 'non_reserved' ? 'non_reserved' : 'reserved',
    seat_number: row.seat_number !== null && row.seat_number !== undefined ? Number(row.seat_number) : null,
    join_date: toIsoDate(row.join_date),
    expiry_date: toIsoDate(row.expiry_date),
    type: row.type,
    amount: Number(row.amount ?? 0),
    late_fee: Number(row.late_fee ?? 0),
    payment_mode: row.payment_mode,
    months: Number(row.months ?? 1),
    note: row.note || '',
    collected_by: row.collected_by || 'Owner',
    paid_at: toIsoDate(row.paid_at),
  };
}

const Payment = {
  async findByStudent(studentId, libraryId) {
    const sId = toIntId(studentId);
    const libId = toIntId(libraryId);
    if (!sId || !libId) return [];
    const rows = await query(
      'SELECT * FROM payments WHERE student_id = ? AND library_id = ? ORDER BY paid_at DESC, id DESC',
      [sId, libId]
    );
    return rows.map(normalize);
  },

  async findReport({ library_id, branch_id, startDate, endDate }) {
    const libId = toIntId(library_id);
    if (!libId) return [];

    const where = ['library_id = ?'];
    const params = [libId];

    if (branch_id !== undefined && branch_id !== null && branch_id !== '') {
      const brId = toIntId(branch_id);
      if (!brId) return [];
      where.push('branch_id = ?');
      params.push(brId);
    }

    if (startDate && endDate) {
      where.push('paid_at >= ? AND paid_at < ?');
      params.push(toMySqlDateTime(startDate), toMySqlDateTime(endDate));
    }

    const rows = await query(
      `SELECT * FROM payments WHERE ${where.join(' AND ')} ORDER BY paid_at DESC, id DESC`,
      params
    );
    return rows.map(normalize);
  },

  async create(data) {
    const sql = `
      INSERT INTO payments (
        library_id, branch_id, student_id, receipt_no,
        student_name, student_phone, seat_type, seat_number,
        join_date, expiry_date, type, amount, late_fee,
        payment_mode, months, note, collected_by, paid_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;
    const params = [
      toIntId(data.library_id),
      toIntId(data.branch_id),
      toIntId(data.student_id),
      String(data.receipt_no || ''),
      String(data.student_name || '').trim(),
      String(data.student_phone || '').trim(),
      data.seat_type === 'non_reserved' ? 'non_reserved' : 'reserved',
      data.seat_number !== null && data.seat_number !== undefined ? Number(data.seat_number) : null,
      toMySqlDateTime(data.join_date),
      toMySqlDateTime(data.expiry_date),
      data.type || 'join',
      Number(data.amount ?? 0),
      Number(data.late_fee ?? 0),
      ['Cash', 'UPI', 'Bank'].includes(data.payment_mode) ? data.payment_mode : 'Cash',
      Number(data.months ?? 1),
      String(data.note || '').slice(0, 255),
      String(data.collected_by || 'Owner').slice(0, 120),
      toMySqlDateTime(data.paid_at || new Date()),
    ];

    const result = await execute(sql, params);
    const rows = await query('SELECT * FROM payments WHERE id = ? LIMIT 1', [result.insertId]);
    return normalize(rows[0]);
  },

  async updateStudentSnapshot(studentId, libraryId, { name, phone }) {
    const sId = toIntId(studentId);
    const libId = toIntId(libraryId);
    if (!sId || !libId) return;
    await execute(
      'UPDATE payments SET student_name = ?, student_phone = ? WHERE student_id = ? AND library_id = ?',
      [String(name || '').trim(), String(phone || '').trim(), sId, libId]
    );
  },
};

module.exports = Payment;
