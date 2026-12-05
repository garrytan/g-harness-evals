# Does gstack's code review catch real bugs? (2026-12)

We gave coding agents 141 real pull requests that later needed a fix, each fix proven by a test, and asked them to review the PR. Each agent reviewed every PR on its own ("plain") and told to use gstack's review ("told"). Claude Code with Opus 5.5 and Codex also ran with gstack installed but not mentioned ("installed"). A model judge from another family checked whether a review comment pointed at the bug the later fix repaired.

**Status: reported.** Read the [report](report.md).

- **Telling Claude Code to use gstack review catches more real bugs.** With Opus 5.5 it caught 35.5% of the bugs against 22.0% on its own: +13.5 points [+8.6, +18.5], Holm-adjusted p 0.00030. Running plain review four times and pooling the comments, at about a quarter of the cost, still leaves gstack 6.4 points ahead [+2.2, +10.7]. Holm-adjusted means corrected for testing three harnesses at once.
- **The same holds for particle-1 in Claude Code** (+11.3 points [+5.3, +17.9], p 0.0020). **Codex with GPT-6.2 Sol showed no clear gain** (+3.5 points [-1.4, +8.7], p 0.274). Sol already caught 27.0% on its own.
- **The planned verdict is INCONCLUSIVE for all three.** For Codex the catch gain did not pass. For both Claude Code models the false-alarm check, which the plan requires before a win counts, could not be read. Of the 48 merged PRs we chose as "clean" controls, 25 turned out to hold a real defect on their changed lines: a second model wrote a failing test for a reviewer's comment, it failed twice in a fresh offline sandbox, and a third model confirmed it. That left 23 clean PRs, and the plan needs 40. Read on those 23 as an exploratory check only, gstack review with Opus 5.5 added about 1.7 extra comment locations per clean PR and no extra blocking false alarms. With particle-1 it added 1.65 locations and 0.17 blocking false alarms per clean PR [0.04, 0.35].
- **Installed but not mentioned caught no measurably more bugs.** Claude Code opened the skill unasked in 33.5% of reviews and caught +3.5 points [-2.1, +9.6]. Codex opened it in 99.4% of reviews and caught +0.7 points [-2.2, +3.9].

What this means for you. If you use Claude Code, tell it to run gstack `/review` on PRs that matter. It finds more real bugs and costs more. With Opus 5.5 that is about $5.65 per review against $0.32, and with particle-1 $3.26 against $0.23. Expect more comments, some of which will be real bugs your tests do not cover yet.

The plan is [PREREGISTRATION.md](PREREGISTRATION.md), with Amendment 1 written before the sessions it changed and Amendment 2 written before the half-way look was read. Every change after the data came in is in [deviations.md](deviations.md). How to rebuild every number from the committed files, and where the raw data lives, is in [reproduce.md](reproduce.md).

Words used in the tables: a **harness** is the agent program (Claude Code, Codex, or QM, an agent built at YC), and a **way** is how it ran (plain, installed or told). particle-1 is a low-cost model. H1 is Claude Code with Opus 5.5, H2 is Codex with GPT-6.2 Sol, H3 is QM with Opus 5.5 (plain only, for comparison), and H4 is Claude Code with particle-1.

The judge was checked by a model panel, not people: GPT-6.2 Astra, Claude Opus 5.5 and Grok 4.7 labelled 297 of its rulings blind, and it agreed with them at kappa 0.85 (agreement beyond chance, where 1 is perfect and the plan's bar was 0.6).
