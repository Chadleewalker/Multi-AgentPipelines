// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Frozen acceptance test — repo-ku6: held-back tests are required in endpoint mode
// (DESIGN.md 4.4 "Held-back tests are run by the host", change-log row `held-back-tests`).
//
// The stretch of main() in runner/run.js from reading the ready queue to writing the report
// becomes the exported `runQueue(cfg, log, token, gate, startedAt)`. In endpoint mode it asks
// the remote ONCE, before any task starts, which refs exist under refs/pipeline/heldback/, and
// a ready task with no such ref is skipped: named in the log and in run.json, and otherwise
// left alone. The question is asked by the new module runner/heldback-required.js.
//
// Docker-free and network-free. Throwaway git repositories in the system temp folder; Beads
// through PIPELINE_BD_CMD (a recorder preloaded with NODE_OPTIONS); the task container through
// PIPELINE_EXEC_STUB (records its ISSUE_ID, exits 10 = stuck); the forge and `docker image
// inspect` through PIPELINE_GH_CMD and PIPELINE_DOCKER_CMD. Every case has its own workspace
// root and its own log folder, both in the temp folder.
//
//   C1  Fixture F: the remote is asked once, before any task; the two tasks with a ref run,
//       the two without are skipped and left alone; run.json and the log name them
//   C2  the two other answers: the remote cannot be asked (every task skipped, reason R2);
//       the remote answers with no held-back ref (every task skipped, reason R1)
//   C3  runner/heldback-required.js called directly: the constant, the three answers, the
//       time bound (Linux only — a NOTE on Windows), and the unit suite is wired in
//   C4  what runQueue writes and returns; nothing to skip; default mode; the unreadable queue;
//       a weak check of the source text of main() and runQueue
//   C5  schemas/run.schema.json declares `skipped`
//   C6  [guard] runOneTask itself does not make the check; runner/run.js stays requirable and
//       keeps its exports; the source-text pins other frozen tests hold on runner/run.js
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const util = require('util');
const { spawnSync } = require('child_process');

// ---- isolate from whatever launched this (an outer task container sets these) -------------
const OUTER_ENV = { ...process.env };
for (const k of Object.keys(process.env)) {
  if (/^(GIT_|PIPELINE_)/i.test(k) || /^(RUN_DIR|NODE_TEST_CONTEXT)$/i.test(k)) delete process.env[k];
}

const ROOT = path.resolve(__dirname, '..', '..', '..');
const RUN_JS = path.join(ROOT, 'runner', 'run.js');
const REQ_JS = path.join(ROOT, 'runner', 'heldback-required.js');
const R1 = 'no held-back tests; required in endpoint mode';
const R2 = 'held-back check failed; required in endpoint mode';
const HB = 'refs/pipeline/heldback/';
const STARTED_AT = '2026-01-05T06:07:08.000Z';
const RUN_TIMEOUT_MS = 100000;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'accept-ku6-'));
const fwd = (p) => p.replace(/\\/g, '/');
const realExit = process.exit;
let failed = 0;
// Failure detail only; the throwaway root is cut out so no machine path reaches a log.
const clean = (s) => String(s).split(tmp).join('<tmp>').split(fwd(tmp)).join('<tmp>');
const show = (v) => { try { return clean(JSON.stringify(v)); } catch { return clean(String(v)); } };
function check(name, cond, detail) {
  if (cond) console.log(`ok - ${name}`);
  else { failed = 1; console.log(`FAIL - ${name}${detail === undefined ? '' : ` (got ${clean(detail).slice(0, 400)})`}`); }
}
const read = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const same = (a, b) => util.isDeepStrictEqual(a, b);
const plain = (v) => { try { return JSON.parse(JSON.stringify(v)); } catch { return undefined; } };
const own = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
const lines = (text) => String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

// Every await is bounded: a promise that never settles becomes { timedOut: true }.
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
function git(cwd, args) {
  return spawnSync('git', [...ID, ...args], { cwd, encoding: 'utf8', timeout: 60000 });
}
function must(cwd, args) {
  const r = git(cwd, args);
  if (r.status !== 0) throw new Error(`fixture: git ${args[0]} failed: ${(r.stderr || '').trim()}`);
  return (r.stdout || '').trim();
}
const refExists = (remote, ref) =>
  spawnSync('git', ['--git-dir', remote, 'rev-parse', '--verify', '--quiet', ref], { encoding: 'utf8', timeout: 60000 }).status === 0;

// A bare repository with `main` (a README and a pipeline.config.json). kind 'F' adds the refs
// refs/pipeline/heldback/app-1 and app-3, and two decoys: refs/pipeline/heldback/app-20 (app-2
// is a prefix of it) and the BRANCH refs/heads/refs/pipeline/heldback/app-2 (its name ends
// like app-2's ref would). kind 'plain' has no held-back ref. kind 'missing' is a path that
// does not exist.
function buildRemote(dir, kind) {
  const remote = path.join(dir, 'remote.git');
  const seed = path.join(dir, 'seed');
  if (kind === 'missing') return { remote: path.join(dir, 'no-such-remote.git'), seed: path.join(dir, 'no-such-seed') };
  must(dir, ['init', '--quiet', '--bare', '-b', 'main', remote]);
  must(dir, ['init', '--quiet', '-b', 'main', seed]);
  fs.writeFileSync(path.join(seed, 'README.md'), 'fixture\n');
  fs.writeFileSync(path.join(seed, 'pipeline.config.json'), `${JSON.stringify({
    verifyCommand: 'sh tools/run-acceptance.sh', defaultBranch: 'main', frozenPaths: [], dependencies: {},
  }, null, 2)}\n`);
  must(seed, ['add', '-A']);
  must(seed, ['commit', '--quiet', '-m', 'seed']);
  must(seed, ['push', '--quiet', remote, 'main']);
  if (kind === 'F') {
    const tree = must(seed, ['rev-parse', 'HEAD^{tree}']);
    const hb = must(seed, ['commit-tree', tree, '-m', 'held-back fixture commit']);
    must(seed, ['push', '--quiet', remote,
      `${hb}:${HB}app-1`, `${hb}:${HB}app-3`, `${hb}:${HB}app-20`,
      `main:refs/heads/${HB}app-2`]);
  }
  return { remote, seed };
}

// ---- seams ------------------------------------------------------------------------------------
// The Beads stand-in is preloaded into every node child and stands aside unless the process
// really is a bd call (a bd subcommand, never a .js script, in argv[1]). It records every
// argument list, answers `ready` from a file (or exits 1), and answers `show <id>` with an issue.
const bdStub = path.join(tmp, 'bd-stub.js');
fs.writeFileSync(bdStub, [
  "'use strict';",
  '(function () {',
  '  if (process.argv.length < 2 || !process.env.FIXTURE_BD_RECORD) return;',
  "  if (/\\.js$/i.test(String(process.argv[1] || ''))) return;",
  "  const sfs = require('fs');",
  // node resolves argv[1] (the bd subcommand) to an absolute path; undo that.
  '  const a = process.argv.slice(1);',
  "  a[0] = String(a[0]).replace(/\\\\/g, '/').split('/').pop();",
  "  sfs.appendFileSync(process.env.FIXTURE_BD_RECORD, JSON.stringify(a) + '\\n');",
  "  if (a[0] === 'ready') {",
  "    if (process.env.FIXTURE_BD_READY_FAIL === '1') {",
  "      sfs.writeSync(2, 'fixture: the ready queue is unavailable\\n');",
  '      process.exit(1);',
  '    }',
  "    sfs.writeSync(1, sfs.readFileSync(process.env.FIXTURE_BD_READY, 'utf8'));",
  "  } else if (a[0] === 'show') {",
  "    sfs.writeSync(1, JSON.stringify([{ id: a[1], title: 'invented fixture task', description: 'd',",
  "      acceptance_criteria: 'a', design: 'DESIGN.md 4.4' }]));",
  "  } else { sfs.writeSync(1, '[]'); }",
  '  process.exit(0);',
  '})();',
  '',
].join('\n'));
// The task-container stand-in: for app-3 it first deletes app-1's held-back ref from the bare
// repository, then it appends its ISSUE_ID to a record file and exits 10 (stuck).
const execStub = path.join(tmp, 'exec-stub.sh');
fs.writeFileSync(execStub, [
  'if [ "$ISSUE_ID" = "app-3" ] && [ -n "${FIXTURE_REMOTE:-}" ]; then',
  `  git --git-dir="$FIXTURE_REMOTE" update-ref -d ${HB}app-1`,
  'fi',
  'printf \'%s\\n\' "$ISSUE_ID" >> "$FIXTURE_EXEC_RECORD"',
  'exit 10',
  '',
].join('\n'));
const ghStub = path.join(tmp, 'gh-stub.js');
fs.writeFileSync(ghStub, "'use strict';process.exit(1);\n");
const dockerStub = path.join(tmp, 'docker-stub.js');
fs.writeFileSync(dockerStub, `'use strict';process.stdout.write('sha256:${'0123456789abcdef'.repeat(4)}\\n');process.exit(0);\n`);
const q = (s) => `"${s}"`;

// The ready queue in bd's RAW order. The runner's own order (priority, then creation date) is
// app-3, app-4, app-2, app-1 — different from the raw order and, for the two tasks to be
// skipped (app-4, app-2), from the order by id.
const E = {
  'app-1': { id: 'app-1', title: 'one', priority: 2, issue_type: 'task', created_at: '2026-01-03T00:00:00Z' },
  'app-2': { id: 'app-2', priority: 1, issue_type: 'task', created_at: '2026-01-02T00:00:00Z' },
  'e-1': { id: 'e-1', title: 'an epic', priority: 0, issue_type: 'epic', created_at: '2026-01-01T00:00:00Z' },
  'app-4': { id: 'app-4', title: 'four', priority: 1, issue_type: 'task', created_at: '2026-01-01T00:00:00Z' },
  'app-3': { id: 'app-3', title: 'three', priority: 0, issue_type: 'task', created_at: '2026-01-04T00:00:00Z' },
};
const READY_F = [E['app-1'], E['app-2'], E['e-1'], E['app-4'], E['app-3']];
const QUEUE_ORDER = ['app-3', 'app-4', 'app-2', 'app-1'];

let runmod = null;
let runLoadError = '';
try { runmod = require(RUN_JS); } catch (e) { runLoadError = (e && e.message) || 'threw'; }
const runQueue = runmod && runmod.runQueue;
const runOneTask = runmod && runmod.runOneTask;

// ---- the source text of runner/run.js, comment lines removed ---------------------------------
const runSrc = read(RUN_JS) || '';
const codeLines = runSrc.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l));
const code = codeLines.join('\n');
function callsTo(src, name) {
  const out = [];
  let i = 0;
  for (;;) {
    const at = src.indexOf(`${name}(`, i);
    if (at === -1) break;
    let depth = 0;
    let j = at + name.length;
    for (; j < src.length; j++) {
      if (src[j] === '(') depth++;
      else if (src[j] === ')') { depth--; if (depth === 0) { j++; break; } }
    }
    out.push({ at, text: src.slice(at, j) });
    i = j;
  }
  return out;
}
const mainAt = code.indexOf('async function main(');
const guardAt = mainAt === -1 ? -1 : code.indexOf('if (require.main === module)', mainAt);
const mainText = mainAt !== -1 && guardAt !== -1 ? code.slice(mainAt, guardAt) : '';
const rqMatch = /(?:async\s+)?function\s+runQueue\s*\(|\b(?:const|let|var)\s+runQueue\s*=/.exec(code);
const rqAt = rqMatch ? rqMatch.index : -1;
const rqText = rqAt !== -1 && mainAt !== -1 && rqAt < mainAt ? code.slice(rqAt, mainAt) : '';
// The network script reaches Docker by name with no test seam. A runQueue whose text calls it
// is never executed here; the weak check in C4 reports it.
const safeToRun = !rqText.includes('networkDown(');

// ---- one case: its own remote, workspace root, log folder and records ------------------------
// opts.kind      'F' | 'plain' | 'missing'
// opts.ready     the entries `bd ready` answers, or 'fail' (the call exits 1)
// opts.endpoint  cfg.modelEndpoint present or not
// opts.oneTask   call runOneTask for this issue instead of runQueue (the C6 guard)
async function runCase(name, opts) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir, { recursive: true });
  const out = { name, dir, entries: [], exitCalls: [], bdCalls: [], execRecord: [], wsEntries: [], wsSeen: [] };
  try {
    Object.assign(out, buildRemote(dir, opts.kind));
  } catch (e) {
    out.fixtureError = (e && e.message) || 'threw';
    return out;
  }
  const wsRoot = path.join(dir, 'workspaces');
  const logDir = path.join(dir, 'runlog');
  fs.mkdirSync(wsRoot);
  fs.mkdirSync(logDir);
  out.logDir = logDir;
  const bdRecord = path.join(dir, 'bd-record.jsonl');
  const execRecord = path.join(dir, 'exec-record.txt');
  const readyFile = path.join(dir, 'ready.json');
  fs.writeFileSync(readyFile, JSON.stringify(Array.isArray(opts.ready) ? opts.ready : []));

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
    FIXTURE_BD_READY_FAIL: opts.ready === 'fail' ? '1' : '0',
    FIXTURE_EXEC_RECORD: fwd(execRecord),
    FIXTURE_REMOTE: opts.kind === 'F' ? fwd(out.remote) : '',
  };
  const saved = {};
  for (const k of Object.keys(env)) { saved[k] = process.env[k]; process.env[k] = env[k]; }

  const log = {
    runId: 'run-fixture',
    dir: logDir,
    logFile: path.join(logDir, 'run.log'),
    trace: (id) => `run-fixture/${id}`,
    info: (t, m) => { out.entries.push({ level: 'info', trace: String(t), message: String(m) }); },
    error: (t, m) => { out.entries.push({ level: 'error', trace: String(t), message: String(m) }); },
    taskDir(id) {
      const d = path.join(logDir, 'tasks', String(id));
      fs.mkdirSync(d, { recursive: true });
      return d;
    },
  };
  const cfg = {
    targetRepoPath: out.seed,
    targetRepoRemote: out.remote,
    image: 'fixture-image:local',
    wallClockMinutes: 60,
    maxAttempts: 3,
    probeIntervalMinutes: 15,
    maxPauseCycles: 96,
    bdTimeoutMs: 30000,
    concurrency: 1,
    ...(opts.endpoint ? { modelEndpoint: { url: 'http://example.invalid:8080', model: 'fixture-model' } } : {}),
  };
  const gate = { waits: 0, cycles: 0, exhausted: false, admit: async () => true, reportLimit: async () => ({ resumed: false, reason: 'fixture' }) };

  // Every name that appears in the workspace root while the case runs, so a workspace that
  // was prepared and removed again is still seen. A missed event can only hide a fault, never
  // invent one; the folders left on disk are checked separately.
  let watcher = null;
  try {
    watcher = fs.watch(wsRoot, (event, filename) => { if (filename) out.wsSeen.push(String(filename)); });
    watcher.on('error', () => {});
  } catch { watcher = null; }

  process.exit = (c) => { out.exitCalls.push(c === undefined ? null : c); };
  let settled;
  try {
    settled = await bounded(() => (opts.oneTask
      ? runOneTask(cfg, opts.oneTask, log, 'fixture-key-not-real', gate)
      : runQueue(cfg, log, 'fixture-key-not-real', gate, STARTED_AT)), RUN_TIMEOUT_MS);
  } finally {
    process.exit = realExit;
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    await new Promise((r) => setTimeout(r, 200));   // let queued watch events arrive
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
  if (process.env.KU6_DEBUG) console.log(clean(`--- ${name}\n${out.entries.map((e) => `${e.level} [${e.trace}] ${e.message}`).join('\n')}`));
  return out;
}

const msgs = (r) => r.entries.map((e) => e.message);
const starting = (r, prefix) => r.entries.filter((e) => e.message.startsWith(prefix));
const settledOk = (r) => !r.fixtureError && !r.timedOut && !r.threw && !!r.res;
const why = (r) => r.fixtureError || (r.timedOut ? 'timed out' : '') || r.threw || show(r.res);
const skipEntry = (id, reason) => ({ issueId: id, title: E[id].title || '', reason });
const taskIds = (m) => (m && Array.isArray(m.tasks) ? m.tasks.map((t) => t && t.issueId).sort() : null);
const namesId = (call, id) => call.some((arg) => new RegExp(`(^|[^A-Za-z0-9-])${id}($|[^A-Za-z0-9-])`).test(String(arg)));

// Shared by C2's two cases: all four ready tasks skipped with one reason, nothing else touched.
function allSkipped(tag, r, reason) {
  check(`${tag}: runQueue resolves ok: true`, settledOk(r) && r.res.ok === true, why(r));
  check(`${tag}: run.json skipped is app-3, app-4, app-2, app-1 in that order, each with the reason "${reason}"`,
    !!r.runJson && same(r.runJson.skipped, QUEUE_ORDER.map((id) => skipEntry(id, reason))), show(r.runJson && r.runJson.skipped));
  check(`${tag}: run.json tasks is empty`, !!r.runJson && Array.isArray(r.runJson.tasks) && r.runJson.tasks.length === 0,
    show(r.runJson && r.runJson.tasks));
  check(`${tag}: the task-container stand-in never ran`, r.execRecord.length === 0, show(r.execRecord));
  check(`${tag}: the workspace root is empty, and nothing was seen appearing in it during the run`,
    r.wsEntries.length === 0 && r.wsSeen.length === 0, show([r.wsEntries, r.wsSeen]));
  check(`${tag}: no log message at all is traced to a task except its one skip line`,
    QUEUE_ORDER.every((id) => r.entries.filter((e) => e.trace === `run-fixture/${id}`).length === 1),
    show(r.entries.filter((e) => /^run-fixture\/app-/.test(e.trace))));
  const skipLines = starting(r, 'skipped ');
  check(`${tag}: the log holds one error-level "skipped <id>: ${reason}" per task, traced to it, in queue order`,
    same(skipLines.map((e) => [e.level, e.trace, e.message]),
      QUEUE_ORDER.map((id) => ['error', `run-fixture/${id}`, `skipped ${id}: ${reason}`])), show(skipLines));
  check(`${tag}: no log message starts "starting task"`, starting(r, 'starting task').length === 0);
}

(async () => {
  try {
    check('runner/run.js can be loaded', !!runmod, runLoadError);
    check('C1 runner/run.js exports runQueue', typeof runQueue === 'function');
    const canRun = typeof runQueue === 'function' && safeToRun;
    const notRun = (tag) => check(`${tag} not run: ${safeToRun ? 'runner/run.js does not export runQueue' : 'the text of runQueue calls networkDown('}`, false);

    // =========================================================================================
    // C1 + the first part of C4 — Fixture F
    // =========================================================================================
    let c1 = null;
    if (!canRun) { notRun('C1'); } else {
      const r = await runCase('c1', { kind: 'F', ready: READY_F, endpoint: true });
      c1 = r;
      check('C1 fixture: the remote was built', !r.fixtureError, r.fixtureError);
      check('C1 runQueue resolves ok: true', settledOk(r) && r.res.ok === true, why(r));
      check('C1 the task-container record is exactly app-3 then app-1', same(r.execRecord, ['app-3', 'app-1']), show(r.execRecord));
      check(`C1 ${HB}app-1 no longer exists on the remote (the stand-in deleted it and app-1 still ran: asked once, before any task)`,
        !r.fixtureError && !refExists(r.remote, `${HB}app-1`) && refExists(r.remote, `${HB}app-3`));
      check('C1 the workspace root holds exactly two entries, pipeline-app-1-… and pipeline-app-3-…',
        r.wsEntries.length === 2 && r.wsEntries[0].startsWith('pipeline-app-1-') && r.wsEntries[1].startsWith('pipeline-app-3-'),
        show(r.wsEntries));
      check('C1 no workspace for app-2 or app-4 was seen appearing in the workspace root during the run',
        !r.wsSeen.some((n) => /^pipeline-app-[24]-/.test(n)), show(r.wsSeen));
      check('C1 the Beads record contains `update app-3 --status in_progress`',
        r.bdCalls.some((c) => same(c, ['update', 'app-3', '--status', 'in_progress'])));
      check('C1 the Beads record holds exactly one call whose first argument is `ready`',
        r.bdCalls.filter((c) => c[0] === 'ready').length === 1, show(r.bdCalls.filter((c) => c[0] === 'ready')));
      check('C1 no Beads call names app-2 or app-4',
        !r.bdCalls.some((c) => namesId(c, 'app-2') || namesId(c, 'app-4')),
        show(r.bdCalls.filter((c) => namesId(c, 'app-2') || namesId(c, 'app-4'))));
      check('C1 Beads was asked for project memory once per task that ran, and not for a skipped one',
        r.bdCalls.filter((c) => c[0] === 'memories').length === 2, show(r.bdCalls.filter((c) => c[0] === 'memories').length));
      const m = r.runJson;
      check('C1 run.json skipped is [{app-4, "four", R1}, {app-2, "", R1}] — queue order, with titles',
        !!m && same(m.skipped, [skipEntry('app-4', R1), skipEntry('app-2', R1)]), show(m && m.skipped));
      check('C1 run.json tasks has exactly two rows, app-1 and app-3', same(taskIds(m), ['app-1', 'app-3']), show(taskIds(m)));
      check('C1 the epic e-1 is in neither array',
        !!m && Array.isArray(m.tasks) && Array.isArray(m.skipped)
        && !m.tasks.some((t) => t && t.issueId === 'e-1') && !m.skipped.some((s) => s && s.issueId === 'e-1'));
      const all = msgs(r);
      const s4 = r.entries.filter((e) => e.message === `skipped app-4: ${R1}`);
      const s2 = r.entries.filter((e) => e.message === `skipped app-2: ${R1}`);
      check('C1 the log holds exactly one error-level "skipped app-4: R1", traced run-fixture/app-4',
        s4.length === 1 && s4[0].level === 'error' && s4[0].trace === 'run-fixture/app-4', show(s4));
      check('C1 the log holds exactly one error-level "skipped app-2: R1", traced run-fixture/app-2',
        s2.length === 1 && s2[0].level === 'error' && s2[0].trace === 'run-fixture/app-2', show(s2));
      const i4 = all.indexOf(`skipped app-4: ${R1}`);
      const i2 = all.indexOf(`skipped app-2: ${R1}`);
      const iStart = all.findIndex((x) => x.startsWith('starting task'));
      check('C1 the two skip lines come in queue order (app-4, app-2), both before the first "starting task" message',
        i4 !== -1 && i2 !== -1 && iStart !== -1 && i4 < i2 && i2 < iStart, show([i4, i2, iStart]));
      check('C1 no message starting "skipped " names app-1, app-3 or e-1, and there are exactly two such messages',
        starting(r, 'skipped ').length === 2
        && !starting(r, 'skipped ').some((e) => /(^|[^A-Za-z0-9-])(app-1|app-3|e-1)($|[^A-Za-z0-9-])/.test(e.message)),
        show(starting(r, 'skipped ').map((e) => e.message)));
      check('C1 a skipped task is left alone: its skip line is the only log entry traced to it',
        ['app-4', 'app-2'].every((id) => r.entries.filter((e) => e.trace === `run-fixture/${id}`).length === 1),
        show(r.entries.filter((e) => /^run-fixture\/app-[24]$/.test(e.trace)).map((e) => e.message)));
      check('C1 no log message starts "held-back check failed"', starting(r, 'held-back check failed').length === 0);

      // ---- C4, first part: what the same run wrote and returned ----
      check('C4 the root keys of run.json are exactly runId, startedAt, finishedAt, targetRepo, concurrency, tasks, skipped',
        !!m && same(Object.keys(m).sort(), ['concurrency', 'finishedAt', 'runId', 'skipped', 'startedAt', 'targetRepo', 'tasks']),
        show(m && Object.keys(m)));
      check('C4 run.json runId is run-fixture', !!m && m.runId === 'run-fixture', show(m && m.runId));
      check('C4 run.json startedAt is the value passed in', !!m && m.startedAt === STARTED_AT, show(m && m.startedAt));
      check('C4 run.json finishedAt is a date-time string',
        !!m && typeof m.finishedAt === 'string' && !Number.isNaN(Date.parse(m.finishedAt)), show(m && m.finishedAt));
      check('C4 run.json targetRepo is the remote path', !!m && m.targetRepo === r.remote, show(m && m.targetRepo));
      check('C4 run.json concurrency is 1', !!m && m.concurrency === 1, show(m && m.concurrency));
      const res = settledOk(r) ? r.res : {};
      check('C4 the returned manifest deep-equals the file', !!m && !!res.manifest && same(plain(res.manifest), m));
      check('C4 reportFile is report.md in log.dir',
        typeof res.reportFile === 'string' && path.resolve(res.reportFile) === path.resolve(path.join(r.logDir, 'report.md')),
        show(res.reportFile));
      let rendered = null;
      try { rendered = require(path.join(ROOT, 'runner', 'report.js')).renderReport(res.manifest); } catch { /* null */ }
      check('C4 report.md was written and its content equals renderReport(manifest)',
        typeof r.reportText === 'string' && r.reportText.length > 0 && r.reportText === rendered);
      let summary = null;
      try {
        summary = require(path.join(ROOT, 'runner', 'queue.js')).queueSummary(QUEUE_ORDER.map((id) => E[id]), [E['e-1']]);
      } catch { /* null */ }
      check('C4 the log holds queueSummary of the four ready tasks in queue order and the epic (skipped tasks included)',
        typeof summary === 'string' && all.includes(summary), show(all.filter((x) => x.startsWith('ready queue'))));
      check('C4 the log holds "queue drained: app-3=stuck, app-1=stuck"',
        all.includes('queue drained: app-3=stuck, app-1=stuck'), show(all.filter((x) => x.startsWith('queue drained'))));
      check('C4 the log holds "run report: " + reportFile',
        typeof res.reportFile === 'string' && all.includes(`run report: ${res.reportFile}`),
        show(all.filter((x) => x.startsWith('run report'))));
      check('C4 runQueue did not call process.exit', r.exitCalls.length === 0, show(r.exitCalls));
    }

    // =========================================================================================
    // C2 — the two other answers the remote can give, with the same ready queue
    // =========================================================================================
    let c2a = null;
    let c2b = null;
    if (!canRun) { notRun('C2'); } else {
      // (a) a remote path that does not exist: the check failed.
      const a = await runCase('c2-missing', { kind: 'missing', ready: READY_F, endpoint: true });
      c2a = a;
      allSkipped('C2 remote missing', a, R2);
      check('C2 remote missing: the Beads record holds exactly one call, `ready`',
        a.bdCalls.length === 1 && a.bdCalls[0][0] === 'ready', show(a.bdCalls));
      const failedLines = starting(a, 'held-back check failed');
      check('C2 remote missing: the log holds exactly one message starting "held-back check failed: ", at error level',
        failedLines.length === 1 && failedLines[0].level === 'error' && failedLines[0].message.startsWith('held-back check failed: '),
        show(failedLines));
      const am = msgs(a);
      const iFailed = am.findIndex((x) => x.startsWith('held-back check failed: '));
      check('C2 remote missing: every "skipped <id>: R2" message comes after it',
        iFailed !== -1 && QUEUE_ORDER.every((id) => am.indexOf(`skipped ${id}: ${R2}`) > iFailed));
      // Git's message goes to the log only.
      const gitMsg = failedLines.length ? failedLines[0].message.slice('held-back check failed: '.length).trim() : '';
      const parts = [gitMsg, ...gitMsg.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length >= 20)].filter(Boolean);
      const leaked = (text) => typeof text === 'string' && parts.some((p) => text.includes(p) || text.includes(JSON.stringify(p).slice(1, -1)));
      check('C2 remote missing: git\'s message follows the prefix in the log, and is in neither run.json nor report.md',
        gitMsg.length > 0 && !leaked(a.runJsonText) && !leaked(a.reportText));
      check('C2 remote missing: the root keys of run.json are the same seven',
        !!a.runJson && same(Object.keys(a.runJson).sort(), ['concurrency', 'finishedAt', 'runId', 'skipped', 'startedAt', 'targetRepo', 'tasks']),
        show(a.runJson && Object.keys(a.runJson)));

      // (b) a reachable bare repository with main and no held-back ref: not a failed check.
      const b = await runCase('c2-plain', { kind: 'plain', ready: READY_F, endpoint: true });
      c2b = b;
      check('C2 no held-back refs: fixture built', !b.fixtureError, b.fixtureError);
      allSkipped('C2 no held-back refs', b, R1);
      check('C2 no held-back refs: no log message starts "held-back check failed"', starting(b, 'held-back check failed').length === 0,
        show(starting(b, 'held-back check failed')));
      check('C2 no held-back refs: no Beads call names a skipped task',
        !b.bdCalls.some((c) => QUEUE_ORDER.some((id) => namesId(c, id))), show(b.bdCalls));
    }

    // =========================================================================================
    // C3 — runner/heldback-required.js, called directly
    // =========================================================================================
    {
      let req = null;
      let reqError = '';
      try { req = require(REQ_JS); } catch (e) { reqError = (e && e.code) || (e && e.message) || 'threw'; }
      check('C3 runner/heldback-required.js can be loaded', !!req, reqError);
      const list = req && req.listHeldBackIds;
      check('C3 it exports listHeldBackIds', typeof list === 'function');
      check('C3 HELDBACK_QUERY_TIMEOUT_MS === 60000', !!req && req.HELDBACK_QUERY_TIMEOUT_MS === 60000, show(req && req.HELDBACK_QUERY_TIMEOUT_MS));
      if (typeof list !== 'function') {
        check('C3 the three answers and the time bound not run: listHeldBackIds is not exported', false);
      } else {
        const dir = path.join(tmp, 'c3');
        fs.mkdirSync(dir);
        let F = null;
        let P = null;
        try {
          fs.mkdirSync(path.join(dir, 'f'));
          fs.mkdirSync(path.join(dir, 'p'));
          F = buildRemote(path.join(dir, 'f'), 'F').remote;
          P = buildRemote(path.join(dir, 'p'), 'plain').remote;
        } catch (e) { check('C3 fixture: the remotes were built', false, e && e.message); }
        const ask = async (...args) => {
          const s = await bounded(() => list(...args), 90000);
          return s.timedOut ? { timedOut: true } : (s.threw ? { threw: String(s.threw && s.threw.message) } : s.value);
        };
        if (F && P) {
          // The decoy branch is only a decoy if git lists it for the pattern; say so if not.
          const raw = spawnSync('git', ['ls-remote', F, `${HB}*`], { encoding: 'utf8', timeout: 60000 });
          if (!String(raw.stdout || '').includes(`refs/heads/${HB}app-2`)) {
            console.log('NOTE - this git does not list the decoy branch for the held-back pattern; the tail-match decoy is not exercised here');
          }
          const f = await ask(F);
          check('C3 untouched Fixture F remote: ok: true and ids, sorted, are [app-1, app-20, app-3]',
            !!f && f.ok === true && Array.isArray(f.ids) && same([...f.ids].sort(), ['app-1', 'app-20', 'app-3']), show(f));
          const p = await ask(P);
          check('C3 a remote with no held-back refs: ok: true and an empty list (not a failed check)',
            !!p && p.ok === true && Array.isArray(p.ids) && p.ids.length === 0, show(p));
          const missing = await ask(path.join(dir, 'no-such-remote.git'));
          check('C3 a path that does not exist: ok: false with a non-empty string error',
            !!missing && missing.ok === false && typeof missing.error === 'string' && missing.error.trim().length > 0, show(missing));

          // The bound. A stand-in named `git`, first on PATH, sleeps 20 s on ls-remote and then
          // exits 0 with no output — which an unbounded build reads as ok: true, []. Elapsed
          // time is never asserted.
          if (process.platform === 'win32') {
            console.log('NOTE - C3 the time bound is not exercised on Windows (a script file cannot be started by the bare name `git`); it runs in the Linux task container');
          } else {
            const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
            const savedPath = process.env[pathKey];
            const found = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8', timeout: 30000 });
            const realGit = String(found.stdout || '').trim().split('\n')[0];
            const bin = path.join(dir, 'gitbin');
            fs.mkdirSync(bin);
            fs.writeFileSync(path.join(bin, 'git'), [
              '#!/bin/sh',
              'for a in "$@"; do',
              '  if [ "$a" = "ls-remote" ]; then exec sleep 20; fi',
              'done',
              `exec "${realGit}" "$@"`,
              '',
            ].join('\n'), { mode: 0o755 });
            fs.chmodSync(path.join(bin, 'git'), 0o755);
            process.env[pathKey] = `${bin}${path.delimiter}${savedPath || ''}`;
            try {
              const probe = spawnSync('git', ['ls-remote', F, `${HB}*`], { encoding: 'utf8', timeout: 300, killSignal: 'SIGKILL' });
              const version = spawnSync('git', ['--version'], { encoding: 'utf8', timeout: 30000 });
              check('C3 fixture: the stand-in `git` is the one found on PATH (ls-remote sleeps, other commands pass through)',
                probe.status !== 0 && !!realGit && version.status === 0, show([probe.status, probe.signal, version.status]));
              const slow = await ask(F, 500);
              check('C3 the bound: with `git ls-remote` sleeping 20 s, listHeldBackIds(remote, 500) gives ok: false',
                !!slow && slow.ok === false, show(slow));
            } finally {
              process.env[pathKey] = savedPath;
            }
          }
        }
      }

      // The unit suite is wired in (a wiring check; the checks above are the proof of behaviour).
      const script = path.join(ROOT, 'scripts', 'test-heldback-required.sh');
      const present = fs.existsSync(script);
      check('C3 scripts/test-heldback-required.sh exists', present);
      if (present) {
        const env = { ...OUTER_ENV };
        for (const k of Object.keys(env)) {
          if (/^(PIPELINE_|GIT_)/i.test(k) || /^NODE_TEST_CONTEXT$/i.test(k)) delete env[k];
        }
        const s = spawnSync('bash', ['scripts/test-heldback-required.sh'], { cwd: ROOT, encoding: 'utf8', env, timeout: 100000, killSignal: 'SIGKILL' });
        const outLines = `${s.stdout || ''}\n${s.stderr || ''}`.split(/\r?\n/);
        check('C3 the unit suite exits 0', s.status === 0, show(s.status));
        check('C3 the unit suite prints at least 3 lines starting PASS', outLines.filter((l) => /^PASS/.test(l)).length >= 3,
          show(outLines.filter((l) => /^PASS/.test(l)).length));
        check('C3 the unit suite prints no line starting FAIL', !outLines.some((l) => /^FAIL/.test(l)));
      }
    }

    // =========================================================================================
    // C4 — the rest: nothing to skip, default mode, the unreadable queue, the source text
    // =========================================================================================
    if (!canRun) { notRun('C4'); } else {
      // Endpoint mode, every ready task has a ref.
      const n = await runCase('c4-nothing-to-skip', { kind: 'F', ready: [E['app-1'], E['app-3']], endpoint: true });
      check('C4 nothing to skip (endpoint mode, ready = app-3 and app-1): ok: true and both ran',
        settledOk(n) && n.res.ok === true && same(n.execRecord, ['app-3', 'app-1']) && same(taskIds(n.runJson), ['app-1', 'app-3']),
        `${why(n)} ${show(n.execRecord)}`);
      check('C4 nothing to skip (endpoint mode): run.json has no own property `skipped`', !!n.runJson && !own(n.runJson, 'skipped'),
        show(n.runJson && n.runJson.skipped));
      check('C4 nothing to skip (endpoint mode): the returned manifest has no own property `skipped`',
        settledOk(n) && !!n.res.manifest && !own(n.res.manifest, 'skipped'));

      // Default mode: a task with no held-back ref runs.
      const d = await runCase('c4-default', { kind: 'F', ready: [E['app-2']], endpoint: false });
      check('C4 default mode (ready = app-2, which has no ref): ok: true, app-2 ran and has a row with outcome stuck',
        settledOk(d) && d.res.ok === true && same(d.execRecord, ['app-2']) && same(taskIds(d.runJson), ['app-2'])
        && d.runJson.tasks[0].outcome === 'stuck', `${why(d)} ${show(d.execRecord)}`);
      check('C4 default mode: neither run.json nor the returned manifest has an own property `skipped`',
        !!d.runJson && !own(d.runJson, 'skipped') && settledOk(d) && !!d.res.manifest && !own(d.res.manifest, 'skipped'));
      check('C4 default mode: no log message starts "skipped " or "held-back check failed"',
        starting(d, 'skipped ').length === 0 && starting(d, 'held-back check failed').length === 0,
        show([...starting(d, 'skipped '), ...starting(d, 'held-back check failed')]));

      // Default mode, remote that does not exist: the task fails in the usual way, nothing is skipped.
      const x = await runCase('c4-default-missing', { kind: 'missing', ready: [E['app-1']], endpoint: false });
      check('C4 default mode, remote missing (ready = app-1): one row, app-1, outcome failed',
        settledOk(x) && x.res.ok === true && !!x.runJson && Array.isArray(x.runJson.tasks) && x.runJson.tasks.length === 1
        && x.runJson.tasks[0].issueId === 'app-1' && x.runJson.tasks[0].outcome === 'failed', `${why(x)} ${show(x.runJson && x.runJson.tasks)}`);
      check('C4 default mode, remote missing: no `skipped` property', !!x.runJson && !own(x.runJson, 'skipped'));
      check('C4 default mode, remote missing: no log message starts "held-back check failed"',
        starting(x, 'held-back check failed').length === 0);

      // The ready queue cannot be read.
      const u = await runCase('c4-unreadable', { kind: 'F', ready: 'fail', endpoint: true });
      check('C4 unreadable queue: runQueue resolves ok: false with a non-empty string error',
        settledOk(u) && u.res.ok === false && typeof u.res.error === 'string' && u.res.error.trim().length > 0, why(u));
      check('C4 unreadable queue: process.exit was not called', u.exitCalls.length === 0, show(u.exitCalls));
      check('C4 unreadable queue: log.dir has neither run.json nor report.md', u.runJsonText === null && u.reportText === null);
      const cannot = starting(u, 'cannot read the Beads ready queue: ');
      check('C4 unreadable queue: the log holds one error-level message starting "cannot read the Beads ready queue: "',
        cannot.length === 1 && cannot[0].level === 'error', show(cannot));
      check('C4 unreadable queue: no task started', u.execRecord.length === 0 && u.wsEntries.length === 0);
    }
    // Weak, on the source text only, because main() sits behind the Docker preflight and
    // cannot be executed. It cannot tell a call whose result is used from one thrown away.
    check('C4 weak: runner/run.js has `async function main(` and the `if (require.main === module)` line after it', mainText.length > 0);
    check('C4 weak: the text of main() contains `runQueue(`', mainText.includes('runQueue('));
    for (const name of ['readyQueue(', 'drainQueue(', 'writeManifest(', 'writeReport(']) {
      check(`C4 weak: the text of main() no longer contains \`${name}\``, mainText.length > 0 && mainText.includes('runQueue(') && !mainText.includes(name));
    }
    check('C4 weak: runQueue is defined in runner/run.js, above main()', rqText.length > 0);
    for (const name of ['process.exit(', 'networkDown(']) {
      check(`C4 weak: the text from the start of runQueue to main() does not contain \`${name}\``, rqText.length > 0 && !rqText.includes(name));
    }

    // =========================================================================================
    // C5 — schemas/run.schema.json
    // =========================================================================================
    {
      const schema = readJson(path.join(ROOT, 'schemas', 'run.schema.json')) || {};
      const rootProps = schema.properties || {};
      const sk = rootProps.skipped || {};
      const items = sk.items || {};
      const ip = items.properties || {};
      check('C5 the root declares `skipped` as an array', sk.type === 'array', show(sk.type));
      check('C5 `skipped` is not listed in the root `required`', own(rootProps, 'skipped') && Array.isArray(schema.required) && !schema.required.includes('skipped'));
      check('C5 its items are objects with additionalProperties: false', items.type === 'object' && items.additionalProperties === false);
      check('C5 its items require issueId and reason',
        Array.isArray(items.required) && items.required.includes('issueId') && items.required.includes('reason'), show(items.required));
      check('C5 issueId and title are declared as strings', !!ip.issueId && ip.issueId.type === 'string' && !!ip.title && ip.title.type === 'string');
      check('C5 reason is an enum of exactly the two reasons',
        !!ip.reason && Array.isArray(ip.reason.enum) && same([...ip.reason.enum].sort(), [R1, R2].sort()), show(ip.reason && ip.reason.enum));
      const produced = [c1, c2a, c2b].filter((r) => r && r.runJson && Array.isArray(r.runJson.skipped) && r.runJson.skipped.length)
        .flatMap((r) => r.runJson.skipped);
      const undeclared = [...new Set(produced.flatMap((e) => Object.keys(e || {})))].filter((k) => !own(ip, k));
      check('C5 every key of every `skipped` entry produced in C1 and C2 is declared',
        [c1, c2a, c2b].every((r) => r && r.runJson && Array.isArray(r.runJson.skipped) && r.runJson.skipped.length) && undeclared.length === 0,
        show(undeclared));
      const rootKeys = c1 && c1.runJson ? Object.keys(c1.runJson) : [];
      check('C5 every root key of the run.json from C1 is declared',
        rootKeys.includes('skipped') && rootKeys.every((k) => own(rootProps, k)), show(rootKeys.filter((k) => !own(rootProps, k))));
      const row = (rootProps.tasks || {}).items || {};
      check('C5 the root and the task row still have additionalProperties: false',
        schema.additionalProperties === false && row.additionalProperties === false);
      check('C5 the task row\'s outcome enum is unchanged',
        !!row.properties && !!row.properties.outcome
        && same(row.properties.outcome.enum, ['done', 'partial', 'stuck', 'tampered', 'failed', 'paused']),
        show(row.properties && row.properties.outcome && row.properties.outcome.enum));
    }

    // =========================================================================================
    // C6 [guard] — existing behaviour this restructure must keep
    // =========================================================================================
    if (typeof runOneTask !== 'function') {
      check('C6 [guard] runner/run.js exports runOneTask', false);
    } else {
      const g = await runCase('c6-one-task', { kind: 'F', ready: [], endpoint: true, oneTask: E['app-2'] });
      check('C6 [guard] runOneTask, called directly in endpoint mode for app-2 (no ref), starts the task-container stand-in',
        same(g.execRecord, ['app-2']), `${why(g)} ${show(g.execRecord)}`);
      check('C6 [guard] and returns a row with outcome stuck',
        settledOk(g) && g.res.issueId === 'app-2' && g.res.outcome === 'stuck', why(g));
    }
    {
      const probe = spawnSync(process.execPath, [
        '-e',
        'const m = require(process.argv[1]); process.stdout.write(JSON.stringify(Object.keys(m || {})));',
        RUN_JS,
      ], { encoding: 'utf8', timeout: 30000, cwd: tmp });
      let keys = [];
      try { keys = JSON.parse(probe.stdout || '[]'); } catch { /* reported below */ }
      check('C6 [guard] runner/run.js can be required in a child process without running anything (exit 0)', probe.status === 0, show(probe.status));
      for (const name of ['drainQueue', 'executeTask', 'runOneTask']) {
        check(`C6 [guard] runner/run.js still exports ${name}`, Array.isArray(keys) && keys.includes(name));
      }
    }
    {
      const has = (s) => codeLines.some((l) => l.includes(s));
      const gates = callsTo(code, 'createPauseGate');
      check('C6 [guard] exactly one `createPauseGate(` in runner/run.js (repo-i9y C7)', gates.length === 1, show(gates.length));
      check('C6 [guard] it is placed after `async function main(` (repo-i9y C7)', gates.length === 1 && mainAt !== -1 && gates[0].at > mainAt);
      check('C6 [guard] no `waitForWindow` in runner/run.js (repo-i9y C7)', runSrc.length > 0 && !/\bwaitForWindow\b/.test(code));
      for (const s of ['fileMemoryNotes', 'queueSummary', 'shouldFileMemory', 'exitCode !== 20']) {
        check(`C6 [guard] \`${s}\` is on a non-comment line (repo-teq A6, repo-4l8 F6, repo-i9y C8)`, has(s));
      }
      check('C6 [guard] a `writeManifest(` call whose arguments contain `concurrency` (repo-teq A2)',
        callsTo(code, 'writeManifest').some((c) => /\bconcurrency\b/.test(c.text)));
      check('C6 [guard] the text `cfg.concurrency` (repo-teq A2)', /\bcfg\.concurrency\b/.test(code));
      check('C6 [guard] `rate limit hit (pause ` (repo-i9y C8)', has('rate limit hit (pause '));
      check('C6 [guard] a line that increments `pauses` (repo-i9y C8)',
        codeLines.some((l) => /\bpauses\s*\+=\s*1|\bpauses\s*=\s*pauses\s*\+\s*1|\+\+pauses|pauses\+\+/.test(l)));
      for (const s of ['wall-clock budget exhausted', 'issue stays in_progress', 'active total', 'starting task']) {
        check(`C6 [guard] \`${s}\` (repo-i9y C8)`, has(s));
      }
      check('C6 [guard] one line holding both `task finished: exit ` and `->` (repo-i9y C8)',
        codeLines.some((l) => l.includes('task finished: exit ') && l.includes('->')));
      check('C6 [guard] `pauses` is a row field (repo-i9y C8)',
        codeLines.some((l) => /^\s*pauses,\s*$/.test(l) || /\bpauses:\s*pauses\b/.test(l)));
    }
  } catch (e) {
    check('the harness ran without throwing', false, e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : String(e));
  } finally {
    process.exit = realExit;
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* best effort */ }
  }
  realExit.call(process, failed);
})();
