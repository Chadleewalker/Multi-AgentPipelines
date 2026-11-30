#!/usr/bin/env node
// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Frozen acceptance test — repo-2zg: in endpoint mode the rate-limit probe contacts the
// model endpoint, not Anthropic (DESIGN.md §4.7, last paragraph; change-log row
// `model-endpoint`). Serves criteria 1 and 2; criterion 3 (the default-mode guard) lives in
// guard-default-probe.js. Written before implementation, from the spec alone. Plain Node,
// Docker-free, no model call, no network beyond 127.0.0.1.
//
// WHAT IS DRIVEN. The real runner/pause.js `waitForWindow(cfg, status, log, traceId, opts)`
// with NO opts.probeFn, a status carrying no reset time (so the probe path is taken), an
// instant opts.sleepFn, and a hand-built cfg that carries `modelEndpoint`. No new probeHost
// signature is pinned: how the default probe learns the endpoint is the implementer's
// choice. The run-level gate is driven once too, through createPauseGate with no waitFn.
//
// THREE THINGS THIS FILE DOES ON PURPOSE:
//
//   * THE RECORDING SERVER IS A SEPARATE PROCESS. The probe may be made synchronously
//     (a spawnSync of a child) or asynchronously; a server living in this process could
//     never answer a synchronous probe, because this process's event loop would be blocked
//     waiting for it. The server appends one JSON line per request to a file BEFORE it
//     answers, so the record is on disk by the time any probe has its answer.
//   * THE REAL `claude` IS NEVER EXECUTED — not by a correct implementation and not at the
//     fork point either, where the endpoint cfg is ignored and today's probe runs. Every
//     child_process entry point is wrapped BEFORE runner/pause.js is required; a call whose
//     command is `claude` is recorded and answered by a stub. Executing it would spend a
//     real model call.
//   * 127.0.0.1 IS HANDED IN DIRECTLY. Config LOAD refuses same-machine addresses for real
//     runs; this file never loads a config, it builds the object, which is the only way to
//     prove a real request without Docker.
//
// The one place a duration is asserted is "no response": the probe must give up (the spec
// bounds it at 10 seconds) and the bounds asserted here are generous. In the hang case the
// server itself drops the connection after 25 seconds, so an implementation with no bound
// of its own goes red on the clock instead of hanging this file.
'use strict';
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const cp = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const PAUSE_JS = path.join(ROOT, 'runner', 'pause.js');

let failed = 0;
function check(name, cond) {
  console.log(`${cond ? 'ok' : 'FAIL'} - ${name}`);
  if (!cond) failed = 1;
}

// ---- environment: strip what the fixture must not inherit, then plant ----------------
// HTTP_PROXY / HTTPS_PROXY / NO_PROXY are left exactly as found: inside a task container
// NO_PROXY already names 127.0.0.1, and an implementation that shells out must still reach
// the recording server.
for (const k of Object.keys(process.env)) {
  if (/^(PIPELINE_|GIT_|ANTHROPIC_|CLAUDE_)/i.test(k) || /^RUN_DIR$/i.test(k)) delete process.env[k];
}
const SUBSCRIPTION_TOKEN = 'fixture-subscription-token-not-real';
const ENDPOINT_KEY = 'fixture-endpoint-key-not-real';
const ANTHROPIC_KEY = 'fixture-anthropic-key-not-real';
const OPTS_TOKEN = 'fixture-opts-token-not-real';
const PLANTED = [SUBSCRIPTION_TOKEN, ENDPOINT_KEY, ANTHROPIC_KEY, OPTS_TOKEN];
process.env.CLAUDE_CODE_OAUTH_TOKEN = SUBSCRIPTION_TOKEN;
process.env.PIPELINE_ENDPOINT_KEY = ENDPOINT_KEY;
process.env.ANTHROPIC_API_KEY = ANTHROPIC_KEY;

// ---- the `claude` interceptor --------------------------------------------------------
// Installed on the child_process module object before runner/pause.js (and through it
// runner/host-shell.js) destructures from it. Everything that is not `claude` passes
// straight through, so a synchronous implementation that spawns node or curl still works.
const STUB_MARK = 'stub: claude not executed';
const claudeCalls = [];
const real = {};
function looksLikeClaude(command, args) {
  const cmd = String(command || '');
  const base = cmd.replace(/^.*[\\/]/, '').replace(/\.(exe|cmd|bat|ps1)$/i, '').toLowerCase();
  if (base === 'claude') return true;
  const line = [cmd].concat(Array.isArray(args) ? args.map(String) : []).join(' ');
  return /(^|[\s"'\\/;&|(])claude(\.exe|\.cmd)?["']?\s+-p(\s|$)/i.test(line) || /^\s*claude(\s|$)/i.test(line);
}
for (const fn of ['spawnSync', 'spawn', 'execFileSync', 'execSync', 'exec', 'execFile']) {
  real[fn] = cp[fn];
  cp[fn] = function wrapped(command, ...rest) {
    const args = Array.isArray(rest[0]) ? rest[0] : [];
    if (looksLikeClaude(command, args)) {
      claudeCalls.push({ fn, command: String(command), args });
      if (fn === 'spawnSync') return { status: 1, signal: null, stdout: '', stderr: STUB_MARK, output: [null, '', STUB_MARK], pid: 0 };
      throw new Error(STUB_MARK);
    }
    return real[fn].call(cp, command, ...rest);
  };
}

// ---- the recording server (a separate process) ---------------------------------------
// argv: <record file> <mode file>. The mode file holds the status to answer with, or the
// word `hang`. One JSON line per request, appended synchronously before any answer.
const SERVER_SRC = `'use strict';
const fs = require('fs');
const http = require('http');
const recordFile = process.argv[2];
const modeFile = process.argv[3];
const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    let mode = '200';
    try { mode = fs.readFileSync(modeFile, 'utf8').trim(); } catch (e) { /* default */ }
    fs.appendFileSync(recordFile, JSON.stringify({
      method: req.method,
      url: req.url,
      headers: req.headers,
      rawHeaders: req.rawHeaders,
      body: Buffer.concat(chunks).toString('utf8'),
      localPort: req.socket.localPort,
      mode,
    }) + '\\n');
    if (mode === 'hang') {
      const t = setTimeout(() => { try { req.socket.destroy(); } catch (e) { /* gone */ } }, 25000);
      t.unref();
      return;
    }
    const status = Number(mode) || 200;
    // The 429 body deliberately reads like a usage limit: any response means open, and a
    // probe that classified the endpoint's text the way the CLI's output is classified
    // would call this one closed.
    const body = status === 429
      ? '{"type":"error","error":{"type":"rate_limit_error","message":"usage limit reached; rate limit"},"api_error_status": 429}'
      : '{"fixture":"repo-2zg","status":' + status + '}';
    res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), connection: 'close' });
    res.end(body);
  });
});
server.listen(0, '127.0.0.1', () => { process.stdout.write(String(server.address().port) + '\\n'); });
`;

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'repo-2zg-endpoint-'));
const SERVER_JS = path.join(TMP, 'server.js');
const RECORD = path.join(TMP, 'requests.jsonl');
const MODE = path.join(TMP, 'mode.txt');
fs.writeFileSync(SERVER_JS, SERVER_SRC);
fs.writeFileSync(RECORD, '');
fs.writeFileSync(MODE, '200');

let serverChild = null;
function cleanup() {
  if (serverChild) { try { serverChild.kill(); } catch { /* already gone */ } serverChild = null; }
  try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* best effort */ }
}
process.on('exit', cleanup);
function bail(what, e) {
  console.log(`FAIL - harness: ${what} — ${e && e.message ? e.message : e}`);
  cleanup();
  process.exit(1);
}
process.on('uncaughtException', (e) => bail('uncaught exception', e));
process.on('unhandledRejection', (e) => bail('unhandled rejection', e));

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function withTimeout(promise, ms, what) {
  let timer;
  const cap = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not settle within ${ms}ms`)), ms);
  });
  return Promise.race([promise, cap]).finally(() => clearTimeout(timer));
}

function startServer() {
  return new Promise((resolve, reject) => {
    const child = real.spawn.call(cp, process.execPath, [SERVER_JS, RECORD, MODE], {
      stdio: ['ignore', 'pipe', 'inherit'],
      windowsHide: true,
    });
    serverChild = child;
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += d.toString();
      const m = /^(\d+)\r?\n/.exec(buf);
      if (m) resolve(Number(m[1]));
    });
    child.on('error', reject);
    child.on('exit', (code) => reject(new Error(`recording server exited early (${code})`)));
  });
}

function records() {
  return fs.readFileSync(RECORD, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean).map((l) => JSON.parse(l));
}

// A port on which nothing listens: bind, read the port, close.
function deadPort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

function makeCfg(port) {
  return {
    probeIntervalMinutes: 15,
    maxPauseCycles: 96,
    modelEndpoint: {
      url: `http://127.0.0.1:${port}`,
      model: 'fixture-local-model',
      streamIdleTimeoutMs: 1800000,
      byteStreamIdleTimeoutMs: 1800000,
    },
  };
}

function makeLog() {
  const lines = [];
  const rec = (level) => (...parts) => { lines.push(`${level} ${parts.map(String).join(' ')}`); };
  return { lines, info: rec('info'), error: rec('error'), warn: rec('warn'), debug: rec('debug') };
}

// One driven wait. Everything observable about it comes back as plain data.
async function drive(call) {
  const before = records().length;
  claudeCalls.length = 0;
  const log = makeLog();
  const sleeps = [];
  // Every scenario here is settled by its FIRST probe. A probe that answers "still
  // limited" would otherwise loop to the 96-cycle cap, and where each probe is a
  // synchronous ten-second wait that is a quarter of an hour this file could not interrupt.
  // So the fourth sleep throws: the wait rejects, and the checks below report it.
  const sleepFn = async (ms) => {
    sleeps.push(ms);
    if (sleeps.length > 3) throw new Error('fixture: a fourth wait cycle was started — the first probe should have settled it');
  };
  const t0 = Date.now();
  let result = null;
  let error = null;
  try {
    result = await withTimeout(Promise.resolve().then(() => call(log, sleepFn)), 90000, 'the wait');
  } catch (e) {
    error = e;
  }
  const ms = Date.now() - t0;
  // Let a trailing second request land before counting. Generous, and only ever waits.
  await wait(300);
  return { result, error, ms, sleeps, lines: log.lines, requests: records().slice(before), claude: claudeCalls.slice() };
}

const containsPlanted = (text) => PLANTED.some((s) => String(text).includes(s));

(async () => {
  let pausemod = null;
  try { pausemod = require(PAUSE_JS); } catch { /* reported below */ }
  check('C1: runner/pause.js is requirable', pausemod !== null);
  const waitForWindow = pausemod && pausemod.waitForWindow;
  const createPauseGate = pausemod && pausemod.createPauseGate;
  check('C1: runner/pause.js exports waitForWindow', typeof waitForWindow === 'function');
  check('C1: runner/pause.js exports createPauseGate', typeof createPauseGate === 'function');
  if (typeof waitForWindow !== 'function' || typeof createPauseGate !== 'function') return;

  const port = await withTimeout(startServer(), 20000, 'the recording server start');
  const cfg = makeCfg(port);
  const viaWait = (c) => (log, sleepFn) => waitForWindow(c, {}, log, 'trace-2zg', { sleepFn, token: OPTS_TOKEN });

  // ===================================================================================
  // C1 — one request, to the configured address, carrying no credential, and no `claude`
  // ===================================================================================
  fs.writeFileSync(MODE, '200');
  const a = await drive(viaWait(cfg));
  check('C1: the wait settles without throwing', a.error === null);
  check('C1: endpoint mode resolves { resumed: true, pauses: 1 }',
    !!a.result && a.result.resumed === true && a.result.pauses === 1);
  check('C1: one wait cycle was slept, for the configured probe interval (900000 ms)',
    a.sleeps.length === 1 && a.sleeps[0] === 900000);
  check('C1: the recording server saw EXACTLY ONE request', a.requests.length === 1);
  const req = a.requests[0] || null;
  check('C1: the request arrived at the configured port', !!req && req.localPort === port);
  check('C1: the request\'s Host header names the configured host and port',
    !!req && req.headers && req.headers.host === `127.0.0.1:${port}`);
  check('C1: no header value carries the subscription token, the endpoint key, the API key or the passed-in token',
    !!req && !containsPlanted(JSON.stringify(req.headers)) && !containsPlanted(JSON.stringify(req.rawHeaders)));
  check('C1: no part of the request URL carries any of them', !!req && !containsPlanted(req.url));
  check('C1: the request body carries none of them', !!req && !containsPlanted(req.body));
  check('C1: the request has no authorization header', !!req && req.headers && !('authorization' in req.headers));
  check('C1: the request has no x-api-key header', !!req && req.headers && !('x-api-key' in req.headers));
  check('C1: no `claude` command was run', a.claude.length === 0);

  // The same thing through the run-level gate, built with NO waitFn and NO probeFn, so the
  // gate's default wait and that wait's default probe are both the real ones.
  fs.writeFileSync(MODE, '200');
  let gate = null;
  const g = await drive((log, sleepFn) => {
    gate = createPauseGate(cfg, log, { token: OPTS_TOKEN, sleepFn });
    return gate.reportLimit({}, 'trace-2zg-gate');
  });
  check('C1: through createPauseGate, reportLimit settles without throwing', g.error === null);
  check('C1: through createPauseGate, reportLimit resolves resumed: true with cycles: 1, not joined',
    !!g.result && g.result.resumed === true && g.result.cycles === 1 && g.result.joined === false);
  check('C1: through createPauseGate, the gate opened one wait and counted one cycle',
    !!gate && gate.waits === 1 && gate.cycles === 1 && gate.exhausted === false);
  check('C1: through createPauseGate, the server saw EXACTLY ONE request', g.requests.length === 1);
  check('C1: through createPauseGate, that request carries no planted credential and no credential header',
    g.requests.length === 1 && !containsPlanted(JSON.stringify(g.requests[0]))
    && !('authorization' in g.requests[0].headers) && !('x-api-key' in g.requests[0].headers));
  check('C1: through createPauseGate, no `claude` command was run', g.claude.length === 0);

  // ===================================================================================
  // C2 — any response means open
  // ===================================================================================
  for (const status of ['200', '401', '429', '500']) {
    fs.writeFileSync(MODE, status);
    const r = await drive(viaWait(cfg));
    check(`C2: an HTTP ${status} answer resolves { resumed: true, pauses: 1 }`,
      r.error === null && !!r.result && r.result.resumed === true && r.result.pauses === 1);
    check(`C2: an HTTP ${status} answer was reached after EXACTLY ONE request`,
      r.requests.length === 1 && r.requests[0].mode === status);
    check(`C2: an HTTP ${status} answer ran no \`claude\` command`, r.claude.length === 0);
    check(`C2: an HTTP ${status} answer logs a resume, never "still rate-limited"`,
      r.lines.some((l) => /probe succeeded/.test(l)) && !r.lines.some((l) => /still rate-limited/.test(l)));
  }

  // ===================================================================================
  // C2 — no response means open, with a note
  // ===================================================================================
  // (a) connection refused: nothing listens on the configured port.
  const dead = await withTimeout(deadPort(), 20000, 'finding a dead port');
  const d = await drive(viaWait(makeCfg(dead)));
  const NOTE = /probe succeeded \((.+)\)/;
  const noteOf = (lines) => { const hit = lines.map((l) => NOTE.exec(l)).find(Boolean); return hit ? hit[1] : null; };
  check('C2: connection refused resolves { resumed: true, pauses: 1 }',
    d.error === null && !!d.result && d.result.resumed === true && d.result.pauses === 1);
  check('C2: connection refused resolves within 15 seconds', d.ms < 15000);
  check('C2: connection refused ran no `claude` command', d.claude.length === 0);
  check('C2: connection refused logs "probe succeeded (<note>) — resuming" with a non-empty note',
    d.lines.some((l) => /probe succeeded \(.+\) — resuming/.test(l)));
  // Today's probe already writes a note when the CLI fails, so the note must be the
  // endpoint probe's own and not the interceptor's text passed through.
  check('C2: the connection-refused note is the endpoint probe\'s own, not the `claude` probe\'s',
    noteOf(d.lines) !== null && !noteOf(d.lines).includes(STUB_MARK));
  check('C2: the connection-refused note carries no planted credential', !containsPlanted(d.lines.join('\n')));
  check('C2: connection refused sent nothing to the recording server', d.requests.length === 0);

  // (b) a timeout: the endpoint accepts the request and never answers. The spec bounds the
  // probe at 10 seconds; 20 is asserted. The server drops the connection itself at 25.
  fs.writeFileSync(MODE, 'hang');
  const h = await drive(viaWait(cfg));
  check('C2: an endpoint that never answers resolves { resumed: true, pauses: 1 }',
    h.error === null && !!h.result && h.result.resumed === true && h.result.pauses === 1);
  check('C2: an endpoint that never answers is given up on within 20 seconds (spec: at most 10)', h.ms < 20000);
  check('C2: an endpoint that never answers was sent EXACTLY ONE request',
    h.requests.length === 1 && h.requests[0].mode === 'hang');
  check('C2: an endpoint that never answers ran no `claude` command', h.claude.length === 0);
  check('C2: an endpoint that never answers logs "probe succeeded (<note>) — resuming" with a non-empty note',
    h.lines.some((l) => /probe succeeded \(.+\) — resuming/.test(l))
    && noteOf(h.lines) !== null && !noteOf(h.lines).includes(STUB_MARK));
})().then(() => {
  cleanup();
  process.exit(failed ? 1 : 0);
}, (e) => bail('the test body threw', e));
