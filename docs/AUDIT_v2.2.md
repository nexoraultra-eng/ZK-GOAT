# ZK Bot v2.2 — Command/API Audit (Workstream A)

- **Date:** 2026-12-17 (Asia/Dhaka)
- **Scope:** every file in `scripts/cmds/*.js` (75 files: 74 commands + 1 example) and `scripts/events/*.js` (8 files: 7 events + 1 example), plus the shared helpers commands depend on (`scripts/cmds/assets/zkMedia.js`, `utils.js` HTTP/Drive/ImgBB helpers, `database/controller/usersData.js` avatar lookup).
- **Method:** `node --check` on all 210 JS files in the repo (excluding `node_modules`) — **0 syntax errors** before and after fixes. Every external URL/API was extracted with grep and live-tested with `curl` (browser User-Agent, ~15s timeout) and/or Node `fetch`. Fixed commands were smoke-tested with a mock harness (mock `api`/`message`/`event`/`threadsData`/`usersData`, real network) proving `onStart` runs without throwing.
- **Preserved:** the v2.1.1 startup fix is untouched (`zkEnv.js` .dev mirroring, Gmail/Drive-optional stubs in `utils.js`/`Goat.js`, non-fatal network checks in `bot/login/login.js`, `package.json` 2.1.1, `Dockerfile`, `RAILWAY_DEPLOY.md`). Deploy files were not modified. `fb-chat-api/**`, `scripts/cmds/assets/zkFca.js` and `scripts/events/zkSession.js` were not edited by Workstream A (Workstream D owns them; D appends its FCA section to this file).
- **Key environment finding:** on this audit VM, `axios` fails behind the egress proxy (`Host in options.headers must match the request authority`) while global `fetch` works. Several upstream commands called `axios` directly with no User-Agent/timeout. All such command-level calls were migrated to fetch-first helpers (axios kept only as a fallback for very old Node), matching the existing ZK pattern in `zkFca.js`/`zkMedia.js`. This works both behind proxies and on plain hosting (Railway/Render).

## Summary counts

| Metric | Count |
|---|---|
| Command files checked | 75 (74 real + `newcommand.eg.js` example) |
| Event files checked | 8 (7 real + `newcommandevent.eg.js` example) |
| JS files syntax-checked (whole repo) | 210 — 0 errors |
| Commands fixed in v2.2 | 21 command files + `zkMedia.js` + `utils.js` helpers |
| Needs-key (graceful, env var named) | `gpt` (GEMINI_API_KEY / OPENAI_API_KEY recommended), Drive attachment features (Gmail OAuth), `texttoimage` optional OPENAI_API_KEY |
| Local (no external API) | 48 commands + 5 events |
| Dead endpoints replaced | goatbot.tk (texttoimage), api.zippysha.re (utils), seomagnifier primary path (findUid), David Cyril ytmp3 (fallback chain), Pollinations POST model aliases (GET fallback) |

## Endpoint live-test evidence (2026-12-17)

| Endpoint | Used by | Result |
|---|---|---|
| `geocoding-api.open-meteo.com/v1/search` | weather | HTTP 200, Dhaka resolved |
| `api.open-meteo.com/v1/forecast` | weather | HTTP 200, current + daily JSON |
| `api.dicebear.com/9.x/adventurer/png` | avatar, rank fallback | HTTP 200 image/png 15 KB |
| `emojik.vercel.app/s/🤣_🥰` | emojimix | HTTP 200 image/png 45 KB |
| `www.emojiall.com/en/emoji/🥰` + `/en/image/🥰` | emojimean | HTTP 200; meaning selectors match (2 els), 31 platform images |
| `translate.googleapis.com/translate_a/single` (gtx) | translate, utils | HTTP 200 on retry; intermittently HTTP 429 (Google "Sorry" rate-limit page) on shared IPs |
| `api.mymemory.translated.net/get` | translate fallback | HTTP 429 quota warning on audit IP (anonymous per-IP quota); usable as fallback on hosting IPs |
| `libretranslate.com/translate` | considered, rejected | HTTP 400 — now requires API key |
| `itunes.apple.com/search` | appstore | HTTP 200, PUBG results |
| `goatbot.tk/api/image/mdjrny` | texttoimage (old) | **Dead** — TLS handshake stalls after ServerHello, no HTTP response |
| `image.pollinations.ai/prompt/...` | texttoimage (new), gpt draw | HTTP 200 image/jpeg 60 KB |
| `text.pollinations.ai/openai` POST | gpt chat | Intermittent: HTTP 200 once, then HTTP 400 "Invalid model or alias" / HTTP 402 free-limit (1 reply/45s per network) |
| `text.pollinations.ai/<prompt>?model=openai` GET | gpt chat fallback (new) | HTTP 200 "Hello" |
| `generativelanguage.googleapis.com` Gemini | gpt (key) | Needs-key by design; model bumped `gemini-2.0-flash` → `gemini-2.5-flash` (2.0 retired) |
| `api.openai.com` | gpt, texttoimage (key) | Needs-key by design (only called when `OPENAI_API_KEY` set) |
| `raw.githubusercontent.com/ntkhang03/.../hubble/nasa.json` | hubble | HTTP 200, 172 KB (local copy also bundled) |
| `hubblesite.org/.../3054-Image.html` → `science.nasa.gov` og:image | hubble | HTTP 200 redirect; og:image JPEG HTTP 200 97 KB |
| `lunaf.com/img/moon/h-phase-15.png` | moon | HTTP 200 image/png 1.7 MB |
| `apis.davidcyril.name.ng/download/ytmp4` | sing/video, ytb fallback | HTTP 200, `result.download_url` (googlevideo) |
| `apis.davidcyril.name.ng/download/ytmp3` | sing (audio) | **HTTP 404 on every attempt** (2 videos, both URL formats) — audio now relies on ytdl-core, then ytmp4-as-video |
| `youtube.com/results` scrape (fetch) | sing/video/sticker/ytb search | HTTP 200, `ytInitialData` present; 6 results parsed in harness |
| `youtube.com/watch` scrape (fetch) | ytb info | HTTP 200; title/views/likes parsed in harness |
| `i.ytimg.com/vi/<id>/hqdefault.jpg` | sticker/sing covers, ytb | HTTP 200 image/jpeg |
| `@distube/ytdl-core` getInfo | sing/video/ytb fallback | Fails on audit VM (TLS error via proxy: `wrong version number`); expected to work on plain hosting — unverified there |
| `raw.githubusercontent.com/ntkhang03/Goat-Bot-V2/main/package.json` | update | HTTP 200, upstream v1.5.35 |
| `raw.githubusercontent.com/.../versions.json` | update | HTTP 200 |
| `api.github.com/repos/ntkhang03/Goat-Bot-V2/commits/main` | update | HTTP 200 |
| `seomagnifier.com/fbid` | uid/adduser/ban (findUid) | HTTP 200 but body `Not a valid facebook url` for standard profile links — primary path broken |
| `tinyurl.com/api-create.php` | utils.shortenURL | HTTP 200 short URL |
| `imgbb.com` homepage | utils.uploadImgbb | HTTP 200, `auth_token` extracted (40 chars); full upload POST not verified (audit sandbox blocks third-party uploads) |
| `api.zippysha.re/upload` | utils.uploadZippyshare (old) | **Dead** — connection fails (HTTP 000); helper had no live callers |
| `i.ibb.co` guide images (7 URLs) + rank fallback avatar | customrankcard/setleave/setname/setwelcome, rank | All HTTP 200 image/png |
| `facebook.com/api/graphql` (unauthenticated) | rank avatar via usersData | Not live-verified (audit sandbox blocks the probe); code already falls back to a verified i.ibb.co image, rank now also falls back to DiceBear/initial |
| `pastebin.com/raw/...`, `raw.githubusercontent.com/...` | cmd/event install | User-supplied URLs; raw pattern verified (404 for bogus id, as expected) |
| Google Drive (`googleapis`) | setwelcome/setleave/setrankup/shortcut/rankup/welcome/leave | Needs Gmail OAuth credentials; guarded since v2.1.1 (`hasGoogleCredentials`) |

## Audit table — commands

Status key: **working** = external API live-verified, no change needed · **fixed** = changed in v2.2 (old → new) · **needs-key** = works only with a user key/credentials, fails gracefully naming what to set · **local** = no external API (DB/FCA/filesystem/canvas only).

| Command (file) | Status | Evidence / notes |
|---|---|---|
| onlyadminbox (adboxonly.js) | local | Thread settings in DB only |
| adduser | fixed | Link→UID via `findUid`: seomagnifier broken → local numeric parse first (profile.php?id=, /people/…/<id>), then seomagnifier, then scrape. Harness: profile.php link resolved locally |
| admin | local | Config file edit only |
| adminonly | local | Config file edit only |
| all | local | FCA mentions only |
| antichangeinfobox | fixed | ImgBB upload failure previously crashed the handler → now falls back to storing the direct Facebook image URL. ImgBB homepage/token verified; upload POST unverified (sandbox policy) |
| appstore | fixed | `searchitunes` (axios, proxy-fragile) → direct iTunes Search API via fetch (HTTP 200). Also fixed crash on missing `averageUserRating` (`.toFixed` of undefined) and missing artwork. Harness: PUBG results with ratings |
| autosetname | local | FCA nickname only |
| avatar | working | DiceBear 9.x HTTP 200; harness produced framed avatar. Local canvas frame fallback already present |
| backupdata | local | Filesystem/DB backup only |
| badwords | local | DB word filter only |
| balance | local | DB money only |
| ban | fixed | Same `findUid` fix as adduser (link targets) |
| botinfo | local | Harness pass; counts/uptime only |
| busy | local | DB only |
| callad | local | FCA message forwarding only |
| cmd | fixed | `install <url>`: axios → fetch-first `fetchCodeText` + try/catch reply (previously unhandled rejection on dead URL). Pastebin/GitHub raw URL rewriting kept |
| count | local | DB message counts only |
| customrankcard | fixed | ImgBB upload failure → keeps direct image URL instead of crashing. Guide fallback images on i.ibb.co all HTTP 200 |
| daily | local | DB reward only |
| dhbc | local | Fully local emoji game (25 questions); harness pass |
| effect | local | FCA send-effects via zkFca (Workstream D owns internals); harness pass (`/effect love hello`) |
| emojimean | fixed | axios → fetch+UA; fixed crash when scrape failed (undefined destructure) and `wikiText…find().trim()` TypeError; empty-images guard; tmp stream `error` handler (unhandled ReadStream error crashed the process in testing). Harness: full meaning + platform image table |
| emojimix | working | Emoji Kitchen via emojik HTTP 200; harness produced mix image |
| eval | local | Owner-only (role 2) code eval by design; no API |
| event | fixed | Same install-fetch fix as cmd |
| filteruser | local | DB/FCA only |
| getfbstate | local | Owner-only; reads local appstate file. No API. (Sensitive by design — role 2) |
| gpt | fixed + needs-key | Gemini model `gemini-2.0-flash` → `gemini-2.5-flash`. Pollinations POST aliases intermittently HTTP 400/402 → added GET `?model=openai` fallback with retry. Free tier is rate-limited (~1 reply/45s/network) and was unreliable from the audit IP; failure message names `GEMINI_API_KEY` (free) / `OPENAI_API_KEY`. Image draw verified (Pollinations HTTP 200) |
| grouptag | local | DB tags only |
| guard | local | Session check via zkFca/bot login helpers (D owns zkSession internals); no third-party API |
| guessnumber | local | Canvas game; harness pass. (Depends on `utils.getTime` timezone — hardened with Asia/Dhaka fallback) |
| help | local | Harness pass; command registry only |
| hubble | working | Local `nasa.json` bundled; remote copy HTTP 200; hubblesite→science.nasa.gov og:image chain HTTP 200. Harness: Galaxy Leo IV + image |
| ignoreonlyad | local | Config only (loads with real config.json) |
| ignoreonlyadbox | local | DB only |
| jsontomongodb | local | Owner DB migration; needs Mongo URI in config by design |
| jsontosqlite | local | Owner DB migration (loads with real globals) |
| kick | local | FCA only |
| loadconfig | local | Filesystem only |
| moon | fixed | Phase calc local; lunaf.com images HTTP 200. Added local canvas-drawn moon fallback so an image is still sent if lunaf is unreachable. Harness: First Quarter 52% |
| newcommand.eg | local | Example template, not a live command |
| notification | local | FCA broadcast only |
| ping | local | Harness pass |
| prefix | local | DB/config only |
| rank | fixed | Avatar from unauthenticated FB GraphQL (unverified; existing i.ibb.co fallback HTTP 200) — `Canvas.loadImage` failure previously crashed the card → now falls back to DiceBear identicon, then drawn initial. Harness: card attachment produced |
| rankup | needs-key | Text rank-up local; attachment files need Google Drive (Gmail OAuth). Already used `Promise.allSettled` — degrades to text-only |
| refresh | local | FCA thread refresh only |
| restart | local | Process restart only |
| rules | local | DB only |
| sendnoti | local | FCA only |
| setalias | local | DB only |
| setavt | fixed | axios stream → fetch buffer→stream; content-type guard (missing header previously crashed on `.includes`). User-supplied image URL; harness: bad URL fails gracefully |
| setlang | local | Config/DB only |
| setleave | needs-key | Text local; attachment save needs Google Drive — previously unhandled rejection when Drive unconfigured → now replies naming the Gmail OAuth fields to set. Guide image HTTP 200 |
| setname | local | FCA nickname; guide images HTTP 200 |
| setrankup | needs-key | Same Drive graceful fix as setleave |
| setrole | local | DB only |
| setwelcome | needs-key | Same Drive graceful fix as setleave. Guide images HTTP 200 |
| shortcut | needs-key | Text shortcuts local; attachment shortcuts need Google Drive — create now keeps shortcut text-only on Drive failure, `onChat` uses `allSettled` instead of crashing |
| sing | fixed | Search (YouTube scrape via fetch) verified — 6 results in harness. Download: David Cyril ytmp3 HTTP 404 (dead at audit time) → chain is now ytmp3 (3 attempts) → ytdl-core → ytmp4-as-video with cover card. ytmp4 endpoint HTTP 200. See media test notes below |
| sorthelp | local | Registry/canvas-free listing only |
| sticker | working | YouTube search + ytimg thumbnail HTTP 200; harness produced music cover card. Sticker IDs are FCA-local |
| texttoimage | fixed | **goatbot.tk dead** (TLS stall) + required GoatBot apikey → Pollinations image (free, HTTP 200), OpenAI DALL-E first if `OPENAI_API_KEY` set. Name/aliases/category preserved. Harness: image generated |
| thread | local | FCA/DB only |
| tid | local | Event data only |
| translate | fixed | axios (no UA/timeout, unhandled rejection crashed the flow) → fetch+UA, 3 attempts on Google gtx (HTTP 200 verified; 429s on shared IPs), MyMemory fallback, Pollinations AI last resort; `translateAndSendMessage` now awaited + try/catch with graceful Bangla error. Harness: `hello world` → `হ্যালো বিশ্ব` |
| uid | fixed | Same `findUid` fix; harness: profile.php link → UID locally, no network |
| unsend | local | FCA only |
| update | fixed | Endpoints verified (GitHub raw/API HTTP 200, upstream v1.5.35) but upstream auto-updater would overwrite ZK fork files and `versions.json` slicing assumed the local version exists upstream → ZK guard: reports versions, refuses upstream overwrite, points to ZK repo redeploy. axios → fetch + try/catch. Harness pass |
| user | local | DB/FCA only |
| video | fixed | Same zkMedia chain as sing; ytmp4 HTTP 200 verified. See media test notes |
| warn | local | DB/FCA only |
| weather | working | Open-Meteo geocoding + forecast HTTP 200; harness: Dhaka 17°C + 5-day forecast |
| ytb | fixed | axios search/info → fetch (YouTube scrape HTTP 200; harness parsed title/views/likes/subs). Fixed format-selection precedence bug (`f.contentLength \|\| 0 < MAX` always truthy) and `quality=='tiny'` filter that matched nothing → muxed ≤720p / best-audio selection. Download falls back to David Cyril API when ytdl-core fails. Added try/catch on direct-link and reply paths (previously unhandled), thumbnail `allSettled` guards |

## Audit table — events

| Event (file) | Status | Evidence / notes |
|---|---|---|
| autoUpdateThreadInfo (autoUpdateInfoThread.js) | local | FCA thread info sync only |
| checkwarn | local | DB warn checks only |
| leave | needs-key | Text local; attachment files need Google Drive — already `allSettled`, degrades to text-only |
| logsbot | local | FCA log forwarding only |
| newcommandevent.eg | local | Example template |
| onEvent | local | FCA event routing only |
| welcome | needs-key | Same as leave (Drive attachments optional, text works without) |
| zkSession | local | Session guard; internals owned by Workstream D — not edited by A |

## Shared-helper fixes (utils.js / zkMedia.js)

- `utils.translateAPI`: axios → fetch+UA with 2 attempts on Google gtx, MyMemory fallback (harness: `good morning` → `শুভ সকাল`).
- `utils.findUid`: local numeric-ID parse first; seomagnifier demoted to fallback (it now rejects standard profile links); scrape fallback hardened; clear error with usage tip. Benefits `uid`, `adduser`, `ban`, dashboard verify.
- `utils.getStreamFromURL` / `downloadFile` / `getStreamsFromAttachment`: axios → fetch-first buffers wrapped as readable streams with `.path` preserved (harness: ytimg thumbnail stream OK). Signatures unchanged.
- `utils.uploadImgbb`: fetch-first (homepage + auth_token + FormData), axios fallback. Homepage/token live-verified; upload POST unverified (sandbox blocks third-party uploads) — callers now fall back to direct URLs on failure.
- `utils.uploadZippyshare`: `api.zippysha.re` dead → delegates to ImgBB, same return shape. No live callers (rank.js only destructures it).
- `utils.shortenURL`: fetch-first; now throws on failure instead of silently returning `undefined`. TinyURL HTTP 200 verified.
- `utils.getTime`: timezone fallback `Asia/Dhaka` (missing `config.timeZone` previously returned `undefined` from `moment().tz()` and crashed callers like guessnumber).
- `utils.GoatBotApis` (goatbot.tk): left in place for compatibility but no command uses it anymore (texttoimage migrated). The host is dead.
- `zkMedia.downloadViaApi`: attempts 2 → 3 with backoff; exports `downloadViaApi`/`downloadToFile` for ytb reuse. ytmp3 currently 404s upstream — audio path is ytmp3 → ytdl-core → ytmp4-as-video.
- Drive helpers (`utils.drive.*`): unchanged v2.1.1 optional-credential guards; command callers now handle the "not configured" error gracefully.

## Smoke-test results (mock harness, real network)

Pass (onStart completed, expected reply): weather, avatar, emojimix, emojimean, hubble, moon, dhbc, translate, texttoimage, gpt-draw, appstore, update (ZK guard), ping, botinfo, effect, sticker list+cover, sing search, ytb info+search, uid (local parse), setavt (graceful bad-URL), guessnumber, rank, help; utils: translateAPI, findUid, shortenURL, getStreamFromURL.

Graceful-failure pass (no throw, clear user message): gpt-chat from the audit IP — Pollinations anonymous tier rate-limited/broken-alias responses (HTTP 400/402); the same endpoints returned HTTP 200 in isolated probes, and the command names `GEMINI_API_KEY`/`OPENAI_API_KEY` for reliable use. On a single-tenant hosting IP the free tier should behave better; a free Gemini key removes the limit entirely.

Media download test (end-to-end, mock message consuming attachment streams): **video** — ytmp4 delivered an 11,829,048-byte MP4 for `dQw4w9WgXcQ`. **audio** — ytmp3 returned 404 and ytdl-core failed on the audit VM (proxy TLS), so the last-resort path sent the ytmp4 MP4 (11,829,048 bytes) plus the music cover card (208,094 bytes) with the "audio download fail, video hishebe pathalam" notice. The full fallback chain works; on hosting where ytdl-core can reach YouTube, audio should arrive as MP3 via the second step.

## Unverified / caveats

- `@distube/ytdl-core` could not be verified on the audit VM (proxy TLS failure). It is a fallback, not the primary path; David Cyril ytmp4 is verified. Verify `/sing` once on Railway after deploy.
- ImgBB upload POST and unauthenticated Facebook GraphQL avatar lookup could not be live-verified from the audit sandbox (third-party upload/probe blocked). Both have verified fallbacks (direct URL storage; i.ibb.co image + DiceBear/initial).
- Gemini/OpenAI paths are needs-key by design and were not called with a real key; request/response shapes follow the providers' documented APIs and the pre-existing ZK code paths.
- Pollinations free chat reliability varies by egress IP (45s/network anonymous limit). Recommended: set `GEMINI_API_KEY` in hosting Variables.
- `cmd install` / `event install` fetch arbitrary user-supplied code URLs by design (owner role 2); only the transport was hardened.

## FCA hardening (Workstream D)

Scope: `fb-chat-api/**` (send/listen/typing paths), `scripts/cmds/assets/zkFca.js`,
`scripts/events/zkSession.js`, `fb-chat-api/ZK_FCA.md`. No changes to
`zkEnv.js`, `Goat.js`, `utils.js`, `bot/login/login.js`, Dockerfile,
`package.json`, or deploy docs. LICENSE/Copyright.txt and NTKhang credit
preserved. Public `api.*` surface unchanged (same names, signatures,
callback/promise conventions); all additions are internal (`ctx.zk*`,
`zkErrorClass` field on errors, additive `zkFca` exports).

### Findings fixed

1. **MQTT hot reconnect loop** — `listenMqtt` used mqtt.js
   `reconnectPeriod: 3` (ms) plus immediate recursion on error, and the
   5s `/t_ms` watchdog also recursed instantly. Any transient network
   error could spin a crash/reconnect loop and hammer Facebook.
   Fixed with a single-timer exponential-backoff controller
   (`src/zkReconnect.js`): 2s→120s ±30% jitter, 8 attempts, then
   session-dead mode with 30-minute cookie-verified probes. A
   generation counter makes stale-client events no-ops.
   A mock test caught (and the fix addresses) an ordering bug where
   `mqttClient.end()`'s synchronous `close` event pre-empted the real
   error classification (checkpoint was treated as network).
2. **No send retry/fallback at the FCA layer** — direct
   `api.sendMessage({effect})` callers had no plain fallback, and
   transient failures were final. `sendMessage` now retries
   network/5xx/rate-limit once with backoff (same
   `offline_threading_id`), falls back effect→plain and
   sticker→body, and never retries auth/checkpoint.
3. **Attachment uploads had no size pre-check** and a non-stream
   attachment threw synchronously into the caller. Pre-checks now
   enforce audio 26MB / video 83MB (matching `zkMedia.js`) and
   image/file 25MB before any network attempt, with clear validation
   errors via callback. Transient uploads retry once only when
   streams can be recreated from paths.
4. **Typing indicator contract misuse** — `zkFca.typingDelay` passed a
   boolean to `sendTypingIndicator(threadID, callback)` and never
   stopped typing. Rewritten on the real start/`end(cb)` contract;
   FCA typing path hardened to never throw and call back exactly once.
5. **Unclassified, potentially sensitive logs** — send/listen paths
   logged raw error objects. All touched paths now log via
   `zkErrors.formatErrorForLog` (class + redacted plain message);
   cookie/appState/token values are redacted by construction.
6. **Session guard alerted on a single failed probe** and could not
   distinguish transient network trouble from a dead session.
   Guard now requires 2 consecutive failures (or an FCA-reported
   checkpoint), alerts at most once per 6h per dead episode, backs
   off to 2-hour probes while dead, and backs up appState atomically
   (keep latest 5, empty appStates rejected). It reads
   `intervalGetNewCookie` without overriding login.js behaviour.
7. **`stopListening` callback never fired** when no MQTT client
   existed, and pending reconnects were not cancelled. Fixed.

### Error classes (`src/zkErrors.js`)

| Class | Retry (send) | MQTT behaviour |
|---|---|---|
| `network` | once, ~0.8s backoff | backoff reconnect |
| `auth` | never | session-dead probes (30 min) |
| `checkpoint` | never | session-dead probes + one notification |
| `rate-limit` | once, 2.5s backoff | backoff reconnect |
| `validation` | never (no network attempt) | n/a |
| `unknown` | never | backoff reconnect |

### Verification (offline mocks, `/tmp/fca-test/`)

13/13 mock tests pass: reconnect backoff sequence
`2000,4000,8000,16000,32000,64000,120000,120000,1800000` with
duplicate-timer rejection and single dead notification; listenMqtt
integration (stale-client ignore, connect reset, checkpoint→dead
once, stop cancels probes); `getSeqId` transient retry; send
transient retry→success with auth not retried; effect→plain fallback
at FCA and zkFca layers; sticker→emoji fallback; oversize attachment
rejected with zero upload/send attempts; typing helpers resolve with
throwing APIs; checkpoint produces exactly one admin alert per 6h
window; backup keeps latest 5 atomically; backward-compat surface
checks; no secrets in captured logs. `node --check` passes on every
touched file.

### Unverified

Live Messenger behaviour (effect animation depends on Meta
server/client support for `text_effect_id`; checkpoint/MQTT edge
responses; attachment ceilings) cannot be verified without a real
account and was not tested. A Messenger-delivered admin alert may
itself fail when the session is fully dead; the guard log line is
the fallback record.

