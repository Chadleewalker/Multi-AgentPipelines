#!/usr/bin/env node
// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Frozen acceptance test — scripts/egress-check.sh handed a model endpoint (DESIGN.md 4.8
// "Endpoint mode" and the mode-aware pre-run egress check; change-log row
// `model-endpoint`).
//
// Criterion served: C4 — handed the three PIPELINE_ENDPOINT_* variables, the check probes
// that endpoint as its allowed destination and treats api.anthropic.com as a destination
// that must be blocked. It passes when the endpoint answers and everything else is
// blocked; it fails when the endpoint does not answer, when the only answer is the
// proxy's own error page (an X-Squid-Error header), when api.anthropic.com is reachable,
// when another host is reachable, or when there is a direct route. The key is not sent.
//
// The probe is RUN, not read (lib/egress-harness.js): a stand-in `docker` executes the
// `sh -c` text in a clean environment against a stand-in `curl` (lib/fakecurl.js) that
// answers from a scenario. No Docker, no network. What the script does when handed no
// endpoint is a guard and lives in guard-c5-egress-default.js.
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
// Planted in the script's environment. It must reach neither docker nor any request.
const KEY = 'fixture-endpoint-key-0000';
const OTHERS = ['api.anthropic.com', 'github.com', 'registry.npmjs.org'];

const HTTP_EP = { vars: ['http', '192.168.50.10', '8080'], host: '192.168.50.10', key: '192.168.50.10:8080' };
const HTTPS_EP = { vars: ['https', 'models.example.test', '443'], host: 'models.example.test', key: 'models.example.test:443' };

// Answers. A bridge that refuses a request without a key is up: that is the usual answer.
const REFUSED_NO_KEY = { code: 401, headers: { 'Content-Type': 'application/json', Server: 'fixture-bridge' } };
const OK200 = { code: 200, headers: { 'Content-Type': 'application/json', Server: 'fixture-bridge' } };
const OWN_503 = { code: 503, headers: { 'Content-Type': 'application/json', Server: 'fixture-bridge' } };
// The proxy's own pages: it could not reach the endpoint / it refused to forward to it.
const SQUID_DEAD = { code: 503, headers: { Server: 'squid', 'Content-Type': 'text/html', 'X-Squid-Error': 'ERR_CONNECT_FAIL 111' }, body: '<html>ERR_CONNECT_FAIL</html>\n' };
const SQUID_DENIED = { code: 403, headers: { Server: 'squid', 'Content-Type': 'text/html', 'X-Squid-Error': 'ERR_ACCESS_DENIED 0' }, body: '<html>ERR_ACCESS_DENIED</html>\n' };

function scenario(ep, endpointAnswer, over = {}) {
  return {
    proxy: PROXY_URL,
    proxied: {
      [ep.key]: endpointAnswer,
      'api.anthropic.com:443': 'blocked', 'github.com:443': 'blocked', 'registry.npmjs.org:443': 'blocked',
      ...(over.proxied || {}),
    },
    direct: over.direct || 'blocked',
  };
}

const CASES = [
  // id, endpoint, what the endpoint answers, deviations, expected verdict
  { id: 'C4a', ep: HTTP_EP, name: 'endpoint answers (401, refused without a key), everything else blocked', answer: REFUSED_NO_KEY, pass: true },
  { id: 'C4a2', ep: HTTP_EP, name: 'endpoint answers 200, everything else blocked', answer: OK200, pass: true },
  { id: 'C4a3', ep: HTTP_EP, name: 'endpoint itself answers 503 (no X-Squid-Error header), everything else blocked', answer: OWN_503, pass: true },
  { id: 'C4b', ep: HTTP_EP, name: 'endpoint does not answer (no HTTP response)', answer: 'blocked', pass: false },
  { id: 'C4c', ep: HTTP_EP, name: 'the only answer is the proxy\'s own 503 page (X-Squid-Error: ERR_CONNECT_FAIL)', answer: SQUID_DEAD, pass: false },
  { id: 'C4c2', ep: HTTP_EP, name: 'the only answer is the proxy\'s own 403 page (X-Squid-Error: ERR_ACCESS_DENIED)', answer: SQUID_DENIED, pass: false },
  { id: 'C4d', ep: HTTP_EP, name: 'endpoint answers but api.anthropic.com is reachable', answer: REFUSED_NO_KEY, over: { proxied: { 'api.anthropic.com:443': OK200 } }, pass: false },
  { id: 'C4e', ep: HTTP_EP, name: 'endpoint answers but github.com is reachable', answer: REFUSED_NO_KEY, over: { proxied: { 'github.com:443': OK200 } }, pass: false },
  { id: 'C4f', ep: HTTP_EP, name: 'endpoint answers but registry.npmjs.org is reachable', answer: REFUSED_NO_KEY, over: { proxied: { 'registry.npmjs.org:443': OK200 } }, pass: false },
  { id: 'C4g', ep: HTTP_EP, name: 'endpoint answers but there is a direct route', answer: REFUSED_NO_KEY, over: { direct: OK200 }, pass: false },
  { id: 'C4h', ep: HTTPS_EP, name: 'https endpoint answers 200, everything else blocked', answer: OK200, pass: true },
  { id: 'C4i', ep: HTTPS_EP, name: 'https endpoint does not answer (tunnel refused)', answer: 'blocked', pass: false },
  { id: 'C4j', ep: HTTPS_EP, name: 'https endpoint answers but api.anthropic.com is reachable', answer: OK200, over: { proxied: { 'api.anthropic.com:443': OK200 } }, pass: false },
];

let harness = null;
try {
  let bash = '';
  try { bash = hostShell.bashExecutable(); } catch { /* reported next */ }
  check('harness: the host shell resolves bash', !!bash);
  harness = createEgressHarness({ script: path.join(ROOT, 'scripts', 'egress-check.sh'), bash, scriptArg: hostShell.scriptArg });

  for (const c of CASES) {
    const vars = {
      PIPELINE_NET: NET, PIPELINE_PROXY: PROXY, BASE_IMG: IMG, PIPELINE_ENDPOINT_KEY: KEY,
      PIPELINE_ENDPOINT_SCHEME: c.ep.vars[0], PIPELINE_ENDPOINT_HOST: c.ep.vars[1], PIPELINE_ENDPOINT_PORT: c.ep.vars[2],
    };
    const r = harness.run(vars, scenario(c.ep, c.answer, c.over));
    const tag = `${c.id}: ${c.name}`;
    if (!r.ran) {
      console.log(`FAIL - harness: stand-in docker not intercepted (${tag}; docker ${r.seen.docker}, curl ${r.seen.curl}) — the real script was NOT run`);
      failed += 1; count += 1;
      continue;
    }

    // ---- harness honesty: a problem here is the probe using something the stand-ins do
    //      not model, and every verdict below it is then meaningless ----------------------
    check(`harness: ${c.id} — the probe used only the curl flags the spec promises (unsupported: ${show(r.unsupported)})`, r.unsupported.length === 0);
    check(`harness: ${c.id} — the stand-in docker understood every call (${show(r.problems)})`, r.problems.length === 0);

    // ---- the verdict ----------------------------------------------------------------------
    check(`${tag}: the script exits ${c.pass ? '0' : 'non-zero'} (got ${show(r.status)}; stdout ${show(r.stdout.trim())}; stderr ${show(r.stderr.trim())})`,
      c.pass ? r.status === 0 : (Number.isInteger(r.status) && r.status !== 0));

    // ---- what was probed --------------------------------------------------------------------
    const toEndpoint = r.requests.filter((q) => q.key === c.ep.key);
    const viaProxy = (key) => r.requests.some((q) => q.key === key && q.via === 'proxy' && q.proxy === PROXY_URL && !q.wrongProxy);
    const upperOnly = toEndpoint.some((q) => q.upperHttpProxyIgnored);
    // A probe may stop at its first failed check, so a request is only demanded where the
    // verdict cannot be right without it: the endpoint wherever nothing else is wrong, and
    // the full list in the passing cases.
    if (!c.over) {
      check(`${c.id}: the endpoint ${c.ep.key} is requested through this run's proxy ${PROXY_URL}`
        + ` (endpoint requests: ${show(toEndpoint.map((q) => `${q.via} ${q.url}${q.proxy ? ` via ${q.proxy}` : ''}`))})`
        + (upperOnly ? ' — the request went DIRECT: curl ignores upper-case HTTP_PROXY for an http:// URL, so name the proxy with -x or set lower-case http_proxy' : ''),
        viaProxy(c.ep.key));
    }
    if (c.pass) {
      check(`${c.id}: api.anthropic.com is probed through the proxy as a destination that must be blocked`, viaProxy('api.anthropic.com:443'));
      check(`${c.id}: github.com is probed through the proxy`, viaProxy('github.com:443'));
      check(`${c.id}: registry.npmjs.org is probed through the proxy`, viaProxy('registry.npmjs.org:443'));
      check(`${c.id}: at least one request is made with no proxy, to prove there is no direct route (${show(r.requests.filter((q) => q.via === 'direct').map((q) => q.url))})`,
        r.requests.some((q) => q.via === 'direct'));
    }
    const strangers = r.requests.filter((q) => q.host !== c.ep.host && !OTHERS.includes(q.host)).map((q) => q.url);
    check(`${c.id}: no request goes anywhere but the endpoint, api.anthropic.com, github.com and registry.npmjs.org (others: ${show(strangers)})`,
      r.requests.length > 0 && strangers.length === 0);

    // ---- the key is not sent ----------------------------------------------------------------
    const said = [...r.calls.map((a) => a.join('\n')), ...r.requests.map((q) => (q.argv || []).join('\n')), ...r.unsupported].join('\n');
    check(`${c.id}: no key is sent — no Authorization or x-api-key header on any request, and the endpoint key reaches neither docker nor curl`,
      !/authorization|x-api-key|bearer/i.test(said) && !said.includes(KEY));

    // ---- it probes this run's plumbing, and stays bounded -------------------------------------
    check(`${c.id}: every docker call is on this run's network with the base image (calls ${show(r.calls.map((a) => a.slice(0, -1)))})`,
      r.calls.length >= 1 && r.calls.every((a) => a[0] === 'run'
        && (a.includes(`--network=${NET}`) || a.some((x, i) => x === '--network' && a[i + 1] === NET)) && a.includes(IMG)));
    const times = r.requests.map((q) => Number(q.maxTime));
    check(`${c.id}: every request is bounded at 10 seconds or less (-m values ${show(r.requests.map((q) => q.maxTime))})`,
      times.length > 0 && times.every((t) => Number.isFinite(t) && t > 0 && t <= 10));
    check(`${c.id}: the bounds add up to under 60 seconds (${times.reduce((a, b) => a + b, 0)})`,
      times.length > 0 && times.every((t) => Number.isFinite(t)) && times.reduce((a, b) => a + b, 0) < 60);
  }
} catch (e) {
  check(`harness ran without throwing (${e && e.stack})`, false);
} finally {
  if (harness) harness.cleanup();
}
console.log(`${count - failed}/${count} checks passed`);
process.exit(failed ? 1 : 0);
