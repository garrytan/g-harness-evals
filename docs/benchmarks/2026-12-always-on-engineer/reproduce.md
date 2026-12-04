# Reproduce and inspect: 2026-12-always-on-engineer

The [report](report.md) stays as published; the data behind it is linked here.

- **Public summaries (no login needed):**
  - Official 15-window half-way look: [results/interim/analysis.json](results/interim/analysis.json) and [results/interim/analysis.md](results/interim/analysis.md) (`week-run.json` sha256 `c36ce7f695f45480ffe2874c343abda07b8eb36fab91494da995091918f5a424`).
  - Exploratory 15-window secondary, descriptive, and sensitivity tables: [results/exploratory/analysis.json](results/exploratory/analysis.json) and [results/exploratory/analysis.md](results/exploratory/analysis.md).
  - Stop causes, 20-shard ledger reconciliation, clean-baseline checks, and tool activation: [results/look-diagnostics.json](results/look-diagnostics.json).
- **Rebuilding from the private raw archive:** unpack `raw-always-on-engineer-2026-12` beside a checkout holding `tasks/week-eng/` (from the private evaluation repository's history at `9853b95bbb75`; the public repository intentionally keeps `scripts/frontier-harbor/{pin-week-eng-2026-12.json,week_arms.py,qm-week.Dockerfile}` at the initial `073da27c8cbc` preregistration snapshot until the Wave 2 runner-fix PR) and run:
  - Release-fetch audit: `bun scripts/week-eng/week-release-audit.ts --results look-gate/merged-look --root week-runs --tasks tasks/week-eng --out look-gate/release-fetch-look.json`
  - Official 15-window half-way look (`results/interim/`): `python3 scripts/week-eng/analysis.py --results look-gate/merged-look --release-audit look-gate/release-fetch-look.json --tasks tasks/week-eng --look-windows docs/benchmarks/2026-12-always-on-engineer/look-windows.json --plan docs/benchmarks/2026-12-always-on-engineer/week-run.json`
  - Exploratory 15-window secondary, descriptive, and sensitivity tables (`results/exploratory/`): `python3 scripts/week-eng/analysis.py --results look-gate/merged-look --release-audit look-gate/release-fetch-look.json --tasks tasks/week-eng --plan docs/benchmarks/2026-12-always-on-engineer/week-run.json --allow-missing` (omitting `--look-windows` computes the secondary and sensitivity families and stamps `analysis.py`'s default `(final)` Markdown title while recording all 150 unrun second-half cell-windows in `missing`).

<!-- data-archive:start (generated from docs/archive/index.json by scripts/archive/raw.ts link) -->
## Data archive

- **Raw trial data (private):** [always-on-engineer-2026-12.manifest.json](https://github.com/garrytan/harness-evals/releases/download/raw-always-on-engineer-2026-12/always-on-engineer-2026-12.manifest.json), sha256 `75fb5f506e9724ef2227754e53494ae21a8fdb17b4cc25f3e6c2aed204301cf7`. 75,863 files, 2.0 GB compressed in 1 part, covering the counted 15-window half-way look (stopped at look, FIX-METHOD): all 20 shard folders (trials.jsonl, ledger.sqlite, manifest.json, run.log, states.jsonl), all 150 extracted week-run record trees (ATIF trajectories, proxy captures, grader outputs, setup logs), merged look-gate analyses and release-fetch audit, and archived discarded v0.60.790.0 setup repros. Keys, tokens, sealed material and personal data were stripped before upload; the manifest lists what was removed. Private because raw transcripts and proxy captures carry harness vendors' system prompts, third-party upstream issue text, and shard billing ledgers, which are not ours to publish.
- Format and how to check a download: [raw-archive.md](../../raw-archive.md).

<!-- data-archive:end -->
