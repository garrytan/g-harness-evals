// Regression tests for HE-WEEK-009 (always-on-engineer Wave 2): hard-cap reservation invariants, near-cap concurrent
// reservation serialization, unknown/truncated usage accounting, leak-free settlement, and metering-error surfacing.
// Keyless: fake HTTP upstream only, zero paid API calls.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BudgetRun, priceRequest, reservationUsd } from '../runner/ledger/budget-ledger.ts';
import { DEFAULT_RESERVATION_WAIT_MS, MeteringProxy, parseProxyArgs, startLeaseProxy } from '../runner/proxy/metering-proxy.ts';
import { reconcile } from '../runner/trial/proxy.ts';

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

describe('MeteringProxy hard caps, near-cap wait serialization, and metering-error surfacing', () => {
  test('hard cap enforcement: refuses 128k-output request when remaining lease cannot cover its worst-case liability', async () => {
    const { ledger, usage } = tmpLedger('hard-cap');
    let forwarded = 0;
    const up = fakeServer((_req, body) => {
      forwarded++;
      return Response.json({
        id: 'm', type: 'message', role: 'assistant', content: [{ type: 'text', text: 'ok' }], model: body.model, stop_reason: 'end_turn',
        usage: { input_tokens: 100, output_tokens: 32_768 },
      });
    });
    // Remaining budget ($0.40) cannot cover 128k output on claude-opus-5-5 (~$2.56 worst-case), even though a 16k output
    // estimate would have been $0.33. Proxy must refuse with 402 before forwarding so neither run nor program cap is overspent.
    const lease = BudgetRun.openLease({ runId: 'hard-cap-test', leaseUsd: 0.40, ledgerPath: ledger, maxOutputTokens: 128_000 });
    const proxy = new MeteringProxy({
      upstream: { anthropic: up.url },
      policy: { lease, env: { ANTHROPIC_API_KEY: 'sk-ant' }, maxOutputTokens: 128_000, reservationWaitMs: 5_000, usageLog: usage },
    });
    proxy.start();
    proxy.bind('s1', 'k1', 'tok-1');
    try {
      const t0 = performance.now();
      const r = await fetch(`http://127.0.0.1:${proxy.port}/s1/anthropic/v1/messages`, {
        method: 'POST', headers: { 'x-api-key': 'tok-1', 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'claude-opus-5-5', max_tokens: 128_000, messages: [{ role: 'user', content: 'hi' }] }),
      });
      const elapsed = performance.now() - t0;
      expect(r.status).toBe(402);
      // gstack-timing-ok: verifies fast-fail (<1s) when inflight_count=0 instead of blocking for the 5s reservationWaitMs cap
      expect(elapsed).toBeLessThan(1_000);
      expect(forwarded).toBe(0);
      expect(lease.summary().actual_usd).toBe(0);
      expect(lease.summary().inflight_reserved_usd).toBe(0);
    } finally {
      proxy.stop();
      up.stop();
    }
  });

  test('unknown and truncated stream usage always charges full worst-case reservation in both log and SQLite ledger', async () => {
    const { ledger, usage } = tmpLedger('unknown-worst');
    const bodyObj = { model: 'claude-opus-5-5', max_tokens: 128_000, stream: true, messages: [{ role: 'user', content: 'hello' }] };
    const rawJson = JSON.stringify(bodyObj);
    const p = priceRequest('https://api.anthropic.com/v1/messages', bodyObj)!;
    const expectedWorst = reservationUsd({ ...p, inputTokens: Math.max(p.inputTokens, Buffer.byteLength(rawJson) + 64) });
    expect(expectedWorst).toBeGreaterThan(2.5);

    // 1. Truncated SSE stream (message_start only, no message_delta / message_stop): must charge full worst-case reservation.
    const truncatedSse = 'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":100,"output_tokens":1}}}\n\n';
    const up = fakeServer(() => new Response(truncatedSse, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
    const lease = BudgetRun.openLease({ runId: 'trunc-test', leaseUsd: 10.0, ledgerPath: ledger, maxOutputTokens: 128_000 });
    const proxy = new MeteringProxy({
      upstream: { anthropic: up.url },
      policy: { lease, env: { ANTHROPIC_API_KEY: 'sk-ant' }, maxOutputTokens: 128_000, reservationWaitMs: 5_000, usageLog: usage },
    });
    proxy.start();
    proxy.bind('s1', 'k1', 'tok-1');
    try {
      const r = await fetch(`http://127.0.0.1:${proxy.port}/s1/anthropic/v1/messages`, {
        method: 'POST', headers: { 'x-api-key': 'tok-1', 'content-type': 'application/json' }, body: rawJson,
      });
      expect(r.status).toBe(200);
      await r.text();
      await proxy.finalize('k1');
      const line = JSON.parse(readFileSync(usage, 'utf8').trim());
      expect(line.charged_reservation).toBe(true);
      expect(line.usage_unknown).toBe(true);
      expect(line.actual_usd).toBeCloseTo(expectedWorst, 6);
      expect(lease.summary().actual_usd).toBeCloseTo(expectedWorst, 6);
      expect(lease.summary().inflight_reserved_usd).toBe(0);
    } finally {
      proxy.stop();
      up.stop();
    }

    // 2. Upstream fetch failure: must also charge full worst-case reservation, never undercount.
    const { ledger: l2, usage: u2 } = tmpLedger('fetch-fail');
    const lease2 = BudgetRun.openLease({ runId: 'fail-test', leaseUsd: 10.0, ledgerPath: l2, maxOutputTokens: 128_000 });
    const proxy2 = new MeteringProxy({
      fetchImpl: (async () => { throw new Error('ECONNRESET'); }) as unknown as typeof fetch,
      policy: { lease: lease2, env: { ANTHROPIC_API_KEY: 'sk-ant' }, maxOutputTokens: 128_000, reservationWaitMs: 5_000, usageLog: u2 },
    });
    proxy2.start();
    proxy2.bind('s1', 'k1', 'tok-1');
    try {
      const r = await fetch(`http://127.0.0.1:${proxy2.port}/s1/anthropic/v1/messages`, {
        method: 'POST', headers: { 'x-api-key': 'tok-1', 'content-type': 'application/json' }, body: rawJson,
      });
      expect(r.status).toBe(502);
      await proxy2.finalize('k1');
      const line = JSON.parse(readFileSync(u2, 'utf8').trim());
      expect(line.outcome).toBe('failed');
      expect(line.actual_usd).toBeCloseTo(expectedWorst, 6);
      expect(lease2.summary().actual_usd).toBeCloseTo(expectedWorst, 6);
      expect(lease2.summary().inflight_reserved_usd).toBe(0);
    } finally {
      proxy2.stop();
    }
  });

  test('near-cap concurrent bursts serialize until in-flight worst-case reservations settle, keeping hard cap intact', async () => {
    const { ledger, usage } = tmpLedger('concurrent');
    const bodyObj = { model: 'claude-opus-5-5', max_tokens: 64_000, messages: [{ role: 'user', content: 'hi' }] };
    const rawJson = JSON.stringify(bodyObj);
    const p = priceRequest('https://api.anthropic.com/v1/messages', bodyObj)!;
    const oneWorst = reservationUsd({ ...p, inputTokens: Math.max(p.inputTokens, Buffer.byteLength(rawJson) + 64) });
    // Lease fits 1.4x a single worst-case reservation (~$1.80): 3 concurrent requests cannot run simultaneously,
    // so calls 2 and 3 must wait for earlier settlements (~$0.002 actual each) and all 3 succeed without 402.
    const up = fakeServer(async (_req, body) => {
      await Bun.sleep(60);
      return Response.json({
        id: 'm', type: 'message', role: 'assistant', content: [{ type: 'text', text: 'ok' }], model: body.model, stop_reason: 'end_turn',
        usage: { input_tokens: 100, output_tokens: 50 },
      });
    });
    const lease = BudgetRun.openLease({ runId: 'conc-test', leaseUsd: oneWorst * 1.4, ledgerPath: ledger, maxOutputTokens: 128_000 });
    const proxy = new MeteringProxy({
      upstream: { anthropic: up.url },
      policy: { lease, env: { ANTHROPIC_API_KEY: 'sk-ant' }, maxOutputTokens: 128_000, reservationWaitMs: 5_000, usageLog: usage },
    });
    proxy.start();
    proxy.bind('s1', 'k1', 'tok-1');
    try {
      const fire = () => fetch(`http://127.0.0.1:${proxy.port}/s1/anthropic/v1/messages`, {
        method: 'POST', headers: { 'x-api-key': 'tok-1', 'content-type': 'application/json' }, body: rawJson,
      });
      const responses = await Promise.all([fire(), fire(), fire()]);
      expect(responses.map((r) => r.status)).toEqual([200, 200, 200]);
      const meter = await proxy.finalize('k1');
      expect(meter.metering_errors ?? 0).toBe(0);
      expect(lease.leaseState().inflight_count).toBe(0);
      expect(lease.summary().inflight_reserved_usd).toBe(0);
      expect(lease.summary().actual_usd).toBeLessThan(0.05);
    } finally {
      proxy.stop();
      up.stop();
    }
  });

  test('pre-send errors never leak reservations, and stream settle/log failures surface metering_errors on finalize', async () => {
    const { dir, ledger } = tmpLedger('leaks');
    const unwritableLog = join(dir, 'log-is-a-dir');
    mkdirSync(unwritableLog, { recursive: true });
    const sse = 'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":100,"output_tokens":1}}}\n\n'
      + 'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":25}}\n\n'
      + 'event: message_stop\ndata: {"type":"message_stop"}\n\n';
    const up = fakeServer((_req, body) => {
      if (body.stream) return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      return Response.json({ id: 'm', type: 'message', role: 'assistant', content: [{ type: 'text', text: 'ok' }], model: body.model, stop_reason: 'end_turn', usage: { input_tokens: 100, output_tokens: 25 } });
    });

    // 1. Streaming response with unwritable usageLog: SQLite settles cleanly, AND metering_errors is surfaced (never swallowed).
    const lease = BudgetRun.openLease({ runId: 'leak-stream-log', leaseUsd: 10, ledgerPath: ledger, maxOutputTokens: 128_000 });
    const proxy = new MeteringProxy({
      upstream: { anthropic: up.url },
      policy: { lease, env: { ANTHROPIC_API_KEY: 'sk-ant' }, maxOutputTokens: 128_000, reservationWaitMs: 2_000, usageLog: unwritableLog },
    });
    proxy.start();
    proxy.bind('s1', 'k1', 'tok-1');
    try {
      const r = await fetch(`http://127.0.0.1:${proxy.port}/s1/anthropic/v1/messages`, {
        method: 'POST', headers: { 'x-api-key': 'tok-1', 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'claude-opus-5-5', max_tokens: 1024, stream: true, messages: [{ role: 'user', content: 'hi' }] }),
      });
      expect(r.status).toBe(200);
      await r.text();
      const meter = await proxy.finalize('k1');
      expect(lease.leaseState().inflight_count).toBe(0);
      expect(lease.summary().inflight_reserved_usd).toBe(0);
      expect(meter.metering_errors).toBeGreaterThanOrEqual(1);
      expect(meter.last_metering_error).toContain('usage log write failed');
      expect(proxy.status().metering_errors).toBeGreaterThanOrEqual(1);
    } finally {
      proxy.stop();
    }

    // 2. Streaming response where lease.settle throws: must NOT mark settled before commit, must surface metering_errors,
    //    and must still persist the usage log row.
    const { ledger: lSettle, usage: uSettle } = tmpLedger('throw-settle');
    const badLease = BudgetRun.openLease({ runId: 'bad-settle', leaseUsd: 10, ledgerPath: lSettle, maxOutputTokens: 128_000 });
    const origSettle = badLease.settle.bind(badLease);
    let settleAttempts = 0;
    badLease.settle = (() => {
      settleAttempts++;
      throw new Error('simulated sqlite write failure');
    }) as typeof badLease.settle;
    const proxyBadSettle = new MeteringProxy({
      upstream: { anthropic: up.url },
      policy: { lease: badLease, env: { ANTHROPIC_API_KEY: 'sk-ant' }, maxOutputTokens: 128_000, usageLog: uSettle },
    });
    proxyBadSettle.start();
    proxyBadSettle.bind('s1', 'k1', 'tok-1');
    try {
      const r = await fetch(`http://127.0.0.1:${proxyBadSettle.port}/s1/anthropic/v1/messages`, {
        method: 'POST', headers: { 'x-api-key': 'tok-1', 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'claude-opus-5-5', max_tokens: 1024, stream: true, messages: [{ role: 'user', content: 'hi' }] }),
      });
      expect(r.status).toBe(200);
      await r.text();
      const meter = await proxyBadSettle.finalize('k1');
      expect(settleAttempts).toBe(3); // initial measured settle + retry + fallback null settle
      expect(meter.metering_errors).toBeGreaterThanOrEqual(1);
      expect(meter.last_metering_error).toContain('ledger settle failed');
      const lines = readFileSync(uSettle, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      expect(lines.length).toBe(1);
      expect(lines[0].settle_failed).toBe(true);
      expect(lines[0].charged_reservation).toBe(true);
      expect(lines[0].actual_usd).toBeCloseTo(lines[0].reserved_usd, 6);
      expect(meter.usd).toBeCloseTo(lines[0].reserved_usd, 6);
      expect(reconcile('k1', meter, lines).proxy_consistent).toBe(false);
    } finally {
      proxyBadSettle.stop();
    }

    // 2b. Measured settle fails twice, then fallback settle(id, null) succeeds: SQLite charges reservation,
    //     meter & usage log MUST ALSO record the reservation (charged_reservation=true, settlement_fallback=true,
    //     measured_usd preserved), and reconcile() MUST fail proxy_consistent because metering_errors > 0.
    const { ledger: lFallback, usage: uFallback } = tmpLedger('fallback-settle');
    const fbLease = BudgetRun.openLease({ runId: 'fb-settle', leaseUsd: 10, ledgerPath: lFallback, maxOutputTokens: 128_000 });
    const fbOrigSettle = fbLease.settle.bind(fbLease);
    fbLease.settle = ((id: string, val: { usd: number; unfinished?: boolean } | null) => {
      if (val !== null) throw new Error('measured settle rejected');
      return fbOrigSettle(id, null);
    }) as typeof fbLease.settle;
    const proxyFb = new MeteringProxy({
      upstream: { anthropic: up.url },
      policy: { lease: fbLease, env: { ANTHROPIC_API_KEY: 'sk-ant' }, maxOutputTokens: 128_000, usageLog: uFallback },
    });
    proxyFb.start();
    proxyFb.bind('s1', 'k1', 'tok-1');
    try {
      const r = await fetch(`http://127.0.0.1:${proxyFb.port}/s1/anthropic/v1/messages`, {
        method: 'POST', headers: { 'x-api-key': 'tok-1', 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'claude-opus-5-5', max_tokens: 1024, stream: true, messages: [{ role: 'user', content: 'hi' }] }),
      });
      expect(r.status).toBe(200);
      await r.text();
      const meter = await proxyFb.finalize('k1');
      const lines = readFileSync(uFallback, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      expect(lines.length).toBe(1);
      expect(fbLease.summary().inflight_reserved_usd).toBe(0);
      expect(fbLease.summary().actual_usd).toBeCloseTo(lines[0].reserved_usd, 6);
      expect(lines[0].actual_usd).toBeCloseTo(lines[0].reserved_usd, 6);
      expect(lines[0].charged_reservation).toBe(true);
      expect(lines[0].settlement_fallback).toBe(true);
      expect(lines[0].measured_usd).toBeLessThan(lines[0].reserved_usd);
      expect(meter.usd).toBeCloseTo(lines[0].reserved_usd, 6);
      expect(meter.metering_errors).toBe(1);
      expect(reconcile('k1', meter, lines).proxy_consistent).toBe(false);
    } finally {
      proxyFb.stop();
    }
    expect(origSettle).toBeDefined();

    // 3. Pre-send capture write failure + pre-send ablationLog write failure both settle at $0 with zero leaked reservations.
    const { dir: d2, ledger: l2 } = tmpLedger('presend');
    const unwritableCap = join(d2, 'cap', 'k1');
    mkdirSync(join(unwritableCap, 'proxy-requests.ndjson'), { recursive: true });
    const lease2 = BudgetRun.openLease({ runId: 'cap-leak', leaseUsd: 10, ledgerPath: l2, maxOutputTokens: 128_000 });
    const proxy2 = new MeteringProxy({
      upstream: { anthropic: up.url },
      policy: { lease: lease2, env: { ANTHROPIC_API_KEY: 'sk-ant' }, maxOutputTokens: 128_000, captureRoot: join(d2, 'cap') },
    });
    proxy2.start();
    proxy2.bind('s1', 'k1', 'tok-1', null, null, false, {}, join(unwritableCap, 'proxy-requests.ndjson'));
    try {
      const r = await fetch(`http://127.0.0.1:${proxy2.port}/s1/anthropic/v1/messages`, {
        method: 'POST', headers: { 'x-api-key': 'tok-1', 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'claude-opus-5-5', max_tokens: 1024, messages: [{ role: 'user', content: 'hi' }] }),
      });
      expect(r.status).toBe(500);
      await proxy2.finalize('k1');
      expect(lease2.leaseState().inflight_count).toBe(0);
      expect(lease2.summary().settled_usd).toBe(0);
    } finally {
      proxy2.stop();
    }

    const { dir: d3, ledger: l3 } = tmpLedger('ablation');
    const ablationDir = join(d3, 'ablation-is-a-dir');
    mkdirSync(ablationDir, { recursive: true });
    const abLease = BudgetRun.openLease({ runId: 'ab-leak', leaseUsd: 10, ledgerPath: l3, maxOutputTokens: 128_000 });
    const abProxy = new MeteringProxy({
      upstream: { anthropic: up.url },
      policy: { lease: abLease, env: { ANTHROPIC_API_KEY: 'sk-ant' }, maxOutputTokens: 128_000, ablationLog: ablationDir },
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
      expect(abLease.summary().settled_usd).toBe(0);
    } finally {
      abProxy.stop();
      up.stop();
    }
  });

  test('cross-run program-cap contention waits for another lease to settle and refuses when settled spend exceeds cap', async () => {
    const { ledger, usage: u1 } = tmpLedger('prog-cap');
    const u2 = u1.replace('usage.ndjson', 'usage2.ndjson');
    const bodyObj = { model: 'claude-opus-5-5', max_tokens: 64_000, messages: [{ role: 'user', content: 'hi' }] };
    const rawJson = JSON.stringify(bodyObj);
    const p = priceRequest('https://api.anthropic.com/v1/messages', bodyObj)!;
    const oneWorst = reservationUsd({ ...p, inputTokens: Math.max(p.inputTokens, Buffer.byteLength(rawJson) + 64) });
    const up = fakeServer(async (_req, body) => {
      await Bun.sleep(80);
      return Response.json({
        id: 'm', type: 'message', role: 'assistant', content: [{ type: 'text', text: 'ok' }], model: body.model, stop_reason: 'end_turn',
        usage: { input_tokens: 100, output_tokens: 50 },
      });
    });
    const leaseA = BudgetRun.open({ runner: 'prog-a', budgetUsd: oneWorst * 1.4, programCapUsd: oneWorst * 1.4, ledgerPath: ledger });
    const leaseB = BudgetRun.open({ runner: 'prog-b', budgetUsd: oneWorst * 1.4, programCapUsd: oneWorst * 1.4, ledgerPath: ledger });
    const proxyA = new MeteringProxy({ upstream: { anthropic: up.url }, policy: { lease: leaseA, env: { ANTHROPIC_API_KEY: 'sk-ant' }, maxOutputTokens: 128_000, reservationWaitMs: 5_000, usageLog: u1 } });
    const proxyB = new MeteringProxy({ upstream: { anthropic: up.url }, policy: { lease: leaseB, env: { ANTHROPIC_API_KEY: 'sk-ant' }, maxOutputTokens: 128_000, reservationWaitMs: 5_000, usageLog: u2 } });
    proxyA.start(); proxyA.bind('s1', 'k1', 'tok-a');
    proxyB.start(); proxyB.bind('s1', 'k1', 'tok-b');
    try {
      const [rA, rB] = await Promise.all([
        fetch(`http://127.0.0.1:${proxyA.port}/s1/anthropic/v1/messages`, { method: 'POST', headers: { 'x-api-key': 'tok-a', 'content-type': 'application/json' }, body: rawJson }),
        fetch(`http://127.0.0.1:${proxyB.port}/s1/anthropic/v1/messages`, { method: 'POST', headers: { 'x-api-key': 'tok-b', 'content-type': 'application/json' }, body: rawJson }),
      ]);
      expect([rA.status, rB.status]).toEqual([200, 200]);

      const leaseC = BudgetRun.open({ runner: 'prog-c', budgetUsd: oneWorst * 1.35, programCapUsd: oneWorst * 1.4, ledgerPath: ledger });
      const bigBody = JSON.stringify({ model: 'claude-opus-5-5', max_tokens: 128_000, messages: [{ role: 'user', content: 'hi' }] });
      const proxyC = new MeteringProxy({ upstream: { anthropic: up.url }, policy: { lease: leaseC, env: { ANTHROPIC_API_KEY: 'sk-ant' }, maxOutputTokens: 128_000, reservationWaitMs: 5_000, usageLog: u2 } });
      proxyC.start(); proxyC.bind('s1', 'k1', 'tok-c');
      try {
        const t0 = performance.now();
        const rC = await fetch(`http://127.0.0.1:${proxyC.port}/s1/anthropic/v1/messages`, { method: 'POST', headers: { 'x-api-key': 'tok-c', 'content-type': 'application/json' }, body: bigBody });
        const elapsed = performance.now() - t0;
        expect(rC.status).toBe(402);
        // gstack-timing-ok: verifies fast-fail (<1s) when program_inflight_count=0 and request exceeds program cap
        expect(elapsed).toBeLessThan(1_000);
      } finally { proxyC.stop(); }
    } finally {
      proxyA.stop(); proxyB.stop(); up.stop();
    }
  });

  test('CLI parseProxyArgs and startLeaseProxy wire --reservation-wait-ms and reject negative values', () => {
    const { ledger } = tmpLedger('cli');
    const a = parseProxyArgs([
      '--listen', '127.0.0.1:0', '--budget-ledger', ledger, '--lease-usd', '10', '--run-id', 'cli-test',
      '--reservation-wait-ms', '2500',
    ]);
    expect(a.reservationWaitMs).toBe(2500);
    const p = startLeaseProxy(a, {});
    try {
      expect(p.status().reservation_wait_ms).toBe(2500);
    } finally {
      p.stop();
    }
    expect(DEFAULT_RESERVATION_WAIT_MS).toBe(15_000);
    expect(() => parseProxyArgs(['--budget-ledger', ledger, '--lease-usd', '10', '--run-id', 'x', '--reservation-wait-ms', '-1'])).toThrow();
  });
});
