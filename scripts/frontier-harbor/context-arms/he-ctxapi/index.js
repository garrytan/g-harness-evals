// harness-evals D1 arm A2: a model-driven Context API with an 85% budget cue, an eval-only OpenClaw context engine
// (internal-task). Once the prompt passes cueAt (0.85) of the budget, every tool result gets a one-line cue. The prompt is
// read at every assemble() that carries a token budget: the budget less the room OpenClaw leaves the messages, plus the
// messages assemble() is given (none when OpenClaw holds the current turn back, all of them when it does not). OpenClaw's
// Anthropic path gives assemble() no budget; there the prompt is margin x (the messages + overhead), on the scale of
// OpenClaw's own estimate, where overhead (system prompt and tools, 17500 to start: chars / 4 of the first Opus pilot
// requests) is re-learned at every compact() from OpenClaw's token count less the last messages seen. The model
// may call context_compact(summary, keep_recent): the next step clears all but its keep_recent newest tool outputs and
// puts its summary in their place. If the model never calls it, OpenClaw's own compaction runs at the limit, as in the
// plain arm. When assemble() is given the current turn (it holds the context_compact result), the compaction applies
// there, and with no budget it applies at the next assemble() that has messages. When OpenClaw holds the turn back, there is no engine call to re-assemble it on demand, so a staged compaction
// makes the next step's pre-turn view over budget for one budget check; that check runs before the request is sent, and
// recovery then calls compact() and assemble() with the whole turn. Settings come from plugins.entries.he-ctxapi.config.
// Every cue, call, application and fallback appends a line to its log.
import { appendFileSync } from 'node:fs';
import { delegateCompactionToRuntime } from 'openclaw/plugin-sdk/core';
const ID = 'he-ctxapi';
let LOG = process.env.HE_CONTEXT_LOG ?? '/logs/agent/he-context.jsonl';
let BUDGET = Number(process.env.HE_BUDGET_TOKENS ?? 0);
let CUE_AT = 0.85;
let MARGIN = 1.2;
const log = (o) => { try { appendFileSync(LOG, JSON.stringify({ at: Date.now() / 1000, engine: ID, ...o }) + '\n'); } catch {} };
const text = (m) => typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '');
const tokens = (ms) => Math.ceil(ms.reduce((n, m) => n + text(m).length, 0) / 4);
const S = globalThis.__heCtxApi ??= { cleared: new Map(), staged: null, forcing: false, applying: false, used: 0, cueing: false, cues: 0, calls: 0, overhead: 17500, lastMsgs: 0, estimated: false };
function apply(messages) {
  return messages.map((m) => m.role === 'toolResult' && S.cleared.has(m.toolCallId) ? { ...m, content: [{ type: 'text', text: S.cleared.get(m.toolCallId) }] } : m);
}
function compactNow(messages, via) {
  const { summary, keep } = S.staged;
  const open = messages.filter((m) => m.role === 'toolResult' && !S.cleared.has(m.toolCallId));
  const drop = open.slice(0, Math.max(0, open.length - keep));
  const before = tokens(apply(messages));
  drop.forEach((m, i) => S.cleared.set(m.toolCallId, i === 0 ? '[context_compact: your summary of the cleared tool outputs]\n' + summary : '[cleared by context_compact]'));
  const out = apply(messages);
  log({ ev: 'applied', via, cleared_now: drop.length, cleared_total: S.cleared.size, keep, summary_chars: summary.length, tokens_before: before, tokens_after: tokens(out) });
  S.staged = null;
  return out;
}
export default {
  id: ID, name: 'harness-evals context API', description: 'D1 arm A2: model-driven context_compact with an 85% budget cue.', kind: 'context-engine',
  register(api) {
    const c = api.pluginConfig ?? {};
    LOG = c.log ?? LOG; BUDGET = c.budget ?? BUDGET; CUE_AT = c.cueAt ?? CUE_AT; MARGIN = c.margin ?? MARGIN; if (typeof c.overhead === 'number') S.overhead = c.overhead;
    api.registerContextEngine(ID, () => ({
      info: { id: ID, name: 'harness-evals context API', ownsCompaction: true, transcriptSemantics: { currentTurnFence: 'before-current-turn-entry-v1', turnAdvancementIdempotency: 'atomic-idempotent-v1' } },
      async ingest() { return { ingested: true }; },
      async assemble({ messages, tokenBudget }) {
        const ms = Array.isArray(messages) ? messages : [];
        const host = typeof tokenBudget === 'number';
        if (BUDGET > 0 && (host || ms.length)) {
          if (host) S.used = Math.max(0, BUDGET - tokenBudget + tokens(apply(ms)));
          else { S.lastMsgs = tokens(apply(ms)); S.used = Math.round(MARGIN * (S.lastMsgs + S.overhead)); }
          S.estimated = !host;
          const was = S.cueing;
          S.cueing = S.used >= BUDGET * CUE_AT;
          if (S.cueing !== was) log({ ev: 'cueing', on: S.cueing, used: S.used, source: host ? 'host' : 'estimate', room: host ? tokenBudget : null, overhead: host ? null : S.overhead, messages: ms.length });
        }
        if (host && BUDGET > 0) {
          if (ms.length === 0 && S.staged && !S.forcing) {
            S.forcing = true;
            log({ ev: 'force', used: S.used });
            return { messages: [{ role: 'user', content: 'context_compact pending. '.repeat(Math.ceil(BUDGET / 4)), timestamp: Date.now() }], estimatedTokens: BUDGET * 2 };
          }
        }
        const inTurn = S.staged && ms.some((m) => m.role === 'toolResult' && m.toolCallId === S.staged.callId);
        if (ms.length && S.staged && (S.applying || inTurn || !host)) { S.applying = false; S.forcing = false; const out = compactNow(ms, inTurn ? 'in_turn' : host ? 'budget_check' : 'no_budget'); return { messages: out, estimatedTokens: tokens(out) }; }
        const out = apply(ms);
        return { messages: out, estimatedTokens: tokens(out) };
      },
      async compact(params) {
        if (S.estimated && S.lastMsgs > 0 && typeof params.currentTokenCount === 'number') {
          S.overhead = Math.min(BUDGET, Math.max(0, Math.round(params.currentTokenCount / MARGIN - S.lastMsgs)));
          log({ ev: 'calibrate', overhead: S.overhead, currentTokenCount: params.currentTokenCount, messages_tokens: S.lastMsgs });
        }
        if (S.staged) { S.applying = true; log({ ev: 'compact', path: 'model', currentTokenCount: params.currentTokenCount }); return { ok: true, compacted: true, result: { tokensBefore: params.currentTokenCount } }; }
        log({ ev: 'compact', path: 'runtime_fallback', currentTokenCount: params.currentTokenCount });
        return await delegateCompactionToRuntime(params);
      },
      async commitTurn() { return { status: 'committed' }; },
    }));
    api.registerAgentToolResultMiddleware(async (event) => {
      if (!S.cueing || event.toolName === 'context_compact') return undefined;
      S.cues++;
      const pct = Math.round((100 * S.used) / BUDGET);
      log({ ev: 'cue', pct, tool: event.toolName });
      const cue = '[context budget: about ' + pct + '% of ' + BUDGET + ' tokens used. You can call context_compact to replace older tool outputs with your own summary now; at 100% OpenClaw compacts the history itself.]';
      const result = event.result ?? { content: [], details: {} };
      return { result: { ...result, content: [...(Array.isArray(result.content) ? result.content : []), { type: 'text', text: cue }] } };
    }, { runtimes: ['openclaw'] });
    api.registerTool({
      name: 'context_compact',
      catalogMode: 'direct-only',
      description: 'Free context space: clear all but your keep_recent newest tool outputs and keep your own summary of them instead. Write down every fact you still need (file paths, errors, findings, what is left to do).',
      parameters: { type: 'object', properties: { summary: { type: 'string', description: 'Your summary of the tool outputs being cleared' }, keep_recent: { type: 'integer', minimum: 1, maximum: 10, description: 'How many of the newest tool outputs to keep whole (default 3)' } }, required: ['summary'], additionalProperties: false },
      async execute(callId, params) {
        const summary = String(params?.summary ?? '').slice(0, 8000);
        const keep = Math.min(10, Math.max(1, Number(params?.keep_recent ?? 3) || 3));
        S.calls++;
        S.staged = { summary, keep, callId };
        log({ ev: 'call', n: S.calls, keep, summary_chars: summary.length, used: S.used });
        return { content: [{ type: 'text', text: 'Compaction staged. It applies before your next step; outputs older than your ' + keep + ' newest will be cleared.' }] };
      },
    });
  },
};
