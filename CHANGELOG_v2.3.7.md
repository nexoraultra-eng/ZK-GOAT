# ZK Bot v2.3.7 — stability fix (by ZK Zihad)

## Live problem (Render, v2.3.6)

The bot worked — commands executed, `_ping` replied — but the
instance restarted every ~5 minutes: Render's health check on
port 10000 timed out ("dial tcp ... i/o timeout while running
your code"), with one earlier "Ran out of memory (used over
512MB)" kill. Each restart meant ~35s offline. `_effect`
replies also hit MQTT ack timeouts and fell back slowly.

## Root causes found

1. **`bot/autoUptime.js` pinged every 180 milliseconds.**
   `setInterval(autoUptime, config.autoUptime.timeInterval)`
   handed setInterval a value documented in *seconds* (180).
   The bot self-pinged `/uptime` ~5.5×/s forever; every hit ran
   the full dashboard middleware chain and — with
   express-session's `saveUninitialized: true` — stored a new
   session in the default MemoryStore. Unbounded session growth
   + constant middleware work → memory climb to the 512MB kill
   and an event loop too busy to answer Render's health check
   (which rendered the dashboard home template on `/`).
2. **Health checks were heavy and late.** Render checked `/`
   (eta template render through session/passport/fileUpload
   middleware), and the port only bound after the login flow
   started the dashboard.
3. **Canvas renders blocked the loop.** 900×520 cover cards
   encoded synchronously as PNG; the first text render in a
   process also pays a ~100–200ms fontconfig scan.
4. **Slow send fallback.** fca-nx's MQTT send waits 18s for an
   ack, soft-retries (≤25s), then falls back to HTTP — and the
   ZK effect fallback re-entered that whole chain a second time.

## Fixes

- **`bot/healthServer.js` (new):** binds PORT at process start
  (Goat.js, before login). `/healthz` answers a tiny JSON 200
  with zero middleware; `/uptime` keeps its bot-status
  semantics (200/500) via a small shim; everything else
  delegates to the dashboard once it attaches. `render.yaml`
  healthCheckPath and the Docker HEALTHCHECK now use
  `/healthz`. Dashboard health routes are also registered
  before session middleware for the standalone path, and
  `saveUninitialized` is now `false`.
- **`bot/autoUptime.js`:** interval computed in ms with a 300s
  floor (config 180 → 300s), 10s request timeout, status logs
  only on transitions (throttled to 1/min), single interval.
- **`bot/watchdog.js` (new):** every 60s logs
  `rss/heap/external MB + event-loop lag avg/max` (warns past
  420MB RSS or 1000ms lag) and sweeps stale `onReply`/
  `onReaction` entries (30min TTL, 1000-entry cap) plus the
  Google-Drive file caches (newest 20 keys).
- **Heap cap:** `NODE_OPTIONS=--max-old-space-size=384` in the
  Dockerfile, `index.js` spawn env, and PM2 `node_args` — GC
  runs before the 512MB platform kill.
- **Canvas:** cover cards are 720×416 JPEG (was 900×520 PNG),
  renders serialize through a 1-deep queue, draw phases yield
  to the event loop, encode is async (callback form), and
  canvas/fontconfig is warmed up at boot. Avatar frames use
  async JPEG too. Cover temp files are `.jpg` now.
- **Send reliability (`fb-chat-api/zkEngine.js`):** MQTT
  known-disconnected → straight to HTTP (OldMessage); ack
  timeout / network failure → ONE immediate HTTP attempt
  (never a second MQTT chain); effect/sticker plain fallbacks
  use HTTP when available; every send logs
  `[ZK Send] via=mqtt|http|failed ms=… effect=… class=…`.
  New `api.zkSendHttp()` for callers that already know MQTT
  failed; `sendWithEffect`/`sendSticker` fallbacks and the
  `_effect` command's last resort use it, so the user always
  gets a reply.

## Tests

- `tests/zk-stability.test.js` (12 tests): healthz/uptime
  semantics + delegation, healthz <50ms during cover renders
  (after boot warmup), watchdog format/sweeps, autoUptime
  interval math, ack-timeout → single HTTP fallback,
  disconnected-MQTT → direct HTTP, zkSendHttp.
- Full suite: 91/91 pass. `node --check`: 228 files clean.
- Boot smoke (no cookie): health server listening at boot,
  `/healthz` 200 in ~4ms, `/uptime` 200, dashboard attached,
  WATCHDOG lines every interval (rss≈199MB, lagMax≈22ms
  steady), waiting-mode retry line intact.

## Unverified (needs the live deploy)

- That the 5-minute restart loop is gone on Render (watch for
  WATCHDOG lines staying flat and no health-check restarts).
- `_effect` reply latency with the HTTP fallback path.
- `/sing` cover cards at 720×416 JPEG in Messenger.
