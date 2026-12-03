# Reproduce and inspect: 2026-10-25-qm-probes

The [report](report.md) stays as published; the data behind it is linked here.

<!-- data-archive:start (generated from docs/archive/index.json by scripts/archive/raw.ts link) -->
## Data archive

- **Trial bundle (public):** [2026-10-25-qm-probes.bundle.tar.gz](https://github.com/garrytan/g-harness-evals/releases/download/data-2026-10-25-qm-probes/2026-10-25-qm-probes.bundle.tar.gz), sha256 `a668c1dff12b6aea49801c8f6c498f8e00914813b8031a26f62d4da8eaa0074f`. Check it with `bun scripts/bundle.ts verify <file> --sha256 <digest>` ([trial-bundle.md](../../trial-bundle.md)).
- **Per-trial archive (public, `results/trials`):** [results-trials.bfa39a09bd14.tar.zst](https://github.com/garrytan/g-harness-evals/releases/download/trials-2026-10-25-qm-probes/results-trials.bfa39a09bd14.tar.zst), tree sha256 `bfa39a09bd1423f8b5c6f8e6fa50be3fd5934da33141d5ae787ce12f1fd68ab2`. 1,044 files (4.1 MB raw, 0.9 MB compressed in 1 part); manifest in `results/trials.manifest.json`. Fetch and verify compressed parts with `bun scripts/archive/trials.ts fetch --manifest docs/benchmarks/2026-10-25-qm-probes/results/trials.manifest.json`, or extract into a fresh directory and verify tree sha256 with `--extract <dir>` (or rebuild with `bun run verify --run 2026-10-25-qm-probes --fetch-archives`).
- Format and how to check a download: [raw-archive.md](../../raw-archive.md).

<!-- data-archive:end -->
