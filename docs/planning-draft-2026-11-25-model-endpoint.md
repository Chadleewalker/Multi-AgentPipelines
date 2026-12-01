# Planning draft 2026-11-25 — alternate model endpoint (revision 2, after the critic pass)

**Status: intent approved by Chad 2026-11-25 on revision 1; revision 2's decisions and
"Done means" lists approved by Chad 2026-11-25. Nothing is frozen, no code is changed, no
design text is changed.**

**Next steps, in order, for the session opened in the worktree:**
1. Copy this file to `docs/planning-draft-2026-11-25-model-endpoint.md`.
2. Write the design amendment (section below) and the change-log row `model-endpoint`; run
   `bash scripts/test-changelog.sh`. Show Chad the amended hard-rule-6 text in place.
3. Per task, in the order B1, A, B2, C1, C2: create the Beads issue, write the acceptance
   tests under `tests/acceptance/<issue-id>/`, run `node scripts/spec-lint.js`, check the
   allowed-files line with `admitScope`, run `node scripts/freeze-gate.js` (must be red,
   guards labelled and counted).
4. Report the freeze-gate results and guard counts to Chad; freeze only after that.
5. Commits, pushes and the pipeline run each need Chad's go-ahead.

**Where this file lives:** `docs/planning-draft-2026-11-25-model-endpoint.md` on branch
`plan/model-endpoint`. Steps 1 to 3 are recorded in "Planning-session record" at the
bottom of this file; step 4 (Chad's review of the freeze-gate results) is where it stands.

Change-log ref (interactive session, so a descriptive slug): `model-endpoint`.

## What this is

A second, opt-in way to run the pipeline: task containers talk to **one model server the
user names in the run config** instead of to Anthropic. Running on Claude models stays the
default and is untouched: a run config that names no endpoint behaves exactly as today.

## Design amendment (written interactively, before any task is frozen)

The amendment is not a pipeline task. The interactive agent writes it in the worktree, and
it lands ahead of the freeze so every task can cite a real section. It covers:

- **Hard rule 6** (in `CLAUDE.md` and `DESIGN.md`), reworded to:
  > The container gets exactly one credential and exactly one route out: the enumerated
  > Anthropic endpoints, **or** the single model endpoint the user named in the run config —
  > never both in the same run. Don't add egress to make something convenient — bake
  > dependencies into the image at planning time instead.
- **`DESIGN.md` section 4, item 8** (the egress allowlist), which today says the policy
  "Anthropic endpoints only" may not vary. It gains the second mode and the rule that the
  pre-run egress check proves the *mode's own* allowed endpoint reachable and everything
  else blocked.
- **`DESIGN.md` §4.7** (rate-limit pause), **§4.12** (run config) and **§6** (secrets).
- **A change-log row `model-endpoint`.**
- `docs/pipeline-diagram.md` is kept current by each task's docs phase, as usual.
  `docs/pipeline-map.html` is hand-maintained and gets a note from the interactive agent.

## Decisions (revision 2 — changes from revision 1 are marked)

1. **One run-config key, `modelEndpoint`, an object:**
   `{ "url": "...", "model": "...", "streamIdleTimeoutMs": n, "byteStreamIdleTimeoutMs": n }`.
   `url` and `model` are required; the two timeouts are optional whole numbers of
   milliseconds and default to 1800000 (30 minutes). Key absent = today's behaviour.
2. **The endpoint key lives in `.env.pipeline` as `PIPELINE_ENDPOINT_KEY`.** The runner
   puts its value into the container launch under the name Claude Code reads
   (`ANTHROPIC_API_KEY`) and passes it by name only, exactly as the token is passed today.
   In endpoint mode the subscription token is neither required nor passed.
3. **Endpoint mode replaces the Anthropic route.** The proxy allows the one endpoint and
   none of the Anthropic addresses, and the container is launched with
   `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` (Claude Code's switch for its optional
   background traffic). *Still unproven until the live trial:* that Claude Code runs
   cleanly with every Anthropic address blocked.
4. **The proxy's rules for an endpoint run are generated on the host at run start and
   mounted into the proxy container.** The shared proxy image is not rebuilt differently
   and never contains an address. In default mode nothing is generated or mounted. A
   destination is a host-and-port pair: for an `http` endpoint the proxy allows ordinary
   forwarded requests to exactly that pair; for an `https` endpoint it allows an encrypted
   tunnel to exactly that pair. Nothing else is allowed in endpoint mode, including the
   same host on another port.
5. **(Changed.) Unencrypted `http` is accepted only when the host is a private-range IPv4
   address written as numbers** (10.x.x.x, 172.16–31.x.x, 192.168.x.x). `http` to a
   hostname is refused, because classifying a name would make loading the config depend on
   a network lookup. **Same-machine addresses (`localhost`, 127.x.x.x) are refused in both
   schemes**, because inside a container they mean the container itself. `https` is
   accepted to any other host. A URL carrying a user name or password is refused.
6. **(Changed.) The existing pre-run egress check becomes mode-aware and is the one
   endpoint check — there is no second probe.** In endpoint mode it proves, through the
   proxy and before any Beads call: the endpoint answers; `api.anthropic.com` is blocked;
   two other hosts are blocked; there is no direct route. "Answers" means an HTTP response
   that came from the endpoint and not from the proxy itself (the proxy marks its own error
   pages with an `X-Squid-Error` header, which is how a dead bridge is told apart from a
   live one). The key is not sent — the bridge's own "refused without a key" reply is proof
   enough that it is up. Timeout 10 seconds.
7. **(Changed.) In endpoint mode the rate-limit probe is a plain reachability request from
   the host to the endpoint** — no `claude` call, no subscription token, no key. Any
   response from the endpoint means "resume". The run-level pause, its single shared wait
   and its cycle cap are unchanged.
8. **(Changed.) Every run record says which mode produced it, and names the model
   honestly.** A bridge that accepts any requested model name would otherwise leave a
   local-model run recorded under a Claude model id. So in endpoint mode the model name is
   the one the user wrote in `modelEndpoint.model`; it is what the container requests and
   what the manifest, report and PR body show, labelled as "named in the run config" and
   not as verified by the server. The PR body carries one fixed sentence saying the work
   came through an alternate endpoint. The endpoint's host never appears in a PR body: the
   host replaces any occurrence of it (bare host, host:port or full URL) with `[endpoint]`
   before publishing, because text the container wrote is embedded there. Host-side
   messages and the git-ignored `runs/` may name the address.
9. **(Changed.) Tracked files never carry the user's real address.** Tests and examples
   use one fixed fixture address from the private range. `scripts/test-sanitize.sh` does
   not check for addresses and this work does not add such a rule; the protection is that
   the real address is only ever typed into the git-ignored run config. (Chad may add it to
   the host-only `.sanitize-denylist` for a second line of defence.)
10. **(New.) No run config names `modelEndpoint` until all five tasks have merged.**
    Between the first and last merge the feature is half-built by design.

### What does not change

Verification, the three-attempt cap, the wall-clock budget, the file-scope gate, the host
as only writer to the queue, the verifier's 15-minute cap (it times tests, not the model),
and the concurrency ceiling of 3.

## Task slicing (revision 2: five tasks, run one at a time in this order)

Constraints on all five: `scripts/test-sanitize.sh`, `scripts/test-network-names.sh` and
`scripts/test-changelog.sh` stay green; acceptance tests are Docker-free and inline their
expected values as literals (a guard that computes "before" by calling the code it guards
compares the code to itself); fixtures strip any endpoint variables from the environment
they inherit. Each task's exact allowed-files line is written at freeze.

### B1 — the proxy rule generator and the network script (hard; depends on nothing)

**Description.** A host-side generator produces the proxy's rule text for an endpoint; the
network script uses it when, and only when, it is handed an endpoint.

**Done means**
1. For a fixed `http` fixture endpoint, the generator's output equals, line for line, a
   literal expected rule list: forwarded requests to exactly that host and port allowed,
   then deny-all; no Anthropic name anywhere.
2. For a fixed `https` fixture endpoint on a port other than 443, the output equals its own
   literal expected rule list: a tunnel to exactly that host and port allowed, then
   deny-all; no Anthropic name anywhere.
3. Handed `PIPELINE_ENDPOINT_SCHEME`, `PIPELINE_ENDPOINT_HOST` and `PIPELINE_ENDPOINT_PORT`,
   the network script starts the proxy with the generated rules mounted in; the generated
   file lands under the git-ignored `runs/`.
4. With those three variables absent, the network script issues exactly the same docker
   commands as before, compared against a literal list `[guard]`.
5. The baked-in default rules still read, in order, the three Anthropic names and the three
   access lines they have today `[guard]`.
6. Handed one or two of the three variables, or all three with one empty, the network
   script's `up` exits non-zero, names each missing variable, and issues no docker
   command; `down` handed the same still cleans up. *(Added 2026-11-30 on Chad's
   decision: a partial endpoint fails loudly.)*

*Assigned to the live trial, not to a test:* that the real proxy refuses what the rule text
says it refuses. In practice the mode-aware egress check (task B2) proves this at the start
of every endpoint run.

### A — the config key and what the container receives (medium; depends on nothing)

**Description.** Add `modelEndpoint` to the run config and make the container launch honour
it.

**Done means**
1. With no `modelEndpoint`, the launch arguments equal a literal expected list for a fixed
   fixture `[guard]`.
2. With a `modelEndpoint` using non-default timeouts and a planted subscription token, the
   launch arguments carry exactly: the endpoint URL as `ANTHROPIC_BASE_URL`, both timeouts
   under Claude Code's two variable names, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`,
   the model from `modelEndpoint.model`, and `ANTHROPIC_API_KEY` by name with no value; and
   they do not carry the subscription token's name.
3. The environment the launch is spawned with holds the planted key's value under
   `ANTHROPIC_API_KEY` and no subscription token; the key's value appears in no launch
   argument and in no line logged by config load, key load or launch.
4. Config load accepts and refuses per this table, each refusal naming the field:
   `http` + private-range number address — accepted; `https` + public hostname — accepted;
   `http` + public number address — refused; `http` + hostname — refused; `localhost` or
   127.x in either scheme — refused; URL with a user name or password — refused; not a URL —
   refused; missing `model` — refused; non-positive or fractional timeout — refused.
   Omitted timeouts load as 1800000.
5. In endpoint mode the run starts with no subscription token present, and refuses by name,
   before any Beads call, when `PIPELINE_ENDPOINT_KEY` is missing. In default mode a
   missing token still refuses exactly as today `[guard]`.

### B2 — the runner hands the endpoint down; the egress check becomes mode-aware (medium; after A and B1)

**Description.** Preflight passes the endpoint to the network script and to the egress
check, which in endpoint mode tests the endpoint instead of Anthropic.

**Done means**
1. In endpoint mode the network script and the egress check each receive exactly the three
   `PIPELINE_ENDPOINT_*` variables with the configured values.
2. In default mode neither receives any of the three — absent, not empty — even when they
   are set in the runner's own environment. *(Label removed in the planning session: this is
   red at the fork point, because the runner passes its whole environment down, so it is a
   discriminating criterion and not a guard.)*
3. In endpoint mode, when the egress check reports failure, preflight fails with a reason
   string that names the model endpoint and is distinct from the default-mode egress reason,
   the Docker reason and the network reason, before any Beads call; when it reports success,
   preflight proceeds. *(Tightened: the default-mode reason is already distinct from the
   Docker and network reasons, so the original wording was green at the fork point.)*
4. The egress check, handed an endpoint, probes that endpoint as its allowed destination
   and treats `api.anthropic.com` as a destination that must be blocked: it passes when the
   endpoint answers and everything else is blocked, and fails when the endpoint does not
   answer, when the only answer is the proxy's own error page, when `api.anthropic.com` is
   reachable, when another host is reachable, or when there is a direct route.
5. Handed no endpoint, the egress check probes exactly what it probes today, and a
   default-mode egress failure keeps today's preflight reason `[guard]`. *(Split out of
   criterion 4 so the guard half is its own line.)*

### C1 — the rate-limit probe in endpoint mode (medium; after A)

**Description.** The host's "has the window reopened?" probe contacts the endpoint, not
Anthropic, in endpoint mode.

**Done means**
1. In endpoint mode, with a subscription token planted in the environment, the probe makes
   exactly one request, to the configured address, carrying neither the token nor the key
   (proved against a recording server the test starts on the local machine).
2. Any response from the endpoint yields "open"; no response yields "open" with a note,
   matching today's rule that an inconclusive probe must not park the run forever.
3. In default mode the probe's command, arguments and credential equal literals for today's
   behaviour, and its three answer classes are classified as today `[guard]`.

### C2 — the run record and the PR body (medium; after A)

**Description.** The manifest, the report and the PR body state the mode and the model as
named in the run config; the endpoint's host never reaches a PR body.

**Done means**
1. An endpoint-mode run whose container reported a *different* model name records, on the
   manifest row, the mode and the model from `modelEndpoint.model`; the report shows both,
   with the model labelled as named in the run config.
2. A default-mode manifest row and report are unchanged, compared against literals `[guard]`.
3. The PR body the forge command receives in endpoint mode contains the fixed
   alternate-endpoint sentence and the model name labelled as named in the run config
   (decision 8); with the endpoint's URL, host:port and bare host planted in
   the change summary and the test output, the body contains none of them.
4. A default-mode PR body equals today's text for a fixed fixture and does not contain the
   sentence `[guard]`. *(Label added: this is green at the fork point by construction.)*

### Then — the live trial (interactive agent, not a pipeline task)

One small, low-stakes task run end to end against the local model server, started and
watched by the interactive agent. It proves what Docker-free tests cannot: that the real
proxy enforces the generated rules; that Docker Desktop's proxy container can reach a
machine on the local network; that Claude Code runs with Anthropic blocked (decision 3);
and how long a real task takes. Reported back before any real queue uses the local model.

## Needed from Chad before the live trial (not before approval)

- The endpoint key, placed in `.env.pipeline` as `PIPELINE_ENDPOINT_KEY` by Chad.
- A clean copy of the end of the Mac-side agent's message (model names, the roughly-4-agent
  limit, the bridge restart) — it arrived garbled.
- The model name to write in `modelEndpoint.model`.

## Risk

- **To today's Claude runs: none intended; every task carries at least one guard criterion
  with a literal expected value.**
- **The key travels unencrypted on the local network** (decision 5). Accepted, recorded,
  limited to private-range addresses.
- **Decision 3 is unproven until the live trial.** If Claude Code will not run with
  Anthropic blocked, that returns to Chad as a decision.
- **A dead bridge during a rate-limit pause reads as "resume"** (C1 criterion 2). The
  relaunched tasks then fail and spend attempts. Bounded by the three-attempt cap; chosen
  over parking the run indefinitely.
- **The bridge is not yet a service.** A reboot of the model server mid-run fails the tasks
  in flight; the egress check only protects the start of a run.
- **Quality.** A local model will likely fail more tasks. That costs time and attempts, not
  correctness.

## Critic dispositions

Panel run 2026-11-25, three fresh-context reviewers against revision 1. All three returned
`concerns`. Ambiguity = AMB, scope = SCO, testability = TST; numbers follow the order of
each reviewer's `details[]`.

**Ambiguity (Task B)**
- AMB-1 egress check requires Anthropic reachable — **accepted**: decision 6, B2 criteria 3–4.
- AMB-2 who generates the proxy rules and how they enter the container — **accepted**: decision 4, B1.
- AMB-3 channel and names for host and port — **accepted**: three named variables; port defaults by scheme at config load.
- AMB-4 "requests" undefined per scheme — **accepted**: decision 4, B1 criteria 1–2.
- AMB-5 "additionally accepts" contradicts "replaces" — **accepted**: decision 4 reworded; the effective rule set is what must be free of Anthropic names.
- AMB-6 "answers" undefined; proxy error page passes with bridge dead — **accepted**: decision 6.
- AMB-7 "before the queue is touched" vs "before any task is claimed" — **accepted**: pinned as "before any Beads call".
- AMB-8 may the refusal message contain the address — **accepted**: decision 8, host-side messages may; PR bodies may not.
- AMB-9 extent of "exactly as before"; ambient variable inherited in default mode — **accepted**: literal lists; B2 criterion 2.
- AMB-10 loopback and host forms — **accepted**: decision 5.
- AMB-11 "private address" meaning; fixture address — **accepted**: decisions 5 and 9; old B5 removed.
- AMB-12 `modelEndpoint` shape unstated — **accepted**: decision 1.
- AMB-13 design text conflict unassigned — **accepted**: "Design amendment" section; cited as section 4 item 8.
- AMB-14 "every other destination" — **accepted**: destination is a host-and-port pair, decision 4.

**Scope**
- SCO-1 split B — **accepted**: B1 and B2.
- SCO-2 egress-check.sh undeclared — **accepted**: B2.
- SCO-3 two rule shapes — **accepted**: B1 criteria 1–2.
- SCO-4 delivery mechanism; shared image tag — **accepted**: generated file mounted in; image untouched (B1 criterion 4).
- SCO-5 behaviour criteria uncheckable without Docker — **accepted**: text equality in B1; behaviour assigned to the egress check and the live trial.
- SCO-6 existing network-names suites — **accepted**: common constraint; absent-not-empty in B2 criterion 2.
- SCO-7 old B5 is not a deliverable; decisions 5 vs 9 — **accepted**: moved to a common constraint; decision 9 reworded.
- SCO-8 labels — **accepted**: B1 hard, B2 medium.
- SCO-9 split C; model name path — **accepted**: C1 and C2; model name declared in the config key (decisions 1 and 8).
- SCO-10 dependency order — **accepted** as to dependencies; **rejected** as to running concurrently: the five run one at a time, because three of them touch `runner/run.js`.
- SCO-11 token gate, name mapping, loopback — **accepted**: A criteria 3 and 5; decisions 2 and 5.
- SCO-12 half-built interval — **accepted**: decision 10 (declared, not enforced in code).
- SCO-13 background-traffic switch had no task — **accepted**: A criterion 2.
- SCO-14 design text, comments, example config unassigned — **accepted**: design amendment written interactively; `run.config.example.json` in A's allowed files and the allowlist comment in B1's, at freeze.
- SCO-15 no design-ref — **accepted**: the amendment lands before freeze; refs added then.

**Testability**
- TST-1 old B5 checks nothing about addresses — **accepted**: criterion removed; **rejected** the proposed new sanitize rule (not asked for; decision 9 states what actually protects the address).
- TST-2 old B3 unprovable — **accepted**: literal text equality for both schemes; behaviour moved out of the acceptance list.
- TST-3 old B2 generator unpinned — **accepted**: B1.
- TST-4 old B4 passes for the wrong reason; no passing case — **accepted**: B2 criterion 3 has both outcomes, driven through a recording stand-in.
- TST-5 old A2 passes with an empty key — **accepted**: A criteria 2–3 (planted token, spawn environment asserted).
- TST-6 old C1 bare negative — **accepted**: C1 criterion 1 has a positive half against a recording server.
- TST-7 old C3 model half passes unchanged; alias problem — **accepted**: C2 criterion 1 uses a fixture where the names differ.
- TST-8 old C4 vacuous negative — **accepted**: C2 criteria 3–4 with planted addresses, asserted at the forge seam.
- TST-9 old A5 vacuous — **accepted**: folded into A criterion 3 with a positive control.
- TST-10 old A4 seam; start without a token — **accepted**: A criterion 5; the key loader takes the repo root so a test can aim it at a temp folder.
- TST-11 old A3 "private" unpinned; overfitting — **accepted**: A criterion 4 table.
- TST-12 guards need literals — **accepted**: common constraint and each guard.
- TST-13 orphans (background traffic, key hand-off in the entrypoint, requested model, "never both") — **accepted** for the first, third and fourth (A criterion 2); **rejected** for the entrypoint mapping, which decision 2 makes unnecessary by passing the key under the name Claude Code reads.

## Planning-session record (2026-11-25, in the worktree)

**State: design amendment written; five issues created and parked; tests written; all five
freeze gates red. Nothing is frozen, committed or pushed. Reported to Chad on 2026-11-30; waiting on his
go-ahead to freeze.**

| Task | Issue | Test files | Freeze gate | Guards (green now) | Passing / failing checks at the fork point |
|---|---|---|---|---|---|
| B1 | `repo-b30` | 4 | RED, exit 0 | 2 (criteria 4, 5) | 18 / 49 |
| A | `repo-1t1` | 4 | RED, exit 0 | 2 (criteria 1, 5 default half) | 45 / 58 |
| B2 | `repo-llf` | 5 + 3 fixtures in `lib/` | RED, exit 0 | 1 (criterion 5) | 201 / 62 |
| C1 | `repo-2zg` | 2 | RED, exit 0 | 1 (criterion 3) | 52 / 25 |
| C2 | `repo-yf0` | 2 | RED, exit 0 | 2 (criteria 2, 4) | 54 / 60 |

Eight guards in all. Every guard sits in its own `guard-*.js` file and exits 0 now; every
other file exits 1 through reported `FAIL` lines, never through a crash. The freeze gate
prints "guards declared: 8" for each task because it counts the labels in this whole file.

All five issues are `deferred` (hidden from the ready queue) and chained B1, A, B2, C1, C2.
Spec lint: clean. `admitScope`: every allowed-files line admitted. The Beads issue is the
canonical spec; each carries constraints added from what the tests pin.

**How each suite was proven.** Each was written in fresh context against the code, run at
the fork point, then run against a throwaway reference implementation in a scratch copy
(all green), then against deliberate breakages of that implementation (all red): B1 11,
A 10, B2 12, C1 5 on each of two differently built references, C2 12.

**Changes to the approved "Done means" text** (marked in place above; all five approved by
Chad on 2026-11-30):
- B2 criterion 2 lost its guard label: it is red now.
- B2 criterion 3 tightened: the reason must name the model endpoint.
- B2 criterion 4 split in two; the guard half is criterion 5.
- C2 criterion 3 also requires the model name labelled as named in the run config.
- C2 criterion 4 gained a guard label and a literal comparison.

**Pinned names** (the "how", chosen in this session): `scripts/proxy-rules.js` exporting
`proxyRules({ scheme, host, port })`; `loadEndpointKey(repoRoot)`; the launch receives the
run's one credential in the existing `token` option; Claude Code's timeout variables are
`CLAUDE_STREAM_IDLE_TIMEOUT_MS` and `CLAUDE_BYTE_STREAM_IDLE_TIMEOUT_MS` (read from the
installed CLI, version 2.1.332); manifest row field `mode: "endpoint"`; PR sentence
"This work came through an alternate model endpoint."

**Not proven by any test — for the live trial:**
- None of the new tests has run on Linux. They ran on the Windows host only; the verifier
  runs them in the task container.
- The real proxy enforces the generated rules, and reports failures the way the stand-in
  models them (`X-Squid-Error` on a refused or failed forward).
- `main()` hands the endpoint key, not the token, all the way to the launch.
- Claude Code runs with every Anthropic address blocked, honours upper-case `HTTP_PROXY`
  for an `http` endpoint, and the pinned CLI in the base image knows the two timeout
  variables.
- `MSYS_NO_PATHCONV=1` on the mount-bearing docker call.

**Live trial, 2026-12-01 — passed.** After all five tasks merged (PRs 189–193), one small
task on the private fixture target ran end to end in endpoint mode against a locally hosted
model behind a key-protected bridge on the operator's network (an `http` endpoint at a
private-range address; the address and config stay in a git-ignored run config). Result:
`done`, verified on attempt 1, 80 s active, 8 diff lines; the review request was closed
unmerged so the fixture task stays available. What it settled, from the list above:

- The real proxy accepted the mounted generated rules, and the real egress check reported
  "the model endpoint answers, everything else blocked" from inside the task network.
- `main()` handed the endpoint key, not the token, down to the launch: the container held
  no Anthropic credential and had no other route, and the work arrived.
- Claude Code (the CLI baked into the fixture image) ran with every Anthropic address
  blocked and reached an `http` endpoint through the proxy.
- `MSYS_NO_PATHCONV=1` on the mount-bearing docker call held on the Windows host.
- The manifest row, the report and the review request carried the mode and the
  config-named model; the request body and the pushed diff carried no endpoint address.

What it did NOT settle:

- The two timeout variables and `read_timeout 60 minutes`: nothing was silent long enough.
- An `https` endpoint (the tunnel rule) and a self-signed certificate.
- A task of real size, and several tasks at once.
- That a server's own model id differs from the configured name: this bridge echoes back
  whatever name it is sent, so the container reported the configured name.

Found in review of the last task and filed as a bug: the review-request scrub matches the
endpoint's host NAME case-sensitively (a numeric address is unaffected), and it covers the
request body only — not files the agent commits, and not the model name, which can itself
be a path. Use a numeric address and a private target until that is planned and built.

**Decided by Chad, 2026-11-30:** the generated rules carry a fixed `read_timeout 60 minutes`
line, placed after `cache deny all`. The proxy's default drops a connection that is silent
for 15 minutes, while decision 1 gives Claude Code 30. B1's literal rule lists, its issue
text and DESIGN.md 4.8 were updated; the B1 gate was re-run red with 2 guards. That the
real proxy honours the line for both forwarded requests and tunnels joins the live-trial
list above.

**Decided by Chad, 2026-11-30:** one or two of the three `PIPELINE_ENDPOINT_*` variables set
is refused loudly. B1 gained criterion 6 and the test file `endpoint-partial.js` (28
checks: 4 pass and 24 fail at the fork point; green on the reference implementation; red
under three deliberate breakages of it). The refusal covers `up` only, so `down` can
always clean up a failed start.

No open questions remain.
