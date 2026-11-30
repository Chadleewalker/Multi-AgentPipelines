#!/usr/bin/env node
// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Frozen acceptance test — the proxy rule generator for endpoint mode (DESIGN.md 4.8,
// "Endpoint mode"; change-log row `model-endpoint`).
//
// Criteria served: C1 (the `http` fixture endpoint) and C2 (the `https` fixture endpoint).
//
// `scripts/proxy-rules.js` exports `proxyRules({ scheme, host, port })`, which returns the
// whole squid configuration as one LF string. This file compares that text — blank lines
// and `#` comment lines set aside, every other line trimmed — against a LITERAL list, in
// order. The expected lists are written out below and never computed by calling the code
// under test: a list derived from the generator would compare the generator to itself.
//
// The text is the whole proof here. That a real proxy refuses what this text says it
// refuses is assigned to the live trial, not to this file (no Docker in a task container).
//
// Plain Node, no framework, no Docker, no network. One line per check — `ok - <label>` /
// `FAIL - <label>` — and exit 1 if any check failed (tests/acceptance/README.md). A module
// that does not exist yet is a FAILED CHECK, never an uncaught crash.
'use strict';
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const GENERATOR = path.join(ROOT, 'scripts', 'proxy-rules.js');

let failed = 0;
function check(label, ok) {
  if (ok) console.log(`ok - ${label}`);
  else { failed = 1; console.log(`FAIL - ${label}`); }
}
const show = (v) => JSON.stringify(v);

// The directives of a squid configuration: every line trimmed, blank lines and `#` comment
// lines dropped. Trimming is also the line-ending guard (CLAUDE.md, "Guard line endings at
// the point of parsing") — the no-`\r` check below is made on the raw text, separately.
function effectiveLines(text) {
  return String(text).split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
}

// ---- the literal expectations ---------------------------------------------------------
const HTTP_ENDPOINT = { scheme: 'http', host: '192.168.50.10', port: 8080 };
const HTTP_EXPECTED = [
  'http_port 3128',
  'visible_hostname pipeline-proxy',
  'acl endpoint_host dst 192.168.50.10',
  'acl endpoint_port port 8080',
  'acl CONNECT method CONNECT',
  'http_access allow !CONNECT endpoint_host endpoint_port',
  'http_access deny all',
  'cache deny all',
  'read_timeout 60 minutes',
  'access_log stdio:/var/log/squid/access.log',
];
const HTTPS_ENDPOINT = { scheme: 'https', host: 'models.example.test', port: 8443 };
const HTTPS_EXPECTED = [
  'http_port 3128',
  'visible_hostname pipeline-proxy',
  'acl endpoint_host dstdomain models.example.test',
  'acl endpoint_port port 8443',
  'acl CONNECT method CONNECT',
  'http_access allow CONNECT endpoint_host endpoint_port',
  'http_access deny all',
  'cache deny all',
  'read_timeout 60 minutes',
  'access_log stdio:/var/log/squid/access.log',
];

// ---- load the code under test ---------------------------------------------------------
let proxyRules = null;
let loadError = '';
try {
  const mod = require(GENERATOR);
  if (mod && typeof mod.proxyRules === 'function') proxyRules = mod.proxyRules;
  else loadError = 'module loaded but exports no proxyRules function';
} catch (e) {
  loadError = String((e && e.message) || e).split('\n')[0];
}
check(`C1/C2: scripts/proxy-rules.js loads and exports proxyRules()${loadError ? ` — ${loadError}` : ''}`,
  proxyRules !== null);

function generate(endpoint) {
  if (!proxyRules) return { text: null, error: 'generator not available' };
  try {
    const text = proxyRules(endpoint);
    if (typeof text !== 'string') return { text: null, error: `returned ${typeof text}, not a string` };
    return { text, error: '' };
  } catch (e) {
    return { text: null, error: String((e && e.message) || e).split('\n')[0] };
  }
}

function judge(tag, what, endpoint, expected) {
  const out = generate(endpoint);
  check(`${tag}: ${what} — the generator returns a string${out.error ? ` (${out.error})` : ''}`,
    out.text !== null);
  const text = out.text === null ? '' : out.text;
  const got = effectiveLines(text);
  const same = out.text !== null && show(got) === show(expected);
  check(`${tag}: ${what} — the directives equal the literal list, line for line, in order`
    + `${same ? '' : `\n       expected ${show(expected)}\n       got      ${show(got)}`}`, same);
  check(`${tag}: ${what} — no Anthropic name anywhere in the text, comments included`,
    out.text !== null && !/anthropic/i.test(text));
  check(`${tag}: ${what} — LF line endings only (no carriage return in the text)`,
    out.text !== null && text.indexOf('\r') === -1);
}

// ---- C1: http, a numeric private address — forwarded requests to that pair, then deny --
judge('C1', 'http 192.168.50.10:8080, port as a number', HTTP_ENDPOINT, HTTP_EXPECTED);
judge('C1', 'http 192.168.50.10:8080, port as a numeric string',
  { scheme: 'http', host: '192.168.50.10', port: '8080' }, HTTP_EXPECTED);

// ---- C2: https, a hostname on a port other than 443 — a tunnel to that pair, then deny -
judge('C2', 'https models.example.test:8443, port as a number', HTTPS_ENDPOINT, HTTPS_EXPECTED);
judge('C2', 'https models.example.test:8443, port as a numeric string',
  { scheme: 'https', host: 'models.example.test', port: '8443' }, HTTPS_EXPECTED);

process.exit(failed ? 1 : 0);
