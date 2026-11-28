# Skills-at-scale analysis (he-skills-at-scale-analysis/1)

Interim look (R113): one look at half the target skills on the 1,500 primary, stop at |z| >= 2.80, final z >= 1.98; harm bars one-sided 0.025 with bounds 2.80 and 1.98 (nominal 0.00258 at the interim, 0.0240 at the final); futility below 10% conditional power.

Seed 20261108, 10000 bootstrap draws. Pairs are per request within a setup and rung, clustered by target skill. Intervals are 95%. Harm bars are non-inferiority tests at one-sided 0.025. A is native and B the resolver unless a table says otherwise.

Status: final.

Provider stops (the provider refused the call with status 402, left out of every outcome, not counted as misses): pi-p1-native-1500 115, pi-p1-resolver-1500 104, pi-p1-resolver-pins-1500 328, t-pi-p1-native-1500 48, t-pi-p1-resolver-1500 28.

Cap stops (our own lease guard refused the call with status 402, left out of every outcome, not counted as misses): cc-opus-native-100 9, cc-opus-native-700 49, cc-opus-resolver-100 15, cc-opus-resolver-700 14, cx-sol-native-1500 1, cx-sol-native-700 1, cx-sol-resolver-700 1, pi-opus-native-100 21, pi-opus-native-351 78, pi-opus-resolver-351 16, pi-p1-native-100 94, pi-p1-resolver-100 4, t-cc-opus-native-351 2, t-cc-opus-resolver-351 2, t-cx-sol-native-351 5, t-cx-sol-resolver-351 4, t-pi-opus-native-351 8, t-pi-opus-resolver-351 5.

## Decision per harness (fixed sequence 1,500, 700, 351, 100)

Every decision reads known answers only: opened the target skill the request was written from, opened any other skill, and any skill opened on a request written as needing none. Rows marked (labels from model judges, not checked by a person) are secondary and descriptive.

| harness | models | S | verdict | margins (wrong skill, no-skill open) | gate note |
| --- | --- | --- | --- | --- | --- |
| claude-code | anthropic:claude-opus-5-5 | - | null or loss at every tested rung: the resolver stays opt-in; one "Why null?" pass is due (R48) | +3.7, +3.5 (preregistered) | FIX-METHOD for the gate: no-skill requests got a block more than 25% of the time at rung(s) 1500, 700, 351, 100 |
| codex | openai:gpt-6.2-sol | - | null or loss at every tested rung: the resolver stays opt-in; one "Why null?" pass is due (R48) | +11.3, +3.5 (preregistered) | FIX-METHOD for the gate: no-skill requests got a block more than 25% of the time at rung(s) 1500, 700, 351, 100 |
| hermes | anthropic:claude-opus-5-5, particle:particle-1 | - | null or loss at every tested rung: the resolver stays opt-in; one "Why null?" pass is due (R48) | +7.6, +9.7 (preregistered) | FIX-METHOD for the gate: no-skill requests got a block more than 25% of the time at rung(s) 1500, 700, 351, 100 |
| pi | anthropic:claude-opus-5-5, particle:particle-1 | - | null or loss at every tested rung: the resolver stays opt-in; one "Why null?" pass is due (R48) | +3.8, +3.5 (preregistered) | FIX-METHOD for the gate: no-skill requests got a block more than 25% of the time at rung(s) 1500, 700, 351 |

## Flagged trials, settled by hand

156 flagged, 156 settled, 0 unsettled. Settled trials count with the readers' verdicts.

| harness | rung | arm | trials | flagged | settled | unsettled | changed by settlement |
| --- | --- | --- | --- | --- | --- | --- | --- |
| claude-code | 100 | native | 410 | 2 | 2 | 0 | 0 |
| claude-code | 100 | resolver | 410 | 1 | 1 | 0 | 0 |
| claude-code | 1500 | native | 458 | 4 | 4 | 0 | 0 |
| claude-code | 1500 | resolver | 458 | 2 | 2 | 0 | 0 |
| claude-code | 351 | native | 458 | 3 | 3 | 0 | 0 |
| claude-code | 351 | resolver | 458 | 1 | 1 | 0 | 0 |
| claude-code | 700 | native | 410 | 3 | 3 | 0 | 0 |
| hermes | 100 | native | 820 | 19 | 19 | 0 | 0 |
| hermes | 100 | resolver | 820 | 17 | 17 | 0 | 0 |
| hermes | 1500 | native | 916 | 16 | 16 | 0 | 0 |
| hermes | 1500 | resolver | 916 | 10 | 10 | 0 | 0 |
| hermes | 1500 | resolver-pins | 820 | 7 | 7 | 0 | 0 |
| hermes | 351 | native | 916 | 18 | 18 | 0 | 0 |
| hermes | 351 | resolver | 916 | 13 | 13 | 0 | 0 |
| hermes | 700 | native | 820 | 13 | 13 | 0 | 0 |
| hermes | 700 | resolver | 820 | 15 | 15 | 0 | 0 |
| pi | 100 | native | 820 | 2 | 2 | 0 | 0 |
| pi | 100 | resolver | 820 | 3 | 3 | 0 | 0 |
| pi | 1500 | resolver | 916 | 1 | 1 | 0 | 0 |
| pi | 351 | resolver | 506 | 1 | 1 | 0 | 0 |
| pi | 700 | native | 820 | 1 | 1 | 0 | 0 |
| pi | 700 | resolver | 820 | 4 | 4 | 0 | 1 |

| harness | rung | status | opened target skill | 95% interval | off-target open: pass (worst model upper bound) | no-skill open: pass (worst model upper bound) | set T success |
| --- | --- | --- | --- | --- | --- | --- | --- |
| claude-code | 1500 | fail | +14.1 | [+8.7, +19.9] | false (+6.1) | true (+2.5) | -0.3 [-3.5, +2.1] |
| claude-code | 700 | not_tested | 1500 failed earlier in the sequence; later steps are never tested | - | - | - | - |
| claude-code | 351 | not_tested | 1500 failed earlier in the sequence; later steps are never tested | - | - | - | - |
| claude-code | 100 | not_tested | 1500 failed earlier in the sequence; later steps are never tested | - | - | - | - |
| codex | 1500 | fail | +12.4 | [+6.3, +18.6] | true (-0.3) | false (+4.2) | -0.3 [-3.5, +2.1] |
| codex | 700 | not_tested | 1500 failed earlier in the sequence; later steps are never tested | - | - | - | - |
| codex | 351 | not_tested | 1500 failed earlier in the sequence; later steps are never tested | - | - | - | - |
| codex | 100 | not_tested | 1500 failed earlier in the sequence; later steps are never tested | - | - | - | - |
| hermes | 1500 | fail | +13.3 | [+9.5, +17.3] | false (+8.6) | true (+5.8) | -0.3 [-3.5, +2.1] |
| hermes | 700 | not_tested | 1500 failed earlier in the sequence; later steps are never tested | - | - | - | - |
| hermes | 351 | not_tested | 1500 failed earlier in the sequence; later steps are never tested | - | - | - | - |
| hermes | 100 | not_tested | 1500 failed earlier in the sequence; later steps are never tested | - | - | - | - |
| pi | 1500 | fail | +15.5 | [+11.6, +19.7] | false (+11.6) | true (+2.5) | -0.3 [-3.5, +2.1] |
| pi | 700 | not_tested | 1500 failed earlier in the sequence; later steps are never tested | - | - | - | - |
| pi | 351 | not_tested | 1500 failed earlier in the sequence; later steps are never tested | - | - | - | - |
| pi | 100 | not_tested | 1500 failed earlier in the sequence; later steps are never tested | - | - | - | - |

## Outcomes per harness and rung

### claude-code, 1500 skills (anthropic:claude-opus-5-5)

|  | pairs | A | B | B minus A | 95% interval | smallest detectable (80%) |
| --- | --- | --- | --- | --- | --- | --- |
| opened target skill | 290 | 20.3% | 34.5% | +14.1 | [+8.7, +19.9] | +8.0 |
| opened off target | 290 | 3.4% | 6.2% | +2.8 | [-0.3, +6.0] | +4.5 |
| no skill opened written | 120 | 0.0% | 0.8% | +0.8 | [+0.0, +2.5] | +1.8 |
| saw right skill (labels from model judges, not checked by a person) | 290 | 100.0% | 100.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| saw right skill described (labels from model judges, not checked by a person) | 290 | 0.0% | 53.1% | +53.1 | [+47.8, +58.4] | +7.6 |
| saw right skill name only (labels from model judges, not checked by a person) | 290 | 100.0% | 46.9% | -53.1 | [-58.4, -47.8] | +7.6 |
| opened right skill (labels from model judges, not checked by a person) | 290 | 22.1% | 37.6% | +15.5 | [+9.8, +21.5] | +8.4 |
| opened right skill reachable (labels from model judges, not checked by a person) | 290 | 22.1% | 37.6% | +15.5 | [+9.8, +21.5] | +8.4 |
| opened wrong skill (labels from model judges, not checked by a person) | 290 | 1.7% | 1.7% | +0.0 | [-2.0, +1.8] | +2.7 |
| no skill opened any (labels from model judges, not checked by a person) | 115 | 0.0% | 0.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| input tokens per request | 410 | 129798 | 134384 | +4585 | [1214, 7960] | - |
| usd per request | 410 | $0.1854 | $0.1866 | +$0.0013 | [$-0.0069, $0.0080] | - |

| model | no-skill requests with a resolver block | left out: no block record | over the 25% bar |
| --- | --- | --- | --- |
| anthropic:claude-opus-5-5 | 48.3% [39.1%, 57.6%] (58/120) | 0 | true |

Native visibility: saw an acceptable skill with a description on 0.0% (0/290) of skill-needing requests (labels from model judges, not checked by a person); target place: name_only 287, unknown 3.

| target place and outcome | pairs | A | B | B minus A | 95% interval | smallest detectable (80%) |
| --- | --- | --- | --- | --- | --- | --- |
| name_only: opened target skill | 287 | 20.6% | 34.8% | +14.3 | [+8.9, +19.9] | +7.9 |
| name_only: opened off target | 287 | 3.5% | 6.3% | +2.8 | [-0.3, +6.2] | +4.7 |
| name_only: saw right skill (labels from model judges, not checked by a person) | 287 | 100.0% | 100.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| name_only: opened right skill (labels from model judges, not checked by a person) | 287 | 22.3% | 38.0% | +15.7 | [+9.9, +21.7] | +8.4 |
| name_only: opened wrong skill (labels from model judges, not checked by a person) | 287 | 1.7% | 1.7% | +0.0 | [-2.0, +2.1] | +2.9 |
| name_only: input tokens per request | 287 | 168634 | 172998 | +4364 | [-232, 9038] | - |
| name_only: usd per request | 287 | $0.2218 | $0.2205 | $-0.0014 | [$-0.0123, $0.0081] | - |
| unknown: opened target skill | 3 | 0.0% | 0.0% | +0.0 | - | - |
| unknown: opened off target | 3 | 0.0% | 0.0% | +0.0 | - | - |
| unknown: saw right skill (labels from model judges, not checked by a person) | 3 | 100.0% | 100.0% | +0.0 | - | - |
| unknown: opened right skill (labels from model judges, not checked by a person) | 3 | 0.0% | 0.0% | +0.0 | - | - |
| unknown: opened wrong skill (labels from model judges, not checked by a person) | 3 | 0.0% | 0.0% | +0.0 | - | - |
| unknown: input tokens per request | 3 | 145068 | 150548 | +5480 | - | - |
| unknown: usd per request | 3 | $0.1541 | $0.1675 | +$0.0134 | - | - |

| arm | trials | mean input tokens per request | mean dollars per request |
| --- | --- | --- | --- |
| native | 410 | 129798 | $0.1854 |
| resolver | 410 | 134384 | $0.1866 |

### claude-code, 700 skills (anthropic:claude-opus-5-5)

|  | pairs | A | B | B minus A | 95% interval | smallest detectable (80%) |
| --- | --- | --- | --- | --- | --- | --- |
| opened target skill | 290 | 29.3% | 43.4% | +14.1 | [+9.5, +19.0] | +6.8 |
| opened off target | 290 | 2.1% | 5.2% | +3.1 | [+0.0, +6.5] | +4.6 |
| no skill opened written | 120 | 0.0% | 0.8% | +0.8 | [+0.0, +2.5] | +1.8 |
| saw right skill (labels from model judges, not checked by a person) | 288 | 100.0% | 100.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| saw right skill described (labels from model judges, not checked by a person) | 288 | 11.8% | 60.8% | +49.0 | [+42.8, +55.0] | +8.7 |
| saw right skill name only (labels from model judges, not checked by a person) | 288 | 88.2% | 39.2% | -49.0 | [-55.0, -42.8] | +8.7 |
| opened right skill (labels from model judges, not checked by a person) | 288 | 30.6% | 46.5% | +16.0 | [+11.1, +21.1] | +7.1 |
| opened right skill reachable (labels from model judges, not checked by a person) | 288 | 30.6% | 46.5% | +16.0 | [+11.1, +21.1] | +7.1 |
| opened wrong skill (labels from model judges, not checked by a person) | 288 | 0.3% | 1.7% | +1.4 | [+0.0, +3.1] | +2.2 |
| no skill opened any (labels from model judges, not checked by a person) | 115 | 0.0% | 0.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| input tokens per request | 410 | 121677 | 120797 | -880 | [-10420, 5995] | - |
| usd per request | 410 | $0.1680 | $0.1674 | $-0.0006 | [$-0.0131, $0.0091] | - |

| model | no-skill requests with a resolver block | left out: no block record | over the 25% bar |
| --- | --- | --- | --- |
| anthropic:claude-opus-5-5 | 39.2% [30.4%, 48.5%] (47/120) | 0 | true |

Native visibility: saw an acceptable skill with a description on 11.8% (34/288) of skill-needing requests (labels from model judges, not checked by a person); target place: described 27, name_only 258, unknown 3.

| target place and outcome | pairs | A | B | B minus A | 95% interval | smallest detectable (80%) |
| --- | --- | --- | --- | --- | --- | --- |
| described: opened target skill | 27 | 48.1% | 59.3% | +11.1 | [+0.0, +25.9] | +18.5 |
| described: opened off target | 27 | 0.0% | 3.7% | +3.7 | [+0.0, +11.1] | +7.9 |
| described: saw right skill (labels from model judges, not checked by a person) | 27 | 100.0% | 100.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| described: opened right skill (labels from model judges, not checked by a person) | 27 | 48.1% | 59.3% | +11.1 | [+0.0, +25.9] | +18.5 |
| described: opened wrong skill (labels from model judges, not checked by a person) | 27 | 0.0% | 3.7% | +3.7 | [+0.0, +11.1] | +7.9 |
| described: input tokens per request | 27 | 158845 | 163859 | +5014 | [-12482, 22762] | - |
| described: usd per request | 27 | $0.1977 | $0.2212 | +$0.0236 | [$0.0085, $0.0422] | - |
| name_only: opened target skill | 260 | 27.7% | 42.3% | +14.6 | [+9.6, +19.8] | +7.3 |
| name_only: opened off target | 260 | 2.3% | 5.4% | +3.1 | [-0.4, +6.7] | +5.0 |
| name_only: saw right skill (labels from model judges, not checked by a person) | 258 | 100.0% | 100.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| name_only: opened right skill (labels from model judges, not checked by a person) | 258 | 29.1% | 45.7% | +16.7 | [+11.5, +22.2] | +7.6 |
| name_only: opened wrong skill (labels from model judges, not checked by a person) | 258 | 0.4% | 1.6% | +1.2 | [-0.4, +2.8] | +2.3 |
| name_only: input tokens per request | 260 | 158085 | 154501 | -3585 | [-17991, 7134] | - |
| name_only: usd per request | 260 | $0.2036 | $0.1976 | $-0.0060 | [$-0.0251, $0.0092] | - |
| unknown: opened target skill | 3 | 0.0% | 0.0% | +0.0 | - | - |
| unknown: opened off target | 3 | 0.0% | 0.0% | +0.0 | - | - |
| unknown: saw right skill (labels from model judges, not checked by a person) | 3 | 100.0% | 100.0% | +0.0 | - | - |
| unknown: opened right skill (labels from model judges, not checked by a person) | 3 | 0.0% | 0.0% | +0.0 | - | - |
| unknown: opened wrong skill (labels from model judges, not checked by a person) | 3 | 0.0% | 0.0% | +0.0 | - | - |
| unknown: input tokens per request | 3 | 141788 | 146940 | +5152 | - | - |
| unknown: usd per request | 3 | $0.1438 | $0.1519 | +$0.0081 | - | - |

| arm | trials | mean input tokens per request | mean dollars per request |
| --- | --- | --- | --- |
| native | 410 | 121677 | $0.1680 |
| resolver | 410 | 120797 | $0.1674 |

### claude-code, 351 skills (anthropic:claude-opus-5-5)

|  | pairs | A | B | B minus A | 95% interval | smallest detectable (80%) |
| --- | --- | --- | --- | --- | --- | --- |
| opened target skill | 290 | 41.7% | 54.8% | +13.1 | [+8.8, +17.9] | +6.5 |
| opened off target | 290 | 4.1% | 5.5% | +1.4 | [-0.7, +3.5] | +3.0 |
| no skill opened written | 120 | 0.0% | 0.8% | +0.8 | [+0.0, +2.5] | +1.8 |
| saw right skill (labels from model judges, not checked by a person) | 286 | 100.0% | 100.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| saw right skill described (labels from model judges, not checked by a person) | 286 | 79.0% | 93.7% | +14.7 | [+9.3, +20.6] | +8.1 |
| saw right skill name only (labels from model judges, not checked by a person) | 286 | 21.0% | 6.3% | -14.7 | [-20.6, -9.3] | +8.1 |
| opened right skill (labels from model judges, not checked by a person) | 286 | 44.4% | 58.4% | +14.0 | [+9.5, +18.7] | +6.6 |
| opened right skill reachable (labels from model judges, not checked by a person) | 286 | 44.4% | 58.4% | +14.0 | [+9.5, +18.7] | +6.6 |
| opened wrong skill (labels from model judges, not checked by a person) | 286 | 0.3% | 1.4% | +1.0 | [-0.4, +2.5] | +2.1 |
| no skill opened any (labels from model judges, not checked by a person) | 115 | 0.0% | 0.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| input tokens per request | 410 | 118739 | 121825 | +3086 | [-1071, 6757] | - |
| usd per request | 410 | $0.1637 | $0.1635 | $-0.0002 | [$-0.0073, $0.0060] | - |

| model | no-skill requests with a resolver block | left out: no block record | over the 25% bar |
| --- | --- | --- | --- |
| anthropic:claude-opus-5-5 | 35.0% [26.5%, 44.2%] (42/120) | 0 | true |

Native visibility: saw an acceptable skill with a description on 79.0% (226/286) of skill-needing requests (labels from model judges, not checked by a person); target place: described 193, name_only 90, unknown 3.

| target place and outcome | pairs | A | B | B minus A | 95% interval | smallest detectable (80%) |
| --- | --- | --- | --- | --- | --- | --- |
| described: opened target skill | 196 | 45.4% | 59.7% | +14.3 | [+9.1, +20.1] | +7.9 |
| described: opened off target | 196 | 4.6% | 5.6% | +1.0 | [-1.5, +3.6] | +3.6 |
| described: saw right skill (labels from model judges, not checked by a person) | 193 | 100.0% | 100.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| described: opened right skill (labels from model judges, not checked by a person) | 193 | 48.2% | 63.2% | +15.0 | [+9.7, +20.8] | +7.9 |
| described: opened wrong skill (labels from model judges, not checked by a person) | 193 | 0.0% | 1.0% | +1.0 | [+0.0, +2.6] | +1.8 |
| described: input tokens per request | 196 | 153277 | 156926 | +3649 | [-4943, 10634] | - |
| described: usd per request | 196 | $0.1904 | $0.1917 | +$0.0013 | [$-0.0117, $0.0110] | - |
| name_only: opened target skill | 91 | 35.2% | 46.2% | +11.0 | [+3.3, +19.5] | +11.6 |
| name_only: opened off target | 91 | 3.3% | 5.5% | +2.2 | [-2.2, +6.6] | +6.3 |
| name_only: saw right skill (labels from model judges, not checked by a person) | 90 | 100.0% | 100.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| name_only: opened right skill (labels from model judges, not checked by a person) | 90 | 37.8% | 50.0% | +12.2 | [+4.3, +20.9] | +11.8 |
| name_only: opened wrong skill (labels from model judges, not checked by a person) | 90 | 1.1% | 2.2% | +1.1 | [-2.3, +4.8] | +5.1 |
| name_only: input tokens per request | 91 | 154842 | 160018 | +5176 | [-726, 11089] | - |
| name_only: usd per request | 91 | $0.2135 | $0.2030 | $-0.0105 | [$-0.0287, $0.0047] | - |
| unknown: opened target skill | 3 | 0.0% | 0.0% | +0.0 | - | - |
| unknown: opened off target | 3 | 0.0% | 0.0% | +0.0 | - | - |
| unknown: saw right skill (labels from model judges, not checked by a person) | 3 | 100.0% | 100.0% | +0.0 | - | - |
| unknown: opened right skill (labels from model judges, not checked by a person) | 3 | 0.0% | 0.0% | +0.0 | - | - |
| unknown: opened wrong skill (labels from model judges, not checked by a person) | 3 | 0.0% | 0.0% | +0.0 | - | - |
| unknown: input tokens per request | 3 | 148625 | 124459 | -24165 | - | - |
| unknown: usd per request | 3 | $0.1446 | $0.1397 | $-0.0049 | - | - |

| arm | trials | mean input tokens per request | mean dollars per request |
| --- | --- | --- | --- |
| native | 410 | 118739 | $0.1637 |
| resolver | 410 | 121825 | $0.1635 |

### claude-code, 100 skills (anthropic:claude-opus-5-5)

|  | pairs | A | B | B minus A | 95% interval | smallest detectable (80%) |
| --- | --- | --- | --- | --- | --- | --- |
| opened target skill | 290 | 57.2% | 69.3% | +12.1 | [+7.8, +16.4] | +6.1 |
| opened off target | 290 | 2.4% | 1.7% | -0.7 | [-2.8, +1.0] | +2.7 |
| no skill opened written | 120 | 0.0% | 0.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| saw right skill (labels from model judges, not checked by a person) | 281 | 100.0% | 100.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| saw right skill described (labels from model judges, not checked by a person) | 281 | 100.0% | 100.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| saw right skill name only (labels from model judges, not checked by a person) | 281 | 0.0% | 0.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| opened right skill (labels from model judges, not checked by a person) | 281 | 59.8% | 71.9% | +12.1 | [+7.7, +16.6] | +6.3 |
| opened right skill reachable (labels from model judges, not checked by a person) | 281 | 59.8% | 71.9% | +12.1 | [+7.7, +16.6] | +6.3 |
| opened wrong skill (labels from model judges, not checked by a person) | 281 | 1.8% | 1.1% | -0.7 | [-2.2, +0.7] | +2.0 |
| no skill opened any (labels from model judges, not checked by a person) | 115 | 0.0% | 0.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| input tokens per request | 410 | 95492 | 100380 | +4887 | [2349, 7749] | - |
| usd per request | 410 | $0.1231 | $0.1314 | +$0.0083 | [$0.0013, $0.0150] | - |

| model | no-skill requests with a resolver block | left out: no block record | over the 25% bar |
| --- | --- | --- | --- |
| anthropic:claude-opus-5-5 | 33.3% [25.0%, 42.5%] (40/120) | 0 | true |

Native visibility: saw an acceptable skill with a description on 100.0% (281/281) of skill-needing requests (labels from model judges, not checked by a person); target place: described 278, unknown 3.

| target place and outcome | pairs | A | B | B minus A | 95% interval | smallest detectable (80%) |
| --- | --- | --- | --- | --- | --- | --- |
| described: opened target skill | 287 | 57.8% | 70.0% | +12.2 | [+8.0, +16.7] | +6.2 |
| described: opened off target | 287 | 2.4% | 1.7% | -0.7 | [-2.8, +1.0] | +2.7 |
| described: saw right skill (labels from model judges, not checked by a person) | 278 | 100.0% | 100.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| described: opened right skill (labels from model judges, not checked by a person) | 278 | 60.4% | 72.7% | +12.2 | [+7.7, +16.8] | +6.5 |
| described: opened wrong skill (labels from model judges, not checked by a person) | 278 | 1.8% | 1.1% | -0.7 | [-2.2, +0.7] | +2.1 |
| described: input tokens per request | 287 | 124190 | 130510 | +6320 | [2735, 10476] | - |
| described: usd per request | 287 | $0.1530 | $0.1625 | +$0.0095 | [$-0.0007, $0.0188] | - |
| unknown: opened target skill | 3 | 0.0% | 0.0% | +0.0 | - | - |
| unknown: opened off target | 3 | 0.0% | 0.0% | +0.0 | - | - |
| unknown: saw right skill (labels from model judges, not checked by a person) | 3 | 100.0% | 100.0% | +0.0 | - | - |
| unknown: opened right skill (labels from model judges, not checked by a person) | 3 | 0.0% | 0.0% | +0.0 | - | - |
| unknown: opened wrong skill (labels from model judges, not checked by a person) | 3 | 0.0% | 0.0% | +0.0 | - | - |
| unknown: input tokens per request | 3 | 123369 | 114075 | -9294 | - | - |
| unknown: usd per request | 3 | $0.1078 | $0.1141 | +$0.0063 | - | - |

| arm | trials | mean input tokens per request | mean dollars per request |
| --- | --- | --- | --- |
| native | 410 | 95492 | $0.1231 |
| resolver | 410 | 100380 | $0.1314 |

### codex, 1500 skills (openai:gpt-6.2-sol)

|  | pairs | A | B | B minus A | 95% interval | smallest detectable (80%) |
| --- | --- | --- | --- | --- | --- | --- |
| opened target skill | 290 | 28.3% | 40.7% | +12.4 | [+6.3, +18.6] | +8.8 |
| opened off target | 290 | 46.6% | 38.3% | -8.3 | [-16.0, -0.3] | +11.2 |
| no skill opened written | 120 | 0.0% | 1.7% | +1.7 | [+0.0, +4.2] | +3.0 |
| saw right skill (labels from model judges, not checked by a person) | 290 | 33.4% | 67.9% | +34.5 | [+28.4, +40.6] | +8.7 |
| saw right skill described (labels from model judges, not checked by a person) | 290 | 0.0% | 46.9% | +46.9 | [+41.4, +52.4] | +7.9 |
| saw right skill name only (labels from model judges, not checked by a person) | 290 | 33.4% | 21.0% | -12.4 | [-17.0, -8.2] | +6.2 |
| opened right skill (labels from model judges, not checked by a person) | 290 | 39.3% | 55.2% | +15.9 | [+9.4, +22.3] | +9.2 |
| opened right skill reachable (labels from model judges, not checked by a person) | 97 | 72.2% | 69.1% | -3.1 | [-13.7, +7.4] | +15.1 |
| opened wrong skill (labels from model judges, not checked by a person) | 290 | 39.0% | 26.2% | -12.8 | [-19.5, -6.2] | +9.5 |
| no skill opened any (labels from model judges, not checked by a person) | 115 | 0.0% | 0.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| input tokens per request | 410 | 63567 | 90662 | +27095 | [24281, 29890] | - |
| usd per request | 410 | $0.0648 | $0.0710 | +$0.0063 | [$0.0030, $0.0092] | - |

| model | no-skill requests with a resolver block | left out: no block record | over the 25% bar |
| --- | --- | --- | --- |
| openai:gpt-6.2-sol | 45.8% [36.7%, 55.2%] (55/120) | 0 | true |

Native visibility: saw an acceptable skill with a description on 0.0% (0/290) of skill-needing requests (labels from model judges, not checked by a person); target place: name_only 66, unknown 224.

| target place and outcome | pairs | A | B | B minus A | 95% interval | smallest detectable (80%) |
| --- | --- | --- | --- | --- | --- | --- |
| name_only: opened target skill | 66 | 65.2% | 59.1% | -6.1 | [-18.2, +6.1] | +17.3 |
| name_only: opened off target | 66 | 28.8% | 31.8% | +3.0 | [-4.5, +10.6] | +10.8 |
| name_only: saw right skill (labels from model judges, not checked by a person) | 66 | 100.0% | 100.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| name_only: opened right skill (labels from model judges, not checked by a person) | 66 | 72.7% | 71.2% | -1.5 | [-13.6, +10.6] | +17.3 |
| name_only: opened wrong skill (labels from model judges, not checked by a person) | 66 | 24.2% | 24.2% | +0.0 | [-7.6, +7.6] | +10.8 |
| name_only: input tokens per request | 66 | 83516 | 105628 | +22112 | [13622, 30387] | - |
| name_only: usd per request | 66 | $0.0763 | $0.0728 | $-0.0035 | [$-0.0160, $0.0064] | - |
| unknown: opened target skill | 224 | 17.4% | 35.3% | +17.9 | [+11.3, +24.5] | +9.4 |
| unknown: opened off target | 224 | 51.8% | 40.2% | -11.6 | [-21.1, -1.9] | +13.8 |
| unknown: saw right skill (labels from model judges, not checked by a person) | 224 | 13.8% | 58.5% | +44.6 | [+38.2, +51.1] | +9.2 |
| unknown: opened right skill (labels from model judges, not checked by a person) | 224 | 29.5% | 50.4% | +21.0 | [+14.0, +27.8] | +9.9 |
| unknown: opened wrong skill (labels from model judges, not checked by a person) | 224 | 43.3% | 26.8% | -16.5 | [-24.6, -8.5] | +11.5 |
| unknown: input tokens per request | 224 | 82250 | 105185 | +22935 | [18759, 27084] | - |
| unknown: usd per request | 224 | $0.0752 | $0.0807 | +$0.0055 | [$0.0012, $0.0096] | - |

| arm | trials | mean input tokens per request | mean dollars per request |
| --- | --- | --- | --- |
| native | 410 | 63567 | $0.0648 |
| resolver | 410 | 90662 | $0.0710 |

### codex, 700 skills (openai:gpt-6.2-sol)

|  | pairs | A | B | B minus A | 95% interval | smallest detectable (80%) |
| --- | --- | --- | --- | --- | --- | --- |
| opened target skill | 290 | 43.8% | 54.1% | +10.3 | [+4.1, +17.0] | +9.2 |
| opened off target | 290 | 43.1% | 33.8% | -9.3 | [-16.7, -2.1] | +10.5 |
| no skill opened written | 120 | 0.0% | 1.7% | +1.7 | [+0.0, +4.2] | +3.0 |
| saw right skill (labels from model judges, not checked by a person) | 290 | 61.0% | 86.9% | +25.9 | [+19.2, +32.8] | +9.7 |
| saw right skill described (labels from model judges, not checked by a person) | 290 | 0.0% | 54.1% | +54.1 | [+48.8, +59.4] | +7.6 |
| saw right skill name only (labels from model judges, not checked by a person) | 290 | 61.0% | 32.8% | -28.3 | [-34.0, -22.8] | +8.0 |
| opened right skill (labels from model judges, not checked by a person) | 290 | 57.2% | 66.9% | +9.7 | [+3.4, +16.1] | +9.0 |
| opened right skill reachable (labels from model judges, not checked by a person) | 177 | 72.9% | 75.7% | +2.8 | [-3.9, +9.7] | +9.7 |
| opened wrong skill (labels from model judges, not checked by a person) | 290 | 30.3% | 19.0% | -11.4 | [-18.2, -4.9] | +9.5 |
| no skill opened any (labels from model judges, not checked by a person) | 115 | 0.0% | 0.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| input tokens per request | 410 | 67227 | 91257 | +24030 | [21344, 26798] | - |
| usd per request | 410 | $0.0656 | $0.0645 | $-0.0011 | [$-0.0096, $0.0042] | - |

| model | no-skill requests with a resolver block | left out: no block record | over the 25% bar |
| --- | --- | --- | --- |
| openai:gpt-6.2-sol | 40.0% [31.2%, 49.3%] (48/120) | 0 | true |

Native visibility: saw an acceptable skill with a description on 0.0% (0/290) of skill-needing requests (labels from model judges, not checked by a person); target place: name_only 133, unknown 157.

| target place and outcome | pairs | A | B | B minus A | 95% interval | smallest detectable (80%) |
| --- | --- | --- | --- | --- | --- | --- |
| name_only: opened target skill | 133 | 68.4% | 66.9% | -1.5 | [-8.3, +5.3] | +9.7 |
| name_only: opened off target | 133 | 30.1% | 33.8% | +3.8 | [-5.3, +13.3] | +13.3 |
| name_only: saw right skill (labels from model judges, not checked by a person) | 133 | 100.0% | 100.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| name_only: opened right skill (labels from model judges, not checked by a person) | 133 | 79.7% | 81.2% | +1.5 | [-6.0, +8.9] | +10.7 |
| name_only: opened wrong skill (labels from model judges, not checked by a person) | 133 | 16.5% | 18.0% | +1.5 | [-6.8, +9.8] | +11.8 |
| name_only: input tokens per request | 133 | 85851 | 105459 | +19608 | [13985, 25263] | - |
| name_only: usd per request | 133 | $0.0712 | $0.0714 | +$0.0002 | [$-0.0041, $0.0041] | - |
| unknown: opened target skill | 157 | 22.9% | 43.3% | +20.4 | [+10.4, +29.7] | +13.8 |
| unknown: opened off target | 157 | 54.1% | 33.8% | -20.4 | [-30.5, -10.3] | +14.5 |
| unknown: saw right skill (labels from model judges, not checked by a person) | 157 | 28.0% | 75.8% | +47.8 | [+39.2, +56.3] | +12.2 |
| unknown: opened right skill (labels from model judges, not checked by a person) | 157 | 38.2% | 54.8% | +16.6 | [+6.9, +26.0] | +13.6 |
| unknown: opened wrong skill (labels from model judges, not checked by a person) | 157 | 42.0% | 19.7% | -22.3 | [-31.2, -13.5] | +12.7 |
| unknown: input tokens per request | 157 | 88857 | 107210 | +18353 | [13855, 22987] | - |
| unknown: usd per request | 157 | $0.0811 | $0.0703 | $-0.0108 | [$-0.0325, $0.0024] | - |

| arm | trials | mean input tokens per request | mean dollars per request |
| --- | --- | --- | --- |
| native | 410 | 67227 | $0.0656 |
| resolver | 410 | 91257 | $0.0645 |

### codex, 351 skills (openai:gpt-6.2-sol)

|  | pairs | A | B | B minus A | 95% interval | smallest detectable (80%) |
| --- | --- | --- | --- | --- | --- | --- |
| opened target skill | 288 | 71.2% | 71.5% | +0.3 | [-4.9, +5.5] | +7.5 |
| opened off target | 288 | 45.5% | 38.5% | -6.9 | [-13.5, -0.3] | +9.4 |
| no skill opened written | 120 | 5.0% | 1.7% | -3.3 | [-6.7, -0.8] | +4.2 |
| saw right skill (labels from model judges, not checked by a person) | 287 | 100.0% | 100.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| saw right skill described (labels from model judges, not checked by a person) | 287 | 0.0% | 56.1% | +56.1 | [+50.4, +61.5] | +7.9 |
| saw right skill name only (labels from model judges, not checked by a person) | 287 | 100.0% | 43.9% | -56.1 | [-61.5, -50.4] | +7.9 |
| opened right skill (labels from model judges, not checked by a person) | 287 | 83.3% | 84.0% | +0.7 | [-4.2, +5.5] | +6.9 |
| opened right skill reachable (labels from model judges, not checked by a person) | 287 | 83.3% | 84.0% | +0.7 | [-4.2, +5.5] | +6.9 |
| opened wrong skill (labels from model judges, not checked by a person) | 287 | 30.3% | 24.0% | -6.3 | [-12.9, +0.0] | +9.2 |
| no skill opened any (labels from model judges, not checked by a person) | 115 | 1.7% | 0.0% | -1.7 | [-4.3, +0.0] | +3.1 |
| input tokens per request | 408 | 69449 | 94791 | +25341 | [22602, 28119] | - |
| usd per request | 408 | $0.0700 | $0.0750 | +$0.0050 | [$-0.0090, $0.0188] | - |

| model | no-skill requests with a resolver block | left out: no block record | over the 25% bar |
| --- | --- | --- | --- |
| openai:gpt-6.2-sol | 35.0% [26.5%, 44.2%] (42/120) | 0 | true |

Native visibility: saw an acceptable skill with a description on 0.0% (0/288) of skill-needing requests (labels from model judges, not checked by a person); target place: name_only 288.

| target place and outcome | pairs | A | B | B minus A | 95% interval | smallest detectable (80%) |
| --- | --- | --- | --- | --- | --- | --- |
| name_only: opened target skill | 288 | 71.2% | 71.5% | +0.3 | [-4.9, +5.5] | +7.5 |
| name_only: opened off target | 288 | 45.5% | 38.5% | -6.9 | [-13.5, -0.3] | +9.4 |
| name_only: saw right skill (labels from model judges, not checked by a person) | 287 | 100.0% | 100.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| name_only: opened right skill (labels from model judges, not checked by a person) | 287 | 83.3% | 84.0% | +0.7 | [-4.2, +5.5] | +6.9 |
| name_only: opened wrong skill (labels from model judges, not checked by a person) | 287 | 30.3% | 24.0% | -6.3 | [-12.9, +0.0] | +9.2 |
| name_only: input tokens per request | 288 | 90120 | 110947 | +20827 | [17141, 24537] | - |
| name_only: usd per request | 288 | $0.0821 | $0.0852 | +$0.0031 | [$-0.0167, $0.0234] | - |

| arm | trials | mean input tokens per request | mean dollars per request |
| --- | --- | --- | --- |
| native | 410 | 69768 | $0.0701 |
| resolver | 410 | 94921 | $0.0750 |

### codex, 100 skills (openai:gpt-6.2-sol)

|  | pairs | A | B | B minus A | 95% interval | smallest detectable (80%) |
| --- | --- | --- | --- | --- | --- | --- |
| opened target skill | 287 | 87.1% | 88.9% | +1.7 | [-1.4, +4.8] | +4.4 |
| opened off target | 287 | 42.9% | 36.2% | -6.6 | [-12.0, -1.4] | +7.6 |
| no skill opened written | 120 | 3.3% | 5.0% | +1.7 | [+0.0, +4.2] | +3.0 |
| saw right skill (labels from model judges, not checked by a person) | 282 | 100.0% | 100.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| saw right skill described (labels from model judges, not checked by a person) | 282 | 100.0% | 100.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| saw right skill name only (labels from model judges, not checked by a person) | 282 | 0.0% | 0.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| opened right skill (labels from model judges, not checked by a person) | 282 | 90.1% | 92.6% | +2.5 | [-0.4, +5.6] | +4.2 |
| opened right skill reachable (labels from model judges, not checked by a person) | 282 | 90.1% | 92.6% | +2.5 | [-0.4, +5.6] | +4.2 |
| opened wrong skill (labels from model judges, not checked by a person) | 282 | 37.2% | 30.5% | -6.7 | [-12.1, -1.4] | +7.6 |
| no skill opened any (labels from model judges, not checked by a person) | 115 | 1.7% | 2.6% | +0.9 | [+0.0, +2.6] | +1.9 |
| input tokens per request | 407 | 57234 | 76051 | +18817 | [16379, 21171] | - |
| usd per request | 407 | $0.0566 | $0.0594 | +$0.0029 | [$-0.0073, $0.0129] | - |

| model | no-skill requests with a resolver block | left out: no block record | over the 25% bar |
| --- | --- | --- | --- |
| openai:gpt-6.2-sol | 33.3% [25.0%, 42.5%] (40/120) | 0 | true |

Native visibility: saw an acceptable skill with a description on 100.0% (283/283) of skill-needing requests (labels from model judges, not checked by a person); target place: described 283.

| target place and outcome | pairs | A | B | B minus A | 95% interval | smallest detectable (80%) |
| --- | --- | --- | --- | --- | --- | --- |
| described: opened target skill | 287 | 87.1% | 88.9% | +1.7 | [-1.4, +4.8] | +4.4 |
| described: opened off target | 287 | 42.9% | 36.2% | -6.6 | [-12.0, -1.4] | +7.6 |
| described: saw right skill (labels from model judges, not checked by a person) | 282 | 100.0% | 100.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| described: opened right skill (labels from model judges, not checked by a person) | 282 | 90.1% | 92.6% | +2.5 | [-0.4, +5.6] | +4.2 |
| described: opened wrong skill (labels from model judges, not checked by a person) | 282 | 37.2% | 30.5% | -6.7 | [-12.1, -1.4] | +7.6 |
| described: input tokens per request | 287 | 74722 | 89160 | +14438 | [11242, 17621] | - |
| described: usd per request | 287 | $0.0670 | $0.0672 | +$0.0003 | [$-0.0142, $0.0142] | - |

| arm | trials | mean input tokens per request | mean dollars per request |
| --- | --- | --- | --- |
| native | 410 | 57583 | $0.0567 |
| resolver | 410 | 76213 | $0.0596 |

### hermes, 1500 skills (anthropic:claude-opus-5-5, particle:particle-1)

|  | pairs | A | B | B minus A | 95% interval | smallest detectable (80%) |
| --- | --- | --- | --- | --- | --- | --- |
| opened target skill | 580 | 20.7% | 34.0% | +13.3 | [+9.5, +17.3] | +5.6 |
| opened off target | 580 | 6.6% | 9.7% | +3.1 | [+0.3, +6.0] | +4.1 |
| no skill opened written | 240 | 1.3% | 2.1% | +0.8 | [-0.8, +2.5] | +2.4 |
| saw right skill (labels from model judges, not checked by a person) | 580 | 97.2% | 98.3% | +1.0 | [+0.0, +2.8] | +2.0 |
| saw right skill described (labels from model judges, not checked by a person) | 580 | 97.2% | 98.3% | +1.0 | [+0.0, +2.8] | +2.0 |
| saw right skill name only (labels from model judges, not checked by a person) | 580 | 0.0% | 0.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| opened right skill (labels from model judges, not checked by a person) | 580 | 23.6% | 38.8% | +15.2 | [+11.0, +19.6] | +6.2 |
| opened right skill reachable (labels from model judges, not checked by a person) | 564 | 24.3% | 39.0% | +14.7 | [+10.3, +19.2] | +6.3 |
| opened wrong skill (labels from model judges, not checked by a person) | 580 | 3.1% | 2.9% | -0.2 | [-1.9, +1.6] | +2.5 |
| no skill opened any (labels from model judges, not checked by a person) | 230 | 0.4% | 0.0% | -0.4 | [-1.3, +0.0] | +0.9 |
| input tokens per request | 820 | 306711 | 313850 | +7139 | [727, 13740] | - |
| usd per request | 820 | $0.0810 | $0.0850 | +$0.0040 | [$-0.0002, $0.0087] | - |

| model | no-skill requests with a resolver block | left out: no block record | over the 25% bar |
| --- | --- | --- | --- |
| anthropic:claude-opus-5-5 | 48.3% [39.1%, 57.6%] (58/120) | 0 | true |
| particle:particle-1 | 48.3% [39.1%, 57.6%] (58/120) | 0 | true |

Native visibility: saw an acceptable skill with a description on 97.2% (564/580) of skill-needing requests (labels from model judges, not checked by a person); target place: described 556, unknown 24.

| target place and outcome | pairs | A | B | B minus A | 95% interval | smallest detectable (80%) |
| --- | --- | --- | --- | --- | --- | --- |
| described: opened target skill | 556 | 21.6% | 34.2% | +12.6 | [+8.8, +16.6] | +5.6 |
| described: opened off target | 556 | 6.5% | 9.7% | +3.2 | [+0.5, +6.2] | +4.0 |
| described: saw right skill (labels from model judges, not checked by a person) | 556 | 100.0% | 100.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| described: opened right skill (labels from model judges, not checked by a person) | 556 | 24.6% | 39.2% | +14.6 | [+10.3, +19.1] | +6.3 |
| described: opened wrong skill (labels from model judges, not checked by a person) | 556 | 2.9% | 2.7% | -0.2 | [-1.8, +1.4] | +2.3 |
| described: input tokens per request | 556 | 396247 | 385612 | -10635 | [-17445, -3646] | - |
| described: usd per request | 556 | $0.1075 | $0.1109 | +$0.0034 | [$-0.0027, $0.0105] | - |
| unknown: opened target skill | 24 | 0.0% | 29.2% | +29.2 | [+8.3, +45.8] | +26.8 |
| unknown: opened off target | 24 | 8.3% | 8.3% | +0.0 | [-25.0, +25.0] | +35.7 |
| unknown: saw right skill (labels from model judges, not checked by a person) | 24 | 33.3% | 58.3% | +25.0 | [+0.0, +50.0] | +35.7 |
| unknown: opened right skill (labels from model judges, not checked by a person) | 24 | 0.0% | 29.2% | +29.2 | [+8.3, +45.8] | +26.8 |
| unknown: opened wrong skill (labels from model judges, not checked by a person) | 24 | 8.3% | 8.3% | +0.0 | [-25.0, +25.0] | +35.7 |
| unknown: input tokens per request | 24 | 377056 | 367469 | -9588 | [-23476, 4301] | - |
| unknown: usd per request | 24 | $0.1033 | $0.0929 | $-0.0104 | [$-0.0241, $0.0047] | - |

| arm | trials | mean input tokens per request | mean dollars per request |
| --- | --- | --- | --- |
| native | 820 | 306711 | $0.0810 |
| resolver | 820 | 313850 | $0.0850 |
| resolver-pins | 820 | 317247 | $0.0836 |

### hermes, 700 skills (anthropic:claude-opus-5-5, particle:particle-1)

|  | pairs | A | B | B minus A | 95% interval | smallest detectable (80%) |
| --- | --- | --- | --- | --- | --- | --- |
| opened target skill | 580 | 28.6% | 40.0% | +11.4 | [+6.9, +16.2] | +6.6 |
| opened off target | 580 | 11.2% | 10.2% | -1.0 | [-4.0, +2.0] | +4.3 |
| no skill opened written | 240 | 6.7% | 2.1% | -4.6 | [-7.9, -1.7] | +4.5 |
| saw right skill (labels from model judges, not checked by a person) | 576 | 96.9% | 98.3% | +1.4 | [+0.0, +3.2] | +2.3 |
| saw right skill described (labels from model judges, not checked by a person) | 576 | 96.9% | 98.3% | +1.4 | [+0.0, +3.2] | +2.3 |
| saw right skill name only (labels from model judges, not checked by a person) | 576 | 0.0% | 0.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| opened right skill (labels from model judges, not checked by a person) | 576 | 32.3% | 45.5% | +13.2 | [+8.2, +18.3] | +7.1 |
| opened right skill reachable (labels from model judges, not checked by a person) | 558 | 33.3% | 45.5% | +12.2 | [+7.3, +17.3] | +7.1 |
| opened wrong skill (labels from model judges, not checked by a person) | 576 | 6.8% | 3.1% | -3.6 | [-6.1, -1.2] | +3.5 |
| no skill opened any (labels from model judges, not checked by a person) | 230 | 5.7% | 0.4% | -5.2 | [-8.3, -2.2] | +4.3 |
| input tokens per request | 820 | 189427 | 194046 | +4619 | [805, 8599] | - |
| usd per request | 820 | $0.0646 | $0.0688 | +$0.0042 | [$-0.0003, $0.0097] | - |

| model | no-skill requests with a resolver block | left out: no block record | over the 25% bar |
| --- | --- | --- | --- |
| anthropic:claude-opus-5-5 | 40.0% [31.2%, 49.3%] (48/120) | 0 | true |
| particle:particle-1 | 39.2% [30.4%, 48.5%] (47/120) | 0 | true |

Native visibility: saw an acceptable skill with a description on 96.9% (558/576) of skill-needing requests (labels from model judges, not checked by a person); target place: described 552, unknown 24.

| target place and outcome | pairs | A | B | B minus A | 95% interval | smallest detectable (80%) |
| --- | --- | --- | --- | --- | --- | --- |
| described: opened target skill | 556 | 29.9% | 40.3% | +10.4 | [+5.9, +15.0] | +6.5 |
| described: opened off target | 556 | 11.7% | 10.3% | -1.4 | [-4.5, +1.6] | +4.4 |
| described: saw right skill (labels from model judges, not checked by a person) | 552 | 100.0% | 100.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| described: opened right skill (labels from model judges, not checked by a person) | 552 | 33.7% | 46.0% | +12.3 | [+7.3, +17.4] | +7.2 |
| described: opened wrong skill (labels from model judges, not checked by a person) | 552 | 7.1% | 2.9% | -4.2 | [-6.7, -1.6] | +3.6 |
| described: input tokens per request | 556 | 243863 | 238178 | -5685 | [-10045, -1389] | - |
| described: usd per request | 556 | $0.0859 | $0.0905 | +$0.0046 | [$-0.0018, $0.0127] | - |
| unknown: opened target skill | 24 | 0.0% | 33.3% | +33.3 | [+8.3, +58.3] | +35.7 |
| unknown: opened off target | 24 | 0.0% | 8.3% | +8.3 | [+0.0, +25.0] | +17.9 |
| unknown: saw right skill (labels from model judges, not checked by a person) | 24 | 25.0% | 58.3% | +33.3 | [+8.3, +58.3] | +35.7 |
| unknown: opened right skill (labels from model judges, not checked by a person) | 24 | 0.0% | 33.3% | +33.3 | [+8.3, +58.3] | +35.7 |
| unknown: opened wrong skill (labels from model judges, not checked by a person) | 24 | 0.0% | 8.3% | +8.3 | [+0.0, +25.0] | +17.9 |
| unknown: input tokens per request | 24 | 242814 | 235078 | -7735 | [-15836, 873] | - |
| unknown: usd per request | 24 | $0.0848 | $0.0752 | $-0.0096 | [$-0.0220, $0.0029] | - |

| arm | trials | mean input tokens per request | mean dollars per request |
| --- | --- | --- | --- |
| native | 820 | 189427 | $0.0646 |
| resolver | 820 | 194046 | $0.0688 |

### hermes, 351 skills (anthropic:claude-opus-5-5, particle:particle-1)

|  | pairs | A | B | B minus A | 95% interval | smallest detectable (80%) |
| --- | --- | --- | --- | --- | --- | --- |
| opened target skill | 580 | 30.3% | 43.1% | +12.8 | [+7.8, +18.0] | +7.3 |
| opened off target | 580 | 7.4% | 9.5% | +2.1 | [+0.0, +4.4] | +3.2 |
| no skill opened written | 240 | 0.8% | 2.1% | +1.3 | [+0.0, +2.9] | +2.1 |
| saw right skill (labels from model judges, not checked by a person) | 572 | 96.9% | 98.6% | +1.7 | [+0.3, +3.8] | +2.5 |
| saw right skill described (labels from model judges, not checked by a person) | 572 | 96.9% | 98.6% | +1.7 | [+0.3, +3.8] | +2.5 |
| saw right skill name only (labels from model judges, not checked by a person) | 572 | 0.0% | 0.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| opened right skill (labels from model judges, not checked by a person) | 572 | 34.6% | 48.4% | +13.8 | [+8.5, +19.4] | +7.8 |
| opened right skill reachable (labels from model judges, not checked by a person) | 554 | 35.7% | 48.2% | +12.5 | [+7.1, +18.0] | +7.8 |
| opened wrong skill (labels from model judges, not checked by a person) | 572 | 2.8% | 2.3% | -0.5 | [-1.6, +0.5] | +1.5 |
| no skill opened any (labels from model judges, not checked by a person) | 230 | 0.0% | 0.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| input tokens per request | 820 | 134025 | 138323 | +4298 | [1225, 7501] | - |
| usd per request | 820 | $0.0586 | $0.0576 | $-0.0010 | [$-0.0042, $0.0025] | - |

| model | no-skill requests with a resolver block | left out: no block record | over the 25% bar |
| --- | --- | --- | --- |
| anthropic:claude-opus-5-5 | 35.0% [26.5%, 44.2%] (42/120) | 0 | true |
| particle:particle-1 | 35.0% [26.5%, 44.2%] (42/120) | 0 | true |

Native visibility: saw an acceptable skill with a description on 96.9% (554/572) of skill-needing requests (labels from model judges, not checked by a person); target place: described 548, unknown 24.

| target place and outcome | pairs | A | B | B minus A | 95% interval | smallest detectable (80%) |
| --- | --- | --- | --- | --- | --- | --- |
| described: opened target skill | 556 | 31.7% | 43.0% | +11.3 | [+6.2, +16.6] | +7.4 |
| described: opened off target | 556 | 7.7% | 9.5% | +1.8 | [-0.4, +4.1] | +3.2 |
| described: saw right skill (labels from model judges, not checked by a person) | 548 | 100.0% | 100.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| described: opened right skill (labels from model judges, not checked by a person) | 548 | 36.1% | 48.4% | +12.2 | [+6.8, +17.7] | +7.8 |
| described: opened wrong skill (labels from model judges, not checked by a person) | 548 | 2.9% | 2.2% | -0.7 | [-1.8, +0.2] | +1.4 |
| described: input tokens per request | 556 | 172867 | 169888 | -2979 | [-6544, 635] | - |
| described: usd per request | 556 | $0.0778 | $0.0756 | $-0.0023 | [$-0.0069, $0.0028] | - |
| unknown: opened target skill | 24 | 0.0% | 45.8% | +45.8 | [+33.3, +58.3] | +17.9 |
| unknown: opened off target | 24 | 0.0% | 8.3% | +8.3 | [+0.0, +16.7] | +11.9 |
| unknown: saw right skill (labels from model judges, not checked by a person) | 24 | 25.0% | 66.7% | +41.7 | [+33.3, +58.3] | +17.9 |
| unknown: opened right skill (labels from model judges, not checked by a person) | 24 | 0.0% | 50.0% | +50.0 | [+37.5, +62.5] | +17.9 |
| unknown: opened wrong skill (labels from model judges, not checked by a person) | 24 | 0.0% | 4.2% | +4.2 | [+0.0, +12.5] | +8.9 |
| unknown: input tokens per request | 24 | 185875 | 171008 | -14867 | [-21623, -10392] | - |
| unknown: usd per request | 24 | $0.0862 | $0.0641 | $-0.0221 | [$-0.0328, $-0.0114] | - |

| arm | trials | mean input tokens per request | mean dollars per request |
| --- | --- | --- | --- |
| native | 820 | 134025 | $0.0586 |
| resolver | 820 | 138323 | $0.0576 |

### hermes, 100 skills (anthropic:claude-opus-5-5, particle:particle-1)

|  | pairs | A | B | B minus A | 95% interval | smallest detectable (80%) |
| --- | --- | --- | --- | --- | --- | --- |
| opened target skill | 580 | 40.0% | 54.8% | +14.8 | [+10.4, +19.4] | +6.5 |
| opened off target | 580 | 2.2% | 2.2% | +0.0 | [-1.4, +1.4] | +2.0 |
| no skill opened written | 240 | 0.0% | 0.8% | +0.8 | [+0.0, +2.5] | +1.8 |
| saw right skill (labels from model judges, not checked by a person) | 562 | 96.4% | 98.6% | +2.1 | [+0.4, +4.6] | +3.0 |
| saw right skill described (labels from model judges, not checked by a person) | 562 | 96.4% | 98.6% | +2.1 | [+0.4, +4.6] | +3.0 |
| saw right skill name only (labels from model judges, not checked by a person) | 562 | 0.0% | 0.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| opened right skill (labels from model judges, not checked by a person) | 562 | 41.5% | 56.8% | +15.3 | [+10.7, +20.1] | +6.7 |
| opened right skill reachable (labels from model judges, not checked by a person) | 542 | 42.8% | 56.6% | +13.8 | [+9.3, +18.4] | +6.5 |
| opened wrong skill (labels from model judges, not checked by a person) | 562 | 1.8% | 1.8% | +0.0 | [-1.4, +1.3] | +1.9 |
| no skill opened any (labels from model judges, not checked by a person) | 230 | 0.0% | 0.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| input tokens per request | 820 | 101095 | 104071 | +2976 | [672, 5169] | - |
| usd per request | 820 | $0.0559 | $0.0575 | +$0.0016 | [$-0.0025, $0.0059] | - |

| model | no-skill requests with a resolver block | left out: no block record | over the 25% bar |
| --- | --- | --- | --- |
| anthropic:claude-opus-5-5 | 32.5% [24.2%, 41.7%] (39/120) | 0 | true |
| particle:particle-1 | 32.5% [24.2%, 41.7%] (39/120) | 0 | true |

Native visibility: saw an acceptable skill with a description on 96.4% (542/562) of skill-needing requests (labels from model judges, not checked by a person); target place: described 538, unknown 24.

| target place and outcome | pairs | A | B | B minus A | 95% interval | smallest detectable (80%) |
| --- | --- | --- | --- | --- | --- | --- |
| described: opened target skill | 556 | 41.5% | 54.7% | +13.1 | [+8.9, +17.5] | +6.2 |
| described: opened off target | 556 | 2.3% | 2.3% | +0.0 | [-1.5, +1.4] | +2.1 |
| described: saw right skill (labels from model judges, not checked by a person) | 538 | 100.0% | 100.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| described: opened right skill (labels from model judges, not checked by a person) | 538 | 43.1% | 56.7% | +13.6 | [+9.1, +18.2] | +6.5 |
| described: opened wrong skill (labels from model judges, not checked by a person) | 538 | 1.9% | 1.9% | +0.0 | [-1.5, +1.3] | +2.0 |
| described: input tokens per request | 556 | 131657 | 129354 | -2303 | [-4967, 350] | - |
| described: usd per request | 556 | $0.0752 | $0.0763 | +$0.0011 | [$-0.0049, $0.0073] | - |
| unknown: opened target skill | 24 | 4.2% | 58.3% | +54.2 | [+41.7, +66.7] | +17.9 |
| unknown: opened off target | 24 | 0.0% | 0.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| unknown: saw right skill (labels from model judges, not checked by a person) | 24 | 16.7% | 66.7% | +50.0 | [+33.3, +66.7] | +23.8 |
| unknown: opened right skill (labels from model judges, not checked by a person) | 24 | 4.2% | 58.3% | +54.2 | [+41.7, +66.7] | +17.9 |
| unknown: opened wrong skill (labels from model judges, not checked by a person) | 24 | 0.0% | 0.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| unknown: input tokens per request | 24 | 130167 | 123615 | -6552 | [-18564, 9624] | - |
| unknown: usd per request | 24 | $0.0747 | $0.0666 | $-0.0081 | [$-0.0125, $-0.0044] | - |

| arm | trials | mean input tokens per request | mean dollars per request |
| --- | --- | --- | --- |
| native | 820 | 101095 | $0.0559 |
| resolver | 820 | 104071 | $0.0575 |

### pi, 1500 skills (anthropic:claude-opus-5-5, particle:particle-1)

|  | pairs | A | B | B minus A | 95% interval | smallest detectable (80%) |
| --- | --- | --- | --- | --- | --- | --- |
| opened target skill | 580 | 27.8% | 43.3% | +15.5 | [+11.6, +19.7] | +5.8 |
| opened off target | 580 | 8.3% | 14.0% | +5.7 | [+2.8, +8.7] | +4.3 |
| no skill opened written | 240 | 0.8% | 1.7% | +0.8 | [+0.0, +2.5] | +1.8 |
| saw right skill (labels from model judges, not checked by a person) | 580 | 100.0% | 100.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| saw right skill described (labels from model judges, not checked by a person) | 580 | 100.0% | 100.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| saw right skill name only (labels from model judges, not checked by a person) | 580 | 0.0% | 0.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| opened right skill (labels from model judges, not checked by a person) | 580 | 32.1% | 50.2% | +18.1 | [+14.0, +22.3] | +5.9 |
| opened right skill reachable (labels from model judges, not checked by a person) | 580 | 32.1% | 50.2% | +18.1 | [+14.0, +22.3] | +5.9 |
| opened wrong skill (labels from model judges, not checked by a person) | 580 | 1.9% | 4.3% | +2.4 | [+0.5, +4.5] | +2.8 |
| no skill opened any (labels from model judges, not checked by a person) | 230 | 0.0% | 0.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| input tokens per request | 820 | 866374 | 865953 | -421 | [-14605, 14100] | - |
| usd per request | 820 | $0.1492 | $0.1476 | $-0.0016 | [$-0.0058, $0.0021] | - |

| model | no-skill requests with a resolver block | left out: no block record | over the 25% bar |
| --- | --- | --- | --- |
| anthropic:claude-opus-5-5 | 48.3% [39.1%, 57.6%] (58/120) | 0 | true |
| particle:particle-1 | 48.3% [39.1%, 57.6%] (58/120) | 0 | true |

Native visibility: saw an acceptable skill with a description on 100.0% (580/580) of skill-needing requests (labels from model judges, not checked by a person); target place: described 574, unknown 6.

| target place and outcome | pairs | A | B | B minus A | 95% interval | smallest detectable (80%) |
| --- | --- | --- | --- | --- | --- | --- |
| described: opened target skill | 574 | 28.0% | 43.7% | +15.7 | [+11.6, +19.7] | +5.8 |
| described: opened off target | 574 | 8.4% | 14.1% | +5.7 | [+2.8, +8.8] | +4.3 |
| described: saw right skill (labels from model judges, not checked by a person) | 574 | 100.0% | 100.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| described: opened right skill (labels from model judges, not checked by a person) | 574 | 32.4% | 50.7% | +18.3 | [+14.0, +22.4] | +6.0 |
| described: opened wrong skill (labels from model judges, not checked by a person) | 574 | 1.9% | 4.4% | +2.4 | [+0.5, +4.5] | +2.8 |
| described: input tokens per request | 574 | 1102853 | 1105135 | +2283 | [-17785, 21799] | - |
| described: usd per request | 574 | $0.1938 | $0.1914 | $-0.0025 | [$-0.0085, $0.0027] | - |
| unknown: opened target skill | 6 | 0.0% | 0.0% | +0.0 | - | - |
| unknown: opened off target | 6 | 0.0% | 0.0% | +0.0 | - | - |
| unknown: saw right skill (labels from model judges, not checked by a person) | 6 | 100.0% | 100.0% | +0.0 | - | - |
| unknown: opened right skill (labels from model judges, not checked by a person) | 6 | 0.0% | 0.0% | +0.0 | - | - |
| unknown: opened wrong skill (labels from model judges, not checked by a person) | 6 | 0.0% | 0.0% | +0.0 | - | - |
| unknown: input tokens per request | 6 | 1100603 | 1028411 | -72193 | - | - |
| unknown: usd per request | 6 | $0.1586 | $0.1464 | $-0.0122 | - | - |

| arm | trials | mean input tokens per request | mean dollars per request |
| --- | --- | --- | --- |
| native | 820 | 866374 | $0.1492 |
| resolver | 820 | 865953 | $0.1476 |
| resolver-pins | 820 | 870587 | $0.1562 |

### pi, 700 skills (anthropic:claude-opus-5-5, particle:particle-1)

|  | pairs | A | B | B minus A | 95% interval | smallest detectable (80%) |
| --- | --- | --- | --- | --- | --- | --- |
| opened target skill | 580 | 31.6% | 52.9% | +21.4 | [+16.7, +26.1] | +6.7 |
| opened off target | 580 | 7.4% | 16.4% | +9.0 | [+5.3, +12.7] | +5.3 |
| no skill opened written | 240 | 0.8% | 2.1% | +1.3 | [+0.0, +3.3] | +2.4 |
| saw right skill (labels from model judges, not checked by a person) | 576 | 100.0% | 100.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| saw right skill described (labels from model judges, not checked by a person) | 576 | 100.0% | 100.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| saw right skill name only (labels from model judges, not checked by a person) | 576 | 0.0% | 0.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| opened right skill (labels from model judges, not checked by a person) | 576 | 35.1% | 61.1% | +26.0 | [+20.9, +31.3] | +7.4 |
| opened right skill reachable (labels from model judges, not checked by a person) | 576 | 35.1% | 61.1% | +26.0 | [+20.9, +31.3] | +7.4 |
| opened wrong skill (labels from model judges, not checked by a person) | 576 | 2.4% | 4.7% | +2.3 | [+0.0, +4.7] | +3.4 |
| no skill opened any (labels from model judges, not checked by a person) | 230 | 0.0% | 0.4% | +0.4 | [+0.0, +1.3] | +0.9 |
| input tokens per request | 820 | 412665 | 417826 | +5160 | [-1373, 11446] | - |
| usd per request | 820 | $0.0896 | $0.0903 | +$0.0007 | [$-0.0042, $0.0049] | - |

| model | no-skill requests with a resolver block | left out: no block record | over the 25% bar |
| --- | --- | --- | --- |
| anthropic:claude-opus-5-5 | 38.3% [29.6%, 47.6%] (46/120) | 0 | true |
| particle:particle-1 | 38.3% [29.6%, 47.6%] (46/120) | 0 | true |

Native visibility: saw an acceptable skill with a description on 100.0% (576/576) of skill-needing requests (labels from model judges, not checked by a person); target place: described 570, unknown 6.

| target place and outcome | pairs | A | B | B minus A | 95% interval | smallest detectable (80%) |
| --- | --- | --- | --- | --- | --- | --- |
| described: opened target skill | 574 | 31.9% | 53.5% | +21.6 | [+16.8, +26.3] | +6.8 |
| described: opened off target | 574 | 7.5% | 16.6% | +9.1 | [+5.4, +12.9] | +5.3 |
| described: saw right skill (labels from model judges, not checked by a person) | 570 | 100.0% | 100.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| described: opened right skill (labels from model judges, not checked by a person) | 570 | 35.4% | 61.8% | +26.3 | [+21.1, +31.5] | +7.4 |
| described: opened wrong skill (labels from model judges, not checked by a person) | 570 | 2.5% | 4.7% | +2.3 | [+0.0, +4.8] | +3.4 |
| described: input tokens per request | 574 | 526557 | 533078 | +6521 | [-2061, 15023] | - |
| described: usd per request | 574 | $0.1176 | $0.1184 | +$0.0008 | [$-0.0060, $0.0066] | - |
| unknown: opened target skill | 6 | 0.0% | 0.0% | +0.0 | - | - |
| unknown: opened off target | 6 | 0.0% | 0.0% | +0.0 | - | - |
| unknown: saw right skill (labels from model judges, not checked by a person) | 6 | 100.0% | 100.0% | +0.0 | - | - |
| unknown: opened right skill (labels from model judges, not checked by a person) | 6 | 0.0% | 0.0% | +0.0 | - | - |
| unknown: opened wrong skill (labels from model judges, not checked by a person) | 6 | 0.0% | 0.0% | +0.0 | - | - |
| unknown: input tokens per request | 6 | 536405 | 523996 | -12409 | - | - |
| unknown: usd per request | 6 | $0.0931 | $0.0947 | +$0.0017 | - | - |

| arm | trials | mean input tokens per request | mean dollars per request |
| --- | --- | --- | --- |
| native | 820 | 412665 | $0.0896 |
| resolver | 820 | 417826 | $0.0903 |

### pi, 351 skills (anthropic:claude-opus-5-5, particle:particle-1)

|  | pairs | A | B | B minus A | 95% interval | smallest detectable (80%) |
| --- | --- | --- | --- | --- | --- | --- |
| opened target skill | 290 | 50.3% | 68.3% | +17.9 | [+12.7, +23.5] | +7.8 |
| opened off target | 290 | 9.0% | 12.1% | +3.1 | [-0.3, +6.6] | +5.0 |
| no skill opened written | 120 | 0.8% | 1.7% | +0.8 | [+0.0, +2.5] | +1.8 |
| saw right skill (labels from model judges, not checked by a person) | 286 | 100.0% | 100.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| saw right skill described (labels from model judges, not checked by a person) | 286 | 100.0% | 100.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| saw right skill name only (labels from model judges, not checked by a person) | 286 | 0.0% | 0.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| opened right skill (labels from model judges, not checked by a person) | 286 | 55.9% | 75.5% | +19.6 | [+13.9, +25.5] | +8.3 |
| opened right skill reachable (labels from model judges, not checked by a person) | 286 | 55.9% | 75.5% | +19.6 | [+13.9, +25.5] | +8.3 |
| opened wrong skill (labels from model judges, not checked by a person) | 286 | 0.7% | 1.0% | +0.3 | [+0.0, +1.1] | +0.8 |
| no skill opened any (labels from model judges, not checked by a person) | 115 | 0.0% | 0.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| input tokens per request | 410 | 155188 | 160561 | +5373 | [2174, 8605] | - |
| usd per request | 410 | $0.1048 | $0.1047 | $-0.0001 | [$-0.0068, $0.0057] | - |

| model | no-skill requests with a resolver block | left out: no block record | over the 25% bar |
| --- | --- | --- | --- |
| anthropic:claude-opus-5-5 | 27.5% [19.7%, 36.4%] (33/120) | 0 | true |
| particle:particle-1 | - | 0 | false |

Native visibility: saw an acceptable skill with a description on 100.0% (571/571) of skill-needing requests (labels from model judges, not checked by a person); target place: described 565, unknown 6.

| target place and outcome | pairs | A | B | B minus A | 95% interval | smallest detectable (80%) |
| --- | --- | --- | --- | --- | --- | --- |
| described: opened target skill | 287 | 50.9% | 69.0% | +18.1 | [+12.8, +23.7] | +7.8 |
| described: opened off target | 287 | 9.1% | 12.2% | +3.1 | [-0.3, +6.7] | +5.0 |
| described: saw right skill (labels from model judges, not checked by a person) | 283 | 100.0% | 100.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| described: opened right skill (labels from model judges, not checked by a person) | 283 | 56.5% | 76.3% | +19.8 | [+14.2, +25.7] | +8.2 |
| described: opened wrong skill (labels from model judges, not checked by a person) | 283 | 0.7% | 1.1% | +0.4 | [+0.0, +1.1] | +0.8 |
| described: input tokens per request | 287 | 199510 | 207042 | +7532 | [3082, 12144] | - |
| described: usd per request | 287 | $0.1402 | $0.1399 | $-0.0004 | [$-0.0103, $0.0081] | - |
| unknown: opened target skill | 3 | 0.0% | 0.0% | +0.0 | - | - |
| unknown: opened off target | 3 | 0.0% | 0.0% | +0.0 | - | - |
| unknown: saw right skill (labels from model judges, not checked by a person) | 3 | 100.0% | 100.0% | +0.0 | - | - |
| unknown: opened right skill (labels from model judges, not checked by a person) | 3 | 0.0% | 0.0% | +0.0 | - | - |
| unknown: opened wrong skill (labels from model judges, not checked by a person) | 3 | 0.0% | 0.0% | +0.0 | - | - |
| unknown: input tokens per request | 3 | 203973 | 203713 | -260 | - | - |
| unknown: usd per request | 3 | $0.1016 | $0.0986 | $-0.0030 | - | - |

| arm | trials | mean input tokens per request | mean dollars per request |
| --- | --- | --- | --- |
| native | 820 | 142757 | $0.0562 |
| resolver | 410 | 160561 | $0.1047 |

### pi, 100 skills (anthropic:claude-opus-5-5, particle:particle-1)

|  | pairs | A | B | B minus A | 95% interval | smallest detectable (80%) |
| --- | --- | --- | --- | --- | --- | --- |
| opened target skill | 580 | 51.7% | 71.4% | +19.7 | [+14.8, +24.7] | +7.1 |
| opened off target | 580 | 5.9% | 5.9% | +0.0 | [-2.3, +2.4] | +3.3 |
| no skill opened written | 240 | 0.0% | 1.3% | +1.3 | [+0.0, +2.9] | +2.1 |
| saw right skill (labels from model judges, not checked by a person) | 562 | 100.0% | 100.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| saw right skill described (labels from model judges, not checked by a person) | 562 | 100.0% | 100.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| saw right skill name only (labels from model judges, not checked by a person) | 562 | 0.0% | 0.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| opened right skill (labels from model judges, not checked by a person) | 562 | 54.1% | 74.4% | +20.3 | [+15.4, +25.4] | +7.1 |
| opened right skill reachable (labels from model judges, not checked by a person) | 562 | 54.1% | 74.4% | +20.3 | [+15.4, +25.4] | +7.1 |
| opened wrong skill (labels from model judges, not checked by a person) | 562 | 4.6% | 4.6% | +0.0 | [-1.9, +2.1] | +2.9 |
| no skill opened any (labels from model judges, not checked by a person) | 230 | 0.0% | 0.4% | +0.4 | [+0.0, +1.3] | +0.9 |
| input tokens per request | 820 | 61886 | 65073 | +3186 | [2063, 4334] | - |
| usd per request | 820 | $0.0439 | $0.0463 | +$0.0024 | [$0.0007, $0.0041] | - |

| model | no-skill requests with a resolver block | left out: no block record | over the 25% bar |
| --- | --- | --- | --- |
| anthropic:claude-opus-5-5 | 24.2% [16.8%, 32.8%] (29/120) | 0 | false |
| particle:particle-1 | 24.2% [16.8%, 32.8%] (29/120) | 0 | false |

Native visibility: saw an acceptable skill with a description on 100.0% (562/562) of skill-needing requests (labels from model judges, not checked by a person); target place: described 556, unknown 6.

| target place and outcome | pairs | A | B | B minus A | 95% interval | smallest detectable (80%) |
| --- | --- | --- | --- | --- | --- | --- |
| described: opened target skill | 574 | 52.3% | 72.1% | +19.9 | [+15.0, +25.1] | +7.2 |
| described: opened off target | 574 | 5.9% | 5.7% | -0.2 | [-2.4, +2.1] | +3.3 |
| described: saw right skill (labels from model judges, not checked by a person) | 556 | 100.0% | 100.0% | +0.0 | [+0.0, +0.0] | +0.0 |
| described: opened right skill (labels from model judges, not checked by a person) | 556 | 54.7% | 75.0% | +20.3 | [+15.5, +25.6] | +7.2 |
| described: opened wrong skill (labels from model judges, not checked by a person) | 556 | 4.7% | 4.7% | +0.0 | [-2.0, +2.1] | +2.9 |
| described: input tokens per request | 574 | 80653 | 84680 | +4027 | [2505, 5574] | - |
| described: usd per request | 574 | $0.0593 | $0.0626 | +$0.0033 | [$0.0010, $0.0058] | - |
| unknown: opened target skill | 6 | 0.0% | 0.0% | +0.0 | - | - |
| unknown: opened off target | 6 | 0.0% | 16.7% | +16.7 | - | - |
| unknown: saw right skill (labels from model judges, not checked by a person) | 6 | 100.0% | 100.0% | +0.0 | - | - |
| unknown: opened right skill (labels from model judges, not checked by a person) | 6 | 0.0% | 16.7% | +16.7 | - | - |
| unknown: opened wrong skill (labels from model judges, not checked by a person) | 6 | 0.0% | 0.0% | +0.0 | - | - |
| unknown: input tokens per request | 6 | 77012 | 76001 | -1012 | - | - |
| unknown: usd per request | 6 | $0.0382 | $0.0365 | $-0.0017 | - | - |

| arm | trials | mean input tokens per request | mean dollars per request |
| --- | --- | --- | --- |
| native | 820 | 61886 | $0.0439 |
| resolver | 820 | 65073 | $0.0463 |

## Pins (1,500 skills, Hermes, OpenClaw and Pi pooled; A is the resolver alone, B the resolver with pins)

|  | pairs | A | B | B minus A | 95% interval | smallest detectable (80%) |
| --- | --- | --- | --- | --- | --- | --- |
| pinned targets (bar +10.0) | 228 | 48.2% | 57.5% | +9.2 | [+1.3, +17.1] | +11.3 |
| unpinned requests (floor -3.0) | 932 | 36.3% | 35.7% | -0.5 | [-2.8, +1.6] | +3.1 |

Verdict: pins stay a documented option.

## Set T success (pooled over setups)

|  | pairs | A | B | B minus A | 95% interval | smallest detectable (80%) |
| --- | --- | --- | --- | --- | --- | --- |
| 1500 skills | 288 | 6.3% | 5.9% | -0.3 | [-3.5, +2.1] | +4.0 |
| 351 skills | 288 | 10.4% | 10.8% | +0.3 | [-2.4, +3.1] | +4.0 |
| claude-code (not powered per harness) | 96 | 8.3% | 7.3% | -1.0 | [-4.2, +2.1] | +4.5 |
| codex (not powered per harness) | 96 | 8.3% | 5.2% | -3.1 | [-9.4, +2.1] | +8.2 |
| hermes (not powered per harness) | 192 | 8.3% | 10.4% | +2.1 | [-2.6, +7.3] | +7.1 |
| pi (not powered per harness) | 192 | 8.3% | 8.3% | +0.0 | [-2.6, +2.6] | +3.7 |
