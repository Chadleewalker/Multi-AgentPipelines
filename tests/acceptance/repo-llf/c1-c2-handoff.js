#!/usr/bin/env node
// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Frozen acceptance test — what runner/preflight.js hands the network script and the
// egress check (DESIGN.md 4.8 "Endpoint mode"; change-log row `model-endpoint`).
//
// Criteria served: C1 (endpoint mode: exactly the three PIPELINE_ENDPOINT_* variables,
// with the configured values, port defaulted by scheme) and C2 (default mode: none of the
// three — absent, not empty — even when the runner's own environment has them set).
// The default-mode half that already holds today (the network and proxy names still
// arrive) is a guard and lives in guard-c2-c5-preflight-default.js.
//
// Calls the real networkUp / networkDown / egressCheck against recording stand-in scripts
// (lib/preflight-harness.js). No Docker, no network, no Beads.
'use strict';

// Nothing inherited may steer the code under test or the stand-ins.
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
const E = h.ENDPOINT_VARS; // SCHEME, HOST, PORT — in that order

// Calls one of the three entry points and returns what the stand-in script saw.
function callAndRead(fx, which, cfg) {
  fx.reset();
  let threw = null;
  try {
    if (which === 'networkUp') h.preflight.networkUp(fx.root, cfg, h.fakeLog(), 't');
    else if (which === 'networkDown') h.preflight.networkDown(fx.root, cfg);
    else h.preflight.egressCheck(fx.root, cfg);
  } catch (e) { threw = e && e.message; }
  const calls = which === 'egressCheck' ? fx.egress() : fx.net();
  const wantArgv = which === 'networkUp' ? 'up' : which === 'networkDown' ? 'down' : '';
  const seen = calls.find((c) => c.argv === wantArgv) || null;
  return { seen, threw };
}

function plant(values) {
  for (const k of E) delete process.env[k];
  if (values) E.forEach((k, i) => { process.env[k] = values[i]; });
}

try {
  // ---- C1: endpoint mode ---------------------------------------------------------------
  const FIXTURES = [
    { url: 'http://192.168.50.10:8080', want: ['http', '192.168.50.10', '8080'], note: 'explicit port' },
    { url: 'https://models.example.test', want: ['https', 'models.example.test', '443'], note: 'https, no port -> 443' },
    { url: 'http://192.168.50.10', want: ['http', '192.168.50.10', '80'], note: 'http, no port -> 80' },
    { url: 'https://models.example.test:8443', want: ['https', 'models.example.test', '8443'], note: 'https, explicit port wins' },
  ];
  // Values the runner's own environment might hold; the configured ones must win.
  const ambientFor = (def) => ['ftp', def.want[1] === '192.168.50.10' ? 'models.example.test' : '192.168.50.10', '1'];

  for (const fxDef of FIXTURES) {
    for (const ambient of [null, ambientFor(fxDef)]) {
      // The ambient variant is run for the two main fixtures only.
      if (ambient && fxDef.note !== 'explicit port' && fxDef.note !== 'https, no port -> 443') continue;
      plant(ambient);
      const fx = h.makeRoot();
      const cfg = h.makeCfg(fx.target, fxDef.url);
      for (const which of ['networkUp', 'networkDown', 'egressCheck']) {
        const { seen, threw } = callAndRead(fx, which, cfg);
        const tag = `C1: ${which}, ${fxDef.url} (${fxDef.note})${ambient ? ', other values in the runner\'s own environment' : ''}`;
        if (!seen) {
          check(`harness: ${tag} — the stand-in script ran${threw ? ` (threw: ${threw})` : ''}`, false);
          continue;
        }
        const got = E.map((k) => seen.set[k]);
        check(`${tag}: the script receives scheme/host/port ${show(fxDef.want)} (got ${show(got.map((v) => (v === undefined ? '<unset>' : v)))})`,
          got.every((v, i) => v === fxDef.want[i]));
        check(`${tag}: and no other PIPELINE_ENDPOINT_* variable (present: ${show(seen.names)})`,
          show(seen.names) === show([...E].sort()));
      }
    }
  }

  // ---- C2: default mode ------------------------------------------------------------------
  for (const ambient of [['http', '192.168.50.10', '8080'], ['https', 'models.example.test', '443']]) {
    plant(ambient);
    const fx = h.makeRoot();
    const cfg = h.makeCfg(fx.target, null);
    for (const which of ['networkUp', 'networkDown', 'egressCheck']) {
      const { seen, threw } = callAndRead(fx, which, cfg);
      const tag = `C2: ${which}, no modelEndpoint, runner's own environment holds ${show(ambient)}`;
      if (!seen) {
        check(`harness: ${tag} — the stand-in script ran${threw ? ` (threw: ${threw})` : ''}`, false);
        continue;
      }
      const state = E.map((k) => (seen.set[k] === undefined ? '<unset>' : `set:${show(seen.set[k])}`));
      check(`${tag}: the script sees all three ABSENT, not empty (saw ${show(state)})`,
        E.every((k) => k in seen.set && seen.set[k] === undefined));
      check(`${tag}: no PIPELINE_ENDPOINT_* variable at all (present: ${show(seen.names)})`, seen.names.length === 0);
    }
  }
  plant(null);
  check(`harness: no real docker was needed or reached (calls ${show(h.dockerCalls)})`, h.dockerCalls.length === 0);
} catch (e) {
  check(`harness ran without throwing (${e && e.stack})`, false);
} finally {
  h.cleanup();
}
console.log(`${count - failed}/${count} checks passed`);
process.exit(failed ? 1 : 0);
