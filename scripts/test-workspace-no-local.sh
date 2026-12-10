#!/usr/bin/env bash
# Copyright 2026 Chad Walker
# SPDX-License-Identifier: Apache-2.0

# repo-7sa checks — the re-runnable suite for "a task workspace never contains the
# held-back commit" (DESIGN.md §3.1 "Held-back tests", change-log row `held-back-tests`).
#
# A clone from a plain folder path takes git's local optimisation by default and copies or
# hardlinks the remote's whole object store, so a commit kept under
# refs/pipeline/heldback/<id> is readable inside the workspace's `.git` although no ref
# points at it. The Node suite builds exactly that remote, runs the real `prepare()`, and
# requires the commit and its test file to be absent — against a plain-clone control that
# must still contain them, so the absence is the implementation's doing and not a fixture
# that never held them.
#
# Docker-free and network-free: throwaway git repositories under the system temp folder,
# with the Beads layer answered by a stub. Safe to run anywhere, including inside a task
# container. The sweep discovers it by glob (scripts/test-*.sh).
#
# Run from Git Bash:  bash scripts/test-workspace-no-local.sh
# POSIX sh only in the body: it must also run as `sh <path>`, which is dash in a container
# and bash on the Windows host — all logic lives in the Node suite so the two shells cannot
# disagree about the result.
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
FAIL=0
pass() { echo "PASS  $1"; }
fail() { echo "FAIL  $1"; FAIL=1; }

# A leaked seam would let this suite's own environment decide the result: a preloaded
# NODE_OPTIONS follows every child process, and an inherited PIPELINE_WORKSPACE_ROOT would
# put task clones somewhere the suite does not clean up. The Node suite sets the seams it
# needs by name, so nothing has to be passed in.
unset PIPELINE_BD_CMD PIPELINE_WORKSPACE_ROOT NODE_OPTIONS BD_ARGS_LOG
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE

echo "== repo-7sa checks: no held-back commit in a task workspace =="

OUT="$(node "$ROOT/tests/unit/workspace-no-local.test.js" 2>&1)"; RC=$?
echo "$OUT"

if [ "$RC" -eq 0 ]; then
  pass "unit suite exits 0"
else
  fail "unit suite exited $RC"
fi

CHECKS="$(echo "$OUT" | grep -c '^ok - ')"
if [ "$CHECKS" -ge 20 ]; then
  pass "unit suite ran $CHECKS checks"
else
  fail "unit suite ran only $CHECKS checks (expected at least 20)"
fi

# The suite works under the system temp folder and aims the workspace root there itself.
# A clone left in this repo's own workspaces/ would be indistinguishable from a live run's
# to anything reading that directory.
LEFT="$(ls -A "$ROOT/workspaces" 2>/dev/null | grep -c '^pipeline-app-888-')"
if [ "$LEFT" = "0" ]; then
  pass "no task workspace left behind in this repo's workspaces/"
else
  fail "$LEFT fixture workspace(s) left in workspaces/"
fi

if [ "$FAIL" -eq 0 ]; then echo "== ALL repo-7sa CHECKS PASSED =="; else echo "== repo-7sa CHECKS FAILED =="; fi
exit $FAIL
