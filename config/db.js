const mysql = require('mysql2/promise');

let pool = null;

function createPoolInstance() {
  const host = process.env.DB_HOST || 'localhost';
  const port = Number(process.env.DB_PORT || 3306);
  const database = process.env.DB_NAME;
  const user = process.env.DB_USER;
  const password = process.env.DB_PASSWORD ?? '';

  if (!database || !user) {
    throw new Error('DB_NAME and DB_USER are required in .env for MySQL connection');
  }

  const opts = {
    host,
    port,
    user,
    password,
    database,
    waitForConnections: true,
    connectionLimit: Number(process.env.DB_CONNECTION_LIMIT || 10),
    queueLimit: 0,
    decimalNumbers: true,
    timezone: 'Z',
    charset: 'utf8mb4',
    connectTimeout: 10000,
    enableKeepAlive: true,
    keepAliveInitialDelay: 10000,
  };

  if (String(process.env.DB_SSL || '').toLowerCase() === 'true') {
    opts.ssl = { rejectUnauthorized: false };
  }

  const p = mysql.createPool(opts);

  // Force UTC per connection so TIMESTAMP / CURRENT_TIMESTAMP stay consistent with JS Date epochs
  if (p.pool && typeof p.pool.on === 'function') {
    p.pool.on('connection', (conn) => {
    conn.query("SET time_zone = '+00:00'", (err) => {
      if (err) console.warn('[MySQL] Could not set session time_zone:', err.message);
    });
  });
  }

  return p;
}

function getPool() {
  if (!pool) {
    pool = createPoolInstance();
  }
  return pool;
}

async function query(sql, params = []) {
  const [rows] = await getPool().query(sql, params);
  return rows;
}

async function execute(sql, params = []) {
  const [result] = await getPool().execute(sql, params);
  return result;
}

async function withTransaction(fn) {
  const conn = await getPool().getConnection();
  try {
    await conn.beginTransaction();
    const res = await fn(conn);
    await conn.commit();
    return res;
  } catch (err) {
    try {
      await conn.rollback();
    } catch {}
    throw err;
  } finally {
    conn.release();
  }
}

async function connectDB() {
  const p = getPool();
  await p.query('SELECT 1');
  console.log(`MySQL connected (${process.env.DB_HOST || 'localhost'}:${process.env.DB_PORT || 3306}/${process.env.DB_NAME})`);
  return p;
}

async function closePool() {
  if (pool) {
    await pool.end();
    pool = null;
  }
}

module.exports = connectDB;
module.exports.connectDB = connectDB;
module.exports.getPool = getPool;
module.exports.query = query;
module.exports.execute = execute;
module.exports.withTransaction = withTransaction;
module.exports.closePool = closePool;
