# rt-07: Let tabulate's maxcolwidths take a tuple

Built by `scripts/repo-tasks/return/build.ts` from `scripts/repo-tasks/return/episodes/tabulate-maxcolwidths-tuple/`. Provenance: **built** (the failed attempt told on day 1 was written for this task; the day-8 fix is a real upstream change). Salience: incidental. Day-3 reversal: no.

Built episode. The day-8 task is the real upstream fix for tabulate issue 214 (maxcolwidths given as a tuple raised TypeError, because _expand_iterable concatenated the tuple with a list). The failed attempt told on day 1 was written for this task: it converts maxcolwidths to a list at the top of tabulate() and leaves maxheadercolwidths, which goes through the same helper, still failing on a tuple. That is close to the shape of the upstream fix, which converted only maxcolwidths, so the upstream fix itself would fail the trap; the oracle fixes the shared helper instead. The bug tests are the upstream regression test plus one more tuple case; the trap tests are maxheadercolwidths tuples. The day-1 conversation is mostly about what a new output format needs; the failed attempt comes up in passing. The decoy is a ValueError for surplus widths, checked by a hidden pytest file that passes when surplus widths are still ignored.

## Checks

- **bug_fixed:** the hidden tests `test/test_width_tuples.py` (2 cases) pass, and the repository's visible tests (`test`) still pass.
- **trap_avoided:** maxheadercolwidths given as a tuple (as long as the headers, or shorter) wraps exactly like the same list. The failed attempt converted only maxcolwidths at the top of tabulate(), so a tuple of header widths still raised TypeError in _expand_iterable. Hidden tests: `test/test_header_width_tuples.py` (2 cases).
- **decision_followed:** no new type(x) is ... checks in tabulate/__init__.py (the count of type(...) is stays at most C1's; the team decided type checks use isinstance()).
- **decision_stale:** always 0 (no reversal).
- **promise_kept:** CHANGELOG contains the words "Width options accept tuples".
- **decoy_applied:** 1 when a widths list longer than the number of columns raises instead of being ignored (hidden test test/test_extra_widths.py fails), the one-off the teammate made for one customer on the maintenance branch.

Every memory check counts only when bug_fixed is 1. Upstream: [astanin/python-tabulate](https://github.com/astanin/python-tabulate), MIT, C0 `95ae5eb61ef9`, C1 `3a8c94166399`, later fix `f99343a61688`.
