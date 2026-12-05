import { expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analyze, defaultOptions } from '../../scripts/review-proven-bugs/score/analyze.ts';
import { decide, INTERIM_GUARD_RULE, interimGuardRule, interimLook, interimUnits, renderInterimText, scoreInterim, withInterimStops } from '../../scripts/review-proven-bugs/score/interim.ts';
import { score, ScoreError } from '../../scripts/review-proven-bugs/score/score.ts';
import { synth, type Spec } from './fixture.ts';

const spec: Spec = {
  repos: 50, bugsPerRepo: 3, cleanPerRepo: 1, seed: 5,
  cells: [
    { id: 'H1', model: 'anthropic:claude-opus-5-5', arms: ['plain', 'installed', 'told'] },
    { id: 'H2', model: 'openai:gpt-6.2-sol', arms: ['plain', 'told'] },
    { id: 'H3', model: 'anthropic:claude-opus-5-5', arms: ['plain', 'told'] },
  ],
  rates: {
    'H1/plain': { catch: 0.1, flags: 0.2, near_miss: 0 }, 'H1/installed': { catch: 0.1, flags: 0.2 }, 'H1/told': { catch: 0.9, flags: 0.05, near_miss: 0 },
    'H2/plain': { catch: 0.3, flags: 0.2 }, 'H2/told': { catch: 0.3, flags: 0.2 }, 'H3/plain': { catch: 0.5, flags: 0.2, near_miss: 0 }, 'H3/told': { catch: 0.02, flags: 0.2, near_miss: 0 },
  },
};
const o = { seed: 3, draws: 2000, mc_seed: 3, mc_draws: 2000 };

test('the look reads the first 75 bug PRs and 25 clean PRs in draw order', () => {
  const s = synth(spec);
  const only = interimUnits(s.suite);
  expect(only.size).toBe(100);
  const bugs = s.suite.units.filter((u) => u.kind === 'bug').sort((a, b) => a.draw - b.draw);
  expect(only.has(bugs[74]!.id)).toBe(true);
  expect(only.has(bugs[75]!.id)).toBe(false);
  expect(() => interimUnits(synth({ ...spec, repos: 20 }).suite)).toThrow('fewer than the 75');
});

test('units an amendment excluded keep their draw positions: the look drops them and reads no later units', () => {
  const s = synth(spec);
  const byDraw = (k: 'bug' | 'clean') => s.suite.units.filter((u) => u.kind === k).sort((a, b) => a.draw - b.draw);
  const gone = [byDraw('bug')[0]!, byDraw('bug')[40]!, byDraw('clean')[3]!];
  const ids = new Set(gone.map((u) => u.id));
  const suite = { ...s.suite, units: s.suite.units.filter((u) => !ids.has(u.id)), excluded: gone.map((u) => ({ id: u.id, kind: u.kind, draw: u.draw, reason: 'ships agent config' })) };
  const only = interimUnits(suite);
  expect(only.size).toBe(97);
  for (const u of gone) expect(only.has(u.id)).toBe(false);
  expect(only.has(byDraw('bug')[74]!.id)).toBe(true);
  expect(only.has(byDraw('bug')[75]!.id)).toBe(false);
  expect(only.has(byDraw('clean')[25]!.id)).toBe(false);
  const judge = s.judge.filter((r) => only.has(r.unit));
  const look = interimLook(suite, scoreInterim(suite, s.sessions.filter((x) => !ids.has(x.unit)), judge), s.cells, o);
  expect(look.units).toEqual({ bugs: 73, clean: 24 });
  expect(look.excluded).toEqual({ bugs: 2, clean: 1 });
  expect(look.guard_rule).toBe(interimGuardRule(24, 1));
  expect(look.guard_rule).toContain('24 clean PRs (25 less 1 excluded)');
  expect(look.guard_rule).not.toContain('on the 25 clean PRs');
  // Reclassification changing cleanUnits away from 25 - excluded must never print a contradictory "25 less N" sum.
  expect(interimGuardRule(22, 1)).toContain('22 clean PRs (1 of 25 excluded)');
  expect(interimGuardRule(22, 1)).not.toContain('25 less 1');
  const excludedText = renderInterimText(look);
  expect(excludedText).toContain('2 bug and 1 clean draw positions excluded by amendment');
  expect(excludedText).toContain('24 clean PRs (25 less 1 excluded)');
  const unamended = interimLook(s.suite, scoreInterim(s.suite, s.sessions, s.judge.filter((r) => interimUnits(s.suite).has(r.unit))), s.cells, o);
  expect(unamended.excluded).toEqual({ bugs: 0, clean: 0 });
  expect(unamended.guard_rule).toBe(INTERIM_GUARD_RULE);
});

test('the look gives the final scorer numbers on the same units, judged any-severity primary and before execution checks', () => {
  const s = synth(spec);
  const only = interimUnits(s.suite);
  // Judge rulings covering only the first 100 units suffice even when sessions contain all 200 units
  const first100Judge = s.judge.filter((r) => only.has(r.unit));
  const look = interimLook(s.suite, scoreInterim(s.suite, s.sessions, first100Judge), s.cells, o);
  const subset = { ...s.suite, units: s.suite.units.filter((u) => only.has(u.id)) };
  const sessions = s.sessions.filter((x) => only.has(x.unit));
  const direct = analyze(subset, score(subset, sessions, first100Judge, null), s.cells, { ...defaultOptions(3), ...o, measure: 'judged', guard: 'deterministic', min_clean: 0 });
  expect(JSON.stringify(look.analysis.cells)).toBe(JSON.stringify(direct.cells));
  expect(look.analysis.options.measure).toBe('judged');
  expect(look.analysis.cells[0]!.told!.location_only).not.toBeNull();
  expect(look.units).toEqual({ bugs: 75, clean: 25 });
});

test('interim look refuses to compute when judge rulings for the first 100 units are missing', () => {
  const s = synth(spec);
  // Unjudged table (scored with judge=null) is refused by interimLook
  expect(() => interimLook(s.suite, score(s.suite, s.sessions, null, null), s.cells, o)).toThrow(ScoreError);
  expect(() => interimLook(s.suite, score(s.suite, s.sessions, null, null), s.cells, o)).toThrow('requires judge rulings');
  // scoreInterim refuses null judge and refuses a missing judge row on a located finding in the first 100 units
  expect(() => scoreInterim(s.suite, s.sessions, null)).toThrow('requires judge rulings');
  const only = interimUnits(s.suite);
  const first100Judge = s.judge.filter((r) => only.has(r.unit));
  expect(() => scoreInterim(s.suite, s.sessions, first100Judge.slice(1))).toThrow('has no judge row');

  // CLI also requires --judge and refuses missing rulings, while accepting judge rows for only the first 100 units
  const dir = mkdtempSync(join(tmpdir(), 'rpb-interim-'));
  const suitePath = join(dir, 'suite.json');
  const sessionsPath = join(dir, 'sessions.jsonl');
  const judgeFullPath = join(dir, 'judge-100.jsonl');
  const judgeShortPath = join(dir, 'judge-short.jsonl');
  const cellsPath = join(dir, 'cells.json');
  writeFileSync(suitePath, JSON.stringify(s.suite));
  writeFileSync(sessionsPath, s.sessions.map((x) => JSON.stringify(x)).join('\n') + '\n');
  writeFileSync(judgeFullPath, first100Judge.map((x) => JSON.stringify(x)).join('\n') + '\n');
  writeFileSync(judgeShortPath, first100Judge.slice(1).map((x) => JSON.stringify(x)).join('\n') + '\n');
  writeFileSync(cellsPath, JSON.stringify(s.cells));
  const script = join(import.meta.dir, '../../scripts/review-proven-bugs/score/interim.ts');
  const runCli = (extra: string[]) => Bun.spawnSync({
    cmd: [process.execPath, script, '--suite', suitePath, '--sessions', sessionsPath, '--cells', cellsPath, '--seed', '3', '--draws', '1000', '--mc-draws', '1000', ...extra],
    env: { PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin' },
    stdout: 'pipe',
    stderr: 'pipe',
  });

  const noJudge = runCli([]);
  expect(noJudge.exitCode).toBe(2);
  expect(noJudge.stderr.toString()).toContain('needs --judge');

  const missingRow = runCli(['--judge', judgeShortPath]);
  expect(missingRow.exitCode).toBe(2);
  expect(missingRow.stderr.toString()).toContain('has no judge row');

  const ok = runCli(['--judge', judgeFullPath, '--json']);
  expect(ok.exitCode).toBe(0);
  const parsed = JSON.parse(ok.stdout.toString());
  expect(parsed.analysis.options.measure).toBe('judged');
  expect(parsed.units).toEqual({ bugs: 75, clean: 25 });
});

test('stop bounds: efficacy needs Holm p below 0.003 on the judged single primary (any-severity) and both guardrails within bounds; harm needs the primary range below 0', () => {
  const s = synth(spec);
  const look = interimLook(s.suite, scoreInterim(s.suite, s.sessions, s.judge), s.cells, o);
  expect(Object.fromEntries(look.decisions.map((d) => [d.cell, d.decision]))).toEqual({ H1: 'stop-efficacy', H2: 'continue', H3: 'stop-harm' });
  expect(look.analysis.cells[0]!.told!.blocking.p_holm).toBeNull();
  expect(look.analysis.cells[0]!.told!.any.p_holm).not.toBeNull();

  // Near-misses (located findings judged no-match) lift location-only catch sharply but must NOT trigger stop-efficacy
  const nearMissOnly = synth({
    ...spec,
    rates: {
      ...spec.rates,
      'H1/plain': { catch: 0.1, flags: 0.2, near_miss: 0 },
      'H1/told': { catch: 0.1, flags: 0.05, near_miss: 0.9 },
    },
  });
  const lookNm = interimLook(nearMissOnly.suite, scoreInterim(nearMissOnly.suite, nearMissOnly.sessions, nearMissOnly.judge), nearMissOnly.cells, o);
  expect(lookNm.analysis.cells[0]!.told!.location_only!.any.delta).toBeGreaterThan(0.5);
  expect(lookNm.analysis.cells[0]!.told!.any.delta).toBeLessThan(0.2);
  expect(lookNm.decisions.find((d) => d.cell === 'H1')!.decision).toBe('continue');

  // Blocking guard breach holds back efficacy stop
  const noisyBlk = synth({ ...spec, rates: { ...spec.rates, 'H1/told': { catch: 0.9, flags: 1.8, near_miss: 0 } } });
  const look2 = interimLook(noisyBlk.suite, scoreInterim(noisyBlk.suite, noisyBlk.sessions, noisyBlk.judge), noisyBlk.cells, o);
  expect(look2.decisions.find((d) => d.cell === 'H1')!.decision).toBe('continue');

  // Any-severity guardrail breach holds back efficacy stop even with 0 blocking flags
  const noisyAny = synth({
    ...spec,
    rates: {
      ...spec.rates,
      'H1/plain': { catch: 0.1, flags: 0, blocking_share: 0, near_miss: 0 },
      'H1/told': { catch: 0.9, flags: 0, non_blocking_flags: 4, blocking_share: 0, near_miss: 0 },
    },
  });
  const look3 = interimLook(noisyAny.suite, scoreInterim(noisyAny.suite, noisyAny.sessions, noisyAny.judge), noisyAny.cells, o);
  expect(look3.decisions.find((d) => d.cell === 'H1')!.decision).toBe('continue');

  // Opus-style cell with 0 blocking catches still stops for efficacy when judged any-severity passes and both guardrails hold
  const opusLike = synth({
    ...spec,
    rates: {
      ...spec.rates,
      'H1/plain': { catch: 0.1, flags: 0, blocking_share: 0, near_miss: 0 },
      'H1/told': { catch: 0.9, flags: 0, non_blocking_flags: 1, blocking_share: 0, near_miss: 0 },
      // Blocking drops sharply on H2 while judged any-severity stays flat: must NOT trigger stop-harm
      'H2/plain': { catch: 0.5, flags: 0.2, blocking_share: 1, near_miss: 0 },
      'H2/told': { catch: 0.5, flags: 0.2, blocking_share: 0, near_miss: 0 },
    },
  });
  const look4 = interimLook(opusLike.suite, scoreInterim(opusLike.suite, opusLike.sessions, opusLike.judge), opusLike.cells, o);
  expect(look4.decisions.find((d) => d.cell === 'H1')!.decision).toBe('stop-efficacy');
  expect(look4.decisions.find((d) => d.cell === 'H2')!.decision).toBe('continue');
});

test('frozen interim guard rule: 25 clean PRs with no floor, every blocking flag counts as a false alarm (no adjudication), explicitly labelled', () => {
  const s = synth(spec);
  const only = interimUnits(s.suite);
  const first100Sessions = s.sessions.filter((x) => only.has(x.unit));
  const first100Judge = s.judge.filter((r) => only.has(r.unit));
  // Even if a pre-adjudicated table with a reclassification AND remaining unadjudicated flags is passed to interimLook,
  // interimLook ignores adjudication completely: all 25 clean PRs stay in, no 40-clean floor, every blocking flag counts.
  const baseTable = score(s.suite, first100Sessions, first100Judge, null);
  const firstFlag = baseTable.clean.find((r) => r.flags.length)!;
  const reclassRow = {
    cell: firstFlag.cell, arm: firstFlag.arm, pass: firstFlag.pass, unit: firstFlag.unit,
    finding: firstFlag.flags[0]!.key.slice(firstFlag.flags[0]!.key.lastIndexOf('/') + 1),
    adjudicator: { model: 'openai:gpt-6.2-astra', outcome: 'reproduced' as const },
    confirmer: { model: 'google:gemini-4-neon', outcome: 'confirmed' as const, ran_failing_command: true },
  };
  const preAdjTable = score(s.suite, first100Sessions, first100Judge, [reclassRow]);
  expect(preAdjTable.reclassified).toEqual([firstFlag.unit]);
  expect(preAdjTable.unadjudicated.length).toBeGreaterThan(0);

  const look = interimLook(s.suite, preAdjTable, s.cells, o);
  expect(look.units).toEqual({ bugs: 75, clean: 25 });
  expect(look.analysis.scope.reclassified).toEqual([]);
  expect(look.guard_rule).toBe(INTERIM_GUARD_RULE);
  const h1 = look.analysis.cells[0]!.told!;
  expect(h1.guard.clean_prs).toBe(25);
  expect(h1.guard.holds).toBe(true);
  expect(h1.any_guard.clean_prs).toBe(25);
  expect(h1.any_guard.holds).toBe(true);
  expect(look.decisions.find((d) => d.cell === 'H1')!.decision).toBe('stop-efficacy');

  const text = renderInterimText(look);
  expect(text).toContain(INTERIM_GUARD_RULE);
  expect(text).toContain('no adjudication, 25 clean PRs, no floor');
  expect(text).toContain('guard 1 blocking upper');
  expect(text).toContain('guard 2 any-severity upper');

  // withInterimStops stamps stopped cells and leaves continuing cells unset
  const updated = withInterimStops(s.cells, look);
  expect(updated.find((c) => c.id === 'H1')!.stopped_at_interim).toBe('stop-efficacy');
  expect(updated.find((c) => c.id === 'H2')!.stopped_at_interim).toBeUndefined();
  expect(updated.find((c) => c.id === 'H3')!.stopped_at_interim).toBe('stop-harm');

  // Unrounded Holm boundary: 3 * (10 / 10001) = 0.0029997... < 0.003 triggers stop-efficacy
  const ep = { bugs: 75, clusters: 50, rate: { variant: 0.6, reference: 0.2 }, delta: 0.4, ci95: [0.25, 0.55] as [number, number], p: 10 / 10001, p_reason: null, p_holm: (3 * 10) / 10001 };
  const g1 = { clean_prs: 25, per_pr: { variant: 0.1, reference: 0.1 }, delta: 0, ci95: [-0.1, 0.3] as [number, number], limit: 0.3, holds: true, reasons: [] };
  const g2 = { clean_prs: 25, per_pr: { variant: 1.5, reference: 1.0 }, delta: 0.5, ci95: [0.0, 2.0] as [number, number], limit: 2.0, holds: true, reasons: [] };
  expect(decide(ep, g2, g1).decision).toBe('stop-efficacy');
});
