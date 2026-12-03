### Changed

- Archive 10 per-trial `trials/` directories across 9 benchmark runs (Wave 2a: 80,806 files, 371.3 MB raw compressed to 77.9 MB of `.tar.zst` GitHub Release assets) behind SHA-256 `trials.manifest.json` files.
- Update `bun run verify --fetch-archives` (scratch overlay root for fixed-path rebuild scripts) and `scripts/waterfall/mine.ts` (`--root`) so archived runs with fixed-path checks rebuild cleanly without mutating the checkout.
- Teach `scripts/grader-audit.ts --check` to validate archived `trials.manifest.json` files (and verify any extracted `trials/` or cached file list), pin archived `matrix-mu-2026-11` table and trials-tree SHA-256 digests in `scripts/scoreboard/paired-cost.ts --check`, and guard archived/partial `trials/` restores in `regrade-sensitivity.ts`, `recall-rerun-analysis.ts`, and `waterfall/mine.ts`.
- Tighten `runner/prereg/prereg.ts` so git index listing errors propagate instead of reading as empty, and clarify archive recovery commands in `scripts/archive/raw.ts` and `scripts/gbrain-check.ts`.
