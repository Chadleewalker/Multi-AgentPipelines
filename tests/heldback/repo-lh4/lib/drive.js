// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Fixture for criterion 4 of the repo-lh4 acceptance tests (not a test itself: the verifier
// runs only the *.js files directly in tests/acceptance/repo-lh4/). It is the fixture of
// tests/acceptance/repo-6c0/lib/harness.js, copied here so this folder needs no other.
//
// drive() runs the REAL runOneTask from runner/run.js — and through it the real
// runner/heldback.js and runner/publish.js — once, against a throwaway bare repository in the
// system temp folder. Nothing real is reached: Beads, the task container, the forge and Docker
// are all stubs, set through PIPELINE_BD_CMD (+ a NODE_OPTIONS preload), PIPELINE_EXEC_STUB,
// PIPELINE_GH_CMD and PIPELINE_DOCKER_CMD. Each case has its own PIPELINE_WORKSPACE_ROOT and
// its own task folder, both in the temp folder, so nothing is written under the repository.
'use strict';
// First: deletes every inherited GIT_* and PIPELINE_* variable, RUN_DIR and NODE_TEST_CONTEXT.
const { ROOT, show } = require('./common');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'accept-lh4-')));
const home = path.join(tmp, 'home');
fs.mkdirSync(home);
const globalCfg = path.join(tmp, 'gitconfig');
fs.writeFileSync(globalCfg, '[init]\n\tdefaultBranch = main\n');
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.GIT_CONFIG_GLOBAL = globalCfg;

const fwd = (p) => String(p).replace(/\\/g, '/');
const quoted = (s) => `"${s}"`;
const readLines = (p) => {
  let text = '';
  try { text = fs.readFileSync(p, 'utf8'); } catch { return []; }
  return text.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return ['<unreadable record>']; } });
};

// ---- fixed values ---------------------------------------------------------------------------
const ISSUE = 'zeta-9.2';
const RUN_ID = 'run-fixture';
const TITLE = 'invented fixture task';
const IMAGE = 'fixture-image:local';
const IMAGE_ID = `sha256:${'0123456789abcdef'.repeat(4)}`;
const PR_URL = 'https://example.invalid/pr/9';
const TS = '2026-11-03T00:00:00.000Z';
const VERIFY_COMMAND = 'sh tools/run-acceptance.sh';
const HB_FILE = 'hb-fixture-case.sh';
const DRIVE_TIMEOUT_MS = 120000;

// verify.json names a regression result, so the body has a `- Regression suite:` line.
const PASS_VERIFY = { issueId: ISSUE, timestamp: TS, acceptance: 'pass', regressions: 'pass', build: 'pass' };
// Full success evidence: a passing latest attempt and a claimed verifiedCommit that the
// task-container stub replaces with the branch head it has just committed.
const PASS_STATUS = { issueId: ISSUE, verifiedCommit: '__HEAD__', attempts: [{ number: 1, verifierResult: 'fail', timestamp: TS }, { number: 2, verifierResult: 'pass', timestamp: TS }] };

// ---- the four stubs -------------------------------------------------------------------------
// Beads. PIPELINE_BD_CMD is the Node program itself and this file is preloaded into every
// Node child through NODE_OPTIONS, so it stands aside unless the process really is a bd call
// (a bd subcommand, never a .js script, in argv[1]).
const bdStub = path.join(tmp, 'bd-stub.js');
fs.writeFileSync(bdStub, [
  "'use strict';",
  '(function () {',
  "  if (/\\.js$/i.test(String(process.argv[1] || ''))) return;",
  "  const sfs = require('fs');",
  "  const cmd = String(process.argv[1] || '').replace(/\\\\/g, '/').split('/').pop();",
  '  const args = [cmd].concat(process.argv.slice(2));',
  "  if (process.env.H5A_BD_LOG) sfs.appendFileSync(process.env.H5A_BD_LOG, JSON.stringify(args) + '\\n');",
  "  if (cmd === 'show') {",
  "    let issue = '[]';",
  "    try { issue = sfs.readFileSync(process.env.H5A_BD_ISSUE, 'utf8'); } catch (e) { /* [] */ }",
  '    sfs.writeSync(1, issue);',
  "  } else { sfs.writeSync(1, '[]'); }",
  '  process.exit(0);',
  '})();',
  '',
].join('\n'));

// Forge. Appends ONE record per call — the body handed over by value (PR_BODY) and the content
// of the file named by PR_BODY_FILE — then prints a fixed pull-request URL.
const ghStub = path.join(tmp, 'gh-stub.js');
fs.writeFileSync(ghStub, [
  "'use strict';",
  "const fs = require('fs');",
  'const e = process.env;',
  'let file = null;',
  "try { file = e.PR_BODY_FILE ? fs.readFileSync(e.PR_BODY_FILE, 'utf8') : null; } catch (err) { file = null; }",
  'fs.appendFileSync(e.H5A_GH_RECORD, JSON.stringify({ file,',
  '  envBody: e.PR_BODY === undefined ? null : e.PR_BODY, cli: e.PR_CLI || null,',
  "  title: e.PR_TITLE || null, branch: e.PR_BRANCH || null }) + '\\n');",
  `process.stdout.write(${JSON.stringify(`${PR_URL}\n`)});`,
  'process.exit(0);',
  '',
].join('\n'));

// Task container. Commits work.txt, writes status.json and verify.json, exits 0.
const execStub = path.join(tmp, 'exec-stub.sh');
fs.writeFileSync(execStub, [
  'echo ran >> "$STUB_COUNTER"',
  'mkdir -p "$RUN_DIR"',
  'echo work > work.txt',
  'git add work.txt',
  'git -c user.email=fixture@example.invalid -c user.name=Fixture -c commit.gpgsign=false commit -q -m work',
  'HEAD_SHA=$(git rev-parse HEAD)',
  'sed -e "s/__HEAD__/$HEAD_SHA/g" "$STUB_STATUS_SRC" > "$RUN_DIR/status.json"',
  'cp "$STUB_VERIFY_SRC" "$RUN_DIR/verify.json"',
  'exit 0',
  '',
].join('\n'));

// Docker. Its log path and its exit code are written into the file itself.
function writeDockerStub(file, logFile, runExit) {
  fs.writeFileSync(file, [
    "'use strict';",
    "const fs = require('fs');",
    `const LOG = ${JSON.stringify(fwd(logFile))};`,
    `const RUN_EXIT = ${JSON.stringify(runExit)};`,
    'const argv = process.argv.slice(2);',
    "fs.appendFileSync(LOG, JSON.stringify(argv) + '\\n');",
    "if (argv[0] === 'image' && argv[1] === 'inspect') {",
    `  process.stdout.write(${JSON.stringify(`${IMAGE_ID}\n`)});`,
    "} else if (argv[0] === 'run') {",
    // No process.exit(): the process ends by itself once the stream is flushed.
    "  process.stdout.write('held-back stub ran\\n');",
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

// One case. Options:
//   ref            true (default): the remote has refs/pipeline/heldback/<issue>; false: it has none
//   dockerRunExit  the Docker stub's exit code on `run` (default 0)
// Resolves, and never rejects, to { name, ran, problem, row, lines, gh, docker, execRuns, wsRoot }.
// `gh` is the list of records the forge stub appended, one per call.
async function drive(name, opts = {}) {
  const out = { name, ran: false, problem: '', row: null, lines: [], gh: [], docker: [], execRuns: 0, wsRoot: '' };
  if (typeof runOneTask !== 'function') { out.problem = loadProblem; return out; }
  const { ref = true, dockerRunExit = 0 } = opts;

  const dir = path.join(tmp, name);
  const remote = path.join(dir, 'remote.git');
  const seed = path.join(dir, 'seed');
  const taskDir = path.join(dir, 'task');
  const wsRoot = path.join(dir, 'workspaces');
  const bdLog = path.join(dir, 'bd.jsonl');
  const dockerLog = path.join(dir, 'docker.jsonl');
  const dockerStub = path.join(dir, 'docker-stub.js');
  const ghRecord = path.join(dir, 'gh-record.jsonl');
  const counter = path.join(dir, 'exec-counter');
  const statusSrc = path.join(dir, 'status-src.json');
  const verifySrc = path.join(dir, 'verify-src.json');
  const issueFile = path.join(dir, 'issue.json');
  out.wsRoot = wsRoot;
  try {
    for (const d of [seed, taskDir, wsRoot]) fs.mkdirSync(d, { recursive: true });
    must(dir, ['init', '--quiet', '--bare', '-b', 'main', remote]);
    must(dir, ['init', '--quiet', '-b', 'main', seed]);
    fs.writeFileSync(path.join(seed, 'README.md'), 'invented fixture project\n');
    fs.writeFileSync(path.join(seed, 'pipeline.config.json'), `${JSON.stringify({
      verifyCommand: VERIFY_COMMAND, defaultBranch: 'main', frozenPaths: [], dependencies: {},
    }, null, 2)}\n`);
    must(seed, ['add', '-A']);
    must(seed, ['commit', '--quiet', '-m', 'seed']);
    must(seed, ['push', '--quiet', remote, 'main']);
    if (ref) {
      const hbCommit = looseCommit(seed, {
        [`tests/heldback/${ISSUE}/${HB_FILE}`]: 'echo "held-back fixture check"\nexit 0\n',
      }, `Second test set for ${ISSUE}`);
      must(seed, ['push', '--quiet', remote, `${hbCommit}:refs/pipeline/heldback/${ISSUE}`]);
    }
    fs.writeFileSync(statusSrc, `${JSON.stringify(PASS_STATUS)}\n`);
    fs.writeFileSync(verifySrc, `${JSON.stringify(PASS_VERIFY)}\n`);
    fs.writeFileSync(issueFile, JSON.stringify([{
      id: ISSUE, title: TITLE, description: 'Fixture description.',
      acceptance_criteria: '1. Fixture criterion.', design: 'DESIGN.md 4.4',
    }]));
    fs.writeFileSync(bdLog, '');
    fs.writeFileSync(dockerLog, '');
    writeDockerStub(dockerStub, dockerLog, dockerRunExit);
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
    H5A_BD_LOG: bdLog,
    H5A_BD_ISSUE: issueFile,
    H5A_GH_RECORD: ghRecord,
    STUB_COUNTER: fwd(counter),
    STUB_STATUS_SRC: fwd(statusSrc),
    STUB_VERIFY_SRC: fwd(verifySrc),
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
    wallClockMinutes: 60, maxAttempts: 3, probeIntervalMinutes: 15, maxPauseCycles: 96, concurrency: 1,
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

  out.gh = readLines(ghRecord);
  out.docker = readLines(dockerLog);
  try { out.execRuns = fs.readFileSync(counter, 'utf8').split('\n').filter(Boolean).length; } catch { out.execRuns = 0; }
  if (process.env.DEBUG_DRIVE) {
    console.log(`--- ${name}\n${out.lines.map((l) => `${l.level} ${l.message}`).join('\n')}\n${show(out.row)}`);
  }
  return out;
}

function cleanup() {
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* best effort */ }
}

module.exports = { ISSUE, RUN_ID, TITLE, PR_URL, drive, cleanup, loadProblem: () => loadProblem };
