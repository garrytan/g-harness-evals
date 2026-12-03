# Reproduce and inspect: 2026-10-25-v02-pilot

The [report](report.md) stays as published; the data behind it is linked here.

<!-- data-archive:start (generated from docs/archive/index.json by scripts/archive/raw.ts link) -->
## Data archive

- **Trial bundle (public):** [2026-10-25-v02-pilot.bundle.tar.gz](https://github.com/garrytan/g-harness-evals/releases/download/data-2026-10-25-v02-pilot/2026-10-25-v02-pilot.bundle.tar.gz), sha256 `95aa5987a7a4f3f1ae071c4e7a5bd020316df0739fc80f9fede4f6efec59b536`. Check it with `bun scripts/bundle.ts verify <file> --sha256 <digest>` ([trial-bundle.md](../../trial-bundle.md)).
- **Per-trial archive (public, `results/trials`):** [results-trials.80732c679779.tar.zst](https://github.com/garrytan/g-harness-evals/releases/download/trials-2026-10-25-v02-pilot/results-trials.80732c679779.tar.zst), tree sha256 `80732c67977994198cc30ce2a9b0c404d54ad2e095f9d752fcc0a26bd71aca11`. 2,148 files (9.5 MB raw, 2.3 MB compressed in 1 part); manifest in `results/trials.manifest.json`. Fetch and verify compressed parts with `bun scripts/archive/trials.ts fetch --manifest docs/benchmarks/2026-10-25-v02-pilot/results/trials.manifest.json`, or extract into a fresh directory and verify tree sha256 with `--extract <dir>` (or rebuild with `bun run verify --run 2026-10-25-v02-pilot --fetch-archives`).
- Format and how to check a download: [raw-archive.md](../../raw-archive.md).

<!-- data-archive:end -->
