// Held-back test — repo-h6w (H6): store a held-back test set under its ref.
// NOT in the repository's branches: the coding agent never sees this file. Every check is
// another instance of a rule the task's Description states, on inputs the frozen test does not
// use. Every expected SHA is computed here, in Node, from the file bytes.
//
//   A  another file set and id: deeper folders, a name with a space, dot-names, empty files,
//      a .gitattributes among the stored files, other line-ending settings in the target, a
//      detached HEAD, a working directory that is no repository, and two different dates
//   B  a second id stored into the same target, from a folder inside the target's working tree
//   C  the identity rule: only user.email set; one value from the global file and one from the
//      target; a name with spaces and dots
//   D  could not run: other unsafe ids; an origin whose `update` hook rejects the ref
//   E  isSafeIssueId on other ids; a 64-character id is stored; main() twice in one process
//   F  150 files
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(process.cwd());
const TOOL = path.join(ROOT, 'scripts', 'heldback.js');
const PREFIX = 'refs/pipeline/heldback/';
const A_DATE = '1767323045 +0000';
const C_DATE = '1767409445 +0530';
const PIPELINE_ID = 'pipeline <pipeline@localhost>';
const T_GIT = 60000;
const T_TOOL = 120000;

let failed = 0;
let count = 0;
function check(name, cond, detail) {
  count += 1;
  console.log(`${cond ? 'ok' : 'FAIL'} - ${name}`);
  if (!cond) {
    failed += 1;
    if (detail !== undefined) console.log(`  # ${String(detail).slice(0, 500)}`);
  }
}
function section(name, fn) {
  try { fn(); } catch (e) { check(`${name}: the test section ran to its end (${e && e.message})`, false); }
}

// ---- isolate from whatever launched this ----------------------------------------------------
for (const k of Object.keys(process.env)) {
  if (/^(GIT_|PIPELINE_)/.test(k) || k === 'EMAIL' || k === 'NODE_TEST_CONTEXT') delete process.env[k];
}
let tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-h6w-'));
try { tmp = fs.realpathSync.native(tmp); } catch { /* keep the unresolved path */ }
const home = path.join(tmp, 'home');
fs.mkdirSync(home);
const globalCfg = path.join(tmp, 'gitconfig');
fs.writeFileSync(globalCfg, '');
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.GIT_CONFIG_GLOBAL = globalCfg;
process.env.GIT_CONFIG_NOSYSTEM = '1';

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
function show(cwd, args) {
  const r = git(cwd, args);
  return `${r.status}|${r.stdout || ''}`;
}
const fwd = (p) => p.replace(/\\/g, '/');

const WRONG_IDENTITY = {
  GIT_AUTHOR_NAME: 'Wrong Author', GIT_AUTHOR_EMAIL: 'wrong-author@example.invalid',
  GIT_COMMITTER_NAME: 'Wrong Committer', GIT_COMMITTER_EMAIL: 'wrong-committer@example.invalid',
  EMAIL: 'wrong-env@example.invalid',
};
function runStore(o) {
  const r = spawnSync(process.execPath, [TOOL, 'store', '--repo', o.repo, '--issue', o.id, '--from', o.from],
    { cwd: o.cwd, env: { ...process.env, GIT_AUTHOR_DATE: A_DATE, GIT_COMMITTER_DATE: C_DATE, ...(o.env || {}) }, timeout: T_TOOL });
  return {
    status: r.status,
    stdout: r.stdout ? r.stdout.toString('utf8') : '',
    stderr: r.stderr ? r.stderr.toString('utf8') : '',
  };
}
const lines = (s) => String(s || '').split(/\r?\n/);
const hasStoredLine = (s) => lines(s).some((l) => /^stored:/.test(l));
const hasALine = (s) => /\S/.test(String(s || ''));

// ---- SHA arithmetic ---------------------------------------------------------------------------
const sha1 = (buf) => crypto.createHash('sha1').update(buf).digest('hex');
function objectId(type, body) {
  return sha1(Buffer.concat([Buffer.from(`${type} ${body.length}\0`, 'latin1'), body]));
}
const blobId = (bytes) => objectId('blob', bytes);
function treeId(node) {
  const entries = [...node.entries()].map(([name, v]) => {
    const isDir = v instanceof Map;
    return { key: Buffer.from(isDir ? `${name}/` : name), name, mode: isDir ? '40000' : '100644', id: isDir ? treeId(v) : blobId(v) };
  });
  entries.sort((a, b) => Buffer.compare(a.key, b.key));
  const body = Buffer.concat(entries.map((e) => Buffer.concat([Buffer.from(`${e.mode} ${e.name}\0`), Buffer.from(e.id, 'hex')])));
  return objectId('tree', body);
}
function rootTree(files, issueId) {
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
  return treeId(root);
}
function commitId(files, issueId, identity) {
  const text = `tree ${rootTree(files, issueId)}\nauthor ${identity} ${A_DATE}\ncommitter ${identity} ${C_DATE}\n\nHeld-back tests for ${issueId}\n`;
  return objectId('commit', Buffer.from(text));
}
// Full tree paths in the byte order of the full path: the order the tool must print.
function treePaths(files, issueId) {
  return files.map(([rel]) => `tests/heldback/${issueId}/${rel}`).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
}
function expectedOut(files, issueId, sha) {
  return [`stored: ${PREFIX}${issueId}`, `commit: ${sha}`, `files: ${files.length}`,
    ...treePaths(files, issueId).map((p) => `  ${p}`), 'pushed: origin'].join('\n') + '\n';
}

// ---- the file sets ------------------------------------------------------------------------------
const big = Buffer.alloc(4096);
for (let i = 0; i < big.length; i += 1) big[i] = (i * 73 + 11) % 256;
big[100] = 0x0d; big[101] = 0x0a; big[102] = 0x0d; big[103] = 0x0a; big[4094] = 0x0d; big[4095] = 0x0a;
const SET_A = [
  ['.gitattributes', Buffer.from('* text eol=lf\n*.bin text\n')],
  ['.hidden/.keep', Buffer.alloc(0)],
  ['Z top.txt', Buffer.from('a space in the name\r\nand CRLF\r\n')],
  ['a0.js', Buffer.from('module.exports = 0;\n')],
  ['a/x/y/z/deep.sh', Buffer.from('#!/bin/sh\r\necho deep\r\n')],
  ['a/x/y/z/blob.bin', big],
  ['a.b/c', Buffer.from('no extension\n')],
  ['lib/common.js', Buffer.from('\'use strict\';\r\nmodule.exports = {};\n')],
  ['empty-file', Buffer.alloc(0)],
];
const EMPTY_DIRS_A = ['e1', 'e2/e3/e4', 'a/x/empty'];
const EXEC_A = ['a/x/y/z/deep.sh', 'a0.js'];
const SET_B = [
  ['only.js', Buffer.from('console.log("only");\n')],
  ['sub/t.txt', Buffer.from('sub text\r\n')],
];
const SET_F = [];
for (let d = 0; d < 15; d += 1) {
  for (let f = 0; f < 10; f += 1) SET_F.push([`d${d}/sub/f${f}.txt`, Buffer.from(`file ${d}-${f}\n`)]);
}

function writeSet(dir, files, emptyDirs, execs) {
  for (const [rel, bytes] of files) {
    const full = path.join(dir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, bytes);
  }
  for (const d of emptyDirs || []) fs.mkdirSync(path.join(dir, ...d.split('/')), { recursive: true });
  for (const x of execs || []) fs.chmodSync(path.join(dir, ...x.split('/')), 0o755);
}

// ---- fixture ------------------------------------------------------------------------------------
// <base>/origin.git  bare, branch trunk     <base>/target  the working clone
// <base>/plain       an ordinary folder that is no repository: the tool's working directory
function makeFixture(name, o = {}) {
  const base = path.join(tmp, name);
  const fx = { base, origin: path.join(base, 'origin.git'), target: path.join(base, 'target'), plain: path.join(base, 'plain') };
  fs.mkdirSync(base);
  fs.mkdirSync(fx.plain);
  must(base, ['init', '--quiet', '--bare', '-b', 'trunk', fx.origin]);
  must(base, ['clone', '--quiet', fwd(fx.origin), fx.target]);
  must(fx.target, ['symbolic-ref', 'HEAD', 'refs/heads/trunk']);
  fs.writeFileSync(path.join(fx.target, '.gitattributes'), o.attributes === undefined ? '*.sh text eol=lf\n' : o.attributes);
  fs.writeFileSync(path.join(fx.target, 'README.md'), '# fixture target\n');
  fs.writeFileSync(path.join(fx.target, 'staged.txt'), 'one\n');
  fs.writeFileSync(path.join(fx.target, 'unstaged.txt'), 'one\n');
  must(fx.target, ['add', '.gitattributes', 'README.md', 'staged.txt', 'unstaged.txt']);
  must(fx.target, ['commit', '--quiet', '-m', 'fixture: first commit']);
  must(fx.target, ['push', '--quiet', '-u', 'origin', 'trunk']);
  must(fx.target, ['tag', 'v1']);
  must(fx.target, ['push', '--quiet', 'origin', 'refs/tags/v1']);
  must(fx.target, ['config', 'core.autocrlf', o.autocrlf || 'true']);
  fs.writeFileSync(path.join(fx.target, 'staged.txt'), 'two\n');
  must(fx.target, ['add', 'staged.txt']);
  fs.writeFileSync(path.join(fx.target, 'unstaged.txt'), 'two\n');
  if (o.detached) must(fx.target, ['checkout', '--quiet', '--detach']);
  return fx;
}
function tryFixture(name, o) {
  try { return makeFixture(name, o); } catch (e) {
    check(`fixture ${name} could be built (${e.message})`, false);
    return null;
  }
}
const REF_FMT = '--format=%(refname) %(objectname) %(objecttype)';
const refListing = (repo) => show(repo, ['for-each-ref', REF_FMT, 'refs/heads', 'refs/tags', 'refs/pipeline']);
const branchesAndTags = (repo) => show(repo, ['for-each-ref', REF_FMT, 'refs/heads', 'refs/tags']);
const refSha = (repo, ref) => {
  const r = git(repo, ['rev-parse', '--verify', '--quiet', ref]);
  return r.status === 0 ? (r.stdout || '').trim() : '';
};
function workTree(dir) {
  const out = [];
  (function walk(d, rel) {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (rel === '' && e.name === '.git') continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { out.push(`${r}/`); walk(path.join(d, e.name), r); } else out.push(`${r} ${sha1(fs.readFileSync(path.join(d, e.name)))}`);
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
    'the working tree outside .git (folders, and path plus hash)': workTree(target),
  };
}
function lsTree(repo, ref) {
  const ls = git(repo, ['ls-tree', '-r', '-z', ref]);
  const entries = String(ls.stdout || '').split('\0').filter(Boolean).map((e) => {
    const m = /^(\d+) (\w+) ([0-9a-f]{40})\t([\s\S]*)$/.exec(e);
    return m ? { mode: m[1], type: m[2], id: m[3], path: m[4] } : { mode: '', type: '', id: '', path: e };
  });
  return { ok: ls.status === 0, entries };
}
// Everything the Description says about one successful store, for any file set and id.
function checkStored(tag, fx, files, issueId, identity, r) {
  const ref = `${PREFIX}${issueId}`;
  const want = commitId(files, issueId, identity);
  check(`${tag}: store exits 0`, r.status === 0, `exit ${r.status}; standard error: ${r.stderr}`);
  const history = git(fx.target, ['rev-list', '--parents', ref]);
  const hist = lines(history.stdout).filter(Boolean);
  check(`${tag}: the ref's history is one commit with no parent`, history.status === 0 && hist.length === 1 && /^[0-9a-f]{40}$/.test(hist[0]));
  const { ok, entries } = lsTree(fx.target, ref);
  const paths = treePaths(files, issueId);
  check(`${tag}: the tree holds exactly the ${files.length} file path(s) under tests/heldback/${issueId}/ and nothing else`,
    ok && JSON.stringify(entries.map((e) => e.path).sort()) === JSON.stringify([...paths].sort()),
    JSON.stringify(entries.map((e) => e.path)));
  check(`${tag}: every entry is a blob with mode 100644`, ok && entries.length === files.length && entries.every((e) => e.mode === '100644' && e.type === 'blob'),
    JSON.stringify(entries.filter((e) => e.mode !== '100644').map((e) => `${e.mode} ${e.path}`)));
  const wrongBytes = files.filter(([rel, bytes]) => {
    const e = entries.find((x) => x.path === `tests/heldback/${issueId}/${rel}`);
    return !e || e.id !== blobId(bytes);
  }).map(([rel]) => rel);
  check(`${tag}: every blob is the SHA-1 of the file's raw bytes`, ok && wrongBytes.length === 0, `not byte for byte: ${wrongBytes.join(', ')}`);
  const raw = git(fx.target, ['cat-file', 'commit', ref]);
  const text = raw.status === 0 ? String(raw.stdout || '') : '';
  check(`${tag}: author is ${identity} at the author date`, text.includes(`\nauthor ${identity} ${A_DATE}\n`), text.split('\n\n')[0]);
  check(`${tag}: committer is ${identity} at the committer date`, text.includes(`\ncommitter ${identity} ${C_DATE}\n`), text.split('\n\n')[0]);
  check(`${tag}: the message is exactly "Held-back tests for ${issueId}" and one newline`, text.slice(text.indexOf('\n\n') + 2) === `Held-back tests for ${issueId}\n`);
  check(`${tag}: the commit SHA is the one this test computed without the tool, in the target`, refSha(fx.target, ref) === want, `got ${refSha(fx.target, ref)} want ${want}`);
  check(`${tag}: the ref has the same SHA in origin`, refSha(fx.origin, ref) === want);
  check(`${tag}: standard output is byte for byte the stated lines, paths in byte order`, r.stdout === expectedOut(files, issueId, want),
    JSON.stringify(r.stdout));
  return want;
}

// ---- control: the SHA arithmetic agrees with git for the nested set ------------------------------
section('control', () => {
  const scratch = path.join(tmp, 'scratch');
  must(tmp, ['init', '--quiet', '-b', 'trunk', scratch]);
  const env = { ...process.env, GIT_INDEX_FILE: path.join(tmp, 'scratch-index') };
  for (const [rel, bytes] of SET_A) {
    const h = spawnSync('git', ['hash-object', '-w', '--stdin', '--no-filters'], { cwd: scratch, input: bytes, timeout: T_GIT });
    if (h.status !== 0) throw new Error('fixture: git hash-object failed');
    must(scratch, ['update-index', '--add', '--cacheinfo', `100644,${h.stdout.toString().trim()},tests/heldback/zeta-9.2_x/${rel}`], { env });
  }
  check('control: the tree SHA this test computes in Node is the one git gives the same paths', must(scratch, ['write-tree'], { env }) === rootTree(SET_A, 'zeta-9.2_x'));
});

// =================================================================================================
// A and B — two ids into one target
// =================================================================================================
section('A and B', () => {
  const fx = tryFixture('h1', { autocrlf: 'input', attributes: '* text=auto eol=crlf\n*.bin text\n', detached: true });
  if (!fx) return;
  const dirA = path.join(fx.base, 'held a');
  writeSet(dirA, SET_A, EMPTY_DIRS_A, EXEC_A);
  check('A fixture: the target has a detached HEAD', git(fx.target, ['symbolic-ref', '-q', 'HEAD']).status !== 0);
  check('A fixture: the working directory is not inside any repository', git(fx.plain, ['rev-parse', '--git-dir']).status !== 0);

  const before = snapshot(fx.target);
  const originBefore = branchesAndTags(fx.origin);
  const rA = runStore({ repo: fx.target, id: 'zeta-9.2_x', from: dirA, cwd: fx.plain, env: WRONG_IDENTITY });
  const shaA = checkStored('A', fx, SET_A, 'zeta-9.2_x', PIPELINE_ID, rA);
  const after = snapshot(fx.target);
  for (const k of Object.keys(before)) check(`A: ${k} is identical before and after the store`, before[k] === after[k]);
  check('A: tests/heldback does not exist in the target\'s working tree', !fs.existsSync(path.join(fx.target, 'tests', 'heldback')));
  check('A: origin\'s branches and tags are identical before and after the store', originBefore === branchesAndTags(fx.origin));
  check('A: the folder the tool was started in is still empty', fs.readdirSync(fx.plain).length === 0);
  check('A: the source folder is unchanged (path plus hash, empty folders kept)',
    workTree(dirA).split('\n').filter((l) => !l.endsWith('/')).length === SET_A.length && EMPTY_DIRS_A.every((d) => fs.existsSync(path.join(dirA, ...d.split('/')))));
  const fresh = path.join(fx.base, 'fresh');
  const cl = git(fx.base, ['clone', '--quiet', '--no-local', fwd(fx.origin), fresh]);
  check('A: a new ordinary clone has no ref under refs/pipeline/ and not the commit',
    cl.status === 0 && show(fresh, ['for-each-ref', '--format=%(refname)', 'refs/pipeline']) === '0|' && git(fresh, ['cat-file', '-e', shaA]).status === 1);
  const f = git(fresh, ['fetch', '--quiet', 'origin', `${PREFIX}zeta-9.2_x`]);
  check('A: fetching the ref by name gives the SHA', f.status === 0 && refSha(fresh, 'FETCH_HEAD') === shaA);

  // ---- B: a second, different id; the source folder is inside the target's working tree ----
  const dirB = path.join(fx.target, 'held-inside');
  writeSet(dirB, SET_B);
  const beforeB = snapshot(fx.target);
  check('B fixture: the source folder is an untracked folder of the target', /^\?\? held-inside\/$/m.test(git(fx.target, ['status', '--porcelain']).stdout || ''));
  const rB = runStore({ repo: fx.target, id: 'b-2', from: dirB, cwd: dirB });
  checkStored('B', fx, SET_B, 'b-2', PIPELINE_ID, rB);
  const afterB = snapshot(fx.target);
  for (const k of Object.keys(beforeB)) check(`B: ${k} is identical before and after the second store`, beforeB[k] === afterB[k]);
  check('B: the first id\'s ref still has its SHA on both sides', refSha(fx.target, `${PREFIX}zeta-9.2_x`) === shaA && refSha(fx.origin, `${PREFIX}zeta-9.2_x`) === shaA);
  check('B: tests/heldback does not exist in the target\'s working tree', !fs.existsSync(path.join(fx.target, 'tests', 'heldback')));
});

// =================================================================================================
// C — the identity rule
// =================================================================================================
section('C', () => {
  const only = tryFixture('h3');
  if (only) {
    const dir = path.join(only.base, 'held');
    writeSet(dir, SET_B);
    must(only.target, ['config', 'user.email', 'only-email@example.invalid']);
    const r = runStore({ repo: only.target, id: 'c-1', from: dir, cwd: only.plain, env: WRONG_IDENTITY });
    checkStored('C only user.email set', only, SET_B, 'c-1', PIPELINE_ID, r);
  }
  const mixed = tryFixture('h4');
  if (mixed) {
    const dir = path.join(mixed.base, 'held');
    writeSet(dir, SET_B);
    const g = path.join(mixed.base, 'global-config');
    fs.writeFileSync(g, '[user]\n\tname = Global Name\n');
    must(mixed.target, ['config', 'user.email', 'local@example.invalid']);
    const env = { ...WRONG_IDENTITY, GIT_CONFIG_GLOBAL: g };
    const seen = spawnSync('git', ['config', 'user.name'], { cwd: mixed.target, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: g }, timeout: T_GIT });
    check('C fixture: git config user.name, run in the target, reports the name from the global file', seen.status === 0 && seen.stdout.trim() === 'Global Name');
    const r = runStore({ repo: mixed.target, id: 'c-2', from: dir, cwd: mixed.plain, env });
    checkStored('C name from the global file, address from the target', mixed, SET_B, 'c-2', 'Global Name <local@example.invalid>', r);
  }
  const both = tryFixture('h5');
  if (both) {
    const dir = path.join(both.base, 'held');
    writeSet(dir, SET_B);
    must(both.target, ['config', 'user.name', 'Dr. Pipeline Planner II']);
    must(both.target, ['config', 'user.email', 'p.l+x@example.invalid']);
    const r = runStore({ repo: both.target, id: 'c-3', from: dir, cwd: both.plain, env: WRONG_IDENTITY });
    checkStored('C a name with spaces and dots', both, SET_B, 'c-3', 'Dr. Pipeline Planner II <p.l+x@example.invalid>', r);
  }
});

// =================================================================================================
// D — could not run
// =================================================================================================
section('D unsafe ids', () => {
  const fx = tryFixture('h6');
  if (!fx) return;
  const dir = path.join(fx.base, 'held');
  writeSet(dir, SET_B);
  for (const id of ['a-', 'Repo-1', 'a__b', 'a.-b', 'x.lock', 'c'.repeat(65)]) {
    const shown = id.length > 20 ? `${id.length} c's` : id;
    const t0 = refListing(fx.target);
    const o0 = refListing(fx.origin);
    const r = runStore({ repo: fx.target, id, from: dir, cwd: fx.plain });
    check(`D store --issue ${shown} exits 2`, r.status === 2, `exit ${r.status}`);
    check(`D store --issue ${shown} writes at least one line to standard error`, hasALine(r.stderr));
    check(`D store --issue ${shown} prints no line starting "stored:"`, !hasStoredLine(r.stdout));
    check(`D store --issue ${shown} leaves both ref listings as they were`,
      refListing(fx.target) === t0 && refListing(fx.origin) === o0 && /^0\|/.test(t0) && /^0\|/.test(o0));
  }
  const long = 'b'.repeat(64);
  const r = runStore({ repo: fx.target, id: long, from: dir, cwd: fx.plain });
  checkStored('E a 64-character id', fx, SET_B, long, PIPELINE_ID, r);
});

section('D rejected ref', () => {
  const fx = tryFixture('h7');
  if (!fx) return;
  const dir = path.join(fx.base, 'held');
  writeSet(dir, SET_B);
  const hook = path.join(fx.origin, 'hooks', 'update');
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  fs.writeFileSync(hook, '#!/bin/sh\ncase "$1" in refs/pipeline/*) echo "fixture: no refs/pipeline here" >&2; exit 1;; esac\nexit 0\n');
  fs.chmodSync(hook, 0o755);
  const okPush = git(fx.target, ['push', '--quiet', 'origin', 'HEAD:refs/heads/probe']);
  check('D control: this origin accepts a push to a branch', okPush.status === 0 && refSha(fx.origin, 'refs/heads/probe') !== '');
  const badPush = git(fx.target, ['push', '--quiet', 'origin', 'HEAD:refs/pipeline/probe']);
  check('D control: this origin rejects a push under refs/pipeline/', badPush.status !== 0 && refSha(fx.origin, 'refs/pipeline/probe') === '');
  const t0 = refListing(fx.target);
  const o0 = refListing(fx.origin);
  const r = runStore({ repo: fx.target, id: 'd-9', from: dir, cwd: fx.plain });
  check('D rejected ref: store exits 2', r.status === 2, `exit ${r.status}`);
  check('D rejected ref: at least one line on standard error', hasALine(r.stderr));
  check('D rejected ref: no line starting "stored:"', !hasStoredLine(r.stdout));
  check('D rejected ref: both ref listings are as they were', refListing(fx.target) === t0 && refListing(fx.origin) === o0 && /^0\|/.test(t0));
  check('D rejected ref: the ref exists on neither side', refSha(fx.target, `${PREFIX}d-9`) === '' && refSha(fx.origin, `${PREFIX}d-9`) === '');
});

// =================================================================================================
// E — isSafeIssueId on other ids; main() twice in one process
// =================================================================================================
const SAFE = ['a', '0', '7', 'a.b-c_d', '1.2.3', 'a.lock.b', 'lock', 'a.locks', 'x-lock', 'a1b2', `${'a'.repeat(62)}.b`];
const UNSAFE = ['a.b.lock', 'x_y.lock', 'a.', '_a', 'a__b', 'a.-b', 'a-.b', 'a\n', '\na', ' a', 'a ', 'a\tb', 'é', 'a:b', 'a~1', 'a^', 'a*',
  'a?', 'a[b', 'a\\b', '@', 'a@{b', 'A', 'aB', 'a'.repeat(66), `${'a'.repeat(63)}.b`];
const PROBE = `'use strict';
const fs = require('fs');
const cfg = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const out = { loaded: false, safe: [], steps: [] };
const save = () => fs.writeFileSync(cfg.result, JSON.stringify(out));
const describe = (v) => typeof v + ':' + String(v);
let m = null;
try { m = require(cfg.tool); out.loaded = true; } catch (e) { out.loadError = String(e && e.message); }
save();
if (m) {
  for (const id of cfg.ids) {
    try { out.safe.push(describe(m.isSafeIssueId(id))); } catch (e) { out.safe.push('threw'); }
  }
  save();
  for (const [name, argv] of cfg.calls) {
    let v;
    try { v = describe(m.main(argv)); } catch (e) { v = 'threw: ' + String(e && e.message); }
    out.steps.push([name, v]);
    save();
  }
}
`;
section('E', () => {
  const fx = tryFixture('h8');
  let res = { loaded: false, safe: [], steps: [] };
  const ids = [...SAFE, ...UNSAFE];
  let dirA = '';
  if (fx) {
    dirA = path.join(fx.base, 'held-a');
    const dirB = path.join(fx.base, 'held-b');
    writeSet(dirA, SET_A, EMPTY_DIRS_A, EXEC_A);
    writeSet(dirB, SET_B);
    const probe = path.join(fx.base, 'probe.js');
    const cfgFile = path.join(fx.base, 'probe.json');
    const result = path.join(fx.base, 'probe-result.json');
    fs.writeFileSync(probe, PROBE);
    fs.writeFileSync(cfgFile, JSON.stringify({
      tool: TOOL, result, ids,
      calls: [
        ['first', ['store', '--repo', fx.target, '--issue', 'e-1', '--from', dirA]],
        ['unsafe', ['store', '--repo', fx.target, '--issue', 'a.b.lock', '--from', dirA]],
        ['second', ['store', '--repo', fx.target, '--issue', 'e-2', '--from', dirB]],
      ],
    }));
    spawnSync(process.execPath, [probe, cfgFile], { cwd: fx.plain, env: { ...process.env, GIT_AUTHOR_DATE: A_DATE, GIT_COMMITTER_DATE: C_DATE }, timeout: T_TOOL * 2 });
    try { res = JSON.parse(fs.readFileSync(result, 'utf8')); } catch { /* the defaults fail every check */ }
  }
  const label = (id) => (id.length > 30 ? `${id.length} characters (${id.slice(0, 3)}...${id.slice(-3)})` : JSON.stringify(id));
  ids.forEach((id, i) => {
    const want = i < SAFE.length;
    check(`E isSafeIssueId returns ${want} for ${label(id)}`, (res.safe || [])[i] === `boolean:${want}`, `got ${(res.safe || [])[i]}`);
  });
  const steps = Object.fromEntries(res.steps || []);
  check('E main returns the number 0 for the first store in the process', steps.first === 'number:0', steps.first);
  check('E main returns the number 2 for the id a.b.lock, and the process goes on', steps.unsafe === 'number:2', steps.unsafe);
  check('E main returns the number 0 for a second store in the same process', steps.second === 'number:0', steps.second);
  if (fx) {
    const wantA = commitId(SET_A, 'e-1', PIPELINE_ID);
    const wantB = commitId(SET_B, 'e-2', PIPELINE_ID);
    check('E after the two calls, the first id has its computed SHA on both sides', refSha(fx.target, `${PREFIX}e-1`) === wantA && refSha(fx.origin, `${PREFIX}e-1`) === wantA);
    check('E after the two calls, the second id has its computed SHA on both sides (its tree holds its own files only)',
      refSha(fx.target, `${PREFIX}e-2`) === wantB && refSha(fx.origin, `${PREFIX}e-2`) === wantB);
    check('E no ref was made for a.b.lock', refSha(fx.target, `${PREFIX}a.b.lock`) === '' && !/a\.b\.lock/.test(refListing(fx.origin)));
  }
});

// =================================================================================================
// F — 150 files
// =================================================================================================
section('F', () => {
  const fx = tryFixture('h9', { autocrlf: 'false', attributes: '* -text\n' });
  if (!fx) return;
  const dir = path.join(fx.base, 'held');
  writeSet(dir, SET_F);
  const r = runStore({ repo: fx.target, id: 'f-150', from: dir, cwd: fx.plain });
  checkStored('F 150 files in 30 folders', fx, SET_F, 'f-150', PIPELINE_ID, r);
  check('F the output says files: 150', lines(r.stdout).includes('files: 150'));
});

try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ }
console.log(failed ? `FAILED: ${failed} of ${count} check(s)` : `ALL ${count} CHECKS PASSED`);
process.exit(failed ? 1 : 0);
