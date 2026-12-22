# Multi-Agent Pipelines — Design

> **Status: READY v1.0 (2026-07-25)** — this doc has passed its readiness bar (section 11)
> and is approved to drive development. Three critic-review + dry-run-decomposition rounds
> converged ~20 → ~7 → 4 findings; round 3 produced no decision requiring the user, only
> sentence-sized contract fixes (applied in v0.4), and a complete 21-task V1 backlog. The
> user approved intent and the pragmatic readiness rule on 2026-07-25.

This document is the project's constitution: what we're building, the decisions already made
and why, and what's out of scope. Task-level specs are derived from it (as Beads issues) and
cite it — they don't repeat it. When reality disagrees with this doc, the doc gets amended
(see "Change Protocol"), never silently ignored.

This document supersedes an earlier private handoff note, merging the execution
architecture that note defined with the spec-layer design agreed on 2026-07-25.

## 1. Goal

The user queues development tasks whenever it suits them. The pipeline then works through
the queue autonomously — unattended, for hours at a time — using headless Claude Code, each
task in its own locked-down Docker container. When the run finishes, completed work is
waiting as GitHub pull requests plus a run report, ordered by how much scrutiny each item
needs. The user's time goes into two high-leverage moments — approving intent before a run,
reviewing results after — and nothing in between.

The pipeline's own code (runner, image, entrypoint, verifier, playbook, schemas) lives in
**this repository** (`Multi-AgentPipelines`). Target projects are normally separate
repositories the pipeline operates on — with one sanctioned exception: this repository is
itself onboarded as a target (dogfooding), so pipeline development tasks can run through
the pipeline. Safe because each task works on a fresh clone of the remote under host-owned `workspaces/`,
never the live checkout or an OS temporary directory. Constraint: task containers cannot run Docker, so
acceptance tests for self-tasks must be plain Node/shell checks; work only the Docker
suites can verify stays interactive.

## 2. The Three Phases

The system moves through three phases, joined by the Beads work queue:

```
PLANNING (interactive)              IMPLEMENTATION (autonomous)         REVIEW (interactive)
──────────────────────────          ───────────────────────────         ────────────────────
Design doc session                  Runner loops the Beads queue        Run report, ordered
  → decompose into task specs         → fresh container per task        by scrutiny needed
  → critics attack each spec          → code → verify → retry loop      PRs approved, merged,
  → acceptance tests written          → local commit on success         or sent back with
    and frozen                        → host pushes branch, opens PR    notes as new tasks
  → user approves intent            Report generated at run end
  → specs become Beads issues
```

**Planning is always interactive; implementation is always autonomous.** Specs and tests are
written with the user before a run starts; nothing during implementation can change what
"done" means. A run can happen overnight, over a lunch break, or while the user does other
work — the design doesn't care when.

## 3. The Planning Phase (the spec layer)

### 3.1 Three levels, one owner each

| Level | What it holds | Canonical home | Frozen? |
|---|---|---|---|
| Design doc | Project intent, architecture, decisions + why | `DESIGN.md` in the project's repo | Amendable via change protocol |
| Task spec | One bounded task: description, constraints, "Done means" criteria, attempt log | A Beads issue | Frozen at approval |
| Acceptance tests | Machine-checkable proof of each criterion | `tests/acceptance/<issue-id>/` in the repo | Frozen at approval (verifier `git diff`-checks them) |
| Held-back tests (optional; required in endpoint mode) | A second proof of the same criteria that the coding agent never sees | The ref `refs/pipeline/heldback/<issue-id>` in the repo, outside every branch | Frozen at approval; never present in a task workspace (4.4) |

**Epics group specs; they are never work.** The three levels above are the whole of what
runs. Beads also supports a hierarchical parent (`bd create -t epic`, children carrying
`parent_id`), and the pipeline uses it for exactly one thing: giving a reviewer a place to
see that several specs are one feature. An epic holds a title and a design-ref and nothing
else — **no acceptance criteria, no frozen tests, no container run, no pull request**. The
1:1 rule is untouched: one *spec* is still one issue, one run, one PR.

Two facts make the exclusion mandatory rather than cosmetic, both verified against
`bd 1.1.0` rather than assumed. **`bd ready` returns the epic itself**, ranked among its
children, so an unfiltered runner would clone a workspace for it and hand an agent a spec
with no criteria. And **closing every child does not close the parent** — the epic stays
open and ready, so it would be re-picked on every subsequent run, forever. The runner
therefore skips any ready-queue entry whose `issue_type` is `epic`, and drains every other
type (§4.12 says why it is a deny-list and not an allow-list). That is a deterministic
type check on a field `bd ready --json` already returns (hard rule 7) — never a heuristic
over the title, and never an LLM.

**Who decides what is an epic.** The human does, at planning time, exactly as with
priority and the difficulty label (§3.3): the decomposer proposes, the user approves.
Nothing infers it. The criterion is narrow — an epic is worth creating when two or more
specs implement the same design-ref section and want reviewing together — and if a
would-be epic has acceptance criteria of its own, it is a spec that has not been
decomposed yet, not an epic.

*Built* (`repo-4l8`): `queue.readyQueue()` applies the filter and returns the skipped
entries alongside the survivors, and `queue.queueSummary()` names them in the run log — so
an epic that never runs is still visible in the place a reviewer already reads.

One canonical home per artifact; everything else (PR descriptions, the run report) is a
generated copy, never edited by hand. Each Beads issue carries a `design-ref` naming the
design-doc section it implements — this makes two checks cheap: doc sections with no issue
(coverage gap) and issues citing nothing (scope creep).

**Issue fields.** The five spec fields (description, constraints, acceptance criteria,
`design-ref`, attempt log) are stored as structured markdown sections in the issue
description, using Beads' native fields wherever one exists (status, dependencies,
priority). The exact mapping is finalized by the Beads setup task; the rule that matters at
doc level is: all five fields must round-trip through a `bd` dump so scripts can check them.

**Test freeze mechanism.** "Frozen" means: the acceptance test paths as they exist at the
task branch's fork point from the integration branch (`git merge-base <defaultBranch> <branch>`, see 3.4). The verifier diffs
the test paths against that fork point; any difference is tampering, regardless of test
results.

**Held-back tests** (change-log row `held-back-tests`). The coding agent can read and run
the frozen acceptance tests, so "they pass" proves the agent satisfied what it could see. A
spec may therefore carry a second, smaller set written at planning from the same criteria —
different inputs, boundary cases, error cases — and stored as one commit under the ref
`refs/pipeline/heldback/<issue-id>`, whose tree holds the tests at
`tests/heldback/<issue-id>/`. A ref outside `refs/heads` and `refs/tags` is not fetched
by an ordinary clone, so the workspace the runner prepares (4.2) does not contain it, and the
container has no route to the git host from which to fetch it (4.8). One case needs care: a
clone from a path on the same machine links the remote's whole object store instead of
transferring what the branches reach, which would put the held-back commit inside the
workspace's `.git` with no ref pointing at it — so the runner clones with `--no-local`, which
makes a path remote behave like a network one. The set is frozen at
approval like the acceptance tests, and proven red by the same freeze gate before it is
stored. Who runs it, and when, is 4.4. It is optional for a run on the Claude subscription
and **required for a run in endpoint mode** (4.4).

### 3.2 The pipeline for producing specs

1. **Design doc session.** Bounded interview (3–5 batched questions), draft, then doc-level
   critics simulate the questions development will ask. Unresolved unknowns become explicit
   assumptions the user approves with the doc. The readiness test is a dry-run decomposition.
2. **Decomposition.** An agent slices the approved doc into task-sized specs with a
   dependency order, labeling each task trivial / medium / hard. One spec = one issue = one
   container run = one PR the user can review in a few minutes; the decomposer splits
   anything bigger.
3. **Per-spec pipeline.** Draft → mechanical pre-checks → critics sized to the difficulty
   label (**one testability pass minimum, always**; the full panel — ambiguity, testability,
   scope — for hard) → the pipeline writes the acceptance tests → a coverage check pairs
   every "Done means" item with a test and every test with an item; orphans on either side
   are spec bugs; the same check then pairs every statement of required behaviour in the
   description and constraints with a "Done means" item, or with an explicit
   `[untested: <reason>]` mark whose count is reported in the approval pass (change-log row
   `requirement-coverage`) → the freeze gate runs the tests against the fork point and requires each
   to be red. The label decides critic *depth*, never *existence*; see "Below the panel"
   below for why, and for the checks that run before any critic reads the spec.
4. **Approval and freeze.** The user approves intent at the design-doc level once; the
   decomposed backlog is reviewed as a single list pass (checking the slicing, not
   re-litigating intent). On approval: tests committed and frozen, Beads issues created,
   new dependencies declared (see 3.4) for the image rebuild.

Small standalone chores may skip the doc layer and enter at step 3 with just a spec — but
large, doc-first projects are the default path.

**Below the panel.** §3.5's escalation ladder — judgment migrates leftward into frozen
tests as a check proves itself — applies to the panel itself. The first full panel run
against a real backlog returned `concerns` on **every spec in the batch**, and most of what
it found was mechanically detectable: criteria that no implementation could satisfy,
criteria ordering the agent to edit a frozen path, and criteria already true at the fork
point. A panel that catches everything is not a triumph, it is a measurement of how much
work is sitting above the line that could be below it. Five moves, in the order they take
work off the critics:

1. **Every criterion must fail at the fork point.** A frozen test that is green against the
   unmodified integration branch is non-discriminating *by construction*: it cannot detect
   the thing it exists to catch, and passes a correct implementation, a broken one and an
   empty diff alike. The freeze therefore runs the tests against the fork-point commit and
   requires red. Two rules keep the gate honest. **Red is not one state** — a test that
   fails to *load* is a broken harness, not a discriminating test, so the gate separates an
   assertion failure from a load or collection error and treats the latter as its own spec
   bug (the failure mode §4.11's artifact rule already names: plausible, well-formed and
   false). And a criterion may be a **guard** — "existing behaviour X still holds" — which
   is legitimately green; guards stay legal, must be labelled, and their **count is reported
   in the approval pass**, so a spec that is all guards is visible rather than silent.
2. **A minimum of one critic, always.** The old rule exempted `trivial` specs from review
   entirely. That was self-referential: the difficulty label is chosen by whoever drafted
   the spec, *before* any review, and the critic whose charter includes checking whether the
   label fits is the scope critic — precisely the one the label skips. So `trivial` and
   `medium` both take one testability pass, and `hard` takes the full panel.
3. **Two mechanical checks before any critic reads the spec.** Neither needs judgment.
   (a) *Does any criterion name a path in the target's `frozenPaths`?* Such a criterion
   orders the agent to tamper, and the task ends `tampered` on every attempt before a test
   result exists. (b) *Does any criterion cite a configuration key the target does not
   define?* That is the unsatisfiable-criterion class outright. (a) is portable and is built
   first; (b) is not — it needs the target to declare where its configuration lives and how
   keys are spelled, which differs by language and engine, so it comes last and adds a
   `pipeline.config.json` field.
4. **A disposition per finding.** A critic never gates (§3.5), but a finding that is
   silently dropped is indistinguishable from one that was considered and rejected. Every
   `details[]` entry gets one line in the planning draft — accepted, rejected with a reason,
   or deferred. It costs nothing and it is the only thing that makes the panel auditable.
5. **Criteria are drafted against the code, in fresh context.** This one sits *upstream* of
   the panel rather than below it. Every strong finding in that first run came from a critic
   doing archaeology in the implementation — the critics were not smarter than the drafter,
   they were **unprimed and reading the code**, while the drafter was many specs deep in one
   session. So the draft step splits: intent is written in session, where the history is
   needed, and the "Done means" list is written in fresh context after reading the code the
   criteria touch. The panel then reviews criteria that have already met the implementation
   once.

**What is deliberately not changed.** Critics keep fresh context, with no caching and no
summaries passed between them. A critic primed with the drafter's reasoning inherits the
drafter's blind spots, and independence is the active ingredient — the cost is what buys it.
Batching two *closely related* specs into one critic is allowed and roughly halves the cost
where specs share a subject, but it is not free: both are then seen through one lens, so a
blind spot common to both survives. Never batch unrelated specs to save money.

*Built* in the amendment that declared this: moves 2, 4 and 5, all of which are playbook
text. *Then* (change-log row `spec-lint-frozen-paths`): move 3(a), as `scripts/spec-lint.js`
— a rule registry the remaining checks slot into, reporting `file:line` findings that take a
disposition like a critic's rather than gating. *Then* (change-log row `freeze-gate-red`):
move 1, as `scripts/freeze-gate.js`, which runs the target's `verifyCommand` twice — once
against the new tests and once against an empty directory — and reads the pair, so a broken
harness is reported as *indeterminate* instead of being blessed as red. Move 3(b) alone
remains declared and unbuilt, the §3.7 declared-then-built sequencing.

**Upstream of step 1: the idea inbox.** Each repo — this one and every target — carries a
`docs/IDEAS.md`, a flat list of parked notes saying *a design might be wanted here
someday*. It is not part of the pipeline above and has no gate, no owner and no
obligations: an entry is a reminder, never a spec, and nothing is ever built from one
directly. Its only tie to the process is that a planning session opens it first
(`PLANNING.md` step 0), and that an idea which graduates leaves via step 1 like anything
else — a design-doc section and its change-log row — so the `design-ref` rule in §3.1
still catches anything that tried to skip the decision.

The inbox exists because the three levels in §3.1 all demand a *formed* thought, and the
cost of forming one is paid at the moment the idea occurs, which is the moment there is
least appetite for it. The failure mode it prevents is not a lost idea but a **misfiled**
one: the only cheap home available was a Beads issue, and an issue is a commitment that
appears in `bd ready`, which is the queue the runner drains unattended. An inbox that can
start a container is not an inbox. Per-repo rather than central is forced by the
publication boundary (change-log row `publish-sanitize`) — this repo is public and
documents the machinery, never the work done with it, so a target project's ideas cannot
be filed here at all.

**V1 deliverable.** In V1 the planning session is a written playbook — `PLANNING.md` in
this repo — that the user and Claude follow interactively: draft spec + tests, approve
intent, commit/freeze tests, create the issue, declare dependencies, rebuild the image if
needed. No planning tooling is built in V1; V2 packages the playbook as the `/spec` skill.
The playbook's acceptance bar is structural (every step above present, the conventions in
3.1/3.4 stated correctly); whether it is *followable* is proven by the shadow-mode trial,
not by a script.

### 3.3 Approval model and change protocol

- The user is the check on **what** gets built (plain-English intent); the AI owns **how
  it's verified** (it writes better tests). This division is the heart of the design.
- **Developers may open the hood.** The plain-English criteria are the required gate for
  everyone; a developer may additionally inspect the drafted test files before they
  freeze, and challenging a test reopens the draft like any other approval feedback.
  Optional by user, never required — Claude offers, never insists. (Added when the tool's
  audience widened from its original non-programmer owner to senior developers.)
- **The difficulty label and the queue order are the user's decisions**, proposed by
  Claude: the trivial/medium/hard label is part of the approval pass (it sizes the
  critics), and priority + dependencies are set by the user at issue creation — that,
  plus which issues exist, is how a user chooses what a run works on (the runner has no
  picker; it drains the ready queue as shaped).
- The approval gate reopens only when a spec must deviate from the doc.
- Drift flows upward: an agent reporting "the spec is wrong" is a first-class result, not a
  failure. It can trigger a spec fix (re-approve, re-freeze tests) or, when the cause is
  architectural, a doc amendment. Both the doc and each issue keep a change log.

### 3.4 Per-project pipeline config

Each target project carries a `pipeline.config.json` in its repo root, written once
during **onboarding** and read by the scaffolding. Onboarding — the once-per-project
setup that makes any repo a valid target (this config, the frozen-test home, the
per-project image, Beads, a container-aware `CLAUDE.md`) — is specified in
`ONBOARDING.md` in this repo, which also documents the full path from an empty folder
(scaffold → design doc → onboard → plan) and the life of a project afterward. The config
fields:

- `verifyCommand` — the verifier invokes it with the test directory appended as the final
  argument: `<verifyCommand> tests/acceptance/<issue-id>/`.
- `regressionCommand` (optional) — the project's standard test suite. Its *presence* is
  what "a standard suite exists" means; there is no auto-detection. See 4.4 for how its
  result is used.
- `buildCommand` (optional) — the project's production build. Unlike `regressionCommand`
  it is a **required gate, not evidence** (repo-cl9): when present, the verifier runs it
  after acceptance and a failing build cannot return success (4.4). Absent, nothing
  changes. Anything it executes from the repo (a build script, a frozen tsconfig) belongs
  in `frozenPaths` so a task cannot weaken the gate that judges it.
- `scopePolicy` (optional, `"required"`) — opt in to the host's final file-scope gate
  (4.5, repo-cl9). When `"required"`, a task must carry one safe, explicit `Allowed
  implementation files:` list and only those paths may change on its branch; an
  out-of-scope branch is published nowhere. Absent (the legacy default), a valid list is
  still enforced when a task happens to carry one, but its absence is not an error.
- `defaultBranch` (optional) — the project's integration branch. Real repositories are
  `master` as often as `main`, so the pipeline never assumes: this value wins, else the
  runner asks the remote for its HEAD, else `main`. It is what task branches fork from,
  what the freeze baseline is measured against, and what pull requests target.
- `frozenPaths` (optional) — repo paths beyond `tests/acceptance/` that the verifier's
  tamper diff must also cover (e.g. a test-runner script that `verifyCommand` invokes).
  Anything `verifyCommand` executes from the repo belongs in this list.
- `dependencies` — the declared-dependency manifest: package lists keyed by package
  manager (e.g. `{"apt": [...], "npm": [...]}`). **No arbitrary install commands.** The
  per-project image layer is a hand-written thin Dockerfile living in the target repo
  beside this config; the playbook (and the E2E pass) cross-check the Dockerfile against
  the manifest so they cannot silently drift. Rebuilding the image is a manual pre-run
  step in the playbook; the runner only asserts the image exists and fails fast otherwise.

### 3.5 Domain specialists (physics, aesthetics, security, …)

Projects need domain judgment the general pipeline doesn't have: is the simulation
physically consistent, is the interface visually coherent, does this touch an auth path.
Specialists supply it. The governing rule:

> **Judgment happens at planning time; run time stays deterministic.** An LLM judge
> cannot be frozen — it may pass a task on one attempt and fail identical code on the
> next. A fuzzy gate would destroy the retry loop's steering signal, void the attempt-cap
> invariant, and produce unactionable failures. Therefore **no specialist is ever a
> gate.** The frozen acceptance tests remain the only authority (4.4).

Specialists occupy three slots, in descending order of leverage:

1. **Planning critic.** A specialist joins the sized critic panel (3.2) and attacks the
   draft spec through its lens: "nothing here checks conservation of momentum," "the
   spacing scale is never pinned." Cheapest slot, no run-time cost, and it improves the
   artifact everything downstream depends on.
2. **Test author.** The specialist writes the acceptance tests for its domain — the
   approval model (3.3) applied to a narrower lens. Most domain judgment reduces to
   deterministic checks: energy conserved within a tolerance, dimensional analysis,
   contrast ratios, spacing-scale adherence, no hardcoded colors outside the token file.
   A test steers the retry loop; a review does not. **Prefer this slot whenever the
   domain admits it.**
3. **Run-time advisor.** Only for judgment that genuinely resists determinism ("does this
   screen feel like the same product?"). After verification passes, a declared advisor
   inspects the change and writes a structured note — carried into the PR body and run
   report as **recorded evidence, never a gate**, exactly like the regression suite
   (4.4). It cannot change the exit code.

**Escalation ladder.** An advisor that keeps flagging the same thing is a signal to
convert that check into a deterministic test or lint rule — the same reflex as 4.9's
"recurring API-ignorance failures mean vendor the docs." Judgment migrates leftward into
frozen tests over time, so the pipeline sharpens instead of accumulating noise.

**How specialists plug in — data, not control flow.** The phase sequence stays fixed
scaffolding (4.3); only a declared list varies, so the orchestrator stays dumb:
- **Registry:** each specialist is a definition file in this repo (`advisors/<name>.md`)
  stating its lens, what it checks, and the structured output it must return. Versioned,
  reusable across projects. **Built** — `advisors/README.md` pins the charter format
  (`## Lens` / `## Checks` / `## Output`, one JSON fence matching the `advisories` item
  shape), and `ambiguity.md`, `testability.md`, `scope.md` staff the slot-1 panel.
- **Selection:** `pipeline.config.json` lists the project's specialists; an issue field
  names the ones that apply to that task. Opt-in per task, never blanket — each advisor
  is another `claude -p` call against the subscription window.
- **Contract:** advisor output is schema-checked like every other artifact (an
  `advisories` array in the status file), so PR assembly and the report never parse
  free-form prose (4.11).
- **Slot:** the entrypoint sequence becomes code → verify → **[declared advisors]** →
  docs → commit. One new fixed slot, populated from data.

**Phasing.** V1 builds none of this — the dumb loop must prove itself first (8), and the
shadow trial is the experiment that reveals which specialists are actually wanted (every
"I wish something had checked X" during PR review is an advisor request with evidence).
The shape is decided here because the advisor slot spans three separately-built
components (entrypoint, PR assembly, report) — §10's dividing line — and because the
frozen schemas would otherwise need a breaking change later. Specialist critics and test
authors (slots 1–2) arrive with the V2 `/spec` skill; run-time advisors (slot 3) follow
only if the trial shows something that genuinely cannot be made deterministic.

The registry itself landed early, in the dogfood queue: the charter format and the three
generic planning critics exist now and are run by hand from `PLANNING.md` step 2. That
does not move V2 forward — no code reads `advisors/`, no phase changed, and a charter is
still a prompt a human pastes. What V2 adds is dispatch, not content.

### 3.6 Memory (knowledge that outlives a task)

Beads is the project's **memory store as well as its task queue** — the upstream
convention, not an invention of this pipeline: `bd remember` stores keyed insights in the
same per-repo database, and `bd prime` injects them at session start (verified against
bd 1.1.0 in the base image). There is **no second database**; what varies between the
phases is only *who holds the pen*, consistent with the sole-writer rule (4.10).

**Knowledge hierarchy — one canonical home per kind:**

| Kind of knowledge | Canonical home | Why there |
|---|---|---|
| Anything a container-side coding agent must know (conventions, gotchas, API specifics) | Repo files (`CLAUDE.md`, `docs/`) | A fresh clone is the only guaranteed container input (4.10); repo files need no export step and are reviewed with the code |
| Project insights and operational notes | Beads memory (`bd remember`) in the target repo's database | Structured, keyed, queryable; primed into every interactive session |
| Per-task history (attempts, stuck-state) | The issue's attempt log | Unchanged (3.1) |
| Machine-specific facts (paths, device names, local ports) | An untracked local note beside the repo | Never syncs, so a shared repo stays portable and free of one machine's details |

**Access rule.** Interactive sessions on the host (planning, review) use `bd remember` /
`bd prime` directly — the standard convention; task issues remain writable only through
the wrapper scripts. Autonomous agents never touch the database (they physically cannot —
4.10). Instead:

- **Out:** the entrypoint accepts a `memoryNotes` array in the status file — short
  insights the coding or docs agent wants to persist ("this API rejects batch calls",
  "tests assume port 3000 free"). After container exit the runner — already the sole
  Beads writer — files each note via `bd remember`, keyed `<issue-id>-note-<n>`: the
  issue id is the audit trail, and because the key updates in place, re-running an issue
  overwrites its notes instead of duplicating them. Agents propose; the host commits.
  Two rules make the channel safe to leave unattended. **Terminal, trusted outcomes
  only** — notes are filed for `done`, `partial`, `failed`, and `stuck`, never for
  `tampered` (an agent that failed the trust check does not get to seed project memory)
  and never for `paused` (not terminal; the task files its notes when it finishes). The
  gate is stated once, as `memory.shouldFileMemory(status)`, which the runner calls and a
  Docker-free suite can reach; it fails closed on any status the runner does not know.
  **The host re-enforces the schema bounds** — the file is agent-written, so the runner
  trusts it to have respected `status.schema.json` no more than the entrypoint does:
  first 20 notes, first 500 characters each, the rest dropped. Like the In channel,
  filing is non-fatal: a `bd` failure is logged and the outcome is untouched.
- **In:** at workspace prep, before container launch, the runner exports current project
  memories to a read-only file at `/workspace/.run/memory.md`, beside `issue.md` — the
  container-side mirror of `bd prime`. The export is a convenience, never a
  precondition: a `bd` failure is logged and the run continues with the file written as
  `(no memories recorded)`, so memory can never cost a task.

**Promotion rule (the 3.5/4.9 escalation ladder, applied to memory).** Memory notes are
an inbox, not a destination. A memory that keeps mattering to coding runs — the same
gotcha proposed twice, the same API misunderstanding — gets promoted at review time into
repo files (a `CLAUDE.md` convention, a vendored doc), where it steers every future agent
with no export step. Knowledge migrates leftward into the repo over time, exactly as
advisor judgment migrates into frozen tests. So the rule has something to act on, the
attempt log (4.11) carries a `memory notes: <count>` line whenever a task proposed any —
review sees that notes were filed without having to query the database.

**Phasing.** The contract (the `memoryNotes` status-file field, the `.run/memory.md`
mount) is decided here because it spans the entrypoint, the runner, and
`status.schema.json` — §10's dividing line. The plumbing ships with the shadow trial;
the V1 E2E fixture pass does not exercise it.

### 3.7 Spec concerns (the "this spec is wrong" channel)

§3.3 states that drift flows upward: an agent reporting "the spec is wrong" is a
first-class result, not a failure. V1 gave that principle no mechanism. An agent that
believed its frozen spec was wrong could only comply — and shadow-01 showed exactly what
that costs: the agent wrote the correct implementation on attempt 1, diagnosed the broken
acceptance gate correctly in its own notes, watched it fail the task anyway, and then
contorted correct code until the broken gate went green. It knew, and had no way to say
so. This section closes the gap without weakening anything.

The status file carries an optional `specConcerns` array of strings. The coding and docs
agents may append to it with `status.js concern "<text>"`; after exit the host reads it
and surfaces the entries where a human reviewing the run already looks — the attempt log,
the run manifest, the run report, and the PR body. Bounds: **at most 5 entries, each
truncated to its first 1000 characters**, using the mechanism `status.js note` already
provides for `memoryNotes` but with different numbers. A spec concern is rarer than an
insight and needs more room to be actionable.

**A concern is evidence and never a gate** (§3.5). It cannot change an outcome, an exit
code, a Beads transition, or whether a branch is published — the same posture as
`advisories`, and what keeps the three-attempt cap meaningful: an agent must not be able
to escape a task it dislikes by declaring the spec broken. What a concern does is reach
the human at review time, where changing a spec is legal. That is §3.3's approval gate
reopened deliberately, rather than a run rewriting its own definition of done.

**Phasing.** Like §3.6, the contract is decided here because it spans the entrypoint, the
runner, and `status.schema.json` — §10's dividing line — and it is declared before either
half is built, so no container has to invent it. The container-side half (the schema
field, the writer, the prompt text) and the host-side half (surfacing) are separate
tasks, sequenced: the host side cannot run in the same batch, since the runner reads the
ready queue once before the task loop. Both halves have now shipped — the container side
as `repo-1cy`, the host side as change-log row `spec-concern-surfacing`, which the first
real concern prompted by reaching the status file and going no further.

## 4. The Implementation Phase (the execution layer)

Carried over from v3, amended over two critic-review rounds; this section is the single
source of truth.

1. **One orchestrator, on the host, outside every container.** A deterministic runner
   script — not an LLM. It enforces timeouts and kill switches; the enforcer cannot live
   inside the thing it may need to kill. **That includes the tools the runner itself
   shells out to:** every runner `bd` call is bounded by `bdTimeoutMs` (4.12, default
   60000ms) inside `runner/bd.js`, because `bd` has been observed printing its complete
   output and then never exiting, and two calls over one embedded Dolt database blocking
   on each other indefinitely. A call that exceeds the bound is killed and returns the
   ordinary non-zero status its caller already handles, with an error naming the bound
   that fired — never a silent empty result, which would be the quiet degradation the
   bound exists to prevent.
2. **One fresh container per task, repo supplied by the host.** For each Beads issue the
   runner clones the target repo fresh **from its canonical remote** (so every branch forks
   from the canonical `main`) into a per-task directory under the pipeline's git-ignored `workspaces/` on the host, creates branch
   `task/<issue-id>`, and bind-mounts the clone read-write at `/workspace` in the
   container. If a branch of that name already exists on the remote (the issue was re-run
   after a spec fix), the runner suffixes a run counter — `task/<issue-id>-r2`, `-r3` —
   and **never force-pushes**, so earlier attempts survive. The container never talks to a
   git host (see network policy); its local commits land on the host filesystem and
   therefore survive container teardown. Fresh container + fresh clone every time;
   everything inside the container is disposable, so "kill the container" is always safe.
   `PIPELINE_WORKSPACE_ROOT` may override that root; existing cleanup, explicit keep,
   file-scope retention and recovery of uncommitted/unpushed work still apply.
   This separates long-running task clones from external OS Temp cleanup.
3. **Inside the container, agents are ephemeral headless invocations** (`claude -p`,
   run with permissions bypassed — acceptable *only* because the container has a closed
   network, a disposable filesystem, and no credentials) in a fixed sequence driven by the
   entrypoint script: **code → verify → (retry, up to the attempt cap — default 3) → docs → re-verify → commit**.
   The agent command is read from the `PIPELINE_AGENT_CMD` environment variable,
   defaulting to the headless `claude -p` invocation when unset — this is the deliberate
   test seam that lets the E2E pass substitute deterministic stubs (see section 7). **The code-phase prompt
   asks for more than the verifier checks** (change-log row `coding-instructions`): it states
   what the verifier checks, says that this is the minimum and not the whole job, asks for a test
   of the agent's own for each behaviour the task adds — only when the task's allowed-files
   list, if it has one, names a test file — and says that a comment already in an edited file is
   not deleted or shortened. The text is fixed, the same for every task and every attempt, and
   never computed from the task spec. These are instructions and never gates: no outcome, exit
   code or Beads transition depends on whether the agent followed them. The docs phase is one agent invocation
   that writes the change summary into the status file and updates in-repo docs the change
   affects; if the docs phase itself errors after verification has passed, the success
   stands (docs failure is logged, never fatal). **The docs phase can change source, tests,
   config or a build input after the passing verify, so the final branch is verified once
   more** (repo-cl9): the same frozen verifier, and a re-verify that comes back tampered or
   failed revokes the earlier pass — an earlier verifier result never certifies later edits.
   **That second verification is skipped only when the docs phase provably changed nothing**
   (repo-xwx): the entrypoint records `HEAD` and `HEAD^{tree}` straight after the commit
   that follows the passing verification — that *is* the tree the verifier certified — and
   skips the re-verify only when, after the docs phase, `HEAD` is unchanged, `HEAD^{tree}`
   is unchanged, and `git status --porcelain` prints nothing. Anything else re-verifies
   exactly as before: a committed edit, an uncommitted one, an untracked file, a deletion,
   an empty commit, a failed docs phase that left work behind, and a documentation-only
   change (some suites read documentation — this repo's own change-log checks do). This
   does not weaken verification (hard rule 2): the verifier, its fork-point config and its
   frozen-path diff are untouched, and the skip happens only when there is nothing new to
   verify. Two properties make the rule trustworthy rather than merely fast. It reads **git
   and nothing else** — never the docs agent's output, exit code or summary, each of which
   can claim edits it did not make and miss ones it did. And it **fails closed**: a git call
   in that decision which errors, or answers with nothing, re-verifies, because an error
   must never read as "unchanged". The **accepted residual risk**, taken by the user on
   2026-11-03 with no extra check: a file git *ignores*, if the docs phase creates or edits
   it, is invisible to `git status --porcelain` and therefore to this rule.
   Phases of a task are scaffolding, not an
   LLM decision. No leader agent inside. **Agent output is a contract artifact, so it is
   read structurally, never scraped.** When the entrypoint owns the invocation (no
   `PIPELINE_AGENT_CMD`) both agent phases request `--output-format json`, and the
   envelope reader (`pipeline/envelope.js`) takes the last line of the log that parses to
   a JSON object with a string `result` — that result is the change summary, and the
   resolved model id recorded per 4.11 is **selected** from its `modelUsage`, never simply
   taken in listed order: `modelUsage` enumerates every model the CLI billed, and the cheap
   internal helper model is listed *first*, ahead of the pinned model that did the work.
   The selection rule is deterministic and applied in order: (1) the pinned alias, passed
   through from `PIPELINE_MODEL`, matching exactly one key case-insensitively as a
   substring of the key or of that entry's `canonicalModel`; (2) otherwise the only key,
   if there is one; (3) otherwise the key with the greatest `outputTokens`, a missing or
   non-numeric count reading as 0 and ties broken by key name ascending; (4) otherwise
   null. An alias that matches nothing still records the rule-3 choice and emits a
   diagnostic naming the alias and the keys seen — never fatal, and never silenced, since
   the wrong id going unnoticed is exactly the failure this rule exists to end. The rule is
   deliberately structural: a CLI that prints warnings around its own output must never
   require a list of known warning strings to filter, and a log with no envelope (a stub,
   a caller-supplied command, an error page) falls back to its raw text unchanged. The
   docs phase additionally keeps stderr out of the file its summary is read from, and the
   entrypoint seeds this workspace's trust/onboarding flags into the CLI's config before
   the first call so the untrusted-workspace warning is not emitted at all.
4. **The verifier is scaffolding, not an agent.** Mounted read-only (a container-side test
   asserts it cannot be written), it receives the issue id via the `ISSUE_ID` environment
   variable and executes `<verifyCommand> tests/acceptance/<issue-id>/`; its pass/fail is
   authoritative — "the agent says it's done" counts for nothing. It reads
   `pipeline.config.json` **from the fork-point commit, never from the working tree** —
   otherwise the coding agent could simply edit `verifyCommand` — and before every check
   it `git diff`s **all of `tests/acceptance/` plus the config's `frozenPaths`** (every
   frozen test and frozen helper, not just this issue's directory — during a run none of
   them may change, and untracked additions count) against the fork point (3.1); any
   difference is the dedicated "tampered" outcome. When a **`buildCommand`** is present in
   the frozen config it runs that too, but as a **second required gate, not evidence**
   (repo-cl9): acceptance can pass while a production build is broken (Deep End PR #62), so
   the verifier exits non-zero when either the acceptance suite or the build fails, and a
   `build: fail` cannot return success. The command is read from the fork-point config like
   everything else here, so a worktree edit to it is ignored, and a frozen helper it runs
   is covered by the tamper diff — a target cannot weaken its own build gate in-run.
   Targets that declare no `buildCommand` are unchanged (`build: absent`). When
   `regressionCommand` is present it runs that too, as **recorded evidence, not a gate**:
   acceptance tests decide pass/fail, and a passing task with failing regressions is
   reported as "partial," never "done." The verifier writes machine-readable results to
   `/workspace/.run/verify.json` — schema `verify.schema.json`, checked into this repo,
   owned by the verifier task and cited as a frozen input by the runner and report tasks
   (mirroring `status.schema.json`) — and its output is fed into the next coding attempt
   as feedback.

   **Held-back tests are run by the host, after the container has exited** (3.1; change-log
   row `held-back-tests`). The verifier above shares a container and a workspace with the
   coding agent, so nothing it can read is hidden from the agent; a test set the agent must
   not see cannot be run there. When a task's outcome is `done` or `partial`, its success
   evidence is complete (4.11) and the file-scope gate has passed (4.5), and the task has a
   held-back ref, the runner fetches that ref on the host and starts a second, short-lived
   container from the same image: **no coding agent, no credential, no network**
   (`--network none`), a clean checkout of the task branch's head — exactly the commit that
   would be published — and the held-back tests mounted read-only at
   `tests/heldback/<issue-id>/`, over anything the branch put there. It runs
   `<verifyCommand> tests/heldback/<issue-id>/`, the command read from the fork-point config
   like every other gate. Deterministic scaffolding, no LLM (hard rules 2 and 7). A pass
   leaves the outcome as it was. A fail **overrides the outcome to `failed`** (4.11): the
   branch is pushed for review, no pull request is opened, and the run report shows the
   held-back output to the human. **Nothing from a held-back run is ever fed back to a
   coding agent** — there is no retry on it, and the note written to the Beads issue (which
   a later attempt's agent reads) says only that the held-back tests failed, never how:
   feedback would turn the hidden set into a visible one after a single round. A held-back
   run that cannot produce a verdict — the remote cannot be asked whether the ref exists,
   the ref cannot be fetched, the container cannot start, the time cap is hit — is `failed`
   too, and never a pass. **In endpoint mode a task with no held-back ref is not run**: when
   the run reads its ready queue the runner asks the remote once which held-back refs
   exist, skips each task without one before preparing a workspace, leaves its issue
   untouched, and names it with the reason in the run log, the run manifest and the report.
   If that question cannot be answered, every ready task is skipped with a reason that says
   so. A skipped task is not an outcome and has no row in the manifest's task list. On the
   Claude subscription a task with no held-back ref runs exactly as before.
5. **Git isolation; the host pushes everything that exists, PRs only what passed.** Every
   task gets a fresh branch off `main`; nothing touches `main`. After the container exits,
   the runner pushes the task branch **whenever it has commits — including WIP commits
   from stuck, tampered, or failed tasks** — so no committed work is ever destroyed and
   the review phase can inspect failures. (Uncommitted work in a killed container is
   discarded by design — that is what "kill is always safe" costs, and the entrypoint
   commits at every meaningful boundary to keep the loss window small.) A pull request is
   opened for **every exit-0 task — "done" and "partial" alike** (a partial PR is flagged
   with its failing regression evidence and sorts to the top of the report); stuck,
   tampered, and failed branches are linked from the run report and the issue instead.
   **The host checks explicit file scope before it publishes anything** (repo-cl9). A
   target may set `scopePolicy: "required"` in its fork-point config; a task then needs one
   safe, explicit `Allowed implementation files:` list in its Constraints, and the host
   compares the final branch to its fork commit — committed, uncommitted, untracked,
   deleted and renamed paths alike — so only the listed files may have changed. A missing
   or unsafe required list, or a change outside the list, is an **out-of-scope** result: a
   narrow exception to "push everything that exists" — the local commits are kept as
   evidence and the run report names the offending paths, but the unauthorized bytes are
   pushed **nowhere**, no PR is opened, and the issue is blocked. A target with no required
   policy still enforces a valid list when one is present (legacy tasks that carry none stay
   usable). Two edges make the gate fail closed rather than open (repo-cl11): a fork-point
   `pipeline.config.json` that cannot be **read or parsed as a config object** blocks the
   task **before any agent work** — an unreadable frozen config is never silently treated as
   "optional scope", since that would let a malformed config disable the gate (a valid legacy
   config with no `scopePolicy` still reads as optional); and the final comparison runs **even
   when the branch has zero commits**, so an out-of-scope change left **uncommitted** in the
   worktree — which `git status` sees though a `<fork>..HEAD` diff does not — blocks the issue
   too, and an agent cannot smuggle an unauthorized edit past the gate by not committing it. A
   genuinely clean zero-commit branch reports no changed paths and passes exactly as before.
   The scope decision is `runner/scope.js` — deterministic host scaffolding, no LLM.
   The container holds no git credentials (a test asserts `git push` from inside fails).
   The PR body is assembled by the host from the issue spec, the change summary in the
   status file, and `verify.json` (including the build gate's verdict) — nothing parses
   free-form agent prose.
   **GitHub body transport (`pr-body-file`).** The host writes the exact UTF-8 PR
   description into a private temporary file outside the container-controlled clone,
   passes `gh --body-file`, and removes the file after success/failure. A workspace
   `.run` symlink cannot redirect this write. Test seams retain PR_BODY and gain
   PR_BODY_FILE. Existing forge choice, URL confirmation, shell resolution and launch
   diagnostics remain. GitLab retains its current inline-description contract; this
   change does not claim to fix long GitLab descriptions or validate live GitLab.

6. **Budgets and hard exits — time and attempts, not money.** Two budgets only: max
   **active** wall-clock per task (host-enforced, default 4 hours, pause time excluded —
   see next item) and a per-task verify-attempt cap — default 3, tunable per run via `maxAttempts` in `run.config.json`, forwarded to the container as `PIPELINE_MAX_ATTEMPTS` (entrypoint-enforced, counted in the
   status file). After the final allowed attempt: write the stuck-state to the status file,
   commit clearly-labeled WIP (message prefix `WIP:`), exit with the "stuck" code. On
   detected tampering the entrypoint likewise commits WIP first (evidence survives) and
   exits with the "tampered" code. One task failing must never block the next. There is
   **no cost ceiling**: consumption is naturally bounded by finite queue × 3 attempts ×
   wall-clock cap, and the subscription window itself is the spending limit — see next
   item.
7. **Rate limits are pauses, not failures — and the only "billing" mechanism.** The
   pipeline runs on a Claude subscription. When a `claude -p` call fails with a
   usage-limit error, the entrypoint exits immediately with the "rate-limited" code,
   recording the window-reset time in the status file when the error reports one.
   A UTC wall-clock time without a date is used only when it is still ahead on today's
   UTC date. At or past that time, including a possible reset across midnight, the
   entrypoint leaves the reset unknown and the host probes at the configured interval;
   it never assumes tomorrow and sleeps for almost 24 hours. Each newly reported limit
   replaces any reset saved from a prior error, so relaunch state cannot defeat this
   fallback. Explicit legacy epoch timestamps remain unambiguous and take precedence. The
   runner parks — the pause is an attempt-log note; the issue simply stays
   in-progress — and waits until the reset time or, if none was reported, probes on a fixed
   interval (default 15 minutes) with a minimal `claude -p` call **run directly on the
   host** (the host has the CLI and token; see section 6). It then relaunches a **fresh
   container reusing the same host-side clone and workspace**: `/workspace/.run/` persists
   across the relaunch, so the entrypoint reads the prior attempt count from the status
   file and continues it — the attempt cap is a per-task invariant, never reset by a
   pause. Active time before the pause counts against the wall-clock budget (host-tracked);
   paused time never does. A run may span multiple usage windows. A rate limit is never
   recorded as a task failure, and an interrupted attempt is not a failed attempt.
   **The park is run-level, not per task** (§7, built by change-log row `repo-i9y`): a
   usage limit is a property of the **subscription window**, so the *first* exit 20 of a
   run opens **one shared wait** — on that task's reported reset time — and every later
   reporter joins it rather than sleeping against the same window on its own. Joining
   never *extends* a wait: if the window is still closed when it ends, the relaunched
   tasks exit 20 again and open a fresh one, which is self-correcting and bounded by the
   one run-level counter. **Parking means "admit no new work", never "kill what is
   running"** — see §7 for why.
   **The pause loop is bounded per run**, by a count of wait cycles — `maxPauseCycles` in
   `run.config.json`, default 96 (~24h at the 15-minute probe cadence). The bound is not
   per-wait: a reported reset time makes each wait return after a single
   cycle, so the count must carry across relaunches or it restarts at one on every pause
   and can never fire. Without that carry, a container that keeps reporting an already-
   elapsed reset time relaunches forever — the wall-clock budget cannot catch it, because
   paused time is deliberately excluded from it. A shared wait has no per-task cycle to
   count, so the counter is held once for the run; the per-task relaunch count is a
   *different* quantity and stays per task, since that is what the manifest row's `pauses`
   field reports.
   When the bound is reached the run admits no new work, then finishes normally and
   writes its manifest. **Two populations come out of that and only one of them touches
   the queue:** a task that launched, exited 20, waited and gave up stays `paused` with
   its issue `in_progress`, exactly as before; a task the fired cap **refused** before it
   ever launched never touches Beads at all, so its issue stays `open` for the next run to
   pick up — and it still gets a synthesized `paused` manifest row, because a task
   silently missing from `run.json` after an unattended overnight run is a hole in the
   record. Work is preserved and the operator decides, since a pipeline that cannot get
   a usage window has nothing useful left to try.
   **In endpoint mode (item 8) the probe is a plain reachability request from the host to
   the endpoint** — no `claude` call, no subscription token, no endpoint key. Any response
   from the endpoint means "resume"; so does no response at all, with a note, because an
   inconclusive probe must never park a run forever. The cost is stated rather than
   hidden: an endpoint that is down during a pause reads as "resume", and the relaunched
   tasks then fail and spend attempts — bounded by the attempt cap, and chosen over an
   indefinite park. The run-level park, its single shared wait and its cycle cap are
   unchanged (change-log row `model-endpoint`).
   Built, and four properties come with it. **Exactly one request** — any method, any
   path, to the address as the config wrote it; no retry and no second request of another
   kind, since one wait cycle must cost one probe. **Bounded at 10 seconds**, enforced both
   by the socket's inactivity timeout and by a wall-clock timer, because the socket's own
   bound does not start until there is a socket and a probe that hangs now parks the whole
   run rather than one task. **Direct from the host**, ignoring proxy environment
   variables: the *container's* one route out goes through this run's proxy, and the host's
   probe must not be re-aimed by an inherited `HTTP_PROXY` belonging to something else.
   And **credential-free in both directions** — none is sent, and the note on a
   no-response probe is built from the host-and-port pair plus a failure code and nothing
   else, so it cannot carry one even if the configured URL did. An endpoint's own `429` is
   deliberately *not* read the way the CLI's output is read: a local model server's wording
   is not the subscription window's, and classifying it would park a run on a message this
   pipeline does not own. The `PIPELINE_PROBE_CMD` seam belongs to the default-mode probe
   alone, which endpoint mode never calls and therefore never consults it.
8. **Closed network.** Container egress is allowlisted to **the Anthropic-operated
   endpoints headless Claude Code requires to function** (API plus auth/token refresh),
   enumerated explicitly in the proxy configuration — and nothing else: no git hosts, no
   package registries, no third-party hosts. Mechanism: an internal no-egress Docker
   network plus an HTTP CONNECT proxy sidecar with a domain allowlist (TLS passed through,
   not intercepted), reached by the CLI via standard proxy environment variables. The
   *mechanism* may be revisited at implementation; the *policy* — Anthropic endpoints
   only, each one listed in config — may not. The starting allowlist is
   `api.anthropic.com` plus whatever auth endpoints empirical testing of headless
   `claude -p` shows are required; the enumeration is finalized (within the policy) by the
   network task. **The network and the sidecar are per project, never per pipeline** — a
   run acts only on the plumbing it owns, so a second runner process against a different
   project can be in flight without either one creating, restarting or destroying the
   other's (4.12 says where the names come from). Production defaults to the shared proxy
   image tag. Isolated verification selects an owned tag through `PIPELINE_PROXY_IMAGE`,
   so a worktree build cannot replace the production tag. Proxy build inputs have LF
   checkout bytes on every host. The allowlist policy above may not vary — **except by the
   one alternative stated next, which replaces it for a whole run and never widens it.**

   **Endpoint mode: one user-named model endpoint instead of Anthropic** (change-log row
   `model-endpoint`; declared here, built by the tasks that row names). A run config may
   carry `modelEndpoint` (4.12). When it does, the run's containers get **exactly one
   route out — that endpoint — and none of the Anthropic addresses**; when it does not,
   everything above holds unchanged and nothing below applies. The two routes are never
   combined in one run: a run is in *default mode* or in *endpoint mode*, decided once, by
   the presence of that one key.
   - **A destination is a host-and-port pair.** For an `http` endpoint the proxy allows
     ordinary forwarded requests to exactly that pair; for an `https` endpoint it allows a
     TLS tunnel to exactly that pair (still passed through, never intercepted). Nothing
     else is allowed — not the same host on another port, and no Anthropic name.
   - **The rules are generated on the host at run start and mounted into the proxy
     container.** The shared proxy image is not rebuilt differently and never contains a
     user's address; in default mode nothing is generated and nothing is mounted, so the
     baked-in allowlist is what runs. The generated file lives under the git-ignored
     `runs/`. The network script receives the endpoint as `PIPELINE_ENDPOINT_SCHEME`,
     `PIPELINE_ENDPOINT_HOST` and `PIPELINE_ENDPOINT_PORT`, and behaves exactly as before
     when they are absent. One or two of the three is a defect upstream, and starting the
     network refuses it by name before any docker command, so it can never fall back
     silently to the Anthropic rules; taking the network down is never refused.
     **A variable carrying the empty string counts as absent** — an exported-but-unset
     variable is the ordinary way a caller passes "no endpoint", and reading `""` as a
     value would generate rules naming an empty host, which squid would reject for reasons
     of its own. The generator is `scripts/proxy-rules.js`, called with `node` from
     `scripts/` and depending on nothing outside node's built-ins, so the two directories
     the network script needs are the only ones it needs.
   - **Which addresses a config may name.** `https` to any host that is not the same
     machine. Unencrypted `http` only to a private-range IPv4 address written as numbers
     (10.x.x.x, 172.16–31.x.x, 192.168.x.x): the credential then crosses the local network
     in clear text, which is accepted for a private range and nowhere else, and `http` to
     a *hostname* is refused because classifying a name would make loading a config depend
     on a network lookup. `localhost` and 127.x.x.x are refused in both schemes — inside a
     container they mean the container itself. A URL carrying a user name or password is
     refused.
   - **The container is launched with `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`**, since
     the CLI's optional background calls have nowhere to go. That Claude Code runs cleanly
     with every Anthropic address blocked is proven by a live trial, not by a test.
   - **The generated rules carry `read_timeout 60 minutes`.** The proxy's default drops a
     connection that is silent for 15 minutes, which is shorter than the 30 minutes of
     silence the CLI is given by default (4.12), so a slow local model would be cut off by
     the proxy and the failure would read as the model's. The value is fixed, not derived
     from the config: a configured timeout above an hour is still cut at an hour.

   A **pre-run egress check** (throwaway container: allowed endpoint
   reachable, at least two non-allowlisted hosts unreachable, bounded under 60 seconds)
   runs before every run, **against that run's own network and proxy** — a gate that
   passes against different plumbing proves nothing — and **aborts the run** on failure.
   **The check is mode-aware and is the only endpoint check — there is no second probe.**
   It proves the *mode's own* allowed destination reachable and everything else blocked:
   in endpoint mode, that the endpoint answers, that `api.anthropic.com` is blocked, that
   two other hosts are blocked, and that there is no direct route — all before any Beads
   call. "Answers" means an HTTP response that came from the endpoint and not from the
   proxy itself: squid marks its own error pages with an `X-Squid-Error` header, which is
   what tells a dead endpoint behind a live proxy apart from a live one. The credential is
   not sent — an endpoint's own "refused without a key" reply proves it is up. Each probe
   is bounded at 10 seconds. **The gate reads the endpoint from the same three variables the
   network script does, and refuses one or two of the three the same way**: the two scripts
   share one rule for what "an endpoint" is, so neither can fall back to the Anthropic
   probes on a half-configured run. **A failing gate names its mode in the reason it aborts
   with**, because the proxy rules, the network and a model server on the operator's own LAN
   are three different things to go and look at. `runner/preflight.js` is the one seam that
   hands the endpoint down — derived from the config's URL, with a port defaulted by scheme
   when the URL names none, and with the three variables *deleted* from the environment the
   scripts are handed in default mode, so an inherited value can never decide a run's mode.
   Dependencies are baked into
   the image at planning time (see 3.4). Knowledge gaps are mitigated in the repo
   (vendored docs, `CLAUDE.md` conventions, API details attached to the issue at planning
   time). Tasks needing live internet research belong in the interactive queue, not the
   autonomous one.
9. **The run report is a first-class deliverable.** Generated at the end of every run from
   the run manifest + Beads + git (see 4.12) into the run's log folder, as markdown,
   regeneration-idempotent, never hand-edited. Per task: report status (see the 4.11 table), branch, what changed,
   verification evidence, attempt notes. Ordered by scrutiny needed:
   **tampered > stuck > partial > failed > done-with-retries > done-first-try**, ties
   broken by attempt count then diff size. "Paused" appears in a final report only if the
   operator stopped the run before a window reset; otherwise the run ends only when the
   queue is drained. Recurring "didn't know the current API" failures mean vendor those
   docs, not open the network.
10. **Workers are stateless; hierarchy is flat; the host owns all durable state.** The
    container's inputs are exactly: the `/workspace` mount; the pipeline scaffolding
    (entrypoint + verifier) bind-mounted **read-only at `/pipeline` by the runner from
    this repo** — the base image stays scaffolding-free, so scaffolding changes never
    require an image rebuild; the issue exported to a read-only file mounted at
    `/workspace/.run/issue.md`; the project memories exported to a read-only file at
    `/workspace/.run/memory.md` (3.6); and the environment variables `ISSUE_ID`,
    `PIPELINE_AGENT_CMD` (normally unset — see 4.3), `PIPELINE_MAX_ATTEMPTS` (the 4.6
    attempt cap), the OAuth token, and proxy variables. The container command is the entrypoint at its `/pipeline` path. The
    entrypoint composes the coding prompt from the issue file; the runner writes a
    `.git/info/exclude` entry for `.run/` at clone time so contract artifacts never end
    up in commits. Every spec,
    verifier run, and result is logged with trace IDs back to the issue. "I couldn't
    because X" is a result type, not an error. **The host runner is the sole Beads
    writer**: attempt notes travel back via the status file and the runner appends them to
    the issue after exit, and proposed memory notes travel the same way — the runner files
    them via `bd remember` (3.6). Beads data never rides task branches. Those writes all
    go through `runner/bd.js`, and they are **synchronous** (`spawnSync`, bounded by
    4.1's `bdTimeoutMs` — never an asynchronous spawn): in a single-threaded runner,
    blocking is what makes two `bd` calls unable to interleave over one embedded Dolt
    database, so the sole-writer guarantee survives §7's worker pool unchanged.
11. **The outcome taxonomy — one table, cited by every component.** The contract between
    entrypoint, runner, and report generator:

    | Outcome | Exit code | Report status | Beads status after | Branch pushed? | PR? |
    |---|---|---|---|---|---|
    | Acceptance pass, build pass/absent, regressions pass or absent | 0 | done | closed | yes | yes |
    | Acceptance pass, build pass/absent, regressions fail | 0 | partial | closed | yes | yes, flagged |
    | Acceptance fail, or required build fail | 1 | (retried; stuck at the cap) | — | — | — |
    | Bailed at the attempt cap (default 3) | 10 | stuck | blocked | yes (WIP) | no |
    | Test tampering detected | 11 | tampered | blocked | yes (WIP) | no |
    | Docs-phase re-verify broke the build/acceptance | 30 | failed | blocked | yes (WIP) | no |
    | Usage limit hit | 20 | paused (transient) | in-progress (runner parks it) | not yet | not yet |
    | Internal error | 30 | failed | blocked | if commits exist | no |
    | Wall-clock kill (host `docker kill`, no exit code) | — | failed, timeout noted | blocked | if commits exist | no |
    | Out-of-scope final branch (host file-scope gate) | 0/1/… → overridden | failed | blocked | **no** | no |
    | Held-back tests fail, or give no verdict (host step, 4.4) | 0 → overridden | failed, held-back noted | blocked | yes (WIP) | no |

    The runner distinguishes done from partial by reading `verify.json`. The required build
    gate is part of the exit-0 condition, not a separate row the runner interprets: the
    verifier already folds `build: fail` into exit 1 (4.4), so a broken build reaches the
    runner as an ordinary failed attempt and, unfixed, bails "stuck" at the cap. **No row
    above changes when the final re-verification is skipped** (4.3, repo-xwx): a skip means
    the docs phase left the certified tree untouched, so the task exits 0 on the first
    verification's pass and lands in the same `done`/`partial` row it would have landed in
    anyway — `finalVerification` records which of the two happened, and gates nothing. The
    **file-scope gate is an independent host-side outcome override** (4.5, repo-cl9): whatever exit
    code the container produced, an out-of-scope final branch is forced to `failed`/blocked
    and — uniquely among failure outcomes — is **not** pushed, because the point of the gate
    is that the unauthorized bytes never leave the machine.

    **Earned success (owner-approved 2026-10-27, `done-earned`).** Before publication
    or queue closure, done/partial additionally requires a collected status with a
    passing latest attempt, collected acceptance `pass`, no explicit failed/errored
    build evidence, and commits past the trusted fork point. Missing evidence becomes
    failed/blocked with every gap in the log and issue notes. A verified zero-commit
    run is therefore failed, not done; this supersedes the historical clean-zero-commit
    result described in `repo-cl11` without changing that scope gate or frozen
    `outcomeFor` table. Regressions still distinguish partial and do not revoke an
    otherwise earned pass. WIP may be pushed under the existing scope/recovery rules,
    but unearned success opens no PR. The runner sets
    an issue in-progress when its task starts; **blocked** is what takes failed work out
    of the ready queue (it needs a human decision in review — fix the spec, fix the doc,
    or drop it), so the run loop can never re-pick a failed issue. Timeout kills treat
    the status file as best-effort (it may be half-written). Alongside the codes, the
    entrypoint maintains `/workspace/.run/status.json` — attempt summaries (number,
    verifier result, timestamp), the docs-phase change summary, the resolved model id
    (4.3), the rate-limit reset time when known, what happened to the final
    re-verification (`finalVerification`: `skipped-unchanged` or `ran`, written on every
    path that reached the docs phase) and the commit the final passing verification ran on
    (`verifiedCommit`, a full 40-hex sha — the passing commit on a skip, `HEAD` after a
    re-verification that passed on a clean tree, and absent otherwise, including after a
    passing re-verification on a dirty tree, since a verification that ran on uncommitted
    files has no commit to name; both 4.3, repo-xwx, and both **evidence only** — no
    outcome in the table above reads either), any proposed memory notes
    (`memoryNotes`, 3.6), and any spec concerns the agent raised (`specConcerns`, 3.7 —
    evidence only, like `advisories`). The summary and the model id are the two artifacts the host
    reuses verbatim (PR body, manifest, report), so both are extracted deterministically
    by scaffolding — 4.3's envelope rule — and never by an LLM re-reading agent prose. Its schema is `status.schema.json`, checked into this repo, owned by the
    entrypoint task and cited as a frozen input by the runner and report tasks.
12. **Runner configuration, lifecycle ownership, and logs.** The runner reads
    `run.config.json` in this repo: target repo path and remote, image name, wall-clock
    default, the attempt cap (`maxAttempts`, default 3 — see 4.6), probe interval,
    the bound on every runner `bd` call (`bdTimeoutMs`, default 60000 — see 4.1;
    validated, like the other numeric tunables, as a positive whole number),
    network/proxy identifiers, and an optional `agentCommand`
    override (passed into containers as `PIPELINE_AGENT_CMD` — how the E2E pass injects
    its stubs). **The network and proxy names are per project and have no shared
    default:** `network` / `proxyName` are used verbatim when a config gives them, and
    otherwise **derived from the project segment of the config's own file name**
    (`run.config.<project>.json`), sanitised to one lower-case DNS label because the proxy
    name is the host part of every container's `HTTPS_PROXY`. A bare `run.config.json` has
    no project segment and keeps the historical `pipeline-net` / `pipeline-proxy`, which is
    what the test suites use; running two projects at once therefore means giving each
    config a project segment. Derivation is a pure function of the file name — never the
    pid, the clock or a random suffix, because setup, every task container and teardown
    must all compute the same name, in one process or in several, across a pause and
    resume.

    **`modelEndpoint` (optional) switches the run to endpoint mode** (item 8; change-log
    row `model-endpoint`). It is an object:
    `{ "url": "...", "model": "...", "streamIdleTimeoutMs": n, "byteStreamIdleTimeoutMs": n }`.
    `url` and `model` are required; the two timeouts are optional positive whole numbers
    of milliseconds, default 1800000 (30 minutes), handed to Claude Code under its own two
    variable names because a local model can be silent far longer than a hosted one. The
    port defaults by scheme when the URL names none. Each refusal at load names the field
    (item 8 lists what a URL may be). **Key absent means today's behaviour, exactly** —
    nothing is generated, mounted, passed or recorded differently. In endpoint mode the
    container is pointed at the URL (`ANTHROPIC_BASE_URL`) and requests the model named in
    `modelEndpoint.model`, and the top-level `model` key is not used.
    **Every run record says which mode produced it, and names the model honestly.** An
    endpoint that accepts any requested model name would otherwise leave a local-model run
    recorded under whatever id the container reported. So in endpoint mode the model on
    the manifest row, in the report and in the PR body is the one written in
    `modelEndpoint.model`, labelled as *named in the run config* — never as verified by the
    server. The PR body carries one fixed sentence saying the work came through an
    alternate endpoint. **The endpoint's host never appears in a PR body:** text the
    container wrote is embedded there, so the host replaces every occurrence of it — full
    URL, host:port or bare host — with `[endpoint]` before publishing. **Every form is
    matched without regard to letter case, in the scheme as well as the host**: a host name
    is case-insensitive to every resolver, the URL parser lower-cases whatever the config
    wrote, and the text being scrubbed is mostly the container's — the agent, the issue
    spec and the acceptance output each re-spell the address as they please, and an
    exact-case match publishes those spellings while every "the address is gone" check
    stays green. Only the matched run changes: the words around it keep their text and
    their own letter case. Three things are out of scope and stay known limits — the files
    the agent *commits* are not scrubbed, the model name the body shows is not scrubbed
    (it is the name the run config gave, which is the point of showing it), and the
    manifest, the report and the run log are not scrubbed. Host-side messages
    and the git-ignored `runs/` may name the address; tracked files never carry a user's
    real one, and tests and examples use one fixed fixture address from the private range.
    **No run config names `modelEndpoint` until every task under that row has merged** —
    between the first and the last merge the feature is half-built by design.

    **Host authoring hooks are not a V1 admission requirement.** The frozen acceptance
    tests, sealed task container, verifier, and host file-scope gate remain the controls
    for a pipeline run. The pipeline-owned Claude and Codex `PreToolUse` write hooks from
    `repo-42v` are retired because their host-admission check blocked V1 itself. The
    narrow uninstaller removes those registrations with a backup; the separate Git hooks
    used to synchronize the Beads queue remain part of machine setup.

    **One run per project, enforced by a lock — the first gate there is.** Per-project
    plumbing makes two *different* projects independent; it does nothing about starting
    the *same* project twice, which is then the remaining way to corrupt a run and the
    easy mistake to make, because the second run looks like it starts normally. Two
    runners draining one queue both read Beads' ready list, both can claim the same issue,
    and both push a branch for it: the sole-writer rule (4.10) assumes one writer, not two.
    So the runner takes a lock on its target repo under `runs/` — beside the sweep lock
    `scripts/test-all.sh` already takes — and a second run against the same repo is refused
    by name, naming both the project and the run that holds it, and exits non-zero. The
    lock is acquired **before every other gate**, first and not merely early: it is the
    first check that could act on anything shared, everything after it probes Docker or
    writes to Beads, and a
    refusal arriving after the stale-issue sweep has already reset another live run's
    in-progress issues has not refused anything useful. Being first is also what makes a
    refusal free of cleanup — no network, no sidecar, no container, no Beads write — and
    what lets the whole thing be tested without Docker. **The one thing ahead of it is the
    credential read** (6, and in endpoint mode a missing key): that reads one git-ignored
    local file and exits, acts on nothing shared, and leaves nothing to clean up — so it is
    not a gate in the sense this paragraph is about, and a run that cannot authenticate has
    no business taking a project's lock on its way out. Two rules make it safe to leave
    unattended. **Identity is the repo, not the string:** the path is canonicalised
    (trailing separators folded, the Windows separator flip and case folded, symlinks
    resolved where they resolve), because configs write `targetRepoPath` with forward
    slashes while `path.join` produces backslashes, and a lock keyed on the raw spelling
    would let a second config reach one repo under two identities. **A dead holder is
    taken over, and says whose lock it seized:** a lock left by a crashed or killed run
    must never block the machine forever, so the next run seizes it and records the run id
    it displaced in `run.log` — "took over" with no id cannot be told apart from an
    implementation that reports one every time. Deciding *dead* takes more than a pid:
    `process.kill(pid, 0)` reports a recycled or foreign pid as alive (EPERM counts as
    alive), so a pid-only record refuses to take over after a reboot, which is the
    block-forever it was supposed to prevent. The record therefore carries falsifiable
    evidence beside the pid — the process start time where the OS exposes one, and the
    host's uptime counter, which only resets at boot — and where a platform can prove
    neither, a pid recycled within one boot reads as still held: a spurious refusal is
    visible and recoverable, a spurious takeover puts two runners on one queue. A run that
    ends, normally or by aborting at preflight, releases its lock, and releases only its
    own: a refused run must not free the lock it was just refused by. An operator stop that
    kills the process outright runs no handler and leaves the lock behind — that case is
    covered by takeover, not by release, which is why takeover is the mechanism and release
    is the courtesy.

    **One run, N tasks at once — the bounded worker pool (§7's `concurrency` knob).**
    `concurrency` in `run.config.json` says how many task containers **one** runner process
    holds at a time. Default **1**, which is the sequential loop this pipeline shipped with,
    byte for byte in behaviour; validated like the other numeric tunables (whole number, in
    the field-naming error shape) and capped at a literal **3**, because §7 states only a
    hedged range and a batch is bounded by its slowest task, not by how many it holds — depth
    4 buys progressively less while multiplying the load on one subscription window. **In
    endpoint mode the cap is a literal 8 instead** (change-log row `endpoint-concurrency`):
    a run whose config names a model endpoint (4.8) draws on no subscription window, so the
    reason for 3 does not apply; 8 is far above what one model server serves usefully and
    low enough that a typing mistake cannot start dozens of containers. The default is 1 in
    both modes, and a value outside the range is refused at load time with a message that
    names `concurrency` and the range that applies to that config. It is
    the *scheduling* half of §7 and nothing else: no verifier, outcome-table, attempt-cap or
    wall-clock behaviour differs at any depth. Four decisions §7 did not state:
    - **The scheduler is an exported function**, `drainQueue(issues, taskFn, concurrency)` in
      `runner/run.js`, and `main()` is guarded behind `require.main === module`. Nothing
      Docker-free could execute the task loop while `run.js` ran on import — `main()` sits
      behind a token load and a Docker preflight that always fail in a task container — so
      five of this task's six criteria could only have become greps of its own source. A
      preflight-bypass environment seam was the rejected alternative: a production flag that
      skips the egress gate is a hard-rule-6 hazard.
    - **Results come back in ready-queue order, never completion order.** N fixed workers
      pull from one shared cursor and write into their own index, so the manifest reads the
      same at depth 3 as at depth 1 and a fast task cannot overtake its neighbours. Append-on-
      completion would have been the natural implementation and is the bug this pins shut.
    - **The clone and the publish stay synchronous** (`spawnSync`: `git clone`, `git push`,
      `gh pr create` / `glab mr create`), so they serialise across workers. Seconds against container times in
      tens of minutes, against widening the change into four more runner files; the visible
      cost is that a wall-clock kill timer can fire a few seconds late while another worker
      clones. Stated so it is not mistaken for a defect. The same reasoning is why `bd()`
      stays synchronous, where it is a guarantee rather than a rounding error (4.10).
    - **The rate-limit park is still per task.** At depth > 1, N parked tasks each run their
      own pause loop against one shared subscription window: wasteful, not corrupting, and
      unreachable at the default — which is what makes shipping the pool before the run-level
      park safe. Making the park run-level is §7's other half and its own task.
    The manifest records the **configured** setting as a top-level `concurrency`, not the
    observed peak in flight: what a run was *allowed* to do is what a later reader needs in
    order to interpret its wall clock. Optional in `run.schema.json`, since manifests written
    before the knob exist (change-log row `repo-teq`).

    **Task checkout cleanup is owned by the creator.** The runner makes a fresh temporary
    clone for each task. A failed preparation removes its partial clone; after preparation,
    task cleanup runs on normal returns and thrown errors. A completed task removes its
    clone and logs either removal or a cleanup failure. `PIPELINE_KEEP_WORKSPACE` keeps it
    explicitly for debugging; a final file-scope block keeps the local branch as review
    evidence (§4.5); and uncommitted changes or commits that could not be pushed keep the
    only surviving copy for recovery. The host PR verifier owns its temporary Git worktrees and
    removes both the branch checkout and any fork-point comparison checkout on exit.
    Test fixtures that request kept clones remove only the clones recorded in their own
    run logs when their assertions finish.

    **The same rule binds the test harness: reclaim only what you created.** The suites
    that drive all of the above leak containers and networks when they fail, and
    `scripts/test-all.sh` reclaims after each of them — but cleaning up by *name* is how a
    harness deletes something that was never its business. `docker`'s `--filter name=` is a
    substring match, so `name=task-` reaches `my-task-runner` on a host that runs unrelated
    long-lived containers, and the reference host does. Ownership in the harness is
    therefore the same shape as the runner's: a listing taken **before** a suite diffed
    against one taken after, intersected with an allowlist of what the pipeline creates
    (`pipeline-base:local` / `pipeline-proxy:local` ancestry, the exact name
    `pipeline-proxy`, a `task-` prefix anchored at position 0, the `pipeline-net` network).
    Absent from the before-listing **and** on the allowlist, or it stays. A baseline that
    could not be taken is not "nothing was here" — no baseline, no removal — and reclaiming
    is never a verdict: a suite's exit code is decided before any cleanup runs, and the
    reclaimer always exits 0, so hygiene can neither mask a real failure nor invent one.
    The decision is a pure function in `scripts/sweep-reclaim.js`, which is the only thing
    under `scripts/` that removes anything, and every docker call in the sweep path goes
    through one `${SWEEP_DOCKER:-docker}` seam so the whole of it is testable with no
    daemon (change-log row `repo-zje`).

    **And the sweep's summary is an artifact, so its numbers are held to the artifact
    rule.** The per-suite count is the only signal in that table a human reads suite by
    suite, and its job is to make coverage quietly disappearing *visible*. It counted
    `PASS ` lines only, while half this repo's checkers announce a passing assertion as
    `ok - <label>`, so those suites reported the count of their wrapper's summary lines —
    2 where 34 checks had run. Present, well-formed, measuring a different thing: §3.6's
    "assert the artifact is *right*, not merely present" applied to the harness's own
    reporting. The decision now lives in `scripts/sweep-assertions.js` as a pure function
    over a log body, on the `sweep-reclaim.js` precedent — the sweep renders, it does not
    decide. Three properties are load-bearing. It counts **passes, not attempts**, and the
    column is headed `PASSED` with a legend saying so, because a count whose semantics are
    unstated is how a column comes to measure something nobody meant. A log carrying
    **both** vocabularies — a shell wrapper around a Node checker — reports one honest
    total and never their sum, since the wrapper's `PASS` lines largely *summarise* the
    `ok - ` lines beneath them; the larger of the two counts wins, so no suite's number can
    drop as a side effect. And a log with **no countable assertion line at all** renders
    `?`, not `0`: a suite whose harness broke before it asserted anything and a suite whose
    every assertion failed are different facts. None of this touches a verdict — the
    RESULT column and the exit code still come from the suite's exit code and the `FAIL`
    grep, which already saw both vocabularies (change-log row `repo-0ay`).

    **The runner owns the rest of the run lifecycle end to end:** at run start it creates
    the internal network and proxy sidecar, invokes the pre-run egress check (aborting on
    failure), and resets any issue left in-progress by an abnormal earlier end (operator
    stop, crash) back to open with an attempt-log note; at run end it tears the network
    and sidecar down — its own, and only its own. It names both in `run.log` where it
    brings them up, so a `docker ps` during two concurrent runs can be read against it. Task order: Beads' ready queue (open, unblocked, dependencies
    satisfied), **with `issue_type: "epic"` excluded**, ranked by Beads priority,
    first-in-first-out within the same priority. The type filter is what keeps an epic out
    of the run (§3.1): `bd ready` returns the parent alongside its children and never
    closes it when they close, so without the filter the runner would attempt an epic on
    every run for the life of the repository. A deterministic check on a field the queue
    already returns — no heuristic, no LLM.

    **Excluded by name, not by allow-list.** `bd` also has `bug`, `feature`, `chore` and
    `decision` types, and the runner drains all of them. Admitting only `task` would be
    stricter and worse: a legitimately-typed issue carrying a full spec would vanish from
    every run with nothing to say why, which is the silent-failure family this design
    keeps paying for. Skipping only the type that is *defined* as not-work fails loudly
    instead — a mistyped issue with no criteria gets a run, bails at the attempt cap, and
    appears in the report where someone can see it. The runner logs the id and type of
    everything it skips, and of anything it runs whose type is not `task`.
    The Beads database's canonical home is the working copy at the configured
    target-repo path on the host; the runner runs `bd` against it, and in V1 (single
    machine) its state is not pushed anywhere. **The runner writes a per-run manifest**
    — `runs/<run-timestamp>/run.json`, schema `run.schema.json` checked into this repo,
    owned by the runner task — recording per task: issue id, branch, exit code (or
    `killed`), the derived 4.11 outcome, attempt count, and PR URL if any. Two further
    facts ride on a row as **evidence only**, so a target's own host-side check can later
    decide to skip work this pipeline already proved (repo-xwx): `verifiedCommit`, copied
    from the status file only when the outcome is `done` or `partial`, the value is a full
    40-hex sha, and it equals `git rev-parse HEAD` of the task workspace — the branch that
    was pushed and reviewed; and `imageId`, read with `docker image inspect --format
    {{.Id}} <image>` **before each container launch**, the row carrying the id read before
    the *last* one, so a rate-limit relaunch records the image it actually used. Neither
    can change an outcome, a push or a PR: a failed or malformed read is logged and leaves
    the field off the row, and a claimed commit that is not the branch head is dropped
    rather than recorded. A third evidence-only field says **which model route produced
    the work**: `mode`, present as `endpoint` on every row of a task that launched in
    endpoint mode and absent entirely otherwise, so a manifest written before endpoint
    mode existed still validates (4.8, 4.12; change-log row `model-endpoint`). It travels
    with the honest model name — in endpoint mode the row's `model` is
    `modelEndpoint.model` as the run config wrote it, whatever the container reported —
    and the report renders the pair as `Mode: alternate model endpoint` and
    `Model: <name> (named in the run config, not verified by the server)`. A row built
    before any container launched carries neither, because neither is yet a fact about
    anything that ran. The report
    generator reads the manifest (plus Beads + git) as a frozen input; Beads alone
    cannot reconstruct report statuses, since stuck/tampered/failed all map to blocked.
    Per-run logs, trace IDs, collected status files, the manifest, and the run report
    live under `runs/<run-timestamp>/` in this repo on the host, git-ignored. The
    container-side isolation assertions (no `git push`, read-only verifier, no
    non-allowlisted egress) live in this repo and run as part of the E2E pass and on
    demand.

## 5. The Review Phase

The user reads the run report and works through the PRs it points at, most-scrutiny-first.
Each PR carries everything needed to judge it without archaeology: the spec, the change
summary, and the verification evidence. Outcomes per PR: merge it, or send it back — and
"send it back" means writing feedback that becomes a new task through the normal planning
phase, not editing the branch by hand. Stuck, tampered, and failed tasks arrive as pushed
WIP branches linked from the report, with their full attempt history on the issue and a
**blocked** status that keeps them out of future runs until the review decides: fix the
spec (re-approve, re-freeze, unblock), fix the doc, or drop the task.

**The review's verdict is recorded at the moment it is made** (change-log row
`review-verdict`). Merge-or-send-back is the one signal the pipeline cannot generate about
itself: shadow-01's own record said `done`, green, one attempt, and the human rejected it,
and nothing wrote that down — so any later reading of the run record is blind to exactly
the failure class that has mattered most. The review ritual therefore ends with one line
per PR: `node scripts/verdict.js record <issue-id> <merged|rejected> "<why>"`, which
writes a `verdict.json` beside the task's other artifacts in the run directory that
produced the PR. `verdict.js pending` lists PR-bearing tasks that still lack one, so an
unfinished review is visible rather than remembered. Three properties are load-bearing:
it is **deterministic scaffolding** (hard rule 7 — a recorder, no LLM anywhere); it is
**evidence, never a gate** (hard rule 5's shape applied to scaffolding — it changes no
outcome, edits no existing artifact, and exits 0 on findings); and it is **host-only** —
a verdict names PRs, issue titles and the reason a human gave, so it lives under the
git-ignored `runs/` directory with everything else that names the work, and is never
committed. It exists to be read back: it is the field any future audit of the run corpus
joins on, and the reason that corpus would not be blind.

**Reading the corpus is aggregation, never an agent** (change-log row `run-audit`). The
question the idea inbox parked — is the gap in *collecting* evidence or in *reading* it,
and does reading need an LLM — was settled the way the entry itself prescribed: by reading
the corpus once, by hand, before building anything. That pass (2026-08-04: 134 run
directories, 103 task records) surfaced every repeated pattern that mattered — a batch of
tasks going `partial` because each failed its *siblings'* frozen tests, an
infrastructure-killed task hand-retried three times in five minutes, a window of runs whose
recorded model was missing entirely, and a rate-limit pause counter that has never once
fired across the whole corpus — and none of it took judgment to find. It took the fields
being joined. The hand pass also made the case for freezing the tool that replaces it: its
first draft read a `concerns` key that is really named `specConcerns` and reported a
channel "never used" that has in fact been used 43 times — non-empty, well-formed, and
false, the exact shape of STATUS defect 8. A throwaway script gets that wrong silently; a
frozen suite with a fixture whose expected answer differs from what the misread would
produce cannot. So the audit is
`scripts/audit-runs.js`: a deterministic, host-only, self-contained reader of the
structured run artifacts (`run.json`, `status.json`, `verify.json`, `verdict.json`) that
prints one report and changes nothing. It is **never a gate** (exit 0 whatever it finds —
hard rule 5's shape applied to scaffolding) and holds **no LLM** (hard rule 7 does not
reach outside the run, so here it is a choice, made because a measurement that cannot
hallucinate is the entire value). It joins the verdict record above, which makes "done,
green, merged" and "done, green, rejected" different rows — the blind spot this section
opens with is the first thing the audit can see. It writes nothing at all: the report goes
to stdout, and the human redirects it if they want a copy (change-log row `repo-73k`). That
report names targets, PR URLs and issue ids, so any copy kept is **host-only** output under
the git-ignored `runs/` like everything
else that names the work; only generic findings leave it, promoted by a human into
`docs/IDEAS.md`, `docs/STATUS.md`, a memory note, or a planning session. The LLM reader
both inbox entries contemplated stays unbuilt, and this section is the recorded reason: if
a future pattern genuinely resists deterministic joining, that is a new design decision to
argue here, not a fallback to reach for.

## 6. Environment and Constraints

- **First target: a single developer workstation** (Windows 11, Docker Desktop). Other
  environments — a machine whose repos live on a network share, or one already running a
  different container workflow — are a later port (see Phasing); nothing in V1 may
  hard-require one, but nothing is built for one yet either.
- **Host prerequisites:** Docker Desktop, Git Bash, Node, the forge CLI for each target's
  remote — `gh` authenticated to GitHub, or `glab` authenticated to the GitLab host —
  `bd` (the runner is the sole Beads writer and runs it host-side — 4.12; until
  it's installed, scripts fall back to running `bd` in the base image), and the Claude
  Code CLI with `CLAUDE_CODE_OAUTH_TOKEN` available on the host — the host itself makes
  the minimal rate-limit probe calls (4.7).
- **Review happens as pull requests on the project's forge — GitHub or GitLab.** Projects
  fed through the pipeline must have a remote on one of the two. `forge` in the run config
  (`"github"`, the default, or `"gitlab"`) picks the host-side CLI that opens the review
  request: `gh pr create` or `glab mr create` (`runner/publish.js`). It is declared, never
  inferred from the remote URL, because a self-hosted GitLab can live at any hostname.
  Everything else is plain git with the host's credentials — clone, push, and the Beads
  sync ref — and the container never talks to either forge, so the choice changes nothing
  inside the sealed boundary. A merge request is a pull request for every purpose in this
  document; "PR" below means either. (An environment with no PR host — repos on a network
  share, say — would still need a local-branch review mode. Out of scope for V1.)
- **Docker runs from Git Bash on the reference host**, not WSL (known issue: that machine's
  WSL distro has no Docker Desktop integration). The runner must not assume WSL either way.
- **Auth:** `CLAUDE_CODE_OAUTH_TOKEN` is passed to containers as an environment variable
  at `docker run` — never baked into an image layer. Headless `claude -p` honors it;
  interactive `claude` does not (known issue) — the pipeline is headless-only anyway.
  **In endpoint mode (4.8) the one credential is the endpoint's key instead.** It lives in
  the same git-ignored `.env.pipeline` as `PIPELINE_ENDPOINT_KEY`; the runner places its
  value in the launch environment under the name Claude Code reads (`ANTHROPIC_API_KEY`)
  and passes it to the container by name only, exactly as the token is passed. The
  subscription token is then neither required nor passed — still exactly one credential —
  and a missing key refuses the run by name before any Beads call. The key's value appears
  in no launch argument and no log line (change-log row `model-endpoint`).
- **Runner implementation: Node.js.** Decision, for cross-platform reasons: `node` is
  the same command on Windows and Linux (no `python` vs `python3` split), handles JSON
  natively for Beads/Claude output, and can enforce wall-clock timeouts with timers +
  `docker kill` without relying on a platform `timeout` command. Plain JavaScript, no
  framework.
- **Image strategy: shared base + thin per-project layer.** The base image (Node, git,
  the Claude Code CLI, `bd` — **no pipeline scaffolding**; the entrypoint and verifier
  are mounted at runtime per 4.10) is maintained in this repo; each target project gets
  a thin hand-written Dockerfile (`FROM` the base, plus its `pipeline.config.json`
  dependencies — see 3.4 for the drift cross-check). Versions of the base OS, Node, and
  the CLI are pinned in the base Dockerfile.

## 7. Phasing

**V1 — the implementation loop** (this project's first autonomous run):
1. Beads set up in the target repo; issue template per 3.1.
2. `PLANNING.md` playbook (see 3.2, "V1 deliverable").
3. Base image + per-project layer, allowlist network + proxy sidecar, pre-run egress check.
4. Runner: config, ready-queue loop, host-side clone + bind-mount per task, timeouts,
   rate-limit pause/resume, push-always/PR-per-table, per-run logs.
5. Entrypoint + verifier scaffolding per sections 4.3–4.4 and the 4.11 contract.
6. Run report generator.

V1 is proven by a scripted end-to-end pass against a **dedicated fixture repository on
GitHub** (created as part of this work): one task that succeeds, one that bails, one that
tampers — ending with the expected PR, WIP branches, and report, with zero interactive
input. **Determinism comes from the 4.3 agent-command seam:** the bail and tamper scenarios
substitute scripted stubs for the coding agent (a stub that never satisfies the tests; a
stub that edits a frozen test file), so the E2E pass does not depend on model behavior or
burn the usage window; the success scenario may run either a stub or the real model.

**Shadow-mode trial:** V1 then runs on tasks from an existing private project the user
would have done anyway; after each run the output is graded against the user's own
judgment. This calibrates the verification gates before the
pipeline gets real responsibility — and its failure notes become the requirements list for
the V2 critics.

**V2 — the spec pipeline:** the design-doc session scaffolding, doc-level critics, dry-run
decomposition, sized per-spec critic panels, and the coverage check — packaged as a
`/spec` slash command sitting beside the planning playbook, informed by shadow-trial
data. Includes the specialist registry and slots 1–2 of 3.5 (domain critics and domain
test authors); run-time advisors (slot 3) only if the trial proves something resists
determinism.

**V2 — the concurrency knob (opt-in parallelism):** a per-run concurrency setting in
`run.config.json` — default **1**, sensible maximum 2–3. Shape decided now so the
implementer inherits the why:
- **One runner juggling N containers, never N runners** — the sole-Beads-writer rule
  (4.10) and claim-based double-pick prevention survive only inside a single process.
  That is a statement about *one project's* queue: several runners, one per project, are
  a different thing and are already supported (change-log row `repo-jur`), because each
  has its own queue, network and proxy.
- **Rate-limit pauses go global**: one task's usage-limit exit parks the *run* rather
  than one task (every task shares the subscription window) — one shared wait and one
  run-level cycle cap, not N uncoordinated ones. **Park means "admit no new work", never
  "kill what is running"**, which is the resolution of the ambiguity this bullet's
  original wording carried: killing a live container discards agent work that may be
  minutes from finishing and spends wall-clock budget for nothing, and a container whose
  window is genuinely closed hits the limit and exits 20 by itself, joining the same
  wait. So the park holds *new launches* while the window is closed, and the parked
  workspaces relaunch when the shared wait ends. Per-task pause mechanics (4.7) are
  reused unchanged, and so is the per-task relaunch count the manifest reports.
- **Sequential stays the strategy for long unattended runs.** Sequential maximizes *completed* work
  per budget: if the window dies mid-run, finished PRs exist. Parallel spreads the same
  budget across all started tasks — faster when the batch fits the window, but budget
  exhaustion leaves everything half-done and nothing reviewable until the next window.
  The knob exists for **daytime batches of small tasks** ("these three by lunch"),
  where elapsed time matters and the batch is expected to fit; it also competes with
  the user's own interactive subscription use, another reason it is opt-in.
- Planning-time caution: don't queue overlapping-file tasks in the same parallel batch —
  both will pass their own tests and then conflict at merge.
Built only after the shadow trial proves the sequential loop.

**Both halves are built.** The scheduling half (change-log row `repo-teq`, 2026-07-31):
`concurrency` in `run.config.json`, default 1 and capped at 3 — or at 8 when the run
config names a model endpoint (4.8; change-log row `endpoint-concurrency`), where no
subscription window is being drawn on — over a bounded worker pool
in `runner/run.js` that returns results in ready-queue order. 4.12 carries what it decided
that this section did not state. The park half (change-log row `repo-i9y`, 2026-07-31):
`createPauseGate` in `runner/pause.js`, built once per run in `main()` and shared by every
task — one wait, one run-level cycle cap, admission checked before the claim so a refused
task leaves its issue `open`. See 4.7 for the full contract.

**V3 — the second-environment port:** running under a host's existing container workflow,
repos on a network share, and a local-branch review mode for hosts with no PR service.
Machine specifics stay in an untracked local note, never in the repo.

## 8. Out of Scope (agreed)

- Parallel task execution **as a default or in V1** — sequential is fine; resilience
  matters more than throughput. An opt-in, small-N concurrency knob is a decided V2
  item (see §7), built only after the shadow trial.
- An LLM orchestrator, nested orchestrators, or a leader agent inside containers.
  Orchestrator intelligence (re-planning, cross-task learning) waits until the dumb loop
  has proven itself.
- Autonomous planning or autonomous spec changes during a run — ever.
- Opening the container network beyond its one route: the enumerated Anthropic endpoints,
  or — replacing them for the whole run, never alongside them — the single model endpoint
  the run config names (4.8).
- Cost accounting. There is no spend ceiling by design (see 4.6–4.7); real cost tracking
  is a possible V2+ addition if the pipeline ever moves to metered API billing.
- Any host environment other than the reference workstation, until V3.

## 9. Assumptions (approved with this doc)

- ~~One pipeline instance runs at a time on one machine~~; no multi-machine coordination.
  **Amended (change-log row `repo-jur`):** one runner process *per project* may run at a
  time on one machine, several of them at once — the network and the proxy sidecar are per
  project (4.8), and each project's queue is its own Beads database inside its own repo, so
  nothing is shared between them but the subscription window. Two runners against the *same*
  project remains excluded: that would put two writers on one queue (4.10). **No longer an
  assumption (change-log row `repo-os9`):** that exclusion is enforced rather than trusted —
  a run takes a lock on its target repo before any other gate and a second run against the
  same repo is refused by name (4.12). What is still assumed is that all of them are on one
  machine: the lock lives in this repo's `runs/` directory, so it coordinates processes on
  the host and nothing beyond it.
- Target projects are git repos with a GitHub or GitLab remote (§6); their test framework choices are
  recorded in `pipeline.config.json` at planning time.
- Beads (`bd`) is adopted as the work database from day one, even though V1 barely
  exercises it — it keeps the door open to richer orchestration later. Its native
  status vocabulary is assumed to include (or representably map to) open, in-progress,
  blocked, and closed, with ready = open + unblocked + dependencies satisfied.
- Run capacity is whatever the Claude subscription allows; runs may span multiple usage
  windows, finishing later rather than doing less.
- Headless `claude -p` reports usage-limit errors distinguishably from other failures, and
  honors standard proxy environment variables. (If either proves false at implementation
  time, that's a doc amendment, not a workaround.)
- `bd remember` / `bd prime` provide keyed project memory in the same per-repo database
  (verified against bd 1.1.0 in the base image). Memory state lives with the canonical
  Beads home (the host working copy — 4.12) and, like the rest of the database, is not
  pushed anywhere in V1.

## 10. Open Questions

None currently — both review rounds' questions were resolved into decisions on 2026-07-25
(see Change Log). Details explicitly delegated to implementation tasks, within the rules
this doc sets: the exact Beads field mapping (within the 3.1 round-trip rule); the specific
proxy sidecar software and the empirical completion of the endpoint enumeration (within the
4.8 policy); and pure naming/layout details with no cross-component reach — config key
spellings, timestamp and trace-ID formats, report and Dockerfile file names, fixture-repo
name, probe host choices. Anything touching **two or more separately-built components** is
decided in this doc (the 4.11 table, `status.schema.json`, `verify.schema.json`,
`run.schema.json`, the 4.10 input contract incl. the `/pipeline` mount and
`PIPELINE_AGENT_CMD`, the 3.4 config schema) — that is the dividing line.

## 11. Readiness Bar

This doc is ready to drive development when a review round (critic review + dry-run
decomposition) produces **no blocker findings and no decision requiring the user** — every
remaining finding must be implementer-level, with an obvious default inside rules this doc
already sets. Critics asymptote toward zero but rarely reach it; demanding literal silence
buys diminishing returns, so "no blockers, nothing for the user" is the bar, not "dry."
(Adopted after three rounds converged ~20 → ~7 → 4 findings; the same rule applies to the
V2 spec pipeline's own doc reviews.)

A dry-run decomposition must still succeed in full: every V1 task with a fillable
"Done means" list and a `design-ref`. Gaps found by either check are fixed here first;
development starts only after.

## 12. Change Log

Every amendment to this document gets a row, appended at the bottom (chronological
ascending). A row is identified by the **Ref** column — a stable kebab-case *slug*, never a
version number. For a row produced by a pipeline task the ref **is** that task's issue id
(`repo-dhp`, `repo-52m`): the host assigns it, so it is unique by construction and no agent
invents its own identity. For a row produced by an interactive session the ref is a short
descriptive kebab-case name (`default-branch`, `readiness-bar`). Refs are unique across the
whole log, and `scripts/test-changelog.sh` enforces that.

Version numbers were the previous scheme and could not survive parallel work: agents fork
from a base where a number is free, each numbers its own row, and two rows arrive claiming
the same version — which happened twice, once repaired at merge and recorded in the
`repo-qyd` row. Citations elsewhere in the repo use the pinned form — the literal phrase
change-log row followed by the slug in backticks, e.g. change-log row `repo-52m` — so a
script can tell a citation from ordinary hyphenated prose.

Version tokens that appear *inside* a row's prose are history and stay: they record what
was true when the row was written. Deliberately out of scope of this convention, and still
carrying version numbers: the citations in `runner/memory.js`, `pipeline/verify.js`,
`scripts/test-verifier.sh` and `scripts/test-base-image.sh`, and this document's own header
version (`Status: READY v1.0`). The *document* still has a version; its *rows* no longer do.

| Date | Ref | What changed | Why |
| ---- | --- | ------------ | --- |
| 2026-07-25 | initial-draft | Initial draft, merging v3 handoff + spec-layer design session | — |
| 2026-07-25 | review-round-1 | resolved first review round — host-side clone + bind-mount transport; push-always/PR-on-success; 3-attempt cap (dropped "same error" rule); exit-code + status-file contract; host as sole Beads writer; rate-limit pause mechanics; **no cost ceiling** (user decision: subscription window is the cap; pause and resume across windows); `pipeline.config.json` (verify command + deps); PLANNING.md as V1 planning deliverable; freeze = fork-point diff; branch naming; report location/ordering; allowlist policy wording; base+layer image strategy; permissions-bypass posture; runner config/log locations; regression suite as evidence not gate; fixture-repo E2E for V1 | Critic review + dry-run decomposition round 1 found 2 contradictions and ~20 undecided points |
| 2026-07-25 | review-round-2 | resolved second review round — unified outcome taxonomy table (exit codes ↔ report statuses ↔ Beads transitions ↔ push/PR, incl. "stuck"/"tampered"/timeout); blocked-status loop termination; partial gets a flagged PR; rate-limit resume reuses workspace so the attempt counter and active-time budget carry over; container input contract (issue file mount, `ISSUE_ID`, prompt composition, `.run/` git-exclude); `verifyCommand` invocation convention; optional `regressionCommand`; dependencies manifest schema + hand-written thin Dockerfile with drift cross-check; agent-command env seam for deterministic E2E stubs; branch-collision run suffix, never force-push; clone from remote; canonical Beads home + host probe location; `status.schema.json` ownership; docs-phase failure non-fatal; priority-then-FIFO ordering; scrutiny order incl. tampered; delegation dividing line stated in §10 | Round 2: no contradictions, but ~7 cross-component contracts still undecided |
| 2026-07-25 | review-round-3 | resolved third review round — `verify.schema.json` pinned (owner: verifier task); `PIPELINE_AGENT_CMD` named, added to the 4.10 input list and as `run.config.json`'s `agentCommand` override; scaffolding delivered as a runner-supplied read-only `/pipeline` mount (base image scaffolding-free); per-run manifest `run.json` + `run.schema.json` as the report's outcome source (Beads collapses failure flavors to blocked); tamper diff widened to all of `tests/acceptance/`; runner owns network/sidecar lifecycle + stale in-progress recovery at run start | Round 3: findings narrowed to 4 convergent cross-component contract gaps + 3 minors |
| 2026-07-25 | readiness-bar | readiness bar changed from "critics come up dry" to the pragmatic rule (no blockers, no user-level decision, remainder implementer-level); status flipped to READY under that rule | User decision after 3-round convergence showed critics asymptote but never fully silence |
| 2026-07-25 | bd-host-prereq | added `bd` to §6 host prerequisites (found during T2 — §4.12 already required host-side `bd`) | Build-time drift fix via the change protocol |
| 2026-07-25 | verifier-fork-point | verifier reads `pipeline.config.json` from the fork-point commit, and tamper scope extends to the config's new optional `frozenPaths` (§3.4, §4.4) | Found during T7: worktree config or a repo helper script invoked by `verifyCommand` were agent-editable — a failing task could be made to "pass" |
| 2026-07-25 | default-branch | `defaultBranch` in `pipeline.config.json` (§3.4) — task branches, the freeze baseline, and PR targets all follow the project's integration branch instead of assuming `main` | Shadow-trial finding: the first real project uses `master`; the pipeline hardcoded `main` in three separately-built components |
| 2026-07-25 | domain-specialists | added §3.5 domain specialists — three slots (planning critic / test author / run-time advisor), specialists are never gates, registry + per-task selection + schema'd output, escalation ladder toward determinism; V2 phasing | User goal: pluggable domain agents (physics, aesthetics). Shape decided now because the advisor slot spans three separately-built components and the frozen schemas would otherwise need a breaking change |
| 2026-07-25 | memory-in-beads | added §3.6 memory — Beads is the memory store as well as the task queue (`bd remember`/`bd prime`, verified against bd 1.1.0 in the base image; no second database); knowledge hierarchy with repo files canonical for anything a container needs; container agents propose memories via a `memoryNotes` status-file field and read them via a runner-exported read-only `.run/memory.md`; host runner stays the sole Beads writer; promotion ladder from memory notes into repo files; plumbing ships with the shadow trial, not the V1 E2E pass. Touched §4.10 (input contract + sole-writer rule), §4.11 (status file), §9 (bd assumption) | User decision after the memory-design discussion: follow the upstream Beads convention (one database, memory beside tasks) with the pipeline's stricter access rule layered on top, instead of inventing a second store |
| 2026-07-25 | planning-realign | `PLANNING.md` brought in line with v1.2/v1.0.2 — freeze step, pre-run checklist, and spec-change section now say integration branch (`defaultBranch`) instead of hardcoded `main`, freeze scope mentions `frozenPaths`, and the prerequisites list the full `pipeline.config.json` schema | Drift fix via the change protocol: the playbook still described the pre-v1.2 contract and would have frozen the shadow-trial project's tests against the wrong branch |
| 2026-07-25 | onboarding-checklist | added `ONBOARDING.md` — the once-per-project checklist (git/GitHub + `defaultBranch`, `.gitattributes`, `tests/acceptance/`, `pipeline.config.json`, thin Dockerfile + image build, `bd init`, `CLAUDE.md` rewrite with the container section replacing any other container-workflow guidance, hooks removed, vendored docs, `run.config.<project>.json`, sanity pass). `PLANNING.md` prerequisites now point at it | Onboarding the first shadow-trial project took an evening of hand-work and one outright breakage (`master` vs `main`); the checklist makes it a repeatable step. Convention decided here: pipeline projects drop format hooks (they fight the closed network) and their `CLAUDE.md` must describe the pipeline container, not whatever container workflow the host normally uses |
| 2026-07-25 | dogfood-onboarding | this repository onboarded as its own target (§1 amended — dogfooding sanctioned). Full ONBOARDING.md checklist applied: `pipeline.config.json` (Docker-free `verifyCommand`, empty dependencies), `tests/acceptance/`, thin Dockerfile + `pipeline-multiagentpipelines:local`, `bd init` (prefix `repo`), container section in `CLAUDE.md`, `run.config.multiagentpipelines.json`. Constraint recorded: acceptance tests for self-tasks may not use Docker; `bd init`'s SessionStart hook removed (no host `bd`; pipeline projects carry no hooks) | User decision: the pipeline's own backlog (e.g. the §3.6 memory plumbing) becomes shadow-trial material — real tasks, graded each morning |
| 2026-07-25 | onboarding-cross-ref | §3.4 now names onboarding and points at `ONBOARDING.md` (config is written at onboarding, not "during planning" — wording predated the checklist); ONBOARDING.md gained the from-zero project path and the post-onboarding lifecycle | Doc navigation fix: DESIGN.md's body never referenced onboarding, so a reader of this doc alone could not find the setup path |
| 2026-07-25 | audience-senior-devs | audience widened to senior developers (§3.3) — developers may inspect drafted tests before freeze (optional; prose criteria remain the gate for everyone); difficulty labels join the approval pass; priority/dependency order made explicitly the user's decision. PLANNING.md steps 1, 5, 6 updated to match. No change to run-time autonomy or budgets (subscription window stays the natural limit — §4.6–4.7 unchanged) | User decision: the pipeline is now a tool for senior software devs, not only its original non-programmer owner — high-level decisions belong to the humans, proposals to Claude |
| 2026-07-25 | parallelism-v2 | parallelism moved from out-of-scope to a decided V2 item (§7) — opt-in per-run concurrency knob, default 1, max 2–3; one runner juggling N containers (sole-writer preserved); global park/resume on rate limits; sequential remains the overnight default. §8 bullet narrowed to "as a default or in V1" | User decision after weighing it: parallel compresses elapsed time for daytime batches that fit the window, but budget exhaustion mid-run leaves everything half-done — sequential maximizes completed work per budget, so it stays the default |
| 2026-07-25 | attempt-cap-config | the verify-attempt cap is tunable per run — `maxAttempts` in `run.config.json` (validated positive whole number), forwarded as `PIPELINE_MAX_ATTEMPTS`; the entrypoint falls back to 3 on unset/invalid. §3.5/4.3/4.6/4.7/4.10/4.12 and the 4.11 table reworded from the hardcoded 3 to "the attempt cap (default 3)". Implemented in the same change (config.js, container.js, entrypoint.sh) with two new entrypoint checks (cap=2 honored; invalid value falls back to 3) | User request: tune how many failed attempts feed forward before a task bails; default unchanged at 3 |
| 2026-07-26 | repo-qyd | the §3.5 registry is built (`repo-qyd`) — `advisors/README.md` pins the charter format (`## Lens` / `## Checks` / `## Output`, one JSON fence matching the `advisories` item shape in `status.schema.json`) and `ambiguity.md` / `testability.md` / `scope.md` staff the slot-1 critic panel; `PLANNING.md` step 2 now names the charter to paste per difficulty label. Markdown only — no code reads `advisors/`, no phase changed, so V2's `/spec` skill still owns dispatch. (Renumbered from the PR's v1.7 at merge: the attempt-cap amendment claimed v1.7 on `main` while this task ran) | Dogfood queue task. The critic panel was described in three places and existed in none, so every planning session re-improvised the prompts; the shadow-01 self-nesting lesson had nowhere durable to live |
| 2026-07-26 | repo-eyn | §3.6 In-channel built (`repo-eyn`, container side `repo-zdm`) — export moved to "at workspace prep" and pinned non-fatal: a `bd` failure logs, writes `(no memories recorded)`, and the run continues, so memory can never cost a task. Row added at merge review: the task's PR amended §3.6 wording without logging it | Change-protocol backfill — every DESIGN.md amendment gets a row, including ones made by the pipeline's own agents |
| 2026-07-26 | repo-52m | §4.3 gains the contract-artifact extraction rule and §4.11 names the resolved model id in the status file (`repo-52m`) — both agent phases request `--output-format json` when the entrypoint owns the invocation, and `pipeline/envelope.js` reads the last log line that parses to a JSON object with a string `result` (summary + `modelUsage`'s first key). Recorded as design, not comment: the rule is *structural on purpose* (no list of known CLI warnings to maintain), the docs phase keeps stderr out of the file its summary comes from because that text becomes the PR body (§4.5), and the workspace trust flags are seeded before the first call so the noise is removed at source | The v1.2 model-pinning feature had never actually recorded a resolved id — a CLI warning line broke the whole-file `JSON.parse` — and the same line led every PR body. A defect that silently disabled a shipped contract belongs in the constitution so the next reader knows the extraction rule is load-bearing |
| 2026-07-26 | repo-4gp | §3.6 Out-channel built (`repo-4gp`) — `memory.fileMemoryNotes()` files each proposed note as `bd remember <text> --key <issue-id>-note-<n>`, called once per task from `run.js` after the pause/relaunch loop. Two rules recorded in §3.6 that the design had not stated: filing is gated to the terminal, trusted outcomes (`done|partial|failed|stuck` — never `tampered`, never `paused`), and the host re-enforces the schema bounds (first 20 notes, 500 chars each) on the agent-written file. §3.6's promotion rule now names the `memory notes: <count>` attempt-log line that makes filing visible at review | Dogfood queue task. The gate and the re-enforced bounds are design-level decisions — who may seed project memory, and how far the host trusts a file an agent wrote — so they belong in the constitution, not only in the code comments |
| 2026-07-26 | pause-cycle-cap | §4.7 states that the pause loop is bounded per task, via `maxPauseCycles` in `run.config.json` (validated positive whole number, default 96). The bound is a per-*task* cycle count carried across relaunches, not a per-wait one: `run.js` hands `waitForWindow` the cycles already spent, and `runner/config.js` exposes the cap that was previously hardcoded and unreachable | Found by re-running `scripts/test-runner-queue.sh` after the V1 merges. The stop condition existed but could never fire — the wait was re-entered fresh on every pause, resetting its counter — so a container reporting an already-elapsed reset time relaunched on a 5-second cycle forever, unbounded, because paused time is deliberately excluded from the wall-clock budget. Making the cap configurable is part of the fix: it was untestable while hardcoded, which is why the gap survived |
| 2026-07-26 | spec-concern-channel | §3.7 declares the spec-concern channel — `specConcerns` in the status file (optional, max 5 entries, 1000 chars each), `status.js concern` as the writer, host surfacing in the attempt log / manifest / report / PR body, and evidence-only per §3.5: a concern can never change an outcome, an exit code, a Beads transition, or whether a branch is published. Declared before either half is built, so no container invents a cross-component contract | Warranted by §3.3 (drift flows upward) and by shadow-01, where the agent diagnosed a broken gate correctly, had no channel to report it, and contorted correct code until the gate went green. The scope critic caught that the field appeared nowhere in this doc; §3.6 declared `memoryNotes` before `repo-zdm` built it, and this follows that precedent |
| 2026-07-26 | repo-wxh | §4.3's resolved-model rule is corrected (`repo-wxh`) — the id is *selected* from `modelUsage` by an ordered deterministic rule (pinned-alias match on key or `canonicalModel` → sole key → greatest `outputTokens`, missing/non-numeric as 0, ties by name ascending → null), not read as the first key. `PIPELINE_MODEL` is passed through to `envelope.js flatten` (`${PIPELINE_MODEL:-}`, guarded because `set -u` is on and an unpinned run leaves it unset), and the flatten call's `2>/dev/null` is removed so an alias that matches nothing surfaces in the run log | v1.8.3 codified the first-key rule as a deliberate decision; it was wrong. The CLI lists a cheap internal helper model ahead of the pinned model that did the work, so run 2026-07-26T16-47-15-326Z recorded `claude-haiku-4-5-20251001` for both tasks while `claude-opus-5` did 7897 of the 7912 output tokens. The pin was honoured throughout — only the record lied, in the status file, the manifest, the PR footer and the report. Amending the sentence with the code keeps the constitution from contradicting the implementation |
| 2026-07-26 | repo-1cy | §3.7's container-side half built (`repo-1cy`) — `specConcerns` in `status.schema.json` (optional, `maxItems` 5, `maxLength` 1000) and in `schemas/examples/status.valid.json`, `pipeline/status.js concern` as the writer, and prompt text in both entrypoint phases telling the agent the channel exists *and* that it cannot change the outcome. §4.11's status-file enumeration now names `specConcerns` beside `memoryNotes`, and the container section of `CLAUDE.md` plus `ONBOARDING.md`'s copy-in block carry the guidance. Host-side surfacing remains unbuilt | §4.11 listed every other status-file field but not this one, so a reader of the contract section alone would not have known the field existed. The prompt literals are asserted against the *generated* prompt files rather than `entrypoint.sh`, because a shell comment satisfies the source but leaves the agent never actually told |
| 2026-07-26 | repo-dhp | §3.6's out-channel gate is named — `memory.shouldFileMemory(status)` is the single statement of which outcomes may seed project memory, exported from `runner/memory.js` and called by `run.js`, replacing an inline array literal in the runner; it fails closed on any status the runner does not recognise. No rule changed, only where it lives | `repo-dhp`. The gate was a design decision (recorded v1.8.2) living as a literal buried in a control-flow branch, where no test could reach it without a container; beside the channel it guards it became testable for the first time, in `tests/unit/memory.test.js`. Logged even though it is small — the v1.8.1 lesson is that every §3.6 amendment gets a row |
| 2026-07-26 | repo-006 | §12 change-log rows are identified by a stable kebab-case slug in a new `Ref` column (`| Date | Ref | What changed | Why |`) instead of a version number: a pipeline task's row takes its issue id, an interactive row a short descriptive name. All 26 existing rows keep their date and their "why" verbatim and gain a ref; version tokens inside prose are left as history. Citations in the living docs move to the pinned form (the phrase change-log row plus a backticked slug), and `scripts/test-changelog.sh` / `tests/unit/changelog.test.js` — a Docker-free suite the sweep discovers by glob — enforce the shape, the slug syntax, uniqueness and the no-leading-version rule, reading `CHANGELOG_FILE` when set so the negative cases are exercisable | `repo-006`. Merging three PRs on 2026-07-26, two claimed the same version because each forked from a base where that number was free — a collision that recurs on every batch run touching this doc, and that the `repo-qyd` row already records happening once before. Numbers assigned by parallel agents cannot be unique by construction; an id the host assigns can be, so identity moves to where it is already unique instead of being renumbered by hand at each merge |
| 2026-07-26 | epics-group-never-run | §3.1 admits Beads epics as a **grouping** device and §4.12 filters them out of the run: an epic holds a title and a design-ref, never acceptance criteria, frozen tests, a container run or a PR, and the runner skips ready-queue entries whose `issue_type` is `epic` and drains the rest. The 1:1 rule is untouched — one spec is still one issue, one run, one PR. Who calls something an epic stays a planning-time human decision (§3.3), like priority and the difficulty label; the system only *recognises* the type deterministically. Declared before the filter is implemented, the §3.7 sequencing | Asked during review: can one spec create several beads? No — but Beads offers hierarchy the pipeline was silently ignoring, and ignoring it is unsafe. Verified against bd 1.1.0 in a throwaway database: `bd ready` returns the epic itself ranked among its children, and closing every child leaves the parent open and ready — so an unfiltered runner would clone a workspace for a spec with no criteria, and would do it again on every subsequent run |
| 2026-07-26 | repo-4l8 | §3.1/§4.12's epic filter is built (`repo-4l8`) — `queue.readyQueue()` drops ready entries whose `issue_type` is `epic`, keeps every other type including one that is absent, null or empty (fail-open: failing closed on a missing field would drain nothing at all against an older `bd`), preserves the priority-then-FIFO order of the survivors, and returns the skipped entries beside them. The queue-summary log line moves out of `run.js` into an exported `queue.queueSummary(issues, skipped)`, which appends a skipped-by-type clause and a running-non-task clause after the historic `ready queue: <n> task(s) — ` prefix. No rule changed — the filter is exactly what change-log row `epics-group-never-run` declared | `repo-4l8`. Declared-then-built, the §3.7 sequencing. The line-builder is extracted for the same reason `shouldFileMemory` was (change-log row `repo-dhp`): `run.js` reaches that line only after `loadToken` and the Docker preflight, so no Docker-free test could execute it where it sat, and the skip it announces is the whole point of a filter that removes work silently |
| 2026-07-27 | publish-sanitize | the repository is decoupled from its author's private environment. §6 states a *reference host* rather than "the reference workstation", and §7's V3 is a generic second-environment port rather than one named container workflow; §3.6's machine-specific row points at an untracked local note instead of a named harness file; the predecessor-document line and the `/<setup plugin>:*` skill references are dropped from §3.4 and from `ONBOARDING.md`/`PLANNING.md`, which now describe the checklists as the tooling they are. Per-project runner configs (`run.config.<project>.json`) join `.env.pipeline` as git-ignored host-only files, with `run.config.example.json` the only committed template; `scripts/e2e.sh` and `scripts/test-fixture.sh` fail with a copy-this-file message when theirs is absent. Superseded planning snapshots are deleted and the suites that cited them by path now cite the backlog task number alone | The repo is public. Two kinds of content made that awkward: things a reader cannot use (a private plugin's skills, an absolute import path to one machine's disk) and things a reader should not see (a private fixture repo's URL, another private project's task ids, one workstation's directory layout). Neither was load-bearing — the checklists in this repo were always the source of truth the skills followed, and the runner has always read its target from a config file. Recorded because §6's environment claims and §3.6's knowledge-hierarchy table are design statements, not prose: a later port needs to know the Windows specifics are a *reference*, not a requirement |
| 2026-07-27 | publish-sanitize-followup | publication hygiene becomes deterministic scaffolding instead of a hand pass. New Docker-free suite `scripts/test-sanitize.sh` with `tests/unit/sanitize.test.js` reads every tracked file as bytes — never skipping one for being binary — and fails on absolute user-home paths, absolute paths outside the standard toolchain, real email addresses and credential-shaped strings, with placeholder segments (`path/to`, a literal ellipsis, angle-bracket slots, a generic scratch root) allowed so the rule stays specific enough to leave on. Private *names* live in `.sanitize-denylist`, git-ignored with `.sanitize-denylist.example` committed as the template, because committing the list of things that must not be mentioned would publish exactly what it protects; absent, the generic checks still run and the suite prints a NOTE. `docs/pipeline-map.html`'s Crews worked example is generalised — all three lessons kept, the project name and its identifying specifics dropped. `tests/acceptance/repo-006/test.js` is amended after close: two E5 fingerprints re-taken from the sanitized §12 text, and the row count widened from an exact 27 to at least 27 | The `publish-sanitize` pass missed a private project name in a frozen acceptance test, and so did the first automated sweep that went looking for it: that file carries a literal NUL byte, so git classifies it binary and `git grep` skips it by default. A boundary that eyes have now failed twice — this repo documents the *machinery*, never the *work done with it* — is exactly the kind of rule §7's no-LLM-in-the-scaffolding principle says to make mechanical. Amending a closed task's frozen test is legal here and nowhere else: §3.1's freeze binds a task during its run so the thing being judged cannot edit its judge, and `repo-006` merged long ago; the widened assertion was the spent half of E5 (it proved that task added exactly one row), while the ordered fingerprint check carrying E5's stated meaning — no pre-existing row was lost — is untouched |
| 2026-07-28 | bd-npm-shim | `runner/bd.js` resolves host `bd` through the npm shim instead of giving up on it. `spawnSync('bd')` can execute neither Windows shim npm writes — the extensionless `/bin/sh` script returns ENOENT, the `.cmd` batch file EINVAL — so `haveHostBd()` answered "no host bd" forever and every runner Beads call took the Docker fallback, one container per invocation. The probe now falls back to reading the shim, extracting its `.js` entry point (`shimTarget`, exported and pinned by `scripts/test-bd-shim.sh`), and running it with `process.execPath`, verifying by execution rather than by shape. A shell was rejected as the fix: `bd` carries agent-authored text — attempt notes, memories, spec concerns (§3.6, §3.7) — and `cmd.exe` would mangle any quote or metacharacter in it | Found by the sweep of 2026-07-28: four runner suites were killed at 900s after `bd` was reinstalled as an npm shim that morning. Each drives its own `docker run … bd` against a fixture repo, and the runner's fallback opened a *second* container on the same embedded Dolt database; the two deadlocked with no timeout on either side. Nothing errored — the fallback is fail-safe, so a silent degradation of every Beads call presented as four unrelated hangs. The new suite asserts the differential that was the bug (wherever the shell resolves `bd`, the runner must too), never a flat "host bd exists", which would fail on a machine where the Docker fallback is the supported path |
| 2026-07-29 | push-syncs-beads | `scripts/install-hooks.sh` now installs a `pre-push` block as well, running `bd dolt push` so the issue database leaves the machine with the code. Unlike the `post-merge` auto-pull it **fails** the push when the database does not go; `BD_SKIP_AUTO_PUSH=1 git push` is the single-command override. Task workspaces are unaffected — they are plain clones with no `core.hooksPath`, so publishing a task branch is never gated on the issue database | bd's own `pre-push` hook runs, prints nothing and exits 0 having pushed no database, verified by running it and watching `refs/dolt/data` on the remote not move. So `git push` shipped code while the queue stayed local: the same silent drift the auto-pull block exists to fix, in the other direction, and the second time a hook that was present and healthy-looking did nothing. Failing is right here where it was wrong for `post-merge` — that hook runs after the merge has happened, so refusing would report a fait accompli, while pre-push runs before anything has left the machine, making a blocked push free and the only way code and issues cannot arrive separately |
| 2026-07-29 | agent-hooks-untracked | agent hooks are host-only and it is now enforced. The `hooks` entry moves from `.claude/settings.json` to the git-ignored `.claude/settings.local.json`, `.codex/hooks.json` is untracked and git-ignored while staying on disk, and a new Docker-free suite `scripts/test-agent-hooks.sh` / `tests/unit/agent-hooks.test.js` fails on any tracked file under `.claude/hooks/` or `.codex/hooks/`, any tracked `hooks.json`, or any tracked `settings*.json` carrying a `hooks` property. `AGENT_HOOKS_FIXTURE_DIR` re-aims it so the negative cases are exercisable; `ONBOARDING.md`'s "remove hooks" step now says move rather than delete, and warns that it recurs | The `dogfood-onboarding` row records this hook being removed at onboarding. It came back: `bd` rewrites `.claude/settings.json` when it re-initialises, so the `bd prime` SessionStart entry returned in a later commit and shipped into every task workspace for weeks — a hook calling `bd` inside a container that has neither `bd` nor a network. The general lesson, and the reason this became scaffolding rather than a firmer checklist line: **a one-time removal of something a tool regenerates is not a fix**, it is a countdown. The exemption for `.claude/settings.local.json` is that git ignores it, not that it is spelled `.local`, so the checker still flags it if it is ever committed |
| 2026-07-29 | adoption-assessment | `ONBOARDING.md` gains **stage 0**, a read-only readiness assessment run before the checklist when the target is a codebase that predates this way of working (skipped for a fresh scaffold). Five dimensions — verifiability, coupling versus the one-issue-one-PR fork model of §4.2, closed-network fitness, knowledge legibility, git/host readiness — resolving to one of three verdicts and a beachhead recommendation, with the concrete commands in `docs/readiness-probes.md` so the checklist itself stays short. The verdict is written to the *target* repo, never this one. It is advisory and cannot refuse a repo, in the spirit of hard rule 5. Step 5 also gains the reason its position is load-bearing: Beads takes its sync remote from git at `bd init` time, so initializing before the remote exists yields a queue that cannot sync between machines, silently and permanently | Adopting a pre-agentic codebase is mostly judgment the checklist does not carry, because it assumes a repo someone just scaffolded — and on old code the question is never whether the repo can be *configured* as a target but whether it can be **verified**, since an unverifiable one produces uninterpretable runs rather than failing runs. First built as a slash-command wrapper in this repo; that was wrong twice over — it duplicated the harness plugin's `pipeline-onboard`, and it put the judgment in a wrapper when every wrapper already reads this file top to bottom. Putting it in the checklist means all entry points inherit it and none can drift, which is the rule §12's own header states about wrappers. The distinction it exists to defend: onboarding is repo-wide and has no partial form, so what gets staged for an old codebase is the *task queue*, never the onboarding |
| 2026-07-30 | repo-jur | the task network and the proxy sidecar are **per project**, so several runner processes — one per project, each still a sequential loop over its own queue — can be in flight at once. `scripts/pipeline-net.sh` and `scripts/egress-check.sh` read `PIPELINE_NET` / `PIPELINE_PROXY` / `PIPELINE_PROXY_PORT` from the environment (the idiom `BASE_IMG` already used), each falling back to today's `pipeline-net` / `pipeline-proxy` / `3128` when unset, which is what keeps the dozen Docker suites that hard-code those names green. `runner/preflight.js` grows `networkUp(repoRoot, cfg, log, traceId)` / `networkDown(repoRoot, cfg)` / `egressCheck(repoRoot, cfg)`, the single seam that hands those three variables down; `networkUp` names the network and the sidecar in `run.log`. `run.config.json`'s `network` / `proxyName` lose their DEFAULTS entries and are instead derived from the project segment of the config file's own name, sanitised to one lower-case DNS label (a lossy sanitisation is pinned with an 8-hex digest of the original, so two project names that reduce to the same label still differ); a bare `run.config.json` keeps the historical pair, and `run.config.example.json` no longer pins either. §4.8 and §4.12 amended, and §9's "one pipeline instance runs at a time on one machine" with it — one runner *per project*, several at once, is what that now means. A fifth Docker-free suite, `scripts/test-network-names.sh` / `tests/unit/network-names.test.js`, keeps the runner half covered once the frozen acceptance directory stops being re-run; the scripts' own defaults stay covered by the Docker suites that run them for real, since a fake `docker` on PATH that failed to intercept would either drive the live daemon or report every check as a genuine failure. The proxy *image* tag `pipeline-proxy:local` stays shared, and the allowlist is untouched (hard rule 6: names move, policy does not) | Both names were constants in two scripts, so the `network`/`proxyName` fields already in every config reached the task container and nothing else. Starting a second run ran an unconditional `docker rm -f pipeline-proxy` — destroying the first run's only route to Anthropic — and finishing either run removed the network and sidecar for both. Neither failure announced itself: the surviving run just lost its plumbing and its agent began failing in ways that read as the model's fault. A shared *default* is the same bug one step back, which is why derivation replaced the DEFAULTS entries rather than backing them up, and why it is a pure function of the file name — a pid- or clock-derived name passes every uniqueness check and then orphans the network, because teardown computes a different name than setup did. Not the intra-run parallelism of §7 (change-log row `parallelism-v2`), which stays out of scope |
| 2026-07-30 | idea-inbox | §3.2 gains an **idea inbox** upstream of the spec pipeline: every repo — this one and every onboarded target — carries a `docs/IDEAS.md` holding parked "a design might be wanted here someday" notes, with **Promoted** and **Dropped** tables recording what left and why. It has no gate, no owner and no obligations; nothing is built from an entry directly, and an idea that graduates leaves through step 1 like anything else, so §3.1's `design-ref` rule still catches a skipped decision. `PLANNING.md` gains step 0 (read the inbox for candidates, move graduates to Promoted, move declines to Dropped with the reason) and `ONBOARDING.md` §2 the checklist line that creates one. Inboxes are **per repo, never central** | The three levels in §3.1 each demand a formed thought, and forming one costs an interview or a planning session — paid at the moment the idea occurs, which is the moment there is least appetite for it. The failure this prevents is a *misfiled* idea rather than a lost one: the only cheap home that existed was a Beads issue, and an issue is a commitment that appears in `bd ready` — the queue the runner drains unattended — so the inbox would have been able to start a container. Per-repo is forced rather than preferred (change-log row `publish-sanitize`): this repo is public and documents the machinery, never the work done with it, so a target project's ideas cannot be filed here without leaking the name the boundary protects |
| 2026-07-30 | spec-panel-below-line | §3.2 gains **"Below the panel"** — five moves that take spec-quality work off the critic panel and put it where it is mechanical or upstream, after the first full panel run on a real backlog returned `concerns` on every spec in the batch. **Built here**, all playbook text: (2) the `trivial` no-critics exemption is **deleted** — the label decides critic depth, never existence, so `trivial` and `medium` both take one testability pass; (4) every critic `details[]` finding carries a **disposition** (accepted / rejected-with-reason / deferred) into the planning draft; (5) step 1 **splits in two** — intent drafted in session, the "Done means" list drafted in fresh context after reading the code the criteria touch. **Declared here, built after** in this order: (1) a freeze gate running each frozen test against the fork-point commit and requiring **red**, distinguishing an assertion failure from a load error and exempting explicitly-labelled **guard** criteria whose count is reported in the approval pass; (3a) a check that no criterion names a path in the target's `frozenPaths`; (3b) a check that no criterion cites a configuration key the target does not define, which needs a new `pipeline.config.json` field and comes last. Critics keep fresh context with no caching between them; batching two closely-related specs is allowed with its cost stated. `scripts/test-planning-playbook.sh` gains a `PLAYBOOK_FILE` seam and an anti-regression grep asserting the deleted exemption stays deleted | The panel catching every spec is not a triumph, it is a measurement of how much work sits above the line that could be below it — §3.5's escalation ladder pointed at the panel itself. The `trivial` exemption was **self-referential**: the label is chosen by the drafter before any review, and the critic whose charter checks whether the label fits is the scope critic, exactly the one the label skips. The fork-point gate is the "assert the artifact is right, not merely present" rule turned on specs rather than on artifacts — a criterion green against unmodified `main` passes a correct implementation, a broken one and an empty diff alike — and it needs the load-error carve-out because a suite that cannot execute reports genuine-looking failures, which this repo has already shipped once. Guards are labelled rather than banned because a pure refactor's only honest criteria *are* guards. Move 5 is the one aimed at the cause instead of the filter: every strong finding in that run came from a critic doing archaeology in the implementation, so the critics were not smarter than the drafter, they were unprimed and reading the code |
| 2026-07-30 | spec-lint-frozen-paths | §3.2's move 3(a) is built: `scripts/spec-lint.js` reports any draft-spec line naming a path in the target's `frozenPaths`, with `file:line`, the path matched and why it matters. It reads `pipeline.config.json` from the working tree (planning time has no fork point to read from, and nothing here judges a run), takes `--repo <target>` or an explicit `--frozen a,b`, and exits `0` clean / `1` findings / `2` could not run — the third code distinct so a typo'd path cannot read as a passing lint. **The acceptance directory is deliberately excluded** even when a config lists it: `pipeline/verify.js` freezes `['tests/acceptance/', ...frozenPaths]`, but planning legitimately writes tests into the first half, so including it would fire on every spec ever drafted. `tests/unit/spec-lint.test.js` pins that exclusion against the verifier's own literal so the two cannot drift, and exercises each rule from both sides — the tamper-order fixture that must fire, and near-misses (`run-regression.sh.bak`, `my-tools/run-regression.sh`, `.shim`, a line quoting the config) that must not. `scripts/test-spec-lint.sh` adds the CLI contract on top: the three exit codes, and that the report names the path, the line and the reason. `PLANNING.md` step 2 becomes "run the mechanical checks, then the critics", and findings take a disposition exactly like a critic's rather than gating | Two drafts in the first real panel run ordered the agent to edit a script in `frozenPaths`, which ends the task `tampered` on every attempt before any test result exists — a whole run wasted on a defect a grep finds for free, which is what "below the panel" means. The near-miss half of the suite is the load-bearing half: a lint that also fires on `tests/acceptance/` fires on every spec, and a check that cries wolf is switched off within a week, so the cases that must **not** match are what keep it alive. Verified against the real draft that recorded the original failure — it matched both frozen scripts and exited 1. Reporting rather than gating is deliberate: the same line can name a frozen path to forbid touching it, which is legal, so a human dispositions it — mechanical detection, human judgment, which is the split §3.5's ladder is arguing for |
| 2026-07-30 | freeze-gate-red | §3.2's move 1 is built: `scripts/freeze-gate.js` runs the target's `verifyCommand` against a spec's new acceptance tests before the approval pass and requires **red**. The state it measures needs no reconstruction — tests are committed to the integration branch at freeze and a task branch forks from there, so the fork point is exactly "tests present, implementation absent", which is the planning-time working tree. **Red is not one state**, so the gate takes a second observation rather than trusting an exit code: it runs the same command against a **control** — `tests/acceptance/_control/`, one trivially-passing test committed per project at onboarding, overridable with `--control` — and reads the pair. Real red + control green is genuine red (exit 0); real green is a spec bug (exit 1); real red + control red means the command fails even on a test known to pass, so its exit carries no signal about these tests and the verdict is **indeterminate** (exit 2), never a pass. **The control is a passing test and not an empty directory, and that correction is the load-bearing one**: the first implementation probed with an empty directory to avoid needing a per-project fixture, and a good runner *should* fail on "no test files found" — silently passing on zero tests is the vacuous success this gate exists to prevent — so the empty probe fails on exactly the well-built runners the gate most needs, answering `indeterminate` for every one of them. This repo's own `tools/run-acceptance.sh` does it, which is how it was caught, on the first run against a real verify command rather than a stub. Where no control fixture exists the gate falls back to the empty probe and **says so in the report**, and its indeterminate message names the fixture to add rather than blaming a harness that is fine. **Guards** — criteria asserting existing behaviour still holds — stay legal, are labelled `[guard]` in the spec, and their count is printed for the approval pass. `PLANNING.md` step 4 becomes "Coverage check, then prove the tests can fail", stating all three verdicts; `scripts/test-freeze-gate.sh` / `tests/unit/freeze-gate.test.js` cover the decision table from every side with the verify command stubbed through `FREEZE_GATE_CMD` | Criteria satisfied by an empty diff were the largest category the first real panel run found — one was a tautology that would have passed a correct implementation, a broken one and a submission that never ran the code under test. A test that cannot fail is not a weak test, it is not a test, and whether it can fail is a fact a script can establish rather than a judgment a critic has to make. The control run is the part that keeps it from becoming superstition: a suite that cannot load exits non-zero exactly like a genuine assertion failure, and this repo has already shipped a suite that could not execute its own stub and reported every check as a real failure. Without a second observation the gate would bless precisely that. Reporting indeterminate is the honest third answer — an "it cannot tell" that refuses to round toward the convenient verdict is the difference between scaffolding and a rubber stamp. The empty-directory control was corrected before this row was written rather than after, and the correction is worth recording because the reasoning that produced the bug is attractive: avoiding a per-project fixture looked like portability, and was actually a probe whose failure rate rises with the quality of the runner it is aimed at. The tell was running it once against a real `verifyCommand` instead of only the stub, which is the same lesson as the fixture that passes against the bug — a check exercised only where it was designed to work has not been checked |
| 2026-07-31 | repo-os9 | a run takes a **lock on its target repo** and a second run against the same project is refused by name. `runner/lock.js` exports `acquire(repoRoot, targetRepoPath, runId)` and `release(repoRoot, targetRepoPath)`; the lock file lives under this repo's git-ignored `runs/` directory, beside the sweep lock `scripts/test-all.sh` already takes. `runner/preflight.js` acquires it as its **first** gate, ahead of the Docker probe, and releases it on every one of its own later failures; `runner/run.js` skips its network teardown when the refusal was the lock (nothing of ours was ever created) and registers the release against process exit at the moment the lock becomes ours, so the queue-read abort, an unexpected throw and the normal end all leave the project free. Project identity is the **canonicalised** repo path — trailing separator, Windows separator flip and case folded, symlinks resolved where they resolve — because configs write `targetRepoPath` with forward slashes while `path.join` produces backslashes, and one repo under two spellings is the very mistake the lock exists to catch. A holder that is **gone is taken over**, and the takeover names the run it displaced in `run.log` and in what `acquire` returns. §4.12 amended with all of it, and §9's "two runners against the same project remains excluded" with it — enforced now, not assumed | Per-project plumbing (change-log row `repo-jur`) made different projects independent and did nothing about starting one project twice, which is then the remaining way to corrupt a run and the easy mistake to make, because the second run looks like it starts normally: both runners read the ready queue, both can claim the same issue, both push a branch for it, and §4.10's sole-writer rule assumes one writer. First-and-not-merely-early is the load-bearing ordering — every later gate probes Docker or writes to Beads, and a refusal arriving after the stale-issue sweep has already reset another live run's in-progress issues has not refused anything useful; it is also what makes a refusal free of cleanup and the whole thing testable without Docker. Deciding a holder is dead takes more than a pid: `process.kill(pid, 0)` reports a recycled or foreign pid as alive and EPERM counts as alive, so a pid-only record refuses to take over after a reboot — the block-forever the takeover exists to prevent — which is why the record carries the process start time where the OS exposes one plus the host uptime counter, which only resets at boot. Where a platform can prove neither, a pid recycled inside one boot reads as still held: a spurious refusal is visible and recoverable, a spurious takeover puts two runners on one queue. Release is deliberately not registered inside `acquire`, since a crashed run must leave its lock for the next run to seize, and it removes only a record that says it is ours — a refused run freeing the lock it was just refused by would hand the project to the third run to ask |
| 2026-07-31 | repo-sls | §4.1 extends the runner's timeout mandate to the tools it shells out to itself: **every runner `bd` call is bounded**, via a single `spawnOptions(cfg)` builder exported from `runner/bd.js` that every `spawnSync` in the module is constructed from — the `PIPELINE_BD_CMD` seam, the host-`bd` path, the Docker fallback, and both host-`bd` probes in `hostBdSpec`, since a probe that hangs parks a run exactly as a call that hangs does. The bound is `spawnSync`'s native `timeout` with `killSignal: 'SIGKILL'` (a bound a wedged process can decline to honour is not a bound), read from `bdTimeoutMs` in `run.config.json` — §4.12, default 60000, validated by `loadConfig` as a positive whole number in the existing field-naming error shape, and present in `run.config.example.json`. A call that exceeds it surfaces as status 124 with stderr naming the bound and the field that set it, so `bdJson` returns `ok:false` with that message and is never confusable with a successful empty query, and no caller's behaviour changes: ready-queue failure still aborts the run, claim failure still skips the issue, export failure still fails the task, and finish / note / stale-recovery / memory-filing failures are still logged with the run continuing. §4.10 additionally records that `bd()` stays **synchronous** — that is now a stated invariant, not an accident of the implementation | Observed twice on 2026-07-28: `bd` emitted its complete JSON output and then never exited, and concurrent access to one embedded Dolt database blocked indefinitely. Four sweep suites were killed at 900s by `scripts/test-all.sh`; a real run has no such backstop and would park until a human noticed. The exposure is worst after the container exits, where the `bd remember` / finish pair runs: a hang there strands finished work with the issue still `in_progress` and the outcome unwritten. It ships **before** §7's worker pool (change-log row `parallelism-v2`, issue `repo-teq`) because `spawnSync` blocks the event loop — one hung `bd` call would stall every concurrent task rather than one — and because the load that produced the original hang was concurrent access to a single embedded database, which is exactly what parallelism increases. Keeping the bound synchronous is the same reasoning read the other way: an async rewrite would silently remove the serialisation the sole-writer rule rests on, at exactly the moment tasks start running concurrently. The knob is a config field and not a `PIPELINE_*` variable because that namespace is reserved for test seams — the planning session's first draft demoted it to an environment variable to keep two tasks in one batch, and the scope critic named that as batching convenience bending the configuration contract (`docs/STATUS.md`, the 2026-07-31 parallelism session) |
| 2026-07-31 | repo-zje | the sweep **reclaims only what it created, after every suite**. `scripts/test-all.sh` keeps no removal path of its own: it delegates to a new `scripts/sweep-reclaim.js`, whose `reclaimTargets(before, after)` is a pure decision — a resource is reclaimable only if it was absent from the listing taken before the suite AND matches the pipeline allowlist (`pipeline-base:local` / `pipeline-proxy:local` ancestry, the exact name `pipeline-proxy`, a `task-` prefix anchored at position 0, the `pipeline-net` network), containers before networks. It runs after every suite, gated on nothing; the summary note names what went, by identity, instead of the fixed string it used to print to the console; and no baseline means no removal, since a listing that failed is not evidence that nothing was there. Every docker call in the sweep path, the `docker info` and `docker image inspect` prechecks included, goes through one `${SWEEP_DOCKER:-docker}` seam, which makes the whole of it drivable with no daemon: new Docker-free suite `scripts/test-sweep-hygiene.sh` over `tests/unit/sweep-hygiene.test.js` copies the real sweep into a temp root and runs it against a recording stand-in. The three runner suites that cleaned up with `docker ps -aq --filter name=task- | xargs -r docker rm -f` now snapshot at their top and reclaim against it in their trap, and `test-egress.sh` / `test-egress-check.sh` move their teardown into an `EXIT` trap. §4.12 amended with the ownership rule | The cleanup block was wrong in four compounding ways: gated on `pipeline-net` still existing, so a suite leaking containers but no network got none of it; the stray-container pass gated AGAIN on the suite having timed out, so a suite that exited 1 having orphaned containers was not cleaned at all; filtered on `ancestor=pipeline-base:local`, which cannot match `pipeline-proxy:local` — the one container the sweep itself indirectly creates; and noted a fixed string, so removals were echoed to a console nobody re-reads and never reached the summary table. Worse was live and in the other direction: `--filter name=task-` is a **substring** match, so three suites were force-removing any container on the host whose name merely contains `task-` (`my-task-runner`), and the reference host runs unrelated long-lived containers. A harness that deletes a developer's work to tidy up is worse than one that leaves debris, which is why ownership is a snapshot diff intersected with an allowlist rather than a name filter, and why the guards that matter are negative — `test-all.sh` must contain no removal path, no suite may use an unanchored name filter — so they cannot be satisfied by code that never runs. The stand-in is safe where a PATH stub for `pipeline-net.sh` was rejected (change-log row `repo-jur`): `down` removes the network and proxy by name unconditionally, so a miss would delete the real ones, whereas a missed seam here yields an empty diff and removes nothing |
| 2026-07-31 | repo-teq | **one runner works N tasks of one project at once**, opt-in. `concurrency` in `run.config.json` — default 1, validated as a whole number from 1 to a literal 3 in the existing field-naming error shape, exported from `runner/config.js` as `MAX_CONCURRENCY`, and present in `run.config.example.json` at its default. `runner/run.js` exports `drainQueue(issues, taskFn, concurrency)`: N fixed workers pulling from one shared cursor, each writing into its own index, so the resolved array is index-aligned with the ready queue rather than with completion order; the per-task body moves out of the loop into `runOneTask(cfg, issue, log, token)` and `main()` is guarded behind `require.main === module`, which is what makes any of it reachable from a Docker-free test. The `PIPELINE_EXEC_STUB` branch of `executeTask` becomes asynchronous (`spawn`, not `spawnSync`), keeping its `bash <stub>` invocation, its four environment variables and its 124 -> `killed` mapping. The manifest gains a top-level `concurrency` holding the **configured** setting, admitted by `schemas/run.schema.json` as optional (the root is `additionalProperties:false`, and `scripts/test-report.sh` validates a fixture manifest that predates the field). New Docker-free suite `scripts/test-concurrency.sh` over `tests/unit/concurrency.test.js`, the eighth. §4.12 amended with the four things §7 left unstated — the pool, ready-queue result ordering, the exported scheduler, and the deliberate synchrony of clone and publish — and §7 marked half-built | The scheduling half of change-log row `parallelism-v2`, measured before it was built: `docs/parallelism-findings-2026-07-31.md` clocked 2.75x on three evenly-matched tasks and 1.28x on a batch whose slowest task was 3.6x its sibling, which is why the default stays 1 and the ceiling is small — a batch is bounded by its slowest task, not by how many it holds, and the knob is for daytime batches, not for long unattended runs where budget exhaustion mid-batch leaves everything half-done. Deliberately not included: the rate-limit park stays per task (`repo-i9y`), so at depth > 1 N parked tasks each run their own pause loop against one shared window — wasteful, not corrupting, and unreachable at the default, which is what makes shipping the pool first safe. `workspace.prepare()` and `publish()` stay synchronous and serialise the workers for a few seconds each: a rounding error against container times in tens of minutes, where making them async would widen this into four more runner files, and the one visible consequence — a kill timer firing late while a peer clones — is accepted here rather than discovered later. The restructure had every reason to move `fileMemoryNotes`, `queueSummary`, `shouldFileMemory` and the literal `exitCode !== 20`, which four frozen acceptance suites and one Docker suite assert against `run.js` source; this repo declares no `regressionCommand` and nothing re-runs a frozen directory, so a guard criterion that was green before the change carries them |
| 2026-07-31 | repo-i9y | **the rate-limit park becomes run-level**, which is §7's remaining half. `runner/pause.js` exports `createPauseGate(cfg, log, opts)`; `runner/run.js` builds exactly one gate in `main()` and passes it to every `runOneTask(cfg, issue, log, token, gate)`, and `waitForWindow` is no longer called from `run.js` at all. The gate owns **one shared wait** — the first exit 20 of the run opens it on that task's reported reset time, and a later reporter arriving while it is in flight *joins* it (the join decision is made synchronously on entry, before any await, so N containers hitting the limit in one tick find one wait between them) and never extends it; if the window is still closed when the wait ends, the relaunched tasks exit 20 again and open a fresh one. It owns **one run-level cycle counter**: `waitForWindow`'s `spentCycles`/`maxPauses` are handed in from the gate rather than from a per-task local, the count is read from the result's `pauses` and from nowhere else — a `{resumed:false, reason}` carries no count, so it leaves the counter exactly as it was rather than making it `NaN` or resetting it to zero — and `pause.js`'s duplicate hard-coded 96 now defers to `config.js`'s `DEFAULTS`. `gate.admit()` has exactly three states (pass straight through, hold behind the shared wait, refuse once exhausted), is consulted **before** `claim()`, and never opens a wait of its own. **Park means admit no new work, never kill what is running**, and §7's bullet is amended to say so. §4.7 amended: the bound is per run, the two populations a fired cap produces are stated, and the per-task relaunch count the manifest reports stays per task. New Docker-free suite `scripts/test-pause-gate.sh` over `tests/unit/pause-gate.test.js`, the ninth; `schemas/run.schema.json` needed no edit, since its outcome enum already admits `paused` | A usage limit is a property of the **subscription window**, not of a task, and change-log row `repo-teq` had just made N tasks run at once — so N parked tasks each ran their own pause loop, each with its own cap, against one shared window: N uncoordinated *sleeps* (nothing is probed on the reset-time path) and a cap that N tasks could collectively blow through N times over. The three things §7 left open are resolved here rather than left to the implementation. **Killing live containers was the reading to reject**: it discards agent work that may be minutes from finishing and spends wall-clock budget for nothing, while a container whose window is genuinely closed exits 20 by itself and joins the same wait — so the park holds new launches only. **The refused population needed a decision of its own**: `admit()` sits before `claim()` so a task the cap refuses never touches Beads and its issue stays `open` for the next run, but it still resolves a synthesized `{issueId, outcome:'paused'}` row, because `main()`'s `.filter(Boolean)` would otherwise erase it from `run.json` entirely — a silent hole in the record of an unattended overnight run, which is the failure mode this project keeps finding in artifacts that are non-empty and wrong. The reconnaissance that shaped the frozen tests is worth keeping: `waitForWindow`'s failure branch carries **no** count and `run.js` was papering over that with `waited.pauses || waitCycles`; two different quantities were both called `pauses` (wait cycles in `pause.js`, relaunches in `run.js`, and the manifest reports the latter); and `pause.js`'s comment named stop conditions — deadline exceeded, operator stop — that do not exist. Three runner Docker suites grep log strings out of `run.js` and `pause.js` by name, `scripts/test-runner-pause.sh:136` greps the literal `exitCode !== 20` out of `run.js` **specifically**, and this repo declares no `regressionCommand`, so those strings are held by a guard criterion rather than by anything that re-runs |
| 2026-07-31 | repo-0ay | the sweep summary **counts assertions in both of this repo's vocabularies**. `scripts/test-all.sh` delegates its per-suite count to a new `scripts/sweep-assertions.js`, whose `countAssertions(logText)` is a pure decision over a log body (the `sweep-reclaim.js` precedent: the sweep renders, it does not decide) returning the count, the vocabulary counted, and whether any countable line was found at all. It counts **passes, not attempts** — 7 `ok - ` beside 2 `FAIL - ` reports 7, because `^PASS` counted passes and moving the semantics would silently move every existing suite's number — and the column is renamed `ASSERTS` → `PASSED` with a legend under the table naming both vocabularies, since an unlabelled number is how a column comes to measure something nobody meant. A log carrying **both** vocabularies reports one honest total and never their sum: the larger of the two counts wins, which is the inner checker's where a wrapper summarises it, and which can never render a number below what the old counter produced. A log with **no** countable assertion line renders `?` rather than `0`. New Docker-free suite `scripts/test-sweep-assertions.sh` over `tests/unit/sweep-assertions.test.js` — the tenth — plants logs, drives a copy of the real sweep over stub suites, and pins that the RESULT column and the exit code are untouched, including with the helper absent, where the pre-existing grep still answers. §4.12 amended | The `ASSERTS` column is the only per-suite signal in the summary a human reads, and its actual job is to make coverage quietly disappearing visible. It counted `^PASS[[:space:]]` only, while the Node checkers under `tests/` announce a passing assertion as `ok - <label>`, so a suite in that vocabulary reported the count of its **wrapper's** summary lines: `test-network-names` read 2 against 34 real checks, `test-sweep-hygiene` 3 on the 2026-07-31 sweep. One of those could have fallen from 34 checks to 3 and the number would not have moved. That is the shape of every silent-degradation defect recorded here — a value that is present, well-formed and wrong (§3.6, `docs/STATUS.md` defects 2, 5, 7, 8) — and it was filed in `docs/IDEAS.md` on 2026-07-30 rather than fixed alongside change-log row `repo-zje`, because which vocabulary should win is a decision and bundling it would have put a coverage-reporting change inside a hygiene task. Only the pass side was ever affected: both vocabularies begin a failure line with `FAIL` and whitespace, so the "printed FAIL but exited 0" net already saw both, which is why this could be a pure counting change with no verdict in reach of it |
| 2026-08-01 | spec-concern-surfacing | §3.7's **host side ships**, completing the channel `repo-1cy` built the container half of. `runner/run.js` carries `specConcerns` from the status file onto the manifest row, `schemas/run.schema.json` declares the field with the same bounds as `status.schema.json` (5 × 1000; the manifest is `additionalProperties: false`, so the contract had to admit the field before anything could carry it), `runner/report.js` renders a `⚠ Spec concern(s) raised (n)` block and `runner/publish.js` an identically-worded PR-body section — both **above the change summary**, both quoting every entry verbatim, and both stating that the outcome was unaffected. `runner/queue.js`'s `attemptNotes` adds a count line so the Beads issue points at the report. Ordering is deliberately untouched: `scrutinyKey` never reads the field, and `scripts/test-report.sh` asserts that a first-try `done` carrying two concerns still sorts last | The channel was declared 2026-07-26 and half-built, and the gap was not theoretical for long: the first real concern any run has raised reached the status file and stopped there. The report said nothing, the PR body said nothing, the issue said nothing; it was found only by reading `status.json` by hand. Placement is the whole point rather than a detail: a concern cannot change an outcome, so it rides on whatever the task scored, and `done` sorts LAST — that first concern sat at the bottom of a one-task report under a heading reading DONE. Rendering it above the summary is what makes the channel do the thing §3.3 opened it for. Its content argued the same case twice over: the frozen test required one member name to be answerable both as a method and as a property, which the target language cannot do from a single class, and the agent measured that the method-only reading made the value hang the engine when iterated rather than erroring — so that spec would have timed the runner out instead of reporting red. A freeze-gate hazard in the same family as the load-error carve-out, and unactionable to anyone who never saw it |
| 2026-08-04 | trace-ledger | the **spec-to-code traceability convention** and its report ship, promoted from the `docs/IDEAS.md` 2026-08-04 entry. The convention: a ticked spec checkbox carries the id of the issue that ticked it, as a trailing parenthesised ref — `- [x] the thing shipped (repo-abc)` — written at the moment the edge exists, by whoever ticks the box, so no tool ever has to infer a link after the fact. `scripts/trace.js` reads only two sources — checkbox lines in markdown, issue ids already present in commit messages — and prints three lists: ticked boxes no issue witnesses, refs naming an id git has never seen, and merged work no box records. It is a report, never a gate: exit 0 whatever it finds, because drift is planning evidence, not a verdict (the shape hard rules 5 and 7 demand of scaffolding). Its `backfill` mode recovers missing refs deterministically — `git log -L` finds the commit that introduced the tick, so a later prose edit on the same line cannot be blamed for it — and refuses to guess when the ticking commit names no issue. Docker-free suite `scripts/test-trace.sh` / `tests/unit/trace.test.js` drives the real CLI against throwaway git repositories (CRLF fixtures, since the reference host is CRLF and containers see LF). PLANNING.md step 0 gains the reconciliation read against the target. | six inbox entries were one disease — the map and the territory drift, in both directions — and every drift check was re-deriving, by reading, a link that existed for one moment at merge time and was recorded nowhere. Recording the edge when it is created makes reconciliation mechanical with zero inference; an LLM guessing edges would be non-empty, well-formed and wrong (§3.6). |
| 2026-08-04 | review-verdict | §5 gains the **review verdict record**, promoted from the `docs/IDEAS.md` 2026-08-04 entry: the review ritual ends with `node scripts/verdict.js record <issue-id> <merged\|rejected> "<why>"` per PR, writing a `verdict.json` into the task's directory under the run that produced the PR, and `verdict.js pending` lists PR-bearing tasks still lacking one. Deterministic scaffolding, evidence never a gate, host-only under the git-ignored `runs/` — declared here at planning time; the implementing task adds its own row when it ships | the run record's most valuable field is the one the pipeline does not own: shadow-01 said `done`, green, one attempt, and the human rejected it, and nothing recorded that verdict. Both agent-shaped inbox entries (the run-corpus audit and the session reviewer) independently concluded the missing piece is a cheap capture step, not a reviewing agent — the verdict exists for one moment at review time, and anything that tries to recover it later is inferring what could simply have been written down (the same reasoning as change-log row `trace-ledger`, applied to the review phase) |
| 2026-08-04 | repo-1ie | the **review verdict recorder ships**, the implementing half of change-log row `review-verdict`. `scripts/verdict.js record <issue-id> <merged\|rejected> "<why>" [--run <runId>]` writes `runs/<runId>/tasks/<issue-id>/verdict.json` — `issueId`, `runId`, `verdict`, `reason`, `recordedAt`, and `prUrl` only when the task row carries a truthy one — and `verdict.js pending` lists every PR-bearing task still lacking one, newest run first. Four decisions are pinned because each has a plausible wrong answer: the run is chosen by `run.json`'s `startedAt` (never runId sort — three naming shapes exist and sort wrong against each other — and never directory mtime, which a copy rewrites), a run whose manifest carries no parseable `startedAt` sorts oldest and is never chosen over a dated one, the default runs root is resolved from the script's own location rather than the cwd (which is why the file is self-contained: node built-ins only, no requires of anything else in the repo), and everything malformed under the runs root — a plain file, a directory with no `run.json`, a `run.json` that does not parse — is skipped silently rather than crashing the report. `record` validates before it writes, so a refusal leaves the tree byte-identical; it creates or overwrites exactly one file and edits no existing artifact; `pending` exits 0 whatever it finds. Docker-free suite `scripts/test-verdict.sh` / `tests/unit/verdict.test.js` (the twelfth), which drives the real CLI against throwaway runs roots under the OS temp dir | the declaring row named the capture step; what it could not settle in advance is which run a verdict belongs to, and every cheap answer is wrong on the real tree. The recorder is deliberately the smallest thing that ends the review ritual with a written fact: it spawns no process, reads no Beads, and has no opinion — hard rule 5's shape applied to scaffolding, so that the field the corpus will one day join on exists without anything in the loop having gained a new way to fail. The suite is what keeps it that way: it checks structurally that the file requires only built-ins and no `child_process`, because self-containment and the no-`bd` rule decay silently the first time someone reaches for a shared helper, and neither shows up in any behavioural test |
| 2026-08-04 | run-audit | §5 gains the **run-history audit**, promoted from the `docs/IDEAS.md` audit-the-corpus entry by doing what that entry prescribed first: a hand pass over the full corpus (134 run directories, 103 task records). The pass answered the entry's own open question — the gap is *reading*, and reading is deterministic joining, not judgment — so the audit is `scripts/audit-runs.js`: deterministic, host-only, self-contained, output under the git-ignored `runs/` only, never a gate (exit 0 on findings), no LLM. It joins `verdict.json` (change-log row `review-verdict`) so a merged and a rejected green run are different rows. Declared here at planning time; the implementing task adds its own row when it ships | the corpus pass found four repeated patterns no single-run reading had surfaced — sibling-frozen-test partials across a batch, an infra-killed task hand-retried three times in five minutes, a run window with no recorded model, and a pause counter that has never fired — and every one fell out of joining structured fields. The pass also mis-keyed `specConcerns` as `concerns` and reported a 43-use channel as never used, which is the argument for freezing the tool: an LLM reader would add hallucination risk to a measurement, and a throwaway script already produced the plausible-and-wrong number defect 8 warns about. The entry's counter-argument (aggregation, not another author) won on the evidence |
| 2026-08-05 | repo-73k | the run-history audit **ships**: `scripts/audit-runs.js` walks the runs root and prints one markdown report — the three-bucket corpus taxonomy (real run, preflight dir, other, each named with its kind, all reconciling against the raw total), preflight reasons grouped from the last ERROR line with its timestamp and tag stripped, per-target outcomes, the attempts/pauses/models tallies, repeated issueIds, partial forensics from `verify.json`, channel usage (`specConcerns`, `memoryNotes`, verdict coverage and the done-but-rejected join) and nearest-rank distributions. Three properties are frozen rather than assumed: it is a **pure reader** (a recursive content-hash snapshot of the runs root, the script directory and a dedicated empty cwd is identical afterwards), it is **never a gate** (exit 0 on any readable tree; non-zero only for a usage error), and its output is **deterministic to the byte**. `AUDIT_RUNS_DIR` re-aims the root, default `<script dir>/../runs`, never the cwd. Covered forever by `scripts/test-audit-runs.sh` over `tests/unit/audit-runs.test.js` — the thirteenth Docker-free suite | the row above declared the tool at planning time; this is the shipping half. What the frozen suite adds beyond ‘it runs’ is the discriminating fixture in each place a reader can be plausible and wrong: a decoy `concerns` array beside the real `specConcerns` (the misread that reported a 43-use channel as never used would print a different number), a sample set whose p95 differs between nearest-rank and interpolation (the interpolated figure is one no run ever produced, and float noise is what would break byte-determinism), a CRLF `run.log` that must group with its LF twin, an undated `run.json` that must sort oldest against a runId order and an mtime that both say otherwise, and structural checks that every `require` is a node built-in — the script is meant to be copied, and that property decays with nothing behavioural to see it |
| 2026-08-10 | host-setup-checklist | added `SETUP.md` — the once-per-**person, per-machine** checklist, standing to §6 as `ONBOARDING.md` stands to §3.4. Tools with the reason each is needed and the version pins that matter (`bd` matched to the image's 1.1.0, Git Bash never WSL, one Claude subscription and token **per person**, since a run spends the token-holder's own usage window and a parked run is that person's window closing); then the clone-local steps that a fresh clone does not carry — `.env.pipeline`, `scripts/install-hooks.sh`, retrieving the Beads database, the base-image build and its verification; then a proving pass (fast suites, the full sweep, `e2e.sh` marked optional for anyone who will only *use* the pipeline, since it needs a fixture repo of their own); then the pointers to `ONBOARDING.md`, the per-project config naming rule, and `.sanitize-denylist`. It carries the three checks that catch a silently-wrong setup rather than a loud one: a non-empty `bd memories`, the low-assertion-count signature of a missing token, and never sweeping while a run is live. `README.md` gains the pointer and lists `ONBOARDING.md` in its layout table, which it had never named | the project was documented for its author and for agents, and had no entry point for a second **human**: `README.md`'s quick start assumes the tools are installed and the queue is present, `ONBOARDING.md` opens after both. Every step here is one that has already cost time on the reference host — the two machine-local memories on this project are both fresh-clone failures (a clone with no Beads database, and six runner suites going red for a missing token while printing realistic assertion failures), and STATUS defect 11 is a sweep reclaiming a live run's container. Those are exactly the failures a new person cannot diagnose, because each is plausible and wrong rather than absent, and the person seeing it has no baseline for what working looks like. Kept as prose in one file rather than as a script: the install half cannot be automated across machines anyway, and a wrapper that drifts from this file is the failure the `adoption-assessment` row already records for `ONBOARDING.md`. **Supersedes and deletes the `docs/team-setup.md` draft**, which answered the same question for the same reader: two setup documents for one audience is worse than either alone, and these two disagreed on something load-bearing — the draft told a new person they could skip installing host `bd` because the runner falls back to the image's copy. It does, and `runner/bd.js` records what that costs: one container per `bd` call, deadlocks against suites driving their own containers, killed at the 900s cap, erroring nowhere because the fallback is fail-safe. It would also strand them at B4, which needs host `bd` to fetch the issue database at all — the empty-queue failure this repo has already had once. Salvaged from the draft into `SETUP.md`: the "what you're signing up for" framing of the two interactive moments, an accounts prerequisite section, clickable installer links, the `git config --global` step, the note that Docker Desktop's own WSL plumbing is fine (the Git-Bash rule is about which terminal you type in), that onboarding is Claude Code driving rather than a checklist worked by hand, and the first-week reading order. Not salvaged: the draft's claim that `e2e.sh` proves a machine ready in five minutes, which omits the fixture repo C3 requires. `C2` also drops its "allow an hour or two" for the measured figure — 32 suites green in 8:09 on 2026-08-03 — since an hour-long sweep is suites hanging, not working, and a new person cannot tell those apart without the number |
| 2026-09-22 | repo-cl9 | **two V1 safety gates ship** — an optional **required build gate** and a host **final file-scope gate** (§3.4, §4.3, §4.4, §4.5, §4.11). (1) A target may declare `buildCommand` in its fork-point config; `pipeline/verify.js` runs it after acceptance as a **second required gate, not evidence** — `build` (`pass`/`fail`/`absent`) joins `verify.json`, a `fail` forces exit 1 so a passing acceptance suite can never mask a broken production build, and the build output is fed into the next attempt's feedback. It is read from the frozen config and a frozen helper it runs is covered by the tamper diff, so a worktree edit cannot weaken it. (2) The entrypoint verifies the branch **once more after the docs phase** (`code → verify → retry → docs → re-verify → commit`): a docs-phase change to source, tests, config or a build input cannot inherit the earlier pass — a re-verify that comes back tampered (exit 11) or failed (exit 30) revokes it. (3) `runner/scope.js` is the host's final file-scope gate: with `scopePolicy: "required"` a task needs one safe, explicit `Allowed implementation files:` list and only those exact paths may change on the branch (committed, uncommitted, untracked, deleted, renamed — a missing/duplicate/unsafe list fails closed); an out-of-scope branch is the one **host outcome override** — forced to `failed`/blocked, local commits kept as evidence, offending paths named in the run report and the Beads note, and **pushed nowhere, no PR**. Legacy targets are unchanged: no `buildCommand` → `build: absent`; no `scopePolicy` → a list is still enforced when present but its absence is not an error. Schemas gain `build`/`buildOutput` (`verify.schema.json`) and `scope` plus `verification.build`/`buildEvidence` (`run.schema.json`); the PR body and run report display the build verdict and name a scope violation. Frozen suite `tests/acceptance/repo-cl9/` (`test.js`, `post-doc.js`, `scope-publish.js`); Docker-free `scripts/test-scope-gate.sh` / `tests/unit/scope.test.js` (the fourteenth) keeps the gate covered once the acceptance directory stops being re-run, and the build/docs-build scenarios are added to `verifier-checks.sh` / `entrypoint-checks.sh` | Deep End PR #62: a splash task passed V1 acceptance while its production TypeScript build was broken, and V1 then let its documentation phase commit a file outside the task's explicit allowed-file list and published the PR anyway. Both are the same shape — a gate that runs at the wrong moment or does not exist — and both are the plausible-and-wrong failure this repo keeps paying for: green, well-formed, and false. The build check is a *required* gate rather than evidence because "acceptance passed" and "the thing builds" are different questions and only the first was being asked; the re-verify exists because the docs phase runs *after* the gate that would catch it; and the scope gate is the host's, not the container's, because the whole point is that the machine decides what may leave it — a design reference naming a file is not permission to edit it, so the list is structured and explicit or the task fails closed |
| 2026-09-22 | repo-cl10 | **four reviewed gaps in the `repo-cl9` V1 gates are closed** (§3.4, §4.3, §4.4, §4.5). (1) *Mutable fork-point bypass* — `pipeline/verify.js` computed the freeze baseline as `merge-base <defaultBranch> HEAD`, but `defaultBranch` and the refs it names come from the task's own workspace, so a task could commit a weaker config, add a ref on that commit, and redirect the fork at its own weaker `pipeline.config.json`. The host now pins the trusted SHA: `runner/workspace.js`'s fork point rides into the container as `PIPELINE_FORK_POINT` (added to `runner/container.js`'s arg list and passed from `runner/run.js`), and `verify.js` reads the frozen config from the pinned SHA, falling back to the mutable computation only when the host supplied none. (2) *Late / permissive scope admission* — the file-scope list requirement was only checked *after* the agent ran, and `parseAllowedList` honoured a list anywhere in the description and silently dropped blank comma entries. `runner/scope.js` gains `admitScope`, called from `run.js` **before any container launches**, so a `required` target with a missing, malformed, duplicate or unsafe list never burns a usage window; and the list is now honoured **only inside the `Constraints` section** (a Summary or design-ref that names files is not permission), two list lines fail closed as ambiguous, and a blank entry is malformed rather than dropped. (3) *Fail-open Git detection* — `changedPaths` returned an empty set on a git error, so an un-diffable branch read as "nothing changed"; it now **throws and the gate fails closed**, and both git reads use `-z` + `core.quotePath=false` so a spaced or non-ASCII filename is reported **exactly**, never octal-escaped. (4) *Lost evidence on a scope block* — a blocked branch is now **retained locally for review** (not discarded), and `runner/report.js` no longer calls it "(not pushed — no commits)" when commits were withheld, naming the file-scope violation instead. `tests/unit/scope.test.js` gains the outside-Constraints, duplicate-line, blank-entry, git-fail-closed and exact-filename cases; frozen suite `tests/acceptance/repo-cl10/` (`verifier-fork.js`, `scope-integrity.js`, `host-gates.js`) | Independent review of the first isolated `repo-cl9` run — which passed its own frozen tests — found all four: each was green and plausible and wrong in the way this repo keeps paying for. A verifier that recomputes its own baseline from refs the judged party controls is not judging it (hard rule 2); a scope list validated only after the run wastes a window to reach a block knowable up front, and one honoured outside `Constraints` turns a design reference into edit permission (§4.5); a git error read as an empty change set is a fail-*open* gate; and a scope block that discards the branch destroys the only evidence a reviewer has, while a report that blames "no commits" for a withheld push is the plausible-and-wrong record again. Safe V1 and Deep End main are untouched — this run used only a local temporary Git remote |
| 2026-09-22 | repo-cl11 | **the two remaining approved V1 scope gaps close** (§4.5). (1) *Unreadable fork-point config read as optional* — `runner/scope.js`'s `readScopePolicy` swallowed a git-show failure or a `JSON.parse` error and returned `optional`, so a fork-point `pipeline.config.json` that could not be read or parsed silently **disabled** the file-scope gate. A new `readScopeConfig(dir, forkPoint)` reports `{ ok:false, reason }` for a config that cannot be read or parsed as a config object, and `runner/run.js` blocks the task on it **before any agent work** — the same fail-closed shape as an invalid allowed-list; `readScopePolicy` now routes through it and still reads a valid legacy config with no `scopePolicy` as `optional`, so legacy targets are unchanged. (2) *Zero-commit worktree bypass* — the final gate ran only `if (commits)`, so an out-of-scope change left **uncommitted** in the worktree after a passing agent stub sailed through: `git status` sees it though `<fork>..HEAD` does not. `run.js` now runs `checkScope` **unconditionally**; the block names the file, pushes nothing, opens no PR, and retains the local workspace for review, exactly as the committed case already did. A genuinely clean zero-commit branch still reports no changed paths and passes, keeping the existing clean zero-commit result and `regressionCommand` evidence semantics. `runner/scope.js` exports `readScopeConfig`; `tests/unit/scope.test.js` is unchanged and still green; frozen suite `tests/acceptance/repo-cl11/` (`host-final-gaps.js`) drives both edges through the real `runOneTask` | Independent review of the `repo-cl9`/`repo-cl10` V1 gates found the two remaining holes, both the same plausible-and-wrong shape this repo keeps paying for: a malformed frozen config that fails *open* is not a gate (hard rule 2 — the thing that judges the branch cannot be silently switched off by an unreadable input), and a scope check that skips the worktree when nothing was committed lets an agent smuggle an unauthorized edit past it simply by not running `git commit`. Both are green, well-formed, and false. Safe V1 and Deep End main are untouched — this run used only a local temporary Git remote |
| 2026-09-22 | repo-ccf | Task clone preparation and execution now clean up on failed setup, normal completion, and thrown errors; debug and file-scope-block retention remain explicit. The host PR verifier cleans its task and fork-point worktrees on exit, and fixture suites clear clones they retained for assertions. Focused regressions cover both paths. | Completed tasks and tests left temporary checkouts on the PC: a baseline worktree path was lost through Bash command substitution, and retained test clones had no teardown. |
| 2026-09-22 | repo-42v | V1 pipeline-first host write protection is repaired (§4.12): the pipeline-owned contract classifies protected paths; `scripts/author-acceptance.js` grants a controller-bound, short-lived lease for one issue suite to a restricted pinned-model Claude session; installed Claude and Codex bridges carry the request to policy; installation, doctor and rollback are explicit host operations. Freeze and runner preparation independently admit only a protected target whose protected paths are clean, and the runner rechecks installation before publication. Five Docker-free suites cover policy, host hooks, fresh onboarding, authoring and admission. The Codex desktop plugin-tool delivery gap remains separately tracked as `repo-2yy` and is not claimed as enforced. | The installed hook blocked legitimate V1 acceptance authoring while direct source edits were not reliably classified; adding an issue-scoped path and a host admission backstop repairs the standard pipeline workflow without a broad opt-out. |
| 2026-09-24 | repo-rmk | Retire the `repo-42v` host write hooks and their V1 admission checks, returning acceptance authoring, freeze, and task execution to the pre-guard V1 path while retaining the later Windows shell and docs-phase file-scope fixes. A targeted uninstaller backs up user settings and removes only the pipeline-owned Claude and Codex hook registrations; Beads Git hooks remain. | The host guard was an additional development safeguard, not required to run V1. Its installation check made pipeline progress depend on the very hooks that blocked the controller, and Codex desktop hook delivery was not proven. Preserve V1's frozen tests, sealed task containers, verifier, and final file-scope gate while the separate host-guard design is deferred. |
| 2026-09-24 | gitlab-forge | **Review requests can go to GitLab as well as GitHub** (§4.2, §6, §7 assumptions). A run config's new `forge` key — `"github"` (the default, so every existing config is unchanged) or `"gitlab"`, validated at load by `runner/config.js` — picks the host CLI `runner/publish.js` uses to open the review request: `gh pr create` or `glab mr create --source-branch … --target-branch … --yes`. The argv is built by a pure exported `prCommand(forge, …)`. The PR URL is now the **last http(s) URL** in the CLI's stdout (`extractPrUrl`) instead of its last line, because `glab` prints a summary before the link; and a CLI that exits 0 without printing a URL is recorded as `prError`, never as a success with an empty `prUrl`. The `PIPELINE_GH_CMD` seam serves both forges and now also receives `PR_CLI`. New Docker-free suite `scripts/test-forge.sh` / `tests/unit/forge.test.js`, including a case where the old last-line rule would record a summary line as the link. | The first project onboarded from a second machine lives on a self-hosted GitLab, and the only GitHub-specific code in the whole path was the one `gh pr create` call — clone, push and the Beads sync are plain git, and the container never touches a forge. Declared rather than inferred because a self-hosted GitLab's hostname says nothing about what it is. |
| 2026-10-08 | repo-86q | Undated UTC reset times at or before now fall back to the configured host probe interval. The entrypoint clears a previous error reset before parsing the latest message; explicit epoch timestamps retain precedence. The pause-gate suite now includes fixed-clock reset boundaries and real-entrypoint relaunch fixtures with offline stub agents. | PR 183 rolled a just-elapsed minute reset into tomorrow and could park a run for nearly 24 hours; saved status could also retain an older reset when the latest message was ambiguous. |
| 2026-10-08 | repo-34h | All five host AJV drivers prefer the Bash npx wrapper before npx.cmd, preserving absolute schema/data paths containing spaces. Validation diagnostics remain visible. The negative status example uses ajv test --invalid, whose success confirms actual schema rejection; launcher, schema and file-read errors fail the assertion. test-status-schema.sh also runs an offline launcher regression for all five drivers. | Under Git Bash, npx.cmd mangled spaced arguments and failed before AJV ran. Suppressed diagnostics looked like schema failures, and the negative example falsely passed on the same launcher failure. |
| 2026-10-08 | repo-v2x | e2e progress is copied to stdout and stderr by a bounded Node stream instead of tee through a device path. Scenario config, runner and copier failures stop the harness before outcome assertions, with distinct diagnostics. test-harness.sh exercises the actual shell scenario under captured output and planted failures. | Git Bash could not open /dev/stderr during captured e2e runs. The caller ignored the pipeline status, so correct-looking outcome text could conceal a broken harness. |
| 2026-10-08 | repo-5am | §4.8 allows PIPELINE_PROXY_IMAGE to select an owned verification tag while preserving the production default. Proxy Docker inputs are pinned to LF. e2e generates unused network, proxy and image names, passes them to isolation assertions and the runner, refuses occupied names, and removes only its generated image tag at exit. test-harness.sh uses a Docker function recorder to prove image selection, refusal and cleanup. | A worktree verification build replaced the shared proxy image tag; Windows checkout line endings also changed copied configuration bytes. Separate container and network names alone did not protect active projects from a shared image rebuild. |

| 2026-10-27 | done-earned | Host done/partial requires latest passing attempt, acceptance pass, no explicit failed/error build and commits beyond the fork; missing proof is failed/blocked. `outcomeFor` and frozen tests stay byte-identical. Task clones use ignored workspaces/ with PIPELINE_WORKSPACE_ROOT; current recovery/cleanup remains. | An exit0 and missing/empty workspace evidence must not close an issue without deliverable work. Owner selected this main-based port. |
| 2026-10-27 | pr-body-file | GitHub PR body uses an exact UTF-8 host-owned temporary file outside the untrusted clone, cleaned after publication; preserve URL/forge/launch diagnostics. GitLab behavior remains unchanged. | Large argv bodies exceed Windows command limits; writing through a container-controlled .run symlink would introduce a host write hazard. |
| 2026-10-27 | freeze-gate-buffer | Freeze and runtime acceptance/build/regression captures explicitly allow64MiB; keep actual exit statuses, frozen/build gates and bounded output tails. | A noisy correct suite must not become indeterminate or fail solely at Node's default1MiB capture ceiling. |
| 2026-11-03 | repo-xwx | **The final re-verification after the docs phase is skipped when that phase provably changed nothing** (§4.3, §4.11, §4.12) — amending `repo-cl9`, which added the re-verify unconditionally. `pipeline/entrypoint.sh` records `HEAD` and `HEAD^{tree}` straight after the commit that follows the passing verification, and skips the second `verify.js` call only when, after the docs phase, `HEAD` is unchanged, `HEAD^{tree}` is unchanged and `git status --porcelain` prints nothing; anything else re-verifies exactly as before, documentation-only edits included. The decision reads **git and nothing else** (never the docs agent's output, exit code or summary) and **fails closed** — a git call that errors or answers with nothing re-verifies. On a skip it prints `final re-verification skipped` into `container.log` and `runner/run.js` echoes one `log.info` line with the same text into the run log. The status file gains two keys, both written through `pipeline/status.js` and declared in `schemas/status.schema.json`: `finalVerification` (`skipped-unchanged` / `ran`, written on every path that reached the docs phase) and `verifiedCommit` (the passing commit on a skip; `HEAD` after a re-verification that passed on a clean tree; absent otherwise). Both keys are cleared *before* the decision, so a value the docs agent planted in the agent-writable `status.json` cannot survive a path that records none. `schemas/run.schema.json` gains two task-row fields and `runner/run.js` fills them as **evidence only**: `verifiedCommit`, carried only when the outcome is `done`/`partial`, the value is 40-hex, and it equals `git rev-parse HEAD` of the workspace; and `imageId` (`runner/container.js`'s `inspectImageId`, seam `PIPELINE_DOCKER_CMD`), read before **each** launch with the row carrying the id read before the last, recorded only when the trimmed output is exactly `sha256:<64 hex>`. `pipeline/verify.js` is untouched (hard rule 2). Frozen suite `tests/acceptance/repo-xwx/` (`entrypoint-skip.js` driving the real entrypoint and verifier under `bash` with a stub agent, `runner-facts.js` driving the real `runOneTask`, `verifier-unchanged.js` as the guard). **Accepted residual risk** (user, 2026-11-03, with no extra check): a file git *ignores*, if the docs phase creates or edits it, is not seen by the skip rule. | On five consecutive real tasks (2026-11-03) the docs phase changed no file, and the stretch from the first pass to the end of the run still cost 8, 8, 8, 12 and 17 minutes — almost all of it the second verification re-certifying a tree that had just been certified. A task whose `Allowed implementation files` list names no documentation file is told to make no edits in that phase, so "changed nothing" is the ordinary case, not the exception. The rule is deliberately the narrowest one that is still true: it skips only when there is nothing new to verify, which is why it compares trees rather than asking the agent, and why every uncertain answer re-verifies — an error that read as "unchanged" would be a gate silently switched off by its own plumbing, the failure shape this repo keeps paying for. The two recorded facts are the other half of the same saving, pushed one layer out: a target cannot decide to trust work this pipeline proved unless the record says which commit was proved and which image proved it, and both were previously nowhere. They are evidence and never a gate, so nothing downstream can fail because a `docker image inspect` did not answer. |
| 2026-11-25 | model-endpoint | **A run may send its containers to one user-named model endpoint instead of to Anthropic** — opt-in, per run, and replacing the Anthropic route rather than adding to it (§4.7, §4.8, §4.12, §6, §8; hard rule 6 reworded in `CLAUDE.md` to "exactly one credential and exactly one route out … never both in the same run"). A run config may carry `modelEndpoint` — `{ url, model, streamIdleTimeoutMs, byteStreamIdleTimeoutMs }`, the two timeouts defaulting to 1800000 ms; with the key absent every path behaves exactly as before. **Declared here, built after, one task at a time in this order:** (B1) a host-side generator for the proxy rule text and a network script that mounts it when handed `PIPELINE_ENDPOINT_SCHEME` / `_HOST` / `_PORT` — a destination is a host-and-port pair, forwarded requests for `http`, a tunnel for `https`, the shared proxy image untouched; (A) the config key, its accept/refuse table and the container launch — `ANTHROPIC_BASE_URL`, the two timeouts, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`, the endpoint key from `.env.pipeline` as `PIPELINE_ENDPOINT_KEY` passed by name as `ANTHROPIC_API_KEY`, and no subscription token; (B2) preflight hands the endpoint down and the pre-run egress check becomes mode-aware — the endpoint answers (an answer from the endpoint, not a squid error page), `api.anthropic.com` and two other hosts are blocked, no direct route, all before any Beads call; (C1) the rate-limit probe becomes a plain reachability request to the endpoint; (C2) the manifest, report and PR body state the mode and the model *as named in the run config*, and the endpoint host is replaced with `[endpoint]` in any PR body. `http` is accepted only to a private-range IPv4 literal; same-machine addresses and URLs carrying credentials are refused. No run config names `modelEndpoint` until all five have merged. A live trial against a real endpoint follows the last merge | The pipeline could only run on a Claude subscription, and a user with a model server on their own network had no way to point a run at it short of widening the allowlist — which hard rule 6 forbids for good reason. The rule was never really "Anthropic only"; it was "one credential, one enumerated route, nothing added for convenience", and that survives intact when the one route is *replaced* for a whole run rather than joined by a second. Replacement, not addition, is the load-bearing choice: a container that can reach both a local endpoint and Anthropic has two routes out, and a credential for one could leak down the other. Rules are generated and mounted rather than baked so the shared proxy image never contains a user's address and default-mode runs are byte-for-byte what they were. The run record names the model from the config because an endpoint that accepts any requested name would otherwise record a local-model run under a Claude model id — non-empty, well-formed and false, the failure this repo keeps paying for. Two things stay unproven until the live trial and are recorded as such: that the real proxy enforces the generated rule text, and that Claude Code runs cleanly with every Anthropic address blocked. One cost is accepted, not solved: during a rate-limit pause a dead endpoint reads as "resume", bounded by the attempt cap |
| 2026-12-03 | endpoint-concurrency | **The `concurrency` cap is 8 when the run config names a model endpoint; it stays 3 on the Claude subscription** (§4.12, §7) — amending `repo-teq`, which fixed one literal cap of 3 for every run. Default 1 in both modes. A value outside the range is refused at load time, naming `concurrency` and the range that applies to that config. `runner/config.js` keeps exporting `MAX_CONCURRENCY` (3) and adds a second constant for the endpoint cap; the worker pool, the pause gate and the manifest schema are unchanged. | The cap of 3 exists to protect one subscription usage window. In endpoint mode no subscription is drawn on, and on 2026-12-02 a four-at-once trial against a local model server was refused by a limit whose reason did not apply to it. Keeping 3 for subscription runs keeps that protection and leaves `repo-teq`'s frozen test valid as written. |
| 2026-12-09 | requirement-coverage | **The planning coverage check also pairs the prose with the criteria** (§3.2) — amending the coverage check, which paired "Done means" items with tests only. Every statement of required behaviour in a spec's description and constraints is covered by a numbered "Done means" item, or carries an explicit `[untested: <reason>]` mark; the count of marks is reported in the approval pass beside the guard count. **Built here**, all playbook text: `PLANNING.md` steps 4 and 5, and one added check in `advisors/testability.md` that does the pairing as an inventory. No code reads the mark and nothing gates on it. | In the 2026-12 trial of a local model, 4 of 9 runs that passed the frozen tests on the hardest tasks were wrong in hand-run checks the model had not seen, each time on a requirement written in the task text that no criterion repeated. The coding agent can read and run the frozen tests, so a sentence nothing checks obliges nothing, and the old check started from the numbered list and could not see what never became a number. |
| 2026-12-09 | held-back-tests | **A spec may carry a second test set the coding agent never sees, run by the host after the container exits** (§3.1, §4.4, §4.11). Stored as one commit under `refs/pipeline/heldback/<issue-id>` in the target repo, outside every branch, so the task workspace does not contain it; run in a second container with no agent, no credential and no network against a clean checkout of the branch head; a fail or a missing verdict overrides `done`/`partial` to `failed` (branch pushed, no PR). No retry and no feedback to any coding agent, including through the Beads attempt note. **Required in endpoint mode**, where a task with no held-back ref is skipped and named; optional on the Claude subscription. **Declared here, built after**, in small tasks: a clone that cannot carry the held-back commit (`--no-local`), the host step, its wiring into the outcome, the endpoint-mode requirement, the report and pull-request text, and the planning tool that stores a set under its ref. | In the 2026-12 trial of a local model, 9 of 9 runs on the three hardest tasks passed the frozen tests and 4 of those 9 were wrong in hand-run checks the model had not seen; the subscription model was right in 3 of 3. The frozen tests are visible to the agent by design — they are its target — so a model that stops when they pass is reported `done`. The verifier cannot run a hidden set because it shares the agent's container; the host can. No retry because one round of feedback makes the hidden set visible. |
| 2026-12-21 | coding-instructions | **The code-phase prompt asks for more than the verifier checks** (§4 item 3). It keeps the statement of what the verifier checks and adds three fixed sentences: that passing the frozen tests is the minimum and not the whole job; that each behaviour a task adds gets a test of the agent's own, only when the task's allowed-files list (if any) names a test file; and that a comment already in an edited file is not deleted or shortened. Instructions, never gates. The documentation-phase prompt is unchanged. Built as `repo-vl8`. `PLANNING.md` step 1 gains two notes: a task that changes documented behaviour names the document in a criterion, and a task that wants the agent's own tests lists the test file | The prompt defined done as "the frozen acceptance tests pass" and asked for nothing else, and both model routes receive the same prompt. On five real tasks a local model produced correct code that passed the held-back tests and each time wrote few or no tests of its own, left documentation outside the status file alone, and twice deleted comments it had not written. The same task was then run three more times on that model from the same fork point with the same held-back set: not asked, it wrote no tests and deleted five comment lines; asked in the task text, it wrote tests that ran the tool and kept every comment, and stayed correct, at about a quarter more run time. Asked to list what it had left untested it answered "none", falsely — so a self-report line was tried and dropped, and a check for deleted comments remains separate work. One run per condition on one task: evidence, not proof |
| 2026-12-21 | comments-removed | **The host will record the comment lines a finished branch removed** (§4.11). Built in three tasks. The first, `repo-ycr`, adds `runner/comments.js`: given a repository and a fork point it answers which comment lines the branch removed — by rules that read lines and not languages, over changed files whose names select a comment style, with the answer capped at fifty lines and its failures reduced to three fixed words so that nothing git printed reaches a record. Nothing calls it yet. The second task has the runner write that answer into the task's `run.json` row; the third shows it in the run report and the pull request text. **Evidence, never a gate** (§3.5): a script can see that a comment is gone and cannot see whether that was right — a comment rightly goes when its code goes, and a re-wrapped comment reads line by line like a removed one — so a gate would fail correct work and take the pull request away from the reviewer who could judge it | The code-phase prompt tells every agent not to delete or shorten existing comments (`coding-instructions`), and telling was not reliable: on the same task from the same fork point a local model kept every comment when asked in one wording and cut the same two comments when asked in another, and on two earlier real tasks it had deleted comments it had not written, 38 lines once. Asked to report what it had left undone, it reported nothing. Nothing in the pipeline looked |
| 2026-12-22 | comments-recorded | **The run record names the comment lines each launched task removed** (§4.12). The second of the three tasks of row `comments-removed`, `repo-j8f`. The row of every task whose container launched carries `commentsRemoved`: the count and the lines when the comparison was made, zero and an empty list when nothing was removed, one error word when it could not be made. Nothing shows it yet; the third task does. | Evidence, never a gate (§3.5): it changes no outcome, push or pull request, and a detector that misbehaves costs the run nothing. The detector answered a question nobody asked it. |
