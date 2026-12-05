// Regression tests for HE-WEEK-009 (always-on-engineer Wave 2): cache-aware reservation sizing, near-cap concurrent
// reservation serialization, and leak-free settlement on pre-send, stream, and logging failures. Keyless: fake HTTP
// upstream only, zero paid API calls.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BudgetRun, cacheAwareReservationUsd, DEFAULT_CACHE_AWARE_OUTPUT_TOKENS, priceRequest, reservationUsd } from '../runner/ledger/budget-ledger.ts';
import { MeteringProxy, parseProxyArgs, startLeaseProxy } from '../runner/proxy/metering-proxy.ts';

function tmpLedger(name: string) {
  const dir = mkdtempSync(join(tmpdir(), `he-wave2-proxy-${name}-`));
  return { dir, ledger: join(dir, 'ledger.sqlite'), usage: join(dir, 'usage.ndjson') };
}

function fakeServer(handler: (req: Request, body: any) => Response | Promise<Response>) {
  const srv = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const text = req.method === 'GET' ? '' : await req.text();
      let body: any = null;
      try { body = text ? JSON.parse(text) : null; } catch { body = text; }
      return handler(req, body);
    },
  });
  return { url: `http://127.0.0.1:${srv.port}`, stop: () => srv.stop(true) };
}

describe('cacheAwareReservationUsd math', () => {
  test('Anthropic Opus 5.5 1h and 5m: warm cached prefix and bounded output cut reservation >10x vs worst-case', () => {
    const bigText = 'x'.repeat(600_000); // ~150k-200k tokens
    const body1h = {
      model: 'claude-opus-5-5',
      max_tokens: 128_000,
      system: [{ type: 'text', text: bigText, cache_control: { type: 'ephemeral', ttl: '1h' } }],
      messages: [{ role: 'user', content: 'fix the failing test' }],
    };
    const p = priceRequest('https://api.anthropic.com/v1/messages', body1h, { now: new Date('2026-12-04T00:00:00Z') })!;
    const worstCase = reservationUsd({ ...p, inputTokens: Math.max(p.inputTokens, Buffer.byteLength(JSON.stringify(body1h)) + 64) });
    const coldAware = cacheAwareReservationUsd(p, { cachedTokens: 0 });
    const warmAware = cacheAwareReservationUsd(p, { cachedTokens: Math.floor(p.inputTokens * 0.85) });
    expect(worstCase).toBeGreaterThan(7.0);
    expect(coldAware).toBeLessThan(worstCase / 3);
    expect(warmAware).toBeLessThan(0.75);
    expect(warmAware).toBeLessThan(worstCase / 10);
  });

  test('OpenAI GPT-6.2 Sol: 200K-token prompt avoids false 272K long-prompt cliff; >272K prompt still enters long tier', () => {
    const medText = 'code '.repeat(140_000); // 700 KB text -> ~233k est tokens (<272k)
    const body = { model: 'gpt-6.2-sol', max_output_tokens: 128_000, input: [{ role: 'user', content: medText }] };
    const p = priceRequest('https://api.openai.com/v1/responses', body, { now: new Date('2026-12-04T00:00:00Z') })!;
    const worstCase = reservationUsd({ ...p, inputTokens: Math.max(p.inputTokens, Buffer.byteLength(JSON.stringify(body)) + 64) });
    const coldAware = cacheAwareReservationUsd(p, { cachedTokens: 0 });
    const warmAware = cacheAwareReservationUsd(p, { cachedTokens: 170_000 });
    expect(p.inputTokens).toBeLessThan(272_000);
    expect(worstCase).toBeGreaterThan(5.0);
    expect(coldAware).toBeLessThan(0.85);
    expect(warmAware).toBeLessThan(0.40);

    const hugeText = 'code '.repeat(200_000); // 1 MB text -> ~333k est tokens (>272k)
    const pLong = priceRequest('https://api.openai.com/v1/responses', { model: 'gpt-6.2-sol', max_output_tokens: 128_000, input: [{ role: 'user', content: hugeText }] }, { now: new Date('2026-12-04T00:00:00Z') })!;
    expect(pLong.inputTokens).toBeGreaterThan(272_000);
    const longAware = cacheAwareReservationUsd(pLong, { cachedTokens: 0 });
    // Long tier doubles input ($5/M) and raises output ($15/M).
    expect(longAware).toBeCloseTo((pLong.inputTokens * 5 + DEFAULT_CACHE_AWARE_OUTPUT_TOKENS * 15) / 1e6, 5);
  });
});

describe('MeteringProxy cache-aware mode, concurrency, and leak guards', () => {
  test('warm cache tracking lowers turn-2 reservations, keeps upstream max_output_tokens=128000, and reconciles exact actual spend', async () => {
    const { ledger, usage } = tmpLedger('warm');
    const seenBodies: any[] = [];
    let callNum = 0;
    const up = fakeServer((_req, body) => {
      seenBodies.push(body);
      callNum++;
      if (body.model === 'claude-opus-5-5') {
        const u = callNum === 1
          ? { input_tokens: 1000, cache_creation_input_tokens: 140_000, cache_read_input_tokens: 0, output_tokens: 400 }
          : { input_tokens: 500, cache_creation_input_tokens: 5_000, cache_read_input_tokens: 140_000, output_tokens: 400 };
        return Response.json({ id: 'm1', type: 'message', role: 'assistant', content: [{ type: 'text', text: 'ok' }], model: body.model, stop_reason: 'end_turn', usage: u });
      }
      const u = callNum === 3
        ? { input_tokens: 120_000, output_tokens: 500, input_tokens_details: { cached_tokens: 0 } }
        : { input_tokens: 125_000, output_tokens: 500, input_tokens_details: { cached_tokens: 118_000 } };
      return Response.json({ id: 'r1', model: body.model, status: 'completed', output: [], usage: u });
    });
    const lease = BudgetRun.openLease({ runId: 'warm-test', leaseUsd: 5, ledgerPath: ledger, maxOutputTokens: 128_000 });
    const proxy = new MeteringProxy({
      upstream: { anthropic: up.url, openai: up.url },
      policy: { lease, env: { ANTHROPIC_API_KEY: 'sk-ant', OPENAI_API_KEY: 'sk-oa' }, maxOutputTokens: 128_000, reservationMode: 'cache-aware', usageLog: usage },
    });
    proxy.start();
    proxy.bind('s1', 'k1', 'tok-1');
    try {
      const payload = 'hello world '.repeat(35_000); // ~420 KB text
      const antReq = () => fetch(`http://127.0.0.1:${proxy.port}/s1/anthropic/v1/messages`, {
        method: 'POST', headers: { 'x-api-key': 'tok-1', 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'claude-opus-5-5', max_tokens: 64_000, system: [{ type: 'text', text: payload, cache_control: { type: 'ephemeral' } }], messages: [{ role: 'user', content: 'hi' }] }),
      });
      expect((await antReq()).status).toBe(200);
      expect((await antReq()).status).toBe(200);

      // Codex-style OpenAI Responses request with NO max_output_tokens: upstream must still receive 128,000!
      const oaReq = () => fetch(`http://127.0.0.1:${proxy.port}/s1/openai/v1/responses`, {
        method: 'POST', headers: { authorization: 'Bearer tok-1', 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'gpt-6.2-sol', prompt_cache_key: 'sess-A', input: [{ role: 'user', content: payload }] }),
      });
      expect((await oaReq()).status).toBe(200);
      expect((await oaReq()).status).toBe(200);
      expect((await oaReq()).status).toBe(200);

      await proxy.finalize('k1');
      const lines = readFileSync(usage, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      expect(lines.length).toBe(5);
      // Turn 2 Anthropic reservation dropped dramatically after turn 1 warmed cache_creation_input_tokens.
      expect(lines[0].reserved_usd).toBeGreaterThan(lines[1].reserved_usd * 1.5);
      expect(lines[1].reserved_usd).toBeLessThan(0.65);
      // Upstream OpenAI Responses still received the full 128,000 output cap (never truncated).
      expect(seenBodies[2].max_output_tokens).toBe(128_000);
      // Turn 3 OpenAI (index 4) saw cached_tokens from turn 2 (index 3) and dropped reservation below turn 1/2.
      expect(lines[4].reserved_usd).toBeLessThan(lines[2].reserved_usd * 0.6);
      expect(lines[4].reserved_usd).toBeLessThan(0.35);

      const summary = lease.summary();
      expect(summary.inflight_reserved_usd).toBe(0);
      const lineSum = lines.reduce((s, l) => s + l.actual_usd, 0);
      expect(Math.abs(summary.settled_usd - lineSum)).toBeLessThan(1e-9);
      expect(Math.abs(summary.actual_usd - summary.settled_usd)).toBeLessThan(1e-9);
    } finally {
      proxy.stop();
      up.stop();
    }
  });

  test('near-cap concurrent bursts serialize until in-flight reservations settle, while genuinely exhausted leases fail fast with 402', async () => {
    const { ledger, usage } = tmpLedger('conc');
    const up = fakeServer(async (_req, body) => {
      await Bun.sleep(60);
      return Response.json({ id: 'm', type: 'message', role: 'assistant', content: [{ type: 'text', text: 'ok' }], model: body.model, stop_reason: 'end_turn',
        usage: { input_tokens: 1_000, output_tokens: 100 } });
    });
    // Each call reserves ~$0.33 (small prompt + 16,384 output @ $20/M = $0.3277), actual spend is $0.006.
    // With leaseUsd = $0.50, only 1 reservation fits at a time, yet all 4 concurrent calls fit easily once settled!
    const lease = BudgetRun.openLease({ runId: 'conc-test', leaseUsd: 0.50, ledgerPath: ledger, maxOutputTokens: 128_000 });
    const proxy = new MeteringProxy({
      upstream: { anthropic: up.url },
      policy: { lease, env: { ANTHROPIC_API_KEY: 'sk-ant' }, maxOutputTokens: 128_000, reservationMode: 'cache-aware', reservationWaitMs: 5_000, usageLog: usage },
    });
    proxy.start();
    proxy.bind('s1', 'k1', 'tok-1');
    try {
      const sendOne = () => fetch(`http://127.0.0.1:${proxy.port}/s1/anthropic/v1/messages`, {
        method: 'POST', headers: { 'x-api-key': 'tok-1', 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'claude-opus-5-5', max_tokens: 64_000, messages: [{ role: 'user', content: 'hi' }] }),
      });
      const responses = await Promise.all([sendOne(), sendOne(), sendOne(), sendOne()]);
      expect(responses.map((r) => r.status)).toEqual([200, 200, 200, 200]);
      await proxy.finalize('k1');
      expect(lease.summary().inflight_reserved_usd).toBe(0);
      expect(lease.summary().settled_usd).toBeLessThan(0.05);

      // Now open a lease too small even for settled spend + 1 reservation ($0.10 < $0.33): must refuse 402 immediately without waiting 5s.
      const tight = BudgetRun.openLease({ runId: 'tight-test', leaseUsd: 0.10, ledgerPath: tmpLedger('tight').ledger, maxOutputTokens: 128_000 });
      const proxy2 = new MeteringProxy({
        upstream: { anthropic: up.url },
        policy: { lease: tight, env: { ANTHROPIC_API_KEY: 'sk-ant' }, maxOutputTokens: 128_000, reservationMode: 'cache-aware', reservationWaitMs: 5_000 },
      });
      proxy2.start();
      proxy2.bind('s1', 'k1', 'tok-1');
      try {
        const t0 = performance.now();
        const r = await fetch(`http://127.0.0.1:${proxy2.port}/s1/anthropic/v1/messages`, {
          method: 'POST', headers: { 'x-api-key': 'tok-1', 'content-type': 'application/json' },
          body: JSON.stringify({ model: 'claude-opus-5-5', max_tokens: 64_000, messages: [{ role: 'user', content: 'hi' }] }),
        });
        const elapsed = performance.now() - t0;
        expect(r.status).toBe(402);
        // gstack-timing-ok: verifies fast-fail (<1s) instead of blocking for the 5s reservationWaitMs wait cap
        expect(elapsed).toBeLessThan(1_000);
        expect(tight.summary().inflight_reserved_usd).toBe(0);
      } finally {
        proxy2.stop();
      }
    } finally {
      proxy.stop();
      up.stop();
    }
  });

  test('pre-send errors, broken streams, and unwritable usage logs never leak unsettled SQLite reservations', async () => {
    const { dir, ledger } = tmpLedger('leaks');
    const unwritableLog = join(dir, 'log-is-a-dir');
    mkdirSync(unwritableLog, { recursive: true });
    const sse = 'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":100,"output_tokens":1}}}\n\n'
      + 'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":25}}\n\n'
      + 'event: message_stop\ndata: {"type":"message_stop"}\n\n';
    const up = fakeServer((_req, body) => {
      if (body.stream) return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      return Response.json({ id: 'm', type: 'message', role: 'assistant', content: [{ type: 'text', text: 'ok' }], model: body.model, stop_reason: 'end_turn',
        usage: { input_tokens: 100, output_tokens: 20 } });
    });
    const lease = BudgetRun.openLease({ runId: 'leak-test', leaseUsd: 5, ledgerPath: ledger, maxOutputTokens: 128_000 });
    // usageLog points at a directory -> appendFileSync throws during log(), after settleLedger().
    const proxy = new MeteringProxy({
      upstream: { anthropic: up.url },
      policy: { lease, env: { ANTHROPIC_API_KEY: 'sk-ant' }, maxOutputTokens: 128_000, reservationMode: 'cache-aware', usageLog: unwritableLog, captureRoot: join(dir, 'cap') },
    });
    proxy.start();
    proxy.bind('s1', 'k1', 'tok-1');
    try {
      // Streamed response whose usageLog write throws must still settle the SQLite reservation and drain inflight.
      const r1 = await fetch(`http://127.0.0.1:${proxy.port}/s1/anthropic/v1/messages`, {
        method: 'POST', headers: { 'x-api-key': 'tok-1', 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'claude-opus-5-5', max_tokens: 1024, stream: true, messages: [{ role: 'user', content: 'hi' }] }),
      });
      await r1.text();
      await proxy.finalize('k1');
      expect(lease.leaseState().inflight_count).toBe(0);
      expect(lease.summary().inflight_reserved_usd).toBe(0);
      expect(lease.summary().settled_usd).toBeGreaterThan(0);

      // Capture write failure (pre-send) settles at $0 with zero leaked reservation.
      const capDir = join(dir, 'cap', 'blocked');
      mkdirSync(capDir, { recursive: true });
      mkdirSync(join(capDir, 'proxy-requests.ndjson'), { recursive: true }); // collision forces write error
      const lease2 = BudgetRun.openLease({ runId: 'leak-cap', leaseUsd: 5, ledgerPath: tmpLedger('cap').ledger, maxOutputTokens: 128_000 });
      const proxy2 = new MeteringProxy({
        upstream: { anthropic: up.url },
        policy: { lease: lease2, env: { ANTHROPIC_API_KEY: 'sk-ant' }, maxOutputTokens: 128_000, reservationMode: 'cache-aware', captureRoot: join(dir, 'cap') },
      });
      proxy2.start();
      proxy2.bind('s1', 'k2', 'tok-2', null, null, false, {}, join(capDir, 'proxy-requests.ndjson'));
      try {
        const r2 = await fetch(`http://127.0.0.1:${proxy2.port}/s1/anthropic/v1/messages`, {
          method: 'POST', headers: { 'x-api-key': 'tok-2', 'content-type': 'application/json' },
          body: JSON.stringify({ model: 'claude-opus-5-5', max_tokens: 1024, messages: [{ role: 'user', content: 'hi' }] }),
        });
        expect(r2.status).toBe(500);
        await proxy2.finalize('k2');
        expect(lease2.leaseState().inflight_count).toBe(0);
        expect(lease2.summary().inflight_reserved_usd).toBe(0);
        expect(lease2.summary().settled_usd).toBe(0);
      } finally {
        proxy2.stop();
      }
    } finally {
      proxy.stop();
      up.stop();
    }
  });

  test('pre-send ablationLog write failure settles at $0 with zero leaked reservations, and subagent/cache-key isolation preserves main warm prefix', async () => {
    const { dir, ledger, usage } = tmpLedger('ablation-iso');
    const ablationDir = join(dir, 'ablation-is-a-dir');
    mkdirSync(ablationDir, { recursive: true });
    const up = fakeServer((_req, body) => {
      const size = JSON.stringify(body).length;
      const isMain = size > 100_000;
      const u = isMain
        ? { input_tokens: 1_000, cache_creation_input_tokens: 120_000, cache_read_input_tokens: 0, output_tokens: 200 }
        : { input_tokens: 1_000, cache_creation_input_tokens: 4_000, cache_read_input_tokens: 0, output_tokens: 200 };
      return Response.json({ id: 'm', type: 'message', role: 'assistant', content: [{ type: 'text', text: 'ok' }], model: body.model, stop_reason: 'end_turn', usage: u });
    });
    // Pre-send ablationLog failure: bind with an ablation map while ablationLog is an unwritable directory.
    const abLease = BudgetRun.openLease({ runId: 'ab-leak', leaseUsd: 5, ledgerPath: tmpLedger('ab').ledger, maxOutputTokens: 128_000 });
    const abProxy = new MeteringProxy({
      upstream: { anthropic: up.url },
      policy: { lease: abLease, env: { ANTHROPIC_API_KEY: 'sk-ant' }, maxOutputTokens: 128_000, reservationMode: 'cache-aware', ablationLog: ablationDir },
    });
    abProxy.start();
    abProxy.bind('s1', 'k1', 'tok-1', null, {
      spec: { map: 'synthetic', map_sha256: '0'.repeat(64), layers: [] },
      map: { schema: 'harness-ablation-layers/1', families: [] } as never,
      layers: [],
    });
    try {
      const r = await fetch(`http://127.0.0.1:${abProxy.port}/s1/anthropic/v1/messages`, {
        method: 'POST', headers: { 'x-api-key': 'tok-1', 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'claude-opus-5-5', max_tokens: 1024, system: 'keep DROP_ME here', messages: [{ role: 'user', content: 'hi' }] }),
      });
      expect(r.status).toBe(500);
      await abProxy.finalize('k1');
      expect(abLease.leaseState().inflight_count).toBe(0);
      expect(abLease.summary().inflight_reserved_usd).toBe(0);
      expect(abLease.summary().settled_usd).toBe(0);
    } finally {
      abProxy.stop();
    }

    // Subagent isolation: small call in the same key must not erase the 120k main session's warm prefix.
    const lease = BudgetRun.openLease({ runId: 'iso-test', leaseUsd: 5, ledgerPath: ledger, maxOutputTokens: 128_000 });
    const proxy = new MeteringProxy({
      upstream: { anthropic: up.url },
      policy: { lease, env: { ANTHROPIC_API_KEY: 'sk-ant' }, maxOutputTokens: 128_000, reservationMode: 'cache-aware', usageLog: usage },
    });
    proxy.start();
    proxy.bind('s1', 'k1', 'tok-1');
    try {
      const big = 'word '.repeat(75_000);
      const send = (text: string) => fetch(`http://127.0.0.1:${proxy.port}/s1/anthropic/v1/messages`, {
        method: 'POST', headers: { 'x-api-key': 'tok-1', 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'claude-opus-5-5', max_tokens: 32_000, system: [{ type: 'text', text, cache_control: { type: 'ephemeral' } }], messages: [{ role: 'user', content: 'go' }] }),
      });
      expect((await send(big)).status).toBe(200);      // main cold
      expect((await send('short')).status).toBe(200);  // tiny subagent
      expect((await send(big)).status).toBe(200);      // main warm — must still see 120k warm prefix!
      await proxy.finalize('k1');
      const lines = readFileSync(usage, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      expect(lines.length).toBe(3);
      expect(lines[2].reserved_usd).toBeLessThan(lines[0].reserved_usd * 0.65);
      expect(lease.leaseState().inflight_count).toBe(0);
    } finally {
      proxy.stop();
      up.stop();
    }
  });

  test('CLI parseProxyArgs and startLeaseProxy wire --reservation-mode cache-aware, output bound, and wait ms', () => {
    const { ledger } = tmpLedger('cli');
    const a = parseProxyArgs([
      '--listen', '127.0.0.1:0', '--budget-ledger', ledger, '--lease-usd', '10', '--run-id', 'cli-test',
      '--reservation-mode', 'cache-aware', '--reservation-max-output-tokens', '8192', '--reservation-wait-ms', '2500',
    ]);
    expect(a.reservationMode).toBe('cache-aware');
    expect(a.reservationMaxOutputTokens).toBe(8192);
    expect(a.reservationWaitMs).toBe(2500);
    const p = startLeaseProxy(a, {});
    try {
      expect(p.status().reservation_mode).toBe('cache-aware');
    } finally {
      p.stop();
    }
    expect(() => parseProxyArgs(['--budget-ledger', ledger, '--lease-usd', '10', '--run-id', 'x', '--reservation-mode', 'bogus'])).toThrow();
    expect(() => parseProxyArgs(['--budget-ledger', ledger, '--lease-usd', '10', '--run-id', 'x', '--reservation-max-output-tokens', '0'])).toThrow();
    expect(() => parseProxyArgs(['--budget-ledger', ledger, '--lease-usd', '10', '--run-id', 'x', '--reservation-wait-ms', '-1'])).toThrow();
  });
});
