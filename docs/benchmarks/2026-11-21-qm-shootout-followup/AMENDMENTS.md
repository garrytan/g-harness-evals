# Amendments: QM shootout follow-up (frontier-shootout-2026-11-qm)

## 1. 2026-11-27: Carbon's second pilot runs 1 trial at a time

**What changed:** in `prereg-harbor-q1.json` only, `concurrency` goes from 2 to 1, and the stage `pilot` is renamed `pilot2`. Both stages select the same 15 trials (the first 5 tasks of the shared order, 3 tries each), and a trial belongs to one stage. Nothing else changes: no task, cell, model, harness pin, lease, cap or rule. q2 and q3 are unchanged.

**Why:** the plan's Pilot section says "If Carbon passes 5%, its pilot runs once more at 1 trial at a time, and if that also fails, Carbon is left out and reported as left out." The first Carbon pilot passed 5%:

- It ran 15 trials from 3a07663e between 15:16Z and 17:56Z on 2026-11-27.
- 78 of its 423 Carbon requests got HTTP 429, which is 18%.
- It spent $14.01 against its $22 cap, and its mean trial time was 19.6 minutes.
- 8 of the 15 trials hit the agent timeout, and 1 was infra.

This amendment makes the retry runnable, because the runner reads concurrency only from the plan file. The first pilot's 15 trials stay uncounted diagnostics, as the plan says for a failed pilot.

**Decision:** the coordinating agent, 2026-11-27 21:07Z: "do it", for this retry. The plan's time check is applied as written, with the 1.5 factor. If `pilot2` fails the supply check or the time check, Carbon is left out and reported with both pilots' 429 rates and trial times. No further deviation, such as another provider route or a longer stop, is added to save the arm.

**What follows from the existing rules (no new rule):**

- **Pilot lease:** the pilot cap plus the shard's headroom floor. At 1 trial at a time the floor is $3.46 (`plan.ts show`), so the lease is $26.
- **Time check:** remaining trials times minutes per trial, divided by concurrency, times 1.5, plus the pilot's measured start-up, must fit 48 hours. With 141 trials left at 1 at a time, that holds only if `pilot2`'s minutes per trial are under about 13.5.
- **Deadline:** Carbon's 2026-11-30 23:00Z stop still stands, and the main stage's timeout is the smaller of the formula and the hours left until then.
- **Paid budget:** Carbon's paid total counts both pilots.

## 2. 2026-11-28: Opus's arm is re-priced after a pilot that failed only on spend

**What changed:** qm-opus's arm budget goes from $150 to $200. Its main stage gets a $233 lease and a 12-hour timeout. No plan file changes: `prereg-harbor-q2.json` already allows this (its shard lease is $250 and its cap is $263). No task, cell, model, harness pin, pilot cap, concurrency or rule changes. q1 and q3 are unchanged.

**Why:** the plan's Pilot section says "A pilot whose metered spend passes its cap fails the supply check: the arm doesn't continue until a dated amendment re-prices it, or it is left out." The Opus pilot failed that check and nothing else:

- It ran 15 trials from 3a07663e between 21:59Z and 23:24Z on 2026-11-27.
- It spent $16.66 against its $15 pilot cap, which is $1.11 per trial.
- 0 of its 15 trials were infra, and the verifier wrote a reward for all 15.
- 0 of its 245 requests got HTTP 429.
- Its mean trial time was 12.3 minutes.
- QM's own loop ran: every trial wrote `qm-turn.json`, and every agent-loop request went out at effort high.

At the measured $1.11 per trial, the arm's 156 trials come to about $173, so a $150 budget can't hold it. $200 gives about 15% headroom over that projection.

The change is supply-only. It was made after a pilot that failed on spend alone, and the pilot's pass rate played no part in it. No outcome-based change is made.

**Decision:** the coordinating agent, 2026-11-28 01:45Z: "go on Opus", with the figures above. The projected paid total is about $236 (about $310 with VMs and agent time), under the plan's $480 stop.

**What follows from the existing rules (no new rule):**

- **The pilot counts.** The pilot passed every other check with no change to the runner's inputs, so its 15 trials count as the shard's first 15 trials. The main stage resumes the pilot's results directory from the pilot's commit (3a07663e), as the Stages section says.
- **Main-stage lease:** at most the shard's lease less the pilot's recorded spend, so $250 − $16.66 leaves $233.
- **Timeout:** 141 remaining trials × 12.3 minutes ÷ 4 at a time × 1.5 = 10.8 hours, plus the pilot's measured start-up of 36 minutes, is 11.4 hours. Rounded up to whole hours, that is 12.

## 3. 2026-11-28: the analysis script, committed before any counted QM result is read

**What changed:** this amendment adds [`scripts/frontier-harbor/qm-shootout.ts`](../../../scripts/frontier-harbor/qm-shootout.ts), its tests in [`tests/frontier-harbor-qm-shootout.test.ts`](../../../tests/frontier-harbor-qm-shootout.test.ts), and [`analysis-spec.json`](analysis-spec.json). The plan's "The calls" says: "the script that computes these readings is committed, with tests, as a dated amendment before any counted QM result is read. It reuses the shootout's scoring, pairing, test and label functions unchanged." No rule changes.

**When:** this was committed while the Opus and Sol main stages were running, and before any of their counted records was read. The pilots' records were read only for the pilot checks (pass counts, 429s, spend, minutes per trial and QM's own checks), as the plan's Pilot section requires.

**What the script does:**

- **Reuse:** it imports `pairCells`, `callStats`, `family` (Holm), `cellStats` and `loadShootout` from `shootout.ts` and calls them unchanged. The comparator harness is side A and QM is side B, so d is QM's pass rate minus the comparators'. With three harnesses, each harness counts the same.
- **Comparators:** it reads them as `shootout.ts` does, from the shootout's committed shards: Hermes under the shootout's amendment 6, records as merged (amendment 22 applied there), and safety stops counted as fails. Every call is also given with stopped trials left out.
- **Families:**
  - Opus's QM-against-the-mean call stands alone as the primary call.
  - Carbon's would stand alone as the secondary call.
  - Each model's three per-harness readings are Holm-adjusted over 3.
- **Descriptive readings, with no test:**
  - QM against each model's own harness.
  - GPT-6.2 Sol minus Opus within QM, paired by task.
- **Decisions:** they follow "What the result changes". Only Opus can recommend QM or open the issue to QM's owners. The issue lists every task where QM failed on all its scored tries and at least two of the three harnesses passed at least once. "Which shootout rows QM changes" gives QM's per-harness labels against each of the three harnesses, with every cell's pass rate and interval. No rank is computed, and no shootout label changes.
- **Carbon:** it is listed under `left_out` in the spec, with the reason the plan gives: both pilots failed supply (amendment 1). So it has no call, and it is reported as left out. That says Carbon in QM couldn't be supplied at the plan's limits on 2026-11-27, not that Carbon did worse.

**Tests:** synthetic records cover these cases:
- a "better" call and its recommendation;
- equal weight for each harness;
- an attempt left out of one side;
- "within 10 points" and cheaper;
- "behind", with its issue list;
- the secondary call never recommending;
- a stop counting as a fail;
- a left-out model;
- the within-QM row.

A last test runs the command line on the shootout's committed comparator shards, with a stand-in QM shard.

## 4. 2026-11-28: one Sol trial runs once more, as the plan's infra rule says

**What changed:** nothing in the plan or the runner. This amendment commits the two inputs the runner's existing rerun stage reads (`vm-run.sh --rerun`, the same code as at 3a07663e):

- [`rerun/q3-rerun1.json`](rerun/q3-rerun1.json): the one trial id to run again.
- [`rerun/q3-main.trials.jsonl`](rerun/q3-main.trials.jsonl): q3's 156 records as `--done`, so the rerun counts the shard's spend.

The rerun runs from this amendment's commit, because the VM reads these files from the checkout. Between 3a07663e and this commit, nothing under `runner/`, `harnesses/` or `tasks/` changed, and no file the runner loads changed. The only script added is the analysis script (amendment 3), which the runner never loads.

**Why:** in q3, the trial `qm-sol/schemelike-metacircular-eval/a1` never reached QM's turn. QM core exited at start with `EADDRINUSE` on port 58080 and never answered its health check (`HE-QM-002`). Because of that, the trial got no model answer at all.

The plan's "Safety-filter stops, rate limits, lease stops and infra" section covers this case: "a failure in our rig before QM's turn starts ... is infra and runs once more", and "The same holds for a trial whose model never gave any answer". So the trial runs once more under its own id, as stage `rerun1`, and it gets no third run. q2 (Opus) recorded no infra trials, so it has nothing to rerun.

**Lease:** the plan's rule is 1 trial × $0.28 per trial measured × 1.25. Rounded up to $5, that is $5, and the rule also sets a minimum of the shard's $30.08 headroom floor, so the lease is $31. It fits inside q3's $155 shard lease less the $44.11 the shard has spent.

**Merge:** `merge-stages.ts` replaces the infra record with the rerun record. The first run's spend stays in the cell's cost. A rerun that fails the same way stays infra and is left out of its pair.

**Also seen in q3, for the report (no rule change):**

- **Port 58080:** the same start failure hit the keyless smoke at 22:06Z on 2026-11-27, so QM core failed on the busy port in 2 of the 159 QM core starts in q3. This is reported as a rig finding.
- **Safety stops that the proxy didn't flag:** all 3 tries of `model-extraction-relu-logits` ended when OpenAI flagged the content for cybersecurity risk. These are safety-filter stops (R95). They are recorded as `harness_error` (a fail), but the proxy's stop signal doesn't flag them, because OpenAI sent them as a failed response inside an HTTP 200 stream. The report counts them by hand, from each trial's exception, beside the Sol rows. Sol is read within QM only, so no call depends on them.
