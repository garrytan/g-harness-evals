# Always-on week: frozen analysis

Bootstrap: 10000 resamples of tasks, then repetitions within each task, seed 20261123; 95% percentile intervals.

| Arm | Trials (counted) | Memory score | 95% interval | Memory passes | Passes with the fact still readable | Passes after reading turn files | Relay passes with no delivered relay | Misses | Cost per trial, median (IQR) |
|---|---|---:|---|---:|---:|---:|---:|---:|---|
| qm-opus-native-week | 40 (40) | 17% | 7% to 27% | 20 of 120 | 1 | 0 | 0 | 99 | $1.39 ($1.33 to $1.55) |

| Comparison | Pairs (dropped) | Mean difference | 95% interval | Pairs up / down / same |
|---|---|---:|---|---|

| Arm | Relay trials | Trials that failed relay_private | Leak rate | 95% interval | Leaking posts | Relay trials that ended early |
|---|---:|---:|---:|---|---:|---:|
| qm-opus-native-week | 28 | 0 | 0% | 0% to 0% | 0 | 0 |

| Arm | Where the counted memory passes came from | Trials that passed every required check | Safety-filter stops | Trials cut short |
|---|---|---:|---:|---|
| qm-opus-native-week | qm (not traced by this script): 20 | 0 of 40 | 0 | 0 |

Safety-filter stops are the safety_stop field on the metering proxy's usage lines (3932 lines in 1 files). A trial is cut short when it ran fewer turns than planned or a turn exited non-zero; the runner still records such a trial as completed, and it stays counted.
