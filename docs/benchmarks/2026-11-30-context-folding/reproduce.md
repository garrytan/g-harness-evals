# Reproduce and inspect: 2026-11-30-context-folding

The [report](report.md) stays as published. The data behind it is linked here.

## Which code ran

- **Every counted trial ran at `855139127b29`** (pre-data Amendment 1), except 4 Sol context-tool trials of the top-up, which ran at `bc5383a5bdea` (post-data Amendment 2). Their attestations name the preregistration at `25c99cf0e0f8`, and the 4 Sol top-up trials name `bc5383a5bdea`, which adds Amendment 2 to it.
- These are commits in the private evaluation repository's history from before the public cutover, so a public clone does not have them. The same provenance note is used for return-to-project-2026-12. Here, the preregistration is #704 (`6cad657b53`), and the two commits before the results commit carry the text of Amendments 1 and 2 and their `prereg-harbor.json` and `install-check-prereg.json` edits.
- The code half of Amendment 1 and the run scripts (`plan.ts`, `to-trials.ts`, `merge-stages.ts`, `context-audit.ts`, `d1-analyze.ts`) are not in the public tree yet. They come over with the rest of the runner scripts.

## Rebuild the analysis

These need `scripts/frontier-harbor/d1-analyze.ts`, which is only in the private working repository for now. Both rebuild byte-identical outputs from committed files ([scripts/verify/runs/2026-11-30-context-folding.json](../../../scripts/verify/runs/2026-11-30-context-folding.json)):

```sh
R=docs/benchmarks/2026-11-30-context-folding
# With the top-up (post-data, Amendment 2)
bun scripts/frontier-harbor/d1-analyze.ts --audit $R/results/merged/context-audit.jsonl --trials $R/results/merged/trials.jsonl --spec $R/analysis-spec.json --out $R/results/analysis
# As preregistered (16 trials missing)
bun scripts/frontier-harbor/d1-analyze.ts --audit $R/results/as-preregistered/context-audit.jsonl --trials $R/results/as-preregistered/trials.jsonl --spec $R/analysis-spec.json --out $R/results/analysis-as-preregistered
```

- **What the inputs are.** `results/merged/trials.jsonl` is the 1,440 records after `merge-stages.ts` put the 16 top-up records in place of the refused ones (`results/merged/merge.json`). `results/as-preregistered/trials.jsonl` is the five counted shards before the top-up. Each `context-audit.jsonl` is `context-audit.ts`'s per-trial reading of the proxy capture: largest request, breaches, unknown sizes, folds, unfolds, compactions and context-tool calls.
- **Worst-case bounds.** `results/analysis-bound-missing-as-fail/` and `results/analysis-bound-missing-as-pass/` come from the same script, run on a copy of the as-preregistered records in which the 16 refused attempts' records are graded all fails and all passes. Each keeps the partial spend its refused attempt had, so the bounds move grades only. Those two copies are in the raw archive below, under `analysis-work/`.
- **Per-shard receipts.** `results/merged/shards/<shard>/{counted,rerun1}/` holds each shard's accounting, attestation and clean-run preflight. The shard run summaries, ledgers, proxy usage logs and machine records stay in the private raw archive.

<!-- data-archive:start (generated from docs/archive/index.json by scripts/archive/raw.ts link) -->
## Data archive

- **Raw trial data (private):** [2026-11-30-context-folding.manifest.json](https://github.com/garrytan/harness-evals/releases/download/raw-2026-11-30-context-folding/2026-11-30-context-folding.manifest.json), sha256 `b1c136c80257c0bb7ec1fcc46303365374d3b43760bf8f69d1bd24db3fce0f0b`. 42,744 files, 436.0 MB compressed in 1 part, covering the five counted shards (Opus 5.5 and GPT-6.2 Sol, plain, fold and the Sol context tool, both halves) with trials, proxy captures and usage logs, ledgers, run summaries and machine records; the rerun1 top-up of the 16 trials the shard limits stopped; slimmed install-check reports; and the analysis working folder with the worst-case bound inputs. Keys, tokens, sealed material and personal data were stripped before upload; the manifest lists what was removed. Private because raw transcripts and proxy captures carry OpenClaw's own system prompt, task text and the providers' full responses, which are not ours to publish.
- Format and how to check a download: [raw-archive.md](../../raw-archive.md).

<!-- data-archive:end -->
