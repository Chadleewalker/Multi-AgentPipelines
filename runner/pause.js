// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Rate-limit pause/resume — DESIGN.md §4.7, §7.
// A usage limit is a pause, never a failure. The runner parks the task, waits for the
// window (reset time when the container reported one, otherwise a probe on a fixed
// interval), then relaunches a FRESH container against the SAME workspace so
// /workspace/.run/status.json survives and the 3-attempt counter carries over.
//
// Two layers: waitForWindow is ONE wait, and createPauseGate (§7) is the run-level park
// that owns the single shared wait and the single cycle counter for the whole run.
//
// There are TWO probes, and which one a run uses is decided once by the same config key
// that decides every other endpoint-mode behaviour (§4.8): default mode asks Anthropic with
// a minimal `claude -p` call (probeHost), endpoint mode asks the run's one model endpoint
// with a plain HTTP request (probeEndpoint). `defaultProbe(cfg)` is that choice, and it is
// the only place in this file that knows about the mode (change-log row `model-endpoint`).
'use strict';
const { spawnSync } = require('child_process');
const http = require('http');
const https = require('https');
const { DEFAULTS } = require('./config');
const { runCommand } = require('./host-shell');

const MINUTE = 60 * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The probe runs on the HOST (§4.7): the host has the CLI and the token, and a probe
// needs no sandbox — it does nothing but ask whether the window has reopened.
function probeHost(token) {
  // PIPELINE_PROBE_CMD is a test seam (same idea as PIPELINE_AGENT_CMD): it replaces
  // the real CLI call so suites can exercise the probe path without burning the window.
  const stub = process.env.PIPELINE_PROBE_CMD;
  const r = stub
    ? runCommand(stub, { timeout: 2 * MINUTE })
    : spawnSync('claude', ['-p', 'ok', '--max-turns', '1'], {
      encoding: 'utf8',
      timeout: 2 * MINUTE,
      env: { ...process.env, CLAUDE_CODE_OAUTH_TOKEN: token || process.env.CLAUDE_CODE_OAUTH_TOKEN || '' },
    });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  if (r.status === 0) return { open: true };
  // Same signals as pipeline/entrypoint.sh's detection: the phrases, plus the JSON
  // api_error_status 429 ("session limit" is the current CLI's wording).
  if (/usage limit|rate.?limit|session limit|"api_error_status": ?429/i.test(out)) return { open: false };
  // Anything else (CLI missing, network hiccup) must not spin forever: treat as open
  // and let the relaunched container discover the truth.
  return { open: true, note: (out.split('\n')[0] || 'probe inconclusive').trim() };
}

// ---- the endpoint-mode probe (§4.7, last paragraph; change-log row `model-endpoint`) ----
// In endpoint mode there is no subscription window to ask about and no `claude` call to
// make: the only question is whether the one model route this run has is answering. So the
// probe is a plain HTTP request from the host to `modelEndpoint.url`, carrying NO
// credential — not the subscription token, not the endpoint key. That is not a convenience:
// an endpoint that refuses an unauthenticated request still ANSWERS, and an answer is the
// whole question, so sending a credential would buy nothing and put one on a wire the
// probe has no reason to put it on.
//
// Three properties, each of which is a way to get this wrong:
//
//   * EXACTLY ONE REQUEST, with no retry and no second request of another kind. A probe
//     that retried would turn one bounded wait into several, inside a loop whose only
//     bound is the run-level cycle cap.
//   * BOUNDED, at 10 seconds, and enforced TWICE — the socket's own inactivity timeout,
//     which covers an endpoint that accepts the connection and never answers, and a
//     wall-clock timer, which also covers a name lookup or a connect that never returns
//     (the socket timeout only starts once there is a socket). This probe runs inside the
//     run-level park, so a probe that hangs parks the whole run, not one task.
//   * DIRECT. Node's core http/https clients read no proxy environment variable, and
//     `agent: false` keeps the request off any globally-installed agent as well. The
//     container's one route out goes through the per-project proxy; the host's probe is
//     the host talking to the endpoint, and must not be re-aimed by an inherited
//     `HTTP_PROXY` that belongs to something else.
//
// ANY answer, whatever its status, means the window is open. The endpoint's own 429 is
// deliberately NOT classified the way `probeHost` classifies the CLI's output: a local
// model server's wording is not the subscription window's, and reading it as "still
// limited" would park a run on a message the pipeline does not own. NO answer at all is
// ALSO open, with a note saying why, because an inconclusive probe must never park a run
// forever (§4.7 states the accepted cost: a down endpoint reads as "resume", and the
// relaunched tasks then spend attempts, bounded by the attempt cap). The note is built
// from the host-and-port pair and a failure code and nothing else, so it cannot carry a
// credential even if the configured URL did.
const ENDPOINT_PROBE_TIMEOUT_MS = 10 * 1000;

const failureOf = (e) => (e && (e.code || e.message)) || 'no answer';

function probeEndpoint(url) {
  return new Promise((resolve) => {
    let settled = false;
    let timer = null;
    const done = (answer) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(answer);
    };
    let u = null;
    try { u = new URL(url); } catch (e) {
      // Config load already refuses an unusable address; a probe is not the place to start
      // parking runs over one, so this is inconclusive like any other no-answer.
      return done({ open: true, note: 'endpoint probe: the configured endpoint address is unusable' });
    }
    // `u.host` is the host-and-port pair — never the userinfo, never the query.
    const where = u.host;
    const noAnswer = (why) => done({ open: true, note: `endpoint probe: no answer from ${where} (${why})` });
    const lib = u.protocol === 'https:' ? https : http;
    let req = null;
    try {
      req = lib.request({
        protocol: u.protocol,
        hostname: u.hostname.replace(/^\[|\]$/g, ''),
        port: u.port || (u.protocol === 'https:' ? 443 : 80),
        path: `${u.pathname || '/'}${u.search || ''}`,
        method: 'GET',
        agent: false,
        timeout: ENDPOINT_PROBE_TIMEOUT_MS,
      });
    } catch (e) {
      return noAnswer(failureOf(e));
    }
    timer = setTimeout(() => {
      noAnswer(`no answer within ${ENDPOINT_PROBE_TIMEOUT_MS} ms`);
      req.destroy();
    }, ENDPOINT_PROBE_TIMEOUT_MS);
    if (typeof timer.unref === 'function') timer.unref();
    req.on('response', (res) => {
      res.resume(); // an answer is the whole question; the body is drained, never read
      done({ open: true });
      req.destroy();
    });
    req.on('timeout', () => {
      noAnswer(`no answer within ${ENDPOINT_PROBE_TIMEOUT_MS} ms`);
      req.destroy();
    });
    req.on('error', (e) => noAnswer(failureOf(e)));
    req.end();
  });
}

// Which probe a run uses is decided by its MODE, once, from the config — the same single
// key that decides every other endpoint-mode behaviour (§4.8). `probeHost` above is
// untouched: called with one argument it is byte-for-byte the probe it always was, and the
// `PIPELINE_PROBE_CMD` seam belongs to it alone. Endpoint mode does not consult that seam,
// because there is no CLI call for it to replace.
function defaultProbe(cfg) {
  const endpoint = cfg && cfg.modelEndpoint && cfg.modelEndpoint.url;
  if (!endpoint) return probeHost;
  return () => probeEndpoint(endpoint);
}

// How long to wait before the next relaunch attempt.
function waitPlan(status, cfg, now) {
  const resetAt = status && status.rateLimitResetAt ? Date.parse(status.rateLimitResetAt) : NaN;
  if (!Number.isNaN(resetAt)) {
    const ms = Math.max(0, resetAt - now) + 5000; // small cushion past the boundary
    return { kind: 'reset-time', ms, until: new Date(resetAt).toISOString() };
  }
  return { kind: 'probe', ms: cfg.probeIntervalMinutes * MINUTE };
}

// Park until the window reopens. Resolves one of exactly two shapes:
//
//   { resumed: true,  pauses: <the cycle count reached> }
//   { resumed: false, reason: <string> }        // NO count field — deliberately
//
// The cycle cap is the ONLY stop condition here: there is no deadline and no operator
// stop, whatever an earlier comment claimed. The failure branch carries no count because
// there is nothing new to report — the caller keeps whatever it already had rather than
// reading a field that is not there (which is how a run-level counter becomes NaN).
//
// The cap counts wait cycles for the WHOLE RUN, not for one call: on the reset-time path
// this returns after a single cycle, so the caller re-enters it once per pause and must
// hand back the cycles already spent via opts.spentCycles. Without that the counter
// restarts at 1 every pause and the stop condition can never fire — a container that keeps
// reporting a stale or already-elapsed reset time would relaunch forever. createPauseGate
// below is what holds that count now, once for the run rather than once per task.
async function waitForWindow(cfg, status, log, traceId, opts = {}) {
  const token = opts.token;
  const sleepFn = opts.sleepFn || sleep;
  const probe = opts.probeFn || defaultProbe(cfg);
  const now = opts.now || Date.now;
  // The default lives in config.js's DEFAULTS and nowhere else: a second copy here drifts
  // silently, and the cap is the only thing bounding the loop.
  const maxPauses = opts.maxPauses === undefined ? DEFAULTS.maxPauseCycles : opts.maxPauses;
  const spent = opts.spentCycles || 0;

  if (spent >= maxPauses) return { resumed: false, reason: `still rate-limited after ${spent} pause cycles` };

  for (let i = spent + 1; i <= maxPauses; i++) {
    const plan = waitPlan(status, cfg, now());
    if (plan.kind === 'reset-time') {
      log.info(traceId, `paused: waiting until reported reset ${plan.until} (${Math.round(plan.ms / MINUTE)}m)`);
    } else {
      log.info(traceId, `paused: no reset time reported; probing every ${cfg.probeIntervalMinutes}m (attempt ${i})`);
    }
    await sleepFn(plan.ms);

    if (plan.kind === 'reset-time') {
      log.info(traceId, 'reset time reached — resuming');
      return { resumed: true, pauses: i };
    }
    // Awaited, because the probe may be either shape: default mode's is synchronous (a
    // `spawnSync` of the CLI) and endpoint mode's is asynchronous (an HTTP request).
    // Awaiting a plain object yields that object, so this one line serves both — and an
    // injected `opts.probeFn` of either shape, which is what every existing suite hands in.
    const p = await probe(token);
    if (p.open) {
      log.info(traceId, `probe succeeded${p.note ? ` (${p.note})` : ''} — resuming`);
      return { resumed: true, pauses: i };
    }
    log.info(traceId, 'probe still rate-limited — continuing to wait');
  }
  return { resumed: false, reason: `still rate-limited after ${maxPauses} pause cycles` };
}

// ---- the run-level park (§7) --------------------------------------------------------
// A usage limit is a property of the SUBSCRIPTION WINDOW, not of a task. At concurrency
// > 1, N parked tasks each running their own pause loop are N uncoordinated sleeps against
// one shared window, each with its own cap. The gate makes the park RUN-LEVEL: one shared
// wait, one cycle counter for the whole run, and a pool that admits no NEW work while the
// window is closed.
//
// Four things it deliberately does NOT do:
//
//   * It never kills a live container. Park means "admit no new work", never "stop what is
//     running": killing a container discards agent work that may be minutes from finishing
//     and spends wall-clock budget for nothing, and a container whose window is genuinely
//     closed hits the limit and exits 20 by itself.
//   * It never extends a wait. A second exit 20 arriving while a wait is in flight JOINS
//     it, on the FIRST reporter's reset time. If the window is still closed when that wait
//     ends, the relaunched tasks exit 20 again and open a fresh wait — self-correcting,
//     and bounded by the run-level cap.
//   * It never opens a wait from admit(). Only a reported limit opens one; admission only
//     ever joins, refuses, or passes straight through.
//   * It never invents a cycle count. The count is read from `pauses` on a waitFn result
//     and from nowhere else, so a result carrying none (every resumed:false) leaves the
//     counter exactly as it was — not NaN, and not reset to zero.
//
// createPauseGate(cfg, log, opts) -> gate
//   opts.waitFn  defaults to waitForWindow above, called as
//                waitFn(cfg, status, log, traceId,
//                       { token, spentCycles, maxPauses, sleepFn, probeFn })
//   opts.token / opts.sleepFn / opts.probeFn are forwarded unchanged.
//   gate.reportLimit(status, traceId) -> {resumed, cycles, joined, exhausted?, reason?}
//   gate.admit(traceId)               -> boolean
//   gate.cycles / gate.exhausted / gate.waits
function createPauseGate(cfg, log, opts = {}) {
  const waitFn = opts.waitFn || waitForWindow;
  const maxPauses = (cfg && cfg.maxPauseCycles) || DEFAULTS.maxPauseCycles;

  // The ONE shared wait, while it is in flight. `token` identifies it so a wait that has
  // already been superseded cannot clear its successor's slot.
  let waitPromise = null;
  let waitToken = null;

  const gate = { cycles: 0, exhausted: false, waits: 0, reportLimit, admit };

  function openWait(status, traceId) {
    gate.waits += 1;
    const mine = {};
    waitToken = mine;
    const p = (async () => {
      let result;
      try {
        result = await waitFn(cfg, status, log, traceId, {
          token: opts.token,
          spentCycles: gate.cycles,
          maxPauses,
          sleepFn: opts.sleepFn,
          probeFn: opts.probeFn,
        });
      } catch (e) {
        // A wait that throws is a closed window we can no longer measure. Treat it as a
        // stop rather than as a resume: relaunching into an unknown window would burn the
        // attempt counter of every parked task at once.
        result = { resumed: false, reason: `the run-level pause wait threw — ${e && e.message ? e.message : e}` };
      }
      // Reopen the gate BEFORE settling, so a joiner that re-checks on resumption sees the
      // window open rather than the wait it just left.
      if (waitToken === mine) { waitToken = null; waitPromise = null; }
      if (result && Number.isFinite(result.pauses)) gate.cycles = result.pauses;
      if (!result || result.resumed !== true) {
        gate.exhausted = true;
        const reason = (result && typeof result.reason === 'string' && result.reason)
          || `the run-level pause wait did not resume after ${gate.cycles} cycle(s)`;
        log.error(traceId, `run-level park: no more waits this run — ${reason}`);
        return { resumed: false, cycles: gate.cycles, exhausted: true, reason };
      }
      log.info(traceId, `run-level park: the window reopened (${gate.cycles}/${maxPauses} wait cycles spent)`);
      return { resumed: true, cycles: gate.cycles };
    })();
    waitPromise = p;
    return p;
  }

  // The join decision is made SYNCHRONOUSLY on entry, before any await: N containers that
  // hit the limit in the same tick must find one wait between them, not N.
  function reportLimit(status, traceId) {
    if (gate.exhausted) {
      return Promise.resolve({
        resumed: false,
        cycles: gate.cycles,
        joined: false,
        exhausted: true,
        reason: `the run-level pause cap (${maxPauses} cycles) has already fired`,
      });
    }
    if (waitPromise) {
      log.info(traceId, 'rate limit: joining the run-level wait already in flight');
      return waitPromise.then((r) => ({ ...r, joined: true }));
    }
    if (gate.cycles >= maxPauses) {
      gate.exhausted = true;
      const reason = `still rate-limited after ${gate.cycles} run-level pause cycles (cap ${maxPauses})`;
      log.error(traceId, `run-level park: ${reason}`);
      return Promise.resolve({ resumed: false, cycles: gate.cycles, joined: false, exhausted: true, reason });
    }
    log.info(traceId, `rate limit: opening the run-level wait (${gate.cycles}/${maxPauses} cycles spent)`);
    return openWait(status, traceId).then((r) => ({ ...r, joined: false }));
  }

  // Exactly three states: open (admit at once), closed (hold until the shared wait ends,
  // then re-check), exhausted (refuse, for this caller and every later one).
  async function admit(traceId) {
    for (;;) {
      if (gate.exhausted) return false;
      const held = waitPromise;
      if (!held) return true;
      log.info(traceId, 'holding: the run-level rate-limit park is open — no new task launches');
      await held;
    }
  }

  return gate;
}

module.exports = { waitForWindow, waitPlan, probeHost, probeEndpoint, defaultProbe, createPauseGate };
