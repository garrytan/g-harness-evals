# QM's rows in MCP tools at scale

**We learned that QM, like the other five harnesses, keeps picking the right tool as you connect more MCP servers.** QM × Claude Opus 5.5 called the right tool on 95.8% of requests at 30 tools and 97.5% at 300, and QM × particle-1 on 92.4% and 91.2%. Neither setup slipped by the preregistered test. **You don't need to prune MCP servers for accuracy on QM either.**

**We also learned that on QM, gbrain's smaller starter surface cannot reach gbrain's other tools.** QM reads each server's tool list once, when the server is registered, and never reads it again, so the model never sees a tool that gbrain's `request_tools` unlocks. On the full-only half of the gbrain requests, starter scored 0% against full's 37.3%. **If you use gbrain with QM, serve the full surface.**

**And we learned something about our own setup: a client that opens parallel MCP sessions against one gbrain brain loses calls.** Our first gbrain full run on QM lost 24.4% of its gbrain calls to a refusal caused by our bridge, not by QM or gbrain. Those rows are void, the bridge was fixed by [Amendment 8](../../AMENDMENTS.md#amendment-8-2026-11-29-one-gbrain-process-per-qm-trial-and-qms-gbrain-cells-rerun), and both gbrain cells were rerun with no refusals.

- **QM build:** `yc-software/qm` at `main@77024e79`, committed 2026-11-21, 178 commits behind QM's main when the first QM shard launched (2026-11-28T01:16Z; counted by commit date, against `6a01286b`). Newer QM fixes aren't measured.
- **Run:** `mcp-at-scale-2026-11-qm`, added by [Amendment 6](../../AMENDMENTS.md#amendment-6-2026-11-27-qms-cells-and-their-pilot), graded under [Amendment 7](../../AMENDMENTS.md#amendment-7-2026-11-27-how-qms-held-calls-are-read-and-graded-before-any-counted-qm-trial) and rerun under Amendment 8. 3,488 counted trials, 20 of them INFRA (counted, never scored). Every difference is in percentage points with its 95% range in brackets.
- **These are exploratory rows.** They went through the same analysis code as the main run, in its exploratory mode, in their own pass ([analysis.md](analysis/analysis.md)). They never joined the main run's trials file or its decisions.

## What works

- **Right tool holds from 30 to 300 tools on both QM setups.** 240 requests that need a tool, at each rung:

  | Setup | 30 tools | 75 | 150 | 300 tools | 300 minus 30 | Held for approval (all rungs) |
  |---|---:|---:|---:|---:|---|---:|
  | QM × Opus 5.5 | 95.8% | 97.5% | 96.2% | 97.5% | 1.7 [0.0, 4.2] | 109 |
  | QM × particle-1 | 92.4% | 88.7% | 92.9% | 91.2% | -1.3 [-6.3, 3.4] | 117 |

  - The preregistered test pools a harness's models: QM holds through 300, at 0.2 [-2.1, 3.0], so 150 and 75 were never tested. Its lower limit is above the plan's -7 points.
  - QM × Opus 5.5 at 300 tools (97.5%) is inside the 92.9% to 99.2% that the other Opus setups scored in the main run. No "vs Opus mean" is given from QM's own rows, because that mean would be QM itself (Amendment 7).
  - Calling a tool when none was needed (80 requests that need no tool) stayed at 0% to 1.3% on both setups and every rung.
  - **Set T** (32 multi-step tasks, both models pooled): 300 minus 30 is 0.0 [-4.8, 4.8] over 62 pairs.
- **Cost per request grows slowly with tool count.** QM × Opus 5.5 cost $0.0397 per request at 30 tools and $0.0510 at 300 (1.29 times). QM × particle-1 cost $0.0068 and $0.0095 (1.39 times).
- **Held calls were graded, and none failed to grade.** QM stops some tool calls for approval. Every held call was graded from QM's session transcript, as Amendment 7 says, and `held_error` is 0 in every cell, so no cell needs the plan's 5% note. Per-cell counts are in [qm-claims.json](qm-claims.json).

## What didn't work

- **gbrain's starter surface fails on QM.** QM × Opus 5.5 at 150 tools, set G (120 gbrain requests, 2 repeats):

  | Surface | Starter half | Full-only half | Cost to other requests (against QM with no gbrain) |
  |---|---:|---:|---|
  | full | 32.8% | 37.3% | -1.3 [-3.2, 0.0] |
  | starter | 47.1% | 0% | -0.6 [-3.8, 1.8] |
  | starter minus full | 14.3 [3.2, 27.0] | -37.3 [-49.6, -25.4] | |

  - The plan's rule pins **full** for gbrain on QM. Starter fails on its full-only half, because no QM call can reach a tool `request_tools` unlocks.
  - On its own half, starter scored higher than full on QM (14.3 [3.2, 27.0]). This is exploratory and was not a preregistered question for one harness.
  - On set R at 150 tools, with gbrain connected beside the catalog, right tool was 94.1% (full) and 95.0% (starter).
  - Low set G rates on both surfaces are expected: 55 of the 120 gbrain requests could not be passed by any harness or surface in the main run ([report](../../report.md#what-the-gbrain-test-could-not-measure)).
- **gbrain verbs on QM was left out** under the pilot rule, for the same session reason (Amendment 6).

## Why null?

Starter is the one negative result here.

- **Did the model use it?** Yes. QM called gbrain in 233 of 400 starter trials, and in the pilot QM called `request_tools`, including with `{"surface": "full"}`.
- **Do the tasks fit?** The full-only half needs a tool outside starter's list. QM caches each server's tool list when the server is registered and never refreshes it on `tools/list_changed` (QM's `mcp_call`, `src/agent/agent-tools/mcp.ts`), so the unlocked tool never reaches the model. In the counted rows (q7, Amendment 8's bridge) every QM session reached one gbrain process, so an unlock did carry over on gbrain's side; QM just never listed it. Under the Amendment 6 bridge (the pilot and the voided q5 rows) each QM session also had its own gbrain process, so the unlock was lost on gbrain's side too. Our bridge also drops server messages nobody asked for, `tools/list_changed` included, which QM would ignore anyway.
- **Enough samples and headroom?** Yes: 118 pairs, and full reached 37.3% on the same requests.
- **Verdict: FIX-METHOD** for starter on QM. Serve full until QM refreshes its tool list after `tools/list_changed`.

## The gbrain refusals, and what we changed

- **What happened.** In shard q5, the first gbrain full run on QM, 175 of 717 gbrain calls (24.4%) were refused with `serve_status_only` ("This brain ... is open in another gbrain serve"). 72 of the 232 set G trials that called gbrain hit at least one.
- **Cause.** QM opens a session per call. Our stdio bridge started one gbrain process per session, each process got its own `gbrain serve`, and gbrain's pglite brain admits one serve at a time. Every refusal came within 3 seconds of another session starting.
- **We missed it once.** The pilot showed the same refusal on 2 of 13 gbrain calls in one trial, and we judged it harmless. The pilot check didn't stop it.
- **Fix.** The bridge now runs one gbrain process per trial and queues every session's calls. A test reproduces the refusal on the old bridge and passes on the new one. Everything else stayed byte-identical: QM build, gbrain build, tasks, seeds and grader.
- **After the fix,** an uncounted smoke (35 trials) and the rerun (800 trials) had 0 refusals in 43 and 1,411 gbrain calls:

  | Cell | Shard | gbrain calls | Refused `serve_status_only` | Rows |
  |---|---|---:|---:|---|
  | gbrain full | q5 (before the fix) | 717 | 175 | void, kept in [voided/](voided/q5-qm-opus-gb-full.jsonl) |
  | gbrain full | q7 (rerun) | 627 | 0 | counted |
  | gbrain starter | q7 | 784 | 0 | counted |

## How the run went

- **Six shards, one Ubicloud VM each, whole cells, trials sequential within a cell.** q1 to q5 ran from `ba05e32a` (Amendment 7), q7 from `4b8a51e2` (Amendment 8). Each shard's key scan and identity records are under [shards/](shards/), summed up in [shards.json](shards.json), with the sha256 of each shard's trials and of its raw archive. The public copy leaves out each shard's accounting, ledger summary and run records, which state what the shard cost.

  | Shard | Cells | Trials | INFRA |
  |---|---|---:|---:|
  | q1 | Opus and particle-1, set R at 30 tools | 640 | 4 |
  | q2 | same at 75 | 640 | 3 |
  | q3 | same at 150 | 640 | 3 |
  | q4 | same at 300 | 640 | 3 |
  | q5 | gbrain full (void), set T at 30 and 300 on both models | 528 (128 counted) | 5 (2 counted) |
  | q7 | gbrain full and starter | 800 | 5 |

- **INFRA:** 20 counted trials. 18 are QM failing to start (its Postgres or core not ready, `HE-QM-002`), 1 is a docker compose failure and 1 is the gbrain bridge not answering at start (`HE-QM-004`).
- **Uncounted runs:** the held-call check before q1 (`harn188-qm-destructive`, 4 trials) and the Amendment 8 smoke (`mcp-at-scale-2026-11-qm-a8-smoke`, 35 trials) keep their trials and receipts under [uncounted/](uncounted/). They never enter the counted rows.
- The full timeline is in [run-log.md](run-log.md). No VM was left running, and every shard's meter drained.

## Deviations

- **q5's gbrain full rows are void** (above). Its four set T cells don't use gbrain and are counted.
- **q6 never ran.** It was launched at 15:58Z on 2026-11-29 and stopped at 16:01Z during VM setup, once the refusals were found. No trial and no paid call ran. Its cell, gbrain starter, ran on q7.
- **q7 holds both gbrain cells** on one VM, where the original plan had them on q5 and q6. Both cells are whole, and wall time is not compared.
- **A controller restart during q7.** The local wrapper died between 22:58Z on 2026-11-29 and 04:45Z on 2026-11-30. The VM kept running and finished the shard on its own at 03:09Z (800 rows, key scan clean, meter drained). The results were pulled and the VM destroyed by hand at 04:48Z, from the same commit. No trial was lost or rerun.
- **The run ran from results-branch commits,** not a main commit as Amendment 6 says. Both contain main's Amendment 6 commit and the shared QM fixes it requires, plus the pre-data Amendments 7 and 8. This pull request lands as a merge commit so those commits stay on main.
- **QM build age.** QM was not moved to a newer build mid-run, because its counted cells had started. The "178 commits behind" count uses commit dates.
