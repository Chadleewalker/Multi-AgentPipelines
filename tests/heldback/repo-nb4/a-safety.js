// Held-back test — repo-nb4 (H7): the storage tool refuses unsafe requests.
// NOT in the repository's branches: the coding agent never sees this file. Every check is
// another instance of a rule the task's Description states, on inputs the frozen test does not
// use (another issue id, another default-branch name, other paths and other refs). Every
// expected SHA is computed here, in Node.
//
//   1  the ref already exists: refs with neighbouring names do not count; the two sides holding
//      different commits; --replace over both; --replace output
//   2  tests/heldback/ is tracked: deeper paths, another current branch, a file removed from the
//      index but still committed, look-alike paths that are NOT under tests/heldback/, and a
//      default branch that changed on origin after the target was cloned
//   3  --from inside the target's tests/acceptance: deeper, with "..", with a trailing separator,
//      with a relative --repo; and three folders that only look like it
//   4  reachability: several offending refs on origin at once (tip, lightweight tag, a branch two
//      commits on, a merge), local annotated tag / descendant branch / stale remote-tracking
//      ref, refs in namespaces that do not count, and --replace of a commit that was exposed
//   5  could not run: other argument faults, exit 2 before exit 1 in other pairs, other --from
//      faults, other symbolic links (Linux only), a dangling origin HEAD beside a branch `main`
//   6  the plain store still works from a detached HEAD with local changes, and touches nothing
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(process.cwd());
const TOOL = path.join(ROOT, 'scripts', 'heldback.js');
const ISSUE = 'zeta-9.2';
const PREFIX = 'refs/pipeline/heldback/';
const REF = `${PREFIX}${ISSUE}`;
const DATE = '1767323045 +0000';
const PIPELINE_ID = 'pipeline <pipeline@localhost>';
const T_GIT = 60000;
const T_TOOL = 90000;

let failed = 0;
let count = 0;
function check(name, cond, detail) {
  count += 1;
  console.log(`${cond ? 'ok' : 'FAIL'} - ${name}`);
  if (!cond) {
    failed += 1;
    if (detail !== undefined) console.log(`  # ${String(detail).slice(0, 600)}`);
  }
}
function section(name, fn) {
  try { fn(); } catch (e) { check(`${name}: the test section ran to its end (${e && e.message})`, false); }
}

for (const k of Object.keys(process.env)) {
  if (/^(GIT_|PIPELINE_)/.test(k) || k === 'EMAIL' || k === 'NODE_TEST_CONTEXT') delete process.env[k];
}
let tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-nb4-'));
try { tmp = fs.realpathSync.native(tmp); } catch { /* keep the unresolved path */ }
const home = path.join(tmp, 'home');
fs.mkdirSync(home);
const globalCfg = path.join(tmp, 'gitconfig');
fs.writeFileSync(globalCfg, '');
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.GIT_CONFIG_GLOBAL = globalCfg;
process.env.GIT_CONFIG_NOSYSTEM = '1';

const IDENT = ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
  '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false'];
function git(cwd, args, opts = {}) {
  return spawnSync('git', [...IDENT, ...args], { cwd, encoding: 'utf8', timeout: T_GIT, ...opts });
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

function runTool(argv, cwd) {
  const r = spawnSync(process.execPath, [TOOL, ...argv],
    { cwd, env: { ...process.env, GIT_AUTHOR_DATE: DATE, GIT_COMMITTER_DATE: DATE }, timeout: T_TOOL });
  return {
    status: r.status,
    stdout: r.stdout ? r.stdout.toString('utf8') : '',
    stderr: r.stderr ? r.stderr.toString('utf8') : '',
  };
}
function store(fx, o = {}) {
  const argv = ['store', '--repo', o.repo || fx.target, '--issue', o.id || ISSUE, '--from', o.from || fx.dir, ...(o.extra || [])];
  return runTool(argv, o.cwd || fx.elsewhere);
}
const lines = (s) => String(s || '').split(/\r?\n/);
const hasStoredLine = (s) => lines(s).some((l) => /^stored:/.test(l));
const hasALine = (s) => /\S/.test(String(s || ''));
const exposedLines = (r) => lines(r.stderr).filter((l) => /^exposed:/.test(l));

// ---- file sets and SHA arithmetic ---------------------------------------------------------------
const SET_X = [['x.js', Buffer.from('module.exports = "x";\n')]];
const SET_Y = [['y.js', Buffer.from('module.exports = "y";\n')]];
const SET_YZ = [['Q.js', Buffer.from('module.exports = "Q";\n')], ['q/r/s.js', Buffer.from('module.exports = "s";\r\n')], ['q.js', Buffer.from('q\n')]];
const SET_ONE = [['one.js', Buffer.from('module.exports = 1;\n')]];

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
function treeOf(files, id) {
  const root = new Map();
  for (const [rel, bytes] of files) {
    const parts = ['tests', 'heldback', id, ...rel.split('/')];
    let node = root;
    for (const p of parts.slice(0, -1)) {
      if (!node.has(p)) node.set(p, new Map());
      node = node.get(p);
    }
    node.set(parts[parts.length - 1], bytes);
  }
  return root;
}
function commitId(files, id = ISSUE) {
  return objectId('commit', Buffer.from(
    `tree ${treeId(treeOf(files, id))}\nauthor ${PIPELINE_ID} ${DATE}\ncommitter ${PIPELINE_ID} ${DATE}\n\nHeld-back tests for ${id}\n`));
}
const X = commitId(SET_X);
function expectedOut(files, id = ISSUE) {
  const paths = files.map(([rel]) => `tests/heldback/${id}/${rel}`).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  return [`stored: ${PREFIX}${id}`, `commit: ${commitId(files, id)}`, `files: ${files.length}`, ...paths.map((p) => `  ${p}`), 'pushed: origin'].join('\n') + '\n';
}

// Puts the very same commit into a repository without the tool. Objects only: no ref.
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
// parents: none gives the held-back commit itself; otherwise a fixture commit with those parents.
function plantCommit(repo, files, parents = [], id = ISSUE) {
  const tree = plantTree(repo, treeOf(files, id));
  const p = [];
  for (const x of parents) p.push('-p', x);
  return must(repo, ['commit-tree', tree, ...p],
    { input: parents.length ? `fixture: a commit with ${parents.length} parent(s)\n` : `Held-back tests for ${id}\n`, env: { ...process.env, ...PIPELINE_ENV } });
}

// ---- fixture ------------------------------------------------------------------------------------
// <base>/origin.git  bare, HEAD -> trunk      <base>/target     the working clone (the target)
// <base>/held        <dir>: the one file x.js <base>/elsewhere  a second clone: the tool's working directory
function writeSet(dir, files) {
  for (const [rel, bytes] of files) {
    const full = path.join(dir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, bytes);
  }
  return dir;
}
function fixturePaths(base) {
  return { base, origin: path.join(base, 'origin.git'), target: path.join(base, 'target'), dir: path.join(base, 'held'), elsewhere: path.join(base, 'elsewhere') };
}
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
function withFixture(name, fn) {
  let fx = null;
  try { fx = makeFixture(name); } catch (e) { check(`fixture ${name} could be built (${e.message})`, false); return; }
  try { fn(fx); } catch (e) { check(`${name}: the case ran to its end (${e && e.message})`, false); }
}
const REF_FMT = '--format=%(refname) %(objectname) %(objecttype)';
const refListing = (repo) => show(repo, ['for-each-ref', REF_FMT, 'refs/heads', 'refs/tags', 'refs/pipeline']);
const branchesAndTags = (repo) => show(repo, ['for-each-ref', REF_FMT, 'refs/heads', 'refs/tags']);
const refSha = (repo, ref) => {
  const r = git(repo, ['rev-parse', '--verify', '--quiet', ref]);
  return r.status === 0 ? (r.stdout || '').trim() : '';
};
const watch = (fx) => ({ t: refListing(fx.target), o: refListing(fx.origin) });
function workTree(dir) {
  const out = [];
  (function walk(d, rel) {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (rel === '' && e.name === '.git') continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { out.push(`${r}/`); walk(path.join(d, e.name), r); } else if (e.isFile()) out.push(`${r} ${sha1(fs.readFileSync(path.join(d, e.name)))}`); else out.push(`${r} (other)`);
    }
  })(dir, '');
  return out.join('\n');
}
// Everything a store, a refusal or the reachability check must leave alone in the target.
const untouched = (target) => [show(target, ['symbolic-ref', '-q', 'HEAD']), show(target, ['rev-parse', 'HEAD']), branchesAndTags(target),
  show(target, ['ls-files', '-s']), show(target, ['status', '--porcelain']), workTree(target)].join('\n--\n');

function nothingStored(what, fx, w, r) {
  check(`${what}: both ref listings are identical before and after`,
    refListing(fx.target) === w.t && refListing(fx.origin) === w.o && /^0\|/.test(w.t) && /^0\|/.test(w.o));
  check(`${what}: standard output has no line starting "stored:"`, !hasStoredLine(r.stdout));
}
function refused(what, fx, w, r, present, absent) {
  check(`${what}: exits 1`, r.status === 1, `exit ${r.status}; standard error: ${r.stderr}`);
  for (const p of present) check(`${what}: standard error contains "${p}"`, r.stderr.includes(p), r.stderr);
  for (const a of absent || []) check(`${what}: standard error does not contain "${a}"`, r.status !== null && !r.stderr.includes(a), r.stderr);
  nothingStored(what, fx, w, r);
}
function couldNotRun(what, fx, w, r) {
  check(`${what}: exits 2`, r.status === 2, `exit ${r.status}; standard error: ${r.stderr}`);
  check(`${what}: at least one line on standard error`, hasALine(r.stderr));
  nothingStored(what, fx, w, r);
}
function stored(what, fx, r, files, id = ISSUE) {
  const sha = commitId(files, id);
  check(`${what}: exits 0`, r.status === 0, `exit ${r.status}; standard error: ${r.stderr}`);
  check(`${what}: standard output is byte for byte the stated lines`, r.stdout === expectedOut(files, id), JSON.stringify(r.stdout));
  check(`${what}: both sides hold the SHA this test computed`, refSha(fx.target, `${PREFIX}${id}`) === sha && refSha(fx.origin, `${PREFIX}${id}`) === sha,
    `target ${refSha(fx.target, `${PREFIX}${id}`)} origin ${refSha(fx.origin, `${PREFIX}${id}`)} want ${sha}`);
  check(`${what}: no line of standard error starts "exposed:"`, exposedLines(r).length === 0, r.stderr);
}

section('control', () => {
  const scratch = path.join(tmp, 'scratch');
  must(tmp, ['init', '--quiet', '-b', 'trunk', scratch]);
  check('control: the SHA this test computes in Node is the SHA git gives the same commit', plantCommit(scratch, SET_X) === X && plantCommit(scratch, SET_YZ) === commitId(SET_YZ));
});

// =================================================================================================
// 1 — the ref already exists
// =================================================================================================
section('1', () => {
  withFixture('h1-neighbours', (fx) => {
    must(fx.target, ['update-ref', `${PREFIX}zeta-9.20`, 'HEAD']);
    must(fx.target, ['update-ref', `${PREFIX}zeta-9`, 'HEAD']);
    must(fx.target, ['push', '--quiet', 'origin', `HEAD:${PREFIX}zeta-9.2x`, `HEAD:${PREFIX}zeta-9.20`]);
    check('1 fixture: both sides hold refs with neighbouring names, and neither holds the ref itself',
      refSha(fx.target, REF) === '' && refSha(fx.origin, REF) === ''
      && refSha(fx.origin, `${PREFIX}zeta-9.2x`) !== '' && refSha(fx.target, `${PREFIX}zeta-9.20`) !== '');
    const head = refSha(fx.target, 'HEAD');
    stored('1 refs with neighbouring names do not count as the ref existing', fx, store(fx), SET_X);
    check('1 the neighbouring refs are as they were',
      refSha(fx.target, `${PREFIX}zeta-9.20`) === head && refSha(fx.target, `${PREFIX}zeta-9`) === head
      && refSha(fx.origin, `${PREFIX}zeta-9.2x`) === head && refSha(fx.origin, `${PREFIX}zeta-9.20`) === head);
  });
  withFixture('h1-differ', (fx) => {
    const other = plantCommit(fx.elsewhere, SET_ONE, [], 'other');
    must(fx.elsewhere, ['push', '--quiet', 'origin', `${other}:${REF}`]);
    must(fx.target, ['update-ref', REF, 'HEAD']);
    check('1 fixture: the two sides hold the ref at different commits', refSha(fx.target, REF) !== '' && refSha(fx.origin, REF) === other && refSha(fx.target, REF) !== other);
    const w = watch(fx);
    refused('1 the two sides hold the ref at different commits', fx, w, store(fx), ['exists on local', 'exists on origin']);
    const keep = untouched(fx.target);
    const r = store(fx, { extra: ['--replace'] });
    stored('1 --replace when the two sides differ', fx, r, SET_X);
    const h = git(fx.origin, ['rev-list', '--parents', REF]);
    check('1 after --replace the history in origin is one commit with no parent', h.status === 0 && lines(h.stdout).filter(Boolean).join() === X);
    check('1 --replace left HEAD, the branches, the tags, the index and the working tree of the target alone', untouched(fx.target) === keep);
    const dir2 = writeSet(path.join(fx.base, 'held2'), SET_YZ);
    stored('1 a second --replace with three other files', fx, store(fx, { from: dir2, extra: ['--replace'] }), SET_YZ);
    const ls = git(fx.target, ['ls-tree', '-r', '--name-only', REF]);
    check('1 after the second --replace the tree holds the three new paths only',
      ls.status === 0 && lines(ls.stdout).filter(Boolean).sort().join() === SET_YZ.map(([p]) => `tests/heldback/${ISSUE}/${p}`).sort().join());
    const w2 = watch(fx);
    refused('1 a plain store after the replacements', fx, w2, store(fx), ['exists on local', 'exists on origin']);
  });
});

// =================================================================================================
// 2 — tests/heldback/ is tracked
// =================================================================================================
const TRACKED_MSG = 'tests/heldback/ is tracked';
function put(repo, rel, text) {
  const f = path.join(repo, ...rel.split('/'));
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text || `// fixture: ${rel}\n`);
}
section('2', () => {
  withFixture('h2-deep-feature', (fx) => {
    must(fx.target, ['checkout', '--quiet', '-b', 'feature']);
    put(fx.target, `tests/heldback/${ISSUE}/deep/a.js`);
    must(fx.target, ['add', '-A']);
    must(fx.target, ['commit', '--quiet', '-m', 'fixture: a deep tracked held-back file on feature']);
    const w = watch(fx);
    refused('2 a deep path committed on the current branch feature, not pushed', fx, w, store(fx), [TRACKED_MSG]);
  });
  withFixture('h2-staged-top', (fx) => {
    put(fx.target, 'tests/heldback/readme.md');
    must(fx.target, ['add', 'tests/heldback/readme.md']);
    const keep = untouched(fx.target);
    const w = watch(fx);
    refused('2 a file directly under tests/heldback/, only staged', fx, w, store(fx), [TRACKED_MSG]);
    check('2 the refusal left HEAD, the branches, the tags, the index and the working tree of the target alone', untouched(fx.target) === keep);
  });
  withFixture('h2-rm-cached', (fx) => {
    put(fx.target, 'tests/heldback/other/t.js');
    must(fx.target, ['add', '-A']);
    must(fx.target, ['commit', '--quiet', '-m', 'fixture: tracked']);
    must(fx.target, ['rm', '--quiet', '--cached', 'tests/heldback/other/t.js']);
    check('2 fixture: the file is committed on the current branch and no longer in the index',
      show(fx.target, ['ls-files', '--', 'tests/heldback']) === '0|'
      && show(fx.target, ['ls-tree', '-r', '--name-only', 'HEAD', '--', 'tests/heldback']) === '0|tests/heldback/other/t.js\n');
    const w = watch(fx);
    refused('2 committed on the current branch but removed from the index', fx, w, store(fx), [TRACKED_MSG]);
  });
  withFixture('h2-lookalikes', (fx) => {
    for (const p of ['tests/heldback.md', 'tests/heldback-notes/x.js', 'src/tests/heldback/x.js', 'docs/tests/heldback/readme.md']) put(fx.target, p);
    must(fx.target, ['add', '-A']);
    must(fx.target, ['commit', '--quiet', '-m', 'fixture: look-alike paths']);
    must(fx.target, ['push', '--quiet', 'origin', 'trunk']);
    put(fx.target, 'tests/heldback-notes/staged.js');
    must(fx.target, ['add', '-A']);
    check('2 fixture: no path under tests/heldback/ is committed, staged or on origin\'s trunk; four look-alike paths are',
      show(fx.target, ['ls-files', '--', 'tests/heldback/']) === '0|' && show(fx.origin, ['ls-tree', '-r', '--name-only', 'trunk', '--', 'tests/heldback/']) === '0|'
      && lines(git(fx.origin, ['ls-tree', '-r', '--name-only', 'trunk']).stdout).filter((l) => /heldback/.test(l)).length === 4);
    stored('2 look-alike paths that are not under tests/heldback/', fx, store(fx), SET_X);
  });
  withFixture('h2-develop', (fx) => {
    must(fx.target, ['remote', 'set-head', 'origin', 'trunk']);
    must(fx.elsewhere, ['push', '--quiet', 'origin', 'trunk:refs/heads/main', 'trunk:refs/heads/master']);
    must(fx.elsewhere, ['checkout', '--quiet', '-b', 'develop']);
    put(fx.elsewhere, 'tests/heldback/other/t.js');
    must(fx.elsewhere, ['add', '-A']);
    must(fx.elsewhere, ['commit', '--quiet', '-m', 'fixture: tracked on develop']);
    must(fx.elsewhere, ['push', '--quiet', 'origin', 'develop']);
    must(fx.origin, ['symbolic-ref', 'HEAD', 'refs/heads/develop']);
    check('2 fixture: origin\'s HEAD now points to develop, which holds the file; trunk, main and master do not',
      show(fx.origin, ['symbolic-ref', 'HEAD']) === '0|refs/heads/develop\n'
      && show(fx.origin, ['ls-tree', '-r', '--name-only', 'develop', '--', 'tests/heldback']) === '0|tests/heldback/other/t.js\n'
      && ['trunk', 'main', 'master'].every((b) => show(fx.origin, ['ls-tree', '-r', '--name-only', b, '--', 'tests/heldback']) === '0|'));
    check('2 fixture: the target has never heard of develop, and its stored idea of origin\'s HEAD is still trunk',
      refSha(fx.target, 'refs/remotes/origin/develop') === '' && show(fx.target, ['symbolic-ref', 'refs/remotes/origin/HEAD']) === '0|refs/remotes/origin/trunk\n');
    const w = watch(fx);
    refused('2 on origin\'s default branch develop, which became the default after the clone', fx, w, store(fx), [TRACKED_MSG]);
  });
  withFixture('h2-old-default', (fx) => {
    must(fx.target, ['remote', 'set-head', 'origin', 'trunk']);
    must(fx.elsewhere, ['push', '--quiet', 'origin', 'trunk:refs/heads/develop']);
    put(fx.elsewhere, 'tests/heldback/other/t.js');
    must(fx.elsewhere, ['add', '-A']);
    must(fx.elsewhere, ['commit', '--quiet', '-m', 'fixture: tracked on trunk']);
    must(fx.elsewhere, ['push', '--quiet', 'origin', 'trunk']);
    must(fx.origin, ['symbolic-ref', 'HEAD', 'refs/heads/develop']);
    check('2 fixture: origin\'s default branch is develop without the file; trunk, no longer the default, holds it; the target\'s trunk does not',
      show(fx.origin, ['ls-tree', '-r', '--name-only', 'develop', '--', 'tests/heldback']) === '0|'
      && show(fx.origin, ['ls-tree', '-r', '--name-only', 'trunk', '--', 'tests/heldback']) === '0|tests/heldback/other/t.js\n'
      && show(fx.target, ['ls-tree', '-r', '--name-only', 'HEAD', '--', 'tests/heldback']) === '0|');
    stored('2 the file only on a branch of origin that is no longer the default', fx, store(fx), SET_X);
  });
});

// =================================================================================================
// 3 — --from inside the target's tests/acceptance
// =================================================================================================
const INSIDE_MSG = '--from is inside tests/acceptance';
section('3', () => {
  withFixture('h3-inside', (fx) => {
    const acc = path.join(fx.target, 'tests', 'acceptance');
    writeSet(path.join(acc, 'a', 'b', 'c'), SET_ONE);
    writeSet(path.join(acc, 'real'), SET_ONE);
    fs.mkdirSync(path.join(acc, 'zz'));
    const cases = [
      ['three folders below', { from: path.join(acc, 'a', 'b', 'c') }],
      ['a path with ".." that resolves below it', { from: `${acc}${path.sep}zz${path.sep}..${path.sep}real` }],
      ['a path that leaves tests/ and comes back', { from: `${fx.target}${path.sep}tests${path.sep}..${path.sep}tests${path.sep}acceptance${path.sep}real` }],
      ['the folder itself with a trailing separator', { from: `${acc}${path.sep}` }],
      ['a relative --repo and a relative --from', { repo: 'target', from: path.join('target', 'tests', 'acceptance', 'real'), cwd: fx.base }],
      ['a relative --from that climbs out of the working directory', { from: path.join('..', 'target', 'tests', 'acceptance', 'a'), cwd: fx.elsewhere }],
    ];
    for (const [what, o] of cases) {
      const w = watch(fx);
      refused(`3 ${what}`, fx, w, store(fx, o), [INSIDE_MSG]);
    }
  });
  withFixture('h3-siblings', (fx) => {
    writeSet(path.join(fx.target, 'tests', 'acceptance', 'real'), SET_ONE);
    const sib = [
      ['sib-1', path.join(fx.target, 'tests', 'acceptance-old', 'x'), '<target>/tests/acceptance-old/x'],
      ['sib-2', path.join(fx.target, 'tests', 'acceptancex'), '<target>/tests/acceptancex'],
      ['sib-3', path.join(fx.target, 'other', 'tests', 'acceptance', 'x'), '<target>/other/tests/acceptance/x'],
    ];
    for (const [id, dir, shown] of sib) {
      writeSet(dir, SET_ONE);
      stored(`3 ${shown} is not the target's tests/acceptance folder`, fx, store(fx, { id, from: dir }), SET_ONE, id);
    }
  });
});

// =================================================================================================
// 4 — reachability, checked after storing
// =================================================================================================
function exposed(what, fx, r, wantOrigin, wantLocal, bt) {
  const err = lines(r.stderr);
  check(`4 ${what}: exits 1`, r.status === 1, `exit ${r.status}; standard error: ${r.stderr}`);
  check(`4 ${what}: standard output has no line starting "stored:"`, !hasStoredLine(r.stdout));
  for (const n of wantOrigin) check(`4 ${what}: "exposed: origin ${n}" is one whole line of standard error, once`, err.filter((l) => l === `exposed: origin ${n}`).length === 1, r.stderr);
  for (const n of wantLocal) check(`4 ${what}: "exposed: local ${n}" is one whole line of standard error, once`, err.filter((l) => l === `exposed: local ${n}`).length === 1, r.stderr);
  check(`4 ${what}: exactly ${wantOrigin.length} line(s) start "exposed: origin"`, err.filter((l) => /^exposed: origin/.test(l)).length === wantOrigin.length, r.stderr);
  check(`4 ${what}: no line of standard error contains ^{}`, r.status !== null && !err.some((l) => l.includes('^{}')));
  check(`4 ${what}: the stored ref is left in place at the computed SHA on both sides`, refSha(fx.target, REF) === X && refSha(fx.origin, REF) === X);
  check(`4 ${what}: no branch and no tag of the target was created or moved`, branchesAndTags(fx.target) === bt && /^0\|/.test(bt));
}
section('4', () => {
  withFixture('h4-origin-four', (fx) => {
    const planted = plantCommit(fx.elsewhere, SET_X);
    const child = plantCommit(fx.elsewhere, SET_X, [planted]);
    const grand = plantCommit(fx.elsewhere, SET_Y, [child]);
    const merge = plantCommit(fx.elsewhere, SET_ONE, [refSha(fx.elsewhere, 'HEAD'), planted]);
    must(fx.elsewhere, ['push', '--quiet', 'origin', `${planted}:refs/heads/leak-b`, `${planted}:refs/tags/v-leak`, `${grand}:refs/heads/far/desc`, `${merge}:refs/heads/merged`]);
    must(fx.elsewhere, ['push', '--quiet', 'origin', 'trunk:refs/heads/clean-1', 'trunk:refs/tags/clean-tag']);
    check('4 fixture: origin holds four offending refs and three clean ones; the target knows none of the commits',
      planted === X && refSha(fx.origin, 'refs/heads/far/desc~2') === X && refSha(fx.origin, 'refs/heads/merged^2') === X
      && refSha(fx.origin, 'refs/tags/v-leak') === X && git(fx.target, ['cat-file', '-e', X]).status !== 0);
    const bt = branchesAndTags(fx.target);
    const keep = untouched(fx.target);
    const r = store(fx);
    exposed('four offending refs on origin', fx, r, ['refs/heads/leak-b', 'refs/tags/v-leak', 'refs/heads/far/desc', 'refs/heads/merged'], [], bt);
    check('4 four offending refs on origin: the check left HEAD, the branches, the tags, the index and the working tree of the target alone', untouched(fx.target) === keep);
  });
  withFixture('h4-local-three', (fx) => {
    const planted = plantCommit(fx.target, SET_X);
    const child = plantCommit(fx.target, SET_Y, [planted]);
    must(fx.target, ['tag', '-a', '-m', 'fixture: annotated', 'ann', planted]);
    must(fx.target, ['update-ref', 'refs/heads/kid', child]);
    must(fx.target, ['update-ref', 'refs/remotes/origin/ghost', planted]);
    check('4 fixture: the target has an annotated tag on X, a branch at a child of X and a stale remote-tracking ref at X; origin has none',
      planted === X && show(fx.target, ['cat-file', '-t', 'refs/tags/ann']) === '0|tag\n' && refSha(fx.target, 'refs/heads/kid^') === X
      && refSha(fx.origin, 'refs/heads/ghost') === '' && refSha(fx.origin, 'refs/tags/ann') === '');
    const bt = branchesAndTags(fx.target);
    const r = store(fx);
    exposed('three offending refs in the target', fx, r, [], ['refs/tags/ann', 'refs/heads/kid', 'refs/remotes/origin/ghost'], bt);
    check('4 three offending refs in the target: exactly three lines start "exposed:"', exposedLines(r).length === 3, r.stderr);
  });
  withFixture('h4-other-namespaces', (fx) => {
    const planted = plantCommit(fx.target, SET_X);
    for (const n of ['refs/notes/keep', 'refs/custom/x', 'refs/pipeline/copy']) must(fx.target, ['update-ref', n, planted]);
    const p2 = plantCommit(fx.elsewhere, SET_X);
    must(fx.elsewhere, ['push', '--quiet', 'origin', `${p2}:refs/pull/1/head`, `${p2}:refs/pipeline/copy`, `${p2}:refs/changes/01/1/1`]);
    check('4 fixture: both sides hold X under refs that are not branches, tags or remote-tracking refs',
      planted === X && refSha(fx.origin, 'refs/pull/1/head') === X && refSha(fx.target, 'refs/custom/x') === X);
    stored('4 refs outside refs/heads/, refs/tags/ and refs/remotes/ do not expose the commit', fx, store(fx), SET_X);
  });
  withFixture('h4-replace-exposed', (fx) => {
    const first = store(fx);
    check('4 fixture: the first store exits 0', first.status === 0 && refSha(fx.origin, REF) === X);
    must(fx.target, ['push', '--quiet', 'origin', `${X}:refs/heads/old-leak`]);
    check('4 fixture: origin now has the branch old-leak at the first commit', refSha(fx.origin, 'refs/heads/old-leak') === X);
    const dirY = writeSet(path.join(fx.base, 'heldY'), SET_Y);
    stored('4 --replace with a new set, while a branch exposes only the commit being replaced', fx, store(fx, { from: dirY, extra: ['--replace'] }), SET_Y);
  });
});

// =================================================================================================
// 5 — could not run
// =================================================================================================
section('5', () => {
  const argCases = [
    ['h5-nosub', 'the options with no sub-command in front', (fx) => ['--repo', fx.target, '--issue', ISSUE, '--from', fx.dir]],
    ['h5-case', 'the sub-command Store', (fx) => ['Store', '--repo', fx.target, '--issue', ISSUE, '--from', fx.dir]],
    ['h5-short', 'store with the extra option -f', (fx) => ['store', '--repo', fx.target, '--issue', ISSUE, '--from', fx.dir, '-f']],
    ['h5-force', 'store with the extra option --force', (fx) => ['store', '--repo', fx.target, '--issue', ISSUE, '--from', fx.dir, '--force']],
    ['h5-fromnoval', 'store --repo <target> --issue <id> --from (no value)', (fx) => ['store', '--repo', fx.target, '--issue', ISSUE, '--from']],
    ['h5-onlyreplace', 'store --replace and nothing else', () => ['store', '--replace']],
  ];
  for (const [name, what, argv] of argCases) {
    withFixture(name, (fx) => {
      const w = watch(fx);
      couldNotRun(`5 ${what}`, fx, w, runTool(argv(fx), fx.elsewhere));
    });
  }
  withFixture('h5-two-faults', (fx) => {
    const acc = path.join(fx.target, 'tests', 'acceptance');
    writeSet(path.join(acc, 'real'), SET_ONE);
    fs.mkdirSync(path.join(acc, 'emptydir'));
    let w = watch(fx);
    couldNotRun('5 an unsafe id AND --from inside tests/acceptance (exit 2, not 1)', fx, w, store(fx, { id: 'Zeta-1', from: path.join(acc, 'real') }));
    w = watch(fx);
    couldNotRun('5 an empty --from folder that is also inside tests/acceptance (exit 2, not 1)', fx, w, store(fx, { from: path.join(acc, 'emptydir') }));
    w = watch(fx);
    couldNotRun('5 a --from path that does not exist, under tests/acceptance (exit 2, not 1)', fx, w, store(fx, { from: path.join(acc, 'missing') }));
    put(fx.target, 'tests/heldback/readme.md');
    must(fx.target, ['add', 'tests/heldback/readme.md']);
    w = watch(fx);
    couldNotRun('5 tests/heldback/ is tracked AND --bogus was given (exit 2, not 1)', fx, w, store(fx, { extra: ['--bogus'] }));
  });
  withFixture('h5-exists-missing', (fx) => {
    const first = store(fx);
    check('5 fixture: the first store exits 0', first.status === 0 && refSha(fx.origin, REF) === X);
    let w = watch(fx);
    couldNotRun('5 the ref exists AND --from does not exist (exit 2, not 1)', fx, w, store(fx, { from: path.join(fx.base, 'nowhere') }));
    w = watch(fx);
    couldNotRun('5 an unsafe id with --replace (exit 2)', fx, w, store(fx, { id: 'a..b', extra: ['--replace'] }));
    must(fx.target, ['update-ref', `${PREFIX}Zeta-1`, 'HEAD']);
    must(fx.target, ['push', '--quiet', 'origin', `HEAD:${PREFIX}Zeta-1`]);
    w = watch(fx);
    couldNotRun('5 an unsafe id whose ref already exists on both sides (exit 2, not 1)', fx, w, store(fx, { id: 'Zeta-1' }));
  });
  withFixture('h5-hollow-deep', (fx) => {
    const hollow = path.join(fx.base, 'hollow');
    fs.mkdirSync(path.join(hollow, 'a', 'b', 'c', 'd'), { recursive: true });
    fs.mkdirSync(path.join(hollow, 'e', 'f'), { recursive: true });
    const w = watch(fx);
    couldNotRun('5 --from holds only empty folders four levels deep', fx, w, store(fx, { from: hollow }));
  });
  if (process.platform === 'win32') {
    console.log('NOTE - the symbolic-link cases are skipped on Windows; they run on Linux');
  } else {
    withFixture('h5-links', (fx) => {
      const mk = (name, files) => writeSet(path.join(fx.base, name), files);
      const d1 = mk('l1', SET_X);
      fs.symlinkSync(path.join(fx.base, 'no-such-file'), path.join(d1, 'dangling.js'));
      let w = watch(fx);
      let r = store(fx, { from: d1 });
      couldNotRun('5 a symbolic link that points at nothing', fx, w, r);
      check('5 a symbolic link that points at nothing: standard error contains "dangling.js"', r.stderr.includes('dangling.js'), r.stderr);

      const d2 = mk('l2', SET_X);
      fs.mkdirSync(path.join(d2, 'a', 'b', 'c'), { recursive: true });
      fs.writeFileSync(path.join(d2, 'a', 'b', 'real.js'), 'real\n');
      fs.symlinkSync(path.join(fx.base, 'held', 'x.js'), path.join(d2, 'a', 'b', 'c', 'l.js'));
      w = watch(fx);
      r = store(fx, { from: d2 });
      couldNotRun('5 a symbolic link three folders down, to a file outside <dir>', fx, w, r);
      check('5 a symbolic link three folders down: standard error contains "a/b/c/l.js"', r.stderr.includes('a/b/c/l.js'), r.stderr);

      const d3 = mk('l3', SET_X);
      fs.symlinkSync('.', path.join(d3, 'loop'));
      w = watch(fx);
      r = store(fx, { from: d3 });
      couldNotRun('5 a symbolic link to its own folder (a loop)', fx, w, r);
      check('5 a loop: standard error contains "loop"', r.stderr.includes('loop'), r.stderr);

      const first = store(fx);
      check('5 fixture: a store of the plain set exits 0', first.status === 0);
      w = watch(fx);
      couldNotRun('5 the ref exists AND <dir> holds a symbolic link (exit 2, not 1)', fx, w, store(fx, { from: d1 }));
    });
  }
  withFixture('h5-gone-beside-main', (fx) => {
    must(fx.target, ['push', '--quiet', 'origin', 'trunk:refs/heads/main', 'trunk:refs/heads/master']);
    must(fx.origin, ['symbolic-ref', 'HEAD', 'refs/heads/gone']);
    check('5 fixture: origin\'s HEAD names a branch it does not hold, while it holds trunk, main and master',
      show(fx.origin, ['symbolic-ref', 'HEAD']) === '0|refs/heads/gone\n' && refSha(fx.origin, 'refs/heads/main') !== '');
    const w = watch(fx);
    couldNotRun('5 origin\'s HEAD names no branch it holds, though main and master exist', fx, w, store(fx));
  });
});

// =================================================================================================
// 6 — the plain store, from a detached HEAD with local changes
// =================================================================================================
section('6', () => {
  withFixture('h6-detached', (fx) => {
    put(fx.target, 'staged.txt', 'staged\n');
    must(fx.target, ['add', 'staged.txt']);
    put(fx.target, 'README.md', '# changed, not staged\n');
    put(fx.target, 'untracked/note.txt', 'untracked\n');
    must(fx.target, ['checkout', '--quiet', '--detach']);
    const plain = path.join(fx.base, 'plain');
    fs.mkdirSync(plain);
    check('6 fixture: the target has a detached HEAD, and the working directory is no repository',
      git(fx.target, ['symbolic-ref', '-q', 'HEAD']).status !== 0 && git(plain, ['rev-parse', '--git-dir']).status !== 0);
    const dir = writeSet(path.join(fx.base, 'held3'), SET_YZ);
    const keep = untouched(fx.target);
    stored('6 a plain store into a target with a detached HEAD', fx, store(fx, { from: dir, cwd: plain }), SET_YZ);
    check('6 the store left HEAD, the branches, the tags, the index and the working tree of the target alone', untouched(fx.target) === keep);
    check('6 tests/heldback does not exist in the target\'s working tree', !fs.existsSync(path.join(fx.target, 'tests', 'heldback')));
  });
});

try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ }
console.log(failed ? `FAILED: ${failed} of ${count} check(s)` : `ALL ${count} CHECKS PASSED`);
process.exit(failed ? 1 : 0);
