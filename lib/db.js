'use strict';
/* Storage adapter.
 *
 * Uses PostgreSQL when DATABASE_URL is set (what Replit gives you when you add a
 * database). Falls back to a local JSON file otherwise, so the project runs with
 * no setup at all for development.
 *
 * The JSON fallback is NOT suitable for production: on Replit Autoscale the
 * filesystem is not persisted between deployments. The server logs a warning. */

const fs = require('fs');
const path = require('path');

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
     id         TEXT PRIMARY KEY,
     email      TEXT UNIQUE NOT NULL,
     password   TEXT NOT NULL,
     created_at BIGINT NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS sessions (
     id         TEXT PRIMARY KEY,
     user_id    TEXT NOT NULL,
     expires_at BIGINT NOT NULL,
     created_at BIGINT NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS notes (
     user_id    TEXT NOT NULL,
     slug       TEXT NOT NULL,
     body       TEXT NOT NULL,
     updated_at BIGINT NOT NULL,
     PRIMARY KEY (user_id, slug)
   )`,
  `CREATE TABLE IF NOT EXISTS feedback (
     id         TEXT PRIMARY KEY,
     slug       TEXT,
     section    TEXT,
     message    TEXT NOT NULL,
     email      TEXT,
     user_id    TEXT,
     created_at BIGINT NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions (user_id)`
];

/* ---------------------------------------------------------------- Postgres */
function postgres(url) {
  const { Pool } = require('pg');
  const pool = new Pool({
    connectionString: url,
    ssl: /localhost|127\.0\.0\.1/.test(url) ? false : { rejectUnauthorized: false },
    max: 5
  });
  // pg uses $1, $2 …; the queries below are written with ? for portability.
  const adapt = sql => { let i = 0; return sql.replace(/\?/g, () => '$' + (++i)); };
  const run = async (sql, params = []) => (await pool.query(adapt(sql), params)).rows;

  return {
    kind: 'postgres',
    async init() { for (const stmt of SCHEMA) await pool.query(stmt); },

    async createUser(u) {
      await run('INSERT INTO users (id,email,password,created_at) VALUES (?,?,?,?)',
        [u.id, u.email, u.password, u.created_at]);
    },
    async userByEmail(email) {
      return (await run('SELECT * FROM users WHERE email = ?', [email]))[0] || null;
    },
    async userById(id) {
      return (await run('SELECT * FROM users WHERE id = ?', [id]))[0] || null;
    },

    async createSession(s) {
      await run('INSERT INTO sessions (id,user_id,expires_at,created_at) VALUES (?,?,?,?)',
        [s.id, s.user_id, s.expires_at, s.created_at]);
    },
    async session(id) {
      return (await run('SELECT * FROM sessions WHERE id = ?', [id]))[0] || null;
    },
    async deleteSession(id) { await run('DELETE FROM sessions WHERE id = ?', [id]); },
    async purgeSessions(now) { await run('DELETE FROM sessions WHERE expires_at < ?', [now]); },

    async putNote(userId, slug, body, updatedAt) {
      await run(
        `INSERT INTO notes (user_id,slug,body,updated_at) VALUES (?,?,?,?)
         ON CONFLICT (user_id,slug) DO UPDATE SET body = EXCLUDED.body, updated_at = EXCLUDED.updated_at`,
        [userId, slug, body, updatedAt]);
    },
    async note(userId, slug) {
      return (await run('SELECT * FROM notes WHERE user_id = ? AND slug = ?', [userId, slug]))[0] || null;
    },
    async notes(userId) {
      return run('SELECT * FROM notes WHERE user_id = ? ORDER BY updated_at DESC', [userId]);
    },
    async deleteNote(userId, slug) {
      await run('DELETE FROM notes WHERE user_id = ? AND slug = ?', [userId, slug]);
    },

    async addFeedback(f) {
      await run('INSERT INTO feedback (id,slug,section,message,email,user_id,created_at) VALUES (?,?,?,?,?,?,?)',
        [f.id, f.slug, f.section, f.message, f.email, f.user_id, f.created_at]);
    },
    async allFeedback(limit) {
      return run('SELECT * FROM feedback ORDER BY created_at DESC LIMIT ?', [limit]);
    }
  };
}

/* ------------------------------------------------------------- JSON file */
function jsonFile(file) {
  let data = { users: [], sessions: [], notes: [], feedback: [] };
  let writing = null, dirty = false;

  const load = () => {
    try { data = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (e) { /* first run */ }
    for (const k of ['users', 'sessions', 'notes', 'feedback']) if (!Array.isArray(data[k])) data[k] = [];
  };
  const flush = () => {
    if (writing) { dirty = true; return writing; }
    writing = (async () => {
      do {
        dirty = false;
        const tmp = file + '.' + process.pid + '.tmp';
        await fs.promises.mkdir(path.dirname(file), { recursive: true });
        await fs.promises.writeFile(tmp, JSON.stringify(data));
        await fs.promises.rename(tmp, file);   // atomic replace
      } while (dirty);
      writing = null;
    })();
    return writing;
  };

  return {
    kind: 'json-file',
    async init() { load(); },

    async createUser(u) {
      if (data.users.some(x => x.email === u.email)) { const e = new Error('duplicate'); e.code = 'DUP'; throw e; }
      data.users.push(u); await flush();
    },
    async userByEmail(email) { return data.users.find(u => u.email === email) || null; },
    async userById(id) { return data.users.find(u => u.id === id) || null; },

    async createSession(s) { data.sessions.push(s); await flush(); },
    async session(id) { return data.sessions.find(s => s.id === id) || null; },
    async deleteSession(id) {
      data.sessions = data.sessions.filter(s => s.id !== id); await flush();
    },
    async purgeSessions(now) {
      const before = data.sessions.length;
      data.sessions = data.sessions.filter(s => s.expires_at >= now);
      if (data.sessions.length !== before) await flush();
    },

    async putNote(userId, slug, body, updatedAt) {
      const row = data.notes.find(n => n.user_id === userId && n.slug === slug);
      if (row) { row.body = body; row.updated_at = updatedAt; }
      else data.notes.push({ user_id: userId, slug, body, updated_at: updatedAt });
      await flush();
    },
    async note(userId, slug) {
      return data.notes.find(n => n.user_id === userId && n.slug === slug) || null;
    },
    async notes(userId) {
      return data.notes.filter(n => n.user_id === userId)
                       .slice().sort((a, b) => b.updated_at - a.updated_at);
    },
    async deleteNote(userId, slug) {
      data.notes = data.notes.filter(n => !(n.user_id === userId && n.slug === slug));
      await flush();
    },

    async addFeedback(f) { data.feedback.push(f); await flush(); },
    async allFeedback(limit) {
      return data.feedback.slice().sort((a, b) => b.created_at - a.created_at).slice(0, limit);
    }
  };
}

module.exports = function open() {
  const url = process.env.DATABASE_URL;
  if (url) return postgres(url);
  console.warn(
    '[db] DATABASE_URL is not set — using a local JSON file.\n' +
    '     Fine for development. On Replit, add a PostgreSQL database before you\n' +
    '     deploy, or accounts and notes will be lost when the container restarts.');
  return jsonFile(process.env.DATA_FILE || path.join(__dirname, '..', 'data', 'store.json'));
};
