# Reproduce and inspect: 2026-10-25-qm-inner-harness

The [report](report.md) stays as published; the data behind it is linked here.

<!-- data-archive:start (generated from docs/archive/index.json by scripts/archive/raw.ts link) -->
## Data archive

- **Trial bundle (public):** [2026-10-25-qm-inner-harness.bundle.tar.gz](https://github.com/garrytan/g-harness-evals/releases/download/data-2026-10-25-qm-inner-harness/2026-10-25-qm-inner-harness.bundle.tar.gz), sha256 `775157e72b572c132d7431738bd166062379ad7b59f62916d126e776905c2a18`. Check it with `bun scripts/bundle.ts verify <file> --sha256 <digest>` ([trial-bundle.md](../../trial-bundle.md)).
- **Per-trial archive (public, `results/trials`):** [results-trials.9ea0ccfca5a9.tar.zst](https://github.com/garrytan/g-harness-evals/releases/download/trials-2026-10-25-qm-inner-harness/results-trials.9ea0ccfca5a9.tar.zst), tree sha256 `9ea0ccfca5a982620012172e6fccd75203e21c27caaa06ca17368b72c6bdcc7d`. 2,300 files (9.5 MB raw, 2.6 MB compressed in 1 part); manifest in `results/trials.manifest.json`. Fetch and verify compressed parts with `bun scripts/archive/trials.ts fetch --manifest docs/benchmarks/2026-10-25-qm-inner-harness/results/trials.manifest.json`, or extract into a fresh directory and verify tree sha256 with `--extract <dir>` (or rebuild with `bun run verify --run 2026-10-25-qm-inner-harness --fetch-archives`).
- Format and how to check a download: [raw-archive.md](../../raw-archive.md).

<!-- data-archive:end -->
