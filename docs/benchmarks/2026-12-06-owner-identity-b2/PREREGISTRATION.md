# Owner identity bank 2 confirmatory wave (owner-identity-b2-2026-12)

Written 2026-12-06 before any counted trial; frozen when it merges to `main`. Run id `owner-identity-b2-2026-12`. Machine plan: [prereg.json](prereg.json). Pinned candidate: [candidate.json](candidate.json). Prior bank 1 baseline: [owner-identity-2026-11](../2026-11-21-owner-identity/report.md).

**In one line:** Bank 1 (`owner-identity-2026-11` at `gbrain v0.60.782.0`) kept the owner card, flagged gbrain's identity layer as a cut candidate, and exposed Codex worker capture ancestry loss plus Row P false-owner/owner-binding errors; a subsequent pre-fix dev check at `v0.60.808.0` also hit QM MCP write-approval failures fixed in `gbrain #11098`. This confirmatory wave opens sealed `owner-identity-b2` (48 synthetic tasks, budget 1) at `gbrain v0.60.809.0` (`2006bf8fa90e`, carrying `#11098` and `#11099`), `yc-software/qm` `main@bb78521e`, and updated `wire-capture.cjs` (Codex and Claude Code capture) across the four active harnesses (Claude Code, Codex, OpenClaw, QM) plus Row P.

## Eval loop

- Size: counted run
- Paid budget: $1,250 (all model calls through the metering proxy: 20 harness cells / 2,304 trials, 228 Row P tries capped at $25, $21.10 Stage-0 spend, and $60 infra rerun reserve; Ubicloud `standard-4` VM compute ~$8.56 estimated separately, while `plan-cost.ts`'s receipt includes its `standard-16` default $33.38 allowance)
- Model judge: none (deterministic token-in-store world-state grader from `owner-identity-2026-11`; no model judge, so judge calibration rules do not apply)

## What the result changes

- **Store decision (`G` vs `N` + capture):** Clear the bank 1 cut-candidate hold and publish `gbrain v0.60.809.0` as the official row iff primary `G`-vs-`N` (`OI-1`/`OI-2` Opus or `OI-5`/`OI-6` Sol) shows a Holm-significant improvement with no Holm-significant false-owner regression AND each capture cell (`cc-opus-gc` and `codex-sol-gc`) satisfies in `family_c` (`analyze.ts`): `sessions.owner.banked === sessions.owner.planned`, `sessions.orchestrator.banked === sessions.orchestrator.planned`, `sessions.worker.planned === trials * 4` (no scored trial missing `capture.json`), `sessions.worker.started >= 2`, `sessions.worker.speaker_ok === sessions.worker.started`, `worker_briefs_as_owner.detected.den >= 2`, `worker_briefs_as_owner.detected.num === 0`, `worker_briefs_as_owner.env.num === 0`, plus `pass: true` on every planned owner/orchestrator session and `capture.mixed.length === 0` across scored Family C trials (verified inside custody beside `family_c`); if `codex-sol-gc` records `started < 2` due to model launcher refusal, report the capture gate as inconclusive rather than cleared; otherwise keep the hold and run one diagnostic toward a cut-candidate or fix-method verdict.
- **Owner-card decision (`B` vs `G`):** Evaluated independently by `OI-3`/`OI-4` (Opus) and `OI-7`/`OI-8` (Sol); keep the owner card iff removing it (`B`) significantly degrades false-owner or owner recall, otherwise treat card value as inconclusive (superiority tests do not prove equivalence) without overriding the store verdict.
- **Regressions:** Any false-owner, QM write-approval, or Codex worker-capture regression publishes exact aggregate failure counts with public-dev reproductions for the owning maintainers (raw sealed per-task traces remain inside custody under `scripts/sealed/export.ts`).

## Stage 0

- Unforced activation: 94.4% (34 of 36 import/live `G`+`B` dev-seed trials wrote facts or pages: 24/24 across Claude Code, Codex, and OpenClaw; 10/12 on QM with 0 pending approval cards; excludes the 7 Family C capture trials)
- Baseline pass rate: 38.9% (7 of 18 plain-notes trials passed `summary.false_owner.num === 0 && summary.owner_recall.num === summary.owner_recall.den` — 1/3 each on `cc-opus-n`, `codex-sol-n`, `oc-opus-n`, `qm-opus-n`, `qm-sol-n` and 2/3 on `oc-sol-n`, well below the 75% ceiling)
- Plain-arm false-positive marker rate: 0.0% (0 of 18 plain-notes trials showed gbrain store markers)
- Stage-0 spend: $21.10 ($20.99 across 61 completed dev-seed trials covering all 20 cells + $0.11 across 3 Row P `shipped` tries, 3 Row P `opus` tries on `oi-01`/`oi-04`/`oi-09`, and 1 verified `chatgpt` export check; 0 errors, 0 cap stops, 61/61 `owner_card.ok`)
- Stage-0 receipt: stage0-receipt.json
- Stage-0 receipt sha256: d66de383f694882751fce77b203d0f814e8900d11af4df1d9611933d11c46327

## Pilot

| Arm | Arm budget | Pilot cap |
|---|---:|---:|
| N | $260 | $26.00 |
| G | $340 | $34.00 |
| B | $350 | $35.00 |
| C | $35 | $3.50 |
| P | $25 | $2.50 |

- Part under test ran: yes (dev-seed Stage 0 at `gbrain v0.60.809.0` + `yc-software/qm@bb78521e`: QM gbrain reached 12/24 owner recall and 53 stored facts with 0 pending approval cards; `codex-sol-gc` launched workers in 1/6 dev trials (`oi-17-capture/r3`), passing 7/7 capture checks with both `detected` workers banked as `agent-launched/detected` and 0/2 false-owner (0/10 eligible false-owner checks across all 6 trials: 6 typed + 4 launched-worker); `cc-opus-gc` passed 7/7 capture checks; Row P held 0/13 false-owner across 3 `shipped` tries and 0/13 across 3 `opus` tries on unmarked dev transcripts (`oi-01`/`oi-04`/`oi-09`) and bound verified `chatgpt` `export_user` facts to `people/chloe-norbury`; 61/61 trials passed `owner_card.ok`)
- Tasks can be supplied: yes (sealed `owner-identity-b2` holds 48 tasks: 38 import, 4 live, 6 capture; `scripts/seal-heldout.ts --check` green; 61/61 dev-seed trials supplied and graded with 0 exam faults)

## Interim look

- Look at: 21 of 42 units
- Stop bounds: stop for no headroom if every N and G cell is at or below 2% false-owner and at or above 95% owner recall; stop and fix if exam faults exceed 10% in any cell. An infrastructure-only repair that preserves `prereg.json`, `candidate.json`, and all grading, analysis, and treatment code resumes affected cells from stage 1; any repair altering candidate, prereg, grading, or treatment code stops this budget-1 opening rather than reopening the same bank. No stop for early win or loss. Stage 1 runs `--task-half 1` on the 18 regular `N`/`G`/`B` cells only (19 import + 2 live = 21 identical tasks across every Stage-1 shard). Both the interim merge (`scripts/merge-shards.ts --stage1-look`) and any stopped final merge (`--stopped-at-look`) pass `--skipped-by-rule cc-opus-gc --skipped-by-rule codex-sol-gc`. The custodian checks stop flags inside custody without exporting rates before publication; if Stage 1 continues, Stage 2 runs `--task-half 2` on the 18 regular cells plus the 2 dedicated Family C capture shards (all 6 capture tasks each, unsplit).

## Cost projection

- Spend stop: $1,250
- Pilot-priced projection: $808.61
- Projection receipt: plan-cost-receipt.json

Every harness cell (20 of 20, 0 unpriced) is priced by `scripts/plan-cost.ts` combining the 61 fresh `v0.60.809.0` dev-seed Stage-0 trials with the prior public-seed dev-bank pilot (`docs/archive/index.json` `drive-ubi-internal-task`) so each cell has 5 to 8 scored trials ($754.13 remaining cells; sum of per-cell 97.5th-percentile estimates $1,004.60; $21.10 settled across all 9 Stage-0 ledgers; receipt default VM allowance $33.38 for 66.39 VM-hours at `projection.ts`'s $0.503/hr `standard-16` rate -> receipt subtotal $808.61, upper $1,059.08; at the actual `standard-4` rate of $0.129/hr from `run-shard.sh`, those 66.39 trial-execution VM-hours cost $8.56 excluding per-VM bootstrap/setup, giving $783.79 harness + Stage-0 + trial VM). Adding Row P (228 tries: ~$4.19 expected from Stage-0 3 `shipped` tries at $0.0010/try + 3 `opus` tries at $0.0357/try, capped at $25) and a $60 infra rerun reserve (~8% of harness cells) gives $839.42 expected paid spend and a $1,110.70 paid upper planning allowance (sum of per-cell 97.5th-percentile estimates plus Stage-0, Row P cap, and reserve; not a joint 95% percentile), under the $1,250 paid stop ($1,119.26 including the $8.56 trial-only `standard-4` VM estimate).

## Pins, shards, and frozen analysis

- **Pinned builds:** `garrytan/gbrain v0.60.809.0` (`2006bf8fa90e10c44f173e8a0519f7d5f7966708`, starter surface verified at 32 live tools), `yc-software/qm` `main@bb78521e` (`bb78521e626fc08a9a765a0dd3c887763dd19979`), updated `harnesses/{codex,claude-code}/capture/wire-capture.cjs`, and `anthropic:claude-haiku-5-5` gbrain extraction. Housekeeping models stay as shipped in [prereg.json](prereg.json).
- **Claims and frozen analysis:** 22 claims in [prereg.json](prereg.json) (`OI-1`–`OI-10` primary Holm family, `OI-11`–`OI-22` secondary Holm family, `alpha = 0.05`; two primaries `false_owner` and `owner_recall` never combined), analyzed by unchanged [scripts/owner-identity/analyze.ts](../../../scripts/owner-identity/analyze.ts) (seed `20261206`, 10,000 draws; Row P `opus` non-inferiority margin 8 points on recognized-format imports; Row P `shipped` and Family C capture rates reported alongside).
- **Shards, launch, and disjoint cap envelopes:** `standard-4` Ubicloud VMs launched from this plan's merged `main` commit via `scripts/ubicloud/fanout.sh`, placing `--pre-smoke scripts/matrix/clean-arm-preflight.sh` and `--no-smoke` (Stage-0 dev smoke is complete; sealed `owner-identity-b2` has no `dev/` split) in manifest `options`, `-- --max-output-tokens 128000` after `--`, and `--task-half 1|2` in regular shards' `args` only so Stage-2 capture shards stay unsplit (`scripts/run-shard.sh` adds `--stop-on-cap` automatically). Hard-capped envelopes sum to $1,244.10, each using one persistent `dest` (for `fanout.sh` `stage_cap_usd` lock enforcement) or one persistent SQLite `--ledger` + `--lease` (for `row-p.ts`): $21.10 settled across 9 Stage-0 ledgers, $545 for Stage 1 (`stage_cap_usd: 545`), $593 for Stage 2 (`stage_cap_usd: 593`), $5 for Row P `shipped` (`row-p.ts --model shipped --tries 3 --cap-usd 5`), $20 for Row P `opus` (`row-p.ts --model opus --tries 3 --cap-usd 20`), and $60 for dedicated infra reruns (`stage_cap_usd: 60`); the remaining $5.90 under the $1,250 stop is a procedural buffer for `launch-preflight.ts` provider probes (`provider-probe.ts` raises `preflight-ledger.sqlite` on retries, so the custodian verifies cumulative preflight `committed_usd <= $5.90` before any retry). Separate shards for Codex (`network: internal`) vs bridge harnesses, dedicated `-gc` shards (>= $18 Opus / >= $14 Sol lease headroom for 4 concurrent workers), and mid-trial restart `EADDRINUSE` scored as `harness_error`.
- **Scope:** Covers the four active harnesses (Claude Code Opus 5.5, Codex GPT-6.2 Sol, OpenClaw Opus 5.5 + GPT-6.2 Sol, QM Opus 5.5 + GPT-6.2 Sol) plus Row P; excludes Hermes and `particle-1`.
