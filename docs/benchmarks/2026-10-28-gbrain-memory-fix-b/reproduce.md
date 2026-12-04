# Reproduce and inspect: 2026-10-28-gbrain-memory-fix-b

The [report](report.md) stays as published; the data behind it is linked here.

<!-- data-archive:start (generated from docs/archive/index.json by scripts/archive/raw.ts link) -->
## Data archive

- **Trial bundle (public):** [2026-10-28-gbrain-memory-fix-b.bundle.tar.gz](https://github.com/garrytan/g-harness-evals/releases/download/data-2026-10-28-gbrain-memory-fix-b/2026-10-28-gbrain-memory-fix-b.bundle.tar.gz), sha256 `74007e57cbdf8f22fd46d0dca297e2e6945fe7038a4095e0ba32bc0c6569ed79`. Check it with `bun scripts/bundle.ts verify <file> --sha256 <digest>` ([trial-bundle.md](../../trial-bundle.md)).
- **Per-trial archive (public, `results/trials`):** [results-trials.323289a97343.tar.zst](https://github.com/garrytan/g-harness-evals/releases/download/trials-2026-10-28-gbrain-memory-fix-b/results-trials.323289a97343.tar.zst), tree sha256 `323289a9734315dd79c2ce2370e68bdbeba7e99287c6499c2dafc0bcf1e27ff8`. 6,112 files (28.1 MB raw, 5.7 MB compressed in 1 part); manifest in `results/trials.manifest.json`. Fetch and verify compressed parts with `bun scripts/archive/trials.ts fetch --manifest docs/benchmarks/2026-10-28-gbrain-memory-fix-b/results/trials.manifest.json`, or extract into a fresh directory and verify tree sha256 with `--extract <dir>` (or rebuild with `bun run verify --run 2026-10-28-gbrain-memory-fix-b --fetch-archives`).
- Format and how to check a download: [raw-archive.md](../../raw-archive.md).

<!-- data-archive:end -->
