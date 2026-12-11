# Ideal Harness v2 Ablation on Claude Opus 5.5 and Gemini 4 Neon (ideal-harness-v2-2026-12)

Written 2026-12-11 before any counted trial; frozen when merged to `main`. Machine plan: [prereg-harbor.json](prereg-harbor.json). Pinned task split: [subsets.json](subsets.json) (`sha256:3d23866141d6c9ad11ac6764049a716c6d1ba7151b1d8cbd4163e3d3f834ecda`).

**Question:** On 18 non-trivial Terminal-Bench 2.1 coding tasks where plain Pi 1.5.0 leaves headroom, do Ideal Harness v2's modular layers (stop-gate verification, project memory notes plus lean diff review, and compaction-only append-only context folding) raise task solve rate or lower cost per solved task on **Claude Opus 5.5** and **Gemini 4 Neon**?

## Eval loop

- Size: counted run
- Paid budget: $650 (all model calls routed through the metering proxy under a $650.00 all-in paid API stop: $34.61 already settled in the R111 pilot plus $615.00 in hard counted shard leases and $35.00 unleased reserve in [prereg-harbor.json](prereg-harbor.json), capping pilot plus counted paid API spend at $649.61; ephemeral Ubicloud `standard-4` compute estimated separately at ~$13.76)
- Model judge: none (every Terminal-Bench 2.1 task grades deterministically by running its container pytest verifier)

## What the result changes

- **Ship `ideal-full` as the default Pi 1.5.0 stack for a model:** If `ideal-full` either clears Holm-adjusted `p < 0.05` over `plain` on solve rate OR achieves non-inferior solve rate (within `-3 pp` of `plain`) with at least 15% lower cost per solved task (clearing Holm-adjusted `p < 0.05` on cost per solved task), and beats or matches the model's `better_single` setup without degrading prompt-cache hits, we publish `ideal-full` as the recommended setup for that model.
- **Ship a single layer (`stop-gate` or `mem-review`) instead of the full stack:** If either `stop-gate` or `mem-review` clears that same solve-rate or cost-per-solve criterion over `plain` while `ideal-full` fails to beat `better_single` (or adds cost without lifting solve rate above `better_single`), we recommend only the winning single layer.
- **Keep `plain` Pi 1.5.0:** If no setup clears Holm-adjusted `p < 0.05` on solve rate over `plain` and none achieves non-inferior solve rate (within `-3 pp` of `plain`) at least 15% lower cost per solved task with Holm-adjusted `p < 0.05`, we report the null or loss plainly, keep `plain` as the default, and file concrete per-task failure traces for the harness layers.

## Stage 0

- Unforced activation: 100.0% (from the single pinned Ideal Harness v2 Stage-0 calibration run: 8 of 8 active Terminal-Bench 2.1 stop-gate trials ran `--stop-gate` with 0 observer errors and 2 real unforced reminders, and 4 of 4 append-only folding probes ran with 76.1% to 78.5% prompt-cache hit at `--folding-budget 120000`, -0.7 pp vs plain on Neon)
- Baseline pass rate: 25.0% (1 of 4 scored Gemini 4 Neon plain Pi trials passed in Probe B of the Stage-0 calibration run, 95% Wilson CI 4.6% to 69.9%, or 1 of 3 = 33.3% excluding 1 Google safety stop, well below the 75% ceiling)
- Plain-arm false-positive marker rate: 0.0% (0 of 8 plain Stage-0 calibration trials had any active layer markers)
- Stage-0 spend: $13.66 (single pinned Ideal Harness v2 Stage-0 calibration run under the $25 ceiling, $13.657071 exact reconciled to $0.000000 across Probes A-D; detailed ledger notes stay in private records)
- Stage-0 receipt: stage0-receipt.json
- Stage-0 receipt sha256: 61cd8ca95a33c8b8bf324be78ae22193482b9bfec02be8e4970babae3fec9faa
- Stage-0 overlap disclosure: Stage-0 calibration probes touched 2 tasks later included in the 18-task counted set (`pytorch-model-cli` and `filter-js-from-html`) with zero prompt or threshold tuning on them; all 5 R111 pilot tasks are strictly disjoint from the 18 counted tasks.
- Keyless preflight and pilot transcript audit fix: `bun scripts/ideal-harness/selftest.ts` passed 13 of 13 planted-bug checks; 2-model live `api-preflight.ts` returned HTTP 200; an 8-setup keyless `--fake-upstream` Harbor smoke completed 8 of 8 trials on Ubicloud `standard-4` with 0 errors. Transcript audit of the separate 40-trial R111 pilot caught `estimateMessageTokens()` in [scripts/ideal-harness/layers/folding.ts](../../../scripts/ideal-harness/layers/folding.ts) pricing base64 PNG reads at `base64.length / 4` (causing false 637% to 972% budget cues on `video-processing`); this PR lands the constant-cost image estimator with regression tests before freeze.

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

- Part under test ran: yes (40 of 40 scored R111 pilot trials across all 8 setups on 5 strictly non-overlapping Terminal-Bench 2.1 pilot tasks at pinned Pi 1.5.0 and Harbor 0.24.0; plain baseline 7 of 10 = 70.0% < 75% ceiling, plain-arm FP 0 of 10 = 0.0%, `stop-gate` 20 of 20 checked with 23 calls, 3 reminders, and 0 observer errors, `lean_review` 20 of 20 ran, `folding` 10 of 10 preserved prefix turns with cache-hit deltas of -0.3 pp on Opus 5.5 and +0.6 pp on Neon vs plain, `notes_updated` 10 of 10 on Opus vs 0 of 10 on single-session Neon; 0 harness/infra/model/402/safety/effort errors; $34.610233 reconciled to $0.000000 across 7 pilot shards; pilot treatment pass rates are withheld from this public plan)
- Tasks can be supplied: yes (all 52 public Terminal-Bench 2.1 tasks are pinned by tree digest in [scripts/frontier-harbor/pin.json](../../../scripts/frontier-harbor/pin.json) at upstream commit `d49e28f1e4dd` with `@sha256:` image digests; the 5 pilot and 18 counted tasks are disjoint and pinned to their exact prior trial sources in [subsets.json](subsets.json) (16 of 21 `<2/2` plain-Pi headroom tasks plus the 2 lowest pooled non-kept pass-rate tasks across both pinned files: `install-windows-3.11` at 14/24 = 58.3% [10/16 frontier-harness, 4/8 gemini-neon] and `mailman` at 15/24 = 62.5% [11/16 = 68.75% frontier-harness, 4/8 gemini-neon]))

## Interim look

- Look at: 144 of 288 units (Half 1 stage `half`: Attempt 1 across all 18 counted tasks and all 8 setups, 18 trials per setup)
- Stop bounds: operational, exposure, cache-hit, safety, and budget gate only at Half 1 (no early superiority or futility stop so Half 2 remains unbiased). Before releasing Attempt 2, halt or fix first if any of the following triggers in any setup: proxy cap or infrastructure stops reach >= 15%; stop-gate observer error rate exceeds 10%; main-model prompt-cache hit on `ideal-full` (excluding `decide_stop_gate` observer calls identified in captured proxy request bodies) drops more than 15 percentage points below `plain`; provider safety-block rate exceeds 20%; any clean-baseline contamination check fails (including any `anthropic:claude-opus-5-5` call on a Neon slot lacking the `decide_stop_gate` tool schema); or re-projected total spend passes the $650 spend stop.

## Cost projection

- Spend stop: $650
- Pilot-priced projection: $288.67
- Projection receipt: plan-cost-receipt.json

All 8 setups (0 unpriced, 0 over lease) are priced by `scripts/plan-cost.ts` from the 40 scored R111 pilot trials (5 per setup): $240.29 expected remaining model spend (upper 95% $363.91), $34.61 settled across the pilot shard ledgers, and $13.76 estimated VM allowance, totaling $288.67 expected ($361.33 under the $650 stop; upper 95% $412.28, also $237.72 under the stop). Three shards in [prereg-harbor.json](prereg-harbor.json) enforce hard counted leases summing to $615.00 ($175, $220, $220) with $35.00 held unleased in `reserve_usd` to cover the $34.61 already settled in the pilot, keeping combined pilot plus counted paid API spend strictly <= $650.00 ($649.61 worst case).

## Design, pins, and frozen analysis

- **Four Pi 1.5.0 setups across two frontier models:** Models are `anthropic:claude-opus-5-5` and `google:gemini-4-neon` at pinned `high` thinking effort, priced from [runner/pricing/prices-2026-12-10.json](../../../runner/pricing/prices-2026-12-10.json) on Harbor `0.24.0` and Pi `1.5.0`. The four setups are: `plain` (unmodified Pi 1.5.0, no extension files installed), `stop-gate` (clean-room `--stop-gate` at `high` effort, max 2 reminders; same-model Opus 5.5 for Opus, cross-family `anthropic:claude-opus-5-5` supervising Gemini 4 Neon metered in the same proxy slot), `mem-review` (`--memory-notes` plus `--lean-review`), and `ideal-full` (compaction-only append-only `--folding --folding-budget 120000` plus `--memory-notes`, `--lean-review`, and `--stop-gate`).
- **Task grid, container ceiling, and mechanically enforced cache separation:** 18 counted tasks x 2 attempts x 8 setups = 288 counted trials (excluding `protein-assembly` and `dna-assembly` and keeping the 5 pilot tasks disjoint). Every Harbor job runs at `concurrency: 1` (sequential trials per shard) with `override_cpus: 2` and `override_memory_mb: 8192` (4x the 2048 MB task floor, preserving native 8192 MB on `torch-pipeline-parallelism` and `filter-js-from-html` while leaving an 8 GiB host RAM cushion on 16 GiB `standard-4` VMs) and native Terminal-Bench 2.1 agent timeouts (>= 900 s, above Gemini's 420 s floor). All four Opus setups run sequentially on one single interleaved shard `s01-opus` (`interleave_chunk: 6`, order `plain -> mem-review -> ideal-full -> stop-gate` on even chunks and reversed on odd chunks) so Harbor itself mechanically enforces two full 6-task chunks (~15 to 25 min, > 300 s TTL) between `opus-plain` and `opus-stop-gate` within every attempt; Attempt 1 (`stage: half`) and Attempt 2 launch as separate stages across the Half-1 interim look with an explicit `>= 310 s` timestamp-based cooldown enforced before starting Attempt 2 on `s01-opus`, so the > 300 s cache-isolation guarantee holds across attempts too. Neon runs on two parallel interleaved shards (`s02-neon-a`, `s03-neon-b`) in the same UTC window.
- **Frozen grading, partial diagnostics, safety separation, and primary statistics:** Primary outcomes use each task's deterministic pytest binary pass/fail verifier, paired with descriptive pytest `checks_passed/total` partial diagnostics. Per model, `better_single` is the single-layer setup (`stop-gate` or `mem-review`) with the higher overall counted solve rate (ties broken by lower total paid API spend on that model, then `stop-gate`), giving exact paired numerators and denominators for both solve rate and cost per solved task (total paid USD divided by solved trials, reported as undefined with dollar-per-trial fallback if 0 solves). Per model, the primary solve-rate family is a Holm-of-4 test (`stop-gate - plain`, `mem-review - plain`, `ideal-full - plain`, `ideal-full - better_single`; two-sided `alpha = 0.05`, paired task-clustered bootstrap, 10,000 draws, seed 7), and cost-per-solve contrasts form a separate secondary Holm-of-4 family on the same four setup pairs. Any trial hitting Google `finishReason: SAFETY` or a provider refusal (`safety_stop` in [runner/proxy/stops.ts](../../../runner/proxy/stops.ts)) is counted separately per setup and reported under both primary deterministic denominators and safety-excluded sensitivity denominators. Post-run audit verifies exact 1:1 count parity between `anthropic:claude-opus-5-5` requests in `proxy-usage.ndjson` and `stop_gate_checks` in `exposure.jsonl` on every Neon trial, plus captured proxy request bodies confirming zero Opus calls outside the `decide_stop_gate` observer tool schema.
