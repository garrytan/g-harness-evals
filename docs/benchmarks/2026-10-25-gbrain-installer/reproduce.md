# Reproduce and inspect: 2026-10-25-gbrain-installer

The [report](report.md) stays as published; the data behind it is linked here.

<!-- data-archive:start (generated from docs/archive/index.json by scripts/archive/raw.ts link) -->
## Data archive

- **Trial bundle (public):** [2026-10-25-gbrain-installer.bundle.tar.gz](https://github.com/garrytan/g-harness-evals/releases/download/data-2026-10-25-gbrain-installer/2026-10-25-gbrain-installer.bundle.tar.gz), sha256 `db588d2ef70ff34302780fb1489d3306f7b1c76b5397e46801aa4c62c4419ef1`. Check it with `bun scripts/bundle.ts verify <file> --sha256 <digest>` ([trial-bundle.md](../../trial-bundle.md)).
- **Per-trial archive (public, `results/trials`):** [results-trials.afc215eed908.tar.zst](https://github.com/garrytan/g-harness-evals/releases/download/trials-2026-10-25-gbrain-installer/results-trials.afc215eed908.tar.zst), tree sha256 `afc215eed9082f3419a6706f3e21eb663a17e03179e8d50319527c6efa697f46`. 5,000 files (24.3 MB raw, 5.4 MB compressed in 1 part); manifest in `results/trials.manifest.json`. Fetch and verify compressed parts with `bun scripts/archive/trials.ts fetch --manifest docs/benchmarks/2026-10-25-gbrain-installer/results/trials.manifest.json`, or extract into a fresh directory and verify tree sha256 with `--extract <dir>` (or rebuild with `bun run verify --run 2026-10-25-gbrain-installer --fetch-archives`).
- Format and how to check a download: [raw-archive.md](../../raw-archive.md).

<!-- data-archive:end -->
