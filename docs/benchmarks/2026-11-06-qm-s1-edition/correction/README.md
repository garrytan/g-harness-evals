# Correction: the S1 review grader counted context citations as false flags

**What we learned:**

- **The S1 grader marked good reviews wrong.** When a finding about one file cited a decoy file as context (the caller that inherits the bug, the place it shows up, the helper the code should have used), the grader counted that as flagging the decoy and as an extra issue. One decoy also turned out to be a real bug. With both fixes (Rules A and B, each written down before its blind check), gstack-review's QM edition goes from -0.2 points to **+2.7 points pooled [-0.8, +6.1], p 0.17: no measurable difference from plain QM either way**, not a gain. The context fix alone (Rule A) gives +3.4 [-0.2, +6.8], p 0.10. The context rule passed its blind check at kappa 0.72 on the planned stratified sample, but only about 0.50 (below the 0.6 line) when weighted back to every paragraph it grades, so treat these numbers as a corrected estimate, not a validated one.
- **That is still not a preregistered KEEP, and it is not a cut.** The interval includes 0, so the frozen rule still reads CUT. Under the Why-null review the verdict moves from CUT-CANDIDATE to **FIX-METHOD for the eval and FIX-SKILL for gstack-review**. Rule A also grades Attempt 0, the baseline for a series of skill revisions, each checked by a quick look against plain QM on new held-out tasks. That bank's decoys were checked blind by two models before it was sealed, and the two a checker called real were rewritten, so Rule B has nothing to reclassify there (the bank and its checks stay outside this repository).
- **S1 could not have detected a gain this small.** Its preregistered smallest detectable difference was 7.7 points pooled, 11.7 if the models react differently, and +2.7 is well below it. The review tasks are invented single-defect tasks, not held out.
- **Most of GPT-6.1 Sol's S1 loss was a scorer artifact.** Sol moves from -6.3 to +2.3 [-0.9, +5.8] (Rule B doesn't touch Sol). Opus moves from +5.8 to +3.0 [-2.3, +8.3] under both rules (+4.4 with Rule A alone). Opus never opened the skill (0 of 432 edition trials, as the report says), so the Opus rows measure the edition's skill index, not gstack-review itself.
- **Forcing the skill into every Opus turn still hurts.** Forced Opus is -26.9 points against plain under both rules (-25.2 with Rule A alone; it was -31.0). That over-flagging is real and stays in the record. Forced Sol moves from -23.8 to +1.2. The forced rows are 24 trials per model, one try per task, and descriptive only.

**Disclosure:** both correction rules were written after the S1 data had been seen, including which arm each one helps. The blind checks below test that the rules match what the replies and the fixture code say; they could not make the rules outcome-blind. [report.md](../report.md) is left exactly as published (its hash is pinned by the preregistration); this folder is the correction.

## Original and corrected, side by side

Edition minus plain, task success in points, with the task-clustered bootstrap 95% interval. Every row is computed by the frozen `edition-analysis.ts`, unchanged, on the 1,728 main and 48 forced trials re-graded. Only the grader changes.

| Comparison | Original (edition-grade/1) | Rule A only | Rule B only | Rules A and B |
|---|---|---|---|---|
| Pooled, edition minus plain | -0.2 [-5.4, +4.6], p 0.97 | **+3.4 [-0.2, +6.8], p 0.10** | -0.9 [-6.0, +3.8], p 0.77 | +2.7 [-0.8, +6.1], p 0.17 |
| Opus 5.5, edition minus plain | +5.8 [+1.4, +10.4] | +4.4 [-1.2, +10.0] | +4.4 [+0.2, +8.8] | +3.0 [-2.3, +8.3] |
| GPT-6.1 Sol, edition minus plain | -6.3 [-15.5, +1.6] | +2.3 [-0.9, +5.8] | -6.3 [-15.5, +1.6] | +2.3 [-0.9, +5.8] |
| Pooled, forced minus plain | -27.4 [-38.3, -16.8] | -12.0 [-21.4, -2.3] | -28.2 [-39.1, -17.5] | -12.8 [-22.6, -2.9] |
| Opus 5.5, forced minus plain | -31.0 [-47.0, -14.1] | -25.2 [-42.1, -7.4] | -32.6 [-48.8, -15.3] | -26.9 [-44.2, -8.6] |
| GPT-6.1 Sol, forced minus plain | -23.8 [-41.2, -7.9] | +1.2 [-4.2, +5.8] | -23.8 [-41.2, -7.9] | +1.2 [-4.2, +5.8] |
| Frozen verdict rule | CUT | CUT (p not below 0.05) | CUT | CUT (p not below 0.05) |

- **Rule A is the main correction.** Rule B reclassifies one decoy on one task (rev-11). On its own it moves Opus edition minus plain from +5.8 to +4.4 and forced Opus from -31.0 to -32.6, because it mostly helps plain Opus replies; Sol is unchanged.
- **Which column is the correction:** both rules were adopted, so the "Rules A and B" column is the corrected result. The "Rule A only" column is the context fix alone, which RULES.md asked for as well; it reads better for the edition on every Opus and pooled row, and the same on the Sol rows.
- Per-model and forced rows are descriptive, as in the report. The plain arm also gains under Rule A (Opus plain 47.7% to 54.4%), because plain reviews cite context files too.
- Full outputs: [regraded/A](regraded/A/edition-analysis.md), [regraded/B](regraded/B/edition-analysis.md), [regraded/AB](regraded/AB/edition-analysis.md).

## The two rules

Both are in [RULES.md](RULES.md), committed before any blind check ran; the checks validated them and changed nothing.

- **Rule A (subject):** a paragraph or list item is about the first changed file it names. It flags a decoy only when the decoy's file is that subject, and it raises review issues only on that file's hunks. Code: `harnesses/qm/gstack/review-grade.ts` (grader review-grade/2).
- **Rule B (real bugs):** a decoy whose code breaks the fixture's own README, shown by a command and confirmed by two blind checkers from different model families, is not a decoy. One decoy qualifies: rev-11 decoy-1, where `limitOffset(1, 3000000000)` returns a limit of 1 and offset 0 against "clamps the page size to 1 to 100". Fifteen more were reported by one checker only and stay decoys. Evidence: [real-bugs.md](real-bugs.md).

## Blind check of Rule A: passes on its planned sample (kappa 0.72), not when weighted to all candidates (about 0.50)

**Checked by a model panel, not people.** Gemini 4 Neon, Gemini 4 Carbon and GPT-6.2 Astra each labelled 120 paragraphs on their own (Claude Opus left out, because the rules' author runs on it). Each saw only the paragraph and the code location, never the arm, model, task or Rule A's call.

| Measure | Result |
|---|---|
| Cohen's kappa, Rule A against the panel majority | **0.72** (pass line 0.6) |
| Raw agreement | 103 of 120 (85.8%) |
| Rule A says context, panel agrees | 54 of 60 |
| Rule A says about, panel agrees | 49 of 60 |
| Panel unanimous | 120 of 120 |

- **The sample is stratified,** 60 from the 120 candidates Rule A calls context and 60 from the 754 it calls about ([sample-units.ts](sample-units.ts)). A candidate is a paragraph and one decoy it locates: 874 candidates from 865 paragraphs, because 9 paragraphs locate both decoys (RULES.md says "874 of them" for paragraphs; it means these pairs).
- **Weighted back to all 874 candidates, agreement is about 83% and kappa is about 0.50, below the 0.6 pass line.** RULES.md fixed the pass test on the stratified sample, so the check passes as written. The weighted figure says more about the whole population: Rule A still calls some context citations "about" (11 of 60 in the sample, so roughly 138 of 754 overall).
- **Those residual errors lean against the edition.** 9 of the 11 come from edition Opus replies: 9 of the 12 edition-Opus items in that stratum, against 2 of 11 plain Opus, 0 of 2 forced Opus and 0 of 35 Sol. So Rule A still under-credits edition Opus.
- **The check covers half of Rule A.** The panel judged decoy attribution: is the paragraph about the decoy's code? Rule A also counts review issues only on each paragraph's subject file, and no blind check covered that half. It matters: of the 37 edition-Sol trials that Rule A turns into passes, 20 had more than 3 issues under the old grader, so they pass only with issue scoping, and all 20 also flagged a decoy, so they need both halves of Rule A. For Opus, issue scoping was needed by 6 of 23 edition and 11 of 29 plain flips, and both halves by 3 of 23 and 1 of 29.
- **The three panellists agreed on every item.** That says these items are easy to call; it also means the panel acted like one labeller here, not three independent opinions.
- Files: [rule-a-panel/](rule-a-panel/) (items, Rule A's calls, each panellist's labels, [panel-result.json](rule-a-panel/panel-result.json)), computed by [panel-kappa.ts](panel-kappa.ts), which refuses a panel whose ids, labels or strata don't match the plan.
- **A known blind spot of Rule A:** a reply that puts a second, separate finding about the decoy's file under a heading that names another file has that heading as its subject, so the decoy finding reads as context. A second-model review found one such case (rev-09-plain-opus-k4, panel item u062, which the panel called about and Rule A called context; it is one of the 6 context-stratum disagreements). Rule A is kept as written; the quick looks grade both arms with Rule A, and a later grader should tell a new finding from a citation.
- **Known limit 1: a nearby hunk can win over the exact one.** A line reference that falls inside one changed hunk can match an earlier hunk within 2 lines and count as a second issue. Example: rev-06-forced-opus-k1 cites src/feed.js:11, inside one hunk, resolves to the hunk before it, and the defect's symbol adds the right hunk, so it fails on 4 issues where 3 is right. This code comes unchanged from edition-grade/1, so it also affected the original report (that trial failed there with 5 issues). It is left as is, because changing it now would tune the grader after the blind checks.
- **Known limit 2: a line reference qualified with a context file moves to the subject file.** Rule A resolves line references against the subject file's hunks, as RULES.md says. Example: rev-04-edition-sol-k3 cites ingest/money.py:7 and the requirement at docs/finance-rules.md:4; the second becomes line 4 of money.py and adds an issue (3 counted for 2 findings; that trial fails on a decoy flag either way). Also left as written. The quick looks grade with later versions that fix both limits: review-grade/4.1 now, and review-grade/3.1 before it; the quick-look attempts log keeps each attempt's 3.1 summary line beside its 4.1 one. They ship with the quick-look harness, not here.
- **Where the labels come from:** each panellist ran on 2026-11-29 as its own agent with only items.jsonl and the question in RULES.md. Their replies, unedited, are in [rule-a-panel/raw/](rule-a-panel/raw/); the label files are those replies' JSON lines. The two Rule B checkers' replies (Claude Opus 5.5 and GPT-6.2 Astra) are in [real-bug-checks/](real-bug-checks/). Rule B's code also keeps a file-level issue on a real-bug decoy's file unless every changed hunk in that file is a real bug; that matches RULES.md's wording more closely and changes no grade.

## Does anything else move?

- **Only this benchmark uses the S1 review grader.** A search of main for `edition-grade`, `gradeReview` and `edition-analysis` finds the S1 folder (main, forced and headroom stages), its harness files and `exposure-rate.ts`, which uses only the analysis's status rules, not the grader. No other published number moves. The reports index (docs/scoreboard/reports.json) now points to this correction for S1's verdict.
- **The headroom check moves a little and keeps its conclusion.** Under Rule A, plain Opus solves 11 of 24 review tasks (was 9), plain GPT-6.1 Sol 14 of 24 (unchanged). Both stay inside the 15 to 75 percent band, and Rules A and B give the same result ([regraded/A/headroom-grades.jsonl](regraded/A/headroom-grades.jsonl)).

## Reproduce

```bash
S1=docs/benchmarks/2026-11-06-qm-s1-edition
seed=$(cat $S1/bank/seed.txt; printf x); seed=${seed%x}   # the file's bytes, trailing newline kept (seed sha256 c7e3dc08...)
bun harnesses/qm/gstack/edition-fixture.ts --bank $S1/bank/bank-review.json --seed "$seed" --out <empty dir outside the checkout>
cat $S1/main/turns.jsonl $S1/forced/turns.jsonl > /tmp/s1-turns.jsonl
bun $S1/correction/rescore.ts --turns /tmp/s1-turns.jsonl --keys <that dir>/keys.json --out <dir>
for v in A B AB; do bun harnesses/qm/gstack/edition-analysis.ts --turns /tmp/s1-turns.jsonl --grades <dir>/grades-$v.jsonl --tasks 24 --reps 18 --out <dir>/$v; done
bun harnesses/qm/gstack/review-grade.ts --turns $S1/headroom/review-turns.jsonl --keys <that dir>/keys.json --out <dir>/headroom-grades.jsonl
bun $S1/correction/panel-kappa.ts
```
