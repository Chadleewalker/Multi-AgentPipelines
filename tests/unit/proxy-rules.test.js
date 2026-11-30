// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Unit suite for endpoint mode's proxy rules — DESIGN.md 4.8, "Endpoint mode" (change-log
// row `model-endpoint`). Re-runnable: the sweep picks it up through
// scripts/test-proxy-rules.sh.
//
// Its coverage is the half of tests/acceptance/repo-b30/ that has to outlive that task. A
// frozen acceptance directory is an artifact of a finished run and is never executed
// again, and what it gated here is a SECURITY boundary: the generated text is the only
// thing standing between a run's endpoint credential and every other destination on the
// network. A regression in it is silent — the proxy starts, the run works, and the route
// out is wider than the design says. So the contract is re-asserted here: the exact
// directives for both schemes, which matcher a host gets, and that the network script
// mounts in endpoint mode, mounts nothing in default mode, and refuses a partial set
// before it issues any docker command.
//
// Plain Node, no test framework, no Docker, no network, no real docker binary: run it as
// `node tests/unit/proxy-rules.test.js` from the repo root. One line per check —
// `ok - <label>` / `FAIL - <label>` — and a non-zero exit if any check failed, matching
// tests/acceptance/README.md.
//
// The expected rule lists below are LITERALS and are never computed by calling the
// generator: an expectation derived from the code under test compares that code to itself.
// They are deliberately a different pair of fixture endpoints from the frozen suite's, so
// the two files cannot be satisfied by one hard-coded answer.
//
// HOW THE REAL SCRIPT IS DRIVEN WITH NO DOCKER. `scripts/` and `docker/` are copied whole
// into a throwaway root (the script computes its root from its own location, so whatever
// it generates lands there and never in this repository's runs/). A stand-in `docker` — an
// extensionless sh script that records its argv and exits 0 — goes first on the child's
// PATH, and the copy is run through bash the way the runner runs it
// (runner/host-shell.js), so no extensionless stub is ever handed to spawnSync directly
// (the EFTYPE trap tests/unit/memory.test.js documents). Before anything runs,
// `docker --version` is asked through the same bash and PATH and must answer with the
// stand-in's marker: no interception, no run, and the check fails rather than reaching a
// live daemon.
//
// WHAT IT DELIBERATELY DOES NOT COVER. That a real squid enforces the generated text, and
// that the docker call carries MSYS_NO_PATHCONV=1 correctly on the Windows host. Neither
// is observable from here; both belong to the live trial. The MSYS half is pinned
// structurally instead — see section D.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const GENERATOR = path.join(ROOT, 'scripts', 'proxy-rules.js');
const NET_SCRIPT = path.join(ROOT, 'scripts', 'pipeline-net.sh');
const MARKER = 'unit-b30-stand-in-docker';
const MOUNT_TARGET = ':/etc/squid/squid.conf';

// An inherited PIPELINE_* would rename the plumbing or switch the mode under the fixture.
for (const k of Object.keys(process.env)) {
  if (/^GIT_/i.test(k) || /^PIPELINE_/i.test(k) || /^BASE_IMG$/i.test(k)) delete process.env[k];
}

let failed = 0;
function check(name, cond) {
  console.log(`${cond ? 'ok' : 'FAIL'} - ${name}`);
  if (!cond) failed = 1;
}
const show = (v) => JSON.stringify(v);
const fwd = (p) => String(p).replace(/\\/g, '/');
const read = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } };

// Every directive: each line trimmed, blank lines and `#` comment lines dropped. Trimming
// is also the line-ending guard (CLAUDE.md, "Guard line endings at the point of parsing");
// the absence of a carriage return is asserted separately, on the raw text.
function effectiveLines(text) {
  return String(text).split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
}
// Source lines with comments and blanks removed — for the structural pins in section D.
function codeLines(text) {
  return String(text).split('\n').map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#') && !l.startsWith('//'));
}

const { proxyRules } = require(GENERATOR);

// ---- A: the rule text, both schemes ---------------------------------------------------
// Fixture addresses only: a documentation-range literal and a reserved example name.
const HTTP_EXPECTED = [
  'http_port 3128',
  'visible_hostname pipeline-proxy',
  'acl endpoint_host dst 10.4.19.7',
  'acl endpoint_port port 11434',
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
  'acl endpoint_host dstdomain gateway.models.example.test',
  'acl endpoint_port port 443',
  'acl CONNECT method CONNECT',
  'http_access allow CONNECT endpoint_host endpoint_port',
  'http_access deny all',
  'cache deny all',
  'read_timeout 60 minutes',
  'access_log stdio:/var/log/squid/access.log',
];

function judgeText(label, endpoint, expected) {
  let text = null;
  let err = '';
  try { text = proxyRules(endpoint); } catch (e) { err = String((e && e.message) || e); }
  check(`A ${label}: the generator returns a string${err ? ` — ${err}` : ''}`, typeof text === 'string');
  const body = typeof text === 'string' ? text : '';
  const got = effectiveLines(body);
  check(`A ${label}: the directives equal the literal list, line for line, in order`
    + `${show(got) === show(expected) ? '' : `\n       expected ${show(expected)}\n       got      ${show(got)}`}`,
    show(got) === show(expected));
  // The generated text replaces the baked-in route rather than joining it, so naming one
  // of the default destinations here would mean a container with two routes out.
  check(`A ${label}: no Anthropic name anywhere in the text, comments included`,
    body.length > 0 && !/anthropic/i.test(body));
  check(`A ${label}: LF line endings only`, body.length > 0 && body.indexOf('\r') === -1);
  // `http_port` stays the port the baked-in configuration uses, so the proxy name and port
  // every task container is handed keep meaning the same thing in both modes.
  check(`A ${label}: http_port is still 3128`, got[0] === 'http_port 3128');
}

judgeText('http to a numeric private address', { scheme: 'http', host: '10.4.19.7', port: 11434 }, HTTP_EXPECTED);
judgeText('http, port handed over as a string', { scheme: 'http', host: '10.4.19.7', port: '11434' }, HTTP_EXPECTED);
judgeText('https to a name on the ordinary TLS port',
  { scheme: 'https', host: 'gateway.models.example.test', port: 443 }, HTTPS_EXPECTED);
judgeText('https, port handed over as a string',
  { scheme: 'https', host: 'gateway.models.example.test', port: '443' }, HTTPS_EXPECTED);

// ---- B: which matcher a host gets -----------------------------------------------------
// `dst` compares a numeric address and `dstdomain` a name, and squid would treat the wrong
// one as an unresolvable name — which fails closed, so the wrong choice reads as "the
// endpoint is down" rather than as a rule defect. The near-misses are the point: a host
// that merely LOOKS numeric (too few octets, an octet out of range, a trailing dot) is a
// name, so a matcher chosen by `/^[0-9.]+$/` is wrong and only these fixtures say so.
function matcherFor(host) {
  const line = effectiveLines(proxyRules({ scheme: 'https', host, port: 8443 }))
    .find((l) => l.startsWith('acl endpoint_host '));
  return String(line || '').split(/\s+/)[2] || '';
}
for (const host of ['10.4.19.7', '172.16.0.1', '192.168.1.1', '0.0.0.0', '255.255.255.255']) {
  check(`B ${host} is a numeric address — matched with dst`, matcherFor(host) === 'dst');
}
for (const host of ['gateway.models.example.test', 'models', '10.4.19', '10.4.19.7.8',
  '10.4.19.256', '10.4.19.7.', 'v1.2.3.4']) {
  check(`B ${host} is not a numeric address — matched with dstdomain`, matcherFor(host) === 'dstdomain');
}

// ---- C: a defect upstream is named, never emitted as a configuration -------------------
// Emitting rules for junk would hand squid a file it rejects for reasons of its own, and
// the run would then fail with an error pointing at the proxy instead of at the config.
function refuses(label, endpoint) {
  let threw = false;
  let out = '';
  try { out = proxyRules(endpoint); } catch { threw = true; }
  check(`C ${label} is refused, not emitted${threw ? '' : ` — got ${show(String(out).slice(0, 60))}`}`, threw);
}
refuses('an unknown scheme', { scheme: 'ftp', host: '10.4.19.7', port: 8080 });
refuses('a missing scheme', { host: '10.4.19.7', port: 8080 });
refuses('an empty host', { scheme: 'https', host: '', port: 8443 });
refuses('a host carrying whitespace', { scheme: 'https', host: 'a b', port: 8443 });
refuses('a missing port', { scheme: 'https', host: 'gateway.models.example.test' });
refuses('a non-numeric port', { scheme: 'https', host: 'gateway.models.example.test', port: '84a3' });
refuses('port 0', { scheme: 'https', host: 'gateway.models.example.test', port: 0 });
refuses('a port above 65535', { scheme: 'https', host: 'gateway.models.example.test', port: 65536 });
refuses('nothing at all', undefined);

// ---- D: structural pins nothing behavioural can reach ----------------------------------
// The generator is reached from `scripts/` alone and must stay that way: the network script
// copies no repo module along with it, so a require() of anything outside node's built-ins
// would break a plain checkout and no behavioural test run from this tree could see it.
// Comment lines are dropped first: the file's own usage example quotes a relative
// require(), and a scan of the raw text would read that prose as a dependency.
const genSource = read(GENERATOR);
const requires = [...codeLines(genSource).join('\n').matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)]
  .map((m) => m[1]);
check(`D the generator requires nothing outside node's built-ins — ${show(requires)}`,
  requires.every((spec) => !spec.startsWith('.') && !spec.startsWith('/')));

const netSource = read(NET_SCRIPT);
const netCode = codeLines(netSource);
// MSYS_NO_PATHCONV belongs on the docker call and nowhere else. Script-wide, it would
// reach the `node` call too, and on the Windows host node cannot open the Git Bash path
// this script computes for itself — the generator would fail for a reason that looks
// nothing like the edit (CLAUDE.md, "MSYS path conversion will bite you").
const msysLines = netCode.filter((l) => l.includes('MSYS_NO_PATHCONV'));
check(`D MSYS_NO_PATHCONV is set on at least one line — ${show(msysLines)}`, msysLines.length > 0);
check('D every MSYS_NO_PATHCONV line prefixes a docker call, so none of it is script-wide',
  msysLines.length > 0 && msysLines.every((l) => /^MSYS_NO_PATHCONV=1\s+docker\b/.test(l)));
check('D no line exports MSYS_NO_PATHCONV for the whole script',
  !netCode.some((l) => /^(export\s+)?MSYS_NO_PATHCONV=/.test(l) && !/\bdocker\b/.test(l)));
// The mount source is a host path; Git Bash spells it /c/... where docker wants C:/...
check('D the mount source goes through cygpath -m on the host that needs it',
  /cygpath\s+-m/.test(netSource));
check('D the node call that generates the rules is not prefixed with MSYS_NO_PATHCONV',
  !netCode.some((l) => /MSYS_NO_PATHCONV/.test(l) && /\bnode\b/.test(l)));
// A fresh clone has no runs/, and the generated file must land there and not in the tree.
check('D the script creates its folder under runs/ itself',
  /mkdir\s+-p\s+"\$ROOT\/runs\//.test(netSource));

// ---- E: the network script, driven for real under a stand-in docker --------------------
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'unit-b30-')));
function finish() {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ }
  process.exit(failed ? 1 : 0);
}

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

// Records in pure sh: sending argv through a native program on Windows would let MSYS
// rewrite the container-side path these checks exist to read. Always exits 0, so
// `network inspect` finds the network and the first readiness probe ends the wait.
const binDir = path.join(tmp, 'bin');
fs.mkdirSync(binDir, { recursive: true });
fs.writeFileSync(path.join(binDir, 'docker'), [
  '#!/bin/sh',
  `if [ "\${1:-}" = "--version" ]; then echo "${MARKER}"; exit 0; fi`,
  '{',
  '  echo CALL',
  '  for a in "$@"; do printf \'ARG %s\\n\' "$a"; done',
  '} >> "$B30U_RECORD"',
  'exit 0',
  '',
].join('\n'), { mode: 0o755 });
try { fs.chmodSync(path.join(binDir, 'docker'), 0o755); } catch { /* Windows has no mode */ }

const NAMES = {
  PIPELINE_NET: 'u30net',
  PIPELINE_PROXY: 'u30proxy',
  PIPELINE_PROXY_PORT: '3128',
  PIPELINE_PROXY_IMAGE: 'u30img:test',
  BASE_IMG: 'u30base:test',
};

function childEnv(extra, record) {
  const env = {};
  let inheritedPath = '';
  for (const [k, v] of Object.entries(process.env)) {
    if (/^PIPELINE_/i.test(k) || /^GIT_/i.test(k) || /^BASE_IMG$/i.test(k)) continue;
    if (/^path$/i.test(k)) { inheritedPath = v || inheritedPath; continue; }
    env[k] = v;
  }
  env.PATH = binDir + path.delimiter + inheritedPath;
  env.B30U_RECORD = fwd(record);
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

const hostShell = require(path.join(ROOT, 'runner', 'host-shell.js'));
function intercepted(env) {
  let bash;
  try { bash = hostShell.bashExecutable(); } catch { return false; }
  const r = spawnSync(bash, ['-c', 'docker --version'], { encoding: 'utf8', env, timeout: 60000 });
  return r.status === 0 && String(r.stdout || '').trim() === MARKER;
}

// Returns null when interception could not be proven — in which case the script was not
// run at all, rather than being allowed to reach a live daemon.
function runNet(verb, endpointEnv) {
  const root = makeRoot();
  const record = path.join(tmp, `record-${rootSeq}.txt`);
  const env = childEnv(Object.assign({}, NAMES, endpointEnv), record);
  if (!intercepted(env)) return null;
  const r = hostShell.runScript(path.join(root, 'scripts', 'pipeline-net.sh'), [verb],
    { env, cwd: root, timeout: 120000 });
  return { root, status: r.status, output: `${r.stdout || ''}${r.stderr || ''}`, calls: readCalls(record) };
}

// The proxy's start call. The readiness probe is `run --rm`, not this one.
const proxyStarts = (calls) => calls.filter((c) => c[0] === 'run' && c.indexOf('-d') !== -1);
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
// Git Bash may hand over /c/...; node and docker want C:/.... Same file either way.
function nativePath(src) {
  if (process.platform === 'win32' && /^\/[a-zA-Z]\//.test(src)) {
    return `${src[1].toUpperCase()}:${src.slice(2)}`;
  }
  return src;
}
function realOrEmpty(p) { try { return fs.realpathSync(p); } catch { return ''; } }
const norm = (p) => (process.platform === 'win32' ? fwd(p).toLowerCase() : fwd(p));
function filesUnder(dir) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return 0; }
  let n = 0;
  for (const e of entries) n += e.isDirectory() ? filesUnder(path.join(dir, e.name)) : 1;
  return n;
}

// E1: default mode — nothing generated, nothing mounted, same commands as always.
const plain = runNet('up', {});
if (plain === null) {
  check('E harness: the stand-in docker answers before the network script is run', false);
  finish();
}
check('E harness: the stand-in docker answers before the network script is run', true);
check(`E1 default mode: \`up\` exits 0 (exit ${plain.status})`, plain.status === 0);
check(`E1 default mode: the docker commands are the historical list, in order — ${show(plain.calls.map((c) => c[0]))}`,
  show(plain.calls.map((c) => c.slice(0, 2).join(' ')))
    === show(['build -q', 'network inspect', 'rm -f', 'run -d', 'network connect', 'run --rm']));
check('E1 default mode: the proxy starts on the image alone, with the image last',
  show(proxyStarts(plain.calls)) === show([['run', '-d', '--name', 'u30proxy', 'u30img:test']]));
check('E1 default mode: no call mentions /etc/squid/squid.conf — nothing is mounted',
  plain.calls.length > 0 && !plain.calls.some((c) => c.some((a) => a.includes('/etc/squid/squid.conf'))));
check(`E1 default mode: nothing is generated — no file under runs/ (found ${filesUnder(path.join(plain.root, 'runs'))})`,
  plain.calls.length > 0 && filesUnder(path.join(plain.root, 'runs')) === 0);

// E2/E3: endpoint mode — the rules the script was handed are what get mounted. Two
// different endpoints, because one hard-coded answer would satisfy a single fixture.
function judgeMount(label, endpointEnv, expected) {
  const run = runNet('up', endpointEnv);
  if (run === null) {
    check(`${label} harness: the stand-in docker answers before the network script is run`, false);
    finish();
  }
  check(`${label}: \`up\` exits 0 (exit ${run.status})`, run.status === 0);
  const starts = proxyStarts(run.calls);
  check(`${label}: exactly one \`docker run -d\` starts the proxy (saw ${starts.length})`, starts.length === 1);
  const start = starts[0] || [];
  const mounts = confMounts(start);
  check(`${label}: exactly one bind mount at /etc/squid/squid.conf (saw ${show(mounts.map((m) => m.spec))})`,
    mounts.length === 1);
  check(`${label}: the image is still the last argument of that call — ${show(start)}`,
    start.length > 0 && start[start.length - 1] === 'u30img:test');
  const mount = mounts[0] || { src: '', suffix: '' };
  check(`${label}: the mount is \`-v <source>:/etc/squid/squid.conf\`, optionally read-only (suffix ${show(mount.suffix)})`,
    mount.src !== '' && (mount.suffix === '' || mount.suffix === ':ro'));
  const src = mount.src ? realOrEmpty(nativePath(mount.src)) : '';
  let isFile = false;
  try { isFile = src !== '' && fs.statSync(src).isFile(); } catch { isFile = false; }
  check(`${label}: the mount source is an existing file (${show(mount.src)})`, isFile);
  const runs = realOrEmpty(path.join(run.root, 'runs'));
  check(`${label}: the generated file lies under the repository root's git-ignored runs/`,
    isFile && runs !== '' && norm(src).startsWith(`${norm(runs)}/`));
  const text = isFile ? read(src) : '';
  const got = effectiveLines(text);
  check(`${label}: the mounted file's directives equal the literal list, in order`
    + `${show(got) === show(expected) ? '' : `\n       expected ${show(expected)}\n       got      ${show(got)}`}`,
    show(got) === show(expected));
  check(`${label}: the mounted file names no Anthropic address, comments included`,
    text.length > 0 && !/anthropic/i.test(text));
  check(`${label}: the mounted file has LF line endings`, text.length > 0 && text.indexOf('\r') === -1);
}
judgeMount('E2 http endpoint', {
  PIPELINE_ENDPOINT_SCHEME: 'http',
  PIPELINE_ENDPOINT_HOST: '10.4.19.7',
  PIPELINE_ENDPOINT_PORT: '11434',
}, HTTP_EXPECTED);
judgeMount('E3 https endpoint', {
  PIPELINE_ENDPOINT_SCHEME: 'https',
  PIPELINE_ENDPOINT_HOST: 'gateway.models.example.test',
  PIPELINE_ENDPOINT_PORT: '443',
}, HTTPS_EXPECTED);

// E4: a partial set is a defect upstream. Starting on the baked-in rules instead would
// send this run's endpoint credential down the route the config meant to replace, so the
// refusal has to land before any docker command and has to name what is missing.
const ALL = {
  PIPELINE_ENDPOINT_SCHEME: 'http',
  PIPELINE_ENDPOINT_HOST: '10.4.19.7',
  PIPELINE_ENDPOINT_PORT: '11434',
};
const PARTIALS = [
  { what: 'scheme only', keep: ['PIPELINE_ENDPOINT_SCHEME'] },
  { what: 'host only', keep: ['PIPELINE_ENDPOINT_HOST'] },
  { what: 'port only', keep: ['PIPELINE_ENDPOINT_PORT'] },
  { what: 'scheme and host', keep: ['PIPELINE_ENDPOINT_SCHEME', 'PIPELINE_ENDPOINT_HOST'] },
  { what: 'host and port', keep: ['PIPELINE_ENDPOINT_HOST', 'PIPELINE_ENDPOINT_PORT'] },
  { what: 'scheme and port', keep: ['PIPELINE_ENDPOINT_SCHEME', 'PIPELINE_ENDPOINT_PORT'] },
];
for (const c of PARTIALS) {
  const env = {};
  for (const k of c.keep) env[k] = ALL[k];
  const run = runNet('up', env);
  if (run === null) { check(`E4 ${c.what} harness: stand-in intercepted`, false); finish(); }
  check(`E4 \`up\` handed ${c.what} exits non-zero (exit ${run.status})`,
    typeof run.status === 'number' && run.status !== 0);
  const missing = Object.keys(ALL).filter((k) => !c.keep.includes(k));
  check(`E4 \`up\` handed ${c.what} names every missing variable (${missing.join(', ')})`
    + `${missing.every((n) => run.output.includes(n)) ? '' : ` — output ${show(run.output.trim().slice(-200))}`}`,
    missing.every((n) => run.output.includes(n)));
  check(`E4 \`up\` handed ${c.what} issues no docker command (saw ${run.calls.length})`,
    run.calls.length === 0);
  check(`E4 \`up\` handed ${c.what} generates nothing under runs/`,
    filesUnder(path.join(run.root, 'runs')) === 0);
}
// An empty value counts as not set: a variable exported as "" carries no endpoint, and
// treating it as present would generate rules naming an empty host.
const blank = runNet('up', Object.assign({}, ALL, { PIPELINE_ENDPOINT_HOST: '' }));
if (blank === null) { check('E4 blank-value harness: stand-in intercepted', false); finish(); }
check(`E4 \`up\` handed all three with an empty host exits non-zero (exit ${blank.status})`,
  typeof blank.status === 'number' && blank.status !== 0);
check('E4 `up` handed all three with an empty host names PIPELINE_ENDPOINT_HOST',
  blank.output.includes('PIPELINE_ENDPOINT_HOST'));
check(`E4 \`up\` handed all three with an empty host issues no docker command (saw ${blank.calls.length})`,
  blank.calls.length === 0);

// E5: the refusal belongs to `up` alone. A start that failed has to stay cleanable, or a
// partial config leaves the project's network and proxy stranded with no way to remove
// them short of doing it by hand.
const down = runNet('down', { PIPELINE_ENDPOINT_SCHEME: 'http' });
if (down === null) { check('E5 harness: stand-in intercepted', false); finish(); }
check(`E5 \`down\` handed a partial set still exits 0 (exit ${down.status})`, down.status === 0);
check(`E5 \`down\` handed a partial set still removes the proxy it was handed — ${show(down.calls)}`,
  down.calls.some((c) => c[0] === 'rm' && c.includes('u30proxy')));
check('E5 `down` handed a partial set still removes the network it was handed',
  down.calls.some((c) => c[0] === 'network' && c[1] === 'rm' && c.includes('u30net')));

finish();
