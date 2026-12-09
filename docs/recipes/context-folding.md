# Recipe: Deterministic Context Folding + `unfold(id)`

**We learned that deterministically folding finished tool outputs into short, labelled digests with an `unfold(id)` tool keeps coding pass rates flat while cutting spend per trial by 27% and cost per solved issue by 28%. On GPT-6.2 Sol, adding an 85% budget warning and a model-called `context_compact` tool cut cost per solve roughly in half (0.48x, holding under both sensitivity bounds) and lifted pass rate by +7.9 percentage points in the disclosed 16-trial top-up analysis.**

Source report: [context-folding](../benchmarks/2026-11-30-context-folding/report.md) (76 scored real GitHub issues from SWE-rebench, 1,440 counted trials in OpenClaw 2026.11.12 under a 64,000-token input cap). Note: read strictly as preregistered, 16 budget-stopped trials left the run with no decision; spend reductions survived both worst-case bounds, while the Sol pass-rate gain moved from +7.9 [+0.7, +15.8] (top-up) to +6.6 [-1.3, +14.5] under the missing-as-fails bound.

## Measured impact (64K input cap)

| Comparison | Pass rate | Pass diff (pts) [95% CI] | Spend / trial [95% CI] | Cost / solved issue [95% CI] | Pairs / issues |
|---|---|---:|---:|---:|---:|
| **Fold vs plain (both models, primary)** | 44.5% vs 43.9% | **+0.7 [-3.0, +4.5]** | **0.73x [0.66, 0.80]** | **0.72x [0.63, 0.82]** | 602 / 76 |
| Fold vs plain (Claude Opus 5.5) | 49.9% vs 48.9% | +1.0 [-4.6, +6.7] | 0.79x [0.69, 0.89] | 0.78x [0.65, 0.93] | 298 / 76 |
| Fold vs plain (GPT-6.2 Sol) | 39.1% vs 38.8% | +0.3 [-4.6, +5.6] | 0.67x [0.59, 0.76] | 0.67x [0.53, 0.82] | 304 / 76 |
| **`context_compact` vs plain (GPT-6.2 Sol)** | **46.1% vs 38.2%** | **+7.9 [+0.7, +15.8]** | **0.58x [0.48, 0.71]** | **0.48x [0.36, 0.62]** | 151 / 76 |

- **Zero extra LLM calls for folding:** folding triggered automatically in 229 of 300 scored Opus trials and 204 of 304 Sol trials, and the agent called `unfold(id)` to recover an earlier output in 115 Opus trials and 102 Sol trials.
- **Model-called compaction on Sol:** GPT-6.2 Sol called `context_compact` in **136 of 142** trials that crossed 85% of the budget or saw the warning (95.8% [91.1%, 98.0%]).

## Reference implementation in this repository

- Deterministic folding engine + `unfold(id)` tool: [`scripts/frontier-harbor/context-arms/he-fold/index.js`](../../scripts/frontier-harbor/context-arms/he-fold/index.js) and [`openclaw.plugin.json`](../../scripts/frontier-harbor/context-arms/he-fold/openclaw.plugin.json)
- Model-driven `context_compact` with 85% warning cue: [`scripts/frontier-harbor/context-arms/he-ctxapi/index.js`](../../scripts/frontier-harbor/context-arms/he-ctxapi/index.js)

## How the deterministic folding pattern works

Instead of asking an LLM to summarize old conversation history when the prompt approaches the context budget, fold finished tool outputs deterministically:

1. **Keep the latest tool-calling steps intact** (`keep = 2` assistant tool-call turns) and skip short outputs (`MIN_CHARS = 600`).
2. **Spill oldest eligible `toolResult` bodies to disk** under a stable ID (`f1.txt`, `f2.txt`, ...) until estimated message tokens drop to `target = 0.5` of available message room (budget minus system prompt and tool schema overhead).
3. **Replace each spilled tool output inline with a one-line deterministic digest** carrying the tool name, error flag, size, first line, last line, and exact retrieval ID.
4. **Expose a single `unfold(id)` tool** capped at `unfoldCap = 12000` characters so the model can pull back any exact stack trace or file listing without hallucinating details.
5. **Fall back to runtime summary compaction** only when no more eligible tool results remain or the folded transcript still exceeds the room budget.

## Copy-paste implementation snippet (any custom harness)

**Isolation note:** The benchmark plugin under `scripts/frontier-harbor/context-arms/he-fold/index.js` ran inside single-session isolated containers and uses an in-process map. In any shared or multi-session agent service, always bind spilled tool outputs to a **private per-session directory** (`0o700`), enforce session ownership on `unfold`, and delete the directory when the session closes so one conversation can never read another's tool output.

```ts
import { randomUUID } from 'node:crypto';
import { chmodSync, closeSync, fstatSync, mkdtempSync, openSync, readSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface FoldConfig {
  target?: number;    // default 0.5 (shrink messages to 50% of available room)
  keepSteps?: number; // default 2 (keep tool results from the last 2 assistant tool-call steps)
  minChars?: number;  // default 600 (do not fold tiny outputs)
  unfoldCap?: number; // default 12000 (prevent a single unfold from blowing the budget again)
}

export function createSessionFoldStore(sessionId: string, baseDir = tmpdir()) {
  const dir = mkdtempSync(join(baseDir, 'he-fold-session-'));
  chmodSync(dir, 0o700);
  const owned = new Set<string>();
  let seq = 0;

  return {
    spill(ownerSessionId: string, body: string): string {
      if (ownerSessionId !== sessionId) throw new Error('Cross-session fold write refused');
      const id = `f${++seq}-${randomUUID().slice(0, 8)}`;
      writeFileSync(join(dir, `${id}.txt`), body, { flag: 'wx', mode: 0o600 });
      owned.add(id);
      return id;
    },
    unfold(ownerSessionId: string, id: string, cap = 12000): string {
      if (ownerSessionId !== sessionId || !owned.has(id)) {
        return `No folded output has id ${JSON.stringify(id)} for this session.`;
      }
      const limit = Number.isFinite(cap) ? Math.max(0, Math.floor(cap)) : 12000;
      const fd = openSync(join(dir, `${id}.txt`), 'r');
      try {
        const totalBytes = fstatSync(fd).size;
        const maxBytes = Math.min(totalBytes, limit * 4 + 4);
        const buf = Buffer.allocUnsafe(maxBytes);
        let offset = 0;
        while (offset < maxBytes) {
          const n = readSync(fd, buf, offset, maxBytes - offset, offset);
          if (n === 0) break;
          offset += n;
        }
        const body = buf.subarray(0, offset).toString('utf8');
        return body.length > limit || offset < totalBytes
          ? `${body.slice(0, limit)}\n[unfold cut this output at ${limit} chars (${totalBytes} bytes total)]`
          : body;
      } finally {
        closeSync(fd);
      }
    },
    cleanup(): void {
      owned.clear();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export function formatFoldDigest(id: string, toolName: string, isError: boolean, body: string): string {
  const lines = body.split('\n');
  const first = lines[0]?.slice(0, 160) ?? '';
  const last = lines.length > 1 ? (lines[lines.length - 1]?.slice(-160) ?? '') : '';
  return (
    `[folded ${id}: output of ${toolName || 'tool'}${isError ? ' (error)' : ''}, ` +
    `${body.length} chars, ${lines.length} lines. ` +
    `First line: ${JSON.stringify(first)}` +
    (last ? `. Last line: ${JSON.stringify(last)}` : '') +
    `. Call unfold with id "${id}" to read it in full.]`
  );
}
```

### OpenClaw plugin configuration (`he-fold`, single-process isolated sessions only)

`he-fold` is a local benchmark plugin from this repository (`scripts/frontier-harbor/context-arms/he-fold/`), not a built-in OpenClaw engine. **Use this configuration strictly with one isolated OpenClaw process and fresh directory per session.** Because `he-fold` keeps one process-wide store and directory with no caller-session check on `unfold`, never load it into a shared multi-session gateway without first adding per-session scoping like `createSessionFoldStore` above. As in [`scripts/frontier-harbor/context_arms.py`](../../scripts/frontier-harbor/context_arms.py), `openclaw.json` must load the plugin path, select `he-fold` in `plugins.slots.contextEngine`, and pass its entry settings:

```json
{
  "plugins": {
    "load": {
      "paths": ["/path/to/g-harness-evals/scripts/frontier-harbor/context-arms/he-fold"]
    },
    "slots": {
      "contextEngine": "he-fold"
    },
    "entries": {
      "he-fold": {
        "enabled": true,
        "config": {
          "dir": "/path/to/isolated-single-session-fold-dir",
          "target": 0.5,
          "keep": 2,
          "unfoldCap": 12000
        }
      }
    }
  }
}
```

### Tool schema to register for `unfold`

```json
{
  "name": "unfold",
  "description": "Read in full a tool output that was folded to save context. Folded outputs say [folded <id>: ...]; pass that id.",
  "parameters": {
    "type": "object",
    "properties": {
      "id": {
        "type": "string",
        "description": "The id from the [folded <id>: ...] note, for example f3"
      }
    },
    "required": ["id"],
    "additionalProperties": false
  }
}
```

## Honest caveats

- **Measured at a squeezed 64K token window:** every number above comes from a deliberate 64,000-token input cap. It proves folding beats built-in summary compaction when context fills up, not what happens on short tasks that never approach the window limit.
- **OpenClaw 2026.11.12 built-in compaction struggled at 64K:** across the two plain runs, built-in compaction logged 29 harness errors, 25 trials with at least one request over 64K, and 2 failed compactions.
- **`context_compact` needs a host rebuild hook before shipping:** OpenClaw 2026.11.12 lacked an on-demand host API to rebuild the in-progress turn and did not expose token budgets on the Opus path (so `context_compact` was tested on GPT-6.2 Sol only). Ship deterministic folding immediately; turn on `context_compact` for Sol once your harness supports mid-turn context rebuilds.

Back to [all recipes](README.md) or [context-folding report](../benchmarks/2026-11-30-context-folding/report.md).
