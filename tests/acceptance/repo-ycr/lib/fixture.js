// Shared fixture for the acceptance tests of runner/comments.js (not a test itself: the
// verifier runs only the *.js files directly in this folder).
//
// Every repository here is BARE and built with git plumbing (hash-object, mktree,
// commit-tree), never through a working tree. That is what lets a fixture hold exact bytes
// (a carriage return, a NUL) and path names a Windows folder could not, and it means nothing
// depends on how the machine running the test checks files out.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

// Isolate from whatever launched this (an outer task container sets these).
for (const k of Object.keys(process.env)) {
  if (/^(GIT_|PIPELINE_)/i.test(k) || /^(RUN_DIR|NODE_TEST_CONTEXT)$/i.test(k)) delete process.env[k];
}
const ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'accept-comments-')));
const home = path.join(tmp, 'home');
fs.mkdirSync(home);
const globalCfg = path.join(tmp, 'gitconfig');
fs.writeFileSync(globalCfg, '[init]\n\tdefaultBranch = main\n');
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.GIT_CONFIG_GLOBAL = globalCfg;
const IDENT = {
  GIT_AUTHOR_NAME: 'fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid', GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z',
  GIT_COMMITTER_NAME: 'fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid', GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z',
};

const state = { failed: 0, count: 0 };
function check(name, cond, detail) {
  state.count += 1;
  console.log(`${cond ? 'ok' : 'FAIL'} - ${name}`);
  if (!cond) {
    state.failed += 1;
    if (detail !== undefined) console.log(`  # ${detail}`);
  }
}
function show(v) {
  let s;
  try { s = JSON.stringify(v); } catch { s = undefined; }
  s = s === undefined ? String(v) : s;
  return s.length > 700 ? `${s.slice(0, 700)}...` : s;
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

function git(dir, args, input) {
  const r = spawnSync('git', args, { cwd: dir, input, env: { ...process.env, ...IDENT }, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`fixture: git ${args.join(' ')} failed: ${String(r.stderr || '').trim()}`);
  return String(r.stdout || '').trim();
}

let seq = 0;
function bareRepo() {
  seq += 1;
  const dir = path.join(tmp, `r${seq}.git`);
  git(tmp, ['init', '--quiet', '--bare', '-b', 'main', dir]);
  return dir;
}
// files: { 'a/b.js': 'text' | Buffer | { link: 'target' } | { exec: 'text' } | { gitlink: '<40 hex>' } }.
// Returns the tree's id.
function treeOf(dir, files) {
  const top = new Map();
  for (const [p, v] of Object.entries(files)) {
    const parts = p.split('/');
    let at = top;
    for (const part of parts.slice(0, -1)) {
      if (!at.has(part)) at.set(part, new Map());
      at = at.get(part);
    }
    at.set(parts[parts.length - 1], v);
  }
  const write = (m) => {
    const rows = [];
    for (const [name, v] of m) {
      if (v instanceof Map) rows.push(`040000 tree ${write(v)}\t${name}`);
      else if (v && typeof v === 'object' && !Buffer.isBuffer(v) && v.gitlink) rows.push(`160000 commit ${v.gitlink}\t${name}`);
      else if (v && typeof v === 'object' && !Buffer.isBuffer(v) && v.exec !== undefined) rows.push(`100755 blob ${git(dir, ['hash-object', '-w', '--stdin'], Buffer.from(v.exec))}\t${name}`);
      else if (v && typeof v === 'object' && !Buffer.isBuffer(v)) rows.push(`120000 blob ${git(dir, ['hash-object', '-w', '--stdin'], Buffer.from(v.link))}\t${name}`);
      else rows.push(`100644 blob ${git(dir, ['hash-object', '-w', '--stdin'], Buffer.isBuffer(v) ? v : Buffer.from(v))}\t${name}`);
    }
    return git(dir, ['mktree', '-z', '--missing'], Buffer.from(rows.map((r) => `${r}\0`).join('')));
  };
  return write(top);
}
// A fork-point commit and a tip commit on top of it, HEAD at the tip. Returns { dir, fork, tip }.
function pair(forkFiles, tipFiles) {
  const dir = bareRepo();
  const fork = git(dir, ['commit-tree', treeOf(dir, forkFiles), '-m', 'fork point']);
  const tip = git(dir, ['commit-tree', treeOf(dir, tipFiles), '-p', fork, '-m', 'tip']);
  git(dir, ['update-ref', 'HEAD', tip]);
  return { dir, fork, tip };
}
const L = (...lines) => `${lines.join('\n')}\n`;

let mod = null;
let loadError = '';
try { mod = require(path.join(ROOT, 'runner', 'comments.js')); } catch (e) { loadError = (e && e.message) || 'threw'; }
const removedComments = mod && mod.removedComments;
// Calls the function and never lets a throw escape: a throw is itself a finding.
function call(arg, none) {
  if (typeof removedComments !== 'function') return { threw: `runner/comments.js exports no removedComments function (${loadError || 'loaded'})` };
  try { return { value: none ? removedComments() : removedComments(arg) }; } catch (e) { return { threw: (e && e.message) || 'threw' }; }
}
function expectResult(name, repo, expected) {
  const got = call({ dir: repo.dir, forkPoint: repo.fork });
  check(name, !got.threw && deepEqual(got.value, expected), got.threw ? `threw: ${got.threw}` : `got ${show(got.value)} want ${show(expected)}`);
}
const found = (count, files) => ({ ok: true, count, files });
const NONE = found(0, []);

function finish() {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ }
  console.log(`# ${state.count} checks`);
  process.exit(state.failed ? 1 : 0);
}

module.exports = { ROOT, tmp, check, show, deepEqual, git, bareRepo, treeOf, pair, L, call, expectResult, found, NONE, finish, removedComments: () => removedComments, loadError: () => loadError };
