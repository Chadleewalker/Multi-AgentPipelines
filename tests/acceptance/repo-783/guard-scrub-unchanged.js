#!/usr/bin/env node
// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// DRAFT acceptance test — not frozen. [guard] Criteria C3 and C4: what the scrub already does
// stays as it is. GREEN today by construction.
//
// The REAL runner/run.js runOneTask is driven through its existing seams, exactly as the
// frozen tests/acceptance/repo-yf0/endpoint-mode.js drives it: Beads through PIPELINE_BD_CMD,
// the container through PIPELINE_EXEC_STUB, the review request through PIPELINE_GH_CMD (a
// recorder), against a throwaway local bare remote. No Docker, gh, glab, bd, model or network
// is touched. Everything is inlined; expected values are literals.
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'accept-scrub-guard-'));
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
const T = { streamIdleTimeoutMs: 1800000, byteStreamIdleTimeoutMs: 1800000 };
// Each planted string carries the address in its three forms, with distinct words on both
// sides of every one — so "the address is gone" cannot be satisfied by dropping the text.
const plant = (url, hostPort, host) => ({
  SUMMARY: `Summary alpha: bridge at ${url} answered; dial ${hostPort} worked; ping ${host} fine. Summary omega.`,
  OUTPUT: `Output alpha: GET ${url} gave 200; socket ${hostPort} open; host ${host} up. Output omega.`,
  CONCERN: `Concern alpha: the spec names ${url} and ${hostPort} and ${host} here. Concern omega.`,
  DESC: `Spec alpha: the fixture bridge is ${host} today. Spec omega.`,
});
const SCRUBBED = {
  SUMMARY: 'Summary alpha: bridge at [endpoint] answered; dial [endpoint] worked; ping [endpoint] fine. Summary omega.',
  OUTPUT: 'Output alpha: GET [endpoint] gave 200; socket [endpoint] open; host [endpoint] up. Output omega.',
  CONCERN: 'Concern alpha: the spec names [endpoint] and [endpoint] and [endpoint] here. Concern omega.',
  DESC: 'Spec alpha: the fixture bridge is [endpoint] today. Spec omega.',
};
const statusFor = (p) => ({
  issueId: 'app-888', model: 'claude-opus-5', changeSummary: p.SUMMARY, specConcerns: [p.CONCERN],
  finalVerification: 'ran', verifiedCommit: '__HEAD__',
  attempts: [{ number: 1, verifierResult: 'pass', timestamp: TS }],
});
const verifyFor = (p) => ({ issueId: 'app-888', timestamp: TS, acceptance: 'pass', regressions: 'absent', build: 'absent', acceptanceOutput: p.OUTPUT });
const bodies = (r) => [['body file', r.rec && r.rec.file], ['by value', r.rec && r.rec.envBody]];
function ran(tag, r, cli) {
  check(`${tag}: the run finished, outcome done, review request opened (threw ${show(r.threw)}, outcome ${show(r.row && r.row.outcome)})`,
    r.threw === null && Boolean(r.row) && r.row.outcome === 'done' && r.row.prUrl === 'https://example.invalid/pr/1');
  check(`${tag}: the forge command was invoked as ${cli}`, Boolean(r.rec) && r.rec.cli === cli);
}
// Every planted sentence reads as its scrubbed literal, and the host name is absent in ANY
// letter case.
function scrubbed(tag, r, hostLower) {
  for (const [where, body] of bodies(r)) {
    const b = typeof body === 'string' ? body : '';
    check(`${tag}: the body (${where}) reached the forge command`, b.length > 0);
    check(`${tag}: the body (${where}) does not contain the host in any letter case`,
      b.length > 0 && !b.toLowerCase().includes(hostLower));
    for (const k of ['SUMMARY', 'OUTPUT', 'CONCERN', 'DESC']) {
      check(`${tag}: ${k} (${where}) — every form became [endpoint], the words around it intact`, b.includes(SCRUBBED[k]));
    }
    check(`${tag}: the rest of the body (${where}) is still there (headings, sentence, footer)`,
      b.includes('## Spec') && b.includes('## Change summary') && b.includes(SENTENCE)
      && b.includes('_Pipeline run `run-fixture` · branch `task/app-888` · generated, do not edit._'));
  }
}
const finish = () => {
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* best effort */ }
  console.log(`${count - failed}/${count} checks passed`);
  process.exit(failed ? 1 : 0);
};

(async () => {
  try {
    // C3 [guard]: a numeric address and an exactly-spelled host name are scrubbed as today.
    const num = plant('http://192.168.50.10:8080/v1', '192.168.50.10:8080', '192.168.50.10');
    const a = await drive('numeric', { status: statusFor(num), verify: verifyFor(num), modelEndpoint: { url: 'http://192.168.50.10:8080/v1', model: MODEL, ...T }, desc: num.DESC });
    ran('C3 numeric', a, 'gh'); scrubbed('C3 numeric', a, '192.168.50.10');
    const exact = plant('https://models.example.test:8443', 'models.example.test:8443', 'models.example.test');
    const b = await drive('exact', { status: statusFor(exact), verify: verifyFor(exact), modelEndpoint: { url: 'https://models.example.test:8443', model: MODEL, ...T }, desc: exact.DESC });
    ran('C3 exact name', b, 'gh'); scrubbed('C3 exact name', b, 'models.example.test');

    // C3 [guard]: text that is not the endpoint is left alone.
    const near = { SUMMARY: 'Summary alpha: example.test and Models and port 8443 stay. Summary omega.',
      OUTPUT: 'Output alpha: nothing to hide. Output omega.', CONCERN: 'Concern alpha: none. Concern omega.', DESC: 'Spec alpha: plain. Spec omega.' };
    const n = await drive('near', { status: statusFor(near), verify: verifyFor(near), modelEndpoint: { url: 'https://models.example.test:8443', model: MODEL, ...T }, desc: near.DESC });
    ran('C3 near-miss', n, 'gh');
    for (const [where, body] of bodies(n)) {
      check(`C3 near-miss: unrelated text (${where}) is unchanged`, typeof body === 'string' && body.includes(near.SUMMARY));
    }

    // C4 [guard]: default mode scrubs nothing and adds no sentence.
    const mixed = plant('HTTP://Models.Example.Test:8080/v1', 'MODELS.EXAMPLE.TEST:8080', 'Models.Example.TEST');
    const dflt = await drive('default', { status: statusFor(mixed), verify: verifyFor(mixed), desc: mixed.DESC });
    ran('C4 default mode', dflt, 'gh');
    for (const [where, body] of bodies(dflt)) {
      const b = typeof body === 'string' ? body : '';
      check(`C4 default mode: the body (${where}) carries the planted text untouched`,
        b.includes(mixed.SUMMARY) && b.includes(mixed.OUTPUT) && b.includes(mixed.CONCERN) && b.includes(mixed.DESC));
      check(`C4 default mode: the body (${where}) has no [endpoint] and no alternate-endpoint sentence`,
        b.length > 0 && !b.includes('[endpoint]') && !b.includes(SENTENCE));
    }
  } catch (e) { check(`harness ran without throwing (${e && e.message})`, false); }
  finish();
})();
