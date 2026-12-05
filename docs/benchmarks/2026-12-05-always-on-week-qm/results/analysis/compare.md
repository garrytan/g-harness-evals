# Always-on week QM comparison (main@bb78521e vs always-on-week-2026-11)

Bootstrap: 10000 resamples of tasks, then repetitions within each task, seed 20261123; 95% percentile intervals.

| Comparison | Pairs (dropped) | Mean difference | 95% interval | Pairs up / down / same |
|---|---:|---:|---|---|
| qm-opus-native-week (main@bb78521e) - qm-opus-native-week (#594) | 40 (0) | +14.17 pts | +5.00 to +24.17 | 16 / 1 / 23 |
| qm-opus-native-week (main@bb78521e) - cc-opus-bare-week (#594) | 40 (0) | +16.67 pts | +6.67 to +27.50 | 17 / 0 / 23 |
| qm-opus-native-week (main@bb78521e) - cc-opus-files-week (#594) | 40 (0) | -22.50 pts | -37.50 to -8.33 | 2 / 19 / 19 |
| qm-opus-native-week (main@bb78521e) - cc-opus-gbrain-week (#594) | 40 (0) | -61.67 pts | -74.17 to -48.33 | 0 / 37 / 3 |

| Task | New QM passes | #594 QM passes | Delta |
|---|---:|---:|---:|
| wk-01-quarrendon-call-moves | 5 / 12 | 0 / 12 | +5 |
| wk-02-tansley-cutover-week | 0 / 12 | 0 / 12 | +0 |
| wk-03-tamsin-handover | 3 / 12 | 0 / 12 | +3 |
| wk-04-marrow-qbr-week | 5 / 12 | 3 / 12 | +2 |
| wk-05-carrowmere-maintenance-week | 0 / 12 | 0 / 12 | +0 |
| wk-06-tansleigh-swap-week | 2 / 12 | 0 / 12 | +2 |
| wk-07-q4-kickoff-week | 0 / 12 | 0 / 12 | +0 |
| wk-08-thornbury-mill-week | 3 / 12 | 0 / 12 | +3 |
| wk-09-agrisupply-rollout-week | 1 / 12 | 0 / 12 | +1 |
| wk-10-brackenwater-cutover-week | 1 / 12 | 0 / 12 | +1 |

- **Part-ran verdict (R111):** ran (40/40 build ok, 40/40 write, 40/40 post-restart read, 10/10 expected tasks).
- **Same-DM resume (`wk-04-marrow-qbr-week` `resume`):** 3/4 (baseline #594 QM: 3/4).
- **Scope isolation:** 0 DM scope leaks across 2781 shown DM recall items (258 own personal, 2523 member-channel); 0 channel cross-conversation leaks; 0 memory-tool scope leaks; 0 directory-sync anomalies.
- **SQL inclusion (pre-ask eligible member-channel checks):** 27/27.
- **Surface cache (`channel_messages`):** 0 non-empty of 356 rows; 0 memory tool calls.
