#!/usr/bin/env bash
# Copyright 2026 Chad Walker
# SPDX-License-Identifier: Apache-2.0

# The endpoint-mode held-back requirement — runner/heldback-required.js and runner/run.js's
# `runQueue` (DESIGN.md §4.4 and §4.12, change-log row `held-back-tests`).
#
# Docker-free, network-free and bd-free: the Node checker builds throwaway bare repositories
# under the OS temp directory and replaces Beads, the task container, the forge and `docker
# image inspect` with recording stubs through the PIPELINE_BD_CMD, PIPELINE_EXEC_STUB,
# PIPELINE_GH_CMD and PIPELINE_DOCKER_CMD seams, so it touches neither this repo's working
# tree nor its `runs/` and `workspaces/` trees. Safe to run anywhere node and git exist,
# including inside a task container.
#
# Run it if you touch runner/heldback-required.js or runner/run.js's `runQueue`, because
# every way of getting this requirement wrong is invisible from inside a working run: a
# remote that cannot be asked, read as "this project holds back nothing", skips every task
# for the wrong reason and still produces a plausible manifest; a ref matched by its tail
# counts the branch `refs/heads/refs/pipeline/heldback/app-2` as app-2's set; a ref matched
# by its prefix hands app-20's set to app-2; and an unbounded `ls-remote` does not hang but
# ANSWERS — eventually, with nothing — so a skipped queue is all a reviewer ever sees.
#
# Run from Git Bash:  bash scripts/test-heldback-required.sh
# POSIX sh only in the body: it must also run as `sh <path>`, which is dash in a container
# and bash on the Windows host. All logic lives in the Node checker, so no two shells can
# disagree about the result.
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
FAIL=0
pass() { echo "PASS  $1"; }
fail() { echo "FAIL  $1"; FAIL=1; }

# The checker owns its fixtures. An inherited seam would aim it at a real workspace root, a
# real docker or a real bd — the three things this suite must never touch.
unset PIPELINE_WORKSPACE_ROOT
unset PIPELINE_KEEP_WORKSPACE
unset PIPELINE_BD_CMD
unset PIPELINE_EXEC_STUB
unset PIPELINE_GH_CMD
unset PIPELINE_DOCKER_CMD

LC_ALL=C
export LC_ALL

echo "== endpoint-mode held-back requirement: runner/heldback-required.js, runQueue =="

if [ -f "$ROOT/runner/heldback-required.js" ]; then
  pass "runner/heldback-required.js is present"
else
  fail "runner/heldback-required.js is missing"
fi

OUT="$(node "$ROOT/tests/unit/heldback-required.test.js" 2>&1)"; RC=$?
echo "$OUT"

if [ "$RC" -eq 0 ]; then
  pass "held-back requirement checker exits 0"
else
  fail "held-back requirement checker exited $RC"
fi

# The count is the guard against a checker that silently stops asserting: a suite whose
# every check vanished still exits 0.
CHECKS="$(echo "$OUT" | grep -c '^ok - ')"
if [ "$CHECKS" -ge 40 ]; then
  pass "checker ran $CHECKS checks"
else
  fail "checker ran only $CHECKS checks (expected at least 40)"
fi

# The two checks a future edit is most tempted to drop, because dropping either leaves the
# total plausible and every remaining check green. The bound's fixture is the slow one; the
# failed-check fixture is the one that looks redundant beside the empty-list fixture, and is
# the only thing separating an answer from silence. Name the rules rather than trust a count.
if echo "$OUT" | grep -q '^ok - A10 the bound'; then
  pass "checker exercised the query time bound"
elif echo "$OUT" | grep -q '^NOTE - A9 the time bound is not exercised on Windows'; then
  pass "checker skipped the time bound on Windows and said so"
else
  fail "checker ran no time-bound check and printed no skip note: the bound is unproven"
fi

if echo "$OUT" | grep -q '^ok - C3 the reason is NOT the no-tests one'; then
  pass "checker separated a failed check from an empty answer"
else
  fail "checker did not separate a failed check from an empty answer"
fi

if [ "$FAIL" -eq 0 ]; then
  echo "== ALL HELD-BACK REQUIREMENT CHECKS PASSED =="
else
  echo "== HELD-BACK REQUIREMENT CHECKS FAILED =="
fi
exit $FAIL
