// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Frozen acceptance test — the runner records the comment lines each launched task removed
// (DESIGN.md 4.12 "the run record" and 3.5 "evidence, never a gate", change-log row
// `comments-recorded`).
//
// Every case drives the real runOneTask or runQueue (runner/run.js) through lib/harness.js:
// Beads, the task container, the forge and Docker are stand-ins, and the remote is a throwaway
// bare repository in the system temp folder. runner/comments.js is the REAL module here,
// reached through a pass-through placed in the module cache before run.js loads, which
// records every call and what was true at the time of it.
//
//   A1  a branch that removed two comment lines: the exact value, and the one call
//   A2  a branch that removed none: { count: 0, files: [] }, an own key of the row
//   A3  the module's bounds arrive unchanged: 60 lines, 50 recorded, 200 characters a line
//   A4  it reaches run.json through runQueue
//   A5  every row built at the end carries it, whatever the outcome
//   A6  a comparison that cannot be made is one word, and the task ends as it would have
//   A7  evidence, never a gate: with and without removed comments, everything else agrees
//   A8  rows returned earlier carry no such key, and the module is not called for them
//   A9  schemas/run.schema.json declares the key; every row key is declared; every value
//       produced meets the declared bounds
//
// No criterion in this file is a guard. b-misbehaves.js holds B1, c-guards.js C1 and C2.
'use strict';
const path = require('path');

let H = null;
try { H = require(path.join(__dirname, 'lib', 'harness.js')); } catch (e) {
  console.log(`FAIL - the shared fixture lib/harness.js loads (${e && e.message})`);
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9]) console.log(`FAIL - A${n} not run: the shared fixture did not load`);
  console.log('0/10 checks passed');
  process.exit(1);
}
const { check, state } = H.makeChecker();
const { show, deepEqual, own, keysOf, drive, driveQueue, row, notes, bdArgs, ghTexts } = H;
const KEY = 'commentsRemoved';
const NONE = () => ({ count: 0, files: [] });
const norm = (p) => path.resolve(String(p)).replace(/\\/g, '/').toLowerCase();

const produced = [];   // [tag, case] of every case, for A9
const ranOk = (tag, r) => check(`${tag}: the task finished and a row came back`, r.ran && !!r.row, r.problem);

// The row's value, whole: deep equality with the literal, and exactly the literal's keys.
function checkValue(tag, r, want) {
  const w = row(r);
  check(`${tag}: ${KEY} is an own key of the row`, own(w, KEY), show(keysOf(w)));
  check(`${tag}: ${KEY} deep-equals ${show(want)}`, deepEqual(w[KEY], want), show(w[KEY]));
  check(`${tag}: ${KEY} has exactly the keys ${show(keysOf(want))}`, show(keysOf(w[KEY])) === show(keysOf(want)), show(keysOf(w[KEY])));
}

// The one call: once, one argument, exactly { dir, forkPoint }, made while the workspace
// existed and after the last run of the task-container stand-in.
function checkCall(tag, r, { head }) {
  const c = r.calls[0] || {};
  check(`${tag}: removedComments was called exactly once`, r.calls.length === 1, `${r.calls.length} calls`);
  check(`${tag}: with one argument whose keys are exactly dir and forkPoint`,
    r.calls.length === 1 && c.argCount === 1 && show(c.keys) === show(['dir', 'forkPoint']), `${c.argCount} argument(s), keys ${show(c.keys)}`);
  check(`${tag}: forkPoint is the 40-character commit main pointed at`,
    H.SHA.test(r.mainSha) && c.forkPoint === r.mainSha, show(c.forkPoint));
  check(`${tag}: dir is a folder directly inside the workspace root, and it existed at the time of the call`,
    typeof c.dir === 'string' && c.dirExisted === true && norm(path.dirname(c.dir)) === norm(r.wsRoot), show({ dir: c.dir, existed: c.dirExisted }));
  check(`${tag}: the call came after the task-container stand-in's last run (${r.execRuns} run(s))`,
    r.calls.length === 1 && c.execRunsAtCall === r.execRuns, `${c.execRunsAtCall} run(s) at the time of the call`);
  check(`${tag}: HEAD in dir during the call was ${head}`,
    r.calls.length === 1 && c.headAtCall !== '' && c.headAtCall === (head === 'no commit' ? 'none' : r[head]), show(c.headAtCall));
}

// ---- A3 fixture: 60 removed comment lines over three files (30, 20, 10) -----------------------
const two = (n) => String(n).padStart(2, '0');
const LONG = `// ${'L'.repeat(247)}`;                       // 250 characters
const A_LINES = [LONG, ...Array.from({ length: 29 }, (_, i) => `// removed a ${two(i + 2)}`)];
const B_LINES = Array.from({ length: 20 }, (_, i) => `# removed b ${two(i + 1)}`);
const C_LINES = Array.from({ length: 10 }, (_, i) => `# removed c ${two(i + 1)}`);
const BIG_BASE = {
  'big/a.js': ['const start = 1;', ...A_LINES, 'const end = 2;', ''].join('\n'),
  'big/b.py': ['start = 1', ...B_LINES, 'end = 2', ''].join('\n'),
  'big/c.sh': ['echo start', ...C_LINES, 'echo end', ''].join('\n'),
};
const BIG_AFTER = {
  'work.txt': 'work\n',
  'big/a.js': 'const start = 1;\nconst end = 2;\n',
  'big/b.py': 'start = 1\nend = 2\n',
  'big/c.sh': 'echo start\necho end\n',
};
const BIG_VALUE = {
  count: 60,
  files: [
    { path: 'big/a.js', lines: [`// ${'L'.repeat(197)}`, ...A_LINES.slice(1)] },
    { path: 'big/b.py', lines: B_LINES },
  ],
};

// ---- A9: the declared bounds, written out by hand ---------------------------------------------
const WORDS = ['bad-arguments', 'unknown-commit', 'git-failed', 'internal'];
function meetsBounds(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const keys = show(keysOf(v));
  if (keys === show(['error'])) return WORDS.includes(v.error);
  if (keys !== show(['count', 'files'])) return false;
  if (!Number.isInteger(v.count) || v.count < 0) return false;
  if (!Array.isArray(v.files) || v.files.length > 50) return false;
  return v.files.every((f) => !!f && typeof f === 'object' && !Array.isArray(f)
    && show(keysOf(f)) === show(['lines', 'path']) && typeof f.path === 'string'
    && Array.isArray(f.lines) && f.lines.length >= 1 && f.lines.length <= 50
    && f.lines.every((l) => typeof l === 'string' && Array.from(l).length <= 200));
}

// A schema node's keys, `description` aside.
const nodeKeys = (n) => keysOf(n).filter((k) => k !== 'description');
const isObj = (n) => !!n && typeof n === 'object' && !Array.isArray(n);
const sameSet = (a, b) => Array.isArray(a) && show([...a].sort()) === show([...b].sort());

function checkSchema() {
  const tag = 'A9';
  const text = H.readText(path.join(H.ROOT, 'schemas', 'run.schema.json'));
  const schema = H.readJson(path.join(H.ROOT, 'schemas', 'run.schema.json')) || {};
  const item = (((schema.properties || {}).tasks || {}).items) || {};
  const rowProps = isObj(item.properties) ? item.properties : {};
  const node = isObj(rowProps[KEY]) ? rowProps[KEY] : null;
  check(`${tag} schemas/run.schema.json parses`, text !== null && isObj(H.readJson(path.join(H.ROOT, 'schemas', 'run.schema.json'))));
  check(`${tag} the task row's properties include ${KEY}`, !!node, show(Object.keys(rowProps)));
  check(`${tag} ${KEY} is not in the task row's required list`,
    Array.isArray(item.required) && !item.required.includes(KEY), show(item.required));
  check(`${tag} ${KEY} is written inline: no $ref anywhere under it`, !!node && !JSON.stringify(node).includes('"$ref"'));
  check(`${tag} ${KEY} holds oneOf and nothing else but a description`, !!node && show(nodeKeys(node)) === show(['oneOf']), show(node && nodeKeys(node)));
  const entries = node && Array.isArray(node.oneOf) ? node.oneOf.filter(isObj) : [];
  check(`${tag} ${KEY}.oneOf has exactly two entries`, !!node && Array.isArray(node.oneOf) && node.oneOf.length === 2 && entries.length === 2,
    show(node && node.oneOf && node.oneOf.length));
  const hasProp = (e, k) => isObj(e.properties) && own(e.properties, k);
  const made = entries.filter((e) => hasProp(e, 'count'));
  const failed = entries.filter((e) => hasProp(e, 'error'));
  check(`${tag} exactly one entry declares count and exactly one, a different one, declares error`,
    made.length === 1 && failed.length === 1 && made[0] !== failed[0], `${made.length} with count, ${failed.length} with error`);
  const A = made.length === 1 ? made[0] : {};
  const B = failed.length === 1 ? failed[0] : {};
  const closedObject = (name, e, keys) => {
    check(`${tag} ${name} has type object`, e.type === 'object', show(e.type));
    check(`${tag} ${name} has additionalProperties false`, e.additionalProperties === false, show(e.additionalProperties));
    check(`${tag} ${name} has required exactly ${show(keys)}`, sameSet(e.required, keys), show(e.required));
    check(`${tag} ${name} declares exactly the properties ${show(keys)}`, isObj(e.properties) && sameSet(Object.keys(e.properties), keys), show(e.properties && Object.keys(e.properties)));
    check(`${tag} ${name} holds no other keyword`, show(nodeKeys(e)) === show(['additionalProperties', 'properties', 'required', 'type']), show(nodeKeys(e)));
  };
  closedObject('the count entry', A, ['count', 'files']);
  const ap = isObj(A.properties) ? A.properties : {};
  const count = isObj(ap.count) ? ap.count : {};
  check(`${tag} count is an integer with minimum 0 and no other keyword`,
    count.type === 'integer' && count.minimum === 0 && show(nodeKeys(count)) === show(['minimum', 'type']), show(count));
  const files = isObj(ap.files) ? ap.files : {};
  check(`${tag} files is an array with maxItems 50 and no other keyword but items`,
    files.type === 'array' && files.maxItems === 50 && show(nodeKeys(files)) === show(['items', 'maxItems', 'type']), show(nodeKeys(files)));
  const entry = isObj(files.items) ? files.items : {};
  closedObject('a files item', entry, ['path', 'lines']);
  const ep = isObj(entry.properties) ? entry.properties : {};
  const p = isObj(ep.path) ? ep.path : {};
  check(`${tag} path is a string and holds no other keyword`, p.type === 'string' && show(nodeKeys(p)) === show(['type']), show(p));
  const lines = isObj(ep.lines) ? ep.lines : {};
  check(`${tag} lines is an array with minItems 1 and maxItems 50 and no other keyword but items`,
    lines.type === 'array' && lines.minItems === 1 && lines.maxItems === 50
    && show(nodeKeys(lines)) === show(['items', 'maxItems', 'minItems', 'type']), show(lines));
  const line = isObj(lines.items) ? lines.items : {};
  check(`${tag} each line is a string with maxLength 200 and no other keyword`,
    line.type === 'string' && line.maxLength === 200 && show(nodeKeys(line)) === show(['maxLength', 'type']), show(line));
  closedObject('the error entry', B, ['error']);
  const err = isObj(B.properties) && isObj(B.properties.error) ? B.properties.error : {};
  check(`${tag} error is an enum of exactly the four words ${show(WORDS)}`,
    Array.isArray(err.enum) && err.enum.length === 4 && sameSet(err.enum, WORDS), show(err.enum));
  check(`${tag} error holds no other keyword (a type of string aside)`,
    nodeKeys(err).every((k) => k === 'enum' || k === 'type') && (!own(err, 'type') || err.type === 'string'), show(nodeKeys(err)));

  for (const [name, r] of produced) {
    const extra = r.row ? Object.keys(r.row).filter((k) => !own(rowProps, k)) : ['<no row>'];
    check(`${tag} ${name}: every key of the row is declared on the task row`, extra.length === 0, show(extra));
    if (r.row && own(r.row, KEY)) {
      check(`${tag} ${name}: the ${KEY} value meets the declared bounds`, meetsBounds(r.row[KEY]), show(r.row[KEY]));
    }
  }
  check(`${tag} the cases above produced at least 15 rows carrying ${KEY}`,
    produced.filter(([, r]) => r.row && own(r.row, KEY)).length >= 15, `${produced.filter(([, r]) => r.row && own(r.row, KEY)).length}`);
}

(async () => {
  H.loadRunner('real');
  try {
    // ---- A1 -----------------------------------------------------------------------------------
    const r1 = await drive('a1-removed');
    produced.push(['A1', r1]);
    {
      const tag = 'A1 the commit removes one comment line from src/a.js and one from tools/b.sh';
      ranOk(tag, r1);
      check(`${tag}: the outcome is done`, row(r1).outcome === 'done', show(row(r1).outcome));
      checkValue(tag, r1, H.REMOVED_VALUE());
      checkCall(tag, r1, { head: 'stubHead' });
    }

    // ---- A2 -----------------------------------------------------------------------------------
    {
      const tag = 'A2 the commit only adds a new file';
      const r = await drive('a2-none', { overlay: H.NEW_FILE_ONLY });
      produced.push(['A2', r]);
      ranOk(tag, r);
      check(`${tag}: the outcome is done`, row(r).outcome === 'done', show(row(r).outcome));
      checkValue(tag, r, NONE());
      checkCall(tag, r, { head: 'stubHead' });
    }

    // ---- A3 -----------------------------------------------------------------------------------
    {
      const tag = 'A3 60 removed comment lines over three files (30, 20, 10), one of them 250 characters';
      const r = await drive('a3-bounds', { base: BIG_BASE, overlay: BIG_AFTER });
      produced.push(['A3', r]);
      const v = row(r)[KEY] || {};
      const f = Array.isArray(v.files) ? v.files : [];
      ranOk(tag, r);
      check(`${tag}: count is 60`, v.count === 60, show(v.count));
      check(`${tag}: files has two entries, of 30 and 20 lines`,
        f.length === 2 && Array.isArray(f[0].lines) && f[0].lines.length === 30 && Array.isArray(f[1].lines) && f[1].lines.length === 20,
        show(f.map((x) => [x && x.path, x && x.lines && x.lines.length])));
      check(`${tag}: the 250-character line is recorded as its first 200 characters`,
        f.length > 0 && Array.isArray(f[0].lines) && f[0].lines[0] === `// ${'L'.repeat(197)}`, show(f[0] && f[0].lines && f[0].lines[0]));
      checkValue(tag, r, BIG_VALUE);
    }

    // ---- A4 -----------------------------------------------------------------------------------
    {
      const tag = 'A4 the same fixture through runQueue';
      const r = await driveQueue('a4-queue');
      produced.push(['A4', r]);
      const tasks = r.runJson && Array.isArray(r.runJson.tasks) ? r.runJson.tasks : null;
      check(`${tag}: runQueue resolved with ok exactly true`, r.ran && !!r.res && r.res.ok === true, r.problem || show(r.res && r.res.ok));
      check(`${tag}: run.json exists and parses`, r.runJsonText !== null && !!r.runJson, show(r.runJsonText && r.runJsonText.slice(0, 80)));
      check(`${tag}: run.json has exactly one task row, for the fixture issue`,
        !!tasks && tasks.length === 1 && !!tasks[0] && tasks[0].issueId === H.ISSUE, show(tasks && tasks.map((t) => t && t.issueId)));
      checkValue(tag, r, H.REMOVED_VALUE());
      check(`${tag}: the row's outcome in run.json is done`, row(r).outcome === 'done', show(row(r).outcome));
      checkCall(tag, r, { head: 'stubHead' });
      // "Not in this task": the run report does not change.
      check(`${tag}: report.md was written and contains neither ${KEY} nor a removed line's text`,
        typeof r.reportText === 'string' && r.reportText !== '' && ![KEY, 'removed comment one', 'removed shell comment'].some((s) => r.reportText.includes(s)));
    }

    // ---- A5 -----------------------------------------------------------------------------------
    const stuckStatus = { issueId: H.ISSUE, stuckState: 'bailed',
      attempts: [1, 2, 3].map((n) => ({ number: n, verifierResult: 'fail', timestamp: H.TS })) };
    const every = [
      ['partial', 'partial (verify.json regressions fail)', { verify: { ...H.PASS_VERIFY, regressions: 'fail' } },
        { outcome: 'partial', exitCode: 0, pushed: true }],
      ['stuck', 'stuck (the stand-in exits 10)', { exit: 10, status: stuckStatus },
        { outcome: 'stuck', exitCode: 10, pushed: true }],
      ['tampered', 'tampered (the stand-in exits 11)', { exit: 11 },
        { outcome: 'tampered', exitCode: 11, pushed: true }],
      ['unearned', 'failed: exit 0 with a failing latest attempt', { status: { issueId: H.ISSUE, verifiedCommit: '__HEAD__',
        attempts: [{ number: 1, verifierResult: 'fail', timestamp: H.TS }] } },
      { outcome: 'failed', exitCode: 0, pushed: true }],
      ['held-back', 'failed: a held-back override (held-back ref present, its container exits 1)', { heldBack: true, dockerRunExit: 1 },
        { outcome: 'failed', exitCode: 0, pushed: true }],
      ['scope', 'failed: the final file-scope block (required list allows work.txt and src/a.js only)',
        { scopeRequired: true, allowed: 'work.txt, src/a.js' }, { outcome: 'failed', exitCode: 0, pushed: false }],
      ['killed', 'a container killed at its budget (the stand-in exits 124)', { exit: 124 },
        { outcome: 'failed', exitCode: 'killed', pushed: true }],
      ['paused', 'paused after launch (the stand-in exits 20, the gate gives up)', { exit: 20 },
        { outcome: 'paused', exitCode: 20, pushed: true }],
    ];
    for (const [name, title, opts, want] of every) {
      const tag = `A5 ${title}`;
      const r = await drive(`a5-${name}`, opts);
      produced.push([`A5 ${name}`, r]);
      const w = row(r);
      ranOk(tag, r);
      check(`${tag}: fixture — outcome ${want.outcome}, exitCode ${show(want.exitCode)}, pushed ${want.pushed}`,
        w.outcome === want.outcome && w.exitCode === want.exitCode && w.pushed === want.pushed, show([w.outcome, w.exitCode, w.pushed]));
      if (name === 'held-back') {
        check(`${tag}: fixture — the row's heldBack result is fail`, !!w.heldBack && w.heldBack.result === 'fail', show(w.heldBack));
      }
      if (name === 'scope') {
        check(`${tag}: fixture — the block names tools/b.sh`, !!w.scope && deepEqual(w.scope.disallowedPaths, ['tools/b.sh']), show(w.scope));
      }
      checkValue(tag, r, H.REMOVED_VALUE());
      checkCall(tag, r, { head: 'stubHead' });
    }
    // The same stuck run with no commit at all: the branch is intact and stands at the fork point.
    const intact = await drive('a5-no-commit', { exit: 10, status: stuckStatus, overlay: null, commit: false, verify: null });
    produced.push(['A5 no-commit', intact]);
    {
      const tag = 'A5 a stuck task whose branch has no commit beyond the fork point';
      ranOk(tag, intact);
      check(`${tag}: fixture — outcome stuck, exitCode 10, pushed false`,
        row(intact).outcome === 'stuck' && row(intact).exitCode === 10 && row(intact).pushed === false, show(row(intact).outcome));
      checkValue(tag, intact, NONE());
      checkCall(tag, intact, { head: 'mainSha' });
    }
    {
      const tag = 'A5 a task whose budget ran out before the first launch (wallClockMinutes 0)';
      const r = await drive('a5-no-launch', { wallClockMinutes: 0 });
      produced.push(['A5 no-launch', r]);
      ranOk(tag, r);
      check(`${tag}: fixture — the stand-in never ran, outcome failed, exitCode "killed"`,
        r.ran && r.execRuns === 0 && row(r).outcome === 'failed' && row(r).exitCode === 'killed', show([r.execRuns, row(r).outcome, row(r).exitCode]));
      checkValue(tag, r, NONE());
      checkCall(tag, r, { head: 'mainSha' });
    }

    // ---- A6 -----------------------------------------------------------------------------------
    {
      const tag = 'A6 the stand-in leaves HEAD on a branch with no commit and exits 10';
      const r = await drive('a6-unborn', { exit: 10, status: stuckStatus, overlay: null, commit: false, verify: null, unborn: 'nothing-here' });
      produced.push(['A6', r]);
      const w = row(r);
      ranOk(tag, r);
      check(`${tag}: fixture — HEAD resolved to no commit when the stand-in exited`, r.stubHead === 'none', show(r.stubHead));
      check(`${tag}: the outcome is stuck and exitCode is 10`, w.outcome === 'stuck' && w.exitCode === 10, show([w.outcome, w.exitCode]));
      checkValue(tag, r, { error: 'unknown-commit' });
      checkCall(tag, r, { head: 'no commit' });
      check(`${tag}: attemptNotes equal those of the same stuck run whose branch is intact`,
        r.ran && intact.ran && notes(intact).length > 0 && deepEqual(w.attemptNotes, row(intact).attemptNotes), show(w.attemptNotes));
      check(`${tag}: every Beads call equals that run's, argument for argument`,
        r.ran && intact.ran && intact.bd.length > 0 && deepEqual(r.bd, intact.bd), show(r.bd));
      check(`${tag}: the word unknown-commit is in no Beads argument and no attempt note`,
        r.ran && ![...bdArgs(r), ...notes(r)].some((s) => s.includes('unknown-commit')), show(notes(r)));
    }

    // ---- A7 -----------------------------------------------------------------------------------
    {
      const tag = 'A7';
      // The second run's commit changes the same two files by the same number of lines, but
      // the lines it takes out are code, not comments.
      const r0 = await drive('a7-no-removal', { overlay: H.NO_REMOVAL });
      produced.push(['A7', r0]);
      const a = row(r1);
      const b = row(r0);
      ranOk(`${tag} second run (the commit removes one code line from each of the same two files)`, r0);
      check(`${tag} the first row's count is 2 and the second's is 0`,
        !!a[KEY] && a[KEY].count === 2 && deepEqual(b[KEY], NONE()), show([a[KEY], b[KEY]]));
      for (const [name, r] of [['with removed comments', r1], ['without', r0]]) {
        const w = row(r);
        check(`${tag} ${name}: outcome done, exitCode 0, pushed true, prUrl the forge stand-in's URL`,
          w.outcome === 'done' && w.exitCode === 0 && w.pushed === true && w.prUrl === H.PR_URL, show([w.outcome, w.exitCode, w.pushed, w.prUrl]));
        check(`${tag} ${name}: attemptNotes are exactly the two notes of a finished task`,
          deepEqual(w.attemptNotes, [H.NOTE_ONE, H.NOTE_TWO]), show(w.attemptNotes));
        check(`${tag} ${name}: the Beads calls are exactly the six of a finished task, argument for argument`,
          deepEqual(r.bd, H.DONE_BD_CALLS()), show(r.bd));
        check(`${tag} ${name}: the pull-request text the forge stand-in received (file and value) is exactly the text of a finished task`,
          !!r.gh && r.gh.file === H.DONE_PR_BODY && r.gh.envBody === H.DONE_PR_BODY, show(r.gh && r.gh.file));
        check(`${tag} ${name}: the row's keys are exactly ${show(H.DONE_ROW_KEYS)}`,
          r.ran && show(keysOf(w)) === show(H.DONE_ROW_KEYS), show(keysOf(w)));
        check(`${tag} ${name}: the branch is on the remote at the stand-in's commit`,
          H.SHA.test(r.stubHead) && r.remoteHead === r.stubHead, show([r.stubHead, r.remoteHead]));
        const texts = ['removed comment one', 'removed shell comment'];
        const leak = (list) => texts.filter((t) => list.some((s) => String(s).includes(t)));
        check(`${tag} ${name}: no Beads argument contains a removed line's text`, r.ran && leak(bdArgs(r)).length === 0, show(leak(bdArgs(r))));
        check(`${tag} ${name}: no attempt note contains a removed line's text`, r.ran && leak(notes(r)).length === 0, show(leak(notes(r))));
        check(`${tag} ${name}: no run-log line contains a removed line's text`,
          r.ran && r.lines.length > 0 && leak(r.lines.map((l) => l.message)).length === 0, show(r.lines.filter((l) => texts.some((t) => l.message.includes(t)))));
        check(`${tag} ${name}: nothing the forge stand-in received contains a removed line's text or ${KEY}`,
          !!r.gh && leak(ghTexts(r)).length === 0 && !ghTexts(r).some((s) => s.includes(KEY)), show(leak(ghTexts(r))));
      }
      check(`${tag} the two runs agree on what the forge stand-in received, whole`, !!r1.gh && !!r0.gh && deepEqual(r1.gh, r0.gh), show(r0.gh));
      const rest = (w) => { const c = { ...w }; delete c[KEY]; delete c.verifiedCommit; return c; };
      check(`${tag} the two rows agree on every key but ${KEY} and verifiedCommit (the two commits differ)`,
        r1.ran && r0.ran && deepEqual(rest(a), rest(b)), `${show(rest(a))} against ${show(rest(b))}`);
    }

    // ---- A8 -----------------------------------------------------------------------------------
    const early = [
      ['refused', 'a task the run-level gate refuses', { admit: false }, { outcome: 'paused' }],
      ['blocked', 'a task blocked before launch (scopePolicy required, the issue has no allowed-files list)', { scopeRequired: true }, { outcome: 'failed' }],
      ['config', 'a task whose fork-point pipeline.config.json is not JSON', { badConfig: true }, { outcome: 'failed' }],
      ['workspace', 'a task whose workspace cannot be prepared (the remote does not exist)', { noRemote: true }, { outcome: 'failed' }],
      ['export', 'a task whose issue cannot be exported (Beads answers show with an empty list)', { noIssue: true }, { outcome: 'failed' }],
    ];
    for (const [name, title, opts, want] of early) {
      const tag = `A8 ${title}`;
      const r = await drive(`a8-${name}`, opts);
      produced.push([`A8 ${name}`, r]);
      ranOk(tag, r);
      check(`${tag}: fixture — outcome ${want.outcome}, no exitCode key, the task-container stand-in never ran`,
        r.ran && row(r).outcome === want.outcome && !own(row(r), 'exitCode') && r.execRuns === 0, show([row(r).outcome, row(r).exitCode, r.execRuns]));
      check(`${tag}: the row has no ${KEY} key`, r.ran && !(KEY in row(r)), show(row(r)[KEY]));
      check(`${tag}: removedComments was never called`, r.ran && r.calls.length === 0, `${r.calls.length} calls`);
    }

    // ---- A9 -----------------------------------------------------------------------------------
    checkSchema();
  } catch (e) {
    check(`the test harness ran without throwing (${e && e.stack ? String(e.stack).split('\n').slice(0, 3).join(' | ') : e})`, false);
  } finally {
    H.cleanup();
  }
  console.log(`${state.count - state.failed}/${state.count} checks passed`);
  process.exit(state.failed ? 1 : 0);
})();
