# 🤖 ZK Bot v2 — Messenger Chatbot (GoatBot Fork)

**Owner:** ZK Zihad
**Base:** [Goat-Bot-V2](https://github.com/ntkhang03/Goat-Bot-V2) by NTKhang — original author er credit ar LICENSE file obosshoi rekho. Customization command plugin + FCA ZK layer diye kora.

---

## ✨ v2 te notun ja ja ache

### 🎵 Music Cover Sticker + Send Effects
- `/sing <song>` — gaan er sathe **music cover sticker card** (album cover + title + artist shoho design kora image) + MP3, magic ✨ effect shoho
- `/video <video>` — MP4 download, confetti 🎉 effect shoho
- `/effect <effect> <message>` — iPhone-style Messenger send effect (14 ta): text `love` ❤️, `gift_wrap` 🎁, `fire` 🔥, `celebration` 🎉, `magic` ✨; seasonal `halloween` 🎃, `nom_nom_dash` 🍬, `new_years` 🎆, `valentines_day` 💝, `anti_valentines` 💔; avatar `avatar_love` 😍, `avatar_anger` 😡, `avatar_laugh` 😂, `avatar_cry` 😢 (message na dileo chole). `/effect list` e shob dekhay, send e ⏳→✅/❌ reaction feedback
- `/music <song>` — music sticker pathay (best match); `/music -c <n> <song>` — cover thumbnail shoho list, reply diye number dile oi gan jay
- `/sticker music` / `/sticker heart` — Messenger sticker pathao
- `/sticker cover <song name>` — jekono gaan er music cover sticker card banao

### 🛡️ Session Guard (Anti-Suspend / Anti-Logout)
- `/guard` — Facebook session live ache kina check (bot admin only); next login try + password-login pause thakle tao dekhay
- `/guard backup` — cookie session er safe backup server e rakho
- `/guard tips` — ID suspend/logout theke bachar tips
- **Auto guard:** proti 30 min e session check + backup; problem hole admin ke alert
- Human-like typing delay + reply jitter (200-800ms), daily auto-restart, MQTT auto-reconnect, cookie auto-refresh — shob on kora ache
- **v2.4.0 gentle recovery:** session problem hole bot aste aste retry kore (5m/15m/30m/60m, ghontay max 4 login) — bar bar login try kore checkpoint aro bariye dey na. Checkpoint pele password login 6 ghonta bondho rakhe, cookie diye aste aste try kore
- **Session persistence:** fresh cookie session `account.txt` + `database/zk-session-backups/latest.json` duijaygay safe (atomic) save hoy; restart hole notun login na kore freshest session tai reuse kore (persistent disk host e — VPS/local/Docker volume; Render free disk restart e reset hoy)
- **MQTT scheduled restart** ekhon proti 6 ghonta (age 1 ghonta chilo — Facebook probe kom). `/uptime` ekhon `online`/`checkpoint`/`recovery`/`can't login` + next retry time dekhay, UptimeRobot diye bujhte parba bot ki obosthay ache

### 🔄 Shob API link notun kore refresh kora
Dead API gula replace kore free/no-key API bosano hoise:

| Command | Notun source |
|---|---|
| `/weather` | Open-Meteo (API key lage na) |
| `/emojimix` | Emoji Kitchen (Google) |
| `/avatar` | DiceBear + signature frame |
| `/dhbc` | Local emoji word game (API lage na, kokhono down hobe na) |
| `/moon` | Local moon phase calculation |
| `/hubble` | NASA Science live image |
| `/gpt` | Free AI chat + image (key charai chole; `OPENAI_API_KEY` dile OpenAI use hobe) |
| `/sing` `/video` | 3-layer fallback: API → ytdl-core → video API |

### 🚀 Hosting ready (4 target)
**Railway, Render, Replit, VPS** — shob config ready. Shob jaygay secret (cookie/UID) environment variable diye boshe, repo te file edit korte hoy na. Details: **DEPLOY.md** (Railway phone guide: **docs/RAILWAY_DEPLOY.md**, VPS guide: **docs/VPS_DEPLOY.md**)

---

## 🚀 Deploy / Run files (v2.9.91)

### Age ja ja set korte hobe (shob target-e common)
1. **Cookie:** bot alt-account-er cookie `account.txt`-e boshao — ba hosting-er env var-e `FB_COOKIE` / `FB_APPSTATE` boshao (jekono ekta; env poddhotii safe, cookie GitHub-e uthbe na)
2. **config.json:** bot-er `name`, `prefix`, ar `adminBot` array-te tomar Facebook UID boshao
3. **Engine:** `ZK_FCA_ENGINE=zk` rakho (FCA ZK — ekmatro engine; `legacy` dile purono bundled engine)

### Run / deploy file gula
| File | Kaj |
|---|---|
| `run.sh` | Node ≥18 check + `npm install --omit=dev` (workspace-aware: FCA ZK link shoho) + `node index.js` start |
| `Procfile` | `web: node index.js` (Heroku-style host) |
| `.replit` + `replit.nix` | Replit: Run button = `bash run.sh`, Node 20 + canvas library |
| `railway.json` | Railway: Dockerfile build, start = `bash run.sh`, 1 replica |
| `render.yaml` + `Dockerfile` | Render: Docker web service, env var prompt, `/healthz` check |
| `install-vps.sh` | Ubuntu VPS: Node 20 + PM2 + canvas lib install, bot PM2-te start |
| `ecosystem.config.js` | VPS PM2 config (`.env` load, autorestart) |

### Target onujayi short step
- **Render:** New → Blueprint → repo connect (`render.yaml` auto) → `FB_COOKIE`/`ADMIN_UID` boshao → deploy. Free plan ghumay — UptimeRobot diye `/uptime` ping dao.
- **Replit:** Create → Import from GitHub → Secrets-e `FB_COOKIE`/`ADMIN_UID` boshao → **Run** chap dao (`bash run.sh` cholbe). 24/7 chaile Reserved VM deploy.
- **Railway:** New Project → Deploy from GitHub repo → Variables-e `FB_COOKIE`/`ADMIN_UID` boshao → deploy (`bash run.sh` start hobe).
- **VPS:** `git clone <repo> /opt/zk-bot && cd /opt/zk-bot && bash install-vps.sh` → `.env`/`account.txt` + `config.json` boshao → `pm2 restart zk-bot --update-env`.


### Environment variable list

| Variable | Required? | Ki boshebe |
|---|---|---|
| `FB_COOKIE` | ✅ Ha | Bot alt account er cookie (Header String) |
| `FB_APPSTATE` | ❌ | `FB_COOKIE` er bodle appstate JSON (jekono ekta) |
| `ADMIN_UID` | ✅ Ha | Tomar UID (multiple hole comma diye) |
| `ZK_FCA_ENGINE` | ❌ | Default `zk` (FCA ZK); `legacy` dile purono bundled engine |
| `GEMINI_API_KEY` | ❌ | Free Gemini key (`/gpt` er jonno, recommended) |
| `OPENAI_API_KEY` | ❌ | OpenAI key (na dile free Pollinations) |
| `BOT_PREFIX` | ❌ | Default `_` |
| `BOT_NAME` | ❌ | Default `ZK Bot` |
| `BOT_TIMEZONE` | ❌ | Default `Asia/Dhaka` |
| `BOT_UA` | ❌ | Cookie je browser theke niyecho tar user-agent (checkpoint risk kome) |
| `FB_EMAIL` + `FB_PASSWORD` | ❌ | Credential-login fallback: cookie session messaging e refuse hole bot host thekei email/password diye fresh login kore. Dui tai boshao ba ektao na. **Shudhu host Variables e** — GitHub e commit koro na, chat e pathaio na. Alt account use koro; checkpoint/2FA ashle Facebook app e approve lagte pare |
| `TELEGRAM_BOT_TOKEN` | ❌ | Session error alert er jonno |
| `PORT` | ❌ | Dashboard port (hosting nijei dey; VPS e default 3001) |

Full list + comment: `.env.example` file e ache.

### VPS extra option
- **systemd:** `deploy/zk-bot.service` file diye PM2 charao chalano jay (dedicated user recommended).
- **Docker Compose:** `docker-compose.yml` diyeo chole (`docker compose up -d`).

### ❓ Common Problem

| Problem | Solution |
|---|---|
| Bot login hocche na / checkpoint | Browser e bot account login kore verify koro, notun cookie hosting er env var e boshao, redeploy/restart |
| Deploy hoise kintu dashboard khulche na | Log dekho — dashboard Facebook login flow er por on hoy. Railway hole domain generate korecho kina check koro |
| Bot offline hoye jay | Render/Replit free plan ghumay — UptimeRobot ping dao, ba Railway/VPS e jao |
| Canvas error | Node 20 use koro; VPS e apt package gula install koro; Replit e `npm rebuild canvas` try koro |
| `/gpt` reply slow/fail | Free Pollinations majhe majhe down thake — `GEMINI_API_KEY` (free) boshao |
| Song download fail | API majhe majhe down thake — bot auto fallback use kore, kichukhon pore try koro |
| Cookie bodlanor por-o purono account | Env var update er por redeploy/restart hoise kina confirm koro |

### Utility scripts (`scripts/` folder)
```bash
bash scripts/check-fca.sh   # node -v, npm list | grep fca, npm ls fca-zk, require('fca-zk') load test
bash scripts/test.sh        # full test suite (node --test tests/*.test.js)
bash scripts/status.sh      # /uptime check + process check (BOT_URL env / arg)
bash scripts/update.sh      # git pull + npm install --omit=dev + PM2 restart hint
bash scripts/check-all.sh   # FCA check + config sanity + tests (account.txt content dekhay na)
bash scripts/test-commands.sh  # shob command/event file node --check (syntax, OK/FAIL count)
bash scripts/test-apis.sh      # GoatStore healthz (total shoho) + Piped + TikWM ping
bash scripts/test-login.sh     # account.txt key-name check (value dekhay na) + config ready kina
bash scripts/test-all.sh       # shob test ekshathe + summary table
```
npm diyeo chole: `npm run check:fca`, `npm run check:all`, `npm run status`, `npm test`, `npm run test:commands`, `npm run test:apis`, `npm run test:login`, `npm run test:all`, `npm run run` (run.sh), `npm run install:prod`.

### ⚙️ FCA ZK
`fb-chat-api` te ZK Zihad er effect support add kora: `api.sendMessage({ body, effect: "confetti" }, threadID)` — sticker, effect, typing delay shob helper `scripts/cmds/assets/zkFca.js` te ache.

v2.9.87 theke login+listen engine shudu **FCA ZK** (ZK Zihad er nijer engine, `fb-chat-api/fca-zk/`; nx package bad dewa hoise; `ZK_FCA_ENGINE=legacy` dile purono bundled engine). Effects: love/gift/fire/confetti/magic numeric id diye FCA ZK native pathay. Details: **docs/CHANGELOG.md**

**v2.5.0 — FCA ZK (nijer engine):** `fb-chat-api/fca-zk/` te ZK Zihad er original FCA engine banano hoise (appstate login, GraphQL getSeqID, MQTT listen/send, HTTP fallback, effects shoho magic, attachment upload, thread/user info, pending, reaction/unsend, group actions). v2.9.85-86 te live-proven (login, MQTT connack, message receive, command reply) hoye v2.9.87 te default + ekmatro adapted engine. Load fail hole fallback: zk → legacy. Details: **docs/CHANGELOG.md**

**v2.6.0 — Simple design:** shob custom command er reply ekhon ekta simple framed box style e ashe (`scripts/cmds/assets/zkBox.js` — ZK Bot er nijer design: title, section, footer). `/help` ekhon ekbare shob command er list dey (category onujayi sajano, reply-number er jhamela nai). `/uptime` e CPU/RAM/platform/Node + commands/users/threads count dekhay. Shudhu ZK custom command gulo te ei design — upstream NTKhang command gulor reply ager motoi ache, tader author credit o NTKhang ei thakbe. Details: **docs/CHANGELOG.md**

**v2.8.0 — Effect + music sticker upgrade:** effect ekhon 14 ta — text (love, gift_wrap, fire, celebration, magic), seasonal (halloween, nom_nom_dash, new_years, valentines_day, anti_valentines — candidate id, na cholle verified fallback), avatar (avatar_love/anger/laugh/cry — bot avatar image + closest effect; nx te native AVATAR_*). `_effect list` e shob dekhay, send e ⏳→✅/❌ reaction feedback, avatar effect e message na dileo chole. `_uptime` reply random avatar effect shoho jay, `prefix` reply random text effect shoho (upstream file, NTKhang credit thakbe). Notun `_music` command: `_music <song>` best match music sticker pathay, `_music -c <n> <song>` cover thumbnail shoho list dey — reply diye number dile oi gan jay. FCA ZK te `api.searchMusic` (Facebook GraphQL best-effort → iTunes fallback, rate-limit mapping shoho) ar `api.sendMusicSticker` (native payload best-effort, na hole cover + preview fallback) add hoise. Live effect animation ar native music sticker payload deploy test e verify hobe. Details: **docs/CHANGELOG.md**

**v2.7.1 — Bump (forward) command:** message e reply diye `_bump` dile forward hobe — target na dile bot admin er inbox e, `_bump <threadID>` dile oi thread e, `_bump all` (sudhu bot admin) bot er sob thread e (max 20, delay soho). Text, attachment ar sticker forward hoy; attachment na gele text + note jay. Cooldown: single 30s, all 5 min. Details: **docs/CHANGELOG.md**

**v2.7.0 — Notun command batch:** 14 ta notun original command (author ZK Zihad): `noprefix` (prefix chara command on/off, group admin), `tiktok` (video download/search), `anisearch` (anime info + cover), `pinterest` (pin image search), `fact`, `joke`, `quote`, `define`, `currency`, `calc` (safe parser, eval nai), `qr`, `wallpaper`, `meme`, `aniwallpaper`. Shob external API live-test kora (TikWM, Kitsu, Pinterest public JSON, Dictionary, open.er-api, QRServer, Picsum, Meme API, nekos.best); attachment size check + link fallback ache. Details: **docs/CHANGELOG.md**

---

## 📋 Command list (custom)

| Command | Kaj |
|---|---|
| `/help` | Shob command er list ekbare (category onujayi, simple box) |
| `/help <command>` / `/help search <word>` | Command details / search |
| `/sing <song name/link>` | MP3 + music cover sticker card |
| `/video <video name/link>` | MP4 download |
| `/music <song>` / `/music -c <n> <song>` | Music sticker / cover shoho list, reply diye number dile gan jay |
| `/sticker cover <song>` | Music cover sticker card |
| `/guard` | Session guard (admin) |
| `/ping` | Bot speed + uptime |
| `/uptime` | Bot koto khon cholche + CPU/RAM/platform/Node + commands/users/threads (simple box) |
| `/pending` | Pending message request list (admin) — list e reply diye number dile approve, `reject <number>` dile reject; direct `approve/reject <number>` o chole |
| `/namaz [city]` | Namaz er somoy + next prayer (Aladhan) |
| `/quran [surah:ayah]` | Random/specific ayah, Arabic + Bangla onubad |
| `/lyrics <song> [- artist]` | Gaan er lyrics (LRCLIB) |
| `/songinfo <song>` | Gaan er info + cover art (iTunes) |
| `/noprefix on/off` | Prefix chara command on/off (group admin) |
| `/tiktok <link>` / `/tiktok <word>` | TikTok: link = download; word = 10 ta video er list, number reply = download, "next" = porer page |
| `/pinterest <word>` / `/pinterest -v <word>` | Pinterest: 10 ta result er list, number reply = oi ta, "next" = porer page; -v = video |
| `/fact` / `/joke` / `/quote` | Random fact, joke, motivational quote |
| `/define <word>` | English word meaning + example |
| `/currency 100 USD BDT` | Currency converter (live rate) |
| `/calc <expression>` | Safe math calculator |
| `/qr <text/link>` | QR code image |
| `/wallpaper [seed]` | Random HD wallpaper |
| `/meme` | Random SFW meme |
| `/aniwallpaper [category]` | SFW anime image (waifu/neko/kitsune/husbando) |

Aliases: `/menu`, `/song`, `/music`, `/mp3`, `/ytv`, `/mp4`, `/fx`, `/stk`, `/info`, `/about`, `/prayer`, `/ayah`, `/lyric`, `/musicinfo`, `/upt`, `/runtime`, `/pend`, `/tt`, `/anime`, `/pin`, `/dict`, `/convert`, `/math`, `/wall`, `/waifu`

Upstream er shob default command o ache — `/help` dilei shob dekhte paba.

**Ready-made settings:**
- Bot name: `ZK Bot`
- Prefix: `/`
- Timezone: `Asia/Dhaka`
- Node: **18 ba 20** use koro (22/24 eo cholbe)

---

## 🚀 Setup

### 1. Install
```bash
npm install
```

### 2. Bot account cookie + Admin UID boshao (env var diye)
- Bot er jonno **alt Facebook account** use koro (main ID na — checkpoint/suspend risk)
- Cookie nao: Cookie-Editor extension → Export → **Header String**
- Local test er jonno: `cp .env.example .env` kore `FB_COOKIE` ar `ADMIN_UID` boshao, tarpor `node --env-file=.env index.js`
- Hosting e (Railway/Render/Replit/VPS) hosting er Variables/Secrets/.env te eki 2 ta boshao — **DEPLOY.md** te per-target step ache
- ⚠️ Cookie karo sathe share koiro na, GitHub e upload koiro na. (Purono poddhotite `account.txt`/`config.json` edit koreo chole local e, tobe env poddhotii safe)

### 3. Start (local)
```bash
node --env-file=.env index.js
```
Dashboard: http://localhost:3001

### 4. Test
```
/ping
/help
/sing Tumi Robe Nirobe
/effect confetti Happy Birthday!
/sticker cover Tumi Robe Nirobe
/guard
```

### 5. Hosting (4 target)
**DEPLOY.md** dekho — konta choose korba tar comparison shoho step-by-step ache:
- **Railway** — phone diye shohoj ([docs/RAILWAY_DEPLOY.md](docs/RAILWAY_DEPLOY.md))
- **Render** — free plan ache (ghumay, ping lagbe)
- **Replit** — GitHub import, Secrets e cookie (free te ghumay)
- **VPS** — shobcheye stable, PM2/systemd/Docker ([docs/VPS_DEPLOY.md](docs/VPS_DEPLOY.md))

---

## 🛡️ ID suspend/logout theke bachar niyom

1. Alt account use koro, main ID diye bot chalio na
2. Bot ek server/IP theke chalao — bar bar IP change = checkpoint. Ek cookie duijaygay ekshathe chalio na
3. Group e spam command chalio na (bot e cooldown + typing delay + reply jitter ache)
4. `/guard` diye majhe majhe session check koro, `/guard backup` diye backup rakho
5. Checkpoint ashle Facebook app e bot account diye "This was me" approve koro, tarpor ekbar restart dao. Bar bar deploy/restart kore checkpoint e dhakka dio na — bot nijei aste aste retry kore (v2.4.0)
6. Account ta trust barano: profile pic/cover, aste aste kichu friend, **2FA on**, majhe majhe normal use (react/post) — notun faka ID + datacenter IP = shobcheye beshi risk
7. Bar bar deploy/restart koiro na — prottek restart mane notun login, Facebook er chokhe pore

> ⚠️ Sotyi kotha: code diye suspend/logout 100% bondho kora jay na — account er boyosh/trust ar IP reputation tai ashol. v2.4.0 bot er nijer flag-trigger gula (login churn, ghontay ghontay probe, instant reply, checkpoint e password try) bondho kore risk komay.

**Optional config** (`config.json` e na thakleo default chole — code ei default ache):
- `"antiSuspend": { "humanDelay": false }` — reply jitter bondho korte
- `"antiSuspend": { "mqttRestartMs": 3600000 }` — MQTT scheduled restart interval nijer moto korte (default 6 ghonta)

## 📁 Custom file list

```
scripts/cmds/help.js            — simple help: shob command ek list e (v2.6.0)
scripts/cmds/assets/zkBox.js    — simple framed-box reply formatter (v2.6.0)
scripts/cmds/sing.js            — song download (MP3 + cover sticker)
scripts/cmds/video.js           — video download (MP4)
scripts/cmds/effect.js          — Messenger send effects: 14 ta text/seasonal/avatar (v2.8.0)
scripts/cmds/music.js           — music sticker search/send, -c list + reply-choose (v2.8.0)
scripts/cmds/sticker.js         — stickers + music cover card
scripts/cmds/guard.js           — session guard (admin)
scripts/cmds/ping.js            — ping/uptime
scripts/cmds/uptime.js          — uptime + system status (v2.3.8)
scripts/cmds/pending.js         — pending message requests, admin (v2.3.8; reply-number approve v2.3.9)
scripts/cmds/botinfo.js         — bot info
scripts/cmds/weather.js         — Open-Meteo weather (v2)
scripts/cmds/emojimix.js        — Emoji Kitchen mix (v2)
scripts/cmds/avatar.js          — DiceBear avatar (v2)
scripts/cmds/dhbc.js            — local word game (v2)
scripts/cmds/moon.js            — local moon phase (v2)
scripts/cmds/hubble.js          — NASA Hubble (v2)
scripts/cmds/gpt.js             — free GPT chat/image (v2)
scripts/cmds/noprefix.js         — prefix chara command on/off (v2.7.0)
scripts/cmds/tiktok.js           — TikTok download/search (v2.7.0)
scripts/cmds/anisearch.js        — anime info + cover (v2.7.0)
scripts/cmds/pinterest.js        — Pinterest image search (v2.7.0)
scripts/cmds/fact.js             — random fact (v2.7.0)
scripts/cmds/joke.js             — random joke (v2.7.0)
scripts/cmds/quote.js            — random quote (v2.7.0)
scripts/cmds/define.js           — dictionary meaning (v2.7.0)
scripts/cmds/currency.js         — currency converter (v2.7.0)
scripts/cmds/calc.js             — safe calculator (v2.7.0)
scripts/cmds/qr.js               — QR code generator (v2.7.0)
scripts/cmds/wallpaper.js        — HD wallpaper (v2.7.0)
scripts/cmds/meme.js             — SFW meme (v2.7.0)
scripts/cmds/aniwallpaper.js     — SFW anime image (v2.7.0)
scripts/cmds/assets/zkWeb.js     — web/API helper: fetch, download, attachment (v2.7.0)
scripts/cmds/assets/zkMedia.js  — song/video download engine
scripts/cmds/assets/zkFca.js    — effects, stickers, cover card, session guard helpers
scripts/events/zkSession.js     — auto session guard (30 min check)
bot/login/zkRecovery.js         — gentle re-login recovery (5m/15m/30m/60m, max 4/hour) (v2.4.0)
bot/login/zkCredentialFallback.js — password login fallback + checkpoint pause 6h (v2.4.0)
bot/login/zkSessionStore.js     — atomic session save + backup preference (v2.4.0)
bot/login/zkSessionStatus.js    — /uptime session status (online/checkpoint/recovery) (v2.4.0)
bot/login/zkAntiSuspend.js      — reply jitter + MQTT restart floor helpers (v2.4.0)
fb-chat-api/src/zkTextEffects.js — FCA ZK effect support
fb-chat-api/fca-zk/             — FCA ZK original engine (v2.5.0): session/http/login/graphql/info/events/mqtt/send/actions/index
fb-chat-api/zkEngine.js        — engine adapter (FCA ZK default, legacy rollback; load-failure fallback zk → legacy)
Dockerfile / railway.json / render.yaml — Railway + Render hosting
.replit / replit.nix — Replit hosting (Node 20 + canvas library)
docker-compose.yml / ecosystem.config.js / deploy/zk-bot.service — VPS hosting
zkEnv.js — env var theke account.txt/config.json banay (secret repo te thake na)
DEPLOY.md / docs/RAILWAY_DEPLOY.md / docs/VPS_DEPLOY.md — deploy guide
```

## 📝 Notun command banate chaile

`scripts/cmds/` folder e notun `.js` file banao:

```js
module.exports = {
  config: {
    name: "hello",
    version: "1.0",
    author: "ZK Zihad",
    countDown: 5,
    role: 0,
    description: { en: "Say hello" },
    category: "fun",
    guide: { en: "{pn} — say hello" }
  },
  onStart: async function ({ message }) {
    return message.reply("Hello! 👋 Ami ZK Bot.");
  }
};
```

Bot restart dilei command kaj korbe. `/help` e auto dekhabe.
