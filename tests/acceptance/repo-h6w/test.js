// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Frozen acceptance test — repo-h6w: store a held-back test set under its ref
// (DESIGN.md 3.1 "Held-back tests", change-log row `held-back-tests`).
//
// The tool under test is `node scripts/heldback.js store --repo <target> --issue <id> --from <dir>`.
// It is always run as a child process, by absolute path, from a working directory that is NOT
// the target (a second clone, so a tool that used the working directory would store there).
//
// Docker-free and network-free: every repository is a throwaway one in the system temp folder.
// Every expected SHA is computed here, in Node, from the file bytes — never read back from the
// tool.
//
//   1  the commit: one parentless commit, exactly five paths, mode 100644, raw bytes, and the
//      SHA the test computes itself; the identity rule (neither set, both set, only one set)
//   2  the ref has that SHA in the target and in origin; standard output byte for byte
//   3  nothing else in the target is touched; an ordinary clone does not get the commit
//   4  could not run (exit 2): five unsafe ids, a rejected push; isSafeIssueId's table
//   5  module shape, built-in modules only, and the unit suite is wired in (a wiring check;
//      criteria 1 to 4 are the proof of behaviour)
//   6  [guard] no path under tests/heldback is tracked in this repository
//
// Not tested here (they belong to the next task): an existing ref and --replace, the other
// refusals, the remaining "could not run" cases, symbolic links under <dir>.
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
let tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'accept-h6w-'));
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
function runStore(fx, id, extraEnv) {
  const r = spawnSync(process.execPath, [TOOL, 'store', '--repo', fx.target, '--issue', id, '--from', fx.dir],
    { cwd: fx.elsewhere, env: toolEnv(extraEnv), timeout: T_TOOL });
  return {
    status: r.status,
    stdout: r.stdout ? r.stdout.toString('latin1') : '',
    stderr: r.stderr ? r.stderr.toString('latin1') : '',
  };
}
const lines = (s) => String(s || '').split(/\r?\n/);
const hasStoredLine = (s) => lines(s).some((l) => /^stored:/.test(l));
const hasALine = (s) => /\S/.test(String(s || ''));

// ---- the standard file set, and the SHAs the test computes itself ---------------------------
const FILES = [
  ['B.js', Buffer.from('console.log("B");\n')],
  ['a-b.js', Buffer.from('// a-b: plain LF\nmodule.exports = 1;\n')],
  ['a.js', Buffer.from('console.log("a");\r\n// CRLF on purpose\r\n')],
  ['a/b.bin', Buffer.from([0x00, 0xff, 0x0d, 0x0a, 0x41])],
  ['t.sh', Buffer.from('#!/bin/sh\r\necho held-back\r\n')],
];
// The order criterion 2 pins: byte order of the full path.
const ORDER = ['B.js', 'a-b.js', 'a.js', 'a/b.bin', 't.sh'];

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
function commitText(issueId, identity) {
  const root = new Map();
  for (const [rel, bytes] of FILES) {
    const parts = ['tests', 'heldback', issueId, ...rel.split('/')];
    let node = root;
    for (const p of parts.slice(0, -1)) {
      if (!node.has(p)) node.set(p, new Map());
      node = node.get(p);
    }
    node.set(parts[parts.length - 1], bytes);
  }
  return `tree ${treeId(root)}\nauthor ${identity} ${DATE}\ncommitter ${identity} ${DATE}\n\nHeld-back tests for ${issueId}\n`;
}
const commitId = (issueId, identity) => objectId('commit', Buffer.from(commitText(issueId, identity)));

const X = commitId('repo-abc', PIPELINE_ID);
const X_PLANNER = commitId('repo-abc', 'Fixture Planner <planner@example.invalid>');
const TREE_PATHS = ORDER.map((p) => `tests/heldback/repo-abc/${p}`);

// ---- fixture ----------------------------------------------------------------------------------
// <base>/origin.git  bare, branch trunk          <base>/target     the working clone (standard target)
// <base>/held        the standard file set       <base>/elsewhere  a second clone: the tool's working directory
function makeFixture(name) {
  const base = path.join(tmp, name);
  const fx = {
    base, origin: path.join(base, 'origin.git'), target: path.join(base, 'target'),
    dir: path.join(base, 'held'), elsewhere: path.join(base, 'elsewhere'),
  };
  fs.mkdirSync(base);
  must(base, ['init', '--quiet', '--bare', '-b', 'trunk', fx.origin]);
  must(base, ['clone', '--quiet', fwd(fx.origin), fx.target]);
  must(fx.target, ['symbolic-ref', 'HEAD', 'refs/heads/trunk']);
  fs.writeFileSync(path.join(fx.target, '.gitattributes'), '*.sh text eol=lf\n');
  fs.writeFileSync(path.join(fx.target, 'README.md'), '# fixture target\n');
  fs.writeFileSync(path.join(fx.target, 'staged.txt'), 'one\n');
  fs.writeFileSync(path.join(fx.target, 'unstaged.txt'), 'one\n');
  must(fx.target, ['add', '.gitattributes', 'README.md', 'staged.txt', 'unstaged.txt']);
  must(fx.target, ['commit', '--quiet', '-m', 'fixture: first commit']);
  must(fx.target, ['push', '--quiet', '-u', 'origin', 'trunk']);
  must(fx.target, ['tag', 'v1']);
  must(fx.target, ['push', '--quiet', 'origin', 'refs/tags/v1']);
  must(fx.target, ['config', 'core.autocrlf', 'true']);
  fs.writeFileSync(path.join(fx.target, 'staged.txt'), 'two\n');
  must(fx.target, ['add', 'staged.txt']);
  fs.writeFileSync(path.join(fx.target, 'unstaged.txt'), 'two\n');
  must(base, ['clone', '--quiet', fwd(fx.origin), fx.elsewhere]);

  for (const [rel, bytes] of FILES) {
    const full = path.join(fx.dir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, bytes);
  }
  fs.chmodSync(path.join(fx.dir, 't.sh'), 0o755);
  fs.mkdirSync(path.join(fx.dir, 'empty'));
  fs.mkdirSync(path.join(fx.dir, 'deep', 'er'), { recursive: true });
  return fx;
}
function tryFixture(name) {
  try { return makeFixture(name); } catch (e) {
    check(`fixture ${name} could be built (${e.message})`, false);
    return null;
  }
}
const REF_FMT = '--format=%(refname) %(objectname) %(objecttype)';
// "Ref listing": for-each-ref limited to refs/heads/, refs/tags/ and refs/pipeline/.
const refListing = (repo) => show(repo, ['for-each-ref', REF_FMT, 'refs/heads', 'refs/tags', 'refs/pipeline']);
const branchesAndTags = (repo) => show(repo, ['for-each-ref', REF_FMT, 'refs/heads', 'refs/tags']);
const refSha = (repo, ref) => {
  const r = git(repo, ['rev-parse', '--verify', '--quiet', ref]);
  return r.status === 0 ? (r.stdout || '').trim() : '';
};
// Path plus hash of every file in the working tree outside .git.
function workTree(dir) {
  const out = [];
  (function walk(d, rel) {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (rel === '' && e.name === '.git') continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(d, e.name), r);
      else out.push(`${r} ${sha1(fs.readFileSync(path.join(d, e.name)))}`);
    }
  })(dir, '');
  return out.join('\n');
}
function snapshot(target) {
  return {
    'git symbolic-ref HEAD': show(target, ['symbolic-ref', 'HEAD']),
    'git rev-parse HEAD': show(target, ['rev-parse', 'HEAD']),
    'the branches and tags': branchesAndTags(target),
    'git ls-files -s': show(target, ['ls-files', '-s']),
    'git status --porcelain': show(target, ['status', '--porcelain']),
    'the working tree outside .git (path plus hash)': workTree(target),
  };
}

// ---- control: the test's own SHA arithmetic agrees with git, in a repository of its own ------
section('control', () => {
  const scratch = path.join(tmp, 'scratch');
  must(tmp, ['init', '--quiet', '-b', 'trunk', scratch]);
  const mk = (entries) => must(scratch, ['mktree'], { input: entries.join('\n') + '\n' });
  const blob = (bytes) => {
    const h = spawnSync('git', ['hash-object', '-w', '--stdin', '--no-filters'], { cwd: scratch, input: bytes, timeout: T_GIT });
    if (h.status !== 0) throw new Error('fixture: git hash-object failed');
    return h.stdout.toString().trim();
  };
  const by = Object.fromEntries(FILES.map(([rel, bytes]) => [rel, blob(bytes)]));
  const sub = mk([`100644 blob ${by['a/b.bin']}\tb.bin`]);
  const leaf = mk([`100644 blob ${by['B.js']}\tB.js`, `100644 blob ${by['a-b.js']}\ta-b.js`,
    `100644 blob ${by['a.js']}\ta.js`, `040000 tree ${sub}\ta`, `100644 blob ${by['t.sh']}\tt.sh`]);
  const top = mk([`040000 tree ${mk([`040000 tree ${mk([`040000 tree ${leaf}\trepo-abc`])}\theldback`])}\ttests`]);
  const c = must(scratch, ['commit-tree', top], {
    input: 'Held-back tests for repo-abc\n',
    env: { ...process.env, GIT_AUTHOR_NAME: 'pipeline', GIT_AUTHOR_EMAIL: 'pipeline@localhost',
      GIT_COMMITTER_NAME: 'pipeline', GIT_COMMITTER_EMAIL: 'pipeline@localhost',
      GIT_AUTHOR_DATE: DATE, GIT_COMMITTER_DATE: DATE },
  });
  check('control: the SHA this test computes in Node is the SHA git gives the same commit', c === X);
});

// ================================================================================================
// Criteria 1, 2 and 3 — one store of the standard set into the standard target
// ================================================================================================
section('criteria 1 to 3', () => {
  const fx = tryFixture('f1');
  if (!fx) return;
  check('fixture: the working directory the tool is started in is not the target',
    path.resolve(fx.elsewhere) !== path.resolve(fx.target) && fs.existsSync(path.join(fx.elsewhere, '.git')));
  check('fixture: the target has a staged change and an unstaged change',
    /^M  staged\.txt$/m.test(git(fx.target, ['status', '--porcelain']).stdout || '')
    && /^ M unstaged\.txt$/m.test(git(fx.target, ['status', '--porcelain']).stdout || ''));
  if (process.platform === 'win32') {
    console.log('NOTE - Windows cannot mark t.sh executable, so the mode-100644 check cannot tell an index-built tree apart here; it can on Linux');
  } else {
    check('fixture: t.sh is executable', (fs.statSync(path.join(fx.dir, 't.sh')).mode & 0o111) !== 0);
  }

  const before = snapshot(fx.target);
  const originBefore = branchesAndTags(fx.origin);
  const r = runStore(fx, 'repo-abc', WRONG_IDENTITY);

  // ---- 1: the commit ----
  check('1 store of the standard set, started outside the target, exits 0', r.status === 0);
  const history = git(fx.target, ['rev-list', '--parents', REF]);
  const histLines = lines(history.stdout).filter(Boolean);
  check('1 the ref\'s history is one commit', history.status === 0 && histLines.length === 1);
  check('1 that commit has no parent', history.status === 0 && histLines.length === 1 && /^[0-9a-f]{40}$/.test(histLines[0]));

  const ls = git(fx.target, ['ls-tree', '-r', '-z', REF]);
  const entries = String(ls.stdout || '').split('\0').filter(Boolean).map((e) => {
    const m = /^(\d+) (\w+) ([0-9a-f]{40})\t([\s\S]*)$/.exec(e);
    return m ? { mode: m[1], type: m[2], id: m[3], path: m[4] } : { mode: '', type: '', id: '', path: e };
  });
  check('1 git ls-tree -r lists exactly the five paths under tests/heldback/repo-abc/ (empty folders leave nothing)',
    ls.status === 0 && JSON.stringify(entries.map((e) => e.path).sort()) === JSON.stringify([...TREE_PATHS].sort()));
  check('1 every entry has mode 100644, the executable t.sh included',
    ls.status === 0 && entries.length === 5 && entries.every((e) => e.mode === '100644' && e.type === 'blob'));
  for (const [rel, bytes] of FILES) {
    const e = entries.find((x) => x.path === `tests/heldback/repo-abc/${rel}`);
    check(`1 the blob for ${rel} is the SHA-1 of the file's raw bytes`, !!e && e.id === blobId(bytes));
  }

  const raw = git(fx.target, ['cat-file', 'commit', REF]);
  const rawText = raw.status === 0 ? String(raw.stdout || '') : '';
  const cut = rawText.indexOf('\n\n');
  const header = cut < 0 ? [] : rawText.slice(0, cut).split('\n');
  const message = cut < 0 ? null : rawText.slice(cut + 2);
  const author = (header.find((l) => l.startsWith('author ')) || '').slice('author '.length);
  const committer = (header.find((l) => l.startsWith('committer ')) || '').slice('committer '.length);
  check('1 author is pipeline <pipeline@localhost> at the fixed date, not the identity in the environment',
    author === `${PIPELINE_ID} ${DATE}`);
  check('1 committer is the same as the author', committer !== '' && committer === author);
  check('1 the message is exactly "Held-back tests for repo-abc" and one newline', message === 'Held-back tests for repo-abc\n');
  const got = refSha(fx.target, REF);
  check('1 the commit SHA is the one this test computed without the tool', got === X);
  check('1 the repository the tool was started in got no ref under refs/pipeline/',
    show(fx.elsewhere, ['for-each-ref', '--format=%(refname)', 'refs/pipeline']) === '0|');

  // ---- 2: the refs and the output ----
  check('2 the ref has that SHA in the target', got === X);
  check('2 the ref has that SHA in origin', refSha(fx.origin, REF) === X);
  const expectedOut = [`stored: ${REF}`, `commit: ${X}`, 'files: 5', ...TREE_PATHS.map((p) => `  ${p}`), 'pushed: origin'].join('\n') + '\n';
  check('2 standard output is byte for byte the seven kinds of line, paths in byte order, each ended by one newline',
    r.stdout === expectedOut);

  // ---- 3: nothing else is touched ----
  const after = snapshot(fx.target);
  for (const k of Object.keys(before)) {
    check(`3 ${k} is identical before and after the store`, before[k] === after[k] && !/^(?:[1-9][0-9]*|null)[|]/.test(before[k]));
  }
  check('3 tests/heldback does not exist in the target\'s working tree', !fs.existsSync(path.join(fx.target, 'tests', 'heldback')));
  check('3 origin\'s branches and tags are identical before and after the store', originBefore === branchesAndTags(fx.origin));

  // ---- 3: an ordinary clone does not get it ----
  const fresh = path.join(fx.base, 'fresh');
  const cl = git(fx.base, ['clone', '--quiet', '--no-local', fwd(fx.origin), fresh]);
  check('3 fixture: git clone --no-local of origin succeeds', cl.status === 0);
  check('3 control: origin itself holds the commit', git(fx.origin, ['cat-file', '-e', X]).status === 0);
  if (cl.status === 0) {
    check('3 the new clone has no ref under refs/pipeline/',
      show(fresh, ['for-each-ref', '--format=%(refname)', 'refs/pipeline']) === '0|');
    check('3 git cat-file -e <SHA> exits 1 in the new clone', git(fresh, ['cat-file', '-e', X]).status === 1);
    check('3 the new clone\'s working tree has no tests/heldback', !fs.existsSync(path.join(fresh, 'tests', 'heldback')));
    const f = git(fresh, ['fetch', '--quiet', 'origin', REF]);
    check('3 fetching the ref by name succeeds in the new clone', f.status === 0);
    check('3 FETCH_HEAD is then the SHA', f.status === 0 && refSha(fresh, 'FETCH_HEAD') === X);
  }
});

// ---- 1, continued: the identity rule ----------------------------------------------------------
section('criterion 1 (identity)', () => {
  const both = tryFixture('f2');
  if (both) {
    must(both.target, ['config', 'user.name', 'Fixture Planner']);
    must(both.target, ['config', 'user.email', 'planner@example.invalid']);
    const r = runStore(both, 'repo-abc', WRONG_IDENTITY);
    check('1 with user.name and user.email set in the target, store exits 0', r.status === 0);
    check('1 the SHA is then the one computed with Fixture Planner <planner@example.invalid> as author and committer',
      refSha(both.target, REF) === X_PLANNER && refSha(both.origin, REF) === X_PLANNER);
  }
  const half = tryFixture('f3');
  if (half) {
    must(half.target, ['config', 'user.name', 'Fixture Planner']);
    const r = runStore(half, 'repo-abc', WRONG_IDENTITY);
    check('1 with only user.name set in the target, store exits 0', r.status === 0);
    const raw = String(git(half.target, ['cat-file', 'commit', REF]).stdout || '');
    check('1 with only user.name set, the author is pipeline <pipeline@localhost>', raw.includes(`\nauthor ${PIPELINE_ID} ${DATE}\n`));
    check('1 with only user.name set, the committer is pipeline <pipeline@localhost>', raw.includes(`\ncommitter ${PIPELINE_ID} ${DATE}\n`));
    check('1 with only user.name set, the SHA is the one computed with the pipeline identity', refSha(half.target, REF) === X);
  }
});

// ================================================================================================
// Criterion 4 — could not run
// ================================================================================================
const UNSAFE_FOR_STORE = [['A-1', 'A-1'], ['a/b', 'a/b'], ['a--b', 'a--b'], ['a_', 'a_'], ['a'.repeat(65), '65 a\'s']];
section('criterion 4 (unsafe ids)', () => {
  const fx = tryFixture('f4');
  if (!fx) return;
  for (const [id, shown] of UNSAFE_FOR_STORE) {
    check(`4 control: git itself accepts refs/pipeline/heldback/${shown} as a ref name`,
      git(fx.target, ['check-ref-format', `refs/pipeline/heldback/${id}`]).status === 0);
    const t0 = refListing(fx.target);
    const o0 = refListing(fx.origin);
    const r = runStore(fx, id);
    check(`4 store --issue ${shown} exits 2`, r.status === 2);
    check(`4 store --issue ${shown} writes at least one line to standard error`, hasALine(r.stderr));
    check(`4 store --issue ${shown} prints no line starting "stored:"`, !hasStoredLine(r.stdout));
    check(`4 store --issue ${shown} leaves the target's ref listing as it was`, refListing(fx.target) === t0 && /^0\|/.test(t0));
    check(`4 store --issue ${shown} leaves origin's ref listing as it was`, refListing(fx.origin) === o0 && /^0\|/.test(o0));
  }
});

section('criterion 4 (rejected push)', () => {
  const fx = tryFixture('f5');
  if (!fx) return;
  const hook = path.join(fx.origin, 'hooks', 'pre-receive');
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  fs.writeFileSync(hook, '#!/bin/sh\necho "fixture: this origin rejects every push" >&2\nexit 1\n');
  fs.chmodSync(hook, 0o755);
  check('4 control: the rejecting origin still answers reads', git(fx.target, ['ls-remote', 'origin']).status === 0);
  const probe = git(fx.target, ['push', '--quiet', 'origin', 'HEAD:refs/heads/probe']);
  check('4 control: the rejecting origin refuses a push', probe.status !== 0 && refSha(fx.origin, 'refs/heads/probe') === '');

  const t0 = refListing(fx.target);
  const o0 = refListing(fx.origin);
  const r = runStore(fx, 'repo-abc');
  check('4 store against an origin that rejects the push exits 2', r.status === 2);
  check('4 rejected push: at least one line on standard error', hasALine(r.stderr));
  check('4 rejected push: no line starting "stored:"', !hasStoredLine(r.stdout));
  check('4 rejected push: the target\'s ref listing is as it was', refListing(fx.target) === t0 && /^0\|/.test(t0));
  check('4 rejected push: origin\'s ref listing is as it was', refListing(fx.origin) === o0 && /^0\|/.test(o0));
  check('4 rejected push: the ref does not exist in the target', refSha(fx.target, REF) === '');
  check('4 rejected push: the ref does not exist in origin', refSha(fx.origin, REF) === '');
});

// ================================================================================================
// Criteria 4 (isSafeIssueId) and 5 (module shape) — the module is loaded in a child process,
// so nothing it does at load time can end or pollute this file.
// ================================================================================================
const SAFE = ['repo-b6k', 'repo-cl10', 'repo-4l8.1', 'a_b', 'a'.repeat(64)];
const UNSAFE = ['', '..', 'a..b', '.a', '-a', 'a-', 'a--b', 'a_', 'a/b', 'a b', 'A-1', 'a.lock', 'a'.repeat(65)];
const label = (id) => (id === '' ? 'the empty string' : /^a{64,}$/.test(id) ? `${id.length} a's` : `"${id}"`);
const PROBE = `'use strict';
const fs = require('fs');
const cfg = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const out = { loaded: false, safe: {}, steps: [] };
const save = () => fs.writeFileSync(cfg.result, JSON.stringify(out));
const describe = (v) => typeof v + ':' + String(v);
let m = null;
try { m = require(cfg.tool); out.loaded = true; } catch (e) { out.loadError = String(e && e.message); }
save();
if (m) {
  out.refPrefix = describe(m.REF_PREFIX);
  out.mainType = typeof m.main;
  out.safeType = typeof m.isSafeIssueId;
  for (const id of cfg.ids) {
    try { out.safe[id] = describe(m.isSafeIssueId(id)); } catch (e) { out.safe[id] = 'threw'; }
  }
  save();
  for (const [name, argv] of cfg.calls) {
    let v;
    try { v = describe(m.main(argv)); } catch (e) { v = 'threw: ' + String(e && e.message); }
    out.steps.push([name, v]);   // reached only if main() returned and the process is still running
    save();
  }
}
`;
section('criteria 4 and 5 (module)', () => {
  const fx = tryFixture('f6');
  let res = { loaded: false, safe: {}, steps: [] };
  if (fx) {
    const probe = path.join(fx.base, 'probe.js');
    const cfgFile = path.join(fx.base, 'probe.json');
    const result = path.join(fx.base, 'probe-result.json');
    fs.writeFileSync(probe, PROBE);
    fs.writeFileSync(cfgFile, JSON.stringify({
      tool: TOOL, result, ids: [...SAFE, ...UNSAFE],
      calls: [
        ['valid', ['store', '--repo', fx.target, '--issue', 'repo-abc', '--from', fx.dir]],
        ['unsafe', ['store', '--repo', fx.target, '--issue', 'A-1', '--from', fx.dir]],
      ],
    }));
    spawnSync(process.execPath, [probe, cfgFile], { cwd: fx.elsewhere, env: toolEnv(), timeout: T_TOOL * 2 });
    try { res = JSON.parse(fs.readFileSync(result, 'utf8')); } catch { /* the defaults above fail every check */ }
  }
  const safe = res.safe || {};
  for (const id of SAFE) check(`4 isSafeIssueId returns true for ${label(id)}`, safe[id] === 'boolean:true');
  for (const id of UNSAFE) check(`4 isSafeIssueId returns false for ${label(id)}`, safe[id] === 'boolean:false');

  const q = spawnSync(process.execPath, ['-e', "require('./scripts/heldback.js')"], { cwd: ROOT, encoding: 'utf8', timeout: T_TOOL });
  check('5 node -e "require(\'./scripts/heldback.js\')" exits 0', q.status === 0);
  check('5 loading the module prints nothing on standard output', q.status === 0 && q.stdout === '');
  check('5 loading the module prints nothing on standard error', q.status === 0 && q.stderr === '');
  check('5 REF_PREFIX is the string refs/pipeline/heldback/', res.refPrefix === 'string:refs/pipeline/heldback/');
  check('5 main is a function', res.mainType === 'function');
  check('5 isSafeIssueId is a function', res.safeType === 'function');
  const steps = Object.fromEntries(res.steps || []);
  check('5 main([...]) returns the number 0 for a valid store, and the process is still running', steps.valid === 'number:0');
  check('5 after that call the ref exists in origin', !!fx && /^[0-9a-f]{40}$/.test(refSha(fx.origin, REF)));
  check('5 main([...]) returns the number 2 for --issue A-1, and the process is still running', steps.unsafe === 'number:2');

  let src = null;
  try { src = fs.readFileSync(TOOL, 'utf8'); } catch { /* null */ }
  const builtins = require('module').builtinModules;
  const names = src === null ? [] : [...src.matchAll(/\brequire\(\s*(['"`])([^'"`]*)\1\s*\)/g)].map((m) => m[2]);
  const isBuiltin = (n) => builtins.includes(n) || (n.startsWith('node:') && builtins.includes(n.slice(5)));
  check('5 scripts/heldback.js can be read and requires at least one module', names.length > 0);
  const foreign = names.filter((n) => !isBuiltin(n));
  check(`5 every require('...') in scripts/heldback.js names a Node built-in module${foreign.length ? ` (not built in: ${foreign.join(', ')})` : ''}`,
    names.length > 0 && foreign.length === 0);
});

// ---- 5, continued: the unit suite is wired in --------------------------------------------------
section('criterion 5 (unit suite)', () => {
  const env = { ...OUTER_ENV };
  for (const k of Object.keys(env)) {
    if (/^PIPELINE_/.test(k) || k === 'NODE_TEST_CONTEXT') delete env[k];
  }
  const present = fs.existsSync(path.join(ROOT, 'scripts', 'test-heldback-store.sh'));
  check('5 scripts/test-heldback-store.sh exists', present);
  let status = null;
  let all = [];
  if (present) {
    const s = spawnSync('bash', ['scripts/test-heldback-store.sh'], { cwd: ROOT, encoding: 'utf8', env, timeout: T_SUITE });
    status = s.status;
    all = lines(`${s.stdout || ''}\n${s.stderr || ''}`);
  }
  check('5 bash scripts/test-heldback-store.sh exits 0', status === 0);
  check('5 the suite prints at least 10 lines starting PASS', all.filter((l) => /^PASS/.test(l)).length >= 10);
  check('5 the suite prints no line starting FAIL', present && status !== null && !all.some((l) => /^FAIL/.test(l)));
});

// ================================================================================================
// Criterion 6 [guard] — run with the caller's own git settings, which is where a task container
// keeps the setting that lets git read this repository.
// ================================================================================================
section('criterion 6', () => {
  const env = { ...OUTER_ENV };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete env[k];
  const r = spawnSync('git', ['ls-files', '--', 'tests/heldback'], { cwd: ROOT, encoding: 'utf8', env, timeout: T_GIT });
  check('6 [guard] git ls-files -- tests/heldback prints nothing in this repository', r.status === 0 && r.stdout === '');
});

try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ }
process.exit(failed);
