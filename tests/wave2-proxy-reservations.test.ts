// Regression tests for HE-WEEK-009 (always-on-engineer Wave 2): hard-cap reservation invariants, near-cap concurrent
// reservation serialization, unknown/truncated usage accounting, leak-free settlement, and metering-error surfacing.
// Keyless: fake HTTP upstream only, zero paid API calls.
import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BudgetRun, ledgerStatus, priceRequest, readLedgerKeySpend, reservationUsd } from '../runner/ledger/budget-ledger.ts';
import { DEFAULT_RESERVATION_WAIT_MS, MeteringProxy, parseProxyArgs, startLeaseProxy } from '../runner/proxy/metering-proxy.ts';
import { reconcile } from '../runner/trial/proxy.ts';

function tmpLedger(name: string) {
  const dir = mkdtempSync(join(tmpdir(), `he-wave2-proxy-${name}-`));
  return { dir, ledger: join(dir, 'ledger.sqlite'), usage: join(dir, 'usage.ndjson') };
}
const tmpLedgerRaw = tmpLedger;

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
      expect(settleAttempts).toBe(3); // initial measured settle + retry + fallback null settle (not a locked ledger, so the retry runs)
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
describe('MeteringProxy client aborts, overshoot-preserving settlement fallback, locked ledgers, and post-settle errors', () => {
  const anthropicJson = (model: string, outputTokens: number) => Response.json({
    id: 'm', type: 'message', role: 'assistant', content: [{ type: 'text', text: 'ok' }], model, stop_reason: 'end_turn',
    usage: { input_tokens: 100, output_tokens: outputTokens },
  });
  const post = (port: number, body: unknown, signal?: AbortSignal) => fetch(`http://127.0.0.1:${port}/s1/anthropic/v1/messages`, {
    method: 'POST', headers: { 'x-api-key': 'tok-1', 'content-type': 'application/json' }, body: JSON.stringify(body), signal,
  });
  const linesOf = (file: string) => readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const made: string[] = [];
  const tmpLedger = (name: string) => { const t = tmpLedgerRaw(name); made.push(t.dir); return t; };
  afterAll(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

  test('a client that disconnects while its request waits near the cap reserves nothing and is never forwarded (499)', async () => {
    const { ledger, usage } = tmpLedger('abort-wait');
    const bodyObj = { model: 'claude-opus-5-5', max_tokens: 64_000, messages: [{ role: 'user', content: 'hi' }] };
    const p = priceRequest('https://api.anthropic.com/v1/messages', bodyObj)!;
    const oneWorst = reservationUsd({ ...p, inputTokens: Math.max(p.inputTokens, Buffer.byteLength(JSON.stringify(bodyObj)) + 64) });
    let forwarded = 0;
    let notifyFirst: () => void = () => {};
    let releaseFirst: () => void = () => {};
    const firstEntered = new Promise<void>((r) => { notifyFirst = r; });
    const firstGate = new Promise<void>((r) => { releaseFirst = r; });
    const up = fakeServer(async (_req, body) => {
      forwarded++;
      if (forwarded === 1) {
        notifyFirst();
        await firstGate;
      }
      return anthropicJson(body.model, 50);
    });
    // The lease holds one worst-case reservation at a time, so a second request waits for the first to settle.
    const lease = BudgetRun.openLease({ runId: 'abort-wait', leaseUsd: oneWorst * 1.4, ledgerPath: ledger, maxOutputTokens: 128_000 });
    const proxy = new MeteringProxy({
      upstream: { anthropic: up.url },
      policy: { lease, env: { ANTHROPIC_API_KEY: 'sk-ant' }, maxOutputTokens: 128_000, reservationWaitMs: 5_000, usageLog: usage },
    });
    proxy.start();
    proxy.bind('s1', 'k1', 'tok-1');
    let first: Promise<Response> | null = null;
    try {
      first = post(proxy.port, bodyObj);
      await firstEntered;
      expect(forwarded).toBe(1);
      expect(lease.leaseState().inflight_count).toBe(1);
      const ac = new AbortController();
      const second = post(proxy.port, bodyObj, ac.signal).then((r) => String(r.status), (e) => (e as Error).name);
      // Wait for the second request to enter the near-cap reservation wait loop before aborting while first is still held.
      const waitFor499 = async () => {
        const deadline = Date.now() + 2_000;
        while (Date.now() < deadline) {
          if (existsSync(usage) && linesOf(usage).some((l) => l.status === 499)) return;
          await Bun.sleep(10);
        }
      };
      await Bun.sleep(80); // gstack-timing-ok: allow HTTP request to reach proxy reservation wait loop while first is held by latch
      ac.abort();
      expect(await second).toBe('AbortError');
      // The waiter is woken by the abort itself while first is still blocked on firstGate (cannot have settled).
      await waitFor499();
      expect(linesOf(usage).filter((l) => l.status === 499)).toHaveLength(1);
      releaseFirst();
      expect((await first).status).toBe(200);
      const meter = await proxy.finalize('k1');
      expect(forwarded).toBe(1);
      expect(meter.requests).toBe(1);
      const lines = linesOf(usage);
      expect(lines.filter((l) => l.outcome === 'forwarded')).toHaveLength(1);
      const canceled = lines.filter((l) => l.outcome === 'refused');
      expect(canceled).toHaveLength(1);
      expect(canceled[0].status).toBe(499);
      expect(canceled[0].reason).toContain('disconnected');
      expect(canceled[0].actual_usd).toBeUndefined();
      expect(lease.leaseState().inflight_count).toBe(0);
      expect(ledgerStatus({ ledgerPath: ledger, runId: 'abort-wait' }).totals.requests).toBe(1);
    } finally {
      releaseFirst();
      proxy.stop();
      up.stop();
      await first?.catch(() => {});
    }
  });

  test('a measured cost above the reservation survives the fallback settlement in SQLite, the meter and the usage line', async () => {
    // The upstream reports far more output than the request's max_tokens, so the measured cost is above the reservation.
    const up = fakeServer((_req, body) => anthropicJson(body.model, 50_000));
    const body = { model: 'claude-opus-5-5', max_tokens: 16, messages: [{ role: 'user', content: 'hi' }] };
    try {
      // 1. The measured settlement is rejected twice, then the fallback lands: it must carry the measured overshoot, not the reservation.
      const a = tmpLedger('overshoot-fallback');
      const leaseA = BudgetRun.openLease({ runId: 'overshoot-fb', leaseUsd: 50, ledgerPath: a.ledger, maxOutputTokens: 128_000 });
      const realSettle = leaseA.settle.bind(leaseA);
      const seen: Array<{ usd: number; unfinished?: boolean } | null> = [];
      leaseA.settle = ((id: string, val: { usd: number; unfinished?: boolean } | null) => {
        seen.push(val);
        if (val !== null && !val.unfinished) throw new Error('measured settle rejected');
        return realSettle(id, val);
      }) as typeof leaseA.settle;
      const proxyA = new MeteringProxy({ upstream: { anthropic: up.url }, policy: { lease: leaseA, env: { ANTHROPIC_API_KEY: 'sk-ant' }, maxOutputTokens: 128_000, usageLog: a.usage } });
      proxyA.start();
      proxyA.bind('s1', 'k1', 'tok-1');
      try {
        expect((await post(proxyA.port, body)).status).toBe(200);
        const meter = await proxyA.finalize('k1');
        const [line] = linesOf(a.usage);
        expect(line.measured_usd).toBeGreaterThan(line.reserved_usd);
        expect(seen).toHaveLength(3);
        expect(seen[2]).toEqual({ usd: line.measured_usd, unfinished: true });
        expect(line.settlement_fallback).toBe(true);
        expect(line.actual_usd).toBeCloseTo(line.measured_usd, 9);
        expect(meter.usd).toBeCloseTo(line.measured_usd, 9);
        expect(leaseA.summary().actual_usd).toBeCloseTo(line.measured_usd, 9);
        expect(leaseA.summary().inflight_reserved_usd).toBe(0);
        expect(meter.metering_errors).toBe(1);
        expect(reconcile('k1', meter, [line]).proxy_consistent).toBe(false);
      } finally {
        proxyA.stop();
      }

      // 2. Every settlement fails: nothing lands in SQLite, and the meter and the usage line still hold the measured overshoot.
      const b = tmpLedger('overshoot-failed');
      const leaseB = BudgetRun.openLease({ runId: 'overshoot-failed', leaseUsd: 50, ledgerPath: b.ledger, maxOutputTokens: 128_000 });
      leaseB.settle = (() => { throw new Error('simulated sqlite write failure'); }) as typeof leaseB.settle;
      const proxyB = new MeteringProxy({ upstream: { anthropic: up.url }, policy: { lease: leaseB, env: { ANTHROPIC_API_KEY: 'sk-ant' }, maxOutputTokens: 128_000, usageLog: b.usage } });
      proxyB.start();
      proxyB.bind('s1', 'k1', 'tok-1');
      try {
        expect((await post(proxyB.port, body)).status).toBe(200);
        const meter = await proxyB.finalize('k1');
        const [line] = linesOf(b.usage);
        expect(line.settle_failed).toBe(true);
        expect(line.measured_usd).toBeGreaterThan(line.reserved_usd);
        expect(line.actual_usd).toBeCloseTo(line.measured_usd, 9);
        expect(meter.usd).toBeCloseTo(line.measured_usd, 9);
        expect(meter.metering_errors).toBeGreaterThanOrEqual(1);
        expect(meter.last_metering_error).toContain('ledger settle failed');
      } finally {
        proxyB.stop();
      }
    } finally {
      up.stop();
    }
  });

  test('a locked ledger (SQLITE_BUSY) is tried once: no second or third write that would block the event loop again', async () => {
    const up = fakeServer((_req, body) => anthropicJson(body.model, 50_000));
    const body = { model: 'claude-opus-5-5', max_tokens: 16, messages: [{ role: 'user', content: 'hi' }] };
    const busyErrors: Array<() => Error> = [
      // What BudgetRun.settle throws after Bun's SQLite waited the whole busy_timeout (budget-ledger.ts write()).
      () => new Error('settle x: the budget ledger /l.sqlite stayed locked by another process for 20 s; nothing was reserved.'),
      () => Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' }),
    ];
    try {
      for (const [i, make] of busyErrors.entries()) {
        const t = tmpLedger('busy-' + i);
        const lease = BudgetRun.openLease({ runId: 'busy-' + i, leaseUsd: 50, ledgerPath: t.ledger, maxOutputTokens: 128_000 });
        let attempts = 0;
        lease.settle = (() => { attempts++; throw make(); }) as typeof lease.settle;
        const proxy = new MeteringProxy({ upstream: { anthropic: up.url }, policy: { lease, env: { ANTHROPIC_API_KEY: 'sk-ant' }, maxOutputTokens: 128_000, usageLog: t.usage } });
        proxy.start();
        proxy.bind('s1', 'k1', 'tok-1');
        try {
          expect((await post(proxy.port, body)).status).toBe(200);
          const meter = await proxy.finalize('k1');
          expect(attempts).toBe(1);
          const [line] = linesOf(t.usage);
          expect(line.settle_failed).toBe(true);
          expect(line.settlement_fallback).toBeUndefined();
          expect(line.actual_usd).toBeCloseTo(Math.max(line.reserved_usd, line.measured_usd), 9);
          expect(meter.usd).toBeCloseTo(line.actual_usd, 9);
          expect(meter.metering_errors).toBe(1);
          // The entry stays open at its reservation, so the ledger still holds the request.
          expect(readLedgerKeySpend(t.ledger, 'busy-' + i, 'k1')).toEqual({ usd: line.reserved_usd, requests: 1, open: 1 });
        } finally {
          proxy.stop();
        }
      }
    } finally {
      up.stop();
    }
  });

  test('measured spend above a reservation whose settlement hit a locked ledger is still counted against the lease after the lock clears', async () => {
    // Request 1 asks for 16 output tokens and the upstream bills 50,000: its measured cost is far above its reservation.
    let forwarded = 0;
    const up = fakeServer((_req, body) => { forwarded++; return anthropicJson(body.model, forwarded === 1 ? 50_000 : 5); });
    const body = { model: 'claude-opus-5-5', max_tokens: 16, messages: [{ role: 'user', content: 'hi' }] };
    const priced = priceRequest('https://api.anthropic.com/v1/messages', body)!;
    const oneReserved = reservationUsd({ ...priced, inputTokens: Math.max(priced.inputTokens, Buffer.byteLength(JSON.stringify(body)) + 64) });
    const t = tmpLedger('unpersisted-overshoot');
    // The lease holds three such reservations, so SQLite alone (one open reservation) would admit request 2.
    const budget = oneReserved * 3;
    const lease = BudgetRun.openLease({ runId: 'unpersisted-overshoot', leaseUsd: budget, ledgerPath: t.ledger, maxOutputTokens: 128_000 });
    const realSettle = lease.settle.bind(lease);
    let locked = true;
    lease.settle = ((id: string, val: Parameters<typeof realSettle>[1]) => {
      if (locked) throw Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' });
      return realSettle(id, val);
    }) as typeof lease.settle;
    const proxy = new MeteringProxy({ upstream: { anthropic: up.url }, policy: { lease, env: { ANTHROPIC_API_KEY: 'sk-ant' }, maxOutputTokens: 128_000, usageLog: t.usage } });
    proxy.start();
    proxy.bind('s1', 'k1', 'tok-1');
    const savedWrite = process.stderr.write;
    process.stderr.write = (() => true) as typeof process.stderr.write;
    try {
      expect((await post(proxy.port, body)).status).toBe(200);
      const [first] = linesOf(t.usage);
      expect(first.settle_failed).toBe(true);
      expect(first.reserved_usd).toBeCloseTo(oneReserved, 9);
      const excess = first.measured_usd - first.reserved_usd;
      expect(excess).toBeGreaterThan(budget);
      // The lock clears. SQLite holds the open reservation and nothing of the excess.
      locked = false;
      const st = lease.leaseState();
      expect(st.committed_usd).toBeCloseTo(oneReserved, 9);
      expect(st.committed_usd + oneReserved).toBeLessThanOrEqual(st.budget_usd);
      expect(st.committed_usd + excess + oneReserved).toBeGreaterThan(st.budget_usd);
      // Request 2 fits what SQLite shows and not what was spent: refused, never forwarded, nothing reserved.
      const second = await post(proxy.port, body);
      expect(second.status).toBe(402);
      const refusal = await second.text();
      expect(refusal).toContain('would take this run to $');
      expect(refusal).toContain('of measured spend above its reservation that the ledger could not record');
      expect(forwarded).toBe(1);
      const lines = linesOf(t.usage);
      expect(lines).toHaveLength(2);
      expect(lines[1].outcome).toBe('refused');
      // week.ts reads this reason as a lease stop (HE-WEEK-009), like the ledger's own refusal.
      expect(lines[1].reason).toMatch(/would take this run to \$[\d.]+, over its \$[\d.]+ budget/);
      expect(lease.leaseState().committed_usd).toBeCloseTo(oneReserved, 9);
      expect(readLedgerKeySpend(t.ledger, 'unpersisted-overshoot', 'k1')).toEqual({ usd: first.reserved_usd, requests: 1, open: 1 });
      const meter = await proxy.finalize('k1');
      expect(meter.requests).toBe(1);
      expect(meter.usd).toBeCloseTo(first.measured_usd, 9);
    } finally {
      process.stderr.write = savedWrite;
      proxy.stop();
      up.stop();
    }

    // The same lock without an overshoot (the measured cost is under the reservation) leaves no excess: later requests are served.
    const up2 = fakeServer((_req, b) => anthropicJson(b.model, 5));
    const t2 = tmpLedger('locked-no-overshoot');
    const lease2 = BudgetRun.openLease({ runId: 'locked-no-overshoot', leaseUsd: budget, ledgerPath: t2.ledger, maxOutputTokens: 128_000 });
    const realSettle2 = lease2.settle.bind(lease2);
    let locked2 = true;
    lease2.settle = ((id: string, val: Parameters<typeof realSettle2>[1]) => {
      if (locked2) throw Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' });
      return realSettle2(id, val);
    }) as typeof lease2.settle;
    const proxy2 = new MeteringProxy({ upstream: { anthropic: up2.url }, policy: { lease: lease2, env: { ANTHROPIC_API_KEY: 'sk-ant' }, maxOutputTokens: 128_000, usageLog: t2.usage } });
    proxy2.start();
    proxy2.bind('s1', 'k1', 'tok-1');
    process.stderr.write = (() => true) as typeof process.stderr.write;
    try {
      expect((await post(proxy2.port, body)).status).toBe(200);
      expect(linesOf(t2.usage)[0].settle_failed).toBe(true);
      locked2 = false;
      expect((await post(proxy2.port, body)).status).toBe(200);
      expect(linesOf(t2.usage)[1].outcome).toBe('forwarded');
    } finally {
      process.stderr.write = savedWrite;
      proxy2.stop();
      up2.stop();
    }
  });

  test('a cap refusal whose blocking reservation settled before the lease state was read is retried at once, not answered 402', async () => {
    let forwarded = 0;
    const up = fakeServer((_req, body) => { forwarded++; return anthropicJson(body.model, 5); });
    const body = { model: 'claude-opus-5-5', max_tokens: 16, messages: [{ role: 'user', content: 'hi' }] };
    const priced = priceRequest('https://api.anthropic.com/v1/messages', body)!;
    const oneReserved = reservationUsd({ ...priced, inputTokens: Math.max(priced.inputTokens, Buffer.byteLength(JSON.stringify(body)) + 64) });
    try {
      // 1. Another request holds a reservation that leaves no room. reserve() refuses; that reservation then settles at a
      //    fraction of its hold before the proxy reads the lease state, which shows room and nothing in flight.
      const a = tmpLedger('settle-race');
      const leaseA = BudgetRun.openLease({ runId: 'settle-race', leaseUsd: oneReserved * 1.5, ledgerPath: a.ledger, maxOutputTokens: 128_000 });
      const other = leaseA.reserve(oneReserved, 'anthropic:claude-opus-5-5 chat [k-other]');
      const realReserve = leaseA.reserve.bind(leaseA);
      let attempts = 0;
      leaseA.reserve = ((usd: number, desc: string) => {
        attempts++;
        try { return realReserve(usd, desc); }
        catch (e) {
          if (attempts === 1) leaseA.settle(other, { usd: oneReserved / 100 });
          throw e;
        }
      }) as typeof leaseA.reserve;
      const proxyA = new MeteringProxy({ upstream: { anthropic: up.url }, policy: { lease: leaseA, env: { ANTHROPIC_API_KEY: 'sk-ant' }, maxOutputTokens: 128_000, reservationWaitMs: 5_000, usageLog: a.usage } });
      proxyA.start();
      proxyA.bind('s1', 'k1', 'tok-1');
      try {
        expect((await post(proxyA.port, body)).status).toBe(200);
        expect(attempts).toBe(2);
        expect(forwarded).toBe(1);
        const lines = linesOf(a.usage);
        expect(lines).toHaveLength(1);
        expect(lines[0].outcome).toBe('forwarded');
        expect(leaseA.leaseState().inflight_count).toBe(0);
      } finally {
        proxyA.stop();
      }

      // 2. The retry is bounded: a reserve() that keeps refusing while the state shows room and nothing in flight is a 402 after two retries.
      const b = tmpLedger('settle-race-bounded');
      const leaseB = BudgetRun.openLease({ runId: 'settle-race-bounded', leaseUsd: 50, ledgerPath: b.ledger, maxOutputTokens: 128_000 });
      let refusals = 0;
      leaseB.reserve = ((usd: number, desc: string) => {
        refusals++;
        throw new Error(`${desc}: reserving $${usd.toFixed(4)} would take this run to $51.0000, over its $50.00 budget`);
      }) as typeof leaseB.reserve;
      const proxyB = new MeteringProxy({ upstream: { anthropic: up.url }, policy: { lease: leaseB, env: { ANTHROPIC_API_KEY: 'sk-ant' }, maxOutputTokens: 128_000, reservationWaitMs: 5_000, usageLog: b.usage } });
      proxyB.start();
      proxyB.bind('s1', 'k1', 'tok-1');
      try {
        expect((await post(proxyB.port, body)).status).toBe(402);
        expect(refusals).toBe(3);
      } finally {
        proxyB.stop();
      }

      // 3. A refusal that is not a cap refusal (a locked ledger) is never retried: each try would block for the busy timeout.
      const c = tmpLedger('settle-race-locked');
      const leaseC = BudgetRun.openLease({ runId: 'settle-race-locked', leaseUsd: 50, ledgerPath: c.ledger, maxOutputTokens: 128_000 });
      let lockedTries = 0;
      leaseC.reserve = (() => {
        lockedTries++;
        throw new Error('reserve: the budget ledger /l.sqlite stayed locked by another process for 20 s; nothing was reserved.');
      }) as typeof leaseC.reserve;
      const proxyC = new MeteringProxy({ upstream: { anthropic: up.url }, policy: { lease: leaseC, env: { ANTHROPIC_API_KEY: 'sk-ant' }, maxOutputTokens: 128_000, reservationWaitMs: 5_000, usageLog: c.usage } });
      proxyC.start();
      proxyC.bind('s1', 'k1', 'tok-1');
      try {
        expect((await post(proxyC.port, body)).status).toBe(402);
        expect(lockedTries).toBe(1);
        expect(forwarded).toBe(1);
      } finally {
        proxyC.stop();
      }
    } finally {
      up.stop();
    }
  });

  test('an error after a non-streamed answer was settled is a 502 with one charge: no failed line, no upstream failure count', async () => {
    // An upstream answer whose status cannot be passed on (999) makes building the client response throw after settle().
    const answered = (json: unknown) => (async () => ({
      status: 999, ok: true, headers: new Headers({ 'content-type': 'application/json' }), body: new Response(JSON.stringify(json)).body,
    })) as unknown as typeof fetch;

    // 1. An unpriced (unbounded) request: there is no ledger entry, and it used to fall into failed().
    const a = tmpLedger('post-settle-unbounded');
    const leaseA = BudgetRun.openLease({ runId: 'post-settle-a', leaseUsd: 10, ledgerPath: a.ledger, maxOutputTokens: 128_000 });
    const proxyA = new MeteringProxy({ fetchImpl: answered({ data: [] }), policy: { lease: leaseA, env: { OPENAI_API_KEY: 'sk-oai' }, maxOutputTokens: 128_000, usageLog: a.usage } });
    proxyA.start();
    proxyA.bind('s1', 'k1', 'tok-1');
    try {
      const r = await fetch(`http://127.0.0.1:${proxyA.port}/s1/openai/v1/models`, { headers: { authorization: 'Bearer tok-1' } });
      expect(r.status).toBe(502);
      expect(await r.text()).toContain('after the upstream answered');
      const meter = await proxyA.finalize('k1');
      const lines = linesOf(a.usage);
      expect(lines).toHaveLength(1);
      expect(lines[0].outcome).toBe('forwarded');
      expect(lines[0].actual_usd).toBe(0);
      expect(meter.requests).toBe(1);
      expect(meter.upstream?.failed ?? 0).toBe(0);
      expect(meter.metering_errors ?? 0).toBe(0);
      expect(proxyA.status().failed).toBe(0);
    } finally {
      proxyA.stop();
    }

    // 2. A priced request whose usage line cannot be written: charged once at its measured cost, with a metering error.
    const b = tmpLedger('post-settle-bounded');
    const unwritableLog = join(b.dir, 'log-is-a-dir');
    mkdirSync(unwritableLog, { recursive: true });
    const leaseB = BudgetRun.openLease({ runId: 'post-settle-b', leaseUsd: 10, ledgerPath: b.ledger, maxOutputTokens: 128_000 });
    const proxyB = new MeteringProxy({
      fetchImpl: answered({ id: 'm', type: 'message', role: 'assistant', content: [{ type: 'text', text: 'ok' }], model: 'claude-opus-5-5', stop_reason: 'end_turn', usage: { input_tokens: 100, output_tokens: 25 } }),
      policy: { lease: leaseB, env: { ANTHROPIC_API_KEY: 'sk-ant' }, maxOutputTokens: 128_000, usageLog: unwritableLog },
    });
    proxyB.start();
    proxyB.bind('s1', 'k1', 'tok-1');
    try {
      const r = await post(proxyB.port, { model: 'claude-opus-5-5', max_tokens: 1024, messages: [{ role: 'user', content: 'hi' }] });
      expect(r.status).toBe(502);
      const meter = await proxyB.finalize('k1');
      const held = readLedgerKeySpend(b.ledger, 'post-settle-b', 'k1');
      expect(held.requests).toBe(1);
      expect(held.open).toBe(0);
      expect(held.usd).toBeGreaterThan(0);
      expect(meter.requests).toBe(1);
      expect(meter.usd).toBeCloseTo(held.usd, 9);
      expect(meter.unpriced).toBe(0);
      expect(meter.upstream?.failed ?? 0).toBe(0);
      expect(meter.metering_errors).toBeGreaterThanOrEqual(1);
      expect(proxyB.status().failed).toBe(0);
    } finally {
      proxyB.stop();
    }
  });
});
