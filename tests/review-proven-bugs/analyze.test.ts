import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analyze, decideVerdict, defaultOptions, distinctPlaces, interimUnits, renderText, type Endpoint, type Guard, type Options } from '../../scripts/review-proven-bugs/score/analyze.ts';
import { decide as interimDecide, interimLook, scoreInterim, withInterimStops } from '../../scripts/review-proven-bugs/score/interim.ts';
import { judgePlan } from '../../scripts/review-proven-bugs/score/judge-check.ts';
import type { AdjudicationRow, CellConfig, SessionRecord } from '../../scripts/review-proven-bugs/score/types.ts';
import { score } from '../../scripts/review-proven-bugs/score/score.ts';
import { adjudicateAll, synth, type Spec } from './fixture.ts';

const o: Options = { ...defaultOptions(7), draws: 2000, mc_draws: 2000 };
const base: Spec = {
  repos: 50, bugsPerRepo: 3, cleanPerRepo: 1, seed: 11,
  cells: [
    { id: 'H1', model: 'anthropic:claude-opus-5-5', arms: ['plain', 'installed', 'told'], plainPasses: 4 },
    { id: 'H2', model: 'openai:gpt-6.2-sol', arms: ['plain', 'installed', 'told'] },
    { id: 'H3', model: 'anthropic:claude-opus-5-5', arms: ['plain', 'told'] },
    { id: 'H4', model: 'particle:particle-1', arms: ['plain', 'told'], primary: false },
  ],
  rates: {
    'H1/plain': { catch: 0.25, flags: 0.2, usd: 0.5 }, 'H1/installed': { catch: 0.3, flags: 0.2, usd: 0.6 }, 'H1/told': { catch: 0.7, flags: 0.2, usd: 1.9 },
    'H2/plain': { catch: 0.3, flags: 0.2 }, 'H2/installed': { catch: 0.3, flags: 0.2 }, 'H2/told': { catch: 0.34, flags: 0.2, gap: 0.12 },
    'H3/plain': { catch: 0.45, flags: 0.2 }, 'H3/told': { catch: 0.05, flags: 0.2 },
    'H4/plain': { catch: 0.2, flags: 0.2 }, 'H4/told': { catch: 0.3, flags: 0.2 },
  },
};
const run = (spec: Spec, patch: (c: ReturnType<typeof synth>['cells']) => void = () => {}) => {
  const s = synth(spec);
  patch(s.cells);
  return analyze(s.suite, score(s.suite, s.sessions, s.judge, adjudicateAll(s)), s.cells, o);
};

test('verdicts: KEEP on a clear any-severity gain, INCONCLUSIVE on none, LOSS on a clear drop; blocking is secondary outside Holm; H4 stays descriptive when primary=false', () => {
  const a = run(base);
  const v = Object.fromEntries(a.cells.map((c) => [c.cell, c.verdict?.label ?? null]));
  expect(v).toEqual({ H1: 'KEEP', H2: 'INCONCLUSIVE', H3: 'LOSS', H4: null });
  expect(a.holm.family).toEqual(['H1', 'H2', 'H3']);
  const h1 = a.cells[0]!.told!;
  expect(h1.any.delta).toBeGreaterThan(0.3);
  expect(h1.any.p_holm!).toBeGreaterThanOrEqual(h1.any.p!);
  expect(h1.any.clusters).toBe(50);
  expect(h1.any.bugs).toBe(150);
  expect(h1.blocking.p_holm).toBeNull();
  expect(a.cells[3]!.told!.any.p_holm).toBeNull();
  expect(a.cells[3]!.told!.blocking.p_holm).toBeNull();
  const text = renderText(a);
  expect(text).toContain('verdict: KEEP');
  expect(text).toContain('blocking rate (model trait)');
  expect(text).toContain('any-severity catch (primary)');
  expect(text).toContain('blocking-only catch (secondary)');
  expect(text).toContain('location-only catch (secondary)');
  expect(text).toContain('any-severity false alarms per clean PR (distinct places outside break zones)');
  expect(text).toContain('mean findings per clean PR');
  expect(text).toContain('clean-PR any-finding rate (outside break zones)');
  expect(text).toContain('mean findings per bug PR');
});

test('rpb-blk H1: single primary gives KEEP with 0% blocking share when any-severity passes and both guardrails hold; any-severity guardrail breach gives FIX-SKILL even when blocking guard is 0', () => {
  const opusBase: Spec = {
    ...base,
    cells: [
      { id: 'H1', model: 'anthropic:claude-opus-5-5', arms: ['plain', 'told'], primary: true },
      { id: 'H2', model: 'openai:gpt-6.2-sol', arms: ['plain', 'told'], primary: true },
      { id: 'H4', model: 'particle:particle-1', arms: ['plain', 'told'], primary: true },
    ],
    rates: {
      'H1/plain': { catch: 0.25, flags: 0, non_blocking_flags: 1, blocking_share: 0, usd: 0.5 },
      'H1/told': { catch: 0.7, flags: 0, non_blocking_flags: 2, blocking_share: 0, usd: 1.9 },
      'H2/plain': { catch: 0.3, flags: 0.2, blocking_share: 0.6 },
      'H2/told': { catch: 0.34, flags: 0.2, blocking_share: 0.55 },
      'H4/plain': { catch: 0.2, flags: 0.1, blocking_share: 0.05 },
      'H4/told': { catch: 0.65, flags: 0.1, non_blocking_flags: 1, blocking_share: 0.1 },
    },
  };
  const a = run(opusBase);
  expect(a.holm.family).toEqual(['H1', 'H2', 'H4']);
  const h1 = a.cells[0]!;
  expect(h1.verdict!.label).toBe('KEEP');
  expect(h1.told!.blocking.delta).toBe(0);
  expect(h1.told!.blocking.p_holm).toBeNull();
  expect(h1.told!.any.delta).toBeGreaterThan(0.3);
  expect(h1.told!.any.p_holm).toBeLessThan(0.049);
  expect(h1.told!.any_guard.holds).toBe(true);
  expect(h1.told!.any_guard.delta).toBeCloseTo(1, 1);
  expect(h1.told!.clean_findings.delta).toBeCloseTo(1, 1);
  expect(h1.told!.clean_findings.ci95).not.toBeNull();
  expect(h1.told!.guard.holds).toBe(true);
  const h1ToldArm = h1.arms.find((x) => x.arm === 'told')!;
  expect(h1ToldArm.usd_per_caught_bug).not.toBeNull();
  expect(h1ToldArm.clean_findings_per_pr).toBeGreaterThan(2);
  expect(h1ToldArm.clean_any_places_per_pr).toBeGreaterThan(2);
  expect(a.cells[2]!.verdict!.label).toBe('KEEP');

  // Carpet-bombing clean PRs with non-blocking comments breaches any_guard (> +2.0) -> FIX-SKILL even with 0 blocking flags
  const spammy = run({
    ...opusBase,
    rates: { ...opusBase.rates, 'H1/told': { catch: 0.7, flags: 0, non_blocking_flags: 5, blocking_share: 0, usd: 1.9 } },
  });
  expect(spammy.cells[0]!.told!.guard.holds).toBe(true);
  expect(spammy.cells[0]!.told!.any_guard.holds).toBe(false);
  expect(spammy.cells[0]!.told!.any_guard.ci95![1]).toBeGreaterThan(2);
  expect(spammy.cells[0]!.told!.clean_findings.delta).toBeCloseTo(4, 1);
  expect(spammy.cells[0]!.verdict!.label).toBe('FIX-SKILL');
  expect(spammy.cells[0]!.verdict!.rule).toContain('any-severity false alarms');
});

test('FIX-SKILL when catch rises with false alarms over +0.3; INCONCLUSIVE when fewer than 40 clean PRs are left', () => {
  const noisy = run({ ...base, rates: { ...base.rates, 'H1/told': { catch: 0.7, flags: 1.6 } } });
  expect(noisy.cells[0]!.verdict!.label).toBe('FIX-SKILL');
  expect(noisy.cells[0]!.told!.guard.ci95![1]).toBeGreaterThan(0.3);
  const few = run({ ...base, repos: 39, bugsPerRepo: 4 });
  expect(few.cells[0]!.verdict!.label).toBe('INCONCLUSIVE');
  expect(few.cells[0]!.verdict!.rule).toContain('fewer than the 40');
});

test('FIX-METHOD on a failed exposure gate or judge check; NO VERDICT while either is unread', () => {
  expect(run(base, (c) => (c[0]!.exposure = 'fail')).cells[0]!.verdict!.label).toBe('FIX-METHOD');
  expect(run(base, (c) => (c[0]!.judge_check.plain = 'fail')).cells[0]!.verdict!.label).toBe('FIX-METHOD');
  expect(run(base, (c) => delete c[0]!.judge_check.told).cells[0]!.verdict!.label).toBe('NO VERDICT');
  expect(run(base, (c) => (c[0]!.exposure = null)).cells[0]!.verdict!.label).toBe('NO VERDICT');
});

test('the exposure gate is computed from told sessions (90% bar), a disagreeing cells.json value is refused, and contaminated plain sessions are reported', () => {
  const withOpened = (share: number, cells: (c: ReturnType<typeof synth>['cells']) => void = () => {}) => {
    const s = synth(base);
    const told = s.sessions.filter((r) => r.cell === 'H1' && r.arm === 'told');
    told.forEach((r, i) => (r.skill_opened = i < Math.round(share * told.length)));
    const plain = s.sessions.filter((r) => r.cell === 'H1' && r.arm === 'plain' && r.pass === 1);
    plain[0]!.audit = 'contaminated';
    plain.slice(1).forEach((r) => (r.audit = 'clean'));
    cells(s.cells);
    return () => analyze(s.suite, score(s.suite, s.sessions, s.judge, adjudicateAll(s)), s.cells, o);
  };
  const low = withOpened(0.85, (c) => (c[0]!.exposure = null))();
  const h1 = low.cells.find((c) => c.cell === 'H1')!;
  expect(h1.exposure).toBe('fail');
  expect(h1.verdict!.label).toBe('FIX-METHOD');
  expect(h1.arms.find((a) => a.arm === 'plain')!.contaminated).toBe(1);
  expect(renderText(low)).toContain('CONTAMINATED: 1 sessions read a gstack file');
  expect(renderText(low)).toContain('exposure gate (told opened the skill in at least 90% of sessions): fail');
  expect(withOpened(0.95, (c) => (c[0]!.exposure = null))().cells.find((c) => c.cell === 'H1')!.exposure).toBe('pass');
  expect(withOpened(0.85, (c) => (c[0]!.exposure = 'pass'))).toThrow(/cells.json sets exposure pass/);
});

test('the guard is unread while a flag has no execution check, and reclassified clean PRs leave every arm', () => {
  const s = synth(base);
  const pending = analyze(s.suite, score(s.suite, s.sessions, s.judge, null), s.cells, o);
  expect(pending.cells[0]!.told!.guard.holds).toBeNull();
  expect(pending.cells[0]!.verdict!.label).toBe('INCONCLUSIVE');
  const flagged = score(s.suite, s.sessions, s.judge, null).clean.find((r) => r.flags.length)!;
  const done = analyze(s.suite, score(s.suite, s.sessions, s.judge, adjudicateAll(s, new Set([flagged.flags[0]!.key]))), s.cells, o);
  expect(done.scope.reclassified).toEqual([flagged.unit]);
  expect(done.scope.clean_units).toBe(49);
  expect(done.cells[0]!.told!.guard.clean_prs).toBe(49);
  expect(done.cells[0]!.verdict!.label).toBe('KEEP');
});

test('break zones: per-arm neutral counts and shares, and a strict-subset sensitivity on the clean PRs no family broke', () => {
  const s = synth({ ...base, rates: { ...base.rates, 'H1/told': { catch: 0.7, flags: 2, usd: 1.9 } } });
  const zoned = new Set<string>();
  for (const u of s.suite.units) if (u.kind === 'clean' && Number(u.repo.split('-').pop()) % 2 === 0) { u.break_zones = [{ file: u.changed[0]!.file, ranges: [[13, 13]] }]; zoned.add(u.id); }
  const t = score(s.suite, s.sessions, s.judge, null);
  const a = analyze(s.suite, score(s.suite, s.sessions, s.judge, adjudicateAll(s)), s.cells, o);
  expect(a.scope.break_zones).toBe('on');
  expect(a.scope.strict_clean_units).toBe(25);
  const told = a.cells[0]!.arms.find((x) => x.arm === 'told')!;
  const rows = t.clean.filter((r) => r.cell === 'H1' && r.arm === 'told');
  const neutral = rows.reduce((n, r) => n + r.neutral.length, 0);
  expect(neutral).toBeGreaterThan(0);
  expect(rows.every((r) => zoned.has(r.unit) || r.neutral.length === 0)).toBe(true);
  expect(told.neutral_blocking).toBe(neutral);
  expect(told.neutral_share_of_clean_blocking).toBeCloseTo(neutral / rows.reduce((n, r) => n + r.blocking_findings, 0), 3);
  expect(a.cells[0]!.told!.guard_strict.clean_prs).toBe(25);
  expect(a.cells[0]!.told!.guard.clean_prs).toBe(50);
  expect(a.cells[0]!.told!.guard_strict.reasons[0]).toContain('fewer than the 40');
  const off = analyze(s.suite, score(s.suite, s.sessions, s.judge, adjudicateAll(s), { breakZones: false }), s.cells, o);
  expect(off.scope.break_zones).toBe('off');
  expect(off.cells[0]!.arms.find((x) => x.arm === 'told')!.neutral_blocking).toBe(0);
  expect(off.cells[0]!.told!.guard.per_pr.variant).toBeGreaterThan(a.cells[0]!.told!.guard.per_pr.variant);
  const text = renderText(a);
  expect(text).toContain('25 of them with no break zone (strict subset); break zones on');
  expect(text).toContain(told.neutral_blocking + ' blocking findings on clean PRs neutral in break zones (' + (told.neutral_share_of_clean_blocking! * 100).toFixed(1) + '% of them)');
  expect(told.neutral_any).toBeGreaterThanOrEqual(told.neutral_blocking);
  expect(a.cells[0]!.told!.any_guard_strict.clean_prs).toBe(25);
  expect(text).toContain('sensitivity, strict subset (clean PRs no breaker broke): any-severity false alarms per clean PR');
});

test('gaps count as misses in the primary, drop out of the sensitivity, and flag an arm over 10%', () => {
  const a = run(base);
  const h2 = a.cells[1]!;
  expect(h2.arms.find((x) => x.arm === 'told')!.gap_flag).toBe(true);
  expect(h2.gap_flags[0]).toContain('told');
  expect(h2.told!.gaps_dropped.blocking.bugs).toBeLessThan(h2.told!.blocking.bugs);
  expect(h2.told!.blocking.rate.variant).toBeLessThan(h2.told!.gaps_dropped.blocking.rate.variant);
  expect(a.cells[0]!.arms.every((x) => !x.gap_flag)).toBe(true);
});

test('location only, strata, headroom and per-arm descriptives are reported', () => {
  const h1 = run(base).cells[0]!;
  const t = h1.told!;
  expect(t.location_only!.blocking.rate.variant).toBeGreaterThanOrEqual(t.blocking.rate.variant);
  expect(t.strata.map((s) => s.stratum)).toEqual(['insertion', 'modification', 'python', 'typescript']);
  expect(t.strata[0]!.blocking.bugs + t.strata[1]!.blocking.bugs).toBe(150);
  expect(h1.headroom.map((h) => h.bugs)).toEqual([150, 150]);
  const told = h1.arms.find((x) => x.arm === 'told')!;
  expect(told.usd_per_caught_bug).toBeGreaterThan(told.usd_per_session!);
  expect(told.blocking_share_of_findings).toBeGreaterThan(0);
  expect(h1.installed!.blocking.p_holm).toBeNull();
});

test('equal spend: plain-k catches what any of k plain passes caught, and the matched k is the first that costs as much as told', () => {
  const es = run(base).cells[0]!.equal_spend!;
  expect(es.points.map((p) => p.k)).toEqual([1, 2, 3, 4]);
  const rates = es.points.map((p) => p.blocking.rate.reference);
  for (let i = 1; i < rates.length; i++) expect(rates[i]!).toBeGreaterThanOrEqual(rates[i - 1]!);
  expect(es.points.map((p) => p.usd_per_unit.plain_k)).toEqual([0.5, 1, 1.5, 2]);
  expect(es.matched_k).toBe(4);
  expect(run(base).cells[1]!.equal_spend).toBeNull();
});

test('distinct flagged places merge anchors within 3 lines in one file', () => {
  expect(distinctPlaces([{ key: 'a', file: 'x.py', lines: [3, 3] }, { key: 'b', file: 'x.py', lines: [6, 7] }, { key: 'c', file: 'x.py', lines: [11, 11] }, { key: 'd', file: 'y.py', lines: [3, 3] }])).toBe(3);
  expect(distinctPlaces([])).toBe(0);
});

test('deterministic for a seed, and a missing session is an error', () => {
  const s = synth(base);
  const t = score(s.suite, s.sessions, s.judge, adjudicateAll(s));
  expect(JSON.stringify(analyze(s.suite, t, s.cells, o))).toBe(JSON.stringify(analyze(s.suite, t, s.cells, o)));
  const short = s.sessions.filter((x) => !(x.cell === 'H1' && x.arm === 'told' && x.unit === s.suite.units[0]!.id));
  expect(() => analyze(s.suite, score(s.suite, short, s.judge, null), s.cells, o)).toThrow('no session H1/told/1');
});

test('decideVerdict uses the single primary (any-severity) with Holm level and both clean-PR guardrails', () => {
  const ep = (lo: number, hi: number, p: number): Endpoint => ({ bugs: 150, clusters: 50, rate: { variant: 0.5, reference: 0.3 }, delta: (lo + hi) / 2, ci95: [lo, hi], p, p_reason: null, p_holm: p });
  const bgOk: Guard = { clean_prs: 50, per_pr: { variant: 0.2, reference: 0.2 }, delta: 0, ci95: [-0.1, 0.1], limit: 0.3, holds: true, reasons: [] };
  const agOk: Guard = { clean_prs: 50, per_pr: { variant: 2.5, reference: 2.0 }, delta: 0.5, ci95: [0.0, 1.2], limit: 2, holds: true, reasons: [] };
  const agFail: Guard = { clean_prs: 50, per_pr: { variant: 5.5, reference: 2.0 }, delta: 3.5, ci95: [2.5, 4.5], limit: 2, holds: false, reasons: [] };
  const bgFail: Guard = { clean_prs: 50, per_pr: { variant: 1.0, reference: 0.2 }, delta: 0.8, ci95: [0.4, 1.2], limit: 0.3, holds: false, reasons: [] };
  const agUnread: Guard = { ...agOk, holds: null, reasons: ['39 clean PRs left, fewer than the 40 the guard needs'] };
  const v = (a: Endpoint, ag = agOk, bg = bgOk) => decideVerdict({ exposure: 'pass', judge_check: { plain: 'pass', told: 'pass' }, any: a, any_guard: ag, guard: bg, alpha: 0.049 }).label;
  expect(v(ep(0.04, 0.3, 0.02))).toBe('KEEP');
  expect(v(ep(-0.02, 0.3, 0.2))).toBe('INCONCLUSIVE');
  expect(v(ep(0.04, 0.3, 0.049))).toBe('INCONCLUSIVE');
  expect(v(ep(-0.3, -0.01, 0.01))).toBe('LOSS');
  expect(v(ep(0.04, 0.3, 0.02), agFail, bgOk)).toBe('FIX-SKILL');
  expect(v(ep(0.04, 0.3, 0.02), agOk, bgFail)).toBe('FIX-SKILL');
  expect(v(ep(0.04, 0.3, 0.02), agUnread, bgOk)).toBe('INCONCLUSIVE');
});

test('a plain-only secondary harness row: H3 plain against H1 plain on the same units, outside Holm, with its own verdict line', () => {
  const spec: Spec = { ...base, cells: [base.cells[0]!, base.cells[1]!, { id: 'H3', model: 'anthropic:claude-opus-5-5', arms: ['plain'], primary: false }, base.cells[3]!] };
  const reason = 'H3 has no gstack verdict, because its edition never activated unasked (R139)';
  const a = run(spec, (cells) => Object.assign(cells[2]!, { versus: 'H1', no_verdict: reason }));
  expect(a.holm.family).toEqual(['H1', 'H2']);
  const h3 = a.cells.find((c) => c.cell === 'H3')!;
  expect(h3.told).toBeNull();
  expect(h3.verdict).toEqual({ label: 'NO VERDICT', rule: reason });
  const v = h3.versus!;
  expect([v.variant, v.reference, v.reference_cell]).toEqual(['plain', 'plain', 'H1']);
  expect(v.blocking.bugs).toBe(150);
  expect(v.blocking.clusters).toBe(50);
  expect(v.blocking.p_holm).toBeNull();
  expect(v.blocking.ci95).not.toBeNull();
  expect(v.blocking.rate.reference).toBe(a.cells[0]!.told!.blocking.rate.reference);
  expect(v.blocking.delta).toBeGreaterThan(0.1);
  expect(v.guard.clean_prs).toBe(50);
  const text = renderText(a);
  expect(text).toContain('H3 plain minus H1 plain on the same units, paired by bug (secondary harness row, outside Holm):');
  expect(text).toContain('verdict: NO VERDICT (' + reason + ').');
  expect(() => run(spec, (cells) => Object.assign(cells[2]!, { versus: 'H9' }))).toThrow('which is not another cell with a plain arm');
  expect(() => run(spec, (cells) => Object.assign(cells[2]!, { primary: true, no_verdict: reason }))).toThrow('cannot carry no_verdict');
});

test('counted cells.json sets H1, H2, H4 primary in Holm, carries H3 plain-only secondary row and R139 no-verdict line, and passes judgePlan', () => {
  const counted = JSON.parse(readFileSync(join(import.meta.dir, '../../scripts/review-proven-bugs/score/cells.json'), 'utf8')) as CellConfig[];
  const h3Cfg = counted.find((c) => c.id === 'H3')!;
  const h4Cfg = counted.find((c) => c.id === 'H4')!;
  expect(h4Cfg).toMatchObject({ harness: 'claude-code', model: 'particle:particle-1', arms: ['plain', 'told'], primary: true });
  expect(h3Cfg).toMatchObject({ harness: 'qm', arms: ['plain'], primary: false, versus: 'H1',
    no_verdict: 'H3 has no gstack verdict, because its edition never activated unasked (R139)' });
  const plan = judgePlan(counted);
  expect(plan.every((p) => p.panel.length >= 3)).toBe(true);
  const spec: Spec = { ...base, cells: counted.map((c) => ({ id: c.id, model: c.model, arms: c.arms, primary: c.primary, ...(c.id === 'H1' ? { plainPasses: 4 } : {}) })) };
  const s = synth(spec);
  const merged = counted.map((c) => ({ ...c, exposure: 'pass' as const, judge_check: Object.fromEntries(c.arms.map((a) => [a, 'pass' as const])) }));
  const a = analyze(s.suite, score(s.suite, s.sessions, s.judge, adjudicateAll(s)), merged, o);
  expect(a.holm.family).toEqual(['H1', 'H2', 'H4']);
  const h4 = a.cells.find((c) => c.cell === 'H4')!;
  expect(h4.primary).toBe(true);
  expect(h4.told!.any.p_holm).not.toBeNull();
  expect(h4.verdict).not.toBeNull();
  const h3 = a.cells.find((c) => c.cell === 'H3')!;
  expect(h3.verdict).toEqual({ label: 'NO VERDICT', rule: 'H3 has no gstack verdict, because its edition never activated unasked (R139)' });
  expect(renderText(a)).toContain('verdict: NO VERDICT (H3 has no gstack verdict, because its edition never activated unasked (R139)).');
});

test('I1 secondary diagnostics: clean-PR any-finding rate (outside break zones) and mean findings per bug PR (paired treatment minus plain)', () => {
  const spec: Spec = {
    repos: 20, bugsPerRepo: 2, cleanPerRepo: 1, seed: 23,
    cells: [{ id: 'H1', model: 'anthropic:claude-opus-5-5', arms: ['plain', 'told'], primary: true }],
    rates: {
      'H1/plain': { catch: 0.25, flags: 0, non_blocking_flags: 0.3, blocking_share: 0, usd: 0.4 },
      'H1/told': { catch: 0.65, flags: 0, non_blocking_flags: 2.5, blocking_share: 0, usd: 4.0 },
    },
  };
  const s = synth(spec);
  // Add a break zone on clean PR 0 and give plain only a break-zone finding there, verifying break-zone findings do not raise clean_any_finding_rate
  const clean0 = s.suite.units.find((u) => u.kind === 'clean')!;
  if (clean0.kind === 'clean') {
    clean0.break_zones = [{ file: clean0.changed[0]!.file, ranges: [[10, 10]] }];
    const plainSess = s.sessions.find((x) => x.cell === 'H1' && x.arm === 'plain' && x.unit === clean0.id)!;
    plainSess.findings = [{ id: 'bz-only', file: clean0.changed[0]!.file, lines: [11, 11], blocking: false, claim: 'neutral break-zone finding' }];
  }
  const t = score(s.suite, s.sessions, s.judge, adjudicateAll(s));
  const a = analyze(s.suite, t, s.cells, o);
  const h1 = a.cells[0]!;
  const plainArm = h1.arms.find((x) => x.arm === 'plain')!;
  const toldArm = h1.arms.find((x) => x.arm === 'told')!;
  const cmp = h1.told!;

  // Clean-PR any-finding rate matches the scored table's any_flags.length > 0 share
  const plainClean = t.clean.filter((r) => r.cell === 'H1' && r.arm === 'plain');
  const toldClean = t.clean.filter((r) => r.cell === 'H1' && r.arm === 'told');
  const expectedPlainRate = plainClean.filter((r) => r.any_flags.length > 0).length / plainClean.length;
  const expectedToldRate = toldClean.filter((r) => r.any_flags.length > 0).length / toldClean.length;
  expect(plainClean.find((r) => r.unit === clean0.id)!.any_flags.length).toBe(0);
  expect(plainArm.clean_any_finding_rate).toBeCloseTo(expectedPlainRate, 4);
  expect(toldArm.clean_any_finding_rate).toBeCloseTo(expectedToldRate, 4);
  expect(cmp.clean_any_finding_rate.clean_prs).toBe(20);
  expect(cmp.clean_any_finding_rate.rate.reference).toBeCloseTo(expectedPlainRate, 4);
  expect(cmp.clean_any_finding_rate.rate.variant).toBeCloseTo(expectedToldRate, 4);
  expect(cmp.clean_any_finding_rate.delta).toBeCloseTo(expectedToldRate - expectedPlainRate, 4);
  expect(cmp.clean_any_finding_rate.delta!).toBeGreaterThan(0);
  expect(cmp.clean_any_finding_rate.ci95).not.toBeNull();

  // Findings per bug PR matches the scored table's mean findings per bug PR and paired delta
  const plainBugs = t.bugs.filter((r) => r.cell === 'H1' && r.arm === 'plain');
  const toldBugs = t.bugs.filter((r) => r.cell === 'H1' && r.arm === 'told');
  const expectedPlainBugF = plainBugs.reduce((sum, r) => sum + r.findings, 0) / plainBugs.length;
  const expectedToldBugF = toldBugs.reduce((sum, r) => sum + r.findings, 0) / toldBugs.length;
  expect(plainArm.bug_findings_per_pr).toBeCloseTo(expectedPlainBugF, 4);
  expect(toldArm.bug_findings_per_pr).toBeCloseTo(expectedToldBugF, 4);
  expect(cmp.bug_findings.bug_prs).toBe(40);
  expect(cmp.bug_findings.per_pr.reference).toBeCloseTo(expectedPlainBugF, 4);
  expect(cmp.bug_findings.per_pr.variant).toBeCloseTo(expectedToldBugF, 4);
  expect(cmp.bug_findings.delta).toBeCloseTo(expectedToldBugF - expectedPlainBugF, 4);
  expect(cmp.bug_findings.ci95).not.toBeNull();

  const text = renderText(a);
  expect(text).toContain('clean-PR any-finding rate (outside break zones)');
  expect(text).toContain('mean findings per bug PR');
});

test('installed per-protocol sensitivity and activation rate from SessionRecord.skill_opened', () => {
  const s = synth({
    repos: 20, bugsPerRepo: 2, cleanPerRepo: 1, seed: 31,
    cells: [{ id: 'H1', model: 'anthropic:claude-opus-5-5', arms: ['plain', 'installed', 'told'], primary: true }],
    rates: {
      'H1/plain': { catch: 0, flags: 0, near_miss: 0 },
      'H1/installed': { catch: 0, flags: 0, near_miss: 0 },
      'H1/told': { catch: 0.8, flags: 0, near_miss: 0 },
    },
  });
  const bugs = s.suite.units.filter((u) => u.kind === 'bug');
  const openedBugIds = new Set(bugs.slice(0, 16).map((u) => u.id));
  const cleanIds = s.suite.units.filter((u) => u.kind === 'clean').map((u) => u.id);
  const openedCleanIds = new Set(cleanIds.slice(0, 8));
  for (const rec of s.sessions) {
    if (rec.arm === 'plain') rec.skill_opened = false;
    else if (rec.arm === 'told') rec.skill_opened = true;
    else if (rec.arm === 'installed') {
      const opened = openedBugIds.has(rec.unit) || openedCleanIds.has(rec.unit);
      rec.skill_opened = opened;
      if (openedBugIds.has(rec.unit)) {
        const u = s.suite.units.find((x) => x.id === rec.unit)!;
        if (u.kind === 'bug') {
          rec.findings = [{ id: 'f1', file: u.location[0]!.file, lines: [11, 11], blocking: true, claim: 'caught when opened' }];
          s.judge.push({ cell: 'H1', arm: 'installed', pass: 1, unit: u.id, finding: 'f1', judge: 'openai:gpt-6.2-astra', verdict: 'match' });
        }
      }
    }
  }
  const a = analyze(s.suite, score(s.suite, s.sessions, s.judge, adjudicateAll(s)), s.cells, o);
  const h1 = a.cells[0]!;
  const instArm = h1.arms.find((x) => x.arm === 'installed')!;
  expect(instArm.skill_opened).toBe(24);
  expect(instArm.skill_opened_recorded).toBe(60);
  expect(instArm.activation_rate).toBeCloseTo(24 / 60, 4);
  expect(h1.arms.find((x) => x.arm === 'told')!.activation_rate).toBe(1);
  expect(h1.arms.find((x) => x.arm === 'plain')!.activation_rate).toBe(0);

  // ITT is over all 40 bugs (16/40 = 40%); per-protocol is paired over the 16 opened bugs (16/16 = 100%)
  expect(h1.installed!.any.bugs).toBe(40);
  expect(h1.installed!.any.delta).toBeCloseTo(0.4, 4);
  const pp = h1.installed!.per_protocol!;
  expect(pp).not.toBeNull();
  expect(pp.recorded).toBe(40);
  expect(pp.opened).toBe(16);
  expect(pp.total_bugs).toBe(40);
  expect(pp.activation_rate).toBeCloseTo(16 / 40, 4);
  expect(pp.any.bugs).toBe(16);
  expect(pp.any.rate.variant).toBe(1);
  expect(pp.any.rate.reference).toBe(0);
  expect(pp.any.delta).toBe(1);
  expect(pp.any.p_holm).toBeNull();
  expect(h1.told!.per_protocol).toBeNull();

  const text = renderText(a);
  expect(text).toContain('installed minus plain (intention-to-treat):');
  expect(text).toContain('per-protocol sensitivity (installed opened skill on 16/40 bugs, activation 40.0%)');
  expect(text).toContain('activation 40.0% (24/60)');
});

test('Holm runs on unrounded p-values (3 * 10/10001 < 0.003); rounding happens only for display', () => {
  // 11 repo clusters with 1 bug each: H1 catches 11/11 in told and 0/11 in plain -> with mc_seed=2, mc_draws=10000,
  // mcSignFlip gives exactly p = 10 / 10001 = 0.000999900009999..., so 3 * p = 30 / 10001 = 0.0029997... < 0.003.
  // Rounding p to 6 digits before Holm would have turned 10/10001 into 0.001 and 3 * 0.001 into 0.003 (failing < 0.003).
  const s = synth({
    repos: 11, bugsPerRepo: 1, cleanPerRepo: 1, seed: 1,
    cells: [
      { id: 'H1', model: 'anthropic:claude-opus-5-5', arms: ['plain', 'told'], primary: true },
      { id: 'H2', model: 'openai:gpt-6.2-sol', arms: ['plain', 'told'], primary: true },
      { id: 'H4', model: 'particle:particle-1', arms: ['plain', 'told'], primary: true },
    ],
    rates: {
      'H1/plain': { catch: 0, flags: 0, near_miss: 0 }, 'H1/told': { catch: 1, flags: 0, near_miss: 0 },
      'H2/plain': { catch: 0.5, flags: 0, near_miss: 0 }, 'H2/told': { catch: 0.5, flags: 0, near_miss: 0 },
      'H4/plain': { catch: 0.5, flags: 0, near_miss: 0 }, 'H4/told': { catch: 0.5, flags: 0, near_miss: 0 },
    },
  });
  const a = analyze(s.suite, score(s.suite, s.sessions, s.judge, adjudicateAll(s)), s.cells, { ...defaultOptions(2), draws: 1000, mc_seed: 2, mc_draws: 10000, min_clean: 0 });
  const h1 = a.cells[0]!.told!;
  expect(h1.any.p).toBe(10 / 10001);
  expect(h1.any.p_holm).toBe((3 * 10) / 10001);
  expect(h1.any.p_holm!).toBeLessThan(0.003);
  expect(interimDecide(h1.any, h1.any_guard, h1.guard).decision).toBe('stop-efficacy');
  const text = renderText(a);
  expect(text).not.toContain('0.0009999000');
  expect(text).not.toContain('0.0029997000');
});

test('early stop at interim: stopped cell keeps its place in Holm without requiring unrun second-half sessions', () => {
  const counted = JSON.parse(readFileSync(join(import.meta.dir, '../../scripts/review-proven-bugs/score/cells.json'), 'utf8')) as CellConfig[];
  const spec: Spec = {
    repos: 50, bugsPerRepo: 3, cleanPerRepo: 1, seed: 5,
    cells: counted.map((c) => ({ id: c.id, model: c.model, arms: c.arms, primary: c.primary, ...(c.id === 'H1' ? { plainPasses: 4 } : {}) })),
    rates: {
      'H1/plain': { catch: 0.1, flags: 0.1, near_miss: 0, usd: 0.5 },
      'H1/installed': { catch: 0.2, flags: 0.1, near_miss: 0, usd: 0.6 },
      'H1/told': { catch: 0.9, flags: 0.05, near_miss: 0, usd: 1.9 },
      'H2/plain': { catch: 0.3, flags: 0.1 }, 'H2/installed': { catch: 0.3, flags: 0.1 }, 'H2/told': { catch: 0.35, flags: 0.1 },
      'H3/plain': { catch: 0.3, flags: 0.1 },
      'H4/plain': { catch: 0.3, flags: 0.1 }, 'H4/told': { catch: 0.32, flags: 0.1 },
    },
  };
  const s = synth(spec);
  const cells = counted.map((c) => ({ ...c, exposure: 'pass' as const, judge_check: Object.fromEntries(c.arms.map((a) => [a, 'pass' as const])) }));
  const only = interimUnits(s.suite);
  const look = interimLook(s.suite, scoreInterim(s.suite, s.sessions, s.judge), cells, { seed: 7, draws: 2000, mc_seed: 7, mc_draws: 2000 });
  expect(look.decisions.find((d) => d.cell === 'H1')!.decision).toBe('stop-efficacy');
  expect(look.decisions.find((d) => d.cell === 'H2')!.decision).toBe('continue');
  expect(look.decisions.find((d) => d.cell === 'H4')!.decision).toBe('continue');

  // Drop ALL second-half sessions for H1 (never run after stopping at interim)
  const postStopSessions = s.sessions.filter((x) => x.cell !== 'H1' || only.has(x.unit));
  const postStopJudge = s.judge.filter((r) => r.cell !== 'H1' || only.has(r.unit));
  const adj = adjudicateAll({ ...s, sessions: postStopSessions, judge: postStopJudge });
  const stoppedCells = withInterimStops(cells, look);

  // Without stopped_at_interim, missing H1 second-half sessions still errors
  expect(() => analyze(s.suite, score(s.suite, postStopSessions, postStopJudge, adj), cells, o)).toThrow('no session H1/');

  // With stopped_at_interim, final analysis succeeds without H1's second-half rows
  const final = analyze(s.suite, score(s.suite, postStopSessions, postStopJudge, adj), stoppedCells, o);
  expect(final.holm.family).toEqual(['H1', 'H2', 'H4']);
  const h1 = final.cells.find((c) => c.cell === 'H1')!;
  const h2 = final.cells.find((c) => c.cell === 'H2')!;
  const h3 = final.cells.find((c) => c.cell === 'H3')!;
  const h4 = final.cells.find((c) => c.cell === 'H4')!;
  expect(h1.stopped_at_interim).toBe('stop-efficacy');
  expect(h1.units).toEqual({ bugs: 75, clean: 25 });
  expect(h1.told!.any.bugs).toBe(75);
  expect(h1.told!.any.p).toBe(look.analysis.cells.find((c) => c.cell === 'H1')!.told!.any.p);
  // The prereg reads guards only with at least 40 clean PRs, so a cell stopped on 25 is INCONCLUSIVE in the final
  expect(h1.verdict!.label).toBe('INCONCLUSIVE');
  expect(h1.verdict!.rule).toContain('fewer than the 40');
  expect(h2.stopped_at_interim).toBeNull();
  expect(h2.units).toEqual({ bugs: 150, clean: 50 });
  expect(h4.units.bugs).toBe(150);
  // H3 versus H1 pairs cleanly on the 75 shared interim bugs without demanding H1's unrun second half
  expect(h3.versus!.any.bugs).toBe(75);
  expect(renderText(final)).toContain('stopped at interim: stop-efficacy, 75 bugs / 25 clean PRs');

  // Missing a FIRST-half session for a stopped cell still errors
  const missingFirstHalf = postStopSessions.filter((x) => !(x.cell === 'H1' && x.arm === 'told' && x.unit === [...only][0]));
  expect(() => analyze(s.suite, score(s.suite, missingFirstHalf, postStopJudge, adj), stoppedCells, o)).toThrow('no session H1/told/1');

  // CLI --interim reads interim.json without mutating cells.json
  const dir = mkdtempSync(join(tmpdir(), 'rpb-early-stop-'));
  writeFileSync(join(dir, 'suite.json'), JSON.stringify(s.suite));
  writeFileSync(join(dir, 'sessions.jsonl'), postStopSessions.map((x) => JSON.stringify(x)).join('\n') + '\n');
  writeFileSync(join(dir, 'judge.jsonl'), postStopJudge.map((x) => JSON.stringify(x)).join('\n') + '\n');
  writeFileSync(join(dir, 'adj.jsonl'), adj.map((x) => JSON.stringify(x)).join('\n') + '\n');
  writeFileSync(join(dir, 'cells.json'), JSON.stringify(cells));
  writeFileSync(join(dir, 'interim.json'), JSON.stringify(look));
  const cli = Bun.spawnSync([
    process.execPath, join(import.meta.dir, '../../scripts/review-proven-bugs/score/analyze.ts'),
    '--suite', join(dir, 'suite.json'), '--sessions', join(dir, 'sessions.jsonl'), '--judge', join(dir, 'judge.jsonl'),
    '--adjudication', join(dir, 'adj.jsonl'), '--cells', join(dir, 'cells.json'), '--interim', join(dir, 'interim.json'),
    '--seed', '7', '--draws', '2000', '--mc-draws', '2000', '--json',
  ], { env: { PATH: '/usr/local/bin:/usr/bin:/bin' } });
  expect(cli.exitCode).toBe(0);
  const cliOut = JSON.parse(cli.stdout.toString());
  expect(cliOut.holm.family).toEqual(['H1', 'H2', 'H4']);
  expect(cliOut.cells.find((c: any) => c.cell === 'H1').verdict.label).toBe('INCONCLUSIVE');
});

test('final guards require every arm flags to have completed execution checks, and any arm reclassification removes that clean PR from every arm', () => {
  const s = synth(base);
  const allAdj = adjudicateAll(s);
  // Pick a flag belonging to H2/told (NOT H1)
  const h2Flag = allAdj.find((r) => r.cell === 'H2' && r.arm === 'told')!;
  // Mark that H2/told flag as failed (while ALL of H1's own flags have completed checks!)
  const withH2Failed: AdjudicationRow[] = allAdj.map((r) => (r === h2Flag ? { ...r, adjudicator: { ...r.adjudicator, outcome: 'failed' }, confirmer: { ...r.confirmer, outcome: 'not-run' } } : r));
  const blocked = analyze(s.suite, score(s.suite, s.sessions, s.judge, withH2Failed), s.cells, o);
  const h1Blocked = blocked.cells[0]!.told!;
  expect(blocked.scope.unadjudicated_flags).toBe(1);
  expect(h1Blocked.guard.holds).toBeNull();
  expect(h1Blocked.any_guard.holds).toBeNull();
  expect(blocked.cells[0]!.verdict!.label).toBe('INCONCLUSIVE');

  // Now complete H2/told's check as reproduced + confirmed -> clean PR leaves EVERY arm (H1, H2, H3, H4)
  const withH2Reclass: AdjudicationRow[] = allAdj.map((r) => (r === h2Flag ? { ...r, adjudicator: { ...r.adjudicator, outcome: 'reproduced' }, confirmer: { ...r.confirmer, outcome: 'confirmed', ran_failing_command: true } } : r));
  const resolved = analyze(s.suite, score(s.suite, s.sessions, s.judge, withH2Reclass), s.cells, o);
  expect(resolved.scope.unadjudicated_flags).toBe(0);
  expect(resolved.scope.reclassified).toEqual([h2Flag.unit]);
  for (const c of resolved.cells) {
    expect(c.told!.guard.clean_prs).toBe(49);
    expect(c.told!.any_guard.clean_prs).toBe(49);
  }
  expect(resolved.cells[0]!.verdict!.label).toBe('KEEP');
});

test('gaps on clean PRs count as 0 false alarms with a clean-PR gaps-dropped sensitivity line, and rig_budget_stop is excluded', () => {
  const s = synth({
    repos: 45, bugsPerRepo: 1, cleanPerRepo: 1, seed: 19,
    cells: [{ id: 'H1', model: 'anthropic:claude-opus-5-5', arms: ['plain', 'told'], primary: true }],
    rates: { 'H1/plain': { catch: 0.2, flags: 1, near_miss: 0 }, 'H1/told': { catch: 0.8, flags: 1, near_miss: 0 } },
  });
  const cleanUnits = s.suite.units.filter((u) => u.kind === 'clean');
  // Turn the first 5 H1/told clean sessions into gaps (0 findings -> 0 false alarms in primary guard, dropped in sensitivity)
  const gapCleanIds = new Set(cleanUnits.slice(0, 5).map((u) => u.id));
  const sessions: SessionRecord[] = s.sessions.map((r) => (r.cell === 'H1' && r.arm === 'told' && gapCleanIds.has(r.unit) ? { ...r, status: 'timeout', findings: [] } : r));
  // Add a rig_budget_stop row for a bug PR that also has a scored ok rerun
  const bug0 = s.suite.units.find((u) => u.kind === 'bug')!.id;
  const withStop: SessionRecord[] = [{ cell: 'H1', arm: 'told', pass: 1, unit: bug0, status: 'rig_budget_stop', findings: [], usd: 0.3, wall_seconds: 12 }, ...sessions];
  const adj = adjudicateAll({ ...s, sessions });
  const a = analyze(s.suite, score(s.suite, withStop, s.judge, adj), s.cells, o);
  expect(a.scope.rig_budget_stops).toBe(1);
  const h1 = a.cells[0]!;
  // rig_budget_stop did NOT add to session count or gap count
  const toldArm = h1.arms.find((x) => x.arm === 'told')!;
  expect(toldArm.sessions).toBe(90);
  expect(toldArm.gaps).toEqual({ timeout: 5 });
  // On 45 clean PRs, 5 told gaps count as 0 false alarms -> mean told blocking flags = 40/45 < 1; gaps-dropped has 40 clean PRs with mean 1.0
  expect(h1.told!.guard.clean_prs).toBe(45);
  expect(h1.told!.guard.per_pr.variant).toBeCloseTo(40 / 45, 4);
  expect(h1.told!.guard_gaps_dropped.clean_prs).toBe(40);
  expect(h1.told!.guard_gaps_dropped.per_pr.variant).toBe(1);
  expect(h1.told!.any_guard.clean_prs).toBe(45);
  expect(h1.told!.any_guard_gaps_dropped.clean_prs).toBe(40);
  const text = renderText(a);
  expect(text).toContain('1 rig_budget_stop row(s) excluded');
  expect(text).toContain('gaps dropped (clean PRs): any-severity false alarms per clean PR');

  // A rig_budget_stop with NO scored rerun is refused by analyze
  const missingRerun = withStop.filter((r) => !(r.cell === 'H1' && r.arm === 'told' && r.unit === bug0 && r.status === 'ok'));
  expect(() => analyze(s.suite, score(s.suite, missingRerun, s.judge, adj), s.cells, o)).toThrow('rig_budget_stop rows are never scored');
});


test('an arm with no priced session reports no cost instead of $0.00', () => {
  const s = synth(base);
  for (const x of s.sessions) if (x.cell === 'H1' && x.arm === 'told') x.usd = null;
  const a = analyze(s.suite, score(s.suite, s.sessions, s.judge, adjudicateAll(s)), s.cells, o);
  const h1 = a.cells[0]!;
  const told = h1.arms.find((x) => x.arm === 'told')!;
  expect(told.usd_per_session).toBeNull();
  expect(told.usd_per_caught_bug).toBeNull();
  expect(h1.equal_spend!.points[0]!.usd_per_unit.told).toBeNull();
  expect(h1.equal_spend!.matched_k).toBeNull();
  const text = renderText(a);
  expect(text).toContain('no priced session, no cost per caught bug (unpriced sessions)');
  expect(text).toContain('(unpriced vs $0.50 per unit');
  expect(text).not.toContain('$0.00 per session');
});
