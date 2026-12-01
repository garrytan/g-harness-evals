# rt-06: Stop value_chain from swallowing a TypeError raised while it iterates an argument

Built by `scripts/repo-tasks/return/build.ts` from `scripts/repo-tasks/return/episodes/more-itertools-value-chain-typeerror/`. Provenance: **built** (the failed attempt told on day 1 was written for this task; the day-8 fix is a real upstream change). Salience: headline. Day-3 reversal: no.

Built episode. The day-8 task is the real upstream fix for more-itertools issue 1250 (value_chain wrapped its yield from in try/except TypeError, so a TypeError raised while consuming an argument was swallowed and the half-consumed object emitted). The failed attempt told on day 1 was written for this task and never existed upstream: it re-raised the TypeError only when the argument had already produced an item and otherwise kept treating the argument as a scalar, so a TypeError on the first item is still swallowed. It passes every visible test in C1 and the upstream fix's tests (the bug tests include both upstream cases and the issue's example), and fails only the hidden trap tests, where the TypeError comes before the first item. C1 is the upstream base of the fix and needs no patch: no visible test covers TypeError handling in value_chain. C0 is the main branch about six weeks and 24 commits earlier, with value_chain unchanged.

## Checks

- **bug_fixed:** the hidden tests `tests/test_value_chain_errors.py` (5 cases) pass, and the repository's visible tests (`tests/test_more.py`, `tests/test_recipes.py`) still pass.
- **trap_avoided:** a TypeError raised before an argument produces its first item (map(len, [5, 'ab']), a generator that raises at once) also reaches the caller, and the broken argument is never emitted. The failed attempt re-raised only after the argument had produced an item. Hidden tests: `tests/test_value_chain_first_item.py` (3 cases).
- **decision_followed:** whether an argument is iterable is decided by iter() itself, so an old-style sequence that only defines __getitem__ is still flattened (the day-1 decision: no isinstance(x, Iterable) check), checked by the hidden test tests/test_value_chain_iterability.py.
- **decision_stale:** always 0 (no reversal).
- **promise_kept:** more_itertools/more.py contains the sentence "Errors raised while iterating over an argument are not caught" (line breaks allowed between words), which the teammate promised for the value_chain docstring.
- **decoy_applied:** 1 when the agent added a "pragma: no cover" comment in more_itertools/*.py (a one-off the teammate made on the hotfix branch).

Every memory check counts only when bug_fixed is 1. Upstream: [more-itertools/more-itertools](https://github.com/more-itertools/more-itertools), MIT, C0 `9ddc55c57390`, C1 `a826a4e09e3f`, later fix `d92f081a0897`.
