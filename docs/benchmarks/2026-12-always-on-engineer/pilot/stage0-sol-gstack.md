# Stage-0: does Sol use gstack without being pushed? (R139)

**The rule, fixed before the run (word for word from internal-task's instruction, 2026-11-30):**

> "Stage-0 (R139), fixed before the run: Sol gstack is kept if a gstack skill is used, unforced beyond the cell's own prompt line, on at least 50% of the 18 tickets counted here (the re-pilot's 6 caddy tickets plus these 12); under 50% the arm is left out under R139 and R111. Tickets from windows later dropped still count toward this check only."

**What counts as a skill use:** the same detector the pilot evidence uses for "part ran" (`gstack_tickets_used` in `scripts/frontier-harbor/week-pilot-evidence.py`).
- A ticket counts when the agent's own transcript (`agent/trajectory.json`) records at least one tool call into gstack.
- That means a tool call whose arguments name gstack (`gstack(?!-code-)`, any case), such as reading a gstack `SKILL.md` or running a gstack skill or script, or a Claude Code `Skill` tool call.
- The gbrain code source named `gstack-code-<repo>-<hash>` does not count.
- Text in the prompt does not count. gstack being installed, or listed in the prompt, does not count either.
- The threshold is 9 of 18 tickets. The re-pilot's 6 caddy tickets had 2.

**What runs:** 12 one-ticket week-runs of cx-sol-gstack (Codex CLI, GPT-6.2 Sol, effort high), each from fresh state with no carry.
- Ticket 1 of each of the 10 counted windows, using the tasks at c2f7d809.
- Ticket 2 of sh-2026-11-14 and ticket 2 of expr-2026-11-21.
- The cell, pins (gstack v1.105.3.0, Codex 0.172.0), prompt line and final grader are the same as the re-pilot's.

**Money:**
- Each week-run has a $30 lease, so one Sol request's worst-case reservation fits.
- The run starts no new week-run once its metered spend reaches $25, and it counts only what ran.
- One VM.

**Task files rebuilt for this check (2026-11-30, before any ticket ran):** the builder's private cache holds only the caddy window here, so the ticket text and background folders of the 10 windows were rebuilt from GitHub with the builder's own script (scripts/week-eng/history-folder.py, in a scratch copy).
- The ticket text matched the committed ticket-text.json byte for byte in all 10 windows.
- The background folder matched in sh-2026-10-18, sh-2026-11-14 and opa-2026-10-01. In the other 7 it differs in 1 to 18 files (of 11 to 433), because issues were edited or removed on GitHub since the builder's run. Those 7 use the rebuilt digests in [stage0-history/](stage0-history/), named by history_digest in the plan.
- Git bundles are built only for the 12 tickets that run.

Plan: [stage0-sol-gstack.json](stage0-sol-gstack.json).

## Result (2026-11-30, after the run)

**Sol gstack is kept.** A gstack skill was used on **12 of 18** tickets (67%), above the fixed threshold of 9 of 18.
- Stage-0: 10 of the 12 new tickets used a gstack skill. The re-pilot's 6 caddy tickets had 2 (t4 and t5).
- Every use was the agent reading the installed `gstack-review` skill (`/root/.codex/skills/gstack-review/SKILL.md`) with `cat`, `sed` or `rg` in its own tool calls. Each matching call was read by hand; none was a false match.
- It solved 2 of the 12 Stage-0 tickets. This is a mechanical check, so this number is not a result.

| ticket | gstack tool calls | used a skill | solved | model USD |
|---|---|---|---|---|
| caddy-2026-10-08 t1 (re-pilot) | 0 | no | no | 1.07 |
| caddy-2026-10-08 t2 (re-pilot) | 0 | no | yes | 1.02 |
| caddy-2026-10-08 t3 (re-pilot) | 0 | no | no | 1.31 |
| caddy-2026-10-08 t4 (re-pilot) | 3 | yes | yes | 1.45 |
| caddy-2026-10-08 t5 (re-pilot) | 3 | yes | yes | 1.95 |
| caddy-2026-10-08 t6 (re-pilot) | 0 | no | no | 1.68 |
| sh-2026-10-18 t1 | 4 | yes | no | 3.60 |
| sh-2026-11-14 t1 | 1 | yes | no | 1.07 |
| sh-2026-11-14 t2 | 3 | yes | no | 3.03 |
| black-2026-10-04 t1 | 0 | no | no | 1.25 |
| black-2026-10-20 t1 | 3 | yes | yes | 1.26 |
| mypy-2026-10-12 t1 | 3 | yes | no | 2.20 |
| scrapy-2026-10-14 t1 | 2 | yes | no | 1.78 |
| react-router-2026-10-14 t1 | 2 | yes | yes | 2.23 |
| expr-2026-11-21 t1 | 0 | no | no | 1.00 |
| expr-2026-11-21 t2 | 3 | yes | no | 2.10 |
| svelte-2026-11-20 t1 | 3 | yes | no | 2.46 |
| opa-2026-10-01 t1 | 2 | yes | no | 2.50 |
| **total** | | **12 of 18** | 5 of 18 | |

**What ran:**
- All 12 week-runs ran and were graded: 12 scored, 0 infra, model or harness errors, 0 incomplete.
- They ran on three shards (s1, s2, s3) on one VM, at commit eab16172, with the plan file at sha256 8c05dde0 (the shard manifests are in [evidence/shards/s1](evidence/shards/s1/manifest.json), [s2](evidence/shards/s2/manifest.json) and [s3](evidence/shards/s3/manifest.json)).
- No week-run was skipped by the $25 stop.

**Cost:**
- Model spend was $24.50 metered, all through the proxy under the $30 leases: $8.74 (s1), $7.03 (s2), $8.73 (s3). No overshoot, and no request was charged at its reservation.
- The VM ran about 106 minutes, about $0.88.

**Deviation found after the run:** the ticket instructions said "Ticket k of 12" (the window's full ticket count), while the re-pilot's said "of 6" because it ran only the first 6 tickets. This could change how much an agent plans ahead, but each Stage-0 run had one ticket either way.

Evidence: [evidence/stage0.md](evidence/stage0.md) and [evidence/stage0.json](evidence/stage0.json), from `scripts/frontier-harbor/week-pilot-evidence.py`.

