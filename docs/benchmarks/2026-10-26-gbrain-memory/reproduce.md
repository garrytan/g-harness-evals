# Reproduce and inspect: 2026-10-26-gbrain-memory

The [report](report.md) stays as published; the data behind it is linked here.

<!-- data-archive:start (generated from docs/archive/index.json by scripts/archive/raw.ts link) -->
## Data archive

- **Trial bundle (public):** [2026-10-26-gbrain-memory.bundle.tar.gz](https://github.com/garrytan/g-harness-evals/releases/download/data-2026-10-26-gbrain-memory/2026-10-26-gbrain-memory.bundle.tar.gz), sha256 `39246d635303a6aec7e8e792d2fd79a8ccdcd8a9e1033d84b8738b52fcf9faa6`. Check it with `bun scripts/bundle.ts verify <file> --sha256 <digest>` ([trial-bundle.md](../../trial-bundle.md)).
- **Per-trial archive (public, `results/trials`):** [results-trials.5736b17767f8.tar.zst](https://github.com/garrytan/g-harness-evals/releases/download/trials-2026-10-26-gbrain-memory/results-trials.5736b17767f8.tar.zst), tree sha256 `5736b17767f8be3d21517477d3bdd4870dec585374ab22ce3f60a5852c50fed7`. 10,734 files (52.0 MB raw, 11.7 MB compressed in 1 part); manifest in `results/trials.manifest.json`. Fetch and verify compressed parts with `bun scripts/archive/trials.ts fetch --manifest docs/benchmarks/2026-10-26-gbrain-memory/results/trials.manifest.json`, or extract into a fresh directory and verify tree sha256 with `--extract <dir>` (or rebuild with `bun run verify --run 2026-10-26-gbrain-memory --fetch-archives`).
- Format and how to check a download: [raw-archive.md](../../raw-archive.md).

<!-- data-archive:end -->
