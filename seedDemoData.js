require('dotenv').config();
const bcrypt = require('bcryptjs');
const connectDB = require('./config/db');
const { closePool } = require('./config/db');
const SuperAdmin = require('./models/SuperAdmin');
const Library = require('./models/Library');
const Branch = require('./models/Branch');
const Seat = require('./models/Seat');
const Staff = require('./models/Staff');
const Student = require('./models/Student');
const Payment = require('./models/Payment');
const { generateReceiptNo } = require('./utils/messageTemplates');

const daysFromNow = (n) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return d;
};

async function seed() {
  await connectDB();

  // 1. Super Admin
  const adminEmail = (process.env.SUPERADMIN_EMAIL || 'admin@readflix.in').toLowerCase().trim();
  const adminPass = process.env.SUPERADMIN_PASSWORD || 'Admin@12345';
  await SuperAdmin.upsertByEmail({
    name: 'Super Admin',
    email: adminEmail,
    password_hash: await bcrypt.hash(adminPass, 10),
  });

  // Clean old demo org if re-running
  const oldLib = await Library.findByPhone('9999999991');
  if (oldLib) {
    await Library.deleteById(oldLib.id);
  }

  // 2. Demo Library (All 5 features ON)
  const lib = await Library.create({
    name: 'ReadFlix Pro Library',
    owner_name: 'Sourabh Owner',
    phone: '9999999991',
    email: 'owner@readflix.in',
    password_hash: await bcrypt.hash('Owner@123', 10),
    business_type: 'library',
    business_types: ['library'],
    features: {
      multi_branch: true,
      reserve_non_reserve: true,
      whatsapp_automation: true,
      whatsapp_bulk_only: true,
      staff_enabled: true,
    },
    registration_fee: 100,
    demo_enabled: true,
    demo_days: 3,
    reminder_time: '09:30',
    auto_receipt_wa: true,
  });

  // 3. Two Branches + Seats
  const b1 = await Branch.create({
    library_id: lib.id,
    name: 'Main Branch (Vijay Nagar)',
    total_seats: 20,
    max_non_reserved: 15,
    is_default: true,
  });
  const b2 = await Branch.create({
    library_id: lib.id,
    name: 'Branch 2 (Bhawarkua)',
    total_seats: 10,
    max_non_reserved: 10,
    is_default: false,
  });

  const b1Seats = await Seat.insertMany(
    Array.from({ length: 20 }, (_, i) => ({
      library_id: lib.id,
      branch_id: b1.id,
      seat_number: i + 1,
    }))
  );
  const b2Seats = await Seat.insertMany(
    Array.from({ length: 10 }, (_, i) => ({
      library_id: lib.id,
      branch_id: b2.id,
      seat_number: i + 1,
    }))
  );

  // 4. Staff (1 Limited, 1 Full Access)
  const staffHash = await bcrypt.hash('Staff@123', 10);
  await Staff.create({
    library_id: lib.id,
    name: 'Rahul Counter (Limited)',
    phone: '9000000001',
    password_hash: staffHash,
    branch_ids: [b1.id],
    is_full_access: false,
    permissions: {
      can_assign_student: true,
      can_renew_fee: true,
      can_vacate_student: false,
      can_reopen_student: true,
      can_view_payments: false,
      can_manage_seats: false,
      can_send_bulk_wa: false,
      can_edit_settings: false,
    },
  });
  await Staff.create({
    library_id: lib.id,
    name: 'Sneha Manager (Full)',
    phone: '9000000002',
    password_hash: staffHash,
    branch_ids: [],
    is_full_access: true,
  });

  // 5. Demo Students (Reserved, Non-Reserved, Demo, Expiring, Expired, Vacated)
  const rows = [
    { b: b1, seat: b1Seats[0], type: 'reserved', name: 'Aarav Sharma', phone: '9876543201', start: 6, dur: 12, fee: 900, exp: 25, mode: 'UPI' },
    { b: b1, seat: b1Seats[1], type: 'reserved', name: 'Priya Verma', phone: '9876543202', start: 0, dur: 24, fee: 1400, exp: 20, mode: 'Cash' },
    { b: b1, seat: b1Seats[2], type: 'reserved', name: 'Vikram Singh', phone: '9876543203', start: 6, dur: 12, fee: 900, exp: 2, mode: 'UPI' },
    { b: b1, seat: b1Seats[3], type: 'reserved', name: 'Karan Mehta', phone: '9876543204', start: 8, dur: 6, fee: 600, exp: -3, mode: 'Cash' },
    { b: b1, seat: b1Seats[4], type: 'reserved', name: 'Aditya Kumar', phone: '9876543205', start: 6, dur: 12, fee: 0, exp: 2, demo: true },
    { b: b1, seat: null, type: 'non_reserved', name: 'Sneha Gupta', phone: '9876543206', start: 6, dur: 12, fee: 700, exp: 18, mode: 'UPI' },
    { b: b1, seat: null, type: 'non_reserved', name: 'Rohan Patel', phone: '9876543207', start: 8, dur: 6, fee: 450, exp: 1, mode: 'Cash' },
    { b: b1, seat: null, type: 'non_reserved', name: 'Neha Tiwari', phone: '9876543208', start: 6, dur: 12, fee: 700, exp: -2, mode: 'Bank' },
    { b: b1, seat: b1Seats[5], type: 'reserved', name: 'Pooja Yadav', phone: '9876543209', start: 6, dur: 12, fee: 900, exp: -10, status: 'vacated' },
    { b: b1, seat: null, type: 'non_reserved', name: 'Manish Joshi', phone: '9876543210', start: 8, dur: 6, fee: 450, exp: -15, status: 'vacated' },
    { b: b2, seat: b2Seats[0], type: 'reserved', name: 'Ananya Jain', phone: '9876543211', start: 6, dur: 12, fee: 900, exp: 22, mode: 'UPI' },
    { b: b2, seat: null, type: 'non_reserved', name: 'Devansh Rao', phone: '9876543212', start: 6, dur: 12, fee: 700, exp: 15, mode: 'Cash' },
  ];

  for (const r of rows) {
    const joinDate = daysFromNow(-20);
    const expDate = daysFromNow(r.exp);
    const st = await Student.create({
      library_id: lib.id,
      branch_id: r.b.id,
      seat_type: r.type,
      seat_id: r.seat ? r.seat.id : null,
      seat_number: r.seat ? r.seat.seat_number : null,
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

    if (r.fee > 0) {
      await Payment.create({
        library_id: lib.id,
        branch_id: r.b.id,
        student_id: st.id,
        receipt_no: generateReceiptNo(),
        student_name: st.name,
        student_phone: st.phone,
        seat_type: r.type,
        seat_number: st.seat_number,
        join_date: joinDate,
        expiry_date: expDate,
        type: 'join',
        amount: r.fee,
        payment_mode: r.mode || 'Cash',
        months: 1,
        collected_by: 'Sourabh Owner',
        paid_at: joinDate,
      });
    }
  }

  console.log('Demo data seeded!');
  console.log('Owner Login  -> 9999999991 / Owner@123');
  console.log('Staff (Ltd)  -> 9000000001 / Staff@123');
  console.log('Staff (Full) -> 9000000002 / Staff@123');
  console.log(`Super Admin  -> ${adminEmail} / ${adminPass}`);
}

seed()
  .then(async () => {
    await closePool();
    process.exit(0);
  })
  .catch(async (e) => {
    console.error(e);
    await closePool();
    process.exit(1);
  });
