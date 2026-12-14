#!/usr/bin/env node
// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Unit suite for how runner/publish.js's openPr hands a PR body to gh (DESIGN.md §4.5;
// change-log row `pr-body-file`; STATUS defect 14).
//
// THE DEFECT: openPr passed the body as `--body <body>`. Windows caps one command line at
// about 32,000 characters, buildPrBody embeds the whole issue spec plus acceptance output,
// and a long spec pushed past the cap — spawnSync failed before gh started, the reason sat
// in r.error (never read), stdout and stderr were empty, and the log said
// `PR creation failed for <branch>: ` and nothing else. Two tasks of one real batch lost
// their PR that way.
//
// What this proves, and how each check would fail on the old code:
//   * a 100,000-character body reaches a stand-in gh BYTE-IDENTICAL through PR_BODY_FILE —
//     the same file real gh is handed — and the PR opens; the check pins the received
//     VALUE, not just that the call returned. (The cap itself is on the COMMAND LINE, so
//     the seam, which never put the body there, did not hit it: a 100,000-character
//     PR_BODY reaches a child on the reference host. What the seam cannot show is the
//     real-gh argv, which is why that half is checked at the source below.)
//   * PR_BODY still carries the body, long or short (existing suites read it);
//   * a tool that cannot START is logged with its reason — driven for real by emptying
//     PATH, for the seam branch and for the real-gh branch alike;
//   * the real-gh argv carries --body-file and never --body — a source check, because no
//     real gh runs here and a behavioural test of that branch would go quiet the moment
//     an edit dropped the flag (defect 12's lesson).
//
// Plain Node, no framework, no Docker, no network, no real gh. Fixtures live under one
// throwaway OS temp directory. The stand-in gh is a .js run through process.execPath,
// never a #!/bin/sh script (EFTYPE on the Windows host).
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
let failed = 0;
let count = 0;
function check(label, ok) {
  count += 1;
  if (ok) console.log(`ok - ${label}`);
  else { failed += 1; console.log(`FAIL - ${label}`); }
}
const fwd = (p) => p.split(path.sep).join('/');
const q = (s) => `"${s}"`;

const { openPr } = require(path.join(ROOT, 'runner', 'publish.js'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-body-test-'));
const ws = path.join(tmp, 'ws');
fs.mkdirSync(ws);
const received = path.join(tmp, 'received.json');

// The stand-in records what reached it: the body file's content, whether PR_BODY was set
// and to what, and the branch and title; then prints a PR URL as gh does.
const ghStub = path.join(tmp, 'gh-stub.js');
fs.writeFileSync(ghStub, [
  "'use strict';",
  "const fs = require('fs');",
  'const e = process.env;',
  "const file = e.PR_BODY_FILE ? fs.readFileSync(e.PR_BODY_FILE, 'utf8') : null;",
  'fs.writeFileSync(process.env.STUB_RECEIVED, JSON.stringify({ file, bodyFile: e.PR_BODY_FILE, envBody: e.PR_BODY === undefined ? null : e.PR_BODY, branch: e.PR_BRANCH, title: e.PR_TITLE }));',
  "process.stdout.write('https://example.invalid/pr/7\\n');",
  '',
].join('\n'));

function logger() {
  const lines = [];
  return { lines, info(t, m) { lines.push(`INFO ${m}`); }, error(t, m) { lines.push(`ERROR ${m}`); } };
}
function withEnv(vars, fn) {
  const saved = {};
  for (const k of Object.keys(vars)) { saved[k] = process.env[k]; if (vars[k] === undefined) delete process.env[k]; else process.env[k] = vars[k]; }
  try { return fn(); } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}
const seam = { PIPELINE_GH_CMD: `${q(process.execPath)} ${q(fwd(ghStub))}`, STUB_RECEIVED: received };

// ==== a body far past both Windows caps ==================================================
// Distinct, non-repeating content (line numbers) so a truncated or reordered copy cannot
// compare equal; a multi-byte character and a backtick so encoding and shell quoting are
// exercised too.
const bigLines = [];
for (let i = 0; bigLines.join('\n').length < 100000; i++) bigLines.push(`line ${i} — spec text with \`code\` and "quotes" $HOME`);
const big = bigLines.join('\n');
check(`fixture body is past the 32,767-character caps (${big.length} chars)`, big.length > 40000);
fs.rmSync(received, { force: true });
const L1 = logger();
const r1 = withEnv(seam, () => openPr(ws, { branch: 'task/app-1', title: 'app-1: long spec', body: big, baseBranch: 'main', log: L1, traceId: 't' }));
let got1 = null;
try { got1 = JSON.parse(fs.readFileSync(received, 'utf8')); } catch { got1 = null; }
check(`long body: openPr reports ok (got ${JSON.stringify(r1)})`, Boolean(r1) && r1.ok === true);
check('long body: the PR URL is the one the stand-in printed', Boolean(r1) && r1.url === 'https://example.invalid/pr/7');
check('long body: the stand-in was actually invoked', Boolean(got1));
check(`long body: the full body arrived byte-identical through PR_BODY_FILE (${got1 && got1.file ? got1.file.length : 0} of ${big.length} chars)`,
  Boolean(got1) && got1.file === big);
check('long body: PR_BODY still carries it, unchanged', Boolean(got1) && got1.envBody === big);
check('long body: branch and title still reach the seam', Boolean(got1) && got1.branch === 'task/app-1' && got1.title === 'app-1: long spec');
check('long body: body file is host-owned outside the workspace and removed afterward',
  Boolean(got1 && got1.bodyFile) && !path.resolve(got1.bodyFile).startsWith(path.resolve(ws) + path.sep) && !fs.existsSync(got1.bodyFile));
check('long body: "opened PR" logged, no failure logged',
  L1.lines.some((l) => l.includes('opened PR: https://example.invalid/pr/7')) && !L1.lines.some((l) => l.startsWith('ERROR')));

// ==== a short body keeps the existing seam contract ======================================
fs.rmSync(received, { force: true });
const small = 'a short body\nwith two lines';
const r2 = withEnv(seam, () => openPr(ws, { branch: 'task/app-2', title: 't', body: small, baseBranch: 'main', log: logger(), traceId: 't' }));
let got2 = null;
try { got2 = JSON.parse(fs.readFileSync(received, 'utf8')); } catch { got2 = null; }
check('short body: ok', Boolean(r2) && r2.ok === true);
check('short body: PR_BODY still carries it (existing suites read it)', Boolean(got2) && got2.envBody === small);
check('short body: PR_BODY_FILE carries it too', Boolean(got2) && got2.file === small);

// ==== a tool that cannot start is logged WITH its reason =================================
// Emptying PATH makes `sh` (the seam) and `gh` (the real branch) unresolvable, which is the
// same shape as the original failure: a non-numeric status, empty output, reason in r.error.
const L3 = logger();
const r3 = withEnv({ ...seam, PIPELINE_GH_CMD: 'missing-review-seam-command-987654321' }, () => openPr(ws, { branch: 'task/app-3', title: 't', body: small, baseBranch: 'main', log: L3, traceId: 't' }));
const e3 = L3.lines.find((l) => l.startsWith('ERROR PR creation failed for task/app-3')) || '';
check(`seam cannot start: openPr reports not ok (got ${JSON.stringify(r3)})`, Boolean(r3) && r3.ok === false);
check(`seam cannot start: the logged reason is not empty (${JSON.stringify(e3)})`,
  /missing-review-seam-command-987654321/.test(e3));
const L4 = logger();
const r4 = withEnv({ PIPELINE_GH_CMD: undefined, PATH: '', Path: undefined }, () => openPr(ws, { branch: 'task/app-4', title: 't', body: small, baseBranch: 'main', log: L4, traceId: 't' }));
const e4 = L4.lines.find((l) => l.startsWith('ERROR PR creation failed for task/app-4')) || '';
check('real gh cannot start: openPr reports not ok', Boolean(r4) && r4.ok === false);
check(`real gh cannot start: the logged reason names gh and the error (${JSON.stringify(e4)})`, /gh.*ENOENT/.test(e4));

// ==== the actual CLI branch, with a substituted leaf spawn (no real forge) =============
const cp = require('child_process');
const modulePath = require.resolve(path.join(ROOT, 'runner', 'publish.js'));
const cached = require.cache[modulePath];
const originalSpawn = cp.spawnSync;
let observed;
try {
  cp.spawnSync = (cli, args) => {
    const index = args.indexOf('--body-file');
    const bodyFile = index >= 0 ? args[index + 1] : null;
    observed = { cli, args, bodyFile, body: bodyFile ? fs.readFileSync(bodyFile, 'utf8') : null };
    return { status: 0, stdout: 'https://example.invalid/pr/9\n', stderr: '' };
  };
  delete require.cache[modulePath];
  const leaf = require(modulePath);
  const result = withEnv({ PIPELINE_GH_CMD: undefined }, () => leaf.openPr(ws,
    { branch: 'task/app-cli', title: 't', body: big, log: logger(), traceId: 't' }));
  check('actual GitHub argv uses body-file, not the large inline body', result.ok &&
    observed.cli === 'gh' && observed.args.includes('--body-file') &&
    !observed.args.includes('--body') && !observed.args.includes(big));
  check('actual GitHub body file preserves exact Unicode/newline bytes', observed.body === big);
  check('actual CLI body file is removed after success', Boolean(observed.bodyFile) && !fs.existsSync(observed.bodyFile));
} finally {
  cp.spawnSync = originalSpawn;
  require.cache[modulePath] = cached;
}
// A container-controlled .run junction must not redirect the host's body-file write.
const outside = path.join(tmp, 'outside'); fs.mkdirSync(outside);
const victim = path.join(outside, 'pr-body.md'); fs.writeFileSync(victim, 'keep');
fs.symlinkSync(outside, path.join(ws, '.run'), process.platform === 'win32' ? 'junction' : 'dir');
const protectedResult = withEnv(seam, () => openPr(ws,
  { branch: 'task/app-symlink', title: 't', body: big, log: logger(), traceId: 't' }));
check('workspace .run symlink cannot redirect a host body write', protectedResult.ok && fs.readFileSync(victim, 'utf8') === 'keep');

// ==== endpoint mode: the body states the mode, and the address never leaves ==============
// §4.8, §4.12 (change-log row `model-endpoint`). Two separable things, both re-runnable
// because they are the half of tests/acceptance/repo-yf0/ that nothing re-runs:
//
//   * buildPrBody's endpoint block — the fixed sentence plus the model labelled as named in
//     the run config — and the fact that omitting the key leaves the text it always had.
//   * the scrubber's ORDER. Replacing the bare host before the longer forms leaves
//     `http://[endpoint]:8080/v1` behind, which is the address still perfectly legible. A
//     fixture asserting only "the body no longer contains the bare host" passes either way;
//     the NEAR MISSES below are what separate the two implementations.
const { buildPrBody, scrubEndpoint, endpointForms, ENDPOINT_SENTENCE, CONFIG_NAMED } = require(path.join(ROOT, 'runner', 'publish.js'));
const EP = { url: 'http://192.168.50.10:8080/v1', model: 'fixture-local-model' };
const bodyArgs = {
  issueMarkdown: '# app-ep: thing\n\nspec', status: { changeSummary: 'changed' },
  verify: { acceptance: 'pass', regressions: 'absent' }, outcome: { status: 'done' },
  branch: 'task/app-ep', runId: 'run-ep',
};
const plain = buildPrBody(bodyArgs);
const withEp = buildPrBody({ ...bodyArgs, endpoint: EP });
check('endpoint: a call with no endpoint key is byte-identical to the current body',
  plain === buildPrBody({ ...bodyArgs, endpoint: undefined }) && !plain.includes(ENDPOINT_SENTENCE));
check('endpoint: the body carries the fixed alternate-endpoint sentence', withEp.includes(ENDPOINT_SENTENCE));
check('endpoint: the body labels the model as named in the run config',
  withEp.split('\n').some((l) => l.includes(EP.model) && l.includes(CONFIG_NAMED)));
// Stronger than "the sentence is present": the block is exactly two lines plus the blank
// separator, inserted, and nothing else in the body moved.
const epLines = withEp.split('\n');
const epAt = epLines.findIndex((l) => l.includes(ENDPOINT_SENTENCE));
check('endpoint: removing the two-line block and its separator gives back exactly the default body',
  epAt > 0 && [...epLines.slice(0, epAt - 1), ...epLines.slice(epAt + 2)].join('\n') === plain);
check('endpoint: buildPrBody never writes the address itself', !withEp.includes('192.168.50.10'));
// The model name is the one thing the host writes that a scrub could eat.
check('endpoint: the labelled model survives the scrub of its own body',
  scrubEndpoint(withEp, EP).split('\n').some((l) => l.includes(EP.model) && l.includes(CONFIG_NAMED)));

// The near misses. Each expected value is a whole sentence, so a replacement that leaves
// scheme, port or path standing fails on the text around it rather than on a substring.
const cases = [
  [EP, 'GET http://192.168.50.10:8080/v1 now', 'GET [endpoint] now', 'full URL, scheme and path included'],
  [EP, 'dial 192.168.50.10:8080 now', 'dial [endpoint] now', 'host:port, the port not left behind'],
  [EP, 'ping 192.168.50.10 now', 'ping [endpoint] now', 'bare host'],
  [EP, 'a http://192.168.50.10:8080/v1 b 192.168.50.10:8080 c 192.168.50.10 d',
    'a [endpoint] b [endpoint] c [endpoint] d', 'all three forms in one string, longest first'],
  [{ url: 'https://models.example.test:8443', model: 'm' }, 'at https://models.example.test:8443/v1/chat end',
    'at [endpoint]/v1/chat end', 'an https URL named by hostname, path not part of the config URL'],
  [{ url: 'https://models.example.test:8443', model: 'm' }, 'host models.example.test:8443 and models.example.test end',
    'host [endpoint] and [endpoint] end', 'hostname with and without its port'],
];
for (const [endpoint, input, want, label] of cases) {
  const got = scrubEndpoint(input, endpoint);
  check(`scrub: ${label} (got ${JSON.stringify(got)})`, got === want);
}
check('scrub: a dot in an address is a literal dot, not a regex wildcard',
  scrubEndpoint('192x168x50x10 stays', EP) === '192x168x50x10 stays');

// Letter case. Every form is matched without regard to case, in the SCHEME as well as the
// host (change-log row `model-endpoint`): a host name is case-insensitive to every
// resolver, the URL parser lower-cases whatever the config wrote, and most of the body is
// container text that re-spells the address however it pleases. The near misses here are
// the only thing that separates a case-insensitive replacement from a case-sensitive one —
// "the body no longer contains the exact string the config wrote" is green either way.
// Each expected value is a whole sentence, so the surrounding words and THEIR letter case
// are pinned alongside the replacement.
const NAME_EP = { url: 'https://models.example.test:8443', model: 'm' };
const CAP_EP = { url: 'https://Models.Example.Test:8443', model: 'm' };
const caseCases = [
  [NAME_EP, 'GET HTTPS://Models.Example.Test:8443 now', 'GET [endpoint] now',
    'the config lower case, the text mixed — scheme and host both ignored for case'],
  [NAME_EP, 'dial MODELS.EXAMPLE.TEST:8443 now', 'dial [endpoint] now', 'host:port shouted'],
  [NAME_EP, 'ping mOdElS.eXaMpLe.TeSt now', 'ping [endpoint] now', 'bare host in a third mix'],
  [CAP_EP, 'GET https://models.example.test:8443 now', 'GET [endpoint] now',
    'the config capitalised, the text lower case'],
  [CAP_EP, 'host Models.Example.Test:8443 and MODELS.example.TEST end', 'host [endpoint] and [endpoint] end',
    'the config capitalised, one form as written and one shouted'],
  [CAP_EP, 'at HTTPS://MODELS.EXAMPLE.TEST:8443/v1/chat end', 'at [endpoint]/v1/chat end',
    'a longer path than the config URL, shouted — the path survives, the address does not'],
  [{ url: 'http://192.168.50.10:8080/v1', model: 'm' }, 'GET HTTP://192.168.50.10:8080/v1 now',
    'GET [endpoint] now', 'a numeric address whose SCHEME is the only thing with letters'],
];
for (const [endpoint, input, want, label] of caseCases) {
  const got = scrubEndpoint(input, endpoint);
  check(`scrub case: ${label} (got ${JSON.stringify(got)})`, got === want);
}
// The replacement is case-insensitive, never case-DESTROYING: nothing but the matched run
// may change, and text that merely resembles the address is not the address.
check('scrub case: the letter case of the words around a replacement is kept',
  scrubEndpoint('AlphA ping Models.Example.TEST fine OMEGA', NAME_EP) === 'AlphA ping [endpoint] fine OMEGA');
check('scrub case: text that is not the address is left alone whatever its case',
  scrubEndpoint('EXAMPLE.TEST and Models and MODELSxEXAMPLExTEST and port 8443 stay', NAME_EP)
  === 'EXAMPLE.TEST and Models and MODELSxEXAMPLExTEST and port 8443 stay');
check('scrub case: the placeholder is written literally, not as a substitution pattern',
  scrubEndpoint('ping models.example.test now', NAME_EP) === 'ping [endpoint] now');
check('scrub: no endpoint leaves the text untouched, address-shaped or not',
  scrubEndpoint('ping 192.168.50.10 now', undefined) === 'ping 192.168.50.10 now'
  && scrubEndpoint('ping 192.168.50.10 now', {}) === 'ping 192.168.50.10 now');
check('scrub: an unparseable endpoint URL scrubs nothing rather than throwing',
  scrubEndpoint('ping 192.168.50.10 now', { url: 'not a url', model: 'm' }) === 'ping 192.168.50.10 now');
check('scrub: the forms are ordered longest first',
  endpointForms(EP).every((f, i, a) => i === 0 || a[i - 1].length >= f.length));
// openPr is where the scrub must happen: one point, so the file and the value agree.
fs.rmSync(received, { force: true });
const epBody = buildPrBody({ ...bodyArgs, endpoint: EP, status: { changeSummary: 'dial 192.168.50.10:8080 now' } });
const rEp = withEnv(seam, () => openPr(ws, { branch: 'task/app-ep', title: 't', body: epBody, baseBranch: 'main', endpoint: EP, log: logger(), traceId: 't' }));
let gotEp = null;
try { gotEp = JSON.parse(fs.readFileSync(received, 'utf8')); } catch { gotEp = null; }
check('endpoint: openPr opened the request', Boolean(rEp) && rEp.ok === true);
check('endpoint: openPr scrubbed the body FILE and the body BY VALUE identically',
  Boolean(gotEp) && gotEp.file === gotEp.envBody && gotEp.file === scrubEndpoint(epBody, EP));
check('endpoint: neither copy carries the address', Boolean(gotEp)
  && !gotEp.file.includes('192.168.50.10') && !gotEp.envBody.includes('192.168.50.10')
  && gotEp.file.includes('dial [endpoint] now'));
// The control: the same body with no endpoint handed to openPr is published untouched.
fs.rmSync(received, { force: true });
withEnv(seam, () => openPr(ws, { branch: 'task/app-ep2', title: 't', body: epBody, baseBranch: 'main', log: logger(), traceId: 't' }));
let gotCtl = null;
try { gotCtl = JSON.parse(fs.readFileSync(received, 'utf8')); } catch { gotCtl = null; }
check('endpoint: openPr with no endpoint passes the body through byte-identical',
  Boolean(gotCtl) && gotCtl.file === epBody && gotCtl.envBody === epBody);

// ---- the held-back pass line (§4.4, change-log row `held-back-tests`) ---------------------
// The pass line is one line beside the other verdicts, so "the body says pass somewhere" is
// satisfied by an implementation that puts it anywhere at all. What is pinned here instead:
// its PLACE (directly after the regression line, which is where a reader reads the three
// gates as one list), and — the half that actually discriminates — that removing that ONE
// line gives back the current body byte for byte, so a second copy, a moved line or a
// reworded neighbour is red rather than green.
//
// The negative cases are the reason this lives in a re-runnable suite at all. A `fail` or an
// `error` never reaches a PR body on today's code, because the outcome was overridden to
// `failed` and publish() opens no request — so a held-back block drawn for them would be
// invisible to every behavioural test of a real run, and would publish the reason code and
// the output tail, which §4.4 keeps on the host. The paired pass control above each negative
// is what makes "the body is unchanged" mean more than "nothing reads the key".
const HB_PASS_LINE = '- Held-back tests: **pass**';
const hbPass = buildPrBody({ ...bodyArgs, heldBack: { result: 'pass' } });
const hbLines = hbPass.split('\n');
const hbAt = hbLines.indexOf(HB_PASS_LINE);
const regAt = hbLines.findIndex((l) => l.startsWith('- Regression suite:'));
check('held-back: a pass adds the line exactly once and nothing else matching held-back',
  hbLines.filter((l) => l === HB_PASS_LINE).length === 1
  && hbLines.filter((l) => /held-back/i.test(l)).length === 1);
check('held-back: the pass line sits directly after the one regression line',
  hbAt > 0 && regAt >= 0 && regAt === hbAt - 1
  && hbLines.filter((l) => l.startsWith('- Regression suite:')).length === 1);
check('held-back: removing that one line gives back the current body byte for byte',
  hbAt >= 0 && [...hbLines.slice(0, hbAt), ...hbLines.slice(hbAt + 1)].join('\n') === plain);
check('held-back: a pass carrying the commits H3 records adds the same line and neither SHA',
  buildPrBody({ ...bodyArgs, heldBack: { result: 'pass', commit: 'a'.repeat(40), testedCommit: 'b'.repeat(40) } })
  === hbPass && !hbPass.includes('a'.repeat(40)));
for (const [label, hb] of [
  ['absent', undefined],
  ['null', null],
  ['a result this body never shows (fail, with an output tail)',
    { result: 'fail', commit: 'a'.repeat(40), testedCommit: 'b'.repeat(40), output: 'HB-UNIT-OUT' }],
  ['a result this body never shows (error, with a reason and an output tail)',
    { result: 'error', reason: 'hb-unit-reason', output: 'HB-UNIT-OUT' }],
  ['a verdict of absent — the project has no held-back set', { result: 'absent' }],
]) {
  const got = buildPrBody({ ...bodyArgs, heldBack: hb });
  check(`held-back: ${label} gives exactly the current body, with no held-back text, reason or output`,
    got === plain && !/held-back/i.test(got) && !got.includes('HB-UNIT-OUT') && !got.includes('hb-unit-reason'));
}
// A row with no verifier evidence has no regression line for the pass line to follow, so it
// gets none — the held-back verdict is evidence ABOUT verification, and this row collected
// none. The control beside it is the same input WITH evidence, which does get the line.
const noVerify = { ...bodyArgs, verify: null };
check('held-back: a pass on a row with no verifier evidence gives exactly that row\'s current body',
  buildPrBody({ ...noVerify, heldBack: { result: 'pass' } }) === buildPrBody(noVerify)
  && !/held-back/i.test(buildPrBody({ ...noVerify, heldBack: { result: 'pass' } }))
  && buildPrBody(noVerify).includes('- (no verifier evidence collected)'));
// publish() is the caller that has to THREAD the key: a body built without it is well-formed
// and silently missing the line, which no check on buildPrBody alone can see. Source-level,
// because reaching publish()'s PR branch for real needs a remote, a forge and a clone.
const publishSrc = fs.readFileSync(path.join(ROOT, 'runner', 'publish.js'), 'utf8');
const buildCalls = publishSrc.split('\n').filter((l) => /buildPrBody\(\{/.test(l));
check('held-back: every buildPrBody call inside runner/publish.js passes heldBack through',
  buildCalls.length >= 1 && buildCalls.every((l) => /\bheldBack\b/.test(l)));
// `}, log, tr)` also closes earlier calls in this file, so the end of the argument object is
// searched FROM the publish call, never from the top — indexOf from 0 yields a negative-length
// slice and an empty string, which passes nothing and looks like a missing pass-through.
const runSrc = fs.readFileSync(path.join(ROOT, 'runner', 'run.js'), 'utf8');
const pubAt = runSrc.indexOf('publish(cfg, {');
const pubEnd = pubAt < 0 ? -1 : runSrc.indexOf('}, log, tr)', pubAt);
check('held-back: runOneTask hands its held-back result to publish',
  pubAt >= 0 && pubEnd > pubAt && /^\s*heldBack,\s*$/m.test(runSrc.slice(pubAt, pubEnd)));

try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ }
console.log(`${count - failed}/${count} checks passed`);
process.exit(failed ? 1 : 0);
