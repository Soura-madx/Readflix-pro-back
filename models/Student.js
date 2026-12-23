const { query, execute } = require('../config/db');
const {
  toIntId,
  toIdStr,
  parseJson,
  toJson,
  toMySqlDateTime,
  toIsoDate,
  escapeLike,
  withIdsAndTimestamps,
} = require('../utils/sql');

function normalize(row) {
  if (!row) return null;
  const status =
    row.status === 'vacated' ? 'vacated' : row.status === 'pending' ? 'pending' : 'active';
  const shiftBlocks = parseJson(row.shift_blocks, null);

  return {
    ...withIdsAndTimestamps(row),
    library_id: String(row.library_id),
    branch_id: String(row.branch_id),
    seat_type: row.seat_type === 'non_reserved' ? 'non_reserved' : 'reserved',
    seat_id: toIdStr(row.seat_id),
    seat_number:
      row.seat_number !== null && row.seat_number !== undefined ? Number(row.seat_number) : null,
    name: row.name,
    phone: row.phone,
    email: row.email || '',
    notes: row.notes || '',
    start_hour: Number(row.start_hour ?? 0),
    duration_hours: Number(row.duration_hours ?? 12),
    shift_blocks: Array.isArray(shiftBlocks) ? shiftBlocks : null,
    plan_months: Number(row.plan_months ?? 1),
    fee_amount: Number(row.fee_amount ?? 0),
    is_demo: Boolean(row.is_demo),
    join_date: toIsoDate(row.join_date),
    expiry_date: toIsoDate(row.expiry_date),
    status,
    payment_status: row.payment_status === 'pending' ? 'pending' : 'paid',
    pending_started_at: toIsoDate(row.pending_started_at),
    pending_days: Number(row.pending_days ?? 0),
    vacated_at: toIsoDate(row.vacated_at),
    reopen_count: Number(row.reopen_count ?? 0),
    last_reminded_date: row.last_reminded_date || '',
  };
}

const Student = {
  async findByIdAndLibrary(id, libraryId) {
    const intId = toIntId(id);
    const libId = toIntId(libraryId);
    if (!intId || !libId) return null;
    const rows = await query(
      'SELECT * FROM students WHERE id = ? AND library_id = ? LIMIT 1',
      [intId, libId]
    );
    return normalize(rows[0]);
  },

  async find({ library_id, branch_id, status, seat_type, q = '' } = {}) {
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

    if (status === 'occupying') {
      where.push("status IN ('active', 'pending')");
    } else if (status && status !== 'all') {
      where.push('status = ?');
      params.push(status);
    }

    if (seat_type && seat_type !== 'all') {
      where.push('seat_type = ?');
      params.push(seat_type);
    }

    const search = String(q || '').trim();
    if (search) {
      const like = `%${escapeLike(search)}%`;
      const num = Number(search);
      if (Number.isInteger(num) && /^\d+$/.test(search)) {
        where.push('(name LIKE ? OR phone LIKE ? OR seat_number = ?)');
        params.push(like, like, num);
      } else {
        where.push('(name LIKE ? OR phone LIKE ?)');
        params.push(like, like);
      }
    }

    const orderBy =
      status === 'vacated'
        ? 'vacated_at DESC, updated_at DESC, id DESC'
        : 'created_at DESC, id DESC';

    const rows = await query(
      `SELECT * FROM students WHERE ${where.join(' AND ')} ORDER BY ${orderBy}`,
      params
    );
    return rows.map(normalize);
  },

  // Active + Pending dono seat ko hold karte hain taaki double booking na ho
  async findBySeatActive(seatId) {
    const sId = toIntId(seatId);
    if (!sId) return [];
    const rows = await query(
      "SELECT * FROM students WHERE seat_id = ? AND status IN ('active', 'pending') ORDER BY start_hour ASC, id ASC",
      [sId]
    );
    return rows.map(normalize);
  },

  // Branch ke andar kisi physical seat_number (e.g. 39) par active/pending students
  async findByBranchAndSeatNumberActive(branchId, seatNumber) {
    const brId = toIntId(branchId);
    const num = Number(seatNumber);
    if (!brId || !Number.isInteger(num) || num < 1) return [];
    const rows = await query(
      "SELECT * FROM students WHERE branch_id = ? AND seat_number = ? AND status IN ('active', 'pending') ORDER BY start_hour ASC, id ASC",
      [brId, num]
    );
    return rows.map(normalize);
  },
  async countActiveBySeatIds(seatIds) {
    const cleanIds = (seatIds || []).map(toIntId).filter(Boolean);
    if (cleanIds.length === 0) return 0;
    const placeholders = cleanIds.map(() => '?').join(', ');
    const rows = await query(
      `SELECT COUNT(*) AS cnt FROM students WHERE seat_id IN (${placeholders}) AND status IN ('active', 'pending')`,
      cleanIds
    );
    return Number(rows[0]?.cnt || 0);
  },

  async create(data) {
    const sql = `
      INSERT INTO students (
        library_id, branch_id, seat_type, seat_id, seat_number,
        name, phone, email, notes,
        start_hour, duration_hours, shift_blocks, plan_months, fee_amount, is_demo,
        join_date, expiry_date, status, payment_status, pending_started_at, pending_days,
        vacated_at, reopen_count, last_reminded_date
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;
    const status =
      data.status === 'vacated' ? 'vacated' : data.status === 'pending' ? 'pending' : 'active';
    const paymentStatus = data.payment_status === 'pending' || status === 'pending' ? 'pending' : 'paid';

    const params = [
      toIntId(data.library_id),
      toIntId(data.branch_id),
      data.seat_type === 'non_reserved' ? 'non_reserved' : 'reserved',
      toIntId(data.seat_id),
      data.seat_number !== null && data.seat_number !== undefined ? Number(data.seat_number) : null,
      String(data.name || '').trim(),
      String(data.phone || '').trim(),
      String(data.email || '').trim(),
      String(data.notes || '').trim(),
      Number(data.start_hour ?? 0),
      Number(data.duration_hours ?? 12),
      data.shift_blocks ? toJson(data.shift_blocks, null) : null,
      Number(data.plan_months ?? 1),
      Number(data.fee_amount ?? 0),
      data.is_demo ? 1 : 0,
      toMySqlDateTime(data.join_date || new Date()),
      toMySqlDateTime(data.expiry_date || new Date()),
      status,
      paymentStatus,
      toMySqlDateTime(data.pending_started_at),
      Math.max(0, Number(data.pending_days ?? 0)),
      toMySqlDateTime(data.vacated_at),
      Number(data.reopen_count ?? 0),
      String(data.last_reminded_date || '').slice(0, 10),
    ];

    const result = await execute(sql, params);
    return this.findByIdAndLibrary(result.insertId, data.library_id);
  },

  async updateById(id, libraryId, patch) {
    const intId = toIntId(id);
    const libId = toIntId(libraryId);
    if (!intId || !libId) return null;

    const sets = [];
    const params = [];
    const push = (col, val) => {
      sets.push(`${col} = ?`);
      params.push(val);
    };

    if (patch.branch_id !== undefined) push('branch_id', toIntId(patch.branch_id));
    if (patch.seat_type !== undefined) {
      push('seat_type', patch.seat_type === 'non_reserved' ? 'non_reserved' : 'reserved');
    }
    if (patch.seat_id !== undefined) push('seat_id', toIntId(patch.seat_id));
    if (patch.seat_number !== undefined) {
      push('seat_number', patch.seat_number === null ? null : Number(patch.seat_number));
    }

    if (patch.name !== undefined) push('name', String(patch.name).trim());
    if (patch.phone !== undefined) push('phone', String(patch.phone).trim());
    if (patch.email !== undefined) push('email', String(patch.email).trim());
    if (patch.notes !== undefined) push('notes', String(patch.notes).trim());

    if (patch.start_hour !== undefined) push('start_hour', Number(patch.start_hour));
    if (patch.duration_hours !== undefined) push('duration_hours', Number(patch.duration_hours));
    if (patch.shift_blocks !== undefined) {
      push('shift_blocks', patch.shift_blocks ? toJson(patch.shift_blocks, null) : null);
    }
    if (patch.plan_months !== undefined) push('plan_months', Number(patch.plan_months));
    if (patch.fee_amount !== undefined) push('fee_amount', Number(patch.fee_amount));
    if (patch.is_demo !== undefined) push('is_demo', patch.is_demo ? 1 : 0);

    if (patch.join_date !== undefined) push('join_date', toMySqlDateTime(patch.join_date));
    if (patch.expiry_date !== undefined) push('expiry_date', toMySqlDateTime(patch.expiry_date));
    if (patch.status !== undefined) {
      push('status', patch.status === 'vacated' ? 'vacated' : patch.status === 'pending' ? 'pending' : 'active');
    }
    if (patch.payment_status !== undefined) {
      push('payment_status', patch.payment_status === 'pending' ? 'pending' : 'paid');
    }
    if (patch.pending_started_at !== undefined) {
      push('pending_started_at', toMySqlDateTime(patch.pending_started_at));
    }
    if (patch.pending_days !== undefined) {
      push('pending_days', Math.max(0, Number(patch.pending_days) || 0));
    }
    if (patch.vacated_at !== undefined) push('vacated_at', toMySqlDateTime(patch.vacated_at));
    if (patch.reopen_count !== undefined) push('reopen_count', Number(patch.reopen_count));
    if (patch.last_reminded_date !== undefined) {
      push('last_reminded_date', String(patch.last_reminded_date || '').slice(0, 10));
    }

    if (sets.length > 0) {
      params.push(intId, libId);
      await execute(
        `UPDATE students SET ${sets.join(', ')} WHERE id = ? AND library_id = ?`,
        params
      );
    }
    return this.findByIdAndLibrary(intId, libId);
  },

  async updateLastReminded(id, dateStr) {
    const intId = toIntId(id);
    if (!intId) return;
    await execute('UPDATE students SET last_reminded_date = ? WHERE id = ?', [
      String(dateStr || '').slice(0, 10),
      intId,
    ]);
  },
};

module.exports = Student;