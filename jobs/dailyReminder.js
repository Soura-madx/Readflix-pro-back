const cron = require('node-cron');
const Library = require('../models/Library');
const Branch = require('../models/Branch');
const Student = require('../models/Student');
const { getISTDateString, getISTTimeHHMM, daysLeft } = require('../utils/dates');
const { buildReminderMessage } = require('../utils/messageTemplates');
const { sendWhatsAppMessage, getWhatsAppStatus } = require('../utils/whatsappBot');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const runningLibraries = new Set();
const retryAfterMap = new Map(); // libraryId -> timestamp ms

async function runRemindersForLibrary(
  library,
  branchFilterId = null,
  { force = false, source = 'manual' } = {}
) {
  const libKey = String(library._id);
  if (runningLibraries.has(libKey)) {
    return {
      total: 0,
      sent: 0,
      failed: 0,
      alreadyReminded: 0,
      outOfRange: 0,
      skipped: true,
      reason: 'Already running',
    };
  }

  const wa = getWhatsAppStatus(library._id);
  if (wa.status !== 'connected') {
    console.log(`[AutoReminder:${library.name}] Skipped (${source}): WhatsApp status is "${wa.status}"`);
    return {
      total: 0,
      sent: 0,
      failed: 0,
      alreadyReminded: 0,
      outOfRange: 0,
      skipped: true,
      reason: `WhatsApp status is ${wa.status}`,
    };
  }

  runningLibraries.add(libKey);
  try {
    const todayStr = getISTDateString();

    const [students, branches] = await Promise.all([
      Student.find({
        library_id: library._id,
        branch_id: branchFilterId || undefined,
        status: 'active',
      }),
      Branch.findByLibrary(library._id),
    ]);
    const branchMap = new Map(branches.map((b) => [String(b._id), b]));

    const grace = Number(library.late_fee_grace_days ?? 5);
    const maxOverdue = force ? 30 : Math.max(15, grace + 1);

    let alreadyReminded = 0;
    let outOfRange = 0;
    let missingInfo = 0;
    const targets = [];

    console.log(
      `\n[AutoReminder:${library.name}] START (${source}) | date=${todayStr} | branch=${branchFilterId || 'ALL'} | force=${force} | active=${students.length}`
    );

    for (const s of students) {
      if (!s.phone || !s.expiry_date) {
        missingInfo++;
        console.log(`  SKIP (missing phone/expiry): ${s.name}`);
        continue;
      }
      if (!force && s.last_reminded_date === todayStr) {
        alreadyReminded++;
        console.log(`  SKIP (already reminded today): ${s.name}`);
        continue;
      }

      const d = daysLeft(s.expiry_date);
      const shouldRemind = force
        ? d <= 3 && d >= -maxOverdue
        : s.is_demo
        ? d <= 1 && d >= -3
        : d <= 3 && d >= -maxOverdue;

      if (!shouldRemind) {
        outOfRange++;
        console.log(
          `  SKIP (daysLeft=${d}, demo=${Boolean(s.is_demo)}, allowed -${maxOverdue}..${s.is_demo && !force ? 1 : 3}): ${s.name}`
        );
        continue;
      }

      console.log(`  TARGET (daysLeft=${d}, demo=${Boolean(s.is_demo)}): ${s.name} (${s.phone})`);
      targets.push({ student: s, d });
    }

    let sent = 0;
    let failed = 0;
    const details = [];

    for (let i = 0; i < targets.length; i++) {
      const { student: s, d } = targets[i];
      const text = buildReminderMessage({
        library,
        branch: branchMap.get(String(s.branch_id)),
        student: s,
        daysLeft: d,
      });

      const res = await sendWhatsAppMessage(
  library._id,
  s.phone,
  text,
  library.payment_qr || null
);
      if (res.sent) {
        await Student.updateLastReminded(s.id, todayStr);
        sent++;
        console.log(`[AutoReminder:${library.name}] Sent to ${s.name} (${s.phone}) | daysLeft=${d}`);
      } else {
        failed++;
        console.log(`[AutoReminder:${library.name}] Failed for ${s.name}: ${res.reason}`);
      }
      details.push({ name: s.name, phone: s.phone, ...res });

      if (i < targets.length - 1) {
        const delayMs = 6000 + Math.floor(Math.random() * 4000);
        await sleep(delayMs);
      }
    }

    console.log(
      `[AutoReminder:${library.name}] DONE (${source}) -> Active=${students.length}, Targets=${targets.length}, Sent=${sent}, Failed=${failed}, AlreadyReminded=${alreadyReminded}, OutOfRange=${outOfRange}, MissingInfo=${missingInfo}`
    );
    return { total: targets.length, sent, failed, alreadyReminded, outOfRange, missingInfo, details };
  } finally {
    runningLibraries.delete(libKey);
  }
}

function startDailyReminderScheduler() {
  console.log('[AutoReminder] Multi-tenant cron scheduler initialized.');
  cron.schedule('* * * * *', async () => {
    try {
      const todayIST = getISTDateString();
      const nowHHMM = getISTTimeHHMM();

      const libraries = await Library.findDueForAutoReminder(todayIST);

      for (const lib of libraries) {
        const id = String(lib._id);
        const targetTime = lib.reminder_time || '09:30';
        if (nowHHMM < targetTime) continue;
        if (runningLibraries.has(id)) continue;
        if (Date.now() < (retryAfterMap.get(id) || 0)) continue;

        const wa = getWhatsAppStatus(lib._id);
        if (wa.status !== 'connected') {
          console.log(`[AutoReminder:${lib.name}] Waiting for WA connection at ${nowHHMM} IST (status=${wa.status})...`);
          retryAfterMap.set(id, Date.now() + 5 * 60 * 1000);
          continue;
        }

        console.log(`[AutoReminder:${lib.name}] Triggered at ${nowHHMM} IST (Target: ${targetTime} IST).`);
        const res = await runRemindersForLibrary(lib, null, { force: false, source: 'auto-cron' });

        if (!res.skipped && (res.total === 0 || res.sent > 0)) {
          await Library.updateLastAutoReminderDate(lib.id, todayIST);
          retryAfterMap.delete(id);
        } else if (!res.skipped) {
          console.error(`[AutoReminder:${lib.name}] All sends failed; retrying in 10 min.`);
          retryAfterMap.set(id, Date.now() + 10 * 60 * 1000);
        }
      }
    } catch (err) {
      console.error('[AutoReminder] Scheduler error:', err.message);
    }
  });
}

module.exports = { startDailyReminderScheduler, runRemindersForLibrary };
