#!/usr/bin/env bash
# ZK Bot — full local check (by ZK Zihad)
# Runs: FCA ZK check + config sanity + test suite summary.
# Never prints account.txt contents (cookie) — only that it exists.
set -uo pipefail

cd "$(dirname "$0")/.."

FAIL=0

echo "########## 1/3 FCA ZK ##########"
if bash scripts/check-fca.sh; then
  echo "[OK] FCA ZK"
else
  echo "[FAIL] FCA ZK check"
  FAIL=1
fi

echo
echo "########## 2/3 Config sanity ##########"
if node -e "JSON.parse(require('fs').readFileSync('config.json','utf8')); console.log('config.json: valid JSON')"; then
  echo "[OK] config.json"
else
  echo "[FAIL] config.json is not valid JSON"
  FAIL=1
fi

if node -e "JSON.parse(require('fs').readFileSync('package.json','utf8')); console.log('package.json: valid JSON')"; then
  echo "[OK] package.json"
else
  echo "[FAIL] package.json is not valid JSON"
  FAIL=1
fi

if [ -s account.txt ]; then
  echo "[OK] account.txt exists and is non-empty (contents not shown)"
else
  echo "[WARN] account.txt missing or empty — cookie login will fail (set FB_COOKIE/FB_APPSTATE env or fill account.txt)"
fi

if [ -f index.js ]; then
  echo "[OK] entry file index.js exists"
else
  echo "[FAIL] index.js missing"
  FAIL=1
fi

echo
echo "########## 3/3 Tests ##########"
if bash scripts/test.sh; then
  echo "[OK] tests"
else
  echo "[FAIL] tests"
  FAIL=1
fi

echo
if [ "$FAIL" = "0" ]; then
  echo "== check-all: ALL OK =="
else
  echo "== check-all: SOME CHECKS FAILED (see above) =="
fi
exit "$FAIL"
