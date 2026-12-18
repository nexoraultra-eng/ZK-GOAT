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
