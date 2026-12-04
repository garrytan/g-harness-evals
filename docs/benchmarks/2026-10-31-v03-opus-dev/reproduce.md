# Reproduce and inspect: 2026-10-31-v03-opus-dev

The [report](report.md) stays as published; the data behind it is linked here.

<!-- data-archive:start (generated from docs/archive/index.json by scripts/archive/raw.ts link) -->
## Data archive

- **Trial bundle (public):** [2026-10-31-v03-opus-dev.bundle.tar.gz](https://github.com/garrytan/g-harness-evals/releases/download/data-2026-10-31-v03-opus-dev/2026-10-31-v03-opus-dev.bundle.tar.gz), sha256 `ab08778c0cfa61cf200e8447fd27c9df2559e3070535b7edc3d64b3a9aacea4b`. Check it with `bun scripts/bundle.ts verify <file> --sha256 <digest>` ([trial-bundle.md](../../trial-bundle.md)).
- **Per-trial archive (public, `results/trials`):** [results-trials.45ef33aa56d4.tar.zst](https://github.com/garrytan/g-harness-evals/releases/download/trials-2026-10-31-v03-opus-dev/results-trials.45ef33aa56d4.tar.zst), tree sha256 `45ef33aa56d49b08602fbe6ac72f1075253a32ea2d3f0eb00757d2be5b998d6e`. 5,500 files (27.6 MB raw, 5.7 MB compressed in 1 part); manifest in `results/trials.manifest.json`. Fetch and verify compressed parts with `bun scripts/archive/trials.ts fetch --manifest docs/benchmarks/2026-10-31-v03-opus-dev/results/trials.manifest.json`, or extract into a fresh directory and verify tree sha256 with `--extract <dir>` (or rebuild with `bun run verify --run 2026-10-31-v03-opus-dev --fetch-archives`).
- Format and how to check a download: [raw-archive.md](../../raw-archive.md).

<!-- data-archive:end -->
