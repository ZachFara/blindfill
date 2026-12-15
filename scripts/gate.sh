#!/bin/sh
# Pre-commit gate: syntax check every JS file and run the unit tests (a few seconds). E2E runs in CI.
set -eu
cd "$(dirname "$0")/.."
files=$(git ls-files '*.js' | grep -v '^node_modules/' || true)
n=0
for f in $files; do node --check "$f"; n=$((n + 1)); done
echo "gate: $n files syntax-checked"
node --test packages/*/test/*.test.js 2>&1 | grep -E '^# (pass|fail)' | tr '\n' ' '
echo
node --test packages/*/test/*.test.js > /dev/null
