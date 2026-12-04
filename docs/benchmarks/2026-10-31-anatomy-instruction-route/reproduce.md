# Reproduce and inspect: 2026-10-31-anatomy-instruction-route

The [report](report.md) stays as published; the data behind it is linked here.

<!-- data-archive:start (generated from docs/archive/index.json by scripts/archive/raw.ts link) -->
## Data archive

- **Trial bundle (public):** [2026-10-31-anatomy-instruction-route.bundle.tar.gz](https://github.com/garrytan/g-harness-evals/releases/download/data-2026-10-31-anatomy-instruction-route/2026-10-31-anatomy-instruction-route.bundle.tar.gz), sha256 `e3647cc44412f6dbb23f69bb128b1ab1061b1abdc1839ac30146031b2f718ca6`. Check it with `bun scripts/bundle.ts verify <file> --sha256 <digest>` ([trial-bundle.md](../../trial-bundle.md)).
- **Per-trial archive (public, `results/trials`):** [results-trials.c55cfbd10426.tar.zst](https://github.com/garrytan/g-harness-evals/releases/download/trials-2026-10-31-anatomy-instruction-route/results-trials.c55cfbd10426.tar.zst), tree sha256 `c55cfbd10426ebd87b5f779459aa21cc88da30555dd8ed00a5dd9661cf3f0ffe`. 8,275 files (33.3 MB raw, 6.4 MB compressed in 1 part); manifest in `results/trials.manifest.json`. Fetch and verify compressed parts with `bun scripts/archive/trials.ts fetch --manifest docs/benchmarks/2026-10-31-anatomy-instruction-route/results/trials.manifest.json`, or extract into a fresh directory and verify tree sha256 with `--extract <dir>` (or rebuild with `bun run verify --run 2026-10-31-anatomy-instruction-route --fetch-archives`).
- Format and how to check a download: [raw-archive.md](../../raw-archive.md).

<!-- data-archive:end -->
