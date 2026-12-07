# Context folding: results (2026-12-04)

**We learned that folding old tool output into short notes the agent can reopen keeps the pass rate level and cuts spend per task by about a quarter. You should use folding instead of OpenClaw's own summary when the context fills up.**

**We also learned that GPT-6.2 Sol, handed a tool to compact its own context with a warning near the limit, uses it almost every time and solves more issues for less money. On Sol, you should turn that tool on once OpenClaw can apply a compaction to the turn in progress (see below).**

OpenClaw's own compaction struggled at this budget: harness errors, requests over the 64,000-token limit and failed compactions all showed up in the plain runs.

These numbers come with one disclosed change made after the data was in. The run as preregistered gives no decision, because 16 of its 1,440 trials never ran. We reran exactly those 16, and we show the result both ways below. Worst-case bounds for the 16 give the same decisions as the top-up.

## What we tested

When a coding agent's context fills up, OpenClaw 2026.11.12 squashes old history into a summary (we call this **plain**). We tested two other ways on 80 real GitHub issues from SWE-rebench, with every model request capped at 64,000 input tokens:

- **Fold:** old, finished tool output is folded into a short labelled note (tool name, size, first and last lines). The agent can reopen any note with `unfold(id)`.
- **Context tool (Sol only):** past 85% of the budget, each tool result carries a one-line warning, and the model has a `context_compact` tool to clear old output and keep its own summary.

Models: Claude Opus 5.5 and GPT-6.2 Sol. Each issue ran 4 times per model with plain and with fold, and 2 times with the context tool on Sol. A trial passes when the issue's hidden tests pass. A request over 64,000 tokens, or a harness crash, counts as a fail.

The plan, written before any counted trial: [PREREGISTRATION.md](PREREGISTRATION.md). The analysis tables: [results/analysis/analysis.md](results/analysis/analysis.md).

## Results (with the 16-trial top-up)

Differences are fold (or the context tool) minus plain, paired on the same issue and attempt. Brackets are 95% intervals that resample whole issues.

| Comparison | Pass rate | Difference (points) | Spend per trial | Cost per solved issue | Pairs / issues |
|---|---|---|---|---|---|
| Fold vs plain, both models (primary) | 44.5% vs 43.9% | +0.7 [-3.0, +4.5] | 0.73x [0.66, 0.80] | 0.72x [0.63, 0.82] | 602 / 76 |
| Fold vs plain, Opus 5.5 | 49.9% vs 48.9% | +1.0 [-4.6, +6.7] | 0.79x [0.69, 0.89] | 0.78x [0.65, 0.93] | 298 / 76 |
| Fold vs plain, Sol | 39.1% vs 38.8% | +0.3 [-4.6, +5.6] | 0.67x [0.59, 0.76] | 0.67x [0.53, 0.82] | 304 / 76 |
| Context tool vs plain, Sol | 46.1% vs 38.2% | +7.9 [+0.7, +15.8] | 0.58x [0.48, 0.71] | 0.48x [0.36, 0.62] | 151 / 76 |

- **Folding.** The pass rate did not move: the interval sits inside the preregistered 5-point margin. Spend per trial fell by about 27%, with the whole interval below 0.8x. That meets the preregistered rule for shipping folding.
- **Folding ran on its own.** It fired in 229 of 300 scored Opus trials and 204 of 304 Sol trials. The agent reopened a folded note in 115 Opus and 102 Sol trials.
- **Context tool on Sol.** Sol called `context_compact` in 136 of the 142 trials that crossed 85% of the budget or saw the warning (95.8%, interval 91.1 to 98.0). The bar was 20%. It passed 7.9 points more often, and each solve cost about half as much. One condition before it ships: OpenClaw 2026.11.12 has no host call that rebuilds the current turn on demand, so the test plugin applied each compaction by failing the next budget check on purpose. Production needs that host call first.
- **Context tool on Opus: not tested.** OpenClaw 2026.11.12 gives the context engine neither the current turn nor a token budget on Opus's path, so the warning never reached the model in any of 24 pilot trials (18 of them at the 64K budget).
- **OpenClaw's own compaction at 64K.** Across the two plain runs: 29 harness errors, 25 trials with at least one request over the budget, and 2 trials logging a failed compaction. This needs an upstream bug report.

What this does not show: every number describes a deliberately squeezed 64K window. It does not show gains at full context windows.

## As preregistered: no decision

The preregistration says a trial stopped by its shard's spending limit counts as missing, and a run with missing trials gives no decision. At the half-way look, each shard's second-half limit was set to about what its first half had spent. Two shards ran out just before the end: **12 Opus fold trials and 4 Sol context-tool trials** were refused by their limits and never ran. Plain had none missing.

So the run, read strictly as preregistered, gives no decision: [results/analysis-as-preregistered/analysis.md](results/analysis-as-preregistered/analysis.md).

To show the 16 missing trials could not change the pass-rate calls, we scored them all as fails, then all as passes (worst-case bounds). These bounds move only the grades: each of the 16 keeps the record of its refused attempt, which stopped part-way when the shard's limit refused a request, with the spend it had by then. So they are not a worst case for spend.

| Comparison | Missing scored as fails | Missing scored as passes |
|---|---|---|
| Fold vs plain, both models | -0.2 [-3.9, +3.6]; spend 0.72x [0.65, 0.78] | +1.8 [-1.7, +5.5]; spend 0.72x [0.65, 0.78] |
| Context tool vs plain, Sol | +6.6 [-1.3, +14.5]; spend 0.58x [0.48, 0.70] | +9.2 [+2.0, +17.8]; spend 0.58x [0.48, 0.70] |

Both bounds give the same three calls: ship folding on spend, turn the context tool on for Sol, and report OpenClaw's compaction. The spend calls also hold without the 16 trials at all: as preregistered, fold's spend is 0.73x [0.66, 0.80] and the Sol context tool's is 0.58x [0.48, 0.70]. The only thing that moves is whether the Sol context tool also clears its pass-rate bar on its own (it does at the upper bound and with the top-up, and not at the lower bound). Its spend and call-rate bars hold in every reading. Files: [missing as fails](results/analysis-bound-missing-as-fail/analysis.md), [missing as passes](results/analysis-bound-missing-as-pass/analysis.md).

## The top-up (a post-data change)

After every counted trial had finished, we added [Amendment 2](PREREGISTRATION.md#amendment-2-2026-12-04-post-data-top-up-of-the-trials-the-shard-limits-stopped): rerun exactly those 16 trials once, with the same issues, attempts, OpenClaw release, plugins, model settings and machine size, and put each rerun in place of its refused record. All 16 ran to completion. No other trial ran again. Because this was decided after seeing data, the table above is labelled as a post-data result, and the as-preregistered reading stands beside it.

## Verdict

Verdict on folding at a 64K budget: KEEP. Folding holds the pass rate and cuts spend, so it should replace OpenClaw's own summary when the context fills up. The context tool should be on for Sol once OpenClaw can rebuild the current turn on demand.

- **Settled:** folding with `unfold(id)` ships in gbrain's OpenClaw context engine in place of OpenClaw's own summary; the context tool is turned on for GPT-6.2 Sol only, once OpenClaw has a host call to rebuild the current turn; OpenClaw's compaction failures at a 64K budget go upstream as a bug report.

## Next time

### What we'd change if we ran this again

- Leave a 10 to 15% buffer on each shard's spending limit when moving limits at a half-way look, because a shard whose second half costs a little more than its first otherwise runs out just before the end, as two did here.
- Make `vm-run.sh --resume` clear a part-finished Harbor job itself, because every resume here needed a manual workaround (deviations.md).

### Ideas to improve the eval

- Test the context tool on Opus 5.5 once OpenClaw gives the context engine the current turn and a token budget on Opus's path, because this run could only test it on Sol.
- Test folding at full context windows, because every number here describes a deliberately squeezed 64K window.

## Details

- **Counted trials:** 1,440 records: 320 for each of the four fold and plain runs, 160 for the context tool. Excluded pairwise as infrastructure or model errors: 18 Opus plain, 20 Opus fold, 16 Sol plain, 16 Sol fold, 9 Sol context tool. Four issues got no model answer in any trial, so every comparison covers 76 of the 80 issues: `facebook__lexical-8676`, `better-auth__better-auth-10070`, `better-auth__better-auth-9756`, `promptfoo__promptfoo-9313`.
- **Unknown request size:** some trials have requests whose input size the metering proxy could not pair with a captured body. They count as no breach and are listed per run in the analysis; none of the primary runs went past the 10% limit that withholds a decision.
- **What went wrong along the way:** [deviations.md](deviations.md).
- **How to check the numbers:** [reproduce.md](reproduce.md).

## Disclosures

gbrain is Garry Tan's own project.

Disclosure: OpenAI began through YC Research, which was started by Sam Altman, a former president of Y Combinator. Garry Tan runs Y Combinator.

Disclosure: OpenAI is now the key benefactor of OpenClaw, and OpenClaw's creator, Peter Steinberger, works for OpenAI.
