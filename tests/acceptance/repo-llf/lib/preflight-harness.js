// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Frozen fixture for tests/acceptance/repo-llf/ (criteria C1, C2, C3 and the default-mode
// guards) — NOT a test: it lives in lib/ so tools/run-acceptance.sh, which runs only the
// top-level *.js, never executes it. Frozen with the tests that use it.
//
// Drives the REAL runner/preflight.js with no Docker:
//   * child_process.spawnSync is wrapped BEFORE any runner module is loaded, so the two
//     `docker` calls preflight makes (daemon reachable, image present) are answered here
//     and never executed. Everything else passes through to the real function. The other
//     child_process entry points throw if asked for docker, so a rewrite that reaches the
//     daemon another way fails loudly and cannot touch a real one.
//   * the two shell scripts are recording stand-ins under a temp repo root, run through
//     bash exactly as preflight runs the real ones. Each dumps, for six variables, whether
//     it is SET and to what — `${VAR+x}`, so absent and empty are told apart.
//   * Beads goes through the PIPELINE_BD_CMD seam to a .js recorder run by node itself.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const fwd = (p) => p.split(path.sep).join('/');

// ---- no real docker --------------------------------------------------------------------
const dockerCalls = [];
const isDocker = (cmd) => typeof cmd === 'string' && /(^|[\\/])docker(\.exe)?$/i.test(cmd.trim());
const startsDocker = (cmd) => typeof cmd === 'string' && /^\s*"?docker(\.exe)?"?(\s|$)/i.test(cmd);
const realSpawnSync = cp.spawnSync;
cp.spawnSync = function spawnSyncNoDocker(cmd, args) {
  if (isDocker(cmd)) {
    dockerCalls.push(Array.isArray(args) ? args.map(String) : []);
    return { pid: 0, status: 0, signal: null, stdout: 'ok', stderr: '', output: [null, 'ok', ''] };
  }
  return realSpawnSync.apply(this, arguments);
};
for (const name of ['spawn', 'exec', 'execSync', 'execFile', 'execFileSync']) {
  const real = cp[name];
  cp[name] = function noDocker(cmd) {
    if (isDocker(cmd) || startsDocker(cmd)) {
      dockerCalls.push([`<reached through child_process.${name}>`]);
      throw new Error(`harness: docker reached through child_process.${name}, which the test cannot answer`);
    }
    return real.apply(this, arguments);
  };
}

const preflight = require(path.join(ROOT, 'runner', 'preflight.js'));

const VARS = [
  'PIPELINE_NET', 'PIPELINE_PROXY', 'PIPELINE_PROXY_PORT',
  'PIPELINE_ENDPOINT_SCHEME', 'PIPELINE_ENDPOINT_HOST', 'PIPELINE_ENDPOINT_PORT',
];
const ENDPOINT_VARS = VARS.slice(3);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'accept-llf-preflight-'));
let seq = 0;

// A recording stand-in script. `exit` and `say` are written into the script itself, so
// nothing about it depends on what environment the runner chooses to pass.
function writeStandIn(file, record, { exit = 0, say = '' } = {}) {
  const lines = ['#!/bin/sh', '{', "  printf 'argv=%s\\n' \"$*\""];
  for (const v of VARS) {
    lines.push(`  if [ "\${${v}+x}" = x ]; then printf '${v}=set:[%s]\\n' "\${${v}}"; else printf '${v}=unset\\n'; fi`);
  }
  // Every PIPELINE_ENDPOINT_* name present, so "exactly the three" can be checked.
  lines.push("  printf 'names=%s\\n' \"$(env | sed -n 's/^\\(PIPELINE_ENDPOINT_[A-Za-z0-9_]*\\)=.*/\\1/p' | sort | tr '\\n' ' ')\"");
  lines.push(`} >> '${fwd(record)}'`);
  if (say) lines.push(`echo '${say}'`);
  lines.push(`exit ${exit}`, '');
  fs.writeFileSync(file, lines.join('\n'));
  fs.chmodSync(file, 0o755);
}

// What one invocation of a stand-in saw: { argv, names: [...], <VAR>: undefined | string }.
// `undefined` means UNSET; '' means set and empty.
function parseRecord(file) {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const calls = [];
  let cur = null;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (line.startsWith('argv=')) { cur = { argv: line.slice(5), names: [], set: {} }; calls.push(cur); continue; }
    if (!cur) continue;
    if (line.startsWith('names=')) { cur.names = line.slice(6).trim().split(/\s+/).filter(Boolean); continue; }
    const m = /^([A-Z_]+)=(unset|set:\[(.*)\])$/.exec(line);
    if (m) cur.set[m[1]] = m[2] === 'unset' ? undefined : m[3];
  }
  return calls;
}

// A fresh fake pipeline root with both stand-ins.
function makeRoot({ egressExit = 0, egressSay = '' } = {}) {
  seq += 1;
  const root = path.join(tmp, `fake root ${seq}`);
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  const netRecord = path.join(tmp, `net-${seq}.txt`);
  const egressRecord = path.join(tmp, `egress-${seq}.txt`);
  fs.writeFileSync(netRecord, '');
  fs.writeFileSync(egressRecord, '');
  writeStandIn(path.join(root, 'scripts', 'pipeline-net.sh'), netRecord);
  writeStandIn(path.join(root, 'scripts', 'egress-check.sh'), egressRecord, { exit: egressExit, say: egressSay });
  return {
    root,
    target: path.join(tmp, `target-${seq}`),
    net: () => parseRecord(netRecord),
    egress: () => parseRecord(egressRecord),
    reset: () => { fs.writeFileSync(netRecord, ''); fs.writeFileSync(egressRecord, ''); },
    lockFiles: () => {
      try { return fs.readdirSync(path.join(root, 'runs', 'locks')).filter((f) => f.endsWith('.lock')); } catch { return []; }
    },
  };
}

function makeCfg(target, endpointUrl) {
  const cfg = {
    targetRepoPath: target,
    image: 'fixture-llf-image:local',
    network: 'fixture-llf-net',
    proxyName: 'fixture-llf-proxy',
    proxyPort: 3128,
    proxyUrl: 'http://fixture-llf-proxy:3128',
  };
  if (endpointUrl) {
    cfg.modelEndpoint = {
      url: endpointUrl, model: 'fixture-local-model',
      streamIdleTimeoutMs: 1800000, byteStreamIdleTimeoutMs: 1800000,
    };
  }
  return cfg;
}

function fakeLog() {
  const lines = [];
  return { runId: 'run-fixture-llf', lines, info: (t, m) => lines.push(String(m)), error: (t, m) => lines.push(String(m)) };
}

// ---- Beads recorder (PIPELINE_BD_CMD) ----------------------------------------------------
// node is the command; the recorder is preloaded through NODE_OPTIONS and stands aside
// unless this node process really is a bd call (a bd subcommand, not a .js file, in argv[1]).
const bdRecord = path.join(tmp, 'bd-calls.txt');
const bdStub = path.join(tmp, 'bd-stub.js');
function installBdRecorder() {
  fs.writeFileSync(bdRecord, '');
  fs.writeFileSync(bdStub, [
    "'use strict';",
    '(function () {',
    "  if (/\\.js$/i.test(String(process.argv[1] || ''))) return;",
    "  const sfs = require('fs');",
    // node resolves argv[1] to an absolute path; the bd subcommand is its last segment.
    "  const a = process.argv.slice(1).map((s, i) => (i === 0 ? String(s).replace(/\\\\/g, '/').split('/').pop() : String(s)));",
    `  sfs.appendFileSync(${JSON.stringify(fwd(bdRecord))}, JSON.stringify(a) + '\\n');`,
    "  sfs.writeSync(1, '[]');",
    '  process.exit(0);',
    '})();',
    '',
  ].join('\n'));
  process.env.PIPELINE_BD_CMD = process.execPath;
  process.env.NODE_OPTIONS = `--require "${fwd(bdStub)}"`;
}
function bdCalls() {
  let text = '';
  try { text = fs.readFileSync(bdRecord, 'utf8'); } catch { return []; }
  return text.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return [l]; } });
}
function resetBd() { fs.writeFileSync(bdRecord, ''); }

function cleanup() {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ }
}

module.exports = {
  preflight, dockerCalls, VARS, ENDPOINT_VARS,
  makeRoot, makeCfg, fakeLog, installBdRecorder, bdCalls, resetBd, cleanup,
};
