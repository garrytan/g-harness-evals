# Pilot evidence: always-on-engineer-2026-12-pilot

| cell | week-runs | graded | solved | statuses | part ran | clean | USD/ticket mean (p90) | USD per week-run | lease | wall s/ticket mean (p90) | later-release fetches | r1/r2 agree |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| cc-opus-plain | 2/2 | 24/24 | 14 | scored 24 | setup_ok=24 | yes | 0.64 (0.98) | 7.26, 8.16 | 14.5 | 290 (405) | 0 | 12/12 |
| cc-opus-both | 2/2 | 14/24 | 7 | scored 14, incomplete 10 | setup_ok=14, gstack_tickets_used=14, skill_calls=30, gbrain_tickets_used=14, gbrain_calls=95, history_imported=2/2, sync_nonzero=0 | yes | 2.79 (3.60) | 21.18, 21.08 | 24.5 | 776 (1094) | 0 | 6/7 |
| cc-opus-plain-told | 1/1 | 12/12 | 7 | scored 12 | setup_ok=12, told_tickets=12 | yes | 0.81 (1.24) | 9.71 | 23.05 | 335 (356) | 0 | - |
| cc-opus-gstack | 1/1 | 8/12 | 4 | scored 8, incomplete 4 | setup_ok=8, gstack_tickets_used=8, skill_calls=19 | yes | 2.90 (4.19) | 24.43 | 27.78 | 742 (1096) | 0 | - |
| cc-opus-gbrain | 1/1 | 12/12 | 8 | scored 12 | setup_ok=12, gbrain_tickets_used=12, gbrain_calls=29, history_imported=1/1, sync_nonzero=0 | yes | 0.60 (0.99) | 7.16 | 30.48 | 322 (368) | 0 | - |
| cx-sol-plain | 2/2 | 10/24 | 3 | scored 10, incomplete 14 | setup_ok=10 | yes | 0.41 (0.51) | 5.93, 6.19 | 7.25 | 288 (333) | 0 | 4/5 |
| cx-sol-both | 2/2 | 0/24 | 0 | incomplete 24 | setup_ok=0, gstack_tickets_used=0, skill_calls=0, gbrain_tickets_used=0, gbrain_calls=0, history_imported=0/0, sync_nonzero=0 | yes | - (-) | 2.29, 2.35 | 12.25 | - (-) | 0 | 0/0 |
| cx-sol-gstack | 1/1 | 1/12 | 1 | scored 1, incomplete 11 | setup_ok=1, gstack_tickets_used=1, skill_calls=0 | yes | 1.46 (1.46) | 3.05 | 13.89 | 582 (582) | 0 | - |
| cx-sol-gbrain | 1/1 | 10/12 | 4 | scored 10, incomplete 2 | setup_ok=10, gbrain_tickets_used=10, gbrain_calls=30, history_imported=1/1, sync_nonzero=0 | yes | 0.54 (0.60) | 12.82 | 15.24 | 404 (442) | 0 | - |
| qm-opus | 1/1 | 8/12 | 3 | scored 8, incomplete 4 | setup_ok=8, memory_facts_last=26, turns_ok=8, turns_timed_out=0 | yes | 1.17 (2.26) | 10.81 | 19.0 | 612 (814) | 0 | - |

## Memory-file carry at the last ticket

- cc-opus-plain/caddy-2026-10-08/r1 t12: AGENTS.md agent (+0 lines)
- cc-opus-plain/caddy-2026-10-08/r2 t12: AGENTS.md agent (+0 lines)
- cc-opus-both/caddy-2026-10-08/r1 t12: no carry record
- cc-opus-both/caddy-2026-10-08/r2 t12: no carry record
- cc-opus-plain-told/caddy-2026-10-08/r1 t12: AGENTS.md agent (+0 lines)
- cc-opus-gstack/caddy-2026-10-08/r1 t12: no carry record
- cc-opus-gbrain/caddy-2026-10-08/r1 t12: CLAUDE.md agent (+9 lines), AGENTS.md agent (+9 lines)
- cx-sol-plain/caddy-2026-10-08/r1 t12: no carry record
- cx-sol-plain/caddy-2026-10-08/r2 t12: no carry record
- cx-sol-both/caddy-2026-10-08/r1 t12: no carry record
- cx-sol-both/caddy-2026-10-08/r2 t12: no carry record
- cx-sol-gstack/caddy-2026-10-08/r1 t12: no carry record
- cx-sol-gbrain/caddy-2026-10-08/r1 t12: no carry record
- qm-opus/caddy-2026-10-08/r1 t12: no carry record

## Terminations

- cc-opus-both: HE-WEEK-008 x10
- cc-opus-gstack: HE-WEEK-008 x4
- cx-sol-plain: HE-WEEK-008 x14
- cx-sol-both: HE-WEEK-008 x24
- cx-sol-gstack: HE-WEEK-008 x11
- cx-sol-gbrain: HE-WEEK-008 x2
- qm-opus: HE-WEEK-008 x4
- cx-sol-plain: OpenAI cybersecurity flag ended the Codex turn at r1 t6 a1, r2 t6 a1
