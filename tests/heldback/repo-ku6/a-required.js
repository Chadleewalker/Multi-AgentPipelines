// Held-back test — repo-ku6 (H4): held-back tests are required in endpoint mode.
// NOT in the repository's branches: the coding agent never sees this file. Every check is
// another instance of a rule the task's Description states, on a fixture the frozen test does
// not use: other ids (one a prefix of another, one with a dot), other decoys (a tag and a
// nested ref), another way for the remote not to answer (a folder that is not a repository),
// an empty queue, and two tasks in flight at once.
//
// Docker-free and network-free, with the frozen test's seams: Beads through PIPELINE_BD_CMD (a
// recorder preloaded with NODE_OPTIONS), the task container through PIPELINE_EXEC_STUB
// (records its ISSUE_ID, exits 10 = stuck), the forge and `docker image inspect` through
// PIPELINE_GH_CMD and PIPELINE_DOCKER_CMD. Everything is built in the system temp folder.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const util = require('util');
const { spawnSync } = require('child_process');

for (const k of Object.keys(process.env)) {
  if (/^(GIT_|PIPELINE_)/i.test(k) || /^(RUN_DIR|NODE_TEST_CONTEXT)$/i.test(k)) delete process.env[k];
}

const ROOT = path.resolve(process.cwd());
const RUN_JS = path.join(ROOT, 'runner', 'run.js');
const REQ_JS = path.join(ROOT, 'runner', 'heldback-required.js');
const R1 = 'no held-back tests; required in endpoint mode';
const R2 = 'held-back check failed; required in endpoint mode';
const HB = 'refs/pipeline/heldback/';
const STARTED_AT = '2026-02-07T08:09:10.000Z';
const RUN_TIMEOUT_MS = 100000;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'held-ku6-'));
const fwd = (p) => p.replace(/\\/g, '/');
const realExit = process.exit;
let failed = 0;
let count = 0;
const clean = (s) => String(s).split(tmp).join('<tmp>').split(fwd(tmp)).join('<tmp>');
const show = (v) => { try { return clean(JSON.stringify(v)); } catch { return clean(String(v)); } };
function check(name, cond, detail) {
  count += 1;
  if (cond) console.log(`ok - ${name}`);
  else { failed += 1; console.log(`FAIL - ${name}${detail === undefined ? '' : ` (got ${clean(detail).slice(0, 400)})`}`); }
}
const read = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const same = (a, b) => util.isDeepStrictEqual(a, b);
const own = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
const lines = (text) => String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

function bounded(fn, ms) {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => { if (!settled) { settled = true; resolve({ timedOut: true }); } }, ms);
    const finish = (v) => { if (!settled) { settled = true; clearTimeout(timer); resolve(v); } };
    Promise.resolve().then(fn).then((value) => finish({ value }), (error) => finish({ threw: error }));
  });
}

// ---- git: hermetic configuration, explicit identity on every commit --------------------------
const gitGlobal = path.join(tmp, 'gitconfig-empty');
fs.writeFileSync(gitGlobal, '');
process.env.GIT_CONFIG_GLOBAL = gitGlobal;
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.GIT_TERMINAL_PROMPT = '0';
const ID = ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
  '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false'];
function must(cwd, args) {
  const r = spawnSync('git', [...ID, ...args], { cwd, encoding: 'utf8', timeout: 60000 });
  if (r.status !== 0) throw new Error(`fixture: git ${args[0]} failed: ${(r.stderr || '').trim()}`);
  return (r.stdout || '').trim();
}
const refExists = (remote, ref) =>
  spawnSync('git', ['--git-dir', remote, 'rev-parse', '--verify', '--quiet', ref], { encoding: 'utf8', timeout: 60000 }).status === 0;

// kind 'G': main, held-back refs for web-7, web-7.10, web-70 and the nested team/api-3, and two
// decoys for api-2 — a BRANCH and a TAG whose names end the way api-2's ref would.
// kind 'plain': main only. kind 'notgit': the remote is a folder that is not a repository.
function buildRemote(dir, kind) {
  const remote = path.join(dir, 'remote.git');
  const seed = path.join(dir, 'seed');
  must(dir, ['init', '--quiet', '-b', 'main', seed]);
  fs.writeFileSync(path.join(seed, 'README.md'), 'fixture\n');
  fs.writeFileSync(path.join(seed, 'pipeline.config.json'), `${JSON.stringify({
    verifyCommand: 'sh tools/run-acceptance.sh', defaultBranch: 'main', frozenPaths: [], dependencies: {},
  }, null, 2)}\n`);
  must(seed, ['add', '-A']);
  must(seed, ['commit', '--quiet', '-m', 'seed']);
  if (kind === 'notgit') {
    fs.mkdirSync(remote);
    fs.writeFileSync(path.join(remote, 'just-a-file.txt'), 'this folder is not a git repository\n');
    return { remote, seed };
  }
  must(dir, ['init', '--quiet', '--bare', '-b', 'main', remote]);
  must(seed, ['push', '--quiet', remote, 'main']);
  if (kind === 'G') {
    const tree = must(seed, ['rev-parse', 'HEAD^{tree}']);
    const hb = must(seed, ['commit-tree', tree, '-m', 'held-back fixture commit']);
    must(seed, ['push', '--quiet', remote,
      `${hb}:${HB}web-7`, `${hb}:${HB}web-7.10`, `${hb}:${HB}web-70`, `${hb}:${HB}team/api-3`,
      `main:refs/heads/${HB}api-2`, `main:refs/tags/${HB}api-2`]);
  }
  return { remote, seed };
}

// ---- seams ------------------------------------------------------------------------------------
const bdStub = path.join(tmp, 'bd-stub.js');
fs.writeFileSync(bdStub, [
  "'use strict';",
  '(function () {',
  '  if (process.argv.length < 2 || !process.env.FIXTURE_BD_RECORD) return;',
  "  if (/\\.js$/i.test(String(process.argv[1] || ''))) return;",
  "  const sfs = require('fs');",
  '  const a = process.argv.slice(1);',
  "  a[0] = String(a[0]).replace(/\\\\/g, '/').split('/').pop();",
  "  sfs.appendFileSync(process.env.FIXTURE_BD_RECORD, JSON.stringify(a) + '\\n');",
  "  if (a[0] === 'ready') {",
  "    sfs.writeSync(1, sfs.readFileSync(process.env.FIXTURE_BD_READY, 'utf8'));",
  "  } else if (a[0] === 'show') {",
  "    sfs.writeSync(1, JSON.stringify([{ id: a[1], title: 'invented fixture task', description: 'd',",
  "      acceptance_criteria: 'a', design: 'DESIGN.md 4.4' }]));",
  "  } else { sfs.writeSync(1, '[]'); }",
  '  process.exit(0);',
  '})();',
  '',
].join('\n'));
// The task-container stand-in: when its task is the one named by FIXTURE_DELETE_ON it first
// deletes the ref named by FIXTURE_DELETE_REF from the bare repository; then it appends its
// ISSUE_ID to a record file and exits 10 (stuck).
const execStub = path.join(tmp, 'exec-stub.sh');
fs.writeFileSync(execStub, [
  'if [ -n "${FIXTURE_DELETE_ON:-}" ] && [ "$ISSUE_ID" = "$FIXTURE_DELETE_ON" ]; then',
  '  git --git-dir="$FIXTURE_REMOTE" update-ref -d "$FIXTURE_DELETE_REF"',
  'fi',
  'printf \'%s\\n\' "$ISSUE_ID" >> "$FIXTURE_EXEC_RECORD"',
  'exit 10',
  '',
].join('\n'));
const ghStub = path.join(tmp, 'gh-stub.js');
fs.writeFileSync(ghStub, "'use strict';process.exit(1);\n");
const dockerStub = path.join(tmp, 'docker-stub.js');
fs.writeFileSync(dockerStub, `'use strict';process.stdout.write('sha256:${'fedcba9876543210'.repeat(4)}\\n');process.exit(0);\n`);
const q = (s) => `"${s}"`;

// bd's RAW order. The runner's own order (priority, then creation date) is
// web-7.1, web-7, web-70, api-3, api-2 — different from the raw order and from the order by id.
const E = {
  'api-2': { id: 'api-2', title: 'two "words" — é', priority: 3, issue_type: 'task', created_at: '2026-01-01T00:00:00Z' },
  'web-70': { id: 'web-70', title: 'seventy', priority: 1, issue_type: 'task', created_at: '2026-01-05T00:00:00Z' },
  'ep-9': { id: 'ep-9', title: 'an epic', priority: 0, issue_type: 'epic', created_at: '2026-01-01T00:00:00Z' },
  'api-3': { id: 'api-3', priority: 2, issue_type: 'task', created_at: '2026-01-02T00:00:00Z' },
  'web-7': { id: 'web-7', title: 'seven', priority: 1, issue_type: 'task', created_at: '2026-01-01T00:00:00Z' },
  'web-7.1': { id: 'web-7.1', title: 'seven point one', priority: 0, issue_type: 'task', created_at: '2026-01-09T00:00:00Z' },
};
const READY_G = [E['api-2'], E['web-70'], E['ep-9'], E['api-3'], E['web-7'], E['web-7.1']];
const QUEUE_ORDER = ['web-7.1', 'web-7', 'web-70', 'api-3', 'api-2'];
const skipEntry = (id, reason) => ({ issueId: id, title: E[id].title || '', reason });
const taskIds = (m) => (m && Array.isArray(m.tasks) ? m.tasks.map((t) => t && t.issueId).sort() : null);
// An argument list names an id when one of its arguments is the id, or holds it between
// characters that cannot be part of an id.
const namesId = (call, id) => call.some((arg) => {
  const s = String(arg);
  let at = s.indexOf(id);
  while (at !== -1) {
    const before = at === 0 ? '' : s[at - 1];
    const after = s[at + id.length] || '';
    if (!/[A-Za-z0-9.-]/.test(before) && !/[A-Za-z0-9.-]/.test(after)) return true;
    at = s.indexOf(id, at + 1);
  }
  return false;
});

let runmod = null;
let runLoadError = '';
try { runmod = require(RUN_JS); } catch (e) { runLoadError = (e && e.message) || 'threw'; }
const runQueue = runmod && runmod.runQueue;
let reqmod = null;
try { reqmod = require(REQ_JS); } catch { reqmod = null; }
let renderReport = null;
try { renderReport = require(path.join(ROOT, 'runner', 'report.js')).renderReport; } catch { renderReport = null; }

// The network script reaches Docker by name with no test seam: a runQueue whose text calls it
// is never executed here (the frozen test's own rule).
const code = (read(RUN_JS) || '').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
const mainAt = code.indexOf('async function main(');
const rqMatch = /(?:async\s+)?function\s+runQueue\s*\(|\b(?:const|let|var)\s+runQueue\s*=/.exec(code);
const rqText = rqMatch && mainAt !== -1 && rqMatch.index < mainAt ? code.slice(rqMatch.index, mainAt) : '';
const canRun = typeof runQueue === 'function' && rqText !== '' && !rqText.includes('networkDown(');

async function runCase(name, opts) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir, { recursive: true });
  const out = { name, dir, entries: [], exitCalls: [], bdCalls: [], execRecord: [], wsEntries: [], wsSeen: [] };
  try { Object.assign(out, buildRemote(dir, opts.kind)); } catch (e) { out.fixtureError = (e && e.message) || 'threw'; return out; }
  const wsRoot = path.join(dir, 'workspaces');
  const logDir = path.join(dir, 'runlog');
  fs.mkdirSync(wsRoot);
  fs.mkdirSync(logDir);
  out.logDir = logDir;
  const bdRecord = path.join(dir, 'bd-record.jsonl');
  const execRecord = path.join(dir, 'exec-record.txt');
  const readyFile = path.join(dir, 'ready.json');
  fs.writeFileSync(readyFile, JSON.stringify(opts.ready));
  const env = {
    PIPELINE_WORKSPACE_ROOT: wsRoot,
    PIPELINE_KEEP_WORKSPACE: '1',
    PIPELINE_BD_CMD: process.execPath,
    NODE_OPTIONS: `--require "${fwd(bdStub)}"`,
    PIPELINE_EXEC_STUB: execStub,
    PIPELINE_GH_CMD: `${q(fwd(process.execPath))} ${q(fwd(ghStub))}`,
    PIPELINE_DOCKER_CMD: `${q(fwd(process.execPath))} ${q(fwd(dockerStub))}`,
    FIXTURE_BD_RECORD: bdRecord,
    FIXTURE_BD_READY: readyFile,
    FIXTURE_EXEC_RECORD: fwd(execRecord),
    FIXTURE_REMOTE: fwd(out.remote),
    FIXTURE_DELETE_ON: opts.deleteOn || '',
    FIXTURE_DELETE_REF: opts.deleteRef || '',
  };
  const saved = {};
  for (const k of Object.keys(env)) { saved[k] = process.env[k]; process.env[k] = env[k]; }
  const log = {
    runId: 'run-hb',
    dir: logDir,
    logFile: path.join(logDir, 'run.log'),
    trace: (id) => `run-hb/${id}`,
    info: (t, m) => { out.entries.push({ level: 'info', trace: String(t), message: String(m) }); },
    error: (t, m) => { out.entries.push({ level: 'error', trace: String(t), message: String(m) }); },
    taskDir(id) { const d = path.join(logDir, 'tasks', String(id)); fs.mkdirSync(d, { recursive: true }); return d; },
  };
  const cfg = {
    targetRepoPath: out.seed, targetRepoRemote: out.remote, image: 'fixture-image:local',
    wallClockMinutes: 60, maxAttempts: 3, probeIntervalMinutes: 15, maxPauseCycles: 96, bdTimeoutMs: 30000,
    concurrency: opts.concurrency || 1,
    ...(opts.endpoint ? { modelEndpoint: { url: 'http://example.invalid:8080', model: 'fixture-model' } } : {}),
  };
  const gate = { waits: 0, cycles: 0, exhausted: false, admit: async () => true, reportLimit: async () => ({ resumed: false, reason: 'fixture' }) };
  let watcher = null;
  try {
    watcher = fs.watch(wsRoot, (event, filename) => { if (filename) out.wsSeen.push(String(filename)); });
    watcher.on('error', () => {});
  } catch { watcher = null; }
  process.exit = (c) => { out.exitCalls.push(c === undefined ? null : c); };
  let settled;
  try {
    settled = await bounded(() => runQueue(cfg, log, 'fixture-key-not-real', gate, STARTED_AT), RUN_TIMEOUT_MS);
  } finally {
    process.exit = realExit;
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    await new Promise((r) => setTimeout(r, 200));
    if (watcher) { try { watcher.close(); } catch { /* best effort */ } }
  }
  out.timedOut = !!settled.timedOut;
  out.threw = settled.threw ? String((settled.threw && settled.threw.message) || settled.threw) : '';
  out.res = settled.value;
  out.bdCalls = lines(read(bdRecord)).map((l) => { try { return JSON.parse(l); } catch { return [l]; } });
  out.execRecord = lines(read(execRecord));
  try { out.wsEntries = fs.readdirSync(wsRoot).sort(); } catch { out.wsEntries = ['<workspace root missing>']; }
  out.runJsonText = read(path.join(logDir, 'run.json'));
  out.runJson = readJson(path.join(logDir, 'run.json'));
  out.reportText = read(path.join(logDir, 'report.md'));
  return out;
}

const starting = (r, prefix) => r.entries.filter((e) => e.message.startsWith(prefix));
const settledOk = (r) => !r.fixtureError && !r.timedOut && !r.threw && !!r.res;
const why = (r) => r.fixtureError || (r.timedOut ? 'timed out' : '') || r.threw || show(r.res);

(async () => {
  try {
    check(`runner/run.js can be loaded and exports runQueue, defined in that file and not calling the network script${runLoadError ? ` (${runLoadError})` : ''}`, canRun);
    if (!canRun) return;

    // ==== A: a mixed queue. Exact comparison, the decoys, asked once, left alone ================
    {
      const r = await runCase('a', { kind: 'G', ready: READY_G, endpoint: true, deleteOn: 'web-7', deleteRef: `${HB}web-70` });
      const m = r.runJson;
      check('A runQueue resolves ok: true', settledOk(r) && r.res.ok === true, why(r));
      check('A the task container ran for web-7 then web-70, and for no other task', same(r.execRecord, ['web-7', 'web-70']), show(r.execRecord));
      check(`A ${HB}web-70 is gone from the remote afterwards (the stand-in deleted it while web-7 ran) and web-70 still ran: the remote was asked before any task`,
        !r.fixtureError && !refExists(r.remote, `${HB}web-70`) && r.execRecord.includes('web-70'));
      check('A web-7.1 is skipped although refs exist for web-7 and web-7.10: ids are compared exactly',
        !!m && Array.isArray(m.skipped) && m.skipped.some((s) => s.issueId === 'web-7.1') && !r.execRecord.includes('web-7.1'), show(m && m.skipped));
      check('A api-2 is skipped although a branch and a tag end in its ref name: only refs whose full name starts with the prefix count',
        !!m && Array.isArray(m.skipped) && m.skipped.some((s) => s.issueId === 'api-2') && !r.execRecord.includes('api-2'), show(m && m.skipped));
      check('A api-3 is skipped although the nested ref team/api-3 exists: the id is the whole rest of the name',
        !!m && Array.isArray(m.skipped) && m.skipped.some((s) => s.issueId === 'api-3') && !r.execRecord.includes('api-3'), show(m && m.skipped));
      check('A run.json skipped is web-7.1, api-3, api-2 in queue order, each with its title (or an empty string) and reason R1',
        !!m && same(m.skipped, [skipEntry('web-7.1', R1), skipEntry('api-3', R1), skipEntry('api-2', R1)]), show(m && m.skipped));
      check('A run.json tasks has exactly the rows web-7 and web-70; the epic is in neither array',
        same(taskIds(m), ['web-7', 'web-70']) && !((m && m.skipped) || []).some((s) => s.issueId === 'ep-9'), show(taskIds(m)));
      const skipLines = starting(r, 'skipped ');
      check('A the log holds one error-level "skipped <id>: R1" per skipped task, traced to it, in queue order, and no other message starting "skipped "',
        same(skipLines.map((e) => [e.level, e.trace, e.message]),
          ['web-7.1', 'api-3', 'api-2'].map((id) => ['error', `run-hb/${id}`, `skipped ${id}: ${R1}`])), show(skipLines));
      const all = r.entries.map((e) => e.message);
      const firstStart = all.findIndex((x) => x.startsWith('starting task'));
      const lastSkip = all.map((x) => x.startsWith('skipped ')).lastIndexOf(true);
      check('A every skip line comes before the first "starting task" message', firstStart !== -1 && lastSkip !== -1 && lastSkip < firstStart, show([lastSkip, firstStart]));
      check('A a skipped task is left alone: its skip line is the only log entry traced to it',
        ['web-7.1', 'api-3', 'api-2'].every((id) => r.entries.filter((e) => e.trace === `run-hb/${id}`).length === 1));
      check('A no Beads call names a skipped task, and exactly one call is `ready`',
        r.bdCalls.filter((c) => c[0] === 'ready').length === 1
        && !r.bdCalls.some((c) => namesId(c, 'web-7.1') || namesId(c, 'api-3') || namesId(c, 'api-2')),
        show(r.bdCalls.filter((c) => namesId(c, 'web-7.1') || namesId(c, 'api-3') || namesId(c, 'api-2'))));
      check('A the workspace root holds one workspace for web-7 and one for web-70, and none was seen for a skipped task',
        r.wsEntries.length === 2 && r.wsEntries.every((n) => /^pipeline-web-7-|^pipeline-web-70-/.test(n))
        && !r.wsSeen.some((n) => /^pipeline-(web-7\.1|api-3|api-2)-/.test(n)), show([r.wsEntries, r.wsSeen]));
      check('A no log message starts "held-back check failed"', starting(r, 'held-back check failed').length === 0);
      check('A the root keys of run.json are runId, startedAt, finishedAt, targetRepo, concurrency, tasks, skipped, and startedAt is the value passed in',
        !!m && same(Object.keys(m).sort(), ['concurrency', 'finishedAt', 'runId', 'skipped', 'startedAt', 'targetRepo', 'tasks']) && m.startedAt === STARTED_AT && m.runId === 'run-hb',
        show(m && Object.keys(m)));
      check('A the returned manifest deep-equals run.json, and report.md in the log folder equals renderReport of it',
        settledOk(r) && !!m && same(JSON.parse(JSON.stringify(r.res.manifest)), m)
        && typeof renderReport === 'function' && r.reportText === renderReport(r.res.manifest)
        && path.resolve(String(r.res.reportFile)) === path.resolve(path.join(r.logDir, 'report.md')));
      check('A the log holds the message "queue drained: web-7=stuck, web-70=stuck"', all.includes('queue drained: web-7=stuck, web-70=stuck'),
        show(all.filter((x) => x.startsWith('queue drained'))));
      check('A process.exit was never called', r.exitCalls.length === 0, show(r.exitCalls));

      // the schema declares what was written
      const schema = readJson(path.join(ROOT, 'schemas', 'run.schema.json'));
      const sk = schema && schema.properties && schema.properties.skipped;
      const props = sk && sk.items && sk.items.properties;
      check('A every root key of this run.json and every key of its skipped entries is declared in schemas/run.schema.json',
        !!m && !!props && Object.keys(m).every((k) => own(schema.properties, k))
        && ((m && m.skipped) || []).every((s) => Object.keys(s).every((k) => own(props, k))), show(props && Object.keys(props)));
    }

    // ==== B: the remote is a folder that is not a repository ====================================
    {
      const r = await runCase('b', { kind: 'notgit', ready: READY_G, endpoint: true });
      const m = r.runJson;
      check('B runQueue resolves ok: true', settledOk(r) && r.res.ok === true, why(r));
      check('B run.json skipped is all five tasks in queue order, each with reason R2, and tasks is empty',
        !!m && same(m.skipped, QUEUE_ORDER.map((id) => skipEntry(id, R2))) && Array.isArray(m.tasks) && m.tasks.length === 0, show(m && m.skipped));
      check('B the task container never ran and no workspace appeared', r.execRecord.length === 0 && r.wsEntries.length === 0 && r.wsSeen.length === 0,
        show([r.execRecord, r.wsEntries, r.wsSeen]));
      check('B the Beads record holds exactly one call, `ready`', r.bdCalls.length === 1 && r.bdCalls[0][0] === 'ready', show(r.bdCalls));
      const failedLines = starting(r, 'held-back check failed: ');
      const skipLines = starting(r, 'skipped ');
      check('B the log holds exactly one error-level message starting "held-back check failed: ", with text after it',
        failedLines.length === 1 && failedLines[0].level === 'error' && failedLines[0].message.length > 'held-back check failed: '.length, show(failedLines));
      check('B after it, one error-level "skipped <id>: R2" per task, traced to it, in queue order',
        same(skipLines.map((e) => [e.level, e.trace, e.message]), QUEUE_ORDER.map((id) => ['error', `run-hb/${id}`, `skipped ${id}: ${R2}`]))
        && r.entries.indexOf(failedLines[0]) < r.entries.indexOf(skipLines[0]), show(skipLines));
      const gitText = failedLines.length ? failedLines[0].message.slice('held-back check failed: '.length) : '';
      const pieces = [gitText, ...gitText.split(/\r?\n/)].map((s) => s.trim()).filter((s) => s.length >= 20);
      check('B git\'s message goes to the log only: none of it is in run.json or report.md, and run.json has the usual root keys plus skipped',
        !!m && pieces.every((p) => !String(r.runJsonText).includes(p) && !String(r.reportText).includes(p))
        && same(Object.keys(m).sort(), ['concurrency', 'finishedAt', 'runId', 'skipped', 'startedAt', 'targetRepo', 'tasks']), show(m && Object.keys(m)));
    }

    // ==== C: nothing to skip ======================================================================
    {
      const r = await runCase('c-empty', { kind: 'G', ready: [E['ep-9']], endpoint: true });
      check('C endpoint mode with only an epic ready: ok: true, no task ran, and neither run.json nor the returned manifest has an own property skipped',
        settledOk(r) && r.res.ok === true && r.execRecord.length === 0 && !!r.runJson && !own(r.runJson, 'skipped') && !own(r.res.manifest, 'skipped')
        && Array.isArray(r.runJson.tasks) && r.runJson.tasks.length === 0, why(r));
      check('C no log message starts "skipped " and one starts "queue drained: "', starting(r, 'skipped ').length === 0 && starting(r, 'queue drained: ').length === 1);
    }
    {
      const r = await runCase('c-default', { kind: 'G', ready: READY_G, endpoint: false });
      check('C default mode with the same queue: every task ran in queue order, whatever refs exist', same(r.execRecord, QUEUE_ORDER), show(r.execRecord));
      check('C default mode: no skipped property, and no log message starts "skipped " or "held-back check failed"',
        settledOk(r) && !!r.runJson && !own(r.runJson, 'skipped') && !own(r.res.manifest, 'skipped')
        && starting(r, 'skipped ').length === 0 && starting(r, 'held-back check failed').length === 0);
    }
    {
      const r = await runCase('c-plain', { kind: 'plain', ready: [E['web-7'], E['ep-9']], endpoint: true });
      check('C a reachable remote with no held-back ref and one task ready: it is skipped with R1, nothing ran, and no message starts "held-back check failed"',
        settledOk(r) && !!r.runJson && same(r.runJson.skipped, [skipEntry('web-7', R1)]) && r.execRecord.length === 0
        && starting(r, 'held-back check failed').length === 0, show(r.runJson && r.runJson.skipped));
    }

    // ==== D: two tasks in flight at once ==========================================================
    {
      const r = await runCase('d', { kind: 'G', ready: READY_G, endpoint: true, concurrency: 2 });
      const all = r.entries.map((e) => e.message);
      const firstStart = all.findIndex((x) => x.startsWith('starting task'));
      const lastSkip = all.map((x) => x.startsWith('skipped ')).lastIndexOf(true);
      check('D concurrency 2: the same two tasks ran, the same three were skipped in queue order, and every skip line still comes before the first "starting task"',
        settledOk(r) && same([...r.execRecord].sort(), ['web-7', 'web-70']) && !!r.runJson
        && same(r.runJson.skipped, [skipEntry('web-7.1', R1), skipEntry('api-3', R1), skipEntry('api-2', R1)])
        && r.runJson.concurrency === 2 && firstStart !== -1 && lastSkip < firstStart, show([r.execRecord, r.runJson && r.runJson.skipped]));
    }

    // ==== E: the module called directly ===========================================================
    {
      const list = reqmod && reqmod.listHeldBackIds;
      check('E runner/heldback-required.js exports listHeldBackIds', typeof list === 'function');
      if (typeof list === 'function') {
        const dir = path.join(tmp, 'e');
        fs.mkdirSync(dir, { recursive: true });
        fs.mkdirSync(path.join(dir, 'g'), { recursive: true });
        const g = buildRemote(path.join(dir, 'g'), 'G');
        const a = await bounded(() => list(g.remote), 90000);
        const ids = a.value && Array.isArray(a.value.ids) ? [...a.value.ids].sort() : null;
        check('E on the mixed remote: ok: true, and the ids are exactly team/api-3, web-7, web-7.10, web-70 (the branch and the tag are not counted)',
          !!a.value && a.value.ok === true && same(ids, ['team/api-3', 'web-7', 'web-7.10', 'web-70']), show(a.value));
        fs.mkdirSync(path.join(dir, 'n'), { recursive: true });
        const n = buildRemote(path.join(dir, 'n'), 'notgit');
        const b = await bounded(() => list(n.remote), 90000);
        check('E on a folder that is not a repository: ok: false with a non-empty string error',
          !!b.value && b.value.ok === false && typeof b.value.error === 'string' && b.value.error.trim() !== '', show(b.value));
      }
    }
  } catch (e) {
    check(`the test itself threw: ${e && e.message}`, false);
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* best effort */ }
    console.log(`${count - failed}/${count} checks passed`);
    realExit(failed ? 1 : 0);
  }
})();
