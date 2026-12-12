# Frontier harness analysis: gpt-6.3-astra-scoreboard-2026-12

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

| Harness | GPT-6.3 Astra |
|---|---|
| codex | 87.8% [79.5%, 94.9%]<br>$0.7610 per solve [$0.5715, $1.0205] (metered; $5.4250 charged at reservation left out)<br>222.8 s median (contended)<br>**home** |
| pi | 76.9% [66.7%, 86.5%]<br>$0.7646 per solve [$0.5515, $1.0562] (metered; $99.3105 charged at reservation left out)<br>159.7 s median (contended)<br>**behind** |
| hermes | 76.3% [65.4%, 86.5%]<br>$1.1568 per solve [$0.8943, $1.5164] (metered; $0.0000 charged at reservation left out)<br>379.4 s median (contended)<br>**behind** |
| openclaw | 73.2% [61.4%, 83.7%]<br>$1.1391 per solve [$0.8673, $1.5407] (metered; $5.4690 charged at reservation left out)<br>251.9 s median (contended)<br>**behind** |
| qm | 80.1% [69.9%, 89.7%]<br>$0.9129 per solve [$0.6952, $1.1925] (metered; $12.1251 charged at reservation left out)<br>145.5 s median (contended)<br>**inconclusive** |

## Pairs: cell minus home

Differences are in percentage points. The 90% lower bound is the bootstrap bound the non-inferiority test compares with the margin. Holm runs within each model across its primary pairs; extension pairs carry no test.

| Model | Cell | Home | Cell / home task mean | Difference [95% CI] | 90% lower bound | Tasks paired (dropped) | p (sign-flip) | Holm p | Non-inferiority p | Holm non-inferiority p | Harness flip [95% CI] | Cost-per-solve ratio [95% CI] | Verdict |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| GPT-6.3 Astra | astra-pi | astra-codex | 76.9% / 87.8% | -10.9 [-17.3, -5.1] | -16.7 | 52 (0) | 0.0019 | 0.0057 | 0.1013 | 0.3039 | 13.5% [7.3%, 20.1%] | 1.00x [0.90x, 1.13x] | behind |
| GPT-6.3 Astra | astra-hermes | astra-codex | 76.3% / 87.8% | -11.5 [-19.9, -4.5] | -18.6 | 52 (0) | 0.0063 | 0.0126 | 0.1842 | 0.3684 | 14.1% [6.8%, 22.2%] | 1.52x [1.37x, 1.71x] | behind |
| GPT-6.3 Astra | astra-openclaw | astra-codex | 73.2% / 87.9% | -14.7 [-23.5, -6.5] | -22.2 | 51 (1) | 0.0011 | 0.0044 | 0.4760 | 0.4760 | 16.4% [8.6%, 25.3%] | 1.47x [1.32x, 1.67x] | behind |
| GPT-6.3 Astra | astra-qm | astra-codex | 80.8% / 87.8% | -7.1 [-15.4, +0.6] | -13.5 | 52 (0) | 0.1231 | 0.1231 | 0.0262 | 0.1048 | 13.5% [6.4%, 21.4%] | 1.20x [1.06x, 1.37x] | inconclusive |

### Power
- astra-pi vs astra-codex: at alpha 0.05: with 52 pairs in 52 clusters, a two-sided 0.05 test has 80% power for an absolute change of about 0.0915; the observed delta is at least that size; at the first Holm step (alpha 0.0125): minimum detectable difference about +10.9 points.
- astra-hermes vs astra-codex: at alpha 0.05: with 52 pairs in 52 clusters, a two-sided 0.05 test has 80% power for an absolute change of about 0.1114; the observed delta is at least that size; at the first Holm step (alpha 0.0125): minimum detectable difference about +13.3 points.
- astra-openclaw vs astra-codex: at alpha 0.05: with 51 pairs in 51 clusters, a two-sided 0.05 test has 80% power for an absolute change of about 0.1217; the observed delta is at least that size; at the first Holm step (alpha 0.0125): minimum detectable difference about +14.5 points.
- astra-qm vs astra-codex: at alpha 0.05: with 52 pairs in 52 clusters, a two-sided 0.05 test has 80% power for an absolute change of about 0.1128; the observed delta is below that size, so a null result here is not evidence of no effect; at the first Holm step (alpha 0.0125): minimum detectable difference about +13.4 points.

## Noise: rerun flip and harness flip per model

Rerun flip: how often two attempts of the same harness disagree on a task. Harness flip: how often one attempt each of two harnesses disagree. Harness flip above rerun flip is disagreement the harness adds.

| Model | Rerun flip [95% CI] (tasks) | Harness flip [95% CI] (tasks) | Harness minus rerun |
|---|---|---|---|
| GPT-6.3 Astra | 9.0% [5.6%, 12.8%] (52) | 13.7% [8.7%, 18.9%] (52) | +4.7 |

## Drift: home cell attempt 2 minus attempt 1

Attempt 2 of each home cell runs interleaved with the main stage. Flagged when the difference is larger than the preregistered threshold (+10.0 points).

| Model | Home cell | Attempt 1 / attempt 2 | Difference [95% CI] | Tasks | Flag |
|---|---|---|---|---|---|
| GPT-6.3 Astra | astra-codex | 92.3% / 88.5% | -3.8 [-9.6, +0.0] | 52 | within threshold |

## Reliability and exclusions per cell

| Cell | k | pass^k [95% CI] | pass@k [95% CI] | Rerun flip [95% CI] | Tasks / scored trials | Excluded (model / infra / exam) | Harness errors as fails | Lookups as fails | Cap stops | Unstarted | USD total |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Codex | 3 | 82.4% [70.6%, 92.2%] | 92.2% [84.3%, 98.0%] | 6.4% [1.3%, 11.5%] | 52 / 155 | 0 / 1 / 0 | 4 | 0 | 0 | 0 | $103.4944 metered + $5.4250 reserved |
| Pi | 3 | 64.0% [50.0%, 78.0%] | 86.0% [76.0%, 94.0%] | 14.1% [7.7%, 21.8%] | 52 / 154 | 0 / 2 / 0 | 0 | 0 | 0 | 0 | $90.2251 metered + $99.3105 reserved |
| Hermes | 3 | 69.2% [55.8%, 80.8%] | 80.8% [69.2%, 90.4%] | 7.7% [2.6%, 14.1%] | 52 / 156 | 0 / 0 / 0 | 3 | 0 | 0 | 0 | $137.6534 metered + $0.0000 reserved |
| OpenClaw | 3 | 70.0% [56.0%, 82.0%] | 82.0% [70.0%, 92.0%] | 7.8% [2.6%, 14.4%] | 51 / 152 | 0 / 4 / 0 | 3 | 0 | 0 | 0 | $127.5847 metered + $5.4690 reserved |
| QM | 3 | 72.5% [60.8%, 84.3%] | 86.3% [76.5%, 94.1%] | 9.0% [3.8%, 15.4%] | 52 / 155 | 0 / 1 / 0 | 2 | 0 | 0 | 0 | $113.2018 metered + $12.1251 reserved |

## Tasks dropped from pairs
- astra-openclaw vs astra-codex: build-cython-ext (no scored attempt in astra-openclaw)
