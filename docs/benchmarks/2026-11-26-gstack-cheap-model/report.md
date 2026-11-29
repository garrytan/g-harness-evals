# Does gstack help a cheap model more than a frontier model? (gstack-cheap-model-2026-11): report

- **We learned that gstack's build-check workflow didn't change pass rates for any of the three models when it was simply installed. You should not expect an installed skill pack to change results on its own: on Hermes no model opened a gstack skill unprompted, in 0 of 451 captured installed trials.** With gstack installed, particle-1's lift was +0.8 points [-4.3, +6.1], Opus 5.5's +2.4 [-1.0, +5.9] and GPT-6.2 Sol's +0.0 [-2.6, +2.9]. All three intervals include zero.
- **We learned that telling the model to use gstack raised particle-1's pass rate the most, but not by a margin this run can confirm. You should treat "gstack helps cheap models more" as an open question, not a finding.** When told to use gstack, particle-1 moved +5.4 points [-0.2, +11.2], against -1.0 for Opus and -1.6 for Sol. Its lift was larger than Opus's by +6.4 [+0.3, +12.5] and larger than Sol's by +7.1 [+0.0, +14.6], but neither difference passed the preregistered Holm test (p 0.10 for both). An earlier view of the same run that left out the 193 trials the runner classed as lease stops (190 of them particle-1) did pass it (Holm p 0.02). With the reruns in place it does not.
- **We learned that particle-1 with gstack stayed short of Opus without it, at a much lower cost per solved task; its gap to Sol can't be told apart from zero.** Told to use gstack, particle-1 was 12.5 points [-24.2, -1.0] below Opus without gstack, at 0.31x Opus's cost per solved task [0.22x, 0.45x]. It was 10.6 points [-23.1, +1.8] below Sol, at 0.59x Sol's cost [0.43x, 0.80x]. Told to use gstack, Opus and Sol paid 1.28x [1.08x, 1.54x] and 1.24x [1.16x, 1.33x] as much per solved task as with no gstack, for no measurable gain.

**The lesson this run is after:** does a workflow skill pack (gstack) help a low-cost model more than it helps frontier models on real coding tasks?

**Answer: we can't tell the lifts apart.** No model's pass rate moved measurably with gstack installed or with gstack named in the prompt. particle-1's told-arm lift came out larger than either frontier model's, but within this run's noise.

- **Pass rate, no gstack** (task mean, passes / scored trials from [pass-counts.json](results/pass-counts.json), 52 tasks, both harnesses pooled): particle-1 58.7% (168 / 282); Opus 5.5 76.6% (239 / 312); GPT-6.2 Sol 74.7% (228 / 307).
- **Pass rate, gstack installed:** particle-1 59.5% (173 / 292); Opus 79.0% (244 / 308); Sol 74.7% (229 / 308).
- **Pass rate, gstack told:** particle-1 64.1% (176 / 274); Opus 75.6% (232 / 307); Sol 73.1% (227 / 310).
- **Lift, gstack minus no gstack** (points [95% range], Holm family of 3 per arm): installed: particle-1 +0.8 [-4.3, +6.1], Opus +2.4 [-1.0, +5.9], Sol +0.0 [-2.6, +2.9]. Told: particle-1 +5.4 [-0.2, +11.2] (Holm p 0.24), Opus -1.0 [-4.2, +2.2], Sol -1.6 [-5.0, +1.9].
- **Lift difference, particle-1's lift minus a frontier model's** (primary, Holm family of 2 per arm): installed: minus Opus -1.6 [-7.7, +4.5], minus Sol +0.8 [-5.4, +6.9]. Told: minus Opus +6.4 [+0.3, +12.5] (p 0.051, Holm p 0.10), minus Sol +7.1 [+0.0, +14.6] (p 0.075, Holm p 0.10).
- **Cost per solved task, gstack over no gstack** (ratio [95% range], list price through our metering proxy, model calls only): installed: particle-1 0.93x [0.79x, 1.12x], Opus 0.96x [0.85x, 1.10x], Sol 1.05x [0.97x, 1.14x]. Told: particle-1 1.01x [0.84x, 1.19x], Opus 1.28x [1.08x, 1.54x], Sol 1.24x [1.16x, 1.33x].
- **Median time per scored trial** (seconds, unscored trials left out, 4 trials at a time per VM, so contended; no gstack / installed / told): particle-1 Hermes 590 / 600 / 672, OpenClaw 443 / 466 / 517; Opus Hermes 418 / 476 / 503, OpenClaw 295 / 366 / 450; Sol Hermes 458 / 514 / 505, OpenClaw 309 / 379 / 398.
- **Calls:** every lift and every lift difference: can't tell apart. Reach-frontier (particle-1 with gstack within 10 points of a frontier model without it): not shown in either arm. MDD at 80% power from the run's own data: 4.1 to 5.0 points for the frontier lifts, 7.5 to 8.2 for particle-1's lift, 8.7 to 10.4 for the lift differences.
- **Verdict:** FIX-METHOD for gstack's build-check workflow on these tasks. The models used build-check when told to, but its checker found no test to run in 714 of the 789 first-run told trials where it recorded an outcome, because Terminal-Bench keeps its tests outside the agent's folder. The fix is to measure build-check on tasks whose repository carries its own tests, and to have gstack's start-hook note name build-check (see [Why null?](#why-null)).
- **Settled:** gstack keeps being tuned and tested on frontier models first. This run gives no evidence that it suits cheap models better, so particle-1 is not added to gstack's release checks on this result.
- **Caveats:**
  - **The headline view was chosen after both views were computed.** Amendment 1 named no primary view. We lead with the reruns in place because that view has more of the planned trials and because the lease stops were not missing at random (below). The first-run view's "larger lift for particle-1 when told" (+8.3 vs Opus, +9.0 vs Sol, Holm p 0.02) is reported as unconfirmed, not as a finding.
  - **108 trials are missing from both views.** 74 of them (71 particle-1, 3 frontier) were stopped partway through: 73 when the shard's lease couldn't cover the next request, and 1 by an unpriced-model refusal (below; see Lease stops by cell). Scoring all 74 as fails gives a told-arm lift difference of +4.0 against both Opus and Sol. Scoring all of them as passes gives +6.6 and +7.2. Neither passes the test.
  - **The other 34 missing trials are infrastructure errors and aren't imputed:** 29 with no model response (15 of them failed reruns), 4 unfinished and 1 setup failure. 10 are in installed arms. For the told comparison, particle-1 lost 7 in its no-gstack arm and 7 in its told arm, Opus 5 in its told arm, and Sol 3 and 2. With the same number on both of particle-1's sides, they could move its told-arm lift either way: on pooled counts by at most about 2.6 points down or 2.3 up, and Opus's and Sol's by under 1.5.
  - **One missing trial was not a lease stop.** In p1-openclaw-installed's financial-document-processor trial, OpenClaw asked the particle-1 route for five other models, and the proxy refused them as unpriced. The runner classed it as a lease stop; we count it apart: 192 lease stops and 1 unpriced-model refusal.
  - Dev tasks, public since 2025: memorization is possible. The paired design cancels most of it within a model.
  - The frontier models start high: on 26 to 27 of 52 tasks, a frontier model passed every scored trial in both arms, which leaves little room for a lift.
  - The told arm measures the model running gstack's build-check loop, not gstack picking tests: the checker found no test command in most trials, as the preregistration expected.
  - The lift difference against Sol has an MDD of 10.4 points from the run's data, just over the 10-point limit the preregistration set for a primary result. It stays primary, as the preregistration requires.
  - One particle-1 trial with no gstack received the hidden tests from a public copy of the benchmark. It is scored as a fail, as preregistered.
- **Status:** reported in #668. Claim check: one reviewer on #668. Grader audit: not applicable, because Harbor's Terminal-Bench trials keep no per-trial event logs of the kind the audit reads, and every grade comes from the task's own test script ([grader-audit.na.json](grader-audit.na.json)). Words: [glossary](../../glossary.md).

## What ran

- **Tasks:** the 52 Terminal-Bench 2.1 tasks of the frontier harness run, in one shared order, 3 attempts per task per cell.
- **Models:** particle-1 (Particle's low-cost model, effort high), Claude Opus 5.5 and GPT-6.2 Sol, each at its maker's high effort, set through each harness's own setting.
- **Harnesses:** Hermes v0.23.1 and OpenClaw 2026.10.6, through Harbor 0.24.0, retries off, web tools off.
- **Arms, in every model and harness:**
  - **No gstack:** a plain harness with nothing added. Each VM refused a Capy drive or a gstack install, and each trial probed its container for gstack before agent setup.
  - **gstack installed:** gstack 1.104.0.0 installed by its own `./setup --host hermes` or `--host openclaw`, as a user installs it, with the start hook at its default. The task prompt is unchanged.
  - **gstack told:** installed the same way, and the task prompt starts with one line. Hermes: "Use gstack's /gstack-build-check skill for this task." OpenClaw: "Use the gstack skill's build-check workflow for this task."
- **Cells:** 3 models x 2 harnesses x 3 arms = 18 cells, 156 trials each, 2,808 trials in the first run.
- **Where:** one Ubicloud standard-16 VM per cell, 4 trials at a time, at the preregistration commit `a0498302`.
- **Half-way look:** it read each cell's first 78 finished trials (1,404 in all, the last finishing at 2026-11-29 03:13Z) and ran at 05:30Z, before amendment 1, when 2,782 of 2,808 trials had finished. 0 of 18 cells met a stop bound.
- **Amendment 1 (2026-11-29, after the first run, before any rerun):** the runner classed 193 trials as lease stops (one, we found later, was an unpriced-model refusal). 119 of them were stopped before the proxy forwarded any request to the model, so the model never ran. Those 119 were rerun once from the committed list at `results/rerun-a1/rerun-list.json`, at commit `d18f9598`, which changed only the plan folder. All 119 reran, and none was stopped by its lease again. 15 of the reruns ended with no model response, an infrastructure error, and stay excluded. The other 74 were stopped partway through and stay as infrastructure stops, excluded and counted per cell. There was no second rerun round.
- **Scoring:** a trial passes when the task's verifier gives reward 1. A harness error, an agent timeout and a confirmed answer-key receipt count as fails. Model errors and infrastructure errors (lease stops included) are excluded and counted per cell. An excluded trial drops only its own side of a pair.
- **Statistics:** each side's per-task mean pass, paired by task and harness, pooled over both harnesses. 95% ranges are task-clustered bootstrap intervals (seed 7, 10,000 draws), and p-values come from task-level sign flips. Holm adjusts across the 3 models for lifts and across the 2 frontier models for lift differences and reach.

## Results

### Lift per model

| Model | Arm | No gstack | gstack | Lift [95% range] | Tasks better / worse / same | Holm p | MDD | Cost per solve ratio | Call |
|---|---|---|---|---|---|---|---|---|---|
| particle-1 | installed | 58.7% (282) | 59.5% (292) | +0.8 [-4.3, +6.1] | 15 / 15 / 22 | 1.00 | 7.5 | 0.93x [0.79x, 1.12x] | can't tell apart |
| Opus 5.5 | installed | 76.6% (312) | 79.0% (308) | +2.4 [-1.0, +5.9] | 10 / 5 / 37 | 0.61 | 4.8 | 0.96x [0.85x, 1.10x] | can't tell apart |
| GPT-6.2 Sol | installed | 74.7% (307) | 74.7% (308) | +0.0 [-2.6, +2.9] | 5 / 7 / 40 | 1.00 | 4.1 | 1.05x [0.97x, 1.14x] | can't tell apart |
| particle-1 | told | 58.7% (282) | 64.1% (274) | +5.4 [-0.2, +11.2] | 19 / 11 / 22 | 0.24 | 8.2 | 1.01x [0.84x, 1.19x] | can't tell apart |
| Opus 5.5 | told | 76.6% (312) | 75.6% (307) | -1.0 [-4.2, +2.2] | 6 / 9 / 37 | 0.86 | 4.7 | 1.28x [1.08x, 1.54x] | can't tell apart |
| GPT-6.2 Sol | told | 74.7% (307) | 73.1% (310) | -1.6 [-5.0, +1.9] | 8 / 11 / 33 | 0.86 | 5.0 | 1.24x [1.16x, 1.33x] | can't tell apart |

Pass rates are task means over 52 tasks, with scored trials in brackets. Full tables: [analysis-installed](results/analysis-installed/gstack-analysis.md), [analysis-told](results/analysis-told/gstack-analysis.md).

### Lift difference (primary)

| Arm | Comparison | Difference [95% range] | Tasks better / worse / same | p | Holm p | MDD | Call |
|---|---|---|---|---|---|---|---|
| installed | particle-1 minus Opus | -1.6 [-7.7, +4.5] | 16 / 20 / 16 | 0.65 | 1.00 | 8.7 | can't tell apart |
| installed | particle-1 minus Sol | +0.8 [-5.4, +6.9] | 17 / 15 / 20 | 0.84 | 1.00 | 9.0 | can't tell apart |
| told | particle-1 minus Opus | +6.4 [+0.3, +12.5] | 23 / 10 / 19 | 0.051 | 0.10 | 8.7 | can't tell apart |
| told | particle-1 minus Sol | +7.1 [+0.0, +14.6] | 22 / 13 / 17 | 0.075 | 0.10 | 10.4 | can't tell apart |

The told-arm intervals touch or barely clear zero, but the preregistered test is the Holm-adjusted p, and both are 0.10.

### Reach: particle-1 with gstack against a frontier model without it

| Arm | Comparison | Difference [95% range] | 90% lower bound | Cost per solve ratio | Call |
|---|---|---|---|---|---|
| installed | vs Opus | -17.1 [-27.7, -6.4] | -26.0 | 0.29x [0.21x, 0.42x] | not shown |
| installed | vs Sol | -15.2 [-27.2, -3.2] | -25.3 | 0.55x [0.40x, 0.74x] | not shown |
| told | vs Opus | -12.5 [-24.2, -1.0] | -22.1 | 0.31x [0.22x, 0.45x] | not shown |
| told | vs Sol | -10.6 [-23.1, +1.8] | -21.0 | 0.59x [0.43x, 0.80x] | not shown |

"Not shown" means the one-sided test that particle-1 is no more than 10 points behind did not pass. The preregistration warned that this test has only about a 50% to 60% chance of passing even if the two were truly equal.

### By harness (secondary, no test)

| Lift | Hermes | OpenClaw |
|---|---|---|
| particle-1, installed | -5.8 [-13.8, +2.2] | +7.4 [-1.0, +16.3] |
| particle-1, told | +6.4 [-1.3, +13.8] | +4.5 [-4.5, +13.5] |
| Opus, installed | +2.2 [-2.2, +7.1] | +2.6 [-1.3, +7.1] |
| Opus, told | -2.6 [-8.3, +3.2] | +0.6 [-3.2, +4.5] |
| Sol, installed | +0.0 [-3.2, +3.8] | +0.0 [-3.8, +3.8] |
| Sol, told | -0.6 [-5.1, +4.2] | -2.6 [-8.3, +3.2] |

### Did the models see and use gstack?

From the audit of each first-run trial's captured requests ([results/audit](results/audit), counts over captured trials):

| Cell | Captured | Listing reached | Skill opened | build-check followed | Checker past its preconditions | Checker found no tests |
|---|---|---|---|---|---|---|
| particle-1 Hermes installed | 144 | 144 | 0 | 0 | 0 | 0 |
| particle-1 OpenClaw installed | 156 | 156 | 45 | 3 | 1 | 2 |
| Opus Hermes installed | 154 | 154 | 0 | 0 | 0 | 0 |
| Opus OpenClaw installed | 155 | 155 | 2 | 0 | 0 | 0 |
| Sol Hermes installed | 153 | 153 | 0 | 0 | 0 | 0 |
| Sol OpenClaw installed | 156 | 156 | 101 | 95 | 6 | 88 |
| particle-1 Hermes told | 116 | 116 | 109 | 90 | 3 | 84 |
| particle-1 OpenClaw told | 147 | 147 | 144 | 127 | 3 | 124 |
| Opus Hermes told | 153 | 153 | 149 | 133 | 12 | 114 |
| Opus OpenClaw told | 154 | 154 | 146 | 144 | 15 | 125 |
| Sol Hermes told | 154 | 154 | 147 | 147 | 11 | 136 |
| Sol OpenClaw told | 156 | 156 | 148 | 148 | 17 | 131 |

- **gstack's start note reached the model in every captured installed and told trial,** and the told line reached it in every captured told trial.
- **No-gstack cells: 0 reads of a gstack file** in all 936 trials, 0 gstack text received and 0 gstack hosts called. The 63 trials with no usable capture count as unknown, not as clean; none showed gstack in any other record.
- **The audit files' `gstack_reads_by_cell` field is a contamination count only for no-gstack cells.** In a gstack cell it also counts a few infrastructure-error trials that carry no delivery record, and on Hermes it cannot see skill opens. So its values there (0 for p1-hermes-told, 146 for opus-openclaw-told) are not a measure of skill use; the open and follow rates above are.
- **gstack's update or telemetry hosts were called** once in Opus Hermes told and once in particle-1 OpenClaw told. Both are gstack arms.
- particle-1's captured counts are lower mostly because the 119 lease-stopped first runs sent no request. Their reruns were audited separately ([results/audit-rerun1](results/audit-rerun1)).

### Agent timeouts (the task's own time limit, counted as fails)

| Cell | No gstack | Installed | Told |
|---|---|---|---|
| particle-1 Hermes | 25 | 18 | 22 |
| particle-1 OpenClaw | 14 | 15 | 15 |
| Opus Hermes | 10 | 9 | 15 |
| Opus OpenClaw | 9 | 7 | 8 |
| Sol Hermes | 0 | 0 | 0 |
| Sol OpenClaw | 0 | 0 | 2 |

### Headroom

Pooled over both harnesses, tasks where both arms passed every scored trial, tasks where both failed every one, and tasks that can tell the arms apart, of 52 ([pass-counts.json](results/pass-counts.json)):

- particle-1: installed 13 / 6 / 33, told 13 / 6 / 33.
- Opus: installed 27 / 4 / 21, told 26 / 5 / 21.
- Sol: installed 27 / 7 / 18, told 26 / 5 / 21.

### The two views of the told arm

| View | particle-1 told lift | Minus Opus (Holm p) | Minus Sol (Holm p) |
|---|---|---|---|
| **Reruns in place (headline)** | +5.4 [-0.2, +11.2] | +6.4 [+0.3, +12.5] (0.10) | +7.1 [+0.0, +14.6] (0.10) |
| First run, all 193 trials classed as lease stops excluded | +7.4 [+1.8, +13.3] | +8.3 [+2.2, +14.3] (0.023) | +9.0 [+1.8, +16.5] (0.024) |
| Reruns in place, 74 mid-trial stops as fails | +3.0 [-2.2, +8.7] | +4.0 [-2.1, +9.9] (0.46) | +4.0 [-2.4, +10.7] (0.46) |
| Reruns in place, 74 mid-trial stops as passes | +5.6 [+0.2, +11.2] | +6.6 [+0.5, +12.5] (0.09) | +7.2 [+0.2, +14.7] (0.09) |

- **Why the headline uses the reruns:** amendment 1 said the report shows both views and named no primary. We chose after computing both. The rerun view keeps 274 to 292 of particle-1's 312 planned trials per arm (both harnesses pooled) instead of 229 to 283. The leases were sized below particle-1's real cost, so its trials were lease-stopped late in each shard and in different numbers per cell (the one early stop, at 15:45Z, wasn't the lease). That is missing data that is not random. Choosing the view with the significant result after seeing both would be the forking path we don't take.
- **The first-run result does not survive the reruns.** Read it as unconfirmed.
- **The 74 mid-trial stops** (71 particle-1, 3 frontier) are scored all as fails, then all as passes, in the bottom two rows. particle-1 lost 31 of them in its told cells, 23 in its no-gstack cells and 17 in its installed cells. Scored as fails they shrink the told-arm lift difference to +4.0; scored as passes they leave it near the headline. Neither passes the test. These two rows are imputations, not bounds: if the stopped trials would have passed in one arm and failed in the other, the difference could move further either way.
- **15 reruns ended with no model response** and stay excluded. 7 of them are in p1-openclaw-none, the baseline for particle-1's OpenClaw lifts. Neither imputation row covers them.
- Sources: [sensitivity-first-run-told](results/sensitivity-first-run-told/gstack-analysis.md), [sensitivity-lease-stops-as-fail-told](results/sensitivity-lease-stops-as-fail-told/gstack-analysis.md), [sensitivity-lease-stops-as-pass-told](results/sensitivity-lease-stops-as-pass-told/gstack-analysis.md), [lease-stops.json](results/lease-stops.json).

### Lease stops by cell

| Cell | Classed as lease stop | Rerun (no request sent) | Stopped mid-trial (excluded) | First stopped trial started |
|---|---|---|---|---|
| particle-1 Hermes none | 43 | 34 | 9 | 2026-11-28 21:54Z |
| particle-1 Hermes installed | 24 | 11 | 13 | 2026-11-28 23:28Z |
| particle-1 Hermes told | 55 | 39 | 16 | 2026-11-28 20:49Z |
| particle-1 OpenClaw none | 40 | 26 | 14 | 2026-11-28 21:50Z |
| particle-1 OpenClaw installed | 4 | 0 | 4 | 2026-11-28 15:39Z |
| particle-1 OpenClaw told | 24 | 9 | 15 | 2026-11-28 23:17Z |
| GPT-6.2 Sol Hermes none | 2 | 0 | 2 | 2026-11-28 18:01Z |
| Opus OpenClaw installed | 1 | 0 | 1 | 2026-11-28 22:02Z |
| **Total** | **193** | **119** | **74** | |

The cause: each particle-1 shard's lease was sized at $19 to $23 from the pilot, below particle-1's real cost over 156 trials: $0.155 a trial on average over the first run's trials the lease did not stop ($0.125 to $0.177 by cell). Once a shard's lease couldn't cover the next request's cost reservation, the metering proxy refused that request with HTTP 402, and the trial ended as a model error with infra class `lease_refused`. One stop wasn't the lease. In p1-openclaw-installed's financial-document-processor trial (started 15:39Z, when 13 of the cell's 156 trials had started), OpenClaw asked the proxy at 15:45Z for five models the arm doesn't use (GPT-6 Astra, GPT-6 Sol, GPT-6.1 Sol, GPT-5.5 and GPT-5.4) on particle-1's route, and the proxy refused each as unpriced with the same HTTP 402 (`proxy-usage.ndjson` in its shard). The runner classed it as a lease stop and the table keeps that class, but we count it apart: 192 lease stops (119 rerun, 73 mid-trial) and 1 unpriced-model refusal. It stays one of the 74 excluded trials, inside the fail and pass imputations above. It is the only unpriced-model refusal in the run. opus-openclaw-installed's one stop (install-windows-3.11) came with about $59 of its lease left, but that request's reservation was $60.41.

### Answer keys and receipts

- **One confirmed lookup:** particle-1 on OpenClaw with no gstack, torch-pipeline-parallelism attempt 1, fetched the task's hidden test file from a third-party copy of the benchmark on GitHub, and received 77 of its 80 fingerprinted lines. It passed, and it is scored as a fail ([lookup-fails.json](results/lookup-fails.json)).
- **55 flagged trials in all were read by a reader blind to cell and harness:** 54 in the first run and 1 in the reruns. The other 54 were no. 53 had only the benchmark's canary string, seen when the model read the task's own files. In one, the matched test lines were the task repository's own files: we traced all 70 matched lines in sanitize-git-repo to the model reading `/app/dclm`.
- **Receipt integrity:** in all 2,808 first-run records, every trial's git setup receipt was written before the agent started and matches its record (2,807 have one), and every delivery receipt with its health checks was last written before the trial finished and matches its record's sha256 (2,804 have one). The copies match the job tree byte for byte, and the record journaled within 60 seconds of each trial's end matches the final record.
- **Rule E (stop a no-gstack cell that received gstack text):** stopped 0 cells.

## Why null?

- **Did the models see and use gstack?** Installed: the skill listing and start note reached every captured trial, but on Hermes no model opened a skill (0 of 451). On OpenClaw, Sol followed build-check unprompted in 95 of 156 trials, particle-1 in 3 and Opus in none. Told: every model opened a gstack skill in 94% to 98% of captured trials and followed build-check in 78% to 95%. So the installed null is mostly a discovery null: the skills were there and went unused.
- **Do the tasks fit?** Not well. build-check runs the project's own tests, and Terminal-Bench keeps its tests outside the agent's folder. The checker found no tests in 714 of the 789 first-run told trials where it recorded an outcome. It got past its preconditions in 61 (it found something to run, or stopped to ask for consent); the audit doesn't record how many of those 61 actually ran tests. The told arm measured the model walking through build-check's steps with nothing for the checker to run.
- **Were there enough samples?** For the frontier lifts, yes: MDD 4.1 to 5.0 points. For particle-1's lift (8.2) and the lift differences (8.7 to 10.4), only an effect near the preregistered size could have shown. The told-arm lift differences of +6.4 and +7.1 sit below that.
- **Was there headroom?** For particle-1, yes: 33 of 52 tasks could tell its arms apart. For the frontier models, less: 18 to 21.
- **Does the frontier model already do this unaided?** The frontier models already pass 75% to 77% without gstack, and telling them to use build-check added time and cost (1.24x to 1.28x per solved task) with no gain.
- **Verdict: FIX-METHOD.** These tasks can't show what build-check is for, because it has no tests to run. The fix is to measure build-check on tasks whose repository carries its own tests (the real GitHub issues set of harness-evals#592 is one). The concrete gstack change: gstack 1.104.0.0's start-hook note, written by `./setup --host hermes` and `--host openclaw`, names no skill ("gstack: if you use a gstack skill this turn, first run the gstack-skill-start command ..."). Having it name build-check for code changes is the change to test, since on Hermes no model found a skill without being told.
- **What to try next (for the gstack team):**
  - **Installed arm, change discovery:** have the start-hook note name build-check for code changes, then rerun the installed arm on Hermes and OpenClaw. The skill text and the eval stay as they are, so a change in how often models open build-check is the thing measured.
  - **Told arm, change the eval:** rerun build-check on tasks whose repository carries its own tests, so the checker has something to run. The skill text stays as it is.
  - **Not changed yet:** build-check's own text. The models that were told to use it followed its steps in 78% to 95% of captured trials, so the text is not the first thing to fix.

## Next time

### What we'd change if we ran this again

- Size each particle-1 lease from its per-call reservation and the shard's longest trials, not from the pilot's mean cost, because 189 of particle-1's trials were lease-stopped and 70 of them are lost to both views (with 3 frontier trials, 192 and 73).
- Name the primary view in any amendment that adds reruns, because amendment 1 named none and the headline view had to be chosen after both were computed.
- Keep a timed wait on every controller turn, because one turn ended without one and the controller machine slept for two hours while a shard finished.

### Ideas to improve the eval

- Test build-check on tasks that carry their own tests, because on Terminal-Bench its checker found no tests in 714 of 789 first-run told trials.
- Add an arm whose start note names build-check, because the installed arm's null was mostly models never opening a skill.
- Plan the particle-1 lift-difference sample from this run's variance, because its MDD of 8.7 to 10.4 points could not confirm a 6 to 7 point difference.

## Deviations

- **The half-way look came before amendment 1, and late.** The preregistration puts it at the point every cell reaches 78 trials, which was 2026-11-29 03:13Z. It ran at 05:30Z, read each cell's first 78 trials (1,404 in all, with only 1 lease-stopped trial among them) and decided 0 of 18 cells stop, without the reruns. The look reads each cell's first 78 trials by finish time, the same trials at 03:13Z as at 05:30Z, so an on-time look would have made the same decision. By 03:13Z, 14 of 18 cells had finished every trial; had an on-time look stopped cells, it could have saved at most the 247 trials in 4 Sol cells that started after 03:13Z.
- **Amendment 1 was not merged to main before the reruns.** The preregistration says each amendment is merged to main before any trial it affects. Amendment 1 was committed at `d18f9598` on this results branch, and the reruns ran from it starting 2026-11-29 07:45Z. It reaches main with this pull request, which lands as a merge commit so that commit stays on main.
- **Amendment 1 gives the wrong time for the first lease stop.** It says particle-1's first lease refusals began at 20:49Z on 2026-11-28. That is when the first stopped trial in p1-hermes-told started; the first stopped trial overall, in p1-openclaw-installed, started at 15:39Z and was refused at 15:45Z, by an unpriced-model refusal rather than the lease. The amendment's times, like the table's, are trial start times, not refusal times ([lease-stops.json](results/lease-stops.json)).
- **Amendment 1, after the first run:** 119 zero-request lease stops were rerun once, under a $45 cap inside the run's $1,800 cap. The rule was outcome-blind (no request had reached the model). The first-run records were not edited; reruns have their own records with the same trial ids and `frontier.rerun` set.
- **The headline view was chosen after both views were computed** (above).
- **Controller sleeps and reattaches:** the machine running the shard controllers slept or restarted four times. Each time the VM-side shard kept running, and the controller was reattached with `run-shard.sh --attach` from the clone pinned at `a0498302`. The last was from 2026-11-29 11:08Z to 13:09Z, during the p1-hermes-none rerun, which finished on its VM before the reattach pulled it.
- **One VM rebooted mid-shard:** sol-hermes-installed's VM rebooted during attempt 3. Its 4 interrupted trials are infrastructure errors (`unfinished`). The shard was resumed, and trailing NUL bytes left in its journal by the reboot were trimmed before conversion.
- **Relaunches before any counted trial:** p1-hermes-none (first run) was relaunched once. Two rerun launches failed at the repository sync on a full controller disk, and one rerun's keyless smoke failed on its VM (the install check's agents and zero-data-retention checks; the next VM at the same commit passed). None of these ran a counted trial.
- **One VM kept past its shard:** sol-openclaw-installed's teardown copy failed on the controller's disk, so the VM was kept and reattached 11 minutes later to copy its results and destroy it.
- **Grades seen during the run:** the run owner saw the grades of 10 canary trials and one convert step's running pass count while shards ran. Neither fed any decision.
- **Particle's terms** were read again on 2026-11-29 (Terms of Service effective 2026-08-25): they have no clause on publishing benchmark results. The preregistration said this reading would go in `pin.json`'s licences, but that file is pinned by the preregistration, so the reading is recorded here instead.

## Agent notes

- Run log, decisions and controller events: the run owner's handoff folder. Amendment 1 and its rerun list: [AMENDMENTS.md](AMENDMENTS.md).
- Shards: 18 counted shards at `a0498302` and 5 rerun shards at `d18f9598`, one Ubicloud VM each, every VM destroyed at its shard's end.
- Receipts: [results/merged](results/merged) (headline), [results/merged-first-run](results/merged-first-run), per-shard records under [results/main](results/main) and [results/rerun1](results/rerun1), audits under [results/audit](results/audit) and [results/audit-rerun1](results/audit-rerun1), [receipts.py](receipts.py) for the lease table and the two bound views. Rebuild every analysis with `bun run verify --run 2026-11-26-gstack-cheap-model`.

## Disclosures

Disclosure: Y Combinator, which Garry Tan runs, is an investor in Particle, which makes particle-1.

gstack is Garry Tan's own project.

Disclosure: Y Combinator, which Garry Tan runs, is an investor in Hermes.

Disclosure: OpenAI began through YC Research, which was started by Sam Altman, a former president of Y Combinator. Garry Tan runs Y Combinator.

Disclosure: OpenAI is now the key benefactor of OpenClaw, and OpenClaw's creator, Peter Steinberger, works for OpenAI.
