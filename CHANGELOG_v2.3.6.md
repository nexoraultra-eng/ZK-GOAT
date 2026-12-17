# ZK Bot v2.3.6 — Listener lifecycle fix (fca-nx engine)

## Live symptom (v2.3.5 on Render)

Login was fixed (`Logged in as: Zihad Bot`, `mqtt getSeqID ok`,
`Session verified for messaging (probe OK)`, BOT_STARTED), but the
listener looped forever: at every listen start fca-nx printed
`mqtt stop requested` / `mqtt getSeqID skipped - ending` /
`mqtt stopped`, ~90s later the adapter watchdog signalled
`stop_listen`, login.js re-listened after 30s, same cycle, instance
restart after cycles. No messages were ever received.

## Root cause

fca-nx ends its MQTT client **asynchronously**: `stopListening`
sets an internal `_ending` flag, unsubscribes (up to 5s), ends the
client, and only then resets `_ending`. A `listenMqtt` started
while `_ending` is still true skips getSeqID
(`mqtt getSeqID skipped - ending`) and — with `autoReconnect`
forced off by the adapter (zkRecovery owns recovery) — never
retries: the listener is silently dead.

The v2.3.5 adapter raced that end in three ways:

1. The verification probe stopped its listener on success, and the
   adapter's stop resolved via a **5s guard** that fired before
   fca-nx's end callback (its unsubscribe timeout is also 5s), so
   login.js proceeded to `stopListening()` + `listenMqtt()` while
   the probe's stop was still ending.
2. `stopActive` was not idempotent: login.js's `stopListening()`
   re-invoked fca-nx's `stopListening` on the already-stopping
   emitter, re-setting `_ending` right as the real listen started.
3. `zkListenMqtt` started the raw listener immediately without
   waiting for any in-flight stop, and without stopping a previous
   raw listener first.

## Fix (`fb-chat-api/zkEngine.js`)

- **Serialized lifecycle queue:** every raw fca-nx start/stop runs
  through one promise queue. A stop resolves only when fca-nx's
  own end callback fired (30s hard cap against a truly stuck
  emitter), so a new listen can never begin while `_ending` is
  still set.
- **Generation guards:** each listen gets a generation; signals
  from older generations are ignored, and a stop only tears down
  its own generation. Stops are idempotent per generation.
- **Probe handover:** `zkVerifyMessagingSession` no longer stops
  its listener on success. The healthy probe listener is kept and
  adopted by the main `listenMqtt` call (healthy signal + any
  events buffered during the handover are replayed), removing the
  stop/start race from the main flow entirely. The queued
  stop→start path remains safe when login.js stops first.
- **Watchdog:** before signalling `stop_listen`, the watchdog now
  checks fca-nx's `api.isMqttConnected()` — a connected MQTT
  client is treated as healthy (ready/`/t_ms` can lag the socket),
  so a live listener is never watchdog-killed.
- **Session-dead cleanup:** a session-dead signal now enqueues the
  raw stop so zkRecovery's re-login never races teardown.
- **Lifecycle logging:** `[ZK Listen]` lines for start queued /
  raw listen started / healthy (via ready, event, or
  watchdog-connected) / stop requested (with sanitised caller
  frame) / stop completed / session-dead / adoption.

Healthy criteria are unchanged in spirit — fca-nx `ready`
(`/t_ms` sync), first normal event — plus the watchdog-connected
check. Re-listen still happens only on real disconnect
(`stop_listen` from login.js) or session-dead (zkRecovery
re-login), with existing backoff semantics.

## Tests

- `tests/zk-engine.test.js`: 20/20 pass, including 5 new v2.3.6
  lifecycle tests against a fake fca-nx that reproduces the
  `_ending` poison (slow async end + getSeqID skip):
  probe handover adoption + buffered-event replay, stop→listen
  serialization (skipped=0), double-listen guard,
  watchdog-connected healthy, session-dead raw-stop enqueue.
- Full suite: **79/79 pass**. `node --check`: all files clean.
- Boot smoke (no cookie): `GoatBot V2@2.3.6`, waiting mode,
  dashboard `GET / → 200`, `GET /uptime → 200`.

## Unverified (needs the live deploy)

- That the Render listener now stays healthy and receives
  messages: watch for `[ZK Listen] healthy gen=1 via=ready`,
  `adopted probe listener`, and incoming message logs; the old
  `mqtt getSeqID skipped - ending` + watchdog `stop_listen` cycle
  should be gone.
- Live effect animation and `/sing` host fallback (unchanged
  from v2.3.5).

`ZK_FCA_ENGINE=legacy` still rolls back to the bundled engine.
