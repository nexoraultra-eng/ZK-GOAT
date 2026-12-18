# ZK FCA — by ZK Zihad

ZK Bot v2 er jonno `fb-chat-api` te add kora custom layer.
Base: NTKhang's Goat-Bot-V2 / fb-chat-api (LICENSE + Copyright.txt preserved).
All hardening below keeps the public `api.*` surface backward compatible:
same function names, signatures and callback conventions.

## Engine selection (v2.5.0)

Login+listen engine is selectable with `ZK_FCA_ENGINE`:

| Value | Engine |
|---|---|
| `nx` (default) | fca-nx 7.7.0 via `fb-chat-api/zkEngine.js` adapter |
| `zk` | **ZK FCA** — original engine by ZK Zihad (`fb-chat-api/zk-fca/`) |
| `legacy` | bundled ZK fb-chat-api (this folder's `src/`) |

ZK FCA is an original implementation (appstate session + cookie jar,
multi-pattern `fb_dtsg` extraction, GraphQL getSeqID doc
`3336396659757871`, MQTT-over-WSS sync with `/t_ms` health, MQTT
send with HTTP `/messaging/send/` fallback, numeric text effects
including magic=5, attachment upload, thread/user info, message
requests, reactions, unsend, typing, and group actions). It covers
the API surface ZK Bot actually calls; see `CHANGELOG_v2.5.0.md`
for the inventory and known gaps.

ZK stays **opt-in until live-proven**: mock tests cover login,
getSeqID, MQTT delta parsing, send/ack/fallback, effects, and the
adapter lifecycle, but a real Messenger session has not yet
verified ZK end-to-end. Once live checks pass (login, session
verify, `_ping`, `_effect`, `_sing`, `_pending`), the default flips
to `zk`. Load failures fall back `zk -> nx -> legacy`;
auth/checkpoint login failures deliberately do **not** fall
through to another engine (extra login attempts deepen
checkpoints; `zkRecovery` owns retries).

The adapter preserves the legacy surface on both engines:
`login({appState})`, `zkVerifyMessagingSession()` (getSeqID + MQTT
healthy), `listenMqtt` (`ready` → `zk_listen_healthy`,
`account_inactive` → session-dead, serialized start/stop with
generation guards + probe handover, 90s watchdog → `stop_listen`
only when MQTT is not connected), `sendMessage` effects
(nx: love→LOVE, gift→GIFT_WRAP, fire→FIRE, confetti→CELEBRATION,
magic plain; zk: numeric ids 1–5 incl. magic), typing `end(cb)`
contract, normalised `getAppState()`, `httpPostFormData` alias,
`zkSendHttp` HTTP fallback. fca-nx
auto-update/auto-login/remote-control/E2EE are off
(`fca-config.json`); recovery stays with `zkRecovery`.
fca-nx is AGPL-3.0-or-later, used unmodified as an npm dependency.
Details: `CHANGELOG_v2.3.5.md`, `CHANGELOG_v2.5.0.md`.

### ZK FCA modules (`zk-fca/`)

| Module | Responsibility |
|---|---|
| `session.js` | appstate normalisation, cookie jar (domain/path/secure/expiry), options |
| `http.js` | fetch client: manual redirects with cookie hops, common FB form fields, `for(;;);` JSON parsing |
| `login.js` | appstate login, homepage/messages classification, multi-pattern `fb_dtsg`/`lsd`/spin/MQTT-config extraction, `refreshFbDtsg` |
| `graphql.js` | persisted GraphQL POSTs, `getSeqID` (doc `3336396659757871`), classified FB errors, one dtsg-refresh retry |
| `info.js` | `getUserInfo`, `getThreadList`, `getThreadInfo`, `getEmojiUrl`, `resolvePhotoUrl` with graceful placeholders |
| `events.js` | MQTT delta → GoatBot event shapes (message/reply/reaction/unsend/log/typing/presence/read-receipt) |
| `mqtt.js` | WSS MQTT sync: seq-id queue, `/t_ms` health, send-ack tracking, serialized stop/start |
| `send.js` | `sendMessage` (MQTT `/send_message2` + HTTP fallback), `OldMessage`, typing, attachment upload |
| `actions.js` | reactions, unsend, read/delivery, message requests, group admin/appearance actions |
| `index.js` | engine facade: full `api.*` surface, participant-roster enrichment, HTTP helpers |

## Messenger Send Effects

```js
api.sendMessage({ body: "Happy Birthday!", effect: "confetti" }, threadID);
api.sendMessage({ body: "I love you", textEffect: "love" }, threadID);
api.sendMessage({ body: "Custom", text_effect_id: 3 }, threadID);
```

| Effect name | ID | Animation |
|---|---|---|
| `love` / `heart` / `hearts` | 1 | ❤️ Hearts |
| `gift_wrap` / `gift` / `present` | 2 | 🎁 Gift box |
| `fire` / `flame` | 3 | 🔥 Fire |
| `celebration` / `confetti` / `party` | 4 | 🎉 Confetti |
| `magic` / `sparkles` / `star` | 5 | ✨ Sparkles |
| `halloween` | 6* | 🎃 Halloween (fallback: fire) |
| `nom_nom_dash` | 7* | 🍬 Nom Nom Dash (fallback: celebration) |
| `new_years` | 8* | 🎆 New Years (fallback: celebration) |
| `valentines_day` | 9* | 💝 Valentines Day (fallback: love) |
| `anti_valentines` | 10* | 💔 Anti Valentines (fallback: fire) |
| `avatar_love` | — | 😍 Avatar + love |
| `avatar_anger` | — | 😡 Avatar + fire |
| `avatar_laugh` | — | 😂 Avatar + celebration |
| `avatar_cry` | — | 😢 Avatar + magic |

\* Seasonal ids are best-effort candidates (unverified); on a
non-session rejection ZK FCA retries once with the verified
fallback id, so the message is never lost. Avatar effects
attach the bot avatar image with the closest verified text
effect (fca-nx receives its native `AVATAR_*` names instead).

Implementation: `src/zkTextEffects.js` (catalog) +
`zk-fca/send.js` / `src/sendMessage.js` (`handleEffect`).

## Music stickers (v2.8.0)

```js
const { tracks } = await api.searchMusic("Tumi Robe Nirobe", { limit: 5 });
await api.sendMusicSticker(tracks[0], threadID);
```

`searchMusic` tries Facebook's GraphQL music search first
(best effort) and falls back to the iTunes Search API;
Facebook rate limits surface as `rateLimited: true` (class
`rate-limit`, code `RATE_LIMITED`). `sendMusicSticker` tries
the native music-sticker payload for tracks with an
`fbMusicId` (unverified live) and otherwise sends cover +
preview attachments, so a musical reply always lands.

**Client-dependent:** whether the animation actually plays depends on
Meta's server accepting `text_effect_id` and on the receiving Messenger
client supporting effects. If either does not, the message is delivered
as a normal message — no error, no lost message. This cannot be
guaranteed from the bot side.

## Stickers

```js
api.sendMessage({ sticker: "369239263222822" }, threadID);
```

## Helpers (scripts/cmds/assets/zkFca.js)

- `sendWithEffect({ api, message, event, body, effect })` — typing delay + effect + auto fallback
- `sendSticker({ api, message, event, stickerId })`
- `buildMusicCoverCard({ title, channel, duration, thumbnailBuffer })` — music cover sticker PNG
- `checkSessionLive(api)` / `backupAppState(api)` — session guard
- `typingDelay(api, threadID, textLength)` — human-like typing (anti-spam/suspend help)
- `safeTyping(api, threadID)` / `safeTypingEnd(endFn)` — never-throw typing primitives
- `classifyError(err)`, `validateAttachment(s)`, `ATTACHMENT_LIMITS` — hardening utilities

---

# FCA Hardening (v2.2)

## MQTT reconnect policy (`src/listenMqtt.js` + `src/zkReconnect.js`)

- mqtt.js built-in auto-reconnect is **disabled** (`reconnectPeriod: 0`).
  All reconnects go through one controller on `ctx.zkReconnect`.
- Exponential backoff with ±30% jitter: **2s, 4s, 8s, 16s, 32s, 64s,
  120s, 120s** (cap 120s).
- **Single timer guarantee:** scheduling while a reconnect is already
  pending is a no-op, and a generation counter makes events from stale
  MQTT clients no-ops — duplicate listeners cannot pile up.
- After **8 consecutive failures**, or immediately on an **auth /
  checkpoint** error, the session enters **session-dead mode**:
  - `globalCallback` receives exactly one
    `{ type: "account_inactive", zkSessionDead: true, zkErrorClass }`
    notification per dead episode (same shape as before, plus fields).
  - Recovery probes run every **30 minutes**. A probe first re-checks
    the cookie (`checkLiveCookie` — the clean re-login path) and only
    re-dials MQTT / `getSeqId` when the cookie is live again.
  - No aggressive re-login loops: hammering Facebook while
    checkpointed makes checkpoints worse.
- A successful MQTT `connect` resets attempts and clears dead mode.
- `stopListening()` cancels any pending probe, blocks further
  scheduling, invalidates the old client's handlers, and always
  invokes its callback (previously it never fired without a client).
- The 5s "/t_ms sync" watchdog now reconnects through the same
  backoff instead of recursing immediately.
- `getSeqId` transient failures retry through the same controller
  instead of killing the listener; the error is not surfaced upstream
  while a retry is armed (prevents a second listener being started).
- With `autoReconnect: false`, legacy behaviour is preserved
  (`stop_listen` / `account_inactive` after a cookie check).

## sendMessage retry & fallback rules (`src/sendMessage.js`)

- **Transient retry:** network / 5xx / rate-limit failures retry
  **once** after a jittered backoff (~0.8s; rate-limit waits 2.5s).
  The same `offline_threading_id` is reused so Facebook can
  de-duplicate a send whose response was lost. Auth and checkpoint
  failures are **never** retried.
- **Effect fallback:** if an effect send fails for a non-auth reason,
  effect fields are stripped and the message is resent plain (once,
  with its own transient-retry budget). `zkFca.sendWithEffect` applies
  the same rule at the script layer.
- **Sticker fallback:** a sticker send that fails while carrying a
  body resends the plain body; `zkFca.sendSticker` falls back to the
  configured emoji. Neither fallback fires on auth/checkpoint/
  rate-limit — a plain resend cannot help there and only adds traffic.
- **Attachment pre-checks** run before any upload: audio **26MB**,
  video **83MB** (same limits as `zkMedia.js`), image/file **25MB**.
  Oversize attachments fail fast with a clear validation error and no
  network attempt. Unknown sizes (streams that cannot be measured)
  are allowed through. Transient upload failures retry once when the
  streams can be recreated from file paths; consumed streams are
  never replayed.
- Non-stream attachments now report through the callback instead of
  throwing synchronously.
- Errors returned to callers keep their original shape; a
  `zkErrorClass` field is added for classification-aware callers.

## Typing indicators (`src/sendTypingIndicator.js`, `zkFca.typingDelay`)

- Typing is cosmetic and must never break a command: the FCA typing
  path never throws synchronously, invokes the caller's callback
  exactly once, and swallows callback errors.
- `zkFca.typingDelay` now uses the real FCA contract
  (`sendTypingIndicator(threadID, cb)` returns an `end(cb)` function).
  The previous boolean-argument version never actually stopped typing.
  Human-like delay (0.4–2.2s by text length) is unchanged.

## Error classes (`src/zkErrors.js`)

Every send/listen/typing failure is classified centrally. Logs carry
the class + a short plain message only — **cookie, appState and token
values are redacted and never logged**.

| Class | Meaning | Retry? | Behaviour |
|---|---|---|---|
| `network` | Transport failure, timeout, HTTP 5xx | Once (send) / backoff (MQTT) | Transient; recover quietly |
| `auth` | Cookie/session rejected, logged out | No | Session-dead probes; admin alert via guard |
| `checkpoint` | Account locked / security check (e.g. FB 1357001) | No | Stop, alert once, 30-min probes, browser verification needed |
| `rate-limit` | FB throttling / temporary block (429, FB 368…) | Once after 2.5s (send) | Back off; no spam |
| `validation` | Our pre-checks (props, oversize attachment) | No | Clear error to caller, no network attempt |
| `unknown` | Anything else | No | Surfaced to caller unchanged |

## Session guard (`scripts/events/zkSession.js`, `zkFca`)

- First check after **5 min**, then every **30 min** while live.
- Each check backs up the appState first: atomic write (temp + rename),
  **keep latest 5**, empty appStates are never backed up over good ones.
- One failed probe does **not** alert (transient network trouble is
  common). The session is declared dead after **2 consecutive
  failures**, or immediately when the FCA layer reports a checkpoint.
- Admin alert: at most **once per 6 hours** per dead episode
  (live→dead transition, plus a 6-hourly reminder while still dead).
  Note: if the session is fully dead, the Messenger alert itself may
  fail to deliver — the guard's log line is the fallback record.
- While dead, guard probes back off to every **2 hours**. The guard
  reads `config.facebookAccount.intervalGetNewCookie` for reporting
  but never overrides it — cookie refresh stays owned by
  `bot/login/login.js`.
- `checkSessionLive` returns `{ live, reason, class }` (`class` is
  additive). A boolean cookie probe cannot distinguish logout from
  checkpoint; the FCA layer's shared session state
  (`zkErrors.setSessionState/getSessionState`) upgrades the class to
  `checkpoint` when MQTT/send paths observed one.

## Anti-suspend posture

- Human-like typing delays kept; no new polling loops added (guard
  intervals are 30 min / 2 h; MQTT probes 30 min when dead).
- Backoff everywhere instead of hot retry loops; auth/checkpoint
  states stop sending rather than pushing harder.
- Existing config (`intervalGetNewCookie`, `restartListenMqtt`, …)
  is read, never overridden.

## What remains unverified / client-dependent

- Live Messenger behaviour (effect animation, sticker rendering,
  checkpoint responses, MQTT edge behaviour) cannot be tested without
  a real account; all hardening was verified with offline mocks.
- Effect animation depends on Meta server/client support (see above).
- Messenger attachment ceilings (26/83/25MB) follow `zkMedia.js` and
  long-standing Messenger limits; Meta may change them.
