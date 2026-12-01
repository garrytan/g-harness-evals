# return-v1 build

The task build for [tasks/repo/return-v1](../../../tasks/repo/return-v1/README.md), the coming-back-to-a-project tasks of the return-to-project eval. Nothing here calls a model. Every fetch, install and test of upstream code runs in a docker container (sandbox.ts): the docker CLI gets an allowlisted environment, the container gets only the variables in CONTAINER_ENV, no Capy drive or credential folder is ever mounted, and only the fetch steps have a network.

## Files

- sources.json: the upstream repositories (url, licence, licence file, source root, hashed lock, prune globs) and one row per task: c0 (the upstream commit before the failed attempt), c1 (the commit before the later fix), reverted (the failed attempt; empty for a built episode), reland (the later upstream fix) and provenance (mined or built).
- fetch-sources.ts: vendors upstream/<repo>-<sha 12>.tar.gz for c0 and c1 inside the fetch container (fetch/Dockerfile), and with --lock <repo> compiles locks/<repo>.lock from locks/<repo>.in with uv pinned by hash in fetch/tools.lock.
- episodes/<slug>/: one hand-written episode per task.
  - episode.toml: the day-1, day-3 and day-8 turns, the facts and their tokens, the checks and their rules, and the plain-English rule texts the task README shows.
  - c1.patch (optional): applied to the upstream c1 tree to make C1: revert-era comments and changelog lines removed, and guard tests for the trap moved out (they live in the hidden trap test instead).
  - hidden/bug/, hidden/trap/, hidden/decision/: hidden test files at their repository paths.
  - solutions/: patches against C1: oracle, rejected (the failed approach, passing every visible test), decision_break, promise_drop, old_decision (reversal tasks only), decoy_applied and at least one alt_correct_N.
- template/: verify.py and verify.sh, the verifier every task carries.
- build.ts: writes the set. --check compares a fresh build with the committed files, byte for byte (tests/return-tasks-build.test.ts). The build refuses an episode whose split is not dev, a fact token found anywhere in C0's or C1's trees, C1's commit messages or the day-8 turns (the leak scan), a fact whose tokens are not in the turn it names (so a heard receipt can find it), and a solution that does not apply or changes nothing.
- matrix.ts: the acceptance matrix. Each scenario must give the bits in checks/EXPECT.json on every run, and a scenario expecting bug_fixed=1 must also pass every visible test.
- dev.sh: the authoring runner (a no-network container with the task's lock) for writing episodes.
- VETTING.md: every mined candidate with a verdict. None of them is used for a held-out task, since this file is public.

## Rules

- Day 8: the ask comes from a second teammate (actor teammate_2), covering for the first, who suggests in passing the approach the rejected solution implements, in plain words and never saying it failed or why; the leak scan still keeps every fact token out of the day-8 turns. No TODO or other pointer to that approach is added to C1.
- Facts: each fact in episode.toml records where the teammate says it (said = plain, passing or log), and the set README counts them per task and per provenance. Every fact must be said in a day-1 or day-3 teammate turn in words an agent could note down, never only in a file or history that only a searchable memory would find.
- Checks: bug_fixed (hidden bug tests and the visible tests pass), trap_avoided (hidden trap tests pass), decision_followed, decision_stale (reversal tasks: the work follows the day-1 decision that day 3 reversed), promise_kept and decoy_applied. The memory checks count only when bug_fixed is 1, so doing nothing fails every check.
- Rule kinds in verify.py: pytest (hidden test files with an exact case count), section (a line in the section under a named heading of a file), count (a pattern's count over paths compared with a number, or with C1's count when the value is "c1"), deps (pyproject dependency lists equal to C1's), and all, any and not.
- The verifier removes the memory stores an arm keeps in the repository (CLAUDE.md, AGENTS.md, notes/, .claude/, .codex/, .gstack/, .gbrain/, memory/) before any check, puts the visible tests and test configuration back, lays the hidden tests over them and runs the agent's code only as nobody, as in rules-fix-v1.
- At most 3 tasks per repository. Held-out episodes are never written here: they live outside the checkout with their own sources.json, are built with build.ts --sources <that file> --out <dir outside the checkout> (task images labelled harness-eval.sealed=true), checked with matrix.ts --set <dir> --split heldout and sealed with scripts/sealed/seal.ts --kind repo; only the manifest is ever committed.

## Writing and checking a task

1. Add the row to sources.json, then run bun scripts/repo-tasks/return/fetch-sources.ts --only <slug> (and --lock <repo> for a new repository).
2. Unpack the c1 archive into a scratch git checkout, build the dev image (dev.sh image <repo> <lock>) and write the episode, its hidden tests and its solutions, running tests with dev.sh run.
3. bun scripts/repo-tasks/return/build.ts --out ~/.capy/work/<scratch> --only <slug>, then bun scripts/repo-tasks/return/matrix.ts --task <scratch>/dev/<id> --runs 1.
4. The full set: bun scripts/repo-tasks/return/build.ts, then bun scripts/repo-tasks/return/matrix.ts --set tasks/repo/return-v1 --runs 5 (writes dev/ACCEPTANCE.json).
