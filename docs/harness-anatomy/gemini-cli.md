# Gemini CLI: what it sends the model

**Pin:** `@google/gemini-cli@0.68.0` (Apache-2.0, npm integrity `sha512-eq7AWY+Y...lymrbQ==`, matching [scripts/frontier-harbor/pin.json](../../scripts/frontier-harbor/pin.json)), configured through Harbor's `FrontierGeminiCli` ([scripts/frontier-harbor/agents.py](../../scripts/frontier-harbor/agents.py)) and [scripts/frontier-harbor/frontier_settings.py](../../scripts/frontier-harbor/frontier_settings.py). **Captured:** 2026-12-07, keyless at $0 paid API spend, against a loopback fake Gemini `v1beta` endpoint ([captures/gemini-cli-0.68.0.json](captures/gemini-cli-0.68.0.json)). Each fact says how we know it: **measured** (from the capture), **source** (pinned config or adapter code), or **counted run** (committed benchmark results).

**Token counts on this page are local estimates.** They show both local `o200k_base` (`gpt-tokenizer 4.1.0`) and `chars/4` (matching the metering proxy's local `countTokens` estimate declared in `scripts/frontier-harbor/pin.json`). Neither is a Google `countTokens` value. Do not compare them one to one with Anthropic `count_tokens` numbers on other anatomy pages.

## The short version

- **Heavy system prompt, mid-size tool list.** In our benchmark configuration (web tools excluded), Gemini CLI 0.68.0 sends 48,186 body bytes on a short coding task: about 10,141 tokens (`o200k_base`) or 12,021 (`chars/4`). Its 30,396-byte `systemInstruction` is 13x larger in bytes than Pi's system prompt.
- **13 coding tools in benchmark config, 15 in stock defaults.** Excluding `google_web_search` (78 tok) and `web_fetch` (200 tok) removes 1,273 bytes of built-in web tool schemas from the model's tool list; network egress itself is governed separately by container and Harbor egress rules (since the shell tool remains available).
- **Dynamic `<session_context>` precedes every turn-1 prompt.** Gemini CLI injects a 548-byte first user part on frontier coding (542 bytes on `si-01`; 539 to 560 bytes across all five captures) containing the locale-formatted date, OS, temp directory, workspace path, and up to 200 directory entries before the user's actual instruction.
- **Thinking effort silently drops after turn 1 without a `customOverrides` patch.** Measured live in a two-turn tool loop: Harbor's `customAliases` entry puts `thinkingLevel: "HIGH"` on request 1, but Gemini CLI switches to the bare model name on request 2 and drops `thinkingLevel` unless `modelConfigs.customOverrides` pins the bare model.
- **Tied Pi on Gemini 4 Carbon pass rate and token-priced cost, with higher metered reservation spend, more timeouts, and more harness errors without a safety signal.** In `frontier-shootout-2026-11`, Gemini CLI scored 57.1% [46.2%, 67.9%] at $1.59/solve token-priced (15.8 min median, 41.0% timeouts, 5 `harness_error` trials with no recorded safety signal), matching Pi's 57.1% and $1.59/solve token-priced (35.3% timeouts, 1 `harness_error` trial with no recorded safety signal); metered cost including unreturned-stream reservation charges was **$2.55/solve on Gemini CLI vs $1.90/solve on Pi**.

## First request (measured)

Summary record: [captures/gemini-cli-0.68.0.json](captures/gemini-cli-0.68.0.json). Wire endpoint: `POST /v1beta/models/gemini-4-carbon:streamGenerateContent?alt=sse`.

### Benchmark config vs stock defaults (45-byte coding instruction) and `si-01` comparison

| Capture | Body bytes | Total `o200k_base` (`chars/4`) | System `o200k_base` (`chars/4`) | Tools `o200k_base` (`chars/4`) | Contents `o200k_base` (`chars/4`) | Direct tools |
|---|---:|---:|---:|---:|---:|---:|
| Frontier coding (`tools.exclude` web) | 48,186 | 10,141 (12,021) | 6,150 (7,595) | 3,564 (4,168) | 187 (165) | 13 |
| Stock coding (no `tools.exclude`) | 49,444 | 10,419 (12,335) | 6,150 (7,593) | 3,842 (4,486) | 187 (163) | 15 |
| Frontier `si-01` (3,625 B prompt) | 51,783 | 10,974 (12,920) | 6,150 (7,594) | 3,564 (4,168) | 1,020 (1,065) | 13 |

### Largest system prompt sections (measured, 30,396 bytes across 18 headings)

| Heading | Bytes | `o200k_base` tokens | `chars/4` tokens |
|---|---:|---:|---:|
| `## Tool Usage` | 5,913 | 1,323 | 1,476 |
| `## Engineering Standards` | 5,293 | 1,002 | 1,323 |
| `### Strategic Orchestration & Delegation` | 3,311 | 662 | 828 |
| `## Topic Updates` | 3,203 | 634 | 801 |
| `## Development Lifecycle` | 3,059 | 595 | 765 |
| `## Context Efficiency:` | 2,862 | 554 | 716 |
| `## New Applications` | 1,686 | 339 | 422 |
| `## Tone and Style` | 1,239 | 254 | 310 |
| `# Available Agent Skills` | 1,148 | 261 | 287 |

### Tool schemas (measured)

- **13 tools in frontier config (16,671 bytes / 3,564 `o200k_base` tokens):** `replace` (942 tok), `grep_search` (539), `run_shell_command` (500), `glob` (225), `read_file` (209), `update_topic` (202), `list_directory` (185), `read_background_output` (182), `invoke_agent` (156), `activate_skill` (147), `write_file` (122), `list_background_processes` (90), and `enter_plan_mode` (58).
- **2 additional tools in stock defaults (+1,273 bytes / +278 tokens):** `web_fetch` (200 tok) and `google_web_search` (78 tok).

## Config, environment, and multi-turn wire behavior (measured and source)

- **Endpoint and environment variables (source and measured):** Gemini CLI routes to `GOOGLE_GEMINI_BASE_URL` with `GEMINI_API_KEY` sent in the `x-goog-api-key` header, plus `user-agent: GeminiCLI-tui/0.68.0/<alias> (linux; x64; terminal)` and `x-goog-api-client: google-genai-sdk/1.30.0 gl-node/v24.22.3`. Headless runs set `GEMINI_CLI_TRUST_WORKSPACE=true`, `--yolo`, and `security.auth.selectedType: "gemini-api-key"` in `~/.gemini/settings.json`.
- **No `maxOutputTokens` on the wire (measured):** `generationConfig` omits `maxOutputTokens` on both turns. In counted runs, our metering proxy injects `maxOutputTokens: 65536` when absent ([scripts/frontier-harbor/pin.json](../../scripts/frontier-harbor/pin.json)).
- **Turn-2 `thinkingLevel` drop bug (measured live):**
  - Without `customOverrides` (`two-turn-no-override`): request 0 sends `{"thinkingConfig":{"includeThoughts":true,"thinkingLevel":"HIGH"}}`, then after one `run_shell_command` round-trip request 1 sends `{"temperature":1,"topP":0.95,"topK":64,"thinkingConfig":{"includeThoughts":true}}` with `thinkingLevel` gone.
  - With `frontier_settings.gemini_cli_settings` `customOverrides` matching bare `gemini-4-carbon` (`two-turn-with-override`): request 1 keeps `thinkingLevel: "HIGH"`.
- **Thought signatures and untrusted tool wrapping (measured live):** On request 1, Gemini CLI replays the exact `thoughtSignature` field on the model's `functionCall` part, and wraps shell stdout inside `<untrusted_context>...</untrusted_context>` in `functionResponse.response.output`. On the optional OpenRouter fallback route (`--gemini-cli-route openrouter-fallback`), our proxy translates `thoughtSignature` to `reasoning_details` (`google-gemini-v1`) and drops `safetySettings` ([tests/gemini-cli-via-openrouter.test.ts](../../tests/gemini-cli-via-openrouter.test.ts)).
- **`countTokens`, housekeeping models, and telemetry (source):** Our 1- and 2-turn captures triggered zero `:countTokens` calls; when longer sessions call `:countTokens`, the proxy answers with a local `chars/4` estimate without forwarding. Stock `DEFAULT_MODEL_CONFIGS` in `bundle/chunk-2OHBIZ5H.js` configures 14 background helper routes across `flash-lite`, `gemini-3-flash-preview` (including loop detection every 30 turns), `gemini-3-pro-preview` (resolving to `gemini-3.1-pro-preview-customtools` for chat compression and loop double-check), and a local Gemma router classifier. Telemetry uploads to `https://play.googleapis.com/log` unless `privacy.usageStatisticsEnabled` is set to `false`.

## Counted run performance

From [frontier-shootout-2026-11](../benchmarks/2026-11-16-frontier-shootout/README.md) ([analysis.json](../benchmarks/2026-11-16-frontier-shootout/results/analysis/analysis.json)), 52 public Terminal-Bench 2.1 dev tasks x 3 attempts (156 trials per setup) on Gemini 4 Carbon at high effort:

| Harness | Pass rate [95% CI] | Passes / scored | Cost per solved task [95% CI]* | Median trial time | Timeouts | Safety stops | Harness errors (raw)** |
|---|---|---:|---|---:|---:|---:|---:|
| **Gemini CLI 0.68.0** | **57.1% [46.2%, 67.9%]** | 89 / 156 | **$1.59 [$1.25, $2.05]** | 15.8 min | 41.0% (64) | 7.7% (12) | 5 |
| Pi 1.5.0 | 57.1% [45.5%, 68.6%] | 89 / 156 | $1.59 [$1.26, $2.02] | 16.0 min | 35.3% (55) | 10.9% (17) | 1 |
| Hermes Agent v0.23.1 | 46.8% [35.9%, 57.7%] | 73 / 156 | $1.72 [$1.32, $2.28] | 20.4 min | 49.4% (77) | 8.3% (13) | 12 |
| OpenClaw 2026.10.6 | 41.0% [29.5%, 52.6%] | 64 / 156 | $2.27 [$1.69, $3.18] | 17.3 min | 53.8% (84) | 16.7% (26) | 24 |

*Token-priced at November 2026 list rates (excluding unreturned-stream reservation charges; at Google's 2026-12-01 2x list rate, Gemini CLI is $3.18 [$2.50, $4.10] per solved task). Metered cost including reservation charges was **$2.55/solve on Gemini CLI vs $1.90/solve on Pi** ($2.31 on Hermes Agent, $3.53 on OpenClaw). Safety stops on Gemini CLI were 11 `blockReason:OTHER` and 1 `finishReason:RECITATION` (0 passed). **Joining `trials.jsonl` with `safety_stops.trial_ids` (which flags any trial where at least one request hit a provider safety stop, without proving terminal causation) shows 12/12 Hermes Agent and 24/24 OpenClaw Carbon `harness_error` trials also recorded a safety-stop signal (0 without a signal), whereas Gemini CLI's 5 and Pi's 1 had no recorded safety signal (Pi's 17 flagged safety-stop trials terminated as `completed` or `timeout`).

## Not measured

- **Multi-user workflows, gbrain, skills-at-scale, and rules-at-scale:** Gemini CLI runs only Google models and has been measured on Terminal-Bench 2.1 coding runs, not multi-user chat or memory suites.
- **Retry curves and 30-call history growth:** only 1-turn and 2-turn tool-loop captures were run; chat compression (`gemini-3.1-pro-preview-customtools`) was not triggered in a 2-turn capture.
- **Billing class split (cache read vs uncached input):** Gemini CLI was not part of `waterfall-frontier-2026-11`, so its per-class cache breakdown is not yet mined.

## Disclosures

gbrain is Garry Tan's own project.

Disclosure: Y Combinator, which Garry Tan runs, is an investor in Hermes.

Disclosure: OpenAI began through YC Research, which was started by Sam Altman, a former president of Y Combinator. Garry Tan runs Y Combinator.

Disclosure: OpenAI is now the key benefactor of OpenClaw, and OpenClaw's creator, Peter Steinberger, works for OpenAI.
