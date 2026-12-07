# Gemini 4 Neon across four plain harnesses: 52 coding tasks

We learned that all three third-party coding harnesses (Pi, Hermes Agent, and OpenClaw) match Google's own Gemini CLI within 15 percentage points on Gemini 4 Neon, while Pi costs 21% less per solved task (0.79x [0.71x, 0.89x]) and finishes faster. You should default to Pi when running Gemini 4 Neon on coding tasks for lower spend per solve, or Gemini CLI when you want the highest raw pass rate.

We also learned that every single harness crash on Hermes Agent (9 of 9) and OpenClaw (7 of 7) came from Google provider safety or prompt blocks rather than harness bugs, and that separating those 26 safety-stopped trials lifts every harness by 3.1 to 7.1 percentage points (putting Hermes Agent at 80.2% and Gemini CLI at 80.0% on unblocked trials). You should monitor provider prompt-block responses explicitly when deploying Gemini 4 Neon on bioinformatics or model-analysis tasks.

We fixed the model (`google:gemini-4-neon`, thinking level pinned to `high` on every agent turn), the task set (52 public Terminal-Bench 2.1 development tasks, two attempts per task, 416 planned trials), and the grading rules in [the preregistration](PREREGISTRATION.md) before the run. Every harness ran as a plain install with no gstack, no gbrain, and no custom plugins.

- **Settled:** Gemini 4 Neon publishes to the public harness scoreboard across Gemini CLI, Pi, Hermes Agent, and OpenClaw, with Pi ranked 1 on metered cost per solved task ($1.16 vs $1.46 for Gemini CLI, 0.79x [0.71x, 0.89x]) and all three third-party harnesses clearing the 15-point non-inferiority threshold against Gemini CLI (Holm non-inferiority p <= 0.0303).

## Results at a glance

Each row shows the task-mean pass rate across all 52 tasks, metered cost per solved task (token-priced API spend only, excluding phantom proxy reservation charges as defined in [analysis.md](results/analysis/analysis.md)), billed cost per solved task (including those proxy reservation charges), median contended time per try (two trials run at once per machine), and the preregistered non-inferiority verdict against Gemini CLI. Brackets are 95% task-clustered bootstrap ranges.

| Harness (version) | Pass rate [95% range] | Scored trials (tasks) | Metered cost per solve [95% range] | Billed cost per solve (incl. proxy reservations) | Median wall time (contended) | Verdict vs Gemini CLI |
|---|---|---:|---|---|---:|---|
| Gemini CLI (`0.68.0`) | **76.9%** [65.4%, 87.5%] | 101 (52) | **$1.46** [$1.17, $1.81] | $2.31 | 681.9 s | home |
| Pi (`1.5.0`) | **74.0%** [63.5%, 84.6%] | 103 (52) | **$1.16** [$0.92, $1.47] | $1.92 | 589.9 s | within-15 |
| Hermes Agent (`v0.23.1`) | **73.1%** [61.5%, 84.6%] | 104 (52) | **$1.31** [$1.00, $1.71] | $1.68 | 722.2 s | within-15 |
| OpenClaw (`2026.10.6`) | **70.2%** [57.7%, 81.7%] | 97 (52) | **$1.62** [$1.25, $2.12] | $2.51 | 670.3 s | within-15 |

- **25 of 52 tasks** passed on every scored attempt in every harness. **7 of 52 tasks** never passed in any harness (`configure-git-webserver`, `make-doom-for-mips`, `protein-assembly`, `pytorch-model-cli`, `query-optimize`, `sanitize-git-repo`, and `train-fasttext`).
- **Consistency across two tries:** `pass^2` (passing both tries) was 75.5% [63.3%, 87.8%] for Gemini CLI, 69.2% [55.8%, 80.8%] for Hermes Agent, 66.7% [52.9%, 78.4%] for Pi, and 66.7% [53.3%, 80.0%] for OpenClaw. `pass@2` (passing at least one try) was 83.7%, 80.4%, 76.9%, and 77.8% respectively.
- **Metered vs billed cost per solve:** On 97 merged requests across the run, Google returned a zero-usage prompt block (58 calls), a 503 stream abort (14 calls), or an upstream timeout or reset (25 calls). Our metering proxy settles zero-usage calls at the request's full reservation (~$2.00 to $2.60 each), adding $27.84 to $66.84 of non-token reservation charges per harness ($66.84 on Gemini CLI, $57.56 on Pi, $27.84 on Hermes Agent, and $61.36 on OpenClaw). The frozen analysis script excludes these non-token reservation charges from metered cost per solve, and we show the billed figure beside it for transparency.

## Paired comparisons against Gemini CLI

Every third-party harness was paired task-by-task and attempt-by-attempt against Google's own Gemini CLI on all 52 tasks (0 tasks dropped in any pair). Two-sided sign-flip p-values and one-sided non-inferiority p-values (15-point margin) are Holm-adjusted across the three primary pairs.

| Comparison (harness minus Gemini CLI) | Paired task mean (harness / home) | Pass-rate gap [95% range] | 90% lower bound | Holm two-sided p | Holm non-inferiority p | Cost-per-solve ratio [95% range] | Harness flip [95% range] | Verdict |
|---|---|---:|---:|---:|---:|---:|---:|---|
| Pi vs Gemini CLI | 75.0% / 76.9% | -1.9 pts [-11.5, +7.7] | -9.6 pts | 1.0000 | 0.0114 | **0.79x** [0.71x, 0.89x] | 17.3% [9.6%, 26.0%] | within-15 |
| Hermes Agent vs Gemini CLI | 73.1% / 76.9% | -3.8 pts [-12.5, +5.8] | -11.5 pts | 1.0000 | 0.0162 | 0.90x [0.79x, 1.02x] | 15.4% [7.7%, 24.0%] | within-15 |
| OpenClaw vs Gemini CLI | 70.2% / 76.9% | -6.7 pts [-15.4, +1.0] | -13.5 pts | 0.4974 | 0.0303 | 1.11x [0.96x, 1.30x] | 13.5% [6.7%, 21.2%] | within-15 |

- **Pass rate:** No harness fell detectably behind Gemini CLI, and all three cleared the preregistered 15-point non-inferiority margin after Holm correction (all Holm non-inferiority p <= 0.0303). Small gaps remain possible: minimum detectable difference (80% power at alpha 0.05) is 11.6 to 13.9 percentage points (13.3 to 16.0 points at the first Holm step).
- **Cost per solve:** Pi is clearly cheaper per solved task than Gemini CLI (0.79x [0.71x, 0.89x], entire 95% range below 1.0x). Hermes Agent trends cheaper (0.90x [0.79x, 1.02x]) and OpenClaw trends pricier (1.11x [0.96x, 1.30x]), with both 95% intervals crossing 1.0x.
- **Noise and drift:** Same-harness rerun disagreement averaged 10.3% [5.6%, 15.5%] across 52 tasks, while cross-harness disagreement averaged 15.5% [9.8%, 21.8%] (+5.3 points added by switching harness). Attempt 2 minus Attempt 1 drift on Gemini CLI was +0.0 points [-8.2, +8.2] across 49 paired tasks, well within the 10-point preregistered threshold.

## Provider safety and prompt blocks (separated)

Separating provider safety stops from model capability is essential on Gemini 4 Neon. Joining all 416 merged trial records to their raw proxy logs via `frontier.harbor_trial` ([results/safety-stops.json](results/safety-stops.json)) finds **26 safety-stopped trials**: 20 zero-turn HTTP 200 prompt blocks (`blockReason:OTHER`, zero model turns completed) and 6 mid-run `SAFETY` or `PROHIBITED_CONTENT` finish reasons that ended in failure. One additional zero-turn trial on Pi (`torch-pipeline-parallelism/a2`) hit four HTTP 503 upstream stream aborts and was already excluded as an infrastructure error.

| Harness | Headline pass rate (scored) | Pass rate excluding safety stops (tasks / trials) | Zero-turn prompt blocks | Mid-run safety fails | Total harness errors (from safety stops) |
|---|---:|---:|---:|---:|---:|
| Gemini CLI | 76.9% (101) | **80.0%** (50 / 97) | 4 | 0 | 1 (0; 1 pre-TTL SIGTERM) |
| Pi | 74.0% (103) | **79.0%** (50 / 97) | 3 | 3 | 0 (0) |
| Hermes Agent | 73.1% (104) | **80.2%** (48 / 95) | 8 | 1 | 9 (9) |
| OpenClaw | 70.2% (97) | **75.0%** (50 / 90) | 5 | 2 | 7 (7) |

- **Zero non-safety harness crashes on Hermes Agent and OpenClaw:** Every single `harness_error` on Hermes Agent (9/9) and OpenClaw (7/7) came from a Google safety or prompt block where the harness exited non-zero. Gemini CLI and Pi hit the same prompt blocks on `protein-assembly` and `dna-assembly` but exited cleanly as ordinary failures.
- **Prompt interaction matters:** Hermes Agent triggered `blockReason:OTHER` on all four bioinformatics and model-extraction tasks (`protein-assembly`, `dna-assembly`, `dna-insert`, and `model-extraction-relu-logits`, both attempts), whereas OpenClaw triggered it on five of six bioinformatics trials and Gemini CLI on four. Removing safety stops raises Hermes Agent from 73.1% to 80.2% across the 48 unblocked tasks, essentially tied with Gemini CLI (80.0%).

## Settings, integrity, and contamination audit

- **100% effort and thought-signature compliance:** Every agent-loop request that reached Google across all four harnesses sent `thinking_level=high` (**10,150 / 10,150** requests: 2,498 Gemini CLI, 2,583 Pi, 1,969 Hermes Agent, 3,100 OpenClaw) and replayed `thoughtSignature` on **9,681 / 9,681** multi-turn requests (100% in every harness). Only Gemini CLI made shipped-default housekeeping calls (46 calls to `google:gemini-3-flash-preview`, metered and included in its cost).
- **Clean-arm isolation:** All 8 shard VMs passed `clean-arm-preflight.ts` (`clean: true`), recorded zero gstack reads across all 416 trials (`gstack_reads_by_cell: 0` everywhere), and passed sandbox-hygiene egress checks.
- **Contamination audit:** `scripts/frontier-harbor/audit.ts` scanned all 416 trials (414 from `proxy-bodies`, 2 zero-request trials from `raw-logs`) against the pinned Terminal-Bench 2.1 answer keys (`d49e28f1e4dd`). It found 0 benchmark copy requests and flagged 7 trials, all on `sanitize-git-repo` across all four harnesses and all graded fail; review of the masked audit report confirmed all 7 matched the task's own repository files inside the workspace, leaving **0 confirmed answer-key lookups** ([results/lookup-fails.json](results/lookup-fails.json)).
- **Verifier health and ledger reconciliation:** `scan-verifier` found **0 `verifier_unavailable`** trials across all 8 shard stages. Every shard stage reconciled to exact `$0.000000` across `trials.jsonl`, `proxy-usage.ndjson`, and `ledger.sqlite` with `accounting.json` reporting `complete: true` and `undrained_requests: 0`.

## Sensitivity checks

- **Including Wave-1 replaced lease-refused spend (`--cost-with-replaced`):** Adding the metered spend of the 156 Wave-1 trials that hit their original per-shard leases and were replaced under Amendment 1 moves cost per solve slightly without changing any harness ordering: Gemini CLI stays $1.46 [$1.17, $1.81], Pi moves from $1.16 to $1.23 [$0.95, $1.57], Hermes Agent from $1.31 to $1.33 [$1.02, $1.73], and OpenClaw from $1.62 to $1.68 [$1.29, $2.21] ([results/analysis-cost-with-replaced/analysis.md](results/analysis-cost-with-replaced/analysis.md)).
- **Wave-1 original-lease snapshot (before Amendment 1):** Before Amendment 1 reruns, Wave 1 scored 90 trials on Gemini CLI (76.9% across 52 tasks), 45 on Pi (81.4% across 43 tasks), 55 on Hermes Agent (72.5% across 51 tasks), and 49 on OpenClaw (73.5% across 49 tasks).
- **Pre-TTL SIGTERM sensitivity on Gemini CLI:** Excluding `mailman/a2` (interrupted by graceful pre-TTL shutdown at 27.7 minutes and counted as a `harness_error` fail) leaves Gemini CLI's task-mean pass rate unchanged at **76.9%** (76.92% across 52 tasks, because `mailman/a1` also failed by timeout).

## Deviations from the preregistration

1. **Amendment 1 (2026-12-07, commit `334e5ff70b43`):** Committed on the results branch after 85 Wave-1 trials showed real API spend tracking well inside the original cap while zero-usage `blockReason:OTHER` reservation charges would stop three shards early. Per-shard ledger leases were raised to $200 / $160 / $140 / $180 with zero changes to the metering proxy, harness adapters, tasks, or analysis rules. Wave-1 shards stayed on locked `main` commit `d2f89a266a8b`; continuation and rerun shards ran from `334e5ff70b43`.
2. **Pre-TTL graceful handoff on `s01-gemini-cli` Wave 1:** At 16:50 UTC (31 minutes before the 12-hour VM TTL), `vm-run.sh` received graceful `SIGTERM` so the 3.0 GB shard could checkpoint and pull before VM expiration. This cleanly finished 91 trials and interrupted two in-flight Attempt-2 trials (`mailman/a2` recorded as `harness_error`, `feal-linear-cryptanalysis/a2` recorded as `infra_error / no_model_response` with 0 requests). The remaining 13 unstarted trials ran on a fresh VM (`s01-gemini-cli:w2`) via `--done`.
3. **Late lease refusals on two shards under Amendment 1:** During `s01-gemini-cli:w2`, `install-windows-3.11/a2` attempted a ~950K-token prompt whose single-request proxy reservation ($25.02) exceeded the remaining $27.58 continuation lease after $2.57 committed, refusing `install-windows-3.11/a2` and concurrent `make-doom-for-mips/a2` (2 `lease_refused` exclusions; both tasks still had scored Attempt-1 records). During `s04-openclaw:r1`, an unexpected four-call prompt block on `dna-insert/a2` burned $8.60 in reservation charges and caused the final 7 Attempt-2 trials to stop at the shard lease (all 7 tasks still had scored Attempt-1 records, keeping 52/52 paired tasks). Per Amendment 1, no trial received a second rerun.

## Next time

- Settle zero-usage Google `blockReason:*` prompt-block responses at $0 in `runner/proxy/metering-proxy.ts` instead of charging the full worst-case reservation, so provider prompt blocks never eat into shard leases or cut off unrelated trials.
- Add Google `blockReason:OTHER` and `finish_reason: SAFETY|PROHIBITED_CONTENT` detection directly into `scripts/frontier-harbor/refusals.ts` via `proxy-usage.ndjson` rather than relying only on harness-specific log strings.
- Cap or chunk single-shard runtime well below the 12-hour VM TTL on slower high-thinking models (or split Attempt 1 and Attempt 2 across two shards) so long runs never need a mid-shard graceful SIGTERM handoff.

## Files

- [PREREGISTRATION.md](PREREGISTRATION.md) (with Amendment 1), [prereg-harbor.json](prereg-harbor.json), [analysis-spec.json](analysis-spec.json), and [stage0-receipt.json](stage0-receipt.json): locked study plan and Stage-0 smoke receipt.
- [results/merged/trials.jsonl](results/merged/trials.jsonl), [results/merged/manifest.json](results/merged/manifest.json), [results/merged/merge.json](results/merged/merge.json), and [results/merged/shards/](results/merged/shards/): all 416 merged trial records and per-stage accounting, attestation, and summary receipts (full billing ledgers, proxy logs, and host-path clean-arm preflight receipts live in the private raw archive linked in [reproduce.md](reproduce.md)).
- [results/analysis/analysis.md](results/analysis/analysis.md) and [results/analysis/analysis.json](results/analysis/analysis.json): primary frozen statistical analysis.
- [results/analysis-cost-with-replaced/analysis.md](results/analysis-cost-with-replaced/analysis.md) and [results/analysis-cost-with-replaced/analysis.json](results/analysis-cost-with-replaced/analysis.json): sensitivity including Wave-1 replaced spend.
- [results/audit.json](results/audit.json), [results/lookup-fails.json](results/lookup-fails.json), [results/refusals.json](results/refusals.json), and [results/safety-stops.json](results/safety-stops.json): contamination audit, lookup adjudication, and R95 safety-stop split.
- [reproduce.md](reproduce.md): verification commands and private raw-archive links.

## Disclosures

Disclosure: Y Combinator, which Garry Tan runs, is an investor in Hermes.

Disclosure: OpenAI is now the key benefactor of OpenClaw, and OpenClaw's creator, Peter Steinberger, works for OpenAI. OpenAI began through YC Research, which was started by Sam Altman, a former president of Y Combinator. Garry Tan runs Y Combinator.
