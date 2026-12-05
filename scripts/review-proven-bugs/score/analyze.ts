#!/usr/bin/env bun
// The analysis for review-proven-bugs (internal-task-a; plan sections "Analysis", "Verdicts per harness", and internal-task-b's
// rpb-blk H1 ruling). It reads the per-session table score.ts builds and gives, per harness cell:
//
// - single primary: told minus plain on any-severity judged catch (location gate within SLACK lines plus calibrated
//   cross-family judge match), paired by bug, with a 95% bootstrap range clustered by repo (clusteredPairedDelta from
//   runner/stats/paired.ts, 10,000 draws, fixed seed) and a two-sided Monte Carlo sign-flip p over repo clusters
//   (noloss-stats.ts mcSignFlip, the same functions score-mc.ts calls);
// - Holm over the primary cells (H1, H2, and H4 when it passes its gate) on the single primary; KEEP no longer needs a
//   second catch co-primary;
// - secondary rows: location-only catch (any severity), blocking-only catch (outside Holm), and blocking rate per arm
//   (labelled as a model trait); plus installed minus plain (descriptive) and any secondary harness row (versus:
//   H3 plain against H1 plain on the same units, outside Holm, with its own no_verdict line);
// - clean-PR false-alarm guardrails on the 50 clean PRs: (1) an any-severity guardrail (distinct places anchored on
//   changed lines outside neutral break zones, pinned by cleanDistinctPlaces in score.ts, treatment minus plain,
//   paired and clustered by repo, bounded by ANY_GUARD_LIMIT, proposed from pilot and frozen in prereg) beside (2) the
//   existing execution-checked blocking guard (bounded by GUARD_LIMIT = +0.3), plus secondary diagnostics: (3) paired
//   mean findings per clean PR (all findings, any severity, with 95% CI), (4) clean-PR any-finding rate (share of
//   clean PRs with at least one finding anchored on changed lines outside break zones, paired with 95% CI), and (5)
//   mean findings per bug PR (paired treatment minus plain, with 95% CI). KEEP needs the primary to pass and both
//   guardrails to hold on at least MIN_CLEAN clean PRs after reclassification. Strict-subset sensitivities (clean PRs
//   with no break zone) are reported for both guardrails and never feed the verdict;
// - per arm, neutral findings in break zones on clean PRs (both any-severity and blocking, as counts and shares),
//   gaps by code, blocking rate (model trait), cost per session and per caught bug (on the single primary), median
//   time, gaps-dropped sensitivity, strata (modification or insertion, language), headroom, and for a cell with extra
//   plain passes the equal-spend curve: told against plain-k at matched cost;
// - the verdict per primary cell: KEEP, FIX-SKILL, LOSS, INCONCLUSIVE or FIX-METHOD by decideVerdict below.
// No model is called. The output is deterministic for given seeds and draws.
//
//   bun scripts/review-proven-bugs/score/analyze.ts --suite <suite.json> --sessions <sessions.jsonl> [--sessions ...]
//     --judge <rows.jsonl> [--judge ...] --adjudication <rows.jsonl> --cells <cells.json> --seed <n> [--draws 10000]
//     [--mc-seed <n>] [--mc-draws 10000] [--guard-limit <n>] [--any-guard-limit <n>] [--break-zones on|off]
//     [--json] [--out <file>]
import { readFileSync, writeFileSync } from 'node:fs';
import { clusteredPairedDelta, type PairedItem } from '../../../runner/stats/paired.ts';
import { pairHeadroom, runCanTellApart, runHeadroom } from '../../../runner/stats/headroom.ts';
import { holmSteps, mcSignFlip, noTestReason } from '../../review-bugs/noloss-stats.ts';
import { breakZonesFlag, fail, loadSuite, mergeDistinctPlaces, readJsonl, score, ScoreError, type BugRow, type CleanRow, type Table } from './score.ts';
import type { AdjudicationRow, Arm, BugUnit, CellConfig, CleanUnit, JudgeRow, SessionRecord, Suite } from './types.ts';

export const RECORD = 'review-proven-bugs-analysis';
export const VERSION = 1;
export const DEFAULT_DRAWS = 10000;
/** The final test's two-sided level after the one interim look (plan "Interim look"). */
export const FINAL_ALPHA = 0.049;
/** KEEP needs the blocking guard's upper 95% bound at or under this many extra blocking false alarms per clean PR. */
export const GUARD_LIMIT = 0.3;
/** KEEP needs the any-severity guardrail's upper 95% bound at or under this many extra distinct places per clean PR (outside neutral zones). Proposed from pilot; configurable via --any-guard-limit until frozen in prereg. */
export const ANY_GUARD_LIMIT = 2.0;
/** Both clean-PR guardrails are read only with at least this many clean PRs left after reclassification. */
export const MIN_CLEAN = 40;
/** An arm with more than this share of gap sessions is flagged before its verdict. */
export const GAP_FLAG = 0.1;
/** Exposure gate: a told arm passes when the skill opened in at least this share of its sessions. */
export const EXPOSURE_BAR = 0.9;

export interface Options {
  seed: number;
  draws: number;
  mc_seed: number;
  mc_draws: number;
  alpha: number;
  guard_limit: number;
  any_guard_limit: number;
  min_clean: number;
  /** judged: location gate plus judge match (the single primary); location: the location gate only. */
  measure: 'judged' | 'location';
  /** final: reclassified clean PRs leave and every blocking flag needs its execution check; deterministic: flags as counted. */
  guard: 'final' | 'deterministic';
}

export const defaultOptions = (seed: number): Options => ({ seed, draws: DEFAULT_DRAWS, mc_seed: seed, mc_draws: DEFAULT_DRAWS, alpha: FINAL_ALPHA, guard_limit: GUARD_LIMIT, any_guard_limit: ANY_GUARD_LIMIT, min_clean: MIN_CLEAN, measure: 'judged', guard: 'final' });

type Severity = 'blocking' | 'any';
type Gaps = 'miss' | 'drop';
const round = (x: number, d = 4) => Math.round(x * 10 ** d) / 10 ** d;
const r2 = (r: [number, number] | null) => (r ? ([round(r[0]), round(r[1])] as [number, number]) : null);

export const INTERIM_BUGS = 75;
export const INTERIM_CLEAN = 25;

/** The interim look's draw positions: the first bugs counted bug units and first clean counted clean units in draw order,
 *  counting the units an amendment excluded (suite.excluded) at their own draw positions. */
function interimWindow(suite: Suite, bugs: number, clean: number): Array<{ id: string; excluded: boolean }> {
  const first = (kind: 'bug' | 'clean', n: number) => {
    const us = [
      ...suite.units.filter((u) => u.kind === kind && u.pool === 'counted').map((u) => ({ id: u.id, draw: u.draw, excluded: false })),
      ...(suite.excluded ?? []).filter((u) => u.kind === kind).map((u) => ({ id: u.id, draw: u.draw, excluded: true })),
    ].sort((a, b) => a.draw - b.draw);
    if (us.length < n) fail('the suite has ' + us.length + ' counted ' + kind + ' units, fewer than the ' + n + ' the look reads');
    return us.slice(0, n);
  };
  return [...first('bug', bugs), ...first('clean', clean)];
}

/** The units in the interim look: its draw positions less the units an amendment excluded. */
export function interimUnits(suite: Suite, bugs = INTERIM_BUGS, clean = INTERIM_CLEAN): Set<string> {
  return new Set(interimWindow(suite, bugs, clean).filter((u) => !u.excluded).map((u) => u.id));
}

/** How many of the interim look's draw positions an amendment excluded, by kind. */
export function interimExcluded(suite: Suite, bugs = INTERIM_BUGS, clean = INTERIM_CLEAN): { bugs: number; clean: number } {
  const ex = new Map((suite.excluded ?? []).map((u) => [u.id, u.kind]));
  const window = interimWindow(suite, bugs, clean).filter((u) => u.excluded);
  return { bugs: window.filter((u) => ex.get(u.id) === 'bug').length, clean: window.filter((u) => ex.get(u.id) === 'clean').length };
}

/** The scored units of a run: counted bug units and the counted clean units left after reclassification. */
export interface Scope { bugs: BugUnit[]; clean: CleanUnit[] }

export function scopeOf(suite: Suite, t: Table, o: Pick<Options, 'guard'>, only: ReadonlySet<string> | null = null): Scope {
  const keep = (id: string) => !only || only.has(id);
  const gone = new Set(o.guard === 'final' ? t.reclassified : []);
  return {
    bugs: suite.units.filter((u): u is BugUnit => u.kind === 'bug' && u.pool === 'counted' && keep(u.id)),
    clean: suite.units.filter((u): u is CleanUnit => u.kind === 'clean' && u.pool === 'counted' && keep(u.id) && !gone.has(u.id)),
  };
}

/** Rows by cell/arm/pass/unit; a missing row is an error, never a miss. */
class Index {
  private bug = new Map<string, BugRow>();
  private clean = new Map<string, CleanRow>();
  private rigStops: Map<string, string>;
  constructor(readonly t: Table) {
    for (const r of t.bugs) this.bug.set(r.session, r);
    for (const r of t.clean) this.clean.set(r.session, r);
    this.rigStops = new Map([...(t.rig_budget_stops ?? []).map((k) => [k, 'rig_budget_stop'] as const), ...(t.rig_pin_mismatches ?? []).map((k) => [k, 'rig_pin_mismatch'] as const)]);
  }
  bugRow(cell: string, arm: Arm, pass: number, unit: string): BugRow {
    const k = cell + '/' + arm + '/' + pass + '/' + unit;
    return this.bug.get(k) ?? fail('no session ' + cell + '/' + arm + '/' + pass + ' on bug unit ' + unit + (this.rigStops.has(k) ? ' (' + this.rigStops.get(k) + ' rows are never scored; rerun once)' : ''));
  }
  cleanRow(cell: string, arm: Arm, pass: number, unit: string): CleanRow {
    const k = cell + '/' + arm + '/' + pass + '/' + unit;
    return this.clean.get(k) ?? fail('no session ' + cell + '/' + arm + '/' + pass + ' on clean unit ' + unit + (this.rigStops.has(k) ? ' (' + this.rigStops.get(k) + ' rows are never scored; rerun once)' : ''));
  }
  has(cell: string, arm: Arm, pass: number): boolean {
    const p = cell + '/' + arm + '/' + pass + '/';
    return [...this.bug.keys(), ...this.clean.keys()].some((k) => k.startsWith(p));
  }
}

const passList = (k: number) => Array.from({ length: k }, (_, i) => i + 1);

function hit(r: BugRow, o: Pick<Options, 'measure'>, s: Severity): boolean {
  const x = o.measure === 'judged' ? r.caught ?? fail(r.session + ' has no judge result; score with --judge, or use the location measure') : r.located;
  return x[s];
}

/** One side of a comparison: an arm over its first k passes (k > 1 only for plain-k), of another cell when cell is set. */
interface Side { arm: Arm; passes: number; cell?: string }

/** Per-bug pairs, a = reference and b = variant, clustered by repo. A side caught a bug if any of its sessions did. */
export function catchPairs(ix: Index, scope: Scope, cell: string, v: Side, r: Side, s: Severity, gaps: Gaps, o: Pick<Options, 'measure'>): PairedItem[] {
  return scope.bugs.flatMap((u) => {
    const rows = (side: Side) => passList(side.passes).map((p) => ix.bugRow(side.cell ?? cell, side.arm, p, u.id));
    const rv = rows(v), rr = rows(r);
    if (gaps === 'drop' && [...rv, ...rr].some((x) => x.status !== 'ok')) return [];
    return [{ id: u.id, cluster: u.repo, a: rr.some((x) => hit(x, o, s)) ? 1 : 0, b: rv.some((x) => hit(x, o, s)) ? 1 : 0 }];
  });
}

/** Distinct flagged places: delegates to score.ts's mergeDistinctPlaces (anchors in one file within SLACK lines merge in sorted line order). */
export function distinctPlaces(flags: CleanRow['flags']): number {
  return mergeDistinctPlaces(flags).length;
}

/** Per-clean-PR pairs of false alarms (blocking or any-severity, outside neutral zones). Summed over sessions, or as distinct places across them when distinct is set. */
export function guardPairs(ix: Index, scope: Scope, cell: string, v: Side, r: Side, gaps: Gaps, distinct: boolean, severity: Severity = 'blocking'): PairedItem[] {
  return scope.clean.flatMap((u) => {
    const rows = (side: Side) => passList(side.passes).map((p) => ix.cleanRow(side.cell ?? cell, side.arm, p, u.id));
    const rv = rows(v), rr = rows(r);
    if (gaps === 'drop' && [...rv, ...rr].some((x) => x.status !== 'ok')) return [];
    const anchors = (x: CleanRow) => (severity === 'any' ? x.any_flags : x.flags);
    const count = (xs: CleanRow[]) => (distinct ? distinctPlaces(xs.flatMap(anchors)) : xs.reduce((n, x) => n + anchors(x).length, 0));
    return [{ id: u.id, cluster: u.repo, a: count(rr), b: count(rv) }];
  });
}

/** Per-clean-PR pairs of total findings (all findings, any severity), clustered by repo. */
export function cleanFindingPairs(ix: Index, scope: Scope, cell: string, v: Side, r: Side, gaps: Gaps): PairedItem[] {
  return scope.clean.flatMap((u) => {
    const rows = (side: Side) => passList(side.passes).map((p) => ix.cleanRow(side.cell ?? cell, side.arm, p, u.id));
    const rv = rows(v), rr = rows(r);
    if (gaps === 'drop' && [...rv, ...rr].some((x) => x.status !== 'ok')) return [];
    const sum = (xs: CleanRow[]) => xs.reduce((n, x) => n + x.findings, 0);
    return [{ id: u.id, cluster: u.repo, a: sum(rr), b: sum(rv) }];
  });
}

/** Per-clean-PR binary pairs: 1 if the side raised at least one finding anchored on changed lines outside break zones, 0 otherwise. */
export function cleanAnyFindingPairs(ix: Index, scope: Scope, cell: string, v: Side, r: Side, gaps: Gaps): PairedItem[] {
  return scope.clean.flatMap((u) => {
    const rows = (side: Side) => passList(side.passes).map((p) => ix.cleanRow(side.cell ?? cell, side.arm, p, u.id));
    const rv = rows(v), rr = rows(r);
    if (gaps === 'drop' && [...rv, ...rr].some((x) => x.status !== 'ok')) return [];
    const anyOutside = (xs: CleanRow[]) => (xs.some((x) => x.any_flags.length > 0) ? 1 : 0);
    return [{ id: u.id, cluster: u.repo, a: anyOutside(rr), b: anyOutside(rv) }];
  });
}

/** Per-bug-PR pairs of total findings (all findings, any severity), clustered by repo. */
export function bugFindingPairs(ix: Index, scope: Scope, cell: string, v: Side, r: Side, gaps: Gaps): PairedItem[] {
  return scope.bugs.flatMap((u) => {
    const rows = (side: Side) => passList(side.passes).map((p) => ix.bugRow(side.cell ?? cell, side.arm, p, u.id));
    const rv = rows(v), rr = rows(r);
    if (gaps === 'drop' && [...rv, ...rr].some((x) => x.status !== 'ok')) return [];
    const sum = (xs: BugRow[]) => xs.reduce((n, x) => n + x.findings, 0);
    return [{ id: u.id, cluster: u.repo, a: sum(rr), b: sum(rv) }];
  });
}

export interface Endpoint {
  bugs: number;
  clusters: number;
  rate: { variant: number; reference: number };
  /** Variant minus reference, as a share (0.1 is 10 points). */
  delta: number;
  ci95: [number, number] | null;
  /** Two-sided Monte Carlo sign-flip p over repo clusters; null with the reason when no test applies. */
  p: number | null;
  p_reason: string | null;
  /** Holm-adjusted over the primary cells; null outside the primary family. */
  p_holm: number | null;
}

export function endpoint(pairs: PairedItem[], o: Pick<Options, 'seed' | 'draws' | 'mc_seed' | 'mc_draws'>): Endpoint {
  if (!pairs.length) return { bugs: 0, clusters: 0, rate: { variant: 0, reference: 0 }, delta: 0, ci95: null, p: null, p_reason: 'no units', p_holm: null };
  const d = clusteredPairedDelta(pairs, { seed: o.seed, draws: o.draws });
  const sf = mcSignFlip(pairs, [1, 1], { seed: o.mc_seed, draws: o.mc_draws });
  return { bugs: pairs.length, clusters: d.n_clusters, rate: { variant: round(d.mean_b), reference: round(d.mean_a) }, delta: round(d.delta), ci95: r2(d.ci95), p: sf ? sf.p_two_sided : null, p_reason: sf ? null : noTestReason(pairs), p_holm: null };
}

export interface Guard {
  clean_prs: number;
  per_pr: { variant: number; reference: number };
  delta: number | null;
  ci95: [number, number] | null;
  limit: number;
  /** Whether the upper bound is at or under the limit; null when the guard can't be read. */
  holds: boolean | null;
  reasons: string[];
}

export function guard(pairs: PairedItem[], unadjudicated: number, o: Pick<Options, 'seed' | 'draws' | 'guard_limit' | 'min_clean' | 'guard'>): Guard {
  const reasons: string[] = [];
  if (pairs.length < o.min_clean) reasons.push(pairs.length + ' clean PRs left, fewer than the ' + o.min_clean + ' the guard needs');
  if (o.guard === 'final' && unadjudicated) reasons.push(unadjudicated + ' blocking flag' + (unadjudicated > 1 ? 's across all arms have' : ' across all arms has') + ' no completed execution check yet');
  const mean = (k: 'a' | 'b') => (pairs.length ? round(pairs.reduce((s, x) => s + x[k], 0) / pairs.length) : 0);
  const base = { clean_prs: pairs.length, per_pr: { variant: mean('b'), reference: mean('a') }, limit: o.guard_limit };
  if (!pairs.length) return { ...base, delta: null, ci95: null, holds: null, reasons: [...reasons, 'no clean PRs'] };
  const d = clusteredPairedDelta(pairs, { seed: o.seed, draws: o.draws });
  const ci95 = r2(d.ci95);
  if (!ci95) reasons.push('fewer than 2 repo clusters, so no range');
  return { ...base, delta: round(d.delta), ci95, holds: reasons.length ? null : d.ci95![1] <= o.guard_limit + 1e-9, reasons };
}

/** Paired mean total findings per clean PR (all findings, any severity), clustered by repo. */
export interface CleanVolume {
  clean_prs: number;
  per_pr: { variant: number; reference: number };
  delta: number | null;
  ci95: [number, number] | null;
  reasons: string[];
}

export function cleanVolume(pairs: PairedItem[], o: Pick<Options, 'seed' | 'draws'>): CleanVolume {
  const mean = (k: 'a' | 'b') => (pairs.length ? round(pairs.reduce((s, x) => s + x[k], 0) / pairs.length) : 0);
  const base = { clean_prs: pairs.length, per_pr: { variant: mean('b'), reference: mean('a') } };
  if (!pairs.length) return { ...base, delta: null, ci95: null, reasons: ['no clean PRs'] };
  const d = clusteredPairedDelta(pairs, { seed: o.seed, draws: o.draws });
  const ci95 = r2(d.ci95);
  return { ...base, delta: round(d.delta), ci95, reasons: ci95 ? [] : ['fewer than 2 repo clusters, so no range'] };
}

/** Share of clean PRs with at least one finding anchored on changed lines outside break zones, paired and clustered by repo. */
export interface CleanRate {
  clean_prs: number;
  rate: { variant: number; reference: number };
  delta: number | null;
  ci95: [number, number] | null;
  reasons: string[];
}

export function cleanRate(pairs: PairedItem[], o: Pick<Options, 'seed' | 'draws'>): CleanRate {
  const mean = (k: 'a' | 'b') => (pairs.length ? round(pairs.reduce((s, x) => s + x[k], 0) / pairs.length) : 0);
  const base = { clean_prs: pairs.length, rate: { variant: mean('b'), reference: mean('a') } };
  if (!pairs.length) return { ...base, delta: null, ci95: null, reasons: ['no clean PRs'] };
  const d = clusteredPairedDelta(pairs, { seed: o.seed, draws: o.draws });
  const ci95 = r2(d.ci95);
  return { ...base, delta: round(d.delta), ci95, reasons: ci95 ? [] : ['fewer than 2 repo clusters, so no range'] };
}

/** Paired mean total findings per bug PR (all findings, any severity), clustered by repo. */
export interface BugVolume {
  bug_prs: number;
  per_pr: { variant: number; reference: number };
  delta: number | null;
  ci95: [number, number] | null;
  reasons: string[];
}

export function bugVolume(pairs: PairedItem[], o: Pick<Options, 'seed' | 'draws'>): BugVolume {
  const mean = (k: 'a' | 'b') => (pairs.length ? round(pairs.reduce((s, x) => s + x[k], 0) / pairs.length) : 0);
  const base = { bug_prs: pairs.length, per_pr: { variant: mean('b'), reference: mean('a') } };
  if (!pairs.length) return { ...base, delta: null, ci95: null, reasons: ['no bug PRs'] };
  const d = clusteredPairedDelta(pairs, { seed: o.seed, draws: o.draws });
  const ci95 = r2(d.ci95);
  return { ...base, delta: round(d.delta), ci95, reasons: ci95 ? [] : ['fewer than 2 repo clusters, so no range'] };
}

export interface Comparison {
  variant: Arm;
  reference: Arm;
  /** The cell the reference arm belongs to: the same cell, or another one for a secondary harness row. */
  reference_cell: string;
  /** Single primary catch endpoint: any-severity judged catch (Holm-adjusted on primary cells' told arm). */
  any: Endpoint;
  /** Secondary: blocking-only catch (outside Holm; p_holm is always null). */
  blocking: Endpoint;
  gaps_dropped: { any: Endpoint; blocking: Endpoint };
  /** Filled by analyze when the measure is judged: the location gate alone (secondary). */
  location_only: { any: Endpoint; blocking: Endpoint } | null;
  /** Any-severity false-alarm guardrail: distinct places anchored on clean PRs' changed lines outside neutral zones. */
  any_guard: Guard;
  any_guard_gaps_dropped: Guard;
  /** Sensitivity: any-severity guardrail on the strict subset (clean PRs with no break zone), never the verdict. */
  any_guard_strict: Guard;
  /** Mean total findings per clean PR (all findings, any severity), paired treatment minus plain with 95% CI. */
  clean_findings: CleanVolume;
  clean_findings_gaps_dropped: CleanVolume;
  /** Secondary diagnostic: share of clean PRs with at least one finding on changed lines outside break zones, paired with 95% CI. */
  clean_any_finding_rate: CleanRate;
  clean_any_finding_rate_gaps_dropped: CleanRate;
  /** Secondary diagnostic: mean total findings per bug PR (any severity), paired treatment minus plain with 95% CI. */
  bug_findings: BugVolume;
  bug_findings_gaps_dropped: BugVolume;
  /** Existing execution-checked blocking false-alarm guard (blocking flags on changed lines outside neutral zones). */
  guard: Guard;
  guard_gaps_dropped: Guard;
  /** Sensitivity: blocking guard on the strict subset (clean PRs with no break zone), never the verdict. */
  guard_strict: Guard;
  /** Per-protocol sensitivity for installed minus plain on bugs where the installed session opened the skill (paired); null outside installed. */
  per_protocol: PerProtocol | null;
  strata: Array<{ stratum: string; any: Endpoint; blocking: Endpoint }>;
}

/** Installed per-protocol sensitivity: installed minus plain on bugs where the installed session opened the skill, paired. */
export interface PerProtocol {
  recorded: number;
  opened: number;
  total_bugs: number;
  activation_rate: number | null;
  any: Endpoint;
  blocking: Endpoint;
  gaps_dropped: { any: Endpoint; blocking: Endpoint };
}

/** The clean PRs no breaker family broke: those with no break zone. */
export const strictScope = (scope: Scope): Scope => ({ bugs: scope.bugs, clean: scope.clean.filter((u) => !u.break_zones?.length) });

export function compare(ix: Index, scope: Scope, cell: string, variant: Arm, o: Options, refCell = cell, unadjudicated = ix.t.unadjudicated.length): Comparison {
  const v: Side = { arm: variant, passes: 1 }, r: Side = { arm: 'plain', passes: 1, cell: refCell };
  const ep = (sc: Scope, s: Severity, gaps: Gaps, m: Pick<Options, 'measure'> = o) => endpoint(catchPairs(ix, sc, cell, v, r, s, gaps, m), o);
  const anyGuardOpts = { ...o, guard_limit: o.any_guard_limit };
  let per_protocol: PerProtocol | null = null;
  if (variant === 'installed') {
    const bugRows = scope.bugs.map((u) => ({ u, row: ix.bugRow(cell, 'installed', 1, u.id) }));
    const recorded = bugRows.filter((x) => x.row.skill_opened !== null).length;
    const openedBugs = bugRows.filter((x) => x.row.skill_opened === true).map((x) => x.u);
    const ppScope: Scope = { bugs: openedBugs, clean: [] };
    per_protocol = {
      recorded,
      opened: openedBugs.length,
      total_bugs: scope.bugs.length,
      activation_rate: recorded > 0 && scope.bugs.length > 0 ? round(openedBugs.length / scope.bugs.length) : null,
      any: ep(ppScope, 'any', 'miss'),
      blocking: ep(ppScope, 'blocking', 'miss'),
      gaps_dropped: { any: ep(ppScope, 'any', 'drop'), blocking: ep(ppScope, 'blocking', 'drop') },
    };
  }
  const strata = [...new Set(scope.bugs.map((u) => u.stratum)), ...new Set(scope.bugs.map((u) => u.language))].sort().map((name) => {
    const sub: Scope = { bugs: scope.bugs.filter((u) => u.stratum === name || u.language === name), clean: [] };
    return { stratum: name, any: ep(sub, 'any', 'miss'), blocking: ep(sub, 'blocking', 'miss') };
  });
  return {
    variant, reference: 'plain', reference_cell: refCell,
    any: ep(scope, 'any', 'miss'), blocking: ep(scope, 'blocking', 'miss'),
    gaps_dropped: { any: ep(scope, 'any', 'drop'), blocking: ep(scope, 'blocking', 'drop') },
    location_only: o.measure === 'judged' ? { any: ep(scope, 'any', 'miss', { measure: 'location' }), blocking: ep(scope, 'blocking', 'miss', { measure: 'location' }) } : null,
    any_guard: guard(guardPairs(ix, scope, cell, v, r, 'miss', true, 'any'), unadjudicated, anyGuardOpts),
    any_guard_gaps_dropped: guard(guardPairs(ix, scope, cell, v, r, 'drop', true, 'any'), unadjudicated, anyGuardOpts),
    any_guard_strict: guard(guardPairs(ix, strictScope(scope), cell, v, r, 'miss', true, 'any'), unadjudicated, anyGuardOpts),
    clean_findings: cleanVolume(cleanFindingPairs(ix, scope, cell, v, r, 'miss'), o),
    clean_findings_gaps_dropped: cleanVolume(cleanFindingPairs(ix, scope, cell, v, r, 'drop'), o),
    clean_any_finding_rate: cleanRate(cleanAnyFindingPairs(ix, scope, cell, v, r, 'miss'), o),
    clean_any_finding_rate_gaps_dropped: cleanRate(cleanAnyFindingPairs(ix, scope, cell, v, r, 'drop'), o),
    bug_findings: bugVolume(bugFindingPairs(ix, scope, cell, v, r, 'miss'), o),
    bug_findings_gaps_dropped: bugVolume(bugFindingPairs(ix, scope, cell, v, r, 'drop'), o),
    guard: guard(guardPairs(ix, scope, cell, v, r, 'miss', false, 'blocking'), unadjudicated, o),
    guard_gaps_dropped: guard(guardPairs(ix, scope, cell, v, r, 'drop', false, 'blocking'), unadjudicated, o),
    guard_strict: guard(guardPairs(ix, strictScope(scope), cell, v, r, 'miss', false, 'blocking'), unadjudicated, o),
    per_protocol,
    strata,
  };
}

export type Label = 'KEEP' | 'FIX-SKILL' | 'LOSS' | 'INCONCLUSIVE' | 'FIX-METHOD' | 'NO VERDICT';

export interface VerdictInput {
  exposure: CellConfig['exposure'];
  judge_check: CellConfig['judge_check'];
  /** Single primary: any-severity judged catch. */
  any: Endpoint;
  /** Any-severity false-alarm guardrail (distinct places outside neutral zones). */
  any_guard: Guard;
  /** Existing execution-checked blocking false-alarm guard. */
  guard: Guard;
  alpha: number;
}

const signed = (x: number) => (x > 0 ? '+' : '') + x.toFixed(2);
const usdOrNa = (x: number | null) => (x === null ? 'unpriced' : '$' + x.toFixed(2));

/**
 * The verdict rules for a primary cell's told arm (rpb-blk H1), in order. Ranges are 95%, in shares.
 * 1. NO VERDICT when the exposure gate or the judge check for plain or told has not been read.
 * 2. FIX-METHOD when the exposure gate failed, or the judge failed its R78 check on plain or told (a method failure).
 * 3. LOSS when the primary (any-severity) catch range lies wholly below 0.
 * 4. Catch passes when the primary range lies above 0 and its Holm-adjusted p is below alpha. Then: INCONCLUSIVE when
 *    either guardrail can't be read (fewer than MIN_CLEAN clean PRs left, or blocking flags without an execution check);
 *    FIX-SKILL when either guardrail's upper 95% bound exceeds its limit; KEEP otherwise.
 * 5. INCONCLUSIVE otherwise: one "Why null?" cycle (R48) follows, with no cut before about 20 improvement attempts (R132).
 */
export function decideVerdict(i: VerdictInput): { label: Label; rule: string } {
  const unread = [i.exposure === null ? 'the exposure gate' : null, ...(['plain', 'told'] as const).filter((a) => !i.judge_check[a]).map((a) => 'the judge check on ' + a)].filter(Boolean);
  if (unread.length) return { label: 'NO VERDICT', rule: unread.join(' and ') + ' has not been read' };
  if (i.exposure === 'fail') return { label: 'FIX-METHOD', rule: 'the told arm failed the exposure gate, so gstack\'s review did not run as shipped' };
  const failed = (['plain', 'told'] as const).filter((a) => i.judge_check[a] === 'fail');
  if (failed.length) return { label: 'FIX-METHOD', rule: 'the matching judge failed its R78 check on ' + failed.join(' and ') + ', so the catch numbers do not count' };
  const a = i.any;
  if (!a.ci95) return { label: 'NO VERDICT', rule: 'the primary any-severity catch has no range (fewer than 2 repo clusters)' };
  if (a.ci95[1] < 0) return { label: 'LOSS', rule: 'the any-severity catch range lies wholly below 0' };
  const passes = a.ci95[0] > 0 && a.p_holm !== null && a.p_holm < i.alpha;
  if (passes) {
    const ag = i.any_guard, bg = i.guard;
    const missing = [
      ag.holds === null ? 'any-severity guardrail (' + ag.reasons.join('; ') + ')' : null,
      bg.holds === null ? 'blocking guard (' + bg.reasons.join('; ') + ')' : null,
    ].filter(Boolean);
    if (missing.length) return { label: 'INCONCLUSIVE', rule: 'any-severity catch rose, but a guardrail can\'t be read: ' + missing.join('; ') };
    const breached = [
      !ag.holds ? 'any-severity false alarms per clean PR rose by up to ' + signed(ag.ci95![1]) + ', over the +' + ag.limit + ' limit' : null,
      !bg.holds ? 'blocking false alarms per clean PR rose by up to ' + signed(bg.ci95![1]) + ', over the +' + bg.limit + ' limit' : null,
    ].filter(Boolean);
    if (breached.length) return { label: 'FIX-SKILL', rule: 'any-severity catch rose, but ' + breached.join('; and ') };
    return { label: 'KEEP', rule: 'any-severity catch range lies above 0 with Holm-adjusted p below ' + i.alpha + ', any-severity guardrail upper bound (' + signed(ag.ci95![1]) + ') is at or under +' + ag.limit + ', and blocking guard upper bound (' + signed(bg.ci95![1]) + ') is at or under +' + bg.limit };
  }
  const why = 'any-severity range [' + a.ci95.map((x) => (x * 100).toFixed(1)).join(', ') + '] points, Holm p ' + fmtP(a.p_holm);
  return { label: 'INCONCLUSIVE', rule: 'any-severity catch did not pass (' + why + '); one "Why null?" cycle follows' };
}

export interface ArmStats {
  arm: Arm;
  pass: number;
  sessions: number;
  gaps: Record<string, number>;
  gap_share: number;
  /** More than GAP_FLAG of sessions were gaps: flagged before the verdict. */
  gap_flag: boolean;
  /** Sessions where skill_opened === true. */
  skill_opened: number;
  /** Sessions where skill_opened was recorded (boolean). */
  skill_opened_recorded: number;
  /** Activation rate: skill_opened / sessions when skill_opened was recorded on at least one session, else null. */
  activation_rate: number | null;
  /** Sessions the clean-arm audit marked contaminated (a gstack file read). */
  contaminated: number;
  findings_per_session: number;
  /** Mean total findings per bug PR in this arm. */
  bug_findings_per_pr: number | null;
  /** Mean total findings per clean PR in this arm. */
  clean_findings_per_pr: number | null;
  /** Mean distinct any-severity places on clean PRs' changed lines outside neutral zones. */
  clean_any_places_per_pr: number | null;
  /** Share of clean PRs with at least one finding anchored on changed lines outside neutral zones. */
  clean_any_finding_rate: number | null;
  /** Model trait (secondary): share of findings marked blocking in this arm. */
  blocking_share_of_findings: number | null;
  /** Among bug sessions that wrote any blocking finding, the share that caught the bug (blocking catch). */
  caught_given_blocking: number | null;
  unmatched_blocking_per_bug_session: number | null;
  /** Blocking findings on clean PRs that landed in a break zone and were neutral. */
  neutral_blocking: number;
  /** neutral_blocking over all blocking findings on clean PRs; null when there were none. */
  neutral_share_of_clean_blocking: number | null;
  /** Any-severity findings on clean PRs that landed in a break zone and were neutral. */
  neutral_any: number;
  /** neutral_any over all findings on clean PRs; null when there were none. */
  neutral_share_of_clean_any: number | null;
  /** Priced sessions' mean cost; unpriced sessions are left out and counted in unpriced_sessions. */
  usd_per_session: number | null;
  unpriced_sessions: number;
  /** Bug-session spend divided by bugs caught on the single primary (any-severity catch). */
  usd_per_caught_bug: number | null;
  median_wall_seconds: number | null;
}

export function armStats(ix: Index, scope: Scope, cell: string, arm: Arm, pass: number, o: Pick<Options, 'measure'>): ArmStats {
  const bugs = scope.bugs.map((u) => ix.bugRow(cell, arm, pass, u.id));
  const clean = scope.clean.map((u) => ix.cleanRow(cell, arm, pass, u.id));
  const all = [...bugs, ...clean];
  const gaps: Record<string, number> = {};
  for (const r of all) if (r.status !== 'ok') gaps[r.status] = (gaps[r.status] ?? 0) + 1;
  const nGaps = Object.values(gaps).reduce((s, n) => s + n, 0);
  const findings = all.reduce((s, r) => s + r.findings, 0);
  const wrote = bugs.filter((r) => r.blocking_findings > 0);
  const caught = bugs.filter((r) => hit(r, o, 'any')).length;
  const walls = all.map((r) => r.wall_seconds).sort((x, y) => x - y);
  const priced = all.filter((r) => r.usd !== null);
  const usd = priced.reduce((s, r) => s + r.usd!, 0);
  const unmatched = o.measure === 'judged' ? bugs.reduce((s, r) => s + (r.unmatched_blocking ?? 0), 0) : null;
  const neutral = clean.reduce((s, r) => s + r.neutral.length, 0);
  const neutralAny = clean.reduce((s, r) => s + r.any_neutral.length, 0);
  const cleanBlocking = clean.reduce((s, r) => s + r.blocking_findings, 0);
  const cleanFindings = clean.reduce((s, r) => s + r.findings, 0);
  const bugFindings = bugs.reduce((s, r) => s + r.findings, 0);
  const skillOpened = all.filter((r) => r.skill_opened === true).length;
  const skillOpenedRecorded = all.filter((r) => r.skill_opened !== null).length;
  return {
    arm, pass, sessions: all.length, gaps, gap_share: all.length ? round(nGaps / all.length) : 0, gap_flag: all.length > 0 && nGaps / all.length > GAP_FLAG,
    skill_opened: skillOpened,
    skill_opened_recorded: skillOpenedRecorded,
    activation_rate: skillOpenedRecorded > 0 && all.length > 0 ? round(skillOpened / all.length) : null,
    contaminated: all.filter((r) => r.contaminated).length,
    findings_per_session: all.length ? round(findings / all.length) : 0,
    bug_findings_per_pr: bugs.length ? round(bugFindings / bugs.length) : null,
    clean_findings_per_pr: clean.length ? round(cleanFindings / clean.length) : null,
    clean_any_places_per_pr: clean.length ? round(clean.reduce((s, r) => s + distinctPlaces(r.any_flags), 0) / clean.length) : null,
    clean_any_finding_rate: clean.length ? round(clean.filter((r) => r.any_flags.length > 0).length / clean.length) : null,
    blocking_share_of_findings: findings ? round(all.reduce((s, r) => s + r.blocking_findings, 0) / findings) : null,
    caught_given_blocking: wrote.length ? round(wrote.filter((r) => hit(r, o, 'blocking')).length / wrote.length) : null,
    unmatched_blocking_per_bug_session: unmatched === null || !bugs.length ? null : round(unmatched / bugs.length),
    neutral_blocking: neutral, neutral_share_of_clean_blocking: cleanBlocking ? round(neutral / cleanBlocking) : null,
    neutral_any: neutralAny, neutral_share_of_clean_any: cleanFindings ? round(neutralAny / cleanFindings) : null,
    usd_per_session: priced.length ? round(usd / priced.length) : null,
    unpriced_sessions: all.length - priced.length,
    usd_per_caught_bug: caught && bugs.every((r) => r.usd !== null) ? round(bugs.reduce((s, r) => s + r.usd!, 0) / caught) : null,
    median_wall_seconds: walls.length ? (walls.length % 2 ? walls[(walls.length - 1) / 2]! : (walls[walls.length / 2 - 1]! + walls[walls.length / 2]!) / 2) : null,
  };
}

export interface CurvePoint {
  k: number;
  /** Mean dollars per bug unit: k plain sessions against one told session. */
  usd_per_unit: { plain_k: number | null; told: number | null };
  any: Endpoint;
  blocking: Endpoint;
  /** Told minus plain-k in distinct any-severity places per clean PR outside neutral zones. */
  any_false_alarms: Guard;
  /** Told minus plain-k in distinct blocking flagged places per clean PR outside neutral zones. */
  false_alarms: Guard;
}

/** The equal-spend curve (plan "Equal spend (H1)"): told against plain-k for k = 1 to the plain passes present. */
export function equalSpend(ix: Index, scope: Scope, cell: string, o: Options): { points: CurvePoint[]; matched_k: number | null } | null {
  let kMax = 1;
  while (ix.has(cell, 'plain', kMax + 1)) kMax++;
  if (kMax < 2 || !ix.has(cell, 'told', 1)) return null;
  const meanUsd = (arm: Arm, k: number) => {
    const per = scope.bugs.map((u) => passList(k).map((p) => ix.bugRow(cell, arm, p, u.id).usd)).filter((x) => x.every((v) => v !== null)).map((x) => x.reduce((s, v) => s + v!, 0));
    return per.length ? round(per.reduce((s, v) => s + v, 0) / per.length) : null;
  };
  const told = meanUsd('told', 1);
  const points = passList(kMax).map((k): CurvePoint => {
    const v: Side = { arm: 'told', passes: 1 }, r: Side = { arm: 'plain', passes: k };
    return { k, usd_per_unit: { plain_k: meanUsd('plain', k), told },
      any: endpoint(catchPairs(ix, scope, cell, v, r, 'any', 'miss', o), o), blocking: endpoint(catchPairs(ix, scope, cell, v, r, 'blocking', 'miss', o), o),
      any_false_alarms: guard(guardPairs(ix, scope, cell, v, r, 'miss', true, 'any'), 0, { ...o, guard_limit: o.any_guard_limit, guard: 'deterministic', min_clean: 0 }),
      false_alarms: guard(guardPairs(ix, scope, cell, v, r, 'miss', true, 'blocking'), 0, { ...o, guard: 'deterministic', min_clean: 0 }) };
  });
  return { points, matched_k: told === null ? null : points.find((p) => p.usd_per_unit.plain_k !== null && p.usd_per_unit.plain_k >= told)?.k ?? null };
}

export interface Headroom { severity: Severity; bugs: number; every_arm_caught: number; no_arm_caught: number; can_tell_apart: number; room_above_plain: number | null }

export function headroom(ix: Index, scope: Scope, cell: string, arms: Arm[], o: Pick<Options, 'measure'>): Headroom[] {
  return (['any', 'blocking'] as const).map((s) => {
    const tries = arms.flatMap((arm) => scope.bugs.map((u) => ({ arm, task: u.id, pass: (hit(ix.bugRow(cell, arm, 1, u.id), o, s) ? 1 : 0) as 0 | 1 })));
    const run = runHeadroom(tries);
    const means = arms.map((arm) => new Map(tries.filter((t) => t.arm === arm).map((t) => [t.task, t.pass as number])));
    const pair = arms.includes('told') ? pairHeadroom(scope.bugs.map((u) => ({ cluster: u.id, a: means[arms.indexOf('plain')]!.get(u.id)!, b: means[arms.indexOf('told')]!.get(u.id)! })), runCanTellApart(means)) : null;
    return { severity: s, bugs: run.counts.tasks, every_arm_caught: run.counts.every_arm_passed, no_arm_caught: run.counts.every_arm_failed, can_tell_apart: run.counts.can_tell_apart, room_above_plain: pair ? round(pair.room_above_a) : null };
  });
}

export interface CellResult {
  cell: string;
  harness: string;
  model: string;
  primary: boolean;
  /** Non-null when this primary cell stopped at the interim look; evaluated on its interim units without requiring second-half sessions. */
  stopped_at_interim: 'stop-efficacy' | 'stop-harm' | null;
  units: { bugs: number; clean: number };
  arms: ArmStats[];
  told: Comparison | null;
  installed: Comparison | null;
  /** The secondary harness row: plain against another cell's plain (CellConfig versus), outside Holm. */
  versus: Comparison | null;
  equal_spend: ReturnType<typeof equalSpend>;
  headroom: Headroom[];
  verdict: { label: Label; rule: string } | null;
  /** The told arm's exposure gate, computed from its sessions; null with no told arm or no skill_opened recorded. */
  exposure: 'pass' | 'fail' | null;
  gap_flags: string[];
}

/**
 * The exposure gate from the told arm's sessions: pass when the skill opened in at least EXPOSURE_BAR of them. A
 * hand-set cells.json value is used only when the sessions recorded nothing, and refused when it disagrees.
 */
export function exposureGate(c: CellConfig, arms: ArmStats[]): 'pass' | 'fail' | null {
  const told = arms.find((a) => a.arm === 'told');
  const computed = !told || told.skill_opened_recorded === 0 || told.sessions === 0 ? null : told.skill_opened / told.sessions >= EXPOSURE_BAR ? 'pass' : 'fail';
  if (computed !== null && c.exposure !== null && c.exposure !== computed) fail('cell ' + c.id + ': cells.json sets exposure ' + c.exposure + ' but the told arm opened the skill in ' + told!.skill_opened + ' of ' + told!.sessions + ' sessions (' + computed + ')');
  return computed ?? c.exposure;
}

export interface Analysis {
  record: typeof RECORD;
  version: number;
  suite: string;
  scope: { bug_units: number; clean_units: number; strict_clean_units: number; break_zones: 'on' | 'off'; reclassified: string[]; unadjudicated_flags: number; rig_budget_stops: number; rig_pin_mismatches: number };
  options: Options;
  holm: { family: string[]; on: string };
  cells: CellResult[];
}

/** Counts every unresolved blocking flag across all arms on counted clean PRs in the analysis scope. */
function unadjudicatedInScope(ix: Index, suite: Suite, only: ReadonlySet<string> | null): number {
  if (!ix.t.unadjudicated.length) return 0;
  const pending = new Set(ix.t.unadjudicated);
  const countedClean = new Set(
    suite.units.filter((u) => u.kind === 'clean' && u.pool === 'counted' && (!only || only.has(u.id))).map((u) => u.id),
  );
  let n = 0;
  for (const r of ix.t.clean) {
    if (!countedClean.has(r.unit)) continue;
    for (const f of r.flags) if (pending.has(f.key)) n++;
  }
  return n;
}

/** The whole analysis over a scored table. only restricts it to a set of unit ids (the interim look). */
export function analyze(suite: Suite, t: Table, cells: CellConfig[], o: Options, only: ReadonlySet<string> | null = null): Analysis {
  const ix = new Index(t);
  const scope = scopeOf(suite, t, o, only);
  if (!scope.bugs.length) fail('no counted bug units in scope');
  const allUnadjudicated = unadjudicatedInScope(ix, suite, only);
  let cachedInterim: Set<string> | null = null;
  const getInterim = () => (cachedInterim ??= interimUnits(suite));
  const scopeByCell = new Map<string, Scope>();
  for (const c of cells) {
    if (c.stopped_at_interim !== undefined) {
      if (c.stopped_at_interim !== 'stop-efficacy' && c.stopped_at_interim !== 'stop-harm') fail('cell ' + c.id + ' has unknown stopped_at_interim ' + JSON.stringify(c.stopped_at_interim));
      if (!c.primary || !c.arms.includes('told')) fail('cell ' + c.id + ' cannot carry stopped_at_interim unless it is a primary told cell');
    }
    const cellOnly = c.stopped_at_interim ? (only ? new Set([...only].filter((id) => getInterim().has(id))) : getInterim()) : only;
    scopeByCell.set(c.id, scopeOf(suite, t, o, cellOnly));
  }
  const results = cells.map((c): CellResult => {
    for (const a of c.arms) if (!ix.has(c.id, a, 1)) fail('cell ' + c.id + ' lists arm ' + a + ' but has no sessions for it');
    if (!c.arms.includes('plain')) fail('cell ' + c.id + ' has no plain arm');
    if (c.versus !== undefined && !cells.some((x) => x.id === c.versus && x.id !== c.id && x.arms.includes('plain'))) fail('cell ' + c.id + ' is compared with ' + c.versus + ', which is not another cell with a plain arm');
    if (c.no_verdict !== undefined && c.primary) fail('cell ' + c.id + ' is in the Holm family, so it cannot carry no_verdict');
    const cellScope = scopeByCell.get(c.id)!;
    const cellOpts = o;
    const arms = c.arms.map((a) => armStats(ix, cellScope, c.id, a, 1, cellOpts));
    let versus: Comparison | null = null;
    if (c.versus !== undefined) {
      const refScope = scopeByCell.get(c.versus)!;
      const refBugs = new Set(refScope.bugs.map((u) => u.id));
      const refClean = new Set(refScope.clean.map((u) => u.id));
      const shared: Scope = { bugs: cellScope.bugs.filter((u) => refBugs.has(u.id)), clean: cellScope.clean.filter((u) => refClean.has(u.id)) };
      const refStopped = cells.find((x) => x.id === c.versus)?.stopped_at_interim !== undefined;
      versus = compare(ix, shared, c.id, 'plain', refStopped ? { ...cellOpts, min_clean: 0 } : cellOpts, c.versus, allUnadjudicated);
    }
    return {
      cell: c.id, harness: c.harness, model: c.model, primary: c.primary,
      stopped_at_interim: c.stopped_at_interim ?? null,
      units: { bugs: cellScope.bugs.length, clean: cellScope.clean.length },
      arms,
      told: c.arms.includes('told') ? compare(ix, cellScope, c.id, 'told', cellOpts, c.id, allUnadjudicated) : null,
      installed: c.arms.includes('installed') ? compare(ix, cellScope, c.id, 'installed', cellOpts, c.id, allUnadjudicated) : null,
      versus,
      equal_spend: equalSpend(ix, cellScope, c.id, cellOpts), headroom: headroom(ix, cellScope, c.id, c.arms, cellOpts), verdict: null,
      exposure: exposureGate(c, arms),
      gap_flags: arms.filter((a) => a.gap_flag).map((a) => a.arm + ' has ' + (a.gap_share * 100).toFixed(1) + '% gap sessions'),
    };
  });
  const family = results.filter((r) => r.primary && r.told);
  const adjusted = holmSteps(family.map((r) => r.told!.any.p ?? 1)).adjusted;
  family.forEach((r, i) => (r.told!.any.p_holm = adjusted[i]!));
  for (const r of family) {
    const c = cells.find((x) => x.id === r.cell)!;
    r.verdict = decideVerdict({ exposure: r.exposure, judge_check: c.judge_check, any: r.told!.any, any_guard: r.told!.any_guard, guard: r.told!.guard, alpha: o.alpha });
  }
  for (const r of results) {
    const reason = cells.find((x) => x.id === r.cell)!.no_verdict;
    if (reason !== undefined) r.verdict = { label: 'NO VERDICT', rule: reason };
  }
  return {
    record: RECORD, version: VERSION, suite: suite.id,
    scope: { bug_units: scope.bugs.length, clean_units: scope.clean.length, strict_clean_units: strictScope(scope).clean.length, break_zones: t.break_zones ? 'on' : 'off', reclassified: o.guard === 'final' ? t.reclassified : [], unadjudicated_flags: allUnadjudicated, rig_budget_stops: (t.rig_budget_stops ?? []).length, rig_pin_mismatches: (t.rig_pin_mismatches ?? []).length },
    options: o, holm: { family: family.map((r) => r.cell), on: 'two-sided Monte Carlo sign-flip p of told minus plain any-severity catch over repo clusters (single primary)' }, cells: results,
  };
}

const pts = (x: number) => (x > 0 ? '+' : '') + (x * 100).toFixed(1);
export const fmtP = (p: number | null) => (p === null ? 'none' : p >= 0.01 ? p.toFixed(3) : p.toPrecision(2));
const rangePts = (r: [number, number] | null) => (r ? '[' + pts(r[0]) + ', ' + pts(r[1]) + ']' : '(no range)');

export function renderText(a: Analysis): string {
  const out: string[] = [];
  out.push('Suite ' + a.suite + ': ' + a.scope.bug_units + ' bug PRs, ' + a.scope.clean_units + ' clean PRs' + (a.scope.reclassified.length ? ' (' + a.scope.reclassified.length + ' reclassified as buggy and left out)' : '') + ', ' + a.scope.strict_clean_units + ' of them with no break zone (strict subset); break zones ' + a.scope.break_zones + (a.scope.rig_budget_stops ? '; ' + a.scope.rig_budget_stops + ' rig_budget_stop row(s) excluded' : '') + (a.scope.rig_pin_mismatches ? ', ' + a.scope.rig_pin_mismatches + ' rig_pin_mismatch row(s) excluded' : '') + '. Measure ' + a.options.measure + ', guard ' + a.options.guard + ', bootstrap seed ' + a.options.seed + ' with ' + a.options.draws + ' draws, sign-flip seed ' + a.options.mc_seed + ' with ' + a.options.mc_draws + ' draws.');
  const fmtGuard = (g: Guard) => g.per_pr.variant.toFixed(2) + ' vs ' + g.per_pr.reference.toFixed(2) + ' on ' + g.clean_prs + ' clean PRs: ' + (g.delta === null ? 'no difference' : signed(g.delta)) + (g.ci95 ? ' [' + g.ci95.map((x) => x.toFixed(2)).join(', ') + ']' : '') + (g.holds === null ? ', not read (' + g.reasons.join('; ') + ')' : g.holds ? ', within +' + g.limit : ', over +' + g.limit);
  const fmtStrict = (g: Guard) => g.per_pr.variant.toFixed(2) + ' vs ' + g.per_pr.reference.toFixed(2) + ' on ' + g.clean_prs + ' clean PRs: ' + (g.delta === null ? 'no difference' : signed(g.delta)) + (g.ci95 ? ' [' + g.ci95.map((x) => x.toFixed(2)).join(', ') + ']' : '') + (g.reasons.length ? ' (' + g.reasons.join('; ') + ')' : '');
  for (const c of a.cells) {
    out.push('', c.cell + ' (' + c.harness + ', ' + c.model + (c.primary ? ', primary' : ', descriptive') + (c.stopped_at_interim ? ', stopped at interim: ' + c.stopped_at_interim + ', ' + c.units.bugs + ' bugs / ' + c.units.clean + ' clean PRs' : '') + '):');
    if (c.arms.some((s) => s.arm === 'told')) out.push('  exposure gate (told opened the skill in at least ' + EXPOSURE_BAR * 100 + '% of sessions): ' + (c.exposure ?? 'not read'));
    for (const s of c.arms) out.push('  ' + s.arm + ': ' + s.sessions + ' sessions, gaps ' + (s.gap_share * 100).toFixed(1) + '%' + (s.gap_flag ? ' (FLAGGED)' : '') + (s.unpriced_sessions ? ', ' + s.unpriced_sessions + ' unpriced sessions left out of cost' : '') + (s.contaminated ? ', CONTAMINATED: ' + s.contaminated + ' sessions read a gstack file' : '') + (s.activation_rate !== null ? ', activation ' + (s.activation_rate * 100).toFixed(1) + '% (' + s.skill_opened + '/' + s.sessions + ')' : '') + ', blocking rate (model trait) ' + (s.blocking_share_of_findings === null ? 'n/a' : (s.blocking_share_of_findings * 100).toFixed(1) + '%') + ', ' + s.neutral_any + ' any-severity findings (' + (s.neutral_share_of_clean_any === null ? 'no findings on clean PRs' : (s.neutral_share_of_clean_any * 100).toFixed(1) + '% of them') + ') and ' + s.neutral_blocking + ' blocking findings on clean PRs neutral in break zones (' + (s.neutral_share_of_clean_blocking === null ? 'no blocking findings on clean PRs' : (s.neutral_share_of_clean_blocking * 100).toFixed(1) + '% of them') + '), ' + (s.usd_per_session === null ? 'no priced session' : '$' + s.usd_per_session.toFixed(2) + ' per session') + ', ' + (s.usd_per_caught_bug !== null ? '$' + s.usd_per_caught_bug.toFixed(2) + ' per caught bug' : s.unpriced_sessions ? 'no cost per caught bug (unpriced sessions)' : 'no caught bug') + '.');
    for (const cmp of [c.told, c.installed, c.versus]) {
      if (!cmp) continue;
      const isPrimary = c.primary && cmp === c.told;
      out.push('  ' + (cmp.reference_cell === c.cell ? cmp.variant + ' minus plain' + (cmp.variant === 'installed' ? ' (intention-to-treat)' : '') + ':' : c.cell + ' ' + cmp.variant + ' minus ' + cmp.reference_cell + ' plain on the same units, paired by bug (secondary harness row, outside Holm):'));
      for (const [name, e] of [[isPrimary ? 'any-severity catch (primary)' : 'any-severity catch', cmp.any], ['blocking-only catch (secondary)', cmp.blocking]] as const)
        out.push('    ' + name + ' ' + (e.rate.variant * 100).toFixed(1) + '% vs ' + (e.rate.reference * 100).toFixed(1) + '% on ' + e.bugs + ' bugs in ' + e.clusters + ' repos: ' + pts(e.delta) + ' points ' + rangePts(e.ci95) + ', p ' + fmtP(e.p) + (e.p_holm !== null ? ', Holm ' + fmtP(e.p_holm) : '') + '.');
      if (cmp.per_protocol) {
        const pp = cmp.per_protocol;
        if (pp.recorded > 0) {
          out.push('    per-protocol sensitivity (installed opened skill on ' + pp.opened + '/' + pp.total_bugs + ' bugs, activation ' + (pp.activation_rate! * 100).toFixed(1) + '%): any-severity ' + (pp.any.rate.variant * 100).toFixed(1) + '% vs ' + (pp.any.rate.reference * 100).toFixed(1) + '% on ' + pp.any.bugs + ' bugs in ' + pp.any.clusters + ' repos: ' + pts(pp.any.delta) + ' points ' + rangePts(pp.any.ci95) + ', p ' + fmtP(pp.any.p) + '; blocking ' + pts(pp.blocking.delta) + ' points ' + rangePts(pp.blocking.ci95) + ', p ' + fmtP(pp.blocking.p) + '.');
        } else {
          out.push('    per-protocol sensitivity (installed opened skill): not recorded (no skill_opened field).');
        }
      }
      if (cmp.location_only) out.push('    location-only catch (secondary): any-severity ' + pts(cmp.location_only.any.delta) + ' ' + rangePts(cmp.location_only.any.ci95) + ', blocking ' + pts(cmp.location_only.blocking.delta) + ' ' + rangePts(cmp.location_only.blocking.ci95) + '.');
      out.push('    any-severity false alarms per clean PR (distinct places outside break zones) ' + fmtGuard(cmp.any_guard) + '.');
      const cf = cmp.clean_findings;
      out.push('    mean findings per clean PR ' + cf.per_pr.variant.toFixed(2) + ' vs ' + cf.per_pr.reference.toFixed(2) + ' on ' + cf.clean_prs + ' clean PRs: ' + (cf.delta === null ? 'no difference' : signed(cf.delta)) + (cf.ci95 ? ' [' + cf.ci95.map((x) => x.toFixed(2)).join(', ') + ']' : '') + (cf.reasons.length ? ' (' + cf.reasons.join('; ') + ')' : '') + '.');
      const car = cmp.clean_any_finding_rate;
      out.push('    clean-PR any-finding rate (outside break zones) ' + (car.rate.variant * 100).toFixed(1) + '% vs ' + (car.rate.reference * 100).toFixed(1) + '% on ' + car.clean_prs + ' clean PRs: ' + (car.delta === null ? 'no difference' : pts(car.delta) + ' points') + (car.ci95 ? ' ' + rangePts(car.ci95) : '') + (car.reasons.length ? ' (' + car.reasons.join('; ') + ')' : '') + '.');
      const bf = cmp.bug_findings;
      out.push('    mean findings per bug PR ' + bf.per_pr.variant.toFixed(2) + ' vs ' + bf.per_pr.reference.toFixed(2) + ' on ' + bf.bug_prs + ' bug PRs: ' + (bf.delta === null ? 'no difference' : signed(bf.delta)) + (bf.ci95 ? ' [' + bf.ci95.map((x) => x.toFixed(2)).join(', ') + ']' : '') + (bf.reasons.length ? ' (' + bf.reasons.join('; ') + ')' : '') + '.');
      out.push('    blocking false alarms per clean PR ' + fmtGuard(cmp.guard) + '.');
      out.push('    sensitivity, strict subset (clean PRs no breaker broke): any-severity false alarms per clean PR ' + fmtStrict(cmp.any_guard_strict) + '; blocking false alarms per clean PR ' + fmtStrict(cmp.guard_strict) + '; not used for the verdict.');
      out.push('    gaps dropped: any-severity ' + pts(cmp.gaps_dropped.any.delta) + ' ' + rangePts(cmp.gaps_dropped.any.ci95) + ' on ' + cmp.gaps_dropped.any.bugs + ' bugs, blocking ' + pts(cmp.gaps_dropped.blocking.delta) + ' ' + rangePts(cmp.gaps_dropped.blocking.ci95) + '.');
      out.push('    gaps dropped (clean PRs): any-severity false alarms per clean PR ' + fmtStrict(cmp.any_guard_gaps_dropped) + '; blocking false alarms per clean PR ' + fmtStrict(cmp.guard_gaps_dropped) + '; sensitivity only.');
    }
    if (c.equal_spend) for (const p of c.equal_spend.points) out.push('  told vs plain-' + p.k + ' (' + usdOrNa(p.usd_per_unit.told) + ' vs ' + usdOrNa(p.usd_per_unit.plain_k) + ' per unit' + (c.equal_spend.matched_k === p.k ? ', matched cost' : '') + '): any-severity ' + pts(p.any.delta) + ' ' + rangePts(p.any.ci95) + ', blocking ' + pts(p.blocking.delta) + ' ' + rangePts(p.blocking.ci95) + ', any-severity false alarms ' + (p.any_false_alarms.delta ?? 0).toFixed(2) + ', blocking false alarms ' + (p.false_alarms.delta ?? 0).toFixed(2) + '.');
    for (const h of c.headroom) out.push('  headroom (' + h.severity + '): ' + h.can_tell_apart + ' of ' + h.bugs + ' bugs can tell arms apart, ' + h.every_arm_caught + ' caught by every arm, ' + h.no_arm_caught + ' by none.');
    for (const f of c.gap_flags) out.push('  gap flag: ' + f + '.');
    if (c.verdict) out.push('  verdict: ' + c.verdict.label + ' (' + c.verdict.rule + ').');
  }
  return out.join('\n') + '\n';
}

export function parseArgs(argv: string[], repeat: ReadonlySet<string>, known: ReadonlySet<string>, bools: ReadonlySet<string>): Map<string, string[]> {
  const flags = new Map<string, string[]>();
  for (let k = 0; k < argv.length; k++) {
    const a = argv[k]!;
    if (!known.has(a)) fail('unknown flag ' + JSON.stringify(a));
    if (bools.has(a)) { flags.set(a, ['true']); continue; }
    const v = argv[++k];
    if (v === undefined || v.startsWith('--')) fail(a + ' needs a value');
    if (!repeat.has(a) && flags.has(a)) fail(a + ' is given twice');
    flags.set(a, [...(flags.get(a) ?? []), v!]);
  }
  return flags;
}

export const intFlag = (flags: Map<string, string[]>, n: string, fallback?: number): number => {
  const raw = flags.get(n)?.[0];
  if (raw === undefined) return fallback ?? fail('needs ' + n);
  const x = Number(raw);
  return Number.isSafeInteger(x) && x >= 0 ? x : fail(n + ' is a non-negative integer, not ' + JSON.stringify(raw));
};

export const numFlag = (flags: Map<string, string[]>, n: string, fallback?: number): number => {
  const raw = flags.get(n)?.[0];
  if (raw === undefined) return fallback ?? fail('needs ' + n);
  const x = Number(raw);
  return Number.isFinite(x) && x >= 0 ? x : fail(n + ' is a non-negative number, not ' + JSON.stringify(raw));
};

/** Reads the inputs every analysis command shares. */
export function loadInputs(flags: Map<string, string[]>, withJudge: boolean) {
  const need = (n: string) => flags.get(n)?.[0] ?? fail('needs ' + n);
  const suite = loadSuite(need('--suite'));
  const sessions = (flags.get('--sessions') ?? fail('needs --sessions')).flatMap((p) => readJsonl<SessionRecord>(p));
  const judge = withJudge ? (flags.get('--judge') ?? fail('needs --judge')).flatMap((p) => readJsonl<JudgeRow>(p)) : null;
  const adjudication = flags.has('--adjudication') ? flags.get('--adjudication')!.flatMap((p) => readJsonl<AdjudicationRow>(p)) : null;
  const cells = JSON.parse(readFileSync(need('--cells'), 'utf8')) as CellConfig[];
  return { suite, sessions, judge, adjudication, cells, table: score(suite, sessions, judge, adjudication, { breakZones: breakZonesFlag(flags.get('--break-zones')?.[0]) }) };
}

function applyInterimFile(cells: CellConfig[], path: string): CellConfig[] {
  const look = JSON.parse(readFileSync(path, 'utf8')) as { decisions?: Array<{ cell: string; decision: string }> };
  const decisions = Array.isArray(look.decisions) ? look.decisions : fail('--interim ' + path + ' has no decisions array');
  const stops = new Map(decisions.filter((d) => d.decision === 'stop-efficacy' || d.decision === 'stop-harm').map((d) => [d.cell, d.decision as 'stop-efficacy' | 'stop-harm']));
  return cells.map((c) => (stops.has(c.id) ? { ...c, stopped_at_interim: stops.get(c.id)! } : c));
}

function main(argv: string[]): void {
  const flags = parseArgs(argv, new Set(['--sessions', '--judge', '--adjudication']), new Set(['--suite', '--sessions', '--judge', '--adjudication', '--cells', '--interim', '--seed', '--draws', '--mc-seed', '--mc-draws', '--guard-limit', '--any-guard-limit', '--break-zones', '--json', '--out']), new Set(['--json']));
  const loaded = loadInputs(flags, true);
  const { suite, table } = loaded;
  const cells = flags.has('--interim') ? applyInterimFile(loaded.cells, flags.get('--interim')![0]!) : loaded.cells;
  const seed = intFlag(flags, '--seed');
  const o: Options = {
    ...defaultOptions(seed),
    draws: intFlag(flags, '--draws', DEFAULT_DRAWS),
    mc_seed: intFlag(flags, '--mc-seed', seed),
    mc_draws: intFlag(flags, '--mc-draws', DEFAULT_DRAWS),
    guard_limit: numFlag(flags, '--guard-limit', GUARD_LIMIT),
    any_guard_limit: numFlag(flags, '--any-guard-limit', ANY_GUARD_LIMIT),
  };
  const a = analyze(suite, table, cells, o);
  const json = JSON.stringify(a, null, 2) + '\n';
  if (flags.has('--out')) writeFileSync(flags.get('--out')![0]!, json);
  process.stdout.write(flags.has('--json') ? json : renderText(a));
}

if (import.meta.main) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    if (!(e instanceof ScoreError)) throw e;
    process.stderr.write('analyze: ' + e.message + '\n');
    process.exit(2);
  }
}
