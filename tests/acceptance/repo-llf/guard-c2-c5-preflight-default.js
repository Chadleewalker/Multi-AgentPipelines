#!/usr/bin/env node
// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Frozen acceptance test — GUARDS: default-mode behaviour of runner/preflight.js that
// already holds at the fork point and must still hold after the task (DESIGN.md 4.8;
// change-log row `model-endpoint`). This file is GREEN before the implementation exists,
// by design.
//
// Criteria served: the guard half of C2 (with no modelEndpoint the network script and the
// egress check still receive the run's own network, proxy and port, whatever endpoint
// variables the runner's environment holds) and the preflight half of C5 [guard] (a
// default-mode egress failure keeps the current reason, word for word; a pass proceeds).
// Expected values are literals, never computed by calling the code they guard.
'use strict';

for (const k of Object.keys(process.env)) {
  if (/^(PIPELINE_|GIT_)/i.test(k) || /^(RUN_DIR|BASE_IMG|HTTP_PROXY|HTTPS_PROXY|NO_PROXY)$/i.test(k)) delete process.env[k];
}

const h = require('./lib/preflight-harness.js');

let failed = 0;
let count = 0;
function check(label, ok) {
  count += 1;
  if (ok) console.log(`ok - ${label}`);
  else { failed += 1; console.log(`FAIL - ${label}`); }
}
const show = (v) => JSON.stringify(v);
const MARK = 'FIXTURE-PROBE-MARKER-7391 allowed=000';
const NET_VARS = ['PIPELINE_NET', 'PIPELINE_PROXY', 'PIPELINE_PROXY_PORT'];
const NET_WANT = ['fixture-llf-net', 'fixture-llf-proxy', '3128'];

try {
  // ---- C2 [guard]: the run's own network, proxy and port still arrive --------------------
  for (const ambient of [null, ['http', '192.168.50.10', '8080']]) {
    for (const k of h.ENDPOINT_VARS) delete process.env[k];
    if (ambient) h.ENDPOINT_VARS.forEach((k, i) => { process.env[k] = ambient[i]; });
    const fx = h.makeRoot();
    const cfg = h.makeCfg(fx.target, null);
    const where = ambient ? 'endpoint variables set in the runner\'s environment' : 'clean environment';

    let up = null;
    try { up = h.preflight.networkUp(fx.root, cfg, h.fakeLog(), 't'); } catch { /* reported next */ }
    const upSeen = fx.net().find((c) => c.argv === 'up');
    check(`harness: C2 guard (${where}) — bash ran the stand-in pipeline-net.sh`, !!upSeen);
    check(`C2 guard (${where}): networkUp reports success when the script exits 0`, !!up && up.ok === true);
    check(`C2 guard (${where}): networkUp hands the script network, proxy and port (saw ${show(upSeen && NET_VARS.map((k) => upSeen.set[k]))})`,
      !!upSeen && NET_VARS.every((k, i) => upSeen.set[k] === NET_WANT[i]));

    fx.reset();
    try { h.preflight.networkDown(fx.root, cfg); } catch { /* reported next */ }
    const downSeen = fx.net().find((c) => c.argv === 'down');
    check(`C2 guard (${where}): networkDown hands the script network, proxy and port (saw ${show(downSeen && NET_VARS.map((k) => downSeen.set[k]))})`,
      !!downSeen && NET_VARS.every((k, i) => downSeen.set[k] === NET_WANT[i]));

    fx.reset();
    let eg = null;
    try { eg = h.preflight.egressCheck(fx.root, cfg); } catch { /* reported next */ }
    const egSeen = fx.egress()[0];
    check(`C2 guard (${where}): egressCheck reports success when the script exits 0`, !!eg && eg.ok === true);
    check(`C2 guard (${where}): egressCheck hands the script network, proxy and port (saw ${show(egSeen && NET_VARS.map((k) => egSeen.set[k]))})`,
      !!egSeen && NET_VARS.every((k, i) => egSeen.set[k] === NET_WANT[i]));
  }
  for (const k of h.ENDPOINT_VARS) delete process.env[k];

  // Endpoint mode must not lose them either: the gate has to probe this run's plumbing.
  // (Green today because today's code ignores modelEndpoint entirely.)
  {
    const fx = h.makeRoot();
    const cfg = h.makeCfg(fx.target, 'http://192.168.50.10:8080');
    try { h.preflight.egressCheck(fx.root, cfg); } catch { /* reported next */ }
    const egSeen = fx.egress()[0];
    check(`C2 guard (endpoint config): egressCheck still hands the script network, proxy and port (saw ${show(egSeen && NET_VARS.map((k) => egSeen.set[k]))})`,
      !!egSeen && NET_VARS.every((k, i) => egSeen.set[k] === NET_WANT[i]));
  }

  // ---- C5 [guard]: the default-mode reason, and the default-mode pass --------------------
  h.installBdRecorder();
  {
    const fx = h.makeRoot({ egressExit: 1, egressSay: MARK });
    const cfg = h.makeCfg(fx.target, null);
    h.resetBd();
    let res = null;
    try { res = h.preflight.preflight(cfg, fx.root, h.fakeLog()); } catch { /* reported next */ }
    check(`harness: C5 guard — the docker gates were answered by the stand-in (calls ${show(h.dockerCalls)})`,
      h.dockerCalls.some((a) => a[0] === 'info') && h.dockerCalls.some((a) => a[0] === 'image' && a[1] === 'inspect'));
    check(`C5 guard: a default-mode egress failure fails preflight (got ${show(res)})`, !!res && res.ok === false);
    check(`C5 guard: with the current reason, word for word (got ${show(res && res.reason)})`,
      !!res && res.reason === 'egress check failed — allowlist not in force: FIXTURE-PROBE-MARKER-7391 allowed=000');
    check(`C5 guard: before any Beads call (saw ${show(h.bdCalls())})`, h.bdCalls().length === 0);
    check(`C5 guard: and the project lock is released (lock files ${show(fx.lockFiles())})`, fx.lockFiles().length === 0);
  }
  {
    const fx = h.makeRoot({ egressExit: 0, egressSay: MARK });
    const cfg = h.makeCfg(fx.target, null);
    h.resetBd();
    let res = null;
    try { res = h.preflight.preflight(cfg, fx.root, h.fakeLog()); } catch { /* reported next */ }
    check(`C5 guard: a default-mode egress pass lets preflight proceed (got ${show(res)})`, !!res && res.ok === true);
    check(`C5 guard: and the stale-issue Beads query runs (saw ${show(h.bdCalls())})`,
      h.bdCalls().some((a) => a.includes('list') && a.includes('in_progress')));
  }
} catch (e) {
  check(`harness ran without throwing (${e && e.stack})`, false);
} finally {
  h.cleanup();
}
console.log(`${count - failed}/${count} checks passed`);
process.exit(failed ? 1 : 0);
