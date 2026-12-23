const { expiryInfo } = require('./dates');

function normalizeShiftBlocks(input, fallbackStart = 0, fallbackDuration = 12) {
  let blocks = [];

  if (Array.isArray(input) && input.length > 0) {
    blocks = input
      .map((b) => {
        const dur = Math.floor(Number(b?.duration_hours));
        const st = Math.floor(Number(b?.start_hour));
        if (!Number.isFinite(dur) || dur < 1 || dur > 24) return null;
        const safeStart = dur >= 24 ? 0 : ((Number.isFinite(st) ? st : 0) % 24 + 24) % 24;
        return { start_hour: safeStart, duration_hours: dur };
      })
      .filter(Boolean);
  }

  if (blocks.length === 0) {
    const dur = Math.min(24, Math.max(1, Math.floor(Number(fallbackDuration) || 12)));
    const st = dur >= 24 ? 0 : ((Math.floor(Number(fallbackStart) || 0) % 24) + 24) % 24;
    blocks = [{ start_hour: st, duration_hours: dur }];
  }

  // Deduplicate exact overlapping hours inside same student's own blocks
  const used = new Set();
  for (const b of blocks) {
    for (let i = 0; i < b.duration_hours; i++) {
      const h = (b.start_hour + i) % 24;
      if (used.has(h)) {
        throw Object.assign(new Error('Split shift blocks overlap with each other'), { status: 400 });
      }
      used.add(h);
    }
  }

  const totalHours = used.size;
  if (totalHours > 24) {
    throw Object.assign(new Error('Total shift duration cannot exceed 24 hours'), { status: 400 });
  }

  return {
    shift_blocks: blocks,
    start_hour: blocks[0].start_hour,
    duration_hours: totalHours,
  };
}

function getStudentHours(student) {
  const hrs = [];
  let blocks = student?.shift_blocks;
  if (typeof blocks === 'string') {
    try {
      blocks = JSON.parse(blocks);
    } catch {
      blocks = null;
    }
  }

  if (Array.isArray(blocks) && blocks.length > 0) {
    for (const b of blocks) {
      const st = Number(b.start_hour || 0);
      const dur = Math.min(24, Math.max(1, Number(b.duration_hours || 1)));
      for (let i = 0; i < dur; i++) hrs.push((st + i) % 24);
    }
    return [...new Set(hrs)];
  }

  const start = Number(student?.start_hour || 0);
  const dur = Math.min(24, Math.max(1, Number(student?.duration_hours || 12)));
  for (let i = 0; i < dur; i++) hrs.push((start + i) % 24);
  return hrs;
}

function buildSeatState(seatDoc, occupyingStudents) {
  const hours = Array(24).fill(null);
  const enriched = [];

  for (const s of occupyingStudents) {
    const info = expiryInfo(s.expiry_date);
    const isPending = s.status === 'pending' || s.payment_status === 'pending';
    const obj = {
      ...s,
      days_left: info.days_left,
      color_status: isPending ? 'pending' : info.color_status,
    };
    enriched.push(obj);

    const studentHours = getStudentHours(s);
    for (const h of studentHours) {
      hours[h] = {
        student_id: String(s._id),
        name: s.name,
        is_demo: Boolean(s.is_demo),
        is_pending: isPending,
        color_status: isPending ? 'pending' : info.color_status,
      };
    }
  }

  const occupied = hours.filter(Boolean).length;
  return {
    ...seatDoc,
    hours,
    students: enriched,
    occupied_hours: occupied,
    free_hours: 24 - occupied,
    is_empty: occupied === 0,
    is_fully_occupied: occupied === 24,
  };
}

function hasSlotConflict(existingStudents, startHour, durationHours, excludeStudentId = null, shiftBlocks = null) {
  const occupied = new Set();
  for (const s of existingStudents) {
    if (excludeStudentId && String(s._id) === String(excludeStudentId)) continue;
    for (const h of getStudentHours(s)) occupied.add(h);
  }

  const targetHours = getStudentHours({
    start_hour: startHour,
    duration_hours: durationHours,
    shift_blocks: shiftBlocks,
  });

  for (const h of targetHours) {
    if (occupied.has(h)) return true;
  }
  return false;
}

module.exports = {
  normalizeShiftBlocks,
  getStudentHours,
  buildSeatState,
  hasSlotConflict,
};