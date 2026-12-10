# Always-on engineer Wave 3: gstack v1.109.3.0 and gbrain v0.60.832.0 on Claude Opus 5.5 and Gemini 4 Neon (always-on-engineer-w3-2026-12)

Written 2026-12-10 before any counted trial; frozen when merged to `main`. Machine plan: [week-run.json](week-run.json). Half-way window list: [look-windows.json](look-windows.json). Prior runs: [Wave 1](../2026-12-always-on-engineer/report.md), [Wave 2](../2026-12-always-on-engineer-w2/report.md).

**Question:** After fixing Wave 2's Opus reservation stops, Review Army cost overhead, `gbrain` PGLite lock races, unbudgeted `recall` dumps, and missing cross-ticket transcript embeddings, do `gstack v1.109.3.0` (`e48e88d9997f`) and `gbrain v0.60.832.0` (`2d91f8067435`) solve more sequential real-repository tickets, repeat fewer mistakes, or cut convention failures at a practical cost on **Claude Opus 5.5** (Claude Code) and **Gemini 4 Neon** (Gemini CLI)?

## Eval loop

- Size: counted run
- Paid budget: $1,950 (all model and embedding calls routed through the metering proxy under a hard $1,950 all-in spend stop; ephemeral Ubicloud `standard-4` compute estimated separately at ~$20.82)
- Model judge: none (unchanged Wave 1 deterministic hidden-test, full-suite regression, linter, formatter, and type-checker grader)

## What the result changes

- **Recommend `both` on a model (primary family):** Unchanged `scripts/week-eng/analysis.py` runs a per-model Holm-of-3 primary family (`alpha = 0.05`, two-sided `p_holm` with unadjusted 95% window-clustered bootstrap confidence intervals) comparing `both` minus `plain` on solved tickets, repeats per week, and convention failures after feedback. Confirmatory recommendations require at least 10 contributing paired windows for the tested contrast (fewer than 10 contributing windows are reported descriptively only per [docs/methodology.md](../../methodology.md) item 10). If `both` lifts solved tickets or cuts repeats or convention failures at `p_holm < 0.05` without raising regressions, we publish `both` as the recommended always-on coding setup for that model with its cost-per-solved-ticket ratio.
- **Recommend a single add-on on a model (secondary family):** Unchanged `scripts/week-eng/analysis.py` runs a per-model Holm-of-3 secondary family (`alpha = 0.05`, requiring >= 10 contributing paired windows for confirmatory calls) on solved tickets only for `gstack` vs `plain`, `gbrain` vs `plain`, and `both` minus the per-window better single add-on (`max(gstack, gbrain)` per window). If a single add-on clears `p_holm < 0.05` positively over `plain` and `both` does not clear `p_holm < 0.05` over the per-window better single add-on (nor clear the primary family over `plain`), we publish that single add-on with its cost ratio.
- **Keep `plain` or cut:** If neither `both` nor a single add-on clears `p_holm < 0.05` against `plain` (or regressions rise), we report the null or loss plainly, keep `plain` as the default whenever overhead exceeds 1.3x per solved ticket, and deliver per-ticket failure traces to the gstack and gbrain maintainers.

## Stage 0

- Unforced activation: 100.0% (20 of 20, 95% Wilson CI 83.9% to 100.0%, for `gbrain` recall across `gbrain` and `both` setups on both models with zero ticket-prompt mention of `gbrain`, relying solely on shipped harness configuration files `CLAUDE.md`/`GEMINI.md` and MCP tools; 20 of 20, 95% Wilson CI 83.9% to 100.0%, for `gstack` skills under Wave 1's unchanged 1-sentence told-installed disclosure with no forced hooks or mid-run nudges; 0 of 10 on `plain`)
- Baseline pass rate: 30.0% (5-ticket non-overlapping dev pilot plain baseline on `caddy-2026-10-08`: 2 of 5 for `cc-opus-plain` and 1 of 5 for `gm-neon-plain`, pooled 3 of 10 = 30.0%, 95% Wilson CI 10.8% to 60.3%, well under the 75% ceiling and consistent with Wave 1's 15-window Opus plain baseline of 37.6% and Wave 2's 6-window Neon plain baseline of 50.0%)
- Plain-arm false-positive marker rate: 0.0% (0 of 10, 95% Wilson CI 0.0% to 27.8%, on plain pilot trials read or invoked any `gstack` or `gbrain` skill or tool; clean-baseline preflights and leak audits passed)
- Stage-0 spend: $21.79 (final pinned-build Stage-0 verification under the $25 ceiling; detailed ledger reconciliation kept in private records)
- Stage-0 receipt: stage0-receipt.json
- Stage-0 receipt sha256: 73b49fd29cb0bd6a7245d69e1a1197112b250b8c42cf0e2293d139c755ef093f
- Keyless preflight, disclosure, and exposure gates: `bun scripts/eval-rigor/selftest.ts` passed (5 of 5 clean baselines, 19 of 19 planted mutations caught); live 3-model `api-preflight.ts` returned HTTP 200 across Opus 5.5, Gemini 4 Neon, and `text-embedding-3-large`. Pre-freeze Stage-0 smoke disclosure: Stage-0 cross-ticket verification ran 2 uncounted tickets (`t01`-`t02`) on `mcp-go-2026-10-27` in fresh isolated containers (no model state carries over; the operator observed 2 uncounted smoke tickets on one counted window prior to freeze), while the 40-trial R111 Pilot and all cost pricing used strictly non-overlapping dev window `caddy-2026-10-08`. All 7 Wave 3 exposure gates passed across Stage-0 and the 40-trial pilot: `Embedded` counts rose strictly on every ticket across all 4 `gbrain`/`both` setups; Gemini CLI `~/.gemini/tmp` ingest ran with 0 unreadable-session warnings; live `k >= 2` prior-ticket `conversations/...` recall hits occurred on both models; 20 of 20 live recall JSON payloads stayed under 25 KB with 0 disk spills; 0 `pglite_busy` errors; 0 Review Army spawns; 0 Stop-hook blocks; and 0 `release_attempted` or `release_fetched` flags across 40 of 40 trials (1,988 tool calls).

## Pilot

| Arm | Arm budget | Pilot cap |
|---|---:|---:|
| cc-opus-plain | $115 | $11.50 |
| cc-opus-gbrain | $125 | $12.50 |
| cc-opus-gstack | $150 | $15.00 |
| cc-opus-both | $175 | $17.50 |
| gm-neon-plain | $300 | $30.00 |
| gm-neon-gbrain | $340 | $34.00 |
| gm-neon-gstack | $370 | $37.00 |
| gm-neon-both | $375 | $37.50 |

- Part under test ran: yes (40 of 40 scored pilot trials across all 8 setups on non-overlapping dev window `caddy-2026-10-08` tickets 1 to 5, pinned fail-closed to [pin-week-eng-2026-12-w3.json](../../../scripts/frontier-harbor/pin-week-eng-2026-12-w3.json) with zero `--allow-unpinned-*` flags; 0 infra/model/harness/timeout errors, 0 `HE-WEEK-009` lease stops, 0 safety stops, 0 charged reservations, $0.000000 3-way ledger diff across 2,329 settled entries; every arm stayed under 3% of its arm budget and well below its 10% pilot cap)
- Tasks can be supplied: yes (all 12 balanced counted windows are pinned by `window_sha256` in [week-run.json](week-run.json) with 12 oracle-verified tickets each; all 40 pilot trials materialized and graded cleanly)

## Interim look

- Look at: 6 of 12 units (first 6 balanced windows in [look-windows.json](look-windows.json): 2 TypeScript, 2 Go, 2 Python; 72 tickets per setup, 576 counted tickets total)
- Stop bounds: operational, exposure, safety, and budget gate only at 6 of 12 windows (`interim_descriptive_only: true`; no early superiority or futility stop because 6 clusters sit below the 10-cluster inferential floor in [docs/methodology.md](../../methodology.md) item 10). `week-plan.ts` `buildGo()` / `checkGo()` fail closed on combined infra plus harness errors > 10% and on all-in spend exceeding $1,950; before releasing Half 2 (`--phase rest`), the Wave 3 Half 1 operational audit also hard-stops the run if any of the following triggers: `HE-WEEK-009` lease stops reach >= 15% of week-runs; any `pglite_busy` failure occurs (> 0); 0 live `k >= 2` prior-ticket transcript recall hits occur across Half 1; safety-block rate exceeds 20% in any setup; any clean-baseline or leak-audit check fails; or re-projected total spend passes the $1,950 spend stop.

## Cost projection

- Spend stop: $1,950
- Pilot-priced projection: $1,738.74
- Projection receipt: plan-cost-receipt.json

All 8 setups (0 unpriced, 0 over lease) are priced by `scripts/plan-cost.ts` from the 40 scored R111 pilot trials (5 scored tickets per setup): $1,601.91 expected remaining model spend (upper 95% $1,884.15), $55.62 settled across the 8 pilot shard ledgers, and $81.20 default `standard-16` VM allowance in the receipt (~$20.82 at actual `standard-4` $0.129/hr rates), giving $1,738.74 expected ($211.26 under the $1,950 stop; receipt upper 95% is $2,020.98 with `upper_over_stop: true` under default VM pricing, or $1,960.60 at `standard-4` rates). Including the separate $21.79 Stage-0 verification spend brings the combined expected total to $1,760.53 ($189.47 under the $1,950 stop, or $1,700.15 at `standard-4` rates). To ensure live in-flight leases cannot overshoot $1,950 despite the $3,024 nominal 12-window lease sum in `week-run.json`, Half 1 launches only the 6 look windows (~$801 expected) before Half 2 is released, and Half 2 shards dispatch in bounded batches whose active worst-case leases plus settled spend stay within remaining authorization under $1,950 (stopping cleanly at the last complete balanced window triple if the stop binds).

## Design, pins, and frozen analysis

- **Balanced 12-window grid (1,152 counted tickets):** Same 12 windows as Wave 2 (4 TypeScript: `nitro`, `xstate`, `react-router`, `svelte`; 4 Go: `quic-go`, `mcp-go`, `sh`, `go-sdk`; 4 Python: `pandera`, `xarray`, `black`, `pdm`) x 1 run x 8 setups (each setup pairs one model and harness with `plain`, `gbrain`, `gstack`, or `both`), run as 16 alternating shards on ephemeral `standard-4` Ubicloud VMs destroyed on exit. Full 12-ticket per-week-run leases are $28.00 for Opus 5.5 ($22.00 + $6.00 headroom; pilot peak reservation $3.16) and $35.00 for Gemini 4 Neon ($30.00 + $5.00 headroom; pilot peak reservation $2.88).
- **Pinned Wave 3 builds:** `garrytan/gstack v1.109.3.0` (`e48e88d9997f0c0d08d7804496d3a2c5ada59842`), `garrytan/gbrain v0.60.832.0` (`2d91f8067435eddf6793735cebba49ef6a93141f`), Claude Code `2.1.322` (`anthropic:claude-opus-5-5`), and Gemini CLI `0.68.0` (`google:gemini-4-neon`, shipped housekeeping models kept as shipped and metered), pinned in [scripts/frontier-harbor/pin-week-eng-2026-12-w3.json](../../../scripts/frontier-harbor/pin-week-eng-2026-12-w3.json) while leaving `pin-week-eng-2026-12.json` untouched for Wave 1 and Wave 2 reproducibility. Containers set `GSTACK_OFFLINE=1` and `GSTACK_DEADLINE_EPOCH`, and `gbrain`/`both` setups run post-ticket `gbrain transcripts archive run --embed --quiet-minutes 0` with `GEMINI_CONFIG_DIR=/root/.gemini` and pre-ticket incremental `gstack-gbrain-sync.ts`, giving both Claude Code and Gemini CLI full cross-ticket transcript ingest and recall.
- **Frozen grading, leak checks, and statistics:** Unchanged Wave 1 deterministic verifier, history-scrubbed bundles, egress blocklist, `scripts/week-eng/week-release-audit.ts` (any later-release fetch counts as not solved), `sandbox-hygiene.json`, and unchanged `scripts/week-eng/analysis.py` (per model: Holm-of-3 primary family for `both` vs `plain` on solved tickets, repeats per week, and convention failures after feedback; Holm-of-3 secondary family on solved tickets for `gstack` vs `plain`, `gbrain` vs `plain`, and `both` vs the per-window better single add-on; two-sided `p_holm` with unadjusted 95% window-clustered bootstrap CIs, 10,000 draws; safety stops reported separately and scored not solved; mid-trial restart port collisions scored `harness_error`; smallest detectable paired difference ~15 percentage points across 12 windows).
