# Status

Where the build actually is. Update this when something changes — it is the file a new
session reads to pick up the thread, and unlike a machine-local memory folder it travels
with the repo.

_Last updated: 2026-12-22_

## Where things stand

**Which comment lines a branch removed (`repo-ycr`, 2026-12-22).** A new module,
`runner/comments.js`, exports one function — `removedComments({ dir, forkPoint })` — which
compares the commit at `forkPoint` with the commit at `HEAD` and answers
`{ ok: true, count, files }`, or `{ ok: false, error }` in one of three fixed words
(`bad-arguments`, `unknown-commit`, `git-failed`) so that nothing git printed and no path on
the host reaches a record a reviewer reads. `count` is every removed comment line; `files`
holds a bounded sample — at most fifty lines over all files, each cut to its first 200
characters — so a `count` above the number of recorded lines is how a reader knows lines were
left out. **Nothing calls it yet**: the caller is the next task, which has the runner record
the answer for each finished task, and this one changes no run.

It is **evidence, never a gate** (DESIGN.md §3.5). The rules read lines rather than languages,
and the module's own closing comment lists what that costs: a slash-style code line beginning
`*` and a `#` line inside a Python string are counted as comments, a comment following code on
the same line and the inner lines of a block comment are missed, and a re-wrapped comment reads
as removed. Each of those is a reason an LLM judge over this finding would void the
three-attempt cap, and a count plus a sample on the run record cannot.

Three decisions are what make the answer the same wherever it is asked. It reads **committed
content only**, through `git cat-file` from the object store — never the working tree and never
the index — because the reference host's checkout is CRLF while every container sees LF, so a
reader that looked at files on disk would answer differently on the two machines for the same
pair of commits, and a staged edit no commit records would move it again. It **deletes every
environment variable that could name another repository** (`GIT_DIR`, `GIT_WORK_TREE`,
`GIT_COMMON_DIR`, `GIT_INDEX_FILE`, `GIT_OBJECT_DIRECTORY`,
`GIT_ALTERNATE_OBJECT_DIRECTORIES`) from each git child rather than declining to set them,
because this process inherits whatever launched it and an inherited `GIT_DIR` answers
completely, correctly and about the wrong code. And every git call **names its own
`maxBuffer`**: an overrun is not a hang and not an exception — `spawnSync` reports `ENOBUFS`
with status 0 and a truncated stdout — so a reader without one answers with a well-formed list
of comments the branch never removed, which is the plausible-and-wrong shape `CLAUDE.md` warns
about. There is also no partial answer: one changed, ordinary file whose content cannot be read
ends the whole thing as `git-failed`, because a count that silently omitted a file is a smaller
number of exactly the same shape.

The frozen suite is `tests/acceptance/repo-ycr/` (57 checks, every case one pair of commits in
its own throwaway bare repository). The re-runnable half is
`scripts/test-comments.sh` — 87 checks in `tests/unit/comments.test.js`, Docker-free,
network-free and `bd`-free, so it runs inside a task container. It carries three things the
frozen directory does not: each of the six redirecting variables refused **beside a control
proving the variable really does move a plain git command** in that fixture (without it, "the
answer did not change" is equally true of a variable git ignores), a two-megabyte file that
overruns the default `spawnSync` buffer, and the recorded sample cut at exactly the fiftieth
line **on a file boundary**, where an off-by-one is invisible to a fixture that cuts mid-file.
Twenty mutations were run against a copy of the module before shipping and every one reddened
the check meant for it — dropping the `maxBuffer` key, not deleting the git variables, sorting
paths by JavaScript's default order rather than by UTF-8 bytes, cutting at code units, dropping
the first-line `#!` rule, keeping the byte-order mark, dropping or over-dropping the trailing
carriage return, not collapsing inner whitespace, examining a file holding a NUL byte, skipping
an unreadable file instead of failing, reporting a line with no letter or number, counting only
the `HEAD` side's comment lines, resolving a tree as a commit, and treating a git failure as
success. Three mutations moved nothing and are recorded as such in the suite: the mode-only
guard, `--no-renames` (plumbing does not honour `diff.renames`, so it is belt-and-braces) and
the dash-leading `forkPoint` guard, which this git would refuse anyway — what the check pins
there is the answer, not the guard.

**The coding prompt asks for more than the verifier checks (`repo-vl8`, 2026-12-21).** The
code-phase prompt defined done as "the frozen acceptance tests pass" and asked for nothing
else. It now carries three fixed statements immediately after that line, on every attempt of
every task: that passing those tests is the minimum and not the whole job; that each behaviour
the task adds gets a test of the agent's own, in the place the project already keeps its tests,
and only when the task's allowed-files list (if any) names a test file; and that a comment
already in an edited file is not deleted or shortened. The text is fixed — nothing reads the
task spec to decide whether to include it, and statement 2's own condition is written out for
the agent to apply — because a prompt that varies with the spec is one whose absence nobody
notices. The documentation phase is unchanged: it edits documents only, so it gains neither of
the last two. These are **instructions, never gates** (change-log row `coding-instructions`):
the verifier, the outcome vocabulary, the status file and the exit codes are exactly as they
were, and a run whose agent ignores all three still passes. What that costs is that losing them
is silent, which is what `scripts/test-coding-instructions.sh` exists to notice.

**Held-back tests, step nine of nine (`repo-nb4`, 2026-12-16): the storage tool refuses the
requests that would publish a set the agent can read.** The step below this one could store a set
correctly; it could also store one into a repository that already held that ref, out of a folder
that was really the task's visible suite, or onto a commit a branch already reached — and it would
have said `stored:` every time. `store` now decides in four phases, and the order is the contract:
(1) the request could not be run at all — exit 2; (2) the request is understood and refused before
anything is stored — exit 1; (3) the store itself, unchanged; (4) the stored commit turns out to be
reachable — exit 1. **A request carrying a fault of kind (1) and a fault of kind (2) exits 2**, so
a mistyped command never reads as a fact about the project. In phases 1 and 2 every ref under
`refs/heads/`, `refs/tags/` and `refs/pipeline/` is the same before and after on both sides.

The three refusals are: the ref already exists and `--replace` was not given (the message names the
side that holds it — `exists on local`, `exists on origin`, or both); a path under
`tests/heldback/` is tracked; and `<dir>`, once resolved, is the target's own `tests/acceptance`
folder or below it. **What `origin` holds is asked of `origin`, now.** The default branch is the
branch `origin` reports for its own `HEAD` in a single `ls-remote --symref` — not
`pipeline.config.json`, not the target's remote-tracking copy, not a fixed name. All three wrong
readings are planted with the opposite answer in one fixture (`S11`'s live case: the target sits on
another branch, its copy of `origin`'s default branch predates the file, its committed config names
`other`, and no branch called `main` exists anywhere), and each of the three reddens it.

**The reachability check runs after the store, and leaves the set in place on both sides.** The
commit is exposed when it is in the history of any `refs/heads/` or `refs/tags/` ref `origin` holds
at that moment, or of any `refs/heads/`, `refs/tags/` or `refs/remotes/` ref in the target; being
an ancestor counts, not only being the tip. Each offending ref gets one line —
`exposed: origin <ref>` or `exposed: local <ref>` — and the tool exits 1 with no `stored:` line.
Three decisions inside it are worth knowing. The set is **not** deleted: a planning session has to
be able to look at what leaked, and deleting the evidence is what would make the check unusable.
An annotated tag is named once, by its ref name, so the `^{}` spelling `ls-remote` uses for the
commit inside it never reaches a message — and that peeled line is also what lets the common case
answer without fetching anything. And the objects the check needs come from
`git fetch --no-tags --refmap= origin <ref>...`, which brings objects and nothing else: **this
check must not change the answer while asking it**, and without `--refmap=` the one fixture whose
ancestry cannot be decided locally gains a remote-tracking ref, which is both a change to the
target and a second, self-inflicted `exposed: local` line.

Two smaller rules. A symbolic link anywhere below `<dir>` ends the walk with exit 2 naming its path
relative to `<dir>`, and the weaker reason is the one that comes to mind first — a link is not a
file, so git would store the target's path as the blob's content. The stronger one is that a link
reaches *out*: `../../tests/acceptance` is a held-back set that is really the visible suite, and a
link to an absolute path is a set that cannot be reproduced anywhere else. And `--replace` pushes
with `--force`, because a replacement commit is parentless and every replacement is therefore a
non-fast-forward by construction.

The frozen suite is `tests/acceptance/repo-nb4/` (246 checks) and `scripts/test-heldback-store.sh`
grew from nine sections to fourteen (440 checks in `tests/unit/heldback-store.test.js`, 27 `PASS`
lines in the wrapper). `S10` to `S14` each carry an **authorised control through the same entry
point and into the same fixture**, because every refusal in them is equally satisfied by a tool that
refuses everything; the wrapper greps for those five controls by name, so dropping one is a `FAIL`
rather than a quieter total. Twelve mutations were run against a copy of the tool and every one
reddened the check meant for it: dropping `--refmap=`, naming both sides whatever is held, reading
the stale remote-tracking copy, reading `defaultBranch` from the config, matching the *text* of
`--from` instead of the resolved path, comparing tips instead of ancestry, skipping the local refs,
keeping the `^{}` entries, ignoring symbolic links, accepting an empty set, hoisting the ref-exists
refusal above the checks that need the repository, and pushing a replacement without `--force`.
The last of those is why `S14` carries a second precedence case: an unknown option is refused by
the argument parser before the target is opened, so only a `--from` that does not exist can show
that the checks needing the repository still run before the refusals that need it too.

**Still unbuilt when this step shipped:** nothing in this lineage's nine steps, but two things
around it. `CLAUDE.md`'s roster of Docker-free suites still does not mention
`test-heldback-store.sh` — outside this task's allowed files as it was outside the step below's,
so the count there is still one short, and it is the roster a future container reads to decide
whether it may run a suite at all. And nothing yet *calls* `heldback.js store` from a planning
session: `PLANNING.md` does not name it, so the step that freezes a task's tests does not yet have
a step that stores its held-back set.

**Held-back tests, step eight of nine (`repo-h6w`, 2026-12-15): a planning session can put a
held-back set where the runner looks for it.** Every step below this one consumes
`refs/pipeline/heldback/<id>` — fetches it, requires it, runs it, reports on it. Nothing wrote
it. `node scripts/heldback.js store --repo <target> --issue <id> --from <dir>` now does, and it
is the first tool under `scripts/` that writes to a target project rather than reading the
corpus.

It reads every regular file under `<dir>`, hashes each one with `git hash-object --stdin`,
assembles the trees with `git mktree`, and commits with `git commit-tree`. **No index and no
checkout anywhere in that path**, which is the whole point: the standard target in the fixtures
has `core.autocrlf=true` and a committed `.gitattributes`, and a set that reached the commit
through either of those would arrive with its line endings rewritten and would then fail a branch
that is correct. The verdict would read as the task's failure, months later, with nothing
anywhere saying why. Three more decisions carry the same kind of weight. Every file entry is
mode `100644`, the executable ones included — the set is read by the verifier, never executed
from the tree, so a mode that varied with the planning host's filesystem would change the
commit's SHA for a reason that has nothing to do with the set. The identity is the target's
`user.name` and `user.email` when **both** are set and `pipeline <pipeline@localhost>` otherwise
(half an identity is not an identity, and git would invent the other half from the host), while
the four `GIT_AUTHOR_*`/`GIT_COMMITTER_*` variables are **overridden rather than inherited**, so
whatever shell or runner invoked the tool cannot sign its name to a planning artefact.
`GIT_AUTHOR_DATE` and `GIT_COMMITTER_DATE` *are* honoured, which is what lets a test compute the
commit's SHA beforehand from the bytes, the paths, the id and the identity alone — and so what
lets the frozen suite check the SHA against its own arithmetic instead of against the tool's
answer.

**`origin` is written first and the target's own ref only after that push has succeeded.** Both
sides therefore end with the same SHA or neither side has the ref at all; a target left claiming
a set no one else can fetch is the one failure mode that would be invisible until a run needed
it. A rejected push exits 2 with the reason on standard error and no `stored:` line. The commit
is parentless and lives under a ref, never on a branch, so an ordinary clone of `origin` does not
carry it (that is `repo-7sa`'s `--no-local`) and fetching the ref by name does. Nothing else in
the target moves: no branch, no tag, not the index, no working-tree file, and no `tests/heldback`
folder on disk. The id is gated by the exported `isSafeIssueId` — 1 to 64 characters,
`^[a-z0-9]+(?:[._-][a-z0-9]+)*$`, never ending in `.lock` — because git's own
`check-ref-format` accepts all five of the fixtures' rejected ids, so only the tool's rule can
stop them.

The frozen suite is `tests/acceptance/repo-h6w/` (116 checks) and the new Docker-free suite is
`scripts/test-heldback-store.sh` (195 checks in `tests/unit/heldback-store.test.js`, 16 `PASS`
lines in the wrapper — step nine grew both, see the entry at the top). Fifteen mutations were run
against both before shipping; thirteen reddened
both suites, and the two that did not are worth recording. Building a tree path with `path.sep`
instead of a literal `/` is **unobservable on Linux**, where the host separator already is `/` —
the spec marked it `[untested]` for that reason, the Windows half of the sweep is where the
behavioural check can see it, and a structural check (the conversion exists *and* every collected
path goes through it) is what covers it in a container. Collecting non-regular directory entries
changes nothing for any of these fixtures either, because the only entry kind that would show it
is a symbolic link, which this task's spec hands to the step above.

**Still unbuilt when this step shipped:** what happens when the ref already exists, the
`--replace` option, the rest of the refusals (a missing `--repo` among them) and symbolic links
under `<dir>` — all of it belongs to the ninth step, which also owns whether the remaining
"could not run" cases keep exit 2. Nothing here depends on that choice: this suite pins the two
codes the spec fixes (0 and 2) and, for the cases the ninth step defines, asserts only that
`main` returns a non-zero *number* and creates nothing. And `CLAUDE.md`'s own roster of
Docker-free suites does not mention `test-heldback-store.sh`: it is outside this task's allowed
files, so the count there is one short, and it is the roster a future container reads to decide
whether it may run a suite at all.

**Held-back tests, step seven of nine (`repo-1bm`, 2026-12-15): the run report names the tasks
the run did not launch.** The step above decided that a ready task with no held-back set is
skipped in endpoint mode, and wrote those tasks to `run.json`'s root `skipped` array and to the
run log. `renderReport` now draws them, so a skip is visible in the artifact a reviewer opens
rather than only in the two a reviewer has to go looking for.

The block sits directly after the line `Ordered by how much scrutiny each item needs.` and the
empty line that follows it — a line every report has, with or without task sections, which is
why it is the anchor. It is therefore above the first task section, and above the `---` rule
when `tasks` is empty. **That case is the point of the placement**: a run in which every ready
task was skipped renders a report whose only content is the block, and a reader has to learn
what is *missing* before reading what is present. The block is five lines for two entries —
`**Skipped — not run (<n>):**`, an empty line, one `` - `<issueId>` — <reason> `` line per entry
in **array order**, and an empty line.

Three details are deliberate. The **reason is shown unchanged**: it is one of the two fixed
strings the host writes (`schemas/run.schema.json` pins them as an enum), never a container's
words and never git's, so there is nothing to truncate and a reworded reason is the one thing
that could make a skip read as a failure. The entry's **`title` is not drawn**, though the
manifest carries it — the issue id is what a reviewer looks up, and a title on that line would
read as a task-section heading. And **skipped entries are not counted** in the `**<n> task(s)**`
line: they have no outcome to count, no attempts and no section, because no workspace was
prepared and no container started. A manifest with no `skipped` key, or with `skipped: []`,
renders **byte-identically** to before and contains the word *skipped* nowhere in any letter
case, which is what the guard half of the frozen suite pins against literals of today's output.

`writeManifest` and `byScrutiny` are untouched; the root array already reached `run.json` in its
given order. The frozen suite is `tests/acceptance/repo-1bm/` (32 checks, one file, no child
process). It adds no `scripts/test-*.sh`, so the Docker-free count is unchanged — but the
re-runnable half was extended rather than left frozen (repo-dhp's lesson): `scripts/test-report.sh`
gained an eighth section of nine checks, on its own synthetic manifest for the reason the seventh
gives and one more, that a skipped entry is not a task row and so cannot be added to the first
fixture at all.
It was proven **red without the work**: removing the block, sorting the entries by id, drawing
the title, counting the skips in the task count, drawing the block for an empty array, dropping
either of the block's two empty lines, and moving the block below the task sections — eight
mutations, every one caught, each by the check meant for it. Still unbuilt from the sequence as
this step shipped: the storage tool (`repo-h6w`, `repo-nb4`).

**What a merge still owes, and two host obligations this task could not discharge.** The merge
owes `bash scripts/test-all.sh` on the reference host — in particular `scripts/test-report.sh`,
whose first check shells `npx --yes -p ajv-formats -p ajv-cli` and therefore fails inside a task
container for an environmental reason only (the egress allowlist blocks the npm registry, `npm
error code E403`, before a schema is read at all); everything after it was green in here, and the
manifest it validates is the first fixture, which has no `skipped` key. The schema side was
checked by hand instead: `schemas/run.schema.json` already declares the root `skipped` array and
pins `reason` as an enum of exactly the two strings the host writes, so nothing was owed there —
this task only renders what `writeManifest` already carried. The first obligation is §4.11's
enumeration: **item 9 lists what the report holds per task and names nothing run-level**, so the
report has gained a run-level block its own contract section does not mention — the same gap
`repo-uig` and `repo-yf0` each found one task after adding to an artifact. §4.4 item 4 does
declare it ("names it with the reason in the run log, the run manifest and the report"), so this
is an enumeration that trails its declaration rather than a design that disagrees with the code,
and `DESIGN.md` is outside this task's allowed files. The second is `docs/pipeline-diagram.md`,
likewise outside the list, and it is a *named* sentence rather than a general look: the paragraph
under the Beads state diagram says a skipped task "is named once in the run log and once in the
manifest's root `skipped` array" — true when it was written, short by one place now. `CLAUDE.md`
says task docs phases keep that file current, but the allowed-files list wins where the two
disagree (repo-lh4's lesson), so it is recorded here instead of edited.

**Held-back tests, step six of nine (`repo-ku6`, 2026-12-15): in endpoint mode a held-back set
is now a precondition for launching at all.** Two things landed together, and the first is what
made the second testable.

*The extraction.* The stretch of `main()` from reading the ready queue to writing the report is
now `runQueue(cfg, log, token, gate, startedAt)`, exported from `runner/run.js` and defined just
above `main()`. `main()` builds the pause gate and calls it; on `{ ok: false, error }` — the one
case, an unreadable ready queue — it tears the network down and exits 1 exactly as before, and
on `{ ok: true, manifest, reportFile }` it tears the network down and logs `run finished`. Two
rules travel with the split and are pinned on the source text, because they are what makes the
loop reachable at all: `runQueue` never calls `process.exit` (it *resolves*; what an unreadable
queue costs the process is `main()`'s decision) and it never touches the network scripts, which
reach Docker by name with no seam. `main()` itself stays untestable — it sits behind the
credential gate and the Docker preflight, neither of which has a seam — so the frozen suite
holds only a weak check of its text and the proof of behaviour is an interactive run. Everything
*below* it is now drivable by a Docker-free suite, which is the whole point: `drainQueue`,
`executeTask` and `runOneTask` are still exported and still behave identically.

*The requirement.* In endpoint mode (`cfg.modelEndpoint` present), after the ready queue is read
and **before any task starts**, `runQueue` asks the remote **once** which refs exist under
`refs/pipeline/heldback/`. The question is the new `runner/heldback-required.js`
(`listHeldBackIds(remote, timeoutMs)`, `HELDBACK_QUERY_TIMEOUT_MS` = 60000). A ready task the
answer does not name — compared exactly — is not launched, with the reason
`no held-back tests; required in endpoint mode`; when the check itself failed, every ready task
is skipped with `held-back check failed; required in endpoint mode`. A skipped task is **left
exactly as it was**: no Beads call names it, no workspace is prepared for it, no container
starts for it, and the issue stays `open` for the next run. It is named once in the log (one
error-level line traced to that issue) and once in the manifest's new root `skipped` array, in
ready-queue order, with no row in `tasks`; `schemas/run.schema.json` declares it, optional and
closed, so a default-mode manifest and one written before the requirement existed read
identically. Skipping one never stops the tasks after it. Epics are unaffected. Default mode
asks nothing and skips nothing.

Four decisions in it are the ones a future edit will be tempted to undo, and each is held by a
fixture that is green without it:

- **A failed check is not an empty list.** `listHeldBackIds` returns two shapes on purpose. A
  remote that cannot be asked has said *nothing*; read as "this project holds back nothing" it
  skips every task for the wrong reason and still produces a perfectly plausible manifest. The
  discriminating fixture is the one that looks redundant beside the empty-answer fixture.
- **The question is bounded, and an unbounded build does not hang — it *answers*.** The fixture's
  stand-in `git` sleeps twenty seconds on `ls-remote` and then exits 0 with no output, which an
  unbounded build reads as `ok: true` with an empty list. No elapsed time is asserted anywhere.
  `spawnSync` reports a bound it enforced as status `null` with empty output (`repo-sls`), which
  is why the timed-out case is named explicitly rather than folded into "exit status not zero".
- **Which refs count.** The prefix is matched on the **full** ref name. git lists the branch
  `refs/heads/refs/pipeline/heldback/app-2` for the same pattern, and `refs/pipeline/heldback/app-20`
  is a *different issue's* set; a tail match counts the first as app-2's and a prefix match hands
  it the second. Both decoys are in the fixture (`repo-gvm-note-2`, one layer up).
- **git's own message goes to the run log alone.** It names the remote and whatever the transport
  had to say about this host's plumbing, and neither the manifest nor the report is the place for
  a third party's words about that.

`runOneTask` deliberately does **not** make this check: the earlier frozen suites call it in
endpoint mode against a remote with no held-back ref and require it to run the container, and the
requirement is a *queue admission* decision taken once, not a per-task one. `runner/queue.js` and
`runner/report.js` are unchanged — showing `skipped` in the run report was still unbuilt when
this step shipped, and has since landed (`repo-1bm`, see the entry above). The new
Docker-free suite is `scripts/test-heldback-required.sh`; what it covers and the three mutations
run against it are under **Test suites** below.

**Held-back tests, step five of nine (`repo-lh4`, 2026-12-14):** the held-back verdict is now
**visible in the two artifacts a human opens**, so the fixed Beads sentence written by the step
below finally points at something. In the **run report** (`renderReport`), inside the task's own
section: a `pass` is the single line `- Held-back tests: **pass**` directly after that row's
`- Regressions:` line, because that is all a pass is — one verdict beside the other two, with
the outcome above it unchanged and the pull request opened. A `fail` or an `error` is its own
block directly under the evidence and above every later block a section can have (stuck state,
file-scope block, attempt notes, error): `**Held-back tests failed — outcome overridden, no pull
request**`, or the same with `gave no verdict (<reason>)`, then the output tail in a fence when
there is one. In the **pull-request body** (`buildPrBody`), only a `pass` appears, and only as
that one line after `- Regression suite:` — a `fail` or an `error` overrode the outcome, so
there is no body for them to appear in, and the reason code and the output stay on the host
where §4.4 put them. `runOneTask` hands `publish` the result it already had; that is its whole
diff. A row with no `heldBack` key renders **byte-identically** to before, which is what the
guard half of the frozen suite pins against literals of today's output.

Two things about the output block are deliberate and will look like oversights. It is trimmed
with `String(output).trim()` and otherwise inserted **unchanged** — indentation, interior blank
lines, trailing spaces and tabs all survive — because it is drawn exactly like the verification
evidence block above it, from the same code shape. And **nothing is escaped**: a line of three
backticks inside the output appears as it is, so a Markdown viewer may end the block early
there. The text is still complete in the file, and the existing evidence block has behaved this
way all along; the frozen suite pins it so the two blocks cannot drift apart.

The frozen suite is `tests/acceptance/repo-lh4/` (90 checks across three files; the third drives
the real `runOneTask` to a forge stand-in and compares `PR_BODY` against the body file). It adds
no `scripts/test-*.sh`, so the Docker-free count is unchanged — but the re-runnable halves were
extended rather than left frozen (repo-dhp's lesson): `scripts/test-report.sh` gained a
seventh section on its own synthetic manifest, and `tests/unit/pr-body.test.js` a held-back
section. Both were proven **red without the work**: dropping the pass line, moving it below the
evidence block, dropping the trim, drawing an empty fence for an absent output, dropping the
reason code, and each of the two pass-through links in turn — eight mutations, every one caught.
Still unbuilt from the sequence when this step shipped: the skipped-task block (`repo-1bm`),
the storage tool (`repo-h6w`, `repo-nb4`) and the endpoint-mode requirement (`repo-ku6`) — the
first and last of those have since landed, see the entries at the top.

**Held-back tests, step three of nine (`repo-6c0`, 2026-12-10):** the two steps below built
`runHeldBack` and left it **unreachable from the runner**; it is wired in now, and the
held-back result decides the outcome. `runOneTask` calls it once per task, after the final
file-scope gate and before publishing, and **only** when all three hold: the outcome is
`done` or `partial`, `missingSuccessEvidence` returned nothing, and the gate passed. In every
other case the remote is not asked, Docker is asked to `run` nothing and the manifest row has
no `heldBack` key — a `stuck` task never even has the remote consulted, which is what makes
"it is asked only of a task that has otherwise earned its success" observable rather than a
claim. `absent` and `pass` leave the outcome exactly as it was; `fail` and `error` force
`failed`/blocked from `done` and from `partial` alike, keep `exitCode` as the container
reported it, drop `verifiedCommit`, and relaunch nothing. **It is the second host-side
outcome override and the only one that still publishes**: the branch is pushed where the
remote can be reached and no PR is opened, so the work stays reviewable — unlike the
file-scope gate, where the bytes themselves are the problem.

What the override records is **split, deliberately**. The verdict object goes on the manifest
row as `heldBack`, exactly as `runHeldBack` returned it — reason code, both commits, and the
untrimmed output tail — and `schemas/run.schema.json` now declares it as an optional key of a
task row (closed, `required: ["result"]`, five properties). The Beads issue gets **one fixed
sentence** and nothing else, its own `bd note` and one entry of `attemptNotes`: *HELD-BACK
TESTS FAILED* or *HELD-BACK TESTS GAVE NO VERDICT*, then that the outcome was overridden and
that the detail is in `runs/<runId>/report.md`. The reason code, the output and the held-back
files' names and contents reach **no** `bd` call and no attempt note. That is §4.4's rule,
not tidiness: the held-back set is the half of the specification the agent is not allowed to
read, and the issue is the one artifact a future attempt's container is handed, so a
diagnosis recorded there would hand the next attempt the answers it is being tested on. The
run log is the host's own artifact and carries one error-level line — `held-back result:
fail`/`error`, the reason code, and `outcome overridden to failed` — but never the output,
because run.log gets copied into reports and pasted into chats.

One behaviour changed for tasks with **no** held-back tests, and it is worth knowing before
the next real run: if the remote cannot be asked at that point, the task now ends
`failed`/`blocked` with reason `ref-unreadable`, where before it ended `done` with its branch
unpushed. Silence from the remote is not evidence of absence. The report and PR text the
fixed sentence points at were unbuilt when this step shipped and are built now (`repo-lh4`,
above); for the interval between the two, the detail of an override is in
`runs/<runId>/run.json` (`heldBack.output` on the task's row) and the override itself is in
the run log. Still unbuilt when this step shipped: the skipped-task block (`repo-1bm`), the
storage tool (`repo-h6w`, `repo-nb4`) and the endpoint-mode requirement (`repo-ku6`) — the first
and last of those have since landed, see the entries at the top. The frozen suite is
`tests/acceptance/repo-6c0/` (187 checks across two files, driving the real `runOneTask` with
the real `runner/heldback.js` against a throwaway bare remote); it adds no
`scripts/test-*.sh`, so the Docker-free count is unchanged.

**Held-back tests, step two of nine (`repo-13o`, 2026-12-10):** `runHeldBack` now **always
resolves** — it never throws when called and its promise never rejects — and everything that
is not a verdict is `{ result: 'error', reason }` with one of eight fixed codes:
`ref-unreadable`, `fetch-failed`, `no-tests`, `config-unreadable`, `checkout-failed`,
`container-not-started`, `timeout`, `internal`. The key set per code is the contract, not a
convenience: `commit` is present whenever the remote listed the ref, `testedCommit` exactly
when the Docker `run` command was attempted, `output` by the same 1500-character rule as a
`fail`, and `internal` carries **neither**, however much was already known — an exception the
module did not anticipate is not a position to report facts from. The time cap is `timeoutMs`
or the exported `HELDBACK_TIMEOUT_MS` (900000), **its clock starting when the `run` command
starts** rather than when the function is called, because everything before that is the
host's own preparation; at the cap `docker kill <name>` runs under the same invocation rules
as the `run`, is waited for, and the result is `timeout` whatever the killed process then
reports. Both `heldback-*` folders are removed before the promise resolves, whatever the
result, and `ws.dir` is left exactly as it was; a removal that fails is a `log.error` and
nothing more. `absent`, `pass`, `fail`, the Docker arguments and the invocation rules are
unchanged — `tests/acceptance/repo-gvm/` still passes in full, 68 checks. **Nothing called it
at this point**, still by design; `repo-6c0` has since wired it into the outcome — see the
entry above. The unit suite grew from 52
to 140 checks; what its new fixtures separate, and the mutations run against them, are under
**Test suites** below.

**Held-back tests, step one of nine (`repo-gvm`, 2026-12-09):** the design amendment
(change-log row `held-back-tests`) declared a second, agent-invisible test set run by the
host, to be **built after** in small tasks; nine are frozen and this is the first
implemented. `runner/heldback.js` now exports `runHeldBack(cfg, {ws, issueId, runId,
timeoutMs}, log, traceId)` and returns `absent`, `pass` or `fail` — it asks the remote for
`refs/pipeline/heldback/<issue-id>` by exact name, exports the branch commit's tree and the
held-back commit's tests into two sibling folders under the workspace root, reads
`verifyCommand` from the **fork-point** `pipeline.config.json`, and runs one
`--network none` container with the four credential variables deleted from its environment.
**Nothing called it**, by design; `repo-6c0` has since wired it into the outcome. Four behaviours
were deliberately `repo-13o`'s and were absent at this point — a remote that cannot be
asked, Docker's own exit codes 125/126/127, the time cap (`timeoutMs` was accepted and
ignored), and removal of the two `heldback-*` folders a call leaves behind; **all four are
built**, see the entry above. One rule was already in force here: a remote that could not be
asked never yields `absent` and never yields `pass`. The `--no-local` clone that cannot
carry the held-back commit has since landed too (`repo-7sa`, merged — this paragraph said
`runner/workspace.js` still clones plainly, and it no longer does). Also still
unbuilt from the sequence: the storage tool (`repo-h6w`,
`repo-nb4`) and the report and PR text
(`repo-1bm`, `repo-lh4`) — the endpoint-mode requirement (`repo-ku6`) and both halves of that
report and PR text have since landed, see the entries at the top. The new Docker-free suite is `scripts/test-heldback.sh`; what it
proves beyond the frozen tests, and the eight mutations run against both, are under
**Test suites** below.

**Selected reliability ports (`repo-1h0`, review candidate):** the owner chose current
main as the base. The incoming older branch is preserved, not merged wholesale.
Host done/partial now requires a passing latest attempt, acceptance proof, no
explicit failed/error build, and commits; zero-commit success is failed/blocked.
Task clones use ignored `workspaces/` with an optional root override while keeping
current recovery/cleanup. GitHub PR bodies use an exact UTF-8 host temporary file
outside the clone, preserving current forge/URL/launch diagnostics. GitLab's inline
body behavior is unchanged. Freeze and runtime checks capture up to 64 MiB.
Focused tests cover the three defects with synthetic/no-network leaves.
Windows and Linux validation passed, including unchanged frozen host suites. The
new fixtures reproduce the defects against the unchanged baseline. Full live
model/egress, real forge publication and a real target pipeline were not tested.
This candidate requires review before integration into canonical main.

**Harness follow-ups (`repo-v2x`, `repo-5am`):** e2e uses portable progress copying and
rejects config, runner or copier failures before interpreting task outcomes. It selects
owned Docker resources, refuses occupied names, and removes its generated proxy image
tag at exit. `PIPELINE_PROXY_IMAGE` also supports explicit verification tags; production
keeps its default. Proxy build inputs check out with LF on Windows. The offline
`scripts/test-harness.sh` suite exercises these paths through the real shell functions.
Live GitLab publication still requires a configured disposable project and authenticated CLI.

**V1 host-hook recovery (`repo-rmk`):** The pipeline-owned Claude and Codex write hooks
introduced under `repo-42v` are retired as a V1 admission requirement. Their health
check made the runner depend on host hooks that blocked its own controller, while Codex
desktop tool delivery remained unproven (`repo-2yy`, now deferred). The existing V1
controls remain: frozen acceptance tests, the sealed task container, the verifier and
required build gate where configured, and the host file-scope gate. Existing hosts use
`scripts/uninstall-write-protection.js` to back up settings and remove only those hook
registrations. The separate Beads synchronization Git hooks in `SETUP.md` B3 remain
required.

**V1 is complete and proven end to end.** All 21 build tasks are done. `scripts/e2e.sh`
drives three scenarios (success, bail, tamper) through the real runner, real containers,
the real closed network, and live GitHub with zero interactive input — 32 assertions,
all passing. It opened a genuine pull request on the fixture repo.

**The shadow-mode trial has begun** on a real project. Three runs so far,
two merged PRs, one rejected. Every problem found traced to spec quality, never to the
executor.

## The three repositories

| Repo | Role |
|---|---|
| `Chadleewalker/Multi-AgentPipelines` (this one, public) | the pipeline itself |
| a private `pipeline-fixture` repo | disposable test bed for `scripts/e2e.sh` — you create your own; see `scripts/test-fixture.sh` for what makes one valid |
| a separate private project | the shadow-trial target |

## Shadow trial log

| Run | Task | Outcome | Verdict |
|---|---|---|---|
| shadow-01 | task A — an npm test script | done, 2 attempts | **Rejected.** Green but wrong — see below. |
| shadow-02 | task A re-run after fixing the gate | done, 1 attempt, 84s | Merged (PR #2) |
| shadow-03 | task B — an in-turn undo feature | done, 1 attempt, 300s | Merged (PR #3) |

(Task ids are from the trial project's own Beads database and are omitted here — the
project is private.)

**The finding that matters most:** in shadow-01 the acceptance test invoked `npm test`
from inside `node --test`, so `NODE_TEST_CONTEXT` was inherited and the child run failed
as a nested subtest. The agent wrote the correct one-line script on attempt 1, diagnosed
the nesting correctly in its notes, watched it fail the gate anyway, and contorted the
implementation until it passed. **A green run cannot tell you the spec was good**, and V1
gives an agent no channel to report "your spec is wrong" — it can only comply. That
lesson is now encoded in [`advisors/testability.md`](../advisors/testability.md), which
directs the critic to hunt for self-nesting test invocations, inherited environment
(`NODE_TEST_CONTEXT` and friends), and criteria no script can honestly check.

## Defects the trial found in the pipeline itself

All were invisible to three rounds of design review and appeared within minutes of
real use. All are fixed.

1. **`main` was hardcoded** in three separately-built components. The shadow-trial project
   uses `master`, so every run would have failed at workspace preparation. Now `defaultBranch` in
   `pipeline.config.json`, falling back to asking the remote.
2. **The model was unpinned** — every container took whatever the account default was, so
   runs were not reproducible and quality could drift silently. Now `model: "opus"`, an
   alias resolved at call time, with the **resolved** id recorded in the status file,
   manifest, report, and PR footer. The pin itself has always held; the *record* took two
   further defects to get right — see 5 (never written at all) and 8 (written, but naming
   the wrong model).
3. **A container artifact leaked into a PR** — the `node_modules` symlink the tools create
   inside the container. `.gitignore` matched the directory but not a symlink.
4. **A self-nesting acceptance test** shaped the implementation badly (see above).
5. **CLI noise contaminated both contract artifacts** (`repo-52m`). The CLI printed an
   untrusted-workspace warning ahead of its own output, so the docs phase — which merged
   stderr into `docs-out.txt` and took a raw `tail -c 2000` — led every PR body with the
   warning, and the code phase's whole-file `JSON.parse` failed silently, meaning defect 2's
   resolved model id was in fact never recorded. Fixed at both ends: `pipeline/envelope.js`
   extracts the envelope bottom-up, and the entrypoint seeds the workspace trust flags so
   the warning is not emitted in the first place. (The id it then started recording was
   still the wrong one — defect 8.)
6. **The pause loop had no working bound** (found 2026-07-26 by the full-suite re-run, not
   by a run). `pause.js` capped wait cycles at 96, but `run.js` re-entered `waitForWindow`
   fresh on every pause, so the counter restarted at 1 each time and the stop condition
   could never fire. A container reporting an already-elapsed reset time relaunched on a
   5-second cycle **forever** — the wall-clock budget cannot catch it, because paused time
   is deliberately excluded from it. Fixed: the cycle count carries across relaunches, and
   the cap is now `maxPauseCycles` in `run.config.json` (default 96). Making it
   configurable was part of the fix — while hardcoded, the stop condition was untestable,
   which is exactly why the gap survived three rounds of review and 21 build tasks.
   (The carry now lives on the run-level pause gate rather than in a `run.js` local, and
   the cap counts for the whole run — `repo-i9y`, below. The duplicate hard-coded 96 inside
   `pause.js` went with it: two copies of one default is the same defect waiting.)
7. **The §3.6 In channel was unobservable** (found 2026-07-26 while answering "is memory
   actually updating?"). The channel *worked* — but `exportMemory` returns `{ok:true}`
   for a successful export of **zero** memories, and `workspace.js` logged only on
   failure. So a run could not distinguish "the container received 8 notes" from "the
   container received `(no memories recorded)`"; if `bd memories` ever started returning
   empty, every task would silently lose its context with no error anywhere. The same
   shape as defects 2 and 5, and the rule was already written down in this repo's own
   filed memory (`repo-52m-note-4`: *when scaffolding is deliberately fail-safe,
   something must still assert the artifact is non-empty*). Fixed: `exportMemory` returns
   `count`, `workspace.prepare()` logs it either way and passes it out as `memoryCount`,
   and `attemptNotes` records `memory in: <n>` beside the existing `memory notes: <n>` so
   both halves of the channel are visible on the issue at review time. `collectArtifacts`
   now also copies `memory.md` (and `docs-err.txt`, per `repo-52m-note-2`), so a finished
   run still shows what the container was actually told.
8. **The recorded model named the wrong model** (`repo-wxh`, found 2026-07-26 in run
   `2026-07-26T16-47-15-326Z`). `envelope.js` took `Object.keys(modelUsage)[0]`, but
   `modelUsage` enumerates *every* model the CLI billed and lists the cheap internal
   helper first: both tasks of that run recorded `claude-haiku-4-5-20251001` while
   `claude-opus-5` did 7897 of the 7912 output tokens. The pin was honoured throughout —
   defect 2's *feature* worked and only its **record** lied, in the status file, the
   manifest, the PR footer and the report, which is why nothing looked wrong. Worse,
   `DESIGN.md` §4.3 had codified the first-key rule as a deliberate decision (change-log
   row `repo-52m`), so the constitution agreed with the bug. Fixed at both: §4.3 now
   states an ordered selection rule (pinned alias → sole key → greatest `outputTokens`,
   ties by name → null), the entrypoint passes `${PIPELINE_MODEL:-}` through to
   `flatten`, and the `2>/dev/null` on that call is gone so an alias matching nothing is
   visible in the run log instead of silently falling back.

9. **A new suite was green in the container and red on the host** (found 2026-07-26 by
   the sweep's first real use, minutes after `repo-dhp` merged). `tests/unit/memory.test.js`
   set `NODE_OPTIONS=--require "<path>"`, and on Windows that is the one combination Node
   rejects: it strips the quotes and then treats the backslashes as escapes, so the
   preload never loads, `node` exits 1, and `runner/bd.js` reports **every** stubbed `bd`
   call as a bd failure. 11 of 30 checks red. Verified directly — quoted+backslash fails,
   bare+backslash, quoted+forward and bare+forward all work — and fixed by passing the
   stub path with forward slashes.

   Two things make this worth recording. **No acceptance test could have caught it:**
   `repo-dhp`'s criterion C7 did assert the stub runs through `process.execPath`, and it
   does — but acceptance tests are container-targeted by design, and inside the Linux
   container the path has no backslashes to mangle. The sweep is the only thing that runs
   these suites on the host. And the failure was **misleading, not absent**: a suite that
   cannot execute its own stub reports genuine-looking failures rather than announcing a
   broken harness, which is the same "plausible and wrong" family as defect 8.

10. **Two suites accused the wrong component** (found 2026-07-27 by the sweep, after the
    publication-sanitize work). Both were green the day before, both went red for reasons
    that had nothing to do with what they printed, and both cost an investigation that
    started at the wrong end.

    `test-beads-roundtrip` reported **"new-issue.sh broken when run from the host (MSYS
    path conversion?)"**. `new-issue.sh` was fine. It extracts the new issue id with
    `tail -1`, and `bd` had been upgraded on the host from 1.1.0 to 1.1.2, which prints the
    id followed by a **trailing blank line** — so the last line was empty and `HOSTID` came
    back unset. The suite had never exercised that path before, because until that day
    there was no host `bd` at all and `new-issue.sh` silently took its container branch.
    Two things compounded it: the suite discards the command's stderr, so there was no
    diagnostic to read; and its failure message *names a specific cause* it never actually
    tested, which sent the first three hypotheses (schema migration, `-C` path handling,
    working directory) chasing nothing. Fixed by matching the id's **shape** rather than
    its position — the same rule the agent-log envelope already follows.

    `e2e` reported **"main moved!"**. `main` had not moved. The check compared local `main`
    to `origin/main`, which measures how up to date the clone is, not what the run did — an
    unrelated commit pushed to the fixture repo from another machine failed it. Fixed by
    recording `main`'s SHA after the reset and comparing it after the run, and by printing
    both SHAs when it fails.

    The general lesson is about **assertion honesty**, and it is the mirror of defects 8
    and 9. Those were checks that stayed silent when they should have failed; these are
    checks that failed while naming a cause they had not established. A red suite that
    blames the wrong component is not a cheap false alarm — it spends the investigation
    budget the suite exists to save, and it teaches you to distrust the sweep. An assertion
    should measure the thing its label claims and, when it fails, report the values it
    compared rather than a guess at why.

11. **The sweep reclaimed a live task container out from under a concurrent run** (found
    2026-08-01, in the second real project, after a session had spent its remaining time
    blaming Docker Desktop). A task container died with **exit 137 and zero bytes of log**
    after 6–18 seconds, reproducibly, across four attempts. Preflight passed every time and
    the image ran fine standalone. The diagnosis on the table was the WSL2 VM's memory.

    It was `scripts/test-all.sh`, running at the same time in another terminal. The sweep
    said so itself, in its own summary table, in the column built for exactly this:

    ```
    PASS  test-runner-workspace  20  0:41  reclaimed container 832261f6d5f3 (task-<id>-…-1)
    PASS  test-pause-gate       101  0:01  reclaimed container b15837732930 (<project>-proxy)
    ```

    Nobody read it, because nobody had a reason to open a green sweep's summary while
    debugging something else. The same collision also produced the sweep's one red suite
    (`test-lock`: "1 lock file(s) left in `runs/locks`" — the concurrent run's own lock), so
    the failure was already being reported twice under two unrelated names.

    **`sweep-reclaim.js` is working as designed, and the design is not sufficient.** Its
    header names this case outright — "or a container from a concurrent run" — and claims
    the before/after snapshot diff prevents it. It cannot. The diff proves *absent before my
    suite started*, which a legitimately concurrent run's container also satisfies; combined
    with the `task-` prefix allowlist, that is a `docker rm -f` on live work. Ownership by
    diff answers "did this appear while I was running", not "did I create it", and those are
    the same question only when nothing else is running.

    Three things generalise. **A snapshot diff is not a proof of authorship** — it is one
    only under an exclusivity assumption that nothing enforces. `CLAUDE.md` tells you to run
    suites one at a time and §4.12's lock stops two runs of one project, but nothing stops a
    sweep and a run, which is the pairing that actually happened. **The evidence was
    published and still cost a session**, so "make it visible where a human already looks"
    has a limit: the sweep summary is where a human looks *at the sweep*, and the person
    debugging was looking at a run. A reclamation of something matching `task-` is not
    housekeeping and should be loud on both sides of the collision. And **the symptom named
    no cause at all** — SIGKILL from outside with no log is indistinguishable from an OOM
    kill, which is why the investigation went to the VM and stayed there.

    The durable fix is mutual exclusion between the sweep and any live run, in the same
    place §4.12's lock already lives: the sweep takes a lock the runner respects and refuses
    to start while any `runs/locks/*.lock` is held, and vice versa. Not yet built — see
    `docs/IDEAS.md`. Until it is, **check `docker ps` and `runs/locks/` before blaming
    Docker for a 137.**

## Gotchas that cost real time

- **MSYS path conversion.** Git Bash rewrites container-side paths in `docker` arguments
  (`-w /repo` → `C:/Program Files/Git/repo`). Needs `MSYS_NO_PATHCONV=1` plus `cygpath -m`
  on mount sources. Broke `scripts/new-issue.sh`, which had only ever been tested *inside*
  a container and so never exercised the host path.
- **CRLF looks like tampering.** A Windows host clone applies `autocrlf`, so every file
  differs from its blob inside a Linux container — and the verifier correctly reported a
  clean checkout as *tampered*. Workspaces now clone with `core.autocrlf=false`,
  `core.eol=lf`.
- **A clone from a folder path copies the whole object store.** Git's local optimisation
  ignores reachability, so a commit no ref points at — a held-back test suite under
  `refs/pipeline/heldback/<id>` (§3.1) — arrived inside the workspace's `.git` and
  `git cat-file -e` handed it over. Workspaces now clone with `--no-local` (`repo-7sa`);
  the flag is a no-op for a URL remote. Anything else that clones or fetches from a local
  path is asking for the same thing, and `--filter`/`--depth` are silently ignored there
  too.
- **Bind-mounted workspaces are host-owned**, so git's dubious-ownership guard blocks
  every git call inside the container. The entrypoint marks `$WS` a safe directory.
- **`bd` takes its issue prefix from the working-directory name.** Mounting a repo at
  `/repo` produces `repo-xxx` ids. Mount at a meaningful path (`/fix`, or whatever names
  the project) when running `bd init`.
- **`node --test <dir>/` is broken on Node 22+** (MODULE_NOT_FOUND). Always pass the file.
- **`PIPELINE_BD_CMD` stubs the whole bd layer.** Set it and `runner/bd.js` spawns that
  executable directly with the bare bd argument vector — no `-C` prefix, no host-`bd`
  probe, no Docker fallback — which is how the Docker-free acceptance tests exercise
  `runner/memory.js`. It takes absolute precedence over every other path in `bd()`, so
  **production must never set it**; it is the sibling of `PIPELINE_AGENT_CMD` (§4.3).
  Bounded like every other path since `repo-sls` — a stub that hangs fails the test loudly
  at `bdTimeoutMs` instead of hanging the suite.
- **`bd` can print its whole answer and then never exit**, and two `bd` calls over one
  embedded Dolt database can block on each other forever. Both were seen on 2026-07-28 and
  are why every runner Beads call is now bounded (`repo-sls`, above). If you write a new
  host-side `bd` invocation, put it through `runner/bd.js` — a bare `spawnSync('bd', …)`
  elsewhere is unbounded again, and the failure it produces is a run that parks silently.
- **The Claude CLI writes chatter around its output**, and a warning line on stdout is
  enough to break a whole-file `JSON.parse`. Never parse an agent log as one document:
  `pipeline/envelope.js` scans lines bottom-up for the first that parses to an object with
  a string `result`. The rule is structural on purpose — no list of known warning strings
  to maintain when a CLI upgrade invents new noise. Untrusted-workspace warnings are also
  removed at source: the entrypoint seeds `hasTrustDialogAccepted` /
  `hasCompletedOnboarding` for `$WS` into `$HOME/.claude.json` before the first agent call.
- **Test suites share one Docker network.** Run them one at a time; concurrent runs tear
  `pipeline-net` down under each other and produce meaningless failures. Real runs no
  longer share it (`repo-jur` made the network and sidecar per project), but the suites
  deliberately still use the default pair, so this stays true of them.
- **Never hardcode a timestamp in a fixture.** `test-runner-queue.sh` pinned
  `rateLimitResetAt: "2026-07-26T00:00:00Z"`. It was written at T12, when exit 20 just
  mapped to `paused`; T15 then added the real pause loop and the same constant silently
  became "park for 24 hours", and once the wall clock passed it, "relaunch every 5
  seconds forever". Compute reset times relative to `date +%s`, the way
  `test-runner-pause.sh` always has.
- **Acceptance tests are container-targeted; running them on the Windows host lies.**
  `tests/acceptance/repo-eyn|4gp|52m` drive the `PIPELINE_BD_CMD` / `PIPELINE_AGENT_CMD`
  seams with `#!/bin/sh` stubs, which Windows cannot exec — every seam assertion goes red
  for a reason that has nothing to do with the code. Run them inside `pipeline-base:local`
  (`docker run --rm -v "$(cygpath -m "$PWD"):/w" -w /w pipeline-base:local node
  tests/acceptance/<id>/test.js`), which is where the verifier runs them. Also note
  `node --test` swallows these suites' per-check output — run the file with plain `node`
  to see which assertion failed. **A new seam-driven test must not copy the `#!/bin/sh`
  stub**: write the stub as a `.js` file and point the seam variable at
  `process.execPath` (`tests/unit/memory.test.js` is the worked example), which is what
  makes a suite that runs on the host sweep as well as in the container.
- **`bd ready` empty on the fixture means the last e2e left state behind.** An
  `e2e.sh --keep` run (or one interrupted before teardown) leaves the three scenario
  issues `blocked` and `task/*` branches on the remote, so `test-fixture.sh` fails its
  ready-queue check. `cleanup_remote` + resetting the three issues to `open` restores it.
- **Watch what else is using a port before killing it.** A `node server.js` on :3000 was
  assumed to be a stale server from this project and killed; it belonged to an unrelated
  app on the same machine. Identify the process, not just the port.

## The dogfood queue (planned 2026-07-25, first full PLANNING.md session)

Four tasks specced, critic-reviewed, approved, and frozen for the pipeline to run on
itself. Specs live in the Beads issues; tests at `tests/acceptance/<id>/` (all red by
design until implemented). Its planning snapshot has since been deleted — superseded by
the issues, per PLANNING.md step 5.

| Issue | Task | Prio | Notes |
|---|---|---|---|
| `repo-qyd` | advisor registry + ambiguity/testability/scope charters (§3.5) | 1 | **Done** — `advisors/` (README + 3 planning-critic charters) |
| `repo-zdm` | container-side memory: `memoryNotes` + `status.js note` + prompt (§3.6) | 2 | **Done** — see below |
| `repo-eyn` | runner memory export: `.run/memory.md` + `PIPELINE_BD_CMD` seam (§3.6) | 2 | **Done** — `runner/memory.js`, called from `workspace.prepare()` |
| `repo-4gp` | runner memory filing: `bd remember` after exit (§3.6) | 3 | **Done** — `memory.fileMemoryNotes()`, called from `run.js` after the pause loop |

**`repo-zdm` shipped the container-side half of §3.6.** `status.schema.json` now carries
an optional `memoryNotes` array (max 20 entries, 500 chars each, inline like
`advisories`); `pipeline/status.js note "<text>"` appends one entry, keeping the *head*
of an over-long note and silently dropping notes past the cap so a memory can never
change an outcome; and `pipeline/entrypoint.sh` both injects `.run/memory.md` into the
prompt when the runner has exported one and tells the coding and docs agents how to
propose a note.

**`repo-4gp` closed the loop.** `memory.fileMemoryNotes(cfg, issueId, status)` files each
proposed note through the bd layer as `bd remember <text> --key <issueId>-note-<n>` — the
issue id is the §3.6 audit trail, and because `bd remember` updates a key in place a
re-run of the same issue overwrites its notes instead of duplicating them. The host
re-enforces the schema bounds on the agent-written file (first 20 notes, first 500 chars
each). `run.js` calls it once per task after the pause/relaunch loop, gated to the
terminal outcomes `done|partial|failed|stuck`: never `tampered` (an agent that failed the
trust check does not seed project memory) and never `paused` (not terminal). It never
throws and returns `{filed, errors}`; bd failures are logged and the outcome is untouched,
the same posture as `docsPhaseError`. `queue.attemptNotes` adds a `memory notes: <n>` line
so the §3.6 promotion rule has something to act on at review time. `DESIGN.md` is amended
in change-log row `repo-4gp`: the outcome gate and the host-side re-enforcement of the
schema bounds are decisions about *who may seed project memory* and *how far the host
trusts an agent-written file*, so they now live in §3.6 rather than only in code comments.

## The 2026-07-26 queue (one task, from run artifacts)

Planned from the shadow-run artifacts rather than the backlog.

| Issue | Task | Prio | Notes |
|---|---|---|---|
| `repo-52m` | clean contract artifacts from agent CLI noise (§4.3, §4.11) | 1 | **Done** — `pipeline/envelope.js`, `status.js summary`, entrypoint trust seeding |

**`repo-52m` fixed defect 5 above at both ends.** `pipeline/envelope.js` is the single
reader of the CLI's `--output-format json` envelope: `parse(text)` scans lines bottom-up
and returns `{result, model}` from the first that parses to an object with a string
`result` (`model` selected from `modelUsage` per §4.3 — see defect 8 below; else null),
and `node envelope.js flatten <file> [expected-alias]` rewrites a log to just its result
text while printing the resolved model — a log with no envelope is left byte-identical and
prints nothing, so stubs and caller-supplied commands need no special case. `status.js summary <file>` sets
`changeSummary` from the envelope result, falling back to the raw file when there is none
(trimmed, last 2000 chars); it is the only new writer, and `init`/`attempts`/`append`/
`set`/`note` are untouched. The entrypoint now sends both agent phases through the JSON
path, keeps the docs phase's stderr in `.run/docs-err.txt` instead of merging it into the
file the summary is read from (the code phase's log stays merged — the rate-limit grep
reads it), and seeds `hasTrustDialogAccepted` / `hasCompletedOnboarding` for `$WS` into
`$HOME/.claude.json` before the first call, merging into any existing config and never
touching the token. `DESIGN.md` is amended in change-log row `repo-52m`.

Session learnings: critic panel earned its keep (Task C split in two, unverified `bd`
subcommands caught, an unowned contract — nothing injects memory.md into the prompt —
found and assigned); PLANNING.md step 5 amended — draft specs go to
`docs/planning-draft-<date>.md`, never a scratchpad, so the user has one file to read.

**`repo-wxh` then fixed defect 8** — the follow-on `repo-52m` left behind. `envelope.js`
gains `chooseModel(modelUsage, alias)`, the ordered rule §4.3 now states, and `parse` takes
an optional second argument (`parse(text)` is unchanged, so `status.js summary` and the
frozen `repo-52m` suite are untouched — the `repo-wxh` suite shells out to that suite and
asserts exit 0, since nothing else re-runs it). The `flatten` CLI takes an optional
`[expected-alias]`; an empty or missing one means "no alias", which is the production
default because `${PIPELINE_MODEL:-}` yields `""` on an unpinned run and `""` is a
substring of every key. A supplied alias matching nothing prints a diagnostic naming the
alias and the keys seen to **stderr** and still records the rule-3 choice — stdout stays
the model id alone, so the entrypoint's `$(...)` capture is unaffected. `DESIGN.md` is
amended in change-log row `repo-wxh`. Nothing under `runner/` changed: the manifest,
report and PR footer all read the status file, so they were corrected by the one fix.

## The spec-concern batch (frozen 2026-07-26)

Two tasks frozen together, splitting §3.7 along §10's dividing line: the container writes
the concern, the host surfaces it. They are sequenced, not batched — the runner reads the
ready queue once before the task loop, so the host side cannot run alongside the container
side.

| Issue | Task | Prio | Notes |
|---|---|---|---|
| `repo-1cy` | spec-concern channel, container side: `specConcerns` + `status.js concern` + prompt (§3.7) | 1 | **Done** — see below |
| `repo-dhp` | runner memory unit suite (`tests/unit/`, `scripts/test-runner-memory.sh`) | 2 | Frozen, not yet implemented — `tests/acceptance/repo-dhp/` is red by design |

**`repo-1cy` shipped the container-side half of §3.7.** `status.schema.json` now carries
an optional `specConcerns` array (max 5 entries, 1000 chars each — deliberately *not* the
`memoryNotes` numbers: a concern is rarer than an insight and needs more room to be
actionable), and `schemas/examples/status.valid.json` carries one so
`scripts/test-status-schema.sh` exercises the field against a real validator on the host.
`pipeline/status.js concern "<text>"` appends one entry with the same mechanism as `note`
— head-truncating, replacing a malformed array, and silently no-opping past the cap so a
concern can never fail a task. Both entrypoint phases now tell the agent the channel
exists *and* that it cannot change the outcome; the frozen test asserts those literals
against the **generated** `.run/prompt-<N>.md` and `.run/prompt-docs.md`, never against
`entrypoint.sh` source, because a shell comment would satisfy the latter while leaving the
agent never actually told. `CLAUDE.md`'s container section carries the same line beside
the `status.js note` guidance. Nothing in the control path moved: the evidence-only
invariant is enforced by an acceptance check that drives a failing run to exit 10 with a
concern recorded, and that diffs `pipeline/verify.js` and all of `runner/` against the
fork point.

**The host side shipped** (change-log row `spec-concern-surfacing`, 2026-08-01). A concern
now reaches all four surfaces §3.7 names: a count on the attempt log, the array on the
manifest, and a `⚠ Spec concern(s) raised (n)` block quoting every entry verbatim in both
the run report and the PR body — **above the change summary in each**, because a concern
cannot change an outcome and therefore rides on whatever the task scored, and `done` sorts
last. `scripts/test-report.sh` covers both renderers and pins the invariant that matters:
a first-try `done` carrying two concerns still sorts dead last, so the channel stayed
evidence and did not become a soft gate.

What it cost to find out: the channel was declared 2026-07-26 and half-built, and the
first real concern any run has raised — 2026-08-01, on a private target — landed in the
status file and stopped there. Nothing a reviewer opens carried it. It surfaced only
because someone read `status.json` by hand, and its content was a freeze-gate hazard worth
having: the frozen test required one member name to be answerable as a method *and* as a
property, which the target language cannot do from one class, and the agent measured that
the method-only reading hung the engine when the value was iterated rather than erroring.
That spec would have timed the runner out instead of reporting red.

## Change-log rows are identified by a slug (`repo-006`, 2026-07-26)

**The collision that forced it.** Merging PRs #10, #11 and #13 in one sitting, two of the
three claimed the same change-log version. Neither agent did anything wrong: each forked
from a base where that number was free, numbered its own row, and the clash only existed
once both landed — so the rows were renumbered by hand at merge, for the second time (the
`repo-qyd` row records the first). A version number is a *global* identifier assigned by a
*local* actor, which cannot be unique by construction, and the pipeline is built to run
tasks in batches that touch this doc.

**The fix moves identity to where it is already unique.** §12's table gained a `Ref`
column — `| Date | Ref | What changed | Why |` — holding a kebab-case slug. A row written
by a pipeline task takes that task's issue id (`repo-52m`, `repo-dhp`); the host assigned
it before the container started, so no agent invents its own identity and two agents
cannot collide. A row from an interactive session takes a short descriptive name
(`default-branch`, `readiness-bar`). All 26 pre-existing rows kept their date and their
"why" verbatim; only the leading version token moved out of the what-changed cell. Version
numbers *inside* a row's prose stayed — they record what was true when the row was
written, and several rows cross-reference each other by the old numbers.

**Citations are pinned.** The literal phrase change-log row followed by the slug in
backticks — change-log row `repo-52m`. Without a marker phrase nothing can distinguish a
citation from ordinary hyphenated prose or from a Beads memory key like `repo-52m-note-4`;
this file alone holds well over a hundred kebab-case tokens, and a bare date matches a
slug regex too. The four version citations that were here (in defect 8 and in the
`repo-4gp` / `repo-52m` / `repo-wxh` write-ups) now use that form.

**`scripts/test-changelog.sh` keeps it from drifting back**, and it is where the value is:
a convention with nothing enforcing it lasts until the next batch. Deliberately left
alone, and said so in the §12 preamble: the version citations in `runner/memory.js`,
`pipeline/verify.js`, `scripts/test-verifier.sh` and `scripts/test-base-image.sh` (the
task could not touch those trees), and the doc-level version in `DESIGN.md`'s header — the
*document* still has a version, its *rows* no longer do.

## The runner skips epics (`repo-4l8`, 2026-07-26)

Beads hierarchy (`bd create -t epic`) was being ignored, and ignoring it is unsafe. Two
facts verified against `bd 1.1.0` in a throwaway database, not read from documentation:
`bd ready` returns **the epic itself**, ranked among its children, and closing every child
leaves the parent **open and ready**. An unfiltered runner would therefore clone a
workspace for an issue with no acceptance criteria, and would do it again on every
subsequent run for the life of the repository. §3.1 and change-log row
`epics-group-never-run` declared the filter before it existed; this task built it.

`queue.readyQueue()` now partitions the ready list: entries whose `issue_type` is `epic`
go to `skipped`, everything else survives in the unchanged priority-then-FIFO order.
**Excluded by name, never by allow-list** — `bug`, `feature`, `chore` and `decision` all
still run, because admitting only `task` would make a legitimately-typed issue carrying a
full spec vanish from every run with nothing to say why, which is the silent-failure
family defects 7, 8 and 9 are all instances of. And it **fails open**: an entry whose
`issue_type` is absent, null or empty string is kept, since failing closed on a missing
field would drain nothing at all against an older `bd` — the catastrophic direction.
Note `bd ready --json` returns no `parent_id` (that appears on `show`/`create` only), so
the type is the only field the filter can use, and it is the one it wants.

**The queue-summary line is now a function**, `queue.queueSummary(issues, skipped)`, and
this is the reusable part. `run.js` reaches that line only after `loadToken` and the full
Docker preflight, and `--dry-run` returns before the task loop — so a test running inside
a task container could never execute it, and the skip announcement is precisely the thing
a filter that removes work silently must not get wrong. Extracting the string-building
made it testable at all; the same move `repo-dhp` made with `shouldFileMemory`, for the
same reason. The historic prefix is load-bearing (`scripts/test-runner-queue.sh` greps
`ready queue: <n> task(s) — ` at six sites, `(empty)` when there are none), so both new
clauses — `skipped <n> by type:` and `running <n> non-task:` — are **appended** after it,
never woven into it. Each names the id *and* the type, because "skipped 1" tells a
reviewer nothing they can act on.

Coverage splits along the Docker line, deliberately: `tests/acceptance/repo-4l8/` drives
the filter and the builder through the `PIPELINE_BD_CMD` seam with a `.js` stub spawned
via `process.execPath` (never a `#!/bin/sh` one — that is defect 9's EFTYPE trap), and the
Docker suite `scripts/test-runner-queue.sh` remains the only thing that proves the line is
actually emitted at run time.

## Network and proxy are per project (`repo-jur`, 2026-07-30)

Two runner processes against different projects used to destroy each other's plumbing.
`pipeline-net` and `pipeline-proxy` were constants in `scripts/pipeline-net.sh` and again
in `scripts/egress-check.sh`, so the `network` / `proxyName` fields already sitting in
every `run.config.*.json` reached the task container (`runner/container.js`) and nothing
else. Starting a second run ran an unconditional `docker rm -f pipeline-proxy` — the first
run's only route to Anthropic — and finishing either run removed the network and the
sidecar for both. **Neither failure announced itself**: the surviving run simply lost its
plumbing, and its agent started failing in ways that read as the model's fault.

Both scripts now take `PIPELINE_NET`, `PIPELINE_PROXY` and `PIPELINE_PROXY_PORT` from the
environment — the idiom `BASE_IMG` already used there — each **defaulting to today's
value**, which is what keeps the dozen Docker suites that hard-code those names in their
cleanup traps green without an edit. `runner/preflight.js` is the only seam that sets
them: `networkUp(repoRoot, cfg, log, traceId)`, `networkDown(repoRoot, cfg)` and
`egressCheck(repoRoot, cfg)`. The gate moving with the run matters as much as the
container did — an egress check that passes against another project's network proves
nothing about this one.

Where the names come from is the part worth remembering. A shared *default* is the same
bug one step back, so `network` / `proxyName` were **removed from `DEFAULTS`** rather than
kept as a fallback: when a config names neither, both are derived from the project segment
of the config file's own name (`run.config.<project>.json`), sanitised to one lower-case
DNS label — DNS, not merely Docker, because the proxy name is the host part of every
container's `HTTPS_PROXY`, so an underscore or a capital fails at run time inside the
container where no host-side check is watching. Derivation is a **pure function of the
file name**: a pid-, clock- or random-derived name passes every uniqueness check and then
orphans the network, because teardown computes a different name than setup did. A lossy
sanitisation is pinned with an 8-hex digest of the original, so two project names that
reduce to the same label still get different networks. A bare `run.config.json` — what the
runner's own suites generate — has no project segment and keeps the historical pair, which
is the other half of why the suites stay green; running two projects at once therefore
means naming each config `run.config.<project>.json`, and `run.config.example.json` no
longer pins either field. The proxy **image** tag `pipeline-proxy:local` stays shared
(identical content per project) and the allowlist is untouched: names move, policy does
not (hard rule 6).

This is several independent runner processes, one per project, each still a sequential
loop over its own queue — **not** the intra-run parallelism of §7 (change-log row
`parallelism-v2`), which is still out of scope.

The runner half of it stays covered by `scripts/test-network-names.sh` (Docker-free, see
the test-suite section); the scripts' own defaults are covered where they always were, by
the Docker suites that run them for real. **The host sweep is the obligation this task
cannot discharge from inside a container**: `bash scripts/test-all.sh` is what proves the
dozen suites that hard-code `pipeline-net` in a cleanup trap are still green.

## One run per project, enforced (`repo-os9`, 2026-07-31)

`repo-jur` above made two *different* projects independent. It did nothing about starting
the *same* project twice, which is then the remaining way to corrupt a run — and it is the
easy mistake to make, because **the second run looks like it starts normally**. There is no
clash to notice: both runners read Beads' ready list, both can claim the same issue, both
push a branch for it. The sole-writer rule (DESIGN.md §4.10) assumes one writer, and two
runners on one queue quietly break it.

So a run now takes a lock on its target repo. `runner/lock.js` is `acquire(repoRoot,
targetRepoPath, runId)` and `release(repoRoot, targetRepoPath)`, the file lives under the
git-ignored `runs/` directory beside the sweep lock `scripts/test-all.sh` already takes,
and a second run is refused by name — naming the project and the run holding it, exit
non-zero, nothing created.

**"First gate" is the load-bearing part, not "early gate."** `preflight` takes the lock
ahead of the Docker probe. Every other gate either shells `docker` or writes to Beads, and
the Beads one is the reason: a refusal arriving after the stale-issue sweep has already
reset another *live* run's `in_progress` issues back to `open` has not refused anything
useful — it has corrupted the run it was trying to protect. Being first is also what makes
the refusal free of cleanup (no network, no sidecar, no container, no Beads write) and what
makes the whole thing testable with no Docker at all, which is why the frozen suite can
drive the real `runner/run.js` end to end from inside a task container.

Two details are where the design actually is:

- **Identity is the repo, not the string it was spelled with.** The path is canonicalised —
  trailing separator folded, the Windows separator flip and case folded, symlinks resolved
  where they resolve. Configs write `targetRepoPath` with forward slashes while `path.join`
  produces backslashes, so on the reference host a drive-letter path spelled each way is
  one repo. A lock keyed on the raw string passes every other check and fails the one case
  it exists for: a second config, written by hand, naming the same repo differently.
- **A dead holder is taken over, and the takeover says whose lock it seized.** A lock left
  by a killed run must never block the machine forever. Deciding "dead" takes more than a
  pid: `process.kill(pid, 0)` reports a recycled or foreign pid as **alive** (EPERM counts
  as alive), so a pid-only record refuses to take over after a reboot — which is exactly
  the block-forever it was supposed to prevent. The record carries the process start time
  where the OS exposes one (Linux `/proc/<pid>/stat` field 22 — exact, so a recycled pid is
  decidable rather than merely improbable) plus the host's uptime counter, which only
  resets at boot. Where a platform proves neither, a pid recycled *within* one boot reads
  as still held, deliberately: a spurious refusal is visible and recoverable, a spurious
  takeover puts two runners on one queue. And the log line names the displaced run id,
  because a bare "took over" cannot be told apart from an implementation that reports one
  every time.

Release is **not** registered inside `acquire`, which looks like an omission and is not: a
crashed run has to leave its lock behind for the next run to seize, and that takeover is
the only protection when a process dies without running handlers. `run.js` registers the
release against process exit at the moment the lock becomes ours, so the queue-read abort,
an unexpected throw and the normal end all free the project; `preflight` releases on each
of its own later failures. Operator stop is out of scope by the same reasoning the frozen
suite states: Node on Windows cannot catch a signal delivered to a spawned child, so a
release-on-signal test could never pass in the host sweep — takeover covers that case
instead. `release` removes only a record that says it is ours, so a refused run cannot free
the lock it was just refused by and hand the project to the third run to ask.

**The host obligation this task cannot discharge from a container:** `bash
scripts/test-all.sh`. Every Docker suite that runs `node runner/run.js` now passes through
a new first gate, several of them several times against one target repo, and only the sweep
proves that release-then-reacquire holds for all of them on the reference host.

## The pipeline built real features unattended (2026-07-30/31)

**The first sustained production use, and the thing the whole design was for.** Eight tasks
were specced, frozen and run against one target project across four batches. **Every one
returned `done` on the first attempt** — no `tampered`, no `stuck`, no second attempts. The
target's acceptance suite went from 262 tests to 317, and its own checklist from 12 ticked
items to 20, with every line of implementation written by a container agent against tests it
could not edit.

What that exercised, all of it built the same day: the frozen-path lint before any critic, the
freeze gate proving each suite red before it could judge anything, the mandatory testability
pass, per-project networks, and the memory round trip (104 notes exported into the first run,
146 by the fifth).

**Three defects were found by scaffolding rather than by anyone noticing** — the design's
central bet, paying out again:

1. **The freeze gate blessed a suite that never ran.** A frozen suite carried a parse error; the
   target's runner exited 2, which its own header documents as *broken harness* rather than
   *failed test*. The gate compared only "real non-zero" against "control green" and called it
   RED. **The control cannot catch this by construction** — it proves the harness works on
   *other* tests, so a suite whose own script fails to load leaves the control perfectly green.
   Fixed: a real exit above 1 with a green control is now `indeterminate`. The first fix put the
   check before the control check and preempted the empty-probe guidance; the suite caught that
   too. See the change log.
2. **The empty-directory control was wrong in the worst direction.** It survived every stubbed
   test and died on the first real `verifyCommand`, because a good runner *should* fail on "no
   test files found". The better the target's runner, the more surely the probe fails — so the
   gate would have answered `indeterminate` for every well-built project. The control is now a
   trivially-passing test committed per project.
3. **The frozen-path lint fired on a real spec**, matching a frozen path inside a test comment.
   True positive by the rule, false positive by intent. Dispositioned *rejected, with reason* —
   which is exactly why that check reports rather than gates.

**Batching works, with one caveat that is now measured.** File ownership stated in each spec's
constraints prevented every code collision across four batches. The documentation phase collided
every single time, because every task edits the target's design doc, README and spec file — and
that is the finding parallelism has to answer. `docs/parallelism-findings-2026-07-31.md` records
the measurements, including that the speedup is bounded by the slowest task and the variance
across comparable tasks is 3.6×.

**What this does not prove.** Every task here was drafted by one context that also wrote its own
criteria and reviewed them against the testability charter itself, because no independent
context was available. That is weaker than §3.2 asks for, and the panel's value came precisely
from being unprimed. Eight-for-eight on specs reviewed by their author is a claim about the
execution half of the pipeline, not about the planning half.

## Intra-run parallelism, planned 2026-07-31 (three tasks, three batches)

The §7 concurrency knob was planned against `docs/parallelism-findings-2026-07-31.md`. The
session opened intending to freeze **one** hard parallelism task alongside `repo-sls`. The
critic panel returned `concerns` from all three charters — **30 findings** — and two were
premise-breaking rather than cosmetic, so the shape changed twice mid-session.

| Batch | Issue | Task | State |
|---|---|---|---|
| 1 | `repo-sls` | bound every runner `bd` call | **frozen**, ready |
| 1 | `repo-os9` | refuse a second run against one project | **built** (above), pending the host sweep |
| 1 | `repo-sls` | bound every runner `bd` call | **shipped** 2026-07-31, passed on attempt 1 (below) |
| 1 | `repo-os9` | refuse a second run against one project | already frozen, ready |
| 2 | `repo-teq` | the bounded worker pool (the `concurrency` knob) | **shipped** 2026-07-31, passed on attempt 1 (below) |
| 3 | `repo-i9y` | park the whole run, not each task | **shipped** 2026-07-31, passed on attempt 1 (below) |

**The two findings that changed the plan**, both worth keeping because both are about *how the
batching discipline fails*, not about parallelism:

1. **The claimed file-disjointness was false, and the first draft resolved it in the wrong
   direction.** `repo-sls`'s approved criterion is "the bound is configurable with a documented
   default"; §4.12 puts every production tunable in `run.config.json`, which is
   `runner/config.js` — which the parallelism task also owned. The draft "resolved" the clash by
   demoting `repo-sls`'s knob to an environment variable, and `PIPELINE_*` is reserved for test
   seams. That is batching convenience bending the configuration contract, and the scope critic
   named it as such. The fix was to stop batching them: `repo-sls` runs first, alone, keeping
   its field. **File ownership stated in a spec is only worth something if the statement is
   checked** — this one was asserted by the drafter and was wrong.
2. **The parallelism task was two tasks.** The pool and the run-level park pass and fail
   independently. The argument for keeping them together — "the intermediate state is unsafe,
   because N tasks would each run their own pause loop" — did not survive inspection: the knob
   is opt-in and defaults to 1, so `main` is never in that state unless someone asks for it.

**The finding that mattered most is a testability one, and it generalises.** Five of the six
original criteria described `runner/run.js`'s task loop, and **nothing Docker-free can execute
that loop**: `run.js` calls `main()` at module scope, and `main()` sits behind `loadToken` and a
Docker preflight that always fails in a task container. Frozen as written, those criteria could
only have become greps of `run.js`'s source — which every previous task that touched `run.js`
already conceded in writing (`repo-4l8` F6, `repo-iok` A3-weak). So `repo-teq` now carries an
explicit constraint: **the scheduler is an exported function and `main()` is guarded behind
`require.main === module`.** The critic's alternative — a `PIPELINE_SKIP_PREFLIGHT` seam — was
rejected: a production flag that skips the egress gate is a hard-rule-6 hazard.

Two more that are the "assert the artifact is *right*" rule biting again, in a new place —
**assertions that cannot fail**:

- *"No two `bd` invocations overlap"* was a criterion. It cannot fail: `spawnSync` blocks the
  event loop, so in a single-threaded runner no serialisation and full serialisation both pass.
  It was a property of the *runtime* asserted as a property of the *code*. It moved to
  `repo-sls` as the constraint that actually protects it — **the bound must keep `bd()`
  synchronous**, never an async spawn — because that synchrony is what the sole-writer rule will
  rest on the moment a worker pool exists.
- *"A container already running is not killed"* was a criterion. `PIPELINE_EXEC_STUB` replaces
  the entire function that owns the kill timer, so no Docker-free test has an implementation it
  could contradict. It is a host obligation now, not a check.

**Blast radius nobody had counted.** Three runner Docker suites make **50 literal `grep -q`
assertions** against log strings `run.js` and `pause.js` emit, and four frozen acceptance suites
assert that `fileMemoryNotes`, `queueSummary` and `shouldFileMemory` appear on non-comment lines
of `run.js`. This repo declares no `regressionCommand` and nothing re-runs a frozen directory,
so a loop restructure can invalidate all of it silently. `repo-teq` carries those identifiers as
a constraint *and* as a guard criterion; the log-string repair is a named host obligation.

**`repo-sls` is frozen** at `tests/acceptance/repo-sls/` (28 checks; freeze gate RED against a
green control, 2 guards declared and verified). Two results there were fixed rather than
accepted, both the panel's own lesson applied to the tests themselves: a guard failed because
Node resolves `argv[1]` to an absolute path under `--require`, so the assertion was measuring
the harness rather than the seam; and `an explicit bdTimeoutMs wins` passes *today*, because
`loadConfig` spreads unknown fields straight through — the discriminating half of that criterion
is the **default**, not the override.

**What is not frozen, deliberately.** `repo-teq` and `repo-i9y` have approved intent and no
tests. Neither can run until the batch before it merges, and freezing tests weeks before the run
that executes them is how suites go stale (the T12 failure — three staleness bugs in a suite
nobody re-ran). Their acceptance tests get written in the planning session immediately before
their own run, which is PLANNING.md's rule and the same posture `repo-iok` and `repo-sls` itself
have held since 2026-07-28.

## Every runner `bd` call is bounded (`repo-sls`, 2026-07-31)

Batch 1's first task ran and passed on attempt 1. `runner/bd.js` had called `spawnSync` with
no `timeout`, so a `bd` that never returned parked the run forever — observed twice on
2026-07-28 (complete JSON output printed, process never exited; and two calls over one
embedded Dolt database blocking on each other). The sweep harness killed four suites at 900s;
a real run has no such backstop, and the worst window is *after* the container exits, where
the `bd remember` / finish pair runs — a hang there strands finished work with the issue still
`in_progress` and the outcome unwritten.

- **One builder, every spawn.** `spawnOptions(cfg)` is exported from `runner/bd.js` and every
  `spawnSync` in the module is constructed from it — including both host-`bd` probes in
  `hostBdSpec`, because a probe that hangs parks a run exactly as a call that hangs does, and
  because a Docker-free test can only execute the `PIPELINE_BD_CMD` branch. `killSignal` is
  `SIGKILL`: a bound a wedged process can decline to honour is not a bound.
- **`bdTimeoutMs` in `run.config.json`**, default 60000, validated by `loadConfig` as a
  positive whole number in the same error shape as `maxAttempts` and `maxPauseCycles`, and
  present in `run.config.example.json`. A config field, not a `PIPELINE_*` variable — that
  namespace is test seams only, and the planning session's first draft demoted it to an
  environment variable purely to keep two tasks in one batch (above).
- **Loud, never silent.** A timeout returns status 124 with stderr naming the bound and the
  field that set it, so `bdJson` yields `ok:false` with that text and cannot be mistaken for a
  successful empty query — the distinction this whole change exists to preserve. No caller
  changed: every one of them already handles a non-zero status the way §4.11 requires.
- **`bd()` stays synchronous, and that is now written down** (§4.10, change-log row
  `repo-sls`). `spawnSync` blocking the event loop is what stops two `bd` calls interleaving
  over one embedded database; an async rewrite would delete the sole-writer guarantee silently,
  at exactly the moment `repo-teq`'s worker pool starts running tasks concurrently.

`repo-teq` is what this unblocks — it is also why the bound shipped first: under `spawnSync`
one hung call stalls *every* concurrent task, not one, and concurrent access to a single
embedded Dolt database is precisely the load that produced the original hang.
## Four more tasks, and the first task the panel sent *out* of the pipeline (2026-07-31)

**Four tasks, four `done`, all on attempt 1** — `repo-sls` and `repo-os9` here (PRs #19, #20),
two tasks on the target project (two more PRs). Active times 7, 17, 25 and 26 minutes. No
`tampered`, no `stuck`, no second attempts, and no spec concerns raised.

**The panel is now 12 for 12.** Four critics ran over three draft specs and returned 54 findings,
every one `concerns`. Two were the "gate that cannot fail" family this repo keeps meeting:

- The glint spec's determinism criterion compared **two instances of the same build**, so it could
  only ever catch a perturbation that *depended on being polled*. An unconditional change to the
  flight moves both instances identically and leaves the criterion green. Fixed by capturing golden
  values from the fork point during the planning session and asserting against those — the only
  expected value in the file that does not come from the implementation under test.
- The literal audit's headline criterion was "the checker reports nothing against the tree". The
  same task writes both the checker **and** the allowlist it is measured against, so whatever the
  checker cannot see is not in the allowlist and is therefore not a violation: a `violations()`
  returning `[]` unconditionally passed it in full. Fixed by running the checker with the allowlist
  **taken away** and requiring findings the frozen test names independently.

**A task whose output is data rather than code does not belong in the pipeline.** The pacing-grid
task was withdrawn mid-session and done interactively instead. Both critics reached it
independently: after its scope was cut it wrote no code at all, and its acceptance floors ("at
least 6 rows landed") were *predictions about a grid nobody had flown* — so had reality returned
five, no honest implementation could pass and the cheapest route to green was fabrication in the 52
rows nothing re-checked. Flying it took 8.5 minutes and produced three findings nobody had. The
general rule: **if a spec's criteria can only be checked by re-running the tool that produced the
artifact, the planning session should run the tool.** That is what an earlier measurement task already did, and this
is the second instance.

**A new gotcha, and it can make a suite permanently unfreezable.** A frozen test necessarily names
files the task has not written yet. Calling `load()` on one makes the engine print a resource-load
error, and the target's `run-acceptance.sh` reads that output as **BROKEN HARNESS (exit 2)** rather
than as a failing test — so the suite reports "could not run" forever and the freeze gate refuses
it, with a symptom that looks like a parse error that is not there. Probe with
`FileAccess.file_exists` first. This is the same family as STATUS defect 9: a harness that cannot
run reporting something other than "I could not run". Recorded in that project's
`tests/acceptance/README.md`, where the next test author will look.

**The batch collision was predicted, priced, and happened exactly as written.** The planning draft
said the audit could go red on a correct merge if a sibling introduced a new literal, and named the
fix as three allowlist rows rather than a config change. It did, and it was. Verified by merging
both branches locally and running the **full** tree — 372/372 acceptance, 120/120 regression — which
is the obligation no task's own verifier can discharge.

**Blocked, and it is the only thing blocking:** `gh pr merge` is denied by this environment's
permission classifier, so both of this repo's PRs and both of the target's are open. The four remaining issues here
(`repo-teq`, `repo-i9y`, `repo-diy`, `repo-ixa`) were blocked *and* unfrozen, and `repo-teq` genuinely
builds on `repo-sls`, so nothing further could run until those merged. `repo-teq` and
`repo-i9y` have since been frozen and shipped, in that order (both below); `repo-diy` and
`repo-ixa` are still blocked and unfrozen.

## The bounded worker pool (`repo-teq`, 2026-07-31)

Batch 2's task ran and passed on attempt 1. `run.config.json` now carries **`concurrency`**,
default **1** and capped at a literal **3**, and one runner process works that many task
containers of its project at once instead of a strict `for` loop. Default behaviour is the
sequential loop unchanged; §4.12 carries the full amendment and change-log row `repo-teq` the
reasoning.

- **`drainQueue(issues, taskFn, concurrency)` is exported from `runner/run.js`**, and
  `main()` is now behind `require.main === module`. That guard is the whole reason any of
  this is testable: `main()` sits behind a token load and a Docker preflight that always fail
  in a task container, so before it, five of this task's six criteria could only have become
  greps of `run.js`'s own source — which is what every previous task touching that file
  conceded in writing (`repo-4l8` F6, `repo-iok` A3-weak). The rejected alternative was a
  `PIPELINE_SKIP_PREFLIGHT` seam, i.e. a production flag that skips the egress gate.
- **Results come back in ready-queue order, not completion order.** N fixed workers pull from
  one shared cursor and write into their own index. The frozen suite drives it with inverted
  durations so the last-queued task finishes first — the naive append-on-completion, which is
  what anyone would write, fails that and nothing else would have caught it.
- **The execution seam had to stop blocking the event loop.** `executeTask`'s
  `PIPELINE_EXEC_STUB` path was `spawnSync`, which serialises every stubbed task and makes
  concurrency **unobservable to exactly the Docker-free suites that must prove it**. It is
  `spawn` now, with the `bash <stub>` invocation, the four environment variables and the
  `124 -> killed` mapping all unchanged, because three Docker suites depend on them and none
  of them can run in a container.
- **Concurrency is asserted by rendezvous, never by wall clock.** The fixture cannot complete
  unless N task bodies are genuinely in flight, and the same fixture at concurrency 1 must
  record the give-up marker — which is what makes the check discriminating rather than
  something an unbounded pool also passes. A timing margin would flake on a loaded machine.
- **What it deliberately did not do:** the rate-limit park stayed per task — `repo-i9y`
  (below) has since made it run-level, so at
  depth > 1 N parked tasks each ran their own pause loop against one shared subscription
  window — wasteful, not corrupting, and unreachable at the default, which is what made
  shipping the pool first safe. `prepare()` and `publish()` stay synchronous and serialise
  the workers for their few seconds; the accepted consequence is a wall-clock kill timer
  firing a few seconds late while a peer is cloning.

**The blast radius held.** `fileMemoryNotes`, `queueSummary`, `shouldFileMemory` and the
literal `exitCode !== 20` all survived a restructure that moved the entire task body into a
new function — four frozen acceptance suites and one Docker suite assert them against
`run.js` source, and nothing re-runs a frozen directory, so a guard criterion that was green
*before* the change is what carried them.

**Host obligation, unchanged from what the planning session named:** the three runner Docker
suites make 50 literal `grep -q` assertions against log strings `run.js` and `pause.js` emit,
and no Docker-free suite can see them. Run the sweep on the reference host after this merges.
A real run at concurrency > 1 is also still unproven — that needs a daemon, an image and a
Beads database, and it is the first thing to try on a daytime batch of small tasks.

## The run-level rate-limit park (`repo-i9y`, 2026-07-31)

Batch 3's task ran and passed on attempt 1, and it is the other half of §7. A usage limit
is a property of the **subscription window**, not of a task, so with `repo-teq`'s pool in
place N parked tasks were N uncoordinated sleeps against one window, each with its own cap.
`runner/pause.js` now exports **`createPauseGate(cfg, log, opts)`**; `runner/run.js` builds
exactly one gate in `main()` and hands it to every `runOneTask(cfg, issue, log, token, gate)`,
and `waitForWindow` is no longer called from `run.js` at all. §4.7 and §7 are amended and
change-log row `repo-i9y` carries the reasoning.

- **One shared wait, and joining never extends it.** The first exit 20 of the run opens the
  wait on *that* task's reported reset time; a later reporter joins the one in flight. The
  join decision is made **synchronously on entry, before any await** — that is the whole
  mechanism, because N containers hitting the limit in the same tick must find one wait
  between them, and an `await` before the check gives each of them its own. If the window
  is still closed when the wait ends, the relaunched tasks exit 20 again and open a fresh
  one: self-correcting, and bounded by the run-level cap rather than by N per-task caps.
- **Park means admit no new work, never kill what is running.** §7's original wording read
  as parking live containers. It does not: killing one discards agent work that may be
  minutes from finishing and spends wall-clock budget for nothing, and a container whose
  window is genuinely closed hits the limit and exits 20 by itself, joining the same wait.
  The frozen test judges this from an events array — peers finish with their own results
  while the gate is closed, and the held task records no start until it reopens.
- **The counter is read from `result.pauses` and from nowhere else.** `waitForWindow`
  resolves `{resumed:true, pauses:n}` **or** `{resumed:false, reason}` — and the failure
  branch carries **no count**. `run.js` had been papering over that with
  `waited.pauses || waitCycles`. The gate takes a missing count as "nothing new to report"
  and leaves `gate.cycles` exactly as it was: never `NaN`, never reset to zero. A
  `resumed:false` also exhausts the gate. `pause.js`'s duplicate hard-coded `96` now defers
  to `config.js`'s `DEFAULTS`, and its comment claiming "deadline exceeded / operator stop"
  stop conditions is gone — those never existed; the cycle cap is the only one.
- **Two quantities were both called `pauses`, and they stay separate.** `pause.js`'s means
  *wait cycles* and is now run-level; `run.js`'s local means *relaunches*, stays per task,
  and is what the manifest row reports — `runner/report.js` and `schemas/run.schema.json`
  read that field and neither was this task's to touch. The log line still renders as
  `rate limit hit (pause 1)`, because `scripts/test-runner-pause.sh` greps the **digit** and
  a run-level count logged in the per-task slot would slip past a prefix match.
- **Admission sits before `claim()`, which is what splits the two populations.** *Parked* —
  launched, exited 20, waited, gave up: issue stays `in_progress`, normal `paused` row,
  unchanged. *Refused* — the cap had already fired, so it never launched: no `bd`
  subcommand is invoked **at all**, so the issue stays `open` for the next run. It still
  resolves a synthesized `{issueId, outcome:'paused'}` row, because `main()`'s
  `.filter(Boolean)` would otherwise erase it from `run.json` entirely — a silent hole in
  the record of an unattended overnight run, and no schema edit was needed since the
  outcome enum already admits `paused` and the row is `additionalProperties:false`.

**The blast radius held again**, and it is the same one `repo-teq` navigated. `exitCode !== 20`
had to stay on a non-comment line of `run.js` **specifically** — `scripts/test-runner-pause.sh:136`
greps it out of that file by name and `repo-teq`'s frozen A6 asserts it there — so a
tidier "move the exit-code handling into `pause.js`" would have passed every gate the
implementer can run and broken two suites silently. `wall-clock budget exhausted` is used
by that suite as a **negative** assertion, so drift there goes vacuously green rather than
red. Those strings are held by a guard criterion because nothing re-runs a frozen directory
and this repo declares no `regressionCommand`.

**Host obligations, none of which a frozen test can hold:** run `bash scripts/test-runner-pause.sh`
and `bash scripts/test-runner-queue.sh` on the reference host — criterion 8 keeps the
strings, but only a real run proves the *sequence*; run `bash scripts/test-all.sh`, since
the new suite is swept by glob and has never run there; and fix
`scripts/test-runner-queue.sh`'s now-false "the cap is per-task" **comment** (comment only,
never its assertions) — that file is a frozen-by-constraint suite this task could neither
edit nor execute. A real run at concurrency > 1 against a genuine usage limit stays
unproven until a daytime batch hits one.

## The review verdict is written down (`repo-1ie`, 2026-08-04)

`scripts/verdict.js` ships — the host-side capture step DESIGN.md §5 declared in
change-log row `review-verdict`, and now change-log row `repo-1ie`. Two commands:
`record <issue-id> <merged|rejected> "<why>" [--run <runId>]` writes
`runs/<runId>/tasks/<issue-id>/verdict.json`, and `pending` lists every PR-bearing task
that still lacks one, newest run first. **Run `pending` at the end of a review session** —
it is the difference between an unfinished review being visible and being remembered.

**Why it exists** is the trial line at the top of this file: two merged PRs, one rejected,
and nothing
anywhere recorded which was which. The run record said `done`, green, one attempt for the
rejected one. Merge-or-send-back is the only signal the pipeline cannot generate about
itself, it exists for one moment at review time, and anything that tries to recover it
later is inferring what could simply have been written down.

**What it deliberately is not:** a gate, or anything with an opinion. It creates or
overwrites exactly one file per call and edits no existing artifact — not `run.json`, not
`status.json` — and `pending` exits 0 whatever it finds. Refusals are validated before the
runs tree is even read, so a rejected command leaves it byte-identical. No LLM (hard rule
7), no Beads and in fact no child process at all (it must work where `bd` was never
installed), and node built-ins only — the file is self-contained so a copy of it works from
any repo-shaped root, which is also what makes the default-root behaviour provable.

**The decision worth knowing about is which run a verdict lands in**, because every cheap
answer is wrong on the real tree: the run is chosen by `run.json`'s `startedAt`, never by
runId (three naming shapes exist here and sort wrong against each other) and never by
directory mtime (a copy or a backup rewrites it). A manifest with no parseable `startedAt`
sorts oldest and is never chosen over a dated one; `--run` overrides recency outright.
`prUrl: null` is a real value in real manifests, so only a truthy non-empty string counts
as PR-bearing and the written verdict has *no* `prUrl` key rather than a null one. With
`VERDICT_RUNS_DIR` unset the runs root comes from the script's own location, never the cwd
— a reviewer runs this from wherever they happen to be. Everything malformed under the
runs root is skipped silently, because a report that crashes on `sweeps/` or a half-written
`run.json` is useless exactly when it is most needed.

**Host obligations, two:** run `bash scripts/test-all.sh` on the reference host — the new
suite is swept by glob and has never run there — and hand-update
`docs/pipeline-map.html`, which CLAUDE.md exempts from task docs phases and which nothing
else updates. Three of its panels draw the review decision (the end-to-end flow, the
"Merge, or send back" row of the who-does-what table, and the second end-to-end chart) and
none of them yet shows the verdict being written down; `docs/pipeline-diagram.md`, which
task docs phases *do* keep current, has the node. Nothing else is outstanding: the recorder
needs no Docker, no network and no target repo.

## V1 required build and file-scope gates (`repo-cl9`, 2026-09-22)

Two gates land together, both motivated by **Deep End PR #62** — a splash task that passed
V1 acceptance while its production TypeScript build was broken, after which V1's docs phase
committed a file outside the task's allowed list and published the PR anyway. Both are the
plausible-and-wrong failure this repo keeps paying for: green, well-formed, and false.

- **The build gate is required, not evidence.** A target may declare `buildCommand` in its
  fork-point `pipeline.config.json`; `pipeline/verify.js` runs it after acceptance and
  folds `build: fail` into exit 1, so a passing acceptance suite cannot mask a broken
  build. It is read from the frozen config, and a frozen helper it runs (a build script, a
  tsconfig) is covered by the tamper diff — the gate cannot be weakened in-run. Legacy
  targets with no `buildCommand` are unchanged (`build: absent`). Contrast
  `regressionCommand`, which stays evidence-only (partial, never a fail).
- **The final branch is re-verified after the docs phase.** The sequence is now `code →
  verify → retry → docs → re-verify → commit`. The docs phase runs *after* the gate that
  would catch it, so a docs-phase change to source, tests, config or a build input is
  caught by the second verify: tampered → exit 11, build/acceptance broken → exit 30. An
  earlier pass never certifies later edits. (Amended by change-log row `repo-xwx`, below:
  the re-verify is skipped when the docs phase provably changed nothing.)
- **The host checks file scope before it publishes anything.** `runner/scope.js`: with
  `scopePolicy: "required"` a task needs one safe, explicit `Allowed implementation files:`
  list and only those exact paths may change on the branch (committed, uncommitted,
  untracked, deleted, renamed; a missing/duplicate/unsafe list fails closed). An
  out-of-scope branch is the **one host-side outcome override** — forced to `failed`,
  blocked, its offending paths named in the report and the Beads note, and **pushed
  nowhere, no PR**. This is the narrow exception to "push every branch that has commits":
  the whole point is that the unauthorized bytes never leave the machine. A design
  reference naming a file is *not* edit permission — the list is structured and explicit or
  the task fails closed.

Frozen suite `tests/acceptance/repo-cl9/` (`test.js`, `post-doc.js`, `scope-publish.js`).
The gate keeps its coverage after the acceptance directory stops being re-run via the
fourteenth Docker-free suite, `scripts/test-scope-gate.sh` / `tests/unit/scope.test.js`,
and the build/docs-build scenarios added to `verifier-checks.sh` / `entrypoint-checks.sh`.
Two things a merge owes that no frozen test can carry: run the host Docker suites
(`test-verifier.sh`, `test-entrypoint.sh`, `test-runner-publish.sh`, `test-report.sh`) —
they need Docker and, for the ajv schema step, network — and, when Deep End opts in, freeze
its real `pnpm build` and TypeScript config at the task fork point.

## Four reviewed gaps in the V1 gates, closed (`repo-cl10`, 2026-09-22)

The first isolated `repo-cl9` run **passed its own frozen tests**, and independent review
still found four defects in it — each green, plausible, and wrong, the failure family this
repo keeps paying for. `repo-cl10` closes them within the same approved file list; Safe V1
and Deep End main are untouched (a local temporary Git remote only).

- **Mutable fork-point bypass → host-pinned SHA.** `verify.js` computed the freeze baseline
  as `merge-base <defaultBranch> HEAD`, but `defaultBranch` and the refs it names come from
  the task's *own* workspace — a task could commit a weaker config, branch it, and point the
  fork at its own commit, reading a `buildCommand: true` past a build that should fail. The
  host now pins the trusted fork: `runner/workspace.js`'s fork point rides in as
  `PIPELINE_FORK_POINT` (`runner/container.js` arg list, passed from `run.js`), and
  `verify.js` reads the frozen config from it, falling back to the mutable computation only
  when the host supplied none. A verifier that recomputes its baseline from refs the judged
  party controls is not judging it (hard rule 2).
- **Late / permissive scope admission → early gate, `Constraints`-only.** The list
  *requirement* was only checked after the container ran (a wasted usage window to reach a
  block knowable up front), and `parseAllowedList` honoured a list anywhere in the
  description and silently dropped blank comma entries. `runner/scope.js` gains `admitScope`,
  called from `run.js` **before any container launches**; the list is honoured **only inside
  the `Constraints` section** (a Summary or design-ref naming files is not edit permission);
  two list lines fail closed as ambiguous; a blank entry is malformed, not dropped.
- **Fail-open Git detection → fail closed + exact paths.** `changedPaths` returned an empty
  set on any git error, so an un-diffable branch read as "nothing changed" — a fail-*open*
  gate. It now throws and the gate blocks; both git reads use `-z` + `core.quotePath=false`
  so a spaced or non-ASCII filename is reported **exactly**, never octal-escaped.
- **Lost evidence on a scope block → retained + honest report.** A blocked branch is now
  **kept locally for review** rather than discarded, and `runner/report.js` no longer calls
  it "(not pushed — no commits)" when commits were *withheld* — it names the file-scope
  violation. A report blaming "no commits" for a withheld push is the plausible-and-wrong
  record again.

Frozen suite `tests/acceptance/repo-cl10/` (`verifier-fork.js`, `scope-integrity.js`,
`host-gates.js`); `tests/unit/scope.test.js` gains the outside-`Constraints`, duplicate-line,
blank-entry, git-fail-closed and exact-filename cases. `docs/pipeline-diagram.md` updated to
draw the build gate, the post-docs re-verify, and the two-checkpoint host file-scope gate.

## The last two V1 scope gaps, closed (`repo-cl11`, 2026-09-22)

Review of the `repo-cl9`/`repo-cl10` gates found two remaining holes, both the same
fail-*open* shape the earlier rounds kept turning up. `repo-cl11` closes them within the same
approved file list (`runner/scope.js`, `runner/run.js`, `tests/unit/scope.test.js`,
`DESIGN.md`, `docs/STATUS.md`); Safe V1 and Deep End main are untouched (a local temporary
Git remote only).

- **Unreadable fork-point config read as optional → block before agent work.**
  `readScopePolicy` swallowed a `git show` failure or a `JSON.parse` error and returned
  `optional`, so a fork-point `pipeline.config.json` that could not be read or parsed
  **silently disabled** the file-scope gate — a malformed config that fails open is not a
  gate (hard rule 2). `runner/scope.js` gains `readScopeConfig(dir, forkPoint)`, which reports
  `{ ok:false, reason }` for a config that cannot be read or parsed as a config object;
  `run.js` blocks the task on it **before any agent work**, the same fail-closed shape as an
  invalid allowed-list. `readScopePolicy` now routes through it and still reads a valid legacy
  config with no `scopePolicy` as `optional`, so legacy targets are unchanged.
- **Zero-commit worktree bypass → final gate runs unconditionally.** The final check ran only
  `if (commits)`, so an out-of-scope change left **uncommitted** in the worktree after a
  passing agent stub sailed straight through — `git status` sees it though `<fork>..HEAD` does
  not, so an agent could smuggle an unauthorized edit past the gate simply by not running
  `git commit`. `run.js` now runs `checkScope` unconditionally; the block names the file,
  pushes nothing, opens no PR, and retains the local workspace for review, exactly as the
  committed case already did. A genuinely clean zero-commit branch still reports no changed
  paths and passes, keeping the existing clean zero-commit result and `regressionCommand`
  evidence semantics.

Frozen suite `tests/acceptance/repo-cl11/` (`host-final-gaps.js`), which drives both edges
through the real `runOneTask`; `runner/scope.js` exports `readScopeConfig` and
`tests/unit/scope.test.js` is unchanged and still green.

## The docs phase stops re-verifying a tree it did not touch (`repo-xwx`, 2026-11-03)

`repo-cl9` added the second `verify.js` call unconditionally, and it was costing whole
minutes for nothing. On five consecutive real tasks on 2026-11-03 the docs phase changed
**no file**, and the stretch from the first pass to the end of the run still took 8, 8, 8,
12 and 17 minutes — nearly all of it the verifier re-certifying a tree it had just
certified. A task whose `Allowed implementation files:` list names no documentation file
is explicitly told to make no edits in that phase, so "changed nothing" is the ordinary
case.

The rule is the narrowest one that is still true. `pipeline/entrypoint.sh` records `HEAD`
and `HEAD^{tree}` straight after the commit that follows the passing verification, and
skips the re-verify only when all three of these hold afterwards: `HEAD` unchanged,
`HEAD^{tree}` unchanged, `git status --porcelain` empty. Everything else re-verifies with
today's outcomes — a committed edit, an unstaged one, a staged one, an untracked file, a
deletion, an empty commit, a failed docs phase that left work behind, and a
documentation-only change (suites do read documentation; this repo's own change-log checks
are one).

Two properties are what make it a saving rather than a hole, and both have fixtures:

- **It reads git and nothing else.** The docs agent's summary routinely claims edits it did
  not make, and routinely says "No files were changed" while changing one. Its output, its
  exit code and its summary play no part in the decision.
- **It fails closed.** A git call in that decision which errors, or answers with nothing,
  re-verifies. An error must never read as "unchanged" — that is how a gate gets switched
  off by its own plumbing. The frozen suite proves it with a `git` shim first on `PATH`
  that fails exactly one call, and checks the failure was actually consumed.

Verification itself is untouched (hard rule 2): `pipeline/verify.js` is byte-identical to
its fork-point blob, with a guard check that says so. **Accepted residual risk**, taken by
the user on 2026-11-03 with no extra check: a file git *ignores*, if the docs phase creates
or edits it, is invisible to `git status --porcelain` and therefore to this rule.

Two facts now also ride on a finished task's manifest row, so a target's own host-side
check can one day skip work this pipeline already proved: `verifiedCommit` (the commit the
final passing verification ran on, carried only for `done`/`partial` and only when it is
the branch head that was pushed) and `imageId` (`docker image inspect --format {{.Id}}`,
read before **each** launch, the row carrying the id read before the last — so a
rate-limit relaunch records the image it actually used). Both are **evidence only**: a
failed or malformed read leaves the field off the row and changes nothing. The status file
gains `finalVerification` (`skipped-unchanged` / `ran`) and `verifiedCommit`, both written
through `pipeline/status.js`, and both cleared *before* the decision so a value the docs
agent planted in the agent-writable `status.json` cannot survive a path that records none.

Frozen suite `tests/acceptance/repo-xwx/` — `entrypoint-skip.js` (the real entrypoint and
verifier under `bash`, stub agent, 176 checks), `runner-facts.js` (the real `runOneTask`
through its seams, including the new `PIPELINE_DOCKER_CMD`), `verifier-unchanged.js` (the
guard). What a merge still owes, because no frozen test can carry it: the host Docker
suites (`scripts/test-entrypoint.sh`, `scripts/test-runner-*.sh`, or the whole sweep), and
— after the first real run on the merged change — confirming that one manifest row's
`imageId` equals `docker image inspect --format {{.Id}} <image>` for that run's image.
That last one is the only end-to-end check of the production path.

## Endpoint mode, part one: the rules are generated and mounted (`repo-b30`, 2026-11-30)

**The first of the five tasks change-log row `model-endpoint` declares is built.** That
row's (B1): a host-side generator for the proxy's rule text, and a network script that
mounts it when, and only when, it is handed an endpoint. At the time of this task nothing
read a `modelEndpoint` key at all, and endpoint mode was reachable only by handing the
three variables to `scripts/pipeline-net.sh` by hand. (The first half changed with
`repo-1t1`, the next section: the key is read, validated and honoured by the container
launch. **Nothing yet hands the endpoint to the network script from inside a run** — that
is (B2), along with the mode-aware egress check, and (C1) and (C2) follow it. So an
endpoint-mode run still launches containers onto the *baked-in Anthropic* proxy rules, and
**no run config names `modelEndpoint` until all five have merged.**)

`scripts/proxy-rules.js` exports `proxyRules({ scheme, host, port })` and returns the whole
squid configuration as one LF string. Ten directives, fixed order; two of them vary.
**The host matcher is `dst` for an IPv4 address written as numbers and `dstdomain`
otherwise** — chosen from the shape of the string and never by asking a resolver, because
a name lookup would make generating the rules depend on the network they restrict. **The
allow line uses `!CONNECT` for `http`** (ordinary forwarded requests) **and `CONNECT` for
`https`** (the encrypted tunnel), then `http_access deny all` closes everything else,
including every destination the baked-in allowlist enumerates — replacement, not addition,
is the whole point. `http_port` stays 3128 so the proxy name and port a task container is
handed mean the same thing in both modes, and **`read_timeout 60 minutes` is fixed text,
never derived from the config**: squid's default cuts a connection silent for 15 minutes,
shorter than the 30 the CLI is given, so a slow local model would be cut off by the proxy
and the failure would read as the model's.

`scripts/pipeline-net.sh up` generates that text under the git-ignored `runs/` (it creates
the folder — a fresh clone has none) and adds `-v <file>:/etc/squid/squid.conf:ro` to the
one `docker run -d` that starts the proxy, with the image still the last argument. The
shared proxy image is neither rebuilt differently nor ever given a user's address, and
**with the three variables absent the script issues byte-for-byte the docker commands it
always did and generates nothing.** One or two of the three — an empty value counting as
absent — is a defect upstream: `up` names every missing variable and exits 2 **before any
docker command**, because starting on the baked-in rules instead would send that run's
endpoint credential down the route the config meant to replace. `down` is deliberately not
part of the refusal: a start that failed has to stay cleanable, so a partial set still
exits 0 and still removes both the proxy and the network.

Two Windows-host details the acceptance tests structurally cannot see, and which cost two
scripts before (see "MSYS path conversion" in `CLAUDE.md`): the mount source goes through
`cygpath -m`, and `MSYS_NO_PATHCONV=1` sits **on the docker call alone**. Script-wide it
would reach the `node` call too, and node cannot open the Git Bash path the script computes
for itself — the generator would fail for a reason that looks nothing like the edit. That
one is pinned structurally by the re-runnable suite instead of behaviourally.

Frozen suite `tests/acceptance/repo-b30/` — `endpoint-rules.js` (the generator against two
literal rule lists), `endpoint-mount.js` and `endpoint-partial.js` (the real script under a
recording stand-in for `docker`, in a throwaway copy of `scripts/` and `docker/`),
`guard-default-mode.js` (the two guards: the historical command list, and the baked-in
rules keeping their three Anthropic names and three access lines). Because a frozen
directory is an artifact of a finished task and is never re-run, the contract is also
carried forward by **`scripts/test-proxy-rules.sh` / `tests/unit/proxy-rules.test.js`, the
nineteenth Docker-free suite** (104 checks), on a different pair of fixture endpoints so
one hard-coded answer cannot satisfy both files.

**What a merge still owes, because no frozen test can carry it:** run
`bash scripts/test-all.sh` on the reference host — the new suite is swept by glob, but only
a real sweep proves the MSYS details and that no Docker suite regressed. And the two things
the row records as unproven until the live trial stay unproven: **that a real squid refuses
what this rule text says it refuses**, and that Claude Code runs cleanly with every
Anthropic address blocked.

## Endpoint mode, part two: the config key and what the container receives (`repo-1t1`, 2026-11-30)

**The second of the five tasks change-log row `model-endpoint` declares is built** — that
row's (A). A run config may now carry `modelEndpoint`, `loadConfig` validates it and the
launch honours it. **A config that names no endpoint is byte-for-byte the pipeline it was:**
same launch arguments, same token gate, same log lines, and `cfg.modelEndpoint` simply
undefined. That is a guard in the frozen suite and a literal argument list in the
re-runnable one, not a claim.

`modelEndpoint` is `{ url, model, streamIdleTimeoutMs, byteStreamIdleTimeoutMs }`. `url`
and `model` are required; each timeout is an optional positive whole number and loads as
1800000. **Every refusal names its field as `modelEndpoint.<field>` and none of them echoes
the URL** — a refused URL may be the one carrying a user name or a password, and these
messages reach stderr and `run.log`; where an address is worth naming, the message carries
`<protocol>//<host>`, which the parser has already stripped of any user info.

**Which addresses load, and the one thing to know about how.** `https` to any host that is
not this machine; unencrypted `http` only to a private-range IPv4 address written as
numbers. `localhost` and 127.x.x.x are refused in both schemes, as are a URL carrying
credentials and anything that is not a URL. **Classification is done on the host WHATWG's
URL parser produces, never on the string the config wrote** — and that is the whole of the
correctness here, because the parser rewrites more than it looks like: `127.1` becomes
127.0.0.1, `[::ffff:127.0.0.1]` becomes the hex form `::ffff:7f00:1`, `10.4.19` becomes the
private address 10.4.0.19, and **`010.1.2.3` becomes 8.1.2.3 — a PUBLIC address** that an
implementation reading the written octets would wave through as private. Those four are
fixtures in the re-runnable suite for exactly that reason. Worth recording so nobody
"hardens" it later: the parser is itself the strict validator (it rejects `10.4.19.256` and
`10.4.19.7.8` outright), so the strict four-octet regex in `runner/config.js` is a second
line of defence and **loosening it alone is not observable** — proven by mutation, not by
reading. No refusal or acceptance asks a resolver anything; the suite wraps `dns` and
counts.

**The credential.** `runner/config.js` exports `loadEndpointKey(repoRoot)`, the twin of
`loadToken`: the same git-ignored `.env.pipeline`, the same file-over-environment
precedence, the same empty string when there is none. They stay two readers rather than one
with a mode flag, because **endpoint mode must not be able to fall back to a subscription
token that merely happens to be lying around** — a run with two credentials has two routes
out. `runner/run.js` picks one by the presence of `cfg.modelEndpoint`, ahead of preflight
and so ahead of the project lock and every Beads call, and refuses a missing key by name
(`PIPELINE_ENDPOINT_KEY`). Whichever one is loaded travels down the path the token already
travelled, in the existing `token` option.

**The launch.** In endpoint mode `runner/container.js` adds `ANTHROPIC_BASE_URL`, the two
timeouts under Claude Code's own two variable names,
`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`, `PIPELINE_MODEL` from `modelEndpoint.model`
(the top-level `model` key is *not* used — an endpoint that accepts any requested name would
otherwise record a local-model run under a Claude model id), and `ANTHROPIC_API_KEY` **by
name with no value**. The value crosses only in the environment the docker call is spawned
with, where the other mode's variables are **deleted rather than merely left unset**: that
object starts as a copy of the runner's own environment, and the reference host routinely
holds a subscription token. `pipeline/entrypoint.sh` is unchanged and knows nothing of the
mode — the container reads the standard Claude Code variables either way, which is pinned
structurally so a later task does not quietly teach it.

Frozen suite `tests/acceptance/repo-1t1/` — `endpoint-config.js` (the accept/refuse table),
`endpoint-launch.js` (the launch arguments, the spawn environment, `loadEndpointKey`),
`endpoint-run-gate.js` (the credential gate through the real `main()` as a child process),
`guard-default-mode.js` (default mode against a literal argument list and the unchanged
token gate). Because a frozen directory is an artifact of a finished task and is never
re-run, the contract is carried forward by **`scripts/test-model-endpoint.sh` /
`tests/unit/model-endpoint.test.js`, the twentieth Docker-free suite** (123 checks), which
adds the parser-normalisation fixtures above and drives the gate in both modes and both
directions. Twelve one-line mutations were run against it before shipping; eleven turn
checks red and the twelfth is the loose-regex case recorded above as unobservable.

**What a merge still owes, because no frozen test can carry it:** run
`bash scripts/test-all.sh` on the reference host, and the one fact the task spec assigns to
the live trial — **that `main()` hands the KEY, and not the token, all the way down to a
real launch.** The gate and the launch are each proven here, separately; only a real run
joins them. Also still true of the whole row: an endpoint-mode run is not yet usable
end to end, because (B2) has not taught preflight to point the proxy at the endpoint.

**Two things this task deliberately left standing, so the next one does not have to
rediscover them.** `runner/pause.js` is still Claude-only: the rate-limit probe spawns
`claude` with `CLAUDE_CODE_OAUTH_TOKEN`, and because the run's one credential travels down
the existing `token` path, an endpoint-mode park would hand it the *endpoint key* under the
*subscription token's* name. Nothing in the (A) criteria covers it and `runner/pause.js` was
not in scope; (C1) owns it, and §4.7 already says what it becomes — a plain reachability
request. Second, the manifest row's `model` still comes from `artifacts.status.model` —
the id the *container* resolved — and `runner/report.js` prints that; neither it nor the PR
body says which mode produced the run. That is (C2). Neither is reachable
today, because no run config may name an endpoint until all five have merged — which is
exactly why the sequencing in change-log row `model-endpoint` is written down.

## Endpoint mode, part three: preflight hands the endpoint down, and the gate becomes mode-aware (`repo-llf`, 2026-11-30)

**The third of the five tasks change-log row `model-endpoint` declares is built** — that
row's (B2). `runner/preflight.js` now derives `PIPELINE_ENDPOINT_SCHEME` / `_HOST` / `_PORT`
from `modelEndpoint.url` and hands them to `scripts/pipeline-net.sh` *and* to
`scripts/egress-check.sh`, and the gate, handed them, probes the endpoint instead of
Anthropic. With `repo-b30`'s generator and `repo-1t1`'s launch already in, this is the task
that makes the three halves agree about one destination.

**The handoff is one function in one seam.** `netEnv(cfg)` already owned the network, proxy
and port; the endpoint rides along it for the same reason — the mode is a property of the
*run*, so `networkUp`, `networkDown` and `egressCheck` must not be able to disagree about
it. The port is the half worth stating: a URL naming none gets 80 for `http` and 443 for
`https`, because what the proxy allows is a host-and-port **pair** and there is no "any
port" to fall back on. The host is **the URL parser's address, never the written one** —
`10.4.19` is handed down as 10.4.0.19 — which is the same reading `repo-1t1`'s accept/refuse
table judged the config by, so the gate and the generated rules cannot disagree with it.

**Default mode means the three variables are ABSENT, not empty, and that is a deletion
rather than a decline-to-set.** `netEnv` spreads the runner's own environment, and the
reference host is exactly the sort of machine that has a stale `PIPELINE_ENDPOINT_HOST`
exported in a shell somewhere. Both scripts read `""` as "no endpoint", so an empty string
would still read correctly — a stale *value* would not, and it would aim this run's proxy
rules and this run's gate at an address no config ever named, with every test green.

**The gate.** Handed no endpoint, `scripts/egress-check.sh` issues byte for byte the docker
call and the four probes it always did; that is a guard in the frozen suite, compared
against literals copied from the fork point. Handed an endpoint, it makes five requests and
*then* reaches a verdict, so a failure names everything that is wrong rather than only the
first thing: the endpoint through the proxy, `api.anthropic.com`, `github.com` and
`registry.npmjs.org` through the proxy, and one request with no proxy at all. **In endpoint
mode `api.anthropic.com` moves from the destination that must answer to a destination that
must be blocked** — a reachable Anthropic address there means the run has two routes out,
which is hard rule 6 broken while everything still works.

**"Answers" is the part that needed a decision, and squid supplies it.** A dead endpoint
behind a live proxy and a live endpoint both produce an HTTP response, and a status code
cannot tell them apart — the proxy's `ERR_CONNECT_FAIL` page is a 503 and an overloaded
model server's own answer may also be a 503. The marker is the `X-Squid-Error` header: the
probe reads it with `curl -w "%{http_code}|%header{X-Squid-Error}"` and treats a non-empty
marker as *no answer*, so a 503 the endpoint produced itself passes and a 503 the proxy
produced does not. **The key is never sent**: an endpoint's own "refused without a key" 401
proves it is up, and a gate that authenticated would put the run's one secret on the wire
before any task had been claimed.

**One flag in there is load-bearing and invisible from a working run.** The endpoint request
names the proxy with `-x "$HTTP_PROXY"` rather than leaning on the proxy variables, because
**curl deliberately ignores upper-case `HTTP_PROXY` for an `http://` URL** — and the upper-
case name is what the container is handed, since it is what the CLI reads. A plain
`curl http://…` would go *direct*, be refused by the closed network, and fail the gate on
every `http` endpoint run, with the proxy and the rules both perfectly fine. The frozen
suite's stand-in `curl` models that rule specifically and says so in the failure text.

**A failing gate names its mode.** Default mode keeps its reason word for word (`egress
check failed — allowlist not in force: …`, pinned by a guard); endpoint mode gets a distinct
one naming the model endpoint, because the proxy rules, the network and a model server on
the operator's own LAN are three different places to go and look. Both abort before any
Beads call and both release the project lock, as every gate after the lock already did.

Frozen suite `tests/acceptance/repo-llf/` (263 checks) — `c1-c2-handoff.js` (exactly the
three variables, the configured values winning over the runner's own environment, and their
absence in default mode), `c3-preflight-reason.js` (the mode-aware reason through the real
`preflight()`, with the docker gates answered in process), `c4-egress-endpoint.js`,
`guard-c2-c5-preflight-default.js`, `guard-c5-egress-default.js`. **The two egress files RUN
the probe rather than reading it**: a stand-in `docker` executes the `sh -c` text in a clean
environment holding only the `-e` variables, against a stand-in `curl` that answers from a
scenario — which is why the upper-case-`HTTP_PROXY` rule is a test result here and not a
comment. The handoff contract is carried forward by **`scripts/test-network-names.sh` /
`tests/unit/network-names.test.js`** (59 checks, up from 37), whose recorder now tells
*absent* from *empty* and lists every `PIPELINE_ENDPOINT_*` name the scripts were handed.
Ten one-line mutations were run against both suites before shipping and every one of them
turns checks red — including the two that are easiest to ship by accident: declining to set
the endpoint variables instead of deleting them, and dropping `-x` from the endpoint
request.

**What a merge still owes:** `bash scripts/test-all.sh` on the reference host — the Docker
suites that drive `scripts/egress-check.sh` for real (`scripts/test-egress-check.sh`,
`scripts/test-egress.sh`) cannot run in a task container, and the default-mode half of this
task is exactly what they cover. Still unproven until the live trial, as change-log row
`model-endpoint` already records: that the real squid enforces the generated rule text. An
endpoint-mode run is now wired end to end for *launching*. (C1) — the rate-limit probe —
followed immediately after and is the next section; (C2) — the manifest, report and PR
body, which still say nothing about the mode — remains, and no run config may name an
endpoint until all five have merged.

## Endpoint mode, part four: the rate-limit probe contacts the model endpoint (`repo-2zg`, 2026-11-30)

**The fourth of the five tasks change-log row `model-endpoint` declares is built** — that
row's (C1). With `repo-llf` in, an endpoint-mode run launched and passed its pre-run gate,
and then the first usage-limit pause asked **Anthropic** whether the window had reopened:
`runner/pause.js` was the last Claude-only path in the launch chain. It now has two probes
and picks between them the way every other endpoint-mode behaviour is picked — once, from
the presence of `cfg.modelEndpoint`, with the key absent leaving the old path untouched.

**The endpoint probe is one plain HTTP request from the host to `modelEndpoint.url`**, and
each of its four properties is a way to get this wrong. *One request*: no retry and no
second request of another kind, because the loop around it is bounded in wait cycles, not
in requests. *Bounded at 10 seconds, twice over*: the socket's inactivity timeout catches
an endpoint that accepts the connection and never answers, and a wall-clock timer catches
the cases that never get a socket at all (a name lookup or a connect that never returns) —
the park is run-level now, so a probe that hangs holds every task, not one. *Direct*:
Node's core `http`/`https` clients read no proxy variable and `agent: false` keeps the
request off any globally-installed agent, which matters because the host's own environment
may well name a proxy for something else, and because `repo-llf` had just finished making
the *container's* route out go through this run's proxy. *Credential-free*: nothing is
sent, and the note on a no-answer probe is assembled from the host-and-port pair plus a
failure code, so it cannot carry a credential even from a URL that held one.

**Any answer is "open", and so is no answer.** The endpoint's own `429` is deliberately not
classified the way `probeHost` classifies the CLI's output — a local model server's wording
is not the subscription window's, and reading it as "still limited" would park a run on a
message this pipeline does not own. The accepted cost is the one change-log row
`model-endpoint` already recorded: a down endpoint reads as "resume", the relaunched tasks
spend attempts, and the attempt cap bounds it. The alternative is an unattended run parked
forever on an inconclusive probe.

**`waitForWindow` now awaits its probe**, which is the one-line change that lets the two
probes have different shapes: default mode's is synchronous (a `spawnSync` of the CLI),
endpoint mode's is asynchronous, and awaiting a plain object yields that object — so every
existing injected `probeFn`, all of which return objects, is unaffected. `probeHost` itself
is untouched: one argument in, the same command, arguments, timeout, credential and three
answer classes out. The `PIPELINE_PROBE_CMD` seam stays with it and endpoint mode never
consults it, because there is no CLI call there for it to replace. The run-level park, its
single shared wait, its one cycle counter and `admit()` before `claim()` are all unchanged.

Frozen suite `tests/acceptance/repo-2zg/` — `endpoint-probe.js` (criteria 1 and 2, 49
checks) and `guard-default-probe.js` (criterion 3, 28 checks). **The fixture's recording
server is a separate process**, which is what makes it indifferent to whether the probe is
synchronous or asynchronous: a server in the test's own process could never answer a
synchronous probe, because the event loop waiting for the answer is the one that would have
to produce it. It wraps every `child_process` entry point before requiring `runner/pause.js`
and stubs any call to `claude`, so a fork-point implementation is *recorded* rather than
billed. Three one-line mutations were run against it before shipping and every one turns
checks red: ignoring `modelEndpoint` and probing the CLI anyway (25 checks), raising the
bound from 10 seconds to 30 (the hang check, which is the only one that can see it), and
adding an `authorization` header built from `PIPELINE_ENDPOINT_KEY` (3 checks). `scripts/`
`test-pause-gate.sh` (which carries `tests/unit/reset-time.test.js` with it),
`test-network-names.sh`, `test-model-endpoint.sh`, `test-proxy-rules.sh`,
`test-concurrency.sh`, `test-harness.sh`, `test-lock.sh`, `test-sanitize.sh` and
`test-changelog.sh` are all green.

**What a merge still owes:** `bash scripts/test-all.sh` on the reference host. The probe's
default-mode half is covered by `scripts/test-runner-pause.sh` and
`scripts/test-runner-queue.sh`, both of which drive real containers and cannot run in a
task container — and both of which this change sits directly underneath, since the `await`
is on the line they exercise. Still unproven until the live trial, unchanged: that a real
model endpoint answers an unauthenticated probe at all. It does not have to *accept* the
request — a refusal is an answer, and an answer is the whole question — but an endpoint that
silently drops it reads as "no response", which is the inconclusive branch and resumes
anyway, so the probe degrades toward the behaviour the design already chose rather than
toward a park.

## Endpoint mode, part five: the run record and the PR body say so, honestly (`repo-yf0`, 2026-12-01)

**The last of the five tasks change-log row `model-endpoint` declares is built** — that
row's (C2). With `repo-b30`, `repo-1t1`, `repo-llf` and `repo-2zg` in, an endpoint-mode run
launched, passed its gate, parked against the right server and published work that looked
exactly like a Claude run: the manifest row named `claude-opus-5` because that is what the
container reported, and the PR body carried the endpoint's address wherever the agent had
mentioned it.

**The model name was the plausible-and-wrong failure, arriving from the other direction.**
Every other instance of it in this repo (defects 2, 5, 8) was scaffolding recording nothing
or recording a cheap helper model; this one is a *third party* answering the question. An
endpoint that accepts any requested model name reports whatever name was asked for, so the
container's own answer is a claim about someone else's server rather than a fact about this
run. The run config is the only party that said which model was wanted, so in endpoint mode
`modelEndpoint.model` wins outright — not as a fallback when the container reported nothing,
but *whatever* it reported — and it is labelled `(named in the run config, not verified by
the server)` everywhere it appears. `runner/run.js`'s `modelFacts(cfg, status)` resolves
both halves at once, because `mode` and `model` are one decision; `schemas/run.schema.json`
gains `mode` as an optional row field (`enum: ["endpoint"]`), so a manifest written before
endpoint mode existed still validates. Every row of a task that **launched** carries both,
a container that reported no model and a task that ended stuck included; a row built before
any launch carries neither, because neither is yet a fact about anything that ran.

**The address scrub covers the whole PR body, and the order is the whole thing.** Most of a
body is text the *container* wrote — the change summary, the acceptance output, a spec
concern — plus the issue spec embedded under `## Spec`, and any of them can name the
endpoint, so scrubbing only the host-written lines would protect the one part that was never
at risk. Replacement is longest form first: the URL as the config wrote it, then
`u.origin`, then `host:port`, then the bare host. Doing the bare host first leaves
`http://[endpoint]:8080/v1` — the address still perfectly legible behind a placeholder that
says it was removed, which is the shape this repo keeps paying for. `u.origin` rather than
`u.href` for a related reason: `href` normalises an empty path to a trailing slash, so a
configured `https://host:8443` would eat the leading slash of a longer path in the text and
leave `[endpoint]v1/chat` — the address gone, the words around it damaged.

**The scrub lives in `openPr`, at the one point the body becomes an argument to a forge
command.** One call site covers both forges, the body file and the body passed by value, so
the file and the value cannot disagree — which is a thing that can only be got wrong once
rather than once per forge. The manifest and the report are deliberately *not* scrubbed:
they stay on the host under the git-ignored `runs/`, and a reviewer reading a report needs
the address. `buildPrBody` gained one optional `endpoint` key and nothing above the new
block reads it, so a call with the current argument object returns the current text byte for
byte.

Frozen suite `tests/acceptance/repo-yf0/` — `endpoint-mode.js` (criteria 1 and 3, 92 checks,
driving the real `runOneTask` through its existing seams against a throwaway bare remote)
and `guard-default-mode.js` (criteria 2 and 4, 22 checks, pinning the default-mode row,
report and body against literals). Seven one-line mutations were run before shipping and
every one turns checks red while leaving the guard green: shortest-form-first ordering (18),
no `mode` on the row (5), endpoint mode preferring the container's name (5), no scrub in
`openPr` (36), no sentence block (12), an unlabelled report model (2), no `Mode:` line (2),
and the schema dropping `mode` (3).

**The re-runnable half was extracted**, because a frozen directory gates a task once and
never runs again and this is the third endpoint-mode task in a row whose coverage would
otherwise have gone dark. `tests/unit/pr-body.test.js` now carries the `buildPrBody`
endpoint block and the scrubber's **near-miss fixtures** — whole scrubbed sentences for the
URL, `host:port`, the bare host, all three in one string, and an https endpoint named by
hostname with a longer path in the text. Those near misses are what separate longest-first
from bare-host-first; a fixture asserting only "the body no longer contains the bare host"
passes either way. `tests/unit/forge.test.js` drives the scrub through `publish()` for both
forges, with a default-mode control publishing the same planted text untouched — a caller
that forgot to thread `cfg.modelEndpoint` through is invisible to any pure-function test.
The ordering mutation reddens 7 checks in the first and 4 in the second, so both now hold
the property going forward. `scripts/test-pr-body.sh`, `test-forge.sh`, `test-sanitize.sh`,
`test-network-names.sh` and `test-changelog.sh` are green.

**What a merge still owes:** `bash scripts/test-all.sh` on the reference host — in
particular `scripts/test-report.sh`, which drives the report generator against a synthetic
manifest and cannot run in a task container (its ajv step needs the npm registry, which the
egress allowlist blocks). The live trial against a real endpoint is now the only thing left
under change-log row `model-endpoint`, and the first thing it should confirm is the one fact
no fixture here can reach: that a real endpoint's own model id and the configured name
genuinely differ, which is the whole premise of recording the configured one.

**The live trial ran and passed on 2026-12-01.** One small task on the private fixture
target, in endpoint mode against a locally hosted model on the operator's network: `done`
on attempt 1 in 80 s of active time. It settled the real proxy accepting and enforcing the
generated rules at the egress check, the key hand-off, Claude Code running with Anthropic
blocked over an `http` endpoint, and the mode, model label and address scrub in a real
review request. It did not settle the idle timeouts, an `https` endpoint, a task of real
size, or the premise above — the bridge used echoes the name it is sent. The bug it did
file, the scrub's case-sensitive host-name match, is **fixed** (`repo-783`, below). Full
record: `docs/planning-draft-2026-11-25-model-endpoint.md`, "Live trial, 2026-12-01".

**The scrub ignores letter case (`repo-783`).** Each form is now matched case-insensitively,
in the scheme as well as the host — the forms are still escaped on the way into the pattern,
so a `.` in an address matches a literal dot and nothing else, and the replacement is a
function so the placeholder can never be read as a `$`-substitution. The reason it matters is
*whose* text is being scrubbed: a host name is case-insensitive to every resolver, the WHATWG
URL parser lower-cases whatever the config wrote, and the body is mostly the container's
words — the agent, the issue spec and the acceptance output each spell the address in
whatever case they like, so an exact-case match publishes `HTTP://Models.Example.Test:8080/v1`
with the scrubber reporting success. Everything else about the replacement is unchanged:
longest form first, the whole body, both forges, the body file and the body by value, and
nothing at all replaced when the run names no `modelEndpoint`. The words around a replaced
address keep their text and their own letter case.

Frozen suite `tests/acceptance/repo-783/` — `scrub-any-case.js` (criteria 1 and 2, 64
checks, the real `runOneTask` through its existing seams) and `guard-scrub-unchanged.js`
(criteria 3 and 4, 42 checks, pinning today's numeric-address, exact-spelling, near-miss and
default-mode behaviour). The re-runnable half went where it can be re-run:
`tests/unit/pr-body.test.js` gains the **case near misses** — whole scrubbed sentences for a
lower-case config against mixed-case text, a capitalised config against lower-case text, a
shouted `host:port`, a shouted URL with a longer path than the config's, and a numeric
address whose scheme is the only thing carrying letters — and `tests/unit/forge.test.js`
drives mixed-case text through `publish()` for both forges, beside the default-mode control
that publishes planted text untouched. Dropping the `i` flag was run as a mutation before
shipping: 40 of `scrub-any-case.js`'s 64 checks go red, 7 in `tests/unit/pr-body.test.js`
and 12 in `tests/unit/forge.test.js`, and `guard-scrub-unchanged.js` stays green at 42 —
which is what says the guard is pinning today's behaviour rather than the new behaviour.

Three things remain deliberately unscrubbed, each a known limit rather than an oversight:
the files the agent *commits* (a reviewer reads them in the branch, and rewriting a diff
would be rewriting the work), the model name the body shows (it is the name the run config
gave — showing it is the point), and the manifest, the report and the run log, which stay on
the host under the git-ignored `runs/`.

## A task workspace never contains the held-back commit (`repo-7sa`, 2026-12-09)

Held-back tests (§3.1) are kept on the target repo under `refs/pipeline/heldback/<id>`:
no branch and no tag reaches them, so a workspace fetched from a git host cannot see them.
That reasoning was one clone option short. When the configured remote is a **plain folder
path** — which is how the dogfood target, the fixture repo and every offline suite name it
— git takes its local optimisation and copies or hardlinks the remote's *entire* object
store into the new `.git`. Reachability never enters into it: the commit and every test
file in it sit in the workspace the container is handed, and `git cat-file -e <sha>` exits
0 on both. No ref points at them, nothing in a `git log` or a `git status` mentions them,
and the leak is invisible to anything that asks about refs rather than objects.

`prepare()` in `runner/workspace.js` now clones with **`--no-local`**, which asks for the
regular Git transport instead of the copy. The workspace then receives only what the
fetched refs reach — branches and tags, so the tag still arrives — and the held-back
objects never cross. The flag is documented as a no-op when the remote is a URL, so a real
GitHub remote is byte-for-byte the pre-`repo-7sa` behaviour, and the change is one option
in one argument list: the returned fields, the forced LF line endings, the `-r2` suffix and
the `.run/` exclusion are all unchanged, and `scripts/test-workspace-cleanup.sh` (which
drives the real `prepare()` against a folder-path remote) stays green.

**What makes the new suite worth anything is its control, not its absence.** "The
held-back commit is not in the workspace" is equally true of a fixture whose remote never
held one, and would stay green with the work reverted — the shape `CLAUDE.md` calls
plausible and wrong. So `tests/unit/workspace-no-local.test.js` runs a **plain `git clone`
of the very same remote first** and requires it to *contain* both the commit and the test
blob; only then does it assert the absence in `prepare()`'s workspace. If git ever changes
what a local clone copies, that control goes red and says so, rather than the suite quietly
passing for a new reason. It also refuses a borrowed alternate object store
(`.git/objects/info/alternates`), because `--shared` would restore every held-back object
by reference while `cat-file` in a freshly packed workspace still looked clean.

Proven both ways before shipping: with `--no-local` removed from a copy of
`runner/workspace.js`, exactly five checks go red (the commit, the blob, reading the blob
out by path, and both of the same in the `-r2` workspace) and nothing else moves. The
behavioural half is `tests/acceptance/repo-7sa/` (frozen, never re-run) plus the
re-runnable `scripts/test-workspace-no-local.sh` — 29 checks, Docker-free, network-free and
`bd`-free, so it runs inside a task container.

Still open, and not this task's: nothing *puts* a commit under `refs/pipeline/heldback/<id>`
yet, and nothing merges one back in at verify time. This task closes the leak that would
have made that machinery pointless; the machinery itself is unbuilt.

## What's next

**The queue drained again on 2026-07-26**, after `repo-4l8` (the epic filter, planned and
frozen in the fifth planning session that day) ran and passed on attempt 1.
The only open issue left is `repo-iok` (the §3.7 host side), deliberately **blocked and
deliberately unfrozen** —
it cannot run in the same batch as its dependency (the runner reads the ready queue once,
before the task loop), and freezing tests weeks before the run that executes them is how
suites go stale. Its acceptance tests get written in the planning session immediately
before that run.

**The planning session of 2026-07-29 added two more**, both frozen —
`repo-jur` (per-project network and proxy, above) and `repo-os9` (refuse a second run
against the *same* project, which is the remaining way to corrupt a run once different
projects stop colliding). `repo-jur` ran on 2026-07-30 and passed on attempt 1;
`repo-os9` ran after it on 2026-07-31 and is built (the project lock, above). Two things a task cannot do for itself follow the
merge: run `bash scripts/test-all.sh` (criterion 6 is a promise about the dozen suites
that hard-code `pipeline-net`, and no frozen test can keep it), and **strip the
`"network"` and `"proxyName"` lines from every existing `run.config.*.json`** — they are
git-ignored, so no task can edit them, and until they are stripped they keep explicitly
asking for the shared pair and keep colliding. The log line `networkUp` now writes is how
you confirm the derivation took effect.

**Ten tasks ran on 2026-07-26, all `done`, every one on the first attempt.** `repo-qyd`
5.2, `repo-eyn` 2.6, `repo-zdm` 3.2, `repo-4gp` 4.8, `repo-52m` 6.8, `repo-dhp` 9.1,
`repo-1cy` 4.9, `repo-wxh` 5.5, `repo-006` 9.7, `repo-4l8` 5.1 — **minutes of active
container time each, 56.9 minutes summed**, longest single task 9.7 minutes. "Active" excludes any time parked waiting on a usage window
(§4.6), and the sum is across tasks, not elapsed wall-clock for a run. These are the
per-task numbers the scaling questions need, so quote them per task; a summed figure
invites the reading that one task took that long. Four defects were found and fixed in the same day —
6, 7, 8 and 9 — and three of the four were caught by **deterministic scaffolding** (a
suite re-run, the run artifacts, the sweep) rather than by anyone noticing. That is the
design's central bet, and it is the first day it paid out repeatedly.

**Recommended order:**

1. **The dogfood queue is drained** — all four tasks (`repo-qyd`, `repo-zdm`, `repo-eyn`,
   `repo-4gp`) are implemented. §3.6 is now wired end to end: In (the runner exports
   `.run/memory.md`, the entrypoint injects it into the prompt) and Out (the agent
   proposes notes in the status file, the host files them via `bd remember` after exit).
   **The round trip is now verified** (2026-07-26): eight notes are filed in this repo's
   Beads DB (`repo-4gp-note-1..4`, `repo-52m-note-1..4`), `exportMemory` returns
   `{ok:true,count:8}` against them, `entrypoint.sh` injects the file under
   `--- PROJECT MEMORY (read-only) ---`, and `prepare()` (run.js:144) runs inside the
   task loop *after* the previous task's `fileMemoryNotes()` (run.js:204) — so task N+1
   genuinely sees task N's notes.

   **The promotion rule has now been exercised for the first time** (2026-07-26), on the
   eight notes in the inbox. Three were promoted into `CLAUDE.md` under *Code conventions
   (promoted from memory — §3.6)*, each citing its originating note key: parse agent logs
   structurally (`52m-note-1` and `52m-note-3` — the same rule proposed twice by two
   phases, the textbook trigger); fail-safe scaffolding must assert its artifact is
   non-empty (`52m-note-4` — the strongest case in the set, because it was filed as a
   memory, left in the inbox, and the same defect then shipped again as defect 7 —
   **since widened**, see below); and all
   runner Beads access goes through `runner/bd.js` (`4gp-note-2`). A fourth, change-log
   rows append in ascending order (`4gp-note-3`), folded into the *Changing the design*
   section where it belongs. Notes deliberately left in the inbox: `4gp-note-1` (now
   encoded in code and §3.6 itself), `4gp-note-4` (a docs-phase habit, not yet recurring),
   and `52m-note-2` — which is **stale**: it asks for `collectArtifacts` to copy
   `docs-err.txt`, and defect 7's fix did exactly that. A note whose content has been
   absorbed should be retired, but nothing retires one today; the promotion rule covers
   graduation, not expiry. Worth a §3.6 amendment once a second stale note shows up.

   **The non-empty rule was widened the same day** to *assert the artifact is right, not
   merely present*. Non-emptiness caught defect 7 in advance and would have caught defect
   2, but it says nothing about the harder failure, which struck three times on
   2026-07-26: an artifact that is non-empty, well-formed, and **false** — the model id
   naming the CLI's helper model (defect 8), and a suite reporting genuine-looking
   failures when it could not execute its own stub (defect 9). The rule now requires the
   assertion to pin the *value* against something independent: the alias the runner
   actually pinned, or a fixture whose expected answer differs from what the bug would
   produce. Worth being honest about its standing — this is a **convention, not a
   mechanism**. Nothing enforces it the way the sweep enforces suites or the verifier
   enforces frozen tests, and its record is one hit and one miss: it was in `CLAUDE.md`
   all day and a fixture that could not tell a correct implementation from the bug it was
   fixing still reached a freeze (caught by the testability critic, not by the rule).

   Two different follow-ups, and they are **not** the same thing. Sharpening
   `advisors/testability.md` makes the *judgment* step better — a charter is a prompt read
   by an LLM critic, so it raises the odds a discriminating fixture gets demanded, and
   nothing more. Making it **deterministic** means a script, which here would mean the
   acceptance-test conventions growing a mechanical check (§3.5's ladder: judgment
   migrates leftward into frozen tests). The charter route is cheap and was the thing that
   actually caught this class twice today; the deterministic route is the one that would
   stop depending on a critic noticing. Do the first; reach for the second only if the
   class recurs after it.
2. **More shadow runs.** Three is a small sample. The numbers that matter for scaling are
   per-task active time, spec-defect rate, and how often tasks collide on shared files.
3. **V2 — the spec pipeline** (`DESIGN.md` §3.2, §3.5): package the critic panel, the
   decomposition agent, and the coverage check as a `/spec` skill. (The "the spec is
   wrong" channel is no longer wholly missing — `repo-1cy` shipped its container half;
   what V1 still lacks is the host surfacing.) The panel's three charters already exist in
   `advisors/` and are run by hand from `PLANNING.md` step 2 — `/spec` automates
   dispatching them, not writing them.

**Known gaps, deliberately deferred:**

- **`docs/pipeline-map.html` has no guard, and that is the real difference between the two
  diagram documents.** Both are kept, deliberately (decided 2026-07-26): they serve
  different readers — `docs/pipeline-diagram.md` shows structure to someone about to
  change the code, the HTML map explains the system to someone learning it. What separates
  them is not age but maintenance. **The mermaid one has a working loop**: task docs phases
  amend it unprompted in the same PR that changes what it draws (`repo-eyn` at 02:42,
  `repo-4l8` at 20:13, both on 2026-07-26). The HTML map is hand-written, went stale within
  three hours of being written, and was only caught because a review happened to look. So
  the instinct to delete the humbler file is backwards — it is the one that keeps itself
  honest. `CLAUDE.md`'s reading table now says which is which. If the HTML map should stop
  being a liability, the cheap fix is a suite asserting the handful of claims in it that
  are mechanically checkable (the agent-call count, the advisor names, the status-file
  field list), so stale means a red sweep rather than a lucky catch.
  **Sharpened 2026-07-31: the docs phase is not neglecting this file, it is obeying.** The reading
  table's own row says the HTML map is "not updated by task docs phases", and that table reaches
  every docs-phase invocation — the workspace is a full clone, so the target's `CLAUDE.md`
  auto-loads, and the prompt in `pipeline/entrypoint.sh` names no manifest of its own. The
  exclusion is doing exactly what it says. So this is a choice between two fixes rather than one:
  flip the label and let the docs phase own the file, or keep the exclusion and add the mechanical
  claim-check above. Doing both would be redundant.
- **Batched tasks collide.** Every task forks from the integration branch as the run
  starts, so two tasks touching the same file produce a conflict once the first merges
  (seen with PRs #2 and #3). Options: fork from latest, or partition concurrency by
  declared path ownership. Needed before any large wave.
- **Concurrency *within* a run is opt-in and small** — the runner defaults to the
  sequential loop. Since `repo-jur` several runner processes, one per project, can be in
  flight at once (each over its own queue), and since `repo-os9` a second run against the
  *same* project is refused rather than trusted not to happen; since `repo-teq` one runner
  works up to `concurrency` tasks of one project at once (default 1, ceiling 3); and since
  `repo-i9y` a usage limit parks the whole run rather than each task separately. §7 is
  built. Note that none of it multiplies subscription capacity: N containers exhaust the
  same usage window N times faster, then the run parks as a whole — concurrency buys
  elapsed time, not throughput, which is why the default is 1 and long unattended runs stay
  sequential.
- **No review triage.** Hundreds of PRs would exceed human review capacity; an auto-merge
  policy for clean, small, green diffs would be needed.
- **Run-time advisors (slot 3)** are unbuilt. The sockets exist: `advisories` in
  `status.schema.json`, the read-only `/pipeline` mount, per-project selection in
  `pipeline.config.json`, and now the charter format in `advisors/README.md` — a slot-3
  charter is written the same way as the slot-1 ones. Nothing calls one yet; no run-time
  advisor is registered until the trial shows a lens that genuinely resists determinism.

## Test suites

All but twenty-six drive real Docker and share one network, so they must never run
concurrently
(`test-coding-instructions.sh`, `test-comments.sh`,
`test-runner-memory.sh`, `test-changelog.sh`, `test-sanitize.sh`, `test-heldback.sh`,
`test-heldback-required.sh`, `test-heldback-store.sh`,
`test-agent-hooks.sh`, `test-network-names.sh`, `test-proxy-rules.sh`,
`test-model-endpoint.sh`, `test-lock.sh`,
`test-sweep-hygiene.sh`, `test-concurrency.sh`, `test-pause-gate.sh`,
`test-sweep-assertions.sh`, `test-trace.sh`, `test-verdict.sh`, `test-audit-runs.sh` and
`test-scope-gate.sh`, `test-workspace-cleanup.sh`, `test-workspace-no-local.sh`,
`test-forge.sh`, and
`test-uninstall-write-protection.sh` and `test-harness.sh` are the exceptions —
see below; they need neither).

**Known stale, and left honest rather than made confidently wrong:** that enumeration and
its count describe each other, not the suite directory. Ten further suites under `scripts/`
contain no `docker` call at all and are absent from it — `test-bd-seams.sh`,
`test-bd-shim.sh`, `test-done-earned.sh`, `test-freeze-gate.sh`,
`test-planning-playbook.sh`, `test-pr-body.sh`, `test-report.sh`, `test-spec-lint.sh`,
`test-status-schema.sh` and `test-verifier-buffer.sh` — of which all but
`test-report.sh` and `test-status-schema.sh` are network-free as well (those two shell
`npx` for AJV, so they fail inside a task container where the registry is blocked, which is
not the same claim as "needs no Docker"). `CLAUDE.md` keeps its own enumeration and is
stale in its own way. Re-deriving both lists at once is a host obligation: it is not a
matter of appending names, because the two docs disagree about what the exception means.
**`scripts/test-all.sh` is the sweep** — it holds a lock, runs every suite sequentially,
kills one that hangs (`--timeout`, default 900s), **reclaims what each suite leaked after
every suite** (change-log row `repo-zje`), and writes per-suite logs plus a summary table
to `runs/sweeps/<timestamp>/`.
It exits non-zero if any suite exits non-zero *or* prints a `FAIL` line while exiting 0
(a suite that lies about its own result is itself a defect). Discovery is a glob over
`scripts/test-*.sh` plus `e2e.sh` last, so a suite added later is swept without anyone
editing the sweep. Flags: `--list`, `--only <substr>`, `--skip <substr>`, `--fail-fast`.

| Script | Covers |
|---|---|
| `scripts/test-all.sh` | the sweep — every suite below, in order, with a summary |
| `scripts/e2e.sh` | the whole pipeline against the fixture repo, live GitHub |
| `scripts/test-base-image.sh` | pinned image contents, no baked credentials |
| `scripts/test-beads-roundtrip.sh` | the five spec fields, ready-queue semantics |
| `scripts/test-status-schema.sh` | the status-file contract and offline coverage of all five AJV launcher blocks: npx preference, spaced arguments, visible diagnostics and genuine negative validation |
| `scripts/test-egress.sh` / `test-egress-check.sh` | the allowlist and the pre-run gate |
| `scripts/test-verifier.sh` | tamper detection, frozen config, regression evidence |
| `scripts/test-entrypoint.sh` | the container loop, all exit codes |
| `scripts/test-runner-*.sh` | bootstrap, queue, workspace, container, pause, publish, memory |
| `scripts/test-report.sh` | manifest schema, scrutiny ordering, idempotency — plus two sections on their own synthetic manifests, because the first fixture is enumerated by three expectations at once (the exact section order, the exact manifest order, and the `6 task(s)` count): the held-back verdicts (change-log row `held-back-tests`, task `repo-lh4`) and the skipped-task block (task `repo-1bm`). Both pin *placement and reversibility* rather than presence — for `repo-1bm`, the block between the scrutiny line and the first task section, array order rather than order by id, the title carried in the manifest and not drawn, the task count untouched by the skips, the same placement above the `---` when `tasks` is empty, both no-skip spellings rendering as before with no mention of skipping in any letter case, and that deleting exactly the added lines gives back the report rendered from the same rows with no `skipped` key at all |
| `scripts/test-isolation.sh` | no push, read-only scaffolding, no egress, one credential |
| `scripts/test-fixture.sh` | the fixture repo is a valid pipeline target |
| `scripts/test-changelog.sh` | `DESIGN.md` §12 row identity — slug refs, uniqueness, citations |
| `scripts/test-sanitize.sh` | publication hygiene — no machine paths, emails, credentials or denylisted names in the tracked tree |
| `scripts/test-agent-hooks.sh` | container hygiene — no tracked file configures an agent hook |
| `scripts/test-network-names.sh` | per-project network and proxy names — derivation, and that they reach the scripts |
| `scripts/test-proxy-rules.sh` | endpoint mode's proxy rules (change-log row `model-endpoint`) — the exact directives for an `http` and an `https` endpoint, `dst` vs `dstdomain` against hosts that only look numeric, a refusal rather than a configuration for junk, the mount appearing on the one `docker run -d` with the image still last, default mode generating and mounting nothing, and a partial endpoint named and refused before any docker command |
| `scripts/test-model-endpoint.sh` | endpoint mode's config key and container launch (change-log row `model-endpoint`) — the accept/refuse table classified on the parsed host rather than the written string, refusals naming `modelEndpoint.<field>` and echoing no credential, both timeouts defaulting to 1800000, the endpoint settings and `ANTHROPIC_API_KEY` by name in the launch arguments with the value only in the spawn environment, each mode deleting the other's credential from it, the default-mode argument list against a literal, and the credential gate through the real `main()` in both modes and both directions |
| `scripts/test-harness.sh` | portable captured progress, explicit runner/copier failures, owned proxy image selection and cleanup, and refusal of occupied verification resources; offline Docker function recorder |
| `scripts/test-lock.sh` | the per-project run lock — refusal, path identity, takeover, release |
| `scripts/test-sweep-hygiene.sh` | sweep hygiene — what the sweep reclaims after a suite, what it must never touch, and that reclaiming changes no verdict |
| `scripts/test-concurrency.sh` | the §7 `concurrency` knob — the bound, the worker pool, ready-queue result ordering, and the asynchronous execution seam |
| `scripts/test-pause-gate.sh` | the §7 run-level rate-limit park — one shared wait, one run-level cycle cap, the three admission states, a refused task that never touches Beads, and fixed-clock reset-message/relaunch regressions through the real entrypoint with offline stub agents |
| `scripts/test-sweep-assertions.sh` | the sweep's `PASSED` column — both assertion vocabularies, one honest total from a log carrying both, and "could not tell" rendered apart from a zero |
| `scripts/test-trace.sh` | the traceability ledger (change-log row `trace-ledger`) — checkbox/ref parsing on both line endings, the three report lists, and backfill that recovers the ticking commit through later prose edits and refuses to guess |
| `scripts/test-verdict.sh` | the review verdict recorder (change-log row `repo-1ie`) — which run a verdict lands in, what counts as PR-bearing, every refusal writing nothing, and the recorder staying self-contained |
| `scripts/test-audit-runs.sh` | the run-history audit (change-log row `repo-73k`) — the three-bucket corpus taxonomy, `startedAt` joins, the `specConcerns` channel keys, nearest-rank quantiles, and the pure-reader contract checked by content hash |
| `scripts/test-forge.sh` | GitHub vs GitLab review requests (change-log row `gitlab-forge`) — each forge's exact argv, the default staying byte-identical `gh pr create`, the PR URL taken as the last URL in the CLI's output (not its last line), exit-0-without-URL and a missing CLI both recorded as errors, `publish()` routing by `cfg.forge`, and the config key rejected by name when misspelt |
| `scripts/test-verifier.sh` (also) | the required build gate (change-log row `repo-cl9`) — build fail forces exit 1, a clean build passes, a worktree buildCommand edit is ignored, and a frozen build helper edit is tampering |
| `scripts/test-scope-gate.sh` | the final file-scope gate (change-log row `repo-cl9`) — exact-list acceptance, malformed/unsafe/absent lists failing closed, committed/untracked/deleted/renamed out-of-scope paths named, and `readScopePolicy` reading the fork-point config |
| `scripts/test-workspace-cleanup.sh` | runner clone cleanup on setup failure, task completion, and error; explicit keep behavior; PR verifier task and fork-point worktree cleanup |
| `scripts/test-workspace-no-local.sh` | a task workspace never contains the held-back commit (change-log row `held-back-tests`) — against a plain-folder-path remote holding a commit under `refs/pipeline/heldback/<id>`, the commit and its test blob absent while a default clone of the same remote still carries both, no `refs/pipeline/` ref and no borrowed alternate object store, and preparation otherwise unchanged (returned fields, the tag, forced LF under a hostile global `autocrlf`, `.run/issue.md`, the `.run/` exclusion, the `-r2` suffix) |
| `scripts/test-uninstall-write-protection.sh` | retired host-hook removal preserves unrelated settings, backs up the exact before bytes, refuses ambiguous layouts and drift, and supports recovery |
| `scripts/test-coding-instructions.sh` | what the code phase asks for beyond the verifier's gate (change-log row `coding-instructions`) — `pipeline/entrypoint.sh` driven with a stub agent and a stub verifier: the three statements present, in order, in the *generated* `.run/prompt-<N>.md` header rather than in the script's source; immediately after the "Done means" line with the line that used to follow it still following and nothing else between; identical for a spec with no allowed-files list, one naming a test file, one naming none, a run carrying a project-memory export, and a retry attempt; absent from the documentation-phase prompt, which edits documents only; and the run itself unchanged (exit codes, recorded attempts, the retry's verifier feedback, neither other phase's marker string in a code-phase header) |
| `scripts/test-comments.sh` | which comment lines a branch removed (change-log row `comments-removed`) — `runner/comments.js` against throwaway bare repositories built with git plumbing: both comment styles and the first-line `#!` rule, a comment kept by any line of the same file and by no other file, text that is trimmed and whitespace-collapsed with only the space and the tab counting, one trailing carriage return dropped and only one, every examined name and the near misses either side of each, additions/deletions/renames/links/submodules/NUL-bearing files left alone, paths in UTF-8 byte order where JavaScript's default order disagrees, the sample cut at exactly the fiftieth line on a file boundary, the 200 counted in code points, committed content only against a CRLF clone with a staged and an unstaged edit, each of the six redirecting git variables refused beside a control proving the variable really does move a plain git command, every refusal answered rather than thrown, one unreadable file ending the whole answer rather than shrinking it, and a two-megabyte file that overruns the output buffer a careless reader gets for free |
| `scripts/test-heldback-required.sh` | the endpoint-mode held-back requirement (change-log row `held-back-tests`, task `repo-ku6`) — `runner/heldback-required.js` and `runQueue`: which refs count against both decoys (the tail-matching branch and the neighbouring id), a failed check kept distinct from an empty answer, the query time bound proven by a stand-in that *answers* after twenty seconds rather than hanging, and, through the real `runQueue`, that a skipped task is left alone (no Beads call names it, `bd memories` is called once per task that *ran*, and its skip line is the only log entry traced to it), that the queue-summary line still lists it, that `skipped` is absent rather than empty when nothing was skipped, that default mode asks the remote nothing, and that git's message reaches neither `run.json` nor `report.md` |
| `scripts/test-heldback-store.sh` | the planning-side held-back store (change-log row `held-back-tests`, task `repo-h6w`) — `scripts/heldback.js`: the commit's SHA against the suite's own arithmetic rather than the tool's answer, mode `100644` for a source file the host marked executable, byte fidelity against a target configured with `core.autocrlf=true` *and* a `.gitattributes` declaring every path `text eol=crlf` (with the control that proves the same bytes **do** change when added through that target's index, so "unchanged" is a property of the tool and not of git), forward-slash tree paths three folders deep and sorted by the byte order of the full path, empty folders at every depth leaving nothing, the identity rule in all four states with a wrong `GIT_AUTHOR_*` planted on every run, the refusals each paired with an authorised control through the same entry point, a rejected push leaving the ref on neither side while an earlier stored set survives, that the target's HEAD/branches/tags/index/status/working tree are byte-identical before and after, and that the second clone the tool was *started in* gains neither the ref nor the commit |
| `scripts/test-heldback.sh` | the host-side held-back runner (change-log row `held-back-tests`) — an exactly-matched ref against its near misses, a blob-level export that survives a tree demanding CRLF, the held-back prefix stripped with the neighbouring id excluded, the fork point's `verifyCommand`, both streams in one untrimmed 1500-character tail, the four credentials deleted from Docker's environment, and the task workspace unchanged; and since `repo-13o` the no-verdict half — each of the eight reason codes with its exact key set, a container that did not start, the time cap and the one `docker kill` it issues, that it always resolves, and both folders gone with `ws.dir` untouched |

**`scripts/test-runner-memory.sh` is one of the twenty-six suites that need no Docker**
(repo-dhp): it
drives both §3.6 memory channels plus the `shouldFileMemory` outcome gate through the
`PIPELINE_BD_CMD` seam, so it runs anywhere — including inside a task container, where
`scripts/test-*.sh` otherwise cannot run at all. It exists because that coverage used to
live only inside two frozen per-task acceptance directories (`repo-eyn`, `repo-4gp`),
which are artifacts of finished tasks and are never re-run; `runner/memory.js` was
effectively untested going forward. **Its bd stub is a `.js` file spawned through
`process.execPath`, never a `#!/bin/sh` script.** `runner/bd.js` spawns the seam command
with `spawnSync` and no shell, and on the Windows host a shell script spawned that way
returns status `null` with `EFTYPE` — so the obvious extraction is green in the container
and red in the host sweep. The stub is preloaded into node with
`NODE_OPTIONS=--require "<stub>"` (quoted: repo and temp paths may contain spaces), which
works because node runs preloads before it resolves the main module.

**`scripts/test-changelog.sh` is the second** (repo-006): it reads markdown and nothing
else, so it needs no Docker, no network and no target repo. It checks §12's table shape
(four cells per row, counted *after* masking backtick spans — one row carries
`done|partial|failed|stuck` in a code span and so has three pipes that are not cell
boundaries), that every ref is a unique kebab-case slug and never a bare date, that no
what-changed cell is led by a version token, and that every pinned citation in the five
living documents resolves to a row that exists. Same shape as the memory suite: a thin
`sh` wrapper over `tests/unit/changelog.test.js`, with all parsing in the Node checker —
`tools/run-acceptance.sh` invokes `*.sh` through `sh`, which is bash on the Windows host
and dash in a container, so shell-side parsing is exactly the kind of thing that goes
green in one and red in the other. Set `CHANGELOG_FILE` to aim the checker at a fixture
instead of `DESIGN.md`; that seam is what makes the negative cases falsifiable, since a
duplicate-detector that is a no-op still passes "exits 0 on the good file".

**`scripts/test-sanitize.sh` is the third** (change-log row `publish-sanitize-followup`):
it enumerates the tracked tree with `git ls-files` and reads each file as a Buffer, so
publication hygiene is checked rather than trusted. It fails on absolute user-home paths,
absolute paths outside the standard toolchain, real email addresses and credential-shaped
strings; placeholder segments (`path/to`, a literal ellipsis, angle-bracket slots, a
generic scratch root) are allowed, which is what keeps the rule specific enough to leave
switched on. Private *names* are not in it — they live in `.sanitize-denylist`, git-ignored
with `.sanitize-denylist.example` committed as the template, because a committed list of
things that must not be mentioned publishes exactly what it protects. Absent, the generic
checks still run and the suite prints a `NOTE`, so a fresh clone is green. `SANITIZE_FIXTURE_DIR`
aims it at a directory instead of the tracked tree; that seam is what makes the negative
cases falsifiable.

**`scripts/test-agent-hooks.sh` is the fourth** (change-log row `agent-hooks-untracked`):
it enumerates the tracked tree and fails on any committed agent hook — a file under
`.claude/hooks/` or `.codex/hooks/`, a `hooks.json`, or a `settings*.json` carrying a
`hooks` property. This repo is a target of its own pipeline, so a committed hook is cloned
into a task container that has no `bd` and no network, and fires on every session there.
The rule was already written down — `ONBOARDING.md`'s "remove hooks" step — and it still
lost: `bd` rewrites `.claude/settings.json` when it re-initialises, so the `bd prime`
SessionStart entry that onboarding deleted came back in a later commit and sat there
unnoticed. **A checklist step cannot beat a tool that regenerates the file**, which is the
general lesson: a one-time removal of something a tool re-creates needs scaffolding, not
discipline. Hooks stay welcome on the host in `.claude/settings.local.json`, git-ignored —
the exemption is being untracked, not being spelled `.local`, so the checker still flags
that file if it is ever committed. `AGENT_HOOKS_FIXTURE_DIR` aims it at a directory
instead of the tracked tree. One negative case plants a `hooks` key in a settings file
that is *not* valid JSON, because a checker inspecting only parsed JSON would report
"cannot be checked", exit 0, and allow the thing it exists to stop.

**`scripts/test-network-names.sh` is the fifth** (`repo-jur`): it computes the per-project
network and proxy names from a set of temp config files and drives
`preflight.networkUp` / `networkDown` / `egressCheck` against a recording stand-in for
`scripts/pipeline-net.sh`, so it needs no Docker and no daemon. It asserts the names are
own, hostname-safe and **identical in a separate process**, that a bare `run.config.json`
keeps the historical pair, that an explicit name wins, that `proxyUrl` follows whichever
name won, and that a config carrying no names *throws* rather than falling back. What it
deliberately leaves alone is whether the two real scripts default correctly: that needs a
fake `docker` earlier on PATH than the real one, and a PATH stub that failed to intercept
would either drive the live daemon or report every check as a genuine failure — so the
scripts stay covered by the suites that run them for real. Its coverage was extracted from
`tests/acceptance/repo-jur/`, which like every frozen acceptance directory is never re-run.

**`scripts/test-lock.sh` is the sixth** (`repo-os9`): it locks temp directories under a
temp pipeline root, so it needs no Docker, no daemon and no target repo — which is itself
the design under test, since the lock being preflight's *first* gate is what leaves
anything about a refused run reachable from a task container. Beyond the frozen suite it
covers the case that can only be reached by **planting** a record: a holder whose pid reads
as alive but that cannot be the process that took the lock. Every one of those fixtures is
planted against a genuinely live pid, so an implementation trusting `process.kill(pid, 0)`
alone blocks the machine forever and the suite says which check noticed — a lock from
before a reboot (the uptime counter only resets at boot), a lock older than the host's
uptime, and on Linux a pid whose `/proc` start time no longer matches. It also pins the
two rules that are easy to lose in a refactor: `release` removes only a record that says it
is ours, and an abort at a *later* preflight gate still frees the project. Its coverage was
extracted from `tests/acceptance/repo-os9/`, which like every frozen acceptance directory
is never re-run.

**`scripts/test-sweep-hygiene.sh` is the seventh** (`repo-zje`): it copies the *real*
`scripts/test-all.sh` into a temp fake root and drives it with a recording stand-in for
`docker`, reached through the `${SWEEP_DOCKER:-docker}` seam every docker call in the sweep
now goes through — the `docker info` and `docker image inspect` prechecks included, since a
bare call there aborts the sweep before a stand-in is ever consulted. Copied, never invoked
in place: `test-all.sh` takes a lock, and a suite running inside the sweep would deadlock
against the sweep that launched it.

What it covers is the cleanup block that used to sit at the bottom of each suite's turn,
which was wrong in four compounding ways: it was gated on `pipeline-net` still existing (a
suite that leaked containers but no network got none of it), the stray-container sweep was
gated *again* on the suite having timed out (a suite that exited 1 having orphaned
containers was not cleaned at all), the filter was `ancestor=pipeline-base:local`, which
cannot match `pipeline-proxy:local` — the one container the sweep itself indirectly creates
— and the summary note was a fixed string, so anything removed was echoed to the console
and never reached the table a human reads. Removal now lives in `scripts/sweep-reclaim.js`
and runs after *every* suite; the note names what went, by identity.

**Ownership is a before/after snapshot diff intersected with an allowlist, never a name
match.** That is the half worth defending. Three suites were force-removing containers they
did not create: `docker ps -aq --filter name=task- | xargs -r docker rm -f` looks like a
prefix match and is a substring one, so it took `my-task-runner` — or anything else on the
host whose name merely contains `task-` — with it. The reclaimer removes a resource only if
it was absent from the listing taken before the suite ran *and* matches the pipeline
allowlist (`pipeline-base:local` / `pipeline-proxy:local` ancestry, the exact name
`pipeline-proxy`, a `task-` prefix anchored at position 0, the `pipeline-net` network), and
the three suites take a snapshot at their top and reclaim against it in their trap. A
baseline that could not be taken is *not* treated as "nothing was here": no baseline, no
removal, or the first failed listing would remove every pipeline container on the machine.

That ownership rule is also why a stand-in is safe here when a PATH stub for
`pipeline-net.sh` was rejected as unsafe (see the network-names suite above): `down` removes
the network and the proxy by name and unconditionally, so a stub that failed to intercept
would delete the real ones, whereas a missed seam here yields an empty diff and removes
nothing. The stand-in is stateful on purpose — the stub suite drops a marker and the
recorder reports the leftover only once it exists — because a recorder that answered every
listing identically would put the leftover in the *before* listing too, where a correct
reclaimer rightly ignores it, and the fixture could not then tell a working reclaimer from a
broken one. It is `process.execPath` with the recorder preloaded through
`NODE_OPTIONS=--require "<stub>"` (forward slashes, quoted — defect 9), never a `#!/bin/sh`
file, because `sweep-reclaim.js` reaches the seam with `spawnSync` and no shell.

Two guards in it are negative on purpose, so they cannot be satisfied by code that never
runs: `test-all.sh` must contain no `docker rm`, no `docker network rm` and no
`pipeline-net.sh down` of its own, and no suite in the discovered set may select containers
by an unanchored `--filter name=`. A third checks over the discovered set that every suite
bringing `pipeline-net` up tears it down from an `EXIT` trap — `test-egress.sh` and
`test-egress-check.sh` tore down at the bottom of the script instead, which their own early
`exit 1` paths skipped.

**The host obligation, and it is the whole point of the change:** `bash
scripts/test-all.sh` on the reference host, once, against the real daemon. Everything above
is proven against a recording stand-in, which by construction cannot show that the real
`docker ps` / `network ls` output parses the way the reclaimer expects, nor that a suite's
own `EXIT` trap and the sweep's per-suite reclaim agree about what is already gone. Two
things to read in the summary table: the `NOTES` column should name identities rather than
a fixed phrase, and it should be **empty** for a suite that cleaned up after itself — a note
on every row means the reclaimer is claiming resources the suites already released. Also
expect the trap criterion to go red for a moment when a branch adding a new
`scripts/test-*.sh` merges: the criterion is checked over the *discovered* set, so a new
suite is covered the day it lands, which is correct behaviour and not a regression.

Left alone deliberately, and filed rather than fixed at the time: the `ASSERTS` column
counted only `PASS ` lines and not `ok - ` lines, so several suites under-reported their
check counts (`docs/IDEAS.md`, 2026-07-30). Same script, different decision — which of the
repo's two pass vocabularies should win is a choice, not a patch, and bundling it there
would have put a coverage-reporting change inside a hygiene task. **Fixed since, as its own
task** (change-log row `repo-0ay`): the column is now headed `PASSED`, counts both
vocabularies, and is decided by `scripts/sweep-assertions.js` — see below.

**Why it reads bytes and never skips a "binary" file.** This suite exists because
`publish-sanitize` missed a private project name in `tests/acceptance/repo-006/test.js`,
and so did the first automated sweep that went looking for it: that file masks backtick
spans with a **literal NUL byte**, so git classifies it as binary and `git grep` skips it
by default — it is the only binary file in the repo, and it was the one holding the leak.
A hand pass and a `git grep` pass failed on the same file for the same reason. Negative
case 3 in the wrapper plants a term in a file containing a NUL and fails the suite if the
checker does not find it, so that specific blindness cannot come back. This is the
"assert the artifact is *right*, not merely present" rule (§3.6) applied to an audit: a
scanner reporting zero findings and a scanner that cannot see the file look identical.

**`scripts/test-concurrency.sh` is the eighth** (`repo-teq`): it requires `runner/run.js` as
a module and drives the exported `drainQueue` directly, plus the `PIPELINE_EXEC_STUB` branch
of `executeTask` with shell stubs of its own — no Docker, no daemon, no target repo. Its
first check is that requiring `run.js` runs *nothing*, in a child process before this suite
requires it in-process: an unguarded `main()` would `process.exit` on the missing config and
the suite would report nothing at all rather than a failure.

Three things live here that the frozen directory cannot cover going forward. **The seam is
asynchronous**, proved by rendezvous between two real child processes — under the old
`spawnSync` the first stub gives up waiting for a peer that cannot start until it returns, so
the check is discriminating and not decorative. **The stub's environment contract**
(`ISSUE_ID`, `TASK_DIR`, `WORKSPACE`, `RUN_DIR`) and its `124 -> killed` mapping are pinned,
because three Docker suites depend on both and none can run in a container. And **the
scheduler's edges**: an empty queue, a bound wider than the queue, a bad bound, and a task
body that throws. Like every suite extracted this way, the frozen `tests/acceptance/repo-teq/`
stayed exactly where it is — extract, never move.

**`scripts/test-pause-gate.sh` is the ninth** (`repo-i9y`): it drives `createPauseGate`
directly and `runner/run.js`'s exported `runOneTask` through its seams (`PIPELINE_BD_CMD`,
`PIPELINE_EXEC_STUB`, `PIPELINE_GH_CMD`, and a local bare repo as `targetRepoRemote`), so
the whole run-level park is provable with no daemon. **Nothing in it turns on wall clock**:
"has not settled yet" is judged by draining the event loop with `setImmediate` and ordering
is judged from an events array, because a park is a thing that *sleeps* and a suite that
measured it by elapsed time would either take a day or flake on a loaded machine. It
asserts its own check count (≥ 90) as well as its exit code, because a park that is never
exercised looks exactly like a park that works. What it deliberately does not cover: a real
run at concurrency > 1 against a genuine usage limit, which needs a closed subscription
window and stays a host obligation.

**`scripts/test-sweep-assertions.sh` is the tenth** (`repo-0ay`): it covers the sweep's own
reporting. `scripts/sweep-assertions.js` decides the summary's per-suite count as a pure
function over a log body — the `sweep-reclaim.js` precedent — and the suite plants logs at it
and then drives a *copy* of the real `scripts/test-all.sh` over stub suites to check that the
decision reaches the rendered table. Three fixtures are built to be discriminating rather
than plausible. **The mixed log** makes the shell count, the node count and their sum three
different numbers (2, 4, never 6), because a counter that adds them is otherwise
indistinguishable from one that does not. **The genuine zero** is planted beside a log with
no assertion lines at all, since `found:false` and `count:0` are only separable if both
exist — the column renders the first `?` and the second `0`. And **the shell-heavy log** (40
`PASS ` lines beside one `ok - `) pins the direction that matters for the guard: this change
may never make a suite's number *drop*, so where the shell count is larger it wins outright.
The suite also runs the sweep with the helper deleted, because
`tests/unit/sweep-hygiene.test.js`'s temp root does not copy it and a missing counter must
degrade to the old grep rather than to an empty column. What it does not cover: the reference host's own vocabularies, if a future
suite invents a third — the counter reports the vocabulary it counted precisely so that
shows up as a number that stops moving, but nothing asserts on the real sweep's output.

**`scripts/test-trace.sh` is the eleventh** (change-log row `trace-ledger`): it covers
`scripts/trace.js`, the spec-to-code traceability report and its deterministic backfill.
It needs git and node only — the end-to-end cases build throwaway git repositories under
the OS temp directory and drive the real CLI against them, so it touches neither this
repo's history nor its tree. The fixture history carries the discriminating trap: a box
ticked by one issue's commit and reworded by a later id-less commit, so a naive-blame
backfill returns "unrecoverable" where the expected answer is the issue id, and the two
implementations cannot both pass. Fixtures are CRLF because the reference host is CRLF and
containers see LF; the write path must preserve what it found, and an assertion pins that.

**`scripts/test-verdict.sh` is the twelfth** (change-log row `repo-1ie`): it covers
`scripts/verdict.js`, the review verdict recorder. It needs node only — every case builds a
throwaway runs root under the OS temp directory and drives the real CLI against it, so it
never reads or writes this machine's own `runs/` tree (the wrapper unsets `VERDICT_RUNS_DIR`
for exactly that reason). The fixtures are shaped against the plausible wrong answers rather
than the happy path: the `startedAt`-newest run is chosen while its runId sorts older and its
mtime is fresher, so runId-sort and mtime-sort each pick a different run; runs whose
`startedAt` is absent, unparseable or a number all have to sort oldest; and the runs root
carries the noise a real one does — a plain file, `sweeps/`, an empty directory, a `run.json`
that does not parse, and two that parse to a JSON array and a JSON string. Sixteen refusals
are asserted twice over — non-zero exit, *and* a recursive content-hash snapshot of the tree
unchanged — because validate-after-write leaves a stub behind that a path listing cannot see.
Two checks are structural rather than behavioural: the source requires node built-ins only
and never `child_process`. Self-containment is what lets a copy of that one file work from
any repo-shaped root, and spawning nothing is what lets it run where `bd` was never
installed; both decay silently the first time someone reaches for a shared helper, and
neither is visible in any behavioural test.

**`scripts/test-audit-runs.sh` is the thirteenth** (change-log row `repo-73k`): it covers
`scripts/audit-runs.js`, the run-history audit of §5. It needs node only — every case
builds a throwaway runs root under the OS temp directory and drives the real CLI against
it through the `AUDIT_RUNS_DIR` seam, so it reads neither this repo's tree nor the real
corpus. Three things it holds that nothing else can. The **pure-reader contract**, checked
by a recursive path-plus-content-hash snapshot of the runs root, the script's own directory
*and* a dedicated empty working directory — a "helpful" cache most plausibly lands in the
cwd, which a narrower snapshot would not see. The **channel keys**: one fixture status file
carries `specConcerns` *and* a decoy `concerns` array of a different length, so the misread
that made the hand pass report a 43-use channel as never used produces a different number
and cannot pass. And the **quantile method**: the sample set `[10, 20, 40, 80, 1000]` is
chosen so p95 is the sole discriminator between nearest-rank (1000, an observed sample) and
type-7 interpolation (816, a number no run ever produced) — interpolation is what would
quietly break byte-determinism. It also pins the structural constraints no behaviour can
see: every `require` target a node built-in, no `child_process`, no `fs` write API, because
the script is meant to be copied and that property decays silently.

**`scripts/test-scope-gate.sh` is the fourteenth** (change-log row `repo-cl9`): it covers
`runner/scope.js`, the host's final file-scope gate of §4.5. It needs node and git only —
every case builds a throwaway git repository under the OS temp directory and drives the
real `checkScope` / `readScopePolicy` against it, so it reads neither this repo's tree nor a
live remote. It exists because the frozen acceptance directory `tests/acceptance/repo-cl9/`
is an artifact of a finished task and is never re-run, while the gate keeps changing
underneath it. Where it goes past the frozen suite, on purpose: the malformed lists the
frozen test does not exercise (empty, duplicate, absolute, drive-rooted), a **committed**
out-of-scope change (the frozen runner path commits but its unit cases are all uncommitted,
so the two changed-path sources must union), a **deletion** of a non-listed file (the git-mv
case only deletes a *listed* file), and that `readScopePolicy` reads the **fork-point**
config so a worktree edit to `scopePolicy` cannot widen the gate. Its changed-path detection
is CRLF-safe by construction — a commit-to-commit `git diff` for committed changes (blob to
blob, immune to autocrlf) unioned with `git status --porcelain` for the rest (which compares
through git's own eol filters), never a worktree `git diff` that reports every file on a
CRLF checkout (§3.6 CRLF rule).

**`scripts/test-heldback-store.sh` is the newest Docker-free suite** (change-log row
`held-back-tests`, task `repo-h6w`): it covers `scripts/heldback.js`, the planning-time step that
stores a held-back set and publishes it to `origin` — the other end of everything the two
paragraphs below consume. It needs node and git only and builds throwaway repository pairs under
the OS temp directory, so it runs inside a task container; the tool is always driven as a child
process from a working directory that is **not** the target, which is the fixture a tool reading
the working directory in place of `--repo` would have written to. See the step-eight entry at the
top for the fifteen mutations it was proven against and for the two that no fixture on a Linux
host can see.

**`scripts/test-heldback-required.sh` was the newest Docker-free suite before it** (change-log
row `held-back-tests`, task `repo-ku6`): it covers `runner/heldback-required.js` and
`runner/run.js`'s `runQueue` — the endpoint-mode requirement that a ready task have a held-back
set on the remote before it is launched at all. It needs node and git only, builds throwaway
bare repositories under the OS temp directory, and drives the real `runQueue` with Beads, the
task container, the forge and `docker image inspect` behind the `PIPELINE_BD_CMD`,
`PIPELINE_EXEC_STUB`, `PIPELINE_GH_CMD` and `PIPELINE_DOCKER_CMD` seams, so it touches neither
this repo's tree nor its `workspaces/` and `runs/` trees and runs inside a task container. Three
mutations were run against it before it shipped, each reddening exactly the checks that argue
for the decision it undoes: dropping the `spawnSync` timeout turns the bound's two checks red
(and nothing else — the stand-in answers, it does not hang), matching the ref prefix anywhere in
the name instead of at its start turns the two decoy checks red plus five more that watch which
tasks launched, and reading a failed check as an empty list turns the "not the no-tests reason"
check red. The frozen `tests/acceptance/repo-ku6/` is the per-task gate and is never re-run; this
suite is the ongoing coverage.

**`scripts/test-heldback.sh`** (change-log row
`held-back-tests`, task `repo-gvm`) covers `runner/heldback.js`, the host step that runs
a task's held-back set against the branch the container produced (§3.1, §4.4). It needs node
and git only — every case builds throwaway repositories under the OS temp directory and
replaces Docker with a recording stub through `PIPELINE_DOCKER_CMD`, so it touches neither
this repo's tree nor its `workspaces/` and `runs/` trees, and it runs inside a task
container. `runner/heldback.js` was **deliberately unreachable from the runner** for its
first two steps: `repo-gvm` built `absent`, `pass` and `fail`, `repo-13o` built the eight
no-verdict reason codes, the time cap and the cleanup, and nothing called any of it.
`repo-6c0` wired it in — `runOneTask` is now its one caller and the frozen
`tests/acceptance/repo-6c0/` covers the wiring, so this suite is still the only coverage of
the module's own behaviour. The rule that was in force from the first step is the one worth
restating: a remote that could not be asked never yields `absent` and never yields `pass`,
because reading silence as "there is no held-back set" would publish a green that no
held-back test ever ran. Docker's own exit codes 125/126/127 are the same argument one
layer down — they are `container-not-started`, never `fail`, because a container that never
started has said nothing about the tree, and reporting silence as a test failure would
blame the agent for the host.

Where the suite goes past the frozen `tests/acceptance/repo-gvm/`, on purpose, because that
directory is an artifact of a finished task and is never re-run: an in-tree
`.gitattributes` demanding `eol=crlf` **on top of** a global `core.autocrlf=true` — the
frozen fixture has only the global setting, which a checkout-based export survives on a
Linux host, so this is the one fixture that separates reading the blobs from checking the
tree out; an executable file, a committed path with a space in it and a nested held-back
directory, none of which the frozen suite's two flat ASCII files can see; a task workspace
carrying its **own** `refs/pipeline/heldback/<id>` at a different commit, which is the half
of "ask the remote, never the clone" that a `git -C <ws.dir> ls-remote` implementation
passes; and the near-miss ref names asked of the matcher directly, so a prefix or pattern
match is caught at the line that makes the mistake. Eight one-line mutations on a copy of
the module were each run against both suites before shipping: a prefix-matched ref, a
line-ending conversion in the export, `ls-remote` aimed at the clone, the prefix without its
trailing slash, the branch's own `verifyCommand`, `HEAD` instead of the task branch, the
credentials left in Docker's environment, and a trimmed output tail. Seven reddened the unit
suite immediately; the eighth (`HEAD` for the branch) was caught only by the frozen suite
until the unit fixture was given a HEAD on a different branch, which is the whole argument
for mutating rather than reading.

**`repo-13o` added four more fixtures of that kind**, each separating two implementations the
frozen `tests/acceptance/repo-13o/` cannot tell apart. A held-back commit carrying three
**near misses** of the issue prefix and no held-back file — the issue's own directory as a
*file* of that exact name, the neighbouring id, and the whole prefix appearing further down
another path — because each is accepted by one of the loose readings of "under
`tests/heldback/<id>/`", and each runs a container against tests this issue never had. A
fork-point `verifyCommand` of `true`: present, truthy, and still not a command, so a check
that asks only whether one is *there* hands `sh -c` the word `true` and the prefix, which
exits 0 and tests nothing. A branch name that resolves as a **revision** but not as
`refs/heads/<name>` (`origin/main`), beside the frozen suite's tag of a ghost name. And an
unexpected failure raised **after** the ref has been listed, which is the only fixture that
can see the clause "`internal` carries no other key, whatever was already known" — every
fixture that fails before the remote is asked knows nothing to leak.

Where the clock starts needed **two** checks, not one, and they are not interchangeable. A
behavioural fixture whose `cfg` getters block for six seconds against a four-second cap
catches the implementation that records a **deadline at entry** and later asks for the time
remaining: the remainder is already negative when the container is launched, so a container
that ran for milliseconds is killed. It cannot catch the other shape — a timer *armed* a few
lines early, after the blocking reads but before the launch — because by then the six seconds
are already spent; that one is held structurally, by an ordering check on the source. Both
were proven by mutation, and each mutation reddens only its own check. The ordering check
itself had to be corrected during the task: keyed on `startDocker(args)` it matched the
function's own **parameter list** hundreds of lines above every timer and passed for a module
whose cap was armed before the container existed, so it keys on the call site
(`= startDocker(args)`) instead. Five further mutations were run: no cleanup at all (15 red),
`internal` reporting the commit it knew (1), the `ws` fields read inside the steps rather
than hoisted, so a malformed `ws` is reported as whichever step touched it first (1), waiting
for the run process after the kill (1), and letting the killed process report the result (3).

**A full sweep ran** after the five dogfood/queue PRs merged to `main`: all 18
suites green, including `e2e.sh` (32 assertions, real PR opened and cleaned up). Two were
red before the fixes above — `test-runner-queue.sh` (hung; defect 6 plus two stale
fixtures: the pinned reset timestamp, and an assertion on `results.json`, which T17 had
renamed to `run.json`) and `test-fixture.sh` (leftover state from an earlier
`e2e.sh --keep`). **`test-entrypoint.sh` was fine** — repo-52m's docs-phase rewrite kept
the stub path compatible, because `status.js summary` falls back to the raw file when
there is no JSON envelope. The lesson generalizes: the suites that break are the ones
nobody re-runs, and T12 had accumulated three separate staleness bugs from T15 and T17.

**That re-run happened only because someone asked** — nothing made it a habit, and the
gap outlived the defects it found. `scripts/test-all.sh` closes it: one command, all
18 suites, a summary you can paste. It is deterministic scaffolding like everything else
in the control path (hard rule 7). `CLAUDE.md` names when to run it — after merging a
batch, before a shadow run, on picking up a cold branch.

**First sweep, 2026-07-26: 17 of 17 green in 9:38** (`--skip e2e`; `e2e.sh` adds ~5 min
and opens a live PR, so it is excluded only when a run is unattended-unsafe, not by
default). The slowest four are `runner-queue` 2:17, `runner-container` 1:28, `publish`
1:20, `workspace` 1:14 — the whole thing is a coffee break, not an overnight job, which
is the number that matters for whether the habit sticks. Note what the sweep does *not*
do: it does not run itself. Automating it (a post-merge hook, a schedule) was considered
and deferred — `e2e.sh` opening a live PR means the trigger needs a policy, not just a
hook, and 10 minutes is cheap enough that a named ritual may be sufficient.

**Second sweep, after merging PRs #10, #11 and #13: 19 suites, 18 green.** The one red was
`test-runner-memory`, added by `repo-dhp` minutes earlier — defect 9. This is the sweep
paying for itself on its first real use, and it is the case for the habit in one line:
**the defect was invisible to every other gate the pipeline has.** The task's own frozen
tests passed, the verifier passed it, the PR review passed it, and it was still broken on
the machine the suite exists to run on.

**Third sweep, after merging #14 and #15: 20 of 20 green in 10:55**, including `e2e`'s 32
assertions and both new suites (`test-changelog` 21 checks, `test-runner-memory` green on
the host this time). That is the whole of 2026-07-26's work verified together rather than
task by task.

**Gap worth knowing:** `runner/memory.js` (both §3.6 channels) has no
`scripts/test-runner-*.sh` suite — its coverage lives in the Docker-free acceptance tests
at `tests/acceptance/repo-eyn/` and `tests/acceptance/repo-4gp/`, which drive it through
the `PIPELINE_BD_CMD` stub seam. Fold it into a `test-runner-memory.sh` if the module
grows past the two entry points. The same is true of `pipeline/envelope.js` and
`status.js summary`: their coverage is `tests/acceptance/repo-52m/` and
`tests/acceptance/repo-wxh/`, which drive the whole entrypoint with a `PIPELINE_AGENT_CMD`
stub and a stub `verify.js` (never the real verifier — that would self-nest, the
shadow-01 lesson). Note the seam between those two: a verifier run covers only the task's
own directory, so `repo-wxh`'s suite shells out to `node tests/acceptance/repo-52m/test.js`
and asserts exit 0. That is the only thing standing between a change to `envelope.js` and
a silent regression in the one-argument `parse(text)` that `status.js summary` depends on
— `scripts/test-entrypoint.sh` needs Docker, which the container cannot run. A later task
touching this module should chain the same way.

**Gap worth knowing:** `pipeline/envelope.js` and `status.js summary` have no
`scripts/test-*.sh` suite — their coverage is `tests/acceptance/repo-52m/`, which drives
the whole entrypoint with a `PIPELINE_AGENT_CMD` stub and a stub `verify.js` (never the
real verifier — that would self-nest, the shadow-01 lesson). That is a frozen artifact of
a finished task, so nothing re-runs it: the modules are untested going forward. The same
gap covered `runner/memory.js` until repo-dhp closed it by extracting
`tests/acceptance/repo-eyn/` + `repo-4gp/`'s coverage into `tests/unit/memory.test.js`
(the frozen directories stayed put — extract, never move). Extracting the entrypoint
coverage the same way is the obvious next one, and the `PIPELINE_AGENT_CMD` stub it needs
must be a `.js` file run through `process.execPath` for the same EFTYPE reason.

**Fourth sweep, after merging #16 (the epic filter): 20 of 20 green in 10:59.**
`test-runner-queue` passed its full 24 assertions — it is the suite whose six greps of the
queue-summary line `repo-4l8` rewrote, confirmed on merged `main` and not only on the task
branch. That gap was known before the task ran: the frozen tests for `repo-4l8` cannot
reach `run.js`'s log line at all (it sits behind `loadToken` and the Docker preflight, and
`--dry-run` returns before the task loop), so the spec named this Docker suite as the
thing that covers it instead of pretending a frozen test could. Checking it before merge —
and again on `main` — is what that admission is for.
