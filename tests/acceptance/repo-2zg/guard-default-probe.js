#!/usr/bin/env node
// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Frozen acceptance test — repo-2zg, criterion 3 [guard]: without `cfg.modelEndpoint` the
// rate-limit probe is exactly the current one (DESIGN.md §4.7; change-log row
// `model-endpoint`). Criteria 1 and 2 live in endpoint-probe.js.
//
// A GUARD: green at the fork point by design, and it must stay green. Every expected value
// below is a literal written from reading runner/pause.js as it stands before the task —
// the command, its arguments, the timeout, where the credential goes, and the three answer
// classes. Nothing here computes "before" by calling the code it guards.
//
// THE REAL `claude` IS NEVER EXECUTED. Every child_process entry point is wrapped BEFORE
// runner/pause.js is required; a call whose command is `claude` is recorded and answered
// from a script this file controls. Executing it would spend a real model call. Plain Node,
// Docker-free, no network at all.
'use strict';
const path = require('path');
const cp = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const PAUSE_JS = path.join(ROOT, 'runner', 'pause.js');

let failed = 0;
function check(name, cond) {
  console.log(`${cond ? 'ok' : 'FAIL'} - ${name}`);
  if (!cond) failed = 1;
}
function bail(what, e) {
  console.log(`FAIL - harness: ${what} — ${e && e.message ? e.message : e}`);
  process.exit(1);
}
process.on('uncaughtException', (e) => bail('uncaught exception', e));
process.on('unhandledRejection', (e) => bail('unhandled rejection', e));

// ---- environment: strip what the fixture must not inherit ----------------------------
// PIPELINE_PROBE_CMD in particular: it is the suite seam that REPLACES the CLI call, and a
// value inherited from the caller would make every check below measure the stub.
for (const k of Object.keys(process.env)) {
  if (/^(PIPELINE_|GIT_|ANTHROPIC_|CLAUDE_)/i.test(k) || /^RUN_DIR$/i.test(k)) delete process.env[k];
}

// ---- the `claude` interceptor, with scripted answers ---------------------------------
const STUB_MARK = 'stub: claude not executed';
const claudeCalls = [];
const script = [];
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
      const opts = Array.isArray(rest[0]) ? rest[1] : rest[0];
      claudeCalls.push({ fn, command, args, opts: opts && typeof opts === 'object' ? opts : {} });
      if (fn === 'spawnSync') {
        const next = script.length ? script.shift() : { status: 1, stdout: '', stderr: STUB_MARK };
        return { signal: null, pid: 0, stdout: '', stderr: '', ...next };
      }
      throw new Error(STUB_MARK);
    }
    return real[fn].call(cp, command, ...rest);
  };
}

const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
function withTimeout(promise, ms, what) {
  let timer;
  const cap = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not settle within ${ms}ms`)), ms);
  });
  return Promise.race([promise, cap]).finally(() => clearTimeout(timer));
}

(async () => {
  let pausemod = null;
  try { pausemod = require(PAUSE_JS); } catch { /* reported below */ }
  check('C3: runner/pause.js is requirable', pausemod !== null);
  const probeHost = pausemod && pausemod.probeHost;
  const waitForWindow = pausemod && pausemod.waitForWindow;
  check('C3: runner/pause.js exports probeHost', typeof probeHost === 'function');
  check('C3: runner/pause.js exports waitForWindow', typeof waitForWindow === 'function');
  if (typeof probeHost !== 'function' || typeof waitForWindow !== 'function') return;

  // Called with ONE argument, exactly as waitForWindow calls it today.
  const probe = async (answer, token) => {
    claudeCalls.length = 0;
    script.length = 0;
    if (answer) script.push(answer);
    const result = await withTimeout(Promise.resolve().then(() => probeHost(token)), 60000, 'probeHost');
    return { result, calls: claudeCalls.slice() };
  };

  // ===================================================================================
  // C3 — the command, its arguments, the timeout and the credential
  // ===================================================================================
  process.env.CLAUDE_CODE_OAUTH_TOKEN = 'tok-from-environment';
  const first = await probe({ status: 0, stdout: 'ok\n', stderr: '' }, 'tok-A');
  check('C3: probeHost(token) makes exactly one child-process call', first.calls.length === 1);
  const call = first.calls[0] || { opts: {} };
  check('C3: that call is a spawnSync', call.fn === 'spawnSync');
  check('C3: the command is `claude`', call.command === 'claude');
  check('C3: the arguments are -p ok --max-turns 1', same(call.args, ['-p', 'ok', '--max-turns', '1']));
  check('C3: the timeout is 120000 ms', call.opts.timeout === 120000);
  check('C3: the passed token is the credential, under CLAUDE_CODE_OAUTH_TOKEN, and wins over the environment\'s',
    !!call.opts.env && call.opts.env.CLAUDE_CODE_OAUTH_TOKEN === 'tok-A');
  check('C3: exit status 0 is { open: true } with no note', same(first.result, { open: true }));

  const fallback = await probe({ status: 0, stdout: '', stderr: '' }, undefined);
  check('C3: with no token passed, the credential is the environment\'s CLAUDE_CODE_OAUTH_TOKEN',
    fallback.calls.length === 1 && !!fallback.calls[0].opts.env
    && fallback.calls[0].opts.env.CLAUDE_CODE_OAUTH_TOKEN === 'tok-from-environment');
  delete process.env.CLAUDE_CODE_OAUTH_TOKEN;

  // ===================================================================================
  // C3 — the three answer classes
  // ===================================================================================
  // Class 1, open: exit status 0 — asserted above, and here with limit wording in the
  // output, which a zero exit outranks.
  const zeroWithWording = await probe({ status: 0, stdout: 'usage limit\n', stderr: '' }, 'tok-A');
  check('C3: exit status 0 is { open: true } even when the output mentions a usage limit',
    same(zeroWithWording.result, { open: true }));

  // Class 2, still limited: a non-zero exit whose output carries one of the limit signals.
  const limited = [
    ['"usage limit" on stdout', { status: 1, stdout: 'Claude usage limit reached\n', stderr: '' }],
    ['"rate limit" on stderr', { status: 1, stdout: '', stderr: 'Error: rate limit exceeded\n' }],
    ['"Rate-Limit", hyphenated and capitalised', { status: 1, stdout: 'Rate-Limit hit\n', stderr: '' }],
    ['"session limit"', { status: 1, stdout: 'You have hit your session limit\n', stderr: '' }],
    ['"api_error_status": 429', { status: 1, stdout: '{"is_error":true,"api_error_status": 429}\n', stderr: '' }],
    ['"api_error_status":429 with no space', { status: 2, stdout: '{"is_error":true,"api_error_status":429}\n', stderr: '' }],
  ];
  for (const [label, answer] of limited) {
    const r = await probe(answer, 'tok-A');
    check(`C3: a non-zero exit with ${label} is { open: false }`, same(r.result, { open: false }));
  }

  // Class 3, inconclusive: any other non-zero exit is open, with the first output line as
  // the note — so a missing CLI or a network hiccup can never park the run forever.
  const other = await probe({ status: 1, stdout: '  boom: something unrelated  \nsecond line\n', stderr: 'third\n' }, 'tok-A');
  check('C3: a non-zero exit with unrelated output is { open: true, note: <first line, trimmed> }',
    same(other.result, { open: true, note: 'boom: something unrelated' }));
  const fromStderr = await probe({ status: 127, stdout: '', stderr: 'claude: command not found\n' }, 'tok-A');
  check('C3: the note is taken from stderr when stdout is empty',
    same(fromStderr.result, { open: true, note: 'claude: command not found' }));
  const silent = await probe({ status: null, stdout: '', stderr: '' }, 'tok-A');
  check('C3: a failed call with no output at all is { open: true, note: "probe inconclusive" }',
    same(silent.result, { open: true, note: 'probe inconclusive' }));

  // ===================================================================================
  // C3 — waitForWindow in default mode still uses that probe, once per cycle
  // ===================================================================================
  // No probeFn, no modelEndpoint, a status with no reset time. The first probe answers
  // "still limited", the second "open": two cycles, two `claude` calls, no more.
  claudeCalls.length = 0;
  script.length = 0;
  script.push({ status: 1, stdout: 'usage limit reached\n', stderr: '' });
  script.push({ status: 0, stdout: 'ok\n', stderr: '' });
  const lines = [];
  const rec = (...parts) => { lines.push(parts.map(String).join(' ')); };
  const log = { info: rec, error: rec, warn: rec, debug: rec };
  const sleeps = [];
  const cfg = { probeIntervalMinutes: 15, maxPauseCycles: 96 };
  let result = null;
  let error = null;
  try {
    result = await withTimeout(
      Promise.resolve().then(() => waitForWindow(cfg, {}, log, 'trace-2zg-guard', {
        sleepFn: async (ms) => { sleeps.push(ms); },
        token: 'tok-B',
      })),
      60000, 'waitForWindow',
    );
  } catch (e) { error = e; }
  check('C3: default-mode waitForWindow settles without throwing', error === null);
  check('C3: default-mode waitForWindow resolves { resumed: true, pauses: 2 } after limited-then-open',
    same(result, { resumed: true, pauses: 2 }));
  check('C3: default-mode waitForWindow ran `claude` exactly once per cycle (2 calls for 2 cycles)',
    claudeCalls.length === 2);
  check('C3: every one of those calls is the same command, arguments and timeout',
    claudeCalls.length === 2 && claudeCalls.every((c) => c.fn === 'spawnSync' && c.command === 'claude'
      && same(c.args, ['-p', 'ok', '--max-turns', '1']) && c.opts.timeout === 120000));
  check('C3: every one of those calls carries the token handed to waitForWindow',
    claudeCalls.length === 2 && claudeCalls.every((c) => !!c.opts.env && c.opts.env.CLAUDE_CODE_OAUTH_TOKEN === 'tok-B'));
  check('C3: each cycle sleeps the configured probe interval (900000 ms)', same(sleeps, [900000, 900000]));
  check('C3: the log reads "still rate-limited" once, then "probe succeeded — resuming" with no note',
    lines.filter((l) => /probe still rate-limited — continuing to wait/.test(l)).length === 1
    && lines.filter((l) => /probe succeeded — resuming/.test(l)).length === 1);
})().then(() => process.exit(failed ? 1 : 0), (e) => bail('the test body threw', e));
