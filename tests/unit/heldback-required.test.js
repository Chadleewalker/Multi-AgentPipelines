// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// The endpoint-mode held-back requirement — runner/heldback-required.js and runner/run.js's
// `runQueue` (DESIGN.md §4.4 and §4.12, change-log row `held-back-tests`).
//
// Re-runnable twin of tests/acceptance/repo-ku6/, which is frozen and never runs again. What
// it has to keep covered is the pair of facts that are invisible from inside a working run:
//
//   * which refs count. git lists a BRANCH named `refs/heads/refs/pipeline/heldback/app-2`
//     for the same pattern, and `refs/pipeline/heldback/app-20` is a different issue's set
//     that a prefix match would hand to app-2. Both decoys are in the fixture, and an
//     implementation that tail-matches or prefix-matches is green without them.
//   * that a failed check is not an empty list. A remote that cannot be asked has said
//     nothing; read as "no held-back sets" it would skip every task for the WRONG reason,
//     which is still a skip and still looks right in the manifest.
//
// Plus the bound, which has the shape CLAUDE.md warns about: an unbounded build does not
// hang here, it ANSWERS — the stand-in exits 0 with no output after twenty seconds, which
// reads as ok: true with an empty list. No elapsed time is asserted.
//
// Docker-free, network-free, bd-free: throwaway git repositories under the OS temp folder,
// Beads through PIPELINE_BD_CMD, the task container through PIPELINE_EXEC_STUB.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const util = require('util');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const { listHeldBackIds, HELDBACK_QUERY_TIMEOUT_MS } = require(path.join(ROOT, 'runner', 'heldback-required.js'));
const { runQueue } = require(path.join(ROOT, 'runner', 'run.js'));

const HB = 'refs/pipeline/heldback/';
const R1 = 'no held-back tests; required in endpoint mode';
const R2 = 'held-back check failed; required in endpoint mode';
const STARTED_AT = '2026-02-03T04:05:06.000Z';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'unit-heldback-required-'));
const fwd = (p) => p.replace(/\\/g, '/');
const clean = (s) => String(s).split(tmp).join('<tmp>').split(fwd(tmp)).join('<tmp>');
const show = (v) => { try { return clean(JSON.stringify(v)); } catch { return clean(String(v)); } };
const same = (a, b) => util.isDeepStrictEqual(a, b);
const own = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);

let failed = 0;
function check(name, cond, detail) {
  if (cond) console.log(`ok - ${name}`);
  else { failed = 1; console.log(`FAIL - ${name}${detail === undefined ? '' : ` (got ${clean(detail).slice(0, 300)})`}`); }
}

// ---- hermetic git: no inherited identity, no user or system config -------------------------
const gitGlobal = path.join(tmp, 'gitconfig-empty');
fs.writeFileSync(gitGlobal, '');
process.env.GIT_CONFIG_GLOBAL = gitGlobal;
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.GIT_TERMINAL_PROMPT = '0';
const ID = ['-c', 'user.name=Unit', '-c', 'user.email=unit@example.invalid',
  '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false'];
function must(cwd, args) {
  const r = spawnSync('git', [...ID, ...args], { cwd, encoding: 'utf8', timeout: 60000 });
  if (r.status !== 0) throw new Error(`fixture: git ${args[0]} failed: ${(r.stderr || '').trim()}`);
  return (r.stdout || '').trim();
}

// A bare remote with `main`. kind 'F' also carries the held-back refs app-1 and app-3 plus
// the two decoys: app-20 (whose name starts with app-2's) and the BRANCH
// refs/heads/refs/pipeline/heldback/app-2 (whose name ENDS the way app-2's ref would).
function buildRemote(dir, kind) {
  fs.mkdirSync(dir, { recursive: true });
  if (kind === 'missing') return path.join(dir, 'no-such-remote.git');
  const remote = path.join(dir, 'remote.git');
  const seed = path.join(dir, 'seed');
  must(dir, ['init', '--quiet', '--bare', '-b', 'main', remote]);
  must(dir, ['init', '--quiet', '-b', 'main', seed]);
  fs.writeFileSync(path.join(seed, 'README.md'), 'unit fixture\n');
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
  return remote;
}

// ---- seams shared by the runQueue cases ----------------------------------------------------
const bdStub = path.join(tmp, 'bd-stub.js');
fs.writeFileSync(bdStub, [
  "'use strict';",
  '(function () {',
  '  if (process.argv.length < 2 || !process.env.UNIT_BD_RECORD) return;',
  "  if (/\\.js$/i.test(String(process.argv[1] || ''))) return;",
  "  const sfs = require('fs');",
  '  const a = process.argv.slice(1);',
  "  a[0] = String(a[0]).replace(/\\\\/g, '/').split('/').pop();",
  "  sfs.appendFileSync(process.env.UNIT_BD_RECORD, JSON.stringify(a) + '\\n');",
  "  if (a[0] === 'ready') {",
  "    sfs.writeSync(1, sfs.readFileSync(process.env.UNIT_BD_READY, 'utf8'));",
  "  } else if (a[0] === 'show') {",
  "    sfs.writeSync(1, JSON.stringify([{ id: a[1], title: 'unit task', description: 'd',",
  "      acceptance_criteria: 'a', design: 'DESIGN.md 4.4' }]));",
  "  } else { sfs.writeSync(1, '[]'); }",
  '  process.exit(0);',
  '})();',
  '',
].join('\n'));
const execStub = path.join(tmp, 'exec-stub.sh');
fs.writeFileSync(execStub, 'printf \'%s\\n\' "$ISSUE_ID" >> "$UNIT_EXEC_RECORD"\nexit 10\n');
const ghStub = path.join(tmp, 'gh-stub.js');
fs.writeFileSync(ghStub, "'use strict';process.exit(1);\n");
const dockerStub = path.join(tmp, 'docker-stub.js');
fs.writeFileSync(dockerStub, `'use strict';process.stdout.write('sha256:${'0123456789abcdef'.repeat(4)}\\n');process.exit(0);\n`);
const q = (s) => `"${s}"`;

const E = {
  'app-1': { id: 'app-1', title: 'one', priority: 2, issue_type: 'task', created_at: '2026-01-03T00:00:00Z' },
  'app-2': { id: 'app-2', priority: 1, issue_type: 'task', created_at: '2026-01-02T00:00:00Z' },
  'e-1': { id: 'e-1', title: 'an epic', priority: 0, issue_type: 'epic', created_at: '2026-01-01T00:00:00Z' },
  'app-4': { id: 'app-4', title: 'four', priority: 1, issue_type: 'task', created_at: '2026-01-01T00:00:00Z' },
  'app-3': { id: 'app-3', title: 'three', priority: 0, issue_type: 'task', created_at: '2026-01-04T00:00:00Z' },
};
const skipEntry = (id, reason) => ({ issueId: id, title: E[id].title || '', reason });
const taskIds = (m) => (m && Array.isArray(m.tasks) ? m.tasks.map((t) => t && t.issueId).sort() : null);

// One runQueue case, with its own remote, workspace root, log folder and records.
async function runCase(name, opts) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir, { recursive: true });
  const remote = buildRemote(dir, opts.kind);
  const wsRoot = path.join(dir, 'workspaces');
  const logDir = path.join(dir, 'runlog');
  fs.mkdirSync(wsRoot);
  fs.mkdirSync(logDir);
  const bdRecord = path.join(dir, 'bd-record.jsonl');
  const execRecord = path.join(dir, 'exec-record.txt');
  const readyFile = path.join(dir, 'ready.json');
  fs.writeFileSync(readyFile, JSON.stringify(opts.ready));

  const env = {
    PIPELINE_WORKSPACE_ROOT: wsRoot,
    PIPELINE_BD_CMD: process.execPath,
    NODE_OPTIONS: `--require "${fwd(bdStub)}"`,
    PIPELINE_EXEC_STUB: execStub,
    PIPELINE_GH_CMD: `${q(fwd(process.execPath))} ${q(fwd(ghStub))}`,
    PIPELINE_DOCKER_CMD: `${q(fwd(process.execPath))} ${q(fwd(dockerStub))}`,
    UNIT_BD_RECORD: bdRecord,
    UNIT_BD_READY: readyFile,
    UNIT_EXEC_RECORD: fwd(execRecord),
  };
  const saved = {};
  for (const k of Object.keys(env)) { saved[k] = process.env[k]; process.env[k] = env[k]; }

  const entries = [];
  const log = {
    runId: 'run-unit',
    dir: logDir,
    logFile: path.join(logDir, 'run.log'),
    trace: (id) => `run-unit/${id}`,
    info: (t, m) => entries.push({ level: 'info', trace: String(t), message: String(m) }),
    error: (t, m) => entries.push({ level: 'error', trace: String(t), message: String(m) }),
    taskDir(id) {
      const d = path.join(logDir, 'tasks', String(id));
      fs.mkdirSync(d, { recursive: true });
      return d;
    },
  };
  const cfg = {
    targetRepoPath: path.join(dir, 'seed'),
    targetRepoRemote: remote,
    image: 'unit-image:local',
    wallClockMinutes: 60,
    maxAttempts: 3,
    probeIntervalMinutes: 15,
    maxPauseCycles: 96,
    bdTimeoutMs: 30000,
    concurrency: 1,
    ...(opts.endpoint ? { modelEndpoint: { url: 'http://example.invalid:8080', model: 'unit-model' } } : {}),
  };
  const gate = {
    waits: 0, cycles: 0, exhausted: false, admit: async () => true, reportLimit: async () => ({ resumed: false, reason: 'unit' }),
  };

  let res;
  try {
    res = await runQueue(cfg, log, 'unit-key-not-real', gate, STARTED_AT);
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
  const text = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
  const runJsonText = text(path.join(logDir, 'run.json'));
  return {
    res,
    remote,
    logDir,
    entries,
    messages: entries.map((e) => e.message),
    runJsonText,
    runJson: runJsonText === null ? null : JSON.parse(runJsonText),
    reportText: text(path.join(logDir, 'report.md')),
    bdCalls: String(text(bdRecord) || '').split('\n').filter(Boolean).map((l) => JSON.parse(l)),
    execRecord: String(text(execRecord) || '').split('\n').map((l) => l.trim()).filter(Boolean),
    wsEntries: fs.readdirSync(wsRoot).sort(),
  };
}

(async () => {
  try {
    // =========================================================================================
    // A — runner/heldback-required.js, called directly
    // =========================================================================================
    check('A1 HELDBACK_QUERY_TIMEOUT_MS is 60000', HELDBACK_QUERY_TIMEOUT_MS === 60000, show(HELDBACK_QUERY_TIMEOUT_MS));
    check('A2 listHeldBackIds is a function', typeof listHeldBackIds === 'function');

    const F = buildRemote(path.join(tmp, 'a-f'), 'F');
    const P = buildRemote(path.join(tmp, 'a-p'), 'plain');
    const MISSING = buildRemote(path.join(tmp, 'a-missing'), 'missing');

    // The decoy branch is only a decoy if this git lists it for the pattern.
    const raw = spawnSync('git', ['ls-remote', F, `${HB}*`], { encoding: 'utf8', timeout: 60000 });
    check(`A3 fixture: git lists the decoy branch refs/heads/${HB}app-2 for the held-back pattern, so the tail-match decoy is exercised`,
      String(raw.stdout || '').includes(`refs/heads/${HB}app-2`), show((raw.stdout || '').trim()));

    const f = await listHeldBackIds(F);
    check('A4 a remote with held-back refs: ok: true, and the ids are exactly app-1, app-20 and app-3 — the decoy branch is not counted and app-20 is not read as app-2',
      !!f && f.ok === true && Array.isArray(f.ids) && same([...f.ids].sort(), ['app-1', 'app-20', 'app-3']), show(f));
    check('A5 app-2 is NOT in the list, though a ref whose name ends in it and a ref whose name starts with it both exist',
      !!f && Array.isArray(f.ids) && !f.ids.includes('app-2'), show(f && f.ids));

    const p = await listHeldBackIds(P);
    check('A6 a reachable remote with no held-back ref: ok: true and an empty list — an answer, not a failed check',
      !!p && p.ok === true && Array.isArray(p.ids) && p.ids.length === 0, show(p));

    const missing = await listHeldBackIds(MISSING);
    check('A7 a remote path that does not exist: ok: false with a non-empty string error',
      !!missing && missing.ok === false && typeof missing.error === 'string' && missing.error.trim().length > 0, show(missing));

    for (const [label, value] of [['an empty string', ''], ['null', null], ['a number', 7]]) {
      const bad = await listHeldBackIds(value);
      check(`A8 ${label} for the remote: ok: false with a non-empty string error, and no git call`,
        !!bad && bad.ok === false && typeof bad.error === 'string' && bad.error.trim().length > 0, show(bad));
    }

    // The bound. An unbounded build does not hang: the stand-in exits 0 with no output after
    // twenty seconds, which reads as ok: true and an empty list. Elapsed time is not asserted.
    if (process.platform === 'win32') {
      console.log('NOTE - A9 the time bound is not exercised on Windows (a script file cannot be started by the bare name `git`); it runs on Linux');
    } else {
      const found = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8', timeout: 30000 });
      const realGit = String(found.stdout || '').trim().split('\n')[0];
      const bin = path.join(tmp, 'gitbin');
      fs.mkdirSync(bin, { recursive: true });
      fs.writeFileSync(path.join(bin, 'git'), [
        '#!/bin/sh',
        'for a in "$@"; do',
        '  if [ "$a" = "ls-remote" ]; then exec sleep 20; fi',
        'done',
        `exec "${realGit}" "$@"`,
        '',
      ].join('\n'), { mode: 0o755 });
      fs.chmodSync(path.join(bin, 'git'), 0o755);
      const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
      const savedPath = process.env[pathKey];
      process.env[pathKey] = `${bin}${path.delimiter}${savedPath || ''}`;
      try {
        const probe = spawnSync('git', ['ls-remote', F, `${HB}*`], { encoding: 'utf8', timeout: 300, killSignal: 'SIGKILL' });
        const version = spawnSync('git', ['--version'], { encoding: 'utf8', timeout: 30000 });
        check('A9 fixture: the stand-in `git` is the one found on PATH (ls-remote sleeps, everything else passes through)',
          probe.status !== 0 && !!realGit && version.status === 0, show([probe.status, probe.signal, version.status]));
        const slow = await listHeldBackIds(F, 500);
        check('A10 the bound: with `git ls-remote` sleeping 20 s, listHeldBackIds(remote, 500) gives ok: false — not ok: true with an empty list',
          !!slow && slow.ok === false, show(slow));
        check('A10b and it says the remote did not answer, rather than reporting an empty answer',
          !!slow && typeof slow.error === 'string' && slow.error.trim().length > 0, show(slow));
      } finally {
        process.env[pathKey] = savedPath;
      }
    }

    // =========================================================================================
    // B — runQueue in endpoint mode: two tasks launch, two are skipped and left alone
    // =========================================================================================
    const b = await runCase('b-endpoint', {
      kind: 'F', endpoint: true, ready: [E['app-1'], E['app-2'], E['e-1'], E['app-4'], E['app-3']],
    });
    check('B1 runQueue resolves ok: true', !!b.res && b.res.ok === true, show(b.res));
    check('B2 only the two tasks with a held-back ref started a container, in queue order',
      same(b.execRecord, ['app-3', 'app-1']), show(b.execRecord));
    check('B3 run.json tasks holds exactly those two rows', same(taskIds(b.runJson), ['app-1', 'app-3']), show(taskIds(b.runJson)));
    check('B4 run.json skipped is app-4 then app-2 — queue order, not the order by id, each with the no-tests reason and its title',
      !!b.runJson && same(b.runJson.skipped, [skipEntry('app-4', R1), skipEntry('app-2', R1)]), show(b.runJson && b.runJson.skipped));
    check('B5 the epic is in neither array',
      !!b.runJson && !b.runJson.tasks.some((t) => t.issueId === 'e-1') && !b.runJson.skipped.some((s) => s.issueId === 'e-1'));
    check('B6 the remote was asked once and the queue read once: exactly one `ready` call',
      b.bdCalls.filter((c) => c[0] === 'ready').length === 1, show(b.bdCalls.filter((c) => c[0] === 'ready')));
    check('B7 a skipped task is left alone: no Beads call names app-2 or app-4',
      !b.bdCalls.some((c) => c.some((arg) => /(^|[^A-Za-z0-9-])(app-2|app-4)($|[^A-Za-z0-9-])/.test(String(arg)))),
      show(b.bdCalls));
    check('B8 no workspace was prepared for a skipped task: `bd memories` was called once per task that ran',
      b.bdCalls.filter((c) => c[0] === 'memories').length === 2, show(b.bdCalls.filter((c) => c[0] === 'memories').length));
    check('B9 the workspace root holds nothing for a skipped task', !b.wsEntries.some((n) => /^pipeline-app-[24]-/.test(n)), show(b.wsEntries));
    const bSkips = b.entries.filter((e) => e.message.startsWith('skipped '));
    check('B10 the log names each skipped task exactly once, at error level, traced to it, in queue order',
      same(bSkips.map((e) => [e.level, e.trace, e.message]),
        [['error', 'run-unit/app-4', `skipped app-4: ${R1}`], ['error', 'run-unit/app-2', `skipped app-2: ${R1}`]]), show(bSkips));
    check('B11 and that line is the only log entry traced to a skipped task',
      ['app-4', 'app-2'].every((id) => b.entries.filter((e) => e.trace === `run-unit/${id}`).length === 1),
      show(b.entries.filter((e) => /^run-unit\/app-[24]$/.test(e.trace)).map((e) => e.message)));
    const bStart = b.messages.findIndex((m) => m.startsWith('starting task'));
    check('B12 both skip lines come before the first task starts',
      bStart !== -1 && b.messages.indexOf(`skipped app-4: ${R1}`) < bStart && b.messages.indexOf(`skipped app-2: ${R1}`) < bStart,
      show([b.messages.indexOf(`skipped app-4: ${R1}`), b.messages.indexOf(`skipped app-2: ${R1}`), bStart]));
    check('B13 the queue-summary line still lists every ready task, including the ones skipped below',
      b.messages.some((m) => m.startsWith('ready queue: 4 task(s) — app-3, app-4, app-2, app-1')),
      show(b.messages.filter((m) => m.startsWith('ready queue'))));
    check('B14 no log message starts "held-back check failed"', !b.messages.some((m) => m.startsWith('held-back check failed')));
    check('B15 the root keys of run.json are the seven of a normal run plus `skipped`',
      !!b.runJson && same(Object.keys(b.runJson).sort(),
        ['concurrency', 'finishedAt', 'runId', 'skipped', 'startedAt', 'targetRepo', 'tasks']), show(b.runJson && Object.keys(b.runJson)));
    check('B16 startedAt is the value passed in and runId is the log\'s',
      !!b.runJson && b.runJson.startedAt === STARTED_AT && b.runJson.runId === 'run-unit', show(b.runJson && [b.runJson.runId, b.runJson.startedAt]));
    check('B17 the returned manifest deep-equals the file',
      !!b.res && same(JSON.parse(JSON.stringify(b.res.manifest)), b.runJson));
    check('B18 reportFile is report.md in log.dir and the file was written',
      !!b.res && path.resolve(b.res.reportFile) === path.resolve(path.join(b.logDir, 'report.md'))
      && typeof b.reportText === 'string' && b.reportText.length > 0, show(b.res && b.res.reportFile));
    check('B19 the log reports the drain and the report file',
      b.messages.includes('queue drained: app-3=stuck, app-1=stuck') && b.messages.includes(`run report: ${b.res.reportFile}`),
      show(b.messages.filter((m) => m.startsWith('queue drained') || m.startsWith('run report'))));

    // =========================================================================================
    // C — the check itself failed: every task skipped, for the OTHER reason
    // =========================================================================================
    const c = await runCase('c-missing-remote', {
      kind: 'missing', endpoint: true, ready: [E['app-1'], E['app-2'], E['e-1'], E['app-4'], E['app-3']],
    });
    check('C1 runQueue resolves ok: true — a failed check is a result to report, not a crashed run',
      !!c.res && c.res.ok === true, show(c.res));
    check('C2 every ready task is skipped, in queue order, with the check-failed reason',
      !!c.runJson && same(c.runJson.skipped, ['app-3', 'app-4', 'app-2', 'app-1'].map((id) => skipEntry(id, R2))),
      show(c.runJson && c.runJson.skipped));
    check('C3 the reason is NOT the no-tests one: a remote that could not be asked has said nothing, and saying it said "none" is the defect',
      !!c.runJson && !c.runJson.skipped.some((s) => s.reason === R1), show(c.runJson && c.runJson.skipped));
    check('C4 run.json tasks is empty and nothing ran', !!c.runJson && c.runJson.tasks.length === 0
      && c.execRecord.length === 0 && c.wsEntries.length === 0, show([c.runJson && c.runJson.tasks, c.execRecord, c.wsEntries]));
    check('C5 the Beads record holds exactly one call, `ready`',
      c.bdCalls.length === 1 && c.bdCalls[0][0] === 'ready', show(c.bdCalls));
    const cFailed = c.entries.filter((e) => e.message.startsWith('held-back check failed: '));
    check('C6 the log holds exactly one error-level message starting "held-back check failed: ", not traced to any task',
      cFailed.length === 1 && cFailed[0].level === 'error' && !/\/app-/.test(cFailed[0].trace), show(cFailed));
    const iFailed = c.messages.findIndex((m) => m.startsWith('held-back check failed: '));
    check('C7 every skip line comes after it',
      iFailed !== -1 && ['app-3', 'app-4', 'app-2', 'app-1'].every((id) => c.messages.indexOf(`skipped ${id}: ${R2}`) > iFailed));
    const gitMsg = cFailed.length ? cFailed[0].message.slice('held-back check failed: '.length).trim() : '';
    const parts = [gitMsg, ...gitMsg.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length >= 20)].filter(Boolean);
    const leaked = (text) => typeof text === 'string' && parts.some((x) => text.includes(x));
    check('C8 git\'s own message follows the prefix in the log and reaches neither run.json nor report.md',
      gitMsg.length > 0 && !leaked(c.runJsonText) && !leaked(c.reportText), show(gitMsg));
    check('C9 the root keys of run.json are the same seven as a normal run plus `skipped`',
      !!c.runJson && same(Object.keys(c.runJson).sort(),
        ['concurrency', 'finishedAt', 'runId', 'skipped', 'startedAt', 'targetRepo', 'tasks']), show(c.runJson && Object.keys(c.runJson)));

    // =========================================================================================
    // D — the remote answers with no held-back ref at all: still every task, but reason R1
    // =========================================================================================
    const d = await runCase('d-plain-remote', {
      kind: 'plain', endpoint: true, ready: [E['app-1'], E['app-2'], E['e-1'], E['app-4'], E['app-3']],
    });
    check('D1 every ready task is skipped with the no-tests reason, in queue order',
      !!d.runJson && same(d.runJson.skipped, ['app-3', 'app-4', 'app-2', 'app-1'].map((id) => skipEntry(id, R1))),
      show(d.runJson && d.runJson.skipped));
    check('D2 and this is not reported as a failed check', !d.messages.some((m) => m.startsWith('held-back check failed')),
      show(d.messages.filter((m) => m.startsWith('held-back check failed'))));
    check('D3 nothing ran and no Beads call names a skipped task',
      d.execRecord.length === 0 && !d.bdCalls.some((c2) => c2.some((arg) => /(^|[^A-Za-z0-9-])app-[1234]($|[^A-Za-z0-9-])/.test(String(arg)))),
      show(d.bdCalls));

    // =========================================================================================
    // E — nothing to skip, and default mode: the key is absent, not empty
    // =========================================================================================
    const e1 = await runCase('e-nothing-to-skip', { kind: 'F', endpoint: true, ready: [E['app-1'], E['app-3']] });
    check('E1 endpoint mode with every ready task held back: both ran and run.json has no own property `skipped`',
      same(e1.execRecord, ['app-3', 'app-1']) && !!e1.runJson && !own(e1.runJson, 'skipped'), show([e1.execRecord, e1.runJson && e1.runJson.skipped]));
    check('E2 and the returned manifest has no own property `skipped` either',
      !!e1.res && !!e1.res.manifest && !own(e1.res.manifest, 'skipped'));

    const e2 = await runCase('e-default-mode', { kind: 'F', endpoint: false, ready: [E['app-2']] });
    check('E3 default mode: a task with no held-back ref RUNS, and gets a row',
      same(e2.execRecord, ['app-2']) && same(taskIds(e2.runJson), ['app-2']), show([e2.execRecord, taskIds(e2.runJson)]));
    check('E4 default mode: neither run.json nor the returned manifest has an own property `skipped`',
      !!e2.runJson && !own(e2.runJson, 'skipped') && !!e2.res && !own(e2.res.manifest, 'skipped'));
    check('E5 default mode: the remote is not asked — no message starts "skipped " or "held-back check failed"',
      !e2.messages.some((m) => m.startsWith('skipped ') || m.startsWith('held-back check failed')),
      show(e2.messages.filter((m) => m.startsWith('skipped ') || m.startsWith('held-back check failed'))));

    const e3 = await runCase('e-default-missing-remote', { kind: 'missing', endpoint: false, ready: [E['app-1']] });
    check('E6 default mode with a remote that does not exist: the task still launches and fails on its own terms, nothing is skipped',
      !!e3.runJson && e3.runJson.tasks.length === 1 && e3.runJson.tasks[0].issueId === 'app-1'
      && !own(e3.runJson, 'skipped') && !e3.messages.some((m) => m.startsWith('held-back check failed')),
      show(e3.runJson && e3.runJson.tasks));

    // =========================================================================================
    // F — every reason the manifest can carry is declared by schemas/run.schema.json
    // =========================================================================================
    {
      const schema = JSON.parse(fs.readFileSync(path.join(ROOT, 'schemas', 'run.schema.json'), 'utf8'));
      const sk = (schema.properties || {}).skipped || {};
      const items = sk.items || {};
      const props = items.properties || {};
      check('F1 the root declares `skipped` as an array of closed objects requiring issueId and reason',
        sk.type === 'array' && items.type === 'object' && items.additionalProperties === false
        && Array.isArray(items.required) && items.required.includes('issueId') && items.required.includes('reason'),
        show([sk.type, items.type, items.additionalProperties, items.required]));
      check('F2 `skipped` is optional at the root', !Array.isArray(schema.required) || !schema.required.includes('skipped'));
      check('F3 reason is an enum of exactly the two reasons this file produced',
        !!props.reason && Array.isArray(props.reason.enum) && same([...props.reason.enum].sort(), [R1, R2].sort()), show(props.reason && props.reason.enum));
      const produced = [b, c, d].flatMap((r) => (r.runJson && r.runJson.skipped) || []);
      check('F4 every key of every `skipped` entry written above is declared',
        produced.length > 0 && produced.every((entry) => Object.keys(entry).every((k) => own(props, k))),
        show([...new Set(produced.flatMap((entry) => Object.keys(entry)))].filter((k) => !own(props, k))));
      check('F5 every reason written above is in the enum',
        produced.length > 0 && produced.every((entry) => (props.reason.enum || []).includes(entry.reason)),
        show([...new Set(produced.map((entry) => entry.reason))]));
      check('F6 the root and the task row are still closed',
        schema.additionalProperties === false && ((schema.properties.tasks || {}).items || {}).additionalProperties === false);
    }
  } catch (e) {
    check('the checker ran without throwing', false, e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : String(e));
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* best effort */ }
  }
  process.exit(failed);
})();
