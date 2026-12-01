/**
 * The metering proxy's OpenRouter Messages route, review-proven-bugs H4 (Claude Code on particle-1): POST
 * /<slot>/openrouter/v1/messages forwards Anthropic Messages requests to OpenRouter's /v1/messages for particle-ai/particle-1
 * only, pinned to Particle AI's endpoint, priced from its openrouter: price-table row and settled from the Anthropic-shaped
 * usage in the body or in the stream's message_start and message_delta events. Every other model is refused there before
 * anything is sent, and particle-1 is refused on the other OpenRouter routes. Keyless: the upstream is a fake on the loopback
 * that answers in the shapes OpenRouter's Messages endpoint returned on 2026-11-29, and every key is a placeholder.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BudgetRun, closeLedgers, ledgerStatus } from '../../runner/ledger/budget-ledger.ts';
import { canonicalLookup } from '../../runner/pricing/model-pricing.ts';
import { probeRequest } from '../../runner/cost/provider-probe.ts';
import { MeteringProxy, OPENROUTER_MESSAGES_MODELS, OPENROUTER_MODELS, type UsageLine } from '../../runner/proxy/metering-proxy.ts';

const MODEL = 'particle-ai/particle-1';
const CELL_MODEL = 'openrouter:' + MODEL;
const KEY = 'placeholder-openrouter-key';
const TOKEN = 'trial-token:m.' + '0123456789abcdef'.repeat(2);
const tmp = mkdtempSync(join(tmpdir(), 'openrouter-messages-'));

interface Seen { path: string; search: string; authorization: string | null; apiKey: string | null; body: Record<string, any> }
const seen: Seen[] = [];
let served = 'Particle AI';
let stopReason = 'end_turn';
const USAGE = { input_tokens: 330, output_tokens: 17, output_tokens_details: { thinking_tokens: 15 }, cache_creation_input_tokens: null, cache_read_input_tokens: 8960,
  cache_creation: null, service_tier: 'standard', cost: 0.000297396, is_byok: false };

const fake = Bun.serve({ port: 0, hostname: '127.0.0.1', async fetch(req) {
  const url = new URL(req.url);
  const body = await req.json() as Record<string, any>;
  seen.push({ path: url.pathname, search: url.search, authorization: req.headers.get('authorization'), apiKey: req.headers.get('x-api-key'), body });
  const message = { id: 'msg_fake' + seen.length, type: 'message', role: 'assistant', container: null, model: body.model, stop_details: null, stop_sequence: null };
  const content = [{ type: 'thinking', thinking: 'short', signature: '' }, { type: 'text', text: 'ok', citations: [] }];
  if (!body.stream) return Response.json({ ...message, content, stop_reason: stopReason, usage: USAGE, context_management: null, provider: served });
  const events: Array<Record<string, unknown>> = [
    { type: 'message_start', message: { ...message, content: [], stop_reason: null, usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: null }, provider: served } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '', citations: [] } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: USAGE, context_management: null },
    { type: 'message_stop' },
  ];
  const text = events.map((e) => 'event: ' + e.type + '\ndata: ' + JSON.stringify(e) + '\n\n').join('');
  return new Response(text, { headers: { 'content-type': 'text/event-stream' } });
} });
afterAll(() => { fake.stop(true); closeLedgers(); rmSync(tmp, { recursive: true, force: true }); });

let n = 0;
function proxyFor(models: string[] = [CELL_MODEL]) {
  const id = ++n;
  const lease = BudgetRun.openLease({ runId: 'openrouter-messages-' + id, leaseUsd: 1, ledgerPath: join(tmp, 'lease-' + id + '.sqlite') });
  const usageLog = join(tmp, 'usage-' + id + '.ndjson');
  const upstream = 'http://127.0.0.1:' + fake.port;
  const proxy = new MeteringProxy({ upstream: { openrouter: upstream, anthropic: upstream }, policy: { lease, env: { OPENROUTER_API_KEY: KEY, ANTHROPIC_API_KEY: 'placeholder-anthropic' }, usageLog, maxOutputTokens: 128_000 } });
  proxy.start();
  proxy.bind('m', 'trial-token:m', TOKEN, models);
  const before = seen.length;
  const post = (path: string, body: unknown) => fetch('http://127.0.0.1:' + proxy.port + path, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': TOKEN, 'anthropic-version': '2023-06-01' }, body: JSON.stringify(body) });
  const usage = (): UsageLine[] => { try { return readFileSync(usageLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  const committed = () => ledgerStatus({ ledgerPath: lease.ledgerPath, runId: lease.runId }).run!.committed_usd;
  return { proxy, post, usage, committed, seen: () => seen.slice(before) };
}
const ROUTE = '/m/openrouter/v1/messages';
const messages = (extra: Record<string, unknown> = {}) => ({ model: MODEL, max_tokens: 64, system: 'Answer briefly.', messages: [{ role: 'user', content: 'Say ok.' }], ...extra });
/** The Particle AI endpoint's row: uncached input $0.07, cache reads $0.03, output (thinking included) $0.50 per million tokens. */
const ROW_USD = (330 * 0.07 + 8960 * 0.03 + 17 * 0.5) / 1e6;
const PINNED = { only: ['particle-ai'], allow_fallbacks: false, max_price: { prompt: 0.07, completion: 0.5 } };

describe('OpenRouter Messages route for particle-1', () => {
  test('the price row and the pin: Particle AI endpoint only, on this route only', () => {
    expect(canonicalLookup(CELL_MODEL)).toMatchObject({ input: 0.07, output: 0.5, cache_read: 0.03 });
    expect(canonicalLookup(CELL_MODEL)?.cache_write).toBeUndefined();
    expect(OPENROUTER_MESSAGES_MODELS).toEqual({ [MODEL]: { only: 'particle-ai', served: 'Particle AI' } });
    expect(Object.hasOwn(OPENROUTER_MODELS, MODEL)).toBe(false);
  });

  test('a plain request: forwarded with the OpenRouter key and the pin, settled from the Anthropic usage at the row', async () => {
    const p = proxyFor();
    try {
      const res = await p.post(ROUTE + '?beta=true', messages());
      expect(res.status).toBe(200);
      expect((await res.json()).provider).toBe('Particle AI');
      const [s] = p.seen();
      expect(s).toMatchObject({ path: '/v1/messages', search: '?beta=true', authorization: 'Bearer ' + KEY, apiKey: null });
      expect(s!.body.provider).toEqual(PINNED);
      expect(s!.body.max_tokens).toBe(64);
      const [line] = p.usage();
      expect(line).toMatchObject({ key: 'trial-token:m', provider: 'openrouter', route: '/v1/messages', model: MODEL, outcome: 'forwarded', status: 200,
        input_tokens: 9290, output_tokens: 17, cached_tokens: 8960, charged_reservation: false, streamed: false, served_model: MODEL, served_provider: 'Particle AI',
        generation_id: 'msg_fake' + seen.length, openrouter_cost_usd: 0.000297396, finish_reason: 'end_turn', reasoning_tokens: 15 });
      expect(line!.actual_usd).toBeCloseTo(ROW_USD, 12);
      expect(line!.served_elsewhere).toBeUndefined();
      expect(p.committed()).toBeCloseTo(ROW_USD, 12);
    } finally { p.proxy.stop(); }
  });

  test('a streamed request: provider, id and model read from message_start, usage from message_delta', async () => {
    const p = proxyFor();
    try {
      const res = await p.post(ROUTE, messages({ stream: true }));
      expect(res.status).toBe(200);
      expect(await res.text()).toContain('message_stop');
      await p.proxy.finalize('trial-token:m');
      const [line] = p.usage();
      expect(line).toMatchObject({ outcome: 'forwarded', streamed: true, input_tokens: 9290, output_tokens: 17, cached_tokens: 8960, served_model: MODEL,
        served_provider: 'Particle AI', generation_id: 'msg_fake' + seen.length, charged_reservation: false, finish_reason: 'end_turn', reasoning_tokens: 15 });
      expect(line!.actual_usd).toBeCloseTo(ROW_USD, 12);
      expect(line!.served_elsewhere).toBeUndefined();
      expect(p.seen()[0]!.body.provider).toEqual(PINNED);
    } finally { p.proxy.stop(); }
  });

  test('an answer from another provider is served_elsewhere (HE-PROXY-009), streamed or not; a refusal stop is recorded', async () => {
    const p = proxyFor();
    served = 'Chutes';
    try {
      await p.post(ROUTE, messages());
      await p.post(ROUTE, messages({ stream: true }));
      await p.proxy.finalize('trial-token:m');
      expect(p.usage()).toHaveLength(2);
      for (const line of p.usage()) {
        expect(line).toMatchObject({ served_provider: 'Chutes', served_elsewhere: true });
        expect(line.reason).toContain('HE-PROXY-009 OpenRouter answered from Chutes, not the pinned Particle AI');
      }
      served = 'Particle AI';
      stopReason = 'refusal';
      await p.post(ROUTE, messages({ stream: true }));
      await p.proxy.finalize('trial-token:m');
      expect(p.usage()[2]).toMatchObject({ safety_stop: 'stop_reason:refusal', finish_reason: 'refusal' });
    } finally { served = 'Particle AI'; stopReason = 'end_turn'; p.proxy.stop(); }
  });

  test('no max_tokens gets the cap; more than the cap is refused before forwarding', async () => {
    const p = proxyFor();
    try {
      const { max_tokens: _, ...noLimit } = messages();
      expect((await p.post(ROUTE, noLimit)).status).toBe(200);
      expect(p.seen()[0]!.body.max_tokens).toBe(128_000);
      const over = await p.post(ROUTE, messages({ max_tokens: 128_001 }));
      expect(over.status).toBe(400);
      expect((await over.json()).error.message).toContain("requested 128001 output tokens, above this cell's cap of 128000");
      expect(p.seen()).toHaveLength(1);
    } finally { p.proxy.stop(); }
  });

  test('any other model, a variant suffix or a routing field is refused on this route (HE-PROXY-008), and particle-1 on chat completions', async () => {
    const p = proxyFor([CELL_MODEL, 'openrouter:deepseek/deepseek-v4.1-flash-1017']);
    try {
      const cases: Array<[string, Record<string, unknown>, string]> = [
        [ROUTE, messages({ model: 'deepseek/deepseek-v4.1-flash-1017' }), "the model deepseek/deepseek-v4.1-flash-1017 is not on the proxy's OpenRouter allowlist (particle-ai/particle-1)"],
        [ROUTE, messages({ model: 'anthropic/claude-opus-5-5' }), "the model anthropic/claude-opus-5-5 is not on the proxy's OpenRouter allowlist (particle-ai/particle-1)"],
        [ROUTE, messages({ model: 'claude-opus-5-5' }), "the model claude-opus-5-5 is not on the proxy's OpenRouter allowlist"],
        [ROUTE, messages({ model: MODEL + ':nitro' }), 'carries the variant suffix :nitro'],
        [ROUTE, messages({ models: [MODEL, 'anthropic/claude-opus-5-5'] }), 'the request sets models'],
        ['/m/openrouter/v1/chat/completions', { model: MODEL, messages: [{ role: 'user', content: 'Say ok.' }] }, "the model particle-ai/particle-1 is not on the proxy's OpenRouter allowlist"],
      ];
      for (const [route, body, why] of cases) {
        const res = await p.post(route, body);
        expect(res.status, JSON.stringify(body)).toBe(400);
        const message = (await res.json()).error.message as string;
        expect(message).toContain('HE-PROXY-008');
        expect(message).toContain(why);
      }
      expect(p.seen()).toEqual([]);
      const overridden = await p.post(ROUTE, messages({ provider: { only: ['chutes'], allow_fallbacks: true } }));
      expect(overridden.status).toBe(200);
      expect(p.seen()).toHaveLength(1);
      expect(p.seen()[0]!.body.provider).toEqual(PINNED);
      expect(p.usage().filter((u) => u.outcome === 'refused')).toHaveLength(cases.length);
      expect(p.committed()).toBeCloseTo(ROW_USD, 12);
    } finally { p.proxy.stop(); }
  });

  test("the launch preflight's provider check probes particle-1 on the Messages endpoint, pinned, and the DeepSeek pin on chat completions", () => {
    expect(probeRequest({ provider: 'openrouter', model: MODEL }, KEY)).toEqual({ url: 'https://openrouter.ai/api/v1/messages', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + KEY },
      body: { model: MODEL, messages: [{ role: 'user', content: 'Reply with OK.' }], max_tokens: 16, provider: PINNED } });
    expect(probeRequest({ provider: 'openrouter', model: 'deepseek/deepseek-v4.1-flash-1017' }, KEY).url).toBe('https://openrouter.ai/api/v1/chat/completions');
  });

  test('a slot bound to another model refuses particle-1, and the anthropic route has no price for it', async () => {
    const p = proxyFor(['anthropic:claude-opus-5-5']);
    try {
      const res = await p.post(ROUTE, messages());
      expect(res.status).toBe(403);
      expect((await res.json()).error.message).toContain("openrouter:particle-ai/particle-1 is not on slot m's model list");
      expect((await p.post('/m/anthropic/v1/messages', messages())).status).toBe(402);
      expect(p.seen()).toEqual([]);
    } finally { p.proxy.stop(); }
  });
});
