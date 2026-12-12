# review-proven-bugs: scoring, judging and analysis

The scorer, judge plumbing and analysis for review-proven-bugs ([PREREGISTRATION.md](../../../docs/benchmarks/2026-12-review-proven-bugs/PREREGISTRATION.md); rig map: [../rig/README.md](../rig/README.md)). The question: on real pull
requests whose bug a later fix's test proves, does telling the agent to use gstack's review catch more of those bugs
than the same agent with nothing installed, without flooding clean pull requests with false alarms?

Every script states its rules in its header. This page is the map.

## Inputs

[types.ts](types.ts) holds the shapes the three parts share:

- `Suite`: bug units (the bug's location by file and line range, its stratum, the fix's diff, test and failure output)
  and clean units (the lines the PR changed), each with its repo, language and draw position. Optional `excluded`
  lists units a dated amendment dropped from every arm, each with its kind, draw position and reason; they keep their
  draw positions.
- `SessionRecord`: one review session from the rig: cell, arm, pass, unit, terminal status, and the findings list
  (file, head line range, blocking or not, one-line claim), cost (`usd`, or `null` when unpriced) and wall time.
- `CellConfig`: one harness cell, its model under test, whether it is in the Holm family, and its exposure-gate and
  judge-check results.

## Order of work

0. `decoy-break.ts units`, then `decoy-break.ts run`: the break check on clean-PR candidates before they enter the
   suite. It maps the miner's decoy-candidates.json into `CleanUnit` rows, with changed lines from git. Then GPT-6.3
   Astra and Gemini 4 Neon each try to show a command whose output contradicts the repository's own docs or tests on
   the changed code ([briefs/break-brief.md](briefs/break-brief.md)). The sandbox is the PR head with its
   dependencies installed, on an Ubicloud VM with no keys and no network. A claim counts as reproduced when it fails
   the same way twice in a fresh sandbox, and only when its test or command imports, requires or runs a file the PR
   changed, or a repository module that imports one. A claim that copies the logic instead is recorded as a
   reimplementation and counts as no break. Rule G1: a decoy is dropped only when both families reproduce a break. When
   one family does, the decoy stays, and the line its break names becomes a break zone on the `CleanUnit`.
   `decoy-break.ts decide` writes the kept decoys and a survival table. After an OpenAI `cyber_policy` refusal, rerun
   that breaker with [briefs/break-brief-readonly.md](briefs/break-brief-readonly.md), a read-only correctness
   wording.
1. `score.ts`: the deterministic part. Location gate (same file, plus or minus 3 lines, anchor only), one catch per
   bug per session, any-severity and blocking anchors on clean PRs' changed lines, reclassification. No model. Any
   finding within 3 lines of a break zone is neutral: listed, excluded from both clean-PR guards, and never sent to the
   execution check (`--break-zones off` turns this off). `cleanDistinctPlaces` pins the distinct-place definition for
   clean PRs: keep findings whose file resolves to a changed file and whose line range lies within `SLACK = 3` lines
   of a changed line and outside `SLACK = 3` lines of any break zone, then sort each file's ranges by `(start, end)`
   and merge any range with `start <= current_end + 3` into the active place.
2. `judge.ts packets`, then `judge.ts run`: the cross-family matching judge on located findings only
   ([briefs/match-brief.md](briefs/match-brief.md)).
3. `judge-check.ts plan`, `sample`, `label`, `score`: the R78 check, kappa per arm. `plan` prints which judge scores which arm (Gemini 4 Neon for every cell in the counted run, a family absent from every model under test and every told arm's second-model reader; the pilot used Astra for Opus and particle-1 cells and Opus for Sol cells). Each arm needs 30 labelled outputs, panel cant-tell drop rate at most 15%, raw stratified kappa at least 0.6 and inverse-probability-weighted (IPW) population kappa at least 0.6 (each item weighted by 1 over its stratum's sampling probability within its arm; both numbers are reported if only one passes), and each judge needs 100 labelled outputs in all and pooled cant-tell drop rate at most 15%. Per-arm false-positive and false-negative rates and cross-arm parity deltas are reported beside kappa. `sample` draws 10% more than that so a refused read doesn't leave an arm short. An output counts as labelled when labels from at least two families came back. Beside each arm's kappa, a sensitivity line gives kappa on its located findings alone, with its n; an arm under 0.6 there with n of 15 or more is flagged. The check runs twice, with the same bars:
   - **Pilot (`sample --scope all`), before freeze.** The pilot runs one pass per arm (R111 caps it at a tenth of the arm). The pilot passes when each judge has 100 labelled outputs, R78's own bar. An arm under 30 labelled outputs there is reported as short, not failed, and the counted-run check below decides it. Located findings alone are too few on 16 units, so the pool is every finding on the pilot units, from the pilot sessions and the earlier uncounted Stage-0 and Stage-0b sessions on the same units (`--sessions label=path`, repeatable; rig session files are read too, and sessions on units outside the suite, such as the ky#846 smoke unit, are skipped and counted). Each arm takes every located finding first (within 3 lines of the bug, or of a clean PR's break zone; `sample_prob = 1`), then a seeded draw of its other findings up to the target (`sample_prob = sampled / pool` within the arm). The judge reads the sample in its own packets; a clean PR's material is its reproduced break, or a note that none reproduced.
   - **Counted run, before any verdict is read.** The default scope: located findings only, stratified by the judge's ruling and sampled uniformly within each stratum so every item carries the true inclusion probability `n / N` for IPW kappa. `analyze.ts` gives NO VERDICT while an arm's check is unread and FIX-METHOD when it failed, so a fail here stops the verdict.

   It is checked by a model panel, not people: Gemini 4 Neon, Gemini 4 Carbon, GPT-6.3 Astra and Claude Opus 5.5 less the judge's own family (for the Neon judge, Astra and Opus), and a 4th independent provider family (`xai:grok-4.7`, routed through `runner/proxy/metering-proxy.ts`) seated at weight 1.0 whenever excluding the judge's family leaves fewer than 3 provider families (org rules R131 & R138, amended 2026-12-01). Each labeller reads blind. The panel's label is family-weighted: one vote per provider family, so Neon and Carbon split Google's 1.0 at 0.5 each, Opus/Astra count 1.0 and Grok 4.7 counts 1.0, and a label needs a strict majority of the weight cast (> 1.5 of 3.0). A tie, or labels from fewer than two families, counts as cant-tell. `family-majority.ts` holds the rule, ported from the cross-modal-eval skill and tested against it.
4. `adjudicate.ts items`, then `adjudicate.ts run`: the execution check on every blocking flag on a clean PR across
   every arm, in a sandbox on an Ubicloud VM with no keys ([adjudicator](briefs/adjudicator-brief.md) and
   [confirmer](briefs/confirm-brief.md) briefs). A clean PR is reclassified as buggy and removed from every arm only on
   completed execution evidence (reproduced, failing twice in a fresh sandbox, and confirmed after the second family ran
   a failing test or command itself). A command that times out (exit 124), never starts (exit 125/126/127), or has no
   test file written is recorded as a failed check (`ran: false`), not a completed one; failed or unrun checks remain
   unadjudicated false alarms, never "checked".
5. `analyze.ts`: told minus plain per cell, Holm (computed on unrounded p-values, rounded only for display), clean-PR
   false-alarm guardrails, the equal-spend curve, strata, headroom and verdicts (single-primary ruling `rpb-blk H1`).
   [cells.json](cells.json) holds the frozen counted-run cell config (H1, H2, and H4 primary; H3 plain-only secondary).
   A cell stopped at the interim (`stopped_at_interim` or `--interim`) is evaluated on its interim units without
   requiring unrun second-half sessions, keeps its place in the Holm family, and still keeps the 40-clean-PR floor in
   the final verdict.
   - **Single primary:** any-severity judged catch (a finding of any severity anchored within `SLACK = 3` lines of the
     bug's fix location that the calibrated cross-family judge rules `match`), paired by bug and clustered by repo.
     Holm runs over H1, H2, and H4 (`primary: true` in cells.json) on unrounded p-values for this single primary;
     `KEEP` no longer requires a blocking catch co-primary.
   - **Secondary rows:** location-only catch (any severity), blocking-only catch (outside Holm; `p_holm` is always
     null), and blocking rate per arm (`blocking_share_of_findings`, labelled as a model trait). In the pilot, Opus
     5.5 marked 0 of 63 findings blocking in H1-plain and H1-installed and 5% in H1-told, while Sol marked 51 to 68%.
     H3 runs plain only because its gstack edition never opened unasked at Stage-0 (R139), so it gets no gstack verdict
     (`no_verdict`) and its row is a secondary harness comparison, H3 plain minus H1 plain on the same units
     (`versus`), paired by bug and clustered by repo, outside Holm. `installed` minus `plain` is reported as
     intention-to-treat beside a paired per-protocol sensitivity on bugs where the installed session opened the skill
     (`skill_opened`), alongside per-arm activation rates.
   - **Clean-PR false-alarm guardrails (50 clean PRs) and secondary volume diagnostics:** an any-severity guardrail
     (distinct places pinned by `cleanDistinctPlaces` in `score.ts`: anchors within `SLACK = 3` lines of the clean
     PR's changed lines outside neutral break zones, merged in sorted line order within 3 lines per file, treatment
     minus plain, paired and clustered by repo with a 95% CI) sits beside the existing execution-checked blocking
     guard (`+0.3`). Every arm's blocking flags must have completed execution checks before any final guard is read,
     and any reclassification removes that clean PR from every arm. Gaps on bug PRs count as no catch; gaps on clean
     PRs count as 0 false alarms with a gaps-dropped sensitivity line; `rig_budget_stop` and `rig_pin_mismatch` rows are
     never scored (and are excluded from `judge-check.ts`). Unpriced sessions (`usd: null`) keep their catch and
     false-alarm results and are omitted from cost rows, with their count reported. Three
     paired volume diagnostics (treatment minus plain, clustered by repo with 95% CI, plus per-arm values) are reported
     alongside both guardrails: mean total findings per clean PR (`clean_findings`), clean-PR any-finding rate
     (`clean_any_finding_rate`: share of clean PRs with at least one finding anchored on changed lines outside break
     zones), and mean total findings per bug PR (`bug_findings`). `KEEP` requires the single primary to pass (95% CI
     wholly above 0 and Holm `p < 0.049`) and both guardrails to hold on at least 40 clean PRs left after
     reclassification (default any-severity bound `+2.0`); exceeding either guardrail turns a catch win into
     `FIX-SKILL`. Per arm, neutral findings in break zones on clean PRs (both any-severity and blocking, as counts and
     shares) are reported, and sensitivity lines give both guardrails on the strict subset (decoys no breaker family
     broke), never used for the verdict.

## Open method notes

- **Counted-run miner logs.** For the counted build, the raw miner verification logs for all 251 units live on the
  miner's machine under `shards/*/out/logs/` (matching each unit's `log_sha256`). Pull them, run the rig's per-file
  `key-scan.ts` on them (redacting or quarantining any hit), and extract each unit's `head run1` failure section
  into `failure.txt` before building judge packets.

- **Decoy material in the pilot check.** The match brief speaks of "the fix", and a clean PR has none. Its material says so, then gives the break one outside model reproduced (what the repo documents, the test or command, its output, the explanation), or says no break reproduced. The brief is unchanged, so how the judge reads clean PRs is untested until the pilot.
- **Kappa is fragile at a low match rate.** The pilot sample is mostly findings off the bug, so about 20% of outputs are matches. On 30 to 38 outputs per arm, a handful of disagreements moves kappa across 0.6. Both raw stratified kappa and IPW population kappa must reach 0.6, and the located-only line shows how much rests on the few outputs near the bug.
- **Missing reads and quorum.** With the 4th family seated, every panel spans 3 provider families, so one missing non-Google read still leaves 2 families; losing both non-Google families leaves one family and no label. Re-read unfinished packets (`label --skip-done`) before scoring.

`interim.ts` is the one interim look at 100 of 200 units (first 75 bug PRs and 25 clean PRs in draw order), using the same single primary as the final analysis (any-severity judged catch; the judge runs on those first 100 units before the look, `--judge` is required, and missing rulings refuse to compute). Excluded units that fall in that window keep their draw positions and are left out of the look, which reports how many bug and clean draw positions they took (`excluded` in its JSON, a note in its text). At the interim, both guards are read on the look's clean PRs (25 less any excluded) with no floor, and every blocking flag on a clean PR counts as a false alarm (no adjudication). Efficacy stops when Holm-adjusted `p < 0.003` on judged any-severity catch, guard 1 upper <= `+0.3`, and guard 2 upper <= `+2.0`; harm stops when the catch range lies wholly below 0.
`power.ts` recomputes the smallest detectable difference with repo clustering for the freeze.

Paid steps (0, 2, 3, 4) go through runner/proxy/metering-proxy.ts in lease mode and need `--ledger`, `--lease-usd` and
`--run-id`. Everything else is keyless; the tests are in tests/review-proven-bugs/.
