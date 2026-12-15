// Copyright 2026 Chad Walker
// SPDX-License-Identifier: Apache-2.0

// Run manifest + run report — DESIGN.md §4.9, §4.12 (T17).
// The report is generated from the manifest + git, never hand-edited, and
// regeneration from the same inputs is byte-identical.
'use strict';
const fs = require('fs');
const path = require('path');

// Scrutiny order (§4.9): tampered > stuck > partial > failed > done-with-retries >
// done-first-try, ties broken by attempt count then diff size.
const RANK = { tampered: 0, stuck: 1, partial: 2, failed: 3, paused: 4, done: 5 };

function scrutinyKey(t) {
  const base = RANK[t.outcome] === undefined ? 3 : RANK[t.outcome];
  // done splits: with retries ranks above first-try.
  const doneAdjust = t.outcome === 'done' && (t.attempts || 0) <= 1 ? 0.5 : 0;
  return [base + doneAdjust, -(t.attempts || 0), -(t.diffLines || 0)];
}

function byScrutiny(a, b) {
  const ka = scrutinyKey(a);
  const kb = scrutinyKey(b);
  for (let i = 0; i < ka.length; i++) {
    if (ka[i] !== kb[i]) return ka[i] - kb[i];
  }
  return String(a.issueId).localeCompare(String(b.issueId)); // deterministic tie-break
}

function writeManifest(runDir, manifest) {
  const file = path.join(runDir, 'run.json');
  const ordered = { ...manifest, tasks: [...manifest.tasks].sort(byScrutiny) };
  fs.writeFileSync(file, JSON.stringify(ordered, null, 2) + '\n');
  return { file, manifest: ordered };
}

const LABEL = {
  done: 'DONE',
  partial: 'PARTIAL — acceptance passed, regressions failed',
  stuck: 'STUCK — bailed after 3 attempts',
  tampered: 'TAMPERED — frozen tests were modified',
  failed: 'FAILED',
  paused: 'PAUSED — usage window did not reopen',
};

// §4.4: the two fixed held-back lines. The dash is an em dash, matching every other
// dash-joined line this file writes, and the wording is fixed so a reviewer sweeping a
// batch of reports can grep for it.
const HELD_BACK_PASS = '- Held-back tests: **pass**';
const HELD_BACK_FAIL = '**Held-back tests failed — outcome overridden, no pull request**';

function renderReport(manifest) {
  const L = [];
  const counts = {};
  for (const t of manifest.tasks) counts[t.outcome] = (counts[t.outcome] || 0) + 1;

  L.push(`# Run report — ${manifest.runId}`);
  L.push('');
  L.push(`Started ${manifest.startedAt} · finished ${manifest.finishedAt}`);
  if (manifest.targetRepo) L.push(`Target: \`${manifest.targetRepo}\``);
  L.push('');
  if (manifest.abortedReason) {
    L.push(`> **Run aborted:** ${manifest.abortedReason}`);
    L.push('');
  }
  L.push(`**${manifest.tasks.length} task(s)**: ` +
    (Object.keys(counts).sort().map((k) => `${counts[k]} ${k}`).join(' · ') || 'none'));
  L.push('');
  L.push('Ordered by how much scrutiny each item needs.');
  L.push('');

  // §4.4 (change-log row `held-back-tests`): the tasks the run did not launch. A skip is
  // decided before any container exists, so a skipped item has no outcome, no attempts and
  // no section of its own — it is named here or it is only in the log and `run.json`, which
  // is how a reviewer comes to read a report of six tasks for a queue of eight and conclude
  // the other two were never ready. The block sits above the first task section (and above
  // the `---` when every task was skipped, which is the report of a run that launched
  // nothing) because a reader has to know what is MISSING before reading what is present.
  //
  // The reason is shown unchanged: it is written by the host, not by a container, and a
  // truncated or reworded reason is the one thing that could make a skip read as a failure.
  // The entry's `title` is deliberately not drawn — the issue id is what a reviewer looks
  // up, and a title here would make a skipped line look like a task section heading.
  if (Array.isArray(manifest.skipped) && manifest.skipped.length) {
    L.push(`**Skipped — not run (${manifest.skipped.length}):**`);
    L.push('');
    for (const s of manifest.skipped) L.push(`- \`${s.issueId}\` — ${s.reason}`);
    L.push('');
  }

  for (const t of manifest.tasks) {
    L.push(`## ${t.issueId} — ${LABEL[t.outcome] || t.outcome}`);
    L.push('');
    if (t.title) L.push(`**${t.title}**`);
    L.push('');
    const facts = [];
    if (t.branch) {
      // Why the branch was not pushed matters (repo-cl10): a scope-blocked branch DID have
      // commits — they were withheld from the remote, not absent — so "no commits" would be
      // a false explanation. Name the file-scope block instead; the section below has detail.
      let note = '';
      if (!t.pushed) {
        note = (t.scope && t.scope.ok === false)
          ? ' (not pushed — file-scope violation)'
          : ' (not pushed — no commits)';
      }
      facts.push(`Branch: \`${t.branch}\`${note}`);
    }
    if (t.prUrl) facts.push(`PR: ${t.prUrl}`);
    else if (t.pushed) facts.push('PR: none — review the branch directly');
    if (t.attempts !== undefined) facts.push(`Attempts: ${t.attempts}`);
    if (t.pauses) facts.push(`Rate-limit pauses: ${t.pauses}`);
    if (t.activeSeconds !== undefined) facts.push(`Active time: ${t.activeSeconds}s`);
    if (t.diffLines !== undefined) facts.push(`Diff: ${t.diffLines} lines`);
    // §4.8, §4.12 (change-log row `model-endpoint`): which model route produced the work,
    // per ROW — one run's manifest can hold rows from one mode only, but a reader joining
    // several runs reads one section at a time. The model name is labelled where it is not
    // the name a vendor confirmed: in endpoint mode it is what the run config asked for,
    // and the server was never asked to agree. The endpoint's ADDRESS is not reported here
    // and not anywhere else a reader could mistake for publishable text — the report stays
    // under the git-ignored `runs/` (§5).
    if (t.mode === 'endpoint') facts.push('Mode: alternate model endpoint');
    if (t.model) {
      facts.push(t.mode === 'endpoint'
        ? `Model: ${t.model} (named in the run config, not verified by the server)`
        : `Model: ${t.model}`);
    }
    for (const f of facts) L.push(`- ${f}`);
    L.push('');

    // §3.7, ABOVE "what changed" AND ON PURPOSE. A concern cannot change an outcome, so a
    // task that raises one still sorts by its outcome — and `done` sorts LAST. The first
    // concern ever raised in a real run came from a first-try `done` at the bottom of a
    // one-task report, which is the easiest place in this file for a reader to stop before.
    // Putting it above the summary is the whole reason the channel exists (§3.3).
    if (t.specConcerns && t.specConcerns.length) {
      const n = t.specConcerns.length;
      L.push(`**⚠ Spec concern${n === 1 ? '' : 's'} raised (${n})** — the agent believes the ` +
        'frozen spec or its tests are wrong. This did not affect the outcome above ' +
        '(DESIGN.md §3.7); changing a spec is legal in a planning session and nowhere else.');
      L.push('');
      for (const c of t.specConcerns) {
        L.push('> ' + String(c).trim().split('\n').join('\n> '));
        L.push('');
      }
    }

    L.push('**What changed**');
    L.push('');
    L.push(t.changeSummary ? t.changeSummary.trim() : '_(no change summary produced)_');
    L.push('');

    L.push('**Verification evidence**');
    L.push('');
    if (t.verification) {
      L.push(`- Acceptance: **${t.verification.acceptance || 'n/a'}**`);
      // §4.4 (repo-cl9): the required build gate's verdict, shown only when one ran.
      if (t.verification.build) L.push(`- Build: **${t.verification.build}**`);
      L.push(`- Regressions: **${t.verification.regressions || 'n/a'}**`);
      // §4.4 (change-log row `held-back-tests`): a held-back set that PASSED is one line
      // beside the other verdicts, because that is all it is — the outcome above is the
      // outcome, and the pull request was opened. It sits directly after the regression
      // line and above the evidence block, so the three gates read as one list. A pass on a
      // row with no `verification` object has no regression line to follow and is therefore
      // not drawn at all: the held-back verdict is evidence about verification, and a row
      // that collected none has nowhere to say so.
      if (t.heldBack && t.heldBack.result === 'pass') L.push(HELD_BACK_PASS);
      if (t.verification.evidence) {
        L.push('');
        L.push('```');
        L.push(String(t.verification.evidence).trim());
        L.push('```');
      }
      if (t.verification.buildEvidence) {
        L.push('');
        L.push('_Build output:_');
        L.push('```');
        L.push(String(t.verification.buildEvidence).trim());
        L.push('```');
      }
    } else {
      L.push('- _(no verifier evidence collected)_');
    }
    L.push('');

    // §4.4 (change-log row `held-back-tests`): a held-back set that FAILED, or that gave no
    // verdict at all, is not one verdict among three — it overrode the outcome and withheld
    // the pull request, so it is stated as its own block directly under the evidence and
    // above every later block a section can have (stuck state, a file-scope block, the
    // attempt notes, an error). The reason code and the output tail live here and in the
    // manifest row, and in no Beads note: a future attempt's container is handed the issue,
    // and a held-back test's whole point is that the container never sees it (§4.4).
    //
    // The output is drawn exactly like the evidence block above it — the same fence, the
    // same `String(x).trim()` — which is also why neither escapes a line of three backticks
    // inside the text. A viewer may end the block early there; the file still holds all of it.
    if (t.heldBack && (t.heldBack.result === 'fail' || t.heldBack.result === 'error')) {
      L.push(t.heldBack.result === 'fail'
        ? HELD_BACK_FAIL
        : `**Held-back tests gave no verdict (${t.heldBack.reason}) — outcome overridden, no pull request**`);
      L.push('');
      const out = typeof t.heldBack.output === 'string' ? String(t.heldBack.output).trim() : '';
      if (out !== '') {
        L.push('```');
        L.push(out);
        L.push('```');
        L.push('');
      }
    }

    if (t.stuckState) {
      L.push('**Stuck state**');
      L.push('');
      L.push(t.stuckState.trim());
      L.push('');
    }
    // §4.5 (repo-cl9): a branch blocked by the file-scope gate. The offending paths are
    // named here — the branch was NOT pushed, so this report is where a reviewer learns
    // what left scope and why nothing reached the remote.
    if (t.scope && t.scope.ok === false) {
      L.push('**File-scope violation — nothing pushed**');
      L.push('');
      L.push(t.scope.reason
        ? t.scope.reason.trim()
        : `changed paths outside the allowed list: ${(t.scope.disallowedPaths || []).join(', ')}`);
      if (t.scope.disallowedPaths && t.scope.disallowedPaths.length) {
        L.push('');
        for (const p of t.scope.disallowedPaths) L.push(`- \`${p}\``);
      }
      L.push('');
    }
    if (t.attemptNotes && t.attemptNotes.length) {
      L.push('**Attempt notes**');
      L.push('');
      L.push('```');
      for (const n of t.attemptNotes) L.push(n.trim());
      L.push('```');
      L.push('');
    }
    if (t.error) {
      L.push(`**Error:** ${t.error}`);
      L.push('');
    }
  }

  L.push('---');
  L.push('');
  L.push('_Generated from the run manifest and git. Regenerating produces an identical file; never edit by hand._');
  L.push('');
  return L.join('\n');
}

function writeReport(runDir, manifest) {
  const file = path.join(runDir, 'report.md');
  fs.writeFileSync(file, renderReport(manifest));
  return file;
}

module.exports = { writeManifest, writeReport, renderReport, byScrutiny };
