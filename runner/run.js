#!/usr/bin/env node
// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// The runner — host-side orchestrator (DESIGN.md §4.1, §4.12). T11: bootstrap only.
// Deterministic scaffolding, never an LLM. Runs from Git Bash on Windows; no WSL,
// no platform `timeout` (wall-clock is a Node timer + docker kill — T14).
//
//   node runner/run.js [--config <path>] [--dry-run]
//
// T11 scope: config load, run folder + trace IDs, lifecycle ownership (network up,
// egress gate, image assert, stale-issue recovery), teardown. The queue loop lands
// in T12/T15; task execution in T14.
'use strict';
const fs = require('fs');
const path = require('path');
const { loadConfig, loadToken, loadEndpointKey } = require('./config');
const { startRun } = require('./log');
const { preflight, networkDown } = require('./preflight');
const { release: releaseLock } = require('./lock');
const {
  readyQueue, queueSummary, claim, exportIssue, finish, outcomeFor, missingSuccessEvidence, attemptNotes,
} = require('./queue');
const { prepare, hasCommits, recoveryReason, collectArtifacts, discard } = require('./workspace');
const { runTask, inspectImageId } = require('./container');
const { createPauseGate } = require('./pause');
const { fileMemoryNotes, shouldFileMemory } = require('./memory');
const { checkScope, admitScope, readScopeConfig } = require('./scope');
const { runHeldBack } = require('./heldback');
const { listHeldBackIds } = require('./heldback-required');
const { publish } = require('./publish');
const { writeManifest, writeReport } = require('./report');
const { spawnScript } = require('./host-shell');

// Diff size on the branch — the report's final tie-breaker (§4.9).
function diffLines(dir, forkPoint) {
  const r = require('child_process').spawnSync('git', ['diff', '--shortstat', `${forkPoint}..HEAD`],
    { cwd: dir, encoding: 'utf8' });
  const m = /(\d+) insertion[^,]*(?:, (\d+) deletion)?/.exec(r.stdout || '');
  if (!m) return 0;
  return Number(m[1] || 0) + Number(m[2] || 0);
}

// The commit the container's final passing verification ran on (§4.3, §4.12, repo-xwx),
// carried onto the manifest row for a target's own host-side check to read. Three things
// have to hold, and all three are about trusting a value the CONTAINER wrote: the task
// actually succeeded, the claim is a full sha, and it is the head of the branch that gets
// pushed and reviewed — anything else is a sha describing a tree nobody will look at.
// Evidence only: a null here changes no outcome, no push and no PR.
const SHA40 = /^[0-9a-f]{40}$/;
function verifiedCommitFor(dir, outcomeStatus, status) {
  if (outcomeStatus !== 'done' && outcomeStatus !== 'partial') return null;
  const claimed = status && status.verifiedCommit;
  if (typeof claimed !== 'string' || !SHA40.test(claimed)) return null;
  const r = require('child_process').spawnSync('git', ['rev-parse', 'HEAD'],
    { cwd: dir, encoding: 'utf8' });
  if (r.status !== 0) return null;
  return String(r.stdout || '').trim() === claimed ? claimed : null;
}

// Which model route produced the work, for the manifest row (§4.8, §4.12; change-log row
// `model-endpoint`). Two facts, resolved together because they are one decision:
//
//   default mode  — no `mode` field at all, and the model is the name the CONTAINER
//                   reported, exactly as before. A row written by this branch is
//                   byte-identical to the pre-endpoint-mode row.
//   endpoint mode — `mode: 'endpoint'`, and the model is `modelEndpoint.model` as the run
//                   config wrote it, WHATEVER the container reported. The container's name
//                   comes from the far side of an endpoint nobody has verified, so it is a
//                   claim about someone else's server, not a fact about this run; the
//                   config is the only party that said which model was asked for.
//
// Evidence only: neither field changes an outcome, a push or whether a PR opens. Every row
// of a task that LAUNCHED carries them — a container that reported no model at all, and a
// task that ended stuck or failed, included.
function modelFacts(cfg, status) {
  if (!cfg || !cfg.modelEndpoint) {
    return (status && status.model) ? { model: status.model } : {};
  }
  const named = cfg.modelEndpoint.model;
  return { mode: 'endpoint', ...(named ? { model: named } : {}) };
}

// Held-back tests have the last word on a success (§4.4, change-log row `held-back-tests`).
// What a `fail` or a missing verdict leaves on the Beads issue is ONE fixed sentence and
// nothing else — no reason code, no output, no file name. The held-back set is the half of
// the specification the agent is not allowed to read, and the issue is the one artifact a
// future attempt's container is handed: a diagnosis recorded there would hand the next
// attempt the answers it is being tested on. The detail is on the host, where the human
// reviewing the run already looks, and the sentence says so.
const HELD_BACK_HEADLINES = Object.freeze({
  fail: 'HELD-BACK TESTS FAILED',
  error: 'HELD-BACK TESTS GAVE NO VERDICT',
});
function heldBackNoteFor(runId, result) {
  return `run ${runId}: ${HELD_BACK_HEADLINES[result]} — outcome overridden to failed. `
    + `The detail is in the run report on the host (runs/${runId}/report.md) `
    + 'and is deliberately not recorded here.';
}

// §4.4, §4.12: why a ready task was not launched in endpoint mode. Two reasons, and the
// difference between them is the difference between an answer and no answer — a remote that
// advertises no set for this issue, and a remote that could not be asked at all. Both leave
// the issue exactly as it was, so the next run picks it up again; neither is a task outcome,
// which is why a skipped task has no row in `tasks` and nothing in Beads names it.
const SKIP_NO_HELD_BACK = 'no held-back tests; required in endpoint mode';
const SKIP_CHECK_FAILED = 'held-back check failed; required in endpoint mode';

const REPO_ROOT = path.join(__dirname, '..');

function parseArgs(argv) {
  const out = { config: null, dryRun: false };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--config') out.config = argv[++i];
    else if (argv[i] === '--dry-run') out.dryRun = true;
  }
  return out;
}

// Placeholder task execution until T13/T14 land. PIPELINE_EXEC_STUB names a script
// whose exit code stands in for the container's, and which may write status.json /
// verify.json into the task's log dir — enough to exercise every §4.11 transition.
// One task container (§4.10). PIPELINE_EXEC_STUB replaces the container with a local
// script — used by the runner's own test suites to exercise outcome paths cheaply;
// real runs always take the docker path.
async function executeTask(cfg, issue, taskDir, log, traceId, ws, token, wallClockMinutes) {
  const stub = process.env.PIPELINE_EXEC_STUB;
  if (stub) {
    // Asynchronous on purpose (§7): spawnSync here would serialise every stubbed task and
    // make the worker pool unobservable to exactly the Docker-free suites that prove it.
    // The invocation uses an explicit host Bash, so a stub script never
    // fails with EFTYPE on the Windows host — and the environment contract is unchanged,
    // because the existing Docker suites depend on both. Output is discarded rather than
    // piped: spawnSync's pipes were never read either, and an unread pipe would now block
    // a chatty stub instead of quietly filling a buffer nobody looks at.
    const status = await new Promise((resolve) => {
      let child;
      try {
        child = spawnScript(stub, [], {
          cwd: ws.dir,
          stdio: ['ignore', 'ignore', 'ignore'],
          env: { ...process.env, ISSUE_ID: issue.id, TASK_DIR: taskDir, WORKSPACE: ws.dir, RUN_DIR: path.join(ws.dir, '.run') },
        });
      } catch { resolve(null); return; }
      child.on('error', () => resolve(null));      // same shape spawnSync reported: no status
      child.on('close', (code) => resolve(code));  // null when a signal killed it
    });
    log.info(traceId, `exec stub exited ${status}`);
    return { exitCode: status === 124 ? 'killed' : status };
  }
  // Container names must be unique across relaunches (§4.7 resume).
  const attempt = (executeTask.counter = (executeTask.counter || 0) + 1);
  return runTask(cfg, {
    containerName: `task-${issue.id}-${log.runId}-${attempt}`.replace(/[^A-Za-z0-9_.-]/g, '-'),
    workspaceDir: ws.dir,
    pipelineDir: path.join(REPO_ROOT, 'pipeline'),
    issueId: issue.id,
    taskDir,
    token,
    // The host-pinned trusted fork SHA (repo-cl10): the verifier reads its frozen config
    // from this commit, never from a ref the task can move.
    forkPoint: ws.forkPoint,
    wallClockMinutes: wallClockMinutes || cfg.wallClockMinutes,
  }, log, traceId);
}

// ---- the bounded worker pool (§7, §4.12) ------------------------------------------
// ONE runner process working N tasks of one project at once, never N runner processes:
// the sole-Beads-writer rule (§4.10) and claim-based double-pick prevention survive only
// inside a single process. Several runners, one per project, are a different thing and
// already shipped (change-log row `repo-jur`).
//
// `issues` is the ready queue in ready-queue order; `taskFn(issue)` is the runner's own
// per-task body; at most `concurrency` of those calls are in flight at once. The resolved
// array is INDEX-ALIGNED WITH `issues` — ready-queue order, never completion order — so a
// task that finishes first does not overtake its neighbours in the manifest.
//
// N fixed workers pulling from a shared cursor, rather than a promise-set watched with
// Promise.race: nothing here needs to know which task finished, only that a slot opened,
// and the cursor is what keeps starts in ready-queue order at any depth.
async function drainQueue(issues, taskFn, concurrency) {
  const queue = Array.from(issues || []);
  const n = Number.isInteger(concurrency) && concurrency > 0 ? concurrency : 1;
  const results = new Array(queue.length);
  let cursor = 0;
  const worker = async () => {
    for (;;) {
      const i = cursor++;
      if (i >= queue.length) return;
      results[i] = await taskFn(queue[i], i);
    }
  };
  const workers = [];
  for (let i = 0; i < Math.min(n, queue.length); i++) workers.push(worker());
  await Promise.all(workers);
  return results;
}

// One task, start to finish: claim, export, workspace, container (with pause/resume),
// memory, publish, Beads finish. Resolves to the task's manifest row, or null when the
// issue could not be claimed and nothing ran. Everything it touches is per task, so N of
// these can be in flight at once; the shared pieces it calls into — Beads through
// runner/bd.js, the clone and the push — are synchronous and serialise themselves.
//
// `gate` is the RUN-level rate-limit park (§7), built once in main() and shared by every
// task: this function asks it for admission before it starts and reports its own limits
// into it, but never owns one.
async function runOneTask(cfg, issue, log, token, gate) {
  const tr = log.trace(issue.id);
  const taskDir = log.taskDir(issue.id);

  // Admission is checked BEFORE claim() (§7). Two populations come out of a run-level park
  // and only one of them touches Beads:
  //   PARKED  — launched, exited 20, waited, gave up: the issue stays in_progress, and the
  //             normal paused row below reports it.
  //   REFUSED — the run-level cap had already fired, so this task never launched. Beads is
  //             never touched, so the issue stays `open` for the next run to pick up.
  // A refused task still resolves a row rather than null: main()'s .filter(Boolean) would
  // otherwise erase it from run.json entirely — a silent hole after an unattended run.
  if (!(await gate.admit(issue.id))) {
    log.error(tr, 'refused: the run-level rate-limit pause cap has fired; nothing launched, issue stays open');
    return {
      issueId: issue.id,
      title: issue.title || '',
      outcome: 'paused',
      attemptNotes: [`run ${log.runId}: not launched — the run-level rate-limit pause cap had already fired; the issue stays open for the next run`],
    };
  }

  log.info(tr, `starting task (priority ${issue.priority ?? 2}): ${issue.title || ''}`);

  if (!claim(cfg, issue.id)) {
    log.error(tr, 'could not mark the issue in_progress; skipping');
    return null;
  }
  const exported = exportIssue(cfg, issue.id);
  if (!exported.ok) {
    log.error(tr, `could not export the issue: ${exported.error}`);
    finish(cfg, issue.id, { status: 'failed', beads: 'blocked' },
      [`run ${log.runId}: could not export issue spec — ${exported.error}`]);
    return { issueId: issue.id, outcome: 'failed' };
  }
  fs.writeFileSync(path.join(taskDir, 'issue.md'), exported.markdown);

  // ---- per-task workspace: fresh clone, task branch, issue mounted (§4.2, T13) ----
  // Synchronous (spawnSync: git clone), so it blocks the other workers for its few
  // seconds. Deliberate (§7): against container times measured in tens of minutes it is a
  // rounding error, and making it async would widen this into four more runner files. The
  // visible consequence is that a wall-clock kill timer can fire a few seconds late while
  // another worker is cloning. Same for publish() below (git push, gh pr create).
  const ws = prepare(cfg, issue.id, exported.markdown, log, tr);
  if (!ws.ok) {
    log.error(tr, `workspace preparation failed: ${ws.reason}`);
    finish(cfg, issue.id, { status: 'failed', beads: 'blocked' },
      [`run ${log.runId}: workspace preparation failed — ${ws.reason}`]);
    return { issueId: issue.id, outcome: 'failed' };
  }
  let keepWorkspace = Boolean(process.env.PIPELINE_KEEP_WORKSPACE);
  let keepReason = '';
  let branchPushed = false;
  try {

  // ---- early file-scope admission (§4.5, repo-cl10): the LIST REQUIREMENT is checked
  // BEFORE any agent work. The policy is read from the FORK-POINT config (never the
  // worktree, so an in-run edit cannot widen it). A `required` target whose task carries a
  // missing, malformed, duplicate or unsafe `Allowed implementation files:` list never
  // launches a container — nothing an agent could do makes an invalid list valid, and
  // launching one would burn a usage window to reach the same block. The path DIFF is still
  // checked after the agent runs (the gate further below); this is only the half knowable
  // up front. A block here pushes nothing, opens no PR, and keeps the clone for review. ----
  // The fork-point config is read FIRST, and its unreadability is itself a block (§4.5,
  // repo-cl11): a pipeline.config.json that cannot be read or parsed as a config object is
  // never silently treated as "optional scope" — that would let a malformed frozen config
  // disable the gate. A valid legacy config with no scopePolicy still reads as optional.
  const scopeCfg = readScopeConfig(ws.dir, ws.forkPoint);
  if (!scopeCfg.ok) {
    const blocked = { status: 'failed', beads: 'blocked' };
    log.error(tr, `file-scope gate refused the task before any agent work: ${scopeCfg.reason} — the fork-point config could not be trusted, so scope was not assumed optional; nothing launched, nothing pushed, no PR (§4.5)`);
    const notes = [`run ${log.runId}: BLOCKED before agent work — ${scopeCfg.reason}`];
    finish(cfg, issue.id, blocked, notes);
    return {
      issueId: issue.id,
      title: issue.title || '',
      outcome: blocked.status,
      branch: ws.branch,
      pushed: false,
      prUrl: null,
      attempts: 0,
      pauses: 0,
      activeSeconds: 0,
      diffLines: 0,
      scope: { ok: false, disallowedPaths: [], reason: scopeCfg.reason },
      attemptNotes: notes,
    };
  }
  const scopePolicy = scopeCfg.policy;
  const admission = admitScope({ issue: { description: exported.markdown }, policy: scopePolicy });
  if (!admission.ok) {
    const blocked = { status: 'failed', beads: 'blocked' };
    log.error(tr, `file-scope gate refused the task before any agent work (${scopePolicy} policy): ${admission.reason} — nothing launched, nothing pushed, no PR (§4.5)`);
    const notes = [`run ${log.runId}: BLOCKED by the file-scope gate before agent work — ${admission.reason}`];
    finish(cfg, issue.id, blocked, notes);
    return {
      issueId: issue.id,
      title: issue.title || '',
      outcome: blocked.status,
      branch: ws.branch,
      pushed: false,
      prUrl: null,
      attempts: 0,
      pauses: 0,
      activeSeconds: 0,
      diffLines: 0,
      scope: { ok: false, disallowedPaths: [], reason: admission.reason },
      attemptNotes: notes,
    };
  }

  // ---- run the task, pausing and resuming across usage windows (§4.7) ----
  // Active time accumulates across relaunches; paused time never counts (§4.6).
  let exec;
  let artifacts;
  let activeMs = 0;
  // PER TASK, and it stays per task: `pauses` counts this task's RELAUNCHES and is what
  // the manifest row reports. The wait-cycle count it used to carry alongside is a
  // different quantity and now lives on the run-level gate, once for the whole run (§7).
  let pauses = 0;
  // §4.12 (repo-xwx): the image this launch runs. Read before EACH launch, so a relaunch
  // after a rate-limit park records the image it actually used rather than one read once
  // up front; the row carries the id read before the LAST launch. Evidence only.
  let imageId = null;
  for (;;) {
    const remainingMinutes = cfg.wallClockMinutes - activeMs / 60000;
    if (remainingMinutes <= 0) {
      log.error(tr, 'active wall-clock budget exhausted across relaunches');
      exec = { exitCode: 'killed', killed: true, durationMs: 0 };
      artifacts = collectArtifacts(ws.dir, taskDir);
      break;
    }
    imageId = inspectImageId(cfg, log, tr);
    exec = await executeTask(cfg, issue, taskDir, log, tr, ws, token, remainingMinutes);
    activeMs += exec.durationMs || 0;
    if (exec.durationMs !== undefined) {
      log.info(tr, `container ran ${Math.round(exec.durationMs / 1000)}s` +
        `${exec.killed ? ' (killed at budget)' : ''}; active total ${Math.round(activeMs / 1000)}s`);
    }
    artifacts = collectArtifacts(ws.dir, taskDir);

    if (exec.exitCode !== 20) break;                       // not a rate limit — done

    pauses += 1;
    log.info(tr, `rate limit hit (pause ${pauses}) — parking the task; issue stays in_progress`);
    // The park is RUN-LEVEL (§7): the FIRST exit 20 of the run opens one shared wait, on
    // that task's reported reset time, and every later reporter — this one included —
    // joins it rather than sleeping against the same window on its own. Joining never
    // extends it: if the window is still closed when it ends, the relaunched tasks exit 20
    // again and open a fresh one. Nothing already running is killed; a container whose
    // window is genuinely closed exits 20 by itself.
    const waited = await gate.reportLimit(artifacts.status, tr);
    if (!waited.resumed) {
      log.error(tr, `giving up on the pause: ${waited.reason}`);
      break;                                               // stays exit 20 -> paused
    }
    log.info(tr, 'relaunching in a fresh container against the same workspace (attempt counter carries over)');
  }
  if (pauses) log.info(tr, `task resumed across ${pauses} usage-window pause(s)`);
  // §4.3 (repo-xwx): the container skipped its own final re-verification because the docs
  // phase left the certified tree untouched. Logged so the minutes it saved — and the fact
  // that a second verification did NOT happen — are visible where a human already looks.
  if (artifacts.status && artifacts.status.finalVerification === 'skipped-unchanged') {
    log.info(tr, 'final re-verification skipped: the docs phase left the verified tree unchanged');
  }
  let outcome = outcomeFor(exec.exitCode, artifacts.verify);
  const commits = hasCommits(ws.dir, ws.forkPoint);
  log.info(tr, `branch ${ws.branch}: ${commits ? 'has commits (push candidate)' : 'no commits (nothing to push)'}`);

  // Exit 0 claims a success; the artifacts have to back it (change-log row `done-earned`).
  // Without them it is an internal error — blocked for a human, never a closed issue that
  // silently leaves the queue with no work behind it (STATUS defect 15).
  const unearned = missingSuccessEvidence(outcome, {
    status: artifacts.status, verify: artifacts.verify, hasCommits: commits,
  });
  if (unearned) {
    log.error(tr, `exit ${exec.exitCode} claimed ${outcome.status} without the evidence for it ` +
      `(${unearned}) — treated as an internal error`);
    outcome = { status: 'failed', beads: 'blocked' };
  }

  // ---- final file-scope gate (§4.5, repo-cl9): the HOST decides whether the branch may
  // leave the machine. The policy is read from the FORK-POINT config (never the worktree,
  // so an in-run edit cannot widen it); a `required` target needs one valid, safe
  // `Allowed implementation files:` list, and even a legacy target enforces a list when
  // one is present. A violation is a narrow exception to "push WIP on failure" (§4.5):
  // local evidence is kept and the run report names the offending paths, but the
  // unauthorized bytes are pushed nowhere and the issue is blocked. Run even with ZERO
  // commits (§4.5, repo-cl11): an out-of-scope change left uncommitted in the worktree —
  // `git status` sees it though `git diff <fork> HEAD` does not — must still block, so an
  // agent cannot smuggle an unauthorized edit past the gate simply by not committing it. A
  // genuinely clean zero-commit branch reports no changed paths and passes exactly as
  // before, while the earned-success gate separately rejects a success with no commits. ----
  const scope = checkScope({ dir: ws.dir, forkPoint: ws.forkPoint, issue: { description: exported.markdown }, policy: scopePolicy });
  if (!scope.ok) {
    keepWorkspace = true;
    keepReason = ' (file-scope block — retained for review)';
    outcome = { status: 'failed', beads: 'blocked' };
    log.error(tr, `file-scope gate blocked the branch (${scopePolicy} policy): ${scope.reason || (scope.disallowedPaths || []).join(', ')} — nothing pushed, no PR (§4.5)`);
  }

  // ---- held-back tests (§4.4, change-log row `held-back-tests`): the last word on a
  // success. The set lives on the remote under `refs/pipeline/heldback/<issue-id>`, never
  // enters the task workspace, and is run by the HOST after the container has exited — so
  // the agent can neither read the tests it is judged by nor edit them. runHeldBack is
  // deterministic scaffolding and always resolves (hard rule 7); its answer is read here
  // and nowhere else.
  //
  // It is asked ONCE, and only for a task that has otherwise earned its success: the
  // outcome is `done` or `partial`, the success evidence is complete, and the file-scope
  // gate passed. Anything else has already failed on its own terms, and asking a remote —
  // let alone launching a second container — to re-decide a verdict that cannot change is
  // work for no answer. A `stuck` task never even has the remote consulted.
  //
  // A `fail` or a missing verdict overrides the outcome to `failed` and blocks the issue,
  // from `done` and from `partial` alike: a held-back set that did not pass has not proved
  // the task, and a set that gave NO verdict has not proved it either — reading silence as
  // success is exactly the publication this gate exists to prevent. `exitCode` is left as
  // the container reported it, and there is no relaunch: the container did what it was
  // asked, and nothing it could do differently is known from here (§3.3 — a spec the agent
  // cannot see is a result to report, not a thing to retry).
  //
  // Publishing then proceeds as for any other failed task: the branch is pushed when the
  // remote can be reached so the work is reviewable, and no pull request is opened.
  let heldBack = null;
  let heldBackNote = '';
  if (!unearned && scope.ok && (outcome.status === 'done' || outcome.status === 'partial')) {
    heldBack = await runHeldBack(cfg, { ws, issueId: issue.id, runId: log.runId }, log, tr);
    // The `heldBack &&` is not defensive about the contract — H1 and H2 settled that this
    // always resolves to an object — but about where this line sits: inside the task body,
    // after the container has exited and before the outcome is written. A throw here takes
    // out the worker and, with it, the run's manifest, which is the one thing a held-back
    // step must never cost (and the row spread below reads the same value the same way).
    if (heldBack && (heldBack.result === 'fail' || heldBack.result === 'error')) {
      // The reason code may travel in the run log — that artifact stays on the host. The
      // held-back output may not travel even here: run.log is copied into reports and
      // pasted into chats, and the output names the checks and the files behind them.
      log.error(tr, `held-back result: ${heldBack.result}`
        + `${heldBack.reason ? ` (${heldBack.reason})` : ''}`
        + ` — outcome overridden to failed (it was ${outcome.status}); the branch is still`
        + ' pushed for review where the remote can be reached, and no PR is opened (§4.4)');
      outcome = { status: 'failed', beads: 'blocked' };
      heldBackNote = heldBackNoteFor(log.runId, heldBack.result);
    }
  }

  // ---- memory out-channel (§3.6): file the agent's proposed notes, host as sole
  // Beads writer. Which outcomes qualify is memory.js's rule, not the runner's —
  // shouldFileMemory() states it once, where a Docker-free test can reach it.
  // Non-fatal by construction: it never throws and never touches the outcome.
  if (shouldFileMemory(outcome.status)) {
    const mem = fileMemoryNotes(cfg, issue.id, artifacts.status);
    if (mem.filed) log.info(tr, `memory: filed ${mem.filed} note(s) via bd remember`);
    for (const err of mem.errors) log.error(tr, `memory: could not file a note — ${err}`);
  }

  // ---- publish: push what exists, PR what passed (§4.5, T16) — but a scope violation
  // publishes NOTHING (§4.5, repo-cl9). The evidence stays local; only the run report and
  // the Beads note carry the offending paths off the machine. ----
  const published = scope.ok
    ? publish(cfg, {
      ws,
      outcome,
      hasCommits: commits,
      issueMarkdown: exported.markdown,
      status: artifacts.status,
      verify: artifacts.verify,
      issue,
      runId: log.runId,
      // §4.4: the result this task already has, handed on unchanged. A pull request is only
      // ever opened for a `pass` (a fail or a missing verdict overrode the outcome above), so
      // this is how the one line that says so reaches the body.
      heldBack,
    }, log, tr)
    : { pushed: false, branch: ws.branch, prUrl: null };
  branchPushed = published.pushed;

  const notes = attemptNotes(log.runId, outcome, artifacts.status, ws.memoryCount);
  if (unearned) notes.push(`exit ${exec.exitCode} without success evidence: ${unearned}`);
  // Its own note, so it is one line of the issue's history rather than a clause appended to
  // the attempt log — and exactly one note mentions the held-back step at all.
  if (heldBackNote) notes.push(heldBackNote);
  if (!scope.ok) {
    const detail = scope.disallowedPaths.length
      ? `unauthorized paths NOT pushed: ${scope.disallowedPaths.join(', ')}`
      : (scope.reason || 'the required file-scope list is missing or unsafe');
    notes.push(`run ${log.runId}: BLOCKED by the file-scope gate — ${detail}`);
  } else if (published.prUrl) notes.push(`PR: ${published.prUrl}`);
  else if (published.pushed) notes.push(`branch pushed for review: ${ws.branch} (no PR — ${outcome.status})`);
  finish(cfg, issue.id, outcome, notes);

  log.info(tr, `task finished: exit ${exec.exitCode} -> ${outcome.status}` +
    (outcome.beads ? ` (issue ${outcome.beads})` : ' (issue stays in_progress)'));
  const v = artifacts.verify;
  const verifiedCommit = verifiedCommitFor(ws.dir, outcome.status, artifacts.status);
  const row = {
    issueId: issue.id,
    title: issue.title || '',
    outcome: outcome.status,
    exitCode: exec.exitCode,
    branch: ws.branch,
    pushed: published.pushed,
    prUrl: published.prUrl || null,
    attempts: ((artifacts.status && artifacts.status.attempts) || []).length,
    pauses,
    activeSeconds: Math.round(activeMs / 1000),
    diffLines: diffLines(ws.dir, ws.forkPoint),
    ...(artifacts.status && artifacts.status.changeSummary ? { changeSummary: artifacts.status.changeSummary } : {}),
    ...modelFacts(cfg, artifacts.status),
    // §4.3/§4.12 (repo-xwx): the two facts a finished task's record carries for a target's
    // own host-side check. Both are evidence only — omitted rather than guessed.
    ...(verifiedCommit ? { verifiedCommit } : {}),
    ...(imageId ? { imageId } : {}),
    // §4.4: the held-back verdict, exactly as runHeldBack returned it — including the
    // output tail, which lives here and in the run report and reaches no Beads note. A
    // task that was never asked (it had already failed) and a task whose remote carries no
    // held-back set (`absent`) both carry no such key, so a row written before held-back
    // tests existed and a row for a project that has none read identically.
    ...(heldBack && heldBack.result !== 'absent' ? { heldBack } : {}),
    ...(v ? {
      verification: {
        acceptance: v.acceptance,
        // §4.4 (repo-cl9): the required build gate's verdict, carried so the report can
        // display build evidence. Omitted when the target declares no buildCommand.
        ...(v.build && v.build !== 'absent' ? { build: v.build } : {}),
        regressions: v.regressions,
        ...(v.acceptanceOutput ? { evidence: String(v.acceptanceOutput).slice(-1500) } : {}),
        ...(v.build === 'fail' && v.buildOutput ? { buildEvidence: String(v.buildOutput).slice(-1500) } : {}),
      },
    } : {}),
    ...(artifacts.status && artifacts.status.stuckState ? { stuckState: artifacts.status.stuckState } : {}),
    // §4.5 (repo-cl9): the file-scope gate's verdict, carried onto the manifest so the run
    // report can name the offending paths. Present only when the gate blocked the branch.
    ...(!scope.ok ? { scope: { ok: false, disallowedPaths: scope.disallowedPaths, ...(scope.reason ? { reason: scope.reason } : {}) } } : {}),
    // §3.7: the agent's "this spec is wrong" channel. Carried onto the manifest so the
    // report and the PR body can surface it — evidence only, and deliberately NOT part of
    // `scrutinyKey`, because a concern that could reorder the report would be a gate (§3.5).
    ...(artifacts.status && Array.isArray(artifacts.status.specConcerns)
      && artifacts.status.specConcerns.length
      ? { specConcerns: artifacts.status.specConcerns } : {}),
    attemptNotes: notes,
  };

  return row;
  } finally {
    // A file-scope block retains its local evidence. Every completed or interrupted task
    // otherwise disposes its clone, including paths that throw before the normal return.
    // Retain the clone when it still holds the only copy of committed or uncommitted work.
    if (!keepWorkspace) {
      const reason = recoveryReason(ws.dir, ws.forkPoint, branchPushed);
      if (reason) {
        keepWorkspace = true;
        keepReason = ` (${reason} — retained for recovery)`;
      }
    }
    if (keepWorkspace) {
      log.info(tr, `workspace kept at ${ws.dir}${keepReason}`);
    } else {
      const removed = discard(ws.dir);
      if (removed.ok) log.info(tr, `workspace removed: ${ws.dir}`);
      else log.error(tr, `workspace cleanup failed at ${ws.dir}: ${removed.error}`);
    }
  }
}

// ---- the task loop, start to finish (§4.12) ---------------------------------------
// Everything between "what is ready" and "what happened": read the queue, apply the
// endpoint-mode held-back requirement, drain what remains through the worker pool, and
// write the two artifacts a human reads in the morning.
//
// It is a function rather than a stretch of main() for one reason: main() sits behind the
// credential gate and the Docker preflight, neither of which has a test seam, so nothing
// in it can be executed by a Docker-free suite. Everything here reaches Beads, git, the
// forge and the container through seams, so all of it can.
//
// Two rules travel with that, and both are checked on the source text because they are
// what makes it executable at all: it never calls `process.exit` — it RESOLVES, and main()
// decides what an unreadable queue costs the process — and it never touches the network
// scripts, which reach Docker by name with no seam of their own.
//
//   { ok: true, manifest, reportFile }   the queue was read and drained
//   { ok: false, error }                 the queue could not be read; neither file written
async function runQueue(cfg, log, token, gate, startedAt) {
  const t = `${log.runId}/preflight`;

  const q = readyQueue(cfg);
  if (!q.ok) {
    log.error(t, `cannot read the Beads ready queue: ${q.error}`);
    return { ok: false, error: q.error };
  }
  // The queue as Beads reported it, before any requirement below thins it: a reader of the
  // log should see everything that was ready, including what this run declined to launch.
  log.info(t, queueSummary(q.issues, q.skipped));

  // ---- the endpoint-mode held-back requirement (§4.4) ----
  // In endpoint mode a task is only launched when the remote already advertises a held-back
  // set for it. The remote is asked ONCE, here, before the first container starts — not per
  // task — so the answer every task is judged against is one snapshot taken at one instant,
  // and a set pushed or deleted while the run is draining cannot make two tasks of the same
  // run disagree about what the rules were.
  //
  // A skipped task is LEFT ALONE: no Beads call names it, no workspace is prepared for it,
  // no container starts for it. It is named once in the log and once in the manifest, and
  // the issue stays `open` for the next run. Skipping one never stops the ones after it.
  //
  // Default mode asks nothing and skips nothing: a run on the subscription route is the
  // pipeline exactly as it was before this requirement existed.
  let issues = q.issues;
  const skipped = [];
  if (cfg.modelEndpoint) {
    const answer = listHeldBackIds(cfg.targetRepoRemote);
    let blanketReason = null;
    if (!answer.ok) {
      // git's own message is evidence for a human and goes to the run log alone — it names
      // the remote and whatever the transport had to say about it, and neither the manifest
      // nor the report is the place for a third party's words about this host's plumbing.
      log.error(t, `held-back check failed: ${answer.error}`);
      blanketReason = SKIP_CHECK_FAILED;
    }
    const held = new Set(answer.ok ? answer.ids : []);
    const launch = [];
    for (const issue of issues) {
      // Compared exactly: a neighbouring issue's set is not this one's (repo-gvm-note-2).
      const reason = blanketReason || (held.has(issue.id) ? null : SKIP_NO_HELD_BACK);
      if (!reason) { launch.push(issue); continue; }
      log.error(log.trace(issue.id), `skipped ${issue.id}: ${reason}`);
      skipped.push({ issueId: issue.id, title: issue.title || '', reason });
    }
    issues = launch;
  }

  // Every task is the same body; `concurrency` (default 1) decides how many of them are
  // in flight at once, and the drain hands back one row per queued issue in READY-QUEUE
  // ORDER — so the manifest reads the same at any depth. A row is null only where the
  // issue could not be claimed and nothing ran.
  const drained = await drainQueue(issues, (issue) => runOneTask(cfg, issue, log, token, gate), cfg.concurrency);
  const results = drained.filter(Boolean);

  if (gate.waits) {
    log.info(t, `run-level rate-limit park: ${gate.waits} shared wait(s), ${gate.cycles} cycle(s) spent` +
      `${gate.exhausted ? ' — the run-level pause cap fired; refused tasks stay open for the next run' : ''}`);
  }
  log.info(t, `queue drained: ${results.map((r) => `${r.issueId}=${r.outcome}`).join(', ') || '(nothing ran)'}`);

  // ---- manifest + report (§4.9, §4.12) ----
  const { manifest } = writeManifest(log.dir, {
    runId: log.runId,
    startedAt,
    finishedAt: new Date().toISOString(),
    targetRepo: cfg.targetRepoRemote,
    // The CONFIGURED (or defaulted) setting, not the observed peak in flight: what the run
    // was allowed to do is the thing a later reader needs to interpret its wall clock.
    concurrency: cfg.concurrency,
    tasks: results,
    // Omitted entirely when nothing was skipped, so a default-mode manifest and one written
    // before the requirement existed read identically.
    ...(skipped.length ? { skipped } : {}),
  });
  const reportFile = writeReport(log.dir, manifest);
  log.info(t, `run report: ${reportFile}`);

  return { ok: true, manifest, reportFile };
}

async function main() {
  const args = parseArgs(process.argv);

  let cfg;
  try {
    cfg = loadConfig(args.config);
  } catch (e) {
    console.error(`runner: ${e.message}`);
    process.exit(2);
  }

  const log = startRun(REPO_ROOT, process.env.RUN_ID);
  const startedAt = new Date().toISOString();
  const t = `${log.runId}/preflight`;
  log.info(t, `run started (config: ${cfg.configPath})`);
  log.info(t, `target: ${cfg.targetRepoPath} -> ${cfg.targetRepoRemote}`);

  // ---- the run's one credential (§6, §4.8; change-log row `model-endpoint`) ----
  // A run is in endpoint mode or in default mode, decided once, by the presence of
  // `modelEndpoint`. The gate is the FIRST thing after the config loads and sits ahead of
  // preflight — so ahead of the project lock and of every Beads call — because a run that
  // cannot authenticate has nothing useful to do and should touch nothing on the way out.
  // The two branches never fall back to each other: an endpoint-mode run with no key is
  // refused by name even when a subscription token happens to be present, since accepting
  // whichever credential is lying around is how a run ends up with two routes out.
  // Whichever one is loaded travels on as `token` — one name, one value, one route.
  let token;
  if (cfg.modelEndpoint) {
    token = loadEndpointKey(REPO_ROOT);
    if (!token) {
      log.error(t, 'no PIPELINE_ENDPOINT_KEY (.env.pipeline or environment) — tasks cannot authenticate to the configured model endpoint');
      process.exit(2);
    }
    // The address, never the key: this line is written to run.log.
    log.info(t, `endpoint-mode key loaded (endpoint ${cfg.modelEndpoint.url}, model ${cfg.modelEndpoint.model} as named in the run config)`);
  } else {
    token = loadToken(REPO_ROOT);
    if (!token) {
      log.error(t, 'no CLAUDE_CODE_OAUTH_TOKEN (.env.pipeline or environment) — tasks cannot authenticate');
      process.exit(2);
    }
    log.info(t, 'subscription token loaded');
  }

  const pre = preflight(cfg, REPO_ROOT, log);
  if (!pre.ok) {
    log.error(t, `PREFLIGHT FAILED — no tasks launched: ${pre.reason}`);
    // A run refused by the project lock started nothing (§4.12): the lock is the first
    // gate, so there is no network of ours to tear down — and tearing one down here would
    // be acting on plumbing that belongs to the run that holds the lock. Every other
    // preflight failure has already released the lock itself.
    if (!pre.locked) networkDown(REPO_ROOT, cfg);
    process.exit(1);
  }
  // The lock is ours from here to process exit. Registered once, at the point it becomes
  // true, so every later way out — the queue-read abort below, an unexpected throw, the
  // normal end — leaves the project free for the next run rather than a stale lock for it
  // to take over (§4.12). Best effort by construction: a process killed outright runs no
  // handler, which is exactly the case takeover exists for.
  process.on('exit', () => {
    try { releaseLock(REPO_ROOT, cfg.targetRepoPath); } catch { /* never mask the real exit */ }
  });
  log.info(t, `preflight passed${pre.recovered.length ? ` (recovered: ${pre.recovered.join(', ')})` : ''}`);

  if (args.dryRun) {
    log.info(t, 'dry run: stopping before the task loop');
    networkDown(REPO_ROOT, cfg);
    log.info(t, `run finished; artifacts in ${log.dir}`);
    return;
  }

  // ---- the task loop (§4.12): drain the ready queue, one container per task ----
  // ONE park for the whole run (§7). A usage limit belongs to the subscription window, not
  // to a task, so the gate holds the single shared wait and the single run-level cycle cap
  // that every task in the drain reports into and waits behind. It is built HERE, once, and
  // handed in: runQueue works a queue, it does not own the run's rate-limit policy.
  const gate = createPauseGate(cfg, log, { token });
  const drain = await runQueue(cfg, log, token, gate, startedAt);
  if (!drain.ok) {
    networkDown(REPO_ROOT, cfg);
    process.exit(1);
  }

  networkDown(REPO_ROOT, cfg);
  log.info(t, `run finished; artifacts in ${log.dir}`);
}

// Guarded, so `require('runner/run.js')` runs NOTHING and the scheduler above is reachable
// to a Docker-free test (§7). main() cannot run in a task container anyway — it sits behind
// loadToken and a Docker preflight that always fails there — and every caller in this repo
// invokes this file as `node runner/run.js`, so the guard costs nothing.
if (require.main === module) {
  main().catch((e) => {
    console.error(`runner: unexpected failure — ${e && e.stack ? e.stack : e}`);
    process.exit(3);
  });
}

// `executeTask` is exported for the same reason: its PIPELINE_EXEC_STUB branch is the one
// path a Docker-free suite can execute, and "the stub path does not block the event loop"
// is exactly the kind of thing that regresses silently back to spawnSync.
// `runOneTask` is exported for the same reason again: everything it reaches — Beads, git,
// gh, the container — is behind a seam (PIPELINE_BD_CMD, targetRepoRemote, PIPELINE_GH_CMD,
// PIPELINE_EXEC_STUB), so "a refused task never touches Beads" and "an exit-20 task reports
// to the gate exactly once" are both provable without Docker.
// `runQueue` is exported for the strongest version of the same reason: it is the whole
// queue loop, and every requirement it applies — which tasks launch, which are skipped and
// why, what the manifest says about both — is invisible from inside a working run.
module.exports = {
  drainQueue, executeTask, runOneTask, runQueue,
};
