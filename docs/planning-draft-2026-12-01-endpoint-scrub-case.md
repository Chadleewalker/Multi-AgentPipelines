# Planning draft — endpoint scrub ignores letter case (2026-12-01)

**Status: "Done means" approved by Chad on 2026-12-02; text placed on issue `repo-783`. Frozen on 2026-12-02:
the tests are under `tests/acceptance/repo-783/`. Freeze gate RED (the tests fail on
today's code; control green), spec lint clean, scope check ok, guards declared: 2. The open
question below is still unanswered.**

Source: the bug filed on 2026-12-01 while reviewing `repo-yf0` (PR 193) — "Endpoint mode:
scrub the endpoint address from PR text regardless of letter case". Design reference:
DESIGN.md 4.8 and 4.12; change-log row `model-endpoint`.

## Next steps

1. Chad approves the "Done means" list below, and answers the one open question.
2. Put the approved text on the filed bug, place the two draft tests under
   `tests/acceptance/repo-783/`, run the freeze gate, spec lint and scope check, and
   report the results and guard count.
3. Freeze (commit the tests to `main`, push) — on Chad's go-ahead.
4. Run the task — on Chad's go-ahead.

## The problem

In endpoint mode the host replaces the endpoint's address with `[endpoint]` in the
review-request body before it leaves the machine. The replacement compares letters exactly.
A host NAME is the same host in any letter case, so a body that spells the name with
different capitals than the run config publishes it unscrubbed. A numeric address has no
letter case and is not affected.

Probed on the merged code with the fixture name `models.example.test` in the config:
`Models.Example.Test` and `MODELS.EXAMPLE.TEST:8080` in the body both survive.

## The task

**Title:** Endpoint mode: scrub the endpoint address from review-request text in any letter case

### Description

`scrubEndpoint` in `runner/publish.js` replaces every form of the run's endpoint address in
the review-request body with `[endpoint]`: the URL as the config wrote it, scheme-host-port,
host:port, and the bare host. Each form is matched without regard to letter case, in the
scheme as well as the host. Everything else about the replacement stays as it is: longest
form first, the whole body covered, both forges, the body file and the body passed by
value, and nothing replaced when the run names no `modelEndpoint`.

### Constraints

Allowed implementation files: runner/publish.js, tests/unit/pr-body.test.js, tests/unit/forge.test.js, DESIGN.md, docs/STATUS.md, docs/pipeline-diagram.md, CLAUDE.md.

- Evidence only: none of this changes an outcome, a push or whether a review request opens.
- The forms are addresses, not patterns: a `.` in an address matches a literal dot and
  nothing else. If the replacement is built on a regular expression, every form is escaped.
- The text around a replaced address is not altered, and its own letter case is kept.
- The placeholder stays `[endpoint]`.
- `scripts/test-pr-body.sh`, `scripts/test-forge.sh`, `scripts/test-sanitize.sh` and
  `scripts/test-changelog.sh` stay green. Fixture addresses only: `192.168.50.10` and
  `models.example.test`. No real address goes into a tracked file.
- Out of scope, each recorded as a known limit: files the agent commits are not scrubbed;
  the model name shown in the body is not scrubbed; the manifest, the report and the run
  log are not scrubbed (they stay under the git-ignored `runs/`).

### Done means (tests in tests/acceptance/repo-783/)

1. With the config naming the host in lower case, a review-request body that spells the
   full URL, host:port and bare host in other letter cases contains the host in no letter
   case; each occurrence reads `[endpoint]` and the words around it are intact. Checked on
   the body file and the body passed by value, for both forges.
2. The same holds when the config itself names the host with capitals and the body spells
   it in lower case, in a third mix, or exactly as the config wrote it.
3. A numeric address, and a host name spelled exactly as the config wrote it, are scrubbed
   as they are today; text that is not the endpoint is left unchanged `[guard]`.
4. A default-mode body carries planted host names untouched, with no `[endpoint]` and no
   alternate-endpoint sentence `[guard]`.

## Open question for Chad

**Should the model name in the review-request body be shortened when it is a folder path?**
The live trial's model name is a path that includes a user folder name, and the body shows
it in full. On a private target that is harmless; on a public one it publishes a detail of
the machine. Options: leave it (current behaviour, private targets only); or show only the
last path segment in the body while the manifest and report keep the full name. This draft
leaves it alone. If you want it changed, it becomes a fifth criterion or its own task.

## Planning-session record

- Draft tests (not frozen): `runs/planning/scrub-draft-tests/scrub-any-case.js` (criteria
  1 and 2) and `guard-scrub-unchanged.js` (criteria 3 and 4), in the git-ignored `runs/`.
  Both drive the real `runOneTask` through the same seams as the frozen
  `tests/acceptance/repo-yf0/endpoint-mode.js`, whose harness they inline.
- Checked on a scratch copy of `main` at `73ae944`:
  - today's code: `scrub-any-case.js` 24 pass / 40 fail (red); the guard 42 pass / 0 fail;
  - a corrected `scrubEndpoint` (case-insensitive search, no regular expression): 64 / 0
    and 42 / 0;
  - a half fix that also tries the lower-case spelling only: still red, 24 / 40.
- Guards declared: 2 (criteria 3 and 4).
- 2026-12-02, in the main copy at `73ae944` with the tests under `tests/acceptance/repo-783/`:
  freeze gate RED (real run exit 1, control exit 0); `scrub-any-case.js` 24 of 64 checks pass,
  `guard-scrub-unchanged.js` 42 of 42; spec lint clean; `admitScope` on the issue text ok.
