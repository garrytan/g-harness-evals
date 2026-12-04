# D1 analysis: context-folding-2026-12

Context folding (fold) and the model-driven context API (api) against OpenClaw's own compaction (plain). Arm minus plain, paired by model, budget, task and attempt; intervals are task-clustered bootstraps (seed 20261130, 2000 draws). A budget breach and a harness error count as fails; an unknown breach status counts as no breach and is shown on every line; infra, model and exam errors are excluded pairwise and counted below. Both smallest detectable differences are for 80% power at two-sided 0.05: the task-clustered one from the observed cluster standard error, and the observed, not clustered one from the discordance over trial pairs.

## Decisions

- **Folding:** Ship Folding with unfold(id) in gbrain's OpenClaw context engine (ownsCompaction: true), for GBRA-108 to land: spend per trial at 0.8x or lower with the upper bound below 1 and the pass lower bound above -5.0 points. Pass 1.8 points [-1.7, 5.5], 602 trial pairs over 76 tasks; spend 0.716x [0.651, 0.784]; 11 paired trial(s) with an unknown breach status, scored as no breach. This describes what happens when a squeezed 64K window overflows; it does not by itself show gains at full windows.
- **Context API, Opus 5.5:** Not tested for Opus 5.5: OpenClaw 2026.11.12 gives the context engine neither the current turn nor a token budget on this path, so the 85% cue never reached the model in 18 pilot trials (pilot/README.md)
- **Context API, GPT-6.2 Sol:** Turn the context API on for GPT-6.2 Sol in the engine, for GBRA-108: the call rate 95.8% [91.1, 98.0] of 142 api trials that crossed 85% or showed a cue (85.0% of all 160) is above 20.0%, and pass rate up at least 5.0 points with the lower bound above 0, and spend per trial at 0.8x or lower with the upper bound below 1 and the pass lower bound above -5.0 points. Before it ships, OpenClaw needs a host call to re-assemble the current turn on demand: the eval plugin applies a model compaction by failing the next budget check on purpose. Pass 9.2 points [2.0, 17.8], 151 trial pairs over 76 tasks; spend 0.576x [0.479, 0.698]; 2 paired trial(s) with an unknown breach status, scored as no breach. This describes what happens when a squeezed 64K window overflows; it does not by itself show gains at full windows.
- **OpenClaw compaction at the tight budget:** OpenClaw's own compaction broke at 64000 tokens (29 harness error(s), 25 budget breach(es), 2 trial(s) logging a failed compaction in the plain cells): file the upstream bug report with a repro (openclaw-upstream-pr).

## Folding minus plain

| Line | Pass rate, arm vs plain (%) | Difference, points [95%] | Trial pairs / tasks | Smallest detectable, task-clustered (points) | Smallest detectable from discordance, observed, not clustered (points) | Spend per trial ratio [95%] | Cost per solve ratio [95%] | Paired trials with unknown breach status (scored as no breach) |
|---|---|---|---|---|---|---|---|---|
| Pooled, 2 strata (primary) | 45.7 vs 43.9 | 1.8 [-1.7, 5.5] | 602 / 76 | 5.0 | 5.3 | 0.716x [0.651, 0.784] | 0.692x [0.602, 0.787] | 11 |
| Opus 5.5 at 64000 | 52.2 vs 48.9 | 3.3 [-2.2, 8.9] | 298 / 76 | 8.0 | 7.5 | 0.762x [0.661, 0.868] | 0.718x [0.595, 0.860] | 6 |
| GPT-6.2 Sol at 64000 | 39.1 vs 38.8 | 0.3 [-4.6, 5.6] | 304 / 76 | 7.4 | 7.4 | 0.673x [0.590, 0.760] | 0.667x [0.527, 0.817] | 5 |

## Context API minus plain

| Line | Pass rate, arm vs plain (%) | Difference, points [95%] | Trial pairs / tasks | Smallest detectable, task-clustered (points) | Smallest detectable from discordance, observed, not clustered (points) | Spend per trial ratio [95%] | Cost per solve ratio [95%] | Paired trials with unknown breach status (scored as no breach) |
|---|---|---|---|---|---|---|---|---|
| Opus 5.5 at 64000 | no pairs | | | | | not defined | not defined | 0 |
| GPT-6.2 Sol at 64000 | 47.4 vs 38.2 | 9.2 [2.0, 17.8] | 151 / 76 | 11.3 | 10.5 | 0.576x [0.479, 0.698] | 0.463x [0.349, 0.595] | 2 |

| Model | Called, of api trials that crossed 85% or showed a cue | Call rate [Wilson 95%] (the 20% bar) | Called, of all api trials | Call rate [Wilson 95%] |
|---|---|---|---|---|
| Opus 5.5 | 0 of 0 | n/a | 0 of 0 | n/a |
| GPT-6.2 Sol | 136 of 142 | 95.8% [91.1, 98.0] | 136 of 160 | 85.0% [78.7, 89.7] |

## Cells

| Cell | Arm | Budget | Trials | Scored | Passes | Budget breaches (fail) | Unknown breach status | Harness errors (fail) | Excluded | Largest non-agent-loop request (tokens) | Spend (USD) | Charged at reservation (USD) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| oc-opus-plain-64k | plain | 64000 | 320 | 302 | 148 | 19 | 17 | 16 | no_model_response 17, setup_failed 1 | 31644 | 665.83 | 0.00 |
| oc-opus-fold-64k | fold | 64000 | 320 | 300 | 157 | 4 | 24 | 7 | effort_mismatch 1, no_model_response 17, setup_failed 2 | 61591 | 509.60 | 0.00 |
| oc-sol-plain-64k | plain | 64000 | 320 | 304 | 118 | 6 | 18 | 13 | no_model_response 16 | 25100 | 254.65 | 1.46 |
| oc-sol-fold-64k | fold | 64000 | 320 | 304 | 119 | 0 | 19 | 14 | no_model_response 16 | 44753 | 171.30 | 3.26 |
| oc-sol-api-64k | api | 64000 | 160 | 151 | 71 | 0 | 8 | 7 | no_model_response 8, infra_error 1 | 35200 | 75.67 | 0.00 |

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
