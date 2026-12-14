// Held-back test — repo-lh4 (H5a): the pull-request body shows a held-back pass.
// NOT in the repository's branches: the coding agent never sees this file. The expected body is
// buildPrBody of the same input WITHOUT heldBack (which the task requires to stay exactly
// today's), with the one stated line put in directly after the regression line.
'use strict';
const { PASS_LINE, HELD_BACK, makeChecker, show, firstDiff, clone, load, textOf, linesOf, countLines } = require('./lib/common');

const { check, state } = makeChecker();
const { fn: buildPrBody, problem } = load('publish.js', 'buildPrBody');
check(`runner/publish.js exports buildPrBody${problem ? ` (${problem})` : ''}`, problem === '');

const C1 = 'c3'.repeat(20);
const C2 = 'd4'.repeat(20);

const INPUTS = {
  'build line, no acceptance output': {
    issueMarkdown: '# Fixture issue one\n\nSpec text one.', status: { changeSummary: 'Did thing one.', attempts: [{ number: 1 }] },
    verify: { acceptance: 'pass', build: 'pass', regressions: 'pass' },
    outcome: { status: 'done' }, branch: 'task/x-1', runId: 'run-b-1',
  },
  'partial, second attempt, endpoint mode, a spec concern': {
    issueMarkdown: '# Fixture issue two\n\nSpec text two.',
    status: { changeSummary: 'Did thing two.', attempts: [{ number: 1 }, { number: 2 }], specConcerns: ['concern text'] },
    verify: { acceptance: 'pass', regressions: 'fail', acceptanceOutput: 'ACC-OUT-TWO' },
    outcome: { status: 'partial' }, branch: 'task/x-2', runId: 'run-b-2', endpoint: { url: 'http://example.invalid:8080/v1', model: 'model-two' },
  },
  'failed build output shown, regressions absent': {
    issueMarkdown: '# Fixture issue three', status: { attempts: [{ number: 1 }] },
    verify: { acceptance: 'pass', build: 'fail', regressions: 'absent', buildOutput: 'BUILD-OUT-THREE' },
    outcome: { status: 'done' }, branch: 'task/x-3', runId: 'run-b-3',
  },
};

for (const [name, input] of Object.entries(INPUTS)) {
  const base = textOf(buildPrBody, clone(input));
  check(`${name}: the body without heldBack is a string with one "- Regression suite:" line and no held-back text`,
    base !== null && linesOf(base).filter((l) => l.startsWith('- Regression suite:')).length === 1 && countLines(linesOf(base), HELD_BACK) === 0);
  const L = linesOf(base);
  const at = L.findIndex((l) => l.startsWith('- Regression suite:'));
  const want = base === null ? null : [...L.slice(0, at + 1), PASS_LINE, ...L.slice(at + 1)].join('\n');

  for (const [words, hb] of [['{ result: pass }', { result: 'pass' }], ['a pass carrying both commits', { result: 'pass', commit: C1, testedCommit: C2 }]]) {
    const got = textOf(buildPrBody, { ...clone(input), heldBack: hb });
    check(`${name}, ${words}: the body is today's body with the pass line directly after the regression line`,
      got !== null && got === want, firstDiff(got, want));
  }
  for (const [words, hb] of [
    ['result fail with output', { result: 'fail', commit: C1, testedCommit: C2, output: 'HB-FAIL-OUT' }],
    ['result fail without output', { result: 'fail', commit: C1, testedCommit: C2 }],
    ['result error with a reason and output', { result: 'error', reason: 'timeout', commit: C1, testedCommit: C2, output: 'HB-ERR-OUT' }],
    ['result error with a reason only', { result: 'error', reason: 'ref-unreadable' }],
    ['heldBack null', null],
    ['heldBack undefined', undefined],
  ]) {
    const got = textOf(buildPrBody, { ...clone(input), heldBack: hb });
    check(`${name}, ${words}: the body equals the body built without heldBack`, got !== null && got === base, firstDiff(got, base));
  }
  for (const [words, verify] of [['verify null', null], ['verify undefined', undefined]]) {
    const bare = { ...clone(input), verify };
    const a = textOf(buildPrBody, clone(bare));
    const b = textOf(buildPrBody, { ...clone(bare), heldBack: { result: 'pass', commit: C1, testedCommit: C2 } });
    check(`${name}, a pass with ${words}: the body equals the body built without heldBack`, a !== null && a === b, firstDiff(b, a));
  }
}

// ---- purity ------------------------------------------------------------------------------------
{
  const input = { ...clone(INPUTS['partial, second attempt, endpoint mode, a spec concern']), heldBack: { result: 'pass', commit: C1, testedCommit: C2 } };
  const before = JSON.stringify(input);
  const a = textOf(buildPrBody, input);
  const b = textOf(buildPrBody, input);
  check('buildPrBody called twice on the same input returns the same string', a !== null && a === b);
  check(`buildPrBody does not modify its input (${show(Object.keys(input))})`, JSON.stringify(input) === before);
  check('the pass line appears exactly once', a !== null && countLines(linesOf(a), PASS_LINE) === 1 && countLines(linesOf(a), HELD_BACK) === 1);
}

console.log(`${state.count - state.failed}/${state.count} checks passed`);
process.exit(state.failed ? 1 : 0);
