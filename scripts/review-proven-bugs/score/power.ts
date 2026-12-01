#!/usr/bin/env bun
// Smallest detectable difference for review-proven-bugs with repo clustering (plan decision E: "The frozen value is
// recomputed with repo clustering from the pilot's plain rate"). A thin wrapper over scripts/review-bugs/power.ts
// (noloss power, restated there): the clusters are repos, each holding its counted bug PRs (at most 4 per repo, one bug
// each), one pass per arm, and the MDD is reported at the two-sided 0.05 level and at the Holm level for the number of
// primary harnesses (0.05 / harnesses, the first Holm step). dependence is power.ts's within-cluster outcome
// correlation: the share of a repo's bugs whose catch draw is shared in a pass; the plan has no estimate yet, so the
// wrapper reports a sweep.
//
//   bun scripts/review-proven-bugs/score/power.ts (--suite <suite.json> | --clusters <spec> | --repos <n> --bugs <n>)
//     --plain-rate <share|a/b> [--harnesses 3] [--dependence 0,0.25,0.5] [--spread wide|narrow|<k>] [--sims 1000] [--seed 1] [--json]
import { readFileSync } from 'node:fs';
import { mdd, POWER_GOAL, PowerError, spreadValue, syntheticClusters, type MddResult } from '../../review-bugs/power.ts';
import { fail, ScoreError } from './score.ts';
import type { Suite } from './types.ts';

/** Counted bug PRs per repo, in repo order. */
export function repoClusters(suite: Suite): number[] {
  const by = new Map<string, number>();
  for (const u of suite.units) if (u.kind === 'bug' && u.pool === 'counted') by.set(u.repo, (by.get(u.repo) ?? 0) + 1);
  if (by.size < 2) fail('the suite has fewer than 2 repos with counted bug units');
  return [...by.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, n]) => n);
}

/** Parses a cluster-size specification: run-length pairs like "46x1,24x2,16x3,2x4" or explicit sizes like "1,2,2,3". */
export function parseClusters(spec: string): number[] {
  const out: number[] = [];
  for (const part of spec.split(',').map((s) => s.trim()).filter(Boolean)) {
    const m = /^(\d+)\s*[x×]\s*(\d+)$/i.exec(part);
    if (m) {
      const count = Number(m[1]), size = Number(m[2]);
      if (!Number.isSafeInteger(count) || count < 1 || !Number.isSafeInteger(size) || size < 1) fail('--clusters token ' + JSON.stringify(part) + ' must use positive integers');
      for (let i = 0; i < count; i++) out.push(size);
    } else {
      const size = Number(part);
      if (!Number.isSafeInteger(size) || size < 1) fail('--clusters token ' + JSON.stringify(part) + ' must be <count>x<size> or a positive integer');
      out.push(size);
    }
  }
  if (out.length < 2) fail('--clusters needs at least 2 repo clusters');
  return out;
}

/** Parses a plain catch rate as a decimal share (0.1667) or fraction (2/12). */
export function parseRate(raw: string): number {
  const frac = /^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/.exec(raw.trim());
  const x = frac ? Number(frac[1]) / Number(frac[2]) : Number(raw);
  return Number.isFinite(x) && x > 0 && x < 1 ? x : fail('--plain-rate is a share strictly between 0 and 1, not ' + JSON.stringify(raw));
}

/** A planning design before the suite is frozen: bugs spread over repos as evenly as whole bugs allow. */
export const plannedClusters = (repos: number, bugs: number) => syntheticClusters(repos, bugs / repos);

export interface Row { alpha: number; dependence: number; result: MddResult }
export interface RepoPower { record: 'review-proven-bugs-power'; repos: number; bugs: number; plain_rate: number; harnesses: number; spread: number; sims: number; seed: number; rows: Row[] }

export function repoPower(clusters: number[], plainRate: number, o: { harnesses: number; dependence: number[]; spread: number; sims: number; seed: number }): RepoPower {
  if (!Number.isSafeInteger(o.harnesses) || o.harnesses < 1) fail('--harnesses is a positive whole number');
  const alphas = [...new Set([0.05, 0.05 / o.harnesses])];
  const rows = alphas.flatMap((alpha) => o.dependence.map((dependence) => ({ alpha, dependence, result: mdd(clusters, plainRate, { passes: 1, alpha, power: POWER_GOAL, spread: o.spread, dependence, sims: o.sims, seed: o.seed }) })));
  return { record: 'review-proven-bugs-power', repos: clusters.length, bugs: clusters.reduce((s, n) => s + n, 0), plain_rate: plainRate, harnesses: o.harnesses, spread: o.spread, sims: o.sims, seed: o.seed, rows };
}

export function renderText(p: RepoPower): string {
  const lines = ['| two-sided alpha | dependence | MDD (points) | power at MDD | power one point below |', '|---|---|---|---|---|'];
  for (const r of p.rows) lines.push('| ' + r.alpha.toFixed(4) + ' | ' + r.dependence + ' | ' + (r.result.mdd_points ?? 'not reached') + ' | ' + (r.result.power_at_mdd ? (r.result.power_at_mdd.power * 100).toFixed(1) + '%' : 'n/a') + ' | ' + (r.result.power_below ? (r.result.power_below.power * 100).toFixed(1) + '%' : 'n/a') + ' |');
  return p.bugs + ' bug PRs in ' + p.repos + ' repos, one pass per arm, plain catch rate ' + (p.plain_rate * 100).toFixed(1) + '%, ' + p.harnesses + ' primary harnesses, 80% power, ' + p.sims + ' runs per difference, seed ' + p.seed + ', beta concentration ' + p.spread + '. Method: scripts/review-bugs/power.ts (noloss power restated) over repo clusters.\n' + lines.join('\n') + '\n';
}

function main(argv: string[]): void {
  const flags = new Map<string, string>();
  for (let k = 0; k < argv.length; k++) {
    const a = argv[k]!;
    if (!['--suite', '--clusters', '--repos', '--bugs', '--plain-rate', '--harnesses', '--dependence', '--spread', '--sims', '--seed', '--json'].includes(a)) fail('power does not take ' + JSON.stringify(a));
    flags.set(a, a === '--json' ? 'true' : argv[++k] ?? fail(a + ' needs a value'));
  }
  const num = (n: string, fallback?: number) => {
    const raw = flags.get(n);
    if (raw === undefined) return fallback ?? fail('power needs ' + n);
    const x = Number(raw);
    return Number.isFinite(x) ? x : fail(n + ' is a number, not ' + JSON.stringify(raw));
  };
  const suite = flags.get('--suite');
  const clusterSpec = flags.get('--clusters');
  const clusters = suite ? repoClusters(JSON.parse(readFileSync(suite, 'utf8')) as Suite) : clusterSpec ? parseClusters(clusterSpec) : plannedClusters(num('--repos'), num('--bugs'));
  const dependence = (flags.get('--dependence') ?? '0,0.25,0.5').split(',').map(Number);
  if (!dependence.every((d) => d >= 0 && d <= 1)) fail('--dependence is a comma list of shares from 0 to 1');
  const plainRate = parseRate(flags.get('--plain-rate') ?? fail('power needs --plain-rate'));
  const p = repoPower(clusters, plainRate, { harnesses: num('--harnesses', 3), dependence, spread: spreadValue(flags.get('--spread') ?? 'wide'), sims: num('--sims', 1000), seed: num('--seed', 1) });
  process.stdout.write(flags.has('--json') ? JSON.stringify(p, null, 2) + '\n' : renderText(p));
}

if (import.meta.main) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    if (!(e instanceof ScoreError) && !(e instanceof PowerError)) throw e;
    process.stderr.write('power: ' + (e as Error).message + '\n');
    process.exit(2);
  }
}
