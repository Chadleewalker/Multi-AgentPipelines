// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Frozen fixture for tests/acceptance/repo-llf/ (criteria C4, C5) — NOT a test: it lives in
// lib/ so tools/run-acceptance.sh, which runs only the top-level *.js, never executes it.
// Frozen with the tests that use it, so it cannot change what they gate.
//
// Runs the REAL scripts/egress-check.sh with no Docker and no network. A directory holding
// two stand-ins goes first on PATH:
//   docker — records its arguments (one file per argument, so the multi-line probe text
//            survives byte for byte), then does what `docker run` would do to the probe:
//            starts it in a CLEAN environment holding only the -e variables and runs the
//            `sh -c` text. A probe that reads a host variable it never passed with -e sees
//            nothing, exactly as in a real container.
//   curl   — a wrapper around lib/fakecurl.js, which answers from a scenario file.
// Before every run of the real script the harness asks `docker --version` and
// `curl --version` through the same bash and PATH, and refuses to run the script unless
// both stand-ins answered.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const DOCKER_MARK = 'FAKEDOCKER-STAND-IN repo-llf';
const CURL_MARK = 'FAKECURL-STAND-IN repo-llf';
const fwd = (p) => p.split(path.sep).join('/');

const DOCKER_STUB = [
  '#!/bin/sh',
  '# Stand-in docker for tests/acceptance/repo-llf. Never contacts a daemon.',
  `if [ "\${1-}" = "--version" ]; then echo "${DOCKER_MARK}"; exit 0; fi`,
  'D="${FAKE_DOCKER_DIR:?fakedocker: FAKE_DOCKER_DIR unset}"',
  'c=1; while [ -d "$D/call-$c" ]; do c=$((c+1)); done',
  'mkdir -p "$D/call-$c"',
  'n=0; for a in "$@"; do n=$((n+1)); printf \'%s\' "$a" > "$D/call-$c/arg-$n"; done',
  'problem() { echo "fakedocker: $1" >&2; printf \'%s\\n\' "$1" >> "$D/problems"; exit 97; }',
  '[ "${1-}" = "run" ] || problem "unsupported command: ${1-}"',
  'shift',
  '# Options up to the image. Each -e pair is moved to the END of the argument list, so',
  '# after the loop the list is: sh -c <text> <pair> <pair> ...',
  'left=$#; img=""',
  'while [ "$left" -gt 0 ]; do',
  '  a=$1; shift; left=$((left-1))',
  '  case "$a" in',
  '    --rm) ;;',
  '    --network=*) ;;',
  '    --network) [ "$left" -gt 0 ] || problem "--network without a value"; shift; left=$((left-1)) ;;',
  '    -e|--env)',
  '      [ "$left" -gt 0 ] || problem "-e without a value"',
  '      pair=$1; shift; left=$((left-1))',
  '      case "$pair" in',
  '        *=*) set -- "$@" "$pair" ;;',
  '        *[!A-Za-z0-9_]*|"") problem "unsupported -e form: $pair" ;;',
  '        *) if eval "[ \\"\\${$pair+x}\\" = x ]"; then eval "v=\\${$pair}"; set -- "$@" "$pair=$v"; fi ;;',
  '      esac ;;',
  '    -*) problem "unsupported docker run option: $a" ;;',
  '    *) img=$a; break ;;',
  '  esac',
  'done',
  '[ -n "$img" ] || problem "no image argument"',
  '[ "$left" -eq 3 ] && [ "$1" = "sh" ] && [ "$2" = "-c" ] || problem "expected: <image> sh -c <text>"',
  'cmd=$3; shift 3',
  '# Its own directory, as this shell spells it (a Windows C:/ path would split at the colon).',
  'here=$(cd "$(dirname "$0")" && pwd)',
  'exec env -i PATH="$here:$PATH" ${SYSTEMROOT:+"SYSTEMROOT=$SYSTEMROOT"} \\',
  '  FAKECURL_SCENARIO="$FAKECURL_SCENARIO" FAKECURL_RECORD="$FAKECURL_RECORD" "$@" sh -c "$cmd"',
  '',
].join('\n');

function curlStub(fakecurl) {
  return [
    '#!/bin/sh',
    '# Stand-in curl for tests/acceptance/repo-llf. Never touches the network.',
    'FC_LC_HTTP=${http_proxy-}; FC_UC_HTTP=${HTTP_PROXY-}',
    'FC_LC_HTTPS=${https_proxy-}; FC_UC_HTTPS=${HTTPS_PROXY-}',
    'FC_LC_ALL=${all_proxy-}; FC_UC_ALL=${ALL_PROXY-}',
    'FC_LC_NO=${no_proxy-}; FC_UC_NO=${NO_PROXY-}',
    'export FC_LC_HTTP FC_UC_HTTP FC_LC_HTTPS FC_UC_HTTPS FC_LC_ALL FC_UC_ALL FC_LC_NO FC_UC_NO',
    `exec "${fwd(process.execPath)}" "${fwd(fakecurl)}" "$@"`,
    '',
  ].join('\n');
}

// createEgressHarness({ script, bash, scriptArg }) — `bash` and `scriptArg` come from
// runner/host-shell.js, so the script is run through the same shell preflight uses.
function createEgressHarness({ script, bash, scriptArg }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'accept-llf-egress-'));
  const bin = path.join(tmp, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'docker'), DOCKER_STUB, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'curl'), curlStub(path.join(__dirname, 'fakecurl.js')), { mode: 0o755 });
  fs.chmodSync(path.join(bin, 'docker'), 0o755);
  fs.chmodSync(path.join(bin, 'curl'), 0o755);
  let seq = 0;

  function baseEnv(extra) {
    const env = {};
    let oldPath = '';
    for (const [k, v] of Object.entries(process.env)) {
      if (k.toUpperCase() === 'PATH') oldPath = v; else env[k] = v;
    }
    env.PATH = `${bin}${path.delimiter}${oldPath}`;
    return { ...env, ...extra };
  }

  // Both stand-ins must answer, or the real script is not run at all.
  // `curl` is asked the way the probe will reach it — through the stand-in docker — because
  // that is the PATH that matters: Git Bash on Windows puts its own directories (and its
  // real curl) ahead of anything the caller prepends, and only the stand-in docker's own
  // PATH line puts the stand-in curl first.
  function intercepted(env, dir) {
    const first = spawnSync(bash, ['-c', 'docker --version'], { env, encoding: 'utf8', timeout: 60000 });
    const docker = (first.stdout || '').includes(DOCKER_MARK);
    if (!docker) return { docker: false, curl: false };
    const preEnv = { ...env, FAKE_DOCKER_DIR: fwd(dir) };
    const second = spawnSync(bash, ['-c', "docker run --rm precheck-image sh -c 'curl --version'"], { env: preEnv, encoding: 'utf8', timeout: 60000 });
    return { docker, curl: (second.stdout || '').includes(CURL_MARK) };
  }

  // run(vars, scenario) -> { ran, status, stdout, stderr, calls, requests, unsupported, problems }
  function run(vars, scenario) {
    seq += 1;
    const dir = path.join(tmp, `run-${seq}`);
    const dockerDir = path.join(dir, 'docker');
    fs.mkdirSync(dockerDir, { recursive: true });
    const scenFile = path.join(dir, 'scenario.json');
    const recFile = path.join(dir, 'requests.jsonl');
    fs.writeFileSync(scenFile, JSON.stringify(scenario));
    fs.writeFileSync(recFile, '');
    const env = baseEnv({
      ...vars,
      FAKE_DOCKER_DIR: fwd(dockerDir),
      FAKECURL_SCENARIO: fwd(scenFile),
      FAKECURL_RECORD: fwd(recFile),
    });
    const preDir = path.join(dir, 'precheck');
    fs.mkdirSync(preDir);
    const seen = intercepted(env, preDir);
    if (!seen.docker || !seen.curl) {
      return { ran: false, seen, status: null, stdout: '', stderr: '', calls: [], requests: [], unsupported: [], problems: [] };
    }
    const r = spawnSync(bash, [scriptArg(script)], { env, encoding: 'utf8', timeout: 180000 });

    const calls = [];
    for (let c = 1; fs.existsSync(path.join(dockerDir, `call-${c}`)); c++) {
      const args = [];
      for (let n = 1; fs.existsSync(path.join(dockerDir, `call-${c}`, `arg-${n}`)); n++) {
        args.push(fs.readFileSync(path.join(dockerDir, `call-${c}`, `arg-${n}`), 'utf8'));
      }
      calls.push(args);
    }
    let problems = [];
    try { problems = fs.readFileSync(path.join(dockerDir, 'problems'), 'utf8').split('\n').map((l) => l.trim()).filter(Boolean); } catch { /* none */ }
    const requests = [];
    const unsupported = [];
    for (const line of fs.readFileSync(recFile, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      let rec = null;
      try { rec = JSON.parse(line); } catch { unsupported.push(`(unparseable record: ${line.trim()})`); continue; }
      if (rec.unsupported) unsupported.push(`${rec.unsupported} in: curl ${(rec.argv || []).join(' ')}`);
      else requests.push(rec);
    }
    return {
      ran: true, seen, status: r.status, stdout: r.stdout || '', stderr: r.stderr || '',
      error: r.error ? r.error.message : null, calls, requests, unsupported, problems,
    };
  }

  function cleanup() {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ }
  }
  return { run, cleanup, tmp };
}

module.exports = { createEgressHarness };
