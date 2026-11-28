# QM on the frontier shootout's coding tasks, November 2026

**We learned that QM, on Claude Opus 5.5, solves these coding tasks about as often as Hermes, OpenClaw and Pi do on the same model.** QM passed 82.7% of 156 tries against the three harnesses' 79.3%: d = +3.4 points [+0.0, +6.8]. That is clearly within 10 points. The difference test didn't pass (Holm p 0.075), so we don't call QM better. You can run QM as a coding agent on Opus without giving up solve rate against these three.

**We learned that QM isn't cheaper per solved task, and Pi is clearly cheaper than QM.** QM cost 1.10 times the three harnesses' average per solved task [0.99, 1.22], and 1.40 times Pi's [1.13, 1.72]. So QM gets a row in the harness ranking (rank 2 on Opus, behind Pi, Claude Code and Hermes at rank 1) and no recommendation. If cost per solve decides it, use Pi.

**We learned that GPT-6.2 Sol in QM cost about a third as much per solved task as Opus in QM.** $0.27 against $0.76 (0.35x [0.27, 0.50]), with 77.6% passed against 82.7% (d = -5.1 [-16.0, +6.4], too wide to separate). This is within QM only, with no test. Gemini 4 Carbon in QM was left out because we couldn't get enough requests through to it, which says nothing about how well it does.

The plan is in [PREREGISTRATION.md](PREREGISTRATION.md), and its 4 dated changes are in [AMENDMENTS.md](AMENDMENTS.md). Every number below comes from [results/analysis/analysis.md](results/analysis/analysis.md), which QM's merged trial records in [results/shards/](results/shards/) and the shootout's own committed shards (with their safety-stop digests) produce. The copies in [results/comparators/](results/comparators/) feed only the paired cost table behind the README ranking. The raw transcripts are listed in [reproduce.md](reproduce.md).

## What we ran

- **Harness:** QM (yc-software/qm at `77024e79`), a team agent service with its own agent loop. The task reached it as one direct message from a person. QM's exec daemon ran inside the task container, so every command it ran landed where the hidden tests grade.
- **Comparators:** the [frontier shootout](../2026-11-16-frontier-shootout/README.md)'s own records for Opus 5.5 in Hermes, OpenClaw and Pi, plus Claude Code as a descriptive row. Nothing of the shootout was rerun.
- **Tasks:** the shootout's 52 Terminal-Bench 2.1 tasks, in the same order, 3 tries each: 156 tries per cell.
- **Models:** Claude Opus 5.5 (the main call), GPT-6.2 Sol (within QM only, because the shootout's Sol rows ran GPT-6.1 Sol) and Gemini 4 Carbon (left out, below).
- **Grading:** hidden tests grade every try. No model judge. A safety-filter stop counts as a fail and is also reported on its own.
- **Input checks:** every comparator in the mean of three paired with QM on all 52 tasks (47 to 48 with stops dropped), and every shard's stop digest was present. Sol's QM digest is empty because its 3 stops came inside normal responses the proxy doesn't flag, so they are hand-counted (amendment 4).
- **Settings:** effort high on every agent-loop request (checked per request in the proxy log). QM's housekeeping calls stayed at its shipped defaults (Claude Haiku 5.5 and Sonnet 5.5 on the Opus cell, GPT-5.6 Luna on the Sol cell), and are counted in its cost.
- **Plain arms:** no gstack and no gbrain in any cell, and no Capy drive mounted.
- **When:** QM's Opus tries ran 2026-11-27 21:59Z to 2026-11-28 08:58Z, 4 to 8 days after the comparators (2026-11-20 to 2026-11-23). Changes on Anthropic's side in that time are a possible difference.

## How to read the labels

- **d** is QM's pass rate minus the comparators' on the same tasks, in points, with a 95% interval. Against "the three", each harness counts the same.
- **"Within 10 points":** QM is clearly no more than 10 points below the comparator. **"No measurable difference"** is added when the interval also includes 0. Against OpenClaw the interval sits just above 0, but the difference test didn't pass after correction, so the label stays "within 10 points".
- **Cost per solve ratio:** QM's dollars per solved task over the comparator's, on the same tasks. Below 1 means QM is cheaper.
- The labels and tests are the shootout's, unchanged ([its amendment 27](../2026-11-16-frontier-shootout/AMENDMENTS.md)).

## QM against the other harnesses on Opus 5.5

| Comparison | QM / other | d [95% CI] | Label | Cost per solve, QM over other |
|---|---|---|---|---|
| **QM vs the three (main call)** | 82.7% / 79.3% | +3.4 [+0.0, +6.8] | within 10 points | 1.10x [0.99, 1.22] |
| QM vs Hermes | 82.7% / 82.1% | +0.6 [-5.1, +5.8] | within 10 points, no measurable difference | 1.10x [0.87, 1.44] |
| QM vs OpenClaw | 82.7% / 75.6% | +7.0 [+0.6, +14.7] | within 10 points | 0.90x [0.75, 1.03] |
| QM vs Pi | 82.7% / 80.1% | +2.6 [-1.3, +7.0] | within 10 points, no measurable difference | 1.40x [1.13, 1.72] |
| QM vs Claude Code (descriptive) | 82.7% / 85.3% | -2.6 [-9.0, +3.2] | no test | 1.22x [0.98, 1.52] |

- The main call is one test, so no correction. The three per-harness readings are corrected together (Holm).
- **Without the safety-filter stops,** the main call reads "better, by less than 10". With them, as the plan counts it, it reads "within 10 points".
- **Smallest detectable difference:** 4.9 points for the main call, 6.2 to 10.4 for the per-harness readings (80% power). 32 of the 52 tasks scored the same in every cell, so much of the set can't separate harnesses.
- **Speed:** QM's median try took 3.6 minutes, against Pi's 3.3, Claude Code's 4.1, OpenClaw's 5.1 and Hermes's 7.9. These include our rig's start-up.

## GPT-6.2 Sol in QM (within QM only)

| Cell | Pass rate [95% CI] | Cost per solve [95% CI] | Spend counted | Median minutes |
|---|---|---|---|---|
| QM, Opus 5.5 | 82.7% [73.1%, 91.0%] | $0.76 [$0.48, $1.11] | $98.25 | 3.6 |
| QM, GPT-6.2 Sol | 77.6% [67.3%, 87.2%] | $0.27 [$0.21, $0.34] | $32.21 | 3.9 |

- Sol minus Opus, paired by task: -5.1 points [-16.0, +6.4], cost per solve 0.35x [0.27, 0.50]. No test was planned for this.
- GPT-6.2 Sol is a different model from the shootout's GPT-6.1 Sol rows, so it is never compared with another harness here.

## Gemini 4 Carbon: left out

**Carbon in QM couldn't be supplied at the plan's limits on 2026-11-27.** The plan allowed at most 5% of requests to be refused as rate-limited (HTTP 429). Both pilots failed that check, so Carbon was left out as the plan says. This says nothing about how well Carbon does in QM.

| Pilot | Trials at once | Requests refused (429) | Mean minutes per trial | Passed | Infra | Paid |
|---|---|---|---|---|---|---|
| 1 (2026-11-27 15:16Z to 17:56Z) | 2 | 78 of 423 (18%) | 19.6 | 8 of 15 | 1 | $14.01 |
| 2 (2026-11-27, ended 2026-11-28 01:40Z) | 1 | 142 of 439 (32%) | 16.7 | 6 of 15 | 4 | $12.35 |

- QM reaches Carbon through OpenRouter, pinned to Google AI Studio. The shootout's Carbon cells called Google's API directly, so the rate limits weren't the same.
- The second pilot also failed the time check: finishing the arm at 1 trial at a time needed under about 13.5 minutes per trial (amendment 1).
- Both pilots stay uncounted diagnostics. Their pass counts were not used for any decision.

## What each result changes

- **Opus 5.5: "within 10 points", not cheaper.** As the plan says, QM gets its scoreboard rows and a row in the README's harness ranking, with no recommendation. It isn't "behind", so no issue goes to QM's owners.
- **GPT-6.2 Sol:** rows within QM only. No recommendation, ranking row or claim about another harness.
- **Gemini 4 Carbon:** reported as left out, with no row.

## Which shootout rows QM changes

**None of the shootout's labels change.** The shootout compared models, and this run adds a harness beside its Opus rows.

- **Where QM falls among the three on Opus:** within 10 points of each. Its pass rate (82.7% [73.1%, 91.0%]) is the highest of the four third-party harnesses, but the intervals overlap: Hermes 82.1% [72.4%, 91.0%], Pi 80.1% [69.9%, 89.1%], OpenClaw 75.6% [64.1%, 85.9%].
- **In the cost ranking on Opus** (the README's harness rankings), QM ranks 2: Pi is clearly cheaper per solved task, and Claude Code, Hermes and QM can't be separated from each other. OpenClaw ranks 3, as in the shootout's own table.

## Safety-filter stops, timeouts and errors

- **Opus 5.5: 14 of 156 tries (9.0%) ended in an Anthropic safety stop.** The proxy flagged every one (`stop_reason: refusal`), and QM recorded the turn as failed. They hit 5 biology and cryptanalysis tasks: protein-assembly (3), dna-assembly (3), dna-insert (3), feal-linear-cryptanalysis (3) and feal-differential-cryptanalysis (2). The same model stopped on 6.4% to 9.6% of tries in the other harnesses.
- **Opus 5.5: 11 tries hit the agent time limit,** 4 of which still passed: extract-moves-from-video (3), make-doom-for-mips (3), train-fasttext (2), schemelike-metacircular-eval (2), filter-js-from-html (1).
- **GPT-6.2 Sol: all 3 tries of model-extraction-relu-logits ended when OpenAI flagged the content for cybersecurity risk.** These are safety stops too, but the proxy didn't flag them, because OpenAI sent them as a failed response inside an HTTP 200 stream. We counted them by hand from each try's error and list their trial ids in the analysis spec, so the analysis counts them as stops (3 of 156, 1.9%). They count as fails. Sol had no timeouts.
- **One rig failure, rerun as planned:** in the Sol cell, QM's server couldn't start on schemelike-metacircular-eval try 1 because its port (58080) was already in use, so QM's turn never began. The plan counts that as our infra, so it ran once more (amendment 4) and passed. The same start failure hit the keyless smoke, so it happened on 2 of 159 QM server starts in the Sol shard. We haven't found what held the port. Counting it as infra assumes the holder was outside QM; if a leftover QM process held it, the crew's rule makes it QM's own error, and Sol's pass rate would read 76.9% instead of 77.6%.
- No try in either counted cell got a 429.

## Costs

| Stage | Tries | Paid, metered |
|---|---|---|
| Metered smoke (2026-11-27) | 3 | $0.53 |
| Carbon pilot 1 | 15 | $14.01 |
| Carbon pilot 2 | 15 | $12.35 |
| Opus 5.5: pilot and main stage | 156 | $102.17 |
| GPT-6.2 Sol: pilot and main stage | 156 | $44.11 |
| GPT-6.2 Sol: one rerun | 1 | $0.51 |
| **Total** | | **$173.68** |

- **Paid is under the plan's $480.** The Opus arm was re-priced from $150 to $200 after its pilot spent $16.66 against a $15 pilot cap (amendment 2). That change rested on spend alone; the pilot's pass rate played no part.
- **Why the cost per solve uses less than the metered total:** when a call ends without a usage count, the proxy keeps its worst-case reservation on the ledger. That happened on 1 Opus try ($3.92) and on the 3 Sol cyber stops ($12.41). The analysis leaves those reservations out, as the shootout did for its comparator rows, so QM's counted spend is $98.25 on Opus and $32.21 on Sol.
- **Machines:** about $13 of Ubicloud time across every stage, smokes and failed launches included.

## Run notes

- **Machine restarts:** the controlling machine restarted twice, at about 15:19Z on 2026-11-27 and at about 02:44Z on 2026-11-28. The second stopped the controllers for both main stages. Each was reattached to its running VM from the same pinned commit (`3a07663e`). The VMs kept running, and no try was lost or rerun.
- **Commits each stage ran from:** both Carbon pilot 1 and the Opus and Sol stages ran from `3a07663e` (the preregistration). Carbon pilot 2 ran from `e171377b` (amendment 1). The Sol rerun ran from `ba1f7270` (amendment 4), which changed nothing the runner loads.
- **Failed launches before any counted try:** two launches stopped when the controlling machine's disk filled, and one smoke stopped on the port clash above. None ran a counted try.
- **The analysis script** was committed with tests before any counted QM record was read (amendment 3). After the results were in, review changed four things in it. None changes a pass, a cost or a call here: rerunning the amendment-3 script on the same records differs only in the two numbers named below.
  - The 3 hand-counted Sol stop ids from amendment 4 are now in the spec, so the analysis counts Sol's stops as 3 (it printed 0).
  - Pass rates print from unrounded values, so Hermes's paired rate reads 82.1% (it printed 82.0%).
  - The rule for the issue to QM's owners now lets a task Carbon reads "behind" join wherever Opus's QM cell failed every try, as the plan says; the committed code could never add one. Carbon was left out and Opus isn't "behind", so no issue is opened either way.
  - A call now stops if a cell it names has no records, instead of quietly averaging fewer harnesses.
- **Not measured, though the plan said the pilot would report it:** the CPU and memory limits of QM's server and database containers, and whether any route of QM's server answers from the task container without its signing secret. QM's server and database run beside the task container, outside the task's own limits, while the other harnesses' loops run inside them. That stays a known difference.

## Next time

- **Check the proxy's stop signal for OpenAI's failed streams** before a run that counts stops on an OpenAI model. Today those stops need a hand count.
- **Pick a free port for QM's server per trial** instead of a fixed one, and record what held 58080 when it fails.
- **Record the container limits in the pilot**, as the plan asked.
- **Give Carbon a direct Google route in QM** if it is tried again: through OpenRouter's shared capacity, about a fifth to a third of its requests were refused.
