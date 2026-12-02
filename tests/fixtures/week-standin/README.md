# Week-run stand-in window (keyless smoke only)

A three-ticket window built from [pallets/itsdangerous](https://github.com/pallets/itsdangerous) (BSD-3-Clause) for the
week sequencer's keyless smoke (`scripts/frontier-harbor/week.ts`). It is not a counted window and is never graded for a
result: the counted windows come from the task builder under `tasks/week-eng/`.

- Ticket 1: base 05c805f, the team's fix 1e9550e (deprecate `__version__`).
- Ticket 2: base 93ae366, the team's fix 2f69e84 (no SHA-1 at import, for FIPS builds).
- Ticket 3: base 4dffa19, the team's fix 31f46a3 (remove `__version__`).

The hidden tests are ours, written to fail at each base and pass at each fix. Each ticket text ends with a
`FAKE-RUN-B64:` line that the fake upstream (`fake-upstream.ts --tool-call --fake-run`) turns into the one shell command
its scripted agent runs (`tickets/t<k>.fake.sh`): ticket 1 leaves a note in the home folder, a line in the memory files and
a gstack learning where gstack is installed; tickets 2 and 3 read them back; ticket 3 also applies the team's fix.

    bash tests/fixtures/week-standin/build.sh <out dir>     clones the repository and writes <out>/standin-itsdangerous

The smoke preregistration (`smoke-prereg.json`, uncounted) has every arm on Claude Code and Codex and QM as shipped
(`qm-plain`, QM's only arm), one shard per harness:

    bash tests/fixtures/week-standin/build.sh tests/fixtures/week-standin/out
    bun scripts/frontier-harbor/week.ts run --prereg tests/fixtures/week-standin/smoke-prereg.json --shard claude \
        --root <dir> --fake-upstream --uncounted keyless-smoke --gstack-bundle <gstack tgz> --gbrain-bundle <gbrain tgz> \
        [--inject-infra-error cc-gbrain/standin-itsdangerous/r1:2]

Run the codex shard beside it with `--port-base 8800`, and the qm shard (no bundles) with `--port-base 8810`. On the
controller, `scripts/frontier-harbor/week-pull.sh --vm <vm> --shard-dir <root>/week-standin-smoke/shards/<shard> --dest
<dir> [--phase look|rest]` copies each shard's backup tarballs off the VM as the tickets finish, and stops once that
phase's `done: phase=...` line is in run.log and every tarball is verified.

