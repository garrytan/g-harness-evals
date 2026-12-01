import { expect, test } from 'bun:test';
import { parseClusters, parseRate, plannedClusters, repoClusters, repoPower } from '../../scripts/review-proven-bugs/score/power.ts';
import { synth } from './fixture.ts';

test('repo clusters count counted bug PRs per repo', () => {
  const s = synth({ repos: 6, bugsPerRepo: 3, cleanPerRepo: 1, seed: 1, cells: [], rates: {} });
  expect(repoClusters(s.suite)).toEqual([3, 3, 3, 3, 3, 3]);
  expect(plannedClusters(50, 150)).toEqual(Array(50).fill(3));
  expect(plannedClusters(4, 6)).toEqual([2, 2, 1, 1]);
});

test('parseClusters and parseRate parse drawn cluster specs and fractional plain rates', () => {
  const drawn = parseClusters('46x1,24x2,16x3,2x4');
  expect(drawn.length).toBe(88);
  expect(drawn.reduce((s, n) => s + n, 0)).toBe(150);
  expect(drawn.filter((n) => n === 1).length).toBe(46);
  expect(drawn.filter((n) => n === 2).length).toBe(24);
  expect(drawn.filter((n) => n === 3).length).toBe(16);
  expect(drawn.filter((n) => n === 4).length).toBe(2);
  expect(parseClusters('1,2,3')).toEqual([1, 2, 3]);
  expect(parseRate('2/12')).toBeCloseTo(2 / 12, 12);
  expect(parseRate('4/12')).toBeCloseTo(4 / 12, 12);
  expect(parseRate('0.25')).toBe(0.25);
  expect(() => parseClusters('1x3')).toThrow('at least 2');
  expect(() => parseRate('1')).toThrow('strictly between 0 and 1');
});

test('the MDD is no smaller at the Holm level than at 0.05, and no smaller with repo dependence', () => {
  const p = repoPower(plannedClusters(40, 120), 0.26, { harnesses: 3, dependence: [0, 0.5], spread: 2, sims: 200, seed: 1 });
  expect(p.rows.map((r) => [Number(r.alpha.toFixed(4)), r.dependence])).toEqual([[0.05, 0], [0.05, 0.5], [0.0167, 0], [0.0167, 0.5]]);
  const m = p.rows.map((r) => r.result.mdd_points!);
  expect(m.every((x) => x > 5 && x < 40)).toBe(true);
  expect(m[2]!).toBeGreaterThanOrEqual(m[0]!);
  expect(m[1]!).toBeGreaterThanOrEqual(m[0]! - 1);
});
