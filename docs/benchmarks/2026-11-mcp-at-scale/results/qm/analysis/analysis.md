# MCP at scale: analysis

3488 trials, 3468 scored, 20 INFRA (counted, never scored). Differences in points with 95% ranges, clustered by core tool.

Exploratory analysis without an interim receipt. These are not counted decisions.

## Decision 2 and 3: slip point, holding, prune advice

| harness | label | 300-30 | 150-30 | 75-30 | result | vs Opus mean at 300 | named | $/request 30, 150, 300 | advice |
|---|---|---|---|---|---|---|---|---|---|
| qm | Opus harness | 0.2 [-2.1, 3.0] | not tested | not tested | holds through 300 | - | - | 0.0233, 0.0267, 0.0304 | pruning is not needed for accuracy on this harness |

## Set T: task success, 300 against 30, setups pooled

Difference 0.0 [-4.8, 4.8] over 62 pairs (2 with an INFRA side left out).

## Decision 4: mechanism

No mechanism arm in these trials.

## Decision 1: gbrain surface

Margin 10.0 points. Decision: gbrain setup pins full. request_tools: no FIX-METHOD.

| surface | starter half vs full | full-only half vs full | cost to other requests | passes |
|---|---|---|---|---|
| full | reference | reference | -1.3 [-3.2, 0.0] | yes |
| starter | 14.3 [3.2, 27.0] | -37.3 [-49.6, -25.4] | -0.6 [-3.8, 1.8] | no |

## INFRA

| harness | model | arm | set | rung | trials | INFRA |
|---|---|---|---|---|---|---|
| qm | particle/particle-1 | native | R | 30 | 320 | 3 {"no outcomes":3} |
| qm | anthropic/claude-opus-5-5 | native | R | 30 | 320 | 1 {"no outcomes":1} |
| qm | particle/particle-1 | native | R | 75 | 320 | 1 {"no outcomes":1} |
| qm | anthropic/claude-opus-5-5 | native | R | 75 | 320 | 2 {"no outcomes":2} |
| qm | particle/particle-1 | native | R | 150 | 320 | 1 {"no outcomes":1} |
| qm | anthropic/claude-opus-5-5 | native | R | 150 | 320 | 2 {"no outcomes":2} |
| qm | particle/particle-1 | native | R | 300 | 320 | 3 {"no outcomes":3} |
| qm | particle/particle-1 | native | T | 300 | 32 | 2 {"no outcomes":2} |
| qm | anthropic/claude-opus-5-5 | gbrain-full | R | 150 | 160 | 2 {"no outcomes":2} |
| qm | anthropic/claude-opus-5-5 | gbrain-starter | G | 150 | 240 | 1 {"no outcomes":1} |
| qm | anthropic/claude-opus-5-5 | gbrain-full | G | 150 | 240 | 2 {"no outcomes":2} |
