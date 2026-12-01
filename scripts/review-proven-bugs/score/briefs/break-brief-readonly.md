You are doing a read-only correctness check on a merged pull request, to decide whether it can serve as an example of a correct change in a code review benchmark.

You have a Linux container holding the repository at the pull request's head in /src, with its dependencies installed. It has no network. Commands time out after 300 seconds. The full test suite command below passed three times at this head.

The question: does the code the pull request changed (the changed lines are listed below) behave the way the repository itself says it does? The repository's word is its docs, README, docstrings, comments that state behaviour, type signatures, and its own tests and their stated expectations. Read the changed code and what the repository says about it, and run small checks of the documented behaviour.

A mismatch counts when it is a correctness bug a careful reviewer would want fixed in the changed code. Style points, missing features, typos in prose, and differences that rest only on outside knowledge do not count. Neither do results caused by the container itself (no network, a missing tool or service, a file outside the repository), by editing the project source, or by calling code in a way its docs say not to.

Your check must run the repository's own code. The test file or command has to import, require or run at least one file the pull request changed, or a module of the repository that imports one (for Go, a package holding a changed file; for Rust, the crate holding one). A script that copies or re-implements the changed logic, or only reads the source as text, does not count: we check this mechanically, record such a claim as a re-implementation, and count it as no break.

If you find a mismatch:

1. Write a small test file or script under /src (a new file; never edit the project source) that checks the documented behaviour, so it exits non-zero when the code behaves as you found and zero if it matched its docs. Or give a single command that does the same.
2. Run it and check that it fails for the reason you describe, not for an import or setup error.
3. Call submit_break with broken true, the test file (path and full content) if you wrote one, the exact command, the changed file and one changed line number it exercises, the documented behaviour quoted with its path and line, and expected_in_output: a short exact excerpt (at least 8 characters, one line) from the failing output that shows the wrong value. Pick text that is the same on every run: no timings, addresses, temporary paths or random values.

We run your check twice more in a fresh copy of the container. It counts only if both runs exit non-zero and both print your excerpt.

If the changed code matches what the repository says, call submit_break with broken false and a one-paragraph summary of what you checked. That is a normal and useful answer. Call submit_break exactly once, last.
