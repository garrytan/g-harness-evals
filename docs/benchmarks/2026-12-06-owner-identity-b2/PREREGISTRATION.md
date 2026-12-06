# Owner identity bank 2 confirmatory wave (owner-identity-b2-2026-12)

Written 2026-12-06 before any counted trial; frozen when it merges to `main`. Run id `owner-identity-b2-2026-12`. Machine plan: [prereg.json](prereg.json). Pinned candidate: [candidate.json](candidate.json). Prior bank 1 baseline: [owner-identity-2026-11](../2026-11-21-owner-identity/report.md).

**In one line:** Bank 1 (`owner-identity-2026-11`) at `gbrain v0.60.782.0` kept the owner card, flagged gbrain's identity layer as a cut candidate, and exposed three defects (QM MCP approval deadlock, Codex worker capture ancestry loss, and Row P false-owner/owner-binding errors). This confirmatory wave opens sealed `owner-identity-b2` (48 synthetic tasks, budget 1) at `gbrain v0.60.809.0` (`2006bf8fa90e`, carrying `#11098` and `#11099`), `yc-software/qm` `main@bb78521e`, and updated `wire-capture.cjs` across four harnesses (Claude Code, Codex, OpenClaw, QM) plus Row P.

## Eval loop

- Size: counted run
- Paid budget: $1,100 (model calls through the metering proxy across 20 harness cells, 2,304 trials, plus 228 Row P task tries and ~6% infra rerun reserve)
- Model judge: none (deterministic token-in-store world-state grader from `owner-identity-2026-11`; no model judge, so judge calibration rules do not apply)

## What the result changes

- **gbrain beats plain notes cleanly (significant false-owner reduction or owner-recall lift in the primary Holm family without raising false-owner, and clean Family C capture):** Publish `gbrain v0.60.809.0` as the updated official owner-identity row and clear the bank 1 cut-candidate hold.
- **Null or mixed after the `v0.60.809.0` fixes (primary Holm family fails to improve over plain notes N, or B matches G):** Publish the null plainly, run one diagnostic on remaining attribution failures, and route a cut-candidate or fix-method verdict to gbrain's maintainers.
- **Regression on false-owner, QM write approval, or Codex worker capture:** Publish exact per-case failure counts and traces and send the concrete repro to the owning maintainers.

## Stage 0

- Unforced activation: 94.4% (34 of 36 dev-seed gbrain trials wrote facts or pages: 24/24 on Claude Code, Codex, and OpenClaw, 10/12 on QM with 0 pending approval cards)
- Baseline pass rate: 38.9% (7 of 18 plain-notes trials had clean attribution, well below the 75% ceiling)
- Plain-arm false-positive marker rate: 0.0% (0 of 18 plain-notes trials showed gbrain store markers)
- Stage-0 spend: $21.10 ($20.99 across 61 completed dev-seed trials covering all 20 cells + $0.11 Row P dev smoke and verified `chatgpt` export check; 0 errors, 0 cap stops)
- Stage-0 receipt: stage0-receipt.json
- Stage-0 receipt sha256: 1649ec96af14bcb06906689eec9080417ebbf7049be397c71c54f003a33f5fa5

## Pilot

| Arm | Arm budget | Pilot cap |
|---|---:|---:|
| N | $260 | $26.00 |
| G | $340 | $34.00 |
| B | $350 | $35.00 |
| C | $35 | $3.50 |
| P | $25 | $2.50 |

- Part under test ran: yes (dev-seed Stage 0 at `gbrain v0.60.809.0` + `yc-software/qm@bb78521e`: QM gbrain reached 12/24 owner recall and 53 stored facts with 0 pending approval cards, up from 0/40 at `v0.60.808.0`; `codex-sol-gc` passed 7/7 capture checks in `oi-17-capture/r3` with both `detected` workers banked as `agent-launched/detected` and 0/2 false-owner; `cc-opus-gc` passed 7/7 capture checks; Row P held 0/13 false-owner on unmarked dev transcripts and bound verified `chatgpt` `export_user` facts to `people/chloe-norbury`; `owner_card.ok` passed on all trials)
- Tasks can be supplied: yes (sealed `owner-identity-b2` holds 48 tasks: 38 import, 4 live, 6 capture; `scripts/seal-heldout.ts --check` green; 61/61 dev-seed trials supplied and graded with 0 exam faults)

## Interim look

- Look at: 21 of 42 units
- Stop bounds: stop for no headroom if every N and G cell is at or below 2% false-owner and at or above 95% owner recall; stop and fix if exam faults exceed 10% in any cell (amend and rerun affected cell from stage 1). No stop for early win or loss. Stage 1 runs `--task-half 1` (19 import, 2 live, 3 capture) and the custodian checks stop flags inside custody without exporting rates before opening publication.

## Cost projection

- Spend stop: $1,100
- Pilot-priced projection: $808.50
- Projection receipt: plan-cost-receipt.json

Every cell (20 of 20, 0 unpriced) is priced by `scripts/plan-cost.ts` combining the 61 fresh `v0.60.809.0` dev-seed Stage-0 trials with the prior public-seed dev-bank pilot (`docs/archive/index.json` `drive-ubi-internal-task`) so each cell has 5 to 8 scored trials ($754.13 remaining cells, $33.38 VM estimate, $20.99 Stage-0 ledgers; 95% upper bound $1,058.97, under the $1,100 stop).

## Pins, shards, and frozen analysis

- **Pinned builds:** `garrytan/gbrain v0.60.809.0` (`2006bf8fa90e10c44f173e8a0519f7d5f7966708`, starter surface verified at 32 live tools), `yc-software/qm` `main@bb78521e` (`bb78521e626fc08a9a765a0dd3c887763dd19979`), updated `harnesses/{codex,claude-code}/capture/wire-capture.cjs`, and `anthropic:claude-haiku-5-5` gbrain extraction. Housekeeping models stay as shipped in [prereg.json](prereg.json).
- **Claims and frozen analysis:** 22 claims in [prereg.json](prereg.json) (`OI-1`–`OI-10` primary Holm family, `OI-11`–`OI-22` secondary Holm family, `alpha = 0.05`; two primaries `false_owner` and `owner_recall` never combined), analyzed by unchanged [scripts/owner-identity/analyze.ts](../../../scripts/owner-identity/analyze.ts) (seed `20261206`, 10,000 draws, Row P `opus` non-inferiority margin 8 points; Row P `shipped` and Family C capture rates reported alongside).
- **Shards and execution:** `standard-4` Ubicloud VMs from this plan's merged `main` commit, `--max-output-tokens 128000`, `--task-half 1|2`, `--clean-arm-preflight`, `--stop-on-cap`; separate shards for Codex (`network: internal`) vs bridge harnesses and dedicated `-gc` shards with >= $18 (Opus) / >= $14 (Sol) lease headroom for 4 concurrent workers. Mid-trial restart host-port collisions (`EADDRINUSE`) score as `harness_error`, not `infra_error`.
- **Scope:** Covers the four active harnesses (Claude Code Opus 5.5, Codex GPT-6.2 Sol, OpenClaw Opus 5.5 + GPT-6.2 Sol, QM Opus 5.5 + GPT-6.2 Sol) plus Row P; excludes Hermes and `particle-1`.
