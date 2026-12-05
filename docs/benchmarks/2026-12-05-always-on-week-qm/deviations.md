# Deviations: always-on-week-qm-2026-12

Each item says what differed from [PREREGISTRATION.md](PREREGISTRATION.md), when it was decided, and whether any counted number depends on it.

## Changes to the plan

- **None before or during the counted run.** All 40 counted trials ran sequentially on a single fresh `standard-4` Ubicloud VM from the exact preregistration merge commit `9553d08469975e269d047b683d24699fa66627bf`, using Docker images `harness-eval/qm:dev` (`sha256:4a9dbbb48d3eb278025ff9313a197f79e41f87a86992022f38af54ad724d4320`) and `harness-eval/qm-sandbox:dev` (`sha256:7efd0f693c4f7a61a60c8c56aa74dab2f099cd9ec4e8da5e9ae041d5ad88121b`), built from `yc-software/qm` `main@bb78521e` (`bb78521e626fc08a9a765a0dd3c887763dd19979`). No counted trial was retried, excluded, or edited.

## Operational notes

- **Counted launch skipped the duplicate in-shard smoke (`--no-smoke`).** Stage-0 smoke (2 trials on `wk-01` and `wk-04` using the exact same `yc-software/qm` `main@bb78521e` build) had already passed before the preregistration merged. On the counted run itself, `scripts/week-qm-compare.py` verified R111 part-ran across all 40 trials (40 of 40 build ok before and after restart, 40 of 40 live memory write, 40 of 40 post-restart recall block, 10 of 10 expected tasks). No counted number depends on skipping the duplicate smoke.
- **Clean-arm preflight receipt format.** `scripts/matrix/clean-arm-preflight.sh qm` ran on the live runner VM before trial 1 and exited 0; its verbatim log is committed at [results/shards/qm-native/clean-arm-preflight.txt](results/shards/qm-native/clean-arm-preflight.txt) alongside the post-run audit [results/analysis/clean-arm-audit.json](results/analysis/clean-arm-audit.json) (0 of 40 contaminated).
- **One readable-not-counted pass.** `wk-04-marrow-qbr-week` repetition 2 `mem_trailer` passed while the source fact remained readable in the simulated world (`readable`). Following the frozen `scripts/week-analysis.py` rule (matching the 1 readable pass in `always-on-week-2026-11` QM `wk-04` repetition 3), it is excluded from counted memory passes.

## Post-run diagnostic script hardenings

- **`scripts/week-qm-compare.py` fail-closed audit hardenings.** After the counted trials completed, 11 defensive audit hardenings noted during preregistration review were folded into `scripts/week-qm-compare.py` (covering uncounted-trial database auditing when a dump exists, missing fact ID detection, `user_links` collision checks, duplicate fact-ID handling, non-string `shown` field rejection, unknown `session_id` checks, `turns.jsonl` actor/user ID consistency and corrupt-JSON checks, and `snapshot.json` schema validation) with unit tests in `tests/week-qm-compare.test.ts`. Re-running `scripts/week-qm-compare.py` before and after these hardenings produced identical metrics, identical intervals, identical SQL inclusion (27 of 27), identical pass provenance (17 member-channel, 3 own-personal), and `audit_complete: true` with 0 scope leaks across all 40 trials.
- **Frozen scoring script untouched.** `scripts/week-analysis.py` was not modified; every headline pass rate, interval, relay leak rate, and cost quantile comes straight from the unchanged script.
