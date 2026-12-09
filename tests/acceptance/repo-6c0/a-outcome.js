// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Frozen acceptance test — repo-6c0: the held-back result decides the outcome
// (DESIGN.md 3.1 "Held-back tests" and 4.4 "Held-back tests are run by the host", change-log
// row `held-back-tests`). Builds on repo-gvm and repo-13o (runHeldBack) and on repo-7sa.
//
// Every case drives the real runOneTask (runner/run.js) with the real runner/heldback.js
// through lib/harness.js: Beads, the task container, the forge and Docker are stubs, and the
// remote is a throwaway bare repository in the system temp folder.
//
//   A1  pass: the outcome stands and the row carries `heldBack`; a `partial` stays partial;
//       with no ref the run log still says so
//   A2  override: a `fail` or a missing verdict turns `done` and `partial` into `failed`,
//       the issue is blocked, the branch is pushed when the remote can be reached, no pull
//       request, no `verifiedCommit`, `exitCode` untouched, no relaunch
//   A3  what is recorded about an override: one fixed sentence as its own Beads note and
//       attempt note, one error-level run-log line, and nothing of the held-back output,
//       file names or reason code in any Beads call or attempt note
//   A4  schemas/run.schema.json declares `heldBack` on a task row
//
// No criterion in this file is a guard; the two guard criteria (A5, A6) are in b-guards.js.
// Not tested, as the spec marks: the trace id and the absence of `timeoutMs` in the call to
// runHeldBack (one A1 case does run with a run config whose wall-clock budget is a few
// milliseconds, so a time cap derived from that value would be seen), and that
// runner/heldback.js is unchanged (the host's file-scope gate enforces it).
'use strict';
const path = require('path');

let H = null;
try { H = require(path.join(__dirname, 'lib', 'harness.js')); } catch (e) {
  console.log(`FAIL - the shared fixture lib/harness.js loads (${e && e.message})`);
  for (const n of [1, 2, 3, 4]) console.log(`FAIL - A${n} not run: the shared fixture did not load`);
  process.exit(1);
}
const { check, state } = H.makeChecker();
const { show, deepEqual, drive, row, notes, dockerRuns, bdNotes, bdHas, bdArgs, logHas } = H;

const sentence = (words) => `run ${H.RUN_ID}: HELD-BACK TESTS ${words} — outcome overridden to failed. `
  + `The detail is in the run report on the host (runs/${H.RUN_ID}/report.md) and is deliberately not recorded here.`;
const FAILED_SENTENCE = sentence('FAILED');
const NO_VERDICT_SENTENCE = sentence('GAVE NO VERDICT');
const REASONS = ['ref-unreadable', 'fetch-failed', 'no-tests', 'config-unreadable', 'checkout-failed',
  'container-not-started', 'timeout', 'internal'];
const SHA = /^[0-9a-f]{40}$/;
const HELD = /held-back/i;
const ranOk = (tag, r) => check(`${tag}: runOneTask finished and returned a row`, r.ran, r.problem);

// ---- A2: the assertions every override case shares ------------------------------------------
function checkOverride(tag, r) {
  const w = row(r);
  ranOk(tag, r);
  check(`${tag}: the outcome is failed`, w.outcome === 'failed', show(w.outcome));
  check(`${tag}: exitCode is still 0, what the container reported`, w.exitCode === 0, show(w.exitCode));
  check(`${tag}: prUrl is null`, r.ran && w.prUrl === null, show(w.prUrl));
  check(`${tag}: the forge stub was never called`, r.ran && r.gh === null, show(r.gh));
  check(`${tag}: the Beads log has --status blocked`, bdHas(r, 'blocked') && bdHas(r, '--status'), show(r.bd));
  check(`${tag}: the Beads log has no close`, r.ran && !r.bd.some((a) => a[0] === 'close'), show(r.bd));
  check(`${tag}: the row has no verifiedCommit key`, r.ran && !('verifiedCommit' in w), show(w.verifiedCommit));
  check(`${tag}: the task-container stub ran exactly once`, r.execRuns === 1, `${r.execRuns} runs`);
}

// ---- A3: what is recorded about an override ---------------------------------------------------
function checkRecorded(tag, r, { text, result, pushed, reasons }) {
  const all = notes(r);
  const sent = bdNotes(r);
  check(`${tag}: exactly one bd note call has the fixed sentence as its whole note text`,
    sent.filter((a) => a.length === 3 && a[1] === H.ISSUE && a[2] === text).length === 1, show(sent));
  check(`${tag}: exactly one bd note call matches /held-back/i`,
    sent.filter((a) => a.slice(1).some((s) => HELD.test(String(s)))).length === 1, show(sent));
  check(`${tag}: exactly one entry of row.attemptNotes equals the fixed sentence`, all.filter((n) => n === text).length === 1, show(all));
  check(`${tag}: exactly one entry of row.attemptNotes matches /held-back/i`, all.filter((n) => HELD.test(n)).length === 1, show(all));
  check(`${tag}: row.attemptNotes still has an entry starting "run ${H.RUN_ID}: outcome failed"`,
    all.some((n) => n.startsWith(`run ${H.RUN_ID}: outcome failed`)), show(all));
  if (pushed) {
    check(`${tag}: row.attemptNotes still has an entry starting "branch pushed for review:"`,
      all.some((n) => n.startsWith('branch pushed for review:')), show(all));
  }
  const leak = (list) => [...H.MARKERS, ...reasons].filter((m) => list.some((s) => s.includes(m)));
  check(`${tag}: none of ${show([...H.MARKERS, ...reasons])} appears in any argument of any Beads call`,
    r.ran && leak(bdArgs(r)).length === 0, show(leak(bdArgs(r))));
  check(`${tag}: none of them appears in any entry of row.attemptNotes`, r.ran && leak(all).length === 0, show(leak(all)));
  const lines = r.lines.filter((l) => l.message.includes('outcome overridden to failed'));
  check(`${tag}: exactly one run-log line contains "outcome overridden to failed"`, lines.length === 1, show(lines));
  check(`${tag}: that line is error-level`, lines.length === 1 && lines[0].level === 'error', show(lines));
  check(`${tag}: that line contains "held-back result: ${result}"`,
    lines.length === 1 && lines[0].message.includes(`held-back result: ${result}`), show(lines));
  check(`${tag}: that line contains none of the three markers`,
    lines.length === 1 && !H.MARKERS.some((m) => lines[0].message.includes(m)), show(lines));
}

// ---- A4: the schema ---------------------------------------------------------------------------
function checkSchema(rows) {
  const schema = H.readJson(path.join(H.ROOT, 'schemas', 'run.schema.json')) || {};
  const rowProps = (((schema.properties || {}).tasks || {}).items || {}).properties || {};
  const hb = rowProps.heldBack && typeof rowProps.heldBack === 'object' ? rowProps.heldBack : null;
  const props = (hb && hb.properties && typeof hb.properties === 'object') ? hb.properties : {};
  const sameSet = (a, b) => Array.isArray(a) && show([...a].sort()) === show([...b].sort());
  check('A4 the task row\'s properties include heldBack', !!hb, show(Object.keys(rowProps)));
  check('A4 heldBack has type object', !!hb && hb.type === 'object', show(hb && hb.type));
  check('A4 heldBack has additionalProperties false', !!hb && hb.additionalProperties === false, show(hb && hb.additionalProperties));
  check('A4 heldBack\'s required list is exactly ["result"]', !!hb && show(hb.required) === show(['result']), show(hb && hb.required));
  check('A4 heldBack has exactly five properties: result, commit, testedCommit, reason, output',
    sameSet(Object.keys(props), ['result', 'commit', 'testedCommit', 'reason', 'output']), show(Object.keys(props)));
  check('A4 heldBack.result has the enum pass, fail, error', !!props.result && sameSet(props.result.enum, ['pass', 'fail', 'error']),
    show(props.result));
  for (const key of ['commit', 'testedCommit']) {
    let re = null;
    try { re = props[key] && typeof props[key].pattern === 'string' ? new RegExp(props[key].pattern) : null; } catch { re = null; }
    check(`A4 heldBack.${key} has a pattern that accepts 40 lowercase hex characters and rejects 39 characters, upper case and HEAD`,
      !!re && re.test('0123456789abcdef'.repeat(2) + 'abcdef01') && re.test('a'.repeat(40))
      && !re.test('a'.repeat(39)) && !re.test('A'.repeat(40)) && !re.test('HEAD'), show(props[key]));
  }
  check('A4 heldBack.reason has an enum of exactly the eight reason codes', !!props.reason && sameSet(props.reason.enum, REASONS),
    show(props.reason));
  check('A4 heldBack.output is a string with maxLength 1500',
    !!props.output && props.output.type === 'string' && props.output.maxLength === 1500, show(props.output));
  for (const [tag, r] of rows) {
    const extra = r.row ? Object.keys(r.row).filter((k) => !(k in rowProps)) : ['<no row>'];
    check(`A4 ${tag}: every top-level key of the row is declared on the task row`, extra.length === 0, show(extra));
    if (tag === 'no-ref') continue; // a row without heldBack: nothing more to declare
    const held = r.row && r.row.heldBack && typeof r.row.heldBack === 'object' ? r.row.heldBack : null;
    const undeclared = held ? Object.keys(held).filter((k) => !(k in props)) : ['<no heldBack on the row>'];
    check(`A4 ${tag}: every key of row.heldBack is declared on heldBack`, undeclared.length === 0, show(undeclared));
  }
}

(async () => {
  const rows = [];
  try {
    // ---- A1: pass ---------------------------------------------------------------------------
    {
      const tag = 'A1 ref present, Docker run exit 0';
      const r = await drive('pass');
      const w = row(r);
      rows.push(['pass', r]);
      ranOk(tag, r);
      check(`${tag}: the outcome is done`, w.outcome === 'done', show(w.outcome));
      check(`${tag}: prUrl is the forge stub's URL`, w.prUrl === H.PR_URL && r.gh !== null, show(w.prUrl));
      check(`${tag}: the branch is on the remote`, SHA.test(r.remoteHead), show(r.remoteHead));
      const want = { result: 'pass', commit: r.hbCommit, testedCommit: r.remoteHead };
      check(`${tag}: row.heldBack deep-equals { result: "pass", commit: <the ref's SHA on the remote>, testedCommit: <the branch head on the remote after the push> }`,
        SHA.test(r.hbCommit) && SHA.test(r.remoteHead) && deepEqual(w.heldBack, want), `got ${show(w.heldBack)}, expected ${show(want)}`);
      check(`${tag}: row.verifiedCommit is that same branch head`, SHA.test(r.remoteHead) && w.verifiedCommit === r.remoteHead, show(w.verifiedCommit));
      check(`${tag}: the Beads log has a close`, r.bd.some((a) => a[0] === 'close'), show(r.bd));
      check(`${tag}: the Beads log has no --status blocked`, r.ran && !bdHas(r, 'blocked'), show(r.bd));
      check(`${tag}: no attempt note matches /held-back/i`, r.ran && !notes(r).some((n) => HELD.test(n)), show(notes(r)));
      const runs = dockerRuns(r);
      check(`${tag}: the Docker log has exactly one run call`, runs.length === 1, show(r.docker));
      check(`${tag}: that call's last argument ends tests/heldback/app-888/`,
        runs.length === 1 && String(runs[0][runs[0].length - 1]).endsWith(`tests/heldback/${H.ISSUE}/`), show(runs[0]));
      check(`${tag}: the task-container stub ran exactly once`, r.execRuns === 1, `${r.execRuns} runs`);
    }
    {
      // The run config's wall-clock budget is 6 milliseconds here. It has no say in the
      // held-back step, whose own 15-minute cap applies: the result must still be pass.
      const tag = 'A1 ref present, Docker run exit 0, verify.json regressions fail';
      const r = await drive('pass-partial', { verify: { ...H.PASS_VERIFY, regressions: 'fail' }, wallClockMinutes: 0.0001 });
      const w = row(r);
      rows.push(['pass-partial', r]);
      ranOk(tag, r);
      check(`${tag}: the outcome is partial`, w.outcome === 'partial', show(w.outcome));
      check(`${tag}: a pull request is opened`, w.prUrl === H.PR_URL && r.gh !== null, show(w.prUrl));
      check(`${tag}: row.heldBack has result pass`, !!w.heldBack && w.heldBack.result === 'pass', show(w.heldBack));
    }
    {
      const tag = 'A1 no ref on the remote';
      const r = await drive('no-ref', { ref: 'none' });
      const w = row(r);
      rows.push(['no-ref', r]);
      ranOk(tag, r);
      check(`${tag}: the run log has a line containing "no held-back ref"`, logHas(r, 'no held-back ref'),
        show(r.lines.map((l) => l.message.slice(0, 80))));
      check(`${tag}: the outcome is done and the row has no heldBack key`, w.outcome === 'done' && !('heldBack' in w), show(w.heldBack));
    }

    // ---- A2 and A3: override ----------------------------------------------------------------
    {
      const tag = 'ref present, Docker run exit 1';
      const r = await drive('fail', { dockerRunExit: 1 });
      const w = row(r);
      rows.push(['fail', r]);
      checkOverride(`A2 ${tag}`, r);
      check(`A2 ${tag}: pushed is true`, w.pushed === true, show(w.pushed));
      check(`A2 ${tag}: the branch is on the remote at row.heldBack.testedCommit`,
        SHA.test(r.remoteHead) && !!w.heldBack && w.heldBack.testedCommit === r.remoteHead, `remote ${show(r.remoteHead)}, row ${show(w.heldBack)}`);
      const want = { result: 'fail', commit: r.hbCommit, testedCommit: r.remoteHead, output: H.RUN_TEXT };
      check(`A2 ${tag}: row.heldBack deep-equals { result: "fail", commit, testedCommit, output: <exactly what the Docker stub wrote, untrimmed> }`,
        SHA.test(r.hbCommit) && H.RUN_TEXT.length < 1500 && deepEqual(w.heldBack, want), `got ${show(w.heldBack)}, expected ${show(want)}`);
      check(`A2 ${tag}: the Docker log has exactly one run call`, dockerRuns(r).length === 1, show(r.docker));
      checkRecorded(`A3 ${tag}`, r, { text: FAILED_SENTENCE, result: 'fail', pushed: true, reasons: [] });
    }
    {
      const tag = 'ref present, Docker run exit 1, verify.json regressions fail (would have been partial)';
      const r = await drive('fail-partial', { dockerRunExit: 1, verify: { ...H.PASS_VERIFY, regressions: 'fail' } });
      const w = row(r);
      rows.push(['fail-partial', r]);
      checkOverride(`A2 ${tag}`, r);
      check(`A2 ${tag}: row.heldBack has result fail`, !!w.heldBack && w.heldBack.result === 'fail', show(w.heldBack));
      check(`A2 ${tag}: pushed is true`, w.pushed === true, show(w.pushed));
      check(`A3 ${tag}: exactly one entry of row.attemptNotes matches /held-back/i, and it is the FAILED sentence`,
        notes(r).filter((n) => HELD.test(n)).length === 1 && notes(r).includes(FAILED_SENTENCE), show(notes(r)));
    }
    {
      const tag = 'ref present, its commit has no file under tests/heldback/app-888/';
      const r = await drive('no-tests', { ref: 'no-tests' });
      const w = row(r);
      rows.push(['no-tests', r]);
      checkOverride(`A2 ${tag}`, r);
      const want = { result: 'error', reason: 'no-tests', commit: r.hbCommit };
      check(`A2 ${tag}: row.heldBack deep-equals { result: "error", reason: "no-tests", commit: <the ref's SHA> }`,
        SHA.test(r.hbCommit) && deepEqual(w.heldBack, want), `got ${show(w.heldBack)}, expected ${show(want)}`);
      check(`A2 ${tag}: pushed is true`, w.pushed === true && SHA.test(r.remoteHead), show(w.pushed));
      check(`A2 ${tag}: the Docker log has no run call`, r.ran && dockerRuns(r).length === 0, show(r.docker));
      checkRecorded(`A3 ${tag}`, r, { text: NO_VERDICT_SENTENCE, result: 'error', pushed: true, reasons: ['no-tests', 'ref-unreadable'] });
    }
    {
      const tag = 'ref present, the task-container stub renames the bare remote just before exiting 0';
      const r = await drive('ref-unreadable', { renameRemote: true });
      const w = row(r);
      rows.push(['ref-unreadable', r]);
      checkOverride(`A2 ${tag}`, r);
      check(`A2 ${tag}: fixture — the remote's folder was renamed`, r.ran && path.basename(r.remote) === 'remote-renamed.git', show(r.remote));
      const want = { result: 'error', reason: 'ref-unreadable' };
      check(`A2 ${tag}: row.heldBack deep-equals { result: "error", reason: "ref-unreadable" }`,
        deepEqual(w.heldBack, want), `got ${show(w.heldBack)}, expected ${show(want)}`);
      check(`A2 ${tag}: pushed is false`, w.pushed === false, show(w.pushed));
      check(`A2 ${tag}: the Docker log has no run call`, r.ran && dockerRuns(r).length === 0, show(r.docker));
      checkRecorded(`A3 ${tag}`, r, { text: NO_VERDICT_SENTENCE, result: 'error', pushed: false, reasons: ['no-tests', 'ref-unreadable'] });
    }

    // ---- A4: schema --------------------------------------------------------------------------
    checkSchema(rows);
  } catch (e) {
    check(`the test harness ran without throwing (${e && e.stack ? String(e.stack).split('\n').slice(0, 3).join(' | ') : e})`, false);
  } finally {
    H.cleanup();
  }
  console.log(`${state.count - state.failed}/${state.count} checks passed`);
  process.exit(state.failed ? 1 : 0);
})();
