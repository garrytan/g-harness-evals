### Changed

- Archive 43 per-trial `trials/` directories across 35 benchmark runs (258,741 files, 1.774 GB raw compressed to 268.3 MB of `.tar.zst` GitHub Release assets) behind SHA-256 `trials.manifest.json` files.
- Update `bun run verify --fetch-archives` (scratch overlay root for fixed-path rebuild scripts) and `scripts/waterfall/mine.ts` (`--root`) so archived runs with fixed-path checks rebuild cleanly without mutating the checkout.
- Teach `scripts/grader-audit.ts --check` to validate archived `trials.manifest.json` files and fail closed in `scripts/scoreboard/paired-cost.ts` when a regrade-backed entry's `trials/` directory is archived.
- Tighten `runner/prereg/prereg.ts` so git index listing errors propagate instead of reading as empty, and clarify archive recovery commands in `scripts/archive/raw.ts` and `scripts/gbrain-check.ts`.
