// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Re-runnable suite for the code-phase coding instructions (DESIGN.md 4 item 3, change-log
// row `coding-instructions`). The frozen tests/acceptance/repo-vl8/ directory gates that task
// once and is never run again (repo-dhp-note-2), so the behaviour it proved lives on here.
//
// Method, as in the frozen suite: pipeline/entrypoint.sh is driven with a STUB agent and a
// STUB verify.js in a temp PIPELINE_DIR, under an explicit minimal environment, and every
// assertion reads a GENERATED prompt file. Nothing here reads the source of entrypoint.sh, so
// a shell comment satisfies none of these checks. The environment is built from nothing
// because an inherited WORKSPACE or PIPELINE_AGENT_CMD would let the nested run overwrite the
// live task's status file or call a real model.
//
// What this suite adds beyond the frozen one, i.e. the mutations it alone can see:
//   - ADJACENCY: the statements sit immediately after the "Done means" line, with no line of
//     today's header pushed between them. The frozen suite pins the header's first five and
//     last seven lines, which still passes if the statements are appended below the concern
//     instruction instead; this reads the line right after "Done means".
//   - FIXED TEXT against a hostile issue: an issue whose own Constraints name a test file, and
//     one that names none, must produce the SAME lines. An implementation that read the spec
//     to decide what to say is green against any single fixture.
//   - The project-memory block, which the frozen suite leaves untested, must not disturb them.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const ISSUE = 'unit-ci';
const SPEC_LINE = '--- TASK SPEC ---';
const DONE_LINE = `Done means: the frozen acceptance tests under tests/acceptance/${ISSUE}/ pass.`;

let failed = 0;
let count = 0;
function check(name, cond) {
  count += 1;
  console.log(`${cond ? 'ok' : 'FAIL'} - ${name}`);
  if (!cond) failed = 1;
}

// CRLF: the reference host's working copy is CRLF while the container writes LF, so line
// endings are normalised at the point of parsing and nowhere else (CLAUDE.md).
const read = (p) => { try { return fs.readFileSync(p, 'utf8').replace(/\r/g, ''); } catch { return null; } };
// The statements are matched with runs of whitespace collapsed and letter case ignored, which
// is what leaves the implementer free to wrap the lines or to set them as a list.
const squash = (s) => String(s || '').replace(/\s+/g, ' ').toLowerCase();
const slashed = (p) => p.replace(/\\/g, '/');
function shellPath(p) {
  const r = spawnSync('cygpath', ['-u', p], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : p.replace(/\\/g, '/');
}

const S1 = 'Passing those tests is the minimum the verifier checks. It is not the whole job.';
const S2 = 'Give every behaviour this task adds at least one test of your own that exercises it, in the place this project already keeps its tests. If the task spec has an Allowed implementation files list, do this only when a test file is in that list.';
const S3 = 'Do not delete or shorten a comment that was already in a file you edit. You may add to one.';

const ISSUE_PLAIN = `# ${ISSUE}: unit fixture\n\nNothing to build.\n`;
const ISSUE_LISTED = `# ${ISSUE}: unit fixture\n\n## Constraints\nAllowed implementation files: src/a.js, README.md.\n`;
const ISSUE_TESTED = `# ${ISSUE}: unit fixture\n\n## Constraints\nAllowed implementation files: src/a.js, tests/unit/a.test.js.\n`;

const VERIFY_PASS = 'process.exit(0);\n';
// Fails once, leaving the feedback a real verifier would, then passes — so attempt 2 exists.
const VERIFY_FAIL_ONCE = [
  "const fs = require('fs'), path = require('path');",
  "const mark = path.join(__dirname, 'called');",
  'if (fs.existsSync(mark)) process.exit(0);',
  "fs.writeFileSync(mark, '1');",
  "const run = path.join(process.env.WORKSPACE || '/workspace', '.run');",
  'fs.mkdirSync(run, { recursive: true });',
  "fs.writeFileSync(path.join(run, 'verify.json'), JSON.stringify({ result: 'fail', acceptanceOutput: 'UNIT-FEEDBACK' }) + '\\n');",
  'process.exit(1);',
  '',
].join('\n');

function buildRun(tag, issueText, verifyBody, memory) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), `unit-ci-${tag}-`));
  const ws = path.join(base, 'ws');
  const home = path.join(base, 'home');
  const pipe = path.join(base, 'pipe');
  fs.mkdirSync(path.join(ws, '.run'), { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(pipe, { recursive: true });
  // Only the modules entrypoint.sh and status.js actually need: a new pipeline/ dependency
  // would have to be added here too (repo-1cy-note-2).
  for (const f of ['status.js', 'envelope.js']) {
    fs.copyFileSync(path.join(ROOT, 'pipeline', f), path.join(pipe, f));
  }
  fs.writeFileSync(path.join(pipe, 'verify.js'), verifyBody);
  const git = (args) => spawnSync('git', args, { cwd: ws, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home } });
  git(['init', '-q']);
  git(['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'seed']);
  fs.writeFileSync(path.join(ws, '.run', 'issue.md'), issueText);
  if (memory) fs.writeFileSync(path.join(ws, '.run', 'memory.md'), memory);
  const agentStub = path.join(base, 'agent-stub.sh');
  fs.writeFileSync(agentStub, ['#!/bin/sh', 'cat > /dev/null', 'echo stub agent done', ''].join('\n'));
  fs.chmodSync(agentStub, 0o755);
  const run = spawnSync('bash', [path.join(ROOT, 'pipeline', 'entrypoint.sh')], {
    encoding: 'utf8',
    timeout: 120000,
    env: {
      PATH: process.env.PATH,
      // Forward slashes: entrypoint.sh puts these paths inside a JavaScript string when it
      // builds the retry feedback, where a Windows backslash reads as an escape.
      HOME: slashed(home),
      WORKSPACE: slashed(ws),
      PIPELINE_DIR: slashed(pipe),
      ISSUE_ID: ISSUE,
      PIPELINE_AGENT_CMD: `sh ${shellPath(agentStub)}`,
      PIPELINE_MAX_ATTEMPTS: '3',
      CLAUDE_CODE_OAUTH_TOKEN: 'dummy-token-never-used',
    },
  });
  return { base, ws, pipe, run };
}

const prompt = (fx, name) => read(path.join(fx.ws, '.run', name));
// The header of a prompt: its lines before the first task-spec line. Every assertion about the
// statements is confined to it, because the issue text is appended after it and a real run of
// the task that shipped this carries every phrase pinned here in its own spec.
function headerOf(fx, name) {
  const text = prompt(fx, name);
  if (text === null) return null;
  const lines = text.split(slashed(fx.pipe)).join('<PIPE>').split('\n');
  const at = lines.indexOf(SPEC_LINE);
  return at === -1 ? null : lines.slice(0, at);
}

// ---- the runs -----------------------------------------------------------------------------
const PLAIN = buildRun('plain', ISSUE_PLAIN, VERIFY_PASS);
const TESTED = buildRun('tested', ISSUE_TESTED, VERIFY_PASS);
const MEM = buildRun('memory', ISSUE_PLAIN, VERIFY_PASS, '# Project memory\n- something to recall\n');
const RETRY = buildRun('retry', ISSUE_LISTED, VERIFY_FAIL_ONCE);

const code = [
  ['an issue with no allowed-files list', PLAIN, 'prompt-1.md'],
  ['an issue whose list names a test file', TESTED, 'prompt-1.md'],
  ['an issue whose list names no test file', RETRY, 'prompt-1.md'],
  ['a project-memory export present', MEM, 'prompt-1.md'],
  ['the retry attempt', RETRY, 'prompt-2.md'],
];

// ---- S1 presence, order and adjacency -------------------------------------------------------
const added = [];
for (const [label, fx, name] of code) {
  const header = headerOf(fx, name);
  check(`S1 ${label}: the prompt was generated and has a task-spec line`, header !== null);
  const text = header === null ? '' : squash(header.join('\n'));
  const at1 = text.indexOf(squash(S1));
  const at2 = text.indexOf(squash(S2));
  const at3 = text.indexOf(squash(S3));
  check(`S1 ${label}: statement 1 is present`, at1 !== -1);
  check(`S1 ${label}: statement 2 is present`, at2 !== -1);
  check(`S1 ${label}: statement 3 is present`, at3 !== -1);
  check(`S1 ${label}: the statements come in the order 1, 2, 3`, at1 !== -1 && at1 < at2 && at2 < at3);

  // Adjacency: the "Done means" line is followed by the statements, and what follows them is
  // the line that followed "Done means" before. Invisible to a check that only pins the
  // header's first five and last seven lines.
  const doneAt = header === null ? -1 : header.indexOf(DONE_LINE);
  check(`S2 ${label}: the header carries exactly one "Done means" line`,
    doneAt !== -1 && header.indexOf(DONE_LINE, doneAt + 1) === -1);
  const after = doneAt === -1 ? [] : header.slice(doneAt + 1);
  const nextAt = after.indexOf('If you learn something worth keeping for future tasks in this project, record it with:');
  check(`S2 ${label}: today's next line still follows, further down`, nextAt > 0);
  const between = nextAt > 0 ? after.slice(0, nextAt) : [];
  added.push(between);
  const betweenText = squash(between.join('\n'));
  check(`S2 ${label}: all three statements stand between those two lines`,
    betweenText.includes(squash(S1)) && betweenText.includes(squash(S2)) && betweenText.includes(squash(S3)));
  check(`S2 ${label}: nothing but the statements stands between them`,
    between.length > 0 && betweenText.replace(squash(S1), '').replace(squash(S2), '').replace(squash(S3), '').trim() === '');
}

// ---- S3 fixed text: the same lines whatever the spec says, and on every attempt -------------
check('S3 the added lines are non-empty', added.every((b) => b.length > 0));
check('S3 the added lines are identical for every issue text and every attempt',
  added.every((b) => b.length === added[0].length && b.every((l, i) => l === added[0][i])));

// ---- S4 the documentation phase does not gain statements 2 and 3 ----------------------------
for (const [label, fx] of [['passing run', PLAIN], ['retry run', RETRY]]) {
  const header = headerOf(fx, 'prompt-docs.md');
  check(`S4 ${label}: the documentation prompt was generated`, header !== null);
  const text = header === null ? '' : squash(header.join('\n'));
  check(`S4 ${label}: the documentation header does not ask for tests of its own`,
    header !== null && !text.includes(squash(S2)) && !text.includes('at least one test'));
  check(`S4 ${label}: the documentation header says nothing about comments`,
    header !== null && !text.includes(squash(S3)) && !text.includes('comment'));
}

// ---- S5 nothing else about a run changes ----------------------------------------------------
const statusOf = (fx) => { try { return JSON.parse(read(path.join(fx.ws, '.run', 'status.json'))); } catch { return {}; } };
const results = (st) => (Array.isArray(st.attempts) ? st.attempts.map((a) => a.verifierResult).join(',') : '');
check('S5 the passing run exits 0 and records one attempt, pass',
  PLAIN.run.status === 0 && results(statusOf(PLAIN)) === 'pass');
check('S5 the retry run exits 0 and records fail then pass',
  RETRY.run.status === 0 && results(statusOf(RETRY)) === 'fail,pass');
check('S5 [guard] the retry prompt carries the first attempt\'s verifier feedback', (() => {
  const r2 = prompt(RETRY, 'prompt-2.md');
  if (r2 === null) return false;
  const at = r2.indexOf('--- VERIFIER FEEDBACK FROM PREVIOUS ATTEMPT ---');
  return at !== -1 && r2.indexOf('UNIT-FEEDBACK', at) !== -1;
})());
// Other suites tell the phases apart by these two strings; a code-phase header holding either
// would be taken for the documentation or verification phase.
for (const [label, fx, name] of code) {
  const header = headerOf(fx, name);
  const text = header === null ? '' : squash(header.join('\n'));
  check(`S5 ${label}: the code-phase header names neither of the other phases`,
    header !== null && !text.includes('change summary') && !text.includes('verification for task'));
}

for (const fx of [PLAIN, TESTED, MEM, RETRY]) {
  try { fs.rmSync(fx.base, { recursive: true, force: true }); } catch { /* best effort */ }
}
console.log(`# ${count} checks`);
process.exit(failed);
