'use strict';
/* Preview gate.
 *
 * While PREVIEW_CODE is set, the site is closed: a visitor must enter the shared
 * code once before they can read anything. The code goes to your community; it
 * is not a user account and it is not a password. It exists to keep 54 pages of
 * unreviewed clinical content off the open web while the people you trust read it.
 *
 * To open the site to everyone later, remove PREVIEW_CODE and redeploy. Nothing
 * else changes — no code edit, no migration, and existing accounts are unaffected. */

const crypto = require('crypto');

const CODE = process.env.PREVIEW_CODE || '';
const COOKIE = 'qg_preview';
const DAYS = 90;

const secret = process.env.SESSION_SECRET || 'preview-development-only';
const stamp = () => crypto.createHmac('sha256', secret).update('preview:' + CODE).digest('hex').slice(0, 32);

const enabled = () => !!CODE;

// Constant-time compare so the code cannot be guessed a character at a time.
function sameCode(given) {
  const a = Buffer.from(String(given || ''));
  const b = Buffer.from(CODE);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

const GATE = code => `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Quick Guides \u2014 preview</title>
<style>
:root{--bg:#f7f8fc;--surface:#fff;--line:#e5e7eb;--ink:#111827;--ink2:#4b5563;--ink3:#9ca3af;
--indigo:#4f46e5;--amber:#92400e;--amber-soft:#fffbeb;--amber-line:#fde68a}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);display:grid;place-items:center;min-height:100vh;padding:24px;
font:16px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;-webkit-font-smoothing:antialiased}
.card{max-width:430px;width:100%;background:var(--surface);border:1px solid var(--line);border-radius:14px;
padding:28px 26px;box-shadow:0 1px 2px rgba(16,24,40,.05)}
.brand{font-weight:800;font-size:19px;letter-spacing:-.025em;margin:0 0 20px;
background:linear-gradient(90deg,#60a5fa,#a78bfa 30%,#fb7185 64%,#fcd34d);
-webkit-background-clip:text;background-clip:text;color:transparent}
h1{font-size:23px;line-height:1.2;letter-spacing:-.02em;margin:0 0 8px}
p{color:var(--ink2);font-size:14.5px;margin:0 0 16px}
label{display:block;font-size:12px;font-weight:700;color:var(--ink2);margin:0 0 5px;letter-spacing:.02em}
input{width:100%;padding:12px;border:1px solid var(--line);border-radius:9px;font:16px inherit;background:var(--bg);outline:none}
input:focus{border-color:var(--indigo);box-shadow:0 0 0 3px #eef2ff}
button{width:100%;margin-top:14px;padding:12px;border:0;border-radius:9px;cursor:pointer;color:#fff;font:inherit;font-weight:700;
background:linear-gradient(90deg,#4f46e5,#d946a6 55%,#f59e0b)}
.note{background:var(--amber-soft);border:1px solid var(--amber-line);color:var(--amber);
border-radius:9px;padding:11px 13px;font-size:13px;line-height:1.5;margin:0 0 18px}
.err{color:#b91c1c;font-size:13.5px;margin:12px 0 0}
.foot{color:var(--ink3);font-size:12px;margin:18px 0 0;line-height:1.5}
</style></head><body>
<div class="card">
  <p class="brand">Quick Guides</p>
  <div class="note"><strong>Closed preview.</strong> The clinical content here is a draft and has not been
  reviewed by a clinician. It is open to invited readers so that errors are found before anyone relies on it.</div>
  <h1>Enter your access code</h1>
  <p>Your code was shared with the Quick Guides community. It is not an account \u2014 you can create one later
  if you want your notes to follow you between devices.</p>
  <form method="POST" action="/api/preview">
    <label for="c">Access code</label>
    <input id="c" name="code" autocomplete="off" autocapitalize="off" autofocus required>
    <button type="submit">Enter</button>
    ${code === 'bad' ? '<p class="err">That code is not right.</p>' : ''}
  </form>
  <p class="foot">If you do not have a code and think you should, ask in the community.</p>
</div></body></html>`;

function middleware() {
  return function gate(req, res, next) {
    if (!enabled()) return next();
    if (req.path === '/api/preview' || req.path === '/api/health' || req.path === '/robots.txt') return next();
    if (req.cookies && req.cookies[COOKIE] === stamp()) return next();

    if (req.path.startsWith('/api/')) return res.status(403).json({ error: 'preview_only' });
    res.status(401).type('html').send(GATE(req.query.e === '1' ? 'bad' : ''));
  };
}

function routes(express) {
  const r = express.Router();
  r.post('/', express.urlencoded({ extended: false }), (req, res) => {
    const code = (req.body && req.body.code) || (req.query && req.query.code);
    if (!sameCode(code)) return res.redirect(303, '/?e=1');
    res.cookie(COOKIE, stamp(), {
      httpOnly: true, sameSite: 'lax', secure: req.protocol === 'https',
      maxAge: DAYS * 24 * 60 * 60 * 1000, path: '/'
    });
    res.redirect(303, '/');
  });
  return r;
}

module.exports = { middleware, routes, enabled };
