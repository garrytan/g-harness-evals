# Reproduce and inspect: 2026-10-29-v03-pilot

The [report](report.md) stays as published; the data behind it is linked here.

<!-- data-archive:start (generated from docs/archive/index.json by scripts/archive/raw.ts link) -->
## Data archive

- **Trial bundle (public):** [2026-10-29-v03-pilot.bundle.tar.gz](https://github.com/garrytan/g-harness-evals/releases/download/data-2026-10-29-v03-pilot/2026-10-29-v03-pilot.bundle.tar.gz), sha256 `be608465d5ba9dd03ecd2ab46e52e9ec479d8ae31d607195a4b2df2732c67938`. Check it with `bun scripts/bundle.ts verify <file> --sha256 <digest>` ([trial-bundle.md](../../trial-bundle.md)).
- **Per-trial archive (public, `results/trials`):** [results-trials.4d0db0049814.tar.zst](https://github.com/garrytan/g-harness-evals/releases/download/trials-2026-10-29-v03-pilot/results-trials.4d0db0049814.tar.zst), tree sha256 `4d0db00498144b0c4b38a4c7193890669a23a9312e3cb449d5f39383d0704cc2`. 13,180 files (62.6 MB raw, 12.4 MB compressed in 1 part); manifest in `results/trials.manifest.json`. Fetch and verify compressed parts with `bun scripts/archive/trials.ts fetch --manifest docs/benchmarks/2026-10-29-v03-pilot/results/trials.manifest.json`, or extract into a fresh directory and verify tree sha256 with `--extract <dir>` (or rebuild with `bun run verify --run 2026-10-29-v03-pilot --fetch-archives`).
- Format and how to check a download: [raw-archive.md](../../raw-archive.md).

<!-- data-archive:end -->
