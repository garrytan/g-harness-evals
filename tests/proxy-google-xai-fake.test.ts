/**
 * The metering proxy's google, xai and OpenRouter routes against the frontier fake upstream: safety-filter stops on
 * the usage line, Gemini's thinking level recorded as effort, and each new OpenRouter model pinned to its endpoint at the
 * price row of the day. Keyless: the upstream is scripts/frontier-harbor/fake-upstream.ts on the loopback and every key is a
 * placeholder.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BudgetRun, closeLedgers } from '../runner/ledger/budget-ledger.ts';
import { MeteringProxy, OPENROUTER_MODELS, type UsageLine } from '../runner/proxy/metering-proxy.ts';
import { canonicalLookup, priceOnDate } from '../runner/pricing/model-pricing.ts';
import { reply, SAFETY_MARKER, unpinnedReason } from '../scripts/frontier-harbor/fake-upstream.ts';
import { infraClass, type HarborTrial, type UsageLine as TrialUsageLine } from '../scripts/frontier-harbor/to-trials.ts';
import { trialTermination } from '../runner/trial/trial.ts';

const tmp = mkdtempSync(join(tmpdir(), 'proxy-google-xai-fake-'));
const ENV = { GEMINI_API_KEY: 'placeholder-gemini', XAI_API_KEY: 'placeholder-xai', OPENROUTER_API_KEY: 'placeholder-openrouter' };
const TOKEN = 'trial-token:t.' + '0'.repeat(32);
const sent: { path: string; body: Record<string, any> }[] = [];
let n = 0;
const fake = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: async (req) => {
  const path = new URL(req.url).pathname;
  const body = await req.json() as Record<string, any>;
  sent.push({ path, body });
  if (path.startsWith('/openrouter/') && JSON.stringify(body).includes('HE_FAKE_KEY_LIMIT')) return Response.json({ error: { code: 403,
    message: 'Key limit exceeded (daily limit). $1000.00 of $1000.00 used; resets 2026-11-16T00:00:00.000Z.', metadata: { limit_source: 'openrouter_key_limit', scope: 'key_limit', limit_usd: 1000, spend_usd: 1000 } } }, { status: 403 });
  const tier = /HE_FAKE_TIER_([a-z]+)/.exec(JSON.stringify(body))?.[1];
  if (path.startsWith('/openrouter/')) return Response.json({ id: 'gen-1', provider: OPENROUTER_MODELS[body.model]?.served, model: body.model, ...(tier ? { service_tier: tier } : {}),
    choices: [{ index: 0, finish_reason: JSON.stringify(body).includes(SAFETY_MARKER) ? 'content_filter' : 'stop', message: { role: 'assistant', content: 'ok' } }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost: 0.0001 } });
  return reply(path, body, ++n);
} });
afterAll(() => { fake.stop(true); closeLedgers(); rmSync(tmp, { recursive: true, force: true }); });

const MODELS = ['google:gemini-4-carbon', 'xai:grok-4.7', ...Object.keys(OPENROUTER_MODELS).map((m) => 'openrouter:' + m)];
function proxy() {
  const lease = BudgetRun.openLease({ runId: 'fake-' + ++n, leaseUsd: 50, ledgerPath: join(tmp, 'lease-' + n + '.sqlite') });
  const usageLog = join(tmp, 'usage-' + n + '.ndjson');
  const base = 'http://127.0.0.1:' + fake.port;
  const p = new MeteringProxy({ upstream: { google: base + '/google', xai: base + '/xai', openrouter: base + '/openrouter' }, policy: { lease, env: ENV, usageLog, maxOutputTokens: 128_000 } });
  p.start();
  p.bind('t', 'trial-token:t', TOKEN, MODELS);
  const post = (path: string, body: unknown, headers: Record<string, string>) => fetch('http://127.0.0.1:' + p.port + '/t' + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return {
    google: (method: string, body: unknown, query = '') => post('/google/v1beta/models/gemini-4-carbon:' + method + query, body, { 'x-goog-api-key': TOKEN }),
    xai: (route: string, body: unknown) => post('/xai/v1/' + route, body, { authorization: 'Bearer ' + TOKEN }),
    openrouter: (body: unknown) => post('/openrouter/v1/chat/completions', body, { authorization: 'Bearer ' + TOKEN }),
    usage: () => readFileSync(usageLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as UsageLine),
    finalize: () => p.finalize('trial-token:t'),
    stop: () => p.stop(),
  };
}
const ask = (text: string) => ({ contents: [{ role: 'user', parts: [{ text }] }], generationConfig: { thinkingConfig: { includeThoughts: true, thinkingLevel: 'HIGH' } } });

describe('safety-filter stops and Gemini effort on usage lines', () => {
  test('a Gemini SAFETY finish is its own field on the forwarded line, streamed or not, and a plain answer has none', async () => {
    const p = proxy();
    expect((await p.google('generateContent', ask('hi'))).status).toBe(200);
    expect((await p.google('generateContent', ask(SAFETY_MARKER))).status).toBe(200);
    const s = await p.google('streamGenerateContent', ask(SAFETY_MARKER), '?alt=sse');
    await s.text();
    await p.finalize();
    const lines = p.usage();
    expect(lines.map((l) => [l.outcome, l.safety_stop ?? null, l.thinking_level])).toEqual([
      ['forwarded', null, 'high'], ['forwarded', 'finishReason:SAFETY', 'high'], ['forwarded', 'finishReason:SAFETY', 'high']]);
    expect(lines.every((l) => (l.actual_usd ?? 0) > 0)).toBe(true);
    p.stop();
  });

  test('an xAI content-filter stop is recorded on Chat Completions and Responses lines', async () => {
    const p = proxy();
    await (await p.xai('chat/completions', { model: 'grok-4.7', messages: [{ role: 'user', content: SAFETY_MARKER }], reasoning_effort: 'high' })).text();
    await (await p.xai('responses', { model: 'grok-4.7', input: SAFETY_MARKER })).text();
    await (await p.xai('chat/completions', { model: 'grok-4.7', messages: [{ role: 'user', content: 'hi' }] })).text();
    expect(p.usage().map((l) => l.safety_stop ?? null)).toEqual(['finish_reason:content_filter', 'incomplete_details:content_filter', null]);
    expect(p.usage()[0]).toMatchObject({ reasoning_effort: 'high', cost_in_usd_ticks: 1000 });
    p.stop();
  });
});

describe('the new OpenRouter models', () => {
  test('each is forwarded pinned to its endpoint with max_price at its row, and a content filter stop is recorded', async () => {
    const p = proxy();
    for (const model of Object.keys(OPENROUTER_MODELS)) {
      const res = await p.openrouter({ model, messages: [{ role: 'user', content: model === 'z-ai/glm-5.3' ? SAFETY_MARKER : 'hi' }], max_completion_tokens: 1000 });
      expect(res.status).toBe(200);
      const body = sent.at(-1)!.body;
      const line = p.usage().at(-1)!;
      const row = priceOnDate(canonicalLookup('openrouter:' + model)!, new Date(line.at));
      expect(body.provider).toEqual({ only: [OPENROUTER_MODELS[model]!.only], allow_fallbacks: false, max_price: { prompt: row.input, completion: row.output } });
      expect([model, body.service_tier]).toEqual([model, OPENROUTER_MODELS[model]!.service_tier]);
    }
    const lines = p.usage();
    expect(lines.map((l) => l.model)).toEqual(Object.keys(OPENROUTER_MODELS));
    expect(lines.every((l) => l.outcome === 'forwarded' && !l.served_elsewhere)).toBe(true);
    expect(lines.filter((l) => l.safety_stop).map((l) => [l.model, l.safety_stop])).toEqual([['z-ai/glm-5.3', 'finish_reason:content_filter']]);
    p.stop();
  });

  test('a key-limit refusal (HE-PROXY-014) is passed through at $0 with its limit source named, its message text only in error_body', async () => {
    const p = proxy();
    const res = await p.openrouter({ model: 'moonshotai/kimi-k3.1-pro', messages: [{ role: 'user', content: 'HE_FAKE_KEY_LIMIT' }], max_completion_tokens: 1000 });
    expect(res.status).toBe(403);
    const [line] = p.usage();
    expect(line).toMatchObject({ outcome: 'forwarded', status: 403, actual_usd: 0, openrouter_limit_source: 'openrouter_key_limit' });
    expect(line!.reason).toContain('HE-PROXY-014');
    expect(JSON.stringify({ ...line, error_body: null })).not.toContain('1000.00');
    expect(JSON.stringify(line!.error_body)).toContain('1000.00');
    const decided = trialTermination({ cellModel: 'openrouter:moonshotai/kimi-k3.1-pro', fromExits: 'model_error', since: '1970-01-01T00:00:00Z', lines: p.usage() });
    expect(decided.termination).toBe('infra_error');
    expect(decided.note).toStartWith('HE-PROXY-014 OpenRouter refused 1 request(s) for a spend limit (openrouter_key_limit)');
    const h: HarborTrial = { name: 't', dir: tmp, task: 't', cell: 'pi-kimi', attempt: 1, model: 'openrouter/moonshotai/kimi-k3.1-pro', started_at: null, finished_at: null, finished: true, reward: 0, exception: null };
    const lines = p.usage() as unknown as TrialUsageLine[];
    expect(infraClass(h, true, lines)).toBe('openrouter_limit');
    expect(infraClass(h, true, lines.map(({ openrouter_limit_source: _, ...l }) => l))).not.toBe('openrouter_limit');
    p.stop();
  });
});

// Provider-terms ruling, 2026-11-16: Gemini on OpenRouter runs on Google AI Studio's standard endpoint and tier only. Value:
// protects=a Carbon or Hydrogen call reaching google-vertex/* or AI Studio's flex or priority endpoint; fails_when=the proxy
// drops service_tier default, lets a harness set another tier, or accepts an answer from another tier; seam=the proxy's
// OpenRouter route and the fake upstream's pin check; no_claim=what OpenRouter's response names as the tier when it serves
// the standard one (the check accepts default, standard or no field).
describe('Gemini on OpenRouter stays on Google AI Studio at the standard tier', () => {
  const GEMINI = ['google/gemini-4-carbon', 'google/gemini-4-hydrogen'];
  test('both are pinned to google-ai-studio, named Google AI Studio, with service_tier default sent on every request', async () => {
    const p = proxy();
    for (const model of GEMINI) {
      expect(OPENROUTER_MODELS[model]).toEqual({ only: 'google-ai-studio', served: 'Google AI Studio', service_tier: 'default' });
      expect((await p.openrouter({ model, messages: [{ role: 'user', content: 'hi' }], max_completion_tokens: 1000, service_tier: 'default' })).status).toBe(200);
      expect(sent.at(-1)!.body).toMatchObject({ model, service_tier: 'default', provider: { only: ['google-ai-studio'], allow_fallbacks: false } });
    }
    expect(p.usage().map((l) => [l.model, l.outcome, l.served_provider, l.served_elsewhere ?? false])).toEqual(GEMINI.map((m) => [m, 'forwarded', 'Google AI Studio', false]));
    p.stop();
  });
  test('a request asking for the flex or priority tier (service_tier or speed) is refused with HE-PROXY-008 and never forwarded', async () => {
    const p = proxy();
    const before = sent.length;
    for (const extra of [{ service_tier: 'flex' }, { service_tier: 'priority' }, { service_tier: 'fast' }, { service_tier: 'auto' }, { speed: 'fast' }]) {
      const res = await p.openrouter({ model: 'google/gemini-4-carbon', messages: [{ role: 'user', content: 'hi' }], max_completion_tokens: 1000, ...extra });
      expect([JSON.stringify(extra), res.status]).toEqual([JSON.stringify(extra), 400]);
      expect(await res.text()).toContain('HE-PROXY-008');
    }
    expect(sent.length).toBe(before);
    expect(p.usage().every((l) => l.outcome === 'refused')).toBe(true);
    p.stop();
  });
  test('an answer that names the flex or priority tier is served elsewhere (HE-PROXY-009) and names the tier; default and standard are not', async () => {
    const p = proxy();
    for (const tier of ['flex', 'priority', 'default', 'standard']) {
      expect((await p.openrouter({ model: 'google/gemini-4-hydrogen', messages: [{ role: 'user', content: 'HE_FAKE_TIER_' + tier }], max_completion_tokens: 1000 })).status).toBe(200);
    }
    const lines = p.usage();
    expect(lines.map((l) => [l.served_tier, l.served_elsewhere ?? false])).toEqual([['flex', true], ['priority', true], ['default', false], ['standard', false]]);
    expect(lines[0]!.reason).toContain('HE-PROXY-009 OpenRouter answered from Google AI Studio at its flex tier, not the pinned Google AI Studio at its standard tier');
    const decided = trialTermination({ cellModel: 'openrouter:google/gemini-4-hydrogen', fromExits: 'completed', since: '1970-01-01T00:00:00Z', lines });
    expect(decided.termination).toBe('infra_error');
    p.stop();
  });
  test('the fake upstream refuses a Gemini request off the pin (Vertex, fallbacks, no tier or another tier) and answers the pinned one as Google AI Studio', async () => {
    const chat = { model: 'google/gemini-4-carbon', messages: [{ role: 'user', content: 'hi' }] };
    const pin = { only: ['google-ai-studio'], allow_fallbacks: false, max_price: { prompt: 2, completion: 10 } };
    for (const body of [{ ...chat, provider: { ...pin, only: ['google-vertex/global'] }, service_tier: 'default' }, { ...chat, provider: { ...pin, allow_fallbacks: true }, service_tier: 'default' },
      { ...chat, provider: pin }, { ...chat, provider: pin, service_tier: 'flex' }, { ...chat, provider: { ...pin, only: ['google-ai-studio/flex'] }, service_tier: 'default' }]) {
      expect(unpinnedReason(body)).not.toBeNull();
      const res = reply('/openrouter/v1/chat/completions', body, ++n);
      expect(res.status).toBe(400);
    }
    expect(unpinnedReason({ ...chat, provider: pin, service_tier: 'default' })).toBeNull();
    const ok = await reply('/openrouter/v1/chat/completions', { ...chat, provider: pin, service_tier: 'default' }, ++n).json() as { provider: string };
    expect(ok.provider).toBe('Google AI Studio');
  });
});

// Provider-terms ruling, 2026-11-16: GLM 5.3 runs on Baidu's fp8 endpoint, not Z.AI's. Value: protects=a GLM call reaching
// another host or precision; fails_when=the pin, the pin.json declaration or the served-name check drift apart; seam=the
// proxy's OpenRouter route, pin.json and the fake upstream's pin check; no_claim=Baidu's tool-call or reasoning behaviour.
describe('GLM 5.3 on OpenRouter stays on Baidu at fp8', () => {
  test('the pin, the pin.json row and the fake agree: baidu/fp8, served by Baidu, at the standard tier, with no fallbacks', async () => {
    expect(OPENROUTER_MODELS['z-ai/glm-5.3']).toEqual({ only: 'baidu/fp8', served: 'Baidu', service_tier: 'default' });
    const row = JSON.parse(readFileSync(join(import.meta.dir, '../scripts/frontier-harbor/pin.json'), 'utf8')).models['openrouter:z-ai/glm-5.3'];
    expect(row).toMatchObject({ provider: 'openrouter', host: 'baidu', precision: 'fp8' });
    expect(row.api).toContain('{only: [baidu/fp8], allow_fallbacks: false');
    const p = proxy();
    expect((await p.openrouter({ model: 'z-ai/glm-5.3', messages: [{ role: 'user', content: 'hi' }], max_completion_tokens: 1000 })).status).toBe(200);
    expect(sent.at(-1)!.body).toMatchObject({ service_tier: 'default', provider: { only: ['baidu/fp8'], allow_fallbacks: false, max_price: { prompt: 1.4, completion: 4.4 } } });
    expect(p.usage()[0]).toMatchObject({ outcome: 'forwarded', served_provider: 'Baidu' });
    expect(p.usage()[0]!.served_elsewhere).toBeUndefined();
    p.stop();
    const chat = { model: 'z-ai/glm-5.3', messages: [{ role: 'user', content: 'hi' }], service_tier: 'default' };
    expect(unpinnedReason({ ...chat, provider: { only: ['z-ai'], allow_fallbacks: false } })).toContain('baidu/fp8');
    expect(unpinnedReason({ ...chat, provider: { only: ['baidu'], allow_fallbacks: false } })).toContain('baidu/fp8');
    expect(unpinnedReason({ ...chat, provider: { only: ['baidu/fp8'], allow_fallbacks: false } })).toBeNull();
    const ok = await reply('/openrouter/v1/chat/completions', { ...chat, provider: { only: ['baidu/fp8'], allow_fallbacks: false } }, ++n).json() as { provider: string };
    expect(ok.provider).toBe('Baidu');
  });
});
