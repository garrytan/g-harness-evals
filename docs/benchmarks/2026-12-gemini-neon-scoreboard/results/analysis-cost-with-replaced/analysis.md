# Frontier harness analysis: gemini-neon-scoreboard-2026-12

Method: task mean (each task's mean pass over its scored attempts, then the mean over tasks); task-clustered percentile bootstrap intervals; pairs from runner/stats/paired.ts clusteredPairedDelta over per-task means of the attempts scored in both cells, Holm within model across primary pairs for the two-sided sign-flip p and for the one-sided non-inferiority p. Seed 7, 10000 draws, alpha 0.05, non-inferiority margin 15 points. harness_error counts as a fail; model_error, infra_error and exam_fault are excluded, counted per cell and dropped pairwise. 0 trial(s) confirmed as answer-key lookups count as fails. No ranks: rows and columns follow the spec.

## Verdict tags

Each cell gets the first tag whose rule holds, in this order:

- **home**: the model's home harness; every other cell of the model is compared with it.
- **incomplete**: the cell or its home cell has a planned trial with no record, or the pair has fewer than min_paired_tasks (10 by default) tasks with an attempt scored in both cells: reported from what exists, no claim.
- **descriptive**: an extension cell (descriptive in the spec, for example one attempt per task): estimate and intervals only, no test and no non-inferiority claim.
- **behind**: a primary pair whose two-sided task-level sign-flip p, Holm-adjusted across the model's primary pairs, is at or below alpha with the cell below its home.
- **no-room**: can't tell: no room to improve: a primary pair that is not behind and would be within-15, but fewer than min_paired_tasks of its paired tasks are ones the run can tell apart (a task every main cell passed on every attempt, or every main cell failed on every attempt, can't), or on those tasks the home cell's passes leave the cell less than 15 points to fall.
- **within-15**: a primary pair that is not behind and whose one-sided non-inferiority p at a 15-point margin (the share of task-bootstrap draws of cell minus home at or below -15 points), Holm-adjusted across the model's primary pairs, is at or below alpha.
- **saturated**: a primary pair that is neither behind nor within-15 and whose home cell averages at least saturated_at (95% by default) on the paired tasks, or where no paired task differs: a ceiling, not a tie.
- **inconclusive**: every other primary pair: the data show neither that the cell is within 15 points of its home nor that it is behind.

## Harness x model

Each cell: pass rate [95% CI]; cost per solve [95% CI]; median wall time (contended); verdict.

| Harness | Gemini 4 Neon |
|---|---|
| gemini-cli | 76.9% [65.4%, 87.5%]<br>$1.4602 per solve [$1.1692, $1.8132] (metered; $66.8414 charged at reservation left out)<br>681.9 s median (contended)<br>**home** |
| pi | 74.0% [63.5%, 84.6%]<br>$1.2251 per solve [$0.9544, $1.5707] (metered; $57.5558 charged at reservation left out)<br>589.9 s median (contended)<br>**within-15** |
| hermes | 73.1% [61.5%, 84.6%]<br>$1.3278 per solve [$1.0157, $1.7260] (metered; $29.9238 charged at reservation left out)<br>722.2 s median (contended)<br>**within-15** |
| openclaw | 70.2% [57.7%, 81.7%]<br>$1.6761 per solve [$1.2920, $2.2085] (metered; $61.3647 charged at reservation left out)<br>670.3 s median (contended)<br>**within-15** |

## Pairs: cell minus home

Differences are in percentage points. The 90% lower bound is the bootstrap bound the non-inferiority test compares with the margin. Holm runs within each model across its primary pairs; extension pairs carry no test.

| Model | Cell | Home | Cell / home task mean | Difference [95% CI] | 90% lower bound | Tasks paired (dropped) | p (sign-flip) | Holm p | Non-inferiority p | Holm non-inferiority p | Harness flip [95% CI] | Cost-per-solve ratio [95% CI] | Verdict |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Gemini 4 Neon | neon-pi | neon-gemini-cli | 75.0% / 76.9% | -1.9 [-11.5, +7.7] | -9.6 | 52 (0) | 0.8557 | 1.0000 | 0.0038 | 0.0114 | 17.3% [9.6%, 26.0%] | 0.84x [0.74x, 0.96x] | within-15 |
| Gemini 4 Neon | neon-hermes | neon-gemini-cli | 73.1% / 76.9% | -3.8 [-12.5, +5.8] | -11.5 | 52 (0) | 0.5445 | 1.0000 | 0.0081 | 0.0162 | 15.4% [7.7%, 24.0%] | 0.91x [0.80x, 1.03x] | within-15 |
| Gemini 4 Neon | neon-openclaw | neon-gemini-cli | 70.2% / 76.9% | -6.7 [-15.4, +1.0] | -13.5 | 52 (0) | 0.1658 | 0.4974 | 0.0303 | 0.0303 | 13.5% [6.7%, 21.2%] | 1.15x [0.98x, 1.37x] | within-15 |

### Power
- neon-pi vs neon-gemini-cli: at alpha 0.05: with 52 pairs in 52 clusters, a two-sided 0.05 test has 80% power for an absolute change of about 0.1385; the observed delta is below that size, so a null result here is not evidence of no effect; at the first Holm step (alpha 0.016667): minimum detectable difference about +16.0 points.
- neon-hermes vs neon-gemini-cli: at alpha 0.05: with 52 pairs in 52 clusters, a two-sided 0.05 test has 80% power for an absolute change of about 0.1324; the observed delta is below that size, so a null result here is not evidence of no effect; at the first Holm step (alpha 0.016667): minimum detectable difference about +15.3 points.
- neon-openclaw vs neon-gemini-cli: at alpha 0.05: with 52 pairs in 52 clusters, a two-sided 0.05 test has 80% power for an absolute change of about 0.1156; the observed delta is below that size, so a null result here is not evidence of no effect; at the first Holm step (alpha 0.016667): minimum detectable difference about +13.3 points.

## Noise: rerun flip and harness flip per model

Rerun flip: how often two attempts of the same harness disagree on a task. Harness flip: how often one attempt each of two harnesses disagree. Harness flip above rerun flip is disagreement the harness adds.

| Model | Rerun flip [95% CI] (tasks) | Harness flip [95% CI] (tasks) | Harness minus rerun |
|---|---|---|---|
| Gemini 4 Neon | 10.3% [5.6%, 15.5%] (52) | 15.5% [9.8%, 21.8%] (52) | +5.3 |

## Drift: home cell attempt 2 minus attempt 1

Attempt 2 of each home cell runs interleaved with the main stage. Flagged when the difference is larger than the preregistered threshold (+10.0 points).

| Model | Home cell | Attempt 1 / attempt 2 | Difference [95% CI] | Tasks | Flag |
|---|---|---|---|---|---|
| Gemini 4 Neon | neon-gemini-cli | 79.6% / 79.6% | +0.0 [-8.2, +8.2] | 49 | within threshold |

## Reliability and exclusions per cell

| Cell | k | pass^k [95% CI] | pass@k [95% CI] | Rerun flip [95% CI] | Tasks / scored trials | Excluded (model / infra / exam) | Harness errors as fails | Lookups as fails | Cap stops | Unstarted | USD total |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Gemini CLI | 2 | 75.5% [63.3%, 87.8%] | 83.7% [73.5%, 93.9%] | 8.2% [2.0%, 16.3%] | 52 / 101 | 2 / 1 / 0 | 1 | 0 | 2 | 0 | $115.3544 metered + $66.8414 reserved |
| Pi | 2 | 66.7% [52.9%, 78.4%] | 80.4% [68.6%, 90.2%] | 13.7% [5.9%, 23.5%] | 52 / 103 | 0 / 1 / 0 | 0 | 0 | 0 | 0 | $93.1042 metered + $57.5558 reserved |
| Hermes | 2 | 69.2% [55.8%, 80.8%] | 76.9% [65.4%, 88.5%] | 7.7% [1.9%, 15.4%] | 52 / 104 | 0 / 0 / 0 | 9 | 0 | 0 | 0 | $100.9104 metered + $29.9238 reserved |
| OpenClaw | 2 | 66.7% [53.3%, 80.0%] | 77.8% [64.4%, 88.9%] | 11.1% [2.2%, 20.0%] | 52 / 97 | 7 / 0 / 0 | 7 | 0 | 7 | 0 | $115.6498 metered + $61.3647 reserved |
