const { fmtDate } = require('./dates');

function spaceUnit(businessType) {
  if (businessType === 'hostel') return 'Bed';
  if (businessType === 'coaching') return 'Batch Seat';
  return 'Seat';
}

function generateReceiptNo() {
  // Always compute date segment in IST to avoid UTC day shift between 12:00 AM and 5:30 AM IST
  const ist = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
  const ymd = `${String(ist.getUTCFullYear()).slice(-2)}${String(ist.getUTCMonth() + 1).padStart(2, '0')}${String(ist.getUTCDate()).padStart(2, '0')}`;
  const rand = Math.floor(1000 + Math.random() * 9000);
  return `RF-${ymd}-${rand}`;
}

function buildReceiptMessage({
  library,
  branch,
  student,
  amount,
  lateFee = 0,
  paymentMode,
  type,
  receiptNo,
  months = 1,
  offerLabel = '',
  discountAmount = 0,
  shiftSummary = '',
}) {
  const unit = spaceUnit(library.business_type);
  const seatText =
    student.seat_type === 'non_reserved'
      ? 'Non-Reserved (Flexible)'
      : `${unit} #${student.seat_number}`;
  const title =
    type === 'renew'
      ? 'Fee Renewal Receipt'
      : type === 'reopen'
      ? 'Welcome Back — Re-Admission Receipt'
      : type === 'shift_extra'
      ? 'Shift Upgrade Receipt'
      : 'Admission & Fee Receipt';

  const feeNum = Number(amount || 0);
  const lateNum = Number(lateFee || 0);
  const discNum = Number(discountAmount || 0);

  const lines = [
    `*${library.name}*${branch && library.features?.multi_branch ? ` (${branch.name})` : ''}`,
    `${title}`,
    receiptNo ? `Receipt No: *${receiptNo}*` : null,
    `------------------------`,
    `Name: *${student.name}*`,
    `Allocation: ${seatText}${shiftSummary ? ` · ${shiftSummary}` : ''}`,
    Number(months) > 1 ? `Duration: ${Number(months)} months` : null,
    offerLabel
      ? `Offer Applied: ${offerLabel}${discNum > 0 ? ` (Saved ₹${discNum})` : ''}`
      : null,
    lateNum > 0
      ? `Fee: ₹${feeNum} | Late Fee: ₹${lateNum}`
      : null,
    lateNum > 0
      ? `Total Paid: *₹${feeNum + lateNum}* (${paymentMode})`
      : `Amount Paid: *₹${feeNum}* (${paymentMode})`,
    `Join Date: ${fmtDate(student.join_date)}`,
    `Valid Till: *${fmtDate(student.expiry_date)}*`,
    `------------------------`,
    `Thank you! Wishing you focused & productive study.`,
  ].filter(Boolean);

  return lines.join('\n');
}

function buildReminderMessage({ library, branch, student, daysLeft }) {
  const unit = spaceUnit(library.business_type);
  const seatText =
    student.seat_type === 'non_reserved'
      ? 'Non-Reserved plan'
      : `${unit} #${student.seat_number}`;

  const grace = Number(library.late_fee_grace_days ?? 5);
  const fineAmt = Number(library.late_fee_amount ?? 0);
  const overdueDays = daysLeft < 0 ? Math.abs(daysLeft) : 0;
  const fineApplies = fineAmt > 0 && overdueDays > grace;

  const statusLine =
    daysLeft < 0
      ? `your ${seatText} membership expired *${overdueDays} day(s) ago* (${fmtDate(student.expiry_date)}).`
      : daysLeft === 0
      ? `your ${seatText} membership expires *today* (${fmtDate(student.expiry_date)}).`
      : `your ${seatText} membership will expire in *${daysLeft} day(s)* (${fmtDate(student.expiry_date)}).`;

  const lines = [
    `Namaste *${student.name}*,`,
    `A gentle reminder from *${library.name}*${branch && library.features?.multi_branch ? ` (${branch.name})` : ''}:`,
    statusLine,
    fineApplies
      ? `Note: ${grace} din ka grace period cross ho chuka hai, isliye *₹${fineAmt} late fee* applicable hai.`
      : fineAmt > 0 && daysLeft <= 0
      ? `Note: Expiry ke ${grace} din ke andar fee jama na karne par *₹${fineAmt} late fee* lagegi.`
      : null,
    library.upi_id ? `UPI ID: *${library.upi_id}*` : null,
    `Please renew your fee at your convenience to continue without interruption. Thank you!`,
  ].filter(Boolean);

  return lines.join('\n\n');
}

module.exports = { buildReceiptMessage, buildReminderMessage, generateReceiptNo };
