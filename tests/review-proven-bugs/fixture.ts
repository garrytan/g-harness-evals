// Synthetic fixtures for the review-proven-bugs scorer tests: a seeded suite of invented bug and clean PRs, rig
// sessions with chosen catch, false-alarm and gap rates per cell and arm, and the judge's rows. Every repo, file and
// claim here is invented.
import { seededRandom } from '../../runner/stats/paired.ts';
import { ASTRA, OPUS } from '../../scripts/review-proven-bugs/score/llm.ts';
import { score } from '../../scripts/review-proven-bugs/score/score.ts';
import type { AdjudicationRow, Arm, BugUnit, CellConfig, CleanUnit, Finding, JudgeRow, SessionRecord, Suite } from '../../scripts/review-proven-bugs/score/types.ts';

export interface Rate { catch: number; flags: number; non_blocking_flags?: number; gap?: number; usd?: number; near_miss?: number; blocking_share?: number }
export interface Spec {
  repos: number;
  bugsPerRepo: number;
  cleanPerRepo: number;
  cells: Array<{ id: string; model: string; arms: Arm[]; plainPasses?: number; primary?: boolean }>;
  rates: Record<string, Rate>;
  seed: number;
}

export function synth(spec: Spec): { suite: Suite; sessions: SessionRecord[]; judge: JudgeRow[]; cells: CellConfig[] } {
  const units: Array<BugUnit | CleanUnit> = [];
  let draw = 0;
  for (let r = 0; r < spec.repos; r++) {
    const repo = 'example-org/tool-' + r;
    for (let b = 0; b < spec.bugsPerRepo; b++) {
      const file = 'src/mod' + b + '.ts';
      units.push({ id: 'example-org__tool-' + r + '#' + (100 + b), kind: 'bug', repo, language: b % 2 ? 'python' : 'typescript', pr: 100 + b, base: 'b'.repeat(40), head: 'a'.repeat(40), draw: ++draw, pool: 'counted',
        changed: [{ file, ranges: [[5, 30]] }], stratum: b % 2 ? 'insertion' : 'modification', location: [{ file, ranges: [[10, 12]] }], fix: { commit: 'c'.repeat(40), diff: 'fix.diff', test: 'fix-test.txt', failure_output: 'failure.txt' } });
    }
    for (let c = 0; c < spec.cleanPerRepo; c++) units.push({ id: 'example-org__tool-' + r + '#' + (200 + c), kind: 'clean', repo, language: 'python', pr: 200 + c, base: 'b'.repeat(40), head: 'a'.repeat(40), draw: ++draw, pool: 'counted', changed: [{ file: 'lib/c' + c + '.py', ranges: [[1, 100]] }] });
  }
  const suite: Suite = { id: 'synthetic-proven-bugs', units };
  const rng = seededRandom(spec.seed);
  const sessions: SessionRecord[] = [];
  const judge: JudgeRow[] = [];
  for (const cell of spec.cells) for (const arm of cell.arms) for (let pass = 1; pass <= (arm === 'plain' ? cell.plainPasses ?? 1 : 1); pass++) {
    const rate = spec.rates[cell.id + '/' + arm] ?? spec.rates[arm] ?? { catch: 0.3, flags: 0.2 };
    for (const u of units) {
      const s: SessionRecord = { cell: cell.id, arm, pass, unit: u.id, status: 'ok', findings: [], usd: rate.usd ?? 1, wall_seconds: 60 + Math.floor(rng() * 60) };
      if (rng() < (rate.gap ?? 0)) { sessions.push({ ...s, status: 'timeout' }); continue; }
      const add = (f: Omit<Finding, 'id'>, verdict?: JudgeRow['verdict']) => {
        const id = 'f' + (s.findings.length + 1);
        s.findings.push({ id, ...f });
        if (verdict) judge.push({ cell: cell.id, arm, pass, unit: u.id, finding: id, judge: cell.model.startsWith('openai:') ? OPUS : ASTRA, verdict });
      };
      if (u.kind === 'bug') {
        const file = u.location[0]!.file;
        if (rng() < rate.catch) add({ file, lines: [11, 11], blocking: rng() < (rate.blocking_share ?? 1), claim: 'The bound check is off by one, so the last item is dropped.' }, 'match');
        if (rng() < (rate.near_miss ?? 0.2)) add({ file, lines: [14, 15], blocking: true, claim: 'Consider adding more tests here.' }, 'no-match');
        add({ file: 'src/other.ts', lines: [100, 101], blocking: rng() < 0.5, claim: 'Unrelated worry in ' + file + '.' });
      } else {
        const n = Math.floor(rate.flags) + (rng() < rate.flags % 1 ? 1 : 0);
        for (let k = 0; k < n; k++) add({ file: u.changed[0]!.file, lines: [3 + k * 10, 3 + k * 10], blocking: true, claim: 'This could raise on empty input.' });
        add({ file: u.changed[0]!.file, lines: [4, 4], blocking: false, claim: 'Naming nit.' });
        if (rate.non_blocking_flags) {
          const nb = Math.floor(rate.non_blocking_flags) + (rng() < rate.non_blocking_flags % 1 ? 1 : 0);
          for (let k = 0; k < nb; k++) add({ file: u.changed[0]!.file, lines: [30 + k * 10, 30 + k * 10], blocking: false, claim: 'Non-blocking polish suggestion.' });
        }
      }
      sessions.push(s);
    }
  }
  const cells: CellConfig[] = spec.cells.map((c) => ({ id: c.id, harness: 'synthetic', model: c.model, arms: c.arms, primary: c.primary ?? true, exposure: 'pass', judge_check: Object.fromEntries(c.arms.map((a) => [a, 'pass'])) }));
  return { suite, sessions, judge, cells };
}

/** An execution check row for every flag on a clean PR, none reproduced, except the flag keys in reproduce. */
export function adjudicateAll(s: ReturnType<typeof synth>, reproduce: ReadonlySet<string> = new Set()): AdjudicationRow[] {
  return score(s.suite, s.sessions, null, null).clean.flatMap((r) => r.flags.map((f): AdjudicationRow => {
    const hit = reproduce.has(f.key);
    return { cell: r.cell, arm: r.arm, pass: r.pass, unit: r.unit, finding: f.key.slice(f.key.lastIndexOf('/') + 1), adjudicator: { model: ASTRA, outcome: hit ? 'reproduced' : 'not-reproduced' }, confirmer: { model: 'google:gemini-4-neon', outcome: hit ? 'confirmed' : 'not-run' } };
  }));
}
