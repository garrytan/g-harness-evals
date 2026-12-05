/**
 * Carbon's 2026-12-01 rate change (the rate_change of its rows in runner/pricing/prices-2026-11-16.json) as every price
 * reader sees it. Each reader passes the date its price applies to through priceOnDate (runner/pricing/model-pricing.ts):
 * the line's time for the cost split and the caching repricing, the manifest's planning time for the run ceiling, and the
 * day a rerun, plan or smoke lease is sized for the replicate estimate, the frontier Harbor per-call reserve and the smoke
 * lease. A price read on 2026-11-30 is Google's introductory $2, $10 and $0.10; one read on 2026-12-01 is $4, $20 and $0.20.
 */
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TrialRecord } from '../runner/contracts.ts';
import { chatPrice, reservationUsd } from '../runner/ledger/budget-ledger.ts';
import type { UsageLine } from '../runner/proxy/metering-proxy.ts';
import { ceilingUsd, type Cell } from '../runner/run.ts';
import { clusteredPairedDelta, seededRandom } from '../runner/stats/paired.ts';
import { splitRow } from '../scripts/anatomy/cost-split.ts';
import { repricing } from '../scripts/baseline-endpoints.ts';
import { perCallReserveUsd } from '../scripts/frontier-harbor/plan.ts';
import { estimate } from '../scripts/replicate.ts';
import { callReservationUsd } from '../scripts/ubicloud/smoke-lease.ts';

const NOV = new Date('2026-11-30T23:59:59Z'), DEC = new Date('2026-12-01T00:00:00Z');
const OR = 'openrouter:google/gemini-4-carbon';
const RATES = [[NOV, { input: 2, output: 10, cache_read: 0.1 }], [DEC, { input: 4, output: 20, cache_read: 0.2 }]] as const;

describe("Carbon's rate change in every price reader", () => {
  test('the ledger lookup (chatPrice) prices a canonical row on the day it is given, and never returns the rate change itself', () => {
    for (const [at, rates] of RATES) {
      for (const id of [OR, 'google:gemini-4-carbon']) {
        const price = chatPrice(id, at)!;
        expect(price).toMatchObject(rates);
        expect('rate_change' in price).toBe(false);
      }
    }
  });

  test("a run's ceiling is priced on the day the manifest is planned", () => {
    const cell = { id: 'c', harness: 'pi', model: OR, slice: 'smoke', split: 'dev', repetitions: 1, ceiling: { input_tokens: 1_000_000, output_tokens: 100_000 } } as unknown as Cell;
    expect(ceilingUsd(cell, NOV)).toBeCloseTo(3, 12);
    expect(ceilingUsd(cell, DEC)).toBeCloseTo(6, 12);
  });

  test("frontier Harbor's per-call reserve and the smoke lease's call reservation are priced on the day they are sized for", () => {
    expect(perCallReserveUsd(OR, undefined, DEC)).toBeCloseTo(2 * perCallReserveUsd(OR, undefined, NOV), 12);
    expect(perCallReserveUsd('google:gemini-4-carbon', undefined, DEC)).toBeCloseTo(2 * perCallReserveUsd('google:gemini-4-carbon', undefined, NOV), 12);
    expect(callReservationUsd({ chatPrice, reservationUsd }, OR, 1_000, NOV)).toBeCloseTo((50_000 * 2.1875 + 1_000 * 10) / 1e6, 12);
    expect(callReservationUsd({ chatPrice, reservationUsd }, OR, 1_000, DEC)).toBeCloseTo((50_000 * 4.375 + 1_000 * 20) / 1e6, 12);
  });

  test('the cost split prices each line at the rates of its own day', () => {
    for (const [at, r] of RATES) {
      const c = splitRow({ at: at.toISOString(), key: 'trial-token:r/c/t/r1', provider: 'openrouter', route: '/v1/chat/completions', model: 'google/gemini-4-carbon',
        outcome: 'forwarded', input_tokens: 30_000, cached_tokens: 20_000, output_tokens: 1_000, cache_write_tokens: 0, actual_usd: (10_000 * r.input + 20_000 * r.cache_read + 1_000 * r.output) / 1e6 });
      expect([c.cache_read_usd, c.output_usd]).toEqual([20_000 * r.cache_read / 1e6, 1_000 * r.output / 1e6]);
      expect(Math.abs(c.remainder_usd)).toBeLessThan(1e-12);
    }
  });

  test('the caching repricing prices each line at the input and output rates of its own day', () => {
    const kit = { clusteredPairedDelta, seededRandom };
    for (const [at, r] of RATES) {
      const trial = { trial_id: 'r/c/t/r1', cell: 'c', task: 't', termination: 'completed', usage: { meter_id: 'trial-token:r/c/t/r1', input_tokens: 30_000, output_tokens: 1_000, cached_tokens: 20_000, usd: 0.01 } } as unknown as TrialRecord;
      const line: UsageLine = { at: at.toISOString(), key: 'trial-token:r/c/t/r1', provider: 'openrouter', route: '/v1/chat/completions', model: 'google/gemini-4-carbon', outcome: 'forwarded',
        input_tokens: 30_000, output_tokens: 1_000, cached_tokens: 20_000, actual_usd: 0.01 };
      const out = repricing('c', [trial], new Set(), { files: ['proxy-usage.ndjson'], lines: [line] }, kit, { seed: 7, draws: 100 });
      expect(out.repriced_usd!).toBeCloseTo((30_000 * r.input + 1_000 * r.output) / 1e6, 12);
    }
  });

  test('the replicate estimate reprices a November run at the rates of the day it is made, so a rerun from 2026-12-01 costs twice as much', () => {
    const results = mkdtempSync(join(tmpdir(), 'price-on-date-replicate-'));
    const usd = (10_000 * 2 + 20_000 * 0.1 + 1_000 * 10) / 1e6;
    writeFileSync(join(results, 'trials.jsonl'), JSON.stringify({ trial_id: 'run/c/t/r1', cell: 'c', task: 't', grade: 'pass', wall_ms: 60_000, usage: { usd, refused: 0 } }) + '\n');
    writeFileSync(join(results, 'proxy-usage.ndjson'), JSON.stringify({ at: '2026-11-20T00:00:00.000Z', key: 'trial-token:run/c/t/r1', provider: 'google', route: '/v1beta/models/gemini-4-carbon:generateContent',
      model: 'gemini-4-carbon', outcome: 'forwarded', input_tokens: 30_000, cached_tokens: 20_000, output_tokens: 1_000, actual_usd: usd }) + '\n');
    const bundle = { results, manifest: { run_id: 'run' } } as unknown as Parameters<typeof estimate>[0];
    const cell = { id: 'c', harness: 'gemini-cli', model: 'google:gemini-4-carbon' };
    expect(estimate(bundle, cell, 1, NOV)).toMatchObject({ repriced: 'per request', price_factor: 1 });
    expect(estimate(bundle, cell, 1, DEC)).toMatchObject({ repriced: 'approximate', price_factor: 2, expected_usd: Math.ceil(2 * usd * 100) / 100 });
  });
});
