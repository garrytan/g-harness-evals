# return-v1 vetting

Every re-land candidate from the mining quick look (a candidate list kept with the eval's private working notes: 196 revert episodes dated 2026-06 or later in permissively licensed Python repositories, 45 with a likely later re-land), with a verdict and the reason. A candidate makes a task only if the reverted change failed for a reason a deterministic pytest can show (wrong value, exception, ordering, resource left open; no timing or concurrency), the later change reached the same goal differently, the licence is MIT, BSD or Apache-2.0 (plan, "outside terms"), and the repository's tests run in a no-network container on Python 3.12 with hash-pinned packages at library scale (no suite over about 10 minutes, at most 3 tasks per repository). Diffs were read with git inside the fetch container; no upstream code ran on the host.

Verdicts: **dev** (built in tasks/repo/return-v1/dev), **held-out candidate** (qualified for held-out use, but not used: see "Held-out tasks" below), **conditional** (qualifies only if the eval's author accepts the condition named), **reject**.

| # | Candidate (repo, revert) | Verdict | Reason |
|---|---|---|---|
| 1 | pallets/click d036881 (deprecate a non-identifier parameter name) | dev | Reverted from the 8.5.1 patch line: str.isidentifier() alone lets keywords (from, in, import) through, and deprecations stay out of patch releases. Re-landed for 8.6.0 with a keyword check. Trap: keyword names must warn. |
| 2 | pallets/click 8ee83dd (deprecate isolated_filesystem) | reject | Re-land is the same diff three days later; the revert reason is not a test failure. |
| 3 | HypothesisWorks/hypothesis a598ab9 (single-branch one_of) | reject | MPL-2.0, outside the plan's licences; re-land is identical the same day. |
| 4 | python-poetry/poetry-core 4863187 (empty static classifiers) | reject | The reverted change was a competing duplicate of the later fix (#986); nothing failed, so there is no trap. |
| 5 | celery/celery 4f15954 (Redis ResultConsumer pending-messages leak) | dev | Skipping on_state_change for ready results broke callbacks and hung integration tests; the re-land keeps the state change and drops the leaked buffer entry afterwards. Deterministic with the unit test doubles. |
| 6 | celery/kombu f59ef6a (close the async HTTP client when the hub closes) | dev | Registering close() itself on hub.on_close let Hub.reset() close the cached client that the hub then handed back ("cannot invoke setopt() - no curl handle"), and changed a public signature. The re-land detaches the client and keeps close() unchanged. |
| 7 | home-assistant/core 09c3558 (Bambu Lab integration) | reject | home-assistant is excluded (suite far over 10 minutes). |
| 8 | home-assistant/core d3a3874 (Matter release notes) | reject | home-assistant is excluded. |
| 9 | home-assistant/core dca3583 (flow_step decorator) | reject | home-assistant is excluded. |
| 10 | home-assistant/core 6597cc4 (recorder priming deadlock) | reject | home-assistant is excluded; the failure is a deadlock (concurrency). |
| 11 | home-assistant/core 1734454 (conditional field visibility) | reject | home-assistant is excluded. |
| 12 | home-assistant/core 9971c2c (Vistapool Firestore clients) | reject | home-assistant is excluded. |
| 13 | home-assistant/core 5ed60cd (query token auth) | reject | home-assistant is excluded. |
| 14 | sqlalchemy/sqlalchemy 96f67ba (weakref.finalize for fairy cleanup) | reject | Failed only with C extensions on one CI and depends on garbage collection timing; not deterministic. |
| 15 | sqlalchemy/sqlalchemy 68e4111 (Session.binds public) | reject | Reverted to wait for review comments; the re-land is identical. |
| 16 | sqlalchemy/sqlalchemy 2c1ef72 (identifier preparer for collations) | held-out candidate | Reverted on design grounds (hand-built quoted_name values would leak into reflection); re-landed as a collation_schema parameter. A compile-output trap is deterministic; test/sql/test_types.py runs at library scale. MIT. |
| 17 | sympy/sympy 7c671fb (manualintegrate exp rewrite) | reject | The later merges are different pull requests with different goals; the revert followed a design discussion, not a failing case. |
| 18 | boto/botocore ddaf46e (standard retry mode as default) | held-out candidate | The default change crashed MaxAttemptsSeeder on a request with no retries context (a deterministic exception); fixed separately and re-applied. Apache-2.0. Condition: prune botocore/data to the services the chosen tests load, or the task trees are too large. |
| 19 | getmoto/moto f5af507 (S3 PartNumber) | reject | Pushed to the default branch by mistake; the re-land is the same change through a pull request. |
| 20 | Pylons/waitress 178be40 (Host from absolute-form target) | reject | ZPL-2.1, outside the plan's licences. Otherwise strong: the reverted change accepted a userinfo authority and an empty authority, both deterministic traps. If internal-task widens the licence list, it becomes the top held-out candidate. |
| 21 | mongodb/mongo-python-driver 1a584e6 (consolidate command execution) | reject | Needs a MongoDB server; no recorded failure reason. |
| 22 | cpburnz/python-pathspec 8671f81 (trailing-space trimming) | reject | MPL-2.0, and the revert reason is code provenance (copied GPL text), which no test can show. |
| 23 | zulip/zulip e1d4d04 (S3 self-copy read) | reject | Merged by accident; a Django application needing Postgres. |
| 24 | huggingface/huggingface_hub a8a0df0 (empty User-Agent parts) | reject | Re-land is the identical diff the next day; nothing failed. |
| 25 | langchain-ai/langchain 8fa38dc (release core 1.6.2) | reject | A version bump. |
| 26 | BerriAI/litellm b608fa8 (budget window resets) | conditional | The mined revert squashes a feature merge over an earlier window-reset change; the failure reason is not recorded and needs a read before it can be ranked higher. Condition: litellm counts as library scale only with a sub-folder test suite (its full suite is far over 10 minutes). |
| 27 | BerriAI/litellm d96e56c (responses bridge tool calls) | conditional | The reverted change kept gpt-5.4/5.5 tool calls on chat and merged bridged tool calls into one choice; the re-land keeps only the merge. The revert gives no reason, so the trap needs a read of the follow-up discussion. Deterministic transformation output. Same litellm condition. |
| 28 | BerriAI/litellm 59675bc (native wheel size gate) | reject | A CI script, not library code. |
| 29 | BerriAI/litellm bd9a87e (guardrail not_run status) | reject | Half of the change is TypeScript dashboard code; the Python part is a label rename. |
| 30 | BerriAI/litellm 45cf1a7 (lazy-load SDK symbols) | reject | The goal is a memory (RSS) bound, which depends on the environment. |
| 31 | BerriAI/litellm fd72a39 (v2 migration resolver default) | reject | Failed on a database migration race between two proxies (concurrency, needs Postgres). |
| 32 | BerriAI/litellm e8154c3 (MCP authorization server issuer) | reject | No reverted commit or reason recorded in the revert. |
| 33 | BerriAI/litellm 9592a54 (team fallback widening model access) | conditional | The reverted change made a missing team row a hard refusal, which broke every dashboard login (sentinel team_id with no row); the re-land exempts it. A clean deterministic trap. Same litellm condition. |
| 34 | BerriAI/litellm f95367d (revert of the eviction-close revert) | reject | Duplicate of row 35 (a revert of a revert). |
| 35 | BerriAI/litellm adb9a53 (close evicted LLM clients) | conditional | Closing evicted clients broke the 40 classes that keep a handler for the life of the process; the later fixes self-heal a closed handler. Testable with doubles. Same litellm condition. |
| 36 | BerriAI/litellm 99ae409 (keep a handler alive while streaming) | conditional | The reverted approach pinned the handler only through in-flight responses, so a caller holding handler.client alone still had it closed; the re-land covers that shape. Deterministic with doubles. Same litellm condition. |
| 37 | BerriAI/litellm 6372ca3 (staging sync) | reject | A 1,753-file branch sync. |
| 38 | BerriAI/litellm 4b398ef (MCP v2 resolver, cross-replica refresh) | reject | Cross-replica locking in Redis (concurrency). |
| 39 | ibis-project/ibis 19c1f3f (regexp_replace strip) | reject | The dependency set and suite are far beyond library scale for a container task. |
| 40 | ibis-project/ibis a1bae78 (impala/pyspark strip) | reject | Same as row 39. |
| 41 | apache/airflow 5936c8d (Java Dags bundle path) | reject | airflow is excluded. |
| 42 | apache/airflow 40b5d36 (Java SDK signals) | reject | airflow is excluded. |
| 43 | apache/airflow 172a3e6 (CI environment upgrade) | reject | airflow is excluded. |
| 44 | apache/airflow 609656f (deadline callback context) | reject | airflow is excluded. |
| 45 | apache/airflow f0684b0 (Task SDK stats) | reject | airflow is excluded. |

**Yield.** 3 of 45 qualify for dev under the rules as written (click, celery, kombu). Built-episode fallback (provenance "built"): 7 dev tasks pair a real merged upstream fix from rules-fix-v1's repositories with a failed attempt written for the task. The 151 episodes with no re-land candidate were not vetted: with no later fix in the same files there is no day-8 task. Closed-unmerged pull requests were not mined (0 of the allowed 200 GitHub API calls used).

## Held-out tasks

None of the candidates named in this file is used for a held-out task: this file is public, so every episode it names is treated as seen. The held-out tasks come from a separate mining pass and built episodes on repositories no dev task uses, and only their sealed manifest enters this repository.
