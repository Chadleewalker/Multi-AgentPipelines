// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Held-back tests, run by the HOST — DESIGN.md §3.1 and §4.4, change-log row
// `held-back-tests`.
//
// A task's frozen acceptance suite is in the repository the agent can see. A held-back
// set is not: it lives on the remote under `refs/pipeline/heldback/<issue-id>`, is never
// fetched into the task workspace, and is run only after the container has exited. So the
// agent cannot read the tests it will be judged by, and cannot edit them either — the two
// trees are assembled here, out of reach, and mounted into a fresh container that has no
// network and no credential.
//
// Everything this module does is deterministic scaffolding: no LLM, no decision that is
// not a comparison (hard rule 7). What it returns is evidence for the report, and the
// outcome vocabulary is the caller's business.
//
// Scope note (repo-gvm): this module is complete for `absent`, `pass` and `fail`, and
// NOTHING in the runner calls it yet. Four things belong to the next task: what a remote
// that cannot be asked finally resolves to, Docker's own exit codes 125/126/127, the time
// cap (`timeoutMs` is accepted and ignored here), and removal of the two folders a call
// creates. One rule is already in force, because getting it wrong would publish a green
// that was never earned: when the remote could not be asked whether the ref exists, the
// result is never `absent` and never `pass`.
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { toMountPath } = require('./bd');
const { bashExecutable } = require('./host-shell');
const { workspaceRoot } = require('./workspace');

// The tail of the container's output carried on a failure. Enough to show which check
// failed; short enough to sit in a report row and a PR body.
const OUTPUT_TAIL_CHARS = 1500;

// Docker's own codes: "could not run" rather than "the tests said no" (§4.11). Separating
// them from a real test failure is the next task's; they are kept out of `fail` here so
// that the distinction cannot be lost in the meantime.
const DOCKER_OWN_EXIT_CODES = new Set([125, 126, 127]);

// The run's credentials. They are DELETED from the Docker child's environment rather than
// merely left unset, because that environment starts as a copy of the runner's own and the
// reference host routinely holds one of them (repo-1t1-note-2). A held-back container has
// no model to call and no network to call it over: it needs none of these, so none crosses.
const STRIPPED_CREDENTIALS = [
  'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'PIPELINE_ENDPOINT_KEY',
];

// Bounds on the git calls. The git timeout exists so an unreachable remote or a wedged
// `fetch` fails loudly instead of parking the run (change-log row `repo-sls`).
const GIT_TIMEOUT_MS = 120000;
// `git cat-file --batch` answers on one pipe, so a batch is read whole into memory. Sized
// from the tree listing rather than guessed, and split so the peak is bounded whatever the
// repository holds.
const BLOB_BATCH_BYTES = 32 * 1024 * 1024;

const SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i;

// Container names must differ on every call: two held-back runs of one issue can overlap,
// and `docker run --name` refuses a name in use.
let nameSequence = 0;

function heldBackRef(issueId) {
  return `refs/pipeline/heldback/${issueId}`;
}

function heldBackPrefix(issueId) {
  return `tests/heldback/${issueId}/`;
}

// ---- git ------------------------------------------------------------------------------
// Everything here is a READ. The task workspace is somebody else's working copy — the
// agent's commits are in it and the host has not pushed them yet — so no call may add a
// ref, a worktree record or a config line to it. `cat-file`, `ls-tree` and `rev-parse`
// take no lock and write nothing; the one call that writes (`fetch`) runs against a
// scratch repository this module creates, from the remote and never from the workspace's
// own `origin`, which a coding agent could have re-pointed.
function git(cwd, args, opts = {}) {
  try {
    return spawnSync('git', args, { cwd, timeout: GIT_TIMEOUT_MS, windowsHide: true, ...opts });
  } catch (error) {
    return { status: null, stdout: '', stderr: '', error };
  }
}

function gitReason(r) {
  if (!r) return 'the git command could not be run';
  if (r.error) return r.error.message;
  const stderr = String(r.stderr || '').trim();
  if (stderr) return stderr.split('\n').slice(0, 3).join('; ');
  return `exit ${r.status === null ? 'none' : r.status} with no output`;
}

function gitText(cwd, args, what) {
  const r = git(cwd, args, { encoding: 'utf8' });
  if (!r || r.status !== 0) throw new Error(`${what}: ${gitReason(r)}`);
  return String(r.stdout || '');
}

// The SHA a remote lists for ONE ref name, matched exactly. Never a pattern: `git ls-remote
// <remote> refs/pipeline/heldback/app-888` also matches a BRANCH called
// refs/heads/refs/pipeline/heldback/app-888, and a prefix match would also accept
// refs/pipeline/heldback/app-8880 — a different issue's set, which would then be run as
// this one's and reported under this issue's id.
function refSha(listing, ref) {
  for (const line of String(listing || '').split('\n')) {
    const tab = line.indexOf('\t');
    if (tab < 0) continue;
    if (line.slice(tab + 1).trim() !== ref) continue;
    const sha = line.slice(0, tab).trim();
    if (SHA.test(sha)) return sha.toLowerCase();
  }
  return null;
}

// One record per file of a commit: { mode, type, sha, size, path }. `--long` carries the
// blob size, which is what lets the batch reader below size its own buffer instead of
// hoping a default is enough; `-z` is what makes a path with a space or a quote in it
// readable at all.
function treeFiles(cwd, commit, what) {
  const out = gitText(cwd, ['ls-tree', '-r', '-z', '--long', commit], what);
  const entries = [];
  for (const record of out.split('\0')) {
    if (!record) continue;
    const tab = record.indexOf('\t');
    if (tab < 0) continue;
    const head = record.slice(0, tab).trim().split(/\s+/);
    if (head.length < 3) continue;
    const [mode, type, sha, sizeText] = head;
    entries.push({
      mode,
      type,
      sha,
      // A gitlink has no size, and an unreadable one must not become NaN: it is only a
      // batching hint, so an unknown size counts as one megabyte.
      size: /^[0-9]+$/.test(String(sizeText)) ? Number(sizeText) : 1024 * 1024,
      path: record.slice(tab + 1),
    });
  }
  return entries;
}

// Place one object's bytes on disk. Bytes EXACTLY as committed: no checkout, no index and
// no working-tree filter is involved anywhere in this module, so neither the host's
// `core.autocrlf` nor an in-tree `.gitattributes` `eol` rule can rewrite a line ending on
// the way out. That matters more than it looks: the whole point of a held-back set is that
// it judges the committed tree, and a tree whose line endings were converted in transit is
// not the tree the agent committed.
function placeBlob(entry, content) {
  if (entry.mode === '120000') {
    try {
      fs.symlinkSync(content.toString('utf8'), entry.dest);
      return;
    } catch { /* a host without symlink permission gets the target as a plain file */ }
  }
  fs.writeFileSync(entry.dest, content);
  if (entry.mode === '100755') {
    try { fs.chmodSync(entry.dest, 0o755); } catch { /* best effort: mode is not content */ }
  }
}

// Read one group of blobs with a single `git cat-file --batch` and write each to its
// destination. The reply is `<sha> <type> <size>\n<size bytes>\n` per request, in the
// order asked.
function writeBatch(cwd, group, what) {
  const budget = group.reduce((n, e) => n + e.size + 128, 0) + 1024 * 1024;
  const r = git(cwd, ['cat-file', '--batch'], {
    input: `${group.map((e) => e.sha).join('\n')}\n`,
    maxBuffer: budget,
  });
  if (!r || r.status !== 0) throw new Error(`${what}: ${gitReason(r)}`);
  const buffer = Buffer.isBuffer(r.stdout) ? r.stdout : Buffer.from(String(r.stdout || ''));
  let at = 0;
  for (const entry of group) {
    const nl = buffer.indexOf(0x0a, at);
    if (nl < 0) throw new Error(`${what}: git cat-file answered for fewer objects than it was asked for`);
    const header = buffer.slice(at, nl).toString('utf8').trim().split(' ');
    if (header.length < 3 || header[1] !== 'blob') {
      throw new Error(`${what}: git cat-file did not answer with a blob for ${entry.path} (${header.join(' ')})`);
    }
    const size = Number(header[2]);
    const start = nl + 1;
    const content = buffer.slice(start, start + size);
    if (!Number.isFinite(size) || content.length !== size) {
      throw new Error(`${what}: git cat-file answered ${content.length} bytes for ${entry.path}, not ${header[2]}`);
    }
    at = start + size + 1;
    placeBlob(entry, content);
  }
}

// A plain export of `entries` (each carrying `rel`, its path inside `destDir`) — files and
// the directories holding them, and nothing else: no `.git`, no index, no uncommitted
// file. `destDir` is created even when there is nothing to put in it, because an empty
// held-back set is still a mount.
function exportEntries(cwd, destDir, entries, what) {
  fs.mkdirSync(destDir, { recursive: true });
  const blobs = [];
  for (const entry of entries) {
    const dest = path.join(destDir, ...entry.rel.split('/'));
    if (entry.type === 'commit') {
      // A submodule: the commit records a pointer, not a tree. An empty directory is the
      // honest export of one.
      fs.mkdirSync(dest, { recursive: true });
      continue;
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    blobs.push({ ...entry, dest });
  }
  let group = [];
  let bytes = 0;
  const flush = () => {
    if (group.length) writeBatch(cwd, group, what);
    group = [];
    bytes = 0;
  };
  for (const entry of blobs) {
    if (group.length && bytes + entry.size > BLOB_BATCH_BYTES) flush();
    group.push(entry);
    bytes += entry.size;
  }
  flush();
}

// ---- Docker ---------------------------------------------------------------------------
// `heldback-<issueId>-<runId>-<suffix>`, every character outside the set Docker accepts
// replaced. Sanitised AFTER joining, so no part can smuggle a separator through.
function containerName(issueId, runId) {
  nameSequence += 1;
  const suffix = `${nameSequence}-${crypto.randomBytes(5).toString('hex')}`;
  return `heldback-${issueId}-${runId}-${suffix}`.replace(/[^A-Za-z0-9_.-]/g, '-');
}

// One argument, quoted so the program on the other side of `sh -c` receives it byte for
// byte. Single quotes take everything literally — the space, the `$`, the `&&` and the
// double quote in a verifyCommand all arrive unexpanded — and an embedded single quote is
// closed, escaped and reopened.
function shellQuote(arg) {
  return `'${String(arg).replace(/'/g, "'\\''")}'`;
}

// The runner's environment plus the MSYS guard, minus every credential. Built at CALL
// time: a module-level snapshot cannot see a PATH set after this file was required, which
// is exactly how the suites drive the no-seam path (repo-xwx-note-2).
function dockerEnv() {
  const env = { ...process.env, MSYS_NO_PATHCONV: '1' };
  for (const name of STRIPPED_CREDENTIALS) delete env[name];
  return env;
}

// Run Docker once, ASYNCHRONOUSLY. Never spawnSync: the runner's wall-clock timers, its
// rate-limit park and every other task in a concurrent run live on this event loop, and a
// synchronous spawn stops all of them for as long as the held-back suite takes.
//
// Resolves { exitCode, signal, failed, buffer } — both streams in one buffer, in the order
// the bytes arrived, because interleaved output is how a test log reads.
function runDocker(args) {
  return new Promise((resolve) => {
    const seam = process.env.PIPELINE_DOCKER_CMD;
    const env = dockerEnv();
    const chunks = [];
    let child;
    try {
      if (seam) {
        // The seam's value is used as it stands and may be two words (a program and a
        // script), so it cannot be an argv element; the arguments after it are quoted
        // individually instead.
        const line = [seam, ...args.map(shellQuote)].join(' ');
        const shell = process.platform === 'win32' ? bashExecutable() : 'sh';
        child = spawn(shell, ['-c', line], { env, windowsHide: true });
      } else {
        child = spawn('docker', args, { env, windowsHide: true });
      }
    } catch (error) {
      resolve({ exitCode: null, signal: null, failed: error.message, buffer: Buffer.alloc(0) });
      return;
    }
    const take = (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    if (child.stdout) child.stdout.on('data', take);
    if (child.stderr) child.stderr.on('data', take);
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      resolve({ ...value, buffer: Buffer.concat(chunks) });
    };
    child.on('error', (error) => done({ exitCode: null, signal: null, failed: error.message }));
    // `close`, not `exit`: the streams must be drained before the buffer is read, or the
    // tail of a failing suite's output is lost exactly when it is wanted.
    child.on('close', (code, signal) => done({ exitCode: code, signal: signal || null, failed: null }));
  });
}

// ---- the one entry point --------------------------------------------------------------
// runHeldBack(cfg, { ws, issueId, runId, timeoutMs }, log, traceId) -> Promise<result>
//
// Of `cfg` it reads `targetRepoRemote` and `image`, and nothing else. Of `ws` it reads
// `dir`, `branch` and `forkPoint`. Both environment variables it consults are read here,
// per call, never at require time.
async function runHeldBack(cfg, opts, log, traceId) {
  const targetRepoRemote = cfg.targetRepoRemote;
  const image = cfg.image;
  const { ws, issueId, runId } = opts || {};
  const ref = heldBackRef(issueId);
  const prefix = heldBackPrefix(issueId);
  // `timeoutMs` is accepted and deliberately ignored: the time cap is the next task's, and
  // a half-built one would be worse than none.

  if (!targetRepoRemote || typeof targetRepoRemote !== 'string') {
    const error = 'the run config names no targetRepoRemote, so the held-back ref could not be looked up';
    log.error(traceId, `${error} — the held-back set did not run`);
    return { result: 'error', error };
  }

  // ---- asking ------------------------------------------------------------------------
  // Every ref the remote advertises, matched exactly. A failure here is NOT absence: a
  // remote that cannot be asked has told us nothing, and reading silence as "there is no
  // held-back set" would publish a pass that no held-back test ever ran.
  const listing = git(undefined, ['ls-remote', targetRepoRemote], { encoding: 'utf8' });
  if (!listing || listing.status !== 0) {
    const why = gitReason(listing);
    const error = `could not ask ${targetRepoRemote} for its refs: ${why}`;
    log.error(traceId, `${error} — whether a held-back set exists is unknown, so none was run`);
    return { result: 'error', error };
  }
  const commit = refSha(listing.stdout, ref);
  if (!commit) {
    log.info(traceId, `no held-back ref ${ref} on the remote — nothing to run for ${issueId}`);
    return { result: 'absent' };
  }

  // ---- preparing ---------------------------------------------------------------------
  // Two folders per call, siblings directly under the workspace root. Neither is inside
  // the task workspace: the agent's own clone is the one place these trees must not be,
  // or the next attempt's `git status` would see them.
  const root = workspaceRoot();
  let testedRoot = null;
  let heldRoot = null;
  try {
    fs.mkdirSync(root, { recursive: true });
    // The id is in both names so a leftover folder can be traced to its task; sanitised,
    // because a name is being built and an id is not guaranteed to be one.
    const label = String(issueId).replace(/[^A-Za-z0-9_.-]/g, '-');
    testedRoot = fs.mkdtempSync(path.join(root, `heldback-tested-${label}-`));
    heldRoot = fs.mkdtempSync(path.join(root, `heldback-tests-${label}-`));
    const testedMount = path.join(testedRoot, 'workspace');
    const heldMount = path.join(heldRoot, 'tests');
    const scratch = path.join(heldRoot, 'git');

    // The TESTED commit is the task branch, not `HEAD`: the container left its own HEAD
    // wherever it liked, and the branch is what the host will push and what the verifier
    // judged.
    const testedCommit = gitText(ws.dir, ['rev-parse', '--verify', `refs/heads/${ws.branch}`],
      `cannot resolve refs/heads/${ws.branch} in ${ws.dir}`).trim();
    if (!SHA.test(testedCommit)) {
      throw new Error(`refs/heads/${ws.branch} did not resolve to a commit id (got ${JSON.stringify(testedCommit.slice(0, 80))})`);
    }

    // The verify command comes from the FORK POINT's config, never the branch's copy —
    // same rule, and the same reason, as the verifier's own (§4.4, hard rule 2): an agent
    // that can edit the command that runs the tests is not being tested.
    const configText = gitText(ws.dir, ['cat-file', 'blob', `${ws.forkPoint}:pipeline.config.json`],
      'cannot read pipeline.config.json at the fork point');
    let verifyCommand;
    try {
      verifyCommand = JSON.parse(configText).verifyCommand;
    } catch (e) {
      throw new Error(`pipeline.config.json at the fork point is not readable JSON: ${e.message}`);
    }
    if (!verifyCommand || typeof verifyCommand !== 'string') {
      throw new Error('pipeline.config.json at the fork point names no verifyCommand');
    }

    // What the held-back tests will see as /workspace: the tested commit's tree, plainly.
    exportEntries(ws.dir, testedMount,
      treeFiles(ws.dir, testedCommit, `cannot list the tree of ${testedCommit}`).map((e) => ({ ...e, rel: e.path })),
      `cannot export the tree of ${testedCommit}`);

    // The held-back commit is fetched from the REMOTE into a scratch repository of this
    // call's own, so it never enters the task workspace and the workspace's `origin` —
    // which the agent could have re-pointed at anything — is never consulted.
    fs.mkdirSync(scratch, { recursive: true });
    gitText(scratch, ['init', '--quiet', '--bare'], 'cannot create the held-back scratch repository');
    gitText(scratch, ['fetch', '--quiet', '--no-tags', targetRepoRemote, `+${ref}:refs/heldback/fetched`],
      `cannot fetch ${ref} from ${targetRepoRemote}`);
    const fetched = gitText(scratch, ['rev-parse', '--verify', 'refs/heldback/fetched'],
      'cannot resolve the fetched held-back ref').trim();
    if (fetched.toLowerCase() !== commit) {
      throw new Error(`${ref} moved while it was being fetched (${commit} was listed, ${fetched} arrived)`);
    }
    // Only what lies under the issue's own directory is mounted, with that prefix stripped:
    // a neighbouring id (`…/app-8880/`) and anything else the commit happens to carry stay
    // where they are.
    exportEntries(scratch, heldMount,
      treeFiles(scratch, commit, 'cannot list the held-back commit')
        .filter((e) => e.path.startsWith(prefix))
        .map((e) => ({ ...e, rel: e.path.slice(prefix.length) })),
      'cannot export the held-back tests');

    // ---- the container ---------------------------------------------------------------
    // No network, no credential, no variable from the runner — the held-back set is given
    // the tree and nothing else, so nothing about this run can steer it.
    const name = containerName(issueId, runId);
    const args = [
      'run', '--rm',
      '--name', name,
      '--network', 'none',
      '-w', '/workspace',
      '-v', `${toMountPath(testedMount)}:/workspace`,
      '-v', `${toMountPath(heldMount)}:/workspace/tests/heldback/${issueId}:ro`,
      image, 'sh', '-c', `${verifyCommand} ${prefix}`,
    ];
    log.info(traceId, `held-back set ${commit.slice(0, 8)} for ${issueId}: running ${name} against ${testedCommit.slice(0, 8)}`);
    const run = await runDocker(args);

    const base = { commit, testedCommit };
    const text = run.buffer.toString('utf8');
    // The tail is NOT trimmed: trailing blank lines are part of what a suite printed, and
    // a reader comparing this against a local run would find the two disagreeing.
    const tail = text.length ? text.slice(-OUTPUT_TAIL_CHARS) : null;

    if (run.failed !== null || run.exitCode === null) {
      const error = run.failed || `the held-back container ended on signal ${run.signal}`;
      log.error(traceId, `held-back set for ${issueId} could not be run: ${error}`);
      return tail === null ? { result: 'error', ...base, error } : { result: 'error', ...base, error, output: tail };
    }
    if (run.exitCode === 0) {
      log.info(traceId, `held-back set for ${issueId} passed against ${testedCommit.slice(0, 8)}`);
      return { result: 'pass', ...base };
    }
    if (DOCKER_OWN_EXIT_CODES.has(run.exitCode)) {
      // Docker's own three: the tests did not speak, so this is not a failure of the tree.
      const error = `docker exited ${run.exitCode} — the held-back container did not run`;
      log.error(traceId, `held-back set for ${issueId}: ${error}`);
      return tail === null
        ? { result: 'error', ...base, exitCode: run.exitCode, error }
        : { result: 'error', ...base, exitCode: run.exitCode, error, output: tail };
    }
    log.error(traceId, `held-back set for ${issueId} FAILED against ${testedCommit.slice(0, 8)} (exit ${run.exitCode})`);
    return tail === null ? { result: 'fail', ...base } : { result: 'fail', ...base, output: tail };
  } catch (e) {
    const error = e && e.message ? e.message : String(e);
    log.error(traceId, `held-back set for ${issueId} could not be prepared: ${error}`);
    return { result: 'error', error };
  }
}

module.exports = {
  runHeldBack,
  // For the unit suite: the parts whose rules are stated in the spec and whose failures
  // are otherwise only visible through a whole Docker call.
  containerName, shellQuote, dockerEnv, refSha, heldBackRef, heldBackPrefix,
  STRIPPED_CREDENTIALS, OUTPUT_TAIL_CHARS, DOCKER_OWN_EXIT_CODES,
};
