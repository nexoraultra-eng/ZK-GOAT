# 🚀 ZK Bot v2.1 — Deploy Guide (by ZK Zihad)

Base: Goat-Bot-V2 by NTKhang. ZK Bot **4 ta hosting target** e ready: Railway, Render, Replit, VPS. Shob jaygay secret (cookie/UID) **environment variable** diye boshe — repo er `account.txt`/`config.json` edit korar dorkar nai, tai GitHub repo fork/template hishebe share kora safe.

## Konta choose korba?

| Target | Cost | 24/7 online? | Difficulty | Kar jonno |
|---|---|---|---|---|
| **Railway** | Trial/paid (~$5/mo) | ✅ Ha | ⭐ Shohoj (phone diyei hoy) | Beginner, phone-only user |
| **Render** | Free plan ache | ⚠️ Free te ghumay (ping dile thik hoy) | ⭐ Shohoj | Free te try korte chaile |
| **Replit** | Free / Reserved VM paid | ⚠️ Free te ghumay; Reserved VM e ✅ | ⭐⭐ Majhari | Browser ei code edit korte chaile |
| **VPS** | Paid (~$4-6/mo) | ✅ Ha, shobcheye stable | ⭐⭐⭐ SSH lagbe | Long-term serious use |

---

## Shuru korar age (shob target er jonno common)

1. **Bot er alt Facebook account** baniye rakho (main ID diye bot chalio na — checkpoint/suspend risk)
2. **Cookie nao:** browser e bot account login → **Cookie-Editor** extension → Export → **Header String** → copy. Eita `FB_COOKIE` te boshebe
3. **Nijer Facebook UID** jano — eita `ADMIN_UID`
4. (Optional) **Gemini API key** free nao: [aistudio.google.com](https://aistudio.google.com) → `/gpt` chat valo cholbe

### Environment variable list

| Variable | Required? | Ki boshebe |
|---|---|---|
| `FB_COOKIE` | ✅ Ha | Bot alt account er cookie (Header String) |
| `FB_APPSTATE` | ❌ | `FB_COOKIE` er bodle appstate JSON (jekono ekta) |
| `ADMIN_UID` | ✅ Ha | Tomar UID (multiple hole comma diye) |
| `GEMINI_API_KEY` | ❌ | Free Gemini key (`/gpt` er jonno, recommended) |
| `OPENAI_API_KEY` | ❌ | OpenAI key (na dile free Pollinations) |
| `BOT_PREFIX` | ❌ | Default `/` |
| `BOT_NAME` | ❌ | Default `ZK Bot` |
| `BOT_TIMEZONE` | ❌ | Default `Asia/Dhaka` |
| `BOT_UA` | ❌ | Cookie je browser theke niyecho tar user-agent (checkpoint risk kome) |
| `FB_EMAIL` + `FB_PASSWORD` | ❌ | Credential-login fallback (v2.3.2): cookie session messaging e refuse hole bot host thekei email/password diye fresh login kore. Dui tai boshao ba ektao na. **Shudhu host Variables e** — GitHub e commit koro na, chat e pathaio na. Alt account use koro; checkpoint/2FA ashle Facebook app e approve lagte pare |
| `TELEGRAM_BOT_TOKEN` | ❌ | Session error alert er jonno |
| `PORT` | ❌ | Dashboard port (hosting nijei dey; VPS e default 3001) |

Full list + comment: `.env.example` file e ache.

---

## 1) Railway (phone diye, recommended beginner der jonno)

📖 **Full Bangla phone guide: [docs/RAILWAY_DEPLOY.md](docs/RAILWAY_DEPLOY.md)**

Short version:
1. GitHub e repo rakho (private holeo cholbe)
2. [railway.app](https://railway.app) → Login with GitHub → **New Project → Deploy from GitHub repo** → repo select
3. Railway `Dockerfile` + `railway.json` nijei peye build shuru korbe
4. Service → **Variables** tab → `FB_COOKIE`, `ADMIN_UID` (+ optional `GEMINI_API_KEY`) boshao
5. Redeploy hole **Deployments → View Logs** e login success dekhlei online ✅
6. Dashboard dekhte chaile: service → **Settings → Networking → Generate Domain** → oi URL khulo

Cookie bodlate hole: shudhu Variables e `FB_COOKIE` update — GitHub e haat deoar dorkar nai.

---

## 2) Render

1. GitHub e repo rakho
2. [render.com](https://render.com) → **New → Blueprint** → repo connect koro (`render.yaml` auto-detect hobe) — ba **New → Web Service** → runtime **Docker**
3. Deploy er somoy Render secret gula chaibe (`FB_COOKIE`, `ADMIN_UID`, optional key gula) — boshao
4. Deploy shesh hole service URL khulle dashboard dekhba; log e login success manei bot online ✅

⚠️ **Free plan er sotorkota:** Render free web service 15 min traffic na pele ghumiye jay — bot tokhon offline. Somadhan:
- [UptimeRobot](https://uptimerobot.com) (free) diye proti 5 min e tomar Render URL er `/uptime` page ping koro, ba
- Paid plan nao, ba Railway/VPS e jao

Bot er nijer auto-uptime-o on ache, tobe external ping-i reliable.

---

## 3) Replit

1. [replit.com](https://replit.com) → **Create → Import from GitHub** → repo URL dao
2. Import hole Replit `.replit` + `replit.nix` peye Node 20 + canvas library shoho environment banabe
3. **Secrets** (left sidebar er lock 🔒 icon) e boshao: `FB_COOKIE`, `ADMIN_UID` (+ optional `GEMINI_API_KEY`)
4. **Shell** tab e ekbar run koro: `npm install`
5. **Run** button chap dao — console e login success dekhlei bot online ✅. Webview te dashboard khulbe

⚠️ **Sotorkota (honest kotha):**
- **Free repl ghumay:** browser tab bondho korle ba idle thakle free repl sleep hoye jay — bot offline hobe. 24/7 chaile **Deploy → Reserved VM** (paid) nao, ba UptimeRobot diye repl URL ping koro (tobu free repl majhe majhe restart hoy)
- **Canvas:** Replit e `canvas` package majhe majhe prebuilt binary match kore na. `npm install` e canvas error ashle Shell e try koro: `npm rebuild canvas` ba `npm install canvas --build-from-source`. Canvas na cholleo **bot boot hobe** — music cover card er bodle plain thumbnail jabe, ar 2-3 ta image command (rank/emojimean/guessnumber) load hobe na. Baki shob cholbe
- Replit e bot chalano ta try/test er jonno valo; serious 24/7 er jonno Railway/VPS better

---

## 4) VPS (shobcheye stable)

📖 **Full guide: [docs/VPS_DEPLOY.md](docs/VPS_DEPLOY.md)** — Node 20 install, PM2/systemd/Docker Compose, firewall, update procedure shoho.

Short version:
```bash
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt-get install -y nodejs build-essential python3 pkg-config \
  libcairo2-dev libpango1.0-dev libjpeg-dev libgif-dev librsvg2-dev git
git clone <tomar-repo-url> /opt/zk-bot && cd /opt/zk-bot
npm install
cp .env.example .env && nano .env    # FB_COOKIE + ADMIN_UID boshao
sudo npm install -g pm2
pm2 start ecosystem.config.js && pm2 save && pm2 startup
```

Docker chaile: `docker compose up -d --build` (details docs/VPS_DEPLOY.md te).

---

## Local PC te test (hosting chara)

```bash
npm install
cp .env.example .env   # FB_COOKIE + ADMIN_UID boshao
node --env-file=.env index.js
```

Ba purono poddhotite `account.txt` + `config.json` edit kore `node index.js` — tobe local file edit korle GitHub e push korar age obosshoi cookie muche felo. Env poddhotii safe.

---

## 🛡️ Anti-Suspend Checklist (deploy er pore)

- [ ] Bot **alt account** diye cholche (main ID na)
- [ ] Bot **ek server/IP** thekei cholche (bar bar hosting change na)
- [ ] `ADMIN_UID` te tomar UID thikmoto bosha ache
- [ ] `/guard` diye session status ✅ Live dekha jacche
- [ ] `/guard backup` diye ekbar backup niye rekhecho
- [ ] Cookie karo sathe share koro nai, GitHub e upload koro nai

## ❓ Common Problem

| Problem | Solution |
|---|---|
| Bot login hocche na / checkpoint | Browser e bot account login kore verify koro, notun cookie hosting er env var e boshao, redeploy/restart |
| Deploy hoise kintu dashboard khulche na | Log dekho — dashboard Facebook login flow er por on hoy. Railway hole domain generate korecho kina check koro |
| Bot offline hoye jay | Render/Replit free plan ghumay — UptimeRobot ping dao, ba Railway/VPS e jao |
| Canvas error | Node 20 use koro; VPS e apt package gula install koro; Replit e `npm rebuild canvas` try koro |
| `/gpt` reply slow/fail | Free Pollinations majhe majhe down thake — `GEMINI_API_KEY` (free) boshao |
| Song download fail | API majhe majhe down thake — bot auto fallback use kore, kichukhon pore try koro |
| Cookie bodlanor por-o purono account | Env var update er por redeploy/restart hoise kina confirm koro |

## Deploy file gula (developer der jonno)

```
Dockerfile              — Railway/Render/Docker image (Node 20 + canvas deps)
railway.json            — Railway: Dockerfile builder, 1 replica, restart policy
render.yaml             — Render: Docker web service, env var prompt, health check
.replit + replit.nix    — Replit: Node 20 + canvas system library
docker-compose.yml      — VPS Docker: env_file, volume, healthcheck
ecosystem.config.js     — VPS PM2: .env loading, autorestart
deploy/zk-bot.service   — VPS systemd unit
.env.example            — Shob env var er list
zkEnv.js                — Startup e env var theke account.txt/config.json banay
```
