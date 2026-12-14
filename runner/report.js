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
      if (t.heldBack && t.heldBack.result === 'pass') {
        L.push('- Held-back tests: **pass**');
      }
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

    // §4.4 (change-log row `held-back-tests`): a held-back failure or a missing verdict
    // overrides the outcome; it is shown here, after the verification evidence block and
    // before the stuck-state / scope / attempt-notes / error blocks. The output tail, when
    // present (a non-empty string after trimming), follows as a fenced block.
    if (t.heldBack && (t.heldBack.result === 'fail' || t.heldBack.result === 'error')) {
      const hb = t.heldBack;
      if (hb.result === 'fail') {
        L.push('**Held-back tests failed — outcome overridden, no pull request**');
      } else {
        L.push(`**Held-back tests gave no verdict (${hb.reason}) — outcome overridden, no pull request**`);
      }
      L.push('');
      if (typeof hb.output === 'string' && hb.output.trim() !== '') {
        L.push('```');
        L.push(String(hb.output).trim());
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
