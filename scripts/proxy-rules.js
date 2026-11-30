#!/usr/bin/env node
// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// The proxy rule generator for endpoint mode (DESIGN.md 4.8, "Endpoint mode"; change-log
// row `model-endpoint`).
//
// A run is in default mode or in endpoint mode, decided once by one run-config key. In
// endpoint mode the containers get exactly one route out — the endpoint the user named —
// and none of the baked-in ones. The rule text for that route is generated HERE, on the
// host, at run start, and bind-mounted into the proxy container at /etc/squid/squid.conf.
// It is never baked into the shared proxy image, which is the whole reason this file
// exists: the image stays shared and never carries a user's address, and a default-mode
// run issues byte-for-byte the docker commands it always did.
//
//   const { proxyRules } = require('./proxy-rules.js');
//   proxyRules({ scheme: 'https', host: 'models.example.test', port: 8443 })
//
// Also a CLI, which is how scripts/pipeline-net.sh calls it — the three values arrive in
// the same variables the network script itself is handed, and the text goes to stdout:
//
//   PIPELINE_ENDPOINT_SCHEME=http PIPELINE_ENDPOINT_HOST=192.168.50.10 \
//   PIPELINE_ENDPOINT_PORT=8080 node scripts/proxy-rules.js
//
// Depends on nothing outside node's built-ins: the network script copies no repo module
// along with it, and this file is reached from `scripts/` alone.
'use strict';

// A destination is a host-and-port pair, and the host matcher follows from how the host is
// written: `dst` compares a numeric address, `dstdomain` a name. Choosing by the shape of
// the string rather than by asking a resolver is deliberate — a name lookup would make
// generating the rules depend on the network they are meant to restrict.
const NUMERIC_IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function isNumericIpv4(host) {
  const m = NUMERIC_IPV4.exec(host);
  return m !== null && m.slice(1, 5).every((octet) => Number(octet) <= 255);
}

// `port` arrives as a number from a caller and as a string from the CLI; both are the same
// port. Anything that is not a whole number in range is a defect upstream, and saying so
// here beats emitting a configuration squid would reject for reasons of its own.
function portOf(value) {
  const text = String(value === undefined || value === null ? '' : value).trim();
  if (!/^\d{1,5}$/.test(text)) return null;
  const n = Number(text);
  return n >= 1 && n <= 65535 ? String(n) : null;
}

// LF, explicitly: the working copy on the reference host is CRLF while every container
// sees LF, and squid reads this file inside the container (CLAUDE.md, "Guard line endings
// at the point of parsing"). Joining with '\n' is that guard — nothing downstream
// rewrites it.
function proxyRules(endpoint) {
  const { scheme, host, port } = endpoint || {};
  if (scheme !== 'http' && scheme !== 'https') {
    throw new Error(`endpoint scheme must be http or https, not ${JSON.stringify(scheme)}`);
  }
  const name = String(host === undefined || host === null ? '' : host).trim();
  if (!name || /\s/.test(name)) {
    throw new Error(`endpoint host must be a single address or name, not ${JSON.stringify(host)}`);
  }
  const portText = portOf(port);
  if (portText === null) {
    throw new Error(`endpoint port must be a whole number from 1 to 65535, not ${JSON.stringify(port)}`);
  }

  const hostMatcher = isNumericIpv4(name) ? 'dst' : 'dstdomain';
  // `http` allows ordinary forwarded requests, which are the ones that are NOT a CONNECT;
  // `https` allows the encrypted tunnel a CONNECT opens. Either way exactly one pair is
  // allowed, and the deny-all below closes everything else — including every destination
  // the baked-in default rules enumerate.
  const method = scheme === 'https' ? 'CONNECT' : '!CONNECT';

  return [
    '# Generated proxy rules for endpoint mode — DO NOT EDIT, DO NOT COMMIT.',
    '# Written per run by scripts/proxy-rules.js and bind-mounted at /etc/squid/squid.conf',
    '# (DESIGN.md 4.8, "Endpoint mode"; change-log row `model-endpoint`). The generated file',
    '# lives under the git-ignored runs/ folder, so a user\'s address is never published.',
    '#',
    '# Exactly one destination is reachable: the host-and-port pair below. Everything else is',
    '# denied, every destination the baked-in default rules enumerate included — a run has one',
    '# route out, never two.',
    '',
    'http_port 3128',
    'visible_hostname pipeline-proxy',
    '',
    '# The one destination, as a host-and-port pair. Not the same host on another port.',
    `acl endpoint_host ${hostMatcher} ${name}`,
    `acl endpoint_port port ${portText}`,
    'acl CONNECT method CONNECT',
    '',
    `# ${scheme}: ${scheme === 'https'
      ? 'an encrypted tunnel to that pair, still passed through and never intercepted'
      : 'ordinary forwarded requests to that pair'}, then deny everything.`,
    `http_access allow ${method} endpoint_host endpoint_port`,
    'http_access deny all',
    '',
    '# No caching. `read_timeout` is fixed text and is never derived from the run config: the',
    '# proxy default cuts a connection that has been silent for 15 minutes, which is shorter',
    '# than the 30 minutes of silence the CLI is given, so a slow local model would be cut off',
    '# by the proxy and the failure would read as the model\'s. A configured timeout above an',
    '# hour is still cut at an hour.',
    'cache deny all',
    'read_timeout 60 minutes',
    'access_log stdio:/var/log/squid/access.log',
    '',
  ].join('\n');
}

module.exports = { proxyRules, isNumericIpv4 };

// ---- CLI ------------------------------------------------------------------------------
// stdout carries the rule text and nothing else, so the caller can redirect it straight
// into the file it mounts. A refusal goes to stderr and exits 2, naming the value it got.
if (require.main === module) {
  try {
    process.stdout.write(proxyRules({
      scheme: process.env.PIPELINE_ENDPOINT_SCHEME,
      host: process.env.PIPELINE_ENDPOINT_HOST,
      port: process.env.PIPELINE_ENDPOINT_PORT,
    }));
  } catch (e) {
    process.stderr.write(`proxy-rules: ${(e && e.message) || e}\n`);
    process.exit(2);
  }
}
