// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Frozen acceptance test — repo-lh4 (H5a): runOneTask hands the held-back result to publish
// (DESIGN.md 3.1 "Held-back tests", 4.4 "Held-back tests are run by the host", change-log row
// `held-back-tests`).
//
// One drive of the REAL runOneTask (runner/run.js) with the fixture in lib/drive.js: a bare
// repository in the system temp folder with a held-back ref for the task, a task-container
// stand-in that commits and exits 0 with full success evidence and a verify.json naming a
// regression result, a Docker stand-in whose `run` exits 0, a Beads stand-in and a forge
// stand-in that appends one record per call. No Docker, no network, no bd, no real forge;
// the workspace root, HOME and the git configuration are the fixture's own, in the temp folder.
//
//   4  the forge stand-in is called exactly once; the row has the stand-in's URL and
//      `heldBack.result` `pass`; the body passed by value and the body file are equal; each
//      has `- Held-back tests: **pass**` exactly once, directly after the `- Regression
//      suite:` line
'use strict';
const { PASS_LINE, HELD_BACK, makeChecker, show, linesOf, countLines } = require('./lib/common');
const { PR_URL, drive, cleanup, loadProblem } = require('./lib/drive');

const { check, state } = makeChecker();
const HARD_STOP_MS = 150000;

async function main() {
  check(`runner/run.js exports runOneTask${loadProblem() ? ` (${loadProblem()})` : ''}`, loadProblem() === '');
  const r = await drive('pass-through');
  check(`4 the drive of runOneTask finished and returned a manifest row${r.problem ? ` (${r.problem})` : ''}`, r.ran);
  const row = r.row || {};
  const errors = r.lines.filter((l) => l.level === 'error').map((l) => l.message);

  check(`4 the task container stand-in ran once and the outcome is done (ran ${r.execRuns}, outcome ${show(row.outcome)})`,
    r.execRuns === 1 && row.outcome === 'done', errors.length ? `error lines: ${show(errors)}` : undefined);
  check(`4 the row's heldBack.result is "pass" (got ${show(row.heldBack)})`,
    Boolean(row.heldBack) && row.heldBack.result === 'pass',
    'without H3 (runner/heldback.js and the call in runOneTask) there is no held-back result to pass on');
  check(`4 the forge stand-in was called exactly once (got ${r.gh.length})`, r.gh.length === 1);
  check(`4 the row's prUrl is the stand-in's URL (got ${show(row.prUrl)})`, row.prUrl === PR_URL);

  const rec = r.gh[0] || {};
  const byValue = typeof rec.envBody === 'string' ? rec.envBody : null;
  const file = typeof rec.file === 'string' ? rec.file : null;
  check('4 the forge stand-in received a body by value (PR_BODY) and a readable body file (PR_BODY_FILE)',
    byValue !== null && file !== null && byValue !== '');
  check('4 PR_BODY and the content of the body file are equal', byValue !== null && byValue === file);

  for (const [words, text] of [['the body passed by value', byValue], ['the body file', file]]) {
    const L = linesOf(text);
    const n = countLines(L, PASS_LINE);
    const any = countLines(L, HELD_BACK);
    check(`4 ${words} has the line ${show(PASS_LINE)} exactly once, and no other line matching held-back (line: ${n}, matching: ${any})`,
      n === 1 && any === 1, show(L.filter((l) => HELD_BACK.test(l))));
    const at = L.indexOf(PASS_LINE);
    const regs = L.map((l, i) => (l.startsWith('- Regression suite:') ? i : -1)).filter((i) => i >= 0);
    check(`4 ${words}: that line is directly after the one line starting "- Regression suite:" (pass line at ${at}, regression line at ${show(regs)})`,
      at >= 1 && regs.length === 1 && regs[0] === at - 1 && L[regs[0]] === '- Regression suite: **pass**');
  }
}

let stop = null;
Promise.race([
  main().then(() => 'finished', (e) => { check(`the test itself threw: ${e && e.message}`, false); return 'threw'; }),
  new Promise((resolve) => { stop = setTimeout(() => resolve('timeout'), HARD_STOP_MS); }),
]).then((how) => {
  if (stop) clearTimeout(stop);
  if (how === 'timeout') check(`the test did not finish in ${HARD_STOP_MS} ms`, false);
  cleanup();
  console.log(`${state.count - state.failed}/${state.count} checks passed`);
  process.exit(state.failed ? 1 : 0);
});
