// Held-back test — repo-lh4 (H5a): the run report shows a task's held-back result.
// NOT in the repository's branches: the coding agent never sees this file. Every check is
// another instance of a rule the task's Description states, on inputs the frozen tests do not
// use. The expected text is built from renderReport of the same manifest WITHOUT heldBack
// (which the task requires to stay exactly today's), with the stated lines put in at the
// stated places; the comparison is whole-text equality.
'use strict';
const {
  FENCE, PASS_LINE, FAIL_LINE, errorLine, HELD_BACK,
  makeChecker, show, firstDiff, clone, load, textOf, linesOf, sectionOf, countLines,
} = require('./lib/common');

const { check, state } = makeChecker();
const { fn: renderReport, problem } = load('report.js', 'renderReport');
check(`runner/report.js exports renderReport${problem ? ` (${problem})` : ''}`, problem === '');

const C1 = 'a1'.repeat(20);
const C2 = 'b2'.repeat(20);
const LATER = ['**Stuck state**', '**File-scope violation — nothing pushed**', '**Attempt notes**'];

function without(manifest) {
  const bare = clone(manifest);
  for (const t of bare.tasks) delete t.heldBack;
  return bare;
}

// The report the Description requires: today's report for the same rows, plus the stated lines.
function expected(manifest) {
  const base = textOf(renderReport, without(manifest));
  if (base === null) return null;
  const L = base.split('\n');
  for (const t of [...manifest.tasks].reverse()) {
    const hb = t.heldBack;
    if (!hb) continue;
    const sec = sectionOf(L, t.issueId);
    if (!sec) return null;
    if (hb.result === 'pass') {
      let at = -1;
      for (let k = sec.start; k < sec.end; k += 1) if (L[k].startsWith('- Regressions: **')) { at = k; break; }
      if (at >= 0) L.splice(at + 1, 0, PASS_LINE);
      continue;
    }
    let at = sec.end;
    for (let k = sec.start; k < sec.end; k += 1) {
      if (LATER.includes(L[k]) || L[k].startsWith('**Error:**')) { at = k; break; }
    }
    const block = [hb.result === 'fail' ? FAIL_LINE : errorLine(hb.reason), ''];
    if (typeof hb.output === 'string' && hb.output.trim() !== '') {
      block.push(FENCE, ...hb.output.trim().split('\n'), FENCE, '');
    }
    L.splice(at, 0, ...block);
  }
  return L.join('\n');
}

function same(name, manifest, heldBackLines) {
  const got = textOf(renderReport, clone(manifest));
  const want = expected(manifest);
  check(`${name}: the report equals today's report plus the stated held-back lines`,
    got !== null && want !== null && got === want, firstDiff(got, want));
  if (heldBackLines !== undefined) {
    const n = countLines(linesOf(got), HELD_BACK);
    check(`${name}: exactly ${heldBackLines} line(s) of the report match held-back in any letter case (got ${n})`, n === heldBackLines);
  }
  return got;
}

const head = { runId: 'run-hb-set', startedAt: '2026-11-05T01:00:00.000Z', finishedAt: '2026-11-05T02:00:00.000Z' };
const row = (issueId, outcome, extra) => ({
  issueId, title: `title of ${issueId}`, outcome, branch: `task/${issueId}`, pushed: true,
  attempts: 1, activeSeconds: 61, diffLines: 12, changeSummary: `summary of ${issueId}`, ...extra,
});

// ---- pass: the line goes directly after the Regressions line, whatever surrounds it ---------
const M1 = { ...head, targetRepo: 'https://example.invalid/r.git', tasks: [
  row('p-build', 'done', { prUrl: 'https://example.invalid/pr/1',
    verification: { acceptance: 'pass', build: 'pass', regressions: 'pass', evidence: 'EV-BUILD-ROW', buildEvidence: 'BUILD-OUT-ROW' },
    heldBack: { result: 'pass', commit: C1, testedCommit: C2 } }),
  row('p-na', 'partial', { verification: { acceptance: 'pass' }, attemptNotes: ['note p-na'],
    heldBack: { result: 'pass', commit: C1, testedCommit: C2 } }),
  row('p-plain', 'partial', { verification: { acceptance: 'pass', regressions: 'fail' },
    heldBack: { result: 'pass', commit: C2, testedCommit: C1 } }),
  row('p-nover', 'done', { attemptNotes: ['note p-nover'], heldBack: { result: 'pass', commit: C1, testedCommit: C2 } }),
  row('n-none', 'done', { verification: { acceptance: 'pass', regressions: 'pass', evidence: 'EV-NONE-ROW' } }),
] };
const r1 = same('pass rows', M1, 3);
{
  const L = linesOf(r1);
  const sec = sectionOf(L, 'p-na');
  const at = sec ? sec.lines.indexOf(PASS_LINE) : -1;
  check(`pass row whose verification names no regression result: the line follows "- Regressions: **n/a**" (line before: ${show(sec && sec.lines[at - 1])})`,
    at >= 1 && sec.lines[at - 1] === '- Regressions: **n/a**');
  const none = sectionOf(L, 'p-nover');
  check('pass row with no verification object: its section has no held-back text',
    Boolean(none) && countLines(none.lines, HELD_BACK) === 0);
}

// ---- fail and error: the block goes after the evidence block and before whatever follows ----
const M2 = { ...head, abortedReason: 'stopped early', tasks: [
  row('f-scope', 'failed', { pushed: false,
    verification: { acceptance: 'pass', build: 'pass', regressions: 'pass', evidence: 'EV-SCOPE-ROW', buildEvidence: 'BUILD-SCOPE-ROW' },
    scope: { ok: false, reason: 'left scope', disallowedPaths: ['x/y.js'] },
    attemptNotes: ['note f-scope'], error: 'boom f-scope',
    heldBack: { result: 'fail', commit: C1, testedCommit: C2, output: 'F-SCOPE one\nF-SCOPE two' } }),
  row('e-erroronly', 'failed', { verification: { acceptance: 'pass', regressions: 'pass' }, error: 'boom e-erroronly',
    heldBack: { result: 'error', reason: 'container-not-started', commit: C1, testedCommit: C2 } }),
  row('e-stuck', 'failed', { verification: { acceptance: 'pass', regressions: 'absent', evidence: 'EV-STUCK-ROW' },
    stuckState: 'STUCK-ROW text', attemptNotes: ['note e-stuck'],
    heldBack: { result: 'error', reason: 'Time Out_2', commit: C1, output: '  E-STUCK partial\n' } }),
  row('f-second', 'failed', { verification: { acceptance: 'pass', regressions: 'pass' }, attemptNotes: ['note f-second'],
    heldBack: { result: 'fail', commit: C2, testedCommit: C1, output: 'F-SECOND only' } }),
  row('f-last', 'failed', { verification: { acceptance: 'pass', regressions: 'pass' },
    heldBack: { result: 'fail', commit: C1, testedCommit: C2, output: 'F-LAST only' } }),
] };
const r2 = same('fail and error rows', M2, 5);
{
  const L = linesOf(r2);
  for (const [id, mark] of [['f-scope', 'F-SCOPE one'], ['f-second', 'F-SECOND only'], ['f-last', 'F-LAST only'], ['e-stuck', 'E-STUCK partial']]) {
    const sec = sectionOf(L, id);
    check(`${id}: its own output is inside its own section and nowhere else`,
      Boolean(sec) && countLines(sec.lines, mark) === 1 && countLines(L, mark) === 1);
  }
  const sec = sectionOf(L, 'e-stuck');
  check('error row: the reason is in the line unchanged',
    Boolean(sec) && countLines(sec.lines, errorLine('Time Out_2')) === 1);
}

// ---- the output block: trimmed at both ends, otherwise unchanged; absent when blank ---------
const vf = { acceptance: 'pass', regressions: 'pass' };
const M3 = { ...head, tasks: [
  row('o-empty', 'failed', { verification: vf, attemptNotes: ['note o-empty'], heldBack: { result: 'fail', commit: C1, testedCommit: C2, output: '' } }),
  row('o-blank', 'failed', { verification: vf, attemptNotes: ['note o-blank'], heldBack: { result: 'error', reason: 'timeout', commit: C1, testedCommit: C2, output: ' \n\t\r\n' } }),
  row('o-one', 'failed', { verification: vf, attemptNotes: ['note o-one'], heldBack: { result: 'fail', commit: C1, testedCommit: C2, output: 'x' } }),
  row('o-inner', 'failed', { verification: vf, attemptNotes: ['note o-inner'],
    heldBack: { result: 'fail', commit: C1, testedCommit: C2, output: '\t\n  O-INNER first\n\n    O-INNER indented\nO-INNER last  \n\n' } }),
  row('o-syntax', 'failed', { verification: vf, attemptNotes: ['note o-syntax'],
    heldBack: { result: 'error', reason: 'timeout', commit: C1, testedCommit: C2,
      output: 'O-SYNTAX top\n```\n---\n## fake — DONE\n**Attempt notes**\n```\nO-SYNTAX end' } }),
] };
const r3 = same('output handling', M3);
{
  const L = linesOf(r3);
  const fences = (id) => { const s = sectionOf(L, id); return s ? s.lines.slice(0, s.lines.indexOf('**Attempt notes**')).filter((l) => l === FENCE).length : -1; };
  check(`empty output: no fenced block before the attempt notes (fence lines: ${fences('o-empty')})`, fences('o-empty') === 0);
  check(`output of white space only: no fenced block before the attempt notes (fence lines: ${fences('o-blank')})`, fences('o-blank') === 0);
  check(`output of one character: one fenced block (fence lines: ${fences('o-one')})`, fences('o-one') === 2);
  const at = L.indexOf('O-INNER first');
  check('output is trimmed at both ends and unchanged in between (inner blank line and inner indent kept)',
    at > 0 && L[at - 1] === FENCE && L[at + 1] === '' && L[at + 2] === '    O-INNER indented' && L[at + 3] === 'O-INNER last' && L[at + 4] === FENCE);
}

// ---- one task, and the block is the last thing in its section ---------------------------------
const M4 = { ...head, tasks: [
  row('solo', 'failed', { verification: { acceptance: 'pass', regressions: 'pass', evidence: 'EV-SOLO-ROW' },
    heldBack: { result: 'fail', commit: C1, testedCommit: C2 } }),
] };
same('a single failed task with nothing after its evidence', M4, 1);

// ---- purity ------------------------------------------------------------------------------------
{
  const before = clone(M2);
  const input = clone(M2);
  const a = textOf(renderReport, input);
  const b = textOf(renderReport, input);
  check('renderReport called twice on the same manifest returns the same string', a !== null && a === b);
  check('renderReport does not modify the manifest it is given', JSON.stringify(input) === JSON.stringify(before));
}

// ---- nothing held-back without the key ---------------------------------------------------------
{
  const got = textOf(renderReport, without(M2));
  check('a manifest whose rows carry no heldBack has no held-back text in any letter case',
    got !== null && countLines(linesOf(got), HELD_BACK) === 0);
}

console.log(`${state.count - state.failed}/${state.count} checks passed`);
process.exit(state.failed ? 1 : 0);
