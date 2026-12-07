# Test Your Own Harness in 5 Minutes

- **Start keyless in 30 seconds.** Run `--list`, `--dry-run`, and `--mock` to test the full local metering proxy, SQLite budget ledger, deterministic graders, and scorecard generator with no API key.
- **Wrap any agent harness in 10 lines.** Point your CLI binary, custom agent loop, `CLAUDE.md` rules, or MCP setup at the local proxy URLs and task workspace variables to benchmark changes side-by-side against our pinned baselines.
- **Treat 10 public tasks as a fast smoke check, not a sealed verdict.** Public tasks help you catch regressions and cost spikes before spending real money. Publishable comparisons still need preregistered runs and sealed held-out task sets ([docs/methodology.md](methodology.md), [docs/sealed-custody.md](sealed-custody.md)).

## 1. Try it in 30 seconds (no API key)

Clone the repository and install dependencies with Bun:

```bash
bun install
```

List the 10 public, non-saturated tasks in the Harness Sanity Pack, their pinned baseline pass rates, and the estimated live run cost:

```bash
bun run quick-eval --list
```

Run the keyless preflight check (`--dry-run`). This verifies every task manifest on disk, checks your adapter command, runs the repo's planted-mutation gate self-test (`scripts/eval-rigor/selftest.ts`), checks workspace git and UTC clock hygiene (`scripts/sandbox-hygiene/check-sandbox.ts`), and prints a cost projection:

```bash
bun run quick-eval --adapter mock --dry-run --cap 5
```

Run a full end-to-end local simulation (`--mock`). Requests flow through the real local HTTP metering proxy (`runner/proxy/metering-proxy.ts`) and real SQLite budget ledger (`runner/ledger/budget-ledger.ts`) against a deterministic loopback upstream server, then write `scorecard.md` and `scorecard.json`:

```bash
bun run quick-eval --adapter mock --mock --cap 5
```

Filter to a single dimension whenever you want a tighter loop:

```bash
bun run quick-eval --adapter mock --suite coding --mock --cap 2
bun run quick-eval --adapter mock --suite memory --mock --cap 2
bun run quick-eval --adapter mock --suite context --mock --cap 2
bun run quick-eval --adapter mock --suite review --mock --cap 2
```

## 2. What is in the 10-task Public Sanity Pack

Every task in [scripts/quick-eval/pack.ts](../scripts/quick-eval/pack.ts) comes from a committed public split or public benchmark list in this repository. Sealed held-out tasks are never included.

| Dimension | Tasks | Source Benchmark | What it checks |
|---|---:|---|---|
| Coding / CLI execution | 4 | [2026-11-16-frontier-shootout](benchmarks/2026-11-16-frontier-shootout/README.md) (Terminal-Bench 2.1 + SWE-rebench) | Non-ceiling shell iteration and bug fixing (`feal-differential-cryptanalysis`, `video-processing`, `install-windows-3.11`, `HKUDS__nanobot-4129`) |
| Returning-to-project memory | 2 | [2026-12-return-to-project](benchmarks/2026-12-return-to-project/report.md) (`return-v1` public `dev`) | Avoiding known traps, following reversed decisions, and keeping promises after a multi-day break (`rt-01`, `rt-05`) |
| 64K context pressure | 2 | [2026-11-30-context-folding](benchmarks/2026-11-30-context-folding/report.md) | Tool-output discipline and compaction under a strict 64,000-token input cap (`nesquena__hermes-webui-3069`, `marimo-team__marimo-9754`) |
| Real-bug code review | 2 | [2026-12-review-proven-bugs](benchmarks/2026-12-review-proven-bugs/report.md) | Catching proven public PR bugs that plain review missed (`firecrawl/firecrawl-mcp-server#459`, `prowler-cloud/prowler#12680`) |

## 3. Wrap your own harness in a 10-line adapter

`quick-eval` isolates each task into its own workspace and passes a clean environment to your adapter command. It works with any agent binary, shell script, `CLAUDE.md` configuration, or MCP server setup.

### Environment variables passed to your adapter

| Variable | Meaning |
|---|---|
| `QUICK_EVAL_WORKSPACE` | Clean git workspace directory for the current task |
| `QUICK_EVAL_PROMPT_FILE` | Path to `prompt.md` with the task instructions |
| `QUICK_EVAL_TASK_FILE` | Path to `task.json` with task metadata (`id`, `category`, `gradingMode`) |
| `QUICK_EVAL_OUTPUT_FILE` | Path where review adapters write structured findings JSON (`{ "findings": [...] }`) |
| `QUICK_EVAL_MODEL` | Canonical model ID requested via `--model` (default: `anthropic:claude-opus-5-5`) |
| `ANTHROPIC_BASE_URL`, `OPENAI_BASE_URL`, `GEMINI_BASE_URL` | Per-task local metering proxy endpoints |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY` | Random per-task slot token (never your real provider key) |
| `TZ` | Pinned to `UTC` |

### Example 10-line wrapper script

Save this as `my-harness-adapter.sh` and run `chmod +x my-harness-adapter.sh`:

```bash
#!/usr/bin/env bash
set -euo pipefail

cd "$QUICK_EVAL_WORKSPACE"
PROMPT="$(cat "$QUICK_EVAL_PROMPT_FILE")"

# Swap this line for your harness binary, CLAUDE.md wrapper, or MCP-enabled runner.
# Because ANTHROPIC_BASE_URL / OPENAI_BASE_URL / GEMINI_BASE_URL are already set,
# all provider traffic routes through the local metering proxy automatically.
claude --print "$PROMPT"
```

First test your wrapper with keyless preflight, then run a capped live benchmark:

```bash
bun run quick-eval --adapter ./my-harness-adapter.sh --dry-run --cap 10
ANTHROPIC_API_KEY=... bun run quick-eval --adapter ./my-harness-adapter.sh --suite coding --cap 10
```

You can also pass inline commands or placeholders (`{workspace}`, `{prompt}`, `{task}`, `{out}`):

```bash
bun run quick-eval --adapter "python3 ./my_agent.py --dir {workspace} --prompt {prompt}" --cap 15
```

### How grading works

`quick-eval` grades world state, evaluator-owned checks, structured review locations, and metering proxy logs. It never grades free-form chat text alone:

- **Coding tasks** run an evaluator-owned verification check located outside the agent workspace.
- **Memory tasks** verify four state checks (fix applied, trap avoided, reversed decision followed, and teammate promise saved).
- **64K context tasks** verify the workspace check and reject any trial whose metering proxy log shows a request over 64,000 input tokens.
- **Code review tasks** parse structured JSON findings from `$QUICK_EVAL_OUTPUT_FILE` (or `findings.json` in the workspace) and check exact file and line-range overlap against the proven bug location in `suite.json`.

Note on local mode vs full containers: local `quick-eval` stages lightweight task fixtures so you can test harness wiring, prompt changes, metering, and grading without building dozens of Docker images. To reproduce full container-backed benchmark trials, see [docs/replicate.md](replicate.md).

## 4. How local metering and hard `--cap` protect your wallet

`quick-eval` refuses uncapped runs by default. Passing no `--cap`, `--cap 0`, or a negative value exits immediately with status `2`.

Every run opens a fresh SQLite WAL lease in `<out>/budget/ledger.sqlite` through [runner/ledger/budget-ledger.ts](../runner/ledger/budget-ledger.ts) and starts [runner/proxy/metering-proxy.ts](../runner/proxy/metering-proxy.ts) on loopback (`127.0.0.1`):

1. **Real keys stay out of your agent.** Only the local proxy reads your provider API key. Your adapter receives a random per-task slot token that works only while that task is active.
2. **Worst-case pre-reservation.** Before forwarding any model call, the proxy reserves worst-case cost from request bytes and `--max-output-tokens` (default `4096`), then settles to provider-reported token usage after the response returns.
3. **Fail-closed HTTP 402 stop.** If a reservation would cross `--cap`, the proxy refuses the request with HTTP `402` without calling the provider. `quick-eval` stops immediately, reconciles the ledger, writes your scorecard, and exits with code `3`.

You can test the hard cap locally with zero spend using the built-in `mock-overspend` adapter:

```bash
bun run quick-eval --adapter mock-overspend --mock --cap 0.15
```

## 5. How to read the scorecard

Each run writes `<out>/scorecard.md` and `<out>/scorecard.json` (default output path: `results/quick-eval/<run-id>/`, which is gitignored).

Look at four numbers together:

- **Pass rate with 95% confidence interval (`n`):** With 10 tasks (or 2 to 4 per dimension), Wilson 95% intervals are wide. A 1-task swing shifts a 2-task category by 50 points.
- **Side-by-side baseline delta:** Compares your pass rate and cost per solve against pinned numbers from committed benchmark reports so you can spot obvious harness regressions fast.
- **Cache-hit rate:** Computed from proxy-recorded `cached_tokens` across all forwarded requests. A low cache-hit rate on multi-turn tasks usually means your harness is breaking prompt prefixes between turns.
- **Ledger reconciliation:** Confirms `ledgerVerified: true`, `withinCap: true`, and `reconcileDeltaUsd` matching the proxy usage log against the SQLite ledger.

### Honest caveat

This 10-task pack is a fast diagnostic smoke check on public tasks. Public tasks can appear in training data or prompt examples, and small sample sizes cannot prove a small improvement is real.

Use `quick-eval` to debug adapter wiring, catch prompt-cache drops, test compaction discipline, and spot large regressions before paying for a full run. For publishable harness claims, follow the preregistered, sealed held-out workflow in [docs/methodology.md](methodology.md) and [docs/sealed-custody.md](sealed-custody.md).
