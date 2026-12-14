// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Push and PR creation — DESIGN.md §4.5, §4.11 (T16).
// The host holds every credential: the container never pushes. Push whenever the branch
// has commits (so stuck/tampered/failed work survives for review); open a PR only for
// verified success (exit 0 — "done" and "partial" alike, with partial flagged).
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { runCommand } = require('./host-shell');

const git = (dir, args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8' });

// Never force: an earlier attempt's branch must survive (§4.2 gives re-runs a -rN name).
function pushBranch(dir, branch, log, traceId) {
  const r = git(dir, ['push', '--set-upstream', 'origin', branch]);
  if (r.status !== 0) {
    const err = (r.stderr || '').trim();
    log.error(traceId, `push failed for ${branch}: ${err}`);
    return { ok: false, error: err };
  }
  log.info(traceId, `pushed ${branch}`);
  return { ok: true };
}

// Endpoint mode's two facts in a review request (§4.8, §4.12; change-log row
// `model-endpoint`). The sentence is fixed so a reviewer sweeping PRs can grep for it, and
// the model carries the same label the run report gives it: the name came from the run
// config, and nothing asked the server to confirm it.
const ENDPOINT_SENTENCE = 'This work came through an alternate model endpoint.';
const CONFIG_NAMED = '(named in the run config, not verified by the server)';

// The PR body is assembled by the HOST from structured artifacts only — the issue spec,
// the docs-phase change summary, and the verifier evidence. No free-form agent prose is
// parsed (§4.5, §4.11).
//
// `endpoint` is the run's `modelEndpoint` (§4.8) or absent. Absent — which is every call a
// default-mode run makes, and every call made before endpoint mode existed — produces
// exactly the text it always did: the block below is the only addition, and nothing above
// it reads the key.
//
// `heldBack` is the host-run held-back verdict (§4.4) or absent. Only a `pass` is ever shown,
// and only beside the regression line: a `fail` or a missing verdict overrode the outcome and
// no pull request was opened at all, so there is no body for them to appear in — and the
// reason code and the output tail stay on the host, in the manifest row and the run report.
function buildPrBody({ issueMarkdown, status, verify, outcome, branch, runId, endpoint, heldBack }) {
  const lines = [];
  lines.push('## Spec');
  lines.push('');
  lines.push((issueMarkdown || '(issue spec unavailable)').trim());
  lines.push('');
  // §3.7, above the change summary for the same reason the report puts it there: a concern
  // rides on a task that otherwise looks clean, and the reviewer of THIS PR is the person
  // who can act on it. Structured artifact, not agent prose parsed out of a log (§4.5).
  const concerns = (status && Array.isArray(status.specConcerns)) ? status.specConcerns : [];
  if (concerns.length) {
    lines.push(`## ⚠ Spec concern${concerns.length === 1 ? '' : 's'} (${concerns.length})`);
    lines.push('');
    lines.push('The agent believes the frozen spec or its tests are wrong. This did **not** ' +
      'affect the outcome — a concern is evidence and never a gate (DESIGN.md §3.7). ' +
      'Changing a spec is legal in a planning session and nowhere else.');
    lines.push('');
    for (const c of concerns) {
      lines.push('> ' + String(c).trim().split('\n').join('\n> '));
      lines.push('');
    }
  }
  lines.push('## Change summary');
  lines.push('');
  lines.push(((status && status.changeSummary) || '(no change summary produced)').trim());
  lines.push('');
  lines.push('## Verification evidence');
  lines.push('');
  if (verify) {
    lines.push(`- Acceptance tests: **${verify.acceptance}**`);
    // §4.4 (repo-cl9): the required build gate. Shown only when the target ran one — a
    // legacy target with no buildCommand keeps its previous, build-free evidence block.
    if (verify.build && verify.build !== 'absent') lines.push(`- Build: **${verify.build}**`);
    lines.push(`- Regression suite: **${verify.regressions}**`);
    // §4.4: one line beside the other verdicts, directly after the regression line. A row
    // with no verifier evidence has no regression line to follow and gets no held-back line.
    if (heldBack && heldBack.result === 'pass') lines.push('- Held-back tests: **pass**');
    if (verify.acceptanceOutput) {
      lines.push('');
      lines.push('<details><summary>Acceptance output</summary>');
      lines.push('');
      lines.push('```');
      lines.push(String(verify.acceptanceOutput).slice(-3000).trim());
      lines.push('```');
      lines.push('');
      lines.push('</details>');
    }
    if (verify.build === 'fail' && verify.buildOutput) {
      lines.push('');
      lines.push('<details><summary>Build output</summary>');
      lines.push('');
      lines.push('```');
      lines.push(String(verify.buildOutput).slice(-3000).trim());
      lines.push('```');
      lines.push('');
      lines.push('</details>');
    }
  } else {
    lines.push('- (no verifier evidence collected)');
  }
  if (outcome.status === 'partial') {
    lines.push('');
    lines.push('> **PARTIAL — needs scrutiny.** Acceptance tests passed but the project\'s ' +
      'regression suite failed. Acceptance is the gate (DESIGN.md §4.4), so this task is ' +
      'complete by contract, but the regressions above should be reviewed before merging.');
  }
  const attempts = (status && status.attempts) || [];
  if (attempts.length > 1) {
    lines.push('');
    lines.push(`_Verified on attempt ${attempts.length} of 3._`);
  }
  // §4.8: how the work was produced, beside the rest of the run's provenance. The address
  // is deliberately NOT here — it is stripped from the whole body on the way out (see
  // `scrubEndpoint`), so naming it in the one line the host writes itself would be the
  // only way it could survive.
  if (endpoint) {
    lines.push('');
    lines.push(`> ${ENDPOINT_SENTENCE}`);
    if (endpoint.model) lines.push(`> Model: ${endpoint.model} ${CONFIG_NAMED}`);
  }
  lines.push('');
  lines.push(`_Pipeline run \`${runId}\` · branch \`${branch}\` · generated, do not edit._`);
  return lines.join('\n');
}

// ---- the endpoint's address never reaches a forge (§4.8, §4.12) --------------------
// A review request leaves the machine. An alternate model endpoint is a private address on
// the operator's own network, and most of a PR body is text the CONTAINER wrote — the
// change summary, the acceptance output, a spec concern — plus the issue spec itself. Any
// of them can name the endpoint, so the replacement covers the WHOLE body rather than the
// host-written parts of it. The manifest and the run report are not scrubbed (they stay on
// the host, under the git-ignored `runs/`), and neither is `run.log`.
const PLACEHOLDER = '[endpoint]';

// Every spelling of the endpoint worth replacing, LONGEST FIRST. Order is the whole point:
// replacing the bare host first leaves the scheme, port and path standing behind the
// placeholder (`http://[endpoint]:8080/v1`), which is the address still legible.
//
// Four forms, not three. Alongside the URL as the config wrote it, `u.origin` — scheme,
// host and port, no path — catches container text that named the same endpoint with a
// different path (`.../v1/chat` when the config said `.../v1`). It is deliberately
// `u.origin` rather than `u.href`: href normalises an empty path to a trailing slash, so
// `https://host:8443` as the configured URL would eat the leading slash of a longer path
// in the text and leave `[endpoint]v1/chat` — the address gone, but the words around it
// damaged, which is the half of this the spec is explicit about.
function endpointForms(endpoint) {
  if (!endpoint || typeof endpoint.url !== 'string' || !endpoint.url) return [];
  let u;
  try { u = new URL(endpoint.url); } catch { return []; }
  const forms = new Set([endpoint.url, u.origin, u.host, u.hostname]);
  // An IPv6 host is bracketed inside a URL and bare in `hostname`; scrub both spellings.
  if (u.hostname.includes(':')) forms.add(`[${u.hostname}]`);
  forms.delete('');
  return [...forms].sort((a, b) => b.length - a.length || a.localeCompare(b));
}

// Each form is matched WITHOUT REGARD TO LETTER CASE, in the scheme as well as the host.
// A host name is case-insensitive to every resolver, and most of the body is text the
// container wrote: the agent, the issue spec and the acceptance output all re-spell the
// address in whatever case they please (`HTTP://Models.Example.Test:8080/v1`), and an
// exact-case replacement leaves those spellings standing — the address published, with
// every "the body no longer contains the address" check still green. The WHATWG URL
// parser lower-cases a host, so the config's own spelling and the derived forms can
// already disagree in case before any text is read.
//
// The forms are still addresses, not patterns: each one is escaped on its way into the
// pattern, so a `.` matches a literal dot and nothing else. The replacement is a function
// so the placeholder's own characters can never be read as `$`-substitutions, and only the
// matched run is touched — the words around it keep their text and their letter case.
const REGEXP_SPECIAL = /[.*+?^${}()|[\]\\]/g;
const escapeForm = (form) => form.replace(REGEXP_SPECIAL, '\\$&');

function scrubEndpoint(text, endpoint) {
  const forms = endpointForms(endpoint);
  if (!forms.length) return text;
  let out = String(text);
  for (const form of forms) out = out.replace(new RegExp(escapeForm(form), 'gi'), () => PLACEHOLDER);
  return out;
}

// The forge CLI that opens the review request (§6, change-log row `gitlab-forge`): `gh`
// for GitHub (a pull request), `glab` for GitLab (a merge request). Chosen by run.config's
// `forge`, never guessed from the remote URL — a self-hosted GitLab can live at any
// hostname. Both CLIs run on the host with the host's credentials, exactly like the push.
const FORGES = {
  github: {
    cli: 'gh',
    args: ({ branch, title, body, bodyFile, base }) =>
      ['pr', 'create', '--base', base, '--head', branch, '--title', title,
        ...(bodyFile ? ['--body-file', bodyFile] : ['--body', body])],
  },
  gitlab: {
    cli: 'glab',
    // --yes skips glab's interactive "submit?" prompt; the runner has no terminal.
    args: ({ branch, title, body, base }) =>
      ['mr', 'create', '--source-branch', branch, '--target-branch', base,
        '--title', title, '--description', body, '--yes'],
  },
};

// { cli, args } for one review request. Pure, so a Docker-free suite can pin the exact
// argv each forge receives without either CLI installed.
function prCommand(forge, { branch, title, body, bodyFile, baseBranch }) {
  const f = FORGES[forge || 'github'];
  if (!f) throw new Error(`unknown forge '${forge}'`);
  return { cli: f.cli, args: f.args({ branch, title, body, bodyFile, base: baseBranch || 'main' }) };
}

// The review request's URL from the CLI's output. `gh` prints the URL as its last line;
// `glab` prints a summary line and then the URL. Take the LAST http(s) URL in stdout, so
// neither format — nor a CLI that adds a trailing notice — records prose as the link.
// No URL at all is reported as a failure, never as an empty-but-ok result: the report and
// the verdict recorder both key on prUrl, and a request nobody can find is not published.
function extractPrUrl(stdout) {
  const urls = String(stdout || '').match(/https?:\/\/\S+/g);
  return urls ? urls[urls.length - 1] : null;
}

// PIPELINE_GH_CMD is a test seam — for either forge — so suites can verify PR assembly
// against a local bare remote without touching a live GitHub or GitLab.
// Keep the body outside the container-controlled clone: an agent can replace .run
// with a symlink. A private host-created directory cannot redirect this host write.
// GitHub uses --body-file; the existing GitLab command contract remains unchanged.
// `endpoint` (§4.8) is scrubbed out of the body HERE, at the one point where the body
// becomes an argument to a forge command: one call site covers both forges, the body file
// and the body passed by value, so the file and the value can never disagree. Absent — the
// default mode of every run that names no `modelEndpoint` — leaves the body byte-identical.
function openPr(dir, { branch, title, body, baseBranch, forge, endpoint, log, traceId }) {
  const ghCmd = process.env.PIPELINE_GH_CMD;
  let bodyDir;
  try {
    const published = scrubEndpoint(body, endpoint);
    bodyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pipeline-pr-body-'));
    const bodyFile = path.join(bodyDir, 'body.md');
    fs.writeFileSync(bodyFile, published, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    const { cli, args } = prCommand(forge, { branch, title, body: published, bodyFile, baseBranch });
    const r = ghCmd
      ? runCommand(ghCmd, {
        cwd: dir,
        encoding: 'utf8',
        env: { ...process.env, PR_BRANCH: branch, PR_TITLE: title, PR_BODY: published,
          PR_BODY_FILE: bodyFile, PR_CLI: cli },
      })
      : spawnSync(cli, args, { cwd: dir, encoding: 'utf8' });
    if (r.status !== 0) {
      const err = ((r.error && r.error.message) || ((r.stderr || '') + (r.stdout || '')).trim()
        || `exit ${r.status}, signal ${r.signal || 'none'}, with no output`).trim();
      log.error(traceId, `PR creation failed for ${branch} (${cli}): ${err}`);
      return { ok: false, error: err };
    }
    const url = extractPrUrl(r.stdout);
    if (!url) {
      const err = `${cli} exited 0 but printed no URL: ${((r.stdout || '') + (r.stderr || '')).trim()}`;
      log.error(traceId, `PR creation unconfirmed for ${branch}: ${err}`);
      return { ok: false, error: err };
    }
    log.info(traceId, `opened PR: ${url}`);
    return { ok: true, url };
  } catch (error) {
    const err = `could not prepare review request: ${error.message}`;
    log.error(traceId, `PR creation failed for ${branch}: ${err}`);
    return { ok: false, error: err };
  } finally {
    if (bodyDir) {
      try { fs.rmSync(bodyDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
      catch (error) { log.error(traceId, `PR body cleanup failed: ${bodyDir}: ${error.message}`); }
    }
  }
}

// Full publish step for one finished task.
function publish(cfg, ctx, log, traceId) {
  const { ws, outcome, hasCommits, issueMarkdown, status, verify, issue, runId, heldBack } = ctx;
  const result = { pushed: false, branch: ws.branch, prUrl: null };

  if (!hasCommits) {
    log.info(traceId, 'no commits on the branch — nothing to push, no PR');
    return result;
  }

  const pushed = pushBranch(ws.dir, ws.branch, log, traceId);
  result.pushed = pushed.ok;
  if (!pushed.ok) {
    result.pushError = pushed.error;
    return result;
  }

  // PR only for verified success (§4.5). Stuck/tampered/failed branches are pushed and
  // linked from the report instead.
  if (outcome.status !== 'done' && outcome.status !== 'partial') {
    log.info(traceId, `outcome ${outcome.status}: branch pushed for review, no PR opened`);
    return result;
  }

  const title = `${issue.id}: ${issue.title || 'pipeline task'}${outcome.status === 'partial' ? ' [PARTIAL]' : ''}`;
  // One run is in endpoint mode or in default mode, decided by the config (§4.8). The same
  // value does both halves: it adds the mode's two lines to the body, and it names the
  // address openPr strips from the body on the way to the forge.
  const endpoint = cfg.modelEndpoint;
  const body = buildPrBody({ issueMarkdown, status, verify, outcome, branch: ws.branch, runId, endpoint, heldBack });
  const pr = openPr(ws.dir, {
    branch: ws.branch, title, body, baseBranch: ws.defaultBranch, forge: cfg.forge, endpoint, log, traceId,
  });
  if (pr.ok) result.prUrl = pr.url;
  else result.prError = pr.error;
  return result;
}

module.exports = {
  publish, buildPrBody, pushBranch, openPr, prCommand, extractPrUrl, FORGES,
  scrubEndpoint, endpointForms, ENDPOINT_SENTENCE, CONFIG_NAMED, PLACEHOLDER,
};
