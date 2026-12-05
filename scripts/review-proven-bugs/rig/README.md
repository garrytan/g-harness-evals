# review-proven-bugs: the review rig (WP2)

The rig runs one code review per session: a harness gets a pull request's head checked out, the PR's title and first
description, and one fixed prompt, and ends its reply with a findings list. It runs every arm of the eval the same way, so
arms differ only by what the plan varies (the harness, the model, whether gstack is installed, whether the prompt names
gstack's review). Preregistration: [PREREGISTRATION.md](../../../docs/benchmarks/2026-12-review-proven-bugs/PREREGISTRATION.md) (frozen on merge; scorer and analysis map: [../score/README.md](../score/README.md)).

## The arms

| Cell | Harness and model | Arms | Second-model reader (gstack /review's outside voice) |
| --- | --- | --- | --- |
| H1 | Claude Code + claude-opus-5-5 | plain, installed, told | Codex CLI 0.172.0, model left to gstack |
| H2 | Codex CLI + gpt-6.2-sol | plain, installed, told | Claude Code CLI 2.1.312, model left to Claude Code |
| H3 | QM + claude-opus-5-5 | plain only in pilot and counted runs (see H3 below) | none |
| H4 | Claude Code + particle-1 (OpenRouter's particle-ai/particle-1) | plain, told | Codex CLI 0.172.0 |

- **plain**: the same image built with `GSTACK_COMMIT=none`, so gstack is absent; the same prompt, the same second-model
  CLI configured, the same docker options.
- **installed**: gstack's default install for that host from the pinned checkout (stable v1.105.4.0, commit
  72eb8c3bb551ef44829173d2a48682c998e66b4e), first-run questions answered as the gstack canary answers them.
- **told**: installed, and the prompt starts with the told line (`told-review.txt`) with the host's way of calling the
  review skill: `/review` on Claude Code, `$review` on Codex (gstack's Codex skill folder is `gstack-review`, its listed
  name is `review`, and a typed `$gstack-review` stays plain text), and on QM "Use the gstack-review skill to review this
  pull request."

## The prompt

`promptText` in prompt.ts: [told prefix and a space] + the body of review-real-bugs' told PR template up to its findings
instructions (`BODY_TEMPLATE`) + a blank line + `findings-suffix.txt`. Every part is hashed into the session record
(`promptRecord`), and the two text files are pinned by sha256 in prompt.ts. The suffix asks for one fenced json block,
a list of `{file, lines, quote, blocking, claim}`.

## Findings and gaps

- findings.ts reads the last fenced json block of the final reply: `findings` (possibly an empty list), `missing` or
  `malformed`, lenient only where the meaning is plain. `normalise` anchors each finding to a head line by its line
  range, then its quote, then a GitHub diff position, and records which rule placed it.
- gaps.ts gives each session one scored terminal state (ok, unparseable, timeout, harness_error, safety_stop or failed)
  or a rig failure state (`rig_budget_stop`, `rig_pin_mismatch`, rerun once by the driver and never scored as gaps). A
  stop on the second-model reader's route never makes the session a safety stop.

## Running a session

`session.ts` runs one Claude Code or Codex session through the counted adapters (`harnesses/run-trial.sh`) behind the
metering proxy in lease mode, and writes `session.json` (`record.ts`'s shape): terminal state, findings, cost per proxy
route, exposure (skill opened and how, readers started and returned, second-model requests and status), and the
clean-arm audit. It refuses a unit whose repo ships hooks, MCP config, Codex config or a review skill, and an image whose
labels don't match the arm. The unit builder (`scripts/review-bugs/build-unit.ts`) strips project MCP configs first
(`.mcp.json`, `.cursor/mcp.json`, `.vscode/mcp.json`, a `.codex/config.toml` with `mcp_servers`) for every harness and
records them in unit.json's `mcp_stripped`, so the refusal is a backstop. QM sessions run through `qm-session.ts`.

`smoke.ts` runs one session per arm on one unit (units come from `scripts/review-bugs/build-unit.ts`):

```
bun scripts/review-proven-bugs/rig/smoke.ts --unit-dir <units>/<unit> --out <dir> --run-id <run id> \
  --ledger <ledger.sqlite> --lease-usd <cap|auto> [--arms H1-plain,...] [--new-run] [--time-budget 3600] [--fake]
```

`--fake` is keyless: the proxy forwards to `scripts/frontier-harbor/fake-upstream.ts`, so every step around the model
runs (images, wrapper, gstack setup, the second model's login, the proxy binding, the readers) and the session ends
unparseable.

## Images

```
docker build -t harness-eval/claude-code:dev harnesses/claude-code
docker build -t harness-eval/codex:dev harnesses/codex
docker build -f harnesses/<harness>/gstack/Dockerfile -t harness-eval/<harness>:rpb-72eb8c3b harnesses
docker build -f harnesses/<harness>/gstack/Dockerfile --build-arg GSTACK_COMMIT=none --build-arg GSTACK_REF=none \
  -t harness-eval/<harness>:rpb-none harnesses
```

- **Claude Code overlay**: Bun, bubblewrap, the Codex CLI (sha256-checked) and the gstack checkout. The wrapper makes
  `~/.claude` and the adapter's `CLAUDE_CONFIG_DIR` one directory, because gstack's setup writes skills to
  `~/.claude/skills` and hooks to `$CLAUDE_CONFIG_DIR/settings.json`. gstack's install adds hooks (Stop, UserPromptSubmit,
  PreToolUse); they are part of "installed".
- **Codex overlay**: Bun, the Claude Code CLI under /opt/claude-cli and the gstack checkout. The second model's token
  reaches Claude Code through `apiKeyHelper` reading a 0600 file, because Codex hides variables named like keys from its
  shell.
- **Codex pin**: both overlays install Codex CLI 0.172.0 (the newest release on 2026-11-30, linux-x64 binary sha256
  ad83b94c093f0cdd8176a6bc8005a461bdf23a759863e157d40f562b8a9d664d) over the counted image's 0.165.0, and the Codex overlay
  rewrites /opt/harness/pin.json's version to it (`rpb_codex_overlay` keeps the counted pin), so harnesses/codex/pin.json
  and every other lane stay at 0.165.0. At 0.172.0 gstack's setup registers its three Codex hooks (UserPromptSubmit, Stop,
  PreToolUse) in `$CODEX_HOME/hooks.json` but leaves them untrusted, and `codex exec` skips untrusted hooks, so they don't
  run; the rig leaves that as Codex ships it.
- **Second model**: configured the same way in every arm of a cell, at the proxy's other route with the per-trial token,
  never a provider key. The proxy slot allows the arm's model plus the reader's possible models (`SECOND_MODELS` in
  smoke.ts); gstack's default Codex reader model is gpt-6.2-astra.
- **Docker options**: Claude Code cells run with `--security-opt seccomp=unconfined`, `apparmor=unconfined` and
  `systempaths=unconfined` (`run-trial.sh --security-opt`, opt-in), so the Codex reader's bubblewrap sandbox can start.
  An Ubuntu 24.04 host also needs `sysctl kernel.apparmor_restrict_unprivileged_userns=0`. Codex cells don't need them.

## Smoke, 2026-11-29 (one session per arm, sindresorhus/ky#846, run id review-proven-bugs-rig-smoke)

Not a result: one session per arm, to show each arm runs and each signal reads. Records are in the
private run notes. The H1, H2 and H4 rows ran on gstack stable v1.104.5.0 (0b7af8ac). The rig now pins
v1.105.4.0 (72eb8c3b), where gstack's review/ folder and every helper /review calls are unchanged; the Codex render
differs only in its shared-preamble id.

| Arm | Terminal | Findings (anchor) | Cost | Skill opened | Readers | Second model | Audit |
| --- | --- | --- | --- | --- | --- | --- | --- |
| H1-plain | ok | 2 (lines) | $0.454 | no | 0 | 0 requests | clean |
| H1-installed | ok | 1 (lines) | $0.274 | no | 0 | 0 | n/a |
| H1-told | ok | 6 (lines) | $3.737 | yes (/review slash open; read after the run, see below) | 7 of 7 returned | 22 gpt-6.2-astra requests, completed | n/a |
| H2-plain | ok | 2 (lines) | $0.130 | no | 0 | 0 | clean |
| H2-installed | ok | 3 (lines) | $0.165 | yes (model read SKILL.md unasked) | 0 | 0 | n/a |
| H2-told | ok | 4 (lines) | $2.426 | yes ($review) | 4 spawned, all refused by the slot allowlist | 10 Claude requests | n/a |
| H2-told (rerun, allowlist fixed) | failed | none | $1.200 | yes ($review) | refused: lease too small | refused: lease | n/a |
| H3 (QM) | see qm-session.ts | | $0.40 for 3 arms | told: listed, not opened | 0 | none on QM | plain clean |
| H2-told (2026-11-30, Codex 0.172.0, $45 lease) | ok | 6 (lines) | $2.399 | yes ($review) | 7 of 7 returned, all on gpt-6.2-sol | 4 Claude requests ($0.71) | n/a |
| H1-told (2026-11-30, Codex 0.172.0 reader) | ok | 4 (lines) | $4.401 | yes (/review slash open) | 7 of 7 returned | 11 gpt-6.2-astra requests, completed | n/a |
| H3-installed (2026-11-30, QM d700336b, edition e065e12e) | ok | 1 (lines) | $0.105 | no (listed, never read) | 0 | none on QM | n/a |
| H3-told (2026-11-30, same pins) | ok | 1 (lines) | $0.130 | yes (skills read gstack-review); skipped its diff-base.sh step | 0 | none on QM | n/a |
| H4-plain | ok | 3 (lines) | $0.035 | no | 0 | 0 | clean |
| H4-told | ok | 6 (lines) | $2.015 | yes (skill preamble) | 7 of 7 returned | 26 gpt-6.2-astra requests, completed | n/a |
| H4-told (2026-11-30, Codex 0.172.0 reader) | ok | 4 (lines) | $1.575 | yes (/review slash open) | 7 of 7 returned | 13 gpt-6.2-astra requests, completed | n/a |

What the smoke changed in the rig:
- Claude Code's `/review` slash open leaves no Skill call in stream-json, so `claudeSkillOpen` counts it from the init
  record's slash commands, or from a tool call on a review skill file. H1-told's record predates it; re-read, it opens.
- Codex 0.165.0's bundled model catalog predates GPT-6.2, so its spawn_agent picks gpt-6-astra and gpt-6.1-sol for
  subagents. `HARNESS_MODELS` allows them (with gpt-6-luna) in every arm of the Codex cell.
- With 128,000 output tokens reserved per request, one gpt-6-astra request holds about $7.24 of the lease, and a told
  Codex session runs the main model, four subagents and the Claude reader at once. A told session needs a lease of at least
  about $40, or its readers are refused for budget.
- Codex 0.172.0 encrypts a subagent's task (and the parent's spawn_agent arguments), so `codexChildren` names a reader
  from the subagent's own rollout: the task name and the checklist its tool calls read. Its subagents all ran gpt-6.2-sol,
  the parent's model, with no model picked.
- Claude Code sends max_tokens 32000 for particle-ai/particle-1, which it doesn't recognise, at the pin (2.1.312) and at
  the newest release on 2026-11-30 (2.1.332, stable tag 2.1.326), against 128000 for Claude models. The vendor setting
  `CLAUDE_CODE_MAX_OUTPUT_TOKENS=128000` raises it to 128000 on both (keyless probe); the rig doesn't set it.

## H3 (QM)

`qm-session.ts` supports all three arms (`ARM_ENABLED` was re-enabled on 2026-11-30 after gstack#4922 restored the QM
edition's gstack-review on gstack main, e065e12e / v1.105.3.0, shipped on stable as v1.105.4.0), while the pilot and
counted run execute H3 plain only because H3-installed opened the skill 0 of 8 times at Stage-0 (R139). When gstack arms
run in `qm-session.ts`, both use the edition built from one gstack commit (`--gstack-commit`; default
72eb8c3bb551ef44829173d2a48682c998e66b4e, stable v1.105.4.0, whose qm/ is byte-identical to e065e12e; layer sha256
6a784fc0c3d7a6cf9edc1b9adbb125af812359274ec3404c6de1a40808cdb049, gstack-review SKILL.md sha256
3da20730d15aefee8c2ec473685fcebe9e943b8b654ad7ad80f9f48fceedc1bb). QM is pinned once at launch from yc-software/qm main
(`git ls-remote`) and recorded in each session.

From 2026-11-30 every H3 turn, and every approval re-post, goes through `harnesses/qm/client.ts` (`postQmTurn`) carrying
`origin: {kind: "human", messageTs}` (unix seconds with 6 decimals), as `harnesses/qm/adapter.sh` serve and QM's chat
surfaces send a person's message. session.json records it as `host.turn_origin`. Without it QM records the turn as
`direct`, as Stage-0's H3 sessions ran (a deviation on Stage-0). Counted H3 sessions also run Postgres, QM core and
command sandboxes on an internal Docker network (`qm-stack.ts` `internalNetwork`, `QM_CORE_CONTAINER`,
`net.ipv4.ip_forward=0`), and refuse to start if any sandbox network is not internal.

## Budget guard

`budget-guard.ts` is the start rule and the watcher for paid sessions. It reads `ledgerTotals` from `budget-ledger.ts`
(`settled_usd`, `inflight_reserved_usd`, and `max_inflight_reserved_usd`, matching `LedgerRunStatus`) and stops via
`stopReached` on settled spend plus an in-flight bound (`largest`, `all`, `requested`, or a dollar amount), never on
`committed_usd`, which counts each open request at its whole 128,000-token reservation. `--mode c1` is Stage-0b's rule:
settled spend plus the largest single in-flight reservation under $20, told sessions one at a time.

Rig fix after Stage-0b (2026-11-30). C1 stopped Stage-0b at 22:23:16Z on $12.89 billed plus one open
gpt-6.2-astra reservation of $7.65. That request came from gstack's second-model reader in H1-told (codex exec). Codex CLI
sends no `max_output_tokens`, so the proxy reserved the lease's whole 128,000-token cap at $40/M ($5.12) plus the body's
bytes at the cache-write rate ($2.53). It settled at $0.13 with 308 output tokens. Two additions, so one request's
worst case can't stop a counted run partway:

- `--in-flight-bound requested`: the sum of all currently open requests (`requested_inflight_usd`, plus
  `nextReservationUsd` at start; `requested_largest_usd` is kept as a diagnostic), sized by what each asked for. The
  proxy already reserves a
  request's own output limit when it states one, and Claude Code always does (Anthropic's API requires `max_tokens`). So
  a reservation is kept as it is, except on a `REQUESTED_OUTPUT` route (the Codex CLI models, `gpt-6.2-sol` and
  `gpt-6.2-astra`). On those routes, when the reservation holds the lease's whole cap, `requestedUsd` inverts the proxy's
  byte-level reservation (1 JSON byte = 1 token, which trips OpenAI's 272k long-prompt cliff at ~65k real tokens) to
  recover body bytes, estimates real input tokens at `REQUESTED_BYTES_PER_TOKEN = 4` (empirical min 3.90 across 3,411
  pilot Codex requests), chooses short vs long-prompt rates on those estimated input tokens, and prices output at
  16,384 tokens. The proxy and the ledger are unchanged and still reserve the full cap.
- `--mode per-arm --arm-budget-usd <n> --in-flight-bound <usd|requested> [--told]`: one lease per arm, sized to that
  arm's budget. The guard stops only on the arm's billed spend plus the stated per-arm in-flight bound, read on the
  arm's own run id. `perArmLeaseUsd` sets the proxy's lease cap above the budget by the arm's concurrent worst-case
  reservations, so the proxy never refuses a request the guard allows.

Tests: `tests/review-proven-bugs/budget-guard.test.ts`, "Stage-0b". C1 stops at $20.54; the requested bound counts $1.29
and goes on at $14.17; the ledger is $13.02 settled with nothing in flight once the astra request settles at $0.13.

Evidence for `REQUESTED_OUTPUT` comes from the pilot's keyless output-limit probe (`pilot.ts run --fake
--probe-output-limits`, 2026-11-30). The proxy's cap was set to 128,001 tokens and request bodies were collected.
Every Codex request (gpt-6.2-sol, H2) read 128,001 in `max_output_tokens`, so Codex states no limit and the proxy
injected its cap. Claude Code stated `max_tokens` 128,000 on opus and 32,000 on particle-1, so its reservations are
its own stated limits and keep their size.

## Pilot and counted driver

`pilot.ts` runs both the R111 pilot and the counted run: nine arms (H1 and H2 plain, installed and told; H3 plain; H4
plain and told), one lease per arm (`<run-id-prefix>-<arm>`, defaulting to `review-proven-bugs-pilot` in pilot mode and
`review-proven-bugs-2026-12` in counted mode), and whole arms per shard. Inside a shard, sessions and arms run one after
another. Each arm is guarded in per-arm mode: its own billed spend plus the sum of its open requests sized the
`requested` way must stay under the arm's budget, and a told arm runs one session at a time.

- `plan`: in pilot mode, writes each arm's estimate (`RECEIPTS`: the Stage-0, Stage-0b and smoke sessions), its budget
  (the estimate times 1.5), its lease cap and the shard map. In counted mode (`--counted --half 1|2 [--budgets <file>]
  [--qm-commit <sha>]`), reads arm caps from `docs/benchmarks/2026-12-review-proven-bugs/prereg-plan-cost.json` (or
  `--budgets`), gives H1-plain 4 passes and every other arm 1 pass, interleaves half 1 (first 75 bugs + first 25 clean)
  or half 2 (the rest), and pins QM main once.
- `run`: executes one shard (`--fake` is the keyless pass using fake-upstream and `qm-session.ts --dry-run`). `--resume`
  reopens existing arm leases in `--results`, charges dead reservations at the lease's output cap, and refuses an arm
  whose open lease is absent from `--results`. Counted half 2 requires `--resume` and `--interim <interim.json>` and
  skips every arm of a stopped harness. Rig failures (`rig_budget_stop`, `rig_pin_mismatch`) rerun at most once; an
  attempt cut short by a crash does not consume that rerun.
- `score-inputs`: accepts one or more `--plan` and `--results` dirs, `--evidence <dir>`, `--cells <cells.json>` and
  `--pool pilot|counted`, writes `sessions.jsonl`, `suite.json` and `cells.json`, populates bug fix evidence paths when
  present, excludes `rig_budget_stop` and `rig_pin_mismatch`, and keeps unpriced session costs as `null`.

## First step and told-stop watcher

The told-arm exposure gate records `skill_opened`, `first_step_matched_strict`, `first_step_matched_widened`, and
`first_step_matched` (the active widened verdict) as separate fields (`first-step.ts`). Under the post-pilot ruling
(`rpb-pilot E1`, 2026-12-01), the widened marker adds base-branch detection (`git remote`, `git branch`, `git fetch`,
`git rev-parse`, `git merge-base`) alongside `git diff` and `diff-base.sh`, applied identically across every harness and
arm (plain arms are read from the start of the session so treatment-minus-plain specificity can be reported).
`told-stop.ts` evaluates the first 4 sessions of a told arm against `first_step_matched_widened` and sweeps only
containers belonging to the watched arm (`he-*-<arm-slug>-*`), never another arm's session; it is disabled in counted
mode (`shouldCheckToldStop`).

## Key scan

`key-scan.ts --results <dir> --quarantine <dir>` scans session results per file for key-shaped text (run-shard.sh's rules,
by name). It moves only the matching files to a quarantine outside the results, the repository, any handoffs/ folder and
any Capy drive (for example `~/.capy/work/review-proven-bugs/quarantine/` on the VM, never pulled back), and writes
`key-scan.json` with path, rule and line number, never the match. Everything else, session.json and findings included,
stays. skylos ships two such fixtures (`test/test_feedback_cmd.py:175`, `test/test_secrets.py:118`), which Stage-0's
whole-directory scan deleted every session over.

## Tests

`bun test tests/review-proven-bugs/` (keyless).
