# Context folding pilots (uncounted)

Three pilot runs on the first 6 tasks of the shared order, one attempt each. They publish no result. Receipts: [../pilot.json](../pilot.json) and [../stage0.json](../stage0.json).

**What we learned:**
- Folding works at 64K. After its fallback fix it caused no budget breach on either model, it fired on its own in 6 of 12 trials, and every unfold found its original.
- Sol uses a compaction tool when warned: the warning reached it in 5 of 6 trials and it called the tool in all 5.
- Opus 5.5 never saw the warning in 24 trials, so the compaction tool is not tested on Opus in the counted run.
- 32K is too small for Opus 5.5 in OpenClaw, so the counted run uses 64K only.

## Pilot 1: `context-folding-2026-11-pilot` (plan files in this folder)

12 OpenClaw cells (plain, fold and api; Opus 5.5 and Sol; 32K and 64K) and descriptive Claude Code and Codex plain rows. 96 trials.

- 32K is infeasible for Opus 5.5: its first request is about 24,000 real tokens, and OpenClaw's compaction keeps prompts near 36,000 by its own estimate. 200 of 220 Opus plain requests at 32K went over the budget.
- Folding fired in 11 of 12 trials at 32K and 7 of 12 at 64K, and all 35 unfold calls found their originals.
- The fold plugin's fallback to OpenClaw's compaction never fired, because an empty assemble call before each turn reset its guard. Fixed for pilot 2.
- The api plugin's warning reached Sol in 11 of 12 trials and Opus in 0 of 12.
- The shard limits were shared across cells, so Opus spent them first and every Sol plain and Codex trial was refused. Pilot 2 gives each cell its own limit.
- Opus plain passed 2 of 6 at 32K and 2 of 5 scored at 64K.

## Pilot 2: `context-folding-2026-11-pilot2` (../pilot-2/, commit 2fbb3ff)

64K only, one cell per shard limit, 36 trials.

- Folding: 0 budget breaches on both models; the fallback fired when a fold could not fit; activation 6 of 12 (3 of 6 on each model).
- Sol plain passed 3 of 6, under the 75% ceiling.
- Sol api: the warning reached the model in 5 of 6 trials, and Sol called context_compact in all 5.
- Opus api: no warning in 6 trials. The plugin's log showed only OpenClaw's own compactions.
- The one budget breach was in the Codex descriptive row. 4 of its 6 trials ended in model errors, not investigated.

## Pilot 3: `context-folding-2026-12-pilot3` (../pilot-3/, commit fb2444d)

The Opus api cell alone, after a fix that estimates how full the context is from the messages the plugin is given, when OpenClaw passes no token budget. 6 trials.

- Still no warning and no context_compact call, though 4 of 6 trials crossed 85% of the budget by their real requests. The plugin never logged an estimate, so OpenClaw gave it neither the current turn nor a budget.
- Opus passed 3 of 6, with 0 budget breaches.
- The first launch stopped in the keyless install check on a Terminal-Bench reference-solution flake (configure-git-webserver returned HTTP 000) before any paid trial. The retry passed.
- As decided before the run, the counted run tests the compaction tool on Sol only.
