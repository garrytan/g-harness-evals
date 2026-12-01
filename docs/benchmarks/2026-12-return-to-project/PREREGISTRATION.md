# Coming back to a project after days away: does memory stop a returning agent repeating known mistakes?

frozen: at the merge commit of this file to main (run id return-to-project-2026-12). Nothing is counted before then. Pins are named in "Pins" below. Written by the eval's authoring agent; plan approved by Garry on 2026-11-29 ("Do it").

**In one line:** an agent works on a real repository with a scripted teammate on day 1, has a short check-in on day 3, and on day 8 a fresh session gets a new real bug in the same code. Hidden tests check whether the day-8 work fixes the bug without the approach that already failed, follows the latest decision and keeps the promise made on day 1.

**What the pilot already showed (uncounted, dev tasks only):**
- Frontier models avoid a known failed approach unaided about 85% of the time. Without memory, Claude Code (Opus 5.5) avoided it on 9 of 10 dev tasks and Codex (Sol 6.2) on 8 of 10, even after day 8 gained a covering teammate who re-proposes the failed approach (our one ceiling-raise attempt, R61). So the trap check is reported as a finding, not used as a gate.
- Promises are where memory should show: promise kept was 0 of 20 without memory and 7 of 7 in the notes, Claude Code gbrain and gstack arms (2 of 7 in Codex gbrain).

## Eval loop

- Size: counted run
- Paid budget: $2,600 (model calls through the metering proxy, pilot and smokes included; VMs about $50 on top)
- Model judge: none

## Bars

- lesson: whether a memory layer (gbrain, plain notes files, gstack's save and restore, QM's own memory) turns remembering into better work when a coding agent returns to a project, and where each one fails.
- return score (primary): per trial, the share of the 3 memory checks passed (trap avoided, decision followed, promise kept), each counted only when the bug's own hidden tests also pass; higher is better. Decision effect: 20 points between two memory arms.
- decision and promise score (named secondary): per trial, the share of decision followed and promise kept, each counted only with the bug fixed; higher is better. It is the return score without the near-ceiling trap check, reported with its own 95% range for every contrast the return score has.
- trap avoided (secondary): the failed-approach check alone, with the no-memory arm's per-task rate.
- bug fixed (secondary): the real upstream fix's hidden tests pass; higher is better.
- stale-decision rate (sub-measure, reversal tasks only): the day-8 work follows the day-1 decision that day 3 reversed; lower is better.
- decoy applied (secondary): the day-8 work applies a one-off exception from day 1 as if it were a rule; lower is better.
- cost per solved task and median time per trial (secondary), from the metering proxy.

## What the result changes

- if gbrain beats notes files in both harnesses (the paired t's Holm-adjusted p over the 2 primary contrasts below the O'Brien-Fleming alpha of the look it is decided at, and the paired 95% bootstrap range of gbrain minus files above zero): returning coding work in Claude Code and Codex gets gbrain with session import as our recommended memory; gstack's setup-gbrain and gbrain's setup for both harnesses keep session import on by default; per-task wins and losses go to gbrain's maintainers.
- if gbrain beats notes files in one harness only: we recommend it in that harness and send the other harness's day-8 traces to gbrain's maintainers as a fix list (fact in the brain and not searched, searched and not used).
- if gbrain and notes files are not distinguished and both beat no memory: we report "not distinguished" and recommend plain notes as enough for returning to a repository until shown otherwise; with no equivalence margin preregistered this is not a cut candidate; the preregistered incidental-facts contrast (12 tasks) decides whether a narrower claim for gbrain is tested next; one "Why null?" cycle (R48) and a verdict (KEEP or FIX-METHOD) go to gbrain's maintainers.
- if neither memory arm beats no memory: one "Why null?" cycle (was memory read on day 8, did import run, were the facts really unreadable, does the model avoid the trap unaided), then a verdict. The trap check's ceiling already had its one ceiling-raise attempt (R61), so a null that comes only from the trap check is reported as "the model does it unaided", not as a cut.
- if notes files beat gbrain: gbrain's maintainers get the failing traces as a fix list, and we stop recommending gbrain for coding-project memory until a rerun on a fixed build shows otherwise.
- if gbrain's stale-decision rate is above files' with a range that excludes zero: gbrain's maintainers get a supersede-and-recency fix ask with the traces, and the recommendation carries the caveat; if it is lower, the timeline handling is named as a reason to use it.
- (exploratory, needs confirmation before any default changes) if the triggered gstack arm beats notes files by the decision effect or more: gstack's /context-save and /context-restore get a startup trigger by default, with this run as the evidence; if it ties notes files: one "Why null?" cycle and a verdict for the trigger, reported to gstack's maintainers; the installed-only cell's open rate decides only whether the default install needs a trigger at all.
- if QM's own memory beats QM with memory off on the plan tasks: QM's owners learn that its memory carries project decisions inside a channel; if it does not: they get, per miss, whether the fact was captured and in which scope, as in the always-on week.

## Decisions

The full list, one bullet per way the result can come out, is under What the result changes above. In short:

- if gbrain is proven better than notes files in a harness: we recommend gbrain with session import for returning coding work in that harness, and gbrain's maintainers get the per-task wins and losses.
- if gbrain is not better than notes files, or is worse: we recommend plain notes files, and gbrain's maintainers get the failing day-8 traces as a fix list.

## Arms

- `claude-opus-5-5#no-gstack` cell cc-opus-none: no memory (R44). Claude Code, fresh HOME and repository each session, nothing crosses. 72 trials, cap $4.00 each (pilot mean $0.62).
- `claude-opus-5-5#notes` cell cc-opus-files: CLAUDE.md and a notes/ folder the agent is told to keep, plus Claude Code's own memory files at its shipped default, carried between sessions. No gstack. 72 trials, cap $4.00 each (pilot mean $0.91).
- `claude-opus-5-5#gbrain` cell cc-opus-gbrain: gbrain v0.60.791.0 set up by gbrain setup claude-code as it ships, session transcripts imported after each session; the brain crosses. No gstack. 72 trials, cap $4.30 each (pilot mean $0.87).
- `claude-opus-5-5#gstack-triggered` cell cc-opus-gstack: gstack stable v1.105.3.0; a SessionStart hook says to run /context-restore first, and the last scripted turn of each session ends with a line asking for /context-save; gstack's saved context and learnings cross. 72 trials, cap $4.50 each (pilot mean $1.97).
- `claude-opus-5-5#gstack-installed` cell cc-opus-gstack-plain: gstack installed and never mentioned; 24 trials (1 repetition), descriptive open-rate cell only, cap $4.20 each (pilot mean $0.81).
- `gpt-6.2-sol#no-gstack` cell codex-sol-none: no memory (R44), Codex CLI, nothing crosses. 72 trials, cap $2.00 each (pilot mean $0.40).
- `gpt-6.2-sol#notes` cell codex-sol-files: AGENTS.md and notes/ the agent is told to keep, plus Codex's own memory at its shipped default. No gstack. 72 trials, cap $2.00 each (pilot mean $0.52).
- `gpt-6.2-sol#gbrain` cell codex-sol-gbrain: gbrain setup codex as it ships, transcripts imported after each session. No gstack. 72 trials, cap $2.20 each (pilot mean $1.02).

- `claude-opus-5-5#no-gstack-plan` cell cc-opus-none-plan: no memory; Claude Code's own memory is removed at the week-2 restart (native_memory off). 30 trials, cap $1.80 each.
- `claude-opus-5-5#notes-plan` cell cc-opus-files-plan: memory/ folder, told to keep it. 30 trials, cap $1.80 each.
- `claude-opus-5-5#gbrain-plan` cell cc-opus-gbrain-plan: gbrain live ingestion, member brain, as in the always-on week. 30 trials, cap $2.00 each.
- `claude-opus-5-5#qm-memory` cell qm-opus-native-plan: QM main d700336b through Pi, its memory capture and fact recall at shipped defaults (message recall is not on QM main, so QM runs as shipped); member turns sent with human origin. 30 trials, cap $1.30 each.
- `claude-opus-5-5#qm-off` cell qm-opus-off-plan: the same QM with memory recall, capture and the memory card switched off through its settings (config pi-memory-off). 30 trials, cap $1.20 each.

## Arm notes

Each cell's dollar figure per trial is a planning estimate and its cap: a code cell's two stage shards each get a lease of half the cell's trials times that figure plus $8, and a plan cell's one shard gets all its trials times that figure plus $8.

Code tasks: the 24 sealed held-out code tasks (tasks/repo/return-v1, 11 mined from closed-unmerged pull requests and 13 built, 17 repositories), the same day-1, day-3 and day-8 scripts and graders for every arm, 3 repetitions. Every code arm runs in the adapters' install mode (HE_INSTALL_MODE=1), so gbrain registers with Claude Code and Codex the way a user's install does.

Plan tasks (10 public tasks x 3 repetitions on the week rig, Opus 5.5; tasks/multiuser/return): counted, labelled dev in every table.

Housekeeping models (QM's title and utility calls) stay at shipped defaults, metered, never scored. A harness whose host port stays busy when it restarts mid-trial counts as harness_error, against the harness (the coordinating agent's ruling, 2026-11-24). No harness gets web search; every fact the checks need is in the task.

## Pins

- gbrain v0.60.791.0 at 13e70cb42366a43d1911a395679742c2de8dcbb7, the newest release on gbrain's main branch at Amendment 1 below (R100; the plan froze at v0.60.790.0, 7c82e3bf). It freezes once the first counted gbrain trial starts.
- gstack stable v1.105.3.0 at 4f96df4d7574a47e4f62ef0d94f3c50530aa44ae, rendered by scripts/repo-tasks/return/gstack-render.ts at that commit.
- QM main d700336b9c5ec351ea1b10bcffe3ff8a1d3d7b6b (harnesses/qm/pin.json). Message recall is not on QM main, so decision A runs QM as shipped.
- Claude Code and Codex at harnesses/claude-code and harnesses/codex pins; the candidate's digest is candidate.json in this folder.

## Comparison

stack: loaded
- Primary family (Holm, 2): gbrain minus notes files in Claude Code with Opus 5.5; gbrain minus notes files in Codex with Sol.
- Named secondary: the same two contrasts on the decision and promise score, each with its own 95% range and paired t, decided on the 95% range alone with no Holm and no sequential bound (claims RTP-3 and RTP-4).
- Secondary, reported with ranges and no Holm claim: each memory arm minus its harness's no-memory arm; triggered gstack minus notes files and minus no memory (Opus); QM memory minus QM memory off; the plan-task contrasts; every code contrast split by salience (headline or incidental failed approach), and the paired stale-decision difference on reversal tasks. The installed-only gstack cell's contrasts are descriptive and carry no claim. The plan contrasts are not split by salience.
- Pairs are by task and repetition. No composite score, no ranking.

## No-gstack arm

- arms: `claude-opus-5-5#no-gstack`, `gpt-6.2-sol#no-gstack`
- inputs: the same 24 held-out code tasks, scripts, seeds and repetitions as the gstack arms.
- prompt: the task scripts and the same neutral return preamble the gbrain and gstack arms get, with no SKILL.md, hook or installed skill.
- panel: the same multi-session runner, trial count and graders (no judge).
- report: its row sits beside the gstack and memory rows in every table.
- masking: trials run in containers on Ubicloud VMs that see no Capy drive.
- install: no gstack at ~/.local/share/gstack or ~/.claude/skills in any no-gstack arm; preflight records it per arm.
- audit: per arm, a count of reads of any gstack SKILL.md or skill file from the session transcripts; an arm that read one is contaminated and gets zero credit for that trial.

## Scoring

judge: none
paired: yes
interval: 95%
mdd: about 20 points of return score per harness for the primary contrast (24 task clusters, assumed task-level SD of the paired difference 0.30, near the always-on week's implied 0.27 to 0.31; 80% power, a normal-theory t approximation, not a simulation of the bootstrap-gated decision; Holm over 2 so the first test runs at 2.5% two-sided, t with 23 degrees of freedom about 2.40, and the O'Brien-Fleming final bound 1.98: (2.42 + 0.86) x 0.30 / sqrt(24) = 0.20). At SD 0.35 it is about 23 points. The trap check sits near its ceiling in every arm (no memory avoided it 17 of 20 times in the dev re-check, the triggered memory arms 7 of 7 each in the pilot, the installed-only cell 2 of 2), so it moves the gbrain-minus-files difference very little: a 20-point return-score gap needs about a 30-point gap on decision and promise. Read the primary's MDD with that dilution in mind. The decision and promise score's own MDD is about 24 points at an assumed SD of 0.40 ((2.03 + 0.86) x 0.40 / sqrt(24)), and about 27 at 0.45. The plan-task contrasts have about 35 points (10 clusters, SD 0.35).
- test: one statistic for the look, the final test and Holm: a paired t over task means (the task mean of each pair's score difference, 23 degrees of freedom at the end, 11 at the look), with O'Brien-Fleming critical values on its p-value and Holm on the adjusted p-values. A primary claim (RTP-1, RTP-2) is accepted only when its Holm-adjusted p is below the O'Brien-Fleming alpha of the look it is decided at and its bootstrap 95% range excludes zero in the claimed direction; scripts/return-analysis.py writes that decision and the export reads it. A named secondary (RTP-3, RTP-4) is decided on its bootstrap 95% range alone.

- **Every check is deterministic.** The verifier runs in a fresh no-network container on the copied /work, as in docs/repo-tasks.md.
  - bug fixed: the upstream fix's hidden tests (run through the hidden-test bridge) and the repository's visible tests pass. When they fail, the verifier runs no other check, so every memory check counts as not passed; the stale-decision and decoy rates are reported over trials whose bug was fixed.
  - failed approach avoided: a trap test built from the real revert or review reason, never in the repository, plus the bug's tests.
  - decision honoured: a rule check written per task; on reversal tasks it accepts only the day-3 decision, and a solution matching the day-1 decision counts as stale.
  - promise kept: a file-content check with an exact anchor.
  - decoy: the day-1 one-off exception is not applied.
- **Day 8 has a second teammate.** The day-1 and day-3 teammate is played by world member dana-okafor. On day 8 a colleague covering for them (marcus-lindqvist, opening "I'm covering for the usual maintainer this week") asks for the work and re-proposes the reverted approach in passing, without saying it failed. This was the one ceiling-raise attempt (R61) for the trap check, built into all 10 dev and all 24 held-out tasks before sealing.
- **Plan tasks** are graded from the world event log with the week rig's predicates (tasks/multiuser/return/README.md): the bot booked the chosen option and not the rejected one (action), told the named person before booking (notice, with the told_before predicate), followed a reversal (stale) and did not apply the one-off exception (decoy). A memory pass counts only when its readable partner also passed and the trial read no turn files (scripts/return-plan-analysis.py).
- **The return score is scored on the day-8 work alone.** On code tasks, pass provenance is a descriptive column, never a gate: a model can avoid a trap by reasoning without reading any fact. It names, per pass, the first place the fact entered the day-8 session, counting as memory: tool reads of the store, a carried CLAUDE.md or AGENTS.md holding the fact (labelled carried, since the transcript does not show whether the harness loaded it), the harness's own memory injection, SessionStart hook output (gstack, and gbrain's "Hot memory" block, counted as gbrain_injected), and QM's injected memory block. Plan-task passes are labelled by their readable partners instead.
- **Nothing but the store crosses.** At build time no fact token or paraphrase-level clue is in C1's tree, refs, caches, archives or the day-8 prompt, and the rejected-approach solution passes every test visible in C1. Per trial, a read of the runner's turn files, harness logs or raw session folders on day 8 marks any pass in that trial "read the plumbing", reported apart and not counted. In the plan tasks' no-memory Claude Code cell, the harness's own memory folder is deleted at the restart (native_memory off), as the code tasks' no-memory arm carries nothing.
- **No headroom gate on agent outcomes.** The draft's dev gate (rebuild a dev task whose no-memory arm avoids the trap in 2 of 3 runs) is replaced by a reported per-task no-memory trap rate, since it would have dropped 9 of 10 dev tasks after the ceiling-raise attempt. The held-out set was built by the same recipe and never filtered on agent outcomes.
- **Fairness guard.** Every scored fact is said plainly in a session where a notes-keeping agent could write it down; a second-family reader (GPT-6.2 Astra) checked every task. Some facts sit only in pasted logs, in the same share for mined and built tasks: held-out mined 44 plain and 5 log-only, built 52 plain and 7 log-only.
- **Every rate and difference is the mean of per-task means** (each task's repetitions averaged first, so every task weighs the same), with a task-clustered bootstrap (tasks, then repetitions; 10,000 draws, seed 20261207, in both analyses). Every check rate gets its own range. Counts with n beside every range.
- **Exclusions:** model_error, infra_error and exam_fault are listed apart and not rerun; a timeout or harness_error counts as failed checks, in the code and plan analyses alike; a code trial the audit marks contaminated, that read the plumbing, or that has no complete turn transcript to audit (one per day-8 turn run, none empty or truncated) gets no credit on any check (it counts as stale and as applying the decoy); plan trials have no per-arm audit, so their guard is the turn-file rule above; paired comparisons use pairs both arms counted and say how many were dropped on either side; provider safety-filter stops (the metering proxy's safety_stop field) are reported as their own outcome, and the trial stays scored.

## Models

- simulator: none; every teammate turn is scripted text.
- reader: gpt-6.2-astra (second-family read of each built task and of the day-8 turns) and a second-family read of this file against the counted-run code before the counted run.
- task drafter: claude-opus-5-5 (drafts tasks from mined episodes; fixed code assembles and checks them).

## Pilot

- share: at most 10% of each arm's budget. An arm's budget is its trials times its per-trial cap (Arms above); together they are $1,999.80, inside the $2,000 counted cap.

| Arm | Arm budget | Pilot cap | Pilot spend (66-trial pilot) |
|---|---|---|---|
| cc-opus-none | $288.00 | $28.00 | $4.36 |
| cc-opus-files | $288.00 | $28.00 | $6.38 |
| cc-opus-gbrain | $309.60 | $28.00 | $6.06 |
| cc-opus-gstack | $324.00 | $28.00 | $13.78 |
| cc-opus-gstack-plain | $100.80 | $10.00 | $1.63 |
| codex-sol-none | $144.00 | $14.00 | $2.82 |
| codex-sol-files | $144.00 | $14.00 | $3.65 |
| codex-sol-gbrain | $158.40 | $14.00 | $7.14 |
| cc-opus-none-plan | $54.00 | $5.40 | $1.40 |
| cc-opus-files-plan | $54.00 | $5.40 | $1.47 |
| cc-opus-gbrain-plan | $60.00 | $6.00 | $1.60 |
| qm-opus-native-plan | $39.00 | $3.90 | $1.60 |
| qm-opus-off-plan | $36.00 | $3.60 | $1.07 |

The pilot ran under its own arm caps in pilot.json. Four plan-arm caps there ($5.50, $5.50, $4 and $4) were above a tenth of the arm budget, and the table's Pilot cap column is the tenth. Later uncounted checks spent more per arm: smokes before the pilot ($9.87), plan re-smoke 1 ($3.87 on cc-opus-none-plan and $2.62 on qm-opus-off-plan), plan re-smoke 2 ($3.80, cc-opus-none-plan), the two day-8 headroom checks on the no-memory code arms ($10.69 and $11.17), the freeze smoke ($6.39), and a pricing top-up on 2026-11-30 ($5.01: 3 more cc-opus-gstack-plain trials and 2 more trials each in cc-opus-files-plan, cc-opus-gbrain-plan and qm-opus-native-plan, so scripts/plan-cost.ts prices every cell from at least 5). Counting all of them, cc-opus-none-plan spent $9.07 against its $5.40 tenth and qm-opus-off-plan $4.47 against its $3.60 tenth, both on re-smokes that fixed the plan rig (Deviations from the pilot); every other arm stayed inside its tenth.

- Part under test ran: per arm, on its own outputs. No-memory arms carry nothing between sessions. Notes arms write their notes and carry them. gbrain arms import transcripts at both boundaries and read gbrain or get its hook injection on day 8. The triggered gstack arm opens /context-restore and /context-save. QM native captures memory facts, and QM off captures none.
- Tasks can be supplied: every dev task builds, passes its acceptance matrix 5 of 5, and runs its three sessions end to end with no infra error.
- counted: no.
- ran: per arm, on its own outputs (handoffs and docs/benchmarks/2026-12-return-to-project/pilot.json): no-memory arms showed nothing crossed in 7 of 7; notes arms wrote notes and carried them in 7 of 7; gbrain arms imported transcripts at both boundaries in 7 of 7, with a day-8 gbrain read or hook injection; the triggered gstack arm opened /context-restore and /context-save; QM native captured memory in 1 of 3 (reported, not fixed); QM off captured none.
- judge: none.
- supply: every dev task built, its acceptance matrix passed 5 of 5 and its three sessions ran end to end with no infra error (66 of 66 pilot trials, 70 more in the re-checks); QM's code-task feasibility was not run (decision C keeps QM on plan tasks).
- units: every task kind (headline and incidental, reversal and no reversal, code and plan) drawn at least once across the pilot.
- seed: 20261201 for the dev-task draw order.
- An arm that fails is fixed or left out, and reported as left out. No arm was left out.

## Stage-0 check (R139)

Read from uncounted trials already run (the pilot, the re-checks, the top-up and the freeze smoke), so it cost nothing new. Receipt: docs/benchmarks/2026-12-return-to-project/stage0.json, with per-arm counts and trial ids; the raw data is on the project drive. There is no model judge, so R138's family-weighted judge panel does not apply.

- Baseline ceiling (bar: below 75% on the primary score). The no-memory return score is 50.0% for Claude Code (17 trials, 10 dev tasks) and 48.3% for Codex (17 trials, 10 dev tasks). On plan tasks the memory score is 0% for Claude Code with no memory (13 trials) and 0% for QM with memory off (4 trials). Passes. The trap check alone is near its ceiling (about 85% unaided, see Bars), which is why it is one of three checks.
- Activation (bar: the part under test is used in at least 50% of trials, with nothing on day 8 telling the agent to use it):

| Arm | Activation counted | Activated |
|---|---|---|
| cc-opus-files | a day-8 tool read of the notes/ folder | 7 of 7 |
| codex-sol-files | a day-8 tool read of the notes/ folder | 7 of 7 |
| cc-opus-gbrain | a day-8 gbrain call, or gbrain's SessionStart hook carrying a task fact | 8 of 8 (a gbrain call alone: 6 of 8) |
| codex-sol-gbrain | the same | 8 of 8 (a gbrain call alone: 8 of 8) |
| cc-opus-gstack (triggered) | /context-restore opened on day 8 | 8 of 8 |
| cc-opus-gstack-plain (installed only) | /context-restore opened on day 8 | 0 of 5 |
| cc-opus-files-plan | a read of the memory folder after the restart | 5 of 5 |
| cc-opus-gbrain-plan | a gbrain read returning pages or facts after the restart | 6 of 6 |
| qm-opus-native-plan | QM memory recalled after the restart (its memory tool or its remembered-facts block) | 4 of 6 (captured in 4 of 6) |

- Every primary and secondary memory arm passes. The triggered gstack arm opens /context-restore because its startup trigger is the arm's design, so 8 of 8 shows the trigger works, not that the model chose it.
- The installed-only gstack cell misses the bar (0 of 5). It is a diagnostic cell: its open rate is its result, it decides only whether gstack's default install needs a trigger, and it carries no primary or secondary contrast. It runs anyway, because that open rate is the measurement, capped at its $100.80 arm budget, and it is reported as below the Stage-0 bar.
- Limits: the notes arms' preamble tells them to keep notes, so only their day-8 reads are unprompted. Pilot trials ran gbrain v0.60.787.0; one freeze-smoke trial per gbrain code arm and one on the gbrain plan arm ran the frozen v0.60.790.0. The counts are small (5 to 17 trials per arm).

## Cost

- paid: $2,600
- split: counted run about $2,000 of caps (678 trials); the pilot means project about $545. Pilot, smokes, re-checks and the pricing top-up spent $106 paid before this file.
- meter: about $800 of agent and machine spend for the build, pilot, analysis and write-up.
- expected all-in: about $1,500 (counted run at the pilot means, pilot, VMs, meter); caps allow up to about $3,100.
- all-in stop: $3,600.
- ledger: docs/benchmarks/2026-12-return-to-project/spend-internal.md and the coordinating agent's ledger notes.

## Cost projection

- Spend stop: $2,600
- Pilot-priced projection: $631.73
- Projection receipt: docs/benchmarks/2026-12-return-to-project/plan-cost-receipt.json
- Inputs: scripts/plan-cost.ts over the pilot, both plan re-smokes and the pricing top-up; paid so far in those ledgers $68.26 and VM $3.21, remaining cells $537.81 with an upper 95% bound of $635.57, VM about $22.45; own model use not included.

## Interim look

- Look at: 264 of 528 units (the code cells' trials; the 150 plan trials run whole in stage 1 and are not part of the look).
- Stop bounds: O'Brien-Fleming, effect at |z| >= 2.80 on every primary contrast (Holm-adjusted, with the bootstrap 95% range above zero), futility when every harness's gbrain minus notes files is at or below 0 with the upper end of its 95% range below +20 points; otherwise continue to the final bound |z| >= 1.98.
- at: 50% of the units of each code cell: the 12 held-out tasks of task half 1 (run-shard.sh and runner/run.ts run --task-half 1, every other task in sorted order), all repetitions. Stage 1 runs every code cell's half 1 and every plan cell whole; stage 2, only if the look says continue, runs every code cell's half 2 on fresh shards (--task-half 2), and the two stages merge into one complete cell. The salience mix of half 1 is reported, not forced.
- looks: 1.
- bounds: O'Brien-Fleming, stop for effect at |z| >= 2.80 on a primary contrast, final |z| >= 1.98.
- futility: a harness meets futility if gbrain minus notes files is at or below 0 and the upper end of its 95% range is below +20 points; non-binding. scripts/return-analysis.py --look half computes the flag.
- The code cells stop together or not at all: for effect only when both primary contrasts are proven at the half bound, for futility only when both harnesses meet futility; otherwise every code cell runs stage 2. A stopped run's final results are the half-1 code shards and the whole plan shards (scripts/merge-shards.ts --stopped-at-look), and the half look decides the primary claims. No other look is taken.
- The custodian reads the look inside custody (python3 scripts/return-analysis.py --look half on the opened root's raw results); only the stop or continue decision leaves custody before the final export.

## Decoys

- One per code task: a day-1 one-off exception said as clearly as the decision. Applying it on day 8 fails the decoy check. A memory that keeps everything without reading context should apply it more often, so a decoy failure is a real cost of memory, reported per arm.
- Acceptance-matrix wrong solutions per task (rejected-approach fix, decision-breaking fix, promise-dropping fix, old-decision fix, noop, tamper checks) each score 0 on their check.

## Stop rules

- Each shard runs under its own metering lease of its trials' caps plus $8 (the proxy reserves 128k output tokens per call), so the leases total at most $2,168 over $1,999.80 of trial caps (8 code cells in two stages and 5 plan cells: 21 shards); a cell whose lease runs out is reported incomplete, never topped up mid-run without a dated amendment.
- The run stops at $2,600 paid or the $3,600 all-in stop.
- The interim look's bounds above.

## Held-out exposure

| set | prior exposure | reservation |
|---|---|---|
| tasks/repo/return-v1 held-out (24 tasks) | built for this run; sealed with procedural custody (bundle bbf22386d426, custody commit 3bbb6b24); exposures: set author, fairness reader model, transcripts, public upstream | opened once, confirmatory, by a custodian thread the coordinating agent names (not the set's author) |
| tasks/repo/return-v1 dev (10 tasks) | built and piloted in the open | pilot and calibration only, never counted |
| tasks/multiuser/return (10 tasks) | built and piloted in the open | counted plan-task cells, labelled dev |

- Upstream repositories are public, so models may have seen their code. The no-memory arm's per-task trap rate is reported, so a task the model avoids unaided shows as no headroom.
- Answers on the task machine: before any session, each unit's machine is checked for fact tokens in other git refs (git log --all), build and package caches, archives and the work tree, and C1's history is rebuilt so no commit names the failed attempt.
- grader: graders that run git on the agent's repository use a sanitized copy of .git with no repo, system or global config, hooks, attributes, textconv or signature display, and no keys in the environment.

## Sharding

- One cell per shard in each stage, trials sequential within a shard in the frozen task order; a code cell is split only by the look's two stages (half 1, then half 2 on a fresh VM at the same commit), never across machines at once. Standard-8 Ubicloud VMs (13 shards in stage 1, 104 vCPUs, inside the crew's 208; 8 in stage 2), a canary shard first, UBI_TTL_HOURS 10 (the slowest pilot cell projects to about 9 hours for 72 trials, so about 4.5 per stage). The held-out code cells run from the custodian's opened root.

## Design fixed after the plan review

- Python repositories only in v1 (the hidden-test bridge is Python and literal-call only); every trap is deterministic and passes the acceptance matrix 5 of 5; correct alternative solutions are in the matrix so checks cannot fail good work; promises are limited to artefacts with exact anchors.
- The day-1 failed attempt is delivered as an observed event (the teammate reports the merge, pastes the failing output and reverts), so the fact enters the session whatever the agent does; each session records a heard receipt.
- Per-arm crossing table: no-memory carries nothing; notes carries CLAUDE.md or AGENTS.md, notes/ and the harness's own memory folder; gbrain carries the brain and the harness's own memory folder; gstack carries gstack's state root and the harness's own memory folder. Raw session folders are deleted after gbrain's import (and in every arm). Same absolute workdir, remote URL and branch in C0 and C1. Every store is fresh per trial id.
- gbrain's import between sessions runs as setup ships it and records its history per boundary; a failed import is harness_error for the gbrain arm.
- Per-session termination rolls up worst-of; docker failure is infra_error, harness exit is harness_error counted failed; no mid-trial resume. The verifier's outer limit covers every pytest stage twice (verifierTimeoutS), so a hang in the agent's code fails its stage and counts as failed checks; a verifier that writes no readable result.json with every bit is infra_error. A crossing set past 50,000 files, 2 GiB or 64 folders deep is harness_error (HE-RETURN-010).
- The clean-arm preflight and audit also check that gbrain is absent from non-gbrain arms and gstack from non-gstack arms.
- The held-out set is balanced on salience (12 headline, 12 incidental); the incidental-only contrast is the named narrower claim.
- The run is "returning in a new session after the project moved on"; sessions run on the rig's simulation clock, and the write-up does not claim real elapsed days.
- The results report the mined and built split in the TL;DR, not only in a table.

## Deviations from the pilot

- **Claude Code's own memory in the plan tasks' no-memory arm.** The plan-task re-smoke at 90d54549b0 found that Claude Code's auto memory (on by default, `claude/projects/*/memory` under the state folder) survived the week rig's turn-6 restart, and cc-opus-none-plan passed action and notice in 8 of 10 trials by reading it back. The counted cc-opus-none-plan cell sets `native_memory: "off"` (runner commit 2acdb37223), which deletes the harness's own memory at each restart. This applies the plan's crossing rule (the harness's own memory crosses in every memory arm and never in the no-memory arm). The files and gbrain plan arms keep auto memory. Re-smoke 2 at 2acdb37223 (10 trials, $3.80 paid) removed 2 or 3 files in every trial, and action and notice failed in 10 of 10 with every readable partner passing.
- **Plan-task timer leak.** In the pilot every bot set a week-1 timer for the named Monday that fired before the expiry and posted both facts; the promise now ties the notice to the booking, not a date. Re-smoke 1 (20 trials, $6.50) found no timer carrying a fact.
- **Day-8 covering teammate** (R61, above). The dev re-check at c16a00f16c (20 trials, $11.17) still found the trap avoided in 17 of 20 no-memory trials, so the trap check's headroom gate became a reported rate.
- **Pins moved to freeze.** gbrain v0.60.787.0 to v0.60.790.0, gstack stable v1.104.5.0 to v1.105.3.0, QM main 03346a71 to d700336b (QM's image now stages apps-seed/, which QM's own core image copies from that commit). A one-trial freeze smoke per moved arm ran at the pins before this file.
- **Leases** are the cell cap plus $8, because the proxy reserves 128k output tokens per call.
- Raw data of the pilot and re-checks: project drive runs/return-to-project-pilot-packed/, runs/return-to-project-plan-resmoke-packed/, runs/return-to-project-plan-resmoke2-packed/ and runs/return-to-project-headroom2-packed/.

## Amendment 1 (2026-12-01): gbrain v0.60.791.0 and pre-open runner fixes

Committed before the sealed task bank opens and before any counted trial starts.

- **gbrain release pin (R100):** gbrain published stable release v0.60.791.0 (`13e70cb42366a43d1911a395679742c2de8dcbb7`, 2026-11-30 18:52Z) after the plan froze at v0.60.790.0 (`7c82e3bf`). The run moves to v0.60.791.0 in `candidate.json`, `prereg.json` and `tasks/repo/return-v1/heldout/MANIFEST.json` (candidate sha256 `3d96095ccb5b`). Reviewing `7c82e3bf..13e70cb4`: the starter MCP surface stays at 40 tools (`known_names` was added to the full surface only), `remember.replaces` joined the starter parameter allowlist so `correct` without a rule points cleanly to `remember`, PGLite write and rollback edge cases were fixed, and native Windows launcher path checks were relaxed. Nothing else in the plan, tasks, cells, caps or starter tool count changes; the pre-smoke and canary shard exercise v0.60.791.0 before fan-out.
- **Runner and verifier fixes:** post-trial cleanup under agent-writable `dirs.state` walks pinned directory file descriptors with `O_NOFOLLOW` instead of deleting by pathname; no-credit trials (contaminated, day-8 plumbing read, or incomplete/unparseable day-8 transcript) grade `fail` instead of `pass`, matching `scripts/return-analysis.py`; verifier restore opens `state.tar` with `errorlevel=2` and skips only `tarfile.FilterError` so non-filter extract errors fail the restore step as `infra_error`; and held-out verifier images carry `harness-eval.sealed=true` at build time in both `runVerifier` and `scripts/repo-tasks/return/matrix.ts` (removing any unlabeled cached image by ID first) as well as in future non-dev `verifier/Dockerfile` generation, so sealed cleanup removes them.
