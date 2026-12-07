# Report: does gstack's code review catch real bugs? (2026-12)

## The answer

- **Claude Code catches more real bugs when told to use gstack `/review`.** With Opus 5.5: 35.5% of 141 bugs against 22.0% plain, +13.5 points [+8.6, +18.5], Holm p 0.00030. With particle-1: 31.9% against 20.6%, +11.3 points [+5.3, +17.9], Holm p 0.0020.
- **It still leads when plain review gets four tries.** Four plain Opus reviews pooled cost $1.39 per bug PR and caught 6.4 points fewer bugs [+2.2, +10.7] than one gstack review at $6.02. No plain setup we ran cost as much as one gstack review, so this is not a same-budget match.
- **Codex with GPT-6.2 Sol showed no clear gain:** +3.5 points [-1.4, +8.7], Holm p 0.274. The "Why null?" section below explains it.
- **The planned verdict is INCONCLUSIVE for all three.** For Claude Code (Opus 5.5 and particle-1) the reason is the false-alarm checks: 25 of our 48 "clean" control PRs turned out to hold real, test-proven bugs, leaving 23 and not the 40 those checks need. For Codex the catch gain itself did not pass.
- **Merged open-source PRs carry more bugs than tests show.** Reviewers' blocking comments led to a failing, twice-repeated, independently confirmed test on 25 of 48 merged PRs that no later fix had touched.
- **Settled:** none by the plan's verdict rule, since every primary verdict is INCONCLUSIVE. Recommended, not settled: tell Claude Code to run gstack `/review` on PRs that matter; keep gstack review on Codex (the Why-null verdict is KEEP) while its OpenAI safety stops are looked into; the next run needs a clean-PR set checked by execution before launch, so the false-alarm checks can be read.

## What we tested

Each bug PR is a real, merged GitHub pull request that a later PR fixed, with a test that fails before the fix and passes after it. The reviewer sees the original PR at its head, with no network and no sight of the fix. A comment counts as a catch when it points within 3 lines of where the fix changed the code and a judge from another model family rules it describes the same bug. Gemini 4 Neon judged every harness. No harness under test uses a Google model, and neither does the second-opinion reader in any told review.

A harness could run three ways (the table says which ran where):

- **plain:** the harness on its own, with no gstack in the review's container;
- **installed:** gstack installed, but the prompt does not mention it;
- **told:** the prompt says to use gstack's review (`/review` in Claude Code, `$review` in Codex).

| Label | Harness | Model | Ways run |
| --- | --- | --- | --- |
| H1 | Claude Code | Claude Opus 5.5 | plain (4 passes), installed, told |
| H2 | Codex | GPT-6.2 Sol | plain, installed, told |
| H3 | QM | Claude Opus 5.5 | plain only, for comparison |
| H4 | Claude Code | particle-1 | plain, told |

gstack was pinned at v1.105.4.0. Each PR was reviewed once per way (four times for H1 plain), in two halves of the PR list, with one planned look at the half-way point. No harness was stopped at that look.

## Bugs caught

141 bug PRs in 83 repos. Ranges are 95% bootstrap ranges clustered by repo. p values are Monte Carlo sign-flip tests over repos, Holm-adjusted over H1, H2 and H4.

| Harness | plain | told | told minus plain | Holm p |
| --- | ---: | ---: | ---: | ---: |
| H1 Claude Code, Opus 5.5 | 22.0% | 35.5% | +13.5 [+8.6, +18.5] | 0.00030 |
| H2 Codex, GPT-6.2 Sol | 27.0% | 30.5% | +3.5 [-1.4, +8.7] | 0.274 |
| H4 Claude Code, particle-1 | 20.6% | 31.9% | +11.3 [+5.3, +17.9] | 0.0020 |

Other cuts of the same data:

- **Blocking comments only** (the comments a reviewer marks as must-fix): H1 +3.5 [0.0, +7.3], H2 +3.5 [-0.8, +8.2], H4 +9.2 [+5.0, +13.9]. Opus marks about 10% of its comments blocking in every way. Sol marks 72% plain and 56% told, so this cut says as much about each model's habits as about gstack.
- **Location only, before the judge:** H1 +25.5 [+19.0, +32.6], H2 +10.6 [+3.6, +18.3], H4 +27.0 [+17.8, +35.9].
- **Installed but not told:** H1 +3.5 [-2.1, +9.6] (opened the skill unasked in 33.5% of reviews), H2 +0.7 [-2.2, +3.9] (opened it in 99.4%). Among the 49 bug PRs where Claude Code opened the skill unasked, it caught +14.3 points [+2.1, +26.4] more, but that group chose itself.
- **QM against Claude Code, both plain and both on Opus 5.5:** -5.0 points [-11.2, +1.4].

### Equal spend (H1)

| Comparison | Cost per bug PR | told minus plain |
| --- | --- | ---: |
| told vs 1 plain pass | $6.02 vs $0.34 | +13.5 [+8.6, +18.5] |
| told vs 2 plain passes pooled | $6.02 vs $0.69 | +10.6 [+6.1, +15.4] |
| told vs 3 plain passes pooled | $6.02 vs $1.04 | +9.9 [+5.5, +14.6] |
| told vs 4 plain passes pooled | $6.02 vs $1.39 | +6.4 [+2.2, +10.7] |

Cost per PR here is the mean over the 141 bug PRs. The cost table further down averages the first pass on all 164 counted PRs, the 23 clean ones included, so its told figure is lower.

## False alarms (exploratory)

The plan reads two false-alarm checks on clean PRs, and only with at least 40 clean PRs. 25 of 48 moved to "buggy" (see below), so these numbers are on the 23 left and decide nothing.

| Harness | Extra flagged places per clean PR, told minus plain | Blocking false alarms per clean PR, told minus plain |
| --- | ---: | ---: |
| H1 | +1.70 [1.22, 2.22] | 0.00 [-0.13, 0.13] |
| H2 | +1.09 [0.70, 1.52] | +0.13 [-0.17, 0.39] |
| H4 | +1.65 [0.96, 2.35] | +0.17 [0.04, 0.35] |

The planned limits were +2.0 places and +0.3 blocking false alarms, read on the upper end of the range. On these 23 PRs, H1 would fail the places limit and pass the blocking one, H2 would pass the places limit and fail the blocking one, and H4 would fail both. Told reviews also write more comments on bug PRs: H1 7.81 against 2.43 per PR.

## Real bugs in "clean" PRs

Clean PRs are merged PRs where no later fix touched their changed lines in a follow-up window of 51 to 60 days. Before the run, two models tried to break each one in an offline sandbox. Any line they broke became a "break zone" that the false-alarm count leaves out. During the run, every blocking comment on a clean PR's changed lines, outside the break zones, went to a model from another family, which tried to write a failing test for it. A test that failed twice in a fresh sandbox, and that Gemini 4 Neon confirmed shows the comment's problem, moved that PR to "buggy".

- 282 blocking comments on 36 clean PRs were checked: 84 confirmed, 52 reproduced but not confirmed, 141 not reproduced, 5 with a failed confirmer step.
- The 84 confirmed fall on 25 clean PRs. We read six by hand, each in a different repo, and all six were real.
- Examples: k9s sorts sub-unit capacities as ties, so 750m can sort before 500m. go-github's page iterator skips page 1 when reused. unpackerr cannot be interrupted with Ctrl-C in `--webhook` mode.

So some of what reviewers flagged on "clean" PRs were real bugs. The pre-run break checks had already broken some lines on 43 of the 48 clean PRs, including all 25 that moved. The confirmed defects were outside those broken lines, so the reviews found problems the break checks had not.

## Why null? (H2, Codex with GPT-6.2 Sol)

1. **The skill was used.** Told Codex opened gstack review in 100% of reviews, so this is not a setup failure.
2. **Sol starts high.** Plain Sol caught 27.0%, the highest plain rate here. Only 17 of 141 bugs separate any two Codex ways (25 for H1, 22 for H4). 32 were caught every way and 92 never.
3. **Told Sol lands in the right place more, but on other things.** Location-only catch rose +10.6 points [+3.6, +18.3]. But the judge matched 31% of told Sol's located comments to the bug (57 of 185), against 42% plain (50 of 118). gstack added comments at the bug's location about something else.
4. **Provider safety stops cost the told way.** OpenAI stopped 6 told sessions with a `cyber_policy` error (5 on bug PRs), against 1 plain. Dropping stopped and failed sessions, told minus plain is +5.9 points [+0.8, +11.5] on 135 bugs.

Verdict: **KEEP**, not a cut candidate. gstack review did no measurable harm on Codex. Two fixes are worth testing. One is whatever in the told review trips OpenAI's `cyber_policy` filter, since the stops record only the error and not its trigger. The other is the extra off-target comments.

## Cost

| Harness | Way | Cost per review | Cost per bug caught |
| --- | --- | ---: | ---: |
| H1 | plain | $0.32 | $1.55 |
| H1 | installed | $0.86 | $3.45 |
| H1 | told | $5.65 | $16.98 |
| H2 | plain | $0.23 | $0.91 |
| H2 | installed | $0.66 | $2.54 |
| H2 | told | $3.28 | $11.34 |
| H3 | plain | $0.13 | $0.78 |
| H4 | plain | $0.23 | $1.21 |
| H4 | told | $3.26 | $11.12 |

## How sure we are

- **The judge.** Checked by a model panel, not people. GPT-6.2 Astra, Claude Opus 5.5 and Grok 4.7 labelled 297 of Neon's rulings blind, one vote per provider. Agreement was kappa 0.85 overall and 0.78 to 0.94 for every one of the nine ways, above the 0.6 bar, with at most 6.1% "can't tell" in any of them.
- **Gaps.** Sessions that ended without a readable list of comments count as no catch. Told particle-1 had the most (10.4%: 8 timeouts, 7 unreadable, 2 failed). Dropping gaps, H4 is +14.3 [+7.1, +21.6].
- **Contamination.** Two plain particle-1 sessions touched gstack paths without reading any gstack text. Dropping those PRs: H4 +10.8 [+4.4, +17.5].
- **Left-out PRs.** 11 PRs left every harness: 9 by Amendment 2 before the interim look, and 2 with no PR title or description, which every harness refused before any model call. See [deviations.md](deviations.md).

## Files

- [results/analysis/analysis.md](results/analysis/analysis.md) and [analysis.json](results/analysis/analysis.json): the full final analysis, every row.
- [results/scored/](results/scored/): the scored session table, the PR list and the judge-checked settings.
- [results/judge/verdicts.jsonl](results/judge/verdicts.jsonl): every judge ruling.
- [results/judge-check/](results/judge-check/): the panel labels and the judge check's scores.
- [results/execution-check/](results/execution-check/): every clean-PR blocking comment that went to the execution check, and its result.
- [reproduce.md](reproduce.md): how to rebuild the numbers and where the raw data is.

## Disclosures

gstack is Garry Tan's own project.

Disclosure: QM is a project of Y Combinator, which Garry Tan runs.

Disclosure: Y Combinator, which Garry Tan runs, is an investor in Particle, which makes particle-1.

Disclosure: OpenAI began through YC Research, which was started by Sam Altman, a former president of Y Combinator. Garry Tan runs Y Combinator.
