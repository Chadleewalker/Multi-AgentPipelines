// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Shared fixture for the repo-6c0 acceptance tests (not a test itself: the verifier runs only
// the *.js files directly in tests/acceptance/repo-6c0/).
//
// drive() runs the REAL runOneTask from runner/run.js — and through it the real
// runner/heldback.js — once, against a throwaway bare repository in the system temp folder.
// Nothing real is reached: Beads, the task container, the forge and Docker are all stubs,
// set through PIPELINE_BD_CMD (+ a NODE_OPTIONS preload), PIPELINE_EXEC_STUB, PIPELINE_GH_CMD
// and PIPELINE_DOCKER_CMD. Every case has its own PIPELINE_WORKSPACE_ROOT and its own task
// folder, both in the temp folder, so nothing is written under the repository.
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
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'accept-6c0-')));
const home = path.join(tmp, 'home');
fs.mkdirSync(home);
const globalCfg = path.join(tmp, 'gitconfig');
fs.writeFileSync(globalCfg, '[init]\n\tdefaultBranch = main\n');
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.GIT_CONFIG_GLOBAL = globalCfg;

// ---- small helpers --------------------------------------------------------------------------
function makeChecker() {
  const state = { failed: 0, count: 0 };
  function check(name, cond, detail) {
    state.count += 1;
    console.log(`${cond ? 'ok' : 'FAIL'} - ${name}`);
    if (!cond) {
      state.failed += 1;
      if (detail !== undefined) console.log(`  # ${detail}`);
    }
  }
  return { check, state };
}
function show(v) {
  let s;
  try { s = JSON.stringify(v); } catch { s = undefined; }
  s = s === undefined ? String(v) : s;
  return s.length > 900 ? `${s.slice(0, 900)}...` : s;
}
// Key-order-independent deep equality over JSON values.
function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b).sort();
  if (ka.length !== kb.length || ka.some((k, i) => k !== kb[i])) return false;
  return ka.every((k) => deepEqual(a[k], b[k]));
}
const fwd = (p) => String(p).replace(/\\/g, '/');
const quoted = (s) => `"${s}"`;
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
const VERIFY_COMMAND = 'sh tools/run-acceptance.sh';
const HB_FILE = 'hb-secret-name.sh';
const MARKERS = ['hb-secret-name', 'HB-CONTENT-MARK', 'HB-OUTPUT-MARK'];
// Exactly what the Docker stub writes on `run`, before it exits.
const RUN_TEXT = `${HB_FILE}\nHB-CONTENT-MARK\nHB-OUTPUT-MARK\n`;
const DRIVE_TIMEOUT_MS = 120000;

const PASS_VERIFY = { issueId: ISSUE, timestamp: TS, acceptance: 'pass', regressions: 'absent', build: 'absent' };
// Full success evidence: a passing latest attempt and a claimed verifiedCommit that the
// task-container stub replaces with the branch head it has just committed.
const PASS_STATUS = { issueId: ISSUE, verifiedCommit: '__HEAD__', attempts: [{ number: 1, verifierResult: 'pass', timestamp: TS }] };

// ---- the four stubs -------------------------------------------------------------------------
// Beads. PIPELINE_BD_CMD is the Node program itself and this file is preloaded into every
// Node child through NODE_OPTIONS, so it stands aside unless the process really is a bd call
// (a bd subcommand, never a .js script, in argv[1]). Records every argument of every call.
const bdStub = path.join(tmp, 'bd-stub.js');
fs.writeFileSync(bdStub, [
  "'use strict';",
  '(function () {',
  "  if (/\\.js$/i.test(String(process.argv[1] || ''))) return;",
  "  const sfs = require('fs');",
  "  const cmd = String(process.argv[1] || '').replace(/\\\\/g, '/').split('/').pop();",
  '  const args = [cmd].concat(process.argv.slice(2));',
  "  if (process.env.H3_BD_LOG) sfs.appendFileSync(process.env.H3_BD_LOG, JSON.stringify(args) + '\\n');",
  "  if (cmd === 'show') {",
  "    let issue = '[]';",
  "    try { issue = sfs.readFileSync(process.env.H3_BD_ISSUE, 'utf8'); } catch (e) { /* [] */ }",
  '    sfs.writeSync(1, issue);',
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
  'fs.writeFileSync(e.H3_GH_RECORD, JSON.stringify({ argv: process.argv.slice(2), file,',
  '  envBody: e.PR_BODY === undefined ? null : e.PR_BODY, cli: e.PR_CLI || null,',
  '  title: e.PR_TITLE || null, branch: e.PR_BRANCH || null }));',
  `process.stdout.write(${JSON.stringify(`${PR_URL}\n`)});`,
  'process.exit(0);',
  '',
].join('\n'));

// Task container. Appends to a counter file each time it runs, commits work.txt (and one more
// path when asked), writes status.json and verify.json, optionally renames the bare remote's
// folder, and exits with the code the case chose.
const execStub = path.join(tmp, 'exec-stub.sh');
fs.writeFileSync(execStub, [
  'echo ran >> "$STUB_COUNTER"',
  'mkdir -p "$RUN_DIR"',
  'echo work > work.txt',
  'git add work.txt',
  'if [ -n "$STUB_EXTRA" ]; then echo extra > "$STUB_EXTRA"; git add "$STUB_EXTRA"; fi',
  'git -c user.email=fixture@example.invalid -c user.name=Fixture -c commit.gpgsign=false commit -q -m work',
  'HEAD_SHA=$(git rev-parse HEAD)',
  'sed -e "s/__HEAD__/$HEAD_SHA/g" "$STUB_STATUS_SRC" > "$RUN_DIR/status.json"',
  'cp "$STUB_VERIFY_SRC" "$RUN_DIR/verify.json"',
  'if [ -n "$STUB_RENAME_FROM" ]; then mv "$STUB_RENAME_FROM" "$STUB_RENAME_TO"; fi',
  'exit "$STUB_EXIT"',
  '',
].join('\n'));

// Docker. One file per case; its log path and its exit codes are written into the file
// itself, and it reads no inherited variable for either.
function writeDockerStub(file, logFile, runExit, exitAll) {
  fs.writeFileSync(file, [
    "'use strict';",
    "const fs = require('fs');",
    `const LOG = ${JSON.stringify(fwd(logFile))};`,
    `const RUN_EXIT = ${JSON.stringify(runExit)};`,
    `const EXIT_ALL = ${JSON.stringify(exitAll)};`,
    'const argv = process.argv.slice(2);',
    "fs.appendFileSync(LOG, JSON.stringify(argv) + '\\n');",
    'if (EXIT_ALL !== null) {',
    '  process.exitCode = EXIT_ALL;',
    "} else if (argv[0] === 'image' && argv[1] === 'inspect') {",
    `  process.stdout.write(${JSON.stringify(`${IMAGE_ID}\n`)});`,
    "} else if (argv[0] === 'run') {",
    // No process.exit(): the process ends by itself once the stream is flushed.
    `  process.stdout.write(${JSON.stringify(RUN_TEXT)});`,
    '  process.exitCode = RUN_EXIT;',
    '}',
    '',
  ].join('\n'));
}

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
    for (const dir of parts.slice(0, -1)) node = node[dir] = node[dir] || {};
    node[parts[parts.length - 1]] = text;
  }
  const build = (node) => must(repo, ['mktree'], {
    input: `${Object.entries(node).map(([name, v]) => (typeof v === 'string'
      ? `100644 blob ${must(repo, ['hash-object', '-w', '--stdin'], { input: v })}\t${name}`
      : `040000 tree ${build(v)}\t${name}`)).join('\n')}\n`,
  });
  return must(repo, ['commit-tree', build(tree), '-m', message]);
}

// ---- the code under test --------------------------------------------------------------------
let runOneTask = null;
let loadProblem = '';
try {
  const m = require(path.join(ROOT, 'runner', 'run.js'));
  if (m && typeof m.runOneTask === 'function') runOneTask = m.runOneTask;
  else loadProblem = 'runner/run.js does not export a function runOneTask';
} catch (e) {
  loadProblem = `loading runner/run.js threw: ${String(e && e.message).split('\n')[0]}`;
}

let hung = false; // after one case does not finish, later cases are not started

// One case. Options:
//   ref            'present' (default) | 'none' | 'no-tests'
//   exit           the task-container stub's exit code (default 0)
//   status, verify what the stub writes (default: full success evidence)
//   dockerRunExit  the Docker stub's exit code on `run` (default 0)
//   dockerExitAll  when a number, the Docker stub exits with it on EVERY call
//   renameRemote   the task-container stub renames the bare remote just before exiting
//   extraPath      one more path the task-container stub commits
//   scopeRequired  the fork-point config sets scopePolicy "required" and the issue allows
//                  only work.txt
//   wallClockMinutes  the run config's value (default 60)
// Resolves to { name, ran, problem, row, lines, bd, docker, gh, execRuns, hbCommit,
// remoteHead, remote }.
async function drive(name, opts = {}) {
  const out = {
    name, ran: false, problem: '', row: null, lines: [], bd: [], docker: [], gh: null,
    execRuns: 0, hbCommit: '', remoteHead: '', remote: '',
  };
  if (typeof runOneTask !== 'function') { out.problem = loadProblem; return out; }
  if (hung) { out.problem = 'not started: an earlier case did not finish'; return out; }
  const {
    ref = 'present', exit = 0, status = PASS_STATUS, verify = PASS_VERIFY, dockerRunExit = 0,
    dockerExitAll = null, renameRemote = false, extraPath = '', scopeRequired = false, wallClockMinutes = 60,
  } = opts;

  const dir = path.join(tmp, name);
  const remote = path.join(dir, 'remote.git');
  const moved = path.join(dir, 'remote-renamed.git');
  const seed = path.join(dir, 'seed');
  const taskDir = path.join(dir, 'task');
  const wsRoot = path.join(dir, 'workspaces');
  const bdLog = path.join(dir, 'bd.jsonl');
  const dockerLog = path.join(dir, 'docker.jsonl');
  const dockerStub = path.join(dir, 'docker-stub.js');
  const ghRecord = path.join(dir, 'gh-record.json');
  const counter = path.join(dir, 'exec-counter');
  const statusSrc = path.join(dir, 'status-src.json');
  const verifySrc = path.join(dir, 'verify-src.json');
  const issueFile = path.join(dir, 'issue.json');
  try {
    for (const d of [seed, taskDir, wsRoot]) fs.mkdirSync(d, { recursive: true });
    must(dir, ['init', '--quiet', '--bare', '-b', 'main', remote]);
    must(dir, ['init', '--quiet', '-b', 'main', seed]);
    fs.writeFileSync(path.join(seed, 'README.md'), 'invented fixture project\n');
    fs.writeFileSync(path.join(seed, 'pipeline.config.json'), `${JSON.stringify({
      verifyCommand: VERIFY_COMMAND, defaultBranch: 'main', frozenPaths: [], dependencies: {},
      ...(scopeRequired ? { scopePolicy: 'required' } : {}),
    }, null, 2)}\n`);
    must(seed, ['add', '-A']);
    must(seed, ['commit', '--quiet', '-m', 'seed']);
    must(seed, ['push', '--quiet', remote, 'main']);
    if (ref === 'present') {
      out.hbCommit = looseCommit(seed, {
        [`tests/heldback/${ISSUE}/${HB_FILE}`]: 'echo "held-back check HB-CONTENT-MARK"\nexit 0\n',
      }, 'Second test set for app-888');
    } else if (ref === 'no-tests') {
      out.hbCommit = looseCommit(seed, {
        [`tests/heldback/${ISSUE}0/other-case.sh`]: 'exit 0\n',
        'notes/readme.txt': 'no file for app-888 in this commit\n',
      }, 'A commit without tests for app-888');
    }
    if (out.hbCommit) must(seed, ['push', '--quiet', remote, `${out.hbCommit}:refs/pipeline/heldback/${ISSUE}`]);
    fs.writeFileSync(statusSrc, `${JSON.stringify(status)}\n`);
    fs.writeFileSync(verifySrc, `${JSON.stringify(verify)}\n`);
    fs.writeFileSync(issueFile, JSON.stringify([{
      id: ISSUE, title: TITLE,
      description: scopeRequired
        ? 'Fixture description.\n\n## Constraints\n\nAllowed implementation files: work.txt.'
        : 'Fixture description.',
      acceptance_criteria: '1. Fixture criterion.', design: 'DESIGN.md 4.4',
    }]));
    fs.writeFileSync(bdLog, '');
    fs.writeFileSync(dockerLog, '');
    writeDockerStub(dockerStub, dockerLog, dockerRunExit, dockerExitAll);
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
    H3_BD_LOG: bdLog,
    H3_BD_ISSUE: issueFile,
    H3_GH_RECORD: ghRecord,
    STUB_COUNTER: fwd(counter),
    STUB_STATUS_SRC: fwd(statusSrc),
    STUB_VERIFY_SRC: fwd(verifySrc),
    STUB_EXIT: String(exit),
    STUB_EXTRA: extraPath,
    STUB_RENAME_FROM: renameRemote ? fwd(remote) : '',
    STUB_RENAME_TO: renameRemote ? fwd(moved) : '',
  };
  const saved = {};
  for (const k of Object.keys(env)) { saved[k] = process.env[k]; process.env[k] = env[k]; }

  // The log object has only info, error, runId, trace and taskDir.
  const log = {
    info(t, m) { out.lines.push({ level: 'info', trace: t, message: String(m) }); },
    error(t, m) { out.lines.push({ level: 'error', trace: t, message: String(m) }); },
    runId: RUN_ID,
    trace: (id) => `${RUN_ID}/${id}`,
    taskDir: () => taskDir,
  };
  const cfg = {
    targetRepoPath: seed, targetRepoRemote: remote, image: IMAGE,
    wallClockMinutes, maxAttempts: 3, probeIntervalMinutes: 15, maxPauseCycles: 96, concurrency: 1,
  };
  const gate = { waits: 0, cycles: 0, exhausted: false, admit: async () => true,
    reportLimit: async () => ({ resumed: false, exhausted: true }) };
  let timer = null;
  try {
    const settled = await Promise.race([
      Promise.resolve().then(() => runOneTask(cfg, { id: ISSUE, title: TITLE, priority: 1 }, log, 'tok', gate))
        .then((row) => ({ row }), (e) => ({ problem: `runOneTask threw: ${e && e.message}` })),
      new Promise((resolve) => { timer = setTimeout(() => resolve({ hung: true }), DRIVE_TIMEOUT_MS); }),
    ]);
    if (settled.hung) {
      hung = true;
      out.problem = `runOneTask did not finish in ${DRIVE_TIMEOUT_MS} ms`;
    } else if (settled.problem) {
      out.problem = settled.problem;
    } else {
      out.row = settled.row && typeof settled.row === 'object' ? settled.row : null;
      out.ran = out.row !== null;
      if (!out.ran) out.problem = `runOneTask resolved ${show(settled.row)}`;
    }
  } finally {
    if (timer) clearTimeout(timer);
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }

  out.remote = fs.existsSync(remote) ? remote : moved;
  if (out.row && typeof out.row.branch === 'string') {
    const r = spawnSync('git', ['--git-dir', out.remote, 'rev-parse', '--verify', '--quiet', `refs/heads/${out.row.branch}`],
      { encoding: 'utf8', timeout: 60000 });
    if (r.status === 0) out.remoteHead = String(r.stdout).trim();
  }
  out.bd = readLines(bdLog);
  out.docker = readLines(dockerLog);
  out.gh = readJson(ghRecord);
  try { out.execRuns = fs.readFileSync(counter, 'utf8').split('\n').filter(Boolean).length; } catch { out.execRuns = 0; }
  if (process.env.DEBUG_DRIVE) {
    console.log(`--- ${name}\n${out.lines.map((l) => `${l.level} ${l.message}`).join('\n')}\n${show(out.row)}`);
  }
  return out;
}

// ---- reading a finished case ----------------------------------------------------------------
const row = (r) => r.row || {};
const notes = (r) => (Array.isArray(row(r).attemptNotes) ? row(r).attemptNotes.map(String) : []);
const dockerRuns = (r) => r.docker.filter((a) => Array.isArray(a) && a[0] === 'run');
const bdNotes = (r) => r.bd.filter((a) => Array.isArray(a) && a[0] === 'note');
const bdHas = (r, word) => r.bd.some((a) => Array.isArray(a) && a.includes(word));
const bdArgs = (r) => r.bd.flat().map(String);
const logHas = (r, text) => r.lines.some((l) => l.message.includes(text));

function cleanup() {
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* best effort */ }
}

module.exports = {
  ROOT, ISSUE, RUN_ID, TITLE, IMAGE, IMAGE_ID, PR_URL, TS, VERIFY_COMMAND, HB_FILE, MARKERS, RUN_TEXT,
  PASS_VERIFY, PASS_STATUS,
  makeChecker, show, deepEqual, readJson, drive, cleanup,
  row, notes, dockerRuns, bdNotes, bdHas, bdArgs, logHas,
  loadProblem: () => loadProblem,
};
