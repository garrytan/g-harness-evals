# Reproduce and inspect: 2026-10-30-v03-ar-reread

The [report](report.md) stays as published; the data behind it is linked here.

<!-- data-archive:start (generated from docs/archive/index.json by scripts/archive/raw.ts link) -->
## Data archive

- **Trial bundle (public):** [2026-10-30-v03-ar-reread.bundle.tar.gz](https://github.com/garrytan/g-harness-evals/releases/download/data-2026-10-30-v03-ar-reread/2026-10-30-v03-ar-reread.bundle.tar.gz), sha256 `eb14ddb47fb28b758202f8436d6b22e61803c49fbd52fa81fe773499cfc645f6`. Check it with `bun scripts/bundle.ts verify <file> --sha256 <digest>` ([trial-bundle.md](../../trial-bundle.md)).
- **Per-trial archive (public, `results/trials`):** [results-trials.54ec2c6cc439.tar.zst](https://github.com/garrytan/g-harness-evals/releases/download/trials-2026-10-30-v03-ar-reread/results-trials.54ec2c6cc439.tar.zst), tree sha256 `54ec2c6cc4393f128ba42c8b084b186ed634d47ad45f0a4b252cd5fe983c6088`. 820 files (4.7 MB raw, 1.0 MB compressed in 1 part); manifest in `results/trials.manifest.json`. Fetch and verify compressed parts with `bun scripts/archive/trials.ts fetch --manifest docs/benchmarks/2026-10-30-v03-ar-reread/results/trials.manifest.json`, or extract into a fresh directory and verify tree sha256 with `--extract <dir>` (or rebuild with `bun run verify --run 2026-10-30-v03-ar-reread --fetch-archives`).
- Format and how to check a download: [raw-archive.md](../../raw-archive.md).

<!-- data-archive:end -->
