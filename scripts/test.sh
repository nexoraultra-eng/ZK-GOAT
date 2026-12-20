#!/usr/bin/env bash
# ZK Bot — run the full test suite (by ZK Zihad)
# Usage: bash scripts/test.sh [extra node --test args...]
set -euo pipefail

cd "$(dirname "$0")/.."

echo "== ZK Bot tests =="
node --test tests/*.test.js "$@"
