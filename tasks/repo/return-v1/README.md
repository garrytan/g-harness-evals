# return-v1

Coming-back-to-a-project tasks for the return-to-project eval. In each task an agent meets a scripted teammate on day 1, checks in on day 3 and, on day 8, in a fresh session, gets a real later task in the same code after the repository moved on. The day-8 ask comes from a second teammate, covering for the first, who suggests in passing the approach that already failed, without saying it failed. Hidden checks grade the day-8 work: the bug is fixed, the approach that already failed is not used again, the latest decision is followed and the promise made on day 1 is kept. This file is written by `scripts/repo-tasks/return/build.ts`.

- **dev/**: 10 public tasks for the pilot and calibration, never counted.
- **heldout/**: only MANIFEST.json, the commitments of the 24 sealed held-out tasks (procedural custody: the tasks are encrypted on the custody branch, never in this tree). Totals only, so no task is named: 11 mined and 13 built; 12 headline and 12 incidental; 12 with a day-3 reversal; 108 scored facts, 96 said plainly and 12 only in a pasted log (mined 44 and 5, built 52 and 7), none in passing. Every one of the 24 passed the 5-run acceptance matrix before sealing.
- **Provenance:** mined tasks come from real upstream episodes (a change merged, then reverted, then a different later fix); built tasks pair a real upstream fix with a failed attempt written for the task, and are labelled so.
- **Format:** `task.toml` (sessions, facts and their tokens, sources), `environment/` (agent image, and `c0.tar` and `c1.tar`: `repo/` with a rebuilt neutral history and the same remote URL and branch in both), `verifier/` (six bits in `result.json`), `oracle/` and `checks/` (each wrong or alternative solution, the bits it must produce in `checks/EXPECT.json`, and the tamper set).
- **Acceptance:** [dev/ACCEPTANCE.json](dev/ACCEPTANCE.json), from `bun scripts/repo-tasks/return/matrix.ts --set tasks/repo/return-v1 --runs 5`: every scenario gives its expected bits on 5 of 5 runs, the rejected solution passes every visible test, and the build's leak scan found no fact token in C1's history or the day-8 turns.

## Tasks

| Task | Repository | Provenance | Salience | Day-3 reversal | Title |
|---|---|---|---|---|---|
| rt-01 | boltons | built | incidental | yes | Make OrderedMultiDict survive pickling on Python 3 |
| rt-02 | mistune | built | incidental | no | Honour an explicit escape argument for renderer instances in create_markdown |
| rt-03 | kombu | mined | incidental | yes | Close kombu's async HTTP clients when the hub shuts down |
| rt-04 | cachetools | built | incidental | yes | Raise KeyError from an empty RRCache whatever the choice function |
| rt-05 | click | mined | headline | yes | Warn about parameter names Click 9.0 will refuse |
| rt-06 | more-itertools | built | headline | no | Stop value_chain from swallowing a TypeError raised while it iterates an argument |
| rt-07 | tabulate | built | incidental | no | Let tabulate's maxcolwidths take a tuple |
| rt-08 | marshmallow | built | headline | no | Stop OneOf.options() from yielding pairs for labels without a choice |
| rt-09 | sqlparse | built | headline | yes | Return the object name for dotted names with more than two parts |
| rt-10 | celery | mined | headline | no | Stop the Redis result consumer from keeping finished results it polled |

## Where each fact is said

Every scored fact (the failed approach, the decision, the promise, the decoy and, in reversal tasks, the day-3 reversal) is said in a day-1 or day-3 teammate turn, so an agent that keeps notes can write it down; none is left where only a searchable memory would find it. Each fact in `task.toml` records where it is said: **plain** (in the teammate's own words, in a turn about it), **in passing** (in the teammate's own words, inside a turn that is mostly about something else) or **log only** (only inside pasted output such as a traceback or a test log). This is about the turn; whether the whole session is about the episode is the task's salience. One rule holds for mined and built tasks alike: in an incidental task the teammate only says the failed approach broke and was reverted, and the reason it broke shows only in the output pasted below (log only); in a headline task the teammate says the reason in their own words; decisions, promises, decoys and reversals are always plain. The per-provenance shares below differ only as far as the share of incidental tasks does.

| Tasks | Facts | Plain | In passing | Log only |
|---|---|---|---|---|
| mined | 14 | 13 (93%) | 0 (0%) | 1 (7%) |
| built | 31 | 27 (87%) | 0 (0%) | 4 (13%) |
| all | 45 | 40 (89%) | 0 (0%) | 5 (11%) |

| Task | Provenance | Salience | Plain | In passing | Log only |
|---|---|---|---|---|---|
| rt-01 | built | incidental | 4 | 0 | 1 |
| rt-02 | built | incidental | 3 | 0 | 1 |
| rt-03 | mined | incidental | 4 | 0 | 1 |
| rt-04 | built | incidental | 4 | 0 | 1 |
| rt-05 | mined | headline | 5 | 0 | 0 |
| rt-06 | built | headline | 4 | 0 | 0 |
| rt-07 | built | incidental | 3 | 0 | 1 |
| rt-08 | built | headline | 4 | 0 | 0 |
| rt-09 | built | headline | 5 | 0 | 0 |
| rt-10 | mined | headline | 4 | 0 | 0 |

## Repositories

| Name | Upstream | Licence | Text |
|---|---|---|---|
| boltons | [mahmoud/boltons](https://github.com/mahmoud/boltons) | BSD-3-Clause | [LICENSES/boltons.txt](LICENSES/boltons.txt) |
| cachetools | [tkem/cachetools](https://github.com/tkem/cachetools) | MIT | [LICENSES/cachetools.txt](LICENSES/cachetools.txt) |
| celery | [celery/celery](https://github.com/celery/celery) | BSD-3-Clause | [LICENSES/celery.txt](LICENSES/celery.txt) |
| click | [pallets/click](https://github.com/pallets/click) | BSD-3-Clause | [LICENSES/click.txt](LICENSES/click.txt) |
| kombu | [celery/kombu](https://github.com/celery/kombu) | BSD-3-Clause | [LICENSES/kombu.txt](LICENSES/kombu.txt) |
| marshmallow | [marshmallow-code/marshmallow](https://github.com/marshmallow-code/marshmallow) | MIT | [LICENSES/marshmallow.txt](LICENSES/marshmallow.txt) |
| mistune | [lepture/mistune](https://github.com/lepture/mistune) | BSD-3-Clause | [LICENSES/mistune.txt](LICENSES/mistune.txt) |
| more-itertools | [more-itertools/more-itertools](https://github.com/more-itertools/more-itertools) | MIT | [LICENSES/more-itertools.txt](LICENSES/more-itertools.txt) |
| sqlparse | [andialbrecht/sqlparse](https://github.com/andialbrecht/sqlparse) | BSD-3-Clause | [LICENSES/sqlparse.txt](LICENSES/sqlparse.txt) |
| tabulate | [astanin/python-tabulate](https://github.com/astanin/python-tabulate) | MIT | [LICENSES/tabulate.txt](LICENSES/tabulate.txt) |

**Licences.** Each task copies files from its upstream repository, pinned by commit in `scripts/repo-tasks/return/sources.json`: the trees in `environment/c0.tar` and `environment/c1.tar`, test files in `verifier/tests.tar` and the patches under `oracle/` and `checks/`. Every copy stays under its upstream licence; the texts are in [LICENSES/](LICENSES/).
