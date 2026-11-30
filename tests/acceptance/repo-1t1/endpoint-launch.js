#!/usr/bin/env node
// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Frozen acceptance test — repo-1t1, criteria 2 and 3: what the container launch receives in
// endpoint mode (DESIGN.md 4.8 "Endpoint mode", 4.12, 6 "Auth").
//
// The config is a real file loaded through the REAL `loadConfig`; the launch is the REAL
// `buildArgs` / `runTask` in runner/container.js. No Docker runs: `child_process.spawn` is
// replaced, before runner/container.js is loaded, by a recorder that captures the command,
// its arguments and its options and hands back a child that closes with code 0.
//
// A subscription token is planted in this process's environment BEFORE the launch module is
// loaded (it snapshots the environment when required), so "the token is not passed" is
// tested against a run in which a token really was there to leak.
//
// Criteria served:
//   C2  the endpoint-mode launch arguments.
//   C3  the environment the launch is spawned with, `loadEndpointKey`, and that the key's
//       value appears in no argument and no logged line.
//
// RED at the fork point: the launch names the subscription token and passes none of the
// endpoint settings, and `loadEndpointKey` does not exist.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { PassThrough } = require('stream');
const cp = require('child_process');

for (const k of Object.keys(process.env)) {
  if (/^(PIPELINE_|GIT_|ANTHROPIC_|CLAUDE_)/i.test(k) || /^RUN_DIR$/i.test(k)) delete process.env[k];
}

const ROOT = path.resolve(__dirname, '..', '..', '..');
const KEY = 'fixture-endpoint-key-not-real';
const KEY_FROM_ENV = 'fixture-endpoint-key-from-env-not-real';
const SUB_TOKEN = 'fixture-subscription-token-not-real';
// Planted before runner/container.js is required — see the header.
process.env.CLAUDE_CODE_OAUTH_TOKEN = SUB_TOKEN;

let failed = 0;
function check(label, ok, detail) {
  if (ok) console.log(`ok - ${label}`);
  else { failed += 1; console.log(`FAIL - ${label}${detail ? ` — ${detail}` : ''}`); }
}
const show = (v) => { try { return JSON.stringify(v); } catch { return String(v); } };
function rmrf(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* best effort */ }
}

// ---- the spawn recorder ---------------------------------------------------------------------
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

// ---- console capture: anything config load or key load prints is a logged line --------------
const printed = [];
const realConsole = { log: console.log, error: console.error, warn: console.warn };
const grab = (...a) => { printed.push(a.map((x) => (typeof x === 'string' ? x : show(x))).join(' ')); };
function captureOn() { console.log = grab; console.error = grab; console.warn = grab; }
function captureOff() { console.log = realConsole.log; console.error = realConsole.error; console.warn = realConsole.warn; }
function capturing(fn) {
  captureOn();
  try { return fn(); } finally { captureOff(); }
}

// Is `value` passed as its own `-e <value>` pair?
function hasEnvPair(args, value) {
  for (let i = 1; i < args.length; i++) if (args[i] === value && args[i - 1] === '-e') return true;
  return false;
}
function hasPair(args, flag, value) {
  for (let i = 1; i < args.length; i++) if (args[i] === value && args[i - 1] === flag) return true;
  return false;
}

const FORK = '0123456789abcdef0123456789abcdef01234567';
const OPTS = {
  containerName: 'task-app-123-fixture-run-1',
  workspaceDir: '/srv/fixture/workspace',     // POSIX, multi-letter first segment: toMountPath leaves it alone
  pipelineDir: '/srv/fixture/pipeline',
  issueId: 'app-123',
  token: KEY,                                 // endpoint mode: the run's ONE credential is the key
  forkPoint: FORK,
};

// Everything the launch arguments carry in endpoint mode. Shared by the buildArgs check (C2)
// and the check on what was really spawned (C3), so the two cannot drift.
function checkEndpointArgs(c, args, where) {
  const strs = args.map(String);
  check(`${c}: ${where} — ANTHROPIC_BASE_URL is the endpoint URL`,
    hasEnvPair(args, 'ANTHROPIC_BASE_URL=http://192.168.50.10:8080'), show(strs.filter((a) => /ANTHROPIC_BASE_URL/.test(a))));
  check(`${c}: ${where} — CLAUDE_STREAM_IDLE_TIMEOUT_MS is modelEndpoint.streamIdleTimeoutMs (600000)`,
    hasEnvPair(args, 'CLAUDE_STREAM_IDLE_TIMEOUT_MS=600000'), show(strs.filter((a) => /CLAUDE_STREAM_IDLE/.test(a))));
  check(`${c}: ${where} — CLAUDE_BYTE_STREAM_IDLE_TIMEOUT_MS is modelEndpoint.byteStreamIdleTimeoutMs (700000)`,
    hasEnvPair(args, 'CLAUDE_BYTE_STREAM_IDLE_TIMEOUT_MS=700000'), show(strs.filter((a) => /CLAUDE_BYTE_STREAM/.test(a))));
  check(`${c}: ${where} — CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 is passed`,
    hasEnvPair(args, 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1'));
  const models = strs.filter((a) => a.startsWith('PIPELINE_MODEL='));
  check(`${c}: ${where} — PIPELINE_MODEL is modelEndpoint.model, passed exactly once`,
    hasEnvPair(args, 'PIPELINE_MODEL=fixture-local-model') && models.length === 1, show(models));
  check(`${c}: ${where} — the top-level model key is not passed`,
    !strs.some((a) => a.includes('fixture-top-level-model')), show(models));
  check(`${c}: ${where} — ANTHROPIC_API_KEY is passed by name, with no value`,
    hasEnvPair(args, 'ANTHROPIC_API_KEY') && !strs.some((a) => a.startsWith('ANTHROPIC_API_KEY=')),
    show(strs.filter((a) => /ANTHROPIC_API_KEY/.test(a))));
  check(`${c}: ${where} — no argument names the subscription token (CLAUDE_CODE_OAUTH_TOKEN)`,
    !strs.some((a) => a.includes('CLAUDE_CODE_OAUTH_TOKEN')));
  check(`${c}: ${where} — the key's value appears in no argument`, !strs.some((a) => a.includes(KEY)));
  check(`${c}: ${where} — the subscription token's value appears in no argument`, !strs.some((a) => a.includes(SUB_TOKEN)));

  // What the launch carried before the task is all still there.
  const still = [
    ['--name', 'task-app-123-fixture-run-1'],
    ['--network', 'fixture-endpoint-net'],
    ['-v', '/srv/fixture/workspace:/workspace'],
    ['-v', '/srv/fixture/pipeline:/pipeline:ro'],
    ['-w', '/workspace'],
    ['-e', 'ISSUE_ID=app-123'],
    ['-e', 'WORKSPACE=/workspace'],
    ['-e', 'PIPELINE_DIR=/pipeline'],
    ['-e', 'HTTPS_PROXY=http://fixture-endpoint-proxy:3128'],
    ['-e', 'HTTP_PROXY=http://fixture-endpoint-proxy:3128'],
    ['-e', 'PIPELINE_FORK_POINT=0123456789abcdef0123456789abcdef01234567'],
    ['-e', 'PIPELINE_MAX_ATTEMPTS=3'],
  ];
  const missing = still.filter(([flag, value]) => !hasPair(args, flag, value)).map((p) => p.join(' '));
  check(`${c}: ${where} — network, both mounts, working dir, issue id, proxy variables, fork point and attempt cap are still passed`,
    missing.length === 0, `missing: ${show(missing)}`);
  check(`${c}: ${where} — the arguments still start "run --rm" and end with the image and the entrypoint`,
    strs[0] === 'run' && strs[1] === '--rm'
      && show(strs.slice(-3)) === show(['fixture-image:local', 'bash', '/pipeline/entrypoint.sh']),
    show([strs.slice(0, 2), strs.slice(-3)]));
  // An option placed after the image name is handed to the entrypoint, not to docker.
  const imageAt = strs.indexOf('fixture-image:local');
  const late = ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL=http://192.168.50.10:8080', 'PIPELINE_MODEL=fixture-local-model']
    .filter((v) => strs.indexOf(v) > imageAt);
  check(`${c}: ${where} — every endpoint setting is placed before the image name`, imageAt > 0 && late.length === 0, show(late));
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'accept-1t1-launch-'));
  try {
    let config = null;
    try { config = require(path.join(ROOT, 'runner', 'config.js')); } catch (e) {
      check('C2: runner/config.js loads', false, e.message);
    }
    let container = null;
    try { container = require(path.join(ROOT, 'runner', 'container.js')); } catch (e) {
      check('C2: runner/container.js loads', false, e.message);
    }

    // ---- the endpoint-mode config, through the real loader ----
    const cfgFile = path.join(tmp, 'run.config.fixture-endpoint.json');
    fs.writeFileSync(cfgFile, JSON.stringify({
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
    let cfg = null;
    if (config) {
      try { cfg = capturing(() => config.loadConfig(cfgFile)); } catch (e) {
        check('C2: the endpoint-mode fixture config loads', false, e.message);
      }
    }

    // ---- C3: loadEndpointKey, the twin of loadToken ----
    if (config && typeof config.loadEndpointKey !== 'function') {
      check('C3: runner/config.js exports loadEndpointKey(repoRoot)', false, `exports: ${show(Object.keys(config))}`);
    } else if (config) {
      const keyOf = (root) => { try { return capturing(() => config.loadEndpointKey(root)); } catch (e) { return `threw: ${e.message}`; } };
      // A CRLF file with the subscription token ahead of the key: the working copy on the
      // reference host is CRLF, and returning the wrong line's value is the plausible bug.
      const withFile = path.join(tmp, 'root-with-file');
      fs.mkdirSync(withFile);
      fs.writeFileSync(path.join(withFile, '.env.pipeline'),
        `CLAUDE_CODE_OAUTH_TOKEN=${SUB_TOKEN}\r\nPIPELINE_ENDPOINT_KEY=${KEY}\r\n`);
      check('C3: loadEndpointKey reads PIPELINE_ENDPOINT_KEY from .env.pipeline (CRLF file, token line beside it)',
        keyOf(withFile) === KEY);

      const tokenOnly = path.join(tmp, 'root-token-only');
      fs.mkdirSync(tokenOnly);
      fs.writeFileSync(path.join(tokenOnly, '.env.pipeline'), `CLAUDE_CODE_OAUTH_TOKEN=${SUB_TOKEN}\n`);
      const noFile = path.join(tmp, 'root-no-file');
      fs.mkdirSync(noFile);

      check('C3: loadEndpointKey returns an empty string when neither the file nor the environment holds a key',
        keyOf(noFile) === '' && keyOf(tokenOnly) === '', show([keyOf(noFile) === '', keyOf(tokenOnly) === '']));

      process.env.PIPELINE_ENDPOINT_KEY = KEY_FROM_ENV;
      check('C3: loadEndpointKey falls back to the environment when .env.pipeline is absent',
        keyOf(noFile) === KEY_FROM_ENV);
      check('C3: loadEndpointKey falls back to the environment when .env.pipeline holds no key line',
        keyOf(tokenOnly) === KEY_FROM_ENV);
      check('C3: loadEndpointKey prefers .env.pipeline over the environment, as loadToken does',
        keyOf(withFile) === KEY);
      delete process.env.PIPELINE_ENDPOINT_KEY;
    }

    // ---- C2: the launch arguments ----
    let args = null;
    if (cfg && container) {
      try { args = container.buildArgs(cfg, OPTS); } catch (e) {
        check('C2: buildArgs runs for the endpoint-mode fixture', false, e.message);
      }
    }
    if (Array.isArray(args)) checkEndpointArgs('C2', args, 'buildArgs');
    else if (cfg && container) check('C2: buildArgs returns an argument list', false, show(args));

    // A second config that leaves the top-level model to its default: "opus" must not be
    // what the container is asked for either.
    if (config && container) {
      const cfgFile2 = path.join(tmp, 'run.config.fixture-endpoint-two.json');
      fs.writeFileSync(cfgFile2, JSON.stringify({
        targetRepoPath: '/srv/fixture/target',
        targetRepoRemote: 'https://example.invalid/fixture/target.git',
        image: 'fixture-image:local',
        modelEndpoint: { url: 'https://models.example.test:8443', model: 'fixture-local-model' },
      }, null, 2));
      try {
        const cfg2 = capturing(() => config.loadConfig(cfgFile2));
        const a2 = container.buildArgs(cfg2, OPTS).map(String);
        check('C2: with the top-level model defaulted and both timeouts omitted — PIPELINE_MODEL is still modelEndpoint.model only, and both timeouts are passed as 1800000',
          hasEnvPair(a2, 'PIPELINE_MODEL=fixture-local-model')
            && a2.filter((a) => a.startsWith('PIPELINE_MODEL=')).length === 1
            && hasEnvPair(a2, 'ANTHROPIC_BASE_URL=https://models.example.test:8443')
            && hasEnvPair(a2, 'CLAUDE_STREAM_IDLE_TIMEOUT_MS=1800000')
            && hasEnvPair(a2, 'CLAUDE_BYTE_STREAM_IDLE_TIMEOUT_MS=1800000'),
          show(a2.filter((a) => /PIPELINE_MODEL|ANTHROPIC_BASE_URL|IDLE_TIMEOUT/.test(a))));
      } catch (e) {
        check('C2: the second endpoint-mode fixture config loads and builds', false, e.message);
      }
    }

    // ---- C3: what is really spawned ----
    if (cfg && container) {
      const taskDir = path.join(tmp, 'task');
      fs.mkdirSync(taskDir);
      const lines = [];
      const log = { runId: 'fixture-run', info: (t, m) => lines.push(`${t} ${m}`), error: (t, m) => lines.push(`${t} ${m}`) };
      spawned.length = 0;
      let ran = false;
      // Captured until the launch settles, not only while it is being started.
      captureOn();
      let settleError = null;
      try {
        await Promise.race([
          Promise.resolve().then(() => container.runTask(cfg, { ...OPTS, taskDir, wallClockMinutes: 1 }, log, 'fixture-run/app-123')),
          new Promise((resolve, reject) => setTimeout(() => reject(new Error('runTask did not settle in 15s')), 15000).unref()),
        ]);
        ran = true;
      } catch (e) { settleError = e; } finally { captureOff(); }
      if (settleError) {
        const e = settleError;
        check('C3: runTask settles for the endpoint-mode fixture', false, e.message);
      }
      if (ran) {
        const launch = spawned.find((s) => s.cmd === 'docker' && Array.isArray(s.args) && s.args[0] === 'run');
        check('C3: endpoint mode spawns exactly one `docker run`', spawned.length === 1 && Boolean(launch),
          `spawned ${show(spawned.map((s) => [s.cmd, (s.args || [])[0]]))}`);
        const env = (launch && launch.opts && launch.opts.env) || null;
        check('C3: the launch is spawned with an explicit environment', Boolean(env));
        const e = env || {};
        check('C3: the spawn environment holds the key\'s value under ANTHROPIC_API_KEY', e.ANTHROPIC_API_KEY === KEY);
        check('C3: the spawn environment holds no subscription token under CLAUDE_CODE_OAUTH_TOKEN',
          Boolean(env) && !e.CLAUDE_CODE_OAUTH_TOKEN);
        const leaked = Object.keys(e).filter((k) => String(e[k]).includes(SUB_TOKEN));
        check('C3: no value in the spawn environment is the planted subscription token',
          Boolean(env) && leaked.length === 0, `under: ${show(leaked)}`);
        const keyHomes = Object.keys(e).filter((k) => String(e[k]).includes(KEY));
        check('C3: the key\'s value sits under ANTHROPIC_API_KEY and under no other name',
          show(keyHomes) === show(['ANTHROPIC_API_KEY']), `under: ${show(keyHomes)}`);
        check('C3: the spawn environment still carries MSYS_NO_PATHCONV=1', e.MSYS_NO_PATHCONV === '1');
        if (launch) checkEndpointArgs('C3', launch.args, 'spawned');
        check('C3: the launch logged at least one line (so "no logged line holds the key" is not vacuous)', lines.length > 0);
        check('C3: the key\'s value appears in no line logged by the launch', !lines.some((l) => l.includes(KEY)));
      }
    }

    check('C3: the key\'s value appears in nothing printed by config load, key load or launch',
      !printed.some((l) => l.includes(KEY) || l.includes(KEY_FROM_ENV)), show(printed.filter((l) => l.includes('fixture-endpoint-key'))));
  } finally {
    rmrf(tmp);
  }
}

main().catch((e) => {
  check('the launch checks ran to completion', false, e && e.message ? e.message : String(e));
}).then(() => {
  cp.spawn = realSpawn;
  cp.spawnSync = realSpawnSync;
  console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
  process.exit(failed ? 1 : 0);
});
