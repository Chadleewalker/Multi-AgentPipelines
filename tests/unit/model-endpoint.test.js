#!/usr/bin/env node
// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// repo-1t1 — the re-runnable suite for endpoint mode's config key and container launch
// (DESIGN.md 4.8 "Endpoint mode", 4.12, 6 "Auth"; change-log row `model-endpoint`).
//
// Docker-free, network-free and credential-free: it loads real configs from a throwaway
// directory, calls the REAL `loadConfig` / `loadEndpointKey` / `buildArgs` / `runTask`, and
// replaces `child_process.spawn` with a recorder before runner/container.js is required.
// Nothing here resolves a hostname — `dns` is wrapped and every call counted, because
// classifying an address by looking it up is exactly what 4.8 refuses to do.
//
// Why it exists when tests/acceptance/repo-1t1/ already gated this once: a frozen
// acceptance directory is an artifact of a finished run and is never executed again, and
// three of the things it gated regress SILENTLY.
//   - The accept/refuse table decides whether a run's credential may cross a local network
//     in clear text. A loosened matcher still loads every valid config.
//   - Default mode must stay byte-for-byte what it was. An extra `-e` costs nothing
//     visible until an existing Docker suite is next run on a host nobody is watching.
//   - The credential is passed BY NAME; its value lives only in the launch environment.
//     A value that starts travelling in an argument list still works perfectly.
//
// It also carries fixtures the frozen suite has no reason to: the near-miss hosts that
// separate a strict four-octet matcher from a loose /^[0-9.]+$/, and the written spellings
// the URL parser normalises (`127.1`, `010.1.2.3`) — the only fixtures that can tell an
// implementation classifying the PARSED host apart from one matching the written string.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const dns = require('dns');
const { EventEmitter } = require('events');
const { PassThrough } = require('stream');
const cp = require('child_process');

// Nothing inherited may steer this: not an outer task's seams, not a real credential.
for (const k of Object.keys(process.env)) {
  if (/^(PIPELINE_|GIT_|ANTHROPIC_|CLAUDE_)/i.test(k) || /^RUN_DIR$/i.test(k)) delete process.env[k];
}

const ROOT = path.resolve(__dirname, '..', '..');
const KEY = 'fixture-endpoint-key-not-real';
const KEY_FROM_ENV = 'fixture-endpoint-key-from-env-not-real';
const SUB_TOKEN = 'fixture-subscription-token-not-real';
// Planted before runner/container.js is required: the module snapshots the environment at
// require time, so "the other mode's credential is gone from the launch environment" is
// tested against a host that really was holding one.
process.env.CLAUDE_CODE_OAUTH_TOKEN = SUB_TOKEN;

let failed = 0;
function check(label, ok, detail) {
  if (ok) console.log(`ok - ${label}`);
  else { failed += 1; console.log(`FAIL - ${label}${detail ? ` — ${detail}` : ''}`); }
}
const show = (v) => { try { return JSON.stringify(v); } catch { return String(v); } };
const sameList = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length
  && a.every((v, i) => v === b[i]);
function rmrf(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* best effort */ }
}

// ---- every resolver call is counted -------------------------------------------------------
let dnsCalls = 0;
for (const name of ['lookup', 'resolve', 'resolve4', 'resolve6', 'resolveAny', 'reverse']) {
  const real = dns[name];
  if (typeof real === 'function') dns[name] = function counted(...a) { dnsCalls += 1; return real.apply(dns, a); };
  const realP = dns.promises && dns.promises[name];
  if (typeof realP === 'function') {
    dns.promises[name] = function countedP(...a) { dnsCalls += 1; return realP.apply(dns.promises, a); };
  }
}

// ---- the spawn recorder (installed BEFORE runner/container.js is required) ----------------
const realSpawn = cp.spawn;
const realSpawnSync = cp.spawnSync;
const spawned = [];
cp.spawn = function recordedSpawn(cmd, args, opts) {
  spawned.push({ cmd, args: Array.isArray(args) ? args.slice() : args, opts: opts || {} });
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = () => true;
  process.nextTick(() => { child.stdout.end(); child.stderr.end(); child.emit('close', 0); });
  return child;
};
cp.spawnSync = function guardedSpawnSync(cmd, ...rest) {
  if (cmd === 'docker') return { status: 1, stdout: '', stderr: 'stub', signal: null };
  return realSpawnSync.call(cp, cmd, ...rest);
};

const { loadConfig, loadEndpointKey, DEFAULT_ENDPOINT_IDLE_TIMEOUT_MS } = require(path.join(ROOT, 'runner', 'config.js'));
const container = require(path.join(ROOT, 'runner', 'container.js'));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'unit-1t1-'));
let seq = 0;
// A real config file through the real loader. Returns { cfg } or { error }.
function load(modelEndpoint, extra) {
  seq += 1;
  const file = path.join(tmp, `run.config.fixture-case-${seq}.json`);
  fs.writeFileSync(file, JSON.stringify({
    targetRepoPath: '/srv/fixture/target',
    targetRepoRemote: 'https://example.invalid/fixture/target.git',
    image: 'fixture-image:local',
    model: 'fixture-top-level-model',
    ...(modelEndpoint === undefined ? {} : { modelEndpoint }),
    ...(extra || {}),
  }, null, 2));
  try { return { cfg: loadConfig(file) }; } catch (e) { return { error: String(e && e.message ? e.message : e) }; }
}
const endpointOf = (url) => load({ url, model: 'fixture-local-model' });

function hasEnvPair(args, value) {
  for (let i = 1; i < args.length; i++) if (args[i] === value && args[i - 1] === '-e') return true;
  return false;
}

// ---- A. the accept/refuse table ----------------------------------------------------------
// Accepted addresses. Fixture addresses only: private-range and documentation-range
// numbers plus `models.example.test` — no real address goes into a tracked file.
const ACCEPT = [
  ['http, 10.x.x.x', 'http://10.1.2.3:8080'],
  ['http, 172.16.x.x — the bottom of the private range', 'http://172.16.0.0:8080'],
  ['http, 172.31.x.x — the top of the private range', 'http://172.31.255.255:8080'],
  ['http, 192.168.x.x', 'http://192.168.50.10:8080'],
  ['http, a private address with no port (the scheme supplies one)', 'http://192.168.50.10'],
  ['https, a public hostname', 'https://models.example.test'],
  ['https, a public hostname with a port', 'https://models.example.test:8443'],
  ['https, a public number address — https is accepted to any host that is not this machine', 'https://203.0.113.7'],
  ['https, a private address', 'https://192.168.50.10:8443'],
  ['https, a path on the endpoint', 'https://models.example.test/v1'],
  // WHATWG's parser reads this as the address 10.4.0.19, which is what any client dialling
  // it would reach — so classifying it as a private address is the honest answer, and the
  // check below pins that it is classified by the PARSED host rather than refused as junk.
  ['http, the 3-part shorthand the parser expands into a private address', 'http://10.4.19:8080'],
];
for (const [what, url] of ACCEPT) {
  const r = endpointOf(url);
  const me = r.cfg && r.cfg.modelEndpoint;
  check(`A: accepted — ${what} (${url})`,
    Boolean(me) && me.url === url && me.model === 'fixture-local-model'
      && me.streamIdleTimeoutMs === 1800000 && me.byteStreamIdleTimeoutMs === 1800000,
    r.error ? `refused: ${r.error}` : `loaded ${show(me)}`);
}

// Refused addresses. Built at run time where a URL would otherwise put a credential-shaped
// literal in a tracked file.
const withUserAndPassword = ['http://', 'fixtureuser', ':', 'fixturepass', '@', '192.168.50.10:8080'].join('');
const withUserOnly = ['https://', 'fixtureuser', '@', 'models.example.test'].join('');
const withPasswordOnly = ['https://', ':', 'fixturepass', '@', 'models.example.test'].join('');
const REFUSE = [
  ['http to a public number address', 'http://203.0.113.7:8080'],
  ['http to 172.15.x.x, one address below the private range', 'http://172.15.255.255:8080'],
  ['http to 172.32.x.x, one address above the private range', 'http://172.32.0.0:8080'],
  ['http to 11.x.x.x, one address above 10/8', 'http://11.0.0.0:8080'],
  ['http to 192.167.x.x, just below 192.168/16', 'http://192.167.255.255:8080'],
  ['http to a hostname', 'http://models.example.test:8080'],
  ['http to a hostname that only looks private', 'http://10.4.19.7.8:8080'],
  ['http to 10.4.19.256 — four groups, but not an address', 'http://10.4.19.256:8080'],
  // The parser normalises leading zeros as octal: 010.1.2.3 IS 8.1.2.3, a public address.
  // An implementation matching the written string would read "010" as 10 and accept it.
  ['http to 010.1.2.3, which the parser reads as the public address 8.1.2.3', 'http://010.1.2.3:8080'],
  ['http to localhost', 'http://localhost:8080'],
  ['https to localhost', 'https://localhost'],
  ['https to a .localhost name', 'https://fixture.localhost'],
  ['http to 127.0.0.1', 'http://127.0.0.1:8080'],
  ['https to 127.0.0.1', 'https://127.0.0.1'],
  ['https to another 127.x.x.x address', 'https://127.5.5.5'],
  // Loopback written short and written as IPv6: the same machine under two more spellings.
  ['http to 127.1, which the parser expands to 127.0.0.1', 'http://127.1:8080'],
  ['https to the IPv6 loopback', 'https://[::1]'],
  ['https to the IPv6 loopback written out in full', 'https://[0:0:0:0:0:0:0:1]'],
  ['https to an IPv4-mapped loopback address', 'https://[::ffff:127.0.0.1]'],
  ['a URL carrying a user name and a password', withUserAndPassword],
  ['a URL carrying a user name only', withUserOnly],
  ['a URL carrying a password only', withPasswordOnly],
  ['a URL in neither scheme', 'ftp://192.168.50.10'],
  ['a string that is not a URL', 'not a url'],
  ['a bare host with no scheme', 'models.example.test'],
  ['the empty string', ''],
];
for (const [what, url] of REFUSE) {
  const r = endpointOf(url);
  check(`A: refused, naming modelEndpoint.url — ${what}`,
    Boolean(r.error) && r.error.includes('modelEndpoint.url'),
    r.error ? `message was: ${r.error}` : `the config loaded as ${show(r.cfg && r.cfg.modelEndpoint)}`);
}
for (const [what, me] of [
  ['url missing', { model: 'fixture-local-model' }],
  ['url not a string', { url: 8080, model: 'fixture-local-model' }],
  ['url whitespace only', { url: '   ', model: 'fixture-local-model' }],
]) {
  const r = load(me);
  check(`A: refused, naming modelEndpoint.url — ${what}`,
    Boolean(r.error) && r.error.includes('modelEndpoint.url'), r.error || 'the config loaded');
}
check('A: no acceptance or refusal above asked a DNS resolver anything', dnsCalls === 0, `${dnsCalls} resolver call(s)`);

// A refusal reaches stderr and run.log, so it must never repeat what it refused.
for (const [what, url] of [['a user name and a password', withUserAndPassword],
  ['a user name only', withUserOnly], ['a password only', withPasswordOnly]]) {
  const r = endpointOf(url);
  check(`A: the refusal for ${what} repeats neither of them`,
    Boolean(r.error) && !r.error.includes('fixtureuser') && !r.error.includes('fixturepass'),
    r.error);
}

// ---- model and the two timeouts ----------------------------------------------------------
for (const [what, me] of [
  ['model missing', { url: 'http://192.168.50.10:8080' }],
  ['model an empty string', { url: 'http://192.168.50.10:8080', model: '' }],
  ['model whitespace only', { url: 'http://192.168.50.10:8080', model: '  ' }],
  ['model not a string', { url: 'http://192.168.50.10:8080', model: 7 }],
]) {
  const r = load(me);
  check(`A: refused, naming modelEndpoint.model — ${what}`,
    Boolean(r.error) && r.error.includes('modelEndpoint.model'), r.error || 'the config loaded');
}
for (const field of ['streamIdleTimeoutMs', 'byteStreamIdleTimeoutMs']) {
  for (const bad of [0, -5, 1.5, '600000', null, Number.NaN, Infinity]) {
    const r = load({ url: 'http://192.168.50.10:8080', model: 'fixture-local-model', [field]: bad });
    check(`A: refused, naming modelEndpoint.${field} — ${field} = ${show(bad)}`,
      Boolean(r.error) && r.error.includes(`modelEndpoint.${field}`), r.error || 'the config loaded');
  }
}
{
  const r = load({
    url: 'http://192.168.50.10:8080', model: 'fixture-local-model',
    streamIdleTimeoutMs: 600000, byteStreamIdleTimeoutMs: 700000,
  });
  const me = (r.cfg && r.cfg.modelEndpoint) || {};
  check('A: given timeouts load as given, each under its own name',
    me.streamIdleTimeoutMs === 600000 && me.byteStreamIdleTimeoutMs === 700000, r.error || show(me));
  check('A: the top-level model key is left exactly as the config wrote it',
    Boolean(r.cfg) && r.cfg.model === 'fixture-top-level-model', r.error || show(r.cfg && r.cfg.model));
}
{
  const r = load({ url: 'https://models.example.test', model: 'fixture-local-model', byteStreamIdleTimeoutMs: 700000 });
  const me = (r.cfg && r.cfg.modelEndpoint) || {};
  check('A: one timeout given, one omitted — the default fills only what is missing',
    me.streamIdleTimeoutMs === 1800000 && me.byteStreamIdleTimeoutMs === 700000, r.error || show(me));
}
check('A: the exported default is 1800000 (30 minutes), so the launch and the docs cannot disagree',
  DEFAULT_ENDPOINT_IDLE_TIMEOUT_MS === 1800000, show(DEFAULT_ENDPOINT_IDLE_TIMEOUT_MS));
for (const [what, me] of [['a string', 'http://192.168.50.10:8080'], ['an array', ['http://192.168.50.10:8080']],
  ['null', null], ['a number', 8080]]) {
  const r = load(me);
  check(`A: refused, naming modelEndpoint — the key is ${what} rather than an object`,
    Boolean(r.error) && r.error.includes('modelEndpoint'), r.error || 'the config loaded');
}

// ---- B. default mode is untouched ---------------------------------------------------------
// The expected list is a LITERAL. Computing "before" by calling the code it guards would
// compare the code to itself.
const FORK = '0123456789abcdef0123456789abcdef01234567';
const DEFAULT_CFG = {
  network: 'fixture-net',
  proxyName: 'fixture-proxy',
  proxyPort: 3128,
  proxyUrl: 'http://fixture-proxy:3128',
  image: 'fixture-image:local',
  model: 'opus',
  maxAttempts: 3,
  agentCommand: null,
  wallClockMinutes: 1,
};
// POSIX mount sources with a multi-letter first segment and no backslash: `toMountPath`
// leaves them alone on every platform, so this list is a literal on Windows and Linux.
const DEFAULT_OPTS = {
  containerName: 'task-app-123-fixture-run-1',
  workspaceDir: '/srv/fixture/workspace',
  pipelineDir: '/srv/fixture/pipeline',
  issueId: 'app-123',
  token: SUB_TOKEN,
  forkPoint: FORK,
};
const EXPECTED_DEFAULT_ARGS = [
  'run', '--rm',
  '--name', 'task-app-123-fixture-run-1',
  '--network', 'fixture-net',
  '-v', '/srv/fixture/workspace:/workspace',
  '-v', '/srv/fixture/pipeline:/pipeline:ro',
  '-w', '/workspace',
  '-e', 'ISSUE_ID=app-123',
  '-e', 'WORKSPACE=/workspace',
  '-e', 'PIPELINE_DIR=/pipeline',
  '-e', 'HTTPS_PROXY=http://fixture-proxy:3128',
  '-e', 'HTTP_PROXY=http://fixture-proxy:3128',
  '-e', 'NO_PROXY=localhost,127.0.0.1',
  '-e', 'PIPELINE_FORK_POINT=0123456789abcdef0123456789abcdef01234567',
  '-e', 'CLAUDE_CODE_OAUTH_TOKEN',
  '-e', 'PIPELINE_MODEL=opus',
  '-e', 'PIPELINE_MAX_ATTEMPTS=3',
  'fixture-image:local', 'bash', '/pipeline/entrypoint.sh',
];
check('B: with no modelEndpoint the launch arguments equal the literal expected list',
  sameList(container.buildArgs(DEFAULT_CFG, DEFAULT_OPTS), EXPECTED_DEFAULT_ARGS),
  `got ${show(container.buildArgs(DEFAULT_CFG, DEFAULT_OPTS))}`);
{
  const r = load(undefined);
  check('B: a config with no modelEndpoint loads with cfg.modelEndpoint === undefined',
    Boolean(r.cfg) && r.cfg.modelEndpoint === undefined, r.error || show(r.cfg && r.cfg.modelEndpoint));
}

// ---- C. the endpoint-mode launch ----------------------------------------------------------
const ENDPOINT_CFG = (() => {
  const file = path.join(tmp, 'run.config.fixture-endpoint.json');
  fs.writeFileSync(file, JSON.stringify({
    targetRepoPath: '/srv/fixture/target',
    targetRepoRemote: 'https://example.invalid/fixture/target.git',
    image: 'fixture-image:local',
    model: 'fixture-top-level-model',
    wallClockMinutes: 1,
    modelEndpoint: {
      url: 'http://192.168.50.10:8080',
      model: 'fixture-local-model',
      streamIdleTimeoutMs: 600000,
      byteStreamIdleTimeoutMs: 700000,
    },
  }, null, 2));
  return loadConfig(file);
})();
const ENDPOINT_OPTS = { ...DEFAULT_OPTS, token: KEY };   // the run's ONE credential

function checkEndpointArgs(where, args) {
  const strs = args.map(String);
  const expected = [
    'ANTHROPIC_BASE_URL=http://192.168.50.10:8080',
    'CLAUDE_STREAM_IDLE_TIMEOUT_MS=600000',
    'CLAUDE_BYTE_STREAM_IDLE_TIMEOUT_MS=700000',
    'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1',
    'PIPELINE_MODEL=fixture-local-model',
    'ANTHROPIC_API_KEY',
  ];
  const missing = expected.filter((v) => !hasEnvPair(strs, v));
  check(`C: ${where} — the endpoint URL, both timeouts, the nonessential-traffic switch, the endpoint's model and the key by name are all passed`,
    missing.length === 0, `missing: ${show(missing)}`);
  check(`C: ${where} — ANTHROPIC_API_KEY carries no value`,
    !strs.some((a) => a.startsWith('ANTHROPIC_API_KEY=')), show(strs.filter((a) => /ANTHROPIC_API_KEY/.test(a))));
  check(`C: ${where} — PIPELINE_MODEL is passed exactly once and the top-level model key is not used`,
    strs.filter((a) => a.startsWith('PIPELINE_MODEL=')).length === 1
      && !strs.some((a) => a.includes('fixture-top-level-model')),
    show(strs.filter((a) => a.startsWith('PIPELINE_MODEL='))));
  check(`C: ${where} — nothing names the subscription token, and neither credential's value is an argument`,
    !strs.some((a) => a.includes('CLAUDE_CODE_OAUTH_TOKEN'))
      && !strs.some((a) => a.includes(KEY)) && !strs.some((a) => a.includes(SUB_TOKEN)));
  // An option after the image name is handed to the entrypoint, not to docker — every
  // endpoint setting would silently become an argument to bash.
  const imageAt = strs.indexOf('fixture-image:local');
  check(`C: ${where} — every endpoint setting is placed before the image name, which is still followed only by the entrypoint`,
    imageAt > 0 && !expected.some((v) => strs.indexOf(v) > imageAt)
      && show(strs.slice(-3)) === show(['fixture-image:local', 'bash', '/pipeline/entrypoint.sh']),
    show(strs.slice(imageAt)));
  // Everything the launch carried before endpoint mode existed is still there: the endpoint
  // settings are an addition to the boundary (4.10), not a replacement of it.
  const kept = EXPECTED_DEFAULT_ARGS.filter((v) => v !== 'CLAUDE_CODE_OAUTH_TOKEN' && v !== 'PIPELINE_MODEL=opus'
    && v !== 'fixture-net' && !/^HTTPS?_PROXY=/.test(v));
  check(`C: ${where} — the mounts, working dir, issue id, fork point, attempt cap and proxy variables are all still passed`,
    kept.every((v) => strs.includes(v))
      && strs.includes('HTTPS_PROXY=http://fixture-endpoint-proxy:3128')
      && strs.includes('HTTP_PROXY=http://fixture-endpoint-proxy:3128')
      && strs.includes('fixture-endpoint-net'),
    show(kept.filter((v) => !strs.includes(v))));
}
checkEndpointArgs('buildArgs', container.buildArgs(ENDPOINT_CFG, ENDPOINT_OPTS));
{
  // Both timeouts omitted and the top-level model left to its default: "opus" must not be
  // what the container is asked for either.
  const file = path.join(tmp, 'run.config.fixture-endpoint-two.json');
  fs.writeFileSync(file, JSON.stringify({
    targetRepoPath: '/srv/fixture/target',
    targetRepoRemote: 'https://example.invalid/fixture/target.git',
    image: 'fixture-image:local',
    modelEndpoint: { url: 'https://models.example.test:8443', model: 'fixture-local-model' },
  }, null, 2));
  const a2 = container.buildArgs(loadConfig(file), ENDPOINT_OPTS).map(String);
  check('C: with the top-level model defaulted, PIPELINE_MODEL is the endpoint\'s model only and both timeouts are the 1800000 default',
    hasEnvPair(a2, 'PIPELINE_MODEL=fixture-local-model')
      && a2.filter((a) => a.startsWith('PIPELINE_MODEL=')).length === 1
      && !a2.some((a) => a === 'PIPELINE_MODEL=opus')
      && hasEnvPair(a2, 'ANTHROPIC_BASE_URL=https://models.example.test:8443')
      && hasEnvPair(a2, 'CLAUDE_STREAM_IDLE_TIMEOUT_MS=1800000')
      && hasEnvPair(a2, 'CLAUDE_BYTE_STREAM_IDLE_TIMEOUT_MS=1800000'),
    show(a2.filter((a) => /PIPELINE_MODEL|ANTHROPIC_BASE_URL|IDLE_TIMEOUT/.test(a))));
}

// ---- D. what each mode is really spawned with ---------------------------------------------
async function spawnOnce(cfg, opts) {
  const taskDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unit-1t1-task-'));
  const lines = [];
  const log = { runId: 'fixture-run', info: (t, m) => lines.push(String(m)), error: (t, m) => lines.push(String(m)) };
  spawned.length = 0;
  try {
    await Promise.race([
      container.runTask(cfg, { ...opts, taskDir, wallClockMinutes: 1 }, log, 'fixture-run/app-123'),
      new Promise((resolve, reject) => setTimeout(() => reject(new Error('runTask did not settle in 15s')), 15000).unref()),
    ]);
  } finally { rmrf(taskDir); }
  const launch = spawned.find((s) => s.cmd === 'docker' && Array.isArray(s.args) && s.args[0] === 'run');
  return { launch, env: (launch && launch.opts && launch.opts.env) || null, lines, count: spawned.length };
}

async function main() {
  {
    const { launch, env, lines, count } = await spawnOnce(ENDPOINT_CFG, ENDPOINT_OPTS);
    check('D: endpoint mode spawns exactly one `docker run`', count === 1 && Boolean(launch), `spawned ${count}`);
    const e = env || {};
    check('D: endpoint mode is spawned with an explicit environment holding the key under ANTHROPIC_API_KEY',
      Boolean(env) && e.ANTHROPIC_API_KEY === KEY);
    check('D: endpoint mode deletes the subscription token from the launch environment, even though the host held one',
      Boolean(env) && !e.CLAUDE_CODE_OAUTH_TOKEN
        && Object.keys(e).filter((k) => String(e[k]).includes(SUB_TOKEN)).length === 0,
      `under: ${show(Object.keys(e).filter((k) => String(e[k]).includes(SUB_TOKEN)))}`);
    check('D: in endpoint mode the key\'s value sits under ANTHROPIC_API_KEY and under no other name',
      show(Object.keys(e).filter((k) => String(e[k]).includes(KEY))) === show(['ANTHROPIC_API_KEY']),
      `under: ${show(Object.keys(e).filter((k) => String(e[k]).includes(KEY)))}`);
    check('D: endpoint mode keeps MSYS_NO_PATHCONV=1 in the launch environment', e.MSYS_NO_PATHCONV === '1');
    check('D: the launch logged at least one line, so "no logged line holds the key" is not vacuous', lines.length > 0);
    check('D: the key\'s value appears in no line the launch logged', !lines.some((l) => l.includes(KEY)));
    if (launch) checkEndpointArgs('spawned', launch.args);
  }
  {
    // The planted ANTHROPIC_API_KEY is what proves default mode DELETES it rather than
    // merely declining to set it: a run with two credentials has two routes out.
    process.env.ANTHROPIC_API_KEY = KEY;
    process.env.ANTHROPIC_BASE_URL = 'http://192.168.50.10:8080';
    try {
      const { launch, env, count } = await spawnOnce(DEFAULT_CFG, DEFAULT_OPTS);
      const e = env || {};
      check('D: default mode spawns exactly one `docker run`, with the same literal argument list',
        count === 1 && Boolean(launch) && sameList(launch && launch.args, EXPECTED_DEFAULT_ARGS),
        launch ? `got ${show(launch.args)}` : 'no launch');
      check('D: default mode places the subscription token in the launch environment',
        e.CLAUDE_CODE_OAUTH_TOKEN === SUB_TOKEN);
      check('D: default mode deletes ANTHROPIC_API_KEY and ANTHROPIC_BASE_URL from the launch environment, even when the host holds both',
        Boolean(env) && !e.ANTHROPIC_API_KEY && !e.ANTHROPIC_BASE_URL,
        show([e.ANTHROPIC_API_KEY, e.ANTHROPIC_BASE_URL]));
      check('D: default mode keeps MSYS_NO_PATHCONV=1 in the launch environment', e.MSYS_NO_PATHCONV === '1');
    } finally {
      delete process.env.ANTHROPIC_API_KEY;
      delete process.env.ANTHROPIC_BASE_URL;
    }
  }

  // ---- E. loadEndpointKey, the twin of loadToken ------------------------------------------
  const keyOf = (root) => { try { return loadEndpointKey(root); } catch (e) { return `threw: ${e.message}`; } };
  const withFile = path.join(tmp, 'root-with-file');
  fs.mkdirSync(withFile);
  // CRLF, with the token line AHEAD of the key: the working copy on the reference host is
  // CRLF, and returning the wrong line — or a value with a trailing \r — is the plausible bug.
  fs.writeFileSync(path.join(withFile, '.env.pipeline'),
    `CLAUDE_CODE_OAUTH_TOKEN=${SUB_TOKEN}\r\nPIPELINE_ENDPOINT_KEY=${KEY}\r\n`);
  const tokenOnly = path.join(tmp, 'root-token-only');
  fs.mkdirSync(tokenOnly);
  fs.writeFileSync(path.join(tokenOnly, '.env.pipeline'), `CLAUDE_CODE_OAUTH_TOKEN=${SUB_TOKEN}\n`);
  const quoted = path.join(tmp, 'root-quoted');
  fs.mkdirSync(quoted);
  fs.writeFileSync(path.join(quoted, '.env.pipeline'), `PIPELINE_ENDPOINT_KEY="${KEY}"\n`);
  const noFile = path.join(tmp, 'root-no-file');
  fs.mkdirSync(noFile);

  check('E: loadEndpointKey reads PIPELINE_ENDPOINT_KEY from a CRLF .env.pipeline with the token line beside it',
    keyOf(withFile) === KEY, show(keyOf(withFile)));
  check('E: loadEndpointKey strips surrounding quotes, as loadToken does', keyOf(quoted) === KEY, show(keyOf(quoted)));
  check('E: loadEndpointKey returns an empty string when neither the file nor the environment holds a key',
    keyOf(noFile) === '' && keyOf(tokenOnly) === '', show([keyOf(noFile), keyOf(tokenOnly)]));
  process.env.PIPELINE_ENDPOINT_KEY = KEY_FROM_ENV;
  try {
    check('E: loadEndpointKey falls back to the environment when there is no file',
      keyOf(noFile) === KEY_FROM_ENV, show(keyOf(noFile)));
    check('E: loadEndpointKey falls back to the environment when the file holds no key line',
      keyOf(tokenOnly) === KEY_FROM_ENV, show(keyOf(tokenOnly)));
    check('E: loadEndpointKey prefers .env.pipeline over the environment, as loadToken does',
      keyOf(withFile) === KEY, show(keyOf(withFile)));
  } finally { delete process.env.PIPELINE_ENDPOINT_KEY; }

  // ---- G. the run's credential gate, through the real main() -------------------------------
  // Driven as a child process from a throwaway root holding a copy of `runner/` and nothing
  // else: run.js computes its repo root from its own location, so `.env.pipeline`, `runs/`
  // and the project lock all land in the copy, and with no `scripts/` beside it no network
  // script can ever run. PATH is the node directory only, so `docker`, `bd` and `claude` do
  // not resolve and preflight stops by itself at "Docker daemon not reachable". Beads is
  // replaced by a recorder, so "before any Beads call" is "the recorder's file is empty" —
  // and the recorder is first proven to record.
  const MISSING_TOKEN_LINE = 'no CLAUDE_CODE_OAUTH_TOKEN (.env.pipeline or environment) — tasks cannot authenticate';
  const fwd = (p) => p.split(path.sep).join('/');
  function makeRunRoot(tag) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `unit-1t1-${tag}-`));
    fs.mkdirSync(path.join(root, 'runner'));
    for (const f of fs.readdirSync(path.join(ROOT, 'runner'))) {
      if (/\.js$/.test(f)) fs.copyFileSync(path.join(ROOT, 'runner', f), path.join(root, 'runner', f));
    }
    // Preloaded into every node child, it stands aside unless the process really is a bd
    // call (a bd subcommand, never a .js script, in argv[1]). fs.writeSync, not
    // process.stdout.write: stdout to a pipe is async on Windows and process.exit()
    // truncates it, which would make an empty queue look like a successful read.
    fs.writeFileSync(path.join(root, 'bd-recorder.js'), [
      "'use strict';",
      '(function () {',
      "  if (/\\.js$/i.test(String(process.argv[1] || ''))) return;",
      "  const sfs = require('fs');",
      "  sfs.appendFileSync(process.env.FIXTURE_BD_RECORD, JSON.stringify(process.argv.slice(1)) + '\\n');",
      "  sfs.writeSync(1, '[]');",
      '  process.exit(0);',
      '})();',
      '',
    ].join('\n'));
    return root;
  }
  function childEnv(root, recordFile) {
    const env = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (/^(PIPELINE_|GIT_|ANTHROPIC_|CLAUDE_)/i.test(k)) continue;
      if (/^(RUN_DIR|RUN_ID|PATH|NODE_OPTIONS)$/i.test(k)) continue;
      env[k] = v;
    }
    env.PATH = path.dirname(process.execPath);
    env.PIPELINE_BD_CMD = process.execPath;
    env.NODE_OPTIONS = `--require "${fwd(path.join(root, 'bd-recorder.js'))}"`;
    env.FIXTURE_BD_RECORD = recordFile;
    return env;
  }
  function runMain(root, name, extra, runId) {
    const configFile = path.join(root, name);
    fs.writeFileSync(configFile, JSON.stringify({
      targetRepoPath: fwd(path.join(root, 'no-such-target-repo')),
      targetRepoRemote: 'https://example.invalid/fixture/target.git',
      image: 'fixture-no-such-image:test',
      ...extra,
    }, null, 2));
    const recordFile = path.join(root, `bd-calls-${runId}.log`);
    const r = realSpawnSync.call(cp, process.execPath,
      [path.join(root, 'runner', 'run.js'), '--config', configFile], {
        cwd: root,
        encoding: 'utf8',
        timeout: 60000,
        killSignal: 'SIGKILL',
        env: { ...childEnv(root, recordFile), RUN_ID: runId },
      });
    let runLog = '';
    try { runLog = fs.readFileSync(path.join(root, 'runs', runId, 'run.log'), 'utf8'); } catch { /* none written */ }
    let bdCalls = '';
    try { bdCalls = fs.readFileSync(recordFile, 'utf8'); } catch { /* never called */ }
    const timedOut = Boolean(r.error && /ETIMEDOUT/.test(String(r.error.code || r.error.message)))
      || (r.status === null && r.signal === 'SIGKILL');
    return {
      status: r.status,
      bad: timedOut ? 'timed out' : (r.error ? r.error.message : ''),
      out: `${r.stdout || ''}\n${r.stderr || ''}\n${runLog}`,
      bdCalls,
    };
  }
  const ENDPOINT_RUN = { modelEndpoint: { url: 'http://192.168.50.10:8080', model: 'fixture-local-model' } };
  const gateRoot = makeRunRoot('gate');
  try {
    const selfTest = path.join(gateRoot, 'bd-calls-selftest.log');
    realSpawnSync.call(cp, process.execPath, ['list', '--status', 'in_progress'],
      { cwd: gateRoot, encoding: 'utf8', timeout: 60000, env: childEnv(gateRoot, selfTest) });
    let records = false;
    try { records = fs.readFileSync(selfTest, 'utf8').includes('in_progress'); } catch { records = false; }
    check('G: harness — the Beads recorder records a call when one is made', records);

    // (a) endpoint mode, the key present, no subscription token anywhere.
    fs.writeFileSync(path.join(gateRoot, '.env.pipeline'), `PIPELINE_ENDPOINT_KEY=${KEY}\n`);
    const keyOnly = runMain(gateRoot, 'run.config.fixture-endpoint-gate.json', ENDPOINT_RUN, 'fixture-key-only');
    if (keyOnly.bad) check('G: endpoint mode with the key — the run finished within 60s', false, keyOnly.bad);
    else {
      check('G: endpoint mode with the key and no subscription token passes the credential gate and exits 1 at preflight',
        keyOnly.out.includes('PREFLIGHT FAILED') && keyOnly.status === 1, `exit ${keyOnly.status}`);
      check('G: endpoint mode with the key never mentions a missing subscription token',
        !/no CLAUDE_CODE_OAUTH_TOKEN/.test(keyOnly.out) && !keyOnly.out.includes('subscription token loaded'));
      check('G: the key\'s value appears nowhere in stdout, stderr or run.log', !keyOnly.out.includes(KEY));
    }

    // (b) endpoint mode, NO key, a subscription token planted. The token is what makes the
    // refusal mean something: a gate that accepts whichever credential it finds would pass.
    fs.writeFileSync(path.join(gateRoot, '.env.pipeline'), `CLAUDE_CODE_OAUTH_TOKEN=${SUB_TOKEN}\n`);
    const noKey = runMain(gateRoot, 'run.config.fixture-endpoint-gate.json', ENDPOINT_RUN, 'fixture-no-key');
    if (noKey.bad) check('G: endpoint mode with no key — the run finished within 60s', false, noKey.bad);
    else {
      check('G: endpoint mode with no key refuses the run, naming PIPELINE_ENDPOINT_KEY',
        typeof noKey.status === 'number' && noKey.status !== 0 && noKey.out.includes('PIPELINE_ENDPOINT_KEY'),
        `exit ${noKey.status}`);
      check('G: endpoint mode with no key refuses BEFORE preflight — no project lock, no PREFLIGHT line',
        !/PREFLIGHT|project lock/.test(noKey.out));
      check('G: endpoint mode with no key makes no Beads call', noKey.bdCalls.trim() === '', show(noKey.bdCalls));
      check('G: endpoint mode with no key does not fall back to the subscription token that is present',
        !noKey.out.includes('subscription token loaded') && !noKey.out.includes(SUB_TOKEN));
    }

    // (c) default mode, the same root: the subscription-token gate is what it always was.
    const withTok = runMain(gateRoot, 'run.config.fixture-default-gate.json', {}, 'fixture-default-token');
    if (withTok.bad) check('G: default mode with a token — the run finished within 60s', false, withTok.bad);
    else {
      check('G: default mode with a token still logs "subscription token loaded" and reaches preflight, exiting 1',
        withTok.out.includes('subscription token loaded') && withTok.out.includes('PREFLIGHT FAILED')
          && withTok.status === 1, `exit ${withTok.status}`);
      check('G: default mode with a token prints no missing-token line and leaks no value',
        !withTok.out.includes(MISSING_TOKEN_LINE) && !withTok.out.includes(SUB_TOKEN));
    }

    // (d) default mode, no credential at all: refused exactly as before, exit 2, no Beads.
    fs.rmSync(path.join(gateRoot, '.env.pipeline'));
    const noTok = runMain(gateRoot, 'run.config.fixture-default-gate.json', {}, 'fixture-default-none');
    if (noTok.bad) check('G: default mode with no token — the run finished within 60s', false, noTok.bad);
    else {
      check('G: default mode with no token exits 2, prints the missing-token line verbatim, and never reaches preflight',
        noTok.status === 2 && noTok.out.includes(MISSING_TOKEN_LINE)
          && !/PREFLIGHT|project lock/.test(noTok.out), `exit ${noTok.status}`);
      check('G: default mode with no token makes no Beads call', noTok.bdCalls.trim() === '', show(noTok.bdCalls));
    }
  } finally { rmrf(gateRoot); }

  // ---- F. structural pins ------------------------------------------------------------------
  // What no behavioural check in here can reach. Each one is a constraint whose violation
  // leaves this suite green and breaks something that only runs elsewhere.
  const runSrc = fs.readFileSync(path.join(ROOT, 'runner', 'run.js'), 'utf8');
  const code = (src) => src.split(/\r?\n/).filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  const runCode = code(runSrc);
  // Existing suites grep these out of runner/run.js by name. Rewording either breaks a
  // Docker suite that cannot run in a task container, so nothing would notice in here.
  check('F: runner/run.js still logs "subscription token loaded" in default mode',
    runCode.includes("'subscription token loaded'"), 'existing suites grep run.js for this string');
  check('F: runner/run.js still carries the missing-token line verbatim',
    runCode.includes('no CLAUDE_CODE_OAUTH_TOKEN (.env.pipeline or environment) — tasks cannot authenticate'));
  check('F: runner/run.js names PIPELINE_ENDPOINT_KEY when the endpoint key is missing',
    /PIPELINE_ENDPOINT_KEY/.test(runCode));
  check('F: runner/run.js reads the endpoint key through loadEndpointKey rather than process.env directly',
    /loadEndpointKey\(/.test(runCode) && !/process\.env\.PIPELINE_ENDPOINT_KEY/.test(runCode));
  // Without this guard nothing in run.js is reachable from a Docker-free suite at all (§7).
  check('F: main() in runner/run.js stays behind require.main === module',
    /require\.main === module/.test(runCode));
  const containerCode = code(fs.readFileSync(path.join(ROOT, 'runner', 'container.js'), 'utf8'));
  // scripts/test-runner-container.sh greps container.js for this literal by name.
  check('F: runner/container.js still carries the literal \'CLAUDE_CODE_OAUTH_TOKEN\'',
    containerCode.includes("'CLAUDE_CODE_OAUTH_TOKEN'"));
  // pipeline/entrypoint.sh is explicitly out of scope: the container reads the standard
  // Claude Code variables, so nothing inside the boundary had to learn about the mode.
  const entry = fs.readFileSync(path.join(ROOT, 'pipeline', 'entrypoint.sh'), 'utf8');
  check('F: pipeline/entrypoint.sh knows nothing of endpoint mode — the container reads standard variables only',
    !/PIPELINE_ENDPOINT_KEY|modelEndpoint|ANTHROPIC_BASE_URL/.test(entry));
  // No tracked config may switch the example into endpoint mode until every task under
  // change-log row `model-endpoint` has merged (4.12).
  for (const f of fs.readdirSync(ROOT).filter((n) => /^run\.config\..*\.json$/i.test(n))) {
    check(`F: ${f} does not name modelEndpoint`,
      !/modelEndpoint/.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
  }
  check('F: nothing above asked a DNS resolver anything', dnsCalls === 0, `${dnsCalls} resolver call(s)`);
}

main().catch((e) => {
  check('the endpoint-mode suite ran to completion', false, e && e.stack ? e.stack : String(e));
}).then(() => {
  cp.spawn = realSpawn;
  cp.spawnSync = realSpawnSync;
  rmrf(tmp);
  console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
  process.exit(failed ? 1 : 0);
});
