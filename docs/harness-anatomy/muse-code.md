# Muse Code: what it sends the model

**Pin:** `muse-x86-linux` `1.4.28-R10562.1` (proprietary Meta binary, SHA-256 `987080744b3928c3dd9b6ad1165632991b089c044609af7daec1efcd303d4202`, 469,608,824 bytes, matching [scripts/frontier-harbor/pin.json](../../scripts/frontier-harbor/pin.json)), configured through Harbor's `FrontierMuseCode` ([scripts/frontier-harbor/agents.py](../../scripts/frontier-harbor/agents.py)) and [scripts/frontier-harbor/frontier_settings.py](../../scripts/frontier-harbor/frontier_settings.py). **Captured:** 2026-12-10, keyless at $0 paid API spend, against a loopback fake OpenRouter Responses endpoint ([captures/muse-code-1.4.28.json](captures/muse-code-1.4.28.json)), with side-by-side observer comparison against the historical `frontier-shootout-2026-11` pin `1.4.20-R8619.1`. Each fact says how we know it: **measured** (from the wire capture), **source** (pinned adapter or settings code), or **counted run** (from committed benchmark results).

**Token counts on this page are local estimates.** They come from `o200k_base` (`gpt-tokenizer 4.1.0`) and `chars/4` byte heuristics run locally, not from Meta or OpenRouter. Do not compare them one to one with Anthropic `count_tokens` counts on other anatomy pages.

## The short version

- **Heaviest static first request of all nine tested harnesses.** On a 45-byte coding prompt against `openrouter:meta/muse-spark-1.3`, Muse Code `1.4.28-R10562.1` sends 158,600 body bytes: about **33,282 estimated tokens** (`o200k_base`, 39,590 `chars/4`), split across 20,889 system/developer tokens (64,641 bytes in top-level `instructions` plus 35,217 bytes in `input[0]` with `role: "developer"`), 12,236 tool-schema tokens, and 24 user-message tokens. On the standalone `si-01-marrow-agrisupply-site` prompt (no `world-mcp` server attached), turn 1 is **34,093 estimated tokens** (162,157 body bytes), 15.5x Pi's 2,203 tokens on the same standalone prompt.
- **31 tools nested inside a single `muse` namespace.** Every built-in tool lives under one `type: "namespace"` (`name: "muse"`) entry in `tools[]`. Two tools account for 40.4% of the tool-schema budget: `muse.workflow` (3,500 tok, 17,130 B) and `muse.request_user_input` (1,447 tok, 6,979 B). Model tool calls replay with namespace-folded names (`muse.bash`) paired byte for byte with `reasoning.encrypted_content` items (`store: false`, `include: ["reasoning.encrypted_content"]`, `reasoning.effort: "high"`).
- **Closed-loop reminder-observer architecture drives turn-termination checking, and Meta simplified it sharply between `1.4.20` and `1.4.28`.** In `1.4.20-R8619.1` (the `frontier-shootout-2026-11` pin), a 2-tool-call coding run fired **5 observer side-calls** on separate `prompt_cache_key` channels: three mid-turn `tbh:skill-reminder` calls (`effort: "low"`, 18,704 to 19,074 tok each) plus two turn-termination calls, `tbh:goal-reminder` (`effort: "high"`, 4,974 tok) and `tbh:verify-reminder` (`effort: "high"`, 4,334 tok). In `1.4.28-R10562.1`, `skill-reminder` is removed from the default path and `verify-reminder` is folded into a single turn-termination stop-gate: **1x `tbh:goal-reminder`** (`effort: "high"`, 5,000 tok on the short prompt, 5,826 tok on `si-01`).
- **Live wire proof of reminder re-entry.** When the fake upstream answers `tbh:goal-reminder` with `muse.submit_reminder_decision({ decision: "remind", next_step, reason })`, Muse Code cancels session exit, injects `next_step` into `tbh:main` as a new `developer`-role `<system-reminder>` message, re-enters the main agent loop for another tool/text cycle, and invokes `tbh:goal-reminder` a second time (5,253 tok, carrying `<already-reminded>` deduplication state in `<reminder-state>`) before exiting on `decision: "none"`. Passing `--disable-reminders` suppresses all observer calls (0 observer requests; identical 33,280-token main turn 1).
- **Counted shootout performance on Muse Wonder (`frontier-shootout-2026-11`).** Muse Code `1.4.20-R8619.1` scored **85.3% [76.9%, 92.3%]** (126/146 scored, 0 harness errors, 0 safety stops) at **$1.95 [$1.55, $2.46]/solve** (**1.30x [1.08x, 1.57x]** paired cost ratio vs Pi's $1.51) and **6.5 min** (390.0 s) median wall time, the fastest harness on Muse Wonder. That pass rate was **+6.7 pts above the 3-harness neutral pooled mean** (78.5%: Pi 84.3%, Hermes 84.0%, OpenClaw 67.3%), though most of the pooled gap came from OpenClaw's regression rather than a wide lead over Pi (+1.0 pt, overlapping 95% CIs).

## First request (measured)

Summary record: [captures/muse-code-1.4.28.json](captures/muse-code-1.4.28.json). Wire endpoint: `POST /v1/responses` routed via OpenRouter with `provider.only: ["meta"]` and `allow_fallbacks: false`, plus one startup catalog probe `GET /muse-code/models` served locally by the metering proxy.

### Main agent request across scenarios (`1.4.28-R10562.1` vs `1.4.20-R8619.1`)

| Capture | Body bytes | Total `o200k_base` (`chars/4`) | System + developer | Tool schemas (31 tools) | User message | Observer calls on 2-tool run |
|---|---:|---:|---:|---:|---:|---:|
| `1.4.28` coding default (`meta/muse-spark-1.3`, 45 B prompt) | 158,600 | 33,282 (39,590) | 20,889 (64,641 B `instructions` + 35,217 B `developer`) | 12,236 (58,185 B) | 24 (94 B) | 1 (`goal-reminder`) |
| `1.4.28` `--disable-reminders` (`meta/muse-spark-1.3`, 45 B prompt) | 158,598 | 33,280 (39,590) | 20,887 (64,641 B `instructions` + 35,215 B `developer`) | 12,236 (58,185 B) | 24 (94 B) | 0 |
| `1.4.28` standalone `si-01` (3,625 B prompt, no `world-mcp`) | 162,157 | 34,093 (40,479) | 20,879 (64,641 B `instructions` + 35,213 B `developer`) | 12,236 (58,185 B) | 845 (3,655 B) | 1 (`goal-reminder`) |
| `1.4.20` historical shootout pin (`meta/muse-wonder`, 45 B prompt) | 157,932 | 33,263 (39,424) | 21,102 (64,025 B `instructions` + 36,208 B `developer`) | 12,004 (57,145 B) | 24 (94 B) | 5 (3x `skill`, 1x `goal`, 1x `verify`) |

Request settings on every main turn (measured): `max_output_tokens: 128000`, `stream: true`, `store: false`, `reasoning: { effort: "high", summary: "auto" }`, `include: ["reasoning.encrypted_content"]`, and a session-stable `prompt_cache_key` shaped `tbh:main:<uuid>`.

## Tool surface (measured)

Muse Code registers 31 tools in benchmark config (`web_search` and `web_fetch` disabled in `settings.json`), all inside one `muse` namespace object. The heaviest schemas dominate token weight:

| Tool | Schema bytes | `o200k_base` tok | `chars/4` tok | Role |
|---|---:|---:|---:|---|
| `muse.workflow` | 17,130 | 3,500 | 4,283 | Workflow state-machine orchestration |
| `muse.request_user_input` | 6,979 | 1,447 | 1,745 | Interactive confirmation / forms (auto-resolved in headless mode) |
| `muse.search` | 3,355 | 738 | 839 | Codebase grep/glob search |
| `muse.subagent_spawn` | 2,548 | 536 | 637 | Spawn child agent sessions |
| `muse.report_progress` | 1,533 | 345 | 384 | Progress updates |
| `muse.write_todos` | 1,496 | 323 | 374 | Structured task checklist |
| Remaining 25 tools (`bash`, `read_file`, `edit_file`, `write_file`, memory, goal, subagent, reminder tools) | 25,144 | 5,347 | 6,285 | Core coding, memory, goal tracking, and subagent control |
| **Total (31 tools)** | **58,185** | **12,236** | **14,547** | Single `muse` namespace entry |

Notably, `muse.request_user_input` (1,447 tok) and `muse.workflow` (3,500 tok) remain in the schema payload even under `muse exec --yolo --user-input-auto-resolve`.

## Reminder-observer loop: `1.4.20` vs `1.4.28` (measured)

Muse Code separates agent execution (`tbh:main:<uuid>`) from out-of-band observer evaluation (`tbh:<kind>-reminder:<sid8>:<hash>:<hash>`). Every observer call targets the same Responses endpoint and model, carries a single decision tool (`muse.submit_reminder_decision`), and runs independently from the main agent's `prompt_cache_key`.

### Observer calls observed on an identical 2-tool-call coding run

| Pin | Observer channel | Calls | `reasoning.effort` | Observer `o200k_base` tok / call | Decision schema fields | When it fires |
|---|---|---:|---|---:|---|---|
| `1.4.20-R8619.1` | `tbh:skill-reminder` | 3 | `low` | 18,704 to 19,074 | 7 (`decision`, `skill_id`, `advisory_text`, `confidence`, `priority`, `reason`, `visible_for_steps`) | Before/after tool steps during the agent loop |
| `1.4.20-R8619.1` | `tbh:goal-reminder` | 1 | `high` | 4,974 | 3 (`decision`, `next_step`, `reason`) | When the main agent attempts to stop |
| `1.4.20-R8619.1` | `tbh:verify-reminder` | 1 | `high` | 4,334 | 3 (`decision`, `next_step`, `reason`) | At turn termination after `goal-reminder` |
| `1.4.28-R10562.1` | `tbh:goal-reminder` | 1 | `high` | 5,000 (5,826 on `si-01`) | 3 (`decision`, `next_step`, `reason`) | Single consolidated stop-gate at turn termination |

Across the same 2-tool-call synthetic trace, removing default `skill-reminder` calls and merging `verify-reminder` into `goal-reminder` cut observer requests from **5 to 1** and observer input tokens from **65,975 to 5,000** (-92.4%).

### Closed-loop `remind` re-entry trace (measured on `1.4.28-R10562.1`)

In capture `frontier-coding-spark-remind-loop`, the loopback fake answered the first `tbh:goal-reminder` call with `decision: "remind"` and a concrete `next_step`, and answered the second `tbh:goal-reminder` call with `decision: "none"`:

1. **Main turns 1 to 3 (`tbh:main`):** model executes two `muse.bash` calls and emits a final text response attempting to stop.
2. **Observer call 1 (`tbh:goal-reminder`, seq 5, 5,000 tok, `effort: "high"`):** fake returns `muse.submit_reminder_decision({ decision: "remind", next_step: "...", reason: "..." })`.
3. **Stop cancelled and reminder injected:** Muse Code appends `next_step` to `tbh:main`'s `input[]` as a new `role: "developer"` message wrapped in `<system-reminder>` tags, leaving earlier conversation turns intact so the prefix cache stays valid up to the previous turn.
4. **Main turns 4 to 5 (`tbh:main`):** model executes a third `muse.bash` verification call (replaying 3/3 encrypted reasoning items byte for byte) and emits an updated final text answer.
5. **Observer call 2 (`tbh:goal-reminder`, seq 8, 5,253 tok, `effort: "high"`):** observer input now carries `<already-reminded>` state inside `<reminder-state>` to prevent infinite reminder loops; fake returns `decision: "none"`, and Muse Code exits with code 0.

## Counted benchmark performance (counted run)

Source: [frontier-shootout-2026-11](../benchmarks/2026-11-16-frontier-shootout/README.md) (52 Terminal-Bench 2.1 dev tasks, 3 attempts per cell, Muse Wonder via OpenRouter Meta endpoint, Muse Code pinned at `1.4.20-R8619.1`):

| Harness on Muse Wonder | Pass rate [95% CI] | Passes / scored | Cost / solve [95% CI] | Paired ratio vs Pi [95% CI] | Median wall time | Timeouts | Harness errors | Safety stops |
|---|---|---:|---|---|---:|---:|---:|---:|
| **Pi 1.5.0** | 84.3% [76.0%, 91.7%] | 125 / 148 | $1.51 [$1.16, $1.95] | 1.00x (baseline) | 7.3 min (438.0 s) | 12 (7.7%) | 0 | 0 |
| **Muse Code 1.4.20-R8619.1** | 85.3% [76.9%, 92.3%] | 126 / 146 | $1.95 [$1.55, $2.46] | 1.30x [1.08x, 1.57x] | 6.5 min (390.0 s) | 11 (7.1%) | 0 | 0 |
| **Hermes Agent v0.23.1** | 84.0% [75.0%, 91.7%] | 128 / 153 | $1.59 [$1.18, $2.17] | 1.05x [0.89x, 1.24x] | 10.1 min (606.0 s) | 12 (7.7%) | 0 | 0 |
| **OpenClaw 2026.10.6** | 67.3% [55.8%, 78.2%] | 105 / 156 | $2.31 [$1.49, $3.48] | 1.53x [1.07x, 2.20x] | 7.4 min (444.0 s) | 19 (12.2%) | 0 | 0 |

Two notes from the counted run (source: [analysis.json](../benchmarks/2026-11-16-frontier-shootout/results/analysis/analysis.json)):
- **Cost overhead matches the heavy prompt + observer architecture.** Muse Code paid 1.30x [1.08x, 1.57x] Pi's cost per solve on Muse Wonder and had 10 `lease_refused` exclusions (vs 7 on Pi), consistent with its 33.3K-token turn-1 prompt plus `1.4.20`'s five observer side-calls per run.
- **Observer lift is confounded with harness choice in `frontier-shootout-2026-11`.** Muse Code beat the 3-harness neutral average (78.5%) by +6.7 pts largely because OpenClaw dropped to 67.3%; against Pi alone, the difference was +1.0 pt with wide overlapping intervals. Isolating the turn-termination stop-gate observer on a lean harness requires a paired ablation holding model, prompt, and tools constant.

## First-class runner support (source)

- **Pricing ([runner/pricing/prices-2026-12-10.json](../../runner/pricing/prices-2026-12-10.json)):** `openrouter:meta/muse-spark-1.3` (1M context, $1.25 input / $4.25 output / $0.15 cached input per 1M tokens) pinned alongside `openrouter:meta/muse-wonder` ($4.00 input / $20.00 output / $0.20 cached input per 1M tokens).
- **Proxy ([runner/proxy/metering-proxy.ts](../../runner/proxy/metering-proxy.ts)):** `OPENROUTER_MODELS['meta/muse-spark-1.3']` pins `provider.only: ['meta']`, `allow_fallbacks: false`, and `MUSE_CODE_CATALOG` serves both `meta/muse-wonder` and `meta/muse-spark-1.3` from `GET /muse-code/models`.
- **Harbor & quick-eval:** [scripts/frontier-harbor/pin.json](../../scripts/frontier-harbor/pin.json) pins `muse-code` `1.4.28-R10562.1` and `openrouter:meta/muse-spark-1.3`; [scripts/quick-eval/](../../scripts/quick-eval/) supports `--model openrouter:meta/muse-spark-1.3` with fail-closed OpenRouter pinning.

## Disclosures

Disclosure: Y Combinator, which Garry Tan runs, is an investor in Hermes.

Disclosure: OpenAI is now the key benefactor of OpenClaw, and OpenClaw's creator, Peter Steinberger, works for OpenAI. OpenAI began through YC Research, which was started by Sam Altman, a former president of Y Combinator. Garry Tan runs Y Combinator.
