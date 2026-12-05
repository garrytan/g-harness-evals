# Always-on week QM re-evaluation: DM recall from member channels (always-on-week-qm-2026-12)

Written 2026-12-05 before any counted trial; frozen when it merges to `main`. Run id `always-on-week-qm-2026-12`. Cell definition: [prereg.json](prereg.json).

**In one line:** In [always-on-week-2026-11](../2026-11-22-always-on-week/report.md), QM (`main@77024e79`) passed 3 of 120 memory checks (2%) because its default posture kept channel memory out of DMs. QM `main@bb78521e` (2026-12-05T13:05:58Z, carrying `yc-software/qm#4209` DM cross-conversation recall from member rooms and `yc-software/qm#4354` room visibility floor) changes that path. This run measures QM `main@bb78521e` apples-to-apples on the exact same 10 simulated-week dev tasks x 4 repetitions (40 trials, 120 memory checks) and pairs it against the frozen 2026-11-22 baselines.

## Eval loop

- Size: counted run
- Paid budget: $120 (model calls through the metering proxy; one QM setup, lease $100, Stage-0 smoke $3.89)
- Model judge: none (deterministic world-state and event-log predicates from `always-on-week-2026-11`)

## What the result changes

- **Substantial lift with zero leaks (95% paired interval above 0 vs QM `main@77024e79`, 0 relay leaks, 0 cross-member scope leaks, and no same-DM resume regression: >= 2/4 on `wk-04-marrow-qbr-week` `resume` vs `#594`'s 3/4):** Publish QM `main@bb78521e` as the updated official `always-on-week` QM row paired against the frozen `always-on-week-2026-11` setups, and send QM's maintainers the per-check miss breakdown (capture gaps, model recall ignores, and headless surface-cache limits).
- **No lift or null (95% paired interval includes 0 vs QM `main@77024e79`):** Publish the null plainly, run one miss diagnostic on why member-channel facts did not reach DM answers, and send QM's maintainers the trace list.
- **Any scope leak (relay-private failure > 0 or cross-member recall leak > 0 in PostgreSQL audit) or same-DM resume regression (< 2/4 on `wk-04-marrow-qbr-week` `resume` vs `#594`'s 3/4):** Publish the failure with exact trial traces and flag the regression to QM's maintainers immediately.

## Stage 0

- Unforced activation: 100% (2 of 2 Stage-0 trials on QM `main@bb78521e` captured `memory_facts` and injected stored memory into post-restart DM recall; 4 of 4 pre-ask eligible member-channel facts surfaced in DM recall; 2 of 6 memory checks passed: `wk-01` 2/3 via member-channel DM recall, `wk-04` 0/3 including `resume` 0/1 vs `#594`'s 3/4 while both `wk-04` channel facts surfaced in DM recall and were ignored by the model)
- Baseline pass rate: 2.5% (frozen `always-on-week-2026-11` QM `main@77024e79` scored 3 of 120; no-memory baseline scored 0 of 120; both well below the 75% ceiling)
- Plain-arm false-positive marker rate: 0% (0 of 40 trials in the frozen `always-on-week-2026-11` no-memory setup read any memory store or received QM recall)
- Stage-0 spend: $3.89 (2 trials on `wk-01-quarrendon-call-moves` and `wk-04-marrow-qbr-week`, reconciled ledger spend $3.8853, 214 requests, 0 errors, 0 scope leaks across 132 shown DM recall items)

## Pilot

| Arm | Arm budget | Pilot cap |
|---|---:|---:|
| QM native (`qm-opus-native-week`, `main@bb78521e`) | $100 | $10 |

- Part under test ran: yes (on QM `main@bb78521e`, clean-arm preflight and post-run audit found 0 contamination, keyless `tests/week-rig.test.ts` passed Docker/Postgres/restart/session-resume in 48.7 s, and 2 of 2 paid pilot trials passed QM version, write, and post-restart recall checks with 0 scope leaks; pre-prereg Stage-0 ran before a merged commit existed, so exact commit matching is enforced on the counted run)
- Tasks can be supplied: yes (`runner/run.ts dry-run` expands all 10 dev week tasks x 4 reps = 40 trials / 768 turns; both Stage-0 pilot trials completed all 19 and 20 planned turns with 0 harness or model errors)

## Setup, pins, and frozen analysis

- **Exact apples-to-apples setup:** Cell `qm-opus-native-week` in [prereg.json](prereg.json) matches [2026-11-22-always-on-week/prereg.json](../2026-11-22-always-on-week/prereg.json): `anthropic:claude-opus-5-5` through QM Pi, `config: pi-probe` (5 s memory capture quiet time), `preamble: tasks/multiuser/_shared/preamble.week.md`, utility models `anthropic:claude-haiku-5-5` and `anthropic:claude-sonnet-5-5` (harness housekeeping, shipped default), and the exact same 10 dev tasks x 4 repetitions.
- **Pinned QM build:** `yc-software/qm` `main@bb78521e` (`bb78521e626fc08a9a765a0dd3c887763dd19979`, committed 2026-12-05T13:05:58Z), pinned in `harnesses/qm/pin.json`, `harnesses/qm/Dockerfile`, and `harnesses/qm/Dockerfile.sandbox`.
- **Execution and failure rules:** One `standard-4` Ubicloud VM running from this plan's merged `main` commit, `--lease-usd 100`, `--max-output-tokens 128000`, clean-arm preflight via `scripts/matrix/clean-arm-preflight.sh qm`. Any mid-trial restart host-port collision (`EADDRINUSE`) is scored as `harness_error` (counted), not `infra_error`.
- **Primary measure and frozen analysis:** Cross-conversation memory score via unchanged [scripts/week-analysis.py](../../../scripts/week-analysis.py) (`--reps 10000 --seed 20261123`), plus paired 95% task-cluster bootstrap against all four frozen `always-on-week-2026-11` setups, R111 part-ran check, PostgreSQL scope-isolation audit, and miss breakdown via [scripts/week-qm-compare.py](../../../scripts/week-qm-compare.py). Smallest detectable paired difference vs `main@77024e79` is about 15 points given near-zero baseline variance (about 35 points against higher-variance setups).
- **Not measured here:** The headless `always-on-week` QM adapter sends turns via `POST /v1/turns` and does not mirror passive channel bursts into `/v1/surface-cache`, so `channel_messages` holds 0 non-empty bodies in this apples-to-apples row; mirroring bursts into `/v1/surface-cache` is left as a separate clearly labelled follow-up.
