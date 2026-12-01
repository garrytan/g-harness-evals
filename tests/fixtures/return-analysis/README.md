# Synthetic return-analysis fixture

Hand-built data for [tests/return-analysis.test.ts](../../return-analysis.test.ts), which runs [scripts/return-analysis.py](../../../scripts/return-analysis.py) on it. Nothing here came from a model.

- `tasks/`: three return tasks with only the fields the analysis reads (`[design]` salience and reversal, `[[facts]]`).
- `results/trials.jsonl`: 42 trial records, 7 cells (Claude Code: none, notes, gbrain, gstack-triggered; Codex: none, notes, gbrain) x 3 tasks x 2 repetitions, with the verifier's bits chosen so every score in the test can be worked out by hand. One Codex gbrain trial is infra_error, so its pair drops.
- `results/trials/`: a day-8 transcript for every trial (the analysis credits no trial without one) and one crossing copy. Most transcripts are a single closing reply; the ones whose provenance or plumbing reads the test checks hold the events it reads. `cc-gbrain/rt-b/r2` has the shape of the pilot's rt-05: no gbrain call on day 8, and gbrain's SessionStart hook injecting a Hot memory block with quoted facts.
