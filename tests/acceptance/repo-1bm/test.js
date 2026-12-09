// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Frozen acceptance test — repo-1bm (H5b): the run report lists skipped tasks
// (DESIGN.md 4.4 "Held-back tests are run by the host", change-log row `held-back-tests`).
//
// renderReport in runner/report.js draws one block for the manifest's root `skipped` array
// (entries { issueId, title, reason }, written by the endpoint-mode requirement). The block
// sits directly after the line `Ordered by how much scrutiny each item needs.` and the empty
// line that follows it — a line every report has, with or without task sections.
//
// Docker-free, network-free and git-free: renderReport, writeManifest and writeReport are
// called on fixed manifests; the only files written are in a new folder in the system temp
// folder. Expected texts are literals written into this file. No child process is started.
//
//   1  the block's place, heading, entry lines and order in a report with two task sections;
//      the task count line does not count skipped entries; titles are not shown
//   2  the block is exactly five lines (taking them out gives the report without `skipped`);
//      the heading carries the number of entries
//   3  every task skipped: the whole report for an empty `tasks` equals a literal, and
//      writeManifest + writeReport put the same on disk
//   4  [guard] no `skipped` key, or `skipped: []`, renders exactly as today, byte for byte
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

// An inherited variable from an outer task must not reach anything this test loads.
for (const k of Object.keys(process.env)) {
  if (/^(GIT_|PIPELINE_)/.test(k) || k === 'RUN_DIR' || k === 'NODE_TEST_CONTEXT') delete process.env[k];
}

const ROOT = path.resolve(__dirname, '..', '..', '..');
let failed = 0;
function check(name, cond) {
  console.log(`${cond ? 'ok' : 'FAIL'} - ${name}`);
  if (!cond) failed = 1;
}
const show = (v) => JSON.stringify(v);
// Where two strings first differ — so a red check says what moved, not just that it did.
function firstDiff(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return `types ${typeof a}/${typeof b}`;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  if (i === a.length && i === b.length) return 'identical';
  return `at ${i}: got ${show(a.slice(i, i + 50))} want ${show(b.slice(i, i + 50))}`;
}
const clone = (v) => JSON.parse(JSON.stringify(v));

// ---- the code under test ----------------------------------------------------------------------
let mod = {};
try { mod = require(path.join(ROOT, 'runner', 'report.js')) || {}; } catch (e) {
  check(`runner/report.js loads (${e && e.message})`, false);
}
check('runner/report.js exports renderReport', typeof mod.renderReport === 'function');
check('runner/report.js exports writeManifest and writeReport',
  typeof mod.writeManifest === 'function' && typeof mod.writeReport === 'function');
// Never throws: a missing export or a throwing render gives a non-string, and every check
// below is false for a non-string.
function render(manifest) {
  if (typeof mod.renderReport !== 'function') return null;
  try { return mod.renderReport(clone(manifest)); } catch (e) { return null; }
}
const linesOf = (text) => (typeof text === 'string' ? text.split('\n') : []);
// Every index at which `seq` appears as consecutive lines of `lines`.
function findSeq(lines, seq) {
  const hits = [];
  for (let i = 0; i + seq.length <= lines.length; i++) {
    let same = true;
    for (let j = 0; j < seq.length; j++) if (lines[i + j] !== seq[j]) { same = false; break; }
    if (same) hits.push(i);
  }
  return hits;
}

// ---- fixed inputs -----------------------------------------------------------------------------
const R1 = 'no held-back tests; required in endpoint mode';
const R2 = 'held-back check failed; required in endpoint mode';
const ANCHOR = 'Ordered by how much scrutiny each item needs.';
const FOOTER = '_Generated from the run manifest and git. Regenerating produces an identical file; never edit by hand._';
const HEADING_2 = '**Skipped — not run (2):**';
const HEADING_1 = '**Skipped — not run (1):**';
const ENTRY_9 = `- \`x-9\` — ${R1}`;
const ENTRY_1 = `- \`x-1\` — ${R2}`;
// Array order differs from the order by id on purpose.
const SKIPPED = [
  { issueId: 'x-9', title: 'TITLE-MARK-9', reason: R1 },
  { issueId: 'x-1', title: 'TITLE-MARK-1', reason: R2 },
];
const BLOCK_2 = [HEADING_2, '', ENTRY_9, ENTRY_1, ''];
const BLOCK_1 = [HEADING_1, '', ENTRY_9, ''];

// Manifest S without its `skipped` key: two task rows, already in scrutiny order.
const S_BASE = {
  runId: 'run-fixed-h5b-s',
  startedAt: '2026-12-01T00:00:00.000Z',
  finishedAt: '2026-12-01T01:00:00.000Z',
  targetRepo: 'fixture/target',
  tasks: [
    {
      issueId: 't-2', title: 'the stuck one', outcome: 'stuck', exitCode: 10, branch: 'task/t-2',
      pushed: true, prUrl: null, attempts: 3, diffLines: 12,
      verification: { acceptance: 'fail', regressions: 'absent', evidence: 'FAIL - a check\n' },
      stuckState: 'Tried twice; the fixture parser rejects the input.',
    },
    {
      issueId: 't-1', title: 'the done one', outcome: 'done', exitCode: 0, branch: 'task/t-1',
      pushed: true, prUrl: 'https://example.invalid/pr/1', attempts: 1, diffLines: 40,
      changeSummary: 'Added the thing.', model: 'fixture-model',
      verification: { acceptance: 'pass', regressions: 'pass' },
    },
  ],
};
const S = { ...clone(S_BASE), skipped: clone(SKIPPED) };

// Today's renderReport(S_BASE), written out. Split at the place the block goes.
const S_HEAD = [
  '# Run report — run-fixed-h5b-s',
  '',
  'Started 2026-12-01T00:00:00.000Z · finished 2026-12-01T01:00:00.000Z',
  'Target: `fixture/target`',
  '',
  '**2 task(s)**: 1 done · 1 stuck',
  '',
  'Ordered by how much scrutiny each item needs.',
  '',
];
const S_TAIL = [
  '## t-2 — STUCK — bailed after 3 attempts',
  '',
  '**the stuck one**',
  '',
  '- Branch: `task/t-2`',
  '- PR: none — review the branch directly',
  '- Attempts: 3',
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
  '```',
  'FAIL - a check',
  '```',
  '',
  '**Stuck state**',
  '',
  'Tried twice; the fixture parser rejects the input.',
  '',
  '## t-1 — DONE',
  '',
  '**the done one**',
  '',
  '- Branch: `task/t-1`',
  '- PR: https://example.invalid/pr/1',
  '- Attempts: 1',
  '- Diff: 40 lines',
  '- Model: fixture-model',
  '',
  '**What changed**',
  '',
  'Added the thing.',
  '',
  '**Verification evidence**',
  '',
  '- Acceptance: **pass**',
  '- Regressions: **pass**',
  '',
  '---',
  '',
  FOOTER,
  '',
];
const LIT_S_PLAIN = [...S_HEAD, ...S_TAIL].join('\n');
const LIT_S_BLOCK_2 = [...S_HEAD, ...BLOCK_2, ...S_TAIL].join('\n');
const LIT_S_BLOCK_1 = [...S_HEAD, ...BLOCK_1, ...S_TAIL].join('\n');

// Criterion 3's manifest: every task was skipped.
const E_BASE = {
  runId: 'run-fixed-h5b',
  startedAt: '2026-12-01T00:00:00.000Z',
  finishedAt: '2026-12-01T01:00:00.000Z',
  tasks: [],
};
const E = { ...clone(E_BASE), skipped: clone(SKIPPED) };
const E_HEAD = [
  '# Run report — run-fixed-h5b',
  '',
  'Started 2026-12-01T00:00:00.000Z · finished 2026-12-01T01:00:00.000Z',
  '',
  '**0 task(s)**: none',
  '',
  'Ordered by how much scrutiny each item needs.',
  '',
];
const E_TAIL = [
  '---',
  '',
  FOOTER,
  '',
];
const LIT_E_BLOCK_2 = [...E_HEAD, ...BLOCK_2, ...E_TAIL].join('\n');
const LIT_E_PLAIN = [...E_HEAD, ...E_TAIL].join('\n');

// ---- criterion 1: place, lines, order ---------------------------------------------------------
const outS = render(S);
const linesS = linesOf(outS);
{
  check('1 renderReport(S) returns a string', typeof outS === 'string');
  const seven = [ANCHOR, '', ...BLOCK_2];
  const hits = findSeq(linesS, seven);
  check(`1 the anchor line, an empty line and the five block lines are consecutive, exactly once (found ${hits.length} time(s))`,
    hits.length === 1);
  const firstSection = linesS.findIndex((l) => l.startsWith('## '));
  check('1 the line after the block is the first line of the report that starts "## "',
    hits.length === 1 && firstSection === hits[0] + seven.length);
  check('1 the heading line appears exactly once in the report',
    linesS.filter((l) => l === HEADING_2).length === 1);
  check('1 the heading counts the entries: no other "**Skipped" line is drawn',
    linesS.filter((l) => /^\*\*Skipped/.test(l)).length === 1);
  const i9 = linesS.indexOf(ENTRY_9);
  const i1 = linesS.indexOf(ENTRY_1);
  check('1 the entry lines are in array order (x-9 directly before x-1), not in order by id',
    i9 !== -1 && i1 === i9 + 1);
  check('1 each entry line appears exactly once',
    linesS.filter((l) => l === ENTRY_9).length === 1 && linesS.filter((l) => l === ENTRY_1).length === 1);
  check('1 the entry dash is the em dash U+2014 with one space on each side, after the id in backticks',
    linesS.includes('- `x-9` — ' + R1) && linesS.includes('- `x-1` — ' + R2));
  check('1 the report has the line "**2 task(s)**: 1 done · 1 stuck" (skipped entries are not counted)',
    linesS.filter((l) => l === '**2 task(s)**: 1 done · 1 stuck').length === 1
    && linesS.filter((l) => /task\(s\)\*\*/.test(l)).length === 1);
  check('1 the report contains neither TITLE-MARK-9 nor TITLE-MARK-1',
    typeof outS === 'string' && !outS.includes('TITLE-MARK-9') && !outS.includes('TITLE-MARK-1'));
  check(`1 renderReport(S) as a whole is today's text with the block in its place (${firstDiff(outS, LIT_S_BLOCK_2)})`,
    outS === LIT_S_BLOCK_2);
}

// ---- criterion 2: exactly five lines; the count in the heading --------------------------------
{
  const h = linesS.indexOf(HEADING_2);
  const five = h === -1 ? [] : linesS.slice(h, h + 5);
  const shape = h !== -1 && five.length === 5 && five[0] === HEADING_2 && five[1] === ''
    && five[2] === ENTRY_9 && five[3] === ENTRY_1 && five[4] === '';
  check('2 the block is five lines: heading, empty, two entries, empty', shape);
  const removed = shape ? [...linesS.slice(0, h), ...linesS.slice(h + 5)].join('\n') : null;
  const plain = render(S_BASE);
  check(`2 removing exactly those five lines gives renderReport of S without skipped (${firstDiff(removed, plain)})`,
    typeof removed === 'string' && typeof plain === 'string' && removed === plain);
  check(`2 removing exactly those five lines gives today's literal text (${firstDiff(removed, LIT_S_PLAIN)})`,
    removed === LIT_S_PLAIN);

  const one = render({ ...clone(S_BASE), skipped: [clone(SKIPPED[0])] });
  const linesOne = linesOf(one);
  check('2 with one entry the heading reads "**Skipped — not run (1):**", exactly once',
    linesOne.filter((l) => l === HEADING_1).length === 1);
  check('2 with one entry no other "**Skipped" line is drawn',
    linesOne.filter((l) => /^\*\*Skipped/.test(l)).length === 1);
  check(`2 with one entry the block is four lines in the same place (${firstDiff(one, LIT_S_BLOCK_1)})`,
    one === LIT_S_BLOCK_1);
}

// ---- criterion 3: every task skipped ----------------------------------------------------------
{
  const outE = render(E);
  check(`3 renderReport of the empty-tasks manifest equals the literal (${firstDiff(outE, LIT_E_BLOCK_2)})`,
    outE === LIT_E_BLOCK_2);
  const linesE = linesOf(outE);
  const h = linesE.indexOf(HEADING_2);
  check('3 the block is directly after the anchor line and its empty line, and directly before "---"',
    h !== -1 && linesE[h - 2] === ANCHOR && linesE[h - 1] === '' && linesE[h + 5] === '---');
  check('3 the count line reads "**0 task(s)**: none"', linesE.includes('**0 task(s)**: none'));

  let dir = null;
  let onDisk = null;
  let runJson = null;
  let wrote = false;
  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'accept-1bm-'));
    if (typeof mod.writeManifest === 'function' && typeof mod.writeReport === 'function') {
      const w = mod.writeManifest(dir, clone(E));
      mod.writeReport(dir, w && w.manifest ? w.manifest : clone(E));
      wrote = true;
    }
  } catch (e) { wrote = false; }
  try { onDisk = fs.readFileSync(path.join(dir, 'report.md'), 'utf8'); } catch (e) { onDisk = null; }
  try { runJson = JSON.parse(fs.readFileSync(path.join(dir, 'run.json'), 'utf8')); } catch (e) { runJson = null; }
  check('3 writeManifest and writeReport ran without throwing', wrote);
  check(`3 report.md on disk equals the literal (${firstDiff(onDisk, LIT_E_BLOCK_2)})`, onDisk === LIT_E_BLOCK_2);
  const sk = runJson && Array.isArray(runJson.skipped) ? runJson.skipped : [];
  check('3 run.json has skipped in the same order, x-9 then x-1, with unchanged entries (true before this task too)',
    sk.length === 2
    && sk[0].issueId === 'x-9' && sk[0].title === 'TITLE-MARK-9' && sk[0].reason === R1
    && sk[1].issueId === 'x-1' && sk[1].title === 'TITLE-MARK-1' && sk[1].reason === R2
    && Object.keys(sk[0]).length === 3 && Object.keys(sk[1]).length === 3);
  check('3 run.json has an empty tasks array (true before this task too)',
    !!runJson && Array.isArray(runJson.tasks) && runJson.tasks.length === 0);
  if (dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* best effort */ } }
}

// ---- criterion 4 [guard]: no skips renders exactly as today -----------------------------------
{
  const noKey = render(S_BASE);
  const emptyArr = render({ ...clone(S_BASE), skipped: [] });
  check(`4 [guard] renderReport of S without skipped equals today's literal (${firstDiff(noKey, LIT_S_PLAIN)})`,
    noKey === LIT_S_PLAIN);
  check(`4 [guard] renderReport of S with skipped: [] equals today's literal (${firstDiff(emptyArr, LIT_S_PLAIN)})`,
    emptyArr === LIT_S_PLAIN);
  check('4 [guard] the two are equal to each other', typeof noKey === 'string' && noKey === emptyArr);

  const eNoKey = render(E_BASE);
  const eEmptyArr = render({ ...clone(E_BASE), skipped: [] });
  check(`4 [guard] the empty-tasks manifest with no skipped key equals criterion 3's literal without its five block lines (${firstDiff(eNoKey, LIT_E_PLAIN)})`,
    eNoKey === LIT_E_PLAIN);
  check(`4 [guard] the empty-tasks manifest with skipped: [] equals the same text (${firstDiff(eEmptyArr, LIT_E_PLAIN)})`,
    eEmptyArr === LIT_E_PLAIN);
  const texts = [noKey, emptyArr, eNoKey, eEmptyArr];
  check('4 [guard] none of these texts matches "skipped" in any letter case',
    texts.every((t) => typeof t === 'string' && !/skipped/i.test(t)));
}

process.exit(failed);
