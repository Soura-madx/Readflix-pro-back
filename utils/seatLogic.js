const { expiryInfo } = require('./dates');

function buildSeatState(seatDoc, activeStudents) {
  const hours = Array(24).fill(null);
  const enriched = [];

  for (const s of activeStudents) {
    const info = expiryInfo(s.expiry_date);
    const obj = {
      ...s,
      days_left: info.days_left,
      color_status: info.color_status,
    };
    enriched.push(obj);

    const start = Number(s.start_hour || 0);
    const dur = Math.min(24, Math.max(1, Number(s.duration_hours || 12)));
    for (let i = 0; i < dur; i++) {
      const h = (start + i) % 24;
      hours[h] = {
        student_id: String(s._id),
        name: s.name,
        is_demo: Boolean(s.is_demo),
        color_status: info.color_status,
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

function hasSlotConflict(existingStudents, startHour, durationHours, excludeStudentId = null) {
  const occupied = new Set();
  for (const s of existingStudents) {
    if (excludeStudentId && String(s._id) === String(excludeStudentId)) continue;
    const st = Number(s.start_hour || 0);
    const dur = Number(s.duration_hours || 12);
    for (let i = 0; i < dur; i++) occupied.add((st + i) % 24);
  }
  for (let i = 0; i < durationHours; i++) {
    if (occupied.has((startHour + i) % 24)) return true;
  }
  return false;
}

module.exports = { buildSeatState, hasSlotConflict };
