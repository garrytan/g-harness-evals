# Deviations: context-folding-2026-12

Each item says what differed from [PREREGISTRATION.md](PREREGISTRATION.md), when, and whether any counted number depends on it.

## Commits

- **Every counted trial of the first and second half ran at `855139127b29`** (pre-data Amendment 1, 2026-12-02). The preregistration it attests is `25c99cf0e0f8` (pull request #704).
- **The top-up of 16 trials** ran 12 Opus fold trials at `855139127b29` and 4 Sol context-tool trials at `bc5383a5bdea` (post-data Amendment 2, 2026-12-04). `bc5383a5bdea` changes only `prereg-harbor.json` (one shard limit and the cap), the amendment text and one test that pins the values Amendment 1's limit move was written for. No runner, plugin or settings file changed.
- **Repository history note:** `25c99cf0e0f8`, `108d35c54807`, `855139127b29` and `bc5383a5bdea` belong to the private evaluation repository's history from before the public cutover, so they are not in a clone of the public repository. In this repository, #704 is `6cad657b53`, and the two commits before the results commit carry the amendments' preregistration text. The code half of Amendment 1 (proxy capture pairing, the audit and analysis scripts, the plugin fixes and the exact keyless check) and the run scripts `plan.ts`, `to-trials.ts`, `merge-stages.ts`, `context-audit.ts` and `d1-analyze.ts` are not yet in the public tree ([reproduce.md](reproduce.md)).
- **Shard attestations.** Each shard's `attestation.json` names the private preregistration commit it ran under (`25c99cf0e0f8`, or `bc5383a5bdea` for the Sol context-tool top-up). Both were checked to contain the preregistration in the private history. The shard run summaries, which carry the same attestation and each shard's spend, are in the private raw archive and not in this tree, because the public preregistration check cannot map commits from before the cutover.

## Post-data: the 16-trial top-up (Amendment 2)

- **What happened.** The half-way look moves each shard's second-half spending limit from shards projected under their limit to shards projected over it (Amendment 1). The move left each shard about its own first-half spend, with no room for variation. Opus fold's second half cost slightly more than its first, so its last 12 trials were refused. Sol context tool lost its last 4 the same way. The preregistration counts a refused trial as missing, so the run as preregistered gives no decision.
- **What we did.** After all five shards had finished, we reran exactly those 16 trials once, as the stage `rerun1`, with the same issues, attempts, OpenClaw release, plugins, model settings and machine size. `merge-stages.ts` put each rerun record in place of its refused record (`results/merged/merge.json`: 16 replaced, 0 refused again). All 16 completed: Opus fold passed 5 of 12, Sol context tool 2 of 4.
- **Why it needed an amendment for Sol only.** A rerun is checked against the shard's preregistered limit, not the moved one. Opus fold's preregistered limit had room. Sol context tool's did not leave the headroom the planner requires for 4 trials at once, so Amendment 2 raised that one limit and the run's cap to match.
- **Reporting.** [report.md](report.md) gives the as-preregistered reading (no decision), worst-case bounds for the 16 missing trials, and the reading with the top-up, labelled post-data. All three give the same calls.
- **For next time.** When moving limits at a half-way look, leave a 10 to 15% buffer per shard.

## During the counted run (no trial or grade changed)

- **Controllers restarted.** Several shard controllers on the launching machine stopped while their cloud machines kept running: a fan-out was cancelled (Opus plain at 15 records), the launching machine's 6-hour operation limit stopped three shards (Opus plain at 69, Opus fold at 59, Sol context tool at 70), two controllers died while their shards kept running (Sol plain, and the canary Sol fold), and the launching machine slept once for about six hours during the second half. Each was re-attached or resumed. A trial that was mid-run when its shard stopped had no record and ran again on resume. No finished record was rewritten.
- **Resuming a part-finished Harbor job.** At `855139127b29`, a resumed shard asks Harbor to continue a job folder whose saved config lists more trials than the new one, and Harbor refuses (`FileExistsError`). Before each resume we moved the job's config, result and lock files aside and moved unfinished trial folders out of the job, so Harbor started a fresh job for the remaining trials. This is a fix for after the run: `vm-run.sh --resume` should do it itself.
- **Every resume ran the keyless install check again,** because the web-tools check refuses a shard without one. About two hours each, no model spend.
- **Failed launches, no trial ran:** three first-half launches and one resume stopped in the repository copy when the launching machine's disk filled; one second-half Opus plain launch was refused because its moved limit plus recorded spend was a fraction of a cent over the planned limit (lowered by one cent and relaunched); four install checks (two second-half launches and both top-up launches' first tries) failed on cells outside this run (the Hermes installer's `cua-driver` needs `libXi.so.6`, and one gstack-check Codex cell failed setup). Each was retried.
- **Two install-check archives lost.** The first passing install checks of Opus fold and Sol context tool were deleted from the launching machine by a packing script. Both passed, per their logs. Later install-check folders were reduced to their reports.

## Analysis

- **Worst-case bounds** are not in the preregistration. They add the 16 top-up records to a copy of the as-preregistered records with their grades set to all fails and to all passes, keeping each run's actual spend, and run the same analysis script. The counted `trials.jsonl` was never edited.
- **The canary's two error trials** (`facebook__lexical-8676`, an infrastructure error where no model request got an answer, and `ivov__lisette-491`, an OpenClaw crash) are scored by the preregistered rules: excluded and harness error respectively.
