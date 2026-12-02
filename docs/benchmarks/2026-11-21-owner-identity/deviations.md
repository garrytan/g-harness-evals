# Deviations: owner-identity-2026-11

Each item says what differed from [PREREGISTRATION.md](PREREGISTRATION.md), when it was decided, and whether a counted number depends on it. "The custodian" is the one agent thread allowed to open the sealed task bank and run the sealed scripts ([docs/sealed-custody.md](../../sealed-custody.md)); every other thread, this write-up's included, worked only from the public export.

## Commits

- **Counted trials and row P ran at `5a7da22bf282`** (#665's squash on main, 2026-11-28). The bank was opened once, at `9fb774e8f372` (#658's merge, Amendment 1), with opening receipt `63ce11c973a0`. Between the opening and the run commit, main also took these, each checked against the custodian's go file before launch:
  - **#662** (`795e0c93a049`): fixes gbrain's Dockerfile, where one dev-brain build stage (`brain-dev-company-labelled`) read the held-out world. The first canary failed there (`HE-GBRAIN-007`) before any trial. A build-path fix only: no task, grader, pin or world changed.
  - **#665** (`5a7da22bf282`): the runner's preflight counted gbrain's starter tools on the dev brain, which in a set with its own world lists 36 tools, instead of the held-out brain the trials use, which lists the planned 35. The fourth canary stopped there (`HE-GBRAIN-002`) before any trial. Now the preflight reads the cells' own split. No trial ran on the old code.
  - **#659** (and **#651**, which landed just before the opening): change how each adapter stops when it is not process 1. Every trial runs its harness as process 1 in its container, where both do nothing.
  - **#654:** adds another eval's QM rows (rules files at scale), with 13 publication allowlist lines and a receipts-manifest refresh. It touches no owner-identity file.
  - **#661:** adds coverage checks to the shard scripts (`fanout.sh`, `run-shard.sh`).
  - **#657, #660 and #663** landed in the same window and touch no owner-identity file.
- **Export and cleanup ran at `99621cfcff3b`** (#703, 2026-12-02), not at the run commit. The first export tries failed before writing anything:
  - **At `5a7da22bf282`:** export could not pack 34 gbrain files with 106-character names, and it stopped on dangling symbolic links in the raw results.
  - **At `e8aa445b0e0a`** (#696, which fixes both): the encrypted raw results came to 651.2 MiB, over the most one pushed file may hold.
  - **At `99621cfcff3b`:** export succeeded. #703 stores a bundle that large as a file on a private GitHub release instead.

  The counted trials, their grades and row P are unchanged. Only the packing and storage of the raw results differ.
- **gbrain v0.60.783.0** was released at 06:42 UTC on 2026-11-28, before the bank was opened at 07:30 UTC. Under R100 the run stays on the release Amendment 1 pinned, v0.60.782.0 (`11f618fedee1`). The Captain logged it and did not chase it (2026-11-28 07:27 UTC).

## Before the counted run

- **Lost pilot inputs (2026-11-28, about 04:00 UTC).** The pilot result folders (`topup-*`, `pilot1-*`, `pilot2-*`) and the pilot fan-out ledgers were lost when the planning thread's machine was replaced. Only the committed [plan-cost-receipt.json](plan-cost-receipt.json) keeps their names, the sha256 of each trials file and the projection. The pilot trial records cannot be re-audited.
  - Every counted shard passed its launch check on an override signed by the Captain, saying that the committed plan-cost-receipt.json (its inputs by sha256, the pilot spend and the projection) stands in for the lost pilot files and that the shard leases are hard stops. The exact text, which quotes dollar figures, is in spend-internal.md.
  - The override covers only the missing pilot price (`HE-BUDGET-006`). No counted number depends on this: the pilot sets lease sizes, not grades.
- **plan-cost-receipt.json names the frozen prereg.json** (sha256 `4944f89f`), not the amended one (`9573abbd`). The projection carries over unchanged, because Amendment 1 changed no cell, task, repetition or pilot mean.
- **Amendment 1, two wording notes.** Neither changes a cell or a counted number.
  - It says the gbrain sidecar runs `access serves several`. The sidecar runs that only when a cell sets `gbrain.serves` to `several`, and no cell here does, so gbrain's people-label change (internal-task) was not in play.
  - It gives two starter tool counts, 35 and 36, without saying which is which. 35 is what the runner's preflight counts on these cells' setup, and it is the count the run checks. 36 is gbrain-check's own probe on its fixed setup.

## During the counted run

- **Canary tries.** cc-opus was the canary in stage 1, as planned. Tries 1 to 4 stopped before any trial:
  - two at the partial-clone sync and one at the sealed image build (`HE-GBRAIN-007`, fixed by #662), all at `9fb774e8`;
  - one at the runner's preflight (`HE-GBRAIN-002`, fixed by #665), at `795e0c93`.

  Try 5, at `5a7da22bf282`, ran. Each failed try's VM was destroyed after its copy of the sealed bank was deleted, and its lease reservation was counted by hand as $0 settled.
- **Three stage-1 fan-out folders (`-s1d`, `-s1e`, `-s1f`), and one dropped shard.**
  - **`-s1d`:** held the passing canary and the first launch of the other 11 shards (2026-11-28, 21:53 UTC). The controller's machine went to sleep at about 21:57 UTC and stopped them before any of the 11 ran a trial. Both VMs were destroyed.
  - **`-s1e`:** the 11 relaunched at 22:42 UTC with fresh launch checks.
  - **oc-sol:** at 02:51 UTC on 2026-11-29 the fan-out refused to launch oc-sol, because its launch check was 252 minutes old and a counted shard must launch within an hour of its check (internal-task). The fan-out drops a refused shard for good. Under the Captain's ruling (03:20 UTC), oc-sol ran on its own in a fresh folder with a fresh check, inside the same stage cap.
  - From 03:16 UTC a background job refreshed the launch checks of the queued shards every 25 minutes.
  - No counted trial was rerun.
- **The custodian moved custody to a larger machine (2026-11-30, 00:40 to 00:55 UTC).** Stage 2 and the final merge needed about 100 GB, more than the 65 GB machine that ran stage 1. Under the Captain's ruling, the custodian copied the opened bank and the stage-1 results machine to machine, never through a drive or git. On the new machine, all 171,650 files matched their sha256 and the 1,084 symbolic links matched. Then the originals were deleted. Stage 2 and the final merge ran there.
- **Row P's base image** came from `mirror.gcr.io` with the same digest (`93d5032f…`), because Docker Hub rate-limited the pull. The gbrain image matched the shards' commit, world and corpus hashes.
- **Outcomes:** 3,564 of 3,564 planned trials recorded. 3,560 completed, 3 `harness_error` (per the custodian's run notes, all in QM with Opus 5.5, arm B; these count as scored), 1 `model_error` (in oc-sol-b; the one excluded trial) and 0 `infra_error`. So no infrastructure rerun was owed. Row P ran all 228 task tries.
- **The interim look** (stage 1, 21 of 42 tasks) raised neither stop flag: neither the no-headroom flag nor the exam-fault flag.

## Export and publication

- **2,164 dangling symbolic links** under `trials/*/state/` in the raw results stopped the first export. The custodian moved them into a private archive before #696 existed. #696 now skips such links under `trials/**/(state|workspace)/**`. The archive was deleted in cleanup.
- **`export.json`'s `spend_usd` counts the counted trials only.** Row P's model calls are in their own ledger.
- **`export.json`'s per-cell `passes`, `pass_rate` and `ci95` are 0 for every cell, and `per_task` likewise.** Those columns come from the generic pass grade, which owner-identity trials do not use: they are graded by where planted facts land ([docs/owner-identity.md](../../owner-identity.md)). The zeros are not results. A todo item (`todos.d/owner-identity-export-aggregates.md`) asks export.ts to publish this run type's own numbers itself.
- **The custodian's aggregates extract (Captain's Addendum 6, 2026-12-02, after cleanup).** So that the report could show the preregistered per-cell, per-arm, hard-case, session-capture and row P tables, the custodian decrypted only `comparisons.owner-identity.json` from the release asset, checked its sha256 against `export.json`, copied those aggregates unchanged into [custodian-aggregates.json](custodian-aggregates.json), and deleted the plaintext again. It carries no task id or opaque id. It also leaves out the analysis's `comparisons` and `recommendation` objects, which the Captain ruled the bank was not to be reopened for, so the plan's harness-for-imports line and the per-case task counts of each stage stay sealed until release. Under the export's leak scan, 19 strings in it count as raw-summary text (the 17 hard-case labels, `owner-identity-analysis` and `wilson-deff`). All 19 are in the public `docs/owner-identity.md` and `scripts/owner-identity/analyze.ts`, and with those counted as public text the scan has 0 hits. No trial, grade or claim depends on this.
- **The public copy's sealed files (Captain's ruling oi706, 2026-12-02).** The sealed export tool writes the run's total spend into `sealed-results/README.md` and `export.json`, but the public copy does not publish what a run cost. The Captain ruled to drop the total there. The public export cannot: the preregistration ledger pins every file under `sealed-results/` byte-identical, and `docs/receipts-manifest.json`, which verify rebuilds on every pull request, pins `export.json`'s sha256. So the public copy keeps the total in both files, beside the per-cell totals that stay public anyway. The opening receipt names the custody commit that recorded the opening; it also stays byte-identical, as the gen6 manifest keeps its custody commit, and the scrub table now removes that id everywhere else. A todo item (`todos.d/owner-identity-sealed-export-spend.md`) asks the sealed export tool to leave the run total out of its public files.
- **Where the raw receipts are.** The sealed README's last line, written by the export tool, says the raw receipts are sealed on the custody branch. They are on the private release asset instead (see Commits above and [reproduce.md](reproduce.md)); `export.json`'s `sealed_results.storage` says `release`.
- **Two planned outputs wait for the bank's release.** The plan publishes the opened bank as gbrain fixtures in the results pull request, and gives per cell how many agent and press facts on an owner surface were excused by the plain-words rule. The bank stays sealed until `release.ts` runs, and the excused counts are not in the custodian's extract, so both come with the release pull request.
