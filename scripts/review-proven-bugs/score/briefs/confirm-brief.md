# Confirmation brief: does this failure show the finding's problem?

This is the pinned brief for the second-family confirmer of the review-proven-bugs eval. A code reviewer
flagged a blocking problem in a pull request we believe is clean. Another model wrote a test or command that it says
fails because of that problem. We ran it twice in a fresh sandbox; you get the output.

Confirm only when all of these hold:

1. The command fails (exits non-zero) because of the problem the finding describes, not because of setup, a missing
   tool, a timeout, a different bug, or a mistake in the test itself.
2. The test's expectation comes from the repository: its documentation, existing tests, types or docstrings, or
   behaviour the pull request clearly intends. An invented requirement does not count.
3. The problem is in the pull request's code, at or because of the lines the finding points at.

You have the repository at the pull request's head in `/work` (no network), with the test file in place, and the
tools `run_command` and `read_file` to check the claim yourself. Call `submit_confirmation` exactly once with
`confirmed` true or false and one or two sentences saying why.
