# ZK Bot v2.1 — VPS Deploy Guide (by ZK Zihad)

Base: Goat-Bot-V2 by NTKhang. VPS = shobcheye stable option: bot 24/7 cholbe, ghumabe na, IP change hobe na (checkpoint risk kom). Ubuntu 22.04 / 24.04 dhore guide lekha.

Duita run method ache — **jekono ekta** choose koro:
- **Method A: PM2** (shohoj, recommended beginner der jonno)
- **Method B: systemd** (Linux er nijer service system)
- **Method C: Docker Compose** (Docker jana thakle, shobcheye clean)

---

## Step 0: Ja ja lagbe

- Ekta VPS (1 GB RAM-i jotheshto; Hetzner/Oracle Cloud/Contabo jekono)
- Bot er **alt Facebook account** er cookie (main ID na!)
- Tomar Facebook UID (admin)
- SSH access (phone theke Termius app diyeo hobe)

Cookie paoar upay: browser e bot account login → **Cookie-Editor** extension → Export → **Header String** → copy.

---

## Step 1: Node.js 20 install

```bash
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt-get install -y nodejs
node -v   # v20.x dekhabe
```

## Step 2: Canvas build dependencies

Bot er image command (music cover card, rank card) er jonno native library lage:

```bash
sudo apt-get install -y build-essential python3 pkg-config \
  libcairo2-dev libpango1.0-dev libjpeg-dev libgif-dev librsvg2-dev \
  fonts-noto fonts-noto-color-emoji git
```

## Step 3: Bot download + install

```bash
sudo mkdir -p /opt/zk-bot
sudo chown $USER:$USER /opt/zk-bot
git clone https://github.com/ventronai/zk-bot.git /opt/zk-bot
cd /opt/zk-bot
npm install
```

> Nijer fork/repo hole clone URL ta nijer ta boshao. Zip theke install korle `unzip` kore file gula `/opt/zk-bot` e rakho.

## Step 4: .env banano (secret ekhanei thakbe)

```bash
cp .env.example .env
nano .env
```

Ei 2 ta obosshoi boshao:

```
FB_COOKIE=c_user=...; xs=...; datr=...   <- bot alt account er cookie
ADMIN_UID=100012345678901               <- tomar UID
```

Optional: `GEMINI_API_KEY` (free, aistudio.google.com theke — `/gpt` er jonno).

```bash
chmod 600 .env
```

⚠️ `.env` kokhono GitHub e upload koiro na. Cookie bodlate hole shudhu `.env` edit kore restart — repo te haat deoar dorkar nai.

## Step 5A: PM2 diye chalao (Method A)

```bash
sudo npm install -g pm2
cd /opt/zk-bot
pm2 start ecosystem.config.js
pm2 save
pm2 startup    # output e ekta command dibe — copy kore run koro (reboot e auto-start)
pm2 logs zk-bot
```

Log e login success dekhlei bot online ✅. Messenger group e `/ping` test koro.

Useful command:

```bash
pm2 restart zk-bot --update-env   # .env bodlanor por
pm2 stop zk-bot
pm2 status
```

## Step 5B: systemd diye chalao (Method B)

```bash
# Dedicated user (recommended)
sudo useradd --system --home /opt/zk-bot --shell /usr/sbin/nologin zkbot
sudo chown -R zkbot:zkbot /opt/zk-bot

# Service install
sudo cp /opt/zk-bot/deploy/zk-bot.service /etc/systemd/system/zk-bot.service
sudo systemctl daemon-reload
sudo systemctl enable --now zk-bot
journalctl -u zk-bot -f
```

> Root hishebe chalate chaile `zk-bot.service` file e `User=zkbot`/`Group=zkbot` bodle `root` kore dao (useradd step lagbe na). Tobe dedicated user-i safer.

Useful command:

```bash
sudo systemctl restart zk-bot     # .env bodlanor por
sudo systemctl status zk-bot
sudo systemctl stop zk-bot
```

## Step 5C: Docker Compose diye chalao (Method C)

```bash
# Docker install (ekbar)
curl -fsSL https://get.docker.com | sudo sh

cd /opt/zk-bot
cp .env.example .env   # FB_COOKIE + ADMIN_UID boshao
docker compose up -d --build
docker compose logs -f
```

Database ar session backup named volume e thakbe — rebuild korleo data harabe na.

## Step 6: Firewall + Dashboard

Dashboard (bot er web panel + uptime page) port **3001** e chole. Dashboard dorkar holei kebol port khulo:

```bash
sudo ufw allow 3001/tcp
sudo ufw enable
```

Tarpor browser e: `http://<vps-ip>:3001`

⚠️ Dashboard ekta admin surface — public internet e khula rakha risk. Valo practice:
- Dashboard na lagle port bondho rakho (bot Messenger e emnitei cholbe), ba
- SSH tunnel diye dekho: `ssh -L 3001:localhost:3001 user@vps-ip`, ba
- Domain + reverse proxy (Caddy/Nginx) + HTTPS boshao

Uptime check er jonno `http://<vps-ip>:3001/uptime` use korte paro.

## Update procedure (notun version ashle)

```bash
cd /opt/zk-bot
git pull
npm install
```

Tarpor method onujayi restart:

```bash
pm2 restart zk-bot --update-env        # PM2
sudo systemctl restart zk-bot          # systemd
docker compose up -d --build           # Docker
```

`.env` file `git pull` e muche na (git e nai) — cookie/UID thik thakbe.

## Problem hole

| Problem | Solution |
|---|---|
| `npm install` e canvas build fail | Step 2 er apt package gula install hoise kina check koro; Node 20 use koro (`node -v`) |
| Bot login hocche na / checkpoint | Browser e bot account login kore verify koro, notun cookie `.env` er `FB_COOKIE` te boshao, restart |
| Dashboard khulche na | `pm2 logs zk-bot` / `journalctl -u zk-bot` dekho; port 3001 khula ache kina (`sudo ufw status`); bot login success er por dashboard on hoy |
| Bot majhe majhe offline | VPS RAM check koro (`free -h`); `pm2 status` e restart count dekho |
| Port 3001 already in use | `.env` te `PORT=3002` boshao (Docker hole compose er port mapping-o bodlao) |

## Anti-suspend reminder

- Alt account use koro, main ID na
- Bot ek VPS/IP thekei chalao — bar bar server bodlale checkpoint risk bare
- `/guard` diye session check, `/guard backup` diye backup rakho
- Cookie karo sathe share koiro na
