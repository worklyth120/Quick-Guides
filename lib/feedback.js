'use strict';
/* Error reports from preview readers.
 *
 * Deliberately open to anyone who got through the preview gate — requiring an
 * account to report a clinical error would mean fewer errors reported, which is
 * the opposite of what a preview is for. */

const crypto = require('crypto');
const express = require('express');
const { getUserId } = require('./auth');

const MAX_MESSAGE = 4000;
const recent = new Map();                       // ip -> {first, n}
const WINDOW = 10 * 60 * 1000, MAX_PER_WINDOW = 20;

function flooding(ip) {
  const now = Date.now(), rec = recent.get(ip);
  if (!rec || now - rec.first > WINDOW) { recent.set(ip, { first: now, n: 1 }); return false; }
  rec.n += 1;
  return rec.n > MAX_PER_WINDOW;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of recent) if (now - v.first > WINDOW) recent.delete(k);
}, WINDOW).unref();

module.exports = function feedbackRouter(db) {
  const r = express.Router();

  r.post('/', async (req, res) => {
    const message = String((req.body && req.body.message) || '').trim();
    if (!message) return res.status(400).json({ error: 'empty' });
    if (message.length > MAX_MESSAGE) return res.status(413).json({ error: 'too_long' });
    if (flooding(req.ip)) return res.status(429).json({ error: 'too_many' });

    try {
      await db.addFeedback({
        id: crypto.randomUUID(),
        slug: String((req.body && req.body.slug) || '').slice(0, 100) || null,
        section: String((req.body && req.body.section) || '').slice(0, 60) || null,
        message,
        email: String((req.body && req.body.email) || '').slice(0, 254) || null,
        user_id: getUserId(req),
        created_at: Date.now()
      });
      res.status(201).json({ ok: true });
    } catch (e) {
      console.error('[feedback] write failed:', e.message);
      res.status(500).json({ error: 'server_error' });
    }
  });

  // Reading reports needs ADMIN_EMAIL to be set and that account to be signed in.
  r.get('/', async (req, res) => {
    const admin = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
    if (!admin) return res.status(404).json({ error: 'not_found' });
    const id = getUserId(req);
    if (!id) return res.status(401).json({ error: 'not_signed_in' });
    try {
      const user = await db.userById(id);
      if (!user || user.email.toLowerCase() !== admin) return res.status(403).json({ error: 'forbidden' });
      res.json({ feedback: await db.allFeedback(500) });
    } catch (e) {
      res.status(500).json({ error: 'server_error' });
    }
  });

  return r;
};
