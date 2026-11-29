# Amendments: gstack-cheap-model-2026-11

The preregistration is [PREREGISTRATION.md](PREREGISTRATION.md), merged at a049830218ccf8daad09b25030acc98ae7581ab4. Each amendment below is dated and was committed before the trials it changes ran.

## Amendment 1 (2026-11-29): one rerun of the particle-1 trials refused for lease before any model request

**Why.** The particle-1 shards ran out of lease before their last trials. Each lease was sized at $19 to $23 from the pilot. That was below particle-1's real cost per shard, about $0.17 a trial over 156 trials. Once a shard's lease was spent, the metering proxy refused the next request with HTTP 402 ("over its budget"), and the trial ended as `model_error` with infra class `lease_refused`.

**What happened, from the trial records.** 193 trials ended `lease_refused`:

| Cell | Arm | lease_refused | Refused before any model request (rerun) | Refused mid-trial (not rerun) |
|---|---|---|---|---|
| p1-hermes-none | none | 43 | 34 | 9 |
| p1-hermes-installed | installed | 24 | 11 | 13 |
| p1-hermes-told | told | 55 | 39 | 16 |
| p1-openclaw-none | none | 40 | 26 | 14 |
| p1-openclaw-installed | installed | 4 | 0 | 4 |
| p1-openclaw-told | told | 24 | 9 | 15 |
| sol-hermes-none | none | 2 | 0 | 2 |
| opus-openclaw-installed | installed | 1 | 0 | 1 |
| **All** | | **193** | **119** | **74** |

The first refusals began at 18:01Z (Sol) and 20:49Z (particle-1) on 2026-11-28.

**The rule (outcome-blind).** A trial is rerun when the proxy refused it for lease before any request reached the model (`usage.requests` is 0 in its record). Every such trial is rerun and no other trial is. A trial that reached the model and then hit the lease is not rerun: it stays an infra stop. No outcome of any trial was consulted to make the list.

**What runs.** The 119 trials in [results/rerun-a1/rerun-list.json](results/rerun-a1/rerun-list.json) run once more through `vm-run.sh --rerun`. Each uses the same cell, task, attempt, harness settings, pins and gstack bundle as its first run, on a fresh VM per shard, launched from this commit. A rerun record keeps its trial's id and carries `frontier.stage` `rerun1` and `frontier.rerun` 1, under the lease `gstack-cheap-model-2026-11:<shard>:rerun1`. Its Harbor jobs are `<cell>__a<n>__rerun1`.

**What changes in this commit.** Only files in this plan folder:
- **prereg-harbor.json:** the five affected particle-1 shard leases rise by $0.30 per listed trial, $35.70 in all. The reserve falls from $57 to $21, so the 18 leases ($1,778.70) plus the reserve still total no more than the $1,800 cap. Each rerun lease is the shard's planned lease less what its first-run trials recorded, rounded down to the cent, as `plan.ts check-shard --rerun` requires. The five rerun leases total $36.36.

| Shard | Listed trials | Lease before | Lease now | First-run spend recorded | Rerun lease |
|---|---|---|---|---|---|
| p1-hermes-none | 34 | $19 | $29.20 | $18.87 | $10.33 |
| p1-hermes-installed | 11 | $23 | $26.30 | $22.86 | $3.43 |
| p1-hermes-told | 39 | $19 | $30.70 | $18.86 | $11.83 |
| p1-openclaw-none | 26 | $19 | $26.80 | $18.86 | $7.93 |
| p1-openclaw-told | 9 | $23 | $25.70 | $22.86 | $2.84 |

- **results/rerun-a1/rerun-list.json:** the 119 trial ids.
- **results/rerun-a1/done/<shard>/trials.jsonl:** byte copies of the five shards' first-run `trials.jsonl`, passed as `--done`. The first-run records themselves are not edited.
- Code, harness pins, configs and the gstack bundle are byte-identical to a049830218ccf8daad09b25030acc98ae7581ab4.

**Limits.** The reruns together are held to a hard cap of $45, inside the $1,800 cap. Expected cost is about $20 (119 trials at about $0.17). A rerun that is refused for lease again, or fails before it reaches the model again, stays an infra stop. There is no second rerun.

**How the report uses it.**
- It shows both views: the first runs with all 193 lease stops counted as infra stops, and the paired analysis with the 119 reruns in place of their first runs (`merge-stages.ts --rerun`).
- It lists the 74 mid-trial lease stops by cell and arm, so readers can see that particle-1's loss is uneven across arms.
- The half-way look (2026-11-29T05:30Z, look window closed at 03:13:33Z) ran before this amendment. Only one lease-refused trial fell inside it (p1-openclaw-installed), and it stopped no cell.
