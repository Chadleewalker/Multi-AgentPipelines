// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Frozen acceptance test — repo-b6k: the `concurrency` cap is 8 when the run config names a
// model endpoint, and stays 3 when it does not (DESIGN.md 4.12 and 7, change-log row
// `endpoint-concurrency`).
//
// Docker-free and network-free: it loads configs through runner/config.js, drives the
// exported scheduler in-process, and writes one manifest to a scratch directory.
//
//   A1  with an endpoint, 4..8 load and win
//   A2  with an endpoint, 9 is refused, naming the field and the range 1 to 8
//   A3  [guard] the pool holds eight in flight at 8 and never more — by rendezvous
//   A4  [guard] 8 reaches run.json and the manifest still validates
//   A5  [guard] without an endpoint 1..3 load and 4 is refused, naming the range 1 to 3
//   A6  [guard] no `concurrency` loads as 1, with and without an endpoint
//   A7  [guard] the two existing suites pass
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..', '..');
let failed = 0;
function check(name, cond) {
  console.log(`${cond ? 'ok' : 'FAIL'} - ${name}`);
  if (!cond) failed = 1;
}
const read = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };

const SUBSCRIPTION_MAX = 3;   // unchanged by this task
const ENDPOINT_MAX = 8;       // the literal fixed by the spec
const GIVE_UP_MS = 10000;

let loadConfig = null;
try { ({ loadConfig } = require(path.join(ROOT, 'runner', 'config.js'))); } catch { /* reported below */ }
check('runner/config.js is requirable', typeof loadConfig === 'function');

const cfgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'accept-b6k-cfg-'));
// A name under the reserved .invalid top-level domain: it can never be a real machine.
const ENDPOINT = { url: 'https://models.example.invalid:4001', model: 'example-model' };
let n = 0;
function loaded(extra, withEndpoint) {
  n += 1;
  const p = path.join(cfgDir, `run.config.case-${n}.json`);
  fs.writeFileSync(p, JSON.stringify({
    targetRepoPath: 'C:/nonexistent', targetRepoRemote: 'https://example.invalid/r.git',
    image: 'unused:local', ...(withEndpoint ? { modelEndpoint: ENDPOINT } : {}), ...extra,
  }, null, 2));
  if (typeof loadConfig !== 'function') return { ok: false, message: 'config.js not loaded' };
  try { return { ok: true, cfg: loadConfig(p) }; } catch (e) { return { ok: false, message: e.message || '' }; }
}
const namesRange = (message, max) =>
  /concurrency/.test(message) && new RegExp(`\\b1 to ${max}\\b`).test(message);

// The fixture endpoint itself must be acceptable, or A1/A2 would prove nothing.
const base = loaded({}, true);
check('the fixture endpoint config loads (so the cases below test concurrency, not the endpoint)',
  base.ok && !!base.cfg.modelEndpoint);

// ---- A1 -----------------------------------------------------------------------------------
for (let value = SUBSCRIPTION_MAX + 1; value <= ENDPOINT_MAX; value += 1) {
  const r = loaded({ concurrency: value }, true);
  check(`A1 with an endpoint, concurrency ${value} loads and wins`, r.ok && r.cfg.concurrency === value);
}
for (const value of [1, 2, SUBSCRIPTION_MAX]) {
  const r = loaded({ concurrency: value }, true);
  check(`A1 with an endpoint, concurrency ${value} still loads`, r.ok && r.cfg.concurrency === value);
}

// ---- A2 -----------------------------------------------------------------------------------
{
  const over = loaded({ concurrency: ENDPOINT_MAX + 1 }, true);
  check(`A2 with an endpoint, concurrency ${ENDPOINT_MAX + 1} is refused at load time`, !over.ok);
  check(`A2 the refusal names concurrency and the range 1 to ${ENDPOINT_MAX}`,
    !over.ok && namesRange(over.message, ENDPOINT_MAX));
  for (const [label, bad] of [['zero', 0], ['negative', -1], ['fractional', 4.5], ['a string', '4'], ['null', null], ['far above', 64]]) {
    const r = loaded({ concurrency: bad }, true);
    check(`A2 with an endpoint, ${label} concurrency is refused, naming the field`,
      !r.ok && /concurrency/.test(r.message));
  }
}

// ---- A5 [guard] ---------------------------------------------------------------------------
for (const value of [1, 2, SUBSCRIPTION_MAX]) {
  const r = loaded({ concurrency: value }, false);
  check(`A5 [guard] without an endpoint, concurrency ${value} loads and wins`, r.ok && r.cfg.concurrency === value);
}
{
  const over = loaded({ concurrency: SUBSCRIPTION_MAX + 1 }, false);
  check(`A5 [guard] without an endpoint, concurrency ${SUBSCRIPTION_MAX + 1} is still refused`, !over.ok);
  check(`A5 [guard] the refusal names concurrency and the range 1 to ${SUBSCRIPTION_MAX}`,
    !over.ok && namesRange(over.message, SUBSCRIPTION_MAX));
  const top = loaded({ concurrency: ENDPOINT_MAX }, false);
  check(`A5 [guard] without an endpoint, concurrency ${ENDPOINT_MAX} is refused`, !top.ok && /concurrency/.test(top.message));
}
{
  let exported = null;
  try { exported = require(path.join(ROOT, 'runner', 'config.js')).MAX_CONCURRENCY; } catch { /* reported */ }
  check('A5 [guard] runner/config.js still exports MAX_CONCURRENCY as 3', exported === SUBSCRIPTION_MAX);
}

// ---- A6 [guard] ---------------------------------------------------------------------------
check('A6 [guard] no concurrency, no endpoint: loads as 1', (() => { const r = loaded({}, false); return r.ok && r.cfg.concurrency === 1; })());
check('A6 [guard] no concurrency, with an endpoint: loads as 1', base.ok && base.cfg.concurrency === 1);

// ---- A4 [guard] ---------------------------------------------------------------------------
{
  let schema = null;
  try { schema = JSON.parse(read(path.join(ROOT, 'schemas', 'run.schema.json'))); } catch { /* reported */ }
  const prop = schema && schema.properties && schema.properties.concurrency;
  check('A4 [guard] the manifest schema declares concurrency as an integer with no upper bound below 8',
    !!prop && prop.type === 'integer' && (prop.maximum === undefined || prop.maximum >= ENDPOINT_MAX));
  let writeManifest = null;
  try { ({ writeManifest } = require(path.join(ROOT, 'runner', 'report.js'))); } catch { /* reported */ }
  let onDisk = null;
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'accept-b6k-run-'));
  try {
    writeManifest(outDir, {
      runId: 'run-b6k-fixture', startedAt: '2026-12-03T00:00:00.000Z', finishedAt: '2026-12-03T00:01:00.000Z',
      targetRepo: 'https://example.invalid/r.git', concurrency: ENDPOINT_MAX, tasks: [{ issueId: 'i-1', outcome: 'done' }],
    });
    onDisk = JSON.parse(read(path.join(outDir, 'run.json')) || 'null');
  } catch { /* reported by the check */ }
  check(`A4 [guard] a manifest written at concurrency ${ENDPOINT_MAX} carries ${ENDPOINT_MAX} in run.json`,
    !!onDisk && onDisk.concurrency === ENDPOINT_MAX);
  try { fs.rmSync(outDir, { recursive: true, force: true }); } catch { /* disposable */ }
}

// ---- A3 [guard] ---------------------------------------------------------------------------
// The fixture cannot complete unless `need` tasks are in flight together: each announces
// itself and waits for the barrier, giving up after GIVE_UP_MS.
async function rendezvous(drainQueue, concurrency, need, total) {
  const issues = Array.from({ length: total }, (_, i) => ({ id: `b6k-${concurrency}-${i + 1}`, title: 'fixture', priority: i }));
  const gaveUp = [];
  let announced = 0; let inFlight = 0; let maxInFlight = 0; let release;
  const barrier = new Promise((r) => { release = r; });
  const taskFn = async (issue) => {
    inFlight += 1;
    if (inFlight > maxInFlight) maxInFlight = inFlight;
    announced += 1;
    if (announced >= need) release();
    let timer = null;
    const giveUp = new Promise((r) => { timer = setTimeout(() => r('gave-up'), GIVE_UP_MS); });
    const how = await Promise.race([barrier.then(() => 'rendezvous'), giveUp]);
    if (timer) clearTimeout(timer);
    if (how === 'gave-up') gaveUp.push(issue.id);
    inFlight -= 1;
    return { issueId: issue.id, outcome: 'done' };
  };
  const results = await drainQueue(issues, taskFn, concurrency);
  return { issues, results, gaveUp, maxInFlight };
}

async function a3() {
  const RUN_JS = path.join(ROOT, 'runner', 'run.js');
  const probe = spawnSync(process.execPath, ['-e', 'require(process.argv[1])', RUN_JS], { encoding: 'utf8', timeout: 30000 });
  let drainQueue = null;
  if (probe.status === 0) { try { ({ drainQueue } = require(RUN_JS)); } catch { /* reported */ } }
  check('A3 [guard] runner/run.js exports drainQueue', typeof drainQueue === 'function');
  if (typeof drainQueue !== 'function') return;

  const wide = await rendezvous(drainQueue, ENDPOINT_MAX, ENDPOINT_MAX, ENDPOINT_MAX + 3);
  check(`A3 [guard] the drain completes at concurrency ${ENDPOINT_MAX}`, wide.results.length === wide.issues.length);
  check('A3 [guard] no task gave up: eight really were in flight together', wide.gaveUp.length === 0);
  check(`A3 [guard] in-flight peaked at exactly ${ENDPOINT_MAX}`, wide.maxInFlight === ENDPOINT_MAX);
  check('A3 [guard] results are in ready-queue order',
    wide.results.map((r) => r && r.issueId).join(',') === wide.issues.map((i) => i.id).join(','));

  // The discriminating half: the same fixture one short of eight cannot rendezvous.
  const narrow = await rendezvous(drainQueue, ENDPOINT_MAX - 1, ENDPOINT_MAX, ENDPOINT_MAX + 3);
  check(`A3 [guard] the same fixture at concurrency ${ENDPOINT_MAX - 1} records the give-up marker`, narrow.gaveUp.length > 0);
}

// ---- A7 [guard] ---------------------------------------------------------------------------
function a7() {
  for (const suite of ['test-concurrency.sh', 'test-pause-gate.sh']) {
    const r = spawnSync('sh', [path.join(ROOT, 'scripts', suite)], { cwd: ROOT, encoding: 'utf8', timeout: 300000 });
    check(`A7 [guard] scripts/${suite} passes`, r.status === 0);
  }
}

a3().then(a7).catch((e) => { check(`the test ran to the end (${e && e.message})`, false); }).finally(() => {
  try { fs.rmSync(cfgDir, { recursive: true, force: true }); } catch { /* disposable */ }
  process.exit(failed);
});
