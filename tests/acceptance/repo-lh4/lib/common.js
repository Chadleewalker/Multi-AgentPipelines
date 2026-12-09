// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Shared helpers for the repo-lh4 acceptance tests (not a test itself: the verifier runs only
// the *.js files directly in tests/acceptance/repo-lh4/).
//
// Requiring this file first deletes every inherited GIT_* and PIPELINE_* variable, RUN_DIR
// and NODE_TEST_CONTEXT, so nothing an outer task container set reaches the code under test.
'use strict';
const path = require('path');

for (const k of Object.keys(process.env)) {
  if (/^(GIT_|PIPELINE_)/i.test(k) || /^(RUN_DIR|NODE_TEST_CONTEXT)$/i.test(k)) delete process.env[k];
}

const ROOT = path.resolve(__dirname, '..', '..', '..', '..');

// U+2014, the em dash of every held-back line, and the fence both blocks use.
const DASH = '—';
const FENCE = '```';
const PASS_LINE = '- Held-back tests: **pass**';
const FAIL_LINE = `**Held-back tests failed ${DASH} outcome overridden, no pull request**`;
const errorLine = (reason) => `**Held-back tests gave no verdict (${reason}) ${DASH} outcome overridden, no pull request**`;
const HELD_BACK = /held-back/i;

function makeChecker() {
  const state = { failed: 0, count: 0 };
  function check(name, cond, detail) {
    state.count += 1;
    console.log(`${cond ? 'ok' : 'FAIL'} - ${name}`);
    if (!cond) {
      state.failed += 1;
      if (detail !== undefined) console.log(`  # ${detail}`);
    }
  }
  return { check, state };
}

function show(v) {
  let s;
  try { s = JSON.stringify(v); } catch { s = undefined; }
  s = s === undefined ? String(v) : s;
  return s.length > 600 ? `${s.slice(0, 600)}...` : s;
}

// Where two strings first differ, so a red check says what moved and not just that it did.
function firstDiff(got, want) {
  if (typeof got !== 'string' || typeof want !== 'string') return `types ${typeof got}/${typeof want}`;
  let i = 0;
  while (i < got.length && i < want.length && got[i] === want[i]) i += 1;
  if (i === got.length && i === want.length) return 'identical';
  return `first difference at character ${i}: got ${show(got.slice(i, i + 70))} want ${show(want.slice(i, i + 70))}`;
}

const clone = (v) => JSON.parse(JSON.stringify(v));

// A function exported by a runner module, or null. Never throws.
function load(file, name) {
  try {
    const m = require(path.join(ROOT, 'runner', file));
    if (m && typeof m[name] === 'function') return { fn: m[name], problem: '' };
    return { fn: null, problem: `runner/${file} does not export a function ${name}` };
  } catch (e) {
    return { fn: null, problem: `loading runner/${file} threw: ${String(e && e.message).split('\n')[0]}` };
  }
}

// Calls fn and returns its string; anything else (a throw, a non-string) becomes null, and
// every check on null is false.
function textOf(fn, arg) {
  if (typeof fn !== 'function') return null;
  try {
    const out = fn(arg);
    return typeof out === 'string' ? out : null;
  } catch { return null; }
}

const linesOf = (text) => (typeof text === 'string' ? text.split('\n') : []);

// A task's section: the lines from its `## <issueId> — ` heading up to the next line starting
// `## ` or the `---` line. { start, end, lines } with `end` exclusive, or null.
function sectionOf(lines, issueId) {
  const start = lines.findIndex((l) => l.startsWith(`## ${issueId} ${DASH} `));
  if (start < 0) return null;
  let end = start + 1;
  while (end < lines.length && !lines[end].startsWith('## ') && lines[end] !== '---') end += 1;
  return { start, end, lines: lines.slice(start, end) };
}

// Every index at which `seq` appears in `lines` as consecutive lines.
function findSeq(lines, seq) {
  const hits = [];
  for (let i = 0; i + seq.length <= lines.length; i += 1) {
    let same = true;
    for (let j = 0; j < seq.length && same; j += 1) same = lines[i + j] === seq[j];
    if (same) hits.push(i);
  }
  return hits;
}

const countLines = (lines, test) => lines.filter((l) => (typeof test === 'string' ? l === test : test.test(l))).length;

module.exports = {
  ROOT, DASH, FENCE, PASS_LINE, FAIL_LINE, errorLine, HELD_BACK,
  makeChecker, show, firstDiff, clone, load, textOf, linesOf, sectionOf, findSeq, countLines,
};
