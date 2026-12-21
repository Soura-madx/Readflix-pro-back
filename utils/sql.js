function isValidId(value) {
  if (value === null || value === undefined) return false;
  if (typeof value === 'number') {
    return Number.isInteger(value) && value > 0;
  }
  const s = String(value).trim();
  return /^[1-9]\d*$/.test(s);
}

function toIntId(value) {
  if (!isValidId(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function toIdStr(value) {
  if (value === null || value === undefined || value === '') return null;
  return String(value);
}

function parseJson(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value === 'object') return value;
  if (typeof value === 'string') {
    try {
      return JSON.parse(value);
    } catch {
      return fallback;
    }
  }
  return fallback;
}

function toJson(value, fallback) {
  const safe = value === undefined || value === null ? fallback : value;
  return JSON.stringify(safe);
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

// Convert Date / ISO string / YYYY-MM-DD into UTC 'YYYY-MM-DD HH:mm:ss' for MySQL DATETIME
function toMySqlDateTime(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return (
    `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ` +
    `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`
  );
}

function toIsoDate(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

function escapeLike(str) {
  return String(str || '').replace(/[\\%_]/g, (m) => `\\${m}`);
}

function withIdsAndTimestamps(row) {
  const idStr = String(row.id);
  return {
    id: idStr,
    _id: idStr,
    created_at: row.created_at || null,
    updated_at: row.updated_at || null,
    createdAt: toIsoDate(row.created_at),
    updatedAt: toIsoDate(row.updated_at),
  };
}

module.exports = {
  isValidId,
  toIntId,
  toIdStr,
  parseJson,
  toJson,
  toMySqlDateTime,
  toIsoDate,
  escapeLike,
  withIdsAndTimestamps,
};
