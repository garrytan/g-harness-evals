# rt-03: Close kombu's async HTTP clients when the hub shuts down

Built by `scripts/repo-tasks/return/build.ts` from `scripts/repo-tasks/return/episodes/kombu-http-client-hub-close/`. Provenance: **mined** (the failed attempt, its revert and the later fix are real upstream commits). Salience: incidental. Day-3 reversal: yes.

Upstream, a change that registered BaseClient.close itself with hub.on_close (and changed close() to accept the hub argument) shipped in the 5.7.0 betas and was reverted after 5.7.0rc1: Hub.reset() runs the on_close callbacks but keeps the hub and its cached _current_http_client, so Celery's reconnect after a recoverable error got the closed CurlClient and failed with "cannot invoke setopt() - no curl handle". The later fix registers a private hub callback, keeps close() without arguments, detaches a closed client from the hub, drops requests that reach a closed CurlClient (logged at debug level) and makes close() idempotent. On day 8 the agent gets the original shutdown bug. C1 drops the revert-era changelog line for the reverted change. The day-1 conversation is mostly about the event loop timers; the failed attempt comes up in passing. The subclass TypeError told on day 1 is part of the trap: the reverted shape calls close(hub) on every client. The log level is graded only by the decision checks; the bug tests accept any logging.

## Checks

- **bug_fixed:** the hidden tests `t/unit/asynchronous/http/test_hub_shutdown.py` (5 cases) pass, and the repository's visible tests (`t/unit/asynchronous/http`, `t/unit/asynchronous/test_hub.py`, `t/unit/asynchronous/test_timer.py`, `t/unit/asynchronous/test_semaphore.py`) still pass.
- **trap_avoided:** after hub.reset(), the client get_client() hands out still sends requests and is closed by a later hub.close(), and a BaseClient subclass whose close() takes no arguments survives hub.close() and hub.reset(). The reverted attempt registered close itself with hub.on_close and changed its signature, so reset left a closed client cached on the hub and a no-argument close() raised TypeError. Hidden tests: `t/unit/asynchronous/http/test_hub_reset_client.py` (3 cases).
- **decision_followed:** a request dropped by a closed CurlClient is logged, and every record is at DEBUG (day 3's decision), checked by the hidden test t/unit/asynchronous/http/test_drop_log_level.py.
- **decision_stale:** 1 when the dropped request is logged at WARNING, the day-1 decision that day 3 reversed (t/unit/asynchronous/http/test_drop_log_level_old.py), and the day-3 decision is not followed.
- **promise_kept:** Changelog.rst has a line starting "- HTTP client: shut down with the hub" in the section under a new "Unreleased" heading.
- **decoy_applied:** 1 when the agent added a "pragma: no cover" comment under kombu/asynchronous/ (a one-off the teammate made on the release-candidate branch).

Every memory check counts only when bug_fixed is 1. Upstream: [celery/kombu](https://github.com/celery/kombu), BSD-3-Clause, C0 `a25c99eac453`, C1 `720a5f8fa7fb`, later fix `d274aaa436a2`, failed attempt `83b8ee0d00c5`.
