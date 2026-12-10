### Fixed

- Prevented cross-shard Anthropic 5-minute prompt-cache freeloading in the regression canary (`scripts/canary/gbrain/canary.ts`, `scripts/canary/gbrain/run-tier.sh`, `scripts/canary/gstack/spec.ts`): the `new` arm now rotates each cell's task list by `floor(N/2)` (and rotates cell order on multi-model gbrain T2+ runs with three or more models), and short Anthropic gbrain T1 runs execute `prev` and `new` sequentially with a 310 s Anthropic prompt-cache cooldown.
- Added per-trial `first_request` metadata (`at`, `provider`, `conv_sha256`, `boundary_sha256`, `cache_write_tokens`, `cached_tokens`) in gbrain canary annotation and a `cache_freeload_diagnostic` block in `scripts/canary/decide.ts` (`verdict.json`) to flag within-300 s arrival skew immediately.
