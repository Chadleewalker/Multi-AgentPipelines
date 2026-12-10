#!/usr/bin/env node
// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0
//
// verify-pr's memo of frozen-suite results (scripts/verify-pr-memo.js, change-log row
// `verify-pr-memo`). Docker-free and network-free: needs node, git and bash, and builds every
// fixture under the OS temp directory.
//
// The memo exists to make verify-pr FASTER, and the way it could go wrong is by making it
// WRONG — answering a run with a result that run would not have produced. So nearly every check
// here pins a value that the bug would get differently: how many times a suite actually
// executed (counted by the suite itself, not by the memo), and which exit code came back.
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const MEMO_JS = path.join(ROOT, 'scripts', 'verify-pr-memo.js').replace(/\\/g, '/');
const VERIFY_PR = path.join(ROOT, 'scripts', 'verify-pr.sh');

let failed = 0;
let n = 0;
function check(name, cond, detail) {
  n += 1;
  if (cond) {
    console.log(`ok - ${name}`);
  } else {
    failed += 1;
    console.log(`not ok - ${name}`);
    if (detail !== undefined) console.log(String(detail).split('\n').map((l) => `#   ${l}`).join('\n'));
  }
}

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'vp-memo-'));
process.on('exit', () => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* best effort */ } });

// A suite that records each real execution in COUNT_FILE and exits with the number in a file
// next to it (`code`, default 0). It prints nothing the memo could be confused with.
const SUITE = `'use strict';
const fs = require('node:fs'), path = require('node:path');
fs.appendFileSync(process.env.COUNT_FILE, path.basename(__dirname) + '/' + path.basename(__filename) + '\\n');
let code = 0; try { code = Number(fs.readFileSync(path.join(__dirname, 'code'), 'utf8').trim()) || 0; } catch {}
console.log('suite body ran');
process.exit(code);
`;

function writeSuite(dir, name, body = SUITE) {
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, name);
  fs.writeFileSync(f, body);
  return f;
}
function counts(countFile) {
  const out = {};
  let text = '';
  try { text = fs.readFileSync(countFile, 'utf8'); } catch { return out; }
  for (const l of text.split('\n').filter(Boolean)) out[l] = (out[l] || 0) + 1;
  return out;
}
function memoEnv(memoDir, countFile, extra = {}) {
  const env = { ...process.env, COUNT_FILE: countFile, ...extra };
  delete env.NODE_TEST_CONTEXT;
  delete env.VERIFY_PR_NO_MEMO;
  if (memoDir) {
    env.VERIFY_PR_MEMO_DIR = memoDir;
    env.NODE_OPTIONS = `--require "${MEMO_JS}"`;
  } else {
    delete env.VERIFY_PR_MEMO_DIR;
    delete env.NODE_OPTIONS;
  }
  return env;
}
function run(file, env, opts = {}) {
  return spawnSync(process.execPath, [file, ...(opts.args || [])], {
    cwd: opts.cwd || path.resolve(path.dirname(file), '..', '..', '..'),
    env, encoding: 'utf8', timeout: opts.timeout || 60000,
  });
}

// ---------------------------------------------------------------- the preload, driven directly
{
  const repo = path.join(TMP, 'direct');
  const suite = writeSuite(path.join(repo, 'tests', 'acceptance', 'a'), 'a.js');
  const memo = path.join(TMP, 'memo-direct'); fs.mkdirSync(memo);
  const cf = path.join(TMP, 'count-direct');

  const r1 = run(suite, memoEnv(memo, cf));
  const r2 = run(suite, memoEnv(memo, cf));
  check('a passing suite runs for real the first time', r1.status === 0 && /suite body ran/.test(r1.stdout), r1.stdout + r1.stderr);
  check('the second run of the same suite is answered from the memo with exit 0', r2.status === 0 && !/suite body ran/.test(r2.stdout), r2.stdout + r2.stderr);
  check('the replayed pass says so in a "# verify-pr memo:" line', /^# verify-pr memo: .*already PASSED/m.test(r2.stdout), r2.stdout);
  check('the suite body executed exactly once across both runs', counts(cf)['a/a.js'] === 1, JSON.stringify(counts(cf)));
  check('the replay is appended to <memo>/hits', fs.readFileSync(path.join(memo, 'hits'), 'utf8').split('\n').filter(Boolean).length === 1);

  // A failure is replayed as a FAILURE, with its own exit code — never as a pass.
  const memoF = path.join(TMP, 'memo-fail'); fs.mkdirSync(memoF);
  const cfF = path.join(TMP, 'count-fail');
  const failing = writeSuite(path.join(TMP, 'failrepo', 'tests', 'acceptance', 'f'), 'f.js');
  fs.writeFileSync(path.join(path.dirname(failing), 'code'), '3\n');
  const f1 = run(failing, memoEnv(memoF, cfF));
  const f2 = run(failing, memoEnv(memoF, cfF));
  check('a failing suite exits 3 the first time', f1.status === 3, f1.status);
  check('its replay exits 3 too — a recorded failure is never a pass', f2.status === 3, f2.status);
  check('the replayed failure prints a "not ok - verify-pr memo" line', /^not ok - verify-pr memo: .*already FAILED \(exit 3\)/m.test(f2.stdout), f2.stdout);
  check('the failing body executed once', counts(cfF)['f/f.js'] === 1, JSON.stringify(counts(cfF)));

  // Anything that can change what the suite does is part of the key.
  const memoK = path.join(TMP, 'memo-key'); fs.mkdirSync(memoK);
  const cfK = path.join(TMP, 'count-key');
  const keyed = writeSuite(path.join(TMP, 'keyrepo', 'tests', 'acceptance', 'k'), 'k.js');
  run(keyed, memoEnv(memoK, cfK));
  run(keyed, memoEnv(memoK, cfK, { SOME_SETTING: 'other' }));
  check('a spawn with a different environment variable runs for real', counts(cfK)['k/k.js'] === 2, JSON.stringify(counts(cfK)));
  run(keyed, memoEnv(memoK, cfK), { args: ['--extra'] });
  check('a spawn with different arguments runs for real', counts(cfK)['k/k.js'] === 3, JSON.stringify(counts(cfK)));
  run(keyed, memoEnv(memoK, cfK), { cwd: TMP });
  check('a spawn from a different working directory runs for real', counts(cfK)['k/k.js'] === 4, JSON.stringify(counts(cfK)));
  run(keyed, memoEnv(memoK, cfK, { NODE_TEST_CONTEXT: 'child-v8', SHLVL: '7', _: '/x/node', OLDPWD: '/elsewhere' }));
  check('shell-volatile variables and node:test\'s marker do not split the key', counts(cfK)['k/k.js'] === 4, JSON.stringify(counts(cfK)));
  fs.appendFileSync(keyed, '// edited\n');
  run(keyed, memoEnv(memoK, cfK));
  check('an edited suite file runs for real', counts(cfK)['k/k.js'] === 5, JSON.stringify(counts(cfK)));

  // A second checkout with byte-identical suites is a different run.
  const memoC = path.join(TMP, 'memo-checkouts'); fs.mkdirSync(memoC);
  const cfC = path.join(TMP, 'count-checkouts');
  const c1 = writeSuite(path.join(TMP, 'checkout1', 'tests', 'acceptance', 'c'), 'c.js');
  const c2 = writeSuite(path.join(TMP, 'checkout2', 'tests', 'acceptance', 'c'), 'c.js');
  run(c1, memoEnv(memoC, cfC)); run(c2, memoEnv(memoC, cfC));
  check('identical suites in two checkouts each run for real', counts(cfC)['c/c.js'] === 2, JSON.stringify(counts(cfC)));

  // Out of scope: _control, files outside tests/acceptance/<dir>/, node -e, and no memo dir.
  const memoS = path.join(TMP, 'memo-scope'); fs.mkdirSync(memoS);
  const cfS = path.join(TMP, 'count-scope');
  const ctl = writeSuite(path.join(TMP, 'scoperepo', 'tests', 'acceptance', '_control'), 'ctl.js');
  run(ctl, memoEnv(memoS, cfS)); run(ctl, memoEnv(memoS, cfS));
  check('_control is never memoised', counts(cfS)['_control/ctl.js'] === 2, JSON.stringify(counts(cfS)));
  const unit = writeSuite(path.join(TMP, 'scoperepo', 'tests', 'unit'), 'u.js');
  run(unit, memoEnv(memoS, cfS), { cwd: TMP }); run(unit, memoEnv(memoS, cfS), { cwd: TMP });
  check('a file outside tests/acceptance/<dir>/ is never memoised', counts(cfS)['unit/u.js'] === 2, JSON.stringify(counts(cfS)));
  const ev = spawnSync(process.execPath, ['-e', 'process.exit(5)', ctl.replace('_control', 'x')], { env: memoEnv(memoS, cfS), encoding: 'utf8' });
  check('node -e with a suite path as an argument runs its own code and records nothing', ev.status === 5 && fs.readdirSync(memoS).length === 0, `${ev.status} ${fs.readdirSync(memoS)}`);
  const cfN = path.join(TMP, 'count-nomemo');
  const nm = writeSuite(path.join(TMP, 'nomemorepo', 'tests', 'acceptance', 'n'), 'n.js');
  run(nm, memoEnv(null, cfN)); run(nm, memoEnv(null, cfN));
  check('with no VERIFY_PR_MEMO_DIR the preload is inert', counts(cfN)['n/n.js'] === 2, JSON.stringify(counts(cfN)));

  // A suite killed by a timeout records nothing, so the next spawn runs it for real.
  const memoT = path.join(TMP, 'memo-timeout'); fs.mkdirSync(memoT);
  const cfT = path.join(TMP, 'count-timeout');
  const slow = writeSuite(path.join(TMP, 'slowrepo', 'tests', 'acceptance', 's'), 's.js',
    SUITE.replace("console.log('suite body ran');", "console.log('suite body ran'); if (process.env.SLOW === '1') { const end = Date.now() + 20000; while (Date.now() < end) {} }"));
  const t1 = run(slow, memoEnv(memoT, cfT, { SLOW: '1' }), { timeout: 1500 });
  const t2 = run(slow, memoEnv(memoT, cfT, { SLOW: '1' }), { timeout: 1500 });
  check('a suite killed by a timeout is not recorded — the next spawn runs it again',
    t1.status === null && t2.status === null && counts(cfT)['s/s.js'] === 2, `${t1.status} ${t2.status} ${JSON.stringify(counts(cfT))}`);
}

// ------------------------------------------------------------- the real verify-pr.sh, end to end
// A throwaway repo with nested guards: task/ guards outer2/, which guards inner/ and outer/,
// and outer/ guards inner/. Without the memo inner/ executes 6 times in one verify-pr; with it,
// once. A flag file on the branch only makes inner/ fail there, which must surface as a failure
// through every guard that replays it.
function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}
const GUARD = (targets) => `'use strict';
const fs = require('node:fs'), path = require('node:path'), { spawnSync } = require('node:child_process');
const ROOT = path.resolve(__dirname, '..', '..', '..');
fs.appendFileSync(process.env.COUNT_FILE, path.basename(__dirname) + '/' + path.basename(__filename) + '\\n');
let bad = 0;
for (const t of ${JSON.stringify(targets)}) {
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, [path.join(ROOT, t)], { cwd: ROOT, env, encoding: 'utf8', timeout: 60000 });
  console.log((r.status === 0 ? 'ok - ' : 'not ok - ') + '[guard] ' + t + ' exits 0');
  if (r.status !== 0) bad = 1;
}
process.exit(bad);
`;
const INNER = `'use strict';
const fs = require('node:fs'), path = require('node:path');
const ROOT = path.resolve(__dirname, '..', '..', '..');
fs.appendFileSync(process.env.COUNT_FILE, 'inner/inner.js\\n');
process.exit(fs.existsSync(path.join(ROOT, 'flag.txt')) ? 1 : 0);
`;
function fixtureRepo(name, { breakInner }) {
  const base = path.join(TMP, name);
  const repo = path.join(base, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  git(base, 'init', '-q', '--bare', 'remote.git');
  git(base, 'init', '-q', '-b', 'main', 'repo');
  git(repo, 'config', 'user.name', 'Memo Test'); git(repo, 'config', 'user.email', 'memo@example.com');
  git(repo, 'config', 'core.autocrlf', 'false');
  git(repo, 'remote', 'add', 'origin', path.join(base, 'remote.git'));
  fs.writeFileSync(path.join(repo, 'pipeline.config.json'), '{"defaultBranch":"main"}\n');
  fs.mkdirSync(path.join(repo, 'tools'));
  fs.writeFileSync(path.join(repo, 'tools', 'run-acceptance.sh'),
    '#!/bin/sh\nset -u\nDIR="$1"; FAILED=0\nfor f in "$DIR"/*.js; do node "$f" || FAILED=1; done\nexit "$FAILED"\n');
  writeSuite(path.join(repo, 'tests', 'acceptance', 'inner'), 'inner.js', INNER);
  writeSuite(path.join(repo, 'tests', 'acceptance', 'outer'), 'outer.js', GUARD(['tests/acceptance/inner/inner.js']));
  writeSuite(path.join(repo, 'tests', 'acceptance', 'outer2'), 'outer2.js', GUARD(['tests/acceptance/inner/inner.js', 'tests/acceptance/outer/outer.js']));
  writeSuite(path.join(repo, 'tests', 'acceptance', 'task'), 'task.js', GUARD(['tests/acceptance/outer2/outer2.js']));
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'baseline'); git(repo, 'push', '-q', '-u', 'origin', 'main');
  git(repo, 'switch', '-q', '-c', 'task');
  fs.writeFileSync(path.join(repo, breakInner ? 'flag.txt' : 'feature.txt'), 'x\n');
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'task'); git(repo, 'push', '-q', '-u', 'origin', 'task');
  git(repo, 'switch', '-q', 'main');
  return { base, repo };
}
function verifyPr(fx, extraEnv, { relative } = {}) {
  const tmpdir = path.join(fx.base, 'mktemp');
  fs.mkdirSync(tmpdir, { recursive: true });
  const cf = path.join(fx.base, `count-${Object.keys(extraEnv).join('-') || 'memo'}`);
  const env = { ...process.env, COUNT_FILE: cf, TMPDIR: tmpdir, ...extraEnv };
  delete env.NODE_OPTIONS; delete env.VERIFY_PR_MEMO_DIR; delete env.NODE_TEST_CONTEXT;
  if (!('VERIFY_PR_NO_MEMO' in extraEnv)) delete env.VERIFY_PR_NO_MEMO;
  // `relative` calls it as `scripts/verify-pr.sh` from the repo root — the form that once
  // resolved the memo beside Git's own install and crashed every suite.
  const script = relative ? 'scripts/verify-pr.sh' : VERIFY_PR;
  const r = spawnSync('bash', [script, fx.repo, 'task', 'tests/acceptance/task/'], { cwd: ROOT, env, encoding: 'utf8', timeout: 300000 });
  return { ...r, out: (r.stdout || '') + (r.stderr || ''), counts: counts(cf), leftovers: fs.readdirSync(tmpdir) };
}

{
  const fx = fixtureRepo('e2e-clean', { breakInner: false });
  const on = verifyPr(fx, {}, { relative: true });
  check('verify-pr with the memo, called by a relative path, is CLEAN', on.status === 0 && /verify-pr: CLEAN/.test(on.out), on.out);
  check('with the memo every suite executes exactly once', ['inner/inner.js', 'outer/outer.js', 'outer2/outer2.js', 'task/task.js'].every((k) => on.counts[k] === 1), JSON.stringify(on.counts));
  check('verify-pr reports 4 files run once and 4 nested re-runs answered', /memo: 4 suite file\(s\) run once each; 4 nested re-run\(s\) answered from the memo/.test(on.out), on.out);
  check('verify-pr removed its memo directory and worktrees', on.leftovers.length === 0, on.leftovers.join(', '));
  check('only the primary checkout is left registered', git(fx.repo, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length === 1);

  const off = verifyPr(fx, { VERIFY_PR_NO_MEMO: '1' });
  check('VERIFY_PR_NO_MEMO=1 runs the old way and is still CLEAN', off.status === 0 && /memo: off/.test(off.out), off.out);
  check('without the memo inner/ executes 6 times — the repetition the memo removes', off.counts['inner/inner.js'] === 6, JSON.stringify(off.counts));
}
{
  const fx = fixtureRepo('e2e-broken', { breakInner: true });
  const r = verifyPr(fx, {});
  check('a suite the branch breaks fails verify-pr through the memo (exit 1)', r.status === 1, r.out);
  check('the task\'s own acceptance fails on the host', /FAIL {2}acceptance \(tests\/acceptance\/task\/\) FAILS on the host/.test(r.out), r.out);
  check('inner/, outer/ and outer2/ are each BROKEN by this branch — replayed failures stayed failures',
    ['inner', 'outer', 'outer2'].every((d) => new RegExp(`FAIL {2}sibling acceptance tests/acceptance/${d}/ BROKEN by this branch`).test(r.out)), r.out);
  // Branch checkout: each suite once. Fork-point checkout (a different key): inner, outer and
  // outer2 once each, and task not at all. So 2, 2, 2, 1 — any memo leak between the two
  // checkouts would make it 1, 1, 1, 1.
  check('each checkout executed each suite once: inner 2, outer 2, outer2 2, task 1',
    r.counts['inner/inner.js'] === 2 && r.counts['outer/outer.js'] === 2 && r.counts['outer2/outer2.js'] === 2 && r.counts['task/task.js'] === 1,
    JSON.stringify(r.counts));
}

console.log(`\n${n - failed}/${n} checks passed`);
process.exit(failed ? 1 : 0);
