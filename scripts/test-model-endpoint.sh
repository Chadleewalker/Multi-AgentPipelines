#!/usr/bin/env bash
# Copyright 2026 Chad Walker
# SPDX-License-Identifier: Apache-2.0

# repo-1t1 checks — the re-runnable suite for endpoint mode's config key and container
# launch (DESIGN.md 4.8 "Endpoint mode", 4.12, 6 "Auth"; change-log row `model-endpoint`):
# which addresses a run config may name, what the launch arguments carry, which credential
# crosses the boundary and under what name, and that a config naming no endpoint produces
# byte-for-byte the launch it always did.
#
# Docker-free, network-free and credential-free. It loads real configs from a throwaway
# directory, calls the real loadConfig / loadEndpointKey / buildArgs / runTask with
# `child_process.spawn` replaced by a recorder, and drives the real `main()` of
# runner/run.js as a child process from a throwaway copy of `runner/` whose PATH holds
# nothing but node — so preflight stops by itself at "Docker daemon not reachable" and no
# network script can ever run. It generates nothing in this repository's runs/. The sweep
# discovers it by glob (scripts/test-*.sh) and it is safe to run anywhere, including inside
# a task container.
#
# Why it exists when tests/acceptance/repo-1t1/ already gated this once: a frozen
# acceptance directory is an artifact of a finished run and is never executed again, and
# every one of the three things it gated regresses silently — a loosened address table
# still loads every valid config, an extra `-e` in default mode costs nothing visible until
# a Docker suite is next run, and a credential that starts travelling in an argument list
# still works perfectly.
#
# What it does NOT cover, on purpose: that `main()` hands the KEY and not the token all the
# way down to a real launch. That needs a run against a real endpoint and belongs to the
# live trial (the task spec assigns it there); in here the gate and the launch are proven
# separately, which is as far as a Docker-free suite can honestly go.
#
# Run from Git Bash:  bash scripts/test-model-endpoint.sh
# POSIX sh only in the body: it must also run as `sh <path>`, which is dash in a container
# and bash on the Windows host — all logic lives in the Node suite so the two shells cannot
# disagree about the result.
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
FAIL=0
pass() { echo "PASS  $1"; }
fail() { echo "FAIL  $1"; FAIL=1; }

# A caller that leaked any of these would switch the mode, supply a credential or rename the
# plumbing under the fixture. A suite its own environment can turn green is not a regression
# signal. (The Node suite strips these from its own process too; both halves matter, because
# the shell also passes them to the children it starts.)
unset PIPELINE_ENDPOINT_KEY CLAUDE_CODE_OAUTH_TOKEN ANTHROPIC_API_KEY ANTHROPIC_BASE_URL
unset PIPELINE_BD_CMD PIPELINE_EXEC_STUB PIPELINE_DOCKER_CMD RUN_ID RUN_DIR

echo "== repo-1t1 checks: endpoint mode, the config key and the container launch =="

OUT="$(node "$ROOT/tests/unit/model-endpoint.test.js" 2>&1)"; RC=$?
echo "$OUT"

if [ "$RC" -eq 0 ]; then
  pass "unit suite exits 0"
else
  fail "unit suite exited $RC"
fi

# A floor, not an exact count: the suite may grow. What it catches is a suite that silently
# stopped running its fixtures and reported success by checking nothing.
CHECKS="$(echo "$OUT" | grep -c '^ok - ')"
if [ "$CHECKS" -ge 110 ]; then
  pass "unit suite ran $CHECKS checks"
else
  fail "unit suite ran only $CHECKS checks (expected at least 110)"
fi

if [ "$FAIL" -eq 0 ]; then echo "== ALL repo-1t1 CHECKS PASSED =="; else echo "== repo-1t1 CHECKS FAILED =="; fi
exit $FAIL
