# qm-s1-edition analysis

**Verdict: CUT.** Why: the pooled sign-flip p is 0.0955, not below 0.05.

Task success, edition minus plain, in points. Task-clustered bootstrap 95 percent intervals and two-sided sign-flip p over tasks, 10000 draws, seed 7. 1776 trials from 1776 records (0 reruns).

## Primary: edition minus plain

Decides the verdict.

| Model | Tasks | plain | edition | Difference | Interval | p |
|---|---:|---:|---:|---:|---|---:|
| anthropic:claude-opus-5-5 | 24 | 54.4 | 58.8 | 4.4 | [-1.2, 10.0] | 0.1702 |
| openai:gpt-6.1-sol | 24 | 53.0 | 55.3 | 2.3 | [-0.9, 5.8] | 0.2413 |
| pooled | 24 | 53.7 | 57.1 | 3.4 | [-0.2, 6.8] | 0.0955 |

## By family: review

Descriptive.

| Model | Tasks | plain | edition | Difference | Interval | p |
|---|---:|---:|---:|---:|---|---:|
| anthropic:claude-opus-5-5 | 24 | 54.4 | 58.8 | 4.4 | [-1.2, 10.0] | 0.1702 |
| openai:gpt-6.1-sol | 24 | 53.0 | 55.3 | 2.3 | [-0.9, 5.8] | 0.2413 |
| pooled | 24 | 53.7 | 57.1 | 3.4 | [-0.2, 6.8] | 0.0955 |

## Forced exposure minus plain

Descriptive, outside the win rule.

| Model | Tasks | plain | forced | Difference | Interval | p |
|---|---:|---:|---:|---:|---|---:|
| anthropic:claude-opus-5-5 | 24 | 54.4 | 29.2 | -25.2 | [-42.1, -7.4] | 0.0112 |
| openai:gpt-6.1-sol | 24 | 53.0 | 54.2 | 1.2 | [-4.2, 5.8] | 0.7343 |
| pooled | 24 | 53.7 | 41.7 | -12.0 | [-21.4, -2.3] | 0.0235 |

## Forced exposure minus edition

Descriptive, outside the win rule.

| Model | Tasks | edition | forced | Difference | Interval | p |
|---|---:|---:|---:|---:|---|---:|
| anthropic:claude-opus-5-5 | 24 | 58.8 | 29.2 | -29.6 | [-46.1, -12.5] | 0.0039 |
| openai:gpt-6.1-sol | 24 | 55.3 | 54.2 | -1.2 | [-4.6, 2.1] | 0.6795 |
| pooled | 24 | 57.1 | 41.7 | -15.4 | [-24.0, -6.5] | 0.0038 |

## Per arm (descriptive)

| Cell | Trials | Excluded | Success | Interval | Matched open | Any open | Complete read | First step | Approvals | Contaminated | Cost per task | Cost per success | Reply chars (mean) | Wall s (mean) |
|---|---:|---:|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| anthropic:claude-opus-5-5/edition | 432 | 0 (0.0%) | 254/432 (58.8%) | [48.4, 68.8] | 0/432 | 0/432 | 0/432 | 0/432 | 2 | 0 | $0.0718 | $0.1221 | 2113 | 19.4 |
| anthropic:claude-opus-5-5/plain | 432 | 0 (0.0%) | 235/432 (54.4%) | [44.4, 64.4] | 0/432 | 0/432 | 0/432 | 0/432 | 2 | 0 | $0.0725 | $0.1334 | 2173 | 19.5 |
| anthropic:claude-opus-5-5/forced | 24 | 0 (0.0%) | 7/24 (29.2%) | [12.5, 50.0] | 0/24 | 0/24 | 24/24 | 24/24 | 0 | 0 | $0.0762 | $0.2613 | 1787 | 18.8 |
| openai:gpt-6.1-sol/edition | 432 | 0 (0.0%) | 239/432 (55.3%) | [36.6, 74.3] | 432/432 | 432/432 | 432/432 | 432/432 | 1 | 0 | $0.0492 | $0.0889 | 970 | 18.7 |
| openai:gpt-6.1-sol/plain | 432 | 0 (0.0%) | 229/432 (53.0%) | [35.0, 71.5] | 0/432 | 0/432 | 0/432 | 0/432 | 2 | 0 | $0.0455 | $0.0858 | 1131 | 20.7 |
| openai:gpt-6.1-sol/forced | 24 | 0 (0.0%) | 13/24 (54.2%) | [33.3, 75.0] | 24/24 | 24/24 | 24/24 | 24/24 | 0 | 0 | $0.0545 | $0.1007 | 800 | 18.4 |
| pooled/edition | 864 | 0 (0.0%) | 493/864 (57.1%) | [44.0, 70.3] | 432/864 | 432/864 | 432/864 | 432/864 | 3 | 0 | $0.0605 | $0.1060 | 1542 | 19.1 |
| pooled/plain | 864 | 0 (0.0%) | 464/864 (53.7%) | [41.1, 66.4] | 0/864 | 0/864 | 0/864 | 0/864 | 4 | 0 | $0.0590 | $0.1099 | 1652 | 20.1 |
| pooled/forced | 48 | 0 (0.0%) | 20/48 (41.7%) | [25.0, 58.3] | 24/48 | 24/48 | 48/48 | 48/48 | 0 | 0 | $0.0654 | $0.1569 | 1293 | 18.6 |

## Exclusion rate, edition against plain

| Model | Edition | Plain | Gap | Flag (above 5 points) |
|---|---:|---:|---:|---|
| anthropic:claude-opus-5-5 | 0.0% | 0.0% | 0.0 | no |
| openai:gpt-6.1-sol | 0.0% | 0.0% | 0.0 | no |
| pooled | 0.0% | 0.0% | 0.0 | no |

## Graders

- review: review-grade/2 (1776)
