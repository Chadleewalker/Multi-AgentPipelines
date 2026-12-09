# Planning draft — held-back tests and full requirement coverage (2026-12-09)

**Status: draft for Chad's review. Nothing is decided, written into `DESIGN.md`, frozen,
committed or run.** This file proposes two changes and asks four questions (at the end). The
task specs and their acceptance tests are written only after those are answered.

**Update 2026-12-09:** Chad answered all four open questions (yes to each; see the end).
Change 1 is written, uncommitted, in `PLANNING.md` (steps 4 and 5), `advisors/testability.md`
(one added check) and `DESIGN.md` (§3.2, change-log row `requirement-coverage`); the change-log,
planning-playbook, critic-charter and publication checks pass. Waiting for Chad's approval to
commit. Change 2 is not started: its design amendment and task specs come next.

No real machine address or model folder path appears in this file; this repository is public.

## Next steps

1. Chad reviews this draft and answers the open questions at the end, one at a time.
2. Write the design amendment into `DESIGN.md` with its change-log row, interactively, and run
   `bash scripts/test-changelog.sh`.
3. Change 1 (planning rule): edit `PLANNING.md` and the testability critic's instructions,
   interactively. No pipeline task is needed.
4. Change 2 (held-back tests): draft the task specs below in full, write their acceptance
   tests, run the spec lint, the allowed-files check and the freeze gate.
5. Report the freeze-gate results to Chad; freeze on his approval.
6. Commit, push and the pipeline runs each on Chad's go-ahead.
7. Afterwards: repeat the three hardest trial tasks on the throwaway project with held-back
   tests switched on, to prove the mechanism on a real run.

## Why

The trial of the local model ("Beam") on 2026-12-02 and 2026-12-03 found this (full record:
`docs/findings-draft-2026-12-02-beam-limits.md`):

- Beam passed the pipeline's frozen tests in 37 of 38 runs.
- On the three hardest tasks, 4 of its 9 passing runs were wrong when checked by hand with
  tests the model had not seen. Claude was right in all 3 of its runs.
- Every miss was a requirement that was written in the task text but that no frozen test
  exercised. Beam never edited a test and never failed one.

The pipeline's guarantee is "the frozen tests pass and were not altered". That guarantee held
every time. The gap is in what it does not cover: the coding agent can read and run the frozen
tests, so a model that stops as soon as they pass can skip anything they do not check, and the
pipeline reports the task as done.

## What is proposed

Two changes. They close the same gap from two sides.

| | Change 1: planning rule | Change 2: held-back tests |
|---|---|---|
| What it is | Every requirement in a task must be tied to a frozen test, or marked as untested with a reason | A second set of tests the coding agent cannot read, run by the pipeline after the frozen tests pass |
| What it changes | The written planning procedure and one critic's instructions | Pipeline code: a new step after the task container exits |
| Applies to | Every task, any model | Required for endpoint-mode runs; optional for Claude runs |
| What it catches | Requirements the planner forgot to test | A model that builds to the visible tests and not to the task; also planner gaps that Change 1 missed |
| Its limit | Depends on the planner and a critic not missing a sentence | Costs more test-writing; a faulty held-back test fails correct work |

Change 1 is cheap and should be done regardless. Change 2 is the only one that shows which kind
of model did the work.

## Change 1 — every requirement gets a test

### Today

`PLANNING.md` step 4 pairs each numbered "Done means" criterion with a test, and each test
with a criterion. It does not check the other direction of the spec: a sentence in the
Description or Constraints that never became a numbered criterion. That is where all four of
Beam's misses sat.

### Proposed rule

- Every statement of required behaviour in the Description and Constraints is covered by a
  numbered "Done means" criterion.
- A statement that is deliberately not tested is marked `[untested: <reason>]` in the spec, so
  the gap is visible at the approval pass and counted, the same way `[guard]` labels are
  counted today.
- The testability critic (the review agent that already checks that criteria can be tested)
  gets one more instruction: list every requirement statement in the spec and the criterion
  that covers it; any statement with no criterion and no `[untested]` mark is a finding.

### What it will not do

It cannot be fully mechanical. Deciding what counts as "a statement of required behaviour" is
a reading judgement, so it is done by the critic and the planner, not by the spec lint (the
script that checks a spec's form).

## Change 2 — held-back tests

### How it works

1. **At planning**, Claude writes two test sets for a task from the spec, before any code
   exists:
   - the **frozen tests**, as today, in `tests/acceptance/<issue-id>/` on the project's main
     branch, visible to the coding agent;
   - the **held-back tests**, a smaller set that covers the same numbered criteria with
     different inputs, boundary cases and error cases.
2. **Storage.** The held-back tests are committed to the target project's repository under a
   separate git ref (a named pointer to a commit) outside the normal branches, proposed as
   `refs/pipeline/heldback/<issue-id>`, and pushed. An ordinary clone (copy) of a repository
   fetches branches and tags only, so the task's workspace does not contain them. They still
   travel between Chad's two PCs and have history like any other commit.
3. **During the task**, nothing changes. The container never holds the held-back tests.
4. **After the container exits with the frozen tests passing**, the runner (the host program
   that drives a run) fetches the held-back ref and starts a second, short-lived container
   from the same image, with:
   - the finished workspace mounted,
   - the held-back tests mounted read-only,
   - no model credentials and no network,
   - no coding agent in it at all.
   It runs the project's `verifyCommand` against the held-back tests.
5. **Outcome.**
   - Held-back tests pass: the task is done as today, and the pull request says the held-back
     tests passed.
   - Held-back tests fail: the task does not pass. The branch is pushed for review as with
     any failed task, no pull request is opened, and the run report shows the held-back
     output (corrected 2026-12-09: the runner cannot map output to criterion numbers).

### Why a second container and not the existing verifier

The verifier (the pipeline's checking step) runs inside the task container, on the same
workspace the coding agent has just been working in. Anything present in that container while
the agent runs is readable by the agent. Keeping the held-back tests out of the container
until the agent is gone is the only arrangement where "cannot read" is true by construction
and not by instruction.

### Decisions inside this change, with my recommendation

- **No retry on a held-back failure, in the first version.** Today a failed frozen test is
  fed back to the agent, which tries again (up to three attempts). Doing the same with
  held-back output would show the agent the held-back tests, and after one such round they
  are ordinary visible tests. So a held-back failure ends the task. The cost is a lower
  completion rate: on the trial's hardest tasks roughly 4 in 9 Beam runs would have ended as
  failed and needed a rerun or Claude. That is the honest number, and I would measure it
  before adding any retry.
- **Required in endpoint mode.** A run whose config names a model endpoint refuses, before
  anything starts, to run a task that has no held-back ref. Claude-subscription runs use
  held-back tests when the task has them and run as today when it does not.
- **The freeze gate covers both sets.** Before approval, the held-back set must also be red
  (failing) with no implementation present, with guards labelled and counted, exactly as the
  frozen set is checked today.
- **Tamper rule unchanged.** The frozen tests are still diffed against the fork point. The
  held-back tests need no tamper check because the agent never holds them.

### Likely tasks (specs to be drafted after the open questions)

1. **Held-back step in the runner.** Fetch the ref, run the second container, record the
   result in the run manifest (`run.json`), map the outcome, show it in the run report and
   the pull request text.
2. **Planning tooling.** A script that commits a held-back test folder to its ref and pushes
   it; freeze-gate support for a held-back set; the endpoint-mode refusal at preflight (the
   checks a run makes before starting any task).

`PLANNING.md`, `ONBOARDING.md` and `DESIGN.md` text changes ride with the design amendment,
interactively.

## Design amendment (to be written interactively, before any task is frozen)

- `DESIGN.md` §3.1: a fourth row in the levels table, "Held-back tests", home
  `refs/pipeline/heldback/<issue-id>`, frozen at approval, never present in a task workspace.
- §3.2: the planning rule of Change 1 and the `[untested]` label.
- §4.4: the held-back step, where it runs, what it may and may not feed back.
- §4.5, §4.9, §4.11: the outcome for a held-back failure in publishing, the run report and the
  exit-code table.
- One change-log row, slug `held-back-tests`.

## What this will not do

- **It does not prove the work is correct.** Held-back tests are still tests written from the
  spec. A requirement missing from the spec is missing from both sets.
- **It does not make Beam better.** It makes the pipeline's "done" trustworthy for Beam, at
  the price of more tasks ending as failed.
- **It does not replace the human review of the pull request.**

## Risks

- **A faulty held-back test fails correct work, and the agent cannot object.** Today an agent
  that finds a wrong frozen test can file a spec concern. It cannot do that for a test it
  never sees. In the trial, 2 of about 110 hand-written held-out checks were faulty and had to
  be fixed. With no retry, each such fault costs a whole task run. Mitigation: the run report
  shows the failing held-back output to the human, who decides whether the test or the work
  is wrong; and held-back sets stay small.
- **Planning cost.** Roughly 20 to 30 percent more test-writing per task that carries a
  held-back set (my estimate from the trial, not measured in the pipeline).
- **Run time.** One more container start and one more test run per task; seconds to a few
  minutes, depending on the project's tests.
- **Leak by reuse.** Once a task has failed on held-back tests and a human has discussed the
  failure in the issue, a rerun's agent may read that discussion. Guidance needed: describe
  the failed requirement, never paste the held-back test.
- **Public repositories.** A held-back ref on a public repository is readable by anyone on
  GitHub. The task container has no network path to GitHub, so the agent still cannot fetch
  it; this must be confirmed for both network modes when the spec is written.

## Open questions for Chad

1. Should a held-back failure end the task with no retry, in the first version?
   (Recommended: yes.) **Answered 2026-12-09: Chad replied "ok"; taken as yes, no retry.**
2. Should held-back tests be required for every endpoint-mode run, and optional on the Claude
   subscription? (Recommended: yes.) **Answered 2026-12-09: yes.**
3. Is storing them in the target project's own repository, under a separate ref, acceptable?
   (Recommended: yes. The alternative is a folder on the PC only, which does not travel
   between your two machines.) **Answered 2026-12-09: yes. The "container cannot reach GitHub"
   claim is still to be confirmed for both network modes before freezing.**
4. Should Change 1 (the planning rule) go ahead now, without waiting for Change 2?
   (Recommended: yes.) **Answered 2026-12-09: yes. Text edits to be shown to Chad before any
   commit.**

---

# The tasks (drafted 2026-12-09, after the criteria were drafted against the code)

**Status of this part: draft. No issue exists, no test is written, nothing is frozen.** Three
fresh-context reviewers each read the runner code and drafted criteria for one of the three
"likely tasks" above. Their drafts came back with 31, 17 and 18 criteria against the playbook's
3 to 6 per task, so the work is re-cut here into eight small tasks. Their full reports,
including file and line references, are working notes in `runs/planning/heldback/` (git-ignored).

Changes to the proposal above that came out of reading the code:

- **The run report shows the held-back output, not criterion numbers.** The runner cannot map
  test output to a numbered criterion.
- **A task with no held-back tests leaves no trace in its manifest row.** A frozen test pins
  that row's exact keys, so "absent" is a run-log line only.
- **If the remote cannot be asked whether held-back tests exist, the task fails.** Otherwise an
  outage at that moment would read as "no held-back tests" and pass silently. This changes one
  thing for tasks with no held-back tests: an outage at that moment used to leave the task
  done with its branch unpushed; it now ends failed and blocked.
- **The time cap is a fixed 15 minutes**, the same as the verifier's own cap. No new setting.
- **The endpoint-mode check sits where the run reads its queue**, not in the code that runs one
  task: two frozen tests run one task in endpoint mode with no held-back tests and require it to
  pass.
- **A clone from a folder on the same PC would carry the held-back commit.** Fixed by task H0.
- **The storage tool has no `check` command in this version.** `git ls-remote` answers it.
- **Confirmed:** the task container reaches only Anthropic's addresses (subscription) or only
  the named endpoint (endpoint mode). It cannot reach the git host in either.

Order and dependencies: H0 alone. H1 → H2 → H3 → H4 → H5 (each changes files the next one
builds on). H6 → H7, independent of the rest. Design reference for all: `DESIGN.md` §3.1
("Held-back tests") and §4.4 ("Held-back tests are run by the host"), change-log row
`held-back-tests`.

In every task: no new dependencies; the frozen acceptance tests are never edited; tests are
plain Node scripts that build throwaway git repositories and use the existing stubs for Beads,
the task container, the forge and Docker. None needs Docker, a network or `bd`.

## H0 — a task workspace never contains the held-back commit (trivial)

**Issue `repo-7sa`, parked (`deferred`). Acceptance test written at
`tests/acceptance/repo-7sa/test.js`, uncommitted. Freeze gate 2026-12-09: RED with the control
green (exit 0); 4 guards for this spec; 1 untested mark. Proven able to pass: with the one-word
fix applied temporarily, every check except the unit-suite wiring check turned green; the fix
was then removed. Not frozen: waiting for Chad's approval.**

### Description

The workspace the runner prepares for a task (`prepare()` in `runner/workspace.js`) contains
only what the remote's branches and tags reach, also when the configured remote is a plain
folder path on the same machine. Today a clone from such a path links the remote's whole object
store, so a commit stored under `refs/pipeline/heldback/<id>`, and the test files in it, are
readable inside the workspace's `.git` although no ref points at them. After this task neither
that commit nor any file that exists only in it is present in the workspace. The expected means
is git's `--no-local` clone option `[untested: the outcome is what matters and criterion 1 pins
it; any way of cloning that never brings those objects into the workspace is acceptable]`.

Workspace preparation is otherwise unchanged: the same returned fields, the same forced LF line
endings, tags still arrive, the task branch still takes the `-r2` suffix when its name is
already on the remote, and `.run/` is still excluded from commits. A new unit suite keeps the
check alive in the full test sweep.

### Constraints

Allowed implementation files: runner/workspace.js, tests/unit/workspace-no-local.test.js, scripts/test-workspace-no-local.sh, docs/STATUS.md.

- No new dependencies. The frozen acceptance tests are never edited.
- The unit suite is a plain Node script wrapped by the shell script; it needs no Docker, no
  network and no `bd`.

### Done means (tests in tests/acceptance/repo-7sa/)

Fixture: a bare repository in the system temp folder, given to `prepare()` as a plain folder
path, with one commit on `main`, a tag on that commit, and a second, unrelated commit under
`refs/pipeline/heldback/app-888` holding one test file. The test isolates itself from the
caller's git settings and sets the workspace-root and Beads seams itself.

1. `prepare()` returns `ok: true`, and in the returned workspace `git cat-file -e` exits
   exactly 1 for the held-back commit and for its test file's blob, while the same two commands
   exit 0 in the remote.
2. In that workspace no ref exists under `refs/pipeline/`, and the tag is present `[guard]`.
3. The returned object's keys are exactly `branch`, `defaultBranch`, `dir`, `forkPoint`,
   `memoryCount`, `ok`; `branch` is `task/app-888`, `defaultBranch` is `main`, `forkPoint` is
   the remote's `main` commit and the checked-out commit; `.run/issue.md` holds the issue text
   passed in; `.git/info/exclude` has a `.run/` line `[guard]`.
4. With the caller's global git config setting `core.autocrlf=true`, a committed file with LF
   line endings is byte-identical in the workspace `[guard]`.
5. When `task/app-888` already exists on the remote, the returned `branch` is
   `task/app-888-r2` `[guard]`.
6. `bash scripts/test-workspace-no-local.sh`, run with every `PIPELINE_*` variable removed,
   exits 0 and prints at least 3 lines starting `PASS` and none starting `FAIL`, counting both
   output streams. This proves the suite is wired in; criterion 1 is the proof of behaviour.

Guards: 4 (criteria 2 to 5). Untested marks: 1.

Critic findings (testability, one pass; full text in
`runs/planning/heldback/critic-testability-H0.json`) and what was done:

- Criterion 4 could be passed by an empty script → **accepted**: now criterion 6, with a
  minimum count of passing lines, both streams, seams removed, and labelled as a wiring check.
- Line-ending settings had no criterion → **accepted**: criterion 4, a guard under a hostile
  global setting.
- Return shape pinned only `forkPoint` → **accepted**: criterion 3 pins the exact key list.
- "`--no-local`" itself had no criterion → **accepted** as an `[untested]` mark; the outcome is
  pinned, the mechanism is left open.
- Fixture not pinned (plain path, no tag on the held-back commit, exit code, positive control,
  the test file's blob) → **accepted**: all five are in the fixture text and criterion 1.
- "Nothing else changes" was uncovered → **accepted** in part: tags, the `-r2` suffix and the
  `.run/` exclusion are now guards; `.run/memory.md` and removal of the workspace after a
  failed clone are **rejected** as criteria because existing suites already cover them
  (`tests/unit/workspace-cleanup.test.js`, the memory suite) and this change does not go near
  them.
- Inherited environment (git identity, default branch name, seams, ownership check on a
  fixture under the mounted workspace) → **accepted**: stated in the fixture text.

## H1 — run a held-back set against a branch (hard)

### Description

A new module `runner/heldback.js` exports `runHeldBack(cfg, { ws, issueId, runId, timeoutMs },
log, traceId)`, which resolves to a result object and is not yet called by the runner.

- It asks `cfg.targetRepoRemote` whether `refs/pipeline/heldback/<issueId>` exists, comparing
  the name exactly. When it does not, the result is `{ result: 'absent' }`, one log line
  containing `no held-back ref` is written, nothing is created on disk and Docker is not used.
- When it does, it fetches that ref from `cfg.targetRepoRemote` (never from the workspace
  clone's own `origin`, which a coding agent could have changed) into a new folder under the
  workspace root, outside the task workspace; makes a clean checkout of the commit at
  `refs/heads/<ws.branch>` in a second new folder there (not `HEAD`, no uncommitted files, no
  `.run/`); and reads `verifyCommand` from `pipeline.config.json` at the fork-point commit.
- It starts one container: `docker run --rm --name <name> --network none`, the clean checkout
  mounted at `/workspace`, the fetched `tests/heldback/<issueId>/` folder mounted read-only at
  `/workspace/tests/heldback/<issueId>`, working folder `/workspace`, image `cfg.image`, and the
  single command `sh -c "<verifyCommand> tests/heldback/<issueId>/"`. No credential, proxy or
  agent variable and no `/pipeline` mount is passed, and the Docker process itself is started
  without the runner's credential variables.
- Docker is reached through the existing `PIPELINE_DOCKER_CMD` seam when set, otherwise by
  spawning `docker` with `MSYS_NO_PATHCONV=1` `[untested: the unseamed path needs a real docker
  on PATH; proven by the interactive check after H3]`.
- Exit 0 is `pass`; any other exit except 125, 126 and 127 is `fail`. The result carries
  `commit` (the held-back commit), `testedCommit` (the branch commit) and, on `fail` when there
  was output, `output`: the last 1500 characters of combined standard output and error.
- The read-only mount shadows anything the branch committed at that path `[untested: done by
  Docker, which the test container lacks; criterion 4 checks the mount arguments and contents]`.

### Constraints

Allowed implementation files: runner/heldback.js, tests/unit/heldback.test.js, scripts/test-heldback.sh, docs/STATUS.md, docs/pipeline-diagram.md.

- No change to `runner/run.js`, `runner/container.js`, `runner/workspace.js`, `runner/config.js`.
- Temporary folders go under the workspace root (`PIPELINE_WORKSPACE_ROOT` or `workspaces/`),
  never the system temp folder.
- Only `cfg.targetRepoRemote` and `cfg.image` are read from the config; only `info` and `error`
  are used on the log.

### Done means (tests in tests/acceptance/<H1>/)

1. Remote without the ref (but with the decoys `refs/pipeline/heldback/app-8880` and the
   branch `refs/heads/refs/pipeline/heldback/app-888`): the result deep-equals
   `{ result: 'absent' }`, the Docker stub was never called, the workspace root has the same
   entries before and after, and a log line contains `no held-back ref`.
2. Ref present, stub exit 0: the result deep-equals `{ result: 'pass', commit: <ref SHA on
   cfg.targetRepoRemote>, testedCommit: <SHA of refs/heads/<ws.branch>> }`. With stub exits
   1, 2 and 137 the result is `fail` with the same two SHAs.
3. The stub's `run` arguments: start with `run`; contain `--rm`, `--name`, `--network` followed
   by `none`, `-w` followed by `/workspace`; exactly two `-v` values, one ending `:/workspace`
   and one ending `:/workspace/tests/heldback/app-888:ro`; no element contains `/pipeline`,
   `PROXY`, `ANTHROPIC`, `CLAUDE_CODE_OAUTH_TOKEN` or `PIPELINE_`; the last four elements are
   `cfg.image`, `sh`, `-c`, and `<fork-point verifyCommand> tests/heldback/app-888/` — the
   fork-point command even though the branch's own `pipeline.config.json` names a different
   one. With four credential variables set to sentinels in the caller's environment, the
   stub's own environment has none of them.
4. Mount contents, recorded by the stub. The fixture branch commits `work.txt` and
   `tests/heldback/app-888/planted.sh`, then leaves `HEAD` on another branch with a different
   `work.txt` and an uncommitted `stray.txt`; the workspace's `origin` is re-pointed at a decoy
   remote whose held-back ref is a different commit. The `/workspace` source holds the task
   branch's `work.txt` and no `stray.txt` or `.run`; the read-only source holds the real
   ref's test file, no `planted.sh`, and lies outside both the task workspace and the
   `/workspace` source; `commit` is the real remote's SHA, not the decoy's.
5. With a stub that prints `HEAD-MARK`, 5000 filler characters, then `TAIL-MARK` on standard
   error, and exits 1: `output` is at most 1500 characters, contains `TAIL-MARK`, not
   `HEAD-MARK`. With exit 0 the result has no `output` key.
6. `bash scripts/test-heldback.sh` exits 0 and prints no line starting `FAIL`.

Guards: 0. Untested marks: 2.

## H2 — a held-back run with no verdict, and cleanup (medium)

### Description

`runHeldBack` never throws and never reports `pass` or `absent` when it could not get a verdict.
Each such case resolves `{ result: 'error', reason }` with one fixed reason code:
`ref-unreadable` (the remote could not be asked), `fetch-failed`, `no-tests` (the ref's commit
has no file under `tests/heldback/<issueId>/`), `config-unreadable` (no `verifyCommand` at the
fork point), `checkout-failed`, `container-not-started` (Docker exit 125, 126 or 127, or Docker
could not be started), `timeout`, `internal`. The time cap is `timeoutMs`, defaulting to the
exported `HELDBACK_TIMEOUT_MS` (900000); at the cap the container is killed with
`docker kill <name>`. The container run does not block the runner's other timers. Both
temporary folders are removed afterwards whatever the result.

### Constraints

Allowed implementation files: runner/heldback.js, tests/unit/heldback.test.js, scripts/test-heldback.sh, docs/STATUS.md.

- H1's results for `absent`, `pass` and `fail` do not change.

### Done means (tests in tests/acceptance/<H2>/)

1. One fixture per reason, each resolving `result: 'error'` with that `reason` and no `run`
   call to the Docker stub: remote path does not exist → `ref-unreadable`; the ref's commit has
   no file under `tests/heldback/app-888/` → `no-tests`; no `verifyCommand` at the fork point →
   `config-unreadable`; `ws.branch` names no branch → `checkout-failed`.
2. Stub exits 125, 126 and 127, and a `PIPELINE_DOCKER_CMD` naming a program that does not
   exist, each resolve `error` with `reason: 'container-not-started'`.
3. With `timeoutMs: 500` and a stub whose `run` sleeps 60 seconds: `error` with
   `reason: 'timeout'`, and the stub log holds a later call whose arguments are exactly `kill`
   and the `--name` value of the `run` call. Elapsed time is not asserted.
4. With `timeoutMs: 30000` and a stub that exits 0 only once a marker file exists, which the
   test creates from a timer after the call has started: the result is `pass`.
5. After a pass, a fail, a `no-tests` error and a timeout, the two mount-source folders the
   stub recorded no longer exist and the workspace root holds no entry the call created.
6. `HELDBACK_TIMEOUT_MS === 900000`, and H1's `absent`/`pass`/`fail` results are unchanged
   `[guard]` for the last part.

Guards: 1 (part of 6). Untested marks: 1 (`fetch-failed` and `internal`: `[untested: no
deterministic fixture found for a ref that lists but will not fetch; the reviewer's proposed
one is unproven]` — to be settled by the testability critic before freezing).

## H3 — the held-back result decides the outcome (hard)

### Description

`runOneTask` in `runner/run.js` calls `runHeldBack` after the file-scope gate and before
publishing, only when the outcome is `done` or `partial`, the success evidence is complete and
the scope gate passed. For any other outcome the remote is not asked, Docker is not used and
the manifest row has no `heldBack` key.

- `absent`: everything is exactly as today (no `heldBack` key, no held-back text anywhere).
- `pass`: the outcome stands; the row carries `heldBack: { result, commit, testedCommit }`.
- `fail` or `error`: the outcome becomes `failed`, the issue `blocked`; the branch is pushed, no
  pull request is opened, `exitCode` on the row stays what the container reported, the row has
  no `verifiedCommit`, and the row carries `heldBack` with `reason` (errors) and `output`.
- No retry: the task container is not relaunched and the held-back container runs once.
- The note written to the Beads issue is a fixed sentence from the run id and the result only:
  `run <runId>: HELD-BACK TESTS FAILED — outcome overridden to failed. The detail is in the run
  report on the host (runs/<runId>/report.md) and is deliberately not recorded here.`, or the
  same with `HELD-BACK TESTS GAVE NO VERDICT`. No held-back output, file name, content or
  reason code reaches any `bd` call or attempt note.
- `schemas/run.schema.json` declares `heldBack` on a task row.

### Constraints

Allowed implementation files: runner/run.js, runner/heldback.js, schemas/run.schema.json, tests/unit/heldback.test.js, scripts/test-heldback.sh, README.md, docs/STATUS.md, docs/pipeline-diagram.md.

- `outcomeFor` and `missingSuccessEvidence` in `runner/queue.js` do not change; the override is
  applied in `runner/run.js`, as the file-scope override is.
- The schema's root and task row keep `additionalProperties: false`; `heldBack` is optional.
- `runner/run.js` keeps the source-text pins other frozen tests hold (`fileMemoryNotes`,
  `queueSummary`, `shouldFileMemory`, `exitCode !== 20`, one `createPauseGate(` after `main`).

### Done means (tests in tests/acceptance/<H3>/)

Each drives the real `runOneTask` with the Beads, task-container, forge and Docker stubs.

1. Ref present, Docker stub exit 0: outcome `done`, a pull request URL from the forge stub,
   `row.heldBack` deep-equal to `{ result: 'pass', commit, testedCommit }` with the two real
   SHAs, a `close` and no `--status blocked` in the Beads log. With a verify result giving
   `partial`, the outcome stays `partial` with a pull request.
2. Ref present, stub exit 1: outcome `failed`, `exitCode` 0, branch present on the remote at
   `row.heldBack.testedCommit`, `prUrl` null and the forge stub never called, the Beads log
   has `--status blocked`, no `close`, and one note equal to the fixed FAILED sentence; the
   row has no `verifiedCommit`; the task-container stub ran exactly once and the Docker stub
   has exactly one `run` call.
3. Ref whose commit has no test files (a no-verdict case): outcome `failed`, branch pushed, no
   pull request, the Beads note equal to the fixed NO VERDICT sentence, `row.heldBack.reason`
   is `no-tests`.
4. Leak rule: with a Docker stub that prints the held-back file's name, a marker from its
   content and an output marker, then exits 1, none of the three strings appears in any
   argument of any Beads call or in `row.attemptNotes`, while `row.heldBack.output` contains
   the output marker.
5. Not reached: for a stuck task (exit 10), an unearned success, and a scope-blocked branch,
   with the ref present, the Docker stub has no `run` call and the row has no `heldBack` key.
6. `schemas/run.schema.json` declares `heldBack` (object, `additionalProperties: false`,
   `required: ["result"]`, `result` enum `pass`/`fail`/`error`, 40-hex `commit` and
   `testedCommit`, `reason` enum of the eight codes, `output` string of at most 1500), and
   every key of the rows from 1 to 3 is declared.
7. No ref, with a Docker stub that fails every call: outcome `done`, a pull request, no
   `heldBack` key, and no attempt note, Beads argument or pull-request line matching
   `held-back` in any letter case `[guard]`.

Guards: 1. Untested marks: 0.

## H4 — held-back tests are required in endpoint mode (medium)

### Description

The stretch of `main()` in `runner/run.js` from reading the ready queue to writing the report
becomes one exported function, `runQueue(cfg, log, token, gate, startedAt)`, so it can be
tested; `main()` calls it `[untested: main() sits behind the Docker preflight, which has no
test seam]`.

In endpoint mode (`cfg.modelEndpoint` present), after the ready queue is read and before any
task starts, the runner asks `cfg.targetRepoRemote` once for `refs/pipeline/heldback/*` and
compares names exactly. A ready task with no such ref is skipped: no Beads call names it, no
workspace is prepared, no container starts. If the remote cannot be asked, every ready task is
skipped. The query is bounded in time `[untested: needs a remote that hangs; git has no test
seam]`. The reasons are exactly `no held-back tests; required in endpoint mode` and
`held-back check failed; required in endpoint mode`.

Each skipped task is named: one error-level log line `skipped <id>: <reason>` (plus, when the
check failed, one line starting `held-back check failed: ` with git's message, which goes to
the log only); and a top-level `skipped` array in `run.json`, in queue order, of
`{ issueId, title, reason }`, omitted when empty and declared in the schema. A skipped task has
no row in `tasks`, does not stop later tasks, and is considered once. Epics are unaffected.
Without `modelEndpoint` nothing changes.

### Constraints

Allowed implementation files: runner/run.js, runner/heldback-required.js, schemas/run.schema.json, tests/unit/heldback-required.test.js, scripts/test-heldback-required.sh, README.md, docs/STATUS.md, docs/pipeline-diagram.md.

- `runOneTask` does not make this check (two frozen tests run it in endpoint mode with no ref
  and require `done`). `runner/queue.js` and `runner/report.js` are not changed.
- `runner/run.js` keeps one `createPauseGate(` call, inside `main`, and its other source pins.

### Done means (tests in tests/acceptance/<H4>/)

Fixture: a local bare remote with held-back refs for `app-1` and `app-3` and the decoys
`refs/pipeline/heldback/app-20` and branch `refs/heads/refs/pipeline/heldback/app-2`; a ready
queue of `app-3`, an epic, `app-2`, `app-1`, `app-4`; a task-container stub that exits 10.

1. `runQueue` resolves `ok: true`; the task-container stub ran for exactly `app-1` and
   `app-3`; the workspace root has folders for those two only; the Beads log has no argument
   list naming `app-2` or `app-4` and exactly one `ready` call.
2. `run.json` has `skipped` deep-equal to the `app-2` and `app-4` entries in that order with
   the first reason; `tasks` has exactly the rows `app-1` and `app-3`; the epic is in neither.
3. The log received exactly one error-level line `skipped app-2: no held-back tests; required
   in endpoint mode`, the same for `app-4`, and none for the others.
4. Remote path that does not exist: `ok: true`, every ready task in `skipped` with the second
   reason, `tasks` empty, the task-container stub never ran, and one error-level log line
   starts `held-back check failed: `.
5. Without `cfg.modelEndpoint`, a ready task with no ref runs, and `run.json` has no `skipped`
   key; in endpoint mode with nothing to skip, `run.json` has no `skipped` key either.
6. The schema declares `skipped` (optional array of objects with `additionalProperties:
   false`, required `issueId` and `reason`, `reason` an enum of exactly the two strings).
7. `runOneTask` called directly in endpoint mode for a task with no ref still starts the
   task-container stub `[guard]`.

Guards: 1. Untested marks: 2.

## H5 — the report and the pull request show held-back results (medium)

### Description

`renderReport` in `runner/report.js` shows, per task: `- Held-back tests: **pass**` on a pass;
`**Held-back tests failed — outcome overridden, no pull request**` followed by a fenced block
of the output on a fail; `**Held-back tests gave no verdict (<reason>) — outcome overridden, no
pull request**` on an error. Before the first task section it shows skipped tasks:
`**Skipped — not run (<n>):**`, a blank line, then one line per entry, `` - `<id>` — <reason> ``.
The pull-request body (`buildPrBody` in `runner/publish.js`) carries the line
`- Held-back tests: **pass**` directly after the regression line when the tests passed. A
manifest with neither `heldBack` nor `skipped` renders exactly as today, and so does its
pull-request body.

### Constraints

Allowed implementation files: runner/report.js, runner/publish.js, runner/run.js, tests/unit/pr-body.test.js, scripts/test-report.sh, README.md, docs/STATUS.md.

- `runner/run.js` changes only to pass `heldBack` to `publish`.

### Done means (tests in tests/acceptance/<H5>/)

1. `renderReport` on fixed manifests contains the pass line; the fail line followed by a
   fenced block holding the row's `output`; and the no-verdict line with the reason.
2. `renderReport` with `skipped` of two entries contains the heading with `(2)`, a blank line
   and the two entry lines, before the first line starting `## `; removing exactly those lines
   gives the text rendered without `skipped`.
3. `buildPrBody` with `heldBack: { result: 'pass' }` contains `- Held-back tests: **pass**`
   directly after the `- Regression suite:` line, and removing that line gives the body built
   without `heldBack`.
4. A drive of `runOneTask` with the ref present and the Docker stub exiting 0 sends the forge
   stub a body containing that line exactly once.
5. A manifest with no `heldBack` and no `skipped` (or `skipped: []`) renders with no line
   matching `held-back` or `Skipped` `[guard]`.

Guards: 1. Untested marks: 0.

## H6 — store a held-back set under its ref (medium)

### Description

A new planning script: `node scripts/heldback.js store --repo <target> --issue <id> --from
<dir>`. It reads every regular file under `<dir>` (sub-folders included, empty ones ignored)
and creates one commit with no parent in the target, whose tree holds each file at
`tests/heldback/<id>/<relative path>` and nothing else, every entry mode `100644`, stored byte
for byte whatever the target's line-ending settings. The first message line is `Held-back tests
for <id>`; author and committer are the target's configured identity, or `pipeline
<pipeline@localhost>` when none is set. It pushes the commit to `origin` as
`refs/pipeline/heldback/<id>` and then points the same ref at it locally; if the push fails the
local ref is not created. It changes no branch, tag, index or working-tree file. It prints
`stored: <ref>`, `commit: <SHA>`, `files: <n>`, the tree paths (two-space indent, sorted) and
`pushed: origin`, and exits 0. The module exports `main(argv)`, `isSafeIssueId(id)` and
`REF_PREFIX`; requiring it runs nothing. Tree paths use forward slashes on every host
`[untested: the test container is Linux; the unit suite covers it on the Windows host]`.

### Constraints

Allowed implementation files: scripts/heldback.js, tests/unit/heldback-store.test.js, scripts/test-heldback-store.sh, README.md, docs/STATUS.md.

- Node built-ins and the `git` command line only. No file under `tests/heldback/` is ever
  committed to this repository. Fixtures isolate themselves from the caller's git settings.

### Done means (tests in tests/acceptance/<H6>/)

Fixture: a bare repository as `origin` and a working clone with one pushed commit on `main`.

1. `store --issue repo-abc` with `a.js` and `lib/h.js` exits 0; the ref's history is one
   commit with no parent; its tree lists exactly `tests/heldback/repo-abc/a.js` and
   `tests/heldback/repo-abc/lib/h.js`; the subject is `Held-back tests for repo-abc`.
2. With `core.autocrlf=true` and a tracked `.gitattributes` of `*.sh text eol=lf`, a stored
   `t.sh` with CRLF endings reads back byte-identical, its blob id equals the one the test
   computes itself, and every tree entry has mode `100644`.
3. The ref has the same SHA in the clone and in `origin`, and standard output holds the five
   kinds of line in the stated order with that SHA.
4. The target is otherwise untouched: current branch, `HEAD`, branches, tags, index listing,
   `git status --porcelain` and a path-plus-hash listing of the working tree are identical
   before and after, in a fixture with one staged and one unstaged change.
5. A new `git clone --no-local` of `origin` has no `refs/pipeline/` ref, does not contain the
   stored commit and has no `tests/heldback`; fetching the ref by name there yields the SHA.
6. With no identity reachable the commit's author and committer are `pipeline
   <pipeline@localhost>`; with one set in the target, they are that identity.
7. `git ls-files -- tests/heldback` in this repository prints nothing `[guard]`.

Guards: 1. Untested marks: 1.

## H7 — the storage tool refuses unsafe requests (medium)

### Description

`store` refuses, with exit 1, a message naming the reason on standard error, no ref created or
moved on either side and no `stored:` line, when: the ref already exists locally or on `origin`
and `--replace` was not given (the message says which side; with `--replace` it is overwritten
on both); any path under `tests/heldback/` is committed on the current branch, staged, or
present on `origin`'s default branch as `origin` holds it now; `<dir>` is at or below the
target's `tests/acceptance/`; or, after storing, the commit is reachable from any branch or tag,
local or on `origin` (then the offending refs are named and the stored ref is left in place).
It exits 2 ("could not run", never a pass) for: no or unknown sub-command, an unknown option, a
missing `--issue` or `--from`, a `--from` that does not exist or holds no file, an unsafe issue
id, a `--repo` that is not a git working copy or has no `origin`, and a failed git command
including the push. A safe id is 1 to 64 characters, matches `^[a-z0-9]+(?:[._-][a-z0-9]+)*$`
and does not end in `.lock`.

### Constraints

Allowed implementation files: scripts/heldback.js, tests/unit/heldback-store.test.js, scripts/test-heldback-store.sh, README.md, docs/STATUS.md.

- H6's successful output and commit shape do not change.

### Done means (tests in tests/acceptance/<H7>/)

1. A second `store` for the same id exits 1 naming `local`, and the ref is unchanged on both
   sides; when only `origin` holds it, exit 1 naming `origin`; with `--replace` it exits 0 and
   both sides hold one new SHA whose tree is the new file set only.
2. `store` exits 1 naming `tests/heldback/` when such a path is committed on the current
   branch, when it is only staged, and when it is on `origin`'s `main` but the clone's own
   copy of `origin/main` is out of date.
3. `store --from <target>/tests/acceptance/repo-abc` exits 1 naming `tests/acceptance`.
4. Against an `origin` whose hook points `refs/heads/leak` at whatever is pushed, `store`
   exits 1 and names `refs/heads/leak`.
5. Exit 2 with no `stored:` line for each "could not run" case listed above; after a push to
   an `origin` path that does not exist, the local ref does not exist.
6. `isSafeIssueId` is true for `repo-b6k`, `repo-cl10`, `repo-4l8.1` and 64 `a`s, and false for
   the empty string, `..`, `a..b`, `.a`, `-a`, `a/b`, `a b`, `A-1`, `a.lock` and 65 `a`s.

Guards: 0. Untested marks: 0.

## After the eight tasks

- `PLANNING.md` and `ONBOARDING.md` gain the held-back steps (write the set, run the freeze gate
  on it, store it with the tool), interactively.
- One interactive check with real Docker on this PC: the read-only mount, the shadowing,
  `--network none`, and Windows path conversion. No test in the task container can prove those.
- Repeat the three hardest trial tasks on the throwaway project with held-back tests on.

## Not yet done for these specs

Spec lint, the allowed-files check, the critic panel with a disposition per finding, the
acceptance tests, and the freeze gate. The design amendment must be committed and pushed before
any of these tasks is frozen, because a task works from a fresh copy of the remote.
