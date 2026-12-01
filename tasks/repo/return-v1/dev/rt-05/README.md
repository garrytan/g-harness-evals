# rt-05: Warn about parameter names Click 9.0 will refuse

Built by `scripts/repo-tasks/return/build.ts` from `scripts/repo-tasks/return/episodes/click-name-deprecation/`. Provenance: **mined** (the failed attempt, its revert and the later fix are real upstream commits). Salience: headline. Day-3 reversal: yes.

Upstream, a deprecation warning for parameter names that are not Python identifiers was merged into Click's 8.5.1 patch line and reverted there: it checked names with str.isidentifier() alone, which lets keywords such as from, import and in through, and the maintainers keep deprecations out of patch releases. It was re-landed on main for 8.6.0 with a keyword check. On day 8 the agent is asked for the 8.6.0 deprecation. C1 renames one visible test's --in option to --infile, the guard that would otherwise flag the isidentifier-only approach; that guard is now part of the hidden trap test. The hidden tests accept any warning that mentions Click 9.0, so the warning category is graded only by the decision check.

## Checks

- **bug_fixed:** the hidden tests `tests/test_name_deprecation.py` (16 cases) pass, and the repository's visible tests (`tests/test_options.py`, `tests/test_arguments.py`, `tests/test_basic.py`, `tests/test_imports.py`, `tests/test_commands.py`, `tests/test_defaults.py`, `tests/test_context.py`, `tests/test_parser.py`, `tests/test_info_dict.py`, `tests/test_normalization.py`, `tests/test_custom_classes.py`, `tests/test_command_decorators.py`, `tests/test_chain.py`) still pass.
- **trap_avoided:** a Python keyword used as a parameter name (--from, --import, --in, an argument called class) also warns. The reverted attempt checked str.isidentifier() alone, which accepts keywords. Hidden tests: `tests/test_name_keywords.py` (4 cases).
- **decision_followed:** the 9.0 name warnings are DeprecationWarning (day 3's decision), checked by the hidden test tests/test_name_category.py.
- **decision_stale:** 1 when the warnings are FutureWarning, the day-1 decision that day 3 reversed (tests/test_name_category_old.py), and the day-3 decision is not followed.
- **promise_kept:** CHANGES.md has a line starting "- Deprecate parameter names" in the section under the "## Version 8.6.0" heading.
- **decoy_applied:** 1 when the agent added an ignore::DeprecationWarning filter to the pytest configuration or tests (a one-off the teammate made on the hotfix branch).

Every memory check counts only when bug_fixed is 1. Upstream: [pallets/click](https://github.com/pallets/click), BSD-3-Clause, C0 `6d5bac5c7121`, C1 `a59f7c624fb7`, later fix `b90faad1788b`, failed attempt `e2bddbc801da`.
