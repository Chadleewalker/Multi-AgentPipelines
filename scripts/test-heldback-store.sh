#!/usr/bin/env bash
# Copyright 2026 Chad Walker
# SPDX-License-Identifier: Apache-2.0

# Held-back store checks — scripts/heldback.js, the planning-time step that stores a task's
# held-back test set in the target and publishes it to `origin` under
# `refs/pipeline/heldback/<id>` (DESIGN.md §3.1 and change-log row `held-back-tests`).
# runner/heldback.js, covered by scripts/test-heldback.sh, is the other half: it fetches that ref
# by name and runs the set against the branch a container produced.
#
# Docker-free, network-free and bd-free: the Node checker builds throwaway git repositories under
# the OS temp directory, runs the tool as a child process from a working directory that is not
# the target, and computes every expected SHA itself from the file bytes. It touches neither this
# repo's working tree nor its `runs/` and `workspaces/` trees, so it is safe to run anywhere node
# and git exist, including inside a task container.
#
# Run it if you touch scripts/heldback.js, because a held-back set is stored once by a planning
# session and read months later by a verifier, and every way of getting it wrong writes something
# plausible: a set exported through an index or a checkout is a complete, well-formed commit
# whose line endings were rewritten on the way in, and it fails a branch that is correct. The
# checker's S5 section is the one that can see that — it stores into a target configured with
# `core.autocrlf=true` and a `.gitattributes` declaring every path `text eol=crlf`, and carries
# the control that proves the same bytes DO change when added through that target's index, so
# "unchanged" is a property of the tool rather than of git.
#
# Sections S10 to S14 cover the safety checks and `--replace`: the ref already existing on either
# side or both, a path under `tests/heldback/` being tracked, `--from` pointing inside the target's
# own `tests/acceptance`, the reachability check that runs after the store, and the requests that
# could not be run at all. Each is paired with an authorised control through the same entry point,
# because every refusal in them is equally satisfied by a tool that refuses everything.
#
# It also carries the two things the frozen tests/acceptance/repo-h6w/ suite recorded as
# `[untested]`: tree paths are forward-slash paths at any depth, which no Linux host can observe
# because its own separator is already "/", and mode 100644 for a source file the host marked
# executable, which no Windows host can observe because it cannot mark one. Each half is covered
# where it can be seen, which is why this suite belongs in the full sweep on the Windows host and
# not only in a container.
#
# Run from Git Bash:  bash scripts/test-heldback-store.sh
# POSIX sh only in the body: it must also run as `sh <path>`, which is dash in a container and
# bash on the Windows host. All logic lives in the Node checker, so no two shells can disagree
# about the result.
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CHECKER="$ROOT/tests/unit/heldback-store.test.js"
FAIL=0
pass() { echo "PASS  $1"; }
fail() { echo "FAIL  $1"; FAIL=1; }

# The checker owns its fixtures and its git configuration outright. An inherited seam would aim
# it at a real workspace root; an inherited GIT_DIR would aim a fixture's git at this repository.
unset PIPELINE_WORKSPACE_ROOT
unset PIPELINE_DOCKER_CMD
unset PIPELINE_STATE_DIR

LC_ALL=C
export LC_ALL

echo "== held-back store checks: scripts/heldback.js =="

if [ -f "$ROOT/scripts/heldback.js" ]; then
  pass "scripts/heldback.js is present"
else
  fail "scripts/heldback.js is missing"
fi

if [ -f "$CHECKER" ]; then
  pass "tests/unit/heldback-store.test.js is present"
else
  fail "tests/unit/heldback-store.test.js is missing"
fi

# No path under tests/heldback/ is ever committed to this repository: the fixtures are built at
# test time in the system temp folder, and a stored set lives under a ref, never on a branch.
if [ -z "$(git -C "$ROOT" ls-files -- tests/heldback 2>/dev/null)" ]; then
  pass "no path under tests/heldback is tracked in this repository"
else
  fail "a path under tests/heldback is tracked in this repository"
fi

OUT="$(node "$CHECKER" 2>&1)"; RC=$?
echo "$OUT"

if [ "$RC" -eq 0 ]; then
  pass "store checker exits 0"
else
  fail "store checker exited $RC"
fi

# The count is the guard against a checker that silently stops asserting: a suite whose every
# check vanished still exits 0.
CHECKS="$(echo "$OUT" | grep -c '^ok - ')"
if [ "$CHECKS" -ge 380 ]; then
  pass "checker ran $CHECKS checks"
else
  fail "checker ran only $CHECKS checks (expected at least 380)"
fi

# Naming each section beats trusting the total. These are the sections a future edit is tempted
# to drop — they are the slow ones, each builds its own repository pair, and dropping any of them
# costs nothing visible: the total stays plausible and every remaining check passes.
for S in \
  "S1:the module's shape and its built-in-only requires" \
  "S2:the issue-id rule, including the near misses either side of it" \
  "S3:one store of a known set against an independently computed SHA" \
  "S4:forward-slash tree paths at depth, sorted by the byte order of the full path" \
  "S5:byte fidelity against a target configured to rewrite line endings" \
  "S6:the identity rule, and the caller's GIT_AUTHOR_* reaching nothing" \
  "S7:the refusals, each paired with an authorised control" \
  "S8:nothing else in the target is touched, and --repo is not the working directory" \
  "S9:main returns a number rather than ending the process" \
  "S10:the ref already exists, each side named on its own, and --replace" \
  "S11:tests/heldback/ tracked, including origin's default branch as origin holds it now" \
  "S12:--from at, below and relatively inside the target's tests/acceptance" \
  "S13:the reachability check, and that it creates no ref while making it" \
  "S14:could not run, and its precedence over a refusal" \
; do
  ID="${S%%:*}"
  WHAT="${S#*:}"
  if echo "$OUT" | grep -q "^ok - $ID "; then
    pass "checker exercised $ID — $WHAT"
  else
    fail "checker ran no $ID check: $WHAT is unproven"
  fi
done

# S5's control is what gives its byte-fidelity checks their meaning: without it, "the stored bytes
# equal the source bytes" is equally true of a fixture whose target would not have rewritten them.
if echo "$OUT" | grep -q '^ok - S5 control: a CRLF file in this fixture would have been rewritten by the index'; then
  pass "the byte-fidelity section proved its fixture discriminating"
else
  fail "the byte-fidelity section ran without its control: an unchanged-bytes check proves nothing"
fi

# Likewise for the refusals: every one of them is satisfied by a tool that refuses everything.
if echo "$OUT" | grep -q '^ok - S7 control: a safe id stores into the same fixture and exits 0'; then
  pass "the refusal section proved a safe id still stores"
else
  fail "the refusal section ran without its authorised control"
fi

# The same argument, once per safety section. A tool that refused every request would satisfy
# every refusal in S10 to S14 and nothing else; each control is the request that must still store,
# through the same entry point and into the same fixture the refusal was decided in.
for C in \
  "S10 control: the first store into a clean fixture: exits 0" \
  "S11 control: the file only on a non-default branch of origin still stores: exits 0" \
  "S12 control: --from a folder outside the target with the same text in its path: exits 0" \
  "S13 control: nothing reaches the commit: exits 0" \
  "S14 control: a correct request into the same fixture: exits 0" \
; do
  if echo "$OUT" | grep -qF "ok - $C"; then
    pass "the ${C%% *} refusals were proved against an authorised control"
  else
    fail "${C%% *} ran without its authorised control: refusing everything would satisfy it"
  fi
done

# The one check in S13 that no frozen acceptance directory could make, and the reason the fetch
# carries --refmap= and --no-tags: the check must answer its question without changing the answer.
if echo "$OUT" | grep -qF 'ok - S13 origin has a branch whose history only contains the commit: the check created or moved no branch, tag or remote-tracking ref in the target'; then
  pass "the reachability check fetched what it needed and created no ref doing it"
else
  fail "the reachability check was not proved to create no ref while fetching"
fi

if [ "$FAIL" -eq 0 ]; then
  echo "== ALL HELD-BACK STORE CHECKS PASSED =="
else
  echo "== HELD-BACK STORE CHECKS FAILED =="
fi
exit $FAIL
