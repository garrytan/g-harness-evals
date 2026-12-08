# Reproduce and inspect: 2026-12-always-on-engineer-w2

The [report](report.md) stays as published; the data behind it is linked here.

- **Public summaries (no login needed):**
  - Official 6-window half-way look: [results/interim/analysis.json](results/interim/analysis.json) and [results/interim/analysis.md](results/interim/analysis.md) (`week-run.json` sha256 `4cf9538cab661e2759fb699a018e5050a7f8b5962e193148cc67d2b4210f90c6`).
  - Exploratory 6-window secondary, descriptive, and sensitivity tables: [results/exploratory/analysis.json](results/exploratory/analysis.json) and [results/exploratory/analysis.md](results/exploratory/analysis.md).
  - Stop causes, 24-shard ledger reconciliation, sandbox hygiene, clean-baseline checks, and tool activation: [results/look-diagnostics.json](results/look-diagnostics.json).
- **Rebuilding from the private raw archive:** unpack `raw-always-on-engineer-w2-2026-12` beside a checkout of public commit `e6c6105d379e8d2633ff30949453054b68f451b8` holding `tasks/week-eng/` and run:
  - Release-fetch audit: `bun scripts/week-eng/week-release-audit.ts --results half1-results --root week-runs --tasks tasks/week-eng --out half1-results/release-fetch.json`
  - Official 6-window half-way look (`results/interim/`): `python3 scripts/week-eng/analysis.py --results half1-results --release-audit half1-results/release-fetch.json --tasks tasks/week-eng --look-windows docs/benchmarks/2026-12-always-on-engineer-w2/look-windows.json --plan docs/benchmarks/2026-12-always-on-engineer-w2/week-run.json`
  - Exploratory 6-window secondary, descriptive, and sensitivity tables (`results/exploratory/`): `python3 scripts/week-eng/analysis.py --results half1-results --release-audit half1-results/release-fetch.json --tasks tasks/week-eng --plan docs/benchmarks/2026-12-always-on-engineer-w2/week-run.json --allow-missing` (omitting `--look-windows` computes the secondary and sensitivity families and stamps `analysis.py`'s default `(final)` Markdown title while recording all 48 unrun second-half cell-windows in `missing`).

<!-- data-archive:start (generated from docs/archive/index.json by scripts/archive/raw.ts link) -->
## Data archive

- **Raw trial data (private):** [always-on-engineer-w2-2026-12.manifest.json](https://github.com/garrytan/harness-evals/releases/download/raw-always-on-engineer-w2-2026-12/always-on-engineer-w2-2026-12.manifest.json), sha256 `991ff903ad0c4a77afba149fcca3d6d5274f0d6efb44c136884999c8dd197c72`. 23,241 files, 243.5 MB compressed in 1 part, covering the counted 6-window half-way look for always-on-engineer-w2-2026-12 (stopped at Half 1, FIX-METHOD): all 16 counted shard folders (8 Opus + 8 recovery Gemini 4 Neon) plus 8 pre-outage Gemini 4 Neon shard folders (3 kept clean quic-go windows and 21 outage-replaced records), all 48 counted extracted week-run record trees (ATIF trajectories, wire-captured proxy requests, sandbox-hygiene checks, grader outputs, setup logs), merged Half 1 analyses, release-fetch audit, and VM/recovery provenance. Keys, tokens, sealed material and personal data were stripped before upload; the manifest lists what was removed. Private because raw transcripts and proxy captures carry harness vendors' system prompts, third-party upstream issue text, and shard billing ledgers, which are not ours to publish.
- Format and how to check a download: [raw-archive.md](../../raw-archive.md).

<!-- data-archive:end -->
