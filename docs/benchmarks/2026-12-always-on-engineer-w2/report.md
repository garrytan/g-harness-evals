# Always-on engineer Wave 2: do gstack v1.109.0.0 and gbrain v0.60.809.0 help Claude Opus 5.5 and Gemini 4 Neon work through real tickets in order? (always-on-engineer-w2-2026-12)

- **We learned that Wave 2 eliminated Wave 1's prompt-size crashes (0 of 48 vs 25 of 150) and gbrain setup or sync failures (0 of 48 vs 5 of 150), yet Claude Opus 5.5 still stopped on lease limits in 23 of 24 week-runs and the strict $2,200 budget stop tripped at the 6-window half-way look. You should treat this run as a 6-window descriptive check (verdict: FIX-METHOD) and resize Opus 5.5 leases before running a full 12-window comparison.** Only 12 of 48 week-runs finished all 12 tickets (1 of 24 on Opus 5.5 and 11 of 24 on Gemini 4 Neon), and 6 windows is below the 10-cluster minimum for reliable inference. Stopping at Half 1 prevented spending on 6 more truncated Opus weeks while publishing verified operational and descriptive data.
- **We learned that on Claude Opus 5.5 in Claude Code, gbrain v0.60.809.0 alone again led descriptively, solving 42.6% of scored tickets against 37.5% for the plain baseline (+4.3 percentage points paired, 95% range -7.0 to +15.9, Holm p=1.000) at 0.86 times plain cost per solved ticket ($2.45 vs $2.84). You should test Opus 5.5 with gbrain alone under higher week-run leases, and avoid defaulting to gstack or gstack plus gbrain on Opus 5.5.** Adding gstack alone (+3.4 points, -16.1 to +21.4) or gstack plus gbrain (+0.0 points, -20.7 to +17.9) raised cost per solved ticket to 2.79x ($7.93) and 3.26x ($9.27) plain while cutting Opus coverage down to 31 and 28 scored tickets out of 70.
- **We learned that in the first Gemini 4 Neon (Gemini CLI) always-on coding rows, plain Gemini 4 Neon solved 50.0% of scored tickets (32 of 64) at $4.46 per solved ticket, while none of gbrain (50.0%, +0.0 points paired, 1.24x cost), gstack (48.0%, -6.0 points paired, 1.87x cost), or both (49.1%, +1.9 points paired on 53 matched tickets, 95% range -7.8 to +12.9, 1.73x cost) showed a clear solve gain over plain while raising cost per solved ticket. You should default to plain Gemini 4 Neon on Gemini CLI until Gemini CLI transcript ingest and lower-overhead gstack workflows are built and measured.**

**What didn't work.** Even with Wave 2's cache-aware metering proxy and pilot-calibrated leases ($9.50 plain, $8.75 gbrain, $17.50 gstack, $18.30 both), 23 of 24 Claude Opus 5.5 week-runs hit proxy reservation refusals (`HE-WEEK-009`) because actual 12-ticket spend on larger repositories exceeded the 5-ticket dev pilot and single-call Opus reservations reached $4.44 to $6.18 (above the $2.80 pilot headroom). Only 1 paired Opus window reached late-week tickets 7 to 12. Mid-run, a Google AI Studio prepayment credit outage (`HTTP 402`) interrupted the Gemini 4 Neon shards after 79 clean tickets; 3 clean pre-outage `quic-go-2026-10-26` windows were kept untouched and 21 Neon windows were rerun cleanly from ticket 1, pushing the strict outage-inclusive 12-window projection above the $2,200 budget stop (`HE-WEEK-001`). Two Gemini 4 Neon week-runs on `xstate-2026-11-10` (`gm-neon-both` ticket 2 and `gm-neon-gstack` ticket 6) stopped on `HE-WEEK-007` after hitting the 1,200-second ticket timeout twice.

**The question this run tested:** after Wave 1 stopped with null solve lift and high cost overhead, do the updated builds (`gstack v1.109.0.0` at `0d0b83de2ab3` and `gbrain v0.60.809.0` at `2006bf8fa90e`) solve more sequential real-repository tickets, repeat fewer mistakes, or cut convention failures at a practical cost on **Claude Opus 5.5** (Claude Code) and **Gemini 4 Neon** (Gemini CLI)?

**Verdict: FIX-METHOD (stopped at the 6-window half-way look; descriptive only).** Per the [plan](PREREGISTRATION.md), the 6-window half-way look is an operational and budget check rather than an inferential winner call, and 6 windows sits below the 10-cluster minimum for reliable inference. No inferential product claim is made from this run.

- **Settled:** none for confirmatory product calls (6 windows is below the 10-cluster minimum for reliable inference, and Opus 5.5 was censored on 23 of 24 week-runs). Operationally, mounting ticket instructions via file and capping feedback eliminated prompt-size crashes (0 of 48 vs Wave 1's 25 of 150), `gbrain v0.60.809.0` eliminated setup and sync failures (0 of 48 vs Wave 1's 5 of 150), and Gemini 4 Neon's $7.00 proxy reservation headroom held across all 24 Neon week-runs (max single reservation $4.27 to $5.05).
- **Still open for Wave 3:** Opus 5.5 week-run leases must be resized from real multi-repo 12-ticket spend plus $7.00 reservation headroom before testing whether `gbrain` alone lifts Opus 5.5 over full 12-ticket weeks (now +4.3 points at 0.86x cost in Wave 2, mirroring Wave 1's +3.8 points at 0.85x cost). On Gemini CLI, `gstack v1.109.0.0` does not yet ingest `~/.gemini/tmp` transcripts into `gbrain`, so any future Gemini CLI `gbrain` comparison should ship Gemini transcript ingest first.

## What worked and what we checked

Every treatment configuration activated its tool well above the 50% bar, clean baselines stayed 100% uncontaminated, all sandbox hygiene checks passed, and all 24 shard ledgers reconciled with zero discrepancy.

- **Tool activation (all graded tickets, [results/look-diagnostics.json](results/look-diagnostics.json)):** on Opus 5.5, `cc-opus-gbrain` called gbrain on 43 of 47 graded tickets (91.5%, 96 calls, 6/6 history imports, 41 memory files synced, 0 sync errors), `cc-opus-gstack` ran gstack skills on 31 of 31 (100.0%, 64 calls), and `cc-opus-both` ran gstack on 28 of 28 (100.0%, 63 calls) and gbrain on 28 of 28 (100.0%, 153 calls, 6/6 history imports, 41 memory files synced, 0 sync errors). On Gemini 4 Neon, `gm-neon-gbrain` called gbrain on 64 of 64 (100.0%, 75 calls, 6/6 history imports, 0 sync errors), `gm-neon-gstack` ran gstack skills on 49 of 51 (96.1%, 136 calls), and `gm-neon-both` ran gstack on 51 of 53 (96.2%, 142 calls) and gbrain on 53 of 53 (100.0%, 93 calls, 6/6 history imports, 0 sync errors). As documented in the plan, shipped `gstack v1.109.0.0` ingests prior-ticket transcripts from `~/.claude/projects` and `~/.codex/sessions` only and does not read `~/.gemini/tmp`, so Gemini CLI setups received repository history, code memory, gbrain MCP recall, and persisted memory files without automatic prior-ticket transcript ingest.
- **Clean-baseline isolation:** 0 gstack or gbrain mentions across 4,205 wire-captured plain-baseline proxy requests (1,453 in `cc-opus-plain` and 2,752 in `gm-neon-plain`) and 121 plain trajectories (53 Opus, 68 Neon), with 0 missing or truncated captures across all 8 setups.
- **Sandbox hygiene and leak guards:** 426 of 426 `sandbox-hygiene.json` checks passed (zero post-cutoff git commits, branches, tags, or unreachable objects, UTC clock verified), and `scripts/week-eng/week-release-audit.ts` observed 0 later-release fetches across all 388 captured terminal graded trajectories (100% ATIF capture on graded tickets; 188 incomplete tickets had no terminal capture and 38 non-terminal retry attempts are not separately audited by `week-release-audit.ts`; 52 graded tickets flagged blocked `git fetch origin` attempts across 69 commands: 26 tickets in `cc-opus-gstack` and 26 in `cc-opus-both`).
- **Ledger reconciliation:** all 24 shard `ledger.sqlite` databases (16 counted shards plus 8 pre-outage Neon shards; 30,201 total entries, 24,388 counted) reconciled against `proxy-usage.ndjson` with `$0.000000` maximum and total difference and 0 pending reservations. Twenty-two Gemini 4 Neon requests timed out as `charged-reservation` entries (0 on Opus 5.5), and 6 tickets logged `in-flight at finalize` metering warnings; `trials.jsonl` preserves conservative per-ticket metering totals verbatim.

## 6-window descriptive results

From [results/interim/analysis.json](results/interim/analysis.json), [results/exploratory/analysis.json](results/exploratory/analysis.json), and [results/look-diagnostics.json](results/look-diagnostics.json). Each setup ran 6 balanced windows (72 planned tickets: 2 TypeScript, 2 Go, 2 Python), with 2 tickets excluded from scoring by the memorisation probe (`quic-go-2026-10-26-t12` and `xarray-2026-10-14-t12`), leaving 70 scored-eligible tickets per setup (560 total). A ticket counts as solved only when every hidden test passes, the full baseline test suite has no new failure, and the release-fetch audit finds no fetch.

| Configuration | Model (Harness) | Scored / 70 | Solved (%) | Hidden tests passed | Incomplete (Lease stops) | Finished 12/12 weeks | Safety stops | Median time (s) | Cost per solved | Ratio vs plain (95% range) |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| `cc-opus-plain` | Opus 5.5 (Claude Code) | 48 | 18 (37.5%) | 23 | 22 (22, 5 wks) | 1 / 6 | 0 | 638.2 | $2.84 | 1.00x |
| `cc-opus-gbrain` | Opus 5.5 (Claude Code) | 47 | 20 (42.6%) | 24 | 23 (23, 6 wks) | 0 / 6 | 0 | 745.5 | $2.45 | 0.86x (0.72 to 1.03) |
| `cc-opus-gstack` | Opus 5.5 (Claude Code) | 31 | 12 (38.7%) | 14 | 39 (39, 6 wks) | 0 / 6 | 0 | 1040.9 | $7.93 | 2.79x (1.44 to 8.46) |
| `cc-opus-both` | Opus 5.5 (Claude Code) | 28 | 10 (35.7%) | 12 | 42 (42, 6 wks) | 0 / 6 | 0 | 1074.6 | $9.27 | 3.26x (1.72 to 10.27) |
| `gm-neon-plain` | Gemini 4 Neon (Gemini CLI) | 64 | 32 (50.0%) | 37 | 6 (6, 2 wks) | 4 / 6 | 0 | 874.9 | $4.46 | 1.00x |
| `gm-neon-gbrain` | Gemini 4 Neon (Gemini CLI) | 62 | 31 (50.0%) | 36 | 8 (8, 2 wks) | 4 / 6 | 0 | 909.9 | $5.54 | 1.24x (1.12 to 1.38) |
| `gm-neon-gstack` | Gemini 4 Neon (Gemini CLI) | 50 | 24 (48.0%) | 27 | 20 (13, 3 wks) | 2 / 6 | 0 | 1117.1 | $8.33 | 1.87x (1.41 to 2.35) |
| `gm-neon-both` | Gemini 4 Neon (Gemini CLI) | 53 | 26 (49.1%) | 29 | 17 (6, 4 wks) | 1 / 6 | 0 | 1172.5 | $7.69 | 1.73x (1.48 to 2.25) |

Across all 8 setups, 383 scored-eligible tickets reached a scored outcome (173 solved, 45.2%: 60 of 154 = 39.0% on Opus 5.5 and 113 of 229 = 49.3% on Gemini 4 Neon), 177 scored-eligible tickets were incomplete (126 Opus 5.5, 51 Gemini 4 Neon), 16 were excluded by the memorisation probe (5 graded on Gemini 4 Neon plus 11 incomplete), 0 ended in harness errors, and 0 ended in safety stops.

## Official 6-window primary table and exploratory sensitivity checks

Because 6 windows is below the 10-cluster minimum for reliable inference and the run stopped at Half 1, every comparison below is descriptive rather than confirmatory. Primary rows come from [results/interim/analysis.json](results/interim/analysis.json); secondary, regression, late-week, uncoupled, and incomplete-ticket bounds come from [results/exploratory/analysis.json](results/exploratory/analysis.json) (rebuilt with `--plan ... --allow-missing` without `--look-windows`, listing all 48 unrun second-half cell-windows in `missing` and stamping `analysis.py`'s default `(final)` Markdown header).

| Model | Comparison | Measure | Difference | 95% range | Paired windows (pairs) | t-test p | Sign-flip p | Holm p |
|---|---|---|---:|---|---:|---:|---:|---:|
| Opus 5.5 | `both` minus `plain` (primary) | Solved tickets | +0.000 | -0.207 to +0.179 | 6 (25) | 0.695 | 1.000 | 1.000 |
| Opus 5.5 | `both` minus `plain` (primary) | Repeats per week | -2.333 | -7.000 to +0.000 | 6 (6) | 0.363 | 1.000 | 1.000 |
| Opus 5.5 | `both` minus `plain` (primary) | Conv. after feedback | +0.000 | +0.000 to +0.000 | 5 (5) | 1.000 | 1.000 | 1.000 |
| Opus 5.5 | `gbrain` minus `plain` (secondary) | Solved tickets | +0.043 | -0.070 to +0.159 | 6 (46) | 0.401 | 0.500 | 1.000 |
| Opus 5.5 | `gstack` minus `plain` (secondary) | Solved tickets | +0.034 | -0.161 to +0.214 | 6 (29) | 0.945 | 1.000 | 1.000 |
| Opus 5.5 | `both` minus better single tool (secondary) | Solved tickets | -0.037 | -0.154 to +0.000 | 6 (27) | 0.363 | 1.000 | 1.000 |
| Opus 5.5 | `both` minus `plain` (descriptive) | Regressions per ticket | -43.520 | -169.719 to +0.000 | 6 | 0.362 | 0.250 | 1.000 |
| Opus 5.5 | `gstack` minus `plain` (descriptive) | Regressions per ticket | -37.517 | -147.955 to +0.000 | 6 | 0.362 | 0.250 | 1.000 |
| Opus 5.5 | `gbrain` minus `plain` (descriptive) | Regressions per ticket | -23.630 | -92.426 to +0.065 | 6 | 0.362 | 0.375 | 1.000 |
| Opus 5.5 | `both` minus `plain` (tickets 7 to 12) | Solved tickets | +0.000 | +0.000 to +0.000 | 1 (1) | n/a | 1.000 | 1.000 |
| Opus 5.5 | `both` minus `plain` (uncoupled only) | Solved tickets | +0.000 | -0.250 to +0.200 | 6 | 0.695 | 1.000 | 1.000 |
| Opus 5.5 | `both` minus `plain` (incomplete = fail) | Solved tickets | -0.114 | -0.282 to +0.043 | 6 (70) | 0.204 | 0.250 | 0.204 |
| Opus 5.5 | `both` minus `plain` (incomplete = pass) | Solved tickets | +0.171 | +0.000 to +0.338 | 6 (70) | 0.059 | 0.094 | 0.059 |
| Gemini 4 Neon | `both` minus `plain` (primary) | Solved tickets | +0.019 | -0.078 to +0.129 | 6 (53) | 0.656 | 1.000 | 1.000 |
| Gemini 4 Neon | `both` minus `plain` (primary) | Repeats per week | +0.000 | -0.500 to +0.500 | 6 (6) | 1.000 | 1.000 | 1.000 |
| Gemini 4 Neon | `both` minus `plain` (primary) | Conv. after feedback | +0.024 | +0.000 to +0.069 | 5 (5) | 0.324 | 0.500 | 0.973 |
| Gemini 4 Neon | `gbrain` minus `plain` (secondary) | Solved tickets | +0.000 | -0.063 to +0.063 | 6 (62) | 1.000 | 1.000 | 1.000 |
| Gemini 4 Neon | `gstack` minus `plain` (secondary) | Solved tickets | -0.060 | -0.143 to +0.000 | 6 (50) | 0.078 | 0.250 | 0.235 |
| Gemini 4 Neon | `both` minus better single tool (secondary) | Solved tickets | +0.022 | -0.045 to +0.127 | 6 (46) | 0.363 | 1.000 | 0.726 |
| Gemini 4 Neon | `both` minus `plain` (descriptive) | Regressions per ticket | -0.075 | -0.238 to +0.000 | 6 | 0.235 | 0.500 | 0.706 |
| Gemini 4 Neon | `gstack` minus `plain` (descriptive) | Regressions per ticket | -0.060 | -0.235 to +0.000 | 6 | 0.287 | 0.500 | 0.706 |
| Gemini 4 Neon | `gbrain` minus `plain` (descriptive) | Regressions per ticket | +0.000 | -0.070 to +0.066 | 6 | 0.879 | 1.000 | 0.879 |
| Gemini 4 Neon | `both` minus `plain` (tickets 7 to 12) | Solved tickets | +0.000 | -0.200 to +0.167 | 5 (22) | 0.815 | 1.000 | 0.815 |
| Gemini 4 Neon | `both` minus `plain` (uncoupled only) | Solved tickets | +0.022 | -0.089 to +0.146 | 6 | 0.637 | 1.000 | 1.000 |
| Gemini 4 Neon | `both` minus `plain` (incomplete = fail) | Solved tickets | -0.086 | -0.250 to +0.058 | 6 (70) | 0.275 | 0.500 | 0.275 |
| Gemini 4 Neon | `both` minus `plain` (incomplete = pass) | Solved tickets | +0.071 | -0.042 to +0.194 | 6 (70) | 0.174 | 0.188 | 0.174 |

Neither model tripped the half-way stop-for-win or non-binding futility flags. On Opus 5.5, the wide swing between `incomplete = fail` (-11.4 points) and `incomplete = pass` (+17.1 points) reflects how heavily lease censoring cut off `cc-opus-both` (only 28 scored tickets vs 48 in `cc-opus-plain`, leaving just 1 paired ticket in the tickets 7 to 12 slice). On Gemini 4 Neon, coverage stayed much deeper (53 to 64 scored tickets, 22 paired tickets across 5 windows in tickets 7 to 12), yet `both` minus `plain` showed no clear gain (+0.0 points in tickets 7 to 12; +1.9 points on 53 matched tickets overall, 26 vs 25 solved) and `gstack` alone dipped -6.0 points (-14.3 to +0.0) while costing 1.87x plain per solved ticket.

- **Opus regression outlier note:** the large negative Opus regression-count differences (-43.520, -37.517, -23.630 new failing baseline tests per ticket) are driven by a single build-breaking ticket in `cc-opus-plain` (`mcp-go-2026-10-27` ticket 4, which logged 1,085 new failing baseline tests), not a broad regression reduction across windows.
- **Conditional extra-cost intervals note:** in the frozen [results/exploratory/analysis.md](results/exploratory/analysis.md) cost tables, the `Extra $ per extra solved ticket` 95% ranges are conditional on bootstrap draws where the treatment solved strictly more tickets than plain (`extra_undefined_draws` in [results/exploratory/analysis.json](results/exploratory/analysis.json): 9,578 of 10,000 draws undefined for Opus `both`, 8,866 for Opus `gstack`, 2,019 for Opus `gbrain`; 9,246 for Neon `both`, 8,121 for Neon `gbrain`, and 10,000 for Neon `gstack`).
- **Headroom:** among tickets scored in every setup of a model, Opus 5.5 had 7 ceiling tickets (all solved), 14 floor tickets (none solved), and 4 discriminating tickets out of 25. Gemini 4 Neon had 20 ceiling, 18 floor, and 7 discriminating tickets out of 45.
- **Unnamed API coupling:** 7 of the 72 look tickets across the 6 windows (`mcp-go` 3, `nitro` 2, `pandera` 1, `quic-go` 1, `xarray` 0, `xstate` 0) required an API name not mentioned in the ticket text; restricting to uncoupled tickets left both models' primary differences essentially unchanged (Opus +0.000, Neon +0.022).
- **Per-window note:** `nitro-2026-11-01` produced 0 solved tickets across all 8 setups (0 of 64 graded tickets across both models), whereas `mcp-go-2026-10-27`, `pandera-2026-10-23`, `quic-go-2026-10-26`, and `xarray-2026-10-14` separated models and setups cleanly (for example, Gemini 4 Neon solved 8/12 eligible plain and 7/12 eligible gbrain tickets on `pandera`, and 8/11 eligible plain, 8/11 eligible gbrain, and 8/10 eligible both tickets on `xarray`, excluding memorisation-probe ticket 12).

## Why 36 of 48 week-runs stopped early (and what Wave 2 fixed)

Wave 2 cleanly fixed two of Wave 1's three failure modes, while Opus 5.5 lease calibration and two Gemini timeouts accounted for every early stop ([results/look-diagnostics.json](results/look-diagnostics.json)).

1. **Prompt-size crashes (`HE-WEEK-007`) dropped to 0 of 48 (0.0%, down from 25 of 150 = 16.7% in Wave 1):** delivering ticket instructions via a mounted file and capping feedback test lists eliminated Linux `MAX_ARG_STRLEN` crashes completely.
2. **gbrain setup and sync failures (`HE-WEEK-006`) dropped to 0 of 48 (0.0%, down from 5 of 150 = 3.3% in Wave 1):** `gbrain v0.60.809.0` recorded 6 of 6 history imports and 0 non-zero sync exits across every gbrain and combined setup.
3. **Opus 5.5 lease and proxy reservation stops (`HE-WEEK-009`, 23 of 24 Opus week-runs):** week-run leases sized from the 5-ticket `caddy-2026-10-08` dev pilot ($9.50 plain, $8.75 gbrain, $17.50 gstack, $18.30 both) undershot real 12-ticket spend on larger repos ($0.94 to $0.97 per ticket plain/gbrain, $2.44 to $2.45 per ticket gstack/both with p90 up to $6.91). At the same time, single-call Opus 5.5 proxy reservations reached $4.44 to $6.18 (exceeding the $2.80 pilot headroom), stopping 23 of 24 Opus weeks with $0.39 to $5.79 unspent. Only `cc-opus-plain/mcp-go-2026-10-27` finished all 12 tickets ($7.48).
4. **Gemini 4 Neon week-run spend stops and proxy reservations (11 of 24 Neon week-runs):** single-call Gemini 4 Neon reservations stayed between $4.27 and $5.05 (safely inside the $7.00 calibrated headroom). Six Neon week-runs reached their nominal $25.80 to $36.60 spend ceiling between tickets (after 8 to 10 tickets), and 5 hit a reservation refusal at or near the ceiling (4 of those 5 had already exceeded the nominal ceiling; only `gm-neon-gstack/nitro` stopped slightly below ceiling at $31.69 of $35.00). Eleven of 24 Neon week-runs finished all 12 tickets.
5. **Double 1,200-second ticket timeouts (`HE-WEEK-007`, 2 of 48 week-runs):** both on `xstate-2026-11-10` in Gemini 4 Neon (`gm-neon-both` ticket 2 and `gm-neon-gstack` ticket 6), where both attempt 1 and attempt 2 timed out at 1,200 seconds.

## Integrity, exclusions, and provider safety-filter stops

- **Provider safety-filter stops:** 0 across all 576 planned tickets (0 on Claude Opus 5.5, 0 on Gemini 4 Neon).
- **Infrastructure, model, and harness errors:** 0 harness restart errors occurred across all 614 trial rows. Thirty-eight non-terminal failed attempt rows occurred in `trials.jsonl` (35 `infra_error` rows, which include lease-stop trigger attempts, plus 3 `model_error` rows, all from lease stops, 1,200s ticket timeouts, or transient API/CLI exits rerun once from the saved ticket `k-1` snapshot). Under `analysis.py`'s per-setup error accounting (which separates lease stops from non-lease infrastructure failures and governs the plan's 10% error gate), non-lease `infra_errors` totaled 7 across all 8 setups and reached at most 2 of 72 (2.8%) in any single setup (`gm-neon-gbrain` and `gm-neon-gstack`), well under the 10% cap.
- **Release-fetch audit:** 0 later-release fetches were observed across all 388 captured terminal graded trajectories (100% ATIF capture on graded tickets, 0 `scored_no_capture`; 188 incomplete tickets had no terminal capture and 38 non-terminal retry rows are not separately audited by `week-release-audit.ts`). Fifty-two graded tickets flagged blocked `git fetch origin` attempts across 69 commands inside `cc-opus-gstack` (26 tickets) and `cc-opus-both` (26 tickets) from gstack review checks; 0 blocked attempts occurred on plain, gbrain, or Gemini 4 Neon setups.

## Why null?

- **Did the parts under test run?** Yes: activation ranged from 91.5% to 100.0% across all 6 treatment setups, with 0 contamination across 4,205 wire-captured plain-baseline requests and 121 plain trajectories.
- **Was there headroom?** Yes: plain baselines solved 37.5% on Opus 5.5 and 50.0% on Gemini 4 Neon, well below the 75% ceiling.
- **Why did neither model clear plain with gstack or both?** On Opus 5.5, lease censoring on 23 of 24 week-runs cut off `cc-opus-both` after an average of 4.7 scored tickets (only 1 paired window on tickets 7 to 12), while gstack's workflow still added 2.79x to 3.26x cost per solved ticket and +63% to +68% median wall time (1,040.9s to 1,074.6s vs 638.2s) without matching solve gains. On Gemini 4 Neon, where 11 of 24 weeks completed all 12 tickets and 5 paired windows reached tickets 7 to 12, shipped `gstack v1.109.0.0` lacked `~/.gemini/tmp` transcript ingest for `gbrain`, and `gstack`'s extra turns cost 1.73x to 1.87x plain per solved ticket without a clear paired solve gain (-6.0 points for `gstack` alone; +1.9 points on 53 matched tickets for `both`, 95% range -7.8 to +12.9).

**Verdict: FIX-METHOD (stopped at the 6-window half-way look; descriptive only).** We keep `plain` as the default for Gemini 4 Neon on Gemini CLI, do not recommend defaulting to `gstack` or `both` on either model based on this run, and stop before Half 2 until Opus 5.5 leases and Gemini CLI transcript ingest are fixed.

## Next time

### What we will change before Wave 3

- **Resize Opus 5.5 week-run leases from multi-repo 12-ticket rates plus $7.00 reservation headroom (`HE-WEEK-009`)** to cover full 12-ticket spend on large repositories (roughly $18 to $20 for `plain` and `gbrain`, and $38 to $42 if `gstack` is re-tested) plus $7.00 headroom (observed max single reservation reached $6.18), because 5-ticket dev-pilot leases stopped 23 of 24 Opus week-runs early.
- **Keep Gemini 4 Neon leases at $32 to $45 per week-run and inspect `xstate` timeouts**, because 11 of 24 Neon week-runs stopped on lease limits (6 at the $25.80 to $36.60 spend ceiling after 8 to 10 tickets and 5 on proxy reservation refusals) and 2 `xstate` runs timed out twice at 1,200 seconds.
- **Add `~/.gemini/tmp` transcript ingest to `gstack-memory-ingest.ts` before re-testing `gbrain` on Gemini CLI**, because shipped `gstack v1.109.0.0` walks Claude Code and Codex session folders only and leaves Gemini CLI `gbrain` setups without automatic prior-ticket transcript capture.
- **Trim gstack per-ticket turn and token overhead before re-testing it as an always-on default**, because across both Wave 1 and Wave 2 `gstack` alone added 1.87x to 3.69x cost per solved ticket without a solve lift.
- **Verify provider prepayment balance headroom before launching multi-shard fleets**, because a mid-run Google AI Studio `HTTP 402` credit exhaustion forced 21 Gemini 4 Neon windows to rerun from ticket 1 and pushed strict outage-inclusive accounting past the $2,200 stop.

### Scope for a clean Wave 3

- **Focus Wave 3 on Opus 5.5 `plain` vs `gbrain` alone across >=10 uncensored windows** and hold Gemini CLI `gbrain` and `gstack` re-tests until Gemini transcript ingest and lighter gstack workflows ship, because Opus 5.5 `gbrain` alone was the only signal that replicated descriptively across both Wave 1 (+3.8 points at 0.85x cost) and Wave 2 (+4.3 points at 0.86x cost).

## Reproduce and inspect

- **Official 6-window half-way look tables:** [results/interim/analysis.json](results/interim/analysis.json) and [results/interim/analysis.md](results/interim/analysis.md) (`week-run.json` sha256 `4cf9538cab661e2759fb699a018e5050a7f8b5962e193148cc67d2b4210f90c6`).
- **Exploratory 6-window secondary and sensitivity tables:** [results/exploratory/analysis.json](results/exploratory/analysis.json) and [results/exploratory/analysis.md](results/exploratory/analysis.md).
- **Stop-cause, 24-shard ledger reconciliation, sandbox hygiene, clean-baseline, and activation counts:** [results/look-diagnostics.json](results/look-diagnostics.json) (pins merged `trials.jsonl` sha256 `25e5ca1d994068db4bd504cabd7ab788494344933a29795d6062d7c583c1dc58` and `release-fetch.json` sha256 `3dc3366e69d06335686b615463398101e0ee27d9fae12a180fc5899a0c943a43`).
- **Pinned versions and commit:** Claude Code `2.1.322` (Opus 5.5), Gemini CLI `0.68.0` (Gemini 4 Neon), `gstack v1.109.0.0` (`0d0b83de2ab3`), `gbrain v0.60.809.0` (`2006bf8fa90e`). All 48 counted week-runs executed from public commit `e6c6105d379e8d2633ff30949453054b68f451b8`.
- **Raw archive:** private GitHub release `raw-always-on-engineer-w2-2026-12` on `garrytan/harness-evals`, manifest sha256 `991ff903ad0c4a77afba149fcca3d6d5274f0d6efb44c136884999c8dd197c72` (23,241 files, 243,529,514 bytes compressed in 1 part, `part-000` sha256 `242b622fed1115adc22e5c81967ef45484d63270828c4469b8f6a43f5921d200`; see [reproduce.md](reproduce.md)).

## Agent notes

Internal mechanics: the 6-window half-way look executed at pinned commit `e6c6105d379e8d2633ff30949453054b68f451b8` across 24 ephemeral `standard-4` cloud VMs (16 initial shards plus 8 Gemini recovery shards after the Google AI Studio prepayment credit outage; all 24 VMs destroyed on completion), reconciled all 24 shard ledgers against `proxy-usage.ndjson` with `$0.000000` diff, archived all raw shard outputs and 48 extracted week-run record trees to private GitHub Releases, and stopped at Half 1 with verdict FIX-METHOD. Internal run-total spend stays outside the public repository.

## Disclosures

gbrain is Garry Tan's own project.

gstack is Garry Tan's own project.
