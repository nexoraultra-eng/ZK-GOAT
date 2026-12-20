#!/usr/bin/env bash
# ZK Bot — update (by ZK Zihad)
# git pull + production install + restart hint.
# NOTE: every restart is a fresh Facebook login surface — update
# only when needed, and bundle changes into one update.
set -euo pipefail

cd "$(dirname "$0")/.."

echo "== git pull =="
if [ -d .git ]; then
  git pull
else
  echo "No .git folder here — skipping pull (zip install?). Update the files manually."
fi

echo
echo "== npm install --omit=dev =="
npm install --omit=dev --no-audit --no-fund

echo
echo "== Restart =="
if command -v pm2 >/dev/null 2>&1 && pm2 describe zk-bot >/dev/null 2>&1; then
  pm2 restart zk-bot --update-env
  echo "Restarted under PM2. Logs: pm2 logs zk-bot"
else
  echo "PM2 bot not found. Restart manually:"
  echo "  bash run.sh            # plain"
  echo "  pm2 start ecosystem.config.js && pm2 save   # VPS/PM2"
  echo "  Render/Railway/Replit: redeploy from the dashboard"
fi
