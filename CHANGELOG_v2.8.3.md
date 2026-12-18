# ZK Bot v2.8.3 — ZK FCA session-token refresh

By ZK Zihad. Original code throughout; the only borrowed thing is
the general idea (also used by other FCA arrangements) that
periodically refreshing session tokens keeps an established
session alive longer.

## Why

ZK FCA sessions previously sat untouched after login: fb_dtsg and
cookies were only refreshed at login time or by the login-time
`autoRefreshFbstate` write. When Facebook eventually expires an
idle session, the bot has to re-login — and login churn from a
datacenter IP is exactly what trips Facebook's checkpoint (see
v2.8.2 quiet mode). A gentle in-session refresh keeps the session
warm so re-logins are needed far less often.

## What changed

- New `fb-chat-api/zk-fca/tokenRefresh.js` (original ZK code):
  - Timer (default every 30 minutes) re-fetches fb_dtsg through
    the existing multi-surface extraction path
    (`login.refreshFbDtsg`), which also refreshes lsd/spin/MQTT
    config and stores any Set-Cookie updates in the jar.
  - The appstate is persisted through the existing session store
    (atomic writes to `account.txt` +
    `database/zk-session-backups/latest.json`, same persisted
    key set as `filterKeysAppState`) **only when the cookie set
    actually changed** — detected with a one-way sha256
    fingerprint, never by comparing logged values.
  - Skips refresh while checkpoint-quiet mode is active for the
    current cookie, and while the MQTT listener is unhealthy.
  - Single-flight (one refresh at a time), ±20% jitter, timers
    `unref`ed and always cleared on stop — no leaked timers.
  - Failures are classified (network/auth/checkpoint) and logged
    sanitized (`[ZK FCA] token-refresh ...`, no values).
    Auth/checkpoint failures stop the timer and hand over to the
    existing recovery path; network failures simply wait for the
    next cycle. The refresher never retries a dead session.
- `fb-chat-api/zk-fca/index.js` wires the lifecycle: refresh
  starts on the MQTT `ready` signal, stops on `stop_listen`,
  `account_inactive`, `stopListening`/`stopListeningAsync`/
  `stopListenMqtt` and `logout`. On a session-dead refresh
  failure it delivers `account_inactive` through the active
  listen callback, so zkEngine → zkRecovery (with quiet mode)
  takes over exactly as for a listener-reported death.
  `api.zkTokenRefresh` exposes start/stop/refreshNow/getState.
- Config: `config.antiSuspend.tokenRefreshMs` overrides the
  interval in milliseconds; `0` disables refresh entirely;
  positive values are floored at 60s; missing/invalid values use
  the 30-minute default.

## Honest limits

- Token refresh helps an *established* session stay alive; it
  cannot clear a checkpoint or make a flagged account trusted.
  Quiet mode (v2.8.2) remains the checkpoint defence.
- Persistence still depends on the host disk: on ephemeral-disk
  hosts (Render free) the refreshed appstate survives only
  within one instance life, same as the v2.4.0 session store.
- Live behaviour (Facebook actually rotating cookies on the
  refresh fetch) is unverified until the bot is back online;
  the refresh path itself is the proven login-time extraction
  path.

## Tests

`tests/zk-token-refresh.test.js`: interval resolution, fingerprint
parity with zkCheckpointQuiet, timer start/stop with no leaks,
±20% jitter bounds, disabled mode, quiet-mode skip,
unhealthy-listener skip, changed-cookie persistence,
unchanged-cookie no-write, single-flight, auth/checkpoint
handover, network re-arm, no values in logs, and index.js
lifecycle wiring.
