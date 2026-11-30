#!/usr/bin/env node
// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Frozen acceptance test — repo-1t1, criterion 5: the run's credential gate in endpoint mode
// (DESIGN.md 6 "Auth": the one credential is the endpoint's key; a missing key refuses the
// run by name before any Beads call).
//
// Runs the REAL `main()` of runner/run.js as a child process, safely:
//   - from a throwaway root holding a copy of `runner/` and nothing else. run.js computes
//     its repo root from its own location, so `.env.pipeline`, `runs/` and the project lock
//     all land in the copy; with no `scripts/` beside it no network script can ever run;
//   - with PATH set to the node directory only, so `docker`, `bd` and `claude` do not
//     resolve and preflight stops by itself at "Docker daemon not reachable";
//   - with every credential and seam variable stripped from the inherited environment;
//   - with Beads replaced by a recorder (PIPELINE_BD_CMD), so "before any Beads call" is
//     "the recorder's file is empty" — and the recorder is first proven to record.
//
// Criteria served: C5 (the endpoint-mode half; the default-mode half is a guard and lives in
// guard-default-mode.js).
//
// RED at the fork point: the run demands the subscription token whatever the config says, so
// a key-only run is refused for a missing token and a token-only run sails past the gate.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

for (const k of Object.keys(process.env)) {
  if (/^(PIPELINE_|GIT_|ANTHROPIC_|CLAUDE_)/i.test(k) || /^RUN_DIR$/i.test(k)) delete process.env[k];
}

const ROOT = path.resolve(__dirname, '..', '..', '..');
const KEY = 'fixture-endpoint-key-not-real';
const SUB_TOKEN = 'fixture-subscription-token-not-real';
const MISSING_TOKEN_LINE = 'no CLAUDE_CODE_OAUTH_TOKEN (.env.pipeline or environment) — tasks cannot authenticate';

let failed = 0;
function check(label, ok, detail) {
  if (ok) console.log(`ok - ${label}`);
  else { failed += 1; console.log(`FAIL - ${label}${detail ? ` — ${detail}` : ''}`); }
}
const show = (v) => { try { return JSON.stringify(v); } catch { return String(v); } };
const fwd = (p) => p.split(path.sep).join('/');
// Failure detail only. The throwaway roots are cut out so no host path reaches a verifier log.
const roots = [];
const tail = (s) => roots.reduce((t, r) => t.split(r).join('<root>').split(fwd(r)).join('<root>'), String(s))
  .trim().split(/\r?\n/).slice(-4).join(' | ');
function rmrf(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* best effort */ }
}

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
function writeEndpointConfig(root) {
  const file = path.join(root, 'run.config.fixture-endpoint-gate.json');
  fs.writeFileSync(file, JSON.stringify({
    targetRepoPath: fwd(path.join(root, 'no-such-target-repo')),
    targetRepoRemote: 'https://example.invalid/fixture/target.git',
    image: 'fixture-no-such-image:test',
    modelEndpoint: { url: 'http://192.168.50.10:8080', model: 'fixture-local-model' },
  }, null, 2));
  return file;
}
function runMain(root, configFile, runId) {
  const recordFile = path.join(root, `bd-calls-${runId}.log`);
  const r = spawnSync(process.execPath, [path.join(root, 'runner', 'run.js'), '--config', configFile], {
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
function recorderWorks(root) {
  const recordFile = path.join(root, 'bd-calls-selftest.log');
  spawnSync(process.execPath, ['list', '--status', 'in_progress'],
    { cwd: root, encoding: 'utf8', timeout: 60000, env: childEnv(root, recordFile) });
  try { return fs.readFileSync(recordFile, 'utf8').includes('in_progress'); } catch { return false; }
}

function main() {
  // ---- (a) endpoint mode, the key present, NO subscription token anywhere ----
  const rootA = makeRunRoot('gate-key');
  roots.push(rootA);
  try {
    check('C5: harness — the Beads recorder records a call when one is made', recorderWorks(rootA));
    const config = writeEndpointConfig(rootA);
    fs.writeFileSync(path.join(rootA, '.env.pipeline'), `PIPELINE_ENDPOINT_KEY=${KEY}\n`);
    const r = runMain(rootA, config, 'fixture-endpoint-key-only');
    if (r.timedOut || r.spawnError) {
      check('C5: endpoint mode with the key and no token — the run finished within 60s', false,
        r.timedOut ? 'timed out' : r.spawnError);
    } else {
      check('C5: endpoint mode with the key and no subscription token gets past the credential gate (reaches PREFLIGHT FAILED — no Docker here)',
        r.out.includes('PREFLIGHT FAILED'), `exit ${r.status}; last lines: ${tail(r.out)}`);
      check('C5: endpoint mode with the key does not print the missing-token line',
        !r.out.includes(MISSING_TOKEN_LINE) && !/no CLAUDE_CODE_OAUTH_TOKEN/.test(r.out));
      check('C5: endpoint mode with the key does not claim a subscription token was loaded',
        !r.out.includes('subscription token loaded'));
      check('C5: endpoint mode with the key exits 1 (the preflight abort), not 2 (the credential refusal)',
        r.status === 1, `exit ${r.status}`);
      check('C5: the key\'s value appears nowhere in stdout, stderr or run.log', !r.out.includes(KEY));
    }
  } catch (e) {
    check('C5: the key-only run fixture could be driven', false, e.message);
  }
  rmrf(rootA);

  // ---- (b) endpoint mode, NO key anywhere, a subscription token present ----
  // The token is planted so that "refuses when the key is missing" cannot be satisfied by a
  // gate that still accepts whichever credential it happens to find.
  const rootB = makeRunRoot('gate-nokey');
  roots.push(rootB);
  try {
    const config = writeEndpointConfig(rootB);
    fs.writeFileSync(path.join(rootB, '.env.pipeline'), `CLAUDE_CODE_OAUTH_TOKEN=${SUB_TOKEN}\n`);
    const r = runMain(rootB, config, 'fixture-endpoint-no-key');
    if (r.timedOut || r.spawnError) {
      check('C5: endpoint mode with no key — the run finished within 60s', false,
        r.timedOut ? 'timed out' : r.spawnError);
    } else {
      check('C5: endpoint mode with no key refuses the run (non-zero exit)',
        typeof r.status === 'number' && r.status !== 0, `exit ${r.status}`);
      check('C5: endpoint mode with no key names PIPELINE_ENDPOINT_KEY in the refusal',
        r.out.includes('PIPELINE_ENDPOINT_KEY'), `last lines: ${tail(r.out)}`);
      check('C5: endpoint mode with no key refuses BEFORE preflight (no project lock, no PREFLIGHT line)',
        !/PREFLIGHT|project lock/.test(r.out), `last lines: ${tail(r.out)}`);
      check('C5: endpoint mode with no key makes no Beads call', r.bdCalls.trim() === '', `recorded ${show(r.bdCalls)}`);
      check('C5: endpoint mode with no key does not fall back to the subscription token',
        !r.out.includes('subscription token loaded'));
      check('C5: the subscription token\'s value appears nowhere in stdout, stderr or run.log', !r.out.includes(SUB_TOKEN));
    }
  } catch (e) {
    check('C5: the no-key run fixture could be driven', false, e.message);
  }
  rmrf(rootB);
}

try { main(); } catch (e) {
  check('C5: the run-gate checks ran to completion', false, e && e.message ? e.message : String(e));
}
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
