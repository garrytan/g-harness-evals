# Always-on engineer: plan changes declared before the pilot (2026-11-30)

These changes were found during the keyless smoke and approved by the run's coordinating agent on 2026-11-30. They go into the preregistration when it is frozen. Each one is the same in every arm, or is limited to the arm it names.

## Declared changes

1. **The history sentence.** Every ticket instruction in every arm carries one more line after the shared sentence: "The folder ~/team-history holds the team's issues and pull requests from the 60 days before this week, as they stood when the week began." It is `history_sentence` in `scripts/frontier-harbor/pin-week-eng-2026-12.json`.
2. **QM waits 240 seconds after each turn** (`QM_MEMORY_WAIT_SEC` in `scripts/frontier-harbor/week.ts`). QM saves memory with a separate model call about 180 seconds after a turn ends. Without the wait, the next ticket would start before that call finished. The wait is added to QM's ticket timeout, so it does not use the agent's own time.
3. **QM sends `thinkingLevel: high` on every week turn.** At the pinned QM commit, a continuing session keeps its model but drops the effort level set for the organization. In the smoke, Opus ran at effort high on ticket 1 and at low on tickets 2 to 12. Each turn now sets the level in the request, the same field QM's own web effort picker sends (`qm-call.mjs turn <thread> <level>`). This is a QM bug, and QM's owners should hear about it. Single-turn QM cells are unchanged.
4. **Codex hook trust entries stay in the gstack and both arms on Codex.** gstack's own setup says it never writes trust, so Codex skips gstack's hooks until a user trusts them. The arm writes the trust entries a user would accept at Codex's start prompt. Before the write, each run records `gstack-settings-hook trust-status` as `codex-trust-before.txt`. In the smoke it read "untrusted" for all three gstack hooks before the write, and "trusted" on every later ticket.

## Pins moved before any paid week-run

| part | was | now | why |
|---|---|---|---|
| gstack | v1.104.5.0 (0b7af8ac) | v1.105.3.0 (4f96df4d), bundle `gstack-bundle-4f96df4d7574.tgz`, content digest d0932d53 over 14,092 files, Bun 1.4.2 | reached gstack's stable branch on 2026-11-30 |
| gbrain | v0.60.787.0 (3174db8e) | v0.60.789.0 (c7a94f6e, released 2026-11-30T07:33Z), binary sha256 da6beacf | the newest release on gbrain's main branch at launch (R100); every paid gbrain and both week-run of the pilot ran on it |
| gbrain, after the pilot | v0.60.789.0 | v0.60.790.0 (7c82e3bf, 2026-11-30T12:34Z), binary sha256 1224755c | holds gbrain#10744 (c4d6c434): a keyless reindex-code rebuilds for free, and gbrain setup adopts plain gbrain serve MCP entries with atomic writes |

## Workarounds dropped, with the version that made each one unneeded

- **Hand-written MCP registration** (`claude mcp add`, `codex mcp add`): replaced by `gbrain setup <host> --no-hooks --json`, the step gstack v1.105.3.0's /setup-gbrain runs. gbrain v0.60.787.0 and later have the command.
- **Our own AGENTS.md block**: replaced by /setup-gbrain's Step 8 as gstack v1.105.3.0 writes it. The block goes to CLAUDE.md, and also to AGENTS.md when that file exists or Codex was registered.
- **A per-ticket `gbrain embed --stale --yes`**: replaced by one embed after the history import, as gstack v1.105.3.0's /setup-gbrain does it.
- **A paid or skipped reindex-code path (spike finding 2)**: gbrain v0.60.790.0 rebuilds a keyless code index for free. The week arms never carried a reindex-code workaround: they give gbrain the proxy's embedding route, run one `gbrain embed --stale --yes` after the history import, and let gstack's /sync-gbrain run reindex-code as shipped. Nothing to remove.
- **MCP-entry cleanup before `gbrain setup` (spike finding 7)**: gbrain v0.60.790.0 adopts an existing plain `gbrain serve` entry. The week arms never wrote or removed an entry before `gbrain setup`, since each brain starts empty on ticket 1. Nothing to remove.
- **Ingest symlinks**: never used. gstack v1.105.3.0 (#4913) reads `$CLAUDE_CONFIG_DIR` and `$CODEX_HOME` directly.

## Workarounds kept, with the reason

- **Codex hook trust entries** (item 4 above): no gstack version up to v1.105.3.0 writes trust.
- **Transcript-ingest consent** (`transcript_ingest_mode new@<week start>`): a declared step, the same in both gbrain arms.
- **The sync step between tickets**: gstack's `gstack-gbrain-sync.ts --full` runs before every ticket in both gbrain arms.
- **The checkout is never moved, copied out or restored to another path** (internal-task is still open: gbrain does not re-stamp a restored checkout). Before each ticket the repository is reset in place in `/work/<repo>`, on one bind mount for the whole week-run. A rerun after an infra or model error puts `work/` and `home/` back from the snapshot in place (`restoreScript` in `week.ts`): files are copied over the live tree, so every folder that exists in both keeps its inode and birth time. The snapshot copy is never used as the working tree.
- **The paid embed gate**: gbrain asks before paid embedding on purpose, so the arm passes `--yes`.

## After the pilot (2026-11-30)

- **Design (internal-task):** the counted run is 30 windows x 1 run per cell, with the half-way look at 15 of 30 windows. projection-30w replaces projection-16w.
- **Hard stop (internal-task):** the thread stops if the projection (plan-cost, with the thread's spend so far as --own-usd) or the meter passes $7,500, counting model use, paid runs and VMs. It is in projection-30w's plan note and in the preregistration draft's "Cost projection" section as its spend stop.
- **OpenAI's cybersecurity flag is a safety stop.** It arrives as an error event inside a 200 stream, so the proxy never marks it. week.ts now reads Codex's own turn.failed event for it (`harnessSafetySignals`), and the evidence script lists every flagged attempt. The pilot's two cx-sol-plain ticket 6 stops were this flag.
- **Spend stop and ticket limit, for pilots:** a cell's `spend_stop_usd` starts no new ticket once the week-run's metered spend reaches it (a lease stop, HE-WEEK-009), and a plan's `first_tickets` runs only each window's first N tickets. The re-pilot ([week-repilot.json](week-repilot.json)) used both, with $30 leases and the spend stop $6 under each cell's tenth.
