#!/usr/bin/env node
// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Frozen acceptance test — GUARDS for repo-1t1 (endpoint mode: the modelEndpoint config key
// and what the container receives; DESIGN.md 4.8 "Endpoint mode", 4.12, 6).
//
// Every check in this file asserts that DEFAULT MODE — a run config with no `modelEndpoint`
// — still behaves exactly as it did before the task. They are GREEN at the fork point by
// design, and stay green after a correct implementation. Expected values are literals: a
// guard that computed "before" by calling the code it guards would compare the code to
// itself.
//
// Criteria served:
//   C1 [guard]  the launch arguments for a fixed fixture equal a literal list.
//   C4 [guard]  (default-mode half) a config with no `modelEndpoint` loads without one.
//   C5 [guard]  (default-mode half) a missing subscription token refuses exactly as before,
//               before any Beads call; a present one is loaded and the run reaches preflight.
//
// No Docker, no bd, no model, no network. `child_process.spawn` is replaced by a recorder
// before runner/container.js is loaded, and the real `main()` is run only from a throwaway
// copy of `runner/` whose PATH holds nothing but node itself.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { PassThrough } = require('stream');
const cp = require('child_process');

// Nothing inherited may steer the fixture: not an outer task's seams, not a real credential.
for (const k of Object.keys(process.env)) {
  if (/^(PIPELINE_|GIT_|ANTHROPIC_|CLAUDE_)/i.test(k) || /^RUN_DIR$/i.test(k)) delete process.env[k];
}

const ROOT = path.resolve(__dirname, '..', '..', '..');
const SUB_TOKEN = 'fixture-subscription-token-not-real';
const MISSING_TOKEN_LINE = 'no CLAUDE_CODE_OAUTH_TOKEN (.env.pipeline or environment) — tasks cannot authenticate';

let failed = 0;
function check(label, ok, detail) {
  if (ok) console.log(`ok - ${label}`);
  else { failed += 1; console.log(`FAIL - ${label}${detail ? ` — ${detail}` : ''}`); }
}
const show = (v) => { try { return JSON.stringify(v); } catch { return String(v); } };
const fwd = (p) => p.split(path.sep).join('/');
const sameList = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length
  && a.every((v, i) => v === b[i]);
function rmrf(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* best effort */ }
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

// ---- the fixed fixture for C1 -------------------------------------------------------------
// Mount sources pass through runner/bd.js `toMountPath`. These two are POSIX paths with a
// multi-letter first segment and no backslash, which that function leaves untouched on every
// platform — so the expected list is a literal on Windows and Linux alike.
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

// ---- running the real main() safely (C5) --------------------------------------------------
// A throwaway root holding a copy of runner/ and nothing else: run.js computes its repo root
// from its own location, so `.env.pipeline`, `runs/` and the project lock all land in the
// copy, and with no `scripts/` beside it no network script can ever run. PATH is the node
// directory only, so `docker`, `bd` and `claude` do not resolve and preflight stops by
// itself at "Docker daemon not reachable".
function makeRunRoot(tag) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `accept-1t1-${tag}-`));
  fs.mkdirSync(path.join(root, 'runner'));
  for (const f of fs.readdirSync(path.join(ROOT, 'runner'))) {
    if (/\.js$/.test(f)) fs.copyFileSync(path.join(ROOT, 'runner', f), path.join(root, 'runner', f));
  }
  // The Beads recorder: preloaded into every node child, it stands aside unless the process
  // really is a bd call (a bd subcommand, never a .js script, in argv[1]).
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
function writeConfig(root, name, extra) {
  const file = path.join(root, name);
  fs.writeFileSync(file, JSON.stringify({
    targetRepoPath: fwd(path.join(root, 'no-such-target-repo')),
    targetRepoRemote: 'https://example.invalid/fixture/target.git',
    image: 'fixture-no-such-image:test',
    ...extra,
  }, null, 2));
  return file;
}
function runMain(root, configFile, runId) {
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
    timedOut,
    spawnError: r.error && !timedOut ? r.error.message : '',
    out: `${r.stdout || ''}\n${r.stderr || ''}\n${runLog}`,
    bdCalls,
  };
}
// The recorder is only evidence if it records. Prove it once, with the same environment.
function recorderWorks(root) {
  const recordFile = path.join(root, 'bd-calls-selftest.log');
  realSpawnSync.call(cp, process.execPath, ['list', '--status', 'in_progress'],
    { cwd: root, encoding: 'utf8', timeout: 60000, env: childEnv(root, recordFile) });
  try { return fs.readFileSync(recordFile, 'utf8').includes('in_progress'); } catch { return false; }
}

async function main() {
  // ---- C1: launch arguments, default mode ----
  let container = null;
  try { container = require(path.join(ROOT, 'runner', 'container.js')); } catch (e) {
    check('C1 [guard]: runner/container.js loads', false, e.message);
  }
  if (container) {
    let args = null;
    try { args = container.buildArgs(DEFAULT_CFG, DEFAULT_OPTS); } catch (e) {
      check('C1 [guard]: buildArgs runs for the default-mode fixture', false, e.message);
    }
    if (args) {
      check('C1 [guard]: with no modelEndpoint the launch arguments equal the literal expected list',
        sameList(args, EXPECTED_DEFAULT_ARGS), `got ${show(args)}`);
    }

    // The same fixture through runTask: what is actually spawned, and with what environment.
    const taskDir = fs.mkdtempSync(path.join(os.tmpdir(), 'accept-1t1-guard-task-'));
    const lines = [];
    const log = { runId: 'fixture-run', info: (t, m) => lines.push(String(m)), error: (t, m) => lines.push(String(m)) };
    spawned.length = 0;
    let ran = false;
    try {
      await Promise.race([
        container.runTask(DEFAULT_CFG, { ...DEFAULT_OPTS, taskDir, wallClockMinutes: 1 }, log, 'fixture-run/app-123'),
        new Promise((resolve, reject) => setTimeout(() => reject(new Error('runTask did not settle in 15s')), 15000).unref()),
      ]);
      ran = true;
    } catch (e) {
      check('C1 [guard]: runTask settles for the default-mode fixture', false, e.message);
    }
    if (ran) {
      const launch = spawned.find((s) => s.cmd === 'docker' && Array.isArray(s.args) && s.args[0] === 'run');
      check('C1 [guard]: default mode spawns exactly one `docker run`',
        spawned.length === 1 && Boolean(launch), `spawned ${show(spawned.map((s) => [s.cmd, (s.args || [])[0]]))}`);
      const env = (launch && launch.opts && launch.opts.env) || {};
      check('C1 [guard]: default mode spawns with the same literal argument list',
        Boolean(launch) && sameList(launch.args, EXPECTED_DEFAULT_ARGS), launch ? `got ${show(launch.args)}` : 'no launch');
      check('C1 [guard]: default mode places the subscription token in the spawn environment',
        env.CLAUDE_CODE_OAUTH_TOKEN === SUB_TOKEN);
      check('C1 [guard]: default mode places no ANTHROPIC_API_KEY or ANTHROPIC_BASE_URL in the spawn environment',
        !env.ANTHROPIC_API_KEY && !env.ANTHROPIC_BASE_URL);
      check('C1 [guard]: default mode keeps MSYS_NO_PATHCONV=1 in the spawn environment',
        env.MSYS_NO_PATHCONV === '1');
      check('C1 [guard]: the token value appears in no launch argument and no logged line',
        Boolean(launch) && !launch.args.some((a) => String(a).includes(SUB_TOKEN))
          && !lines.some((l) => l.includes(SUB_TOKEN)));
    }
    rmrf(taskDir);
  }

  // ---- C4 (default-mode half): no modelEndpoint in, none out ----
  const cfgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'accept-1t1-guard-cfg-'));
  try {
    const { loadConfig } = require(path.join(ROOT, 'runner', 'config.js'));
    const file = writeConfig(cfgDir, 'run.config.fixture-default.json', {});
    const cfg = loadConfig(file);
    check('C4 [guard]: a config with no modelEndpoint loads with cfg.modelEndpoint === undefined',
      cfg.modelEndpoint === undefined, `got ${show(cfg.modelEndpoint)}`);
    check('C4 [guard]: that config still defaults model to "opus" and derives its own network and proxy',
      cfg.model === 'opus' && cfg.network === 'fixture-default-net'
        && cfg.proxyUrl === 'http://fixture-default-proxy:3128',
      show([cfg.model, cfg.network, cfg.proxyUrl]));
  } catch (e) {
    check('C4 [guard]: a config with no modelEndpoint loads', false, e.message);
  }
  rmrf(cfgDir);

  // ---- C5 (default-mode half): the subscription-token gate is what it was ----
  const root = makeRunRoot('guard-run');
  try {
    check('C5 [guard]: harness — the Beads recorder records a call when one is made', recorderWorks(root));
    const config = writeConfig(root, 'run.config.fixture-default.json', {});

    // (c1) no token anywhere.
    const noTok = runMain(root, config, 'fixture-default-no-token');
    if (noTok.timedOut || noTok.spawnError) {
      check('C5 [guard]: default mode with no token — the run finished within 60s', false,
        noTok.timedOut ? 'timed out' : noTok.spawnError);
    } else {
      check('C5 [guard]: default mode with no token exits 2', noTok.status === 2, `exit ${noTok.status}`);
      check('C5 [guard]: default mode with no token prints the missing-token line verbatim',
        noTok.out.includes(MISSING_TOKEN_LINE));
      check('C5 [guard]: default mode with no token never reaches preflight', !/PREFLIGHT|project lock/.test(noTok.out));
      check('C5 [guard]: default mode with no token makes no Beads call', noTok.bdCalls.trim() === '',
        `recorded ${show(noTok.bdCalls)}`);
    }

    // (c2) the token planted in .env.pipeline: loaded, and the run reaches preflight.
    fs.writeFileSync(path.join(root, '.env.pipeline'), `CLAUDE_CODE_OAUTH_TOKEN=${SUB_TOKEN}\n`);
    const withTok = runMain(root, config, 'fixture-default-with-token');
    if (withTok.timedOut || withTok.spawnError) {
      check('C5 [guard]: default mode with a token — the run finished within 60s', false,
        withTok.timedOut ? 'timed out' : withTok.spawnError);
    } else {
      check('C5 [guard]: default mode with a token logs "subscription token loaded"',
        withTok.out.includes('subscription token loaded'));
      check('C5 [guard]: default mode with a token reaches preflight (PREFLIGHT FAILED — no Docker here) and exits 1',
        withTok.out.includes('PREFLIGHT FAILED') && withTok.status === 1, `exit ${withTok.status}`);
      check('C5 [guard]: default mode with a token does not print the missing-token line',
        !withTok.out.includes(MISSING_TOKEN_LINE));
      check('C5 [guard]: the token value appears in no output and no run.log line',
        !withTok.out.includes(SUB_TOKEN));
    }
  } catch (e) {
    check('C5 [guard]: the default-mode run fixture could be driven', false, e.message);
  }
  rmrf(root);
}

main().catch((e) => {
  check('guard file ran to completion', false, e && e.message ? e.message : String(e));
}).then(() => {
  cp.spawn = realSpawn;
  cp.spawnSync = realSpawnSync;
  console.log(failed ? `\n${failed} check(s) failed` : '\nall guard checks passed');
  process.exit(failed ? 1 : 0);
});
