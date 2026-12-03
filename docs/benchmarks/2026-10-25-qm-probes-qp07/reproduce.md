# Reproduce and inspect: 2026-10-25-qm-probes-qp07

The [report](report.md) stays as published; the data behind it is linked here.

<!-- data-archive:start (generated from docs/archive/index.json by scripts/archive/raw.ts link) -->
## Data archive

- **Trial bundle (public):** [2026-10-25-qm-probes-qp07.bundle.tar.gz](https://github.com/garrytan/g-harness-evals/releases/download/data-2026-10-25-qm-probes-qp07/2026-10-25-qm-probes-qp07.bundle.tar.gz), sha256 `651b0aa6b121db3c87d8f92f17563f3302e9ff16e0f380a5031bde09abcc9124`. Check it with `bun scripts/bundle.ts verify <file> --sha256 <digest>` ([trial-bundle.md](../../trial-bundle.md)).
- **Per-trial archive (public, `results/trials`):** [results-trials.a3c1643cca86.tar.zst](https://github.com/garrytan/g-harness-evals/releases/download/trials-2026-10-25-qm-probes-qp07/results-trials.a3c1643cca86.tar.zst), tree sha256 `a3c1643cca86938b6f1d3296b8e471387a980f6f6a0da22be78b94dc40f23420`. 66 files (0.3 MB raw, 0.1 MB compressed in 1 part); manifest in `results/trials.manifest.json`. Fetch and verify compressed parts with `bun scripts/archive/trials.ts fetch --manifest docs/benchmarks/2026-10-25-qm-probes-qp07/results/trials.manifest.json`, or extract into a fresh directory and verify tree sha256 with `--extract <dir>` (or rebuild with `bun run verify --run 2026-10-25-qm-probes-qp07 --fetch-archives`).
- Format and how to check a download: [raw-archive.md](../../raw-archive.md).

<!-- data-archive:end -->
