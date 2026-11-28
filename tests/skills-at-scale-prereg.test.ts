// Keyless checks of the frozen skills-at-scale plan (docs/benchmarks/2026-11-skills-at-scale/prereg.json) against the
// dated changes of 2026-11-24: private skill-requests cells with the frozen set digest, the interim units first, and the
// runner's paid cap at the paid budget.

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { imageCatalogOf, loadPrereg } from '../runner/run.ts';
import { insideDir } from '../runner/trial/skill-requests.ts';

const ROOT = join(import.meta.dir, '..');
const { prereg: p } = loadPrereg(join(ROOT, 'docs/benchmarks/2026-11-skills-at-scale/prereg.json'));

describe('the skills-at-scale preregistration', () => {
  test('every skill-requests cell is private, reads a set outside the checkout, and the set has a frozen digest', () => {
    const cells = p.cells.filter((c) => c.slice === 'skill-requests');
    expect(cells.length).toBe(51);
    for (const c of cells) {
      expect(c.private).toBe(true);
      expect(isAbsolute(c.requests!)).toBe(true);
      expect(insideDir(c.requests!, ROOT)).toBe(false);
      expect((p.inputs?.[c.requests!] as { sha256?: string }).sha256).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  test('preflight checks every set T cell\'s image against the catalog of its harness and rung', () => {
    const setT = p.cells.filter((c) => c.slice === 'skill-tasks');
    expect(setT.length).toBe(24);
    for (const c of setT) expect(imageCatalogOf(c, p.cells)).toBe('.skills-at-scale/cat' + c.rung + '/manifest.json');
    const plain = { id: 'x', harness: 'claude-code', model: 'm', slice: 'skill-tasks', split: 'dev', repetitions: 1 } as (typeof p.cells)[number];
    expect(imageCatalogOf(plain, p.cells)).toBeUndefined();
    expect(imageCatalogOf({ ...plain, skill_arm: 'native', rung: 999 }, p.cells)).toBeUndefined();
  });

  test('each 1,500-skill block runs the same interim requests first, and no other block names any', () => {
    const blocks = p.order!.blocks!;
    const at1500 = blocks.filter((b) => b.name.endsWith('-1500'));
    expect(at1500.map((b) => b.name).sort()).toEqual(['claude-code-1500', 'codex-1500', 'hermes-1500', 'pi-1500']);
    const first = at1500[0]!.first!;
    expect(first.length).toBe(204);
    expect(first.filter((id) => id.startsWith('l-n-')).length).toBe(60);
    for (const b of at1500) expect(b.first).toEqual(first);
    expect(blocks.filter((b) => !b.name.endsWith('-1500')).every((b) => b.first === undefined)).toBe(true);
    const tasks = new Set(p.tasks['skill-requests']);
    expect(first.every((id) => tasks.has(id))).toBe(true);
  });

  test('the runner\'s paid cap is the plan\'s paid budget, below the all-in stop', () => {
    const plan = readFileSync(join(ROOT, 'docs/benchmarks/2026-11-skills-at-scale/PREREGISTRATION.md'), 'utf8');
    const money = (re: RegExp) => Number(plan.match(re)![1]!.replace(/,/g, ''));
    expect(p.spend_cap_usd).toBe(money(/^- Paid budget: \$([\d,]+)$/m));
    expect(p.spend_cap_usd).toBeLessThan(money(/^- Spend stop: \$([\d,]+), all-in/m));
  });
});
