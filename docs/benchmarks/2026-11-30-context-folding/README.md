# Context folding (2026-11-30)

When a coding agent's context fills up, is it better to fold old tool output into short notes it can reopen, or to hand the model a compaction tool, than to let OpenClaw summarize the history itself? Each request is capped at 64,000 input tokens, on 80 real GitHub issues from SWE-rebench, with Opus 5.5 and GPT-6.2 Sol.

**Status: reported.** Read the [report](report.md).

- **Folding works.** The pass rate held level (+0.7 points [-3.0, +4.5]) and spend per trial fell to 0.73x [0.66, 0.80] of OpenClaw's own summary. Use folding when the context fills up.
- **On Sol, the compaction tool works.** Sol used it in 95.8% of the trials that needed it, passed 7.9 points more often [+0.7, +15.8], and each solved issue cost 0.48x as much. Turn it on for Sol once OpenClaw can rebuild the turn in progress on demand; the test plugin worked around that by failing a budget check on purpose. It was not tested on Opus, because OpenClaw does not let the plugin see how full the context is on Opus's path.
- **Read strictly as preregistered, the run gives no decision,** because shard spending limits stopped 16 of 1,440 trials. A disclosed top-up after the data was in reran exactly those 16. Worst-case bounds give the same decisions without it.

The plan: [PREREGISTRATION.md](PREREGISTRATION.md), with Amendment 1 (before any counted trial) and Amendment 2 (the post-data top-up). Shards and limits are in [prereg-harbor.json](prereg-harbor.json), and the analysis rules are in [analysis-spec.json](analysis-spec.json). The pilots are in [pilot/README.md](pilot/README.md). What went wrong: [deviations.md](deviations.md). How to check it: [reproduce.md](reproduce.md).

The generated tables under `results/analysis*/` use two short words: an **arm** is one way of handling a full context (plain, fold or the context tool), and a **cell** is one model run with one arm.

- The plugins: `scripts/frontier-harbor/context-arms/` (he-fold and he-ctxapi).
- The budget audit and the analysis: `scripts/frontier-harbor/context-audit.ts` and `scripts/frontier-harbor/d1-analyze.ts`, with their keyless tests. They are in the private working repository for now and come to this repository with the rest of the runner scripts.
