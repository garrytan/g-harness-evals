# Ideal Harness v2 Ablation on Claude Opus 5.5 and Gemini 4 Neon (ideal-harness-v2-2026-12)

Written 2026-12-11 before any counted trial; frozen when merged to `main`. Machine plan: [prereg-harbor.json](prereg-harbor.json). Pinned task split: [subsets.json](subsets.json) (`sha256:c439d64d8715363ebd933970d13647258f86b046798c6bad171a832ca8d2a1ba`).

**Question:** On 18 non-trivial Terminal-Bench 2.1 coding tasks where plain Pi 1.5.0 leaves headroom, do Ideal Harness v2's modular layers (stop-gate verification, project memory notes plus lean diff review, and compaction-only append-only context folding) raise task solve rate or lower cost per solved task on **Claude Opus 5.5** and **Gemini 4 Neon**?

## Eval loop

- Size: counted run
- Paid budget: $650 (all model calls routed through the metering proxy under a hard $650.00 paid API stop across four interleaved shards; ephemeral Ubicloud `standard-4` compute estimated separately at ~$6.88)
- Model judge: none (every Terminal-Bench 2.1 task grades deterministically by running its container pytest verifier)

## What the result changes

- **Ship `ideal-full` as the default Pi 1.5.0 stack for a model:** If `ideal-full` clears Holm-adjusted `p < 0.05` over `plain` on solve rate (or matches solve rate while lowering cost per solved task) and beats or matches the better single layer without degrading prompt-cache hits, we publish `ideal-full` as the recommended setup for that model.
- **Ship a single layer (`stop-gate` or `mem-review`) instead of the full stack:** If either `stop-gate` or `mem-review` clears Holm-adjusted `p < 0.05` over `plain` while `ideal-full` adds cost without lifting solve rate above the per-task better single layer, we recommend only the winning layer.
- **Keep `plain` Pi 1.5.0:** If no setup clears Holm-adjusted `p < 0.05` over `plain` (or cost per solved task rises without solve-rate gain), we report the null or loss plainly, keep `plain` as the default, and file concrete per-task failure traces for the harness layers.

## Stage 0

- Unforced activation: 100.0% (all 30 active pilot trials loaded and ran their enabled layers unforced: `stop-gate` ran 23 checks with 3 reminders and 0 observer errors across 20 of 20 stop-gate and full-stack trials, including 11 of 11 cross-family Opus 5.5 checks supervising Gemini 4 Neon; `lean_review` ran on 20 of 20 memory-review and full-stack trials; append-only `folding` preserved prefix turns on 10 of 10 full-stack trials with cache-hit deltas of -0.3 pp on Opus 5.5 and +0.6 pp on Gemini 4 Neon vs plain; `notes_updated` fired on 10 of 10 Opus trials and 0 of 10 single-session Neon trials, recorded as an unforced behavioral difference)
- Baseline pass rate: 70.0% (7 of 10 scored plain baseline trials passed across both models on the 5 strictly non-overlapping pilot tasks, 95% Wilson CI 39.7% to 89.2%, below the 75% ceiling; corroborated by prior v2 Stage-0 calibration at 25.0%, prior Stage-0 ablation at 25.0%, and historical plain Pi at 54.2% across the 18 counted tasks)
- Plain-arm false-positive marker rate: 0.0% (0 of 10 plain pilot trials had any `/opt/ideal-harness` files, loaded extensions, or exposure markers; clean-baseline and sandbox-hygiene preflights passed)
- Stage-0 spend: $13.66 (prior pinned-build Ideal Harness v2 Stage-0 calibration under the $25 ceiling, reconciled to $0.000000; detailed ledger notes stay in private records)
- Stage-0 receipt: stage0-receipt.json
- Stage-0 receipt sha256: 132d1dc188d8cf45857d3241ad76c3465128f3f86611d4f15d9204a8eb7bb8f4
- Keyless preflight and pilot transcript audit fix: `bun scripts/ideal-harness/selftest.ts` passed 13 of 13 planted-bug checks; 2-model live `api-preflight.ts` returned HTTP 200; an 8-setup keyless `--fake-upstream` Harbor smoke completed 8 of 8 trials on Ubicloud `standard-4` with 0 errors. Transcript audit of the 40-trial pilot caught `estimateMessageTokens()` in [scripts/ideal-harness/layers/folding.ts](../../../scripts/ideal-harness/layers/folding.ts) pricing base64 PNG reads at `base64.length / 4` (causing false 637% to 972% budget cues on `video-processing`); this PR lands the fixed constant-cost image estimator with regression tests before freeze.

## Pilot

| Arm | Arm budget | Pilot cap |
|---|---:|---:|
| opus-plain | $45 | $4.50 |
| opus-stop-gate | $55 | $5.50 |
| opus-mem-review | $55 | $5.50 |
| opus-ideal-full | $65 | $6.50 |
| neon-plain | $95 | $9.50 |
| neon-stop-gate | $110 | $11.00 |
| neon-mem-review | $110 | $11.00 |
| neon-ideal-full | $115 | $11.50 |

- Part under test ran: yes (40 of 40 scored pilot trials across all 8 setups on 5 strictly non-overlapping Terminal-Bench 2.1 pilot tasks at pinned Pi 1.5.0 and Harbor 0.24.0; 0 harness errors, 0 infrastructure errors, 0 model errors, 0 observer errors across 23 live stop-gate checks, 0 HTTP 402 lease refusals, 0 safety stops, 0 effort mismatches, and $0.000000 3-way ledger reconciliation diff; pilot treatment pass rates are withheld from this public plan)
- Tasks can be supplied: yes (all 52 public Terminal-Bench 2.1 tasks are pinned by tree digest in [scripts/frontier-harbor/pin.json](../../../scripts/frontier-harbor/pin.json) at upstream commit `d49e28f1e4dd` with `@sha256:` image digests; the 5 pilot and 18 counted tasks are disjoint in [subsets.json](subsets.json))

## Interim look

- Look at: 144 of 288 units (Half 1 stage `half`: Attempt 1 across all 18 counted tasks and all 8 setups, 18 trials per setup)
- Stop bounds: operational, exposure, cache-hit, safety, and budget gate only at Half 1 (no early superiority or futility stop so Half 2 remains unbiased). Before releasing Attempt 2, halt or fix first if any of the following triggers in any setup: proxy cap or infrastructure stops reach >= 15%; stop-gate observer error rate exceeds 10%; main-model prompt-cache hit on `ideal-full` drops more than 15 percentage points below `plain`; provider safety-block rate exceeds 20%; any clean-baseline contamination check fails; or re-projected total spend passes the $650 spend stop.

## Cost projection

- Spend stop: $650
- Pilot-priced projection: $281.78
- Projection receipt: plan-cost-receipt.json

All 8 setups (0 unpriced, 0 over lease) are priced by `scripts/plan-cost.ts` from the 40 scored pilot trials (5 per setup): $240.29 expected remaining model spend (upper 95% $363.91), $34.61 settled across the pilot shard ledgers, and $6.88 estimated VM allowance, totaling $281.78 expected ($368.22 under the $650 stop; upper 95% $405.40, also $244.60 under the stop). Four paired shards in [prereg-harbor.json](prereg-harbor.json) enforce hard leases summing to $650.00 ($95, $105, $225, $225) with zero reserve.

## Design, pins, and frozen analysis

- **Four Pi 1.5.0 setups across two frontier models:** Models are `anthropic:claude-opus-5-5` and `google:gemini-4-neon` at pinned `high` thinking effort, priced from [runner/pricing/prices-2026-12-10.json](../../../runner/pricing/prices-2026-12-10.json) on Harbor `0.24.0` and Pi `1.5.0`. The four setups are: `plain` (unmodified Pi 1.5.0, no extension files installed), `stop-gate` (clean-room `--stop-gate` at `high` effort, max 2 reminders; same-model Opus 5.5 for Opus, cross-family `anthropic:claude-opus-5-5` supervising Gemini 4 Neon metered in the same proxy slot), `mem-review` (`--memory-notes` plus `--lean-review`), and `ideal-full` (compaction-only append-only `--folding --folding-budget 120000` plus `--memory-notes`, `--lean-review`, and `--stop-gate`).
- **Task grid, container ceiling, and interleaved scheduling:** 18 counted tasks x 2 attempts x 8 setups = 288 counted trials (excluding the 2 deterministic dual-provider biosecurity refusal tasks `protein-assembly` and `dna-assembly` and keeping the 5 pilot tasks strictly disjoint). Every Harbor job applies `override_cpus: 2` and `override_memory_mb: 8192` (>= 3x RAM ceiling for 2048 MB tasks, preserving 8192 MB on larger tasks) and native Terminal-Bench 2.1 agent timeouts (>= 900 s, well above Gemini's 420 s floor). Four parallel `standard-4` shards (`concurrency: 2`, destroyed on exit) use `interleave_chunk: 6` so all four setups of each model run in balanced 6-task ABBA blocks within the same UTC window while keeping `opus-plain` and `opus-stop-gate` (the only two setups sharing an Anthropic tool and system-prompt prefix) separated by a full 6-task chunk (> 300 s cache TTL).
- **Frozen grading, partial diagnostics, safety separation, and primary statistics:** Primary outcomes use each task's deterministic pytest binary pass/fail verifier, paired with descriptive pytest `checks_passed/total` partial diagnostics from verifier output. Per model, the primary Holm-Bonferroni family (`alpha = 0.05`, paired task-clustered bootstrap, 10,000 draws, seed 7) tests four contrasts on solve rate and cost per solved task: `stop-gate - plain`, `mem-review - plain`, `ideal-full - plain`, and `ideal-full - better_single` (per-task maximum of `stop-gate` and `mem-review`). Any trial hitting Google `finishReason: SAFETY` or a provider refusal (`safety_stop` in [runner/proxy/stops.ts](../../../runner/proxy/stops.ts)) is counted separately per setup and reported under both primary deterministic denominators and safety-excluded sensitivity denominators.
