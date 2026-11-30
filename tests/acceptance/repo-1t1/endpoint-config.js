#!/usr/bin/env node
// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Frozen acceptance test — repo-1t1, criterion 4: the `modelEndpoint` accept/refuse table
// (DESIGN.md 4.8 "Endpoint mode — which addresses a config may name", 4.12).
//
// Every case writes a throwaway `run.config.<name>.json` and loads it through the REAL
// `loadConfig` in runner/config.js. Nothing here touches the network: the DNS module is
// wrapped only to prove that refusing `http` to a hostname asked no resolver anything.
//
// Criteria served: C4 (the endpoint-mode half; the "no modelEndpoint" half is a guard and
// lives in guard-default-mode.js).
//
// RED at the fork point: `loadConfig` passes an unknown key through unvalidated, so every
// refusal case loads and no timeout is defaulted.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const dns = require('dns');

for (const k of Object.keys(process.env)) {
  if (/^(PIPELINE_|GIT_|ANTHROPIC_|CLAUDE_)/i.test(k) || /^RUN_DIR$/i.test(k)) delete process.env[k];
}

const ROOT = path.resolve(__dirname, '..', '..', '..');
let failed = 0;
function check(label, ok, detail) {
  if (ok) console.log(`ok - ${label}`);
  else { failed += 1; console.log(`FAIL - ${label}${detail ? ` — ${detail}` : ''}`); }
}
const show = (v) => { try { return JSON.stringify(v); } catch { return String(v); } };

// Any resolver call made while a config loads is counted. Classifying a hostname by looking
// it up is exactly what the design refuses to do.
let dnsCalls = 0;
for (const name of ['lookup', 'resolve', 'resolve4', 'resolve6', 'resolveAny', 'reverse']) {
  const real = dns[name];
  if (typeof real === 'function') dns[name] = function counted(...a) { dnsCalls += 1; return real.apply(dns, a); };
  const realP = dns.promises && dns.promises[name];
  if (typeof realP === 'function') {
    dns.promises[name] = function countedP(...a) { dnsCalls += 1; return realP.apply(dns.promises, a); };
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'accept-1t1-config-'));
let seq = 0;
// Returns { cfg } on a successful load, { error } on a refusal.
function load(loadConfig, modelEndpoint) {
  seq += 1;
  const file = path.join(tmp, `run.config.fixture-case-${seq}.json`);
  fs.writeFileSync(file, JSON.stringify({
    targetRepoPath: '/srv/fixture/target',
    targetRepoRemote: 'https://example.invalid/fixture/target.git',
    image: 'fixture-image:local',
    model: 'fixture-top-level-model',
    modelEndpoint,
  }, null, 2));
  try { return { cfg: loadConfig(file) }; } catch (e) { return { error: String(e && e.message ? e.message : e) }; }
}

function main() {
  let loadConfig;
  try { ({ loadConfig } = require(path.join(ROOT, 'runner', 'config.js'))); } catch (e) {
    check('C4: runner/config.js loads', false, e.message);
    return;
  }

  // ---- accepted URLs ----
  const ACCEPT = [
    ['http to a private-range number address (192.168.x.x)', 'http://192.168.50.10:8080'],
    ['http to a private-range number address (10.x.x.x)', 'http://10.1.2.3:8080'],
    ['http to a private-range number address (172.16.x.x, the bottom of the range)', 'http://172.16.0.5:8080'],
    ['http to a private-range number address (172.31.x.x, the top of the range)', 'http://172.31.255.1:8080'],
    ['https to a public hostname', 'https://models.example.test'],
    ['https to a public hostname with a port', 'https://models.example.test:8443'],
    ['https to a private-range number address', 'https://192.168.50.10:8443'],
  ];
  for (const [what, url] of ACCEPT) {
    const r = load(loadConfig, { url, model: 'fixture-local-model' });
    const me = r.cfg && r.cfg.modelEndpoint;
    // Accepting is only half of it: the loaded value must be the endpoint-mode shape, with
    // both timeouts defaulted — which is also what makes these rows red at the fork point.
    check(`C4: accepted — ${what} (${url})`,
      Boolean(me) && me.url === url && me.model === 'fixture-local-model'
        && me.streamIdleTimeoutMs === 1800000 && me.byteStreamIdleTimeoutMs === 1800000,
      r.error ? `refused: ${r.error}` : `loaded ${show(me)}`);
  }

  // ---- refused URLs: each refusal names modelEndpoint.url ----
  // Built at run time so no credential-shaped URL literal sits in a tracked file.
  const withUserAndPassword = ['http://', 'fixtureuser', ':', 'fixturepass', '@', '192.168.50.10:8080'].join('');
  const withUserOnly = ['https://', 'fixtureuser', '@', 'models.example.test'].join('');
  const REFUSE_URL = [
    ['http to a public number address', 'http://203.0.113.7:8080'],
    ['http to 172.15.x.x, just below the private range', 'http://172.15.0.1:8080'],
    ['http to 172.32.x.x, just above the private range', 'http://172.32.0.1:8080'],
    ['http to a hostname', 'http://models.example.test:8080'],
    ['http to localhost', 'http://localhost:8080'],
    ['https to localhost', 'https://localhost'],
    ['http to 127.0.0.1', 'http://127.0.0.1:8080'],
    ['https to 127.0.0.1', 'https://127.0.0.1'],
    ['https to another 127.x.x.x address', 'https://127.5.5.5'],
    ['a URL carrying a user name and a password', withUserAndPassword],
    ['a URL carrying a user name only', withUserOnly],
    ['a string that is not a URL', 'not a url'],
  ];
  const before = dnsCalls;
  for (const [what, url] of REFUSE_URL) {
    const r = load(loadConfig, { url, model: 'fixture-local-model' });
    check(`C4: refused, naming modelEndpoint.url — ${what}`,
      Boolean(r.error) && r.error.includes('modelEndpoint.url'),
      r.error ? `message was: ${r.error}` : 'the config loaded');
  }
  {
    const r = load(loadConfig, { model: 'fixture-local-model' });
    check('C4: refused, naming modelEndpoint.url — url missing',
      Boolean(r.error) && r.error.includes('modelEndpoint.url'),
      r.error ? `message was: ${r.error}` : 'the config loaded');
  }
  check('C4: no refusal or acceptance above asked a DNS resolver anything', dnsCalls === before && dnsCalls === 0,
    `${dnsCalls} resolver call(s)`);

  // ---- model ----
  for (const [what, me] of [
    ['model missing', { url: 'http://192.168.50.10:8080' }],
    ['model an empty string', { url: 'http://192.168.50.10:8080', model: '' }],
  ]) {
    const r = load(loadConfig, me);
    check(`C4: refused, naming modelEndpoint.model — ${what}`,
      Boolean(r.error) && r.error.includes('modelEndpoint.model'),
      r.error ? `message was: ${r.error}` : 'the config loaded');
  }

  // ---- timeouts: non-positive or fractional is refused, naming the field ----
  for (const field of ['streamIdleTimeoutMs', 'byteStreamIdleTimeoutMs']) {
    for (const bad of [0, -5, 1.5]) {
      const r = load(loadConfig, { url: 'http://192.168.50.10:8080', model: 'fixture-local-model', [field]: bad });
      check(`C4: refused, naming modelEndpoint.${field} — ${field} = ${bad}`,
        Boolean(r.error) && r.error.includes(`modelEndpoint.${field}`),
        r.error ? `message was: ${r.error}` : 'the config loaded');
    }
  }

  // ---- timeouts: omitted -> 1800000 each; given -> as given; url and model preserved ----
  {
    const r = load(loadConfig, { url: 'http://192.168.50.10:8080', model: 'fixture-local-model' });
    const me = (r.cfg && r.cfg.modelEndpoint) || {};
    check('C4: an omitted streamIdleTimeoutMs loads as exactly 1800000', me.streamIdleTimeoutMs === 1800000,
      r.error || `got ${show(me.streamIdleTimeoutMs)}`);
    check('C4: an omitted byteStreamIdleTimeoutMs loads as exactly 1800000', me.byteStreamIdleTimeoutMs === 1800000,
      r.error || `got ${show(me.byteStreamIdleTimeoutMs)}`);
  }
  {
    const r = load(loadConfig, {
      url: 'http://192.168.50.10:8080', model: 'fixture-local-model',
      streamIdleTimeoutMs: 600000, byteStreamIdleTimeoutMs: 700000,
    });
    const me = (r.cfg && r.cfg.modelEndpoint) || {};
    check('C4: given timeouts load as given (600000 and 700000), each under its own name',
      me.streamIdleTimeoutMs === 600000 && me.byteStreamIdleTimeoutMs === 700000, r.error || `got ${show(me)}`);
    check('C4: url and model are returned unchanged on cfg.modelEndpoint',
      me.url === 'http://192.168.50.10:8080' && me.model === 'fixture-local-model', r.error || `got ${show(me)}`);
    check('C4: the top-level model key is left as the config wrote it',
      Boolean(r.cfg) && r.cfg.model === 'fixture-top-level-model', r.error || `got ${show(r.cfg && r.cfg.model)}`);
  }
  {
    // One timeout given, the other omitted: the default fills only what is missing.
    const r = load(loadConfig, { url: 'https://models.example.test', model: 'fixture-local-model', byteStreamIdleTimeoutMs: 700000 });
    const me = (r.cfg && r.cfg.modelEndpoint) || {};
    check('C4: one timeout given and one omitted — the given one is kept and only the other defaults',
      me.streamIdleTimeoutMs === 1800000 && me.byteStreamIdleTimeoutMs === 700000, r.error || `got ${show(me)}`);
  }
}

try { main(); } catch (e) {
  check('C4: the config table ran to completion', false, e && e.message ? e.message : String(e));
}
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ }
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
