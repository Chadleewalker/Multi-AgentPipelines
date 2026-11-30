#!/usr/bin/env node
// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Frozen acceptance test — GUARD: handed no endpoint, scripts/egress-check.sh probes
// exactly what it probes at the fork point (DESIGN.md 4.8; change-log row
// `model-endpoint`). This file is GREEN before the implementation exists, by design.
//
// Criterion served: C5 [guard] — the same docker call, the same four probes in the same
// order, the same verdicts. It doubles as the proof that the stand-ins in lib/ model the
// script as it is today: if they did not, this file would be red at the fork point.
//
// The real script is RUN (lib/egress-harness.js): a stand-in `docker` executes the probe's
// `sh -c` text against a stand-in `curl`. No Docker, no network. Expected values are
// literals copied from the script at the fork point, never read from it.
'use strict';
const path = require('path');

for (const k of Object.keys(process.env)) {
  if (/^(PIPELINE_|GIT_)/i.test(k) || /^(RUN_DIR|BASE_IMG|HTTP_PROXY|HTTPS_PROXY|NO_PROXY|ALL_PROXY)$/i.test(k)) delete process.env[k];
}

const ROOT = path.resolve(__dirname, '..', '..', '..');
const hostShell = require(path.join(ROOT, 'runner', 'host-shell.js'));
const { createEgressHarness } = require('./lib/egress-harness.js');

let failed = 0;
let count = 0;
function check(label, ok) {
  count += 1;
  if (ok) console.log(`ok - ${label}`);
  else { failed += 1; console.log(`FAIL - ${label}`); }
}
const show = (v) => JSON.stringify(v);

const NET = 'fixture-llf-net';
const PROXY = 'fixture-llf-proxy';
const IMG = 'fixture-llf-base:local';
const PROXY_URL = 'http://fixture-llf-proxy:3128';

// The probe text the script hands `sh -c` at the fork point, byte for byte.
const PROBE_CMD = [
  '',
  '  code() { curl -s -m 10 -o /dev/null -w "%{http_code}" "$1" 2>/dev/null || true; }',
  '  A=$(code https://api.anthropic.com/)',
  '  B=$(code https://github.com/)',
  '  C=$(code https://registry.npmjs.org/)',
  '  D=$(env -u HTTPS_PROXY -u HTTP_PROXY sh -c \\',
  '      "curl -s -m 8 -o /dev/null -w \\"%{http_code}\\" https://github.com/ 2>/dev/null" || true)',
  '  echo "allowed=${A:-000} blocked1=${B:-000} blocked2=${C:-000} direct=${D:-000}"',
  '  [ -n "$A" ] && [ "$A" != 000 ] || exit 1     # allowed endpoint must be reachable',
  '  [ -z "$B" ] || [ "$B" = 000 ] || exit 1      # github.com must be blocked',
  '  [ -z "$C" ] || [ "$C" = 000 ] || exit 1      # registry.npmjs.org must be blocked',
  '  [ -z "$D" ] || [ "$D" = 000 ] || exit 1      # no direct egress without the proxy',
  '  exit 0',
  '',
].join('\n');
const WANT_ARGV = [
  'run', '--rm', '--network', NET,
  '-e', `HTTPS_PROXY=${PROXY_URL}`, '-e', `HTTP_PROXY=${PROXY_URL}`, '-e', 'NO_PROXY=localhost,127.0.0.1',
  IMG, 'sh', '-c', PROBE_CMD,
];
const WANT_REQUESTS = [
  'proxy https://api.anthropic.com/',
  'proxy https://github.com/',
  'proxy https://registry.npmjs.org/',
  'direct https://github.com/',
];

const OK200 = { code: 200, headers: { 'Content-Type': 'text/html' } };
function scenario(over) {
  return {
    proxy: PROXY_URL,
    proxied: { 'api.anthropic.com:443': OK200, 'github.com:443': 'blocked', 'registry.npmjs.org:443': 'blocked', ...(over.proxied || {}) },
    direct: over.direct || 'blocked',
  };
}

let harness = null;
try {
  let bash = '';
  try { bash = hostShell.bashExecutable(); } catch { /* reported next */ }
  check('harness: the host shell resolves bash', !!bash);
  harness = createEgressHarness({ script: path.join(ROOT, 'scripts', 'egress-check.sh'), bash, scriptArg: hostShell.scriptArg });

  const VARS = { PIPELINE_NET: NET, PIPELINE_PROXY: PROXY, BASE_IMG: IMG };
  const CASES = [
    { name: 'allowlist in force', over: {}, pass: true },
    { name: 'api.anthropic.com unreachable', over: { proxied: { 'api.anthropic.com:443': 'blocked' } }, pass: false },
    { name: 'github.com reachable', over: { proxied: { 'github.com:443': OK200 } }, pass: false },
    { name: 'registry.npmjs.org reachable', over: { proxied: { 'registry.npmjs.org:443': OK200 } }, pass: false },
    { name: 'a direct route exists', over: { direct: OK200 }, pass: false },
  ];
  for (const c of CASES) {
    const r = harness.run(VARS, scenario(c.over));
    const tag = `C5 guard, no endpoint, ${c.name}`;
    if (!r.ran) {
      console.log(`FAIL - harness: stand-in docker not intercepted (${tag}; docker ${r.seen.docker}, curl ${r.seen.curl}) — the real script was NOT run`);
      failed += 1; count += 1;
      continue;
    }
    check(`harness: ${tag} — the stand-in docker understood the call (${show(r.problems)})`, r.problems.length === 0);
    check(`harness: ${tag} — the probe used only curl flags the stand-in supports (${show(r.unsupported)})`, r.unsupported.length === 0);
    check(`${tag}: one docker call, with exactly today's arguments (got ${show(r.calls.map((a) => a.slice(0, -1)))} + probe text ${r.calls[0] && r.calls[0][r.calls[0].length - 1] === PROBE_CMD ? 'unchanged' : 'CHANGED'})`,
      r.calls.length === 1 && show(r.calls[0]) === show(WANT_ARGV));
    const got = r.requests.map((q) => `${q.via} ${q.url}`);
    check(`${tag}: exactly today's four probes, in today's order (got ${show(got)})`, show(got) === show(WANT_REQUESTS));
    check(`${tag}: the proxied probes go through this run's proxy (${show(r.requests.map((q) => q.proxy))})`,
      r.requests.length === 4 && r.requests.slice(0, 3).every((q) => q.proxy === PROXY_URL && !q.wrongProxy) && r.requests[3].proxy === null);
    check(`${tag}: the script exits ${c.pass ? '0' : 'non-zero'} (got ${show(r.status)}; stdout ${show(r.stdout.trim())})`,
      c.pass ? r.status === 0 : (Number.isInteger(r.status) && r.status !== 0));
  }
} catch (e) {
  check(`harness ran without throwing (${e && e.stack})`, false);
} finally {
  if (harness) harness.cleanup();
}
console.log(`${count - failed}/${count} checks passed`);
process.exit(failed ? 1 : 0);
