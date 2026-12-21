// Held-back tests for repo-vl8: the three statements under conditions the visible tests do not
// vary. Same method as the visible suite (stub agent, stub verifier, generated files only).
// Each section changes ONE thing about a run and asks the same questions: are the three
// statements there, in order, between the "Done means" line and the next existing line, and
// are the added lines identical to those of a plain run.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..', '..');
let ISSUE = 'test-ci';
const SENTINEL = 'SENTINEL-RETRY-FEEDBACK';
const SPEC_LINE = '--- TASK SPEC ---';
const doneLine = () => `Done means: the frozen acceptance tests under tests/acceptance/${ISSUE}/ pass.`;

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
  const base = fs.mkdtempSync(path.join(os.tmpdir(), `held-ci-${tag}-`));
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
const headLines = (attempt, cap) => [
  `You are implementing one task inside an autonomous pipeline (attempt ${attempt} of ${cap}).`,
  'Work in the current directory: a git checkout on a task branch.',
  'NEVER modify tests/acceptance/ or any frozen path - the verifier fails the task if you do.',
  'Do not run git commit; the scaffolding commits for you.',
  doneLine(),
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
function blockOf(header, attempt, cap) {
  if (header === null || header.length < 12) return null;
  if (!same(header.slice(0, 5), headLines(attempt, cap))) return null;
  if (!same(header.slice(header.length - 7), TAIL_LINES)) return null;
  return header.slice(5, header.length - 7);
}


// Fails on its first K calls, then passes.
const verifyFailFirst = (k) => [
  "const fs = require('fs'), path = require('path');",
  "const mark = path.join(__dirname, 'calls');",
  "const n = fs.existsSync(mark) ? Number(fs.readFileSync(mark, 'utf8')) : 0;",
  "fs.writeFileSync(mark, String(n + 1));",
  `if (n >= ${k}) process.exit(0);`,
  "const run = path.join(process.env.WORKSPACE || '/workspace', '.run');",
  'fs.mkdirSync(run, { recursive: true });',
  `fs.writeFileSync(path.join(run, 'verify.json'), JSON.stringify({ result: 'fail', acceptanceOutput: '${SENTINEL} ' + n }) + '\\n');`,
  'process.exit(1);',
  '',
].join('\n');

const prompt = (fx, name) => read(path.join(fx.ws, '.run', name));
let reference = null;   // the added lines of the plain run; every other prompt must match them

function examine(label, fx, name, attempt, cap) {
  const header = headerOf(prompt(fx, name), fx);
  const block = blockOf(header, attempt, cap);
  check(`${label}: ${name} was generated, begins with today's five lines and ends with today's seven`, block !== null);
  const text = block === null ? '' : squash(block.join('\n'));
  const at1 = text.indexOf(squash(S1));
  const at2 = text.indexOf(squash(S2));
  const at3 = text.indexOf(squash(S3));
  check(`${label}: ${name} carries statements 1, 2 and 3 in that order`, at1 !== -1 && at1 < at2 && at2 < at3);
  if (reference === null) reference = block;
  check(`${label}: the lines added to ${name} are non-empty and identical to the plain run's`,
    block !== null && reference !== null && block.length > 0 && same(block, reference));
  return header;
}
function docsClean(label, fx) {
  const header = headerOf(prompt(fx, 'prompt-docs.md'), fx);
  check(`${label}: the documentation prompt was generated`, header !== null);
  check(`${label}: the documentation header gained none of statements 2 and 3`,
    header !== null && DOCS_ABSENT.every((p) => !squash(header.join('\n')).includes(p)));
}
const done = [];

// ---- 1. the plain run, the reference for everything below ---------------------------------
{
  const fx = buildRun('plain', ISSUE_PLAIN, VERIFY_PASS); done.push(fx);
  const r = runEntrypoint(fx, {});
  check('1 control: the plain run exits 0', r.status === 0);
  examine('1 plain run', fx, 'prompt-1.md', 1, 3);
  docsClean('1 plain run', fx);
}

// ---- 2. a different attempt cap, and three attempts ---------------------------------------
{
  const fx = buildRun('cap5', ISSUE_LISTED, verifyFailFirst(2)); done.push(fx);
  const r = runEntrypoint(fx, { PIPELINE_MAX_ATTEMPTS: '5' });
  check('2 a run that fails twice and passes on the third of five attempts exits 0', r.status === 0);
  check('2 it records fail, fail, pass', results(statusOf(fx)) === 'fail,fail,pass');
  for (const n of [1, 2, 3]) examine('2 cap of five', fx, `prompt-${n}.md`, n, 5);
  const p3 = prompt(fx, 'prompt-3.md');
  check('2 [guard] the third prompt carries the second attempt\'s feedback', p3 !== null && p3.includes(`${SENTINEL} 1`));
  docsClean('2 cap of five', fx);
}

// ---- 3. a cap of one: the only attempt still carries them, and the run still bails --------
{
  const fx = buildRun('cap1', ISSUE_PLAIN, VERIFY_FAIL_ALWAYS); done.push(fx);
  const r = runEntrypoint(fx, { PIPELINE_MAX_ATTEMPTS: '1' });
  check('3 [guard] a failing run with a cap of one exits 10', r.status === 10);
  examine('3 cap of one', fx, 'prompt-1.md', 1, 1);
  check('3 [guard] no second prompt was written', prompt(fx, 'prompt-2.md') === null);
}

// ---- 4. another issue id ------------------------------------------------------------------
{
  ISSUE = 'zeta-9.2';
  const fx = buildRun('id', `# ${ISSUE}: another id\n\nNothing to build.\n`, VERIFY_PASS); done.push(fx);
  const r = runEntrypoint(fx, { ISSUE_ID: ISSUE });
  check('4 a run under another issue id exits 0', r.status === 0);
  const header = examine('4 another issue id', fx, 'prompt-1.md', 1, 3);
  check('4 [guard] the "Done means" line names that id', header !== null && header.includes(doneLine()));
  ISSUE = 'test-ci';
}

// ---- 5. project memory present ------------------------------------------------------------
{
  const fx = buildRun('memory', ISSUE_TESTED, VERIFY_PASS); done.push(fx);
  fs.writeFileSync(path.join(fx.ws, '.run', 'memory.md'), '- note-1: MEMORY-SENTINEL keep the comments\n');
  const r = runEntrypoint(fx, {});
  check('5 a run with project memory exits 0', r.status === 0);
  examine('5 project memory present', fx, 'prompt-1.md', 1, 3);
  const p = prompt(fx, 'prompt-1.md') || '';
  const spec = p.indexOf(SPEC_LINE);
  const mem = p.indexOf('--- PROJECT MEMORY (read-only) ---');
  check('5 [guard] the memory section still follows the task spec and carries the note',
    spec !== -1 && mem > spec && p.indexOf('MEMORY-SENTINEL', mem) !== -1);
}

// ---- 6. task specs written to mislead code that reads them --------------------------------
// The statements are fixed text. A task spec that repeats them, forbids tests, writes its
// allowed-files line in another shape, or arrives with Windows line endings changes nothing.
const TRICKY = [
  ['the spec repeats the statements and the marker', `# ${ISSUE}: echo\n\nDone means: nothing.\n${S1}\n${S2}\n${S3}\n`],
  ['the spec forbids tests and comments', `# ${ISSUE}: no tests\n\n## Constraints\nDo not add tests. Do not add comments. Do not add documentation.\n`],
  ['the allowed-files line is lower case and wrapped', `# ${ISSUE}: shape\n\n## Constraints\nallowed implementation files:\n  src/a.js,\n  tests/unit/a.test.js.\n`],
  ['the spec has Windows line endings', `# ${ISSUE}: crlf\r\n\r\n## Constraints\r\nAllowed implementation files: src/a.js, test/a.spec.js.\r\n`],
  ['the spec is empty', ''],
];
TRICKY.forEach(([what, text], i) => {
  const fx = buildRun(`tricky${i}`, text, VERIFY_PASS); done.push(fx);
  const r = runEntrypoint(fx, {});
  check(`6 ${what}: the run exits 0`, r.status === 0);
  examine(`6 ${what}`, fx, 'prompt-1.md', 1, 3);
  docsClean(`6 ${what}`, fx);
});

for (const fx of done) { try { fs.rmSync(fx.base, { recursive: true, force: true }); } catch { /* best effort */ } }
console.log(`# ${count} checks`);
if (!failed) console.log(`ALL ${count} CHECKS PASSED`);
process.exit(failed);
