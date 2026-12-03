# Reproduce and inspect: 2026-11-10-harness-zero-h2h-recall-rerun

The [report](report.md) stays as published; the data behind it is linked here.

<!-- data-archive:start (generated from docs/archive/index.json by scripts/archive/raw.ts link) -->
## Data archive

- **Raw trial data (private):** [2026-11-10-harness-zero-h2h-recall-rerun.manifest.json](https://github.com/garrytan/harness-evals/releases/download/raw-2026-11-10-harness-zero-h2h-recall-rerun/2026-11-10-harness-zero-h2h-recall-rerun.manifest.json), sha256 `c86eca44e7b05be5866312d7eb4f929d5f899dfcb228939473b3c5141aa9be55`. 2,809 files, 1.7 MB compressed in 1 part, covering recall rerun: 5 shard folders (cc-opus-cr, gb-cc-conv, gb-zl-off-conv, gb-zl-on-conv, zl-opus-cr) with results, smoke, ledgers and logs; published/ merged trials. Keys, tokens, sealed material and personal data were stripped before upload; the manifest lists what was removed. Private because raw transcripts carry the harness vendors' own system prompts, task text and simulated-world credentials, which are not ours to publish.
- **Trial bundle (public):** [2026-11-10-harness-zero-h2h-recall-rerun.bundle.tar.gz](https://github.com/garrytan/g-harness-evals/releases/download/data-2026-11-10-harness-zero-h2h-recall-rerun/2026-11-10-harness-zero-h2h-recall-rerun.bundle.tar.gz), sha256 `64425825a10548532df225e1bd08765ed68e823a2a51ca2117b77081ff84399d`. Check it with `bun scripts/bundle.ts verify <file> --sha256 <digest>` ([trial-bundle.md](../../trial-bundle.md)).
- **Per-trial archive (public, `results/trials`):** [results-trials.8e3340c2af63.tar.zst](https://github.com/garrytan/g-harness-evals/releases/download/trials-2026-11-10-harness-zero-h2h-recall-rerun/results-trials.8e3340c2af63.tar.zst), tree sha256 `8e3340c2af63d088efe276716b35a0e987406899137173164842b5015ca391b1`. 846 files (4.7 MB raw, 0.9 MB compressed in 1 part); manifest in `results/trials.manifest.json`. Fetch and verify compressed parts with `bun scripts/archive/trials.ts fetch --manifest docs/benchmarks/2026-11-10-harness-zero-h2h-recall-rerun/results/trials.manifest.json`, or extract into a fresh directory and verify tree sha256 with `--extract <dir>` (or rebuild with `bun run verify --run 2026-11-10-harness-zero-h2h-recall-rerun --fetch-archives`).
- Format and how to check a download: [raw-archive.md](../../raw-archive.md).

<!-- data-archive:end -->
