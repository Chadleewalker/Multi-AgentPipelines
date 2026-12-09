// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Frozen acceptance test — repo-nb4: the storage tool refuses unsafe requests
// (DESIGN.md 3.1 "Held-back tests", change-log row `held-back-tests`).
//
// The tool under test is
//   node scripts/heldback.js store --repo <target> --issue <id> --from <dir> [--replace]
// It is always run as a child process, by absolute path. Unless a criterion needs another one,
// its working directory is a second clone that is NOT the target.
//
// Docker-free and network-free: every repository is a throwaway one in the system temp folder.
// Every expected SHA is computed here, in Node, from the file bytes — never read back from the
// tool. Each case builds a new fixture that holds exactly one fault (the one precedence case
// holds two, on purpose).
//
// Exit codes: 0 stored; 1 refused (or stored but exposed); 2 could not run.
// "Nothing stored" means: the ref listing (git for-each-ref limited to refs/heads/, refs/tags/
// and refs/pipeline/) of the target and of origin is identical before and after, and standard
// output has no line starting "stored:".
//
//   1  the ref already exists: three refusals naming the side(s) that hold it; --replace
//      overwrites both sides with a new parentless commit; --replace with nothing or only one
//      side to replace stores normally
//   2  tests/heldback/ is tracked: committed, staged, or on origin's default branch as origin
//      holds it now (not the stale copy, not a fixed name, not the config file, not the current
//      branch); a path only on another branch of origin is allowed
//   3  --from is inside the target's tests/acceptance: at, below, and a relative "." from
//      inside; a folder outside the target with the same text in its path is stored
//   4  reachability, after storing: origin branch tip, origin annotated tag, origin branch
//      that only contains the commit, and local branch / tag / remote-tracking ref; exit 1,
//      one "exposed:" line per ref, the stored ref left in place on both sides
//   5  could not run (exit 2): argument faults, --from faults, symbolic links (Linux only),
//      target and origin faults, and the precedence of exit 2 over exit 1
//   6  [guard] H6's success path still holds: the exact commit, SHA and standard output of a
//      plain store, and the unit suite is still wired in. The one part of criterion 6 that
//      cannot be green before this task — the same output from a following --replace — is
//      labelled "6 (new with --replace)" and is not a guard.
//
// Checks labelled "(Description)" assert a sentence of the task's Description that no numbered
// criterion names a fixture for.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const TOOL = path.join(ROOT, 'scripts', 'heldback.js');
const REF = 'refs/pipeline/heldback/repo-abc';
const DATE = '1767323045 +0000';
const PIPELINE_ID = 'pipeline <pipeline@localhost>';
const T_GIT = 60000;
const T_TOOL = 60000;
const T_SUITE = 240000;

let failed = 0;
function check(name, cond) {
  console.log(`${cond ? 'ok' : 'FAIL'} - ${name}`);
  if (!cond) failed = 1;
}
// A section never crashes the file: an unexpected error is one FAIL line.
function section(name, fn) {
  try { fn(); } catch (e) { check(`${name}: the test section ran to its end (${e && e.message})`, false); }
}

// ---- isolate from whatever launched this ----------------------------------------------------
const OUTER_ENV = { ...process.env };
for (const k of Object.keys(process.env)) {
  if (/^(GIT_|PIPELINE_)/.test(k) || k === 'EMAIL' || k === 'NODE_TEST_CONTEXT') delete process.env[k];
}
let tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'accept-nb4-'));
try { tmp = fs.realpathSync.native(tmp); } catch { /* keep the unresolved path */ }
const home = path.join(tmp, 'home');
fs.mkdirSync(home);
const globalCfg = path.join(tmp, 'gitconfig');
fs.writeFileSync(globalCfg, '');
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.GIT_CONFIG_GLOBAL = globalCfg;
process.env.GIT_CONFIG_NOSYSTEM = '1';

// On the Windows host, make sure `bash` is Git's and not another one further down PATH.
if (process.platform === 'win32') {
  const ex = spawnSync('git', ['--exec-path'], { encoding: 'utf8', timeout: T_GIT });
  const gitBin = ex.status === 0 ? path.resolve(ex.stdout.trim(), '../../..', 'bin') : '';
  if (gitBin && fs.existsSync(path.join(gitBin, 'bash.exe'))) {
    OUTER_ENV.PATH = `${gitBin}${path.delimiter}${OUTER_ENV.PATH || OUTER_ENV.Path || ''}`;
  }
}

// ---- the test's own git commands carry their identity themselves ---------------------------
const ID = ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
  '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false'];
function git(cwd, args, opts = {}) {
  return spawnSync('git', [...ID, ...args], { cwd, encoding: 'utf8', timeout: T_GIT, ...opts });
}
function must(cwd, args, opts) {
  const r = git(cwd, args, opts);
  if (r.status !== 0) throw new Error(`fixture: git ${args.join(' ')} failed: ${(r.stderr || '').trim()}`);
  return (r.stdout || '').trim();
}
// "<exit code>|<standard output>", so a failing command never looks like an empty listing.
function show(cwd, args) {
  const r = git(cwd, args);
  return `${r.status}|${r.stdout || ''}`;
}
const fwd = (p) => p.replace(/\\/g, '/');

// ---- running the tool ------------------------------------------------------------------------
const WRONG_IDENTITY = {
  GIT_AUTHOR_NAME: 'Wrong Author', GIT_AUTHOR_EMAIL: 'wrong-author@example.invalid',
  GIT_COMMITTER_NAME: 'Wrong Committer', GIT_COMMITTER_EMAIL: 'wrong-committer@example.invalid',
};
function toolEnv(extra) {
  return { ...process.env, GIT_AUTHOR_DATE: DATE, GIT_COMMITTER_DATE: DATE, ...(extra || {}) };
}
function runTool(argv, cwd, extraEnv) {
  const r = spawnSync(process.execPath, [TOOL, ...argv], { cwd, env: toolEnv(extraEnv), timeout: T_TOOL });
  return {
    status: r.status,
    stdout: r.stdout ? r.stdout.toString('latin1') : '',
    stderr: r.stderr ? r.stderr.toString('latin1') : '',
  };
}
// The standard request, from the second clone, with anything a case changes.
function store(fx, o = {}) {
  const argv = ['store', '--repo', o.repo || fx.target, '--issue', 'repo-abc', '--from', o.from || fx.dir, ...(o.extra || [])];
  return runTool(argv, o.cwd || fx.elsewhere, o.env);
}
const lines = (s) => String(s || '').split(/\r?\n/);
const hasStoredLine = (s) => lines(s).some((l) => /^stored:/.test(l));
const hasALine = (s) => /\S/.test(String(s || ''));

// ---- file sets, and the SHAs the test computes itself ---------------------------------------
const SET_X = [['x.js', Buffer.from('module.exports = "x";\n')]];
const SET_YZ = [['y.js', Buffer.from('module.exports = "y";\n')], ['z/w.js', Buffer.from('module.exports = "w";\n')]];
const SET_Y = [['y.js', Buffer.from('module.exports = "y";\n')]];
const SET_ONE = [['one.js', Buffer.from('module.exports = 1;\n')]];
const SET_H6 = [
  ['B.js', Buffer.from('console.log("B");\n')],
  ['a-b.js', Buffer.from('// a-b: plain LF\nmodule.exports = 1;\n')],
  ['a.js', Buffer.from('console.log("a");\r\n// CRLF on purpose\r\n')],
  ['a/b.bin', Buffer.from([0x00, 0xff, 0x0d, 0x0a, 0x41])],
];
const H6_ORDER = ['B.js', 'a-b.js', 'a.js', 'a/b.bin'];   // byte order of the full path

const sha1 = (buf) => crypto.createHash('sha1').update(buf).digest('hex');
function objectId(type, body) {
  return sha1(Buffer.concat([Buffer.from(`${type} ${body.length}\0`, 'latin1'), body]));
}
const blobId = (bytes) => objectId('blob', bytes);
// node: Map of name -> Buffer (a file) or Map (a folder). Git orders a tree by name bytes, with
// a folder compared as if its name ended in "/".
function treeId(node) {
  const entries = [...node.entries()].map(([name, v]) => {
    const isDir = v instanceof Map;
    return { key: Buffer.from(isDir ? `${name}/` : name), name, mode: isDir ? '40000' : '100644', id: isDir ? treeId(v) : blobId(v) };
  });
  entries.sort((a, b) => Buffer.compare(a.key, b.key));
  const body = Buffer.concat(entries.map((e) => Buffer.concat([Buffer.from(`${e.mode} ${e.name}\0`), Buffer.from(e.id, 'hex')])));
  return objectId('tree', body);
}
function treeOf(files) {
  const root = new Map();
  for (const [rel, bytes] of files) {
    const parts = ['tests', 'heldback', 'repo-abc', ...rel.split('/')];
    let node = root;
    for (const p of parts.slice(0, -1)) {
      if (!node.has(p)) node.set(p, new Map());
      node = node.get(p);
    }
    node.set(parts[parts.length - 1], bytes);
  }
  return root;
}
const MESSAGE = 'Held-back tests for repo-abc\n';
function commitId(files) {
  return objectId('commit', Buffer.from(
    `tree ${treeId(treeOf(files))}\nauthor ${PIPELINE_ID} ${DATE}\ncommitter ${PIPELINE_ID} ${DATE}\n\n${MESSAGE}`));
}
const X = commitId(SET_X);         // what the standard request stores
const SHA_YZ = commitId(SET_YZ);
const SHA_Y = commitId(SET_Y);
const SHA_ONE = commitId(SET_ONE);
const SHA_H6 = commitId(SET_H6);
const treePaths = (names) => names.map((p) => `tests/heldback/repo-abc/${p}`);
function expectedOut(sha, names) {
  return [`stored: ${REF}`, `commit: ${sha}`, `files: ${names.length}`, ...treePaths(names).map((p) => `  ${p}`), 'pushed: origin'].join('\n') + '\n';
}

// ---- putting the very same commit into a repository without the tool -------------------------
// Objects only: this creates no ref. The caller then points a ref at it, or pushes it.
const PIPELINE_ENV = {
  GIT_AUTHOR_NAME: 'pipeline', GIT_AUTHOR_EMAIL: 'pipeline@localhost',
  GIT_COMMITTER_NAME: 'pipeline', GIT_COMMITTER_EMAIL: 'pipeline@localhost',
  GIT_AUTHOR_DATE: DATE, GIT_COMMITTER_DATE: DATE,
};
function plantTree(repo, node) {
  const rows = [];
  for (const [name, v] of node) {
    if (v instanceof Map) { rows.push(`040000 tree ${plantTree(repo, v)}\t${name}`); continue; }
    const h = spawnSync('git', ['hash-object', '-w', '--stdin', '--no-filters'], { cwd: repo, input: v, timeout: T_GIT });
    if (h.status !== 0) throw new Error('fixture: git hash-object failed');
    rows.push(`100644 blob ${h.stdout.toString().trim()}\t${name}`);
  }
  return must(repo, ['mktree'], { input: rows.join('\n') + '\n' });
}
function plantCommit(repo, files, parent) {
  const tree = plantTree(repo, treeOf(files));
  return must(repo, ['commit-tree', tree, ...(parent ? ['-p', parent] : [])],
    { input: parent ? 'fixture: a child of the held-back commit\n' : MESSAGE, env: { ...process.env, ...PIPELINE_ENV } });
}

// ---- fixture ----------------------------------------------------------------------------------
// <base>/origin.git  bare, HEAD -> trunk          <base>/target     the working clone (the target)
// <base>/held        <dir>: the one file x.js     <base>/elsewhere  a second clone: the tool's working directory
function writeSet(dir, files) {
  for (const [rel, bytes] of files) {
    const full = path.join(dir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, bytes);
  }
  return dir;
}
function fixturePaths(base) {
  return {
    base, origin: path.join(base, 'origin.git'), target: path.join(base, 'target'),
    dir: path.join(base, 'held'), elsewhere: path.join(base, 'elsewhere'),
  };
}
// The three repositories are built once with git, then copied for each case: a copy costs no
// process, and a fixture per case stays affordable on the Windows host. Only the two clones'
// origin URL names the folder, so that one line is rewritten in each copy.
let template = null;
function buildTemplate() {
  const fx = fixturePaths(path.join(tmp, 'template'));
  const noHooks = path.join(tmp, 'no-template');
  fs.mkdirSync(noHooks);
  fs.mkdirSync(fx.base);
  must(fx.base, ['init', '--quiet', '--bare', '-b', 'trunk', `--template=${noHooks}`, fx.origin]);
  must(fx.base, ['clone', '--quiet', `--template=${noHooks}`, fwd(fx.origin), fx.target]);
  must(fx.target, ['symbolic-ref', 'HEAD', 'refs/heads/trunk']);
  fs.writeFileSync(path.join(fx.target, 'README.md'), '# fixture target\n');
  must(fx.target, ['add', 'README.md']);
  must(fx.target, ['commit', '--quiet', '-m', 'fixture: first commit']);
  must(fx.target, ['push', '--quiet', '-u', 'origin', 'trunk']);
  must(fx.base, ['clone', '--quiet', `--template=${noHooks}`, fwd(fx.origin), fx.elsewhere]);
  writeSet(fx.dir, SET_X);
  return fx;
}
function makeFixture(name) {
  if (!template) template = buildTemplate();
  const fx = fixturePaths(path.join(tmp, name));
  fs.cpSync(template.base, fx.base, { recursive: true });
  for (const clone of [fx.target, fx.elsewhere]) {
    const cfg = path.join(clone, '.git', 'config');
    const text = fs.readFileSync(cfg, 'utf8').split(fwd(template.origin)).join(fwd(fx.origin));
    if (!text.includes(fwd(fx.origin))) throw new Error('fixture: the copy does not point at its own origin');
    fs.writeFileSync(cfg, text);
  }
  return fx;
}
// Runs one case in its own new fixture; a fixture that cannot be built is one FAIL line.
function withFixture(name, fn) {
  let fx = null;
  try { fx = makeFixture(name); } catch (e) { check(`fixture ${name} could be built (${e.message})`, false); return; }
  try { fn(fx); } catch (e) { check(`${name}: the case ran to its end (${e && e.message})`, false); }
}
const REF_FMT = '--format=%(refname) %(objectname) %(objecttype)';
// "Ref listing": for-each-ref limited to refs/heads/, refs/tags/ and refs/pipeline/.
const refListing = (repo) => show(repo, ['for-each-ref', REF_FMT, 'refs/heads', 'refs/tags', 'refs/pipeline']);
const branchesAndTags = (repo) => show(repo, ['for-each-ref', REF_FMT, 'refs/heads', 'refs/tags']);
const refSha = (repo, ref) => {
  const r = git(repo, ['rev-parse', '--verify', '--quiet', ref]);
  return r.status === 0 ? (r.stdout || '').trim() : '';
};
const watch = (fx) => ({ t: refListing(fx.target), o: refListing(fx.origin) });

// ---- the three outcomes, each checked the same way everywhere --------------------------------
function nothingStored(n, what, fx, w, r) {
  check(`${n} ${what}: the target's ref listing is identical before and after`, refListing(fx.target) === w.t && /^0\|/.test(w.t));
  check(`${n} ${what}: origin's ref listing is identical before and after`, refListing(fx.origin) === w.o && /^0\|/.test(w.o));
  check(`${n} ${what}: standard output has no line starting "stored:"`, !hasStoredLine(r.stdout));
}
function refused(n, what, fx, w, r, present, absent) {
  check(`${n} ${what}: exits 1`, r.status === 1);
  for (const p of present) check(`${n} ${what}: standard error contains "${p}"`, r.stderr.includes(p));
  for (const a of absent || []) check(`${n} ${what}: standard error does not contain "${a}"`, r.status !== null && !r.stderr.includes(a));
  nothingStored(n, what, fx, w, r);
}
function couldNotRun(what, fx, w, r) {
  check(`5 ${what}: exits 2`, r.status === 2);
  check(`5 ${what}: at least one line on standard error`, hasALine(r.stderr));
  nothingStored(5, what, fx, w, r);
}
function stored(n, what, fx, r, sha) {
  check(`${n} ${what}: exits 0`, r.status === 0);
  check(`${n} ${what}: standard output has the line "stored: ${REF}"`, lines(r.stdout).includes(`stored: ${REF}`));
  check(`${n} ${what}: the ref in the target is the SHA this test computed`, refSha(fx.target, REF) === sha);
  check(`${n} ${what}: the ref in origin is the same SHA`, refSha(fx.origin, REF) === sha);
}
// The ref's history as "<sha> <parents...>" lines, and the paths in its tree.
function historyOf(repo) {
  const h = git(repo, ['rev-list', '--parents', REF]);
  return h.status === 0 ? lines(h.stdout).filter(Boolean) : null;
}
function treeEntries(repo) {
  const ls = git(repo, ['ls-tree', '-r', '-z', REF]);
  if (ls.status !== 0) return null;
  return String(ls.stdout || '').split('\0').filter(Boolean).map((e) => {
    const m = /^(\d+) (\w+) ([0-9a-f]{40})\t([\s\S]*)$/.exec(e);
    return m ? { mode: m[1], type: m[2], id: m[3], path: m[4] } : { mode: '', type: '', id: '', path: e };
  });
}
const samePaths = (entries, names) => !!entries
  && JSON.stringify(entries.map((e) => e.path).sort()) === JSON.stringify(treePaths(names).sort());

// ---- control: the test's own SHA arithmetic agrees with git, in a repository of its own ------
section('control', () => {
  const scratch = path.join(tmp, 'scratch');
  must(tmp, ['init', '--quiet', '-b', 'trunk', scratch]);
  check('control: the SHA this test computes in Node for x.js is the SHA git gives the same commit', plantCommit(scratch, SET_X) === X);
  check('control: and the same for the four-file set of criterion 6', plantCommit(scratch, SET_H6) === SHA_H6);
  check('control: planting a commit creates no ref', show(scratch, ['for-each-ref']) === '0|');
});

// ================================================================================================
// Criterion 1 — the ref already exists
// ================================================================================================
section('criterion 1', () => {
  withFixture('c1-local', (fx) => {
    must(fx.target, ['update-ref', REF, 'HEAD']);
    check('1 fixture: the ref exists only in the target', refSha(fx.target, REF) !== '' && refSha(fx.origin, REF) === '');
    const w = watch(fx);
    refused(1, 'the ref exists only in the target', fx, w, store(fx), ['exists on local'], ['exists on origin']);
  });
  withFixture('c1-origin', (fx) => {
    must(fx.target, ['push', '--quiet', 'origin', `HEAD:${REF}`]);
    check('1 fixture: the ref exists only in origin (pushing by ref name made no ref in the target)',
      refSha(fx.target, REF) === '' && refSha(fx.origin, REF) !== '');
    const w = watch(fx);
    refused(1, 'the ref exists only in origin', fx, w, store(fx), ['exists on origin'], ['exists on local']);
  });
  withFixture('c1-both', (fx) => {
    const first = store(fx);
    check('1 fixture: the first store exits 0 and both sides hold its SHA',
      first.status === 0 && refSha(fx.target, REF) === X && refSha(fx.origin, REF) === X);
    const w = watch(fx);
    refused(1, 'a second store after a successful one', fx, w, store(fx), ['exists on local', 'exists on origin']);

    const dir2 = writeSet(path.join(fx.base, 'held2'), SET_YZ);
    const r = store(fx, { from: dir2, extra: ['--replace'] });
    check('1 store --replace with a different file set exits 0', r.status === 0);
    const t = refSha(fx.target, REF);
    const o = refSha(fx.origin, REF);
    check('1 after --replace both sides hold one SHA', t !== '' && t === o);
    check('1 after --replace that SHA is different from the first', t !== '' && o !== '' && t !== X && o !== X);
    for (const [side, repo] of [['the target', fx.target], ['origin', fx.origin]]) {
      const h = historyOf(repo);
      check(`1 after --replace the ref's history in ${side} is one commit with no parent`,
        !!h && h.length === 1 && /^[0-9a-f]{40}$/.test(h[0]) && h[0] !== X);
      check(`1 after --replace the tree in ${side} lists tests/heldback/repo-abc/y.js and .../z/w.js only`,
        samePaths(treeEntries(repo), ['y.js', 'z/w.js']));
    }
    check('1 after --replace the SHA is the one this test computed for the new set (H6\'s commit shape)', t === SHA_YZ);
    check('1 --replace prints the line "stored: ..."', lines(r.stdout).includes(`stored: ${REF}`));
  });
  withFixture('c1-replace-new', (fx) => {
    stored(1, '--replace for an id never stored', fx, store(fx, { extra: ['--replace'] }), X);
  });
  withFixture('c1-replace-origin', (fx) => {
    must(fx.target, ['push', '--quiet', 'origin', `HEAD:${REF}`]);
    check('1 fixture: only origin holds the ref', refSha(fx.target, REF) === '' && refSha(fx.origin, REF) !== '');
    stored(1, '--replace when only origin holds the ref', fx, store(fx, { extra: ['--replace'] }), X);
  });
  withFixture('c1-replace-local', (fx) => {
    must(fx.target, ['update-ref', REF, 'HEAD']);
    stored(1, '(Description) --replace when only the target holds the ref', fx, store(fx, { extra: ['--replace'] }), X);
  });
});

// ================================================================================================
// Criterion 2 — tests/heldback/ is tracked
// ================================================================================================
const TRACKED = 'tests/heldback/other/t.js';
function writeTracked(repo) {
  const f = path.join(repo, ...TRACKED.split('/'));
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, '// fixture: a held-back file that got tracked\n');
}
const TRACKED_MSG = 'tests/heldback/ is tracked';
section('criterion 2', () => {
  withFixture('c2-committed', (fx) => {
    writeTracked(fx.target);
    must(fx.target, ['add', TRACKED]);
    must(fx.target, ['commit', '--quiet', '-m', 'fixture: a tracked held-back file']);
    check('2 fixture: the file is committed on the target\'s current branch and not pushed',
      show(fx.target, ['ls-tree', '-r', '--name-only', 'HEAD', '--', 'tests/heldback']) === `0|${TRACKED}\n`
      && show(fx.origin, ['ls-tree', '-r', '--name-only', 'refs/heads/trunk', '--', 'tests/heldback']) === '0|');
    const w = watch(fx);
    refused(2, 'committed on the current branch, not pushed', fx, w, store(fx), [TRACKED_MSG]);
  });
  withFixture('c2-staged', (fx) => {
    writeTracked(fx.target);
    must(fx.target, ['add', TRACKED]);
    check('2 fixture: the file is staged and not committed',
      show(fx.target, ['ls-files', '--', 'tests/heldback']) === `0|${TRACKED}\n`
      && show(fx.target, ['ls-tree', '-r', '--name-only', 'HEAD', '--', 'tests/heldback']) === '0|');
    const w = watch(fx);
    refused(2, 'only staged with git add', fx, w, store(fx), [TRACKED_MSG]);
  });
  withFixture('c2-default', (fx) => {
    fs.writeFileSync(path.join(fx.target, 'pipeline.config.json'), '{\n  "defaultBranch": "other"\n}\n');
    must(fx.target, ['add', 'pipeline.config.json']);
    must(fx.target, ['commit', '--quiet', '-m', 'fixture: a config that names another branch']);
    must(fx.target, ['push', '--quiet', 'origin', 'trunk']);
    must(fx.target, ['checkout', '--quiet', '-b', 'other']);
    must(fx.target, ['push', '--quiet', '-u', 'origin', 'other']);
    // the second clone puts the file on origin's trunk; the target is not told
    must(fx.elsewhere, ['pull', '--quiet', '--ff-only', 'origin', 'trunk']);
    writeTracked(fx.elsewhere);
    must(fx.elsewhere, ['add', TRACKED]);
    must(fx.elsewhere, ['commit', '--quiet', '-m', 'fixture: a tracked held-back file']);
    must(fx.elsewhere, ['push', '--quiet', 'origin', 'trunk']);

    check('2 fixture: origin\'s HEAD points to trunk', show(fx.origin, ['symbolic-ref', 'HEAD']) === '0|refs/heads/trunk\n');
    check('2 fixture: the file is on origin\'s trunk as origin holds it now',
      show(fx.origin, ['ls-tree', '-r', '--name-only', 'refs/heads/trunk', '--', 'tests/heldback']) === `0|${TRACKED}\n`);
    check('2 fixture: the target is on the branch other, which tracks origin\'s other',
      show(fx.target, ['symbolic-ref', 'HEAD']) === '0|refs/heads/other\n'
      && show(fx.target, ['rev-parse', '--abbrev-ref', 'other@{upstream}']) === '0|origin/other\n');
    const stale = refSha(fx.target, 'refs/remotes/origin/trunk');
    check('2 fixture: the target\'s own copy of origin\'s trunk is out of date and does not hold the file',
      stale !== '' && stale !== refSha(fx.origin, 'refs/heads/trunk')
      && show(fx.target, ['ls-tree', '-r', '--name-only', 'refs/remotes/origin/trunk', '--', 'tests/heldback']) === '0|');
    check('2 fixture: the file is neither committed on the target\'s current branch nor staged, nor on origin\'s other',
      show(fx.target, ['ls-tree', '-r', '--name-only', 'HEAD', '--', 'tests/heldback']) === '0|'
      && show(fx.target, ['ls-files', '--', 'tests/heldback']) === '0|'
      && show(fx.origin, ['ls-tree', '-r', '--name-only', 'refs/heads/other', '--', 'tests/heldback']) === '0|');
    check('2 fixture: the target\'s committed pipeline.config.json names "defaultBranch": "other"',
      (git(fx.target, ['show', 'HEAD:pipeline.config.json']).stdout || '').includes('"defaultBranch": "other"'));
    check('2 fixture: no branch named main exists anywhere',
      [fx.target, fx.origin, fx.elsewhere].every((repo) => {
        const all = show(repo, ['for-each-ref', '--format=%(refname)']);
        return /^0\|/.test(all) && !/\/main$/m.test(all);
      }));
    const w = watch(fx);
    refused(2, 'on origin\'s default branch (trunk) now, target on other with a stale copy', fx, w, store(fx), [TRACKED_MSG]);
  });
  withFixture('c2-side', (fx) => {
    must(fx.elsewhere, ['checkout', '--quiet', '-b', 'side']);
    writeTracked(fx.elsewhere);
    must(fx.elsewhere, ['add', TRACKED]);
    must(fx.elsewhere, ['commit', '--quiet', '-m', 'fixture: a held-back file on a side branch']);
    must(fx.elsewhere, ['push', '--quiet', 'origin', 'side']);
    must(fx.target, ['fetch', '--quiet', 'origin']);
    check('2 fixture: the file is on origin\'s branch side and not on trunk',
      show(fx.origin, ['ls-tree', '-r', '--name-only', 'refs/heads/side', '--', 'tests/heldback']) === `0|${TRACKED}\n`
      && show(fx.origin, ['ls-tree', '-r', '--name-only', 'refs/heads/trunk', '--', 'tests/heldback']) === '0|');
    stored(2, 'the file only on origin\'s branch side', fx, store(fx), X);
  });
});

// ================================================================================================
// Criterion 3 — the source is inside tests/acceptance
// ================================================================================================
const INSIDE_MSG = '--from is inside tests/acceptance';
function addAcceptance(fx) {
  const acc = path.join(fx.target, 'tests', 'acceptance');
  fs.mkdirSync(path.join(acc, 'repo-abc'), { recursive: true });
  fs.writeFileSync(path.join(acc, 'top.js'), '// fixture: top\n');
  fs.writeFileSync(path.join(acc, 'repo-abc', 't.js'), '// fixture: t\n');
  return acc;
}
section('criterion 3', () => {
  withFixture('c3-at', (fx) => {
    const acc = addAcceptance(fx);
    const w = watch(fx);
    refused(3, '--from <target>/tests/acceptance (at)', fx, w, store(fx, { from: acc }), [INSIDE_MSG]);
  });
  withFixture('c3-below', (fx) => {
    const acc = addAcceptance(fx);
    const w = watch(fx);
    refused(3, '--from <target>/tests/acceptance/repo-abc (below)', fx, w, store(fx, { from: path.join(acc, 'repo-abc') }), [INSIDE_MSG]);
  });
  withFixture('c3-relative', (fx) => {
    const acc = addAcceptance(fx);
    const w = watch(fx);
    refused(3, '--from . started in <target>/tests/acceptance/repo-abc (relative)', fx, w,
      store(fx, { from: '.', cwd: path.join(acc, 'repo-abc') }), [INSIDE_MSG]);
  });
  withFixture('c3-outside', (fx) => {
    addAcceptance(fx);
    const outside = writeSet(path.join(fx.elsewhere, 'tests', 'acceptance', 'x'), SET_ONE);
    stored(3, '--from <fixture>/elsewhere/tests/acceptance/x (outside the target)', fx, store(fx, { from: outside }), SHA_ONE);
  });
  withFixture('c3-relative-ok', (fx) => {
    const r = store(fx, { repo: 'target', from: 'held', cwd: fx.base });
    stored(3, '(Description) a relative --repo and --from, resolved against the working directory', fx, r, X);
  });
});

// ================================================================================================
// Criterion 4 — reachability, checked after storing
// ================================================================================================
function exposedCase(what, fx, expected, mode) {
  const bt = branchesAndTags(fx.target);
  const r = store(fx);
  const err = lines(r.stderr);
  check(`4 ${what}: exits 1`, r.status === 1);
  check(`4 ${what}: standard output has no line starting "stored:"`, !hasStoredLine(r.stdout));
  for (const e of expected) check(`4 ${what}: "${e}" is one whole line of standard error`, err.includes(e));
  check(`4 ${what}: the stored ref is the computed SHA in the target`, refSha(fx.target, REF) === X);
  check(`4 ${what}: the stored ref is the computed SHA in origin`, refSha(fx.origin, REF) === X);
  check(`4 ${what}: the check created or moved no branch and no tag in the target`, branchesAndTags(fx.target) === bt && /^0\|/.test(bt));
  if (mode === 'origin') {
    check(`4 ${what}: exactly one line of standard error starts "exposed: origin" (one line per offending ref)`,
      err.filter((l) => /^exposed: origin/.test(l)).length === 1);
  }
  return { r, err };
}
section('criterion 4', () => {
  withFixture('c4-leak', (fx) => {
    const planted = plantCommit(fx.elsewhere, SET_X);
    must(fx.elsewhere, ['push', '--quiet', 'origin', `${planted}:refs/heads/leak`]);
    check('4 fixture: origin has the branch leak at the SHA the store will produce, and the target does not know it',
      planted === X && refSha(fx.origin, 'refs/heads/leak') === X && git(fx.target, ['cat-file', '-e', X]).status !== 0);
    exposedCase('origin has the branch leak at X', fx, ['exposed: origin refs/heads/leak'], 'origin');
  });
  withFixture('c4-tag', (fx) => {
    const planted = plantCommit(fx.elsewhere, SET_X);
    must(fx.elsewhere, ['tag', '-a', '-m', 'fixture: an annotated tag', 'leaktag', planted]);
    must(fx.elsewhere, ['push', '--quiet', 'origin', 'refs/tags/leaktag']);
    check('4 fixture: origin has the annotated tag leaktag on X',
      planted === X && show(fx.origin, ['cat-file', '-t', 'refs/tags/leaktag']) === '0|tag\n'
      && refSha(fx.origin, 'refs/tags/leaktag^{commit}') === X);
    check('4 fixture: git ls-remote shows that tag twice, once with ^{}',
      /\trefs\/tags\/leaktag\^\{\}$/m.test(git(fx.target, ['ls-remote', 'origin']).stdout || ''));
    const { r, err } = exposedCase('origin has the annotated tag leaktag on X', fx, ['exposed: origin refs/tags/leaktag'], 'origin');
    check('4 annotated tag: no line of standard error contains ^{}', r.status !== null && !err.some((l) => l.includes('^{}')));
    check('4 annotated tag: the target has no tag afterwards', show(fx.target, ['for-each-ref', '--format=%(refname)', 'refs/tags']) === '0|');
  });
  withFixture('c4-descendant', (fx) => {
    const planted = plantCommit(fx.elsewhere, SET_X);
    const child = plantCommit(fx.elsewhere, SET_X, planted);
    must(fx.elsewhere, ['push', '--quiet', 'origin', `${child}:refs/heads/descendant`]);
    check('4 fixture: origin has the branch descendant at a commit whose parent is X, and no ref at X itself',
      planted === X && child !== X && refSha(fx.origin, 'refs/heads/descendant') === child
      && refSha(fx.origin, 'refs/heads/descendant^') === X
      && !lines(git(fx.origin, ['for-each-ref', '--format=%(objectname)']).stdout).includes(X));
    exposedCase('origin has the branch descendant at a child of X', fx, ['exposed: origin refs/heads/descendant'], 'origin');
  });
  withFixture('c4-local', (fx) => {
    const planted = plantCommit(fx.target, SET_X);
    const names = ['refs/heads/mine', 'refs/tags/localtag', 'refs/remotes/elsewhere/kept'];
    for (const n of names) must(fx.target, ['update-ref', n, planted]);
    check('4 fixture: the target has the three refs at X and origin has none of them',
      planted === X && names.every((n) => refSha(fx.target, n) === X && refSha(fx.origin, n) === ''));
    const { r, err } = exposedCase('the target has a branch, a tag and a remote-tracking ref at X', fx,
      names.map((n) => `exposed: local ${n}`), 'local');
    check('4 local refs: no line of standard error starts "exposed: origin"', r.status !== null && !err.some((l) => /^exposed: origin/.test(l)));
    check('4 local refs: exactly three lines of standard error start "exposed:" (one line per offending ref)',
      err.filter((l) => /^exposed:/.test(l)).length === 3);
  });
});

// ================================================================================================
// Criterion 5 — could not run
// ================================================================================================
section('criterion 5', () => {
  // -- the arguments --
  const argCases = [
    ['c5-noargs', 'no arguments at all', () => [], 'elsewhere'],
    ['c5-frob', 'the sub-command frobnicate with otherwise valid options',
      (fx) => ['frobnicate', '--repo', fx.target, '--issue', 'repo-abc', '--from', fx.dir], 'elsewhere'],
    ['c5-bogus', 'store with the extra option --bogus',
      (fx) => ['store', '--repo', fx.target, '--issue', 'repo-abc', '--from', fx.dir, '--bogus'], 'elsewhere'],
    ['c5-novalue', 'store --repo <target> --from <dir> --issue (no value)',
      (fx) => ['store', '--repo', fx.target, '--from', fx.dir, '--issue'], 'elsewhere'],
    ['c5-norepo', 'no --repo, started inside the target',
      (fx) => ['store', '--issue', 'repo-abc', '--from', fx.dir], 'target'],
    ['c5-noissue', 'no --issue',
      (fx) => ['store', '--repo', fx.target, '--from', fx.dir], 'elsewhere'],
    ['c5-nofrom', 'no --from, started inside <dir>',
      (fx) => ['store', '--repo', fx.target, '--issue', 'repo-abc'], 'dir'],
  ];
  for (const [name, what, argv, cwd] of argCases) {
    withFixture(name, (fx) => {
      const w = watch(fx);
      couldNotRun(what, fx, w, runTool(argv(fx), fx[cwd]));
    });
  }

  // -- what --from names --
  withFixture('c5-missing', (fx) => {
    const w = watch(fx);
    couldNotRun('--from names a path that does not exist', fx, w, store(fx, { from: path.join(fx.base, 'no-such-folder') }));
  });
  withFixture('c5-file', (fx) => {
    const w = watch(fx);
    couldNotRun('--from names the file <dir>/x.js', fx, w, store(fx, { from: path.join(fx.dir, 'x.js') }));
  });
  withFixture('c5-empty', (fx) => {
    const empty = path.join(fx.base, 'empty');
    fs.mkdirSync(empty);
    const w = watch(fx);
    couldNotRun('--from names an empty folder', fx, w, store(fx, { from: empty }));
  });
  withFixture('c5-hollow', (fx) => {
    const hollow = path.join(fx.base, 'hollow');
    fs.mkdirSync(path.join(hollow, 'a', 'b'), { recursive: true });
    fs.mkdirSync(path.join(hollow, 'c'));
    const w = watch(fx);
    couldNotRun('--from names a folder holding only the empty folders a/b/ and c/', fx, w, store(fx, { from: hollow }));
  });

  // -- symbolic links below <dir> --
  if (process.platform === 'win32') {
    console.log('NOTE - Windows cannot create a symbolic link without a privilege an ordinary account lacks, so the two symbolic-link cases of criterion 5 are skipped here; they run on Linux');
  } else {
    withFixture('c5-linkfile', (fx) => {
      fs.mkdirSync(path.join(fx.dir, 'sub'));
      fs.symlinkSync(path.join('..', 'x.js'), path.join(fx.dir, 'sub', 'link.js'));
      check('5 fixture: <dir>/sub/link.js is a symbolic link that reads as x.js',
        fs.lstatSync(path.join(fx.dir, 'sub', 'link.js')).isSymbolicLink()
        && fs.readFileSync(path.join(fx.dir, 'sub', 'link.js')).equals(SET_X[0][1]));
      const w = watch(fx);
      const r = store(fx);
      couldNotRun('<dir> also holds sub/link.js, a symbolic link to x.js', fx, w, r);
      check('5 symbolic link to a file: standard error contains "sub/link.js"', r.stderr.includes('sub/link.js'));
    });
    withFixture('c5-linkdir', (fx) => {
      const real = path.join(fx.base, 'linked-folder');
      fs.mkdirSync(real);
      fs.writeFileSync(path.join(real, 'inner.js'), '// fixture: behind a link\n');
      fs.symlinkSync(real, path.join(fx.dir, 'linkdir'));
      check('5 fixture: <dir>/linkdir is a symbolic link to a folder with a file in it',
        fs.lstatSync(path.join(fx.dir, 'linkdir')).isSymbolicLink()
        && fs.existsSync(path.join(fx.dir, 'linkdir', 'inner.js')));
      const w = watch(fx);
      const r = store(fx);
      couldNotRun('<dir> also holds linkdir, a symbolic link to a folder', fx, w, r);
      check('5 symbolic link to a folder: standard error contains "linkdir"', r.stderr.includes('linkdir'));
    });
  }

  // -- the target and origin --
  withFixture('c5-plain', (fx) => {
    const plain = path.join(fx.base, 'plain');
    fs.mkdirSync(plain);
    fs.writeFileSync(path.join(plain, 'note.txt'), 'not a repository\n');
    const w = watch(fx);
    couldNotRun('--repo names a plain directory holding one file', fx, w, store(fx, { repo: plain }));
    check('5 plain directory: it was not turned into a repository', !fs.existsSync(path.join(plain, '.git')));
  });
  withFixture('c5-noorigin', (fx) => {
    must(fx.target, ['remote', 'remove', 'origin']);
    const w = watch(fx);
    couldNotRun('a target whose origin remote was removed', fx, w, store(fx));
  });
  withFixture('c5-badurl', (fx) => {
    must(fx.target, ['remote', 'set-url', 'origin', fwd(path.join(fx.base, 'no-such-origin.git'))]);
    const w = watch(fx);
    couldNotRun('a target whose origin URL names a path that does not exist', fx, w, store(fx));
  });
  withFixture('c5-gone', (fx) => {
    must(fx.origin, ['symbolic-ref', 'HEAD', 'refs/heads/gone']);
    check('5 fixture: origin\'s HEAD names refs/heads/gone, a branch it does not hold, and origin still answers reads',
      show(fx.origin, ['symbolic-ref', 'HEAD']) === '0|refs/heads/gone\n' && refSha(fx.origin, 'refs/heads/gone') === ''
      && /\trefs\/heads\/trunk$/m.test(git(fx.target, ['ls-remote', 'origin']).stdout || ''));
    const w = watch(fx);
    couldNotRun('an origin whose HEAD names a branch it does not hold', fx, w, store(fx));
  });

  // -- precedence: the one fixture with two faults --
  withFixture('c5-precedence', (fx) => {
    const first = store(fx);
    check('5 fixture: the first store exits 0 and both sides hold its SHA',
      first.status === 0 && refSha(fx.target, REF) === X && refSha(fx.origin, REF) === X);
    const w = watch(fx);
    couldNotRun('precedence: the ref exists AND --bogus was given (exit 2, not 1)', fx, w, store(fx, { extra: ['--bogus'] }));
  });
});

// ================================================================================================
// Criterion 6 [guard] — H6's success path still holds
// ================================================================================================
section('criterion 6', () => {
  withFixture('c6', (fx) => {
    must(fx.target, ['config', 'core.autocrlf', 'true']);
    const dir = writeSet(path.join(fx.base, 'four'), SET_H6);
    const r = store(fx, { from: dir, env: WRONG_IDENTITY });
    check('6 [guard] a plain store of B.js, a.js, a-b.js and a/b.bin exits 0', r.status === 0);
    const h = historyOf(fx.target);
    check('6 [guard] the ref\'s history is one commit with no parent', !!h && h.length === 1 && /^[0-9a-f]{40}$/.test(h[0]));
    const entries = treeEntries(fx.target);
    check('6 [guard] the tree lists exactly those four paths under tests/heldback/repo-abc/', samePaths(entries, H6_ORDER));
    check('6 [guard] every entry has mode 100644', !!entries && entries.length === 4 && entries.every((e) => e.mode === '100644' && e.type === 'blob'));
    check('6 [guard] the target holds the SHA this test computed with the identity pipeline <pipeline@localhost>', refSha(fx.target, REF) === SHA_H6);
    check('6 [guard] origin holds the same SHA', refSha(fx.origin, REF) === SHA_H6);
    check('6 [guard] standard output is byte for byte: stored, commit, files: 4, the four paths in byte order, pushed',
      r.stdout === expectedOut(SHA_H6, H6_ORDER));

    const dirY = writeSet(path.join(fx.base, 'only-y'), SET_Y);
    const r2 = store(fx, { from: dirY, extra: ['--replace'], env: WRONG_IDENTITY });
    check('6 (new with --replace) a following --replace with y.js alone exits 0', r2.status === 0);
    check('6 (new with --replace) both sides then hold the new SHA this test computed',
      refSha(fx.target, REF) === SHA_Y && refSha(fx.origin, REF) === SHA_Y);
    check('6 (new with --replace) standard output is byte for byte the same five kinds of line, with files: 1 and the new SHA',
      r2.stdout === expectedOut(SHA_Y, ['y.js']));
  });

  // the unit suite is still wired in
  const env = { ...OUTER_ENV };
  for (const k of Object.keys(env)) {
    if (/^PIPELINE_/.test(k) || k === 'NODE_TEST_CONTEXT') delete env[k];
  }
  const present = fs.existsSync(path.join(ROOT, 'scripts', 'test-heldback-store.sh'));
  let status = null;
  let all = [];
  if (present) {
    const s = spawnSync('bash', ['scripts/test-heldback-store.sh'], { cwd: ROOT, encoding: 'utf8', env, timeout: T_SUITE });
    status = s.status;
    all = lines(`${s.stdout || ''}\n${s.stderr || ''}`);
  }
  check('6 [guard] bash scripts/test-heldback-store.sh exits 0', status === 0);
  check('6 [guard] the suite prints at least 10 lines starting PASS', all.filter((l) => /^PASS/.test(l)).length >= 10);
  check('6 [guard] the suite prints no line starting FAIL', present && status !== null && !all.some((l) => /^FAIL/.test(l)));
});

try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ }
process.exit(failed);
