// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Shared fixture for this directory's acceptance tests (not a test itself: the verifier runs
// only the *.js files directly in the test directory). Adapted from the fixture of repo-6c0;
// nothing here imports another test directory's helper.
//
// drive() runs the REAL runOneTask from runner/run.js once, and driveQueue() the real
// runQueue, against a throwaway bare repository in the system temp folder. Nothing real is
// reached: Beads, the task container, the forge and Docker are stand-ins, set through
// PIPELINE_BD_CMD (+ a NODE_OPTIONS preload), PIPELINE_EXEC_STUB, PIPELINE_GH_CMD and
// PIPELINE_DOCKER_CMD. Every case has its own PIPELINE_WORKSPACE_ROOT and its own task
// folder, both in the temp folder, so nothing is written under the repository.
//
// runner/comments.js is always replaced by ONE stand-in function, placed in Node's module
// cache under the module's resolved path BEFORE runner/run.js is first loaded (loadRunner):
//   'real'      the stand-in passes every call through to the real module's function
//   'stand-in'  the real module is never loaded; what the stand-in does is decided by
//               setStandIn(fn), read at the time of each call, and setExported(false) takes
//               the function off the module's exports altogether.
// Either way every call is recorded with what was true AT THE TIME OF THE CALL: the
// arguments, whether `dir` existed, the commit `HEAD` named there, and how often the
// task-container stand-in had run.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

// ---- isolate from whatever launched this (an outer task container sets these) -------------
for (const k of Object.keys(process.env)) {
  if (/^(GIT_|PIPELINE_)/i.test(k) || /^(RUN_DIR|NODE_TEST_CONTEXT)$/i.test(k)) delete process.env[k];
}
const ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'accept-comments-record-')));
const home = path.join(tmp, 'home');
fs.mkdirSync(home);
const globalCfg = path.join(tmp, 'gitconfig');
fs.writeFileSync(globalCfg, '[init]\n\tdefaultBranch = main\n');
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.GIT_CONFIG_GLOBAL = globalCfg;
process.env.GIT_TERMINAL_PROMPT = '0';

// ---- small helpers --------------------------------------------------------------------------
function makeChecker() {
  const state = { failed: 0, count: 0 };
  function check(name, cond, detail) {
    state.count += 1;
    console.log(`${cond ? 'PASS' : 'FAIL'} - ${name}`);
    if (!cond) {
      state.failed += 1;
      if (detail !== undefined) console.log(`  # ${clean(detail)}`);
    }
  }
  return { check, state };
}
const fwd = (p) => String(p).replace(/\\/g, '/');
// Failure detail only; the throwaway root is cut out so no machine path reaches a log.
function clean(s) {
  return String(s).split(tmp).join('<tmp>').split(fwd(tmp)).join('<tmp>')
    .split(JSON.stringify(tmp).slice(1, -1)).join('<tmp>');
}
function show(v) {
  let s;
  try { s = JSON.stringify(v); } catch { s = undefined; }
  s = s === undefined ? String(v) : s;
  return s.length > 900 ? `${s.slice(0, 900)}...` : s;
}
// Deep equality over JSON values: same types, same key sets, arrays in order.
function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && a.length !== b.length) return false;
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b).sort();
  if (ka.length !== kb.length || ka.some((k, i) => k !== kb[i])) return false;
  return ka.every((k) => deepEqual(a[k], b[k]));
}
const own = (o, k) => !!o && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k);
const keysOf = (o) => (o && typeof o === 'object' ? Object.keys(o).sort() : []);
const quoted = (s) => `"${s}"`;
const readText = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const readLines = (p) => {
  let text = '';
  try { text = fs.readFileSync(p, 'utf8'); } catch { return []; }
  return text.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return ['<unreadable record>']; } });
};

// ---- fixed values ---------------------------------------------------------------------------
const ISSUE = 'app-888';
const RUN_ID = 'run-fixture';
const TITLE = 'invented fixture task';
const IMAGE = 'fixture-image:local';
const IMAGE_ID = `sha256:${'0123456789abcdef'.repeat(4)}`;
const PR_URL = 'https://example.invalid/pr/8';
const TS = '2026-11-03T00:00:00.000Z';
const STARTED_AT = '2026-11-03T00:00:00.000Z';
const VERIFY_COMMAND = 'sh tools/run-acceptance.sh';
const DRIVE_TIMEOUT_MS = 120000;
const SHA = /^[0-9a-f]{40}$/;

const PASS_VERIFY = { issueId: ISSUE, timestamp: TS, acceptance: 'pass', regressions: 'absent', build: 'absent' };
// Full success evidence: a passing latest attempt and a claimed verifiedCommit that the
// task-container stand-in replaces with the branch head it has just committed.
const PASS_STATUS = { issueId: ISSUE, verifiedCommit: '__HEAD__', attempts: [{ number: 1, verifierResult: 'pass', timestamp: TS }] };

// The fork point of criterion 1: two files, each with one comment line that stays and one
// that the task removes.
const REMOVED_JS = '// removed comment one';
const REMOVED_SH = '# removed shell comment';
const BASE_FILES = {
  'src/a.js': ['// kept comment one', 'const a = 1;', REMOVED_JS, 'const b = 2;', ''].join('\n'),
  'tools/b.sh': ['echo start', '# kept shell comment', REMOVED_SH, 'echo end', ''].join('\n'),
};
// What the task-container stand-in copies over the workspace before it commits.
// REMOVAL takes the two comment lines out. NO_REMOVAL takes one CODE line out of each of the
// same two files instead, so the two commits change the same paths by the same number of
// lines and differ only in whether a comment line went.
const REMOVAL = {
  'work.txt': 'work\n',
  'src/a.js': ['// kept comment one', 'const a = 1;', 'const b = 2;', ''].join('\n'),
  'tools/b.sh': ['echo start', '# kept shell comment', 'echo end', ''].join('\n'),
};
const NO_REMOVAL = {
  'work.txt': 'work\n',
  'src/a.js': ['// kept comment one', 'const a = 1;', REMOVED_JS, ''].join('\n'),
  'tools/b.sh': ['echo start', '# kept shell comment', REMOVED_SH, ''].join('\n'),
};
const NEW_FILE_ONLY = { 'work.txt': 'work\n' };
const REMOVED_VALUE = () => ({
  count: 2,
  files: [
    { path: 'src/a.js', lines: ['// removed comment one'] },
    { path: 'tools/b.sh', lines: ['# removed shell comment'] },
  ],
});

// ---- the stand-ins --------------------------------------------------------------------------
// Beads. PIPELINE_BD_CMD is the Node program itself and this file is preloaded into every
// Node child through NODE_OPTIONS, so it stands aside unless the process really is a bd call
// (a bd subcommand, never a .js script, in argv[1]). Records every argument of every call.
const bdStub = path.join(tmp, 'bd-stub.js');
fs.writeFileSync(bdStub, [
  "'use strict';",
  '(function () {',
  '  if (!process.env.H2_BD_LOG) return;',
  "  if (/\\.js$/i.test(String(process.argv[1] || ''))) return;",
  "  const sfs = require('fs');",
  "  const cmd = String(process.argv[1] || '').replace(/\\\\/g, '/').split('/').pop();",
  '  const args = [cmd].concat(process.argv.slice(2));',
  "  sfs.appendFileSync(process.env.H2_BD_LOG, JSON.stringify(args) + '\\n');",
  "  if (cmd === 'show' || cmd === 'ready') {",
  "    let answer = '[]';",
  "    try { answer = sfs.readFileSync(cmd === 'show' ? process.env.H2_BD_ISSUE : process.env.H2_BD_READY, 'utf8'); } catch (e) { /* [] */ }",
  '    sfs.writeSync(1, answer);',
  "  } else { sfs.writeSync(1, '[]'); }",
  '  process.exit(0);',
  '})();',
  '',
].join('\n'));

// Forge. Records its arguments, what the runner handed it by value, and a copy of the body
// file, then prints a fixed pull-request URL.
const ghStub = path.join(tmp, 'gh-stub.js');
fs.writeFileSync(ghStub, [
  "'use strict';",
  "const fs = require('fs');",
  'const e = process.env;',
  'let file = null;',
  "try { file = e.PR_BODY_FILE ? fs.readFileSync(e.PR_BODY_FILE, 'utf8') : null; } catch (err) { file = null; }",
  'fs.writeFileSync(e.H2_GH_RECORD, JSON.stringify({ argv: process.argv.slice(2), file,',
  '  envBody: e.PR_BODY === undefined ? null : e.PR_BODY, cli: e.PR_CLI || null,',
  '  title: e.PR_TITLE || null, branch: e.PR_BRANCH || null }));',
  `process.stdout.write(${JSON.stringify(`${PR_URL}\n`)});`,
  'process.exit(0);',
  '',
].join('\n'));

// Docker. One file per case: it answers `image inspect` with a fixed image id, and `run`
// (the held-back container) with the exit code written into the file itself.
function writeDockerStub(file, runExit) {
  fs.writeFileSync(file, [
    "'use strict';",
    `const RUN_EXIT = ${JSON.stringify(runExit)};`,
    'const argv = process.argv.slice(2);',
    "if (argv[0] === 'image' && argv[1] === 'inspect') {",
    `  process.stdout.write(${JSON.stringify(`${IMAGE_ID}\n`)});`,
    "} else if (argv[0] === 'run') {",
    "  process.stdout.write('held-back fixture output\\n');",
    '  process.exitCode = RUN_EXIT;',
    '}',
    '',
  ].join('\n'));
}

// Task container (the one stand-in that is a shell script: PIPELINE_EXEC_STUB is run by the
// runner through the host shell). It counts its runs, optionally exits 20 (a usage limit) on
// its first run and carries on only on its second, optionally moves HEAD to a branch with
// no commit, copies a prepared folder of files over the workspace, optionally commits, writes
// the commit HEAD names to a file, writes status.json and verify.json, and exits with the
// code the case chose. Every path it is handed uses forward slashes.
const execStub = path.join(tmp, 'exec-stub.sh');
fs.writeFileSync(execStub, [
  'echo ran >> "$STUB_COUNTER"',
  'mkdir -p "$RUN_DIR"',
  'RUNS=$(wc -l < "$STUB_COUNTER")',
  'if [ "$STUB_PAUSE_FIRST" = "1" ] && [ $RUNS -eq 1 ]; then exit 20; fi',
  'if [ -n "$STUB_UNBORN" ]; then git checkout -q --orphan "$STUB_UNBORN"; fi',
  'if [ -n "$STUB_OVERLAY" ]; then cp -R "$STUB_OVERLAY"/. .; fi',
  'if [ "$STUB_COMMIT" = "1" ]; then',
  '  git add -A',
  '  git -c user.email=fixture@example.invalid -c user.name=Fixture -c commit.gpgsign=false -c core.autocrlf=false commit -q -m work',
  'fi',
  'HEAD_SHA=$(git rev-parse --verify --quiet HEAD)',
  'if [ -z "$HEAD_SHA" ]; then HEAD_SHA=none; fi',
  'printf \'%s\' "$HEAD_SHA" > "$STUB_HEAD_OUT"',
  'if [ -n "$STUB_STATUS_SRC" ]; then sed -e "s/__HEAD__/$HEAD_SHA/g" "$STUB_STATUS_SRC" > "$RUN_DIR/status.json"; fi',
  'if [ -n "$STUB_VERIFY_SRC" ]; then cp "$STUB_VERIFY_SRC" "$RUN_DIR/verify.json"; fi',
  'exit "$STUB_EXIT"',
  '',
].join('\n'));

// ---- fixture git ----------------------------------------------------------------------------
const ID = ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
  '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false'];
function must(cwd, args, opts = {}) {
  const r = spawnSync('git', [...ID, ...args], { cwd, encoding: 'utf8', timeout: 60000, ...opts });
  if (r.status !== 0) throw new Error(`fixture: git ${args.join(' ')} failed: ${String(r.stderr || (r.error && r.error.message) || '').trim()}`);
  return String(r.stdout || '').trim();
}
// A parentless commit holding exactly `files` ({ 'a/b.js': 'text' }), unrelated to any branch.
function looseCommit(repo, files, message) {
  const tree = {};
  for (const [p, text] of Object.entries(files)) {
    const parts = p.split('/');
    let node = tree;
    for (const d of parts.slice(0, -1)) node = node[d] = node[d] || {};
    node[parts[parts.length - 1]] = text;
  }
  const build = (node) => must(repo, ['mktree'], {
    input: `${Object.entries(node).map(([name, v]) => (typeof v === 'string'
      ? `100644 blob ${must(repo, ['hash-object', '-w', '--stdin'], { input: v })}\t${name}`
      : `040000 tree ${build(v)}\t${name}`)).join('\n')}\n`,
  });
  return must(repo, ['commit-tree', build(tree), '-m', message]);
}
function writeFiles(base, files) {
  for (const [rel, text] of Object.entries(files)) {
    const file = path.join(base, ...rel.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
}

// ---- the recorder around runner/comments.js -------------------------------------------------
const COMMENTS_JS = path.join(ROOT, 'runner', 'comments.js');
const RUN_JS = path.join(ROOT, 'runner', 'run.js');
let calls = [];                 // the calls of the case in flight
let current = null;             // { counter } of the case in flight
let standIn = () => { throw new Error('no stand-in answer was set'); };
function record(args) {
  const first = args[0];
  const entry = {
    argCount: args.length,
    arg: first,
    keys: first && typeof first === 'object' ? Object.keys(first).sort() : null,
    dir: first && typeof first === 'object' ? first.dir : undefined,
    forkPoint: first && typeof first === 'object' ? first.forkPoint : undefined,
    dirExisted: false,
    headAtCall: '',
    execRunsAtCall: 0,
  };
  try {
    entry.dirExisted = typeof entry.dir === 'string' && fs.statSync(entry.dir).isDirectory();
  } catch { entry.dirExisted = false; }
  if (entry.dirExisted) {
    const r = spawnSync('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd: entry.dir, encoding: 'utf8', timeout: 60000 });
    entry.headAtCall = r.status === 0 ? String(r.stdout || '').trim() : 'none';
  }
  try {
    entry.execRunsAtCall = current ? fs.readFileSync(current.counter, 'utf8').split('\n').filter(Boolean).length : 0;
  } catch { entry.execRunsAtCall = 0; }
  calls.push(entry);
}

let runOneTask = null;
let runQueue = null;
let loadProblem = 'loadRunner was not called';
// kind: 'real' | 'stand-in'. Call once, before any case.
const planted = {};
function theStandIn(...args) { record(args); return standIn(...args); }
function loadRunner(kind) {
  loadProblem = '';
  try {
    const file = require.resolve(COMMENTS_JS);
    if (kind !== 'stand-in') {
      const real = require(COMMENTS_JS);
      const original = real.removedComments;
      Object.assign(planted, real);
      standIn = (...args) => original.apply(real, args);
    }
    planted.removedComments = theStandIn;
    require.cache[file] = { id: file, filename: file, loaded: true, children: [], paths: [], exports: planted };
  } catch (e) {
    loadProblem = `runner/comments.js could not be prepared: ${String(e && e.message).split('\n')[0]}`;
    return;
  }
  try {
    const m = require(RUN_JS);
    if (m && typeof m.runOneTask === 'function' && typeof m.runQueue === 'function') {
      runOneTask = m.runOneTask;
      runQueue = m.runQueue;
    } else loadProblem = 'runner/run.js does not export the functions runOneTask and runQueue';
  } catch (e) {
    loadProblem = `loading runner/run.js threw: ${String(e && e.message).split('\n')[0]}`;
  }
}
function setStandIn(fn) { standIn = fn; }
// false: the module exports no `removedComments` at all. true puts the stand-in back.
function setExported(yes) {
  if (yes) planted.removedComments = theStandIn;
  else delete planted.removedComments;
}

let hung = false; // after one case does not finish, later cases are not started

// One case. Options:
//   base           files of the fork point besides README.md and pipeline.config.json
//                  (default BASE_FILES)
//   overlay        files the task-container stand-in copies over the workspace (default
//                  REMOVAL); null copies nothing
//   commit         the stand-in commits (default true)
//   unborn         the stand-in first moves HEAD to a new branch with no commit
//   exit           the stand-in's exit code (default 0)
//   status, verify what the stand-in writes (default: full success evidence)
//   scopeRequired  the fork-point config sets scopePolicy "required"
//   allowed        with scopeRequired: the issue's allowed-files list (a string); '' = no list
//   admit          what the run-level gate answers (default true)
//   noRemote       cfg.targetRepoRemote names a folder that does not exist
//   badConfig      the fork point's pipeline.config.json is not JSON
//   noIssue        Beads answers `show` with an empty list
//   heldBack       the remote carries a held-back ref for the issue
//   dockerRunExit  the Docker stand-in's exit code on `run` (default 0)
//   pauseFirst     the stand-in exits 20 on its first run; the gate answers "resumed"
//   wallClockMinutes  the run config's value (default 60)
//   queue          drive runQueue instead of runOneTask (driveQueue sets it)
// Resolves to { name, ran, problem, row, res, lines, bd, gh, execRuns, stubHead, remoteHead,
// mainSha, wsRoot, calls, runJsonText, runJson, reportText }.
async function drive(name, opts = {}) {
  const out = {
    name, ran: false, problem: '', row: null, res: null, lines: [], bd: [], gh: null, execRuns: 0,
    stubHead: '', remoteHead: '', mainSha: '', wsRoot: '', calls: [],
    runJsonText: null, runJson: null, reportText: null,
  };
  if (typeof runOneTask !== 'function') { out.problem = loadProblem; return out; }
  if (hung) { out.problem = 'not started: an earlier case did not finish'; return out; }
  const {
    base = BASE_FILES, overlay = REMOVAL, commit = true, unborn = '', exit = 0,
    status = PASS_STATUS, verify = PASS_VERIFY, scopeRequired = false, allowed = '',
    admit = true, noRemote = false, queue = false, badConfig = false, noIssue = false,
    heldBack = false, dockerRunExit = 0, pauseFirst = false, wallClockMinutes = 60,
  } = opts;

  const dir = path.join(tmp, name);
  const remote = path.join(dir, 'remote.git');
  const seed = path.join(dir, 'seed');
  const overlayDir = path.join(dir, 'overlay');
  const logDir = path.join(dir, 'runlog');
  const taskDir = path.join(logDir, 'tasks', ISSUE);
  const wsRoot = path.join(dir, 'workspaces');
  const bdLog = path.join(dir, 'bd.jsonl');
  const ghRecord = path.join(dir, 'gh-record.json');
  const counter = path.join(dir, 'exec-counter');
  const headOut = path.join(dir, 'stub-head');
  const statusSrc = path.join(dir, 'status-src.json');
  const verifySrc = path.join(dir, 'verify-src.json');
  const issueFile = path.join(dir, 'issue.json');
  const readyFile = path.join(dir, 'ready.json');
  const dockerStub = path.join(dir, 'docker-stub.js');
  out.wsRoot = wsRoot;
  try {
    for (const d of [seed, taskDir, wsRoot, overlayDir]) fs.mkdirSync(d, { recursive: true });
    must(dir, ['init', '--quiet', '--bare', '-b', 'main', remote]);
    must(dir, ['init', '--quiet', '-b', 'main', seed]);
    fs.writeFileSync(path.join(seed, 'README.md'), 'invented fixture project\n');
    fs.writeFileSync(path.join(seed, 'pipeline.config.json'), badConfig ? '{ this is not JSON\n' : `${JSON.stringify({
      verifyCommand: VERIFY_COMMAND, defaultBranch: 'main', frozenPaths: [], dependencies: {},
      ...(scopeRequired ? { scopePolicy: 'required' } : {}),
    }, null, 2)}\n`);
    writeFiles(seed, base);
    must(seed, ['add', '-A']);
    must(seed, ['commit', '--quiet', '-m', 'seed']);
    must(seed, ['push', '--quiet', remote, 'main']);
    out.mainSha = must(dir, ['--git-dir', remote, 'rev-parse', '--verify', 'refs/heads/main']);
    if (heldBack) {
      const hb = looseCommit(seed, { [`tests/heldback/${ISSUE}/case.sh`]: 'exit 0\n' }, 'Second test set for the fixture task');
      must(seed, ['push', '--quiet', remote, `${hb}:refs/pipeline/heldback/${ISSUE}`]);
    }
    writeDockerStub(dockerStub, dockerRunExit);
    if (overlay) writeFiles(overlayDir, overlay);
    if (status) fs.writeFileSync(statusSrc, `${JSON.stringify(status)}\n`);
    if (verify) fs.writeFileSync(verifySrc, `${JSON.stringify(verify)}\n`);
    fs.writeFileSync(issueFile, noIssue ? '[]' : JSON.stringify([{
      id: ISSUE, title: TITLE,
      description: allowed
        ? `Fixture description.\n\n## Constraints\n\nAllowed implementation files: ${allowed}.`
        : 'Fixture description.',
      acceptance_criteria: '1. Fixture criterion.', design: 'DESIGN.md 4.12',
    }]));
    fs.writeFileSync(readyFile, JSON.stringify([{ id: ISSUE, title: TITLE, priority: 1, issue_type: 'task', created_at: TS }]));
    fs.writeFileSync(bdLog, '');
  } catch (e) {
    out.problem = `the fixture could not be built: ${e && e.message}`;
    return out;
  }

  const env = {
    PIPELINE_WORKSPACE_ROOT: wsRoot,
    PIPELINE_BD_CMD: process.execPath,
    NODE_OPTIONS: `--require "${fwd(bdStub)}"`,
    PIPELINE_EXEC_STUB: execStub,
    PIPELINE_GH_CMD: `${quoted(fwd(process.execPath))} ${quoted(fwd(ghStub))}`,
    PIPELINE_DOCKER_CMD: `${quoted(fwd(process.execPath))} ${quoted(fwd(dockerStub))}`,
    H2_BD_LOG: bdLog,
    H2_BD_ISSUE: issueFile,
    H2_BD_READY: readyFile,
    H2_GH_RECORD: ghRecord,
    STUB_COUNTER: fwd(counter),
    STUB_HEAD_OUT: fwd(headOut),
    STUB_OVERLAY: overlay ? fwd(overlayDir) : '',
    STUB_COMMIT: commit ? '1' : '0',
    STUB_UNBORN: unborn,
    STUB_STATUS_SRC: status ? fwd(statusSrc) : '',
    STUB_VERIFY_SRC: verify ? fwd(verifySrc) : '',
    STUB_EXIT: String(exit),
    STUB_PAUSE_FIRST: pauseFirst ? '1' : '0',
  };
  const saved = {};
  for (const k of Object.keys(env)) { saved[k] = process.env[k]; process.env[k] = env[k]; }

  const log = {
    info(t, m) { out.lines.push({ level: 'info', trace: t, message: String(m) }); },
    error(t, m) { out.lines.push({ level: 'error', trace: t, message: String(m) }); },
    runId: RUN_ID,
    dir: logDir,
    logFile: path.join(logDir, 'run.log'),
    trace: (id) => `${RUN_ID}/${id}`,
    taskDir: () => taskDir,
  };
  const cfg = {
    targetRepoPath: seed, targetRepoRemote: noRemote ? path.join(dir, 'no-such-remote.git') : remote, image: IMAGE,
    wallClockMinutes, maxAttempts: 3, probeIntervalMinutes: 15, maxPauseCycles: 96, bdTimeoutMs: 30000, concurrency: 1,
  };
  const gate = { waits: 0, cycles: 0, exhausted: false, admit: async () => admit,
    reportLimit: async () => (pauseFirst ? { resumed: true } : { resumed: false, reason: 'fixture' }) };
  calls = [];
  current = { counter };
  let timer = null;
  try {
    const settled = await Promise.race([
      Promise.resolve().then(() => (queue
        ? runQueue(cfg, log, 'tok', gate, STARTED_AT)
        : runOneTask(cfg, { id: ISSUE, title: TITLE, priority: 1 }, log, 'tok', gate)))
        .then((value) => ({ value }), (e) => ({ problem: `${queue ? 'runQueue' : 'runOneTask'} threw: ${e && e.message}` })),
      new Promise((resolve) => { timer = setTimeout(() => resolve({ hung: true }), DRIVE_TIMEOUT_MS); }),
    ]);
    if (settled.hung) {
      hung = true;
      out.problem = `${queue ? 'runQueue' : 'runOneTask'} did not finish in ${DRIVE_TIMEOUT_MS} ms`;
    } else if (settled.problem) {
      out.problem = settled.problem;
    } else if (queue) {
      out.res = settled.value && typeof settled.value === 'object' ? settled.value : null;
      out.ran = out.res !== null;
      if (!out.ran) out.problem = `runQueue resolved ${show(settled.value)}`;
    } else {
      out.row = settled.value && typeof settled.value === 'object' ? settled.value : null;
      out.ran = out.row !== null;
      if (!out.ran) out.problem = `runOneTask resolved ${show(settled.value)}`;
    }
  } finally {
    if (timer) clearTimeout(timer);
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
  out.calls = calls;
  calls = [];
  current = null;

  if (queue) {
    out.runJsonText = readText(path.join(logDir, 'run.json'));
    out.runJson = readJson(path.join(logDir, 'run.json'));
    out.reportText = readText(path.join(logDir, 'report.md'));
    const tasks = out.runJson && Array.isArray(out.runJson.tasks) ? out.runJson.tasks : [];
    out.row = tasks.length === 1 && tasks[0] && typeof tasks[0] === 'object' ? tasks[0] : null;
  }
  if (out.row && typeof out.row.branch === 'string' && fs.existsSync(remote)) {
    const r = spawnSync('git', ['--git-dir', remote, 'rev-parse', '--verify', '--quiet', `refs/heads/${out.row.branch}`],
      { encoding: 'utf8', timeout: 60000 });
    if (r.status === 0) out.remoteHead = String(r.stdout).trim();
  }
  out.bd = readLines(bdLog);
  out.gh = readJson(ghRecord);
  out.stubHead = String(readText(headOut) || '').trim();
  try { out.execRuns = fs.readFileSync(counter, 'utf8').split('\n').filter(Boolean).length; } catch { out.execRuns = 0; }
  if (process.env.DEBUG_DRIVE) {
    console.log(clean(`--- ${name}\n${out.lines.map((l) => `${l.level} ${l.message}`).join('\n')}\n${show(out.row)}\n${show(out.calls)}`));
  }
  return out;
}
const driveQueue = (name, opts = {}) => drive(name, { ...opts, queue: true });

// ---- reading a finished case ----------------------------------------------------------------
const row = (r) => r.row || {};
const notes = (r) => (Array.isArray(row(r).attemptNotes) ? row(r).attemptNotes.map(String) : []);
const bdHas = (r, word) => r.bd.some((a) => Array.isArray(a) && a.includes(word));
const bdArgs = (r) => r.bd.flat().map(String);
// Everything the forge stand-in received, as strings.
const ghTexts = (r) => (r.gh ? [...(r.gh.argv || []), r.gh.file, r.gh.envBody, r.gh.title, r.gh.branch, r.gh.cli].map((s) => String(s)) : []);

// What a finished, successful task with no held-back ref leaves behind, as literals: the two
// attempt notes, the six Beads calls and the pull-request text.
const NOTE_ONE = `run ${RUN_ID}: outcome done\n  attempt 1: pass at ${TS}\n  memory in: 0`;
const NOTE_TWO = `PR: ${PR_URL}`;
const DONE_BD_CALLS = () => [
  ['update', ISSUE, '--status', 'in_progress'],
  ['show', ISSUE, '--json'],
  ['memories', '--json'],
  ['note', ISSUE, NOTE_ONE],
  ['note', ISSUE, NOTE_TWO],
  ['close', ISSUE],
];
const DONE_PR_BODY = [
  '## Spec',
  '',
  `# ${ISSUE}: ${TITLE}`,
  '',
  'Fixture description.',
  '',
  '## Acceptance criteria',
  '1. Fixture criterion.',
  '',
  '## Design reference',
  'DESIGN.md 4.12',
  '',
  '## Change summary',
  '',
  '(no change summary produced)',
  '',
  '## Verification evidence',
  '',
  '- Acceptance tests: **pass**',
  '- Regression suite: **absent**',
  '',
  `_Pipeline run \`${RUN_ID}\` · branch \`task/${ISSUE}\` · generated, do not edit._`,
].join('\n');
// The keys of that task's row, the new key included.
const DONE_ROW_KEYS = ['activeSeconds', 'attemptNotes', 'attempts', 'branch', 'commentsRemoved', 'diffLines', 'exitCode',
  'imageId', 'issueId', 'outcome', 'pauses', 'prUrl', 'pushed', 'title', 'verification', 'verifiedCommit'];

function cleanup() {
  for (let i = 0; i < 5; i += 1) {
    try {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      return;
    } catch { /* try again; best effort */ }
  }
}

module.exports = {
  ROOT, ISSUE, RUN_ID, TITLE, IMAGE, IMAGE_ID, PR_URL, TS, STARTED_AT, SHA,
  PASS_VERIFY, PASS_STATUS, BASE_FILES, REMOVAL, NO_REMOVAL, NEW_FILE_ONLY, REMOVED_JS, REMOVED_SH, REMOVED_VALUE,
  NOTE_ONE, NOTE_TWO, DONE_BD_CALLS, DONE_PR_BODY, DONE_ROW_KEYS,
  makeChecker, show, clean, deepEqual, own, keysOf, readJson, readText,
  loadRunner, setStandIn, setExported, drive, driveQueue, cleanup,
  row, notes, bdHas, bdArgs, ghTexts,
  loadProblem: () => loadProblem,
};
