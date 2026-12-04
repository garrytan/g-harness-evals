# Always-on engineer: do gstack, gbrain, or both help a coding agent work through a real repository's tickets in order? (always-on-engineer-2026-12)

- **We learned that two runner and proxy bugs cut off 104 of 150 half-way week-runs before ticket 12 (alongside 5 gbrain setup/sync stops, 109 early stops total), so we stopped this benchmark at the 15-window half-way look with verdict FIX-METHOD. You should not draw a final product conclusion about combined gstack plus gbrain from this run until both runner bugs are fixed and re-tested.** Uncached worst-case metering-proxy reservations tripped week-run leases early on 79 of 150 week-runs (with $3.16 to $25.66 unspent), and untruncated failing-test lists in ticket feedback hit prompt-size limits on 25 of 150 week-runs (24 Linux `MAX_ARG_STRLEN` docker-exec errors and 1 QM HTTP 413). Stopping at the look avoided spending on 15 more censored weeks while giving concrete fixes for a clean second wave.
- **We learned that on Claude Opus 5.5 in Claude Code, gbrain v0.60.798.0 alone was the strongest exploratory lead, solving 42.2% of scored tickets against 37.6% for the plain baseline (+3.8 percentage points paired, 95% range -1.1 to +9.9, p=0.098) at 0.85 times the plain cost per solved ticket ($2.75 vs $3.23). You should prioritize re-testing Opus 5.5 with gbrain alone once the runner bugs are fixed.** Combining gstack and gbrain on Opus 5.5 did not clear plain (+1.0 percentage points, 95% range -5.9 to +8.7, Holm p=0.810) while costing 3.04 times as much per solved ticket ($9.82 vs $3.23), and trailed the better single tool by -6.1 percentage points (-12.9 to +0.0, p=0.022).
- **We learned that on GPT-6.2 Sol in Codex, combining gstack and gbrain tripped the non-binding futility bound (-4.1 percentage points against plain, 95% range -10.4 to +1.4, t-test p=0.021, Holm p=0.062) while costing 3.87 times as much per solved ticket ($6.52 vs $1.68). You should not use gstack plus gbrain together as a default on Codex with GPT-6.2 Sol.** Across both models, gstack alone raised cost per solved ticket to 2.98 to 3.69 times plain ($5.01 on Sol, $11.91 on Opus) and hit lease stops on 11 to 12 of 15 week-runs.

**What didn't work.** Only 41 of 150 week-runs finished all 12 tickets (1 of 15 each in `cc-opus-gstack` and `cx-sol-gstack`, 2 of 15 in `cc-opus-gbrain`, and 3 of 15 each in `cc-opus-plain` and `qm-opus`), leaving 581 of 1,760 scored-eligible tickets incomplete and cutting paired Opus coverage on late-week tickets 7 to 12 to just 8 windows. On `svelte-2026-11-20` ticket 1, `gbrain v0.60.798.0` exited 16 in all 4 gbrain and combined setups when importing 10 Svelte docs with unquoted `{@...}` in YAML frontmatter titles, and `cx-sol-gbrain` exited 16 once during mid-week `memory-sync` on `sh-2026-11-14` ticket 6 after a `SIGKILL` retry. Provider safety filters stopped 2 Codex tickets (1 in `cx-sol-both`, 1 in `cx-sol-gstack`), reported separately below.

**The question this run tested:** when a coding agent works through 12 consecutive real open-source tickets in order, with its memory kept between tickets and the codebase reset to each ticket's real base commit, do gstack's workflow, gbrain's memory, or both solve more tickets, repeat fewer mistakes, and break codebase conventions less often than a plain agent?

**Verdict: FIX-METHOD (stopped at the 15-window half-way look).** Neither model cleared the half-way win boundary (`p < 0.003` with positive gain), GPT-6.2 Sol tripped non-binding futility, and early stops truncated 72.7% of week-runs before ticket 12 (69.3%, 104 of 150, from the two runner and proxy bugs plus 3.3%, 5 of 150, from residual gbrain setup/sync errors).

- **Settled:** we do not recommend combining gstack and gbrain as a default always-on coding setup based on this run (Opus 5.5 +1.0 points [-5.9, +8.7] at 3.04 times plain cost; GPT-6.2 Sol -4.1 points [-10.4, +1.4], futility triggered, at 3.87 times plain cost; both trailed the better single tool on both models). The broader question of whether gbrain alone lifts Opus 5.5 over full 12-ticket weeks (+3.8 points [-1.1, +9.9] at 0.85 times plain cost here) stays open for Wave 2 after fixing the proxy over-reservation (`HE-WEEK-009`) and prompt-size (`HE-WEEK-007`) runner bugs.

## What worked and what we checked

Every treatment setup activated its tool under test well above the 50% bar, clean baselines stayed 100% uncontaminated, and all 20 shard ledgers reconciled with zero discrepancy.

- **Tool activation (across all 1,197 graded tickets in `trials.jsonl`, which include 20 memorisation-probe tickets later excluded from scoring):** gstack ran on 93.5% of `cc-opus-gstack` (100 of 107), 88.2% of `cc-opus-both` (112 of 127), 70.5% of `cx-sol-gstack` (62 of 88), and 82.9% of `cx-sol-both` (102 of 123). gbrain ran on 99.1% of `cc-opus-gbrain` (110 of 111), 97.6% of `cc-opus-both` (124 of 127), 100.0% of `cx-sol-gbrain` (134 of 134), and 100.0% of `cx-sol-both` (123 of 123). Instructed plain notes (`cc-opus-plain-told`) wrote memory files on 100.0% of graded tickets (127 of 127), and QM (`qm-opus`) held stored memory facts on 117 of 118 graded tickets (median 17, max 48).
- **Clean baselines:** 0 gstack or gbrain tool calls across all 389 graded plain-baseline trajectories in `cc-opus-plain` (110 graded, 109 scored-eligible), `cc-opus-plain-told` (127 graded, 124 scored-eligible), and `cx-sol-plain` (152 graded, 148 scored-eligible), and 0 mentions across all 13,257 captured proxy requests (3,404 + 4,263 + 5,590).
- **Leak and accounting integrity:** 0 tickets fetched a later upstream release across all 1,081 audited Claude Code and Codex ATIF trajectories (1,079 graded plus 2 safety stops; 43 blocked attempts, 0 missing captures on graded Claude Code or Codex tickets). The 118 graded `qm-opus` tickets had no Harbor ATIF capture (`no_capture=180` in `week-release-audit.ts` because QM runs its HTTP turn server rather than Harbor ATIF, so they are recorded as `no capture` rather than clean per the plan), and 601 incomplete tickets did not run to completion. Across all 20 shards (1,943 trial rows), summed trial spend matched committed ledger spend to `$0.000000` with 0 unreconciled entries.

## Official half-way look results

From [results/interim/analysis.json](results/interim/analysis.json), produced by `scripts/week-eng/analysis.py --look-windows` over the first 15 windows in fixed run order (5 Python library, 5 TypeScript project, and 5 Go tool windows; 1,800 planned tickets across 10 setups, 1,760 scored-eligible after 40 memorisation-probe exclusions). Primary comparisons test the combined setup (`both`) minus the plain baseline (`plain`) within each model using two-sided window-level t-tests with Holm adjustment across 3 measures and 95% hierarchical percentile bootstrap intervals (10,000 draws, seed `always-on-engineer-2026-12`).

| Model | Primary contrast (`both` minus `plain`) | Measure | Difference | 95% range | Paired windows | t-test p | Sign-flip p | Holm p | Half-way gate |
|---|---|---|---:|---|---:|---:|---:|---:|---|
| Claude Opus 5.5 | `cc-opus-both` minus `cc-opus-plain` | Solved tickets | +0.010 | -0.059 to +0.087 | 14 | 0.515 | 0.625 | 0.810 | Stop for win: no; futility: no |
| Claude Opus 5.5 | `cc-opus-both` minus `cc-opus-plain` | Repeats per week-run | +1.600 | +0.000 to +4.467 | 15 | 0.270 | 0.250 | 0.810 | Lower is better |
| Claude Opus 5.5 | `cc-opus-both` minus `cc-opus-plain` | Convention failures after feedback | +0.032 | -0.027 to +0.086 | 14 | 0.303 | 0.375 | 0.810 | Lower is better |
| GPT-6.2 Sol | `cx-sol-both` minus `cx-sol-plain` | Solved tickets | -0.041 | -0.104 to +0.014 | 14 | 0.021 | 0.062 | 0.062 | Stop for win: no; **futility: yes** |
| GPT-6.2 Sol | `cx-sol-both` minus `cx-sol-plain` | Repeats per week-run | -0.600 | -1.600 to +0.000 | 15 | 0.219 | 0.255 | 0.438 | Lower is better |
| GPT-6.2 Sol | `cx-sol-both` minus `cx-sol-plain` | Convention failures after feedback | +0.019 | -0.013 to +0.061 | 14 | 0.382 | 0.500 | 0.438 | Lower is better |

Paired window counts are 14 instead of 15 on ticket-level measures because all 4 gbrain and combined setups failed setup at ticket 1 on `svelte-2026-11-20` (`HE-WEEK-006`).

## Per-configuration outcomes (15 look windows, 180 planned tickets each)

From [results/interim/analysis.json](results/interim/analysis.json) and [results/look-diagnostics.json](results/look-diagnostics.json). Each setup had 4 tickets excluded from scoring by the memorisation probe (176 scored-eligible tickets per setup). A ticket counts as solved only when every hidden test passes, the full baseline test suite has no new failure, and the release-fetch audit finds no fetch.

| Configuration | Model (Harness) | Scored / 176 | Solved (%) | Hidden tests passed | Incomplete (Lease stops) | Finished 12/12 weeks | Safety stops | Median time (s) | Cost per solved | Ratio vs plain (95% range) |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| `cc-opus-plain` | Opus 5.5 (Claude Code) | 109 | 41 (37.6%) | 47 | 67 (47, 9 wks) | 3 / 15 | 0 | 503.1 | $3.23 | 1.00x |
| `cc-opus-plain-told` | Opus 5.5 (Claude Code) | 124 | 51 (41.1%) | 58 | 52 (39, 9 wks) | 4 / 15 | 0 | 522.4 | $3.19 | 0.99x (0.75 to 1.18) |
| `cc-opus-gbrain` | Opus 5.5 (Claude Code) | 109 | 46 (42.2%) | 52 | 67 (35, 9 wks) | 2 / 15 | 0 | 558.1 | $2.75 | 0.85x (0.69 to 1.02) |
| `cc-opus-gstack` | Opus 5.5 (Claude Code) | 106 | 45 (42.5%) | 50 | 70 (50, 11 wks) | 1 / 15 | 0 | 1285.8 | $11.91 | 3.69x (2.92 to 4.45) |
| `cc-opus-both` | Opus 5.5 (Claude Code) | 126 | 53 (42.1%) | 62 | 50 (25, 7 wks) | 5 / 15 | 0 | 1188.8 | $9.82 | 3.04x (2.18 to 3.89) |
| `qm-opus` | Opus 5.5 (QM) | 117 | 48 (41.0%) | 54 | 59 (52, 11 wks) | 3 / 15 | 0 | 874.3 | $5.29 | 1.64x (1.42 to 1.84) |
| `cx-sol-plain` | GPT-6.2 Sol (Codex) | 148 | 57 (38.5%) | 66 | 28 (5, 2 wks) | 10 / 15 | 0 | 411.2 | $1.68 | 1.00x |
| `cx-sol-gbrain` | GPT-6.2 Sol (Codex) | 130 | 51 (39.2%) | 56 | 46 (7, 2 wks) | 8 / 15 | 0 | 581.4 | $1.94 | 1.16x (1.03 to 1.31) |
| `cx-sol-gstack` | GPT-6.2 Sol (Codex) | 88 | 37 (42.0%) | 42 | 88 (72, 12 wks) | 1 / 15 | 1 | 649.7 | $5.01 | 2.98x (2.35 to 3.92) |
| `cx-sol-both` | GPT-6.2 Sol (Codex) | 122 | 42 (34.4%) | 51 | 54 (19, 7 wks) | 4 / 15 | 1 | 790.8 | $6.52 | 3.87x (3.23 to 4.82) |

Across all 10 setups, 1,179 scored-eligible tickets reached a scored outcome (1,177 completed grading plus 2 provider safety-filter stops counted as scored and not solved; 471 solved, 39.9%), 581 were incomplete, 40 were excluded by the memorisation probe (20 graded plus 20 incomplete), 0 ended in harness errors, and 0 ended in model errors.

## Exploratory secondary, descriptive, and sensitivity checks

Because the run stopped at 15 windows instead of 30, every secondary, descriptive, and sensitivity comparison in [results/exploratory/analysis.json](results/exploratory/analysis.json) (rebuilt with `--plan ... --allow-missing` without `--look-windows`, which lists the 150 unrun second-half cell-windows in `missing` and stamps `analysis.py`'s default `(final)` Markdown title) is exploratory rather than confirmatory. The official primary intervals are those in [results/interim/analysis.json](results/interim/analysis.json); running the extra exploratory bootstrap families shifts GPT-6.2 Sol's primary bootstrap 95% range by 0.001 in `exploratory/analysis.json` (-0.105 to +0.015 vs -0.104 to +0.014).

| Model | Comparison | Measure | Difference | 95% range | Paired windows | t-test p | Sign-flip p | Holm p |
|---|---|---|---:|---|---:|---:|---:|---:|
| Opus 5.5 | `gbrain` minus `plain` (secondary) | Solved tickets | +0.038 | -0.011 to +0.099 | 14 | 0.098 | 0.250 | 0.196 |
| Opus 5.5 | `gstack` minus `plain` (secondary) | Solved tickets | +0.021 | -0.055 to +0.102 | 15 | 0.426 | 0.440 | 0.426 |
| Opus 5.5 | `both` minus better single tool (secondary) | Solved tickets | -0.061 | -0.129 to +0.000 | 14 | 0.022 | 0.062 | 0.066 |
| Opus 5.5 | `plain-told` minus `plain` (descriptive) | Solved tickets | +0.009 | -0.041 to +0.066 | 15 | 0.457 | 0.745 | 1.000 |
| Opus 5.5 | `qm` minus `plain` (descriptive) | Solved tickets | +0.019 | -0.048 to +0.093 | 15 | 0.349 | 0.370 | 1.000 |
| Opus 5.5 | `both` minus `plain` (descriptive) | Regressions per ticket | +0.904 | -0.104 to +4.148 | 14 | 0.367 | 0.812 | 1.000 |
| Opus 5.5 | `gstack` minus `plain` (descriptive) | Regressions per ticket | -0.074 | -0.200 to -0.010 | 15 | 0.088 | 0.058 | 0.439 |
| Opus 5.5 | `gbrain` minus `plain` (descriptive) | Regressions per ticket | +0.000 | -0.071 to +0.101 | 14 | 0.958 | 1.000 | 1.000 |
| Opus 5.5 | `both` minus `plain` (tickets 7 to 12) | Solved tickets | +0.000 | -0.111 to +0.111 | 8 | 1.000 | 1.000 | 1.000 |
| Opus 5.5 | `both` minus `plain` (uncoupled tickets only) | Solved tickets | +0.000 | -0.078 to +0.090 | 13 | 0.821 | 1.000 | 1.000 |
| Opus 5.5 | `both` minus `plain` (incomplete = fail) | Solved tickets | +0.068 | -0.011 to +0.159 | 15 | 0.094 | 0.136 | 0.094 |
| Opus 5.5 | `both` minus `plain` (incomplete = pass) | Solved tickets | -0.028 | -0.126 to +0.062 | 15 | 0.512 | 0.541 | 0.512 |
| GPT-6.2 Sol | `gstack` minus `plain` (secondary) | Solved tickets | +0.023 | -0.050 to +0.102 | 15 | 0.188 | 0.247 | 0.377 |
| GPT-6.2 Sol | `gbrain` minus `plain` (secondary) | Solved tickets | +0.000 | -0.039 to +0.039 | 14 | 0.954 | 1.000 | 0.954 |
| GPT-6.2 Sol | `both` minus better single tool (secondary) | Solved tickets | -0.070 | -0.151 to +0.000 | 14 | 0.044 | 0.062 | 0.131 |
| GPT-6.2 Sol | `both` minus `plain` (descriptive) | Regressions per ticket | +9.132 | -0.149 to +39.764 | 14 | 0.323 | 0.172 | 0.645 |
| GPT-6.2 Sol | `gstack` minus `plain` (descriptive) | Regressions per ticket | -0.103 | -0.480 to +0.104 | 15 | 0.376 | 0.493 | 0.645 |
| GPT-6.2 Sol | `gbrain` minus `plain` (descriptive) | Regressions per ticket | -0.096 | -0.365 to +0.040 | 14 | 0.179 | 0.312 | 0.538 |
| GPT-6.2 Sol | `both` minus `plain` (tickets 7 to 12) | Solved tickets | -0.045 | -0.174 to +0.064 | 11 | 0.233 | 0.375 | 0.233 |
| GPT-6.2 Sol | `both` minus `plain` (uncoupled tickets only) | Solved tickets | -0.048 | -0.120 to +0.018 | 13 | 0.020 | 0.062 | 0.079 |
| GPT-6.2 Sol | `both` minus `plain` (incomplete = fail) | Solved tickets | -0.085 | -0.174 to -0.017 | 15 | 0.032 | 0.016 | 0.032 |
| GPT-6.2 Sol | `both` minus `plain` (incomplete = pass) | Solved tickets | +0.062 | -0.017 to +0.159 | 15 | 0.116 | 0.113 | 0.116 |

The wide swing between the `incomplete = fail` and `incomplete = pass` sensitivity bounds (`+6.8` to `-2.8` points on Opus, `-8.5` to `+6.2` points on Sol) shows how severely differential early lease stops dominate the observed ticket set.

- **Headroom:** among tickets scored in every setup of a model, Opus 5.5 had 30 ceiling tickets (all solved), 47 floor tickets (none solved), and 16 discriminating tickets out of 93. GPT-6.2 Sol had 27 ceiling, 47 floor, and 12 discriminating tickets out of 86.
- **Unnamed API coupling:** 23 of the 180 look tickets required an API name not mentioned in the ticket text; restricting to uncoupled tickets did not shift either model's primary difference (Opus `+0.000`, Sol `-0.048`).

## Why 109 of 150 week-runs stopped early

Three concrete root causes accounted for every incomplete week-run across all 150 look runs ([results/look-diagnostics.json](results/look-diagnostics.json)).

1. **Metering-proxy over-reservation lease stops (`HE-WEEK-009`, 79 of 150 week-runs, 52.7%):** the proxy reserves uncached worst-case input plus max-output cost per API call, reaching `$5.04` to `$8.68` per call on Claude Code Opus 5.5, `$12.79` on QM Opus 5.5, and `$8.24` to `$11.33` on Codex GPT-6.2 Sol. Because `cx-sol-gstack` runs 2 to 3 concurrent Codex sessions, simultaneous reservations hit its `$30.00` lease at as little as `$4.44` of actual settled spend (12 of 15 week-runs stopped between `$4.44` and `$17.51`). All 10 setups hit lease stops on `nitro-2026-11-01` and `xstate-2026-11-10`.
2. **Untruncated failing-test feedback (`HE-WEEK-007`, 25 of 150 week-runs, 16.7%):** `scripts/frontier-harbor/week.ts` passed `g.f2p.failing` verbatim into ticket `k+1`'s instruction. Large test failures produced `1,081 KB` of feedback on `sh-2026-10-18` ticket 5, `452 KB` on `pandera-2026-10-23` ticket 5, and `127 KB` on `go-sdk-2026-10-26` ticket 6 (pushing the combined prompt argument past Linux's `128 KB` `MAX_ARG_STRLEN` single-argument limit inside Harbor's `docker exec` call on 24 week-runs and returning HTTP 413 on `qm-opus/sh-2026-10-18` ticket 6).
3. **Residual `gbrain v0.60.798.0` setup failures (`HE-WEEK-006`, 5 of 150 week-runs, 3.3%):** all 4 gbrain and combined setups exited 16 at ticket 1 of `svelte-2026-11-20` because `gbrain import` failed on 10 of 121 Svelte docs files containing unquoted `{@...}` expressions in YAML frontmatter `title:` fields, and `cx-sol-gbrain/sh-2026-11-14` ticket 6 exited 16 during `memory-sync` on retry after a `SIGKILL` exit 137.

## Integrity, exclusions, and provider safety-filter stops

- **Provider safety-filter stops:** 2 tickets stopped on OpenAI's cybersecurity filter (1 in `cx-sol-both`, 1 in `cx-sol-gstack`; 0 on Claude Opus 5.5 or QM). Per the plan, safety stops count as scored and not solved, and are reported separately from model and infrastructure errors.
- **Infrastructure and model errors:** 0 model errors and 0 harness restart errors occurred across all 1,943 trial rows. All 64 non-lease infrastructure error attempts came from `HE-WEEK-007` prompt-size failures, `HE-WEEK-006` setup failures, or transient ticket-level container failures rerun once from the saved ticket `k-1` snapshot.
- **Release-fetch audit:** across all 1,081 audited Claude Code and Codex ATIF trajectories (1,079 graded tickets in `trials.jsonl` — 1,060 scored-eligible plus 19 memorisation-probe excluded — plus 2 Codex safety-filter stops, which bring scored-eligible Claude Code and Codex tickets to 1,062), 0 tickets fetched a later upstream release and 43 attempts were blocked (concentrated in `cc-opus-gstack` with 20 and `cc-opus-both` with 11 from `git fetch origin main` checks inside gstack review scripts). `qm-opus` (118 graded tickets: 117 scored-eligible plus 1 memorisation-probe excluded) uses QM's HTTP turn server and emits no Harbor ATIF file (`no_capture=180` in `week-release-audit.ts`, recorded as `no capture` rather than clean per the plan; [deviations.md](deviations.md)), and 601 incomplete tickets did not run to completion.

## Why null?

- **Did the parts under test run?** Yes: every treatment setup cleared the 50% activation bar by a wide margin (70.5% to 100.0% of graded tickets), and plain baselines had 0 contamination across 389 graded plain-baseline trajectories and 13,257 proxy requests.
- **Was there headroom?** Yes: plain baselines solved 37.6% on Opus 5.5 and 38.5% on GPT-6.2 Sol, well below the 75% ceiling, with 16 Opus and 12 Sol discriminating tickets even among the reduced all-setup scored subset.
- **Why did combined `both` fail to beat plain or the better single tool?** Two factors overlapped. First, early stops truncated 72.7% of week-runs (109 of 150) before ticket 12 — 69.3% (104 of 150) from runner lease stops and prompt-size crashes plus 3.3% (5 of 150) from residual gbrain setup/sync failures — starving the late-week tickets (7 to 12) where accumulated memory should matter most and producing severe differential censoring across setups (`cx-sol-plain` finished 10 of 15 weeks while `cx-sol-gstack` finished 1 of 15). Second, gstack's multi-step workflow roughly tripled cost per solved ticket (2.98x to 3.69x) and more than doubled median wall time on Opus 5.5 (1,285.8s vs 503.1s) without a matching solve lift, dragging `both` below `gbrain` alone on Opus and below `plain` on Sol.

**Verdict: FIX-METHOD (stopped at the 15-window half-way look).** We do not recommend combining gstack and gbrain as an always-on default based on this run, and we stop before spending on windows 16 to 30 until the runner and proxy bugs are fixed.

## Next time

### What we will change before Wave 2

- **Fix metering-proxy reservation sizing (`HE-WEEK-009`)** by reserving against cache-aware or bounded per-call estimates and sizing week-run leases with headroom, because uncached worst-case reservations stopped 79 of 150 week-runs early with `$3.16` to `$25.66` still unspent.
- **Pass ticket instructions via a mounted file and cap feedback lists (`HE-WEEK-007`)** by truncating `g.f2p.failing`, `g.p2p.new_failures`, `g.p2p.deleted`, and convention lists in `week.ts:feedback()` to a small fixed cap and mounting `instruction.md` inside the container, because untruncated test lists hit prompt-size limits on 25 of 150 week-runs (24 Linux `MAX_ARG_STRLEN` docker-exec errors and 1 QM HTTP 413) and would also break `xarray-2026-10-02-t05.md` (`239,961` bytes) in the second half.
- **Fix YAML frontmatter parsing in `gbrain import` and retry hygiene in `memory-sync` (`HE-WEEK-006`)** by sanitizing unquoted `{@...}` title values and verifying recovery after a `SIGKILL` ticket retry, because `gbrain v0.60.798.0` exited 16 on `svelte-2026-11-20` ticket 1 across all 4 gbrain and combined setups and once during mid-week `memory-sync` on `sh-2026-11-14` ticket 6.
- **Allow disjoint-window continuation across fresh VMs** in `week.ts --phase rest`, because look and rest windows never share a week-run and requiring the original host trips `HE-WEEK-002` on ephemeral cloud VMs.

### Scope for a clean Wave 2

- **Prioritize Opus 5.5 with `gbrain` alone** alongside updated QM (with message recall) and Gemini 4 Neon while holding Codex `both` out until its integration changes, because Opus 5.5 with `gbrain v0.60.798.0` alone was the strongest exploratory lead (+3.8 points at 0.85x plain cost per solved ticket) whereas Codex `both` tripped non-binding futility (-4.1 points at 3.87x plain cost).

## Reproduce and inspect

- **Official half-way look tables:** [results/interim/analysis.json](results/interim/analysis.json) and [results/interim/analysis.md](results/interim/analysis.md) (`week-run.json` sha256 `c36ce7f695f45480ffe2874c343abda07b8eb36fab91494da995091918f5a424`).
- **Exploratory 15-window secondary and sensitivity tables:** [results/exploratory/analysis.json](results/exploratory/analysis.json) and [results/exploratory/analysis.md](results/exploratory/analysis.md).
- **Stop-cause, ledger-reconciliation, clean-arm, and activation counts:** [results/look-diagnostics.json](results/look-diagnostics.json) (pins merged `trials.jsonl` sha256 `8f0a34db628d7c220ad769734d8630fb8e8f4a81999f1676cd667eba77891e52` and `release-fetch-look.json` sha256 `ca6faedbff8a837ad69934f2a0e416f63941cb212c82856043e9e0918710e043`).
- **Pinned versions:** Claude Code `2.1.322` (Opus 5.5), Codex `0.172.0` (GPT-6.2 Sol), Harbor `0.24.0`, gstack `v1.105.3.0` (`4f96df4d7574`), gbrain `v0.60.798.0` (`a0b1e219384a`, Amendment 2), QM `yc-software/qm` `main@9d29fb46cdbc` (Amendment 1). Private working run commits: `19fc5118ffa7` (Amendment 1, 12 non-gbrain shards) and `9853b95bbb75` (Amendment 2, 8 gbrain and combined shards) on `garrytan/harness-evals`; this public results PR intentionally leaves `scripts/frontier-harbor/{pin-week-eng-2026-12.json,week_arms.py,qm-week.Dockerfile}` at the original `073da27c8cbc` snapshot pending the Wave 2 runner-fix PR.
- **Raw archive:** private GitHub release `raw-always-on-engineer-2026-12` on `garrytan/harness-evals`, manifest sha256 `75fb5f506e9724ef2227754e53494ae21a8fdb17b4cc25f3e6c2aed204301cf7` (75,863 files, 1,975,521,305 bytes compressed in 1 part, `part-000` sha256 `b9edc413c70c868cc36eef00277075e32f66cd6e0226f1278229faccafa6ea72`; see [reproduce.md](reproduce.md)).

## Agent notes

Internal mechanics: the 15-window half-way look ran across 20 shards on 7 ephemeral cloud VMs (all destroyed on completion), reconciled all 20 shard ledgers against merged `trials.jsonl` with `$0.000000` diff, archived all raw shard outputs and 150 extracted week-run record trees to private GitHub Releases, and stopped at the half-way look with verdict FIX-METHOD. Internal run-total spend stays outside the public repository.

## Disclosures

gbrain is Garry Tan's own project.

gstack is Garry Tan's own project.

Disclosure: QM is a project of Y Combinator, which Garry Tan runs.

Disclosure: OpenAI began through YC Research, which was started by Sam Altman, a former president of Y Combinator. Garry Tan runs Y Combinator.
