# Planning draft — more tasks at once in endpoint mode (2026-12-03)

**Status: decisions approved by Chad 2026-12-03 (cap 8 in endpoint mode, 3 on the subscription).
Design amendment written in `DESIGN.md` (4.12, 7, change-log row `endpoint-concurrency`); issue
`repo-b6k` created and parked; acceptance test written. Spec lint clean, allowed-files list
admitted, freeze gate RED with 5 guards declared, publication check passed. **Not frozen: nothing
is committed. Waiting for Chad's approval to freeze.**

No real machine address or model folder path appears in this file; this repository is public.

## Next steps

1. Chad reviews this draft and answers the two open questions at the end.
2. Write the design amendment below into `DESIGN.md` with its change-log row, interactively,
   and run `bash scripts/test-changelog.sh`.
3. Create the Beads issue, write the acceptance tests, run the spec lint, the allowed-files
   check and the freeze gate (must be red, guards labelled and counted).
4. Report the freeze-gate result to Chad; freeze on his approval.
5. Commit, push and the pipeline run each on Chad's go-ahead.

## What this is

`concurrency` in a run config says how many task containers one runner works at once. It
accepts 1 to 3. On 2026-12-02 a trial asking for 4 at once on the Mac Studio was refused at
load time.

The ceiling of 3 exists for one reason, stated in `runner/config.js` and `DESIGN.md` §7: every
task at once draws on the same Claude subscription usage window, so more depth empties the
window faster and then the whole run parks. That reason does not apply in endpoint mode, where
the task containers talk to a model server the user runs and no subscription is involved.

## Decision proposed

**Raise the ceiling to 8 in endpoint mode only. Leave it at 3 on the Claude subscription. The
default stays 1 in both.**

Why not raise it everywhere:

- The subscription reason still holds for Claude runs. Eight Claude tasks at once would empty
  the usage window in a fraction of the time and compete with Chad's own interactive use.
- It keeps the existing frozen test for the original concurrency task (`repo-teq`) valid as
  written. That test pins "3 loads, 4 is refused" for a config that names no endpoint. Raising
  the ceiling everywhere would mean changing an already-frozen test, which needs its own
  approval and leaves `main` red between the re-freeze and the merge. Raising it only in
  endpoint mode needs no change to any frozen test.

Why 8: it is well above what one Mac Studio can serve usefully today, so the pipeline stops
being the limit, and it is low enough that a typing mistake cannot start dozens of containers
on the PC.

## Design amendment (to be written interactively, before the task is frozen)

`DESIGN.md` §7, the sentence "`concurrency` in `run.config.json`, default 1 and capped at 3"
becomes: default 1; capped at 3 when the run uses the Claude subscription; capped at 8 when
the run config names a model endpoint (4.8), because the subscription-window reason for the
lower cap does not apply there. One change-log row, slug `endpoint-concurrency`.

## The task (`repo-b6k`)

### Description

A run config that names a model endpoint (`modelEndpoint`) accepts `concurrency` from 1 to 8.
A run config that names no endpoint accepts 1 to 3, as today. In both, a config that names no
`concurrency` runs one task at a time, as today.

A value outside the range for its mode is refused when the config is loaded, before anything
starts, with a message that names `concurrency` and states the range that applies to that
config (1 to 8 with an endpoint, 1 to 3 without).

Nothing else about scheduling changes: the same bounded worker pool, results in ready-queue
order, one shared pause gate.

### Constraints

Allowed implementation files: runner/config.js, tests/unit/concurrency.test.js, scripts/test-concurrency.sh, run.config.example.json, README.md, docs/STATUS.md, docs/pipeline-diagram.md.

- No new dependencies.
- The frozen acceptance tests are never edited.
- `runner/config.js` keeps exporting `MAX_CONCURRENCY` with the value 3; the endpoint ceiling
  is a second exported constant.
- No change to `runner/run.js`, `runner/pause.js` or the manifest schema: the worker pool
  already takes any positive whole number, and the schema already allows any whole number
  from 1 up.

### Done means (tests in tests/acceptance/repo-b6k/)

1. A config with a model endpoint loads with `concurrency` 4, 5, 6, 7 and 8, and the loaded
   value is the one configured.
2. A config with a model endpoint and `concurrency` 9 is refused at load time with a message
   that names `concurrency` and the range 1 to 8.
3. At `concurrency` 8 the worker pool holds eight tasks in flight together and never more,
   proven by rendezvous (the fixture cannot complete unless eight task bodies are running at
   once), not by wall-clock time `[guard]`.
4. A run at `concurrency` 8 records 8 in `run.json`, and that manifest validates against the
   schema `[guard]`.
5. A config with no model endpoint still loads 1 to 3 and still refuses 4, with a message
   that names `concurrency` and the range 1 to 3; `runner/config.js` still exports `MAX_CONCURRENCY` as 3 `[guard]`.
6. A config that names no `concurrency` loads as 1, with and without an endpoint `[guard]`.
7. `bash scripts/test-concurrency.sh` and `bash scripts/test-pause-gate.sh` pass `[guard]`.

## What this will not do

- **It will not make Beam faster on the Mac as it is set up today.** On 2026-12-02 three tasks
  at once each took 2.1 to 2.8 times as long as alone; the three finished in about 30 minutes
  against about 36 one after another. The limit is how the Mac's model server shares one model
  between several requests. This change only removes the pipeline as a limit; the gain arrives
  when the server side changes or a faster endpoint is used.
- **It does not prove a real run at 4 or more.** The tests prove the scheduling. A real run at
  4 to 8 containers on the PC (memory, one shared proxy container, interleaved log lines) is
  proven only by a trial run afterwards on a throwaway project.

## Risks

- **PC load.** Each task is a container on the PC even though the model runs on the Mac.
  Eight containers building and testing at once may slow each other; unmeasured.
- **Overlapping files.** More tasks at once raises the chance that two tasks in one batch
  change the same file, pass separately and then conflict at merge. The planning rule against
  queueing overlapping tasks in one batch matters more at higher depth.
- **Pause behaviour in endpoint mode.** If the endpoint goes down mid-run, all tasks in flight
  hit the pause gate together. The gate is shared and built for this, but it has only been
  exercised with up to 3 in flight.

## Open questions for Chad

1. Is 8 the ceiling you want for endpoint mode?
2. Do you agree the Claude-subscription ceiling stays at 3? (Recommended: yes, for the reasons
   under "Decision proposed".)
