// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Frozen acceptance test — repo-lh4 (H5a): the pull-request body shows a held-back pass
// (DESIGN.md 3.1 "Held-back tests", 4.4 "Held-back tests are run by the host", change-log row
// `held-back-tests`).
//
// buildPrBody in runner/publish.js is called on fixed inputs; no child process is started, no
// file is written, and no git, Docker, network or bd is used. Expected texts are literals
// written into this file.
//
//   5  [guard] without `heldBack` the body of the fixed input equals today's literal and does
//      not match `held-back`; so does the body of a second input (partial, endpoint mode,
//      second attempt)
//   3  `heldBack` of result `pass`: the line `- Held-back tests: **pass**` exactly once,
//      directly after the `- Regression suite:` line, and nothing else changes; result `fail`,
//      result `error`, and a pass with `verify: null` give exactly the body built without
//      `heldBack`
'use strict';
const {
  DASH, FENCE, PASS_LINE, HELD_BACK,
  makeChecker, show, firstDiff, clone, load, textOf, linesOf, countLines,
} = require('./lib/common');

const { check, state } = makeChecker();
const DOT = '·';

const loaded = load('publish.js', 'buildPrBody');
check(`runner/publish.js exports buildPrBody${loaded.problem ? ` (${loaded.problem})` : ''}`, loaded.fn !== null);
const body = (input) => textOf(loaded.fn, input);

// ---- fixtures -----------------------------------------------------------------------------------
const COMMIT = '1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d';
const TESTED = '0f9e8d7c6b5a49382716051a2b3c4d5e6f708192';
const INPUT = {
  issueMarkdown: '# app-501: invented fixture task\n\nFixture description.\n',
  status: { changeSummary: 'Added the fixture widget.', attempts: [{ number: 1, verifierResult: 'pass' }] },
  verify: { acceptance: 'pass', build: 'pass', regressions: 'pass',
    acceptanceOutput: 'ok - fixture check one\nok - fixture check two\n' },
  outcome: { status: 'done' },
  branch: 'task/app-501',
  runId: 'run-fixture',
};
const TODAY = [
  '## Spec',
  '',
  '# app-501: invented fixture task',
  '',
  'Fixture description.',
  '',
  '## Change summary',
  '',
  'Added the fixture widget.',
  '',
  '## Verification evidence',
  '',
  '- Acceptance tests: **pass**',
  '- Build: **pass**',
  '- Regression suite: **pass**',
  '',
  '<details><summary>Acceptance output</summary>',
  '',
  FENCE,
  'ok - fixture check one',
  'ok - fixture check two',
  FENCE,
  '',
  '</details>',
  '',
  `_Pipeline run \`run-fixture\` ${DOT} branch \`task/app-501\` ${DOT} generated, do not edit._`,
].join('\n');

// A second input: a partial outcome on the second attempt, in endpoint mode, no build line and
// no acceptance output. The regression line is then followed by other host-written lines.
const INPUT2 = {
  issueMarkdown: '# app-502: second invented task',
  status: { changeSummary: 'Changed the fixture gadget.',
    attempts: [{ number: 1, verifierResult: 'fail' }, { number: 2, verifierResult: 'pass' }] },
  verify: { acceptance: 'pass', build: 'absent', regressions: 'fail' },
  outcome: { status: 'partial' },
  branch: 'task/app-502',
  runId: 'run-fixture',
  endpoint: { url: 'http://models.example.invalid:8080/v1', model: 'fixture-model' },
};
const TODAY2 = [
  '## Spec',
  '',
  '# app-502: second invented task',
  '',
  '## Change summary',
  '',
  'Changed the fixture gadget.',
  '',
  '## Verification evidence',
  '',
  '- Acceptance tests: **pass**',
  '- Regression suite: **fail**',
  '',
  `> **PARTIAL ${DASH} needs scrutiny.** Acceptance tests passed but the project's regression suite failed. `
    + `Acceptance is the gate (DESIGN.md §4.4), so this task is complete by contract, but the regressions above should be reviewed before merging.`,
  '',
  '_Verified on attempt 2 of 3._',
  '',
  '> This work came through an alternate model endpoint.',
  '> Model: fixture-model (named in the run config, not verified by the server)',
  '',
  `_Pipeline run \`run-fixture\` ${DOT} branch \`task/app-502\` ${DOT} generated, do not edit._`,
].join('\n');

const withHb = (input, heldBack) => ({ ...clone(input), heldBack });
const PASS = { result: 'pass', commit: COMMIT, testedCommit: TESTED };

// ---- 5 [guard]: no heldBack, today's text -------------------------------------------------------
const base = body(clone(INPUT));
const base2 = body(clone(INPUT2));
check(`5 [guard] buildPrBody of the fixed input without heldBack equals today's literal (${firstDiff(base, TODAY)})`, base === TODAY);
check('5 [guard] that body does not match held-back in any letter case', base !== null && !HELD_BACK.test(base));
check(`5 [guard] buildPrBody of the second input (partial, endpoint mode, second attempt) without heldBack equals today's literal (${firstDiff(base2, TODAY2)})`,
  base2 === TODAY2);
check('5 [guard] that body does not match held-back in any letter case', base2 !== null && !HELD_BACK.test(base2));
for (const [words, value] of [['undefined', undefined], ['null', null]]) {
  const got = body(withHb(INPUT, value));
  check(`5 [guard] heldBack: ${words} gives today's literal too (${firstDiff(got, TODAY)})`, got === TODAY);
}

// ---- 3: the pass line, and only for a pass ------------------------------------------------------
// Checks one body: the line once, directly after the regression line, and nothing else changed.
function passChecks(label, input, heldBack, today) {
  const got = body(withHb(input, heldBack));
  const L = linesOf(got);
  const n = countLines(L, PASS_LINE);
  const any = countLines(L, HELD_BACK);
  check(`3 ${label}: the body has the line ${show(PASS_LINE)} exactly once, and no other line matching held-back (line: ${n}, matching: ${any})`,
    n === 1 && any === 1, show(L.filter((l) => HELD_BACK.test(l))));
  const at = L.indexOf(PASS_LINE);
  const regs = L.map((l, i) => (l.startsWith('- Regression suite:') ? i : -1)).filter((i) => i >= 0);
  check(`3 ${label}: that line is directly after the one line starting "- Regression suite:" (pass line at ${at}, regression line at ${show(regs)})`,
    at >= 1 && regs.length === 1 && regs[0] === at - 1);
  const cut = L.slice();
  if (at >= 0) cut.splice(at, 1);
  check(`3 ${label}: removing that one line gives the body built without heldBack (${firstDiff(got === null ? null : cut.join('\n'), today)})`,
    got !== null && at >= 0 && cut.join('\n') === today);
  return got;
}
const TODAY_L = TODAY.split('\n');
const WITH_PASS = [...TODAY_L.slice(0, 15), PASS_LINE, ...TODAY_L.slice(15)].join('\n');
{
  const got = passChecks('heldBack { result: "pass" }', INPUT, { result: 'pass' }, TODAY);
  check(`3 heldBack { result: "pass" }: the whole body equals today's literal with the line after its fifteenth line (${firstDiff(got, WITH_PASS)})`,
    got === WITH_PASS);
  const full = passChecks('heldBack as H3 writes a pass (result, commit, testedCommit)', INPUT, PASS, TODAY);
  check('3 a pass carrying commit and testedCommit gives the same body as { result: "pass" }, and neither SHA is in it',
    full !== null && full === got && !full.includes(COMMIT) && !full.includes(TESTED));
  passChecks('second input (partial, endpoint mode, second attempt), heldBack { result: "pass" }', INPUT2, { result: 'pass' }, TODAY2);
  const again = body(withHb(INPUT, { result: 'pass' }));
  check('3 buildPrBody called twice on the same input with a pass returns the same string, and it has the line',
    got !== null && again === got && countLines(linesOf(got), PASS_LINE) === 1);
}

// Every other case is exactly today's body. These hold on today's code; they are here so the
// pass line cannot be drawn for a fail, an error or a missing regression line.
{
  const cases = [
    ['result fail carrying output "X-OUT"', { result: 'fail', commit: COMMIT, testedCommit: TESTED, output: 'X-OUT' }],
    ['result fail with no output', { result: 'fail', commit: COMMIT, testedCommit: TESTED }],
    ['result error carrying reason "timeout" and output "E-OUT"', { result: 'error', reason: 'timeout', output: 'E-OUT' }],
    ['result error carrying only reason "no-tests"', { result: 'error', reason: 'no-tests' }],
  ];
  for (const [words, hb] of cases) {
    const got = body(withHb(INPUT, hb));
    check(`3 heldBack of ${words}: the body equals the body built without heldBack (${firstDiff(got, base)})`,
      got !== null && got === base && got === TODAY);
    check(`3 heldBack of ${words}: the body has no held-back text, no output and no reason`,
      got !== null && !HELD_BACK.test(got) && !/X-OUT|E-OUT|timeout|no-tests/.test(got));
    const got2 = body(withHb(INPUT2, hb));
    check(`3 heldBack of ${words}, second input: the body equals the body built without heldBack (${firstDiff(got2, base2)})`,
      got2 !== null && got2 === base2 && got2 === TODAY2);
  }
  const noVerify = { ...clone(INPUT), verify: null };
  const want = body(clone(noVerify));
  const got = body(withHb(noVerify, { result: 'pass' }));
  check(`3 heldBack { result: "pass" } with verify: null: the body equals the body built from the same input without heldBack (${firstDiff(got, want)})`,
    got !== null && got === want);
  check('3 that body has the line "- (no verifier evidence collected)", no regression line and no held-back text',
    got !== null && linesOf(got).includes('- (no verifier evidence collected)')
      && !linesOf(got).some((l) => l.startsWith('- Regression suite:')) && !HELD_BACK.test(got));
}

console.log(`${state.count - state.failed}/${state.count} checks passed`);
process.exit(state.failed ? 1 : 0);
