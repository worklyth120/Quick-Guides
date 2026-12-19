'use strict';
/* Notes API. Every route is scoped to getUserId(req) — a user can only ever
 * read or write rows under their own id. There is no admin read path. */

const express = require('express');
const { getUserId, requireAuth } = require('./auth');

const SLUG = /^[a-z0-9][a-z0-9-]{0,80}$/;        // matches the page slugs in the app
const MAX_NOTE_BYTES = 64 * 1024;                 // per page, generous for prose
const MAX_SECTIONS = 40;

function parseBody(row) {
  if (!row) return null;
  try { return JSON.parse(row.body); } catch (e) { return null; }
}

function clean(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const sections = {};
  const src = payload.sections && typeof payload.sections === 'object' ? payload.sections : {};
  let n = 0;
  for (const key of Object.keys(src)) {
    if (++n > MAX_SECTIONS) break;
    if (!/^[a-z][a-z0-9_]{0,40}$/.test(key)) continue;
    const text = String(src[key] == null ? '' : src[key]);
    if (text.trim()) sections[key] = text;
  }
  return {
    sections,
    title: String(payload.title || '').slice(0, 200),
    kind: String(payload.kind || '').slice(0, 40),
    updated: Date.now()
  };
}

module.exports = function notesRouter(db) {
  const r = express.Router();
  r.use(requireAuth);

  r.get('/', async (req, res) => {
    try {
      const rows = await db.notes(getUserId(req));
      res.json({
        notes: rows.map(row => ({ slug: row.slug, ...(parseBody(row) || {}) }))
                   .filter(n => n.sections && Object.keys(n.sections).length)
      });
    } catch (e) {
      console.error('[notes] list failed:', e.message);
      res.status(500).json({ error: 'server_error' });
    }
  });

  r.get('/:slug', async (req, res) => {
    if (!SLUG.test(req.params.slug)) return res.status(400).json({ error: 'bad_slug' });
    try {
      const row = await db.note(getUserId(req), req.params.slug);
      res.json({ note: parseBody(row) });
    } catch (e) {
      console.error('[notes] read failed:', e.message);
      res.status(500).json({ error: 'server_error' });
    }
  });

  r.put('/:slug', async (req, res) => {
    if (!SLUG.test(req.params.slug)) return res.status(400).json({ error: 'bad_slug' });
    const doc = clean(req.body);
    if (!doc) return res.status(400).json({ error: 'bad_body' });

    const body = JSON.stringify(doc);
    if (Buffer.byteLength(body) > MAX_NOTE_BYTES) return res.status(413).json({ error: 'too_large' });

    try {
      if (!Object.keys(doc.sections).length) {
        await db.deleteNote(getUserId(req), req.params.slug);   // empty means delete
        return res.json({ note: null });
      }
      await db.putNote(getUserId(req), req.params.slug, body, doc.updated);
      res.json({ note: doc });
    } catch (e) {
      console.error('[notes] write failed:', e.message);
      res.status(500).json({ error: 'server_error' });
    }
  });

  r.delete('/:slug', async (req, res) => {
    if (!SLUG.test(req.params.slug)) return res.status(400).json({ error: 'bad_slug' });
    try {
      await db.deleteNote(getUserId(req), req.params.slug);
      res.json({ ok: true });
    } catch (e) {
      res.status(500).json({ error: 'server_error' });
    }
  });

  return r;
};
