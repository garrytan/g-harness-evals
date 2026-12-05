# Deviations

Everything that differs from [PREREGISTRATION.md](PREREGISTRATION.md) as frozen, in the order it happened. Amendments 1 and 2 are in the plan itself. Amendment 1 was written before the sessions it changed. Amendment 2 was written after the first-half sessions ran and before the half-way look was read. Items 4 to 9 came after.

## Where the run code came from

The plan merged at public commit 4d9199525 (pull request #700). That pull request was mirrored from the private working repository, where the counted run happened before this repository became the public home. Each private commit the run used is named here so the code behind every number can be traced:

| Private commit | What it is | Used for |
| --- | --- | --- |
| 92a87554b638 | The plan as merged (same content as public 4d9199525) | Half 1, shards 1 to 4 (every Claude Code and Codex told arm, H1 plain and installed, H4) |
| 6c0035cb29d3 | Amendment 1: QM's core can reach its database and the cost meter on the private network | Half 1, shard 5 (H2 plain, H2 installed, H3 plain) |
| 41f79294c800 | Amendment 2: leave out units whose repos ship their own agent config | Scoring rule only, before any interim number was read |
| 8024bb300a59 | Amendment 2 scorer fix: the interim look skips the left-out units instead of reading past them | Half 2, all five shards; the interim look and the final analysis |

This pull request ports the three amendment commits onto public main as one change. QM ran at yc-software/qm 77f56ef3e8bb in both halves, the commit half 1 recorded.

## 1. Amendment 1 (before the affected sessions)

QM's core could not reach its database and the cost meter on the private network the rig gave it. The fix is in the plan. Nothing else changed.

## 2. Amendment 2 (before the interim look)

Nine units (7 bug PRs, 2 clean PRs) ship their own agent config, which the Claude Code and Codex rigs refuse before any model call. They leave the counted set for every harness, QM included. QM's extra sessions on them are kept out of scoring. The counted set became 143 bug PRs and 48 clean PRs.

## 3. Interim look (as planned)

Read on the first 70 bug PRs and 23 clean PRs in draw order (5 bug and 2 clean positions left out by Amendment 2). Every primary harness continued: H1 +11.4 [+4.5, +19.1], H2 +1.4 [-4.5, +8.1], H4 +12.9 [+4.6, +21.2]. Nothing stopped early. The look is in [results/analysis/interim-half1.md](results/analysis/interim-half1.md). Its rule line still says the guards are read on 25 clean PRs, a fixed sentence from before Amendment 2. They were read on the 23 its own numbers show.

## 4. Two more bug PRs left out (after the data)

Two second-half bug PRs have no PR title and no description. The rig refused them for every harness before any model call, so no harness saw them and no money was spent on them. QM's one session on each ended with a rig error. We left both out of every harness, the same way as Amendment 2, so the analysis could run. Because no harness reviewed them, leaving them out cannot favour any harness. The counted set is **141 bug PRs in 83 repos**.

## 5. 25 of 48 clean PRs held real bugs (planned rule, unplanned size)

The plan sends every blocking comment on a clean PR to an execution check: a model from another family writes a failing test or command in an offline sandbox, the test is re-run twice, and Gemini 4 Neon confirms it shows the comment's problem. A confirmed failure moves that clean PR to "buggy" and takes it out of every harness. This was written down in advance.

282 blocking comments on 36 clean PRs went through the check. 84 were reproduced and confirmed, 52 reproduced but not confirmed, 141 not reproduced, and 5 had a confirmer step fail. The 84 confirmed fall on **25 clean PRs**. We read six confirmed cases by hand, each in a different repo. All six were real defects on the PR's changed lines with a test that fails. Three examples:

- k9s: sorting by a capacity column treats 500m and 750m as equal, because both round up to 1, so the order is wrong.
- go-github: reusing a page iterator starts the second pass on the last page and skips the first.
- unpackerr: in `--webhook` mode, Ctrl-C is caught but nothing reads it, so a slow webhook cannot be interrupted.

That leaves **23 clean PRs**, and the plan reads the two false-alarm checks only with at least 40. So the plan's verdict for every primary harness is INCONCLUSIVE or decided by the catch result alone. The false-alarm numbers on the 23 are reported as exploratory only. The 5 comments whose confirmer step failed have no completed check, so the analysis lists them and they stay in the false-alarm counts. They are on 5 clean PRs: 4 that other confirmed comments had already moved, and 1 that stayed. They cannot bring the count back to 40.

## 6. Sandbox images for the execution check (environment, not a rule)

The execution check's script starts a container with the PR's code and no network. As written, it did not carry the dependency caches and offline settings that the clean-PR break check had used, so Go and Rust tests could not have run. For each of the 36 clean PRs we built an image from the break check's own preparation step, with its caches and offline settings baked in, and ran the frozen script unchanged against those images. A Go suite and a Python suite passed offline in them before the check started. The images were built on one throwaway VM holding no keys, which was destroyed afterwards.

## 7. Two flagged plain sessions (kept, with a sensitivity line)

The audit flags any plain session that touches gstack. Two particle-1 plain sessions were flagged, one in each half:

- One read the rig's own log files while looking for test fixtures. Those logs only say gstack is absent.
- One ran `ls /opt/gstack` while looking for a Python install. The folder does not exist.

Neither saw any gstack text. Both stay counted as the plan says. Dropping those two bug PRs from every harness: H4 +10.8 points [+4.4, +17.5], Holm p 0.0070 (counted: +11.3 [+5.3, +17.9]). H1 and H2 barely move (+13.0 and +3.6). The rig's log folder was readable from inside the Claude Code sandbox. It held nothing about the answers, but future runs should hide it.

## 8. Provider safety stops (reported apart from failures)

OpenAI stopped 8 Codex sessions with a `cyber_policy` error: 6 told, 1 plain and 1 installed, on 6 bug PRs and 1 clean PR (typst, stopped once told and once installed). The plan scores them as gaps (no catch on a bug PR, no false alarm on a clean PR). They are not model failures.

## 9. Key-shaped files removed before results left the VMs

Each VM's key scan moved files with key-shaped strings out of the results before they were copied back. All were destroyed with their VMs: 16 Codex session logs, 2 Claude Code session logs, one repo's `google-services.json` copied into a session's scratch folder, and one repo's sample file with fake keys. The scored tables use the harness output, not those logs, so no score changed. A second scan of everything copied back found nothing.

## Other notes

- The judge check before the verdict passed for every arm (raw kappa 0.78 to 0.94, at most 6.1% "can't tell" per arm). It needed three labelling passes because some Grok 4.7 calls came back unanswered and the worst-case price reservation hit the small re-read budget. The scorer combines all three passes, as the tool is built to.
- Second-half shards waited for room under the shared VM limit and launched over about ten hours. Every shard ran the same commit.
