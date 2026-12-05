# Always-on week QM re-evaluation: DM recall from member channels

- **QM `main@bb78521e` lifted cross-conversation DM memory recall from 2% to 17% (20 of 120 checks, 95% range 7% to 27%; paired gain +14.17 points, +5.00 to +24.17) with 0 privacy leaks and unchanged same-DM resume (3 of 4).** Update QM deployments to `main@bb78521e` or later for cross-conversation DM recall from member channels.
- **QM's DM recall query surfaced 27 of 27 eligible member-channel facts (100% SQL inclusion) with 0 leaks across 2,781 DM recall items and 28 private relays.** The remaining gap behind Claude Code files (39%) and gbrain (78%) comes from unextracted facts (61 misses, 48 in passive channel bursts), 28 private-DM checks isolated by design, and 10 recalled facts Opus 5.5 ignored.
- **Passive channel bursts were not mirrored into `/v1/surface-cache` (0 of 356 non-empty `channel_messages` rows) and Opus 5.5 made 0 `memory` tool calls.** Measuring a surface-cache-mirrored adapter is left to a clearly labelled follow-up.

Read the [report](report.md) for full tables and maintainer breakdown, the [plan](PREREGISTRATION.md) for design, [deviations.md](deviations.md) for operational notes, and [reproduce.md](reproduce.md) for the archive and commands. Receipts sit under [results/](results/).
