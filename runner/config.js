// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// run.config.json loader — DESIGN.md §4.12 (T11).
// Plain JS, Node built-ins only. Fails fast and by name on an invalid config.
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  proxyPort: 3128,
  wallClockMinutes: 240,        // §4.6 default 4 hours of ACTIVE time
  maxAttempts: 3,               // §4.6 verify-attempt cap -> PIPELINE_MAX_ATTEMPTS
  probeIntervalMinutes: 15,     // §4.7 rate-limit probe cadence
  maxPauseCycles: 96,           // §4.7/§7 stop condition: total wait cycles per RUN (~24h at 15m)
  agentCommand: null,           // optional override -> PIPELINE_AGENT_CMD (§4.3 seam)
  bdTimeoutMs: 60000,           // §4.1 bound on every runner `bd` call (runner/bd.js)
  concurrency: 1,               // §7 how many task containers ONE runner works at once
  forge: 'github',              // §6 which CLI opens the review request: gh (PR) or glab (MR)
  // "opus" is an alias the CLI resolves to the CURRENT latest Opus, so the pipeline
  // follows model releases without edits here. The entrypoint records the RESOLVED
  // id (e.g. claude-opus-5) in the status file, so provenance stays exact even
  // though the request is an alias (§4.3). Pin a concrete id instead when a run must
  // be byte-reproducible against one specific model.
  model: 'opus',
};
const REQUIRED = ['targetRepoPath', 'targetRepoRemote', 'image'];
// The ceiling on §7's concurrency knob. See loadConfig for why it is a literal.
const MAX_CONCURRENCY = 3;
// §6, change-log row `gitlab-forge`. publish.js maps each to its CLI; the list is repeated
// here so a typo fails at load, by name, instead of hours later at the first PR.
const FORGES = ['github', 'gitlab'];

// ---- endpoint mode (§4.8 "Endpoint mode", §4.12; change-log row `model-endpoint`) ----
// How long Claude Code tolerates silence from the model, in milliseconds. 30 minutes
// rather than the CLI's own default: a model on the user's own network can be quiet far
// longer than a hosted one, and the generated proxy rules are built to outlast it.
const DEFAULT_ENDPOINT_IDLE_TIMEOUT_MS = 1800000;
const ENDPOINT_TIMEOUTS = ['streamIdleTimeoutMs', 'byteStreamIdleTimeoutMs'];

// Exactly four decimal octets, each 0-255 — and it is only ever asked about a host the
// URL parser has already normalised, which is the load-bearing half. WHATWG's parser is
// itself the strict validator: it rejects `10.4.19.7.8` and `10.4.19.256` outright, and it
// rewrites `10.4.19` to 10.4.0.19, `127.1` to 127.0.0.1 and `010.1.2.3` to the PUBLIC
// address 8.1.2.3 — so what matters is classifying `u.hostname` rather than the string a
// config wrote. The shape below is kept strict anyway, as the second line of defence for a
// caller that reaches it with an unparsed host (change-log row `repo-b30`); on its own,
// loosening it to /^[0-9.]+$/ is not observable downstream of the parser.
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
function ipv4Octets(host) {
  const m = IPV4.exec(String(host));
  if (!m) return null;
  const octets = m.slice(1, 5).map(Number);
  return octets.every((n) => n >= 0 && n <= 255) ? octets : null;
}
// 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16 — the ranges §4.8 accepts clear text within.
function isPrivateIpv4(octets) {
  return octets[0] === 10
    || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31)
    || (octets[0] === 192 && octets[1] === 168);
}

// Every endpoint refusal names its field as `modelEndpoint.<field>` (§4.12), and NONE of
// them echoes the URL as written: a refused URL may be the one carrying a user name or a
// password, and these messages reach stderr and `run.log`. Where an address is worth
// naming, the caller passes `<protocol>//<host>`, which WHATWG's URL parser has already
// stripped of any user info.
function endpointRefusal(field, why) {
  return new Error(`run.config.json: 'modelEndpoint.${field}' ${why}`);
}

// Validate and normalise `modelEndpoint`, returning
// { url, model, streamIdleTimeoutMs, byteStreamIdleTimeoutMs } with both timeouts filled.
// Nothing here asks a resolver anything: `http` to a hostname is refused precisely because
// classifying a name would make loading a config depend on a network lookup (§4.8).
function validateModelEndpoint(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`run.config.json: 'modelEndpoint' must be an object carrying 'modelEndpoint.url' and 'modelEndpoint.model'`);
  }
  const url = typeof raw.url === 'string' ? raw.url.trim() : '';
  if (!url) throw endpointRefusal('url', 'is required and must be a non-empty string');
  let u;
  try { u = new URL(url); } catch { throw endpointRefusal('url', 'is not a URL'); }
  if (u.username || u.password) {
    throw endpointRefusal('url',
      `must not carry a user name or a password — a run's one credential is PIPELINE_ENDPOINT_KEY (§6)`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw endpointRefusal('url', `must name an http or https URL, not ${u.protocol.replace(/:+$/, '')}`);
  }
  const where = `${u.protocol}//${u.host}`;
  // `u.hostname` is the parser's normalised form, so `127.1` and `010.0.0.1` are already
  // the addresses they mean rather than the spellings they were written in.
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const octets = ipv4Octets(host);
  // The same machine has more than one spelling, and the parser has already collapsed them
  // to its own: `127.1` arrives as 127.0.0.1, and an IPv4-mapped loopback written as
  // [::ffff:127.0.0.1] arrives as the hex form `::ffff:7f00:1` (127.x is `7f` then the
  // second octet). Matching the string a config WROTE would miss every one of them.
  const MAPPED_LOOPBACK = /^::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}$/;
  if (host === 'localhost' || host.endsWith('.localhost')
      || (octets && octets[0] === 127) || host === '::1' || MAPPED_LOOPBACK.test(host)) {
    throw endpointRefusal('url',
      `must not name this machine (${where}) — inside a container that address is the container itself`);
  }
  if (u.protocol === 'http:' && !(octets && isPrivateIpv4(octets))) {
    throw endpointRefusal('url',
      `may use unencrypted http only to a private-range IPv4 address written as numbers `
      + `(10.x.x.x, 172.16-31.x.x, 192.168.x.x), and ${where} is not one`);
  }
  const model = typeof raw.model === 'string' ? raw.model.trim() : '';
  if (!model) {
    throw endpointRefusal('model',
      'is required and must be a non-empty string — in endpoint mode the top-level `model` key is not used');
  }
  const endpoint = { url, model };
  for (const field of ENDPOINT_TIMEOUTS) {
    if (raw[field] === undefined) { endpoint[field] = DEFAULT_ENDPOINT_IDLE_TIMEOUT_MS; continue; }
    if (!(Number.isInteger(raw[field]) && raw[field] > 0)) {
      throw endpointRefusal(field, 'must be a positive whole number of milliseconds when present');
    }
    endpoint[field] = raw[field];
  }
  return endpoint;
}

// ---- per-project network + proxy names (§4.8, §4.12) -------------------------------
// The task network and the proxy sidecar are per project, not per pipeline: two runner
// processes against different projects must not create, restart or destroy each other's
// plumbing. So `network` / `proxyName` have no shared default — a default that collides
// silently is the bug this replaces. When a config names neither, both are DERIVED from
// the project segment of the config's own file name, `run.config.<project>.json`.
//
// Why the file name and nothing else: the same names have to be computed by the `up` at
// run start, by every task container, and by the `down` at run end — in one process or in
// several, before and after a pause/resume. Anything drawn from the pid, the clock or a
// random suffix satisfies "unique" and then orphans the network, because teardown
// computes a different name than setup did.
//
// A bare `run.config.json` has no project segment and keeps the historical shared names
// (the runner's own suites generate exactly that), which is why running two projects at
// once means giving each config a project segment.
const DEFAULT_SLUG = 'pipeline';
const CONFIG_NAME_RE = /^run\.config\.(.+)\.json$/i;
const SLUG_MAX = 40;

// Docker accepts `[a-zA-Z0-9][a-zA-Z0-9_.-]*`, but the proxy name is also the host part
// of every task container's HTTPS_PROXY, so the result has to survive DNS as well: one
// lower-case label of letters, digits and inner hyphens. A name Docker takes and DNS
// mishandles (an underscore, a trailing hyphen, mixed case) fails inside the container,
// where no host-side check is looking.
function slugifySegment(segment) {
  let s = String(segment).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (s.length > SLUG_MAX) s = s.slice(0, SLUG_MAX).replace(/-+$/, '');
  return s;
}

// Sanitising is lossy — "My Project" and "my+project" reduce to the same label, and that
// is another silent collision between two projects. When the segment had to be changed
// at all, pin the original with a short digest of it: still a pure function of the file
// name, still legal, and now distinct per project.
function slugForSegment(segment) {
  const clean = slugifySegment(segment);
  if (clean === String(segment)) return clean;
  const digest = crypto.createHash('sha1').update(String(segment)).digest('hex').slice(0, 8);
  return clean ? `${clean}-${digest}` : `p-${digest}`;
}

// { network, proxyName } for a config path, ignoring what the config says — loadConfig
// applies these only where the config named nothing.
function deriveNames(configPath) {
  const m = CONFIG_NAME_RE.exec(path.basename(configPath));
  const slug = m ? slugForSegment(m[1]) : DEFAULT_SLUG;
  return { network: `${slug}-net`, proxyName: `${slug}-proxy` };
}

function loadConfig(file) {
  const p = path.resolve(file || path.join(__dirname, '..', 'run.config.json'));
  if (!fs.existsSync(p)) throw new Error(`run.config.json not found at ${p}`);
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (e) {
    throw new Error(`run.config.json is not valid JSON: ${e.message}`);
  }
  for (const k of REQUIRED) {
    if (!raw[k] || typeof raw[k] !== 'string') throw new Error(`run.config.json: missing required field '${k}'`);
  }
  for (const k of ['wallClockMinutes', 'probeIntervalMinutes', 'proxyPort']) {
    if (raw[k] !== undefined && (typeof raw[k] !== 'number' || raw[k] <= 0)) {
      throw new Error(`run.config.json: '${k}' must be a positive number`);
    }
  }
  // The entrypoint's retry loop does shell integer math on this — enforce it here.
  if (raw.maxAttempts !== undefined && !(Number.isInteger(raw.maxAttempts) && raw.maxAttempts > 0)) {
    throw new Error(`run.config.json: 'maxAttempts' must be a positive whole number`);
  }
  // A cycle count, and the only thing that bounds the pause loop — a zero or fractional
  // cap would either park forever or never pause at all.
  if (raw.maxPauseCycles !== undefined && !(Number.isInteger(raw.maxPauseCycles) && raw.maxPauseCycles > 0)) {
    throw new Error(`run.config.json: 'maxPauseCycles' must be a positive whole number`);
  }
  // The bound on every runner Beads call (§4.1). Milliseconds straight into spawnSync's
  // `timeout`, which rejects a fractional or non-positive value late and obscurely — so
  // reject it here, by name, before a run starts.
  if (raw.bdTimeoutMs !== undefined && !(Number.isInteger(raw.bdTimeoutMs) && raw.bdTimeoutMs > 0)) {
    throw new Error(`run.config.json: 'bdTimeoutMs' must be a positive whole number`);
  }
  // §7's concurrency knob: how many task containers ONE runner process holds at once.
  // Default 1 — strictly sequential, exactly as before the knob existed. The ceiling is a
  // literal here because §7 states only a hedged range; a run is bounded by the slowest
  // task in the batch, not by how many it holds, so more depth buys progressively less
  // while multiplying the load on one subscription window.
  if (raw.concurrency !== undefined
      && !(Number.isInteger(raw.concurrency) && raw.concurrency >= 1 && raw.concurrency <= MAX_CONCURRENCY)) {
    throw new Error(`run.config.json: 'concurrency' must be a whole number from 1 to ${MAX_CONCURRENCY}`);
  }
  if (raw.forge !== undefined && !FORGES.includes(raw.forge)) {
    throw new Error(`run.config.json: 'forge' must be one of ${FORGES.join(', ')}`);
  }
  for (const k of ['network', 'proxyName']) {
    if (raw[k] !== undefined && (typeof raw[k] !== 'string' || !raw[k].trim())) {
      throw new Error(`run.config.json: '${k}' must be a non-empty string when present`);
    }
  }
  // §4.8/§4.12 endpoint mode. Validated here, with the rest of the config, so a bad
  // endpoint is refused by field name before a run starts rather than at the first launch
  // — and so nothing downstream can ever see a half-checked endpoint. Absent means
  // today's behaviour exactly: `cfg.modelEndpoint` stays undefined and no other value
  // changes, which is what makes a default-mode run byte-for-byte what it was.
  const modelEndpoint = raw.modelEndpoint === undefined ? undefined : validateModelEndpoint(raw.modelEndpoint);

  const cfg = { ...DEFAULTS, ...raw, configPath: p };
  if (modelEndpoint) cfg.modelEndpoint = modelEndpoint;
  // An explicit name always wins; derivation fills only what the config left out.
  const derived = deriveNames(p);
  if (!cfg.network) cfg.network = derived.network;
  if (!cfg.proxyName) cfg.proxyName = derived.proxyName;
  // Built from whichever name won. Deriving the name but building the URL from anything
  // else would leave every task container proxying to a host that is not there.
  cfg.proxyUrl = `http://${cfg.proxyName}:${cfg.proxyPort}`;
  return cfg;
}

// The subscription token (§6): git-ignored .env.pipeline, or the ambient env.
function loadToken(repoRoot) {
  const f = path.join(repoRoot, '.env.pipeline');
  if (fs.existsSync(f)) {
    const m = fs.readFileSync(f, 'utf8').match(/^\s*CLAUDE_CODE_OAUTH_TOKEN\s*=\s*(.+?)\s*$/m);
    if (m) return m[1].replace(/^["']|["']$/g, '');
  }
  return process.env.CLAUDE_CODE_OAUTH_TOKEN || '';
}

// The endpoint key (§6, §4.8) — the twin of loadToken: the same git-ignored
// .env.pipeline, the same precedence (file over environment), the same empty string when
// there is none. A run has one credential or the other, never both, so the two readers
// stay separate rather than one reader with a mode flag: endpoint mode must not be able
// to fall back to a subscription token that merely happens to be lying around.
//
// `\s*$` inside the pattern is the CRLF defence, not decoration: the working copy on the
// reference host is CRLF and the `.+?` would otherwise carry a trailing `\r` into the
// launch environment (CLAUDE.md, "Guard line endings at the point of parsing").
function loadEndpointKey(repoRoot) {
  const f = path.join(repoRoot, '.env.pipeline');
  if (fs.existsSync(f)) {
    const m = fs.readFileSync(f, 'utf8').match(/^\s*PIPELINE_ENDPOINT_KEY\s*=\s*(.+?)\s*$/m);
    if (m) return m[1].replace(/^["']|["']$/g, '');
  }
  return process.env.PIPELINE_ENDPOINT_KEY || '';
}

module.exports = {
  loadConfig,
  loadToken,
  loadEndpointKey,
  deriveNames,
  validateModelEndpoint,
  DEFAULTS,
  MAX_CONCURRENCY,
  DEFAULT_ENDPOINT_IDLE_TIMEOUT_MS,
};
