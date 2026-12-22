// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Frozen acceptance test — a comment detector that misbehaves costs the run nothing
// (DESIGN.md 4.12 and 3.5, change-log row `comments-recorded`).
//
// runner/comments.js is never loaded here. ONE stand-in function is placed in Node's module
// cache under the module's resolved path before runner/run.js is first loaded
// (lib/harness.js, loadRunner('stand-in')), and each case switches what that function does;
// the switch is read at the time of the call. Every case then drives the real runOneTask on
// the same fixture: the task-container stand-in commits, succeeds, and the task ends done
// with a pull request.
//
//   B1  whatever the module does — throws, is missing its function, answers nonsense, answers
//       out of bounds, answers a Promise — the row carries { error: "internal" } and the
//       outcome, push, pull request, attempt notes and Beads calls are those of a run whose
//       module behaved; the module's own error words pass through alone; a good answer is
//       recorded as count and files only, each entry rebuilt; the function is called once,
//       after the last container run, with exactly { dir, forkPoint }
//
// No criterion in this file is a guard.
'use strict';
const path = require('path');

let H = null;
try { H = require(path.join(__dirname, 'lib', 'harness.js')); } catch (e) {
  console.log(`FAIL - the shared fixture lib/harness.js loads (${e && e.message})`);
  console.log('FAIL - B1 not run: the shared fixture did not load');
  console.log('0/2 checks passed');
  process.exit(1);
}
const { check, state } = H.makeChecker();
const { show, deepEqual, own, keysOf, drive, row } = H;
const KEY = 'commentsRemoved';
const INTERNAL = () => ({ error: 'internal' });
// An invented path: no such folder exists on any host this runs on.
const HOST_PATH = 'Z:/invented-host/never-real/model-folder/leak-marker-7731';
const MARKER = 'leak-marker-7731';
const norm = (p) => path.resolve(String(p)).replace(/\\/g, '/').toLowerCase();

// A well-formed answer, built fresh for each case so no case can alter another's.
const good = () => ({ ok: true, count: 1, files: [{ path: 'src/x.js', lines: ['// one line'] }] });
const GOOD_VALUE = () => ({ count: 1, files: [{ path: 'src/x.js', lines: ['// one line'] }] });
const withFiles = (files, count = 1) => ({ ok: true, count, files });
const entry = (lines, p = 'src/x.js') => ({ path: p, lines });
const ASTRAL = '\u{1F600}'.repeat(200);                   // 200 characters, 400 UTF-16 units
const fifty = (n) => Array.from({ length: n }, (_, i) => `// line ${String(i + 1).padStart(2, '0')}`);
const manyFiles = (n) => Array.from({ length: n }, (_, i) => entry(['// x'], `many/f${String(i + 1).padStart(2, '0')}.js`));

// Each malformed answer is wrong in one way only.
const INTERNAL_CASES = [
  ['throws', 'it throws', () => { throw new Error(`cannot read ${HOST_PATH}`); }],
  ['no-export', 'the module exports no removedComments', null],
  ['null', 'it returns null', () => null],
  ['string', 'it returns a string', () => `ok ${HOST_PATH}`],
  ['promise', 'it returns a Promise resolving to a well-formed answer', () => Promise.resolve(good())],
  ['ok-true-alone', 'it returns { ok: true } alone', () => ({ ok: true })],
  ['ok-1', 'ok is 1, the rest a good answer', () => ({ ...good(), ok: 1 })],
  ['count-string', 'count is "3"', () => ({ ...good(), count: '3' })],
  ['count-negative', 'count is -1', () => ({ ...good(), count: -1 })],
  ['count-fraction', 'count is 1.5', () => ({ ...good(), count: 1.5 })],
  ['count-nan', 'count is NaN', () => ({ ...good(), count: NaN })],
  ['files-object', 'files is {}', () => withFiles({})],
  ['files-null-entry', 'files is [null]', () => withFiles([null])],
  ['path-number', 'an entry has path 7', () => withFiles([{ path: 7, lines: ['// one line'] }])],
  ['lines-string', 'an entry has lines "x"', () => withFiles([{ path: 'src/x.js', lines: 'x' }])],
  ['lines-number', 'an entry has lines [7]', () => withFiles([entry([7])])],
  ['lines-empty', 'an entry has lines []', () => withFiles([entry([])])],
  ['files-51', 'files has 51 entries', () => withFiles(manyFiles(51), 51)],
  ['lines-51', 'an entry has 51 lines', () => withFiles([entry(fifty(51))], 51)],
  ['line-201', 'a line has 201 characters', () => withFiles([entry([`// ${'x'.repeat(198)}`])])],
  ['ok-false-alone', 'it returns { ok: false } alone', () => ({ ok: false })],
  ['error-path', 'it returns { ok: false, error: <an invented host path> }', () => ({ ok: false, error: HOST_PATH })],
  // Two more that the Description's definition of a well-formed answer settles.
  ['error-unknown-word', 'it returns { ok: false, error: "timed-out" }, a word that is not one of the three', () => ({ ok: false, error: 'timed-out' })],
  ['ok-0', 'ok is 0 with error "git-failed"', () => ({ ok: 0, error: 'git-failed' })],
];

const AT_BOUNDS = () => withFiles([entry([`// ${'y'.repeat(197)}`, ...fifty(49)], 'many/f00.js'), ...manyFiles(49)], 400);
const VALUE_CASES = [
  ['astral', 'a 200-character line of characters outside the basic plane is accepted',
    () => withFiles([entry([ASTRAL])]), { count: 1, files: [{ path: 'src/x.js', lines: [ASTRAL] }] }],
  ['at-bounds', 'an answer exactly at the bounds (50 entries, one of 50 lines, one line of 200 characters) is accepted',
    AT_BOUNDS, (() => { const a = AT_BOUNDS(); return { count: 400, files: a.files }; })()],
  ['extra-keys', 'a good answer with extra keys at both levels is recorded without them, in the module\'s order, with the module\'s count',
    () => ({ ok: true, count: 7, extra: HOST_PATH, error: 'git-failed',
      files: [{ path: 'z/last.js', lines: ['// b', '// a'], note: HOST_PATH }, { path: 'a/first.js', lines: ['// only'], size: 3 }] }),
    { count: 7, files: [{ path: 'z/last.js', lines: ['// b', '// a'] }, { path: 'a/first.js', lines: ['// only'] }] }],
  ['git-failed', '{ ok: false, error: "git-failed", detail: <an invented path> } is recorded as the word alone',
    () => ({ ok: false, error: 'git-failed', detail: HOST_PATH }), { error: 'git-failed' }],
  ['bad-arguments', '{ ok: false, error: "bad-arguments" } is recorded as the word alone',
    () => ({ ok: false, error: 'bad-arguments' }), { error: 'bad-arguments' }],
];

const schema = H.readJson(path.join(H.ROOT, 'schemas', 'run.schema.json')) || {};
const rowProps = ((((schema.properties || {}).tasks || {}).items || {}).properties) || {};

function checkValue(tag, r, want) {
  const w = row(r);
  check(`${tag}: the task finished and a row came back`, r.ran && !!r.row, r.problem);
  check(`${tag}: ${KEY} deep-equals ${show(want).slice(0, 160)}`, own(w, KEY) && deepEqual(w[KEY], want), show(w[KEY]));
  check(`${tag}: ${KEY} has exactly the keys ${show(keysOf(want))}`, show(keysOf(w[KEY])) === show(keysOf(want)), show(keysOf(w[KEY])));
  check(`${tag}: the invented path is nowhere in the row`, r.ran && !JSON.stringify(w).includes(MARKER));
  const extra = r.row ? Object.keys(r.row).filter((k) => !own(rowProps, k)) : ['<no row>'];
  check(`${tag}: every key of the row is declared on the schema's task row`, extra.length === 0, show(extra));
}

// The same as a run whose module behaved.
function checkSameAs(tag, r, base) {
  const w = row(r);
  const b = row(base);
  check(`${tag}: outcome done, exitCode 0, pushed true`, w.outcome === 'done' && w.exitCode === 0 && w.pushed === true, show([w.outcome, w.exitCode, w.pushed]));
  check(`${tag}: prUrl is the forge stand-in's URL, as in the well-behaved run`, base.ran && w.prUrl === H.PR_URL && w.prUrl === b.prUrl, show(w.prUrl));
  check(`${tag}: attemptNotes equal the well-behaved run's`, base.ran && r.ran && deepEqual(w.attemptNotes, b.attemptNotes), show(w.attemptNotes));
  check(`${tag}: every Beads call equals the well-behaved run's, argument for argument (the issue is closed)`,
    base.ran && r.ran && deepEqual(r.bd, base.bd) && r.bd.some((a) => a[0] === 'close'), show(r.bd));
  check(`${tag}: the pull-request text the forge stand-in received equals the well-behaved run's`,
    !!base.gh && !!r.gh && typeof r.gh.file === 'string' && r.gh.file === base.gh.file && r.gh.envBody === base.gh.envBody, show(r.gh && r.gh.file));
  check(`${tag}: the row's keys equal the well-behaved run's`, base.ran && r.ran && show(keysOf(w)) === show(keysOf(b)), show(keysOf(w)));
}

function checkCall(tag, r) {
  const c = r.calls[0] || {};
  check(`${tag}: the stand-in was called exactly once`, r.calls.length === 1, `${r.calls.length} calls`);
  check(`${tag}: with one argument whose keys are exactly dir and forkPoint`,
    r.calls.length === 1 && c.argCount === 1 && show(c.keys) === show(['dir', 'forkPoint']), `${c.argCount} argument(s), keys ${show(c.keys)}`);
  check(`${tag}: forkPoint is the 40-character commit main pointed at`, H.SHA.test(r.mainSha) && c.forkPoint === r.mainSha, show(c.forkPoint));
  check(`${tag}: dir is a folder directly inside the workspace root that existed at the time of the call`,
    typeof c.dir === 'string' && c.dirExisted === true && norm(path.dirname(c.dir)) === norm(r.wsRoot), show({ dir: c.dir, existed: c.dirExisted }));
  check(`${tag}: git rev-parse HEAD in dir during the call answered the task-container stand-in's commit`,
    H.SHA.test(r.stubHead) && c.headAtCall === r.stubHead, show([c.headAtCall, r.stubHead]));
  check(`${tag}: the call came after the task-container stand-in's last run`,
    r.calls.length === 1 && r.execRuns >= 1 && c.execRunsAtCall === r.execRuns, `${c.execRunsAtCall} of ${r.execRuns} run(s) at the time of the call`);
}

(async () => {
  H.loadRunner('stand-in');
  try {
    // ---- the well-behaved run every other case is compared with -------------------------------
    H.setStandIn(good);
    const base = await drive('b-good');
    {
      const tag = 'B1 a well-formed answer';
      checkValue(tag, base, GOOD_VALUE());
      checkCall(tag, base);
      const w = row(base);
      check(`${tag}: outcome done, exitCode 0, pushed true, prUrl the forge stand-in's URL`,
        w.outcome === 'done' && w.exitCode === 0 && w.pushed === true && w.prUrl === H.PR_URL, show([w.outcome, w.exitCode, w.pushed, w.prUrl]));
      check(`${tag}: attemptNotes are exactly the two notes of a finished task`, deepEqual(w.attemptNotes, [H.NOTE_ONE, H.NOTE_TWO]), show(w.attemptNotes));
      check(`${tag}: the Beads calls are exactly the six of a finished task`, deepEqual(base.bd, H.DONE_BD_CALLS()), show(base.bd));
      check(`${tag}: the pull-request text (file and value) is exactly the text of a finished task`,
        !!base.gh && base.gh.file === H.DONE_PR_BODY && base.gh.envBody === H.DONE_PR_BODY, show(base.gh && base.gh.file));
      check(`${tag}: the row's keys are exactly ${show(H.DONE_ROW_KEYS)}`, show(keysOf(w)) === show(H.DONE_ROW_KEYS), show(keysOf(w)));
    }

    // ---- answers that are recorded as internal -------------------------------------------------
    for (const [name, title, fn] of INTERNAL_CASES) {
      const tag = `B1 ${title}`;
      // With the function taken off the module's exports, the stand-in is left ready to give
      // a GOOD answer: a runner that kept its own reference from load time would record it.
      H.setStandIn(fn || good);
      H.setExported(!!fn);
      const r = await drive(`b-${name}`);
      H.setExported(true);
      checkValue(tag, r, INTERNAL());
      checkSameAs(tag, r, base);
      if (fn) checkCall(tag, r);
      else check(`${tag}: the stand-in function, no longer exported, was not called`, r.ran && r.calls.length === 0, `${r.calls.length} calls`);
    }

    // ---- answers that are recorded as something else -------------------------------------------
    for (const [name, title, fn, want] of VALUE_CASES) {
      const tag = `B1 ${title}`;
      H.setStandIn(fn);
      const r = await drive(`b-${name}`);
      checkValue(tag, r, want);
      checkSameAs(tag, r, base);
      checkCall(tag, r);
    }

    // ---- a task that pauses on its first container run and succeeds on its second --------------
    {
      const tag = 'B1 the task-container stand-in exits 20 on its first run and succeeds on its second';
      H.setStandIn(good);
      const r = await drive('b-resume', { pauseFirst: true });
      checkValue(tag, r, GOOD_VALUE());
      check(`${tag}: fixture — the stand-in ran twice, the row has pauses 1 and outcome done`,
        r.execRuns === 2 && row(r).pauses === 1 && row(r).outcome === 'done', show([r.execRuns, row(r).pauses, row(r).outcome]));
      checkCall(tag, r);
      check(`${tag}: the one call came after the second run`, r.calls.length === 1 && r.calls[0].execRunsAtCall === 2,
        show(r.calls.map((c) => c.execRunsAtCall)));
    }
  } catch (e) {
    check(`the test harness ran without throwing (${e && e.stack ? String(e.stack).split('\n').slice(0, 3).join(' | ') : e})`, false);
  } finally {
    H.cleanup();
  }
  console.log(`${state.count - state.failed}/${state.count} checks passed`);
  process.exit(state.failed ? 1 : 0);
})();
