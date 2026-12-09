// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Per-task workspace preparation — DESIGN.md §4.2, §4.10 (T13).
// The host supplies the repo: a fresh clone from the GitHub remote (so every branch
// forks from canonical main), a task branch, `.run/` excluded from commits, and the
// issue exported read-only for the container. The container never talks to a git host.
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { exportMemory } = require('./memory');

const git = (cwd, args, opts = {}) =>
  spawnSync('git', args, { cwd, encoding: 'utf8', ...opts });

// The project's integration branch (§4.2). Explicit `defaultBranch` in
// pipeline.config.json wins; otherwise ask the remote what its HEAD is (repos are
// `master` as often as `main`); "main" only as a last resort.
function detectDefaultBranch(dir) {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'pipeline.config.json'), 'utf8'));
    if (cfg.defaultBranch) return cfg.defaultBranch;
  } catch { /* no config, or not readable yet */ }
  const r = git(dir, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
  if (r.status === 0) {
    const name = (r.stdout || '').trim().replace(/^origin\//, '');
    if (name) return name;
  }
  return 'main';
}

// Branch naming (§4.2): task/<issue-id>, suffixed -r2, -r3, … when the branch already
// exists on the remote (a re-run after a spec fix). Never force-push, so earlier
// attempts survive.
function chooseBranch(cloneDir, issueId) {
  const base = `task/${issueId}`;
  const ls = git(cloneDir, ['ls-remote', '--heads', 'origin', `${base}*`]);
  const existing = new Set(
    (ls.stdout || '')
      .split('\n')
      .map((l) => l.split('refs/heads/')[1])
      .filter(Boolean)
      .map((s) => s.trim())
  );
  if (!existing.has(base)) return base;
  for (let n = 2; n < 100; n++) {
    const candidate = `${base}-r${n}`;
    if (!existing.has(candidate)) return candidate;
  }
  throw new Error(`no free branch name for ${base} (checked -r2..-r99)`);
}

// Where task workspaces live: the pipeline's own git-ignored `workspaces/`, beside `runs/`
// — never os.tmpdir(). On the reference host something outside the pipeline sweeps %TEMP%
// by age, and it deleted two bind-mounted workspaces mid-run (STATUS defect 15, change-log
// row `done-earned`). PIPELINE_WORKSPACE_ROOT re-aims it, for a suite or a host that wants
// them elsewhere.
function workspaceRoot() {
  return process.env.PIPELINE_WORKSPACE_ROOT || path.resolve(__dirname, '..', 'workspaces');
}

// Prepare one task's workspace. Returns {ok, dir, branch, forkPoint} or {ok:false,reason}.
function prepare(cfg, issueId, issueMarkdown, log, traceId) {
  const root = workspaceRoot();
  fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, `pipeline-${issueId}-`));
  let ready = false;
  try {

  // Fresh clone from the remote every task (§4.2): canonical main, no stale local state.
  // Force LF: this workspace exists only to be bind-mounted into a Linux container, and
  // a Windows host's autocrlf would make every file differ from its blob inside the
  // container — which the verifier's tamper diff would (correctly) read as tampering.
  //
  // `--no-local` is load-bearing, not tidiness (§3.1 "Held-back tests", change-log row
  // `held-back-tests`). When the remote is a plain folder path git's default is the local
  // optimisation: it copies or hardlinks the whole object store, so a commit kept under
  // refs/pipeline/heldback/<id> — and every test file in it — is readable inside the
  // workspace's `.git` even though no ref points at it, and `git cat-file` hands it over.
  // Asking for the regular Git transport instead means the workspace receives only what
  // the fetched refs reach: branches and tags, never the held-back commit. The flag is
  // documented as a no-op when the remote is a URL, so a real GitHub remote is unaffected.
  const clone = spawnSync(
    'git',
    ['-c', 'core.autocrlf=false', '-c', 'core.eol=lf', 'clone', '--quiet', '--no-local',
      cfg.targetRepoRemote, dir],
    { encoding: 'utf8' }
  );
  if (clone.status !== 0) {
    return { ok: false, reason: `clone failed: ${(clone.stderr || '').trim()}` };
  }

  let branch;
  try {
    branch = chooseBranch(dir, issueId);
  } catch (e) {
    return { ok: false, reason: e.message };
  }
  if (branch !== `task/${issueId}`) {
    log.info(traceId, `branch task/${issueId} exists on the remote; using ${branch} (never force-pushing)`);
  }

  const defaultBranch = detectDefaultBranch(dir);
  const co = git(dir, ['checkout', '-q', '-b', branch, `origin/${defaultBranch}`]);
  if (co.status !== 0) {
    return { ok: false, reason: `branch creation failed off origin/${defaultBranch}: ${(co.stderr || '').trim()}` };
  }
  log.info(traceId, `integration branch: ${defaultBranch}`);

  // Contract artifacts never enter commits (§4.10). The entrypoint also does this;
  // belt and braces, because a leaked .run/ would pollute every PR.
  const excludeFile = path.join(dir, '.git', 'info', 'exclude');
  fs.appendFileSync(excludeFile, '\n.run/\n');

  // The container's inputs: issue spec at .run/issue.md, project memory at
  // .run/memory.md (§4.10, §3.6). Both are read-only by contract, not by permission.
  const runDir = path.join(dir, '.run');
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(path.join(runDir, 'issue.md'), issueMarkdown);

  // Memory is a convenience input, not a precondition: a failed export is logged and
  // the run continues with the "(no memories recorded)" marker in place (§3.6).
  // Logged on success as well as failure. The In channel used to be silent when it
  // worked, so a run report could not distinguish "the container was given 8 memories"
  // from "the container was given the empty marker" — and the empty case returns ok.
  const mem = exportMemory(cfg, runDir);
  if (!mem.ok) log.info(traceId, `memory export failed (continuing): ${mem.error}`);
  else if (mem.count) log.info(traceId, `memory: exported ${mem.count} note(s) to .run/memory.md`);
  else log.info(traceId, 'memory: no notes recorded yet — container gets the empty marker');

  const forkPoint = git(dir, ['rev-parse', 'HEAD']).stdout.trim();
  log.info(traceId, `workspace ready: ${dir} on ${branch} (fork point ${forkPoint.slice(0, 8)})`);
  // memoryCount travels with the workspace so the attempt log can record what went IN
  // as well as what came OUT; null means the export failed rather than found nothing.
  ready = true;
  return { ok: true, dir, branch, forkPoint, defaultBranch, memoryCount: mem.ok ? mem.count : null };
  } catch (e) {
    return { ok: false, reason: `workspace setup failed: ${e.message}` };
  } finally {
    if (!ready) {
      const removed = discard(dir);
      if (!removed.ok) log.error(traceId, `workspace cleanup failed at ${dir}: ${removed.error}`);
    }
  }
}

// Does the branch have commits beyond the fork point? (§4.5: push only what exists.)
function hasCommits(dir, forkPoint) {
  const r = git(dir, ['rev-list', '--count', `${forkPoint}..HEAD`]);
  return r.status === 0 && Number((r.stdout || '0').trim()) > 0;
}

// A failed push or an uncommitted edit can make this clone the only copy of task work.
// A Git read failure is also a reason to keep it until a human can inspect it.
function recoveryReason(dir, forkPoint, pushed) {
  const status = git(dir, ['status', '--porcelain=v1', '--untracked-files=all']);
  if (status.status !== 0) return 'Git status could not be read';
  if ((status.stdout || '').trim()) return 'uncommitted changes';
  if (pushed) return null;
  const commits = git(dir, ['rev-list', '--count', `${forkPoint}..HEAD`]);
  if (commits.status !== 0) return 'commit history could not be read';
  if (Number((commits.stdout || '0').trim()) > 0) return 'unpushed commits';
  return null;
}

// Collect the container's contract artifacts into the run log folder (§4.12) before
// the workspace is discarded.
function collectArtifacts(dir, taskDir) {
  const out = { status: null, verify: null };
  for (const name of ['status.json', 'verify.json']) {
    const src = path.join(dir, '.run', name);
    if (!fs.existsSync(src)) continue;
    const raw = fs.readFileSync(src, 'utf8');
    fs.writeFileSync(path.join(taskDir, name), raw);
    try {
      out[name.replace('.json', '')] = JSON.parse(raw);
    } catch {
      /* best-effort: a timeout kill can leave a half-written file (§4.11) */
    }
  }
  // memory.md is an INPUT, collected so a finished run still shows what the container
  // was actually told (§3.6) — without it the In channel can only be inspected with
  // --keep, on a workspace that no longer exists. docs-err.txt is the docs phase's
  // stderr, split out by repo-52m and never collected until now.
  for (const f of ['agent-1.log', 'agent-2.log', 'agent-3.log', 'docs-out.txt', 'docs-err.txt', 'memory.md']) {
    const src = path.join(dir, '.run', f);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(taskDir, f));
  }
  return out;
}

function discard(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

module.exports = { prepare, workspaceRoot, chooseBranch, hasCommits, recoveryReason, collectArtifacts, discard };
