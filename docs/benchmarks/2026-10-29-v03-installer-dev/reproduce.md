# Reproduce and inspect: 2026-10-29-v03-installer-dev

The [report](report.md) stays as published; the data behind it is linked here.

<!-- data-archive:start (generated from docs/archive/index.json by scripts/archive/raw.ts link) -->
## Data archive

- **Trial bundle (public):** [2026-10-29-v03-installer-dev.bundle.tar.gz](https://github.com/garrytan/g-harness-evals/releases/download/data-2026-10-29-v03-installer-dev/2026-10-29-v03-installer-dev.bundle.tar.gz), sha256 `0c6e997c74634afaf5f4a613df2f8e4fc4659c2ff3ad5b2513da72ae446309f1`. Check it with `bun scripts/bundle.ts verify <file> --sha256 <digest>` ([trial-bundle.md](../../trial-bundle.md)).
- **Per-trial archive (public, `results/trials`):** [results-trials.e4ce2ffdc1e9.tar.zst](https://github.com/garrytan/g-harness-evals/releases/download/trials-2026-10-29-v03-installer-dev/results-trials.e4ce2ffdc1e9.tar.zst), tree sha256 `e4ce2ffdc1e963ab613d800786aa2ac3e8416161ae95db3aa591a48840db53eb`. 5,400 files (24.6 MB raw, 4.8 MB compressed in 1 part); manifest in `results/trials.manifest.json`. Fetch and verify compressed parts with `bun scripts/archive/trials.ts fetch --manifest docs/benchmarks/2026-10-29-v03-installer-dev/results/trials.manifest.json`, or extract into a fresh directory and verify tree sha256 with `--extract <dir>` (or rebuild with `bun run verify --run 2026-10-29-v03-installer-dev --fetch-archives`).
- Format and how to check a download: [raw-archive.md](../../raw-archive.md).

<!-- data-archive:end -->
