# Reproduce and inspect: 2026-12-gemini-neon-scoreboard

The [report](report.md) stays as published; the verification recipe and raw data archive behind it are linked here.

## Rebuild the published numbers

```sh
bun run verify -- --run 2026-12-gemini-neon-scoreboard
bun scripts/scoreboard/paired-cost.ts --check
bun scripts/scoreboard/build.ts --check
bun scripts/scoreboard/build-site.ts --check
```

<!-- data-archive:start (generated from docs/archive/index.json by scripts/archive/raw.ts link) -->
## Data archive

- **Raw trial data (private):** [gemini-neon-scoreboard-2026-12.manifest.json](https://github.com/garrytan/harness-evals/releases/download/raw-gemini-neon-scoreboard-2026-12/gemini-neon-scoreboard-2026-12.manifest.json), sha256 `440840c763f7e8b2d6dad4b6228139a4af6731fcc24ec8b2775beb142f529f0c`. 20,962 files, 1.5 GB compressed in 1 part, covering all 8 counted shard stages (s01-gemini-cli w1/w2, s02-pi w1/r1, s03-hermes w1/r1, s04-openclaw w1/r1; 416 trials on google:gemini-4-neon across 52 Terminal-Bench 2.1 tasks), proxy captures, ATIF trajectories, grader outputs, ledgers, merged receipts, scan-verifier outputs, and contamination audit. Keys, tokens, sealed material and personal data were stripped before upload; the manifest lists what was removed. Private because raw transcripts and proxy captures carry harness vendors' system prompts and full provider responses, which are not ours to publish.
- Format and how to check a download: [raw-archive.md](../../raw-archive.md).

<!-- data-archive:end -->
