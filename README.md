<div align="center">

![ZK GOAT BOT](assets/banner.svg)

# 🐐 ZK GOAT BOT 💀

**Messenger chatbot by ZK Zihad**

Engine: **FCA ZK** (original, by ZK Zihad) &nbsp;•&nbsp; Base: [Goat-Bot-V2](https://github.com/ntkhang03/Goat-Bot-V2) by NTKhang

[![FCA ZK](https://img.shields.io/badge/FCA_ZK-2.5.0-8A2BE2?style=for-the-badge)](https://github.com/ventronai/zk-bot)
[![Bot](https://img.shields.io/badge/Bot-v3.4.4-00BFFF?style=for-the-badge)](https://github.com/ventronai/zk-bot)
[![Node](https://img.shields.io/badge/Node-18%2B-339933?style=for-the-badge&logo=node.js&logoColor=white)](https://nodejs.org)
[![Commands](https://img.shields.io/badge/Commands-358-FF69B4?style=for-the-badge)](https://github.com/ventronai/zk-bot)

</div>

---

## 📦 Requirements

- Node.js 18 or newer (20 recommended)
- A separate Facebook account for the bot (never your main account)

## ⚙️ Fork setup (3 steps)

Fork this repo, then:

1. Put the bot account cookie (C3C fbstate) in `account.txt`.
2. In `config.json` set `nickNameBot` (bot name), `prefix` (default `_`), and your Facebook UID in `adminBot`.
3. Deploy — Render, Railway, Replit and VPS files are included.

That is all. No env vars, no tokens, no extra setup: FCA ZK is the default engine and the public GoatStore works out of the box — its catalog reads come from a static GitHub catalog that never sleeps, so the store is always on.

```bash
git clone <your-fork-url>
cd zk-bot
npm install
```

## ▶️ Run

```bash
npm start          # or: bash run.sh
```

## 🚀 Deploy

No env vars are needed on any host — `account.txt` + `config.json` is enough. Optional: `NASA_API_KEY` (free) raises the `_apod` rate limit; without it a demo key is used. All other command APIs are free with no key.

- **Render:** connect the repo (Dockerfile + `render.yaml` included), deploy.
- **Railway:** deploy from GitHub (`railway.json` included).
- **Replit:** import from GitHub, press Run.
- **VPS:** `bash install-vps.sh` (Node 20 + PM2).

## 🧩 Commands

| Command | What it does |
|---|---|
| `_help` | Command list; `_help <command>` shows details |
| `_uptime` | Uptime and session status |
| `_sing <song>` | Full song audio (`-c 10` = names-only list) |
| `_music <song>` | Fast 30-second audio preview (cached per track) |
| `_video` / `_ytb <video>` | YouTube video/audio download |
| `_tiktok <word>` | TikTok search + download; react = next page |
| `_autolink on/off/check` | Auto-download http links in chat |
| `_cricket` | Live cricket scores |
| `_news` | Bengali news |
| `_goatstore` | Public command store (search/list/install) |
| `_raw` | Paste link (bot admin only) |
| `_shell <command>` | Run a server command (bot admin only) |
| `_effect <love\|gift\|celebration\|fire> <text>` | Native Messenger text effect |
| `_msgcount` | Message counts |
| `_wl on/off` | Whitelist mode |
| `_pending` | Approve pending requests (admin) |
| 358 commands | Fun/games, text tools, utility/math/converters, info/API, image cards, group/economy, anime, islamic and more — `_help` lists all |

## 📜 Rules

- The cookie lives only in `account.txt` or host env. Never share it, never commit it to a public repo.
- Never run the same cookie on two servers at once.
- Bundle fixes into one deploy; at most 1–2 deploys a day. Every restart is a new Facebook login.
- Checkpoint: approve "This was me" in the Facebook app first, then use a fresh cookie and restart once.
- Admin 😡 reaction on any bot message unsends it.
- Media failures show only a ❌ reaction, no error text.
- Native text effects are live-proven (`_effect`). Music plays as a fast 30-second audio preview.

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
