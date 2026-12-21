<div align="center">

![ZK GOAT BOT](assets/banner.svg)

# 🐐 ZK GOAT BOT 💀

**Messenger chatbot by ZK Zihad**

Engine: **FCA ZK** (original, by ZK Zihad) &nbsp;•&nbsp; Base: [Goat-Bot-V2](https://github.com/ntkhang03/Goat-Bot-V2) by NTKhang

[![FCA ZK](https://img.shields.io/badge/FCA_ZK-2.5.0-8A2BE2?style=for-the-badge)](https://github.com/ventronai/zk-bot)
[![Bot](https://img.shields.io/badge/Bot-v3.0.8-00BFFF?style=for-the-badge)](https://github.com/ventronai/zk-bot)
[![Node](https://img.shields.io/badge/Node-18%2B-339933?style=for-the-badge&logo=node.js&logoColor=white)](https://nodejs.org)
[![Commands](https://img.shields.io/badge/Commands-100-FF69B4?style=for-the-badge)](https://github.com/ventronai/zk-bot)

</div>

---

## 📦 Requirements

- Node.js 18 or newer (20 recommended)
- A separate Facebook account for the bot (never your main account)

## ⚙️ Setup

```bash
git clone https://github.com/ventronai/zk-bot.git
cd zk-bot
npm install
```

1. Put the bot account cookie (C3C fbstate) in `account.txt` — or set `FB_COOKIE` in the host env.
2. In `config.json` set the bot `name`, `prefix` (default `_`), and your Facebook UID in `adminBot`.
3. Keep `ZK_FCA_ENGINE=zk` (FCA ZK is the only engine; `legacy` is a rollback).

## ▶️ Run

```bash
npm start          # or: bash run.sh
```

## 🚀 Deploy

- **Render:** connect the repo (Dockerfile + `render.yaml` included), set env, deploy.
- **Railway:** deploy from GitHub (`railway.json` included), set env.
- **Replit:** import from GitHub, add Secrets, press Run.
- **VPS:** `bash install-vps.sh` (Node 20 + PM2).

## 🧩 Commands

| Command | What it does |
|---|---|
| `_help` | Command list; `_help <command>` shows details |
| `_uptime` | Uptime and session status |
| `_sing <song>` | Full song audio (`-c 10` = names-only list) |
| `_music <song>` | 30-second audio preview |
| `_video` / `_ytb <video>` | YouTube video/audio download |
| `_tiktok <word>` | TikTok search + download; react = next page |
| `_autolink on/off/check` | Auto-download http links in chat |
| `_cricket` | Live cricket scores |
| `_news` | Bengali news |
| `_goatstore` | Public command store (search/list/install) |
| `_raw` | Paste link (bot admin only) |
| `_shell <command>` | Run a server command (bot admin only) |
| `_effect <love\|gift\|celebration\|fire> <text>` | Native Messenger text effect |
| `_bump` | Forward a message natively (reply to it) |
| `_msgcount` | Message counts |
| `_wl on/off` | Whitelist mode |
| `_pending` | Approve pending requests (admin) |
| `_namaz`, `_quran`, `_lyrics`, `_pinterest`, `_gpt`, `_fact`, `_joke`, `_quote`, `_define`, `_currency`, `_calc`, `_qr`, `_wallpaper`, `_meme` | Info and fun commands |

## 📜 Rules

- The cookie lives only in `account.txt` or host env. Never share it, never commit it to a public repo.
- Never run the same cookie on two servers at once.
- Bundle fixes into one deploy; at most 1–2 deploys a day. Every restart is a new Facebook login.
- Checkpoint: approve "This was me" in the Facebook app first, then use a fresh cookie and restart once.
- Admin 😡 reaction on any bot message unsends it.
- Media failures show only a ❌ reaction, no error text.
- Native text effects are live-proven (`_effect`). Avatar effects use captured native stickers only; music stickers use the native catalog route — lookalikes are not shipped.

## 🛠️ Scripts

```bash
bash scripts/check-fca.sh      # npm list | grep fca + FCA ZK load test
bash scripts/test-all.sh       # commands, APIs, login, unit tests
bash scripts/status.sh         # /uptime check
bash scripts/update.sh         # git pull + install + restart
```

## ❤️ Credits

Base framework: Goat-Bot-V2 by NTKhang (see LICENSE). ZK Bot commands and FCA ZK: ZK Zihad.

---

<div align="center">

**Made by ZK Zihad • FCA ZK • Base: Goat-Bot-V2 by NTKhang**

</div>
