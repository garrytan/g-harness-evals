// Value: protects=priceOnDate never reads ambient wall clock (new Date() / Date.now()), so scheduled price hikes such
// as Google's 2026-12-01 Carbon 2x step never flip deterministic unit tests red on a calendar rollover; fails_when=
// priceOnDate accepts an omitted or invalid Date, falls back to new Date(), or runner/pricing/model-pricing.ts introduces
// ambient wall-clock calls; why_new=calendar rollover CI outage on 2026-12-01T00:00Z; seam=real pricing table and
// model-pricing.ts source; no_claim=live provider invoices.

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { priceOnDate, type ModelPricing } from '../runner/pricing/model-pricing.ts';

const ROOT = join(import.meta.dir, '..');

describe('priceOnDate explicit clock discipline', () => {
  const scheduled: ModelPricing = {
    input: 2.0,
    output: 10.0,
    cache_read: 0.1,
    rate_change: { from: '2026-12-01', input: 4.0, output: 20.0, cache_read: 0.2 },
  };

  test('selects the exact scheduled tier from the explicit Date across the 2026-12-01 boundary', () => {
    const before = priceOnDate(scheduled, new Date('2026-11-30T23:59:59Z'));
    expect(before.input).toBe(2.0);
    expect(before.output).toBe(10.0);
    expect(before.cache_read).toBe(0.1);
    expect(before.rate_change).toBeUndefined();

    const onBoundary = priceOnDate(scheduled, new Date('2026-12-01T00:00:00Z'));
    expect(onBoundary.input).toBe(4.0);
    expect(onBoundary.output).toBe(20.0);
    expect(onBoundary.cache_read).toBe(0.2);
    expect(onBoundary.rate_change).toBeUndefined();
  });

  test('throws HE-RUN-002 when Date is omitted or invalid', () => {
    expect(() => priceOnDate(scheduled, undefined as unknown as Date)).toThrow(/HE-RUN-002/);
    expect(() => priceOnDate(scheduled, new Date('not-a-date'))).toThrow(/HE-RUN-002/);
  });

  test('runner/pricing/model-pricing.ts contains no ambient new Date() or Date.now() calls', () => {
    const src = readFileSync(join(ROOT, 'runner/pricing/model-pricing.ts'), 'utf8');
    const code = src.split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');
    expect(code).not.toMatch(/\bnew\s+Date\s*\(\s*\)/);
    expect(code).not.toMatch(/\bDate\.now\s*\(/);
  });
});
