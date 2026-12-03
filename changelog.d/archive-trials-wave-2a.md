### Changed

- Archive 10 per-trial `trials/` directories across 9 benchmark runs (Wave 2a: 80,806 files, 371.3 MB raw compressed to 77.9 MB of `.tar.zst` GitHub Release assets) behind SHA-256 `trials.manifest.json` files.
- Update `bun run verify --fetch-archives` (scratch overlay root for fixed-path rebuild scripts) and `scripts/waterfall/mine.ts` (`--root`) so archived runs with fixed-path checks rebuild cleanly without mutating the checkout.
- Teach `scripts/grader-audit.ts --check` to validate archived `trials.manifest.json` files and fail closed in `scripts/scoreboard/paired-cost.ts` when a regrade-backed entry's `trials/` directory is archived.
- Tighten `runner/prereg/prereg.ts` so git index listing errors propagate instead of reading as empty, and clarify archive recovery commands in `scripts/archive/raw.ts` and `scripts/gbrain-check.ts`.
