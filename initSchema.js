require('dotenv').config();
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');

(async () => {
  const host = process.env.DB_HOST || 'localhost';
  const port = Number(process.env.DB_PORT || 3306);
  const database = process.env.DB_NAME;
  const user = process.env.DB_USER;
  const password = process.env.DB_PASSWORD ?? '';

  if (!database || !user) {
    throw new Error('DB_NAME and DB_USER are required in .env');
  }

  const sqlPath = path.join(__dirname, 'schema.sql');
  const sql = fs.readFileSync(sqlPath, 'utf8');

  const conn = await mysql.createConnection({
    host,
    port,
    user,
    password,
    database,
    multipleStatements: true,
    charset: 'utf8mb4',
  });

  try {
    await conn.query(sql);
    const [tables] = await conn.query('SHOW TABLES');
    console.log(`Schema initialized! Tables (${tables.length}):`, tables.map((r) => Object.values(r)[0]).join(', '));
  } finally {
    await conn.end();
  }
})().catch((err) => {
  console.error('Schema init failed:', err.message);
  process.exit(1);
});
