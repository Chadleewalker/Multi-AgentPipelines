// Held-back test — repo-1bm (H5b): the run report lists skipped tasks.
// NOT in the repository's branches: the coding agent never sees this file. Every check is
// another instance of a rule the task's Description states, on inputs the frozen test does not
// use. The expected text is built from renderReport of the same manifest WITHOUT `skipped`
// (which the task requires to stay exactly today's), with the stated block put in at the stated
// place; the comparison is whole-text equality.
//
//   A  entry counts the frozen test does not use: 1 with task sections, 3, 12
//   B  the reason is shown unchanged, whatever its text
//   C  array order is kept (ids that sort differently, ids with dots, a repeated id)
//   D  the place holds whatever else the report carries (no target, an aborted run, held-back
//      rows, spec concerns, many sections), and is found once even when a task's own text
//      repeats the anchor line or the heading
//   E  titles are never shown; the task count line never counts skipped entries
//   F  empty `tasks` with other counts and with an aborted run
//   G  no skips: no key and an empty array render the same, on every manifest above
//   H  writeManifest + writeReport put the same on disk; rendering twice gives the same text
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

for (const k of Object.keys(process.env)) {
  if (/^(GIT_|PIPELINE_)/i.test(k) || /^(RUN_DIR|NODE_TEST_CONTEXT)$/i.test(k)) delete process.env[k];
}

const ROOT = path.resolve(process.cwd());
const DASH = '—';
const ANCHOR = 'Ordered by how much scrutiny each item needs.';
const R1 = 'no held-back tests; required in endpoint mode';
const R2 = 'held-back check failed; required in endpoint mode';
const SKIPPED = /skipped/i;

let failed = 0;
let count = 0;
function check(name, cond, detail) {
  count += 1;
  console.log(`${cond ? 'ok' : 'FAIL'} - ${name}`);
  if (!cond) {
    failed += 1;
    if (detail !== undefined) console.log(`  # ${detail}`);
  }
}
function show(v) {
  let s;
  try { s = JSON.stringify(v); } catch { s = undefined; }
  s = s === undefined ? String(v) : s;
  return s.length > 400 ? `${s.slice(0, 400)}...` : s;
}
function firstDiff(got, want) {
  if (typeof got !== 'string' || typeof want !== 'string') return `types ${typeof got}/${typeof want}`;
  let i = 0;
  while (i < got.length && i < want.length && got[i] === want[i]) i += 1;
  if (i === got.length && i === want.length) return 'identical';
  return `first difference at character ${i}: got ${show(got.slice(i, i + 70))} want ${show(want.slice(i, i + 70))}`;
}
const clone = (v) => JSON.parse(JSON.stringify(v));

let mod = {};
let problem = '';
try { mod = require(path.join(ROOT, 'runner', 'report.js')) || {}; } catch (e) {
  problem = String(e && e.message).split('\n')[0];
}
check(`runner/report.js loads and exports renderReport, writeManifest and writeReport${problem ? ` (${problem})` : ''}`,
  typeof mod.renderReport === 'function' && typeof mod.writeManifest === 'function' && typeof mod.writeReport === 'function');

// Never throws: a throw or a non-string becomes null, and every check on null is false.
function render(manifest) {
  if (typeof mod.renderReport !== 'function') return null;
  try {
    const out = mod.renderReport(manifest);
    return typeof out === 'string' ? out : null;
  } catch { return null; }
}
function bare(manifest) {
  const m = clone(manifest);
  delete m.skipped;
  return m;
}
const blockOf = (skipped) => [
  `**Skipped ${DASH} not run (${skipped.length}):**`, '',
  ...skipped.map((s) => `- \`${s.issueId}\` ${DASH} ${s.reason}`), '',
];
// The report the Description requires: today's report for the same manifest, with the block
// directly after the anchor line and the empty line that follows it. The anchor is the FIRST
// line equal to it: the header is written before any task section.
function expected(manifest) {
  const base = render(bare(manifest));
  if (base === null) return null;
  const L = base.split('\n');
  const at = L.indexOf(ANCHOR);
  if (at < 0 || L[at + 1] !== '') return null;
  L.splice(at + 2, 0, ...blockOf(manifest.skipped));
  return L.join('\n');
}

// One manifest, every rule that holds for any manifest with skips.
function whole(name, manifest) {
  const got = render(clone(manifest));
  const want = expected(manifest);
  check(`${name}: the report equals today's report with the block after the anchor line`,
    got !== null && want !== null && got === want, firstDiff(got, want));
  const L = got === null ? [] : got.split('\n');
  const n = manifest.skipped.length;
  const heading = `**Skipped ${DASH} not run (${n}):**`;
  const at = L.indexOf(ANCHOR);
  check(`${name}: the heading with the count ${n} is the second line after the first anchor line`,
    at >= 0 && L[at + 1] === '' && L[at + 2] === heading, `line there: ${show(L[at + 2])}`);
  const after = L[at + 5 + n];
  const want2 = manifest.tasks.length ? '## ' : '---';
  check(`${name}: the line after the block is ${manifest.tasks.length ? 'the first task heading' : 'the --- line'}`,
    at >= 0 && typeof after === 'string' && L[at + 3] === '' && L[at + 4 + n] === '' &&
    (manifest.tasks.length ? after.startsWith(want2) && L.findIndex((l) => l.startsWith('## ')) === at + 5 + n : after === want2),
    `line there: ${show(after)}`);
  const twice = render(clone(manifest));
  check(`${name}: rendering a second time gives the same text`, got !== null && got === twice);
  return got;
}
function noSkips(name, manifest) {
  const without = render(bare(manifest));
  const empty = render({ ...bare(manifest), skipped: [] });
  check(`${name}: with skipped: [] the report equals the report with no skipped key`,
    without !== null && without === empty, firstDiff(empty, without));
  return without;
}

const head = { runId: 'run-hb-1bm', startedAt: '2026-11-07T03:00:00.000Z', finishedAt: '2026-11-07T04:30:00.000Z' };
const row = (issueId, outcome, extra) => ({
  issueId, title: `title of ${issueId}`, outcome, branch: `task/${issueId}`, pushed: true,
  attempts: 1, activeSeconds: 61, diffLines: 12, changeSummary: `summary of ${issueId}`,
  verification: { acceptance: 'pass', regressions: 'pass' }, ...extra,
});
const sk = (issueId, reason, title) => ({ issueId, title: title === undefined ? `HIDDEN-TITLE-${issueId}` : title, reason });
const all = [];
const keep = (name, m) => { all.push([name, m]); return m; };

// ---- A: counts the frozen test does not use ---------------------------------------------------
const A1 = keep('A1 one entry, three sections', { ...head, targetRepo: 'https://example.invalid/a.git',
  tasks: [row('k-1', 'stuck', { stuckState: 'stuck text' }), row('k-2', 'done', { attempts: 2 }), row('k-3', 'done')],
  skipped: [sk('only-1', R1)] });
whole('A1 one entry, three sections', A1);

const A3 = keep('A3 three entries, one section', { ...head, targetRepo: 'https://example.invalid/a.git',
  tasks: [row('k-9', 'done')],
  skipped: [sk('m-3', R1), sk('m-1', R1), sk('m-2', R1)] });
const a3 = whole('A3 three entries, one section', A3);
check('A3: the three entry lines are consecutive and in array order (m-3, m-1, m-2)',
  a3 !== null && a3.includes(`- \`m-3\` ${DASH} ${R1}\n- \`m-1\` ${DASH} ${R1}\n- \`m-2\` ${DASH} ${R1}\n\n## `));

const many = [];
for (let i = 12; i >= 1; i -= 1) many.push(sk(`z-${i}`, i % 2 ? R1 : R2));
const A12 = keep('A12 twelve entries', { ...head, tasks: [row('k-5', 'partial'), row('k-6', 'done')], skipped: many });
const a12 = whole('A12 twelve entries', A12);
check('A12: the heading reads (12) and there are twelve entry lines',
  a12 !== null && a12.split('\n').includes(`**Skipped ${DASH} not run (12):**`) &&
  a12.split('\n').filter((l) => /^- `z-\d+` — /.test(l)).length === 12);

// ---- B: the reason is shown unchanged ---------------------------------------------------------
const reasons = [
  'some OTHER reason, not one of the two',
  'has  two spaces and a `tick` and *stars* and _underscores_',
  'ends with a space ',
  'Skipped Because Of <angle> & ampersand; semicolon',
  R2,
];
const B = keep('B reasons', { ...head, targetRepo: 'https://example.invalid/b.git', tasks: [row('k-b', 'done')],
  skipped: reasons.map((r, i) => sk(`b-${i}`, r)) });
const b = whole('B reasons shown unchanged', B);
reasons.forEach((r, i) => {
  check(`B: entry ${i} is one whole line ending with its reason unchanged (${show(r)})`,
    b !== null && b.split('\n').includes(`- \`b-${i}\` ${DASH} ${r}`));
});

// ---- C: array order, ids ----------------------------------------------------------------------
const C = keep('C order and ids', { ...head, tasks: [row('k-c', 'failed', { pushed: false, error: 'an error' })],
  skipped: [sk('repo-djf.52', R1), sk('Zeta-10', R2), sk('alpha-2', R1), sk('repo-djf.5', R1), sk('alpha-10', R2), sk('repo-djf.52', R2)] });
const c = whole('C order and ids', C);
const cLines = c === null ? [] : c.split('\n').filter((l) => /^- `[^`]+` — .*required in endpoint mode$/.test(l));
check('C: six entry lines in array order, a repeated id drawn twice, ids unchanged',
  cLines.join('|') === C.skipped.map((s) => `- \`${s.issueId}\` ${DASH} ${s.reason}`).join('|'), show(cLines));

// ---- D: the place, whatever else the report carries -------------------------------------------
const D1 = keep('D1 aborted run, no target', { ...head, abortedReason: 'operator stop',
  tasks: [row('k-d', 'paused', { pauses: 3 })], skipped: [sk('d-2', R2), sk('d-1', R2)] });
whole('D1 aborted run, no target', D1);

const D2 = keep('D2 held-back rows and spec concerns', { ...head, targetRepo: 'https://example.invalid/d.git', tasks: [
  row('k-hf', 'failed', { pushed: false, heldBack: { result: 'fail', commit: 'a1'.repeat(20), testedCommit: 'b2'.repeat(20), output: 'HB-OUT' } }),
  row('k-he', 'failed', { pushed: false, heldBack: { result: 'error', reason: 'timeout' } }),
  row('k-sc', 'done', { specConcerns: ['a concern\nover two lines'], mode: 'endpoint', model: 'a-model',
    heldBack: { result: 'pass', commit: 'a1'.repeat(20), testedCommit: 'b2'.repeat(20) } }),
  row('k-ts', 'tampered', { verification: undefined, scope: { ok: false, disallowedPaths: ['x/y.js'] }, pushed: false }),
], skipped: [sk('d-9', R1)] });
whole('D2 held-back rows and spec concerns', D2);

// A task whose own text repeats the anchor line and a heading line: the block is still drawn
// once, after the header's anchor, and the task's text is left as it is.
const echo = `${ANCHOR}\n\n**Skipped ${DASH} not run (7):**\n\n- \`fake-1\` ${DASH} ${R1}`;
const D3 = keep('D3 a task repeats the anchor', { ...head, targetRepo: 'https://example.invalid/d.git', tasks: [
  row('k-e1', 'stuck', { changeSummary: echo, stuckState: ANCHOR }),
  row('k-e2', 'done', { changeSummary: `before\n${ANCHOR}\nafter` }),
], skipped: [sk('real-2', R1), sk('real-1', R2)] });
const d3 = whole('D3 a task repeats the anchor line', D3);
const d3L = d3 === null ? [] : d3.split('\n');
check('D3: the real heading (2) is drawn exactly once and the task text keeps its own (7) line once',
  d3L.filter((l) => l === `**Skipped ${DASH} not run (2):**`).length === 1 &&
  d3L.filter((l) => l === `**Skipped ${DASH} not run (7):**`).length === 1);
check('D3: each real entry line is drawn exactly once',
  d3L.filter((l) => l === `- \`real-2\` ${DASH} ${R1}`).length === 1 && d3L.filter((l) => l === `- \`real-1\` ${DASH} ${R2}`).length === 1);

// ---- E: titles, and the count line ------------------------------------------------------------
const E = keep('E titles and counts', { ...head, targetRepo: 'https://example.invalid/e.git',
  tasks: [row('k-e', 'done'), row('k-f', 'done'), row('k-g', 'stuck')],
  skipped: [sk('e-1', R1, 'TITLE-ONE-XYZ'), sk('e-2', R1, ''), sk('e-3', R2, 'done'), sk('e-4', R2, 'TITLE-FOUR-XYZ')] });
const e = whole('E titles and counts', E);
check('E: no skipped entry title appears anywhere in the report',
  e !== null && !e.includes('TITLE-ONE-XYZ') && !e.includes('TITLE-FOUR-XYZ') && !e.includes('HIDDEN-TITLE'));
check('E: the count line is **3 task(s)**: 2 done · 1 stuck (four skipped entries are not counted)',
  e !== null && e.split('\n').includes('**3 task(s)**: 2 done · 1 stuck'));
for (const [name, m] of all) {
  const t = render(clone(m));
  check(`${name}: no HIDDEN-TITLE text in the report`, t !== null && !t.includes('HIDDEN-TITLE'));
  const base = render(bare(m));
  const line = (x) => (x === null ? null : x.split('\n').find((l) => /^\*\*\d+ task\(s\)\*\*: /.test(l)));
  check(`${name}: the task count line is the same with and without skipped`, line(t) !== undefined && line(t) !== null && line(t) === line(base));
}

// ---- F: empty tasks -----------------------------------------------------------------------------
const FOOT = '_Generated from the run manifest and git. Regenerating produces an identical file; never edit by hand._';
const F1 = keep('F1 empty tasks, one entry', { ...head, tasks: [], skipped: [sk('f-1', R2)] });
const f1 = whole('F1 empty tasks, one entry', F1);
check('F1: the whole report equals the stated lines',
  f1 === [`# Run report ${DASH} run-hb-1bm`, '', 'Started 2026-11-07T03:00:00.000Z · finished 2026-11-07T04:30:00.000Z', '',
    '**0 task(s)**: none', '', ANCHOR, '', `**Skipped ${DASH} not run (1):**`, '', `- \`f-1\` ${DASH} ${R2}`, '', '---', '', FOOT, ''].join('\n'),
  show(f1));
const F2 = keep('F2 empty tasks, target and aborted', { ...head, targetRepo: 'https://example.invalid/f.git', abortedReason: 'preflight said no',
  tasks: [], skipped: [sk('f-3', R1), sk('f-2', R1), sk('f-4', R1)] });
whole('F2 empty tasks, target and aborted, three entries', F2);

// ---- G: no skips --------------------------------------------------------------------------------
for (const [name, m] of all) {
  const text = noSkips(name, m);
  const echoes = JSON.stringify(m.tasks).match(/skipped/gi);
  if (!echoes) check(`${name}: with no skips, no line of the report matches skipped in any letter case`, text !== null && !SKIPPED.test(text));
}

// ---- H: on disk ---------------------------------------------------------------------------------
let dir = null;
try { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-1bm-')); } catch { dir = null; }
let onDisk = null;
let json = null;
try {
  const w = mod.writeManifest(dir, clone(C));
  const file = mod.writeReport(dir, w.manifest);
  onDisk = fs.readFileSync(path.join(dir, 'report.md'), 'utf8');
  json = JSON.parse(fs.readFileSync(path.join(dir, 'run.json'), 'utf8'));
  check('H: writeReport returns the path of report.md in the run folder', path.resolve(file) === path.resolve(path.join(dir, 'report.md')));
} catch (err) {
  check(`H: writeManifest and writeReport run (${String(err && err.message).split('\n')[0]})`, false);
}
check('H: report.md on disk equals the expected report for the same manifest',
  onDisk !== null && onDisk === expected(C), firstDiff(onDisk, expected(C)));
check('H: run.json holds skipped unchanged and in the same order',
  json !== null && JSON.stringify(json.skipped) === JSON.stringify(C.skipped));
try { if (dir) fs.rmSync(dir, { recursive: true, force: true }); } catch { /* nothing to do */ }

console.log(failed ? `FAILED: ${failed} of ${count} check(s)` : `ALL ${count} CHECKS PASSED`);
process.exit(failed ? 1 : 0);
