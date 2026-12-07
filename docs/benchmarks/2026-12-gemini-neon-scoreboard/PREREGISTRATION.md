# Gemini 4 Neon Public Coding Scoreboard Refresh (gemini-neon-scoreboard-2026-12)

Written 2026-12-07 before any counted trial; frozen when merged to `main`. Machine plan: [prereg-harbor.json](prereg-harbor.json). Analysis spec: [analysis-spec.json](analysis-spec.json).

**Question:** On the exact 52 public Terminal-Bench 2.1 development tasks from our [November frontier harness study](../2026-11-07-frontier-harness/report.md), how do Google's Gemini CLI, Pi, Hermes Agent, and OpenClaw compare when running Gemini 4 Neon (`google:gemini-4-neon`) at pinned high thinking effort, and how do those results sit alongside our published Claude Opus 5.5 and GPT-6.1 Sol rows?

## Eval loop

- Size: counted run
- Paid budget: $500 (up to $440 across four counted harness leases, $50 rerun reserve for infrastructure faults, and $9.00 settled in Stage-0 smoke; Ubicloud `standard-4` compute estimated at ~$2.13 separately)
- Model judge: none (every Terminal-Bench 2.1 task grades deterministically by running its container test suite)

## What the result changes

- **Publish Gemini 4 Neon on the main coding scoreboard:** Any harness that finishes with complete accounting gets a verified row in `docs/scoreboard/entries/gemini-neon-scoreboard-2026-12.json` and the generated README ranking table, ranked by cost per solved task with a pass-rate non-inferiority guard on rank 1.
- **Pick the recommended harness for Gemini 4 Neon:** If a third-party harness stays within 15 percentage points of Google's Gemini CLI (Holm-adjusted paired non-inferiority, `alpha = 0.05`) at a lower paired cost per solved task, we recommend it as the cheaper way to run Neon on terminal coding tasks.
- **Flag safety-filter sensitivity:** If Google safety stops (any `safety_stop` recorded by [runner/proxy/stops.ts](../../../runner/proxy/stops.ts), i.e., `finishReason:<X>` or `blockReason:<any>`) exceed `safety_flag_share` (5% of recorded trials in [analysis-spec.json](analysis-spec.json)) in any harness, the scoreboard carries the stop rate beside its pass rate and publishes a sensitivity check with safety-stopped trials excluded.

## Stage 0

- Unforced activation: 100.0% (16 of 16 live trials executed native `google:gemini-4-neon` tool loops with `thinking_level: high` on all 179 model calls and `thoughtSignature` replay on all 163 multi-turn requests)
- Baseline pass rate: 43.8% (7 of 16 scored trials passed on 4 non-trivial tasks: `feal-linear-cryptanalysis`, `feal-differential-cryptanalysis`, `nginx-request-logging`, and `configure-git-webserver`, well below the 75% ceiling; 58.3%, 7 of 12, excluding 4 Google safety-filter stops)
- Plain-arm false-positive marker rate: 0.0% (0 of 16 trials showed any external skill, drive, or hosted web-tool contamination; clean-arm and sandbox-hygiene preflights passed)
- Stage-0 spend: $9.00 ($9.003745 reconciled to $0.000000 across `ledger.sqlite`, `proxy-usage.ndjson`, and `trials.jsonl`; 85.0% implicit cache hit rate; 15 of 16 trials completed cleanly and 1 ended in an OpenClaw harness error after a `PROHIBITED_CONTENT` safety stop, with 0 infrastructure, container, auth, or timeout errors)
- Stage-0 safety stops: 25.0% (4 of 16 trials in `stage0-receipt.json`). Because 2 of the 4 Stage-0 tasks are FEAL cryptanalysis tasks, the 52-task rate may differ; if any harness exceeds 5% of its 104 counted trials (rule above), the scoreboard flags safety-filter sensitivity and publishes both primary and safety-excluded pass rates.
- Stage-0 receipt: stage0-receipt.json
- Stage-0 receipt sha256: 43f29367e8cea8e68baa47570cdddf23ce58ff0a0875482174f0ccb326c1db71

## Pilot

| Arm | Arm budget | Pilot cap |
|---|---:|---:|
| neon-gemini-cli | $220 | $22.00 |
| neon-pi | $60 | $6.00 |
| neon-hermes | $70 | $7.00 |
| neon-openclaw | $90 | $9.00 |

- Part under test ran: yes (Stage-0 ran as our combined pre-count pilot on one shared $23.00 lease at concurrency 2; all four native-Google harnesses installed at pinned versions, passed 4/4 keyless fake-upstream trials, executed 16/16 live Stage-0 trials at `thinking_level: high` with 15 completed and 1 safety-triggered OpenClaw harness error, and graded deterministically with 0 infrastructure faults; no separate per-arm pilot shards will run before the counted wave, as individual $6/$7/$9 pilot caps sit below `plan.ts`'s $10.36 concurrency-2 reservation floor and would require concurrency 1 if ever run standalone)
- Tasks can be supplied: yes (all 52 public Terminal-Bench 2.1 tasks are pinned by tree digest `76b4a01e975d` in [scripts/frontier-harbor/pin.json](../../../scripts/frontier-harbor/pin.json) at upstream Terminal-Bench 2.1 commit `d49e28f1e4dd`, and all 4 Stage-0 tasks materialized and graded cleanly)

## Design, pins, and scoreboard plan

- **Model and transport:** `google:gemini-4-neon` over the metering proxy's direct Google route (`generativelanguage.googleapis.com/v1beta`), priced from `runner/pricing/prices-2026-11-29.json` ($3/M input, $15/M output including thinking tokens, $0.15/M implicit cache read, flat across the 1,048,576-token window). Output is capped at 65,536 tokens (`GEMINI_MAX_OUTPUT`; 65,535 on Hermes) and hosted web tools are disabled and refused.
- **Pinned harnesses and effort:** Gemini CLI `0.68.0` (`@google/gemini-cli`, `thinkingLevel: HIGH` via `modelConfigs.customOverrides`, shipped housekeeping allowed on `gemini-3-flash-preview` and `gemini-3.1-pro-preview-customtools`), Pi `1.5.0` (`@earendil-works/pi-coding-agent`, `--thinking high`), Hermes Agent `v0.23.1` (commit `3b4215785882`, `reasoning_effort: high`), and OpenClaw `2026.10.6` (`thinkingDefault: high`). All four run plain with no gstack or gbrain installed. QM is excluded because `yc-software/qm` `main` (`ad4caa6b3b6c`) currently has no native Google Gemini provider or `google-generative-ai` custom-provider protocol.
- **Grid and grading:** 4 harnesses x 52 tasks x 2 attempts = 416 trials, ordered by seed `harn50-frontier-2026-11-07`, run on four parallel `standard-4` Ubicloud VMs (`concurrency: 2`, one harness per shard, destroyed on exit). Primary scores come strictly from each task's deterministic pytest verifier via [scripts/frontier-harbor/to-trials.ts](../../../scripts/frontier-harbor/to-trials.ts) (so any safety-stopped trial that fails the verifier or exits non-zero fails in the scored set, while any trial whose container already passes the verifier keeps its verifier pass). Separately, we join each shard's `proxy-usage.ndjson` lines to `trials.jsonl` via `frontier.harbor_trial` (`key` or `slot:<harbor_trial>`, matching [scripts/frontier-harbor/shootout.ts](../../../scripts/frontier-harbor/shootout.ts) `loadShootout`) to count every trial with any `safety_stop` marker from [runner/proxy/stops.ts](../../../runner/proxy/stops.ts), apply `safety_flag_share: 0.05`, and compute the safety-excluded sensitivity pass rate.
- **Analysis and spend stop:** Primary family compares Pi, Hermes Agent, and OpenClaw against home harness Gemini CLI using [scripts/frontier-harbor/analyze.ts](../../../scripts/frontier-harbor/analyze.ts) (paired task-clustered bootstrap, seed 7, 10,000 draws, Holm-adjusted `alpha = 0.05`, 15-point non-inferiority margin). Descriptive cross-model comparisons pair the same 52 tasks against published Claude Opus 5.5 and GPT-6.1 Sol records from `frontier-harness-2026-11`. Stage-0 projects $234.10 expected billed API spend ($163.50 excluding one transient stream-drop reservation); hard shard leases ($220 / $60 / $70 / $90 = $440) plus $50 held back in `reserve_usd` cap the counted run at $490 ($500 total including Stage-0). Infrastructure reruns run within each shard's remaining lease headroom by default; drawing on `reserve_usd` requires a logged pre-rerun shard-lease amendment keeping total leases `<= $490`. If a shard hits its lease limit, any HTTP 402-refused trial is recorded by `to-trials.ts` as `termination: "model_error"` (`lease_refused`, `cap_stop: true`) and never silently backfilled (`vm-run.sh` may finish later smaller trials that fit the remaining lease). `analyze.ts` excludes `model_error` trials pairwise from scored pass rates and reports `cap_stop` and `unstarted` counts per cell; any cell with `cap_stop > 0` or `unstarted > 0` is flagged as incomplete accounting rather than claiming full 104/104 coverage, and we additionally report the worst-case bound treating every `cap_stop` or `unstarted` trial as a failure.
- **Scoreboard entry plan:** After results merge, we add `docs/scoreboard/entries/gemini-neon-scoreboard-2026-12.json` (`schema: "harness-evals/scoreboard-entry@1"`, `role: "main"`, `task_set.id: "terminal-bench-2.1-dev-public"`, `effort.label: "effort-pinned: high"`, `use_case: "codegen"`, four cells `neon-gemini-cli`, `neon-pi`, `neon-hermes`, `neon-openclaw`), link the raw archive release, add a `scripts/verify/runs/` recipe, and rebuild `docs/scoreboard.md` and `README.md` with `bun scripts/scoreboard/build.ts`.
