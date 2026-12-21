const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function startOfDayIST(date = new Date()) {
  const shifted = new Date(new Date(date).getTime() + IST_OFFSET_MS);
  shifted.setUTCHours(0, 0, 0, 0);
  return new Date(shifted.getTime() - IST_OFFSET_MS);
}

function getISTDateString() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

function getISTTimeHHMM() {
  return new Date().toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    hourCycle: 'h23',
    timeZone: 'Asia/Kolkata',
  });
}

function daysLeft(expiryDate, now = new Date()) {
  if (!expiryDate) return 999;
  return Math.round((startOfDayIST(expiryDate) - startOfDayIST(now)) / DAY_MS);
}

function expiryInfo(expiryDate) {
  const days_left = daysLeft(expiryDate);
  let color_status = 'active';
  if (days_left < 0) color_status = 'expired';
  else if (days_left <= 3) color_status = 'expiring';
  return { days_left, color_status };
}

function fmtDate(d) {
  if (!d) return '-';
  return new Date(d).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  });
}

module.exports = {
  startOfDayIST,
  getISTDateString,
  getISTTimeHHMM,
  daysLeft,
  expiryInfo,
  fmtDate,
};
