#!/usr/bin/env bash
# ZK Bot — run script (by ZK Zihad; base: Goat-Bot-V2 by NTKhang)
#
# Usage:
#   bash run.sh              # install (if needed) + start the bot
#   bash run.sh --install    # force a fresh production install, then start
#   ZK_FORCE_INSTALL=1 bash run.sh
#
# Works on Render/Railway/Replit/VPS/local. npm workspaces: running
# `npm install` at the repo root also links the local FCA ZK engine
# package ("fca-zk": "^2.5.0" -> fb-chat-api/fca-zk), so install
# always happens from the root, never inside fb-chat-api/.
set -euo pipefail

cd "$(dirname "$0")"

# --- Node check (>= 20; undici 7 needs >= 20.18.1) ---------------------------------------------------
if ! command -v node >/dev/null 2>&1; then
  echo "ERROR: Node.js is not installed. Install Node 20 first (see install-vps.sh)." >&2
  exit 1
fi
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "ERROR: ZK Bot needs Node >= 20 (found $(node -v)). Install Node 20." >&2
  exit 1
fi
if ! command -v npm >/dev/null 2>&1; then
  echo "ERROR: npm is not installed. Reinstall Node 20 (npm ships with it)." >&2
  exit 1
fi

# --- Install (production, workspace-aware) --------------------------------
NEED_INSTALL=0
if [ "${ZK_FORCE_INSTALL:-0}" = "1" ] || [ "${1:-}" = "--install" ]; then
  NEED_INSTALL=1
elif [ ! -d node_modules ] || [ ! -e node_modules/fca-zk ]; then
  NEED_INSTALL=1
fi

if [ "$NEED_INSTALL" = "1" ]; then
  echo "Installing ZK Bot dependencies (production)..."
  npm install --omit=dev --no-audit --no-fund
else
  echo "Dependencies already installed (run 'bash run.sh --install' to reinstall)."
fi

# --- Start ------------------------------------------------------------------
# Cap V8 old-space like `npm start` / the Dockerfile so small free
# hosts GC before the platform OOM-kills the bot. A host-provided
# NODE_OPTIONS always wins.
export NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=384}"

echo "Starting ZK Bot (Node $(node -v))..."
# .env support: Node >= 20.6 can load it natively; on older Node the
# host should export the variables itself (Render/Railway/Replit do).
if [ -f .env ] && [ "$NODE_MAJOR" -ge 20 ]; then
  exec node --env-file=.env index.js
else
  exec node index.js
fi
