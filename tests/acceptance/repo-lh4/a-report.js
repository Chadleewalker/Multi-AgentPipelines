// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Frozen acceptance test — repo-lh4 (H5a): the run report shows a task's held-back result
// (DESIGN.md 3.1 "Held-back tests", 4.4 "Held-back tests are run by the host", change-log row
// `held-back-tests`).
//
// renderReport in runner/report.js is called on fixed manifests; no child process is started,
// no file is written, and no git, Docker, network or bd is used. Expected texts are literals
// written into this file.
//
//   5  [guard] with no `heldBack` anywhere, the report is exactly today's text: one manifest
//      with a `stuck` row and a `done` row with a pull request and evidence, and manifest A
//      with `heldBack` deleted, each compared with a literal; neither matches `held-back`
//   1  manifest A (pass, fail, error, none): each task's lines are in its own section, in the
//      pinned place, exactly once in the whole report; three held-back lines in all
//   2  layout: taking the 1 + 8 + 6 added lines out of A gives the report without `heldBack`;
//      manifest B (no output, blank output, an error before `**Stuck state**`, a pass row
//      with no `verification`); the output is trimmed at both ends and otherwise unchanged,
//      exactly as the evidence block; the same input gives the same text
'use strict';
const {
  DASH, FENCE, PASS_LINE, FAIL_LINE, errorLine, HELD_BACK,
  makeChecker, show, firstDiff, clone, load, textOf, linesOf, sectionOf, findSeq, countLines,
} = require('./lib/common');

const { check, state } = makeChecker();
const DOT = '·';

const loaded = load('report.js', 'renderReport');
check(`runner/report.js exports renderReport${loaded.problem ? ` (${loaded.problem})` : ''}`, loaded.fn !== null);
const render = (manifest) => textOf(loaded.fn, manifest);

// ---- fixtures -----------------------------------------------------------------------------------
const COMMIT = '1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d';
const TESTED = '0f9e8d7c6b5a49382716051a2b3c4d5e6f708192';
const head = { runId: 'run-fixture', startedAt: '2026-11-03T00:00:00.000Z', finishedAt: '2026-11-03T00:10:00.000Z' };
const FAIL_OUTPUT = `\n  FAIL-MARK first line\n${FENCE}\nFAIL-MARK last line\n\n`;

const A = {
  ...head,
  tasks: [
    { issueId: 't-pass', outcome: 'done',
      verification: { acceptance: 'pass', regressions: 'pass', evidence: 'EVID-PASS' },
      heldBack: { result: 'pass', commit: COMMIT, testedCommit: TESTED },
      attemptNotes: ['note t-pass'] },
    { issueId: 't-fail', outcome: 'failed',
      verification: { acceptance: 'pass', regressions: 'absent' },
      heldBack: { result: 'fail', commit: COMMIT, testedCommit: TESTED, output: FAIL_OUTPUT },
      attemptNotes: ['note t-fail'] },
    { issueId: 't-error', outcome: 'failed',
      verification: { acceptance: 'pass', regressions: 'fail', evidence: 'EVID-ERR' },
      heldBack: { result: 'error', reason: 'timeout', output: 'ERR-MARK partial output\n' },
      attemptNotes: ['note t-error'] },
    { issueId: 't-none', outcome: 'done',
      verification: { acceptance: 'pass', regressions: 'pass', evidence: 'EVID-NONE' },
      attemptNotes: ['note t-none'] },
  ],
};

const B = {
  ...head,
  tasks: [
    { issueId: 't-fail-bare', outcome: 'failed',
      verification: { acceptance: 'pass', regressions: 'pass' },
      heldBack: { result: 'fail', commit: COMMIT, testedCommit: TESTED },
      attemptNotes: ['note t-fail-bare'] },
    { issueId: 't-fail-blank', outcome: 'failed',
      verification: { acceptance: 'pass', regressions: 'pass' },
      heldBack: { result: 'fail', commit: COMMIT, testedCommit: TESTED, output: '  \n' },
      attemptNotes: ['note t-fail-blank'] },
    { issueId: 't-error-bare', outcome: 'failed',
      verification: { acceptance: 'pass', regressions: 'pass' },
      heldBack: { result: 'error', reason: 'no-tests' },
      stuckState: 'STUCK-MARK',
      attemptNotes: ['note t-error-bare'] },
    { issueId: 't-pass-bare', outcome: 'done',
      heldBack: { result: 'pass', commit: COMMIT, testedCommit: TESTED } },
  ],
};

// Manifest C: the Description's placement and trimming rules on rows A and B do not reach.
const VERBATIM = ['C-VERB first', '', '    C-VERB indented, two spaces after  ', '\tC-VERB tab', 'L'.repeat(4000), 'C-VERB last'];
const VERBATIM_RAW = ` \t\n\n${VERBATIM.join('\n')}\n \n\t`;
const C = {
  ...head,
  tasks: [
    // Every later block a row can have: the held-back lines come before all four.
    { issueId: 'c-full', outcome: 'failed', branch: 'task/c-full', pushed: false,
      verification: { acceptance: 'pass', regressions: 'fail', evidence: 'EVID-C-FULL' },
      heldBack: { result: 'fail', commit: COMMIT, testedCommit: TESTED, output: 'C-FULL-OUT' },
      stuckState: 'STUCK-C-FULL',
      scope: { ok: false, disallowedPaths: ['docs/outside.md'], reason: 'changed path(s) outside the allowed list: docs/outside.md' },
      attemptNotes: ['note c-full'],
      error: 'ERROR-C-FULL' },
    // A build verdict and build output: the pass line still follows the regression line directly.
    { issueId: 'c-build', outcome: 'done',
      verification: { acceptance: 'pass', build: 'pass', evidence: 'EVID-C-BUILD', buildEvidence: 'BUILD-C-BUILD' },
      heldBack: { result: 'pass', commit: COMMIT, testedCommit: TESTED },
      attemptNotes: ['note c-build'] },
    // The same raw text as evidence and as held-back output: the two fenced blocks are equal.
    { issueId: 'c-verbatim', outcome: 'failed',
      verification: { acceptance: 'pass', regressions: 'pass', evidence: VERBATIM_RAW },
      heldBack: { result: 'error', reason: 'container-not-started', output: VERBATIM_RAW },
      attemptNotes: ['note c-verbatim'] },
  ],
};

// Taken before anything is rendered, to show later that rendering changed none of them.
const FIXTURES_BEFORE = JSON.stringify([A, B, C]);

const strip = (manifest) => {
  const m = clone(manifest);
  for (const t of m.tasks) delete t.heldBack;
  return m;
};

// ---- today's text, written out ------------------------------------------------------------------
const FOOTER = ['---', '',
  '_Generated from the run manifest and git. Regenerating produces an identical file; never edit by hand._', ''];

const G = {
  runId: 'run-guard', startedAt: '2026-11-03T00:00:00.000Z', finishedAt: '2026-11-03T00:10:00.000Z',
  targetRepo: 'example-org/example-app',
  tasks: [
    { issueId: 'g-stuck', title: 'stuck fixture task', outcome: 'stuck', exitCode: 20, branch: 'task/g-stuck',
      pushed: true, prUrl: null, attempts: 3, pauses: 1, activeSeconds: 300, diffLines: 12,
      verification: { acceptance: 'fail', regressions: 'absent', evidence: 'EVID-GUARD-STUCK' },
      stuckState: 'STUCK-GUARD state text\n',
      attemptNotes: ['run run-guard: outcome stuck'] },
    { issueId: 'g-done', title: 'done fixture task', outcome: 'done', exitCode: 0, branch: 'task/g-done',
      pushed: true, prUrl: 'https://example.invalid/pr/5', attempts: 1, pauses: 0, activeSeconds: 42, diffLines: 7,
      changeSummary: 'Added the fixture widget.\n',
      verification: { acceptance: 'pass', build: 'pass', regressions: 'pass', evidence: 'EVID-GUARD-DONE\n' },
      attemptNotes: ['run run-guard: outcome done', 'PR: https://example.invalid/pr/5'] },
  ],
};
const G_TODAY = [
  `# Run report ${DASH} run-guard`,
  '',
  `Started 2026-11-03T00:00:00.000Z ${DOT} finished 2026-11-03T00:10:00.000Z`,
  'Target: `example-org/example-app`',
  '',
  `**2 task(s)**: 1 done ${DOT} 1 stuck`,
  '',
  'Ordered by how much scrutiny each item needs.',
  '',
  `## g-stuck ${DASH} STUCK ${DASH} bailed after 3 attempts`,
  '',
  '**stuck fixture task**',
  '',
  '- Branch: `task/g-stuck`',
  `- PR: none ${DASH} review the branch directly`,
  '- Attempts: 3',
  '- Rate-limit pauses: 1',
  '- Active time: 300s',
  '- Diff: 12 lines',
  '',
  '**What changed**',
  '',
  '_(no change summary produced)_',
  '',
  '**Verification evidence**',
  '',
  '- Acceptance: **fail**',
  '- Regressions: **absent**',
  '',
  FENCE,
  'EVID-GUARD-STUCK',
  FENCE,
  '',
  '**Stuck state**',
  '',
  'STUCK-GUARD state text',
  '',
  '**Attempt notes**',
  '',
  FENCE,
  'run run-guard: outcome stuck',
  FENCE,
  '',
  `## g-done ${DASH} DONE`,
  '',
  '**done fixture task**',
  '',
  '- Branch: `task/g-done`',
  '- PR: https://example.invalid/pr/5',
  '- Attempts: 1',
  '- Active time: 42s',
  '- Diff: 7 lines',
  '',
  '**What changed**',
  '',
  'Added the fixture widget.',
  '',
  '**Verification evidence**',
  '',
  '- Acceptance: **pass**',
  '- Build: **pass**',
  '- Regressions: **pass**',
  '',
  FENCE,
  'EVID-GUARD-DONE',
  FENCE,
  '',
  '**Attempt notes**',
  '',
  FENCE,
  'run run-guard: outcome done',
  'PR: https://example.invalid/pr/5',
  FENCE,
  '',
  ...FOOTER,
].join('\n');

// One section of manifest A without `heldBack`, as today's renderer draws it.
const sectionToday = (id, label, regressions, evidence) => [
  `## ${id} ${DASH} ${label}`,
  '',
  '',
  '',
  '**What changed**',
  '',
  '_(no change summary produced)_',
  '',
  '**Verification evidence**',
  '',
  '- Acceptance: **pass**',
  `- Regressions: **${regressions}**`,
  ...(evidence ? ['', FENCE, evidence, FENCE] : []),
  '',
  '**Attempt notes**',
  '',
  FENCE,
  `note ${id}`,
  FENCE,
  '',
];
const A_TODAY = [
  `# Run report ${DASH} run-fixture`,
  '',
  `Started 2026-11-03T00:00:00.000Z ${DOT} finished 2026-11-03T00:10:00.000Z`,
  '',
  `**4 task(s)**: 2 done ${DOT} 2 failed`,
  '',
  'Ordered by how much scrutiny each item needs.',
  '',
  ...sectionToday('t-pass', 'DONE', 'pass', 'EVID-PASS'),
  ...sectionToday('t-fail', 'FAILED', 'absent', null),
  ...sectionToday('t-error', 'FAILED', 'fail', 'EVID-ERR'),
  ...sectionToday('t-none', 'DONE', 'pass', 'EVID-NONE'),
  ...FOOTER,
].join('\n');

// ---- what the Description requires, built from the report without `heldBack` --------------------
// Pass: one line directly after the section's regression line. Fail and error: the block goes
// directly before the first of the four later blocks the section has, or at the section's end.
const LATER = [
  (l) => l === '**Stuck state**',
  (l) => l === `**File-scope violation ${DASH} nothing pushed**`,
  (l) => l === '**Attempt notes**',
  (l) => l.startsWith('**Error:**'),
];
function blockFor(hb) {
  const out = [hb.result === 'fail' ? FAIL_LINE : errorLine(hb.reason), ''];
  if (typeof hb.output === 'string' && hb.output.trim() !== '') out.push(FENCE, ...hb.output.trim().split('\n'), FENCE, '');
  return out;
}
function expectedWith(manifest) {
  const base = render(strip(manifest));
  if (base === null) return null;
  const L = base.split('\n');
  for (const t of manifest.tasks) {
    if (!t.heldBack) continue;
    const sec = sectionOf(L, t.issueId);
    if (!sec) return null;
    if (t.heldBack.result === 'pass') {
      if (!t.verification) continue;
      const at = L.findIndex((l, i) => i > sec.start && i < sec.end && l.startsWith('- Regressions: **'));
      if (at < 0) return null;
      L.splice(at + 1, 0, PASS_LINE);
    } else {
      let at = L.findIndex((l, i) => i > sec.start && i < sec.end && LATER.some((f) => f(l)));
      if (at < 0) at = sec.end;
      L.splice(at, 0, ...blockFor(t.heldBack));
    }
  }
  return L.join('\n');
}

// ---- 5 [guard]: no heldBack, today's text -------------------------------------------------------
{
  const g = render(G);
  check(`5 [guard] renderReport of a stuck row and a done row with a pull request and evidence equals today's literal (${firstDiff(g, G_TODAY)})`,
    g === G_TODAY);
  check('5 [guard] that report has no line matching held-back in any letter case', g !== null && !HELD_BACK.test(g));
  const a0 = render(strip(A));
  check(`5 [guard] renderReport of manifest A with heldBack deleted from every row equals today's literal (${firstDiff(a0, A_TODAY)})`,
    a0 === A_TODAY);
  check('5 [guard] that report has no line matching held-back in any letter case', a0 !== null && !HELD_BACK.test(a0));
}

// ---- 1: manifest A, each line in its own section, exactly once ---------------------------------
const textA = render(A);
const LA = linesOf(textA);
check('1 renderReport(A) returns a string', textA !== null);

function inOwnSection(lines, id, seq) {
  const sec = sectionOf(lines, id);
  const inside = sec ? findSeq(sec.lines, seq).length : 0;
  const whole = findSeq(lines, seq).length;
  return { ok: inside === 1 && whole === 1, detail: `in the section of ${id}: ${inside}, in the whole report: ${whole}` };
}
{
  const cases = [
    ['t-pass', 'regression line, pass line, empty line, fence, evidence',
      ['- Regressions: **pass**', PASS_LINE, '', FENCE, 'EVID-PASS']],
    ['t-fail', 'regression line, empty line, bold fail line, empty line, fenced output with its own fence line inside, empty line, attempt notes',
      ['- Regressions: **absent**', '', FAIL_LINE, '', FENCE, 'FAIL-MARK first line', FENCE, 'FAIL-MARK last line', FENCE, '', '**Attempt notes**']],
    ['t-error', 'evidence, fence, empty line, bold no-verdict line with (timeout), empty line, fenced output, empty line, attempt notes',
      ['EVID-ERR', FENCE, '', errorLine('timeout'), '', FENCE, 'ERR-MARK partial output', FENCE, '', '**Attempt notes**']],
  ];
  for (const [id, words, seq] of cases) {
    const r = inOwnSection(LA, id, seq);
    check(`1 ${id}: ${words} are consecutive lines, inside its own section and exactly once in the report (${r.detail})`, r.ok,
      `wanted ${show(seq)}; the section is ${show((sectionOf(LA, id) || { lines: null }).lines)}`);
  }
  // The single lines too, so a line drawn under another task or after the last one is named.
  for (const [id, line] of [['t-pass', PASS_LINE], ['t-fail', FAIL_LINE], ['t-error', errorLine('timeout')]]) {
    const r = inOwnSection(LA, id, [line]);
    check(`1 ${id}: the line ${show(line)} is in its own section and nowhere else (${r.detail})`, r.ok);
  }
  const none = sectionOf(LA, 't-none');
  check('1 t-none: no line of its section matches held-back in any letter case',
    none !== null && countLines(none.lines, HELD_BACK) === 0,
    none ? show(none.lines.filter((l) => HELD_BACK.test(l))) : 'no section for t-none');
  const n = countLines(LA, HELD_BACK);
  check(`1 the whole report has exactly three lines matching held-back in any letter case (got ${n})`, n === 3,
    show(LA.filter((l) => HELD_BACK.test(l))));
  check(`1 the fail output is trimmed at both ends: no line is "  FAIL-MARK first line" and each marker line appears once (got ${show(LA.filter((l) => l.includes('FAIL-MARK')))})`,
    countLines(LA, 'FAIL-MARK first line') === 1 && countLines(LA, 'FAIL-MARK last line') === 1 && countLines(LA, /FAIL-MARK/) === 2);
  check(`1 the error row's output is shown once (got ${show(LA.filter((l) => l.includes('ERR-MARK')))})`,
    countLines(LA, 'ERR-MARK partial output') === 1 && countLines(LA, /ERR-MARK/) === 1);
}

// ---- 2: layout details --------------------------------------------------------------------------
{
  const baseA = render(strip(A));
  // Take out exactly 1 + 8 + 6 lines, found by their first line.
  const cut = LA.slice();
  const removed = {};
  for (const [id, first, count] of [['t-pass', PASS_LINE, 1], ['t-fail', FAIL_LINE, 8], ['t-error', errorLine('timeout'), 6]]) {
    const at = cut.indexOf(first);
    removed[id] = at < 0 ? null : cut.splice(at, count);
  }
  check(`2 taking out the 1 line added to t-pass, the 8 added to t-fail and the 6 added to t-error gives renderReport of A without heldBack (${firstDiff(textA === null ? null : cut.join('\n'), baseA)})`,
    textA !== null && baseA !== null && Object.values(removed).every((r) => r !== null) && cut.join('\n') === baseA,
    `lines taken out: ${show(removed)}`);
  const want8 = [FAIL_LINE, '', FENCE, 'FAIL-MARK first line', FENCE, 'FAIL-MARK last line', FENCE, ''];
  const want6 = [errorLine('timeout'), '', FENCE, 'ERR-MARK partial output', FENCE, ''];
  check(`2 the 8 lines of t-fail run from the bold line to the empty line after the closing fence (got ${show(removed['t-fail'])})`,
    show(removed['t-fail']) === show(want8));
  check(`2 the 6 lines of t-error run from the bold line to the empty line after the closing fence (got ${show(removed['t-error'])})`,
    show(removed['t-error']) === show(want6));
  check(`2 renderReport(A) has exactly 15 lines more than renderReport of A without heldBack (got ${LA.length - linesOf(baseA).length})`,
    textA !== null && baseA !== null && LA.length - linesOf(baseA).length === 15);
  const wantA = expectedWith(A);
  check(`2 renderReport(A) is, as a whole, the report without heldBack plus those lines in the places the Description names (${firstDiff(textA, wantA)})`,
    textA !== null && textA === wantA);

  // Manifest B.
  const textB = render(B);
  const LB = linesOf(textB);
  check('2 renderReport(B) returns a string', textB !== null);
  for (const id of ['t-fail-bare', 't-fail-blank']) {
    const sec = sectionOf(LB, id);
    const lines = sec ? sec.lines : [];
    const at = lines.indexOf(FAIL_LINE);
    check(`2 ${id}: the bold fail line is followed by an empty line and then directly by **Attempt notes** (got ${show(at < 0 ? null : lines.slice(at, at + 3))})`,
      at >= 0 && lines[at + 1] === '' && lines[at + 2] === '**Attempt notes**' && countLines(lines, FAIL_LINE) === 1);
    const notesAt = lines.indexOf('**Attempt notes**');
    check(`2 ${id}: no line of three backticks between the bold fail line and **Attempt notes**, and the section's only fences are the two of the attempt notes (got ${countLines(lines, FENCE)})`,
      at >= 0 && notesAt > at && !lines.slice(at, notesAt).includes(FENCE) && countLines(lines, FENCE) === 2);
    check(`2 ${id}: the bold fail line comes directly after the regression line and one empty line (got ${show(at < 2 ? null : lines.slice(at - 2, at + 1))})`,
      at >= 2 && lines[at - 1] === '' && lines[at - 2] === '- Regressions: **pass**');
  }
  {
    const sec = sectionOf(LB, 't-error-bare');
    const lines = sec ? sec.lines : [];
    const at = lines.indexOf(errorLine('no-tests'));
    const stuckAt = lines.indexOf('**Stuck state**');
    check(`2 t-error-bare: the bold no-verdict line with (no-tests) comes before **Stuck state** in its section (line ${at}, stuck state at ${stuckAt})`,
      at >= 0 && stuckAt > at && countLines(lines, errorLine('no-tests')) === 1);
    check(`2 t-error-bare: with no output, the bold line is followed by an empty line and then directly by **Stuck state** (got ${show(at < 0 ? null : lines.slice(at, at + 3))})`,
      at >= 0 && lines[at + 1] === '' && lines[at + 2] === '**Stuck state**');
    check(`2 t-error-bare: its section has exactly one line matching held-back (got ${show(lines.filter((l) => HELD_BACK.test(l)))})`,
      countLines(lines, HELD_BACK) === 1);
  }
  {
    const baseB = linesOf(render(strip(B)));
    const got = sectionOf(LB, 't-pass-bare');
    const want = sectionOf(baseB, 't-pass-bare');
    check(`2 t-pass-bare: a pass row with no verification object renders its section exactly as the same row without heldBack (${got && want ? firstDiff(got.lines.join('\n'), want.lines.join('\n')) : 'section not found'})`,
      got !== null && want !== null && got.lines.join('\n') === want.lines.join('\n'));
    check('2 t-pass-bare: no line of its section matches held-back in any letter case',
      got !== null && countLines(got.lines, HELD_BACK) === 0);
    const n = countLines(LB, HELD_BACK);
    check(`2 renderReport(B) has exactly three lines matching held-back in any letter case (got ${n})`, textB !== null && n === 3,
      show(LB.filter((l) => HELD_BACK.test(l))));
    const wantB = expectedWith(B);
    check(`2 renderReport(B) is, as a whole, the report without heldBack plus 2 + 2 + 2 lines in the places the Description names (${firstDiff(textB, wantB)})`,
      textB !== null && textB === wantB && LB.length - baseB.length === 6);
  }

  // Manifest C: placement before every later block, and the trimming rule.
  const textC = render(C);
  const LC = linesOf(textC);
  check('2 renderReport(C) returns a string', textC !== null);
  {
    const sec = sectionOf(LC, 'c-full');
    const lines = sec ? sec.lines : [];
    const at = lines.indexOf(FAIL_LINE);
    const later = ['**Stuck state**', `**File-scope violation ${DASH} nothing pushed**`, '**Attempt notes**', '**Error:** ERROR-C-FULL']
      .map((l) => lines.indexOf(l));
    check(`2 c-full: the bold fail line comes before **Stuck state**, the file-scope block, **Attempt notes** and **Error:** (line ${at}; those at ${show(later)})`,
      at >= 0 && later.every((i) => i > at));
    const seq = ['EVID-C-FULL', FENCE, '', FAIL_LINE, '', FENCE, 'C-FULL-OUT', FENCE, '', '**Stuck state**'];
    check(`2 c-full: evidence, fence, empty line, bold fail line, empty line, fenced output, empty line, **Stuck state** are consecutive lines (found ${findSeq(lines, seq).length} time(s))`,
      findSeq(lines, seq).length === 1 && findSeq(LC, seq).length === 1);
  }
  {
    const r = inOwnSection(LC, 'c-build', ['- Build: **pass**', '- Regressions: **n/a**', PASS_LINE, '', FENCE, 'EVID-C-BUILD', FENCE, '', '_Build output:_']);
    check(`2 c-build: the pass line is directly after the regression line and before the evidence and build-output blocks (${r.detail})`, r.ok);
  }
  {
    const sec = sectionOf(LC, 'c-verbatim');
    const lines = sec ? sec.lines : [];
    const block = [FENCE, ...VERBATIM, FENCE];
    const hits = findSeq(lines, block);
    check(`2 c-verbatim: the output block holds the output trimmed at both ends and otherwise unchanged (indentation, an empty line, trailing spaces, a tab and a 4000-character line kept), and is drawn exactly like the evidence block of the same text (found ${hits.length} such block(s), want 2)`,
      hits.length === 2);
    const want = [FENCE, '', errorLine('container-not-started'), '', ...block, '', '**Attempt notes**'];
    check(`2 c-verbatim: fence, empty line, bold no-verdict line, empty line, the output block, empty line, **Attempt notes** are consecutive lines (found ${findSeq(lines, want).length} time(s))`,
      findSeq(lines, want).length === 1);
  }
  {
    const wantC = expectedWith(C);
    check(`2 renderReport(C) is, as a whole, the report without heldBack plus those lines in the places the Description names (${firstDiff(textC, wantC)})`,
      textC !== null && textC === wantC);
    const n = countLines(LC, HELD_BACK);
    check(`2 renderReport(C) has exactly three lines matching held-back in any letter case (got ${n})`, textC !== null && n === 3);
  }

  // The same input gives the same text, and the input is left as it was.
  const again = render(A);
  check('2 renderReport(A) called twice returns the same string, and that string has the held-back lines',
    textA !== null && again === textA && countLines(LA, HELD_BACK) === 3);
  check('2 renderReport leaves the manifests it was given unchanged', loaded.fn !== null && JSON.stringify([A, B, C]) === FIXTURES_BEFORE);
}

console.log(`${state.count - state.failed}/${state.count} checks passed`);
process.exit(state.failed ? 1 : 0);
