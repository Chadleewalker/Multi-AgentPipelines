# How the pipeline works — diagrams

Visual companion to `DESIGN.md`. The doc is authoritative; these are views of it.

**Dashed amber nodes are the domain-specialist slots from §3.5.** Two of them work today
with no code (they are planning-session moves); the third needs a build. Nothing dashed
is a gate — a specialist can never fail a task.

## End to end

Planning is interactive, implementation is autonomous, review is interactive. The
Beads queue is the join between them.

```mermaid
flowchart TB
  A["Design doc — DESIGN.md"] --> B["Decompose into task-sized specs"]
  B --> C["Critics, sized to difficulty<br/>none · light · full panel"]
  SP1["SLOT 1 — domain critic<br/>physics · aesthetic · security<br/>attacks the spec, finds the holes"] -.-> C
  C --> D["Write acceptance tests<br/>before any code exists"]
  SP2["SLOT 2 — domain test author<br/>writes the domain's own checks<br/>energy conserved · contrast ratio"] -.-> D
  D --> E["Coverage check<br/>every criterion has a test"]
  E --> F{"You approve intent"}
  F -->|"needs changes"| B
  F -->|"approved"| G["Freeze — tests committed<br/>to the integration branch"]
  G --> H[("Beads issue = the task spec")]
  H --> I["Runner drains the ready queue<br/>epics skipped · priority, then FIFO<br/>endpoint mode: no held-back set, not launched"]
  I --> J["One fresh container per task<br/>1 at a time by default · up to 3 with the knob"]
  J --> K["Run report + pull requests<br/>ordered by scrutiny needed"]
  K --> L{"Merge, or send back"}
  L -->|"send back as a new task"| B
  L -->|"either way, one line per PR"| VD["Record the verdict — merged or rejected, and why<br/>runs/&lt;runId&gt;/tasks/&lt;id&gt;/verdict.json · evidence, never a gate"]
  K -.-> AUD["Across ALL past runs — node scripts/audit-runs.js<br/>joins the corpus, prints one report, changes nothing"]
  AUD -.-> B

  classDef specialist fill:#fdf4e3,stroke:#a86c17,stroke-width:1.5px,stroke-dasharray:5 3,color:#14181d
  class SP1,SP2 specialist
```

The dotted branch off the run report is the only reader that spans runs (§5, change-log
row `repo-73k`). It is post-hoc and host-only: nothing in a run waits on it, it gates
nothing, and what it finds reaches the pipeline the same way any other observation does —
through a human, into a planning session.

Slots 1 and 2 need **no pipeline code**: they are prompts you run during a planning
session, before anything is frozen. Slot 2 is the higher-leverage of the two — a domain
check that becomes a frozen test steers the retry loop on every attempt, whereas a
review only complains once.

The verdict node is `node scripts/verdict.js record <issue-id> <merged|rejected> "<why>"`
(§5, change-log row `repo-1ie`) — deterministic scaffolding that writes down the one
signal the pipeline cannot generate about itself. It hangs off the decision rather than
sitting in the path back to planning, because it records *either* outcome and gates
neither: no arrow leaves it.

## Inside one task container

The sequence is scaffolding, not an LLM decision. The verifier is the only authority;
the agent never judges its own work.

```mermaid
flowchart TB
  S(["Container starts — fresh clone on a task branch"]) --> C1["Code phase<br/>headless agent, task spec on stdin"]
  C1 -->|"usage limit"| RL["exit 20 — pause, resume later<br/>no attempt consumed"]
  C1 --> V{"Verifier<br/>tamper diff · frozen tests · required build"}
  V -->|"frozen paths changed"| TA["exit 11 — tampered"]
  V -->|"acceptance or build fails, attempts &lt; 3"| FB["Commit the attempt<br/>feed failure + build output forward"]
  FB --> C1
  V -->|"fails on the 3rd attempt"| ST["Commit WIP + stuck state<br/>exit 10 — stuck"]
  V -->|"acceptance + build pass"| ADV["SLOT 3 — declared advisors<br/>inspect the finished change<br/>notes only, cannot fail the task"]
  ADV --> DP["Docs phase<br/>writes the change summary"]
  DP --> CH{"Did it change anything?<br/>HEAD · HEAD^{tree} · git status --porcelain<br/>git only — never the agent's report; any error re-verifies"}
  CH -->|"nothing changed"| SK["exit 0 — verified<br/>final re-verification skipped"]
  CH -->|"anything changed, or unprovable"| RV{"Re-verify after docs<br/>a docs-phase edit cannot inherit the earlier pass"}
  RV -->|"tampered · failed"| REVK["exit 11 / 30 — pass revoked"]
  RV -->|"still green"| OK["exit 0 — verified"]

  classDef specialist fill:#fdf4e3,stroke:#a86c17,stroke-width:1.5px,stroke-dasharray:5 3,color:#14181d
  class ADV specialist
```

The verifier is **two required gates, not one** (§4.4, change-log rows `repo-cl9` and
`repo-cl10`): frozen acceptance tests, then a target's optional `buildCommand` — a broken
production build can no longer hide behind a passing acceptance suite. Both are read from
the **host-pinned fork-point commit** (`PIPELINE_FORK_POINT`), never a ref the task can
move, so an agent cannot redirect the freeze baseline at its own weaker config. The
**re-verify after the docs phase** exists because that phase runs *after* the gate that
would catch it: a docs-phase change to source, tests, config or a build input revokes the
earlier pass rather than inheriting it. It runs only when there is something new to verify
(change-log row `repo-xwx`): the entrypoint records `HEAD` and `HEAD^{tree}` straight after
the commit that follows the passing verification, and skips the second call only when all
three of `HEAD`, `HEAD^{tree}` and an empty `git status --porcelain` still agree with it.
That decision reads git and nothing else — the docs agent's own summary routinely claims
edits it did not make — and it fails closed, so a git call that errors or answers with
nothing re-verifies. Skipping is not a weaker gate: the verifier, its fork-point config and
its frozen-path diff are unchanged, and the tree reaching them would be byte for byte the
one they just certified. The accepted residual risk is a git-*ignored* file the docs phase
touches, which `git status --porcelain` cannot see.

Slot 3 is the one that needs building, and the sockets are already in place: the
`advisories` array exists in `status.schema.json` (typed, and documented as evidence
that can never change the exit code), advisor definitions would ride in the existing
read-only `/pipeline` mount, and `pipeline.config.json` already is the per-project
selection file. What is missing is the loop itself plus rendering in the report and PR.

**Why it sits after the verifier, not before:** an LLM judge cannot be frozen, so making
one a gate would void the three-attempt cap and produce unactionable 2 AM failures. By
the time an advisor runs, the task has already passed or failed on deterministic
grounds; the advisor only annotates.

## How a task moves through the queue

Nothing is ever deleted. A task is claimed, then closed or blocked, and every run
appends to its notes — so a stuck task arrives in review carrying its own history.

**The host is the only writer.** The container has no queue access at all: it reports
outcomes purely through its exit code and `status.json`. If the container wrote to the
queue, those writes would land on a task branch that might never merge, and the work
queue would fork along with the code.

```mermaid
flowchart LR
  subgraph HOST["Host — the only writer"]
    G{"0 · Admit<br/>run-level pause gate"}
    SA{"1a · Scope admission<br/>required list valid?"}
    A["1 · Claim<br/>status → in progress"]
    C["2 · Collect<br/>exit code + status.json"]
    SC{"2b · File-scope gate<br/>fork-point diff vs allowed list"}
    HB{"2c · Held-back tests<br/>host-run set the agent never saw"}
    D["3 · Finish<br/>append notes,<br/>then close or block"]
    R["Refused — never launched<br/>paused row, issue untouched"]
    SB["Blocked — nothing pushed, no PR<br/>local branch kept as evidence"]
    HF["Overridden — failed/blocked<br/>branch still pushed, no PR"]
    Q[("Task list")]
  end
  subgraph CONT["Container — no queue access"]
    B["code · verify · docs"]
  end
  G -->|"window open"| A
  G -->|"run-level cap fired"| R
  A --> SA
  SA -->|"missing · malformed · unsafe"| SB
  SA -->|"valid or not required"| B
  B --> C
  C -->|"exit 20 — park the run"| G
  G -->|"window reopened — relaunch"| B
  C --> SC
  SC -->|"in scope"| HB
  SC -->|"out of scope"| SB
  HB -->|"absent · pass · not asked"| D
  HB -->|"fail · no verdict"| HF
  HF --> D
  SB --> D
  A -.->|"write"| Q
  D -.->|"write"| Q
```

Step 0 is the **run-level rate-limit park** (§4.7, §7 — change-log row `repo-i9y`): one
gate for the whole run, built once and shared by every task in flight. The first exit 20
opens one shared wait on that task's reported reset time; later reporters join it and never
extend it. Park means **admit no new work**, never kill what is running — a live container
whose window is genuinely closed exits 20 by itself and joins the same wait. It sits
*before* the claim on purpose: when the run-level cycle cap has fired, the task never
launches and the queue is never touched, so its issue stays `open` for the next run rather
than stranded `in_progress`. It still gets a `paused` row in the manifest, because a task
missing from `run.json` after an unattended overnight run is a hole in the record.

The **file-scope gate is the host's, and it runs twice** (§4.5, change-log rows `repo-cl9`
and `repo-cl10`). Step 1a checks the *list requirement* **before any container launches**:
a `required` target whose task carries no valid `Allowed implementation files:` list (missing,
malformed, duplicate, or naming a path outside the tree) is blocked up front, so no usage
window is spent reaching a verdict knowable in advance. Step 2b checks the *diff* after the
container exits: only the exact listed paths may differ from the **host-pinned fork commit**
(committed, uncommitted, untracked, deleted, or renamed — and a git error fails closed, never
reads as "nothing changed"). An out-of-scope branch is one of the host's two outcome
overrides — forced to `failed`/blocked, **pushed nowhere**, its local commits kept for review
and its offending paths named in the report. The list is honoured only inside the issue's
`Constraints` section: a design reference that happens to name a file is not permission to
edit it.

Step 2c is the **held-back set, run by the host** (§3.1, §4.4 — change-log row
`held-back-tests`), and it is the second outcome override. It is asked exactly once, and
only of a task that has otherwise earned its success: the outcome is `done` or `partial`,
the success evidence is complete, and 2b passed. Anything that has already failed on its own
terms is never asked, so a `stuck` task does not even have the remote consulted. The set
lives on the target repo under `refs/pipeline/heldback/<issue-id>`, never enters the task
workspace (change-log row `repo-7sa`) and runs in a second `--network none` container after
the first has exited — so the agent can neither read the tests it is judged by nor edit
them. A `fail` **or a missing verdict** turns `done` and `partial` alike into
`failed`/blocked: a set that did not pass has not proved the task, and a set that gave no
answer has not proved it either, so silence is never read as success. Unlike 2b this
override still **publishes** — the branch is pushed where the remote can be reached, exactly
as for any other failed task, and no PR is opened. The container's `exitCode` is left as it
reported it and there is no relaunch: the container did what it was asked, and nothing it
could do differently is knowable from the spec it was given (§3.3).

What the override records is split on purpose. The verdict object — the reason code, the two
commits and the output tail — goes on the manifest row as `heldBack` and into the run report,
which stay on the host. The Beads issue gets **one fixed sentence** and nothing else, saying
the outcome was overridden and that the detail is in the report. The held-back set is the
half of the specification the agent is not allowed to read, and the issue is the one artifact
a future attempt's container is handed: a diagnosis recorded there would hand the next
attempt the answers it is being tested on.

The claim in step 1 is what stops a task being picked twice, and it is why a crashed run
leaves issues stranded `in progress` — the next run's preflight sweeps those back to
`open`. The claim only holds while there is one writer, so preflight's **first** gate is a
lock on the target repo: a second run against the same project is refused by name before
it can read the queue, and a lock whose owning process is gone is taken over (change-log
row `repo-os9`).

The same drawing holds at `concurrency` > 1: **one** runner process holds up to N task
containers of its project at once (default 1, ceiling 3 — change-log row `repo-teq`), and the
host box is still the single writer. Never N runner processes against one queue — the claim
in step 1 and the lock above it both assume one. Tasks in flight together share this diagram;
the runner hands their results back in ready-queue order, so the manifest reads the same at
any depth.

Every arrow into the task list is a bounded, synchronous `bd` call — `bdTimeoutMs` in the
run config, default 60s, applied by `runner/bd.js` to every spawn it makes (change-log row
`repo-sls`). Step 3 is the reason: it runs *after* the container exits, so a `bd` that hangs
there would leave finished work claimed and its outcome unwritten, with no timer anywhere to
end the wait. A call that exceeds the bound is killed and reported as an ordinary failure,
which the steps above already know how to handle.

```mermaid
stateDiagram-v2
  [*] --> open: planning creates the task
  open --> in_progress: runner claims it
  in_progress --> closed: earned done or partial
  in_progress --> blocked: stuck · tampered · failed
  in_progress --> in_progress: rate limit — parked, then resumed
  open --> open: refused — the run-level pause cap had already fired
  blocked --> open: you fix the spec and unblock it
  closed --> [*]
```

`blocked` is doing quiet but critical work: it removes failed work from the ready queue.
Without it a task that cannot pass would be picked up again on every run, forever.

The `open → open` self-loop is the run-level park's refused population: the gate is
consulted before the claim, so a task the fired cap turns away never enters the diagram's
`in_progress` half at all and the next run picks it up untouched.

An **epic** never enters this diagram at all. `bd ready` returns it alongside its children
and never closes it when they close, so the runner filters ready entries typed `epic` out
before the loop and names them in its queue-summary line — skipped, but never silently
(§3.1, §4.12).

In **endpoint mode** a second population never enters it either. Before the first container
starts, the runner asks the remote ONCE which refs exist under `refs/pipeline/heldback/`,
and a ready task the answer does not name is not launched (§4.4, change-log row
`held-back-tests`). There are two reasons it can carry and the difference between them is an
answer versus no answer — the remote advertises no set for this issue, or the remote could
not be asked at all — and git's own message about the second goes to the run log alone.
Either way the task is **left exactly as it was**: no Beads call names it, no workspace is
prepared for it, no container starts for it, and the issue stays `open` for the next run. It
is named once in the run log and once in the manifest's root `skipped` array, in ready-queue
order, and has no row in `tasks` — so skipping one is visible without being mistaken for an
outcome, and never stops the tasks after it. Default mode asks nothing and skips nothing.

## Where the walls are

The container holds exactly one credential and cannot reach a git host. Everything
durable — the queue, the credentials, the push — lives on the host.

Arrow styles carry meaning: a solid arrow is an allowed path, **an ✕ arrowhead is a
refusal**, and a dotted arrow is a permitted but read-only path. (These were previously
both dotted, which made a wall look like a doorway.)

```mermaid
flowchart LR
  subgraph HOST["Your PC"]
    direction TB
    R["Runner — timers, budgets, kill switch"]
    GH["git push + gh pr create / glab mr create"]
    BD[("Task list")]
  end
  subgraph NET["Sandbox — no route out"]
    direction TB
    T["Task container — agent + verifier"]
    PX["Allowlist proxy"]
    REG["SLOT 3 registry, read-only"]
  end
  R -->|"fresh clone + issue.md + memory.md"| T
  T -->|"commits land on your disk"| R
  T -->|"every request"| PX
  PX -->|"allowed"| AN["The three anthropic.com endpoints"]
  PX --x BL["Refused — github.com, npm, everything else"]
  REG -.-> T
  R --> GH
  R --> BD

  classDef specialist fill:#fdf4e3,stroke:#a86c17,stroke-width:1.5px,stroke-dasharray:5 3,color:#14181d
  classDef blocked fill:#f7e2df,stroke:#9d3a2f,stroke-width:2px,color:#14181d
  class REG specialist
  class BL blocked
```

The sandbox is **per project**. The network and the proxy take their names from the run
config — derived from the project segment of `run.config.<project>.json` when it names
neither — so two runner processes against two projects draw two copies of this diagram
side by side, and neither one's `up` or `down` touches the other's plumbing (change-log
row `repo-jur`). The proxy *image* is shared; only the running container and the network
are per project.

**In endpoint mode the box marked "The three anthropic.com endpoints" is replaced by one
host-and-port pair** — the model endpoint the run config named — and the Anthropic names
move into the refused box with everything else (DESIGN.md §4.8, "Endpoint mode";
change-log row `model-endpoint`). The arrows are otherwise identical: a run is in default
mode or in endpoint mode, decided once by the presence of one config key, and the two
routes are never combined, so there is only ever one allowed arrow out of `PX`. The
replacement is mechanical rather than structural: the proxy image is unchanged and still
shared, and the rule text for that one pair is generated on the host at run start
(`scripts/proxy-rules.js`) under the git-ignored `runs/` and bind-mounted at
`/etc/squid/squid.conf`, so no user's address is ever baked into the shared image. With no
endpoint named, nothing is generated, nothing is mounted, and the baked-in allowlist above
is what runs.

**The one allowed arrow out of `PX` is proven before the run starts, by the same gate in
either mode.** The pre-run egress check launches one throwaway container on this run's
network and asks it to reach the mode's allowed destination and fail to reach anything
else — in endpoint mode that is the endpoint, with the Anthropic names now among the hosts
that must be refused, and "reached" means an answer the endpoint produced rather than one
of `PX`'s own error pages. It is the only endpoint check there is, it runs before the first
task-list call, and a failure aborts the run naming which mode's route was missing. So a
run that would have drawn the arrow wrongly draws nothing at all (change-log row
`model-endpoint`).

**One other request reaches the endpoint, and it is not on this diagram at all: the
rate-limit probe.** In endpoint mode the host's "has the window reopened?" probe is a plain
HTTP request from the *host* to the endpoint — not from a container, not through `PX`, and
deliberately ignoring proxy environment variables, exactly as default mode's `claude -p`
probe runs on the host rather than inside the network (DESIGN.md §4.7). It carries no
credential of either kind, it is one request bounded at 10 seconds, and it is **not a
gate**: any answer means resume, and so does no answer, with a note. Nothing about the
boxes above changes for it, which is the point — a probe that had to be drawn here would be
a second route out (change-log row `model-endpoint`).

**The "exactly one credential" in the sentence above is the one the mode names, and the
launch is where the swap happens.** In default mode the runner passes
`CLAUDE_CODE_OAUTH_TOKEN`; in endpoint mode it passes `ANTHROPIC_API_KEY`, whose value it
read from `.env.pipeline` as `PIPELINE_ENDPOINT_KEY`, alongside `ANTHROPIC_BASE_URL`, the
two idle timeouts and `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`. Either way **only the
NAME is an argument to `docker run`** — the value lives in the environment the call is
spawned with, and the other mode's variables are deleted from it rather than left unset, so
the arrow into `T` carries one credential and `PX` has one allowed arrow out. A missing key
refuses the run before the project lock and before any task-list call, so a run that cannot
authenticate draws none of this diagram at all. `T` itself is unchanged in either mode: the
entrypoint reads the standard Claude Code variables and never learns which mode produced
them (change-log row `model-endpoint`).

A specialist that needs a different model or a different tool changes nothing structural:
the coding agent is already swappable through `agentCommand` → `PIPELINE_AGENT_CMD`, and
the contract is only "a shell command that reads a prompt on stdin and edits files." A
non-Anthropic tool reached over the network would still need a route out, and there are
exactly two ways to get one — the enumerated Anthropic allowlist, or endpoint mode's single
replacement pair. Adding a domain to the allowlist for convenience remains the one thing
the closed-network policy does not permit.

## What each outcome does

| Outcome | Exit | Report status | Beads | Branch pushed | PR |
|---|---|---|---|---|---|
| Acceptance pass, regressions pass or absent | 0 | done | closed | yes | yes |
| Acceptance pass, regressions fail | 0 | partial | closed | yes | yes, flagged |
| Bailed after 3 attempts | 10 | stuck | blocked | yes, WIP | no |
| Frozen tests modified | 11 | tampered | blocked | yes, WIP | no |
| Usage limit hit | 20 | paused | stays in progress | not yet | not yet |
| Internal error | 30 | failed | blocked | if commits exist | no |
| Wall-clock kill | — | failed | blocked | if commits exist | no |
| Out-of-scope branch (file-scope gate) | — | failed | blocked | **no — kept local as evidence** | no |
| Held-back tests fail, or give no verdict (host step, §4.4) | 0 → overridden | failed | blocked | yes, WIP | no |

The table is unchanged by the run-level park, deliberately — parking is *scheduling*, never
*judgment*. A task the fired pause cap refused adds no outcome: it reports the existing
`paused` status, and the only difference from the row above is that it never launched, so
Beads is untouched and its issue stays `open` rather than in progress (§4.7).

The last two rows are the **two places the host overrides the container's outcome**, and
they differ on exactly one cell. The file-scope gate (§4.5): the task may have exited `0`,
but if the branch changed paths outside its allowed list the host forces `failed`/blocked
and withholds the push entirely — the sole exception to "push WIP on failure", because the
unauthorized bytes must not reach the remote while the local branch is kept for review. The
held-back set (§4.4, change-log row `held-back-tests`): a `fail` or a missing verdict forces
the same `failed`/blocked from `done` and from `partial` alike, but the branch **is** pushed,
exactly as for any other failed task — nothing is wrong with the bytes, only with what a test
set the agent never saw made of them, so the work stays reviewable. Neither override touches
the container's `exitCode`, which the row still reports as the container gave it, and the
held-back step causes no relaunch.

`blocked` is what takes failed work out of the ready queue: it needs a human decision
in review, so the loop can never re-pick it. **No advisor verdict appears in this table** —
that is the point. Advisory notes ride along in the PR body and the run report as
evidence for you, and change none of these outcomes.

**Endpoint mode adds no row to this table either, and changes no cell of it** (§4.8, §4.12;
change-log row `model-endpoint`). What it changes is what the run leaves behind, on exactly
the paths the table already describes. Every row of a task that launched carries
`mode: "endpoint"` and the model named in the run config rather than the one the container
reported, so the report reads `Mode: alternate model endpoint` and
`Model: <name> (named in the run config, not verified by the server)`; a run that refused a
task before launching it records neither, because neither is yet a fact. The two rows that
open a PR open the same PR, with one fixed sentence added — *This work came through an
alternate model endpoint.* — and with **every occurrence of the endpoint's address replaced
by `[endpoint]` across the whole body**: full URL first, then host:port, then the bare host,
since replacing the bare host first would leave the scheme, port and path standing around
the placeholder. The whole body, because most of a PR body is text the container wrote — the
change summary, the acceptance output, a spec concern — plus the issue spec itself, and any
of them can name the endpoint. Each form is matched **in any letter case**, scheme included,
because that container text re-spells the address however it likes and a host name is
case-insensitive to every resolver; the words around a replacement keep their own case. The
manifest, the report and the run log are *not* scrubbed — they stay on the host under the
git-ignored `runs/` — and neither are the files the agent committed, which a reviewer reads
in the branch itself.

What endpoint mode *does* change about the loop is **which tasks reach this table at all**: a
ready task with no held-back set on the remote is never launched, so it has no row here and
no outcome, only an entry in the manifest's root `skipped` array (§4.4, change-log row
`held-back-tests`; the paragraph under the Beads state diagram above). That is a decision
taken before the first container starts, not a cell of this table.


### Host success evidence (2026-10-27)

```mermaid
flowchart LR
  EXIT["Container exit0"] --> PROOF{"Latest attempt pass + acceptance pass<br/>no failed build + commits?"}
  PROOF -->|"No"| BLOCK["failed / issue blocked<br/>log and note every missing proof"]
  PROOF -->|"Yes"| SCOPE["Existing host file-scope gate"]
  SCOPE -->|"Allowed"| REVIEW["Publish review request; close earned done/partial"]
  SCOPE -->|"Blocked"| KEEP["No publication; keep local evidence"]
```

Task clones live under host-owned `workspaces/` (or its explicit override), not
OS Temp. GitHub review bodies travel through private host temporary files outside
the clone and are removed afterward. Existing GitLab transport is unchanged.
The freeze and runtime verifier use64MiB capture with bounded recorded tails;
raising the capture limit does not turn a failing suite/build into a pass.
