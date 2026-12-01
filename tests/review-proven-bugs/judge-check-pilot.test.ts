import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BreakRow } from '../../scripts/review-proven-bugs/score/decoy-break.ts';
import { cleanMaterial, drawPilotSample, fromRig, judgePlan, loadSources, pendingPackets, scoreCheck, weightedKappa } from '../../scripts/review-proven-bugs/score/judge-check.ts';
import { buildPackets } from '../../scripts/review-proven-bugs/score/judge.ts';
import { ASTRA, crossFamilyFor, OPUS } from '../../scripts/review-proven-bugs/score/llm.ts';
import { allItems, type Item } from '../../scripts/review-proven-bugs/score/score.ts';
import { kappa } from '../../scripts/review-bugs/rejudge.ts';
import type { BugUnit, CellConfig, CleanUnit, JudgeRow, MatchVerdict, SessionRecord, Suite } from '../../scripts/review-proven-bugs/score/types.ts';

const bug: BugUnit = { id: 'example-org/tool#1:aaaaaaaaaaaa', kind: 'bug', repo: 'example-org/tool', language: 'python', pr: 1, base: 'b'.repeat(40), head: 'a'.repeat(40), draw: 1, pool: 'pilot',
  changed: [{ file: 'src/a.py', ranges: [[1, 40]] }], stratum: 'modification', location: [{ file: 'src/a.py', ranges: [[10, 12]] }],
  fix: { commit: 'c'.repeat(40), diff: 'fix.diff', test: 'fix-test.txt', failure_output: 'failure.txt' } };
const zoned: CleanUnit = { id: 'example-org/lib#7:decoy', kind: 'clean', repo: 'example-org/lib', language: 'go', pr: 7, base: 'b'.repeat(40), head: 'd'.repeat(40), draw: 2, pool: 'pilot',
  changed: [{ file: 'lib.go', ranges: [[1, 30]] }], break_zones: [{ file: 'lib.go', ranges: [[20, 20]] }] };
const strict: CleanUnit = { ...zoned, id: 'example-org/other#9:decoy', repo: 'example-org/other', pr: 9, break_zones: undefined };
const suite: Suite = { id: 'synthetic-pilot', units: [bug, zoned, strict] };
const f = (id: string, file: string, a: number, blocking = true) => ({ id, file, lines: [a, a] as [number, number], blocking, claim: 'claim ' + id });
const session = (cell: string, arm: SessionRecord['arm'], unit: string, findings: SessionRecord['findings'], status: SessionRecord['status'] = 'ok'): SessionRecord => ({ cell, arm, pass: 1, unit, status, findings, usd: 1, wall_seconds: 60 });

test('allItems takes every finding of an ok session; located means within SLACK of a bug location or a break zone', () => {
  const items = allItems(suite, [
    session('H1', 'plain', bug.id, [f('F1', 'src/a.py', 14), f('F2', 'src/a.py', 30), f('F3', 'docs/x.md', 1, false)]),
    session('H1', 'plain', zoned.id, [f('F1', 'lib.go', 23, false), f('F2', 'lib.go', 5)]),
    session('H1', 'plain', strict.id, [f('F1', 'lib.go', 20)]),
    session('H1', 'told', bug.id, [], 'timeout'),
  ]);
  expect(items.map((x) => [x.unit.split('#')[0], x.finding.id, x.gap, x.located])).toEqual([
    ['example-org/tool', 'F1', 2, true], ['example-org/tool', 'F2', 18, false], ['example-org/tool', 'F3', null, false],
    ['example-org/lib', 'F1', 3, true], ['example-org/lib', 'F2', 15, false], ['example-org/other', 'F1', null, false]]);
  // fromRig prefers normalised path/head_lines when a rig session.json carries them.
  const rig = fromRig({ cell: 'H1', arm: 'installed', pass: 1, unit: 'org/r#1@abc', terminal: { state: 'ok' }, cost: { usd: 1 }, wall_ms: 1000,
    findings: [{ id: 'p1-1', file: 'raw.py', path: 'norm/raw.py', lines: [340, 346], head_lines: [329, 335], blocking: false, claim: 'c' }] });
  expect(rig.session.findings[0]).toMatchObject({ file: 'norm/raw.py', lines: [329, 335] });
});

test('loadSources reads score rows, a rig session.json and a directory of them, keeps sources apart and skips units outside the suite', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rpb-sources-'));
  writeFileSync(join(dir, 'pilot.jsonl'), [session('H1', 'plain', bug.id, [f('F1', 'src/a.py', 11)]), session('H1', 'plain', zoned.id, [])].map((x) => JSON.stringify(x)).join('\n') + '\n');
  const rig = (unit: string, arm: string, findings: unknown[], state = 'ok') => ({ cell: 'H1', arm, pass: 1, unit, terminal: { state }, findings, cost: { usd: 0.5 }, wall_ms: 61_400 });
  mkdirSync(join(dir, 'smoke', 'vm2'), { recursive: true });
  mkdirSync(join(dir, 'smoke', 'vm5'), { recursive: true });
  writeFileSync(join(dir, 'smoke', 'vm2', 'session.json'), JSON.stringify(rig('example-org/tool#1@aaaaaaaaaaaa', 'plain', [{ id: 'p1-1', file: 'src/a.py', lines: [12, 13], blocking: true, claim: 'x' }, { id: 'p1-2', file: null, lines: null, blocking: false, claim: 'no anchor' }])));
  writeFileSync(join(dir, 'smoke', 'vm5', 'H1-told.session.json'), JSON.stringify(rig('sindresorhus/ky#846@e9f5444874b7', 'told', [{ id: 'p1-1', file: 'source/utils/merge.ts', lines: [135, 135], blocking: true, claim: 'x' }])));
  writeFileSync(join(dir, 'one.json'), JSON.stringify(rig(bug.id, 'told', [], 'failed')));
  const { sessions, sources } = loadSources(['pilot=' + join(dir, 'pilot.jsonl'), 'smoke=' + join(dir, 'smoke'), join(dir, 'one.json')], suite);
  expect(sources.map((s) => [s.label, s.pass_offset, s.sessions, s.findings, s.skipped, s.unanchored])).toEqual([
    ['pilot', 0, 2, 1, {}, 0], ['smoke', 1000, 1, 1, { 'sindresorhus/ky#846:e9f5444874b7': 1 }, 1], ['one.json', 2000, 1, 0, {}, 0]]);
  expect(sessions.map((s) => [s.arm, s.pass, s.unit === bug.id, s.status])).toEqual([['plain', 1, true, 'ok'], ['plain', 1, false, 'ok'], ['plain', 1001, true, 'ok'], ['told', 2001, true, 'failed']]);
  expect(fromRig(rig(bug.id, 'plain', [], 'ok')).session.wall_seconds).toBe(61);
  const items = allItems(suite, sessions);
  expect(items.map((x) => x.key)).toEqual(['H1/plain/1/' + bug.id + '/F1', 'H1/plain/1001/' + bug.id + '/p1-1']);
  expect(() => loadSources(['bad=' + join(dir, 'smoke', 'none')], suite)).toThrow();
});

const pilotCells: CellConfig[] = [['H1', OPUS, ['plain', 'told']], ['H2', 'openai:gpt-6.2-sol', ['plain', 'told']]]
  .map(([id, model, arms]) => ({ id: id as string, harness: 'synthetic', model: model as string, arms: arms as CellConfig['arms'], primary: true, exposure: null, judge_check: {} }));
const models = new Map(pilotCells.map((c) => [c.id, c.model]));
const judgeOf = (cell: string) => crossFamilyFor(models.get(cell)!);
const item = (cell: string, arm: string, n: number, located: boolean): Item => ({ key: cell + '/' + arm + '/1/u' + n + '/F1', cell, arm: arm as Item['arm'], pass: 1, unit: 'u' + n, finding: f('F1', 'a', 1), gap: located ? 0 : null, located });
const pool = (cell: string, arm: string, located: number, other: number, from = 0) => [...Array.from({ length: located }, (_, i) => item(cell, arm, from + i, true)), ...Array.from({ length: other }, (_, i) => item(cell, arm, from + located + i, false))];

test('pilot sample: every located finding first, a seeded draw of the rest up to the target, then a top-up to 100', () => {
  const plan = judgePlan(pilotCells, crossFamilyFor);
  expect(plan.map((p) => [p.judge, p.per_arm_target])).toEqual([[OPUS, 55], [ASTRA, 55]]);
  const items = [...pool('H1', 'plain', 60, 10), ...pool('H1', 'told', 5, 80), ...pool('H2', 'plain', 3, 20), ...pool('H2', 'told', 0, 0)];
  const s = drawPilotSample(items, judgeOf, 3, { min: 100, plan });
  const astra = s.find((x) => x.judge === ASTRA)!, opus = s.find((x) => x.judge === OPUS)!;
  const arm = (sm: typeof astra, a: string) => sm.items.filter((x) => x.cell + '/' + x.arm === a);
  expect(arm(astra, 'H1/plain').length).toBe(60);
  expect(arm(astra, 'H1/plain').every((x) => x.located && x.stratum === 'located')).toBe(true);
  expect(arm(astra, 'H1/told').filter((x) => x.located).length).toBe(5);
  expect(arm(astra, 'H1/told').length).toBe(55);
  expect(astra.items.length).toBe(115);
  expect(arm(opus, 'H2/plain').length).toBe(23);
  expect(opus.notes).toEqual(['H2/plain: 23 findings (3 located), fewer than the 55 per-arm target', 'H2/told: no findings to sample', 'only 23 findings in all, fewer than the 100 outputs R78 needs']);
  expect(JSON.stringify(drawPilotSample(items, judgeOf, 3, { min: 100, plan }))).toBe(JSON.stringify(s));
  expect(JSON.stringify(drawPilotSample(items, judgeOf, 4, { min: 100, plan }))).not.toBe(JSON.stringify(s));
  const topped = drawPilotSample([...pool('H1', 'plain', 2, 30), ...pool('H1', 'told', 0, 200, 100)], judgeOf, 3, { min: 100, plan: judgePlan(pilotCells.slice(0, 1), crossFamilyFor) });
  expect(topped[0]!.items.length).toBe(100);
  expect(() => drawPilotSample([item('H9', 'plain', 1, true)], () => ASTRA, 3, { min: 100, plan })).toThrow('which the plan gives to no judge');
});

test('scoring gives kappa on located findings alone beside the whole-sample kappa, and flags it under 0.6 from n 15', () => {
  const plan = judgePlan(pilotCells.slice(0, 1), crossFamilyFor);
  const items = [...pool('H1', 'plain', 20, 30), ...pool('H1', 'told', 10, 40, 200)];
  const [sample] = drawPilotSample(items, judgeOf, 3, { min: 60, plan });
  const row = (key: string, judge: string, verdict: JudgeRow['verdict']): JudgeRow => { const [cell, arm, pass, unit, finding] = key.split('/'); return { cell: cell!, arm: arm as JudgeRow['arm'], pass: Number(pass), unit: unit!, finding: finding!, judge, verdict }; };
  const truth = (i: number) => (i % 2 ? 'match' : 'no-match') as JudgeRow['verdict'];
  const judge = sample!.items.map((x, i) => row(x.key, ASTRA, x.located ? truth(i) : 'no-match'));
  const labels = sample!.items.flatMap((x, i) => sample!.panel.map((m) => row(x.key, m, x.located && x.cell === 'H1' && x.arm === 'plain' && i % 4 < 2 ? (truth(i) === 'match' ? 'no-match' : 'match') : x.located ? truth(i) : 'no-match')));
  const [check] = scoreCheck([sample!], judge, labels);
  const plain = check!.arms.find((a) => a.arm === 'plain')!, told = check!.arms.find((a) => a.arm === 'told')!;
  expect(plain.located_only.n).toBe(20);
  expect(plain.kappa! > plain.located_only.kappa!).toBe(true);
  expect(plain.flag).toContain('H1/plain: kappa on located findings alone is');
  expect(told.located_only.n).toBe(10);
  expect(told.flag).toBeNull();
  expect(check!.flags).toEqual([plain.flag!]);
});

test('a clean PR\'s material is its reproduced break, or a statement that none reproduced; packets carry it', () => {
  const br = { unit: zoned.id, model: 'openai:gpt-6.2-astra', family: 'openai', outcome: 'reproduced', claim: { broken: true, changed_file: 'lib.go', changed_line: 20, documented: 'docs/lib.md:3: "returns the default org"', test_path: null, test_content: null, command: 'go test ./... -run TestOrg', expected_in_output: 'want 1 got 7', explanation: 'The org id is ignored.' },
    rerun: { codes: [1, 1], seen: [true, true], out: 'FAIL: want 1 got 7', reproduced: true }, turns: 3, tool_calls: 4, attempts: 1, note: '', usd: 0.2 } as BreakRow;
  const other = { ...br, model: 'google:gemini-4-neon', family: 'google', outcome: 'no-break', claim: { ...br.claim!, broken: false }, rerun: null } as BreakRow;
  const m = cleanMaterial(zoned, [br, other]);
  expect(m).toContain('No later commit fixes a bug in this pull request.');
  expect(m).toContain('--- The break, at lib.go line 20');
  expect(m).toContain('go test ./... -run TestOrg');
  expect(m).toContain('FAIL: want 1 got 7');
  expect(m).not.toContain('gemini');
  expect(cleanMaterial(strict, [br])).toContain('no break reproduced, so no defect in it is known');
  const items = allItems(suite, [session('H1', 'plain', zoned.id, [f('F1', 'lib.go', 20)])]);
  expect(() => buildPackets(suite, '/nonexistent', items, () => ASTRA, 1, 'brief')).toThrow('is not a bug unit');
  const [p] = buildPackets(suite, '/nonexistent', items, () => ASTRA, 1, 'brief', (u) => cleanMaterial(u as CleanUnit, [br]));
  expect(p!.prompt[1]).toBe(m);
});

test('a re-read takes only the packets no earlier run finished', () => {
  const p = (id: string) => ({ id, unit: 'u', reader: ASTRA, prompt: [], items: [] });
  const reads = [{ packet: 'a', outcome: 'done' }, { packet: 'b', outcome: 'refused' }, { packet: 'c', outcome: 'failed' }, { packet: 'c', outcome: 'done' }];
  expect(pendingPackets([p('a'), p('b'), p('c'), p('d')], reads).map((x) => x.id)).toEqual(['b', 'd']);
});

test('pilot sample records within-arm stratum sampling probabilities whose IPW weights sum to the arm population', () => {
  const plan = judgePlan(pilotCells.slice(0, 1), crossFamilyFor);
  const items = [...pool('H1', 'plain', 10, 100), ...pool('H1', 'told', 5, 200, 300)];
  const [sm] = drawPilotSample(items, judgeOf, 7, { min: 100, plan });
  for (const [armName, locN, othN] of [['plain', 10, 100], ['told', 5, 200]] as const) {
    const xs = sm!.items.filter((x) => x.arm === armName);
    const locs = xs.filter((x) => x.located), oths = xs.filter((x) => !x.located);
    expect(locs.every((x) => x.sample_prob === 1 && x.stratum_pool === locN && x.stratum_sampled === locN)).toBe(true);
    expect(oths.every((x) => x.sample_prob === oths.length / othN && x.stratum_pool === othN && x.stratum_sampled === oths.length)).toBe(true);
    const weightSum = xs.reduce((s, x) => s + 1 / x.sample_prob!, 0);
    expect(weightSum).toBeCloseTo(locN + othN, 9);
  }
});

test('IPW population kappa vs raw stratified kappa: both must reach 0.6, and both numbers are shown when only one passes', () => {
  const plan = judgePlan(pilotCells.slice(0, 1), crossFamilyFor);
  const items = [...pool('H1', 'plain', 20, 200), ...pool('H1', 'told', 20, 200, 400)];
  const [sample] = drawPilotSample(items, judgeOf, 5, { min: 100, plan });
  const mkRow = (key: string, judge: string, verdict: JudgeRow['verdict']): JudgeRow => {
    const [cell, arm, pass, unit, finding] = key.split('/');
    return { cell: cell!, arm: arm as JudgeRow['arm'], pass: Number(pass), unit: unit!, finding: finding!, judge, verdict };
  };
  const plainLoc = sample!.items.filter((x) => x.arm === 'plain' && x.located);
  const plainOth = sample!.items.filter((x) => x.arm === 'plain' && !x.located);
  const toldLoc = sample!.items.filter((x) => x.arm === 'told' && x.located);
  const toldOth = sample!.items.filter((x) => x.arm === 'told' && !x.located);
  // H1/plain: located stratum (w=1) agrees 100% on match; non-located stratum (w=200/35 ≈ 5.71) has 5 judge FPs out of 35.
  // Raw kappa stays >= 0.6 (dominated by 20 located matches), while IPW population kappa drops < 0.6.
  // H1/told: located stratum (w=1) disagrees on 10 of 20; non-located stratum (w≈5.71) agrees 100% on a 50/50 split.
  // Raw kappa drops < 0.6, while IPW population kappa stays >= 0.6.
  const judgeVerdict = new Map<string, MatchVerdict>();
  const panelVerdict = new Map<string, MatchVerdict>();
  plainLoc.forEach((x) => { judgeVerdict.set(x.key, 'match'); panelVerdict.set(x.key, 'match'); });
  plainOth.forEach((x, i) => {
    if (i < 1) { judgeVerdict.set(x.key, 'match'); panelVerdict.set(x.key, 'match'); }
    else if (i < 6) { judgeVerdict.set(x.key, 'match'); panelVerdict.set(x.key, 'no-match'); }
    else { judgeVerdict.set(x.key, 'no-match'); panelVerdict.set(x.key, 'no-match'); }
  });
  toldLoc.forEach((x, i) => {
    judgeVerdict.set(x.key, i < 10 ? 'match' : 'no-match');
    panelVerdict.set(x.key, i < 10 ? 'no-match' : 'match');
  });
  toldOth.forEach((x, i) => {
    const v: MatchVerdict = i < 17 ? 'match' : 'no-match';
    judgeVerdict.set(x.key, v); panelVerdict.set(x.key, v);
  });
  const judgeRows = sample!.items.map((x) => mkRow(x.key, ASTRA, judgeVerdict.get(x.key)!));
  const labelRows = sample!.items.flatMap((x) => sample!.panel.map((m) => mkRow(x.key, m, panelVerdict.get(x.key)!)));
  const [check] = scoreCheck([sample!], judgeRows, labelRows);
  const plain = check!.arms.find((a) => a.arm === 'plain')!;
  const told = check!.arms.find((a) => a.arm === 'told')!;
  expect(plain.kappa!).toBeGreaterThanOrEqual(0.6);
  expect(plain.ipw.kappa!).toBeLessThan(0.6);
  expect(plain.pass).toBe(false);
  expect(plain.reason).toContain('raw kappa ' + plain.kappa + ' >= 0.6');
  expect(plain.reason).toContain('IPW kappa ' + plain.ipw.kappa + ' < 0.6');
  expect(told.kappa!).toBeLessThan(0.6);
  expect(told.ipw.kappa!).toBeGreaterThanOrEqual(0.6);
  expect(told.pass).toBe(false);
  expect(told.reason).toContain('raw kappa ' + told.kappa + ' < 0.6');
  expect(told.reason).toContain('IPW kappa ' + told.ipw.kappa + ' >= 0.6');
  // FP/FN rates and cross-arm parity deltas
  expect(plain.errors).toMatchObject({ tp: 21, fp: 5, fn: 0, tn: 29 });
  expect(plain.errors.fpr).toBeCloseTo(5 / 34, 4);
  expect(plain.errors.fnr).toBe(0);
  expect(plain.parity.vs_plain).toBeNull();
  expect(told.errors).toMatchObject({ tp: 17, fp: 10, fn: 10, tn: 18 });
  expect(told.errors.fpr).toBeCloseTo(10 / 28, 4);
  expect(told.errors.fnr).toBeCloseTo(10 / 27, 4);
  expect(told.parity.vs_plain!.ref).toBe('H1/plain');
  expect(told.parity.vs_plain!.fpr_delta).toBeCloseTo(told.errors.fpr! - plain.errors.fpr!, 4);
  expect(told.parity.vs_plain!.fnr_delta).toBeCloseTo(told.errors.fnr! - plain.errors.fnr!, 4);
  expect(check!.parity.max_fpr_gap).toBeCloseTo(Math.abs(told.errors.fpr! - plain.errors.fpr!), 4);
  expect(check!.parity.max_fnr_gap).toBeCloseTo(Math.abs(told.errors.fnr! - plain.errors.fnr!), 4);
  // Equal weights collapse weightedKappa to unweighted kappa (po=2/3, pe=4/9 -> kappa=2/5).
  const a = ['match', 'no-match', 'match'], b = ['match', 'no-match', 'no-match'];
  expect(weightedKappa(a, b, [1, 1, 1])).toBeCloseTo(kappa(a, b)!, 12);
  expect(weightedKappa(a, b, [1, 1, 1])).toBeCloseTo(0.4, 9);
});


test('fromRig keeps an unpriced session cost null, and loadSources leaves out rig pin mismatches', () => {
  const s = fromRig({ cell: 'H1', arm: 'plain', pass: 1, unit: 'org/r#1@abc', terminal: { state: 'ok' }, cost: { usd: null }, wall_ms: 0, findings: [] });
  expect(s.session.usd).toBeNull();
  const dir = mkdtempSync(join(tmpdir(), 'rpb-pin-'));
  writeFileSync(join(dir, 'session.json'), JSON.stringify({ cell: 'H1', arm: 'plain', pass: 1, unit: bug.id.replace(':', '@'), terminal: { state: 'rig_pin_mismatch' }, cost: { usd: 1 }, wall_ms: 0, findings: [] }));
  writeFileSync(join(dir, 'H1-told.session.json'), JSON.stringify({ cell: 'H1', arm: 'told', pass: 1, unit: bug.id.replace(':', '@'), terminal: { state: 'ok' }, cost: { usd: 1 }, wall_ms: 0, findings: [] }));
  const { sessions } = loadSources(['rig=' + dir], suite);
  expect(sessions.map((x) => x.arm)).toEqual(['told']);
});
