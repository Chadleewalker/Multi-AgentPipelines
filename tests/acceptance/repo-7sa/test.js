// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Frozen acceptance test — repo-7sa: a task workspace never contains the held-back commit
// (DESIGN.md 3.1 "Held-back tests", change-log row `held-back-tests`).
//
// A clone from a plain folder path links the remote's whole object store, so a commit stored
// under refs/pipeline/heldback/<id> — and the test files in it — is readable inside the
// workspace's .git although no ref points at it. After this task it is not.
//
// Docker-free and network-free: throwaway git repositories in the system temp folder, the
// real prepare() from runner/workspace.js, and the Beads seam stubbed.
//
//   A1  the held-back commit and its test file are absent from the workspace
//   A2  [guard] no refs/pipeline/ ref in the workspace; tags still arrive
//   A3  [guard] the returned fields, the task branch, .run/issue.md and the .run/ exclusion
//   A4  [guard] forced LF line endings survive a hostile global git setting
//   A5  [guard] the -r2 suffix when the task branch already exists on the remote
//   A6  the new unit suite is wired in (a wiring check; A1 is the proof of behaviour)
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..', '..');
let failed = 0;
function check(name, cond) {
  console.log(`${cond ? 'ok' : 'FAIL'} - ${name}`);
  if (!cond) failed = 1;
}

// ---- isolate from whatever launched this (an outer task container sets these) -------------
const OUTER_ENV = { ...process.env };
for (const k of Object.keys(process.env)) {
  if (/^(GIT_|PIPELINE_)/.test(k) || k === 'RUN_DIR' || k === 'NODE_TEST_CONTEXT') delete process.env[k];
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'accept-7sa-'));
const fwd = (p) => p.replace(/\\/g, '/');

// A hostile global git config: prepare() must force LF regardless (A4).
const home = path.join(tmp, 'home');
fs.mkdirSync(home);
const globalCfg = path.join(tmp, 'gitconfig');
fs.writeFileSync(globalCfg, '[core]\n\tautocrlf = true\n');
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.GIT_CONFIG_GLOBAL = globalCfg;

// Beads seam: every bd call answers an empty list, so nothing reaches a real bd or Docker.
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

// Fixture git commands: explicit identity, no line-ending conversion.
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

// ---- fixture: a bare remote given as a PLAIN FOLDER PATH ------------------------------------
const LF_TEXT = 'alpha\nbeta\n';
const HB_TEXT = 'console.log("held-back check HB-7sa-CONTENT");\n';
const ISSUE_TEXT = '# app-888\n\ninvented fixture task\n';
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

  // The held-back commit: parentless, unrelated to main, reachable from no branch or tag.
  const hbFile = path.join(tmp, 'hidden_case.js');
  fs.writeFileSync(hbFile, HB_TEXT);
  hbBlob = must(seed, ['hash-object', '-w', '--no-filters', hbFile]);
  const t3 = must(seed, ['mktree'], { input: `100644 blob ${hbBlob}\thidden_case.js\n` });
  const t2 = must(seed, ['mktree'], { input: `040000 tree ${t3}\tapp-888\n` });
  const t1 = must(seed, ['mktree'], { input: `040000 tree ${t2}\theldback\n` });
  const t0 = must(seed, ['mktree'], { input: `040000 tree ${t1}\ttests\n` });
  hbCommit = must(seed, ['commit-tree', t0, '-m', 'Held-back tests for app-888']);

  must(seed, ['push', '--quiet', remote, 'main', 'refs/tags/v1',
    `${hbCommit}:refs/pipeline/heldback/app-888`]);
  fixtureOk = must(remote, ['rev-parse', 'refs/pipeline/heldback/app-888']) === hbCommit;
} catch (e) {
  console.log(`FAIL - fixture could not be built: ${e.message}`);
  failed = 1;
}
check('fixture: remote holds main, the tag and the held-back ref', fixtureOk);

let prepare = null;
try { ({ prepare } = require(path.join(ROOT, 'runner', 'workspace.js'))); } catch { /* reported below */ }
check('runner/workspace.js exports prepare', typeof prepare === 'function');

const log = { info() {}, error() {} };
const cfg = { targetRepoRemote: remote, targetRepoPath: seed, bdTimeoutMs: 30000 };
function runPrepare() {
  try { return prepare(cfg, 'app-888', ISSUE_TEXT, log, 'run-fixture/app-888'); } catch (e) { return { ok: false, reason: `threw: ${e.message}` }; }
}
const st = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8' });

if (fixtureOk && typeof prepare === 'function') {
  const r = runPrepare();
  const okDir = !!(r && r.ok === true && r.dir && fs.existsSync(path.join(r.dir, '.git')));
  check('A1 prepare() returns ok: true with a workspace', okDir);

  if (okDir) {
    // Positive controls first: the ids are right, so "absent" below means absent.
    check('A1 control: the remote holds the held-back commit', st(remote, ['cat-file', '-e', hbCommit]).status === 0);
    check('A1 control: the remote holds the held-back test file', st(remote, ['cat-file', '-e', hbBlob]).status === 0);
    check('A1 the workspace does not contain the held-back commit (cat-file -e exits 1)',
      st(r.dir, ['cat-file', '-e', hbCommit]).status === 1);
    check('A1 the workspace does not contain the held-back test file (cat-file -e exits 1)',
      st(r.dir, ['cat-file', '-e', hbBlob]).status === 1);

    // A2 [guard]
    const refs = st(r.dir, ['for-each-ref', '--format=%(refname)', 'refs/pipeline']);
    check('A2 [guard] no ref under refs/pipeline/ in the workspace', refs.status === 0 && (refs.stdout || '').trim() === '');
    const tag = st(r.dir, ['rev-parse', '--verify', '--quiet', 'refs/tags/v1^{commit}']);
    check('A2 [guard] the tag still arrives', tag.status === 0 && (tag.stdout || '').trim() === mainSha);

    // A3 [guard]
    check('A3 [guard] returned keys are exactly branch, defaultBranch, dir, forkPoint, memoryCount, ok',
      JSON.stringify(Object.keys(r).sort()) === JSON.stringify(['branch', 'defaultBranch', 'dir', 'forkPoint', 'memoryCount', 'ok']));
    check('A3 [guard] branch is task/app-888', r.branch === 'task/app-888');
    check('A3 [guard] defaultBranch is main', r.defaultBranch === 'main');
    check('A3 [guard] forkPoint is the remote main commit', r.forkPoint === mainSha);
    check('A3 [guard] the checked-out commit is the fork point',
      (st(r.dir, ['rev-parse', 'HEAD']).stdout || '').trim() === mainSha);
    check('A3 [guard] the checked-out branch is the task branch',
      (st(r.dir, ['symbolic-ref', '--short', 'HEAD']).stdout || '').trim() === 'task/app-888');
    let issue = null;
    try { issue = fs.readFileSync(path.join(r.dir, '.run', 'issue.md'), 'utf8'); } catch { /* null */ }
    check('A3 [guard] .run/issue.md holds the issue text passed in', issue === ISSUE_TEXT);
    let exclude = '';
    try { exclude = fs.readFileSync(path.join(r.dir, '.git', 'info', 'exclude'), 'utf8'); } catch { /* '' */ }
    check('A3 [guard] .git/info/exclude has a .run/ line', exclude.split(/\r?\n/).includes('.run/'));

    // A4 [guard] — the global config above sets core.autocrlf=true.
    let bytes = null;
    try { bytes = fs.readFileSync(path.join(r.dir, 'lf.txt')); } catch { /* null */ }
    check('A4 [guard] an LF file is byte-identical in the workspace under a hostile global autocrlf',
      !!bytes && bytes.equals(Buffer.from(LF_TEXT)));
  }

  // A5 [guard] — the task branch name is already taken on the remote.
  let pushed = false;
  try { must(seed, ['push', '--quiet', remote, 'main:refs/heads/task/app-888']); pushed = true; } catch { /* reported */ }
  check('A5 fixture: task/app-888 pushed to the remote', pushed);
  if (pushed) {
    const r2 = runPrepare();
    check('A5 [guard] the branch takes the -r2 suffix', !!r2 && r2.ok === true && r2.branch === 'task/app-888-r2');
    if (r2 && r2.ok === true && r2.dir) {
      check('A5 the held-back commit is absent from this workspace too',
        st(r2.dir, ['cat-file', '-e', hbCommit]).status === 1);
    }
  }
}

// ---- A6: the unit suite is wired in ---------------------------------------------------------
{
  const env = { ...OUTER_ENV };
  for (const k of Object.keys(env)) {
    if (/^PIPELINE_/.test(k) || k === 'NODE_OPTIONS' || k === 'NODE_TEST_CONTEXT' || k === 'RUN_DIR'
      || /^GIT_(DIR|WORK_TREE|INDEX_FILE)$/.test(k)) delete env[k];
  }
  const script = path.join(ROOT, 'scripts', 'test-workspace-no-local.sh');
  const present = fs.existsSync(script);
  check('A6 scripts/test-workspace-no-local.sh exists', present);
  if (present) {
    const s = spawnSync('bash', ['scripts/test-workspace-no-local.sh'], { cwd: ROOT, encoding: 'utf8', env, timeout: 240000 });
    const out = `${s.stdout || ''}\n${s.stderr || ''}`;
    const lines = out.split(/\r?\n/);
    check('A6 the suite exits 0', s.status === 0);
    check('A6 the suite prints at least 3 lines starting PASS', lines.filter((l) => /^PASS/.test(l)).length >= 3);
    check('A6 the suite prints no line starting FAIL', !lines.some((l) => /^FAIL/.test(l)));
  }
}

try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ }
process.exit(failed);
