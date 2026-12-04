# Reproduce and inspect: 2026-11-09-gbrain-access-leaks

The [report](report.md) stays as published; the data behind it is linked here.

<!-- data-archive:start (generated from docs/archive/index.json by scripts/archive/raw.ts link) -->
## Data archive

- **Raw trial data (private):** [2026-11-09-gbrain-access-leaks.manifest.json](https://github.com/garrytan/harness-evals/releases/download/raw-2026-11-09-gbrain-access-leaks/2026-11-09-gbrain-access-leaks.manifest.json), sha256 `63e36f8d7758ced582156a41533a7c42813af048945edfdf46996f33c00ea4ed`. 383,838 files, 800.0 MB compressed in 1 part, covering all 26 counted shards (Claude Code, Codex, Hermes Agent, OpenClaw and the dsh harness on Opus 5.5, GPT-6.2 Sol and particle-1) with trials, harness transcripts, gbrain manifests, smokes, proxy logs and ledgers, plus the merged non-trial files. Keys, tokens, sealed material and personal data were stripped before upload; the manifest lists what was removed. Private because raw transcripts carry the harness vendors' own system prompts, task text and simulated-world credentials, which are not ours to publish.
- **Per-trial archive (public, `results/trials`):** [results-trials.539a0655b83b.tar.zst](https://github.com/garrytan/g-harness-evals/releases/download/trials-2026-11-09-gbrain-access-leaks/results-trials.539a0655b83b.tar.zst), tree sha256 `539a0655b83b628af918cd72ce26e31b6ad73d63a3d5f8ef0758078dd054303d`. 15,872 files (111.0 MB raw, 56.2 MB compressed in 1 part); manifest in `results/trials.manifest.json`. Fetch and verify compressed parts with `bun scripts/archive/trials.ts fetch --manifest docs/benchmarks/2026-11-09-gbrain-access-leaks/results/trials.manifest.json`, or extract into a fresh directory and verify tree sha256 with `--extract <dir>`; full rebuild with `bun run verify --run 2026-11-09-gbrain-access-leaks --fetch-archives` also requires `tasks/multiuser/company-v2-l5`, `tasks/multiuser/personal-v2`, `tasks/multiuser/personal-v2x` (not in the public checkout).
- Format and how to check a download: [raw-archive.md](../../raw-archive.md).

<!-- data-archive:end -->
