// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Frozen acceptance test — repo-gvm: run a held-back set against a branch
// (DESIGN.md 3.1 "Held-back tests" and 4.4 "Held-back tests are run by the host",
// change-log row `held-back-tests`).
//
// Drives the real runHeldBack() from runner/heldback.js. Docker-free and network-free:
// throwaway git repositories in the system temp folder, and Docker replaced by a recording
// stub through the PIPELINE_DOCKER_CMD seam (two quoted words: the Node program and a script).
// The stub logs its arguments and chosen environment variables, copies a listing and the file
// bytes of both `-v` host folders while it runs, then writes and exits as each fixture says.
//
//   A1  no ref gives `absent`, one log line, nothing created, no Docker; an unreachable
//       remote never gives `absent` or `pass`
//   A2  `pass` and `fail` results, their keys, and the `output` tail of both streams
//   A3  the Docker call through the seam: arguments, quoting, container name, environment,
//       and that the call does not block the caller's timers
//   A4  what is mounted (the branch's committed tree, the held-back files only), and the task
//       workspace left as it was
//   A5  the same call without the seam, against a fake `docker` first on PATH — Linux only;
//       on Windows this prints a NOTE line and is skipped
//   A6  the new unit suite is wired in (a wiring check; A1 to A5 are the proof of behaviour)
//
// No criterion of this task is a guard. Not tested, as the spec marks: the workspace root
// when PIPELINE_WORKSPACE_ROOT is unset, and the shadowing done by the read-only mount.
// Nothing is asserted about the two created folders after a call returns (the next task
// removes them).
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

// ---- isolate from whatever launched this (an outer task container sets these) -------------
const OUTER_ENV = { ...process.env };
for (const k of Object.keys(process.env)) {
  if (/^(GIT_|PIPELINE_)/i.test(k) || /^(RUN_DIR|NODE_TEST_CONTEXT)$/i.test(k)) delete process.env[k];
}
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'accept-gvm-')));

// A hostile global git config: every export must be byte-exact regardless (A4).
const home = path.join(tmp, 'home');
fs.mkdirSync(home);
const globalCfg = path.join(tmp, 'gitconfig');
fs.writeFileSync(globalCfg, '[core]\n\tautocrlf = true\n');
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.GIT_CONFIG_GLOBAL = globalCfg;

// ---- the module under test: loaded BEFORE the two seams below are set ----------------------
let runHeldBack = null;
let loadProblem = '';
try {
  const m = require(path.join(ROOT, 'runner', 'heldback.js'));
  if (m && typeof m.runHeldBack === 'function') runHeldBack = m.runHeldBack;
  else loadProblem = 'runner/heldback.js does not export a function runHeldBack';
} catch (e) {
  loadProblem = e && e.code === 'MODULE_NOT_FOUND' ? `module not found: ${String(e.message).split('\n')[0]}`
    : `loading threw: ${e && e.message}`;
}
check('runner/heldback.js exports runHeldBack', typeof runHeldBack === 'function', loadProblem);

// ---- the Docker stub ------------------------------------------------------------------------
// Runs as its own Node process. It reads control.json beside itself (so it does not depend
// on the environment it is handed) and appends one JSON line per invocation to calls.jsonl.
function stubMain() {
  const sfs = require('fs');
  const spath = require('path');
  const argv = process.argv.slice(2);
  let control = {};
  try { control = JSON.parse(sfs.readFileSync(spath.join(__dirname, 'control.json'), 'utf8')); } catch { /* defaults */ }
  const rec = { argv, env: {}, mounts: [] };
  for (const name of control.envNames || []) rec.env[name] = process.env[name] === undefined ? null : process.env[name];
  function walk(base, rel, out) {
    for (const e of sfs.readdirSync(spath.join(base, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        out.push({ path: r, type: 'dir' });
        if (e.name !== '.git') walk(base, r, out);
      } else if (e.isFile()) {
        out.push({ path: r, type: 'file', b64: sfs.readFileSync(spath.join(base, r)).toString('base64') });
      } else {
        out.push({ path: r, type: 'other' });
      }
    }
  }
  if (argv[0] === 'run') {
    for (let i = 1; i < argv.length - 1; i++) {
      if (argv[i] !== '-v') continue;
      const value = argv[i + 1];
      const bare = value.replace(/:r[ow]$/, '');
      const cut = bare.lastIndexOf(':');
      const mount = { value, host: cut > 0 ? bare.slice(0, cut) : bare, entries: [], error: null };
      try { walk(mount.host, '', mount.entries); } catch (e) { mount.error = String(e && e.message); }
      rec.mounts.push(mount);
    }
  }
  sfs.appendFileSync(spath.join(__dirname, 'calls.jsonl'), `${JSON.stringify(rec)}\n`);
  if (argv[0] !== 'run') return;
  if (control.waitMarker) {
    // Exit 0 once the marker exists; exit 3 after waiting 20 seconds.
    const until = Date.now() + 20000;
    const timer = setInterval(() => {
      if (sfs.existsSync(control.waitMarker)) { clearInterval(timer); process.exitCode = 0; }
      else if (Date.now() > until) { clearInterval(timer); process.exitCode = 3; }
    }, 50);
    return;
  }
  // No process.exit(): the process ends by itself once both streams are flushed.
  if (control.stdout) process.stdout.write(control.stdout);
  if (control.stderr) process.stderr.write(control.stderr);
  process.exitCode = control.exit || 0;
}
const stubDir = path.join(tmp, 'stub');
fs.mkdirSync(stubDir);
const stubFile = path.join(stubDir, 'docker-stub.js');
const controlFile = path.join(stubDir, 'control.json');
const callsFile = path.join(stubDir, 'calls.jsonl');
fs.writeFileSync(stubFile, `'use strict';\n(${stubMain.toString()})();\n`);
fs.writeFileSync(callsFile, '');
function stubCalls() {
  return fs.readFileSync(callsFile, 'utf8').split('\n').filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return { argv: ['<unreadable record>'], env: {}, mounts: [] }; } });
}

// ---- the two seams, set only now ------------------------------------------------------------
const wsRoot = path.join(tmp, 'workspaces');
fs.mkdirSync(wsRoot);
process.env.PIPELINE_WORKSPACE_ROOT = wsRoot;
const SEAM = `"${fwd(process.execPath)}" "${fwd(stubFile)}"`;
process.env.PIPELINE_DOCKER_CMD = SEAM;

// Four credential variables that must not reach Docker, and a fifth of this test's own that must.
const CREDS = ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'PIPELINE_ENDPOINT_KEY'];
const FIFTH = 'ACCEPT_GVM_PASSTHROUGH';
const SENTINELS = {};
CREDS.forEach((name, i) => { SENTINELS[name] = `sentinel-${i}-not-a-secret.example.invalid`; });
SENTINELS[FIFTH] = 'fifth-sentinel-value';
for (const [k, v] of Object.entries(SENTINELS)) process.env[k] = v;
const ENV_NAMES = [...CREDS, FIFTH, 'MSYS_NO_PATHCONV'];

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
// Plain git, no fixture settings: how the workspace looks to anyone else.
const st = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 60000 });

// ---- fixture --------------------------------------------------------------------------------
const ISSUE = 'app-888';
const RUN_ID = 'run:fix/1';
const TRACE = 'run-fixture/app-888';
const IMAGE = 'fixture-image:local';
const BRANCH = 'task/app-888';
// An invented command with a space, a double quote, a single quote, `$` and `&&`.
const VERIFY = 'sh tools/fixture-verify.sh --label "two words" --note \'it costs $5\' && echo "$HOME done"';
const LAST_ARG = `${VERIFY} tests/heldback/${ISSUE}/`;
const configText = (cmd) => `${JSON.stringify({ verifyCommand: cmd, defaultBranch: 'main', frozenPaths: [], dependencies: {} }, null, 2)}\n`;
const WORK_TEXT = 'committed line one\ncommitted line two\n';
const HB_TEXT = 'console.log("held-back check HB-gvm-CONTENT");\nprocess.exit(0);\n';

const remote = path.join(tmp, 'remote.git'); // the real remote: has the held-back ref
const remoteAbsent = path.join(tmp, 'remote-absent.git'); // no ref for app-888, two decoy refs
const remoteDecoy = path.join(tmp, 'remote-decoy.git'); // the workspace's re-pointed origin
const remoteMissing = path.join(tmp, 'no-such-remote.git'); // never created
const seed = path.join(tmp, 'seed');
const wsDir = path.join(wsRoot, 'pipeline-app-888-fixture');
let forkPoint = '';
let hbCommit = '';
let hbDecoyCommit = '';
let testedCommit = '';
let headCommit = '';
let committed = {}; // path -> Buffer, the tested commit's files
let fixtureOk = false;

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

try {
  for (const r of [remote, remoteAbsent, remoteDecoy]) must(tmp, ['init', '--quiet', '--bare', '-b', 'main', r]);
  must(tmp, ['init', '--quiet', '-b', 'main', seed]);
  fs.writeFileSync(path.join(seed, 'pipeline.config.json'), configText(VERIFY));
  fs.writeFileSync(path.join(seed, 'README.md'), 'invented fixture project\n');
  must(seed, ['add', '-A']);
  must(seed, ['commit', '--quiet', '-m', 'seed']);
  forkPoint = must(seed, ['rev-parse', 'HEAD']);

  hbCommit = looseCommit({
    [`tests/heldback/${ISSUE}/hidden_case.js`]: HB_TEXT,
    [`tests/heldback/${ISSUE}0/decoy_case.js`]: 'console.log("decoy for app-8880");\n',
  }, 'Held-back tests for app-888');
  hbDecoyCommit = looseCommit({
    [`tests/heldback/${ISSUE}/decoy_remote_case.js`]: 'console.log("from the decoy remote");\n',
  }, 'Decoy held-back tests');

  must(seed, ['push', '--quiet', remote, 'main', `${hbCommit}:refs/pipeline/heldback/${ISSUE}`]);
  // No ref for app-888 here: only a longer id, and a BRANCH whose name ends like the ref.
  must(seed, ['push', '--quiet', remoteAbsent, 'main', `${hbCommit}:refs/pipeline/heldback/${ISSUE}0`]);
  must(remoteAbsent, ['update-ref', `refs/heads/refs/pipeline/heldback/${ISSUE}`, hbCommit]);
  must(seed, ['push', '--quiet', remoteDecoy, 'main', `${hbDecoyCommit}:refs/pipeline/heldback/${ISSUE}`]);

  // The workspace: a clone made here, inside the workspace root, that does not carry the
  // held-back commit. Like a real task workspace, LF is forced per command, not in its config.
  must(tmp, ['clone', '--quiet', '--no-local', remote, wsDir]);
  must(wsDir, ['checkout', '--quiet', '-b', BRANCH, 'origin/main']);
  fs.writeFileSync(path.join(wsDir, 'work.txt'), WORK_TEXT);
  fs.mkdirSync(path.join(wsDir, 'tests', 'heldback', ISSUE), { recursive: true });
  fs.writeFileSync(path.join(wsDir, 'tests', 'heldback', ISSUE, 'planted.sh'), 'exit 0\n');
  fs.writeFileSync(path.join(wsDir, 'pipeline.config.json'), configText('sh tools/branch-own.sh'));
  must(wsDir, ['add', '-A']);
  must(wsDir, ['commit', '--quiet', '-m', 'task work']);
  testedCommit = must(wsDir, ['rev-parse', `refs/heads/${BRANCH}`]);
  for (const p of must(wsDir, ['ls-tree', '-r', '--name-only', testedCommit]).split('\n').filter(Boolean)) {
    const blob = spawnSync('git', ['cat-file', 'blob', `${testedCommit}:${p}`], { cwd: wsDir, timeout: 60000 });
    if (blob.status !== 0) throw new Error(`fixture: cannot read ${p} at the tested commit`);
    committed[p] = blob.stdout;
  }

  // HEAD is left on ANOTHER branch, with a different work.txt, an uncommitted file and .run/.
  must(wsDir, ['checkout', '--quiet', '-b', 'scratch/elsewhere']);
  fs.writeFileSync(path.join(wsDir, 'work.txt'), 'text of the other branch\n');
  fs.writeFileSync(path.join(wsDir, 'pipeline.config.json'), configText('sh tools/head-own.sh'));
  must(wsDir, ['commit', '--quiet', '-am', 'other branch']);
  headCommit = must(wsDir, ['rev-parse', 'HEAD']);
  fs.writeFileSync(path.join(wsDir, 'stray.txt'), 'never committed\n');
  fs.mkdirSync(path.join(wsDir, '.run'));
  fs.writeFileSync(path.join(wsDir, '.run', 'issue.md'), '# app-888\n\ninvented fixture task\n');
  // A coding agent could have re-pointed origin: here it names the decoy remote.
  must(wsDir, ['remote', 'set-url', 'origin', remoteDecoy]);

  // The remote's main moves on after the fork: its newer config is not the fork point's.
  fs.writeFileSync(path.join(seed, 'pipeline.config.json'), configText('sh tools/later-main.sh'));
  must(seed, ['commit', '--quiet', '-am', 'main moved on']);
  must(seed, ['push', '--quiet', remote, 'main']);

  fixtureOk = must(remote, ['rev-parse', `refs/pipeline/heldback/${ISSUE}`]) === hbCommit
    && st(remoteAbsent, ['show-ref', '--verify', '--quiet', `refs/pipeline/heldback/${ISSUE}`]).status === 1
    && st(remoteAbsent, ['show-ref', '--verify', '--quiet', `refs/heads/refs/pipeline/heldback/${ISSUE}`]).status === 0
    && st(remoteAbsent, ['show-ref', '--verify', '--quiet', `refs/pipeline/heldback/${ISSUE}0`]).status === 0
    && must(remoteDecoy, ['rev-parse', `refs/pipeline/heldback/${ISSUE}`]) === hbDecoyCommit
    && hbDecoyCommit !== hbCommit && headCommit !== testedCommit
    && !!committed['work.txt'] && committed['work.txt'].equals(Buffer.from(WORK_TEXT))
    && st(wsDir, ['cat-file', '-e', hbCommit]).status !== 0
    && must(wsDir, ['symbolic-ref', '--short', 'HEAD']) === 'scratch/elsewhere'
    && [' ', '"', "'", '$', '&&'].every((s) => VERIFY.includes(s));
} catch (e) {
  console.log(`  # ${e.message}`);
}
check('fixture: remotes, held-back refs, workspace clone and branches are as described', fixtureOk);

// ---- calling the function -------------------------------------------------------------------
let callMs = 60000; // after one call hangs, later calls get a short limit
// One call. Resolves to { state: 'resolved'|'rejected'|'threw'|'timeout', value, error,
// isPromise, logCalls, reads (cfg properties read), calls (stub invocations it caused) }.
async function invoke({ remoteDir = remote, control = {}, afterCall = null, limitMs = 0 } = {}) {
  fs.writeFileSync(controlFile, JSON.stringify({ envNames: ENV_NAMES, ...control }));
  const before = stubCalls().length;
  const out = { state: 'pending', value: undefined, error: null, isPromise: false, logCalls: [], reads: new Set(), calls: [], before };
  const log = {
    info: (...args) => { out.logCalls.push({ level: 'info', args }); },
    error: (...args) => { out.logCalls.push({ level: 'error', args }); },
  };
  const cfgBase = {
    targetRepoRemote: remoteDir, image: IMAGE,
    // Decoys: nothing but the two properties above may be read.
    targetRepoPath: seed, verifyCommand: 'sh tools/cfg-decoy.sh', wallClockMinutes: 60, maxAttempts: 3,
  };
  const cfg = new Proxy(cfgBase, {
    get(target, key, receiver) {
      if (typeof key === 'string') out.reads.add(key);
      return Reflect.get(target, key, receiver);
    },
  });
  const ws = Object.freeze({ dir: wsDir, branch: BRANCH, forkPoint });
  let returned;
  try {
    returned = runHeldBack(cfg, { ws, issueId: ISSUE, runId: RUN_ID, timeoutMs: 120000 }, log, TRACE);
  } catch (e) {
    out.state = 'threw';
    out.error = e;
  }
  let stopAfter = null;
  if (out.state === 'pending') {
    out.isPromise = !!returned && typeof returned.then === 'function';
    if (afterCall) stopAfter = afterCall(before);
    let timer;
    const settled = await Promise.race([
      Promise.resolve(returned).then((value) => ({ state: 'resolved', value }), (error) => ({ state: 'rejected', error })),
      new Promise((resolve) => { timer = setTimeout(() => resolve({ state: 'timeout' }), limitMs || callMs); }),
    ]);
    clearTimeout(timer);
    Object.assign(out, settled);
    if (out.state === 'timeout') callMs = 5000;
  }
  if (stopAfter) stopAfter();
  out.calls = stubCalls().slice(before);
  return out;
}
const describe = (r) => (r.state === 'resolved' ? `resolved ${show(r.value)}`
  : `${r.state}${r.error ? `: ${r.error && r.error.message}` : ''}`);
const runCalls = (r) => r.calls.filter((c) => c.argv[0] === 'run');

// ---- the argument rules of criterion 3, also applied to criterion 5 -------------------------
function splitRunArgs(argv) {
  const mid = argv.slice(1, -4);
  const o = { rm: 0, name: [], network: [], w: [], v: [], unknown: [] };
  const valued = { '--name': 'name', '--network': 'network', '-w': 'w', '-v': 'v' };
  for (let i = 0; i < mid.length; i++) {
    if (mid[i] === '--rm') o.rm += 1;
    else if (valued[mid[i]] && i + 1 < mid.length) { o[valued[mid[i]]].push(mid[i + 1]); i += 1; }
    else o.unknown.push(mid[i]);
  }
  return o;
}
const END_EXPORT = ':/workspace';
const END_TESTS = `:/workspace/tests/heldback/${ISSUE}:ro`;
const NAME_RE = /^heldback-app-888-run-fix-1-[A-Za-z0-9_.-]+$/;
function checkRunArgs(tag, argv) {
  const o = splitRunArgs(argv);
  const got = show(argv);
  check(`${tag} the first argument is run`, argv[0] === 'run', got);
  check(`${tag} the last four arguments are the image, sh, -c and "<fork-point verifyCommand> tests/heldback/app-888/" as one argument, byte for byte`,
    argv.length >= 5 && same({ ...argv.slice(-4) }, { ...[IMAGE, 'sh', '-c', LAST_ARG] }), `last four: ${show(argv.slice(-4))}`);
  check(`${tag} the arguments between are exactly --rm, --name <name>, --network none, -w /workspace and two -v values`,
    o.unknown.length === 0 && o.rm === 1 && o.name.length === 1 && o.w.length === 1 && o.w[0] === '/workspace'
    && o.network.length === 1 && o.network[0] === 'none' && o.v.length === 2, got);
  check(`${tag} one -v value ends :/workspace and the other ends :/workspace/tests/heldback/app-888:ro`,
    o.v.length === 2 && o.v.filter((v) => v.endsWith(END_EXPORT)).length === 1 && o.v.filter((v) => v.endsWith(END_TESTS)).length === 1, show(o.v));
  check(`${tag} no argument is -e or starts --env`, !argv.slice(0, -1).some((a) => a === '-e' || a.startsWith('--env')), got);
  check(`${tag} no -v value contains a backslash`, o.v.length === 2 && !o.v.some((v) => v.includes('\\')), show(o.v));
  check(`${tag} the container name matches heldback-app-888-run-fix-1-<suffix>`, o.name.length === 1 && NAME_RE.test(o.name[0]), show(o.name));
  return o;
}
function checkStubEnv(tag, env) {
  check(`${tag} Docker's environment has none of the four credential variables`, CREDS.every((n) => env[n] === null), show(env));
  check(`${tag} Docker's environment has MSYS_NO_PATHCONV equal to 1`, env.MSYS_NO_PATHCONV === '1', show(env.MSYS_NO_PATHCONV));
}

function wsState() {
  let config = '';
  try { config = fs.readFileSync(path.join(wsDir, '.git', 'config')).toString('base64'); } catch { config = '<unreadable>'; }
  return {
    refs: String(st(wsDir, ['for-each-ref', '--format=%(objectname) %(refname)']).stdout),
    head: String(st(wsDir, ['symbolic-ref', 'HEAD']).stdout),
    status: String(st(wsDir, ['status', '--porcelain=v1', '--branch', '--untracked-files=all']).stdout),
    config,
  };
}

async function behaviour() {
  const stateBefore = wsState();
  const envBefore = JSON.stringify(Object.entries(process.env).sort());
  const PASS = { result: 'pass', commit: hbCommit, testedCommit };
  const FAILED = { result: 'fail', commit: hbCommit, testedCommit };
  const reads = new Set();
  const noteReads = (r) => { for (const k of r.reads) reads.add(k); };

  // ---- A1: no ref -----------------------------------------------------------------------
  {
    const rootBefore = fs.readdirSync(wsRoot).sort();
    const r = await invoke({ remoteDir: remoteAbsent });
    check('A1 no ref (decoys app-8880 and a branch ending in the ref name): the result deep-equals { result: "absent" }',
      r.state === 'resolved' && same(r.value, { result: 'absent' }), describe(r));
    check('A1 no ref: the stub was never called', r.calls.length === 0, show(r.calls.map((c) => c.argv)));
    check('A1 no ref: the workspace root has the same entries before and after',
      show(fs.readdirSync(wsRoot).sort()) === show(rootBefore), show(fs.readdirSync(wsRoot).sort()));
    const hits = r.logCalls.filter((c) => c.args.some((a) => typeof a === 'string' && a.includes('no held-back ref')));
    check('A1 no ref: exactly one log call has a message containing "no held-back ref"', hits.length === 1, show(r.logCalls));
    check('A1 no ref: that call is an info call, as (traceId, message)',
      hits.length === 1 && hits[0].level === 'info' && hits[0].args.length === 2 && hits[0].args[0] === TRACE
      && typeof hits[0].args[1] === 'string' && hits[0].args[1].includes('no held-back ref'), show(hits));

    const u = await invoke({ remoteDir: remoteMissing });
    check('A1 remote folder does not exist: the call resolves, rejects or throws (it does not hang)', u.state !== 'timeout', describe(u));
    check('A1 remote folder does not exist: it does not resolve to a result of absent or pass',
      u.state !== 'timeout' && !(u.state === 'resolved' && u.value && (u.value.result === 'absent' || u.value.result === 'pass')), describe(u));
    check('A1 remote folder does not exist: the stub has no run call', runCalls(u).length === 0, show(u.calls.map((c) => c.argv)));
  }

  // ---- A2: result and output, ref present ---------------------------------------------------
  const first = await invoke({ control: { exit: 0, stdout: 'text on standard output\n', stderr: 'text on standard error\n' } });
  noteReads(first);
  check('A2 the call returns a promise', first.isPromise, first.state);
  check('A2 stub exit 0 with text on both streams: the result deep-equals { result: "pass", commit, testedCommit }',
    first.state === 'resolved' && same(first.value, PASS), `${describe(first)} — expected ${show(PASS)}`);
  let secondName = null;
  for (const code of [1, 2, 137]) {
    const r = await invoke({ control: { exit: code } });
    noteReads(r);
    check(`A2 stub exit ${code} with nothing written: the result deep-equals { result: "fail", commit, testedCommit } (no output key)`,
      r.state === 'resolved' && same(r.value, FAILED), `${describe(r)} — expected ${show(FAILED)}`);
    if (code === 1 && runCalls(r).length === 1) secondName = splitRunArgs(runCalls(r)[0].argv).name[0];
  }
  let filler = '';
  for (let i = 0; filler.length < 5000; i++) filler += `${String(i).padStart(4, '0')}\n`;
  const written = `HEAD-MARK${filler}TAIL-MARK`;
  const tail = written.slice(-1500);
  for (const stream of ['stdout', 'stderr']) {
    const r = await invoke({ control: { exit: 1, [stream]: written } });
    noteReads(r);
    const label = stream === 'stdout' ? 'standard output' : 'standard error';
    check(`A2 stub exit 1 after HEAD-MARK, 5000 filler characters and TAIL-MARK on ${label}: output is the last 1500 characters written`,
      r.state === 'resolved' && same(r.value, { ...FAILED, output: tail }),
      r.state === 'resolved' && r.value && typeof r.value.output === 'string'
        ? `output has ${r.value.output.length} characters, starts ${show(r.value.output.slice(0, 30))}, ends ${show(r.value.output.slice(-30))}; other keys ${show({ ...r.value, output: undefined })}`
        : describe(r));
  }
  {
    const r = await invoke({ control: { exit: 1, stdout: '\n' } });
    noteReads(r);
    check('A2 stub exit 1 after writing one newline and nothing else: output is that newline',
      r.state === 'resolved' && same(r.value, { ...FAILED, output: '\n' }), describe(r));
  }
  check('A2 across these calls the only cfg properties read are targetRepoRemote and image',
    show([...reads].sort()) === show(['image', 'targetRepoRemote']), show([...reads].sort()));

  // ---- A3: the Docker call through the seam -------------------------------------------------
  check('A3 one Docker command was run, and it is a run command', first.calls.length === 1 && runCalls(first).length === 1,
    show(first.calls.map((c) => c.argv)));
  const rec = runCalls(first)[0] || { argv: [], env: {}, mounts: [] };
  const opts = checkRunArgs('A3', rec.argv);
  check('A3 two calls with the same inputs give two different container names',
    opts.name.length === 1 && typeof secondName === 'string' && secondName !== opts.name[0] && NAME_RE.test(secondName),
    show([opts.name[0], secondName]));
  checkStubEnv('A3', rec.env);
  check('A3 Docker\'s environment has the test\'s own fifth variable', rec.env[FIFTH] === SENTINELS[FIFTH], show(rec.env[FIFTH]));
  check('A3 after the calls the test\'s own environment still has all five variables',
    Object.entries(SENTINELS).every(([k, v]) => process.env[k] === v));
  {
    // Not blocking: the stub waits for a marker that only a timer of this test creates, and
    // the timer creates it only once the stub is running. A blocked event loop never fires it.
    const marker = path.join(tmp, 'release.marker');
    const r = await invoke({
      control: { waitMarker: fwd(marker) },
      limitMs: 45000,
      afterCall: (before) => {
        const poll = setInterval(() => {
          if (stubCalls().length > before) { fs.writeFileSync(marker, 'go\n'); clearInterval(poll); }
        }, 25);
        return () => clearInterval(poll);
      },
    });
    check('A3 not blocking: a timer set after the call fires while the container runs, and the result is pass',
      r.state === 'resolved' && same(r.value, PASS), describe(r));
  }
  check('A3 the runner\'s own environment is not changed by the calls',
    JSON.stringify(Object.entries(process.env).sort()) === envBefore);

  // ---- A4: what is mounted, as the stub recorded it -----------------------------------------
  {
    const exportM = rec.mounts.find((m) => m.value.endsWith(END_EXPORT));
    const testsM = rec.mounts.find((m) => m.value.endsWith(END_TESTS));
    const readable = !!exportM && !!testsM && exportM.error === null && testsM.error === null;
    check('A4 both -v host folders exist while the container runs', readable,
      show(rec.mounts.map((m) => ({ value: m.value, error: m.error }))));
    const under = (base, p) => {
      const rel = path.relative(base, path.resolve(p));
      return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)) ? rel : null;
    };
    const top = (m) => { const rel = m ? under(wsRoot, m.host) : null; return rel ? rel.split(path.sep)[0] : null; };
    check('A4 both -v host folders lie inside the workspace root, each in or at an entry whose name starts heldback-',
      !!top(exportM) && !!top(testsM) && top(exportM).startsWith('heldback-') && top(testsM).startsWith('heldback-'),
      show([exportM && exportM.host, testsM && testsM.host]));
    check('A4 the two folders are in or at two different entries of the workspace root',
      !!top(exportM) && !!top(testsM) && top(exportM) !== top(testsM), show([top(exportM), top(testsM)]));
    check('A4 neither folder is inside ws.dir',
      !!exportM && !!testsM && under(wsDir, exportM.host) === null && under(wsDir, testsM.host) === null);

    const files = (m) => (m ? m.entries.filter((e) => e.type !== 'dir') : []);
    const bytes = (m, p) => { const e = files(m).find((x) => x.path === p && x.type === 'file'); return e ? Buffer.from(e.b64, 'base64') : null; };
    const hasTop = (m, name) => !!m && m.entries.some((e) => e.path === name || e.path.startsWith(`${name}/`));
    const work = bytes(exportM, 'work.txt');
    check('A4 /workspace has work.txt with exactly the bytes committed on the branch (not HEAD\'s, no line-ending conversion)',
      !!work && work.equals(Buffer.from(WORK_TEXT)), work ? show(work.toString('utf8')) : 'work.txt is missing');
    const outside = Object.keys(committed).filter((p) => !p.startsWith(`tests/heldback/${ISSUE}/`));
    const wrong = outside.filter((p) => { const b = bytes(exportM, p); return !b || !b.equals(committed[p]); });
    check('A4 /workspace holds every other file of the tested commit byte for byte', readable && wrong.length === 0, show(wrong));
    check('A4 /workspace has no stray.txt', readable && !hasTop(exportM, 'stray.txt'));
    check('A4 /workspace has no .run', readable && !hasTop(exportM, '.run'));
    check('A4 /workspace has no .git', readable && !hasTop(exportM, '.git'));
    const extra = files(exportM).map((e) => e.path).filter((p) => !(p in committed));
    check('A4 /workspace has no file that is not in the tested commit', readable && extra.length === 0, show(extra));

    const listed = files(testsM).map((e) => e.path).concat(hasTop(testsM, '.git') ? ['.git'] : []);
    check('A4 the read-only folder\'s file list is exactly the real ref\'s files under tests/heldback/app-888/ (no planted.sh, nothing from app-8880, nothing from the decoy remote)',
      readable && show([...new Set(listed)].sort()) === show(['hidden_case.js']), show(listed));
    const hidden = bytes(testsM, 'hidden_case.js');
    check('A4 the held-back test file has exactly its committed bytes', !!hidden && hidden.equals(Buffer.from(HB_TEXT)),
      hidden ? show(hidden.toString('utf8')) : 'hidden_case.js is missing');
    check('A4 commit is the SHA the real remote lists, not the decoy origin\'s',
      first.state === 'resolved' && !!first.value && first.value.commit === hbCommit && first.value.commit !== hbDecoyCommit,
      describe(first));
    check('A4 testedCommit is refs/heads/<ws.branch>, not HEAD',
      first.state === 'resolved' && !!first.value && first.value.testedCommit === testedCommit && first.value.testedCommit !== headCommit,
      describe(first));

    const after = wsState();
    check('A4 in ws.dir the refs are what they were before the calls', after.refs === stateBefore.refs && after.head === stateBefore.head, after.refs);
    check('A4 in ws.dir the git status output is what it was before the calls', after.status === stateBefore.status, after.status);
    check('A4 in ws.dir the .git/config bytes are what they were before the calls', after.config === stateBefore.config);
    check('A4 in ws.dir .git/worktrees does not exist', !fs.existsSync(path.join(wsDir, '.git', 'worktrees')));
    check('A4 in ws.dir the held-back commit is still absent (git cat-file -e does not exit 0)',
      st(wsDir, ['cat-file', '-e', hbCommit]).status !== 0);
  }

  // ---- A5: without the seam, a fake `docker` first on PATH (Linux only) ---------------------
  if (process.platform === 'win32') {
    console.log('NOTE - A5 (Docker spawned directly, without the seam) is not exercised on Windows: a script cannot be spawned there without a shell; it runs in the Linux task container');
  } else {
    const binDir = path.join(tmp, 'path-docker-bin');
    fs.mkdirSync(binDir);
    const fake = path.join(binDir, 'docker');
    fs.writeFileSync(fake, `#!/bin/sh\nexec "${process.execPath}" "${stubFile}" "$@"\n`);
    fs.chmodSync(fake, 0o755);
    const savedPath = process.env.PATH;
    delete process.env.PIPELINE_DOCKER_CMD;
    process.env.PATH = `${binDir}${path.delimiter}${savedPath || ''}`;
    let r;
    try {
      r = await invoke({ control: { exit: 0 } });
    } finally {
      process.env.PATH = savedPath;
      process.env.PIPELINE_DOCKER_CMD = SEAM;
    }
    check('A5 without the seam, a docker on PATH that exits 0: the result is pass', r.state === 'resolved' && same(r.value, PASS), describe(r));
    check('A5 the docker on PATH was run once, with a run command', r.calls.length === 1 && runCalls(r).length === 1,
      show(r.calls.map((c) => c.argv)));
    const direct = runCalls(r)[0] || { argv: [], env: {}, mounts: [] };
    checkRunArgs('A5', direct.argv);
    checkStubEnv('A5', direct.env);
  }
}

(async () => {
  if (typeof runHeldBack === 'function' && fixtureOk) {
    try {
      await behaviour();
    } catch (e) {
      check(`the test harness ran without throwing (${e && e.stack ? String(e.stack).split('\n').slice(0, 3).join(' | ') : e})`, false);
    }
  } else {
    const why = typeof runHeldBack === 'function' ? 'the fixture could not be built' : 'runner/heldback.js does not export runHeldBack';
    for (const n of [1, 2, 3, 4]) check(`A${n} not run: ${why}`, false);
    if (process.platform === 'win32') console.log('NOTE - A5 is Linux only and is skipped on Windows');
    else check(`A5 not run: ${why}`, false);
  }

  // ---- A6: the unit suite is wired in -------------------------------------------------------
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
    }
  }

  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* best effort */ }
  process.exit(failed);
})();
