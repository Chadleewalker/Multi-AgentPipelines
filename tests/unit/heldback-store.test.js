// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Re-runnable checks for scripts/heldback.js — the planning-time half of held-back test sets
// (DESIGN.md §3.1 "Held-back tests", change-log row `held-back-tests`).
//
// tests/acceptance/repo-h6w/ froze this tool's contract and is never run again; this file is
// what keeps it covered. It is deliberately not a copy of that suite: it carries the fixtures a
// frozen directory structurally could not, and the ones the task's own spec recorded as
// `[untested]` because the verifier runs on Linux.
//
//   S1  module shape: the exports, built-in modules only, nothing at load time
//   S2  isSafeIssueId, including the near misses either side of every rule
//   S3  one store of a known set: the SHA computed here, the output byte for byte, no parent
//   S4  tree paths are forward-slash paths at any depth, and sorted by the byte order of the
//       full path — the Windows half of this is why the suite runs in the host sweep
//   S5  byte fidelity against a target that is actively configured to rewrite line endings
//   S6  the identity rule, and that the caller's GIT_AUTHOR_* cannot reach the commit
//   S7  refusals, each paired with an authorised control through the same entry point
//   S8  nothing else in the target is touched, and the working directory is not the target
//   S9  argument handling returns a number rather than ending the process
//   S10 the ref already exists, and what `--replace` overwrites on each side
//   S11 a path under tests/heldback/ is tracked — asked of `origin` now, not of any stored copy
//   S12 <dir> resolves to the target's own tests/acceptance folder, or below it
//   S13 the reachability check after the store: ancestry, annotated tags, and the refs it must
//       not create while asking
//   S14 could not run (exit 2), and its precedence over a refusal that also applies
//
// S10 to S14 each pair every refusal with an authorised control through the same entry point and
// into the same fixture, because a tool that refuses everything satisfies the refusals alone.
//
// Docker-free, network-free and bd-free: every repository is a throwaway one under the OS temp
// directory, every expected SHA is computed here from the file bytes, and the tool is always run
// as a child process by absolute path from a working directory that is not the target.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const TOOL = path.join(ROOT, 'scripts', 'heldback.js');
const REF_PREFIX = 'refs/pipeline/heldback/';
const DATE = '1767323045 +0000';
const PIPELINE_ID = 'pipeline <pipeline@localhost>';
const T_GIT = 60000;
const T_TOOL = 60000;

let failed = 0;
let checks = 0;
function check(name, cond) {
  checks += 1;
  console.log(`${cond ? 'ok' : 'FAIL'} - ${name}`);
  if (!cond) failed = 1;
}
// A section never ends the file: an unexpected error is one FAIL line and the rest still runs.
function section(name, fn) {
  try { fn(); } catch (e) { check(`${name}: the section ran to its end (${e && e.message})`, false); }
}

// ---- isolation -------------------------------------------------------------------------
// The sweep runs this from a real checkout on a host with a real git identity, so the fixtures
// own their configuration outright: an inherited user.email would silently satisfy S6's
// "neither is set" case and an inherited GIT_DIR would aim a fixture's git at this repository.
for (const k of Object.keys(process.env)) {
  if (/^(GIT_|PIPELINE_)/.test(k) || k === 'EMAIL' || k === 'NODE_TEST_CONTEXT') delete process.env[k];
}
let tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'unit-heldback-store-'));
try { tmp = fs.realpathSync.native(tmp); } catch { /* keep the unresolved path */ }
const home = path.join(tmp, 'home');
fs.mkdirSync(home);
const globalCfg = path.join(tmp, 'gitconfig');
fs.writeFileSync(globalCfg, '');
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.GIT_CONFIG_GLOBAL = globalCfg;
process.env.GIT_CONFIG_NOSYSTEM = '1';

// ---- git, with the fixture's own identity ------------------------------------------------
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
// "<exit code>|<standard output>", so a failing command never reads as an empty listing.
function show(cwd, args) {
  const r = git(cwd, args);
  return `${r.status}|${r.stdout || ''}`;
}
const fwd = (p) => p.replace(/\\/g, '/');
const refSha = (repo, ref) => {
  const r = git(repo, ['rev-parse', '--verify', '--quiet', ref]);
  return r.status === 0 ? (r.stdout || '').trim() : '';
};
const REF_FMT = '--format=%(refname) %(objectname) %(objecttype)';
const refListing = (repo) => show(repo, ['for-each-ref', REF_FMT, 'refs/heads', 'refs/tags', 'refs/pipeline']);

// ---- the SHA arithmetic, done here rather than read back from the tool ---------------------
const sha1 = (buf) => crypto.createHash('sha1').update(buf).digest('hex');
const objectId = (type, body) => sha1(Buffer.concat([Buffer.from(`${type} ${body.length}\0`, 'latin1'), body]));
const blobId = (bytes) => objectId('blob', bytes);
// node: Map of name -> Buffer (a file) or Map (a folder). Git orders a tree by name bytes, a
// folder compared as if its name ended in "/".
function treeId(node) {
  const entries = [...node.entries()].map(([name, v]) => {
    const isDir = v instanceof Map;
    return {
      key: Buffer.from(isDir ? `${name}/` : name),
      name,
      mode: isDir ? '40000' : '100644',
      id: isDir ? treeId(v) : blobId(v),
    };
  });
  entries.sort((a, b) => Buffer.compare(a.key, b.key));
  const body = Buffer.concat(entries.map((e) => Buffer.concat([
    Buffer.from(`${e.mode} ${e.name}\0`), Buffer.from(e.id, 'hex'),
  ])));
  return objectId('tree', body);
}
function treeNodeOf(files, issueId) {
  const root = new Map();
  for (const [rel, bytes] of files) {
    const parts = ['tests', 'heldback', issueId, ...rel.split('/')];
    let node = root;
    for (const p of parts.slice(0, -1)) {
      if (!node.has(p)) node.set(p, new Map());
      node = node.get(p);
    }
    node.set(parts[parts.length - 1], bytes);
  }
  return root;
}
const MESSAGE = (issueId) => `Held-back tests for ${issueId}\n`;
function expectedCommit(files, issueId, identity) {
  const text = `tree ${treeId(treeNodeOf(files, issueId))}\nauthor ${identity} ${DATE}\n`
    + `committer ${identity} ${DATE}\n\n${MESSAGE(issueId)}`;
  return objectId('commit', Buffer.from(text));
}

// ---- putting the very same commit into a repository without the tool ------------------------
// Objects only, and no ref: the caller points a ref at the result or pushes it. This is what makes
// the reachability section discriminating — the ref it plants is at the exact SHA the store is
// about to produce, so the tool cannot pass by storing something else.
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
  return must(repo, ['mktree'], { input: `${rows.join('\n')}\n` });
}
function plantCommit(repo, files, issueId, parent) {
  const tree = plantTree(repo, treeNodeOf(files, issueId));
  return must(repo, ['commit-tree', tree, ...(parent ? ['-p', parent] : [])], {
    input: parent ? 'fixture: a child of the held-back commit\n' : MESSAGE(issueId),
    env: { ...process.env, ...PIPELINE_ENV },
  });
}

// ---- running the tool ------------------------------------------------------------------
// A wrong identity is planted on every run: the tool must not read these four, and must read
// the two dates.
const WRONG_IDENTITY = {
  GIT_AUTHOR_NAME: 'Wrong Author', GIT_AUTHOR_EMAIL: 'wrong-author@example.invalid',
  GIT_COMMITTER_NAME: 'Wrong Committer', GIT_COMMITTER_EMAIL: 'wrong-committer@example.invalid',
};
function toolEnv(extra) {
  return { ...process.env, GIT_AUTHOR_DATE: DATE, GIT_COMMITTER_DATE: DATE, ...WRONG_IDENTITY, ...(extra || {}) };
}
function runToolAt(cwd, args, extraEnv) {
  const r = spawnSync(process.execPath, [TOOL, ...args], { cwd, env: toolEnv(extraEnv), timeout: T_TOOL });
  return {
    status: r.status,
    stdout: r.stdout ? r.stdout.toString('latin1') : '',
    stderr: r.stderr ? r.stderr.toString('latin1') : '',
  };
}
const runTool = (fx, args, extraEnv) => runToolAt(fx.elsewhere, args, extraEnv);
const runStore = (fx, id, extraEnv) =>
  runTool(fx, ['store', '--repo', fx.target, '--issue', id, '--from', fx.dir], extraEnv);
// The standard request, from the second clone, with anything a case changes. `issue` defaults to
// repo-abc and `cwd` to a clone that is NOT the target, so a tool reading the working directory
// instead of --repo writes to the wrong repository and every expectation here fails.
const request = (fx, o = {}) => ['store',
  '--repo', o.repo === undefined ? fx.target : o.repo,
  '--issue', o.issue === undefined ? 'repo-abc' : o.issue,
  '--from', o.from === undefined ? fx.dir : o.from,
  ...(o.extra || [])];
const doStore = (fx, o = {}) => runToolAt(o.cwd || fx.elsewhere, request(fx, o), o.env);
const lines = (s) => String(s || '').split(/\r?\n/);
const hasStoredLine = (s) => lines(s).some((l) => /^stored:/.test(l));
const hasALine = (s) => /\S/.test(String(s || ''));

// ---- the three outcomes, each judged the same way everywhere ---------------------------------
// "Nothing stored" is the invariant the refusals and the could-not-run cases share: every ref
// under refs/heads/, refs/tags/ and refs/pipeline/ is the same on both sides before and after, and
// standard output carries no line a caller would read as a success.
const listings = (fx) => ({ t: refListing(fx.target), o: refListing(fx.origin) });
function nothingStored(label, fx, w, r) {
  check(`${label}: the target's ref listing is identical before and after`,
    refListing(fx.target) === w.t && /^0\|/.test(w.t));
  check(`${label}: origin's ref listing is identical before and after`,
    refListing(fx.origin) === w.o && /^0\|/.test(w.o));
  check(`${label}: standard output has no line starting "stored:"`, !hasStoredLine(r.stdout));
}
function refusedCase(label, fx, w, r, present, absent) {
  check(`${label}: exits 1`, r.status === 1);
  for (const p of present) check(`${label}: standard error contains "${p}"`, r.stderr.includes(p));
  for (const a of absent || []) {
    check(`${label}: standard error does not contain "${a}"`, r.status !== null && !r.stderr.includes(a));
  }
  nothingStored(label, fx, w, r);
}
function couldNotRunCase(label, fx, w, r) {
  check(`${label}: exits 2`, r.status === 2);
  check(`${label}: at least one line on standard error`, hasALine(r.stderr));
  nothingStored(label, fx, w, r);
}
function storedCase(label, fx, r, sha, issueId = 'repo-abc') {
  const ref = `${REF_PREFIX}${issueId}`;
  check(`${label}: exits 0`, r.status === 0);
  check(`${label}: standard output has the line "stored: ${ref}"`, lines(r.stdout).includes(`stored: ${ref}`));
  check(`${label}: the ref in the target is the SHA computed here`, refSha(fx.target, ref) === sha);
  check(`${label}: the ref in origin is the same SHA`, refSha(fx.origin, ref) === sha);
}
// The ref's history as "<sha> <parents...>" lines.
function historyOf(repo, issueId = 'repo-abc') {
  const h = git(repo, ['rev-list', '--parents', `${REF_PREFIX}${issueId}`]);
  return h.status === 0 ? lines(h.stdout).filter(Boolean) : null;
}
function writeSet(dir, files) {
  for (const [rel, bytes] of files) {
    const full = path.join(dir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, bytes);
  }
  return dir;
}

// ---- fixture ------------------------------------------------------------------------------
// <base>/origin.git  bare, branch trunk     <base>/target     the working clone
// <base>/held        the file set           <base>/elsewhere  a second clone: the tool's cwd
//
// opts.attributes and opts.autocrlf are what make S5 discriminating: a target that is actively
// configured to rewrite line endings is the only fixture that can tell "the bytes are hashed as
// given" apart from "the set went through an index or a checkout".
function makeFixture(name, files, opts = {}) {
  const base = path.join(tmp, name);
  const fx = {
    base,
    origin: path.join(base, 'origin.git'),
    target: path.join(base, 'target'),
    dir: path.join(base, 'held'),
    elsewhere: path.join(base, 'elsewhere'),
  };
  fs.mkdirSync(base);
  must(base, ['init', '--quiet', '--bare', '-b', 'trunk', fx.origin]);
  must(base, ['clone', '--quiet', fwd(fx.origin), fx.target]);
  must(fx.target, ['symbolic-ref', 'HEAD', 'refs/heads/trunk']);
  fs.writeFileSync(path.join(fx.target, '.gitattributes'), opts.attributes || '*.sh text eol=lf\n');
  fs.writeFileSync(path.join(fx.target, 'README.md'), '# fixture target\n');
  fs.writeFileSync(path.join(fx.target, 'staged.txt'), 'one\n');
  fs.writeFileSync(path.join(fx.target, 'unstaged.txt'), 'one\n');
  must(fx.target, ['add', '.gitattributes', 'README.md', 'staged.txt', 'unstaged.txt']);
  must(fx.target, ['commit', '--quiet', '-m', 'fixture: first commit']);
  must(fx.target, ['push', '--quiet', '-u', 'origin', 'trunk']);
  must(fx.target, ['tag', 'v1']);
  must(fx.target, ['push', '--quiet', 'origin', 'refs/tags/v1']);
  must(fx.target, ['config', 'core.autocrlf', opts.autocrlf || 'true']);
  fs.writeFileSync(path.join(fx.target, 'staged.txt'), 'two\n');
  must(fx.target, ['add', 'staged.txt']);
  fs.writeFileSync(path.join(fx.target, 'unstaged.txt'), 'two\n');
  must(base, ['clone', '--quiet', fwd(fx.origin), fx.elsewhere]);

  fs.mkdirSync(fx.dir, { recursive: true });
  for (const [rel, bytes] of files) {
    const full = path.join(fx.dir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, bytes);
  }
  for (const rel of opts.executable || []) {
    try { fs.chmodSync(path.join(fx.dir, ...rel.split('/')), 0o755); } catch { /* Windows */ }
  }
  // A folder holding no file, at any depth, must leave nothing in the tree.
  for (const rel of opts.emptyDirs || []) {
    fs.mkdirSync(path.join(fx.dir, ...rel.split('/')), { recursive: true });
  }
  return fx;
}
function tryFixture(name, files, opts) {
  try { return makeFixture(name, files, opts); } catch (e) {
    check(`fixture ${name} could be built (${e.message})`, false);
    return null;
  }
}

// Path plus hash of every file in the working tree outside .git.
function workTree(dir) {
  const lines = [];
  (function walk(d, rel) {
    const entries = fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const e of entries) {
      if (rel === '' && e.name === '.git') continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(d, e.name), r);
      else lines.push(`${r} ${sha1(fs.readFileSync(path.join(d, e.name)))}`);
    }
  }(dir, ''));
  return lines.join('\n');
}
function snapshot(target) {
  return {
    'git symbolic-ref HEAD': show(target, ['symbolic-ref', 'HEAD']),
    'git rev-parse HEAD': show(target, ['rev-parse', 'HEAD']),
    'the branches and tags': show(target, ['for-each-ref', REF_FMT, 'refs/heads', 'refs/tags']),
    'git ls-files -s': show(target, ['ls-files', '-s']),
    'git status --porcelain': show(target, ['status', '--porcelain']),
    'the working tree outside .git': workTree(target),
  };
}
// ls-tree -r as { path -> { mode, type, id } }.
function treeEntries(repo, ref) {
  const r = git(repo, ['ls-tree', '-r', '-z', ref]);
  if (r.status !== 0) return null;
  const map = new Map();
  for (const e of String(r.stdout || '').split('\0').filter(Boolean)) {
    const m = /^(\d+) (\w+) ([0-9a-f]{40})\t([\s\S]*)$/.exec(e);
    if (m) map.set(m[4], { mode: m[1], type: m[2], id: m[3] });
  }
  return map;
}

// The standard set, as the frozen suite defines it, plus the entries this suite adds.
const STANDARD = [
  ['B.js', Buffer.from('console.log("B");\n')],
  ['a-b.js', Buffer.from('// a-b: plain LF\nmodule.exports = 1;\n')],
  ['a.js', Buffer.from('console.log("a");\r\n// CRLF on purpose\r\n')],
  ['a/b.bin', Buffer.from([0x00, 0xff, 0x0d, 0x0a, 0x41])],
  ['t.sh', Buffer.from('#!/bin/sh\r\necho held-back\r\n')],
];
const STANDARD_ORDER = ['B.js', 'a-b.js', 'a.js', 'a/b.bin', 't.sh'];

// ================================================================================================
// S1 — module shape
// ================================================================================================
section('S1', () => {
  const src = fs.readFileSync(TOOL, 'utf8');
  const mod = require(TOOL);
  check('S1 REF_PREFIX is the string refs/pipeline/heldback/', mod.REF_PREFIX === REF_PREFIX);
  check('S1 main is a function', typeof mod.main === 'function');
  check('S1 isSafeIssueId is a function', typeof mod.isSafeIssueId === 'function');
  check('S1 the module exports exactly main, isSafeIssueId and REF_PREFIX',
    JSON.stringify(Object.keys(mod).sort()) === JSON.stringify(['REF_PREFIX', 'isSafeIssueId', 'main']));

  const builtins = require('module').builtinModules;
  const isBuiltin = (n) => builtins.includes(n) || (n.startsWith('node:') && builtins.includes(n.slice(5)));
  const names = [...src.matchAll(/\brequire\(\s*(['"`])([^'"`]*)\1\s*\)/g)].map((m) => m[2]);
  const foreign = names.filter((n) => !isBuiltin(n));
  check('S1 the tool requires at least one module', names.length > 0);
  check(`S1 every require('...') names a Node built-in${foreign.length ? ` (not built in: ${foreign.join(', ')})` : ''}`,
    foreign.length === 0);

  // Loading must do nothing: the module is required by this suite and by anything that wants
  // isSafeIssueId, and a tool that acted at load time would act there too.
  const q = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(TOOL)})`],
    { cwd: tmp, encoding: 'utf8', env: toolEnv(), timeout: T_TOOL });
  check('S1 requiring the module exits 0', q.status === 0);
  check('S1 requiring the module prints nothing on either stream', q.stdout === '' && q.stderr === '');
  check('S1 main() sits behind a require.main guard, so the module is requirable at all',
    /require\.main\s*===\s*module/.test(src));
  // The forward-slash rule is stated in the source as well as exercised by S4. On Linux a tree
  // path cannot be observed to carry a host separator, because the host separator already is
  // "/" — so on this host the structural check is the only one that can see the rule at all,
  // and on the Windows host S4 is.
  // Both halves, because the first alone is satisfied by a helper nothing calls: the rule has to
  // exist AND be the thing every collected path goes through. Building `childRel` with path.sep
  // and dropping the call is a mutation this host cannot otherwise see.
  check('S1 the source converts a host path separator to a forward slash',
    /split\(path\.sep\)\.join\('\/'\)/.test(src));
  check('S1 every collected path goes through that conversion',
    /rel:\s*toTreePath\(/.test(src));
  check('S1 the source never assembles a tree path with path.join',
    !/path\.join\([^)]*TREE_ROOT/.test(src));
});

// ================================================================================================
// S2 — isSafeIssueId
// ================================================================================================
section('S2', () => {
  const { isSafeIssueId } = require(TOOL);
  const SAFE = [
    'repo-b6k', 'repo-cl10', 'repo-4l8.1', 'a_b', 'a'.repeat(64),
    'a', '0', 'a.b.c', 'a1-2_3.4', 'repo-h6w', 'alock', 'a.locks', 'lock',
  ];
  const UNSAFE = [
    '', '..', 'a..b', '.a', '-a', 'a-', 'a--b', 'a_', 'a/b', 'a b', 'A-1', 'a.lock', 'a'.repeat(65),
    // The near misses either side of each rule.
    '-', '.', '_', 'a__b', 'a.-b', 'a-.b', '_a', 'a.', 'a\tb', 'a\nb', 'repo-abc.lock',
    'Repo-abc', 'repo abc', 'a'.repeat(64) + 'b', 'a/../b', 'a%b', 'a+b',
  ];
  const label = (id) => (id === '' ? 'the empty string' : /^a{64,}/.test(id) ? `${id.length} characters` : JSON.stringify(id));
  for (const id of SAFE) check(`S2 isSafeIssueId is true for ${label(id)}`, isSafeIssueId(id) === true);
  for (const id of UNSAFE) check(`S2 isSafeIssueId is false for ${label(id)}`, isSafeIssueId(id) === false);
  // A non-string must be false rather than throwing: the id reaches it from argv, but also from
  // any caller that imports the rule.
  for (const v of [undefined, null, 0, 1, {}, [], ['a'], true]) {
    check(`S2 isSafeIssueId is false for the non-string ${JSON.stringify(v) || String(v)}`, isSafeIssueId(v) === false);
  }
  check('S2 the length bound is exactly 64, not 63 or 65',
    isSafeIssueId('a'.repeat(63)) === true && isSafeIssueId('a'.repeat(64)) === true
    && isSafeIssueId('a'.repeat(65)) === false);
});

// ================================================================================================
// S3 — one store of the standard set
// ================================================================================================
section('S3', () => {
  const fx = tryFixture('s3', STANDARD, { executable: ['t.sh'], emptyDirs: ['empty', 'deep/er'] });
  if (!fx) return;
  const expected = expectedCommit(STANDARD, 'repo-abc', PIPELINE_ID);
  const ref = `${REF_PREFIX}repo-abc`;
  const r = runStore(fx, 'repo-abc');
  check('S3 store exits 0', r.status === 0);
  check('S3 store writes nothing to standard error', r.stderr === '');

  const history = git(fx.target, ['rev-list', '--parents', ref]);
  const histLines = String(history.stdout || '').split(/\r?\n/).filter(Boolean);
  check('S3 the ref\'s history is one commit with no parent',
    history.status === 0 && histLines.length === 1 && /^[0-9a-f]{40}$/.test(histLines[0]));

  const entries = treeEntries(fx.target, ref);
  const paths = STANDARD_ORDER.map((p) => `tests/heldback/repo-abc/${p}`);
  check('S3 the tree holds exactly the five paths and nothing else',
    !!entries && JSON.stringify([...entries.keys()].sort()) === JSON.stringify([...paths].sort()));
  check('S3 every entry is a blob with mode 100644',
    !!entries && [...entries.values()].every((e) => e.mode === '100644' && e.type === 'blob'));
  for (const [rel, bytes] of STANDARD) {
    const e = entries && entries.get(`tests/heldback/repo-abc/${rel}`);
    check(`S3 the blob for ${rel} is the SHA-1 of the file's raw bytes`, !!e && e.id === blobId(bytes));
  }
  check('S3 the commit SHA is the one computed here, without the tool', refSha(fx.target, ref) === expected);
  check('S3 origin and the target end with the same SHA',
    refSha(fx.origin, ref) === expected && refSha(fx.target, ref) === expected);

  const raw = String(git(fx.target, ['cat-file', 'commit', ref]).stdout || '');
  check('S3 the message is exactly one line plus one newline',
    raw.slice(raw.indexOf('\n\n') + 2) === 'Held-back tests for repo-abc\n');

  const expectedOut = [`stored: ${ref}`, `commit: ${expected}`, 'files: 5',
    ...paths.map((p) => `  ${p}`), 'pushed: origin'].join('\n') + '\n';
  check('S3 standard output is byte for byte the expected lines', r.stdout === expectedOut);

  // The mode is the tool's choice and not the filesystem's. On Windows the executable bit cannot
  // be set at all, so there the check cannot discriminate — which is the other half of why this
  // suite runs on both hosts.
  const exec = (() => {
    try { return (fs.statSync(path.join(fx.dir, 't.sh')).mode & 0o111) !== 0; } catch { return false; }
  })();
  if (exec) {
    check('S3 an executable source file is still stored with mode 100644',
      !!entries && entries.get('tests/heldback/repo-abc/t.sh').mode === '100644');
  } else {
    console.log('ok - S3 (skipped) this host cannot mark a file executable, so mode 100644 cannot be discriminating here');
    checks += 1;
  }
});

// ================================================================================================
// S4 — forward slashes at any depth, and the byte order of the full path
// ================================================================================================
section('S4', () => {
  // Z before a, and a-b before a.js before a/..., is byte order and not any locale's or any
  // case-insensitive comparison: a localeCompare sort puts "a.js" before "Z.js".
  const FILES = [
    ['Z.js', Buffer.from('Z\n')],
    ['a-b.js', Buffer.from('a-b\n')],
    ['a.js', Buffer.from('a\n')],
    ['a/a.txt', Buffer.from('aa\n')],
    ['a/b/c/deep.txt', Buffer.from('deep\n')],
    ['a0.txt', Buffer.from('a0\n')],
    ['t.sh', Buffer.from('t\n')],
  ];
  const fx = tryFixture('s4', FILES, { emptyDirs: ['empty', 'also/empty', 'a/b/empty', 'x/y/z'] });
  if (!fx) return;
  const ref = `${REF_PREFIX}repo-deep`;
  const r = runStore(fx, 'repo-deep');
  check('S4 store of a nested set exits 0', r.status === 0);

  const expectedPaths = FILES.map(([rel]) => `tests/heldback/repo-deep/${rel}`)
    .sort((a, b) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')));
  const printed = String(r.stdout || '').split('\n').filter((l) => l.startsWith('  ')).map((l) => l.slice(2));
  check('S4 the printed paths are sorted by the byte order of the full path',
    JSON.stringify(printed) === JSON.stringify(expectedPaths));
  check('S4 the byte order the fixture pins really differs from a case-insensitive one',
    expectedPaths[0].endsWith('/Z.js'));
  check('S4 no printed path contains a backslash', !printed.some((p) => p.includes('\\')));
  check('S4 a path three folders deep is printed with forward slashes',
    printed.includes('tests/heldback/repo-deep/a/b/c/deep.txt'));

  const entries = treeEntries(fx.target, ref);
  check('S4 the tree holds exactly the files, so empty folders at every depth left nothing',
    !!entries && JSON.stringify([...entries.keys()].sort()) === JSON.stringify([...expectedPaths].sort()));
  check('S4 no tree path contains a backslash',
    !!entries && ![...entries.keys()].some((p) => p.includes('\\')));
  check('S4 the files count is the number of regular files, not of folder entries',
    String(r.stdout || '').includes(`files: ${FILES.length}\n`));
  check('S4 the SHA is the one computed here for the nested set',
    refSha(fx.target, ref) === expectedCommit(FILES, 'repo-deep', PIPELINE_ID));
});

// ================================================================================================
// S5 — the bytes are the bytes, against a target configured to rewrite them
// ================================================================================================
section('S5', () => {
  const FILES = [
    ['crlf.txt', Buffer.from('a\r\nb\r\n')],
    ['lf.txt', Buffer.from('a\nb\n')],
    ['cr.txt', Buffer.from('a\rb\r')],
    ['mixed.txt', Buffer.from('a\r\n\nb\r')],
    ['bin.dat', Buffer.from([0x00, 0x01, 0x0d, 0x0a, 0xff, 0x41, 0x0d])],
    ['no-eol.txt', Buffer.from('no trailing newline')],
    ['sub/also.sh', Buffer.from('#!/bin/sh\r\nexit 0\r\n')],
  ];
  // Every path declared text with CRLF endings, and autocrlf on top: an export through a checkout
  // or an index would rewrite most of these, and the resulting set would fail a correct branch.
  const fx = tryFixture('s5', FILES, {
    attributes: '* text eol=crlf\n*.sh text eol=lf\n', autocrlf: 'true',
  });
  if (!fx) return;
  const ref = `${REF_PREFIX}repo-bytes`;
  const r = runStore(fx, 'repo-bytes');
  check('S5 store into a line-ending-rewriting target exits 0', r.status === 0);
  // `--local` on purpose: this wrapper's own `-c core.autocrlf=false` would otherwise answer for
  // the target, and the question is what the TARGET is configured to do.
  check('S5 control: the target really is configured to rewrite line endings',
    git(fx.target, ['config', '--local', '--get', 'core.autocrlf']).stdout.trim() === 'true'
    && fs.readFileSync(path.join(fx.target, '.gitattributes'), 'utf8').includes('text eol=crlf'));

  const entries = treeEntries(fx.target, ref);
  for (const [rel, bytes] of FILES) {
    const e = entries && entries.get(`tests/heldback/repo-bytes/${rel}`);
    // Two independent statements: the id is the id of these bytes, and the stored object reads
    // back as these bytes. The first can only be satisfied by storing them unchanged; the second
    // is what a reader of the set actually gets.
    check(`S5 ${rel} is stored under the id of its raw bytes`, !!e && e.id === blobId(bytes));
    const back = e ? spawnSync('git', ['cat-file', 'blob', e.id], { cwd: fx.target, timeout: T_GIT }) : null;
    check(`S5 ${rel} reads back byte for byte`,
      !!back && back.status === 0 && Buffer.compare(back.stdout, bytes) === 0);
  }
  check('S5 the SHA is the one computed here from the raw bytes',
    refSha(fx.target, ref) === expectedCommit(FILES, 'repo-bytes', PIPELINE_ID));
  check('S5 control: a CRLF file in this fixture would have been rewritten by the index',
    (() => {
      // The control that gives the check above its meaning: the same bytes added through the
      // target's index do change, so "unchanged" is a property of the tool and not of git.
      const probe = path.join(fx.target, 'crlf-probe.txt');
      fs.writeFileSync(probe, FILES[0][1]);
      must(fx.target, ['-c', 'core.autocrlf=true', 'add', '--', 'crlf-probe.txt']);
      const staged = must(fx.target, ['ls-files', '-s', '--', 'crlf-probe.txt']).split(/\s+/)[1];
      must(fx.target, ['rm', '-q', '--cached', '--', 'crlf-probe.txt']);
      fs.rmSync(probe, { force: true });
      return staged !== blobId(FILES[0][1]);
    })());
});

// ================================================================================================
// S6 — the identity rule
// ================================================================================================
section('S6', () => {
  const ref = `${REF_PREFIX}repo-abc`;
  const both = tryFixture('s6-both', STANDARD, { executable: ['t.sh'] });
  if (both) {
    must(both.target, ['config', 'user.name', 'Fixture Planner']);
    must(both.target, ['config', 'user.email', 'planner@example.invalid']);
    const r = runStore(both, 'repo-abc');
    const want = expectedCommit(STANDARD, 'repo-abc', 'Fixture Planner <planner@example.invalid>');
    check('S6 with both set in the target, store exits 0', r.status === 0);
    check('S6 with both set, the commit is the one computed with the target\'s identity',
      refSha(both.target, ref) === want && refSha(both.origin, ref) === want);
    const raw = String(git(both.target, ['cat-file', 'commit', ref]).stdout || '');
    check('S6 with both set, the committer is the same as the author',
      raw.includes('\nauthor Fixture Planner <planner@example.invalid> ')
      && raw.includes('\ncommitter Fixture Planner <planner@example.invalid> '));
    check('S6 the wrong identity planted in the environment reached neither line',
      !raw.includes('Wrong Author') && !raw.includes('Wrong Committer'));
  }
  // Only one of the two set is the case the rule is written for: half an identity is not an
  // identity, and git would otherwise invent the other half from the host.
  for (const [name, args] of [
    ['only user.name', ['config', 'user.name', 'Fixture Planner']],
    ['only user.email', ['config', 'user.email', 'planner@example.invalid']],
  ]) {
    const fx = tryFixture(`s6-${name.replace(/[^a-z]/g, '')}`, STANDARD, {});
    if (!fx) continue;
    must(fx.target, args);
    const r = runStore(fx, 'repo-abc');
    check(`S6 with ${name} set in the target, store exits 0`, r.status === 0);
    const raw = String(git(fx.target, ['cat-file', 'commit', ref]).stdout || '');
    check(`S6 with ${name} set, the author is ${PIPELINE_ID}`, raw.includes(`\nauthor ${PIPELINE_ID} ${DATE}\n`));
    check(`S6 with ${name} set, the committer is ${PIPELINE_ID}`, raw.includes(`\ncommitter ${PIPELINE_ID} ${DATE}\n`));
    check(`S6 with ${name} set, the SHA is the pipeline-identity one`,
      refSha(fx.target, ref) === expectedCommit(STANDARD, 'repo-abc', PIPELINE_ID));
  }
  // The dates are honoured, which is the whole reason a SHA can be computed beforehand.
  const dated = tryFixture('s6-dates', STANDARD, {});
  if (dated) {
    const other = '1700000000 +0000';
    const r = runStore(dated, 'repo-abc', { GIT_AUTHOR_DATE: other, GIT_COMMITTER_DATE: other });
    check('S6 a different pair of dates is honoured and changes the SHA', r.status === 0
      && refSha(dated.target, ref) !== expectedCommit(STANDARD, 'repo-abc', PIPELINE_ID));
    const raw = String(git(dated.target, ['cat-file', 'commit', ref]).stdout || '');
    check('S6 the commit carries the dates it was given', raw.includes(`\nauthor ${PIPELINE_ID} ${other}\n`));
  }
});

// ================================================================================================
// S7 — refusals, each paired with an authorised control
// ================================================================================================
section('S7', () => {
  const fx = tryFixture('s7-ids', STANDARD, {});
  if (fx) {
    for (const id of ['A-1', 'a/b', 'a--b', 'a_', 'a'.repeat(65), '', 'a.lock', 'a b']) {
      const t0 = refListing(fx.target);
      const o0 = refListing(fx.origin);
      const r = runStore(fx, id);
      const shown = id === '' ? 'the empty string' : JSON.stringify(id).slice(0, 20);
      check(`S7 store with ${shown} exits 2`, r.status === 2);
      check(`S7 store with ${shown} writes at least one line to standard error`, hasALine(r.stderr));
      check(`S7 store with ${shown} prints no line starting "stored:"`, !hasStoredLine(r.stdout));
      check(`S7 store with ${shown} leaves both ref listings as they were`,
        refListing(fx.target) === t0 && refListing(fx.origin) === o0 && /^0\|/.test(t0) && /^0\|/.test(o0));
    }
    // The control: every refusal above is also true of a tool that refuses everything.
    const ok = runStore(fx, 'repo-abc');
    check('S7 control: a safe id stores into the same fixture and exits 0', ok.status === 0);
    check('S7 control: the ref then exists on both sides',
      /^[0-9a-f]{40}$/.test(refSha(fx.target, `${REF_PREFIX}repo-abc`))
      && refSha(fx.origin, `${REF_PREFIX}repo-abc`) === refSha(fx.target, `${REF_PREFIX}repo-abc`));
  }

  const rej = tryFixture('s7-push', STANDARD, {});
  if (rej) {
    const ref = `${REF_PREFIX}repo-abc`;
    // The control first, into the same origin before the hook is installed: it proves the fixture
    // can store at all, so the refusal below is the hook's doing.
    const before = runStore(rej, 'repo-control');
    check('S7 control: this origin accepts a push before the hook is installed', before.status === 0);

    const hook = path.join(rej.origin, 'hooks', 'pre-receive');
    fs.mkdirSync(path.dirname(hook), { recursive: true });
    fs.writeFileSync(hook, '#!/bin/sh\necho "fixture: this origin rejects every push" >&2\nexit 1\n');
    fs.chmodSync(hook, 0o755);
    check('S7 control: the rejecting origin still answers reads', git(rej.target, ['ls-remote', 'origin']).status === 0);
    const probe = git(rej.target, ['push', '--quiet', 'origin', 'HEAD:refs/heads/probe']);
    check('S7 control: the rejecting origin refuses a push of its own',
      probe.status !== 0 && refSha(rej.origin, 'refs/heads/probe') === '');

    const t0 = refListing(rej.target);
    const o0 = refListing(rej.origin);
    const r = runStore(rej, 'repo-abc');
    check('S7 a rejected push exits 2', r.status === 2);
    check('S7 a rejected push writes at least one line to standard error', hasALine(r.stderr));
    check('S7 a rejected push prints no line starting "stored:"', !hasStoredLine(r.stdout));
    check('S7 a rejected push leaves the ref in neither the target nor origin',
      refSha(rej.target, ref) === '' && refSha(rej.origin, ref) === '');
    check('S7 a rejected push leaves both ref listings as they were',
      refListing(rej.target) === t0 && refListing(rej.origin) === o0);
    // origin is written first, so the target can never be left claiming a set origin refused.
    check('S7 the earlier stored set is untouched by the failure',
      refSha(rej.target, `${REF_PREFIX}repo-control`) === refSha(rej.origin, `${REF_PREFIX}repo-control`)
      && /^[0-9a-f]{40}$/.test(refSha(rej.target, `${REF_PREFIX}repo-control`)));
  }
});

// ================================================================================================
// S8 — nothing else is touched, and the working directory is not the target
// ================================================================================================
section('S8', () => {
  const fx = tryFixture('s8', STANDARD, { executable: ['t.sh'], emptyDirs: ['empty'] });
  if (!fx) return;
  check('S8 fixture: the target carries a staged change and an unstaged change',
    /^M  staged\.txt$/m.test(git(fx.target, ['status', '--porcelain']).stdout || '')
    && /^ M unstaged\.txt$/m.test(git(fx.target, ['status', '--porcelain']).stdout || ''));
  const before = snapshot(fx.target);
  const elsewhereBefore = snapshot(fx.elsewhere);
  const r = runStore(fx, 'repo-abc');
  check('S8 store exits 0', r.status === 0);
  const after = snapshot(fx.target);
  for (const k of Object.keys(before)) {
    check(`S8 ${k} is identical before and after`,
      before[k] === after[k] && !/^(?:[1-9][0-9]*|null)[|]/.test(before[k]));
  }
  check('S8 tests/heldback does not exist in the target\'s working tree',
    !fs.existsSync(path.join(fx.target, 'tests', 'heldback')));

  // --repo, never the working directory. The tool was started in a second clone of the same
  // origin, which is the fixture a tool that read the working directory would have written to.
  check('S8 the working directory the tool ran in is not the target',
    path.resolve(fx.elsewhere) !== path.resolve(fx.target));
  check('S8 the working directory gained no ref under refs/pipeline/',
    show(fx.elsewhere, ['for-each-ref', '--format=%(refname)', 'refs/pipeline']) === '0|');
  check('S8 the working directory does not hold the commit',
    git(fx.elsewhere, ['cat-file', '-e', refSha(fx.target, `${REF_PREFIX}repo-abc`)]).status !== 0);
  const elsewhereAfter = snapshot(fx.elsewhere);
  for (const k of Object.keys(elsewhereBefore)) {
    check(`S8 the working directory's ${k} is identical before and after`, elsewhereBefore[k] === elsewhereAfter[k]);
  }
  // An ordinary clone does not carry the set; fetching the ref by name does.
  const fresh = path.join(fx.base, 'fresh');
  const cl = git(fx.base, ['clone', '--quiet', '--no-local', fwd(fx.origin), fresh]);
  check('S8 fixture: an ordinary clone of origin succeeds', cl.status === 0);
  if (cl.status === 0) {
    const sha = refSha(fx.target, `${REF_PREFIX}repo-abc`);
    check('S8 the new clone has no ref under refs/pipeline/',
      show(fresh, ['for-each-ref', '--format=%(refname)', 'refs/pipeline']) === '0|');
    check('S8 the new clone does not hold the commit', git(fresh, ['cat-file', '-e', sha]).status === 1);
    check('S8 the new clone\'s working tree has no tests/heldback',
      !fs.existsSync(path.join(fresh, 'tests', 'heldback')));
    const f = git(fresh, ['fetch', '--quiet', 'origin', `${REF_PREFIX}repo-abc`]);
    check('S8 fetching the ref by name succeeds there, and FETCH_HEAD is the SHA',
      f.status === 0 && refSha(fresh, 'FETCH_HEAD') === sha);
  }
});

// ================================================================================================
// S9 — main returns a number rather than ending the process
// ================================================================================================
section('S9', () => {
  const fx = tryFixture('s9', STANDARD, {});
  if (!fx) return;
  // Every call is made in one child process that keeps running afterwards and writes what it saw.
  const probe = path.join(fx.base, 'probe.js');
  const result = path.join(fx.base, 'probe.json');
  fs.writeFileSync(probe, `'use strict';
const fs = require('fs');
const m = require(${JSON.stringify(TOOL)});
const steps = [];
for (const [name, argv] of ${JSON.stringify([
    ['valid', ['store', '--repo', fx.target, '--issue', 'repo-abc', '--from', fx.dir]],
    ['unsafe', ['store', '--repo', fx.target, '--issue', 'A-1', '--from', fx.dir]],
    ['no-command', []],
    ['unknown-command', ['fetch']],
    ['unknown-flag', ['store', '--repo', fx.target, '--issue', 'repo-abc', '--from', fx.dir, '--bogus']],
    ['missing-repo', ['store', '--issue', 'repo-abc', '--from', fx.dir]],
    // --replace is an option now, so the call that was the "unknown flag" case has to move: this
    // one is here to prove the flag is understood rather than merely tolerated.
    ['replace', ['store', '--repo', fx.target, '--issue', 'repo-abc', '--from', fx.dir, '--replace']],
  ])}) {
  let v;
  try { const rc = m.main(argv); v = typeof rc + ':' + String(rc); } catch (e) { v = 'threw: ' + String(e && e.message); }
  steps.push([name, v]);
  fs.writeFileSync(${JSON.stringify(result)}, JSON.stringify(steps));
}
fs.writeFileSync(${JSON.stringify(result)}, JSON.stringify(steps));
`);
  const run = spawnSync(process.execPath, [probe], { cwd: fx.elsewhere, env: toolEnv(), timeout: T_TOOL * 2 });
  let steps = {};
  try { steps = Object.fromEntries(JSON.parse(fs.readFileSync(result, 'utf8'))); } catch { /* fails below */ }
  check('S9 the probe process ran every call and exited 0', run.status === 0);
  check('S9 main returns the number 0 for a valid store', steps.valid === 'number:0');
  check('S9 main returns the number 2 for an unsafe id', steps.unsafe === 'number:2');
  check('S9 main returns the number 0 for a store with --replace', steps.replace === 'number:0');
  check('S9 the process survived every call, so main ended nothing',
    Object.keys(steps).length === 7);
  // What must hold for the rest is only that each is a non-zero number and creates nothing; which
  // code each one carries is S14's business.
  for (const name of ['no-command', 'unknown-command', 'unknown-flag', 'missing-repo']) {
    check(`S9 main returns a non-zero number for ${name}`,
      /^number:[1-9][0-9]*$/.test(String(steps[name])));
  }
  check('S9 none of those created a ref in origin',
    show(fx.origin, ['for-each-ref', '--format=%(refname)', 'refs/pipeline'])
      === `0|${REF_PREFIX}repo-abc\n`);
});

// The two sets the safety sections store: one to replace the standard set with, and one small
// enough that a fixture outside the target costs nothing.
const REPLACEMENT = [
  ['y.js', Buffer.from('module.exports = "y";\n')],
  ['z/w.js', Buffer.from('module.exports = "w";\n')],
];
const ONE = [['one.js', Buffer.from('module.exports = 1;\n')]];
const TRACKED = 'tests/heldback/other/t.js';
const TRACKED_MSG = 'tests/heldback/ is tracked';
function writeTracked(repo) {
  const f = path.join(repo, ...TRACKED.split('/'));
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, '// fixture: a held-back file that got tracked\n');
}

// ================================================================================================
// S10 — the ref already exists, and --replace
// ================================================================================================
section('S10', () => {
  const ref = `${REF_PREFIX}repo-abc`;
  const both = tryFixture('s10-both', STANDARD, {});
  if (both) {
    // The control first, and it is what makes every refusal below mean anything: the same request
    // into the same fixture stores, so a tool that refuses everything cannot pass this section.
    const first = runStore(both, 'repo-abc');
    storedCase('S10 control: the first store into a clean fixture', both, first,
      expectedCommit(STANDARD, 'repo-abc', PIPELINE_ID));
    const w = listings(both);
    refusedCase('S10 a second store after a successful one', both, w, runStore(both, 'repo-abc'),
      ['exists on local', 'exists on origin']);

    const dir2 = writeSet(path.join(both.base, 'held2'), REPLACEMENT);
    const want = expectedCommit(REPLACEMENT, 'repo-abc', PIPELINE_ID);
    const r = doStore(both, { from: dir2, extra: ['--replace'] });
    storedCase('S10 --replace with a different file set', both, r, want);
    check('S10 --replace left a SHA different from the one it replaced',
      refSha(both.target, ref) === want && want !== expectedCommit(STANDARD, 'repo-abc', PIPELINE_ID));
    for (const [side, repo] of [['the target', both.target], ['origin', both.origin]]) {
      const h = historyOf(repo);
      check(`S10 after --replace the ref's history in ${side} is one commit with no parent`,
        !!h && h.length === 1 && /^[0-9a-f]{40}$/.test(h[0]));
      const entries = treeEntries(repo, ref);
      check(`S10 after --replace the tree in ${side} lists the new set's two paths only`,
        !!entries && JSON.stringify([...entries.keys()].sort())
          === JSON.stringify(['tests/heldback/repo-abc/y.js', 'tests/heldback/repo-abc/z/w.js']));
    }
  }
  // Each side on its own. These two are the only fixtures that can tell "the message names the
  // side that holds it" apart from "the message names both whenever either holds it": the absent
  // phrase is the discriminating half, and it is the half a fixture holding both cannot see.
  const localOnly = tryFixture('s10-local', STANDARD, {});
  if (localOnly) {
    must(localOnly.target, ['update-ref', ref, 'HEAD']);
    check('S10 fixture: the ref exists only in the target',
      refSha(localOnly.target, ref) !== '' && refSha(localOnly.origin, ref) === '');
    const w = listings(localOnly);
    refusedCase('S10 the ref exists only in the target', localOnly, w, runStore(localOnly, 'repo-abc'),
      ['exists on local'], ['exists on origin']);
    storedCase('S10 --replace when only the target holds the ref', localOnly,
      doStore(localOnly, { extra: ['--replace'] }), expectedCommit(STANDARD, 'repo-abc', PIPELINE_ID));
  }
  const originOnly = tryFixture('s10-origin', STANDARD, {});
  if (originOnly) {
    // Pushing by ref name makes no ref in the target, which is what gives this case its own shape.
    must(originOnly.target, ['push', '--quiet', 'origin', `HEAD:${ref}`]);
    check('S10 fixture: the ref exists only in origin',
      refSha(originOnly.target, ref) === '' && refSha(originOnly.origin, ref) !== '');
    const w = listings(originOnly);
    refusedCase('S10 the ref exists only in origin', originOnly, w, runStore(originOnly, 'repo-abc'),
      ['exists on origin'], ['exists on local']);
    const want = expectedCommit(STANDARD, 'repo-abc', PIPELINE_ID);
    storedCase('S10 --replace when only origin holds the ref', originOnly,
      doStore(originOnly, { extra: ['--replace'] }), want);
  }
  const fresh = tryFixture('s10-fresh', STANDARD, {});
  if (fresh) {
    storedCase('S10 --replace for an id never stored', fresh, doStore(fresh, { extra: ['--replace'] }),
      expectedCommit(STANDARD, 'repo-abc', PIPELINE_ID));
  }
});

// ================================================================================================
// S11 — a path under tests/heldback/ is tracked
// ================================================================================================
section('S11', () => {
  const committed = tryFixture('s11-committed', STANDARD, {});
  if (committed) {
    writeTracked(committed.target);
    must(committed.target, ['add', TRACKED]);
    must(committed.target, ['commit', '--quiet', '-m', 'fixture: a tracked held-back file']);
    check('S11 fixture: the file is committed on the target\'s current branch and not pushed',
      show(committed.target, ['ls-tree', '-r', '--name-only', 'HEAD', '--', 'tests/heldback']) === `0|${TRACKED}\n`
      && show(committed.origin, ['ls-tree', '-r', '--name-only', 'refs/heads/trunk', '--', 'tests/heldback']) === '0|');
    const w = listings(committed);
    refusedCase('S11 committed on the current branch, not pushed', committed, w,
      runStore(committed, 'repo-abc'), [TRACKED_MSG]);
  }
  const staged = tryFixture('s11-staged', STANDARD, {});
  if (staged) {
    writeTracked(staged.target);
    must(staged.target, ['add', TRACKED]);
    check('S11 fixture: the file is staged and not committed',
      show(staged.target, ['ls-files', '--', 'tests/heldback']) === `0|${TRACKED}\n`
      && show(staged.target, ['ls-tree', '-r', '--name-only', 'HEAD', '--', 'tests/heldback']) === '0|');
    const w = listings(staged);
    refusedCase('S11 only staged with git add', staged, w, runStore(staged, 'repo-abc'), [TRACKED_MSG]);
  }
  // The discriminating fixture of the whole section. The file is on origin's default branch as
  // origin holds it NOW, and every wrong way of answering "which branch is that, and what is on
  // it" is planted here with the opposite answer: the target is on another branch, its own copy of
  // origin's trunk predates the file, its committed pipeline.config.json names "other", and no
  // branch called main exists for a hard-coded name to find.
  const live = tryFixture('s11-default', STANDARD, {});
  if (live) {
    fs.writeFileSync(path.join(live.target, 'pipeline.config.json'), '{\n  "defaultBranch": "other"\n}\n');
    must(live.target, ['add', 'pipeline.config.json']);
    must(live.target, ['commit', '--quiet', '-m', 'fixture: a config that names another branch']);
    must(live.target, ['push', '--quiet', 'origin', 'trunk']);
    must(live.target, ['checkout', '--quiet', '-b', 'other']);
    must(live.target, ['push', '--quiet', '-u', 'origin', 'other']);
    must(live.elsewhere, ['pull', '--quiet', '--ff-only', 'origin', 'trunk']);
    writeTracked(live.elsewhere);
    must(live.elsewhere, ['add', TRACKED]);
    must(live.elsewhere, ['commit', '--quiet', '-m', 'fixture: a tracked held-back file']);
    must(live.elsewhere, ['push', '--quiet', 'origin', 'trunk']);

    check('S11 fixture: origin\'s HEAD points to trunk and the file is on it now',
      show(live.origin, ['symbolic-ref', 'HEAD']) === '0|refs/heads/trunk\n'
      && show(live.origin, ['ls-tree', '-r', '--name-only', 'refs/heads/trunk', '--', 'tests/heldback']) === `0|${TRACKED}\n`);
    const stale = refSha(live.target, 'refs/remotes/origin/trunk');
    check('S11 fixture: the target is on other, and its own copy of origin\'s trunk is out of date',
      show(live.target, ['symbolic-ref', 'HEAD']) === '0|refs/heads/other\n'
      && stale !== '' && stale !== refSha(live.origin, 'refs/heads/trunk')
      && show(live.target, ['ls-tree', '-r', '--name-only', 'refs/remotes/origin/trunk', '--', 'tests/heldback']) === '0|');
    check('S11 fixture: the file is neither committed on the current branch nor staged, nor on origin\'s other',
      show(live.target, ['ls-tree', '-r', '--name-only', 'HEAD', '--', 'tests/heldback']) === '0|'
      && show(live.target, ['ls-files', '--', 'tests/heldback']) === '0|'
      && show(live.origin, ['ls-tree', '-r', '--name-only', 'refs/heads/other', '--', 'tests/heldback']) === '0|');
    check('S11 fixture: the committed pipeline.config.json names another branch, and no branch named main exists',
      (git(live.target, ['show', 'HEAD:pipeline.config.json']).stdout || '').includes('"defaultBranch": "other"')
      && [live.target, live.origin, live.elsewhere].every((repo) => {
        const all = show(repo, ['for-each-ref', '--format=%(refname)']);
        return /^0\|/.test(all) && !/\/main$/m.test(all);
      }));
    const w = listings(live);
    refusedCase('S11 on origin\'s default branch now, with the target elsewhere and its copy stale',
      live, w, runStore(live, 'repo-abc'), [TRACKED_MSG]);
  }
  // The control: the same file, on a branch of origin that is not the default one, is allowed.
  const side = tryFixture('s11-side', STANDARD, {});
  if (side) {
    must(side.elsewhere, ['checkout', '--quiet', '-b', 'side']);
    writeTracked(side.elsewhere);
    must(side.elsewhere, ['add', TRACKED]);
    must(side.elsewhere, ['commit', '--quiet', '-m', 'fixture: a held-back file on a side branch']);
    must(side.elsewhere, ['push', '--quiet', 'origin', 'side']);
    must(side.target, ['fetch', '--quiet', 'origin']);
    check('S11 fixture: the file is on origin\'s branch side and not on trunk',
      show(side.origin, ['ls-tree', '-r', '--name-only', 'refs/heads/side', '--', 'tests/heldback']) === `0|${TRACKED}\n`
      && show(side.origin, ['ls-tree', '-r', '--name-only', 'refs/heads/trunk', '--', 'tests/heldback']) === '0|');
    storedCase('S11 control: the file only on a non-default branch of origin still stores', side,
      runStore(side, 'repo-abc'), expectedCommit(STANDARD, 'repo-abc', PIPELINE_ID));
  }
});

// ================================================================================================
// S12 — <dir> is the target's tests/acceptance folder, or below it
// ================================================================================================
const INSIDE_MSG = '--from is inside tests/acceptance';
section('S12', () => {
  const fx = tryFixture('s12', STANDARD, {});
  if (fx) {
    const acc = path.join(fx.target, 'tests', 'acceptance');
    fs.mkdirSync(path.join(acc, 'repo-abc'), { recursive: true });
    fs.writeFileSync(path.join(acc, 'top.js'), '// fixture: top\n');
    fs.writeFileSync(path.join(acc, 'repo-abc', 't.js'), '// fixture: t\n');
    // Three spellings of the same folder, and the third is the one that separates a rule about the
    // resolved path from a rule about the text of the argument: "." does not contain the words.
    for (const [what, o] of [
      ['at', { from: acc }],
      ['below', { from: path.join(acc, 'repo-abc') }],
      ['a relative "." started inside it', { from: '.', cwd: path.join(acc, 'repo-abc') }],
    ]) {
      const w = listings(fx);
      refusedCase(`S12 --from the target's tests/acceptance (${what})`, fx, w, doStore(fx, o), [INSIDE_MSG]);
    }
    // The control, and the reason the rule is about the target's folder rather than about the text:
    // a folder outside the target with tests/acceptance in its own path is stored.
    const outside = writeSet(path.join(fx.elsewhere, 'tests', 'acceptance', 'x'), ONE);
    storedCase('S12 control: --from a folder outside the target with the same text in its path', fx,
      doStore(fx, { from: outside }), expectedCommit(ONE, 'repo-abc', PIPELINE_ID));
  }
});

// ================================================================================================
// S13 — the reachability check, after storing
// ================================================================================================
// Every ref under refs/heads/, refs/tags/ and refs/remotes/ in the target, with its object: the
// check must create none of these, and a fetch that brings objects without `--refmap=` and
// `--no-tags` creates exactly one of them, which is the mutation this snapshot exists to catch.
const allTargetRefs = (repo) => show(repo, ['for-each-ref', '--format=%(refname) %(objectname)',
  'refs/heads', 'refs/tags', 'refs/remotes']);
function exposedCase(fx, label, expected) {
  const before = allTargetRefs(fx.target);
  const want = expectedCommit(STANDARD, 'repo-abc', PIPELINE_ID);
  const r = runStore(fx, 'repo-abc');
  const err = lines(r.stderr);
  check(`S13 ${label}: exits 1`, r.status === 1);
  check(`S13 ${label}: standard output has no line starting "stored:"`, !hasStoredLine(r.stdout));
  for (const e of expected) check(`S13 ${label}: "${e}" is one whole line of standard error`, err.includes(e));
  check(`S13 ${label}: the stored ref is left in place on both sides`,
    refSha(fx.target, `${REF_PREFIX}repo-abc`) === want && refSha(fx.origin, `${REF_PREFIX}repo-abc`) === want);
  check(`S13 ${label}: the check created or moved no branch, tag or remote-tracking ref in the target`,
    allTargetRefs(fx.target) === before && /^0\|/.test(before));
  return { r, err };
}
section('S13', () => {
  const want = expectedCommit(STANDARD, 'repo-abc', PIPELINE_ID);
  const leak = tryFixture('s13-branch', STANDARD, {});
  if (leak) {
    const planted = plantCommit(leak.elsewhere, STANDARD, 'repo-abc');
    must(leak.elsewhere, ['push', '--quiet', 'origin', `${planted}:refs/heads/leak`]);
    check('S13 fixture: origin has a branch at the SHA the store will produce, unknown to the target',
      planted === want && refSha(leak.origin, 'refs/heads/leak') === want
      && git(leak.target, ['cat-file', '-e', want]).status !== 0);
    const { err } = exposedCase(leak, 'origin has a branch at the commit', ['exposed: origin refs/heads/leak']);
    check('S13 origin branch: exactly one line of standard error starts "exposed: origin"',
      err.filter((l) => /^exposed: origin/.test(l)).length === 1);
  }
  const tag = tryFixture('s13-tag', STANDARD, {});
  if (tag) {
    const planted = plantCommit(tag.elsewhere, STANDARD, 'repo-abc');
    must(tag.elsewhere, ['tag', '-a', '-m', 'fixture: an annotated tag', 'leaktag', planted]);
    must(tag.elsewhere, ['push', '--quiet', 'origin', 'refs/tags/leaktag']);
    check('S13 fixture: origin has an annotated tag on the commit, listed twice by ls-remote',
      planted === want && show(tag.origin, ['cat-file', '-t', 'refs/tags/leaktag']) === '0|tag\n'
      && /\trefs\/tags\/leaktag\^\{\}$/m.test(git(tag.target, ['ls-remote', 'origin']).stdout || ''));
    const { err } = exposedCase(tag, 'origin has an annotated tag on the commit', ['exposed: origin refs/tags/leaktag']);
    check('S13 annotated tag: no line of standard error contains ^{}', !err.some((l) => l.includes('^{}')));
    check('S13 annotated tag: the target has no tag beyond the one its fixture made',
      show(tag.target, ['for-each-ref', '--format=%(refname)', 'refs/tags']) === '0|refs/tags/v1\n');
  }
  // Being an ancestor counts, not only being the tip — and this is the one fixture where the check
  // cannot answer from the objects it already has, so it is what proves the fetch brings objects
  // and nothing else.
  const desc = tryFixture('s13-descendant', STANDARD, {});
  if (desc) {
    const planted = plantCommit(desc.elsewhere, STANDARD, 'repo-abc');
    const child = plantCommit(desc.elsewhere, STANDARD, 'repo-abc', planted);
    must(desc.elsewhere, ['push', '--quiet', 'origin', `${child}:refs/heads/descendant`]);
    check('S13 fixture: origin has a branch at a child of the commit, and no ref at the commit itself',
      planted === want && child !== want && refSha(desc.origin, 'refs/heads/descendant') === child
      && !lines(git(desc.origin, ['for-each-ref', '--format=%(objectname)']).stdout).includes(want));
    exposedCase(desc, 'origin has a branch whose history only contains the commit',
      ['exposed: origin refs/heads/descendant']);
  }
  const local = tryFixture('s13-local', STANDARD, {});
  if (local) {
    const planted = plantCommit(local.target, STANDARD, 'repo-abc');
    const names = ['refs/heads/mine', 'refs/tags/localtag', 'refs/remotes/elsewhere/kept'];
    for (const n of names) must(local.target, ['update-ref', n, planted]);
    check('S13 fixture: the target has a branch, a tag and a remote-tracking ref at the commit, origin none',
      planted === want && names.every((n) => refSha(local.target, n) === want && refSha(local.origin, n) === ''));
    const { err } = exposedCase(local, 'the target has a branch, a tag and a remote-tracking ref at the commit',
      names.map((n) => `exposed: local ${n}`));
    check('S13 local refs: no line of standard error starts "exposed: origin"',
      !err.some((l) => /^exposed: origin/.test(l)));
    check('S13 local refs: exactly three lines of standard error start "exposed:"',
      err.filter((l) => /^exposed:/.test(l)).length === 3);
  }
  // The control: without a ref reaching it, the identical request stores and says nothing.
  const clean = tryFixture('s13-control', STANDARD, {});
  if (clean) {
    const r = runStore(clean, 'repo-abc');
    storedCase('S13 control: nothing reaches the commit', clean, r, want);
    check('S13 control: the check wrote no "exposed:" line', !lines(r.stderr).some((l) => /^exposed:/.test(l)));
  }
});

// ================================================================================================
// S14 — could not run (exit 2), and its precedence over a refusal
// ================================================================================================
section('S14', () => {
  // The argument faults create nothing by construction, so one fixture answers for all of them and
  // each is still watched for a ref appearing on either side.
  const fx = tryFixture('s14-args', STANDARD, {});
  if (fx) {
    const argCases = [
      ['no arguments at all', () => [], 'elsewhere'],
      ['an unknown sub-command with otherwise valid options',
        (f) => ['frobnicate', '--repo', f.target, '--issue', 'repo-abc', '--from', f.dir], 'elsewhere'],
      ['an unknown option', (f) => [...request(f), '--bogus'], 'elsewhere'],
      ['an option given with no value', (f) => ['store', '--repo', f.target, '--from', f.dir, '--issue'], 'elsewhere'],
      ['no --repo, started inside the target', (f) => ['store', '--issue', 'repo-abc', '--from', f.dir], 'target'],
      ['no --issue', (f) => ['store', '--repo', f.target, '--from', f.dir], 'elsewhere'],
      ['no --from, started inside <dir>', (f) => ['store', '--repo', f.target, '--issue', 'repo-abc'], 'dir'],
      ['--replace given twice', (f) => [...request(f), '--replace', '--replace'], 'elsewhere'],
    ];
    for (const [what, argv, cwd] of argCases) {
      const w = listings(fx);
      couldNotRunCase(`S14 ${what}`, fx, w, runToolAt(fx[cwd], argv(fx)));
    }
    // What --from names. An empty folder and a folder of empty folders are the same fault by the
    // time a tree is assembled — git cannot represent either — so both are refused before anything
    // is hashed rather than silently storing a commit with an empty tree.
    const fromCases = [
      ['--from names a path that does not exist', path.join(fx.base, 'no-such-folder')],
      ['--from names a file', path.join(fx.dir, 'B.js')],
      ['--from names an empty folder', fs.mkdirSync(path.join(fx.base, 'empty')) || path.join(fx.base, 'empty')],
      ['--from names a folder holding only empty folders', (() => {
        const hollow = path.join(fx.base, 'hollow');
        fs.mkdirSync(path.join(hollow, 'a', 'b'), { recursive: true });
        fs.mkdirSync(path.join(hollow, 'c'));
        return hollow;
      })()],
    ];
    for (const [what, from] of fromCases) {
      const w = listings(fx);
      couldNotRunCase(`S14 ${what}`, fx, w, doStore(fx, { from }));
    }
    // The control: the same fixture, untouched by any of the above, still stores.
    storedCase('S14 control: a correct request into the same fixture', fx, runStore(fx, 'repo-abc'),
      expectedCommit(STANDARD, 'repo-abc', PIPELINE_ID));
  }

  // A symbolic link below <dir>, whatever it points to. This is the half the frozen suite recorded
  // as untested on the Windows host, where an ordinary account cannot create one at all.
  if (process.platform === 'win32') {
    console.log('ok - S14 (skipped) this host cannot create a symbolic link without a privilege an ordinary account lacks');
    checks += 1;
  } else {
    const links = tryFixture('s14-links', STANDARD, {});
    if (links) {
      fs.mkdirSync(path.join(links.dir, 'sub'), { recursive: true });
      fs.symlinkSync(path.join('..', 'B.js'), path.join(links.dir, 'sub', 'link.js'));
      const w = listings(links);
      const r = doStore(links);
      couldNotRunCase('S14 <dir> holds a symbolic link to a file', links, w, r);
      check('S14 symbolic link to a file: standard error names its path relative to <dir>',
        r.stderr.includes('sub/link.js'));

      fs.rmSync(path.join(links.dir, 'sub'), { recursive: true, force: true });
      const real = path.join(links.base, 'linked-folder');
      fs.mkdirSync(real, { recursive: true });
      fs.writeFileSync(path.join(real, 'inner.js'), '// fixture: behind a link\n');
      fs.symlinkSync(real, path.join(links.dir, 'linkdir'));
      const w2 = listings(links);
      const r2 = doStore(links);
      couldNotRunCase('S14 <dir> holds a symbolic link to a folder', links, w2, r2);
      check('S14 symbolic link to a folder: standard error names the link', r2.stderr.includes('linkdir'));
      check('S14 symbolic link to a folder: the file behind it was not stored instead',
        !r2.stdout.includes('inner.js'));
      fs.rmSync(path.join(links.dir, 'linkdir'), { recursive: true, force: true });
      storedCase('S14 control: the same folder stores once the links are gone', links,
        doStore(links), expectedCommit(STANDARD, 'repo-abc', PIPELINE_ID));
    }
  }

  // The target and origin. Each of these removes or breaks one of the two repositories, so each
  // needs its own fixture.
  const plain = tryFixture('s14-plain', STANDARD, {});
  if (plain) {
    const dir = path.join(plain.base, 'plain');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'note.txt'), 'not a repository\n');
    const w = listings(plain);
    couldNotRunCase('S14 --repo names a plain directory', plain, w, doStore(plain, { repo: dir }));
    check('S14 plain directory: it was not turned into a repository', !fs.existsSync(path.join(dir, '.git')));
  }
  const noRemote = tryFixture('s14-noorigin', STANDARD, {});
  if (noRemote) {
    must(noRemote.target, ['remote', 'remove', 'origin']);
    const w = listings(noRemote);
    couldNotRunCase('S14 the target has no origin remote', noRemote, w, runStore(noRemote, 'repo-abc'));
  }
  const badUrl = tryFixture('s14-badurl', STANDARD, {});
  if (badUrl) {
    must(badUrl.target, ['remote', 'set-url', 'origin', fwd(path.join(badUrl.base, 'no-such-origin.git'))]);
    const w = listings(badUrl);
    couldNotRunCase('S14 origin\'s path does not exist', badUrl, w, runStore(badUrl, 'repo-abc'));
  }
  const gone = tryFixture('s14-gone', STANDARD, {});
  if (gone) {
    must(gone.origin, ['symbolic-ref', 'HEAD', 'refs/heads/gone']);
    check('S14 fixture: origin\'s HEAD names a branch it does not hold, and origin still answers reads',
      refSha(gone.origin, 'refs/heads/gone') === ''
      && /\trefs\/heads\/trunk$/m.test(git(gone.target, ['ls-remote', 'origin']).stdout || ''));
    const w = listings(gone);
    couldNotRunCase('S14 origin\'s HEAD names no branch origin holds', gone, w, runStore(gone, 'repo-abc'));
    // The control for this one is the fixture's own repair: nothing else about it was wrong.
    must(gone.origin, ['symbolic-ref', 'HEAD', 'refs/heads/trunk']);
    storedCase('S14 control: the same request once origin\'s HEAD names a branch it holds', gone,
      runStore(gone, 'repo-abc'), expectedCommit(STANDARD, 'repo-abc', PIPELINE_ID));
  }
  // Precedence: one fixture with a fault of each kind. Without the ordering this is a 1.
  const both = tryFixture('s14-precedence', STANDARD, {});
  if (both) {
    const first = runStore(both, 'repo-abc');
    check('S14 fixture: the first store exits 0, so the ref now exists on both sides',
      first.status === 0 && refSha(both.target, `${REF_PREFIX}repo-abc`) !== ''
      && refSha(both.origin, `${REF_PREFIX}repo-abc`) !== '');
    const w = listings(both);
    couldNotRunCase('S14 precedence: the ref exists AND an unknown option was given (2, not 1)',
      both, w, doStore(both, { extra: ['--bogus'] }));
    // The same precedence, one phase deeper: an unknown option is refused by the argument parser
    // before the target is even opened, so it cannot tell whether the checks that need the
    // repository run before the refusals that need it too. A --from that does not exist can.
    const w2 = listings(both);
    couldNotRunCase('S14 precedence: the ref exists AND --from does not exist (2, not 1)',
      both, w2, doStore(both, { from: path.join(both.base, 'no-such-folder') }));
  }
});

try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ }
console.log(`# ${checks} checks`);
process.exit(failed);
