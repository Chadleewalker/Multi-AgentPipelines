// Frozen acceptance test: the code-phase prompt asks for own tests and for comments to be
// kept (DESIGN.md 4, change-log row `coding-instructions`). Written before implementation, from
// the spec alone; criteria C1-C7 of the approved spec. Plain Node, Docker-free.
//
// Method, as in repo-1cy: entrypoint.sh is driven with a STUB agent and a STUB verify.js in a
// temp PIPELINE_DIR, under an explicit minimal environment, and every assertion reads a
// GENERATED prompt file. Nothing reads the source of entrypoint.sh, so a shell comment there
// satisfies nothing. An inherited WORKSPACE or PIPELINE_AGENT_CMD would let the nested run
// overwrite the live task's status file or call a real model, which is why the environment is
// built from nothing.
//
// Every assertion about the new statements is confined to the prompt's HEADER (the text before
// the first `--- TASK SPEC ---` line), because the issue text is appended after it and in a real
// run of this very task the issue text contains every phrase pinned here.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const ISSUE = 'test-ci';
const SENTINEL = 'SENTINEL-RETRY-FEEDBACK';
const SPEC_LINE = '--- TASK SPEC ---';
const DONE_LINE = `Done means: the frozen acceptance tests under tests/acceptance/${ISSUE}/ pass.`;

let failed = 0;
let count = 0;
function check(name, cond) {
  count += 1;
  console.log(`${cond ? 'ok' : 'FAIL'} - ${name}`);
  if (!cond) failed = 1;
}
const read = (p) => { try { return fs.readFileSync(p, 'utf8').replace(/\r/g, ''); } catch { return null; } };
const squash = (s) => String(s || '').replace(/\s+/g, ' ').toLowerCase();
const slashed = (p) => p.replace(/\\/g, '/');
function shellPath(p) {
  const r = spawnSync('cygpath', ['-u', p], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : p.replace(/\\/g, '/');
}

// The three statements, as the spec fixes them. Matched with runs of whitespace collapsed and
// case ignored, so the implementer is free to wrap the lines and to set them as a list.
const S1 = 'Passing those tests is the minimum the verifier checks. It is not the whole job.';
const S2 = 'Give every behaviour this task adds at least one test of your own that exercises it, in the place this project already keeps its tests. If the task spec has an Allowed implementation files list, do this only when a test file is in that list.';
const S3 = 'Do not delete or shorten a comment that was already in a file you edit. You may add to one.';
// What the documentation-phase header must not gain.
const DOCS_ABSENT = ['at least one test', 'already keeps its tests', 'delete or shorten', 'comment'];

// Three issue texts: no allowed-files list, a list naming NO test file, a list naming one. The
// statements are fixed text, never computed from the issue, so all three must produce the same.
const ISSUE_PLAIN = `# ${ISSUE}: behavioural fixture\n\nNothing to build.\n`;
const ISSUE_LISTED = `# ${ISSUE}: behavioural fixture\n\n## Constraints\nAllowed implementation files: src/a.js, README.md.\n`;
const ISSUE_TESTED = `# ${ISSUE}: behavioural fixture\n\n## Constraints\nAllowed implementation files: src/a.js, tests/unit/a.test.js.\n`;

function buildRun(tag, issueText, verifyBody) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), `accept-ci-${tag}-`));
  const ws = path.join(base, 'ws');
  const home = path.join(base, 'home');
  const pipe = path.join(base, 'pipe');
  fs.mkdirSync(path.join(ws, '.run'), { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(pipe, { recursive: true });
  for (const f of ['status.js', 'envelope.js']) {
    const src = (() => { try { return fs.readFileSync(path.join(ROOT, 'pipeline', f)); } catch { return null; } })();
    if (src !== null) fs.writeFileSync(path.join(pipe, f), src);
  }
  fs.writeFileSync(path.join(pipe, 'verify.js'), verifyBody);
  const git = (args) => spawnSync('git', args, { cwd: ws, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home } });
  git(['init', '-q']);
  git(['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'seed']);
  fs.writeFileSync(path.join(ws, '.run', 'issue.md'), issueText);
  const agentStub = path.join(base, 'agent-stub.sh');
  fs.writeFileSync(agentStub, ['#!/bin/sh', 'cat > /dev/null', 'echo stub agent done', ''].join('\n'));
  fs.chmodSync(agentStub, 0o755);
  return { base, ws, home, pipe, agentStub };
}

function runEntrypoint(fx, extraEnv) {
  return spawnSync('bash', [path.join(ROOT, 'pipeline', 'entrypoint.sh')], {
    encoding: 'utf8',
    timeout: 120000,
    env: {
      PATH: process.env.PATH,
      // Forward slashes: entrypoint.sh places these paths inside a JavaScript string when it
      // builds the retry feedback, where a Windows backslash would be read as an escape.
      HOME: slashed(fx.home),
      WORKSPACE: slashed(fx.ws),
      PIPELINE_DIR: slashed(fx.pipe),
      ISSUE_ID: ISSUE,
      PIPELINE_AGENT_CMD: `sh ${shellPath(fx.agentStub)}`,
      PIPELINE_MAX_ATTEMPTS: '3',
      CLAUDE_CODE_OAUTH_TOKEN: 'dummy-token-never-used',
      ...extraEnv,
    },
  });
}

const VERIFY_PASS = 'process.exit(0);\n';
// Fails on its first call, leaving the feedback a real verifier would, and passes after that.
const VERIFY_FAIL_ONCE = [
  "const fs = require('fs'), path = require('path');",
  "const mark = path.join(__dirname, 'called');",
  'if (fs.existsSync(mark)) process.exit(0);',
  "fs.writeFileSync(mark, '1');",
  "const run = path.join(process.env.WORKSPACE || '/workspace', '.run');",
  'fs.mkdirSync(run, { recursive: true });',
  `fs.writeFileSync(path.join(run, 'verify.json'), JSON.stringify({ result: 'fail', acceptanceOutput: '${SENTINEL}' }) + '\\n');`,
  'process.exit(1);',
  '',
].join('\n');

const VERIFY_FAIL_ALWAYS = VERIFY_FAIL_ONCE.replace("if (fs.existsSync(mark)) process.exit(0);", '');

const statusOf = (fx) => { try { return JSON.parse(read(path.join(fx.ws, '.run', 'status.json'))); } catch { return {}; } };
const results = (st) => (Array.isArray(st.attempts) ? st.attempts.map((a) => a.verifierResult).join(',') : '');

// The header of a prompt: the lines before the first task-spec line, with the fixture's own
// temp folder replaced by a fixed word so that no check can turn on what that path spells.
// Null when there is no task-spec line, so a missing marker fails every check that needs it.
function headerOf(text, fx) {
  if (text === null) return null;
  const lines = text.split(slashed(fx.pipe)).join('<PIPE>').split('\n');
  const at = lines.indexOf(SPEC_LINE);
  return at === -1 ? null : lines.slice(0, at);
}

// The code-phase header as it stands today: five lines, then seven, the last of them empty.
const headLines = (attempt) => [
  `You are implementing one task inside an autonomous pipeline (attempt ${attempt} of 3).`,
  'Work in the current directory: a git checkout on a task branch.',
  'NEVER modify tests/acceptance/ or any frozen path - the verifier fails the task if you do.',
  'Do not run git commit; the scaffolding commits for you.',
  DONE_LINE,
];
const TAIL_LINES = [
  'If you learn something worth keeping for future tasks in this project, record it with:',
  '  node <PIPE>/status.js note "<insight>"',
  'If you believe the frozen spec or its tests are themselves wrong, say so with:',
  '  node <PIPE>/status.js concern "<what is wrong and why>"',
  'A concern is evidence for the human reviewing this run; it cannot change the outcome',
  'of this task, so still do the best work the spec allows.',
  '',
];
const same = (a, b) => a.length === b.length && a.every((l, i) => l === b[i]);
// Splits a code-phase header into today's first five lines, whatever stands between, and
// today's last seven. Null when the header does not begin and end as it does today.
function blockOf(header, attempt) {
  if (header === null || header.length < 12) return null;
  if (!same(header.slice(0, 5), headLines(attempt))) return null;
  if (!same(header.slice(header.length - 7), TAIL_LINES)) return null;
  return header.slice(5, header.length - 7);
}

// ---- the runs ----------------------------------------------------------------------------
const P = buildRun('pass', ISSUE_PLAIN, VERIFY_PASS);
const pRun = runEntrypoint(P, {});
const T = buildRun('tested', ISSUE_TESTED, VERIFY_PASS);
runEntrypoint(T, {});
const R = buildRun('retry', ISSUE_LISTED, VERIFY_FAIL_ONCE);
const rRun = runEntrypoint(R, {});
const B = buildRun('bail', ISSUE_PLAIN, VERIFY_FAIL_ALWAYS);
const bRun = runEntrypoint(B, { PIPELINE_MAX_ATTEMPTS: '2' });

const prompt = (fx, name) => read(path.join(fx.ws, '.run', name));
const code = [
  ['attempt 1, no allowed-files list', headerOf(prompt(P, 'prompt-1.md'), P), 1],
  ['attempt 1, a list naming a test file', headerOf(prompt(T, 'prompt-1.md'), T), 1],
  ['attempt 1, a list naming no test file', headerOf(prompt(R, 'prompt-1.md'), R), 1],
  ['attempt 2 after a failed verification', headerOf(prompt(R, 'prompt-2.md'), R), 2],
];

// ---- C5 [guard]: today's twelve header lines stay, whole, adjacent and in order ----------
// ---- C1, C2, C3: the three statements stand between "Done means" and the next line -------
const blocks = [];
for (const [label, header, attempt] of code) {
  const block = blockOf(header, attempt);
  blocks.push(block);
  check(`C5 [guard] ${label}: the prompt was generated and has a task-spec line`, header !== null);
  check(`C5 [guard] ${label}: the header begins with today's five lines and ends with today's seven`, block !== null);
  const text = block === null ? '' : squash(block.join('\n'));
  const at1 = text.indexOf(squash(S1));
  const at2 = text.indexOf(squash(S2));
  const at3 = text.indexOf(squash(S3));
  check(`C1/C2 ${label}: statement 1 stands between the "Done means" line and the next existing line`, at1 !== -1);
  check(`C1/C2 ${label}: statement 2 stands there too`, at2 !== -1);
  check(`C1/C2 ${label}: statement 3 stands there too`, at3 !== -1);
  check(`C3 ${label}: the three statements come in the order 1, 2, 3`, at1 !== -1 && at1 < at2 && at2 < at3);
}
check('C2 [guard] the second prompt carries the first attempt\'s verifier feedback', (() => {
  const r2 = prompt(R, 'prompt-2.md');
  if (r2 === null) return false;
  const at = r2.indexOf('--- VERIFIER FEEDBACK FROM PREVIOUS ATTEMPT ---');
  return at !== -1 && r2.indexOf(SENTINEL, at) !== -1;
})());
// ---- C4: fixed text. The added lines are the same whatever the task spec says, and on every attempt.
check('C4 the lines added to the header are non-empty and identical in all four prompts',
  blocks.every((b) => b !== null && b.length > 0 && same(b, blocks[0])));

// ---- C6 [guard]: the documentation-phase header does not gain statements 2 and 3 ---------
for (const [label, fx] of [['passing run', P], ['retry run', R]]) {
  const header = headerOf(prompt(fx, 'prompt-docs.md'), fx);
  check(`C6 [guard] ${label}: the documentation prompt was generated`, header !== null);
  for (const phrase of DOCS_ABSENT) {
    check(`C6 [guard] ${label}: the documentation header does not contain "${phrase}"`,
      header !== null && !squash(header.join('\n')).includes(phrase));
  }
}

// ---- C7 [guard]: nothing else about a run changes ----------------------------------------
check('C7 [guard] the passing run exits 0', pRun.status === 0);
check('C7 [guard] the passing run records one attempt, pass', results(statusOf(P)) === 'pass');
check('C7 [guard] the retry run exits 0', rRun.status === 0);
check('C7 [guard] the retry run records fail then pass', results(statusOf(R)) === 'fail,pass');
check('C7 [guard] a run whose verification fails at every attempt still exits 10', bRun.status === 10);
check('C7 [guard] that run records fail, fail and a stuck state',
  results(statusOf(B)) === 'fail,fail' && typeof statusOf(B).stuckState === 'string' && statusOf(B).stuckState.length > 0);
// Existing suites tell the phases apart by these two strings, which belong to the documentation
// and verification prompts. A code-phase header holding either would be taken for another phase.
for (const [label, header] of code) {
  check(`C7 [guard] ${label}: the code-phase header contains neither "change summary" nor "Verification for task"`,
    header !== null && !squash(header.join('\n')).includes('change summary') && !squash(header.join('\n')).includes('verification for task'));
}
// No new dependency: the project's declared dependencies are as they were, none.
check('C7 [guard] pipeline.config.json still declares no dependencies', (() => {
  try { return JSON.stringify(JSON.parse(fs.readFileSync(path.join(ROOT, 'pipeline.config.json'), 'utf8')).dependencies) === '{}'; } catch { return false; }
})());

for (const fx of [P, T, R, B]) { try { fs.rmSync(fx.base, { recursive: true, force: true }); } catch { /* best effort */ } }
console.log(`# ${count} checks`);
process.exit(failed);
