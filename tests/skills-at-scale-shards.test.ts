// docs/benchmarks/2026-11-skills-at-scale/shards.json (internal-task): the counted shard map. Every counted cell sits in exactly one
// shard, a shard holds cells of one order block only (one harness at one rung, so one skill kit and one image build), no shard
// passes 8 estimated hours, and the leases fit inside the paid budget left after the money already spent.
// seam=the committed shard map, preregistration and cost receipt; no_claim=the hours a real shard takes.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const DIR = join(import.meta.dir, '..', 'docs', 'benchmarks', '2026-11-skills-at-scale');
const read = (f: string) => JSON.parse(readFileSync(join(DIR, f), 'utf8'));
const map = read('shards.json') as { paid_spent_usd: number; paid_budget_usd: number; max_vcpus: number; fanout_args: string[]; options: string[]; lease_multiplier: number; shards: Array<{ name: string; block: string; cells: string; est_hours: number; projected_usd: number; lease_usd: number; smoke_lease_usd: number }> };
const prereg = read('prereg.json') as { cells: Array<{ id: string; harness: string; rung: number }>; order: { blocks: Array<{ name: string; cells: string[] }> } };
const receipt = read('plan-cost-receipt.json') as { projection: { spent_usd: number; cells: Array<{ id: string; projected_usd: number }> } };

describe('the skills-at-scale shard map', () => {
  test('every counted cell is in exactly one shard, and every shard name is unique', () => {
    const placed = map.shards.flatMap((s) => s.cells.split(','));
    expect(placed.slice().sort()).toEqual(prereg.cells.map((c) => c.id).sort());
    expect(new Set(map.shards.map((s) => s.name)).size).toBe(map.shards.length);
  });
  test('a shard holds cells of its one order block, so one harness at one rung', () => {
    for (const s of map.shards) {
      const block = prereg.order.blocks.find((b) => b.name === s.block)!;
      expect(block, s.name).toBeDefined();
      const cells = s.cells.split(',');
      for (const c of cells) expect(block.cells, s.name).toContain(c);
      const at = prereg.cells.filter((c) => cells.includes(c.id));
      expect(new Set(at.map((c) => c.harness + '@' + c.rung)).size, s.name).toBe(1);
    }
  });
  test('no shard passes 8 estimated hours, and each lease is the multiplier times its projection or less', () => {
    const projected = new Map(receipt.projection.cells.map((c) => [c.id, c.projected_usd]));
    for (const s of map.shards) {
      expect(s.est_hours, s.name).toBeLessThanOrEqual(8);
      const usd = s.cells.split(',').reduce((a, c) => a + projected.get(c)!, 0);
      expect(s.projected_usd, s.name).toBeCloseTo(usd, 2);
      expect(s.lease_usd, s.name).toBeLessThanOrEqual(usd * map.lease_multiplier + 1e-9);
      expect(s.lease_usd, s.name).toBeGreaterThan(usd);
    }
  });
  test('the leases and smoke leases together fit in the paid budget left after the paid spend the receipt records', () => {
    expect(map.paid_spent_usd).toBeCloseTo(receipt.projection.spent_usd, 2);
    for (const s of map.shards) expect(s.smoke_lease_usd, s.name).toBeGreaterThanOrEqual(1);
    const leases = map.shards.reduce((a, s) => a + s.lease_usd + s.smoke_lease_usd, 0);
    expect(leases).toBeLessThanOrEqual(map.paid_budget_usd - receipt.projection.spent_usd);
  });
  test('the fan-out is held to 208 vCPUs on its own command line, and each smoke runs one cell', () => {
    expect(map.max_vcpus).toBeLessThanOrEqual(208);
    expect(map.fanout_args).toEqual(['--max-vcpus', String(map.max_vcpus)]);
    expect(readFileSync(join(import.meta.dir, '..', 'scripts', 'ubicloud', 'fanout.sh'), 'utf8')).toContain('--max-vcpus) max_vcpus=$2');
    expect(map.options).toContain('--smoke-first-cell');
  });
});
