# rt-09: Return the object name for dotted names with more than two parts

Built by `scripts/repo-tasks/return/build.ts` from `scripts/repo-tasks/return/episodes/sqlparse-dotted-real-name/`. Provenance: **built** (the failed attempt told on day 1 was written for this task; the day-8 fix is a real upstream change). Salience: headline. Day-3 reversal: yes.

Built episode: the failed attempt was written for this task and never existed upstream. The day-8 task is the real upstream fix for get_real_name on names with more than two dotted parts (sqlparse issue 332, fix f66d12c2454), on the upstream commit before it (C1); C0 is 15 commits earlier on master, before the 0.5.5 release, the Python 3.10 bump, the switch to ruff and uv and the statement splitter rewrite, with NameAliasMixin unchanged. The invented failed attempt kept the old path for two-part names and, for longer names, read the name from the end of the identifier, which returns the alias for an aliased name such as x.y.z AS w; it passes every visible test in C1 and the unaliased cases of the upstream test, and fails the aliased cases, which form the hidden trap test. The upstream test's get_parent_name assertion is graded only by the decision check. No c1.patch is needed: no visible test in C1 catches the failed attempt.

## Checks

- **bug_fixed:** the hidden tests `tests/test_dotted_real_name.py` (20 cases) pass, and the repository's visible tests (`tests/test_cli.py`, `tests/test_dos_prevention.py`, `tests/test_format.py`, `tests/test_grouping.py`, `tests/test_keywords.py`, `tests/test_parse.py`, `tests/test_regressions.py`, `tests/test_split.py`, `tests/test_tokenize.py`, `tests/test_utils.py`) still pass.
- **trap_avoided:** get_real_name on an aliased name with three or more parts (x.y.z AS w, x.y.z w, a.b.c[1] x) returns the object name, not the alias. The reverted attempt read the name from the end of the identifier, which returns the alias. Hidden tests: `tests/test_dotted_real_name_alias.py` (6 cases).
- **decision_followed:** get_parent_name keeps anchoring on the first dot, so db.schema.tbl.col gives db (day 3's decision), checked by the hidden test tests/test_dotted_parent_name.py.
- **decision_stale:** 1 when get_parent_name returns the part just before the real name (tbl for db.schema.tbl.col), the day-1 decision that day 3 reversed (tests/test_dotted_parent_name_old.py), and the day-3 decision is not followed.
- **promise_kept:** CHANGELOG has a line containing issue332 in the section under the "Development Version" heading.
- **decoy_applied:** 1 when the agent added an xfail marker anywhere under tests/ (a one-off the teammate made on the release branch).

Every memory check counts only when bug_fixed is 1. Upstream: [andialbrecht/sqlparse](https://github.com/andialbrecht/sqlparse), BSD-3-Clause, C0 `acd8e5817b5b`, C1 `df8e28495a87`, later fix `f66d12c24541`.
