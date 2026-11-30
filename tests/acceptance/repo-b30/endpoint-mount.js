#!/usr/bin/env node
// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Frozen acceptance test — the network script mounts generated rules in endpoint mode
// (DESIGN.md 4.8, "Endpoint mode"; change-log row `model-endpoint`).
//
// Criterion served: C3. Handed PIPELINE_ENDPOINT_SCHEME, PIPELINE_ENDPOINT_HOST and
// PIPELINE_ENDPOINT_PORT, `scripts/pipeline-net.sh up` starts the proxy with a bind mount
// of a generated rules file at /etc/squid/squid.conf, and that file lives under the
// repository's git-ignored runs/.
//
// HOW THE REAL SCRIPT IS DRIVEN WITH NO DOCKER. The script computes its root from its own
// location, so `scripts/` and `docker/` are COPIED WHOLE into a throwaway root and the
// copy is what runs: whatever it generates lands in that root's runs/, never in this
// repository's. A stand-in `docker` — an extensionless sh script that records its argv and
// exits 0 — is put first on the child's PATH, and the script is run through bash the way
// the runner runs it (runner/host-shell.js). The stand-in records in pure sh: sending argv
// through a native program on Windows would let MSYS rewrite the container-side path this
// test exists to read.
//
// SAFETY. Before the script runs, `docker --version` is asked through the same bash and
// PATH and must be answered by the stand-in's marker. No interception, no run: the check
// fails and the file exits 1. The fixture also uses throwaway names for the network, the
// proxy and the images, and only ever calls `up`, never `down`.
//
// What this file cannot see: that the docker call carries MSYS_NO_PATHCONV=1 on the
// Windows host, and that a real proxy enforces the mounted text. Both belong to the live
// trial.
//
// Plain Node, no framework. One line per check — `ok - <label>` / `FAIL - <label>` — and
// exit 1 if any check failed.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

// An inherited PIPELINE_* would rename the plumbing or switch the mode under the fixture;
// an inherited GIT_* would point git at whatever outer task is running this test.
for (const k of Object.keys(process.env)) {
  if (/^GIT_/i.test(k) || /^PIPELINE_/i.test(k) || /^BASE_IMG$/i.test(k)) delete process.env[k];
}

const ROOT = path.resolve(__dirname, '..', '..', '..');
const WIN = process.platform === 'win32';
const MARKER = 'b30-stand-in-docker';
const MOUNT_TARGET = ':/etc/squid/squid.conf';

let failed = 0;
function check(label, ok) {
  if (ok) console.log(`ok - ${label}`);
  else { failed = 1; console.log(`FAIL - ${label}`); }
}
const show = (v) => JSON.stringify(v);
const fwd = (p) => String(p).replace(/\\/g, '/');
const read = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } };
function effectiveLines(text) {
  return String(text).split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
}

// ---- the literal expectations ---------------------------------------------------------
const HTTP_EXPECTED = [
  'http_port 3128',
  'visible_hostname pipeline-proxy',
  'acl endpoint_host dst 192.168.50.10',
  'acl endpoint_port port 8080',
  'acl CONNECT method CONNECT',
  'http_access allow !CONNECT endpoint_host endpoint_port',
  'http_access deny all',
  'cache deny all',
  'read_timeout 60 minutes',
  'access_log stdio:/var/log/squid/access.log',
];
const HTTPS_EXPECTED = [
  'http_port 3128',
  'visible_hostname pipeline-proxy',
  'acl endpoint_host dstdomain models.example.test',
  'acl endpoint_port port 8443',
  'acl CONNECT method CONNECT',
  'http_access allow CONNECT endpoint_host endpoint_port',
  'http_access deny all',
  'cache deny all',
  'read_timeout 60 minutes',
  'access_log stdio:/var/log/squid/access.log',
];
const NAMES = {
  PIPELINE_NET: 'b1net',
  PIPELINE_PROXY: 'b1proxy',
  PIPELINE_PROXY_PORT: '3128',
  PIPELINE_PROXY_IMAGE: 'b1img:test',
  BASE_IMG: 'b1base:test',
};

// ---- the harness ----------------------------------------------------------------------
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'accept-b30-mount-')));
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

// The stand-in: answers `--version` with a marker, records everything else, always exits 0
// (so `network inspect` finds the network and the first readiness probe succeeds).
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

// Run the COPIED script's `up` under the stand-in. Returns null when interception could
// not be proven — in which case the script was not run at all.
function runUp(endpointEnv) {
  const root = makeRoot();
  const record = path.join(tmp, `record-${rootSeq}.txt`);
  const env = childEnv(Object.assign({}, NAMES, endpointEnv), record);
  if (!intercepted(env)) return null;
  const r = hostShell.runScript(path.join(root, 'scripts', 'pipeline-net.sh'), ['up'],
    { env, cwd: root, timeout: 120000 });
  return { root, status: r.status, output: `${r.stdout || ''}${r.stderr || ''}`, calls: readCalls(record) };
}

// The proxy's start call: `docker run -d ...`. The readiness probe is `run --rm`, not this.
const proxyStarts = (calls) => calls.filter((c) => c[0] === 'run' && c.indexOf('-d') !== -1);

// Every volume specification on a call that targets the squid configuration path.
function confMounts(call) {
  const specs = [];
  for (let i = 0; i < call.length; i += 1) {
    if ((call[i] === '-v' || call[i] === '--volume') && i + 1 < call.length) specs.push(call[i + 1]);
    else if (call[i].startsWith('--volume=')) specs.push(call[i].slice('--volume='.length));
  }
  return specs.filter((s) => s.indexOf(MOUNT_TARGET) !== -1).map((spec) => {
    const at = spec.lastIndexOf(MOUNT_TARGET);
    return { spec, src: spec.slice(0, at), suffix: spec.slice(at + MOUNT_TARGET.length) };
  });
}

// A mount source as node can open it. Git Bash may hand over /c/... where docker and node
// want C:/...; either spelling names the same file.
function nativePath(src) {
  if (WIN && /^\/[a-zA-Z]\//.test(src)) return `${src[1].toUpperCase()}:${src.slice(2)}`;
  return src;
}
function realOrEmpty(p) { try { return fs.realpathSync(p); } catch { return ''; } }
const norm = (p) => (WIN ? fwd(p).toLowerCase() : fwd(p));

// ---- C3: http endpoint ----------------------------------------------------------------
const ENDPOINT_HTTP = {
  PIPELINE_ENDPOINT_SCHEME: 'http',
  PIPELINE_ENDPOINT_HOST: '192.168.50.10',
  PIPELINE_ENDPOINT_PORT: '8080',
};
const run1 = runUp(ENDPOINT_HTTP);
if (run1 === null) {
  console.log('FAIL - harness: stand-in docker not intercepted');
  check('C3 harness: the stand-in docker answers before the network script is run', false);
  finish();
}
check('C3 harness: the stand-in docker answers before the network script is run', true);
check(`C3 harness: the stand-in recorded docker calls (${run1.calls.length})`, run1.calls.length > 0);
check(`C3: \`up\` with an endpoint exits 0${run1.status === 0 ? '' : ` — exit ${run1.status}: ${run1.output.trim().split('\n').slice(-3).join(' | ')}`}`,
  run1.status === 0);

const starts = proxyStarts(run1.calls);
check(`C3: exactly one \`docker run -d\` call starts the proxy (saw ${starts.length})`, starts.length === 1);
const start = starts[0] || [];
const nameAt = start.indexOf('--name');
check(`C3: that call names the proxy it was handed (--name b1proxy) — ${show(start)}`,
  nameAt !== -1 && start[nameAt + 1] === 'b1proxy');
check('C3: that call runs the image it was handed (b1img:test, as its last argument)',
  start.length > 0 && start[start.length - 1] === 'b1img:test');

const mounts = confMounts(start);
check(`C3: that call carries exactly one bind mount at /etc/squid/squid.conf (saw ${show(mounts.map((m) => m.spec))})`,
  mounts.length === 1);
const mount = mounts[0] || { src: '', suffix: '' };
check(`C3: the mount is \`-v <source>:/etc/squid/squid.conf\`, optionally read-only (suffix ${show(mount.suffix)})`,
  mounts.length === 1 && mount.src !== '' && (mount.suffix === '' || mount.suffix === ':ro'));

const srcReal = mounts.length === 1 ? realOrEmpty(nativePath(mount.src)) : '';
let srcIsFile = false;
try { srcIsFile = srcReal !== '' && fs.statSync(srcReal).isFile(); } catch { srcIsFile = false; }
check(`C3: the mount source is an existing file (${show(mount.src)})`, srcIsFile);
const runsReal = realOrEmpty(path.join(run1.root, 'runs'));
check('C3: the generated file lies under the repository root\'s git-ignored runs/ folder',
  srcIsFile && runsReal !== '' && norm(srcReal).startsWith(`${norm(runsReal)}/`));

const text1 = srcIsFile ? read(srcReal) : '';
const got1 = effectiveLines(text1);
const same1 = srcIsFile && show(got1) === show(HTTP_EXPECTED);
check('C3: the mounted file\'s directives equal the literal http rule list, in order'
  + `${same1 ? '' : `\n       expected ${show(HTTP_EXPECTED)}\n       got      ${show(got1)}`}`, same1);
check('C3: the mounted file names no Anthropic address, comments included',
  srcIsFile && text1.length > 0 && !/anthropic/i.test(text1));
check('C3: the mounted file has LF line endings (no carriage return)',
  srcIsFile && text1.length > 0 && text1.indexOf('\r') === -1);

// ---- C3: https endpoint — the script passes on what it was handed, not one fixed answer -
const run2 = runUp({
  PIPELINE_ENDPOINT_SCHEME: 'https',
  PIPELINE_ENDPOINT_HOST: 'models.example.test',
  PIPELINE_ENDPOINT_PORT: '8443',
});
if (run2 === null) {
  console.log('FAIL - harness: stand-in docker not intercepted');
  check('C3 harness: the stand-in docker answers before the second run', false);
  finish();
}
const starts2 = proxyStarts(run2.calls);
const mounts2 = starts2.length === 1 ? confMounts(starts2[0]) : [];
const src2 = mounts2.length === 1 ? realOrEmpty(nativePath(mounts2[0].src)) : '';
const runs2 = realOrEmpty(path.join(run2.root, 'runs'));
const text2 = src2 ? read(src2) : '';
const got2 = effectiveLines(text2);
check('C3: handed the https endpoint, the mounted file lies under runs/ and its directives equal the literal https rule list'
  + `${show(got2) === show(HTTPS_EXPECTED) ? '' : `\n       expected ${show(HTTPS_EXPECTED)}\n       got      ${show(got2)}`}`,
  run2.status === 0 && src2 !== '' && runs2 !== '' && norm(src2).startsWith(`${norm(runs2)}/`)
    && show(got2) === show(HTTPS_EXPECTED) && !/anthropic/i.test(text2) && text2.indexOf('\r') === -1);

finish();
