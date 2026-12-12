# GPT-6.3 Astra Public Coding Scoreboard Refresh (gpt-6.3-astra-scoreboard-2026-12)

Written 2026-12-11 before any counted trial; frozen when merged to `main`. Machine plan: [prereg-harbor.json](prereg-harbor.json). Analysis spec: [analysis-spec.json](analysis-spec.json).

**Question:** On the exact 52 public Terminal-Bench 2.1 development tasks from our [November frontier harness study](../2026-11-07-frontier-harness/report.md) and [Gemini 4 Neon scoreboard refresh](../2026-12-gemini-neon-scoreboard/report.md), how do Codex, Pi, Hermes Agent, OpenClaw, and QM compare when running OpenAI GPT-6.3 Astra (`openai:gpt-6.3-astra`) at pinned high reasoning effort?

## Eval loop

- Size: counted run
- Paid budget: $2000 (up to $1,880 across five counted harness leases and $100 unleased rerun reserve in [prereg-harbor.json](prereg-harbor.json), capping counted API spend at $1,980; combined with $11.51 settled across live API preflight, mechanical smoke, and pilot checks, total paid API spend stays at most $1,991.51 under the $2,000 hard stop; ephemeral Ubicloud `standard-4` compute estimated separately at ~$10.01)
- Model judge: none (every Terminal-Bench 2.1 task grades deterministically by running its container pytest verifier)

## What the result changes

- **Publish GPT-6.3 Astra on the main coding scoreboard:** Any harness finishing with complete accounting gets a verified row in `docs/scoreboard/entries/gpt-6.3-astra-scoreboard-2026-12.json`, `docs/scoreboard.md`, `docs/rankings.md` (ranked by cost per solved task with a pass-rate non-inferiority guard on rank 1), and the generated README summary scoreboard.
- **Pick the recommended harness for GPT-6.3 Astra:** If a third-party harness stays within 15 percentage points of OpenAI's Codex (Holm-adjusted paired non-inferiority across four pairs, `alpha = 0.05`) at a lower paired cost per solved task, we recommend it as the more economical way to run GPT-6.3 Astra on terminal coding tasks.
- **Flag safety-filter sensitivity and OOM infrastructure bounds:** If OpenAI safety stops (any `safety_stop` recorded by [runner/proxy/stops.ts](../../../runner/proxy/stops.ts) or `error:cyber_policy`, `content_filter`, and `refusal` markers in [scripts/frontier-harbor/refusals.ts](../../../scripts/frontier-harbor/refusals.ts)) exceed `safety_flag_share` (5% of recorded trials) in any harness, the scoreboard carries the stop rate beside pass rate and publishes a safety-excluded sensitivity check. Container OOM kills detected via `container-infra.json` and `qm-core-infra.json` classify as `infra_error` rather than agent failures.

## Stage 0

- Unforced activation: 100.0% (10 of 10 live trials ran native `openai:gpt-6.3-astra` tool loops with `reasoning_effort: high` on all 98 model calls, plus 2 shipped-default `gpt-5.6-luna` QM housekeeping calls)
- Baseline pass rate: 50.0% (5 of 10 scored trials passed across 2 non-trivial tasks: `configure-git-webserver` and `mteb-retrieve`, below the 75% ceiling, with every harness scoring 1 of 2)
- Plain-arm false-positive marker rate: 0.0% (0 of 10 trials showed any external skill, drive, or hosted web-tool contamination; clean-baseline and egress preflights passed, and QM ran with `CAP_NET_RAW` dropped and `origin: human`)
- Stage-0 spend: $3.09 ($3.089577 settled across both smoke ledgers, consisting of $3.089561 in trial usage reconciled to $0.000000 across `ledger.sqlite`, `proxy-usage.ndjson`, and `trials.jsonl`, plus $0.000016 in two proxy preflight pings; 85.4% prompt-cache read share; 0 harness, infrastructure, OOM, or safety-stop errors)
- Stage-0 receipt: stage0-receipt.json
- Stage-0 receipt sha256: 93a06b45ca3cfd6a9ca53291cd330932475e3454a52d8fdedc7ab480282703e6
- Pre-smoke verification: `bun scripts/eval-rigor/selftest.ts` passed; 1-call live `api-preflight.ts` returned HTTP 200 ($0.000280); keyless 5-harness fake-upstream smoke passed 5 of 5 on ephemeral Ubicloud `standard-4` VMs (zero canary leaks, zero web-tool calls, `CAP_NET_RAW` drop verified on QM).

## Pilot

| Arm | Arm budget | Pilot cap |
|---|---:|---:|
| astra-codex | $340 | $18.00 |
| astra-pi | $260 | $14.00 |
| astra-hermes | $460 | $24.00 |
| astra-openclaw | $480 | $26.00 |
| astra-qm | $340 | $18.00 |

- Part under test ran: yes (25 of 25 scored pilot trials across all five harnesses on 5 strictly disjoint Terminal-Bench 2.1 `kept_selection` tasks: `hf-model-inference`, `count-dataset-tokens`, `portfolio-optimization`, `polyglot-rust-c`, and `circuit-fibsqrt`; all 248 `gpt-6.3-astra` requests carried `reasoning_effort: high` alongside 5 shipped-default `gpt-5.6-luna` QM housekeeping calls; 85.9% prompt-cache read share; 0 harness, infrastructure, OOM, timeout, cap-stop, or safety-stop errors; $8.425107 trial spend reconciled to $0.000000 across ledger, proxy log, and `trials.jsonl`, plus $0.000008 preflight ping = $8.425115 total, inside every row's cap and the $100 pilot limit; pilot pass outcomes stay withheld from this public plan; manual audit of 10 full transcripts confirmed clean execution across all five harnesses and flagged two real harness behaviors documented below)
- Tasks can be supplied: yes (all 52 public Terminal-Bench 2.1 tasks are pinned by tree digest `76b4a01e975d` in [scripts/frontier-harbor/pin.json](../../../scripts/frontier-harbor/pin.json) at upstream commit `d49e28f1e4dd` with `@sha256:` image digests; the 5 pilot tasks draw exclusively from `kept_selection` digest `47c98e487839`, strictly disjoint from the 52 counted tasks)

## Interim look

- Look at: 390 of 780 units (Half 1 `stage: "half"`: all 3 attempts across the first 26 tasks in deterministic shuffled order `harn50-frontier-2026-11-07`, 78 trials per harness)
- Stop bounds: operational, reliability, safety, cache-hit, and budget gate only at Half 1 (no early superiority or futility stop so Half 2 stays unbiased). Pause and investigate before launching Half 2 (tasks 26 to 52, 78 trials per harness) if any harness exhibits: infrastructure or proxy cap stops >= 15% of recorded trials; container OOM kill rate >= 10%; prompt-cache read share dropping below 50%; provider safety-stop rate exceeding 20%; any clean-baseline or egress-blocklist failure; or re-projected total spend exceeding the $2,000 hard stop.

## Cost projection

- Spend stop: $2000
- Pilot-priced projection: $284.39
- Projection receipt: plan-cost-receipt.json

All five harnesses (5 of 5 scored disjoint pilot trials each, 0 unpriced, 0 over lease) are priced by `scripts/plan-cost.ts`: $262.86 expected remaining model spend (upper 95% $335.37), $11.51 settled across the preflight, smoke, and pilot ledgers, and $10.01 estimated Ubicloud compute, totaling $284.39 expected ($1,715.61 under the $2,000 stop; upper 95% $356.90). Because the 5 disjoint `kept_selection` pilot tasks are simpler than the full 52-task suite, shard leases ($340 Codex, $260 Pi, $460 Hermes, $480 OpenClaw, $340 QM; sum $1,880 plus $100 `reserve_usd` = $1,980 `cap_usd`) are sized with 1.33x to 1.63x headroom over the four measured 3-attempt `gpt-6-astra` rows in the November frontier shootout (`docs/benchmarks/2026-11-16-frontier-shootout/results/analysis/analysis.json`: $1,072.58 total across Codex $221.95, Pi $159.79, Hermes $331.33, and OpenClaw $359.51), with QM (which had no `gpt-6-astra` row in that run) budgeted at Codex parity ($340), while every shard lease sits well above the $60.16 concurrency-2 reservation floor.

## Design, pins, and frozen analysis

- **Model and pricing:** `openai:gpt-6.3-astra` over the metering proxy's direct OpenAI Responses API route (`api.openai.com/v1`), priced from [runner/pricing/prices-2026-12-11.json](../../../runner/pricing/prices-2026-12-11.json) ($8/M input, $40/M output including reasoning tokens, $0.40/M cached input, $10/M 30m cache write up to 272,000 input tokens; $16/$60/$0.80/$20 above 272,000). Context window is 1,050,000 tokens (Codex `0.165.0` clamps to 872,000), max output is 128,000 tokens, and hosted web tools stay disabled and refused.
- **Pinned harnesses and transparent disclosures:** Harbor `0.24.0` running all five native-OpenAI harnesses plain (zero gstack or gbrain installed): Codex `0.165.0` (`@openai/codex@0.165.0`, `model_reasoning_effort: high`), Pi `1.5.0` (`@earendil-works/pi-coding-agent@1.5.0`, `--thinking high`), Hermes Agent `v0.23.1` (commit `3b4215785882`, `reasoning_effort: high`), OpenClaw `2026.10.6` (`thinkingDefault: high`, `api: openai-responses`), and QM `main@85740a70` (`yc-software/qm` commit `85740a70a6be4fa58c9e5e4003ea23dfcb7c7c21`, committed `2026-12-11T21:11:06Z`, native `gpt-6.3-astra` registry entry, `CAP_NET_RAW` dropped on task containers, `origin: {kind: "human", messageTs}` on turns, shipped-default `gpt-5.6-luna` housekeeping metered, clean teardown per PR #67). Two pilot observations are disclosed up front: (1) neither Codex `0.165.0` nor newer `0.177.1`/`0.178.0-alpha.3` lists `gpt-6.3-astra` in its embedded `models.json`, so Codex `0.165.0` keeps exact scoreboard pin parity, sends `model: gpt-6.3-astra` and `reasoning.effort: high` cleanly, and falls back from native `apply_patch` to shell/python editing when unlisted; (2) OpenClaw reaps its own managed background child processes on process exit, which is a genuine harness behavior preserved as shipped.
- **Grid, grading, and #67 alignment:** 5 harnesses x 52 tasks x 3 attempts = 780 counted trials ordered by `harn50-frontier-2026-11-07`, run on five parallel `standard-4` Ubicloud VMs (`concurrency: 2`, one harness per shard, Half 1 via `--stage half` then Half 2 via `--done`, VMs destroyed on exit). [scripts/frontier-harbor/to-trials.ts](../../../scripts/frontier-harbor/to-trials.ts) grades strictly from each container's deterministic pytest verifier, maps `container-infra.json` / `qm-core-infra.json` `oom_killed: true` symmetrically to `termination: "infra_error"` (matching PR #67 to prevent survivor bias), classifies confirmed provider safety refusals symmetrically across harnesses independent of housekeeping calls, and populates `infra`, `reward_channels`, and 4-axis `eval_axes` (`outcome`, `process`, `style_hygiene`, `efficiency`, populated on graded trials and omitted on ungraded trials; 3-attempt reliability `pass@3`/`pass^3` comes from `analyze.ts` and safety-stop counts from `refusals.ts`).
- **Frozen statistics and scoreboard entry plan:** Primary family compares Pi, Hermes Agent, OpenClaw, and QM against home harness Codex via [scripts/frontier-harbor/analyze.ts](../../../scripts/frontier-harbor/analyze.ts) (paired task-clustered bootstrap, seed 7, 10,000 draws, Holm-adjusted `alpha = 0.05` across 4 pairs, 15-point non-inferiority margin), which computes `pass@1` (mean pass rate), `pass@3`, `pass^3` (at `k = 3`), and paired cost per solved task while excluding `infra_error` (including `container_oom`) pairwise and flagging any unstarted shard as `incomplete` without backfill. Alongside `analyze.ts` output, the results report publishes three frozen secondary tables computed directly from `trials.jsonl`: (1) `pass@2` and `pass^2` using the unbiased `passAtK(n, c, 2)` and `passHatK(n, c, 2)` estimators from [scripts/matrix-analysis.ts](../../../scripts/matrix-analysis.ts) over all 2-attempt pairs on tasks with at least 2 scored attempts; (2) a worst-case pass-rate lower bound per harness counting every `cap_stop`, unstarted, or `container_oom` trial as 0 across all 156 planned trials per harness; and (3) safety-stop sensitivity splits from [scripts/frontier-harbor/refusals.ts](../../../scripts/frontier-harbor/refusals.ts). Descriptive cross-model context pairs the same 52 tasks against published Gemini 4 Neon, Claude Opus 5.5, GPT-6 Astra, and GPT-6.1 Sol rows. After results merge, we add `docs/scoreboard/entries/gpt-6.3-astra-scoreboard-2026-12.json`, publish the raw archive release, add a `scripts/verify/runs/` recipe, and rebuild `docs/scoreboard.md`, `docs/rankings.md`, `README.md`, and `docs/site/`.
