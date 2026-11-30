#!/usr/bin/env node
// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Frozen acceptance test — default mode is untouched by endpoint mode (DESIGN.md 4.8,
// "Endpoint mode"; change-log row `model-endpoint`).
//
// Criteria served: C4 [guard] and C5 [guard]. Both are GREEN at the fork point by design:
// they assert that existing behaviour still holds once the task is done.
//
//   C4  With PIPELINE_ENDPOINT_SCHEME, PIPELINE_ENDPOINT_HOST and PIPELINE_ENDPOINT_PORT
//       absent, `scripts/pipeline-net.sh up` issues exactly the docker commands it issued
//       before this task — compared against a LITERAL list written out below — and
//       generates nothing.
//   C5  The baked-in default rules keep their three Anthropic names and their three access
//       lines, in order.
//
// The "before" list is a literal, never computed by running anything: a guard that derives
// its expectation from the code it guards compares that code to itself.
//
// HOW THE REAL SCRIPT IS DRIVEN WITH NO DOCKER. `scripts/` and `docker/` are copied whole
// into a throwaway root (the script computes its root from its own location), a stand-in
// `docker` that records its argv in pure sh and exits 0 is put first on the child's PATH,
// and the copy is run through bash the way the runner runs it (runner/host-shell.js).
// Because the stand-in always succeeds, `network inspect` finds the network (so no
// `network create` is expected) and the first readiness probe ends the wait.
//
// SAFETY. Before the script runs, `docker --version` is asked through the same bash and
// PATH and must be answered by the stand-in's marker; otherwise the script is not run and
// this file exits 1. Throwaway names throughout, and only ever `up`, never `down`.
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
// Trimming each line is the line-ending guard: the host checkout may be CRLF.
function effectiveLines(text) {
  return String(text).split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
}

// ---- C5: the baked-in default rules ---------------------------------------------------
const ALLOWLIST_EXPECTED = ['api.anthropic.com', 'console.anthropic.com', 'statsig.anthropic.com'];
const ACCESS_EXPECTED = [
  'http_access deny CONNECT !SSL_ports',
  'http_access allow CONNECT allowed',
  'http_access deny all',
];
const allowlist = effectiveLines(read(path.join(ROOT, 'docker', 'proxy', 'allowlist.txt')));
check(`C5: docker/proxy/allowlist.txt still lists exactly the three Anthropic names, in order — ${show(allowlist)}`,
  show(allowlist) === show(ALLOWLIST_EXPECTED));
const access = effectiveLines(read(path.join(ROOT, 'docker', 'proxy', 'squid.conf')))
  .filter((l) => /^http_access\s/.test(l));
check(`C5: docker/proxy/squid.conf still carries exactly its three access lines, in order — ${show(access)}`,
  show(access) === show(ACCESS_EXPECTED));

// ---- C4: the harness ------------------------------------------------------------------
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'accept-b30-guard-')));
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
const root = path.join(tmp, 'root');
copyTree(path.join(ROOT, 'scripts'), path.join(root, 'scripts'));
copyTree(path.join(ROOT, 'docker'), path.join(root, 'docker'));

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

const record = path.join(tmp, 'record.txt');
const env = {};
let inheritedPath = '';
for (const [k, v] of Object.entries(process.env)) {
  // The three endpoint variables are PIPELINE_* too, so this is what makes them ABSENT.
  if (/^PIPELINE_/i.test(k) || /^GIT_/i.test(k) || /^BASE_IMG$/i.test(k)) continue;
  if (/^path$/i.test(k)) { inheritedPath = v || inheritedPath; continue; }
  env[k] = v;
}
env.PATH = binDir + path.delimiter + inheritedPath;
env.B30_DOCKER_RECORD = fwd(record);
env.PIPELINE_NET = 'b1net';
env.PIPELINE_PROXY = 'b1proxy';
env.PIPELINE_PROXY_PORT = '3128';
env.PIPELINE_PROXY_IMAGE = 'b1img:test';
env.BASE_IMG = 'b1base:test';

let hostShell = null;
try { hostShell = require(path.join(ROOT, 'runner', 'host-shell.js')); } catch { hostShell = null; }
let interceptedOk = false;
if (hostShell) {
  try {
    const r = spawnSync(hostShell.bashExecutable(), ['-c', 'docker --version'],
      { encoding: 'utf8', env, timeout: 60000 });
    interceptedOk = r.status === 0 && String(r.stdout || '').trim() === MARKER;
  } catch { interceptedOk = false; }
}
if (!interceptedOk) {
  console.log('FAIL - harness: stand-in docker not intercepted');
  check('C4 harness: the stand-in docker answers before the network script is run', false);
  finish();
}
check('C4 harness: the stand-in docker answers before the network script is run', true);

const run = hostShell.runScript(path.join(root, 'scripts', 'pipeline-net.sh'), ['up'],
  { env, cwd: root, timeout: 120000 });
const calls = [];
for (const raw of read(record).split('\n')) {
  const line = raw.replace(/\r$/, '');
  if (line === 'CALL') calls.push([]);
  else if (line.startsWith('ARG ') && calls.length) calls[calls.length - 1].push(line.slice(4));
}

// ---- C4: the literal list — the docker commands `up` issued before this task -----------
const BUILD_CONTEXT = '<ROOT>/docker/proxy';
const CALLS_EXPECTED = [
  ['build', '-q', '-t', 'b1img:test', BUILD_CONTEXT],
  ['network', 'inspect', 'b1net'],
  ['rm', '-f', 'b1proxy'],
  ['run', '-d', '--name', 'b1proxy', 'b1img:test'],
  ['network', 'connect', 'b1net', 'b1proxy'],
  ['run', '--rm', '--network', 'b1net', 'b1base:test', 'sh', '-c',
    'curl -s -m 2 -o /dev/null http://b1proxy:3128'],
];
// The build context is the one argument that names a location on this machine; it is
// compared only as "ends with /docker/proxy".
const comparable = calls.map((c) => c.map((a, i) => (
  c[0] === 'build' && i === c.length - 1 && fwd(a).endsWith('/docker/proxy') ? BUILD_CONTEXT : a)));

check(`C4: \`up\` with no endpoint variables exits 0${run.status === 0 ? '' : ` — exit ${run.status}: ${`${run.stdout || ''}${run.stderr || ''}`.trim().split('\n').slice(-3).join(' | ')}`}`,
  run.status === 0);
check(`C4 harness: the stand-in recorded docker calls (${calls.length})`, calls.length > 0);
const sameCalls = show(comparable) === show(CALLS_EXPECTED);
check('C4: with the three endpoint variables absent, the docker commands equal the literal list, in order'
  + `${sameCalls ? '' : `\n       expected ${show(CALLS_EXPECTED)}\n       got      ${show(comparable)}`}`, sameCalls);
check('C4: no call in default mode mentions /etc/squid/squid.conf — nothing is mounted',
  calls.length > 0 && !calls.some((c) => c.some((a) => a.indexOf('/etc/squid/squid.conf') !== -1)));

// Nothing is generated in default mode: the throwaway root gains no file under runs/.
function filesUnder(dir) {
  let n = 0;
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return 0; }
  for (const e of entries) n += e.isDirectory() ? filesUnder(path.join(dir, e.name)) : 1;
  return n;
}
const generated = filesUnder(path.join(root, 'runs'));
check(`C4: default mode generates nothing — no file appears under runs/ (found ${generated})`,
  calls.length > 0 && generated === 0);

finish();
