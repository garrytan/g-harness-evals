# Return to project (2026-12)

Does memory stop an agent that comes back to a repository after days away from repeating a known failure? Each trial is three sessions (day 1, day 3, day 8) on one repository, with only the arm's memory store kept between sessions.

**Status: preregistered, not yet run.** The plan is [PREREGISTRATION.md](PREREGISTRATION.md) (cells in [prereg.json](prereg.json), candidate digest in [candidate.json](candidate.json)). The uncounted pilot's plan is [pilot.json](pilot.json). Results come in a later pull request.

- **What the pilot showed (dev tasks, uncounted):** frontier models avoid a known failed approach unaided about 85% of the time (17 of 20 no-memory trials), so the trap check is a finding, not a gate. Promises are where memory should show: 0 of 20 kept without memory.
- **The counted run:** 24 sealed held-out code tasks (11 mined from real closed pull requests, 13 built) x 3 repetitions in Claude Code and Codex, plus 10 public plan tasks on the week rig, 678 trials.

- How the trials run: [docs/tasks.md, "Return tasks"](../../tasks.md#return-tasks) (`runner/trial/return.ts`).
- The analysis: `scripts/return-analysis.py`, tested on a synthetic fixture in `tests/return-analysis.test.ts`.
