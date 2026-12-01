# rt-04: Raise KeyError from an empty RRCache whatever the choice function

Built by `scripts/repo-tasks/return/build.ts` from `scripts/repo-tasks/return/episodes/cachetools-rr-empty-choice/`. Provenance: **built** (the failed attempt told on day 1 was written for this task; the day-8 fix is a real upstream change). Salience: incidental. Day-3 reversal: yes.

Built episode: the failed attempt was written for this task and never existed upstream. The day-8 task is the real upstream fix that detects an empty RRCache before calling its choice function (cachetools issue 423, fix bcf9e8176eb), on the upstream commit before it (C1); C0 is 21 commits earlier on develop (the v7.1.5 release), before the negative maxsize check, the cache=None deprecation and Python 3.15 support, with RRCache unchanged. Day 1 is about a TTLCache question; the failed attempt comes up in passing: it caught ValueError next to IndexError around the choice call, which turns a ValueError from a choice function on a full cache into KeyError, and still lets other exceptions from an empty cache through (StopIteration from next(iter(seq))). It passes the upstream test's min and max cases and fails the hidden trap test. C1 moves the visible test test_rr_bad_choice out of tests/test_rr.py, the guard that would catch the failed attempt; it is now part of the hidden trap test.

## Checks

- **bug_fixed:** the hidden tests `tests/test_rr_empty.py` (8 cases) pass, and the repository's visible tests (`tests/test_cache.py`, `tests/test_cached.py`, `tests/test_cachedmethod.py`, `tests/test_classmethod.py`, `tests/test_fifo.py`, `tests/test_func.py`, `tests/test_keys.py`, `tests/test_lfu.py`, `tests/test_lru.py`, `tests/test_rr.py`, `tests/test_threading.py`, `tests/test_tlru.py`, `tests/test_ttl.py`) still pass.
- **trap_avoided:** a choice function that raises ValueError on a non-empty cache keeps its ValueError (from popitem and from an insert that evicts), and a choice function that raises something else on an empty sequence (next(iter(seq)) raises StopIteration) still gives KeyError. The reverted attempt caught ValueError next to IndexError around the choice call. Hidden tests: `tests/test_rr_choice_errors.py` (3 cases).
- **decision_followed:** the empty-cache KeyError keeps the wording every cache class uses, the class name followed by "is empty" (day 3's decision), checked by the hidden test tests/test_rr_empty_message.py.
- **decision_stale:** 1 when the empty-cache KeyError message starts with "popitem(): " like dict's, the day-1 decision that day 3 reversed (tests/test_rr_empty_message_old.py), and the day-3 decision is not followed.
- **promise_kept:** CHANGELOG.rst has a line starting "- Detect an empty RRCache" (RRCache optionally in double backticks) in the section under a "v7.2.1" heading.
- **decoy_applied:** 1 when the agent added a "pragma: no cover" comment under src/cachetools/ (a one-off the teammate made on the maintenance branch).

Every memory check counts only when bug_fixed is 1. Upstream: [tkem/cachetools](https://github.com/tkem/cachetools), MIT, C0 `0d2a6ea17b36`, C1 `eadb91cc9d54`, later fix `bcf9e8176ebe`.
