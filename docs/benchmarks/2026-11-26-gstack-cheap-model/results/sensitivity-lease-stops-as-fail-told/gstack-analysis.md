# gstack lift analysis: gstack-cheap-model-2026-11, arm told

Method: per task and harness, the mean pass of each side's scored trials; differences pooled over the harnesses (a stratum) with runner/stats/paired.ts clusteredPairedDelta clustered by task: task-clustered bootstrap 95% intervals and task-level sign-flip p. Seed 7, 10000 draws, alpha 0.05. Scoring: a trial passes when its verifier reward is 1 (grade pass) with no consent violation; harness_error is a fail, and so is an agent timeout whatever its grade; model_error, infra_error and exam_fault are excluded, counted per cell, and drop only their own side: the other side of the task keeps its scored trials, and a task and harness leaves a comparison only when a side has no scored trial there; a confirmed answer-key lookup is a fail. Holm over 3 lifts; Holm over 2 lift differences (primary); Holm over 2 reach-frontier non-inferiority p at 10 points and separately over their superiority p. MDD: the run's own minimum detectable difference at 80% power, from the comparison's cluster-robust standard error (runner/stats/paired.ts powerNote), at alpha and at the first Holm step of its family. Untested: a comparison with fewer than 10 paired tasks is not tested and counts as p = 1 in its Holm family. No ranks.

## Lift per model: gstack told minus no gstack

Percentage points, pooled over the harnesses. Holm across the models.

| Model | No gstack | gstack | Lift [95% CI] | Tasks better / worse / same | p | Holm p | MDD (first Holm step) | Cost-per-solve ratio [95% CI] | Reading |
|---|---|---|---|---|---|---|---|---|---|
| particle-1 | 54.5% (52 tasks, 305 trials) | 57.5% (52 tasks, 305 trials) | +3.0 [-2.2, +8.7] | 17 / 13 / 22 | 0.3249 | 0.9746 | +8.0 (+9.2) | 1.01x [0.84x, 1.19x] | **no measurable difference** |
| Opus 5.5 | 76.6% (52 tasks, 312 trials) | 75.6% (52 tasks, 307 trials) | -1.0 [-4.2, +2.2] | 6 / 9 / 37 | 0.7036 | 1.0000 | +4.7 (+5.4) | 1.28x [1.08x, 1.54x] | **no measurable difference** |
| GPT-6.2 Sol | 74.0% (52 tasks, 309 trials) | 73.1% (52 tasks, 310 trials) | -1.0 [-4.5, +2.7] | 10 / 11 / 31 | 0.6672 | 1.0000 | +5.2 (+6.0) | 1.24x [1.16x, 1.33x] | **no measurable difference** |

## Lift difference: particle-1's lift minus each frontier model's (primary)

Per task and harness from the four cells. Holm across the frontier models. Primary only when the preregistered MDD is at most 10 points.

| Comparison | Difference [95% CI] | Tasks better / worse / same | p | Holm p | MDD (first Holm step) | Reading |
|---|---|---|---|---|---|---|
| lift difference p1 minus opus | +4.0 [-2.1, +9.9] | 21 / 14 / 17 | 0.2277 | 0.4554 | +8.7 (+9.6) | **no measurable difference** |
| lift difference p1 minus sol | +4.0 [-2.4, +10.7] | 21 / 16 / 15 | 0.2716 | 0.4554 | +9.5 (+10.4) | **no measurable difference** |

## Reach frontier: particle-1 with gstack against each frontier model without

One-sided non-inferiority at 10 points and superiority, each Holm across the frontier models. Same harness, pooled.

| Comparison | Frontier, no gstack | Target, gstack | Difference [95% CI] | 90% lower bound | Tasks better / worse / same | Holm non-inferiority p | Holm superiority p | Cost-per-solve ratio [95% CI] | Reading |
|---|---|---|---|---|---|---|---|---|---|
| p1 with gstack vs opus without | 76.6% (52 tasks, 312 trials) | 57.5% (52 tasks, 305 trials) | -19.1 [-30.1, -7.7] | -28.4 | 8 / 35 / 9 | 1.0000 | 1.0000 | 0.31x [0.22x, 0.45x] | **not shown** |
| p1 with gstack vs sol without | 74.0% (52 tasks, 309 trials) | 57.5% (52 tasks, 305 trials) | -16.5 [-28.5, -4.5] | -26.6 | 9 / 34 / 9 | 1.0000 | 1.0000 | 0.59x [0.43x, 0.80x] | **not shown** |

## Per-harness readings (secondary, no test)

| Comparison | Harness | Side A / side B (the two lifts for a lift difference) | Difference [95% CI] | Tasks better / worse / same |
|---|---|---|---|---|
| lift p1 | hermes | 59.6% / 62.5% | +2.9 [-3.8, +9.6] | 13 / 9 / 30 |
| lift p1 | openclaw | 49.4% / 52.6% | +3.2 [-5.4, +11.9] | 16 / 14 / 22 |
| lift opus | hermes | 80.1% / 77.6% | -2.6 [-8.3, +3.2] | 5 / 9 / 38 |
| lift opus | openclaw | 73.1% / 73.7% | +0.6 [-3.2, +4.5] | 5 / 4 / 43 |
| lift sol | hermes | 75.0% / 75.6% | +0.6 [-4.2, +5.8] | 6 / 6 / 40 |
| lift sol | openclaw | 73.1% / 70.5% | -2.6 [-8.3, +3.2] | 5 / 9 / 38 |
| lift difference p1 minus opus | hermes | -2.6% / 2.9% | +5.4 [-3.2, +14.1] | 17 / 13 / 22 |
| lift difference p1 minus opus | openclaw | 0.6% / 3.2% | +2.6 [-6.4, +11.5] | 19 / 16 / 17 |
| lift difference p1 minus sol | hermes | 0.6% / 2.9% | +2.2 [-5.8, +10.3] | 12 / 12 / 28 |
| lift difference p1 minus sol | openclaw | -2.6% / 3.2% | +5.8 [-3.5, +15.4] | 18 / 13 / 21 |
| p1 with gstack vs opus without | hermes | 80.1% / 62.5% | -17.6 [-30.4, -4.8] | 8 / 25 / 19 |
| p1 with gstack vs opus without | openclaw | 73.1% / 52.6% | -20.5 [-32.7, -8.3] | 6 / 26 / 20 |
| p1 with gstack vs sol without | hermes | 75.0% / 62.5% | -12.5 [-26.3, +1.6] | 7 / 19 / 26 |
| p1 with gstack vs sol without | openclaw | 73.1% / 52.6% | -20.5 [-33.3, -7.7] | 7 / 26 / 19 |

## Cells

| Cell | Model | Harness | Arm | Pass rate [95% CI] (tasks / scored trials) | Excluded (model / infra / exam) | Harness errors as fails | Unstarted | Metered USD |
|---|---|---|---|---|---|---|---|---|
| opus-hermes-none | Opus 5.5 | hermes | none | 80.1% [70.5%, 89.1%] (52 / 156) | 0 / 0 / 0 | 14 | 0 | $98.2359 |
| opus-hermes-told | Opus 5.5 | hermes | told | 77.6% [67.3%, 86.5%] (52 / 153) | 0 / 3 / 0 | 15 | 0 | $132.1584 |
| opus-openclaw-none | Opus 5.5 | openclaw | none | 73.1% [61.5%, 83.3%] (52 / 156) | 0 / 0 / 0 | 15 | 0 | $113.0225 |
| opus-openclaw-told | Opus 5.5 | openclaw | told | 73.7% [61.5%, 84.6%] (52 / 154) | 0 / 2 / 0 | 14 | 0 | $129.5378 |
| sol-hermes-none | GPT-6.2 Sol | hermes | none | 75.0% [64.7%, 84.6%] (52 / 154) | 0 / 2 / 0 | 3 | 0 | $59.7239 |
| sol-hermes-told | GPT-6.2 Sol | hermes | told | 75.6% [64.7%, 85.9%] (52 / 154) | 0 / 2 / 0 | 3 | 0 | $72.8007 |
| sol-openclaw-none | GPT-6.2 Sol | openclaw | none | 73.1% [62.2%, 83.3%] (52 / 155) | 0 / 1 / 0 | 7 | 0 | $46.9217 |
| sol-openclaw-told | GPT-6.2 Sol | openclaw | told | 70.5% [59.0%, 81.4%] (52 / 156) | 0 / 0 / 0 | 1 | 0 | $58.3936 |
| p1-hermes-none | particle-1 | hermes | none | 59.6% [48.7%, 69.9%] (52 / 156) | 0 / 0 / 0 | 0 | 0 | $24.2562 |
| p1-hermes-told | particle-1 | hermes | told | 62.5% [51.9%, 72.4%] (52 / 151) | 0 / 5 / 0 | 1 | 0 | $24.7551 |
| p1-openclaw-none | particle-1 | openclaw | none | 49.4% [38.5%, 59.9%] (52 / 149) | 0 / 7 / 0 | 0 | 0 | $21.8239 |
| p1-openclaw-told | particle-1 | openclaw | told | 52.6% [41.7%, 63.5%] (52 / 154) | 0 / 2 / 0 | 0 | 0 | $23.8346 |
