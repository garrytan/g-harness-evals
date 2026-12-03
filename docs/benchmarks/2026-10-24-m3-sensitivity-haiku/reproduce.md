# Reproduce and inspect: 2026-10-24-m3-sensitivity-haiku

The [report](report.md) stays as published; the data behind it is linked here.

<!-- data-archive:start (generated from docs/archive/index.json by scripts/archive/raw.ts link) -->
## Data archive

- **Trial bundle (public):** [2026-10-24-m3-sensitivity-haiku.bundle.tar.gz](https://github.com/garrytan/g-harness-evals/releases/download/data-2026-10-24-m3-sensitivity-haiku/2026-10-24-m3-sensitivity-haiku.bundle.tar.gz), sha256 `2f924ff581e449a8ebeda4d7bd63b743b4305a7f94e40cedf09143d7bde6b514`. Check it with `bun scripts/bundle.ts verify <file> --sha256 <digest>` ([trial-bundle.md](../../trial-bundle.md)).
- **Per-trial archive (public, `results/trials`):** [results-trials.e16bfbc40b89.tar.zst](https://github.com/garrytan/g-harness-evals/releases/download/trials-2026-10-24-m3-sensitivity-haiku/results-trials.e16bfbc40b89.tar.zst), tree sha256 `e16bfbc40b896faac409c6cc7076ea97c77e82bcab033c1c78a3e091c7a288b9`. 3,450 files (14.2 MB raw, 3.8 MB compressed in 1 part); manifest in `results/trials.manifest.json`. Fetch and verify compressed parts with `bun scripts/archive/trials.ts fetch --manifest docs/benchmarks/2026-10-24-m3-sensitivity-haiku/results/trials.manifest.json`, or extract into a fresh directory and verify tree sha256 with `--extract <dir>` (or rebuild with `bun run verify --run 2026-10-24-m3-sensitivity-haiku --fetch-archives`).
- Format and how to check a download: [raw-archive.md](../../raw-archive.md).

<!-- data-archive:end -->
