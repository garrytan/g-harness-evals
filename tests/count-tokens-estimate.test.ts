/**
 * The google route's local countTokens estimate: the proxy answers countTokens itself, so its usage
 * line has its own outcome, `estimated`, and never counts as a model request or a model response. A trial whose only
 * successful line is an estimate is no_model_response (an infra_error, out of the scored rows), its usage counts no request,
 * its effort counts leave the estimate out, and the capture audit does not look for a body it never had.
 * Keyless: the upstream is the fake OpenRouter (scripts/frontier-harbor/fake-upstream.ts) or a dead port, every key a placeholder.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BudgetRun, closeLedgers } from '../runner/ledger/budget-ledger.ts';
import { effortCounts } from '../runner/proxy/effort.ts';
import { MeteringProxy } from '../runner/proxy/metering-proxy.ts';
import { readCapture } from '../scripts/frontier-harbor/audit.ts';
import { reply } from '../scripts/frontier-harbor/fake-upstream.ts';
import { infraClass, usageOf, type HarborTrial, type UsageLine } from '../scripts/frontier-harbor/to-trials.ts';

type Json = Record<string, any>;
const tmp = mkdtempSync(join(tmpdir(), 'count-tokens-estimate-'));
const TOKEN = 'trial-token:t.' + '0'.repeat(32);
let n = 0;
const fake = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: async (req) => reply(new URL(req.url).pathname, await req.json() as Json, ++n) });
afterAll(() => { fake.stop(true); closeLedgers(); rmSync(tmp, { recursive: true, force: true }); });

function proxy(upstream: string) {
  const id = ++n;
  const lease = BudgetRun.openLease({ runId: 'estimate-' + id, leaseUsd: 50, ledgerPath: join(tmp, 'lease-' + id + '.sqlite') });
  const usageLog = join(tmp, 'usage-' + id + '.ndjson');
  const p = new MeteringProxy({ upstream: { openrouter: upstream }, policy: { lease, env: { OPENROUTER_API_KEY: 'placeholder-openrouter' }, usageLog, maxOutputTokens: 65_536,
    googleVia: 'openrouter', captureRoot: tmp } });
  p.start();
  mkdirSync(join(tmp, 'trial-' + id));
  p.bind('t', 'trial-token:t', TOKEN, ['google:gemini-4-carbon'], null, false, {}, join(tmp, 'trial-' + id, 'proxy-requests.ndjson'));
  const call = (method: string, body: unknown) => fetch('http://127.0.0.1:' + p.port + '/t/google/v1beta/models/gemini-4-carbon:' + method,
    { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': TOKEN }, body: JSON.stringify(body) });
  return { p, call, dir: join(tmp, 'trial-' + id), usage: () => readFileSync(usageLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as UsageLine) };
}
const ask = { contents: [{ role: 'user', parts: [{ text: 'hi' }] }], generationConfig: { thinkingConfig: { thinkingLevel: 'HIGH' } } };
const finished: HarborTrial = { name: 't', dir: '', task: 'task', cell: 'carbon-gemini-cli', attempt: 1, model: 'google/gemini-4-carbon', started_at: null, finished_at: null, finished: true, reward: 0, exception: null };

describe('the local countTokens estimate', () => {
  test('is logged as estimated at $0, and a trial whose only successful line it is has no model response', async () => {
    const t = proxy('http://127.0.0.1:9');
    try {
      expect((await t.call('countTokens', ask)).status).toBe(200);
      expect((await t.call('generateContent', ask)).status).toBe(502);
      await t.p.finalize('trial-token:t');
      const lines = t.usage();
      expect(lines.map((l) => l.outcome)).toEqual(['estimated', 'failed']);
      expect(lines[0]).toMatchObject({ status: 200, actual_usd: 0, local_estimate: true });
      expect(t.p.counts).toMatchObject({ forwarded: 0, failed: 1, estimated: 1 });
      expect(infraClass(finished, true, lines)).toBe('no_model_response');
      expect(usageOf(lines, 'k')).toMatchObject({ requests: 0, failed: 1, refused: 0 });
      expect(effortCounts(lines)).toEqual({ 'thinking_level=high': 1 });
    } finally { t.p.stop(); }
  });

  test('is not a model request: usage counts only the forwarded generation, so the capture audit finds every body', async () => {
    const t = proxy('http://127.0.0.1:' + fake.port + '/openrouter');
    try {
      expect((await t.call('countTokens', ask)).status).toBe(200);
      expect((await t.call('generateContent', ask)).status).toBe(200);
      await t.p.finalize('trial-token:t');
      const lines = t.usage();
      expect(lines.map((l) => l.outcome)).toEqual(['estimated', 'forwarded']);
      const usage = usageOf(lines, 'k');
      expect(usage.requests).toBe(1);
      expect(Object.values(usage.by_model).reduce((s, m) => s + m.requests, 0)).toBe(1);
      expect(infraClass(finished, true, lines)).toBeNull();
      expect(readCapture(t.dir, usage.requests)).toMatchObject({ capture: 'proxy-bodies', record: 'ok' });
    } finally { t.p.stop(); }
  });
});
