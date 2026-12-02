// harness-evals D1 arm A1: Context Folding with unfold(id), an eval-only OpenClaw context engine (internal-task).
// When OpenClaw's own budget check calls compact(), the next assemble() of the whole turn replaces the oldest tool results
// with short deterministic digests, each with an id, until the messages fit FOLD_TARGET of the room the prompt budget
// compact() was given leaves them (the budget less the system prompt and tools, which is compact()'s token count less
// the messages). Results of the last KEEP tool-calling steps stay whole. unfold(id) returns a folded
// result in full (capped). No model calls. When the last fold folded nothing or left the messages over that room, the
// next compact() hands over to OpenClaw's own compaction (a pre-turn assemble with no messages, which OpenClaw makes at
// the start of every attempt, does not clear that). Settings come from plugins.entries.he-fold.config. Every compact,
// fold and unfold appends one line to its log.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { delegateCompactionToRuntime } from 'openclaw/plugin-sdk/core';
const ID = 'he-fold';
let LOG = process.env.HE_CONTEXT_LOG ?? '/logs/agent/he-context.jsonl';
let TARGET = 0.5;
let KEEP = 2;
let UNFOLD_CAP = 12000;
let DIR = process.env.HE_FOLD_DIR ?? '/tmp/he-fold';
const MIN_CHARS = 600;
const log = (o) => { try { appendFileSync(LOG, JSON.stringify({ at: Date.now() / 1000, engine: ID, ...o }) + '\n'); } catch {} };
const text = (m) => typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '');
const tokens = (ms) => Math.ceil(ms.reduce((n, m) => n + text(m).length, 0) / 4);
const S = globalThis.__heFold ??= { store: new Map(), next: 1, pending: null, fellShort: false };
function bodyOf(m) {
  if (typeof m.content === 'string') return m.content;
  return (m.content ?? []).map((c) => c.type === 'text' ? c.text : '[' + c.type + ']').join('\n');
}
function digest(id, m, body) {
  const lines = body.split('\n');
  const first = lines[0].slice(0, 160), last = lines.length > 1 ? lines[lines.length - 1].slice(-160) : '';
  return '[folded ' + id + ': output of ' + (m.toolName ?? 'tool') + (m.isError ? ' (error)' : '') + ', ' + body.length + ' chars, ' + lines.length + ' lines. First line: ' + JSON.stringify(first) + (last ? '. Last line: ' + JSON.stringify(last) : '') + '. Call unfold with id "' + id + '" to read it in full.]';
}
function apply(messages) {
  return messages.map((m) => {
    const f = m.role === 'toolResult' ? S.store.get(m.toolCallId) : undefined;
    return f ? { ...m, content: [{ type: 'text', text: f.digest }] } : m;
  });
}
function recentCalls(messages) {
  const steps = messages.filter((m) => m.role === 'assistant' && Array.isArray(m.content) && m.content.some((c) => c.type === 'toolCall'));
  return new Set(steps.slice(-KEEP).flatMap((m) => m.content.filter((c) => c.type === 'toolCall').map((c) => c.id)));
}
function fold(messages, { currentTokenCount, tokenBudget }) {
  const keep = recentCalls(messages);
  const before = tokens(apply(messages));
  const room = tokenBudget - Math.max(0, currentTokenCount - before);
  const need = Math.max(1, before - Math.floor(TARGET * Math.max(0, room)));
  let n = 0;
  for (const m of messages) {
    if (before - tokens(apply(messages)) >= need) break;
    if (m.role !== 'toolResult' || S.store.has(m.toolCallId) || keep.has(m.toolCallId)) continue;
    const body = bodyOf(m);
    if (body.length < MIN_CHARS) continue;
    const id = 'f' + S.next++;
    mkdirSync(DIR, { recursive: true });
    writeFileSync(join(DIR, id + '.txt'), body, { flag: 'wx' });
    S.store.set(m.toolCallId, { id, digest: digest(id, m, body) });
    n++;
  }
  const out = apply(messages);
  const after = tokens(out);
  S.fellShort = n === 0 || after > room;
  log({ ev: 'fold', folded_now: n, folded_total: S.store.size, tokens_before: before, tokens_after: after, need, room, short: before - after < need, over_room: after > room });
  return out;
}
export default {
  id: ID, name: 'harness-evals context folding', description: 'D1 arm A1: fold old tool results into digests with unfold(id).', kind: 'context-engine',
  register(api) {
    const c = api.pluginConfig ?? {};
    LOG = c.log ?? LOG; DIR = c.dir ?? DIR; TARGET = c.target ?? TARGET; KEEP = c.keep ?? KEEP; UNFOLD_CAP = c.unfoldCap ?? UNFOLD_CAP;
    api.registerContextEngine(ID, () => ({
      info: { id: ID, name: 'harness-evals context folding', ownsCompaction: true, transcriptSemantics: { currentTurnFence: 'before-current-turn-entry-v1', turnAdvancementIdempotency: 'atomic-idempotent-v1' } },
      async ingest() { return { ingested: true }; },
      async assemble({ messages }) {
        const ms = Array.isArray(messages) ? messages : [];
        let out;
        if (S.pending !== null && ms.length) { out = fold(ms, S.pending); S.pending = null; }
        else out = apply(ms);
        return { messages: out, estimatedTokens: tokens(out) };
      },
      async compact(params) {
        const { currentTokenCount, tokenBudget, force } = params;
        const known = typeof currentTokenCount === 'number' && typeof tokenBudget === 'number' && tokenBudget > 0;
        if (S.fellShort || !known) {
          log({ ev: 'compact', path: 'runtime_fallback', reason: known ? 'fold fell short' : 'no budget', currentTokenCount, tokenBudget, force });
          S.fellShort = false;
          return await delegateCompactionToRuntime(params);
        }
        S.pending = { currentTokenCount, tokenBudget };
        log({ ev: 'compact', path: 'fold', currentTokenCount, tokenBudget, force });
        return { ok: true, compacted: true, result: { tokensBefore: currentTokenCount } };
      },
      async commitTurn() { return { status: 'committed' }; },
    }));
    api.registerTool({
      name: 'unfold',
      catalogMode: 'direct-only',
      description: 'Read in full a tool output that was folded to save context. Folded outputs say [folded <id>: ...]; pass that id.',
      parameters: { type: 'object', properties: { id: { type: 'string', description: 'The id from the [folded <id>: ...] note, for example f3' } }, required: ['id'], additionalProperties: false },
      async execute(_id, params) {
        const id = String(params?.id ?? '');
        let f = null;
        if (/^f\d+$/.test(id)) { try { f = { id, body: readFileSync(join(DIR, id + '.txt'), 'utf8') }; } catch {} }
        log({ ev: 'unfold', id, found: Boolean(f), chars: f?.body.length ?? 0 });
        if (!f) return { content: [{ type: 'text', text: 'No folded output has id ' + JSON.stringify(params?.id) + '.' }] };
        const body = f.body.length > UNFOLD_CAP ? f.body.slice(0, UNFOLD_CAP) + '\n[unfold cut this output at ' + UNFOLD_CAP + ' of ' + f.body.length + ' chars]' : f.body;
        return { content: [{ type: 'text', text: body }] };
      },
    });
  },
};
