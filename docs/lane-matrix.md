# Regression vs Capability lanes and per-slice matrix

Takeaways:

- Eval tasks split cleanly into two operational roles: a near-100% **Regression lane** that catches regressions in CI, and a 40% to 70% **Capability lane** that carries headroom to distinguish models and harnesses.
- Reporting exact combinatorial `pass^3` consistency alongside `pass@1` exposes flaky solves that single-try pass rates hide.
- Comparing a slice matrix against a baseline flags any `>2%` pass-rate drop or `>20%` cost or latency spike and can gate CI with `--fail-on-regression`.

## Lane classification and graduation rules

Every task and every slice is classified from its task-weighted `pass@1` pass rate:

| Lane | Pass rate band | Operational role |
|---|---|---|
| Regression | `>= 95%` | Graduated saturated tasks and suites that gate CI regressions |
| Watch | `> 70%` and `< 95%` | Approaching saturation; monitor before graduating |
| Capability | `40%` to `70%` (inclusive) | Active headroom band for comparing harnesses and model changes |
| Floor | `< 40%` | Below headroom band; inspect task difficulty or failure modes |
| Unscored | no scored trials | Excluded from scoring until valid scored trials exist |

Tasks and slices reaching `>= 95%` appear under `graduation_candidates` in the JSON output and Markdown table. Each candidate notes whether it meets the repetition floor (default `>= 3` scored repetitions) and shows its `pass^3` consistency so noisy tasks are not locked into CI prematurely.

## Per-slice capability x cost x latency matrix

[scripts/analysis/lane-matrix.ts](../scripts/analysis/lane-matrix.ts) reads standard `trials.jsonl` records (with optional `manifest.json` or `--slice-map`) or generic trial JSON/JSONL rows. Scoring matches [scripts/matrix-analysis.ts](../scripts/matrix-analysis.ts): `model_error`, `infra_error`, and `exam_fault` are excluded from the denominator and counted separately, while `harness_error` counts as a fail. When rows carry `cell`, `harness`, or `model` (including via `--manifest`), rows are stratified by `(cell / harness+model, slice)` so distinct harnesses and models sharing a slice never pool into a composite number. Cells with `harness: "scripted"` (oracle or mutation controls) are excluded by default unless `--include-scripted` is passed.

For each slice, the matrix reports:

- `pass@1` (task-weighted mean with a 95% task bootstrap interval via [runner/stats/frontier.ts](../runner/stats/frontier.ts) when at least 2 tasks are scored)
- `pass^k` consistency (default `k = 3`, exact combinatorial `C(c, k) / C(n, k)` over tasks with at least `k` scored attempts; reported as `n/a` when fewer than `k` attempts exist)
- Median and mean USD cost per scored trial, plus total spend and cost per solve across all attempts (including excluded `model_error`, `infra_error`, and `exam_fault` spend per [docs/methodology.md](methodology.md) item 10; `per_solve` is `null` when any attempt lacks a price)
- Median and nearest-rank p95 latency in milliseconds

## Regression alarms and CI gating

Passing `--baseline <baseline-matrix.json>` compares each slice against a recorded baseline matrix:

- `REG-PASS-DROP`: matched baseline task cohort (or overall slice) `pass@1` dropped by more than `2.0` percentage points (`--max-pass-drop`), preventing newly added easy tasks from diluting drops on baseline tasks
- `REG-COST-MEDIAN-SPIKE` / `REG-COST-MEAN-SPIKE`: slice median or mean cost increased by more than `20%` (`--max-cost-spike`)
- `REG-LATENCY-MEDIAN-SPIKE` / `REG-LATENCY-P95-SPIKE`: slice median or p95 latency increased by more than `20%` (`--max-latency-spike`)
- `REG-METRIC-MISSING`: a cost or latency metric recorded in the baseline disappeared (`null`) in the current run
- `REG-SLICE-MISSING`: a baseline Regression-lane slice is absent or unscored in the current run
- `REG-TASK-COVERAGE-DROP`: one or more tasks scored in the baseline slice are missing or unscored in the current run

Pass `--regression-lane-only` to restrict alarms to slices whose baseline lane is `regression`, and pass `--fail-on-regression` (requires `--baseline`) to exit with status `1` whenever any alarm fires. Runs whose explicit `--manifest` or sibling `manifest.json` beside `--input` carries any truthy `sealed` marker (boolean or runner receipt object) or `split: "heldout"` are refused before printing task identifiers.

## CLI usage

```bash
bun scripts/analysis/lane-matrix.ts \
  --input results/my-run/trials.jsonl \
  --manifest results/my-run/manifest.json \
  --baseline results/baseline/lane-matrix.json \
  --fail-on-regression \
  --out-json results/my-run/lane-matrix.json \
  --out-md results/my-run/lane-matrix.md
```

Exit codes: `0` clean (or alarms reported without `--fail-on-regression`), `1` regression alarm with `--fail-on-regression`, `2` invalid input or schema error.
