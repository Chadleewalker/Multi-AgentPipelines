// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Re-runnable coverage for runner/heldback.js — the host-side held-back runner
// (DESIGN.md §3.1 and §4.4, change-log row `held-back-tests`).
//
// tests/acceptance/repo-gvm/ froze this module's contract and will never run again. This
// suite is what keeps it covered, so it deliberately does NOT re-state that contract check
// for check. It carries the fixtures the frozen directory structurally cannot have:
//
//   * an in-tree `.gitattributes` demanding `eol=crlf` on top of a global
//     `core.autocrlf=true`. The frozen fixture has only the global setting, and BOTH
//     implementations of "export a tree" survive it on a Linux host — a checkout-based
//     export is only caught when something in the tree itself asks for conversion. This is
//     the one fixture that separates "read the blobs" from "check the tree out".
//   * an executable file, a path with a space in it, and a nested held-back directory:
//     three properties of a plain export that the frozen suite's two flat ASCII files
//     cannot see.
//   * the task workspace holding its OWN `refs/pipeline/heldback/<id>`, at a different
//     commit. The frozen suite re-points the workspace's `origin`; this is the other half
//     of the same rule, and the half a `git -C <ws.dir> ls-remote` implementation passes.
//   * the near-miss ref names, asked of the matcher directly, so a pattern or prefix match
//     is caught at the line that makes the mistake rather than through a whole call.
//
// Docker-free, network-free, bd-free: throwaway git repositories under the OS temp folder,
// and Docker replaced by a recording Node stub through the PIPELINE_DOCKER_CMD seam.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

// Required BEFORE the seams are set: the module must read both of its environment
// variables per call, not at load time. The folders landing under the root set below is
// the observation that proves it.
const heldback = require('../../runner/heldback');
const { runHeldBack, containerName, shellQuote, dockerEnv, refSha } = heldback;

let failed = 0;
function ok(name, cond, detail) {
  console.log(`${cond ? 'ok' : 'FAIL'} - ${name}`);
  if (!cond) {
    failed = 1;
    if (detail !== undefined) console.log(`  # ${detail}`);
  }
}
function show(v) {
  let s;
  try { s = JSON.stringify(v); } catch { s = undefined; }
  s = s === undefined ? String(v) : s;
  return s.length > 600 ? `${s.slice(0, 600)}...` : s;
}
const fwd = (p) => p.replace(/\\/g, '/');

// ---- isolation ---------------------------------------------------------------------------
for (const k of Object.keys(process.env)) {
  if (/^(GIT_|PIPELINE_)/i.test(k) || /^(RUN_DIR|NODE_TEST_CONTEXT)$/i.test(k)) delete process.env[k];
}
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'unit-heldback-')));
const home = path.join(tmp, 'home');
fs.mkdirSync(home);
// Hostile on purpose: every export must be byte-exact regardless.
fs.writeFileSync(path.join(tmp, 'gitconfig'), '[core]\n\tautocrlf = true\n\teol = crlf\n');
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.GIT_CONFIG_GLOBAL = path.join(tmp, 'gitconfig');

// ---- the Docker stub ---------------------------------------------------------------------
function stubMain() {
  const sfs = require('fs');
  const spath = require('path');
  const argv = process.argv.slice(2);
  let control = {};
  try { control = JSON.parse(sfs.readFileSync(spath.join(__dirname, 'control.json'), 'utf8')); } catch { /* defaults */ }
  const rec = { argv, env: {}, mounts: [] };
  for (const name of control.envNames || []) rec.env[name] = process.env[name] === undefined ? null : process.env[name];
  function walk(base, rel, out) {
    for (const e of sfs.readdirSync(spath.join(base, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        out.push({ path: r, type: 'dir' });
        walk(base, r, out);
      } else if (e.isFile()) {
        const full = spath.join(base, r);
        out.push({ path: r, type: 'file', b64: sfs.readFileSync(full).toString('base64'), mode: sfs.statSync(full).mode & 0o777 });
      } else {
        out.push({ path: r, type: 'other' });
      }
    }
  }
  if (argv[0] === 'run') {
    for (let i = 1; i < argv.length - 1; i++) {
      if (argv[i] !== '-v') continue;
      const value = argv[i + 1];
      const bare = value.replace(/:r[ow]$/, '');
      const cut = bare.lastIndexOf(':');
      const mount = { value, host: cut > 0 ? bare.slice(0, cut) : bare, entries: [], error: null };
      try { walk(mount.host, '', mount.entries); } catch (e) { mount.error = String(e && e.message); }
      rec.mounts.push(mount);
    }
  }
  sfs.appendFileSync(spath.join(__dirname, 'calls.jsonl'), `${JSON.stringify(rec)}\n`);
  if (argv[0] !== 'run') return;
  if (control.waitMarker) {
    const until = Date.now() + 15000;
    const timer = setInterval(() => {
      if (sfs.existsSync(control.waitMarker)) { clearInterval(timer); process.exitCode = 0; }
      else if (Date.now() > until) { clearInterval(timer); process.exitCode = 3; }
    }, 25);
    return;
  }
  if (control.stdout) process.stdout.write(control.stdout);
  if (control.stderr) process.stderr.write(control.stderr);
  process.exitCode = control.exit || 0;
}
const stubDir = path.join(tmp, 'stub');
fs.mkdirSync(stubDir);
const stubFile = path.join(stubDir, 'docker-stub.js');
const controlFile = path.join(stubDir, 'control.json');
const callsFile = path.join(stubDir, 'calls.jsonl');
fs.writeFileSync(stubFile, `'use strict';\n(${stubMain.toString()})();\n`);
fs.writeFileSync(callsFile, '');
const stubCalls = () => fs.readFileSync(callsFile, 'utf8').split('\n').filter(Boolean)
  .map((l) => { try { return JSON.parse(l); } catch { return { argv: ['<unreadable>'], env: {}, mounts: [] }; } });

// ---- the seams, set only now --------------------------------------------------------------
const wsRoot = path.join(tmp, 'workspaces');
fs.mkdirSync(wsRoot);
process.env.PIPELINE_WORKSPACE_ROOT = wsRoot;
process.env.PIPELINE_DOCKER_CMD = `"${fwd(process.execPath)}" "${fwd(stubFile)}"`;

const CREDS = heldback.STRIPPED_CREDENTIALS;
const PASSTHROUGH = 'UNIT_HELDBACK_PASSTHROUGH';
const SENTINELS = { [PASSTHROUGH]: 'kept-value' };
CREDS.forEach((n, i) => { SENTINELS[n] = `sentinel-${i}-not-a-secret.example.invalid`; });
for (const [k, v] of Object.entries(SENTINELS)) process.env[k] = v;
const ENV_NAMES = [...CREDS, PASSTHROUGH, 'MSYS_NO_PATHCONV'];

// ---- git helpers --------------------------------------------------------------------------
const ID_ARGS = ['-c', 'user.name=Unit', '-c', 'user.email=unit@example.invalid',
  '-c', 'core.autocrlf=false', '-c', 'core.eol=lf', '-c', 'commit.gpgsign=false'];
function must(cwd, args, opts = {}) {
  const r = spawnSync('git', [...ID_ARGS, ...args], { cwd, encoding: 'utf8', timeout: 60000, ...opts });
  if (r.status !== 0) {
    throw new Error(`fixture: git ${args.join(' ')} failed: ${String(r.stderr || (r.error && r.error.message) || '').trim()}`);
  }
  return String(r.stdout || '').trim();
}
const plain = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 60000 });

// ---- fixture ------------------------------------------------------------------------------
const ISSUE = 'proj-77';
const RUN_ID = 'run:unit/1';
const TRACE = 'unit/heldback';
const IMAGE = 'unit-image:local';
const BRANCH = `task/${ISSUE}`;
const VERIFY = 'sh tools/v.sh --label "two words" --note \'costs $5\' && echo "$HOME ok"';
const LAST_ARG = `${VERIFY} tests/heldback/${ISSUE}/`;
const cfgText = (cmd) => `${JSON.stringify({ verifyCommand: cmd, defaultBranch: 'main', frozenPaths: [], dependencies: {} }, null, 2)}\n`;
// LF content that a conversion would rewrite, under a .gitattributes that demands CRLF.
const WORK = 'alpha\nbeta\ngamma\n';
const SPACED = 'name with space\nsecond line\n';
const SCRIPT = '#!/bin/sh\nexit 0\n';
const HB_FLAT = 'console.log("flat case");\n';
const HB_NESTED = 'console.log("nested case");\n';
const ATTRS = '* text=auto eol=crlf\n';

const remote = path.join(tmp, 'remote.git');
const seed = path.join(tmp, 'seed');
const wsDir = path.join(wsRoot, 'clone-under-test');
let forkPoint = '';
let hbCommit = '';
let wsOwnRefCommit = '';
let testedCommit = '';
let headCommit = '';
let fixtureOk = false;

// A parentless commit in `repo` holding exactly `files`, attached to no branch.
function looseCommit(repo, files, message) {
  const seedDir = repo;
  const tree = {};
  for (const [p, text] of Object.entries(files)) {
    const parts = p.split('/');
    let node = tree;
    for (const dir of parts.slice(0, -1)) node = node[dir] = node[dir] || {};
    node[parts[parts.length - 1]] = text;
  }
  const build = (node) => must(seedDir, ['mktree'], {
    input: `${Object.entries(node).map(([name, v]) => (typeof v === 'string'
      ? `100644 blob ${must(seedDir, ['hash-object', '-w', '--stdin'], { input: v })}\t${name}`
      : `040000 tree ${build(v)}\t${name}`)).join('\n')}\n`,
  });
  return must(seedDir, ['commit-tree', build(tree), '-m', message]);
}

try {
  must(tmp, ['init', '--quiet', '--bare', '-b', 'main', remote]);
  must(tmp, ['init', '--quiet', '-b', 'main', seed]);
  fs.writeFileSync(path.join(seed, 'pipeline.config.json'), cfgText(VERIFY));
  must(seed, ['add', '-A']);
  must(seed, ['commit', '--quiet', '-m', 'seed']);
  forkPoint = must(seed, ['rev-parse', 'HEAD']);

  hbCommit = looseCommit(seed, {
    [`tests/heldback/${ISSUE}/flat case.js`]: HB_FLAT,
    [`tests/heldback/${ISSUE}/deep/nested_case.js`]: HB_NESTED,
    [`tests/heldback/${ISSUE}0/decoy.js`]: 'console.log("neighbouring id");\n',
    'README.md': 'not part of the held-back set\n',
  }, 'held-back tests');
  must(seed, ['push', '--quiet', remote, 'main', `${hbCommit}:refs/pipeline/heldback/${ISSUE}`]);

  must(tmp, ['clone', '--quiet', '--no-local', remote, wsDir]);
  must(wsDir, ['checkout', '--quiet', '-b', BRANCH, 'origin/main']);
  fs.writeFileSync(path.join(wsDir, '.gitattributes'), ATTRS);
  fs.writeFileSync(path.join(wsDir, 'work.txt'), WORK);
  fs.writeFileSync(path.join(wsDir, 'a file with space.txt'), SPACED);
  fs.mkdirSync(path.join(wsDir, 'bin'));
  fs.writeFileSync(path.join(wsDir, 'bin', 'tool.sh'), SCRIPT);
  fs.chmodSync(path.join(wsDir, 'bin', 'tool.sh'), 0o755);
  must(wsDir, ['update-index', '--add', '--chmod=+x', '--', 'bin/tool.sh']);
  fs.writeFileSync(path.join(wsDir, 'pipeline.config.json'), cfgText('sh tools/branch-own.sh'));
  must(wsDir, ['add', '-A']);
  must(wsDir, ['commit', '--quiet', '-m', 'task work']);
  testedCommit = must(wsDir, ['rev-parse', `refs/heads/${BRANCH}`]);
  // The workspace carries its own held-back ref, at the wrong commit, in objects of its
  // own: an implementation that asks the workspace instead of the remote finds this one.
  wsOwnRefCommit = looseCommit(wsDir, { [`tests/heldback/${ISSUE}/wrong.js`]: 'console.log("from the workspace");\n' }, 'decoy');
  must(wsDir, ['update-ref', `refs/pipeline/heldback/${ISSUE}`, wsOwnRefCommit]);
  // HEAD is left on another branch, carrying another work.txt and another verifyCommand.
  // Without this the fixture cannot tell `refs/heads/<ws.branch>` from `HEAD` at all: the
  // container is free to leave HEAD anywhere, and the branch is what the host will push.
  must(wsDir, ['checkout', '--quiet', '-b', 'scratch/elsewhere']);
  fs.writeFileSync(path.join(wsDir, 'work.txt'), 'text of the other branch\n');
  fs.writeFileSync(path.join(wsDir, 'pipeline.config.json'), cfgText('sh tools/head-own.sh'));
  must(wsDir, ['commit', '--quiet', '-am', 'other branch']);
  headCommit = must(wsDir, ['rev-parse', 'HEAD']);
  fs.writeFileSync(path.join(wsDir, 'stray.txt'), 'never committed\n');
  fs.mkdirSync(path.join(wsDir, '.run'));
  fs.writeFileSync(path.join(wsDir, '.run', 'issue.md'), '# spec\n');

  fixtureOk = must(remote, ['rev-parse', `refs/pipeline/heldback/${ISSUE}`]) === hbCommit
    && must(wsDir, ['rev-parse', `refs/pipeline/heldback/${ISSUE}`]) === wsOwnRefCommit
    && wsOwnRefCommit !== hbCommit && headCommit !== testedCommit
    && must(wsDir, ['symbolic-ref', '--short', 'HEAD']) === 'scratch/elsewhere'
    && must(wsDir, ['ls-tree', '-r', '--name-only', testedCommit]).includes('a file with space.txt')
    && must(wsDir, ['cat-file', '-p', `${testedCommit}:bin/tool.sh`]) === SCRIPT.trim()
    && /100755 blob/.test(must(wsDir, ['ls-tree', testedCommit, '--', 'bin/tool.sh']))
    && [' ', '"', "'", '$', '&&'].every((s) => VERIFY.includes(s));
} catch (e) {
  console.log(`  # ${e.message}`);
}
ok('fixture: remote, held-back ref, workspace clone and its decoy ref are as described', fixtureOk);

// ---- calling ------------------------------------------------------------------------------
async function invoke({ remoteDir = remote, control = {}, afterCall = null, limitMs = 60000 } = {}) {
  fs.writeFileSync(controlFile, JSON.stringify({ envNames: ENV_NAMES, ...control }));
  const before = stubCalls().length;
  const out = { state: 'pending', value: undefined, error: null, logCalls: [], reads: new Set(), calls: [] };
  const log = {
    info: (...args) => out.logCalls.push({ level: 'info', args }),
    error: (...args) => out.logCalls.push({ level: 'error', args }),
  };
  const cfg = new Proxy({
    targetRepoRemote: remoteDir,
    image: IMAGE,
    targetRepoPath: seed,
    verifyCommand: 'sh tools/cfg-decoy.sh',
  }, {
    get(target, key, receiver) {
      if (typeof key === 'string') out.reads.add(key);
      return Reflect.get(target, key, receiver);
    },
  });
  const ws = Object.freeze({ dir: wsDir, branch: BRANCH, forkPoint });
  let returned;
  try {
    returned = runHeldBack(cfg, { ws, issueId: ISSUE, runId: RUN_ID, timeoutMs: 120000 }, log, TRACE);
  } catch (e) {
    out.state = 'threw';
    out.error = e;
  }
  let stop = null;
  if (out.state === 'pending') {
    if (afterCall) stop = afterCall(before);
    let timer;
    const settled = await Promise.race([
      Promise.resolve(returned).then((value) => ({ state: 'resolved', value }), (error) => ({ state: 'rejected', error })),
      new Promise((resolve) => { timer = setTimeout(() => resolve({ state: 'timeout' }), limitMs); }),
    ]);
    clearTimeout(timer);
    Object.assign(out, settled);
  }
  if (stop) stop();
  out.calls = stubCalls().slice(before);
  return out;
}
const describe = (r) => (r.state === 'resolved' ? `resolved ${show(r.value)}` : `${r.state}: ${r.error && r.error.message}`);
const runCalls = (r) => r.calls.filter((c) => c.argv[0] === 'run');
const rootEntries = () => fs.readdirSync(wsRoot).sort();

function wsState() {
  return {
    refs: String(plain(wsDir, ['for-each-ref', '--format=%(objectname) %(refname)']).stdout),
    status: String(plain(wsDir, ['status', '--porcelain=v1', '--untracked-files=all']).stdout),
    config: (() => { try { return fs.readFileSync(path.join(wsDir, '.git', 'config')).toString('base64'); } catch { return '<unreadable>'; } })(),
  };
}

// ---- U1: the container name ----------------------------------------------------------------
{
  const names = new Set();
  for (let i = 0; i < 40; i++) names.add(containerName(ISSUE, RUN_ID));
  ok('U1 the container name differs on every call', names.size === 40, `${names.size} distinct names in 40 calls`);
  ok('U1 the container name is heldback-<issueId>-<runId>-<suffix> with the separators sanitised',
    [...names].every((n) => /^heldback-proj-77-run-unit-1-[A-Za-z0-9_.-]+$/.test(n)), show([...names][0]));
  const hostile = containerName('a b/c:d', 'e@f\\g#h');
  ok('U1 every character outside A-Z a-z 0-9 _ . - is replaced, in the id and in the run id alike',
    /^[A-Za-z0-9_.-]+$/.test(hostile) && hostile.startsWith('heldback-a-b-c-d-e-f-g-h-'), hostile);
}

// ---- U2: argument quoting ------------------------------------------------------------------
{
  // The real question: does each argument reach the program byte for byte through `sh -c`?
  const echo = path.join(tmp, 'echo-argv.js');
  fs.writeFileSync(echo, "'use strict';\nrequire('fs').writeSync(1, JSON.stringify(process.argv.slice(2)));\n");
  const hostile = [VERIFY, "it's here", 'a b', '$HOME && rm -rf /', 'back\\slash', '"quoted"', '', 'tab\there'];
  const line = [`"${fwd(process.execPath)}" "${fwd(echo)}"`, ...hostile.map(shellQuote)].join(' ');
  const r = spawnSync(process.platform === 'win32' ? 'bash' : 'sh', ['-c', line], { encoding: 'utf8', timeout: 60000 });
  let back = null;
  try { back = JSON.parse(r.stdout); } catch { /* reported below */ }
  ok('U2 every argument survives the seam\'s shell byte for byte, including quotes, $, && and a backslash',
    show(back) === show(hostile), `${show(back)} from exit ${r.status} ${show(String(r.stderr || '').slice(0, 200))}`);
}

// ---- U3: the Docker environment ------------------------------------------------------------
{
  const snapshot = JSON.stringify(Object.entries(process.env).sort());
  const env = dockerEnv();
  ok('U3 the four credential variables are deleted, not merely unset',
    CREDS.every((n) => !(n in env)), show(CREDS.filter((n) => n in env)));
  ok('U3 MSYS_NO_PATHCONV is 1 and an unrelated variable is kept',
    env.MSYS_NO_PATHCONV === '1' && env[PASSTHROUGH] === SENTINELS[PASSTHROUGH], show([env.MSYS_NO_PATHCONV, env[PASSTHROUGH]]));
  ok('U3 building it does not change the runner\'s own environment',
    JSON.stringify(Object.entries(process.env).sort()) === snapshot);
}

// ---- U4: which ref name counts -------------------------------------------------------------
{
  const want = heldback.heldBackRef(ISSUE);
  const sha = (n) => String(n).repeat(40).slice(0, 40);
  const nearMisses = [
    `${sha(1)}\trefs/heads/refs/pipeline/heldback/${ISSUE}`,
    `${sha(2)}\trefs/pipeline/heldback/${ISSUE}0`,
    `${sha(3)}\trefs/pipeline/heldback/${ISSUE}/extra`,
    `${sha(4)}\trefs/pipeline/heldback/x${ISSUE}`,
    `${sha(5)}\trefs/heads/main`,
  ].join('\n');
  ok('U4 none of the near-miss ref names is read as the held-back ref', refSha(nearMisses, want) === null,
    show(refSha(nearMisses, want)));
  ok('U4 the exact ref name is found among the near misses',
    refSha(`${nearMisses}\n${sha(6)}\t${want}\n`, want) === sha(6), show(refSha(`${nearMisses}\n${sha(6)}\t${want}`, want)));
  ok('U4 a line whose first field is not a commit id is not read as one',
    refSha(`ref: refs/heads/main\t${want}`, want) === null, show(refSha(`ref: refs/heads/main\t${want}`, want)));
}

// ---- the behavioural half -------------------------------------------------------------------
async function behaviour() {
  const PASS = { result: 'pass', commit: hbCommit, testedCommit };
  const stateBefore = wsState();
  const envBefore = JSON.stringify(Object.entries(process.env).sort());

  // U5: absent
  {
    const entriesBefore = rootEntries();
    const r = await invoke({ remoteDir: path.join(tmp, 'no-such-remote.git') });
    ok('U5 a remote that cannot be asked resolves to neither absent nor pass',
      r.state === 'resolved' && r.value && r.value.result !== 'absent' && r.value.result !== 'pass', describe(r));
    ok('U5 a remote that cannot be asked runs no container and creates nothing',
      runCalls(r).length === 0 && show(rootEntries()) === show(entriesBefore), show(rootEntries()));
    ok('U5 a remote that cannot be asked is reported on the error channel',
      r.logCalls.some((c) => c.level === 'error' && c.args[0] === TRACE && typeof c.args[1] === 'string'), show(r.logCalls));
    ok('U5 no log message about a missing ref is written when the remote could not be asked',
      !r.logCalls.some((c) => c.args.some((a) => typeof a === 'string' && a.includes('no held-back ref'))), show(r.logCalls));

    const bare = path.join(tmp, 'remote-no-ref.git');
    must(tmp, ['init', '--quiet', '--bare', '-b', 'main', bare]);
    must(seed, ['push', '--quiet', bare, 'main', `${hbCommit}:refs/pipeline/heldback/${ISSUE}0`]);
    const a = await invoke({ remoteDir: bare });
    ok('U5 a remote carrying only the neighbouring id gives exactly { result: "absent" }',
      a.state === 'resolved' && show(a.value) === show({ result: 'absent' }), describe(a));
    ok('U5 absent creates nothing under the workspace root and runs no container',
      a.calls.length === 0 && show(rootEntries()) === show(entriesBefore), show(rootEntries()));
  }

  // U6: pass, fail, the output tail, and Docker's own codes
  const first = await invoke({ control: { exit: 0, stdout: 'on out\n', stderr: 'on err\n' } });
  ok('U6 exit 0 gives pass, with commit and testedCommit and no output key',
    first.state === 'resolved' && show(first.value) === show(PASS), `${describe(first)} — expected ${show(PASS)}`);
  {
    const f = await invoke({ control: { exit: 1 } });
    ok('U6 exit 1 with nothing written gives fail, with no output key',
      f.state === 'resolved' && show(f.value) === show({ result: 'fail', commit: hbCommit, testedCommit }), describe(f));
    let filler = '';
    for (let i = 0; filler.length < 4000; i++) filler += `${String(i).padStart(4, '0')}\n`;
    const written = `HEAD${filler}TAIL\n\n`;
    const t = await invoke({ control: { exit: 1, stderr: written } });
    ok('U6 the output of a failure is the last 1500 characters, untrimmed, from standard error',
      t.state === 'resolved' && t.value && t.value.output === written.slice(-heldback.OUTPUT_TAIL_CHARS)
      && t.value.output.length === heldback.OUTPUT_TAIL_CHARS,
      t.value && typeof t.value.output === 'string' ? `${t.value.output.length} chars, ends ${show(t.value.output.slice(-6))}` : describe(t));
    const both = await invoke({ control: { exit: 1, stdout: 'OUT-FIRST\n', stderr: 'ERR-SECOND\n' } });
    ok('U6 both streams land in one buffer', both.state === 'resolved' && both.value
      && /OUT-FIRST/.test(String(both.value.output)) && /ERR-SECOND/.test(String(both.value.output)), describe(both));
    for (const code of [125, 126, 127]) {
      const d = await invoke({ control: { exit: code } });
      ok(`U6 exit ${code} is not a test failure and not a pass`,
        d.state === 'resolved' && d.value && d.value.result !== 'fail' && d.value.result !== 'pass', describe(d));
    }
  }

  // U7: the arguments, once — the frozen suite owns the full rule set
  {
    const rec = runCalls(first)[0] || { argv: [], env: {}, mounts: [] };
    ok('U7 exactly one Docker command ran for the passing call', first.calls.length === 1 && runCalls(first).length === 1,
      show(first.calls.map((c) => c.argv)));
    ok('U7 run comes first and the last four arguments are the image, sh, -c and the fork point\'s command',
      rec.argv[0] === 'run' && show(rec.argv.slice(-4)) === show([IMAGE, 'sh', '-c', LAST_ARG]), show(rec.argv.slice(-4)));
    ok('U7 the branch\'s own pipeline.config.json is not the command that ran',
      !String(rec.argv[rec.argv.length - 1]).includes('branch-own'), show(rec.argv[rec.argv.length - 1]));
    ok('U7 the network is none, the working directory is /workspace and each option is its own argument',
      rec.argv.includes('--network') && rec.argv[rec.argv.indexOf('--network') + 1] === 'none'
      && rec.argv.includes('-w') && rec.argv[rec.argv.indexOf('-w') + 1] === '/workspace'
      && rec.argv.includes('--rm') && !rec.argv.some((a) => /^--(network|name)=/.test(a)), show(rec.argv));
    ok('U7 no variable is passed to the container', !rec.argv.slice(0, -1).some((a) => a === '-e' || a.startsWith('--env')), show(rec.argv));
    ok('U7 no -v host path contains a backslash',
      rec.argv.filter((a, i) => rec.argv[i - 1] === '-v').every((v) => !v.includes('\\')), show(rec.argv.filter((a, i) => rec.argv[i - 1] === '-v')));
    ok('U7 the four credential variables do not reach Docker and MSYS_NO_PATHCONV does',
      CREDS.every((n) => rec.env[n] === null) && rec.env.MSYS_NO_PATHCONV === '1' && rec.env[PASSTHROUGH] === SENTINELS[PASSTHROUGH],
      show(rec.env));

    // U8: what is mounted
    const exportM = rec.mounts.find((m) => m.value.endsWith(':/workspace'));
    const testsM = rec.mounts.find((m) => m.value.endsWith(`:/workspace/tests/heldback/${ISSUE}:ro`));
    const files = (m) => (m ? m.entries.filter((e) => e.type === 'file') : []);
    const bytes = (m, p) => { const e = files(m).find((x) => x.path === p); return e ? Buffer.from(e.b64, 'base64') : null; };
    ok('U8 both mount folders were readable while the container ran',
      !!exportM && !!testsM && exportM.error === null && testsM.error === null,
      show(rec.mounts.map((m) => ({ value: m.value, error: m.error }))));
    ok('U8 the two folders are two different entries directly under the workspace root, neither inside ws.dir',
      !!exportM && !!testsM
      && [exportM.host, testsM.host].every((h) => {
        const rel = path.relative(wsRoot, path.resolve(h));
        return !rel.startsWith('..') && rel.split(path.sep)[0].startsWith('heldback-')
          && path.relative(wsDir, path.resolve(h)).startsWith('..');
      })
      && path.relative(wsRoot, exportM.host).split(path.sep)[0] !== path.relative(wsRoot, testsM.host).split(path.sep)[0],
      show([exportM && exportM.host, testsM && testsM.host]));
    // The discriminating fixture: a tree whose own .gitattributes demands CRLF, exported on
    // a host whose global config demands it too. Only a blob-level export survives this.
    const work = bytes(exportM, 'work.txt');
    ok('U8 a file is exported with exactly its committed bytes, although .gitattributes and the global config both demand CRLF',
      !!work && work.equals(Buffer.from(WORK)), work ? show(work.toString('utf8')) : 'work.txt is missing');
    const spaced = bytes(exportM, 'a file with space.txt');
    ok('U8 a committed path containing a space is exported', !!spaced && spaced.equals(Buffer.from(SPACED)),
      show(files(exportM).map((e) => e.path)));
    const tool = files(exportM).find((e) => e.path === 'bin/tool.sh');
    ok('U8 a file committed as 100755 is exported executable',
      !!tool && (process.platform === 'win32' || (tool.mode & 0o111) !== 0), show(tool && tool.mode));
    ok('U8 the export holds exactly the tested commit\'s files — no stray.txt, no .run, no .git',
      show(files(exportM).map((e) => e.path).sort())
      === show(['.gitattributes', 'a file with space.txt', 'bin/tool.sh', 'pipeline.config.json', 'work.txt']),
      show(files(exportM).map((e) => e.path).sort()));
    ok('U8 the read-only folder holds the held-back files with the issue prefix stripped, nested paths kept',
      show(files(testsM).map((e) => e.path).sort()) === show(['deep/nested_case.js', 'flat case.js']),
      show(files(testsM).map((e) => e.path).sort()));
    ok('U8 the held-back files have exactly their committed bytes',
      String(bytes(testsM, 'flat case.js')) === HB_FLAT && String(bytes(testsM, 'deep/nested_case.js')) === HB_NESTED,
      show([String(bytes(testsM, 'flat case.js')), String(bytes(testsM, 'deep/nested_case.js'))]));
    ok('U8 nothing else of the held-back commit is mounted (no README.md, nothing from the neighbouring id)',
      !files(testsM).some((e) => /README|decoy/.test(e.path)), show(files(testsM).map((e) => e.path)));
    ok('U8 commit is the SHA the remote lists, not the one the workspace\'s own ref names',
      first.state === 'resolved' && first.value.commit === hbCommit && first.value.commit !== wsOwnRefCommit, describe(first));
    ok('U8 testedCommit is refs/heads/<ws.branch>, not the HEAD the container left behind',
      first.state === 'resolved' && first.value.testedCommit === testedCommit && first.value.testedCommit !== headCommit,
      describe(first));
  }

  // U9: the workspace is left as it was
  {
    const after = wsState();
    ok('U9 ws.dir keeps the same refs — the held-back commit was not fetched into it', after.refs === stateBefore.refs,
      `${stateBefore.refs} -> ${after.refs}`);
    ok('U9 ws.dir keeps the same git status and .git/config, and has no worktree record',
      after.status === stateBefore.status && after.config === stateBefore.config
      && !fs.existsSync(path.join(wsDir, '.git', 'worktrees')), after.status);
    ok('U9 the held-back commit is still absent from ws.dir',
      plain(wsDir, ['cat-file', '-e', hbCommit]).status !== 0);
    ok('U9 the runner\'s own environment is unchanged by the calls',
      JSON.stringify(Object.entries(process.env).sort()) === envBefore);
  }

  // U10: only two cfg properties, ever
  {
    const r = await invoke({ control: { exit: 0 } });
    ok('U10 only cfg.targetRepoRemote and cfg.image are read',
      show([...r.reads].sort()) === show(['image', 'targetRepoRemote']), show([...r.reads].sort()));
    ok('U10 only info and error are called on log', r.logCalls.every((c) => c.level === 'info' || c.level === 'error')
      && r.logCalls.every((c) => c.args.length === 2 && c.args[0] === TRACE && typeof c.args[1] === 'string'), show(r.logCalls));
  }

  // U11: the call does not block the event loop
  {
    const marker = path.join(tmp, 'release.marker');
    const r = await invoke({
      control: { waitMarker: fwd(marker) },
      limitMs: 30000,
      afterCall: (before) => {
        const poll = setInterval(() => {
          if (stubCalls().length > before) { fs.writeFileSync(marker, 'go\n'); clearInterval(poll); }
        }, 25);
        return () => clearInterval(poll);
      },
    });
    ok('U11 a timer set after the call fires while the container runs, so the result is pass',
      r.state === 'resolved' && show(r.value) === show(PASS), describe(r));
  }
}

// ---- U12: structural — the rules no behavioural fixture can hold ---------------------------
{
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'runner', 'heldback.js'), 'utf8');
  const code = src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  ok('U12 Docker is never spawned synchronously', !/spawnSync\s*\(\s*['"]docker/.test(code) && !/spawnSync\s*\(\s*seam/.test(code), 'a spawnSync docker call is present');
  ok('U12 the two environment variables are read inside a function, never at module scope',
    /process\.env\.PIPELINE_DOCKER_CMD/.test(code) && !/^(const|let|var)\s+\w+\s*=\s*process\.env\.(PIPELINE_|)/m.test(code));
  ok('U12 nothing writes to the task workspace: the only git subcommands aimed at ws.dir are reads',
    !/git\(\s*ws\.dir\s*,\s*\[\s*'(fetch|checkout|worktree|update-ref|config|add|commit|reset|clone|read-tree|checkout-index)'/.test(code)
    && !/gitText\(\s*ws\.dir\s*,\s*\[\s*'(fetch|checkout|worktree|update-ref|config|add|commit|reset|clone|read-tree|checkout-index)'/.test(code));
}

(async () => {
  if (fixtureOk) {
    try {
      await behaviour();
    } catch (e) {
      ok(`the checker ran without throwing (${e && e.stack ? String(e.stack).split('\n').slice(0, 3).join(' | ') : e})`, false);
    }
  } else {
    ok('the behavioural checks did not run: the fixture could not be built', false);
  }
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* best effort */ }
  process.exit(failed);
})();
