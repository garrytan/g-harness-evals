# Reproduce and inspect: 2026-10-25-gbrain-verbs

The [report](report.md) stays as published; the data behind it is linked here.

<!-- data-archive:start (generated from docs/archive/index.json by scripts/archive/raw.ts link) -->
## Data archive

- **Trial bundle (public):** [2026-10-25-gbrain-verbs.bundle.tar.gz](https://github.com/garrytan/g-harness-evals/releases/download/data-2026-10-25-gbrain-verbs/2026-10-25-gbrain-verbs.bundle.tar.gz), sha256 `a76de8ffd8164df5faf83f09dffe1989b6d9fb58b3afe131e6b33e8aaadc1f08`. Check it with `bun scripts/bundle.ts verify <file> --sha256 <digest>` ([trial-bundle.md](../../trial-bundle.md)).
- **Per-trial archive (public, `results/trials`):** [results-trials.f0b4c7345d0b.tar.zst](https://github.com/garrytan/g-harness-evals/releases/download/trials-2026-10-25-gbrain-verbs/results-trials.f0b4c7345d0b.tar.zst), tree sha256 `f0b4c7345d0b636cc93bcebf8f3522c91fe20462b9a8603692e68484618fd243`. 9,200 files (41.5 MB raw, 9.9 MB compressed in 1 part); manifest in `results/trials.manifest.json`. Fetch and verify compressed parts with `bun scripts/archive/trials.ts fetch --manifest docs/benchmarks/2026-10-25-gbrain-verbs/results/trials.manifest.json`, or extract into a fresh directory and verify tree sha256 with `--extract <dir>` (or rebuild with `bun run verify --run 2026-10-25-gbrain-verbs --fetch-archives`).
- Format and how to check a download: [raw-archive.md](../../raw-archive.md).

<!-- data-archive:end -->
