#!/usr/bin/env node
// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Frozen acceptance test — GUARDS for the endpoint-mode run record and PR body (DESIGN.md
// §4.12, the `modelEndpoint` paragraph; planning draft decision 8, task C2).
//
// Criteria served: C2 [guard] and C4 [guard]. Both are GREEN at the fork point on purpose:
// they pin what a run with NO `modelEndpoint` key records and publishes today, so the task
// cannot change default mode while adding endpoint mode.
//
//   C2  a default-mode manifest row (from the REAL runner/run.js runOneTask) and a default-
//       mode report (runner/report.js renderReport over a fixed manifest) equal literals.
//   C4  a default-mode PR body equals the current text — both the body the forge command
//       receives at the end of a real runOneTask, and buildPrBody called directly the way it
//       is called today — and does not carry the alternate-endpoint sentence. Default mode
//       has no endpoint, so an address-shaped string in container text is left alone.
//
// runOneTask is driven through its existing seams, the way tests/unit/done-earned.test.js
// does: Beads through PIPELINE_BD_CMD (a .js stub preloaded via NODE_OPTIONS), the container
// through PIPELINE_EXEC_STUB (a bash script — the runner launches it through bash), the
// review request through PIPELINE_GH_CMD (a .js recorder), `docker image inspect` through
// PIPELINE_DOCKER_CMD, against a throwaway local bare remote. No Docker, gh, glab, bd, model
// or network is touched. Everything is inlined; nothing but the code under test is imported.
//
// Expected values are literals. The ONE field normalised before the row comparison is
// `verifiedCommit` (a fresh commit sha every run): it is checked to be the pushed branch
// head and then replaced with the placeholder '<sha>'. Everything else is fixed by the
// fixture — the run id ('run-fixture') and the timestamps are the harness's own, the stub
// container reports no duration (activeSeconds 0) and commits one one-line file (diffLines).
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

// An inherited RUN_DIR or GIT_* would redirect the stub container's writes or git itself
// into whatever outer task is running this test.
for (const k of Object.keys(process.env)) {
  if (/^GIT_/i.test(k) || /^RUN_DIR$/i.test(k) || /^PIPELINE_/i.test(k)) delete process.env[k];
}

const ROOT = path.resolve(__dirname, '..', '..', '..');
const SENTENCE = 'This work came through an alternate model endpoint.';
const IMAGE = 'fixture-image:local';
const IMAGE_ID = `sha256:${'0123456789abcdef'.repeat(4)}`;
const TS = '2026-11-03T00:00:00.000Z';
const DRIVE_TIMEOUT_MS = 180000;
let failed = 0;
let count = 0;
function check(label, ok) {
  count += 1;
  if (ok) console.log(`ok - ${label}`);
  else { failed += 1; console.log(`FAIL - ${label}`); }
}
const show = (v) => JSON.stringify(v);
const fwd = (p) => p.split(path.sep).join('/');
const q = (s) => `"${s}"`;
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
// Where two strings first differ — so a red guard says what moved, not just that it did.
function firstDiff(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return `types ${typeof a}/${typeof b}`;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  if (i === a.length && i === b.length) return 'identical';
  return `at ${i}: got ${show(a.slice(i, i + 60))} want ${show(b.slice(i, i + 60))}`;
}
// Key-order-independent deep equality over JSON values.
function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b).sort();
  if (ka.length !== kb.length || ka.some((k, i) => k !== kb[i])) return false;
  return ka.every((k) => deepEqual(a[k], b[k]));
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'accept-yf0-guard-'));
const wsRoot = path.join(tmp, 'workspaces');

// ---- seams --------------------------------------------------------------------------------
// The bd stub reaches every node child through NODE_OPTIONS, so it stands aside unless this
// process really is a bd call (a bd subcommand, never a .js script, in argv[1]).
const bdStub = path.join(tmp, 'bd-stub.js');
fs.writeFileSync(bdStub, [
  "'use strict';",
  '(function () {',
  "  if (/\\.js$/i.test(String(process.argv[1] || ''))) return;",
  "  const sfs = require('fs');",
  "  const a = process.argv.slice(1).map((s) => String(s).replace(/\\\\/g, '/').split('/').pop());",
  "  if (a.includes('show')) {",
  '    sfs.writeSync(1, JSON.stringify([{ id: "app-888", title: "invented fixture task",',
  '      description: "Fixture description.", acceptance_criteria: "1. Fixture criterion.", design: "DESIGN.md 4.12" }]));',
  "  } else { sfs.writeSync(1, '[]'); }",
  '  process.exit(0);',
  '})();',
  '',
].join('\n'));

// The forge recorder: copies what the runner handed it — the body FILE and the body passed
// BY VALUE — and prints a URL the way gh does.
const ghStub = path.join(tmp, 'gh-recorder.js');
fs.writeFileSync(ghStub, [
  "'use strict';",
  "const fs = require('fs');",
  'const e = process.env;',
  'let file = null;',
  "try { file = e.PR_BODY_FILE ? fs.readFileSync(e.PR_BODY_FILE, 'utf8') : null; } catch (err) { file = null; }",
  'fs.writeFileSync(e.GH_RECORD, JSON.stringify({ file, envBody: e.PR_BODY === undefined ? null : e.PR_BODY,',
  '  cli: e.PR_CLI || null, title: e.PR_TITLE || null, branch: e.PR_BRANCH || null }));',
  "process.stdout.write('https://example.invalid/pr/1\\n');",
  'process.exit(0);',
  '',
].join('\n'));

const dockerStub = path.join(tmp, 'docker-stub.js');
fs.writeFileSync(dockerStub, `'use strict';process.stdout.write(${JSON.stringify(IMAGE_ID)} + '\\n');process.exit(0);\n`);

// The stub container: commits one file, writes status.json (its __HEAD__ placeholder becomes
// the branch head) and verify.json, and exits STUB_EXIT.
const execStub = path.join(tmp, 'exec-stub.sh');
fs.writeFileSync(execStub, [
  'mkdir -p "$RUN_DIR"',
  'echo work > work.txt',
  'git add work.txt',
  'git -c user.email=t@example.invalid -c user.name=t commit -q -m work',
  'HEAD_SHA=$(git rev-parse HEAD)',
  'sed -e "s/__HEAD__/$HEAD_SHA/g" "$STUB_STATUS_SRC" > "$RUN_DIR/status.json"',
  'cp "$STUB_VERIFY_SRC" "$RUN_DIR/verify.json"',
  'exit "$STUB_EXIT"',
  '',
].join('\n'));

let runmod = null;
let publishmod = null;
let reportmod = null;
try { runmod = require(path.join(ROOT, 'runner', 'run.js')); } catch (e) { check(`runner/run.js loads (${e && e.message})`, false); }
try { publishmod = require(path.join(ROOT, 'runner', 'publish.js')); } catch (e) { check(`runner/publish.js loads (${e && e.message})`, false); }
try { reportmod = require(path.join(ROOT, 'runner', 'report.js')); } catch (e) { check(`runner/report.js loads (${e && e.message})`, false); }

async function drive(name, { status, verify, exit = 0, modelEndpoint, forge }) {
  const dir = path.join(tmp, name);
  const remote = path.join(dir, 'remote.git');
  const seed = path.join(dir, 'seed');
  fs.mkdirSync(seed, { recursive: true });
  const g = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 60000 });
  spawnSync('git', ['init', '-q', '--bare', '-b', 'main', remote], { encoding: 'utf8', timeout: 60000 });
  g(seed, ['init', '-q', '-b', 'main', seed]);
  fs.writeFileSync(path.join(seed, 'README.md'), 'seed\n');
  fs.writeFileSync(path.join(seed, 'pipeline.config.json'), JSON.stringify({
    verifyCommand: 'sh tools/run-acceptance.sh', defaultBranch: 'main', frozenPaths: [], dependencies: {},
  }, null, 2));
  g(seed, ['add', '-A']);
  g(seed, ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-q', '-m', 'seed']);
  g(seed, ['remote', 'add', 'origin', remote]);
  g(seed, ['push', '-q', 'origin', 'main']);

  const statusSrc = path.join(dir, 'status-src.json');
  fs.writeFileSync(statusSrc, JSON.stringify(status) + '\n');
  const verifySrc = path.join(dir, 'verify-src.json');
  fs.writeFileSync(verifySrc, JSON.stringify(verify) + '\n');
  const ghRecord = path.join(dir, 'gh-record.json');

  const env = {
    PIPELINE_BD_CMD: process.execPath,
    NODE_OPTIONS: `--require "${fwd(bdStub)}"`,
    PIPELINE_EXEC_STUB: execStub,
    PIPELINE_GH_CMD: `${q(process.execPath)} ${q(fwd(ghStub))}`,
    PIPELINE_DOCKER_CMD: `${q(process.execPath)} ${q(fwd(dockerStub))}`,
    GH_RECORD: fwd(ghRecord),
    STUB_STATUS_SRC: fwd(statusSrc),
    STUB_VERIFY_SRC: fwd(verifySrc),
    STUB_EXIT: String(exit),
    PIPELINE_WORKSPACE_ROOT: wsRoot,
  };
  const saved = {};
  for (const k of Object.keys(env)) { saved[k] = process.env[k]; process.env[k] = env[k]; }

  const lines = [];
  const log = {
    info(t, m) { lines.push(`INFO ${m}`); }, error(t, m) { lines.push(`ERROR ${m}`); },
    runId: 'run-fixture', trace: (id) => `run-fixture/${id}`, taskDir: () => dir, dir,
  };
  const cfg = {
    targetRepoPath: seed, targetRepoRemote: remote, image: IMAGE,
    wallClockMinutes: 60, maxAttempts: 3, probeIntervalMinutes: 15, maxPauseCycles: 96, concurrency: 1,
    ...(forge ? { forge } : {}),
    ...(modelEndpoint ? { modelEndpoint } : {}),
  };
  const gate = { waits: 0, cycles: 0, exhausted: false, admit: async () => true,
    reportLimit: async () => ({ resumed: false, exhausted: true }) };
  let row = null;
  let threw = null;
  let timer = null;
  try {
    row = await Promise.race([
      runmod.runOneTask(cfg, { id: 'app-888', title: 'invented fixture task', priority: 1 }, log, 'tok', gate),
      new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error(`runOneTask did not finish in ${DRIVE_TIMEOUT_MS} ms`)), DRIVE_TIMEOUT_MS); }),
    ]);
  } catch (e) { threw = String(e && e.message); }
  if (timer) clearTimeout(timer);
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }

  let pushedHead = '';
  if (row && row.branch) {
    const r = spawnSync('git', ['--git-dir', remote, 'rev-parse', `refs/heads/${row.branch}`], { encoding: 'utf8', timeout: 60000 });
    if (r.status === 0) pushedHead = r.stdout.trim();
  }
  if (process.env.DEBUG_DRIVE) console.log(`--- ${name}\n${lines.join('\n')}\n${show(row)}`);
  return { name, row, lines, threw, pushedHead, rec: readJson(ghRecord) };
}

// ---- fixtures -----------------------------------------------------------------------------
// The same address-shaped text the endpoint-mode test plants. Default mode has no endpoint,
// so all of it must reach the review request untouched.
const SUMMARY = 'Summary alpha: bridge at http://192.168.50.10:8080/v1 answered; dial 192.168.50.10:8080 worked; ping 192.168.50.10 fine. Summary omega.';
const OUTPUT = 'Output alpha: GET http://192.168.50.10:8080/v1 gave 200; socket 192.168.50.10:8080 open; host 192.168.50.10 up. Output omega.';
const CONCERN = 'Concern alpha: the spec names http://192.168.50.10:8080/v1 and 192.168.50.10:8080 and 192.168.50.10 here. Concern omega.';

const STATUS = {
  issueId: 'app-888', model: 'claude-opus-5', changeSummary: SUMMARY, specConcerns: [CONCERN],
  finalVerification: 'ran', verifiedCommit: '__HEAD__',
  attempts: [{ number: 1, verifierResult: 'pass', timestamp: TS }],
};
const VERIFY = { issueId: 'app-888', timestamp: TS, acceptance: 'pass', regressions: 'absent', build: 'absent', acceptanceOutput: OUTPUT };

// C2: the default-mode manifest row, as a literal. `verifiedCommit` is the one normalised field.
const EXPECTED_ROW = {
  issueId: 'app-888',
  title: 'invented fixture task',
  outcome: 'done',
  exitCode: 0,
  branch: 'task/app-888',
  pushed: true,
  prUrl: 'https://example.invalid/pr/1',
  attempts: 1,
  pauses: 0,
  activeSeconds: 0,
  diffLines: 1,
  changeSummary: SUMMARY,
  model: 'claude-opus-5',
  verifiedCommit: '<sha>',
  imageId: IMAGE_ID,
  verification: { acceptance: 'pass', regressions: 'absent', evidence: OUTPUT },
  specConcerns: [CONCERN],
  attemptNotes: [
    'run run-fixture: outcome done\n  attempt 1: pass at 2026-11-03T00:00:00.000Z\n  SPEC CONCERNS RAISED: 1 — see the run report\n  memory in: 0',
    'PR: https://example.invalid/pr/1',
  ],
};

// C4: the body the forge command receives at the end of a default-mode run, as a literal.
const EXPECTED_RUN_BODY = [
  '## Spec',
  '',
  '# app-888: invented fixture task',
  '',
  'Fixture description.',
  '',
  '## Acceptance criteria',
  '1. Fixture criterion.',
  '',
  '## Design reference',
  'DESIGN.md 4.12',
  '',
  '## ⚠ Spec concern (1)',
  '',
  'The agent believes the frozen spec or its tests are wrong. This did **not** affect the outcome — a concern is evidence and never a gate (DESIGN.md §3.7). Changing a spec is legal in a planning session and nowhere else.',
  '',
  `> ${CONCERN}`,
  '',
  '## Change summary',
  '',
  SUMMARY,
  '',
  '## Verification evidence',
  '',
  '- Acceptance tests: **pass**',
  '- Regression suite: **absent**',
  '',
  '<details><summary>Acceptance output</summary>',
  '',
  '```',
  OUTPUT,
  '```',
  '',
  '</details>',
  '',
  '_Pipeline run `run-fixture` · branch `task/app-888` · generated, do not edit._',
].join('\n');

// C4: buildPrBody called directly, the way it is called today, for a fixed fixture.
const BODY_FIXTURE = {
  issueMarkdown: '# app-7: fixed fixture\n\nDo the thing.\n\n## Acceptance criteria\n1. It is done.\n',
  status: {
    changeSummary: 'Changed two files.\nSee 192.168.50.10 in the notes.',
    model: 'claude-opus-5',
    specConcerns: ['First concern.\nSecond line.', 'Another concern.'],
    attempts: [{ number: 1, verifierResult: 'fail', timestamp: TS }, { number: 2, verifierResult: 'pass', timestamp: TS }],
  },
  verify: { acceptance: 'pass', build: 'pass', regressions: 'fail', acceptanceOutput: 'ok - one\nok - two\n' },
  outcome: { status: 'partial', beads: 'closed' },
  branch: 'task/app-7',
  runId: 'run-fixed-1',
};
const EXPECTED_DIRECT_BODY = [
  '## Spec',
  '',
  '# app-7: fixed fixture',
  '',
  'Do the thing.',
  '',
  '## Acceptance criteria',
  '1. It is done.',
  '',
  '## ⚠ Spec concerns (2)',
  '',
  'The agent believes the frozen spec or its tests are wrong. This did **not** affect the outcome — a concern is evidence and never a gate (DESIGN.md §3.7). Changing a spec is legal in a planning session and nowhere else.',
  '',
  '> First concern.',
  '> Second line.',
  '',
  '> Another concern.',
  '',
  '## Change summary',
  '',
  'Changed two files.',
  'See 192.168.50.10 in the notes.',
  '',
  '## Verification evidence',
  '',
  '- Acceptance tests: **pass**',
  '- Build: **pass**',
  '- Regression suite: **fail**',
  '',
  '<details><summary>Acceptance output</summary>',
  '',
  '```',
  'ok - one',
  'ok - two',
  '```',
  '',
  '</details>',
  '',
  '> **PARTIAL — needs scrutiny.** Acceptance tests passed but the project\'s regression suite failed. Acceptance is the gate (DESIGN.md §4.4), so this task is complete by contract, but the regressions above should be reviewed before merging.',
  '',
  '_Verified on attempt 2 of 3._',
  '',
  '_Pipeline run `run-fixed-1` · branch `task/app-7` · generated, do not edit._',
].join('\n');
// The same call with nothing but the required shape: the fallbacks are current text too.
const EXPECTED_BARE_BODY = [
  '## Spec',
  '',
  '(issue spec unavailable)',
  '',
  '## Change summary',
  '',
  '(no change summary produced)',
  '',
  '## Verification evidence',
  '',
  '- (no verifier evidence collected)',
  '',
  '_Pipeline run `run-fixed-2` · branch `task/app-8` · generated, do not edit._',
].join('\n');

// C2: a fixed two-task manifest (one done with a model, one stuck) and its report.
const REPORT_MANIFEST = {
  runId: 'run-fixed-1',
  startedAt: '2026-11-03T00:00:00.000Z',
  finishedAt: '2026-11-03T01:00:00.000Z',
  targetRepo: 'fixture/target',
  tasks: [
    {
      issueId: 'app-2', title: 'the stuck one', outcome: 'stuck', exitCode: 10, branch: 'task/app-2',
      pushed: true, prUrl: null, attempts: 3, pauses: 1, activeSeconds: 900, diffLines: 12,
      verification: { acceptance: 'fail', regressions: 'absent', evidence: 'FAIL - a check\n' },
      stuckState: 'Tried three approaches; the parser rejects the fixture.',
      attemptNotes: ['run run-fixed-1: outcome stuck\n  attempt 1: fail at 2026-11-03T00:10:00.000Z'],
    },
    {
      issueId: 'app-1', title: 'the done one', outcome: 'done', exitCode: 0, branch: 'task/app-1',
      pushed: true, prUrl: 'https://example.invalid/pr/1', attempts: 1, pauses: 0, activeSeconds: 61,
      diffLines: 40, changeSummary: 'Added the thing.', model: 'claude-opus-5',
      verification: { acceptance: 'pass', regressions: 'pass' },
      attemptNotes: ['run run-fixed-1: outcome done'],
    },
  ],
};
const EXPECTED_REPORT = [
  '# Run report — run-fixed-1',
  '',
  'Started 2026-11-03T00:00:00.000Z · finished 2026-11-03T01:00:00.000Z',
  'Target: `fixture/target`',
  '',
  '**2 task(s)**: 1 done · 1 stuck',
  '',
  'Ordered by how much scrutiny each item needs.',
  '',
  '## app-2 — STUCK — bailed after 3 attempts',
  '',
  '**the stuck one**',
  '',
  '- Branch: `task/app-2`',
  '- PR: none — review the branch directly',
  '- Attempts: 3',
  '- Rate-limit pauses: 1',
  '- Active time: 900s',
  '- Diff: 12 lines',
  '',
  '**What changed**',
  '',
  '_(no change summary produced)_',
  '',
  '**Verification evidence**',
  '',
  '- Acceptance: **fail**',
  '- Regressions: **absent**',
  '',
  '```',
  'FAIL - a check',
  '```',
  '',
  '**Stuck state**',
  '',
  'Tried three approaches; the parser rejects the fixture.',
  '',
  '**Attempt notes**',
  '',
  '```',
  'run run-fixed-1: outcome stuck',
  '  attempt 1: fail at 2026-11-03T00:10:00.000Z',
  '```',
  '',
  '## app-1 — DONE',
  '',
  '**the done one**',
  '',
  '- Branch: `task/app-1`',
  '- PR: https://example.invalid/pr/1',
  '- Attempts: 1',
  '- Active time: 61s',
  '- Diff: 40 lines',
  '- Model: claude-opus-5',
  '',
  '**What changed**',
  '',
  'Added the thing.',
  '',
  '**Verification evidence**',
  '',
  '- Acceptance: **pass**',
  '- Regressions: **pass**',
  '',
  '**Attempt notes**',
  '',
  '```',
  'run run-fixed-1: outcome done',
  '```',
  '',
  '---',
  '',
  '_Generated from the run manifest and git. Regenerating produces an identical file; never edit by hand._',
  '',
].join('\n');

(async () => {
  try {
    // ==== C2: the default-mode report, character for character ===========================
    let report = null;
    try { report = reportmod.renderReport(REPORT_MANIFEST); } catch (e) { report = `THREW ${e && e.message}`; }
    check(`C2: renderReport of a fixed default-mode manifest equals the literal report (${firstDiff(report, EXPECTED_REPORT)})`,
      report === EXPECTED_REPORT);
    check('C2: the default-mode report has no "Mode:" line', typeof report === 'string' && !/^- Mode:/m.test(report));

    // ==== C4: buildPrBody, called the way it is called today =============================
    let direct = null;
    try { direct = publishmod.buildPrBody(BODY_FIXTURE); } catch (e) { direct = `THREW ${e && e.message}`; }
    check(`C4: buildPrBody for a fixed fixture equals the literal body (${firstDiff(direct, EXPECTED_DIRECT_BODY)})`,
      direct === EXPECTED_DIRECT_BODY);
    check('C4: that body does not contain the alternate-endpoint sentence', typeof direct === 'string' && !direct.includes(SENTENCE));
    let bare = null;
    try {
      bare = publishmod.buildPrBody({ issueMarkdown: '', status: null, verify: null, outcome: { status: 'done' }, branch: 'task/app-8', runId: 'run-fixed-2' });
    } catch (e) { bare = `THREW ${e && e.message}`; }
    check(`C4: buildPrBody with no status and no verifier evidence equals the literal body (${firstDiff(bare, EXPECTED_BARE_BODY)})`,
      bare === EXPECTED_BARE_BODY);

    // ==== C2 + C4: one real default-mode run ==============================================
    const d = await drive('default', { status: STATUS, verify: VERIFY });
    check(`C2: the default-mode run finished without throwing (${show(d.threw)})`, d.threw === null && Boolean(d.row));
    const row = d.row || {};
    check(`C2: default-mode outcome is done (got ${show(row.outcome)})`, row.outcome === 'done');
    check(`C2: a default-mode row has no "mode" property (keys ${show(Object.keys(row))})`, Boolean(d.row) && !('mode' in row));
    check(`C2: a default-mode row's model is the one the container reported (got ${show(row.model)})`, row.model === 'claude-opus-5');
    check(`C2: verifiedCommit is the pushed branch head (got ${show(row.verifiedCommit)}, head ${show(d.pushedHead)})`,
      /^[0-9a-f]{40}$/.test(String(row.verifiedCommit)) && row.verifiedCommit === d.pushedHead);
    const normalised = { ...row, ...(typeof row.verifiedCommit === 'string' && /^[0-9a-f]{40}$/.test(row.verifiedCommit) ? { verifiedCommit: '<sha>' } : {}) };
    check(`C2: the default-mode row equals the literal row (got ${show(normalised)})`, deepEqual(normalised, EXPECTED_ROW));

    const rec = d.rec || {};
    check('C4: the forge command was invoked for the default-mode run', Boolean(d.rec));
    check(`C4: the default forge is GitHub (PR_CLI ${show(rec.cli)})`, rec.cli === 'gh');
    check(`C4: the default-mode body FILE equals the literal body (${firstDiff(rec.file, EXPECTED_RUN_BODY)})`, rec.file === EXPECTED_RUN_BODY);
    check(`C4: the default-mode body passed BY VALUE equals the literal body (${firstDiff(rec.envBody, EXPECTED_RUN_BODY)})`, rec.envBody === EXPECTED_RUN_BODY);
    for (const [where, body] of [['file', rec.file], ['by value', rec.envBody]]) {
      const b = typeof body === 'string' ? body : '';
      check(`C4: the default-mode body (${where}) does not contain the alternate-endpoint sentence`, typeof body === 'string' && !b.includes(SENTENCE));
      check(`C4: the default-mode body (${where}) still contains 192.168.50.10 — there is no endpoint to scrub`,
        b.includes('http://192.168.50.10:8080/v1') && b.includes('dial 192.168.50.10:8080 worked') && b.includes('ping 192.168.50.10 fine'));
      check(`C4: the default-mode body (${where}) contains no [endpoint] placeholder`, typeof body === 'string' && !b.includes('[endpoint]'));
    }
    check(`C4: the review-request title is unchanged (got ${show(rec.title)})`, rec.title === 'app-888: invented fixture task');
  } catch (e) {
    check(`harness ran without throwing (${e && e.message})`, false);
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* best effort */ }
  }
  console.log(`${count - failed}/${count} checks passed`);
  process.exit(failed ? 1 : 0);
})();
