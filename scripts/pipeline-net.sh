#!/usr/bin/env bash
# Copyright 2026 Chad Walker
# SPDX-License-Identifier: Apache-2.0

# Closed task network + allowlist proxy sidecar lifecycle (DESIGN.md 4.8, 4.12).
# V1 manual tool; the runner (T11) owns this lifecycle in real runs by shelling here.
#
#   bash scripts/pipeline-net.sh up      # build sidecar, create net, start, wait ready
#   bash scripts/pipeline-net.sh down    # tear both down
#
# The network and the sidecar are PER PROJECT, so two runner processes against different
# projects cannot tear each other's plumbing down (DESIGN.md 4.8; change-log row
# `repo-jur`). The runner passes its own names in; unset falls back to the historical
# shared pair, which is what every test suite here uses.
#   PIPELINE_NET=<network>  PIPELINE_PROXY=<sidecar>  PIPELINE_PROXY_PORT=<port>
#   defaults:  pipeline-net (internal)      pipeline-proxy            3128
#   PIPELINE_PROXY_IMAGE=<tag> selects an owned image for isolated verification.
# Task containers join with:
#   --network "$PIPELINE_NET" -e HTTPS_PROXY=http://$PIPELINE_PROXY:$PIPELINE_PROXY_PORT \
#   -e HTTP_PROXY=... -e NO_PROXY=localhost,127.0.0.1
#
# ENDPOINT MODE (DESIGN.md 4.8, "Endpoint mode"; change-log row `model-endpoint`). A run
# may replace the whole baked-in route with one user-named model endpoint. The endpoint
# arrives here as three variables, and all three together are what selects the mode:
#   PIPELINE_ENDPOINT_SCHEME=http|https  PIPELINE_ENDPOINT_HOST=<host>
#   PIPELINE_ENDPOINT_PORT=<port>
# `up` then generates the proxy's rule text for that one destination under the git-ignored
# runs/ and bind-mounts it at /etc/squid/squid.conf, so the shared proxy image is neither
# rebuilt differently nor ever given a user's address. With all three absent this script
# issues exactly the docker commands it always did and generates nothing. One or two of
# the three is a defect upstream: `up` names what is missing and refuses before any docker
# command, since falling back silently to the baked-in rules would send a run's credential
# to the wrong place. Taking the network down is never refused — a failed start has to be
# cleanable.
set -u
NET="${PIPELINE_NET:-pipeline-net}"
PROXY="${PIPELINE_PROXY:-pipeline-proxy}"
PROXY_PORT="${PIPELINE_PROXY_PORT:-3128}"
# Production keeps the historical tag. Worktree tests must select an owned tag:
# rebuilding a shared tag can replace its image, even with no container restart.
IMG="${PIPELINE_PROXY_IMAGE:-pipeline-proxy:local}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BASE_IMG="${BASE_IMG:-pipeline-base:local}"
# An empty value counts as not set: a variable exported as "" carries no endpoint.
EP_SCHEME="${PIPELINE_ENDPOINT_SCHEME:-}"
EP_HOST="${PIPELINE_ENDPOINT_HOST:-}"
EP_PORT="${PIPELINE_ENDPOINT_PORT:-}"

# The three variables, named — one per line, in the order a reader expects them.
endpoint_missing() {
  [ -n "$EP_SCHEME" ] || echo "PIPELINE_ENDPOINT_SCHEME"
  [ -n "$EP_HOST" ]   || echo "PIPELINE_ENDPOINT_HOST"
  [ -n "$EP_PORT" ]   || echo "PIPELINE_ENDPOINT_PORT"
}
endpoint_named() { [ -n "$EP_SCHEME$EP_HOST$EP_PORT" ]; }
endpoint_complete() { [ -n "$EP_SCHEME" ] && [ -n "$EP_HOST" ] && [ -n "$EP_PORT" ]; }

# Write this run's rule text and echo the path to it. The generator is reached with `node`
# from scripts/ and depends on nothing outside scripts/ and docker/, so a plain repo
# checkout is enough. MSYS_NO_PATHCONV is deliberately NOT set here: on the Windows host
# this ROOT is a Git Bash path and node needs MSYS to convert it, which is also why the
# variable goes on the docker call alone and never on the whole script.
generate_rules() {
  mkdir -p "$ROOT/runs/endpoint-rules" || return 1   # a fresh clone has no runs/
  out="$ROOT/runs/endpoint-rules/squid-$PROXY.conf"  # per project, so `up` is repeatable
  PIPELINE_ENDPOINT_SCHEME="$EP_SCHEME" \
  PIPELINE_ENDPOINT_HOST="$EP_HOST" \
  PIPELINE_ENDPOINT_PORT="$EP_PORT" \
    node "$ROOT/scripts/proxy-rules.js" > "$out" || return 1
  printf '%s' "$out"
}

# Docker wants the mount source in the host's own spelling; Git Bash hands us /c/... and
# would rewrite the container-side half of the argument as well, hence `cygpath -m` here
# and MSYS_NO_PATHCONV=1 on the call itself (CLAUDE.md, "MSYS path conversion will bite
# you"). Neither exists outside the Windows host, where the path is already native.
mount_source() {
  if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi
}

up() {
  # Refuse a partial endpoint FIRST — before the build, so no docker command is issued at
  # all and nothing starts on rules that were meant to be replaced.
  if endpoint_named && ! endpoint_complete; then
    echo "endpoint mode needs all three endpoint variables; missing:" >&2
    endpoint_missing | sed 's/^/  /' >&2
    exit 2
  fi
  RULES=""
  if endpoint_complete; then
    RULES="$(generate_rules)" || { echo "could not generate endpoint proxy rules" >&2; exit 1; }
    echo "endpoint mode: proxy rules at $RULES"
  fi
  # Build and run the same selected tag; never retag the shared image as a side effect.
  docker build -q -t "$IMG" "$ROOT/docker/proxy" >/dev/null || { echo "proxy image build failed"; exit 1; }
  docker network inspect "$NET" >/dev/null 2>&1 || docker network create --internal "$NET" >/dev/null
  docker rm -f "$PROXY" >/dev/null 2>&1 || true
  if [ -n "$RULES" ]; then
    # The generated rules replace the image's own; the image stays the last argument.
    MSYS_NO_PATHCONV=1 docker run -d --name "$PROXY" \
      -v "$(mount_source "$RULES"):/etc/squid/squid.conf:ro" "$IMG" >/dev/null
  else
    docker run -d --name "$PROXY" "$IMG" >/dev/null          # default bridge: egress side
  fi
  docker network connect "$NET" "$PROXY"                     # internal side: tasks reach it by this name
  # Ready when squid answers HTTP on the internal side (any response counts). The probe
  # must use this run's own proxy name and port — it is the same URL the tasks get.
  for i in $(seq 1 15); do
    if docker run --rm --network "$NET" "$BASE_IMG" \
         sh -c "curl -s -m 2 -o /dev/null http://$PROXY:$PROXY_PORT" 2>/dev/null; then
      echo "$NET up (proxy $PROXY ready)"; return 0
    fi
    sleep 1
  done
  echo "proxy $PROXY did not become ready"; exit 1
}

down() {
  docker rm -f "$PROXY" >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
  echo "$NET down"
}

case "${1:-}" in
  up) up ;;
  down) down ;;
  *) echo "usage: pipeline-net.sh up|down" >&2; exit 2 ;;
esac
