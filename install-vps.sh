#!/usr/bin/env bash
# ZK Bot — Ubuntu VPS installer (by ZK Zihad; base: Goat-Bot-V2 by NTKhang)
#
# Usage (on the VPS, Ubuntu 22.04/24.04):
#   git clone <your-zk-bot-repo-url> /opt/zk-bot
#   cd /opt/zk-bot
#   bash install-vps.sh
#
# Or let the script clone for you:
#   ZK_REPO_URL=<your-zk-bot-repo-url> bash install-vps.sh [/opt/zk-bot]
#
# It installs Node 20 + PM2 + canvas system libraries, installs the
# bot's production dependencies, and starts the bot under PM2
# (survives reboots). Fork-ready (v3.1.3): no env vars needed —
# account.txt (cookie) + config.json (name/prefix/adminBot) only.
set -euo pipefail

APP_DIR="${1:-/opt/zk-bot}"
if [ -f ./package.json ] && grep -q '"name": "zk-goatbot"' ./package.json 2>/dev/null; then
  APP_DIR="$(pwd)"
fi

SUDO=""
if [ "$(id -u)" -ne 0 ]; then
  SUDO="sudo"
fi

echo "== ZK Bot VPS install =="
echo "App dir: $APP_DIR"

# --- System packages --------------------------------------------------------
echo "-- Installing system packages (canvas libs, ffmpeg, build tools)..."
$SUDO apt-get update
$SUDO apt-get install -y --no-install-recommends \
  ca-certificates curl git build-essential python3 pkg-config ffmpeg \
  libcairo2-dev libpango1.0-dev libjpeg-dev libgif-dev librsvg2-dev \
  fonts-noto fonts-noto-color-emoji

# --- Node 20 (NodeSource) ---------------------------------------------------
NODE_MAJOR=0
if command -v node >/dev/null 2>&1; then
  NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
fi
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "-- Installing Node.js 20 (NodeSource)..."
  curl -fsSL https://deb.nodesource.com/setup_20.x | $SUDO -E bash -
  $SUDO apt-get install -y nodejs
fi
echo "Node: $(node -v)  npm: $(npm -v)"

# --- yt-dlp (video/audio downloads; Dockerfile parity) ----------------------
if ! command -v yt-dlp >/dev/null 2>&1; then
  echo "-- Installing yt-dlp..."
  $SUDO curl -fsSL https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux \
    -o /usr/local/bin/yt-dlp
  $SUDO chmod +x /usr/local/bin/yt-dlp
fi
echo "yt-dlp: $(yt-dlp --version 2>/dev/null || echo missing)"

# --- PM2 ----------------------------------------------------------------------
if ! command -v pm2 >/dev/null 2>&1; then
  echo "-- Installing PM2..."
  $SUDO npm install -g pm2
fi

# --- Bot files ------------------------------------------------------------------
if [ ! -f "$APP_DIR/package.json" ]; then
  if [ -n "${ZK_REPO_URL:-}" ]; then
    echo "-- Cloning ZK Bot into $APP_DIR ..."
    $SUDO mkdir -p "$(dirname "$APP_DIR")"
    $SUDO chown "$(id -u):$(id -g)" "$(dirname "$APP_DIR")" || true
    git clone "$ZK_REPO_URL" "$APP_DIR"
  else
    echo "ERROR: no ZK Bot files at $APP_DIR." >&2
    echo "Clone your repo first, then re-run this script inside it:" >&2
    echo "  git clone <your-zk-bot-repo-url> $APP_DIR" >&2
    echo "  cd $APP_DIR && bash install-vps.sh" >&2
    exit 1
  fi
fi
cd "$APP_DIR"

# --- Dependencies ------------------------------------------------------------------
echo "-- Installing production dependencies (npm workspaces: FCA ZK links automatically)..."
npm install --omit=dev --no-audit --no-fund

# No .env needed (v3.1.3): account.txt + config.json is enough.
# An optional .env (see .env.example) is loaded by zkEnv.js if present.
touch account.txt

# --- Start under PM2 ---------------------------------------------------------------
echo "-- Starting ZK Bot under PM2..."
if [ -f ecosystem.config.js ]; then
  pm2 start ecosystem.config.js
else
  pm2 start index.js --name zk-bot
fi
pm2 save
# Boot persistence: pm2 prints a sudo command for systemd; run it when we can.
pm2 startup systemd -u "$(id -un)" --hp "$HOME" || true

cat <<'NEXT'

== Next steps ==
1. Cookie: put the bot alt-account cookie in account.txt.
   Never share the cookie.
2. Config: edit config.json — "nickNameBot" (bot name),
   "prefix", and your Facebook UID in "adminBot".
3. Deploy done: no env vars needed (FCA ZK is the default
   engine, the public GoatStore works out of the box).
4. Restart after edits:  pm2 restart zk-bot
5. Watch logs:           pm2 logs zk-bot
6. Dashboard/uptime:     http://<vps-ip>:3001/uptime

If PM2 printed a `sudo env PATH=... pm2 startup` line above,
copy and run it once so the bot also starts after a reboot.
NEXT
