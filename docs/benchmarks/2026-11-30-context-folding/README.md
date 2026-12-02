# Context folding (2026-11-30)

When a coding agent's context fills up, is it better to fold old tool output into short notes it can reopen, or to hand the model a compaction tool, than to let OpenClaw summarize the history itself? Each request is capped at 64,000 input tokens, on 80 real GitHub issues from SWE-rebench, with Opus 5.5 and GPT-6.2 Sol.

**Status: preregistered, not yet run.** The plan is [PREREGISTRATION.md](PREREGISTRATION.md) (shards and limits in [prereg-harbor.json](prereg-harbor.json), the analysis spec in [analysis-spec.json](analysis-spec.json)). The pilots are in [pilot/README.md](pilot/README.md). Results come in a later pull request.

- **What the pilots showed (uncounted):** folding fires on its own in half the trials at 64K, and Sol uses the compaction tool when warned. Opus 5.5 never saw the warning, because OpenClaw does not give the plugin what it needs to see how full the context is on Opus's path. So the compaction tool is tested on Sol only.
- **The counted run:** 1,440 trials in OpenClaw 2026.11.12, with one look at half the trials that can stop the run for harm.

- The plugins: `scripts/frontier-harbor/context-arms/` (he-fold and he-ctxapi), tested keyless in `tests/frontier-context-arms.test.ts`.
- The budget audit and the analysis: `scripts/frontier-harbor/context-audit.ts` and `scripts/frontier-harbor/d1-analyze.ts`, tested in `tests/frontier-harbor-context-audit.test.ts` and `tests/frontier-harbor-d1-analyze.test.ts`.
