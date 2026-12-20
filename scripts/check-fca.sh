#!/usr/bin/env bash
# ZK Bot — FCA ZK check (by ZK Zihad)
# Shows Node/npm versions, lists installed fca packages, and proves
# require("fca-zk") loads (prints name/version/author). No login,
# no network, no secrets.
set -euo pipefail

cd "$(dirname "$0")/.."

echo "== Node / npm =="
node -v
npm -v

echo
echo "== npm list | grep -i fca =="
npm list --depth=0 2>/dev/null | grep -i fca || echo "(no fca package in npm list output)"

echo
echo "== npm ls fca-zk =="
npm ls fca-zk || true

echo
echo "== require('fca-zk') load test =="
node -e "
const pkg = require('./fb-chat-api/fca-zk/package.json');
const fca = require('fca-zk');
console.log('name    :', pkg.name);
console.log('version :', pkg.version);
console.log('author  :', pkg.author);
console.log('load    :', typeof fca === 'function' ? 'OK (login function exported)' : typeof fca);
console.log('same    :', fca === require('./fb-chat-api/fca-zk') ? 'OK (workspace link = local engine)' : 'DIFFERENT MODULE');
"
