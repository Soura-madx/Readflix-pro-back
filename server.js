require('dotenv').config();
const path = require('path');
const express = require('express');
const cors = require('cors');
const connectDB = require('./config/db');
const { initAllWhatsAppSessionsOnBoot } = require('./utils/whatsappBot');
const { startDailyReminderScheduler } = require('./jobs/dailyReminder');

process.on('unhandledRejection', (err) => {
  console.error('[UnhandledRejection]', err?.message || err);
});

const app = express();

const allowedOrigins = (process.env.CLIENT_URL || 'http://localhost:5173')
  .split(',')
  .map((s) => s.trim().replace(/\/+$/, ''))
  .filter(Boolean);

const corsOptions = {
  origin: (origin, cb) => {
    if (!origin) return cb(null, true);
    const cleanOrigin = origin.replace(/\/+$/, '');
    if (allowedOrigins.includes(cleanOrigin) || allowedOrigins.includes('*')) {
      return cb(null, true);
    }
    console.warn(`[CORS] Blocked origin: ${origin} | Allowed: ${allowedOrigins.join(', ')}`);
    return cb(null, false);
  },
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  credentials: true,
};

app.use(cors(corsOptions));
app.options('*', cors(corsOptions));
app.use(express.json());
app.use(express.json({ limit: '2mb' }))

app.get('/api/health', (req, res) =>
  res.json({ ok: true, service: 'ReadFlix Pro SaaS', db: 'mysql' })
);

app.use('/api/auth', require('./routes/auth'));
app.use('/api/superadmin', require('./routes/superAdmin'));
app.use('/api/branches', require('./routes/branches'));
app.use('/api/staff', require('./routes/staff'));
app.use('/api/seats', require('./routes/seats'));
app.use('/api/students', require('./routes/students'));
app.use('/api/payments', require('./routes/payments'));
app.use('/api/library', require('./routes/library'));
app.use('/api/whatsapp', require('./routes/whatsapp'));
app.use('/api/enquiries', require('./routes/enquiries'));

// --- React Frontend Static Serve ---
const distPath = path.join(__dirname, 'client_build');
app.use(express.static(distPath));

// Saare non-API GET routes ko React index.html par bhejo (Express 4 & 5 safe)
app.get(/^(?!\/api).*/, (req, res) => {
  res.sendFile(path.join(distPath, 'index.html'));
});

app.use((err, req, res, _next) => {
  console.error(err);
  if (err.code === 'ER_DUP_ENTRY') {
    return res.status(400).json({ message: 'Duplicate entry: record already exists' });
  }
  res.status(err.status || 500).json({ message: err.message || 'Server error' });
});

const PORT = process.env.PORT || 5000;
connectDB()
  .then(async () => {
    app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
    try {
      await initAllWhatsAppSessionsOnBoot();
    } catch (err) {
      console.error('[WA-BOOT] Error:', err.message);
    }
    startDailyReminderScheduler();
  })
  .catch((err) => {
    console.error('Startup failed:', err);
    process.exit(1);
  });