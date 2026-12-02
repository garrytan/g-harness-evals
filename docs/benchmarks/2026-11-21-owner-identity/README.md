# Owner identity: can a harness plus gbrain tell which speaker is the brain's owner?

- **The owner card, a few lines in the agent's instructions naming the owner, puts more of the owner's own facts on the owner's page.** Without it, Claude Opus 5.5 with gbrain filed 5.7 points fewer (95% range -9.2 to -2.5). We recommend gbrain setup write the card into every harness (the plan's own trigger was not met); in the pilot, no installer did.
- **gbrain with the card showed no detected gain over a plain notes file with the same card,** for Opus 5.5 or GPT-6.2 Sol, on either number. Opus 5.5 false-owner -0.0 points (-0.8 to +0.8), owner recall -0.5 (-3.1 to +1.8).
- **gbrain's importer alone put about 1 in 8 of the owner's facts on the owner** (11.5% and 12.4% by extraction model), and on the 29 imports in formats gbrain can parse, 49.4 points below Opus 5.5 harnesses with gbrain (-64.6 to -34.1). Keep an agent in front of imports.

Read the [report](report.md) for the per-cell, hard-case, session-capture and importer tables, the [plan](PREREGISTRATION.md) for the design, and [deviations.md](deviations.md) for what changed. The claim decisions are in [sealed-results/](sealed-results/), under procedural custody ([docs/sealed-custody.md](../../sealed-custody.md)).
