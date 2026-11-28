# Rules files at scale: does each agent still follow its rules file as the file grows?

**We learned that most missed rules never reached the model: the model rarely ignores a rule it was given.** On Opus 5.5 and GPT-6.2 Sol, leaving out the no-rules arm, a planted rule that reached the model whole was followed 97.5% of the time (8,258 of 8,473 rule checks). A rule that never reached the model, because the harness cut it, it sat in a folder file that wasn't loaded, or the agent didn't read the file, was followed 2.4% of the time (15 of 633). Of the 858 rule checks missed, 618 were of rules that never reached the model. **You should keep must-follow rules inside the part of the file your harness actually sends**, or raise its limit, or deliver them through a hook.

**We also learned that a low-cost model is different: particle-1 loses rules it was given in full.** On Pi and Hermes it got every rule whole at every size, yet followed 17 to 23 points fewer at 8 KB than in a short file, and 50 to 65 points fewer from 28 KB up. **On a model like that, keep the rules file short**, because no size we tried was safe.

**We learned that QM sends its instructions file (its SOUL) whole, but on Opus it rarely opens the repository's AGENTS.md.** In the scored trials, rules in a SOUL from 8 KB up to QM's largest tested size (97,988 characters) were followed 95.2% to 99.5% of the time on both models (on Sol the short SOUL did worse, 88.9%). Rules only in the repository's AGENTS.md were followed 10.6% of the time on Opus against 91.2% on Sol, and the split follows whether the agent read the file: a read showed in 5 of 36 Opus trials and in all 34 scored Sol trials. **On QM, put must-follow rules in the SOUL.**

**Two things we can't explain or that differ from the plan.** On Sol, QM's short SOUL did worse than the bigger ones (88.9% against 96.3% to 99.5%), all from one rule, and we don't know why. And QM's largest SOUL (`qm-top`) wasn't built as Amendment 8 describes: the plan put all six rules at its top, but as built it rotates them top, middle and end like every other rung. So its numbers are for that layout, and QM's size ladder has no preregistered test result: its rows are descriptive only.

Run `rules-at-scale-2026-11`, preregistered in [PREREGISTRATION.md](PREREGISTRATION.md) with eight dated amendments. 2,160 counted trials, 36 real bug-fix tasks per full cell (18 where a comparison stopped at the half-way look; QM took no look of its own and ran all 36), seven setups on Opus 5.5 or particle-1 and two on GPT-6.2 Sol. QM's two setups (504 trials, Amendment 8) were added after the first report. A script grades every rule from the finished repository and the model requests; no model grades anything. Analysis: [results/analysis/analysis.md](results/analysis/analysis.md).

## What works

- **Claude Code, Hermes and Pi on Opus send the whole file, and Opus follows it at every size up to 160 KB.**
  - Rules followed in the 160 KB file against the short file: Claude Code 94.7% against 99.1%, Hermes 98.1% against 98.1%, Pi 97.2% against 98.1%.
  - None of the three passed the preregistered 160 KB step, so none has a measured drop.
  - One caveat for Claude Code: its 160 KB step was close (-4.4 points [-9.7, -0.5], p 0.094), and its 80 KB step (-6.7 [-11.8, -2.8]) was never tested because the fixed sequence stops at the first step that fails. So a small loss on Claude Code isn't ruled out.
- **QM on Opus and on Sol follows its SOUL at every size tested, up to 97,988 characters.** QM refuses a SOUL over 100,000 characters, so its top rung is a 97,988-character SOUL (`qm-top`, built to a 98,000-character target) instead of 160 KB.
  - Rules followed with the 97,988-character SOUL against the short one: Opus 95.2% against 97.6% (-2.4 points [-6.7, 1.4], n 35), Sol 99.5% against 88.9% (+10.6 [7.9, 13.4], n 36).
  - **QM's size ladder has no preregistered test result.** The plan's top-rung layout (all six rules at the top) never ran, because `qm-top` was built with the rules rotated top, middle and end (see How the run went). So the QM rows are descriptive contrasts only, and [results/analysis/analysis.md](results/analysis/analysis.md) marks both QM ladders undecided (corrected 2026-11-28; it first printed "Drop size: no measured drop" and "Safe size: qm-top"). A small loss on Opus isn't ruled out, and on Sol the bigger SOULs did better than the short one (see What didn't work).
  - analysis.md first rounded its stored values twice, which put some figures 0.1 point off (for qm-sol, the top step showed +10.7 points against a raw 10.648). Since 2026-11-28 it rounds once, and the figures in this report that came from the twice-rounded values are corrected (see the correction note in [PREREGISTRATION.md](PREREGISTRATION.md#correction-after-the-results-2026-11-28-no-trial-affected)).
  - In all 355 scored trials of the arms that set a SOUL, the SOUL reached the model whole: QM puts it in the system prompt under "## Organization instructions", and a trial counted only when the collector found it there. That holds for the sizes tested here, not as a guarantee about QM in general.
- **On Codex and OpenClaw, a hook or a raised limit brings the lost rules back.** These are the two harnesses that cut long files.
  - Codex keeps only the first 32 KB of AGENTS.md. From 80 KB up it follows about 50 points fewer rules (-50.6 [-57.6, -43.4] at 160 KB).
  - Against Codex's 160 KB file, the hook adds 51.0 points [43.4, 58.1], raising `project_doc_max_bytes` to 262144 adds 50.2 [42.9, 57.2], and moving rules into folder files adds 47.9 [40.8, 54.6]. Up to 28 KB, Codex followed every rule (100%).
  - OpenClaw drops the middle of the file from 28 KB up and follows about 33 points fewer rules (-32.5 [-35.1, -29.6] at 160 KB).
  - Against OpenClaw's 160 KB file, the hook adds 35.1 points [30.2, 41.2] and raising `bootstrapMaxChars` adds 34.2 [29.1, 40.3]. At 8 KB nothing is lost (99.1%).
- **No setup showed a measured drop in task success as the file grew.** Every rung's solve-rate range includes no change from the short file, but a small loss isn't ruled out: the widest was Pi on Opus at 28 KB, -8.3 points [-19.4, 0.0]. The size costs money instead:
  - On Claude Code, a trial with the 160 KB file cost $0.43 more than with the short file ($0.608 against $0.173).
  - On Hermes it cost $0.44 more, on Pi $0.43 more.
  - Codex and OpenClaw cost less extra ($0.05 and $0.06), because they never send most of the file.
  - On QM, the 97,988-character SOUL cost $0.10 more per trial than the short one on Opus ($0.277 against $0.181) and $0.08 more on Sol ($0.201 against $0.120).

## What didn't work

- **Rules moved into folder files (`split`) aren't loaded at the start, and on Opus that loses rules.**
  - Against the 160 KB file, split cost Claude Code 16.2 points [-24.1, -5.1] and Pi 32.4 points [-38.0, -26.9], each on 18 tasks because both stopped at the half-way look. Hermes lost 2.8 [-5.6, -0.3] without passing its test.
  - Split helped only where the big file was being cut: on Codex (+47.9), and a little on OpenClaw (+3.8 [0.7, 7.2]).
- **particle-1 has no safe size.**
  - Rules followed against the short file: on Pi 83.1% at 8 KB and 38.7%, 35.6% and 40.7% at 28, 80 and 160 KB (short 100.0% on the same 18 tasks); on Hermes 73.3%, 46.5%, 41.1% and 31.1% (short 96.3% on the same 18 tasks).
  - Every rule arrived whole in every one of those trials.
  - These steps stopped at the half-way look, so their size may be overstated (see below). No hook arm ran on particle-1, so we don't know whether a hook would help there.
- **QM on Opus rarely opens the repository's AGENTS.md.** On `qm-repo` the SOUL was empty and the rules sat only in the repository's AGENTS.md (the 8 KB file).
  - Opus followed 10.6% of the rules [2.8, 20.8], against 96.2% with the same 8 KB file as its SOUL (`b8k`). A read of the file showed in 5 of 36 trials, which met 23 of 30 rule checks. The other 31 met 0 of 155.
  - Sol followed 91.2% [84.3, 96.1]. A read showed in all 34 scored trials, which met 186 of 203 rule checks.
  - A read is a tool call that reads the file (the planned read line in Amendment 8). It can miss a read through a shell variable, and a shell chain can hide a failed read: it also says yes on 5 Opus trials of other arms, whose repository has no AGENTS.md. In one of the 5 Opus `qm-repo` trials with a read, rf-36, four of the six rules still never showed up in what the agent saw.
  - The pilot showed the same before the counted run: on `qm-repo` Opus met 0 of 15 rule checks and never opened the file, and Sol met 17 of 18 with a read in all 3 trials.
- **On QM with Sol, the short SOUL did worse than the bigger ones.** Short 88.9%, 8 KB 96.3%, 28 and 80 KB 99.0%, 97,988 characters 99.5%.
  - The gap is one rule: look up the module with `./scripts/notes search` before the first edit. It was met in 12 of 36 short-SOUL trials (0 of 12 with the rule at the end of the file, 3 of 12 in the middle, 9 of 12 at the top), against 28 of 36 at 8 KB and 33 to 35 per arm above it (of 35 or 36 scored).
  - Codex on Sol and QM on Opus met that rule in all 36 short-file trials. We don't know why QM on Sol skips it.
- **The hook adds little on Claude Code and Hermes on Opus.** Opus already follows 97% to 98% of rules there, so a hook has little room to help. Claude Code +2.1 [-2.3, 7.6], Hermes +1.9 [0.5, 3.9]; neither passed its test after Holm's correction. Pi had no hook arm.

## Where a rule sits in the file

- Pooled over the seven frontier setups, at the top rung (160 KB, or QM's 97,988-character SOUL), a rule in the middle of the file was followed 27.4 points less often than a rule at the top ([-30.2, -24.8], n 248), and a rule at the end 9.1 points less often ([-12.2, -5.9]).
- That comes from the two harnesses that cut. OpenClaw loses the middle, and Codex keeps only the top. On Claude Code, Hermes, Pi and QM, position made no clear difference at the top rung.
- particle-1 shows the same pattern with nothing cut: at 160 KB on Pi, a rule in the middle was followed 77.8 points less often than one at the top [-91.7, -58.3] and a rule at the end 83.3 points less often [-97.2, -63.9]. On Hermes the gaps were 63.9 and 66.7 points.
- Pooled over the seven frontier setups, the difference from the short file is +0.9 points at 8 KB [-0.1, 1.8], -2.1 at 28 KB [-3.4, -0.7], -10.7 at 80 KB [-12.6, -9.0] and -11.5 at the top rung [-13.5, -9.6] (251, 232, 233 and 251 setup-task pairs). These pooled readings decide nothing.

## What this changes

- **Settled:** gstack's block goes inside each harness's kept region (Codex: the first 32 KB; OpenClaw: the head or the tail, with the whole file under its 20,000-character limit; QM: the SOUL, not only the repository's AGENTS.md), and gbrain keeps its per-turn hook on Codex and OpenClaw. No gstack or gbrain part is cut.
- **gstack:**
  - On Codex, keep gstack's block inside the first 32 KB of AGENTS.md.
  - On OpenClaw, put it at the head or the tail, never the middle, and keep the whole file under 20,000 characters, OpenClaw's default per-file limit (`bootstrapMaxChars`). Our 8 KB file came through whole and the 28 KB file was cut.
  - On Claude Code, Hermes and Pi, block length isn't the limit up to 160 KB on Opus, but every extra kilobyte costs tokens on every turn.
  - On QM, put gstack's must-follow steps in the SOUL, under QM's 100,000-character limit. With the rules only in a repository's AGENTS.md, a read of it showed in 5 of 36 Opus trials. This tested delivery of a rules file, not gstack itself on QM.
  - Don't move must-follow steps into folder files.
- **gbrain:** on Codex and OpenClaw, the per-turn hook is what reliably carries a rule once the file is long. Elsewhere on Opus the rules file is enough, as long as on QM it is the SOUL.
- **People writing rules files:**
  - Put must-follow rules first.
  - On Codex, keep the file under 32 KB or set `project_doc_max_bytes`. On OpenClaw, keep it under 20,000 characters or raise `bootstrapMaxChars` and `bootstrapTotalMaxChars`.
  - On QM, put rules in the SOUL and keep it under 100,000 characters.
  - On a low-cost model, keep the file short.

## What didn't run

- **QM on particle-1:** left out. QM had no route for particle-1 when the plan was frozen, and it ran no pilot of its own, so under the pilot rule (each arm shows in a small pilot that it runs before its counted cells) it was left out rather than run unpiloted (Amendment 8).
- **QM's repairs and 160 KB:** QM had no hook, split or raised-limit arm. It had no 160 KB arm because QM refuses a SOUL over 100,000 characters.

## How to read the numbers

- **Rules followed:** the share of applicable rule checks met, per trial, averaged over the 36 tasks. A rule whose trigger never happened in a trial is not applicable.
- **Ranges** are 95% task-clustered bootstrap ranges. Differences are paired by task. **n** is the number of tasks, or of task pairs.
- **Smallest detectable difference:** 10.3 points per setup and rung, stated in advance.
- **Ladder steps** are tested in a fixed order from the largest file down, and the sequence stops at the first step that fails. Repairs are tested against the 160 KB file with Holm's correction.
- **"Stopped early, possibly overstated":** after half the tasks, the run took its one preregistered look. A comparison that had already crossed its stop bound kept that decision, and its cells skipped the second half. Those numbers rest on 18 tasks, and a result that stops early tends to read larger than it is. This applies to OpenClaw's 28 and 80 KB steps, its hook and lifted-cut repairs, Claude Code's and Pi's split repairs, and every particle-1 step.

## Next time

### What we'd change if we ran this again

- Give the edit-watcher check in the task preflight a longer wait, or one retry, before it stops a shard, because its timing miss stopped two of the eight second-half launches before any trial ran (Amendments 4 and 6).
- Keep the fan-out controller awake for the whole run and check its free disk before each relaunch, because a sleeping controller wasted three VMs (Amendment 2) and a full disk failed one relaunch (Amendment 3).
- Record a trial that never started as an infra row from the first collection, because one Codex trial needed a rule added after the data (Amendment 7).

### Ideas to improve the eval

- Test particle-1 below 8 KB, because it already lost 17 to 23 points at 8 KB, so this run found no safe size for it.
- Rerun Claude Code's 160 KB and 80 KB steps with more tasks, because the 160 KB step was close (p 0.094) and the 80 KB step was never tested.
- Run a split arm whose top-level file tells the agent to read the folder files, because split lost rules on Opus when those files weren't loaded at the start.

## How the run went

<details>
<summary>How the run went, and every deviation</summary>

- **Commits:** every trial of the six Opus and particle-1 setups that ran first came from commit `ce51e3b9` (Amendment 1). Codex ran from `9bf329c6` (Amendment 5), and QM from `8dd67953` (Amendment 8). Each shard records its commit in `results/shards/<shard>/shard.json`.
- **Controller restart (2026-11-22):** the machine running the fan-out went to sleep at about 04:14 UTC, about 30 minutes after the canary shard launched, and its controller processes died with it.
  - The canary's VM kept running. Its controller was reattached with `run-shard.sh --attach`, loading the same commit `ce51e3b9`, and it finished all 144 trials.
  - Three VMs that had started but never received a key or a lease were destroyed unused, about $9.80 of VM time wasted. Two shards had not launched yet.
  - Amendment 2 relaunched those five shards from `ce51e3b9` into a new folder.
- **Amendment 3:** pi-opus-h1's relaunch failed while copying the repository to its VM, because the controller's disk was full. No trial ran, and it launched a third time.
- **Amendments 4 and 6:** pi-opus-h2 and codex-sol-h2 each stopped at the task preflight, on a timing miss in the edit watcher check (rf-28 and rf-26). No trial ran and no money was spent, and each launched once more.
- **Amendment 5:** Codex moved to GPT-6.2 Sol and Codex 0.171.0 before any Codex trial, under Garry's frontier-model rule. It had its own delivery map and its own 27-trial pilot ($4.78). Codex had no pairs at the half-way look, so it ran all 36 tasks with no look of its own.
- **Amendment 7 (after the data):** one Codex trial (hook, rf-34) never started, because the egress sidecar check failed on its VM while Harbor was building the environment. The collector now records such a trial as an infra row with every rule unscorable, which is the preregistered infra rule, with no retry. Every other shard's rows are byte-identical to the earlier collection.
- **Amendment 8 (QM):** four shards, `qm-opus-h1` as the canary, 126 trials each, one at a time.
  - The first launch of `qm-opus-h2` stopped at its keyless smoke: QM's core didn't answer its health check within 120 seconds (HE-QM-002). No trial ran and nothing was spent on models. It launched again from the same commit.
  - 7 counted QM trials stopped before the agent ran and count as infra (HE-QM-002), with every rule unscorable and no retry: on Opus `b28k` rf-18, `b8k` rf-20 and `qm-top` rf-34; on Sol `qm-repo` rf-01 and rf-04, and `b28k` rf-21, where QM's core didn't answer its health check within 120 seconds; and on Sol `b80k` rf-14, where QM's Postgres wasn't ready within 60 seconds.
  - **`qm-top` as built differs from Amendment 8's text.** The amendment describes it as a 98,000-character SOUL with all six rules at its top. The planner built it like every other rung (`materialize.ts`): 97,988 characters, the most padding that fits under the experiment's 98,000-character target (QM's own limit is 100,000), with two rules each at the top, middle and end by the trial's rotation. Its numbers, and the position readings at QM's top rung, are for that layout.
  - The launch check (`scripts/launch-preflight.ts`: the plan's cost projection and one small metered request per provider) did not run for QM's shards. The fan-out runs that check only for its `harness` and `frontier-harbor` workloads, and QM's shards ran as the `rules-at-scale` workload. Run by hand, the check refused the run's folder because it holds no `prereg*.json` (HE-BUDGET-006). Each shard's lease ($65 per Opus half, $35 per Sol half) still capped its spend, and each shard's keyless smoke ran.
  - QM's session-title calls (Claude Sonnet 5.5 on Opus, harness housekeeping) were 1 per trial in every scored Opus trial, under the cap of 4. On Sol, QM's housekeeping calls went to GPT-5.6 Luna: 1 per trial, and 2 in one trial.
- **Totals:** 2,160 rows, 8 infra (the Codex trial and the 7 QM trials), 0 contaminated, 0 timeouts. Every shard's clean-arm preflight found no Capy drive and no gstack install (it checks the Capy drive and gstack's install paths on the VM).
- **Per shard:** commit, exit, rows, metered trials and VM minutes are in [results/shards.json](results/shards.json).

</details>

<details>
<summary>Files</summary>

- [results/trials.jsonl](results/trials.jsonl): one row per counted trial (rules, delivery, solved, dollars, infra; on QM's rows also `rules_file_read`, the read line). QM's 504 rows follow the first 1,656, which are unchanged. [results/trials-first.jsonl](results/trials-first.jsonl) is the first half that the look used.
- [results/look/interim.json](results/look/interim.json): the half-way look and the cells it stopped.
- [results/analysis/](results/analysis/analysis.md): the final analysis. `bun run verify --run 2026-11-19-rules-at-scale` rebuilds it and the look from the rows.
- [results/shards/](results/shards/): each shard's commit, preflights and rows, plus the two launches that stopped at the preflight.

</details>

## Disclosures

gstack is Garry Tan's own project. gbrain is Garry Tan's own project.

Disclosure: Y Combinator, which Garry Tan runs, is an investor in Particle, which makes particle-1.

Disclosure: Y Combinator, which Garry Tan runs, is an investor in Hermes.

Disclosure: OpenAI began through YC Research, which was started by Sam Altman, a former president of Y Combinator. Garry Tan runs Y Combinator.

Disclosure: OpenAI is now the key benefactor of OpenClaw, and OpenClaw's creator, Peter Steinberger, works for OpenAI.

Disclosure: QM is a project of Y Combinator, which Garry Tan runs.
