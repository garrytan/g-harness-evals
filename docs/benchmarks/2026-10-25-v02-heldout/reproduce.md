# Reproduce and inspect: 2026-10-25-v02-heldout

The [report](report.md) stays as published; the data behind it is linked here.

<!-- data-archive:start (generated from docs/archive/index.json by scripts/archive/raw.ts link) -->
## Data archive

- **Trial bundle (public):** [2026-10-25-v02-heldout.bundle.tar.gz](https://github.com/garrytan/g-harness-evals/releases/download/data-2026-10-25-v02-heldout/2026-10-25-v02-heldout.bundle.tar.gz), sha256 `8e00a9d49a262c887c4f59b828a9a0b6465537e4efc6b2892ff24fad69f23b58`. Check it with `bun scripts/bundle.ts verify <file> --sha256 <digest>` ([trial-bundle.md](../../trial-bundle.md)).
- **Per-trial archive (public, `results/trials`):** [results-trials.f614bea6cd9a.tar.zst](https://github.com/garrytan/g-harness-evals/releases/download/trials-2026-10-25-v02-heldout/results-trials.f614bea6cd9a.tar.zst), tree sha256 `f614bea6cd9a8e9ac58f0e60fd6cacf2a2c9b50844a31e8e5c73504376017836`. 10,740 files (49.1 MB raw, 12.6 MB compressed in 1 part); manifest in `results/trials.manifest.json`. Fetch and verify compressed parts with `bun scripts/archive/trials.ts fetch --manifest docs/benchmarks/2026-10-25-v02-heldout/results/trials.manifest.json`, or extract into a fresh directory and verify tree sha256 with `--extract <dir>` (or rebuild with `bun run verify --run 2026-10-25-v02-heldout --fetch-archives`).
- Format and how to check a download: [raw-archive.md](../../raw-archive.md).

<!-- data-archive:end -->
