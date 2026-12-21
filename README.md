# Quick Guides

A 54-page internal medicine reference for hospitalist clinicians and trainees,
organised around what you are actually doing rather than by specialty, with a
private notes layer on every section that follows the user across devices.

> **The clinical content is draft and has not been reviewed by a clinician.**
> Every page carries that notice. It must not be used to guide care until a
> named physician has reviewed and dated each page.

## Running it

```bash
npm install
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"   # SESSION_SECRET
npm start
```

On Replit: import the repo, add a **PostgreSQL** database (Replit sets
`DATABASE_URL`), then add `SESSION_SECRET` in Secrets. Press Run.

Without `DATABASE_URL` the server falls back to a JSON file so it runs with no
setup — fine for development, but Autoscale deployments do not keep the
filesystem, so accounts would be lost. Add the database before deploying.

## Closed preview

Set `PREVIEW_CODE` and the whole site is gated: a visitor enters the shared code
once, and a 90-day cookie remembers them. The code is not an account and not a
password — it exists to keep unreviewed clinical content off the open web while
invited readers go through it. `robots.txt` disallows everything and every page
carries `noindex`.

To open the site to everyone: remove `PREVIEW_CODE`, delete `public/robots.txt`,
drop the `noindex` meta tag, and redeploy. No code changes, no migration, and
existing accounts are untouched.

### Error reports

Every page carries a **"Something here is wrong — tell us"** control that posts to
`/api/feedback`. It deliberately does **not** require an account: making someone
sign up before they can report a wrong dose would mean fewer wrong doses reported.

Set `ADMIN_EMAIL` and sign in as that account to read reports at `GET /api/feedback`.

## Layout

```
server.js        express app, static hosting, route mounting
lib/db.js        storage adapter — PostgreSQL, or a JSON file for development
lib/auth.js      passwords, sessions, the getUserId seam  ← read this first
lib/notes.js     /api/notes, scoped to the signed-in user
public/index.html  the whole front end: 54 pages, search, notes, account
public/card-deck.pdf  printable cross-cover deck, generated from the same content
```

## The content

All 54 pages live in four arrays near the top of the `<script>` block in
`public/index.html`:

| Array       | Pages | Template                                        |
|-------------|-------|-------------------------------------------------|
| `PAGES`     | 32    | cross-cover — ask / start / can't miss / orders |
| `ADMIT`     | 8     | admissions — workup / orders / A&P / rounds     |
| `ROUND`     | 8     | daily skills — why / how / pitfalls / template  |
| `DISCHARGE` | 6     | discharge skills — same shape as rounding       |

Each page is a plain object. Editing a line means editing that line; there is no
template to touch. Adding a page means copying an object — it appears in the
index, in search and in My Brain automatically.

Section layout is declared, not hard-coded: `SECTIONS`, `SECTIONS_ADMIT` and
`SECTIONS_SKILL` each list `{key, title, type}`, where `type` is one of
`list`, `pairs`, `flags`, `text`, `pre`. A new section is one line.

## Identity

`lib/auth.js` exposes **one** function that everything downstream depends on:

```js
const getUserId = req => req.userId || null;
```

It ships with a complete session login so the app stands alone. To hand identity
to a different auth system later, change that function's body and stop mounting
`auth.router`. Notes keep working as long as the id stays the same.

### What the auth actually does

- Passwords hashed with **scrypt** (`node:crypto`) — no third-party crypto, no
  native dependency. Minimum 10 characters.
- Sessions are random 32-byte tokens in an **httpOnly, SameSite=Lax** cookie.
  The database stores only an HMAC of the token, so a database leak does not
  hand anyone a usable session.
- Sign-in runs a hash verification even when the account does not exist, so the
  response time does not reveal which emails are registered.
- Rate limited to 10 attempts per 15 minutes per IP and email.
- `SESSION_SECRET` is **required** in production — the server refuses to start
  without it.
- Every notes route is scoped to `getUserId(req)`. There is no path by which one
  user can read another's notes, and no admin read path.

## Storage tiers in the front end

The page picks one at startup and everything downstream is indifferent:

1. **Server API** — signed in; notes follow the user across devices
2. **Claude artifact database** — when the file runs as an artifact
3. **localStorage** — always available; per-browser, no account

Notes written before signing in are offered for upload on first sign-in, so
nothing a user wrote is silently lost.

## Before this goes in front of anyone

1. A named physician reviewer and a review date on every page
2. Medical disclaimer and privacy policy on the site
3. Per-page `<title>` and meta description — currently one title for all 54
4. Server-side rendering if the pages are meant to be found in search
