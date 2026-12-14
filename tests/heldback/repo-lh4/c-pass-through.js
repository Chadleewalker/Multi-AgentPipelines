// Held-back test — repo-lh4 (H5a): runOneTask hands the held-back result to publish.
// NOT in the repository's branches: the coding agent never sees this file.
//
// Two drives of the REAL runOneTask with the frozen test's own fixture (lib/drive.js is a copy
// of tests/acceptance/repo-lh4/lib/drive.js with three values changed: another issue id, a
// verify.json that also names a build result, and a status with two attempts).
//
//   pass   the forge stand-in is called once; the body by value and the body file are equal;
//          each has the pass line exactly once, directly after `- Regression suite: **pass**`,
//          and the rest of the body is what this input gives today
//   fail   [guard] a held-back run that exits 1 still opens no pull request
'use strict';
const { PASS_LINE, HELD_BACK, makeChecker, show, linesOf, countLines } = require('./lib/common');
const { PR_URL, drive, cleanup, loadProblem } = require('./lib/drive');

const { check, state } = makeChecker();
const HARD_STOP_MS = 280000;

async function main() {
  check(`runner/run.js exports runOneTask${loadProblem() ? ` (${loadProblem()})` : ''}`, loadProblem() === '');

  const r = await drive('pass-through-two');
  check(`pass: the drive of runOneTask returned a manifest row${r.problem ? ` (${r.problem})` : ''}`, r.ran);
  const row = r.row || {};
  check(`pass: the outcome is done and heldBack.result is "pass" (outcome ${show(row.outcome)}, heldBack ${show(row.heldBack)})`,
    row.outcome === 'done' && Boolean(row.heldBack) && row.heldBack.result === 'pass');
  check(`pass: the forge stand-in was called exactly once and the row has its URL (calls ${r.gh.length}, prUrl ${show(row.prUrl)})`,
    r.gh.length === 1 && row.prUrl === PR_URL);
  const rec = r.gh[0] || {};
  const byValue = typeof rec.envBody === 'string' ? rec.envBody : null;
  const file = typeof rec.file === 'string' ? rec.file : null;
  check('pass: PR_BODY and the content of the body file are equal and not empty', byValue !== null && byValue !== '' && byValue === file);
  for (const [words, text] of [['the body passed by value', byValue], ['the body file', file]]) {
    const L = linesOf(text);
    const at = L.indexOf(PASS_LINE);
    check(`pass, ${words}: the pass line appears exactly once and no other line matches held-back`,
      countLines(L, PASS_LINE) === 1 && countLines(L, HELD_BACK) === 1, show(L.filter((l) => HELD_BACK.test(l))));
    check(`pass, ${words}: the lines before it are the build line and the regression line (got ${show(L.slice(Math.max(0, at - 2), at))})`,
      at >= 2 && L[at - 1] === '- Regression suite: **pass**' && L[at - 2] === '- Build: **pass**');
    check(`pass, ${words}: the second-attempt line is still in the body, after the pass line`,
      L.indexOf('_Verified on attempt 2 of 3._') > at && at >= 0);
  }

  const f = await drive('held-back-fails', { dockerRunExit: 1 });
  check(`fail [guard]: the drive of runOneTask returned a manifest row${f.problem ? ` (${f.problem})` : ''}`, f.ran);
  const frow = f.row || {};
  check(`fail [guard]: the outcome is failed, heldBack.result is "fail", and no pull request was opened (outcome ${show(frow.outcome)}, forge calls ${f.gh.length}, prUrl ${show(frow.prUrl)})`,
    frow.outcome === 'failed' && Boolean(frow.heldBack) && frow.heldBack.result === 'fail' && f.gh.length === 0 && !frow.prUrl);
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
