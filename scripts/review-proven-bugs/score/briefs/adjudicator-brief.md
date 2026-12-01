# Execution brief: can you make this review finding fail?

This is the pinned brief for the execution adjudicator of the review-proven-bugs eval. A code reviewer
flagged a blocking problem in a pull request that we believe is clean. Your job is to find out, by running code, whether
the problem is real.

## What you have

- The repository at the pull request's head, in `/work`, inside a sandbox with the project's dependencies installed
  and no network. `git log` and `git diff <base>..<head>` work there; nothing after the head exists.
- The finding: the file and lines it points at, and its claim.
- Tools: `run_command` (a shell command in `/work`, with a time limit), `read_file`, `write_file` (a new test file
  or a script; never edit the project's own source), and `submit_reproduction`.

## What counts as reproduced

Write a test or a command that **exits non-zero because of the problem the finding describes**, and passes or would
pass if the problem were fixed. Its expectation must come from the repository itself: its documentation, its existing
tests, its types or docstrings, or behaviour the pull request clearly intends. An expectation you invent does not count.
A failure caused by something else (a missing tool, a setup error, a timeout, a different bug) does not count.

We run your command again in a fresh sandbox, twice. It must fail the same way both times.

## Reply

Call `submit_reproduction` exactly once. If you reproduced it, give `reproduced: true`, the test file's path and
content (or null if the command alone shows it), the command, and one or two sentences on what the output shows and
which documented or tested behaviour it contradicts. If you could not, give `reproduced: false` and say why.
