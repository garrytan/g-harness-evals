#!/usr/bin/env bun
// The one interim look for review-proven-bugs (R113; plan section "Interim look" and internal-task's rpb-blk H1 ruling). At
// 100 of 200 units (the first 75 bug PRs and the first 25 clean PRs in draw order) it uses the same single primary as
// the final analysis: any-severity judged catch (with the matching judge run on those first 100 units before the look;
// missing judge rulings refuse to compute), alongside the deterministic clean-PR guardrails (flags as counted, before
// execution checks). It runs analyze.ts on that subset with the judged measure, so its numbers are the final scorer's
// numbers on the same units.
//
// Per primary harness, on told minus plain:
// - stop for harm when the single primary's (any-severity judged catch) range lies wholly below 0;
// - stop for efficacy when the single primary's judged difference is above 0 with Holm-adjusted p below 0.003
//   (Holm over the primary harnesses, as in the final test) and both deterministic guardrails hold (any-severity
//   distinct-places upper bound at or under any_guard_limit, blocking guard upper bound at or under guard_limit);
// - otherwise continue. A stopped harness keeps its place in the Holm family, and the final test uses p below 0.049.
// The guardrails are read here on the 25 clean PRs in the look; the final verdict's 40-clean-PR minimum and execution
// checks apply at the end.
//
//   bun scripts/review-proven-bugs/score/interim.ts --suite <suite.json> --sessions <sessions.jsonl> [--sessions ...]
//     --judge <rows.jsonl> [--judge ...] --cells <cells.json> --seed <n> [--draws 10000] [--mc-seed <n>]
//     [--mc-draws 10000] [--guard-limit <n>] [--any-guard-limit <n>] [--break-zones on|off]
//     [--write-cells <cells.json>] [--json] [--out <file>]
import { readFileSync, writeFileSync } from 'node:fs';
import { analyze, ANY_GUARD_LIMIT, defaultOptions, DEFAULT_DRAWS, fmtP, GUARD_LIMIT, INTERIM_BUGS, INTERIM_CLEAN, interimExcluded, interimUnits, intFlag, numFlag, parseArgs, type Analysis, type Endpoint, type Guard, type Options } from './analyze.ts';
import { breakZonesFlag, DEFAULT_SCORE, fail, loadSuite, readJsonl, score, ScoreError, type ScoreOptions, type Table } from './score.ts';
import type { CellConfig, JudgeRow, SessionRecord, Suite } from './types.ts';

export { INTERIM_BUGS, INTERIM_CLEAN, interimExcluded, interimUnits };
export const EFFICACY_P = 0.003;
export function interimGuardRule(cleanUnits: number, excludedClean = 0): string {
  const scope = excludedClean > 0
    ? cleanUnits === INTERIM_CLEAN - excludedClean
      ? cleanUnits + ' clean PRs (' + INTERIM_CLEAN + ' less ' + excludedClean + ' excluded)'
      : cleanUnits + ' clean PRs (' + excludedClean + ' of ' + INTERIM_CLEAN + ' excluded)'
    : cleanUnits + ' clean PRs';
  return 'At the interim, both guards are read on the ' + scope + ' with no floor, and every blocking flag on a clean PR counts as a false alarm (no adjudication).';
}
export const INTERIM_GUARD_RULE = interimGuardRule(INTERIM_CLEAN);

/** Scores only the first 100 interim units with required judge rulings; refuses if judge rulings are missing on those units. No adjudication is applied. */
export function scoreInterim(
  suite: Suite,
  sessions: SessionRecord[],
  judge: JudgeRow[] | null,
  o: Readonly<ScoreOptions> = DEFAULT_SCORE,
): Table {
  if (!judge) return fail('interim look requires judge rulings for the first 100 units (pass --judge)');
  const only = interimUnits(suite);
  return score(
    suite,
    sessions.filter((s) => only.has(s.unit)),
    judge.filter((r) => only.has(r.unit)),
    null,
    o,
  );
}

export type Decision = 'continue' | 'stop-efficacy' | 'stop-harm';

const signed = (x: number) => (x > 0 ? '+' : '') + x.toFixed(2);

export function decide(any: Endpoint, anyGuard: Guard, blockingGuard: Guard): { decision: Decision; rule: string } {
  if (any.ci95 && any.ci95[1] < 0) return { decision: 'stop-harm', rule: 'the any-severity judged catch range lies wholly below 0' };
  const strong = any.delta > 0 && any.p_holm !== null && any.p_holm < EFFICACY_P;
  if (strong && blockingGuard.holds === true && anyGuard.holds === true) {
    return {
      decision: 'stop-efficacy',
      rule: 'any-severity judged catch rose with Holm-adjusted p below ' + EFFICACY_P
        + ', guard 1 blocking false alarms (no adjudication, no floor) upper bound (' + signed(blockingGuard.ci95![1]) + ') is at or under +' + blockingGuard.limit
        + ', and guard 2 any-severity distinct places upper bound (' + signed(anyGuard.ci95![1]) + ') is at or under +' + anyGuard.limit,
    };
  }
  return { decision: 'continue', rule: 'neither stop bound was crossed' };
}

export interface InterimLook {
  record: 'review-proven-bugs-interim';
  units: { bugs: number; clean: number };
  /** Draw positions in the look that an amendment excluded from every arm; units plus excluded make 75 and 25. */
  excluded?: { bugs: number; clean: number };
  guard_rule: string;
  analysis: Analysis;
  decisions: Array<{ cell: string; decision: Decision; rule: string }>;
}

/** The look on a judged table (score.ts or scoreInterim with judge rows for the first 100 units). Always ignores adjudication and reads both guards on the 25 clean PRs with no floor. */
export function interimLook(
  suite: Suite,
  t: Table,
  cells: CellConfig[],
  o: Pick<Options, 'seed' | 'draws' | 'mc_seed' | 'mc_draws'> & Partial<Pick<Options, 'guard_limit' | 'any_guard_limit'>>,
): InterimLook {
  const only = interimUnits(suite);
  const unjudged = t.bugs.find((r) => only.has(r.unit) && r.caught === null);
  if (unjudged) fail('interim look requires judge rulings for the first 100 units; ' + unjudged.session + ' has no judge result');
  const analysis = analyze(suite, t, cells, { ...defaultOptions(o.seed), ...o, measure: 'judged', guard: 'deterministic', min_clean: 0 }, only);
  const decisions = analysis.cells.filter((c) => c.primary && c.told).map((c) => ({ cell: c.cell, ...decide(c.told!.any, c.told!.any_guard, c.told!.guard) }));
  const excluded = interimExcluded(suite);
  return { record: 'review-proven-bugs-interim', units: { bugs: analysis.scope.bug_units, clean: analysis.scope.clean_units }, excluded, guard_rule: interimGuardRule(analysis.scope.clean_units, excluded.clean), analysis, decisions };
}

/** Records interim stop decisions onto cells.json so the final analysis evaluates stopped cells on their interim units only. */
export function withInterimStops(cells: CellConfig[], look: InterimLook): CellConfig[] {
  const stops = new Map(look.decisions.filter((d) => d.decision !== 'continue').map((d) => [d.cell, d.decision as 'stop-efficacy' | 'stop-harm']));
  return cells.map((c) => {
    const stop = stops.get(c.id);
    if (stop) return { ...c, stopped_at_interim: stop };
    const { stopped_at_interim: _drop, ...rest } = c;
    return rest;
  });
}

export function renderInterimText(look: InterimLook): string {
  const pts = (x: number) => (x > 0 ? '+' : '') + (x * 100).toFixed(1);
  const lines = look.analysis.cells.filter((c) => c.told).map((c) => {
    const t = c.told!, d = look.decisions.find((x) => x.cell === c.cell);
    return c.cell + ': any-severity judged ' + pts(t.any.delta) + ' (Holm p ' + (t.any.p_holm === null ? 'n/a' : fmtP(t.any.p_holm)) + '), blocking ' + pts(t.blocking.delta) + ' (secondary), guard 1 blocking upper (no adjudication, ' + t.guard.clean_prs + ' clean PRs, no floor) ' + (t.guard.ci95 ? signed(t.guard.ci95[1]) : 'n/a') + ', guard 2 any-severity upper (' + t.any_guard.clean_prs + ' clean PRs, no floor) ' + (t.any_guard.ci95 ? signed(t.any_guard.ci95[1]) : 'n/a') + ': ' + (d ? d.decision + ' (' + d.rule + ')' : 'descriptive');
  });
  return 'Interim look on ' + look.units.bugs + ' bug PRs and ' + look.units.clean + ' clean PRs' + (look.excluded && look.excluded.bugs + look.excluded.clean ? ' (' + look.excluded.bugs + ' bug and ' + look.excluded.clean + ' clean draw positions excluded by amendment)' : '') + '.\nGuards: ' + look.guard_rule + '\n' + lines.join('\n') + '\n';
}

function main(argv: string[]): void {
  const flags = parseArgs(
    argv,
    new Set(['--sessions', '--judge']),
    new Set(['--suite', '--sessions', '--judge', '--cells', '--seed', '--draws', '--mc-seed', '--mc-draws', '--guard-limit', '--any-guard-limit', '--break-zones', '--write-cells', '--json', '--out']),
    new Set(['--json']),
  );
  const need = (n: string) => flags.get(n)?.[0] ?? fail('needs ' + n);
  const suite = loadSuite(need('--suite'));
  const sessions = (flags.get('--sessions') ?? fail('needs --sessions')).flatMap((p) => readJsonl<SessionRecord>(p));
  const judge = (flags.get('--judge') ?? fail('needs --judge')).flatMap((p) => readJsonl<JudgeRow>(p));
  const cells = JSON.parse(readFileSync(need('--cells'), 'utf8')) as CellConfig[];
  const table = scoreInterim(suite, sessions, judge, { breakZones: breakZonesFlag(flags.get('--break-zones')?.[0]) });
  const seed = intFlag(flags, '--seed');
  const look = interimLook(suite, table, cells, {
    seed,
    draws: intFlag(flags, '--draws', DEFAULT_DRAWS),
    mc_seed: intFlag(flags, '--mc-seed', seed),
    mc_draws: intFlag(flags, '--mc-draws', DEFAULT_DRAWS),
    guard_limit: numFlag(flags, '--guard-limit', GUARD_LIMIT),
    any_guard_limit: numFlag(flags, '--any-guard-limit', ANY_GUARD_LIMIT),
  });
  const json = JSON.stringify(look, null, 2) + '\n';
  if (flags.has('--out')) writeFileSync(flags.get('--out')![0]!, json);
  if (flags.has('--write-cells')) writeFileSync(flags.get('--write-cells')![0]!, JSON.stringify(withInterimStops(cells, look), null, 2) + '\n');
  process.stdout.write(flags.has('--json') ? json : renderInterimText(look));
}

if (import.meta.main) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    if (!(e instanceof ScoreError)) throw e;
    process.stderr.write('interim: ' + e.message + '\n');
    process.exit(2);
  }
}
