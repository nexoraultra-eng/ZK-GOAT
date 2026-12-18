# ZK Bot v2.8.9 — audit fixes (by ZK Zihad)

Audit of v2.8.8 while the bot account appeal is pending and both
Render services are suspended. Safe fixes only; nothing here
attempts a Facebook login by itself.

## Fixes

1. **Gentle re-listen backoff** (`bot/login/zkRecovery.js`,
   `bot/login/login.js`). The stop_listen path re-listened at a
   fixed 30s cadence forever — during the ZK FCA test, listener
   generations 1-40+ each fired a fresh getSeqID + MQTT connect
   every 30s against a flagged account. Re-listens now back off
   30s → 2m → 5m → 15m (cap), reset on any healthy event, and
   after 5 consecutive stops without a healthy listen escalate
   to the re-login recovery ladder instead of churning.

2. **Conclusive-only session probe** (`bot/login/checkLiveCookie.js`,
   `scripts/cmds/assets/zkFca.js`, `scripts/events/zkSession.js`,
   `scripts/cmds/guard.js`). The recurring
   `[zkSession] session probe failed (1/2) [network]` came from
   mbasic answering datacenter IPs with HTTP 400s for healthy
   sessions — and two such inconclusive probes declared the
   session dead. Now: the bare substring "checkpoint" is no
   longer a checkpoint marker (same false-positive class as the
   v2.8.4 login bug); probes carry a `conclusive` flag;
   inconclusive results never count toward session-death, are
   logged once per streak, and a live FCA/MQTT state outweighs
   an inconclusive cookie probe. Only conclusive auth/checkpoint
   results move the dead logic (2 consecutive, checkpoint
   immediate — unchanged).

3. **Quiet socket.io** (`bot/login/socketIO.js`). The shipped
   config leaves `serverUptime.socket.verifyToken` empty, so
   every boot logged `SOCKET IO ... error`. The optional socket
   channel now skips with one info line when unconfigured, and
   attaches at most once per http server (login.js and
   dashboard/app.js both call it).

4. **Script-load wins** (`bot/login/loadScripts.js`). Boot
   LOAD TIME was 34s on Render's free CPU. The loader no
   longer re-reads command files from disk for envGlobal/
   envConfig handling and only writes a file back when its
   content actually changes (it used to rewrite files every
   boot); the per-file progress line is TTY-only, with one
   summary line per folder in hosted logs. Local profile:
   requiring all 96 command files takes ~2.5s here (canvas
   native load dominates via rank.js) — the rest of the 34s is
   free-tier CPU scaling plus login time, not loader waste.

5. **Command sweep** (ZK-original commands):
   - Removed the last visible "ZK Bot • by ZK Zihad" footer
     text: music caption (`fb-chat-api/zk-fca/music.js`),
     music cover card watermark (`scripts/cmds/assets/zkFca.js`),
     avatar card watermark (`scripts/cmds/avatar.js`). Config
     `author` fields are unchanged.
   - `_gpt` caps answers at 3500 chars (very long AI answers
     could exceed send limits and fail silently).
   - `_quran` splits long ayahs into two messages (Arabic,
     then Bangla) instead of risking an oversized single send;
     scripture is never truncated.
   - `_help` packs its category list into ≤3500-char messages
     so it stays sendable as the command count grows.
   - Dispatcher already wraps onStart/onReply/onReaction in
     try/catch (handlerEvents), and sing/video delegate to
     zkMedia's guarded paths — no unhandled-rejection holes
     found in ZK-original commands.

6. **nx probe cannot kill a healthy session**
   (`fb-chat-api/zkEngine.js`). `zkVerifyMessagingSession` now
   honors a connected MQTT socket on network-class probe
   errors and on probe timeout (same rule as the listen
   watchdog): a connected fca-nx client proves the session was
   accepted. Auth/checkpoint still reject and gate startup.
   The verification gate in login.js already continued startup
   on network-class probe failures; with fix 2 the session
   guard also can no longer mark a healthy nx session dead
   from mbasic probe noise.

## Found but not fixed (with reasons)

- **ZK FCA live MQTT still unverified.** v2.8.7's subprotocol
  fix is in place but cannot be live-tested until the account
  appeal clears; the bot stays on nx meanwhile. One careful
  zk test after the appeal, per the resume plan.
- **rank.js canvas load at require time** (~1.5s locally).
  Upstream NTKhang file; canvas is loaded by zkFca anyway, so
  lazy-loading it there saves little and risks behavior drift.
- **Avatar effect ids on fca-nx remain unverified upstream**
  (v2.8.8 note) — sends now carry the effect correctly, but
  animation depends on Messenger client/server support.
- **translate.js reply length** is bounded by the input
  message length; left as-is (upstream file, low risk).

## Tests

- New `tests/zk-audit-v289.test.js` (17 tests): re-listen
  ladder/escalation + login.js wiring, cookie-probe
  classification (bare-substring regression, conclusive
  flags), checkSessionLive semantics, guard inconclusive
  handling, socket.io quiet + dedupe, loadScripts guards,
  footer removal, long-reply caps, probe connected-socket
  wiring.
- `tests/zk-engine.test.js`: +2 functional cases (network
  probe error and probe timeout with a connected socket both
  verify via `mqtt-connected`).
- Full suite: **331/331 pass** (314 baseline + 17 new);
  `node --check` clean on all changed files. Loader smoke:
  94 commands + 7 events load in ~0.4s locally (2 upstream
  commands need real DB/config globals the smoke harness
  lacks — pre-existing, unrelated).
