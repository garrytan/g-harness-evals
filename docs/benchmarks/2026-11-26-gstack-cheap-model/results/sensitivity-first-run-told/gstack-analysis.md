# gstack lift analysis: gstack-cheap-model-2026-11, arm told

Method: per task and harness, the mean pass of each side's scored trials; differences pooled over the harnesses (a stratum) with runner/stats/paired.ts clusteredPairedDelta clustered by task: task-clustered bootstrap 95% intervals and task-level sign-flip p. Seed 7, 10000 draws, alpha 0.05. Scoring: a trial passes when its verifier reward is 1 (grade pass) with no consent violation; harness_error is a fail, and so is an agent timeout whatever its grade; model_error, infra_error and exam_fault are excluded, counted per cell, and drop only their own side: the other side of the task keeps its scored trials, and a task and harness leaves a comparison only when a side has no scored trial there; a confirmed answer-key lookup is a fail. Holm over 3 lifts; Holm over 2 lift differences (primary); Holm over 2 reach-frontier non-inferiority p at 10 points and separately over their superiority p. MDD: the run's own minimum detectable difference at 80% power, from the comparison's cluster-robust standard error (runner/stats/paired.ts powerNote), at alpha and at the first Holm step of its family. Untested: a comparison with fewer than 10 paired tasks is not tested and counts as p = 1 in its Holm family. No ranks.

## Lift per model: gstack told minus no gstack

Percentage points, pooled over the harnesses. Holm across the models.

| Model | No gstack | gstack | Lift [95% CI] | Tasks better / worse / same | p | Holm p | MDD (first Holm step) | Cost-per-solve ratio [95% CI] | Reading |
|---|---|---|---|---|---|---|---|---|---|
| particle-1 | 58.3% (52 tasks, 229 trials) | 65.7% (52 tasks, 232 trials) | +7.4 [+1.8, +13.3] | 17 / 7 / 28 | 0.0219 | 0.0657 | +8.4 (+9.7) | 0.99x [0.78x, 1.26x] | **no measurable difference** |
| Opus 5.5 | 76.6% (52 tasks, 312 trials) | 75.6% (52 tasks, 307 trials) | -1.0 [-4.2, +2.2] | 6 / 9 / 37 | 0.7036 | 0.8575 | +4.7 (+5.4) | 1.28x [1.08x, 1.54x] | **no measurable difference** |
| GPT-6.2 Sol | 74.7% (52 tasks, 307 trials) | 73.1% (52 tasks, 310 trials) | -1.6 [-5.0, +1.9] | 8 / 11 / 33 | 0.4288 | 0.8575 | +5.0 (+5.8) | 1.24x [1.16x, 1.33x] | **no measurable difference** |

## Lift difference: particle-1's lift minus each frontier model's (primary)

Per task and harness from the four cells. Holm across the frontier models. Primary only when the preregistered MDD is at most 10 points.

| Comparison | Difference [95% CI] | Tasks better / worse / same | p | Holm p | MDD (first Holm step) | Reading |
|---|---|---|---|---|---|---|
| lift difference p1 minus opus | +8.3 [+2.2, +14.3] | 22 / 8 / 22 | 0.0116 | 0.0232 | +8.6 (+9.4) | **larger lift for particle-1** |
| lift difference p1 minus sol | +9.0 [+1.8, +16.5] | 21 / 10 / 21 | 0.0241 | 0.0241 | +10.7 (+11.7) over the limit | **larger lift for particle-1** |

## Reach frontier: particle-1 with gstack against each frontier model without

One-sided non-inferiority at 10 points and superiority, each Holm across the frontier models. Same harness, pooled.

| Comparison | Frontier, no gstack | Target, gstack | Difference [95% CI] | 90% lower bound | Tasks better / worse / same | Holm non-inferiority p | Holm superiority p | Cost-per-solve ratio [95% CI] | Reading |
|---|---|---|---|---|---|---|---|---|---|
| p1 with gstack vs opus without | 76.6% (52 tasks, 312 trials) | 65.7% (52 tasks, 232 trials) | -10.9 [-22.3, +0.6] | -20.5 | 10 / 22 / 20 | 0.8559 | 1.0000 | 0.32x [0.22x, 0.46x] | **not shown** |
| p1 with gstack vs sol without | 74.7% (52 tasks, 307 trials) | 65.7% (52 tasks, 232 trials) | -9.0 [-21.3, +3.4] | -19.4 | 11 / 22 / 19 | 0.8559 | 1.0000 | 0.60x [0.44x, 0.81x] | **not shown** |

## Per-harness readings (secondary, no test)

| Comparison | Harness | Side A / side B (the two lifts for a lift difference) | Difference [95% CI] | Tasks better / worse / same |
|---|---|---|---|---|
| lift p1 | hermes | 62.8% / 72.1% | +9.3 [+0.3, +17.9] | 15 / 5 / 32 |
| lift p1 | openclaw | 53.8% / 59.3% | +5.4 [-3.5, +14.4] | 13 / 8 / 31 |
| lift opus | hermes | 80.1% / 77.6% | -2.6 [-8.3, +3.2] | 5 / 9 / 38 |
| lift opus | openclaw | 73.1% / 73.7% | +0.6 [-3.2, +4.5] | 5 / 4 / 43 |
| lift sol | hermes | 76.3% / 75.6% | -0.6 [-5.1, +4.2] | 4 / 6 / 42 |
| lift sol | openclaw | 73.1% / 70.5% | -2.6 [-8.3, +3.2] | 5 / 9 / 38 |
| lift difference p1 minus opus | hermes | -2.6% / 9.3% | +11.9 [+1.3, +22.1] | 18 / 8 / 26 |
| lift difference p1 minus opus | openclaw | 0.6% / 5.4% | +4.8 [-4.8, +14.4] | 17 / 10 / 25 |
| lift difference p1 minus sol | hermes | -0.6% / 9.3% | +9.9 [-0.6, +20.2] | 15 / 8 / 29 |
| lift difference p1 minus sol | openclaw | -2.6% / 5.4% | +8.0 [-1.6, +17.9] | 17 / 10 / 25 |
| p1 with gstack vs opus without | hermes | 80.1% / 72.1% | -8.0 [-21.2, +5.1] | 11 / 16 / 25 |
| p1 with gstack vs opus without | openclaw | 73.1% / 59.3% | -13.8 [-26.3, -1.9] | 7 / 18 / 27 |
| p1 with gstack vs sol without | hermes | 76.3% / 72.1% | -4.2 [-18.9, +10.6] | 13 / 15 / 24 |
| p1 with gstack vs sol without | openclaw | 73.1% / 59.3% | -13.8 [-26.9, -1.0] | 7 / 18 / 27 |

## Cells

| Cell | Model | Harness | Arm | Pass rate [95% CI] (tasks / scored trials) | Excluded (model / infra / exam) | Harness errors as fails | Unstarted | Metered USD |
|---|---|---|---|---|---|---|---|---|
| opus-hermes-none | Opus 5.5 | hermes | none | 80.1% [70.5%, 89.1%] (52 / 156) | 0 / 0 / 0 | 14 | 0 | $98.2359 |
| opus-hermes-told | Opus 5.5 | hermes | told | 77.6% [67.3%, 86.5%] (52 / 153) | 0 / 3 / 0 | 15 | 0 | $132.1584 |
| opus-openclaw-none | Opus 5.5 | openclaw | none | 73.1% [61.5%, 83.3%] (52 / 156) | 0 / 0 / 0 | 15 | 0 | $113.0225 |
| opus-openclaw-told | Opus 5.5 | openclaw | told | 73.7% [61.5%, 84.6%] (52 / 154) | 0 / 2 / 0 | 14 | 0 | $129.5378 |
| sol-hermes-none | GPT-6.2 Sol | hermes | none | 76.3% [66.0%, 85.9%] (52 / 152) | 2 / 2 / 0 | 3 | 0 | $59.7239 |
| sol-hermes-told | GPT-6.2 Sol | hermes | told | 75.6% [64.7%, 85.9%] (52 / 154) | 0 / 2 / 0 | 3 | 0 | $72.8007 |
| sol-openclaw-none | GPT-6.2 Sol | openclaw | none | 73.1% [62.2%, 83.3%] (52 / 155) | 0 / 1 / 0 | 7 | 0 | $46.9217 |
| sol-openclaw-told | GPT-6.2 Sol | openclaw | told | 70.5% [59.0%, 81.4%] (52 / 156) | 0 / 0 / 0 | 1 | 0 | $58.3936 |
| p1-hermes-none | particle-1 | hermes | none | 62.8% [51.3%, 73.7%] (52 / 113) | 43 / 0 / 0 | 0 | 0 | $18.8681 |
| p1-hermes-told | particle-1 | hermes | told | 72.1% [60.6%, 82.7%] (52 / 100) | 55 / 1 / 0 | 0 | 0 | $18.8613 |
| p1-openclaw-none | particle-1 | openclaw | none | 53.8% [42.0%, 65.7%] (52 / 116) | 40 / 0 / 0 | 0 | 0 | $18.8620 |
| p1-openclaw-told | particle-1 | openclaw | told | 59.3% [47.4%, 70.8%] (52 / 132) | 24 / 0 / 0 | 0 | 0 | $22.8577 |
