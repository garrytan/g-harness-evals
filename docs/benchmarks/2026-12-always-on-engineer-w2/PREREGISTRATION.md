# Always-on engineer Wave 2: gstack v1.109.0.0 and gbrain v0.60.809.0 on Claude Opus 5.5 and Gemini 4 Neon (always-on-engineer-w2-2026-12)

Written 2026-12-07 before any counted trial; frozen when merged to `main`. Machine plan: [week-run.json](week-run.json). Half-way window list: [look-windows.json](look-windows.json). Prior Wave 1 interim baseline: [always-on-engineer-2026-12](../2026-12-always-on-engineer/report.md).

**Question:** After Wave 1 stopped with null solve lift and 2.5x to 4.7x treatment cost overhead from gstack review loops and gbrain import failures, do the updated builds (`gstack v1.109.0.0` at `0d0b83de2ab3` and `gbrain v0.60.809.0` at `2006bf8fa90e`) solve more sequential real-repository tickets, repeat fewer mistakes, or cut convention failures at a practical cost across **Claude Opus 5.5** (Claude Code) and **Gemini 4 Neon** (Gemini CLI)?

## Eval loop

- Size: counted run
- Paid budget: $2,200 (all model and embedding calls routed through the metering proxy; covers up to $2,160 across the 8 counted setups plus pilot/smoke accounting, bounded by the $2,200 spend stop; Ubicloud `standard-4` compute estimated separately at ~$21.21)
- Model judge: none (deterministic hidden-test, full-suite regression, linter, formatter, and type-checker grader from Wave 1)

## What the result changes

- **Recommend gstack, gbrain, or both on a model:** If the paired 95% confidence interval for `both` (or a single add-on) minus `plain` sits above 0 on solved tickets, or below 0 on repeats per week or convention failures after feedback (Holm-adjusted primary family, `alpha = 0.05`), we publish that setup as the recommended always-on coding configuration for that model alongside its cost-per-solved-ticket ratio.
- **Stop recommending or cut:** If `both` cannot be separated from `plain` across all three primary measures (or raises regressions per ticket), we publish the null or loss plainly, keep `plain` as the cost-sensitive default whenever overhead exceeds 1.3x per solved ticket, and deliver per-ticket failure traces to the gstack and gbrain maintainers.
- **Publish the first Gemini 4 Neon always-on coding rows:** Verified Gemini 4 Neon results in Gemini CLI enter the benchmark tables beside Claude Opus 5.5 with safety-stop counts reported separately if any occur.

## Stage 0

- Unforced activation: 100.0% (all live gstack and gbrain treatment trials invoked `/build-check`, `/review`, `/learn`, or `gbrain` recall without manual nudges; 0/4 Stop-hook blocks, 0/4 waivers, 0/4 specialist subagents, 0/4 heavy review doc reads, 0/6 memory poisoning, and 13/13 sandbox hygiene checks passed)
- Baseline pass rate: 50.0% (Stage-0 `gm-neon-plain` solved 1 of 2 on dev window `caddy-2026-10-08`, and the 5-ticket pilot below recorded 3 of 5 = 60.0% for `cc-opus-plain` and 2 of 5 = 40.0% for `gm-neon-plain`, pooled 5 of 10 = 50.0%; Wave 1's full 15-window interim look recorded 41 of 109 = 37.6% for `cc-opus-plain`; all well below the 75% ceiling; Stage-0 `cc-opus-plain` passed 2 of 2 on the mechanical 2-ticket subset)
- Plain-arm false-positive marker rate: 0.0% (0 of 4 plain Stage-0 trials and 0 of 10 plain pilot trials read or invoked any gstack or gbrain tool; clean-baseline preflights and leak audits passed)
- Stage-0 spend: $22.78 ($22.779329 reconciled to $0.000000 across `trials.jsonl`, `proxy-usage.ndjson`, and `ledger.sqlite` over 1,752 entries with 0 charged reservations; includes $5.44 calibration run B1 that identified Gemini CLI 0.68.0's $3.32 to $3.80 worst-case proxy reservations and set `lease_headroom_usd: 7.0`)
- Stage-0 receipt: stage0-receipt.json
- Stage-0 receipt sha256: 92c80afb4b8aada840df86687d3de9773f5e4c2e2131b1f99a8f2d50a1e890c5
- Keyless and A/A preflights: `bun scripts/eval-rigor/selftest.ts` passed (2/2 clean baselines, 10/10 planted mutations caught); `bun scripts/eval-rigor/aa-preflight.ts --strict-replicates --mdd 15` passed on both `cc-opus-plain` and `gm-neon-plain` using exact Wave 2 pin replicates across Stage-0 and pilot `t1..t2` (`within_task_sd = 0.0`, `null_diff_half_width = 0.0 pp <= 15 pp`; 13 of 13 = 100.0% agreement across all 7 overlapping setups, corroborated by 12 of 12 agreement in Wave 1's `caddy-2026-10-08` pilot). Shipped `gemini-cli@0.68.0` kept default output settings (~726 to 1,043 output tokens per Gemini 4 Neon request across Stage-0 and pilot, 0 empty HTTP 200 replies, 0 safety stops).

## Pilot

| Arm | Arm budget | Pilot cap |
|---|---:|---:|
| cc-opus-plain | $115 | $11.50 |
| cc-opus-gbrain | $105 | $10.50 |
| cc-opus-gstack | $210 | $21.00 |
| cc-opus-both | $220 | $22.00 |
| gm-neon-plain | $310 | $31.00 |
| gm-neon-gbrain | $340 | $34.00 |
| gm-neon-gstack | $420 | $42.00 |
| gm-neon-both | $440 | $44.00 |

- Part under test ran: yes (40 of 40 scored pilot trials across all 8 setups on uncounted dev window `caddy-2026-10-08` tickets 1 to 5, $59.93 settled with $0.000000 ledger diff, 0 infra/model/harness/timeout errors, 0 safety stops, 0 charged reservations; every setup stayed well under its 10% pilot cap: $2.82 / $2.36 / $5.35 / $5.68 across Claude Opus 5.5 and $9.37 / $10.14 / $11.72 / $12.49 across Gemini 4 Neon; `cc-opus-gbrain` logged 10 gbrain calls across 5/5 tickets with `history_imported=1/1` and `sync_nonzero=0`)
- Tasks can be supplied: yes (all 12 balanced counted windows from Wave 1's seeded run order are pinned by `window_sha256` in [week-run.json](week-run.json) with 12 oracle-verified tickets each; 53 total clean Stage-0 plus pilot trials materialized and graded cleanly)

## Interim look

- Look at: 6 of 12 units (first 6 balanced windows in [look-windows.json](look-windows.json): 2 TypeScript, 2 Go, 2 Python; 72 tickets per setup, 576 counted tickets total)
- Stop bounds: operational, safety, and budget gate only at 6 of 12 windows (no early superiority or futility stop at 6 windows, because 6 independent windows sit below the 10-cluster inferential floor in [docs/methodology.md](../../methodology.md) item 10). [week-run.json](week-run.json) sets `interim_descriptive_only: true`, so `scripts/frontier-harbor/week-plan.ts` `buildGo()` keeps every model in `continue` regardless of unchanged `scripts/week-eng/analysis.py`'s descriptive interim flags (`p_t < 0.003` with positive delta; non-binding futility below +3 percentage points). Stop and fix before releasing the second half only if infrastructure or harness errors exceed 10% in any setup, any clean-baseline or leak-audit check fails, or the re-projected total passes the $2,200 spend stop.

## Cost projection

- Spend stop: $2,200
- Pilot-priced projection: $1,801.50
- Projection receipt: plan-cost-receipt.json

All 8 setups (0 unpriced, 0 over lease) are priced by `scripts/plan-cost.ts` from the 53 clean scored Stage-0 plus pilot trials (5 to 7 scored tickets per setup): $1,658.86 expected remaining model spend (per-setup upper 95% sum $1,956.44), $59.93 across the 6 pilot ledgers ($82.71 including Stage-0 v8), and $82.71 default `standard-16` VM allowance in the receipt (~$21.21 at the actual `standard-4` rate of $0.129/hr), giving $1,801.50 expected ($2,099.09 upper 95%) under the $2,200 spend stop.

## Design, pins, and frozen analysis

- **Balanced 12-window grid (1,152 counted tickets):** First 12 windows of Wave 1's seeded run order (4 TypeScript: `nitro`, `xstate`, `react-router`, `svelte`; 4 Go: `quic-go`, `mcp-go`, `sh`, `go-sdk`; 4 Python: `pandera`, `xarray`, `black`, `pdm`) x 1 run x 8 setups (each "setup" or cell pairs one model and harness with one of four configurations: `plain`, `gbrain`, `gstack`, or `both`). Runs as 16 sequential shards (2 per setup alternating odd/even windows so both shards cross the 6-window interim look together) on ephemeral `standard-4` Ubicloud VMs destroyed on exit.
- **Pinned builds:** `garrytan/gstack v1.109.0.0` (`0d0b83de2ab3ce6ee4024495d66f799bc181bc82`), `garrytan/gbrain v0.60.809.0` (`2006bf8fa90e10c44f173e8a0519f7d5f7966708`), Claude Code `2.1.322` (`anthropic:claude-opus-5-5`, `lease_headroom_usd: 2.8`), and Gemini CLI `0.68.0` (`google:gemini-4-neon`, `lease_headroom_usd: 7.0`, shipped utility housekeeping models kept as shipped and metered), all pinned in [scripts/frontier-harbor/pin-week-eng-2026-12.json](../../../scripts/frontier-harbor/pin-week-eng-2026-12.json).
- **Shipped gbrain transcript-ingest coverage across hosts:** The same between-ticket setup and `gstack-gbrain-sync.ts --incremental` commands run across both hosts, keeping shipped `gstack v1.109.0.0` (`0d0b83de2ab3`) unmodified. At that commit, `gstack-memory-ingest.ts` (`walkAllSources`) walks `~/.claude/projects` and `~/.codex/sessions` only and does not read `~/.gemini/tmp`. Accordingly, Claude Code `gbrain` and `both` setups receive repository history, code memory, prior-ticket transcript ingest, gbrain MCP recall, and persisted memory files, whereas Gemini CLI `gbrain` and `both` setups receive repository history, code memory, gbrain MCP recall, and persisted memory files without automatic prior-ticket transcript ingest. Confirmatory hypothesis tests are within-model only; cross-model `gbrain` comparisons are descriptive, and per-ticket ingested memory counts from `sync.log` are recorded in the run evidence so this shipped-product difference is visible in the data.
- **Frozen grading, leak checks, and statistics:** Unchanged Wave 1 deterministic verifier, history-scrubbed bundles, egress blocklist, `scripts/week-eng/week-release-audit.ts` trajectory audit (any later-release fetch counts as not solved), `sandbox-hygiene.json` checks, and unchanged `scripts/week-eng/analysis.py` (per model: Holm-of-3 primary family comparing `both` minus `plain` on solved tickets, repeats per week, and convention failures after feedback; Holm-of-3 secondary family for `gstack` vs `plain`, `gbrain` vs `plain`, and `both` vs better single add-on; 95% window-clustered bootstrap, 10,000 draws; safety-filter stops reported separately and counted as not solved; mid-trial restart port collisions counted as `harness_error`; smallest detectable paired difference ~15 percentage points across 12 windows).
