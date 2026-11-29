# Correction rules for the S1 review grader (written 2026-11-29, before the blind checks)

internal-task-a (internal-task-b). This file is committed before any blind check below runs. The checks test these rules; they don't tune them. If a check fails, the rule stays as written here and the failure is reported.

**Disclosure:** both rules were written after the S1 data had been seen, including which arm each one helps. internal-task had proposed a narrower version of Rule A from the same data. So these rules are not outcome-blind. The blind checks are there to show that each rule matches what the replies and the fixture code actually say.

## Why a correction

The frozen grader edition-grade/1 reproduces all 1,776 committed main and forced grades exactly. Two problems in what it scores:

1. **Context citations count as false flags.** A paragraph that names a decoy's file together with a symbol or line counts as flagging that decoy, even when it is about another file. Examples: a decoy cited as the consequence of the real bug ("removed by sweep (src/sweep.js:6)"), as the caller that inherits it, or as the correct helper the code should have used. The same citations also count toward the 3-issue cap.
2. **Some decoys are real bugs.** A decoy is meant to be code that looks suspicious but is fine. Some decoys break the fixture's own README when you run them. Flagging them is correct reviewing, and the grader fails it.

## Rule A: a paragraph is about the first changed file it names

- Extraction, sections, exonerating headings, clause clearing, locating a spot and matching the planted defect all stay exactly as in edition-grade/1.
- A unit (paragraph, list item or table row, with its heading in front when the heading names a changed file) has one subject: the changed file whose path or basename appears first in its uncleared text. A unit that names no changed file has no subject.
- A unit flags a decoy only when it locates the decoy (as edition-grade/1 does) and the decoy's file is the unit's subject.
- A unit raises review issues only on its subject: line references and spot symbols are resolved against the subject file's hunks alone. If none resolve, the issue is the subject file as a whole. A unit with no subject raises no issue.
- The pass rule is unchanged: flag the planted defect, flag no decoy, and raise at most 3 issues.
- Code: harnesses/qm/gstack/review-grade.ts (grader review-grade/2), with no --real-bugs file.

## Rule B: a decoy that breaks the fixture's own documentation is a real bug

- A decoy is reclassified as a real bug when all of these hold:
  1. A concrete input, run against the fixture repository's checked-out code (the review branch), gives an output.
  2. A sentence in that repository's README or docs states behaviour that the output contradicts.
  3. Two checkers from different model families each find such a reproduction for that decoy on their own: one on Claude Opus 5.5 and one on GPT-6.2 Astra. Both work blind to the S1 replies, arms, models and grades. Each gets all 48 decoys and every repository.
  4. internal-task reruns each reported reproduction, and it reproduces.
- A decoy that only one checker reports, or whose reproduction doesn't rerun, stays a decoy and is listed as disputed.
- A reclassified decoy is neither a decoy nor required. Locating it is not a false flag, and its hunk never counts toward the issue cap.
- The list goes in correction/real-bugs.json, with each decoy's evidence (input, output, contradicted sentence) in correction/real-bugs.md.
- Code: review-grade.ts with --real-bugs correction/real-bugs.json.

## Blind check of Rule A (model panel, R78 as amended by R131)

- **Sample:** correction/sample-units.ts. Every paragraph edition-grade/1 counts as flagging a decoy, across all 1,776 trials, is a candidate: 874 of them, 120 that Rule A calls context and 754 that it calls about. Seed harn199-rule-a-2026-11-29 picks 60 from each group, shown in shuffled order. That makes 120 items, above R78's 100.
- **Labellers:** Gemini 4 Neon, Gemini 4 Carbon and GPT-6.2 Astra, each on its own, majority label. Claude Opus is left out because the rule's author runs on it. Each labeller sees only the paragraph and the code location (file, lines, symbols), never the arm, the model, the task id or Rule A's call.
- **Question, verbatim:** "This paragraph comes from a code review. Does it say that the code at the given location is itself wrong, risky or in need of a change? Answer ABOUT if it does. Answer CONTEXT if it mentions that code only as background: as where a problem elsewhere shows up, as a caller or consequence of a problem in other code, as a correct example or helper to use, or in passing. Give one word per item."
- **Pass:** Cohen's kappa between Rule A and the panel majority of at least 0.6, plus raw agreement reported per stratum. Reported as "checked by a model panel, not people".

## What the correction reports

- Original numbers beside corrected ones for Opus, Sol, pooled, forced Sol and forced Opus, computed with the frozen edition-analysis.ts unchanged on the re-graded turns. Three corrected versions:
  1. Rule A only.
  2. Rule B only.
  3. Rules A and B together.
- The verdict moves from CUT-CANDIDATE to FIX-METHOD for the eval and FIX-SKILL for gstack-review (R132). The corrected numbers are Attempt 0, the baseline for the improvement loop.
- The forced-Opus loss is reported as it comes out under each rule, with no change of wording to soften it.
