# Reproduce and inspect: 2026-10-23-m2-pilot

The [report](report.md) stays as published; the data behind it is linked here.

<!-- data-archive:start (generated from docs/archive/index.json by scripts/archive/raw.ts link) -->
## Data archive

- **Trial bundle (public):** [2026-10-23-m2-pilot.bundle.tar.gz](https://github.com/garrytan/g-harness-evals/releases/download/data-2026-10-23-m2-pilot/2026-10-23-m2-pilot.bundle.tar.gz), sha256 `63832f1fdeaaefb4d5a8497eb23806919332a2a81dc2cbaf4858b6bfa98d25c5`. Check it with `bun scripts/bundle.ts verify <file> --sha256 <digest>` ([trial-bundle.md](../../trial-bundle.md)).
- **Per-trial archive (public, `results/trials`):** [results-trials.9b2c0030feae.tar.zst](https://github.com/garrytan/g-harness-evals/releases/download/trials-2026-10-23-m2-pilot/results-trials.9b2c0030feae.tar.zst), tree sha256 `9b2c0030feae52975bc3789219bc210c438858e162ac6be3641ea1495ed158b9`. 1,710 files (7.0 MB raw, 1.8 MB compressed in 1 part); manifest in `results/trials.manifest.json`. Fetch and verify compressed parts with `bun scripts/archive/trials.ts fetch --manifest docs/benchmarks/2026-10-23-m2-pilot/results/trials.manifest.json`, or extract into a fresh directory and verify tree sha256 with `--extract <dir>` (or rebuild with `bun run verify --run 2026-10-23-m2-pilot --fetch-archives`).
- Format and how to check a download: [raw-archive.md](../../raw-archive.md).

<!-- data-archive:end -->
