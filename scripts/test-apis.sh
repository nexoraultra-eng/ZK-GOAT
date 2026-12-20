#!/usr/bin/env bash
# ZK Bot — external API ping test (by ZK Zihad)
# Checks the public APIs the bot depends on. Prints OK/FAIL per
# API and the GoatStore catalog total. No secrets involved.
set -uo pipefail

FAIL=0

check_http() {
  local name="$1" url="$2"
  local code
  code="$(curl -s --max-time 20 -o /dev/null -w '%{http_code}' "$url" 2>/dev/null || echo 000)"
  if [ "$code" != "000" ]; then
    echo "[OK]   $name (HTTP $code)"
  else
    echo "[FAIL] $name (no response within 20s)"
    FAIL=1
  fi
}

echo "== GoatStore API =="
HEALTHZ_URL="${ZK_STORE_API_BASE:-https://zk-goatstore-api.onrender.com}/healthz"
BODY="$(curl -fsS --max-time 30 "$HEALTHZ_URL" 2>/dev/null || true)"
if [ -n "$BODY" ]; then
  echo "[OK]   GoatStore healthz"
  TOTAL="$(printf '%s' "$BODY" | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{try{const j=JSON.parse(d);console.log(j.total ?? j.count ?? j.commands ?? 'unknown')}catch{console.log('unparseable')}})" 2>/dev/null || echo unknown)"
  echo "       catalog total: $TOTAL"
else
  echo "[FAIL] GoatStore healthz (no response within 30s — free instance may be waking; retry)"
  FAIL=1
fi

echo
echo "== Media APIs =="
check_http "Piped (pipedapi.cmf.sh)" "https://pipedapi.cmf.sh/"
check_http "TikWM apex (tikwm.com)" "https://tikwm.com/api/"

echo
if [ "$FAIL" = "0" ]; then
  echo "== test-apis: ALL OK =="
else
  echo "== test-apis: SOME FAILED (network/APIs can be flaky — retry once) =="
fi
exit "$FAIL"
