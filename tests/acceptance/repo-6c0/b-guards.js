// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Frozen acceptance test — repo-6c0: the held-back result decides the outcome. GUARDS
// (DESIGN.md 3.1 and 4.4, change-log row `held-back-tests`). Both criteria here are green
// before the task on purpose: they pin what the task must leave alone.
//
//   A5 [guard]  where the held-back step has no say: a stuck task, an unearned success and a
//               scope-blocked branch never reach it (no Docker `run`, no `heldBack` on the
//               row, and for a stuck task the remote is not even asked); and a task with no
//               held-back ref ends exactly as today — row keys, attempt notes, every Beads
//               call and the pull-request body
//   A6 [guard]  the source-text pins other frozen tests hold on runner/run.js, the fixed
//               answers of outcomeFor and missingSuccessEvidence, and the schema's closed
//               root and task row
//
// The cases of A5 drive the real runOneTask through lib/harness.js (stubs for Beads, the
// task container, the forge and Docker; a throwaway bare remote in the system temp folder).
'use strict';
const fs = require('fs');
const path = require('path');

let H = null;
try { H = require(path.join(__dirname, 'lib', 'harness.js')); } catch (e) {
  console.log(`FAIL - the shared fixture lib/harness.js loads (${e && e.message})`);
  for (const n of [5, 6]) console.log(`FAIL - A${n} [guard] not run: the shared fixture did not load`);
  process.exit(1);
}
const { check, state } = H.makeChecker();
const { show, deepEqual, drive, row, notes, dockerRuns, bdArgs, logHas } = H;
const HELD = /held-back/i;

// The step had no say: no Docker `run` call and no heldBack key on the row.
function checkUntouched(tag, r) {
  check(`${tag}: runOneTask finished and returned a row`, r.ran, r.problem);
  check(`${tag}: the Docker log has no run call`, r.ran && dockerRuns(r).length === 0, show(r.docker));
  check(`${tag}: the row has no heldBack key`, r.ran && !('heldBack' in row(r)), show(row(r).heldBack));
}

// ---- A5 -----------------------------------------------------------------------------------
async function a5() {
  const stuckStatus = { issueId: H.ISSUE, verifiedCommit: '__HEAD__', stuckState: 'bailed',
    attempts: [1, 2, 3].map((n) => ({ number: n, verifierResult: 'fail', timestamp: H.TS })) };
  {
    const tag = 'A5 [guard] stuck, ref present (the task-container stub exits 10)';
    const r = await drive('stuck', { exit: 10, status: stuckStatus });
    checkUntouched(tag, r);
    check(`${tag}: the outcome is stuck`, row(r).outcome === 'stuck', show(row(r).outcome));
  }
  {
    const tag = 'A5 [guard] stuck, no ref on the remote';
    const r = await drive('stuck-no-ref', { exit: 10, status: stuckStatus, ref: 'none' });
    checkUntouched(tag, r);
    check(`${tag}: the outcome is stuck`, row(r).outcome === 'stuck', show(row(r).outcome));
    check(`${tag}: no run-log line contains "no held-back ref" (the remote was not asked)`,
      r.ran && !logHas(r, 'no held-back ref'), show(r.lines.filter((l) => l.message.includes('no held-back ref'))));
  }
  {
    const tag = 'A5 [guard] unearned success, ref present (exit 0, commits, passing verify.json, latest attempt fail)';
    const r = await drive('unearned', { status: { issueId: H.ISSUE, verifiedCommit: '__HEAD__',
      attempts: [{ number: 1, verifierResult: 'fail', timestamp: H.TS }] } });
    checkUntouched(tag, r);
    check(`${tag}: the outcome is failed`, row(r).outcome === 'failed', show(row(r).outcome));
  }
  {
    const tag = 'A5 [guard] scope-blocked, ref present (scopePolicy required, only work.txt allowed, one other path committed)';
    const r = await drive('scope-blocked', { scopeRequired: true, extraPath: 'other.txt' });
    checkUntouched(tag, r);
    check(`${tag}: the outcome is failed`, row(r).outcome === 'failed', show(row(r).outcome));
    check(`${tag}: pushed is false`, row(r).pushed === false, show(row(r).pushed));
    check(`${tag}: fixture — the block is the file-scope gate's, naming other.txt`,
      !!row(r).scope && deepEqual(row(r).scope.disallowedPaths, ['other.txt']), show(row(r).scope));
  }
  {
    // No held-back ref, and Docker fails every call: the task ends exactly as it does today.
    const tag = 'A5 [guard] no ref, a Docker stub that exits 1 on every call';
    const r = await drive('absent', { ref: 'none', dockerExitAll: 1 });
    const w = row(r);
    checkUntouched(tag, r);
    check(`${tag}: the outcome is done`, w.outcome === 'done', show(w.outcome));
    check(`${tag}: a pull request is opened`, w.prUrl === H.PR_URL && r.gh !== null, show(w.prUrl));
    check(`${tag}: no entry of row.attemptNotes matches /held-back/i`, r.ran && !notes(r).some((n) => HELD.test(n)), show(notes(r)));
    check(`${tag}: no argument of any Beads call matches /held-back/i`, r.ran && !bdArgs(r).some((s) => HELD.test(s)), show(r.bd));
    const received = r.gh ? [...(r.gh.argv || []), r.gh.file, r.gh.envBody, r.gh.title, r.gh.branch].map((s) => String(s)) : [];
    check(`${tag}: nothing the forge stub received (arguments or body) matches /held-back/i`,
      r.gh !== null && !received.some((s) => HELD.test(s)), show(received.filter((s) => HELD.test(s))));

    // "Exactly as today", as literals.
    const first = `run ${H.RUN_ID}: outcome done\n  attempt 1: pass at ${H.TS}\n  memory in: 0`;
    const second = `PR: ${H.PR_URL}`;
    check(`${tag}: row.attemptNotes is exactly today's two notes`, deepEqual(w.attemptNotes, [first, second]), show(w.attemptNotes));
    const wantCalls = [
      ['update', H.ISSUE, '--status', 'in_progress'],
      ['show', H.ISSUE, '--json'],
      ['memories', '--json'],
      ['note', H.ISSUE, first],
      ['note', H.ISSUE, second],
      ['close', H.ISSUE],
    ];
    check(`${tag}: the Beads calls are exactly today's six, argument for argument`, deepEqual(r.bd, wantCalls), show(r.bd));
    const wantKeys = ['activeSeconds', 'attemptNotes', 'attempts', 'branch', 'diffLines', 'exitCode', 'issueId', 'outcome',
      'pauses', 'prUrl', 'pushed', 'title', 'verification', 'verifiedCommit'];
    check(`${tag}: the row's keys are exactly today's`, r.ran && show(Object.keys(w).sort()) === show(wantKeys), show(Object.keys(w).sort()));
    const wantBody = [
      '## Spec',
      '',
      `# ${H.ISSUE}: ${H.TITLE}`,
      '',
      'Fixture description.',
      '',
      '## Acceptance criteria',
      '1. Fixture criterion.',
      '',
      '## Design reference',
      'DESIGN.md 4.4',
      '',
      '## Change summary',
      '',
      '(no change summary produced)',
      '',
      '## Verification evidence',
      '',
      '- Acceptance tests: **pass**',
      '- Regression suite: **absent**',
      '',
      `_Pipeline run \`${H.RUN_ID}\` · branch \`task/${H.ISSUE}\` · generated, do not edit._`,
    ].join('\n');
    check(`${tag}: the pull-request body file is exactly today's text`, !!r.gh && r.gh.file === wantBody, show(r.gh && r.gh.file));
    check(`${tag}: the pull-request body passed by value is exactly today's text`, !!r.gh && r.gh.envBody === wantBody, show(r.gh && r.gh.envBody));
  }
}

// ---- A6 -----------------------------------------------------------------------------------
function a6() {
  const tag = 'A6 [guard]';
  let src = '';
  try { src = fs.readFileSync(path.join(H.ROOT, 'runner', 'run.js'), 'utf8'); } catch { src = ''; }
  check(`${tag} runner/run.js is readable`, src !== '');
  const lines = src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l));
  const code = lines.join('\n');
  for (const s of ['fileMemoryNotes', 'queueSummary', 'shouldFileMemory', 'exitCode !== 20', 'rate limit hit (pause ',
    'wall-clock budget exhausted', 'issue stays in_progress', 'active total', 'starting task', 'cfg.concurrency']) {
    check(`${tag} runner/run.js carries \`${s}\` on a line that is not a comment`, lines.some((l) => l.includes(s)));
  }
  check(`${tag} one line of runner/run.js has both \`task finished: exit \` and \`->\``,
    lines.some((l) => l.includes('task finished: exit ') && l.includes('->')));
  check(`${tag} one line of runner/run.js increments \`pauses\` by one`,
    lines.some((l) => /\bpauses\s*\+=\s*1|\bpauses\s*=\s*pauses\s*\+\s*1|\+\+pauses|pauses\+\+/.test(l)));
  check(`${tag} \`pauses\` is a field of the row literal in runner/run.js`,
    lines.some((l) => /^\s*pauses,\s*$/.test(l) || /\bpauses:\s*pauses\b/.test(l)));
  check(`${tag} the word waitForWindow is on no such line`, src !== '' && !/\bwaitForWindow\b/.test(code));
  check(`${tag} the inline list ['done', 'partial', 'failed', 'stuck'] is on no such line`,
    src !== '' && !lines.some((l) => /\[\s*'done'\s*,\s*'partial'\s*,\s*'failed'\s*,\s*'stuck'\s*\]/.test(l)));
  const gates = [];
  for (let at = code.indexOf('createPauseGate('); at !== -1; at = code.indexOf('createPauseGate(', at + 1)) gates.push(at);
  const mainAt = code.indexOf('async function main(');
  check(`${tag} \`createPauseGate(\` appears exactly once in runner/run.js`, gates.length === 1, `${gates.length} times`);
  check(`${tag} and it appears after \`async function main(\``, gates.length === 1 && mainAt !== -1 && gates[0] > mainAt);

  let queue = null;
  try { queue = require(path.join(H.ROOT, 'runner', 'queue.js')); } catch { queue = null; }
  const outcomeFor = queue && typeof queue.outcomeFor === 'function' ? queue.outcomeFor : null;
  const missing = queue && typeof queue.missingSuccessEvidence === 'function' ? queue.missingSuccessEvidence : null;
  const call = (fn, ...args) => { try { return fn(...args); } catch (e) { return `threw: ${e && e.message}`; } };
  for (const [args, want] of [
    [[0, { regressions: 'pass' }], { status: 'done', beads: 'closed' }],
    [[0, { regressions: 'fail' }], { status: 'partial', beads: 'closed' }],
    [[10, null], { status: 'stuck', beads: 'blocked' }],
    [['killed', null], { status: 'failed', beads: 'blocked' }],
  ]) {
    const got = outcomeFor ? call(outcomeFor, ...args) : '<outcomeFor is not exported>';
    check(`${tag} outcomeFor(${args.map(show).join(', ')}) deep-equals ${show(want)}`, deepEqual(got, want), show(got));
  }
  const passing = { status: { attempts: [{ number: 1, verifierResult: 'pass', timestamp: H.TS }] }, verify: { acceptance: 'pass' } };
  const done = { status: 'done', beads: 'closed' };
  const m1 = missing ? call(missing, done, { ...passing, hasCommits: true }) : '<missingSuccessEvidence is not exported>';
  check(`${tag} missingSuccessEvidence is null for a done outcome with a passing latest attempt, acceptance pass and commits`, m1 === null, show(m1));
  const m2 = missing ? call(missing, { status: 'failed', beads: 'blocked' }, { status: null, verify: null, hasCommits: false }) : '<not exported>';
  check(`${tag} missingSuccessEvidence is null for a failed outcome with no evidence`, m2 === null, show(m2));
  const m3 = missing ? call(missing, done, { ...passing, hasCommits: false }) : '<not exported>';
  check(`${tag} missingSuccessEvidence is exactly "the branch has no commits past the fork point" for the first input without commits`,
    m3 === 'the branch has no commits past the fork point', show(m3));

  const schema = H.readJson(path.join(H.ROOT, 'schemas', 'run.schema.json'));
  const item = schema && schema.properties && schema.properties.tasks ? schema.properties.tasks.items : null;
  check(`${tag} the root of schemas/run.schema.json has additionalProperties false`, !!schema && schema.additionalProperties === false);
  check(`${tag} the task row has additionalProperties false`, !!item && item.additionalProperties === false);
  check(`${tag} the task row's required list does not include heldBack`,
    !!item && Array.isArray(item.required) && !item.required.includes('heldBack'), show(item && item.required));
}

(async () => {
  try {
    a6();
    await a5();
  } catch (e) {
    check(`the test harness ran without throwing (${e && e.stack ? String(e.stack).split('\n').slice(0, 3).join(' | ') : e})`, false);
  } finally {
    H.cleanup();
  }
  console.log(`${state.count - state.failed}/${state.count} checks passed`);
  process.exit(state.failed ? 1 : 0);
})();
