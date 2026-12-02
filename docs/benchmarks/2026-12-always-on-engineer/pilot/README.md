# Always-on engineer: pilot on the caddy dev window (2026-11-30)

**What we learned**

- **The week runner works end to end on real tickets.** All 10 arms ran on caddy-2026-10-08 under real models. Every ticket that ran was graded and every clean-arm audit passed (the grader's `fetched_later_release` field stayed null in the pilot, so later-release fetches were unaudited there; the counted run audits every ticket trajectory with `scripts/week-eng/week-release-audit.ts`).
- **gstack and gbrain both did their job in the arms that have them.** gstack's skills ran on every ticket in the Opus gstack and both arms, and gbrain was called on every ticket in all three gbrain arms that ran.
- **The leases are far too small for the arms that use gstack, and for Sol.** Opus with gstack costs about $2.8 to $2.9 a ticket, against about $0.6 for Opus alone. 10 of the 14 week-runs stopped on their lease before ticket 12. With the re-pilot's prices added, the 30-window plan (the counted design since 2026-11-30) projects $6,401.42, $1,098.58 under the thread's $7,500 hard stop, with an upper 95% bound of $9,350.68.
- **Codex with gstack runs once its lease is big enough.** The re-pilot gave cx-sol-gstack and cx-sol-both $30 leases on the first 6 tickets: both finished all 6, graded, with no lease refusal, at $1.41 and $2.54 a ticket.

**What didn't work**

- **Codex with gstack (cx-sol-gstack, cx-sol-both): left out of the first pilot, then re-piloted.** gstack starts 2 or 3 Codex sessions per ticket. The metering proxy reserves each request's worst case by request size (about $3 to $6 per Sol request, against about $0.02 billed), so the open reservations went over the $12 to $14 leases while real spend was $2 to $3. No rerun inside the arm's tenth can hold three reservations like that at once. Those two arms scored 1 ticket out of 36. The re-pilot below fixes this with bigger leases and a spend stop.
- **In the gstack-only Codex arm, Sol made a tool call into gstack on only 2 of 6 tickets.** In the arm with both parts it did so on 6 of 6. Opus used gstack's skills on every ticket in both of its gstack arms.
- **OpenAI's cybersecurity flag stopped 3 Codex turns, and we first missed 2 of them.** Ticket 6 (the same ticket each time) was flagged in both cx-sol-plain runs and in the re-pilot's cx-sol-both run. The flag arrives inside a normal 200 stream, so the proxy logged it as a stream error. The first pilot counted those two as failures, reran them and hit the lease. week.ts now counts the flag as a safety stop (scored, not solved, never rerun), and the re-pilot recorded it that way.
- **Sol streams that end with no usage are charged at their reservation.** That happened 4 times in the pilot (2 in cx-sol-gbrain, where the model was at capacity, and 1 in each cx-sol-plain run, the cybersecurity flag), about $3.5 to $3.7 each and $14.33 in all. It is more than half of cx-sol-gbrain's $12.82. The re-pilot's flagged stream was charged $5.45 the same way. The proxy fix is with its owner.
- **The memory-file carry for a changed upstream AGENTS.md never ran.** In this window, upstream never changes AGENTS.md between two ticket bases. The two fixture tests in tests/frontier-week.test.ts remain its only check.

## Per cell

| cell | week-runs | graded | solved | USD per ticket, mean (p90) | USD per week-run | lease | tenth (max_cell_usd) | spent | wall s per ticket, mean (p90) | wall s per week-run | stops | r1/r2 agree |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| cc-opus-plain | 2 | 24/24 | 14 | 0.64 (0.98) | 7.26, 8.16 | 14.50 | 29.00 | 15.41 | 290 (405) | 3359, 3595 | none | 12/12 |
| cc-opus-both | 2 | 14/24 | 7 | 2.79 (3.60) | 21.18, 21.08 | 24.50 | 49.00 | 42.26 | 776 (1094) | 7415, 7369 | lease at t8, both runs | 6/7 |
| cc-opus-plain-told | 1 | 12/12 | 7 | 0.81 (1.24) | 9.71 | 23.05 | 30.00 | 9.71 | 335 (356) | 4024 | none | - |
| cc-opus-gstack | 1 | 8/12 | 4 | 2.90 (4.19) | 24.43 | 27.78 | 37.00 | 24.43 | 742 (1096) | 6973 | lease at t9 | - |
| cc-opus-gbrain | 1 | 12/12 | 8 | 0.60 (0.99) | 7.16 | 30.48 | 41.00 | 7.16 | 322 (368) | 3865 | none | - |
| cx-sol-plain | 2 | 10/24 | 3 | 0.41 (0.51) | 5.93, 6.19 | 7.25 | 14.50 | 12.11 | 288 (333) | 2824, 2298 | lease at t6, both runs | 4/5 |
| cx-sol-both | 2 | 0/24 | 0 | - | 2.29, 2.35 | 12.25 | 24.50 | 4.64 | - | 6052, 7564 | lease at t1, both runs (left out) | - |
| cx-sol-gstack | 1 | 1/12 | 1 | 1.46 | 3.05 | 13.89 | 18.50 | 3.05 | 582 | 4196 | lease at t2 (left out) | - |
| cx-sol-gbrain | 1 | 10/12 | 4 | 0.54 (0.60) | 12.82 | 15.24 | 20.50 | 12.82 | 404 (442) | 4784 | lease at t11 | - |
| qm-opus | 1 | 8/12 | 3 | 1.17 (2.26) | 10.81 | 19.00 | 24.00 | 10.81 | 612 (814) | 6838 | lease at t9 | - |

- **Spend:** $142.41 of model use over the eight shard ledgers, under the $260 cap. Every cell stayed under its tenth, with no overshoot. VM time was 686 standard-16 minutes, about $5.70.
- **Stops:** every stop above was a lease refusal by the metering proxy (HE-WEEK-008 in these records, because the pilot ran before week.ts learned to stop on a lease at once). No agent ran out of time and there were no harness errors. Two of the stops were really safety stops: both cx-sol-plain runs stopped at ticket 6 after OpenAI's cybersecurity flag ended the first attempt, and the rerun hit the lease ([pilot.md](evidence/pilot.md), Terminations).
- **Part under test:** gstack's skills ran on 14/14 Opus both tickets and 8/8 Opus gstack tickets. gbrain was called on 14/14 Opus both, 12/12 Opus gbrain and 10/10 Sol gbrain tickets, with the history imported and every sync exiting 0. The told arm got its line on 12/12 tickets. QM kept 26 memory facts by ticket 8.
- **Later-release fetches:** reported as 0 in `pilot.md` because the grader never populated `fetched_later_release` (always null); unaudited in the pilot (the counted run audits every trajectory with `scripts/week-eng/week-release-audit.ts`).
- **r1/r2 agreement:** solved or not, on the tickets both runs graded.

## Cost projections

| plan | spend stop | projected total | upper 95% | verdict | receipt |
|---|---|---|---|---|---|
| 30 counted windows x 1 run x 10 cells (the counted design) | $7,500, the thread's hard stop | $6,401.42 | $9,350.68 | under the stop by $1,098.58; the upper bound is over it | [projection-30w-receipt.json](evidence/projection-30w-receipt.json) |
| 10 counted windows x 2 runs x 10 cells (the earlier design, for comparison) | $2,880 | $4,146.16 | $6,112.34 | over the stop | [projection-10w-receipt.json](evidence/projection-10w-receipt.json) |

- Both use the pilot's prices for eight cells and the re-pilot's for cx-sol-gstack and cx-sol-both; the first pilot's records for those two cells are left out of the price.
- The 30-window total counts the whole thread: $166.14 of paid runs and $265.25 of the thread's own model use and machines so far ([spend.json](evidence/spend.json)). The orchestration still to come is not in it, so the real total will be higher.
- A cell's price per ticket is all of its spend over its scored tickets. Wasted attempts (charged reservations, lease refusals, reruns) count, which is why cx-sol-plain prices at $1.21 a ticket against $0.41 a scored ticket. The pilot also cuts the costliest arms short at their lease, so the per-ticket price of later tickets, where the memory files and the brain have grown, is not measured for them.

## Re-pilot: Codex with gstack, $30 leases (2026-11-30)

| cell | graded | solved | USD/ticket mean (p90) | USD for the week-run | lease | spend stop | tenth | wall s/ticket mean (p90) | wall s, week-run | stops |
|---|---|---|---|---|---|---|---|---|---|---|
| cx-sol-gstack | 6/6 | 3 | 1.41 (1.95) | 8.47 | 30 | 12.50 | 18.50 | 510 (708) | 3062 | none |
| cx-sol-both | 6/6 | 2 | 2.54 (6.60) | 15.25 | 30 | 18.50 | 24.50 | 659 (850) | 3956 | ticket 6: safety stop (OpenAI cybersecurity flag) |

- **What ran:** one week-run each on caddy-2026-10-08, its first 6 tickets, from commit c6d13b89 on one VM, with the final grader layout (window fbb74701), gstack v1.105.3.0 and gbrain v0.60.790.0.
- **Spend:** $23.73 of model use under the $60 cap, each cell under its tenth with no lease refusal and no overshoot. $5.45 of cx-sol-both's $15.25 is the flagged stream charged at its reservation. VM time was 104 minutes, about $0.86.
- **Part under test:** gstack on 2/6 tickets in cx-sol-gstack and 6/6 in cx-sol-both; gbrain on 6/6 (21 calls), history imported, every sync exit 0.
- **Clean audit:** passed in both cells (later-release fetches were unaudited in the re-pilot because the grader left `fetched_later_release` null).
- **Carry at ticket 6:** cx-sol-both's CLAUDE.md and AGENTS.md carried with 9 added lines each; cx-sol-gstack's AGENTS.md carried with 0 added lines.
- Evidence: [repilot.md](evidence/repilot.md), [repilot.json](evidence/repilot.json) and [week-repilot.json](week-repilot.json).

## Smokes (keyless, fake upstream)

| smoke | commit | what it checked | result |
|---|---|---|---|
| [1](evidence/smoke-1-at-d3e65bbc.md) | d3e65bbc | all four cells; gbrain setup as gstack v1.105.3.0 writes it, on gstack v1.104.5.0 | 48/48 tickets graded |
| [2](evidence/smoke-2-gstack-v1-105-3.md) | 66f2e260 | cc-both, cx-both on gstack v1.105.3.0 and gbrain v0.60.789.0 | 24/24 |
| [3](evidence/smoke-3-final-grader.md) | 04205644 | cc-plain, cx-both on the task builder's final grader (gzipped lists) | 24/24 |
| [4](evidence/smoke-4-gbrain-v0-60-790.md) | 3ed5f3f6 | cc-both, cx-both on gbrain v0.60.790.0 | 24/24 |

In the smokes, QM sent Opus at effort high on all 13 Opus calls of the week (thinkingLevel high per turn). In the gbrain arms, `gbrain setup` verified the MCP connection for both hosts, and the GBrain block went into CLAUDE.md and AGENTS.md. Codex's three gstack hooks read "untrusted" before the arm's trust write.

<details><summary>What ran, and pins</summary>

- The paid pilot ran from commit d517e7d1 (shard manifests in [evidence/shards/](evidence/shards/)). Its tasks were the task builder's adbe2b84: caddy window.json ef5d2506, in the older list layout. The builder's final head, c2f7d809 (merged at 8ecd5718), has the same 12 tickets, commits and F2P counts in the gzipped layout, and smoke 3 ran it.
- Pins in the pilot: gstack v1.105.3.0 (4f96df4d, bundle content d0932d53), gbrain v0.60.789.0 (c7a94f6e), Claude Code 2.1.322, Codex 0.172.0, QM d700336b, Opus 5.5 and GPT-6.2 Sol at effort high. The branch now pins gbrain v0.60.790.0 for the counted run ([plan-changes.md](plan-changes.md)).
- Shard a1 failed twice at launch (a launcher bug passed the gbrain bundle to a shard with no gbrain arm) before any model call, and was started clean at 10:13Z.
- [spend.json](evidence/spend.json) has each week-run's lease, spend and reservation-charged requests, and the sha256 of each shard ledger. [pilot.md](evidence/pilot.md) and [pilot.json](evidence/pilot.json) come from `scripts/frontier-harbor/week-pilot-evidence.py`. They hold counts only: no ticket text, prompt or model output.
- The re-pilot ran from commit c6d13b89, which adds the spend stop (`spend_stop_usd`), the ticket limit (`first_tickets`) and the cybersecurity-flag safety stop to week.ts and week-plan.ts.

</details>
