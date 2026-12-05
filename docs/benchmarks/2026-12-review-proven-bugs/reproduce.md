# Reproduce and inspect: 2026-12-review-proven-bugs

The [report](report.md) stays as published; the data behind it is linked here.

## Rebuild the numbers (no keys needed)

From the repository root, `bun run verify --run 2026-12-review-proven-bugs` rebuilds the judge check's checked settings and the final analysis from the committed files and compares every number. The two commands it runs:

```sh
R=docs/benchmarks/2026-12-review-proven-bugs/results
bun scripts/review-proven-bugs/score/judge-check.ts score --sample $R/judge-check/sample.json --judge $R/judge/verdicts.jsonl --labels $R/judge-check/panel-labels.jsonl --cells $R/scored/cells.json --write-cells /tmp/cells.checked.json
bun scripts/review-proven-bugs/score/analyze.ts --suite $R/scored/suite.json --sessions $R/scored/sessions.jsonl --judge $R/judge/verdicts.jsonl --adjudication $R/execution-check/adjudication.jsonl --cells $R/scored/cells.checked.json --seed 20261201
```

The second prints [results/analysis/analysis.md](results/analysis/analysis.md); add `--json --out <file>` for [analysis.json](results/analysis/analysis.json).

## Rerun the review sessions

The sessions ran on throwaway Ubicloud VMs, one per group of arms, with `scripts/review-proven-bugs/rig/pilot.ts run` at the commits named in [deviations.md](deviations.md). They need API keys and cost real money; the report's cost table gives the price per review. The raw archive below holds every session's transcript, proxy capture and run log, so the scored table can be rebuilt from it with `pilot.ts score-inputs` without rerunning any model. `score-inputs` writes every unit in the plans. The 11 units left out (Amendment 2 and deviation 4) are listed with their draw positions under `excluded` in [results/scored/suite.json](results/scored/suite.json); drop them and their sessions, QM's included, to get the committed table.

<!-- data-archive:start (generated from docs/archive/index.json by scripts/archive/raw.ts link) -->
## Data archive

- **Raw trial data (private):** [review-proven-bugs-2026-12.manifest.json](https://github.com/garrytan/harness-evals/releases/download/raw-review-proven-bugs-2026-12/review-proven-bugs-2026-12.manifest.json), sha256 `4bfa451195373ce92205bb996713bfe0ff7a2e37129d558097ab9017d1fac4f5`. 604,127 files, 2.9 GB compressed in 2 parts, covering all 10 counted review shards (two halves of five) with session transcripts, proxy captures and run logs, the half-1 and half-2 matching-judge runs, the final judge check, the clean-PR execution check with its per-flag details and sandbox preparation scripts, the scored session table, the final analysis, the half-way look, the final exclusions and run notes. Keys, tokens, sealed material and personal data were stripped before upload; the manifest lists what was removed. Private because raw transcripts carry the harness vendors' own system prompts and the providers' full responses, which are not ours to publish.
- Format and how to check a download: [raw-archive.md](../../raw-archive.md).

<!-- data-archive:end -->
