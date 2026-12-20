#!/usr/bin/env bash
# ZK Bot — login readiness test (by ZK Zihad)
# Parses account.txt and prints cookie KEY NAMES ONLY (never
# values), checks config.json fields, prints ready / not-ready.
# No network, no login attempt.
set -uo pipefail

cd "$(dirname "$0")/.."

READY=1

echo "== account.txt =="
if [ ! -s account.txt ]; then
  echo "[WARN] account.txt missing or empty"
  echo "       (on Render/Railway/Replit the cookie can come from FB_COOKIE/FB_APPSTATE env instead)"
  READY=0
else
  node -e "
const fs = require('fs');
const raw = fs.readFileSync('account.txt', 'utf8').trim();
let keys = [];
let format = 'unknown';
try {
  const j = JSON.parse(raw);
  if (Array.isArray(j)) {
    format = 'appstate JSON array';
    keys = j.map(e => e && (e.key || e.name)).filter(Boolean);
  } else if (j && typeof j === 'object') {
    format = 'appstate JSON object';
    keys = Object.keys(j);
  }
} catch {
  if (raw.includes('=')) {
    format = 'cookie header string';
    keys = raw.split(';').map(p => p.split('=')[0].trim()).filter(Boolean);
  }
}
console.log('format   :', format);
console.log('keys     :', keys.length ? keys.join(', ') : '(none found)');
console.log('has c_user:', keys.includes('c_user') ? 'yes' : 'no');
console.log('has xs    :', keys.includes('xs') ? 'yes' : 'no');
if (!keys.includes('c_user') || !keys.includes('xs')) process.exitCode = 2;
" || READY=0
fi

echo
echo "== config.json =="
node -e "
const c = require('./config.json');
const name = c.nickNameBot || c.name || c.botName || '';
const prefix = c.prefix || '';
const admins = Array.isArray(c.adminBot) ? c.adminBot.filter(Boolean) : [];
console.log('bot name :', name ? 'set' : 'MISSING');
console.log('prefix   :', prefix ? JSON.stringify(prefix) : 'MISSING');
console.log('adminBot :', admins.length ? admins.length + ' UID(s) set' : 'MISSING');
if (!name || !prefix || !admins.length) process.exitCode = 2;
" || READY=0

echo
echo "== engine =="
echo "ZK_FCA_ENGINE: ${ZK_FCA_ENGINE:-zk (default)}"

echo
if [ "$READY" = "1" ]; then
  echo "== test-login: READY =="
else
  echo "== test-login: NOT READY (fix the items above) =="
fi
exit $((1 - READY))
