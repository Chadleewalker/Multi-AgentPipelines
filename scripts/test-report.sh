#!/usr/bin/env bash
# Copyright 2026 Chad Walker
# SPDX-License-Identifier: Apache-2.0

# T17 acceptance checks (V1 backlog T17; DESIGN.md 4.9, 4.12).
# Ordering, schema conformance, content, and byte-identical regeneration are checked
# against a synthetic multi-outcome manifest (fast, deterministic); a real end-to-end
# run is T21's job.
# Run from Git Bash:  bash scripts/test-report.sh
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"
FAIL=0
pass() { echo "PASS  $1"; }
fail() { echo "FAIL  $1"; FAIL=1; }
trap 'rm -rf "$TMP"' EXIT

echo "== T17 checks =="

# --- Synthetic run covering every outcome, deliberately out of scrutiny order ---
node -e '
const { writeManifest, writeReport } = require(process.argv[1] + "/runner/report");
const dir = process.argv[2];
const tasks = [
  { issueId: "i-done1", title: "clean pass", outcome: "done", exitCode: 0, branch: "task/i-done1",
    pushed: true, prUrl: "https://example.test/pr/1", attempts: 1, pauses: 0, activeSeconds: 12,
    diffLines: 4, changeSummary: "Added the widget.",
    // §3.7 on a FIRST-TRY DONE on purpose: that outcome sorts last, so this is the place a
    // concern is most likely to go unread. The first one ever raised in a real run was here.
    specConcerns: ["the frozen test asks for two contradictory things", "the fixture path is wrong"],
    // repo-cl9: the required build gate ran and passed — the report must display it.
    verification: { acceptance: "pass", build: "pass", regressions: "pass" }, attemptNotes: ["run x: outcome done"] },
  { issueId: "i-retry", title: "passed on retry", outcome: "done", exitCode: 0, branch: "task/i-retry",
    pushed: true, prUrl: "https://example.test/pr/2", attempts: 3, pauses: 1, activeSeconds: 90,
    diffLines: 40, changeSummary: "Fixed it eventually.",
    verification: { acceptance: "pass", regressions: "absent" }, attemptNotes: ["run x: outcome done"] },
  { issueId: "i-fail", title: "internal error", outcome: "failed", exitCode: 30, branch: "task/i-fail",
    pushed: false, prUrl: null, attempts: 0, pauses: 0, activeSeconds: 3, diffLines: 0,
    // repo-cl9: a branch blocked by the file-scope gate — nothing pushed, offending path named.
    scope: { ok: false, disallowedPaths: ["docs/secret.md"], reason: "changed path(s) outside the allowed list: docs/secret.md" },
    error: "container died", attemptNotes: ["run x: outcome failed"] },
  { issueId: "i-part", title: "regressions broke", outcome: "partial", exitCode: 0, branch: "task/i-part",
    pushed: true, prUrl: "https://example.test/pr/3", attempts: 1, pauses: 0, activeSeconds: 20,
    diffLines: 9, changeSummary: "Shipped it.",
    verification: { acceptance: "pass", regressions: "fail", evidence: "2 regression tests red" },
    attemptNotes: ["run x: outcome partial"] },
  { issueId: "i-stuck", title: "never converged", outcome: "stuck", exitCode: 10, branch: "task/i-stuck",
    pushed: true, prUrl: null, attempts: 3, pauses: 0, activeSeconds: 300, diffLines: 15,
    stuckState: "bailed after 3 failed verification attempts",
    verification: { acceptance: "fail", regressions: "absent", evidence: "assertion failed: out.txt missing" },
    attemptNotes: ["run x: outcome stuck"] },
  { issueId: "i-tamp", title: "edited frozen tests", outcome: "tampered", exitCode: 11, branch: "task/i-tamp",
    pushed: true, prUrl: null, attempts: 1, pauses: 0, activeSeconds: 8, diffLines: 2,
    verification: { acceptance: "tampered", regressions: "absent" }, attemptNotes: ["run x: outcome tampered"] },
];
const { manifest } = writeManifest(dir, { runId: "t17-synth", startedAt: "2026-07-25T20:00:00Z",
  finishedAt: "2026-07-25T21:00:00Z", targetRepo: "https://example.test/repo.git", tasks });
writeReport(dir, manifest);
' "$ROOT" "$TMP"

MAN="$TMP/run.json"; REP="$TMP/report.md"
[ -f "$MAN" ] && pass "run.json manifest written" || { fail "no manifest"; exit 1; }
[ -f "$REP" ] && pass "report.md written" || { fail "no report"; exit 1; }

# 1. Manifest conforms to its schema (the frozen contract the report reads).
# Order matters: Git Bash's npx.cmd launcher breaks absolute paths containing spaces.
# Prefer the quoted-argument Bash npx wrapper (change-log row `repo-34h`).
AJV=(npx --yes -p ajv-formats -p ajv-cli ajv -c ajv-formats)
command -v npx >/dev/null 2>&1 || AJV=(npx.cmd --yes -p ajv-formats -p ajv-cli ajv -c ajv-formats)
if "${AJV[@]}" validate --spec=draft2020 -s "$ROOT/schemas/run.schema.json" -d "$MAN"; then
  pass "manifest validates against run.schema.json"
else
  fail "manifest schema validation failed (see AJV output above)"
fi

# 2. Scrutiny ordering: tampered > stuck > partial > failed > done-with-retries > done-first-try.
ORDER=$(grep -o '^## [a-z0-9-]*' "$REP" | sed 's/## //' | tr '\n' ' ')
[ "$ORDER" = "i-tamp i-stuck i-part i-fail i-retry i-done1 " ] \
  && pass "report ordered by scrutiny needed" || fail "ordering wrong: $ORDER"
MORDER=$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).tasks.map(t=>t.issueId).join(" "))' "$MAN")
[ "$MORDER" = "i-tamp i-stuck i-part i-fail i-retry i-done1" ] \
  && pass "manifest itself is stored in scrutiny order" || fail "manifest order wrong: $MORDER"

# 3. done-with-retries outranks done-first-try (the tie-break inside 'done').
awk '/^## i-retry/{r=NR} /^## i-done1/{d=NR} END{exit !(r<d)}' "$REP" \
  && pass "done-with-retries sorts above done-first-try" || fail "done tie-break wrong"

# 4. Every task carries the five report fields (4.9).
for id in i-done1 i-stuck i-part i-tamp; do
  SEC=$(awk "/^## $id /,/^## [a-z-]*\$/" "$REP")
  echo "$SEC" | grep -q "Branch:" && echo "$SEC" | grep -q "What changed" \
    && echo "$SEC" | grep -q "Verification evidence" && echo "$SEC" | grep -q "Attempt notes" \
    || { fail "$id missing report fields"; break; }
done
grep -q "Branch:" "$REP" && grep -q "What changed" "$REP" && grep -q "Verification evidence" "$REP" \
  && grep -q "Attempt notes" "$REP" && pass "status/branch/changes/evidence/notes present per task" || fail "report fields missing"

# 5. Outcome labels are self-explanatory, and links behave per outcome.
grep -q "PARTIAL — acceptance passed, regressions failed" "$REP" && pass "partial labelled with its meaning" || fail "partial label missing"
grep -q "TAMPERED — frozen tests were modified" "$REP" && pass "tampered labelled" || fail "tampered label missing"
grep -q "STUCK — bailed after 3 attempts" "$REP" && pass "stuck labelled" || fail "stuck label missing"
grep -q "PR: https://example.test/pr/3" "$REP" && pass "PR links shown where a PR exists" || fail "PR link missing"
grep -q "PR: none — review the branch directly" "$REP" && pass "pushed-but-unPR'd branches flagged for direct review" || fail "branch-only review note missing"
grep -q "not pushed — file-scope violation" "$REP" && pass "scope-blocked branch names the file-scope block, not 'no commits'" || fail "scope-block branch reason missing"
grep -q "bailed after 3 failed verification attempts" "$REP" && pass "stuck state surfaced" || fail "stuck state missing"
grep -q "Rate-limit pauses: 1" "$REP" && pass "rate-limit pauses reported" || fail "pause count missing"
grep -q "6 task(s)" "$REP" && pass "summary counts tasks" || fail "summary missing"

# 5a-cl9. Build evidence and the file-scope block reach the report (repo-cl9).
grep -q "Build: \*\*pass\*\*" "$REP" && pass "report displays the build gate verdict" || fail "build evidence missing from report"
grep -q "File-scope violation — nothing pushed" "$REP" \
  && grep -q "docs/secret.md" "$REP" \
  && pass "report names the offending path of a scope-blocked branch" || fail "scope violation missing from report"

# 5b. Spec concerns reach the report (§3.7). Until this existed the host-side half of the
# channel was unbuilt and a concern reached only the status file — the agent could say "this
# spec is wrong" and no artifact a reviewer opens would carry it.
grep -q "Spec concerns raised (2)" "$REP" \
  && pass "spec concerns surfaced with their count" || fail "spec concerns missing from report"
grep -q "the frozen test asks for two contradictory things" "$REP" \
  && grep -q "the fixture path is wrong" "$REP" \
  && pass "every concern's full text is in the report" || fail "concern text truncated or dropped"
# Above the change summary, not below it: the reason for the section is that it is READ.
awk '/^## i-done1/{s=1} s&&/Spec concerns raised/{c=NR} s&&/^\*\*What changed/{w=NR; exit} END{exit !(c&&w&&c<w)}' "$REP" \
  && pass "concerns render above the change summary" || fail "concerns buried below the summary"
# EVIDENCE, NEVER A GATE (§3.5). The task carrying two concerns is a first-try `done`, and it
# must still sort dead last — a concern that could reorder the report would be a soft gate.
[ "$(grep -o '^## [a-z0-9-]*' "$REP" | tail -1)" = "## i-done1" ] \
  && pass "a concern does not change scrutiny order" || fail "concerns leaked into ordering"
grep -q "did not affect the outcome above" "$REP" \
  && pass "report states a concern changed nothing" || fail "concern disclaimer missing"

# 5c. And the PR body (§3.7), the artifact the person merging actually opens.
node -e '
const { buildPrBody } = require(process.argv[1] + "/runner/publish");
const body = buildPrBody({ issueMarkdown: "# spec", branch: "task/i-done1", runId: "t17-synth",
  outcome: { status: "done" }, verify: { acceptance: "pass", regressions: "pass" },
  status: { changeSummary: "Added the widget.", specConcerns: ["the frozen test is self-contradictory"] } });
const clean = buildPrBody({ issueMarkdown: "# spec", branch: "task/i-two", runId: "t17-synth",
  outcome: { status: "done" }, verify: { acceptance: "pass", regressions: "pass" },
  status: { changeSummary: "Added the widget." } });
const fail = (m) => { console.log("FAIL  " + m); process.exitCode = 1; };
if (!/Spec concern \(1\)/.test(body)) fail("PR body omits the concern heading");
else console.log("PASS  PR body carries the concern heading and count");
if (!body.includes("the frozen test is self-contradictory")) fail("PR body omits the concern text");
else console.log("PASS  PR body carries the concern text verbatim");
if (body.indexOf("Spec concern") > body.indexOf("## Change summary")) fail("PR body buries the concern below the summary");
else console.log("PASS  PR body puts the concern above the change summary");
if (/Spec concern/.test(clean)) fail("PR body invents a concern section when there are none");
else console.log("PASS  no concern section when none were raised");
// repo-cl9: the PR body displays the required build gate verdict when one ran, and shows
// nothing extra for a legacy target that declared no buildCommand.
const built = buildPrBody({ issueMarkdown: "# spec", branch: "task/i-b", runId: "t17-synth",
  outcome: { status: "done" }, verify: { acceptance: "pass", build: "pass", regressions: "pass" },
  status: { changeSummary: "Added the widget." } });
if (!/- Build: \*\*pass\*\*/.test(built)) fail("PR body omits the build gate verdict");
else console.log("PASS  PR body displays the build gate verdict");
if (/Build/.test(clean)) fail("PR body invents a build line for a target with no buildCommand");
else console.log("PASS  no build line when the target ran no build");
' "$ROOT" || FAIL=1

# 5d. A task with no concerns gains no section at all (the common case stays unchanged).
awk '/^## i-part/,/^## i-fail/' "$REP" | grep -q "Spec concern" \
  && fail "concern section rendered for a task that raised none" \
  || pass "tasks without concerns are untouched"

# 6. Regeneration is byte-identical (4.9: generated, never hand-edited).
cp "$REP" "$TMP/first.md"; cp "$MAN" "$TMP/first.json"
node -e '
const { writeManifest, writeReport } = require(process.argv[1] + "/runner/report");
const m = JSON.parse(require("fs").readFileSync(process.argv[2] + "/first.json","utf8"));
const { manifest } = writeManifest(process.argv[2], m);
writeReport(process.argv[2], manifest);
' "$ROOT" "$TMP"
cmp -s "$TMP/first.md" "$REP" && pass "report regeneration is byte-identical" || fail "report not idempotent"
cmp -s "$TMP/first.json" "$MAN" && pass "manifest regeneration is byte-identical" || fail "manifest not idempotent"

# 6a. Held-back results reach the report (4.4; change-log row `held-back-tests`). Its own
# manifest, deliberately: the fixture above is enumerated by three expectations at once — the
# exact ORDER string, the exact MORDER string and the "6 task(s)" count — so a row added to it
# cannot be added without editing all three (repo-4d8). renderReport is pure, so a second
# manifest costs nothing and keeps those three honest about the fixture they describe.
#
# What is pinned is PLACEMENT and REVERSIBILITY, not presence: the pass line directly after the
# regression line, the fail and error blocks directly under the evidence and above every later
# block, and — the half that discriminates — that deleting exactly the added lines gives back
# the report rendered from the same rows with no heldBack key at all. A report that merely
# mentions a held-back result somewhere passes a presence check and fails these.
node -e '
const { renderReport } = require(process.argv[1] + "/runner/report");
const DASH = "—";
const PASS_LINE = "- Held-back tests: **pass**";
const FAIL_LINE = "**Held-back tests failed " + DASH + " outcome overridden, no pull request**";
const errLine = (r) => "**Held-back tests gave no verdict (" + r + ") " + DASH + " outcome overridden, no pull request**";
const SHA = "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d";
const head = { runId: "hb-synth", startedAt: "2026-07-25T20:00:00Z", finishedAt: "2026-07-25T21:00:00Z" };
const rows = [
  { issueId: "h-pass", outcome: "done", attemptNotes: ["n"],
    verification: { acceptance: "pass", regressions: "pass", evidence: "EV-PASS" },
    heldBack: { result: "pass", commit: SHA, testedCommit: SHA } },
  { issueId: "h-fail", outcome: "failed", attemptNotes: ["n"], stuckState: "ST-FAIL",
    verification: { acceptance: "pass", regressions: "absent" },
    heldBack: { result: "fail", commit: SHA, testedCommit: SHA, output: "\n  OUT-FAIL\n\n" } },
  { issueId: "h-err", outcome: "failed", attemptNotes: ["n"], error: "ER-ERR",
    verification: { acceptance: "pass", regressions: "fail", evidence: "EV-ERR" },
    heldBack: { result: "error", reason: "timeout", output: "OUT-ERR" } },
  { issueId: "h-bare", outcome: "failed", attemptNotes: ["n"],
    verification: { acceptance: "pass", regressions: "pass" }, heldBack: { result: "error", reason: "no-tests" } },
  { issueId: "h-none", outcome: "done", attemptNotes: ["n"],
    verification: { acceptance: "pass", regressions: "pass", evidence: "EV-NONE" } },
];
const strip = JSON.parse(JSON.stringify(rows)).map((t) => { delete t.heldBack; return t; });
const text = renderReport({ ...head, tasks: rows });
const base = renderReport({ ...head, tasks: strip });
const L = text.split("\n");
const fail = (m) => { console.log("FAIL  " + m); process.exitCode = 1; };
const ok = (m) => console.log("PASS  " + m);
const seq = (lines, want) => {
  let n = 0;
  for (let i = 0; i + want.length <= lines.length; i += 1) {
    if (want.every((w, j) => lines[i + j] === w)) n += 1;
  }
  return n;
};
// A pass is one line beside the other verdicts, above the evidence block.
if (seq(L, ["- Regressions: **pass**", PASS_LINE, "", "```", "EV-PASS"]) === 1
  && L.filter((l) => l === PASS_LINE).length === 1) ok("report draws a held-back pass after the regression line");
else fail("held-back pass line missing or misplaced");
// A fail is its own block, under the evidence and above the later blocks the row has.
if (seq(L, ["- Regressions: **absent**", "", FAIL_LINE, "", "```", "OUT-FAIL", "```", "", "**Stuck state**"]) === 1)
  ok("report draws a held-back failure above the stuck state, with its output trimmed");
else fail("held-back failure block missing, misplaced or untrimmed");
// An error names its reason code, verbatim.
if (seq(L, ["EV-ERR", "```", "", errLine("timeout"), "", "```", "OUT-ERR", "```", "", "**Attempt notes**"]) === 1)
  ok("report draws a no-verdict result with its reason code above the attempt notes");
else fail("held-back error block missing, misplaced or missing its reason");
// No output, no fenced block: an empty fence would read as an empty answer rather than none.
if (seq(L, [errLine("no-tests"), "", "**Attempt notes**"]) === 1) ok("a result with no output draws no fenced block");
else fail("a result with no output drew a block anyway");
// Reversibility: 1 + 8 + 6 + 2 added lines, and nothing else moved.
const cut = L.slice();
for (const [first, n] of [[PASS_LINE, 1], [FAIL_LINE, 6], [errLine("timeout"), 6], [errLine("no-tests"), 2]]) {
  const at = cut.indexOf(first);
  if (at >= 0) cut.splice(at, n);
}
if (cut.join("\n") === base) ok("removing exactly the held-back lines gives back the report without them");
else fail("held-back lines are not an insertion: the rest of the report moved");
// A row with no held-back set says nothing about one, in any letter case.
const start = L.findIndex((l) => l.startsWith("## h-none " + DASH + " "));
let end = start + 1;
while (end < L.length && !L[end].startsWith("## ") && L[end] !== "---") end += 1;
if (start >= 0 && !L.slice(start, end).some((l) => /held-back/i.test(l))
  && L.filter((l) => /held-back/i.test(l)).length === 4) ok("a row with no held-back set gains no held-back text");
else fail("held-back text reached a row that has no held-back result");
// Pure, and it does not eat its own input.
if (renderReport({ ...head, tasks: rows }) === text && JSON.stringify(rows[1].heldBack.output) === JSON.stringify("\n  OUT-FAIL\n\n"))
  ok("renderReport is pure and leaves the manifest it was given unchanged");
else fail("renderReport is not pure, or it mutated the manifest");
' "$ROOT" || FAIL=1

# 6b. Skipped tasks reach the report (4.4; change-log row `held-back-tests`). Its own manifest
# again, for the reason 6a gives, and with one more: a skipped entry is NOT a task row, so it
# cannot be added to the fixture above at all — the "6 task(s)" count is exactly the thing this
# block must not touch.
#
# What is pinned is PLACEMENT, ORDER and REVERSIBILITY rather than presence. The discriminating
# fixtures are the ones a presence check cannot tell apart: an array whose order differs from the
# order by id (so a sorted implementation is red rather than coincidentally right), an entry
# carrying a title marker that must not be drawn, an empty `tasks` array (the report of a run
# that launched nothing, where the block's neighbour is `---` and not a task section), and the
# two no-skip spellings, which must render the word "skipped" nowhere in any letter case.
node -e '
const { renderReport } = require(process.argv[1] + "/runner/report");
const DASH = "—";
const ANCHOR = "Ordered by how much scrutiny each item needs.";
const R1 = "no held-back tests; required in endpoint mode";
const R2 = "held-back check failed; required in endpoint mode";
// Array order differs from the order by id on purpose: x-9 is written first.
const SKIPPED = [
  { issueId: "x-9", title: "TITLE-MARK-9", reason: R1 },
  { issueId: "x-1", title: "TITLE-MARK-1", reason: R2 },
];
const head = { runId: "sk-synth", startedAt: "2026-07-25T20:00:00Z", finishedAt: "2026-07-25T21:00:00Z" };
const rows = [
  { issueId: "s-stuck", outcome: "stuck", attempts: 3, attemptNotes: ["n"],
    verification: { acceptance: "fail", regressions: "absent" }, stuckState: "ST" },
  { issueId: "s-done", outcome: "done", attempts: 1, attemptNotes: ["n"],
    verification: { acceptance: "pass", regressions: "pass" } },
];
const clone = (v) => JSON.parse(JSON.stringify(v));
const text = renderReport({ ...head, tasks: clone(rows), skipped: clone(SKIPPED) });
const base = renderReport({ ...head, tasks: clone(rows) });
const L = text.split("\n");
const fail = (m) => { console.log("FAIL  " + m); process.exitCode = 1; };
const ok = (m) => console.log("PASS  " + m);
const seq = (lines, want) => {
  let n = 0;
  for (let i = 0; i + want.length <= lines.length; i += 1) {
    if (want.every((w, j) => lines[i + j] === w)) n += 1;
  }
  return n;
};
const HEAD_2 = "**Skipped " + DASH + " not run (2):**";
const E9 = "- `x-9` " + DASH + " " + R1;
const E1 = "- `x-1` " + DASH + " " + R2;
// Place: after the anchor and its empty line, and before the FIRST task section.
if (seq(L, [ANCHOR, "", HEAD_2, "", E9, E1, ""]) === 1
  && L.findIndex((l) => l.startsWith("## ")) === L.indexOf(HEAD_2) + 5) ok("report draws the skipped block between the scrutiny line and the first task section");
else fail("skipped block missing or misplaced");
// Order is ARRAY order. x-1 sorts first by id, so a sorted implementation reddens here only.
if (L.indexOf(E1) === L.indexOf(E9) + 1) ok("skipped entries are drawn in array order, not in order by id");
else fail("skipped entries were reordered");
// A title is carried in the manifest and must not be drawn.
if (!/TITLE-MARK/.test(text)) ok("a skipped entry title is not drawn");
else fail("a skipped entry title reached the report");
// The count line is about launched tasks: two rows, two skips, and it still reads 2.
if (L.filter((l) => /task\(s\)\*\*/.test(l)).length === 1 && L.includes("**2 task(s)**: 1 done · 1 stuck"))
  ok("skipped entries are not counted in the task count line");
else fail("the task count line counted skipped entries");
// The heading carries the number of entries.
const one = renderReport({ ...head, tasks: clone(rows), skipped: [clone(SKIPPED[0])] }).split("\n");
if (one.filter((l) => l === "**Skipped " + DASH + " not run (1):**").length === 1
  && one.filter((l) => /^\*\*Skipped/.test(l)).length === 1) ok("the skipped heading carries the number of entries");
else fail("the skipped heading miscounts its entries");
// Reversibility: 2 + n added lines, and nothing else moved.
const cut = L.slice();
cut.splice(cut.indexOf(HEAD_2), 5);
if (cut.join("\n") === base) ok("removing exactly the skipped lines gives back the report without them");
else fail("the skipped block is not an insertion: the rest of the report moved");
// Every task skipped: the block keeps its place, and its neighbour is the footer rule.
const empty = renderReport({ ...head, tasks: [], skipped: clone(SKIPPED) }).split("\n");
const h = empty.indexOf(HEAD_2);
if (h > 0 && empty[h - 2] === ANCHOR && empty[h - 1] === "" && empty[h + 5] === "---"
  && empty.includes("**0 task(s)**: none")) ok("a run that launched nothing draws the block in the same place, above the rule");
else fail("the block moved when every task was skipped");
// No skips: both spellings render as before, and say nothing about skipping.
const noKey = renderReport({ ...head, tasks: clone(rows) });
const emptyArr = renderReport({ ...head, tasks: clone(rows), skipped: [] });
if (noKey === emptyArr && noKey === base && ![noKey, emptyArr].some((t) => /skipped/i.test(t)))
  ok("no skipped key and an empty skipped array render identically, and mention no skips");
else fail("a report with no skips changed");
// Pure, and it does not eat its own input.
const again = renderReport({ ...head, tasks: clone(rows), skipped: clone(SKIPPED) });
if (again === text && SKIPPED[0].title === "TITLE-MARK-9" && SKIPPED.map((s) => s.issueId).join() === "x-9,x-1")
  ok("renderReport is pure and leaves the skipped array it was given unchanged");
else fail("renderReport is not pure, or it mutated the skipped array");
' "$ROOT" || FAIL=1

# 7. Generated-not-edited marker, and no LLM involved.
grep -q "never edit by hand" "$REP" && pass "report marked generated" || fail "generated marker missing"
grep -q "claude" "$ROOT/runner/report.js" && fail "report generator invokes an LLM" || pass "report is deterministic scaffolding"

if [[ $FAIL -eq 0 ]]; then echo "== ALL T17 CHECKS PASSED =="; else echo "== T17 CHECKS FAILED =="; fi
exit $FAIL
