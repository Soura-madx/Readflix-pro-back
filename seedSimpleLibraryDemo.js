require('dotenv').config();
const bcrypt = require('bcryptjs');
const connectDB = require('./config/db');
const { closePool } = require('./config/db');
const Library = require('./models/Library');
const Branch = require('./models/Branch');
const Seat = require('./models/Seat');
const Student = require('./models/Student');
const Payment = require('./models/Payment');

const daysFromNow = (n) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return d;
};

let rcCounter = 2001;
const nextReceipt = () => {
  const ist = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
  const ymd = `${String(ist.getUTCFullYear()).slice(-2)}${String(ist.getUTCMonth() + 1).padStart(2, '0')}${String(ist.getUTCDate()).padStart(2, '0')}`;
  return `RF-${ymd}-${rcCounter++}`;
};

async function seedSimpleLibraryDemo() {
  await connectDB();

  const DEMO_PHONE = '9797979797';
  const oldLib = await Library.findByPhone(DEMO_PHONE);
  if (oldLib) {
    await Library.deleteById(oldLib.id);
  }

  const lib = await Library.create({
    name: 'Saraswati Study Library',
    owner_name: 'Vikash Verma',
    phone: DEMO_PHONE,
    email: 'owner@saraswatilibrary.in',
    password_hash: await bcrypt.hash('Demo@123', 10),
    business_type: 'library',
    business_types: ['library'],
    features: {
      multi_branch: false,
      reserve_non_reserve: false,
      whatsapp_automation: false,
      whatsapp_bulk_only: false,
      staff_enabled: false,
    },
    upi_id: 'saraswatilibrary@okaxis',
    registration_fee: 100,
    demo_enabled: true,
    demo_days: 3,
    late_fee_grace_days: 5,
    late_fee_amount: 100,
    auto_receipt_wa: false,
    slot_plans: [
      { hours: 6, monthly_fee: 550, non_reserved_fee: 550 },
      { hours: 12, monthly_fee: 900, non_reserved_fee: 900 },
      { hours: 24, monthly_fee: 1400, non_reserved_fee: 1400 },
    ],
    offers: [
      { label: '3 Months 10% Off', type: 'percent', value: 10, hours: 0, min_months: 3, new_only: false },
      { label: 'New Admission ₹100 Off', type: 'flat', value: 100, hours: 0, min_months: 1, new_only: true },
    ],
  });

  const branch = await Branch.create({
    library_id: lib.id,
    name: 'Main Reading Hall',
    total_seats: 20,
    max_non_reserved: 0,
    is_default: true,
  });

  const seats = await Seat.insertMany(
    Array.from({ length: 20 }, (_, i) => ({
      library_id: lib.id,
      branch_id: branch.id,
      seat_number: i + 1,
    }))
  );

  const rows = [
    { seat: seats[0], name: 'Aman Sharma', phone: '9826100001', start: 6, dur: 6, fee: 550, join: -40, exp: 20, mode: 'UPI', renewed: true },
    { seat: seats[0], name: 'Neha Patidar', phone: '9826100002', start: 12, dur: 6, fee: 550, join: -10, exp: 20, mode: 'Cash' },
    { seat: seats[1], name: 'Rohit Thakur', phone: '9826100003', start: 0, dur: 24, fee: 1400, join: -50, exp: 10, mode: 'UPI', renewed: true },
    { seat: seats[2], name: 'Kunal Joshi', phone: '9826100004', start: 6, dur: 12, fee: 900, join: -28, exp: 2, mode: 'Cash' },
    { seat: seats[3], name: 'Deepak Malviya', phone: '9826100005', start: 6, dur: 12, fee: 900, join: -37, exp: -7, mode: 'UPI' },
    { seat: seats[4], name: 'Priya Soni', phone: '9826100006', start: 8, dur: 12, fee: 0, join: -1, exp: 2, demo: true },
    { seat: seats[5], name: 'Ankit Yadav', phone: '9826100007', start: 6, dur: 12, fee: 900, join: -6, exp: 24, mode: 'UPI' },
    { seat: seats[6], name: 'Sakshi Gupta', phone: '9826100008', start: 0, dur: 24, fee: 1400, join: -12, exp: 18, mode: 'Bank' },
    { seat: seats[7], name: 'Mohit Tiwari', phone: '9826100009', start: 6, dur: 12, fee: 900, join: -60, exp: 1, mode: 'Cash', renewed: true, lateFinePaid: 100 },
    { seat: seats[8], name: 'Ritu Chouhan', phone: '9826100010', start: 14, dur: 6, fee: 550, join: -3, exp: 27, mode: 'UPI' },
    { seat: seats[9], name: 'Harsh Solanki', phone: '9826100011', start: 6, dur: 12, fee: 900, join: -15, exp: 15, mode: 'Cash' },
    { seat: seats[14], name: 'Manish Dubey', phone: '9826100012', start: 6, dur: 12, fee: 900, join: -70, exp: -10, status: 'vacated' },
    { seat: seats[15], name: 'Pooja Rathore', phone: '9826100013', start: 8, dur: 6, fee: 550, join: -65, exp: -15, status: 'vacated' },
  ];

  for (const r of rows) {
    const joinDate = daysFromNow(r.join);
    const expDate = daysFromNow(r.exp);

    const st = await Student.create({
      library_id: lib.id,
      branch_id: branch.id,
      seat_type: 'reserved',
      seat_id: r.seat.id,
      seat_number: r.seat.seat_number,
      name: r.name,
      phone: r.phone,
      start_hour: r.start,
      duration_hours: r.dur,
      plan_months: 1,
      fee_amount: r.fee,
      is_demo: Boolean(r.demo),
      join_date: joinDate,
      expiry_date: expDate,
      status: r.status || 'active',
      vacated_at: r.status === 'vacated' ? daysFromNow(-5) : null,
    });

    if (r.fee > 0 && r.status !== 'vacated') {
      await Payment.create({
        library_id: lib.id,
        branch_id: branch.id,
        student_id: st.id,
        receipt_no: nextReceipt(),
        student_name: st.name,
        student_phone: st.phone,
        seat_type: 'reserved',
        seat_number: st.seat_number,
        join_date: joinDate,
        expiry_date: expDate,
        type: 'join',
        amount: r.fee,
        late_fee: 0,
        payment_mode: r.mode || 'Cash',
        months: 1,
        collected_by: 'Vikash Verma',
        paid_at: daysFromNow(Math.max(-10, r.join)),
      });

      if (r.renewed) {
        const fine = r.lateFinePaid || 0;
        await Payment.create({
          library_id: lib.id,
          branch_id: branch.id,
          student_id: st.id,
          receipt_no: nextReceipt(),
          student_name: st.name,
          student_phone: st.phone,
          seat_type: 'reserved',
          seat_number: st.seat_number,
          join_date: joinDate,
          expiry_date: expDate,
          type: 'renew',
          amount: r.fee + fine,
          late_fee: fine,
          payment_mode: r.mode || 'UPI',
          months: 1,
          collected_by: 'Vikash Verma',
          paid_at: daysFromNow(-2),
        });
      }
    }
  }

  console.log('\nSimple Library Demo Seeded Successfully!');
  console.log('-------------------------------------------');
  console.log('Library Name : Saraswati Study Library');
  console.log('Owner Login  : 9797979797 / Demo@123');
  console.log('-------------------------------------------\n');
}

seedSimpleLibraryDemo()
  .then(async () => {
    await closePool();
    process.exit(0);
  })
  .catch(async (err) => {
    console.error('Seed failed:', err);
    await closePool();
    process.exit(1);
  });
