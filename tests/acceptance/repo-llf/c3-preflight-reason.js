#!/usr/bin/env node
// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Frozen acceptance test — what preflight says, and does, when the egress check fails or
// passes in endpoint mode (DESIGN.md 4.8 "Endpoint mode"; change-log row `model-endpoint`).
//
// Criterion served: C3 — a failing egress check in endpoint mode ends preflight with a
// reason that names the model endpoint and is distinct from the default-mode egress
// reason, the Docker reason and the network reason, before any Beads call; a passing one
// lets preflight proceed. The default-mode reason staying as it is today is a guard and
// lives in guard-c2-c5-preflight-default.js.
//
// Drives the real preflight() through lib/preflight-harness.js: the docker calls are
// answered in-process, the two scripts are stand-ins, Beads is a recorder.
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

// What the failing stand-in prints. Deliberately free of the word the reason must contain.
const MARK = 'FIXTURE-PROBE-MARKER-7391 allowed=000';
const DOCKER_REASON = 'Docker daemon not reachable (is Docker Desktop running?)';
const NETWORK_PREFIX = 'network/sidecar failed to start';
const DEFAULT_PHRASE = 'allowlist not in force';

function drive(url, egressExit) {
  const fx = h.makeRoot({ egressExit, egressSay: MARK });
  const cfg = h.makeCfg(fx.target, url);
  h.resetBd();
  h.dockerCalls.length = 0;
  let res = null;
  let threw = null;
  try { res = h.preflight.preflight(cfg, fx.root, h.fakeLog()); } catch (e) { threw = e && e.message; }
  return { fx, cfg, res, threw, bd: h.bdCalls(), docker: h.dockerCalls.slice() };
}

try {
  h.installBdRecorder();

  for (const [url, want] of [
    ['http://192.168.50.10:8080', ['http', '192.168.50.10', '8080']],
    ['https://models.example.test', ['https', 'models.example.test', '443']],
  ]) {
    // ---- the egress check fails ---------------------------------------------------------
    const f = drive(url, 1);
    const tag = `C3: ${url}, egress check fails`;
    const reason = f.res && typeof f.res.reason === 'string' ? f.res.reason : '';
    check(`harness: ${tag} — preflight returned without throwing (${show(f.threw)})`, f.threw === null && !!f.res);
    check(`harness: ${tag} — both docker gates were answered by the stand-in, none executed (calls ${show(f.docker)})`,
      f.docker.some((a) => a[0] === 'info') && f.docker.some((a) => a[0] === 'image' && a[1] === 'inspect'));
    const egressSeen = f.fx.egress();
    check(`harness: ${tag} — the stand-in egress check ran once (ran ${egressSeen.length})`, egressSeen.length === 1);
    check(`${tag}: the check preflight ran was handed this endpoint (saw ${show(egressSeen[0] && h.ENDPOINT_VARS.map((k) => egressSeen[0].set[k]))})`,
      egressSeen.length === 1 && h.ENDPOINT_VARS.every((k, i) => egressSeen[0].set[k] === want[i]));
    check(`${tag}: preflight fails (got ${show(f.res)})`, !!f.res && f.res.ok === false);
    // The marker is removed first so the stand-in's own output can never supply the word.
    check(`${tag}: the reason names the model endpoint (reason ${show(reason)})`,
      /endpoint/i.test(reason.split(MARK).join('')));
    check(`${tag}: the reason carries the check's own output`, reason.includes(MARK));
    check(`${tag}: the reason is not the default-mode one ("${DEFAULT_PHRASE}")`,
      reason !== '' && !reason.includes(DEFAULT_PHRASE));
    check(`${tag}: the reason is not the Docker reason`, reason !== '' && reason !== DOCKER_REASON && !reason.includes('Docker daemon not reachable'));
    check(`${tag}: the reason is not the network reason`, reason !== '' && !reason.startsWith(NETWORK_PREFIX) && !reason.includes(NETWORK_PREFIX));
    check(`${tag}: it is not reported as a lock refusal`, !!f.res && f.res.locked !== true);
    check(`${tag}: no Beads call was made (saw ${show(f.bd)})`, f.bd.length === 0);
    check(`${tag}: the project lock was released (lock files ${show(f.fx.lockFiles())})`, f.fx.lockFiles().length === 0);
    // The same project can be started again: a lock left behind would refuse it by name.
    let again = null;
    try { again = h.preflight.preflight(f.cfg, f.fx.root, h.fakeLog()); } catch { /* reported next */ }
    check(`${tag}: a second preflight on the same project is not refused by the lock (got ${show(again)})`,
      !!again && again.locked !== true && !/already being run/.test(String(again.reason || '')));

    // ---- the egress check passes --------------------------------------------------------
    const p = drive(url, 0);
    const ptag = `C3: ${url}, egress check passes`;
    check(`harness: ${ptag} — the stand-in egress check ran once (ran ${p.fx.egress().length})`, p.fx.egress().length === 1);
    check(`${ptag}: preflight proceeds (got ${show(p.res)}${p.threw ? `, threw ${p.threw}` : ''})`, !!p.res && p.res.ok === true);
    // Proves the "no Beads call" check above is not vacuous: when preflight gets past the
    // egress check, the recorder does see the stale-issue query.
    check(`${ptag}: the stale-issue Beads query then runs (saw ${show(p.bd)})`,
      p.bd.some((a) => a.includes('list') && a.includes('in_progress')));
  }
} catch (e) {
  check(`harness ran without throwing (${e && e.stack})`, false);
} finally {
  h.cleanup();
}
console.log(`${count - failed}/${count} checks passed`);
process.exit(failed ? 1 : 0);
