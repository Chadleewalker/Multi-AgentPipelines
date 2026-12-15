// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Which issues have a held-back set on the remote — DESIGN.md §4.4 and §4.11, change-log
// row `held-back-tests`.
//
// One question, asked of the remote and nothing else: which refs exist under
// `refs/pipeline/heldback/`. The answer decides, in endpoint mode, which ready tasks the
// runner is willing to launch at all (§4.12) — a task whose held-back set does not exist
// cannot be judged by one, and a run that paid for an endpoint to produce work nobody can
// check is work for no answer.
//
// Deterministic scaffolding: no LLM, and no decision that is not a comparison (hard rule 7).
// It never throws and never rejects; a remote that cannot be asked is `{ ok: false, error }`,
// which the caller reads as "the check failed", NEVER as "there is no held-back set". That
// distinction is the whole point of returning two shapes rather than a list: silence from a
// remote and an empty list from a remote are different facts, and collapsing them would let
// an unreachable remote quietly re-enable every task the requirement exists to hold back.
'use strict';
const { spawnSync } = require('child_process');

// The one prefix. Matched with `startsWith` on the FULL ref name and nowhere else: git
// lists `refs/heads/refs/pipeline/heldback/app-2` for the same pattern (a branch whose name
// merely ends the way a held-back ref would), and a tail match would count it as app-2's
// set. A prefix comparison on the full name refuses it without a special case.
const HELDBACK_REF_PREFIX = 'refs/pipeline/heldback/';

// The bound on the question. The host holds the run's lock while it waits, and an
// unreachable remote that merely never answers would park the whole run before a single
// task launched (change-log row `repo-sls`). Sixty seconds is generous for one `ls-remote`
// against a reachable remote and short enough that a wedged one fails loudly.
const HELDBACK_QUERY_TIMEOUT_MS = 60000;

// Why there is no answer. Always a non-empty string: a caller logs it verbatim, and an
// empty one would report a failed check with nothing said about it.
//
// The timed-out case is named explicitly because `spawnSync` reports a bound it enforced
// as status `null` with EMPTY output and no exit code (repo-sls-note-1) — indistinguishable,
// to a reader of `status` alone, from a remote that answered with no refs at all.
function queryReason(r, ms) {
  if (!r) return 'the git command could not be run';
  if (r.error && r.error.code === 'ETIMEDOUT') {
    return `the remote did not answer within ${ms}ms`;
  }
  if (r.error && r.error.message) return r.error.message;
  const stderr = String(r.stderr || '').trim();
  if (stderr) return stderr.split('\n').slice(0, 3).map((l) => l.trim()).join('; ');
  return `git ls-remote exited ${r.status === null ? 'without a code' : r.status} with no output`;
}

// Every issue id the remote advertises a held-back set for.
//
//   { ok: true, ids }    the remote answered. `ids` may be empty — that is an ANSWER
//                        ("this project holds back nothing"), not a failed check.
//   { ok: false, error } the remote could not be asked, or did not answer in time.
//
// `killSignal` is SIGKILL rather than the default SIGTERM: a wedged process may decline a
// TERM, and a bound that can be declined is not a bound.
function listHeldBackIds(remote, timeoutMs = HELDBACK_QUERY_TIMEOUT_MS) {
  if (!remote || typeof remote !== 'string') {
    return { ok: false, error: 'the run config names no targetRepoRemote, so the held-back refs could not be listed' };
  }
  const ms = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : HELDBACK_QUERY_TIMEOUT_MS;
  let r;
  try {
    r = spawnSync('git', ['ls-remote', remote, `${HELDBACK_REF_PREFIX}*`], {
      encoding: 'utf8',
      timeout: ms,
      killSignal: 'SIGKILL',
      windowsHide: true,
    });
  } catch (error) {
    return { ok: false, error: (error && error.message) || 'the git command could not be run' };
  }
  if (!r || r.status !== 0) return { ok: false, error: queryReason(r, ms) };

  const ids = [];
  for (const line of String(r.stdout || '').split('\n')) {
    const tab = line.indexOf('\t');
    if (tab < 0) continue;
    const name = line.slice(tab + 1).trim();
    if (!name.startsWith(HELDBACK_REF_PREFIX)) continue;
    const id = name.slice(HELDBACK_REF_PREFIX.length);
    if (id) ids.push(id);
  }
  return { ok: true, ids };
}

module.exports = { listHeldBackIds, HELDBACK_QUERY_TIMEOUT_MS, HELDBACK_REF_PREFIX };
