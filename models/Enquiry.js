const { query, execute } = require('../config/db');
const { toIntId, toIdStr, escapeLike, withIdsAndTimestamps } = require('../utils/sql');

function normalize(row) {
  if (!row) return null;
  return {
    ...withIdsAndTimestamps(row),
    library_id: String(row.library_id),
    branch_id: String(row.branch_id),
    name: row.name,
    phone: row.phone,
    email: row.email || '',
    preferred_slot: row.preferred_slot || '',
    source: row.source || 'walk_in',
    notes: row.notes || '',
    status: row.status || 'open',
    converted_student_id: toIdStr(row.converted_student_id),
  };
}

const Enquiry = {
  async findByIdAndLibrary(id, libraryId) {
    const intId = toIntId(id);
    const libId = toIntId(libraryId);
    if (!intId || !libId) return null;
    const rows = await query(
      'SELECT * FROM enquiries WHERE id = ? AND library_id = ? LIMIT 1',
      [intId, libId]
    );
    return normalize(rows[0]);
  },

  async find({ library_id, branch_id, status, q = '' } = {}) {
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

    if (status && status !== 'all') {
      where.push('status = ?');
      params.push(status);
    }

    const search = String(q || '').trim();
    if (search) {
      const like = `%${escapeLike(search)}%`;
      where.push('(name LIKE ? OR phone LIKE ?)');
      params.push(like, like);
    }

    const rows = await query(
      `SELECT * FROM enquiries WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id DESC`,
      params
    );
    return rows.map(normalize);
  },

  async create(data) {
    const result = await execute(
      `INSERT INTO enquiries (library_id, branch_id, name, phone, email, preferred_slot, source, notes, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        toIntId(data.library_id),
        toIntId(data.branch_id),
        String(data.name || '').trim(),
        String(data.phone || '').trim(),
        String(data.email || '').trim(),
        String(data.preferred_slot || '').trim().slice(0, 80),
        String(data.source || 'walk_in').trim().slice(0, 60),
        String(data.notes || '').trim(),
        ['open', 'converted', 'closed'].includes(data.status) ? data.status : 'open',
      ]
    );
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

    if (patch.name !== undefined) push('name', String(patch.name).trim());
    if (patch.phone !== undefined) push('phone', String(patch.phone).trim());
    if (patch.email !== undefined) push('email', String(patch.email).trim());
    if (patch.preferred_slot !== undefined) {
      push('preferred_slot', String(patch.preferred_slot).trim().slice(0, 80));
    }
    if (patch.source !== undefined) push('source', String(patch.source).trim().slice(0, 60));
    if (patch.notes !== undefined) push('notes', String(patch.notes).trim());
    if (patch.status !== undefined) push('status', patch.status);
    if (patch.converted_student_id !== undefined) {
      push('converted_student_id', toIntId(patch.converted_student_id));
    }

    if (sets.length > 0) {
      params.push(intId, libId);
      await execute(
        `UPDATE enquiries SET ${sets.join(', ')} WHERE id = ? AND library_id = ?`,
        params
      );
    }
    return this.findByIdAndLibrary(intId, libId);
  },
};

module.exports = Enquiry;