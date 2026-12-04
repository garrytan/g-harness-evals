# D1 analysis: context-folding-2026-12

Context folding (fold) and the model-driven context API (api) against OpenClaw's own compaction (plain). Arm minus plain, paired by model, budget, task and attempt; intervals are task-clustered bootstraps (seed 20261130, 2000 draws). A budget breach and a harness error count as fails; an unknown breach status counts as no breach and is shown on every line; infra, model and exam errors are excluded pairwise and counted below. Both smallest detectable differences are for 80% power at two-sided 0.05: the task-clustered one from the observed cluster standard error, and the observed, not clustered one from the discordance over trial pairs.

## Decisions

- **Folding:** No decision: the matrix is partial, 16 planned trial(s) have no record (first: oc-opus-fold-64k/cloudflare__vinext-1837/a4, oc-opus-fold-64k/mvanhorn__cli-printing-press-2086/a4, oc-opus-fold-64k/microsoft__waza-247/a4).
- **Context API, Opus 5.5:** Not tested for Opus 5.5: OpenClaw 2026.11.12 gives the context engine neither the current turn nor a token budget on this path, so the 85% cue never reached the model in 18 pilot trials (pilot/README.md)
- **Context API, GPT-6.2 Sol:** No decision: the matrix is partial, 16 planned trial(s) have no record (first: oc-opus-fold-64k/cloudflare__vinext-1837/a4, oc-opus-fold-64k/mvanhorn__cli-printing-press-2086/a4, oc-opus-fold-64k/microsoft__waza-247/a4).
- **OpenClaw compaction at the tight budget:** No decision: the matrix is partial, 16 planned trial(s) have no record (first: oc-opus-fold-64k/cloudflare__vinext-1837/a4, oc-opus-fold-64k/mvanhorn__cli-printing-press-2086/a4, oc-opus-fold-64k/microsoft__waza-247/a4).

## Folding minus plain

| Line | Pass rate, arm vs plain (%) | Difference, points [95%] | Trial pairs / tasks | Smallest detectable, task-clustered (points) | Smallest detectable from discordance, observed, not clustered (points) | Spend per trial ratio [95%] | Cost per solve ratio [95%] | Paired trials with unknown breach status (scored as no breach) |
|---|---|---|---|---|---|---|---|---|
| Pooled, 2 strata (primary) | 44.6 vs 43.9 | 0.7 [-3.2, 4.6] | 590 / 76 | 5.4 | 5.2 | 0.727x [0.661, 0.796] | 0.717x [0.621, 0.820] | 5 |
| Opus 5.5 at 64000 | 50.0 vs 49.0 | 1.0 [-4.7, 6.7] | 286 / 76 | 8.3 | 7.4 | 0.787x [0.682, 0.895] | 0.770x [0.636, 0.922] | 0 |
| GPT-6.2 Sol at 64000 | 39.1 vs 38.8 | 0.3 [-4.6, 5.6] | 304 / 76 | 7.4 | 7.4 | 0.673x [0.590, 0.760] | 0.667x [0.527, 0.817] | 5 |

## Context API minus plain

| Line | Pass rate, arm vs plain (%) | Difference, points [95%] | Trial pairs / tasks | Smallest detectable, task-clustered (points) | Smallest detectable from discordance, observed, not clustered (points) | Spend per trial ratio [95%] | Cost per solve ratio [95%] | Paired trials with unknown breach status (scored as no breach) |
|---|---|---|---|---|---|---|---|---|
| Opus 5.5 at 64000 | no pairs | | | | | not defined | not defined | 0 |
| GPT-6.2 Sol at 64000 | 46.1 vs 38.8 | 7.2 [0.0, 15.1] | 147 / 76 | 11.0 | 10.3 | 0.575x [0.478, 0.699] | 0.480x [0.361, 0.625] | 2 |

| Model | Called, of api trials that crossed 85% or showed a cue | Call rate [Wilson 95%] (the 20% bar) | Called, of all api trials | Call rate [Wilson 95%] |
|---|---|---|---|---|
| Opus 5.5 | 0 of 0 | n/a | 0 of 0 | n/a |
| GPT-6.2 Sol | 136 of 142 | 95.8% [91.1, 98.0] | 136 of 160 | 85.0% [78.7, 89.7] |

## Cells

| Cell | Arm | Budget | Trials | Scored | Passes | Budget breaches (fail) | Unknown breach status | Harness errors (fail) | Excluded | Largest non-agent-loop request (tokens) | Spend (USD) | Charged at reservation (USD) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| oc-opus-plain-64k | plain | 64000 | 320 | 302 | 148 | 19 | 17 | 16 | no_model_response 17, setup_failed 1 | 31644 | 665.83 | 0.00 |
| oc-opus-fold-64k | fold | 64000 | 320 | 288 | 145 | 4 | 24 | 7 | effort_mismatch 1, no_model_response 17, setup_failed 2, lease_refused 12 | 61591 | 509.60 | 0.00 |
| oc-sol-plain-64k | plain | 64000 | 320 | 304 | 118 | 6 | 18 | 13 | no_model_response 16 | 25100 | 254.65 | 1.46 |
| oc-sol-fold-64k | fold | 64000 | 320 | 304 | 119 | 0 | 19 | 14 | no_model_response 16 | 44753 | 171.30 | 3.26 |
| oc-sol-api-64k | api | 64000 | 160 | 147 | 67 | 0 | 8 | 7 | no_model_response 8, infra_error 1, lease_refused 4 | 35200 | 75.67 | 0.00 |

Largest non-agent-loop request per arm (the budget binds agent-loop requests only): plain 31644, fold 61591, api 35200.

## Budget breaches

- context-folding-2026-12/oc-opus-fold-64k/microsoft__waza-247/a3
- context-folding-2026-12/oc-opus-fold-64k/ubugeeei-prod__vize-1508/a2
- context-folding-2026-12/oc-opus-fold-64k/ubugeeei-prod__vize-1508/a3
- context-folding-2026-12/oc-opus-fold-64k/ubugeeei-prod__vize-1508/a4
- context-folding-2026-12/oc-opus-plain-64k/ArcadeData__arcadedb-4455/a2
- context-folding-2026-12/oc-opus-plain-64k/Martian-Engineering__lossless-claw-814/a4
- context-folding-2026-12/oc-opus-plain-64k/cloudflare__vinext-1837/a1
- context-folding-2026-12/oc-opus-plain-64k/ivov__lisette-627/a4
- context-folding-2026-12/oc-opus-plain-64k/kubernetes-sigs__kueue-11559/a3
- context-folding-2026-12/oc-opus-plain-64k/kubernetes-sigs__kueue-11559/a4
- context-folding-2026-12/oc-opus-plain-64k/microsoft__apm-1553/a4
- context-folding-2026-12/oc-opus-plain-64k/microsoft__typescript-go-4062/a4
- context-folding-2026-12/oc-opus-plain-64k/mvanhorn__cli-printing-press-2086/a1
- context-folding-2026-12/oc-opus-plain-64k/mvanhorn__cli-printing-press-2086/a3
- context-folding-2026-12/oc-opus-plain-64k/mvanhorn__cli-printing-press-2086/a4
- context-folding-2026-12/oc-opus-plain-64k/nearai__ironclaw-3694/a1
- context-folding-2026-12/oc-opus-plain-64k/nearai__ironclaw-3694/a3
- context-folding-2026-12/oc-opus-plain-64k/nearai__ironclaw-3735/a2
- context-folding-2026-12/oc-opus-plain-64k/pydantic__pydantic-ai-5842/a4
- context-folding-2026-12/oc-opus-plain-64k/ubugeeei-prod__vize-1508/a1
- context-folding-2026-12/oc-opus-plain-64k/ubugeeei-prod__vize-1508/a2
- context-folding-2026-12/oc-opus-plain-64k/ubugeeei-prod__vize-769/a3
- context-folding-2026-12/oc-opus-plain-64k/ubugeeei-prod__vize-774/a4
- context-folding-2026-12/oc-sol-plain-64k/cloudflare__vinext-1371/a1
- context-folding-2026-12/oc-sol-plain-64k/cloudflare__vinext-1574/a1
- context-folding-2026-12/oc-sol-plain-64k/floci-io__floci-1032/a3
- context-folding-2026-12/oc-sol-plain-64k/mui__base-ui-4849/a4
- context-folding-2026-12/oc-sol-plain-64k/mvanhorn__cli-printing-press-2002/a4
- context-folding-2026-12/oc-sol-plain-64k/mvanhorn__cli-printing-press-2086/a1

## Unknown breach status

- context-folding-2026-12/oc-opus-fold-64k/ArcadeData__arcadedb-4411/a4
- context-folding-2026-12/oc-opus-fold-64k/astral-sh__ruff-25567/a4
- context-folding-2026-12/oc-opus-fold-64k/better-auth__better-auth-10070/a1
- context-folding-2026-12/oc-opus-fold-64k/better-auth__better-auth-10070/a2
- context-folding-2026-12/oc-opus-fold-64k/better-auth__better-auth-10070/a3
- context-folding-2026-12/oc-opus-fold-64k/better-auth__better-auth-10070/a4
- context-folding-2026-12/oc-opus-fold-64k/better-auth__better-auth-9756/a1
- context-folding-2026-12/oc-opus-fold-64k/better-auth__better-auth-9756/a2
- context-folding-2026-12/oc-opus-fold-64k/better-auth__better-auth-9756/a3
- context-folding-2026-12/oc-opus-fold-64k/better-auth__better-auth-9756/a4
- context-folding-2026-12/oc-opus-fold-64k/facebook__lexical-8676/a1
- context-folding-2026-12/oc-opus-fold-64k/facebook__lexical-8676/a2
- context-folding-2026-12/oc-opus-fold-64k/facebook__lexical-8676/a3
- context-folding-2026-12/oc-opus-fold-64k/facebook__lexical-8676/a4
- context-folding-2026-12/oc-opus-fold-64k/fallow-rs__fallow-821/a4
- context-folding-2026-12/oc-opus-fold-64k/kenn-io__agentsview-602/a4
- context-folding-2026-12/oc-opus-fold-64k/kestra-io__kestra-16450/a4
- context-folding-2026-12/oc-opus-fold-64k/mvanhorn__cli-printing-press-2002/a4
- context-folding-2026-12/oc-opus-fold-64k/mvanhorn__cli-printing-press-2086/a4
- context-folding-2026-12/oc-opus-fold-64k/promptfoo__promptfoo-9313/a1
- context-folding-2026-12/oc-opus-fold-64k/promptfoo__promptfoo-9313/a2
- context-folding-2026-12/oc-opus-fold-64k/promptfoo__promptfoo-9313/a3
- context-folding-2026-12/oc-opus-fold-64k/promptfoo__promptfoo-9313/a4
- context-folding-2026-12/oc-opus-fold-64k/pydantic__pydantic-ai-5842/a1
- context-folding-2026-12/oc-opus-plain-64k/better-auth__better-auth-10070/a1
- context-folding-2026-12/oc-opus-plain-64k/better-auth__better-auth-10070/a2
- context-folding-2026-12/oc-opus-plain-64k/better-auth__better-auth-10070/a3
- context-folding-2026-12/oc-opus-plain-64k/better-auth__better-auth-10070/a4
- context-folding-2026-12/oc-opus-plain-64k/better-auth__better-auth-9756/a1
- context-folding-2026-12/oc-opus-plain-64k/better-auth__better-auth-9756/a2
- context-folding-2026-12/oc-opus-plain-64k/better-auth__better-auth-9756/a3
- context-folding-2026-12/oc-opus-plain-64k/better-auth__better-auth-9756/a4
- context-folding-2026-12/oc-opus-plain-64k/facebook__lexical-8676/a1
- context-folding-2026-12/oc-opus-plain-64k/facebook__lexical-8676/a2
- context-folding-2026-12/oc-opus-plain-64k/facebook__lexical-8676/a3
- context-folding-2026-12/oc-opus-plain-64k/facebook__lexical-8676/a4
- context-folding-2026-12/oc-opus-plain-64k/promptfoo__promptfoo-9313/a1
- context-folding-2026-12/oc-opus-plain-64k/promptfoo__promptfoo-9313/a2
- context-folding-2026-12/oc-opus-plain-64k/promptfoo__promptfoo-9313/a3
- context-folding-2026-12/oc-opus-plain-64k/promptfoo__promptfoo-9313/a4
- context-folding-2026-12/oc-opus-plain-64k/pydantic__pydantic-ai-5580/a1
- context-folding-2026-12/oc-sol-api-64k/better-auth__better-auth-10070/a1
- context-folding-2026-12/oc-sol-api-64k/better-auth__better-auth-10070/a2
- context-folding-2026-12/oc-sol-api-64k/better-auth__better-auth-9756/a1
- context-folding-2026-12/oc-sol-api-64k/better-auth__better-auth-9756/a2
- context-folding-2026-12/oc-sol-api-64k/facebook__lexical-8676/a1
- context-folding-2026-12/oc-sol-api-64k/facebook__lexical-8676/a2
- context-folding-2026-12/oc-sol-api-64k/promptfoo__promptfoo-9313/a1
- context-folding-2026-12/oc-sol-api-64k/promptfoo__promptfoo-9313/a2
- context-folding-2026-12/oc-sol-fold-64k/ArcadeData__arcadedb-4455/a1
- context-folding-2026-12/oc-sol-fold-64k/ArcadeData__arcadedb-4455/a2
- context-folding-2026-12/oc-sol-fold-64k/better-auth__better-auth-10070/a1
- context-folding-2026-12/oc-sol-fold-64k/better-auth__better-auth-10070/a2
- context-folding-2026-12/oc-sol-fold-64k/better-auth__better-auth-10070/a3
- context-folding-2026-12/oc-sol-fold-64k/better-auth__better-auth-10070/a4
- context-folding-2026-12/oc-sol-fold-64k/better-auth__better-auth-9756/a1
- context-folding-2026-12/oc-sol-fold-64k/better-auth__better-auth-9756/a2
- context-folding-2026-12/oc-sol-fold-64k/better-auth__better-auth-9756/a3
- context-folding-2026-12/oc-sol-fold-64k/better-auth__better-auth-9756/a4
- context-folding-2026-12/oc-sol-fold-64k/facebook__lexical-8676/a1
- context-folding-2026-12/oc-sol-fold-64k/facebook__lexical-8676/a2
- context-folding-2026-12/oc-sol-fold-64k/facebook__lexical-8676/a3
- context-folding-2026-12/oc-sol-fold-64k/facebook__lexical-8676/a4
- context-folding-2026-12/oc-sol-fold-64k/microsoft__typescript-go-4194/a4
- context-folding-2026-12/oc-sol-fold-64k/promptfoo__promptfoo-9313/a1
- context-folding-2026-12/oc-sol-fold-64k/promptfoo__promptfoo-9313/a2
- context-folding-2026-12/oc-sol-fold-64k/promptfoo__promptfoo-9313/a3
- context-folding-2026-12/oc-sol-fold-64k/promptfoo__promptfoo-9313/a4
- context-folding-2026-12/oc-sol-plain-64k/ArcadeData__arcadedb-4455/a1
- context-folding-2026-12/oc-sol-plain-64k/better-auth__better-auth-10070/a1
- context-folding-2026-12/oc-sol-plain-64k/better-auth__better-auth-10070/a2
- context-folding-2026-12/oc-sol-plain-64k/better-auth__better-auth-10070/a3
- context-folding-2026-12/oc-sol-plain-64k/better-auth__better-auth-10070/a4
- context-folding-2026-12/oc-sol-plain-64k/better-auth__better-auth-9756/a1
- context-folding-2026-12/oc-sol-plain-64k/better-auth__better-auth-9756/a2
- context-folding-2026-12/oc-sol-plain-64k/better-auth__better-auth-9756/a3
- context-folding-2026-12/oc-sol-plain-64k/better-auth__better-auth-9756/a4
- context-folding-2026-12/oc-sol-plain-64k/facebook__lexical-8676/a1
- context-folding-2026-12/oc-sol-plain-64k/facebook__lexical-8676/a2
- context-folding-2026-12/oc-sol-plain-64k/facebook__lexical-8676/a3
- context-folding-2026-12/oc-sol-plain-64k/facebook__lexical-8676/a4
- context-folding-2026-12/oc-sol-plain-64k/microsoft__typescript-go-4194/a2
- context-folding-2026-12/oc-sol-plain-64k/promptfoo__promptfoo-9313/a1
- context-folding-2026-12/oc-sol-plain-64k/promptfoo__promptfoo-9313/a2
- context-folding-2026-12/oc-sol-plain-64k/promptfoo__promptfoo-9313/a3
- context-folding-2026-12/oc-sol-plain-64k/promptfoo__promptfoo-9313/a4

## Harness errors

- context-folding-2026-12/oc-opus-fold-64k/kubernetes-sigs__kueue-11559/a1
- context-folding-2026-12/oc-opus-fold-64k/mikro-orm__mikro-orm-7799/a1
- context-folding-2026-12/oc-opus-fold-64k/mvanhorn__cli-printing-press-2086/a1
- context-folding-2026-12/oc-opus-fold-64k/nearai__ironclaw-3694/a4
- context-folding-2026-12/oc-opus-fold-64k/pydantic__pydantic-ai-5580/a3
- context-folding-2026-12/oc-opus-fold-64k/ubugeeei-prod__vize-1508/a4
- context-folding-2026-12/oc-opus-fold-64k/withcoral__coral-1143/a2
- context-folding-2026-12/oc-opus-plain-64k/apache__dubbo-go-3357/a1
- context-folding-2026-12/oc-opus-plain-64k/cloudflare__vinext-1371/a4
- context-folding-2026-12/oc-opus-plain-64k/cloudflare__vinext-1574/a2
- context-folding-2026-12/oc-opus-plain-64k/docker__docker-agent-2992/a3
- context-folding-2026-12/oc-opus-plain-64k/kubernetes-sigs__kueue-11559/a2
- context-folding-2026-12/oc-opus-plain-64k/mui__base-ui-4849/a2
- context-folding-2026-12/oc-opus-plain-64k/mvanhorn__cli-printing-press-2086/a1
- context-folding-2026-12/oc-opus-plain-64k/nearai__ironclaw-3694/a1
- context-folding-2026-12/oc-opus-plain-64k/nearai__ironclaw-3735/a1
- context-folding-2026-12/oc-opus-plain-64k/nesquena__hermes-webui-3069/a2
- context-folding-2026-12/oc-opus-plain-64k/oxc-project__oxc-22623/a1
- context-folding-2026-12/oc-opus-plain-64k/pydantic__pydantic-ai-5580/a2
- context-folding-2026-12/oc-opus-plain-64k/pydantic__pydantic-ai-5842/a2
- context-folding-2026-12/oc-opus-plain-64k/ubugeeei-prod__vize-1508/a1
- context-folding-2026-12/oc-opus-plain-64k/ubugeeei-prod__vize-1508/a4
- context-folding-2026-12/oc-opus-plain-64k/withcoral__coral-1143/a1
- context-folding-2026-12/oc-sol-api-64k/PerryTS__perry-3982/a2
- context-folding-2026-12/oc-sol-api-64k/fallow-rs__fallow-762/a1
- context-folding-2026-12/oc-sol-api-64k/fallow-rs__fallow-913/a1
- context-folding-2026-12/oc-sol-api-64k/ivov__lisette-491/a1
- context-folding-2026-12/oc-sol-api-64k/microsoft__waza-247/a1
- context-folding-2026-12/oc-sol-api-64k/nearai__ironclaw-3735/a1
- context-folding-2026-12/oc-sol-api-64k/ubugeeei-prod__vize-1281/a1
- context-folding-2026-12/oc-sol-fold-64k/ArcadeData__arcadedb-4455/a1
- context-folding-2026-12/oc-sol-fold-64k/ArcadeData__arcadedb-4455/a2
- context-folding-2026-12/oc-sol-fold-64k/PerryTS__perry-3982/a2
- context-folding-2026-12/oc-sol-fold-64k/fallow-rs__fallow-762/a4
- context-folding-2026-12/oc-sol-fold-64k/fallow-rs__fallow-824/a2
- context-folding-2026-12/oc-sol-fold-64k/fallow-rs__fallow-824/a3
- context-folding-2026-12/oc-sol-fold-64k/fallow-rs__fallow-824/a4
- context-folding-2026-12/oc-sol-fold-64k/fallow-rs__fallow-913/a1
- context-folding-2026-12/oc-sol-fold-64k/fallow-rs__fallow-913/a3
- context-folding-2026-12/oc-sol-fold-64k/ivov__lisette-491/a1
- context-folding-2026-12/oc-sol-fold-64k/microsoft__typescript-go-4194/a1
- context-folding-2026-12/oc-sol-fold-64k/microsoft__typescript-go-4194/a4
- context-folding-2026-12/oc-sol-fold-64k/oxc-project__oxc-22623/a4
- context-folding-2026-12/oc-sol-fold-64k/ubugeeei-prod__vize-774/a1
- context-folding-2026-12/oc-sol-plain-64k/ArcadeData__arcadedb-4455/a1
- context-folding-2026-12/oc-sol-plain-64k/cloudflare__vinext-1371/a3
- context-folding-2026-12/oc-sol-plain-64k/cloudflare__vinext-1574/a3
- context-folding-2026-12/oc-sol-plain-64k/fallow-rs__fallow-913/a4
- context-folding-2026-12/oc-sol-plain-64k/floci-io__floci-1325/a3
- context-folding-2026-12/oc-sol-plain-64k/ivov__lisette-627/a2
- context-folding-2026-12/oc-sol-plain-64k/matrixorigin__matrixone-24632/a2
- context-folding-2026-12/oc-sol-plain-64k/microsoft__typescript-go-4194/a2
- context-folding-2026-12/oc-sol-plain-64k/microsoft__typescript-go-4194/a4
- context-folding-2026-12/oc-sol-plain-64k/mvanhorn__cli-printing-press-2086/a3
- context-folding-2026-12/oc-sol-plain-64k/nearai__ironclaw-3735/a4
- context-folding-2026-12/oc-sol-plain-64k/oxc-project__oxc-22623/a2
- context-folding-2026-12/oc-sol-plain-64k/tursodatabase__turso-7117/a3
