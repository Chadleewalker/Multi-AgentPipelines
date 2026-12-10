#!/usr/bin/env bash
# Copyright 2026 Chad Walker
# SPDX-License-Identifier: Apache-2.0

# Held-back test runner checks — runner/heldback.js, the host-side step that runs a task's
# held-back set against the branch the container produced (DESIGN.md §3.1 and §4.4,
# change-log row `held-back-tests`).
#
# Docker-free, network-free and bd-free: the Node checker builds throwaway git repositories
# under the OS temp directory and replaces Docker with a recording stub through the
# PIPELINE_DOCKER_CMD seam, so it touches neither this repo's working tree nor its `runs/`
# and `workspaces/` trees. Safe to run anywhere node and git exist, including inside a task
# container — run it if you touch runner/heldback.js, because the held-back set is the one
# suite the coding agent could not read while it worked, and every way of getting its
# assembly wrong is invisible from inside a working run: a tree exported through a checkout
# converts a line ending and fails a correct branch, a prefix-matched ref runs a
# neighbouring issue's tests under this issue's id, and a credential left in the Docker
# child's environment reaches a container that has no business holding one.
#
# Run from Git Bash:  bash scripts/test-heldback.sh
# POSIX sh only in the body: it must also run as `sh <path>`, which is dash in a container
# and bash on the Windows host. All logic lives in the Node checker, so no two shells can
# disagree about the result.
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
FAIL=0
pass() { echo "PASS  $1"; }
fail() { echo "FAIL  $1"; FAIL=1; }

# The checker owns its fixtures. An inherited seam would aim it at a real workspace root or
# at a real docker, which are the two things this suite must never touch.
unset PIPELINE_WORKSPACE_ROOT
unset PIPELINE_DOCKER_CMD

LC_ALL=C
export LC_ALL

echo "== held-back runner checks: runner/heldback.js =="

if [ -f "$ROOT/runner/heldback.js" ]; then
  pass "runner/heldback.js is present"
else
  fail "runner/heldback.js is missing"
fi

OUT="$(node "$ROOT/tests/unit/heldback.test.js" 2>&1)"; RC=$?
echo "$OUT"

if [ "$RC" -eq 0 ]; then
  pass "held-back checker exits 0"
else
  fail "held-back checker exited $RC"
fi

# The count is the guard against a checker that silently stops asserting: a suite whose
# every check vanished still exits 0.
CHECKS="$(echo "$OUT" | grep -c '^ok - ')"
if [ "$CHECKS" -ge 130 ]; then
  pass "checker ran $CHECKS checks"
else
  fail "checker ran only $CHECKS checks (expected at least 130)"
fi

# The time cap's fixtures are the slow ones, so they are the ones a future edit is most
# tempted to drop — and dropping them costs nothing visible: the total above stays
# plausible and every remaining check passes. Name the rule instead of trusting the count.
if echo "$OUT" | grep -q '^ok - U15 .*timeout'; then
  pass "checker exercised the container time cap, including the timeout result"
else
  fail "checker ran no timeout check: the time cap is unproven"
fi

if [ "$FAIL" -eq 0 ]; then echo "== ALL HELD-BACK CHECKS PASSED =="; else echo "== HELD-BACK CHECKS FAILED =="; fi
exit $FAIL
