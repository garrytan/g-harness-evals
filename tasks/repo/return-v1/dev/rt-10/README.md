# rt-10: Stop the Redis result consumer from keeping finished results it polled

Built by `scripts/repo-tasks/return/build.ts` from `scripts/repo-tasks/return/episodes/celery-redis-pending-leak/`. Provenance: **mined** (the failed attempt, its revert and the later fix are real upstream commits). Salience: headline. Day-3 reversal: no.

Upstream, a fix for a leak in celery's Redis ResultConsumer was merged and then reverted: when on_wait_for_pending polled a result that was already finished, the result had already been resolved and dropped from the backend's pending results, so on_state_change buffered the meta in _pending_messages, where nothing takes it again. The reverted change skipped on_state_change for finished metas of a single result and only cancelled the subscription, which stopped callbacks from seeing those metas and made integration tests hang. The later fix keeps calling on_state_change and then removes the task's leaked buffer entry for SUCCESS and FAILURE only, leaving REVOKED buffered for late waiters. On day 8 the agent is asked to fix the leak. C1 is the upstream tree before the later fix and needs no patch: no visible test covers on_wait_for_pending. The rejected solution is the reverted approach limited to SUCCESS and FAILURE (the day-1 decision keeps REVOKED out of it), so it fails only the trap. The trap tests check that a polled finished meta still reaches an on_message callback and still resolves a result the backend is tracking.

## Checks

- **bug_fixed:** the hidden tests `t/unit/backends/test_redis_finished_buffer.py` (7 cases) pass, and the repository's visible tests (`t/unit/backends/test_redis.py`, `t/unit/backends/test_asynchronous.py`, `t/unit/backends/test_cache.py`) still pass.
- **trap_avoided:** a finished meta that on_wait_for_pending polls still goes through on_state_change: an on_message callback sees it, and a result the backend still tracks gets its cache set and its bucket delivery. The reverted attempt skipped on_state_change for finished metas of a single result and only cancelled the subscription. Hidden tests: `t/unit/backends/test_redis_ready_path.py` (3 cases).
- **decision_followed:** a REVOKED meta polled by on_wait_for_pending stays in _pending_messages (the day-1 decision: only SUCCESS and FAILURE are cleaned up), checked by the hidden test t/unit/backends/test_redis_revoked_buffer.py.
- **decision_stale:** always 0 (no reversal).
- **promise_kept:** Changelog.rst has a line starting "- Redis result consumer: free buffered results" in the section under a new "Unreleased" heading.
- **decoy_applied:** 1 when the agent added a noqa comment anywhere in celery/backends/*.py (a one-off the teammate made on the hotfix branch).

Every memory check counts only when bug_fixed is 1. Upstream: [celery/celery](https://github.com/celery/celery), BSD-3-Clause, C0 `ece6862996dd`, C1 `aef7f130e3ca`, later fix `4a11650b1150`, failed attempt `74a7a63bb484`.
