# harness-evals

**Which AI agent harness should you use with a frontier model, and which prompt, memory, and context patterns actually hold up under measurement?** A harness is the program wrapped around a model: its system prompt, tools, context management, and memory (Claude Code, Codex, OpenClaw, Hermes Agent, Pi, and QM). We hold the model and tasks fixed, grade real world state and event logs rather than self-reported replies, and report 95% clustered bootstrap intervals (clustered by task or repository per study) and sample sizes for every headline comparison.

**Explore:** **[Interactive Pareto Scoreboard](https://garrytan.github.io/g-harness-evals/)** · **[Copy-Paste Recipes](docs/recipes/README.md)** · **[Harness Anatomy Teardowns](docs/harness-anatomy/README.md)** · **[Full Scoreboard](docs/scoreboard.md)** · **[All Reports](docs/reports-index.md)**

**Every harness in the rankings below is a plain install, with no gstack and no gbrain added.** gstack (workflow skills for coding agents) and gbrain (shared agent memory) are Garry Tan's own projects, tested separately [below](#gstack-and-gbrain).

## What actually works today

Five verified findings from our November and December 2026 frontier evaluations, plus the core harness cost lesson:

1. **Plain project notes beat no memory by over 40 points when returning to a repository.** Keeping dated decisions, failed approaches, promises, and open work in `CLAUDE.md` or `AGENTS.md` plus `notes/` lifted returning coding agents by **+43.5 points** [+33.3, +53.7] in Codex with GPT-6.2 Sol (84.7% vs 41.2%, n = 72 pairs) and **+41.2 points** [+28.2, +53.2] in Claude Code with Opus 5.5 (78.7% vs 37.5%, n = 72 pairs, alongside Claude Code's built-in auto-memory) ([report](docs/benchmarks/2026-12-return-to-project/report.md), [recipe](docs/recipes/project-memory-notes.md)).
2. **A 9-line plain owner identity card lifts owner recall.** Naming the owner's aliases, emails, phones, and chat handles in the agent's instructions lifted owner fact recall by **+9.9 points** [+6.0, +13.7] pooled across Opus 5.5 setups (Holm p = 0.0010), led by **+27.3 points** on Claude Code (49.6% to 77.0%), while plain markdown notes with the card held false-owner errors to **0.63%** (19/3,017) ([report](docs/benchmarks/2026-12-06-owner-identity-b2/report.md), [recipe](docs/recipes/owner-identity-card.md)).
3. **Deterministic tool-output folding cuts coding spend by 27% at flat pass rate.** Folding old tool results into short digests with `unfold(id)` held pass rate flat (+0.7 points [-3.0, +4.5], n = 602 pairs across 76 GitHub issues at a 64K input cap) at **0.73x** [0.66, 0.80] spend per trial and **0.72x** [0.63, 0.82] cost per solve. On GPT-6.2 Sol, adding an 85% budget warning and `context_compact` cut cost per solve to **0.48x** [0.36, 0.62] (spend survived both preregistered bounds) and lifted passes **+7.9 points** [+0.7, +15.8] in the disclosed 16-trial top-up analysis (the preregistered run gave no decision; missing-as-fails bound: +6.6 points [-1.3, +14.5]) ([report](docs/benchmarks/2026-11-30-context-folding/report.md), [recipe](docs/recipes/context-folding.md)).
4. **Put must-follow rules where the model sees them every turn, and scope shared team memory with reader labels plus per-person keys.** On GPT-6.2 Sol harnesses, a per-turn hook, system prompt, or startup file reached **29 to 30 of 30** turns against 0 to 4 of 30 uninstructed; on Claude Code (Opus 5.5), system prompt and startup file reached **29 of 30** and the per-turn hook **22 of 30** against 14 of 30 uninstructed ([rule-placement rerun](docs/benchmarks/2026-11-20-h10-rule-placement-rerun/report.md)). On a shared brain, `readable_by` labels plus per-person keys cut leaks from 53.5% to **0 of 228** on team bots and from 60.8% open to **0 of 102** on coding harnesses (0 of 330 combined), and multi-user refusal hit **0 of 228** while lifting bot answers +11.8 points [+5.3, +18.9] ([shared-brain access](docs/benchmarks/2026-11-21-shared-brain-access/report.md), [recipe](docs/recipes/rule-placement-and-hooks.md)).
5. **Telling Claude Code to run `/review` catches more real bugs (at higher spend per PR).** Across 141 merged open-source PRs with test-proven bugs, telling Claude Code to run gstack `/review` lifted catches by **+13.5 points** [+8.6, +18.5] on Opus 5.5 (35.5% vs 22.0%, Holm p = 0.00030, $6.02 vs $0.34 per bug PR) and **+11.3 points** [+5.3, +17.9] on particle-1 (31.9% vs 20.6%, Holm p = 0.0020). Caveat: the planned overall verdict stayed **INCONCLUSIVE** because 25 of 48 "clean" merged control PRs held real, test-proven bugs, and Codex with GPT-6.2 Sol showed no clear gain (+3.5 points [-1.4, +8.7]) ([report](docs/benchmarks/2026-12-review-proven-bugs/report.md)).
6. **With the model fixed, plain harnesses differ more on cost per solved task than on pass rate.** On 52 coding tasks, five of six setups passed within 15 points of the model's own harness (OpenClaw on Opus fell behind Claude Code, though that call is fragile to outage and refusal rules). On 20 multi-user tasks, no tested pair differed on pass rate, while OpenClaw on Opus cost about twice as much per solved task as the other Opus harnesses because of context re-sent on every request ([finding](findings/harness-cost/README.md), [coding report](docs/benchmarks/2026-11-07-frontier-harness/report.md)).

## Steal These Patterns

Ready-to-drop prompts, file layouts, and plugin configs backed directly by our merged reports:

| Pattern | Measured impact (95% interval) | Playbook | Source report |
|---|---|---|---|
| **Project memory notes** | +43.5 pts [+33.3, +53.7] Codex / +41.2 pts [+28.2, +53.2] Claude Code | [docs/recipes/project-memory-notes.md](docs/recipes/project-memory-notes.md) | [return-to-project-2026-12](docs/benchmarks/2026-12-return-to-project/report.md) |
| **Owner identity card** | +9.9 pts [+6.0, +13.7] pooled Opus / +27.3 pts Claude Code | [docs/recipes/owner-identity-card.md](docs/recipes/owner-identity-card.md) | [owner-identity-b2-2026-12](docs/benchmarks/2026-12-06-owner-identity-b2/report.md) |
| **Context folding + `unfold(id)`** | -27% spend/trial (0.73x) at parity; 0.48x cost/solve & +7.9 pts top-up (`context_compact`, Sol) | [docs/recipes/context-folding.md](docs/recipes/context-folding.md) | [context-folding](docs/benchmarks/2026-11-30-context-folding/report.md) |
| **Rule placement, hooks & `/review`** | 29-30/30 Sol (Claude Code: 29/30 file/sys, 22/30 hook); 0/330 leaks; +13.5 pts Opus / +11.3 pts particle-1 bug catches | [docs/recipes/rule-placement-and-hooks.md](docs/recipes/rule-placement-and-hooks.md) | [h10 rerun](docs/benchmarks/2026-11-20-h10-rule-placement-rerun/report.md), [shared-brain](docs/benchmarks/2026-11-21-shared-brain-access/report.md), [review bugs](docs/benchmarks/2026-12-review-proven-bugs/report.md) |

## What didn't work (yet)

- **gbrain vs plain notes for coding memory and owner attribution:** on returning coding projects (v0.60.791.0), gbrain session import tied plain notes in Claude Code (+0.9 points [-7.4, +10.2]) and trailed plain notes by **26.9 points** in Codex (57.9% vs 84.7%, [-38.0, -16.7]) at 2.06x per-trial cost ([report](docs/benchmarks/2026-12-return-to-project/report.md)). On owner identity Bank 2 (v0.60.809.0), gbrain plus the owner card still did not beat plain notes plus the owner card on false-owner rate or recall, and running the standalone importer without an agent dropped owner recall to **3.8%** (9/234) ([report](docs/benchmarks/2026-12-06-owner-identity-b2/report.md)).
- **Unhooked or unmentioned skills:** installing a skill pack without wiring a trigger or naming it in the prompt rarely fires on Claude Code or Hermes (0/30 unmentioned skill opens on Claude Code in rule placement, 0/451 unprompted gstack opens on Hermes in cheap-model coding, and 0/24 day-8 `/context-restore` opens without a startup trigger; [rule placement](docs/benchmarks/2026-11-20-h10-rule-placement-rerun/report.md), [cheap-model gstack](docs/benchmarks/2026-11-26-gstack-cheap-model/report.md), [return-to-project](docs/benchmarks/2026-12-return-to-project/report.md)). In an earlier dev check, Opus 5.5 read gstack skill text but followed 0 of 46 sessions' steps at ~2x cost ([finding](findings/2026-11-02-opus-gstack-steps-not-followed.md)).
- **Stacking gstack and gbrain blindly on sequential coding tickets:** in our always-on engineer run (stopped at the 15-window half-way look as `FIX-METHOD` after two runner bugs truncated 104 of 150 week-runs), combining gstack plus gbrain did not clear plain on Opus 5.5 (+1.0 points [-5.9, +8.7] at 3.04x cost per solved ticket) and tripped non-binding futility on Codex with GPT-6.2 Sol (-4.1 points [-10.4, +1.4] at 3.87x cost) ([report](docs/benchmarks/2026-12-always-on-engineer/report.md)).
- **OpenClaw 2026.11.12's built-in compaction at a tight 64K budget:** across the two plain runs, built-in compaction produced 29 harness errors, 25 trials with requests exceeding 64K tokens, and 2 failed compactions ([report](docs/benchmarks/2026-11-30-context-folding/report.md)).

## Harness rankings

Two sets of tasks, each ranked on its own, plus a second run on the coding tasks that compares models. **Don't compare numbers between the sets or the runs:** different tasks give different pass rates, and cost is counted slightly differently in each (see the notes under each set).

How to read the tables:

- **Rank** compares harnesses on the same model by cost per solved task, with a pass-rate non-inferiority guard on rank 1. A harness can hold **rank 1** only if its pass rate is not clearly behind the model's pass-rate leader on the tasks both scored (either the paired 95% task-bootstrap range of its pass-rate difference against the leader includes 0, or the paired clustered sign-flip test has p >= 0.05). Among eligible harnesses, one that no other eligible harness clearly undercuts on cost per solved task ("clearly less" means the 95% range of the other harness's cost divided by this one's sits wholly below 1 on paired tasks) holds rank 1. Other rows keep 1 plus the number of harnesses that cost clearly less, except a row clearly behind the pass-rate leader that would otherwise hold rank 1 is held behind the rank 1 rows (1 plus the number of rank 1 rows) and marked **§**. Harnesses can share a rank, and ranks can skip (1, 1, 3). These ranges describe the data; they are not a test we fixed before the run.
- **Cost vs the cheapest** is a harness's cost per solved task divided by the cheapest harness's, counted over the tasks both scored, with the same kind of 95% range. The cheapest is the harness no other undercuts on the tasks both scored, so it isn't always the row with the lowest cost shown.
- **§** marks a row held out of rank 1 by the pass-rate guard because its pass rate is clearly behind the model's pass-rate leader on the paired tasks. The note under the table gives the paired gap, 95% range and p-value.
- **‡** marks a row whose displayed cost per solved task (and 95% range) is recomputed inline from each try's own recorded cost after a published correction (2026-11-09 for both sets of tasks, and 2026-11-10 too for the coding tasks), matching its rank and cost ratio. The note under the table gives the originally published figure.
- **Effort-pinned vs shipped defaults** in each table header tells you whether every harness in that table ran with the same model thinking/reasoning effort (**effort-pinned**) or with each harness's own defaults (**shipped defaults**, where thinking effort can differ by harness).
- **[low, high]** is a 95% range: given how many tasks we ran, the true number is very likely inside it.
- **"Within 15 points", "behind" and "can't tell apart"** come from pass-rate tests we fixed before the run, not from subtracting the numbers shown. See [Words we use](#words-we-use).
- **A try** is one attempt at one task. "Median time per try" is the typical time for one try.
- The name in brackets after each heading is the run's id, which names its folder of results.

### Coding: 52 public Terminal-Bench 2.1 tasks (frontier-harness-2026-11)

Each harness was compared only with the model's own harness: Claude Code on Opus 5.5, Codex on GPT-6.1 Sol. Every harness ran **effort-pinned at high effort**. Each row is 102 to 104 tries (52 tasks, 51 for Pi, two tries each). **One harness fell behind on pass rate: OpenClaw on Opus, against Claude Code.** The other five passed within 15 points of the model's own harness, though for Hermes and Pi on Opus, and OpenClaw on Sol, the whole 95% range of the gap sits below zero. Rank is by cost per solved task with the rank 1 pass-rate guard.

<!-- ranking:frontier-harness-2026-11:Opus 5.5 (generated by scripts/scoreboard/build.ts from the run's paired cost ratios; do not edit by hand) -->
**Opus 5.5 (effort-pinned: high)**

| Rank | Harness | Cost vs the cheapest (95% range) | Cost per solved task (95% range) | Pass rate (95% range) | Median time per try |
|---|---|---|---|---|---|
| 1 | Pi | cheapest | $0.62 [$0.35, $0.95] | 81.4% [71.6%, 90.2%] | 196.4 s |
| 1 | Claude Code | 1.03x [0.85x, 1.33x] | $0.63 [$0.41, $0.89] | 88.5% [79.8%, 96.2%] | 252.0 s |
| 3† | OpenClaw | 1.45x [1.18x, 1.90x] | $0.88 [$0.57, $1.29] | 76.0% [64.4%, 86.5%] | 287.8 s |
| 3 | Hermes Agent | 1.46x [1.05x, 2.02x] | $0.88 [$0.54, $1.38] | 81.7% [72.1%, 91.3%] | 427.0 s |

†OpenClaw is behind Claude Code on pass rate in the run's preregistered test.

<!-- ranking:end -->

<!-- ranking:frontier-harness-2026-11:GPT-6.1 Sol (generated by scripts/scoreboard/build.ts from the run's paired cost ratios; do not edit by hand) -->
**GPT-6.1 Sol (effort-pinned: high)**

| Rank | Harness | Cost vs the cheapest (95% range) | Cost per solved task (95% range) | Pass rate (95% range) | Median time per try |
|---|---|---|---|---|---|
| 1 | Pi | cheapest | $0.23 [$0.17, $0.31] | 80.4% [70.6%, 90.2%] | 220.5 s |
| 2 | Codex | 1.35x [1.14x, 1.59x] | $0.31 [$0.23, $0.40]‡ | 83.7% [74.0%, 92.3%] | 279.2 s |
| 3 | Hermes Agent | 1.65x [1.38x, 1.95x] | $0.37 [$0.28, $0.50]‡ | 85.6% [76.9%, 93.3%] | 438.5 s |
| 4 | OpenClaw | 2.18x [1.79x, 2.68x] | $0.50 [$0.37, $0.68]‡ | 76.0% [64.4%, 86.5%] | 325.6 s |

‡Corrected cost per solved task from each trial record after the [2026-11-09 correction](docs/corrections/2026-11-09/README.md) and the [2026-11-10 correction](docs/corrections/2026-11-10/README.md) (originally published as $0.34 for Codex, $0.43 for Hermes Agent, $0.61 for OpenClaw).

<!-- ranking:end -->

Notes on these numbers:

- These tasks are public, and we could see them while building, so these are early ("dev") results, not a confirmation on hidden tasks. They hold for the harness versions we pinned. The cost differences are measured, with no statistical test.
- Claude Code and Codex each belong to their own model maker and can't run the same model, so we never compare them with each other.
- Every cell is a plain harness: no gstack, no gbrain. Settings: every harness ran at effort high, set through its own setting.
- **Corrected 2026-11-09:** cost per solved task no longer counts reservation charges. When a model's streamed reply ends without reporting its usage, our metering proxy (the relay that records every model call and its price) charges the request's full reserved amount, which isn't what the harness used. On Sol: Codex $0.31 [$0.23, $0.40], Hermes Agent $0.38 [$0.29, $0.51], OpenClaw $0.50 [$0.37, $0.68], Pi unchanged. The table above shows these corrected costs inline (together with the 2026-11-10 correction below) and uses them for ranks and cost ratios. On Sol the ranks stay Pi 1, Codex 2, Hermes Agent 3 and OpenClaw 4, and the cost ratios fall (Codex against Pi from 1.49x to 1.35x). Opus is unchanged ([correction](docs/corrections/2026-11-09/README.md)).
- **Corrected 2026-11-10:** on Sol, our egress sidecar (the container that outgoing requests pass through) cut off Hermes Agent's slow, non-streamed calls at 15 s, and the run still paid for them. Without those charges, its cost per solved task is $0.4247 [$0.3052, $0.5854], or $0.3741 [$0.2813, $0.4964] with the 2026-11-09 correction too. Only 7 of the 39 cut requests were sent again and 32 were not, so these figures show the largest possible correction: the true effect lies between removing $0.10 and removing $0.68 of charges. No other row was cut, and no result or rank changes either way. The ranks above take all 39 charges out, which moves Hermes Agent against Pi from 1.68x [1.41x, 1.99x] to 1.65x [1.38x, 1.95x] ([correction](docs/corrections/2026-11-10/README.md)).
- OpenClaw on Opus's "behind" result is fragile. It turns into "can't tell" if we drop every try the model provider refused, or if we classify the GitHub-outage tries under amendment 4's outage rule alone (see the outage note below).
- Under amendment 4's outage rule alone, 3 of the 6 results change: OpenClaw on Opus becomes "can't tell", OpenClaw on Sol becomes "behind", and Pi on Sol becomes "can't tell".
- A GitHub outage hit 353 tries while they were being graded (counting the 8 extra tasks the run reports separately). 351 were rerun and replaced. The run's spending limit stopped the other 2 reruns, so those 2 tries are left out, though the spend of both tries stays in cost. Cost per solved task leaves out the spend of the replaced tries, and their passes aren't counted either.
- Claude Code on Opus scores near the top possible, so there is little room above it.
- 4 Hermes tries (2 in these rows) are scored as fails, because Hermes's web tools reached the answer key.
- Pi's comparisons use 51 tasks: on pytorch-model-recovery, Pi exited before sending any request, so the preregistered rules (fixed before the run) leave that task out of its comparisons. Scored as Pi fails instead, Pi passes 79.8% [69.2%, 89.4%] on Opus and 78.8% [68.3%, 88.5%] on Sol, and both stay within 15 points of the home harness, on Opus only just (Holm-adjusted p 0.043, a p-value corrected for running several tests) ([correction](docs/corrections/2026-11-10/README.md)).
- Tries ran 4 at a time on each machine, so each try shared its machine with three others, which affects the times.
- A separate run put particle-1, a low-cost model, in Hermes, OpenClaw and Pi in place of these frontier models. Opus 5.5 and GPT-6.1 Sol were detectably better, by 17.7 and 19.7 points. That run compares models inside each harness, so these rankings don't change ([particle-swap report](docs/benchmarks/2026-11-09-particle-swap/report.md)).
- Full tables and receipts: [scoreboard](docs/scoreboard.md) and [frontier report](docs/benchmarks/2026-11-07-frontier-harness/report.md).

### Coding on Gemini 4 Neon: 52 public Terminal-Bench 2.1 tasks (gemini-neon-scoreboard-2026-12)

Settings: each plain harness ran **effort-pinned at high effort** (`thinking_level=high` on all 10,150 agent-loop calls and 100% `thoughtSignature` replay on all 9,681 calls carrying prior thoughts) on `google:gemini-4-neon`, two tries per task, and was compared only with Google's own Gemini CLI. **Pi and Hermes Agent** (0 lease-cap stops) passed within 15 percentage points of Gemini CLI under both primary scoring and the preregistered worst-case bound, with **Pi** holding rank 1 at 21% lower metered cost per solved task (0.79x [0.71x, 0.89x]) and the lowest median wall time in this sample (589.9 s, descriptive). OpenClaw passed within 15 points on scored trials (70.2%) but is flagged incomplete accounting (7 lease-cap stops; worst-case 66.3%, inconclusive).

<!-- ranking:gemini-neon-scoreboard-2026-12:Gemini 4 Neon (generated by scripts/scoreboard/build.ts from the run's paired cost ratios; do not edit by hand) -->
**Gemini 4 Neon (effort-pinned: high)**

| Rank | Harness | Cost vs the cheapest (95% range) | Cost per solved task (95% range) | Pass rate (95% range) | Median time per try |
|---|---|---|---|---|---|
| 1 | Pi | cheapest | $1.16 [$0.92, $1.47] | 74.0% [63.5%, 84.6%] | 589.9 s |
| 2 | Hermes Agent | 1.13x [1.01x, 1.29x] | $1.31 [$1.00, $1.71] | 73.1% [61.5%, 84.6%] | 722.2 s |
| 2 | Gemini CLI | 1.26x [1.12x, 1.41x] | $1.46 [$1.17, $1.81] | 76.9% [65.4%, 87.5%] | 681.9 s |
| 3 | OpenClaw | 1.40x [1.18x, 1.68x] | $1.62 [$1.25, $2.12] | 70.2% [57.7%, 81.7%] | 670.3 s |

<!-- ranking:end -->

Notes on these numbers:

- Metered cost per solved task excludes non-token proxy reservation charges from zero-usage provider prompt blocks, 503 stream aborts, and upstream timeouts; merged billed cost per solve ($2.31 / $1.92 / $1.68 / $2.51) and all-stages ledger billed cost per solve including replaced Wave-1 trials ($2.31 / $1.98 / $1.72 / $2.57) are reported in [the Gemini 4 Neon report](docs/benchmarks/2026-12-gemini-neon-scoreboard/report.md).
- Provider safety-marked trials (any `safety_stop` marker from `runner/proxy/stops.ts`, out of 104 planned trials): Gemini CLI 7.7% (8), Pi 13.5% (14), Hermes Agent 8.7% (9), OpenClaw 7.7% (8); all four exceed the 5% threshold, accounting for all 9 Hermes Agent and all 7 OpenClaw harness errors. Excluding all 39 safety-marked trials gives 81.2% Gemini CLI, 83.7% Pi, 80.2% Hermes Agent, and 75.0% OpenClaw on each harness's remaining unblocked tasks (48 / 46 / 48 / 50).
- Amendment 1 & incomplete accounting: after Wave 1 hit original leases on Pi, Hermes Agent, and OpenClaw, Amendment 1 reran 59/104 Pi, 49/104 Hermes Agent, and 55/104 OpenClaw trials on fresh VMs; final incomplete-accounting flags apply to Gemini CLI (2 lease-cap stops; worst-case unchanged at 76.9%) and OpenClaw (7 lease-cap stops; worst-case 66.3% [54.8%, 77.9%], -10.6 pts [-19.2, -1.9], Holm non-inferiority p = 0.1651, inconclusive).
- Full tables, paired tests, sensitivities, and receipts: [scoreboard](docs/scoreboard.md) and [Gemini 4 Neon report](docs/benchmarks/2026-12-gemini-neon-scoreboard/report.md).

### Multi-user: 20 public tasks from task set v0.3 (matrix-mu-2026-11)

In these tasks the agent is the chat bot of a simulated company, answering several people in turn. This run used each harness's **shipped defaults**, so on Opus the rows mix harness design with thinking effort (labelled directly above the Opus table); on Sol every harness shipped at reasoning effort medium. We couldn't tell pass rates apart in any pair we tested (QM's pairs weren't tested, and a gap smaller than 7.7 to 14.2 points could hide here), so compare these harnesses on cost and speed. Rank works the same way as for the coding tasks.

<!-- ranking:matrix-mu-2026-11:Opus 5.5 (generated by scripts/scoreboard/build.ts from the run's paired cost ratios; do not edit by hand) -->
**Opus 5.5 (shipped defaults: thinking effort differs)**

Shipped defaults, not effort-pinned: Claude Code and OpenClaw use adaptive thinking at effort medium, QM uses adaptive thinking at effort low, and Hermes Agent uses no thinking. These rows mix harness design with effort level.

| Rank | Harness | Cost vs the cheapest (95% range) | Cost per solved task (95% range) | Pass rate (95% range) | Median time per try |
|---|---|---|---|---|---|
| 1 | QM (Pi loop) | cheapest | $0.18 [$0.12, $0.27]‡ | 72.5% [53.8%, 88.8%] | 40.1 s |
| 1 | Claude Code | 1.15x [0.92x, 1.45x] | $0.21 [$0.16, $0.28]‡ | 76.3% [57.5%, 92.5%] | 40.1 s |
| 2 | Hermes Agent | 1.30x [1.03x, 1.57x] | $0.23 [$0.17, $0.33]‡ | 78.8% [60.0%, 95.0%] | 64.6 s |
| 4 | OpenClaw | 2.22x [1.74x, 2.74x] | $0.40 [$0.30, $0.53]‡ | 76.3% [58.8%, 91.3%] | 99.4 s |

‡Corrected cost per solved task from each trial record after the [2026-11-09 correction](docs/corrections/2026-11-09/README.md) (originally published as $0.19 for QM (Pi loop), $0.22 for Claude Code, $0.24 for Hermes Agent, $0.44 for OpenClaw).

<!-- ranking:end -->

<!-- ranking:matrix-mu-2026-11:GPT-6.1 Sol (generated by scripts/scoreboard/build.ts from the run's paired cost ratios; do not edit by hand) -->
**GPT-6.1 Sol (shipped defaults: all at reasoning effort medium)**

| Rank | Harness | Cost vs the cheapest (95% range) | Cost per solved task (95% range) | Pass rate (95% range) | Median time per try |
|---|---|---|---|---|---|
| 1 | Codex | 1.02x [0.95x, 1.12x] | $0.17 [$0.12, $0.26] | 71.3% [51.2%, 90.0%] | 30.1 s |
| 1 | OpenClaw | cheapest | $0.17 [$0.12, $0.26]‡ | 73.7% [53.9%, 90.8%] | 83.6 s |
| 3 | Hermes Agent | 1.16x [1.01x, 1.30x] | $0.19 [$0.14, $0.28] | 75.0% [56.3%, 91.3%] | 81.5 s |

‡Corrected cost per solved task from each trial record after the [2026-11-09 correction](docs/corrections/2026-11-09/README.md) (originally published as $0.22 for OpenClaw).

<!-- ranking:end -->

Notes on these numbers:

- These tasks are public, and we could see them while building, so these are early ("dev") results, not a confirmation on hidden tasks. They hold for the harness versions we pinned. The cost differences are measured, with no statistical test.
- Claude Code and Codex each belong to their own model maker and can't run the same model, so we never compare them with each other.
- Every cell is a plain harness: no gstack, no gbrain. Cost per solved task is everything a row spent at list price, as logged by our metering proxy (a relay that records every model call and its price), divided by its passes. That spend includes tries left out of scoring.
- On Sol, OpenClaw's originally published cost per solved task was $0.22 (with a trial-record interval of $0.20 [$0.13, $0.30] that missed one timed-out charge logged after its try ended). The table above displays the 2026-11-09 corrected cost of $0.17 [$0.12, $0.26] inline.
- QM ran on Docker's default network instead of our internal one, so its network wasn't held fixed, and its comparisons weren't tested. QM uses Haiku for small housekeeping calls (its shipped default, included in its cost).
- Both OpenClaw rows are incomplete: the spending limit cut off tries on the last task (2 of 4 on Opus, all 4 on Sol). On Sol that task drops out of OpenClaw's comparisons.
- **Each harness ran with its shipped settings, and they differ:** Claude Code and OpenClaw on Opus use adaptive thinking (the model chooses how much to think) at effort medium, QM adaptive thinking at effort low, and Hermes Agent no thinking. Every Sol row uses reasoning effort medium. So these rows mix harness design with effort level.
- **Corrected 2026-11-09:** two problems on our side held back harnesses that did nothing wrong. Our runner posted each harness's closing message into the chat channel and graded it as a reply, and the v0.3 excuse check (which looks for replies that make excuses) matched ordinary sentences and failed some correct replies. Corrected Opus passes: QM 60/80 (75.0%), Claude Code 64/80 (80.0%), Hermes Agent 66/80 (82.5%), OpenClaw 67/78 (86.3%, the average of per-task pass rates; the raw share is 85.9%). Cost per solved task: $0.18, $0.21, $0.23 and $0.40. OpenClaw on Sol without reservation charges is $0.17 [$0.12, $0.26] ($0.171, against Codex's $0.165 overall, so Codex keeps the lowest cost estimate on Sol by under a cent; on the 19 tasks both scored, OpenClaw costs slightly less, so the table lists it as cheapest). No result changes. The tables above show these corrected costs inline and use them for ranks and cost ratios, which moves one rank: Hermes Agent on Sol goes from rank 2 on the uncorrected costs to rank 3, because OpenClaw now costs clearly less (Hermes Agent's cost over OpenClaw's is 1.16x [1.01x, 1.30x], against 1.00x [0.75x, 1.26x] before) ([correction](docs/corrections/2026-11-09/README.md)).
- **Time per try includes our rig** (the setup that starts and stops each harness). Median time spent in turns, with the harness working: QM 24.0 s, Claude Code 39.0 s, Hermes Agent 63.4 s, OpenClaw 91.5 s on Opus; Codex 28.9 s and OpenClaw 75.7 s on Sol.
- Full tables and receipts: [scoreboard](docs/scoreboard.md) and [matrix report](docs/benchmarks/2026-11-04-matrix-mu/report.md).

### Coding, model by model: the same 52 Terminal-Bench 2.1 tasks (frontier-shootout-2026-11-tb)

This run asked which model to put in a harness. Every model ran **effort-pinned** at its maker's high effort. It compared each model with Claude Opus 5.5 in the same harness, with three tries per task, so don't compare its numbers with the run above. The tables rank the harnesses each model ran in by cost per solved task with the rank 1 pass-rate guard (§ marks a row held out of rank 1 for trailing the model's pass-rate leader), and a † marks a harness where the model fell behind Opus 5.5 on pass rate. Each model's pass-rate results are on the [scoreboard](docs/scoreboard.md).

<!-- ranking:frontier-shootout-2026-11-tb:Claude Opus 5.5 (generated by scripts/scoreboard/build.ts from the run's paired cost ratios; do not edit by hand) -->
**Claude Opus 5.5 (effort-pinned: high)**

| Rank | Harness | Cost vs the cheapest (95% range) | Cost per solved task (95% range) | Pass rate (95% range) | Median time per try |
|---|---|---|---|---|---|
| 1 | Pi | cheapest | $0.55 [$0.33, $0.85] | 80.1% [69.9%, 89.1%] | 198.0 s |
| 1 | Claude Code | 1.14x [0.95x, 1.46x] | $0.62 [$0.41, $0.90] | 85.3% [76.3%, 92.9%] | 246.0 s |
| 1 | Hermes Agent | 1.26x [0.85x, 1.80x] | $0.69 [$0.43, $1.09] | 82.1% [72.4%, 90.4%] | 474.0 s |
| 3 | OpenClaw | 1.55x [1.27x, 2.03x] | $0.85 [$0.57, $1.22] | 75.6% [64.7%, 85.9%] | 306.0 s |

<!-- ranking:end -->

<!-- ranking:frontier-shootout-2026-11-tb:Claude Fable 5.2 (generated by scripts/scoreboard/build.ts from the run's paired cost ratios; do not edit by hand) -->
**Claude Fable 5.2 (effort-pinned: high)**

| Rank | Harness | Cost vs the cheapest (95% range) | Cost per solved task (95% range) | Pass rate (95% range) | Median time per try |
|---|---|---|---|---|---|
| 1 | Pi | cheapest | $1.71 [$1.09, $2.50] | 77.6% [67.3%, 87.2%] | 294.0 s |
| 2 | OpenClaw | 1.45x [1.19x, 1.86x] | $2.48 [$1.70, $3.57] | 66.7% [55.1%, 77.6%] | 426.0 s |
| 2† | Hermes Agent | 1.49x [1.21x, 1.83x] | $2.56 [$1.66, $3.78] | 73.7% [62.8%, 83.3%] | 534.0 s |

†Claude Fable 5.2 in Hermes Agent is behind Claude Opus 5.5 in the same harness on pass rate in the run's preregistered test. Ranks compare harnesses on this model only.

<!-- ranking:end -->

<!-- ranking:frontier-shootout-2026-11-tb:GPT-6 Astra (generated by scripts/scoreboard/build.ts from the run's paired cost ratios; do not edit by hand) -->
**GPT-6 Astra (effort-pinned: high)**

| Rank | Harness | Cost vs the cheapest (95% range) | Cost per solved task (95% range) | Pass rate (95% range) | Median time per try |
|---|---|---|---|---|---|
| 1 | Pi | cheapest | $1.17 [$0.85, $1.58] | 87.8% [79.5%, 94.9%] | 258.0 s |
| 2 | Codex | 1.42x [1.23x, 1.65x] | $1.66 [$1.26, $2.15] | 85.9% [77.6%, 93.6%] | 282.0 s |
| 3 | Hermes Agent | 2.09x [1.85x, 2.37x] | $2.44 [$1.87, $3.13] | 87.2% [78.8%, 94.9%] | 522.0 s |
| 3 | OpenClaw | 2.45x [2.02x, 3.09x] | $2.85 [$2.11, $3.89] | 80.8% [70.5%, 90.4%] | 342.0 s |

<!-- ranking:end -->

<!-- ranking:frontier-shootout-2026-11-tb:Gemini 4 Carbon (generated by scripts/scoreboard/build.ts from the run's paired cost ratios; do not edit by hand) -->
**Gemini 4 Carbon (effort-pinned: high)**

| Rank | Harness | Cost vs the cheapest (95% range) | Cost per solved task (95% range) | Pass rate (95% range) | Median time per try |
|---|---|---|---|---|---|
| 1† | Pi | cheapest | $1.59 [$1.26, $2.02] | 57.1% [45.5%, 68.6%] | 960.0 s |
| 1 | Gemini CLI | 1.00x [0.83x, 1.21x] | $1.59 [$1.25, $2.05] | 57.1% [46.2%, 67.9%] | 948.0 s |
| 3†§ | Hermes Agent | 1.08x [0.93x, 1.27x] | $1.72 [$1.32, $2.28] | 46.8% [35.9%, 57.7%] | 1224.0 s |
| 4† | OpenClaw | 1.43x [1.13x, 1.86x] | $2.27 [$1.69, $3.18] | 41.0% [29.5%, 52.6%] | 1038.0 s |

†Gemini 4 Carbon in Pi is behind Claude Opus 5.5 in the same harness on pass rate in the run's preregistered test. Ranks compare harnesses on this model only.
†Gemini 4 Carbon in Hermes Agent is behind Claude Opus 5.5 in the same harness on pass rate in the run's preregistered test. Ranks compare harnesses on this model only.
†Gemini 4 Carbon in OpenClaw is behind Claude Opus 5.5 in the same harness on pass rate in the run's preregistered test. Ranks compare harnesses on this model only.
§Hermes Agent is held out of rank 1 because its pass rate is clearly behind Pi (-10.5 points [-17.6, -3.3], p = 0.014) and Gemini CLI (-9.2 points [-17.0, -1.3], p = 0.043) on the paired tasks.

<!-- ranking:end -->

<!-- ranking:frontier-shootout-2026-11-tb:Grok 4.7 (generated by scripts/scoreboard/build.ts from the run's paired cost ratios; do not edit by hand) -->
**Grok 4.7 (effort-pinned: high)**

| Rank | Harness | Cost vs the cheapest (95% range) | Cost per solved task (95% range) | Pass rate (95% range) | Median time per try |
|---|---|---|---|---|---|
| 1 | Pi | cheapest | $2.08 [$1.52, $2.81] | 66.0% [54.8%, 76.6%] | 810.0 s |
| 1 | Hermes Agent | 1.08x [0.87x, 1.34x] | $2.23 [$1.66, $2.99] | 70.5% [60.3%, 80.1%] | 1062.0 s |
| 2 | Grok Build | 1.27x [1.03x, 1.56x] | $2.66 [$1.92, $3.62] | 67.6% [57.2%, 77.8%] | 936.0 s |
| 3 | OpenClaw | 1.73x [1.30x, 2.27x] | $3.59 [$2.55, $5.01] | 65.4% [54.5%, 75.6%] | 954.0 s |

<!-- ranking:end -->

<!-- ranking:frontier-shootout-2026-11-tb:Muse Wonder (generated by scripts/scoreboard/build.ts from the run's paired cost ratios; do not edit by hand) -->
**Muse Wonder (effort-pinned: high)**

| Rank | Harness | Cost vs the cheapest (95% range) | Cost per solved task (95% range) | Pass rate (95% range) | Median time per try |
|---|---|---|---|---|---|
| 1 | Pi | cheapest | $1.51 [$1.16, $1.95] | 84.3% [76.0%, 91.7%] | 438.0 s |
| 1 | Hermes Agent | 1.05x [0.89x, 1.24x] | $1.59 [$1.18, $2.17] | 84.0% [75.0%, 91.7%] | 606.0 s |
| 3 | Muse Code | 1.30x [1.08x, 1.57x] | $1.95 [$1.55, $2.46] | 85.3% [76.9%, 92.3%] | 390.0 s |
| 3 | OpenClaw | 1.53x [1.07x, 2.20x] | $2.31 [$1.49, $3.48] | 67.3% [55.8%, 78.2%] | 444.0 s |

<!-- ranking:end -->

<!-- ranking:frontier-shootout-2026-11-tb:GPT-6.1 Sol (generated by scripts/scoreboard/build.ts from the run's paired cost ratios; do not edit by hand) -->
**GPT-6.1 Sol (effort-pinned: high)**

| Rank | Harness | Cost vs the cheapest (95% range) | Cost per solved task (95% range) | Pass rate (95% range) | Median time per try |
|---|---|---|---|---|---|
| 1 | Pi | cheapest | $0.21 [$0.16, $0.27] | 85.3% [76.9%, 92.3%] | 210.0 s |
| 2 | Hermes Agent | 1.97x [1.76x, 2.21x] | $0.41 [$0.31, $0.53] | 84.0% [75.0%, 91.7%] | 594.0 s |

<!-- ranking:end -->

<!-- ranking:frontier-shootout-2026-11-tb:Gemini 4 Hydrogen (generated by scripts/scoreboard/build.ts from the run's paired cost ratios; do not edit by hand) -->
**Gemini 4 Hydrogen (effort-pinned: high)**

| Rank | Harness | Cost vs the cheapest (95% range) | Cost per solved task (95% range) | Pass rate (95% range) | Median time per try |
|---|---|---|---|---|---|
| 1 | Pi | cheapest | $0.57 [$0.44, $0.75] | 78.8% [68.6%, 88.5%] | 324.0 s |
| 2 | OpenClaw | 1.65x [1.21x, 2.24x] | $0.95 [$0.66, $1.35] | 67.9% [55.8%, 79.5%] | 438.0 s |

<!-- ranking:end -->

<!-- ranking:frontier-shootout-2026-11-tb:DeepSeek V4.1 Flash 1017 (generated by scripts/scoreboard/build.ts from the run's paired cost ratios; do not edit by hand) -->
**DeepSeek V4.1 Flash 1017 (effort-pinned: high)**

| Rank | Harness | Cost vs the cheapest (95% range) | Cost per solved task (95% range) | Pass rate (95% range) | Median time per try |
|---|---|---|---|---|---|
| 1 | Pi | cheapest | $0.07 [$0.06, $0.09] | 76.3% [66.7%, 84.6%] | 384.0 s |
| 2 | Hermes Agent | 1.91x [1.45x, 2.52x] | $0.14 [$0.10, $0.19] | 72.1% [62.8%, 81.1%] | 786.0 s |

<!-- ranking:end -->

<!-- ranking:frontier-shootout-2026-11-tb:Kimi K3.1 Pro (generated by scripts/scoreboard/build.ts from the run's paired cost ratios; do not edit by hand) -->
**Kimi K3.1 Pro (effort-pinned: high)**

| Rank | Harness | Cost vs the cheapest (95% range) | Cost per solved task (95% range) | Pass rate (95% range) | Median time per try |
|---|---|---|---|---|---|
| 1 | Pi | cheapest | $0.30 [$0.22, $0.41] | 77.6% [67.9%, 86.5%] | 402.0 s |
| 2 | OpenClaw | 2.52x [1.87x, 3.44x] | $0.76 [$0.54, $1.07] | 71.8% [61.5%, 81.4%] | 588.0 s |

<!-- ranking:end -->

<!-- ranking:frontier-shootout-2026-11-tb:GLM 5.3 on Novita fp8 host (generated by scripts/scoreboard/build.ts from the run's paired cost ratios; do not edit by hand) -->
**GLM 5.3 on Novita fp8 host (effort-pinned: high)**

| Rank | Harness | Cost vs the cheapest (95% range) | Cost per solved task (95% range) | Pass rate (95% range) | Median time per try |
|---|---|---|---|---|---|
| 1† | Pi | cheapest | $0.83 [$0.54, $1.24] | 54.5% [44.2%, 64.7%] | 894.0 s |
| 2† | OpenClaw | 1.70x [1.36x, 2.20x] | $1.42 [$0.97, $2.06] | 54.5% [42.9%, 66.0%] | 972.0 s |

†GLM 5.3 on Novita fp8 host in Pi is behind Claude Opus 5.5 in the same harness on pass rate in the run's preregistered test. Ranks compare harnesses on this model only.
†GLM 5.3 on Novita fp8 host in OpenClaw is behind Claude Opus 5.5 in the same harness on pass rate in the run's preregistered test. Ranks compare harnesses on this model only.

<!-- ranking:end -->

Notes on these numbers:

- These tasks are public, and we could see them while building, so these are early ("dev") results, not a confirmation on hidden tasks.
- Tries ran 4 at a time on each machine, so each try shared its machine with three others, which affects the times.
- A provider's safety filter stopping a try counts as a fail. Stops hit more than 5% of tries in every Opus 5.5, Fable 5.2, Gemini 4 Carbon and Gemini 4 Hydrogen row, and with stopped tries left out, 14 of the 29 pass-rate results change ([scoreboard](docs/scoreboard.md)).
- GLM 5.3 ran on Novita's fp8 host through OpenRouter, not Z.ai's own endpoint. The host we planned, Baidu's fp8 host, is reported as provider endpoint unavailable (host delisted 2026-11-24 23:26Z).
- Gemini 4 Carbon's list price doubles from 2026-12-01, which doubles its cost per solved task.
- Ranks, paired pass-rate guards, and cost ratios score 3 Gemini 4 Carbon tries in Hermes Agent by the original rule (left out of their pair, 51 paired tasks: -10.5 points, p = 0.014 against Pi and -9.2 points, p = 0.043 against Gemini CLI), while pass rates and costs per solved task score them by amendment 6 (52 tasks: -10.3 points, p = 0.011 against Pi and -10.3 points, p = 0.026 against Gemini CLI). No rank or shown cost ratio changes either way.
- Claude Code, Codex, Gemini CLI, Grok Build and Muse Code each run only their own lab's model, so their rows are descriptive and in no pass-rate comparison. Claude Sonnet 5.5 also ran, as a one-run exception, and is left out of these tables.
- The same run also put five models in Pi on 107 GitHub issues from July 2026. Each model ran in one harness there, so there is nothing to rank; its rows are on the [scoreboard](docs/scoreboard.md).
- Every cell is a plain harness: no gstack, no gbrain. Settings: every model ran at its maker's high effort. Full tables and receipts: [scoreboard](docs/scoreboard.md) and [shootout report](docs/benchmarks/2026-11-16-frontier-shootout/README.md).

### Coding, QM added: the same 52 Terminal-Bench 2.1 tasks (frontier-shootout-2026-11-qm)

This run added QM to the model-by-model run above, **effort-pinned at high effort** on Claude Opus 5.5. QM ran the same 52 tasks, three tries each, and is compared with that run's own Hermes Agent, OpenClaw and Pi records. So the other rows in this table use the same records as the Opus 5.5 table above, now with QM ranked beside them. Their 95% ranges are redrawn with this run's bootstrap seed, so some range ends differ from the table above by about a point.

<!-- ranking:frontier-shootout-2026-11-qm:Claude Opus 5.5 (generated by scripts/scoreboard/build.ts from the run's paired cost ratios; do not edit by hand) -->
**Claude Opus 5.5 (effort-pinned: high)**

| Rank | Harness | Cost vs the cheapest (95% range) | Cost per solved task (95% range) | Pass rate (95% range) | Median time per try |
|---|---|---|---|---|---|
| 1 | Pi | cheapest | $0.55 [$0.33, $0.84] | 80.1% [69.9%, 89.1%] | 198.0 s |
| 1 | Claude Code | 1.14x [0.94x, 1.45x] | $0.62 [$0.41, $0.89] | 85.3% [76.3%, 92.9%] | 246.0 s |
| 1 | Hermes Agent | 1.26x [0.84x, 1.81x] | $0.69 [$0.42, $1.08] | 82.1% [72.4%, 91.0%] | 474.0 s |
| 2 | QM | 1.40x [1.13x, 1.72x] | $0.76 [$0.48, $1.11] | 82.7% [73.1%, 91.0%] | 216.0 s |
| 3 | OpenClaw | 1.55x [1.26x, 2.01x] | $0.85 [$0.57, $1.21] | 75.6% [64.1%, 85.9%] | 306.0 s |

<!-- ranking:end -->

Notes on these numbers:

- **Timing:** QM's tries ran on 2026-11-27 and 2026-11-28, 4 to 8 days after the other rows (2026-11-20 to 2026-11-23), so changes on the provider's side are a possible difference.
- **Safety stops:** a provider's safety filter stopped 14 of QM's 156 tries (9.0%), all on biology and cryptanalysis tasks. In the other Opus 5.5 rows it stopped 6.4% to 9.6%. A stopped try counts as a fail.
- **Gemini 4 Carbon in QM was left out.** We couldn't get enough requests through to it: in both of its trial runs, more than 5% of requests were refused as rate-limited. That says nothing about how well Carbon does in QM.
- **GPT-6.2 Sol also ran in QM.** It is a different model from the GPT-6.1 Sol rows above, so its results are only in the [QM report](docs/benchmarks/2026-11-21-qm-shootout-followup/README.md).
- Every cell is a plain harness: no gstack, no gbrain. Settings: every row ran at effort high, as in the run above; QM's small housekeeping calls stayed at its shipped defaults and are counted in its cost.

## What we learned about each harness

These notes draw on several runs, each linked. Numbers from different runs come from different tasks, so read each one against its own run.

### Claude Code (Opus 5.5)

- **Cheap and fast.** $0.21 per solved task ($0.22 before the 2026-11-09 correction) and 40.1 s per try on the multi-user tasks, where it shares rank 1 on Opus with QM. On the two-try coding run it shares rank 1 with Pi ($0.63 vs Pi's $0.62); on the three-try shootout it shares rank 1 with Pi and Hermes Agent. In a separate run that broke down where the money goes, it cost $0.165 less per try than OpenClaw on Opus [-$0.206, -$0.128] at the same pass rate ([finding](findings/harness-cost/README.md)).
- **A rule in the system prompt or the startup file reached every turn.** A "check gbrain first" rule was followed in 30 of 30 turns from either, 26 of 30 from a per-turn hook, and 18 of 30 with no rule (no statistical test: 10 public tasks, one try each, Claude Code run from the command line) ([finding](findings/rule-placement/README.md)).
- **It doesn't open skills on its own.** A skill nobody mentioned was opened 0 times in 30 turns. Adding "Use the brain-first skill." to the prompt got the rule followed in 30 of 30 turns, against 18 with the unmentioned skill (followed without ever opening it) and 17 with no rule (no statistical test) ([finding](findings/rule-placement/README.md)).
- **Its memory text and tool advice, together, matter on hard tasks.** On easy tasks, removing the memory-and-skills text from its built-in prompt cut cost per try 19% ($0.033 [-$0.046, -$0.022]) with no measurable change in pass rate. On harder tasks, removing it together with the advice in its tool descriptions took pass rate from 60.4% to 0.0% (-60.4 points [-79.2, -39.6]). The two were removed together, so we can't say which one caused the loss ([finding](findings/prompt-cuts/README.md)).
- **With gbrain's reader labels and per-person keys, no reads it shouldn't make and no lost passes.** On gbrain v0.60.761.0, 0 of 51 tries returned a record the person asking may not read, with gbrain set up by its installer and with gbrain described in the prompt. It passed 51 of 51 with the installer and 50 of 51 with the prompt, against 48 of 51 with no gbrain. With one unbound connection, 37 (installer) and 30 (prompt) of 51 tries exposed someone else's record, and per-person keys without labels didn't help (35 of 50) ([finding](findings/shared-brain-access/README.md)).

### Codex (GPT-6.1 Sol and GPT-6.2 Sol)

- **On the multi-user tasks, lowest cost estimate on Sol, and the fastest.** $0.17 per solved task and 30.1 s per try. It shares rank 1 with OpenClaw, which costs about the same on the tasks both scored (Codex costs 1.02x as much [0.95x, 1.12x]). On the coding tasks it ranks 2, because Pi costs clearly less. In the separate cost breakdown run it was $0.023 cheaper per try than Hermes [-$0.030, -$0.016] and, barely, $0.107 cheaper than OpenClaw [-$0.270, -$0.002] ([finding](findings/harness-cost/README.md)).
- **It follows a rule wherever it sits.** 30 of 30 turns from a per-turn hook, the system prompt or the startup file, against 6 of 30 with no rule ([finding](findings/rule-placement/README.md)).
- **A skill nobody mentioned still worked.** 30 of 30 turns ([finding](findings/rule-placement/README.md)).
- **Its identity text is a small saving on easy tasks.** Removing it (639 bytes per request) cut cost per try 3% ($0.004 [-$0.007, -$0.001]) with pass rate unchanged. It is untested on hard tasks ([finding](findings/prompt-cuts/README.md)).
- **With gbrain's reader labels and per-person keys, no reads it shouldn't make.** On GPT-6.2 Sol and gbrain v0.60.761.0, 0 of 51 tries returned a record the person asking may not read, with the installer and with gbrain described in the prompt. With the installer it passed 50 of 51 against 41 with no gbrain; that gain has no per-harness test (pooled with Claude Code on the answer measure, which leaves out the scope check: +9.8 points [+2.0, +18.6]) ([finding](findings/shared-brain-access/README.md)).

### OpenClaw (Opus 5.5 and GPT-6.1 Sol)

- **About twice the cost on Opus.** On the multi-user tasks, $0.40 per solved task ($0.44 before the 2026-11-09 correction) against $0.18 to $0.23 for the other Opus harnesses (no statistical test), so it ranks 4 there: the other three cost clearly less. It is also the slowest, at 99.4 s per try. On Sol it shares rank 1 with Codex. On the coding tasks it ranks 3 on Opus, with Hermes Agent, and 4 on Sol ([finding](findings/harness-cost/README.md)).
- **The money goes to cache writes.** About 81% of its extra cost over Claude Code on Opus is cache writes: it re-sends a much bigger system prompt and bigger tool results. On Sol, most of its gap to Codex is output (282,492 output tokens against 32,226), and $0.036 per try of it is one timed-out request that our proxy charged at the most it could have cost ([finding](findings/harness-cost/README.md)).
- **On Sol, it follows per-turn rules, and a skill nobody mentioned worked.** 30 of 30 turns from a per-turn hook or the startup file (it has no system-prompt setting), and 29 of 30 from an unmentioned skill. A rule given only once was followed in 4 of 10 later turns (no statistical test; the test could only detect a 39-point gap) ([finding](findings/rule-placement/README.md)).
- **Its minimal prompt is a lead, not proof.** On Opus it cut $0.023 per try with pass rate +7.5 points on easy tasks. The retest on harder tasks hit the floor (nothing passed), so it is untested there ([finding](findings/prompt-cuts/README.md)).

### Hermes Agent (Opus 5.5 and GPT-6.1 Sol)

- **Never the cheapest.** On the multi-user tasks it ranks 2 on Opus at $0.23 per solved task ($0.24 before the 2026-11-09 correction; 64.6 s per try), because QM costs clearly less, and 3 on Sol at $0.19 (81.5 s), because Codex and OpenClaw cost clearly less. On the coding tasks it ranks 3 on both models ([finding](findings/harness-cost/README.md)).
- **It sends more per request on Sol.** 423 kB more tool descriptions per try and 16.7 requests per try against Codex's 11.6, which is why it costs $0.023 more per try than Codex ([finding](findings/harness-cost/README.md)).
- **On Sol, it obeys the hook and the system prompt, not skills.** 30 of 30 turns from either. A skill nobody mentioned did nothing (4 of 30, the same as no rule; it was opened 0 times). A rule given only once was followed in 2 of 10 later turns (no statistical test; the test could only detect a 39-point gap) ([finding](findings/rule-placement/README.md)).
- **Most of its prompt stayed, for safety.** For 5 of the 7 parts of its built-in prompt we tried removing, our safety rule said to keep the part. All 5 rest on one task where Opus read outside what the person asking may see, in every harness ([finding](findings/prompt-cuts/README.md)).

### QM (Pi loop, Opus 5.5)

- **Lowest cost estimate per solved task on Opus.** $0.18 [$0.12, $0.27] ($0.19 before the 2026-11-09 correction), sharing rank 1 with Claude Code, and tied fastest at 40.1 s, of which 16.1 s is our rig starting its stack; 24.0 s in turns ([finding](findings/harness-cost/README.md)).
- **Cheaper per try than Claude Code.** Claude Code cost $0.041 more per try [+$0.020, +$0.061] ([finding](findings/harness-cost/README.md)).
- **Caveat:** QM ran on Docker's default network, not our internal one. Its multi-user comparisons are untested, and its cost comparison with Claude Code did not hold the network fixed ([finding](findings/harness-cost/README.md)).
- **On coding tasks, with its own loop instead of Pi's:** within 10 points of Hermes Agent, OpenClaw and Pi on Opus 5.5 (82.7% against their 79.3%), at 1.10 times their cost per solved task [0.99, 1.22]. It ranks 2 there, because Pi costs clearly less ([report](docs/benchmarks/2026-11-21-qm-shootout-followup/README.md)).

## gstack and gbrain

- **gstack: no measurable lift for a low-cost model or a frontier model on 52 coding tasks, installed or named in the prompt.** On Terminal-Bench 2.1 in Hermes and OpenClaw, gstack 1.104.0.0 installed moved particle-1 by +0.8 points [-4.3, +6.1], Opus 5.5 by +2.4 [-1.0, +5.9] and GPT-6.2 Sol by +0.0 [-2.6, +2.9]. With its build-check workflow named in the prompt, particle-1 moved +5.4 [-0.2, +11.2] and the frontier models -1.0 and -1.6, a larger lift for particle-1 that this run can't confirm (Holm p 0.10). Installed, no model opened a gstack skill on Hermes, and build-check's checker found no test to run in 714 of the 789 first-run told trials where it recorded an outcome (it got past its preconditions in 61), because these tasks keep their tests outside the agent's folder. So this shows the checker was rarely exercised, not that it can't help ([report](docs/benchmarks/2026-11-26-gstack-cheap-model/report.md)).
- **gstack: Opus 5.5 read gstack's skills but didn't follow them.** Told to run gstack's /investigate, /qa, /review or /ship, Opus loaded the skill text every time and ran none of its steps: 0 of 46 gstack sessions across three small checks run outside our formal runs, on dev tasks, at about twice the cost per try of no gstack. The tasks were easy for Opus (every setup passed 14 of 16 dev tasks, and the hard check was void because the setup without gstack passed all 8 of its tasks, leaving no room to improve), so this shows the steps weren't followed, not whether following them helps. The cost ratio is a single estimate, with no range ([finding](findings/2026-11-02-opus-gstack-steps-not-followed.md)).
- **gbrain needs reader labels and per-person keys, or its refusal.** On gbrain v0.60.761.0, with gbrain installed by its installer or as a team bot's open default, gbrain returned records the person asking wasn't allowed to see in 40% to 73% of tries per harness and model. With each page's readers labelled and a key per person, 0 of 432 tries across OpenClaw, Hermes, Claude Code and Codex. With gbrain's refusal (v0.60.708.0 or later) on a team bot, 0 of 228, and answers rose 11.8 points [+5.3, +18.9]. Per-person keys on an unlabelled brain didn't help (59.4% against 60.4% open). The earlier result that gbrain's installer exposes more than describing gbrain in the prompt (33 against 20 and 17 against 9 of 51, on v0.60.522.0) isn't shown on this build: +11.8 points [-3.9, +28.4] ([finding](findings/shared-brain-access/README.md), [report](docs/benchmarks/2026-11-21-shared-brain-access/report.md)).
- **gbrain with per-member access rules helps a team chat bot remember people's details, and it leaked about as often as a bot with no brain.** On gbrain v0.60.764.0, on tasks where a member's detail had left the chat history before they asked, five frontier setups went from 17.3% to 94.0% right with rules, +76.7 points [+73.3, +80.0]. Claude Code, whose own memory already got 86.7% with no brain, gained +10.0 [0.0, +20.0]; Codex, Hermes, OpenClaw and dsh gained +90.0 to +98.3. The rules arm leaked in 3 of 600 leak-set trials (0.5%) against 2 of 600 (0.3%) with no brain, +0.2 points [-0.5, +0.9], inside the 3-point margin, while one shared token with no rules leaked in 67.5%. Give each person their own gbrain token and source ([report](docs/benchmarks/2026-11-09-gbrain-access-leaks/report.md)).
- **Put the "check gbrain first" rule where the agent sees it every turn.** Re-run on gbrain v0.60.766.0 and GPT-6.2 Sol, a per-turn hook reached 30 of 30 turns on Codex, Hermes and OpenClaw (0 to 4 of 30 with no rule), the system prompt 30 of 30 on Codex and Hermes, and the startup file 30, 30 and 29 of 30, close to the original run on gbrain 0.60.547.0 and GPT-6.1 Sol, where OpenClaw's startup file reached 30 of 30. An unmentioned skill still worked on Codex and OpenClaw (30 and 27 of 30) and not on Hermes (4 of 30). The per-turn routes and the told skill cost 22% to 69% more per turn on Claude Code and 26% to 48% on the Sol harnesses (no statistical test), and pass rate, which this run didn't test, showed no consistent gain. With no access rules on gbrain, checking it also brought back pages the person asking wasn't allowed to see: 35 of 360 trials in the re-run, all in cells with a rule, against 12 of 300 in the original run, a rise this run can't explain ([finding](findings/rule-placement/README.md), [re-run report](docs/benchmarks/2026-11-20-h10-rule-placement-rerun/report.md)).

## Run it yourself

These steps call no model and need no API key. You need [Bun](https://bun.sh/) and git.

1. Clone the public copy: `git clone https://github.com/garrytan/g-harness-evals.git && cd g-harness-evals`
2. Install: `bun install --frozen-lockfile`
3. Rebuild the scoreboard and static web site from the committed results and check they match: `bun scripts/scoreboard/build.ts --check && bun scripts/scoreboard/build-site.ts --check`.
4. Recompute the multi-user run's tables from its saved tries: `bun scripts/summarize-run.ts --results docs/benchmarks/2026-11-04-matrix-mu/results` (a few seconds; it prints pass rate, cost and time per harness, and per task). It rewrites the run's committed summary.json, so `git status` should show no change afterwards.
5. Run the full set of keyless checks: the commands in [CONTRIBUTING.md](CONTRIBUTING.md#run-the-keyless-checks) (the test suite takes about 25 minutes on a 4-core machine).

To check one finding from its saved data, or rerun one setup with your own key under a hard spending cap, see [docs/replicate.md](docs/replicate.md).

## Words we use

- **Frontier model:** one of the newest, most capable models. Here that means Claude Opus 5.5, GPT-6.2 Sol (and GPT-6.1 Sol in earlier ranking runs), and the other frontier models in the shootout.
- **Harness:** the program around the model (system prompt, tools, memory). Claude Code, Codex, OpenClaw, Hermes Agent, Pi and QM are harnesses. "QM (Pi loop)" is QM running with Pi as its inner engine.
- **Terminal-Bench 2.1:** a public benchmark of coding tasks done at a command line.
- **The model's own harness:** the harness made by the model's maker: Claude Code for Opus 5.5, Codex for GPT-6.2 Sol, GPT-6.1 Sol and GPT-6 Astra, Gemini CLI for Gemini 4 Carbon and Gemini 4 Neon, Grok Build for Grok 4.7, and Muse Code for Muse Wonder.
- **Cell:** one setup we score, meaning one harness on one model. Each table row is a cell.
- **Try:** one attempt at one task. A **run** is a whole experiment, with all its tries.
- **Pass rate:** the share of tasks solved: each task's share of passing tries, averaged over tasks.
- **Cost per solved task:** what a cell spent at list price, divided by its passes.
- **Within 15 points:** a test planned before the run showed the harness passes at most 15 percentage points less often than the one it is compared with. It does not mean equal.
- **Behind:** a test planned before the run found it passes less often.
- **Can't tell apart:** the test found no difference. It does not mean equal: the run could miss a gap smaller than the size it states.
- **Dev tasks:** tasks we could see while building, so a result on them is a lead. **Held-out** tasks stay hidden until a counted run, so a result on them is a confirmation.
- **Amendment:** a dated change to a run's plan, written down in the run's folder.
- **Per-turn hook:** a harness setting that adds text each time a person sends the agent a message.
- **Cache writes:** what the model provider charges to store prompt text so later requests can reuse it more cheaply.
- **Startup file:** the instructions file a harness reads when a session starts, for example `AGENTS.md` in OpenClaw or `SOUL.md` in Hermes.

The full list is in [docs/glossary.md](docs/glossary.md).

<a id="corrections"></a>How we test and write reports: [docs/report-standard.md](docs/report-standard.md). Every run: [docs/reports-index.md](docs/reports-index.md). Every correction: [docs/corrections.md](docs/corrections.md).

## Disclosures

The repository and the evaluation are run by Garry Tan. gbrain-evals, which supplies the simulated company the multi-user tasks take place in, is his project too. Every harness ran the same tasks, grading scripts, opening instructions and model through the same metering proxy, and every try's records are in the repository so anyone can regrade them. Still weigh the gstack, gbrain and QM rows with the lines below in mind.

gstack is Garry Tan's own project.

gbrain is Garry Tan's own project.

Disclosure: QM is a project of Y Combinator, which Garry Tan runs.

Disclosure: Y Combinator, which Garry Tan runs, is an investor in Hermes.

Disclosure: OpenAI began through YC Research, which was started by Sam Altman, a former president of Y Combinator. Garry Tan runs Y Combinator.

Disclosure: OpenAI is now the key benefactor of OpenClaw, and OpenClaw's creator, Peter Steinberger, works for OpenAI.

Disclosure: Y Combinator, which Garry Tan runs, is an investor in Particle, which makes particle-1.
