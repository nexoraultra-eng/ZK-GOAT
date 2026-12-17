# ZK Bot v2.3.0 — Changelog (by ZK Zihad)

## 🔐 Facebook login fix (false "cookie invalid")

- **Root cause:** the old cookie pre-check (`bot/login/checkLiveCookie.js`)
  used axios against mbasic and declared the cookie invalid whenever 3
  markup markers were missing — and `login.js` then threw
  `COOKIE_INVALID` **without ever attempting the real FCA login**. From
  datacenter IPs (Render/Railway) Facebook often serves checkpoint or
  login markup to mbasic, so structurally valid cookies were rejected
  instantly.
- **New classifier:** `checkLiveCookie` now uses global `fetch`, follows
  redirects manually, and returns `{ status, detail }` with status one
  of `valid` / `checkpoint` / `logged-out` / `unknown`
  (`isLive()` kept for boolean callers).
- **Login no longer gated:** `login.js` logs the pre-check classification
  and the cookie key names (never values), then always attempts the real
  FCA login. Checkpoint failures log a clear fix line (approve the
  login alert / clear the checkpoint in the Facebook app, then redeploy).
- **Retry backoff:** waiting-mode login retries escalate
  10m → 20m → 40m → 60m (cap) on repeated cookie/checkpoint failures and
  reset after a successful login.
- **Session guard updated:** `zkFca.checkSessionLive` maps the classifier
  to `checkpoint` / `auth` / `network` classes, so inconclusive probes
  no longer look like dead sessions.
- **`BOT_UA` env var:** override `facebookAccount.userAgent` from hosting
  Variables so the bot can present the same user-agent the cookie was
  exported from (fewer checkpoints). Documented in `.env.example` and
  `DEPLOY.md`.

## 🆕 New commands (original, no API keys)

| Command | Kaj | Source |
|---|---|---|
| `/namaz [city]` | Prayer times + next prayer + Hijri date | Aladhan API |
| `/quran [surah:ayah]` | Random or specific ayah, Arabic + Bangla | AlQuran Cloud |
| `/lyrics <song> [- artist]` | Song lyrics (truncated if very long) | LRCLIB |
| `/songinfo <song>` | Song info + cover art + 30s preview link | iTunes Search |

All four were live-tested against their real APIs and mock-tested
through `onStart`.

## ✅ Verification

- Classifier mock tests: valid / checkpoint / logged-out / unknown
  fixtures all pass; live mbasic probe with a fake cookie returns a
  classification instead of throwing.
- `BOT_UA` bootstrap test: env value lands in
  `config.facebookAccount.userAgent`.
- Boot smoke (no cookie): waiting mode engages, dashboard binds PORT.
- `node --check` clean across the tree.

## ⚠️ Still unverified

- Live Messenger login with a real account (needs the bot account's
  checkpoint cleared and a fresh cookie; the pre-check can no longer
  block it, but Facebook may still checkpoint datacenter IPs).
- Effect animation remains Meta client/server-dependent.
