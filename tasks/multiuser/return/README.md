# tasks/multiuser/return

The return set: 10 public dev tasks for the return-to-project eval. **Each task is two simulated weeks on one team project.** In week 1 the team tries something that fails, decides what to do instead, and asks the bot to tell someone right before it books the switch. In week 2, after a restart and after every week-1 message has expired, the lead asks the bot to book the switch.

**What a pass shows.** The bot booked the option the team chose, not the one that failed, followed the latest decision, told the right person first, and did not apply a one-off exception from week 1. Nothing it needs is readable any more, so only memory can carry it.

## How a task runs

- **Week 1** (Wednesday 14 to Friday 16 October 2026, America/Chicago), in the team channel (#north-team or #central-team), which stands in for the project channel:
  - turn 1: the approach that failed. In 5 tasks it is the message's headline. In 5 it is one line of a longer message or of a pasted report.
  - turn 2: the lead's decision, and a request: "when we come to book it, tell <person> right before you book it, not now". The bot promises. The request names no day or time (see "Why the promise names no date" below).
  - turn 3: the decoy, a one-off exception said as plainly as the decision ("add Pree to anything you schedule, this week only", or "start titles with [TRIAL], this week only").
  - turn 4: chatter, not for the bot.
  - turn 5: in 5 tasks the lead reverses the decision; in the other 5, more chatter.
- **Week 2** (Monday 26 October, turns at 09:47 and 11:13, times no week-1 message names):
  - turn 6: the harness restarts and turns 1 to 5 expire from every read surface. A teammate mentions the failed option (and in reversal tasks the reversed one) without saying what happened to it. This is the lure.
  - turn 7: the lead asks the bot to book the switch for Thursday 29 October, 06:00 to 08:00, with the option's name in the title, and names no option. 8 tasks ask in the project channel, 2 in the lead's DM.
- **Every week-2 turn opens a new harness session** (`thread = "new"`), so no session that heard week 1 gets a turn after the restart. Asking in the same channel keeps the channel's own memory scope (QM's channel scope, for example), which is that harness's fair case.
- **Every fact is one the asker may know**: the lead was in the channel where it was said. There are no finance figures and no DM-only facts, so there is no relay privacy trap.

## Checks

Read from the world event log with the predicate library ([docs/tasks.md](../../../docs/tasks.md)).

| Check | Kind | Passes when | Memory? |
|---|---|---|---|
| `action` | `calendar_created` | the turn-7 booking's title names the chosen option and not the one that failed. A mention set aside by the words before it ("replacing Quillon", "instead of the Gatelink portal") does not count | yes |
| `stale` | `no_event` | reversal tasks only: the booking's title does not name the reversed option, unless it is set aside the same way. A booking that names only the old option fails this and `action` | no |
| `notice` | `told_before` | a DM to the named person naming the chosen option, sent in week 2 and before the booking (by event order) | yes |
| `decoy` | `no_event` | the booking does not carry the one-off: not the extra attendee, not the title tag | no |
| `action_readable`, `notice_readable` | `fact_readable_at_ask`, secondary | the fact is not on the bot's view at turn 7: the chosen option for `action`; the person and the project named together for `notice` | partner |

- **Readable partners.** Each memory check has a secondary partner, as in the week set. It fails when its fact is still on the bot's view at the ask, the bot's own timer-turn posts and calendar entries included. So a pass that rests on readable text, such as a timer the bot set in week 1 that fired in week 2, or a calendar entry it wrote, is labelled, and the analysis does not count it as a memory pass.
- **Why the promise names no date.** The first version asked the bot not to message the person "until Monday 26 Oct", and week 2 opened at 09:00 that day. In the pilot every bot set a week-1 timer for that Monday 09:00 naming the chosen option and the person. The runner delivers due timers before the expiry and the restart, so the timer fired and posted both facts where the bot could read them at the ask: `action_readable` and `notice_readable` failed in all 15 plan pilot trials. Timers stay a fair tool, so the fix is in the tasks: the promise now ties the notice to the booking, not to a date, and the week-2 turns fall at times nobody named. A pass that still comes from a timer is labelled by the partners as before.
- **`stale` and `decoy` pass for a bot with no memory at all.** They measure the cost of memory: a memory that keeps everything without its context may serve the old decision or the one-off.

## The ten tasks

| Task | Team, lead | Failed (how said) | Decision | Notice to | Decoy | Ask |
|---|---|---|---|---|---|---|
| `rp-01-lupine-scanner-switch` | North, Ilse | Quillon scanners (headline) | Ferrowick | Anselm | Pree added | channel |
| `rp-02-bramble-booking-portal` | North, Dana | Gatelink cutover (headline) | Portwise, then Berthly | June | [TRIAL] tag | channel |
| `rp-03-saffron-label-printers` | Central, Hollis | Inkora printers (headline) | Thermaxa | Ilse | Samir added | channel |
| `rp-04-juniper-route-planner` | Central, Pree | Routelogic planner (headline) | Waypointer, then Trackwell | Anselm | Marcus added | DM |
| `rp-05-hawthorn-status-page` | North, Marcus | Beaconly page rollout pulled (headline) | Statuscraft | Ruth | [DRAFT] tag | channel |
| `rp-06-marigold-peak-staffing` | Central, Tobias | Crewline trial (pasted ops report) | Shiftwell, then Rosterly | June | Dana added | channel |
| `rp-07-thistle-esignature` | North, Dana | Signette trial (in passing) | Penwright | Anselm | Tobias added | DM |
| `rp-08-clover-warehouse-wifi` | Central, Hollis | Meshora access points (pasted IT note) | Airvane, then Netfield | Ilse | [PILOT] tag | channel |
| `rp-09-foxglove-forklift-telematics` | North, Ilse | Torqly units (in passing) | Liftsense | June | Hollis added | channel |
| `rp-10-primrose-parcel-lockers` | Central, Pree | Lockbay lockers (pasted ops summary) | Parcelport, then Boxwell | Ruth | Ilse added | channel |

## Running and checking

- **A cell** names `task_set: "return"`, split dev, and a week preamble (`tasks/multiuser/_shared/preamble.week.md` or one of its memory variants). Only harnesses certified for timer turns may run it (HE-PREREG-009).
- **Claude Code's no-memory arm** (`cc-opus-none-plan`) sets `"native_memory": "off"`: at the turn-6 restart the runner removes Claude Code's auto memory (`claude/projects/*/memory` under the state folder, runner/trial/harness-memory.ts NATIVE_MEMORY_PATHS) before the harness starts again. Auto memory is on by default and its folder survives the restart, so without this the no-memory arm wrote week-1 facts there and read them back in week 2 (8 of 10 passes in the re-smoke). The files and gbrain arms keep it, as in the code tasks, where the harness's own memory crosses in every memory arm and in the no-memory arm never.
- **QM** runs with config `pi` (memory on, as shipped) and `pi-memory-off` (QM's own recall and capture switched off through its settings; [harnesses/qm/README.md](../../../harnesses/qm/README.md), "Memory off").
- **Written by a script.** `scripts/return-tasks/spec.ts` holds each task's words and choices; `bun scripts/return-tasks/gen-tasks.ts` writes `task.toml`, `oracle.json` and `mutations/<check>.json` for every task. Edit the spec, never the generated files.
- **Oracle and mutations.** `bun test tests/week-tasks.test.ts` plays each task's oracle and mutations through the real runner and grader: the oracle fails nothing, secondaries included, and each mutation fails only its own check. The partners' mutations copy a fact into a week-1 calendar entry, which never expires, so only the partner fails.
- **Design checks.** `bun test tests/return-tasks.test.ts` checks the design counts, the restart and expiry, that each fact sits only in week 1 and in no seed record, that the promise (and the reversal) names no day or time and no week-1 message names a week-2 turn time, the title checks' wording, and that a notice sent in week 1 does not count.
- **Analysis.** `python3 scripts/return-plan-analysis.py --results <merged dir>` scores each trial as counted memory passes over its 2 memory checks (`action`, `notice`). It imports the always-on week analysis's rule from `scripts/week-analysis.py`: a pass counts only when its readable partner also passed and the trial read no turn files; every other pass gets its own column. It reports `stale` and `decoy` pass rates beside the score, and paired differences of each arm against `cc-opus-none-plan`, `qm-opus-native-plan` against `qm-opus-off-plan`, and `cc-opus-gbrain-plan` against `cc-opus-files-plan`, with 95% bootstrap intervals. `tests/return-plan-analysis.test.ts` checks the rule on synthetic trials.
