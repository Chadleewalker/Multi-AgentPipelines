#!/usr/bin/env node
// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Frozen acceptance test — endpoint mode in the run record and the PR body (DESIGN.md §4.12,
// the `modelEndpoint` paragraph; planning draft decision 8, task C2).
//
// Criteria served: C1 and C3. Both are RED at the fork point: nothing reads
// `cfg.modelEndpoint` yet.
//
//   C1  an endpoint-mode run whose container reported a DIFFERENT model name records, on the
//       manifest row, `mode: "endpoint"` and the model from `modelEndpoint.model`; the report
//       shows both, the model labelled as named in the run config; run.schema.json admits
//       the new row field as optional.
//   C3  the PR body the forge command RECEIVES in endpoint mode carries the fixed sentence
//       and the labelled model name, and — with the endpoint's full URL, host:port and bare
//       host planted in the change summary, the test output, a spec concern and the issue
//       text — contains none of them: each occurrence is `[endpoint]`, and the words around
//       it survive. Checked on the body file AND the body passed by value, for both forges,
//       and for an https endpoint named by hostname.
//
// The REAL runner/run.js runOneTask is driven through its existing seams, the way
// tests/unit/done-earned.test.js does: Beads through PIPELINE_BD_CMD (a .js stub preloaded
// via NODE_OPTIONS), the container through PIPELINE_EXEC_STUB (a bash script — the runner
// launches it through bash), the review request through PIPELINE_GH_CMD (a .js recorder),
// `docker image inspect` through PIPELINE_DOCKER_CMD, against a throwaway local bare remote.
// No Docker, gh, glab, bd, model or network is touched. Everything is inlined; nothing but
// the code under test is imported. Expected values are literals.
//
// Fixture addresses only: 192.168.50.10 and models.example.test.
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'accept-yf0-endpoint-'));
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
  '      description: process.env.BD_DESC || "Fixture description.", acceptance_criteria: "1. Fixture criterion.", design: "DESIGN.md 4.12" }]));',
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

async function drive(name, { status, verify, exit = 0, modelEndpoint, forge, desc }) {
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
    BD_DESC: desc || 'Fixture description.',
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
const MODEL = 'fixture-local-model';
const EP_HTTP = { url: 'http://192.168.50.10:8080/v1', model: MODEL, streamIdleTimeoutMs: 1800000, byteStreamIdleTimeoutMs: 1800000 };
const EP_HTTPS = { url: 'https://models.example.test:8443', model: MODEL, streamIdleTimeoutMs: 1800000, byteStreamIdleTimeoutMs: 1800000 };
const MODE_LINE = '- Mode: alternate model endpoint';
const MODEL_LINE = '- Model: fixture-local-model (named in the run config, not verified by the server)';

// Each planted string carries the address in its three forms, with distinct words on both
// sides of every one — so "the address is gone" cannot be satisfied by dropping the text.
const plant = (url, hostPort, host) => ({
  SUMMARY: `Summary alpha: bridge at ${url} answered; dial ${hostPort} worked; ping ${host} fine. Summary omega.`,
  OUTPUT: `Output alpha: GET ${url} gave 200; socket ${hostPort} open; host ${host} up. Output omega.`,
  CONCERN: `Concern alpha: the spec names ${url} and ${hostPort} and ${host} here. Concern omega.`,
  DESC: `Spec alpha: the fixture bridge is ${host} today. Spec omega.`,
});
const HTTP = plant('http://192.168.50.10:8080/v1', '192.168.50.10:8080', '192.168.50.10');
const HTTPS = plant('https://models.example.test:8443', 'models.example.test:8443', 'models.example.test');
// What every planted string must read as once the host has scrubbed it.
const SCRUBBED = {
  SUMMARY: 'Summary alpha: bridge at [endpoint] answered; dial [endpoint] worked; ping [endpoint] fine. Summary omega.',
  OUTPUT: 'Output alpha: GET [endpoint] gave 200; socket [endpoint] open; host [endpoint] up. Output omega.',
  CONCERN: 'Concern alpha: the spec names [endpoint] and [endpoint] and [endpoint] here. Concern omega.',
  DESC: 'Spec alpha: the fixture bridge is [endpoint] today. Spec omega.',
};

const statusFor = (p, extra) => ({
  issueId: 'app-888', model: 'claude-opus-5', changeSummary: p.SUMMARY, specConcerns: [p.CONCERN],
  finalVerification: 'ran', verifiedCommit: '__HEAD__',
  attempts: [{ number: 1, verifierResult: 'pass', timestamp: TS }], ...extra,
});
const verifyFor = (p) => ({ issueId: 'app-888', timestamp: TS, acceptance: 'pass', regressions: 'absent', build: 'absent', acceptanceOutput: p.OUTPUT });

// One task's section of a report: from its `## <id> — ` heading to the next `## ` or the
// closing rule.
function section(report, issueId) {
  if (typeof report !== 'string') return '';
  const lines = report.split('\n');
  const start = lines.findIndex((l) => l.startsWith(`## ${issueId} — `));
  if (start < 0) return '';
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) { if (lines[i].startsWith('## ') || lines[i] === '---') { end = i; break; } }
  return lines.slice(start, end).join('\n');
}
const hasLine = (text, line) => String(text).split('\n').includes(line);

// C3: everything a scrubbed endpoint-mode body must satisfy, for one copy of the body.
function checkBody(tag, where, body, forbidden) {
  const b = typeof body === 'string' ? body : '';
  check(`C3 ${tag}: the body (${where}) reached the forge command`, typeof body === 'string' && b.length > 0);
  check(`C3 ${tag}: the body (${where}) contains the fixed sentence`, b.includes(SENTENCE));
  check(`C3 ${tag}: the body (${where}) names the model on a line labelled "named in the run config"`,
    b.split('\n').some((l) => l.includes(MODEL) && l.includes('named in the run config')));
  check(`C3 ${tag}: the body (${where}) does not contain ${forbidden}`, typeof body === 'string' && !b.includes(forbidden));
  check(`C3 ${tag}: the body (${where}) contains [endpoint]`, b.includes('[endpoint]'));
  check(`C3 ${tag}: change summary (${where}) — URL, host:port and bare host each became [endpoint], the words around them intact`,
    b.includes(SCRUBBED.SUMMARY));
  check(`C3 ${tag}: test output (${where}) — URL, host:port and bare host each became [endpoint], the words around them intact`,
    b.includes(SCRUBBED.OUTPUT));
  check(`C3 ${tag}: spec concern (${where}) — URL, host:port and bare host each became [endpoint], the words around them intact`,
    b.includes(SCRUBBED.CONCERN));
  check(`C3 ${tag}: issue text (${where}) — the replacement covers the whole body, not only what the container wrote`,
    b.includes(SCRUBBED.DESC));
  check(`C3 ${tag}: the rest of the body (${where}) is still there (headings, evidence, footer)`,
    b.includes('## Spec') && b.includes('## Change summary') && b.includes('- Acceptance tests: **pass**')
    && b.includes('_Pipeline run `run-fixture` · branch `task/app-888` · generated, do not edit._'));
}
function checkRecord(tag, r, cli, forbidden) {
  check(`C3 ${tag}: the run finished without throwing (${show(r.threw)})`, r.threw === null && Boolean(r.row));
  check(`C3 ${tag}: evidence only — outcome done, review request opened (outcome ${show(r.row && r.row.outcome)}, prUrl ${show(r.row && r.row.prUrl)})`,
    Boolean(r.row) && r.row.outcome === 'done' && r.row.prUrl === 'https://example.invalid/pr/1');
  const rec = r.rec || {};
  check(`C3 ${tag}: the forge command was invoked as ${cli} (PR_CLI ${show(rec.cli)})`, rec.cli === cli);
  checkBody(tag, 'body file', rec.file, forbidden);
  checkBody(tag, 'by value', rec.envBody, forbidden);
}

(async () => {
  try {
    // ==== C1: schema ======================================================================
    const runSchema = readJson(path.join(ROOT, 'schemas', 'run.schema.json')) || {};
    const rowSchema = ((runSchema.properties || {}).tasks || {}).items || {};
    const rowProps = rowSchema.properties || {};
    check('C1: run.schema.json declares "mode" on a task row', Object.prototype.hasOwnProperty.call(rowProps, 'mode'));
    check(`C1: "mode" is optional — not in the row's required list (${show(rowSchema.required)})`,
      Array.isArray(rowSchema.required) && !rowSchema.required.includes('mode'));
    check('C1: the schema\'s "mode" admits the value "endpoint"',
      Boolean(rowProps.mode) && (!Array.isArray(rowProps.mode.enum) || rowProps.mode.enum.includes('endpoint'))
      && (rowProps.mode.const === undefined || rowProps.mode.const === 'endpoint')
      && (rowProps.mode.type === undefined || rowProps.mode.type === 'string'));

    // ==== C1: the report, from a fixed manifest ===========================================
    // One endpoint row and one default row in the same run: the label is per ROW.
    const fixedManifest = {
      runId: 'run-fixed-1', startedAt: '2026-11-03T00:00:00.000Z', finishedAt: '2026-11-03T01:00:00.000Z',
      tasks: [
        { issueId: 'app-1', title: 'endpoint row', outcome: 'done', exitCode: 0, branch: 'task/app-1', pushed: true,
          prUrl: 'https://example.invalid/pr/1', attempts: 1, pauses: 0, activeSeconds: 61, diffLines: 40,
          mode: 'endpoint', model: MODEL, attemptNotes: ['run run-fixed-1: outcome done'] },
        { issueId: 'app-2', title: 'default row', outcome: 'done', exitCode: 0, branch: 'task/app-2', pushed: true,
          prUrl: 'https://example.invalid/pr/2', attempts: 1, pauses: 0, activeSeconds: 62, diffLines: 41,
          model: 'claude-opus-5', attemptNotes: ['run run-fixed-1: outcome done'] },
      ],
    };
    let fixedReport = '';
    try { fixedReport = reportmod.renderReport(fixedManifest); } catch (e) { check(`C1: renderReport ran (${e && e.message})`, false); }
    const epSec = section(fixedReport, 'app-1');
    const defSec = section(fixedReport, 'app-2');
    check('C1: report, endpoint row — the section has the line "- Mode: alternate model endpoint"', hasLine(epSec, MODE_LINE));
    check('C1: report, endpoint row — the model line is labelled "(named in the run config, not verified by the server)"', hasLine(epSec, MODEL_LINE));
    check('C1: report, endpoint row — exactly one Model line (the labelled one)',
      epSec.split('\n').filter((l) => l.startsWith('- Model:')).length === 1);
    check('C1: report, default row in the same run — the model line stays "- Model: claude-opus-5"', hasLine(defSec, '- Model: claude-opus-5'));
    check('C1: report, default row in the same run — no Mode line and no run-config label',
      defSec !== '' && !/^- Mode:/m.test(defSec) && !defSec.includes('named in the run config'));

    // ==== C1 + C3: one real endpoint-mode run, GitHub =====================================
    const ep = await drive('ep-github', { status: statusFor(HTTP), verify: verifyFor(HTTP), modelEndpoint: EP_HTTP, desc: HTTP.DESC });
    const row = ep.row || {};
    check(`C1: the endpoint-mode run finished without throwing (${show(ep.threw)})`, ep.threw === null && Boolean(ep.row));
    check(`C1: outcome is done — the mode is evidence only (got ${show(row.outcome)})`, row.outcome === 'done');
    check(`C1: the row carries mode "endpoint" (got ${show(row.mode)})`, row.mode === 'endpoint');
    check(`C1: the row's model is modelEndpoint.model, not the name the container reported (got ${show(row.model)})`, row.model === MODEL);
    check('C1: the container-reported name "claude-opus-5" is nowhere on the row', Boolean(ep.row) && !JSON.stringify(row).includes('claude-opus-5'));
    const extra = ep.row ? Object.keys(row).filter((k) => !(k in rowProps)) : ['<no row>'];
    check(`C1: every key of the endpoint-mode row is declared in run.schema.json (extra: ${show(extra)})`, extra.length === 0);
    check(`C1: the branch was pushed and the review request opened, exactly as in default mode (pushed ${show(row.pushed)}, prUrl ${show(row.prUrl)})`,
      row.pushed === true && row.prUrl === 'https://example.invalid/pr/1' && /^[0-9a-f]{40}$/.test(ep.pushedHead));
    let runReport = '';
    try {
      runReport = reportmod.renderReport({ runId: 'run-fixture', startedAt: TS, finishedAt: TS, tasks: ep.row ? [ep.row] : [] });
    } catch (e) { check(`C1: renderReport of the run's own row ran (${e && e.message})`, false); }
    const runSec = section(runReport, 'app-888');
    check('C1: the report of that run shows "- Mode: alternate model endpoint"', hasLine(runSec, MODE_LINE));
    check('C1: the report of that run shows the model from the run config, labelled as such', hasLine(runSec, MODEL_LINE));
    check('C1: the report of that run does not name "claude-opus-5" as the model', runSec !== '' && !/^- Model:.*claude-opus-5/m.test(runSec));
    checkRecord('github', ep, 'gh', '192.168.50.10');
    check('C3 github: the body file and the body passed by value are the same text',
      Boolean(ep.rec) && typeof ep.rec.file === 'string' && ep.rec.file === ep.rec.envBody);

    // ==== C1: the container reported NO model name ========================================
    const noModel = await drive('ep-no-model', { status: statusFor(HTTP, { model: undefined }), verify: verifyFor(HTTP), modelEndpoint: EP_HTTP });
    check(`C1: with no container-reported name the row still carries mode "endpoint" and modelEndpoint.model (mode ${show(noModel.row && noModel.row.mode)}, model ${show(noModel.row && noModel.row.model)})`,
      Boolean(noModel.row) && noModel.row.mode === 'endpoint' && noModel.row.model === MODEL);

    // ==== C1: a task that did NOT succeed still records its mode ==========================
    const stuck = await drive('ep-stuck', { exit: 10, modelEndpoint: EP_HTTP, verify: { ...verifyFor(HTTP), acceptance: 'fail' },
      status: statusFor(HTTP, { stuckState: 'bailed', finalVerification: undefined, verifiedCommit: undefined,
        attempts: [1, 2, 3].map((n) => ({ number: n, verifierResult: 'fail', timestamp: TS })) }) });
    check(`C1: a stuck endpoint-mode task keeps its outcome (got ${show(stuck.row && stuck.row.outcome)})`, Boolean(stuck.row) && stuck.row.outcome === 'stuck');
    check(`C1: a stuck endpoint-mode row carries mode "endpoint" and modelEndpoint.model (mode ${show(stuck.row && stuck.row.mode)}, model ${show(stuck.row && stuck.row.model)})`,
      Boolean(stuck.row) && stuck.row.mode === 'endpoint' && stuck.row.model === MODEL);
    check('C1: a stuck endpoint-mode task opens no review request, as in default mode', Boolean(stuck.row) && stuck.row.prUrl === null && stuck.rec === null);

    // ==== C3: GitLab — the body passed by value ===========================================
    const gl = await drive('ep-gitlab', { status: statusFor(HTTP), verify: verifyFor(HTTP), modelEndpoint: EP_HTTP, forge: 'gitlab', desc: HTTP.DESC });
    checkRecord('gitlab', gl, 'glab', '192.168.50.10');

    // ==== C3: an https endpoint named by hostname =========================================
    const hs = await drive('ep-https', { status: statusFor(HTTPS), verify: verifyFor(HTTPS), modelEndpoint: EP_HTTPS, desc: HTTPS.DESC });
    checkRecord('https', hs, 'gh', 'models.example.test');
  } catch (e) {
    check(`harness ran without throwing (${e && e.message})`, false);
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* best effort */ }
  }
  console.log(`${count - failed}/${count} checks passed`);
  process.exit(failed ? 1 : 0);
})();
