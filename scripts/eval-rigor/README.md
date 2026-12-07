# Eval rigor tools

Takeaways:

- Run `selftest.ts` before a paid wave to prove mechanical gates fail when given planted-broken inputs and pass on clean baselines.
- Run `aa-preflight.ts` on same-arm replicate trials to measure the empirical noise floor and stop before paying for a wave whose jitter exceeds its preregistered minimum detectable difference (MDD).
- Run `grader-lock.ts` strictly inside autonomous hill-climbing loops to pin grader, verifier, and harness file hashes across unsupervised edits. It is not a gate on ordinary pull requests.

## 1. Keyless planted-broken gate self-test (`selftest.ts`)

Runs deterministic, zero-API-call mutation tests inside temporary directories without touching repository state.

Built-in suites:

- `sandbox-hygiene`: calls [`scripts/sandbox-hygiene/check-sandbox.ts`](../sandbox-hygiene/check-sandbox.ts) against a clean cutoff sandbox and planted leaks (post-cutoff commit, post-cutoff tag, reflog entry, reachable blocked egress endpoint, pinned clock drift, and unpinned non-UTC timezone).
- `lane-matrix`: calls [`scripts/analysis/lane-matrix.ts`](../analysis/lane-matrix.ts) against a clean Regression-lane slice and planted regressions (>2% pass-rate drop, >20% cost spike, >20% latency spike, and dropped baseline task coverage).

Generic grader command mode lets any suite verify its own grader passes a known-good fixture and rejects one or more planted-broken fixtures (by non-zero exit code or structured JSON verdict `fail`):

```bash
# Run built-in sandbox-hygiene and lane-matrix self-tests
bun scripts/eval-rigor/selftest.ts --json

# Test a custom grader command against good and broken fixtures
bun scripts/eval-rigor/selftest.ts \
  --cmd "bun path/to/grader.ts {path}" \
  --good fixtures/good.json \
  --broken fixtures/broken-1.json \
  --broken fixtures/broken-2.json \
  --json
```

Subprocesses spawned by `--cmd` run with an explicit allowlisted environment, an isolated temporary `HOME`, and Bun `--no-env-file` so local `.env` files, provider API keys, and expected good/broken labels are never forwarded, and spawned worker trees are reaped on exit or timeout. Pass `--expect-code <CODE>` (repeatable) to require specific structured failure codes on every `--broken` fixture; signal crashes (`exit >= 128`), uncaught JS/Python runtime tracebacks without a structured fail verdict, bare `exit 2` usage errors, contradictory JSON `pass` verdicts with non-zero exits, timeouts, and output-limit overflows (>1 MiB per stream) never count as caught mutations. Schema: `eval-selftest/1`. Exit codes: `0` all clean baselines passed and every mutation was caught, `1` a baseline failed or a mutation escaped, `2` invalid arguments or missing fixture paths.

## 2. A/A noise-floor preflight (`aa-preflight.ts`)

Measures same-arm stochastic jitter from replicate trial outcomes (`trials.jsonl` or JSON) before committing to a counted wave. Reports pooled `within_task_sd`, a seeded A-vs-A permutation null-difference `(1 - alpha)` interval (default 95%), `null_diff_half_width`, and `effective_mde` at the current cluster and replicate count.

```bash
# Paired same-arm preflight (default): scores in [0, 1], --mdd in percentage points
bun scripts/eval-rigor/aa-preflight.ts \
  --input results/pilot/trials.jsonl \
  --cell arm-a \
  --mdd 10 \
  --alpha 0.05 \
  --seed 20261206 \
  --json

# Unpaired cluster split preflight or raw non-[0, 1] score units
bun scripts/eval-rigor/aa-preflight.ts \
  --input results/pilot/scores.json \
  --mode unpaired \
  --units raw \
  --mdd 25 \
  --json
```

Fail-closed rules:

- Fails (`status: "fail"`, exit `1`) whenever empirical `null_diff_half_width > mdd`, or when fewer than the required replicates or clusters are available (minimum 2 paired clusters with at least 2 scored replicates per task, or 4 clusters in `unpaired` mode).
- In `paired` mode, multi-task clusters require explicit `repetition` indices and keep repetition identity intact (one cluster-level split across complete repetitions) so shard/row order and within-cluster correlation never distort the null interval.
- Exits `2` on invalid arguments, NaN or non-finite scores, out-of-range scores under `--units points`, duplicate explicit repetitions, inconsistent task-to-cluster mappings, sealed held-out manifests (checked beside both the supplied and canonical symlink-resolved input path plus any `--manifest`), or mixed cells, models, or harnesses within the selected arm.
- Zero-variance deterministic runs pass cleanly with `null_diff_half_width: 0` and `zero_variance: true`, with a warning to check headroom separately when every score sits at 0% or 100%.

Schema: `aa-preflight/1`.

## 3. Immutable grader and harness SHA-256 lock (`grader-lock.ts`)

Scoped strictly to autonomous hill-climbing loops (methodology item 14 and R149 #5), where an automated loop proposes prompt or retrieval edits and the outer controller verifies grader, verifier, and harness files stayed untouched before accepting a step. Keep BOTH the lockfile and the pinned verifier script (`grader-lock.ts` and its runtime) in a controller-owned directory outside the agent's writable checkout, and pass the candidate checkout only via `--root`.

```bash
# Capture exact SHA-256 hashes (including local grader dependencies) before starting a hill-climbing loop
bun /controller/pinned/grader-lock.ts lock \
  --root /workspace/candidate-checkout \
  --files "runner/grade/**/*.ts" runner/contracts.ts "world/**/*.ts" harnesses/claude-code/adapter.sh \
  --out /controller/state/loop-grader.lock.json

# Verify from the controller-owned verifier before scoring each autonomous optimization step
bun /controller/pinned/grader-lock.ts verify \
  --root /workspace/candidate-checkout \
  --lock /controller/state/loop-grader.lock.json \
  --json
```

`verify` re-hashes every locked file, checks its full execute permission mask (`exec_mode`), canonical path, and symlink target, and re-expands every locked pattern against `--root` (default current working directory). It fails closed (exit `1`) on any modified file, execute-bit mask change (`mode_changed`), missing file, newly added file or non-regular entry (such as a FIFO) matching a locked glob or directory, file-to-symlink or symlink-target swap, non-regular file swap, lockfile `manifest_sha256` mismatch, or symlink escaping `--root` (including intermediate directory symlinks and broken or cyclic symlinks). The lock covers only files matched by `--files` (list transitive local imports and repo-root `node_modules` explicitly when needed); nested `node_modules/` inside subdirectories are always hashed, while `.git` and repo-root `node_modules/` are skipped unless explicitly named in `--files`.

Schemas: `grader-lock/1` and `grader-lock-verify/1`. Exit codes: `0` clean lock or clean verification, `1` tampering or drift detected, `2` invalid arguments, unmatched pattern on lock, unsafe path, or unreadable lockfile.
