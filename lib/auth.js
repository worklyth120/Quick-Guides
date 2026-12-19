'use strict';
/* Identity.
 *
 * ── THE ONE FUNCTION THAT MATTERS ───────────────────────────────────────────
 * Everything downstream asks `getUserId(req)` and nothing else. It returns a
 * stable string id for the signed-in user, or null.
 *
 * This file ships a complete working session login so the app runs standalone.
 * To hand identity over to the auth you already have on quickguidesformedicine.com,
 * replace the body of getUserId with whatever your existing session exposes —
 * e.g.  return req.session?.userId ?? null;
 * — and stop mounting `router` in server.js. Nothing else changes, and the notes
 * already stored keep working as long as the id is the same.
 * ────────────────────────────────────────────────────────────────────────────
 */

const crypto = require('crypto');
const express = require('express');

const SESSION_COOKIE = 'qg_session';
const SESSION_DAYS = 30;
const MIN_PASSWORD = 10;

const SECRET = process.env.SESSION_SECRET;
if (!SECRET) {
  if (process.env.NODE_ENV === 'production') {
    console.error('[auth] SESSION_SECRET is required in production. Refusing to start.');
    process.exit(1);
  }
  console.warn('[auth] SESSION_SECRET not set — using an ephemeral development secret.\n' +
               '       Everyone is signed out whenever the server restarts.');
}
const secret = SECRET || crypto.randomBytes(32).toString('hex');

/* ------------------------------------------------------------- passwords */
// scrypt via node:crypto — no native dependency, no third-party crypto.
const SCRYPT = { N: 16384, r: 8, p: 1, len: 64 };

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, SCRYPT.len,
    { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: 64 * 1024 * 1024 });
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('hex'), hash.toString('hex')].join('$');
}

function verifyPassword(password, stored) {
  try {
    const [scheme, N, r, p, saltHex, hashHex] = String(stored).split('$');
    if (scheme !== 'scrypt') return false;
    const expected = Buffer.from(hashHex, 'hex');
    const actual = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length,
      { N: +N, r: +r, p: +p, maxmem: 64 * 1024 * 1024 });
    return crypto.timingSafeEqual(expected, actual);
  } catch (e) { return false; }
}

/* -------------------------------------------------------------- sessions */
// The cookie holds a random token. The database stores only its HMAC, so a
// database leak does not hand anybody a usable session.
const tokenId = token => crypto.createHmac('sha256', secret).update(token).digest('hex');

function cookieOptions(req) {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: req.protocol === 'https',
    maxAge: SESSION_DAYS * 24 * 60 * 60 * 1000,
    path: '/'
  };
}

async function issueSession(db, req, res, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  await db.createSession({
    id: tokenId(token),
    user_id: userId,
    expires_at: now + SESSION_DAYS * 24 * 60 * 60 * 1000,
    created_at: now
  });
  res.cookie(SESSION_COOKIE, token, cookieOptions(req));
}

/* ------------------------------------------------------ the seam: getUserId */
function attach(db) {
  return async function resolveUser(req, res, next) {
    req.userId = null;
    const token = req.cookies && req.cookies[SESSION_COOKIE];
    if (token) {
      try {
        const row = await db.session(tokenId(token));
        if (row && row.expires_at > Date.now()) req.userId = row.user_id;
      } catch (e) { /* treat as signed out */ }
    }
    next();
  };
}

const getUserId = req => req.userId || null;

const requireAuth = (req, res, next) => {
  if (!getUserId(req)) return res.status(401).json({ error: 'not_signed_in' });
  next();
};

/* ---------------------------------------------------------- rate limiting */
const attempts = new Map();
const WINDOW = 15 * 60 * 1000, MAX_ATTEMPTS = 10;

function rateLimited(key) {
  const now = Date.now();
  const rec = attempts.get(key);
  if (!rec || now - rec.first > WINDOW) { attempts.set(key, { first: now, n: 1 }); return false; }
  rec.n += 1;
  return rec.n > MAX_ATTEMPTS;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of attempts) if (now - v.first > WINDOW) attempts.delete(k);
}, WINDOW).unref();

/* -------------------------------------------------------------- validation */
const normalizeEmail = e => String(e || '').trim().toLowerCase();
const emailOk = e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 254;

/* ------------------------------------------------------------------ routes */
function router(db) {
  const r = express.Router();

  r.post('/signup', async (req, res) => {
    const email = normalizeEmail(req.body && req.body.email);
    const password = String((req.body && req.body.password) || '');
    if (!emailOk(email)) return res.status(400).json({ error: 'invalid_email' });
    if (password.length < MIN_PASSWORD) {
      return res.status(400).json({ error: 'weak_password', message: `Use at least ${MIN_PASSWORD} characters.` });
    }
    if (rateLimited('signup:' + req.ip)) return res.status(429).json({ error: 'too_many_attempts' });

    try {
      if (await db.userByEmail(email)) return res.status(409).json({ error: 'email_taken' });
      const user = {
        id: crypto.randomUUID(),
        email,
        password: hashPassword(password),
        created_at: Date.now()
      };
      await db.createUser(user);
      await issueSession(db, req, res, user.id);
      res.status(201).json({ user: { id: user.id, email: user.email } });
    } catch (e) {
      if (e && (e.code === 'DUP' || e.code === '23505')) return res.status(409).json({ error: 'email_taken' });
      console.error('[auth] signup failed:', e.message);
      res.status(500).json({ error: 'server_error' });
    }
  });

  r.post('/signin', async (req, res) => {
    const email = normalizeEmail(req.body && req.body.email);
    const password = String((req.body && req.body.password) || '');
    if (rateLimited('signin:' + req.ip + ':' + email)) {
      return res.status(429).json({ error: 'too_many_attempts' });
    }
    try {
      const user = await db.userByEmail(email);
      // Always run a verification so the response time does not reveal whether
      // the account exists.
      const ok = user
        ? verifyPassword(password, user.password)
        : verifyPassword(password, hashPassword(crypto.randomBytes(8).toString('hex')));
      if (!user || !ok) return res.status(401).json({ error: 'bad_credentials' });

      await issueSession(db, req, res, user.id);
      res.json({ user: { id: user.id, email: user.email } });
    } catch (e) {
      console.error('[auth] signin failed:', e.message);
      res.status(500).json({ error: 'server_error' });
    }
  });

  r.post('/signout', async (req, res) => {
    const token = req.cookies && req.cookies[SESSION_COOKIE];
    if (token) { try { await db.deleteSession(tokenId(token)); } catch (e) {} }
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    res.json({ ok: true });
  });

  r.get('/me', async (req, res) => {
    const id = getUserId(req);
    if (!id) return res.json({ user: null });
    try {
      const user = await db.userById(id);
      res.json({ user: user ? { id: user.id, email: user.email } : null });
    } catch (e) {
      res.json({ user: null });
    }
  });

  return r;
}

module.exports = { attach, getUserId, requireAuth, router, hashPassword, verifyPassword, SESSION_COOKIE };
