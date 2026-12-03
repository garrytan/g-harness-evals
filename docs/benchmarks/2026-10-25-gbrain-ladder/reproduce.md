# Reproduce and inspect: 2026-10-25-gbrain-ladder

The [report](report.md) stays as published; the data behind it is linked here.

<!-- data-archive:start (generated from docs/archive/index.json by scripts/archive/raw.ts link) -->
## Data archive

- **Trial bundle (public):** [2026-10-25-gbrain-ladder.bundle.tar.gz](https://github.com/garrytan/g-harness-evals/releases/download/data-2026-10-25-gbrain-ladder/2026-10-25-gbrain-ladder.bundle.tar.gz), sha256 `c4b2195455ae3bf781bd1f88882f02f9c9bcacd009a1170842c1c0737d5afae9`. Check it with `bun scripts/bundle.ts verify <file> --sha256 <digest>` ([trial-bundle.md](../../trial-bundle.md)).
- **Per-trial archive (public, `results/trials`):** [results-trials.4bbe51b15d8d.tar.zst](https://github.com/garrytan/g-harness-evals/releases/download/trials-2026-10-25-gbrain-ladder/results-trials.4bbe51b15d8d.tar.zst), tree sha256 `4bbe51b15d8dcb041ff4236fa62eece8cf10a181ff6b4478da4405a82460dc9b`. 16,100 files (71.2 MB raw, 17.8 MB compressed in 1 part); manifest in `results/trials.manifest.json`. Fetch and verify compressed parts with `bun scripts/archive/trials.ts fetch --manifest docs/benchmarks/2026-10-25-gbrain-ladder/results/trials.manifest.json`, or extract into a fresh directory and verify tree sha256 with `--extract <dir>` (or rebuild with `bun run verify --run 2026-10-25-gbrain-ladder --fetch-archives`).
- Format and how to check a download: [raw-archive.md](../../raw-archive.md).

<!-- data-archive:end -->
