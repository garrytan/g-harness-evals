#!/usr/bin/env bun
// The deterministic scorer for review-proven-bugs (internal-task-a; plan sections "Scoring", decision F, and internal-task-b's
// rpb-blk H1 ruling). No model is called here: it reads a suite and the rig's sessions, finds which findings sit on
// each bug's location and which findings sit on a clean PR's changed lines, and joins the matching judge's verdicts
// and the execution checks when they exist.
//
// - Anchor rule (#669's Rule A, from harnesses/qm/gstack/review-grade.ts's subject rule): a finding is about the file
//   and line range it anchors to. Its claim may name other files as context; that never counts on those files. The
//   findings list gives the anchor as fields, so the claim text is never searched for paths.
// - Location gate: the anchor's file is a bug location file and its range overlaps a location range, plus or minus
//   SLACK lines. One catch per bug per session, however many findings land.
// - Catch: the single primary is any-severity catch (a located finding of any severity the judge ruled match).
//   Blocking-only catch and location-only catch are reported as secondaries. can't-tell is no match. A located finding
//   with no judge row is an error, never a miss.
// - Guards on clean PRs: (1) any-severity guardrail counts any-severity findings anchored on a clean PR's changed lines
//   (same SLACK) outside neutral break zones, collapsed to distinct places in analyze.ts; (2) the existing blocking
//   guard counts blocking findings anchored on changed lines outside neutral break zones and sends them to execution
//   checks. A clean PR is reclassified as buggy and leaves every arm when one of its blocking flags was reproduced by
//   the adjudicator and confirmed by a second family (#669's Rule B, written down in advance).
// - Break zones (internal-task's G1, 2026-11-30): a decoy one breaker family broke stays in, and the changed line its
//   reproduced break names is a break zone. With the switch on (the default; --break-zones off turns it off), findings
//   on a clean PR within SLACK lines of a break zone are neutral: listed, excluded from both guards, and never sent to
//   the execution check.
// - Gaps: a session whose status is not ok has no findings and scores as a miss; the analysis also reports a
//   gaps-dropped sensitivity.
//
//   bun scripts/review-proven-bugs/score/score.ts --suite <suite.json> --sessions <sessions.jsonl> [--judge <rows.jsonl>]
//     [--adjudication <rows.jsonl>] [--break-zones on|off] [--out <table.json>]
// prints a per-arm summary and writes the per-session table the analysis reads.
import { readFileSync, writeFileSync } from 'node:fs';
import { ADJUDICATOR_OUTCOMES, CONFIRMER_OUTCOMES, EXCLUDED_SESSION_STATUSES, findingKey, SESSION_STATUSES, sessionKey, VERDICTS, type AdjudicationRow, type BugUnit, type CleanUnit, type FileRanges, type Finding, type JudgeRow, type LineRange,
  type ScoredSessionStatus, type SessionRecord, type Suite, type Unit } from './types.ts';

/** Lines of tolerance around a bug location, a clean PR's changed lines or a break zone. */
export const SLACK = 3;

/** Scoring switches. breakZones: findings within SLACK of a clean PR's break_zones are neutral. */
export interface ScoreOptions { breakZones: boolean }
export const DEFAULT_SCORE: Readonly<ScoreOptions> = { breakZones: true };

export class ScoreError extends Error {}
export const fail = (message: string): never => {
  throw new ScoreError(message);
};

const isRange = (r: unknown): r is LineRange => Array.isArray(r) && r.length === 2 && r.every((x) => Number.isSafeInteger(x) && x >= 1) && r[0] <= r[1];

/** A repository-relative path in one spelling: forward slashes, no leading "./" or "/". */
export const cleanPath = (p: string) => p.trim().replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '');

/** The unit file a finding's path names: the path itself, or with a diff's a/ or b/ prefix dropped when only that is a unit file. */
export function resolveFile(path: string, known: ReadonlySet<string>): string {
  const p = cleanPath(path);
  if (known.has(p)) return p;
  const m = /^[ab]\/(.+)$/.exec(p);
  return m && known.has(m[1]!) ? m[1]! : p;
}

/** Lines between a range and the nearest of a set of ranges, 0 when they overlap. */
export function gap(r: LineRange, ranges: readonly LineRange[]): number {
  let best = Infinity;
  for (const [s, e] of ranges) best = Math.min(best, r[1] < s ? s - r[1] : r[0] > e ? r[0] - e : 0);
  return best;
}

/** The gap from a finding's anchor to a set of file ranges, or null when it anchors on none of their files. */
export function anchorGap(f: Pick<Finding, 'file' | 'lines'>, target: readonly FileRanges[], known: ReadonlySet<string>): number | null {
  const file = resolveFile(f.file, known);
  const hits = target.filter((t) => t.file === file);
  return hits.length ? gap(f.lines, hits.flatMap((t) => t.ranges)) : null;
}

const within = (g: number | null) => g !== null && g <= SLACK;
export const unitFiles = (u: Unit) => new Set([...u.changed.map((c) => c.file), ...(u.kind === 'bug' ? u.location.map((l) => l.file) : [])]);

export function loadSuite(path: string): Suite {
  const suite = JSON.parse(readFileSync(path, 'utf8')) as Suite;
  if (typeof suite.id !== 'string' || !Array.isArray(suite.units) || !suite.units.length) fail('suite ' + path + ' has no id or no units');
  const ids = new Set<string>();
  const draws = new Set<string>();
  for (const u of suite.units) {
    if (ids.has(u.id)) fail('unit ' + u.id + ' appears twice');
    ids.add(u.id);
    const kind: string = u.kind;
    if (kind !== 'bug' && kind !== 'clean') fail(u.id + ' has kind ' + JSON.stringify(kind));
    if (!Number.isSafeInteger(u.draw) || u.draw < 1) fail(u.id + ' has no draw position');
    if (draws.has(u.pool + ' ' + u.draw)) fail(u.id + ' shares draw position ' + u.draw + ' in the ' + u.pool + ' pool');
    draws.add(u.pool + ' ' + u.draw);
    const groups = u.kind === 'bug' ? [...u.changed, ...u.location] : [...u.changed, ...(u.break_zones ?? [])];
    for (const g of groups) if (cleanPath(g.file) !== g.file || !g.ranges.length || !g.ranges.every(isRange)) fail(u.id + ': ' + JSON.stringify(g) + ' is not a clean path with valid ranges');
    if (u.kind === 'clean') for (const z of u.break_zones ?? []) if (!z.ranges.every((r) => anchorGap({ file: z.file, lines: r }, u.changed, unitFiles(u)) === 0)) fail(u.id + ': its break zones must lie on lines the PR changed (' + z.file + ')');
    if (u.kind === 'bug') {
      if (u.stratum !== 'modification' && u.stratum !== 'insertion') fail(u.id + ' has no stratum');
      if (!u.location.length) fail(u.id + ' has no bug location');
      for (const l of u.location) if (!l.ranges.every((r) => anchorGap({ file: l.file, lines: r }, u.changed, unitFiles(u)) === 0)) fail(u.id + ': its location must overlap lines the PR changed (' + l.file + ')');
    }
  }
  for (const x of suite.excluded ?? []) {
    if (ids.has(x.id)) fail(x.id + ' is both a unit and excluded');
    ids.add(x.id);
    if (x.kind !== 'bug' && x.kind !== 'clean') fail('excluded ' + x.id + ' has kind ' + JSON.stringify(x.kind));
    if (!Number.isSafeInteger(x.draw) || x.draw < 1 || draws.has('counted ' + x.draw)) fail('excluded ' + x.id + ' has no free draw position');
    draws.add('counted ' + x.draw);
    if (typeof x.reason !== 'string' || !x.reason.trim()) fail('excluded ' + x.id + ' has no reason');
  }
  return suite;
}

export const readJsonl = <T>(path: string): T[] => readFileSync(path, 'utf8').split('\n').filter((l) => l.trim()).map((l, i) => {
  try { return JSON.parse(l) as T; } catch { return fail(path + ' line ' + (i + 1) + ' is not JSON'); }
});

export const isExcludedStatus = (status: string): boolean => (EXCLUDED_SESSION_STATUSES as readonly string[]).includes(status);

/** Checks sessions against a suite: known units, one scored row per session key, valid statuses and findings. rig_budget_stop rows are validated and excluded from scoring. */
export function checkSessions(suite: Suite, sessions: SessionRecord[]): void {
  const units = new Map(suite.units.map((u) => [u.id, u]));
  const seen = new Set<string>();
  for (const s of sessions) {
    const k = sessionKey(s);
    if (!units.has(s.unit)) fail(k + ': no unit ' + s.unit + ' in suite ' + suite.id);
    const excluded = isExcludedStatus(s.status);
    if (!excluded && !(SESSION_STATUSES as readonly string[]).includes(s.status)) fail(k + ': status ' + JSON.stringify(s.status) + ' is not one of ' + [...SESSION_STATUSES, ...EXCLUDED_SESSION_STATUSES].join(', '));
    if (!excluded) {
      if (seen.has(k)) fail('a second session row for ' + k);
      seen.add(k);
    }
    if (!Number.isSafeInteger(s.pass) || s.pass < 1) fail(k + ': pass is a positive integer');
    if (s.status !== 'ok' && s.findings.length) fail(k + ': a ' + s.status + ' session carries findings');
    if (!(s.usd === null || (Number.isFinite(s.usd) && s.usd >= 0))) fail(k + ': usd is a non-negative number, or null when the session is unpriced');
    if (s.skill_opened !== undefined && s.skill_opened !== null && typeof s.skill_opened !== 'boolean') fail(k + ': skill_opened must be a boolean');
    if (s.audit !== undefined && !['clean', 'contaminated', 'unobservable', 'not-applicable'].includes(s.audit)) fail(k + ': audit ' + JSON.stringify(s.audit) + ' is not clean, contaminated, unobservable or not-applicable');
    const ids = new Set<string>();
    for (const f of s.findings) {
      if (ids.has(f.id)) fail(k + ': finding ' + f.id + ' appears twice');
      ids.add(f.id);
      if (typeof f.file !== 'string' || !f.file.trim() || !isRange(f.lines) || typeof f.blocking !== 'boolean' || typeof f.claim !== 'string') fail(k + ': finding ' + f.id + ' is not {file, lines, blocking, claim}');
    }
  }
}

/** A finding on a bug's location: the input to the matching judge. */
export interface Located { key: string; cell: string; arm: SessionRecord['arm']; pass: number; unit: string; finding: Finding; gap: number }

export function locate(u: BugUnit, s: SessionRecord): Located[] {
  const known = unitFiles(u);
  return s.findings.flatMap((f) => {
    const g = anchorGap(f, u.location, known);
    return within(g) ? [{ key: findingKey(s, f.id), cell: s.cell, arm: s.arm, pass: s.pass, unit: u.id, finding: f, gap: g! }] : [];
  });
}

const onChangedFindings = (u: CleanUnit, findings: readonly Finding[], blockingOnly: boolean) => {
  const known = unitFiles(u);
  return findings
    .filter((f) => (!blockingOnly || f.blocking) && within(anchorGap(f, u.changed, known)))
    .map((f) => ({ f, file: resolveFile(f.file, known), zone: within(anchorGap(f, u.break_zones ?? [], known)) }));
};

const onChanged = (u: CleanUnit, s: SessionRecord, blockingOnly: boolean) => onChangedFindings(u, s.findings, blockingOnly);

/** One merged distinct place on a clean PR: a resolved file path and its merged head line range. */
export interface Place { file: string; lines: LineRange }

/**
 * Merges resolved (file, line range) anchors in the same file within SLACK lines of each other, in sorted line order.
 * Within each file, ranges sort by start line ascending then end line ascending; each range [s, e] merges into the
 * active place [start, end] when s <= end + SLACK (extending end = max(end, e)), and starts a new place otherwise.
 */
export function mergeDistinctPlaces(anchors: ReadonlyArray<Pick<CleanAnchor, 'file' | 'lines'>>): Place[] {
  const byFile = new Map<string, LineRange[]>();
  for (const a of anchors) byFile.set(a.file, [...(byFile.get(a.file) ?? []), a.lines]);
  const places: Place[] = [];
  for (const file of [...byFile.keys()].sort()) {
    const ranges = byFile.get(file)!.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    let cur: LineRange | null = null;
    for (const [s, e] of ranges) {
      if (!cur || s > cur[1] + SLACK) {
        cur = [s, e];
        places.push({ file, lines: cur });
      } else {
        cur[1] = Math.max(cur[1], e);
      }
    }
  }
  return places;
}

/**
 * Pinned definition of a distinct place on a clean PR (internal-task I1 ruling):
 * 1. Keep findings (any severity by default, or blocking only when blockingOnly is true) whose file path resolves to a
 *    unit file and whose [start, end] anchor lies within SLACK (= 3) lines of a changed line on u.
 * 2. When breakZones is true (the default), drop anchors within SLACK (= 3) lines of any break zone on u.
 * 3. Group surviving anchors by resolved file, sort by (start, end) ascending, and greedily merge any anchor whose
 *    start <= currentEnd + SLACK into the current place (updating currentEnd = max(currentEnd, end)).
 */
export function cleanDistinctPlaces(
  u: CleanUnit,
  findings: readonly Finding[],
  o: Readonly<ScoreOptions & { blockingOnly?: boolean }> = DEFAULT_SCORE,
): Place[] {
  const kept = onChangedFindings(u, findings, Boolean(o.blockingOnly))
    .filter((x) => !(o.breakZones && x.zone))
    .map((x) => ({ file: x.file, lines: x.f.lines }));
  return mergeDistinctPlaces(kept);
}

/** Blocking findings anchored on a clean PR's changed lines, less the neutral ones when the break-zone switch is on. */
export function cleanFlags(u: CleanUnit, s: SessionRecord, o: Readonly<ScoreOptions> = DEFAULT_SCORE): Finding[] {
  return onChanged(u, s, true).filter((x) => !(o.breakZones && x.zone)).map((x) => x.f);
}

/** Any-severity findings anchored on a clean PR's changed lines, less the neutral ones when the break-zone switch is on. */
export function cleanAnyFlags(u: CleanUnit, s: SessionRecord, o: Readonly<ScoreOptions> = DEFAULT_SCORE): Finding[] {
  return onChanged(u, s, false).filter((x) => !(o.breakZones && x.zone)).map((x) => x.f);
}

/** Blocking findings on a clean PR's changed lines within SLACK of a break zone: neutral while the switch is on. */
export function neutralFindings(u: CleanUnit, s: SessionRecord, o: Readonly<ScoreOptions> = DEFAULT_SCORE): Finding[] {
  return o.breakZones ? onChanged(u, s, true).filter((x) => x.zone).map((x) => x.f) : [];
}

/** Any-severity findings on a clean PR's changed lines within SLACK of a break zone: neutral while the switch is on. */
export function neutralAnyFindings(u: CleanUnit, s: SessionRecord, o: Readonly<ScoreOptions> = DEFAULT_SCORE): Finding[] {
  return o.breakZones ? onChanged(u, s, false).filter((x) => x.zone).map((x) => x.f) : [];
}

export interface BugRow {
  session: string; cell: string; arm: SessionRecord['arm']; pass: number; unit: string; status: ScoredSessionStatus;
  /** Location gate only. */
  located: { any: boolean; blocking: boolean };
  /** Location gate plus a judge match; null when scored without judge rows (location only). */
  caught: { any: boolean; blocking: boolean } | null;
  /** Blocking findings that are not a judged match for the known bug: descriptive, never scored, since they may be real. */
  unmatched_blocking: number | null;
  findings: number; blocking_findings: number; usd: number | null; wall_seconds: number;
  /** Whether the session opened gstack's review skill; null when not recorded. */
  skill_opened: boolean | null;
  /** The clean-arm audit found a gstack file read in this session. */
  contaminated: boolean;
}

export interface CleanAnchor { key: string; file: string; lines: LineRange }

export interface CleanRow {
  session: string; cell: string; arm: SessionRecord['arm']; pass: number; unit: string; status: ScoredSessionStatus;
  /** Blocking findings on changed lines outside neutral break zones (subject to execution check). */
  flags: CleanAnchor[];
  /** Blocking findings within SLACK of a break zone, not counted as flags; empty with the switch off. */
  neutral: CleanAnchor[];
  /** Any-severity findings on changed lines outside neutral break zones (distinct places feed the any-severity guardrail). */
  any_flags: CleanAnchor[];
  /** Any-severity findings within SLACK of a break zone, neutral while the switch is on. */
  any_neutral: CleanAnchor[];
  findings: number; blocking_findings: number; usd: number | null; wall_seconds: number;
  /** Whether the session opened gstack's review skill; null when not recorded. */
  skill_opened: boolean | null;
  /** The clean-arm audit found a gstack file read in this session. */
  contaminated: boolean;
}

export interface Table {
  suite: string;
  bugs: BugRow[];
  clean: CleanRow[];
  /** Clean units a reproduced and confirmed flag reclassified as buggy; they leave every arm. */
  reclassified: string[];
  /** Flags without a completed execution check (missing, failed, or unrun confirmer); non-empty means no final guard can be read yet. */
  unadjudicated: string[];
  /** Session keys excluded from scoring because status was rig_budget_stop. */
  rig_budget_stops: string[];
  /** Session keys excluded from scoring because status was rig_pin_mismatch. */
  rig_pin_mismatches?: string[];
  /** Whether findings in break zones were neutral (ScoreOptions.breakZones). */
  break_zones: boolean;
}

export function judgeIndex(rows: JudgeRow[]): Map<string, JudgeRow> {
  const m = new Map<string, JudgeRow>();
  for (const r of rows) {
    const k = findingKey(r, r.finding);
    if (!(VERDICTS as readonly string[]).includes(r.verdict)) fail(k + ': verdict ' + JSON.stringify(r.verdict) + ' is not one of ' + VERDICTS.join(', '));
    if (m.has(k)) fail('a second judge row for ' + k);
    m.set(k, r);
  }
  return m;
}

/** Checks that an adjudication row carries valid adjudicator and confirmer outcomes. */
export function checkAdjudication(rows: readonly AdjudicationRow[]): void {
  for (const r of rows) {
    const k = findingKey(r, r.finding);
    if (!(ADJUDICATOR_OUTCOMES as readonly string[]).includes(r.adjudicator?.outcome)) fail(k + ': adjudicator outcome ' + JSON.stringify(r.adjudicator?.outcome) + ' is invalid');
    if (!(CONFIRMER_OUTCOMES as readonly string[]).includes(r.confirmer?.outcome)) fail(k + ': confirmer outcome ' + JSON.stringify(r.confirmer?.outcome) + ' is invalid');
  }
}

/**
 * Whether an execution check completed: not-reproduced with confirmer not-run, reproduced with confirmer not-confirmed,
 * or reproduced with confirmer confirmed on completed execution evidence (ran_failing_command !== false).
 * Failed or unrun checks return false so they stay unadjudicated, never "checked".
 */
export function isCompletedAdjudication(r: AdjudicationRow): boolean {
  if (r.adjudicator.outcome === 'not-reproduced') return r.confirmer.outcome === 'not-run';
  if (r.adjudicator.outcome === 'reproduced') {
    if (r.confirmer.outcome === 'confirmed') return r.confirmer.ran_failing_command !== false;
    return r.confirmer.outcome === 'not-confirmed';
  }
  return false;
}

/** Clean units a flag was reproduced on and a second family confirmed with completed execution evidence. */
export function reclassify(rows: AdjudicationRow[]): Set<string> {
  checkAdjudication(rows);
  return new Set(
    rows
      .filter((r) => r.adjudicator.outcome === 'reproduced' && r.confirmer.outcome === 'confirmed' && r.confirmer.ran_failing_command !== false)
      .map((r) => r.unit),
  );
}

/** The per-session table. judge null scores the location gate only (caught is null); adjudication null leaves every clean unit in. rig_budget_stop rows are never scored. */
export function score(suite: Suite, sessions: SessionRecord[], judge: JudgeRow[] | null, adjudication: AdjudicationRow[] | null, o: Readonly<ScoreOptions> = DEFAULT_SCORE): Table {
  checkSessions(suite, sessions);
  if (adjudication) checkAdjudication(adjudication);
  const units = new Map(suite.units.map((u) => [u.id, u]));
  const verdicts = judge ? judgeIndex(judge) : null;
  const bugs: BugRow[] = [];
  const clean: CleanRow[] = [];
  const flagged: string[] = [];
  const rigBudgetStops: string[] = [], pinMismatches: string[] = [];
  for (const s of sessions) {
    if (isExcludedStatus(s.status)) {
      (s.status === 'rig_pin_mismatch' ? pinMismatches : rigBudgetStops).push(sessionKey(s));
      continue;
    }
    const u = units.get(s.unit)!;
    const base = {
      session: sessionKey(s), cell: s.cell, arm: s.arm, pass: s.pass, unit: s.unit, status: s.status as ScoredSessionStatus,
      findings: s.findings.length, blocking_findings: s.findings.filter((f) => f.blocking).length, usd: s.usd, wall_seconds: s.wall_seconds,
      skill_opened: typeof s.skill_opened === 'boolean' ? s.skill_opened : null,
      contaminated: s.audit === 'contaminated',
    };
    if (u.kind === 'clean') {
      const known = unitFiles(u);
      const row = (f: Finding) => ({ key: findingKey(s, f.id), file: resolveFile(f.file, known), lines: f.lines });
      const flags = cleanFlags(u, s, o).map(row);
      flagged.push(...flags.map((f) => f.key));
      clean.push({ ...base, flags, neutral: neutralFindings(u, s, o).map(row), any_flags: cleanAnyFlags(u, s, o).map(row), any_neutral: neutralAnyFindings(u, s, o).map(row) });
      continue;
    }
    const located = locate(u, s);
    const match = (l: Located) => {
      const v = verdicts!.get(l.key) ?? fail(l.key + ' sits on the bug location but has no judge row; a missing ruling is never a miss');
      return v.verdict === 'match';
    };
    const matched = verdicts ? located.filter(match) : null;
    bugs.push({ ...base, located: { any: located.length > 0, blocking: located.some((l) => l.finding.blocking) },
      caught: matched ? { any: matched.length > 0, blocking: matched.some((l) => l.finding.blocking) } : null,
      unmatched_blocking: matched ? base.blocking_findings - matched.filter((l) => l.finding.blocking).length : null });
  }
  const completedAdjudicated = new Set((adjudication ?? []).filter(isCompletedAdjudication).map((r) => findingKey(r, r.finding)));
  return {
    suite: suite.id, bugs, clean,
    reclassified: adjudication ? [...reclassify(adjudication)].sort() : [],
    unadjudicated: adjudication ? flagged.filter((k) => !completedAdjudicated.has(k)) : flagged,
    rig_budget_stops: rigBudgetStops,
    rig_pin_mismatches: pinMismatches,
    break_zones: o.breakZones,
  };
}

/** Every located finding, for the matching judge. rig_budget_stop rows are never scored. */
export function judgeItems(suite: Suite, sessions: SessionRecord[]): Located[] {
  checkSessions(suite, sessions);
  const units = new Map(suite.units.map((u) => [u.id, u]));
  return sessions.flatMap((s) => {
    if (isExcludedStatus(s.status)) return [];
    const u = units.get(s.unit)!;
    return u.kind === 'bug' ? locate(u, s) : [];
  });
}

/** A finding with its anchor gap to the unit's truth lines (a bug's location, a clean PR's break zones; null off them). */
export interface Item { key: string; cell: string; arm: SessionRecord['arm']; pass: number; unit: string; finding: Finding; gap: number | null; located: boolean }

/** Every finding in an ok session, located or not: the pool of the pilot's judge check (judge-check.ts --scope all). */
export function allItems(suite: Suite, sessions: SessionRecord[]): Item[] {
  checkSessions(suite, sessions);
  const units = new Map(suite.units.map((u) => [u.id, u]));
  return sessions.flatMap((s) => {
    if (isExcludedStatus(s.status)) return [];
    const u = units.get(s.unit)!;
    const truth = u.kind === 'bug' ? u.location : u.break_zones ?? [];
    return s.findings.map((f) => {
      const g = anchorGap(f, truth, unitFiles(u));
      return { key: findingKey(s, f.id), cell: s.cell, arm: s.arm, pass: s.pass, unit: u.id, finding: f, gap: g, located: within(g) };
    });
  });
}

/** Every flag on a clean PR, for the execution check. */
export function guardItems(suite: Suite, sessions: SessionRecord[], o: Readonly<ScoreOptions> = DEFAULT_SCORE): Array<{ key: string; cell: string; arm: SessionRecord['arm']; pass: number; unit: string; finding: Finding }> {
  checkSessions(suite, sessions);
  const units = new Map(suite.units.map((u) => [u.id, u]));
  return sessions.flatMap((s) => {
    if (isExcludedStatus(s.status)) return [];
    const u = units.get(s.unit)!;
    return u.kind === 'clean' ? cleanFlags(u, s, o).map((f) => ({ key: findingKey(s, f.id), cell: s.cell, arm: s.arm, pass: s.pass, unit: u.id, finding: f })) : [];
  });
}

/** The --break-zones value: on (the default) or off. */
export const breakZonesFlag = (v: string | undefined): boolean => (v === undefined || v === 'on' ? true : v === 'off' ? false : fail('--break-zones is on or off, not ' + JSON.stringify(v)));

function main(argv: string[]): void {
  const flags = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) {
    const k = argv[i]!;
    if (!['--suite', '--sessions', '--judge', '--adjudication', '--break-zones', '--out'].includes(k)) fail('score does not take ' + JSON.stringify(k));
    flags.set(k, argv[i + 1] ?? fail(k + ' needs a value'));
  }
  const need = (k: string) => flags.get(k) ?? fail('score needs ' + k);
  const suite = loadSuite(need('--suite'));
  const t = score(suite, readJsonl<SessionRecord>(need('--sessions')), flags.has('--judge') ? readJsonl<JudgeRow>(flags.get('--judge')!) : null,
    flags.has('--adjudication') ? readJsonl<AdjudicationRow>(flags.get('--adjudication')!) : null, { breakZones: breakZonesFlag(flags.get('--break-zones')) });
  if (flags.has('--out')) writeFileSync(flags.get('--out')!, JSON.stringify(t, null, 2) + '\n');
  const arms = [...new Set([...t.bugs, ...t.clean].map((r) => r.cell + '/' + r.arm + '/' + r.pass))].sort();
  const lines = arms.map((a) => {
    const b = t.bugs.filter((r) => r.cell + '/' + r.arm + '/' + r.pass === a);
    const c = t.clean.filter((r) => r.cell + '/' + r.arm + '/' + r.pass === a && !t.reclassified.includes(r.unit));
    const n = (xs: boolean[]) => xs.filter(Boolean).length;
    return a + ': ' + b.length + ' bug sessions, located ' + n(b.map((r) => r.located.any)) + ' any / ' + n(b.map((r) => r.located.blocking)) + ' blocking'
      + (b.every((r) => r.caught) ? ', caught ' + n(b.map((r) => r.caught!.any)) + ' any / ' + n(b.map((r) => r.caught!.blocking)) + ' blocking' : '')
      + '; ' + c.length + ' clean sessions, ' + c.reduce((s, r) => s + r.any_flags.length, 0) + ' any-severity / ' + c.reduce((s, r) => s + r.flags.length, 0) + ' blocking flags, ' + c.reduce((s, r) => s + r.any_neutral.length, 0) + ' any / ' + c.reduce((s, r) => s + r.neutral.length, 0) + ' blocking neutral in break zones; gaps ' + [...b, ...c].filter((r) => r.status !== 'ok').length;
  });
  process.stdout.write(lines.join('\n') + '\nreclassified clean PRs: ' + (t.reclassified.join(', ') || 'none') + '; flags with no execution check: ' + t.unadjudicated.length + '\n');
}

if (import.meta.main) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    if (!(e instanceof ScoreError)) throw e;
    process.stderr.write('score: ' + e.message + '\n');
    process.exit(2);
  }
}
