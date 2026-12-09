// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Frozen acceptance test — repo-13o: a held-back run with no verdict, and cleanup
// (DESIGN.md 3.1 "Held-back tests" and 4.4 "Held-back tests are run by the host",
// change-log row `held-back-tests`). Builds on repo-gvm, whose test is frozen beside this one.
//
// Drives the real runHeldBack() from runner/heldback.js. Docker-free and network-free:
// throwaway git repositories in the system temp folder, and Docker replaced by a recording
// stub through the PIPELINE_DOCKER_CMD seam (two quoted words: the Node program and a script).
// The stub's `run` call logs its arguments and both `-v` host folders, then records its own
// process id under the `--name` value. Unless a fixture says otherwise, the stub's `kill` call
// waits for that record and then really ends that process.
//
//   A1  no verdict before the container: ref-unreadable, fetch-failed, no-tests,
//       config-unreadable, checkout-failed, each with exactly its keys and no `run` call
//   A2  the container did not start: Docker exits 125, 126 and 127; and, on Linux only, no
//       `docker` program at all (on Windows that part prints a NOTE line and is skipped)
//   A3  the time cap: the exported constant, `docker kill <name>` at the cap, `timeout`
//       whatever the killed process reports, no waiting for the `run` process, no kill under
//       the cap, and a clock that starts when the `run` command starts
//   A4  never throws and never rejects: an unexpected exception gives `internal`
//   A5  cleanup: both folders are gone when the promise resolves, the task workspace stays.
//       [guard] the last part of A5: the `pass`, `fail` and `absent` results still deep-equal
//       what repo-gvm defines (those checks carry "[guard]" in their names)
//   A6  the unit suite was extended and still runs (a wiring check; A1 to A5 are the proof
//       of behaviour)
//
// Not tested, as the spec marks: what `output` holds on a timeout (only its type and
// length), that the default cap is applied for 15 minutes, and a folder removal that fails.
// Elapsed time is never asserted.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..', '..');
let failed = 0;
function check(name, cond, detail) {
  console.log(`${cond ? 'ok' : 'FAIL'} - ${name}`);
  if (!cond) {
    failed = 1;
    if (detail !== undefined) console.log(`  # ${detail}`);
  }
}
function show(v) {
  let s;
  try { s = JSON.stringify(v); } catch { s = undefined; }
  s = s === undefined ? String(v) : s;
  return s.length > 700 ? `${s.slice(0, 700)}...` : s;
}
// Deep equality for the flat result objects of this task: same own keys, same values.
function same(a, b) {
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && a[k] === b[k]);
}
const fwd = (p) => p.replace(/\\/g, '/');
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
// Blocks this thread: used only inside the `cfg` getters of one A3 fixture.
function sleepSync(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }

// ---- isolate from whatever launched this (an outer task container sets these) -------------
const OUTER_ENV = { ...process.env };
for (const k of Object.keys(process.env)) {
  if (/^(GIT_|PIPELINE_)/i.test(k) || /^(RUN_DIR|NODE_TEST_CONTEXT)$/i.test(k)) delete process.env[k];
}
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'accept-13o-')));

const home = path.join(tmp, 'home');
fs.mkdirSync(home);
const globalCfg = path.join(tmp, 'gitconfig');
fs.writeFileSync(globalCfg, '[core]\n\tautocrlf = true\n');
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.GIT_CONFIG_GLOBAL = globalCfg;

// ---- the module under test: loaded BEFORE the two seams below are set ----------------------
let mod = null;
let runHeldBack = null;
let loadProblem = '';
try {
  mod = require(path.join(ROOT, 'runner', 'heldback.js'));
  if (mod && typeof mod.runHeldBack === 'function') runHeldBack = mod.runHeldBack;
  else loadProblem = 'runner/heldback.js does not export a function runHeldBack';
} catch (e) {
  mod = null;
  loadProblem = e && e.code === 'MODULE_NOT_FOUND' ? `module not found: ${String(e.message).split('\n')[0]}`
    : `loading threw: ${e && e.message}`;
}
check('runner/heldback.js exports runHeldBack', typeof runHeldBack === 'function', loadProblem);

// ---- the Docker stub ------------------------------------------------------------------------
// Runs as its own Node process. It reads control.json beside itself and appends one JSON line
// per invocation to calls.jsonl.
//   run   records its arguments and both `-v` host folders, THEN writes its own process id to
//         pids/<name>; writes control.stdout / control.stderr; with control.sleepMs it stays
//         alive that long (ending early, exit 0, if stop/<name> appears) and creates
//         control.endMarker as it ends by itself; exits control.exit.
//   kill  control.kill 'end' (the default): waits for pids/<name> (giving up after 20
//         seconds), really ends that process, and returns once it is gone.
//         'exit0': the same, but makes the run process exit 0 by creating stop/<name>.
//         'record': only records the call.
function stubMain() {
  const sfs = require('fs');
  const spath = require('path');
  const argv = process.argv.slice(2);
  let control = {};
  try { control = JSON.parse(sfs.readFileSync(spath.join(__dirname, 'control.json'), 'utf8')); } catch { /* defaults */ }
  const rec = { argv, env: {}, hosts: [] };
  for (const name of control.envNames || []) rec.env[name] = process.env[name] === undefined ? null : process.env[name];
  const pidFile = (name) => spath.join(__dirname, 'pids', encodeURIComponent(String(name)));
  const stopFile = (name) => spath.join(__dirname, 'stop', encodeURIComponent(String(name)));
  let name = null;
  if (argv[0] === 'run') {
    for (let i = 1; i < argv.length - 1; i++) {
      if (argv[i] === '--name' && name === null) name = argv[i + 1];
      if (argv[i] !== '-v') continue;
      const value = argv[i + 1];
      const bare = value.replace(/:r[ow]$/, '');
      const cut = bare.lastIndexOf(':');
      const host = cut > 0 ? bare.slice(0, cut) : bare;
      let existed = false;
      try { existed = sfs.statSync(host).isDirectory(); } catch { existed = false; }
      rec.hosts.push({ value, host, existed });
    }
  }
  sfs.appendFileSync(spath.join(__dirname, 'calls.jsonl'), `${JSON.stringify(rec)}\n`);

  if (argv[0] === 'run') {
    if (name !== null) {
      sfs.writeFileSync(`${pidFile(name)}.tmp`, String(process.pid));
      sfs.renameSync(`${pidFile(name)}.tmp`, pidFile(name));
    }
    if (control.stdout) process.stdout.write(control.stdout);
    if (control.stderr) process.stderr.write(control.stderr);
    if (control.sleepMs) {
      const until = Date.now() + control.sleepMs;
      const timer = setInterval(() => {
        if (name !== null && sfs.existsSync(stopFile(name))) {
          clearInterval(timer);
          process.exitCode = 0;
        } else if (Date.now() >= until) {
          clearInterval(timer);
          if (control.endMarker) sfs.writeFileSync(control.endMarker, 'ended by itself\n');
          process.exitCode = control.exit || 0;
        }
      }, 25);
      return;
    }
    // No process.exit(): the process ends by itself once both streams are flushed.
    process.exitCode = control.exit || 0;
    return;
  }

  if (argv[0] === 'kill') {
    const mode = control.kill || 'end';
    if (mode === 'record') return;
    const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return !!e && e.code === 'EPERM'; } };
    const giveUp = Date.now() + 20000;
    let pid = null;
    let goneBy = 0;
    let leaveAt = 0;
    const timer = setInterval(() => {
      if (pid === null) {
        if (sfs.existsSync(pidFile(argv[1]))) {
          pid = Number(sfs.readFileSync(pidFile(argv[1]), 'utf8'));
          if (mode === 'exit0') sfs.writeFileSync(stopFile(argv[1]), 'stop\n');
          else { try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } }
          goneBy = Date.now() + 5000;
        } else if (Date.now() > giveUp) {
          clearInterval(timer);
          process.exitCode = 1;
        }
        return;
      }
      // Stay a moment after the run process is gone, so its end is seen before this returns.
      if (!leaveAt) {
        if (!alive(pid) || Date.now() > goneBy) leaveAt = Date.now() + 400;
        return;
      }
      if (Date.now() >= leaveAt) { clearInterval(timer); process.exitCode = 0; }
    }, 25);
  }
}
const stubDir = path.join(tmp, 'stub');
const pidDir = path.join(stubDir, 'pids');
const stopDir = path.join(stubDir, 'stop');
fs.mkdirSync(pidDir, { recursive: true });
fs.mkdirSync(stopDir, { recursive: true });
const stubFile = path.join(stubDir, 'docker-stub.js');
const controlFile = path.join(stubDir, 'control.json');
const callsFile = path.join(stubDir, 'calls.jsonl');
fs.writeFileSync(stubFile, `'use strict';\n(${stubMain.toString()})();\n`);
fs.writeFileSync(callsFile, '');
function stubCalls() {
  return fs.readFileSync(callsFile, 'utf8').split('\n').filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return { argv: ['<unreadable record>'], env: {}, hosts: [] }; } });
}
const nameOf = (call) => { const i = call.argv.indexOf('--name'); return i > 0 && i + 1 < call.argv.length ? call.argv[i + 1] : null; };
function runPid(name) {
  try { return Number(fs.readFileSync(path.join(pidDir, encodeURIComponent(String(name))), 'utf8')); } catch { return null; }
}
const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return !!e && e.code === 'EPERM'; } };
// Ask a stub `run` process that is still sleeping to end (it polls for this file).
function releaseRun(name) {
  if (name === null) return;
  try { fs.writeFileSync(path.join(stopDir, encodeURIComponent(String(name))), 'stop\n'); } catch { /* best effort */ }
}

// ---- the two seams, set only now ------------------------------------------------------------
const wsRoot = path.join(tmp, 'workspaces');
fs.mkdirSync(wsRoot);
process.env.PIPELINE_WORKSPACE_ROOT = wsRoot;
const SEAM = `"${fwd(process.execPath)}" "${fwd(stubFile)}"`;
process.env.PIPELINE_DOCKER_CMD = SEAM;
const listRoot = () => { try { return fs.readdirSync(wsRoot).sort(); } catch { return ['<workspace root unreadable>']; } };

// Four credential variables that must not reach any Docker command, `kill` included.
const CREDS = ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'PIPELINE_ENDPOINT_KEY'];
CREDS.forEach((name, i) => { process.env[name] = `sentinel-${i}-not-a-secret.example.invalid`; });
const ENV_NAMES = [...CREDS, 'MSYS_NO_PATHCONV'];

// ---- fixture git helpers: explicit identity, no line-ending conversion ----------------------
const ID = ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
  '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false'];
function git(cwd, args, opts = {}) {
  return spawnSync('git', [...ID, ...args], { cwd, encoding: 'utf8', timeout: 60000, ...opts });
}
function must(cwd, args, opts) {
  const r = git(cwd, args, opts);
  if (r.status !== 0) throw new Error(`fixture: git ${args.join(' ')} failed: ${String(r.stderr || (r.error && r.error.message) || '').trim()}`);
  return String(r.stdout || '').trim();
}
const st = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 60000 });

// ---- fixture --------------------------------------------------------------------------------
const ISSUE = 'app-888';
const RUN_ID = 'run:fix/1';
const TRACE = 'run-fixture/app-888';
const IMAGE = 'fixture-image:local';
const BRANCH = 'task/app-888';
const GHOST = 'ghost-branch'; // a tag of this name exists in the workspace; no branch does
const REF = `refs/pipeline/heldback/${ISSUE}`;
const VERIFY = 'sh tools/fixture-verify.sh --label "two words" --note \'it costs $5\' && echo "$HOME done"';
const withCommand = (cmd) => `${JSON.stringify({ verifyCommand: cmd, defaultBranch: 'main', frozenPaths: [], dependencies: {} }, null, 2)}\n`;
const WITHOUT_COMMAND = `${JSON.stringify({ defaultBranch: 'main', frozenPaths: [], dependencies: {} }, null, 2)}\n`;
const WORK_TEXT = 'committed line one\ncommitted line two\n';
const HB_TEXT = 'console.log("held-back check HB-13o-CONTENT");\nprocess.exit(0);\n';

const remote = path.join(tmp, 'remote.git'); // the real remote: has the held-back ref
const remoteAbsent = path.join(tmp, 'remote-absent.git'); // no ref for app-888
const remoteNoTests = path.join(tmp, 'remote-no-tests.git'); // ref present, no file under tests/heldback/app-888/
const remoteBroken = path.join(tmp, 'remote-broken.git'); // ref listed, its root tree object deleted
const remoteMissing = path.join(tmp, 'no-such-remote.git'); // never created
const seed = path.join(tmp, 'seed');
const wsDir = path.join(wsRoot, 'pipeline-app-888-fixture');
const fork = { good: '', noFile: '', noKey: '', notJson: '', emptyString: '', notString: '' };
let hbCommit = '';
let hbNoTestsCommit = '';
let testedCommit = '';
let workBlobFile = '';
let fixtureOk = false;
let treeFileExisted = false;
let brokenStillListed = false;

// A parentless commit holding exactly `files` ({ 'a/b.js': 'text' }), unrelated to any branch.
function looseCommit(files, message) {
  const tree = {};
  for (const [p, text] of Object.entries(files)) {
    const parts = p.split('/');
    let node = tree;
    for (const dir of parts.slice(0, -1)) node = node[dir] = node[dir] || {};
    node[parts[parts.length - 1]] = text;
  }
  const build = (node) => must(seed, ['mktree'], {
    input: `${Object.entries(node).map(([name, v]) => (typeof v === 'string'
      ? `100644 blob ${must(seed, ['hash-object', '-w', '--stdin'], { input: v })}\t${name}`
      : `040000 tree ${build(v)}\t${name}`)).join('\n')}\n`,
  });
  return must(seed, ['commit-tree', build(tree), '-m', message]);
}
const looseObjectFile = (gitDir, sha) => path.join(gitDir, 'objects', sha.slice(0, 2), sha.slice(2));

try {
  for (const r of [remote, remoteAbsent, remoteNoTests, remoteBroken]) {
    must(tmp, ['init', '--quiet', '--bare', '-b', 'main', r]);
    // Pushed objects stay loose files, whatever their number.
    must(r, ['config', 'receive.unpackLimit', '100000']);
  }
  must(tmp, ['init', '--quiet', '-b', 'main', seed]);
  const cfgFile = path.join(seed, 'pipeline.config.json');
  const commitAll = (message) => { must(seed, ['add', '-A']); must(seed, ['commit', '--quiet', '-m', message]); return must(seed, ['rev-parse', 'HEAD']); };
  // main's history: five earlier commits whose pipeline.config.json is unusable in five ways,
  // then the real fork point. All of them are ancestors of the task branch.
  fs.writeFileSync(path.join(seed, 'README.md'), 'invented fixture project\n');
  fork.noFile = commitAll('no config file');
  fs.writeFileSync(cfgFile, WITHOUT_COMMAND);
  fork.noKey = commitAll('config without verifyCommand');
  fs.writeFileSync(cfgFile, '{ "verifyCommand": "sh tools/half-written.sh",\n');
  fork.notJson = commitAll('config that is not JSON');
  fs.writeFileSync(cfgFile, withCommand(''));
  fork.emptyString = commitAll('config with an empty verifyCommand');
  fs.writeFileSync(cfgFile, withCommand('placeholder').replace('"placeholder"', '42'));
  fork.notString = commitAll('config whose verifyCommand is a number');
  fs.writeFileSync(cfgFile, withCommand(VERIFY));
  fork.good = commitAll('seed');

  hbCommit = looseCommit({
    [`tests/heldback/${ISSUE}/hidden_case.js`]: HB_TEXT,
    [`tests/heldback/${ISSUE}0/decoy_case.js`]: 'console.log("decoy for app-8880");\n',
  }, 'Held-back tests for app-888');
  hbNoTestsCommit = looseCommit({
    [`tests/heldback/${ISSUE}0/decoy_case.js`]: 'console.log("only the decoy for app-8880");\n',
    'notes/readme.txt': 'no file for app-888 in this commit\n',
  }, 'Held-back commit without tests for app-888');

  must(seed, ['push', '--quiet', remote, 'main', `${hbCommit}:${REF}`]);
  must(seed, ['push', '--quiet', remoteAbsent, 'main', `${hbCommit}:${REF}0`]);
  must(remoteAbsent, ['update-ref', `refs/heads/${REF}`, hbCommit]);
  must(seed, ['push', '--quiet', remoteNoTests, 'main', `${hbNoTestsCommit}:${REF}`]);
  must(seed, ['push', '--quiet', remoteBroken, 'main', `${hbCommit}:${REF}`]);

  // The broken remote: the loose object file of the held-back commit's root tree is deleted.
  const treeFile = looseObjectFile(remoteBroken, must(seed, ['rev-parse', `${hbCommit}^{tree}`]));
  treeFileExisted = fs.existsSync(treeFile);
  if (treeFileExisted) fs.rmSync(treeFile, { force: true });
  brokenStillListed = !fs.existsSync(treeFile)
    && String(st(tmp, ['ls-remote', remoteBroken]).stdout).split(/\r?\n/).includes(`${hbCommit}\t${REF}`);

  // The workspace: a clone made here, inside the workspace root, without the held-back commit.
  must(tmp, ['clone', '--quiet', '--no-local', remote, wsDir]);
  must(wsDir, ['checkout', '--quiet', '-b', BRANCH, 'origin/main']);
  fs.writeFileSync(path.join(wsDir, 'work.txt'), WORK_TEXT);
  fs.mkdirSync(path.join(wsDir, 'tests', 'heldback', ISSUE), { recursive: true });
  fs.writeFileSync(path.join(wsDir, 'tests', 'heldback', ISSUE, 'planted.sh'), 'exit 0\n');
  fs.writeFileSync(path.join(wsDir, 'pipeline.config.json'), withCommand('sh tools/branch-own.sh'));
  must(wsDir, ['add', '-A']);
  must(wsDir, ['commit', '--quiet', '-m', 'task work']);
  testedCommit = must(wsDir, ['rev-parse', `refs/heads/${BRANCH}`]);
  must(wsDir, ['tag', GHOST, testedCommit]);
  workBlobFile = looseObjectFile(path.join(wsDir, '.git'), must(wsDir, ['rev-parse', `${testedCommit}:work.txt`]));

  // HEAD is left on another branch, with a different work.txt, an uncommitted file and .run/.
  must(wsDir, ['checkout', '--quiet', '-b', 'scratch/elsewhere']);
  fs.writeFileSync(path.join(wsDir, 'work.txt'), 'text of the other branch\n');
  must(wsDir, ['commit', '--quiet', '-am', 'other branch']);
  fs.writeFileSync(path.join(wsDir, 'stray.txt'), 'never committed\n');
  fs.mkdirSync(path.join(wsDir, '.run'));
  fs.writeFileSync(path.join(wsDir, '.run', 'issue.md'), '# app-888\n\ninvented fixture task\n');

  const blobAt = (commit, file) => st(wsDir, ['cat-file', 'blob', `${commit}:${file}`]);
  const listed = (dir, ref) => String(st(tmp, ['ls-remote', dir]).stdout).split(/\r?\n/).some((l) => l.endsWith(`\t${ref}`));
  fixtureOk = must(remote, ['rev-parse', REF]) === hbCommit
    && !listed(remoteAbsent, REF) && listed(remoteAbsent, `${REF}0`)
    && must(remoteNoTests, ['rev-parse', REF]) === hbNoTestsCommit
    && must(remoteNoTests, ['ls-tree', '-r', '--name-only', hbNoTestsCommit, '--', `tests/heldback/${ISSUE}/`]) === ''
    && must(remoteNoTests, ['ls-tree', '-r', '--name-only', hbNoTestsCommit, '--', 'tests/heldback/']) !== ''
    && Object.values(fork).every((sha) => /^[0-9a-f]{40}$/.test(sha) && st(wsDir, ['cat-file', '-e', `${sha}^{commit}`]).status === 0)
    && new Set(Object.values(fork)).size === 6
    && blobAt(fork.noFile, 'pipeline.config.json').status !== 0
    && blobAt(fork.noKey, 'pipeline.config.json').stdout === WITHOUT_COMMAND
    && JSON.parse(blobAt(fork.emptyString, 'pipeline.config.json').stdout).verifyCommand === ''
    && JSON.parse(blobAt(fork.notString, 'pipeline.config.json').stdout).verifyCommand === 42
    && JSON.parse(blobAt(fork.good, 'pipeline.config.json').stdout).verifyCommand === VERIFY
    && JSON.parse(blobAt(testedCommit, 'pipeline.config.json').stdout).verifyCommand === 'sh tools/branch-own.sh'
    && st(wsDir, ['show-ref', '--verify', '--quiet', `refs/heads/${GHOST}`]).status === 1
    && st(wsDir, ['show-ref', '--verify', '--quiet', `refs/tags/${GHOST}`]).status === 0
    && st(wsDir, ['cat-file', '-e', hbCommit]).status !== 0
    && must(wsDir, ['symbolic-ref', '--short', 'HEAD']) === 'scratch/elsewhere';
  try { JSON.parse(blobAt(fork.notJson, 'pipeline.config.json').stdout); fixtureOk = false; } catch { /* not JSON, as intended */ }
} catch (e) {
  console.log(`  # ${e.message}`);
}
check('fixture: remotes, held-back refs, fork-point commits, workspace clone and branches are as described', fixtureOk);
check('A1 fixture: the loose object file of the held-back commit\'s root tree existed in the bare remote before it was deleted', treeFileExisted);
check('A1 fixture: git ls-remote still lists the held-back ref of that remote after the deletion', brokenStillListed);

// ---- calling the function -------------------------------------------------------------------
let hung = false; // after one call hangs, later calls get a short limit
// One call. Resolves to { state: 'resolved'|'rejected'|'threw'|'hung', value, error, isPromise,
// calls (stub invocations it caused), rootBefore, rootAfter (the workspace root's entries
// before the call and at the moment the promise settled), markerAtSettle }.
async function invoke({
  remoteDir = remote, control = {}, branch = BRANCH, forkPoint = fork.good, timeoutMs = 120000,
  cfgMode = '', limitMs = 60000, keepRuns = false,
} = {}) {
  fs.writeFileSync(controlFile, JSON.stringify({ envNames: ENV_NAMES, ...control }));
  const before = stubCalls().length;
  const out = { state: 'pending', value: undefined, error: null, isPromise: false, calls: [], rootBefore: listRoot(), rootAfter: null, markerAtSettle: null };
  const log = { info: () => {}, error: () => {} };
  const cfgBase = {
    targetRepoRemote: remoteDir, image: IMAGE,
    targetRepoPath: seed, verifyCommand: 'sh tools/cfg-decoy.sh', wallClockMinutes: 60, maxAttempts: 3,
  };
  const slept = new Set();
  const cfg = new Proxy(cfgBase, {
    get(target, key, receiver) {
      if (cfgMode === 'throw-remote' && key === 'targetRepoRemote') throw new Error('fixture: the targetRepoRemote getter throws');
      if (cfgMode === 'throw-image' && key === 'image') throw new Error('fixture: the image getter throws');
      if (cfgMode === 'slow' && (key === 'targetRepoRemote' || key === 'image') && !slept.has(key)) {
        slept.add(key);
        sleepSync(4500);
      }
      return Reflect.get(target, key, receiver);
    },
  });
  const ws = Object.freeze({ dir: wsDir, branch, forkPoint });
  const args = { ws, issueId: ISSUE, runId: RUN_ID };
  if (timeoutMs !== null) args.timeoutMs = timeoutMs;
  let returned;
  try {
    returned = runHeldBack(cfg, args, log, TRACE);
  } catch (e) {
    out.state = 'threw';
    out.error = e;
    out.rootAfter = listRoot();
  }
  if (out.state === 'pending') {
    out.isPromise = !!returned && typeof returned.then === 'function';
    const snap = (extra) => ({ ...extra, rootAfter: listRoot(), markerAtSettle: control.endMarker ? fs.existsSync(control.endMarker) : null });
    const settling = Promise.resolve(returned).then(
      (value) => snap({ state: 'resolved', value }),
      (error) => snap({ state: 'rejected', error }),
    );
    let timer;
    const settled = await Promise.race([
      settling,
      new Promise((resolve) => { timer = setTimeout(() => resolve(snap({ state: 'hung' })), hung ? Math.min(limitMs, 8000) : limitMs); }),
    ]);
    clearTimeout(timer);
    Object.assign(out, settled);
    if (out.state === 'hung') {
      hung = true;
      // Let the abandoned call finish before the next fixture starts.
      for (const c of stubCalls().slice(before)) if (c.argv[0] === 'run') releaseRun(nameOf(c));
      await Promise.race([settling, sleep(5000)]);
    }
  }
  out.calls = stubCalls().slice(before);
  if (!keepRuns) for (const c of out.calls) if (c.argv[0] === 'run') releaseRun(nameOf(c));
  return out;
}
const describe = (r) => (r.state === 'resolved' ? `resolved ${show(r.value)}`
  : `${r.state}${r.error ? `: ${r.error && r.error.message}` : ''}`);
const runCalls = (r) => r.calls.filter((c) => c.argv[0] === 'run');
const killCalls = (r) => r.calls.filter((c) => c.argv[0] === 'kill');
const argvs = (r) => show(r.calls.map((c) => c.argv));
const resolvedTo = (r, expected) => r.state === 'resolved' && same(r.value, expected);
const E = (reason, extra) => ({ result: 'error', reason, ...extra });

// "Root unchanged", and the task workspace still in place.
function checkRoot(tag, label, r) {
  check(`${tag} ${label}: the workspace root has exactly the same entries when the promise resolves as before the call`,
    r.state === 'resolved' && show(r.rootAfter) === show(r.rootBefore), `${r.state}; before ${show(r.rootBefore)}, after ${show(r.rootAfter)}`);
}
function checkWorkspaceKept(label, r) {
  check(`A5 ${label}: ws.dir is among the workspace root's entries and is still a git clone with its uncommitted file`,
    Array.isArray(r.rootAfter) && r.rootAfter.includes(path.basename(wsDir))
    && fs.existsSync(path.join(wsDir, '.git', 'HEAD')) && fs.existsSync(path.join(wsDir, 'stray.txt')), show(r.rootAfter));
}
function checkFoldersGone(label, r) {
  const hosts = runCalls(r).length === 1 ? runCalls(r)[0].hosts : [];
  check(`A5 ${label}: the two -v host folders the stub recorded no longer exist`,
    r.state === 'resolved' && hosts.length === 2 && hosts.every((h) => h.existed) && hosts.every((h) => !fs.existsSync(h.host)),
    `${r.state}; ${show(hosts.map((h) => ({ host: h.host, existedDuringRun: h.existed, existsNow: fs.existsSync(h.host) })))}`);
}
function checkTimeout(label, r) {
  const value = r.state === 'resolved' && r.value && typeof r.value === 'object' ? r.value : null;
  const rest = value ? { ...value } : null;
  if (rest) delete rest.output;
  check(`A3 ${label}: the result, with any output key set aside, deep-equals { result: "error", reason: "timeout", commit, testedCommit }`,
    !!rest && same(rest, E('timeout', { commit: hbCommit, testedCommit })), describe(r));
  check(`A3 ${label}: output, when present, is a string of at most 1500 characters`,
    !!value && (!Object.keys(value).includes('output') || (typeof value.output === 'string' && value.output.length <= 1500)), describe(r));
}

async function behaviour() {
  const PASS = { result: 'pass', commit: hbCommit, testedCommit };
  const FAILED = { result: 'fail', commit: hbCommit, testedCommit };

  // ---- A1: no verdict before the container ------------------------------------------------
  const noVerdict = async (label, opts, expected) => {
    const r = await invoke(opts);
    check(`A1 ${label}: the result deep-equals ${show(expected)}`, resolvedTo(r, expected), describe(r));
    check(`A1 ${label}: the stub has no run call`, runCalls(r).length === 0, argvs(r));
    return r;
  };
  {
    const r = await noVerdict('cfg.targetRepoRemote names a folder that does not exist', { remoteDir: remoteMissing }, E('ref-unreadable'));
    checkRoot('A5', 'after ref-unreadable', r);
  }
  const fetchFailed = await noVerdict('the ref is listed but its root tree object is gone from the remote',
    { remoteDir: remoteBroken }, E('fetch-failed', { commit: hbCommit }));
  const noTests = await noVerdict('the ref\'s commit has a file under tests/heldback/app-8880/ and none under tests/heldback/app-888/',
    { remoteDir: remoteNoTests }, E('no-tests', { commit: hbNoTestsCommit }));
  for (const [label, sha] of [
    ['the fork-point pipeline.config.json has no verifyCommand while the branch\'s own copy has one', fork.noKey],
    ['the fork point has no pipeline.config.json', fork.noFile],
    ['the fork-point pipeline.config.json is not JSON', fork.notJson],
    ['the fork-point verifyCommand is an empty string', fork.emptyString],
    ['the fork-point verifyCommand is a number, not a string', fork.notString],
  ]) {
    const r = await noVerdict(label, { forkPoint: sha }, E('config-unreadable', { commit: hbCommit }));
    checkRoot('A5', `after config-unreadable (${label})`, r);
  }
  const noBranch = await noVerdict('ws.branch names no branch in ws.dir (a tag of that name exists)',
    { branch: GHOST }, E('checkout-failed', { commit: hbCommit }));
  let noBlob = null;
  {
    const present = fs.existsSync(workBlobFile);
    check('A1 fixture: the loose object file of work.txt as committed on the branch exists in the workspace clone', present, workBlobFile);
    const aside = path.join(tmp, 'work-blob.aside');
    let moved = false;
    if (present) { try { fs.renameSync(workBlobFile, aside); moved = true; } catch { moved = false; } }
    try {
      if (moved) {
        check('A1 fixture: with that file gone the branch still names its commit', String(st(wsDir, ['rev-parse', `refs/heads/${BRANCH}`]).stdout).trim() === testedCommit);
        noBlob = await noVerdict('the branch exists but the object of one of its committed files is gone from the workspace clone',
          {}, E('checkout-failed', { commit: hbCommit }));
      } else {
        check('A1 the branch exists but the object of one of its committed files is gone: not run, the object file could not be moved aside', false);
      }
    } finally {
      if (moved) fs.renameSync(aside, workBlobFile);
    }
  }

  // ---- A2: the container did not start ----------------------------------------------------
  {
    const line = 'docker: fixture error, the container could not be created\n';
    const r = await invoke({ control: { exit: 125, stderr: line } });
    const expected = E('container-not-started', { commit: hbCommit, testedCommit, output: line });
    check('A2 stub exit 125 after one line on standard error: the result deep-equals { result: "error", reason: "container-not-started", commit, testedCommit, output: <that line> }',
      resolvedTo(r, expected), `${describe(r)} — expected ${show(expected)}`);
    check('A2 stub exit 125: the stub log holds one run call', runCalls(r).length === 1, argvs(r));
    checkRoot('A5', 'after container-not-started (exit 125)', r);
    for (const code of [126, 127]) {
      const q = await invoke({ control: { exit: code } });
      const want = E('container-not-started', { commit: hbCommit, testedCommit });
      check(`A2 stub exit ${code} with nothing written: the result deep-equals the same object without output`,
        resolvedTo(q, want), `${describe(q)} — expected ${show(want)}`);
      checkRoot('A5', `after container-not-started (exit ${code})`, q);
    }
  }
  if (process.platform === 'win32') {
    console.log('NOTE - A2 (no seam and no docker program on PATH) is not exercised on Windows; it runs in the Linux task container');
  } else {
    const holds = (dir, file) => { try { fs.lstatSync(path.join(dir, file)); return true; } catch { return false; } };
    const runnable = (file) => { try { fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).isFile(); } catch { return false; } };
    // Absolute entries only, and none that holds anything named docker.
    const kept = String(process.env.PATH || '').split(path.delimiter)
      .filter((d) => d && path.isAbsolute(d) && !holds(d, 'docker'));
    if (!kept.some((d) => runnable(path.join(d, 'git')))) {
      console.log('NOTE - A2 (no seam and no docker program on PATH) is skipped: the PATH built without docker no longer finds git');
    } else {
      const savedPath = process.env.PATH;
      delete process.env.PIPELINE_DOCKER_CMD;
      process.env.PATH = kept.join(path.delimiter);
      let r;
      try {
        r = await invoke({});
      } finally {
        process.env.PATH = savedPath;
        process.env.PIPELINE_DOCKER_CMD = SEAM;
      }
      const want = E('container-not-started', { commit: hbCommit, testedCommit });
      check('A2 without the seam and with no docker program on PATH: the result deep-equals { result: "error", reason: "container-not-started", commit, testedCommit }',
        resolvedTo(r, want), `${describe(r)} — expected ${show(want)}`);
      check('A2 without the seam: the stub was never called', r.calls.length === 0, argvs(r));
      checkRoot('A5', 'after container-not-started (no docker program)', r);
    }
  }

  // ---- A4: never throws ---------------------------------------------------------------------
  for (const [mode, label] of [
    ['throw-remote', 'a cfg whose targetRepoRemote getter throws'],
    ['throw-image', 'a cfg whose image getter throws'],
  ]) {
    const r = await invoke({ cfgMode: mode });
    check(`A4 ${label}: the call returns a promise without throwing`, r.state !== 'threw' && r.isPromise, describe(r));
    check(`A4 ${label}: the promise resolves and does not reject`, r.state === 'resolved', describe(r));
    check(`A4 ${label}: the result deep-equals { result: "error", reason: "internal" }`, resolvedTo(r, E('internal')), describe(r));
    check(`A4 ${label}: the stub has no run call`, runCalls(r).length === 0, argvs(r));
    checkRoot('A4', label, r);
  }

  // ---- A5: cleanup, and the guard on repo-gvm's three results --------------------------------
  {
    const p = await invoke({ control: { exit: 0, stdout: 'text on standard output\n', stderr: 'text on standard error\n' } });
    check('A5 [guard] stub exit 0 with text on both streams: the result deep-equals { result: "pass", commit, testedCommit }',
      resolvedTo(p, PASS), `${describe(p)} — expected ${show(PASS)}`);
    checkRoot('A5', 'after a pass', p);
    checkWorkspaceKept('after a pass', p);
    checkFoldersGone('after a pass', p);

    let filler = '';
    for (let i = 0; filler.length < 5000; i++) filler += `${String(i).padStart(4, '0')}\n`;
    const written = `HEAD-MARK${filler}TAIL-MARK\n`;
    const f = await invoke({ control: { exit: 1, stdout: written } });
    check('A5 [guard] stub exit 1 after HEAD-MARK, 5000 filler characters, TAIL-MARK and a newline: the result deep-equals { result: "fail", commit, testedCommit, output: <the last 1500 characters written> }',
      resolvedTo(f, { ...FAILED, output: written.slice(-1500) }),
      f.state === 'resolved' && f.value && typeof f.value.output === 'string'
        ? `output has ${f.value.output.length} characters, starts ${show(f.value.output.slice(0, 30))}, ends ${show(f.value.output.slice(-30))}; other keys ${show({ ...f.value, output: undefined })}`
        : describe(f));
    checkRoot('A5', 'after a fail', f);
    checkWorkspaceKept('after a fail', f);
    checkFoldersGone('after a fail', f);

    const silent = await invoke({ control: { exit: 2 } });
    check('A5 [guard] stub exit 2 with nothing written: the result deep-equals { result: "fail", commit, testedCommit } (no output key)',
      resolvedTo(silent, FAILED), describe(silent));

    const a = await invoke({ remoteDir: remoteAbsent });
    check('A5 [guard] a remote without the ref: the result deep-equals { result: "absent" }', resolvedTo(a, { result: 'absent' }), describe(a));
    check('A5 [guard] a remote without the ref: the stub was never called', a.calls.length === 0, argvs(a));

    for (const [label, r] of [
      ['after no-tests', noTests], ['after fetch-failed', fetchFailed],
      ['after checkout-failed (no such branch)', noBranch], ['after checkout-failed (a committed file\'s object is gone)', noBlob],
    ]) {
      if (!r) { check(`A5 ${label}: not run`, false); continue; }
      checkRoot('A5', label, r);
      checkWorkspaceKept(label, r);
    }
  }

  // ---- A3: the time cap -----------------------------------------------------------------------
  {
    const r = await invoke({ timeoutMs: 30000, control: { exit: 0 } });
    check('A3 timeoutMs 30000, stub exit 0: the result is pass', resolvedTo(r, PASS), describe(r));
    check('A3 timeoutMs 30000, stub exit 0: the stub log holds no kill call', killCalls(r).length === 0, argvs(r));
  }
  {
    const r = await invoke({ timeoutMs: null, control: { exit: 0 } });
    check('A3 timeoutMs not given, stub exit 0: the result is pass', resolvedTo(r, PASS), describe(r));
    check('A3 timeoutMs not given, stub exit 0: the stub log holds no kill call', killCalls(r).length === 0, argvs(r));
  }
  {
    // The clock starts when the run command starts. Reading cfg.targetRepoRemote and
    // cfg.image each blocks for 4.5 seconds here, so 9 seconds pass inside the call before
    // any Docker command, against a cap of 8 seconds and a container that ends at once.
    const r = await invoke({ timeoutMs: 8000, cfgMode: 'slow', control: { exit: 0 } });
    check('A3 timeoutMs 8000, 9 seconds spent before the run command starts, stub exit 0: the result is pass (the cap is not counted from the call)',
      resolvedTo(r, PASS), describe(r));
    check('A3 timeoutMs 8000, 9 seconds spent before the run command starts: the stub log holds no kill call', killCalls(r).length === 0, argvs(r));
  }
  {
    const label = 'timeoutMs 1, stub run sleeps 60 seconds';
    const r = await invoke({ timeoutMs: 1, limitMs: 25000, control: { sleepMs: 60000 } });
    checkTimeout(label, r);
    const runs = runCalls(r);
    const kills = killCalls(r);
    check(`A3 ${label}: the stub log holds one run call`, runs.length === 1, argvs(r));
    check(`A3 ${label}: the stub log holds exactly one kill call`, kills.length === 1, argvs(r));
    check(`A3 ${label}: the kill call's arguments are exactly kill and the --name value of the run call`,
      runs.length === 1 && kills.length === 1 && typeof nameOf(runs[0]) === 'string' && kills[0].argv.length === 2 && kills[0].argv[1] === nameOf(runs[0]),
      argvs(r));
    const env = kills.length === 1 ? kills[0].env : {};
    check(`A3 ${label}: the kill command's environment has none of the four credential variables and has MSYS_NO_PATHCONV equal to 1`,
      kills.length === 1 && CREDS.every((n) => env[n] === null) && env.MSYS_NO_PATHCONV === '1', show(env));
    checkRoot('A5', 'after a timeout', r);
    checkWorkspaceKept('after a timeout', r);
    checkFoldersGone('after a timeout', r);
  }
  {
    const label = 'timeoutMs 1000, the stub\'s kill makes the run process exit 0';
    const r = await invoke({ timeoutMs: 1000, limitMs: 40000, control: { sleepMs: 60000, kill: 'exit0' } });
    checkTimeout(label, r);
    check(`A3 ${label}: the stub log holds exactly one kill call`, killCalls(r).length === 1, argvs(r));
    checkRoot('A5', 'after a timeout whose run process exited 0', r);
  }
  {
    const label = 'timeoutMs 1000, a kill that only records the call, a run that ends by itself after 10 seconds';
    const marker = path.join(tmp, 'run-ended.marker');
    const r = await invoke({ timeoutMs: 1000, limitMs: 40000, keepRuns: true, control: { sleepMs: 10000, kill: 'record', endMarker: fwd(marker) } });
    checkTimeout(label, r);
    check(`A3 ${label}: the marker the run creates as it ends does not exist when the promise resolves`,
      r.state === 'resolved' && r.markerAtSettle === false, `${r.state}; marker existed: ${r.markerAtSettle}`);
    check(`A3 ${label}: the stub log holds exactly one kill call`, killCalls(r).length === 1, argvs(r));
    // Wait for that run to end before the fixtures are removed (no assertion; at most 30 seconds).
    const pid = runCalls(r).length ? runPid(nameOf(runCalls(r)[0])) : null;
    const until = Date.now() + 30000;
    while (pid !== null && pidAlive(pid) && !fs.existsSync(marker) && Date.now() < until) await sleep(100);
  }
}

(async () => {
  check('A3 runner/heldback.js exports HELDBACK_TIMEOUT_MS, and it is 900000', !!mod && mod.HELDBACK_TIMEOUT_MS === 900000,
    mod ? show(mod.HELDBACK_TIMEOUT_MS) : loadProblem);
  if (typeof runHeldBack === 'function' && fixtureOk) {
    try {
      await behaviour();
    } catch (e) {
      check(`the test harness ran without throwing (${e && e.stack ? String(e.stack).split('\n').slice(0, 3).join(' | ') : e})`, false);
    }
  } else {
    const why = typeof runHeldBack === 'function' ? 'the fixture could not be built' : 'runner/heldback.js does not export runHeldBack';
    for (const n of [1, 2, 3, 4, 5]) check(`A${n} not run: ${why}`, false);
    if (process.platform === 'win32') console.log('NOTE - A2 (no seam and no docker program on PATH) is Linux only and is skipped on Windows');
  }

  // ---- A6: the unit suite was extended and still runs ----------------------------------------
  {
    const env = { ...OUTER_ENV };
    for (const k of Object.keys(env)) {
      if (/^(PIPELINE_|GIT_)/i.test(k) || /^NODE_TEST_CONTEXT$/i.test(k)) delete env[k];
    }
    const present = fs.existsSync(path.join(ROOT, 'scripts', 'test-heldback.sh'));
    check('A6 scripts/test-heldback.sh exists', present);
    if (present) {
      // On Windows a bare `bash` can be the WSL launcher; use the Git Bash the runner uses.
      let bash = 'bash';
      if (process.platform === 'win32') {
        try { bash = require(path.join(ROOT, 'runner', 'host-shell.js')).bashExecutable(); } catch { /* bare bash */ }
      }
      const s = spawnSync(bash, ['scripts/test-heldback.sh'], { cwd: ROOT, encoding: 'utf8', env, timeout: 300000 });
      const lines = `${s.stdout || ''}\n${s.stderr || ''}`.split(/\r?\n/);
      check('A6 the suite exits 0', s.status === 0, `exit ${s.status}${s.error ? `, ${s.error.message}` : ''}`);
      check('A6 the suite prints at least 3 lines starting PASS', lines.filter((l) => /^PASS/.test(l)).length >= 3,
        `${lines.filter((l) => /^PASS/.test(l)).length} such lines`);
      check('A6 the suite prints no line starting FAIL', !lines.some((l) => /^FAIL/.test(l)), show(lines.filter((l) => /^FAIL/.test(l))));
      check('A6 the suite prints at least one line that starts PASS or ok and contains timeout',
        lines.some((l) => /^(PASS|ok)/.test(l) && l.includes('timeout')));
    }
  }

  // Ask any stub run process that is still sleeping to end, and give it a moment.
  try {
    const names = fs.readdirSync(pidDir).filter((n) => !n.endsWith('.tmp'));
    for (const n of names) { try { fs.writeFileSync(path.join(stopDir, n), 'stop\n'); } catch { /* best effort */ } }
    const until = Date.now() + 3000;
    const pids = names.map((n) => runPid(decodeURIComponent(n))).filter((p) => Number.isInteger(p) && p > 0);
    while (Date.now() < until && pids.some(pidAlive)) await sleep(50);
  } catch { /* best effort */ }
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* best effort */ }
  process.exit(failed);
})();
