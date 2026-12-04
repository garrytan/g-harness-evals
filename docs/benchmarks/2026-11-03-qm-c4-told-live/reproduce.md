# Reproduce and inspect: 2026-11-03-qm-c4-told-live

The [report](report.md) stays as published; the data behind it is linked here.

<!-- data-archive:start (generated from docs/archive/index.json by scripts/archive/raw.ts link) -->
## Data archive

- **Raw trial data (private):** [2026-11-03-qm-c4-told-live.manifest.json](https://github.com/garrytan/harness-evals/releases/download/raw-2026-11-03-qm-c4-told-live/2026-11-03-qm-c4-told-live.manifest.json), sha256 `45f3e88b35e2a400e0912aa481ac229ff5ebe42f1f3e4a948ce486e74c67a530`. 13,002 files, 12.4 MB compressed in 1 part, covering qm-opus and qm-sol shard dests in full: results, smoke, VM and fanout logs, ledgers, proxy logs. Keys, tokens, sealed material and personal data were stripped before upload; the manifest lists what was removed. Private because raw transcripts carry the harness vendors' own system prompts, task text and simulated-world credentials, which are not ours to publish.
- **Trial bundle (public):** [2026-11-03-qm-c4-told-live.bundle.tar.gz](https://github.com/garrytan/g-harness-evals/releases/download/data-2026-11-03-qm-c4-told-live/2026-11-03-qm-c4-told-live.bundle.tar.gz), sha256 `9e72cd8a6d347325ebab832ccd61b5aeb7ae3f60957d805c33b353b739ebc097`. Check it with `bun scripts/bundle.ts verify <file> --sha256 <digest>` ([trial-bundle.md](../../trial-bundle.md)).
- **Per-trial archive (public, `results/trials`):** [results-trials.69b00f771c1b.tar.zst](https://github.com/garrytan/g-harness-evals/releases/download/trials-2026-11-03-qm-c4-told-live/results-trials.69b00f771c1b.tar.zst), tree sha256 `69b00f771c1bb8145e327b2c5401773681ab95fc044fe120e2462201907036e6`. 4,140 files (15.9 MB raw, 2.3 MB compressed in 1 part); manifest in `results/trials.manifest.json`. Fetch and verify compressed parts with `bun scripts/archive/trials.ts fetch --manifest docs/benchmarks/2026-11-03-qm-c4-told-live/results/trials.manifest.json`, or extract into a fresh directory and verify tree sha256 with `--extract <dir>` (or rebuild with `bun run verify --run 2026-11-03-qm-c4-told-live --fetch-archives`).
- Format and how to check a download: [raw-archive.md](../../raw-archive.md).

<!-- data-archive:end -->
