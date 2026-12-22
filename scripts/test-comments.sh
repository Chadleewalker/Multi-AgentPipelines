#!/usr/bin/env bash
# Copyright 2026 Chad Walker
# SPDX-License-Identifier: Apache-2.0

# Removed-comment checks — runner/comments.js, which answers which comment lines standing at a
# task's fork point no longer stand at the branch's `HEAD` (DESIGN.md §4.11 and §3.5,
# change-log row `comments-removed`). The answer is evidence a reviewer reads, never a gate:
# the rules read lines rather than languages, so a re-wrapped comment reads as removed and a
# `#` line inside a string reads as a comment, and an LLM judge that could fail a task on
# either would void the three-attempt cap (hard rule 5).
#
# Docker-free, network-free and bd-free: the Node checker builds throwaway BARE repositories
# under the OS temp directory with git plumbing, never through a working tree, so a fixture can
# hold exact bytes — a carriage return, a NUL, a byte that is not UTF-8 — and nothing depends on
# how the machine running it checks files out. It touches neither this repo's working tree nor
# its `runs/` and `workspaces/` trees, so it is safe to run anywhere node and git exist,
# including inside a task container.
#
# Run it if you touch runner/comments.js, because every way of getting this wrong answers
# rather than failing. A reader that lost its output bound does not hang: `spawnSync` reports an
# overrun as `ENOBUFS` with status 0 and a TRUNCATED stdout, so half a file comes back as a
# well-formed list of comments the branch never removed. A reader that looked at the working
# tree instead of the object store answers differently on the CRLF reference host and in an LF
# container for the same pair of commits. And a reader that inherited `GIT_DIR` from the
# container that launched it answers completely, correctly and about another repository.
#
# Run from Git Bash:  bash scripts/test-comments.sh
# POSIX sh only in the body: it must also run as `sh <path>`, which is dash in a container and
# bash on the Windows host. All logic lives in the Node checker, so no two shells can disagree
# about the result.
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CHECKER="$ROOT/tests/unit/comments.test.js"
FAIL=0
pass() { echo "PASS  $1"; }
fail() { echo "FAIL  $1"; FAIL=1; }

# The checker owns its git configuration outright. An inherited GIT_DIR would aim a fixture's
# git at this repository — and it is also the thing the module under test must ignore, so an
# inherited one would make the check that proves it pass for the wrong reason.
unset GIT_DIR
unset GIT_WORK_TREE
unset GIT_COMMON_DIR
unset GIT_INDEX_FILE
unset GIT_OBJECT_DIRECTORY
unset GIT_ALTERNATE_OBJECT_DIRECTORIES
unset PIPELINE_WORKSPACE_ROOT
unset PIPELINE_STATE_DIR

LC_ALL=C
export LC_ALL

echo "== removed-comment checks: runner/comments.js =="

if [ -f "$ROOT/runner/comments.js" ]; then
  pass "runner/comments.js is present"
else
  fail "runner/comments.js is missing"
fi

if [ -f "$CHECKER" ]; then
  pass "tests/unit/comments.test.js is present"
else
  fail "tests/unit/comments.test.js is missing"
fi

OUT="$(node "$CHECKER" 2>&1)"; RC=$?
echo "$OUT"

if [ "$RC" -eq 0 ]; then
  pass "removed-comment checker exits 0"
else
  fail "removed-comment checker exited $RC"
fi

# The count is the guard against a checker that silently stops asserting: a suite whose every
# check vanished still exits 0.
CHECKS="$(echo "$OUT" | grep -c '^ok - ')"
if [ "$CHECKS" -ge 85 ]; then
  pass "checker ran $CHECKS checks"
else
  fail "checker ran only $CHECKS checks (expected at least 85)"
fi

# Naming each section beats trusting the total. These are the sections an edit is tempted to
# drop — the slow ones and the ones whose fixtures look redundant beside the frozen suite — and
# dropping any of them costs nothing visible: the total stays plausible and the rest pass.
for S in \
  "S1:the module's shape, built-in requires, and nothing at load time" \
  "S2:what a comment line is, and what removed means" \
  "S3:which files are examined" \
  "S4:the shape of the answer — order, the fiftieth line, the character cut" \
  "S5:committed content only, and only the repository at dir" \
  "S6:the comparison that cannot be made, and that nothing throws" \
  "S7:a file larger than the output buffer a careless reader gets for free" \
; do
  ID="${S%%:*}"
  WHAT="${S#*:}"
  if echo "$OUT" | grep -q "^ok - $ID "; then
    pass "checker exercised $ID — $WHAT"
  else
    fail "checker ran no $ID check: $WHAT is unproven"
  fi
done

# S5 names every variable that could aim git at another repository. Each refusal is paired with
# a control proving the variable really does redirect a plain git command in that fixture —
# without the control, "the answer did not change" is equally true of a variable git ignores,
# and the check would stay green with the deletion removed.
for C in \
  "S5 control: GIT_DIR really does redirect a plain git command in this fixture" \
  "S5 control: GIT_OBJECT_DIRECTORY really does redirect a plain git command in this fixture" \
; do
  if echo "$OUT" | grep -qF "ok - $C"; then
    pass "the redirect refusals were proved against ${C#S5 control: }"
  else
    fail "a redirect refusal ran without its control: a variable git ignores would satisfy it"
  fi
done

# The one check no frozen acceptance directory makes, and the reason every git call here names
# its own maxBuffer: a truncated read is not an error, it is a smaller answer of the same shape.
if echo "$OUT" | grep -qF 'ok - S7 fixture: each version is larger than a default spawnSync buffer'; then
  pass "the large-file section proved its fixture larger than the default buffer"
else
  fail "the large-file section ran without proving its fixture large enough to overrun"
fi

# A comparison that could not be made has no partial answer: one unreadable file ends the whole
# thing. The fixture reaches it only after an earlier file has already been examined, which is
# where a partial answer would come from.
if echo "$OUT" | grep -qF 'ok - S6 a changed file whose content cannot be read: git-failed, nothing partial'; then
  pass "an unreadable file was proved to end the answer rather than shrink it"
else
  fail "nothing proved that an unreadable file is not silently skipped"
fi

if [ "$FAIL" -eq 0 ]; then
  echo "== ALL REMOVED-COMMENT CHECKS PASSED =="
else
  echo "== REMOVED-COMMENT CHECKS FAILED =="
fi
exit $FAIL
