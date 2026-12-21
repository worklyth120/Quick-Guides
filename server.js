'use strict';
const path = require('path');
const express = require('express');

const openDb = require('./lib/db');
const auth = require('./lib/auth');
const notesRouter = require('./lib/notes');
const feedbackRouter = require('./lib/feedback');
const preview = require('./lib/preview');

const app = express();
const db = openDb();

app.set('trust proxy', 1);              // Replit terminates TLS in front of you
app.disable('x-powered-by');

app.use(express.json({ limit: '128kb' }));
app.use(cookies);

// Minimal cookie parsing — avoids a dependency for the one cookie we use.
function cookies(req, res, next) {
  req.cookies = {};
  const header = req.headers.cookie;
  if (header) {
    for (const part of header.split(';')) {
      const i = part.indexOf('=');
      if (i < 0) continue;
      const k = part.slice(0, i).trim();
      try { req.cookies[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch (e) {}
    }
  }
  res.cookie = (name, value, opts = {}) => {
    const bits = [`${name}=${encodeURIComponent(value)}`, `Path=${opts.path || '/'}`];
    if (opts.maxAge) bits.push(`Max-Age=${Math.floor(opts.maxAge / 1000)}`);
    if (opts.httpOnly !== false) bits.push('HttpOnly');
    if (opts.secure) bits.push('Secure');
    bits.push(`SameSite=${opts.sameSite || 'Lax'}`);
    res.append('Set-Cookie', bits.join('; '));
  };
  res.clearCookie = (name, opts = {}) =>
    res.append('Set-Cookie', `${name}=; Path=${opts.path || '/'}; Max-Age=0; HttpOnly; SameSite=Lax`);
  next();
}

app.use('/api/preview', preview.routes(express));
app.use(preview.middleware());          // everything below is behind the gate

app.use(auth.attach(db));

app.use('/api/auth', auth.router(db));
app.use('/api/notes', notesRouter(db));
app.use('/api/feedback', feedbackRouter(db));

app.get('/api/health', (req, res) => res.json({ ok: true, storage: db.kind, preview: preview.enabled() }));

app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));
app.get('/paged', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.use((req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'not_found' });
  res.status(404).sendFile(path.join(__dirname, 'public', 'index.html'));
});

const PORT = process.env.PORT || 3000;

(async () => {
  try {
    await db.init();
    await db.purgeSessions(Date.now());
    setInterval(() => db.purgeSessions(Date.now()).catch(() => {}), 60 * 60 * 1000).unref();
    app.listen(PORT, '0.0.0.0', () =>
      console.log(`Quick Guides listening on ${PORT} — storage: ${db.kind}` +
        (preview.enabled() ? ' — PREVIEW GATE ON' : ' — open to the public')));
  } catch (e) {
    console.error('Failed to start:', e.message);
    process.exit(1);
  }
})();
