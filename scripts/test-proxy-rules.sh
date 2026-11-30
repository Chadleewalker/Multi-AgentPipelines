#!/usr/bin/env bash
# Copyright 2026 Chad Walker
# SPDX-License-Identifier: Apache-2.0

# repo-b30 checks — the re-runnable suite for endpoint mode's proxy rules (DESIGN.md 4.8,
# "Endpoint mode"; change-log row `model-endpoint`): the rule text the host generates for
# one model endpoint, and what the network script does with it.
#
# Docker-free and network-free. It calls scripts/proxy-rules.js directly, and it drives a
# COPY of scripts/pipeline-net.sh in a throwaway root with a recording stand-in for
# `docker` first on PATH — so it needs no daemon, no base image, no pipeline network and no
# target repo, and it generates nothing in this repository's runs/. The sweep discovers it
# by glob (scripts/test-*.sh) and it is safe to run anywhere, including inside a task
# container.
#
# Why it exists at all, when tests/acceptance/repo-b30/ already gated this once: a frozen
# acceptance directory is an artifact of a finished run and is never executed again, and
# what it gated is the only thing standing between a run's endpoint credential and every
# other destination on the network. A regression there is silent — the proxy starts, the
# run works, and the route out is wider than the design says.
#
# What it does NOT cover, on purpose: that a real squid enforces the generated text, and
# that the docker call behaves correctly under MSYS path conversion on the Windows host.
# The first belongs to the live trial; the second is pinned structurally in the Node suite,
# because a check that could only run on one host would read as a failure on the other.
#
# Run from Git Bash:  bash scripts/test-proxy-rules.sh
# POSIX sh only in the body: it must also run as `sh <path>`, which is dash in a container
# and bash on the Windows host — all logic lives in the Node suite so the two shells cannot
# disagree about the result.
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
FAIL=0
pass() { echo "PASS  $1"; }
fail() { echo "FAIL  $1"; FAIL=1; }

# A caller that leaked these would switch the mode or rename the plumbing under the
# fixture. A suite its own environment can turn green is not a regression signal.
unset PIPELINE_ENDPOINT_SCHEME PIPELINE_ENDPOINT_HOST PIPELINE_ENDPOINT_PORT
unset PIPELINE_NET PIPELINE_PROXY PIPELINE_PROXY_PORT PIPELINE_PROXY_IMAGE

echo "== repo-b30 checks: endpoint-mode proxy rules =="

OUT="$(node "$ROOT/tests/unit/proxy-rules.test.js" 2>&1)"; RC=$?
echo "$OUT"

if [ "$RC" -eq 0 ]; then
  pass "unit suite exits 0"
else
  fail "unit suite exited $RC"
fi

# A floor, not an exact count: the suite may grow. What it catches is a suite that silently
# stopped running its fixtures and reported success by checking nothing.
CHECKS="$(echo "$OUT" | grep -c '^ok - ')"
if [ "$CHECKS" -ge 90 ]; then
  pass "unit suite ran $CHECKS checks"
else
  fail "unit suite ran only $CHECKS checks (expected at least 90)"
fi

if [ "$FAIL" -eq 0 ]; then echo "== ALL repo-b30 CHECKS PASSED =="; else echo "== repo-b30 CHECKS FAILED =="; fi
exit $FAIL
