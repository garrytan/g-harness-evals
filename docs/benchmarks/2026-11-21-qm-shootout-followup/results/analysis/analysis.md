# frontier-shootout-2026-11-qm: QM against the shootout's harnesses on the same model

d is QM's pass rate minus the comparator harnesses' (each harness counted the same), per task, in points, with its 95% task-bootstrap interval. Labels and tests are shootout.ts's (the shootout's amendment 27). "Without stops" leaves out the trials with a provider safety-filter stop.

## Decisions (what each result changes)

| Model | Role | Reading | d [95% CI] | Cost per solve, QM over the three | Outcome | Ranking row | Note |
|---|---|---|---|---|---|---|---|
| Claude Opus 5.5 | primary | within 10 points | +3.4 [+0.0, +6.8] | 1.10x [0.99, 1.22] | rows, no recommendation | yes |  |
| Gemini 4 Carbon | secondary | left out: Carbon in QM couldn't be supplied at the plan's limits on 2026-11-27: both pilots failed the supply check (429s on 18% and 32% of requests against a 5% limit), so it was left out as the plan says (amendment 1). This says nothing about how well Carbon does in QM. |  |  | left out | no | QM reaches Carbon through OpenRouter; the other harnesses called Google's API directly |
| GPT-6.2 Sol | within_qm | n/a |  |  | within QM only | no | GPT-6.2 Sol, a different model from the shootout's GPT-6.1 Sol rows |

## Calls

### Claude Opus 5.5: QM against the mean of the three harnesses

| Call | Harnesses | Tasks | QM / comparators | d [95% CI] | Smallest detectable (alpha / first Holm step) | Holm p: difference / within 10 | Label | Label without stops | Cost per solve, QM over comparators |
|---|---|---|---|---|---|---|---|---|---|
| opus/qm-vs-mean | hermes, openclaw, pi | 52 | 82.7% / 79.3% | +3.4 [+0.0, +6.8] | 4.9 / 4.9 | 0.074893 / 0.0001 | within 10 points | better, by less than 10 | 1.10x [0.99, 1.22] |

## Per-harness readings (Holm within each model)

### Claude Opus 5.5: QM against each harness

| Call | Harnesses | Tasks | QM / comparators | d [95% CI] | Smallest detectable (alpha / first Holm step) | Holm p: difference / within 10 | Label | Label without stops | Cost per solve, QM over comparators |
|---|---|---|---|---|---|---|---|---|---|
| opus/qm-vs-hermes | hermes | 52 | 82.7% / 82.1% | +0.6 [-5.1, +5.8] | 7.9 / 9.1 | 1 / 0.0003 | within 10 points, no measurable difference | within 10 points, no measurable difference | 1.10x [0.87, 1.44] |
| opus/qm-vs-openclaw | openclaw | 52 | 82.7% / 75.6% | +7.0 [+0.6, +14.7] | 10.4 / 12.0 | 0.258874 / 0.0003 | within 10 points | within 10 points | 0.90x [0.75, 1.03] |
| opus/qm-vs-pi | pi | 52 | 82.7% / 80.1% | +2.6 [-1.3, +7.0] | 6.2 / 7.2 | 0.806719 / 0.0003 | within 10 points, no measurable difference | within 10 points, no measurable difference | 1.40x [1.13, 1.72] |

## Descriptive, no test

| Reading | Tasks | QM / other | d [95% CI] | Cost per solve ratio |
|---|---|---|---|---|
| opus/qm-vs-claude-code | 52 | 82.7% / 85.3% | -2.6 [-9.0, +3.2] | 1.22x [0.98, 1.52] |
| sol62-minus-opus/qm | 52 | 77.6% / 82.7% | -5.1 [-16.0, +6.4] | 0.35x [0.27, 0.50] |

## Which shootout rows QM changes

QM's place among the three harnesses on each model is its per-harness labels above; no rank is computed and no shootout label changes.

- Claude Opus 5.5: against hermes within 10 points, no measurable difference (+0.6 [-5.1, +5.8]); against openclaw within 10 points (+7.0 [+0.6, +14.7]); against pi within 10 points, no measurable difference (+2.6 [-1.3, +7.0]). Pass rates: qm 82.7% [73.1%, 91.0%], hermes 82.1% [72.4%, 91.0%], openclaw 75.6% [64.1%, 85.9%], pi 80.1% [69.9%, 89.1%].

## Cells

| Cell | Model | Pass rate [95% CI] | Scored / recorded | Left out (class: trials) | Timeouts (share, passed) | Harness errors | Safety stops (share) | Spend | Cost per solve [95% CI] | Median minutes |
|---|---|---|---|---|---|---|---|---|---|---|
| qm-opus | Claude Opus 5.5 | 82.7% [73.1%, 91.0%] | 156 / 156 | none | 11 (7.0%, 4) | 14 | 14 (9.0%) | $98.25 | $0.76 [$0.48, $1.11] | 3.6 |
| opus-hermes | Claude Opus 5.5 | 82.1% [72.4%, 91.0%] | 156 / 156 | none | 12 (7.7%, 2) | 11 | 10 (6.4%) | $88.28 | $0.69 [$0.42, $1.08] | 7.9 |
| opus-openclaw | Claude Opus 5.5 | 75.6% [64.1%, 85.9%] | 156 / 156 | none | 6 (3.9%, 1) | 15 | 14 (9.0%) | $100.03 | $0.85 [$0.57, $1.21] | 5.1 |
| opus-pi | Claude Opus 5.5 | 80.1% [69.9%, 89.1%] | 156 / 156 | none | 12 (7.7%, 2) | 0 | 15 (9.6%) | $68.22 | $0.55 [$0.33, $0.84] | 3.3 |
| opus-claude-code | Claude Opus 5.5 | 85.3% [76.3%, 92.9%] | 156 / 156 | none | 8 (5.1%, 1) | 9 | 10 (6.4%) | $82.96 | $0.62 [$0.41, $0.89] | 4.1 |
| carbon-hermes | Gemini 4 Carbon | 46.8% [35.9%, 57.7%] | 156 / 156 | none | 77 (49.4%, 13) | 12 | 13 (8.3%) | $125.61 | $1.72 [$1.33, $2.30] | 20.4 |
| carbon-openclaw | Gemini 4 Carbon | 41.0% [29.5%, 52.6%] | 156 / 156 | none | 84 (53.8%, 22) | 24 | 26 (16.7%) | $145.46 | $2.27 [$1.70, $3.19] | 17.3 |
| carbon-pi | Gemini 4 Carbon | 57.1% [45.5%, 67.9%] | 156 / 156 | none | 55 (35.3%, 11) | 1 | 17 (10.9%) | $141.30 | $1.59 [$1.27, $2.02] | 16 |
| carbon-gemini-cli | Gemini 4 Carbon | 57.1% [46.2%, 67.9%] | 156 / 156 | none | 64 (41.0%, 20) | 5 | 12 (7.7%) | $141.67 | $1.59 [$1.25, $2.05] | 15.8 |
| qm-sol | GPT-6.2 Sol | 77.6% [67.3%, 87.2%] | 156 / 156 | none | 0 (0.0%, 0) | 3 | 3 (1.9%) | $32.21 | $0.27 [$0.21, $0.34] | 3.9 |
