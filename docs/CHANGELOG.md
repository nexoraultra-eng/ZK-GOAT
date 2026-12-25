# ZK Bot Changelog

## v3.4.7 — stronger anti-logout/checkpoint hardening + HD pfp + uid (prepared, not live-proven)

- **Context:** checkpoint 2026-12-24 22:24 +06 after many same-day deploys/logins. This round reduces self-inflicted Facebook touches; it cannot guarantee a young account on a datacenter IP is never checkpointed/suspended.
- **Login:** 1 cold login/24h, checkpoint quiet 72h (fresh cookie ends both), waiting-mode retry 30m → 2h → 6h, credential refresh stays OFF, credential fallback never on checkpoint.
- **Reconnect:** MQTT/re-listen ladder 30s → 60s → 2m → 5m → 10m, storm spacing 10m, session-dead probes every 2h, scheduled MQTT restart floor 72h.
- **Idle surface:** presence + typing events OFF, automatic read/delivery receipts OFF, forceLogin OFF (forced in engine options), token/dtsg failure refresh at most once/2h.
- **Info:** user/thread cache 6h, thread-list refresh 1h, pending list invalidation 1/5m (approve verify still force-fresh), thread-info refresh at most once/72h/thread, reaction refresh TTL 1h, boot inbox sync bounded to 200 and still OFF by default. No pending auto-scan exists; `_pending` is manual/admin only.
- **Send pacing:** ≥3s/thread, ≤6 sends/min burst 2, reactions/edits/unsends ≤12/min burst 4, typing-on gap 20s. A lone command reply still goes immediately.
- **Commands in same bundle:** `_pfp` v1.4 largest-real HD picture, `_cover` v1.2, `_uid` v4.0 by Zihad. Commands stay 362.
- **Deploy guard:** bundle fixes, at most 1–2 bot deploys/day, never deploy just to test one small fix, and after recovery leave the session running. Code cannot stop deploy churn; fewer deploys/logins is the strongest lever.

## v3.4.5 — full fork audit fix round (pending reply + handler/loader/login/reply-flows/commands)

- **Live bug (2026-12-22 19:21 +06):** replying a number to the _pending list did not approve. The list was registered in the onReply store under the raw ack messageID (can be numeric / an offline-threading id) while the incoming reply target is a string id — the keys never matched, so the number was silently ignored. No fallback existed when reply metadata was missing.
- **Fix:** pending registers under `String(messageID)`; handler onReply lookup tries both key types. The active list entry (thread + admin + threads + 5-min TTL) is now the source of truth: a plain number (or `reject <n>`) from the admin in the same thread approves/rejects via onChat even with no reply metadata. onChat + onReply claim the entry synchronously, so the same event approves exactly once; a failed approve restores the list for retry; other senders/threads and expired lists do nothing.
- **Handler/loader:** onReaction key types (raw+String+numeric), Reply.delete deletes the target; member reactions no longer trigger getThreadInfo (angry/registered only, 10-min TTL); countDown stamped at acceptance; object-role config cloned per call (no cross-thread leak); dispatch catches async errors, message_unsend excluded, registered-reply prefixed body no longer double-runs onStart; banned/whitelist gates before onChat/onAnyEvent/onEvent; setalias duplicate no longer aborts boot; name/aliases lowercase-normalized, rollback on load failure, hook types validated, relogin registration idempotent.
- **Login/session:** listen-path checkpoint now enters quiet + records refusal; relogin resets all registries; cookie values with `=` intact; missing account.txt safe; credentials/2FA secret never written back to config; stale fresh-cookie flag reset; null fingerprint keeps quiet; budget bypass only for never-attempted fingerprint; retry timer always reschedules; mirror fetch timeout + serialized/trailing pushes + savedAt sanity + winning-side hash; instance lock heartbeat 30s/fresh 180s; persister follows latest api; send queue bounded (stale non-command drops), effect sends paced; startBot single-flight, watcher once. Deferred (designed round): credential-timeout cancellation, persist-before-gates ordering.
- **Reply flows:** String messageID keys everywhere (panel/games/tiktok/goatstore/sing); consumption everywhere — panels, games, tiktok, sing lists can't re-run/replay; games exact-match answers + TTL; goatstore author-before-install + page-offset fix + strict numbers; tiktok validate-before-unsend + debounce + fail-closed reaction author; sing author/TTL/strict number; strict numbers in join/settings/acp; listbox name fallback.
- **Commands:** media failures ❌-only (lyrics/songinfo/meme/wallpaper/pinterest/qr/texttoimage/appstore/emojimix/emojimean/setavt/music-reply), raw err.message leaks stripped, help guide body shown, eval/setname/backupdata/moon/rankup guards.
- **Autolink (2026-12-22 19:55 +06, "video link dile download hocche nah"):** modern FB share links (`/share/1AbC...`, no v/r) and `story.php?story_fbid=` links never matched the trigger; Messenger-wrapped `l.facebook.com/l.php?u=` links are now unwrapped; instagr.am + IG share + YouTube clip links trigger; apiDownload tries the second downloader API when the first API's media URL is dead (was Promise.any, one shot); CDN Range-probe refusal falls back to plain GET. His caption/author unchanged, failure ❌ only, non-video links still never trigger.
- **Pack live verification (2026-12-22 19:58 +06):** every v3.4.0–v3.4.2 pack command checked for real. Info pack dead endpoints swapped to working free routes (frankfurter.dev, World Bank, ipwho.is, Kitsu, Cinemeta, ROR, sunrise-sunset, currentuvindex). Pollinations anonymous tier now 1 image+1 text/45s — AI text ladder free.ai → TokenZero → OVH → llm7 → Pollinations; images queue + retry-after waits, nologo kept. waifu.pics dead → nekos.best primary. Image cards all render (stream-cleanup race, jail/love/clock/calendar/rip/certificate overflow fixes); games disarm old board on restart; rollnumber/zodiac/titlecase/binary/morse/anagram/fraction fixes.
- **GoatStore install system (2026-12-22 20:04 +06):** any installed command works — shared compat normalizer (mixed-case/string aliases, Mirai run/handleReply shapes, missing category/name), transactional install with rollback, bounded shell-free dependency auto-install (blocked FCA packages still refused), duplicate name refused/alias dropped, reinstall/uninstall purge, boot loader same normalization. Install failure = ❌ only.
- Commands stay 358. LOADED 358. **Live test:** `_pending` → reply `1` approves; `_pending` → plain `1` approves; `reject 1` rejects; FB share/reel + IG reel + TikTok + Shorts links download; `_goatstore install <n>` then run it.

## v3.4.4 — anti-checkpoint hardening (fewer Facebook touches)

- **Context (2026-12-22):** checkpoints at 10:46, 11:25 and ~16:52 +06 despite warm-session continuation, after a day of many deploy logins. Audit of every scheduled/boot Facebook touch; the bot now talks to Facebook far less. No code can guarantee Facebook never checkpoints a datacenter-IP session — this removes the self-inflicted triggers.
- **Daily credential cookie refresh OFF:** `intervalGetNewCookie` was 1440 (a full email/password login every 24h — the riskiest scheduled touch). Now 0 in config, and code requires explicit `config.antiSuspend.allowCookieRefresh === true` before it can ever schedule; recovery stays on the fresh-cookie path.
- **Token/dtsg refresh 30m → 6h** (was 48 Facebook hits/day); failure-driven refresh still covers a stale token. Duplicate 48h `refreshFb_dtsg` interval in `bot/custom.js` removed — one refresher only.
- **Scheduled MQTT restart floor 6h → 24h:** a healthy listener needs no scheduled restart; each restart is a getSeqID probe + reconnect. Death is still handled by the gentle re-listen ladder.
- **Boot mbasic pre-check probe removed:** diagnostic only (never blocked login) yet an extra Facebook hit on every boot, on both session and account.txt paths. The real login + messaging verify probe is the verdict; warm-continuation gating unchanged ("unknown" stays inconclusive).
- **Thread-info refresh:** `autoRefreshThreadInfoFirstTime` now false; even when enabled, at most once per 24h per thread (persisted) and never blocks the reply (was one awaited getThreadInfo per active thread per deploy).
- Unchanged, audited clean: send pacing (≥2000ms/thread, ≤8/min, actions 30/min), typing gap 8s, presence only on connect, UA consistent (Chrome 131 everywhere), login budget 1/6h, checkpoint quiet 24h, getSeqID only on listen (verify probe hands its listener over — no double probe), autoSyncWhenStart already off.
- Commands stay 358. LOADED 358. **Live test:** fresh cookie → login ok; `_uptime` reply; then leave it running — no deploy, no restart.

## v3.4.3 — fresh cookie wins boot + angry-react unsend fix

- **Live bug (2026-12-22 11:04 +06):** operator pushed a fresh account.txt cookie, but boot reused the warm session file ("newer than account.txt" — the mirror restore rewrites it at boot, so mtime always favoured it), Facebook refused that session and login deferred 349 minutes behind the budget.
- **Fix:** account.txt CONTENT hash (sha256, values never stored/logged) tracked in session-file meta + mirror payload. Changed content = operator fresh cookie: it wins over warm session/backup regardless of mtime, and ends BOTH the login-budget deferral and checkpoint quiet immediately. Boot-seen hash is recorded + mirrored each boot; the bot's own rewritten account.txt hash is tracked separately so it never reads as an operator change. Migration rule: a refused/quiet warm session meeting a different usable account.txt cookie also yields immediately; a healthy warm session still wins over the stale repo cookie on normal deploys.
- **Angry-react unsend:** live admin 😡 arrived with the admin id in senderID and skip-role fired. Admin proof is now accepted from either id field (roles computed for both), bot ownership by bot UID string in either field or the sent-message registry — which now also registers direct `api.sendMessage` sends. Member 😡 still does nothing; admin 😡 on a member message still cannot unsend it.
- Commands stay 358. LOADED 358. **Live test:** push fresh cookie → login proceeds immediately (no deferral); admin 😡 on a bot message → unsent; member 😡 → nothing.

## v3.4.2 — help pages (_help/_help2) + many AI commands (334 → 358)

- User order (2026-12-22 10:17 +06): with 334 commands _help sent two messages; now _help = page 1 only and _help2 = page 2 (alias of help, no extra LOADED command). Same design (ZK BOT header, one box per category); categories split evenly by size, page footers "Page 1/2 — type _help2" / "Page 2/2 — type _help" with the thread prefix. _help <command> detail unchanged. Help command v3.0.
- User order (2026-12-22 10:19 +06, last deploy then 10+ day running): many AI commands, all original (author ZK Zihad, category ai, failure ❌ only).
- **Picture styles (13)** via the Pollinations/Flux pipeline with per-style prompt enhancement: `_aianime`, `_aiphoto` (realistic), `_ailogo`, `_aiwallpaper` (720×1280), `_aiavatar`, `_aiposter` (832×1216), `_aicartoon`, `_ai3d`, `_aipixel`, `_aisketch`, `_aiwatercolor`, `_aicyberpunk`, `_aifantasy`.
- **_aivideo:** no free AI-video route exists without an account/key, so it is honest — a Flux AI image animated with ffmpeg zoom/pan motion into a 5s 720×720 MP4; guide and caption say "animated video", never fake AI video.
- **AI text types (10)** via the _gpt Gemini/Pollinations ladder with per-type system prompts: `_story`, `_poem`, `_essay`, `_codeai`, `_translateai`, `_summarize`, `_rewrite`, `_captionai`, `_nameai`, `_explainai`.
- **No watermark anywhere** (user order 2026-12-22 10:23 +06): Pollinations images already carry `nologo=true` (flux/aiimage/styles/aivideo/texttoimage/gpt); TikTok downloads never pick the `wmplay` watermarked file anymore (only-watermarked = ❌); autolink already used hdplay/play only; certificate card "ZK" seal text removed; direct-image APIs serve source images with no overlay.
- **Full command check** (10:23 order): loader simulation registers all 358 files; smoke test of every command's onStart with mocked ctx — 344 reply/react, 12 network commands timed out on live APIs (no crash), restart/update excluded (process.exit), 0 throws, 0 silent after fixing bare `_badwords`/`_eval`/`_setname` usage replies and `_setlang` SyntaxError never being called.
- **Final clear-up** (user order 2026-12-22 10:26 +06): removed provably unused deps (node-cron, sharp, form-data, request-promise, tinyurl, prompt-checkbox, npm-size, terser, javascript-obfuscator, eslint + configs/plugins, prettier, os shim — GoatStore commands auto-install their own deps; pm2/jsonlint/sqlite3 kept, they are used), dead duplicate `dashboard/views/dashboard-welcome copy.eta` and `.eslintrc.json` deleted, local tmp/cache artifacts cleaned. package-lock 959KB → 536KB.
- Commands 334 → 358. LOADED 358. **Live test:** `_help`, `_help2`, `_aianime sigma boy`, `_aiwallpaper sunset`, `_aivideo sigma boy`, `_story a brave cat`, `_poem rain`.

## v3.4.1 — _tiktok subcommand system (menu/profile/search/users/video/follow/like)

- User screenshot spec (2026-12-22 09:45 +06): TikTok speed/design/list stay exactly (real titles, preview collage, react/next page edit, title-only caption); only the subcommand system is added. Bare `_tiktok` → menu with the current prefix. `_tiktok profile @username` → profile info (name, followers, following, likes, videos, bio) via TikWM `/user/info`. `_tiktok search <keyword>` → existing search list, number reply downloads. `_tiktok users <keyword>` → numbered user list (name + @username + followers) via TikWM `/user/search`. `_tiktok video <link>` → existing download path. Old bare `_tiktok <keyword>` still searches.
- `_tiktok follow @username` / `_tiktok like <link>` (admin): no working route exists without a logged-in TikTok account session, so they honestly reply ❌ only (admin gate first) — never fake success. Menu lines kept per his spec.
- Commands stay 334. LOADED 334.
- **Loader fix (live v3.4.0 showed LOADED 332, no errors):** the boot filter excluded any file ending `eg.js` / `dev.js`, silently skipping the real commands `_beg` (`beg.js`) and `_stddev` (`stddev.js`). Filter now requires the dotted suffixes `.eg.js` / `.dev.js` (boot loader + `cmd`/`event` loadall reload paths), pinned by a loader-simulation test asserting every `scripts/cmds/*.js` registers.

## v3.4.0 — 300+ commands (107 → 334) + _gcadmin self-promote

- User orders (2026-12-22 09:23–09:30 +06): many types of commands, 300+ total, all working, all in ONE final deploy; where API links/tokens are needed Muse sets them up (free no-key APIs; keys env-only, never hardcoded); bare `_gcadmin` by the bot admin promotes him to GC admin.
- **227 new original commands** (author ZK Zihad, simple design, minimal English, failure ❌ only): fun/games 45 (`_coin`, `_dice`, `_rps`, `_trivia`, `_hangman`, `_tictactoe`, `_ship`, …), text tools 38 (`_reverse`, `_base64`, `_morse`, `_passwordgen`, `_sha256`, …), utility/math/converters 50 (`_agecalc`, `_bmi`, `_tempconvert`, `_loancalc`, `_romannumeral`, …), info/API 37 (`_countryinfo`, `_ipinfo`, `_cryptoprice`, `_pokemoninfo`, `_dogpic`, `_apod`, …), image cards 25 (local canvas: `_textcard`, `_wantedposter`, `_certificate`, `_neontext`, `_clockimage`, …), group/economy/anime/islamic/misc 32 (`_tagall`, `_work`, `_gamble`, `_bank`, `_shop`, `_animequote`, `_hadith`, `_tts`, `_shortenurl`, …). Shared pack engines in `scripts/cmds/assets/zkPack*.js`; every command mock/unit tested (success + usage/failure).
- **APIs:** all free, no key — REST Countries, ip-api, Google DNS, Open-Meteo, CoinGecko, USGS, Open Library, iTunes Search, TVMaze, Jikan, PokeAPI, Dog CEO, TheCatAPI, RandomFox, random-d.uk, WhereTheISS, Open Notify, RandomUser, Hipolabs, GitHub, npm, Wikipedia, Urban Dictionary, Nager.Date, Frankfurter, AnimeChan, waifu.pics, Google Translate TTS, is.gd/TinyURL, bwip-js. Only optional env: `NASA_API_KEY` for `_apod` (free; DEMO_KEY fallback when unset). API down/key missing = ❌ only, never fake output.
- **_gcadmin v1.1:** bare `_gcadmin` by the bot admin (role≥2) in a group where the bot is GC admin but he is not → bot promotes him (`changeAdminStatus` with his UID); already admin = ✅ already; member/thread-admin bare keeps list view (no self-promote); bot not GC admin / API failure = ❌ only. `_gcadmin list/add/remove` unchanged.
- Commands 107 → 334. **Live test (after the one deploy):** `_coin`, `_trivia`, `_reverse hello`, `_agecalc 2000-01-01`, `_countryinfo Bangladesh`, `_dogpic`, `_textcard ZK Bot`, `_tagall`, `_work`, `_gcadmin` (bare, bot admin). LOADED 334.

## v3.3.1 — _listbox add/out, _join adds the admin, AI commands, boxinfo design

- User refinements (2026-12-22 09:20 + 09:21 +06): _listbox lists every GC the bot is added in, with add/out options below and reply-number select; _join lists the bot's GCs, marks where the admin is not a member, and replying that number makes the bot add the admin.
- **_listbox** (bot admin only, command v1.1): numbered list of every group the bot is in (name + member count). Reply a number → submenu [1] Box info [2] Out (leave group) [3] GC admins list. Reply "add" → pending group invites, reply a number to accept/join (same flow as _join pending). Reply "out <number>" → leave that group after a "yes" confirm (cancel sends nothing).
- **_join** (bot admin only, command v1.2): lists the bot's groups; groups the admin already is in are marked ✅, the rest "(not joined)". Reply a number → the bot adds the admin to that group (already-joined number is info only, no add call). Pending invites kept as `_join pending` (or reply "pending").
- **FCA ZK:** new `leaveThread` (remove self on the Mercury remove_participant wire); `addUserToGroup`/`removeUserFromGroup` now also treat a non-JSON 200 as failure — no fake add/remove/leave anywhere. Failure is ❌ only.
- **AI commands** (user order 2026-12-22 09:23 +06, original, simple design): `_flux <prompt>` AI image with the Flux model and `_aiimage <prompt>` with the default model (Pollinations image API, free; timeout + size/magic checks; image attachment with short caption); `_aichat <message>` AI chat on the _gpt ladder (Gemini/OpenAI keys when set, Pollinations free fallback, no duplicate keys), `_aichat -m <model> <message>` picks that Pollinations text model honestly. Failure is ❌ only; empty prompt shows usage.
- **_boxinfo design** (user screenshot 2026-12-22 09:24 +06): tree-box `╭─× Group Info ×─╮`, ♡ bot name, Name, Group id, Approval 🟢/🔴 from the real thread approvalMode, Emoji, 👥 Members, ♂️ Male / ♀️ Female (known gender only, unknown in neither), 👑 admins (N) bullet names, 💬 Total Message from the thread msgcount data. Missing data shows —, never fake numbers. Same card in _listbox submenu and _settings [14] (one source, `zkGroupInfo.js`); boxinfo command v1.1.
- Commands 104 → 107. Proven with mock tests (`tests/zk-v331-listbox.test.js`, `tests/zk-v331-ai.test.js`).
- **Live test (after deploy):** `_listbox` → reply 1 → reply 1; `_listbox` → "add"; `_join` → reply a (not joined) number → admin added; `_flux a sigma boy`; `_aiimage a red car`; `_aichat hello`; `_boxinfo`. LOADED 107.

## v3.3.0 — _acp accept friend requests

- User order (2026-12-22 09:00 +06, corrected 09:01): _acp is NOT a control panel — _acp = accept friend requests. gcadmin/settings/config/join/acp are admin commands.
- **_acp** (bot admin only): lists who sent friend requests (numbered name + UID); reply with a number to accept that request, "reject <number>" (or `_acp reject <number>`) to reject. Empty list says so; failure is ❌ only, never fake success.
- **FCA ZK:** `getFriendRequests` + `handleFriendRequest` built original on the legacy ajax wire (requests page parse + POST /ajax/friends/requests/response/ confirm/delete), replacing the notImplemented stub. Non-JSON/checkpoint responses are classified failures.
- Commands 103 → 104. Proven with mock tests at command + FCA layers (`tests/zk-v330-acp.test.js`).
- **Live test (after deploy):** `_acp` → list; reply a number → accepted. LOADED 104.

## v3.2.9 — _settings + _config panels, _boxinfo, _listbox, _join, _gcadmin

- User screenshots + orders (2026-12-22 08:51–08:54 +06): other bots' panel systems, built original — and "Jeno sob kisu kaj Kore": every menu item must actually work, anything that cannot is left out entirely.
- **_settings** (bot admin only, reply-number menu, 14 items): prefix (group/global/reset), bot name, admin list add/remove, language (en — the only language pack), auto-restart shown OFF and impossible to re-enable from the panel, check updates (version + GoatStore total), banned users/groups with unban by number, announcement to all groups (confirm step, paced), find UID by username/link, find group ID by name, change group emoji, change group name, view group info.
- **_config** (bot admin only, 4 items — only what FCA ZK can really do): edit bot nicknames in all groups, view pending messages (approve/reject by number), view unread messages, send a message by ID. Left out because the engine has no API: edit bio, block/unblock, friend add/accept/decline/delete, change avatar, avatar shield, create/delete/comment post, post feelings, spam view, external notes, log out.
- **_boxinfo** (everyone): this group's name/ID/members/admins/prefix/emoji/language — one shared source with _settings [14] and _listbox. **_listbox** (bot admin): numbered group list with member counts, reply a number for that group's info. **_join** (bot admin): pending group invites, reply a number to accept and join (Facebook gives a bot no join-by-link/self-add API). **_gcadmin** (group admins + bot admin): admin list, add/remove group admin by mention/UID; bot must be group admin, failure is ❌ only.
- **FCA ZK:** group name/emoji writes now use the legacy thread-settings wire first (`set_thread_name`, `save_thread_emoji`, same family as the proven nickname route) with fallback; admin-status change also treats a non-JSON 200 as failure — no fake success anywhere.
- Commands 97 → 103. Every item proven end to end with mock tests (`tests/zk-v329-panels.test.js`).
- **Live test (after deploy):** `_settings` → reply 1 → reply a prefix; `_config` → reply 3 (unread); `_boxinfo`; `_listbox` → reply 1; `_join`; `_gcadmin`. LOADED 103.

## v3.2.8 — Runs everywhere: Render, Railway, Replit, VPS + many more

- User orders (2026-12-22 08:20 + 08:26 +06): the bot must run on every host — Render, Railway, Replit, VPS and many more deploy places.
- **Railway:** `railway.json` healthcheck on `/healthz` (300s timeout), single replica, restart on failure, start via `bash run.sh`.
- **Replit:** `replit.nix` now provides ffmpeg + yt-dlp alongside Node 20.
- **VPS:** `install-vps.sh` installs yt-dlp and supports an optional `.env`; systemd unit (`deploy/zk-bot.service`) and `docker-compose.yml` updated to match.
- **Node pin:** `engines.node >=20.0.0` in package.json plus `.nvmrc` (20), so every host builds on the same runtime.
- **Health server** binds `0.0.0.0` and respects the `PORT` env, so platform healthchecks reach it anywhere.
- **Many more places:** the `Dockerfile` runs on any Docker host (Koyeb, Fly, Heroku-container, Pterodactyl panels) with a `/healthz` HEALTHCHECK; `fly.toml` (Fly.io, always-on, `/healthz` check); `Procfile` + `app.json` (Heroku-style/button, container stack, zero required env); `npm start` / `bash run.sh` on any Node 20 host; PM2 `ecosystem.config.js` for panels/VPS (single instance, autorestart, no env block). Every config: correct start command, `PORT` respected, `/healthz` where supported, no required env vars — pinned in `tests/zk-deploy-targets.test.js`.
- Fork setup unchanged: a fresh fork still needs only the account.txt cookie + config.json name/prefix/admin UID — zero env vars.
- **Live test (after deploy):** bot online, LOADED 97, `_uptime` Running counting from boot; `/healthz` answers on the host port.

## v3.2.7 — _uptime one Running line, _wl global admin switch, clear-up

- User screenshot spec (2026-12-22 07:59 +06): the card showed two lines, "Running: 0d 0h 8m" then "0d 0h 8m 58s". The first line is removed and "Running:" now fronts the full breakdown — one line: "Running: 0d 0h 8m 58s". Everything else in the card stays exactly (Days/Hours, Minutes/Seconds, SYSTEM block, Bot/Commands/Users/Threads). Uptime command 2.3 → 2.4.
- **_wl one global admin switch** (user order 2026-12-22 08:04 +06, like _noprefix; replaces the thread-admin pass): `_wl on` in any group → everywhere only the bot admin (role >= 2) can use commands; members and thread admins get nothing (no reply, no reaction). `_wl off` → everyone again. Persisted in globalData (`zkWhitelist`) across restarts; `_wl` itself is bot-admin only (role 2, command v1.1).
- **Clear-up** (user order 2026-12-22 08:02 +06): dead-file sweep removed `database/zk-avatar-catalog.json` (empty; avatar removed v3.1.0, zero references) and `assets/banner.png` (470 KB, unreferenced — README uses `assets/banner.svg`). Everything else is referenced or auto-loaded (97 command files = LOADED 97; deploy configs, shell/test scripts, dashboard, FCA ZK all kept). Speed audit: no cloneDeep/getAll or sync writes on the per-message path (sync writes only in rare admin commands; uptime counts O(1)); prewarm and pacing buckets (2000 ms/thread, 8/min messages, 30/min actions) intact. Session audit: login budget (cold only), 24h checkpoint quiet, encrypted mirror, instance lock, warm continuation, no auto-restart — all default-on and pinned; no gap found.
- **Live test (after deploy):** `_uptime` single "Running: Xd Yh Zm Ws" line; `_wl on` → member command in another group gets nothing, bot admin works; `_wl off` → everyone works. LOADED 97.

## v3.2.6 — Running counts from process boot (restart/deploy reset, install does not)

- User rules (2026-12-22 07:34 +06, supersede the v3.2.4 never-reset and v3.2.5 manual-restart-detection rules; other forks work this way): `_restart` = FULL process restart (any problem clears) and uptime/Running resets fresh; a GitHub push/deploy also resets Running; installing a command file from GoatStore hot-loads with NO restart and does NOT reset Running; no auto-restart (removed v3.2.4, stays removed).
- **Simplification:** `bot/login/zkRunStart.js` now holds only the process boot moment (`Date.now() - process.uptime()` at load; `ZK_RUN_STARTED_AT` env override kept for forks). The mirror-persisted run start, earliest-wins merge, seed, local run record and v3.2.5 boot-meta detection (commit/instance/heartbeat) are removed; the session-mirror payload no longer carries run/boot meta (older mirrored values are ignored), and the 4-minute mirror heartbeat pushes are gone. Card format unchanged (`Running: Xd Yh Zm` first line, old fields kept); `/uptime` `runStartedAt` = boot, `runningDays` from boot. Boot log: `[ZK Run] Running count started at boot.`
- **`_restart`** (role 2, command v1.2): already a full `process.exit(2)` after the reply — verified and pinned; the host starts a fresh process, the session continues via the mirror, Running starts fresh.
- **GoatStore install:** already hot-loads via the framework loader — verified and pinned (install never calls `process.exit`, Running untouched; no exit path in `zkGoatStore.js`/`goatstore.js`).
- **Live test (after deploy):** `_uptime` shows `Running: 0d 0h …` counting from the deploy boot; `_restart` → bot returns, Running fresh from that boot; `_goatstore install <cmd>` → command works immediately, Running unchanged. LOADED 97.

## v3.2.5 — Manual restart resets Running; deploy keeps it

- User rule change (2026-12-22 07:14 +06, supersedes the v3.2.4 never-reset rule): no auto-restart (removed in v3.2.4, stays removed, pin test kept); when he manually restarts, uptime resets and Running starts fresh from that moment; a GitHub push/deploy does not reduce uptime; otherwise Running counts continuous days.
- **Detection:** the encrypted session-mirror payload now also carries `lastBootCommit` (`RENDER_GIT_COMMIT`, else package version), `lastInstanceId` (`RENDER_INSTANCE_ID`) and `lastHeartbeatMs` (refreshed by mirror pushes, driven throttled from the instance-lock heartbeat; never pushed before the boot decision reads the stored meta). Boot decision in `bot/login/zkRunStart.js` (`evaluateBoot`/`applyBootDecision`): commit changed = deploy → keep; same commit + new instance + heartbeat <10 min = manual restart → reset to now, log `[ZK Run] Manual restart detected — running count reset`; heartbeat 10 min–1 h = brief platform hiccup → keep; heartbeat >1 h = honestly down → reset (a tana count must not claim days it did not run); no stored meta (first boot / pre-v3.2.5 payload) or same/unknown instance → keep, seed rules unchanged. `ZK_RUN_STARTED_AT` override still wins and never resets. After this deploy the stored commit changes, so the count keeps from 2026-12-21 23:54 +06; his next manual restart resets it.
- **Live test (after deploy):** `_uptime` Running still counts from 2026-12-21 23:54 +06; he restarts manually → boot log `[ZK Run] Manual restart detected — running count reset` and `_uptime` shows `Running: 0d 0h …`; a later deploy keeps the count. LOADED 97.

## v3.2.4 — _uptime shows continuous running days (restart-proof)

- User requirement (2026-12-22 06:41–06:42 +06): "_uptime koydin tao dekhay lage" — the card must show how many days the bot has run continuously (tana 10+ day), and a restart must never reset it. Process uptime resets on every Render restart, so the run start is now persisted.
- **Persisted run start** (`bot/login/zkRunStart.js`): rides the encrypted session-mirror payload (`runStartedAtMs`), restored on boot, with a local copy beside the quiet file. Merge rule: earliest recorded value wins — restarts/deploys can never move it forward; nothing auto-resets it. `ZK_RUN_STARTED_AT` (ISO or epoch ms) is the explicit override. One-time seed when nothing is recorded: 2026-12-21T23:54:00+06:00 (session-mirror activation, the current run's start).
- **Card:** `_uptime` gains a days-first `Running: Xd Yh Zm` line; every old field (process uptime breakdown, system, totals) is kept. Uptime command 2.2 → 2.3.
- **Endpoint:** `/uptime` JSON gains `runStartedAt` (ISO) + `runningDays`; existing fields unchanged.
- **Daily auto-restart REMOVED:** root cause of the 2026-12-22 06:00 +06 restart was the bot's own scheduled cron `"0 0 * * *"` ("AUTO RESTART: Restarting...") — not Render, not a crash. User order: no restarts. The cron registration code path in Goat.js is deleted (no config value can re-arm it) and `config.autoRestart.time` is `null`; pinned by test.
- **Live test (after deploy):** `_uptime` shows `Running: 0d …` counting from 2026-12-21 23:54 +06 and keeps counting across any restart; `/uptime` carries `runStartedAt` + `runningDays`; no "AUTO RESTART" line at midnight. LOADED 97.

## v3.2.3 — Login budget gates cold logins only (warm-session continuation fix)

- Live bug (2026-12-22 00:37 +06, instance hnrf7): the warm session restored from the mirror (`enc=aes-256-gcm`, session file valid, cookie keys present), then `[ZK LoginGuard] Login budget exhausted (1 full login per 6h; 1 in window) — deferring login by 317 minutes.` The bot sat offline holding a living session. Root cause: the budget bypass required the cookie pre-check to report "valid", but from a datacenter IP the pre-check routinely returns "unknown" (inconclusive) for healthy sessions — and every warm boot had been recorded as a full login, so the mirrored history itself kept the budget exhausted.
- **Budget scope:** the 1-per-6h budget now gates COLD / credential logins only. A warm-session continuation — structurally valid session/backup source (mirror-restored or local `account.session.json`), probe not conclusively refused ("unknown" included), no recorded auth refusal for this fingerprint — proceeds immediately and records NO budget entry. Recovery re-logins and credential logins remain full logins, gated and recorded exactly as before.
- **Refusal path:** an auth/checkpoint refusal of a continuation (login error or messaging-verify refusal) is recorded as kind `session-refused` (counted like a full login, persisted + mirrored), ends the bypass for that cookie, and the fall-through paths (cookie full login / credential fallback) defer under the normal budget+quiet rules — across restarts, via the mirrored history. Network/unknown failures never end the continuation. A fresh cookie clears the refusal state.
- **History hygiene:** `recordLoginAttempt` refuses to record continuations (history byte-for-byte unchanged), the budget evaluator excludes `session-continuation` entries unconditionally, and recovery seeding ignores them — mirrored history can never re-create the bug.
- **Live test (after deploy):** boot log shows `[ZK LoginGuard] Warm session continuation (source=session, probe=unknown) — continuing the living session...` then login ok + LOADED 97 with no "Login budget exhausted" deferral; a second rapid deploy also continues without deferral and the log shows no new "Full login attempt recorded" for the continuation.

## v3.2.2 — Speed: reaction bucket split, no sync blocks on the command path

- Live root cause (2026-12-22 00:04–00:06 +06, ZK Zihad: "sob command gula slow kno"): sends escalated 419ms → 8.1s → 15.4s → 29.7s. v3.2.1 put reactions/edits/unsends in the same 8/min burst-3 message token bucket — every feedback command (⏳ react + send + ✅ react) ate 3 tokens, the bucket emptied, and successive sends queued 7.5s apart. WATCHDOG also flagged 2.1–2.4s event-loop blocks.
- **Separate action bucket:** reactions/edits/unsends now draw from their own 30/min burst-10 bucket (`acquireGlobal`); they stay burst-bounded but can never starve message sends. Message pacing is unchanged (≥2000ms/thread, ≤8/min, burst 3) — speed comes from removing blockage, not pacing.
- **No sync blocks:** `_uptime` counts from the `global.db` backing arrays (O(1), 15s cache) instead of `getAll()`'s synchronous `_.cloneDeep` of every record; the GoatStore catalog snapshot persists async + debounced + compact (was a sync pretty-JSON write of the full catalog on the command path).
- **Timing breakdown:** `[ZK Send]` now logs `queueMs=` (pacing wait) and `ackMs=` (wire time) so future slowness is attributable from logs alone. A slow ack never blocks the next send's start (pacing gates starts; acks run in parallel) — pinned by test.
- **Boot prewarm:** after commands load, the GoatStore raw catalog and uptime stats warm in the background (`[ZK Prewarm]`), so first commands are fast.
- **Live test (after deploy):** `_uptime` ×3 in a row → each reply ~1s, log `[ZK Send] via=mqtt ms=<~1s> queueMs=<small> ackMs=<small>`; `_goatstore` then `_uptime` → no escalation; WATCHDOG shows no event-loop block warnings.
- **Cleanup (his 2026-12-22 00:17 +06 orders):** `_nativetest` removed entirely (the public `_effect` stays); `newcommand.eg.js` (unloaded example file) and `getfbstate` (exported the session cookie into chat — dangerous, unused) removed. Commands 99 → 97.
- **Error safety net (his 2026-12-22 00:18 +06: "jate error na ache"):** command failures no longer reply with error text + stack traces — the handler's 8 error-reply sites now log server-side and degrade to exactly one ❌ reaction (deduped per message; non-user-invoked paths log only). Pinned by test: a throwing command yields one ❌, zero replies, zero unhandled rejections.

## v3.2.1 — Hardening: mirror safety, quiet persistence, single-instance lock, pacing coverage

- Pre-10-day-run audit fixes (2026-12-21 22:40 +06), after the 22:33 +06 checkpoint from two deploys three minutes apart:
- **Mirror safety (critical):** the warm-session mirror now requires BOTH `ZK_SESSION_GITHUB_TOKEN` and `ZK_SESSION_KEY` — token set but key missing leaves the mirror inert with a boot warning, and session material is never pushed unencrypted (`encodeRemoteSession` throws without a key). Default repo moved from `ventronai/zk-goatstore-data` (public since the v3.2.0 always-on catalog) to the dedicated private `ventronai/zk-session-private` (`ZK_SESSION_REPO` still overrides).
- **Quiet persistence:** the checkpoint-quiet state (`enteredAtMs`, `untilMs`, `reason`, fingerprint) rides inside the encrypted mirror payload and restores on boot (later `untilMs` wins), so the 24h quiet period survives deploys on ephemeral-disk hosts. Entering/leaving quiet mode force-pushes the mirror; a fresh cookie still ends quiet mode immediately.
- **One credential login per refresh cycle:** the scheduled cookie refresh now hands its appState over through a one-shot slot (`zkPendingAppState`) and re-enters `startBot()` with no argument — the old `startBot(appState)` passed the array as the `loginWithEmail` flag and ran a second password login in the same cycle. The single login is budget-recorded as `kind=credential`.
- **Surface discipline:** an mbasic checkpoint classification now stops the credential chain — www is no longer tried after a checkpoint on any surface (`shouldTryWwwAfterMbasic`); flow-specific failures (unknown / login-rejected / missing-field / LOGIN_FAILED) keep their one www attempt.
- **Single-instance lock:** with the mirror configured, boot takes `session/instance-lock.json` in the session repo before its first login attempt — a fresh lock (<90s heartbeat) from the previous instance delays login until the heartbeat expires or 120s pass, then takes over; the running instance heartbeats every 60s and releases on shutdown. Without the mirror, boot logs a warning that the guard is inactive. This removes the deploy-overlap double-login.
- **Pacing coverage:** reactions, edits and unsends now consume one token each from the same global send bucket (`acquireGlobal`, no per-thread spacing); per-thread message spacing is unchanged.
- **Live test (after deploy):** boot log shows `[ZK Lock] Instance lock acquired` (or the no-mirror warning until the session env is set); deploy again within minutes → new boot logs `[ZK Lock] Instance lock taken over after Ns wait` and no double login; `_goatstore` still serves from raw; reactions/edits still land (paced, never blocked). With `ZK_SESSION_GITHUB_TOKEN` set but no `ZK_SESSION_KEY` → boot warns the mirror stays OFF.

## v3.2.0 — GoatStore always-on: static raw catalog reads, API as fallback

- GoatStore like a public website (ZK Zihad 2026-12-21 22:22 +06: "onno k goatstore Kono kisu Kore nah jairek public Kore Kono run dewa system nai Mani website a moto" + "ei gula all time boshor khula thakbe"): catalog READS no longer depend on a hosted API being awake. The catalog already lives in his GitHub data repo (`ventronai/zk-goatstore-data`, the API's own storage), so reads go static-first to the raw GitHub CDN — `https://raw.githubusercontent.com/ventronai/zk-goatstore-data/main/index.json` and `files/<id>.js` (paths mirror the API storage layout) — which never sleeps. Any fork gets always-on reads with zero config once the data repo is public (ZK Zihad makes it public himself in settings, like the zk-bot repo).
- Client-side catalog: the index caches in memory + the disk snapshot (30-min TTL, refreshed on demand); search/list/trending/today run locally over it with the API's exact semantics (filters, scoring, paging, trending order). Installs download `files/<id>.js` from raw first — the safety scan, built-in collision guard and hot-load are unchanged. Logs name the serving source: `[ZK GoatStore] source=raw|api|stale total=<n>`.
- Fallback chain: raw failure (data repo still private → 404, CDN error) falls back to the v3.1.9 API wake-wait path, then to the stale snapshot; with no snapshot and everything down the command still reacts ❌ only — the local 37-entry seed is never shown as the store total. Writes (like, upload, publish, install report) stay on the API, unchanged. `ZK_STORE_RAW_BASE` overrides the raw base ("" disables static reads); `goatstore` 2.4→2.5.
- **Live test (after deploy + data repo made public):** `_goatstore` → home total from raw (log: `source=raw total=...`), works even while the API sleeps; `_goatstore search music` → results; `_goatstore install <id>` (admin) → installs from the raw file (log: `source=raw file id=...`); with the data repo still private → reads fall back to the API (log: `source=api reason=raw-failed`).

## v3.1.9 — GoatStore: wake-wait + disk snapshot, never shows 37 again

- GoatStore 37 bug (ZK Zihad 2026-12-21 22:15 +06: "Goatstore ki korchos command 37 kno r koi onk gula"): `_goatstore` showed "Total commands: 37" while the API healthz total was 4516. Root cause: the free GoatStore API was asleep, the bot's catalog fetch timed out after v2.9.71's single 3s retry, the in-memory catalog cache had died with the last bot restart (v3.1.7/v3.1.8 deploys), and the home screen fell back to the 37-entry local seed total. The API itself was healthy the whole time.
- Wake-wait: catalog reads (search/list/home/trending/today) now retry with backoff (3s → 5s → 8s → 10s, max 8 attempts) for up to ~75s — a free Render wake takes ~30-50s, so the first call after sleep still returns the real catalog. 502/503/504 while waking counts as retryable, not final. The command reacts ⏳ on the user's message while waiting and ✅ when the reply lands. Logs: `[ZK GoatStore] fetch retry n=<n> path=...`, `[ZK GoatStore] fetch ok total=<n> ms=<n>`.
- Disk snapshot: every successful catalog response persists to `database/zk-goatstore-snapshot.json` (atomic write, rawCode stripped, newest 200 keys) and loads lazily on first use, so bot restarts serve the last-good catalog stale (`[ZK GoatStore] stale total=<n> ageMs=<n>`) instead of the seed. A seed snapshot with the known home total (4516) ships in the repo, so even the first boot after a deploy never shows 37. An API answering an empty catalog mid-boot also serves the snapshot.
- Failure rule: with no snapshot and the API unreachable after the wake budget, catalog reads fail `ZK_STORE_UNREACHABLE` and the command reacts ❌ only — zero error text, zero local-seed lists (search/list/home/today and list paging included). The local seeded index now only serves when the cloud store is disabled entirely. Install/remove/upload/like stay live-only with their admin error replies; the safety scan, react page-edit and store design are unchanged. `goatstore` 2.3→2.4.
- **Live test (after deploy):** `_goatstore` → home shows the real total (4516), never 37 — first call after the API sleeps shows ⏳ for up to ~75s then the card (log: `fetch retry n=...` then `fetch ok total=4516`); `_goatstore search music` → real results; repeat after a bot restart with the API asleep → stale total from snapshot (log: `stale total=4516 ageMs=...`).

## v3.1.8 — Autolink: YouTube Shorts fixed via the piped ladder + speed everywhere

- YouTube Shorts (ZK Zihad 2026-12-21 21:50 +06: "YouTube short video link dile download Kore nah cross ache thik Koro Mani joto social video link dile download korbe r speed"): root cause was autolink's own ytdl-core path downloading straight from YouTube/googlevideo on the Ohio datacenter IP — the same bot-wall (LOGIN_REQUIRED / PO-token) and googlevideo 403 that pushed `_video`/`_ytb` to the piped-proxy-first ladder in v2.9.x — compounded by no deadline on `getInfo`/the download stream and no settle cap on the step race, so Shorts failed slowly (❌ after a long hang, then a 600s yt-dlp fallback). Autolink YouTube now normalizes every URL form (shorts/watch/youtu.be/live/embed/v/music, `v=` anywhere in the query) to a videoId and downloads through the proven zkMedia ladder (`downloadWithSources`: video cache → FastVideo probe-first piped-cmf-proxy-first with ≤720p size discipline + parallel Range chunks + all-403/timeout round-2 fresh re-resolve → legacy race → sequential fallback piped→cobalt→invidious→innertube→api→ytdl/yt-dlp). ytdl-core direct survives only as the ladder's tail and an explicit last-resort path (now with getInfo/stream deadlines + stall abort). YouTube `/embed/` + `/v/` links now also trigger (they are video links; v3.1.2's trigger list missed them).
- Speed for every platform: each download step gets a hard deadline (youtube 100s, facebook 60s, tiktok/api 45s) inside a 110s race settle cap, so a hung method is dropped on time instead of holding the reply; the yt-dlp fallback cap drops 600s → 180s. `saveStream` now rides zkWeb's keep-alive IPv4/DoH agents (no fresh TCP+TLS + system-DNS stall per request), aborts a stream that delivers no bytes for 12s, and downloads files ≥8MB in 4 parallel Range chunks when the CDN honors ranges (the first GET doubles as the probe — a 200 answer is consumed sequentially, nothing wasted). Non-YouTube downloads are cached by canonical key (FB reel id / IG shortcode / TikTok video id / X status id / cleaned-URL hash; LRU 30 files / 300MB, 7-day TTL) so a repeat link resends instantly (`winner=cache`); YouTube repeats hit the ladder's own video cache (`winner=youtube-cache`). Every download logs `[autolink] timing host=<host> totalMs=<n> winner=<step|youtube-<source>|cache|ytdlp|none>`. v3.1.2 rules unchanged: video-platform links only, failure = ❌ reaction only with zero error text, his box caption byte-identical. `autolink` 2.1→2.2.
- **Live test (after deploy):** send a YouTube Shorts link → video downloads with the usual caption (log: `[autolink] timing host=www.youtube.com totalMs=... winner=youtube-piped` or `youtube-cache` on repeat); send the same Shorts link again → instant resend; send an FB reel / IG reel / TikTok link twice → second send is `winner=cache`; send a dead/private video link → ❌ only, no error message.

## v3.1.7 — No-prefix: global, bot-admin only, no double reply

- No-prefix rework (ZK Zihad 2026-12-21 21:42 +06: "noprefix on korle prefix dile double kno... noprefix on korle eita shudu bot a admin a Jonno... ek gc te noprefix dile sob gc te jay nah kno... lekha ki ache noprefix kno"): no-prefix is now ONE global switch for the whole bot (`bot/handler/zkNoPrefix.js`, persisted in the globalData store under `zkNoPrefix`, same pattern as the whitelist) — turn it on anywhere and it applies in every group; no per-group re-enabling. While ON, only bot admins (config.adminBot, role 2) may run commands by bare name; members still need the prefix. OFF = prefix required for everyone. `_noprefix` is bot-admin only (role 2) and replies "✅ No Prefix ON (admin)" / "✅ No Prefix OFF". Thread prefixes are never rewritten by the mode (the old per-thread `data.noPrefix`/`data.prefix=""` model is gone; legacy thread values are ignored and fall back to the global prefix).
- Double-reply root cause fixed: `handlerAction` fires `onChat()` and `onStart()` for the same message, so in an old no-prefix thread bare "Prefix" hit BOTH prefix.js's onChat card and the prefix command itself — two cards. The dispatcher now precomputes the bare no-prefix route once per message (`bareRoute` in handlerEvents.js): when a message is dispatched as a bare command, that same command's onChat bare-word handler is skipped. One command → exactly one execution/reply (members' bare "prefix" still gets the single onChat card; the alive check on "-"/prefix-alone is unaffected).
- Prefix card: the group line always shows the effective prefix (thread prefix, else global) — never "(no prefix)" again. While the mode is ON it appends " (admin noprefix)" (card stays 74 chars, effect still renders). `prefix` 2.3→2.4, `noprefix` 1.0→2.0.
- **Live test (after deploy):** `_noprefix on` → in any group send `Prefix` → exactly ONE card showing the real prefix + "(admin noprefix)"; send `uptime` bare → works (admin); a member sending `uptime` bare → nothing, `_uptime` → works; `_noprefix off` → bare `uptime` stops working for everyone. Log judge: one `[ZK EffectReply]` line per `Prefix`.

## v3.1.6 — Compact prefix card so the native effect renders

- Prefix card effect render (live 2026-12-21 20:07 +06: alive-check bubbles rendered the rotating effects — fire orange, love pink in ZK Zihad's screenshot — but the PREFIX INFO card arrived plain even though every `[ZK EffectReply]` send acked `verify=ok`): Messenger does not apply the text-effect background/animation to the long boxed card (box-drawing borders, ~120 chars). The card is now compact — same header line and the same two info lines (🪩 global / 🪄 group, small-caps labels unchanged), with the `╭───` / `│` / `╰───` border lines removed (3 lines, 59 chars), so the effect renders like the alive bubble. Applies to every card send (info, bare "prefix", reset, global `-g` change, reaction-confirm — all share `prefixCard`). Effect rotation (love → fire → gift → celebration per thread) and the plain fallback are unchanged. `prefix` 2.2→2.3.
- **Live test (after deploy):** send `Prefix` → compact card arrives WITH the effect background/animation; send again → next effect in rotation. Log judge: `[ZK EffectReply] effect=<name> ack=... verify=ok`; the render on his phone is the proof.

## v3.1.5 — Prefix effect rotation: love → fire → gift → celebration

- Prefix effect rotation (ZK Zihad 2026-12-21 19:53 +06: "Shudu effect love kno ... fire, gift, celebration, love ei gula ek sathe dibe .. prefix dile prefix love card dey Aber prefix dile fire card dey ei rokom bolci"): prefix replies no longer always use `love` — the native text effect now ROTATES per thread in his order: 1st prefix reply = `love`, next = `fire`, next = `gift`, next = `celebration`, then back to `love`. `scripts/cmds/assets/zkEffectReply.js` holds the cycle (`EFFECT_CYCLE = ["love","fire","gift","celebration"]`) keyed by threadID, so each group cycles independently; with no threadID a global counter is used. Picking an effect advances the cycle immediately, so a failed effect send / plain fallback still moves to the next effect (the reply is never lost, and the next reply shows the next effect). The PREFIX INFO card and the alive-check reply share the same per-thread cycle; card/alive texts are unchanged. An explicitly named effect stays an override and does not disturb the rotation. Log lines keep `effect=<name>` (`[ZK EffectReply] effect=fire ack=... verify=ok`) so the rotation is visible in logs. `prefix` 2.1→2.2, `ping` 2.1→2.2.
- **Live test (after deploy):** send `Prefix` four times in one group → card arrives with love, then fire, then gift, then celebration animations (5th = love again); another group starts at love. Log judge: `[ZK EffectReply] effect=love|fire|gift|celebration ack=... verify=ok` in order; a `fallback=plain` line means that reply went plain and the cycle still advanced.

## v3.1.4 — Prefix replies ride the native text-effect wire

- Prefix effect (ZK Zihad 2026-12-21 19:35 +06, PREFIX INFO card screenshot circled in red: "prefix effect system boshao... ekhon to effect kaj Kore tai prefix effect gula boshao r prefix dile effect moto dibe"): the PREFIX INFO card and the alive-check reply ("ʜᴇʏ, ᴛʜᴀᴛ's ᴍʏ ᴘʀᴇғɪx!...") now send through the FCA ZK native text-effect path (`api.zkNative.sendTextEffect`, effect `love` — gift/fire live-proven 2026-12-21 09:32 +06, love ack-proven on the same wire), quoting the triggering message. Card text/layout and alive text are byte-identical; only the send gains the effect. New shared helper `scripts/cmds/assets/zkEffectReply.js`: if the effect path is unavailable or fails, the reply falls back to a plain send — the reply is never lost. Scope is prefix replies only (card on `_prefix`/bare "prefix"/reset/global-change/reaction-confirm + alive check); the react-to-confirm prompt and admin-denied error stay plain, `_help` untouched. `prefix` 2.0→2.1, `ping` 2.0→2.1.
- **Live test (after deploy):** send `Prefix` (or `_prefix`) → card arrives with the love effect animation; send `-` → alive reply with the effect. Log judge: `[ZK EffectReply] effect=love ack=... verify=ok`; a `fallback=plain` line means the effect send failed and the plain reply carried it.

## v3.1.3 — Fork-ready: cookie + bot name + UID only, zero env vars

- Fork setup (ZK Zihad 2026-12-21 19:17 +06: "Ami onno Gmail diye repo khulbo... shudu fb cookies bot name r uid korbe"): a fresh fork now needs exactly three things — (1) the bot cookie in `account.txt`, (2) `nickNameBot` + `prefix` + admin UID in `config.json`, (3) deploy. Zero-env audit: GoatStore default base fixed from rX's `https://store.cloudrx.cyou` to ZK Zihad's own public API `https://zk-goatstore-api.onrender.com` (`ZK_STORE_API_BASE` env still overrides; live Ohio already sets that env, so live behaviour is unchanged); FCA engine already defaults to FCA ZK with no `ZK_FCA_ENGINE` (unset/unknown → zk, pinned by test); warm-session mirror stays inert without `ZK_SESSION_GITHUB_TOKEN` (restore/push answer `no-token`, boot logs nothing); `FB_EMAIL`/`FB_PASSWORD` remain an optional fallback only (cookie-only boot never requires them, config ships with empty credentials); `_gpt` answers via the free Pollinations tier with no `GEMINI_API_KEY`/`OPENAI_API_KEY`.
- Deploy files cleaned so no host asks for env: `render.yaml` no longer prompts for secrets (`sync: false` gone) and no longer overrides fork prefix/name (`BOT_PREFIX=/` + `BOT_NAME=ZK Bot` removed — a blueprint deploy would have clobbered `config.json`); `.env.example` rewritten as all-optional with empty defaults (was: REQUIRED `FB_COOKIE`/`ADMIN_UID` + preset `/` prefix); `.replit`, `install-vps.sh`, `ecosystem.config.js` and `docker-compose.yml` next-steps now say account.txt + config.json only. PM2 no longer passes `--env-file=.env` (Node exits when the file is missing — a fork without `.env` would not start); `zkEnv.js` now loads an optional `.env` itself (host-set values always win, missing file is silent), and Compose marks `env_file` as `required: false`.
- README: Setup replaced with "Fork setup (3 steps)" (cookie → config name/prefix/UID → deploy); Deploy section states no env vars are needed on any host. `config.json` `_zkSetup` notes rewritten to the same 3 steps (values unchanged: `ZK Bot💀`, `_`, adminBot).
- **Live test (after deploy):** `_goatstore` search/list still answers (default base = own API); fresh-fork simulation is pinned by `tests/zk-v313-fork.test.js` (zero-env store base + engine + session mirror + credential + GPT + zkEnv boot in a clean env).

## v3.1.2 — Autolink: video links only, ❌-only failures

- Autolink trigger scope (ZK Zihad 2026-12-21 19:05 +06: "ektu link paile dorbe kno... fb, Instagram, YouTube, TikTok aro koto kisu video link dile download Kore r onno jei gula video link na sei gula dorbe kno"): autolink now triggers ONLY on video links — hostname AND video path pattern must both match (`isVideoLink` replaces the site-host allowlist). Facebook: `/reel/`, `/reels/`, `/watch`, `/videos/`, `/share/v/`, `/share/r/`, `fb.watch`. Instagram: `/reel/`, `/reels/`, `/p/`, `/tv/`. YouTube: `/watch`, `/shorts/`, `/live/`, `youtu.be`. TikTok: `/video/`, `/t/`, `/v/`, `vm.tiktok.com`, `vt.tiktok.com`. X/Twitter: `/status/`. Dailymotion: `/video/` (+ `dai.ly`). Vimeo: `/<numeric id>`. Streamable: `/<code>`. Reddit: `/comments/`, `v.redd.it`. Everything else — profiles, posts, groups, news sites, other platforms (Threads/Pinterest/SoundCloud/Twitch/LinkedIn…), direct media files (.mp4/.jpg/…), lookalike hosts — is ignored completely: no reaction, no message, no download attempt. Share attachments follow the same rule (a shared FB reel/video triggers; a shared FB post does not).
- Autolink failure UX (same report: "cross dile bot faile ba error msg dey kno 😒"): download failure now sends NO error text — the `SHOW_ERRORS` error reply (his earlier exception) and the oversized-video download-link fallback message are both removed; the failure reason goes to the console log only and the user sees the ❌ reaction. His success path is unchanged (same box caption, title/platform/size/secs).
- **Live test (after deploy):** send a Facebook profile link + a news link → nothing happens; send an FB reel / IG reel / YouTube / TikTok video link → video downloads with the usual caption; send a dead/private video link → ❌ reaction only, no error message.

## v3.1.1 — Bot nickname on group join fixed; music audio-only + fast (native sticker chase dropped)

- Music (ZK Zihad 2026-12-21 18:32 +06: "bad dey native gula lage nah ekhon music speed barao taratari 1s,2s audio dey" — live `_music mood off` had just delivered plain audio again, totalMs=7094 with pickerMs=1493 + IG 403 inside searchMs=2447 and uploadMs=4399): the native music-sticker chase is removed entirely — FB picker routes (MW/reel/Stories/library), IG catalog search + cookie parsing, the EAAD token route, XMA/LS sticker sends, the sticker-capture catalog (`zkMusicCatalog.js` + `database/zk-music-catalog.json`), `_nativetest music`, `docs/EAAD-MUSIC.md`, and the dead env surface (`ZK_IG_*`, `ZK_FB_ACCESS_TOKEN`, `ZK_FB_XMA_ID_FIELD`, `ZK_MUSIC_*_DOC_ID` — set values are now inert). `_music` is audio-only: engine search is iTunes direct (1.5s cap + one fast retry, 30min result cache, in-flight dedupe) over the keep-alive undici pool; the 30s preview bytes come from a new trackId disk cache (`getMusicPreview`: LRU 60 files / 64MB, 7d TTL, tmp dir like the sing/video caches) so a repeat track sends with no search wait and no download (`winner=cache` in the timing line); while a preview downloads, the Facebook upload connection warms in parallel. The Node HTTP transport now runs on shared keep-alive agents (every FB request previously paid a fresh TCP+TLS handshake — the upload host alone cost several hundred ms per media send), and `warmHost` pre-opens the upload pool at boot. The verified-delivery rule is unchanged (✅ only after the fetch-back verdict; ❌-only failures). Expected: cache hit / warm pool ≈ 1–2s end to end; a cold first hit pays search (~0.3–0.6s) + preview fetch + upload (~2–3s).
- **Live test (after deploy):** `_music mood off` twice — first run judge `timing ... totalMs=` (cold), second run judge `preview winner=cache` + `timing ... winner=cache` with a clearly lower totalMs; `_nativetest list` (effects only), `_effect love hello` (unchanged).

- Nickname (live 2026-12-21 18:25 +06: bot added to a group, welcome message arrived, but the `ZK Bot💀` nickname never appeared): two root causes. (1) `scripts/events/welcome.js` fired `api.changeNickname` fire-and-forget — no await, no catch, no log — so every failure vanished. The bot-join branch now sends the welcome first (a thread with no message yet rejects nickname changes with fbCode 1357031), then awaits the nickname set, logs `[ZK Welcome] nickname set thread=... ok=yes/no attempt=N error=...` (Facebook error text + fbCode only, never form values), and retries once after 3s; a failed welcome send still gets its nickname attempt before the send error propagates. (2) FCA ZK `changeNickname` posted to the invented `/messaging/set_thread_nickname/` + `thread_fbid` shape; the primary route is now the legacy Mercury wire (`/messaging/save_thread_nickname/?source=thread_settings&dpr=1` + `thread_or_other_fbid`), with `set_thread_nickname` kept as fallback for non-hard failures (auth/checkpoint/rate-limit verdicts never fall back). A 200 with a non-JSON body (login/checkpoint HTML) now counts as failure instead of silent success, FB error payloads surface their real text (`errorDescription`/`errorMessage`/known texts for 1545014/1357031), HTTP failures name the endpoint path, and a both-routes failure carries both reasons.
- **Live test (after deploy):** add the bot to a fresh group → welcome message arrives, then the bot's nickname shows `ZK Bot💀`; log judge: `[ZK Welcome] nickname set thread=... ok=yes`. If it still fails, the `ok=no ... error=` line names the Facebook reason (e.g. fbCode 1545014 = bot not in thread, 1357031 = thread needs a message first — the 3s retry covers the join race).

## v3.1.0 — Cleanup: avatar + bump removed, effects + music kept

- Removed at ZK Zihad's order (2026-12-21 18:00 +06: "effect gula kaj Kore oita thak r music file thak... avatar native file gula remove koro r bump file remove koro... repo Halka Koro"): the whole avatar native system (programmatic avatar creation, sticker-pack fetch, avatar power-ups 1000–1003, SelfieSticker capture/re-share, compositing core, `_nativetest avatar/avatarpower/avatarpack/avatarcreate`), the `_bump` command + LS forward send, and the FB music doc auto-discovery probe (it only ever logged `candidates=0` on this account; env doc capture `ZK_MUSIC_SEARCH_DOC_ID` stays). `_nativetest` keeps `effect` + `music` + `list`. 99 commands.
- Kept, unchanged: native text effects (`_effect`, LS power-up wire, gift + fire live-proven 2026-12-21), the music system (MW/reel/Stories/EAAD/IG/iTunes routes, audio preview live-proven, native sticker route when catalog ids are available), reply normalization (sing/tiktok/ytb number replies), all other commands, deploy configs and test scripts. Incoming SelfieSticker attachments now normalize as plain stickers.
- Repo lightened: 11 files deleted (5 source + 6 test files), nativeEffects/nativetest rewritten slim, runtime tmp media junk cleared locally.
- **Live test (after deploy):** `_effect love hello` (effect renders), `_music mood off` (audio arrives; sticker renders + plays = native proof), `_nativetest list` (effect/music only), `_help` (99 commands, no bump/avatar), `!sing -c 3 saiyara` → reply `1` (reply routing intact).

## v3.0.10 — Native music picker: Messenger sticker products + Stories route

- Music picker (live 2026-12-21 17:16 `_music mood off`: 9 routes, every catalog route `tracks=0`, `mw-messenger` + `mw-music_notes` FAIL `noncoercible_variable_value`, `fb-reel-lasso` FAIL `field_exception`, iTunes audio delivered with no native sticker): root causes from the harvested FB web btarchive — (1) `MESSENGER`/`MUSIC_NOTES` are not values of the `AudioLibraryProduct` enum, so those MW attempts could never coerce, and `FB_NOTES` is the music-notes catalog, not the Messenger sticker catalog; the MW route now leads with the enum's Messenger sticker products `MSGR_DIRECT_MUSIC_STICKER` (the product Messenger's own XMA playback resolves `song_ids` under) → `FB_MUSIC_STICKER_MSGR_SEND_MIXTAPE_CONNECTION_HUB` → `FB_NOTES` → `MSGR_NOTES` → `FB_LASSO_BLUE`, `first:20` per the harvested data source. (2) The FB web Stories music selector joins as a route (`StoriesCreateMusicSelectorMainPageQuery`, doc `23943555345255534`, harvested search variables `{params:{first:20,search_text}, product:"FB_CAMERA"}`; env `ZK_MUSIC_STORIES_DOC_ID`). (3) Reel lasso params now ride the harvested professional-dashboard literal (`caller_id:"www_professional_dashboard"`, `PRE_CAPTURE`, no `creation_tools_actor_id` — the creator-actor mix field_exception'd); `caller_id` rides only the FB-endpoint reel params (the plain doc's web call omits it); the reel library tries both endpoints (justknob-gated on web) at the harvested `first:10`. (4) Parsers tolerate connection/results nestings, the library `track` alias, and Stories-shaped AudioAsset ids (`id` + `title`/`display_artist` `{text}` — object titles no longer stringify to `[object Object]`); zero-track logs now carry a picker shape (`<container>:items=N first=<typename>[keys] subs=N`, structure only) plus a `fb-picker-search start actor=yes|no` line, so an empty catalog and a parser drop read differently. Route order otherwise unchanged: env doc capture first, then picker, EAAD, IG, iTunes; ❌-only failure UX unchanged.
- IG cookies: the header parser now tolerates imperfect pastes — space-joined, comma-joined, quote-wrapped, and semicolon+line-break pastes keep every cookie (a space-joined paste previously collapsed into one chunk: `count=3` with a corrupted sessionid → IG 403). Values strip whitespace; logs still carry only `auth=full-cookies count=N format=header`, never values. Re-pasting `ZK_IG_COOKIES` on one line is no longer required.
- **Live test (after deploy, needs ZK Zihad's go):** `_music mood off` → judge `fb-picker-search start actor=yes`, then `fb-picker-search route=mw-msgr_direct_music_sticker tracks=N` (or `stories-fb_camera` / `fb-reel`), then `search done source=facebook`, then the native send `verify=visible` with the sticker cover rendering AND playing (server ack alone is not proof). If every route still reads `tracks=0`, the new `shape=<container>:items=N` lines separate an empty BD catalog (`items=0`) from items present (`items=N first=...`).

## v3.0.9 — Avatar save minimal bisection variants

- Avatar save (live 2026-12-21: every Style2 save — all harvested flow shapes — answered 1675012 `noncoercible_variable_value`, while the `toDynamicConfig` entry shape `{entry_key, entry_value:null, serialized_entry_value}` is confirmed, so the rejected member is one of the harvested input's extra fields): the save now leads with minimal bisection variants on doc `9099431110162141`, in order — (1) `minimal.mux`: `{config_entries, flow_type:"MUX", is_public:true, raw_logging_data:{avatar_session_id, referrer_mechanism:"", referrer_surface:"WEB_NEWS_FEED", surface_type:"WEB"}, should_render_with_legacy_assets:false}` with no `avatar_id` / `should_only_assign_avatar` / convergence key / `client_mutation_id`; (2) `minimal.mux_avatar_id` (+`avatar_id`, migration only); (3) `minimal.mux_assign_null` (+`should_only_assign_avatar:null`); (4) `minimal.style_2_nux` (flow `STYLE_2_NUX`); (5) `minimal.mux_ref_empty` (`referrer_surface:""`); (6) `minimal.mux_no_public` (`is_public` omitted). Then the lead harvested flow shape on both Style2 docs, the no-flow harvested shape, and the style1 fallback (the one save that acked `ok=yes` live); remaining flow shapes fill the plan. Total attempts capped at 10 (was 8). Every attempt logs its variant name + `fbCode=` + server error, and the plan logs its full variant ladder up front, so the first accepted variant names the bad member.
- **Live test (after deploy):** `_nativetest avatarcreate laugh` → judge `save plan attempts=10 variants=minimal.mux|...` then the first `shape=minimal.* ok=yes` line + avatar sticker selfie render; if every variant fails, the per-variant `error=` lines show whether the rejection moves (a member-specific error) or stays `noncoercible_variable_value` (points back at `config_entries` itself). Then `_nativetest avatarpack laugh` and `_nativetest avatarpower laugh hello`.

## v3.0.8 — IG cookies: Cookie Editor JSON + Netscape exports accepted

- Music IG auth (live 2026-12-21: FB picker containers answer `tracks=0` for the bot account and IG sessionid-only auth gets `login_required`, so the full IG cookie set is the native-music route — but the phone's Cookie Manager Copy button does not produce a header string, only a `cookies.json` download): `ZK_IG_COOKIES` now accepts three shapes — the plain header string, a Cookie Editor JSON export (array of `{name, value, domain, ...}`, `{cookies: [...]}`, a single cookie object, or a name→value map; mixed-domain files filter to `instagram.com`, expired entries drop, an apex-domain copy wins over a subdomain duplicate), and Netscape `cookies.txt` lines (`#HttpOnly_` prefixes included). Survivors rebuild into one header string and the whole IG set rides (datr, rur, ps_l, …), with csrftoken still mirrored into `X-CSRFToken`. Values are sanitized (no separator/control breakout) and never logged; every IG search logs `ig-search auth=full-cookies count=N format=json|netscape|header` (sessionid-only stays `auth=sessionid-only count=0`). Broken JSON or a foreign-domain-only file configures nothing. `_nativetest` list now counts `ZK_IG_COOKIES` as IG-configured.
- **Live test (after deploy + env):** paste the downloaded `cookies.json` content into Render env `ZK_IG_COOKIES` (never in chat), then `_music mood off` → judge `ig-search auth=full-cookies count=11 format=json` then `ig-search endpoint=... tracks=N`, then the sticker renders AND plays. A `login_required` with `count=11` means the exported session itself is stale — re-export after a fresh instagram.com login.

## v3.0.7 — Avatar Style2 save flows + migration + pack variables

- Avatar save (live 2026-12-21: EditorRoot works — `entries=179 categories=16` — but every Style2 save answered 1675012, the style1 save acked `ok=yes avatar=no`, and the probe found a legacy avatar already on the account): the missing save piece was `flow_type`, the editor's userFlow. Harvested from btarchive rev 1051761901: `AvatarEditorUserFlow` enum (`STYLE_2_NUX`, `MUX`, `STYLE_2_RUX`, `STYLE_2_MAX_SWITCHING`, …) and the save call-site input `{avatar_id (when existing), config_entries, flow_type, is_public:true, raw_logging_data:{avatar_session_id, referrer_mechanism:"", referrer_surface:"WEB_"+entryPoint, surface_type:"WEB"}, should_only_assign_avatar, should_render_with_legacy_assets:false, client_mutation_id:""}`. The capped 8-attempt plan now leads with the four flow variants on doc `9099431110162141` (migration flows `MUX`/`STYLE_2_MAX_SWITCHING` first when an `avatar_id` is known; `avatar_convergence2_max_push_profiles` rides on the MAX_SWITCHING variant), then the no-flow harvested shape, then the style1 fallbacks. Every save failure logs `fbCode=` + the GraphQL error text (before: only `reason=1675012`).
- Avatar migration: an existing (legacy) avatar with no sticker pack no longer short-circuits creation — `createAvatarDefault` runs the Style2 save as a migration with the probed `avatar_id` (`migrated=yes` in the result; an avatar WITH stickers still skips). `detectExistingAvatar` now also returns the `avatarId`.
- Avatar pack (live: flyout `field_exception`, tab 1675030, tray `packs=8 avatarPack=none`): harvested variables — flyout `{fetchAnimatedStickers, height, scale, width}` at tray sizes 128/2 then 60/1 (the 512 request was the field_exception suspect), tab `{feedbackTargetID, fetchAnimatedStickers, scale, stickerHeight, stickerInterface:"MESSAGES", stickerWidth}` (`fetchAnimatedStickers` was missing). Variable variants advance per doc; failures log `fbCode=` + error text; empty flyout/tab/tray/pack results log the response `shape=` keys, and a tray with no avatar pack logs its pack names.
- **Live test (after deploy):** `_nativetest avatarcreate laugh` → judge `probe hasAvatar=yes ... Style2 migration save` then `save style=style2 ... shape=harvested.flow_mux ok=yes` + avatar sticker selfie render; then `_nativetest avatarpack laugh` and `_nativetest avatarpower laugh hello` (selfie render once the Style2 asset exists). If a save still fails, its `fbCode=` + `error=` line names the rejected variable.

## v3.0.6 — Avatar enum fix + music fallback guarantee

- Avatar (live 2026-12-21: fbCode 1675012 split into `noncoercible_variable_value` for wrong enum values and `missing_required_variable_value` for null): EditorRoot entryPoint now uses the harvested `AvatarEditorCometEntryPoint` GraphQL enum — variants `NEWS_FEED` → `SELF_PROFILE` → `CHAT_STICKER_TRAY` (never null), then `NEWS_FEED` with the bot UID as `npcID`. Choices inputs always carry `entry_path` (category entry key, else harvested navigation-key fallbacks `SKIN_TONE`/`HAIR`/`FACE`/`EYES`/`CLOTHING`); config entries ride in the harvested `toDynamicConfig` shape `{entry_key, entry_value:null, serialized_entry_value}` (choices inputs and save shapes). Category input uses its own harvested shape (`should_render_with_legacy_assets:false`, no render_style). Plain queries get harvested variables: blendedPresets `{fetch_default_config_if_null:true}` first, fullPreview `{baseInput, inputs:[{config_entries}], zoom_value:"BODY"}` (skipped until entries exist), color query empty + input variants. Failures keep logging the GraphQL error text.
- Music (live 2026-12-21 14:06: MW params `{params:{first,search_text}, product:"FB_NOTES"}` were right but the route timed out at the 600ms per-route cap, and the command's 2s search timeout killed the iTunes fallback → ❌ with no audio): picker per-route cap 1800ms, picker budget ~4s (FB_NOTES still leads), race budget 6.5s / grace 4.5s; the race never gives up before the iTunes fallback attempt (final 3s fallback window after the deadline); the command search deadline is separate from the send deadline (search 10s, watchdog 25s) and a search timeout retries once so audio delivery always gets its attempt. Picker logs total `pickerMs` + routes tried.
- **Live test (after deploy):** `_music mood off` → judge `fb-picker-search route=mw-fb_notes tracks=N pickerMs=...` then sticker renders + plays; a native miss must still deliver iTunes audio (never ❌ from search timeout). `_nativetest avatarcreate laugh` → judge `defaults categories=N` + `entries=N` then `shape=harvested.save_mutation_input ok=yes` + avatar sticker selfie render.

## v3.0.5 — Live-failure fixes: MW music typeahead route + avatar editor variables

- Music (live 2026-12-21: the CREATOR_STUDIO reel params answered a container with `tracks=0`): the FB picker route set now leads with Messenger's own MW music-note typeahead — `useMWInboxTrayMusicNoteTypeaheadDataSourceQuery` (doc `24439058322365411`, `xfb_music_picker_connection_container`), harvested variables `{params:{first, search_text}, product:"FB_NOTES"}` with product variants `MESSENGER`/`FB_LASSO_BLUE`/`MUSIC_NOTES` on a miss; TAG sections parse their `sub_items`, TRACK items parse directly (`display_id`/`song_id` native ids). Then the reel docs, then the same docs with `product:"FB_LASSO_BLUE"` + `music_picker_mode:"PRE_CAPTURE"` params, then `ReelsComposerMusicLibraryContainerSearchQuery` (doc `28724710223787312`, harvested entrypoint variables, FB endpoint). Every route logs `fb-picker-search route=<name> tracks=N` (+ first error class on failure) inside a ~2.5s picker budget; the search race budget/grace widened (3.4s/2s) so picker routes can land before the iTunes audio fallback. Env overrides: `ZK_MUSIC_MW_DOC_ID`, `ZK_MUSIC_REEL_LIBRARY_DOC_ID`.
- Avatar (live 2026-12-21: editor queries answered fbCode 1675012 variable errors with stale docs + empty variables): docs updated to the harvested current set — EditorRoot `24758791783821166` with variables `{entryPoint, npcID:null, postID:null}` (entryPoint variants `AVATAR_EDITOR` → null → `MESSENGER` → `PROFILE` advance on 1675012), Style2 choices `33917002814612662` (`{count:24, cursor:null, input, is_color_category:false, is_style_2_illustration_category:false, request_preview_image:true}`), CategoryChoices `26761160003495598` (`{after:null, first:24, input}`). Choices run per category harvested from the root response (grouping/entry_key), input `{avatar_config_entries, avatar_session_id, entry_path, render_style:"MANNEQUIN", surface_type:"WEB"}` (fallbacks: plain input, then `grouping:"HAIR"`). Failures log the GraphQL error message text (first 200 chars) + fbCode.
- **Live test (after deploy):** `_music mood off` → judge `fb-picker-search route=mw-fb_notes tracks=N` then sticker renders + plays. `_nativetest avatarcreate laugh` → judge `defaults categories=N` + `entries=N` then `shape=harvested.save_mutation_input ok=yes` + avatar sticker selfie render.

## v3.0.4 — Harvested Meta codes: reel music search + avatar save shape

- Music (FB web btarchive rev 1051761901, verified snippets): the reel composer's audio picker is wired as the FIRST built-in native route — `ReelComposerAudioSearchResultsContainerFBQuery` (doc `28390145833987158`, `fb_music_picker_container`) then `ReelComposerAudioSearchResultsContainerQuery` (doc `29428851906717346`, `music_picker_container`), variables `{params:{first:20, creation_tools_actor_id:<bot UID>, product:"CREATOR_STUDIO", search_text, browse_session_id, caller_id:"www_cpx_reel_composer"}}`. Items parse `display_id` (= audio_asset_id, XMA candidate #1), `song_id` (candidate #2, flip via `ZK_FB_XMA_ID_FIELD=display|song`), `display_title/subtitle {text}`, `display_image {uri}`, `progressive_download[{url}]`, `duration_in_ms`, `tags[{name}]`; tracks keep `source=facebook`, `verified=false` until a live XMA send renders AND plays. Order: env `ZK_MUSIC_SEARCH_DOC_ID` capture outranks reel; reel runs before EAAD/IG; discovered docs + text probe follow. Doc overrides: `ZK_MUSIC_REEL_FB_DOC_ID` / `ZK_MUSIC_REEL_DOC_ID`. Log evidence: `[ZK Music] fb-reel-search tracks=N doc=ReelComposerAudioSearchResultsContainerFBQuery idfield=display`.
- Avatar: Style2 save variables fixed to the harvested shape (doc `9099431110162141`): `{input:{is_new_avatar_catalog:true, is_style_2_assets:true, offer_ids:[], save_mutation_input:{config_entries, flow_type?, is_public:true, raw_logging_data:{avatar_session_id, referrer_mechanism:"", referrer_surface:"WEB", surface_type:"WEB"}, should_render_with_legacy_assets:false, client_mutation_id:""}}}`. `flow_type` rides only when harvested (editor response / opts / `ZK_AVATAR_FLOW_TYPE`); older shapes stay as fallbacks in the capped 8-attempt plan. Log evidence: `[FCA ZK AvatarCreate] save style=style2 doc=9099431110162141 shape=harvested.save_mutation_input ok=yes avatar=yes`.
- **Live test (after deploy):** `_music mood off` → judge `fb-reel-search tracks=N` then sticker renders + plays; if the sticker arrives but does not play, flip `ZK_FB_XMA_ID_FIELD=song` (env restart) and retest. `_nativetest avatarcreate laugh` → judge `shape=harvested.save_mutation_input ok=yes` + avatar sticker selfie render.

## v3.0.2 — EAAD token music route (Meta music like the apps)

- ZK Zihad: "EAAD token paile music native hobe" — FCA ZK now tries a Facebook first-party user token (`ZK_FB_ACCESS_TOKEN`, EAAD/EAA family) FIRST for native music ids. Plan 1 is Meta's documented Graph audio edge: `GET /{version}/ig_audio?audio_type=music&search_query=…&user_id=…` returns licensed tracks carrying `audio_id` (the audio asset FBID the Messenger XMA send tries as `audio_asset_id`), `display_artist`, cover and `duration_in_ms`. The IG user id resolves from `ZK_IG_USER_ID` or `/me/accounts` (`instagram_business_account`), cached 24h.
- Plan 2 with the same token: mobile GraphQL (`POST /graphql`) with a configured/discovered music doc_id — a first-party token may pass where the cookie session got "Incorrect Query".
- Token safety: env only, sent as an `Authorization` header (never in a URL), never logged (error text is token-scrubbed); OAuth 190 (expired) parks the route 30 min, rate codes 10 min, results cache 6h; every failure falls through to the FB doc / IG / iTunes routes. EAAD ids stay candidates until a live XMA send renders AND plays. Log evidence: `[ZK Music] eaad-search endpoint=ig_audio tracks=N token=eaad`.
- `/audio/recommendations` was checked and rejected: it is not a search and returns no ids. Guide: `docs/EAAD-MUSIC.md` (safe token steps, Render env names).
- **Live test (after deploy + env):** `_music mood off` → judge `eaad-search endpoint=ig_audio tracks=N` then sticker renders + plays; `_nativetest music mood off` for the XMA proof line.

## v3.0.1 — reply detection fix (bump + number replies)

- Live failure 2026-12-21 11:23 +06: reply + `_bump` answered the usage text — the reply relation never reached the command. FCA ZK reply normalization now reads every known Mercury/LS spelling (ClientPayload `deltaMessageReply` incl. case variants and wrap-level fields, NewMessage-carried `replySourceId`/`repliedToMessageId`/`replied_to_message`/`quotedMessage`, string-form targets, `{id|messageId|mid}` id objects) and sets a flat `event.replyToMessageId` beside `event.messageReply`.
- One reply message arriving as two deltas in a frame (plain NewMessage + deltaMessageReply) now merges into ONE `message_reply` event instead of running the command twice, once reply-less.
- `_bump` and the handler's number-reply routing (sing/tiktok/ytb `-c` lists) read the same normalized target (`messageReply.messageID` → `replyToMessageId` fallback). Mercury `data.prng` mentions now parse on messages and quoted messages. Log evidence: `[FCA ZK] reply target=<id> …` per reply event.
- **Live test (after deploy):** reply to any message → `_bump` → judge `[FCA ZK] reply target=mid.$…` + `[ZK Bump] … verify=ok forwarded=yes` and the "Forwarded" label; `!sing -c 3 saiyara` → reply `1` → song arrives.
- Music Messenger-native route (no Instagram): research found no LS music-search task (mautrix-meta TaskLabels: only SearchUser 30/31) and no public FB music-search doc_id anywhere (www is persisted-query only). FCA ZK now auto-rediscovers the FB music-search doc_id from FB web JS with the bot session (Relay ops embed name+doc_id; once/day, 24h cache, 6h park on failure; `ZK_MUSIC_DOC_DISCOVER=0` disables, `ZK_MUSIC_DISCOVER_URLS` overrides surfaces), tries env candidates first (`ZK_MUSIC_SEARCH_DOC_ID` comma list + parallel friendly names), and sends both Comet variable shapes (flat bag incl. q/keyword/surface, and `$params` JSON). FB track fields now include `audio_cluster_id`/`music_canonical_id`. Log evidence: `[ZK Music] fb-doc-discover found name=…` then `fb-search strategy=doc tracks=N`. If discovery finds no music doc on FB web, manual capture: reel composer DevTools > Network > graphql > copy doc_id + friendly name into env.

## v3.0.0 — anti-checkpoint hardening round

- Warm session mirrored to a private GitHub repo (ZK_SESSION_GITHUB_TOKEN; AES-256-GCM when ZK_SESSION_KEY set) and restored on boot before any login — deploys continue the living session instead of cold-logging-in; login history (and the login budget) now survives deploys.
- Login budget tightened: 1 full login per rolling 6h (was 2h); checkpoint quiet 24h unchanged; credential fallback never attempts on a checkpoint-classified refusal.
- Send pacing: >=2000ms/thread, <=8 sends/minute, burst 3; typing throttle 8s/thread.
- MQTT reconnect ladder 10s->120s; storm spacing >=2 stops/120s -> >=120s (both reconnect controllers).
- Music: FB GraphQL search is persisted-query only — text strategies (always "Incorrect Query") are now opt-in discovery (ZK_MUSIC_FB_TEXT_QUERY=1); configured doc_id route kept with Comet picker variable spellings; "Incorrect Query" stops FB probing. IG: ZK_IG_COOKIES full cookie string (ds_user_id+csrftoken+sessionid, X-CSRFToken header), mobile UA chain (Android -> iOS retry on auth refusal), challenge-type logging, 30min auth park.
- Native bump restored: FCA ZK `api.forwardMessage` rides the LS label-46 forward wire (send_type 5 FORWARD + `forwarded_msg_id` + `strip_forwarded_msg_caption`, mautrix-meta SendMessageTask shape) with ack + fetch-back verify and `[FCA ZK Native] kind=forward … forwarded=yes|no|unknown` evidence; history formatting now exposes `isForwarded`/`forwardScore`. `_bump` (aliases b/forward/fwd, author ZK Zihad): reply + `_bump` forwards natively to the same thread; `_bump <threadID>` cross-thread is bot-admin only; failure = ❌ reaction only. Live proof pending: forwarded copy shows Messenger's "Forwarded" label.

## v2.9.99 — US native routes: IG catalog hardening + avatar facts (2026-12-21, built; deploy pending ZK Zihad's go)

- US-route research: no public Polaris/web GraphQL music-search doc_id exists — IG music search is the mobile private REST surface (`i.instagram.com/api/v1/music/...`), which FCA ZK already speaks. Added `music/keyword_search` to the IG chain, 6h IG result cache, 10-minute park on HTTP 429.
- IG tracks now carry all three ids (`audio_asset_id`, `audio_cluster_id`, `music_canonical_id`) plus `highlight_start_times_in_ms` as the 30s clip start; `ZK_IG_XMA_ID_FIELD=asset|cluster` selects the XMA candidate id (asset default) so the one-capture proof can flip it without code. IG tracks stay `verified=false` until a live XMA send renders and plays; native music log lines now name `source/idfield/asset/cluster/canonical/candidate`.
- Avatar facts (US research): creation is an editor flow (FB app Menu > Avatars), not an LS task — the send wire is region-blind, catalog eligibility follows the account. `_nativetest` guidance now says to create the avatar on the bot account first; region is not the blocker (BD avatar creation is documented). SelfieSticker create-from-scratch remains capture-only.
- Catalog scope follows the IG account's market (per-territory licensing; US egress IP does not confer a US catalog); playback is rights-checked per viewer territory.
- "Shudu native gula thakbe" (only native features stay): public `_effect` restored (love/gift/celebration/fire on the proven native wire; failure = ❌ reaction only); `scripts/cmds/avatar.js` (DiceBear, non-native) removed; avatar power-ups 1000–1003 marked live-render-failed (2026-12-21 09:49 +06: acked, plain-text render) — capture→re-share is the only avatar route; compositing send path now off by default on every surface (`allowCompositing` internal opt-in only). Music: native sticker via the IG/US route; the 30s audio preview stays as fallback until native delivery is proven, then native-only.

## v2.9.98 — VN native research + live-proof marks (2026-12-21, built; deploy pending ZK Zihad's go)

- Native text effects gift + fire LIVE-PROVEN 2026-12-21 09:32 +06 (ZK Zihad's screenshot); catalog entries now carry the live-proof note.
- Vietnam-region research: VN Messenger's avatar effects + music sticker creator map to the same wire set (text 1–4, avatar power-ups 1000–1003); no avatar id beyond 1003 and no public music-search doc_id exists. `_nativetest avatarpower random` added (client-side pick). SelfieSticker captures now record AvatarViewSize/AvatarCount/TargetId/MustacheText (LSInsertStickerAttachment fields 25/26/27/30). Music catalog categories from the VN creator UI recorded.

## v2.9.97 — US native IDs + ZK shell command (2026-12-21, built; deploy pending ZK Zihad's go)

- FCA ZK: US-region native IDs wired in (avatar power-ups 1000–1003 unverified, candidate text effects proof-only via `_nativetest`); public paths stay strict until live native proof.
- New `_shell` command (author ZK Zihad, bot-admin only): run a server command from chat with 30s timeout kill, 3500-char output cap, secret redaction, and refusal for cookie/session/.env-printing commands. Aliases: `sh`, `exec`, `run`.

## v2.9.96 — True-native effects + upload diagnostics (2026-12-21)

- FCA ZK true-native round: LS text effects, SelfieSticker capture/re-share avatar path, native music XMA gating, admin `_nativetest` bundle; upload deep-parse diagnostics from v2.9.95 included. Recovery deploy on the new bot account.

## v2.9.95 — Upload deep-parse + diagnostics (2026-12-20, built; deploys with next account)

- FCA ZK upload: deep payload error/id parse (`payloadError=<code>:<msg>` in logs), legacy query-string defaults + field order alignment, checkpoint/auth upload errors classified as hard stops.

## v2.9.94 — FCA ZK upload wire fix (2026-12-20)

- Upload posts to `upload.facebook.com/ajax/mercury/upload.php` with file field `upload_1024` + `voice_clip`, FB error detail (`fb_error_<code>:<msg>`), audio mime/extension sniffing.

## v2.9.93 — Attachment detection for all send shapes (2026-12-20)

- Every attachment shape (stream/array/url/buffer/path + `attachments` key) detected before send; thrown sends check history, retry alternate route, verify; music awaits verified delivery before ✅.

## v2.9.92 — Attachment delivery fix + shell/test scripts (2026-12-20)

- Upload-once shared across routes, Mercury-first attachment route, fetch-back delivery verification (✅ only when verified); run.sh/Procfile/install-vps.sh + scripts/ check/test utilities shipped.

## v2.9.91 — Shell/npm run + test files (2026-12-20)

- run.sh, Procfile, install-vps.sh, Replit/Railway configs, scripts/check-fca.sh (`npm list | grep fca`), test-commands/test-apis/test-login/test-all.

## v2.9.90 — Anti-checkpoint hardening (2026-12-20)

- Login budget 1 full login per rolling 2h (fresh cookie / valid warm probe bypass), checkpoint quiet mode 24h, reconnect ladder 5–60s with storm spacing, send pacing ≥1200ms/thread and ≤12/min, info cache 30min, boot jitter 5–20s, failure-driven dtsg refresh.

## v2.9.89 — Angry-react delivery fix; fca-zk ^2.5.0 workspace listing (2026-12-20)

- Reaction self-filter keys on the reactor, so admin 😡 on a bot message reaches the unsend handler; package.json lists `"fca-zk": "^2.5.0"` via npm workspaces.

## v2.9.88 — FCA ZK event coverage (2026-12-20)

- Reaction userID/senderID contract fixed (reactor vs author), member-add welcome routing for `ParticipantsAddedToGroupThread`, admin-text log fields from `delta.type`/`untypedData`, `api.editMessage` (LS label 742) and `api.getMessage` implemented, fca-zk named local package.

## v2.9.87 — fca-nx removed; FCA ZK is the only engine (2026-12-20)

- fca-nx dependency and adapter removed; engine renamed ZK FCA → **FCA ZK** (`fb-chat-api/fca-zk/`, author ZK Zihad).

## v2.9.86 — FCA ZK thread routing fix (2026-12-20)

- Real Mercury thread spellings (`threadKey.threadFbId` / `otherUserFbId`) fix empty threadID; ClientPayload normalization for replies/reactions/unsends/edits.

## v2.9.85 — FCA ZK MQTT CONNECT fix; FCA ZK live (2026-12-20)

- CONNECT fixed to MQIsdp level 3 with no password flag and numeric aid — connack ok, FCA ZK live-proven for session/MQTT/receive; FastVideo round-2 gets a fresh budget.

## v2.9.84 — Autolink http-links only (2026-12-20)

- Autolink triggers only on http links (body text or share attachments with real site hostnames); direct picture/video attachments never trigger.

## v2.9.83 — Cricket command added (2026-12-20)

- ZK Zihad's cricket file added (aliases cric/score), code verbatim, simple design.

## v2.9.82 — Video timeout-retry; autolink share trigger (2026-12-20)

- FastVideo timeout-retry attempts + fresh round 2; autolink reads share-attachment links and races site/API downloads in parallel.

## v2.9.81 — Autolink byte-identical (2026-12-20)

- ZK Zihad's autolink file restored exactly as given (original caption, SHOW_ERRORS=true).

## v2.9.80 — Autolink added (2026-12-20)

- ZK Zihad's autolink command added with simple-design touches (superseded by v2.9.81 verbatim restore).

## v2.9.79 — Video piped-first proxy-only (2026-12-20)

- Piped-first resolve, proxy-only attempts (direct googlevideo 403s from Ohio), all-403 round-2 re-resolve, video cache by videoId:height.

## v2.9.78 — Failures react ❌ only; song cache (2026-12-20)

- Media failures react ❌ with no error text; single shared outcome across routes; song cache by videoId; sing ladder to result #2.

## v2.9.77 — Parallel chunked downloads (2026-12-20)

- Range-probe parallel chunk downloads with byte verification; TikTok SD-first + top-3 prefetch; search blackhole auto-retry; warm keep-alive.

## v2.9.76 — TikTok real search + next page (2026-12-20)

- Apex tikwm host first, real challenge search with cursor paging, react/next edits the same message to the next page, Bing tiktok-only pool.

## v2.9.75 — Search/resolve hard settle (2026-12-20)

- 26s search deadline enforced end-to-end, resolver hard-cap race, yt-dlp process-group kill, TikTok titles-first list.

## v2.9.74 — Media dedupe gate (2026-12-20)

- Per-user one heavy job + duplicate suppression (⏳ only); sing 64kbps/≤4MB picks; TikTok Bing real titles + preview collage; send verify.

## v2.9.73 — Search deadline integrity (2026-12-20)

- System DNS lookup 2s cap, blackhole round-3 ride-out, TikTok Bing videos fallback, sing full retry on all-timeout resolve.

## v2.9.72 — Probe cap + install guard (2026-12-20)

- Video probe 4s wall cap + size discipline, sing search 12s cap, GoatStore install guard (built-ins cannot be shadowed), GoatStore react edits same message to next page.

## v2.9.71 — Resolver hard deadlines; GoatStore stale cache (2026-12-20)

- Shared resolver deadlines, parallel candidate opens, video attempt bands, GoatStore client serves 30-min stale catalog instead of the 37 seed, TikTok challenge search + title-only lists.

## v2.9.70 — Media API rework (2026-12-20)

- Search order cmf → Innertube VISIONOS → chocolatemoo with retry, cmf-only Piped streams, Cobalt cjs.nz added, DoH-rescue DNS, fresh-socket retry.

## v2.9.69 — DNS race + hard settle (2026-12-20)

- DoH/system DNS race, hard round settle, yt-dlp kill clock from call time, Cobalt tunnel byte-verify.

## v2.9.68 — Sing/video round 5: DoH DNS, network retry, connect timeout (2026-12-19)

- **Why:** live logs 19:37–19:39 +06 after v2.9.67: many hosts **ENOTFOUND** — Render Singapore's system DNS resolution itself is failing — with cmf/darkness intermittent timeouts and darkness answering its API while the direct download timed out. ZK Zihad's screenshots: sing "Search failed… network timeout", video "download failed" — "Duita file hocche nah" (neither file works).
- **DoH-based DNS (`scripts/cmds/assets/zkWeb.js`):** media lookups now resolve A records over Cloudflare DNS-over-HTTPS first — `https://1.1.1.1/dns-query` primary (IP literal, needs no DNS), `https://cloudflare-dns.com/dns-query` second, `Accept: application/dns-json` — hard-capped at **1.5s** total across endpoints (a rejecting race, so even a signal-ignoring fetch settles), with a **5-minute cache** and in-flight dedupe. Any DoH failure or empty answer falls back to the system IPv4 lookup. The DoH lookup is wired into the shared axios keep-alive agents and the undici dispatcher's `connect.lookup`; `ZK_DOH=0` disables it. IP literals and IPv6-family requests go straight to the system lookup.
- **Connect timeout:** the undici dispatcher now carries `connectTimeout: 3000` — a dead host fails its TCP connect in 3s instead of hanging until a long socket timeout. Keep-alive pooling unchanged.
- **Whole-download retry (`scripts/cmds/assets/zkMedia.js`):** when a sing/video download fails with **all** failures network-class (DNS/connect/socket/timeout/stall/5xx/429 — format, bot-block, API-key, empty and too-large failures never retry), the whole resolve+download retries **once** after 3s inside a raised total (sing **45s**, video **60s**), logged as `retry=1`. A download that succeeded but failed to send never retries (the message may already have landed). Failure timing logs now carry `retry=0|1`.
- **ENOTFOUND cooldown:** instances that fail with ENOTFOUND park for **10 minutes** (was 5 for every failure); the health table records the last error code, so retries spend their budget on hosts that answered recently. Fast-video cobalt now feeds the health table too (it previously recorded nothing).
- **Tests:** new `tests/zk-speed-v2968.test.js` (raised-total/retry/DoH/cooldown constants; DoH JSON parse; 1.1.1.1-primary + Accept header + cache; DoH-failure system fallback; hanging DoH settles at the 1.5s cap; connect-timeout + lookup wiring; ENOTFOUND 10-min vs generic 5-min cooldown + ordering exclusion; network-class classification; video + sing retry-once wins with `retry=1` logged and the raised budget reaching the retry attempt; mixed failures never retry; second network failure stops; send failure after a good download never retries). The v2.9.62 sing-deadline test now sets `disableMediaRetry` so it still judges the first-attempt budget alone. Full suite green; `node --check` clean.
- **Live test (after deploy):** `!sing saiyara` → judge `[ZK Sing] timing … totalMs=` (≤30000, or ≤45000 with a `retry=1` line); `!ytb -v mehabooba` → number → judge `[ZK FastVideo] winner … totalMs=` (≤45000, or ≤60000 on retry). ENOTFOUND reasons should largely disappear now that DNS rides DoH.

## v2.9.67 — Sing/video round 4: IPv4 media paths, evidence order, background refresh (2026-12-19)

- **Why:** ZK Zihad's live tests at 19:06 +06 after v2.9.65/66: sing and YouTube video still "download failed" — "Dur 😒😑 bar bar download failed Valo API link khuje boshao r error check Koro bar bar eisob Valo nah" (find good API links and check the errors properly). This round started from measured API evidence instead of another guess: VM `curl -4` against video `Vaox-s0SR1Y` (2026-12-19, `~/workspace/zk-bot-v2967-api-evidence-2026-12-19.md`). **Piped cmf proxy is the clear winner** — 128k audio full 3.27MB in 2.42s, 360p video 1MB/2.04s (HTTP 206). Invidious darkness direct googlevideo works (1MB/3.69s) but its `local=true` proxy redirect is **broken** (host stripped → code 000; itag 22 → HTTP 400). Cobalt `api.cobalt.liubquanti.click` tunnel returns `Content-Length: 0` (empty). DavidCyril broken (cert mismatch). Live logs had also shown round-2 `resolveMs=34099`–`47504` against the 12000 budget and mass "network problem" fetch failures from Singapore.
- **IPv4 everywhere in media paths (`scripts/cmds/assets/zkWeb.js`, `zkMedia.js`):** fetch now runs through a shared undici dispatcher with `connect: { family: 4 }` (new `undici` dependency, pinned `^7.30.5`); axios branches get shared keep-alive `https.Agent`/`http.Agent` with `family: 4` + a family-4 DNS lookup (falls back to the default lookup for IPv6-only hosts); yt-dlp gets `--force-ipv4` (download + dump). This removes Happy-Eyeballs/AAAA stalls that match the live mass "network problem" failures from the Singapore egress. Injected test fetch seams keep their own transport untouched.
- **Error codes in logs:** `shortReason` now appends the real network error code (`network problem (ENOTFOUND)`, `network timeout (UND_ERR_CONNECT_TIMEOUT)`) by walking the `cause` chain; internal `ZK_*` codes stay hidden so reasons stay plain.
- **Evidence order:** resolver priority is now piped → invidious → innertube → ytdl/api → ytdlp → **cobalt last** (was second; its tunnel is empty). Candidate ordering is evidence-rank → per-source kind rank (**piped proxy first; invidious direct first**) → 360p before 480p → size. Sing opens pick the best evidence-ranked settled resolver first (with a drain of everything that settled during the previous open), instead of pure settle order.
- **Darkness local proxy disabled:** `invidious.darkness.services` no longer contributes `local=true` proxy candidates (sing + video; its companion redirect strips the host). Its direct candidates carry the resolve, and the never-zero-candidates fallback becomes a direct `latest_version` URL there. Other instances keep proxy candidates with direct fallbacks.
- **Cobalt empty-tunnel fast reject:** a declared `Content-Length: 0` is refused at headers (`ZK_EMPTY`) in `fetchStream`/`fetchBuffer`/`downloadToTemp`/`downloadToFile` — an empty tunnel now fails in milliseconds instead of hanging, and a sing open rejected as empty/invalid is never reopened.
- **Background instance refresh:** round 2 starts immediately on the cached instance lists; the refresh runs in the background under a hard 2s rejecting race (per-source caps too), so a hanging list fetch can no longer stretch a round (live `refreshMs=21204`). Refreshed lists serve the next request.
- **Search hard cap:** every search source runs under a 2.5s rejecting race (`SEARCH_SOURCE_CAP_MS`) — a hanging source settles at the cap instead of sitting outside its clock.
- **Download:** 256KB Range chunks for the first 2MB (fast first byte + cheap stall detection), 1MB chunks after; a stalled chunk retries once on a **fresh connection** (single-connection dispatcher); a stalled proxied download/open likewise gets one fresh-connection retry inside the same attempt/open slot. Thumbnail fetch joins the IPv4 path.
- **Tests:** new `tests/zk-speed-v2967.test.js` (21 tests: IPv4 lookup/dispatcher/agents/yt-dlp wiring, error-code reasons, evidence order + open-pick, darkness proxy disabled + direct fallback, cobalt empty fast reject + no reopen, proxy-stall fresh retry, refresh cap + non-blocking round 2, search cap, 256KB-first-2MB chunking, fresh-connection chunk retry). Order expectations updated in `zk-speed-v2948`, `zk-speed-v299`; invidious-proxy shape tests moved to a proxy-enabled instance in `zk-speed-v2965`. Full suite green; `node --check` clean.
- **Live test (after deploy):** `!sing saiyara` → judge `[ZK Sing] resolve budget round=2 … resolveMs=` ≤12000, winner `kind=proxy` (piped), `timing … totalMs=` ≤30000; `!ytb -v mehabooba` → number → judge `[ZK FastVideo] winner … urlKind= totalMs=` ≤45000; failure reasons should now carry codes like `(ENOTFOUND)`.

## v2.9.66 — Help list: ZK BOT header on top (2026-12-19)

- **Why:** ZK Zihad's screenshot at 19:02 +06 showed the new category-box help list with "Help file er upore ZK BOT koi?" — where is ZK BOT on top of the help file?
- **List (`scripts/cmds/help.js`, config 2.9):** the list now opens with a header box — `╭─「 ZK BOT 」`, `│ Prefix: <thread prefix> • Commands: <total>`, `╰─◇` — followed by the category boxes as before. The old end `Total commands: <n>` line is removed so the count is not duplicated; the header carries it. On a list that splits into several messages the header rides at the top of the first message only. `_help <command>` details are unchanged.
- **Tests:** new `tests/zk-help-v2966.test.js` (exact header box, header first with the thread prefix + no end total, header only in the first split message, details unchanged). List expectations updated in `zk-help-v2964`, `zk-help-v2924`, `zk-help-v2929`, `zk-help-v2931`, `zk-help-v2940`, `zk-help-v2955`, `zk-help-v2956`, `zk-help-v2957`, `zk-box`, `zk-commands-v270`. Full suite green; `node --check` clean.
- **Live test:** `!help` → ZK BOT header with prefix + total on top, then the category boxes; `!help sing` → same emoji details as before.

## v2.9.65 — Sing/video round 3: round-level open budget, proxy 400→direct, instance retry-once (2026-12-19)

- **Why:** live logs 2026-12-19 18:38–18:40 +06, after v2.9.62: sing round 2 invidious settled with 9 candidates but its opens consumed the round (`resolveMs=34099` vs the 12000 budget, legacy left with `budgetMs=0`) → fail at ~1 minute. Video: invidious darkness candidates resolved, proxy 360 "network problem", proxy 720 "Download failed (HTTP 400)"; piped cmf search answered (2353ms) but piped resolve timed out; mass "network problem" fetch failures to most instances from Singapore.
- **Round hard-settle (`scripts/cmds/assets/zkMedia.js`):** candidate opens are now a **round-level budget — max 3 opens per round total** (`SING_MAX_OPENS_PER_ROUND`, was 3 per resolver), round-robin across settled resolvers (best candidate of each first), every open capped at `min(4s, remaining round budget)`, with an event-loop yield between opens so CPU-heavy resolver work cannot starve the clocks. The whole round (resolve + opens) additionally settles inside one outer **rejecting** race (`withHardCap`, ref'd timer) at budget + 250ms; video resolve rounds get the same hard cap. Instance-list refresh between rounds capped at 2s, so the sing total (search ~1s + round 1 6s + refresh 2s + round 2 12s) always leaves legacy ≥8s of the 30s.
- **Invidious proxy correctness:** verified against the Invidious Companion `latest_version` handler — `GET /latest_version?id=&itag=&local=true` redirects to the instance-proxied stream, and the companion answers **HTTP 400 when the requested itag is absent** from YouTube's response (the unconditional itag-22 candidate was the live 720p 400; most videos have no 720p muxed format). Proxy candidates are now built **only for itags present in the API response** (muxed 18/22 singles when present, plus a proxied adaptive pair), each carrying its direct URL. A proxy attempt/open rejected with HTTP 400 **retries the same candidate's direct URL once** inside the same attempt/open slot, logging `[ZK FastVideo] proxy HTTP 400 … retrying direct` / `[ZK Sing] resolve proxy HTTP 400 …`. `shortReason` now names 400.
- **Piped:** proxy shape verified live against `pipedapi.cmf.sh/streams` — stream URLs return on `pipedproxy.cmf.sh` with the googlevideo host in a `host=` param. Instances returning raw googlevideo URLs now get that rewrite (`pipedProxyUrl`: `pipedapi.*` → `pipedproxy.*` + `host=` param) with the direct URL kept as fallback, for sing and video (muxed + pairs). Piped round-2 per-instance resolve cap **4s** (sing + video).
- **Instance retry-once:** mass SG "network problem" fetch failures no longer park the top instances on one hiccup — the **top-2 ranked instances** retry once after 400ms on a fetch-failure error (`isNetworkProblemError`); HTTP errors never retry, and only the final outcome feeds instance health.
- **Tests:** new `tests/zk-speed-v2965.test.js` (round settles at budget with 9 hanging candidates + ≤3 opens/round; open caps draw down with remaining budget; sing proxy 400→direct wins; `pipedProxyUrl` cmf shape; invidious proxy candidates only for present itags + proxied pair with direct fallbacks; video proxy 400→direct retry with status log; instance retry-once wins / HTTP errors don't retry; sing invidious proxy directUrls; `shortReason` 400). Full suite green; `node --check` clean.
- **Live test (after deploy):** `!sing saiyara` → judge `[ZK Sing] resolve budget round=2 … resolveMs=` (≤12000) + `opensUsed=`; `!ytb -v mehabooba` → number → judge `[ZK FastVideo] winner … urlKind=` and any `proxy HTTP 400 … retrying direct` line.

## v2.9.64 — Help list: category boxes (2026-12-19)

- **Why:** ZK Zihad's screenshot at 18:44 +06 showed a help list arranged as one box per category — `╭─『 BOX CHAT 』`, the command names flowing joined with " • ", `╰─◇` — with "Dekho ei rokom help file shadiye rakhe ei rokom bolci shudu simple design koro" (arrange the help file like this, simple design).
- **List (`scripts/cmds/help.js`, config 2.8):** the two-column list is replaced by category boxes — header `╭─『 <CATEGORY> 』` (uppercase), the category's command names sorted and joined with " • ", wrapping onto the next `│ ` line only past the 34-char mobile cap, footer `╰─◇`. Boxes are separated by one blank line and the list ends with `Total commands: <n>`. A list too long for one message splits into a few messages at box boundaries (~3500 chars each, a box is never split). The full list still shows for everyone — admins and members alike (v2.9.40); execution role checks are unchanged.
- **Details unchanged:** `_help <command>` keeps the short emoji box incl. Author and Version (v2.9.57).
- **Tests:** new `tests/zk-help-v2964.test.js` (exact box format + • join + wrap, exact full-list render, full list for every role, multi-message split at box boundaries, `buildHelpMessages` packing + empty list, details unchanged, real command set boxed). List-format expectations updated in `zk-help-v2924`, `zk-help-v2929`, `zk-help-v2931`, `zk-help-v2940`, `zk-help-v2955`, `zk-help-v2956`, `zk-help-v2957`, `zk-box`, `zk-commands-v270`, `zk-audit-v289`. Full suite green; `node --check` clean.
- **Live test:** `!help` → category boxes with the total at the end; `!help sing` → same emoji details as before.

## v2.9.62 — Sing/video: SG-egress fix — proxied URLs first, 4s open cap, 30s/45s totals (2026-12-19)

- **Why:** live logs 2026-12-19 18:15–18:19 +06, after the v2.9.61 evening deploy: sing round 1 all network timeout; round 2 cobalt resolved one candidate in 2.8s but its stream-open hung ~45s (`resolveMs=47504` against the 12s budget), legacy 20s all timeout → fail at ~2 minutes. Video round 2 found candidates (invidious darkness 5, piped cmf 3, api 1) but probes/attempts network-timed-out downloading direct googlevideo from Singapore → fail at ~3 minutes.
- **Root causes:** (1) a candidate stream-open could still outlive its clocks (the open's awaits are only as bounded as the underlying fetch/iterator and the host's starved timers), and only ONE candidate per resolver was ever opened — a dead cobalt tunnel ended the round; (2) candidates were ordered by resolver priority and 480p-first, so direct googlevideo URLs (unreachable/slow from SG) were attempted before proxied ones; (3) no user-facing total deadline — fast + legacy stacked to 2–3 minutes.
- **Stream-open hard cap (`scripts/cmds/assets/zkMedia.js`):** each candidate open (headers + first byte) is wrapped in `withHardCap` — a rejecting race at **4s** (`SING_OPEN_CAP_MS`) that settles even when the open ignores aborts. Up to **3 candidates per resolver** are opened in ranked order; a rejected open moves to the next candidate immediately. Cobalt tunnels get one open retry. The round deadline still settles the round mid-open.
- **Proxied URLs first:** candidates carry `urlKind` (`proxy` | `direct` via `urlKindOf` — Piped proxy, Invidious `latest_version?…&local=true`, Cobalt tunnels). Sing ranking and video attempt order (`orderFastCandidates`) put proxied first, direct last; winner/attempt/reject logs carry `kind=`/`urlKind=`. Invidious now also offers `local=true` proxy candidates (sing itag 140 + per-format; video itag 18/22). Video tries **360p before 480p** (smaller file against SG egress).
- **Cobalt round 2:** up to **3 instances** contribute tunnel candidates (sing: 3 audio tunnels; video: 360p then 480p tunnels) instead of one.
- **Download:** parallel Range chunks (8 workers, existing), per-chunk timeout **6s** with **one retry** (was 5s × 3 attempts); 3s stall switching unchanged.
- **User-facing totals:** sing fails fast at **30s total** (search included; legacy inherits only the remainder), video at **45s total** (fast budget and legacy both capped by the same deadline). `totalMs` is now logged on failure too (`winner=none via=failed`), so the next live run is judgeable from logs alone. Search (scrape winner ~1.5s, 30-min cache) unchanged.
- **Tests:** new `tests/zk-speed-v2962.test.js` (hard-cap settles a hanging promise; hanging first candidate open → second candidate wins inside the round; proxy-before-direct sing ranking; video order proxy → 360p → 480p; cobalt round-2 collects 3 tunnels; chunk timeout/retry constants; sing total deadline fails fast). Full suite green; `node --check` clean.
- **Live test (after deploy):** `!sing saiyara` → judge `[ZK Sing] resolve … kind=` + `timing … totalMs=` (≤30000 even on failure); `!ytb -v mehabooba` → number → judge `[ZK FastVideo] winner … urlKind= totalMs=` (≤45000).

## v2.9.61 — Sing/video: round-2 deadline actually enforced (2026-12-19)

- **Why:** live log 2026-12-19 15:48 +06 — sing round 1 failed at resolveMs=4505, round 2 then logged `resolveBudgetMs=15000` but `resolveMs=31905`, and the fast path fell to the slow legacy route. ZK Zihad: sing + YouTube still not fixed; deploy after evening.
- **Root cause:** the 15s deadline was only as strong as the weakest inner await. The stream-open priming sniff re-armed a fresh first-byte clock for every chunk (a trickle of tiny chunks could stretch the open indefinitely), the tee-file write could wait on a `drain` that never fires, the yt-dlp dump seam bypassed its clock, the ffmpeg mux's heavy-queue wait + 20s mux clock sat outside the video attempt deadline, and no outer race bounded a resolve round as a whole. The legacy chain then stacked a ~21s race on a 30s sequential fallback.
- **Deadline enforcement (`scripts/cmds/assets/zkMedia.js`):** round-2 budget 15s → **12s** (sing + video). Each sing round runs inside a hard outer abort-timeout at its deadline (abort propagates into every inner step; per-resolver failures recorded live still merge into the error). Video rounds get a hard outer race at budget + 500ms. Stream-open priming draws every chunk's clock from the one remaining open budget, the tee write times out at 1s and marks the tee broken instead of stalling, and the open's abort actually cancels the fetch/iterator. Instance-list refresh between rounds capped at 3s and logged (`refreshMs=`). The yt-dlp dump seam runs inside the dump clock. Video attempts: download + mux + validate settle inside the attempt deadline (+1s grace); the mux timeout is the attempt's remaining budget; ffprobe draws from the remaining fast budget.
- **Legacy cap:** after a fast-path failure the legacy race starts immediately and race + sequential fallback share **one 20s audio budget** (video 45s) — the fallback gets only what the race left, and a budget-cut race records per-source timeout failures. Logged as `[ZK Media] legacy audio budgetMs=20000`.
- **Diagnosability:** per-resolver outcome lines everywhere — `[ZK Sing] resolver round=<r> <id> ok candidates=<n> ms=<ms>` / `FAIL ms=<ms> reason=<reason>`, `[ZK FastVideo] resolver round=<r> …` (instance + resolver level), deadline lines naming the resolvers still pending when a round is cut off, and search logs (`[ZK Media] search source=<s> instance=<base> ok ms=<ms>`, `search winner=<s> searchMs=<ms> results=<n>`, cache hits included).
- **Tests:** new `tests/zk-speed-v2961.test.js` (12s/20s constants; hanging sing resolver settles at the deadline; trickling stream-open priming cannot stretch the open; hanging round-2 yt-dlp dump settles at the round-2 deadline with failures merged; sing + video per-resolver outcome logging; hanging video round-2 resolvers settle at the budget with the deadline line naming them; hanging video attempt settles at the attempt deadline; legacy race+fallback share one cap; search winner/instance/searchMs logging). Round-2 budget expectations updated in `zk-video-v2949` (15000 → 12000). Full suite green; `node --check` clean.
- **Live test (after the evening deploy):** `!sing saiyara` → full song; judge `[ZK Sing] resolve budget round=… resolveMs=` (round 2 must now read ≤12000) and the per-resolver lines; `!ytb -v mehabooba` → number → video; judge `[ZK FastVideo] resolve budget round=2 … resolveMs=` ≤12000 and `winner … totalMs=`.

## v2.9.60 — News: ZK Zihad's news.js added, simple design (2026-12-19)

- **Why:** ZK Zihad sent his own `news.js` (author Zihad, v4.0) at 16:55 +06: "eita news file add koro r simple design koro" — add this news file, simple design.
- **Command (`scripts/cmds/news.js`, new):** his file as-is — 13 Bangladeshi newspaper RSS feeds (Prothom Alo, Kaler Kantho, Jugantor, Bangladesh Pratidin, Samakal, Ittefaq, Jaijaidin, Amader Shomoy, Manab Zamin, Jamuna TV, BBC Bangla, The Daily Star, Dhaka Tribune), 9 Google News categories (desh/world/business/tech/sports/ent/health/science + latest), search, full-text reader (feed `content:encoded` first, then JSON-LD / `__NEXT_DATA__` / paragraphs / og:description from the article page, Google News links resolved to the real URL), reply-number reads the full story in chat (split at 3000 chars, max 6 parts), and 5-minute auto news per group (`news auto on/off`, bot-admin only). Bengali texts, aliases `khobor`/`songbad`/`সংবাদ`/`খবর`, role 0, category `info` — all his, unchanged. No previous news command existed in the fork, so nothing was replaced.
- **Design (the one change):** the list `render()` is now the simple tree-box — `╭─「 📰 <title> 」`, one `│ N. <headline>` + `│ 📰 <source> • <ago>` pair per story, closing `╰─ Page <p>/<total> • reply number = full news • "next" = next page`. The full-story head (`📰 <title>`) and foot (`🗞 <source> • <ago>`), the `list` output, and the auto on/off messages keep his texts exactly.
- **Auto-news storage note:** subscriptions live in `scripts/cmds/news_auto.json` beside the command (his `AUTO_FILE`). Render's disk is ephemeral, so auto subscriptions reset on every redeploy — after a deploy, an admin re-runs `news auto on` in each group that wants auto news.
- **Tests:** new `tests/zk-news-v2960.test.js` (his config + aliases, all 13 papers / 9 categories / reader / auto constants present, simple tree-box render with his old list glyphs gone, exact list lines incl. Bengali ago text, dedupe, next-page paging + last-page answer, full story via reply number with wait-message unsend, long-story split capped at 6 parts, bad-number/empty-feed/fetch-failure texts, `list` output, auto admin gate on/off with file state, onLoad timer armed once). Full suite green; `node --check` clean.
- **Live test:** `!news` → latest headlines box; reply `1` → full story; `!news desh`, `!news alo`, `!news search বন্যা`; reply `next` → page 2; admin `!news auto on` → new stories arrive within ~5 minutes.

## v2.9.59 — Raw: ZK Zihad's raw.js adopted verbatim (2026-12-19)

- **Why:** ZK Zihad corrected v2.9.58 at 16:44 +06: "Are Ami jeita raw file code dichi oita dibi code change korba nah oita Amar author file name dewa ache kintu bolci design simple thakbe" — use the code I gave, do not change it; my author name is on it; only the design stays simple. v2.9.58 had re-implemented his file's features in our code with English texts — that was the mistake.
- **Command (`scripts/cmds/raw.js`):** his file verbatim — same functions (`viaVercel`, `viaBpa`, `viaDpaste`, `viaPasteRs`, `uploadRaw`), same Vercel → bpa.st → dpaste → paste.rs chain with the 3s backup stagger, same Bengali guide/messages, same config (name `raw`, version 4.0, author `Zihad`, countDown 3, role 2, category `owner`), and his `VERCEL_URL` / `API_KEY` placeholders left as-is for him to fill. Only two changes, both his asks: aliases `["rw", "rawlink"]`, and the final reply simplified to the three-line box — `╭─「 Raw 」`, `│ 📄 File: <title>`, `╰─ <link>`.
- **Knock-on:** `raw.js` no longer uses `zkRawStore` (his chain replaces it). The `zkRawStore` asset stays — `_store`, GoatStore publish, and the self-hosted `/raw/<path>` route in `bot/healthServer.js` still use it, untouched. `_store` (`scripts/cmds/store.js`) previously imported `formatRawBox` from `raw.js._test`; it now defines the same three-line box locally.
- **Tests:** new `tests/zk-raw-v2959.test.js` (his config + aliases, chain functions and endpoints present, Vercel placeholders intact, Bengali texts untouched, simple design lines with his old glyphs gone, no zkRawStore/`_test` in raw.js, usage + not-found replies, store.js decoupled). `tests/zk-raw-v2958.test.js` removed (asserted the re-implementation); `zk-rawstore-v2942` raw-command tests updated to his file's behavior. Full suite green; `node --check` clean.
- **Live test:** `!raw music` → simple box with link; reply to code with `!raw` → link; `!rw const x = 1;` → link; `!raw nope` → his Bengali not-found.

## v2.9.58 — Raw upgrade: ZK Zihad's raw.js (reply/typed code) (2026-12-19)

- **Why:** ZK Zihad shared his own `raw.js` (author Zihad) at 16:36 +06 — "eita Amar raw file add Koro r design simple Hobe r aliases rw,raw" — add this as my raw file, simple design, aliases `rw` + `raw`. His file's features are adopted in our code with English texts.
- **Command (`scripts/cmds/raw.js` config 2.0, aliases `rw`/`rawlink`, role 2):** three inputs in his order — `_raw <command>` gives the bot command file's raw link (self-hosted `/raw/<path>` first, as before); replying to a message with `_raw` links the replied code, or a replied .js file attachment's content (downloaded, 512KB cap); `_raw <code...>` links the typed code (newlines preserved from the message body). A single word that is not a command file answers `❌ <name>.js not found.`; no input shows a short 3-line usage.
- **Content chain (`scripts/cmds/assets/zkRawStore.js` `getContentRawLink` + `CONTENT_SERVICES`):** replied/typed code has no file path, so it uploads via his chain — Vercel first when `ZK_RAW_VERCEL_URL` + `ZK_RAW_API_KEY` env are set (`POST /api/new`, `x-api-key`, never hardcoded), then bpa.st (`POST https://bpa.st/curl`, `raw` + `expiry=1month` → Raw URL), paste.rs, and dpaste **last** (its links hit a security-check page in Messenger before). Every returned link is fetched back and must answer 200 with the exact plain text before it is cached (verify-then-cache, as with bot files); links cache by content hash (memory + file). Safety unchanged and widened: cookie/appState-shaped content is refused before any upload, secret files stay blocked, 512KB cap on content.
- **Design:** simple three-line box — `╭─「 Raw 」`, `│ 📄 File: <title>`, `╰─ <link>`; upload failure is one line: `❌ Upload failed. Try again.` Bot-admin gate unchanged.
- **Tests:** new `tests/zk-raw-v2958.test.js` (config aliases/role/author, self-hosted command-file link with zero uploads + exact box, reply-code upload, reply-file download+upload, typed multi-line code, not-found + 3-line usage, chain order bpa→paste→dpaste-last, HTML-verify fallthrough, Vercel env first with `x-api-key`, content-hash cache, secret block with zero calls, 512KB cap, all-fail error line, member refusal). Success/not-found expectations updated in `zk-rawstore-v2942`. Full suite green; `node --check` clean.
- **Live test:** `!raw music` → self-hosted link; reply to a code message with `!raw` → bpa.st link; reply to a .js file with `!rw` → link; `!raw const x = 1;` → typed-code link; `!raw nope` → `❌ nope.js not found.`

## v2.9.57 — Help details: Author + Version restored (2026-12-19)

- **Why:** ZK Zihad's 16:27 +06 screenshot of the live v2.9.56 `!help sing` / `!help goatstore`: "Author koi 😒 bolci na sob thik thakbe Ulta bujo kno 😒" — where is Author; he had said everything must stay. v2.9.55 dropped the Version and Author lines "to keep it short", and v2.9.56 kept them dropped.
- **Details (`scripts/cmds/help.js` config 2.7):** `│ ✒️ Author: <author>` is back after Aliases and `│ 🔢 Version: <v>` right after it, both before Usage — every old field present again, one emoji per label. Values come from `config.author` / `config.version`, trimmed; a line is omitted only when truly absent (missing, empty, or whitespace). Everything else from v2.9.56 stays: short tree box, first usage line only, guide lines containing `http` dropped, full two-column list and unknown-command reply unchanged.
- **Tests:** new `tests/zk-help-v2957.test.js` (exact render with Author/Version placement, omit-only-when-absent for missing/empty/whitespace/legacy configs, trim + numeric version, real `sing`/`goatstore` configs show Author ZK Zihad + their versions with no links, list unchanged). Exact-render expectations updated in `zk-help-v2955`, `zk-help-v2956` (10 lines), and `zk-box`. Full suite green; `node --check` clean.
- **Live test:** `!help sing` → details box with `✒️ Author: ZK Zihad` and `🔢 Version: 1.1`; `!help goatstore` → same with Version 2.3.

## v2.9.56 — Help details: old short layout, emojis only (2026-12-19)

- **Why:** ZK Zihad's 16:21 +06 screenshot of the live v2.9.55 `!help sing`: "Amon kno eto gula kno r link kno ... shudu help info ager moto Khali emoji boshaiba" — why so many lines, why a link; keep the old help info and just put emojis on it. v2.9.55 dumped the whole multi-line guide (all usage variants + the Example section with a youtu.be link).
- **Details (`scripts/cmds/help.js` config 2.6):** back to the old short layout — one line per field in the tree box (`╭─「 <name> 」` … `╰─ Category: <category>`), fields Name, About, Aliases, Usage, Role, Cooldown, Category, with ONE emoji before each field label and no extra lines. Usage shows the **first guide line only**; any guide line containing `http` is dropped before picking, so no link can reach the details box (a guide whose only line is a link omits Usage entirely). Empty About still omitted; aliases still show `—` when none.
- **List unchanged:** the full two-column `_help` list keeps its compact form (centered one-line category headers, no blank lines, full list for everyone); unknown-command reply unchanged.
- **Tests:** new `tests/zk-help-v2956.test.js` (exact short render for a sing-style guide — 8 lines, no http, no Example; link-only guide omits Usage; link-first guide falls to the next line; one emoji per label + old header/footer; real `sing` config renders short with no http; list unchanged). The v2.9.55 multi-line-usage test now asserts first-line-only. Full suite green; `node --check` clean.
- **Live test:** `!help sing` → 8-line details box, one usage line, no link.

## v2.9.55 — Help details: simple emoji box (2026-12-19)

- **Why:** ZK Zihad at 16:10 +06: "help file details info gula emoji moto shadiye Koro simple moto" — arrange the `_help <command>` details info with emojis, simple style.
- **Details (`scripts/cmds/help.js` config 2.5):** the old NAME/INFO/USAGE tree box is replaced by one short emoji box — `╭─「 <name> 」`, then `📌 Name`, `📝 About`, `🔤 Aliases` (`—` when none), `✍️ Usage` (single-line inline; multi-line guides get a Usage header with one line each), `👤 Role` (Everyone / Group admin / Bot admin), `⏱️ Cooldown`, closing with `╰─ Category: <category>`. Empty About/Usage fields are omitted; the Version and Author lines are dropped to keep it short. Rendering lives in `formatCommandDetails` (exported via `_test` with `roleLabel`).
- **List unchanged:** the full two-column `_help` list keeps its compact form — centered one-line category headers, no blank lines, full list for everyone (v2.9.40) — emoji applies to details only. Unknown-command reply unchanged.
- **Tests:** new `tests/zk-help-v2955.test.js` (exact emoji render, role labels 0/1/2 + unknown, aliases dash/join, multi-line usage, empty-field omission + category fallback, legacy string description/guide via alias, no old glyphs, list unchanged with no emoji fields or blank lines). Details expectations updated in `zk-box` and `zk-help-v2940`. Full suite green; `node --check` clean.
- **Live test:** `!help sing` → emoji details box; `!help` → same compact list as before.

## v2.9.54 — GoatStore design v3: branch blocks (2026-12-19)

- **Why:** ZK Zihad at 15:56 +06 rejected the v2.9.52 ◆ design ("Valo lage nah") and sent a reference picture of the branch design he wants, simple.
- **Search (`scripts/cmds/goatstore.js` config 2.3):** header `╭─「 GoatStore 」` + `├─► Search : <query>` (or the browse title). Each result is a branch block: `╭─► N. <name>`, then `├─► ID :`, `├─► Type :` (plain G-Bot/Mirai/Event), `├─► Author :`, `├─► Version :`, `├─► Category :`, closing with `╰─◇` and `☆ Upload : <date>` (omitted when absent); a blank line separates result blocks. Footer: `├─► Reply a number for details`, paging `├─► Page 1/2 • react or reply next for more` on multi-page results, closing with `╰─► Reply in <id> to install (admin)`. The local-fallback note keeps its line in branch style.
- **Details:** same block — `╭─► <name>`, ID/Type/Author/Version/Category plus Aliases (when present) and About (one line) as `├─►` lines, `╰─◇`, `☆ Upload :`, footer `╰─► Reply "in" to install (admin)`.
- **Flows unchanged:** reply-number → details, reply `in <id>` → install (admin), `next`/`p <page>` and react-to-next-page (v2.9.53) all work as before; short home (v2.9.50) unchanged.
- **Tests:** new `tests/zk-goatstore-v2954.test.js` (exact search render with blank-line separation + ╰─◇/☆ lines, exact details render, no ◆ glyphs, reply flows). Glyph expectations updated in `zk-goatstore-v2943`/`zk-goatstore-v2945`/`zk-goatstore-v2950`/`zk-goatstore-v2951`/`zk-goatstore-v2952`/`zk-goatstore-v2953`. Full suite green; `node --check` clean.
- **Live test:** `!goatstore uptime` → branch-block list; reply a number → branch details; react on the list → next page.

## v2.9.53 — GoatStore reaction paging (2026-12-19)

- **Why:** ZK Zihad at 15:50 +06: "search list next page a Hobe Aber react dile next a page a jay" — reacting to a GoatStore search list should go to the next page.
- **Reaction paging (`scripts/cmds/goatstore.js` config 2.2):** list messages with a next page now register in `global.GoatBot.onReaction` beside the reply session (same paging state). Any reaction from the user who ran the search sends the next page as a fresh message and moves the reply/reaction session to it — the old message's registrations are dropped, so reply-number, `in <id>`, and `next` keep working on the new message and stale reacts/replies on the old one do nothing. Other users' reacts are ignored (unknown requester = anyone may page), repeat reacts within 2s or while a page fetch is in flight are debounced, reaction removals (no emoji/id) are ignored, expired lists (>10 min) stay silent, and the last page never pages. The browse title (Author/Category/Events/Commands) now survives paging on both the react and reply-`next` paths. Note: an admin 😡 still unsends the list first (existing angry-unsend runs before reaction dispatch) — any other reaction pages.
- **Footer:** the paging hint now reads `◆ Page 1/2 • react or reply next for more`; guide gains "React to a list — next page".
- **Tests:** new `tests/zk-goatstore-v2953.test.js` (react advances to page 2, session moves to the new message + reply-number still works there, non-requester ignored, last-page no-op, 2s debounce, reaction-removal ignored, footer hint). Footer expectations updated in `zk-goatstore-v2950`/`zk-goatstore-v2951`/`zk-goatstore-v2952`. Full suite green; `node --check` clean.
- **Live test:** `!goatstore music` → react ❤️ on the list → page 2 arrives; reply a number on page 2 → details; a member who didn't search reacting does nothing.

## v2.9.52 — GoatStore design v2: ◆ marker blocks (2026-12-19)

- **Why:** ZK Zihad's 15:47 +06 screenshot of the live v2.9.51 search list: "Terpor kmon Jani design mile nah" — the branch-block design doesn't match what he wants. He asked for the reference store's information structure (header, per-result name + ID/Type/Author/Version/Category/Upload, reply-to-install footer) but a **different, simple, original design** — and the details view in the same style.
- **Search (`scripts/cmds/goatstore.js`):** header is now always `╭─「 GoatStore 」`, with a `◆ Search: <query>` context line (or the browse title — Author/Category/Events/Commands). Each result is a ◆ marker block: `◆ N. <name>` then `◆ ID:`, `◆ Type:` (G-Bot/Mirai/Event), `◆ Author:`, `◆ Version:`, `◆ Category:`, `◆ Upload:` (omitted when absent). Footer: `◆ Reply a number for details`, a paging line only on multi-page results (`◆ Page 1/2 • reply next for more`, last page shows `◆ Page 2/2` with no next hint), closing with `╰─ Reply in <id> to install (admin)`. The local-fallback note keeps its line in ◆ style. Reply-number → details, reply `in <id>` → install (admin), and `next`/`p <page>` paging are unchanged.
- **Details:** same ◆ markers — `◆ <name>`, ID, Type, Author, Version, Category, Aliases (when present), About (one line), Upload — closing with `╰─ Reply "in" to install (admin)`.
- **Tests:** new `tests/zk-goatstore-v2952.test.js` (exact search render with paging, last-page/single-page paging rules, title context + local-fallback ◆ lines, exact details render, no old branch/reference glyphs, reply flows unchanged). ◆ expectations updated in `zk-goatstore-v2943`/`zk-goatstore-v2945`/`zk-goatstore-v2951`. Full suite green; `node --check` clean.
- **Live test:** `!goatstore music` → ◆ marker list; reply a number → ◆ details; reply `in <id>` as admin → install.

## v2.9.51 — GoatStore search/details branch-block restyle (2026-12-19)

- **Why:** ZK Zihad's 15:36 +06 screenshots: he likes the reference store's search list (each result a branch block with ID/Type/Author/Version/Category/Upload, ending in a reply-to-install hint) and asked for ours in that style but simple and original; the details view was a dense field dump and needed the same neat treatment.
- **Search (`scripts/cmds/goatstore.js`):** results render as branch blocks under `╭─「 Search: <query> 」` — `├─ N. <name>` then ID, Type (G-Bot/Mirai/Event), Author, Version, Category, and Upload (`Fri Nov 27 2026`, omitted when absent). Footer keeps the number-for-details hint with page/total (and `reply "next" for more` only when more pages exist), closing with `╰─ Reply "in <id>" to install (admin)`. Reply-number → details and reply `in <id>` → install (admin) are unchanged.
- **Details:** one short branch block — name, ID, Type, Author, Version, Category, Aliases (when present), About (one line), Upload — closing with `╰─ Reply "in" to install (admin)`. Likes/Views/Installs, Framework, raw-link, and install-command lines are dropped; install is via reply `in` or `_goatstore install <id>`.
- **Tests:** new `tests/zk-goatstore-v2951.test.js` (search branch shape + G-Bot/Mirai/Event types, date format/omission, paging footer, exact details render, clean local-entry details). Details expectations updated in `zk-goatstore-v2943`/`zk-goatstore-v2945`. Full suite green; `node --check` clean.
- **Live test:** `!goatstore uptime` → branch-block list; reply a number → short details; reply `in <id>` as admin → install.

## v2.9.50 — GoatStore home simplification (2026-12-19)

- **Why:** ZK Zihad's 15:22 +06 screenshot marked the long `_goatstore` home (categories + featured + usage) and asked for only the red-marked usage block + total.
- **Short home (`scripts/cmds/goatstore.js` config 2.1):** bare `_goatstore` now sends exactly seven lines — title, the five usage lines (search/list/n/trend/install), and `Total commands`. Categories, featured, notifications, and trending sections are gone from home, and home no longer registers a featured reply session. Every subcommand (`search`, `list`, `n`, `trend`, `install`, `-a`, `-al`, `-c`, `-e`, `like`, `upload`, `installed`, `remove`, `publish`) is unchanged.
- **Total (`scripts/cmds/assets/zkGoatStore.js`):** `homeCloudData` makes one light `GET /miraistore/list?limit=1&kind=command` call and returns the cloud total; the home box uses it when the cloud answers with a positive total, otherwise the local index count.
- **Tests:** new `tests/zk-goatstore-v2950.test.js` (exact short box, cloud-total vs local fallback, one-call home data + offline shape, no home reply session, `n`/`trend`/`list`/`search` still working). Home expectations updated in `zk-goatstore-v2943`/`zk-goatstore-v2945`. Full suite green; `node --check` clean.
- **Live test:** `!goatstore` → only the short usage box + total; `!goatstore search music`, `!goatstore n`, `!goatstore trend` unchanged.

## v2.9.49 — Video sources round: runtime instance discovery + two-round resolve (2026-12-19)

- **Why:** ZK Zihad at 13:30 +06 sent the live failure screenshot — "Deri Hoye Aber error ache": the video error box listed Piped 500, Invidious 403, and Cobalt/YouTube/yt-dlp/MP4 API/direct all network-timeout. Every hardcoded instance was down from Singapore at once, and the v2.9.48 budgets (correctly) stopped waiting — but the bot had nowhere else to go.
- **Runtime instance discovery (`zkMedia.js`):** instance lists now refresh from the public registries every 6h (in-memory cache, background refresh when stale, static/env lists stay as seed + fallback, operator env pins still win): Piped from the TeamPiped documentation public-instances table (parsed dynamically as docs.piped.video instructs; `piped.video/api/v1/instances` is a frontend 404), Invidious from `api.invidious.io/instances.json?sort_by=type,health` (https only, down instances dropped, API-enabled first by monitored uptime), Cobalt from the squairdev/cobalt.directory backend list (`api,frontend,protocol` lines; official imput.net instances sink to the tail). Parsers are pure + exported; list URLs overridable (`ZK_PIPED_LIST_URL` etc.). Every resolver (search, info, race, fallback, sing, fast video) now walks the merged pool via `instancePool()`.
- **Success-EWMA ranking:** `recordInstanceResult` tracks a recent-success EWMA (`okEwma`, 0.7 decay) beside the latency EWMA; `orderInstances` ranks priority instances first, then higher success EWMA, then lower latency — an instance that keeps failing sinks below a slower one that delivers, and the 5-minute fail cooldown is unchanged.
- **Two-round resolve (video):** round 1 keeps the v2.9.48 budgets (3s/resolver, 6s total, piped 3 / invidious 2 / cobalt 2 instances, yt-dlp delayed last resort). Only when round 1 resolves **zero candidates** does round 2 run: instance lists refresh first (5s cap), then 8s/resolver inside a 15s budget with wider slices (piped 6, invidious 4, cobalt 3), Innertube client rotation (ANDROID_VR/TVHTML5/WEB) raced in parallel at 4s each, and yt-dlp launched immediately with its dump client rotation (tv → mweb → android_vr → ios) under a 10s cap. Round-2 attempts get a 60s fast budget. A round-2 zero still falls to the best-effort chain + sequential fallback as before. Logs carry `round=1|2` on the resolve budget/done lines.
- **Sing round 2:** same shape — round 1 unchanged (~5s budgets, 4-instance slices); on total resolve failure, lists refresh and round 2 retries at 8s/resolver / 15s total with 8-instance slices, the round-2 Innertube rotation, and a new yt-dlp dump resolver (direct googlevideo audio URLs, still gated by the stream-open media sniff). Failures from both rounds merge for the log.
- **yt-dlp:** binary ships in the Docker image (`/usr/local/bin/yt-dlp`, verified at build); args already carry `--no-warnings`, `--socket-timeout 5`, `-N 16`, and the avc/mp4a 480p selector (`bv*[height<=480][vcodec^=avc1]+ba[acodec^=mp4a]/bv*[height<=480]+ba/b[height<=480]/b[height<=360]`). Round 2 adds the dump client rotation above; a missing binary breaks the rotation instantly as before.
- **Simple error box:** download failures now reply one line — "Video download failed. Try again in a bit." / "Song download failed. Try again in a bit." — no source list. Per-source reasons are logged server-side (`[ZK Media] download failed type=… reasons=…`) and stay on `err.failures` for tests/debugging.
- **Tests:** new `tests/zk-video-v2949.test.js` (list parsers for all three registries, refresh + 6h cache + failure keeps seed, pool merge + env pin + override, success-EWMA ranking, round-2 trigger on zero candidates with wider slices, round-2 Innertube race, yt-dlp dump client rotation args + ENOENT break, sing round-2 with yt-dlp resolver, simple error text). Download-box expectations updated in `zk-media-download`. Full suite green; `node --check` clean.
- **Live test:** `!ytb -v mehabooba` → reply number → video (judge `[ZK FastVideo] round=…` + winner `totalMs=`); `!sing saiyara` → full song; break a source on purpose is not needed — a round-2 log line only appears when round 1 truly resolves nothing.

## v2.9.48 — Speed emergency: hard budgets, first-candidate downloads, stall switching (2026-12-19)

- **Why:** ZK Zihad at 13:11 +06: sing takes over a minute despite the 5s promise, YouTube video effectively does not deliver, wants ~5s and "sob check Koro". Live Singapore logs showed the real cause: resolvers hanging to ~42s network timeouts (innertube/invidious/ytdl/api/cobalt/ytdlp all "network timeout" at ~42s) while piped `cmf.sh` answered in 4.7s; video `totalMs=72155`; sing fast path FAIL → legacy cobalt `downloadMs=30992 totalMs=38350`.
- **Root cause:** stacked clocks — resolve soft 20s/hard 35s, probe phase 15s, per-resolver 10–30s (cobalt 30s, innertube 2×9–15s, yt-dlp dump 15s, ytdl 20s×7 client sets, David Cyril API 20s×3 + sleeps), attempt deadlines 20–120s, fast budget 75s, best-effort 150s/source, legacy race 60s + sequential fallback walks (yt-dlp 120s×7 rotation, cobalt 3-quality ladder ×2 attempts, range chunks 180s). Plus real bugs: `httpGetJson`'s axios branch hardcoded 60s ignoring the caller's timeout; `zkWeb.fetchWithTimeout` ignored its own timer whenever a caller passed a signal; sing's stream-open first-byte clock only started after headers (a 60s header hang was possible); `raceInstances` never aborted losers; the heavy queue wait sat outside every yt-dlp deadline.
- **Hard budgets (`scripts/cmds/assets/zkMedia.js`):** per-resolver **3s abort**, total resolve budget **6s**. The moment ONE usable candidate exists, resolve finishes after a short grace (150ms for piped/cobalt/invidious, 1200ms for lower-priority sources so an in-flight piped answer can still join) and every pending resolver is aborted — the download starts immediately instead of waiting for the slowest resolver. yt-dlp is a **delayed last resort**: it only launches when nothing else produced candidates within 1s (or all primaries settled empty), capped at 5s inside the budget. Probe: **2s cap**, first two candidates probed in parallel, probe failure (including a throwing probe) never blocks a download attempt. Attempt deadlines `clamp(eta*1500+4000, 8000, 20000)`, fast-path budget 25s.
- **Stall switching:** a download under **10% progress at 3s** (known total; 256KB floor when unknown) aborts with `ZK_STALL` and switches to the next candidate — in the parallel downloader, the plain-stream path, `downloadToFile` (now an interval ratio check), and the yt-dlp `.part` watch. The last attempt still runs to its deadline (finishing slowly beats restarting). Collapse detection (<40% of probed rate) is unchanged.
- **Resolver order by live evidence:** piped → cobalt → invidious → innertube → ytdl → api → yt-dlp everywhere (fast resolve, legacy race, sequential fallback, sing). `orderInstances` now ranks `pipedapi.cmf.sh` and `invidious.darkness.services` first regardless of EWMA; the 500-ing instances (private.coffee, ducks.party) stay listed behind them. Piped/invidious resolves are first-instance-success races with loser abort (was `Promise.allSettled` over all instances). Race yt-dlp is delayed 1.5s so a fast piped win never pays its CPU cost.
- **Every clock tightened:** race resolve/first-byte/stall 3s, race totals 15s audio / 20s video; fallback totals 25s/40s with per-source caps (15s/20s) inside an overall fallback budget (30s/45s); best-effort resolve 3s/instance, download 20s, overall 30s; innertube client-create + getBasicInfo + decipher loop all signal-bounded inside one 3s budget across clients; ytdl client-set walk shares one 3s budget; David Cyril API 3s×2 attempts max; cobalt resolve 3s, ladder 480/360 one attempt each; yt-dlp dump 5s (queue wait inside the budget), socket-timeout 5, retries 1, rotation budget 20s/30s; range chunks 40s total, 3 attempts, 5s/chunk; parallel chunks 5s, 3 attempts; mux 20s; ffprobe 3s; search 3s. `withAbortTimeout` settles at the deadline even when a library ignores its signal.
- **Sing:** same budgets — resolve deadline 7s→**6s**, per-resolver 3s (piped/cobalt/invidious/innertube/api, cobalt now second), stream headers ≤3s (`headerTimeoutMs` in `zkWeb.fetchStream`, and `fetchWithTimeout` now combines caller signal + timeout instead of dropping the timer), first byte 3s, per-chunk stall 3s in the tee, stream body 30s, send 20s. The stream open shares the resolve budget (headers+first byte must land inside what is left of the 6s). Legacy fallback only when the fast path yields nothing, itself capped by the race/fallback budgets above — first finisher wins, losers aborted.
- **Logging:** `[ZK FastVideo] resolve budget resolveBudgetMs=6000 perResolverMs=3000 abortedResolvers=N resolveMs=…` and winner lines carry `resolveBudgetMs`/`abortedResolvers`; `[ZK Sing] resolve budget …` + winner line carries `resolveBudgetMs`/`abortedResolvers`. Existing `[ZK Sing]`/`[ZK FastVideo]` timing lines unchanged.
- **Expected latency (honest):** video ≤10s typical, ~5s when piped answers fast (resolve ≤6s worst case, typically ~1s; probe ≤2s; 480p download 2–5s at ≥2MB/s); sing ≤5s typical (search ≤1.5s + resolve ≤6s worst case, typically ~1s + overlapped transfer). SG→source latency still varies, but no resolver can hang 42s anymore — every path is budget-capped. Judge live by the `[ZK Sing]`/`[ZK FastVideo]` `totalMs=` lines; 5s/10s are targets, not promises.
- **Tests:** 13 new in `tests/zk-speed-v2948.test.js` (budget constants + piped-first order, cmf.sh priority over EWMA, hanging-resolver abort at cap with signal fired, total-budget abort of all hangers, first-candidate finish with yt-dlp never launching, yt-dlp last-resort launch, download starts without probe-phase wait, throwing probe never blocks download, stall switch to next candidate, `ZK_STALL` from the parallel downloader at <10%/3s, delayed racer never starts on a fast win / joins and wins after fast failures, sing hanging-resolver abort + cobalt win + budget logs). Updated expectations: race clocks 3s/3s/15s (`zk-media-download`), race order + totals 20s/15s (`zk-speed-v299`), cobalt ladder 480/360 (`zk-video-v299`), SG simulation yt-dlp-skip + budget semantics + bypass stall-switch (`zk-fastvideo-v2927`). **Full suite: 839/839 pass** (826 baseline + 13 new); `node --check` clean on `zkMedia.js`/`zkWeb.js`.
- **Live test:** `!sing saiyara` → full song, judge `[ZK Sing] timing … totalMs=` + `winner=`; `!ytb -v mehabooba` → reply number, judge `[ZK FastVideo] winner … totalMs=` + `resolveBudgetMs=`/`abortedResolvers=`; `!music saiyara` unchanged (~1–2s).

## v2.9.47 — _sing speed round: full song in ~5s, direct send + -c list (2026-12-19)

- **Why:** ZK Zihad: "sing file ta full song dey r music file ta 30 sec dey ....kintu sing file ta 5 sec speed Koro" — _sing keeps the full song (the 30s preview stays _music's job) but must deliver in ~5 seconds. Then: "_sing <song name> sends the best match's full song DIRECTLY (no search list). Only _sing -c <count> <song> shows the numbered search list" — same flow as _music, with the flag accepted in any position (`!sing saiyara -c 10`).
- **Flow (`scripts/cmds/sing.js` config 1.1, `zkMedia.handleRequest`):** a bare `_sing <name>` (alias `_sg`) searches and sends the best match's full song directly — no list, no reply step. `_sing -c <count> <name>` / `_sing <name> -c <count>` (`-c`/`--count`/`count` anywhere, clamped 1-10, default 5) shows the numbered names-only list (no thumbnails, no links); replying with a number sends that song. YouTube links still download directly. _video keeps its list-first flow.
- **Search:** capped at **~1.5s** per instance (sources still race in parallel) with a **30-minute** result cache like _music (`SING_SEARCH_TIMEOUT_MS`/`SING_SEARCH_CACHE_TTL_MS`; the shared search cache TTL is now per-call overridable, default unchanged at 10min for _video).
- **Resolve race (`zkMedia.resolveSingAudio`):** Piped, Invidious, Innertube, Cobalt (mp3 at 128kbps) and the David Cyril API resolve in parallel; completions are consumed in finish order and the first source whose picked candidate opens as a real media stream (headers + first-byte sniff, 4s first-byte cap) wins immediately — losers are aborted, a dead winner URL falls to the next finished resolver, and the whole resolve phase is bounded by a 7s deadline. The legacy 5-way full-download race + sequential fallback remain as the resilience last resort when the fast path fails before the send ack (`ZK_FAST_SING=0` disables the fast path).
- **Bitrate pick (`pickSingCandidate`):** ~**128kbps** preferred (mp4a bonus; a 4-minute song is ~3.8MB). When the size estimate passes the **~15MB soft cap** a lower bitrate is chosen instead (a 15-minute song drops to ~70kbps ≈ 7.9MB); known sizes over the 26MB Messenger cap are dropped. Duration never disqualifies a candidate — _sing always sends the full song, however long it runs.
- **Streamed send + send-first-verify-later:** the winner's body streams into the Messenger upload at headers (download and upload overlap; `Range: bytes=0-` for googlevideo), teed to a temp file on the side. The ack returns at once; the 800ms fetch-back verify runs in the background (`result.pendingVerify`) and only a confirmed-invisible verdict resends — teed file first, legacy download next, caption text as the floor. One audio attachment with the one-line `🎵 Title — Artist` caption, as before.
- **Timing logs:** `[ZK Sing] resolve winner=… bitrateKbps=… estMB=… resolveMs=… streamMs=…` and `[ZK Sing] timing searchMs=… resolveMs=… streamMs=… downloadMs=… uploadMs=… totalMs=… winner=…` (the legacy route logs the same timing line with `via=legacy-file`).
- **Expected latency:** cache hit ~1.5-3.5s (search 0 + resolve 0.3-1s + overlapped transfer/upload of a ~4MB file); cold ~2.5-5s typical (search 0.5-1.5s + resolve 0.5-1.5s + transfer/upload 1.5-3s at ≥1.5MB/s). Long songs scale with size at the picked bitrate. Judge live by the `[ZK Sing] timing … totalMs=` lines.
- **Tests:** 17 new in `tests/zk-sing-v2947.test.js` (-c parsing before/after the query + clamp + default, config/alias/guide, 128kbps pick, long-song bitrate drop under the soft cap, >60s full-song acceptance + >26MB drop, early-winner resolve with loser abort, dead-stream fallthrough, HTML sniff rejection, 30min search cache, 1.5s search cap wiring, bare-query direct send, `-c` list both positions + reply-2 send, upload-starts-while-downloading overlap, ack-before-verify + invisible resend of the teed file, timing-log fields, fast-path failure → legacy route). The v2.9.9 list-format test now exercises the `-c` flow. **Full suite: 826/826 pass** (809 baseline + 17 new); `node --check` clean.
- **Live test:** `!sing saiyara` → full song directly in ~5s; `!sing saiyara -c 10` → names-only list, reply `2` → that song; `!sg saiyara` same as sing; judge by `[ZK Sing] timing … totalMs=` + `winner=` in Render logs.

## v2.9.46 — Music speed round 2 (1-2s) + self-hosted raw links (2026-12-19)

- **Why (music):** ZK Zihad: "Music file thik ache terpor Valo Kore thik Koro aro speed Koro 1sec,2sec" — _music works, make it land in 1-2 seconds.
- **Send-first-verify-later (`fb-chat-api/fca-zk/music.js`, `scripts/cmds/music.js`):** sends return on ack immediately; the fetch-back verify runs in the background and only a confirmed-invisible verdict resends via the alternate route (native shape chain -> sender sticker -> streamed/file audio -> caption floor), with `[ZK Music] … async resend start` logging. The pending chain is exposed as `result.pendingVerify`. User-perceived latency is now search + stream headers + upload only — the 800ms verify no longer sits in front of the audio. `asyncVerify: false` keeps the old blocking verify for callers that need a settled verdict.
- **Search:** iTunes direct capped at **1.2s**; native grace **600ms -> 250ms**; whole race budget 2.6s -> **1.6s** (FB probe budget 1.2s/600ms per strategy, IG 1.2s/600ms); result cache **10min -> 30min**. iTunes/IG/preview fetches run over a shared **keep-alive undici Agent** (30s keep-alive, 8 connections), and `warmMusicConnections()` resolves DNS + opens TLS to `itunes.apple.com` / `audio-ssl.itunes.apple.com` at engine creation (skipped under the test runner / injected fetch; `ZK_MUSIC_WARM=0` disables). Command caps tighten to match: search 2s, send 6s, stream 4s, watchdog 10s. The ⏳ reaction was already fire-and-forget (v2.9.9) and is now test-pinned to never block search/send. Timing logs carry `searchMs streamMs uploadMs sendMs totalMs` (engine: `send done … uploadMs= sendMs=`).
- **Why (raw):** live evidence — **every** public paste service fails from the Singapore host (paste.rs 400, ix.io no URL, sprunge 404, hastebin 401, 0x0.st fetch failed), so _raw could not produce links at all.
- **Self-hosted raw (`bot/healthServer.js`, `scripts/cmds/assets/zkRawStore.js`):** the bot's own HTTP server now answers `GET /raw/<relPath>` as `text/plain` for allowlisted code files only (`scripts/`, `fb-chat-api/` .js/.md/.json; account.txt/config/session/.env/tmp/traversal/secret-shaped content all 404). `_raw`/`_store` return the deterministic self-hosted link (`ZK_RAW_BASE_URL`, else Render's `RENDER_EXTERNAL_URL`) **instantly with zero uploads**; the paste chain remains only as fallback when no public base URL is known. GoatStore `publish` now prefers the cloud store upload and falls back to the self-hosted link.
- **Tests:** 7 new in `tests/zk-music-v2946.test.js` (speed constants, 250ms grace win, ack-before-verify, async resend, command async resend, streamMs/uploadMs timing, hanging-reaction); 6 new in `tests/zk-raw-selfhost-v2946.test.js` (serve allowlist/blocklist, health route text/plain + 404s, zero-upload self link + deterministic cache, paste fallback without base URL, base-URL precedence, publish cloud-first + self-host fallback). v2.9.30/v2.9.32/v2.9.41 expectations updated to send-first-verify-later semantics.
- **Expected latency:** cache hit ~0.7-1.4s (search 0 + stream headers ~0.1-0.3s + upload ~0.4-0.9s); cold iTunes ~1.0-2.0s typical (search 0.4-1.2s + stream/upload overlapped); catalog hit ~0.5-1.2s. Judge live by the `[ZK Music] timing … totalMs=` lines.
- **Live test:** `!music saiyara` twice (second = cache) -> audio in ~1-2s; `!raw music` -> tap link -> file opens as text from zk-bot-sg.onrender.com/raw/…; `!goatstore publish music` (admin) -> cloud id or self-hosted link.

## v2.9.45 — GoatStore cloud client (MiraiStore API) + raw-upload robustness (2026-12-19)

- **Why (cloud):** ZK Zihad shared rX's goatstore (`store.cloudrx.cyou/raw/100`) — "eita dekho link a arek Jon goatstore file ei rokom banaite bolci" — and asked for that kind of store file. This round builds an **original ZK client** for the same public MiraiStore-compatible API from API behavior facts only (no code copied; the reference's embedded API key is not used — `ZK_STORE_API_KEY` env is supported if the operator has one).
- **Cloud client (`scripts/cmds/assets/zkGoatStore.js`):** base `ZK_STORE_API_BASE` (default `https://store.cloudrx.cyou`). Endpoints: `GET /miraistore/search` (q/author/alias=1/bucket/framework/kind/category, limit+offset), `GET /miraistore/list`, `GET /miraistore/trending`, `GET /miraistore/ratelimit/status`, `GET /raw/<id>`, `POST /miraistore/like/<id>`, `POST /miraistore/install/<id>` (best-effort report after a successful install), `POST /miraistore/upload` (`{ rawCode, framework:"goat", kind, name, author, version, category, uploaderID, clientFp }`, code stamped `// code from ZK GoatStore`). Every request passes one rate limiter: 150ms minimum gap, at most 12 per rolling 10s, server `remainingSeconds` backoff respected (one bounded retry for short backoffs, fail-fast with a clear message for long ones). Search/list are **remote-first**; the local seeded index (plus the optional `ZK_GOATSTORE_INDEX_URL` merge) is the fallback when the cloud is unreachable or empty, and result lists say so ("Cloud store unreachable — showing local store."). Cloud entries carry numeric ids, kind, framework, likes/views/installs and upload dates; a numeric-q search answering one object with `rawCode` is handled.
- **Command (`scripts/cmds/goatstore.js`, config 2.0):** bare `_goatstore` is a menu with notifications (today's updates count + first 3, trending top 3, local categories/featured, usage). `_goatstore <query>` searches commands (one hit → details), `_goatstore <id>` shows cloud details; `-a <author>`, `-al <alias>`, `-c <goatcmd|goatevent|miraicmd|miraievent|goat|mirai|category>`, `-e <text>` (events), `list [event] [page]`, `n` (today's updates), `trend`, `like <id>` are all wired. Reply flows: number → details, `next`/`p <page>` → paging, **`in` / `in <id>` → install** (bot admin only; members get "Bot admin only."). Browsing/search/like stay public (role 0); install/remove/publish/upload stay role 2. List replies are author-locked for paging/details.
- **Install (commands + events):** code comes from the search result's `rawCode`, else `GET /raw/<id>`, else the entry URL — then the **unchanged v2.9.43 safety scan** (session access, neokex, eval/Function/vm, child_process, exfiltration hosts, env+POST, unknown packages all blocked; nothing written on block). Non-GoatBot frameworks (Mirai/other, by entry metadata or code shape) are refused. Commands install into `scripts/cmds/`, **events into `scripts/events/`** (created if needed), both hot-loaded through the framework loader (`loadScripts("cmds"|"events", …)`, load failure rolls the file back), registry records kind + cloud id (`event:<name>` keys for events). Built-ins still cannot be overwritten; remove unloads + deletes store-installed files of either kind.
- **Upload:** `_goatstore upload <file>` / `-e upload <file>` (bot admin) reads the local file, checks syntax + GoatBot shape, stamps the ZK header, posts to `/miraistore/upload`, and reports the store id/raw URL (pending-review and blocked answers handled); the local fallback index is upserted with the cloud id. `_goatstore publish` keeps the v2.9.43 local raw-publish behavior.
- **Why (raw robustness):** live 2026-12-19 12:28 +06 — the first `_raw music` uploaded via paste.rs, but a second `_raw` 16s later **re-uploaded (cache miss)** and every service failed (paste.rs HTTP 400, ix.io no URL, 0x0.st fetch failed), so ZK Zihad saw "Could not upload".
- **Raw fix (`scripts/cmds/assets/zkRawStore.js`):** the cache is now **two-layer** — an in-memory cache (key: store path + relPath + sha256) in front of the file cache, merged on load and kept when a file save fails (logged), so an unchanged file always hits on the same instance even if the file write is lost on Render's ephemeral disk; cache misses log their reason (`no-entry`/`hash-mismatch`/`no-url`/`dpaste-link`). **paste.rs HTTP 400 retries once after 2s** before falling through. Two more plain-text services join the chain after ix.io: **sprunge.us** (`POST sprunge=<text>`) and **hastebin** (`POST /documents` → `/raw/<key>`), before 0x0.st. Every per-service failure logs its HTTP status (`[ZK Raw] service=… attempt=… failed status=… reason=…`). Verify-then-cache (200 + own plain text, HTML rejected) is unchanged, so every new service's links are proven to open as text before being handed out.
- **Tests:** 13 new in `tests/zk-goatstore-v2945.test.js` (mocked API: search params for author/alias/bucket/category, list/trending/today/like/ratelimit, 150ms gap + remainingSeconds retry, install via search rawCode and via `/raw/<id>`, scan-blocked cloud install writes nothing, event install/remove through the events loader, upload stamp/body/index-upsert + blocked + Mirai refused, API-down local fallback, home notifications+trending, reply `in <id>` admin install + member refusal, bare-id details + reply `in`, like, `-e` search, upload admin gate); 3 new in `tests/zk-rawstore-v2942.test.js` (memory cache hits with zero uploads after the store file is deleted, paste.rs 400 retry-once with a 2s pause, sprunge + hastebin fallthrough; chain assertion updated). The v2.9.43 suite now pins `cloud: false` in its fixture (local-store coverage unchanged).
- **Unknowns (honest):** live API behavior is mock-verified only — whether search/list/like/upload answer without an API key from Singapore, and whether upload needs review approval, only a live deploy + `_goatstore` test settles (`ZK_STORE_API_KEY` env exists if a key is required). Today's-updates uses the server's local date on `uploadDate`, matching the reference behavior.
- **Live test:** `_goatstore` → notifications + trending; `_goatstore music` → cloud results with IDs, reply `in <id>` as admin → Installed; `_goatstore -e welcome` → events; `_goatstore like <id>`; `_goatstore upload music` (admin) → store ID; `_raw music` twice → second is instant (cache), and a forced failure logs per-service statuses.

## v2.9.44 — _raw / _store: bot admin only + links that open as plain text (2026-12-19)

- **Why (admin):** ZK Zihad: "Raw file shudu admin a Jonno r Kew nah" — raw file links are for the admin only, nobody else. Raw links expose the bot's source code, so they should never be handed to members.
- **Why (links):** ZK Zihad tapped a dpaste.org raw link in Messenger and got a security-check page instead of the file. dpaste.org serves a bot-check interstitial to Messenger's in-app browser, so its "raw" links do not open as plain text there.
- **Change:** `_raw` (raw.js) and `_store` (store.js) move from role 0 to **role 2 (bot admin)** — the same level as `_guard` (framework semantics: role 2 = bot admin from `config.adminBot`, role 1 = group admin, role 0 = member; the handler refuses `needRole > role` before `onStart`). Both commands also check `role >= 2` at the top of `run()` and reply "Bot admin only." — defense in depth so no direct/internal path can list, create, or delete a raw link for a non-bot-admin. `_store del` was role ≥ 1 (group admin); it is now covered by the same bot-admin gate. Neither command has `onReply`/`onChat` paths, so there is no other entry point to gate. GoatStore browsing stays public (role 0); its install/remove/publish were already bot-admin only and are unchanged. `_help` still lists every command for everyone (v2.9.40) — members see `_raw`/`_store` in the list but running them is refused. Command configs bump to 1.1.
- **Tests:** `tests/zk-rawstore-v2942.test.js` updated — config roles asserted 2; `_raw` usage/success/not-found now run as role 2; new refusal tests: `_raw` refuses role 0, role 1, and a missing role with zero uploads; `_store` refuses role 0/1 for list, get, and delete (zero uploads, nothing stored), while role 2 lists/gets/deletes as before. Full suite green (see below).
- **Live test:** as a member, `_raw music` and `_store` → "Bot admin only."; as bot admin, `_raw music` → Raw Link box, `_store` → stored list, `_store del music` → Deleted.
- **Link fix (`scripts/cmds/assets/zkRawStore.js`):** dpaste.org is removed from the upload chain — paste.rs first, then ix.io, then 0x0.st (`ZK_PASTE_URL` override still first), all of which open directly as plain text. Every returned URL is now **fetched back and verified before it is cached or returned**: it must answer 200 with the file's own plain text (exact match after newline normalization, first-line fallback); an HTML answer (bot-check/interstitial), a non-200, or a content mismatch rejects that service and the chain falls through to the next — so a link that would show a security-check page in Messenger can never be handed out. `[ZK Raw] uploaded … verify=ok` logs the verified win. Cached dpaste.org links from before are never served again — a cache hit on a dpaste URL re-uploads through the new chain. GoatStore publish uses the same core, so published links get the same guarantee.
- **Link tests:** mock fetch now serves verify GETs (uploaded text back, text/plain) and can pin an explicit route per URL. New/updated: HTML interstitial on verify falls through paste.rs → ix.io with only the verified link cached; verify rejects 404 and content mismatch (chain lands on 0x0.st); dpaste asserted absent from the chain (`["env","paste.rs","ix.io","0x0.st"]`); a cached dpaste link is re-uploaded, never served; call counts updated for upload+verify pairs.
- **Live test (links):** as bot admin `_raw music` → tap the link in Messenger → the file opens as plain text (no security-check page); `_store` shows the verified link.

## v2.9.43 — GoatStore: public command store with safe install (2026-12-19)

- **Why:** ZK Zihad: "amr alada goatstore file banao Jate public command thake oi khane store theke file onk gula install kora hoye ja jemon file khuje sobai cmd file public thake hajer hajer file" — a separate public store where anyone can search thousands of command files and install them into the bot.
- **Command (`scripts/cmds/goatstore.js`, author ZK Zihad, aliases `gs`/`cmdstore`, role 0):** `_goatstore` shows categories with counts + featured commands + total; `_goatstore search <text>` returns numbered results (name, category, author, short desc) at 10 per page — reply a number for details (author/version/category/aliases/raw link), reply `next` for the next page; `_goatstore <number>` or a name shows details directly; `_goatstore cat <category>` browses one category; `_goatstore installed` lists store-installed commands. Install/remove/publish are **bot admin (role 2) only**. To avoid an alias collision, `_store` (v2.9.42 raw-link list) drops its `goatstore` alias and keeps `rawstore`; `_raw`/`_store` behavior is unchanged.
- **Index (`database/zk-goatstore-index.json` + core `scripts/cmds/assets/zkGoatStore.js`):** seeded with ZK Bot's own 37 original commands (name/author/version/category/desc/aliases; raw URLs resolve from the `_raw` store when published, else details show "Raw link: pending"). An optional remote index (`ZK_GOATSTORE_INDEX_URL`, JSON array or `{entries:[…]}`) merges over the local seed and caches for 1h, so the public store can grow to thousands of entries with no code change. Search is scored (exact name > prefix > alias > author > category > desc) and paged in memory.
- **Install + safety scan:** `_goatstore install <name|number>` downloads the raw file (15s timeout, 512KB cap) and scans it before anything is written: valid JavaScript (vm compile), `module.exports.config.name` required (read inside a locked-down vm sandbox — no real require/process/fs), and hard blocks on session/cookie access (`account.txt`, fbstate, `getAppState`, cookie-shaped strings), neokex references, `eval`/`Function`/`vm` execution, `child_process` shell use, exfiltration hosts (webhook.site, request bins, Discord/Telegram webhooks), `process.env` + POST combos, writes to account/config/.env/session files, long obfuscated hex runs, and npm packages outside the bot's own dependencies (the framework loader auto-installs missing packages, so unknown packages are refused up front). Blocked installs reply with the reason and write nothing. Built-in commands cannot be overwritten by the store. Passing installs write `scripts/cmds/<name>.js`, hot-load through the framework loader (`global.utils.loadScripts`, the same path `_cmd load` uses — a load failure rolls the file back), and record the install in `database/zk-goatstore-installed.json`; without a loader the file is kept and a restart is reported. `_goatstore remove <name>` unloads + deletes store-installed commands only. `_goatstore publish <command>` uploads a local command through the v2.9.42 raw-store paste chain and adds/updates its index entry. Note: `_guard` (session backup) and `_pinterest` (ffmpeg) are intentionally not publishable/installable through the store — they are built in, and the scan refuses session/shell access by design.
- **Tests:** 14 new in `tests/zk-goatstore-v2943.test.js` (config + alias reconciliation, seeded index coverage, search scoring/paging, remote merge + 1h cache, scan pass + 10 block cases + known-package pass + invalid JS/missing config, install happy path with hot-load + registry, scan-blocked install writes nothing, built-in overwrite refused, load-failure rollback, no-loader restart path, remove unload+delete, publish adds entry, command home/search/next/details/admin-gate end-to-end, session number resolution). The `_store` alias assertion in `tests/zk-rawstore-v2942.test.js` updated for the alias move.
- **Live test:** `_goatstore` → categories + featured + total; `_goatstore search music` → numbered results, reply `1` → details, reply `next` → page 2; as bot admin `_goatstore publish music` → raw link + entry updated; `_goatstore install <a published non-built-in command>` → Installed + Loaded; `_goatstore installed` → list; `_goatstore remove <name>` → Removed. Member `_goatstore install music` → "Bot admin only."

## v2.9.42 — _raw / _store: raw links for bot files (2026-12-19)

- **Why:** ZK Zihad showed pastebin-raw style file cards (goatstore.js / autolink.js with raw URLs) and asked: "ei rokom raw file banao Jate command a raw link ber Kore dey" — a command that outputs a raw link for a file.
- **Commands (new, author ZK Zihad, tree-box, English only):** `_raw <command>` (alias `rawlink`) uploads the file and replies with its raw link; `_store` (aliases `goatstore`, `rawstore`) lists stored links (name → link), `_store <command>` does the same as `_raw`, and `_store del <command>` removes a stored entry (admin, role ≥ 1; list/get stay role 0). This is the one command family allowed to show links — the raw link is the whole point; the no-links rule for search lists is unchanged.
- **Core (`scripts/cmds/assets/zkRawStore.js`):** resolves a name (`music`, `music.js`, `_music`) or an explicit path (`fb-chat-api/fca-zk/music.js`) across `scripts/cmds/`, `scripts/cmds/assets/` and `fb-chat-api/fca-zk/` (explicit paths anywhere under `scripts/`/`fb-chat-api/`). Upload chain, first success wins, 10s timeout each: `ZK_PASTE_URL` env override (POST text, URL back) → paste.rs → dpaste.org (`/raw` appended) → ix.io → 0x0.st. Links cache in `database/zk-rawstore.json` keyed by file path + SHA-256 content hash, so repeat calls are instant and an edited file gets a fresh link. `[ZK Raw]` log lines record service/cache outcomes. On Render's ephemeral disk the cache resets per deploy (links re-upload on next call).
- **Safety:** only `.js`/`.md`/`.json` under `scripts/` and `fb-chat-api/`; `account.txt`, `*.session.json`, `config.json`, `.env`, anything under `tmp/`, path traversal, files over 1MB, and cookie-shaped content (fbstate JSON / `c_user=` strings) are all refused before any upload.
- **Tests:** 11 new in `tests/zk-rawstore-v2942.test.js` (mocked paste services: resolve by name/path, blocklist + traversal, paste.rs success + hash cache + changed-file re-upload, dpaste fallback with `/raw`, ix.io→0x0.st fallthrough, all-fail error, `ZK_PASTE_URL` first, cookie-content refusal with zero uploads, `_raw` usage/success/not-found, `_store` list/get/member-delete-refused/admin-delete, configs). Live service choice is mock-verified only — if paste.rs is unreachable from Singapore, the chain falls through automatically, and `ZK_PASTE_URL` can pin a preferred endpoint without a code change.
- **Live test:** `_raw music` → Raw Link box with a paste URL; `_raw music` again → same link instantly (cache); `_store` → the stored list; `_store del music` as admin → Deleted; `_raw config` → not found/refused.

## v2.9.41 — _music speed round: audio-only 30s preview in ~3s (2026-12-19)

- **Why:** ZK Zihad: "Music file ta picture bad deo shudu audio 30sec to dey tahole speed diye Hobe 3 sec age" — drop the picture, send only the 30s audio, and make it land in ~3 seconds. The v2.9.40 flow searched sequentially (FB probe budget 12s, then iTunes 8s), downloaded cover + preview to temp files, sent two messages, and verified each with two 6s attempts — 10s+ end to end.
- **Audio-only send:** `_music` now sends ONE attachment — the 30s preview — with the one-line caption `🎵 Title - Artist`. No cover image is fetched or sent anywhere (engine fallback, command fallback, and the `-c` list collage are all gone; the list is text-only numbered names, header "Reply with the number to send the song:"). The native Messenger sticker is attempted **only** when the track carries FB/IG/catalog native ids; every other track goes straight to audio.
- **Streaming upload:** the preview streams into the Messenger upload (`fetchStream` in `scripts/cmds/assets/zkWeb.js` — body handed over at headers, byte-capped, filename/contentType hints so fca-nx types it as audio) instead of downloading to a temp file first. Route B (temp-file download + file stream, the proven v2.9.30 shape) stays as the alternate route.
- **Concurrent search + cache (`fb-chat-api/fca-zk/music.js`):** native-id sources (configured FB doc → Instagram catalog → FB text probe) and iTunes now run **concurrently** inside one 2.6s budget: a native hit wins the moment it lands, an iTunes hit waits only a 600ms grace for a native hit, iTunes itself is capped at 2.5s, and the FB/IG budgets shrink to 2.2s (live runs showed FB answers inside ~1s). The probe stops between strategies once the race decides. Results cache 10 minutes per query (empty results 60s; in-flight searches dedupe). Session-dead verdicts from the native side stay authoritative; rate limits still mark the result.
- **Fast verify:** fetch-back verification is ONE 800ms attempt (was 2 attempts × 6s + 1.5s delay). A slow history fetch resolves "unavailable" and the send ack is trusted (single-attachment sends are the proven shape); only a fast confirmed-invisible verdict resends once via the alternate route, then the caption-text floor. The LS native ack race tightens 8s → 2.5s; command caps tighten (search 3.5s, send stage 8s, watchdog 40s → 15s; adapter search 10s → 4s, sticker 25s → 12s).
- **Timing logs:** `[ZK Music] search done … searchMs=`, `send done via=… sendMs=`, and command-level `timing query="…" searchMs=… sendMs=… totalMs=… via=…` (also `search cache hit`), so the 3s target is measurable from Render logs.
- **Expected latency (common case):** catalog hit ≈ 0.5–1.4s total; iTunes ≈ search 0.4–1.2s (iTunes 0.3–0.8s + up to 0.6s native grace) + stream headers 0.1–0.3s + overlapped download/upload 0.4–0.9s + verify 0.2–0.8s ≈ **1.2–2.8s**; cache hit ≈ 0.7–1.7s. Worst bounded path (native timeout + both audio routes) ≈ 8.7s, inside the 15s watchdog. Live confirmation still needs ZK Zihad's retest judged on the `[ZK Music] timing` lines.
- **Tests:** 12 new in `tests/zk-music-v2941.test.js` (grace-window iTunes win, native hit inside grace beats iTunes, cache hit + in-flight dedupe, audio-only single send with one-line caption, invisible → streamed alternate route, single 800ms verify attempt, native-id fast path with no preview fetch, stream→file alternate route, timing log line, text-only list); audio-only expectations updated across `zk-music-v298`, `zk-music-v2930`, `zk-music-v2932` (single-attempt verify), `zk-music-v2934` (config 2.1, text-only list) and `zk-effects-music`. Music command config 2.0 → 2.1.
- **Live test:** `!music saiyara` → only the 30s audio with `🎵 Saiyaara - …` caption, ~3s; `!ms -c 3 saiyara` → text-only list, number reply → audio; judge by `[ZK Music] timing … totalMs=` in Render logs.

## v2.9.40 — Help shows the full list to everyone; avatar/effect/aniwallpaper/sticker commands removed (2026-12-19)

- **Why:** ZK Zihad's calls after the native-effect live tests: "ekhon bad deo avatar, effect, aniwallpaper, Sticker command bad deo" (drop those commands), and "help file Amon kno admin a help cmd full dey members cmd full dey nah thik Koro help file sob cmd list aste Mani admin, members sobai" (help gave admins the full list but members a reduced one — the full list must come for everyone, admin and members alike).
- **Help (`scripts/cmds/help.js`, 2.3 → 2.4):** the role filter on the command list is gone — `_help` now lists every command for every role, and `_help <command>` details were already visible to all. Execution role checks are untouched: an admin-only command still refuses a member when run (the handler's role gate reads each command's config role, which did not change). Help only lists and describes; it never grants permission. Layout unchanged (centered one-line category headers at width 28, one global column width, no blank lines).
- **Removed commands (95 → 91):** `scripts/cmds/avt.js` (`_avt`/`avatarfx`), `scripts/cmds/effect.js` (`_effect`/`fx`/`texteffect`), `scripts/cmds/aniwallpaper.js` (`_aniwallpaper`/`aniwall`/`animewallpaper`/`waifu`), `scripts/cmds/sticker.js` (`_sticker`/`stk`). The FCA engine cores stay (FCA ZK avatar/music/text-effect systems in `fb-chat-api/fca-zk/` and the nx adapter surface are untouched — only the command files went), so native sends remain available to remaining commands. The slow-command pacing set in `bot/login/zkAntiSuspend.js` drops the two removed names it carried (`aniwallpaper`, `sticker`). `_avatar` (DiceBear cartoon avatar, a different command) stays.
- **Tests:** new `tests/zk-help-v2940.test.js` (role 0 sees role-1/role-2 commands in the list, member/group-admin/bot-admin lists identical, role 0 can view an admin command's details, removed commands + aliases absent from the real registry and from help output, real role-0 list covers every loaded command with admin execution roles unchanged in config); role-filter assertions flipped in `tests/zk-box.test.js` and `tests/zk-help-v2924.test.js`; command-exclusive tests removed with their commands (`tests/zk-effect-v2938.test.js` deleted; `_avt` command tests cut from `zk-avatar-v2936`/`zk-avatar-v2939` — engine-core tests kept; sticker tests cut from `zk-api-reverify`; aniwallpaper test cut from `zk-commands-v270`; `sticker` dropped from the originals list in `zk-box`).
- **Live test:** as a member, `_help` → the full list including OWNER/admin commands and the real total; `_help guard` → details box; `_avt`, `_effect`, `_aniwallpaper`, `_sticker` → "Command not found"; a member running an admin command (e.g. `_guard`) still gets the role refusal.

## v2.9.39 — Avatar routing fix: native sends stop being discarded by verification (2026-12-19)

- **Why:** ZK Zihad live-tested `_avt anger hahah` after setting the bot profile photo and got a static-looking composite with a reply quote — "eita native effect nah, messenger effect moto oita koro". The native LS avatar send was being thrown away by its own verification and duplicated through the plain attachment fallback.
- **Root causes:** (1) fca-nx's thread-history formatter only knows MessageImage/MessageAnimatedImage/MessageVideo/MessageFile/MessageAudio; a landed native avatar send (SelfieSticker typename) comes back as `{ error: "Don't know about attachment type ..." }`, which the avatar verifier treated as invisible. (2) fca-nx's lsTask rejects when its ack extraction finds no ids at the expected step positions, even when Facebook accepted the send — the core treated that as a failed native attempt. (3) The adapter trusted any raw `sendAvatarEffect` on the engine api, and the legacy engine (which bypasses `adaptApi`) had no avatar surface at all, so `_avt` could not reach the avatar core there.
- **Fix:** the avatar verifier now counts an unknown-type attachment object as landed evidence (a bare file with no URL still does not count); when the native ack is rejected/unusable or the by-id verify is negative, the core scans thread history for the newest bot-sent message with a renderable attachment (`verify=scan-visible`) before falling back, so a landed native effect is never duplicated; routing is explicit — the raw engine implementation is trusted only on the zk engine (FCA ZK's own core), nx/legacy always run the shared ZK avatar core, and avatar sends never touch the music surface (no fbMusicId guard, no cover/audio fallback stages; chain stays native LS avatar task → verify → same animated WebP as a normal attachment → verified text effect). The legacy engine now gets the shared avatar surface attached at login (Buffer→temp-stream upload/send adapters, history verify + scan; native LS unavailable there). `[ZK Avatar]` logs now record `route engine=… core=…` and `native wire=ls-avatar verify=visible|invisible|scan-visible|unavailable`.
- **Composite:** frame delay 90ms → 100ms (~10fps, infinite loop, replace blending — pinned by test); love hearts now float upward and fade like Messenger's own avatar effect instead of bobbing in place. Canvas stays circular avatar + per-effect decorations + text bubble.
- **Tests:** 11 new in `tests/zk-avatar-v2939.test.js` (nx routing ignores a foreign raw sendAvatarEffect and never calls the music surface, zk routing trusts FCA ZK's core, `_avt` command routing, unknown-type verify, history scan hit/miss, ack-rejection → scan-visible with no duplicate fallback, verify-false → scan hit, scan-miss → WebP attachment fallback, session-dead no-scan/no-fallback, 12-frame/100ms/loop animation structure, legacy surface end-to-end).
- **Live test:** `_avt anger hahah`, `_avt love` — judge by `[ZK Avatar] route … core=shared` + `native wire=ls-avatar verify=visible` (or `scan-visible`) in Render logs and the animated effect in chat; a `verify=invisible` followed by `attachment ack` means the native shape itself was refused server-side and needs a wire capture.

## v2.9.38 — _effect text-effects command returns (2026-12-19)

- **Why:** ZK Zihad showed reference screenshots of Messenger's text effects (hearts bubble, giftwrap, celebration, fire) and said effects do not work for him — the engine power-ups existed (verified ids love=1, giftwrap=2, celebration=3, fire=4), but there was no command to reach them since `_effect` was removed in v2.9.9. The command returns as original ZK code (author ZK Zihad) on the native FCA ZK systems completed in v2.9.37.
- **Command (`scripts/cmds/effect.js`, new; aliases `fx`, `texteffect`; countDown 3, role 0):** `_effect` lists all ten effects in the ZK tree-box style (the four verified power-ups first, then magic and the five seasonal candidates that degrade to a verified effect when Facebook rejects them). Replying with a number (or an effect name) prompts "Send the text" — the same user's next message in that chat gets the effect through a 60-second author-locked session (replying to the prompt works too; `cancel` stops it; a fresh command call abandons it). `_effect <name> <text>` (or `<number>`) sends directly; `_effect <name>` alone goes straight to the text prompt. Names resolve through the shared catalog aliases (giftwrap, confetti, sparkles, flame, hearts, …); unknown names answer with the valid list; text is capped at 1000 characters.
- **Native send + verification:** sends carry `effect` + `text_effect_id(s)` through `message.reply`, which the engine adapters normalize on every engine (nx power-up names, zk LS `text_effect_id` + captured power-up pair from v2.9.37, legacy Mercury fields). Every send is fetch-back verified against thread history (2 attempts; an unavailable history trusts the ack); a confirmed-invisible send or a non-session send failure falls back to plain text plus the short line "Effect did not show — sent as plain text.", so the command never ends silent and a bare ✅-only outcome stays impossible. Auth/checkpoint/rate-limit failures never fall back (session/busy lines instead). `[ZK Effect]` log lines record effect, id, verify verdict and fallback path. On nx, magic has no power-up equivalent and sends plain (engine honesty, unchanged); on zk it rides candidate id 5 with the celebration fallback.
- **Session safety:** the pending-text session is keyed by thread+author, so another user's message can never consume it; onChat and onReply dedupe on the message id + session id so a reply-to-prompt cannot double-send; an expired plain message stays silent (it is just chat again), while an expired prompt reply answers "Effect session expired — send _effect again."
- **Tests:** 28 new in `tests/zk-effect-v2938.test.js` (config/aliases, catalog order + verified ids, number/name/alias resolution, arg parsing, list registration, direct sends for all four verified effects + magic, unknown-effect box, prompt session creation, full reply-number flow, invalid/expired/author-locked replies, onChat other-user/expiry/command-abandon/cancel/dedupe, prompt-reply path, verify verdicts, invisible/network fallbacks, auth + rate-limit no-fallback, overlong text). Command count 94 → 95.
- **Live test:** `_effect` → reply `1` → send `Hlw` (hearts bubble); `_effect fire Hlw`; `_fx giftwrap hello`; judge native rendering in chat and the `[ZK Effect] send ok … verify=` lines in Render logs.

## v2.9.37 — FCA ZK native completeness: Lightspeed transport + native send/action wires (2026-12-19)

- **Why:** ZK Zihad's direction — "Fca native gula thik Koro": the native systems must live in FCA ZK itself so commands go native on his own engine, not only through fca-nx. Audit found the zk engine had no Lightspeed transport at all: music native attempts silently degraded to a `/send_message2` sticker_id send, avatar effects rode an unverified MQTT payload, text effects and stickers used legacy wires, reactions/unsend were Mercury-HTTP only, and `getThreadHistory` was a stub — so fetch-back verification could not run on zk. This round closes every one of those gaps.
- **Lightspeed transport (`fb-chat-api/fca-zk/mqtt.js`):** `publishLsTask()` publishes the `/ls_req` envelope (`app_id 2220391788200892`, JSON payload `{tasks, epoch_id, version_id}`, incrementing `request_id`, `type 3`, qos 1) and routes `/ls_resp` acks by `request_id` (new `/ls_resp` subscription). Ack extraction follows the public step shapes (`send_message_mqtt` thread/message ids at `step[1][2][2][1][2]/[3]` with an optimistic-message walk fallback, reaction mid, unsend replacement body, generic ack for id-less tasks); an ack with nothing usable rejects `LS_TASK_REJECTED` so callers fall back, a missing ack rejects `LS_ACK_TIMEOUT`, and stop/teardown rejects every pending task. Task ids are reassigned incrementally (a fixed id across attempts risks server dedupe). `publishLsSignal()` covers the type-4 fire-and-forget envelope (typing). LS payloads are never logged.
- **Native send (`fb-chat-api/fca-zk/send.js`):** `sendMessage` now tries the label-46 `SendMessageTask` first — send_type 1 text, 2 sticker (`sticker_id`), 3 media (`attachment_fbids`, incl. pre-uploaded `attachmentFbid`), `text_effect_id` + captured power-up pair merged into `metadata_dataclass` for verified effects 1–4 (unverified candidates keep the id only), `mention_data`, `reply_metadata`, `hot_emoji_size`, `location_data`, `mark_thread_read` from `autoMarkRead`. URL shares stay on the legacy path (the LS payload has no share field). An LS rejection/timeout falls back to `/send_message2` reusing the same otid (server dedupe); auth/checkpoint/rate-limit verdicts never fall back. Typing sends the native type-4 label-3 signal (`thread_key`, `is_group_thread`, `thread_type`) with the legacy `/thread_typing` + HTTP fallbacks behind it.
- **Native actions (`fb-chat-api/fca-zk/actions.js`):** reactions ride LS label 29 (`thread_key` from the caller's threadID or the sender's last thread, `actor_id`, `reaction_style`, `send_attribution 65537`, queue `reaction:<mid>`); `unsendMessage` now declares `(messageID, threadID, callback)` so the zkEngine adapter routes the threadID, and rides LS label 33 (`thread_key`), returning the replacement body when the ack carries one; `markAsRead` publishes the native `/mark_thread` receipt. All three fall back to their Mercury forms on network-class LS failures and never on auth/checkpoint/rate-limit.
- **Thread history + verification (`graphql.js`, `info.js`, `index.js`):** `getThreadHistory` is real on zk — a generic `postBatch` graphqlbatch helper plus the long-lived `message_thread` doc (`1498317363570230`, env-overridable via `ZK_THREAD_HISTORY_DOC_ID`) formatted into GoatBot messages (photo/animated/video/audio/file/sticker/share attachments, mentions, thread-name/icon/subscribe/unsubscribe events; tolerant of odd nodes). The music and avatar cores now receive the real `lsTask` transport and history-backed `verifySent` verifiers on the zk engine (previously both were null there), and `api.lsTask` / `api.zkVerifySent` / `api.zkVerifyAvatarSent` are exposed for adapter parity.
- **Readiness:** login/listen markers unchanged and re-verified offline (dtsg `me` class, getSeqID batch, ws-open/connack, `/t_ms` healthy, token refresh) — the existing fca-zk suites pass alongside the new one. Live-risk items for the zk flip stay: LS ack shapes are protocol-fact reconstructions (mocked, not live-captured), the history doc can rotate (env override ready), and native rendering (music vinyl, avatar send_type 9) is confirmed only by a live test judged on `[ZK Music]` / `[ZK Avatar]` verify log lines. The flip still waits for a stable session + ZK Zihad's go at flip time; nx remains live.
- **Tests:** 27 new in `tests/fca-zk-native-v2937.test.js` (ack extraction fixed-positions/walk/rejection/reaction/unsend/generic, `/ls_resp` subscription + envelope + request/task id discipline, rejection/timeout/stop rejection, type-4 signal envelope, LS payload shapes for sticker/media/text/effect power-up/mentions/reply/emoji/location/url-refusal, LS success + same-otid fallback + auth no-fallback, typing signal, label-29/33 action wires + Mercury fallbacks, `/mark_thread` + fallback, history formatting + unavailable-doc error, end-to-end zk login: ready chain, native sticker, effect power-up, music native + history verify, reaction/unsend/typing/read wires, adapter unsend threadID routing + `zkVerifySent`).

## v2.9.36 — Native avatar effects rebuilt in FCA ZK + _avt command (2026-12-19)

- **Why:** avatar effects were removed in v2.9.7 because they rendered a silhouette — the bot account had no profile picture and the old path composited Facebook's default placeholder. ZK Zihad's native-systems direction ("Age fca native gula system banao") brings them back as a proper FCA ZK system with the root cause fixed, not as an `_effect` add-on (the effect command stays removed).
- **Protocol findings (public sources, facts only):** there is no numeric avatar wire id — the 1000–1003 ids in some FCA forks are unverified and never animated. A real Messenger avatar effect is an animated transparent WebP composited on the sending device (sender avatar + decorations + text bubble, empty body); receiving clients only play the attachment and do **not** composite the sender's current profile pic themselves. The send is a Lightspeed label-46 task (mautrix-meta `SendMessageTask` shape) with the community-captured avatar pair `send_type 9` / `source 65556`, string `attachment_fbids`, `sync_group 1`, empty text (full text only when the bubble truncated). mautrix-meta's published `SendType` enum (1/2/3/5/7) and `ThreadSourceType` list do not include 9/65556, so the pair stays captured-but-unpublished: the send tries it first, fetch-back verifies, and falls back to a normal attachment send, then a verified text effect. Received-side, mautrix-meta's `AttachmentType` carries a dedicated `SelfieSticker` value (10), consistent with avatar sends landing as their own attachment kind.
- **FCA ZK core (`fb-chat-api/fca-zk/avatarEffect.js`, new):** `api.sendAvatarEffect(effect, threadID, opts)` + `api.listAvatarEffects()` on every engine (FCA ZK native; shared core on nx/legacy via `fb-chat-api/zkEngine.js`). Effects: love, anger, laugh, cry (aliases incl. `avatar_love` and 1000–1003 names resolve here, not in generic sends). The bot profile picture is fetched via `getUserInfo`; a missing picture **or Facebook's default silhouette** (generated `graph.facebook.com/<id>/picture` URLs are fetched and checked, never trusted; the flat two-tone silhouette is detected in the bytes) rejects with `ZK_AVATAR_NO_PIC` and a clear English message — a silhouette is never sent. Compositing renders 12 canvas frames (circular avatar, per-effect animated decorations, style-colored text bubble; long text grows the canvas to 400×820 and truncates with the full text riding as the body), encodes frames with sharp and wraps them in an original RIFF VP8X/ANIM/ANMF muxer. Native send: LS avatar task on nx (`api.lsTask`), FCA ZK MQTT avatar payload (`sender.sendAvatarAttachment`, send_type 9 / source 65556) on zk; fetch-back verified (`zkVerifyAvatarSent` requires a renderable attachment in thread history). Fallbacks: the same WebP as a normal attachment, then the verified text effect (love→LOVE, anger→FIRE, laugh/cry→CELEBRATION). Auth/checkpoint/rate-limit failures never fall back. `[ZK Avatar]` log lines cover pic source, composite size, upload kind, wire and verify verdicts; picture URLs are never logged. ZK sender uploads now sniff Buffer magic bytes so a bare WebP buffer uploads as an image, not a generic file.
- **`_avt` command (`scripts/cmds/avt.js`, new, alias `avatarfx`, author ZK Zihad):** `_avt` lists the four effects in the ZK tree-box style and a number reply sends the chosen one; `_avt <effect> [text]` (or `_avt <number> [text]`) sends directly. No profile picture answers "Bot account has no profile picture. Set a profile photo on the bot account, then try again." Generic `avatar_*` names in `sendMessage` still send plain (v2.9.7 behavior preserved; `_effect` is not re-added).
- **Live-test requirement:** the bot account ("Zihad Bot") must have a real profile photo set by ZK Zihad before `_avt` can succeed; with a photo set, test `_avt`, `_avt love`, `_avt laugh hello` and judge by the `[ZK Avatar] native verify=` log lines. Native send_type 9 rendering is live-unverified until that test — the verified fallbacks guarantee a visible result either way.
- **Tests:** 24 new in `tests/zk-avatar-v2936.test.js` (catalog/aliases, LS payload + task shape, muxer structure + decodability, long-text truncation, silhouette detection incl. B&W-gradient negative, no-pic and silhouette rejections with nothing sent, native verified chain, verify-false → attachment → text-effect fallback order, session-dead no-fallback, ZK MQTT avatar payload, WebP Buffer sniffing, nx adapter surface + avatar verifier, `_avt` list/reply/invalid/expired/direct/no-pic flows).

## v2.9.35 — _music: Instagram catalog search + FB probe discovery round 2 (2026-12-19)

- **Why:** ZK Zihad rejected the cover+preview fallback ("Hoye nah picture dey kno… native a fca thaka lage system") — the native sticker needs a real catalog id, and the v2.9.32 FB probe returned `tracks=0` live. This round researched Facebook's real music-search wire deeply before touching code.
- **Research verdict (public sources only):** Facebook's music catalog search is **mobile-app-only** (Messenger music stickers, profile music and story music all live in the apps; facebook.com/messenger.com have no music picker), and **no Messenger music-search doc_id is published anywhere clean** — mautrix-meta's GraphQL package (Comet/MW/IGD docs), fca-nx docs, and Comet query-name searches (`CometMusicSearch`, `MessengerMusicSearch`, …) all come up empty. Meta's GraphQL is persisted-query only and doc_ids rotate roughly monthly, so even a found id would rot; a capture (the v2.9.33 path, or a doc_id dropped into `ZK_MUSIC_SEARCH_DOC_ID`) remains the only durable FB-side route. The malicious neokex-lineage FCAs (neokex-fca, tahakhan-fca — flagged cookie-exfiltration malware) were excluded from research entirely.
- **Instagram catalog search (new, `fb-chat-api/fca-zk/music.js`):** the one documented catalog-search wire in Meta's stack is Instagram's private music API — `music/search/`, `music/audio_global_search/`, `music/search_v2/` on i.instagram.com (instagrapi's `search_music`, instagram-private-api's `MusicRepository`, WIMN's measured chain). Tracks carry `audio_asset_id`, `audio_cluster_id`, `is_eligible_for_vinyl_sticker`, cover, duration and a preview URL — the same Alacorn catalog fields a received Messenger music sticker carries, so an IG `audio_asset_id` is the best public candidate for the native LS sticker send (the send chain already tries the audio-asset id, fetch-back verified). Auth is an IG session (`Authorization: Bearer IGT:2:` + base64 `{ds_user_id, sessionid}` + IG Android UA); a Facebook cookie cannot mint one, so the strategy runs only when the operator sets `ZK_IG_SESSIONID` (ds_user_id is derived from the sessionid; `ZK_IG_DS_USER_ID` / `ZK_IG_APP_ID` / `ZK_IG_USER_AGENT` override). Search order is now: configured FB doc/capture → Instagram catalog → FB text probe → iTunes. IG failures (including `login_required`) fall through and never mask the FB session.
- **FB probe discovery round 2:** three more bounded strategies (`search` with `search_type: MUSIC`, `viewer.audio_search`, `typeahead_search` with `type: MUSIC`) join the probe inside a 12s budget. Zero-track answers now log a sanitized response shape (`shape=data.music_search:null` — key paths only, never values) and failures log 200 chars of GraphQL error text, so one live run either finds tracks or shows Facebook's own "Did you mean" field suggestion.
- **Honest limits:** whether an IG `audio_asset_id` renders as the native vinyl sticker in Messenger is **unverified live** — it is plausible (shared Meta catalog) but only a live `!music` test with `ZK_IG_SESSIONID` set can confirm it (`[ZK Music] ig-search … tracks=` then `native … verify=` log lines). Without an IG session configured, behavior is unchanged from v2.9.34 plus the discovery logging. The v2.9.33 capture path stays the zero-config route to native stickers.
- **Tests:** 14 new in `tests/zk-music-v2935.test.js` (IG config/ds_user_id derivation, IGT:2 auth payload, catalog extraction with dedupe + id-less skip, `music/search` wire params + auth header, empty→`audio_global_search` POST chain, `login_required` chain stop, unconfigured→no request, IG-hit-before-FB-probe, IG-failure→FB fallthrough, IG track native LS send with the audio-asset id, discovery strategies + MUSIC variables, shape sanitization, zero-track shape log, "Did you mean" FAIL log); strategy-list expectations updated in `tests/zk-music-v2932.test.js`.

## v2.9.34 — _music flow rebuilt to the classic music-sticker shape (2026-12-19)

- **Why:** the user shared a reference music command (Neoaz's) and asked for that exact flow. Re-implemented in original ZK code (author ZK Zihad) on our own engine — nothing copied; the reference only defined the behavior.
- **Direct mode:** `_music <song>` (aliases `musicsticker`, `ms`) searches and sends the best match straight away — ⏳ react while working, ✅ on success, ❌ plus an error reply on failure. Search stays catalog-first → Facebook probe → iTunes, and the send still goes through the fetch-back-verified native LS chain with the split cover+preview fallback, so a bare ✅-only outcome stays impossible.
- **List mode:** `_music -c <count> <song>` (also `--count` / `count`, clamped 1–10, default 5) replies "Reply with the number to send the music sticker:" with `Title - Artist (m:ss)` lines and ONE numbered cover collage attached (zkCollage — mixed multi-attachment sends rendered nothing live in v2.9.30; a single collage image is proven, with raw-thumbs then text-only fallbacks inside zkCollage). The reply session is registered on every message the send produced; a number reply unsends the list and sends that track; any other reply gets "Invalid choice".
- **Exact texts:** rate limiting now answers "Facebook is rate limiting music search right now, please try again in a few minutes." (both when search throws `RATE_LIMITED` and when it returns rate-limited with no tracks); no results answers `No song found for "<query>"`; no query uses the framework SyntaxError. `countDown` is 10, config version 2.0, and a `langs.en` block carries the same strings for getLang callers.
- **Tests:** 11 new in `tests/zk-music-v2934.test.js` (config/aliases/countDown, count-flag parsing forms + clamp, track-line format, direct send ⏳→✅, send failure ❌ + error reply, SyntaxError on empty query, no-result text, rate-limit busy text via throw and via flag, collage list registration on all message IDs, `-c` end-to-end with list unsend on choice, "Invalid choice" for out-of-range/non-numeric/zero replies); list expectations updated in `tests/zk-effects-music.test.js`.

## v2.9.33 — _music capture round: native stickers captured + re-shared from a local catalog (2026-12-19)

- **Why:** the v2.9.32 FB catalog-search probe returned `tracks=0` live and the user confirmed the native sticker still does not happen ("Hoye nah native moto"). Native music ids cannot be searched (no public doc_id), but every native music sticker anyone sends in a chat the bot can see already carries the ids a re-share needs (`media_content_fbid` / `audio_asset_id` / attachment fbid — the mautrix-meta `MessageContentMusicSticker` shape). So the bot now learns them from traffic instead of search.
- **Capture (`scripts/cmds/assets/zkMusicCatalog.js`, new):** the music command's `onAnyEvent` inspects every incoming message's attachments (no whitelist/role gate on that path, bot's own messages skipped, per-message dedupe). A detected music sticker is stored in `database/zk-music-catalog.json` keyed by normalized title+artist: split ids, attachment fbid, title/artist, cover/preview URLs, duration, seen count and threads. Repeat sightings merge and fill missing ids. The verbose full-structure `[ZK MusicCap]` log is gated behind `ZK_MUSIC_CAPTURE=1` (like the old bump capture) and redacts any cookie/session-shaped keys; one compact "cataloged" line always prints so catalog growth is visible. Music-ish attachments without a re-shareable id are logged (capture on) but not stored.
- **Catalog-first `_music`:** search checks the catalog before any network call. Direct send with a strong fuzzy match (score ≥85, edit-distance tolerant — "saiyara" matches "Saiyaara") skips the network entirely; list mode (`-c`) leads with catalog hits and fills from FB/iTunes, deduped; a network failure falls back to catalog hits instead of erroring. List source label shows "ZK Music Catalog".
- **Native re-share:** catalog tracks send MEDIA-first — LS send_type 3 with `attachment_fbids=[attachment fbid]` (falling back to the media-content id), then the sticker shapes (send_type 2, media id then audio id), each fetch-back verified (v2.9.30); a confirmed-invisible attempt falls to the next shape and finally the visible cover+preview fallback, so `_music` still never ends silent. Engine tracks now carry `attachmentFbid` (`fb-chat-api/fca-zk/music.js`); non-catalog attempt order is unchanged.
- **Honest limits:** the catalog starts empty — a song becomes native-sendable only after someone sends its native sticker in a chat the bot is in (the user test: send the sticker from the Messenger app once, then `_music <song>`). On Render's ephemeral disk the catalog file resets on redeploy (it survives restarts within one instance life; VPS/Docker-volume hosts keep it). Native rendering of a re-share is confirmed only by the live user test + `[ZK Music] native-media verify=` log lines.
- **Tests:** 16 new in `tests/zk-music-capture-v2933.test.js` (extraction from mautrix/XMA shapes, photo ignored, id-less music flagged, catalog persist/merge/fuzzy incl. near-spelling, capture dedupe + own-message skip + gated redacted structure log, command `onAnyEvent` capture, catalog MEDIA-first wire with attachment fbid, non-catalog order unchanged, catalog-first direct/list/failure search paths).

## v2.9.32 — _music: real FB catalog search probe + split-id native sticker wire (2026-12-19)

- **Why:** ZK Zihad wants the real Messenger music sticker (the in-app Music picker card), not the cover+preview fallback. The native send chain existed but had no Facebook catalog search to obtain valid music ids, so every track came from iTunes and took the fallback.
- **Research (2026-12-19):** no public Messenger music-search GraphQL doc_id exists (mautrix-meta, fca forks and Meta's Instagram Audio API docs publish asset fields, not a Messenger catalog-search document). What public sources do pin down: a received music sticker's content carries **both** `media_content_fbid` and `audio_asset_id` plus `audio_track { web_30s_preview_download_url, title, display_artist }` (mautrix-meta `MessageContentMusicSticker`), and catalog tracks carry `is_eligible_for_vinyl_sticker`. The implementation is built on those facts; all code is original.
- **FB catalog search (bounded multi-strategy probe):** `searchMusic` now tries, in order and inside one 9s budget: a persisted doc when `ZK_MUSIC_SEARCH_DOC_ID` is set, then non-persisted query texts (`music_search`, `viewer.music_search`, `audio_search`) selecting the public asset fields. Each strategy is logged (`[ZK Music] fb-search strategy=… tracks=…/FAIL class=…`); the first with tracks wins. Session-dead verdicts stop the probe and propagate; a rate limit stops FB attempts and marks the result; otherwise the iTunes fallback runs as before. `ZK_MUSIC_SEARCH_QUERY` / `ZK_MUSIC_SEARCH_FRIENDLY_NAME` override the text strategies when a real capture becomes available.
- **Split-id native wire:** tracks now carry `audioAssetId` and `mediaContentFbid` separately (nested `audio_track` results flatten too). Native LS attempts try the media-content id before the audio-asset id, sticker shape (send_type 2) before media shape (send_type 3), deduped — each still fetch-back verified (v2.9.30), so a confirmed-invisible attempt falls to the next shape and finally the visible cover+preview fallback.
- **Honest limit:** native vinyl rendering can only be confirmed by a live user test — the probe strategies are best-effort until a strategy logs `tracks>0` on the live server (the `[ZK Music]` lines will show exactly which). If every strategy misses, `_music` keeps delivering cover + 30s preview.
- **Tests:** 12 new in `tests/zk-music-v2932.test.js` (strategy construction + env override, doc-first hit with split ids, strategy walk with nested `audio_track` extraction, rate-limit stop, session-dead propagation, all-empty → iTunes, LS attempt order/dedupe, native media-id-first send, invisible media-id → audio-id fallthrough).

## v2.9.31 — Help: no blank lines, one-line category headers (2026-12-19)

- **Why:** the live `_help` screenshot showed blank-looking spacer lines between categories. The dash-heavy 34-char category headers wrap in Messenger (box-drawing dashes render wider than letters), spilling their right-hand dashes onto a second visual line under every category. ZK Zihad asked for the empty lines gone and the header as one merged line.
- **One continuous header line:** category headers are now 28 chars (`HEADER_WIDTH`) — dashes + centered label + dashes merged with no gaps (e.g. `├───────── INFO ⬡ ──────────`) — narrow enough to stay on a single visual line in the chat bubble, and command rows follow immediately underneath.
- **No blank lines:** the help list is joined with an explicit empty-line filter, so the output can never contain a blank/spacer line. Centered labels, the uniform two-column width, tree borders, the total line, one-message output, role filtering and `_help <command>` details are unchanged. Help config version 2.2 → 2.3, author ZK Zihad.
- **Tests:** 3 new in `tests/zk-help-v2931.test.js` (continuous centered header shape incl. exact INFO sample, no blank lines + header touches its rows, real command set: no blanks + continuous headers + uniform columns); `tests/zk-help-v2929.test.js` header-width expectations updated to 28.

## v2.9.30 — _music silent-failure fix: verify-after-send + split fallback (2026-12-19)

- **Why:** live `_music saiyara` (09:45 +06) showed only the ✅ reaction — upload 2/2 ok, MQTT send acked in 6.2s, and nothing visible in chat. The send took the engine fallback path (iTunes track, no Facebook music id): cover + 30s preview went out as **two mixed attachments in one MQTT send**, which acked but never rendered. An ack is not visibility, and no stage logged anything, so the failure was silent and undiagnosable.
- **Fetch-back verification everywhere:** new `verifySent` hook in the ZK music core (`fb-chat-api/fca-zk/music.js`), wired in `fb-chat-api/zkEngine.js` to `getThreadHistory` (also exposed as `api.zkVerifySent`): after every send stage the bot fetches the thread back and confirms its message exists with a renderable attachment (2 attempts, 1.5s apart). Native LS sticker/media tasks and the sender-sticker path only end the chain on a verified message; a confirmed-invisible ack (`ZK_NOT_VISIBLE`) falls through to the next shape and finally the visible fallback. When history is unavailable the native LS ack (real messageID from the task ack) is still trusted at engine level, but the command layer re-verifies and runs its visible path for any unconfirmed engine-fallback result.
- **Split fallback sends:** cover+caption and preview audio now go as separate single-attachment messages (engine and command level) — the proven shape (photo sends and audio sends each work alone; the mixed pair did not). If attachments are confirmed invisible, a plain caption text goes out as the guaranteed-visible floor; total failure still ends in the English error box, never a bare ✅.
- **Stage logging:** `[ZK Music]` lines for search results/source, chosen track (fbMusicId yes/no), native ack + verify verdicts, fallback downloads/sends, and final via — the next failure will be diagnosable from logs alone.
- **Watchdog:** visible-reply watchdog 15s → 40s so verify+fallback stages cannot be cut off mid-flight (the ⏳ reaction covers the wait).
- **English-only:** engine fallback caption's preview line is now English ("tap the audio to listen").
- **Tests:** 9 new in `tests/zk-music-v2930.test.js` (native verify-ok ends chain, verify-fail falls to split fallback, verify-unavailable trusts native ack, invisible fallback parts reported, command-level invisible-engine → split path, verified native sends nothing extra, invisible attachments → caption floor, verifier verdict mapping); split-send expectations updated in `tests/zk-music-v298.test.js`.

## v2.9.29 — Help polish: centered headers, uniform columns (2026-12-19)

- **Why:** in the live `_help` screenshot the category headers (INFO/MEDIA/OTHER…) sat at the left edge and the two columns were padded per category, so the right column started at a different position in every category — a ragged, uneven look. ZK Zihad asked for the headers in the middle and both sides even.
- **Centered category headers:** new `formatCategoryHeader` in `scripts/cmds/help.js` centers the `CATEGORY ⬡` label in the 34-char box width with dashes on both sides filling the line (e.g. `├──────────── INFO ⬡ ─────────────`); left/right dash counts differ by at most one.
- **One global column width:** new `computeColumnWidth` takes the longest command name overall + 2 (currently `antichangeinfobox` → 19), capped so paired lines stay inside the 34-char width. Every category pads its left column to that same width, so the right column starts at the same position in every category. The existing long-name swap (longer name moves left) and split-to-single-lines fallbacks still keep every line ≤34 chars.
- Tree borders, the total line, one-message output, role filtering and `_help <command>` details are unchanged; help config version 2.1 → 2.2, author ZK Zihad.
- **Tests:** 5 new in `tests/zk-help-v2929.test.js` (header centering incl. exact INFO sample, column-width computation + cap, shared-width padding, right-column position identical across categories, real command set: centered headers + uniform columns + all commands present); `tests/zk-help-v2924.test.js` header expectations updated for the centered format.

## v2.9.28 — Anti-suspension hardening round (2026-12-19)

- **Why:** the bot account was suspended overnight (2026-12-19 morning) after two days of checkpoint churn. The triggers code can influence are login frequency, fingerprint mismatch and burst behaviour; datacenter-IP reputation and account trust are outside code control and remain residual risks.
- **Warm-session persistence (`account.session.json`):** refreshed appState is now also written (atomic, mode 0600, gitignored) to `account.session.json` next to `account.txt`, and a valid session file newer than `account.txt` wins on boot — restarts reuse the warm session instead of cold-logging-in from the exported cookie. A dead/invalid session file falls back to the previous backup/account rules; operator token/credential/Netscape formats still always win. A runtime persister (30m ±20% jitter, healthy-listen only, change-only via one-way fingerprint) captures Set-Cookie rotations (xs/fr) on every engine, so the warm session is what a restart reuses. Cookie values are never logged.
- **Login minimization:** recovery cap tightened **4 → 2 full logins per rolling hour**; the cap is seeded from the persisted login history so restart loops cannot reset the budget. Every full login (boot/relogin/credential) is recorded in the session file and boot logs `[ZK LoginGuard] logins last 24h: N, last hour: M (cap 2/hour)`. Credential fallback remains auth-refusal-only, one attempt per cycle, with its existing checkpoint/wrong-password pauses. Checkpoint → 12h quiet mode and truthful /uptime classes unchanged (verified).
- **One fingerprint:** new `bot/login/zkFingerprint.js` owns the single desktop Chrome 131 UA + en-US headers. The old Android config UA (nx path) vs desktop UA (FCA ZK) mismatch is gone: engine option mappers force the canonical UA on both engines, config.json carries it, cookie pre-check/credential/mbasic-www/token paths use it, and FCA ZK HTTP adds `Accept-Language: en-US`. Mobile-surface probes (mbasic/m.facebook dtsg extraction) keep a mobile UA — a desktop UA on a mobile host is itself an impossible shape. No UA rotation anywhere.
- **Send pacing:** new `bot/login/zkSendPacing.js` at the engine send choke point — ≥800ms between send starts per thread, ~20 sends/minute globally (token bucket, burst 5), FIFO queueing. A lone reply still sends immediately, so fast commands stay fast; only bursts are shaped. Slow commands fire the typing indicator before the send (best-effort). Config: `antiSuspend.sendPacing {enabled, perThreadMs, perMinute, burst}`.
- **MQTT reconnect:** re-listen ladder (30s→2m→5m→15m cap, escalate after 5) now carries ±20% jitter; single-connection serialization in the engine adapter and single pending re-listen timer verified — no tight reconnect loop.
- **Tests:** 14 new in `tests/zk-antisuspend-v2928.test.js` (session preference/fallback, history persistence + 24h pruning, 2/hour cap + restart seeding, pacing gap/bucket/disabled, UA consistency across fingerprint/FCA ZK/engine/config, gitignore coverage). Full suite pass (see below).
- **Honest residual risks:** Facebook can still checkpoint or suspend the account. A datacenter IP (Render Singapore) is scored harder than a residential one, a young/low-trust bot account has little margin, and deploys still cost one login handshake each. This round removes the self-inflicted triggers (login churn, UA mismatch, send bursts); it cannot remove the IP/account-trust ones. Deploy discipline (bundle fixes, ≤1–2 deploys/day) remains part of the defence.

## v2.9.27 — Fast-video round 3: SG zero-candidate fix (2026-12-18)

- **Why:** live on Singapore, a video again took ~7 minutes. The fast path logged `[ZK FastVideo] suk3mW0tDPA resolved=0 candidates probed=0 resolveMs=12201` — the 12s resolve deadline fired while every resolver was still in flight — then fell into the 7-way legacy race (6m27s, watchdog event-loop blocks of 28s/19s/22s/21s, RSS 401MB). Root cause: on the 0.5-CPU host, seven concurrent resolvers (yt-dlp EJS subprocess, Innertube player evaluation, ytdl client-set retries with sleeps, unbounded Innertube client attempts) starved each other's timers; slow-but-alive Piped/Invidious resolves crossed the deadline and were discarded, silently.
- **Resolver logging:** every resolver now logs its outcome as it settles (`resolver piped ok candidates=3 ms=8540`, `resolver innertube client=VISIONOS FAIL ms=10909 reason=network timeout`), Piped/Invidious log per-instance results with stream counts, and a resolve summary names every failure. The SG failure was undiagnosable because it was silent.
- **Deadline rework:** soft resolve deadline 12s → 20s; when it hits with **zero** candidates, resolving continues until every resolver settles (35s hard cap) and finishes the moment the first post-deadline candidate lands. Piped/Invidious stream each instance's candidates to the probe queue as that instance answers (no more waiting for all instances). Innertube client attempts are individually bounded (9s), the ytdl resolver's whole client-set walk is bounded (10s), Cobalt's fast resolve clock is 15s.
- **Candidate guarantees:** Piped/Invidious pair pickers gained relaxed passes (opus-only audio, non-avc mp4, unparseable quality labels no longer zero out a source; the mux re-encodes non-AAC audio). Invidious candidates always include the `/latest_version` itag-18 single whenever the instance returned any formats. Innertube fast candidates fall back to the legacy picker's candidates if the fast picker yields nothing.
- **Probe is no longer a hard gate:** when every probe fails, downloads are still attempted by resolver priority (Piped → Invidious → Cobalt → Innertube → yt-dlp → ytdl → API) with collapse disabled and a 120s deadline, instead of giving up to the legacy race.
- **Best-effort chain replaces the race after zero candidates:** one source at a time (Piped cmf pair → Invidious → Cobalt → Innertube → yt-dlp), 12s resolves, streaming parallel downloads, every step logged; the sequential fallback remains the last resort. The 7-way race still runs when the fast path resolved candidates but downloads failed.
- **Legacy unblocking:** Innertube clients are now cached per client type (previously only VISIONOS was cached; every ANDROID_VR/MWEB/ANDROID resolve re-ran `Innertube.create`'s player evaluation). Shortlist deciphers run sequentially with event-loop yields. yt-dlp downloads, races and format dumps all run through the heavy-job queue so EJS solving never stacks with an ffmpeg mux or collage render.
- **Verification:** VM live — the SG-failing video `suk3mW0tDPA` resolved 9 candidates (resolve 20.9s under VM contention; the old 12s deadline would have zeroed it) and downloaded via Piped 360p pair in 37.2s total on throttled VM egress; best-effort chain alone delivered the same video via Piped 480p in 23.8s. Tests: 598/598 pass (9 new in `tests/zk-fastvideo-v2927.test.js`: SG simulation with yt-dlp/Innertube dead, deadline extension, relaxed pickers, probe-gate bypass, best-effort wiring, race-skip).

## v2.9.26 — Bump removed (user request) (2026-12-18)

- The `_bump` command is removed at ZK Zihad's request (native bump never rendered live — the best-evidence LS wire was acked but stored no bump marker, `nativeVerified=false`). Deleted: `scripts/cmds/bump.js`, `fb-chat-api/src/zkBump.js` (LS bump wire builder + `ZK_BUMP_CAPTURE` wire-capture logging), and the three bump test files. Engine cleanup: `api.bumpMessage` adapter and the incoming-bump capture hook removed from `zkEngine.js`; FCA ZK `bumpMessage` + `msg.bump` payload carriers removed from `fca-zk/send.js`/`index.js`; `bump` dropped from the fast-command list in `zkAntiSuspend.js`; README command/file rows removed. Help totals are dynamic (93 commands now load). The `ZK_BUMP_CAPTURE` Render env var is now inert and can be deleted.

## v2.9.24 — Compact two-column help list (2026-12-18)

- `_help` now shows two commands per line under each category in a short tree box (`╭─「 ZK Bot Help 」` … `╰─ Total: N commands`), replacing the long one-command-per-line list and its multi-message chunking. The left column is padded to the category's longest command name + 2 spaces; lines are capped at 34 characters for mobile (a too-wide pair swaps the longer name left, and only splits to single lines if it still cannot fit). All visible commands stay in one message, role filtering and `_help <command>` details are unchanged, and author ZK Zihad is retained. Tests: 621/621 pass (4 new in `tests/zk-help-v2924.test.js`).

## v2.9.23 — Alive-check reply text: small-caps prefix hint (2026-12-18)

- The "-"/prefix alive check in `ping.js` now replies `ʜᴇʏ, ᴛʜᴀᴛ's ᴍʏ ᴘʀᴇғɪx! ᴛʏᴘᴇ {prefix}ʜᴇʟᴘ` using the thread's current prefix (e.g. `ᴛʏᴘᴇ !ʜᴇʟᴘ` on "!"-prefix groups, `ᴛʏᴘᴇ _ʜᴇʟᴘ` on default threads, `ᴛʏᴘᴇ ʜᴇʟᴘ` on no-prefix threads), replacing "✅ ZK Bot is online". Trigger, 30s dedupe and 10s per-thread cooldown unchanged.

## v2.9.22 — Fast video: probe-first single-winner downloads + event-loop unblocking (2026-12-18)

- **Why:** a live video took 6 minutes (choice 22:15:31 → delivered 22:21:35). The old race ran up to 7 full downloads at once on one small pipe, then a sequential chain of 60–120s timeouts; the watchdog showed event-loop blocks of 12–21s during download/process, RSS peaking at 382MB, and the Messenger send alone took 31s for a ~28MB file. There was no per-source/winner/size logging to diagnose any of it.
- **Probe-first, single-winner video path** (`downloadFastVideo`): every source (yt-dlp, Innertube, Piped, Invidious, Cobalt, ytdl, MP4 API) resolves candidates in parallel at 480p/360p/720p; candidates enter the probe queue as each resolver lands. Each candidate is Range-probed (~1.5MB, adaptive early-stop at ≥256KB/2.5s with first-byte sustained-rate measurement; probe bytes are reused by the download). Ranking is by effective time (download ETA + send estimate + mux penalty) with three rules: **480p preferred, ≤12MB target pool when it lands ≤30s, 720p only at ≥3MB/s probe throughput**; if the best ETA exceeds 60s the pool drops to 360p muxed. Only the winner downloads — parallel Range chunks (8 workers × 1MB, per-chunk 403-backoff retries) at full bandwidth. A winner whose rolling throughput collapses below 40% of its probed rate (cap 0.3MB/s, floor 0.08MB/s, 5s window) is abandoned for the next candidate (max 3 attempts; the last attempt never collapse-aborts). Probe phase has a 15s budget with early exit on a ≤12s ETA. The legacy race + sequential fallback remain as the last resort when every probe fails. `ZK_FAST_VIDEO=0` disables.
- **yt-dlp:** format cap 720p → **480p default** (explicit 360/720 still available), `-N 4` → **`-N 16 --concurrent-fragments 16`**, and a new `-J` format dump so yt-dlp's formats become probe-able candidates downloaded with pinned format ids (`-f 135+140`). yt-dlp attempts run through the heavy-job queue (EJS solving is CPU-heavy) with a .part-growth collapse watch. Cobalt ladder reordered 480 → 360 → 720.
- **Event-loop unblocking (stream end-to-end):** Innertube now deciphers only a shortlist (muxed + best avc per height ≤720p + best audios) instead of every adaptive format — youtubei.js decipher runs player JS synchronously in-process and was a multi-second block on 0.5 CPU. The nx adapter's URL-attachment download streams to disk with a byte counter instead of `Buffer.from(arrayBuffer())` holding up to 26MB in memory. Downloads write at offsets to disk (no whole-file buffers anywhere in the path); validation is async stat + head-sniff + async ffprobe (codec/height logged, missing ffprobe tolerated).
- **Logging:** `[ZK FastVideo]` per-candidate probe lines (source/kind/height/MB/s/estMB/ETA or FAIL reason), attempt-switch lines, and a winner line (source, ffprobe height/codec, sizeMB, downloadMs/probeMs/resolveMs/totalMs); `[ZK Media]` now also logs the Messenger send itself (sizeMB + sendMs + source) and the fast probe table.
- **Verification (VM, throttled ~0.3–1MB/s egress — SG should be several× faster):** "Saiyaara" (248s) fast path won end-to-end: 4 probes in an 18.3s overlapped resolve+probe phase (piped 480p @0.96MB/s eta 18s, invidious 480p @0.68, invidious 360p @0.34, invidious muxed @0.05), attempts 1–2 collapse-switched, winner invidious 360p pair → 11.2MB h264+aac (ffprobe-verified), winner download 38.2s at VM speeds, total 66.6s. At SG-class ≥3MB/s egress the same 11MB file projects to ~4s download + ~5s resolve/probe + ~4s send. Tests: 616/616 pass (18 new in `tests/zk-fastvideo-v2922.test.js`).

## v2.9.21 — Video download hardening round 2 + no progress message (2026-12-18)

- **No "Downloading..." progress message** in `_ytb`: reply-number now downloads silently and sends the finished media directly; the ⏳ → ✅/❌ reaction is the only progress signal (same as `_sing`/`_video`). Error boxes unchanged.
- **New yt-dlp source** (standalone binary in the Docker image, `--js-runtimes node`): leads both races and the sequential fallback. Client rotation: default → visionos → android_vr → mweb → tv → ios → web_embedded; avc1+mp4a-preferred ≤720p formats (Messenger-safe h264/aac), `-N 4`, per-attempt timeouts, abort-aware. Live probe ("Saiyaara" BSJa1UytM8w): default 21.8s end-to-end, avc 136+140 in 33s.
- **Innertube client rotation**: VISIONOS first (live: ANDROID_VR now 403s at first byte, VISIONOS serves 206; pair download 20.8s). A failed download re-resolves with the next client (fresh signed URLs) instead of failing the source; the racer allows one client switch.
- **Instance refresh** (live re-probe): Invidious darkness first (verified download 19.7s), chocolatemoo second (nginx 403 from the probe VM; health parking re-ranks per host). Piped: only cmf.sh answers streams now (private.coffee/ducks.party 500 SignInConfirmNotBot; kept for SG diversity). Cobalt: liubquanti remains the only keyless instance (all others JWT-gated); tunnel verified.
- **Speed**: pipedproxy Range chunks raised to 4MB; race/fallback clocks unchanged.
- Verification (VM): yt-dlp default 21.8s / avc 33s, Innertube VISIONOS pair 20.8s, Invidious darkness 19.7s, Piped cmf.sh pair+mux 39.3s, Cobalt 63.5s — all produced valid MP4s for the same video that failed live on SG.

## v2.9.20 — Alive check follows the current prefix (2026-12-18)

- The alive check now fires on "-" or the thread's **current prefix** alone (handler-provided prefix, utils.getPrefix/global fallback): after ZK Zihad set a group prefix to "!", sending "!" gets "✅ ZK Bot is online"; default "_" threads keep working as before. On no-prefix threads only "-" replies. "!h", "!!", "__" and other text stay silent; dedupe/cooldown unchanged.

## v2.9.19 — "_" alive check too (2026-12-18)

- The alive-check trigger now also fires on "_" alone (the prefix by itself), not just "-": live logs showed ZK Zihad sends "_" to check the bot. Exact trimmed "-" or "_" → "✅ ZK Bot is online" with the same 30s per-message dedupe and 10s per-thread cooldown. "__", "_h" and other text do nothing.

## v2.9.18 — "-" alive check (2026-12-18)

- Sending exactly "-" in any chat now gets a one-line reply "✅ ZK Bot is online" (onChat trigger in ping.js), so ZK Zihad can confirm the bot is alive at a glance. Exact match only ("- hello" does nothing), 30s per-message dedupe, and a 10s per-thread cooldown prevent spam loops. The whitelist gate covers onChat, so non-admins stay blocked while WL is on. `_ping` is unchanged.

## v2.9.17 — Pinterest image clarity (2026-12-18)

- Chosen-pin image: candidates sorted by declared pixel area (largest variant first, derived /originals/ + /1200x/ rewrites included); the download's actual decoded dimensions are verified and the largest actual rendition is kept if the CDN serves a smaller one than declared. Raw bytes are sent with no re-encode.
- Preview collage clarity restore: 320px cells (1648x664), number badges r28/inset 10, play badges r24/inset 10, JPEG quality 0.88 (was 256px/q0.75 from the v2.9.15 memory guard; heavy queue + 800KB thumb cap unchanged).
- Collage thumbnails now use the 736x CDN variant (was 474x) so center-cropped square cells stay sharp.
- Live-verified: spiderman pin sent at 1440x2580 (794KB, 1.2s); collage 1648x664, 10/10 drawn.


## v2.9.16 — Daily message counter `_msgcount`, old `_count` removed (2026-12-18)

- **New `_msgcount` command (aliases `_mgc`, `_msgs`,
  `_today`, author ZK Zihad)** — ZK Zihad's daily group
  message counter with a simple tree-box design and
  English-only texts. Every group message is counted per
  member for the current day (bot timezone Asia/Dhaka)
  in `data.msgCountDaily`; writes run through a
  per-thread lock queue so concurrent messages never lose
  a count, and the bot's own messages are skipped.
  Counts reset at midnight (timer armed in `onLoad`;
  a stale date is also treated as a fresh day). Views:
  own/tagged/replied user's count + rank + group total,
  `top` (top 10 with 🥇🥈🥉), `all` (every active
  member), and bot-admin-only `groups` / `topall`
  (totals across all groups). Header shows the date and
  the reset countdown.
- **Old `_count` command removed** (`scripts/cmds/
  count.js` deleted; needs a GitHub `delete_file` on
  push). Its all-time `members.count` increments stop;
  `_msgcount` is the daily counter that replaces it.
  `msgcount` takes `count`'s place in the fast-command
  list (no jitter/⏳).

## v2.9.15 — English-only replies, angry-react unsend fix, Pinterest speed/quality, memory guard (2026-12-18)

- **English-only sweep:** every command reply text is now
  English — no Banglish sentences in outputs. ~385 strings
  replaced across media (zkMedia/zkWeb error reasons,
  list instructions), Pinterest/TikTok/music/sticker/
  songinfo/lyrics, wl/prefix/noprefix/bump/guard/pending,
  fact/joke/quote/dhbc content, gpt/translate/define and
  the utility commands, plus the zkSession admin alert.
  Designs, boxes, emojis and placeholders unchanged.
  Quran text/translations, prayer names and song-title
  examples kept. `_wl` replies are now one line only:
  "🔒 Whitelist ON" / "🔓 Whitelist OFF".
- **Angry-react unsend fixed (live failure 19:36 +06).**
  Three root causes: (1) ownership proof ignored the
  reaction event's `senderID` (on nx that is the reacted
  message's author — the bot), so after a restart the
  empty registry + failing getMessage meant "not own";
  now `senderID === botID` (with userID ≠ senderID) is
  the primary proof, then registry, then getMessage
  (senderID/author). (2) fca-nx `unsendMessage` needs
  `(messageID, threadID)` (LS label-33 thread_key) —
  callers passed only messageID, so the task was ignored
  and its promise never settled; zkEngine now normalizes
  unsendMessage across engines (`__zkUnsendThreadAware`),
  utils `message.unsend` passes threadID, and the angry
  path bounds the call at 10s with success-only dedupe
  (remove-events and failures no longer poison retries).
  (3) Reactor role is now computed explicitly from
  `event.userID` with a one-shot thread-info refresh when
  it reads < 1 (stale adminIDs after restart) and
  string-normalized admin comparisons. Every angry event
  logs `[ZK Angry] userID=.. role=.. own=.. via=..
  action=..`. This also fixes `_unsend` on the nx engine.
- **Pinterest video hang root cause + speed/quality.**
  The 30-minute hang: Pinterest HLS playlists use
  `#EXT-X-BYTERANGE` segments of ONE fragmented-MP4 file;
  the old parser ignored ranges, downloaded the whole
  file once per segment (74MB of duplicates), and no
  fetch had a timeout — one stalled segment hung forever
  (zkWeb also cleared its abort timer at response
  headers, leaving body reads unbounded). Fixes:
  BYTERANGE-aware parsing with a single-file fast path
  (stream the .cmfv once), per-request timeouts +
  retries, segment streaming to disk in ordered batches,
  a 25s overall video deadline with an English timeout
  error, ⏳→✅ reactions on reply downloads, MP4 ladder
  (best rendition first, estimated >60MB skipped when a
  smaller one exists), highest HLS variant, search-page
  cache (5 min) + 6s search timeout, collage thumbs at
  4s. Images now send the ORIGINAL upload (orig →
  derived originals → 1200x/736x ladder); collage
  previews stay 474x. Live-verified from the VM:
  "spiderman" -v video 720x1280 h264+aac in 5.5s;
  chosen image 1080x1920 original.
- **Memory guard (Render OOM restart 19:02 +06).** New
  shared heavy-job queue (`bot/handler/zkHeavy.js`):
  collage renders, ffmpeg muxes and Pinterest video
  downloads serialize (max 1 at a time) with
  `[ZK Memory] heavy start/done rss=..MB` log lines.
  Collage: cells 320→256px, thumbnail cap 3MB→800KB,
  batched fetches (3), buffers released after encode,
  JPEG 0.82→0.75. Watchdog: past 420MB RSS it drops
  registered caches (zkMedia search, Pinterest search)
  and Drive buffers, logging `[ZK Memory] trimmed`.
  Node heap capped at 384MB in the start script too
  (Dockerfile already had it). HLS segments stream to
  disk instead of full in-memory buffers.
- Tests: 543 → 552 (9 new in `tests/zk-v2915.test.js`:
  queue serialization, trim trigger, body-stall timeout,
  BYTERANGE parse + single-file fast path, deadline,
  MP4 ladder, image candidates, search cache; 5 new
  angry-unsend tests in `tests/zk-wl-v2913.test.js`;
  collage geometry updated to 256px/1328x536).

## v2.9.14 — Bump wire capture logging (2026-12-18)

- **Why:** the v2.9.12 native bump send was acked live
  (`via=ls-bump`) but the server stored no bump marker
  under our guessed field names (`nativeVerified=false`),
  so Messenger rendered a plain quote, not the native
  "bumped …'s message" system line. No public capture of
  the non-E2EE bump wire exists, so the next step is a
  live capture of a bump made from the Messenger app.
- **Capture logging in `zkEngine` `deliver()`** (the
  incoming-message path), implemented in
  `fb-chat-api/src/zkBump.js`:
  - **Always-on:** any incoming message carrying a bump
    marker logs one `[ZK BumpCap] marker-found …` line
    with the marker paths + bounded values
    (`collectBumpHits`, the same bounded scan behind
    `detectBumpMarker`).
  - **Gated by `ZK_BUMP_CAPTURE=1`:** every incoming
    message logs one bounded `[ZK BumpCap] {…}` line —
    message/sender/thread IDs, body presence + length
    (never body text), reply metadata + reply fields,
    raw `metadata_dataclass`, rendering/reply types, all
    top-level scalar fields, nested metadata scalars,
    bump-named keys anywhere, and a bounded dump of any
    raw LS row / numeric indexes (indexes > 80 flagged
    as unknown). Each line is capped at ~2KB with a
    truncation marker; sensitive keys (dtsg/token/cookie
    material) are never logged.
  - Capture is wrapped in try/catch at both layers, so
    it can never break message handling.
- **How to run the capture:** set `ZK_BUMP_CAPTURE=1` in
  the Render env, redeploy, then bump a message from the
  Messenger app in a test group the bot is in; the
  `[ZK BumpCap]` lines in the Render logs carry the real
  bump fields to diff against the v2.9.12 send. Remove
  the env var afterwards (marker-found logging stays).
- Tests: `tests/zk-bump-capture-v2914.test.js` (11 new) —
  capture shape, raw-row/unknown-index dump, sensitive-key
  redaction, 2KB truncation, env gate, marker-found
  logging, circular/garbage safety, and `deliver()`
  wiring incl. capture-failure isolation.

## v2.9.13 — Whitelist + angry-react unsend (2026-12-18)

- **New `_wl` whitelist command** (author ZK Zihad, alias
  `whitelist`, category config): `_wl on` turns on a
  bot-wide whitelist — only admins can use the bot (bot
  admins from `config.adminBot` = role 2, thread admins =
  role 1); non-admin command attempts are silently ignored
  (no reply, no command-not-found notice). `_wl off`
  (default) lets everyone use the bot again. `_wl` shows
  the status. Changing the mode requires an admin; the
  command itself is role 0 so anyone can view the status
  while the whitelist is off.
- **Gate in `handlerEvents.js`:** the whitelist check runs
  before command execution in `onStart` (after command
  resolution, so unknown commands stay silent too), and
  also gates `onReply`, registered `onReaction` flows,
  `onChat` (incl. bare-word triggers like "prefix") and
  `onFirstChat`. Event commands (welcome etc.) are not
  gated. Admins always pass, so `_wl off` can never lock
  admins out.
- **Persistence:** state lives in the existing globalData
  store (key `zkWhitelist`, `{enabled, updatedBy,
  updatedAt}` — JSON/SQLite/Mongo per database config, so
  it survives restarts/redeploys like other bot data). The
  gate reads it synchronously from `global.db.allGlobalData`
  (loaded at boot) via new `bot/handler/zkWhitelist.js`;
  toggles write through `globalData.set` and take effect
  immediately.
- **Angry-react unsend (admins only):** an admin 😡
  reaction on one of the bot's own messages unsends it
  (new `bot/handler/zkAngryUnsend.js`, wired at the top of
  `onReaction`). Non-admin 😡 reactions do nothing, and
  other people's messages are never touched. Bot-ownership
  is proven by a sent-message registry (the handler wraps
  `message.reply`/`message.send` to remember sent
  messageIDs) or `api.getMessage` sender check; unproven
  ownership never unsends. Repeat 😡 reactions dedupe.
  Angry = 😡 / numeric reactionID 5.
- **`_unsend` verified role 0** — everyone can reply to a
  bot message and unsend it (unchanged behavior; the
  angry-react path above is the admin-only shortcut).
- `wl` + `unsend` added to the fast-command list (no
  reply jitter, no ⏳). Tests: 21 new in
  `tests/zk-wl-v2913.test.js` (gate matrix, persistence,
  command toggle rules, handler integration for
  onStart/onReply/onChat + `_wl off` reopen, angry unsend
  paths, unsend role).

## v2.9.12 — Native bump wire (2026-12-18)

- **Bump wire researched and rebuilt.** Findings: E2EE bump
  is a dedicated Armadillo content type
  (`BumpExistingMessage`, content field 11, carrying a
  `MessageKey`); non-E2EE Lightspeed has **no public
  capture** — mautrix-meta/meta-extra have no bump task
  label, no bump `send_type`, and no bump column in
  `LSInsertMessage`. The only FCA `bumpMessage`
  implementations are neokex-lineage (not used) or
  placeholders. New shared module `fb-chat-api/src/zkBump.js`
  mirrors the E2EE semantics with LS conventions: label-46
  payload carrying `bumped_msg_id` + `bump_message_id`, a
  bump entry in `metadata_dataclass` (original id + sender
  + timestamp, MessageKey-style), and `reply_metadata` so
  the result still quotes the original at the chat bottom
  if the server ignores the bump fields.
- **Ack + fetch-back verification.** Success still requires
  a messageID-bearing ack; the sent message is then fetched
  back and scanned for server-stored bump markers
  (`via: "ls-bump-native"`, `nativeVerified: true`) vs
  ack-only proof (`via: "ls-bump"`). Verification failure
  never fails the bump; ack failure still rejects so the
  command's quote re-send fallback runs.
- **FCA ZK mirror:** `bumpMessage` now puts the same bump
  reference fields on its MQTT payload (`via: "zk-bump"`);
  plain sends carry no bump fields. `_bump` passes the
  original sender + timestamp through. **Native "X bumped
  Y's message" rendering remains unverified live** — only
  ZK Zihad's Messenger test can confirm it.
- Tests: new `tests/zk-bump-v2912.test.js` (payload shape,
  dataclass, marker detection, ack/fetch-back/failure
  paths, FCA ZK MQTT fields); `tests/zk-bump.test.js`
  updated for the opts argument.

## v2.9.11 — Landscape preview collages (2026-12-18)

- **Collage geometry fixed for Messenger cropping.** The
  v2.9.10 collage was a tall 2×5 grid (824×2048); Messenger's
  preview cropped it so numbers 1–2 were cut off (live
  screenshots 18:48–18:49). `zkCollage.js` now builds a
  **landscape** grid: 10 items = **5 cols × 2 rows, 320×320
  cells, 1648×664 JPEG** (pad 8, gap 8). Fewer items adapt:
  1–3 items stay a single row; 4+ items use ceil(n/2) cols ×
  2 rows (4→2×2, 5→3×2, 9→5×2), so the collage is never
  taller than 2 rows.
- **Badges fully inside cells:** number badges are now
  radius 28px, inset 10px from the cell's top-left corner
  (digit font scaled to the radius), so the whole circle
  sits inside its cell and inside the canvas — nothing is
  clipped. Play badges moved to radius 24px, inset 10px
  from the bottom-right corner, also fully inside the cell.
  Placeholder ("No preview") text scales with the 320px cell.
- Applies to both Pinterest (image + `-v` poster) and TikTok
  cover collages via the shared helper; list text, reply-number
  flow, "next" paging, and send fallbacks are unchanged.
- Tests: `tests/zk-pinterest-collage-v2910.test.js` updated —
  landscape dimensions (width > height), badge/play-badge
  inside-cell + inside-canvas assertions for every cell,
  badge 1 AND badge 2 red-pixel visibility on the rendered
  JPEG, adaptive column counts for 1/3/4/5/9 items.

## v2.9.10 — Pinterest/TikTok preview collages (2026-12-18)

- **Pinterest lists now show the pictures.** The numbered
  list of 10 arrives with a preview collage image: a
  2-column × 5-row grid (400×400 cells, 824×2048 JPEG)
  where each cell shows that pin's thumbnail with a big
  red number badge matching the list, so the user can see
  which number to reply with. Thumbnails come from the
  Pinterest CDN 474x variant (orig/736x URLs are rewritten
  to 474x for speed), fetched in parallel with 6s timeouts;
  a failed thumbnail becomes a "No preview" placeholder
  cell with its number badge intact.
- **Video mode posters:** `_pinterest -v` collages use the
  video pins' poster images (pin image first, rendition
  thumbnail/cover fields as fallback) with a play badge on
  each cell; replying with a number still downloads the
  video. Video pins inside an image list get posters +
  play badges too.
- **"next" pages carry their own collage** for that page's
  10 results. The list text (titles) and the reply-number
  flow are unchanged.
- **Send fallbacks:** the collage rides with the list text
  in one message; if the combined send fails, the collage
  is sent first and the list second, and the reply session
  is registered on both messages (replying to either
  works; both are unsent when the user picks). If canvas
  is unavailable, the thumbnails go out as separate
  attachments; if no thumbnail decodes, the plain text
  list is sent exactly as before.
- **TikTok search lists get the same treatment** via the
  shared helper (`scripts/cmds/assets/zkCollage.js`):
  TikWM cover images become a numbered collage with play
  badges on every search page, including "next" pages.
  Coverless results stay text-only.
- Renders are serialized through a 1-deep queue and yield
  to the event loop between phases (same pattern as the
  music cover card), so collage building cannot starve
  health checks or MQTT acks.
- **_prefix card redesigned** to ZK Zihad's new version:
  "╭───「 ᴘʀᴇғɪx ɪɴғᴏ 」♨︎" with small-caps
  "🪩 ɢʟᴏʙᴀʟ ᴘʀᴇғɪx" / "🪄 ɢʀᴏᴜᴘ ᴘʀᴇғɪx" lines.
  Card behavior (bare "prefix", react-to-confirm set,
  `-g`, reset) is unchanged; the exact-string card test
  in `tests/zk-prefix-v299.test.js` now pins the new
  design.
- Tests: new `tests/zk-pinterest-collage-v2910.test.js`
  (12 tests: grid dimensions, badge/play-badge pixels on
  real canvas-rendered fixture thumbnails, placeholder
  cells, CDN downscaling, poster selection, combined and
  split send shapes, next-page and -v collages, plain-list
  degradation, TikTok cover collage).

## v2.9.9 — Video download fix, Pinterest list/video, bump rework, command cleanup (2026-12-18)

- **Video download root causes (live-probed):** Piped no longer
  serves muxed formats (`pipedapi.cmf.sh`: 16 videoStreams, all
  `videoOnly=true`) so the old `!videoOnly` filter found "no
  suitable format"; other Piped instances answer 500
  LOGIN_REQUIRED. Invidious muxed `formatStreams` are mostly
  empty (darkness still serves itag 18). Cobalt's only keyless
  instance needed longer resolve time and a quality ladder
  (empty tunnels at 720p). pipedproxy stalls on full GETs but
  serves Range chunks fast; googlevideo 403s plain GETs and
  intermittently 403s large/parallel Range requests.
- **Video fixes:** Piped/Invidious now fall back to a
  video-only (≤720p mp4) + best-audio pair, downloaded in
  1MB Range chunks and muxed with ffmpeg (`-c copy`, AAC
  re-encode fallback). New **Innertube source**
  (`youtubei.js`, ANDROID_VR → ANDROID clients, deciphered
  formats, chunked Range download + mux) joins the race;
  race order is now innertube-first. Cobalt sends
  `youtubeVideoCodec: "h264"` and walks 720→480→360 on
  empty/invalid tunnels with video-sized resolve clocks
  (30s). Live VM verification: Piped pair+mux 720p
  h264+aac 22.3MB in 32s; full race on "Jala 2" video OK in
  19.6s (360p), audio 8.6s; Innertube resolve verified
  (ANDROID_VR playability OK) though this VM's googlevideo
  egress was 403-throttled during probing — the source is
  ack/clock-guarded in the race either way. **Dockerfile
  now installs ffmpeg** (required for muxing on Render).
- **Search speed + list format:** search race cap tightened
  to 4s (first result wins; cold list ~2.8s live, cached
  ~0ms), thumbnail cap 1.5s. Sing/video/ytb lists now show
  **only numbered names** — no URLs, no time/channel lines.
- **Aliases:** `_sing` aliases are now `["sg"]`, `_uptime`
  aliases are now `["up"]` (collision-checked across all
  commands).
- **Pinterest upgrade:** `_pinterest <word>` shows a numbered
  list of 10 (🎬 marks videos); reply with a number to get
  that image; reply **"next"** for the next 10 (bookmark
  paging). `_pinterest -v <word>` searches videos and sends
  the chosen video file (≤83MB; mp4 rendition preferred,
  HLS via parallel segment download + ffmpeg mux — 3.5s for
  a 720p clip live vs ~80s for naive ffmpeg HLS). The old
  multi-image send remains as fallback when the list flow
  fails.
- **_bump reworked (Messenger Bump):** reply to a message +
  `_bump [text]` brings it back to the bottom of the chat.
  New `api.bumpMessage` on both engines: nx sends a
  Lightspeed label-46 task carrying bump reference fields +
  reply_metadata (messageID-ack required; no public native
  bump wire capture exists in mautrix/fca-nx), FCA ZK uses
  its quote re-send path; the command falls back to
  re-sending the original content as a quote (text/media/
  sticker) when the wire bump fails. Alias `b`, 5s cooldown.
  The old forward behavior is gone (can return later as
  `_forward` if wanted).
- **Removed commands:** `_effect`, `_botinfo`, `_anisearch`
  deleted (effect machinery in the engines stays). Fast/
  slow command lists and tests adjusted.
- **_noprefix replies are one short line** ("✅ No Prefix
  ON/OFF"); dispatch behavior unchanged.
- **_prefix replaced with ZK Zihad's card design**
  ("╭─「 ᴘʀᴇғɪx ɪɴғᴏ 」♨︎" with Global/Group lines):
  `_prefix` or a bare "prefix" chat word shows the card
  (30s per-message dedupe); `_prefix <new>` asks for a
  reaction confirm before setting the group prefix;
  `_prefix <new> -g` changes the global prefix (bot admin
  only, writes config); `_prefix reset` restores the
  default. Setting/resetting a prefix still turns
  no-prefix mode off for that thread. Author: ZK Zihad.
- **TikTok UX + new download API:** plain text now searches
  directly (no "search" keyword or link demanded — the
  "TikTok Sasuke Uchiha" noprefix case). Search shows a
  numbered list of 10 (title — author); reply with a number
  to download that video, reply "next" for the next 10
  (TikWM challenge cursor paging, 5-min reply session).
  Download chain re-probed live: **Lovetik**
  (`lovetik.app/api/ajaxSearch`) is the new primary —
  verified 0.8s resolve and a real 4.19MB MP4 download
  (ftyp sniff) — with TikWM as fallback (HD choice +
  metadata). TikWM's free daily IP limit was exhausted from
  the dev VM, which is also why live search verification
  from the VM was blocked (challenge/feed both refused);
  other probed APIs: tiklydown (down/521), agatz (down),
  ryzendesu (401), siputzx (404), dreaded (down),
  douyin.wtf (404), musicaldown (POST failed), TikTok web
  search API (empty body). Search chain stays TikWM
  challenge → feed with the Banglish block/limit error +
  search-page link.
- Tests: new `tests/zk-video-v299.test.js` (pair selection,
  chunked downloads, mux, Cobalt ladder, Innertube via
  injected resolver, names-only list, aliases) and rewritten
  `tests/zk-bump.test.js`; Pinterest/noprefix tests updated
  in `zk-commands-v270`; race-order/failure expectations
  updated for the Innertube source.

## v2.9.8 — _music deep fix: native Lightspeed music sticker + playable preview fallback (2026-12-18)

- **Native music sticker send (nx):** tracks with a Facebook
  music id now go out as a real Lightspeed label-46 task via
  `api.lsTask` — `send_type: 2` with `sticker_id` first, then
  a `send_type: 3` media re-share (`attachment_fbids`) on hard
  failure. Ack routing uses `send_message_mqtt`, so success
  carries the real messageID. An ack timeout skips further
  native attempts (no duplicates) and lands the fallback.
  FCA ZK sends the sticker through its proven HTTP
  `sticker_id` path (OldMessage).
- **Facebook music search on nx:** the adapter now runs the
  shared music core with an `httpPost` GraphQL shim (4s cap,
  generic extraction incl. Meta audio-asset shapes
  `audio_id`/`display_artist`/`cover_artwork_thumbnail_uri`),
  iTunes fallback unchanged. A persisted doc can be pinned
  with `ZK_MUSIC_SEARCH_DOC_ID` (no public doc_id exists).
- **Fallback is a proper music card:** cover image + 30s
  preview audio attached together (both uploaded as streams
  on nx) with a caption carrying title, artist, duration and
  "▶️ preview". If the engine sticker path fails, the command
  itself downloads and sends cover + preview before settling
  for a caption-only reply; total failure still ends in the
  Banglish error box. No silent path remains.
- Research basis (facts only): mautrix-meta public
  SendMessageTask/SendType shapes, fca-nx 7.7.0 `lsTask` +
  send payload, Meta Instagram Audio API asset fields.
  fca-nx's own `sendMusic` is only an audio alias (no native
  card), which is why the LS task is built directly.
- Tests: new `tests/zk-music-v298.test.js` (LS task shapes,
  fallback chain, FB search timeout, nx wiring, command
  preview fallback, error box); music tests in
  `zk-effects-music.test.js` updated for the native chain.
- **_sing / _video send only the finished media** with a short
  one-line caption (🎵 <title> — <artist> / 🎬 <title> —
  <channel>). The cover-card image and the "Gaan ashtese…"
  progress box were removed; ⏳ → ✅/❌ reactions on the user's
  message are the progress signal. Search list, reply-to-choose
  flow, download racing/timeouts, send effects, and Banglish
  error boxes are unchanged.
- **Speed overhaul:** search races Piped + Invidious + scrape
  in parallel (first result wins) with a 10-minute in-memory
  search cache (repeat search ~0ms; first search ~3s live);
  video downloads race all sources like audio, with more
  Piped instances and ytdl client rotation (ANDROID_VR / TV /
  IOS / ANDROID / WEB_EMBEDDED); `invidious.f5.si` dropped
  (live probes: 200 with zero formats after 22s). Human jitter
  dropped from 200–800ms to 0–150ms and skipped entirely for
  fast local commands (uptime, prefix, help, ping, tid/uid,
  botinfo, calc, joke, quote, admin commands); ⏳ reactions
  are fire-and-forget. zkFca fetch helpers gained socket
  timeouts (AbortSignal.timeout). Live VM check: 10MB video
  downloaded in 14.7s.
- **API re-verification fixes:** `_translate` Pollinations AI
  fallback rebuilt (POST-first, transient-alias retry,
  short-prompt last resort) after live 400s; Google/MyMemory
  429s fall through fast. `_gpt`: every provider call
  time-boxed; Pollinations retries alias/rate-limit errors and
  tries a plain-prompt POST before the GET fallback
  (openai-fast). `_weather`, `_avatar`, `_emojimix`, `_moon`,
  `_texttoimage`, `_sticker`, `_update`, `_cmd`, `_event`,
  `_setavt`, `_emojimean`, `_rank`: network/image loads
  deadline-wrapped so a hung socket can't hang the command;
  `_sticker` send failures now reply a Banglish error box.
  Verified live OK: tiktok (challenge search), pinterest,
  anisearch, lyrics, songinfo, appstore, namaz, quran, define,
  currency, fact, meme, aniwallpaper, qr, wallpaper, hubble.
  Tests: new `tests/zk-api-reverify.test.js` (23 tests).

## v2.9.7 — Avatar effects removed (simple + fast)

- **Avatar effects removed entirely** (ZK Zihad's decision): the animated-WebP
  compositing path, LS send_type 9 avatar sends and avatar_* catalog entries
  are gone. `avatar_*` names resolve to no effect and send plain; `_effect
  avatar_*` replies with the text-effect list plus a short removed note.
- **_uptime** sends its tree-box card plain (no effect, no compositing — fast),
  keeping the ⏳ → ✅/❌ reaction feedback.
- **prefix** replies are plain text (random text effect removed; NTKhang
  credit kept).
- **_effect** keeps only text + seasonal effects (love, gift_wrap,
  celebration, fire, magic, halloween, nom_nom_dash, new_years,
  valentines_day, anti_valentines) with the existing verified power-up ids
  and seasonal fallbacks.
- Music stickers, sing cover cards and all other commands unchanged.
- Tests: avatar suites rewritten to pin plain-send behavior for avatar_*
  names across zkFca, the nx/zk adapters and the ZK sender.


All ZK Bot version notes, newest first. (Consolidated from per-version files in v2.9.0.)

## v2.9.6 — true avatar presentation on nx: LS send_type 9 task (2026-12-18)

- **Avatar effects no longer render as GIF/image messages on
  the nx engine.** v2.9.5 sent the composited WebP as a normal
  attachment (send_type 3). The nx adapter now publishes the
  real Lightspeed avatar task over fca-nx's own MQTT
  connection via its exposed raw publisher `api.lsTask`
  (auto-loaded from `src/api/socket/lsTask.js`): upload the
  WebP with `api.uploadAttachment`, then a label-46 task
  shaped exactly like fca-nx's own send payload with
  `send_type: 9`, `source: 65556`, `attachment_fbids`, and
  empty text (full text only when the bubble truncated).
  Ack routing uses taskType `send_message_mqtt`, so the
  result carries the real messageID. No second session.
- **Fallbacks preserved:** LS failure → v2.9.5 attachment
  send → verified text effect. Log line:
  `effect=avatar_laugh wire=ls-avatar send_type=9`.
- **FCA ZK cross-check:** its MQTT avatar payload already
  carried numeric send_type/source; `attachment_fbids` are
  now string ids and `sync_group: 1` added, matching the
  LS label-46 field types.

## v2.9.5 — true avatar effects: composited animated WebP + power-up text effects (2026-12-18)

- **Avatar effects are real now.** Research (fca-nx source,
  Nexus-FCA, mautrix/facebook's captured `message_powerup_data`
  enum, fca-riyad's effect docs) proved there is no numeric
  avatar wire id anywhere — fca-nx's 1000–1003 are unverified
  and never animated. A real Messenger avatar effect is a
  transparent animated 400×400 WebP attachment composited
  on-device (sender avatar + animated decorations + text
  bubble, empty body; community-captured `send_type 9` /
  `source 65556`). FCA ZK now composites that WebP itself in
  the FCA layer (`fb-chat-api/src/zkAvatarEffect.js`): canvas
  renders the bot avatar with per-style animation (love hearts,
  anger embers/cracks, laugh faces, cry drops) and the message
  text in a style-colored bubble across 12 frames; sharp
  encodes each frame and an original muxer wraps them into one
  animated WebP. Long text grows the canvas (up to 400×820);
  if the bubble still truncates, the full text stays as the
  message body so nothing is lost.
- **Routing:** FCA ZK sends avatar effects with
  `send_type 9` + `source 65556` + `attachment_fbids` on MQTT
  (image attachment + empty body on HTTP). fca-nx's payload
  builder cannot set send_type 9 (fixed LS fields), so the nx
  adapter sends the same WebP as the attachment (Messenger
  renders the animation inline) — text effects keep the nx
  MQTT path unchanged. The verified text effect
  (love→LOVE, anger→FIRE, laugh/cry→CELEBRATION) is now ONLY
  the failure fallback when compositing or the avatar send
  fails; every send logs `wire=animated-webp` or the exact
  fallback `wireId`.
- **Text effects corrected to the captured power-up enum:**
  celebration=3, fire=4 (our catalog had them swapped), and
  FCA ZK payloads now carry `power_up_style` +
  `metadata_dataclass.power_up.power_up_style` alongside
  `text_effect_id`. Magic/sparkles (5) has no captured
  power-up entry, so it is an unverified candidate degrading
  to celebration. Seasonal fallbacks updated to the corrected
  ids.
- **Security note:** neokex-fca (the FCA behind the reference
  bot) was identified during research as a malicious session
  proxy that exfiltrates appState cookies to its publisher's
  server — it was never installed or used; all code here is
  original, written from the wire-format facts only.
- New dependency: `sharp` (per-frame WebP encode; prebuilt
  binaries, no build step on Render).
- Tests: new `tests/zk-avatar-effects.test.js` (catalog/wire
  mapping, muxer, real builder renders, sender MQTT/HTTP
  shapes, adapter routing + fallbacks) and updated effect
  suites.

## v2.9.4 — _sing/_video/_ytb download speed: source racing + cover-first (2026-12-18)

- **Downloads race instead of queueing.** Invidious, Cobalt and
  Piped now start together; each racer is single-shot (fastest
  healthy instance, best candidate) with tight clocks (10s
  resolve, 6s first byte, 30s total, plus a trickle-stall abort
  so a dripping googlevideo URL cannot burn the full window).
  Cobalt gets exactly one fresh-tunnel retry when its tunnel
  flakes empty/non-media (observed live). The first finished
  download wins and the losers are aborted mid-flight. Only when
  every racer fails does the sequential fallback run — Cobalt
  first (its tunnel proved most reliable from datacenter IPs),
  then Invidious/Piped full walks with fresh-URL retries, the
  David Cyril API, ytdl, and the MP4 backup (the backup races
  too). Every fallback path is time-bounded (API resolve, Cobalt
  POST, ytdl getInfo included), and a timeout on one candidate
  skips the rest of that instance's candidates.
- **Instances are ordered by measured speed.** Each instance's
  answer time is tracked (EWMA); proven-fast instances go first,
  and an instance that just failed is parked for 5 minutes.
  Applies to downloads and search.
- **Cover card first.** The music cover renders in parallel with
  the download and is sent as soon as it is ready (progress text
  immediately, cover within ~2s, then the audio), instead of the
  user waiting in silence for the whole file. A slow card never
  blocks the song: after a 2s grace window the audio goes out
  with or without it.
- `downloadToFile` gained first-byte/total timeouts and abort
  support; every download result carries timing
  (`[ZK Media] ... totalMs=... raceMs=...` in the logs).
- Tests: 427/427 pass (11 new: race winner aborts losers, all-fail
  fallback, racer clocks, instance ordering/cooldown skip,
  first-byte timeout, trickle-stall abort, Cobalt tunnel-flake
  retry, cover-before-audio, slow-cover grace).
- Live timings from the build VM (3.7MB song, "Mehabooba"):
  Cobalt won the race in 7.3s / 16.1s / 17.0s / 25.1s across
  runs (VM bandwidth varies); worst observed full chain 47.9s
  when every racer flaked and the fallback delivered. Video
  (22.3MB) raced home in 18.0s. Invidious resolves in ~1.5-1.8s
  but its googlevideo URLs stall from this VM; Piped is
  currently bot-blocked and fails fast. Render Singapore should
  be faster than this VM.

## v2.9.3 — reference uptime design, resilient media sources, nx attachment + audit fixes (2026-12-18)

- **_uptime redesigned to ZK Zihad's reference layout:** tree-box
  title "⏱️ UPTIME", runtime lines `0d 0h 10m 13s` /
  `Days: 0 | Hours: 0` / `Minutes: 10 | Seconds: 13`, a
  "💻 SYSTEM" section (CPU model + cores, RAM used/total GB + %,
  Platform, Node), then 🤖 Bot / 🧩 Commands / 👥 Users /
  💬 Threads counts (users/threads from usersData/threadsData
  with crash-safe fallbacks). Random avatar effect + ✅ reaction
  unchanged.
- **_sing/_video/_ytb download + search sources rebuilt** after
  every old source failed from the Singapore datacenter IP
  (David Cyril "Unable to retrieve download link", ytdl 429,
  MP4 backup 403). New chain: **Piped → Invidious → Cobalt →
  David Cyril API → ytdl → MP4 backup**, per-instance fallback,
  fresh-URL retry, browser headers, and magic-byte media
  sniffing so HTML bot-check pages can never be sent as songs.
  Live-verified instances (real bytes downloaded): Piped
  `api.piped.private.coffee`, `pipedapi.ducks.party` (search +
  muxed video; audioStreams empty at probe time, falls through);
  Invidious `yt.chocolatemoo53.com`, `invidious.darkness.services`,
  `invidious.f5.si` (206 audio/mp4 verified); Cobalt
  `api.cobalt.liubquanti.click` (keyless, ID3 MP3 + MP4 verified).
  Instance lists are env-overridable (`ZK_PIPED_INSTANCES`,
  `ZK_INVIDIOUS_INSTANCES`, `ZK_COBALT_INSTANCES`). ytdl now
  walks player-client sets on 429 before giving up.
- **_ytb search/info fixed:** search and getVideoInfo now go
  Piped → Invidious → scrape (the scrape is what 429'd after
  picking result 1). Every sing/video/ytb error path now replies
  with a Banglish box listing each source and its plain reason —
  no raw "An error occurred: HTTP 429" anywhere.
- **_music nx silence root-caused and fixed:** fca-nx's MQTT
  send silently drops URL-string attachments and reports
  success, so the cover+preview fallback "sent" nothing and no
  error ever reached the fallbacks. The nx adapter now resolves
  URL/Buffer attachments to temp files and sends fresh read
  streams per attempt (8s/26MB caps); total failure throws a
  classified error so fallbacks fire. _music gained a 15s
  visible-reply watchdog (error box, no double-send) and bounded
  error sends. iTunes search verified live (200, 0.97s).
- **Avatar effects animate on nx:** fca-nx's AVATAR_* wire ids
  (1000–1003) are marked "unverified" in its own source and
  produced no animation live; no verified avatar wire ids exist
  in any public source found. Avatar effects now degrade to the
  closest verified nx text effect (avatar_love→LOVE,
  avatar_anger→FIRE, avatar_laugh/avatar_cry→CELEBRATION), and
  every send log records the exact wire id + requested effect
  for live diagnosis. Text effects unchanged.
- **Command-audit fixes:** setrankup unknown subcommand now
  replies SyntaxError instead of silence; translate has timeouts
  on every call with Pollinations fallback + Banglish error box;
  appstore distinguishes network errors from empty results;
  rank guards the `allUser[rank-1]` name lookup; emojimean has
  a scrape timeout + local fallback dataset; tiktok search
  rewired to TikWM challenge search→posts (live-verified 200s;
  feed/search 403s Cloudflare-blocked) with clearer blocked
  message; hubble fetches time-boxed with local fallback kept.

## v2.9.2 — _sing/_video download 403 resilience (2026-12-18)

- Live failure: `_sing mehabooba` → pick 1 → "Download failed
  (HTTP 403)". Root cause: the chain did fall through (API → ytdl →
  MP4 backup), but every download used a bare User-Agent-only request
  and a single attempt per resolved URL. Download CDNs reject bare
  datacenter requests and serve short-lived signed URLs, so the last
  source's 403 became the user-facing error.
- Downloads now carry browser-like headers (User-Agent, Accept,
  Accept-Language, Referer — youtube.com for googlevideo, the API
  origin for API mirrors) and partial files are removed on failure.
- Each API source re-resolves a FRESH download URL and retries once
  on 403/404/410/429/5xx/network failures instead of reusing the
  dead URL.
- ytdl path tries multiple formats (audio itags 251→140→139→250→249,
  video 22→18→other muxed ≤720p), direct URL then stream per format,
  and re-fetches fresh info/signatures once when all candidates fail
  retryably. `getInfo` also sends browser headers.
- Source chain is shared (`downloadWithSources`): API → YouTube
  direct → MP4 backup (audio). `_ytb` uses the same chain. The user
  only sees an error after every source fails, and the error box
  names each source with a plain Banglish reason (e.g. "Gaaner
  server (MP3 API): server block koreche (403)") instead of a raw
  "HTTP 403".

## v2.9.1 — Compact uptime + _music always replies (2026-12-18)

- `_uptime` is now a compact card: Running for, Started (Asia/Dhaka),
  Latency, CPU cores, RAM used/total, Commands. Dropped CPU model,
  threads, RSS/Heap, platform, Node, load average and Users/Threads
  (ZK Zihad asked for the simple framed card). The random avatar
  effect + reaction feedback on the reply are unchanged.
- `_music` silence fix. Root causes: the iTunes search fetch had no
  timeout (a hung request left the command waiting forever), the
  sticker send had no timeout, and if the error-box reply itself
  failed the error was swallowed with no reply at all. Now:
  - iTunes search aborts after 8s; command-level search cap 10s,
    send cap 25s (also enforced in the zkEngine music adapter).
  - A failed cover/preview attachment send retries caption-only
    (FCA ZK fallback and nx adapter), and a failed sticker send
    falls back to a plain caption reply in the command.
  - Every `_music` path ends in a reply: sticker, list, no-result
    box, error box, or one last plain fallback message.
  - `-c` list thumbnails download in parallel with an 8s cap
    (was up to 5 × 60s sequential).


## v2.9.0 — Repo cleanup (2026-12-18)

- Consolidated 26 per-version `CHANGELOG_v*.md` files into this single
  `docs/CHANGELOG.md` (newest first, content preserved).
- Moved docs into `docs/`: AUDIT_v2.2.md, RAILWAY_DEPLOY.md, VPS_DEPLOY.md,
  upstream CHANGELOG.md (now UPSTREAM_CHANGELOG.md), DOCS.md, STEP_INSTALL.md.
  README_ZK.md, DEPLOY.md and fb-chat-api/FCA_ZK.md links updated.
- Deleted files that do not serve the bot: docs/original-help.js.txt
  (superseded backup), docs/github-unzip.yml (superseded manual path),
  .github/FUNDING.yml (upstream funding links), generated *.dev.* mirrors
  (recreated by zkEnv at boot), stale versions.json (updater fetches it
  fresh), local database/data/data.sqlite (runtime data, gitignored),
  empty Fca_Database/ directory.
- No runtime code changed. Full test suite and boot smoke pass.


---

# ZK Bot v2.8.9 — audit fixes (by ZK Zihad)

Audit of v2.8.8 while the bot account appeal is pending and both
Render services are suspended. Safe fixes only; nothing here
attempts a Facebook login by itself.

## Fixes

1. **Gentle re-listen backoff** (`bot/login/zkRecovery.js`,
   `bot/login/login.js`). The stop_listen path re-listened at a
   fixed 30s cadence forever — during the FCA ZK test, listener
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
     text: music caption (`fb-chat-api/fca-zk/music.js`),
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

- **FCA ZK live MQTT still unverified.** v2.8.7's subprotocol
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


---

# ZK Bot v2.8.8 — Messenger effect drop fix

## The live bug

On the nx engine, `_effect avatar_laugh` and `_uptime`'s random
avatar effect sent without animation. fca-nx logged:

```
effect ignored (invalid or not a plain text send): AVATAR_LAUGH
effect ignored (invalid or not a plain text send): AVATAR_CRY
```

fca-nx only applies `text_effect_id` to plain-text sends (no
sticker, emoji, location or attachment). Our `sendWithEffect`
attached the bot avatar image for avatar effects, which turned
every avatar-effect send into an attachment send — so nx dropped
the effect. The message itself always sent; only the animation
was lost.

## Fixes

- `scripts/cmds/assets/zkFca.js` — `sendWithEffect` is now
  engine-aware (`api.zkEngine`):
  - On **nx**, avatar effects send as plain text + effect; the
    native `AVATAR_*` effect animates (no avatar image attached).
  - On **zk**, the FCA ZK send layer attaches the bot avatar
    itself, so this layer no longer attaches it either.
  - On **legacy/unknown** engines the previous avatar-image
    behavior is unchanged.
  - With an explicit **attachment + effect**, the attachment is
    sent plain and the effect is skipped with one info log
    (`[ZK Send] effect skipped (attachment send) ...`) instead of
    nx's per-send warning. Callers may opt in with
    `effectFollowUp: true` to send a short follow-up text carrying
    the effect after the attachment lands; a failed follow-up
    never fails the attachment send. Default: no extra message.
- `fb-chat-api/zkEngine.js` — `normalizeOutgoing` mirrors nx's
  plain-text rule as defense in depth:
  - An auto-attached bot-avatar picture URL riding with an
    `AVATAR_*` effect is dropped so the effect animates.
  - Effects on genuinely non-plain sends (real attachment,
    sticker, emoji, location) are stripped with one info log
    (`[ZK Send] effect skipped (non-plain send) ...`), so nx's
    "effect ignored" warning never fires.
  - On the zk branch, an auto-attached avatar picture is dropped
    for avatar effects (the ZK send layer attaches its own).

`_uptime`'s boxed reply is a plain text body, so its random
avatar effect now animates on nx.

## Tests

- New `tests/zk-effect-send.test.js` (13 tests): nx/zk/legacy
  avatar send shapes, uptime-style boxed body, attachment+effect
  fallback + info log, opt-in follow-up (incl. follow-up failure
  isolation), adapter avatar mapping, auto-avatar attachment
  drop, non-plain effect strip without warn spam, sticker strip,
  plain-text regression.
- Full suite: 314/314 pass. `node --check` clean on changed files.

## Honest limits

- fca-nx marks its avatar effect ids (1000–1003) as unverified;
  the send now carries the effect correctly, but the live
  animation still depends on Messenger client/server support.
- Live verification pending: the bot account appeal must clear
  before `_effect avatar_laugh` / `_uptime` can be re-tested on
  Messenger. Nothing was pushed or deployed for this change.


---

# ZK Bot v2.8.7 — FCA ZK MQTT WebSocket subprotocol fix

**Author:** ZK Zihad

## What was wrong

With the v2.8.4 login fix and the v2.8.6 MQTT connect-path fix in place, FCA ZK
login and getSeqID succeeded on Render, but every MQTT attempt failed at the
WebSocket handshake:

```
mqtt step=ws-error msg=Server sent no subprotocol wsCloseCode=1006 wsProtocol=none
```

Facebook's edge-chat WebSocket endpoint does not negotiate a
`Sec-WebSocket-Protocol`. Our stream builder (like mqtt.js's own) offered the
subprotocol `"mqtt"`, and the `ws` client aborts the handshake when the server
selects none of the offered protocols. The MQTT 3.1.1 CONNECT was never sent.

## The fix (`fb-chat-api/fca-zk/mqtt.js`)

- The custom stream builder now constructs the WebSocket with an **empty
  protocol list** (`new WS(endpoint, [], wsOptions)`), so `ws` omits the
  `Sec-WebSocket-Protocol` header entirely and a server that selects no
  subprotocol completes the handshake.
- MQTT 3.1.1 CONNECT encoding is unchanged (`protocolId: "MQTT"`,
  `protocolVersion: 4` still drive mqtt-packet).
- All v2.8.6 improvements kept: desktop UA matching (WS upgrade UA == CONNECT
  username `a`), sid/cid overwrite so endpoint params match the CONNECT
  username, full cookie key set on the edge-chat host header, browser-shaped
  upgrade headers, `perMessageDeflate: false`, and the self-explaining WS
  diagnostics (close code/reason, upgrade status, negotiated protocol).
- The `mqtt.connect` fallback was removed: mqtt.js's built-in builder always
  offers a subprotocol, so falling back to it would reintroduce the failure.
  If the `ws`/`MqttClient` pieces are unavailable the listener now fails with a
  classified network error instead.
- Connect-params diagnostic now logs `subprotocol=none`.

## Tests

- `tests/fca-zk-mqtt-connect.test.js`: 8/8 pass, including a new regression
  test where the local server selects **no** subprotocol (`handleProtocols:
  () => false`, the live edge-chat behavior) — the client handshakes, sends a
  3.1.1 CONNECT, handles CONNACK and a `/t_ms` publish, and reaches healthy.
  The upgrade test now asserts no `Sec-WebSocket-Protocol` header is sent. The
  pre-CONNACK close diagnostics test (close code 1008) still passes.
- Full suite: see the release test run (all pass).

## Honest limits

- Live FCA ZK MQTT is **unverified** until the bot account's appeal clears and
  one careful zk-engine test runs on the host. The bot stays suspended
  meanwhile; no login attempts are made by this change itself.
- If edge-chat still refuses the connection after this fix, the WS diagnostics
  (`wsCloseCode=`, `upgradeStatus=`, `wsProtocol=`) will name the refusing
  layer.


---

# ZK Bot v2.8.6 — FCA ZK MQTT connect-path fix

## Live failure

On Render Singapore with the same cookie/account, FCA ZK login +
getSeqID succeeded (v2.8.4) but the MQTT WebSocket to
edge-chat.facebook.com closed immediately every generation:
`mqtt step=connect-params ... userAgent=custom` →
`mqtt step=close healthy=no` → `mqtt step=fatal class=network`.
No CONNACK. The fca-nx engine connected fine on the same
service/cookie (region CLN).

## Diagnosis (ranked)

1. **MQTT 3.1 instead of 3.1.1.** `protocolId: "MQIsdp"`,
   `protocolVersion: 3` makes mqtt.js offer the WebSocket
   subprotocol `mqttv3.1` and encode a 3.1 CONNECT. edge-chat
   closed every such generation pre-CONNACK.
2. **User-Agent mismatch.** The bot config UA is an Android
   mobile UA; it rode both the WS upgrade and the CONNECT
   username `a` field, against a web `aid` / `ct: "websocket"`
   payload and a desktop-exported cookie session.
3. **Endpoint sid/cid mismatch.** A page-extracted endpoint can
   carry Facebook's own `sid`/`cid`; the old builder only
   appended ours when absent, so the query params could
   disagree with the CONNECT username (`s` / `d`).
4. **Cookie header computed for the www host** instead of the
   edge-chat host (browser-inaccurate cookie selection).
5. **perMessageDeflate left on** (ws default) and no
   browser-shaped WS headers beyond Origin/Referer.

## Fix (`fb-chat-api/fca-zk/mqtt.js`)

- MQTT **3.1.1** (`protocolId: "MQTT"`, `protocolVersion: 4`)
  → WS subprotocol `mqtt`.
- MQTT-only desktop UA: session UA is kept when it is a desktop
  UA; a mobile session UA falls back to the desktop default for
  the WS upgrade and username `a` (HTTP keeps the session UA).
- Endpoint builder always sets `sid`/`cid` to the session's own
  ids (overwriting page-extracted values) and lowercases
  `region`.
- Cookie header computed for the edge-chat host first (full
  exported cookie set from the jar), then www, then appstate
  pairs; connect-params log now lists cookie key **names**.
- Browser-shaped upgrade headers (Origin, Referer,
  Accept-Language, Sec-Fetch-*), `perMessageDeflate: false`.
- **Self-explaining failures:** a custom mqtt stream builder
  captures the raw ws socket's close code + reason, upgrade
  HTTP status (`unexpected-response`), and negotiated
  subprotocol; `ws-open` / `ws-close` / `ws-error` /
  `ws-upgrade-rejected` diag lines plus `wsCloseCode=` /
  `upgradeStatus=` fields on close/fatal lines. Sanitized —
  header names only, never cookie values.
- `ws` declared as a direct dependency (was transitive via
  mqtt).

## Tests

- New `tests/fca-zk-mqtt-connect.test.js` (7 tests): UA
  fallback, endpoint sid/cid overwrite, 3.1.1 options shape,
  and real local-ws-server integration — upgrade subprotocol /
  UA / full cookie keys, CONNECT packet fields (3.1.1,
  username `s`/`d` matching query params), pre-CONNACK close
  logging (1008), upgrade rejection logging (403), and
  adapter-owned reconnect (single stop_listen,
  reconnectPeriod 0).
- Full suite: **300/300 pass** (293 baseline + 7 new);
  `node --check` clean on changed files.

## Honest limits

- Live FCA ZK MQTT is **unverified** until one careful zk test
  on the host; the bot stays on the nx engine meanwhile.
- If edge-chat still closes the connection, the new ws
  diagnostics (close code / upgrade status / subprotocol) will
  name the layer that refused it.


---

# ZK Bot v2.8.5 — tree-box design for all ZK commands

By ZK Zihad.

## Why

ZK Zihad supplied a new `help.js` with a simple tree-box
design and asked for every command design to match it:

```
┌───── TITLE ⬤
│ content line
├───── SECTION ⬡
│ Label: value
├─────────⬡
│ » ZK Bot • by ZK Zihad
└──────────⬤
```

## What changed

- `scripts/cmds/assets/zkBox.js` rewritten as the shared
  builder for this design (same `zkBox` / `simpleBox` /
  `errorBox` API, so callers change minimally):
  - First section opens with `┌───── TITLE ⬤`; later
    sections use `├───── SECTION ⬡` (short label headings
    are uppercased like help.js NAME / INFO / USAGE).
  - Every content line starts with `│ `; `{ label, value }`
    pairs render as `Label: value`; multi-line entries are
    split per line; `{ text, raw: true }` lines stay exact.
  - Footer renders as `├─────────⬡` + `│ » ZK Bot • by
    ZK Zihad`, closing with `└──────────⬤`.
  - Status icons (❌ ✅ ⚠️ 🚫 ⏳ ⭕) prefix the first content
    line inside the box; decorative icons no longer clutter
    the header. `errorBox` keeps its ❌ inside the box.
  - No wrapping or padding: long lines (URLs, lyrics,
    Arabic text) stay whole and Messenger wraps them.
    `wrapLine` / `displayWidth` remain exported for
    compatibility.
- All ZK-original commands now reply in this design:
  ping, botinfo, uptime, pending, effect, sticker, guard,
  namaz, quran, lyrics, songinfo, sing, video (via
  zkMedia), music, bump, noprefix, tiktok, anisearch,
  pinterest, fact, joke, quote, define, currency, calc,
  qr, wallpaper, meme, aniwallpaper. Most already routed
  through zkBox; the remaining plain replies were boxed:
  - `ping` "Pinging..." placeholder and `sticker` cover
    wait message now use `simpleBox`.
  - `music` cover+preview fallback body is boxed.
  - Attachment-failure notes in `tiktok`, `anisearch`,
    `pinterest`, `fact`, `meme`, and `aniwallpaper` are
    now extra sections inside the caption box instead of
    text appended after the frame.
- `help.js` is unchanged (it is the design reference).
  Upstream NTKhang commands are untouched; `prefix.js`
  keeps its effect behavior and text.
- Presentation only: command logic, APIs, cooldowns, and
  reply-approve flows are unchanged. Effect sends still
  carry the user's own text (that is the effect payload,
  not a bot-designed reply).

## Tests

- `tests/zk-box.test.js` rewritten for the tree frame:
  frame/section/footer lines, first-heading opening,
  no-wrap long lines, multi-line + raw entries, status
  icons, custom/removed footer; help list/details tested
  through the real `onStart` (category grouping, role
  filtering, alias resolution, unknown command, and full
  real-command coverage); uptime/pending frame checks.
- `tests/zk-commands-v270.test.js`: help no-prefix test
  updated to the new help (tree-box list, bare names in
  usage); harness now sets `global.utils` before loading
  help.js, matching the bot runtime.

## Honest limits

- Box alignment in Messenger's proportional font is
  unverified live; the tree frame does not depend on
  monospace alignment, so it should degrade gracefully.
- Live rendering of every command still needs a Messenger
  pass once the bot is back online.


---

# ZK Bot v2.8.4 — FCA ZK login-path fix + alias cleanup

By ZK Zihad.

## Why

On Render Singapore with the same fresh cookie, FCA ZK's login
failed (`dtsg surface=home ... class=checkpoint dtsgFound=no
markers=loggedIn+checkpoint title="Facebook"`) while the fca-nx
engine logged in within seconds and received messages. Same
account, same cookie, same region — the blocker was FCA ZK's
login request path, not Facebook's trust in the account.

## Diagnosis (ranked)

1. **Checkpoint false positive (primary).** Checkpoint detection
   matched the bare substring "checkpoint" anywhere in the raw
   HTML. Ordinary logged-in www home HTML contains that substring
   in script data, so a healthy page classified `checkpoint`.
   Worse, tokens were applied only on ok/unknown verdicts, so the
   false verdict also hid the fb_dtsg the page carried — the log's
   `dtsgFound=no` described session state after skipping
   extraction, not the page. The hunt then threw immediately
   without trying other surfaces.
2. **Page GETs sent the legacy XHR/form header shape**
   (Content-Type + Origin, no Accept, no sec-fetch-mode) — not a
   shape any browser navigation produces.
3. **Login used only the 5-key storage cookie subset**
   (c_user, xs, datr, fr, sb), discarding the rest of the exported
   cookie (dbln, presence, wd, dpr, fbl_st, wl_cbv, ...).
4. **Surface order/UA:** the heavy www home went first, and
   m.facebook.com was fetched with a desktop UA.

## Changes

- `fb-chat-api/src/zkForensics.js`: `collectPageMarkers` now also
  reports `strongLoggedIn` (USER_ID / CurrentUserInitialData
  payloads) and `checkpointStrong` (identity-confirmation content,
  checkpoint form/title, account locked/suspended/disabled
  notices). The bare-substring `checkpoint` flag remains for
  diagnostics only.
- `fb-chat-api/fca-zk/login.js`:
  - `classifyHomepage` — strong checkpoint evidence (incl.
    `/checkpoint/` final URL) decides checkpoint; an extracted
    fb_dtsg or strong logged-in payload decides ok; weak
    checkpoint substrings decide only when the page carries
    neither. Weak "Log out"/"Notifications" markers alone no
    longer prove ok (hunt continues).
  - `probeSurface` extracts fb_dtsg **before** the verdict and
    logs page-level `dtsgFound`; page fetches use the
    browser-navigation header profile; the mobile surface uses a
    mobile UA.
  - Surface order: me → messages → home → mobile → /ajax/dtsg/
    (least-challenging first).
  - A checkpoint verdict on one surface no longer aborts the
    hunt; it is thrown only if no surface yields a token. A real
    checkpoint still classifies checkpoint.
  - /ajax/dtsg/ uses the XHR header profile.
- `fb-chat-api/fca-zk/http.js`: header profiles — `navigation`
  (Accept: text/html..., Accept-Language, Upgrade-Insecure-
  Requests, sec-fetch-dest/mode/site/user navigate set, no
  Content-Type/Origin on GET) and `xhr` (Accept: */*, cors
  sec-fetch set). Default profile unchanged (proven legacy shape
  for GraphQL/form POSTs).
- `bot/login/login.js`: login now uses the **full exported cookie
  set** (deduped by key). Persistence and the checkpoint-quiet
  fingerprint keep the filtered 5-key subset, so stored state
  stays minimal and quiet-mode state survives this change.
- Alias cleanup: `musicsticker` removed from `sticker.js`
  (kept on `music.js`); `music` alias removed from `sing.js`
  (it collided with the `music` command name).

## Tests

- New `tests/fca-zk-login-path.test.js` (13 tests): checkpoint
  false-positive regression, real checkpoint still classified,
  /checkpoint/ URL wins over token presence, surface order,
  full cookie keys sent, navigation header shape, one-surface
  checkpoint not hiding next-surface tokens, http profiles.
- Updated 3 expectations in `tests/fca-zk-dtsg.test.js` /
  `tests/fca-zk.test.js` for the intentional behavior changes
  (weak markers → unknown, mobile UA, /me first).
- Full suite: 292/292 pass. `node --check` clean on all changed
  files.

## Honest limits

- Live FCA ZK login with the new path is **unverified** until one
  careful test on the host (the bot is live on nx; switching
  engines is itself a login attempt — do it once, deliberately).
- If Facebook serves a genuine account checkpoint, classification
  still reports checkpoint and quiet mode still governs retries;
  this release fixes FCA ZK misreading healthy pages, it cannot
  clear a real Facebook checkpoint.


---

# ZK Bot v2.8.3 — FCA ZK session-token refresh

By ZK Zihad. Original code throughout; the only borrowed thing is
the general idea (also used by other FCA arrangements) that
periodically refreshing session tokens keeps an established
session alive longer.

## Why

FCA ZK sessions previously sat untouched after login: fb_dtsg and
cookies were only refreshed at login time or by the login-time
`autoRefreshFbstate` write. When Facebook eventually expires an
idle session, the bot has to re-login — and login churn from a
datacenter IP is exactly what trips Facebook's checkpoint (see
v2.8.2 quiet mode). A gentle in-session refresh keeps the session
warm so re-logins are needed far less often.

## What changed

- New `fb-chat-api/fca-zk/tokenRefresh.js` (original ZK code):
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
    sanitized (`[FCA ZK] token-refresh ...`, no values).
    Auth/checkpoint failures stop the timer and hand over to the
    existing recovery path; network failures simply wait for the
    next cycle. The refresher never retries a dead session.
- `fb-chat-api/fca-zk/index.js` wires the lifecycle: refresh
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


---

# ZK Bot v2.8.1 — FCA ZK request-layer wire fix

## Root cause

FCA ZK's GETs to `https://www.facebook.com/` (and `/messages/`, `/me`,
`m.facebook.com`) returned HTTP 400 "Error" with the same appstate
fca-nx logged in with minutes earlier. The session was fine; the
requests were malformed.

Local echo-server comparison against the proven legacy transport
(`fb-chat-api/utils.js`, `request` + tough-cookie jar) isolated it:

- **Undici `fetch` forcibly sends `sec-fetch-mode: cors`** and
  forbids overriding it or setting `Host` (verified on the wire:
  setting `navigate` still produced `cors`). A top-level navigation
  GET carrying `sec-fetch-mode: cors` is a contradictory shape, and
  Facebook's edge answers it with HTTP 400. The legacy transport
  sends no `sec-fetch-mode` at all.
- Header shape also diverged: ZK sent `Accept`/`Accept-Language`
  and no `Referer`/`Origin`/`Host`/`sec-fetch-site` on GETs; legacy
  sends `Content-Type`, `Referer`, `Host`, `Origin`, `User-Agent`,
  `Connection`, `sec-fetch-site: same-origin` on every method.
- Cookie header **values** were byte-identical to legacy, but the
  ordering differed (alphabetical tiebreak vs tough-cookie's
  path-length + creation order).

## Fixes

- `fb-chat-api/fca-zk/http.js` — new Node http/https transport
  (original code) reproducing the legacy wire shape: legacy header
  set on every request, `Accept-Encoding: gzip, deflate` with zlib
  decompression, manual redirect loop with per-hop Set-Cookie
  capture, multipart serialisation with boundary, socket timeouts.
  `deps.fetchImpl` remains an explicit test seam only; live traffic
  never uses undici fetch.
- `fb-chat-api/fca-zk/session.js` — `headerFor` ordering now matches
  tough-cookie (longest path first, then insertion/creation order),
  so the Cookie header byte-equals the legacy jar's for the same
  appstate.
- HTTP 400 forensics: on a 400 the client logs
  `[FCA ZK] http 400 host=… path=… method=… cookieKeys=… headerNames=…`
  — key/header **names only**, never values.

## Tests

- New `tests/fca-zk-http-wire.test.js` (7 tests): Cookie header
  byte-equality vs the legacy jar, www/m domain matching, wire
  header shape (no `sec-fetch-mode`, legacy set present, `xs`
  verbatim), gzip + redirect cookie capture, 400 diagnostics
  content, multipart round-trip, form POST shape.
- Full suite: 259/259 pass. `node --check` clean on changed files.

## Unverified (needs the live deploy)

That Facebook now accepts FCA ZK's homepage GET (expect
`dtsg surface=home status=200 … dtsgFound=yes`, then
`getSeqID step=batch ok=yes` → MQTT healthy). If a 400 persists,
the new diagnostic line shows exactly which cookie keys and header
names went out.


---

# ZK Bot v2.8.0 — Effect + music sticker upgrade

## What changed

### Effects: 5 → 14 (FCA ZK + adapter + commands)

The effect catalog now lives in one place
(`fb-chat-api/src/zkTextEffects.js`, `EFFECT_CATALOG`) and is
mirrored by the command helper (`scripts/cmds/assets/zkFca.js`):

| Effect | Kind | Wire id | Verified | Fallback |
|---|---|---|---|---|
| love | text | 1 | yes | 1 |
| gift_wrap | text | 2 | yes | 2 |
| fire | text | 3 | yes | 3 |
| celebration | text | 4 | yes | 4 |
| magic | text | 5 | yes | 5 |
| halloween | seasonal | 6 (candidate) | no | 3 (fire) |
| nom_nom_dash | seasonal | 7 (candidate) | no | 4 (celebration) |
| new_years | seasonal | 8 (candidate) | no | 4 (celebration) |
| valentines_day | seasonal | 9 (candidate) | no | 1 (love) |
| anti_valentines | seasonal | 10 (candidate) | no | 3 (fire) |
| avatar_love | avatar | — | no | 1 (love) |
| avatar_anger | avatar | — | no | 3 (fire) |
| avatar_laugh | avatar | — | no | 4 (celebration) |
| avatar_cry | avatar | — | no | 5 (magic) |

Honesty notes:

- Ids 1–5 are the long-standing numeric `text_effect` ids.
  Seasonal candidate ids (6–10) are **best-effort and
  unverified**: FCA ZK tries the candidate first and, on a
  non-session failure, retries once with the verified
  fallback id; the adapter's plain-send fallback still sits
  behind that, so a wrong candidate can never lose a message.
- Avatar effects are not plain text effects in Messenger —
  the client animates the sender avatar. FCA ZK emulates
  them by attaching the bot avatar image and applying the
  closest verified text effect. On fca-nx the native
  `AVATAR_*` names pass through; seasonal names degrade to
  the closest nx effect; magic still sends plain on nx.
- Unknown effect names resolve to a plain send, never an
  error. Effect animation rendering remains Meta
  client/server-dependent.

### Commands

- **`_effect`** (v2.0): `_effect list` shows all 14 effects
  grouped by kind; `_effect <name> <text>` sends with
  ⏳ → ✅/❌ reaction feedback; avatar effects work with no
  text (`_effect avatar_love`).
- **`_uptime`**: the report now goes out with a **random
  avatar effect** (plain fallback inside the send helper)
  plus ⏳ → ✅/❌ reaction feedback.
- **`prefix`** (upstream file, NTKhang author credit kept —
  minimal ZK patch): reset/confirm/success/myPrefix replies
  use a **random text effect** via `sendWithEffect` with
  plain fallback. The confirm flow now registers its
  reaction handler from the send result's messageID.
- **`_music`** (new, aliases `musicsticker`, `ms`):
  `_music <song>` sends the best match as a music sticker;
  `_music -c <n> <song>` lists n matches with cover
  thumbnails — reply with a number to send that track
  (5-minute list TTL). Reaction feedback + zkBox errors.
  `_sing` is unchanged.

### Music engine surface (FCA ZK)

`fb-chat-api/fca-zk/music.js` adds `api.searchMusic` and
`api.sendMusicSticker` (also exposed through the zkEngine
adapter on nx/legacy with the same fallback behavior):

- `searchMusic`: best-effort Facebook GraphQL music search
  with generic result extraction; any non-session failure
  falls back to the **iTunes Search API**. Resolves
  `{ tracks, source, rateLimited }` — a Facebook rate limit
  maps to `rateLimited: true` (class `rate-limit`, code
  `RATE_LIMITED`) while iTunes still answers. Auth/checkpoint
  verdicts stay authoritative.
- `sendMusicSticker`: tracks with an `fbMusicId` first try
  the native Messenger music-sticker payload (best effort —
  **the exact live payload is unverified until deploy
  test**); any failure, or no `fbMusicId`, falls back to a
  cover image + preview audio attachment send with a
  caption, so the user always receives something musical.

### Reaction feedback helper

`zkFca.withReactionFeedback` sets ⏳ on the triggering
message while work runs, then ✅/❌. Reactions are cosmetic:
every failure is swallowed.

## Tests

New `tests/zk-effects-music.test.js` (21 tests): catalog
resolution/aliases, verified vs fallback ids, reaction
feedback order, avatar attachment shape (command helper and
ZK sender), seasonal fallback retry, unknown-effect plain
send, adapter mapping on zk/nx, iTunes mapping, FB
rate-limit fallback, FB track extraction, native sticker
success/fallback, effect/uptime/prefix command wiring, and
the music list → reply-to-choose flow.

## Unverified (needs live deploy test)

- Seasonal candidate ids 6–10 and whether Facebook accepts
  them from this session.
- Avatar effect appearance in real Messenger clients.
- The native music-sticker payload (`music_sticker_id` /
  `song_id`) against Facebook's current backend, and the
  Facebook GraphQL music-search shape. Fallbacks cover both.


---

# ZK Bot v2.7.3 — FCA ZK fb_dtsg round 2

## Live failure this fixes

On Render with `ZK_FCA_ENGINE=zk`, getSeqID (batch AND the
graphql fallback) returned **HTTP 200 with a non-JSON body**,
`dtsgFound=no`, `shape=none`. "zk login OK" was shallow: the
session never held an fb_dtsg, so every GraphQL post went out
tokenless and Facebook answered 200 with an HTML page, which the
parser rejected as non-JSON and the probe collapsed to
`class=network`.

Root causes:

1. `classifyHomepage` returned `"ok"` whenever a `c_user` cookie
   existed — no fb_dtsg, no logged-in markers required. Login
   "succeeded" with no token at all.
2. Token surfaces were fetched with the bot config UA (Android
   Chrome). Facebook serves a token-poor page shape to mobile UAs
   on www; the DTSGInitData script data the extractor needs is a
   desktop-page feature.
3. Non-JSON GraphQL bodies carried no forensics — a login page, a
   checkpoint and a consent wall were indistinguishable in logs.

## Fixes

### fb_dtsg extraction (`fb-chat-api/fca-zk/login.js`)

- Named patterns (`extractFbDtsgWithPattern`): anchored
  `["DTSGInitData",[],{"token":...}]` /
  `["DTSGInitialData",...]` first (the exact homepage script
  shape), then 2000-char windows, escaped-JSON variant, `dtsg`
  object, input variants, `fb_dtsg`/`fbDtsg` JSON. The matched
  pattern **name** is logged; the value never is.
- Multi-surface hunt with a **desktop UA** on every fetch:
  `www.facebook.com/` → `/messages/` → `/me` → `m.facebook.com/`
  → `/ajax/dtsg/?__a=1` (JSON `payload.token`, HTML fallback).
  Each surface logs a sanitized line: status, path, class,
  `dtsgFound`, pattern, marker flags, sanitized title.
- Login fails classified instead of shallow-OK: checkpoint →
  `checkpoint`; login form / `/login` redirect / lost `c_user` /
  no token **and** no logged-in markers → `auth`
  (`dtsg_and_markers_absent`); markers present but no token on
  any surface → `unknown` (`dtsg_not_found`). `classifyHomepage`
  `"ok"` now requires logged-in markers or a token; a bare 200
  page is `"unknown"` and the hunt moves to the next surface.
- `refreshFbDtsg` runs the same hunt (stale token cleared first,
  restored if every surface fails on network).

### GraphQL correctness (`http.js`, `graphql.js`)

- Common form matched to the proven legacy `makeDefaults` field
  set: `__user`, `__a=1`, `__req` (base36 counter), `__rev` +
  `__spin_*` when a revision is known, `fb_dtsg`,
  `jazoest = "2" + sum(char codes)`, `av`, and `lsd` when held
  (never a present-but-empty `lsd=`).
- POSTs now carry `Origin: https://www.facebook.com` alongside
  the existing Referer; `X-FB-Friendly-Name` already set.
- `for(;;);` stripping tolerates spacing variants and repeats.
- **Non-JSON forensics**: parse failures attach
  `{contentType, bodyLength, title (sanitized), loginForm,
  checkpoint, dtsgPresent}` to `zkDiag` and the getSeqID log
  line (`ct=… len=… loginForm=… checkpoint=… dtsgPresent=…
  title="…"`). Classification: login form → `auth`, checkpoint
  markers → `checkpoint`, else `unknown` (429/5xx keep their
  classes).
- `getSeqID` runs one multi-surface dtsg refresh first when the
  session holds no token; auth/checkpoint verdicts from the
  refresh throw immediately.

## Tests

- New `tests/fca-zk-dtsg.test.js`: **13/13 pass** — pattern
  names, no-shallow-ok classification, login auth/unknown
  failure modes, /me and /ajax/dtsg/ success paths, desktop-UA
  assertion, jazoest sum, common-form completeness, `for(;;);`
  variants, body forensics (login→auth, checkpoint→checkpoint),
  getSeqID non-JSON diag, refresh-before-GraphQL.
- Full suite **231/231 pass**; `node --check` clean on 268 JS
  files. Boot smoke (no cookie, `ZK_FCA_ENGINE=zk`): healthz
  200, `/uptime` truthfully `can't login`, waiting-mode retry
  intact.

## Unverified (needs the live deploy)

Deploy with `ZK_FCA_ENGINE=zk` and watch for
`dtsg surface=home … dtsgFound=yes pattern=dtsg-init-anchored` →
`login ok` → `getSeqID step=batch ok=yes … dtsgFound=yes`. If a
surface still misses, its log line now names the class, markers
and title (e.g. a consent wall or a login redirect), and any
non-JSON GraphQL body reports its content-type/length/title
instead of a bare `class=network`.


---

# ZK Bot v2.7.2 — FCA ZK MQTT Listener Fix

**Date:** 2026-12-18
**Author:** ZK Zihad

## What was broken

With `ZK_FCA_ENGINE=zk` on Render the FCA ZK login succeeded, but
the session probe was inconclusive and every listen generation
stopped ~1 s later as `class=network` — no healthy listener, no
messages. The same cookie/session worked on fca-nx, so the
session itself was valid; FCA ZK's messaging probe and MQTT
connect parameters were at fault.

## Root causes found

1. **getSeqID used the wrong GraphQL surface.** FCA ZK POSTed
   `doc_id` + `variables` (Relay style) to `/api/graphql/`. The
   Lightspeed seq doc `3336396659757871` is served by
   `/api/graphqlbatch/` with a `queries` batch param
   (`o0.query_params`) — the shape the proven legacy probe uses.
   The Relay-style request returns no `sync_sequence_id`, so the
   probe failed and every listen generation died at seq
   resolution, collapsed to a generic network stop.
2. **MQTT connect parameters missed gateway requirements.** The
   WSS endpoint had no `cid` (device GUID) param and an uppercase
   default region; the username payload used a bare hex token as
   the device id `d` (not a GUID), a string session id, and
   lacked the `a` (user agent) / `aids` fields; `wsOptions`
   lacked the legacy `origin` / `protocolVersion: 13` /
   `binaryType` / `Referer` / `Host` settings.
3. **Connect order and sync flow.** The seq id was resolved only
   after connecting, the sync-queue publish waited on SUBACKs
   and went out at qos 0, `/foreground_state` and
   `/set_client_settings` were never published, and `/t_ms` only
   counted as healthy when the payload carried a `deltas` array.

## Fixes

- **graphql.js:** getSeqID now POSTs the batch form (`av` +
  `queries`/`o0.query_params`, `includeDeliveryReceipts: false`)
  to `/api/graphqlbatch/`, parses concatenated batch objects,
  honours `error_results` / `successful_results`, and falls back
  to the single-doc `/api/graphql/` path only for
  unknown/network batch failures (auth/checkpoint/rate-limit
  verdicts are authoritative). Empty `lsd=` is no longer sent.
- **Diagnostics:** every probe/connect step logs a sanitized
  `[FCA ZK]` line — step, HTTP status, FB error code, class,
  `dtsgFound`, response-shape flags, connack return code,
  endpoint host/path/region (sid/cid presence only). Errors
  carry `zkDiag` forensics; no cookie/token values are logged.
- **mqtt.js:** endpoint gains `cid` + lowercase region; username
  `s` is numeric, `d` is a GUID, `a`/`aids` added; wsOptions
  aligned with the proven legacy set (origin, protocolVersion
  13, binaryType, Referer, Host); keepalive 60 + reschedulePings.
  The seq id resolves **before** connecting; subscriptions are
  fire-and-forget with SUBACK diagnostics; the sync queue
  publishes at qos 1 followed by `/foreground_state` and
  `/set_client_settings`; any parseable `/t_ms` payload marks
  the listener healthy, with a 25 s no-sync timeout that fails
  as a diagnosed network error. CONNACK refusals classify by
  return code (4/5 → auth/session-dead, 3 → network).
- **http.js / login.js / session.js:** GraphQL forms only carry
  `__rev`/`__spin_*` when a real revision was extracted
  (SiteData `revision` pattern added; `spinB` stored); the
  session device id is a UUID.

## Tests

- New `tests/fca-zk-mqtt-fix.test.js` (13 tests): batch form
  fields, concatenated-batch parsing, 1357004→auth /
  1357001→checkpoint with no fallback, unknown→graphql fallback,
  SEQ_NOT_FOUND diagnostics, username/endpoint/sync-payload
  builders, connack classification, seq-before-connect ordering,
  qos-1 sync publish, `/t_ms`-without-deltas healthy,
  session-dead without connecting, connack-refusal
  session-dead, `/t_ms` timeout diagnostics. No secret values
  appear in diagnostic lines.
- Full suite and `node --check` results are recorded in the
  v2.7.2 delivery report.

## Notes

- Live verification still required: deploy with
  `ZK_FCA_ENGINE=zk` and watch for
  `getSeqID step=batch ok=yes`, `mqtt step=connack returnCode=0`,
  `mqtt step=t_ms ok=yes`, then test `_ping` / `_effect` /
  `_sing` / `_pending`. The new step diagnostics name the exact
  failing stage if anything still refuses.


---

# ZK Bot v2.7.1 — Bump (Forward) Command

**Date:** 2026-12-18
**Author:** ZK Zihad

## What is new

### `_bump` — message forward command (original, by ZK Zihad)

Reply to any message with `_bump` to forward it:

| Usage | Effect |
|---|---|
| `_bump` (reply) | Forwards to the bot admin's inbox (first `adminBot` UID) |
| `_bump <threadID>` (reply) | Forwards to that thread/group |
| `_bump all` (reply) | Forwards to all threads the bot is in — **bot admin only**, capped at 20 threads, 800 ms delay between sends, source thread excluded, sent/failed count reported |

Aliases: `forward`, `fwd`. Category: `utility`. Role 0 (the `all` mode checks bot-admin inside the command).

### Forwarding behaviour

- Text is preserved with a small `↪️ Forwarded by <name>` header line.
- Attachments (photo, animated image, video, audio, file) are re-sent via `getStreamsFromAttachment`; if the attachment fetch fails, the text is forwarded with a note instead of failing silently.
- Stickers are forwarded as stickers where the engine supports it; on failure the command retries as text with a note.
- Confirmation box names the destination (group name or `admin (<name>)`).
- Used without a reply → usage box explaining the three modes.
- Errors are classified (checkpoint / auth / rate-limit / network / unknown) with a friendly Banglish hint box.

### Rate limits

- Single forward: 30 s per-user cooldown.
- `_bump all`: 5 min per-user cooldown.
- Cooldowns are in-memory (reset on restart) and reported with the remaining wait time.

## Tests

- New `tests/zk-bump.test.js` (10 tests): config/author, no-reply usage, explicit-thread forward, default admin forward, attachment forward + text fallback, sticker forward, `_bump all` admin gate + 20 cap + source exclusion + send delays, per-user cooldowns, classified error box, helper units.
- Full suite and `node --check` results are recorded in the v2.7.1 delivery report.

## Notes

- Live Messenger verification (real attachment/sticker forward, `_bump all` against the real thread list) happens on the next deploy.
- `config.json` / `account.txt` untouched.


---

# ZK Bot v2.7.0 — New Commands Batch

**Author:** ZK Zihad
**Date:** 2026-12-18

## Ki add hoise

14 ta notun original command add hoise — shob gulor author **ZK Zihad**, reply simple ZK box style e, error hole graceful box reply (bot crash kore na). Attachment pathanor age size check hoy (image 25MB, video 83MB limit), attachment fail hole direct link fallback ache jekhane somvob.

| Command | Kaj | Source / API | Live test |
|---|---|---|---|
| `_noprefix on/off/status` | Thread e prefix chara command on/off (group admin) | Local thread data + dispatcher | Mock dispatcher test pass |
| `_tiktok <link>` | TikTok video download (HD/no-watermark age) | TikWM `POST https://www.tikwm.com/api/` | ✅ HTTP 200, `code: 0`; HD video actual download verified (2,988,909 bytes, video/mp4) |
| `_tiktok search <word>` | TikTok video search list | TikWM `POST /api/feed/search` | ⚠️ Test environment theke Cloudflare 403; code e search-page fallback ache, host IP te cholte pare |
| `_anisearch <name>` | Anime score/episodes/status/synopsis + cover | Kitsu `GET https://kitsu.io/api/edge/anime` | ✅ HTTP 200 (Jikan test env theke unreachable, AniList 403 — tai Kitsu) |
| `_pinterest <word> [1-4]` | Pinterest pin image search | Pinterest `BaseSearchResource` public JSON | ✅ HTTP 200 with X-Pinterest headers; pin image actual download verified (46,212 bytes JPEG) |
| `_fact` / `_fact api` | Random fact | Local 56-fact list; optional Useless Facts API | ✅ API HTTP 200; local fallback ache |
| `_joke` | Random clean joke | Local 48-joke list (Bangla Roman + English) | Local test pass |
| `_quote` | Random motivational quote | Local 44-quote list | Local test pass |
| `_define <word>` | English meaning/pronunciation/example/synonym | Dictionary API `api.dictionaryapi.dev` | ✅ HTTP 200 |
| `_currency 100 USD BDT` | Currency convert | `open.er-api.com/v6/latest/<BASE>` | ✅ HTTP 200; 1h rate cache |
| `_calc <expression>` | Safe calculator | Local parser (no eval) | Parser test pass |
| `_qr <text/link>` | QR code image | QRServer `api.qrserver.com` | ✅ HTTP 200 PNG |
| `_wallpaper [seed]` | Random HD wallpaper | Lorem Picsum `picsum.photos/seed/.../1920/1080` | ✅ HTTP 200 JPEG |
| `_meme` | Random SFW meme | Meme API `meme-api.com/gimme` | ✅ HTTP 200; NSFW/spoiler skip kore |
| `_aniwallpaper [category]` | SFW anime image | nekos.best `api/v2/<category>` | ✅ HTTP 200 with `ZKBot/2.7` User-Agent (browser UA te 403) |

Shared helper: `scripts/cmds/assets/zkWeb.js` — timed fetch, JSON/text/buffer read, size-limit download, temp file cleanup, attachment send, error wording. Test e fake fetch diye chalano jay.

## No-prefix implementation detail

- `_noprefix on` thread data te `data.noPrefix=true`, `data.prefix=""`, ar `data.prefixBeforeNoPrefix=<ager prefix>` save kore. `_noprefix off` ager prefix restore kore (ager ta global default hole `data.prefix=null` diye global default e fire jay).
- `utils.getPrefix()` ekhon no-prefix thread er jonno `""` return kore (age empty string default e fallback korto).
- Dispatcher (`bot/handler/handlerEvents.js`): no-prefix thread e message er prothom word real command/alias holei command chole; normal chat message e command-not-found spam hoy na. Purono/global prefix diyeo command cholbe (jemon `_help`), ar `removeCommandNameFromBody` duita form ei thikmoto strip kore. Prefix regex ekhon escaped, tai special-character prefix eo bhangbe na.
- Global-ban warning (`bot/login/login.js`) no-prefix thread e shudhu actual command word ei warn kore, prottek chat line e na.
- `_prefix reset` ba notun prefix set korle no-prefix mode auto off hoye jay. `_help` no-prefix thread e `(no prefix)` dekhay ar command naam prefix chara list kore.
- Permission: `_noprefix` role 1 (group admin / bot admin) — `prefix.js` er thread-prefix change er motoi thread-level setting, kintu admin chara keu bodlate parbe na.

## Calculator safety

`_calc` eval use kore na. Nijer tokenizer + recursive-descent parser: `+ - * / % ^`, parentheses, unary +/-, `pi/e/tau`, `sqrt/abs/floor/ceil/round/sin/cos/tan/log/ln/min/max`. Division by zero, unknown name, boro exponent, lomba expression — shob graceful error. Angle radian e.

## Test

- Notun `tests/zk-commands-v270.test.js` (23 test): config/author/category, zkWeb JSON/Cloudflare/size-limit, noprefix toggle + `getPrefix` + real dispatcher (bare command, prefixed command, normal chat silent, unknown prefixed command), TikTok download/search fallback, Kitsu anime, Pinterest JSON, fact/joke/quote list size, define 404, currency cache, calc parser safety, QR/wallpaper/meme/aniwallpaper attachment flow.
- Live API test (2026-12-18): TikWM download, Kitsu, Pinterest BaseSearchResource, Dictionary, open.er-api, QRServer, Picsum, Meme API, nekos.best, Useless Facts — shob HTTP 200. TikWM search test environment e Cloudflare 403 (fallback ache). Jikan test environment theke unreachable ar AniList 403, tai anime source Kitsu.
- Full suite: **195/195 pass**. `node --check`: 264 file, 0 failure. Live Messenger e attachment rendering deploy er por confirm korte hobe.


---

# ZK Bot v2.6.0 — Simple Design Update

**Author:** ZK Zihad
**Date:** 2026-12-18

## Ki bodleche

### 1. Notun simple box design (`scripts/cmds/assets/zkBox.js`)
Shob ZK custom command er reply ekhon ekta clean framed box e ashe — ZK Bot er nijer design (title, section, footer `ZK Bot • by ZK Zihad`). Lomba line auto word-wrap hoy; URL/Arabic er moto lomba token majhkhane kata hoy na. Instruction phrase gulo (jemon pending er reply-approve hint) `raw` line hishebe exact thake.

Box design apply hoise ei command gulote:
- `uptime` — Runtime / System (CPU model + cores, RAM used/total %, bot memory, platform, Node, load) / Bot (commands, users, threads count jekhane pawa jay)
- `ping`, `botinfo`, `guard` (status, tips, backup)
- `namaz`, `quran`, `lyrics`, `songinfo`
- `pending` — list, confirmation, error, usage, expiry
- `effect`, `sticker` — list, usage, cover card caption, error
- `sing`/`video` — download status, search result list, final file caption, error (via `zkMedia.js`)
- `help` — full list, command details, search

### 2. Help ekdom simple (`scripts/cmds/help.js`)
- `_help` (aliases: `menu`, `commands`, `cmds`) ekhon **ekbare shob command er list** dey — category onujayi sajano, prottek command er naam + chhoto description, ekta simple box e.
- Reply diye number deya, category open, page page ghora — shob jhamela baad.
- `_help <command>` — oi command er details (description, category, permission, cooldown, aliases, author, usage) same box style e.
- `_help search <word>` — filtered list.
- List onek lomba hole (6000 character er beshi) plain vabe 2 ta message e vag hoy — page number nai.

### 3. Author credit
- Shob original ZK command file e author **ZK Zihad**: help, sing, video, ping, botinfo, effect, sticker, guard, namaz, quran, lyrics, songinfo, uptime, pending. ZK asset header guloteo (zkBox, zkFca, zkMedia) ZK Zihad credit ache.
- Upstream NTKhang command file gulor author **NTKhang ei rakha hoise** (license credit) — ogulo bodlano hoy nai.

## Scope note
Ei design shudhu ZK custom command gulor jonno. Upstream NTKhang command gulor decorative reply jemon chilo temon e ache — ogulo te box design apply kora hoy nai.

## Test
- Notun `tests/zk-box.test.js` (14 test): box frame/wrap/sections/footer, lomba token safety, help full list e shob command naam, details/search box, original file gulote author ZK Zihad, upstream file e NTKhang credit, uptime/pending box output.
- Full suite: 172/172 pass. `node --check`: 248 file, 0 failure.
- Live Messenger e box er visual look deploy er por confirm korte hobe (proportional font e border alignment ektu edik-odik hote pare).


---

# ZK Bot v2.5.0 — FCA ZK (nijer original engine)

## Ki hoiche

ZK Bot ekhon **nijer FCA engine** peye geche: **FCA ZK**, ZK Zihad er
original implementation (`fb-chat-api/fca-zk/`). Eta fca-nx ba legacy
fb-chat-api theke copy kora na — protocol fact (appstate login,
`fb_dtsg` extraction, GraphQL getSeqID, MQTT sync) theke scratch
theke lekha.

Engine selection `ZK_FCA_ENGINE` diye:

| Value | Engine |
|---|---|
| `nx` (**default**) | fca-nx 7.7.0 (live-proven) |
| `zk` | FCA ZK — original engine (opt-in) |
| `legacy` | bundled ZK fb-chat-api |

**Default ekhono nx.** ZK engine mock test e pass koreche, kintu real
Messenger session e live test baki. Live test pass korle (login,
session verify, `_ping`, `_effect`, `_sing`, `_pending`) default zk
hobe. Load fail hole fallback chain: **zk → nx → legacy** (log shoho).
Auth/checkpoint login fail hole onno engine e fall-through hobe na —
extra login attempt checkpoint aro kharap kore; recovery
`zkRecovery` handle kore (v2.4.0 gentle policy).

## FCA ZK te ki ki ache

- **Login/session:** appstate cookie jar (domain/path/secure/expiry),
  homepage + messages page theke multi-pattern `fb_dtsg` extraction
  (DTSGInitData shoho), checkpoint/auth/network classification,
  cookie value kokhono log hoy na.
- **GraphQL:** getSeqID doc `3336396659757871` (INBOX/PENDING/OTHER
  tags), FB error code classification (1357004 auth, 1357001
  checkpoint, rate-limit), dtsg stale hole ekbar refresh-retry.
- **MQTT listen:** WSS `edge-chat.facebook.com`, seq-id sync queue,
  `/t_ms` healthy signal, delta parsing GoatBot event shape e:
  message, message_reply, message_reaction, message_unsend,
  log events (join/leave/name/image/icon/color/nickname/admins),
  typing, presence, read receipt. Group message e participant roster
  enrichment (all/ban command er jonno).
- **Send:** MQTT `/send_message2` ack tracking shoho; ack timeout hole
  adapter HTTP `/messaging/send/` fallback kore. Text effects numeric
  1–5 — **magic (5) ZK engine e ache** (nx e magic plain jeto).
  Sticker, mentions (`profile_xmd`), reply, emoji size, location,
  URL share, attachment upload (`/ajax/mercury/upload.php`).
- **Info:** `getUserInfo`, `getThreadList`, `getThreadInfo`
  (database j shape chay: adminIDs object, nicknames, emoji,
  threadTheme), `getEmojiUrl`, `resolvePhotoUrl`.
- **Actions:** reaction, unsend, markAsRead/Delivered/Seen/ReadAll,
  `handleMessageRequest` (_pending), add/remove user, nickname,
  title, thread color/emoji, group image, avatar, admin status,
  createNewGroup, typing indicator (dual contract).
- **Adapter:** v2.3.6 lifecycle semantics preserved — serialized
  start/stop, generation guards, probe handover (verify er healthy
  listener main listen adopt kore), watchdog `isMqttConnected` diye.
  ZK raw listener o stop-serialization mane (stop shesh na hole notun
  connect na).

## Required API inventory (grep theke)

Bot actually call kore: `sendMessage` (attachment/effect/sticker/
mentions/reply), `listenMqtt`, `sendTypingIndicator`,
`getCurrentUserID`, `getAppState`, `getUserInfo`, `getThreadInfo`,
`getThreadList`, `handleMessageRequest`, `markAsRead/Delivered`,
`setMessageReaction`, `unsendMessage`, `changeNickname`, `setTitle`,
`changeThreadColor/Emoji`, `changeGroupImage`, `changeAvatar`,
`addUserToGroup/removeUserFromGroup`, `resolvePhotoUrl`,
`refreshFb_dtsg`, `setOptions`, `zkVerifyMessagingSession`,
`zkSendHttp`, `httpPostFormData`. Shob cover kora hoiche.

## Known gaps (fca-nx surface er tulonay)

- Bot use kore na emon legacy method (`getFriendsList`, `getUserID`,
  `getThreadHistory`, `searchForThread`, poll, block/unfriend ityadi)
  FCA ZK v1 e explicit classified stub — crash na kore clear error
  dey. Dorkar hole pore implement hobe.
- `markAsDelivered`, `changeAvatar`, `changeAdminStatus`,
  `createNewGroup` best-effort endpoint use kore; live verify baki.
- Thread-info GraphQL doc id ar MQTT `/send_message2` payload shape
  live session e verify baki (mock test e pass).
- `getEmojiUrl` Facebook CDN er bodle Twemoji asset dey (same
  codepoints; FB emoji URL guess kore 404 risk neya hoyni).
- E2EE chat receive hoy na (nx engine er motoi limitation).
- Proxy option accept kore kintu apply kore na (Node fetch e built-in
  proxy nai).

## Tests

- Notun `tests/fca-zk.test.js`: 19 test — session/cookie jar, login
  (success/checkpoint/auth/messages-fallback), getSeqID (success/
  1357004/dtsg-retry), MQTT delta parsing, adapter probe handover,
  stop serialization, MQTT ack + magic=5, HTTP fallback form fields,
  attachment upload, info shapes, actions forms, engine fallback
  chain. Shob pass.
- Full suite: **158/158 pass**. `node --check`: 246 file, 0 fail.
- Boot smoke (`ZK_FCA_ENGINE=zk`, cookie chara): waiting mode,
  `/healthz` 200, `/uptime` truthful `can't login`.

## Live verification (baki)

Bot account Facebook verification clear hole: Render e
`ZK_FCA_ENGINE=zk` set kore ekbar deploy, log e `FCA engine: zk`,
`Session verified for messaging`, `[ZK Listen] healthy` check, tarpor
Messenger e `_ping`, `_effect magic Hello`, `_sing`, `_pending`
test. Pass korle default zk hobe; fail hole env `nx` te ferot
(fallback chain o ache).

## Changed paths

- New: `fb-chat-api/fca-zk/{index,session,http,login,graphql,info,events,mqtt,send,actions}.js`,
  `tests/fca-zk.test.js`, `CHANGELOG_v2.5.0.md`
- Modified: `fb-chat-api/zkEngine.js` (zk engine + fallback chain +
  numeric effects), `package.json`/`package-lock.json` (2.5.0),
  `fb-chat-api/package.json` (2.5.0), `.env.example`, `render.yaml`
  (comment; value `nx` unchanged), `README_ZK.md`,
  `fb-chat-api/FCA_ZK.md`
- `config.json` / `account.txt` untouched.


---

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


---

# ZK Bot v2.3.9 — pending: reply-with-number approve (by ZK Zihad)

ZK Zihad asked: after `_pending` shows the list, replying to that
list message with just a number should approve that request.

## `scripts/cmds/pending.js` (v1.1)

- The pending list now registers an `onReply` handler using the
  repo's GoatBot convention (`global.GoatBot.onReply` keyed by the
  list message's ID, `commandName: "pending"`, `author` = the admin
  who ran `_pending` — same pattern as `help.js`/`dhbc.js`).
- List footer now says: "Reply diye number dao — approve hoye jabe
  (reject korte: reject <number>)", with the direct
  `approve/reject <number>` commands kept as fallback.
- Reply grammar (`parseReplyAction`):
  - bare number `1`–`10` → approve that entry
  - `approve <n>` / `a <n>` → approve
  - `reject <n>` / `r <n>` → reject
  - anything else → ignored silently (unrelated chat on the list
    message gets no bot reply)
- Only the admin who created the list may act via reply. Another
  user's number reply gets a short "Shudhu admin approve korte
  parbe" denial; their unrelated replies stay silent. (The
  handler's role-2 gate for `onReply` still applies first.)
- Out-of-range numbers get a hint ("9 number e kono thread nai
  (mot 3 ta)…") and the list stays active for a correct reply.
- After a successful approve/reject via reply: confirmation is
  sent, then the refreshed list (remaining requests, renumbered)
  with a fresh `onReply` registration — or "Ar kono pending
  request nai" when none remain. One active list per
  thread+admin: a new list replaces the previous registration,
  and direct `approve/reject` commands clear any stale list.
- Expired lists (older than the 5-minute TTL) reply with an
  expiry hint instead of acting on stale numbers. API errors are
  classified as before and keep the list active for retry.

## Docs / version

- `README_ZK.md`: `/pending` row + file list updated.
- Version bumped to 2.3.9 (`package.json`, `package-lock.json`,
  `fb-chat-api/package.json`). No dependency changes.

## Tests

- `tests/zk-uptime-pending.test.js`: 9 new tests — reply grammar,
  onReply registration + footer, single-active-list replacement,
  bare-number approve with refresh/renumber, `reject <n>`,
  last-request "none remain" + registration cleanup, non-owner
  denial/silence, out-of-range hint, classified API error with
  list kept active.
- Full suite: **115/115 pass** (106 prior + 9 new); `node --check`
  clean on all 231 JS files.

## Unverified (needs live deploy)

- Real Messenger reply-to-message flow against Facebook's current
  backend (mock-tested only): admin replies "1" to the list in a
  group and the request moves to the inbox, followed by the
  refreshed list.


---

# ZK Bot v2.3.8 — uptime + pending commands (by ZK Zihad)

User reported the `uptime` and `pending` command files were missing.
Both are written from scratch (no code copied from other forks).

## New commands

- **`scripts/cmds/uptime.js`** — `_uptime` (aliases `_upt`, `_runtime`, role 0, category `info`):
  bot runtime (d/h/m/s), start time in Asia/Dhaka, message latency
  (`Date.now() - event.timestamp` when sane), Node version, RSS/heap
  memory, platform/arch, CPU cores and 1/5/15m load average. No external APIs.
- **`scripts/cmds/pending.js`** — `_pending` (alias `_pend`, role 2 bot admin,
  category `owner` like `guard`):
  - `_pending` lists up to 10 threads in the PENDING/OTHER folders
    (name + participant count + folder tag).
  - `_pending approve <n>` moves thread #n to the inbox;
    `_pending reject <n>` moves it back to other.
  - The last list is cached per sender for 5 minutes so numbers resolve
    to the list the admin saw; the cache clears after an action.
  - All API errors are classified (auth/checkpoint/network/rate-limit/unknown)
    and replied plainly — the command never crashes the bot.

## Adapter (`fb-chat-api/zkEngine.js`)

- fca-nx already ships `getThreadList` and `handleMessageRequest`; the adapter
  now wraps both (`api.getThreadList`, `api.handleMessageRequest`) so callers
  get callback-or-promise duality and errors classified with `zkErrorClass`,
  with auth/checkpoint failures marking the session dead (same as sendMessage).
  Missing APIs reject with a classified error instead of throwing.
- `pending.js` also promisifies defensively, so it works on the legacy
  engine (`ZK_FCA_ENGINE=legacy`) unchanged.

## Docs

- `README_ZK.md`: command table + aliases + custom file list updated.
- Help needs no change: categories come from each command's `config.category`
  (`info` and `owner` already have emoji mappings in `help.js`).

## Tests

- `tests/zk-uptime-pending.test.js` (15 tests): uptime config/format/latency,
  pending list/approve/reject/cache-TTL/error paths with a fake api, and the
  two zkEngine wrappers (promise + callback, classified errors, missing API).
- Full suite: see test run (all pass). `node --check` clean.

## Unverified (needs live deploy)

- Real PENDING/OTHER folder contents and `handleMessageRequest` moves on
  Facebook's current backend (mock-tested only).
- `_uptime` latency value in a real Messenger thread.


---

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


---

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


---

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


---

# ZK Bot v2.3.4 — credential-login diagnostics + getSeqId probe audit

Live problem (Render, v2.3.3): credential login failed
`Credential login failed [unknown]` every cycle with no detail, and
the messaging-session probe kept reporting 1357004 "Not logged in"
even though the cookie login itself succeeded.

## Credential-login diagnostics

- New `bot/login/zkLoginDiagnostics.js`: every credential-login
  response now logs one safe marker line — HTTP status, final URL
  pathname (never the query string), and yes/no flags for
  checkpoint / 2FA / login-error / save-device / c_user. Page
  bodies, form values, cookies and credentials are never logged.
- Classification strengthened: checkpoint / two-factor /
  wrong-password are detected from markers; `[unknown]` only
  remains when no marker matched. Wrong-password failures now log
  a specific "check FB_EMAIL/FB_PASSWORD" line.
- Second attempt path: if the mbasic flow fails unknown/checkpoint,
  the www.facebook.com login flow runs once (same cycle/backoff
  policy). Success on either path persists the fbstate and
  continues the normal flow.
- Phone-number identifiers pass through unchanged; logs show only
  the identifier type (email/phone), never the value.
- The m.facebook.com path (getFbstate1.js) attaches the same safe
  markers to its errors and no longer propagates raw request
  errors that could carry the credential form.

## getSeqId probe audit (vs fca-nx 7.7.0, reference only)

- **doc_id verdict: NOT stale.** Our probe uses doc_id
  `3336396659757871` — the same one current fca-nx uses for the
  identical `sync_sequence_id` GraphQL batch call.
- Real gap found: `fb_dtsg` extraction only tried
  `name="fb_dtsg" value="`, but current homepage markup ships the
  token inside `DTSGInitData` script data. GraphQL posts (including
  the probe) could carry an empty fb_dtsg, which Facebook answers
  with 1357004 — masking a healthy session as refused. Extraction
  now tries DTSGInitData / DTSGInitialData / input variants
  (`utils.extractFbDtsg`, also used by refreshFb_dtsg) and logs
  only whether a token was found.
- Probe form: `av` falls back to the user ID for user accounts,
  tags now `["INBOX", "PENDING", "OTHER"]`, fb_dtsg/jazoest carried
  explicitly when known.
- Probe failures log a safe diagnostic: HTTP status, Facebook
  error code, error class, dtsgFound yes/no.
- Error 1357032 ("Something went wrong") now classifies as
  transient/network instead of unknown.

## Tests

- `tests/zk-login-diagnostics.test.js` (13 tests): marker
  classification fixtures (checkpoint/2FA/wrong-password/
  save-device/success/unknown), www-flow success with encpass,
  checkpoint diagnostics without credential leakage, save-device
  continuation, fb_dtsg extraction variants, probe form +
  classification (1357004 auth / 1357032 network).
- Full suite: 52/52 pass; `node --check` clean; boot smoke OK.

## Unverified

- Live Facebook behaviour from the host IP: whether the session is
  accepted after the fb_dtsg fix and/or the www credential path is
  the next host test. Success looks like `dtsgFound=yes` in the
  probe diagnostic (or no probe failure at all), followed by
  "Session verified for messaging" / BOT_STARTED lines. If the
  probe still returns 1357004 with `dtsgFound=yes`, the refusal is
  genuinely session/IP-side and the credential-login marker lines
  will show exactly what Facebook returned.


---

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


---

# ZK Bot v2.3.2 — credential-login fallback (by ZK Zihad)

## Problem

On Render (v2.3.1), cookie login succeeds but Facebook refuses the
session for messaging (`[auth]` session-not-accepted, getSeqId
1357004) across repeated re-logins — and no login alert appears in
the bot account's notifications to approve. The exported cookie's
session is not honoured from the host's datacenter IP.

## Fix

- **Credential-login fallback**: when the cookie session is refused
  for messaging with an auth/checkpoint class (post-login
  verification gate or FCA login refusal), the bot now logs in with
  email/password **from the host itself** via the existing
  `getFbstate` flow (`getAppStateFromEmail`), establishing a fresh
  session bound to the host IP. On success the fresh fbstate is
  persisted to `account.txt` (existing refresh mechanism) and the
  normal cookie login + verification flow re-runs.
- **Credentials from env only**: `FB_EMAIL` + `FB_PASSWORD` host
  Variables, applied by `zkEnv.js` into the runtime config at
  startup. Both or neither; values are never logged. Never commit
  them; use a spare alt account.
- **No hot loops**: at most one credential attempt per recovery
  cycle; the cycle resets on recovery re-login, waiting-mode retry,
  verification success, or a healthy listen. Attempts are
  time-boxed (120s).
- **Checkpoint/2FA handling**: a checkpoint/2FA on the credential
  login logs a clear "approve in the Facebook app" line and falls
  back to the existing cookie recovery loop (1m → 3m → 10m → 30m
  backoff unchanged).
- Cookie path remains primary; all v2.3.1 behaviour (pre-check,
  verification gate, recovery backoff, key-names-only logging,
  dashboard binding) is preserved.
- **Missing dependency fixed**: the upstream `loginMbasic.js`
  fallback inside `getAppStateFromEmail` requires `request-promise`,
  which was never declared — the credential path would have died
  with `Cannot find module 'request-promise'` on the host. Declared
  `request-promise@^4.2.6` (found by boot test).

## Files

- `bot/login/zkCredentialFallback.js` (new) — fallback policy
- `bot/login/login.js` — wiring (verification + login-error paths)
- `zkEnv.js` — `FB_EMAIL`/`FB_PASSWORD` env mapping
- `.env.example`, `DEPLOY.md`, `RAILWAY_DEPLOY.md` — docs
- `tests/zk-credential-fallback.test.js` (new) — 15 mock tests
- `package.json` / `package-lock.json` — 2.3.2

## Setup (optional)

Set `FB_EMAIL` and `FB_PASSWORD` (bot alt account) in your hosting
Variables (Railway/Render/Replit Secrets/VPS `.env`), then
restart/redeploy. A checkpoint/2FA may still require approval in
the Facebook app on the bot account.


---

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


---

# ZK Bot v2.3.0 — Changelog (by ZK Zihad)

## 🔐 Facebook login fix (false "cookie invalid")

- **Root cause:** the old cookie pre-check (`bot/login/checkLiveCookie.js`)
  used axios against mbasic and declared the cookie invalid whenever 3
  markup markers were missing — and `login.js` then threw
  `COOKIE_INVALID` **without ever attempting the real FCA login**. From
  datacenter IPs (Render/Railway) Facebook often serves checkpoint or
  login markup to mbasic, so structurally valid cookies were rejected
  instantly.
- **New classifier:** `checkLiveCookie` now uses global `fetch`, follows
  redirects manually, and returns `{ status, detail }` with status one
  of `valid` / `checkpoint` / `logged-out` / `unknown`
  (`isLive()` kept for boolean callers).
- **Login no longer gated:** `login.js` logs the pre-check classification
  and the cookie key names (never values), then always attempts the real
  FCA login. Checkpoint failures log a clear fix line (approve the
  login alert / clear the checkpoint in the Facebook app, then redeploy).
- **Retry backoff:** waiting-mode login retries escalate
  10m → 20m → 40m → 60m (cap) on repeated cookie/checkpoint failures and
  reset after a successful login.
- **Session guard updated:** `zkFca.checkSessionLive` maps the classifier
  to `checkpoint` / `auth` / `network` classes, so inconclusive probes
  no longer look like dead sessions.
- **`BOT_UA` env var:** override `facebookAccount.userAgent` from hosting
  Variables so the bot can present the same user-agent the cookie was
  exported from (fewer checkpoints). Documented in `.env.example` and
  `DEPLOY.md`.

## 🆕 New commands (original, no API keys)

| Command | Kaj | Source |
|---|---|---|
| `/namaz [city]` | Prayer times + next prayer + Hijri date | Aladhan API |
| `/quran [surah:ayah]` | Random or specific ayah, Arabic + Bangla | AlQuran Cloud |
| `/lyrics <song> [- artist]` | Song lyrics (truncated if very long) | LRCLIB |
| `/songinfo <song>` | Song info + cover art + 30s preview link | iTunes Search |

All four were live-tested against their real APIs and mock-tested
through `onStart`.

## ✅ Verification

- Classifier mock tests: valid / checkpoint / logged-out / unknown
  fixtures all pass; live mbasic probe with a fake cookie returns a
  classification instead of throwing.
- `BOT_UA` bootstrap test: env value lands in
  `config.facebookAccount.userAgent`.
- Boot smoke (no cookie): waiting mode engages, dashboard binds PORT.
- `node --check` clean across the tree.

## ⚠️ Still unverified

- Live Messenger login with a real account (needs the bot account's
  checkpoint cleared and a fresh cookie; the pre-check can no longer
  block it, but Facebook may still checkpoint datacenter IPs).
- Effect animation remains Meta client/server-dependent.
