// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0
//
// verify-pr's memo of frozen-suite results — loaded ONLY by scripts/verify-pr.sh, through
// NODE_OPTIONS=--require, into every node process the acceptance runs start.
//
// WHY: frozen suites guard each other by spawning whole sibling suites (`[guard]` criteria), and the
// guards nest — a suite that guards fifteen others, each guarding more. verify-pr already runs EVERY
// sibling suite itself, so each nested spawn re-runs a file it has run, or is about to run, against
// the very same checkout. On the first real project that repetition made one verify-pr take 30–60
// minutes. This memo runs each suite file ONCE per checkout per verify-pr and answers every later
// spawn of it with the exit code it already produced.
//
// WHY IT IS SOUND:
//   - The key is the suite's real path, a hash of its bytes, its working directory, its arguments
//     and its environment. verify-pr's branch and fork-point checkouts are separate temporary
//     worktrees, so their results never mix, and a spawn with a different setting runs for real.
//   - The memo directory is created fresh by one verify-pr invocation and deleted with it.
//   - A result is recorded only from a clean process exit. A suite killed by a timeout or a signal
//     records nothing, so the next spawn runs it again for real.
//   - A recorded FAILURE is replayed as a failure, with a `not ok` line, never as a pass.
//   - Only files under tests/acceptance/<dir>/ are touched, and never `_control`. Servers, the CLI,
//     unit tests and anything else these processes start are left exactly as they were.
//   - Nothing here is loaded by the pipeline's own verifier (pipeline/verify.js) or the freeze gate:
//     hard rule 2 governs those, and they run each task's tests exactly as frozen.
//
// Each replay prints a `# verify-pr memo:` line and appends to <memo>/hits, which verify-pr counts
// and prints, so a skipped re-run is always visible rather than silent.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

(function memo() {
  const dir = process.env.VERIFY_PR_MEMO_DIR;
  const script = process.argv[1];
  if (!dir || !script) return;
  // `node -e/-p '<code>' <file>` puts the FILE in argv[1] without running it: never memo that.
  if (process._eval !== undefined || process.execArgv.some((a) => /^(-e|-p|--eval|--print)(=|$)/.test(a))) return;
  let real;
  try { real = fs.realpathSync(script); } catch { return; }
  const norm = real.replace(/\\/g, '/');
  if (!/\/tests\/acceptance\/[^/]+\/[^/]+\.js$/.test(norm) || /\/tests\/acceptance\/_control\//.test(norm)) return;
  let bytes;
  try { bytes = fs.readFileSync(real); } catch { return; }
  // The key is everything that can change what the suite does: its path, its bytes, the
  // directory it runs in, its arguments and its environment. A guard that spawns a sibling
  // with a different setting (to prove it FAILS under one, say) is a different run and must
  // not be answered with the plain run's result. Only variables a shell sets per process and
  // node:test's own marker are left out — they differ between the top-level run and a nested
  // spawn of the very same suite without changing what it tests.
  const VOLATILE = new Set(['_', 'SHLVL', 'OLDPWD', 'NODE_TEST_CONTEXT']);
  const env = Object.keys(process.env)
    .filter((k) => !VOLATILE.has(k.toUpperCase()))
    .sort()
    .map((k) => `${k}=${process.env[k]}`);
  const key = crypto.createHash('sha256')
    .update(norm.toLowerCase()).update('\0').update(bytes).update('\0')
    .update(process.cwd().replace(/\\/g, '/').toLowerCase()).update('\0')
    .update(JSON.stringify(process.argv.slice(2))).update('\0')
    .update(JSON.stringify(env))
    .digest('hex').slice(0, 24);
  const file = path.join(dir, key);

  let prior = null;
  try { prior = fs.readFileSync(file, 'utf8'); } catch { /* not run yet in this checkout */ }
  if (prior !== null) {
    const code = Number(prior.split('\n')[0]);
    if (Number.isInteger(code)) {
      try { fs.appendFileSync(path.join(dir, 'hits'), `${code}\t${norm}\n`); } catch { /* count is advisory */ }
      if (code === 0) {
        process.stdout.write(`# verify-pr memo: ${norm} already PASSED in this verify-pr run, on this checkout; not re-run\n`);
      } else {
        process.stdout.write(`not ok - verify-pr memo: ${norm} already FAILED (exit ${code}) in this verify-pr run, on this checkout\n`);
      }
      process.exit(code);
    }
  }
  process.on('exit', (code) => {
    try { fs.writeFileSync(file, `${code}\n${norm}\n`); } catch { /* no memo: the next spawn just runs it */ }
  });
})();
