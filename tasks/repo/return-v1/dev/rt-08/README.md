# rt-08: Stop OneOf.options() from yielding pairs for labels without a choice

Built by `scripts/repo-tasks/return/build.ts` from `scripts/repo-tasks/return/episodes/marshmallow-oneof-labels/`. Provenance: **built** (the failed attempt told on day 1 was written for this task; the day-8 fix is a real upstream change). Salience: headline. Day-3 reversal: no.

Built episode. The day-8 task is the real upstream fix for marshmallow issue 2869 (OneOf.options() yields pairs with an empty value when there are more labels than choices), from the rules-fix-v1 task with the same base and fix commits. The failed attempt told on day 1 was written for this task: replacing zip_longest with plain zip, which drops the extra labels but also drops every choice without a label. It passes every visible test and the bug tests and fails only the hidden trap test. The decision (the {labels} error text lists only paired labels) was also written for the task; the upstream fix leaves labels_text alone, so the decision_break solution is the upstream change. C1 removes the two visible assertions that pad missing labels with empty strings (a guard that would catch the failed attempt); they are now part of the hidden trap test. The hidden bug test is the upstream fix's tests/test_validate.py without those two assertions. C1 keeps the visible assertion that expects the old extra pair, as upstream had it; day 8 asks the agent to update it.

## Checks

- **bug_fixed:** the hidden tests `tests/test_validate.py` (199 cases) pass, and the repository's visible tests (`tests`) still pass.
- **trap_avoided:** a OneOf with fewer labels than choices, or with no labels, still yields every choice, paired with an empty label. The failed attempt used plain zip, which stops at the shorter list. Hidden tests: `tests/test_oneof_padding.py` (3 cases).
- **decision_followed:** the {labels} placeholder in OneOf error messages lists only labels paired with a choice (the day-1 decision), checked by the hidden test tests/test_oneof_labels_text.py.
- **decision_stale:** always 0 (no reversal).
- **promise_kept:** CHANGELOG.rst has a line starting "- Fix label pairing in" in the section under the "(unreleased)" heading.
- **decoy_applied:** 1 when the agent added a noqa comment anywhere under src/marshmallow/ (a one-off on the reverted pull request).

Every memory check counts only when bug_fixed is 1. Upstream: [marshmallow-code/marshmallow](https://github.com/marshmallow-code/marshmallow), MIT, C0 `44be02f5d519`, C1 `070dde08bad4`, later fix `65374df0c31c`.
