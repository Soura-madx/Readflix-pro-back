require('dotenv').config();
const bcrypt = require('bcryptjs');
const connectDB = require('./config/db');
const { closePool } = require('./config/db');
const SuperAdmin = require('./models/SuperAdmin');

(async () => {
  try {
    await connectDB();
    const email = (process.env.SUPERADMIN_EMAIL || 'admin@readflix.in').toLowerCase().trim();
    const password = process.env.SUPERADMIN_PASSWORD || 'Admin@12345';
    const password_hash = await bcrypt.hash(password, 10);

    await SuperAdmin.upsertByEmail({ name: 'Super Admin', email, password_hash });
    console.log(`Super Admin ready -> ${email} / ${password}`);
  } finally {
    await closePool();
  }
  process.exit(0);
})().catch((err) => {
  console.error('Super Admin seed failed:', err);
  process.exit(1);
});
