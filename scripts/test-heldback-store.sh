#!/usr/bin/env bash
# Copyright 2026 Chad Walker
# SPDX-License-Identifier: Apache-2.0

set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
FAIL=0
pass() { echo "PASS  $1"; }
fail() { echo "FAIL  $1"; FAIL=1; }

echo "== held-back store checks: scripts/heldback.js =="

if [ -f "$ROOT/scripts/heldback.js" ]; then
  pass "scripts/heldback.js is present"
else
  fail "scripts/heldback.js is missing"
fi

OUT="$(node "$ROOT/tests/unit/heldback-store.test.js" 2>&1)"; RC=$?
echo "$OUT"

if [ "$RC" -eq 0 ]; then
  pass "heldback store checker exits 0"
else
  fail "heldback store checker exited $RC"
fi

CHECKS="$(echo "$OUT" | grep -c '^PASS')"
if [ "$CHECKS" -ge 10 ]; then
  pass "checker ran $CHECKS PASS lines"
else
  fail "checker ran only $CHECKS PASS lines (expected at least 10)"
fi

if [ "$FAIL" -eq 0 ]; then echo "== ALL HELDBACK STORE CHECKS PASSED =="; else echo "== HELDBACK STORE CHECKS FAILED =="; fi
exit $FAIL
