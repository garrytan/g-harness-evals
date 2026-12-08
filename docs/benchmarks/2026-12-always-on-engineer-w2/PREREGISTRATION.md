# Always-on engineer Wave 2: gstack v1.109.0.0 and gbrain v0.60.809.0 on Claude Opus 5.5 and Gemini 4 Neon (always-on-engineer-w2-2026-12)

Written 2026-12-07 before any counted trial; frozen when merged to `main`. Machine plan: [week-run.json](week-run.json). Half-way window list: [look-windows.json](look-windows.json). Prior Wave 1 interim baseline: [always-on-engineer-2026-12](../2026-12-always-on-engineer/report.md).

**Question:** After Wave 1 stopped with null solve lift and 2.5x to 4.7x treatment cost overhead from gstack review loops and gbrain import failures, do the updated builds (`gstack v1.109.0.0` at `0d0b83de2ab3` and `gbrain v0.60.809.0` at `2006bf8fa90e`) solve more sequential real-repository tickets, repeat fewer mistakes, or cut convention failures at a practical cost across **Claude Opus 5.5** (Claude Code) and **Gemini 4 Neon** (Gemini CLI)?

## Eval loop

- Size: counted run
- Paid budget: $2,200 (all model and embedding calls routed through the metering proxy; covers the 8 counted setups plus pilot and Stage-0 accounting under the $2,200 all-in spend stop; Ubicloud `standard-4` compute estimated separately at ~$21.21)
- Model judge: none (deterministic hidden-test, full-suite regression, linter, formatter, and type-checker grader from Wave 1)

## What the result changes

- **Recommend `both` on a model (primary family):** Unchanged `scripts/week-eng/analysis.py` runs a per-model Holm-of-3 primary family (`alpha = 0.05`, two-sided `p_holm` paired with unadjusted 95% window-clustered bootstrap confidence intervals) comparing `both` minus `plain` on solved tickets, repeats per week, and convention failures after feedback. If `both` improves solved tickets (positive delta) or cuts repeats per week or convention failures after feedback (negative delta) with `p_holm < 0.05`, we publish `both` as the recommended always-on coding configuration for that model alongside its cost-per-solved-ticket ratio.
- **Recommend a single add-on on a model (secondary family):** Unchanged `scripts/week-eng/analysis.py` runs a per-model Holm-of-3 secondary family (`alpha = 0.05`, two-sided `p_holm` paired with unadjusted 95% window-clustered bootstrap confidence intervals) on **solved tickets only** for `gstack` minus `plain`, `gbrain` minus `plain`, and `both` minus the better single add-on. If a single add-on clears `p_holm < 0.05` on solved tickets with a positive delta (without `both` beating it at `p_holm < 0.05`), we publish that single add-on as the recommended configuration alongside its cost-per-solved-ticket ratio.
- **Stop recommending or cut:** If neither `both` (across the three primary measures) nor a single add-on (on solved tickets) clears `p_holm < 0.05` against `plain` (or if regressions per ticket rise), we publish the null or loss plainly, keep `plain` as the cost-sensitive default whenever overhead exceeds 1.3x per solved ticket, and deliver per-ticket failure traces to the gstack and gbrain maintainers.
- **Publish the first Gemini 4 Neon always-on coding rows:** Verified Gemini 4 Neon results in Gemini CLI enter the benchmark tables beside Claude Opus 5.5 with safety-stop counts reported separately if any occur.

## Stage 0

- Unforced activation: 100.0% (`gbrain`-only setups get no prompt mention of `gbrain` and achieved 10 of 10 = 100.0% strictly unforced recall across the 5-ticket pilot plus 2 of 2 in Stage-0, with 0 of 14 on plain; `gstack` and `both` setups carry Wave 1's unchanged 1-sentence `pin.told.gstack` told-installed disclosure naming `/build-check`, `/review`, and `/learn` with unforced choice, no forced hooks, and no mid-run nudges, achieving 20 of 20 = 100.0% in the pilot and 7 of 7 in Stage-0; 0/4 Stop-hook blocks, 0/4 waivers, 0/4 specialist subagents, 0/4 heavy review doc reads, 0/6 memory poisoning, and 13/13 sandbox hygiene checks passed)
- Baseline pass rate: 50.0% (primary baseline ceiling denominator is the 5-ticket dev pilot plain baseline on `caddy-2026-10-08`: 3 of 5 = 60.0% for `cc-opus-plain` and 2 of 5 = 40.0% for `gm-neon-plain`, pooled 5 of 10 = 50.0%, well below the 75% ceiling and corroborated by Wave 1's 15-window `cc-opus-plain` baseline of 41 of 109 = 37.6%; the narrower 2-ticket Stage-0 smoke subset solved 3 of 4 = 75.0%: 2 of 2 `cc-opus-plain` and 1 of 2 `gm-neon-plain`)
- Plain-arm false-positive marker rate: 0.0% (0 of 4 plain Stage-0 trials and 0 of 10 plain pilot trials read or invoked any gstack or gbrain tool; clean-baseline preflights and leak audits passed)
- Stage-0 spend: $22.78 ($22.779329 reconciled to $0.000000 across `trials.jsonl`, `proxy-usage.ndjson`, and `ledger.sqlite` over 1,752 entries with 0 charged reservations; includes $5.44 calibration run B1 that identified Gemini CLI 0.68.0's $3.32 to $3.80 worst-case proxy reservations and set `lease_headroom_usd: 7.0`)
- Stage-0 receipt: stage0-receipt.json
- Stage-0 receipt sha256: 8dcf101b608accce55d10a608dbb5f7f9039f0e92d454879629b79f92547e966
- Keyless and replay preflights: `bun scripts/eval-rigor/selftest.ts` passed (2/2 clean baselines, 10/10 planted mutations caught). Stage-0 vs pilot overlap on dev window `caddy-2026-10-08` tickets 1 to 2 achieved 13 of 13 (100.0%) exact ticket-level replay stability across all 7 shared setups (0.0 pp ticket-level difference; corroborated by 12 of 12 agreement in Wave 1's `caddy-2026-10-08` pilot). That overlap is a **1-window ticket-level replay stability check**, not a `>=2`-window cluster-level `aa-preflight.ts` variance estimate; window-level variance is anchored by Wave 1's 15-window baseline and the 12 counted windows, gated by the 6-window operational interim look. Shipped `gemini-cli@0.68.0` kept default output settings (~726 to 1,043 output tokens per Gemini 4 Neon request across Stage-0 and pilot, 0 empty HTTP 200 replies, 0 safety stops).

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

- Part under test ran: yes (40 of 40 scored pilot trials across all 8 setups on uncounted dev window `caddy-2026-10-08` tickets 1 to 5, $59.93 settled across 6 shard ledgers with $0.000000 ledger diff, 0 infra/model/harness/timeout errors, 0 safety stops, 0 charged reservations; every setup stayed well under its 10% pilot cap: $2.82 / $2.36 / $5.35 / $5.68 across Claude Opus 5.5 and $9.37 / $10.14 / $11.72 / $12.49 across Gemini 4 Neon; `cc-opus-gbrain` logged 10 gbrain calls across 5/5 tickets with `history_imported=1/1` and `sync_nonzero=0`)
- Tasks can be supplied: yes (all 12 balanced counted windows from Wave 1's seeded run order are pinned by `window_sha256` in [week-run.json](week-run.json) with 12 oracle-verified tickets each; 53 total clean Stage-0 plus pilot trials materialized and graded cleanly)

## Interim look

- Look at: 6 of 12 units (first 6 balanced windows in [look-windows.json](look-windows.json): 2 TypeScript, 2 Go, 2 Python; 72 tickets per setup, 576 counted tickets total)
- Stop bounds: operational, safety, and budget gate only at 6 of 12 windows (no early superiority or futility stop at 6 windows, because 6 independent windows sit below the 10-cluster inferential floor in [docs/methodology.md](../../methodology.md) item 10). [week-run.json](week-run.json) sets `interim_descriptive_only: true`, so `scripts/frontier-harbor/week-plan.ts` `buildGo()` fails closed if any planned setup lacks cell counts or exceeds 10% combined `infra_errors + harness_errors` (or if spend exceeds the $2,200 stop), keeps every model in `continue` regardless of unchanged `scripts/week-eng/analysis.py`'s descriptive interim flags (`p_t < 0.003` with positive delta; non-binding futility below +3 percentage points), and `checkGo()` refuses any `stop` decision on an `interim_descriptive_only` plan. Stop and fix before releasing the second half if infrastructure plus harness errors exceed 10% in any setup, any clean-baseline or leak-audit check fails, or the re-projected total passes the $2,200 spend stop.

## Cost projection

- Spend stop: $2,200
- Pilot-priced projection: $1,801.50
- Projection receipt: plan-cost-receipt.json

All 8 setups (0 unpriced, 0 over lease) are priced by `scripts/plan-cost.ts` from the 53 clean scored Stage-0 plus pilot trials (5 to 7 scored tickets per setup): $1,658.86 expected remaining model spend (per-setup upper 95% sum $1,956.44), $59.93 settled across the 6 Pilot v8 shard ledgers (covering all 8 setups across 40 trials), and $82.71 default `standard-16` VM allowance in the receipt (~$21.21 at the actual `standard-4` rate of $0.129/hr), giving $1,801.50 expected ($2,099.09 upper 95%) in `plan-cost-receipt.json`. Adding the separate $22.78 Stage-0 v8 smoke spend brings combined Wave 2 API plus VM spend to $1,824.28 expected ($2,121.87 upper 95%), still comfortably under the $2,200 spend stop.

## Design, pins, and frozen analysis

- **Balanced 12-window grid (1,152 counted tickets):** First 12 windows of Wave 1's seeded run order (4 TypeScript: `nitro`, `xstate`, `react-router`, `svelte`; 4 Go: `quic-go`, `mcp-go`, `sh`, `go-sdk`; 4 Python: `pandera`, `xarray`, `black`, `pdm`) x 1 run x 8 setups (each "setup" or cell pairs one model and harness with one of four configurations: `plain`, `gbrain`, `gstack`, or `both`). Runs as 16 sequential shards (2 per setup alternating odd/even windows so both shards cross the 6-window interim look together) on ephemeral `standard-4` Ubicloud VMs destroyed on exit.
- **Pinned builds:** `garrytan/gstack v1.109.0.0` (`0d0b83de2ab3ce6ee4024495d66f799bc181bc82`), `garrytan/gbrain v0.60.809.0` (`2006bf8fa90e10c44f173e8a0519f7d5f7966708`), Claude Code `2.1.322` (`anthropic:claude-opus-5-5`, `lease_headroom_usd: 2.8`), and Gemini CLI `0.68.0` (`google:gemini-4-neon`, `lease_headroom_usd: 7.0`, shipped utility housekeeping models kept as shipped and metered), all pinned in [scripts/frontier-harbor/pin-week-eng-2026-12.json](../../../scripts/frontier-harbor/pin-week-eng-2026-12.json).
- **Shipped gbrain transcript-ingest coverage across hosts:** The same between-ticket setup and `gstack-gbrain-sync.ts --incremental` commands run across both hosts, keeping shipped `gstack v1.109.0.0` (`0d0b83de2ab3`) unmodified. At that commit, `gstack-memory-ingest.ts` (`walkAllSources`) walks `~/.claude/projects` and `~/.codex/sessions` only and does not read `~/.gemini/tmp`. Accordingly, Claude Code `gbrain` and `both` setups receive repository history, code memory, prior-ticket transcript ingest, gbrain MCP recall, and persisted memory files, whereas Gemini CLI `gbrain` and `both` setups receive repository history, code memory, gbrain MCP recall, and persisted memory files without automatic prior-ticket transcript ingest. Confirmatory hypothesis tests are within-model only; cross-model `gbrain` comparisons are descriptive, and the memory-stage summary row from `sync.log` (recorded in run evidence when an explicit import count is printed, or null when omitted) makes this shipped-product difference visible alongside the sync logs.
- **Frozen grading, leak checks, and statistics:** Unchanged Wave 1 deterministic verifier, history-scrubbed bundles, egress blocklist, `scripts/week-eng/week-release-audit.ts` trajectory audit (any later-release fetch counts as not solved), `sandbox-hygiene.json` checks, and unchanged `scripts/week-eng/analysis.py` (per model: Holm-of-3 primary family comparing `both` minus `plain` on solved tickets, repeats per week, and convention failures after feedback; Holm-of-3 secondary family comparing `gstack` vs `plain`, `gbrain` vs `plain`, and `both` vs better single add-on on solved tickets; two-sided `p_holm` with unadjusted 95% window-clustered bootstrap confidence intervals, 10,000 draws; safety-filter stops reported separately and counted as not solved; mid-trial restart port collisions counted as `harness_error`; smallest detectable paired difference ~15 percentage points across 12 windows).
