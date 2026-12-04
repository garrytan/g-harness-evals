# Context folding against OpenClaw's own compaction, with a squeezed 64K context

frozen: at the merge commit of this file to main (run id context-folding-2026-12). Nothing is counted before then. Written by the eval's authoring agent; plan approved by Garry on 2026-11-30 ("Do it"), the 64K-only design and its size on 2026-12-01 (the eval lead's reply "d1p: do it"), and the context API on Sol only on 2026-12-01 (the eval lead's reply "d1q: D1", with this fallback named in advance).

**In one line:** when a coding agent's context fills up, OpenClaw today squashes old history into a summary. We test two other ways on 80 real GitHub issues in OpenClaw, with each request capped at 64,000 input tokens: folding old tool output into short labelled notes the agent can reopen, and handing the model a compaction tool with a warning at 85% full.

**What the pilots already showed (uncounted, 6 tasks each):**
- Folding fires on its own in half the trials at 64K (6 of 12), and every fold reached the model. With its fallback fixed it caused no budget breach.
- GPT-6.2 Sol uses the compaction tool when warned: the warning reached it in 5 of 6 trials and it called the tool in all 5. Opus 5.5 never saw the warning in 24 trials, so its compaction tool is not tested here (see Arms).
- 32K is too small for Opus 5.5 in OpenClaw: its first request is about 24,000 tokens, and 200 of 220 plain requests went over 32K. So the run uses 64K only.

Terms used below. An **arm** is one way of handling a full context. A **cell** is one arm on one model. A **budget breach** is an agent request whose input passes 64,000 tokens. The **smallest detectable difference** is the gap the run can tell apart from zero 80% of the time.

## Eval loop

- Size: counted run
- Paid budget: $1,850 (model calls through the metering proxy: the counted run's $1,700 of shard limits, plus $143.89 already spent on the pilots; VMs about $50 on top)
- Model judge: none (hidden tests grade every trial)

## What the result changes

The ship target is gbrain's OpenClaw context engine (src/openclaw-context-engine.ts, owned by the gbrain team). Nothing ships from harness-evals.

- if folding beats plain compaction, pooled over both models: pass rate up 5 points or more with the 95% lower bound above 0, or spend per trial down 20% or more (ratio upper bound below 1) with the pass rate's lower bound above -5 points: gbrain's context engine ships folding with unfold(id), with this run as the evidence.
- if neither bar is met and folding is not worse: OpenClaw's own compaction stays the default in gbrain's engine, and folding gets one "Why null?" pass (R48) and a KEEP / FIX-METHOD / CUT-CANDIDATE verdict.
- if folding is measurably worse (the pass rate's 95% upper bound below -5 points): folding is not shipped, and a shelved-attempt write-up records it (R120).
- if Sol calls the compaction tool in more than 20% of its api trials that crossed 85% of the budget or showed the note, and the API meets the same bar against plain on Sol: gbrain's engine turns the context API on for OpenAI models.
- if Sol's call rate is 20% or below, or the API misses the bar: the API stays off for OpenAI models.
- Opus 5.5's context API is not tested here: the decision for Anthropic models stays "off", and the gbrain team gets the host finding that blocks it (Arms).
- if OpenClaw's own compaction breaks at 64K (harness errors, budget breaches or failed compactions in the plain cells): an upstream OpenClaw bug report with a repro.

## Arms

All arms run OpenClaw 2026.11.12 (the newest release when the pilots ran, pinned in scripts/frontier-harbor/pin.json), with no gstack and no gbrain. The plugins are eval-only and live in scripts/frontier-harbor/context-arms/.

- **plain (baseline, R44):** OpenClaw's default context engine and its own compaction.
- **fold:** the he-fold plugin owns compaction. When OpenClaw asks it to compact, it folds the oldest finished tool results into short digests with ids (the tool's name, an error flag, the output's size in characters and lines, and its first and last lines) until the messages fit half the room left, and keeps the last 2 tool-calling steps whole. A direct-only unfold(id) tool returns an original, capped at 12,000 characters. When a fold cannot fit the room, OpenClaw's own compaction runs instead. No extra model calls.
- **api (Sol only):** the he-ctxapi plugin owns compaction. Once a request passes 85% of the budget, every tool result gets a one-line note saying how full the context is. A direct-only tool, context_compact(summary, keep_recent), clears all but the keep_recent newest tool outputs (default 3) and puts the model's own summary in their place. If the model never calls it, OpenClaw's own compaction runs at the limit, as in plain.
- **Why the api arm has no Opus cell.** OpenClaw 2026.11.12 calls the context engine mid-turn with only the history before the current user turn. On the Anthropic path it also passes no token budget (inferred from the logs, not proven in OpenClaw's code). A coding task is one long user turn, so the plugin never sees how full the context is. Across 24 Opus pilot trials the note never reached the model, including 6 after a fix that estimates fullness from the messages it is given (pilot/README.md). We report Opus's context API as not tested on this OpenClaw build. The gbrain team gets the finding and a fix route: measure fullness from the ingest or afterTurn message stream, which does see every new message.

## Pins

- OpenClaw 2026.11.12 (d8f98b6), installed by scripts/frontier-harbor/agents.py and checked against harness_versions in prereg-harbor.json.
- Tasks: docs/benchmarks/2026-11-30-context-folding/subsets.json (subset d1) of the SWE-rebench July 2026 source pin (scripts/frontier-harbor/pin-swe-rebench-07-2026.json).
- The counted run's code is this file's merge commit. Every shard runs from a clean worktree at that commit.

## Tasks and scoring

- Tasks: the 80 SWE-rebench July 2026 issues with the largest mean input tokens per request in frontier-shootout-2026-11's Opus cell (s15), built by scripts/frontier-harbor/d1-tasks.ts. They are public, fresh tasks, not a sealed set.
- Score: a trial passes when the issue's hidden tests pass. A budget breach (an agent request over 64,000 input tokens, from the metering proxy's log, scripts/frontier-harbor/context-audit.ts) is a fail whatever the tests say, and is reported on its own line. A harness error is a fail. Model, infra and exam-fault errors are left out pairwise and counted.
- Each request's output is capped at 16,000 tokens, so OpenClaw's window is set to 80,000.
- Analysis: scripts/frontier-harbor/d1-analyze.ts, frozen and tested keyless in tests/frontier-harbor-d1-analyze.test.ts. Trials pair by task and attempt with the plain trial of the same model. A task is the cluster, and intervals are a task-clustered bootstrap (seed and draws in analysis-spec.json).

## Comparison

- Primary: fold minus plain pass rate, pooled over Opus 5.5 and Sol with each model weighing the same, even when exclusions leave one model fewer tasks (no pooled line while a model has no pairs). Smallest detectable difference 4.1 points (mdd.json, from s15's rerun flips on these 80 tasks: Opus 5.5 in Pi with a full window). It assumes the squeezed 64K cells flip between reruns as often as that source did; if they flip more, the real figure is larger, and the analysis reports the observed one beside it.
- Secondary: fold over plain spend per trial and cost per solved task; fold minus plain per model; api minus plain on Sol (smallest detectable difference 8.2 points) with its spend ratio; Sol's call rate with a Wilson 95% interval, over api trials that crossed 85% or showed a note, and over all api trials.
- Reported beside them: budget breaches, unknown breach status, harness errors and failed compactions per cell, and the largest non-agent-loop request per arm. An unknown breach status counts as no breach, so while more than 10% of any primary cell's trials have one, the analysis gives no decision and names the cells.

## Models

- Claude Opus 5.5 and GPT-6.2 Sol, at the frontier rig's settings (scripts/frontier-harbor/frontier_settings.py).
- Gemini 4 Neon is not in this run. It is a named follow-up: one fold and one plain cell at 64K, if folding ships or if the result on Opus and Sol is close.
- Claude Code (Opus) and Codex (Sol) have no context-engine slot, so they ran the plain arm in the pilot as descriptive rows only. They are not in the counted run. Codex's output cap is 128,000 tokens, not 16,000, so its row was not like-for-like; 4 of its 6 re-pilot trials ended in model errors, not investigated. QM has no plugin slot and was not runnable.

## Size

- 1,440 counted trials: 80 tasks x 4 attempts in each of the 4 fold and plain cells (1,280), and 80 tasks x 2 attempts in Sol's api cell (160).
- Cells, shards and limits are in prereg-harbor.json; the analysis spec, with its unit order, is analysis-spec.json.

## Pilot

- share: at most a tenth of each arm's budget. An arm's budget is its shard limit in prereg-harbor.json.

| Arm | Arm budget | Pilot cap | Pilot spent |
|---|---|---|---|
| oc-opus-plain-64k | $490.00 | $49.00 | $26.73 |
| oc-opus-fold-64k | $760.00 | $76.00 | $31.72 |
| oc-sol-plain-64k | $190.00 | $19.00 | $3.75 |
| oc-sol-fold-64k | $170.00 | $17.00 | $7.93 |
| oc-sol-api-64k | $90.00 | $9.00 | $7.46 |

Pilot spent counts every uncounted trial of that model and arm at 32K and 64K. Arms left out also ran in the pilots: Opus api ($37.02), Claude Code plain ($26.94) and Codex plain ($2.34). All pilots together spent $143.89.

- Part under test ran: per arm, on its own trials (context-audit.ts --pilot-check). Fold: folds fired and their digests reached the model in 6 of 12 trials at 64K, every unfold resolved, and the fallback to OpenClaw's compaction fired when a fold could not fit. API on Sol: the note reached the model in 5 of 6 trials and Sol called context_compact in all 5. Plain: OpenClaw's compaction ran and the trial carried on after it.
- Tasks can be supplied: every pilot task built and ran in the SWE-rebench container with no setup or infra error in the 64K re-pilot's OpenClaw cells.
- Budget held: 0 breaches in the OpenClaw cells of the 64K re-pilot (the one breach was in the Codex descriptive row).
- An arm that fails is fixed or left out, and reported as left out. Left out: Opus api (Arms) and 32K (Opus breaches; pilot/README.md).
- Pilot plan files: pilot/, pilot-2/ and pilot-3/. Results: pilot/README.md. Receipt: pilot.json.

## Stage 0

Read from uncounted 64K trials already run, so it cost nothing new. Receipt: stage0.json, with trial ids.

- Unforced activation: 50% (fold folded and its digests reached the model in 6 of 12 trials: 3 of 6 on Opus, 3 of 6 on Sol; nothing told the model to fold)
- Baseline pass rate: 45% (plain at 64K: 5 of 11 scored trials; Opus 2 of 5, Sol 3 of 6)
- Plain-arm false-positive marker rate: 0% (0 of 18 plain trials at 64K carried a fold digest or a context note)
- Stage-0 spend: $22.60 (the 6 Opus fold, 6 Sol fold and 6 Sol plain re-pilot trials, and the 6 Opus plain first-pilot trials at 64K)
- Stage-0 receipt: docs/benchmarks/2026-11-30-context-folding/stage0.json
- The api arm's call rate is reported, not gated (the eval lead's ruling on R139, 2026-11-30): Sol 5 of 6 at 64K; Opus 0 of 18 at 64K. For Opus the arm measures whether the note can reach the model at all, and it did not.

## Cost

- paid: $1,850 (above)
- expected: about $1,350 for the counted run at the pilot means (plan-cost-receipt.json), so about $1,500 paid in all.
- all-in: about $1,650 expected with VMs and the authoring agent's own model use; the shard limits allow up to about $2,050.
- ledger: spend-internal.md.

## Cost projection

- Spend stop: $1,700
- Pilot-priced projection: $1,477.98
- Projection receipt: docs/benchmarks/2026-11-30-context-folding/plan-cost-receipt.json
- Inputs: scripts/plan-cost.ts over the first pilot's plain shard and the three 64K re-pilot shards; remaining cells $1,352.49 (upper 95% bound $2,542.94), VM about $34 more, own model use $74.16 so far. The counted shards stop at their limits, so the upper bound cannot be spent. Every cell's upper bound is above its shard limit, so at the half-way look each shard's cost is re-projected from its recorded trials, and limit moves from shards projected under theirs to shards projected over, inside the $1,700 stop. A shard that still hits its limit leaves trials missing, and the run then gives no decision (Stop rules).

## Interim look

- Look at: 160 of 320 units (attempts 1 and 2 of every task), in the 4 fold and plain cells.
- at: the end of stage "half" in prereg-harbor.json: attempts 1 and 2 of every fold and plain cell, and attempt 1 of Sol's api cell (720 trials). The second stage (the other 720 trials) is launched only after the look says continue.
- looks: 1.
- Stop bounds: stop for harm when the pooled fold minus plain pass rate has a 95% upper bound below -5 points. No stop for benefit.
- The look reports only stop or continue (d1-analyze.ts --interim). It refuses while any look unit has no record (a trial the shard limit stopped counts as none), and while more than 10% of a fold or plain cell's look trials have an unknown breach status.
- If it stops for harm, the run ends there: folding is not shipped, and the half's figures are reported as they stand.

## Stop rules

- A shard stops at its limit in prereg-harbor.json. The run stops at $1,700 counted.
- A run that ends with planned trials missing gives no decision (d1-analyze.ts reports "the matrix is partial" and lists them). A trial the shard limit stopped counts as missing, so a run cut short by spend gives no decision.
- A model's api decision is withheld while any of its api trials sent the plugin's placeholder text to a provider. Two records of the same cell, task and attempt are refused.

## Sharding

- One cell per shard, 5 shards on standard-16 Ubicloud VMs, 4 trials at a time.
- Every shard runs the keyless install check first (fake upstream, no spend) and a zero-data-retention gate from an install check at the same pin.json, frontier_settings.py and agents.py as the shard's commit. A canary shard goes first and must pull back at least one scored trial before the others start.
- Machine restarts and the commit each shard loaded are recorded as deviations in the results.

## Design fixed after the plan review

- 64K only. The approved plan had 32K and 64K. At 32K, OpenClaw's compaction keeps Opus prompts near 36K by its own estimate, so 200 of 220 Opus plain requests breached.
- Attempts: 4 in each fold and plain cell, 2 in the api cell (approved with the 64K design).
- The api arm runs on Sol only (above).
- The fold plugin's fallback and the api plugin's reading of fullness were fixed after the first pilot and re-piloted (pilot/README.md).

## Held-out exposure

None. The tasks are public SWE-rebench tasks, and no sealed set is opened.

## Amendment 1 (2026-12-02): pre-data fixes

Committed on the results branch before any counted trial. No counted data existed. Each item closes a review note recorded on the preregistration's pull request.

- **Analysis.** d1-analyze.ts refuses a record outside the planned tasks and attempts. The pooled interval redraws each model's tasks inside every draw. The half-way look refuses, instead of saying continue, when the pooled line has no interval. The tight-budget compaction line is withheld with the other decisions while the matrix is partial.
- **Audit.** context-audit.ts reads agent files only when they are regular files, never through a link. It counts OpenClaw compaction only from openclaw.txt's own log lines and its JSON result. The proxy stamps each usage line with the seq of the captured body (capture_seq), and the audit pairs on it. A Stage-0 line that is reported, not gated, never fails. Re-auditing the three pilots changed one count: 3 trials now log 1 failed compaction instead of 2, because a line outside openclaw.txt no longer counts. No breach or pairing changed.
- **Plugins.** he-fold keeps its folded outputs in a folder per process. he-ctxapi logs noop when a context_compact call clears nothing.
- **Receipts.** harness_settings.json records the OpenClaw release the job ran (2026.11.12), the plugin that owns compaction on fold and api cells, and on Codex the output cap the proxy enforces.
- **Limit moves after the look.** The second half launches with vm-run.sh --move-limits and every shard's first-half trials.jsonl. plan.ts then projects each shard from its spend per recorded trial. It moves limit from shards projected under their lease to shards projected over, in proportion, up to the smaller total, rounded down to the cent. The limits still sum to no more than $1,700.
- **Exact keyless check.** install-check-prereg.json now runs the counted configuration: OpenClaw 2026.11.12 with each arm's context block, on Opus 5.5 and GPT-6.2 Sol. The zero-data-retention gate takes, for a cell with a context block, only an install check trial of the same model, release and arm.
- **Known, not changed.** pin.json's npm integrity hash is informational; the run checks the installed version string. The agent can read the fold folder directly, so unfold counts are a floor. A trial refused by the plugin launch check is excluded from pairs and listed in its cell's excluded counts.
## Amendment 2 (2026-12-04): post-data top-up of the trials the shard limits stopped

Committed after every counted trial had run, so this is a post-data deviation, and the results report the run both ways.

- **What happened.** The limit move at the half-way look gave each shard a second-half limit about equal to its first-half spend, with no room for variation. Two shards hit their limits: 12 trials of oc-opus-fold-64k and 4 of oc-sol-api-64k were refused by the lease (cap_stop). Under the stop rules above they count as missing, so the run as preregistered gives no decision.
- **The top-up.** Those 16 trials, and only those, run once more as the stage rerun1 (vm-run.sh --rerun), with the same tasks, attempts, OpenClaw release, plugins, model settings and VM size. merge-stages.ts puts each rerun record in place of its refused record. No other trial runs again.
- **Commits.** The oc-opus-fold-64k rerun runs at the counted run's commit, which already allows it: a rerun stage is checked against the shard's preregistered limit ($760), not the moved one. The oc-sol-api-64k rerun needs this commit: its preregistered limit ($90) leaves less than the headroom floor plan.ts requires for 4 trials at once, so this amendment raises it to $110 and the run's cap from $1,700 to $1,720. Nothing else in prereg-harbor.json changes, and no runner, plugin or settings file changes.
- **Reporting.** The results give the decisions as preregistered (no decision, the matrix is partial, with worst-case bounds that score the missing trials as all fails and as all passes) and again with the top-up, labelled as a post-data deviation.
