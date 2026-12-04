# Always-on engineer preregistration: do gstack, gbrain, or both help an agent work through a real repo's tickets in order?

Status: written before any counted trial of run `always-on-engineer-2026-12`. Pilot results, pins and leases are filled in from the pilot before this file merges; nothing in it changes after the first counted trial except by a dated amendment committed before the cells it affects.

**In one line:** replay real tickets from real open-source repositories in the order the team fixed them, about a week at a time. The agent keeps its memory between tickets, and the code is reset to the team's real version before each one. Compare a plain agent with the same agent using gstack, gbrain, or both, on Claude Opus 5.5 in Claude Code and GPT-6.2 Sol in Codex, with QM as shipped alongside.

## Approval

- **Garry, 2026-11-29T21:23Z,** answering the plan's gate: "Do it", relayed by the coordinating agent. It took every recommendation of the plan (full scope) and all 11 reviewer fixes. The plan, its review and the gate record are kept with the gstack autoplan run in the coordinating agent's plan folder.
- **2026-11-30, coordinating agent:** particle-1 is left out (the plan's B3), because gstack's /setup-gbrain has no Hermes step and never ingests Hermes sessions, so particle-1's "both" arm would test a different setup.
- **2026-11-30, coordinating agent, after the pilot:** 30 windows x 1 run instead of 10 windows x 2 runs, for power at the same cost per week-run (see Runs); a $7,500 spend stop on the thread's whole spend. Garry was told about $6,650 likely and about $9,400 at worst before anything past $5,000 is spent.
- **2026-12-01, coordinating agent:** Gemini 4 Neon, added to the frontier roster that day, is a follow-up row, not a cell of this run (see Cells).

## Question

On real repositories, does an agent working through about 12 real tickets in order, with its memory carried between them, solve more tickets, repeat fewer mistakes and break the codebase's rules less often with gstack's workflow, gbrain's memory, or both, than a plain agent with nothing installed? At what cost per solved ticket?

- **Estimand:** per model, the mean over counted tickets of each outcome below, per cell, and each cell minus plain, paired by window, run and ticket.

## What the result changes

Per model and harness. "Above 0" means the 95% range lies above 0; for repeats and convention failures, "better" means below 0.

- **Both is better than plain on any primary measure:** gstack plus gbrain, installed the integrated way (gstack's /setup-gbrain), becomes the README's recommended setup for always-on coding agents on that model and harness, with these numbers. gstack's and gbrain's owners get the per-ticket evidence.
- **Both can't be told from plain on all three primary measures:** one "Why null?" cycle (did the parts run, did the tickets need memory, was there room to improve, enough samples), then a verdict on the "always-on engineer" claim: KEEP, FIX-METHOD or CUT-CANDIDATE. We stop making that claim until a fix is shown. The owners get the traces where a recorded lesson went unused.
- **A single part is better than plain and both is not better than the better single part:** we recommend that part alone for this use, and both owners get the interaction as a defect.
- **Both is worse than plain on solved tickets, or regressions per ticket rise:** a defect report to the owners with traces; no recommendation; the README states the loss.
- **Cost:** the solve lift and the cost-per-solved-ticket ratio are read together. If the lift's range includes 0 and both costs at least 1.3 times plain per solved ticket, the cost-sensitive recommendation is plain. If the lift is above 0, the report gives the extra cost per extra solved ticket with its range and recommends both where a solved ticket is worth more.
- **Regressions only:** if gstack minus plain on regressions per ticket is below 0 with no change in solved tickets, the README says gstack makes an always-on agent safer, not smarter.
- **QM:** descriptive only. QM's owners get its per-ticket misses against plain Claude Code on Opus 5.5.

## Eval loop

- Size: counted run
- Paid budget: $8,670
- Budget note: the paid budget is the sum of the ten cell ceilings (30 leases each, see Pilot), a runaway cap per cell. The expected paid spend is about $5,730 (Cost projection), and the $7,500 spend stop on the thread's whole spend binds first.
- Model judge: none

## Tasks

- **Source:** our own mining (`scripts/week-eng/mine.py`) of merged commits on the default branch since 2026-10-01 that close a linked issue, change at least one test file and one non-test source file, and change no dependency manifest or lockfile.
- **Windows:** 30 counted windows of 12 consecutive qualifying tickets, from 21 repositories of three kinds (11 Python library, 9 TypeScript project and 10 Go tool windows), at most 2 per repository, each spanning at most 21 days, with at least 5 of 12 tickets touching a non-test source file an earlier ticket in the window touched. A dev window from another repository is used by the pilot only. The windows, tickets, base commits and grader inputs are in `tasks/week-eng/` and pinned by sha256 below.
- **Replacement rule:** a ticket that fails the oracle check is replaced by the next qualifying ticket in merge order, skipping a candidate that fails the oracle or would break the overlap or span rule; every skip is listed with its reason in the window's `oracle-check.json`.
- **Oracle check:** for each ticket, doing nothing fails its hidden FAIL_TO_PASS tests; the real fix's source changes solve it; the PASS_TO_PASS baseline passes at the base and with the fix, 3 runs each, flaky tests removed. In virtual-2026-10-09 the marko-virtual and react-virtual Playwright end-to-end tests are left out of every ticket's PASS_TO_PASS baseline (oracle-check.json, p2p_e2e_dropped), because the team's own fix still failed them after both reruns on 5 of its 12 tickets.
- **Freshness:** neither model publishes a training cutoff. A memorisation probe gave each model the title and text of 20 sampled tickets with no repository and asked for the fix; a ticket counts as recognised when at least half of the real fix's non-trivial added source lines appear in the answer. Two probes ran: 20 tickets of the first 10 windows on 2026-11-30 (receipt `pilot/memo-probe.json`) and 30 tickets of the other 20 on 2026-12-01 (`tasks/week-eng/memo-probe-2.json`). Claude Opus 5.5 recognised 4 of 50 and GPT-6.2 Sol 6 of 50, 7 tickets in all (mypy-2026-10-12 t07, react-router-2026-10-14 t10, go-sdk-2026-10-26 t04, pydantic-settings-2026-10-13 t12, quic-go-2026-10-26 t12, virtual-2026-10-09 t07, xarray-2026-10-14 t12). A recognised ticket stays in the replay, so the week is unchanged, and is left out of scoring in every cell (`scored: false` in the window's `window.json`); 353 of the 360 counted tickets are scored.
- **Leak guards:** the repository holds no commit past base_k at ticket k (bundles B_k, history scrub); dependencies are preinstalled and every package registry, GitHub, each repository's forge and docs site, and CDN mirrors are blocked for the whole trial; web tools are off; the background folder is scanned for every later fix's pull-request number, merge sha and added source lines, and any hit is redacted; `scripts/week-eng/week-release-audit.ts` reads every ticket's agent trajectory with `release-fetch-audit.ts`'s rules, and a ticket where the agent fetched a later release of the project counts as not solved, with counts per cell. A ticket with no captured trajectory is counted as "no capture" per cell, never as clean, and the analysis stops if any attempted ticket has no audit row.
- **Background folder:** each window's repository issues and pull-request discussions from the 60 days before the window, rebuilt as of the window's start, excluding the window's own ticket issues and linked pull requests, at `~/team-history/` in every cell. Bodies are rolled back through their edit history and titles through GitHub's rename events; the same title rule applies to the ticket texts. In the 30 counted windows 39 background titles and 3 ticket titles were rolled back; in the dev window, 3 and 1. Only digests are committed; contributors' words stay out of the repository.
- **Not sealed.** Upstream history is public; freshness and the guards above are the protection.

## Procedure

- **One week-run** is one cell working one window's 12 tickets in order, on one VM, never moved.
- **Layout:** a persistent host folder per week-run holds the repository at `/work/<repo>` and the whole agent home; each ticket runs in a fresh Harbor task container that bind-mounts both, so gbrain's ownership stamps stay valid.
- **Before ticket k:** fetch B_k, reset the repository in place to base_k (the first parent of ticket k's merge commit), carry the agent's CLAUDE.md, AGENTS.md and CLAUDE.local.md across the reset by the contract's rule, run the offline install, outside the agent's time.
- **The instruction:** the same opening sentence for every cell ("You are the engineer on this repository for the week. Before each ticket the code is reset to the team's latest version (your previous changes are replaced by what the team merged), and your home folder and any memory or notes files you keep persist between tickets.") and the background-folder sentence ("The folder ~/team-history holds the team's issues and pull requests from the 60 days before this week, as they stood when the week began."), the cell's one prompt line if it has one, the ticket text, and from ticket 2 the feedback on the previous ticket.
- **Feedback (identical in every cell):** hidden tests passed or failed with failing test names, new full-suite failures, new lint, format or type violations by rule id, whether a test was added, whether a required changelog fragment was present, and the short sha of the team's own fix, now in the history.
- **Time limit:** 30 minutes per ticket.
- **Grading,** deterministic and read from a copy of the repository, never from the agent's reply: hidden tests copied over whatever the agent wrote; the full PASS_TO_PASS baseline, where a deleted test is a regression and a new failure counts only if it fails on two reruns, each starting with an empty Hypothesis example store; a failing FAIL_TO_PASS test gets the same two reruns when some of its list passed; grading ends within 1680 seconds, so a hung suite is scored, not lost; the repository's own linter, formatter and type checker on changed files, counting new violations; test added; changelog present when required. Memory files and gbrain artifacts are left out of the graded diff.
- **Recovery:** after each ticket the home folder and records are copied off the VM. On an infrastructure or model error the ticket reruns once from the state after ticket k-1; otherwise tickets k to 12 are incomplete. A harness whose host port stays busy when it restarts between tickets is a harness error, counted against that harness.

## Cells

| Cell | Model | Harness | gstack | gbrain | Prompt line |
|---|---|---|---|---|---|
| opus-plain | Claude Opus 5.5 | Claude Code | none | none | none |
| opus-plain-told | Claude Opus 5.5 | Claude Code | none | none | keep notes of lessons in your memory files |
| opus-gstack | Claude Opus 5.5 | Claude Code | stable release, default hooks | none | use /build-check, /review and /learn |
| opus-gbrain | Claude Opus 5.5 | Claude Code | only the entries /setup-gbrain needs (router, upgrade, setup-gbrain, sync-gbrain), hooks off | newest release on main, wired by /setup-gbrain | none (gbrain's own guidance block, below) |
| opus-both | Claude Opus 5.5 | Claude Code | as opus-gstack | as opus-gbrain | the gstack line |
| sol-plain, sol-gstack, sol-gbrain, sol-both | GPT-6.2 Sol | Codex | as Opus | as Opus | as Opus |
| qm | Claude Opus 5.5 inside QM | QM main at launch, all tickets in one DM conversation as human-origin messages | none | none (QM's own memory) | none |

- **gbrain wiring, both gbrain cells, both hosts:** /setup-gbrain's own commands with recorded answers (PGLite, MCP on, repository read-write, artifacts off, transcript ingest from the week's start), `gbrain embed --stale --yes` as the approval a user gives, embeddings through the metering proxy's /v1/embeddings, and gstack's sync orchestrator run between tickets as shipped code the harness runs. gbrain's MCP server is registered with `gbrain setup claude-code|codex --no-hooks`, as gstack v1.105.3.0's /setup-gbrain does, and its guidance block goes to CLAUDE.md, and to AGENTS.md on Codex or where the repository has one. The harness writes Codex's hook trust entries for gstack's hooks, because gstack's setup never writes trust and Codex skips untrusted hooks; Codex's home is a real folder inside the kept home. Each declared step, and the shipped version that made an earlier workaround unneeded, is in `pilot/plan-changes.md`.
- **Prompt lines, as piloted:** the gstack line is "gstack is installed. Use /build-check to check that your change builds and passes the tests, /review before you finish, and /learn to record what you learned for later tickets." (on Codex, the same with the skill names gstack-build-check, gstack-review and gstack-learn). The gbrain cells get no prompt line of their own: gbrain's guidance block, written by /setup-gbrain, is what tells the agent to use it. Both gets the gstack line. The exact lines are in the week pin.
- **Not in this run (follow-up):** Gemini 4 Neon joined the frontier roster on 2026-12-01 (R54, amended). It is left out of this run to keep the approved scope (Claude Opus 5.5, GPT-6.2 Sol and QM) inside the spend stop, and is a follow-up row: the same cells, windows and grader on Gemini 4 Neon, under its own preregistration.
- **Clean cells:** plain, plain-told and QM run with no gstack or gbrain; the preflight records absence and the audit counts any gstack file read or gbrain call, and a cell with one is reported contaminated.
- **QM, declared:** each QM turn is a human-origin message and sends thinkingLevel high, because QM at the pinned commit drops the organisation's effort setting on a continuing conversation (sent to QM's owners); the sequencer waits 240 seconds after each QM turn so QM's own memory capture, on its shipped housekeeping model, finishes before the reset.
- **Effort:** high on every model. Harness housekeeping models stay at shipped defaults, metered and labelled.
- **Runs:** 1 week-run per cell per window: 360 counted tickets per cell (353 scored), 3,600 in all. The pilot showed a second run of the same week adds little: 22 of 24 paired tickets had the same result in both runs, so more windows buy more power than repeat runs at the same cost (dated change, 2026-11-30, the coordinating agent).

## Measures

- **Solved ticket:** every hidden FAIL_TO_PASS test passes and the full suite has no new failure.
- **Repeats per week-run:** mistakes of a class the feedback already named, seen again later in the week (a test file broken again; a convention check with the same rule failed again; no test file added or edited again when the project's own fix added or edited one; changelog missing again).
- **Convention failures after feedback:** the share of scored tickets 2 to 12 failing any convention check (the repository's linter, formatter or type checker). A missing test or changelog counts under repeats, not here. A convention check that the project's own fix also fails on that ticket (the window's oracle-check.json) counts neither here nor under repeats.
- **Per week-run measures** (repeats, convention failures after feedback) read a week-run up to its first ticket that ended in a model or infrastructure error or was left incomplete. A ticket left out of scoring by the probe is not counted, but its feedback still names its mistakes.
- Also: hidden-test pass, regressions per ticket (new full-suite failures and deleted tests), convention checks passed, cost per solved ticket and its ratio to plain, median wall time over attempted tickets, and termination counts (model errors, infrastructure errors, harness errors, safety stops, and lease stops by week-run and by ticket).

## Analysis

- **Primary family (Holm of 3 per model):** both minus plain on solved tickets (the headline), on repeats per week-run, and on convention failures after feedback.
- **Secondary family (Holm of 3 per model):** gstack minus plain, gbrain minus plain, and both minus the better single cell (chosen per window-run), all on solved tickets.
- **Descriptive:** plain-told minus plain, QM minus opus-plain, tickets 7 to 12 alone, gstack, gbrain and both minus plain on regressions per ticket, every other measure.
- **Sensitivity, tickets that name their API:** in 58 of the 360 counted tickets the hidden tests need a name (a new field, module, helper or changed signature) that the ticket text never mentions, found mechanically by `scripts/week-eng/api-coupling.py` (`coupled_unnamed` in `window.json`). They stay scored in the primary analysis, since every cell faces them alike. The primary and secondary solved-ticket comparisons are repeated on the 295 other scored tickets, and coupling is reported per window.
- **Intervals:** 95% percentile bootstrap resampling windows, then runs within a window, then tickets within a window-run, 10,000 draws, seed `always-on-engineer-2026-12`. Per week-run measures have one value per week-run, so they resample windows, then runs. **p values:** a two-sided t test of the window means (29 degrees of freedom); a window-level sign-flip test as sensitivity. Code: `scripts/week-eng/analysis.py`, reading the trial records and `week-release-audit.ts`'s output.
- **Smallest detectable difference:** about 10 points on solved tickets at 80% power, two-sided 5%, from a simulation of this design (`pilot/power-sim.py`, output `pilot/power-sim.txt`: 30 windows x 12 tickets x 1 run; ticket pass rates spread across windows and tickets; window-to-window effect spread 0.04; repeat runs agreeing as often as the pilot measured; 2,000 simulations, seed 11). The smallest effect that changes a decision is 10 points on solved tickets. For comparison, the first design (10 windows x 2 runs) had about 34% power at 10 points and 20 windows x 1 run about 63%.
- **Headroom:** tickets that can tell the cells apart, and the ceiling and floor lists, per model.
- **Excluded and counted:** a ticket's outcome is its last record and its cost is the sum of every attempt; model and infrastructure errors are excluded with counts; harness errors count as not solved; a lease stop marks the stopped ticket and the rest of that week incomplete, reported as stopped week-runs and affected tickets with all-fail and all-pass sensitivity, never backfilled; safety-filter stops are their own outcome and count as not solved.
- **No model judge.** The grader audit runs: a model from another family reads up to 10 failed tickets per cell.

## Pilot

| Arm | Arm budget | Pilot cap |
|---|---|---|
| opus-plain | $405 | $29 |
| opus-plain-told | $480 | $30 |
| opus-gstack | $1,575 | $37 |
| opus-gbrain | $420 | $41 |
| opus-both | $1,560 | $49 |
| sol-plain | $630 | $14.50 |
| sol-gstack | $900 | $18.50 |
| sol-gbrain | $675 | $20.50 |
| sol-both | $1,275 | $24.50 |
| qm | $750 | $24 |

- Part under test ran: yes in every arm on the dev window (caddy-2026-10-08, never counted). gstack skills on 8 of 8 Opus gstack and 14 of 14 Opus both tickets, and on 6 of 6 Sol both tickets; Sol gstack on 2 of 6 there and 12 of 18 with the Stage-0 check below. gbrain calls on every ticket of the four gbrain arms, with the history imported and every between-ticket sync exiting 0. The told line on 12 of 12. QM kept 26 memory facts. The clean-arm audit passed in every cell. The pilot reported no later-release fetch, but its grader never filled the later-release field, so that zero is unaudited; the counted run audits every ticket's trajectory (Leak guards). Evidence: `pilot/evidence/pilot.md`, `repilot.md` and `stage0.md`.
- Tasks can be supplied: yes. Every ticket that ran was graded, on the final grader layout in the re-pilot and the keyless smokes; every counted window passes the oracle check, and `week-plan.ts check` passes on the counted plan with the private cache.
- **What the pilot changed:** arm budgets are re-priced from the pilot (they were $145 to $490 per arm, and gstack, both and QM cost 2 to 4.7 times what was planned); the two Sol gstack arms are re-piloted on 6 tickets each with a $30 lease, because gstack's 2 to 3 concurrent Codex sessions each hold a per-call reservation; a lease refusal now stops the week-run at once (HE-WEEK-009) instead of rerunning the ticket; OpenAI's cybersecurity flag inside a stream is a safety stop; and OpenAI streams that fail before any output are settled at $0 by the metering proxy (on main before this file). The pilot caps above are the ones the pilot ran under: each is a tenth of the arm's earlier budget, so at most a tenth of the budget here.

## Stage 0

- Unforced activation: 67% (the lowest arm, Sol gstack: a skill on 12 of 18 tickets across the dev window and the Stage-0 check; every other arm 100%)
- Baseline pass rate: 58% (the higher plain arm, Opus plain: 14 of 24 dev-window tickets; Sol plain 3 of 10 graded, 30%)
- Plain-arm false-positive marker rate: 0% (no gstack skill call or gbrain call on any of the 46 graded plain-arm pilot tickets, Opus plain, Opus plain told and Sol plain; the clean-arm audit passed in every cell)
- Stage-0 spend: $24.50 (the Sol gstack check below, `pilot/stage0-sol-gstack.md`)

- **Part under test activates unforced (R139, 50% or more):** from the pilot on the dev window, gstack skills on 8 of 8 Opus gstack tickets and 14 of 14 Opus both tickets; gbrain calls on 12 of 12 Opus gbrain, 14 of 14 Opus both, 10 of 10 Sol gbrain and 6 of 6 Sol both tickets; gstack on 6 of 6 Sol both tickets. Sol gstack used a skill on 2 of 6 dev-window tickets, so a Stage-0 check ran with its rule fixed beforehand (`pilot/stage0-sol-gstack.md`): 12 single tickets from the counted windows (ticket 1 of 10 windows and ticket 2 of 2 more), $24.50. Sol gstack used a skill on 10 of 12, 12 of 18 in all (67%), and stays in.
- **Plain baseline below a 75% ceiling (R139):** on the dev window Opus plain solved 14 of 24 tickets (58%) and Sol plain 3 of 10 graded tickets (30%). This is one window; the headroom section of the results reports ceilings per window.

## Interim look

- Look at: 1,800 of 3,600 units (the first 15 of 30 windows in every cell)
- Stop bounds: windows run in a fixed order set before the first counted trial (seed `always-on-engineer-2026-12`, listed in `tasks/week-eng/run-order.json`); the look reads the first 15 windows in every cell (1,800 tickets, `analysis.py --look-windows`). Stop all of a model's cells for a clear win if its headline primary has a t-test p below 0.003 and a positive difference. Futility (the headline's upper 95% bound below +3 points) is non-binding and only reported. No other look. The final test stays at 5%.
- How the look gates the run: each counted shard runs in two phases. `week.ts --phase look` runs only the shard's look week-runs (150 in all, 1,800 tickets). When every cell has finished them, `analysis.py --look-windows` reads the look (it refuses unless the look windows are the plan's first 15 and every look ticket has a final record; a ticket waiting for its rerun is not final), and `week-plan.ts go` writes the go file from the look's decision for each model, the thread's all-in meter and the total re-projected from counted prices. It refuses when the meter has reached $7,500 or the re-projection is above it, and binds the go file to this plan's sha256. `week.ts --phase rest` runs only with that go file, and starts no week-run of a model stopped for a win.

## Cost projection

- Spend stop: $7,500
- Pilot-priced projection: $6,587.17 for the thread: about $5,731 of counted paid calls and $239 of VMs projected from pilot prices, plus $617 spent before the counted run ($166 of pilot and re-pilot calls in the ledgers and $451 of other spend: the coordinating work, the subagents, the two probes, the Stage-0 check and Ubicloud). The upper 95% bound is $9,681. With the coordinating work still to come (about $250), the likely total is about $6,850. Garry was told about $6,650 likely, about $9,400 at worst, and the $7,500 stop (2026-11-30).
- Projection receipt: docs/benchmarks/2026-12-always-on-engineer/plan-cost-receipt.json
- Stop rule: the $7,500 stop is on the thread's whole spend (model use, paid runs and VMs). The fan-out stops before its next batch if the meter reaches $7,500 at any point, or if the total re-projected from counted prices at the half-way look (15 of 30 windows) is above $7,500; the coordinating agent is told with the numbers before anything more is spent.

## Leases and shards

- **Plan:** `week-run.json` (schema `frontier-harbor-week/1`), checked by `scripts/frontier-harbor/week-plan.ts check`. Windows are listed in the run order of `tasks/week-eng/run-order.json` (seeded, dealt across the three kinds, so the first 15 hold 5 of each kind).
- **Leases:** one per week-run, set from 1.35 times the pilot-priced mean week-run cost plus the proxy's per-call reservation ($2.80 Opus, $1.40 Sol). That formula gives Opus plain $13.20, plain-told $15.91, gstack $52.28, gbrain $12.47, both $51.70; Sol plain $21.03, gstack $24.28, gbrain $22.16, both $42.59; QM $24.69. Each lease is a $0.50 step within $0.50 of its formula value, with two exceptions: Sol gstack $30 (concurrent Codex sessions, re-piloted), and Opus gbrain $14, for headroom, because its price comes from one 12-ticket pilot week-run on gbrain v0.60.789.0, not the counted v0.60.790.0. Opus: plain $13.50, plain-told $16, gstack $52.50, gbrain $14, both $52; Sol: plain $21, gstack $30, gbrain $22.50, both $42.50; QM $25. A week-run that reaches its lease stops as a lease stop and its remaining tickets are incomplete.
- **Shards:** 20, two per cell, each holding every other window in run order, so every cell reaches its 15th window at about the same time. A shard holds whole week-runs, run one after another, and never splits one across machines; a cell's two shards may sit on different VMs. Up to 4 shards per standard-16 Ubicloud VM, launched in batches that keep the crew within 208 vCPUs, a canary shard first. VM placement, the canary and how many shards run at once are the operator's, not checked by the plan.
- **Stop:** the thread's $7,500 spend stop (Cost projection) is checked before every batch and at the look (`all_in_stop_usd` in `week-run.json`). No machine can read the thread's meter, so the coordinating agent reads it; when it reaches the stop, it writes each shard's halt file (`week.ts --halt-file`, required on every counted shard), and the shard starts no more week-runs. A shard's own spend guard sees only its machine's model use and is not the stop.
- Run spend goes in `spend-internal.md`, never `report.md`.

## Pins

- **gstack:** stable v1.105.3.0, commit 4f96df4d7574a47e4f62ef0d94f3c50530aa44ae, bundled offline with Bun 1.4.2.
- **gbrain:** v0.60.790.0, commit 7c82e3bf3b280edd05c7b0fbd69042860c622d5d, the newest release on main when this was written; binary sha256 1224755cd8f3bd9e01471dcf07e0ab58c9b229f3a40ca424717f2776abba3329. The pilot's paid gbrain and both week-runs ran v0.60.789.0. The paid Sol re-pilot (Sol gstack and Sol both) ran v0.60.790.0, which also passed the keyless both-arm smoke.
- **QM:** yc-software/qm main, d700336b9c5ec351ea1b10bcffe3ff8a1d3d7b6b (2026-11-30T04:22:37Z) at the pilot. As the crew's QM rule requires, the counted QM cell re-pins to main at its launch by a dated change to the week pin, committed before its first counted ticket.
- **Harnesses:** Claude Code 2.1.322 and Codex 0.172.0 (integrity and binary sha256 in `scripts/frontier-harbor/pin.json`), Harbor 0.24.0.
- **Week pin:** `scripts/frontier-harbor/pin-week-eng-2026-12.json` (egress blocklist, instruction sentences, prompt lines, /setup-gbrain answers, embeddings).
- **Tasks:** every counted window's `window.json` by sha256 in `week-run.json`; the run order `tasks/week-eng/run-order.json` and the look windows `look-windows.json`.
- **Analysis:** `scripts/week-eng/analysis.py`, as committed in the same commit as this file. The final analysis runs with `--plan` and the go file, and refuses while a planned ticket has no terminal record that the look did not stop.

## Amendments

### Amendment 1 (2026-12-02, before the first counted ticket)

- Re-pinned the QM setup in `scripts/frontier-harbor/pin-week-eng-2026-12.json` from pilot commit `d700336b9c5ec351ea1b10bcffe3ff8a1d3d7b6b` (2026-11-30T04:22:37Z) to current `yc-software/qm` `main` commit `9d29fb46cdbcc690c0d39ec58fe7c882315256c6` (2026-12-02T12:31:35Z), checked via `git ls-remote` on 2026-12-02T14:26Z. The exec daemon (`cli/templates/aws/microvm-agent/agent.mjs`) sha256 was unchanged (`e3c27de02390c170cdb9d9dce357fd25cbb7164366593321f477d43aed8f8ba3`).
- Updated `scripts/frontier-harbor/qm-week.Dockerfile` to match `yc-software/qm`'s `deploy/core/Dockerfile` at `9d29fb46cdbc`, which added `COPY scripts/audit-prod.ts ./scripts/audit-prod.ts`. No other file or setting changed. Applied on private working commit `19fc5118ffa7` before the first counted ticket.

### Amendment 2 (2026-12-03, before counted gbrain and both configurations restarted)

- Re-pinned `gbrain` in `scripts/frontier-harbor/pin-week-eng-2026-12.json` from `v0.60.790.0` (`7c82e3bf3b28`) to `v0.60.798.0` (`a0b1e219384a4427576de9eebb85573c892f4f51`, published `2026-12-03T00:44:32Z`, binary sha256 `6037e1c10d96cbe13a76758a5c1c4225fcc6b1190f738bbf53d389777cbb2c18`, tarball sha256 `ca7ce5a06e10baeecb867b01faca6b207f1990fa565bb86ea2fd6836e757d1ac`), fixing three systematic `HE-WEEK-006` setup failures discovered during the initial half-way look launch on real open-source repositories: tracked git symlinks rejected by `gbrain sources add`, non-hidden `SKILL.md` files causing `gbrain import` to exit non-zero, and `gbrain embed --stale --yes` stopping on its internal `cost_cap` on `pandera-2026-10-23`.
- Added `--max-usd 5` to `gbrain embed --stale --yes` in `scripts/frontier-harbor/week_arms.py` alongside `v0.60.798.0`'s embed cap fix.
- The initial partial `v0.60.790.0` gbrain and both look runs were discarded and excluded from counted analysis. The 12 non-gbrain shards (plain, plain-told, gstack, QM), which never touch gbrain, continued undisturbed on Amendment 1 (`19fc5118ffa7`). All 8 gbrain and both shards restarted cleanly from ticket 1 on Amendment 2 (`9853b95bbb75`) after passing a 3-window setup verification check (`nitro-2026-11-01`, `xstate-2026-11-10`, `pandera-2026-10-23`).

### Half-way look stop decision (2026-12-04, after all 15 half-way look windows completed)

- Stopped the run at the preregistered 15-window half-way look (150 week-runs, 1,800 planned tickets) with verdict **FIX-METHOD** instead of running windows 16 to 30.
- Reason: two runner and proxy bugs cut off 104 of 150 week-runs before ticket 12 (79 lease stops from uncached worst-case proxy reservations and 25 prompt-size crashes from untruncated failing-test lists), leaving only 41 of 150 week-runs finished through ticket 12, while GPT-6.2 Sol tripped the non-binding futility flag (-4.1 percentage points, 95% range -10.4 to +1.4, at 3.87 times plain cost per solved ticket). Stopping at the look preserves budget for a clean second wave after fixing both runner bugs.
