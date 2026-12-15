#!/usr/bin/env bash
# Copyright 2026 Chad Walker
# SPDX-License-Identifier: Apache-2.0
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
FAIL=0
pass() { echo "PASS  $1"; }
fail() { echo "FAIL  $1"; FAIL=1; }

unset PIPELINE_WORKSPACE_ROOT PIPELINE_BD_CMD NODE_OPTIONS

echo "== held-back required checks: runner/heldback-required.js =="

if [ -f "$ROOT/runner/heldback-required.js" ]; then
  pass "runner/heldback-required.js is present"
else
  fail "runner/heldback-required.js is missing"
fi

OUT="$(node "$ROOT/tests/unit/heldback-required.test.js" 2>&1)"; RC=$?
echo "$OUT"

if [ "$RC" -eq 0 ]; then
  pass "unit suite exits 0"
else
  fail "unit suite exited $RC"
fi

CHECKS="$(echo "$OUT" | grep -c '^ok - ')"
if [ "$CHECKS" -ge 3 ]; then
  pass "unit suite ran $CHECKS checks"
else
  fail "unit suite ran only $CHECKS checks (expected at least 3)"
fi

if [ "$FAIL" -eq 0 ]; then echo "== ALL held-back-required CHECKS PASSED =="; else echo "== held-back-required CHECKS FAILED =="; fi
exit $FAIL
