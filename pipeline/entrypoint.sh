#!/usr/bin/env bash
# Copyright 2026 Chad Walker
# SPDX-License-Identifier: Apache-2.0

# Container entrypoint — the per-task coding loop (DESIGN.md §4.3, §4.6, §4.11; T8).
# Runs inside the task container from the read-only /pipeline mount (§4.10).
#
# Fixed sequence, scaffolding-driven (no LLM decides phases):
#   code → verify → (retry, max PIPELINE_MAX_ATTEMPTS total — default 3 — carried
#   across relaunches) → commit
#   [T9 inserts the docs phase before the final commit; T10 inserts rate-limit exit 20]
#
# Inputs (§4.10): /workspace mount (repo on task branch), /workspace/.run/issue.md,
#   ISSUE_ID, PIPELINE_AGENT_CMD (test seam; defaults to headless claude), token+proxy env.
# Outputs (§4.11): exit 0 verified / 10 stuck / 11 tampered / 30 internal error,
#   plus /workspace/.run/status.json (schema: schemas/status.schema.json).
set -u
WS="${WORKSPACE:-/workspace}"
RUN="$WS/.run"
PIPE="${PIPELINE_DIR:-/pipeline}"
# The model is pinned by the runner (§4.3) so runs are reproducible and quality cannot
# drift when the account default changes. An explicit PIPELINE_AGENT_CMD owns its flags.
MODEL_ARG=""
[ -n "${PIPELINE_MODEL:-}" ] && MODEL_ARG=" --model ${PIPELINE_MODEL}"
AGENT_CMD="${PIPELINE_AGENT_CMD:-claude -p --dangerously-skip-permissions${MODEL_ARG}}"

# When we own the invocation, ask for JSON so the RESOLVED model id can be recorded (a
# `--model opus` alias hides which Opus actually ran) and so the docs phase hands back a
# summary with no CLI chatter around it. The human-readable text is extracted back out
# (envelope.js), so agent logs stay readable. A caller-supplied PIPELINE_AGENT_CMD
# (stubs, overrides) owns its own flags and gets none of this; extraction copes either way.
AGENT_FORMAT=""
[ -z "${PIPELINE_AGENT_CMD:-}" ] && AGENT_FORMAT="--output-format json"
# Attempt cap (§4.6): tunable per run via run.config.json maxAttempts, which the
# runner forwards as PIPELINE_MAX_ATTEMPTS. Anything unset or non-numeric falls back
# to 3 — the cap must always be a positive integer or the retry loop breaks.
MAX_ATTEMPTS="${PIPELINE_MAX_ATTEMPTS:-3}"
case "$MAX_ATTEMPTS" in
  ''|*[!0-9]*|0) MAX_ATTEMPTS=3 ;;
esac

die30() { echo "entrypoint: $1" >&2; exit 30; }

[ -n "${ISSUE_ID:-}" ] || die30 "ISSUE_ID not set"
cd "$WS" 2>/dev/null || die30 "workspace $WS missing"
[ -f "$RUN/issue.md" ] || die30 "issue file $RUN/issue.md missing"
mkdir -p "$RUN"

# The workspace is a bind mount owned by the host user, so git's dubious-ownership
# guard would block every git call (and thus the verifier). The container is
# disposable and single-purpose, so trusting this one path is safe.
git config --global --add safe.directory "$WS" 2>/dev/null || true

# Contract artifacts never enter commits (defense in depth; the runner also excludes).
grep -qxF '.run/' .git/info/exclude 2>/dev/null || echo '.run/' >> .git/info/exclude
# The container has no identity of its own; commits are the pipeline's.
git config user.email >/dev/null 2>&1 || { git config user.email pipeline@localhost; git config user.name pipeline; }

node "$PIPE/status.js" init "$ISSUE_ID" || die30 "status init failed"
# (resolved model is recorded after the first agent call, below)

# The CLI treats an unseen directory as untrusted and prints a warning ahead of its own
# output — noise that used to lead every PR body. Seed the trust + onboarding flags for
# this workspace rather than filtering the symptom downstream. The merge preserves any
# other keys in an existing config, and never touches (or prints) the token. Non-fatal:
# a read-only or unwritable HOME must not fail a task.
node -e '
  const fs = require("fs");
  const p = require("path").join(process.env.HOME || "/root", ".claude.json");
  let j = {};
  try { j = JSON.parse(fs.readFileSync(p, "utf8")); } catch { /* absent or unparsable */ }
  if (!j || typeof j !== "object" || Array.isArray(j)) j = {};
  if (!j.projects || typeof j.projects !== "object") j.projects = {};
  const ws = process.argv[1];
  j.projects[ws] = Object.assign({}, j.projects[ws], {
    hasTrustDialogAccepted: true,
    hasCompletedOnboarding: true,
  });
  fs.writeFileSync(p, JSON.stringify(j, null, 2) + "\n");
' "$WS" 2>/dev/null || true

while :; do
  DONE=$(node "$PIPE/status.js" attempts) || die30 "status read failed"
  [ "$DONE" -lt "$MAX_ATTEMPTS" ] || break
  N=$((DONE + 1))
  [ "$DONE" -eq 0 ] && rm -f "$RUN/feedback.txt"

  # ---- code phase: one headless agent invocation, prompt on stdin ----
  {
    echo "You are implementing one task inside an autonomous pipeline (attempt $N of $MAX_ATTEMPTS)."
    echo "Work in the current directory: a git checkout on a task branch."
    echo "NEVER modify tests/acceptance/ or any frozen path - the verifier fails the task if you do."
    echo "Do not run git commit; the scaffolding commits for you."
    echo "Done means: the frozen acceptance tests under tests/acceptance/$ISSUE_ID/ pass."
    # What "done" does not say (§4 item 3, change-log row `coding-instructions`): the frozen tests
    # are the floor the verifier can check, not the whole job. These three statements are
    # FIXED text on every attempt of every task — nothing here reads the issue to decide
    # whether to include them, because a prompt that varies with the spec is a prompt whose
    # absence nobody notices. Statement 2's own condition is written out for the agent to
    # apply, so the file-scope boundary is respected without the scaffolding parsing it.
    # The documentation phase below does NOT get statements 2 and 3: it edits documents only.
    echo "Passing those tests is the minimum the verifier checks. It is not the whole job."
    echo "Give every behaviour this task adds at least one test of your own that exercises it,"
    echo "in the place this project already keeps its tests. If the task spec has an Allowed"
    echo "implementation files list, do this only when a test file is in that list."
    echo "Do not delete or shorten a comment that was already in a file you edit. You may add"
    echo "to one."
    # Memory out-channel (§3.6): the agent proposes, the host files it after exit.
    echo "If you learn something worth keeping for future tasks in this project, record it with:"
    echo "  node $PIPE/status.js note \"<insight>\""
    # Spec-concern out-channel (§3.7): "the spec is wrong" is a first-class result (§3.3),
    # so say the channel exists in the prompt itself — an agent never told cannot use it.
    echo "If you believe the frozen spec or its tests are themselves wrong, say so with:"
    echo "  node $PIPE/status.js concern \"<what is wrong and why>\""
    echo "A concern is evidence for the human reviewing this run; it cannot change the outcome"
    echo "of this task, so still do the best work the spec allows."
    echo
    echo "--- TASK SPEC ---"
    cat "$RUN/issue.md"
    # Memory in-channel (§3.6): project memories exported read-only by the runner.
    # Absent whenever the host has none to export, so the prompt simply omits the block.
    if [ -f "$RUN/memory.md" ]; then
      echo
      echo "--- PROJECT MEMORY (read-only) ---"
      cat "$RUN/memory.md"
    fi
    if [ -f "$RUN/feedback.txt" ]; then
      echo
      echo "--- VERIFIER FEEDBACK FROM PREVIOUS ATTEMPT ---"
      cat "$RUN/feedback.txt"
    fi
  } > "$RUN/prompt-$N.md"
  if ! sh -c "$AGENT_CMD $AGENT_FORMAT" < "$RUN/prompt-$N.md" > "$RUN/agent-$N.log" 2>&1; then
    # ---- rate-limit detection (§4.7, T10): a pause, never a failed attempt ----
    # The CLI's wording changes: 'usage limit reached|<epoch>' in old versions, "You've hit
    # your session limit · resets 7:20pm (UTC)" in current ones, which the old pattern missed
    # and so failed every remaining task. The JSON result's api_error_status 429 is the
    # wording-proof signal; the phrases stay for plain-text output.
    if grep -qiE 'usage limit|rate.?limit|session limit|"api_error_status": ?429' "$RUN/agent-$N.log"; then
      # A relaunch preserves status.json, including the last error's reset. Clear that
      # field before reading this error so an absent/ambiguous time really uses probing.
      node "$PIPE/status.js" set rateLimitResetAt || die30 "reset time clear failed"
      # Two reset-time formats. The legacy 'usage limit reached|<epoch>' is unambiguous, so
      # it wins when present. The current CLI instead prints a bare wall-clock time —
      # "You've hit your session limit · resets 7:20pm (UTC)" — with no date; resolveReset.js
      # uses it only when still ahead on today's UTC date. A time at/past now cannot prove
      # tomorrow's date, so it falls back to probing (§4.7), including across midnight.
      # The runner waits on an unambiguous ISO result (pause.js waitPlan).
      EPOCH=$(grep -oiE 'usage limit reached\|[0-9]+' "$RUN/agent-$N.log" | grep -oE '[0-9]+$' | head -1)
      if [ -n "${EPOCH:-}" ]; then
        RESET=$(node -e "console.log(new Date($EPOCH*1000).toISOString())")
        node "$PIPE/status.js" set rateLimitResetAt "$RESET"
      else
        RESET=$(node "$PIPE/resolveReset.js" < "$RUN/agent-$N.log" 2>/dev/null || true)
        if [ -n "${RESET:-}" ]; then
          node "$PIPE/status.js" set rateLimitResetAt "$RESET"
        fi
      fi
      exit 20   # runner parks the task; attempts[] untouched — interrupted ≠ failed
    fi
    die30 "agent command failed on attempt $N (see agent-$N.log)"
  fi

  # Record the resolved model, and flatten the JSON envelope back to plain text so
  # agent-N.log stays readable for debugging. Runs unconditionally: a log with no
  # envelope (a stub, an error page, a caller-supplied command) is left byte-identical
  # and prints no model, so there is nothing to guard on. The rate-limit grep above has
  # already read the raw log.
  #
  # The pinned alias is passed through so the model that actually ran is the one recorded
  # — modelUsage also lists the cheap helper model the CLI bills alongside it (§4.3).
  # `${PIPELINE_MODEL:-}` (not `$PIPELINE_MODEL`) because `set -u` is on and an unpinned
  # run leaves it unset; the empty string means "no alias" and is not an error. stderr is
  # NOT swallowed: an alias that matches nothing is a diagnostic a human must see in the
  # run log, and hiding it is how the wrong model went unnoticed in the first place.
  MODEL=$(node "$PIPE/envelope.js" flatten "$RUN/agent-$N.log" "${PIPELINE_MODEL:-}") || MODEL=""
  [ -n "$MODEL" ] && node "$PIPE/status.js" set model "$MODEL" 2>/dev/null

  # ---- verify phase: the authoritative gate (§4.4) ----
  node "$PIPE/verify.js"
  VRC=$?
  case "$VRC" in
    0)
      node "$PIPE/status.js" append pass
      git add -A
      git commit -qm "Task $ISSUE_ID: implementation (verified on attempt $N)" || true
      # ---- the certified state (§4.3, repo-xwx) ----
      # HEAD and its tree, recorded straight after the commit that follows the passing
      # verification. This IS the tree the verifier just certified. The final
      # re-verification below is skipped only when the docs phase leaves both of these,
      # and the working copy, exactly as they are here. Recorded with no `2>/dev/null`:
      # a git failure here must be visible, and an empty value fails closed below.
      PASS_HEAD=$(git rev-parse HEAD) || PASS_HEAD=""
      PASS_TREE=$(git rev-parse "HEAD^{tree}") || PASS_TREE=""
      # ---- docs phase (§4.3, T9): one agent invocation, non-fatal after success ----
      {
        echo "Verification for task $ISSUE_ID just passed. Two jobs:"
        echo "1. If the task spec's Constraints has an Allowed implementation files: list,"
        echo "   update affected in-repo docs only when their exact paths appear in it."
        echo "   Treat that list as the complete edit boundary in this phase:"
        echo "   NEVER create, edit, move, or delete a path outside it, even README or docs/."
        echo "   If the list has no documentation file, make no file edits in this phase."
        echo "   If the task has no such list, update affected in-repo docs as usual."
        echo "   NEVER touch tests/acceptance/ or any frozen path."
        echo "2. Your final output must be ONLY a concise change summary (2-4 sentences)"
        echo "   of what the implementation changed - it becomes the PR body."
        echo "Before that summary you may record any insight worth keeping for future tasks"
        echo "with: node $PIPE/status.js note \"<insight>\" - it does not go in the summary."
        echo "If the frozen spec or its tests are themselves wrong, report that the same way"
        echo "with: node $PIPE/status.js concern \"<what is wrong and why>\" - it is evidence for"
        echo "the human reviewing this run and cannot change the outcome, and it is not part of"
        echo "the summary either."
        echo
        echo "--- TASK SPEC ---"
        cat "$RUN/issue.md"
      } > "$RUN/prompt-docs.md"
      # stderr goes to its own file, never into docs-out.txt: this output becomes the PR
      # body (§4.5), and CLI warnings on stderr used to lead every one of them. The file
      # is kept for debugging and, like everything under .run/, is never committed.
      if sh -c "$AGENT_CMD $AGENT_FORMAT" < "$RUN/prompt-docs.md" > "$RUN/docs-out.txt" 2> "$RUN/docs-err.txt"; then
        node "$PIPE/status.js" summary "$RUN/docs-out.txt" || true
        git add -A
        git commit -qm "Task $ISSUE_ID: docs" || true
      else
        node "$PIPE/status.js" set docsPhaseError "docs agent failed (see docs-out.txt / docs-err.txt); success stands"
      fi
      # ---- did the docs phase change anything? (§4.3, repo-xwx — amends repo-cl9) ----
      # status.json sits in the agent-writable workspace, so anything the docs agent may
      # have planted under these two keys is removed BEFORE the decision: a value an agent
      # wrote must never survive a path that records none.
      node "$PIPE/status.js" set verifiedCommit || die30 "status clear failed (verifiedCommit)"
      node "$PIPE/status.js" set finalVerification || die30 "status clear failed (finalVerification)"
      # The decision reads git and NOTHING else — never the docs agent's output, exit code
      # or summary, each of which can claim edits it did not make and miss ones it did.
      # Every branch fails CLOSED: a git call that errors, or answers with nothing, leaves
      # SKIP_REVERIFY at 0 and re-verifies. An error must never read as "unchanged".
      SKIP_REVERIFY=0
      if [ -n "$PASS_HEAD" ] && [ -n "$PASS_TREE" ]; then
        if NOW_DIRTY=$(git status --porcelain) && [ -z "$NOW_DIRTY" ] \
          && NOW_HEAD=$(git rev-parse HEAD) && [ "$NOW_HEAD" = "$PASS_HEAD" ] \
          && NOW_TREE=$(git rev-parse "HEAD^{tree}") && [ "$NOW_TREE" = "$PASS_TREE" ]; then
          SKIP_REVERIFY=1
        fi
      fi
      if [ "$SKIP_REVERIFY" = 1 ]; then
        # Nothing new exists to verify: this is byte for byte the tree the verification
        # above certified, so re-running the verifier would re-certify a certified tree.
        # Verification is not weakened (hard rule 2) — the gate, its fork-point config and
        # its frozen-path diff are untouched; it simply has no new input.
        # Accepted residual risk (user, 2026-11-03): a file git IGNORES, created or edited
        # by the docs phase, is invisible to `git status --porcelain` and so to this rule.
        node "$PIPE/status.js" set finalVerification skipped-unchanged || die30 "status write failed (finalVerification)"
        node "$PIPE/status.js" set verifiedCommit "$PASS_HEAD" || die30 "status write failed (verifiedCommit)"
        echo "final re-verification skipped: the docs phase left the certified tree unchanged ($PASS_HEAD)"
        exit 0
      fi
      # ---- final re-verification (§4.3, repo-cl9): the docs phase can change source,
      # tests, config or build inputs after the passing verify above, so the FINAL branch
      # is verified again — an earlier pass never certifies later edits. The gate is the
      # frozen verifier, unchanged: acceptance + the required build, both from the
      # fork-point config. Whatever the docs phase committed is already on the branch, so
      # this reads the real final tree. Recorded before the call, so every path out of the
      # case below — including die30 — reports that it ran. Nothing may come between the
      # verifier and `FRC=$?`. ----
      node "$PIPE/status.js" set finalVerification ran || die30 "status write failed (finalVerification)"
      node "$PIPE/verify.js"
      FRC=$?
      case "$FRC" in
        0)
          # Docs left the branch verifiable. Name the commit the verification ran on — but
          # only when the tree is clean, because a dirty tree means it ran on files no
          # commit holds and no sha describes it. Evidence only: it changes no outcome.
          FINAL_DIRTY=$(git status --porcelain) || FINAL_DIRTY="unreadable"
          if [ -z "$FINAL_DIRTY" ]; then
            FINAL_HEAD=$(git rev-parse HEAD) || FINAL_HEAD=""
            [ -n "$FINAL_HEAD" ] && node "$PIPE/status.js" set verifiedCommit "$FINAL_HEAD"
          fi
          exit 0 ;;
        3)
          # A frozen path changed during the docs phase. Recorded via docsPhaseError, not
          # `append tampered`: the pass that reached this branch may already be the third
          # attempt, and appending a fourth would breach status.schema.json's maxItems (3).
          # The exit code (11 -> tampered) carries the outcome; the attempts[] array does not.
          node "$PIPE/status.js" set docsPhaseError "docs phase modified a frozen path; the final re-verification reports tampered (see verify.json), and the earlier pass was revoked"
          git add -A
          git commit -qm "WIP: task $ISSUE_ID failed - docs phase modified a frozen path" || true
          exit 11 ;;
        1)
          # The docs phase broke acceptance or the required build. The earlier pass is
          # revoked; the broken final tree is already committed as evidence.
          node "$PIPE/status.js" set docsPhaseError "docs phase changed the tree and the final re-verification failed (see verify.json); the earlier pass was revoked"
          git add -A
          git commit -qm "WIP: task $ISSUE_ID failed - docs phase broke the final verification" || true
          exit 30 ;;
        *)
          node "$PIPE/status.js" set docsPhaseError "final re-verification hit an internal error (rc=$FRC)"
          die30 "final re-verification internal error (rc=$FRC)" ;;
      esac ;;
    1)
      # Feedback for the next attempt: the acceptance output, plus the build output when
      # the required build gate is what failed (§4.4, repo-cl9) — a broken build is
      # invisible in a passing acceptance run, so its output must reach the next attempt.
      node -e "const v=JSON.parse(require('fs').readFileSync('$RUN/verify.json','utf8')); let o=v.acceptanceOutput||''; if(v.build==='fail'){o+=(o?'\n\n':'')+'REQUIRED BUILD FAILED:\n'+(v.buildOutput||'');} process.stdout.write(o);" > "$RUN/feedback.txt"
      node "$PIPE/status.js" append fail "$RUN/feedback.txt"
      # Boundary commit (§4.3, T9): each attempt's state survives a later kill.
      git add -A
      git commit -qm "Task $ISSUE_ID: attempt $N (verification failed)" || true ;;
    3)
      node "$PIPE/status.js" append tampered
      git add -A
      git commit -qm "WIP: task $ISSUE_ID failed - frozen tests were modified" || true
      exit 11 ;;
    *)
      node "$PIPE/status.js" append error 2>/dev/null || true
      die30 "verifier internal error (rc=$VRC)" ;;
  esac
done

# ---- bail: attempt cap reached (§4.6) ----
# Attempt work is already committed at each boundary; this marker (allow-empty)
# labels the outcome at the branch tip.
node "$PIPE/status.js" set stuckState "bailed after $MAX_ATTEMPTS failed verification attempts; per-attempt feedback in attempts[]"
git add -A
git commit --allow-empty -qm "WIP: task $ISSUE_ID bailed after $MAX_ATTEMPTS failed verification attempts"
exit 10
