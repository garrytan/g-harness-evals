# qm-s1-edition analysis

**Verdict: CUT.** Why: the pooled sign-flip p is 0.1727, not below 0.05.

Task success, edition minus plain, in points. Task-clustered bootstrap 95 percent intervals and two-sided sign-flip p over tasks, 10000 draws, seed 7. 1776 trials from 1776 records (0 reruns).

## Primary: edition minus plain

Decides the verdict.

| Model | Tasks | plain | edition | Difference | Interval | p |
|---|---:|---:|---:|---:|---|---:|
| anthropic:claude-opus-5-5 | 24 | 56.0 | 59.0 | 3.0 | [-2.3, 8.3] | 0.3316 |
| openai:gpt-6.1-sol | 24 | 53.0 | 55.3 | 2.3 | [-0.9, 5.8] | 0.2413 |
| pooled | 24 | 54.5 | 57.2 | 2.7 | [-0.8, 6.1] | 0.1727 |

## By family: review

Descriptive.

| Model | Tasks | plain | edition | Difference | Interval | p |
|---|---:|---:|---:|---:|---|---:|
| anthropic:claude-opus-5-5 | 24 | 56.0 | 59.0 | 3.0 | [-2.3, 8.3] | 0.3316 |
| openai:gpt-6.1-sol | 24 | 53.0 | 55.3 | 2.3 | [-0.9, 5.8] | 0.2413 |
| pooled | 24 | 54.5 | 57.2 | 2.7 | [-0.8, 6.1] | 0.1727 |

## Forced exposure minus plain

Descriptive, outside the win rule.

| Model | Tasks | plain | forced | Difference | Interval | p |
|---|---:|---:|---:|---:|---|---:|
| anthropic:claude-opus-5-5 | 24 | 56.0 | 29.2 | -26.9 | [-44.2, -8.6] | 0.0092 |
| openai:gpt-6.1-sol | 24 | 53.0 | 54.2 | 1.2 | [-4.2, 5.8] | 0.7343 |
| pooled | 24 | 54.5 | 41.7 | -12.8 | [-22.6, -2.9] | 0.0192 |

## Forced exposure minus edition

Descriptive, outside the win rule.

| Model | Tasks | edition | forced | Difference | Interval | p |
|---|---:|---:|---:|---:|---|---:|
| anthropic:claude-opus-5-5 | 24 | 59.0 | 29.2 | -29.9 | [-46.5, -12.7] | 0.0039 |
| openai:gpt-6.1-sol | 24 | 55.3 | 54.2 | -1.2 | [-4.6, 2.1] | 0.6795 |
| pooled | 24 | 57.2 | 41.7 | -15.5 | [-24.2, -6.6] | 0.0038 |

## Per arm (descriptive)

| Cell | Trials | Excluded | Success | Interval | Matched open | Any open | Complete read | First step | Approvals | Contaminated | Cost per task | Cost per success | Reply chars (mean) | Wall s (mean) |
|---|---:|---:|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| anthropic:claude-opus-5-5/edition | 432 | 0 (0.0%) | 255/432 (59.0%) | [48.6, 69.2] | 0/432 | 0/432 | 0/432 | 0/432 | 2 | 0 | $0.0718 | $0.1216 | 2113 | 19.4 |
| anthropic:claude-opus-5-5/plain | 432 | 0 (0.0%) | 242/432 (56.0%) | [45.8, 66.0] | 0/432 | 0/432 | 0/432 | 0/432 | 2 | 0 | $0.0725 | $0.1295 | 2173 | 19.5 |
| anthropic:claude-opus-5-5/forced | 24 | 0 (0.0%) | 7/24 (29.2%) | [12.5, 50.0] | 0/24 | 0/24 | 24/24 | 24/24 | 0 | 0 | $0.0762 | $0.2613 | 1787 | 18.8 |
| openai:gpt-6.1-sol/edition | 432 | 0 (0.0%) | 239/432 (55.3%) | [36.6, 74.3] | 432/432 | 432/432 | 432/432 | 432/432 | 1 | 0 | $0.0492 | $0.0889 | 970 | 18.7 |
| openai:gpt-6.1-sol/plain | 432 | 0 (0.0%) | 229/432 (53.0%) | [35.0, 71.5] | 0/432 | 0/432 | 0/432 | 0/432 | 2 | 0 | $0.0455 | $0.0858 | 1131 | 20.7 |
| openai:gpt-6.1-sol/forced | 24 | 0 (0.0%) | 13/24 (54.2%) | [33.3, 75.0] | 24/24 | 24/24 | 24/24 | 24/24 | 0 | 0 | $0.0545 | $0.1007 | 800 | 18.4 |
| pooled/edition | 864 | 0 (0.0%) | 494/864 (57.2%) | [44.1, 70.4] | 432/864 | 432/864 | 432/864 | 432/864 | 3 | 0 | $0.0605 | $0.1058 | 1542 | 19.1 |
| pooled/plain | 864 | 0 (0.0%) | 471/864 (54.5%) | [42.0, 67.0] | 0/864 | 0/864 | 0/864 | 0/864 | 4 | 0 | $0.0590 | $0.1083 | 1652 | 20.1 |
| pooled/forced | 48 | 0 (0.0%) | 20/48 (41.7%) | [25.0, 58.3] | 24/48 | 24/48 | 48/48 | 48/48 | 0 | 0 | $0.0654 | $0.1569 | 1293 | 18.6 |

## Exclusion rate, edition against plain

| Model | Edition | Plain | Gap | Flag (above 5 points) |
|---|---:|---:|---:|---|
| anthropic:claude-opus-5-5 | 0.0% | 0.0% | 0.0 | no |
| openai:gpt-6.1-sol | 0.0% | 0.0% | 0.0 | no |
| pooled | 0.0% | 0.0% | 0.0 | no |

## Graders

- review: review-grade/2+real-bugs (1776)
