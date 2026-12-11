// review-proven-bugs budget guard (rig/budget-guard.ts) on budget-ledger.ts's LedgerRunStatus / ledgerTotals and
// stopReached, keyless: settled spend and in-flight reservations come back apart, and the guard stops on settled + the
// in-flight bound, never on committed_usd. The fixture is Stage-0's shape: $9 settled ($7.75 measured + $1.25 charged
// reservation) and open reservations that made committed pass the old $16 start rule.
import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { boundedInputTokens, BudgetRun, closeLedgers, ledgerStatus, priceRequest, reservationUsd, stopReached } from '../../runner/ledger/budget-ledger.ts';
import { C1, guard, guardSpend, parseBound, perArm, perArmLeaseUsd, REQUESTED_OUTPUT, requestedUsd } from '../../scripts/review-proven-bugs/rig/budget-guard.ts';

const ROOT = resolve(import.meta.dir, '..', '..');
const tmp = mkdtempSync(join(tmpdir(), 'rpb-guard-'));
afterAll(() => { closeLedgers(); rmSync(tmp, { recursive: true, force: true }); });
const tag = (trial: string) => 'anthropic:claude-opus-5-5 messages [trial-token:' + trial + ']';

function stage0Ledger(file: string) {
  const lease = BudgetRun.openLease({ runId: 'rpb-stage0b', leaseUsd: 60, ledgerPath: file });
  const a = lease.reserve(3, tag('rpb-H1-plain-u1-p1'));
  lease.settle(a, { usd: 5.5 });
  const b = lease.reserve(4, tag('rpb-H2-plain-u1-p1'));
  lease.settle(b, { usd: 2.25 });
  const c = lease.reserve(1.25, tag('rpb-H2-plain-u2-p1'));
  lease.settle(c, null);
  lease.reserve(7.24, tag('rpb-H1-told-u1-p1'));
  lease.reserve(2.92, tag('rpb-H1-told-u1-p1'));
  return lease;
}

describe('guardSpend on main ledger fields', () => {
  const file = join(tmp, 'a.sqlite');
  stage0Ledger(file);
  test('settled, measured and in-flight reservations match ledgerStatus, with the sessions in flight', () => {
    const s = guardSpend({ ledgerPath: file });
    const st = ledgerStatus({ ledgerPath: file, runId: 'rpb-stage0b' });
    expect(s.measured_usd).toBeCloseTo(7.75, 6);
    expect(s.settled_usd).toBeCloseTo(9, 6);
    expect(s.inflight_reserved_usd).toBeCloseTo(10.16, 6);
    expect(s.in_flight_requests).toBe(2);
    expect(s.max_inflight_reserved_usd).toBeCloseTo(7.24, 6);
    expect(s.in_flight_sessions).toEqual(['trial-token:rpb-H1-told-u1-p1']);
    expect(s.settled_usd).toBeCloseTo(st.run!.settled_usd, 6);
    expect(s.measured_usd).toBeCloseTo(st.run!.measured_usd, 6);
    expect(s.inflight_reserved_usd).toBeCloseTo(st.run!.inflight_reserved_usd, 6);
    expect(s.max_inflight_reserved_usd).toBeCloseTo(st.run!.max_inflight_reserved_usd, 6);
    expect(st.totals.committed_usd).toBeCloseTo(19.16, 6);
    expect(guardSpend({ ledgerPath: file, runIds: ['other-run'] }).settled_usd).toBe(0);
  });
  test('an untagged open entry still counts', () => {
    const untaggedFile = join(tmp, 'untagged.sqlite');
    const lease = BudgetRun.openLease({ runId: 'r', leaseUsd: 20, ledgerPath: untaggedFile });
    lease.reserve(2, 'x');
    const r = lease.reserve(3, 'y');
    lease.settle(r, { usd: 1 });
    expect(guardSpend({ ledgerPath: untaggedFile })).toMatchObject({ settled_usd: 1, inflight_reserved_usd: 2, max_inflight_reserved_usd: 2, in_flight_requests: 1, in_flight_sessions: ['untagged'] });
  });
});

describe('guard', () => {
  const s = guardSpend({ ledgerPath: join(tmp, 'a.sqlite') });
  test('the old committed rule would stop at $16; settled plus the largest in-flight reservation does not', () => {
    expect(s.settled_usd + s.inflight_reserved_usd).toBeGreaterThan(16);
    const d = guard(s, { hardStopUsd: 20, inFlightBound: 'largest', maxSessions: null, sessionsMatching: null });
    expect(d).toMatchObject({ stop: false, reason: null });
    expect(d.exposure_usd).toBeCloseTo(16.24, 6);
  });
  test('the bound is a parameter: all, largest, dollars, and agrees with stopReached at bound 0', () => {
    expect(guard(s, { hardStopUsd: 19, inFlightBound: 'all', maxSessions: null, sessionsMatching: null }).stop).toBe(true);
    expect(guard(s, { hardStopUsd: 19, inFlightBound: 'largest', maxSessions: null, sessionsMatching: null }).stop).toBe(false);
    expect(guard(s, { hardStopUsd: 19, inFlightBound: 10.5, maxSessions: null, sessionsMatching: null }).reason).toContain('reaches the $19.00 hard stop');
    const st = ledgerStatus({ ledgerPath: join(tmp, 'a.sqlite'), runId: 'rpb-stage0b' });
    expect(guard(s, { hardStopUsd: 9, inFlightBound: 0, maxSessions: null, sessionsMatching: null }).stop).toBe(stopReached(st.run!, 9));
    expect(guard(s, { hardStopUsd: 9.01, inFlightBound: 0, maxSessions: null, sessionsMatching: null }).stop).toBe(stopReached(st.run!, 9.01));
    expect(parseBound('largest')).toBe('largest');
    expect(parseBound('2.5')).toBe(2.5);
    expect(() => parseBound('-1')).toThrow();
  });
  test('C1: $20 on settled + largest in flight, one told session at a time', () => {
    expect(C1).toMatchObject({ hardStopUsd: 20, inFlightBound: 'largest', maxSessions: 1 });
    expect(guard(s, C1).stop).toBe(false);
    const busy = guard(s, C1, { nextReservationUsd: 2.92 });
    expect(busy.stop).toBe(true);
    expect(busy.reason).toContain('1 session(s) still in flight');
    const idle = { ...s, inflight_reserved_usd: 0, in_flight_requests: 0, max_inflight_reserved_usd: 0, in_flight_sessions: [] };
    expect(guard(idle, C1, { nextReservationUsd: 7.24 }).stop).toBe(false);
    expect(guard({ ...idle, settled_usd: 13 }, C1, { nextReservationUsd: 7.24 }).stop).toBe(true);
    expect(guard({ ...idle, in_flight_sessions: ['trial-token:rpb-H1-plain-u3-p1'] }, C1, { nextReservationUsd: 2.92 }).stop).toBe(false);
  });
  test('the CLI exits 3 on a stop, 0 otherwise, and 64 on a missing ledger', () => {
    const run = (...a: string[]) => spawnSync(process.execPath, [join(ROOT, 'scripts/review-proven-bugs/rig/budget-guard.ts'), ...a], { encoding: 'utf8', env: { PATH: process.execPath.replace(/\/[^/]+$/, '') + ':/usr/local/bin:/usr/bin:/bin', HOME: tmp } });
    const ok = run('--ledger', join(tmp, 'a.sqlite'), '--mode', 'c1');
    expect(ok.status).toBe(0);
    expect(JSON.parse(ok.stdout)).toMatchObject({ stop: false, mode: 'c1' });
    expect(run('--ledger', join(tmp, 'a.sqlite'), '--mode', 'c1', '--start').status).toBe(3);
    expect(run('--ledger', join(tmp, 'a.sqlite'), '--hard-stop-usd', '19', '--in-flight-bound', 'all').status).toBe(3);
    expect(run('--ledger', join(tmp, 'missing.sqlite'), '--mode', 'c1').status).toBe(64);
  });
  test('the CLI refuses a non-numeric reservation or session cap and an unknown run id (exit 64)', () => {
    const run = (...a: string[]) => spawnSync(process.execPath, [join(ROOT, 'scripts/review-proven-bugs/rig/budget-guard.ts'), ...a], { encoding: 'utf8', env: { PATH: process.execPath.replace(/\/[^/]+$/, '') + ':/usr/local/bin:/usr/bin:/bin', HOME: tmp } });
    const file = join(tmp, 'cli-refuse.sqlite');
    stage0Ledger(file);
    const custom = ['--ledger', file, '--hard-stop-usd', '100', '--in-flight-bound', 'largest'];
    expect(run(...custom, '--start', '--next-reservation-usd', 'abc').status).toBe(64);
    expect(run(...custom, '--start', '--next-reservation-usd', '-1').status).toBe(64);
    expect(run(...custom, '--max-sessions', 'x').status).toBe(64);
    expect(run(...custom, '--max-sessions', '0').status).toBe(64);
    expect(run(...custom, '--run-id', 'rpb-stage0b-typo').status).toBe(64);
    expect(run(...custom, '--run-id', 'rpb-stage0b', '--max-sessions', '4', '--start', '--next-reservation-usd', '1.5').status).toBe(0);
  });
});

// Stage-0b's stop (2026-11-30T22:23:16Z): $12.8869 billed and one open gpt-6.2-astra reservation of $7.64841 from H1-told's
// second-model reader (codex exec, no max_output_tokens, so the proxy reserved the lease's whole 128,000-token cap), which
// settled at $0.1342. C1's largest bound stopped the run; the request asked for far less.
describe('Stage-0b: the astra reader that reserved $7.65 and settled at $0.13', () => {
  const file = join(tmp, 'stage0b.sqlite');
  const run = 'review-proven-bugs-stage0b';
  const lease = BudgetRun.openLease({ runId: run, leaseUsd: 45, ledgerPath: file, maxOutputTokens: 128_000 });
  const settled = lease.reserve(3, tag('rpb-s0b-h1-plain-a'));
  lease.settle(settled, { usd: 12.8869 });
  // With token-level boundedInputTokens reservations (~63,211 bounded input tokens for Stage-0b's ~252 KB body):
  // reserved_usd = (63,211 * $10/M + 128,000 * $40/M) / 1e6 = $5.75211
  const stage0bReserved = (63_211 * 10 + 128_000 * 40) / 1e6;
  const astra = lease.reserve(stage0bReserved, 'openai:gpt-6.2-astra chat [trial-token:rpb-s0b-h1-told-mx3tpx8rnei]');
  const expectedStage0bReq = (63_211 * 10 + REQUESTED_OUTPUT['openai:gpt-6.2-astra']! * 40) / 1e6;
  test('C1 (largest reservation) counts the full 128k cap; requested bound replaces only the 128k output cap', () => {
    const g = guardSpend({ ledgerPath: file, runIds: [run] });
    expect(g.settled_usd).toBeCloseTo(12.8869, 6);
    expect(g.max_inflight_reserved_usd).toBeCloseTo(stage0bReserved, 6);
    expect(g.requested_largest_usd).toBeCloseTo(expectedStage0bReq, 5);
    expect(g.requested_largest_usd).toBeCloseTo(1.28747, 5);
    const d = guard(g, { ...C1, inFlightBound: 'requested' });
    expect(d).toMatchObject({ stop: false, reason: null });
    expect(d.exposure_usd).toBeCloseTo(12.8869 + expectedStage0bReq, 5);
  });
  test('a request that states its own limit (Claude Code always sends max_tokens) keeps its reservation', () => {
    expect(requestedUsd({ description: tag('x'), reserved_usd: 4.635, created_at: '2026-11-30T22:00:00Z' }, 128_000)).toBe(4.635);
    expect(requestedUsd({ description: 'openai:gpt-6.2-sol chat [k]', reserved_usd: 0.9, created_at: '2026-11-30T22:00:00Z' }, 128_000)).toBe(0.9);
    expect(requestedUsd({ description: 'openai:gpt-6.2-sol chat [k]', reserved_usd: 1.439, created_at: '2026-11-30T22:00:00Z' }, null)).toBe(1.439);
    // 1.31975 on sol = (15,900 bounded input tokens * $2.5/M + 128,000 * $10/M) / 1e6
    const solReserved = (15_900 * 2.5 + 128_000 * 10) / 1e6;
    const expectedSolReq = (15_900 * 2.5 + REQUESTED_OUTPUT['openai:gpt-6.2-sol']! * 10) / 1e6;
    expect(requestedUsd({ description: 'openai:gpt-6.2-sol chat [k]', reserved_usd: solReserved, created_at: '2026-11-30T22:00:00Z' }, 128_000)).toBeCloseTo(expectedSolReq, 6);
  });
  test('token-based proxy reservations align with requestedUsd across short and >272k long-prompt tiers', () => {
    const ts = '2026-12-01T01:46:53Z';
    // Live end-to-end check building reserved_usd directly through priceRequest + boundedInputTokens + reservationUsd
    // so budget-guard.ts and metering-proxy.ts cannot drift apart again.
    const body = {
      model: 'gpt-6.2-astra',
      max_output_tokens: 128_000,
      input: 'export function review(diff: string) { return diff.split("\n").length; }\n'.repeat(3_500),
    };
    const raw = JSON.stringify(body);
    const price = priceRequest('https://api.openai.com/v1/responses', body, { now: new Date(ts) })!;
    const boundedTokens = boundedInputTokens(price, body, raw);
    expect(boundedTokens).toBeGreaterThan(50_000);
    expect(boundedTokens).toBeLessThan(272_000);
    const proxyRes = reservationUsd({ ...price, inputTokens: boundedTokens });
    const req = requestedUsd({ description: 'openai:gpt-6.2-astra chat [k]', reserved_usd: proxyRes, created_at: ts }, 128_000);
    const expectedReq = (boundedTokens * 10 + REQUESTED_OUTPUT['openai:gpt-6.2-astra']! * 40) / 1e6;
    expect(req).toBeCloseTo(expectedReq, 5);
    const split = { settled_usd: 12.7303, inflight_reserved_usd: proxyRes, max_inflight_reserved_usd: proxyRes, in_flight_sessions: ['trial-token:rpb-pilot-h1-installed-x'], requested_inflight_usd: req, requested_largest_usd: req };
    expect(guard(split, perArm(15, 'requested', false)).stop).toBe(false);

    // A genuinely huge body (>272k bounded input tokens) preserves long-prompt tier pricing.
    const hugeRes = (300_000 * 20 + 128_000 * 60) / 1e6;
    const hugeExpected = (300_000 * 20 + REQUESTED_OUTPUT['openai:gpt-6.2-astra']! * 60) / 1e6;
    expect(requestedUsd({ description: 'openai:gpt-6.2-astra chat [k]', reserved_usd: hugeRes, created_at: ts }, 128_000)).toBeCloseTo(hugeExpected, 5);

    // Active GPT-6.3 Astra (R160) also uses the 16,384-token Codex output bound across short and long-prompt tiers.
    expect(REQUESTED_OUTPUT['openai:gpt-6.3-astra']).toBe(16_384);
    const body63 = { ...body, model: 'gpt-6.3-astra' };
    const price63 = priceRequest('https://api.openai.com/v1/responses', body63, { now: new Date('2026-12-11T00:00:00Z') })!;
    const bounded63 = boundedInputTokens(price63, body63, JSON.stringify(body63));
    const res63 = reservationUsd({ ...price63, inputTokens: bounded63 });
    expect(requestedUsd({ description: 'openai:gpt-6.3-astra chat [k]', reserved_usd: res63, created_at: '2026-12-11T00:00:00Z' }, 128_000))
      .toBeCloseTo((bounded63 * 10 + REQUESTED_OUTPUT['openai:gpt-6.3-astra']! * 40) / 1e6, 5);
    expect(requestedUsd({ description: 'openai:gpt-6.3-astra chat [k]', reserved_usd: hugeRes, created_at: '2026-12-11T00:00:00Z' }, 128_000))
      .toBeCloseTo((300_000 * 20 + REQUESTED_OUTPUT['openai:gpt-6.3-astra']! * 60) / 1e6, 5);
  });
  test('per-arm lease: the arm budget is the stop and the in-flight bound is stated per arm', () => {
    const g = guardSpend({ ledgerPath: file, runIds: [run] });
    expect(perArm(25, 2, true)).toMatchObject({ hardStopUsd: 25, inFlightBound: 2, maxSessions: 1 });
    expect(perArm(25, 2, false)).toMatchObject({ maxSessions: null, sessionsMatching: null });
    expect(guard(g, perArm(15, 2, true)).stop).toBe(false);
    expect(guard(g, perArm(14.5, 2, true)).stop).toBe(true);
    expect(guard(g, perArm(14.5, 'requested', true)).stop).toBe(false);
    expect(guard(g, perArm(14, 'requested', true)).reason).toContain('reaches the $14.00 hard stop');
    expect(() => perArm(0, 2, false)).toThrow();
    expect(perArmLeaseUsd(25, 7.65, 2)).toBeCloseTo(40.3, 6);
  });
  test('once the astra request settles at $0.1342, nothing is in flight', () => {
    lease.settle(astra, { usd: 0.1342 });
    const g = guardSpend({ ledgerPath: file, runIds: [run] });
    expect(g.settled_usd).toBeCloseTo(13.0211, 6);
    expect(g.requested_largest_usd).toBe(0);
    expect(guard(g, { ...C1, inFlightBound: 'requested' }, { nextReservationUsd: 2.92 }).stop).toBe(false);
  });
  test('the CLI takes --mode per-arm and the requested bound', () => {
    const cli = (...a: string[]) => spawnSync(process.execPath, [join(ROOT, 'scripts/review-proven-bugs/rig/budget-guard.ts'), ...a], { encoding: 'utf8', env: { PATH: process.execPath.replace(/\/[^/]+$/, '') + ':/usr/local/bin:/usr/bin:/bin', HOME: tmp } });
    const ok = cli('--ledger', file, '--run-id', run, '--mode', 'per-arm', '--arm-budget-usd', '20', '--in-flight-bound', 'requested', '--told');
    expect(ok.status).toBe(0);
    expect(JSON.parse(ok.stdout)).toMatchObject({ stop: false, mode: 'per-arm', in_flight_bound: 'requested', hard_stop_usd: 20 });
    expect(cli('--ledger', file, '--run-id', run, '--mode', 'per-arm', '--arm-budget-usd', '13', '--in-flight-bound', '0.5').status).toBe(3);
    expect(cli('--ledger', file, '--mode', 'per-arm', '--arm-budget-usd', '13', '--in-flight-bound', 'largest').status).toBe(64);
    expect(cli('--ledger', file, '--mode', 'per-arm', '--in-flight-bound', '1').status).toBe(64);
  });
});

describe('requested in-flight bound sums all open requests across concurrent sessions (Item 8)', () => {
  const file = join(tmp, 'concurrent.sqlite');
  const run = 'review-proven-bugs-2026-12-h1-told';
  const lease = BudgetRun.openLease({ runId: run, leaseUsd: 200, ledgerPath: file, maxOutputTokens: 128_000 });
  const settled = lease.reserve(5, tag('rpb-cnt-h1-told-u1'));
  lease.settle(settled, { usd: 10 });
  // 8 concurrent open requests: 4 Claude Opus ($1.50 each, stated max_tokens) + 4 Codex Astra ($5.75211 token-bounded reserved, ~$1.28747 requested each)
  const astraRes = (63_211 * 10 + 128_000 * 40) / 1e6;
  for (let i = 0; i < 4; i++) lease.reserve(1.5, 'anthropic:claude-opus-5-5 messages [trial-token:rpb-cnt-h1-told-s' + i + ']');
  for (let i = 0; i < 4; i++) lease.reserve(astraRes, 'openai:gpt-6.2-astra chat [trial-token:rpb-cnt-h1-told-s' + (i + 4) + ']');

  const expectedSingleAstra = (63_211 * 10 + REQUESTED_OUTPUT['openai:gpt-6.2-astra']! * 40) / 1e6;
  const expectedSum = 4 * 1.5 + 4 * expectedSingleAstra;

  test('guardSpend sums requestedUsd across all 8 open requests while preserving requested_largest_usd', () => {
    const g = guardSpend({ ledgerPath: file, runIds: [run] });
    expect(g.in_flight_requests).toBe(8);
    expect(g.requested_largest_usd).toBeCloseTo(1.5, 5);
    expect(g.requested_inflight_usd).toBeCloseTo(expectedSum, 4);
    expect(g.requested_inflight_usd).toBeGreaterThan(g.requested_largest_usd * 6);
  });

  test('watcher stops on settled + sum(requestedUsd) even when settled + largest stays well below the cap', () => {
    const g = guardSpend({ ledgerPath: file, runIds: [run] });
    // settled $10 + sum ~$11.15 = ~$21.15; settled + largest = $11.50
    const dStop = guard(g, perArm(20, 'requested', true));
    expect(dStop.stop).toBe(true);
    expect(dStop.bound_usd).toBeCloseTo(expectedSum, 4);
    expect(dStop.exposure_usd).toBeCloseTo(10 + expectedSum, 4);

    // Budget of $22 covers settled + all 8 open requests (~$21.15), so watcher continues
    const dGo = guard(g, perArm(22, 'requested', true));
    expect(dGo.stop).toBe(false);

    // Start rule adds nextReservationUsd onto the open sum under 'requested'
    const dStart = guard(g, perArm(22, 'requested', false), { nextReservationUsd: 1.5 });
    expect(dStart.stop).toBe(true);
    expect(dStart.bound_usd).toBeCloseTo(expectedSum + 1.5, 4);
  });
});

