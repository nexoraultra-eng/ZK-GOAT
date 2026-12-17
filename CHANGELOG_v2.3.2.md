# ZK Bot v2.3.2 — credential-login fallback (by ZK Zihad)

## Problem

On Render (v2.3.1), cookie login succeeds but Facebook refuses the
session for messaging (`[auth]` session-not-accepted, getSeqId
1357004) across repeated re-logins — and no login alert appears in
the bot account's notifications to approve. The exported cookie's
session is not honoured from the host's datacenter IP.

## Fix

- **Credential-login fallback**: when the cookie session is refused
  for messaging with an auth/checkpoint class (post-login
  verification gate or FCA login refusal), the bot now logs in with
  email/password **from the host itself** via the existing
  `getFbstate` flow (`getAppStateFromEmail`), establishing a fresh
  session bound to the host IP. On success the fresh fbstate is
  persisted to `account.txt` (existing refresh mechanism) and the
  normal cookie login + verification flow re-runs.
- **Credentials from env only**: `FB_EMAIL` + `FB_PASSWORD` host
  Variables, applied by `zkEnv.js` into the runtime config at
  startup. Both or neither; values are never logged. Never commit
  them; use a spare alt account.
- **No hot loops**: at most one credential attempt per recovery
  cycle; the cycle resets on recovery re-login, waiting-mode retry,
  verification success, or a healthy listen. Attempts are
  time-boxed (120s).
- **Checkpoint/2FA handling**: a checkpoint/2FA on the credential
  login logs a clear "approve in the Facebook app" line and falls
  back to the existing cookie recovery loop (1m → 3m → 10m → 30m
  backoff unchanged).
- Cookie path remains primary; all v2.3.1 behaviour (pre-check,
  verification gate, recovery backoff, key-names-only logging,
  dashboard binding) is preserved.
- **Missing dependency fixed**: the upstream `loginMbasic.js`
  fallback inside `getAppStateFromEmail` requires `request-promise`,
  which was never declared — the credential path would have died
  with `Cannot find module 'request-promise'` on the host. Declared
  `request-promise@^4.2.6` (found by boot test).

## Files

- `bot/login/zkCredentialFallback.js` (new) — fallback policy
- `bot/login/login.js` — wiring (verification + login-error paths)
- `zkEnv.js` — `FB_EMAIL`/`FB_PASSWORD` env mapping
- `.env.example`, `DEPLOY.md`, `RAILWAY_DEPLOY.md` — docs
- `tests/zk-credential-fallback.test.js` (new) — 15 mock tests
- `package.json` / `package-lock.json` — 2.3.2

## Setup (optional)

Set `FB_EMAIL` and `FB_PASSWORD` (bot alt account) in your hosting
Variables (Railway/Render/Replit Secrets/VPS `.env`), then
restart/redeploy. A checkpoint/2FA may still require approval in
the Facebook app on the bot account.
