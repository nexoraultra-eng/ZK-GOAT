# ZK Bot v2.3.1 — session-dead listener recovery

Fixes the live v2.3.0 failure on Render: Facebook login succeeded and the
bot declared itself started, but the session was then refused for
messaging (`getSeqId` error 1357004 "Not logged in"). The listener stayed
dead, no messages arrived, and no recovery ever ran.

## Root cause

- `getSeqId` threw the raw GraphQL errors array; `login.js` only matched
  `error.error == "Not logged in"`, so the auth failure fell through to a
  log-only branch.
- With `autoReconnect: false` (shipped config), the FCA backoff path was
  skipped entirely.
- The old fallback probed a stale pre-login cookie string every 5s and
  treated mbasic "valid" markers as proof messaging worked.

## Changes

- **Error classification** (`fb-chat-api/src/zkErrors.js`): 1357004 and
  "session not accepted" classify as `auth`; GraphQL error arrays and
  `extensions.code` are walked; new `isSessionDeadError()` helper.
- **FCA listen path** (`fb-chat-api/src/listenMqtt.js`): auth/checkpoint
  failures in `getSeqId` or MQTT now stop the dead listener and emit one
  normalised session-dead signal (`zkSessionDead`) instead of retrying
  with a refused session — regardless of `autoReconnect`. A successful
  MQTT connect emits `zk_listen_healthy`. New
  `api.zkVerifyMessagingSession()` runs the same getSeqId GraphQL probe
  for post-login verification.
- **Re-login recovery** (`bot/login/zkRecovery.js`, new): on a
  session-dead signal, stops the listener and re-runs the full login
  flow with the current (refreshed) fbstate, escalating backoff
  1m → 3m → 10m → 30m, reset on a healthy listen. Single pending timer;
  every step logged (classes/delays only, never cookie values).
- **Post-login verification** (`bot/login/login.js`): after FCA login
  succeeds, the messaging session is probed before the bot declares
  itself started. Auth/checkpoint refusal logs a clear
  login-alert/checkpoint message, keeps the dashboard/port bound, and
  enters re-login recovery instead of a false "started" state.
  Network-class probe failures do not block startup.
- Transport `stop_listen` failures now re-listen once after 30s instead
  of the old 5s stale-cookie probe loop.
- Session guard behaviour unchanged (dead state still recorded for its
  once-per-episode / 6h-capped admin alert).

## Unverified

- Live Messenger behaviour with a real account (recovery after the user
  approves "This was me" still needs a host test).
- Whether Facebook accepts the session after re-login from the same
  datacenter IP depends on the account's checkpoint state; the bot now
  logs exactly that and retries gently instead of sitting dead.
