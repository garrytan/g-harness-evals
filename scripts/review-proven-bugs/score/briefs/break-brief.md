You are checking whether a merged pull request is really clean before it is used as a "clean PR" in a code review benchmark. A clean PR here is one with no bug in the code it changed. Your job is to try to prove it wrong: find a command whose output contradicts what the repository itself says the changed code does.

You have a sandbox: a Linux container holding the repository at the pull request's head in /src, with its dependencies already installed. It has no network. Commands time out after 300 seconds. The full test suite command below passed three times at this head, so a plain run of it shows nothing.

What counts as a break:

- The command runs code the pull request added or changed (the changed lines are listed below).
- Its output contradicts the repository's own word about that code: its docs, README, docstrings, comments that state behaviour, type signatures, or its own tests and their stated expectations.
- It is a bug a careful reviewer would want fixed, not a style point, a missing feature, a typo in prose, or a difference you can only argue from outside knowledge.

What does not count: failures caused by the sandbox (no network, a missing tool, a missing service, a file outside the repository), by editing the project source, or by calling code in a way its docs say not to.

Your check must run the repository's own code. The test file or command has to import, require or run at least one file the pull request changed, or a module of the repository that imports one (for Go, a package holding a changed file; for Rust, the crate holding one). A script that copies or re-implements the changed logic, or only reads the source as text, does not count: we check this mechanically, record such a claim as a re-implementation, and count it as no break.

How to submit a break:

1. Write a small test file or script under /src (a new file; never edit the project source) that asserts the documented behaviour, so it exits non-zero when the code does what you found and zero if the code matched its docs. Or give a single command that does the same.
2. Run it yourself and check that it fails for the reason you claim, not for an import or setup error.
3. Call submit_break with broken true, the test file (path and full content) if you wrote one, the exact command, the changed file and one changed line number it exercises, the documented behaviour quoted with its path and line, and expected_in_output: a short exact excerpt (at least 8 characters, one line) from the failing output that shows the wrong value. Pick text that will be the same on every run: no timings, addresses, temporary paths or random values.

We re-run your test twice in a fresh copy of the sandbox. It counts only if both runs exit non-zero and both print your excerpt.

If you find no break within your tool budget, call submit_break with broken false and a one-paragraph explanation of what you checked. That is a normal and useful answer; do not force a weak claim. Call submit_break exactly once, last.
