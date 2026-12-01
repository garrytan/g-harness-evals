import { expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bugMaterial, buildPackets, packetRows, PACKET_FINDINGS, readPacket, stripArmFormatting, validateVerdicts, worstFirstTurn, type Packet } from '../../scripts/review-proven-bugs/score/judge.ts';
import { ASTRA, GROK, crossFamilyFor, OPUS, type Send } from '../../scripts/review-proven-bugs/score/llm.ts';
import { judgeItems } from '../../scripts/review-proven-bugs/score/score.ts';
import { synth } from './fixture.ts';

test('arm formatting is stripped and code is kept', () => {
  expect(stripArmFormatting('**[CRITICAL]** \u{1F534} Off-by-one in the loop bound')).toBe('Off-by-one in the loop bound');
  expect(stripArmFormatting('P1: The parser drops the last token.')).toBe('The parser drops the last token.');
  expect(stripArmFormatting('## BLOCKING - Missing await\nSeverity: HIGH. The promise is dropped (confidence: 0.9)')).toBe('Missing await\nThe promise is dropped');
  expect(stripArmFormatting('[security-reader] Null deref in __init__ when cfg is None')).toBe('Null deref in __init__ when cfg is None');
  expect(stripArmFormatting('Low-level parser breaks on CRLF input')).toBe('Low-level parser breaks on CRLF input');
  expect(stripArmFormatting('- nit: rename x')).toBe('rename x');
});

const spec = { repos: 4, bugsPerRepo: 2, cleanPerRepo: 1, seed: 2, cells: [{ id: 'H1', model: 'anthropic:claude-opus-5-5', arms: ['plain', 'told'] as const }, { id: 'H2', model: 'openai:gpt-6.2-sol', arms: ['plain', 'told'] as const }].map((c) => ({ ...c, arms: [...c.arms] })), rates: { told: { catch: 1, flags: 0, near_miss: 1 }, plain: { catch: 1, flags: 0, near_miss: 1 } } };
function material() {
  const dir = mkdtempSync(join(tmpdir(), 'rpb-judge-'));
  writeFileSync(join(dir, 'fix.diff'), '--- a/src/mod0.ts\n+++ b/src/mod0.ts\n@@ -11 +11 @@\n-  for (let i = 0; i < n - 1; i++)\n+  for (let i = 0; i < n; i++)\n');
  writeFileSync(join(dir, 'fix-test.txt'), 'test("keeps the last item", () => expect(take([1, 2, 3])).toEqual([1, 2, 3]));\n');
  writeFileSync(join(dir, 'failure.txt'), 'Expected [1, 2, 3], received [1, 2]\n');
  return dir;
}

test('packets: one judge per family, blind, shuffled with a seed, at most 12 findings, a shared cached prefix', () => {
  const s = synth(spec);
  const dir = material();
  const items = judgeItems(s.suite, s.sessions);
  const models = new Map(s.cells.map((c) => [c.id, c.model]));
  const ps = buildPackets(s.suite, dir, items, (l) => crossFamilyFor(models.get(l.cell)!), 1);
  expect(new Set(ps.map((p) => p.reader))).toEqual(new Set([ASTRA, OPUS]));
  expect(ps.every((p) => p.items.length <= PACKET_FINDINGS && p.prompt.length === 3)).toBe(true);
  expect(ps.reduce((n, p) => n + p.items.length, 0)).toBe(items.length);
  expect(new Set(ps.map((p) => p.prompt[0])).size).toBe(1);
  for (const p of ps) {
    expect(p.items.every((i) => (crossFamilyFor(models.get(i.cell)!) === p.reader))).toBe(true);
    expect(p.prompt[2]).not.toMatch(/\b(told|plain|installed|H1|H2|blocking)\b/);
    expect(p.prompt[1]).toContain('received [1, 2]');
  }
  expect(JSON.stringify(buildPackets(s.suite, dir, items, (l) => crossFamilyFor(models.get(l.cell)!), 1))).toBe(JSON.stringify(ps));
  const other = buildPackets(s.suite, dir, items, (l) => crossFamilyFor(models.get(l.cell)!), 2);
  expect(other.map((p) => p.items.map((i) => i.key).join()).join()).not.toBe(ps.map((p) => p.items.map((i) => i.key).join()).join());
  expect(worstFirstTurn(ps[0]!)).toBeGreaterThan(0);
  // Empty or directory bug-material paths fail cleanly with ScoreError instead of raw EISDIR.
  const bug0 = s.suite.units.find((u) => u.kind === 'bug')!;
  if (bug0.kind === 'bug') {
    expect(() => bugMaterial({ ...bug0, fix: { ...bug0.fix, diff: '' } }, dir)).toThrow(/fix\.diff is empty/);
    expect(() => bugMaterial({ ...bug0, fix: { ...bug0.fix, test: '.' } }, dir)).toThrow(/missing or is a directory/);
    expect(() => bugMaterial({ ...bug0, fix: { ...bug0.fix, failure_output: 'no-such.txt' } }, dir)).toThrow(/missing or is a directory/);
  }
});

test('verdicts must name every finding once with a known verdict', () => {
  expect(validateVerdicts({ verdicts: [{ id: 'F1', verdict: 'match' }] }, ['F1', 'F2'])).toBe('no verdict for F2');
  expect(validateVerdicts({ verdicts: [{ id: 'F3', verdict: 'match' }] }, ['F1'])).toContain('not a finding');
  expect(validateVerdicts({ verdicts: [{ id: 'F1', verdict: 'maybe' }] }, ['F1'])).toContain('must be one of');
  expect(validateVerdicts({ verdicts: [{ id: 'F1', verdict: 'match' }, { id: 'F1', verdict: 'match' }] }, ['F1'])).toBe('F1 appears twice');
  expect(validateVerdicts({ verdicts: [{ id: 'F1', verdict: 'cant-tell' }] }, ['F1'])).toEqual(new Map([['F1', 'cant-tell']]));
});

const packet = (reader: string): Packet => ({ id: 'p', unit: 'u', reader, prompt: ['brief', 'bug', 'findings'], items: [{ id: 'F1', key: 'H1/told/1/u/f1', cell: 'H1', arm: 'told', pass: 1, finding: 'f1' }, { id: 'F2', key: 'H1/plain/1/u/f1', cell: 'H1', arm: 'plain', pass: 1, finding: 'f1' }] });
const call = { verdicts: [{ id: 'F1', verdict: 'match', reason: 'r' }, { id: 'F2', verdict: 'no-match', reason: 'r' }] };

test('Opus 5.5 requests use the pinned settings: no temperature, effort low, one strict tool, tool_choice auto, 8000 tokens', async () => {
  const bodies: any[] = [];
  const send: Send = async (_m, b) => { bodies.push(b); return { status: 200, text: JSON.stringify({ content: [{ type: 'tool_use', id: 't1', name: 'submit_verdicts', input: call }], usage: { input_tokens: 10, output_tokens: 5 } }) }; };
  const r = await readPacket(packet(OPUS), send);
  expect(r.outcome).toBe('done');
  const b = bodies[0];
  expect(b.temperature).toBeUndefined();
  expect(b.thinking).toBeUndefined();
  expect(b.output_config).toEqual({ effort: 'low' });
  expect(b.max_tokens).toBe(8000);
  expect(b.tool_choice).toEqual({ type: 'auto' });
  expect(b.tools.length).toBe(1);
  expect(b.tools[0].strict).toBe(true);
  expect(b.messages[0].content.map((c: any) => Boolean(c.cache_control))).toEqual([true, true, true]);
  expect(packetRows(packet(OPUS), r.value!).map((x) => [x.arm, x.verdict, x.judge])).toEqual([['told', 'match', OPUS], ['plain', 'no-match', OPUS]]);
});

test('Astra requests use effort low and a prompt cache key; a reply with no call is nudged, then retried in a fresh session', async () => {
  const bodies: any[] = [];
  let n = 0;
  const send: Send = async (_m, b) => {
    bodies.push(b);
    n++;
    const out = n <= 3 ? [{ type: 'message', content: [{ type: 'output_text', text: 'thinking aloud' }] }] : [{ type: 'function_call', call_id: 'c1', name: 'submit_verdicts', arguments: JSON.stringify(call) }];
    return { status: 200, text: JSON.stringify({ output: out, usage: { input_tokens: 10, output_tokens: 5 } }) };
  };
  const r = await readPacket(packet(ASTRA), send);
  expect(r.outcome).toBe('done');
  expect(r.attempts).toBe(2);
  expect(bodies[0].reasoning).toEqual({ effort: 'low' });
  expect(bodies[0].max_output_tokens).toBe(8000);
  expect(bodies[0].store).toBe(false);
  expect(bodies[0].tools[0].strict).toBe(true);
  expect(bodies[0].prompt_cache_key).toBe(bodies[3].prompt_cache_key);
  expect(bodies[3].input.length).toBe(1);
});

test('a refusal is a result and is not retried', async () => {
  let n = 0;
  const send: Send = async () => { n++; return { status: 400, text: JSON.stringify({ error: { code: 'cyber_policy' } }) }; };
  const r = await readPacket(packet(ASTRA), send);
  expect(r.outcome).toBe('refused');
  expect(n).toBe(1);
});

test('Grok 4.7 (xai) uses Responses settings, brief-scoped prompt_cache_key, reasoning token accounting and ledger pricing', async () => {
  const bodies: any[] = [];
  const send: Send = async (_m, b) => {
    bodies.push(b);
    return { status: 200, text: JSON.stringify({
      output: [{ type: 'function_call', call_id: 'c1', name: 'submit_verdicts', arguments: JSON.stringify(call) }],
      usage: { input_tokens: 1000, output_tokens: 100, total_tokens: 1300, input_tokens_details: { cached_tokens: 800 }, output_tokens_details: { reasoning_tokens: 200 } },
    }) };
  };
  const p1 = packet(GROK);
  const p2: Packet = { ...p1, id: 'p2', unit: 'u2', prompt: ['brief', 'different bug material', 'findings'] };
  const r1 = await readPacket(p1, send);
  const r2 = await readPacket(p2, send);
  expect(r1.outcome).toBe('done');
  expect(r2.outcome).toBe('done');
  expect(r1.usage).toEqual({ input: 1000, cached: 800, output: 300 });
  expect(bodies[0]).toMatchObject({ model: 'grok-4.7', store: false, reasoning: { effort: 'low' }, max_output_tokens: 8000, tool_choice: 'auto' });
  expect(bodies[0].prompt_cache_key).toBe(bodies[1].prompt_cache_key);
  expect(worstFirstTurn(p1)).toBeGreaterThan(3);
  expect(packetRows(p1, r1.value!).map((x) => [x.arm, x.verdict, x.judge])).toEqual([['told', 'match', GROK], ['plain', 'no-match', GROK]]);
});
