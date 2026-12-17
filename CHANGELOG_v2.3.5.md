# ZK Bot v2.3.5 — probe/400 forensics + fca-nx engine swap

By ZK Zihad. Live evidence addressed (Render, v2.3.4, after the
Facebook login alert was approved in the app): failure unchanged —
getSeqId probe `httpStatus=0 fbCode=none class=auth dtsgFound=no`,
credential POSTs (mbasic + www) HTTP 400 at `/login/` with
`checkpoint=no 2fa=no loginError=no`, `[m]` GET reaching
`/home.php` 200 with c_user present, no BOT_STARTED/LISTEN.

## What the 400 actually is (per the new markers)

The v2.3.4 marker set could not distinguish three different
Facebook answers that all look like "400, no checkpoint markers":

1. **True checkpoint interstitial** — confirm-identity / suspicious
   -login markers present. Approvable in the Facebook app.
2. **Missing/invalid-field rejection** — the login form flow
   changed under us (stale hidden fields such as lsd/jazoest).
3. **Generic login rejection** — Facebook refuses the login POST
   itself (e.g. a datacenter-IP login block). Nothing to approve
   in the app; the fix is a fresh cookie or a different host IP.

v2.3.5 markers now carry a sanitised `<title>` plus phrase flags
(`confirmIdentity`, `loginApprovals`, `incorrect`, `tryAgain`,
`rateLimit`, `suspicious`, `missingField`) and the classifier names
the outcome: `success / two-factor / checkpoint / wrong-password /
rate-limit / missing-field / login-rejected / unknown`. The live
v2.3.4 response (400, every flag no) classifies as
**login-rejected** — a generic rejection, not a checkpoint. The
credential-fallback log line now says exactly that instead of
implying an approvable checkpoint, and mbasic
`login-rejected`/`missing-field` outcomes still get their one www
attempt (wrong-password/2FA/rate-limit stop, to avoid hammering).

## Probe forensics

- `fb-chat-api/src/zkForensics.js` (new): sanitised title
  extraction (token-like runs, emails, URLs, digit runs stripped),
  phrase/page markers, safe error summaries, homepage + GraphQL
  probe log lines. Flags only — never bodies, cookies or tokens.
- Legacy engine: the homepage fetch outcome (status, final
  pathname, loginForm/checkpoint/dtsgFound/loggedInMarkers) is
  logged before `buildAPI`, and a thrown homepage request logs its
  error class/name/message instead of a raw error dump.
- Legacy getSeqId probe: the raw GraphQL response status/pathname
  and markers are logged before parsing, and probe errors log
  `errorClass/errorName/errorMessage` — `httpStatus=0` now comes
  with the reason the request threw.

## FCA engine swap: fca-nx 7.7.0 (default)

The bundled fb-chat-api login/session flow is the aging part:
handshake OK, messaging refused. v2.3.5 adds **fca-nx ^7.7.0**
(npm, maintained fork) behind an adapter,
`fb-chat-api/zkEngine.js`, selected with
`ZK_FCA_ENGINE=legacy|nx` (**default nx**; invalid values fall
back to legacy, and a fca-nx load failure on a host logs a
sanitised summary and falls back to legacy instead of crashing).

Preserved surface (commands and `bot/login/login.js` unchanged):

- `login({ appState }, options, callback)` — appstate login via
  fca-nx; the credential fallback in login.js is untouched (it
  still produces an appstate, which the adapter then uses).
  fca-nx's own credential auto-login is disabled
  (`fca-config.json`: `autoLogin: false`, no apiServer, no
  credentials), as are its auto-update, remote control and E2EE.
- `api.zkVerifyMessagingSession()` — verifies through fca-nx's
  own getSeqID + MQTT connect; healthy means the `/t_ms` sync was
  received. Auth/checkpoint rejections gate startup exactly like
  the legacy probe; timeouts are inconclusive network.
- `api.listenMqtt(callback)` — fca-nx `ready` →
  `{ type: "zk_listen_healthy" }`, `account_inactive` →
  session-dead error (`zkSessionDead`, `zkErrorClass`,
  `zkReason`), `stop_listen` → `stop_listen`; a 90s watchdog
  emits `stop_listen` if the listener never becomes healthy so
  login.js re-listen/recovery always engages. fca-nx internal
  reconnect is forced off — `zkRecovery` (1m/3m/10m/30m) remains
  the single recovery driver (`ZK_FCA_AUTO_RECONNECT=1` opts out).
- `api.sendMessage(...)` — ZK effects map to fca-nx effects:
  love→LOVE, gift→GIFT_WRAP, fire→FIRE, confetti→CELEBRATION.
  **magic/sparkles has no fca-nx equivalent and sends plain**
  (message preserved; legacy engine keeps the sparkles id).
  Effect/sticker plain-send fallback and attachment size
  pre-checks preserved; auth/checkpoint sends mark the session
  dead for the guard.
- `api.sendTypingIndicator(threadID, callback) -> end(cb)` —
  legacy contract restored over fca-nx's typing API.
- `api.getAppState()` normalised to the legacy key/value shape
  (deduped); `api.httpPostFormData` aliased to fca-nx
  `postFormData`; `api.stopListening/stopListeningAsync` always
  present; login errors classified via `zkErrors` (new mappings:
  `verification_required`/`login_blocked` → checkpoint,
  `not_logged_in`/`auth_error` → auth, `login_in_progress` →
  network).

### Licensing note

fca-nx is **AGPL-3.0-or-later**. ZK Bot uses it as an unmodified
npm dependency for personal use; if the bot/repo is ever
distributed or offered as a network service, AGPL obligations
(source offer for the combined work) must be reviewed first. The
repo itself remains private.

### Install/hosting notes

- `fca-nx@^7.7.0` added to `package.json` + lockfile. It pulls
  mqtt ^5, sqlite3 ^6 and @signalapp/libsignal-client (nested;
  prebuilt binaries on linux/x64 glibc, source-build fallback —
  the Docker image already ships python3/make/g++).
- fca-nx installs global unhandledRejection/uncaughtException
  handlers that log-and-continue; noted here so a swallowed
  crash in logs is not mistaken for ZK Bot behaviour.
- First host build is the real install test (same caveat as
  canvas/sqlite3 before it).

## Preserved

zkSanitize redaction on every new log line, zkRecovery backoff,
dashboard PORT binding, all commands/events, cookie
key-names-only logging, `config.json`/`account.txt` untouched.

## Tests

- New `tests/zk-engine.test.js` (15 tests, fake fca-nx injected):
  engine selection + load-failure fallback, login classification,
  listen mapping + zkRecovery drive, verification gating,
  effect mapping/fallback, sticker fallback, typing contract,
  getAppState normalisation.
- `tests/zk-login-diagnostics.test.js` +7: bare-400 →
  login-rejected, checkpoint/2FA/missing-field/rate-limit/
  wrong-password 400 variants, title sanitisation, homepage and
  probe-error forensics.
- Full suite: see release verification (all green), `node
  --check` clean across the tree, boot smoke in waiting mode.

## Unverified (needs the live deploy)

- Whether fca-nx's session flow is accepted for messaging from
  the Render Ohio IP (the whole point of the swap) — watch for
  `[ZK Probe]`/engine lines, `Session verified for messaging`,
  BOT_STARTED, LISTEN_MQTT healthy.
- Live effect animation (form wiring verified; Meta
  client/server decides rendering), `/sing` download fallback on
  host, Docker build with the new dependency tree.
- If messaging is still refused: the v2.3.5 forensics name the
  exact class; next levers are a fresh cookie export after
  approval, account trust-building, or a residential-IP host.
