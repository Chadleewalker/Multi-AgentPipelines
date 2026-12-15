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
function expectedCommit(files, issueId, identity) {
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
  const text = `tree ${treeId(root)}\nauthor ${identity} ${DATE}\ncommitter ${identity} ${DATE}\n\n`
    + `Held-back tests for ${issueId}\n`;
  return objectId('commit', Buffer.from(text));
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
function runTool(fx, args, extraEnv) {
  const r = spawnSync(process.execPath, [TOOL, ...args], {
    cwd: fx.elsewhere, env: toolEnv(extraEnv), timeout: T_TOOL,
  });
  return {
    status: r.status,
    stdout: r.stdout ? r.stdout.toString('latin1') : '',
    stderr: r.stderr ? r.stderr.toString('latin1') : '',
  };
}
const runStore = (fx, id, extraEnv) =>
  runTool(fx, ['store', '--repo', fx.target, '--issue', id, '--from', fx.dir], extraEnv);
const hasStoredLine = (s) => String(s || '').split(/\r?\n/).some((l) => /^stored:/.test(l));
const hasALine = (s) => /\S/.test(String(s || ''));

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
    ['unknown-flag', ['store', '--repo', fx.target, '--issue', 'repo-abc', '--from', fx.dir, '--replace']],
    ['missing-repo', ['store', '--issue', 'repo-abc', '--from', fx.dir]],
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
  check('S9 the process survived both calls, so main ended nothing',
    Object.keys(steps).length === 6);
  // The remaining "could not run" cases belong to the next task, which may name their reasons
  // differently; what must hold here is only that each is a non-zero number and creates nothing.
  for (const name of ['no-command', 'unknown-command', 'unknown-flag', 'missing-repo']) {
    check(`S9 main returns a non-zero number for ${name}`,
      /^number:[1-9][0-9]*$/.test(String(steps[name])));
  }
  check('S9 none of those created a ref in origin',
    show(fx.origin, ['for-each-ref', '--format=%(refname)', 'refs/pipeline'])
      === `0|${REF_PREFIX}repo-abc\n`);
});

try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ }
console.log(`# ${checks} checks`);
process.exit(failed);
