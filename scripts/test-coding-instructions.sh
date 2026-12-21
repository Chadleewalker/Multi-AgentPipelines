#!/usr/bin/env bash
# Copyright 2026 Chad Walker
# SPDX-License-Identifier: Apache-2.0

# repo-vl8 checks — the re-runnable suite for the code-phase coding instructions
# (DESIGN.md 4 item 3, change-log row `coding-instructions`).
#
# Docker-free and network-free: pipeline/entrypoint.sh is driven with a stub agent and a stub
# verify.js in a throwaway PIPELINE_DIR, so this needs no base image, no pipeline network and
# no target repo. It needs git and node and nothing else. The sweep discovers it by glob
# (scripts/test-*.sh) and it is safe to run anywhere, including inside a task container.
#
# Run from Git Bash:  bash scripts/test-coding-instructions.sh
# POSIX sh only in the body, so `sh scripts/test-coding-instructions.sh` works too.
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
FAIL=0
pass() { echo "PASS  $1"; }
fail() { echo "FAIL  $1"; FAIL=1; }

# Scrub the seams the suite builds for itself out of the child environment. A parent that
# exported WORKSPACE, PIPELINE_DIR or PIPELINE_AGENT_CMD would point the nested runs at the
# live task's workspace or at a real model, and a suite its caller's environment can turn red
# (or green) is not a regression signal.
unset WORKSPACE PIPELINE_DIR PIPELINE_AGENT_CMD PIPELINE_MODEL PIPELINE_MAX_ATTEMPTS \
  PIPELINE_FORK_POINT ISSUE_ID

echo "== repo-vl8 checks: the code-phase coding instructions =="

OUT="$(node "$ROOT/tests/unit/coding-instructions.test.js" 2>&1)"; RC=$?
echo "$OUT"

if [ "$RC" -eq 0 ]; then
  pass "unit suite exits 0"
else
  fail "unit suite exited $RC"
fi

# A count, not just an exit code: a suite whose fixtures stopped being built would exit 0
# having asserted nothing (CLAUDE.md — assert the artifact is right, not merely present).
CHECKS="$(echo "$OUT" | grep -c '^ok - ')"
if [ "$CHECKS" -ge 55 ]; then
  pass "unit suite ran $CHECKS checks"
else
  fail "unit suite ran only $CHECKS checks (expected at least 55)"
fi

if [ "$FAIL" -eq 0 ]; then echo "== ALL repo-vl8 CHECKS PASSED =="; else echo "== repo-vl8 CHECKS FAILED =="; fi
exit $FAIL
