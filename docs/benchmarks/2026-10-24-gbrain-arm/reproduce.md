# Reproduce and inspect: 2026-10-24-gbrain-arm

The [report](report.md) stays as published; the data behind it is linked here.

<!-- data-archive:start (generated from docs/archive/index.json by scripts/archive/raw.ts link) -->
## Data archive

- **Per-trial archive (public, `results/trials`):** [results-trials.07e801641520.tar.zst](https://github.com/garrytan/g-harness-evals/releases/download/trials-2026-10-24-gbrain-arm/results-trials.07e801641520.tar.zst), tree sha256 `07e8016415206fa43653b3b50af6c660bd8d6d3aadd6047f620576f0c76d412c`. 17,236 files (73.7 MB raw, 18.9 MB compressed in 1 part); manifest in `results/trials.manifest.json`. Fetch and verify compressed parts with `bun scripts/archive/trials.ts fetch --manifest docs/benchmarks/2026-10-24-gbrain-arm/results/trials.manifest.json`, or extract into a fresh directory and verify tree sha256 with `--extract <dir>` (or rebuild with `bun run verify --run 2026-10-24-gbrain-arm --fetch-archives`).
- **Not archived in full:** Nothing outside the repository survived (inventory of 2026-11-19), and a public trial bundle could not be built because one path is longer than the bundle's tar format allows; the per-trial files are archived in the public release above.
- Format and how to check a download: [raw-archive.md](../../raw-archive.md).

<!-- data-archive:end -->
