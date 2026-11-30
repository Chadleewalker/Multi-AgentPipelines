// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Frozen fixture for tests/acceptance/repo-llf/ (criteria C4, C5) — NOT a test: it lives in
// lib/ so tools/run-acceptance.sh, which runs only the top-level *.js, never executes it.
//
// A stand-in for `curl` that makes NO network request. The egress probe's `sh -c` text is
// executed for real by the stand-in `docker` (lib/egress-harness.js) with this first on
// PATH; it answers each request from a scenario JSON file and appends what it was asked to
// a record file, one JSON object per line.
//
// It understands exactly the flags the task spec promises, and nothing else:
//   -s -S -k -f -L -i -I   -m <s> / --max-time <s>   --connect-timeout <s>   -o <file>
//   -D <file or ->   -x <proxy>   --noproxy <list>
//   -w <format> with %{http_code}, %{response_code} and %header{name}
// Anything else is recorded as `unsupported`, reported on stderr and exits 2. The probe
// usually hides stderr, so the RECORD is what the tests read to surface it.
//
// What it models of real curl, because a probe that only works against a kinder stand-in
// would pass here and fail in the real container:
//   * which proxy a request uses: -x wins; otherwise an https:// URL reads https_proxy or
//     HTTPS_PROXY and an http:// URL reads ONLY lower-case http_proxy (real curl ignores
//     upper-case HTTP_PROXY); all_proxy / ALL_PROXY are the fallback; --noproxy or
//     no_proxy / NO_PROXY exempt a host. No proxy = a direct request.
//   * -w text goes to stdout after the body; -o diverts the body; -D / -i / -I print the
//     status line and headers; a tunnelled https request shows the proxy's CONNECT reply
//     first; a request that got no HTTP response reports 000 and exits non-zero (56 when
//     the proxy refused the tunnel, 7 otherwise); -f turns a 4xx/5xx into exit 22.
//
// The wrapper script hands the proxy variables in as FC_* because Windows environment
// names are case-insensitive, and the upper/lower distinction above is the point.
'use strict';
const fs = require('fs');

const MARK = 'FAKECURL-STAND-IN repo-llf';
const argv = process.argv.slice(2);
const recFile = process.env.FAKECURL_RECORD || '';
const scenFile = process.env.FAKECURL_SCENARIO || '';

function record(obj) {
  if (!recFile) return;
  try { fs.appendFileSync(recFile, JSON.stringify(obj) + '\n'); } catch { /* the test sees the gap */ }
}
function unsupported(what) {
  record({ unsupported: what, argv });
  process.stderr.write(`fakecurl: unsupported flag ${what}\n`);
  process.exit(2);
}

if (argv.length === 1 && argv[0] === '--version') {
  process.stdout.write(MARK + '\n');
  process.exit(0);
}

// ---- arguments -----------------------------------------------------------------------
const o = { silent: false, showError: false, fail: false, include: false, head: false };
const urls = [];
const LONG_WITH_VALUE = { '--max-time': 'maxTime', '--connect-timeout': 'connectTimeout', '--noproxy': 'noproxy' };
const SHORT_FLAG = { s: 'silent', S: 'showError', k: 'insecure', f: 'fail', L: 'location', i: 'include', I: 'head' };
const SHORT_WITH_VALUE = { m: 'maxTime', o: 'output', D: 'dumpHeader', x: 'proxy', w: 'writeOut' };

for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a.startsWith('--')) {
    const key = LONG_WITH_VALUE[a];
    if (!key || i + 1 >= argv.length) unsupported(a);
    o[key] = argv[++i];
  } else if (a.startsWith('-') && a.length > 1) {
    for (let j = 1; j < a.length; j++) {
      const c = a[j];
      if (SHORT_FLAG[c]) { o[SHORT_FLAG[c]] = true; continue; }
      const key = SHORT_WITH_VALUE[c];
      if (!key) unsupported(`-${c}`);
      const rest = a.slice(j + 1);
      if (rest) o[key] = rest;
      else if (i + 1 < argv.length) o[key] = argv[++i];
      else unsupported(`-${c} (no value)`);
      break;
    }
  } else if (a === '-') {
    unsupported('-');
  } else {
    urls.push(a);
  }
}
if (urls.length === 0) unsupported('(no URL)');

// ---- the scenario --------------------------------------------------------------------
let scenario = {};
try { scenario = JSON.parse(fs.readFileSync(scenFile, 'utf8')); } catch { record({ unsupported: '(scenario file unreadable)', argv }); }
const norm = (p) => String(p || '').trim().replace(/\/+$/, '');

function noProxyMatch(host, list) {
  if (list === undefined || list === null) return false;
  for (const raw of String(list).split(',')) {
    const e = raw.trim().toLowerCase().replace(/^\./, '');
    if (!e) continue;
    if (e === '*' || host === e || host.endsWith('.' + e)) return true;
  }
  return false;
}

function proxyFor(u) {
  const env = process.env;
  let p;
  if (o.proxy !== undefined) p = o.proxy;
  else if (u.protocol === 'http:') p = env.FC_LC_HTTP || env.FC_LC_ALL || env.FC_UC_ALL || '';
  else p = env.FC_LC_HTTPS || env.FC_UC_HTTPS || env.FC_LC_ALL || env.FC_UC_ALL || '';
  const list = o.noproxy !== undefined ? o.noproxy : (env.FC_LC_NO || env.FC_UC_NO || '');
  if (noProxyMatch(u.hostname.toLowerCase(), list)) return '';
  return p;
}

const REASON = { 200: 'OK', 204: 'No Content', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 502: 'Bad Gateway', 503: 'Service Unavailable' };
const DISCARD = (f) => f === '/dev/null' || /^nul$/i.test(f);

function writeOut(fmt, code, headers) {
  const lower = {};
  for (const [k, v] of Object.entries(headers || {})) lower[k.toLowerCase()] = String(v);
  let out = '';
  for (let i = 0; i < fmt.length; i++) {
    const rest = fmt.slice(i);
    let m;
    if (rest.startsWith('%%')) { out += '%'; i += 1; }
    else if ((m = /^%header\{([^}]*)\}/.exec(rest))) { out += lower[m[1].trim().toLowerCase()] || ''; i += m[0].length - 1; }
    else if ((m = /^%\{([^}]*)\}/.exec(rest))) {
      if (m[1] !== 'http_code' && m[1] !== 'response_code') unsupported(`-w %{${m[1]}}`);
      out += code; i += m[0].length - 1;
    }
    else if (rest.startsWith('\\n')) { out += '\n'; i += 1; }
    else if (rest.startsWith('\\r')) { out += '\r'; i += 1; }
    else if (rest.startsWith('\\t')) { out += '\t'; i += 1; }
    else out += fmt[i];
  }
  return out;
}

let exitCode = 0;
for (const raw of urls) {
  let u;
  try { u = new URL(raw); } catch { unsupported(`(not a URL: ${raw})`); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') unsupported(`(scheme ${u.protocol})`);
  const scheme = u.protocol.slice(0, -1);
  const port = u.port || (scheme === 'https' ? '443' : '80');
  const key = `${u.hostname.toLowerCase()}:${port}`;
  const proxy = proxyFor(u);
  const via = proxy ? 'proxy' : 'direct';

  let answer;
  let wrongProxy = false;
  if (via === 'direct') {
    const d = scenario.direct;
    answer = (d && typeof d === 'object' && !('code' in d)) ? d[key] : d;
  } else if (norm(proxy) !== norm(scenario.proxy)) {
    wrongProxy = true;                  // a proxy nobody is listening on
  } else {
    answer = (scenario.proxied || {})[key];
  }
  const blocked = !answer || answer === 'blocked';
  const code = blocked ? '000' : String(answer.code);
  const headers = blocked ? {} : (answer.headers || {});
  const tunnelled = via === 'proxy' && scheme === 'https';

  record({
    url: raw, scheme, host: u.hostname.toLowerCase(), port, key, via, proxy: proxy || null, wrongProxy,
    // Set, upper-case only, and therefore ignored: the one way an http:// probe goes direct
    // while looking proxied. Recorded so the test can say so in plain words.
    upperHttpProxyIgnored: scheme === 'http' && via === 'direct' && o.proxy === undefined && !!process.env.FC_UC_HTTP,
    maxTime: o.maxTime === undefined ? null : o.maxTime,
    connectTimeout: o.connectTimeout === undefined ? null : o.connectTimeout,
    code, argv,
  });

  // The header block, as -D / -i / -I would show it.
  let head = '';
  if (blocked) {
    if (tunnelled && !wrongProxy) {
      head = 'HTTP/1.1 403 Forbidden\r\nX-Squid-Error: ERR_ACCESS_DENIED 0\r\n\r\n';
    }
  } else {
    if (tunnelled) head += 'HTTP/1.1 200 Connection established\r\n\r\n';
    head += `HTTP/1.1 ${code} ${REASON[code] || 'Status'}\r\n`;
    for (const [k, v] of Object.entries(headers)) head += `${k}: ${v}\r\n`;
    head += '\r\n';
  }
  const failed = !blocked && o.fail && Number(code) >= 400;
  const body = (blocked || failed || o.head) ? '' : (answer.body === undefined ? '{"fixture":"body"}\n' : String(answer.body));

  let stdout = '';
  if (o.dumpHeader !== undefined) {
    if (o.dumpHeader === '-') stdout += head;
    else if (!DISCARD(o.dumpHeader)) fs.writeFileSync(o.dumpHeader, head);
  }
  const payload = ((o.include || o.head) && !failed ? head : '') + body;
  if (o.output !== undefined && o.output !== '-') {
    if (!DISCARD(o.output) && !blocked) fs.writeFileSync(o.output, payload);
  } else {
    stdout += payload;
  }
  if (o.writeOut !== undefined) stdout += writeOut(o.writeOut, code, headers);
  fs.writeSync(1, stdout);

  if (blocked) {
    exitCode = wrongProxy ? 5 : (tunnelled ? 56 : 7);
    const msg = wrongProxy ? `Could not resolve proxy: ${proxy}`
      : (tunnelled ? 'CONNECT tunnel failed, response 403' : `Failed to connect to ${u.hostname} port ${port}`);
    if (o.showError || !o.silent) process.stderr.write(`curl: (${exitCode}) ${msg}\n`);
  } else if (failed) {
    exitCode = 22;
    if (o.showError || !o.silent) process.stderr.write(`curl: (22) The requested URL returned error: ${code}\n`);
  } else {
    exitCode = 0;
  }
}
process.exit(exitCode);
