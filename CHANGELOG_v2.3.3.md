# ZK Bot v2.3.3 — mbasic credential-login fix + log redaction (by ZK Zihad)

Urgent fix for two live failures on Render (v2.3.2):

1. The credential-login fallback never reached Facebook: it POSTed to
   `https://mbasic.facebook.comundefined` (`ENOTFOUND`) because the old
   obfuscated `loginMbasic` module string-concatenated an undefined form
   action onto the host.
2. **Security leak:** the raw request-promise error — including the login
   form with the Facebook email and password in plaintext — was printed
   into the hosting logs.

## Changes

- **`bot/login/loginMbasic.js` — rewritten from scratch** (the old
  70 KB obfuscated/eval-packed module is gone). Plain fetch-based mbasic
  login: parses the real login form (action + hidden `lsd`/`jazoest`/
  `m_ts`/`li` fields), resolves the action with `new URL(action, base)`
  and falls back to `/login/device-based/regular/login/` when the action
  is missing/invalid/off-host — the POST URL is always a valid https
  facebook.com URL. Manual redirects with a cookie jar; outcomes
  classified as success (`c_user` → appstate), checkpoint, two-factor
  (`approvals_code`, TOTP secret supported), wrong-password, unknown.
  Errors are plain `Error` objects with a name and a safe message only.
  Proxy note: the fetch login does not support proxies (the
  m.facebook.com path already ran with the proxy first).
- **`logger/zkSanitize.js` (new) + `logger/log.js`** — every log message
  and error argument now passes through a sanitizer: registered secret
  values (account email/password/2FA secret, including URL-encoded
  forms) are scrubbed, credential patterns (`pass=`, `encpass=`, cookie
  values, `access_token=`, `fb_dtsg`) are scrubbed even unregistered,
  and `Error` objects are reduced to `Name: safe message` (+ primitive
  code fields) — request options, form bodies, headers and response
  payloads are never printed. Plain objects are shallow-summarised with
  sensitive keys and appstate cookie values redacted.
- **`bot/login/login.js`** — registers the account email/password/2FA
  secret with the sanitizer (config + account.txt paths); the
  `ACCOUNT INFO` line no longer prints the email; credential-path error
  logs use `safeErrorMessage()`; the GBAN catch no longer `console.log`s
  a raw error. Fallback policy unchanged: cookie path primary, one
  credential attempt per recovery cycle, verification gate, backoff.
- **`bot/login/getFbstate1.js`** — `LOGIN_FAILED` no longer attaches the
  raw response (set-cookie headers/page bodies) to the error.
- **`bot/login/handlerWhenListenHasError.js`** — mail/Telegram/Discord
  error reports now carry only the sanitized one-line message instead
  of raw error JSON/stack traces.
- **`bot/login/loadScripts.js`** — script-load errors print sanitized.
- **`package.json` / `package-lock.json`** — 2.3.3.

## Action required (user)

The v2.3.2 leak means the Facebook password may exist in earlier Render
log history. **Change the bot account's Facebook password**, then update
it wherever it is stored (Render `FB_PASSWORD` variable recommended —
host Variables only, never commit). The repo stays private, but log
history is the exposure here, so rotation is the safe move.

## Verification

- `node --test tests/zk-mbasic-login.test.js` — 16/16 pass (URL
  resolution incl. the exact `...undefined` regression, form parsing,
  classification, success/checkpoint/wrong-password/2FA flows with a
  fake fetch, and redaction: request-promise-style errors, appstate
  values, and live logger output contain no email/password/cookie).
- Regression: `tests/zk-recovery.test.js` + `tests/zk-credential-fallback.test.js`
  — 23/23 pass.
- `node --check` on 220 JS files — 0 failures.
- Boot smoke (no cookie/creds): waiting mode, dashboard `GET / → 200`,
  `/uptime → 200`, "Will retry login in 10 minutes."

## Unverified

- Live credential login against real Facebook (needs the user's real
  credentials on the host; by design never handled here). Facebook may
  still checkpoint the host-IP login — the bot now classifies and logs
  exactly that and keeps the cookie recovery loop running.
- mbasic form shape can change; the parser tolerates missing actions
  and extra hidden fields, but a wholesale mbasic redesign would need
  a parser update.
