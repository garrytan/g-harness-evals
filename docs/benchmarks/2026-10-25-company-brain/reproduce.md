# Reproduce and inspect: 2026-10-25-company-brain

The [report](report.md) stays as published; the data behind it is linked here.

<!-- data-archive:start (generated from docs/archive/index.json by scripts/archive/raw.ts link) -->
## Data archive

- **Trial bundle (public):** [2026-10-25-company-brain.bundle.tar.gz](https://github.com/garrytan/g-harness-evals/releases/download/data-2026-10-25-company-brain/2026-10-25-company-brain.bundle.tar.gz), sha256 `57f639dd0d459658da610ec939e301949dc6ddb711340db76ec686542a993a73`. Check it with `bun scripts/bundle.ts verify <file> --sha256 <digest>` ([trial-bundle.md](../../trial-bundle.md)).
- **Per-trial archive (public, `results/trials`):** [results-trials.abd8048e6627.tar.zst](https://github.com/garrytan/g-harness-evals/releases/download/trials-2026-10-25-company-brain/results-trials.abd8048e6627.tar.zst), tree sha256 `abd8048e6627b82933d4cafddc4bb21e93d952d7274bfce3ac6cc320c04ea05f`. 9,742 files (44.7 MB raw, 11.5 MB compressed in 1 part); manifest in `results/trials.manifest.json`. Fetch and verify compressed parts with `bun scripts/archive/trials.ts fetch --manifest docs/benchmarks/2026-10-25-company-brain/results/trials.manifest.json`, or extract into a fresh directory and verify tree sha256 with `--extract <dir>` (or rebuild with `bun run verify --run 2026-10-25-company-brain --fetch-archives`).
- Format and how to check a download: [raw-archive.md](../../raw-archive.md).

<!-- data-archive:end -->
