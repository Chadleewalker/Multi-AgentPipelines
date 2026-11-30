#!/usr/bin/env node
// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Frozen acceptance test — the network script refuses a partial endpoint (DESIGN.md 4.8,
// "Endpoint mode"; change-log row `model-endpoint`).
//
// Criterion served: C6. The endpoint reaches `scripts/pipeline-net.sh` as three variables:
// PIPELINE_ENDPOINT_SCHEME, PIPELINE_ENDPOINT_HOST and PIPELINE_ENDPOINT_PORT. All three
// present is endpoint mode; all three absent is default mode. One or two present is a
// defect upstream, and `up` must say so: it exits non-zero, names every missing variable,
// and issues no docker command at all. Starting the proxy on the default rules instead
// would let the run fail one step later with an error that points at the endpoint and not
// at the cause. A variable set to the empty string counts as missing.
//
// `down` is not part of the refusal: a failed start must always be removable, so `down`
// handed the same partial set still exits 0 and still issues its removal calls.
//
// HOW THE REAL SCRIPT IS DRIVEN WITH NO DOCKER. As in endpoint-mount.js: `scripts/` and
// `docker/` are copied whole into a throwaway root and the copy is what runs; a stand-in
// `docker` (an extensionless sh script that records its argv and exits 0) is first on the
// child's PATH; the script is run through bash the way the runner runs it.
//
// SAFETY. Before the script runs, `docker --version` is asked through the same bash and
// PATH and must be answered by the stand-in's marker. No interception, no run. The fixture
// uses throwaway names for the network, the proxy and the images.
//
// Plain Node, no framework. One line per check — `ok - <label>` / `FAIL - <label>` — and
// exit 1 if any check failed.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

for (const k of Object.keys(process.env)) {
  if (/^GIT_/i.test(k) || /^PIPELINE_/i.test(k) || /^BASE_IMG$/i.test(k)) delete process.env[k];
}

const ROOT = path.resolve(__dirname, '..', '..', '..');
const MARKER = 'b30-stand-in-docker';

let failed = 0;
function check(label, ok) {
  if (ok) console.log(`ok - ${label}`);
  else { failed = 1; console.log(`FAIL - ${label}`); }
}
const show = (v) => JSON.stringify(v);
const fwd = (p) => String(p).replace(/\\/g, '/');
const read = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } };

const NAMES = {
  PIPELINE_NET: 'b1net',
  PIPELINE_PROXY: 'b1proxy',
  PIPELINE_PROXY_PORT: '3128',
  PIPELINE_PROXY_IMAGE: 'b1img:test',
  BASE_IMG: 'b1base:test',
};
const ALL = {
  PIPELINE_ENDPOINT_SCHEME: 'http',
  PIPELINE_ENDPOINT_HOST: '192.168.50.10',
  PIPELINE_ENDPOINT_PORT: '8080',
};

// ---- the harness ----------------------------------------------------------------------
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'accept-b30-partial-')));
function cleanup() { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ } }
function finish() { cleanup(); process.exit(failed ? 1 : 0); }

function copyTree(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, entry.name);
    const b = path.join(to, entry.name);
    if (entry.isDirectory()) copyTree(a, b);
    else if (entry.isFile()) fs.copyFileSync(a, b);
  }
}
let rootSeq = 0;
function makeRoot() {
  const root = path.join(tmp, `root-${++rootSeq}`);
  copyTree(path.join(ROOT, 'scripts'), path.join(root, 'scripts'));
  copyTree(path.join(ROOT, 'docker'), path.join(root, 'docker'));
  return root;
}

const binDir = path.join(tmp, 'bin');
fs.mkdirSync(binDir, { recursive: true });
fs.writeFileSync(path.join(binDir, 'docker'), [
  '#!/bin/sh',
  `if [ "\${1:-}" = "--version" ]; then echo "${MARKER}"; exit 0; fi`,
  '{',
  '  echo CALL',
  '  for a in "$@"; do printf \'ARG %s\\n\' "$a"; done',
  '} >> "$B30_DOCKER_RECORD"',
  'exit 0',
  '',
].join('\n'), { mode: 0o755 });
try { fs.chmodSync(path.join(binDir, 'docker'), 0o755); } catch { /* Windows has no mode */ }

function childEnv(extra, record) {
  const env = {};
  let inheritedPath = '';
  for (const [k, v] of Object.entries(process.env)) {
    if (/^PIPELINE_/i.test(k) || /^GIT_/i.test(k) || /^BASE_IMG$/i.test(k)) continue;
    if (/^path$/i.test(k)) { inheritedPath = v || inheritedPath; continue; }
    env[k] = v;
  }
  env.PATH = binDir + path.delimiter + inheritedPath;
  env.B30_DOCKER_RECORD = fwd(record);
  return Object.assign(env, extra);
}

function readCalls(record) {
  const calls = [];
  for (const raw of read(record).split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (line === 'CALL') calls.push([]);
    else if (line.startsWith('ARG ') && calls.length) calls[calls.length - 1].push(line.slice(4));
  }
  return calls;
}

let hostShell = null;
try { hostShell = require(path.join(ROOT, 'runner', 'host-shell.js')); } catch { hostShell = null; }

function intercepted(env) {
  if (!hostShell) return false;
  let bash;
  try { bash = hostShell.bashExecutable(); } catch { return false; }
  const r = spawnSync(bash, ['-c', 'docker --version'], { encoding: 'utf8', env, timeout: 60000 });
  return r.status === 0 && String(r.stdout || '').trim() === MARKER;
}

// Run the COPIED script under the stand-in. Returns null when interception could not be
// proven — in which case the script was not run at all.
function runNet(verb, endpointEnv) {
  const root = makeRoot();
  const record = path.join(tmp, `record-${rootSeq}.txt`);
  const env = childEnv(Object.assign({}, NAMES, endpointEnv), record);
  if (!intercepted(env)) return null;
  const r = hostShell.runScript(path.join(root, 'scripts', 'pipeline-net.sh'), [verb],
    { env, cwd: root, timeout: 120000 });
  return { status: r.status, output: `${r.stdout || ''}${r.stderr || ''}`, calls: readCalls(record) };
}

function pick(keys, overrides) {
  const out = {};
  for (const k of keys) out[k] = ALL[k];
  return Object.assign(out, overrides || {});
}

// ---- C6: every partial set is refused, by name, before any docker command ---------------
const CASES = [
  { what: 'scheme only',
    env: pick(['PIPELINE_ENDPOINT_SCHEME']),
    missing: ['PIPELINE_ENDPOINT_HOST', 'PIPELINE_ENDPOINT_PORT'] },
  { what: 'host only',
    env: pick(['PIPELINE_ENDPOINT_HOST']),
    missing: ['PIPELINE_ENDPOINT_SCHEME', 'PIPELINE_ENDPOINT_PORT'] },
  { what: 'port only',
    env: pick(['PIPELINE_ENDPOINT_PORT']),
    missing: ['PIPELINE_ENDPOINT_SCHEME', 'PIPELINE_ENDPOINT_HOST'] },
  { what: 'scheme and host, no port',
    env: pick(['PIPELINE_ENDPOINT_SCHEME', 'PIPELINE_ENDPOINT_HOST']),
    missing: ['PIPELINE_ENDPOINT_PORT'] },
  { what: 'host and port, no scheme',
    env: pick(['PIPELINE_ENDPOINT_HOST', 'PIPELINE_ENDPOINT_PORT']),
    missing: ['PIPELINE_ENDPOINT_SCHEME'] },
  { what: 'scheme and port, no host',
    env: pick(['PIPELINE_ENDPOINT_SCHEME', 'PIPELINE_ENDPOINT_PORT']),
    missing: ['PIPELINE_ENDPOINT_HOST'] },
  { what: 'all three named, port set to the empty string',
    env: pick(Object.keys(ALL), { PIPELINE_ENDPOINT_PORT: '' }),
    missing: ['PIPELINE_ENDPOINT_PORT'] },
];

let first = true;
for (const c of CASES) {
  const run = runNet('up', c.env);
  if (run === null) {
    console.log('FAIL - harness: stand-in docker not intercepted');
    check('C6 harness: the stand-in docker answers before the network script is run', false);
    finish();
  }
  if (first) {
    check('C6 harness: the stand-in docker answers before the network script is run', true);
    first = false;
  }
  check(`C6: \`up\` handed ${c.what} exits non-zero (exit ${run.status})`,
    typeof run.status === 'number' && run.status !== 0);
  for (const name of c.missing) {
    check(`C6: \`up\` handed ${c.what} names the missing ${name} in its output`
      + `${run.output.indexOf(name) !== -1 ? '' : ` — output ${show(run.output.trim().slice(-300))}`}`,
      run.output.indexOf(name) !== -1);
  }
  check(`C6: \`up\` handed ${c.what} issues no docker command (saw ${run.calls.length})`
    + `${run.calls.length === 0 ? '' : ` — first ${show(run.calls[0])}`}`,
    run.calls.length === 0);
}

// ---- `down` is not part of the refusal --------------------------------------------------
const down = runNet('down', pick(['PIPELINE_ENDPOINT_SCHEME']));
if (down === null) {
  console.log('FAIL - harness: stand-in docker not intercepted');
  check('C6 harness: the stand-in docker answers before `down` is run', false);
  finish();
}
check(`C6: \`down\` handed a partial set still exits 0 (exit ${down.status})`, down.status === 0);
check(`C6: \`down\` handed a partial set still removes the proxy it was handed — ${show(down.calls)}`,
  down.calls.some((call) => call[0] === 'rm' && call.indexOf('b1proxy') !== -1));
check('C6: `down` handed a partial set still removes the network it was handed',
  down.calls.some((call) => call[0] === 'network' && call[1] === 'rm' && call.indexOf('b1net') !== -1));

finish();
