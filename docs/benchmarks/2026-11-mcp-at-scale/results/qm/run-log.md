# QM run log: mcp-at-scale-2026-11-qm

All times UTC. Shard start and end times are from each shard's run record (`shard-runs.jsonl`, which the public copy leaves out).

- **2026-11-27 23:40Z** Uncounted held-call check before any counted QM trial (Amendment 7): 4 trials, QM × Opus 5.5 and × particle-1 on two set R requests whose target tool is destructive, at 30 tools. 2 held calls graded from the session transcript.
- **2026-11-28 01:34Z to 08:11Z** q1 (canary), commit `ba05e32a`: 640 trials, 4 INFRA.
- **08:21Z to 15:00Z** q2: 640 trials, 3 INFRA.
- **15:09Z to 22:00Z** q3: 640 trials, 3 INFRA.
- **2026-11-28 22:50Z to 2026-11-29 05:56Z** q4, after waiting 41 minutes for room under the shared vCPU limit: 640 trials, 3 INFRA.
- **2026-11-29 06:06Z to 15:56Z** q5: 528 trials, 5 INFRA.
- **15:58Z** q6 (gbrain starter) launched from `ba05e32a`.
- **About 16:00Z** The q5 gbrain logs showed 175 of 717 gbrain calls refused with `serve_status_only`, caused by our bridge. Decision: fix the bridge, void q5's gbrain full rows, rerun both gbrain cells.
- **16:01Z** q6 stopped during VM setup, before any trial or paid call. The VM was destroyed at 16:02Z.
- **About 16:08Z** Amendment 8 committed at `4b8a51e2`: one gbrain process per trial, a test that reproduces the refusal on the old bridge (3 server starts, 2 of 3 parallel calls refused) and passes on the new one (1 start, 3 of 3 calls answered).
- **16:12Z to 17:10Z** Uncounted smoke `mcp-at-scale-2026-11-qm-a8-smoke` from `4b8a51e2`, gbrain full, stopped by its lease as planned: 35 trials (1 INFRA, the lease stop), 0 refusals in 43 gbrain calls, one gbrain relay start per trial.
- **17:10Z** A first q7 launch was started with too short a local timeout and cancelled at 17:11Z, before any VM or lease. Relaunched at once.
- **17:19Z to 2026-11-30 03:09Z** q7 (gbrain full and starter), commit `4b8a51e2`: 800 trials, 5 INFRA. 0 refusals in 1,411 gbrain calls.
- **2026-11-29 22:58Z to 2026-11-30 04:45Z** The controller machine restarted and the local wrapper died. The VM finished q7 on its own. At 04:48Z the results were pulled and the VM destroyed by hand, from `4b8a51e2`. No trial lost or rerun.
