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
     any failed task, no pull request is opened, and the run report names the numbered
     criteria whose held-back tests failed.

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
