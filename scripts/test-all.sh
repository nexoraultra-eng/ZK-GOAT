#!/usr/bin/env bash
# ZK Bot — run every test script (by ZK Zihad)
# check-fca + test-commands + test-apis + test-login + npm test,
# then a summary table. Continues past failures so one run shows
# everything.
set -uo pipefail

cd "$(dirname "$0")/.."

declare -a NAMES=()
declare -a RESULTS=()

run_step() {
  local name="$1"; shift
  echo
  echo "########## $name ##########"
  if "$@"; then
    NAMES+=("$name"); RESULTS+=("PASS")
  else
    NAMES+=("$name"); RESULTS+=("FAIL")
  fi
}

run_step "check-fca"     bash scripts/check-fca.sh
run_step "test-commands" bash scripts/test-commands.sh
run_step "test-apis"     bash scripts/test-apis.sh
run_step "test-login"    bash scripts/test-login.sh
run_step "npm test"      npm test

echo
echo "########## SUMMARY ##########"
FAIL=0
for i in "${!NAMES[@]}"; do
  printf '%-16s %s\n' "${NAMES[$i]}" "${RESULTS[$i]}"
  [ "${RESULTS[$i]}" = "FAIL" ] && FAIL=1
done

echo
if [ "$FAIL" = "0" ]; then
  echo "== test-all: ALL PASS =="
else
  echo "== test-all: SOME FAILED (see sections above) =="
fi
exit "$FAIL"
