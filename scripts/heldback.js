#!/usr/bin/env node
// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Held-back test sets — the planning-time half (DESIGN.md §3.1 "Held-back tests",
// change-log row `held-back-tests`).
//
//   node scripts/heldback.js store --repo <target> --issue <id> --from <dir>
//
// It takes a folder of tests the coding agent must never see, stores them in the target as one
// parentless commit whose tree holds `tests/heldback/<id>/...` and nothing else, and publishes
// that commit to `origin` under `refs/pipeline/heldback/<id>`. runner/heldback.js is the other
// half: it fetches that ref by name and runs the set against the branch a container produced.
//
// Three properties the implementation is shaped around, each the reason for an otherwise odd
// choice:
//
//   * **The bytes are the bytes.** The set is hashed with `git hash-object --stdin`, which reads
//     the content as given and applies no attribute-driven filter, and the trees are assembled
//     with `git mktree`. Nothing is ever written to the index or checked out, so neither the
//     target's `core.autocrlf` nor a committed `.gitattributes` can rewrite a line ending on the
//     way in — a held-back test that arrived converted would fail a branch that is correct.
//   * **The identity is the target's, never the caller's.** `GIT_AUTHOR_NAME` and its three
//     siblings are deliberately overridden for the one `commit-tree` call rather than inherited,
//     so whatever shell or runner invoked this tool cannot sign its name to a planning artefact.
//     `GIT_AUTHOR_DATE` and `GIT_COMMITTER_DATE` are honoured, which is what lets a test compute
//     the commit's SHA beforehand from the bytes, the paths and the id alone.
//   * **Both sides end with the same SHA, or neither does.** `origin` is written first and the
//     target's own ref only after that push is known to have succeeded, so a rejected push
//     leaves the ref on neither side rather than leaving the target claiming a set no one else
//     can fetch.
//
// Node built-in modules and the `git` command line only.
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

// The one namespace a held-back set is ever published under. runner/heldback.js compares a
// listed ref name against this prefix plus the id with `===`, never a prefix or pattern match.
const REF_PREFIX = 'refs/pipeline/heldback/';

// The directory a stored set occupies inside the commit's tree, and nothing else does.
const TREE_ROOT = 'tests/heldback';

// The identity used when the target names none. A planning artefact is the pipeline's, not any
// particular operator's, so this is a deliberate constant rather than a fallback to the host.
const PIPELINE_NAME = 'pipeline';
const PIPELINE_EMAIL = 'pipeline@localhost';

// Every git call is bounded. A `git push` to a remote that accepts the connection and then says
// nothing would otherwise park a planning session indefinitely; SIGKILL because a wedged
// process may decline SIGTERM.
const GIT_TIMEOUT_MS = 120000;
const GIT_MAX_BUFFER = 64 * 1024 * 1024;

// A safe issue id: 1 to 64 characters, lower-case alphanumeric runs joined by single `.`, `_`
// or `-` separators, and never ending in `.lock` (which git reserves for its own lock files).
// The ref name is built from the id, so this is the gate between a planning session's argument
// and a ref namespace; git's own `check-ref-format` accepts far more than this does.
const SAFE_ID = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/;
const MAX_ID_LENGTH = 64;

function isSafeIssueId(id) {
  if (typeof id !== 'string') return false;
  if (id.length < 1 || id.length > MAX_ID_LENGTH) return false;
  if (!SAFE_ID.test(id)) return false;
  if (id.endsWith('.lock')) return false;
  return true;
}

// ---- output ---------------------------------------------------------------------------------
// fs.writeSync rather than process.stdout.write: a write to a pipe is asynchronous on Windows,
// so anything still queued when the process ends is truncated, and this tool's standard output
// is compared byte for byte. EAGAIN is possible on a non-blocking pipe — retry rather than lose
// the line.
function writeFd(fd, text) {
  const buf = Buffer.from(text, 'utf8');
  let off = 0;
  while (off < buf.length) {
    try {
      off += fs.writeSync(fd, buf, off, buf.length - off);
    } catch (e) {
      if (e && (e.code === 'EAGAIN' || e.code === 'EINTR')) continue;
      throw e;
    }
  }
}
const out = (text) => writeFd(1, text);
const err = (text) => writeFd(2, text);

// Every exit other than 0 writes at least one line to standard error, so a caller never has to
// infer a reason from an empty stream.
function fail(message) {
  err(`heldback: ${message}\n`);
  return 2;
}

// ---- git ---------------------------------------------------------------------------------
// The child's environment keeps the caller's git *configuration* (GIT_CONFIG_GLOBAL and friends
// select which config a planning session meant to read) but never its repository redirections:
// an inherited GIT_DIR or GIT_INDEX_FILE would quietly aim `-C <target>` somewhere else, which
// is the one way this tool could write to a repository nobody named.
const GIT_REDIRECTIONS = [
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_COMMON_DIR', 'GIT_NAMESPACE',
];

function gitEnv(extra) {
  const env = { ...process.env };
  for (const k of GIT_REDIRECTIONS) delete env[k];
  return extra ? { ...env, ...extra } : env;
}

// `input` may be a Buffer (file bytes) or a string; stdout comes back as a Buffer so a blob's
// bytes are never reinterpreted through an encoding.
function git(args, opts = {}) {
  const r = spawnSync('git', args, {
    timeout: GIT_TIMEOUT_MS,
    killSignal: 'SIGKILL',
    maxBuffer: GIT_MAX_BUFFER,
    env: gitEnv(opts.env),
    input: opts.input,
  });
  const stdout = r.stdout ? r.stdout.toString('utf8') : '';
  const stderr = r.stderr ? r.stderr.toString('utf8') : '';
  // A spawn that never started, or one killed at the bound, carries a null status: report it as
  // a failure rather than letting an empty stdout read as a successful empty answer.
  if (r.error || r.status === null) {
    const why = r.error && r.error.code === 'ETIMEDOUT'
      ? `gave no answer within ${GIT_TIMEOUT_MS}ms`
      : `could not be run (${(r.error && r.error.message) || `signal ${r.signal}`})`;
    return { ok: false, status: null, stdout, stderr, why: `git ${args.join(' ')} ${why}` };
  }
  return {
    ok: r.status === 0,
    status: r.status,
    stdout,
    stderr,
    why: `git ${args.join(' ')} exited ${r.status}${stderr.trim() ? `: ${stderr.trim()}` : ''}`,
  };
}

// ---- the file set ------------------------------------------------------------------------
// Relative paths are joined with a literal `/` and never with path.sep, so a tree path is a
// forward-slash path on every host; `toTreePath` states the same rule for anything that reaches
// it by another route. A directory holding no file at any depth contributes no entry, so it
// simply disappears — git has no way to represent an empty directory in a tree anyway.
const toTreePath = (p) => p.split(path.sep).join('/').replace(/\\/g, '/');

function scanFiles(dir) {
  const files = [];
  let symlink = null;
  (function walk(abs, rel) {
    const entries = fs.readdirSync(abs, { withFileTypes: true });
    for (const entry of entries) {
      const childAbs = path.join(abs, entry.name);
      const childRel = rel === '' ? entry.name : rel + '/' + entry.name;
      if (entry.isSymbolicLink()) {
        if (symlink === null) symlink = toTreePath(childRel);
      } else if (entry.isDirectory()) {
        walk(childAbs, childRel);
      } else if (entry.isFile()) {
        files.push({ rel: toTreePath(childRel), abs: childAbs });
      }
    }
  }(dir, ''));
  return { files: files, symlink: symlink };
}

// ---- the commit -----------------------------------------------------------------------------
// A nested Map of name -> blob id (a file) or Map (a folder), which is the shape `mktree` wants
// one level at a time.
function treeNodes(files, issueId) {
  const root = new Map();
  for (const file of files) {
    const parts = [...TREE_ROOT.split('/'), issueId, ...file.rel.split('/')];
    let node = root;
    for (const part of parts.slice(0, -1)) {
      if (!node.has(part)) node.set(part, new Map());
      node = node.get(part);
    }
    node.set(parts[parts.length - 1], file.id);
  }
  return root;
}

const NUL = String.fromCharCode(0);

// Writes one tree object per folder, deepest first, and returns the root tree's id. Entries are
// sorted here as well as by `mktree`, so the tree does not depend on git's input handling; `-z`
// keeps a name carrying any byte but NUL from being read as two records.
function writeTree(repo, node) {
  const entries = [];
  for (const [name, value] of node) {
    if (value instanceof Map) {
      const sub = writeTree(repo, value);
      if (!sub.ok) return sub;
      entries.push({ mode: '040000', type: 'tree', id: sub.id, name });
    } else {
      // Mode 100644 for every file, the executable ones included: a held-back set is read by the
      // verifier, never executed from the tree, and a mode that varied with the planning host's
      // filesystem would change the commit's SHA for a reason that has nothing to do with it.
      entries.push({ mode: '100644', type: 'blob', id: value, name });
    }
  }
  entries.sort((a, b) => Buffer.compare(Buffer.from(a.name, 'utf8'), Buffer.from(b.name, 'utf8')));
  const input = entries.map((e) => `${e.mode} ${e.type} ${e.id}\t${e.name}${NUL}`).join('');
  const r = git(['-C', repo, 'mktree', '-z'], { input });
  if (!r.ok) return { ok: false, why: r.why };
  const id = r.stdout.trim();
  if (!/^[0-9a-f]{40}$/.test(id)) return { ok: false, why: `git mktree answered ${JSON.stringify(id)}, not a tree id` };
  return { ok: true, id };
}

// The target's `user.name` and `user.email` as `git config` reports them there — both set, or
// neither is used. `--get` reports a configured value only; it never falls back to the host's
// guessed identity the way `git commit` would.
function targetIdentity(repo) {
  const name = git(['-C', repo, 'config', '--get', 'user.name']);
  const email = git(['-C', repo, 'config', '--get', 'user.email']);
  const n = name.ok ? name.stdout.replace(/\r?\n$/, '').trim() : '';
  const e = email.ok ? email.stdout.replace(/\r?\n$/, '').trim() : '';
  if (n !== '' && e !== '') return { name: n, email: e };
  return { name: PIPELINE_NAME, email: PIPELINE_EMAIL };
}

function writeCommit(repo, treeId, issueId, identity) {
  // The four identity variables are set, not merely left alone: whatever launched this tool may
  // carry its own, and a planning artefact must not be signed with them. The two date variables
  // are inherited on purpose.
  const r = git(['-C', repo, '-c', 'commit.gpgsign=false', 'commit-tree', treeId], {
    input: `Held-back tests for ${issueId}\n`,
    env: {
      GIT_AUTHOR_NAME: identity.name,
      GIT_AUTHOR_EMAIL: identity.email,
      GIT_COMMITTER_NAME: identity.name,
      GIT_COMMITTER_EMAIL: identity.email,
    },
  });
  if (!r.ok) return { ok: false, why: r.why };
  const id = r.stdout.trim();
  if (!/^[0-9a-f]{40}$/.test(id)) return { ok: false, why: `git commit-tree answered ${JSON.stringify(id)}, not a commit id` };
  return { ok: true, id };
}

// ---- store ------------------------------------------------------------------------------
function store(opts) {
  const { repo, issueId, from } = opts;
  const replace = opts.replace === true;

  if (!isSafeIssueId(issueId)) {
    return fail('could not run: ' + JSON.stringify(issueId) + ' is not a safe issue id '
      + '(1 to 64 characters, lower-case alphanumeric runs joined by single . _ or - separators, '
      + 'and not ending in .lock)');
  }

  const repoDir = path.resolve(repo);
  const fromDir = path.resolve(from);
  const ref = REF_PREFIX + issueId;

  // ---- could not run: the target and origin ---------------------------------------------
  const isRepo = git(['-C', repoDir, 'rev-parse', '--git-dir']);
  if (!isRepo.ok) return fail('could not run: ' + repoDir + ' is not a git repository (' + isRepo.why + ')');

  const urlRes = git(['-C', repoDir, 'config', '--get', 'remote.origin.url']);
  if (!urlRes.ok || urlRes.stdout.trim() === '') {
    return fail('could not run: ' + repoDir + ' has no origin remote (' + urlRes.why + ')');
  }
  const originUrl = urlRes.stdout.trim();

  const isHttp = /^[a-zA-Z][a-zA-Z0-9+.\-]*:\/\//.test(originUrl);
  const isSsh = originUrl.startsWith('git@') || originUrl.startsWith('ssh://');
  if (!isHttp && !isSsh) {
    if (!fs.existsSync(originUrl)) return fail('could not run: origin path does not exist (' + originUrl + ')');
  }

  const sym = git(['-C', repoDir, 'ls-remote', '--symref', 'origin', 'HEAD']);
  if (!sym.ok) return fail('could not run: could not read origin HEAD (' + sym.why + ')');
  let defaultBranch = null;
  for (const line of sym.stdout.split(/\r?\n/)) {
    const m = /^ref:\s*(\S+)\s+HEAD\s*$/.exec(line.trim());
    if (m) { defaultBranch = m[1]; break; }
  }
  if (!defaultBranch || defaultBranch.indexOf('refs/heads/') !== 0) {
    return fail('could not run: origin HEAD names no branch');
  }
  const hasBranch = git(['-C', repoDir, 'ls-remote', 'origin', defaultBranch]);
  if (!hasBranch.ok || hasBranch.stdout.trim() === '') {
    return fail('could not run: origin does not hold ' + defaultBranch);
  }

  // ---- could not run: --from ------------------------------------------------------------
  let stat;
  try { stat = fs.statSync(fromDir); }
  catch (e) { return fail('could not run: cannot read ' + fromDir + ' (' + (e && e.message) + ')'); }
  if (!stat.isDirectory()) return fail('could not run: ' + fromDir + ' is not a folder');

  const scan = scanFiles(fromDir);
  if (scan.symlink) return fail('could not run: ' + fromDir + ' contains a symbolic link at ' + scan.symlink);
  const files = scan.files;
  if (files.length === 0) return fail('could not run: ' + fromDir + ' is empty');

  // ---- refusals decided before storing ---------------------------------------------------
  // 1. ref already exists
  const targetHas = git(['-C', repoDir, 'rev-parse', '--verify', '--quiet', ref]).ok;
  const originLs = git(['-C', repoDir, 'ls-remote', 'origin', ref]);
  const originHas = originLs.ok && originLs.stdout.trim() !== '';

  if (!replace && (targetHas || originHas)) {
    const parts = [];
    if (targetHas) parts.push('exists on local');
    if (originHas) parts.push('exists on origin');
    return refuse('refused: ' + ref + ' ' + parts.join(' and '));
  }

  // 2. tracked under tests/heldback/
  let tracked = false;
  const rHead = git(['-C', repoDir, 'ls-tree', '-r', '--name-only', 'HEAD', '--', 'tests/heldback']);
  if (rHead.ok && rHead.stdout.trim() !== '') tracked = true;
  if (!tracked) {
    const rStaged = git(['-C', repoDir, 'ls-files', '--', 'tests/heldback']);
    if (rStaged.ok && rStaged.stdout.trim() !== '') tracked = true;
  }
  if (!tracked) {
    const branchShort = defaultBranch.replace(/^refs\/heads\//, '');
    git(['-C', repoDir, 'fetch', '--quiet', '--no-tags', 'origin', branchShort]);
    const rOrigin = git(['-C', repoDir, 'ls-tree', '-r', '--name-only', 'FETCH_HEAD', '--', 'tests/heldback']);
    if (rOrigin.ok && rOrigin.stdout.trim() !== '') tracked = true;
  }
  if (tracked) return refuse('refused: tests/heldback/ is tracked');

  // 3. --from inside tests/acceptance
  const acceptDir = path.resolve(repoDir, 'tests', 'acceptance');
  if (fromDir === acceptDir || fromDir.indexOf(acceptDir + path.sep) === 0) {
    return refuse('refused: --from is inside tests/acceptance');
  }

  // ---- store itself (H6) -----------------------------------------------------------------
  for (const file of files) {
    let bytes;
    try { bytes = fs.readFileSync(file.abs); }
    catch (e) { return fail('could not run: cannot read ' + file.abs + ' (' + (e && e.message) + ')'); }
    const r = git(['-C', repoDir, 'hash-object', '-w', '--stdin', '--no-filters'], { input: bytes });
    if (!r.ok) return fail('could not store ' + file.rel + ': ' + r.why);
    const id = r.stdout.trim();
    if (!/^[0-9a-f]{40}$/.test(id)) return fail('could not store ' + file.rel + ': git hash-object answered ' + JSON.stringify(id));
    file.id = id;
  }

  const tree = writeTree(repoDir, treeNodes(files, issueId));
  if (!tree.ok) return fail('could not assemble the tree: ' + tree.why);

  const commit = writeCommit(repoDir, tree.id, issueId, targetIdentity(repoDir));
  if (!commit.ok) return fail('could not create the commit: ' + commit.why);

  // push
  const needForce = replace && originHas;
  const pushArgs = ['push'];
  if (needForce) pushArgs.push('--force');
  pushArgs.push('origin', commit.id + ':' + ref);
  const push = git(['-C', repoDir].concat(pushArgs));
  if (!push.ok) {
    return fail('origin rejected the push of ' + ref + ': ' + push.why);
  }

  const update = git(['-C', repoDir, 'update-ref', ref, commit.id]);
  if (!update.ok) return fail('origin holds ' + ref + ' but the target own ref could not be set: ' + update.why);

  // ---- reachability check ----------------------------------------------------------------
  const exposed = checkReachability(repoDir, commit.id);
  if (exposed.length > 0) {
    for (const line of exposed) err(line + '\n');
    return 1;
  }

  const treePaths = files
    .map((f) => TREE_ROOT + '/' + issueId + '/' + f.rel)
    .sort((a, b) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')));

  out('stored: ' + ref + '\n'
    + 'commit: ' + commit.id + '\n'
    + 'files: ' + files.length + '\n'
    + treePaths.map((p) => '  ' + p + '\n').join('')
    + 'pushed: origin\n');
  return 0;
}

function checkReachability(repoDir, commitId) {
  const exposed = [];
  git(['-C', repoDir, 'fetch', '--quiet', '--no-tags', 'origin']);

  // origin refs
  const ls = git(['-C', repoDir, 'ls-remote', 'origin']);
  const peel = new Map();
  const originEntries = [];
  if (ls.ok) {
    for (const line of ls.stdout.split(/\r?\n/)) {
      if (line.trim() === '') continue;
      const idx = line.indexOf('\t');
      if (idx < 0) continue;
      const sha = line.slice(0, idx).trim();
      const name = line.slice(idx + 1).trim();
      if (!/^[0-9a-f]{40}$/.test(sha)) continue;
      if (name.indexOf('^{}') === name.length - 3 && name.length > 3) {
        peel.set(name.slice(0, name.length - 3), sha);
        continue;
      }
      if (name.indexOf('refs/heads/') !== 0 && name.indexOf('refs/tags/') !== 0) continue;
      originEntries.push({ name: name, sha: sha });
    }
  }
  for (const e of originEntries) {
    const checkSha = peel.has(e.name) ? peel.get(e.name) : e.sha;
    const mb = git(['-C', repoDir, 'merge-base', '--is-ancestor', commitId, checkSha]);
    if (mb.status === 0) exposed.push('exposed: origin ' + e.name);
  }

  // local refs
  const fr = git(['-C', repoDir, 'for-each-ref', '--format=%(refname) %(objectname) %(*objectname)', 'refs/heads', 'refs/tags', 'refs/remotes']);
  if (fr.ok) {
    for (const line of fr.stdout.split(/\r?\n/)) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 2) continue;
      const name = parts[0];
      const sha = parts[1];
      const peeled = parts.length >= 3 ? parts[2] : '';
      if (!/^[0-9a-f]{40}$/.test(sha)) continue;
      if (name.indexOf('refs/heads/') !== 0 && name.indexOf('refs/tags/') !== 0 && name.indexOf('refs/remotes/') !== 0) continue;
      const checkSha = peeled && /^[0-9a-f]{40}$/.test(peeled) ? peeled : sha;
      const mb = git(['-C', repoDir, 'merge-base', '--is-ancestor', commitId, checkSha]);
      if (mb.status === 0) exposed.push('exposed: local ' + name);
    }
  }
  return exposed;
}

function refuse(message) {
  err('heldback: ' + message + '\n');
  return 1;
}


// ---- argv ---------------------------------------------------------------------------------
const USAGE = 'usage: node scripts/heldback.js store --repo <target> --issue <id> --from <dir>';

const VALUE_OPTIONS = { '--repo': 'repo', '--issue': 'issueId', '--from': 'from' };

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--replace') {
      if (opts.replace) return { ok: false, why: '--replace was given more than once' };
      opts.replace = true;
      continue;
    }
    const key = VALUE_OPTIONS[arg];
    if (!key) return { ok: false, why: 'unknown argument ' + JSON.stringify(arg) };
    if (i + 1 >= argv.length) return { ok: false, why: arg + ' needs a value' };
    if (opts[key] !== undefined) return { ok: false, why: arg + ' was given more than once' };
    opts[key] = argv[i + 1];
    i += 1;
  }
  return { ok: true, opts };
}

function main(argv) {
  const args = Array.isArray(argv) ? argv.map(String) : [];
  const command = args[0];
  if (command !== 'store') {
    return fail(`could not run: ${command === undefined ? 'no command' : `unknown command ${JSON.stringify(command)}`}\n${USAGE}`);
  }
  const parsed = parseArgs(args.slice(1));
  if (!parsed.ok) return fail(`could not run: ${parsed.why}\n${USAGE}`);
  // --repo is required and the working directory is never used in its place: a planning session
  // is routinely run from the harness, not from the project it is planning for.
  for (const [flag, key] of Object.entries(VALUE_OPTIONS)) {
    if (parsed.opts[key] === undefined) return fail(`could not run: ${flag} is required\n${USAGE}`);
  }
  return store(parsed.opts);
}

module.exports = { main, isSafeIssueId, REF_PREFIX };

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}
