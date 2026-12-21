const { query, execute } = require('../config/db');
const { toIntId } = require('../utils/sql');

const WaAuth = {
  async get(libraryId, authKey) {
    const libId = toIntId(libraryId);
    if (!libId || !authKey) return null;
    const rows = await query(
      'SELECT auth_key, auth_value FROM wa_auth WHERE library_id = ? AND auth_key = ? LIMIT 1',
      [libId, String(authKey)]
    );
    if (!rows[0]) return null;
    return { key: rows[0].auth_key, value: rows[0].auth_value };
  },

  async upsert(libraryId, authKey, authValue) {
    const libId = toIntId(libraryId);
    if (!libId || !authKey) return;
    await execute(
      `INSERT INTO wa_auth (library_id, auth_key, auth_value)
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE auth_value = VALUES(auth_value)`,
      [libId, String(authKey), String(authValue)]
    );
  },

  async deleteOne(libraryId, authKey) {
    const libId = toIntId(libraryId);
    if (!libId || !authKey) return;
    await execute('DELETE FROM wa_auth WHERE library_id = ? AND auth_key = ?', [
      libId,
      String(authKey),
    ]);
  },

  async deleteByLibrary(libraryId) {
    const libId = toIntId(libraryId);
    if (!libId) return;
    await execute('DELETE FROM wa_auth WHERE library_id = ?', [libId]);
  },

  async hasCreds(libraryId) {
    const row = await this.get(libraryId, 'creds');
    return Boolean(row);
  },
};

module.exports = WaAuth;
