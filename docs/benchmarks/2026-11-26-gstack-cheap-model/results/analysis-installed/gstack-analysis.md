# gstack lift analysis: gstack-cheap-model-2026-11, arm installed

Method: per task and harness, the mean pass of each side's scored trials; differences pooled over the harnesses (a stratum) with runner/stats/paired.ts clusteredPairedDelta clustered by task: task-clustered bootstrap 95% intervals and task-level sign-flip p. Seed 7, 10000 draws, alpha 0.05. Scoring: a trial passes when its verifier reward is 1 (grade pass) with no consent violation; harness_error is a fail, and so is an agent timeout whatever its grade; model_error, infra_error and exam_fault are excluded, counted per cell, and drop only their own side: the other side of the task keeps its scored trials, and a task and harness leaves a comparison only when a side has no scored trial there; a confirmed answer-key lookup is a fail. Holm over 3 lifts; Holm over 2 lift differences (primary); Holm over 2 reach-frontier non-inferiority p at 10 points and separately over their superiority p. MDD: the run's own minimum detectable difference at 80% power, from the comparison's cluster-robust standard error (runner/stats/paired.ts powerNote), at alpha and at the first Holm step of its family. Untested: a comparison with fewer than 10 paired tasks is not tested and counts as p = 1 in its Holm family. No ranks.

## Lift per model: gstack installed minus no gstack

Percentage points, pooled over the harnesses. Holm across the models.

| Model | No gstack | gstack | Lift [95% CI] | Tasks better / worse / same | p | Holm p | MDD (first Holm step) | Cost-per-solve ratio [95% CI] | Reading |
|---|---|---|---|---|---|---|---|---|---|
| particle-1 | 58.7% (52 tasks, 282 trials) | 59.5% (52 tasks, 292 trials) | +0.8 [-4.3, +6.1] | 15 / 15 / 22 | 0.8062 | 1.0000 | +7.5 (+8.6) | 0.93x [0.79x, 1.12x] | **no measurable difference** |
| Opus 5.5 | 76.6% (52 tasks, 312 trials) | 79.0% (52 tasks, 308 trials) | +2.4 [-1.0, +5.9] | 10 / 5 / 37 | 0.2040 | 0.6119 | +4.8 (+5.6) | 0.96x [0.85x, 1.10x] | **no measurable difference** |
| GPT-6.2 Sol | 74.7% (52 tasks, 307 trials) | 74.7% (52 tasks, 308 trials) | +0.0 [-2.6, +2.9] | 5 / 7 / 40 | 1.0000 | 1.0000 | +4.1 (+4.7) | 1.05x [0.97x, 1.14x] | **no measurable difference** |

## Lift difference: particle-1's lift minus each frontier model's (primary)

Per task and harness from the four cells. Holm across the frontier models. Primary only when the preregistered MDD is at most 10 points.

| Comparison | Difference [95% CI] | Tasks better / worse / same | p | Holm p | MDD (first Holm step) | Reading |
|---|---|---|---|---|---|---|
| lift difference p1 minus opus | -1.6 [-7.7, +4.5] | 16 / 20 / 16 | 0.6473 | 1.0000 | +8.7 (+9.6) | **no measurable difference** |
| lift difference p1 minus sol | +0.8 [-5.4, +6.9] | 17 / 15 / 20 | 0.8449 | 1.0000 | +9.0 (+9.9) | **no measurable difference** |

## Reach frontier: particle-1 with gstack against each frontier model without

One-sided non-inferiority at 10 points and superiority, each Holm across the frontier models. Same harness, pooled.

| Comparison | Frontier, no gstack | Target, gstack | Difference [95% CI] | 90% lower bound | Tasks better / worse / same | Holm non-inferiority p | Holm superiority p | Cost-per-solve ratio [95% CI] | Reading |
|---|---|---|---|---|---|---|---|---|---|
| p1 with gstack vs opus without | 76.6% (52 tasks, 312 trials) | 59.5% (52 tasks, 292 trials) | -17.1 [-27.7, -6.4] | -26.0 | 6 / 27 / 19 | 1.0000 | 1.0000 | 0.29x [0.21x, 0.42x] | **not shown** |
| p1 with gstack vs sol without | 74.7% (52 tasks, 307 trials) | 59.5% (52 tasks, 292 trials) | -15.2 [-27.2, -3.2] | -25.3 | 11 / 24 / 17 | 1.0000 | 1.0000 | 0.55x [0.40x, 0.74x] | **not shown** |

## Per-harness readings (secondary, no test)

| Comparison | Harness | Side A / side B (the two lifts for a lift difference) | Difference [95% CI] | Tasks better / worse / same |
|---|---|---|---|---|
| lift p1 | hermes | 62.5% / 56.7% | -5.8 [-13.8, +2.2] | 7 / 14 / 31 |
| lift p1 | openclaw | 54.8% / 62.2% | +7.4 [-1.0, +16.3] | 12 / 8 / 32 |
| lift opus | hermes | 80.1% / 82.4% | +2.2 [-2.2, +7.1] | 7 / 4 / 41 |
| lift opus | openclaw | 73.1% / 75.6% | +2.6 [-1.3, +7.1] | 6 / 3 / 43 |
| lift sol | hermes | 76.3% / 76.3% | +0.0 [-3.2, +3.8] | 2 / 3 / 47 |
| lift sol | openclaw | 73.1% / 73.1% | +0.0 [-3.8, +3.8] | 5 / 5 / 42 |
| lift difference p1 minus opus | hermes | 2.2% / -5.8% | -8.0 [-17.9, +1.6] | 9 / 17 / 26 |
| lift difference p1 minus opus | openclaw | 2.6% / 7.4% | +4.8 [-3.8, +13.8] | 13 / 10 / 29 |
| lift difference p1 minus sol | hermes | 0.0% / -5.8% | -5.8 [-15.1, +3.2] | 9 / 12 / 31 |
| lift difference p1 minus sol | openclaw | 0.0% / 7.4% | +7.4 [-2.6, +17.0] | 14 / 9 / 29 |
| p1 with gstack vs opus without | hermes | 80.1% / 56.7% | -23.4 [-35.6, -11.2] | 7 / 24 / 21 |
| p1 with gstack vs opus without | openclaw | 73.1% / 62.2% | -10.9 [-23.1, +0.6] | 6 / 16 / 30 |
| p1 with gstack vs sol without | hermes | 76.3% / 56.7% | -19.6 [-33.3, -5.4] | 8 / 23 / 21 |
| p1 with gstack vs sol without | openclaw | 73.1% / 62.2% | -10.9 [-23.1, +1.3] | 8 / 16 / 28 |

## Cells

| Cell | Model | Harness | Arm | Pass rate [95% CI] (tasks / scored trials) | Excluded (model / infra / exam) | Harness errors as fails | Unstarted | Metered USD |
|---|---|---|---|---|---|---|---|---|
| opus-hermes-none | Opus 5.5 | hermes | none | 80.1% [70.5%, 89.1%] (52 / 156) | 0 / 0 / 0 | 14 | 0 | $98.2359 |
| opus-hermes-installed | Opus 5.5 | hermes | installed | 82.4% [73.4%, 90.7%] (52 / 154) | 0 / 2 / 0 | 13 | 0 | $102.6780 |
| opus-openclaw-none | Opus 5.5 | openclaw | none | 73.1% [61.5%, 83.3%] (52 / 156) | 0 / 0 / 0 | 15 | 0 | $113.0225 |
| opus-openclaw-installed | Opus 5.5 | openclaw | installed | 75.6% [64.1%, 85.9%] (52 / 154) | 1 / 1 / 0 | 13 | 0 | $104.8551 |
| sol-hermes-none | GPT-6.2 Sol | hermes | none | 76.3% [66.0%, 85.9%] (52 / 152) | 2 / 2 / 0 | 3 | 0 | $59.7239 |
| sol-hermes-installed | GPT-6.2 Sol | hermes | installed | 76.3% [65.4%, 86.5%] (52 / 152) | 0 / 4 / 0 | 3 | 0 | $60.2543 |
| sol-openclaw-none | GPT-6.2 Sol | openclaw | none | 73.1% [62.2%, 83.3%] (52 / 155) | 0 / 1 / 0 | 7 | 0 | $46.9217 |
| sol-openclaw-installed | GPT-6.2 Sol | openclaw | installed | 73.1% [61.5%, 84.0%] (52 / 156) | 0 / 0 / 0 | 7 | 0 | $52.0804 |
| p1-hermes-none | particle-1 | hermes | none | 62.5% [51.3%, 73.1%] (52 / 147) | 9 / 0 / 0 | 0 | 0 | $24.2562 |
| p1-hermes-installed | particle-1 | hermes | installed | 56.7% [44.9%, 68.3%] (52 / 140) | 13 / 3 / 0 | 5 | 0 | $24.4672 |
| p1-openclaw-none | particle-1 | openclaw | none | 54.8% [42.9%, 66.7%] (52 / 135) | 14 / 7 / 0 | 0 | 0 | $21.8239 |
| p1-openclaw-installed | particle-1 | openclaw | installed | 62.2% [50.0%, 73.7%] (52 / 152) | 4 / 0 / 0 | 0 | 0 | $19.7622 |
