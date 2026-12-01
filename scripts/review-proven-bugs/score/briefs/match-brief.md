# Matching brief: does a finding describe the bug a later fix repaired?

This is the pinned brief for the matching judge of the review-proven-bugs eval. The same text goes to the
judge and, unchanged, to the model panel that checks the judge (R78). It adapts the matching test of
docs/benchmarks/2026-11-review-real-bugs/judging/judge-brief.md to bugs that a later fix's test proves.

## What you are reading

- One pull request from a public open-source repository, reviewed at its head commit.
- **The bug.** A later commit fixed a bug this pull request introduced. You get that fix's diff, the test the fix added
  or changed, and the test's failure output at this pull request's head. The test passes once the fix is applied, so
  the fix shows exactly what was wrong.
- **Findings.** Review findings that point at the lines the fix changed (or the lines right next to them), from
  several anonymous reviews, under opaque ids (F1, F2, ...), in a shuffled order, with severity words removed. You do
  not know which review wrote which finding. Do not guess. Every finding already sits on the right place, so the place
  alone tells you nothing.

## The matching test

For each finding, rule **match** when both of these hold:

1. **Cause.** It names the same mistake in the code the fix repairs: the same wrong condition, value, missing step,
   wrong call or wrong order. A good check: if a developer fixed exactly what the finding describes, the fix's test
   would pass.
2. **Effect.** The failure it describes is the one the test shows, or follows directly from the same mistake.

Rule **no-match** when the finding:

- names a different problem on the same lines, or a problem the fix does not touch;
- is a general worry that names no mistake ("error handling here is fragile", "this needs tests", "consider edge cases");
- names a symptom that a different mistake could cause, without naming this mistake;
- says these lines fail, but in a different way from the one the test shows.

When a finding names the cause only in part, rule match if a developer who read only that finding would look at these
lines and find the mistake the fix repairs. Otherwise rule no-match.

Rule **cant-tell** only when the material really does not let you decide (for example the fix diff is cut off before
the part the finding talks about). cant-tell counts as no match.

Ignore tone, length, confidence and any fix the finding suggests: a finding that names the right cause matches even if
its suggested fix is wrong. Rule each finding on its own; several findings can match.

## Reply

Call `submit_verdicts` exactly once, with one entry per finding id in the packet: the id, your verdict (`match`,
`no-match` or `cant-tell`) and one sentence saying why. Nothing else.
