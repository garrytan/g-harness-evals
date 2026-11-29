# qm-s1-edition analysis

**Verdict: CUT.** Why: the pooled difference is -0.0093, not above 0; the pooled sign-flip p is 0.7668, not below 0.05; openai:gpt-6.1-sol's point estimate is -0.0625, below 0.

Task success, edition minus plain, in points. Task-clustered bootstrap 95 percent intervals and two-sided sign-flip p over tasks, 10000 draws, seed 7. 1776 trials from 1776 records (0 reruns).

## Primary: edition minus plain

Decides the verdict.

| Model | Tasks | plain | edition | Difference | Interval | p |
|---|---:|---:|---:|---:|---|---:|
| anthropic:claude-opus-5-5 | 24 | 49.3 | 53.7 | 4.4 | [0.2, 8.8] | 0.0828 |
| openai:gpt-6.1-sol | 24 | 53.0 | 46.8 | -6.3 | [-15.5, 1.6] | 0.2156 |
| pooled | 24 | 51.2 | 50.2 | -0.9 | [-6.0, 3.8] | 0.7668 |

## By family: review

Descriptive.

| Model | Tasks | plain | edition | Difference | Interval | p |
|---|---:|---:|---:|---:|---|---:|
| anthropic:claude-opus-5-5 | 24 | 49.3 | 53.7 | 4.4 | [0.2, 8.8] | 0.0828 |
| openai:gpt-6.1-sol | 24 | 53.0 | 46.8 | -6.3 | [-15.5, 1.6] | 0.2156 |
| pooled | 24 | 51.2 | 50.2 | -0.9 | [-6.0, 3.8] | 0.7668 |

## Forced exposure minus plain

Descriptive, outside the win rule.

| Model | Tasks | plain | forced | Difference | Interval | p |
|---|---:|---:|---:|---:|---|---:|
| anthropic:claude-opus-5-5 | 24 | 49.3 | 16.7 | -32.6 | [-48.8, -15.3] | 0.0016 |
| openai:gpt-6.1-sol | 24 | 53.0 | 29.2 | -23.8 | [-41.2, -7.9] | 0.0148 |
| pooled | 24 | 51.2 | 22.9 | -28.2 | [-39.1, -17.5] | 0.0001 |

## Forced exposure minus edition

Descriptive, outside the win rule.

| Model | Tasks | edition | forced | Difference | Interval | p |
|---|---:|---:|---:|---:|---|---:|
| anthropic:claude-opus-5-5 | 24 | 53.7 | 16.7 | -37.0 | [-52.5, -21.1] | 0.0002 |
| openai:gpt-6.1-sol | 24 | 46.8 | 29.2 | -17.6 | [-32.4, -5.8] | 0.0109 |
| pooled | 24 | 50.2 | 22.9 | -27.3 | [-37.3, -17.9] | 0.0001 |

## Per arm (descriptive)

| Cell | Trials | Excluded | Success | Interval | Matched open | Any open | Complete read | First step | Approvals | Contaminated | Cost per task | Cost per success | Reply chars (mean) | Wall s (mean) |
|---|---:|---:|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| anthropic:claude-opus-5-5/edition | 432 | 0 (0.0%) | 232/432 (53.7%) | [41.9, 65.3] | 0/432 | 0/432 | 0/432 | 0/432 | 2 | 0 | $0.0718 | $0.1337 | 2113 | 19.4 |
| anthropic:claude-opus-5-5/plain | 432 | 0 (0.0%) | 213/432 (49.3%) | [37.7, 61.1] | 0/432 | 0/432 | 0/432 | 0/432 | 2 | 0 | $0.0725 | $0.1471 | 2173 | 19.5 |
| anthropic:claude-opus-5-5/forced | 24 | 0 (0.0%) | 4/24 (16.7%) | [4.2, 33.3] | 0/24 | 0/24 | 24/24 | 24/24 | 0 | 0 | $0.0762 | $0.4572 | 1787 | 18.8 |
| openai:gpt-6.1-sol/edition | 432 | 0 (0.0%) | 202/432 (46.8%) | [28.7, 65.3] | 432/432 | 432/432 | 432/432 | 432/432 | 1 | 0 | $0.0492 | $0.1052 | 970 | 18.7 |
| openai:gpt-6.1-sol/plain | 432 | 0 (0.0%) | 229/432 (53.0%) | [35.0, 71.5] | 0/432 | 0/432 | 0/432 | 0/432 | 2 | 0 | $0.0455 | $0.0858 | 1131 | 20.7 |
| openai:gpt-6.1-sol/forced | 24 | 0 (0.0%) | 7/24 (29.2%) | [12.5, 50.0] | 24/24 | 24/24 | 24/24 | 24/24 | 0 | 0 | $0.0545 | $0.1869 | 800 | 18.4 |
| pooled/edition | 864 | 0 (0.0%) | 434/864 (50.2%) | [37.6, 63.1] | 432/864 | 432/864 | 432/864 | 432/864 | 3 | 0 | $0.0605 | $0.1204 | 1542 | 19.1 |
| pooled/plain | 864 | 0 (0.0%) | 442/864 (51.2%) | [38.9, 63.4] | 0/864 | 0/864 | 0/864 | 0/864 | 4 | 0 | $0.0590 | $0.1154 | 1652 | 20.1 |
| pooled/forced | 48 | 0 (0.0%) | 11/48 (22.9%) | [10.4, 37.5] | 24/48 | 24/48 | 48/48 | 48/48 | 0 | 0 | $0.0654 | $0.2852 | 1293 | 18.6 |

## Exclusion rate, edition against plain

| Model | Edition | Plain | Gap | Flag (above 5 points) |
|---|---:|---:|---:|---|
| anthropic:claude-opus-5-5 | 0.0% | 0.0% | 0.0 | no |
| openai:gpt-6.1-sol | 0.0% | 0.0% | 0.0 | no |
| pooled | 0.0% | 0.0% | 0.0 | no |

## Graders

- review: edition-grade/1+real-bugs (1776)
