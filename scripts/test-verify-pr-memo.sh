#!/usr/bin/env bash
# Copyright 2026 Chad Walker
# SPDX-License-Identifier: Apache-2.0

# verify-pr's memo of frozen-suite results — scripts/verify-pr-memo.js, loaded only by
# scripts/verify-pr.sh (change-log row `verify-pr-memo`).
#
# Docker-free and network-free: the Node checker needs node, git and bash, builds throwaway
# repositories under the OS temp directory, and drives the real verify-pr.sh against them. The
# sweep discovers it by glob (scripts/test-*.sh).
#
# What it guards: the memo makes verify-pr faster by answering a repeated nested run of a frozen
# suite with the result it already produced. The way that goes wrong is a run answered with a
# result it would NOT have produced — a recorded failure replayed as a pass, or a run with a
# different setting or checkout sharing another's answer. Each of those is pinned by counting
# how often a suite really executed and which exit code came back.
#
# Run from Git Bash:  bash scripts/test-verify-pr-memo.sh
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
FAIL=0
pass() { echo "PASS  $1"; }
fail() { echo "FAIL  $1"; FAIL=1; }

# The checker owns its fixtures and its memo directories. Settings inherited from a caller that
# is itself inside a verify-pr would preload the memo into the checker's own processes.
unset VERIFY_PR_MEMO_DIR VERIFY_PR_NO_MEMO NODE_OPTIONS

echo "== verify-pr memo checks: scripts/verify-pr-memo.js =="

if [ -f "$ROOT/scripts/verify-pr-memo.js" ]; then
  pass "scripts/verify-pr-memo.js is present"
else
  fail "scripts/verify-pr-memo.js is missing"
fi

OUT="$(node "$ROOT/tests/unit/verify-pr-memo.test.js" 2>&1)"; RC=$?
echo "$OUT"

if [ "$RC" -eq 0 ]; then
  pass "memo checker exits 0"
else
  fail "memo checker exited $RC"
fi

# The count is the guard against a checker that silently stops asserting.
CHECKS="$(echo "$OUT" | grep -c '^ok - ')"
if [ "$CHECKS" -ge 31 ]; then
  pass "checker ran $CHECKS checks"
else
  fail "checker ran only $CHECKS checks (expected at least 31)"
fi

if [ "$FAIL" -eq 0 ]; then echo "== ALL VERIFY-PR MEMO CHECKS PASSED =="; else echo "== VERIFY-PR MEMO CHECKS FAILED =="; fi
exit $FAIL
