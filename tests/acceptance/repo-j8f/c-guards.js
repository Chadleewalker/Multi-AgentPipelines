// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Frozen acceptance test — the runner records the comment lines each launched task removed.
// GUARD and documentation checks (DESIGN.md 4.12 and 3.5, change-log row `comments-recorded`).
//
//   C1 [guard]  what other frozen tests hold on the text of runner/run.js still holds; the
//               schema's root and task row stay closed; and the run report reads the same
//               whether or not a row carries `commentsRemoved`. Green before the task on
//               purpose: it pins what the task must leave alone.
//   C2          README.md names `commentsRemoved`; docs/STATUS.md names it and names
//               `repo-6c0/b-guards.js`, the older frozen check this task makes false.
//
// Nothing here starts a process or touches git: it reads four files and calls renderReport.
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..', '..');
let failed = 0;
let count = 0;
function check(name, cond, detail) {
  count += 1;
  console.log(`${cond ? 'PASS' : 'FAIL'} - ${name}`);
  if (!cond) {
    failed += 1;
    if (detail !== undefined) console.log(`  # ${String(detail).slice(0, 600)}`);
  }
}
const read = (rel) => { try { return fs.readFileSync(path.join(ROOT, ...rel.split('/')), 'utf8'); } catch { return ''; } };
const show = (v) => { try { return JSON.stringify(v); } catch { return String(v); } };

// ---- C1 -------------------------------------------------------------------------------------
function c1() {
  const tag = 'C1 [guard]';
  const src = read('runner/run.js');
  check(`${tag} runner/run.js is readable`, src !== '');
  // Lines that are not comments, with the line ending of a CRLF checkout taken off.
  const lines = src.split('\n').map((l) => l.replace(/\r$/, '')).filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l));
  const code = lines.join('\n');
  check(`${tag} one line of runner/run.js is exactly \`pauses,\` (leading spaces aside)`, lines.some((l) => /^\s*pauses,$/.test(l)));
  check(`${tag} one line of runner/run.js has both \`task finished: exit \` and \`->\``,
    lines.some((l) => l.includes('task finished: exit ') && l.includes('->')));
  for (const s of ['fileMemoryNotes', 'queueSummary', 'shouldFileMemory', 'exitCode !== 20', 'rate limit hit (pause ',
    'wall-clock budget exhausted', 'issue stays in_progress', 'active total', 'starting task', 'cfg.concurrency']) {
    check(`${tag} runner/run.js carries \`${s}\` on a line that is not a comment`, lines.some((l) => l.includes(s)));
  }
  const gates = [];
  for (let at = code.indexOf('createPauseGate('); at !== -1; at = code.indexOf('createPauseGate(', at + 1)) gates.push(at);
  const mainAt = code.indexOf('async function main(');
  check(`${tag} \`createPauseGate(\` appears exactly once in runner/run.js`, gates.length === 1, `${gates.length} times`);
  check(`${tag} and it appears after \`async function main(\``, gates.length === 1 && mainAt !== -1 && gates[0] > mainAt);

  let schema = null;
  try { schema = JSON.parse(read('schemas/run.schema.json')); } catch { schema = null; }
  const item = schema && schema.properties && schema.properties.tasks ? schema.properties.tasks.items : null;
  check(`${tag} the root of schemas/run.schema.json has additionalProperties false`, !!schema && schema.additionalProperties === false);
  check(`${tag} the task row has additionalProperties false`, !!item && item.additionalProperties === false);

  // The run report: the same text with and without the key.
  let renderReport = null;
  try { renderReport = require(path.join(ROOT, 'runner', 'report.js')).renderReport; } catch { renderReport = null; }
  check(`${tag} runner/report.js exports a function renderReport`, typeof renderReport === 'function');
  const REMOVED = ['// removed comment one', '# removed shell comment'];
  const values = {
    'a count of 2 and its lines': { count: 2, files: [{ path: 'src/a.js', lines: [REMOVED[0]] }, { path: 'tools/b.sh', lines: [REMOVED[1]] }] },
    '{ error: "internal" }': { error: 'internal' },
    '{ count: 0, files: [] }': { count: 0, files: [] },
  };
  const manifest = (value) => {
    const extra = value === undefined ? {} : { commentsRemoved: value };
    return {
      runId: 'run-fixture',
      startedAt: '2026-11-03T00:00:00.000Z',
      finishedAt: '2026-11-03T01:00:00.000Z',
      targetRepo: 'https://example.invalid/fixture.git',
      concurrency: 1,
      tasks: [
        { issueId: 'app-1', title: 'a finished task', outcome: 'done', exitCode: 0, branch: 'task/app-1', pushed: true,
          prUrl: 'https://example.invalid/pr/1', attempts: 1, pauses: 0, activeSeconds: 60, diffLines: 3, ...extra,
          verification: { acceptance: 'pass', regressions: 'absent' }, attemptNotes: ['run run-fixture: outcome done'] },
        { issueId: 'app-2', title: 'a stuck task', outcome: 'stuck', exitCode: 10, branch: 'task/app-2', pushed: true,
          prUrl: null, attempts: 3, pauses: 0, activeSeconds: 90, diffLines: 7, ...extra,
          stuckState: 'bailed', attemptNotes: ['run run-fixture: outcome stuck'] },
      ],
    };
  };
  const render = (value) => { try { return String(renderReport(manifest(value))); } catch (e) { return `threw: ${e && e.message}`; } };
  const plain = typeof renderReport === 'function' ? render(undefined) : '';
  check(`${tag} renderReport renders a manifest whose rows have no commentsRemoved, naming both tasks`,
    plain.includes('app-1') && plain.includes('app-2') && !plain.startsWith('threw:'), plain.slice(0, 200));
  for (const [name, value] of Object.entries(values)) {
    const text = typeof renderReport === 'function' ? render(value) : '<no renderReport>';
    check(`${tag} renderReport returns identical text when the rows carry ${name}`, plain !== '' && text === plain,
      text.split('\n').filter((l, i) => l !== plain.split('\n')[i]).slice(0, 3).join(' | '));
    check(`${tag} and that text contains neither commentsRemoved nor a removed line's text`,
      plain !== '' && !['commentsRemoved', ...REMOVED].some((s) => text.includes(s)));
  }
}

// ---- C2 -------------------------------------------------------------------------------------
function c2() {
  check('C2 README.md contains commentsRemoved', read('README.md').includes('commentsRemoved'));
  const status = read('docs/STATUS.md');
  check('C2 docs/STATUS.md contains commentsRemoved', status.includes('commentsRemoved'));
  check('C2 docs/STATUS.md contains repo-6c0/b-guards.js', status.includes('repo-6c0/b-guards.js'));
}

try {
  c1();
  c2();
} catch (e) {
  check(`the test ran without throwing (${e && e.stack ? String(e.stack).split('\n').slice(0, 3).join(' | ') : e})`, false);
}
console.log(`${count - failed}/${count} checks passed`);
process.exit(failed ? 1 : 0);
