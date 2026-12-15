// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

'use strict';

const { spawnSync } = require('child_process');

const PREFIX = 'refs/pipeline/heldback/';
const HELDBACK_QUERY_TIMEOUT_MS = 60000;

function listHeldBackIds(remote, timeoutMs) {
  const bound = (typeof timeoutMs === 'number' && timeoutMs > 0)
    ? timeoutMs
    : HELDBACK_QUERY_TIMEOUT_MS;
  let r;
  try {
    r = spawnSync('git', ['ls-remote', remote], {
      encoding: 'utf8',
      timeout: bound,
      windowsHide: true,
    });
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
  if (r.error) {
    return { ok: false, error: r.error.message || String(r.error) };
  }
  if (r.status !== 0) {
    const stderr = String(r.stderr || '').trim();
    if (stderr) return { ok: false, error: stderr.split('\n').slice(0, 3).join('; ') };
    return { ok: false, error: `exit ${r.status === null ? 'none' : r.status} with no output` };
  }
  const ids = [];
  for (const line of String(r.stdout || '').split('\n')) {
    const tab = line.indexOf('\t');
    if (tab < 0) continue;
    const name = line.slice(tab + 1).trim();
    if (!name.startsWith(PREFIX)) continue;
    ids.push(name.slice(PREFIX.length));
  }
  return { ok: true, ids };
}

module.exports = { listHeldBackIds, HELDBACK_QUERY_TIMEOUT_MS };
