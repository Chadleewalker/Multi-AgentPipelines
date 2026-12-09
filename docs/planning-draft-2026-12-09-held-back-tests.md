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

**Linux dry check, 2026-12-09 (with Chad's permission).** The tests for `repo-7sa`, `repo-gvm`,
`repo-h6w`, `repo-13o`, `repo-nb4` and `repo-1bm` were each run once in the pipeline's own Linux image
with no network and the repository mounted read-only. Each started cleanly, built its fixtures
(the symbolic-link fixtures included) and failed for the expected reason, with the same counts as on
Windows apart from the Linux-only checks becoming active. This proves the red state on Linux; that
each test turns green against correct code is proven on Windows only.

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

Order and dependencies (revised after the critic panel, nine tasks): H0 first, and merged
before H3 is run. H1 → H2 → H3 → H5a → H4 → H5b (each changes files the next one builds on).
H6 → H7, independent of the rest. Design reference for all: `DESIGN.md` §3.1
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
was then removed. Frozen 2026-12-09 on Chad's approval and pushed; parked, run not approved.**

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

**Issue `repo-gvm`, parked (`deferred`). Acceptance test written at
`tests/acceptance/repo-gvm/test.js` (620 lines), uncommitted. Red on today's code with the control
green. Proven able to pass: 57 checks green against a reference implementation built outside the
repository and deleted. Proven to discriminate: 27 deliberately wrong implementations, each caught
(table in `runs/planning/heldback/test-report-H1.md`). Six wordings the test author found open were
pinned in this text to the reading the test takes. Not proven on this host: criterion 5 and the
whole test on Linux; first exercised when the task runs in its container. Frozen 2026-12-09 on Chad's approval and pushed; parked, run not approved.**

### Description

A new module `runner/heldback.js` exports `runHeldBack(cfg, { ws, issueId, runId, timeoutMs },
log, traceId)`. It returns a promise that resolves to a result object. Nothing in the runner
calls it until H3.

This task covers three results: `absent`, `pass` and `fail`. Four things belong to H2 and are
not specified here: what happens when the remote cannot be asked, Docker exit codes 125, 126
and 127, the time cap (`timeoutMs` is accepted and may be ignored), and removal of the two
folders the function creates. One rule holds already: when the remote could not be asked
whether the ref exists, the result is never `absent` and never `pass`.

**What it reads.** Of `cfg`, only `targetRepoRemote` and `image`. Of `ws`, only `dir`,
`branch` and `forkPoint`. On `log` it calls only `info` and `error`, each as
`(traceId, message)`. Environment variables are read when the function is called, not when the
module is loaded.

**Asking.** It asks `cfg.targetRepoRemote` which refs it has and looks for one named exactly
`refs/pipeline/heldback/<issueId>`. When there is none, the result is `{ result: 'absent' }`,
exactly one log call has a message containing `no held-back ref` and it is an `info` call
(other log calls are allowed),
nothing is created under the workspace root and Docker is not used.

**Preparing, when the ref exists.**

- The held-back commit is the one the remote lists for the ref. It is fetched from
  `cfg.targetRepoRemote` only: never from the workspace clone's own `origin`, which a coding
  agent could have changed, and never into the workspace clone.
- The tested commit is `refs/heads/<ws.branch>` in the workspace clone at `ws.dir` (the branch
  is not pushed yet). It is not `HEAD`.
- The function creates two new folders per call, siblings directly under the workspace root,
  each with a name starting `heldback-`. The workspace root is `PIPELINE_WORKSPACE_ROOT`, or
  `workspaces/` in the pipeline repository when that is unset `[untested: with the variable
  unset the folders would be created inside the repository under test, and this task does not
  remove them]`.
- One folder receives a plain export of the tested commit's tree: no `.git`, no uncommitted
  file, no `.run/`, and every file's bytes exactly as committed, with no line-ending
  conversion whatever the caller's git settings. Every file the tested commit holds is there,
  and no file it does not hold.
- The other receives the held-back commit's files under `tests/heldback/<issueId>/`, also
  byte for byte, and nothing else of that commit is mounted.
- The task workspace is left as it was: no ref, worktree record or config change is added to
  it, and the held-back commit never enters it.
- `verifyCommand` is read from `pipeline.config.json` at the commit `ws.forkPoint`, with git in
  `ws.dir`. The branch's own copy of that file is never used.

**The container.** One Docker command is run. Its arguments are `run` first, then these and
no others in any order: `--rm`; `--name <name>`; `--network none`; `-w /workspace`; `-v
<export folder>:/workspace`; `-v <held-back tests folder>:/workspace/tests/heldback/<issueId>:ro`;
and last, in this order, `cfg.image`, `sh`, `-c`, `<verifyCommand> tests/heldback/<issueId>/`
as one argument. Each option and its value are two
separate arguments (`--network` then `none`, never `--network=none`). There is no `-e` and no `--env-file`, so the held-back tests get no variable
from the runner, `ISSUE_ID` included. The host side of each `-v` is written with forward
slashes. `<name>` is `heldback-<issueId>-<runId>-<suffix>` with every character outside
`A-Z a-z 0-9 _ . -` replaced by `-`; the suffix makes it different on every call. The
read-only mount shadows anything the branch committed at that path `[untested: the shadowing
is done by Docker, which the test container lacks; criterion 4 checks the mount arguments and
the contents of both folders]`.

**How Docker is invoked.** Always with an asynchronous spawn, never `spawnSync`, so the
runner's timers keep running while the container runs.

- When `PIPELINE_DOCKER_CMD` is set, the command line is the seam's value, used as it stands
  (it may be two words), followed by the arguments, each quoted so that it reaches the program
  as one argument, byte for byte. It is run through the host shell: `sh -c`, or on Windows the
  Git Bash that `bashExecutable()` in `runner/host-shell.js` finds.
- Otherwise `docker` is spawned with the arguments as an array.
- In both cases the Docker process's environment is the runner's environment with
  `MSYS_NO_PATHCONV=1` added and exactly these four names removed: `CLAUDE_CODE_OAUTH_TOKEN`,
  `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`, `PIPELINE_ENDPOINT_KEY`. The runner's own
  environment is not changed.

**The result.** Exit 0, and only exit 0, is `pass`. Any other exit code except 125, 126 and
127 is `fail`. Both carry `commit` (the held-back commit) and `testedCommit` (the tested
commit), as 40-character SHAs. Everything the Docker process writes to standard output and
standard error is collected in one buffer in the order it arrives. On `fail` the result also
carries `output`: the last 1500 characters of that buffer, not trimmed. The key is left out
when nothing at all was written, and always on `pass`.

### Constraints

Allowed implementation files: runner/heldback.js, tests/unit/heldback.test.js, scripts/test-heldback.sh, docs/STATUS.md.

- No new dependencies. The frozen acceptance tests are never edited.
- `runner/container.js`, `runner/host-shell.js`, `runner/workspace.js` and `runner/bd.js` are
  not in the list. The module carries its own Docker invocation and may call what those files
  already export.
- The unit suite is a plain Node script wrapped by the shell script; it needs no Docker, no
  network and no `bd`.

### Done means (tests in tests/acceptance/repo-gvm/)

Fixture: the test first deletes every inherited `GIT_*`, `PIPELINE_*`, `RUN_DIR` and
`NODE_TEST_CONTEXT` variable, points `HOME` and `GIT_CONFIG_GLOBAL` at a folder and a file of
its own, commits with an explicit identity and explicit branch names, and keeps everything
under the system temp folder. That global config sets `core.autocrlf=true`; fixture commits
are made with the conversion switched off. The remote is a bare repository given as a plain
folder path. Its `main` commit holds `pipeline.config.json` with a `verifyCommand` that
contains a space, a double quote, a single quote, `$` and `&&`. A second, unrelated commit
under `refs/pipeline/heldback/app-888` holds one test file with LF line endings under
`tests/heldback/app-888/` and a decoy file under `tests/heldback/app-8880/`. The workspace is
a clone the test makes itself, inside the workspace root, in a way that does not carry the
held-back commit; `ws` is `{ dir, branch, forkPoint }` and nothing more. The module is loaded
before `PIPELINE_WORKSPACE_ROOT` and `PIPELINE_DOCKER_CMD` are set. The seam value is two
quoted words, the Node program and a stub script. The stub appends its arguments and chosen
environment variables to a log, copies a listing and the file bytes of both `-v` host folders
while it runs, then writes and exits as the fixture says. `cfg` records every property read;
`log` has only `info` and `error`. Nothing is asserted about the two folders after the call
returns. After the workspace is cloned, the remote's `main` receives a newer commit whose
`pipeline.config.json` names another command, so the fork point and the remote's current
`main` differ.

1. No ref. The remote has no `refs/pipeline/heldback/app-888` but has the decoys
   `refs/pipeline/heldback/app-8880` and the branch
   `refs/heads/refs/pipeline/heldback/app-888`. The result deep-equals `{ result: 'absent' }`;
   the stub was never called; the workspace root has the same entries before and after;
   exactly one log call has a message containing `no held-back ref`, it is an `info` call and
   its first argument is the `traceId` passed in. Separately, with `cfg.targetRepoRemote`
   naming a folder that does not exist, whatever the call does (resolve, reject or throw; a call still unsettled after 60 seconds fails the check), it
   does not resolve to a `result` of `absent` or `pass`, and the stub has no `run` call.
2. Result and output, ref present. Stub exit 0, with text written to both streams: the result
   deep-equals `{ result: 'pass', commit: <SHA of the ref on cfg.targetRepoRemote>,
   testedCommit: <SHA of refs/heads/<ws.branch> in ws.dir> }`. Stub exits 1, 2 and 137 with
   nothing written: each deep-equals the same object with `result: 'fail'`. Stub exit 1 after
   writing `HEAD-MARK`, 5000 filler characters and `TAIL-MARK` to standard output: `output`
   equals the last 1500 characters of exactly what the stub wrote, computed by the test. The
   same on standard error. Stub exit 1 after writing one newline and nothing else: `output` is
   that newline. Across these calls the only `cfg` properties read are `targetRepoRemote` and
   `image`.
3. The Docker call through the seam. The stub received `run` first; the last four arguments
   are `cfg.image`, `sh`, `-c` and `<fork-point verifyCommand> tests/heldback/app-888/` as one
   argument, byte for byte, although the branch's own `pipeline.config.json` names a different
   command. The arguments between are exactly `--rm`, `--name <name>`, `--network none`,
   `-w /workspace` and two `-v` values, one ending `:/workspace` and one ending
   `:/workspace/tests/heldback/app-888:ro`; no argument is `-e` or starts `--env`; no `-v`
   value contains a backslash (this part can fail only on a Windows host). With `runId`
   `run:fix/1`, `<name>` matches `^heldback-app-888-run-fix-1-[A-Za-z0-9_.-]+$`, and two calls
   with the same inputs give two different names. With the four named credential variables
   and one more variable of the test's own set to sentinels before the call: the stub's
   environment has none of the four, has the fifth, and has `MSYS_NO_PATHCONV` equal to `1`;
   after the call the test's whole environment is identical to what it was before the call. Not blocking: with a stub
   that exits 0 once a marker file exists and exits 3 after waiting 20 seconds, and a test
   timer set after the call was made that creates the marker, the result is `pass`.
4. What is mounted, as the stub recorded it. The fixture branch commits `work.txt` (LF line
   endings) and `tests/heldback/app-888/planted.sh`; the workspace is then left with `HEAD` on
   another branch that has a different `work.txt`, an uncommitted `stray.txt` and a `.run/`
   folder; its `origin` is re-pointed at a decoy remote whose held-back ref is a different
   commit with a different file. Both `-v` host folders lie inside the workspace root, each in
   or at a different entry directly under it whose name starts `heldback-`, and neither is
   inside `ws.dir`. The `/workspace` folder has `work.txt` with exactly the branch's committed
   bytes, and no `stray.txt`, `.run` or `.git`. The read-only folder's file list is exactly
   the real ref's files under `tests/heldback/app-888/`, with the committed bytes, so no
   `planted.sh` and nothing from `app-8880`. `commit` is the real remote's SHA, not the
   decoy's. In `ws.dir` afterwards: the refs, `git status` output and `.git/config` bytes are
   what they were before the call, `.git/worktrees` does not exist, and `git cat-file -e
   <held-back commit>` does not exit 0.
5. Without the seam, on Linux only (on Windows the test prints a line starting `NOTE` and
   skips this criterion, because a script cannot be spawned there without a shell). With
   `PIPELINE_DOCKER_CMD` unset and an executable file named `docker` first on `PATH` that
   records its arguments and environment and exits 0: the result is `pass`, the recorded
   arguments meet every argument rule of criterion 3, and the recorded environment has
   `MSYS_NO_PATHCONV` equal to `1` and none of the four credential sentinels.
6. `bash scripts/test-heldback.sh`, run with every `PIPELINE_*`, `GIT_*` and
   `NODE_TEST_CONTEXT` variable removed, exits 0 and prints at least 3 lines starting `PASS`
   and none starting `FAIL`, counting both output streams. This is a wiring check: it proves
   the suite exists and runs; criteria 1 to 5 are the proof of behaviour.

Guards: 0. Untested marks: 2.

Critic findings (testability, ambiguity and scope, one pass each; full text in
`runs/planning/heldback/critic-testability-H1-H2.json`, `critic-ambiguity-H1-H3.json` and
`critic-scope-H1-H3.json`) and what was done:

- Testability: the "unseamed path" untested mark was not honest, and every criterion went
  through the seam → **accepted**: the mark is gone; criterion 5 runs the production path
  against a fake `docker` on `PATH`, Linux only.
- Testability: "no element contains `/pipeline` ..." would fail correct code whose folder is
  named `pipeline-...` → **accepted**: replaced by an exact argument list with no `-e` and no
  `--env*`, and the check on the two `-v` values reads only their container side.
- Testability: the four credential variables were not named; inherited environment could leak
  into the fixture → **accepted**: the four names are in the Description and criterion 3; the
  Fixture paragraph says what the test deletes and isolates.
- Testability: requirements with no criterion (folders under the workspace root; only two
  `cfg` keys read; only `info` and `error` on the log; a fail with no output; "one log line")
  → **accepted**: criterion 4 (location), criterion 2 (`cfg` reads, deep-equal on a silent
  fail), the Fixture (`log` has only the two methods), criterion 1 (exactly one call).
- Testability: criterion 5 was overfitted (standard error only; "at most 1500, contains
  TAIL-MARK") → **accepted**: criterion 2 has one fixture per stream and compares against the
  independently computed tail. The order of two streams in one fixture is not asserted.
- Testability: the "read-only mount shadows" mark is honest → no change; it is one of the two
  marks counted.
- Testability: the suite criterion could be passed by an empty script and could self-nest →
  **accepted**: criterion 6 takes H0's stronger form, removes `NODE_TEST_CONTEXT`, and is
  labelled a wiring check.
- Ambiguity: how the seam value becomes a process, and how the last argument is quoted →
  **accepted**: "How Docker is invoked" pins the shell, the quoting outcome and the
  asynchronous spawn; the fixture's `verifyCommand` carries quotes, `$` and `&&`.
- Ambiguity: which credential variables → **accepted**: the fixed list of four; everything
  else passes through.
- Ambiguity: where the fork point comes from → **accepted**: `ws.forkPoint`, read with git in
  `ws.dir`.
- Ambiguity: which repository supplies `refs/heads/<ws.branch>` → **accepted**: the workspace
  clone at `ws.dir`.
- Ambiguity: what the clean checkout contains, and line endings → **accepted**: a plain
  export with no `.git`, bytes as committed, for both folders; criterion 4 checks it under a
  hostile `core.autocrlf=true` and checks that the task workspace gained no worktree record.
- Ambiguity: the `/pipeline` substring rule silently constrained folder names → **accepted**:
  the rule is gone (see above) and the folder prefix is pinned as `heldback-`.
- Ambiguity: container name format and the purpose of `runId` → **accepted**:
  `heldback-<issueId>-<runId>-<suffix>`, Docker-safe, different on every call; `runId` has no
  other use.
- Ambiguity: whether any `-e` is passed, `ISSUE_ID` in particular → **accepted**: none.
- Ambiguity: meaning of "combined" output and of "when there was output" → **accepted**: one
  buffer in arrival order, not trimmed, key left out only when nothing was written; a single
  newline counts as output (criterion 2).
- Ambiguity: `timeoutMs`, exits 125 to 127, an unreachable remote and cleanup are undefined in
  H1 → **accepted**: the second paragraph of the Description names them as H2's and
  unspecified here, with the one rule that holds already.
- Ambiguity: two siblings or one parent, and no name prefix → **accepted**: two siblings
  directly under the workspace root, names starting `heldback-`.
- Scope: the seam contract was open and an H1 copied from the synchronous seam would be
  rewritten in H2 → **accepted** in the planner's form: always asynchronous; through the seam
  it is a quoted shell command line, not an argument array, because existing seam values are
  two words; the module carries the invocation itself. The non-blocking check moved here from
  H2 (criterion 3).
- Scope: say that an unreachable remote and cleanup are H2's, so the agent does not invent
  "treat as absent" → **accepted**: stated, and criterion 1 checks that an unreachable remote
  never gives `absent` or `pass`.
- Scope: `docs/pipeline-diagram.md` does not belong in H1 → **accepted**: removed from the
  allowed files.
- Scope: the four credential variables must be named in the requirement → **accepted**.
- Scope: state which repository supplies the branch → **accepted**.
- Scope: the `hard` label fits → no change.

## H2 — a held-back run with no verdict, and cleanup (medium)

**Issue `repo-13o`, parked (`deferred`), depends on `repo-gvm`. Acceptance test written at
`tests/acceptance/repo-13o/test.js` (741 lines), uncommitted. Red on today's code with the control
green, and red in the state the task starts from (H1 merged, H2 not: all six criteria fail, all 5
guard checks pass, H1's frozen test green). Proven able to pass: 97 checks green against a
reference implementation built outside the repository and deleted, with H1's test still green on
it. Proven to discriminate: 20 deliberately wrong implementations, each caught (table in
`runs/planning/heldback/test-report-H2.md`). One sentence of the spec about the clock was found
not to hold and is corrected, with a fixture added for it. Run time about 75 seconds on this host.
Not proven on this host: the test on Linux, and the no-Docker-program part of criterion 2. Frozen 2026-12-09 on Chad's approval and pushed; parked, run not approved.**

### Description

After this task `runHeldBack` always resolves: it never throws when called and its promise
never rejects. When it could not get a verdict it resolves `{ result: 'error', reason }` with
one of eight fixed reason codes, and never `absent` or `pass`. `commit` is present whenever
the remote listed the ref. `testedCommit` is present exactly when the Docker `run` command
was attempted. So each reason carries these keys besides `result` and `reason`, and no
others:

- `ref-unreadable`: the remote could not be asked. No other key.
- `fetch-failed`: the ref is listed but could not be fetched. `commit`.
- `no-tests`: the held-back commit has no file under `tests/heldback/<issueId>/`. `commit`.
- `config-unreadable`: `pipeline.config.json` at the fork point is missing, is not JSON, or
  has no `verifyCommand` that is a non-empty string. `commit`.
- `checkout-failed`: `refs/heads/<ws.branch>` names no commit in `ws.dir`, or its tree could
  not be exported. `commit`.
- `container-not-started`: Docker exited 125, 126 or 127, or the Docker process could not be
  started at all. `commit`, `testedCommit`, and `output` by H1's rule.
- `timeout`: the time cap was reached. `commit`, `testedCommit`, and `output` by H1's rule
  applied to what had arrived when the cap was reached `[untested: what has arrived by then
  depends on timing; criterion 3 checks only that the key, when present, is a string of at
  most 1500 characters]`.
- `internal`: any exception the function did not expect. No other key, whatever was already
  known.

**The time cap.** The cap is `timeoutMs`; when that is not given it is the exported constant
`HELDBACK_TIMEOUT_MS`, which is 900000 `[untested: showing that the default is applied would
need a fixture that runs for 15 minutes; criterion 3 checks the constant's value]`. Its clock
starts when the Docker `run` command is started, not when the function is called. At the cap
`docker kill <name>` is run, by H1's invocation rules, and the result is `timeout` whatever
the `run` process then does or reports. The function waits for the `kill` command to end and
does not wait for the `run` process to end. A run that ends before the cap is not killed.

**Cleanup.** Both folders are removed before the promise resolves, whatever the result, and
the task workspace at `ws.dir` is left in place. A removal that fails is reported with
`log.error` and does not change the result `[untested: no fixture makes a folder removal fail
on both Linux and Windows]`.

### Constraints

Allowed implementation files: runner/heldback.js, tests/unit/heldback.test.js, scripts/test-heldback.sh, docs/STATUS.md.

- No new dependencies. The frozen acceptance tests are never edited, H1's included.
- H1's results for `absent`, `pass` and `fail`, its Docker arguments and its invocation rules
  do not change.

### Done means (tests in tests/acceptance/repo-13o/)

Fixture: the same isolation as H1 (the test first deletes every inherited `GIT_*`,
`PIPELINE_*`, `RUN_DIR` and `NODE_TEST_CONTEXT` variable, points `HOME` and
`GIT_CONFIG_GLOBAL` at a folder and a file of its own, commits with an explicit identity and
explicit branch names, and keeps everything under the system temp folder), and the same
remote, held-back ref, workspace clone inside the workspace root, and two-word Docker stub
through `PIPELINE_DOCKER_CMD`. The stub's `run` call records its own process id under the
`--name` value. Unless a fixture says otherwise, the stub's `kill` call waits until that
record exists (giving up after 20 seconds) and then really ends that process. "Root
unchanged" means the workspace root has exactly the same entries after the promise resolves
as before the call.

1. No verdict before the container. Each fixture resolves to an object that deep-equals the
   one given, and the stub has no `run` call:
   - `cfg.targetRepoRemote` names a folder that does not exist →
     `{ result: 'error', reason: 'ref-unreadable' }`.
   - The file of the held-back commit's root tree object is deleted from the bare remote (the
     test first asserts that this loose object file exists, and that `git ls-remote` still
     lists the ref afterwards) → `{ result: 'error', reason: 'fetch-failed', commit }`.
   - The ref's commit has a file under `tests/heldback/app-8880/` and none under
     `tests/heldback/app-888/` → `reason: 'no-tests'`, with `commit`.
   - The fork-point `pipeline.config.json` has no `verifyCommand` while the branch's own copy
     has one → `reason: 'config-unreadable'`, with `commit`. The same result when the fork
     point has no `pipeline.config.json`, and when the file there is not JSON.
   - `ws.branch` names no branch in `ws.dir` → `reason: 'checkout-failed'`, with `commit`. The
     same result when the branch exists but the loose object file of one of its committed
     files has been deleted from the workspace clone (the test first asserts the file exists).
2. The container did not start. Stub exit 125 after writing one line to standard error →
   `{ result: 'error', reason: 'container-not-started', commit, testedCommit, output: <that
   line> }`. Stub exits 126 and 127 with nothing written → the same without `output`. On
   Linux only (on Windows the test prints a line starting `NOTE` and skips this part): with
   `PIPELINE_DOCKER_CMD` unset and a `PATH` the test builds from the inherited entries, leaving
   out every entry that holds a file named `docker`, the result is the same object without
   `output`. If that `PATH` no longer finds `git`, the test prints a `NOTE` line and skips the
   part.
3. The time cap. `HELDBACK_TIMEOUT_MS === 900000`. In each fixture below the result, with any
   `output` key set aside, deep-equals `{ result: 'error', reason: 'timeout', commit,
   testedCommit }`, and `output`, when present, is a string of at most 1500 characters.
   Elapsed time is never asserted.
   - `timeoutMs: 1`, stub `run` sleeps 60 seconds: the stub log holds one `run` call and
     exactly one `kill` call, whose arguments are exactly `kill` and the `--name` value of the
     `run` call. (A clock started at function entry may reach the cap before any `run` call; the second fixture in the readings below is the one that proves where the clock starts.)
   - `timeoutMs: 1000`, and the stub's `kill` makes the `run` process exit 0: still `timeout`.
   - `timeoutMs: 1000`, a stub `kill` that only records the call, and a stub `run` that ends
     by itself after 10 seconds, creating a marker file as it ends: the marker does not exist
     when the promise resolves. The test then waits for the marker before it removes its
     fixtures.
   - `timeoutMs: 30000`, stub exit 0: the result is `pass` and the stub log holds no `kill`
     call.
4. Never throws. With a `cfg` whose `targetRepoRemote` getter throws, the call returns a
   promise without throwing, the promise resolves and does not reject, the result deep-equals
   `{ result: 'error', reason: 'internal' }`, the stub has no `run` call and the root is
   unchanged.
5. Cleanup. After a `pass`, a `fail`, the first timeout fixture of criterion 3, and the
   `no-tests`, `fetch-failed` and both `checkout-failed` fixtures of criterion 1: the root is
   unchanged, and `ws.dir` is among its entries. For the three that reached the stub, the two
   `-v` host folders the stub recorded no longer exist. The `pass` and `fail` results here,
   and an `absent` result for a remote without the ref, deep-equal what H1 defines `[guard]`.
6. `bash scripts/test-heldback.sh`, run with every `PIPELINE_*`, `GIT_*` and
   `NODE_TEST_CONTEXT` variable removed, exits 0, prints at least 3 lines starting `PASS` and
   none starting `FAIL`, and prints at least one line that starts `PASS` or `ok` and contains
   `timeout`, counting both output streams. This is a wiring check: it proves the suite was
   extended and still runs; criteria 1 to 5 are the proof of behaviour.

Readings pinned 2026-12-09, after the test was written. They are part of these criteria:

- Where the clock starts is proven by a fixture of its own: reading `cfg.targetRepoRemote` and
  `cfg.image` each blocks for 4.5 seconds, the cap is 8000 ms and the stub exits 0 at once; the
  result is `pass` and there is no `kill` call. (An implementation that does its git work with
  blocking calls cannot have its timer fire before the `run` command starts, so a 1 ms cap
  alone does not tell a wrong clock from a right one.)
- `output` on a container that could not start is the text exactly as written, its newline
  included.
- The workspace root is also unchanged after `ref-unreadable`, every `config-unreadable`
  fixture, the three `container-not-started` fixtures and the second timeout fixture. It is not
  asserted after the third timeout fixture, whose container is still running.
- "No `verifyCommand` that is a non-empty string" also covers an empty string and a number.
- `internal` is tested with a `cfg` whose `targetRepoRemote` getter throws and with one whose
  `image` getter throws. Malformed arguments are not tested.
- The `kill` command follows H1's invocation rules: its environment has none of the four
  credential variables and has `MSYS_NO_PATHCONV` equal to `1`.
- With no `timeoutMs` given and a stub that exits 0, the result is `pass` with no `kill` call.
  The 15-minute default itself is not waited out.
- For `checkout-failed`, the fixture branch name exists as a tag but not as a branch: only
  `refs/heads/<ws.branch>` counts.
- Only `run` and `kill` calls are counted; other Docker commands at the cap are neither
  required nor forbidden.
- The order of the function's steps is not pinned; each fixture holds exactly one fault.
- The stub's `kill` returns only once the `run` process is gone, so the "whatever the killed
  process reports" rule is tested the same way on every run.
- Three fixtures rely on generous time margins (no elapsed time is asserted). A host stalled
  for many seconds could fail them; that is a known limit of testing a time cap.

Guards: 1 (the last sentence of criterion 5). Untested marks: 3.

Critic findings (testability and scope, one pass each; full text in
`runs/planning/heldback/critic-testability-H1-H2.json` and `critic-scope-H1-H3.json`; the
ambiguity critic was not given H2) and what was done:

- Testability: the `fetch-failed` untested mark was not honest; a deterministic fixture
  exists → **accepted**: criterion 1 deletes the loose object file of the held-back commit's
  root tree in the bare remote, asserting first that the file exists. Tried again for this
  revision in a throwaway folder (git on Windows): the ref was still listed, the fetch exited
  128. The freeze gate's red-proof in the container remains the confirmation for that git
  version.
- Testability: `internal` and "never throws" had no criterion and no applicable mark →
  **accepted**: criterion 4, with a `cfg` whose `targetRepoRemote` getter throws.
- Testability: inherited environment (`GIT_*`, `PIPELINE_*`, `RUN_DIR`, git identity, branch
  name) → **accepted**: stated in the Fixture paragraph.
- Testability: the "program that does not exist" fixture only repeated exit 127, and "Docker
  could not be started" was never exercised → **accepted**: that fixture is dropped;
  criterion 2 adds a Linux-only fixture with no seam and no `docker` on an explicitly built
  `PATH`.
- Testability: the cap's clock start was unstated, the stub's `kill` did not end the `run`
  process, and a kill-induced exit code could read as `fail` → **accepted**: the clock starts
  when the `run` command starts (checked with a 1 ms cap); the stub's `kill` really ends the
  process; a second fixture has the killed process exit 0 and still requires `timeout`. One
  fixture was added beyond the critic's proposal: a `kill` that does not end the process,
  with a `run` that ends by itself after 10 seconds, to check that the function does not wait
  for the `run` process. It adds about 10 seconds to the test.
- Testability: `config-unreadable` and `no-tests` fixtures were unpinned → **accepted**: the
  fork point lacks the key while the branch has it, plus the missing-file and not-JSON
  variants; the `no-tests` commit carries a decoy under `tests/heldback/app-8880/`.
  `ref-unreadable` and `checkout-failed` were judged sound and stay; `checkout-failed` gains a
  second fixture (a committed file's object deleted from the workspace clone), tried in the
  same throwaway folder: the branch still resolved and both `git archive` and a checkout
  exited 255.
- Testability: cleanup was not checked after `checkout-failed` and `fetch-failed` →
  **accepted**: criterion 5 lists both, by the workspace-root listing.
- Testability: the suite criterion (raised against H1's criterion 6) → **accepted** for H2 as
  well: criterion 6, with one extra condition so that it is not already green before this
  task.
- Not raised by a critic, decided here because every result is now compared by deep-equal:
  which keys each reason carries. `commit` whenever the ref was listed; `testedCommit` exactly
  when the `run` command was attempted; `internal` carries neither, because no fixture can
  fix the moment an unexpected exception happens.
- Not raised by a critic: the non-blocking check moved to H1, where the asynchronous spawn is
  now required. H2 keeps only the under-the-cap case (criterion 3, last fixture).
- Scope: `medium` is "on the low side" for a task that adds asynchronous kill and timeout
  handling (the critic noted this was outside its brief) → **deferred** until the approval
  pass, where the label is Chad's to change. The asynchronous spawn itself is now H1's work,
  which reduces what H2 adds.

### Planner decisions on the reviser's three open points (2026-12-09)

- `MSYS_NO_PATHCONV=1` is set on the Docker process on both paths, seam and direct: **accepted**. Without it Git Bash rewrites `/workspace` on a Windows host and a correct implementation fails.
- Keys on an `error` result: **accepted as pinned in H2** — `commit` on every reason except `ref-unreadable` and `internal`; `testedCommit` only on `container-not-started` and `timeout`.
- H2 criterion 6 carries one condition more than H0's form (a passing line containing `timeout`): **accepted**, so the criterion is red at H2's fork point and proves something.


## H3 — the held-back result decides the outcome (hard)

**Issue `repo-6c0`, parked (`deferred`), depends on `repo-13o` and `repo-7sa`. Acceptance test
written at `tests/acceptance/repo-6c0/` (`a-outcome.js`, `b-guards.js`, `lib/harness.js`; 828 lines),
uncommitted. Red on today's code and red in the state the task starts from (H0, H1, H2 merged):
criteria 1 to 4 fail (79 checks), all 60 guard checks of criteria 5 and 6 pass. Proven able to
pass: 187 checks green against a reference implementation built outside the repository, with the
three earlier frozen tests still green on it and no existing frozen test turned red. Proven to
discriminate: 45 deliberately wrong implementations tried, 44 caught; the one not caught is a fixed
`timeoutMs`, which the spec marks `[untested]` (table in
`runs/planning/heldback/test-report-H3.md`). Frozen 2026-12-09 on Chad's approval and pushed; parked, run not approved.**

**Depends on H1 and H2 (the `runHeldBack` contract below) and on H0 (issue `repo-7sa`). H0 must
be merged before H3 is run: H3 is the task that makes held-back tests decide outcomes, and H0 is
what keeps the held-back commit out of the task workspace. Task order after H3: H5a (the
per-task report and pull-request lines), then H4.**

### Description

`runOneTask` in `runner/run.js` calls `runHeldBack` from `runner/heldback.js` once per task,
after the final file-scope gate and before publishing, and only when all three hold: the
outcome at that point is `done` or `partial`, the success evidence is complete
(`missingSuccessEvidence` returned nothing), and the file-scope gate passed. In every other case
`runHeldBack` is not called: the remote is not asked, Docker is not asked to `run` anything and
the manifest row has no `heldBack` key.

The contract H3 relies on, settled by H1 and H2: `runHeldBack(cfg, { ws, issueId, runId,
timeoutMs }, log, traceId)` resolves, and never rejects, to one of `{ result: 'absent' }`,
`{ result: 'pass', commit, testedCommit }`, `{ result: 'fail', commit, testedCommit, output? }`
or `{ result: 'error', reason, ... }`, where `reason` is one of `ref-unreadable`, `fetch-failed`,
`no-tests`, `config-unreadable`, `checkout-failed`, `container-not-started`, `timeout`,
`internal`.

- **The call.** H3 passes the workspace object `prepare()` returned as `ws`, the issue id, and
  `log.runId` as `runId`; the trace id is the task's own (`log.trace(issue.id)`); `timeoutMs` is
  not passed, so H2's 15-minute default applies `[untested: the real runHeldBack is called and
  its trace id and timeout are not observable without replacing the module; the issue id and
  the workspace are observed through criterion 1]`.
- **`absent`.** The manifest row, the attempt notes, every argument of every `bd` call and the
  pull-request body are exactly as today: no `heldBack` key and no held-back text in any of
  them. H1's own run-log line containing `no held-back ref` remains.
- **`pass`.** The outcome stands. The row carries `heldBack`: the result object exactly as
  `runHeldBack` returned it.
- **`fail` or `error`.** The outcome becomes `failed` and the issue `blocked`, whether the
  outcome before was `done` or `partial`. Publishing proceeds as for any failed task: the branch
  is pushed when the remote can be reached, and no pull request is opened. `exitCode` on the row
  stays what the container reported. The row has no `verifiedCommit`. The row carries
  `heldBack`: the result object exactly as returned.
- **No retry.** The task container is not relaunched and `runHeldBack` is called once.
- **Run log.** On `fail` or `error` the runner writes one error-level line containing
  `held-back result: fail` or `held-back result: error`, and `outcome overridden to failed`.
  The line may carry the reason code. It does not carry the held-back output.
- **Beads note.** On `fail` or `error` one fixed sentence is added to the task's usual attempt
  notes. It is sent as its own `bd note` and is also one entry of `row.attemptNotes`. The usual
  notes for a failed task are still written. Exactly one note matches `/held-back/i`. The
  sentence, on one line, single spaces, with the em dash U+2014, is for `fail`:

  `run <runId>: HELD-BACK TESTS FAILED — outcome overridden to failed. The detail is in the run report on the host (runs/<runId>/report.md) and is deliberately not recorded here.`

  and for `error`:

  `run <runId>: HELD-BACK TESTS GAVE NO VERDICT — outcome overridden to failed. The detail is in the run report on the host (runs/<runId>/report.md) and is deliberately not recorded here.`

- **Leak rule.** The reason code, the held-back output, and the held-back files' names and
  contents reach no `bd` call and no attempt note.
- **Schema.** `schemas/run.schema.json` declares `heldBack` as an optional key of a task row.

Two things a reader should know. First, until H5a is merged the run report does not yet show
the held-back detail, although the fixed sentence points at it. In that interval the detail is
in `runs/<runId>/run.json` (`heldBack.output` on the task's row) and the override is in the run
log. Second, this task changes one behaviour for tasks with no held-back tests: if the remote
cannot be asked at this point, the task ends `failed` and `blocked` (reason `ref-unreadable`).
Today it ends `done` with its branch unpushed.

### Constraints

Allowed implementation files: runner/run.js, schemas/run.schema.json, README.md, docs/STATUS.md, docs/pipeline-diagram.md.

- `runner/heldback.js` is not changed by this task `[untested: enforced by the host's
  file-scope gate through the allowed-files line above, not by a test in this folder]`.
- `outcomeFor` and `missingSuccessEvidence` in `runner/queue.js` do not change; the override is
  applied in `runner/run.js`, as the file-scope override is.
- The schema's root and its task row keep `additionalProperties: false`; `heldBack` is not in
  the row's `required` list.
- `runner/run.js` keeps the source-text pins that other frozen tests hold; criterion 6 lists
  them.
- No new dependencies. The frozen acceptance tests are never edited.

### Done means (tests in tests/acceptance/repo-6c0/)

Fixture: every case drives the real `runOneTask` with the real `runner/heldback.js`, against a
bare repository in the system temp folder holding one `main` commit with a
`pipeline.config.json` that names a `verifyCommand`. The issue id is `app-888`, the run id
`run-fixture`. Where a case says "ref present", the remote holds an unrelated commit under
`refs/pipeline/heldback/app-888` with one test file, `tests/heldback/app-888/hb-secret-name.sh`,
whose content includes `HB-CONTENT-MARK`. The test first deletes every inherited `GIT_*` and
`PIPELINE_*` variable, `RUN_DIR` and `NODE_TEST_CONTEXT`, then sets the workspace-root, Beads,
task-container, forge and Docker seams itself, with one workspace root per case. Four stubs:

- Beads: records every argument of every call.
- Task container: appends to a counter file each time it runs, commits `work.txt`, writes
  `status.json` and `verify.json`, and exits with a code the case chooses. Unless a case says
  otherwise it exits 0 with full success evidence: a passing latest attempt, `acceptance:
  'pass'`, and `verifiedCommit` equal to the branch head it just committed.
- Forge: records its arguments and a copy of the body file, and prints a fixed pull-request URL.
- Docker: one file per case, with its log path and its `run` exit code written into the file
  itself. It reads no inherited variable for either. It logs every call's arguments, answers
  `image inspect` with a fixed image id, and on `run` prints `hb-secret-name.sh`,
  `HB-CONTENT-MARK` and `HB-OUTPUT-MARK` before exiting.

The log object passed in has only `info`, `error`, `runId`, `trace` and `taskDir`.

1. **Pass.** Ref present, Docker `run` exit 0. The outcome is `done`; `prUrl` is the forge
   stub's URL; `row.heldBack` deep-equals `{ result: 'pass', commit: <the ref's SHA on the
   remote>, testedCommit: <the branch head on the remote after the push> }`;
   `row.verifiedCommit` is that same branch head; the Beads log has a `close` and no
   `--status blocked`; no attempt note matches `/held-back/i`; the Docker log has exactly one
   `run` call and its last argument ends `tests/heldback/app-888/`. With `verify.json` giving
   `regressions: 'fail'`, the outcome is `partial`, a pull request is opened, and `row.heldBack`
   has `result: 'pass'`. With no ref on the remote, the run log has a line containing
   `no held-back ref`.
2. **Override.** In each of the four cases below the outcome is `failed`, `exitCode` is 0,
   `prUrl` is null, the forge stub was never called, the Beads log has `--status blocked` and
   no `close`, the row has no `verifiedCommit` key, and the task-container stub ran exactly
   once.
   - Ref present, `run` exit 1: `pushed` is true and the branch is on the remote at
     `row.heldBack.testedCommit`; `row.heldBack` deep-equals `{ result: 'fail', commit: <the
     ref's SHA>, testedCommit: <that branch commit>, output: <exactly what the Docker stub
     wrote, untrimmed; it is shorter than 1500 characters> }`; the Docker log has exactly one
     `run` call.
   - The same with `regressions: 'fail'` (an outcome that would have been `partial`): `result`
     is `fail` and the common assertions above hold.
   - Ref present but its commit has no file under `tests/heldback/app-888/`: `row.heldBack`
     deep-equals `{ result: 'error', reason: 'no-tests', commit: <the ref's SHA> }`; `pushed`
     is true; the Docker log has no `run` call.
   - Ref present, and the task-container stub renames the bare remote's folder just before
     exiting 0: `row.heldBack` deep-equals `{ result: 'error', reason: 'ref-unreadable' }`;
     `pushed` is false; the Docker log has no `run` call.

   (Tightened 2026-12-09 to deep-equality: H1 pins `output` as untrimmed and H2 pins exactly
   which keys each reason carries.)
3. **What is recorded about an override.** In the exit-1 case of criterion 2: exactly one
   `bd note` call has the FAILED sentence (with `run-fixture` as the run id) as its whole note
   text, exactly one entry of `row.attemptNotes` equals it, and exactly one entry of
   `row.attemptNotes` matches `/held-back/i`; `row.attemptNotes` also has an entry starting
   `run run-fixture: outcome failed` and an entry starting `branch pushed for review:`; none of
   `hb-secret-name`, `HB-CONTENT-MARK` and `HB-OUTPUT-MARK` appears in any argument of any Beads
   call or in any entry of `row.attemptNotes`; exactly one run-log line contains
   `outcome overridden to failed`, it is error-level, it contains `held-back result: fail`, and
   it contains none of the three markers. In the `no-tests` and `ref-unreadable` cases: the
   same holds with the NO VERDICT sentence and `held-back result: error`, and neither `no-tests`
   nor `ref-unreadable` appears in any argument of any Beads call or in any entry of
   `row.attemptNotes`.
4. **Schema.** In `schemas/run.schema.json` the task row's properties include `heldBack`: type
   `object`, `additionalProperties: false`, `required` exactly `["result"]`, and exactly five
   properties — `result` with enum `pass`, `fail`, `error`; `commit` and `testedCommit` with a
   pattern that accepts 40 lowercase hex characters and rejects 39 characters, upper case and
   `HEAD`; `reason` with an enum of exactly the eight codes; `output` a string with `maxLength`
   1500. Every top-level key of every row from criteria 1 and 2 is declared on the row, and
   every key of every `row.heldBack` from criteria 1 and 2 is declared on `heldBack`.
5. **Where the held-back step has no say** `[guard]`. In each case below the Docker log has no
   `run` call and the row has no `heldBack` key.
   - Stuck, ref present: the task-container stub exits 10; the outcome is `stuck`.
   - Stuck, no ref on the remote: the same, and no run-log line contains `no held-back ref`
     (the remote was not asked).
   - Unearned success, ref present: exit 0 with commits and a passing `verify.json`, but the
     latest attempt in `status.json` is `fail`; the outcome is `failed`.
   - Scope-blocked, ref present: exit 0 with full success evidence; the fork-point config sets
     `scopePolicy: "required"`, the issue allows only `work.txt`, and the stub also commits one
     other path; the outcome is `failed` and `pushed` is false.
   - No ref, with a Docker stub that exits 1 on every call: the outcome is `done`, a pull
     request is opened, and no entry of `row.attemptNotes`, no argument of any Beads call and
     nothing the forge stub received (arguments or body) matches `/held-back/i`.
6. **Pins that other frozen tests hold** `[guard]`.
   - On lines of `runner/run.js` that are not comments, each of these appears: `fileMemoryNotes`,
     `queueSummary`, `shouldFileMemory`, `exitCode !== 20`, `rate limit hit (pause `,
     `wall-clock budget exhausted`, `issue stays in_progress`, `active total`, `starting task`,
     `cfg.concurrency`; one line has both `task finished: exit ` and `->`; one line increments
     `pauses` by one; `pauses` is a field of the row literal.
   - On those lines none of these appears: the word `waitForWindow`; the inline list
     `['done', 'partial', 'failed', 'stuck']`.
   - `createPauseGate(` appears exactly once, after `async function main(`.
   - `outcomeFor(0, { regressions: 'pass' })` deep-equals `{ status: 'done', beads: 'closed' }`;
     `outcomeFor(0, { regressions: 'fail' })` deep-equals `{ status: 'partial', beads: 'closed'
     }`; `outcomeFor(10, null)` deep-equals `{ status: 'stuck', beads: 'blocked' }`;
     `outcomeFor('killed', null)` deep-equals `{ status: 'failed', beads: 'blocked' }`.
   - `missingSuccessEvidence` returns null for a `done` outcome with a passing latest attempt,
     `acceptance: 'pass'` and `hasCommits: true`; returns null for a `failed` outcome with no
     evidence; and returns exactly `the branch has no commits past the fork point` for the
     first input with `hasCommits: false`.
   - In `schemas/run.schema.json` the root and the task row have `additionalProperties: false`,
     and the row's `required` list does not include `heldBack`.

Readings pinned 2026-12-09, after the test was written. They are part of these criteria:

- Criterion 3, `ref-unreadable` case: the entry starting `branch pushed for review:` is not
  required there, because the branch cannot be pushed when the remote is unreachable
  (criterion 2 requires `pushed` false). It is required in the exit-1 and `no-tests` cases.
- "Exactly one `bd note` call has the sentence as its whole note text" means a call whose
  arguments are exactly `note`, the issue id and the sentence; and exactly one `bd note` call
  in the run matches `/held-back/i`. The same single-note rule holds in the partial-then-fail
  case.
- Criterion 5, last case (no ref): "exactly as today" is checked against literals — the
  attempt notes, the full list of Beads calls, the row's key set and the pull-request body.
- Criterion 1, no ref: the row has no `heldBack` key.
- Criterion 4: each pattern is tested as a regular expression against 40 lowercase hex
  characters (accepted) and 39 characters, upper case and `HEAD` (rejected). No `type` is
  required on `result`, `reason`, `commit` or `testedCommit`.
- One call of `log.info` or `log.error` is one run-log line.
- The partial-pass case runs with a run-config wall-clock budget of 6 ms, which has no effect on
  a correct runner and exposes a `timeoutMs` derived from the run config. A fixed `timeoutMs`
  passed to `runHeldBack` stays behind the `[untested]` mark.
- Not tested: held-back output in run-log lines other than the override line.

Guards: 2 (criteria 5 and 6). Untested marks: 2.

Critic findings (testability: `runs/planning/heldback/critic-testability-H3.json`; ambiguity
and scope, H3 entries only: `critic-ambiguity-H1-H3.json`, `critic-scope-H1-H3.json`) and what
was done:

- Testability: the "not reached" criterion is green on today's code, is not labelled a guard,
  and its fixtures are not pinned → **accepted**: it is criterion 5, labelled `[guard]` and
  counted; the unearned and scope-blocked fixtures are exit 0, and the scope-blocked one
  carries full success evidence, a fork-point `scopePolicy: "required"` and one out-of-list
  committed path.
- Testability: nothing observes "the remote is not asked" → **accepted**: criterion 5 has a
  stuck case against a remote without the ref and requires that no log line contains
  `no held-back ref`. The critic's second stand-in (no new entry in the workspace root) is
  **rejected**: a stuck task's own workspace may legitimately be kept there, so the check would
  depend on cleanup rather than on the held-back step.
- Testability: the override is tested only from `done`; `partial` then `fail` has no test →
  **accepted**: second case of criterion 2.
- Testability: the reason code is not covered by the leak rule's test, and a second held-back
  note would pass → **accepted**: criterion 3 checks `no-tests` and `ref-unreadable` against
  every Beads argument and attempt note, and requires exactly one note matching `/held-back/i`.
- Testability: four Constraints have no criterion — (a) source-text pins, with an incomplete
  list → **accepted**: criterion 6 repeats the full list, each pin verified against
  `tests/acceptance/repo-teq/test.js` (A2, A6), `repo-i9y/test.js` (C7, C8) and
  `repo-dhp/test.js` (C5), and each confirmed green on today's `runner/run.js`. Two pins are
  **excluded**: `repo-iok/test.js` lines 255 to 258 expect `require('./concerns')` and
  `manifestFields(` in `run.js`; neither is there today, so those two checks are already red
  and are not this task's to hold. The i9y strings that may live in `runner/pause.js`
  (`relaunching in a fresh container…`, `giving up on the pause`) are left out because that
  test accepts them in either file. (b) `outcomeFor` and `missingSuccessEvidence` unchanged →
  **accepted**: fixed-input calls in criterion 6. (c) schema root and row, and `heldBack`
  optional → **accepted**: last line of criterion 6. (d) H3 may edit `runner/heldback.js` with
  no guard on H1's and H2's results → **accepted** by removing the file from the allowed list.
- Testability: "if the remote cannot be asked, the task fails" has no criterion at the
  `runOneTask` level, and "the branch is pushed" cannot hold then → **accepted**: fourth case
  of criterion 2, using the critic's fixture (the task-container stub renames the bare remote);
  the Description now says "publishing proceeds as for any failed task".
- Testability: "no `verifiedCommit`" is vacuous unless the fixture claims one → **accepted**:
  the default fixture claims the branch head; criterion 1 requires the key on the pass row and
  criterion 2 requires its absence on the fail row from the same fixture.
- Testability: values of `row.heldBack` not pinned, and the schema check covers top-level keys
  only → **accepted** in part: `pass` is deep-equal; `fail` has its exact key set and three
  exact values, with `output` pinned by the stub's marker and the length cap; every
  `row.heldBack` key is checked against the schema. Full deep-equality on `fail` and `error`
  rows is **deferred** until H1 and H2 pin whether `output` is trimmed and which keys an
  `error` result carries (see "Planner must decide").
- Testability: the existing Docker stub reads inherited variables, and inherited variables can
  redirect the test → **accepted**: the Fixture paragraph pins a Docker stub that carries its
  log path and exit code in its own file, and the removal of `GIT_*`, `PIPELINE_*`, `RUN_DIR`
  and `NODE_TEST_CONTEXT` before anything else.
- Testability: the fixed sentences are wrapped across lines, so spacing and the dash are not
  pinned → **accepted**: each is on one line, with "single spaces" and "U+2014" stated.
- Testability: existing frozen tests that reach `done` stay green only if the `absent` path is
  silent (no defect found) → **accepted** as confirmation: the last case of criterion 5 holds
  the row, notes, Beads arguments and pull-request body; the Fixture's log object has only
  `info` and `error`.
- Ambiguity: does the fixed sentence replace or join the usual notes, and is it in
  `row.attemptNotes` → **accepted**: it is added, it is its own `bd note`, and it is in
  `row.attemptNotes`; criterion 3 checks all three and that the usual notes remain.
- Ambiguity: what `heldBack` holds on a fail or an error → **accepted**: the result object
  exactly as returned.
- Ambiguity: "no held-back text anywhere" conflicts with H1's log line → **accepted**:
  "exactly as today" is limited to the row, attempt notes, Beads arguments and pull-request
  body, and the Description says H1's line remains.
- Ambiguity: the call's arguments are not stated → **accepted**: `log.runId`, the task's trace
  id, no `timeoutMs`; marked `[untested]` for the two parts a test cannot see.
- Ambiguity: what the run log may carry on fail and error → **accepted**: one error-level line
  with pinned phrases; it may carry the reason code and must not carry the output; criterion 3.
- Ambiguity: `runner/heldback.js`, its unit test and its script are allowed but no change is
  asked for → **accepted**: all three removed from the allowed files; no criterion needs them.
- Scope: H3's passing state promises a report that only H5 delivers → **accepted**: the order
  becomes H1, H2, H3, H5a, H4; H3 writes an error-level log line for the override; and the
  Description says that until H5a the detail is in `run.json` and the run log.
- Scope: undeclared dependency on H0 → **accepted**: stated at the head of the section.
- Scope: seven criteria against the playbook's 3 to 6 → **accepted**: six criteria; the fail
  and no-verdict cases are merged into criterion 2 as the critic proposed.
- Scope: `runner/heldback.js` and its test files in the allowed list → **accepted**: removed
  (same change as the ambiguity finding).
- Scope: "the remote is not asked" and the `ref-unreadable` path have no H3 criterion →
  **accepted**: criterion 5 (second case) and criterion 2 (fourth case).
- Scope: the `hard` label fits and no split is needed → **accepted**: label unchanged.

### Open points raised by the reviser

1. **`row.heldBack` is not deep-equal on `fail` and `error` rows.** The decision asked for
   deep-equality in every case. The settled contract writes an error result as
   `{ result: 'error', reason, ... }` and does not say what the trailing keys are, and H1 does
   not say whether `output` is trimmed. A frozen deep-equal would have to guess both. Nearest
   workable form used: `pass` is deep-equal; `fail` has its exact key set, three exact values
   and `output` containing the stub's marker within 1500 characters; `error` has `result` and
   `reason` exact, keys limited to the five the schema declares, and SHAs exact where present.
   If H1 and H2 pin the exact keys per reason and the trimming rule, criteria 2 can be
   tightened to deep-equal before the freeze.
2. **The schema and "exactly as returned" must agree with H2.** Criterion 4 declares five keys
   on `heldBack` with `additionalProperties: false`. If H2's error result can carry any key
   other than `result`, `reason`, `commit`, `testedCommit`, `output`, a row written "exactly as
   returned" would break the schema. H2 needs to state that it never does, or H3 needs the
   extra key names.
3. **The wording of the run-log line is my choice.** The decision said the line "states the
   override and the result" without giving words. I pinned two phrases, `held-back result:
   <result>` and `outcome overridden to failed`, so that a test can find the line among any
   lines `runner/heldback.js` writes itself. Change the phrases if you want different words;
   something has to be pinned.
4. **Two frozen checks in `tests/acceptance/repo-iok/test.js` (lines 255 to 258) are red on
   today's `runner/run.js`** (`require('./concerns')` and `manifestFields(` are not in the
   file). They are excluded from criterion 6 as instructed. Whether `repo-iok` is a task that
   has not been run yet or a frozen test that has gone stale is outside H3 and worth a look.

**Planner decisions (2026-12-09).** Points 1 and 2: H2 now pins exactly which keys each `error` reason carries and H1 pins that `output` is untrimmed, so criterion 2 is to be tightened to deep-equal before H3 is frozen, and H2 never returns a key outside the five the schema declares. Point 3: the two log phrases are **accepted**. Point 4: `repo-iok` is a task whose implementation is on an unmerged branch, not a stale test; if it merges before H3 is frozen its two pins join criterion 6.

## H5a — the report and the pull request show a task's held-back result (medium)

**Issue `repo-lh4`, parked (`deferred`), depends on `repo-6c0` (H3). Acceptance test written at
`tests/acceptance/repo-lh4/` (`a-report.js`, `b-pr-body.js`, `c-pass-through.js`, `lib/`; 1118
lines), uncommitted. Red on today's code and red in the state the task starts from (H0 to H3 in
place): criteria 1 to 4 fail (48 checks), all 10 guard checks pass. Proven able to pass: 90 checks
green against a reference change built outside the repository and deleted, with no existing test
turned red. Proven to discriminate: 68 deliberately wrong implementations tried, 67 caught; the one
not caught is a case the spec leaves unspecified (table in
`runs/planning/heldback/test-report-H5a.md`). Frozen 2026-12-09 on Chad's approval and pushed; parked, run not approved.**

**Depends on H3 (the `heldBack` key on a manifest row). Order after H3: H5a, then H4, then H5b.
H5a comes directly after H3 because H3's fixed Beads sentence sends the reader to the run
report. Until H5a is merged, the held-back detail exists only in `run.json`, so H3 is not used
for a real run before H5a is merged.**

### Description

H3 puts the held-back result on a task's manifest row as `heldBack`, in one of three shapes:
`{ result: 'pass', commit, testedCommit }`, `{ result: 'fail', commit, testedCommit, output? }`,
or `{ result: 'error', reason, ...optional commit, testedCommit, output }`. A task with no
held-back tests has no `heldBack` key. This task makes that result visible in two places.

**The run report** (`renderReport` in `runner/report.js`), inside the task's own section. A
task's section is the lines from its `## <issueId> — ` heading up to the next line starting
`## ` or the `---` line. In every line below, the dash is the em dash U+2014 with one space on
each side.

- **Pass.** The line `- Held-back tests: **pass**` directly after that task's
  `- Regressions: **…**` line, and before the blank line and fenced evidence block that may
  follow it. A pass row that has no `verification` object has no regression line; it renders
  exactly as the same row without `heldBack`.
- **Fail.** Directly after the blank line that ends the task's `**Verification evidence**`
  block, and before `**Stuck state**`, `**File-scope violation — nothing pushed**`,
  `**Attempt notes**` and `**Error:**` when the row has them: the line
  `**Held-back tests failed — outcome overridden, no pull request**`, then an empty line.
- **Error.** In the same place: the line
  `**Held-back tests gave no verdict (<reason>) — outcome overridden, no pull request**`, where
  `<reason>` is the row's `heldBack.reason` unchanged, then an empty line. Rendering of an error
  row with no `reason` is not specified; H3 never writes one.
- **The output block**, for fail and error alike, only when `output` is present. "Present" means
  a string that is not empty after trimming. Directly after the empty line above: a line of
  three backticks, the output, a line of three backticks, an empty line. The output is trimmed
  the way `renderReport` trims verification evidence today (`String(output).trim()`, which
  removes white space at both ends and nothing else) and is otherwise inserted unchanged.
- **Three backticks inside the output.** Nothing is escaped. The fence is the plain
  three-backtick line the existing evidence block uses, and that block has no handling for this
  case either. A line of three backticks inside `output` therefore appears as it is, and a
  Markdown viewer may end the block early at that line. The text is still complete in the file.
  This is pinned by criterion 2 so the two blocks keep behaving the same way.
- **No `heldBack`.** The section has no held-back text in any letter case.

**The pull-request body** (`buildPrBody` in `runner/publish.js`) accepts a new key, `heldBack`.
When `heldBack.result` is `pass` and the body has a `- Regression suite:` line, the line
`- Held-back tests: **pass**` follows that line directly. In every other case the body is
exactly today's: result `fail`, result `error`, no `heldBack`, or a pass with no verifier
evidence (`verify` absent, so no regression line).

**The pass-through.** `runOneTask` in `runner/run.js` hands the result it already has to
`publish`, and `publish` hands it to `buildPrBody` as `heldBack`. That is the only change to
`runner/run.js` `[untested: a limit on the diff, enforced by the file-scope gate and review]`.

A manifest whose rows carry no `heldBack` renders exactly as today, and so does the pull-request
body built without the key.

### Constraints

Allowed implementation files: runner/report.js, runner/publish.js, runner/run.js, tests/unit/pr-body.test.js, scripts/test-report.sh, README.md, docs/STATUS.md.

- No new dependencies. The frozen acceptance tests are never edited.
- `renderReport` and `buildPrBody` stay pure: the same input gives the same text.
- The skipped-task block is not part of this task (that is H5b).
- The two existing unit suites on the list may be extended; no criterion depends on them.

### Done means (tests in tests/acceptance/repo-lh4/)

Fixture: plain Node scripts. Each first deletes every inherited `GIT_*` and `PIPELINE_*`
variable, `RUN_DIR` and `NODE_TEST_CONTEXT`, and every git commit it makes uses an explicit
identity (`-c user.name=… -c user.email=…`). Criteria 1, 2, 3 and 5 call `renderReport` and
`buildPrBody` directly on fixed inputs.

Manifest A has four rows in this order, each with `attemptNotes: ['note <issueId>']`:

- `t-pass`: outcome `done`, `verification: { acceptance: 'pass', regressions: 'pass', evidence:
  'EVID-PASS' }`, `heldBack: { result: 'pass', commit, testedCommit }` (two fixed 40-hex values).
- `t-fail`: outcome `failed`, `verification: { acceptance: 'pass', regressions: 'absent' }`,
  `heldBack` of result `fail` whose `output` is, in order: a newline, two spaces,
  `FAIL-MARK first line`, a newline, three backticks, a newline, `FAIL-MARK last line`, two
  newlines.
- `t-error`: outcome `failed`, `verification` with `evidence: 'EVID-ERR'`, `heldBack: { result:
  'error', reason: 'timeout', output: 'ERR-MARK partial output\n' }`.
- `t-none`: outcome `done`, a `verification` object, no `heldBack`.

Manifest B has four rows: `t-fail-bare` (result `fail`, no `output` key); `t-fail-blank` (result
`fail`, `output` of two spaces and a newline); `t-error-bare` (`{ result: 'error', reason:
'no-tests' }`, plus `stuckState: 'STUCK-MARK'` on the row); `t-pass-bare` (result `pass`, no
`verification` key). The first three have a `verification` object and attempt notes.

1. `renderReport(A)`, split into sections. Each sequence below is consecutive lines, appears
   inside the named section, and appears exactly once in the whole report:
   - `t-pass`: `- Regressions: **pass**`, `- Held-back tests: **pass**`, an empty line, a line of
     three backticks, `EVID-PASS`.
   - `t-fail`: `- Regressions: **absent**`, an empty line,
     `**Held-back tests failed — outcome overridden, no pull request**`, an empty line, a line of
     three backticks, `FAIL-MARK first line`, a line of three backticks, `FAIL-MARK last line`, a
     line of three backticks, an empty line, `**Attempt notes**`.
   - `t-error`: `EVID-ERR`, a line of three backticks, an empty line,
     `**Held-back tests gave no verdict (timeout) — outcome overridden, no pull request**`, an
     empty line, a line of three backticks, `ERR-MARK partial output`, a line of three backticks,
     an empty line, `**Attempt notes**`.
   - `t-none`: no line of its section matches `held-back` in any letter case. The whole report
     has exactly three lines matching it in any letter case.
2. Layout details, on the same two manifests:
   - Removing from `renderReport(A)` exactly the 1 line added to `t-pass`, the 8 added to
     `t-fail` (from the bold line to the empty line after the closing fence) and the 6 added to
     `t-error` gives a string equal to `renderReport` of A with `heldBack` deleted from every row.
   - In `renderReport(B)`: for `t-fail-bare` and for `t-fail-blank`, the bold fail line is
     followed by an empty line and then directly by `**Attempt notes**`, with no line of three
     backticks between them; for `t-error-bare`, the line
     `**Held-back tests gave no verdict (no-tests) — outcome overridden, no pull request**` comes
     before `**Stuck state**` in its section; the section of `t-pass-bare` equals the section of
     the same row rendered without `heldBack`.
   - `renderReport(A)` called twice returns the same string.
3. `buildPrBody` on one fixed input with verifier evidence (`verify` with `acceptance`, `build`,
   `regressions` and `acceptanceOutput`):
   - With `heldBack: { result: 'pass' }` the body has `- Held-back tests: **pass**` exactly
     once, directly after the line starting `- Regression suite:`; removing that one line gives
     a string equal to the body built without `heldBack`.
   - With `heldBack` of result `fail` (carrying `output: 'X-OUT'`), and with `heldBack` of result
     `error` (carrying a reason and an output), the body equals the body built without
     `heldBack`.
   - With `heldBack: { result: 'pass' }` and `verify: null`, the body equals the body built
     from the same input without `heldBack`.
4. A drive of the real `runOneTask`, with H3's fixture: a bare repository in the system temp
   folder with a held-back ref for the task, a task-container stand-in that commits and exits 0
   with full success evidence and a `verify.json` naming a regression result, a Docker stand-in
   whose `run` exits 0, a Beads stand-in, and a forge stand-in that appends one record per call
   holding `PR_BODY` and the content of the file named by `PR_BODY_FILE`. Result: the forge
   stand-in was called exactly once; the row's `prUrl` is the stand-in's URL and
   `row.heldBack.result` is `pass`; `PR_BODY` and the file content are equal; and each contains
   `- Held-back tests: **pass**` exactly once, directly after the line starting
   `- Regression suite:`.
5. `[guard]` With no `heldBack` anywhere: `renderReport` of one fixed manifest (a `done` row
   with a pull request and evidence, and a `stuck` row) equals a literal written into the test
   from today's output; `buildPrBody` of the criterion 3 input without `heldBack` equals a
   literal; neither text matches `held-back` in any letter case.

Readings pinned 2026-12-09, after the test was written. They are part of these criteria:

- Criterion 4's fixture uses a `verify.json` with `regressions: 'pass'`, and the line before the
  held-back line is exactly `- Regression suite: **pass**`.
- Beyond the numbered criteria the test asserts only what the Description states: a row that
  carries build output and evidence as well (the fail block comes before the later blocks; the
  output is inserted unchanged apart from the trim and drawn like an evidence block of the same
  text); whole-text equality for the fixed manifests; criterion 3 on a second input (partial,
  endpoint mode, second attempt); `heldBack` of `null` or `undefined` gives today's
  pull-request body; `renderReport` does not modify the manifest it is given.
- Criterion 5 compares against two further literals of today's output besides the one named:
  the first fixed manifest without `heldBack`, and the second pull-request input.
- No outcome is specified, and none is tested, for: a fail or error row with no
  `verification` object (the held-back step never writes one); an error row with no
  `reason`; an `output` that is not a string.

Guards: 1 (criterion 5). Untested marks: 1.

Critic findings (testability, `runs/planning/heldback/critic-testability-H5.json`; scope,
`runs/planning/heldback/critic-scope-H1-H3.json`) and what was done:

- Scope, first finding: H3's note points at a report that only H5 delivers, with H4 in between →
  **accepted**: the report and pull-request lines are now H5a, directly after H3, and the
  heading paragraph says H3 is not used for a real run before H5a. The skipped block moved to
  H5b, after H4.
- Testability H5, second finding: "contains" does not pin the place, and one-row fixtures let a
  renderer print every line under the wrong task → **accepted**: criterion 1 uses a four-row
  manifest with distinct markers, checks each sequence inside its own section and exactly once,
  and the Description names the anchor for each line.
- Testability H5, third finding, parts (a), (b), (c), (e): blank line before the fence, trimming,
  backticks inside the output, a fenced block on an error row → **accepted**: all four are stated
  in the Description and pinned by criteria 1 and 2. For (c) the decision is "no escaping, same
  as the evidence block", tested, with no untested mark. Parts (d) and (f) concern the skipped
  block and are answered under H5b.
- Testability H5, fourth finding: letter case of the "no held-back text" check, and "exactly as
  today" weaker than stated → **accepted**: criteria 1 and 5 match in any letter case, criterion
  5 compares with a literal, and criterion 2 compares with the rendering of the same manifest
  without `heldBack`. The `skipped` half is under H5b.
- Testability H5, fifth finding: the line could be printed for a fail or an error, and `verify`
  absent was unpinned → **accepted**: criterion 3 requires equality with today's body for
  `fail`, `error`, and a pass with `verify: null`.
- Testability H5, sixth finding: "runner/run.js changes only to pass heldBack" had neither a
  criterion nor a mark → **accepted**: it carries an `[untested]` mark and the count is 1.
- Testability H5, seventh finding: inherited environment, and "exactly once" on both the body
  file and the body passed by value → **accepted**: the Fixture paragraph and criterion 4.
- Testability H5, first finding (skipped block when every task was skipped) → **deferred** to
  H5b, where it is accepted.

## H4 — held-back tests are required in endpoint mode (medium)

**Issue `repo-ku6`, parked (`deferred`), depends on `repo-lh4` (H5a). Acceptance test written at
`tests/acceptance/repo-ku6/test.js` (735 lines), uncommitted. Red on today's code and red on the
state the task starts from (H0 to H3 in place): criteria 1 to 5 fail (25 checks), all 23 guard
checks pass. Proven able to pass on both states: 124 checks green against a reference
implementation built outside the repository and deleted, with no existing frozen test turned red.
Proven to discriminate: 29 deliberately wrong implementations caught (table in
`runs/planning/heldback/test-report-H4.md`). Not proven anywhere: the time-bound check's own
Linux fixture (its logic was shown with a Windows stand-in outside the test). Frozen 2026-12-09 on Chad's approval and pushed; parked, run not approved.**

**Depends on H5a for file order only (both change `runner/run.js`). Next in order: H5b. After
H4 a skipped task is named in the run log and in `run.json`; the run report names it only after
H5b. H4 is not used for a real endpoint-mode run before H5b is merged.**

### Description

**The extraction.** The stretch of `main()` in `runner/run.js` from reading the ready queue to
writing the report becomes one function, `runQueue(cfg, log, token, gate, startedAt)`, exported
from `runner/run.js` itself and defined above `main()` in that file.

- `runQueue` reads the ready queue, logs the queue-summary line (unchanged: it lists every ready
  task, including ones skipped below), applies the endpoint-mode requirement, runs the remaining
  tasks through `drainQueue` and `runOneTask`, logs the `queue drained: ` line, writes
  `run.json` and `report.md` into `log.dir`, logs `run report: <file>`, and resolves
  `{ ok: true, manifest, reportFile }`.
- `run.json` keeps its root fields: `runId` (`log.runId`), `startedAt` (the value passed in),
  `finishedAt`, `targetRepo` (`cfg.targetRepoRemote`), `concurrency` (`cfg.concurrency`), `tasks`.
- When the ready queue cannot be read, `runQueue` logs the error-level line
  `cannot read the Beads ready queue: <error>`, writes neither file, and resolves
  `{ ok: false, error }`.
- `runQueue` never calls `process.exit` and never touches Docker or the network scripts.
- `main()` builds the pause gate (a call to `createPauseGate`) and calls `runQueue` `[untested:
  main() sits behind the Docker preflight, which has no test seam, so no script can execute it;
  criterion 4 holds a weak check of the source text, and the proof of behaviour is the
  interactive run]`. On `ok: false`, `main()` does what it does today: it tears the pipeline
  network down and exits with code 1. On `ok: true` it tears the network down and logs the
  `run finished` line `[untested: the same reason; neither the exit code nor the teardown can be
  observed without running main()]`.

**The requirement.** In endpoint mode (`cfg.modelEndpoint` present), after the ready queue is
read and before any task starts, `runQueue` asks `cfg.targetRepoRemote` once which refs exist
under `refs/pipeline/heldback/`.

- The question is asked by a new module, `runner/heldback-required.js`, which exports
  `listHeldBackIds(remote, timeoutMs)` and the constant `HELDBACK_QUERY_TIMEOUT_MS` (60000). It
  returns, or resolves to, `{ ok: true, ids }` or `{ ok: false, error }`. `ids` holds, for each
  ref whose full name starts with exactly `refs/pipeline/heldback/`, the rest of the name. A
  branch such as `refs/heads/refs/pipeline/heldback/app-2`, which git also lists for that
  pattern, is not counted.
- A remote that answers with no such refs is `ok: true` with an empty list. It is not a failed
  check.
- The question is bounded in time. `timeoutMs` defaults to `HELDBACK_QUERY_TIMEOUT_MS`; at the
  bound the git process is stopped and the result is `ok: false`. `runQueue` uses the default
  `[untested: showing that the default is what runQueue applies would need a test that waits the
  full 60 seconds; criterion 3 proves the bound with a shorter value passed in]`.
- A ready task whose id is not in the list, compared exactly, is skipped with the reason
  `no held-back tests; required in endpoint mode`.
- When the result is `ok: false`, every ready task is skipped with the reason
  `held-back check failed; required in endpoint mode`.
- A skipped task is left alone: no Beads call names it, no workspace is prepared for it, the
  task container does not start for it. It does not stop later tasks.
- Each skipped task is named once in the log: one error-level line, traced to that issue
  (`log.trace(<id>)`), with the message `skipped <id>: <reason>`. These lines are in queue order
  and all come before the first task starts. When the check failed there is, before them, one
  more error-level line starting `held-back check failed: ` followed by git's message. Git's
  message goes to the log only.
- Each skipped task is named once in `run.json`: a root array `skipped`, in queue order, of
  `{ issueId, title, reason }`, where `title` is the issue's title or an empty string. The key
  is omitted when nothing was skipped. A skipped task has no row in `tasks`.
- `schemas/run.schema.json` declares `skipped`.
- Epics are unaffected: they are never in `skipped`.
- Without `cfg.modelEndpoint` nothing changes: the remote is not asked, a task with no held-back
  ref runs, and `run.json` has no `skipped` key.
- A new unit suite keeps the check in the full test sweep.

### Constraints

Allowed implementation files: runner/run.js, runner/heldback-required.js, schemas/run.schema.json, tests/unit/heldback-required.test.js, scripts/test-heldback-required.sh, README.md, docs/STATUS.md, docs/pipeline-diagram.md.

- No new dependencies. The frozen acceptance tests are never edited.
- `runOneTask` does not make this check: frozen tests call it in endpoint mode against a remote
  with no held-back ref and require `done`.
- `runner/queue.js` and `runner/report.js` are not changed. Showing `skipped` in the report is
  H5b.
- `runner/run.js` keeps every source-text pin listed in criterion 6, keeps exporting
  `drainQueue`, `executeTask` and `runOneTask`, and only adds to its exports.
- The new module is one file directly in `runner/` (a frozen test copies only the top-level
  `.js` files of that folder).
- The schema's root and task row keep `additionalProperties: false`; `skipped` is optional.

### Done means (tests in tests/acceptance/repo-ku6/)

Fixture: plain Node scripts. Each first deletes every inherited `GIT_*` and `PIPELINE_*`
variable, `RUN_DIR` and `NODE_TEST_CONTEXT`, then sets the seams itself, and every git commit it
makes uses an explicit identity. `R1` is `no held-back tests; required in endpoint mode`; `R2` is
`held-back check failed; required in endpoint mode`.

Fixture F, built fresh for each case that uses it:

- A bare repository in the system temp folder with `main` (a README and a
  `pipeline.config.json`), the refs `refs/pipeline/heldback/app-1` and
  `refs/pipeline/heldback/app-3`, and two decoys: `refs/pipeline/heldback/app-20` and the branch
  `refs/heads/refs/pipeline/heldback/app-2`.
- A Beads stand-in that records every argument list. It answers `ready` with five entries in
  this raw order: `app-1` (priority 2, title `one`), `app-2` (priority 1, created
  `2026-01-02`, no title), `e-1` (an epic, priority 0), `app-4` (priority 1, created
  `2026-01-01`, title `four`), `app-3` (priority 0, title `three`). The runner's own queue
  order is therefore `app-3`, `app-4`, `app-2`, `app-1`. That order differs from the raw order
  and, for the two tasks to be skipped, from the order by id.
- A task-container stand-in that appends its `ISSUE_ID` to a record file and exits 10. When the
  id is `app-3` it first deletes `refs/pipeline/heldback/app-1` from the bare repository.
- `cfg.modelEndpoint` set, `cfg.concurrency` 1, a workspace root of its own,
  `PIPELINE_KEEP_WORKSPACE=1` (so a prepared workspace is still on disk afterwards), a log
  stand-in that records level, trace and message with `runId: 'run-fixture'`, and a gate that
  always admits.

1. Fixture F, `runQueue` required from `runner/run.js`. All of these hold:
   - It resolves `ok: true`. The task-container record is exactly `app-3` then `app-1`. After
     the run `refs/pipeline/heldback/app-1` no longer exists on the remote, which shows the
     stand-in deleted it and `app-1` still ran: the remote was asked once, before any task.
   - The workspace root holds exactly two entries, one starting `pipeline-app-1-` and one
     starting `pipeline-app-3-`.
   - The Beads record contains `update app-3 --status in_progress`, exactly one call whose first
     argument is `ready`, and no argument list naming `app-2` or `app-4`.
   - `run.json` has `skipped` deep-equal to `[{ issueId: 'app-4', title: 'four', reason: R1 },
     { issueId: 'app-2', title: '', reason: R1 }]`; `tasks` has exactly two rows, `app-1` and
     `app-3`; `e-1` is in neither array.
   - The log holds exactly one error-level message `skipped app-4: ` + R1 with trace
     `run-fixture/app-4`, and exactly one `skipped app-2: ` + R1 with trace `run-fixture/app-2`,
     in that order, both before the first message starting `starting task`. No message starting
     `skipped ` names `app-1`, `app-3` or `e-1`, and none starts `held-back check failed`.
2. The two other answers the remote can give, with the same ready queue:
   - Remote path that does not exist: `ok: true`; `skipped` is `app-3`, `app-4`, `app-2`,
     `app-1` in that order, each with R2; `tasks` is empty; the task-container record is empty or
     absent and the workspace root is empty; the Beads record holds exactly one call, `ready`;
     the log holds exactly one error-level message starting `held-back check failed: `, and
     after it one `skipped <id>: ` + R2 message for each of the four ids.
   - A reachable bare repository with `main` and no ref under `refs/pipeline/heldback/`: the same
     four entries in the same order, each with R1; the task-container stand-in never ran; no log
     message starts `held-back check failed`.
3. `runner/heldback-required.js`, called directly:
   - `HELDBACK_QUERY_TIMEOUT_MS === 60000`.
   - On an untouched Fixture F remote, `listHeldBackIds(remote)` gives `ok: true` and `ids`
     that, sorted, deep-equal `['app-1', 'app-20', 'app-3']`. On the remote with no held-back
     refs it gives `ok: true` and an empty list. On the path that does not exist it gives
     `ok: false` with a non-empty string `error`.
   - The bound: with a stand-in program named `git` first on `PATH` that runs `exec sleep 20`
     whenever one of its arguments is `ls-remote`, `listHeldBackIds(remote, 500)` gives
     `ok: false`. Elapsed time is not asserted. A build with no bound fails this check without
     any timing assertion: after 20 seconds the stand-in exits 0 with no output, which reads as
     `ok: true` with an empty list. This check runs where a program can be started by the bare
     name `git` from a script file, which is the Linux task container; on Windows the test
     prints a `NOTE` line and skips this one check, as `tests/acceptance/repo-xwx/runner-facts.js`
     does for its own stand-in on `PATH`.
   - `bash scripts/test-heldback-required.sh`, run with every `PIPELINE_*` and `GIT_*` variable
     and `NODE_TEST_CONTEXT` removed, exits 0 and prints at least 3 lines starting `PASS` and
     none starting `FAIL`, counting both output streams. This proves the suite is wired in; the
     checks above are the proof of behaviour.
4. What `runQueue` writes and returns:
   - In the criterion 1 run: the root keys of `run.json` are exactly `runId`, `startedAt`,
     `finishedAt`, `targetRepo`, `concurrency`, `tasks`, `skipped`; `runId` is `run-fixture`,
     `startedAt` is the value passed in, `targetRepo` is the remote path, `concurrency` is 1.
     The returned `manifest` deep-equals the file. `reportFile` is `report.md` in `log.dir`, and
     its content equals `renderReport(manifest)`. The log holds a message equal to
     `queueSummary` of the four ready tasks in queue order and the epic, the message
     `queue drained: app-3=stuck, app-1=stuck`, and the message `run report: ` + `reportFile`.
   - Nothing to skip: in endpoint mode with `ready` answering only `app-3` and `app-1`, and in
     default mode (no `cfg.modelEndpoint`) with `ready` answering only `app-2`, the listed tasks
     ran and neither `run.json` nor the returned manifest has an own property `skipped`. In the
     default-mode case no log message starts `skipped ` or `held-back check failed`.
   - Default mode with the remote path that does not exist and `ready` answering `app-1`: one
     row, `app-1`, outcome `failed`; no `skipped` property; no message starting
     `held-back check failed`.
   - Unreadable queue: with a Beads stand-in whose `ready` call exits 1, and `process.exit`
     replaced by a recorder for the call, `runQueue` resolves `ok: false` with a non-empty string
     `error`; the recorder was not called; `log.dir` has neither `run.json` nor `report.md`; the
     log holds one error-level message starting `cannot read the Beads ready queue: `.
   - Weak, on the source text only, because `main()` cannot be executed: in `runner/run.js`
     with comment lines removed, the text from `async function main(` to the
     `if (require.main === module)` line contains `runQueue(` and none of `readyQueue(`,
     `drainQueue(`, `writeManifest(`, `writeReport(`; and the text from the start of `runQueue`
     to `async function main(` contains neither `process.exit(` nor `networkDown(`. This cannot
     tell a call whose result is used from one whose result is thrown away.
5. `schemas/run.schema.json`: the root declares `skipped` as an array and does not list it in
   `required`; its items are objects with `additionalProperties: false`, `required` holding
   `issueId` and `reason`, `issueId` and `title` declared as strings, and `reason` an enum of
   exactly R1 and R2. Every key of every `skipped` entry produced in criteria 1 and 2, and every
   root key of the `run.json` from criterion 1, is declared. The root and the task row still
   have `additionalProperties: false`, and the task row's `outcome` enum is unchanged.
6. `[guard]` Existing behaviour that this restructure must keep:
   - `runOneTask`, called directly in endpoint mode for `app-2` (no ref), starts the
     task-container stand-in and returns a row with outcome `stuck`.
   - `runner/run.js` can be required in a child process without running anything (exit 0), and
     its exports include `drainQueue`, `executeTask` and `runOneTask`.
   - The source-text pins that other frozen tests hold on `runner/run.js`, each checked against
     the frozen file named and each green today. With comment lines removed (lines that start,
     after white space, with `//`, `*` or `/*`): exactly one `createPauseGate(`, placed after
     `async function main(`, and no `waitForWindow` (`repo-i9y`, C7); `fileMemoryNotes`,
     `queueSummary`, `shouldFileMemory` and `exitCode !== 20` (`repo-teq` A6, `repo-4l8` F6,
     `repo-i9y` C8); a `writeManifest(` call whose arguments contain `concurrency`, and the text
     `cfg.concurrency` (`repo-teq` A2); `rate limit hit (pause `, a line that increments
     `pauses`, `wall-clock budget exhausted`, `issue stays in_progress`, `active total`,
     `starting task`, one line holding both `task finished: exit ` and `->`, and `pauses` as a
     row field (`repo-i9y` C8).
   - Not repeated here: `repo-iok` A3 pins `manifestFields(` and `require('./concerns')` in
     `runner/run.js`. Both are red on `main` today, because `runner/concerns.js` is not on
     `main`, so they cannot be guards for this task.

Readings pinned 2026-12-09, after the test was written. They are part of these criteria:

- "No workspace is prepared" for a skipped task is checked three ways, because a count of
  folders afterwards cannot see one that was prepared and removed: no folder named for a
  skipped task appears in the workspace root at any time during the run; exactly one
  `bd memories` call is made per task that runs (workspace preparation makes that call); and
  the skip line is the only log entry traced to a skipped task.
- "Each skipped task is named once in the log" means exactly one log entry traced to that
  task and exactly one message starting `skipped ` for it. The queue-summary line also
  contains the ids.
- "Git's message goes to the log only": neither the text after `held-back check failed: ` nor
  any line of it of 20 or more characters appears in `run.json` or `report.md`, and
  `run.json`'s root keys in that case are the same seven as in a normal run plus `skipped`.
- The two task rows are compared as a set; the manifest writer orders rows itself.
- "The text of `runQueue`" is taken from the first `function runQueue(` (with or without
  `async`) or `const`/`let`/`var runQueue =` in the comment-stripped file. A re-export from
  another file does not count as defined in `runner/run.js`.
- If the text of `runQueue` contains `networkDown(`, the test does not execute it (that script
  reaches Docker with no seam) and fails the criteria that need it by name.
- The unit suite is started with `PIPELINE_*`, `GIT_*` and `NODE_TEST_CONTEXT` removed.
- The time-bound check is reached only once the new module exists, so it prints nothing in the
  red state on any platform; on Windows it prints a `NOTE` and is skipped.

Guards: 1 (criterion 6). Untested marks: 3.

Critic findings (testability, one pass; full text in
`runs/planning/heldback/critic-testability-H4.json`) and what was done:

- First finding: nothing proves `main()` calls `runQueue` → **accepted**: the mark stays for the
  behaviour, and criterion 4 adds the weak source-text check, labelled weak. To give that check
  a fixed region, the Description requires `runQueue` to be defined above `main()`.
- Second finding: the source pins in the Constraints had no criterion, and no other frozen test
  runs during the task → **accepted**: criterion 6 repeats them as a guard. Each was checked
  against the named frozen file and against today's `runner/run.js`. The two `repo-iok` pins are
  left out because they are already red today.
- Third finding: the extraction is safe only under conditions the spec did not state →
  **accepted**: `runQueue` is exported from `runner/run.js` itself (Description, criterion 1),
  the gate is built in `main()` and passed in, exports are only added to, and the new module is
  one file directly in `runner/` (Constraints).
- Fourth finding: "the workspace root has folders for those two only" is false after cleanup →
  **accepted**: the fixture sets `PIPELINE_KEEP_WORKSPACE=1` and criterion 1 requires exactly
  the two entries. This form was chosen over the log-line form because it rests on folders on
  disk, not on the wording of a log line this task does not own.
- Fifth finding: the mark on the time bound gave a reason that was not true → **accepted**: the
  bound is a named constant with a value, the function takes a shorter one, and criterion 3
  tests it with a stand-in `git` on `PATH`. That form was chosen over the `ssh://` remote with a
  sleeping `GIT_SSH_COMMAND` because a correct implementation may set that variable itself to
  stop prompts, and because the stand-in is the direct child that gets stopped. One mark
  remains, for the default value being the one `runQueue` applies.
- Sixth finding: "once", "before any task starts" and "considered once" had no criterion →
  **accepted**: the stand-in for `app-3` deletes `app-1`'s ref and `app-1` must still run; the
  skip lines must come before the first `starting task` line; "considered once" is restated as
  one `skipped` entry and one log line per skipped id (criteria 1 and 2).
- Seventh finding: no fixture had a reachable remote with no held-back refs → **accepted**:
  criterion 2, second case, and criterion 3.
- Eighth finding: the schema criterion did not require `title`, and nothing compared a produced
  entry with the schema → **accepted**: criterion 5.
- Ninth finding: what `runQueue` resolves to, the unreadable-queue case, and the unchanged half
  of the refactor → **accepted**: Description and criterion 4 (the `ok: false` case, no
  `process.exit`, the root fields, `report.md`, the three log lines). "Never touches Docker or
  the network scripts" is covered only by the weak source-text check in criterion 4, because
  the network script reaches Docker by name with no seam. What `main()` does with `ok: false`
  is stated and marked untested.
- Tenth finding: the expected order was also the order by id → **accepted**: Fixture F's
  priorities, creation dates and raw order make the queue order differ from both.
- Eleventh finding: on the check-failed path Beads could be touched, and the per-task log lines
  were not asserted → **accepted**: criterion 2, first case.
- Twelfth finding (inventory) → **accepted**: every requirement it lists as uncovered now has a
  criterion or a mark; the counts are 1 guard criterion and 3 marks.

## H5b — the report lists skipped tasks (trivial)

**Issue `repo-1bm`, parked (`deferred`), depends on `repo-ku6` (H4). Acceptance test written at
`tests/acceptance/repo-1bm/test.js` (326 lines), uncommitted. Red on today's code with the control
green: 17 checks fail, all 6 guard checks pass. Proven able to pass: 32 checks green against a
reference change built outside the repository and deleted; the existing report tests stayed green.
Proven to discriminate: 22 deliberately wrong renderings, each caught (table in
`runs/planning/heldback/test-report-H5b.md`). Pure function test: no git, no stubs, nothing
platform-specific. Frozen 2026-12-09 on Chad's approval and pushed; parked, run not approved.**

**Depends on H4 (the `skipped` array in `run.json`). Last of the three.**

### Description

`renderReport` in `runner/report.js` shows the manifest's `skipped` array, so that a task H4
skipped is named in the run report and not only in the log and `run.json`.

- **Place.** The block comes directly after the line
  `Ordered by how much scrutiny each item needs.` and the empty line that follows it. Both are
  written for every manifest today, whether or not it has tasks. The block therefore comes
  before the first task section, or before the `---` line when `tasks` is empty.
- **Lines.** The line `**Skipped — not run (<n>):**`, where `<n>` is the number of entries; an
  empty line; one line per entry, `` - `<issueId>` — <reason> ``, in array order; an empty
  line. The dash is the em dash U+2014 with one space on each side. The reason is shown
  unchanged. An entry's `title` is not shown.
- **Empty `tasks`.** The block is rendered in the same place. This is the report of a run in
  which every task was skipped.
- **Counts.** Skipped entries are not counted in the `**<n> task(s)**` line.
- **No skips.** A manifest with no `skipped` key, or with `skipped: []`, renders exactly as
  today, byte for byte.

### Constraints

Allowed implementation files: runner/report.js, scripts/test-report.sh, README.md, docs/STATUS.md.

- No new dependencies. The frozen acceptance tests are never edited.
- `writeManifest` and `byScrutiny` do not change. `writeManifest` already carries a root
  `skipped` array through to `run.json` in its given order.
- The existing report suite on the list may be extended; no criterion depends on it.

### Done means (tests in tests/acceptance/repo-1bm/)

Fixture: plain Node scripts that call `renderReport`, `writeManifest` and `writeReport` on fixed
manifests, writing only into a new folder in the system temp folder. Each first deletes every
inherited `GIT_*` and `PIPELINE_*` variable, `RUN_DIR` and `NODE_TEST_CONTEXT`; they make no git
commit, and any that a later revision adds uses an explicit identity. `R1` and `R2` are H4's two
reasons. Manifest S has two task rows (`t-1` done, `t-2` stuck) and `skipped: [{ issueId: 'x-9',
title: 'TITLE-MARK-9', reason: R1 }, { issueId: 'x-1', title: 'TITLE-MARK-1', reason: R2 }]`.
The array order differs from the order by id.

1. `renderReport(S)` contains these seven consecutive lines, exactly once:
   `Ordered by how much scrutiny each item needs.`, an empty line,
   `**Skipped — not run (2):**`, an empty line, `` - `x-9` — `` + R1, `` - `x-1` — `` + R2, an
   empty line; and the next line is the first line of the report that starts `## `. The report
   contains the line `**2 task(s)**: 1 done · 1 stuck` and contains neither `TITLE-MARK-9` nor
   `TITLE-MARK-1`.
2. Removing from `renderReport(S)` exactly five lines (the heading line, the empty line after
   it, the two entry lines and the empty line after the last entry) gives a string equal to
   `renderReport` of S without `skipped`. With a `skipped` array of one entry the heading reads
   `**Skipped — not run (1):**`.
3. Every task skipped: for `{ runId: 'run-fixed-h5b', startedAt: '2026-12-01T00:00:00.000Z',
   finishedAt: '2026-12-01T01:00:00.000Z', tasks: [], skipped: <S's two entries> }`,
   `renderReport` returns exactly these lines joined by newlines: `# Run report — run-fixed-h5b`,
   empty, `Started 2026-12-01T00:00:00.000Z · finished 2026-12-01T01:00:00.000Z`, empty,
   `**0 task(s)**: none`, empty, `Ordered by how much scrutiny each item needs.`, empty,
   `**Skipped — not run (2):**`, empty, `` - `x-9` — `` + R1, `` - `x-1` — `` + R2, empty, `---`,
   empty, `_Generated from the run manifest and git. Regenerating produces an identical file;
   never edit by hand._` (one line), empty. After `writeManifest` and `writeReport` on the same
   manifest, `report.md` on disk has that content and `run.json` has `skipped` in the same order.
4. `[guard]` No skips: `renderReport` of S without `skipped`, and of S with `skipped: []`, are
   equal to each other and to a literal written into the test from today's output; the same
   manifest as criterion 3 with no `skipped` key equals criterion 3's literal without its five
   block lines; none of these texts matches `skipped` in any letter case.

Readings pinned 2026-12-09, after the test was written. They are part of these criteria:

- Criterion 2's comparison with the rendering without `skipped` is made both against a second
  call of `renderReport` and against a literal of today's output written out in the test.
- Criterion 4 holds for the empty-tasks manifest too: with no `skipped` key and with
  `skipped: []` it renders the same text.
- Manifest S lists `t-2` (stuck) before `t-1` (done), has a `targetRepo`, and neither row
  has a `heldBack` key. The whole of `renderReport(S)` equals today's literal with the block
  inserted.
- No outcome is specified, and none is tested, for a `skipped` value that is not an array or
  an entry missing `issueId` or `reason`.

Guards: 1 (criterion 4). Untested marks: 0.

Critic findings (testability, `runs/planning/heldback/critic-testability-H5.json`; scope,
`runs/planning/heldback/critic-scope-H1-H3.json`) and what was done:

- Testability H5, first finding: the block was only tested on a manifest with task sections, and
  "before the first task section" is undefined when every task was skipped → **accepted**: the
  block is anchored to a line that always exists, and criterion 3 renders a manifest with empty
  `tasks` and compares the whole text with a literal.
- Testability H5, third finding, part (d): whether an empty line follows the entries, and so how
  many lines the removal test removes → **accepted**: an empty line follows; criterion 2 names
  the five lines removed.
- Testability H5, third finding, part (f): entry lines follow array order → **accepted**:
  Manifest S lists `x-9` before `x-1` and criteria 1 and 3 require that order.
- Testability H5, fourth finding, the `Skipped` half: letter case, and "exactly as today" weaker
  than stated → **accepted**: criterion 4 matches in any letter case and compares with a
  literal and with `skipped: []`.
- Scope, first finding, its second half: if the per-task rendering moves up, the skipped
  rendering has to move to H4 or follow it → **accepted** in the "follow it" form: this task.
  It was not folded into H4, so that H4's allowed files leave out `runner/report.js`; the cost
  is the interval stated at the top of H4.
- The remaining findings in the H5 testability file (second, fifth, sixth, seventh, and parts
  (a), (b), (c), (e) of the third) concern the per-task lines and the pull-request body; they
  are answered under H5a.

### Open points raised by the reviser

1. **H4 criterion 3, the time bound, is unproven on Linux and skipped on Windows.** The check
   uses a stand-in program named `git` first on `PATH`. Node cannot start a script file by the
   bare name `git` on Windows, so the test prints a `NOTE` and skips that one check there; it
   runs in the Linux task container. I confirmed on this Windows machine only the parts that do
   not need the stand-in: `git ls-remote <bare> 'refs/pipeline/heldback/*'` exits 0 with empty
   output when no such ref exists, exits 128 for a path that does not exist, and lists
   `refs/heads/refs/pipeline/heldback/app-2` for that pattern; and a Node `spawnSync` with a
   500 ms `timeout` returned after about 505 ms for both `exec sleep 8` and plain `sleep 8`. The
   stand-in itself has not been run on Linux. The freeze gate will show whether it is red for
   the right reason; if the freeze gate runs on Windows, this check is silent there.
2. **H4 adds one requirement you did not state: `runQueue` is defined above `main()` in the
   file.** The weak source-text checks in criterion 4 need a fixed region for "the text of
   `main()`" and "the text of `runQueue`". The other way to get one is to match braces, which
   breaks on a single unbalanced brace inside a string. If you would rather not fix the
   position, the weak check has to go, and the `[untested]` mark stands alone.
3. **The `repo-iok` pins on `runner/run.js` are red on `main` today.** `repo-iok` A3 requires
   `manifestFields(` and `require('./concerns')` in `runner/run.js`. Neither is there, and
   `runner/concerns.js` is not on `main`; git shows it only in commit `9365d71` ("Task repo-iok:
   implementation") on another branch. I left both out of H4's guard as instructed. If that
   branch merges before H4 is frozen, add the two pins to H4 criterion 6 (and to H3's and H5a's
   view of `runner/run.js`).
4. **Names I chose in H4 that you did not give:** the function `listHeldBackIds(remote,
   timeoutMs)` and its result shape `{ ok: true, ids }` / `{ ok: false, error }`. You gave the
   constant's name and value and said the checking function takes a shorter bound; the test
   needs a name and a shape to call it.
5. **"`runQueue` never touches Docker or the network scripts" has only the weak source-text
   check.** The network script reaches Docker by name with no test seam. A behavioural check
   would need a recording stand-in for `docker` on `PATH`, with the same Windows limit as item
   1. Say if you want that added, or the statement marked `[untested]` instead of weakly checked.
6. **H5a, two cases you did not decide, which I pinned and tested.** (a) A pass row with no
   `verification` object shows no held-back line in the report, matching your rule for the
   pull-request body; H3 cannot produce such a row. (b) `output` that is empty after trimming
   counts as absent, so no empty fenced block is drawn. For the three-backtick case I took the
   "same as the evidence block, no escaping" option and tested it, so there is no untested mark
   for it; the cost is that a Markdown viewer may end the block early at such a line.
7. **Interval between H4 and H5b.** `DESIGN.md` §4.4 says a skipped task is named in the log,
   the manifest and the report. After H4 alone the report does not name it. Both sections say
   H4 is not used for a real endpoint-mode run before H5b is merged. If you want no such
   interval, the alternative is to fold H5b into H4 and add `runner/report.js` to H4's allowed
   files, which you ruled out.

**Planner decisions (2026-12-09).** 1: **accepted** — the time-bound check prints a NOTE and is skipped on Windows; it is first exercised in the Linux task container. 2: **accepted** — `runQueue` is defined above `main()`. 3: noted; add the two `repo-iok` pins if that branch merges first. 4: the names `listHeldBackIds` and its result shape are **accepted**. 5: the weak source-text check stays; no behavioural check is added. 6: both H5a cases and the no-escaping choice are **accepted**. 7: the interval is **accepted** — H4 is not used for a real endpoint-mode run before H5b is merged.

## H6 — store a held-back set under its ref (medium)

**Issue `repo-h6w`, parked (`deferred`). Acceptance test written at
`tests/acceptance/repo-h6w/test.js` (527 lines), uncommitted. Red on today's code with the control
green. Proven able to pass: 115 checks green against a reference implementation built outside the
repository and deleted. Proven to discriminate: 19 deliberately wrong implementations, each caught
(table in `runs/planning/heldback/test-report-H6.md`). Four wordings the test author found open were
pinned in this text to the reading the test takes. Not proven on this host: the test on Linux (the
executable-file mode and the rejecting hook rest on shell experiments there); first exercised when
the task runs in its container. Frozen 2026-12-09 on Chad's approval and pushed; parked, run not approved.**

### Description

A new planning script: `node scripts/heldback.js store --repo <target> --issue <id> --from
<dir>`. `--repo` is required and the tool works from any working directory; it never uses the
working directory in place of `--repo`.

**What it stores.** It reads every regular file under `<dir>`, sub-folders included; a
sub-folder that holds no file, at any depth, is ignored. It creates one commit with no parent in
the target. The commit's tree holds each file at `tests/heldback/<id>/<path relative to <dir>>`
and nothing else. Every file entry has mode `100644`, also when the source file is executable.
Every file is stored byte for byte, whatever the target's line-ending settings or
`.gitattributes` say. The commit message is exactly the one line `Held-back tests for <id>`
followed by one newline. Tree paths use forward slashes on every host `[untested: the test
container is Linux, where a script cannot observe Windows path separators; the unit suite
covers it when the full sweep runs on the Windows host]`.

**Identity and dates.** Author and committer are the same. They are the target's `user.name`
and `user.email` (as `git config` reports them when run in the target) when BOTH are set;
otherwise both are `pipeline <pipeline@localhost>`, also when only one of the two is set. The
tool does not use `GIT_AUTHOR_NAME`, `GIT_AUTHOR_EMAIL`, `GIT_COMMITTER_NAME` or
`GIT_COMMITTER_EMAIL` from its environment to choose the identity. It does honour
`GIT_AUTHOR_DATE` and `GIT_COMMITTER_DATE`. So with both dates set, the commit's SHA follows
from the file bytes, the paths, the id and the identity alone, and a test can compute it
beforehand.

**Where it puts it.** It pushes the commit to `origin` as `refs/pipeline/heldback/<id>` and
then points the same ref at it in the target. Both sides end with the same SHA. If `origin`
rejects the push, the tool exits 2, prints no `stored:` line, and the ref exists on neither
side. It changes no branch, no tag, not the index and no working-tree file, and leaves no
`tests/heldback` folder in the working tree. A new ordinary clone of `origin` does not contain
the commit; fetching the ref by name does.

**What it prints.** On success, exit 0, and standard output is exactly these lines and nothing
else: `stored: refs/pipeline/heldback/<id>`; `commit: <the 40-character SHA>`; `files: <n>`;
one line per file, two spaces then the full tree path, sorted by the byte order of the full
path; `pushed: origin`. Messages about a failure go to standard error, and every exit other
than 0 writes at least one line there.

**The issue id.** The module exports `isSafeIssueId(id)`, and `store` uses it: an unsafe id is
"could not run", exit 2, with nothing created on either side. A safe id is 1 to 64 characters,
matches `^[a-z0-9]+(?:[._-][a-z0-9]+)*$`, and does not end in `.lock`.

**Module shape.** `scripts/heldback.js` exports `main(argv)`, `isSafeIssueId(id)` and
`REF_PREFIX`. `main` takes the arguments after the script name and returns the exit code as a
number, without ending the process itself. `REF_PREFIX` is the string
`refs/pipeline/heldback/`. Loading the file with `require` runs nothing and prints nothing. It
requires only Node built-in modules. A unit suite ships with it.

Not part of this task, defined and tested by H7: what happens when the ref already exists and
the `--replace` option; the other refusals; the remaining "could not run" cases, including a
missing `--repo`; symbolic links under `<dir>`. H6 fixtures store each id once, into a target
where none of those cases applies.

### Constraints

Allowed implementation files: scripts/heldback.js, tests/unit/heldback-store.test.js, scripts/test-heldback-store.sh, README.md, docs/STATUS.md.

- Node built-ins and the `git` command line only. No new dependencies. The frozen acceptance
  tests are never edited.
- No file under `tests/heldback/` is ever committed to this repository; fixtures are made at
  test time in the system temp folder.
- The unit suite is a plain Node script wrapped by the shell script; it needs no Docker, no
  network and no `bd`.

### Done means (tests in tests/acceptance/repo-h6w/)

Fixture: under a new folder in the system temp folder (its path resolved to its real form), a
bare repository as `origin`, created with the explicit branch name `trunk`, and a working clone
of it (the target) with one commit pushed on `trunk`. The test isolates itself: it removes
every inherited variable whose name starts `GIT_` or `PIPELINE_` (this covers `GIT_DIR`,
`GIT_WORK_TREE`, `GIT_INDEX_FILE`, `GIT_AUTHOR_*` and `GIT_COMMITTER_*`), and `EMAIL` and
`NODE_TEST_CONTEXT`; it sets `HOME` and `USERPROFILE` to an empty folder in the fixture,
`GIT_CONFIG_GLOBAL` to an empty file there and `GIT_CONFIG_NOSYSTEM=1`. The test's own git
commands carry their identity themselves. Every run of the tool sets `GIT_AUTHOR_DATE` and
`GIT_COMMITTER_DATE` to `1767323045 +0000`. "Ref listing" means `git for-each-ref` limited to
`refs/heads/`, `refs/tags/` and `refs/pipeline/`.

The standard file set, in `<dir>`: `B.js`, `a.js`, `a-b.js`, `a/b.bin` (the five bytes `00 FF
0D 0A 41`), `t.sh` (CRLF line endings, made executable with `chmod 755`), an empty folder
`empty/` and an empty nested folder `deep/er/`. The standard target has `core.autocrlf=true`
set in it, a committed `.gitattributes` holding `*.sh text eol=lf`, a tag, one staged change
and one unstaged change.

1. The commit. `store --issue repo-abc` on the standard set, started from a working directory
   outside the target and with the four identity variables set to a wrong name and address,
   exits 0, and in the target:
   - the ref's history is one commit and it has no parent;
   - `git ls-tree -r` lists exactly the five paths `tests/heldback/repo-abc/B.js`, `.../a-b.js`,
     `.../a.js`, `.../a/b.bin` and `.../t.sh`, every entry with mode `100644`;
   - each blob id equals the SHA-1 the test computes itself from the file's raw bytes;
   - the commit SHA equals the one the test computes itself, without the tool, from those
     bytes, those paths, mode `100644`, the identity `pipeline <pipeline@localhost>` for author
     and committer, the fixed dates, and the message `Held-back tests for repo-abc` plus one
     newline.
   With `user.name=Fixture Planner` and `user.email=planner@example.invalid` set in the target,
   the SHA equals the one computed with that identity. With only `user.name` set, author and
   committer are both `pipeline <pipeline@localhost>`.
2. The refs and the output. After the store in criterion 1, `git rev-parse
   refs/pipeline/heldback/repo-abc` gives the same SHA in the target and in `origin`, and the
   whole of standard output equals, byte for byte, the text the test builds: `stored:
   refs/pipeline/heldback/repo-abc`, `commit: <that SHA>`, `files: 5`, then the five full tree
   paths (`tests/heldback/repo-abc/B.js` and so on), each after two spaces, in the order `B.js`,
   `a-b.js`, `a.js`, `a/b.bin`, `t.sh`, then `pushed: origin`, each line ended by one newline.
3. Nothing else is touched, and an ordinary clone does not get it.
   - In the target, `git symbolic-ref HEAD`, `git rev-parse HEAD`, the `refs/heads/` and
     `refs/tags/` part of the ref listing, `git ls-files -s`, `git status --porcelain` and a
     path-plus-hash listing of the files in the working tree outside `.git` are identical before and after
     the store, and `tests/heldback` does not exist in the working tree.
   - A new `git clone --no-local` of `origin` has no ref under `refs/pipeline/`, `git cat-file
     -e <SHA>` exits 1 in it, and its working tree has no `tests/heldback`; `git fetch origin
     refs/pipeline/heldback/repo-abc` there succeeds and `FETCH_HEAD` is the SHA.
4. Could not run. Each of these exits 2, writes at least one line to standard error, prints no
   line starting `stored:`, and leaves the ref listing of the target and of `origin` identical
   before and after:
   - `store` with each of the ids `A-1`, `a/b`, `a--b`, `a_` and 65 `a`s (git itself accepts
     every one of these as a ref name, so only the tool's own rule can stop them);
   - `store --issue repo-abc` against an `origin` that answers reads but whose `pre-receive`
     hook rejects every push; afterwards `refs/pipeline/heldback/repo-abc` exists neither in
     the target nor in `origin`.
   And `isSafeIssueId` returns exactly `true` for `repo-b6k`, `repo-cl10`, `repo-4l8.1`, `a_b` and 64
   `a`s, and exactly `false` for the empty string, `..`, `a..b`, `.a`, `-a`, `a-`, `a--b`, `a_`, `a/b`,
   `a b`, `A-1`, `a.lock` and 65 `a`s.
5. Module shape and wiring.
   - `node -e "require('./scripts/heldback.js')"` exits 0 with both output streams empty.
   - `REF_PREFIX === 'refs/pipeline/heldback/'`; `main` and `isSafeIssueId` are functions;
     `main([...])` called in a Node process returns the number 0 for a valid store (and the ref
     then exists in `origin`) and the number 2 for `--issue A-1`, and the process is still
     running after each call.
   - Every `require('…')` in `scripts/heldback.js` names an entry of Node's
     `require('module').builtinModules`, with or without the `node:` prefix.
   - `bash scripts/test-heldback-store.sh`, run with every `PIPELINE_*` variable and
     `NODE_TEST_CONTEXT` removed, exits 0 and prints at least 10 lines starting `PASS` and none
     starting `FAIL`, counting both output streams. This last check proves the suite is wired
     in; criteria 1 to 4 are the proof of behaviour.
6. `git ls-files -- tests/heldback` in this repository prints nothing `[guard]`.

Guards: 1 (criterion 6). Untested marks: 1.

Critic findings (testability, one pass; full text in
`runs/planning/heldback/critic-testability-H6-H7.json`) and what was done:

- The only fixture for a failed push (an `origin` path that does not exist) never reaches the
  push, and H6's own sentence about a failed push had no criterion → **accepted**: the rule
  moved into H6; criterion 4 uses an `origin` whose `pre-receive` hook rejects the push (built
  and tried on Windows and on Linux: reads succeed, the push exits 1, no ref on either side).
  The missing-path case stays in H7 as its own case.
- Unsafe ids were not named, and git refuses most of the listed ones itself → **accepted**: the
  id rule and `isSafeIssueId` moved into H6; criterion 4 runs `store` with five ids that `git
  check-ref-format` accepts (tried) and the rule rejects. **Rejected** in one detail: the
  critic listed `a_b` as an id the rule rejects, but the pinned pattern allows `_` between
  groups, so `a_b` is safe; it is pinned as true, and `a--b` and `a_` take its place.
- Mode `100644` passed against an implementation that builds the tree through the index →
  **accepted**: `t.sh` is made executable (tried on Linux: an index-built entry is `100755`).
- Output pinned only the SHA; "sorted" was untested → **accepted**: criterion 2 compares the
  whole of standard output with text the test builds, from a set where byte order, a
  case-insensitive order and a folder-by-folder walk give three different orders (tried).
  **Rejected** in one detail: byte order of the full path is the same order `git ls-tree -r`
  prints, so the two do not differ as the finding said; the fixture discriminates the other two.
- Requirements with no criterion: (a) exports → **accepted**, criterion 5 pins `REF_PREFIX`'s
  value and what `main` returns, criterion 4 pins `isSafeIssueId`; (b) "requiring it runs
  nothing" → **accepted**, criterion 5; (c) empty sub-folders → **accepted**, in the standard
  file set, criterion 1; (d) failed push → **accepted**, criterion 4; (e) Node built-ins only →
  **accepted**, criterion 5; (f) symbolic links → **accepted**, in H7 (exit 2), not here. The
  one untested mark stands; its reason was accepted by the critic.
- "No identity reachable" was not constructed, a half-set identity had no outcome, and nothing
  ran the tool from outside the target → **accepted**: the fixture paragraph names every
  variable; criterion 1 runs from outside the target, pins the half-set case, and proves the
  identity variables are ignored by setting them to wrong values. The commit SHA is compared
  with one the test computes itself, which the fixed dates make possible.

## H7 — the storage tool refuses unsafe requests (medium)

**Issue `repo-nb4`, parked (`deferred`), depends on `repo-h6w`. Acceptance test written at
`tests/acceptance/repo-nb4/test.js` (734 lines), uncommitted. Red on today's code with the control
green, and red in the state the task starts from (H6 merged, H7 not: every non-guard criterion
fails, all 10 guard checks pass). Proven able to pass: 232 checks green against a reference
implementation built outside the repository and deleted, with H6's test still green on it. Proven
to discriminate: 23 deliberately wrong implementations, each caught (table in
`runs/planning/heldback/test-report-H7.md`). Not proven on this host: the test on Linux; the
symbolic-link-to-a-file case has never been executed anywhere and the link-to-a-folder case only
through a Windows stand-in. Frozen 2026-12-09 on Chad's approval and pushed; parked, run not approved.**

### Description

`store` gains its safety checks and the `--replace` option: `node scripts/heldback.js store
--repo <target> --issue <id> --from <dir> [--replace]`. A relative `--repo` or `--from` is
resolved against the working directory the tool is started in. Messages go to standard error;
every exit other than 0 writes at least one line there and prints no line starting `stored:`.

**Order.** The tool decides in this order: (1) the "could not run" cases below, exit 2; (2) the
refusals decided before storing, exit 1; (3) the store itself, as H6 defines it; (4) the
reachability check, exit 1. In (1) and (2) nothing is created, moved or pushed: every ref under
`refs/heads/`, `refs/tags/` and `refs/pipeline/` is the same before and after, in the target
and in `origin`. A request with a fault of kind (1) and a fault of kind (2) exits 2.

**Could not run, exit 2:**

- no sub-command; an unknown sub-command; an unknown option; an option given with no value;
  a missing `--repo`; a missing `--issue`; a missing `--from`;
- `--from` names a path that does not exist; names a file; names a folder with nothing in it;
  names a folder holding only empty sub-folders;
- a symbolic link anywhere below `<dir>`, whatever it points to; the message names the link's
  path relative to `<dir>` `[untested: on the Windows host a script cannot create a symbolic
  link without a privilege an ordinary account lacks (tried: `EPERM`); the acceptance test
  runs on Linux and covers it there]`;
- `--repo` names a plain directory that is not a git repository; the target has no `origin`
  remote; `origin`'s path does not exist; `origin`'s `HEAD` names no branch that `origin`
  holds (so there is no default branch to check).

**Refusals decided before storing, exit 1:**

- The ref `refs/pipeline/heldback/<id>` already exists and `--replace` was not given. The
  message contains `exists on local` when the target holds it and `exists on origin` when
  `origin` holds it: one phrase when one side holds it, both when both do. With `--replace` the
  ref is overwritten on both sides with the new commit, which again has no parent; `--replace`
  when neither side or only one side holds the ref stores normally.
- A path under `tests/heldback/` is tracked: committed on the target's current branch, or
  staged in its index, or present on `origin`'s default branch as `origin` holds it now. The
  default branch is the branch `origin`'s `HEAD` points to, read from `origin` at that moment:
  not from `pipeline.config.json`, not from the target's stored copy of `origin`'s branches,
  not a fixed name. The message contains `tests/heldback/ is tracked`. A path under
  `tests/heldback/` that is present only on another branch of `origin` is allowed, and the
  store succeeds.
- `<dir>`, once resolved, is the target's `tests/acceptance` folder or below it. The message
  contains `--from is inside tests/acceptance`. A folder outside the target is not refused for
  having that text in its path.

**Reachability check, after storing.** The stored commit is exposed when it is in the history
of any ref under `refs/heads/` or `refs/tags/` that `origin` holds at that moment, or of any
ref under `refs/heads/`, `refs/tags/` or `refs/remotes/` in the target. Being the tip of the
ref counts; so does being an ancestor of the tip. Then the tool exits 1 and writes one line per
offending ref to standard error, `exposed: origin <full ref name>` or `exposed: local <full ref
name>`; an annotated tag is named once, by its ref name. The stored ref is left in place on
both sides, and standard output has no line starting `stored:`. The check creates no branch and
no tag in the target.

### Constraints

Allowed implementation files: scripts/heldback.js, tests/unit/heldback-store.test.js, scripts/test-heldback-store.sh, README.md, docs/STATUS.md.

- H6's successful output, commit shape, identity rule and module shape do not change.
- Node built-ins and the `git` command line only. No new dependencies. The frozen acceptance
  tests are never edited. Fixtures are made at test time in the system temp folder.

### Done means (tests in tests/acceptance/repo-nb4/)

Fixture: as in H6. Under a new folder in the system temp folder (its path resolved to its real
form), a bare repository as `origin` created with the explicit branch name `trunk`, so its
`HEAD` points to `trunk`, and a working clone (the target) with one commit pushed on `trunk`.
The test removes every inherited variable whose name starts `GIT_` or `PIPELINE_` (this covers
`GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, `GIT_AUTHOR_*` and `GIT_COMMITTER_*`), and
`EMAIL` and `NODE_TEST_CONTEXT`; it sets `HOME` and `USERPROFILE` to an empty folder in the
fixture, `GIT_CONFIG_GLOBAL` to an empty file there and `GIT_CONFIG_NOSYSTEM=1`. Every run of
the tool sets `GIT_AUTHOR_DATE` and `GIT_COMMITTER_DATE` to `1767323045 +0000`, so the test
knows the SHA a store will produce before it runs. Unless a criterion says otherwise, the
request is `store --repo <target> --issue repo-abc --from <dir>` with `<dir>` holding one file,
`x.js`, and each fixture is new and holds exactly one fault. "Ref listing" means `git
for-each-ref` limited to `refs/heads/`, `refs/tags/` and `refs/pipeline/`. "Nothing stored"
means: the ref listing of the target and of `origin` is identical before and after, and
standard output has no line starting `stored:`.

1. The ref already exists. Each of the three refusals exits 1 with nothing stored:
   - the ref exists only in the target (made with `git update-ref`): standard error contains
     `exists on local` and does not contain `exists on origin`;
   - the ref exists only in `origin` (pushed by ref name, which makes no ref in the target):
     standard error contains `exists on origin` and does not contain `exists on local`;
   - a second `store` after a successful one: standard error contains both phrases.
   Then `store --replace` with a different file set (`y.js`, `z/w.js`) exits 0; both sides hold
   one new SHA, different from the first; its history is one commit with no parent; its tree
   lists `tests/heldback/repo-abc/y.js` and `tests/heldback/repo-abc/z/w.js` only. `--replace`
   for an id never stored exits 0 and stores it, and so does `--replace` when only `origin`
   holds the ref, leaving the same SHA on both sides.
2. `tests/heldback/` is tracked. Each of these exits 1 with nothing stored and standard error
   containing `tests/heldback/ is tracked`:
   - `tests/heldback/other/t.js` committed on the target's current branch, not pushed;
   - the same file only staged with `git add`;
   - the same file pushed to `origin`'s `trunk` from a second clone, while the target is on a
     branch `other` that tracks `origin`'s `other`, its own copy of `origin`'s `trunk` is out
     of date, and its committed `pipeline.config.json` names `"defaultBranch": "other"`. No
     branch named `main` exists anywhere in this fixture.
   And when the file is present only on `origin`'s branch `side`, not on `trunk`, `store`
   exits 0, prints the `stored:` line, and both sides hold the same SHA.
3. The source is inside `tests/acceptance`. With `<target>/tests/acceptance/top.js` and
   `<target>/tests/acceptance/repo-abc/t.js` present, each of these exits 1 with nothing stored
   and standard error containing `--from is inside tests/acceptance`:
   - `--from <target>/tests/acceptance` (at);
   - `--from <target>/tests/acceptance/repo-abc` (below);
   - `--from .` with the tool started in `<target>/tests/acceptance/repo-abc` (a relative path,
     whose text does not contain the folder name).
   And `--from <fixture>/elsewhere/tests/acceptance/x`, a folder outside the target holding one
   file, exits 0 and stores it.
4. Reachability. `X` is the SHA the store will produce, computed by the test. In each fixture
   below the test puts a ref in place at `X` (or at a child of `X`) before the store; `store`
   then exits 1, standard output has no line starting `stored:`, the stated line is one whole
   line of standard error, and `refs/pipeline/heldback/repo-abc` is `X` in the target and in
   `origin`:
   - `origin` has the branch `leak` at `X`: `exposed: origin refs/heads/leak`;
   - `origin` has the annotated tag `leaktag` on `X`: `exposed: origin refs/tags/leaktag`, no
     line of standard error contains `^{}`, and the target has no tag afterwards;
   - `origin` has the branch `descendant` at a commit whose parent is `X`: `exposed: origin
     refs/heads/descendant`;
   - the target has `refs/heads/mine`, `refs/tags/localtag` and `refs/remotes/elsewhere/kept`
     at `X`: the three lines `exposed: local <that name>`, and no line starting `exposed:
     origin`.
5. Could not run. Each named fixture exits 2, writes at least one line to standard error, and
   stores nothing (where the fault removes one of the two repositories, the listing of the one
   that remains is compared):
   - no arguments at all; the sub-command `frobnicate` with otherwise valid options; `store`
     with the extra option `--bogus`; `store --repo <target> --from <dir> --issue` (no value);
   - no `--repo`, with the tool started inside the target; no `--issue`; no `--from`, with the
     tool started inside `<dir>`;
   - `--from` naming a path that does not exist; naming the file `<dir>/x.js`; naming an empty
     folder; naming a folder that holds only the empty folders `a/b/` and `c/`;
   - `<dir>` also holding `sub/link.js`, a symbolic link to `x.js`: standard error contains
     `sub/link.js`; `<dir>` also holding `linkdir`, a symbolic link to a folder with a file in
     it: standard error contains `linkdir`;
   - `--repo` naming a plain directory holding one file; a target whose `origin` remote was
     removed; a target whose `origin` URL was set to a path that does not exist; an `origin`
     whose `HEAD` was pointed at `refs/heads/gone`, a branch it does not hold;
   - precedence, the one fixture with two faults: after a successful `store`, the same request
     again with `--bogus` added exits 2, not 1.
6. H6's success path still holds `[guard]`. A plain `store` of `B.js`, `a.js`, `a-b.js` and
   `a/b.bin` exits 0; the ref's history is one commit with no parent; the tree lists exactly
   those four paths under `tests/heldback/repo-abc/`, each mode `100644`; both sides hold the
   SHA the test computes itself with the identity `pipeline <pipeline@localhost>`; and the
   whole of standard output equals `stored: refs/pipeline/heldback/repo-abc`, `commit: <SHA>`,
   `files: 4`, the four paths after two spaces in the order `B.js`, `a-b.js`, `a.js`,
   `a/b.bin`, and `pushed: origin`. A following `--replace` with `y.js` alone gives the same
   five kinds of line with `files: 1` and the new SHA. `bash scripts/test-heldback-store.sh`,
   run with every `PIPELINE_*` variable and `NODE_TEST_CONTEXT` removed, still exits 0 with at
   least 10 lines starting `PASS` and none starting `FAIL`, counting both output streams (a
   wiring check; criteria 1 to 5 are the proof of behaviour).

Readings pinned 2026-12-09, after the test was written. They are part of these criteria:

- Criterion 6 is a guard for the plain store and the unit suite only. Its sentence about a
  following `--replace` is new behaviour of this task and is not a guard.
- Criterion 4: for a fixture whose offending ref is on `origin`, standard error has exactly one
  line starting `exposed: origin`; lines starting `exposed: local` may also appear there,
  because a tool that fetches from `origin` to test ancestry may end up holding a
  remote-tracking ref that contains the commit. The local fixture has exactly three `exposed:`
  lines.
- "The check creates no branch and no tag in the target" means `refs/heads/` and `refs/tags/`
  in the target are identical before and after. Remote-tracking refs are not covered.
- Criterion 3: the files under the target's `tests/acceptance` folder are untracked files that
  are present; the outside control folder sits inside a second clone.
- Criterion 2: the target may hold its own fetched copy of `origin`'s non-default branch; the
  store is still allowed.
- After `--replace` in criterion 1 the new commit has exactly the SHA the test computes
  itself, as in H6.
- `--replace` when only the target holds the ref overwrites both sides; a relative `--repo`
  and a relative `--from` are resolved against the working directory.
- No outcome is specified, and none is tested, for: a bare repository or a sub-folder of a
  working copy as `--repo`; an `origin` with a detached `HEAD`; which refusal wins when more
  than one applies; the wording of could-not-run messages other than the symbolic-link path.

Guards: 1 (criterion 6). Untested marks: 1.

Critic findings (testability, one pass; full text in
`runs/planning/heldback/critic-testability-H6-H7.json`) and what was done:

- Failed push: the named fixture never reaches the push → **accepted**, in H6 (its criterion
  4, a rejecting `pre-receive` hook). The `origin` path that does not exist stays here as a
  "cannot read `origin`" case in criterion 5.
- Unsafe id: ids not named, and git refuses most of them itself → **accepted**, in H6 (its
  criterion 4).
- "Each could not run case" left the fixtures to the test author, asserted only "no `stored:`
  line", and did not say which exit code wins → **accepted**: criterion 5 names one fixture
  per case, including an option with no value, a missing `--repo` and `--from` naming a file,
  each with unchanged ref listings; the Description states the order, and one two-fault
  fixture proves it. Narrower than asked in one place: only a plain directory is pinned for
  "not a git working copy"; a bare repository and a sub-folder of a working copy are not
  stated and not tested.
- Default-branch rule passed against a hard-coded `main`, the config file, or the current
  branch's upstream, and its source was unpinned → **accepted**: the source is `origin`'s
  `HEAD`, read live; criterion 2's third fixture has default branch `trunk`, a target on
  `other`, a config naming `other` and no `main`, so each of the three wrong readings looks at a
  branch without the file (the fixture was built and tried); the non-default-branch case is stated as allowed and tested; the
  fixture sets the branch name itself. An `origin` whose `HEAD` names no branch is exit 2.
- Reachability covered one of four cases, did not assert the ref stays, and the Description
  contradicted itself on `stored:` → **accepted**: the Description separates refusals decided
  before storing (nothing created or moved) from the reachability check (ref left in place, no
  `stored:` line); criterion 4 covers an `origin` branch tip, an `origin` annotated tag, a
  branch that only contains the commit, and local branch, tag and remote-tracking refs. The
  refs are put in place before the store, which the fixed dates make possible, so no hook is
  needed (built and tried, all four).
- Refusals did not assert that nothing was stored → **accepted**: "nothing stored" is defined
  once in the fixture text and required in every refusal of criteria 1, 2 and 3 and every case
  of criterion 5.
- "Naming `local`" and "naming `origin`" matched one fixed message, and no stream was named →
  **accepted**: pinned phrases on standard error, with the other phrase required absent when
  one side holds the ref; the same for criteria 2, 3 and 4.
- Nothing checked that H6's success path is unchanged → **accepted**: criterion 6, a guard
  that repeats a plain store and a `--replace` with the exact tree, SHA and output.
- `tests/acceptance`: only "below" was tested and there was no negative control →
  **accepted**: criterion 3 tests at, below, a relative `.` from inside (which a search of the
  argument text cannot catch) and a folder outside the target with the same text in its path;
  every fixture folder holds a file.
- Symbolic links under `<dir>` (from the H6 inventory) → **accepted** here: exit 2 naming the
  path, tested on Linux with a link to a file and a link to a folder, and marked untested for
  the Windows host, where the link could not be created.
- Environment inheritance → **accepted**: the fixture paragraph names the variables removed
  and set, as in H6.

### Open points raised by the reviser

1. **`a_b` cannot be used as an unsafe id.** The pinned pattern
   `^[a-z0-9]+(?:[._-][a-z0-9]+)*$` allows `_` between groups, so `a_b` is a safe id. Applied:
   `a_b` is pinned as safe in H6 criterion 4, and the unsafe ids passed to `store` are `A-1`,
   `a/b`, `a--b`, `a_` and 65 `a`s (git accepts all five; tried). If `_` should not be allowed
   at all, the pattern has to change to `[.-]`, and then `a_b` goes back on the unsafe list.
2. **"2 wins" is narrowed to faults found before storing.** A rejected push is exit 2, but it
   happens after the refusals are decided, so a request with an existing ref and an `origin`
   that would reject the push exits 1 without trying the push. Making 2 win there would mean
   pushing a request the tool has already refused. Applied: the "could not run" cases listed in
   H7 are decided before the refusals; a failed push or other git failure after that point is
   exit 2 only when no refusal stopped the request first. One fixture with two faults (existing
   ref plus an unknown option) was added to H7 criterion 5 to test the order, against the
   decision that every fixture holds exactly one fault.
3. **Three additions the decisions did not cover; confirm or strike.** (a) An `origin` whose
   `HEAD` names no branch it holds is exit 2; without it the default-branch rule has no outcome
   for that repository. (b) When both sides hold the ref, the message carries both pinned
   phrases. (c) The commit message is pinned as exactly one line, so a test can compute the
   commit SHA without the tool; H6 criterion 1 and H7 criteria 4 and 6 rely on it.
4. **Not run by me: the symbolic-link fixtures through a working tool on Linux.** Every other
   git fixture in both specs was built and run on Windows against a throwaway prototype of the
   tool, and behaved as the criteria say; the module-shape and unit-suite checks (H6 criterion
   5) were not run, since they need the real script and suite. The rejecting hook, the executable-file mode and the
   creation of symbolic links were confirmed on Linux with shell commands only (no Node there).
   On Windows the links could not be created (`EPERM`), which is the reason for the untested
   mark.

**Planner decisions (2026-12-09).** 1: **accepted** — `a_b` is a safe id. 2: **accepted** — could-not-run faults found before storing win; a failed push is exit 2 only when no refusal stopped the request first. 3: all three additions **accepted**. 4: noted — the symbolic-link fixtures are first exercised through a working tool in the Linux task container.

## After the nine tasks

- `PLANNING.md` and `ONBOARDING.md` gain the held-back steps (write the set, run the freeze gate
  on it, store it with the tool), interactively.
- One interactive check with real Docker on this PC: the read-only mount, the shadowing,
  `--network none`, and Windows path conversion. No test in the task container can prove those.
- Repeat the three hardest trial tasks on the throwaway project with held-back tests on.

## Not yet done for these specs

Spec lint, the allowed-files check, the critic panel with a disposition per finding, the
acceptance tests, and the freeze gate. The design amendment must be committed and pushed before
any of these tasks is frozen, because a task works from a fresh copy of the remote.
