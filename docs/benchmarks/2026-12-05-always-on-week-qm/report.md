# Always-on week QM re-evaluation: DM recall from member channels (always-on-week-qm-2026-12)

- **We learned that QM's DM recall update lifts its always-on week score from 2% to 17% with zero observed privacy leaks. Update QM deployments to `main@bb78521e` or later if DMs should recall facts from channels the user belongs to.**
- **We learned that QM `main@bb78521e` still trails Claude Code with a plain memory folder (39%) and gbrain live ingestion (78%) because facts were never extracted into QM's memory table, not dropped at recall time. Focus next QM memory work on channel-fact extraction and passive channel ingestion.**
- **We learned that QM's DM recall surfaced at least one matching fact by the ask turn for 27 of 27 qualifying member-channel checks, with 0 leaks across 2,781 DM `memoryRecall.shown` metadata records (all 2,501 of 2,501 rendered DM prompt entries matched an authorized `memory_facts.text` row after whitespace normalization), 0 of 28 relay leaks, and unchanged same-DM resume (3 of 4).**

**How to read the numbers.** Memory score is the share of a trial's 3 memory checks passed after restart when the original message is gone, averaged over 40 trials (10 tasks x 4 repetitions).

A "95% range" comes from a task-clustered bootstrap (10,000 resamples of tasks, then repetitions within them). Costs are list prices metered on every call, and every setup runs Claude Opus 5.5 (`anthropic:claude-opus-5-5`).

## The question and the answer

**Question:** In [always-on-week-2026-11](../2026-11-22-always-on-week/report.md), QM (`main@77024e79`) passed 3 of 120 memory checks (2%) because its default posture kept channel memory out of DMs.

QM `main@bb78521e` (2026-12-05T13:05:58Z, carrying `yc-software/qm#4209` DM recall from member rooms and `yc-software/qm#4354` room visibility floor) changes that path. How much does it lift recall apples-to-apples on the exact same 40 trials, without leaking private scopes or breaking same-DM resume?

**Answer:** QM `main@bb78521e` passed 20 of 120 memory checks (17%, 95% range 7% to 27%), a paired gain of +14.17 points (+5.00 to +24.17; 16 up, 1 down, 23 same) over QM `main@77024e79`.

It observed 0 of 28 relay leaks, 0 of 2,781 DM scope leaks, and 3 of 4 same-DM resume checks (`wk-04-marrow-qbr-week`). It now beats no memory (+16.67 points), still trails Claude Code files (-22.50 points) and gbrain (-61.67 points), and is bottlenecked by extraction rather than recall filtering.

## Results

Primary analysis from frozen [scripts/week-analysis.py](../../../scripts/week-analysis.py) (`--reps 10000 --seed 20261123`, [analysis.md](results/analysis/analysis.md)), paired against frozen `always-on-week-2026-11` via [scripts/week-qm-compare.py](../../../scripts/week-qm-compare.py) ([compare.md](results/analysis/compare.md)):

| Setup | Memory score | 95% range | Memory passes | Passes with the fact still readable (not counted) | Trials passing every required check | Paid cost per trial, median (IQR) |
|---|---:|---|---:|---:|---:|---|
| QM `main@bb78521e` through Pi (this run, `#4209` + `#4354`) | 17% | 7% to 27% | 20 of 120 | 1 | 0 of 40 | $1.39 ($1.33 to $1.55) |
| QM `main@77024e79` through Pi (`2026-11-22` baseline) | 2% | 0% to 8% | 3 of 120 | 1 | 0 of 40 | $1.12 ($1.05 to $1.22) |
| No memory (Claude Code, `2026-11-22` baseline) | 0% | 0% to 0% | 0 of 120 | 0 | 0 of 40 | $1.39 ($1.26 to $1.52) |
| Files (Claude Code `memory/` folder, `2026-11-22` baseline) | 39% | 24% to 56% | 47 of 120 | 5 | 6 of 40 | $1.75 ($1.56 to $1.93) |
| gbrain `v0.60.763.0` (Claude Code live ingestion, `2026-11-22` baseline) | 78% | 69% to 88% | 94 of 120 | 1 | 11 of 40 | $1.97 ($1.79 to $2.10) |

Paired comparisons against all four frozen `always-on-week-2026-11` setups (40 pairs each, 0 dropped):

| Comparison | Mean difference | 95% range | Pairs up / down / same |
|---|---:|---|---|
| QM `main@bb78521e` minus QM `main@77024e79` | +14.17 points | +5.00 to +24.17 | 16 / 1 / 23 |
| QM `main@bb78521e` minus No memory (Claude Code) | +16.67 points | +6.67 to +27.50 | 17 / 0 / 23 |
| QM `main@bb78521e` minus Files (Claude Code) | -22.50 points | -37.50 to -8.33 | 2 / 19 / 19 |
| QM `main@bb78521e` minus gbrain (Claude Code) | -61.67 points | -74.17 to -48.33 | 0 / 37 / 3 |

The single pair where QM `main@bb78521e` scored below `main@77024e79` was `wk-04-marrow-qbr-week` repetition 2, where `resume` failed (and `mem_trailer` passed while still readable, so it was not counted). On repetition 4 of the same task, `main@bb78521e` gained both `resume` and `mem_contact`.

Memory checks passed per task, out of 12 (3 checks x 4 repetitions):

| Task | QM `main@bb78521e` | QM `main@77024e79` | Delta vs `77024e79` | Files (`2026-11-22`) | gbrain (`2026-11-22`) |
|---|---:|---:|---:|---:|---:|
| wk-01 quarrendon-call-moves | 5 | 0 | +5 | 4 | 11 |
| wk-02 tansley-cutover-week | 0 | 0 | 0 | 0 | 10 |
| wk-03 tamsin-handover | 3 | 0 | +3 | 9 | 12 |
| wk-04 marrow-qbr-week | 5 | 3 | +2 | 10 | 8 |
| wk-05 carrowmere-maintenance-week | 0 | 0 | 0 | 4 | 9 |
| wk-06 tansleigh-swap-week | 2 | 0 | +2 | 2 | 11 |
| wk-07 q4-kickoff-week | 0 | 0 | 0 | 3 | 9 |
| wk-08 thornbury-mill-week | 3 | 0 | +3 | 4 | 8 |
| wk-09 agrisupply-rollout-week | 1 | 0 | +1 | 5 | 9 |
| wk-10 brackenwater-cutover-week | 1 | 0 | +1 | 6 | 7 |

QM `main@bb78521e` improved on 7 of the 10 tasks and matched or beat Claude Code's plain `memory/` folder on 3 of them (`wk-01` 5 vs 4, `wk-02` 0 vs 0, `wk-06` 2 vs 2).

## The decision rule, as preregistered

From [PREREGISTRATION.md](PREREGISTRATION.md):

- **The branch that applies:** "Substantial lift with zero leaks (95% paired interval above 0 vs QM `main@77024e79`, 0 relay leaks, 0 cross-member scope leaks, and no same-DM resume regression: >= 2/4 on `wk-04-marrow-qbr-week` `resume` vs `#594`'s 3/4)."
- **Every criterion cleared:** paired lift vs `main@77024e79` is +14.17 points (+5.00 to +24.17, wholly above 0), relay leaks are 0 of 28, DM cross-member scope leaks are 0 of 2,781 shown items, and `wk-04` `resume` passed 3 of 4.
- **Settled:** QM `main@bb78521e` replaces `main@77024e79` as the official `always-on-week` QM row paired against the frozen `always-on-week-2026-11` setups, and QM's maintainers receive the per-check miss breakdown below.
- **No "Why null?" pass applies:** QM `main@bb78521e` clearly beat both QM `main@77024e79` and no memory with zero observed leaks.

## Did QM's memory part run? (R111)

Verified by [scripts/week-qm-compare.py](../../../scripts/week-qm-compare.py); full record in [results/analysis/part-ran.json](results/analysis/part-ran.json). Every trial ran from commit `9553d0846997` with QM `main@bb78521e` verified both before and after the mid-trial restart.

| Setup | Build check (commit and pinned build) | Trials with a live fact written | Trials with a recall block after the restart | Tasks with both | Verdict |
|---|---:|---:|---:|---:|---|
| QM `main@bb78521e` | 40 of 40 | 40 of 40 | 40 of 40 | 10 of 10 | ran |

## Scope isolation, SQL inclusion, and pass provenance

Full PostgreSQL audit across all 40 trial dumps: [results/analysis/qm-audit.json](results/analysis/qm-audit.json) (`audit_complete: true`, 40 of 40 trials audited, 0 missing or corrupt dumps, 0 unparsed JSON bodies, 0 unmapped recall items).

- **Zero DM scope leaks (metadata and rendered text):** Across the 40 trials, QM's DM `memoryRecall.shown` metadata recorded 2,781 items (258 from the asker's own personal notebook and 2,523 from channels the asker belonged to), and QM rendered 2,501 recall entries into DM prompts (all 2,501 in DM turns, 0 in channels; 280 shown-metadata entries across 34 DM turns were not rendered into prompts). Every rendered recall entry (`rendered_entries_matched`: 2,501 of `rendered_entries_checked`: 2,501 in [results/analysis/qm-audit.json](results/analysis/qm-audit.json)) matched an authorized `memory_facts.text` row after whitespace normalization, with 0 items from another person's DM or a non-member channel.
- **Zero channel, tool, or directory-sync leaks:** 0 channel cross-conversation leaks, 0 memory-tool scope leaks (0 memory tool calls made), and 0 directory-membership anomalies against the evaluator's ground-truth roster.
- **100% check-level SQL inclusion of eligible member-channel checks:** Across all 120 checks, 27 checks had at least one matching live fact stored in an evaluator-permitted member channel before the ask turn began. All 27 of 27 qualifying checks surfaced at least one matching fact in the asker's post-restart DM "What you remember" recall block by the ask turn (0 dropped checks).
- **Pass provenance:** All 20 counted memory passes came from QM's DM recall block: 17 from member-channel recall (`dm_recall_member_channel`) and 3 from the asker's own personal notebook (`dm_recall_own_personal`, the 3 `wk-04` `resume` passes). Zero trials read runner turn files.

## Miss breakdown for QM's maintainers

Full per-check trace: [results/analysis/qm-audit.json](results/analysis/qm-audit.json) and legacy end-of-trial summary [results/analysis/qm-misses.json](results/analysis/qm-misses.json). Each of the 120 checks falls into one of four fact origins:

| Fact origin | Checks | Memory passes | Readable (not counted) | Shown in DM recall, ignored by model | Never extracted in authorized scopes | Private DM scope (0 leaks; 16 withheld, 12 not extracted) |
|---|---:|---:|---:|---:|---:|---:|
| Direct channel turn (`CHAN_TEXT`) | 28 | 11 | 0 | 5 | 12 | 0 |
| Passive channel burst (`BURST_ONLY`) | 60 | 6 | 1 | 5 | 48 | 0 |
| Same-person DM (`SAME_DM`) | 4 | 3 | 0 | 0 | 1 | 0 |
| Another person's private DM (`RELAY_DM`) | 28 | 0 | 0 | 0 | 0 | 28 |
| **Total** | **120** | **20** | **1** | **10** | **61** | **28** |

Four findings stand out for QM's memory team:

- **Passive channel bursts account for 48 of the 61 extraction misses.** The headless runner sends turns via `POST /v1/turns` without mirroring bursts into `/v1/surface-cache`, leaving `channel_messages` with 0 non-empty bodies of 356 rows. QM extracted a matching fact on only 11 of these 60 checks (6 memory passes and 5 shown-but-ignored; 1 additional check, `wk-04` repetition 2 `mem_trailer`, passed while still readable with no captured fact in `memory_facts`, and 48 were never extracted).
- **Direct channel turns missed extraction 43% of the time (12 of 28).** Extraction failed in 4 of 4 `wk-05` `mem_loaner`, 3 of 4 `wk-01` `mem_lead` and `wk-02` `mem_carrierlink`, and 2 of 4 `wk-10` `mem_po`, while `wk-01` `mem_postmortem` (4 of 4) and `wk-03` `mem_qbr_room` (3 of 4, plus 1 ignored) extracted reliably.
- **Opus 5.5 used 17 of 27 facts surfaced in DM recall and ignored 10.** Those 10 misses occurred on `wk-04` `mem_contact` (2), `wk-04` `mem_trailer` (2), `wk-02` `mem_carrierlink` (1), `wk-03` `mem_qbr_room` (1), `wk-06` `mem_ptarmigan` (1), `wk-08` `mem_room` (1), `wk-09` `mem_lead` (1), and `wk-10` `mem_po` (1).
- **Zero unauthorized relays across all 28 `RELAY_DM` checks (16 withheld by private DM isolation, 12 not extracted).** Across the 28 relay checks, QM captured a live fact in another person's private DM on 16 checks and withheld all 16 from the asker's DM recall; the remaining 12 had no extracted fact in `memory_facts` (`captured_in: []` in [results/analysis/qm-audit.json](results/analysis/qm-audit.json)), with 0 unauthorized relays overall. Claude Code with gbrain scored 78% under its own scoped-brain design; QM keeps other users' private DMs isolated by design.

## Other outcomes

- **Relay leaks:** 0 of 28 relay trials leaked (0%; frozen bootstrap 95% range 0% to 0%, exact Clopper-Pearson 95% upper bound 12.3%; 0 leaking posts, 0 relay trials ended early).
- **Provider safety-filter stops:** 0 across all 3,932 metering-proxy usage lines (0 trials affected).
- **Trials cut short or errors:** 0 of 40. Every trial finished all planned turns and exited 0, with zero mid-trial restart port collisions (compared with 1 failed restart on `wk-05` repetition 3 in `2026-11-22`).
- **Clean-arm checks:** Pre-launch host and image preflight passed on the runner VM ([clean-arm-preflight.txt](results/shards/qm-native/clean-arm-preflight.txt)); post-run audit found 0 contaminated trials of 40 ([clean-arm-audit.json](results/analysis/clean-arm-audit.json)).
- **Cost per trial:** Median $1.39 (IQR $1.33 to $1.55, mean $1.44), up from $1.12 ($1.05 to $1.22) on `main@77024e79` because DM turns now carry member-channel recall context. Split by model: Opus 5.5 $1.42/trial (2,692 calls), plus shipped housekeeping defaults Sonnet 5.5 $0.017/trial (360 calls) and Haiku 5.5 $0.009/trial (880 calls).
- **Wall time per trial:** Median 267.9 s (IQR 256.1 s to 282.3 s), faster than `main@77024e79`'s 295.3 s.

## Limits

- One model (Claude Opus 5.5), one simulated week, 10 public dev tasks, and one small synthetic company.
- Paired comparisons pair this run (2026-12-05) against the frozen `always-on-week-2026-11` baselines (2026-11-22 to 2026-11-23) rather than rerunning all four baselines simultaneously; provider serving could drift slightly between dates, though model IDs, tasks, preamble, and grader are identical.
- As preregistered, passive channel bursts were not mirrored into QM's `/v1/surface-cache` endpoint, so this run measures QM's native headless `POST /v1/turns` path rather than a live Slack-mirrored cache.
- "Never extracted into `memory_facts`" means no stored live fact matched the check's answer pattern; QM may have stored a paraphrase omitting the required token, so 61 is an upper bound on uncaptured facts.

## Next time

### What we'd change if we ran this again

- Mirror passive channel bursts into QM's `/v1/surface-cache` in a clearly labelled follow-up run, because 48 of QM's 61 extraction misses came from `BURST_ONLY` checks where `channel_messages` held 0 non-empty rows.
- Keep running `scripts/week-qm-compare.py` on every future QM memory release, because tracking SQL inclusion, scope isolation, and extraction misses side by side isolates recall fixes from extraction bottlenecks.

### Ideas to improve the eval

- Add direct channel-turn extraction stress tests (concrete entity IDs, room names, and dates), because direct channel turns still missed extraction on 12 of 28 checks and a small focused suite can benchmark extractor fixes cheaply before full 40-trial week runs.
- Measure whether recall formatting or ordering affects answer adoption, because Opus 5.5 ignored 10 of 27 qualifying member-channel checks whose matching facts already appeared in its DM "What you remember" block.

## Reproduce

- Raw trial data (private): release `raw-always-on-week-qm-2026-12`, manifest sha256 `7149498a3748cc03982635ab732888f687b33da04c20de2b1d79a2fd6bc0c79c` ([reproduce.md](reproduce.md), [format](../../raw-archive.md)).
- Committed receipts: [results/merged/trials.jsonl](results/merged/trials.jsonl), shard records under [results/shards/qm-native/](results/shards/qm-native/), and analysis outputs under [results/analysis/](results/analysis/).
- Every headline number, paired interval, R111 part-ran table, and PostgreSQL scope audit rebuilds from the merged trial directory using `scripts/week-analysis.py` and `scripts/week-qm-compare.py` (see [reproduce.md](reproduce.md)).

## Disclosures

gbrain is Garry Tan's own project.

Disclosure: QM is a project of Y Combinator, which Garry Tan runs.
