# Reproduce and inspect: 2026-10-30-host-harness-pilot

The [report](report.md) stays as published; the data behind it is linked here.

<!-- data-archive:start (generated from docs/archive/index.json by scripts/archive/raw.ts link) -->
## Data archive

- **Trial bundle (public):** [2026-10-30-host-harness-pilot.bundle.tar.gz](https://github.com/garrytan/g-harness-evals/releases/download/data-2026-10-30-host-harness-pilot/2026-10-30-host-harness-pilot.bundle.tar.gz), sha256 `e715fe1726d7be289f79fe9040e10de60825843d886cb21f50f9805c2c05cd67`. Check it with `bun scripts/bundle.ts verify <file> --sha256 <digest>` ([trial-bundle.md](../../trial-bundle.md)).
- **Per-trial archive (public, `results/trials`):** [results-trials.d310149de4c9.tar.zst](https://github.com/garrytan/g-harness-evals/releases/download/trials-2026-10-30-host-harness-pilot/results-trials.d310149de4c9.tar.zst), tree sha256 `d310149de4c9f050cd4e4878ec4d60307b1c5617f390041f632422009877acd4`. 11,250 files (50.6 MB raw, 10.5 MB compressed in 1 part); manifest in `results/trials.manifest.json`. Fetch and verify compressed parts with `bun scripts/archive/trials.ts fetch --manifest docs/benchmarks/2026-10-30-host-harness-pilot/results/trials.manifest.json`, or extract into a fresh directory and verify tree sha256 with `--extract <dir>` (or rebuild with `bun run verify --run 2026-10-30-host-harness-pilot --fetch-archives`).
- Format and how to check a download: [raw-archive.md](../../raw-archive.md).

<!-- data-archive:end -->
