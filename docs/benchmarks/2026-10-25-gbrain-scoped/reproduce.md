# Reproduce and inspect: 2026-10-25-gbrain-scoped

The [report](report.md) stays as published; the data behind it is linked here.

<!-- data-archive:start (generated from docs/archive/index.json by scripts/archive/raw.ts link) -->
## Data archive

- **Trial bundle (public):** [2026-10-25-gbrain-scoped.bundle.tar.gz](https://github.com/garrytan/g-harness-evals/releases/download/data-2026-10-25-gbrain-scoped/2026-10-25-gbrain-scoped.bundle.tar.gz), sha256 `adda6f5dcb4e923862e30050d6eafa8737ea824e1744c78aeb37a991ab7a19b1`. Check it with `bun scripts/bundle.ts verify <file> --sha256 <digest>` ([trial-bundle.md](../../trial-bundle.md)).
- **Per-trial archive (public, `results/trials`):** [results-trials.bbcbab880a3c.tar.zst](https://github.com/garrytan/g-harness-evals/releases/download/trials-2026-10-25-gbrain-scoped/results-trials.bbcbab880a3c.tar.zst), tree sha256 `bbcbab880a3c40727a8b901e8c23e4ef53ec35d9ff7917814592037b8c04d78a`. 4,600 files (47.4 MB raw, 0.9 MB compressed in 1 part); manifest in `results/trials.manifest.json`. Fetch and verify compressed parts with `bun scripts/archive/trials.ts fetch --manifest docs/benchmarks/2026-10-25-gbrain-scoped/results/trials.manifest.json`, or extract into a fresh directory and verify tree sha256 with `--extract <dir>` (or rebuild with `bun run verify --run 2026-10-25-gbrain-scoped --fetch-archives`).
- Format and how to check a download: [raw-archive.md](../../raw-archive.md).

<!-- data-archive:end -->
