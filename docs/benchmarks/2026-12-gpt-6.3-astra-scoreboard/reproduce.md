# Reproduce and inspect: 2026-12-gpt-6.3-astra-scoreboard

The [report](report.md) stays as published; the verification recipe and raw data archive behind it are linked here.

## Rebuild the published numbers

```sh
bun run verify -- --run 2026-12-gpt-6.3-astra-scoreboard
bun scripts/scoreboard/paired-cost.ts --check
bun scripts/scoreboard/build.ts --check
bun scripts/scoreboard/build-site.ts --check
```

<!-- data-archive:start (generated from docs/archive/index.json by scripts/archive/raw.ts link) -->
## Data archive

- **Raw trial data (private):** [gpt-6.3-astra-scoreboard-2026-12.manifest.json](https://github.com/garrytan/harness-evals/releases/download/raw-gpt-6.3-astra-scoreboard-2026-12/gpt-6.3-astra-scoreboard-2026-12.manifest.json), sha256 `6c767938b091366b73846b5c98dcc44cbc2f6559ac72361b85bdf37711fa3f4b`. 31,133 files, 1.6 GB compressed in 1 part, covering all 10 counted shard stages (Half 1 and Half 2: s01-codex, s02-pi, s03-hermes, s04-openclaw, s05-qm; 780 trials on openai:gpt-6.3-astra at reasoning_effort=high across 52 public Terminal-Bench 2.1 dev tasks), proxy captures, ATIF/agent trajectories, grader outputs, all 10 shard ledgers plus preflight and aborted canary receipts, merged receipts, scan-verifier outputs, safety-stops and silent-refusal reconciliation, and contamination audit. Keys, tokens, sealed material and personal data were stripped before upload; the manifest lists what was removed. Private because raw transcripts and proxy captures carry harness vendors' system prompts, full provider responses, and shard billing ledgers, which are not ours to publish.
- Format and how to check a download: [raw-archive.md](../../raw-archive.md).

<!-- data-archive:end -->
