// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// The re-runnable half of repo-7sa: a task workspace never contains the held-back commit
// (DESIGN.md §3.1 "Held-back tests", change-log row `held-back-tests`).
//
// A clone from a plain folder path takes git's local optimisation by default and copies or
// hardlinks the remote's whole object store, so a commit kept under
// refs/pipeline/heldback/<id> — and every test file in it — is readable inside the
// workspace's `.git` although no ref points at it. `prepare()` must not produce such a
// workspace. The check is behavioural on purpose: the acceptance spec names `--no-local`
// as the expected means but accepts any clone that never brings those objects in, so
// nothing here pins the flag, the argv or the transport.
//
// What makes the fixture worth anything is the CONTROL, not the absence: a plain
// `git clone` of the very same remote is run first and required to CONTAIN the held-back
// commit and its blob. Without it, "the objects are absent" is equally true of a fixture
// whose remote never held them, and the suite would stay green with the work reverted.
//
// Docker-free, network-free and bd-free: throwaway git repositories under the system temp
// folder, the real `prepare()`, and the Beads seam answered by a stub. It isolates itself
// from the caller's git configuration and sets the workspace-root and Beads seams itself,
// so `scripts/test-workspace-no-local.sh` can run it with every PIPELINE_* variable
// removed.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
let failed = 0;
// `ok - ` / `not ok - ` is this repo's Node-side assertion vocabulary (the shell wrappers
// print `PASS `; scripts/sweep-assertions.js counts both). Nothing here may print a line
// starting with FAIL: the wrapper echoes this output and the frozen suite reads both
// streams for FAIL lines.
function check(name, cond) {
  console.log(`${cond ? 'ok' : 'not ok'} - ${name}`);
  if (!cond) failed = 1;
}

// ---- isolation ------------------------------------------------------------------------
// Anything the caller exported about git or the pipeline could decide the result: GIT_DIR
// would aim every fixture command at another repository, and an inherited
// PIPELINE_WORKSPACE_ROOT would scatter workspaces outside the temp root this suite
// removes. The seams this suite needs are set below, by name.
for (const k of Object.keys(process.env)) {
  if (/^(GIT_|PIPELINE_|BD_)/.test(k) || k === 'NODE_OPTIONS' || k === 'RUN_DIR'
    || k === 'NODE_TEST_CONTEXT') delete process.env[k];
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'unit-7sa-'));
const fwd = (p) => p.replace(/\\/g, '/');

// A hostile global git configuration, so the forced LF guard below is a real test: the
// reference host's own checkout is CRLF and `prepare()` must override whatever it finds.
const home = path.join(tmp, 'home');
fs.mkdirSync(home);
const globalCfg = path.join(tmp, 'gitconfig');
fs.writeFileSync(globalCfg, '[core]\n\tautocrlf = true\n');
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.GIT_CONFIG_GLOBAL = globalCfg;

// Beads seam: every bd call answers an empty list, so the memory export reaches no real
// bd and no container. `PIPELINE_BD_CMD` must be a .js file driven through process.execPath
// rather than a #!/bin/sh script — spawnSync without a shell fails such a script with
// EFTYPE on the Windows host. The `.js` guard keeps the preload inert when node is running
// an actual script (this suite included).
const bdStub = path.join(tmp, 'bd-stub.js');
fs.writeFileSync(bdStub, [
  "'use strict';",
  '(function () {',
  "  if (/\\.js$/i.test(String(process.argv[1] || ''))) return;",
  "  require('fs').writeSync(1, '[]');",
  '  process.exit(0);',
  '})();',
  '',
].join('\n'));
process.env.PIPELINE_BD_CMD = process.execPath;
process.env.NODE_OPTIONS = `--require "${fwd(bdStub)}"`;

const wsRoot = path.join(tmp, 'workspaces');
fs.mkdirSync(wsRoot);
process.env.PIPELINE_WORKSPACE_ROOT = wsRoot;

// ---- fixture --------------------------------------------------------------------------
const ID = ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
  '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false'];
function git(cwd, args, opts = {}) {
  return spawnSync('git', [...ID, ...args], { cwd, encoding: 'utf8', ...opts });
}
function must(cwd, args, opts) {
  const r = git(cwd, args, opts);
  if (r.status !== 0) throw new Error(`fixture: git ${args.join(' ')} failed: ${(r.stderr || '').trim()}`);
  return (r.stdout || '').trim();
}
// Reads are made with a bare git (no fixture identity) so nothing about the fixture's own
// settings can influence what the workspace is found to contain.
const read = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8' });

const ISSUE_ID = 'app-888';
const LF_TEXT = 'alpha\nbeta\n';
const HB_TEXT = 'console.log("held-back check HB-7sa-UNIT");\n';
const ISSUE_TEXT = `# ${ISSUE_ID}\n\ninvented fixture task\n`;
const remote = path.join(tmp, 'remote.git');
const seed = path.join(tmp, 'seed');
let mainSha = '';
let hbCommit = '';
let hbBlob = '';
let fixtureOk = false;
try {
  must(tmp, ['init', '--quiet', '--bare', '-b', 'main', remote]);
  must(tmp, ['init', '--quiet', '-b', 'main', seed]);
  fs.writeFileSync(path.join(seed, 'lf.txt'), LF_TEXT);
  must(seed, ['add', 'lf.txt']);
  must(seed, ['commit', '--quiet', '-m', 'seed']);
  mainSha = must(seed, ['rev-parse', 'HEAD']);
  must(seed, ['tag', 'v1']);

  // The held-back commit: parentless, unrelated to main, reachable from no branch and no
  // tag — exactly the shape §3.1 stores a task's withheld tests in.
  const hbFile = path.join(tmp, 'hidden_case.js');
  fs.writeFileSync(hbFile, HB_TEXT);
  hbBlob = must(seed, ['hash-object', '-w', '--no-filters', hbFile]);
  const t3 = must(seed, ['mktree'], { input: `100644 blob ${hbBlob}\thidden_case.js\n` });
  const t2 = must(seed, ['mktree'], { input: `040000 tree ${t3}\t${ISSUE_ID}\n` });
  const t1 = must(seed, ['mktree'], { input: `040000 tree ${t2}\theldback\n` });
  const t0 = must(seed, ['mktree'], { input: `040000 tree ${t1}\ttests\n` });
  hbCommit = must(seed, ['commit-tree', t0, '-m', `Held-back tests for ${ISSUE_ID}`]);

  must(seed, ['push', '--quiet', remote, 'main', 'refs/tags/v1',
    `${hbCommit}:refs/pipeline/heldback/${ISSUE_ID}`]);
  fixtureOk = must(remote, ['rev-parse', `refs/pipeline/heldback/${ISSUE_ID}`]) === hbCommit;
} catch (e) {
  check(`the fixture could not be built: ${e.message}`, false);
}
check('fixture: the remote holds main, the tag and the held-back ref', fixtureOk);

let prepare = null;
try { ({ prepare } = require(path.join(ROOT, 'runner', 'workspace.js'))); } catch { /* reported */ }
check('runner/workspace.js exports prepare', typeof prepare === 'function');

const log = { info() {}, error() {} };
// The remote is handed over as a PLAIN FOLDER PATH — the configuration that takes git's
// local optimisation, and the only one in which the defect exists at all.
const cfg = { targetRepoRemote: remote, targetRepoPath: seed, bdTimeoutMs: 30000 };
function runPrepare() {
  try {
    return prepare(cfg, ISSUE_ID, ISSUE_TEXT, log, `unit-7sa/${ISSUE_ID}`);
  } catch (e) {
    return { ok: false, reason: `threw: ${e.message}` };
  }
}

if (fixtureOk && typeof prepare === 'function') {
  // ---- controls: the ids are right, and this remote really does leak by default --------
  check('control: the remote holds the held-back commit',
    read(remote, ['cat-file', '-e', hbCommit]).status === 0);
  check('control: the remote holds the held-back test file',
    read(remote, ['cat-file', '-e', hbBlob]).status === 0);

  // The discriminating control. A default clone of this remote MUST carry the held-back
  // objects; if it does not, the absence asserted below proves nothing about prepare()
  // and this suite has stopped being able to tell the two implementations apart.
  const plain = path.join(tmp, 'plain-clone');
  const plainClone = git(tmp, ['clone', '--quiet', remote, plain]);
  check('control: a default clone of the same remote succeeds', plainClone.status === 0);
  check('control: a default clone DOES contain the held-back commit (the fixture discriminates)',
    read(plain, ['cat-file', '-e', hbCommit]).status === 0);
  check('control: a default clone DOES contain the held-back test file',
    read(plain, ['cat-file', '-e', hbBlob]).status === 0);

  // ---- the behaviour under test --------------------------------------------------------
  const r = runPrepare();
  const okDir = !!(r && r.ok === true && r.dir && fs.existsSync(path.join(r.dir, '.git')));
  check('prepare() returns ok: true with a workspace', okDir);
  if (r && r.ok !== true) check(`prepare() refused: ${r && r.reason}`, false);

  if (okDir) {
    check('the workspace does not contain the held-back commit (cat-file -e exits 1)',
      read(r.dir, ['cat-file', '-e', hbCommit]).status === 1);
    check('the workspace does not contain the held-back test file (cat-file -e exits 1)',
      read(r.dir, ['cat-file', '-e', hbBlob]).status === 1);
    // Nor by reference: borrowing the remote's object store would make every held-back
    // object readable again while `cat-file` in a freshly packed workspace looked clean.
    check('the workspace borrows no alternate object store',
      !fs.existsSync(path.join(r.dir, '.git', 'objects', 'info', 'alternates')));
    const hbPath = `${hbCommit}:tests/heldback/${ISSUE_ID}/hidden_case.js`;
    check('the held-back test file cannot be read out of the workspace by path',
      read(r.dir, ['cat-file', '-p', hbPath]).status !== 0);

    // ---- what preparation must still do, unchanged --------------------------------------
    const refs = read(r.dir, ['for-each-ref', '--format=%(refname)', 'refs/pipeline']);
    check('no ref under refs/pipeline/ in the workspace',
      refs.status === 0 && (refs.stdout || '').trim() === '');
    const tag = read(r.dir, ['rev-parse', '--verify', '--quiet', 'refs/tags/v1^{commit}']);
    check('the tag still arrives, pointing at the remote main commit',
      tag.status === 0 && (tag.stdout || '').trim() === mainSha);

    check('the returned keys are exactly branch, defaultBranch, dir, forkPoint, memoryCount, ok',
      JSON.stringify(Object.keys(r).sort())
        === JSON.stringify(['branch', 'defaultBranch', 'dir', 'forkPoint', 'memoryCount', 'ok']));
    check(`branch is task/${ISSUE_ID}`, r.branch === `task/${ISSUE_ID}`);
    check('defaultBranch is main', r.defaultBranch === 'main');
    check('forkPoint is the remote main commit', r.forkPoint === mainSha);
    check('the checked-out commit is the fork point',
      (read(r.dir, ['rev-parse', 'HEAD']).stdout || '').trim() === mainSha);
    check('the checked-out branch is the task branch',
      (read(r.dir, ['symbolic-ref', '--short', 'HEAD']).stdout || '').trim() === `task/${ISSUE_ID}`);

    let issue = null;
    try { issue = fs.readFileSync(path.join(r.dir, '.run', 'issue.md'), 'utf8'); } catch { /* null */ }
    check('.run/issue.md holds the issue text passed in', issue === ISSUE_TEXT);
    check('.run/memory.md is written beside it', fs.existsSync(path.join(r.dir, '.run', 'memory.md')));
    let exclude = '';
    try { exclude = fs.readFileSync(path.join(r.dir, '.git', 'info', 'exclude'), 'utf8'); } catch { /* '' */ }
    check('.git/info/exclude has a .run/ line', exclude.split(/\r?\n/).includes('.run/'));

    // The global configuration above sets core.autocrlf=true.
    let bytes = null;
    try { bytes = fs.readFileSync(path.join(r.dir, 'lf.txt')); } catch { /* null */ }
    check('an LF file is byte-identical in the workspace under a hostile global autocrlf',
      !!bytes && bytes.equals(Buffer.from(LF_TEXT)));
  }

  // ---- the -r2 suffix, and the second workspace is just as clean ----------------------
  let pushed = false;
  try { must(seed, ['push', '--quiet', remote, `main:refs/heads/task/${ISSUE_ID}`]); pushed = true; } catch { /* reported */ }
  check(`fixture: task/${ISSUE_ID} pushed to the remote`, pushed);
  if (pushed) {
    const r2 = runPrepare();
    check('the branch takes the -r2 suffix when the name is already on the remote',
      !!r2 && r2.ok === true && r2.branch === `task/${ISSUE_ID}-r2`);
    if (r2 && r2.ok === true && r2.dir) {
      check('the second workspace is checked out off the remote default branch',
        (read(r2.dir, ['rev-parse', 'HEAD']).stdout || '').trim() === mainSha);
      check('the held-back commit is absent from the second workspace too',
        read(r2.dir, ['cat-file', '-e', hbCommit]).status === 1);
      check('the held-back test file is absent from the second workspace too',
        read(r2.dir, ['cat-file', '-e', hbBlob]).status === 1);
    }
  }
}

try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ }
process.exit(failed);
