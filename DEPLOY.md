# 🚀 ZK Bot v2 — Hosting Guide (by ZK Zihad)

ZK Bot ekhon shob popular hosting e ready. Niche jekono ekta choose koro.

> ⚠️ **Shuru korar age:** `account.txt` te bot er **alt account** er cookie boshao, `config.json` er `adminBot` e tomar UID boshao. Cookie kokhono GitHub e public upload koiro na — private repo use koro ba hosting er file manager e direct boshao.

---

## 1) Render.com (Free, shohoj)

1. GitHub e **private** repo baniye ZK Bot er file upload koro (ba zip theke push koro)
2. [render.com](https://render.com) → New → **Web Service** → repo connect koro
3. Runtime: **Docker** (render.yaml auto-detect hobe)
4. Deploy click koro — bas!
5. Free plan e bot ghumiye jete pare; bot er uptime server (port 3001) on ache. UptimeRobot diye proti 5 min e ping dile ghumabe na.

## 2) Railway.app

1. [railway.app](https://railway.app) → New Project → Deploy from GitHub repo
2. Railway `railway.json` + Dockerfile auto-detect kore deploy korbe
3. Variables tab e chaile `OPENAI_API_KEY` boshao (optional)

## 3) VPS (shobcheye stable — recommended)

```bash
# Node 20 install (Ubuntu)
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt-get install -y nodejs build-essential libcairo2-dev libpango1.0-dev libjpeg-dev libgif-dev librsvg2-dev

# Bot setup
unzip ZK-GoatBot-Fork-v2.zip
cd ZK-GoatBot-Fork
npm install

# PM2 diye 24/7 chalao
npm install -g pm2
pm2 start ecosystem.config.js
pm2 save
pm2 startup
```

Bot bondho/restart: `pm2 restart zk-bot` | Log: `pm2 logs zk-bot`

## 4) Docker (jekono server e)

```bash
docker build -t zk-bot .
docker run -d --name zk-bot --restart unless-stopped -p 3001:3001 zk-bot
```

## 5) Replit

1. Replit e zip import koro
2. Shell e `npm install`
3. Run button — uptime server auto on thakbe

---

## 🛡️ Anti-Suspend Checklist (hosting er pore)

- [ ] Bot **alt account** diye cholche (main ID na)
- [ ] Bot **ek server/IP** thekei cholche (bar bar IP change na)
- [ ] `config.json` e tomar UID `adminBot` e ache
- [ ] `/guard` diye session status ✅ Live dekha jacche
- [ ] `/guard backup` diye ekbar backup niye rekhecho
- [ ] Cookie karo sathe share koro nai

## ❓ Common Problem

| Problem | Solution |
|---|---|
| Bot login hocche na / checkpoint | Browser e bot account login kore verify koro, notun cookie boshao |
| Bot offline hoye jay | VPS/PM2 use koro, ba UptimeRobot ping setup koro |
| Canvas error | Node 18/20 use koro; VPS e uporer apt package gula install koro |
| Song download fail | API majhe majhe down thake — bot auto fallback use kore, kichukhon pore try koro |
