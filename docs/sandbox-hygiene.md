# Coding-sandbox leak hygiene

Takeaways:

- Coding and PR-review benchmarks leak ground truth when task repositories retain post-cutoff commits, detached tags, reflogs, or unreachable pack objects, or when trial containers reach the public internet.
- The preflight supports three leak-hygiene checks (git history, pinned UTC clock, and fail-closed outbound internet probe) and writes a machine-readable `sandbox-hygiene.json` receipt (`schema: "sandbox-hygiene/1"`, `verdict: "pass" | "fail"`) recording which checks ran or were skipped.
- Task-container builders can call the matching `strip` helper to purge post-cutoff history and unreachable objects cleanly.

## What the preflight checks

1. **Zero post-cutoff `.git` history, tags, reflogs, and objects.** Starting from a cutoff commit (default `HEAD`) and optional cutoff timestamp, the checker refuses any branch, tag, remote-tracking ref, stash ref, `refs/replace/*` ref, or commit reachable from `--all` or `--reflog` outside the cutoff ancestry. It also refuses leftover special refs (`ORIG_HEAD`, `FETCH_HEAD`, `MERGE_HEAD`, `CHERRY_PICK_HEAD`, `REVERT_HEAD`, `BISECT_HEAD`, `AUTO_MERGE`), transient commit or merge message files (`COMMIT_EDITMSG`, `MERGE_MSG`, `SQUASH_MSG`, `TAG_EDITMSG`, `EDITMSG`), any file under `.git/logs/`, `objects/info/alternates`, unverified `.git/modules` or submodule history past its pinned gitlink commit, and any unreachable loose or packed object found by `git cat-file --batch-all-objects`.
2. **Pinned UTC clock.** Asserts `TZ=UTC` with a zero resolved UTC offset. When a task or benchmark pins a simulation or cutoff timestamp (`--pinned-clock`), it verifies the observed runtime clock (`HE_SIM_NOW`, `HE_CLOCK_PIN`, `FAKETIME`, or wall clock) matches within the allowed skew (default 60 seconds).
3. **Outbound internet kill.** Probes direct external targets via TCP transport reachability (default `1.1.1.1:443`, `8.8.8.8:443`, `api.anthropic.com:443`, `api.openai.com:443`, `github.com:443`) and fails closed if any socket connects (so TLS errors or redirects cannot hide an open route). When local metering proxy or loopback endpoints are supplied (`--allow-endpoint`), it confirms they target loopback or internal gateway hosts and remain reachable without following redirects. When a Docker container and/or network is named, each is inspected independently to confirm every attached network is `--internal` or `none`.

## CLI and container entrypoints

Host or workspace check (TypeScript / Bun):

```bash
bun scripts/sandbox-hygiene/check-sandbox.ts check \
  --repo /path/to/workspace/repo \
  --cutoff-commit HEAD \
  --allow-endpoint http://127.0.0.1:8790/__proxy/status \
  --out sandbox-hygiene.json
```

Strip and sanitize a task checkout before packing or building an image:

```bash
bun scripts/sandbox-hygiene/check-sandbox.ts strip \
  --repo /path/to/workspace/repo \
  --cutoff-commit <sha> \
  --keep-branch main
```

Standalone shell entrypoint for minimal task containers (uses `python3` + `git`, no Bun required) or remote Docker execution from the host:

```bash
bash scripts/sandbox-hygiene/check-sandbox.sh --in-container --repo /testbed --out /tmp/sandbox-hygiene.json
bash scripts/sandbox-hygiene/check-sandbox.sh --exec-container he-trial-1 --repo /workspace/repo --out sandbox-hygiene.json
```

Exit codes: `0` pass, `1` hygiene failure, `2` invalid arguments or usage error.

## Rig wiring

- **Shared runner** ([runner/trial/sandbox-hygiene.ts](../runner/trial/sandbox-hygiene.ts), [runner/run.ts](../runner/run.ts), [runner/trial/trial.ts](../runner/trial/trial.ts)): pins `TZ=UTC` on harness trial environments, exposes `bun runner/run.ts sandbox-hygiene`, and adds optional `--sandbox-hygiene` / `--sandbox-repo` flags to `runner/run.ts preflight` (failing closed with `HE-SANDBOX-001`).
- **Return tasks (`return-v1`)** ([runner/trial/return.ts](../runner/trial/return.ts)): enforces workspace git-history hygiene by default before day 1 (`logs/sandbox-hygiene.json`) and after each boundary reset (`return/day-N-sandbox-hygiene.json`), scoring any violation as `exam_fault` (host-side check skips clock/egress; container `TZ=UTC` is pinned by `runner/trial/trial.ts`).
- **PR review (`review-proven-bugs`)** ([scripts/review-proven-bugs/rig/session.ts](../scripts/review-proven-bugs/rig/session.ts), [scripts/review-proven-bugs/rig/qm-session.ts](../scripts/review-proven-bugs/rig/qm-session.ts)): enforces unit repository git-history hygiene by default with `checkReviewUnitHygiene` before trial start (writing `sandbox-hygiene.json`, skipping host-side egress) and passes `--env TZ=UTC` to `harnesses/run-trial.sh`.
- **Frontier Harbor** ([scripts/frontier-harbor/egress.py](../scripts/frontier-harbor/egress.py), [scripts/frontier-harbor/vm-run.sh](../scripts/frontier-harbor/vm-run.sh)): `vm-run.sh` enforces the host `TZ=UTC` clock preflight by default into `preflight-sandbox-hygiene.json` before opening any lease (skipping host-side egress since Docker runs per trial). `egress.py` provides opt-in container-side enforcement: on `BlocklistDockerEnvironment`, `sandbox_hygiene=True` requires `workspace_git=True` (cleaning setup reflogs, `FETCH_HEAD`, and `COMMIT_EDITMSG` before checking workspace git history) or an explicit dict config; on `WeekDockerEnvironment`, top-level `sandbox_hygiene` and `week.sandbox_hygiene` normalize once and run post-install against `week.repo` and `week.base_commit`. Clock and raw TCP egress probes stay opt-in via dict config under Harbor's gost blocklist sidecar.
