# Is the QM review eval measuring the right thing? (audit, 2026-11-29)

**Takeaways**

- **The S1 grader was too strict about decoys, and that is now fixed.** It failed a review for naming a decoy file as context, even when the finding was about another file. The correction (Rule A, review-grade/2) produced S1's corrected numbers; the quick look grades with review-grade/4.1, which keeps Rule A, fixes two line-reference limits and credits a defect described without a line number. You should read S1's numbers from the correction folder, not the original report.
- **S1's Opus edition arm never tested the review skill.** Opus opened gstack-review 0 times in 432 edition trials; Sol opened it in all 432. So that arm measured the skill index, not the skill (only the 24-trial forced arm, which put the skill body in the prompt, gave Opus the skill). The quick look reports how often each model opens the skill, so a revision that gets Opus to open it shows up.
- **On Sol, the skill makes reviews flag more, but that cost almost no passes.** Under the corrected grades (Rules A and B), Sol with the skill raised 780 issues across 432 trials against 584 without it, and 167 of them fell outside the hunks that hold the defect or a decoy (63 without). Only 1 Sol edition trial went over the 3-issue cap (0 plain), and that one (rev-07, try 13) failed on the cap alone; Sol passed 55.3% of edition trials against 53.0% plain (2.3 points, 95% interval -0.9 to 5.8). The original grader's 993 against 600 issues and 49 against 0 over the cap came almost all from the decoy-context bug in row 1: Rule A alone leaves 790 against 588 and 1 against 0.

The rest of this page lists every problem we found with the eval, what we did about it, and what is still open.

## What the eval does

S1 (docs/benchmarks/2026-11-06-qm-s1-edition) gave QM a pull request with one planted defect and two decoys (code that looks wrong but is fine) and asked for a review. A review passes when it flags the defect, flags no decoy, and raises at most 3 issues. Arms: plain QM, QM with the gstack edition installed, and a small forced arm with the skill body in the prompt.

## Problems found

| # | Problem | Evidence | What we did |
|---|---|---|---|
| 1 | Naming a decoy file as context counted as flagging it | 98 grades move from fail to pass under Rule A, none the other way; correction README | Fixed: review-grade/2 Rule A, checked by a model panel, not people (kappa 0.72 on the stratified sample, about 0.50 weighted back to all paragraphs) |
| 2 | Some decoys may be real bugs | 1 decoy both blind checkers called real (rev-11 decoy-1), 15 more disputed; correction real-bugs.md | Fixed for S1 by Rule B (one decoy). The held-out bank below was checked blind by two models before sealing, and both decoys a checker called real were rewritten |
| 3 | Opus never opened the skill | Opus edition: 0 of 432 opens; Sol edition: 432 of 432 | Open. A gstack-review fix (FIX-SKILL). The quick look reports opens per model |
| 4 | The skill makes Sol flag more | Corrected grades (AB): Sol issues 780 edition against 584 plain; issues outside the defect and decoy hunks 167 against 63; over the cap 1 against 0. The original grader gave 993 against 600 and 49 against 0 | Open, low priority: the extra flags cost Sol one pass in 432 (rev-07, try 13, failed on the cap alone). A gstack-review fix could still trim off-target flags |
| 5 | Many misses are near misses | Of Opus plain's 102 misses, 41 name the defect's file or its mechanism but not both; for Sol plain, 20 of 25 | Fixed for the quick look by review-grade/4.1, which credits a defect named by function or symbol with what is wrong and no line number, and fails a decoy named by its expression and called wrong. The blind check of its defect credit on 100 new replies (receipts/review-grade-4-check.json): no false credit in 58, 14 found defects still missed, kappa 0.70 on the stratified sample and about 0.78 weighted; checked by a model panel, not people. The panel judged only the defect, so decoy flags were checked by reading the 3 replies 4.1 newly fails for one. Every attempt is graded again by the new rule, and the attempts log keeps each attempt's 3.1 line beside its new one |
| 6 | S1's tasks are public now | They are in git, so a revision tuned against them could overfit | The quick look runs on a held-out bank of new review tasks (48 since 2026-11-29; the first 16 were the first slice), outside git and outside any drive the revision's author can read; each run records its sha256 |
| 7 | gstack main dropped gstack-review from the QM edition | qm/edition.json at gstack e4a69b0b (2026-11-29) lists gstack-plan only | Attempt 0 (the baseline) uses S1's edition, 6cf00aee. Each later attempt is a gstack commit with the skill regenerated |
| 8 | The forced arm is tiny | 24 trials per model, one try per task and model | Treated as descriptive only. The quick look has no forced arm |
| 9 | QM moved since S1 | The S1 pin is older than QM main; personal scopes, the sandbox create call and the Dockerfile changed | The quick look builds QM at main on launch day and records the commit; the harness handles the three changes (README, Quick look) |

## What the quick look is

- 48 held-out review tasks, Opus 5.5 and GPT-6.2 Sol, plain QM and QM with the edition, 3 tries each: 576 trials (the first attempts used 16 tasks, 192 trials).
- At most $100 paid per run, on Ubicloud VMs through the metering proxy. It publishes no number (R112); it tells the skill's owner whether a revision is worth a counted run.
- Graded with review-grade/4.1. Reported per model and arm: skill opens, success, defect found, decoys flagged, issue counts 0 to 5+, over the cap, contamination and cost.

## What would change this audit

- A counted rerun of S1 at QM main with the corrected grader, which needs its own preregistration.
- A people-labelled check of Rule A, if the panel's unanimity hides a shared model blind spot.
