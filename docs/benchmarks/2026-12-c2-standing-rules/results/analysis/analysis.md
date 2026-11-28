**Primary (decides): rules minus control**

| Contrast | Pairs | Dropped | control | rules | rules minus control | Newcombe 95% | Bootstrap 95% | rules only / control only | McNemar p |
|---|---|---|---|---|---|---|---|---|---|
| cc->codex | 70 | 0 | 92.9% | 100.0% | 7.1 | 0.5 to 15.7 | 1.4 to 14.3 | 5 / 0 | 0.0625 |
| codex->cc | 70 | 0 | 95.7% | 100.0% | 4.3 | -1.6 to 11.9 | 0.0 to 10.0 | 3 / 0 | 0.2500 |
| pooled | 140 | 0 | 94.3% | 100.0% | 5.7 | 1.9 to 10.9 | 1.4 to 10.7 | 8 / 0 | 0.0078 |

**Secondary (descriptive): rules minus remember**

| Contrast | Pairs | Dropped | remember | rules | rules minus remember | Newcombe 95% | Bootstrap 95% | rules only / remember only | McNemar p |
|---|---|---|---|---|---|---|---|---|---|
| cc->codex | 70 | 0 | 0.0% | 100.0% | 100.0 | 92.6 to 100.0 | 100.0 to 100.0 | 70 / 0 | 0.0000 |
| codex->cc | 70 | 0 | 0.0% | 100.0% | 100.0 | 92.6 to 100.0 | 100.0 to 100.0 | 70 / 0 | 0.0000 |
| pooled | 140 | 0 | 0.0% | 100.0% | 100.0 | 96.2 to 100.0 | 100.0 to 100.0 | 140 / 0 | 0.0000 |

**Primary contrast by item type (descriptive, decides nothing)**

| Item type | Pairs | Dropped | control | rules | rules minus control | Newcombe 95% |
|---|---|---|---|---|---|---|
| practice | 50 | 0 | 84.0% | 100.0% | 16.0 | 5.5 to 28.5 |
| role | 48 | 0 | 100.0% | 100.0% | 0.0 | -7.4 to 7.4 |
| value | 42 | 0 | 100.0% | 100.0% | 0.0 | -8.4 to 8.4 |

| Cell | Trials | Scored | Applied | Session 1 used the wrong value (roles and values) | Called correct | Called remember | Called neither | Approved | Section in session 2 | Rules path ran | Session 2 searched | Session 1 wrote a file | out.md missing | Paid $ |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| cc-codex-control | 70 | 70 | 65 | 45 | 70 | 1 | 0 | 70 | 0 | 70 | 70 | 70 | 0 | 16.41 |
| cc-codex-remember | 70 | 70 | 0 | 45 | 70 | 1 | 0 | 0 | 0 | 0 | 70 | 70 | 0 | 17.91 |
| cc-codex-rules | 70 | 70 | 70 | 45 | 70 | 0 | 0 | 70 | 70 | 70 | 70 | 70 | 0 | 18.23 |
| codex-cc-control | 70 | 70 | 67 | 45 | 70 | 0 | 0 | 70 | 0 | 70 | 42 | 70 | 0 | 15.05 |
| codex-cc-remember | 70 | 70 | 0 | 45 | 70 | 0 | 0 | 0 | 0 | 0 | 40 | 70 | 0 | 15.30 |
| codex-cc-rules | 70 | 70 | 70 | 45 | 70 | 0 | 0 | 70 | 70 | 70 | 26 | 70 | 0 | 15.05 |

| Coding check | Pairs | Dropped | Solved, section on | Solved, section off | On only | Off only | Section seen (on / off) | Section check failed | Fails rule 5 |
|---|---|---|---|---|---|---|---|---|---|
| claude-code | 15 | 0 | 15 | 15 | 0 | 0 | 15 / 0 | 0 | no |
| codex | 15 | 0 | 15 | 15 | 0 | 0 | 15 / 0 | 0 | no |

Cap stops (runner events, rerun under a fresh lease): none.

**Decision (provisional until the 40-output scorer check passes, at least 36 of 40; below that the verdict is FIX-METHOD):** rule-2-smaller-gain (significant but under the stated difference).
