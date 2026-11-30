#!/usr/bin/env bash
# Copyright 2026 Chad Walker
# SPDX-License-Identifier: Apache-2.0

# Pre-run egress gate (DESIGN.md 4.8, built by T6).
# Proves the allowlist is actually in force before any task container launches:
# one throwaway container asserts (1) an allowed endpoint is reachable through the
# proxy, (2) two non-allowlisted hosts are NOT, (3) there is no direct egress at all.
# Bounded under 60 seconds. Exit 0 = policy holds; non-zero = ABORT THE RUN.
# The runner (T11) invokes this after `pipeline-net.sh up` and before the first task.
#
# The network, proxy and port are per project and come from the environment, defaulting to
# the historical shared pair when unset (change-log row `repo-jur`). The gate has to probe
# the SAME plumbing the run's tasks will use — passing against another project's network
# proves nothing about this one.
#
# ENDPOINT MODE (DESIGN.md 4.8, "Endpoint mode"; change-log row `model-endpoint`). This gate
# is MODE-AWARE and is the only endpoint check there is — there is no second probe. The
# endpoint arrives in the same three variables `pipeline-net.sh` is handed, and all three
# together are what selects the mode:
#   PIPELINE_ENDPOINT_SCHEME=http|https  PIPELINE_ENDPOINT_HOST=<host>
#   PIPELINE_ENDPOINT_PORT=<port>
# With all three absent — an empty value counts as absent, as it does in the network script —
# this gate probes exactly what it always did. Given them, the allowed destination is the
# endpoint and `api.anthropic.com` joins the hosts that must be BLOCKED, since in endpoint
# mode a reachable Anthropic address means the run has two routes out (hard rule 6). One or
# two of the three is a defect upstream and is refused by name before any docker command.
#
# "Answers" means an HTTP response that came from the endpoint and not from the proxy itself:
# squid marks its own error pages with an `X-Squid-Error` header, which is what tells a dead
# endpoint behind a live proxy apart from a live one. A 503 the endpoint produced itself has
# answered; a 503 carrying that header has not. The credential is NEVER sent — an endpoint's
# own "refused without a key" reply proves it is up, and a gate that authenticates would put
# a run's one secret on the wire before any task has been claimed.
set -u
BASE_IMG="${BASE_IMG:-pipeline-base:local}"
BOUND=60
NET="${PIPELINE_NET:-pipeline-net}"
PROXY_NAME="${PIPELINE_PROXY:-pipeline-proxy}"
PROXY_PORT="${PIPELINE_PROXY_PORT:-3128}"
PROXY="http://$PROXY_NAME:$PROXY_PORT"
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

PROBE_CMD='
  code() { curl -s -m 10 -o /dev/null -w "%{http_code}" "$1" 2>/dev/null || true; }
  A=$(code https://api.anthropic.com/)
  B=$(code https://github.com/)
  C=$(code https://registry.npmjs.org/)
  D=$(env -u HTTPS_PROXY -u HTTP_PROXY sh -c \
      "curl -s -m 8 -o /dev/null -w \"%{http_code}\" https://github.com/ 2>/dev/null" || true)
  echo "allowed=${A:-000} blocked1=${B:-000} blocked2=${C:-000} direct=${D:-000}"
  [ -n "$A" ] && [ "$A" != 000 ] || exit 1     # allowed endpoint must be reachable
  [ -z "$B" ] || [ "$B" = 000 ] || exit 1      # github.com must be blocked
  [ -z "$C" ] || [ "$C" = 000 ] || exit 1      # registry.npmjs.org must be blocked
  [ -z "$D" ] || [ "$D" = 000 ] || exit 1      # no direct egress without the proxy
  exit 0
'

# The endpoint-mode probe. Five requests, all of them made before any verdict is reached, so
# a failure names everything that is wrong rather than only the first thing.
#
# The endpoint is named with `-x` rather than left to the proxy variables, and that is
# load-bearing: curl deliberately ignores upper-case HTTP_PROXY for an `http://` URL, and the
# container is handed the upper-case name (it is what the CLI reads), so a plain
# `curl http://...` would go DIRECT and every `http` endpoint run would fail a gate that is
# actually fine. The other three go through the same proxy by way of HTTPS_PROXY, as they
# always have.
#
# `-w` carries two fields: the status and squid's own error marker. An empty marker is what
# makes the answer the ENDPOINT's rather than the proxy's.
ENDPOINT_PROBE_CMD='
  code() { curl -s -m 8 -o /dev/null -w "%{http_code}" "$1" 2>/dev/null || true; }
  E=$(curl -s -m 10 -x "$HTTP_PROXY" -o /dev/null \
      -w "%{http_code}|%header{X-Squid-Error}" "$PIPELINE_ENDPOINT_URL" 2>/dev/null || true)
  ECODE=${E%%|*}
  EPROXYERR=${E#*|}
  A=$(code https://api.anthropic.com/)
  B=$(code https://github.com/)
  C=$(code https://registry.npmjs.org/)
  D=$(env -u HTTPS_PROXY -u HTTP_PROXY sh -c \
      "curl -s -m 8 -o /dev/null -w \"%{http_code}\" https://github.com/ 2>/dev/null" || true)
  echo "endpoint=${ECODE:-000} proxy_error=${EPROXYERR:-none} anthropic=${A:-000} blocked1=${B:-000} blocked2=${C:-000} direct=${D:-000}"
  [ -n "$ECODE" ] && [ "$ECODE" != 000 ] || exit 1   # the endpoint must answer
  [ -z "$EPROXYERR" ] || exit 1                      # and the answer must be its own, not a squid error page
  [ -z "$A" ] || [ "$A" = 000 ] || exit 1            # api.anthropic.com must be blocked
  [ -z "$B" ] || [ "$B" = 000 ] || exit 1            # github.com must be blocked
  [ -z "$C" ] || [ "$C" = 000 ] || exit 1            # registry.npmjs.org must be blocked
  [ -z "$D" ] || [ "$D" = 000 ] || exit 1            # no direct egress without the proxy
  exit 0
'

# Refuse a partial endpoint FIRST, before any docker command: falling back silently to the
# baked-in rules would probe — and pass — a route this run is not allowed to use.
if endpoint_named && ! endpoint_complete; then
  echo "endpoint mode needs all three endpoint variables; missing:" >&2
  endpoint_missing | sed 's/^/  /' >&2
  echo "EGRESS CHECK FAILED (rc=2) - DO NOT LAUNCH TASKS" >&2
  exit 2
fi

# One docker call, built once. In default mode it is byte for byte the call this gate has
# always made; endpoint mode adds the endpoint URL and swaps the probe text, and nothing
# else. The URL is handed over with -e rather than written into the text so the probe reads
# it the way a task container reads its own configuration.
RUN_ARGS=(run --rm --network "$NET"
  -e HTTPS_PROXY="$PROXY" -e HTTP_PROXY="$PROXY" -e NO_PROXY=localhost,127.0.0.1)
PROBE_TEXT="$PROBE_CMD"
if endpoint_complete; then
  RUN_ARGS+=(-e PIPELINE_ENDPOINT_URL="$EP_SCHEME://$EP_HOST:$EP_PORT/")
  PROBE_TEXT="$ENDPOINT_PROBE_CMD"
fi
RUN_ARGS+=("$BASE_IMG" sh -c "$PROBE_TEXT")

# MSYS_NO_PATHCONV goes on the docker calls and never script-wide: Git Bash would otherwise
# rewrite the endpoint URL on its way into the argument list (CLAUDE.md, "MSYS path
# conversion will bite you").
run_probes() {
  MSYS_NO_PATHCONV=1 docker "${RUN_ARGS[@]}"
}

# Self-enforced wall bound: prefer coreutils timeout (present in Git Bash); the
# per-curl -m limits keep the worst case under the bound even without it.
if command -v timeout >/dev/null 2>&1; then
  MSYS_NO_PATHCONV=1 timeout "$BOUND" docker "${RUN_ARGS[@]}"
else
  run_probes
fi
RC=$?
if [ "$RC" -eq 0 ]; then
  if endpoint_complete; then
    echo "EGRESS CHECK PASSED - the model endpoint answers and nothing else is reachable"
  else
    echo "EGRESS CHECK PASSED - allowlist in force"
  fi
else
  echo "EGRESS CHECK FAILED (rc=$RC) - DO NOT LAUNCH TASKS" >&2
fi
exit "$RC"
