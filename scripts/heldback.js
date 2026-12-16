#!/usr/bin/env node
// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Held-back test sets — the planning-time half (DESIGN.md §3.1 "Held-back tests",
// change-log row `held-back-tests`).
//
//   node scripts/heldback.js store --repo <target> --issue <id> --from <dir> [--replace]
//
// It takes a folder of tests the coding agent must never see, stores them in the target as one
// parentless commit whose tree holds `tests/heldback/<id>/...` and nothing else, and publishes
// that commit to `origin` under `refs/pipeline/heldback/<id>`. runner/heldback.js is the other
// half: it fetches that ref by name and runs the set against the branch a container produced.
//
// It decides in four phases, in this order, and a fault in an earlier phase wins: (1) the request
// could not be run at all — exit 2; (2) the request is understood and refused before anything is
// stored — exit 1; (3) the store itself; (4) the stored commit turns out to be reachable from a
// ref somebody could check out — exit 1, with the set left in place so a human can look at it.
// Nothing in (1) or (2) creates, moves or pushes a ref on either side.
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
//   * **What `origin` holds is asked of `origin`, now.** The default branch comes from the
//     symbolic ref `origin` reports for its own `HEAD` at that moment — never from
//     `pipeline.config.json`, never from the target's remote-tracking copy, never a fixed name —
//     and the objects a check needs are fetched with `--refmap=` and `--no-tags`, so a fetch
//     brings objects and creates no branch, no tag and no remote-tracking ref in the target.
//
// Node built-in modules and the `git` command line only.
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

// The one namespace a held-back set is ever published under. runner/heldback.js compares a
// listed ref name against this prefix plus the id with `===`, never a prefix or pattern match.
const REF_PREFIX = 'refs/pipeline/heldback/';

// The directory a stored set occupies inside the commit's tree, and nothing else does. The same
// path inside the target is what must never be tracked: a held-back test that is also on a branch
// is a test the coding agent can read, which is the one thing a held-back set exists to prevent.
const TREE_ROOT = 'tests/heldback';

// The frozen suite's own folder. A set stored from inside it would be the task's visible tests
// rather than its held-back ones, and the agent would be judged twice on the same file.
const ACCEPTANCE_ROOT = 'tests/acceptance';

// The three namespaces a ref may live in, spelled once. `origin` is asked only about branches and
// tags — a held-back ref under `refs/pipeline/` is the set itself, not an exposure of it — and the
// target is asked about its remote-tracking refs as well, because `git checkout` reaches those.
const HEADS = 'refs/heads/';
const TAGS = 'refs/tags/';
const REMOTES = 'refs/remotes/';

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
// infer a reason from an empty stream. `fail` is "this request could not be run at all" (exit 2)
// and `refuse` is "the request was understood and is being refused" (exit 1); the two are kept
// apart because a planning session reads the difference — a 2 is a mistyped command, a 1 is a
// fact about the project that has to be fixed before the set can be stored.
function fail(message) {
  err(`heldback: ${message}\n`);
  return 2;
}

function refuse(message) {
  err(`heldback: ${message}\n`);
  return 1;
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

// A symbolic link anywhere below <dir> ends the walk, whatever it points to. Two reasons, and the
// weaker one is the one most people think of first: a link is not a file, so git would store the
// target's path as the blob's content and the set would read as a one-line text file. The
// stronger one is that a link reaches OUT of <dir> — `../../tests/acceptance` is a held-back set
// that is really the visible suite, and a link to an absolute path on the planning machine is a
// set that cannot be reproduced anywhere else. `isSymbolicLink` comes from the directory entry,
// which is an lstat answer, so a link to a folder is caught before it is descended into.
function collectFiles(dir) {
  const files = [];
  let link = null;
  (function walk(abs, rel) {
    if (link !== null) return;
    const entries = fs.readdirSync(abs, { withFileTypes: true });
    for (const entry of entries) {
      if (link !== null) return;
      const childAbs = path.join(abs, entry.name);
      const childRel = rel === '' ? entry.name : `${rel}/${entry.name}`;
      if (entry.isSymbolicLink()) link = toTreePath(childRel);
      else if (entry.isDirectory()) walk(childAbs, childRel);
      else if (entry.isFile()) files.push({ rel: toTreePath(childRel), abs: childAbs });
    }
  }(dir, ''));
  return { files, link };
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

// ---- what `origin` holds, asked of `origin` ------------------------------------------------
// One `ls-remote --symref` answers every question this tool asks about the remote: which branch
// its HEAD names, and what it holds under every ref. An annotated tag appears twice — once as the
// tag object and once as `<name>^{}`, the commit it peels to — and the peeled line is the useful
// one for an ancestry test, while the name without it is the only one a message ever prints.
function parseRemoteListing(text) {
  const refs = new Map();
  const peeled = new Map();
  let head = null;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (line.trim() === '') continue;
    const sym = /^ref:\s+(\S+)\s+HEAD$/.exec(line);
    if (sym) { head = sym[1]; continue; }
    const m = /^([0-9a-f]{40,64})\s+(\S+)$/.exec(line);
    if (!m) continue;
    if (m[2].endsWith('^{}')) peeled.set(m[2].slice(0, -3), m[1]);
    else refs.set(m[2], m[1]);
  }
  return { refs, peeled, head };
}

const haveObject = (repoDir, id) => git(['-C', repoDir, 'cat-file', '-e', `${id}^{object}`]).ok;

// Brings objects and nothing else. `--refmap=` drops the remote's configured fetch refspec, so no
// remote-tracking ref is created or moved, and `--no-tags` keeps an annotated tag from being
// written into the target's own `refs/tags/`: this tool answers a question about the target and
// must not change the answer while asking it. The retry without `--refmap=` is for a git too old
// to know the option — it costs a remote-tracking ref, which is still neither a branch nor a tag.
function fetchObjects(repoDir, refNames) {
  if (refNames.length === 0) return { ok: true };
  const base = ['-C', repoDir, 'fetch', '--quiet', '--no-tags'];
  const r = git([...base, '--refmap=', 'origin', ...refNames]);
  if (r.ok) return { ok: true };
  const retry = git([...base, 'origin', ...refNames]);
  return retry.ok ? { ok: true } : { ok: false, why: retry.why };
}

// true: `child` is the tip of this ref or an ancestor of it. false: it is not, or the ref does not
// name a commit at all, which no commit can be contained by. null: the object is not here, so
// nothing is known — never reported as "not exposed", because that is the answer that would let an
// exposed set through.
function containsCommit(repoDir, child, id) {
  if (!haveObject(repoDir, id)) return null;
  const r = git(['-C', repoDir, 'merge-base', '--is-ancestor', child, id]);
  if (r.status === 0) return true;
  return false;
}

// ---- the refusals decided before storing -----------------------------------------------------
// Three independent places a path under tests/heldback/ counts as tracked, and the third is the
// one that is easy to get wrong: it is origin's default branch as origin holds it NOW. The target
// may be on another branch, its own copy of origin's branches may be months out of date, and its
// committed pipeline.config.json may name a different branch entirely — none of those is consulted.
function trackedHeldBack(repoDir, listing) {
  const where = [];

  if (git(['-C', repoDir, 'rev-parse', '--verify', '--quiet', 'HEAD']).ok) {
    const committed = git(['-C', repoDir, 'ls-tree', '-r', '--name-only', '-z', 'HEAD', '--', TREE_ROOT]);
    if (!committed.ok) return { ok: false, why: committed.why };
    if (committed.stdout.replace(/\0/g, '').trim() !== '') where.push("committed on the target's current branch");
  }

  const staged = git(['-C', repoDir, 'ls-files', '-z', '--', TREE_ROOT]);
  if (!staged.ok) return { ok: false, why: staged.why };
  if (staged.stdout.replace(/\0/g, '').trim() !== '') where.push("staged in the target's index");

  const tip = listing.refs.get(listing.head);
  const fetched = haveObject(repoDir, tip) ? { ok: true } : fetchObjects(repoDir, [listing.head]);
  if (!fetched.ok) return { ok: false, why: `${listing.head} could not be fetched from origin (${fetched.why})` };
  if (!haveObject(repoDir, tip)) return { ok: false, why: `origin's ${listing.head} (${tip}) did not arrive` };
  const onDefault = git(['-C', repoDir, 'ls-tree', '-r', '--name-only', '-z', tip, '--', TREE_ROOT]);
  if (!onDefault.ok) return { ok: false, why: onDefault.why };
  if (onDefault.stdout.replace(/\0/g, '').trim() !== '') where.push(`on origin's ${listing.head} as origin holds it now`);

  return { ok: true, where };
}

// `<dir>` resolved to its real form, compared with the target's own tests/acceptance resolved the
// same way: the text of the argument decides nothing, so `--from .` from inside that folder is
// caught and a folder outside the target that merely has `tests/acceptance` in its path is not.
function realOf(p) {
  try { return fs.realpathSync.native(p); } catch { return path.resolve(p); }
}

function isAtOrBelow(child, parent) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
}

// ---- the reachability check, after storing ---------------------------------------------------
// A held-back set is safe because the only way to it is its own ref name. The moment the commit is
// also in the history of a branch or a tag, an ordinary clone or checkout carries it, and the
// coding agent can read the tests it is being judged by. Each offending ref is named once, by its
// ref name — never by the `^{}` spelling git uses for the commit inside an annotated tag.
function exposures(repoDir, commitId, listing) {
  const exposed = [];
  const unknown = [];

  const originRefs = [];
  for (const [name, id] of listing.refs) {
    if (!name.startsWith(HEADS) && !name.startsWith(TAGS)) continue;
    originRefs.push({ name, id: listing.peeled.get(name) || id });
  }
  originRefs.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  const missing = originRefs.filter((r) => !haveObject(repoDir, r.id)).map((r) => r.name);
  const fetched = fetchObjects(repoDir, missing);
  for (const r of originRefs) {
    const held = containsCommit(repoDir, commitId, r.id);
    if (held === true) exposed.push(`exposed: origin ${r.name}`);
    else if (held === null) unknown.push(`origin ${r.name} (${fetched.ok ? 'the object did not arrive' : fetched.why})`);
  }

  const local = git(['-C', repoDir, 'for-each-ref', '--format=%(refname)%09%(objectname)%09%(*objectname)',
    HEADS, TAGS, REMOTES]);
  if (!local.ok) return { ok: false, why: local.why };
  for (const raw of local.stdout.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (line.trim() === '') continue;
    const [name, objectname, peeled] = line.split('\t');
    if (!name || !objectname) continue;
    if (containsCommit(repoDir, commitId, peeled || objectname) === true) exposed.push(`exposed: local ${name}`);
  }

  return { ok: true, exposed, unknown };
}

// ---- store ------------------------------------------------------------------------------
function store(opts) {
  const { repo, issueId, from, replace } = opts;

  // ---- (1) could this request be run at all? Nothing below this block writes anything. -------
  if (!isSafeIssueId(issueId)) {
    return fail(`could not run: ${JSON.stringify(issueId)} is not a safe issue id `
      + '(1 to 64 characters, lower-case alphanumeric runs joined by single . _ or - separators, '
      + 'and not ending in .lock)');
  }

  const repoDir = path.resolve(repo);
  const fromDir = path.resolve(from);
  const ref = `${REF_PREFIX}${issueId}`;

  let files;
  try {
    const stat = fs.statSync(fromDir);
    if (!stat.isDirectory()) return fail(`could not run: ${fromDir} is not a folder`);
    const collected = collectFiles(fromDir);
    if (collected.link !== null) {
      return fail(`could not run: ${collected.link} is a symbolic link, and a held-back set is `
        + `plain files only (relative to ${fromDir})`);
    }
    files = collected.files;
  } catch (e) {
    return fail(`could not run: cannot read ${fromDir} (${e && e.message})`);
  }
  if (files.length === 0) {
    return fail(`could not run: ${fromDir} holds no file, so there is nothing to store `
      + '(a folder holding only empty folders leaves nothing in a tree)');
  }

  const isRepo = git(['-C', repoDir, 'rev-parse', '--git-dir']);
  if (!isRepo.ok) return fail(`could not run: ${repoDir} is not a git repository (${isRepo.why})`);

  const url = git(['-C', repoDir, 'remote', 'get-url', 'origin']);
  if (!url.ok) return fail(`could not run: ${repoDir} has no origin remote, so a set could not be published (${url.why})`);
  const remoteUrl = url.stdout.trim();

  const remote = git(['-C', repoDir, 'ls-remote', '--symref', 'origin']);
  if (!remote.ok) return fail(`could not run: origin (${remoteUrl}) could not be asked what it holds (${remote.why})`);
  const listing = parseRemoteListing(remote.stdout);
  if (!listing.head || !listing.refs.has(listing.head)) {
    return fail("could not run: origin's HEAD names no branch that origin holds"
      + `${listing.head ? ` (${listing.head})` : ''}, so there is no default branch to check`);
  }

  // ---- (2) the refusals, each decided before anything is stored -------------------------------
  const onLocal = git(['-C', repoDir, 'show-ref', '--verify', '--quiet', ref]).ok;
  const onOrigin = listing.refs.has(ref);
  if ((onLocal || onOrigin) && !replace) {
    const sides = [onLocal ? 'exists on local' : null, onOrigin ? 'exists on origin' : null].filter(Boolean);
    return refuse(`${ref} already ${sides.join(' and ')}; pass --replace to overwrite it`);
  }

  const tracked = trackedHeldBack(repoDir, listing);
  if (!tracked.ok) return fail(`could not run: the target could not be asked what it tracks (${tracked.why})`);
  if (tracked.where.length > 0) {
    return refuse(`${TREE_ROOT}/ is tracked (${tracked.where.join('; ')}), so a set stored now `
      + 'would be readable from a branch — remove it from the branch first');
  }

  const acceptance = path.join(realOf(repoDir), ...ACCEPTANCE_ROOT.split('/'));
  if (isAtOrBelow(realOf(fromDir), acceptance)) {
    return refuse(`--from is inside ${ACCEPTANCE_ROOT} (${realOf(fromDir)}), which is the task's `
      + 'visible suite; a held-back set is a separate folder outside the target');
  }

  // ---- (3) the store -------------------------------------------------------------------------
  // Every file is hashed as given. This writes loose objects into the target's object database
  // and nothing more: no ref points at them until the push has succeeded, and an abandoned
  // attempt leaves unreferenced objects that git's own housekeeping reclaims.
  for (const file of files) {
    let bytes;
    try {
      bytes = fs.readFileSync(file.abs);
    } catch (e) {
      return fail(`could not run: cannot read ${file.abs} (${e && e.message})`);
    }
    const r = git(['-C', repoDir, 'hash-object', '-w', '--stdin', '--no-filters'], { input: bytes });
    if (!r.ok) return fail(`could not store ${file.rel}: ${r.why}`);
    const id = r.stdout.trim();
    if (!/^[0-9a-f]{40}$/.test(id)) return fail(`could not store ${file.rel}: git hash-object answered ${JSON.stringify(id)}`);
    file.id = id;
  }

  const tree = writeTree(repoDir, treeNodes(files, issueId));
  if (!tree.ok) return fail(`could not assemble the tree: ${tree.why}`);

  const commit = writeCommit(repoDir, tree.id, issueId, targetIdentity(repoDir));
  if (!commit.ok) return fail(`could not create the commit: ${commit.why}`);

  // origin first. Pushing the commit by its id rather than through a local ref is what keeps the
  // target untouched until the remote has accepted the set. `--force` only with `--replace`: a
  // replacement commit has no parent, so every replacement is a non-fast-forward by construction
  // and nothing else about it would tell a rejected push from a refused overwrite.
  const push = git(['-C', repoDir, 'push', ...(replace ? ['--force'] : []), 'origin', `${commit.id}:${ref}`]);
  if (!push.ok) {
    return fail(`origin rejected the push of ${ref}: ${push.why}`);
  }

  const update = git(['-C', repoDir, 'update-ref', ref, commit.id]);
  if (!update.ok) return fail(`origin holds ${ref} but the target's own ref could not be set: ${update.why}`);

  // ---- (4) is the stored commit reachable from anything else? ---------------------------------
  // Asked after the store and of `origin` again, because what matters is what the two sides hold
  // now. The set stays where it is on both sides: a planning session has to be able to look at it,
  // and deleting the evidence of an exposure is the one thing that would make this check unusable.
  const now = git(['-C', repoDir, 'ls-remote', 'origin']);
  if (!now.ok) {
    return refuse(`${ref} is stored on both sides, but origin could not be asked whether the `
      + `commit is exposed (${now.why}) — treat the set as unproven`);
  }
  const seen = parseRemoteListing(now.stdout);
  const found = exposures(repoDir, commit.id, seen);
  if (!found.ok) {
    return refuse(`${ref} is stored on both sides, but the target could not be asked whether the `
      + `commit is exposed (${found.why}) — treat the set as unproven`);
  }
  if (found.exposed.length > 0 || found.unknown.length > 0) {
    err(`heldback: ${ref} is stored on both sides, but commit ${commit.id} is not held back: it is `
      + `reachable from ${found.exposed.length} ref(s) a checkout can reach\n`);
    for (const line of found.exposed) err(`${line}\n`);
    for (const line of found.unknown) err(`heldback: could not check ${line} — treat the set as unproven\n`);
    return 1;
  }

  const treePaths = files
    .map((f) => `${TREE_ROOT}/${issueId}/${f.rel}`)
    .sort((a, b) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')));

  out(`stored: ${ref}\n`
    + `commit: ${commit.id}\n`
    + `files: ${files.length}\n`
    + treePaths.map((p) => `  ${p}\n`).join('')
    + 'pushed: origin\n');
  return 0;
}

// ---- argv ---------------------------------------------------------------------------------
const USAGE = 'usage: node scripts/heldback.js store --repo <target> --issue <id> --from <dir> [--replace]';

const OPTIONS = { '--repo': 'repo', '--issue': 'issueId', '--from': 'from' };
const FLAGS = { '--replace': 'replace' };

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const flag = FLAGS[arg];
    if (flag) {
      if (opts[flag] !== undefined) return { ok: false, why: `${arg} was given more than once` };
      opts[flag] = true;
      continue;
    }
    const key = OPTIONS[arg];
    if (!key) return { ok: false, why: `unknown argument ${JSON.stringify(arg)}` };
    if (i + 1 >= argv.length) return { ok: false, why: `${arg} needs a value` };
    if (opts[key] !== undefined) return { ok: false, why: `${arg} was given more than once` };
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
  for (const [flag, key] of Object.entries(OPTIONS)) {
    if (parsed.opts[key] === undefined) return fail(`could not run: ${flag} is required\n${USAGE}`);
  }
  return store(parsed.opts);
}

module.exports = { main, isSafeIssueId, REF_PREFIX };

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}
