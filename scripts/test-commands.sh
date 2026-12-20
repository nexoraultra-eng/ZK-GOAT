#!/usr/bin/env bash
# ZK Bot — command/event syntax test (by ZK Zihad)
# Runs `node --check` on every .js file in scripts/cmds and
# scripts/events. Syntax only — nothing is executed, no login.
set -uo pipefail

cd "$(dirname "$0")/.."

OK=0
FAIL=0
FAILED=()

while IFS= read -r -d '' f; do
  if node --check "$f" >/dev/null 2>&1; then
    OK=$((OK + 1))
  else
    FAIL=$((FAIL + 1))
    FAILED+=("$f")
  fi
done < <(find scripts/cmds scripts/events -name '*.js' -print0)

echo "== Command syntax test =="
echo "OK  : $OK"
echo "FAIL: $FAIL"
if [ "$FAIL" -gt 0 ]; then
  echo "Failed files:"
  for f in "${FAILED[@]}"; do
    echo "  - $f"
    node --check "$f" 2>&1 | head -n 5
  done
  exit 1
fi
echo "All command/event files parse cleanly."
