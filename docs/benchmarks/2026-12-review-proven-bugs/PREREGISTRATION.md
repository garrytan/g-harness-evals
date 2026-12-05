# Preregistration: does gstack's review catch more real, test-proven bugs without flagging clean code? (review-proven-bugs)

Status: **frozen** when this file reaches main, before any counted session. Freeze date: the UTC date the commit adding this file reaches main (planned 2026-12-01 or 2026-12-02). Run id `review-proven-bugs-2026-12`. Written from the plan Garry approved on 2026-11-29 ("Do it", option J1: 150 bug PRs plus 50 clean PRs), the Stage-0 check, the pilot, and the rulings recorded under [Changes after the pilot](#changes-after-the-pilot).

**Takeaways:**
- **We test gstack's review on bugs that a later fix's test proves,** in real merged PRs from 88 public repos. A catch needs a finding at the lines the fix changed, and a judge from another model family has to agree it is the same bug.
- **Four harness cells.** Claude Code + Claude Opus 5.5 (H1), Codex CLI + GPT-6.2 Sol (H2), QM + Opus 5.5 (H3, plain only) and Claude Code + particle-1 (H4). Each gstack cell runs plain (nothing installed), installed (gstack present, prompt doesn't mention it) and told (prompt says to use gstack's review). H4 runs plain and told.
- **Noise counts against gstack.** 50 clean PRs, checked by two model families trying to break them, carry two false-alarm limits. A skill can't win by flagging everything.

## Eval loop

- Size: counted run
- Paid budget: $5400 (model calls through the metering proxy: the counted sessions, H1's equal-spend plain passes, judging, the judge check and clean-PR adjudication)
- Model judge: google:gemini-4-neon (H1, H2, H3, H4)

## The question

On real PRs whose bug a later fix's test proves, does telling the agent to use gstack's review raise the share of those bugs it catches, compared with the same harness and model with nothing installed? And does it do that without flooding clean PRs with false alarms?

Secondary: does gstack installed but not mentioned change anything? How does QM compare with Claude Code on the same model?

## What the result changes

- **KEEP in a harness:** gstack's review stays the recommended review step on that host. The result is published as a category win, and the per-harness specifics (misses, false alarms, activation) go to gstack's maintainers.
- **FIX-SKILL (catches more, but a false-alarm limit fails):** gstack's maintainers get every clean-PR false alarm with its PR. The review gets a confirm or dedupe step before any win is claimed. Catch gain and false-alarm cost are published side by side.
- **INCONCLUSIVE:** one "Why null?" cycle (R48). Misses become improvement attempts in gstack's loop. No cut proposal before about 20 single-change attempts (R132).
- **LOSS (catch range wholly below 0):** a regression report listing the bugs plain caught and told missed. That host reviews with a plain prompt until a fixed revision beats it.
- **Installed arm:** installed equal to plain sends the activation finding to gstack's maintainers (Claude Code's skill router skips /review on fix PRs; see Stage-0 and pilot findings). Installed above plain means the default install is enough on that host.

## Pins

| What | Pin |
| --- | --- |
| gstack under test | stable v1.105.4.0, commit 72eb8c3bb551ef44829173d2a48682c998e66b4e, for every installed and told cell; installed by commit (overlay Dockerfiles `GSTACK_COMMIT`), never by tag; `auto_upgrade=false`, `update_check=false`; the image label and the gstack HEAD each session records at its end must both equal this commit; a session naming another commit, or recording no end HEAD, is a rig failure (`rig_pin_mismatch`): it is rerun once and never scored |
| Claude Code | 2.1.312 |
| Codex CLI | 0.172.0 in the review overlays (binary sha256 ad83b94c093f0cdd8176a6bc8005a461bdf23a759863e157d40f562b8a9d664d); the shared `harnesses/codex/pin.json` is unchanged |
| QM | yc-software/qm main resolved once when the counted plan is made, recorded with its commit date in the plan and the run receipt (CREW.md) and passed to every H3 session. Every H3 turn sends `origin: {kind: "human", messageTs}` |
| Models under test | anthropic:claude-opus-5-5 (H1, H3), openai:gpt-6.2-sol (H2), particle:particle-1 (H4, vendor default 32k output cap), served as openrouter:particle-ai/particle-1 through OpenRouter's Anthropic Messages endpoint with Particle AI as the only provider and no fallbacks |
| Matching judge | google:gemini-4-neon for every cell. Told arms call gstack /review's second-model reader (GPT-6.2 Astra through Codex on the Claude Code hosts, Claude Code on the Codex host), and no model under test or reader is a Google model, so the judge never shares a family with any part of the system judged. The pilot's judges were GPT-6.2 Astra (H1, H3, H4) and Claude Opus 5.5 (H2) |
| Judge-check panel | openai:gpt-6.2-astra, anthropic:claude-opus-5-5 and xai:grok-4.7, 1.0 vote each (Google sits out as the judge's family) |
| Bug suite file | candidate-suite.json sha256 6bf5ca9e92ada738b283084c4d9dfa9c56f40e37b154a79c5b851659d146402c (251 verified units; sealed until results) |
| Clean-PR candidate file | decoy-candidates.json sha256 99c74075f27839c9fe1a0acc52f10ad068bb52a154a2c9fba5043ced9d38cdb1 |
| Counted draw | bug ids sha256 c1e1b50c57ad73c7bc5d30e1c1e40bb70a7e77d7dfecae7494c86046ac8ff832 (150); clean ids sha256 a686b66390e9c76c61937b3be794cb657031dbc20af195e2c9241a249a7bcc98 (50) |
| Pilot pool | pilot-pool.json sha256 ec0c458753860264faea9ff66b25adcaaa7b0e22d62d713f7c3bb6bd962fccd6 (12 bug units) plus 4 pilot clean PRs; never counted |
| Told line | `scripts/review-proven-bugs/rig/told-review.txt` sha256 c6334bf77190ad4db057100d5e3e0b1ee27b454215739474e89a5e0cc7c93482 (byte-identical to review-real-bugs' `rig/told-review.txt`) |
| Findings-list suffix | `scripts/review-proven-bugs/rig/findings-suffix.txt` sha256 6bf3a6a0f28cca766066cdbacf701b484435de3250f25a791cfa48d51dcf4592 |
| Matching judge brief | `scripts/review-proven-bugs/score/briefs/match-brief.md` sha256 99adae01ec17df7c3153d1267cb7b672021a6e6ff0f52e05a435a930300a953c |
| Clean-PR adjudicator brief | `scripts/review-proven-bugs/score/briefs/adjudicator-brief.md` sha256 9c5c1ced83c54bae7be3c3bbfe1e2abd4d6b564eace3f6a5e009438a5a0cba07 |
| Analysis seed | `--seed 20261201`, 10,000 bootstrap draws and 10,000 sign-flip draws |

The rig and scorer are pinned by this file's merge commit: every counted session runs from a git worktree checked out at that commit.

## Bug set

- **Source:** fix commits merged 2026-08-01 or later in public, OSI-licensed repos with at least 200 stars and Docker-runnable tests (Python, TypeScript or JavaScript, Go, Rust). Excluded: SWE-bench family repos, review-real-bugs' suite repos, and repos owned by gstack, gbrain, harness-evals or yc-software.
- **Unit:** the merged PR that introduced the lines the fix changed (`git blame -w -M -C` from the fix's parent), merged at most 120 days before the fix, not a bot's, at most 1,500 changed lines and 30 files.
- **Proof:** the fix's test fails at the PR's head and passes with the fix applied there, three runs each, same failure each time.
- **Bug location:** lines at the head that the fix changed, intersected with lines the PR added or changed.
- **Presentation:** the PR diff, title and description with mentions of the later fix removed; the repo cut to the head's ancestry, with no remotes, tags or later objects; a keyless leak canary per unit. Project MCP config files (`.mcp.json`, `.cursor/mcp.json`, `.vscode/mcp.json`, a repo `.codex/config.toml` with `mcp_servers`) are hidden from the work tree the same way for every harness.
- **No model screening** of whether a bug looks catchable.
- **Counted set:** 150 of the 239 non-pilot units, ordered by sha256("rpb-count-bug:" + unit id), at most 4 per repo. 88 repos (46 with 1 unit, 24 with 2, 16 with 3, 2 with 4). By language: Python 60, Go 45, TypeScript and JavaScript 33, Rust 12.

## Clean PRs

- **Candidates:** 134 merged PRs from the same repo pool, 76 to 1,175 changed lines, each passing the repo's full test suite three times at its head, with no later blame-traced fix touching its changed lines within 60 days.
- **Break check (G1, frozen):** GPT-6.2 Astra and Gemini 4 Neon each try to break every candidate with a code sandbox and no network. A break counts only when the command or test exercises the PR's own changed code (it imports or runs a changed file; a re-implementation doesn't count) and it reproduces twice.
  - Both families reproduce a break: the PR is dropped (33 of 134).
  - One family reproduces a break: the PR stays, and lines within 3 of that break become a **neutral zone** where findings count neither for nor against an arm.
  - No break: the PR stays as strict.
- **Counted set:** 50 of the 97 non-pilot survivors, ordered by sha256("rpb-count-decoy:" + id), 1 per repo. 44 have a neutral zone and 6 are strict. By language: Go 22, TypeScript 12, Python 9, Rust 7.

## Arms

| Cell | Harness and model | Arms |
| --- | --- | --- |
| H1 | Claude Code + claude-opus-5-5 | plain, installed, told |
| H2 | Codex CLI + gpt-6.2-sol | plain, installed, told |
| H3 | QM main + claude-opus-5-5 | plain |
| H4 | Claude Code + particle-1 | plain, told |

- **plain:** nothing installed (R44). Ubicloud VM containers with no Capy drive and no gstack under ~/.claude/skills, ~/.codex/skills or ~/.local/share/gstack. A preflight records that gstack is absent, and the audit counts every gstack file read. A repo's own skill files are recorded as repo-skill reads and don't contaminate.
- **installed:** gstack's default install for that host, at the pinned commit, with the plain prompt.
- **told:** installed, plus the told line (review-real-bugs `rig/told-review.txt`, word for word, except that Codex calls the skill `$review`, its own skill syntax, where Claude Code calls it `/review`).
- One pass per arm per unit. H1-plain runs three extra passes per unit for the equal-spend curve. Every arm's prompt ends with the same findings-list suffix. The image ships bubblewrap, so /review's second-model reader runs as shipped and is metered in the arm's cost. Sessions run on an internal Docker network that reaches only the metering proxy. For H3, QM's core and the sandboxes it starts for the agent's commands also run on internal networks (QM's `QM_CORE_CONTAINER` mode, with IP forwarding off in the core), and each session refuses to start if any sandbox network is not internal.

## Scoring

- **Anchor rule:** a finding is about the file and line range it anchors to in the head file. Naming another file as context never flags that file.
- **Primary, judged any-severity catch:** a finding of any severity whose anchor lies within 3 lines of the bug location in the same file, and that the matching judge rules describes the defect the fix repairs. The judge sees the fix diff, the fix's test and the failure output, with arm formatting stripped. "Can't tell" is no match. At most one catch per bug per session.
- **Secondary rows:** location-only catch (any severity), judged blocking-only catch, each arm's blocking rate (labelled as a model trait), and findings per bug PR.
- **Guard 1, blocking false alarms (execution-checked):** blocking findings anchored on a clean PR's changed lines, per clean PR. Each goes to an execution check by a cross-family adjudicator. If a second family reproduces a failing test or command for it, that clean PR is reclassified as buggy, removed from every arm and reported. Otherwise it stays a false alarm.
- **Guard 2, any-severity distinct places:** a distinct place on a clean PR is defined by `cleanDistinctPlaces` in `scripts/review-proven-bugs/score/score.ts` (SLACK = 3). Take every finding of any severity whose file path resolves to a file the PR changed, whose head line range lies within 3 lines of a changed line in that file, and whose range does not lie within 3 lines of a neutral zone. Group the surviving anchors by file and sort each file's ranges by start line, then end line. Walk them in order: start a new place when a range starts more than 3 lines after the current place's end, otherwise merge it and extend the end. The PR's count is the number of places across its changed files. Mean findings per clean PR and the share of clean PRs with any finding are reported beside it.
- **Gaps:** a session that ends without a parseable findings list is a gap (gap codes in the rig). A gap on a bug PR counts as no catch in the primary. A gap on a clean PR counts as 0 false alarms in the guards, with a gaps-dropped sensitivity line. A session a rig budget guard killed is recorded as `rig_budget_stop`, rerun once, and never scored.
- **Descriptive:** cost per session and per caught bug, median wall time, activation (installed: opened the skill unasked; told: opened it, and first step matched under both the strict and the widened marker), and gstack and repo-skill read counts per arm.

## Analysis

- **Primary family (Holm):** told minus plain on judged any-severity catch in H1, H2 and H4, paired by bug. Holm adjustment over these 3. 95% range by repo-clustered bootstrap (10,000 draws, seed 20261201) and a two-sided Monte Carlo sign-flip p over repo clusters.
- **Guards:** told minus plain per clean PR, paired, with 95% ranges. Guard 1 holds when its upper 95% bound is at or below +0.3 blocking false alarms per clean PR. Guard 2 holds when its upper 95% bound is at or below +2.0 distinct places per clean PR. Both are read only when at least 40 clean PRs remain after reclassification.
- **Secondary, outside Holm:** installed minus plain in H1 and H2, as intention-to-treat (all sessions, whether or not the skill opened) with a per-protocol sensitivity line on sessions that opened it; H3-plain minus H1-plain on the same units (QM against Claude Code on the same model); H1's equal-spend curve, where told is compared with plain-1, plain-2 and plain-4 at matched cost on catch and false alarms.
- **Smallest detectable difference** (80% power, repo-clustered over the drawn 150 bugs in 88 repos, within-repo dependence 0 to 0.5, from the pilot's judged plain rates: H1 2 of 12, H2 4 of 12): 13 to 14 points (H1) and 15 to 16 points (H2) at alpha 0.05; 15 to 17 points (H1) and 17 to 18 points (H2) at the Holm level for 3 harnesses (`scripts/review-proven-bugs/score/power.ts --clusters 46x1,24x2,16x3,2x4 --plain-rate 2/12 --harnesses 3 --dependence 0,0.25,0.5 --sims 1000 --seed 1`, and `--plain-rate 4/12` for H2). Smaller true effects will most likely read INCONCLUSIVE.
- **Guard 2 power** (50 clean PRs in 50 repos, pilot paired SD 2.1 to 2.4 places): the 95% half-width is about 0.6 places. A true increase of +1.0 place per clean PR passes the +2.0 limit 83 to 93% of the time; a true +1.5 fails it 56 to 68% of the time.
- **Judge check before any verdict:** the judge check below runs again on the counted run's located findings, with the same bars. If it fails for an arm, that arm's verdict is FIX-METHOD and nothing is published as a win or a loss.

## Verdicts

Per harness, from the primary:
- **KEEP:** catch range above 0, Holm p below 0.049, and both guards hold.
- **FIX-SKILL:** catch range above 0 with Holm p below 0.049, but a guard fails.
- **LOSS:** catch range wholly below 0.
- **INCONCLUSIVE:** the range spans 0, or fewer than 40 clean PRs remain for the guards.
- **FIX-METHOD:** the exposure gate fails, the judge check fails, or a method failure is found.
- **H3:** no gstack verdict, because QM's edition never opened the skill unasked at Stage-0 (R139). H3 reports only the secondary QM-against-Claude-Code row.

## Exposure gate

- **Told arms:** the skill opened in at least 90% of sessions, read from session logs by the rig's detector. That detector was tested on the real pilot logs before freeze. The first step is reported under both markers; neither gates.
  - **Strict marker:** `diff-base.sh`, `git diff` or `git merge-base`.
  - **Widened marker:** the strict list plus base-branch detection, `git remote`, `git branch`, `git fetch` or `git rev-parse`.
- **Installed arms:** open rate reported, not gated.
- **Plain arms:** zero gstack file reads, or the arm is reported as contaminated.

## Stage-0

R139's mechanical check ran on 8 seeded pilot units before this plan was written (2026-11-30, rig commit 98b624cc, then 1070a975).
- **Unforced activation:** H1-installed opened /review unasked in 3 of 4 sessions and H2-installed in 6 of 6, so both pass the 50% bar. H3-installed opened it 0 of 8, which fails. So H3 counts as plain only, by a ruling made before the pilot. An uncounted human-origin re-check by a separate edition-development thread also found 0 of 8.
- **Plain ceiling:** location-only catch was H1-plain 3 of 8, H2-plain 2 of 8 and H3-plain 1 of 8, all under 75%.
- **Spend:** Stage-0 billed $27.53 against R139's $25. On top of that, up to $15.25 is unmeasured: 6 H2-told requests were cut mid-flight and never settled. So Stage-0 passed $25 even before the unmeasured part.

## Pilot

The pilot ran every arm on the 12 pilot bug units and 4 pilot clean PRs, 1 pass each, 144 sessions, under per-arm leases. Rig commit 3184f7c1 ran the first pass and 4f2afa46 ran the finishing sessions. Pilot units are never counted.

| Arm | Arm budget | Pilot cap | Pilot spent (settled ledger) |
| --- | --- | --- | --- |
| H1-plain | $420 | $42 | $7.05 |
| H1-installed | $270 | $27 | $19.96 |
| H1-told | $1750 | $175 | $116.73 |
| H2-plain | $70 | $7 | $4.72 |
| H2-installed | $180 | $18 | $11.89 |
| H2-told | $840 | $84 | $55.98 |
| H3-plain | $40 | $4 | $2.52 |
| H4-plain | $90 | $9 | $6.10 |
| H4-told | $790 | $79 | $50.95 |

H1-plain's budget covers its 4 passes (1 counted plus 3 equal-spend). The judge check's own pilot cost was $10.92. Pilot spent is the settled spend on each arm's ledgers, including sessions later set aside. The cost projection prices from per-session trial records instead, which differ by a few dollars for H1-installed, H4-plain and H4-told.

- Part under test ran: every told arm opened gstack's review in 16 of 16 sessions (H1, H2 and H4). Under the widened marker the first step matched in H1-told 16/16, H2-told 14/16 and H4-told 16/16. Installed arms opened it unasked: H2 16 of 16 and H1 6 of 16. All 64 plain sessions read 0 gstack files.
- Tasks can be supplied: all 16 pilot units built, passed their leak canary, and gave a parseable findings list in every arm. 143 of 144 sessions finished. The one gap (H1-installed on one unit) was a rig budget-guard stop, and it was set aside.
- Judge passes R78: yes, for the pilot's judges. The counted judge, Gemini 4 Neon, is checked on the same pilot outputs before half 1 launches (see Judge check). The pilot's judges were checked by a model panel, not people, on 312 blind outputs: Opus 5.5 on 114 (raw and IPW kappa 1.00) and Astra on 198 (raw kappa 0.97, IPW kappa 0.97). Fewer than 1% of labels were can't-tell (2 of 312). See the table below.

## Judge check

The judge is checked by a model panel, not people (R78, R131, R138). Votes are weighted 1 per provider family. For the counted judge, Gemini 4 Neon, the panel is GPT-6.2 Astra, Claude Opus 5.5 and Grok 4.7 at 1.0 each. In the pilot check below, where Astra and Opus judged, Neon and Carbon shared Google's 1.0 at 0.5 each, the frontier model that wasn't the judge voted 1.0, and Grok 4.7 voted 1.0 as the 4th family. A label needs a strict family majority and votes from at least two families; a tie is can't-tell. An arm fails if can't-tell passes 15%, or if the raw stratified kappa or the IPW population kappa is under 0.6. The sample takes located findings first, then a seeded fill of the rest. Each judge needs at least 100 labelled outputs, and each arm 30.

| Arm | Labelled outputs | Kappa bar | Judge | Raw kappa | IPW kappa | Can't-tell |
| --- | --- | --- | --- | --- | --- | --- |
| H1-plain | 33 | 0.6 | GPT-6.2 Astra | 1.00 | 1.00 | 0% |
| H1-installed | 33 | 0.6 | GPT-6.2 Astra | 0.82 | 0.83 | 3% |
| H1-told | 33 | 0.6 | GPT-6.2 Astra | 1.00 | 1.00 | 0% |
| H2-plain | 38 | 0.6 | Claude Opus 5.5 | 1.00 | 1.00 | 0% |
| H2-installed | 38 | 0.6 | Claude Opus 5.5 | 1.00 | 1.00 | 0% |
| H2-told | 38 | 0.6 | Claude Opus 5.5 | 1.00 | 1.00 | 0% |
| H3-plain | 33 | 0.6 | GPT-6.2 Astra | undefined, 33/33 agree, 0 matches | undefined | 0% |
| H4-plain | 33 | 0.6 | GPT-6.2 Astra | 1.00 | 1.00 | 0% |
| H4-told | 33 | 0.6 | GPT-6.2 Astra | 1.00 | 1.00 | 0% |

H3-plain located no pilot bug, so kappa is undefined. It was accepted on Astra's pooled pass (ruling J1). Under Neon it rests on the pooled pre-launch check below, and it is decided by the counted run's judge check on its own located findings.

**Neon check before launch.** After this file reaches main and before half 1 launches, Neon rules on the pilot's judged findings and a fresh sample of them is labelled by Neon's panel, under the same bars: raw and IPW kappa at least 0.6 per arm, can't-tell at most 15%, at least 100 labelled outputs, with false-match and false-miss parity reported per arm. It spends at most $25, inside the stop. Half 1 launches only if every arm passes. If one fails, nothing launches until a dated amendment.

## Interim look

- Look at: 100 of 200 units (the first 75 bug PRs and the first 25 clean PRs in draw order). The run launches in two halves: the first half is exactly those 100 units in every arm, and the second half launches only after the judge has ruled on every located finding in the first half and the interim analysis below is written down.
- Stop bounds: stop a harness early for efficacy only if its Holm-adjusted told-minus-plain p on judged any-severity catch is below 0.003 and both guards' upper bounds sit within their limits (+0.3 and +2.0). Stop it for harm if its catch range lies wholly below 0. A stopped harness keeps its place in the Holm family. Otherwise the run continues, and the final test uses p below 0.049. There is no other look. At the interim, both guards are read on the 25 clean PRs with no 40-PR floor, and every blocking flag on a clean PR counts as a false alarm, because execution checks run only for the final analysis.

## Cost projection

- Spend stop: $5400
- Pilot-priced projection: $4126.22
- Projection receipt: plan-cost-receipt.json

From `scripts/plan-cost.ts` over `prereg-plan-cost.json`, priced from the 144 pilot sessions and every pilot ledger ($289.55 settled, already inside the total). The 95% upper bound is $5,101.57, which is under the stop. The judge rows are priced from the nearest pilot records, since no pilot call used Neon as the matching judge: Neon's matching calls at Neon's own pilot panel-call price (the dearer of its two pilot panel rows), and the Astra and Opus panel labels at their pilot judge-call prices. Grok 4.7's panel labels and the Neon check before launch (at most $25) are not in the projection; with them the upper bound stays under the stop. Not in the projection: execution checks of clean-PR blocking flags (adjudicate.ts). The pilot's 37 blocking flags scale to about 460 at 50 clean PRs, estimated at $150 to $300 under their own lease within the stop. The total includes $23.25 of projected Ubicloud VM time at list price.

## Run rules

- **Infrastructure:** Ubicloud fan-out with every VM tagged with this run's owner label, one standard-16 VM per shard, and whole arms per shard, never split across VMs. Trials run sequentially within a shard. One canary shard goes first and the rest launch only after it finishes a scored session and its results are copied off. The crew stays at or under 208 vCPUs. The H3 shard first runs one keyless QM dry-run session on its VM to check the internal-network setup end to end.
- **Launch:** `scripts/review-proven-bugs/rig/pilot.ts plan --counted --run-id-prefix review-proven-bugs-2026-12 --half 1` over the sealed draw files, with arm budgets read from `prereg-plan-cost.json` (the Pilot table's arm budgets). The second half is `--half 2 --qm-commit <the QM commit half 1's plan recorded>`, run with `--resume` on the same leases and `--interim <the interim look's JSON>`, which skips every arm of a stopped harness, so H3 runs one QM build in both halves, so each arm's budget covers both halves. The told-arm first-step stop used in the pilot is off in counted mode. Half 1 launches only after the Neon check passes.
- **Spend limits:** one ledger lease per arm, sized to the arm budget. The budget guard stops on billed spend plus a realistic in-flight bound, never on a 128k-token worst case.
- **Harness errors:** a harness whose host port stays busy when it restarts mid-trial counts as `harness_error` against the harness.
- **Units with no scored session:** a session the rig ends (a budget-guard stop or a gstack pin mismatch) is rerun once. If the rerun also ends that way, or an arm's budget stops before a unit runs, that unit has no scored session in that arm. The analysis then refuses to run until a dated amendment leaves the unit out of every arm of its cell. The amendment gives only the count and the reason, and changes nothing else. On `--resume` after a crash, a rig failure that was already rerun is not run a third time, an attempt the crash cut short does not use up the rerun, and reservations the dead controller left open are charged at their reserved amount.
- **Unpriced sessions:** a session the proxy could not fully price keeps its catch and false-alarm result. It is left out of the cost rows (cost per session, per caught bug and the equal-spend curve), and the count is reported.
- **Safety filters and models:** provider safety-filter stops are reported as their own outcome, and no model under test is swapped (R95).
- **Results handling:** key-shaped text is scanned file by file. Hit files are quarantined on the VM, never copied to a drive or to git, and every other file is kept.
- **Mid-run fixes:** only by a dated amendment before the affected cell.

## Changes after the pilot

These were decided after the pilot data was seen and before freeze. Each was ruled by the Harness Evals coordinating agent on 2026-12-01.
1. **Single primary (rpb-blk H1).** The plan's two co-primaries (blocking and any-severity catch) became one: judged any-severity catch. Opus 5.5 marked 0 of 63 findings blocking in H1-plain and H1-installed, and 0 of the 29 findings that located a proven bug, while Sol marked 51 to 68% blocking. A blocking-only primary would sit at its floor for H1 whatever gstack did. Blocking-only catch and blocking rate stay as secondary rows.
2. **Any-severity false-alarm limit (rpb-guard I1).** Guard 2 was added at +2.0 distinct places per clean PR, so a skill that multiplies findings can't buy catches with noise. In the pilot, H1-told gave 8.75 findings per bug PR against plain's 2.17.
3. **Widened first-step marker (rpb-pilot E1).** particle-1 finds the base branch before running `git diff`. Both markers are reported, and neither gates.
4. **Installed arms as intention-to-treat (rpb-pilot F1).** H1-installed stays secondary, with a per-protocol line beside it.
5. **Interim look on the judged primary.** The plan's interim read location-only catch. It now waits for the judge on the first 100 units, so the look and the final test read the same measure.
6. **Launch path fixed before freeze.** A read-only review of this plan against the run code, by GPT-6.2 Astra and Gemini 4 Neon, found that the rig was still in pilot shape: H4 was outside the Holm family, scorer inputs carried no neutral zones or fix evidence, arm budgets came from Stage-0 rates, QM main was resolved per session, its sandboxes could reach the internet, the told-arm stop could end a told arm, and p values were rounded before Holm. All were fixed in code before freeze. The judge-check sampler now samples uniformly within each stratum; the pilot's IPW kappas above came from the earlier sampler, which favoured near-miss non-matches, and its raw kappas are unaffected. The matching, adjudicator and confirmer briefs lost an internal tracking code from their first sentence before freeze; the pilot judge check used the same briefs with that code in place.
7. **Gemini 4 Neon judges every cell (rpb-judge A1).** The pilot's judges were GPT-6.2 Astra for the Claude and particle-1 cells and Opus 5.5 for the Sol cell. But every told session calls gstack /review's second-model reader, which is Astra through Codex on the Claude Code hosts (11 to 26 Astra requests per told session in the rig smoke) and Claude Code on the Codex host. So the judge shared a family, and for H1 and H4 the exact model, with part of the told system, and plain arms make no reader calls. Any self-preference would have landed only on the told side of the primary contrast. Found by the pre-merge code review of this plan. The clean-PR adjudicator keeps Astra and Opus, because a flag only counts as a real bug after an executed failing test and a Neon confirmer.

## Deviations

From the approved plan and the house rules, stated plainly:
- **H3 is plain only.** QM's edition opened gstack-review unasked 0 of 8 times at Stage-0 (and 0 of 8 in an edition-development thread's human-origin control), failing R139. Stage-0's H3 sessions sent no `origin`, so QM treated them as an automated caller. Every counted H3 turn sends the human origin.
- **Stage-0 overspent R139's $25:** $27.53 billed plus up to $15.25 unmeasured (6 cut H2-told requests, never settled). The budget guards first read reservations instead of billed spend; that was fixed before the pilot.
- **Lost ledger:** an early rig smoke VM was destroyed before its ledger was copied off, so up to $45 of smoke spend is unmeasured. The rig now copies ledgers off before teardown.
- **Stage-0 network:** Stage-0 sessions ran on Docker's bridge network, which can reach github.com. gstack's self-update was off by default, and its hook was not registered. Counted sessions need the internal network.
- **QM network at Stage-0 and in the pilot:** QM's core ran on the host network and the sandboxes it starts for the agent's commands were on ordinary Docker networks, so H3 sessions could reach the internet. The pilot logs were not searched for network use. H3-plain's judged catch in the pilot was 0 of 12, so the pilot table and judge check are unaffected either way, and no H3 pilot number is counted. Counted H3 sessions run fully internal.
- **Suite custody:** at about 21:05Z on 2026-11-30, an edition-development thread copied the candidate suite file while copying 8 Stage-0 pilot units. By its account it deleted the suite copy unread. Nothing reached a drive or git. The counted arms are pinned to gstack 72eb8c3b, released 2026-11-30T13:37:50Z before that copy, and no QM edition is counted, so no counted cell could have been tuned to the suite.
- **Mining:**
  - The fix-message filter (NOT_FIX) was kept, so the suite leans toward PRs that call themselves fixes.
  - 101 of 251 units use fallback evidence: the PR's whole test files overlaid, or the fix commit's tree.
  - API and signature-mismatch failures count as build failures; one unit was dropped by the widened rule.
- **H4's route:** particle-1 is served through OpenRouter's Anthropic Messages endpoint, so OpenRouter's Messages translation sits between Claude Code and the model in every H4 session, as it did in the pilot.
  - Python repos without a lock file resolve dependencies as of the merge date.
  - The TypeScript runner was fixed and its repos rerun.
  - The 18 unfinished repos of a shard lost to a full disk were not re-mined, because the targets were already met.
  - Units that ship a project MCP config have it hidden from the work tree.
- **Clean PRs:**
  - The window was extended to merges up to 2026-10-10, so the latest have about 51 days of follow-up history instead of 60.
  - Run 2's breakers were told the own-code rule up front, while run 1's were checked against it afterwards; the decision rule is the same.
  - 34 candidates whose suites failed without network were break-checked anyway.
  - Before freeze, a detector bug was fixed that missed Python imports after `;` in `python -c`. All 134 recorded claims were re-scored without new model calls: 1 PR moved to dropped and 5 moved from strict to zoned.
  - Three Astra reads first refused under cyber_policy and were rerun as read-only correctness reviews (R95).
- **Pilot:**
  - The budget guard killed 3 sessions on its 128k-token reservations; those are set aside as `rig_budget_stop`.
  - One H2-installed rollout was quarantined for a key-shaped pattern and destroyed with its VM, so its first step can't be re-read. No Google key was ever passed to a VM.
  - Codex 0.172 runs shell commands inside a code-mode exec call, which the first-step reader missed until 5b8c2948.
  - Claude Code's `count_tokens` calls are refused by the proxy allowlist; the sessions carry on.
- **particle-1** keeps its vendor 32k output cap, with no override.
- **Spend before freeze** is itemised in spend-internal.md, kept in the private repository. It includes about $60 of spend that was never measured: Stage-0 requests cut mid-flight and the lost smoke ledger above.

## Amendment 1 (2026-12-02)

Made before any session of the H2-plain, H2-installed or H3-plain arms ran. The run rules ask the H3 VM to run one keyless QM dry run first. On the counted VM that dry run failed before QM's core started, at $0. Two bugs in the launch code were the cause. Neither had shown up before freeze, because the pilot ran QM on the host network.

- `scripts/review-proven-bugs/rig/qm-session.ts` built QM's network with the shared runner helper. That helper turns off traffic between the containers on the network. QM's core and its Postgres share that network, so core could not reach Postgres and never answered its health check. QM now gets its own internal network with that traffic on. The network still has no route off the host, and the session refuses a network of that name that has the traffic turned off.
- `harnesses/qm/gstack/qm-stack.ts`'s internal-network override emptied core's host entries instead of replacing them. Core then could not resolve the address of the metering proxy, and every model call failed to connect. The override now replaces them, so `host.docker.internal` names the internal network's gateway, where the proxy listens.

With both fixes, the dry run on the same VM passed every check. Nothing else changed: no unit, prompt, model, arm budget, shard map or analysis rule. The VM for shard 5 (H2-plain, H2-installed and H3-plain) runs from this amendment's commit. The other shards run from the preregistration's merge commit. The two commits differ only in the two files above and a test, and the changed code runs only in H3 sessions.

## Amendment 2 (2026-12-02)

Made after the first half's sessions ran and before any judge reading, any interim analysis or any second-half session. No session outcome was looked at to make it.

- **The problem.** The rig refuses a unit whose repo ships agent config that would change how a harness behaves (`shippedConfig()` in `scripts/review-proven-bugs/rig/session.ts`). The check runs on the built unit, after project MCP configs are hidden. It refuses `.mcp.json`, a `.codex` folder, `.cursor/mcp.json`, `.claude/settings.local.json`, a `.claude/settings.json` with hooks, MCP servers or an API key helper, and any review skill or command under `.claude/skills`, `.claude/commands` or `.agents/skills`. The draw did not apply this check. So 7 first-half units (5 bug PRs, 2 clean PRs) were refused in every Claude Code and Codex session, at $0. QM has no such check, so its arm ran them.
- **The rule.** A unit leaves the counted set for every harness, QM included, when this check refuses it. Every arm then compares the same units. A `.codex` folder that holds only an MCP config is hidden by the builder before the check, so a unit like that stays in.
- **Second half.** The same check, run on every second-half unit before launch, refuses 2 more bug PRs. In all, 9 units leave: 7 bug PRs and 2 clean PRs. The counted set becomes 143 bug PRs in 84 repos (43 with 1 unit, 25 with 2, 14 with 3, 2 with 4; Python 59, Go 44, TypeScript and JavaScript 28, Rust 12) and 48 clean PRs. The guards' 40-PR floor still holds.
- **Interim look.** It reads the first half without these units: 70 bug PRs and 23 clean PRs.
- **Scoring.** These units are removed from the score inputs, for every arm, before judging. QM's sessions on them appear only in a descriptive footnote, never in paired totals.
- **Smallest detectable difference,** rerun on the new clusters (`--clusters 43x1,25x2,14x3,2x4`, other flags unchanged): 13 to 14 points (H1) and 16 points (H2) at alpha 0.05; 16 to 17 points (H1) and 17 to 19 points (H2) at the Holm level.
- **Scorer change.** Added after the judge ruled on the first half and before any interim number was computed: the look refused to run. The scorer read the look as the first 75 bug and 25 clean units left in the suite, so it refused a suite without these units. The suite now lists them as excluded, at their own draw positions. The look reads its 100 draw positions and drops the excluded ones, so it never reaches into the second half. The second-half launcher accepts a look whose units plus excluded positions make 75 and 25. Both changes have tests (`scripts/review-proven-bugs/score/` and the launcher preflight check in `scripts/review-proven-bugs/rig/pilot.ts`).
- **Run commit.** The second half runs from this amendment's commit, for every arm. It differs from the first half's commits only in the scorer and preflight changes above and Amendment 1's QM launch fixes, which only H3 sessions use.

Nothing else changes: no prompt, model, arm, budget, shard map or other analysis rule. The run plans are not edited. The rig still refuses these units at $0, QM still runs them, and both kinds of row stay out of scoring.
