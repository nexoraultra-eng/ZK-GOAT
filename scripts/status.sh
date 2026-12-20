#!/usr/bin/env bash
# ZK Bot — status check (by ZK Zihad)
# Usage:
#   bash scripts/status.sh                      # http://localhost:10000/uptime
#   bash scripts/status.sh https://your-bot.onrender.com/uptime
#   BOT_URL=https://your-bot.onrender.com bash scripts/status.sh
set -euo pipefail

URL="${1:-${BOT_URL:-http://localhost:10000}}"
case "$URL" in
  */uptime) ;;
  *) URL="${URL%/}/uptime" ;;
esac

echo "== GET $URL =="
if curl -fsS --max-time 15 "$URL"; then
  echo
  echo "Uptime endpoint: OK"
else
  echo
  echo "Uptime endpoint: FAILED (bot down, sleeping, or wrong URL)"
fi

echo
echo "== Local process check =="
if pgrep -af "node.*index.js|node.*Goat.js" >/dev/null 2>&1; then
  pgrep -af "node.*index.js|node.*Goat.js" || true
  echo "Bot process: running"
else
  echo "Bot process: not found locally (normal when checking a remote host)"
fi

if command -v pm2 >/dev/null 2>&1; then
  echo
  echo "== PM2 =="
  pm2 status zk-bot 2>/dev/null || pm2 status || true
fi
