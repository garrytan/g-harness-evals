import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { familyWeightedMajority } from '../../scripts/review-proven-bugs/score/family-majority.ts';
import { agreement, cantTellDrop, drawSample, judgePlan, majority, panelFor, scoreCheck, weightedAgreement, withJudgeCheck } from '../../scripts/review-proven-bugs/score/judge-check.ts';
import { ASTRA, CARBON, crossFamilyFor, family, GROK, judgeFor, NEON, OPUS } from '../../scripts/review-proven-bugs/score/llm.ts';
import { judgeItems } from '../../scripts/review-proven-bugs/score/score.ts';
import type { CellConfig, JudgeRow, MatchVerdict } from '../../scripts/review-proven-bugs/score/types.ts';
import { synth, type Spec } from './fixture.ts';

const spec: Spec = { repos: 30, bugsPerRepo: 2, cleanPerRepo: 0, seed: 9,
  cells: [{ id: 'H1', model: 'anthropic:claude-opus-5-5', arms: ['plain', 'installed', 'told'] }, { id: 'H2', model: 'openai:gpt-6.2-sol', arms: ['plain', 'told'] }],
  rates: { plain: { catch: 0.3, flags: 0, near_miss: 0.5 }, installed: { catch: 0.3, flags: 0, near_miss: 0.5 }, told: { catch: 0.6, flags: 0, near_miss: 0.5 } } };
const models = new Map(spec.cells.map((c) => [c.id, c.model]));
const judgeOf = (cell: string) => crossFamilyFor(models.get(cell)!);

test('the panel seats Grok 4.7 as a 4th independent provider family whenever excluding the judge leaves fewer than 3 families', () => {
  expect(panelFor(ASTRA)).toEqual([NEON, CARBON, OPUS, GROK]);
  expect(panelFor(OPUS)).toEqual([NEON, CARBON, ASTRA, GROK]);
  expect(panelFor('openai:gpt-6.2-sol')).toEqual([NEON, CARBON, OPUS, GROK]);
  expect(panelFor(NEON)).toEqual([ASTRA, OPUS, GROK]);
  expect(panelFor('particle:particle-1')).toEqual([NEON, CARBON, ASTRA, OPUS]);
  for (const j of [ASTRA, OPUS, NEON, 'particle:particle-1']) expect(new Set(panelFor(j).map(family)).size).toBeGreaterThanOrEqual(3);
});

const pilotCells: CellConfig[] = [['H1', OPUS, ['plain', 'installed', 'told']], ['H2', 'openai:gpt-6.2-sol', ['plain', 'installed', 'told']], ['H3', OPUS, ['plain', 'installed', 'told']], ['H4', 'particle:particle-1', ['plain', 'told']]]
  .map(([id, model, arms]) => ({ id: id as string, harness: 'synthetic', model: model as string, arms: arms as CellConfig['arms'], primary: true, exposure: null, judge_check: {} }));

test('the pilot plan: Astra judges the Opus and particle-1 arms, Opus the Sol arms, 30 per arm and 100 per judge at least', () => {
  const plan = judgePlan(pilotCells, crossFamilyFor);
  expect(plan).toEqual([
    { judge: OPUS, panel: [NEON, CARBON, ASTRA, GROK], arms: ['H2/installed', 'H2/plain', 'H2/told'], per_arm_min: 34, per_arm_target: 38, min_outputs: 100 },
    { judge: ASTRA, panel: [NEON, CARBON, OPUS, GROK], arms: ['H1/installed', 'H1/plain', 'H1/told', 'H3/installed', 'H3/plain', 'H3/told', 'H4/plain', 'H4/told'], per_arm_min: 30, per_arm_target: 33, min_outputs: 240 },
  ]);
  expect(judgePlan(pilotCells.slice(0, 2), crossFamilyFor).find((p) => p.judge === ASTRA)).toMatchObject({ per_arm_min: 34, per_arm_target: 38, min_outputs: 100 });
  expect(() => judgePlan(pilotCells, () => ASTRA)).toThrow('a model of its own family');
});

test('counted plan: Gemini 4 Neon judges every cell, with Astra, Opus and Grok 4.7 as its panel', () => {
  const counted = JSON.parse(readFileSync(join(import.meta.dir, '../../scripts/review-proven-bugs/score/cells.json'), 'utf8')) as CellConfig[];
  const plan = judgePlan(counted);
  expect(plan.map((p) => p.judge)).toEqual([NEON]);
  expect(plan[0]!.panel).toEqual([ASTRA, OPUS, GROK]);
  expect(plan[0]!.arms).toEqual(counted.flatMap((c) => c.arms.map((a) => c.id + '/' + a)).sort());
  expect(counted.every((c) => judgeFor(c.model) === NEON)).toBe(true);
});

test('a planned arm with no located findings is noted at sampling and fails at scoring', () => {
  const s = synth(spec);
  const plan = judgePlan([...s.cells, { ...s.cells[1]!, id: 'H9', arms: ['plain'] }], crossFamilyFor);
  const located = judgeItems(s.suite, s.sessions);
  const samples = drawSample(located, s.judge, judgeOf, 4, { min: 100, perArm: 30, plan });
  const opus = samples.find((x) => x.judge === OPUS)!;
  expect(opus.arms).toEqual(['H2/plain', 'H2/told', 'H9/plain']);
  expect(opus.notes).toContain('H9/plain: no located findings to sample');
  expect(() => drawSample(located, s.judge, judgeOf, 4, { min: 100, perArm: 30, plan: plan.map((p) => ({ ...p, arms: p.arms.filter((a) => a !== 'H1/told') })) })).toThrow('which the plan does not give to');
  const labels = samples.flatMap((sm) => sm.items.flatMap((it) => sm.panel.map((m) => ({ ...s.judge.find((r) => r.cell + '/' + r.arm + '/' + r.pass + '/' + r.unit + '/' + r.finding === it.key)!, judge: m }))));
  const h9 = scoreCheck(samples, s.judge, labels).find((c) => c.judge === OPUS)!.arms.find((a) => a.cell === 'H9')!;
  expect(h9).toMatchObject({ n: 0, labelled: 0, pass: false, reason: '0 labelled outputs, fewer than 30' });
});

test('minimums count labelled outputs: labels from fewer than two families leave an output unlabelled', () => {
  const s = synth(spec);
  const samples = drawSample(judgeItems(s.suite, s.sessions), s.judge, judgeOf, 4);
  const rowOf = (key: string) => s.judge.find((r) => r.cell + '/' + r.arm + '/' + r.pass + '/' + r.unit + '/' + r.finding === key)!;
  const astra = samples.find((x) => x.judge === ASTRA)!;
  const told = astra.items.filter((x) => x.cell === 'H1' && x.arm === 'told');
  const short = new Set(told.slice(0, told.length - 29).map((x) => x.key));
  // Dropping one non-Google voter (Opus) still leaves 2 families (Google + xAI), so every item stays labelled.
  const oneMissing: JudgeRow[] = samples.flatMap((sm) => sm.items.flatMap((it) => sm.panel.filter((m) => !(short.has(it.key) && m === OPUS)).map((m) => ({ ...rowOf(it.key), judge: m }))));
  expect(scoreCheck(samples, s.judge, oneMissing).find((c) => c.judge === ASTRA)!.arms.find((a) => a.cell === 'H1' && a.arm === 'told')!.labelled).toBe(told.length);
  // Dropping both non-Google voters leaves only Google (1 family < 2-family minimum), unlabelling those outputs.
  const labels: JudgeRow[] = samples.flatMap((sm) => sm.items.flatMap((it) => sm.panel.filter((m) => !(short.has(it.key) && family(m) !== 'google')).map((m) => ({ ...rowOf(it.key), judge: m }))));
  const check = scoreCheck(samples, s.judge, labels).find((c) => c.judge === ASTRA)!;
  const arm = check.arms.find((a) => a.cell === 'H1' && a.arm === 'told')!;
  expect(arm.labelled).toBe(29);
  expect(arm.short).toBe(true);
  expect(arm.pass).toBe(false);
  expect(arm.reason).toBe('29 labelled outputs, fewer than 30');
  expect(check.missing_labels).toBe(short.size * 2);
  expect(check.items - check.labelled).toBe(short.size);
  expect(check.arms.filter((a) => a.pass).length).toBe(2);
});

test('sampling: per judge, a per-arm target, both strata sampled uniformly, at least 100 outputs where they exist', () => {
  const s = synth(spec);
  const located = judgeItems(s.suite, s.sessions);
  const samples = drawSample(located, s.judge, judgeOf, 4);
  expect(samples.map((x) => x.judge)).toEqual([OPUS, ASTRA]);
  const opus = samples[0]!, astra = samples[1]!;
  expect(astra.per_arm_target).toBe(38);
  expect(opus.per_arm_target).toBe(55);
  for (const sm of samples) {
    expect(sm.items.length).toBeGreaterThanOrEqual(100);
    for (const arm of new Set(sm.items.map((x) => x.cell + '/' + x.arm))) {
      const mine = sm.items.filter((x) => x.cell + '/' + x.arm === arm);
      expect(mine.some((x) => x.stratum === 'match') && mine.some((x) => x.stratum === 'no-match')).toBe(true);
      const weightSum = mine.reduce((acc, x) => acc + 1 / x.sample_prob!, 0);
      const armPool = located.filter((l) => l.cell + '/' + l.arm === arm).length;
      expect(weightSum).toBeCloseTo(armPool, 9);
    }
  }
  expect(JSON.stringify(drawSample(located, s.judge, judgeOf, 4))).toBe(JSON.stringify(samples));
});

test('uniform within-stratum sampling keeps IPW kappa unbiased when disagreement depends on anchor gap', () => {
  // Population of 300 located findings in H1/told:
  // - 100 match rulings (gap 0): 100% judge-panel agreement
  // - 200 no-match rulings: 40 at gap 0 where judge disagrees with panel 80% of the time (32 panel=match),
  //   and 160 at gap 3 where judge agrees with panel 100% of the time (0 panel=match).
  const located: ReturnType<typeof judgeItems> = [];
  const judgeRows: JudgeRow[] = [];
  const panelByKey = new Map<string, MatchVerdict>();
  const judgeByKey = new Map<string, MatchVerdict>();
  for (let i = 0; i < 300; i++) {
    const isMatch = i < 100;
    const isHardNearMiss = !isMatch && i < 140;
    const gap = isMatch || isHardNearMiss ? 0 : 3;
    const jv: MatchVerdict = isMatch ? 'match' : 'no-match';
    const pv: MatchVerdict = isMatch ? 'match' : isHardNearMiss && (i - 100) < 32 ? 'match' : 'no-match';
    const unit = 'example-org__r#' + i;
    const key = 'H1/told/1/' + unit + '/f1';
    located.push({ key, cell: 'H1', arm: 'told', pass: 1, unit, finding: { id: 'f1', file: 'a.py', lines: [10 + gap, 10 + gap], blocking: true, claim: 'c' }, gap });
    judgeRows.push({ cell: 'H1', arm: 'told', pass: 1, unit, finding: 'f1', judge: ASTRA, verdict: jv });
    judgeByKey.set(key, jv);
    panelByKey.set(key, pv);
  }
  const popAgree = agreement(located.map((l) => judgeByKey.get(l.key)!), located.map((l) => panelByKey.get(l.key)!));
  // True population agreement = 268/300 = 0.8933, true population kappa = 0.7796
  expect(popAgree.raw_agreement!).toBeCloseTo(268 / 300, 4);

  const runs = 200;
  let gap0NoMatchShare = 0, ipwAgreeSum = 0, ipwKappaSum = 0;
  for (let seed = 1; seed <= runs; seed++) {
    const [sm] = drawSample(located, judgeRows, () => ASTRA, seed, { min: 30, perArm: 30 });
    const nm = sm!.items.filter((x) => x.stratum === 'no-match');
    gap0NoMatchShare += nm.filter((x) => x.gap === 0).length / nm.length;
    expect(sm!.items.reduce((acc, x) => acc + 1 / x.sample_prob!, 0)).toBeCloseTo(300, 9);
    const w = weightedAgreement(
      sm!.items.map((x) => judgeByKey.get(x.key)!),
      sm!.items.map((x) => panelByKey.get(x.key)!),
      sm!.items.map((x) => 1 / x.sample_prob!),
    );
    ipwAgreeSum += w.raw_agreement!;
    ipwKappaSum += w.kappa!;
  }
  // Expected gap=0 share among no-matches is 40/200 = 0.20 (old near-miss-first sampler gave 1.00!)
  expect(gap0NoMatchShare / runs).toBeGreaterThan(0.15);
  expect(gap0NoMatchShare / runs).toBeLessThan(0.25);
  // IPW raw agreement and IPW kappa recover the true population values (old sampler biased IPW kappa down by >0.35!)
  expect(Math.abs(ipwAgreeSum / runs - popAgree.raw_agreement!)).toBeLessThan(0.015);
  expect(Math.abs(ipwKappaSum / runs - popAgree.kappa!)).toBeLessThan(0.03);
});

test('sampling notes a shortfall and refuses a finding ruled by the wrong judge', () => {
  const s = synth({ ...spec, repos: 5 });
  const located = judgeItems(s.suite, s.sessions);
  const samples = drawSample(located, s.judge, judgeOf, 1);
  expect(samples[0]!.notes.join(' ')).toContain('fewer than the 100 outputs');
  const wrong = s.judge.map((r) => ({ ...r, judge: OPUS }));
  expect(() => drawSample(located, wrong, judgeOf, 1)).toThrow('not its cross-family judge');
});

test('R138: one vote per family, so both Geminis against Astra or Opus is a tie and counts as cant-tell', () => {
  const vote = (n: MatchVerdict | null, c: MatchVerdict | null, x: MatchVerdict | null, other = ASTRA) => majority([{ model: NEON, verdict: n }, { model: CARBON, verdict: c }, { model: other, verdict: x }]);
  expect(vote('match', 'match', 'no-match')).toBe('cant-tell');
  expect(vote('no-match', 'no-match', 'match', OPUS)).toBe('cant-tell');
  expect(vote('match', 'match', 'match', OPUS)).toBe('match');
  expect(vote('no-match', 'match', 'no-match', OPUS)).toBe('no-match');
  expect(vote('match', null, 'no-match')).toBe('cant-tell');
  expect(familyWeightedMajority([{ modelId: NEON, label: 'match' }, { modelId: CARBON, label: 'match' }, { modelId: ASTRA, label: 'no-match' }], family)).toEqual({ winner: 'cant_tell', familyScores: { match: 1, 'no-match': 1 }, rawCounts: { match: 2, 'no-match': 1 }, tie: true });
  expect(familyWeightedMajority([{ modelId: NEON, label: 'no-match' }, { modelId: CARBON, label: 'match' }, { modelId: OPUS, label: 'match' }], family)).toMatchObject({ winner: 'match', familyScores: { 'no-match': 0.5, match: 1.5 }, tie: false });
});

test('R138 HA217 B1: the 4th family breaks the 2-family Google-vs-Opus/Astra tie and removes the single-model dictator', () => {
  const vote4 = (n: MatchVerdict | null, c: MatchVerdict | null, x: MatchVerdict | null, g: MatchVerdict | null, other = OPUS) =>
    majority([{ model: NEON, verdict: n }, { model: CARBON, verdict: c }, { model: other, verdict: x }, { model: GROK, verdict: g }]);
  // Without Grok, Google (0.5+0.5=1.0) vs Opus (1.0) ties as cant-tell; Grok (1.0) breaks the tie to 2.0 vs 1.0.
  expect(vote4('match', 'match', 'no-match', null)).toBe('cant-tell');
  expect(vote4('match', 'match', 'no-match', 'match')).toBe('match');
  expect(vote4('match', 'match', 'no-match', 'no-match')).toBe('no-match');
  expect(vote4('no-match', 'no-match', 'match', 'no-match', ASTRA)).toBe('no-match');
  // When Google splits (0.5/0.5), Opus and Grok disagreeing yields a 1.5 vs 1.5 tie (no single-model dictator).
  expect(vote4('match', 'no-match', 'match', 'no-match')).toBe('cant-tell');
  expect(vote4('match', 'no-match', 'match', 'match')).toBe('match');
  // Two-family minimum still holds: only Google responding leaves 1 family -> cant-tell.
  expect(vote4('match', 'match', null, null)).toBe('cant-tell');
  expect(vote4('match', 'match', 'match', null)).toBe('match');
});

const SKILL = '<private drive>/skills/cross-modal-eval/references/lib/frontier-models.mjs';
test.skipIf(!existsSync(SKILL))('the port agrees with cross-modal-eval familyWeightedMajority and calibrationDropRate on 3- and 4-voter panels', async () => {
  const skill = (await import(SKILL)) as {
    familyWeightedMajority: (votes: Array<{ modelId: string; label: string }>, roster: unknown) => unknown;
    calibrationDropRate: (results: Array<string | { winner: string }>, opts?: { maxDropRate?: number }) => { total: number; dropped: number; dropRate: number; pass: boolean };
  };
  const roster = { models: Object.fromEntries([NEON, CARBON, ASTRA, OPUS, GROK].map((id) => [id, { label: id, provider: family(id), model: id }])), roles: {} };
  const labels = ['match', 'no-match', 'cant-tell', null] as const;
  let n = 0;
  for (const other of [ASTRA, OPUS]) for (const a of labels) for (const b of labels) for (const c of labels) for (const d of labels) {
    const votes = [[NEON, a], [CARBON, b], [other, c], [GROK, d]].flatMap(([m, l]) => (l ? [{ modelId: m!, label: l }] : []));
    expect(familyWeightedMajority(votes, family)).toEqual(skill.familyWeightedMajority(votes, roster) as ReturnType<typeof familyWeightedMajority>);
    n++;
  }
  expect(n).toBe(512);
  for (const [dropped, total] of [[0, 10], [1, 7], [3, 20], [1, 6], [4, 20]] as const) {
    const verdicts: MatchVerdict[] = [...Array(dropped).fill('cant-tell'), ...Array(total - dropped).fill('match')];
    const ours = cantTellDrop(verdicts);
    const theirs = skill.calibrationDropRate(verdicts.map((v) => (v === 'cant-tell' ? 'cant_tell' : v)));
    expect(ours.pass).toBe(theirs.pass);
    expect(ours.dropped).toBe(theirs.dropped);
  }
});

test('cant-tell drop rate is reported per arm and per judge, and calibration fails above 15%', () => {
  const s = synth(spec);
  const located = judgeItems(s.suite, s.sessions);
  const samples = drawSample(located, s.judge, judgeOf, 4);
  const rowOf = (key: string) => s.judge.find((r) => r.cell + '/' + r.arm + '/' + r.pass + '/' + r.unit + '/' + r.finding === key)!;
  const h2 = samples.find((sm) => sm.judge === OPUS)!;
  const plainKeys = h2.items.filter((x) => x.cell === 'H2' && x.arm === 'plain').map((x) => x.key);
  const toldKeys = h2.items.filter((x) => x.cell === 'H2' && x.arm === 'told').map((x) => x.key);
  // Make H2/plain have <=15% ties (floor(0.15 * n)) and H2/told have >15% ties (floor(0.15 * n) + 1) via split Google + disagreeing Astra/Grok.
  const okTies = new Set(plainKeys.slice(0, Math.floor(plainKeys.length * 0.15)));
  const badTies = new Set(toldKeys.slice(0, Math.floor(toldKeys.length * 0.15) + 2));
  const labels: JudgeRow[] = samples.flatMap((sm) => sm.items.flatMap((it) => {
    const r = rowOf(it.key);
    const flip = r.verdict === 'match' ? 'no-match' : 'match';
    if (okTies.has(it.key) || badTies.has(it.key)) {
      return [
        { ...r, judge: NEON, verdict: 'match' },
        { ...r, judge: CARBON, verdict: 'no-match' },
        { ...r, judge: sm.panel.find((m) => family(m) !== 'google' && m !== GROK)!, verdict: 'match' },
        { ...r, judge: GROK, verdict: 'no-match' },
      ];
    }
    return sm.panel.map((m) => ({ ...r, judge: m, verdict: r.verdict === 'cant-tell' ? flip : r.verdict }));
  }));
  const checks = scoreCheck(samples, s.judge, labels);
  const opus = checks.find((c) => c.judge === OPUS)!;
  const plain = opus.arms.find((a) => a.arm === 'plain')!;
  const told = opus.arms.find((a) => a.arm === 'told')!;
  expect(plain.cant_tell_drop.pass).toBe(true);
  expect(plain.cant_tell_drop.rate!).toBeLessThanOrEqual(0.15);
  expect(plain.pass).toBe(true);
  expect(told.cant_tell_drop.pass).toBe(false);
  expect(told.cant_tell_drop.rate!).toBeGreaterThan(0.15);
  expect(told.pass).toBe(false);
  expect(told.reason).toContain('cant-tell drop');
  // Judge-level pooled drop rate is reported; make judge pooled drop > 15% and verify withJudgeCheck fails all its arms.
  const allBad = new Set([...plainKeys.slice(0, Math.ceil(plainKeys.length * 0.14)), ...toldKeys.slice(0, Math.ceil(toldKeys.length * 0.25))]);
  const labelsJudgeBad: JudgeRow[] = samples.flatMap((sm) => sm.items.flatMap((it) => {
    const r = rowOf(it.key);
    if (allBad.has(it.key)) return sm.panel.map((m) => ({ ...r, judge: m, verdict: 'cant-tell' as const }));
    return sm.panel.map((m) => ({ ...r, judge: m }));
  }));
  const checksBad = scoreCheck(samples, s.judge, labelsJudgeBad);
  const opusBad = checksBad.find((c) => c.judge === OPUS)!;
  expect(opusBad.cant_tell_drop.pass).toBe(false);
  expect(opusBad.cant_tell_drop.rate!).toBeGreaterThan(0.15);
  const cellsOut = withJudgeCheck(s.cells.map((c) => ({ ...c, judge_check: {} })), checksBad);
  expect(cellsOut.find((c) => c.id === 'H2')!.judge_check).toEqual({ plain: 'fail', told: 'fail' });
});

test('majority and agreement: cant-tell from either side is a disagreement', () => {
  const vote = (n: MatchVerdict | null, c: MatchVerdict | null, x: MatchVerdict | null, other = ASTRA) => majority([{ model: NEON, verdict: n }, { model: CARBON, verdict: c }, { model: other, verdict: x }]);
  expect(vote('match', 'no-match', 'match')).toBe('match');
  expect(vote('match', 'no-match', 'cant-tell')).toBe('cant-tell');
  expect(vote('no-match', null, 'no-match')).toBe('no-match');
  expect(vote('match', null, null)).toBe('cant-tell');
  expect(vote('match', 'match', null)).toBe('cant-tell');
  const a = agreement(['match', 'no-match', 'cant-tell', 'match'], ['match', 'no-match', 'cant-tell', 'no-match']);
  expect(a.raw_agreement).toBe(0.5);
  expect(a.cant_tell).toEqual({ judge: 1, panel: 1 });
  expect(a.prevalence).toEqual({ judge_match: 0.5, panel_match: 0.25 });
  expect(agreement(['match', 'no-match'], ['match', 'no-match']).kappa).toBe(1);
});

test('scoring per arm, and the result written into cells.json', () => {
  const s = synth(spec);
  const located = judgeItems(s.suite, s.sessions);
  const samples = drawSample(located, s.judge, judgeOf, 4);
  const flip = (v: JudgeRow['verdict']) => (v === 'match' ? 'no-match' : 'match');
  const labels: JudgeRow[] = samples.flatMap((sm) => sm.items.flatMap((it, i) => {
    const row = s.judge.find((r) => r.cell + '/' + r.arm + '/' + r.pass + '/' + r.unit + '/' + r.finding === it.key)!;
    const disagree = it.cell === 'H2' && it.arm === 'told' && i % 2 === 0;
    return sm.panel.map((m) => ({ ...row, judge: m, verdict: disagree ? flip(row.verdict) : row.verdict }));
  }));
  const checks = scoreCheck(samples, s.judge, labels);
  const byArm = Object.fromEntries(checks.flatMap((c) => c.arms.map((a) => [a.cell + '/' + a.arm, a.pass])));
  expect(byArm).toEqual({ 'H1/installed': true, 'H1/plain': true, 'H1/told': true, 'H2/plain': true, 'H2/told': false });
  expect(checks.every((c) => c.enough && c.missing_labels === 0)).toBe(true);
  const cells = withJudgeCheck(s.cells.map((c) => ({ ...c, judge_check: {} })), checks);
  expect(cells[1]!.judge_check).toEqual({ plain: 'pass', told: 'fail' });
  expect(cells[0]!.judge_check).toEqual({ plain: 'pass', installed: 'pass', told: 'pass' });
});
