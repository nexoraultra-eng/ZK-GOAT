# 🤖 ZK Bot v2 — Messenger Chatbot (GoatBot Fork)

**Owner:** ZK Zihad
**Base:** [Goat-Bot-V2](https://github.com/ntkhang03/Goat-Bot-V2) by NTKhang — original author er credit ar LICENSE file obosshoi rekho. Customization command plugin + FCA ZK layer diye kora.

**Current version:** v2.9.95 · **Engine:** FCA ZK 2.5.0 (ZK Zihad er nijer engine, ekmatro engine) · **Prefix:** `_` (group onujayi change kora jay)

> ⚠️ **Status (2026-12-21):** ager bot account Facebook permanently disable koreche (appeal rejected). Bot ekhon offline — notun bot account diye fresh cookie + ek deploy-e abar live hobe. Niche ja lekha ache ta current code (v2.9.95) onujayi sotti feature list; ja live-proven na, ta alada kore bola ache.

---

## ✨ Feature (current, v2.9.95)

### 🎵 Media command
- `_sing <song>` — full song audio pathay (alias `sg`). `_sing -c 10 <song>` dile names-only list ashe, number reply dile oi gan jay. Ek request-e ek gan; duplicate request-e ⏳ react, gan cache thake tai repeat request fast hoy
- `_music <song>` — 30 second audio preview pathay (alias `ms`). Native music sticker ekhono live-proven na — niche native note dekho
- `_video <video>` / `_ytb <video>` — YouTube video/audio download; list theke number reply dile media direct jay, kono progress message na
- `_tiktok <word>` — real title + preview picture shoho list (hashtag/link nai); number reply dile video jay (title-only caption); react ba `next` dile eki message edit hoye next page ashe. `_tiktok <link>` dile oi video download hoy
- `_autolink` — chat-e **http/https link** thaklei auto download hoy (YouTube, Facebook, TikTok, Instagram shoho onek site). Link chara direct picture/video dile kichu hobe na. `_autolink on/off/check` diye thread onujayi control
- Media fail hole kono error lekha ashe na — shudhu ❌ reaction ashe (⏳ = kaj cholche, ✅ = hoyeche). Autolink file ta ZK Zihad er nijer file, tar nijer error reply shoho

### 📰 Info / fun command
- `_cricket` — live cricket score list, number reply dile scorecard; `next`/`result`/`test` o ache (alias `cric`, `score`)
- `_news` — Bangla news (BD RSS + Google News category), number reply dile full khobor (alias `khobor`, `songbad`)
- `_namaz [city]` — namaz er somoy + next prayer
- `_quran [surah:ayah]` — Arabic + Bangla onubad shoho ayah
- `_lyrics <song>`, `_songinfo <song>` — lyrics ar gaan er info
- `_pinterest <word>` — image search list, number reply dile oi ta; `-v` dile video
- `_fact`, `_joke`, `_quote`, `_define <word>`, `_currency 100 USD BDT`, `_calc <expression>`, `_qr <text>`, `_wallpaper`, `_meme`, `_weather`, `_gpt` — fun/utility command

### 🛠️ Bot system
- `_help` — ZK BOT header (prefix + total command) shoho category onujayi box list; `_help <command>` dile oi command er details (Author/Version shoho shob field)
- `_uptime` — bot koto khon cholche + session status (alias `up`). Shudhu `-` ba prefix dileo bot alive reply dey
- `_goatstore` — ZK Zihad er nijer public command store (4511 command/event): search/list/details; list-e react dile eki message edit hoye next page jay. Install/remove/publish shudhu bot admin, safety scan shoho; built-in command shadow kora jay na
- `_raw` — code/text paste link banay (bot admin only; alias `rw`, `rawlink`)
- `_msgcount` — group-e kar koto message count (daily, Asia/Dhaka midnight reset)
- `_wl on/off` — whitelist mode: on thakle shudhu admin-ra bot use korte parbe
- `_pending` — pending message request list; number reply dile approve (admin)
- `_prefix` — current prefix card dekhay
- **Angry-react unsend:** bot admin bot-er jekono message-e 😡 react dile oi message unsend hoye jay
- **Welcome/leave:** group-e member add hole welcome message jay, leave/kick hole leave message jay

### 🎨 Native effect niye sotti kotha
Native text effects / avatar effects / music stickers: FCA ZK contains the native code paths; live proof pending (commands return only after live native rendering is proven). Tai ekhon `_effect` command nai, avatar effect command nai, ar `_music` native sticker na diye 30s audio preview dey. Notun account-e live test-e native rendering prove holei egula command hisebe firbe — age na.

### 🛡️ Session guard (anti-checkpoint hardening, v2.9.90)
- `/guard` — Facebook session live ache kina check (bot admin only)
- **Login budget:** 2 ghontay max 1 full login; warm session valid thakle notun login charai reuse hoy; fresh cookie budget bypass kore
- **Checkpoint quiet mode:** checkpoint pele 24 ghonta kono login try na (fresh cookie dile sesh hoy)
- **Send pacing:** ek thread-e ≥1200ms gap, global ≤12 message/minute; typing indicator throttle
- **Reconnect:** 5s→60s backoff + jitter; boot-e 5–20s random delay
- Credential (email/password) fallback shudhu cookie auth-dead holei chole, quiet mode-e kokhonoi na
- ⚠️ Sotti kotha: code diye suspend/checkpoint 100% bondho kora jay na — datacenter IP ar notun account-er trust code diye thik hoy na. Bar bar deploy/restart komanoi ashol lever (prottek deploy = notun login). Deploy discipline: fix bundle kore ek deploy, dine 1–2 tar beshi na

### ⚙️ FCA ZK (ZK Zihad er nijer engine)
`fb-chat-api/fca-zk/` te ZK Zihad er original Messenger engine: appstate login, GraphQL, MQTT listen/send, attachment upload, reaction/unsend, group action, editMessage. package.json-e `"fca-zk": "^2.5.0"` (workspace) hisebe listed, author ZK Zihad. Live-proven: login, MQTT connack, message receive, command reply, admin angry-react unsend. `ZK_FCA_ENGINE=legacy` dile purono bundled engine rollback hisebe ache.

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
| `GEMINI_API_KEY` | ❌ | Free Gemini key (`_gpt` er jonno, recommended) |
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
| `_gpt` reply slow/fail | Free Pollinations majhe majhe down thake — `GEMINI_API_KEY` (free) boshao |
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

---

## 📋 Command list (custom)

| Command | Kaj |
|---|---|
| `_help` | Shob command er list (ZK BOT header + category box) |
| `_help <command>` | Command details (Author/Version shoho) |
| `_sing <song>` / `_sing -c 10 <song>` | Full song / names-only list, number reply dile gan |
| `_music <song>` | 30s audio preview |
| `_video <video>` / `_ytb <video>` | YouTube video/audio download |
| `_tiktok <word/link>` | TikTok search list + download; react/next = next page |
| `_autolink on/off/check` | http link auto-download control |
| `_cricket` | Live cricket score |
| `_news` | Bangla news |
| `_raw` | Paste link (bot admin only) |
| `_goatstore` | Public command store (search/list/install) |
| `_uptime` | Uptime + session status |
| `_msgcount` | Message count |
| `_wl on/off` | Whitelist mode |
| `_pending` | Pending request approve (admin) |
| `_namaz [city]` | Namaz er somoy |
| `_quran [surah:ayah]` | Quran ayah |
| `_lyrics <song>` / `_songinfo <song>` | Lyrics / gaan er info |
| `_pinterest <word>` | Pinterest image/video search |
| `_guard` | Session guard (admin) |
| `_noprefix on/off` | Prefix chara command on/off (group admin) |
| `_fact` / `_joke` / `_quote` | Random fact, joke, quote |
| `_define <word>` | Word meaning |
| `_currency 100 USD BDT` | Currency converter |
| `_calc <expression>` | Safe calculator |
| `_qr <text>` | QR code |
| `_wallpaper` / `_meme` / `_weather` / `_gpt` | Wallpaper, meme, weather, AI chat |

Aliases: `sg` (sing), `ms` (music), `tt` (tiktok), `cric`/`score` (cricket), `khobor`/`songbad` (news), `rw`/`rawlink` (raw), `up` (uptime), `pin` (pinterest), `gs` (goatstore)

Upstream er shob default command o ache — `_help` dilei shob dekhte paba.

**Ready-made settings:**
- Bot name: `ZK Bot💀`
- Prefix: `_`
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
- Cookie nao: Cookie-Editor extension → Export → **Header String** (ba C3C fbstate → `account.txt`)
- Local test er jonno: `cp .env.example .env` kore `FB_COOKIE` ar `ADMIN_UID` boshao, tarpor `node --env-file=.env index.js`
- Hosting e (Railway/Render/Replit/VPS) hosting er Variables/Secrets/.env te eki 2 ta boshao — uporer deploy section-e per-target step ache
- ⚠️ Cookie karo sathe share koiro na, GitHub e upload koiro na. (Purono poddhotite `account.txt`/`config.json` edit koreo chole local e, tobe env poddhotii safe)

### 3. Start (local)
```bash
node --env-file=.env index.js
```
Dashboard: http://localhost:3001

### 4. Test
```
_uptime
_help
_sing mehabooba song
_music mood off
_tt sasuke
_guard
```

### 5. Hosting (4 target)
Uporer **Deploy / Run files** section-e per-target step ache:
- **Railway** — phone diye shohoj
- **Render** — free plan ache (ghumay, ping lagbe)
- **Replit** — GitHub import, Secrets e cookie (free te ghumay)
- **VPS** — shobcheye stable, PM2/systemd/Docker

---

## 🛡️ ID suspend/logout theke bachar niyom

1. Alt account use koro, main ID diye bot chalio na
2. Bot ek server/IP theke chalao — bar bar IP change = checkpoint. Ek cookie duijaygay ekshathe chalio na
3. Group e spam command chalio na (bot e cooldown + send pacing ache)
4. `_guard` diye majhe majhe session check koro
5. Checkpoint ashle Facebook app e bot account diye "This was me" approve koro, tarpor fresh cookie diye **ekbar** restart dao. Bar bar deploy/restart kore checkpoint e dhakka dio na — bot 24 ghonta quiet mode-e thake, login budget 2 ghontay 1 ta
6. Account ta trust barano: profile pic/cover, aste aste kichu friend, **2FA on**, majhe majhe normal use (react/post) — notun faka ID + datacenter IP = shobcheye beshi risk. Notun account hole prothom koyek din slow warm-up: kom command, kono deploy na
7. Bar bar deploy/restart koiro na — prottek restart mane notun login, Facebook er chokhe pore. Fix bundle kore ek deploy dao

> ⚠️ Sotyi kotha: code diye suspend/logout 100% bondho kora jay na — account er boyosh/trust ar IP reputation tai ashol. v2.9.90 hardening bot er nijer flag-trigger gula (login churn, instant reply, checkpoint e password try) bondho kore risk komay, kintu server IP-r risk code diye zero hoy na.

## 📁 Custom file list

```
scripts/cmds/help.js            — help: ZK BOT header + category box list
scripts/cmds/sing.js            — full song download (cache + list mode)
scripts/cmds/music.js           — 30s audio preview
scripts/cmds/video.js           — video download (MP4)
scripts/cmds/ytb.js             — YouTube search/download (upstream NTKhang)
scripts/cmds/tiktok.js          — TikTok search/download, react page edit
scripts/cmds/autolink.js        — http link auto-download (ZK Zihad er nijer file)
scripts/cmds/cricket.js         — live cricket score (ZK Zihad er nijer file)
scripts/cmds/news.js            — Bangla news (ZK Zihad er nijer file)
scripts/cmds/raw.js             — paste link (ZK Zihad er nijer file, admin only)
scripts/cmds/goatstore.js       — nijer public command store client
scripts/cmds/uptime.js          — uptime + session status
scripts/cmds/msgcount.js        — message count
scripts/cmds/wl.js              — whitelist mode
scripts/cmds/pending.js         — pending message requests (admin)
scripts/cmds/guard.js           — session guard (admin)
scripts/cmds/namaz.js           — namaz er somoy
scripts/cmds/quran.js           — Quran ayah
scripts/cmds/lyrics.js          — lyrics
scripts/cmds/songinfo.js        — gaan er info
scripts/cmds/pinterest.js       — Pinterest search
scripts/cmds/noprefix.js        — prefix chara command on/off
scripts/cmds/fact.js / joke.js / quote.js / define.js / currency.js / calc.js / qr.js / wallpaper.js / meme.js / weather.js / gpt.js — fun/utility
scripts/cmds/avatar.js          — DiceBear avatar (native avatar effect na)
scripts/cmds/assets/zkMedia.js  — song/video download engine
bot/handler/zkAngryUnsend.js    — admin 😡 react = bot message unsend
scripts/events/welcome.js       — member add welcome
scripts/events/leave.js         — member leave message
bot/login/zkLoginBudget.js      — login budget 1 per 2h (v2.9.90)
bot/login/zkCheckpointQuiet.js  — checkpoint quiet mode 24h
bot/login/zkRecovery.js         — gentle re-login recovery
bot/login/zkSessionStore.js     — session save + backup
fb-chat-api/fca-zk/             — FCA ZK original engine (v2.5.0): session/http/login/graphql/info/events/mqtt/send/actions/index
fb-chat-api/zkEngine.js         — engine adapter (FCA ZK default, legacy rollback)
Dockerfile / railway.json / render.yaml — Railway + Render hosting
.replit / replit.nix — Replit hosting (Node 20 + canvas library)
docker-compose.yml / ecosystem.config.js / deploy/zk-bot.service — VPS hosting
run.sh / install-vps.sh / scripts/*.sh — run + test scripts (v2.9.91)
zkEnv.js — env var theke account.txt/config.json banay (secret repo te thake na)
docs/CHANGELOG.md — version history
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

Bot restart dilei command kaj korbe. `_help` e auto dekhabe.
