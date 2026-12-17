# ZK Bot v2.4.0 — anti-suspension / session hardening (by ZK Zihad)

Live context (2026-12-18, Render): the bot ran fine, then
Facebook killed the session mid-run — MQTT closed, getSeqId
answered `login_blocked`, and the credential path reported
`checkpoint=yes`. The session had survived several
deploys/logins in one evening from a datacenter IP; the
repeated logins themselves are a flag trigger. ZK Zihad asked
for the bot to avoid ID suspension/logout as much as possible.

Honest scope: no code can guarantee an account is never
suspended or logged out. Account age/trust and IP reputation
dominate. What v2.4.0 does is remove the bot's own flag
triggers: login churn, hourly Facebook probes, instant-cadence
replies, and password attempts against a checkpointed account.

## Gentler recovery (`bot/login/zkRecovery.js`)

- Auth/checkpoint refusals now back off **5m → 15m → 30m →
  60m** (was 1m → 3m → 10m → 30m). Network failures keep the
  faster **1m → 3m → 10m** ladder — a transport hiccup is not
  an account problem. The two ladders have independent
  counters.
- **At most 4 re-logins per rolling hour** across all classes.
  A schedule that would break the cap is deferred until the
  oldest attempt leaves the window, with a clear log line.
  Attempt timestamps survive a healthy recovery — a flapping
  session does not earn a fresh burst allowance.
- `getState()` exposes `nextRetryAt`; `/uptime` shows monitors
  when the next attempt happens.
- Waiting-mode retries (cookie missing/invalid at boot) also
  gentled: 10m → 30m → 60m.

## Credential pause on checkpoint (`bot/login/zkCredentialFallback.js`)

- A checkpoint/2FA classification on the credential login
  **pauses password attempts for 6 hours**. The cookie path
  keeps its slow retry; the pause survives recovery-cycle
  resets and ends only on a healthy session (checkpoint
  cleared) or the 6h expiry. Pause start/resume are logged
  with the resume time.
- Wrong-password also pauses 6h (fix `FB_EMAIL`/`FB_PASSWORD`
  and redeploy — a fresh process starts unpaused); rate-limit
  pauses 1h. A bare network timeout does **not** pause — it is
  inconclusive, not checkpoint evidence.
- The periodic cookie refresh (`intervalGetNewCookie`) is a
  credential login too: it now respects the pause, and a
  checkpoint seen there triggers the same 6h pause.

## Session persistence (`bot/login/zkSessionStore.js`, new)

- Every refreshed fbstate is written **atomically** (temp file
  + rename) to `account.txt` **and**
  `database/zk-session-backups/latest.json`. `/guard backup`
  and the 30-minute session guard refresh `latest.json` too.
- On boot the fresher structurally-valid source wins: backup
  valid + `account.txt` missing/invalid → backup; both valid
  + backup newer (mtime) → backup; otherwise `account.txt`.
  Token / email-password / Netscape `account.txt` formats are
  operator choices and always win. With `FB_COOKIE` set,
  zkEnv rewrites `account.txt` at boot, so the env cookie
  stays authoritative.
- The `account.txt` watcher re-arms on rename events (atomic
  writes replace the watched inode), so manual cookie edits
  still trigger a re-login.
- **Honest limit:** Render's free disk is ephemeral — deploys
  and restarts reset the filesystem to the image, so there the
  backup only survives within one instance life (it still
  covers in-process restarts/re-logins). On VPS, local, or a
  Docker volume (`docker-compose.yml` already mounts one) the
  backup persists across restarts and the bot reuses the
  freshest session instead of re-logging in.

## Less churn, human pacing

- Scheduled MQTT listener restart floored at **6 hours** (the
  shipped config says 1h; every restart is a fresh getSeqId
  probe against Facebook). Explicit override:
  `config.antiSuspend.mqttRestartMs`. The floor is logged at
  startup; `/guard` shows the effective interval.
- Command replies carry a **200–800ms random jitter** on top
  of the existing typing delay (`utils.js` message send/reply
  path, `zkFca` typing/sticker paths), so the account stops
  answering on a fixed millisecond cadence. Disable with
  `config.antiSuspend.humanDelay = false`. Defaults live in
  code — `config.json` needs no edit.
- Session guard probes stay classifier-only (HTTP cookie
  probe, 30-minute cadence): the guard never attempts a login
  itself.

## `/uptime` tells the truth (`bot/login/zkSessionStatus.js`, new)

- `statusAccountBot` is now one of `online` / `checkpoint` /
  `recovery` / `can't login`, with `sessionState`,
  `errorClass`, `nextRetryAt`, `retryInSeconds` and
  `credentialPausedUntil` alongside. HTTP semantics unchanged
  (200 online, 500 otherwise), so UptimeRobot keeps working —
  and now sees *why* the bot is down and when it retries.
- Before the first verified login, `/uptime` reports
  `recovery`/`starting` instead of a false success. The
  dashboard fallback and `autoUptime` logs distinguish
  checkpoint from plain recovery; `/guard` shows the next
  login attempt and any credential pause.

## Account-trust advice (the part code cannot do)

- Complete the bot account's profile (photo, cover, some
  real friends added gradually) and enable **2FA**. A brand
  new empty account on a datacenter IP is the highest-risk
  combination.
- Use the account normally for a few days (reactions, a post
  or two) so it looks like a person, not a login machine.
- Run the bot from **one host/IP only**; never run the same
  cookie on two hosts at once, and avoid frequent
  deploys/restarts — each one is a fresh login Facebook
  notices.
- When a checkpoint appears: approve "This was me" in the
  Facebook app on the bot account, then restart once. Do not
  keep redeploying into the checkpoint — v2.4.0 now waits
  instead.

## Docs / version

- `README_ZK.md`: anti-suspend section updated (gentle
  recovery, credential pause, session persistence, trust
  advice, `antiSuspend` config keys).
- Version bumped to 2.4.0 (`package.json`,
  `package-lock.json`, `fb-chat-api/package.json`). No
  dependency changes. `config.json`/`account.txt` untouched —
  all new defaults live in code.

## Tests

- New `tests/zk-anti-suspend.test.js` (24 tests): class
  ladders + independent counters, 4/hour cap deferral and
  window slide, healthy reset keeping the attempt window,
  checkpoint 6h pause (survives cycle reset, expires with
  resume log, cleared by healthy), wrong-password/rate-limit
  pauses, timeout not pausing, `noteCheckpoint`, atomic
  persist + filtering, backup-preference matrix (newer /
  invalid / empty / token / cookie-string / none), status
  tracker values + retry timing, jitter bounds + disable
  switch, utils reply pacing, MQTT restart floor/override,
  `/uptime` payload surfacing, login wiring.
- Updated `tests/zk-recovery.test.js` (5m/15m/30m/60m ladder;
  post-recovery retry is cap-deferred) and
  `tests/zk-credential-fallback.test.js` (persist wiring).

## Unverified (needs live deploy)

- Whether the gentler cadence + session reuse keeps the
  current account out of `login_blocked` on Render's IP —
  only time on the live host proves that. Watch `/uptime`
  (`statusAccountBot`, `nextRetryAt`) and the
  `[ZK Recovery]` / credential-pause log lines.
- Backup preference on Render only helps within one instance
  life (ephemeral disk); the full benefit needs a persistent
  disk host.
