const {
  default: makeWASocket,
  DisconnectReason,
  fetchLatestBaileysVersion,
  initAuthCreds,
  BufferJSON,
  proto,
} = require('@whiskeysockets/baileys');
const pino = require('pino');
const QRCode = require('qrcode');
const WaAuth = require('../models/WaAuth');
const Library = require('../models/Library');

const sessions = new Map();

function getSessionObj(libraryId) {
  const key = String(libraryId);
  if (!sessions.has(key)) {
    sessions.set(key, {
      sock: null,
      status: 'disconnected', // 'disconnected' | 'connecting' | 'qr' | 'connected'
      qr: null,
      phone: '',
      error: '',
      isStarting: false,
      reconnectTimer: null,
    });
  }
  return sessions.get(key);
}

function dataUrlToBuffer(dataUrl) {
  if (!dataUrl || typeof dataUrl !== 'string') return null;
  const m = dataUrl.match(/^data:(image\/(?:png|jpeg|jpg|webp));base64,(.+)$/i);
  if (!m) return null;
  try {
    return {
      mimetype: m[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : m[1].toLowerCase(),
      buffer: Buffer.from(m[2], 'base64'),
    };
  } catch {
    return null;
  }
}

async function useMySqlAuthState(libraryId) {
  const writeData = async (data, key) => {
    const str = JSON.stringify(data, BufferJSON.replacer);
    await WaAuth.upsert(libraryId, key, str);
  };

  const readData = async (key) => {
    const doc = await WaAuth.get(libraryId, key);
    if (!doc) return null;
    return JSON.parse(doc.value, BufferJSON.reviver);
  };

  const removeData = async (key) => {
    await WaAuth.deleteOne(libraryId, key);
  };

  const creds = (await readData('creds')) || initAuthCreds();

  return {
    state: {
      creds,
      keys: {
        get: async (type, ids) => {
          const data = {};
          await Promise.all(
            ids.map(async (id) => {
              let value = await readData(`${type}-${id}`);
              if (type === 'app-state-sync-key' && value) {
                value = proto.Message.AppStateSyncKeyData.fromObject(value);
              }
              data[id] = value;
            })
          );
          return data;
        },
        set: async (data) => {
          const tasks = [];
          for (const category in data) {
            for (const id in data[category]) {
              const value = data[category][id];
              const key = `${category}-${id}`;
              tasks.push(value ? writeData(value, key) : removeData(key));
            }
          }
          await Promise.all(tasks);
        },
      },
    },
    saveCreds: () => writeData(creds, 'creds'),
  };
}

function cleanupSocket(session) {
  if (session.reconnectTimer) {
    clearTimeout(session.reconnectTimer);
    session.reconnectTimer = null;
  }
  if (session.sock) {
    try {
      session.sock.ev.removeAllListeners();
      session.sock.end();
    } catch {}
    session.sock = null;
  }
}

async function startWhatsAppBot(libraryId, forceFresh = false) {
  const session = getSessionObj(libraryId);
  if (session.isStarting) return;
  if (!forceFresh && session.status === 'connected' && session.sock) return;

  session.isStarting = true;
  session.error = '';

  try {
    cleanupSocket(session);
    if (forceFresh) {
      await WaAuth.deleteByLibrary(libraryId);
    }

    session.status = 'connecting';
    session.qr = null;

    const { state, saveCreds } = await useMySqlAuthState(libraryId);
    const { version } = await fetchLatestBaileysVersion();
    console.log(`[WA:${libraryId}] Starting with WA Web v${version.join('.')}`);

    const currentSock = makeWASocket({
      version,
      auth: state,
      logger: pino({ level: 'fatal' }),
      printQRInTerminal: false,
      browser: ['Ubuntu', 'Chrome', '20.0.04'],
      syncFullHistory: false,
    });

    session.sock = currentSock;
    currentSock.ev.on('creds.update', () => {
      Promise.resolve(saveCreds()).catch((err) =>
        console.error(`[WA:${libraryId}] saveCreds error:`, err.message)
      );
    });

    currentSock.ev.on('connection.update', async (update) => {
      if (session.sock !== currentSock) return;
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        session.status = 'qr';
        session.error = '';
        session.qr = await QRCode.toDataURL(qr);
        console.log(`[WA:${libraryId}] QR ready to scan`);
      }

      if (connection === 'open') {
        session.status = 'connected';
        session.qr = null;
        session.error = '';
        const jid = currentSock?.user?.id || '';
        session.phone = jid.split(':')[0] || jid.split('@')[0] || '';
        console.log(`[WA:${libraryId}] Connected as ${session.phone}`);
      }

      if (connection === 'close') {
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const reasonMsg = lastDisconnect?.error?.message || 'Connection closed';
        const loggedOut = statusCode === DisconnectReason.loggedOut;

        console.error(`[WA:${libraryId}] Closed | code=${statusCode} | ${reasonMsg}`);
        session.status = 'disconnected';
        session.qr = null;
        session.phone = '';
        session.error = `${statusCode ? `(${statusCode}) ` : ''}${reasonMsg}`;

        if (statusCode === 440) {
          session.error = '(440) Conflict: Doosra server ya library same WhatsApp number chala rahi hai';
        } else if (loggedOut || statusCode === 401) {
          try {
            await WaAuth.deleteByLibrary(libraryId);
          } catch (err) {
            console.error(`[WA:${libraryId}] WaAuth cleanup error:`, err.message);
          }
        } else if (statusCode !== 405) {
          session.reconnectTimer = setTimeout(() => startWhatsAppBot(libraryId, false), 5000);
        }
      }
    });
  } catch (err) {
    session.error = err.message;
    session.status = 'disconnected';
    console.error(`[WA:${libraryId}] Boot error:`, err.message);
  } finally {
    session.isStarting = false;
  }
}

async function disconnectWhatsAppBot(libraryId) {
  const session = getSessionObj(libraryId);
  try {
    if (session.sock) await session.sock.logout();
  } catch {}
  cleanupSocket(session);
  await WaAuth.deleteByLibrary(libraryId);
  session.status = 'disconnected';
  session.qr = null;
  session.phone = '';
  session.error = '';
}

function getWhatsAppStatus(libraryId) {
  const s = getSessionObj(libraryId);
  return { status: s.status, qr: s.qr, phone: s.phone, error: s.error };
}

async function sendWhatsAppMessage(libraryId, phone10, text, imageDataUrl = null) {
  const s = getSessionObj(libraryId);
  if (!s.sock || s.status !== 'connected') {
    return { sent: false, reason: 'WhatsApp not connected' };
  }
  const clean = String(phone10 || '').replace(/\D/g, '').slice(-10);
  if (clean.length !== 10) return { sent: false, reason: 'Invalid phone number' };

  try {
    const jid = `91${clean}@s.whatsapp.net`;
    const img = dataUrlToBuffer(imageDataUrl);
    if (img) {
      await s.sock.sendMessage(jid, {
        image: img.buffer,
        mimetype: img.mimetype,
        caption: text,
      });
    } else {
      await s.sock.sendMessage(jid, { text });
    }
    return { sent: true };
  } catch (err) {
    console.error(`[WA:${libraryId}] SEND ERROR -> 91${clean}:`, err?.data || err?.output || err);
    return { sent: false, reason: err.message };
  }
}

async function sendBulkWhatsAppMessages(libraryId, items) {
  const results = { total: items.length, sent: 0, failed: 0, details: [] };
  let defaultQr = null;
  try {
    const lib = await Library.findById(libraryId);
    if (lib?.payment_qr) defaultQr = lib.payment_qr;
  } catch {}

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const qrImg = item.image !== undefined ? item.image : defaultQr;
    const r = await sendWhatsAppMessage(libraryId, item.phone, item.text, qrImg);
    if (r.sent) results.sent += 1;
    else results.failed += 1;
    results.details.push({ name: item.name, phone: item.phone, ...r });

    if (i < items.length - 1) {
      const delayMs = 6000 + Math.floor(Math.random() * 4000);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  return results;
}

async function initAllWhatsAppSessionsOnBoot() {
  const libs = await Library.findAllWaEnabled();

  console.log(`[WA-BOOT] Found ${libs.length} WA-enabled active librarie(s).`);
  for (const lib of libs) {
    const hasCreds = await WaAuth.hasCreds(lib.id);
    if (hasCreds) {
      console.log(`[WA-BOOT] "${lib.name}" (${lib.id}) -> saved creds found, reconnecting...`);
      startWhatsAppBot(lib.id, false);
    } else {
      console.log(`[WA-BOOT] "${lib.name}" (${lib.id}) -> SKIPPED (no creds in wa_auth; scan QR in Settings).`);
    }
  }
}

module.exports = {
  startWhatsAppBot,
  disconnectWhatsAppBot,
  getWhatsAppStatus,
  sendWhatsAppMessage,
  sendBulkWhatsAppMessages,
  initAllWhatsAppSessionsOnBoot,
};
