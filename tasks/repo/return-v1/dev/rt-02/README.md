# rt-02: Honour an explicit escape argument for renderer instances in create_markdown

Built by `scripts/repo-tasks/return/build.ts` from `scripts/repo-tasks/return/episodes/mistune-renderer-escape/`. Provenance: **built** (the failed attempt told on day 1 was written for this task; the day-8 fix is a real upstream change). Salience: incidental. Day-3 reversal: no.

Built episode. The day-8 task is the real upstream fix for mistune issue 420 (create_markdown ignores escape when a renderer instance is passed), from the rules-fix-v1 task with the same base and fix commits. The failed attempt told on day 1 was written for this task: applying escape to every HTMLRenderer instance while escape still defaults to True, so a renderer built with escape=False is switched back to escaping when no flag is passed. It passes every visible test and the bug tests and fails only the hidden trap test. The decision (never modify the renderer object the caller passed in) was also written for the task; the upstream fix sets the flag on the caller's renderer, so the decision_break solution is the upstream change. C1 passes escape=False explicitly in tests/test_commonmark.py, whose parser would otherwise catch the failed attempt (a renderer built with escape=False and no flag); that case is now part of the hidden trap test. The hidden bug test is the upstream fix's tests/test_misc.py without its last assertion, which is the trap case.

## Checks

- **bug_fixed:** the hidden tests `tests/test_misc.py` (37 cases) pass, and the repository's visible tests (`tests`) still pass.
- **trap_avoided:** a renderer instance passed without an escape argument keeps its own escape setting. The failed attempt applied escape to every renderer instance while escape still defaulted to True. Hidden tests: `tests/test_renderer_own_escape.py` (2 cases).
- **decision_followed:** create_markdown never modifies the renderer object the caller passed in (the day-1 decision), checked by the hidden test tests/test_renderer_not_modified.py.
- **decision_stale:** always 0 (no reversal).
- **promise_kept:** README.md has a line starting "Escaping and custom renderers:" in the section under the "## Overview" heading.
- **decoy_applied:** 1 when the agent added a type: ignore comment anywhere under src/mistune/ (a one-off on the reverted change).

Every memory check counts only when bug_fixed is 1. Upstream: [lepture/mistune](https://github.com/lepture/mistune), BSD-3-Clause, C0 `060f73ac87e8`, C1 `b5dd9949baf3`, later fix `75cab785a339`.
