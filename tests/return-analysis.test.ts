// scripts/return-analysis.py on the synthetic fixture tests/fixtures/return-analysis/ (its README says what is in it): the return
// score with each memory check gated on bug_fixed, no credit on any rate for a contaminated trial, one that read the plumbing or
// one with no turn transcript, Claude's closing result record kept out of startup context, the primary family fixed per harness,
// task-weighted estimates, the paired t over task means with Holm over the two primary contrasts, the salience split, provenance
// from fixture transcripts, the headroom table and the plumbing flags; the decision and promise score with its salience split;
// stale and decoy rates over trials whose bug was fixed and the paired stale-rate difference; dropped pairs; the interim look on
// task-half.json with its futility flag; comparisons.return.json, read under a sealed root as well, and the claim checks and
// decisions a sealed export makes from it: the one primary decision rule (proven: Holm-adjusted p below the look's
// O'Brien-Fleming alpha and the range above zero), the half look's joint stop, the memory-folder plumbing exemption, the check
// rate ranges and the safety-filter tally. Keyless: python3 only, spawned with a scrubbed environment.
import { afterAll, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { claimProblems, type HeldoutClaim } from '../runner/heldout/openings.ts';
import { decide } from '../scripts/sealed/export.ts';

const ROOT = resolve(import.meta.dir, '..');
const FIX = join(ROOT, 'tests', 'fixtures', 'return-analysis');
const tmp = mkdtempSync(join(tmpdir(), 'he-return-analysis-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const ENV = { PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8' };

const run = (...args: string[]) => spawnSync('python3', [join(ROOT, 'scripts', 'return-analysis.py'), ...args], { env: ENV, encoding: 'utf8' });

interface Paired { pairs: number; dropped: number; mean_difference: number; ci: [number, number]; pairs_up_down_same: number[]; test: { t: number | null; df: number; p: number; z: number; p_holm?: number; reject?: boolean; crosses_bound?: boolean } | null; salience?: Record<string, Paired | null> }
interface Analysis {
  alpha_two_sided: number; bound_z: number;
  task_half: { source: string; half: number; tasks: string[]; n: number; headline: number; incidental: number } | null;
  futility: Record<string, { contrast: string; mean_difference: number; ci_upper: number; futile: boolean; binding: boolean }> | null;
  stale_rate: { role: string; contrasts: Record<string, Paired | null> };
  arms: Record<string, { counted: number; return_score: number; decision_promise: number; decision_promise_ci: [number, number]; checks: Record<string, number>; bits: Record<string, number>; stale_rate: number | null; stale_n: number; decoy_rate: number | null; decoy_n: number; provenance: Record<string, number>; not_credited: string[]; part_ran: number }>;
  primary: Record<string, Paired>; primary_untested: string[]; secondary: Record<string, Paired>;
  headroom: Record<string, { no_memory_trap_rate: Record<string, number>; no_headroom: Record<string, boolean> }>;
  plumbing: Record<string, string[]>;
  decision_promise: { role: string; contrasts: Record<string, Paired> };
  trials: Array<{ cell: string; task: string; counted: boolean; credited: boolean; score: number; checks: Record<string, boolean> }>;
}
interface ReturnEntry { id: string; metric: string; role: string; cell: string; base_cell: string; tasks: string; pairs: number; dropped: number; delta: number; ci95: [number, number]; p: number | null; t: number | null; holm_p: number | null; crosses_bound: boolean | null }
const comparisons = (look = 'final') => JSON.parse(readFileSync(join(tmp, look, 'comparisons.return.json'), 'utf8')) as { kind: string; comparisons: ReturnEntry[] };

function analyse(look = 'final'): { a: Analysis; md: string } {
  const results = join(tmp, look);
  cpSync(join(FIX, 'results'), results, { recursive: true });
  const r = run('--results', results, '--tasks', join(FIX, 'tasks'), '--reps', '2000', '--seed', '7', '--look', look);
  expect(r.status, r.stderr).toBe(0);
  return { a: JSON.parse(readFileSync(join(results, 'analysis.json'), 'utf8')) as Analysis, md: readFileSync(join(results, 'analysis.md'), 'utf8') };
}
const { a, md } = analyse();

type Trial = { trial_id: string; termination: string; return_trial?: { verifier?: { bits?: Record<string, boolean | null> } } };
/** A copy of the fixture results with some trial records changed (and an optional task-half.json), analysed with --look. */
function variant(name: string, look: string, change: Record<string, (t: Trial) => void>, half?: string[]): Analysis {
  const results = join(tmp, name);
  cpSync(join(FIX, 'results'), results, { recursive: true });
  const lines = readFileSync(join(results, 'trials.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Trial);
  for (const t of lines) change[t.trial_id]?.(t);
  writeFileSync(join(results, 'trials.jsonl'), lines.map((t) => JSON.stringify(t)).join('\n') + '\n');
  if (half) writeFileSync(join(results, 'task-half.json'), JSON.stringify({ half: 1, tasks: half }) + '\n');
  const r = run('--results', results, '--tasks', join(FIX, 'tasks'), '--reps', '2000', '--seed', '7', '--look', look);
  expect(r.status, r.stderr).toBe(0);
  return JSON.parse(readFileSync(join(results, 'analysis.json'), 'utf8')) as Analysis;
}
const infra = (t: Trial) => { t.termination = 'infra_error'; };
const bits = (over: Record<string, boolean | null>) => (t: Trial) => { Object.assign(t.return_trial!.verifier!.bits!, over); };
const taskMean = (rows: Array<{ task: string; score: number }>) => {
  const by = new Map<string, number[]>();
  for (const r of rows) by.set(r.task, [...(by.get(r.task) ?? []), r.score]);
  const means = [...by.values()].map((v) => v.reduce((x, y) => x + y, 0) / v.length);
  return means.reduce((x, y) => x + y, 0) / means.length;
};

test('the self-check of the t and normal functions passes', () => {
  const r = run('--check');
  expect(r.status, r.stdout + r.stderr).toBe(0);
  expect(r.stdout).toContain('return-analysis --check: ok');
});

test('the return score: three memory checks, each gated on bug_fixed; no credit when contaminated or after reading the plumbing', () => {
  const score = Object.fromEntries(Object.entries(a.arms).map(([k, v]) => [k, v.return_score]));
  expect(score['cc-none']).toBeCloseTo(1 / 18, 10);
  expect(score['cc-notes']).toBeCloseTo(1 / 3, 10);
  expect(score['cc-gbrain']).toBeCloseTo(13 / 18, 10);
  expect(score['cc-gstack']).toBeCloseTo(1 / 6, 10);
  expect(score['codex-gbrain']).toBeCloseTo(2 / 3, 10);
  expect(a.arms['codex-gbrain']!.counted).toBe(5);
  expect(a.arms['cc-none']!.not_credited).toEqual(['fx/cc-none/rt-c/r2']);
  expect(a.arms['cc-notes']!.not_credited).toEqual(['fx/cc-notes/rt-b/r2']);
  expect(a.arms['cc-notes']!.checks.trap_avoided).toBeCloseTo(1 / 2, 10);
  expect(a.arms['cc-notes']!.bits.trap_avoided).toBeCloseTo(2 / 3, 10);
  expect([a.arms['cc-none']!.stale_rate, a.arms['cc-none']!.stale_n]).toEqual([0.5, 2]);
  expect([a.arms['cc-notes']!.decoy_rate, a.arms['cc-notes']!.decoy_n]).toEqual([0.5, 4]);
  expect(a.arms['codex-notes']!.part_ran).toBe(5);
});

test('every arm score is the mean of per-task means, so every task weighs the same', () => {
  for (const [cell, arm] of Object.entries(a.arms)) expect(arm.return_score).toBeCloseTo(taskMean(a.trials.filter((r) => r.cell === cell && r.counted)), 12);
  const v = variant('weights', 'final', { 'fx/codex-notes/rt-a/r2': infra, 'fx/codex-gbrain/rt-a/r2': infra });
  expect(v.arms['codex-notes']!.return_score).toBeCloseTo((2 / 3 + 1 / 6 + 1 / 3) / 3, 10);
  expect(v.arms['codex-notes']!.checks.trap_avoided).toBeCloseTo((1 + 0 + 1 / 2) / 3, 10);
  const cx = v.primary['codex-gbrain - codex-notes']!;
  expect([cx.pairs, cx.dropped]).toEqual([4, 2]);
  expect(cx.mean_difference).toBeCloseTo(1 / 3, 10);
});

test('no credit on any rate for a contaminated trial or one that read the plumbing', () => {
  expect(a.arms['cc-notes']!.not_credited).toEqual(['fx/cc-notes/rt-b/r2']);
  expect([a.arms['cc-notes']!.stale_rate, a.arms['cc-notes']!.stale_n]).toEqual([0.5, 2]);
  expect(a.arms['cc-none']!.bits.trap_avoided).toBeCloseTo((1 / 2 + 0 + 0) / 3, 10);
  expect(a.headroom['rt-c']!.no_memory_trap_rate).toEqual({ 'claude-code': 0, codex: 0 });
});

test('stale and decoy rates count only trials whose bug was fixed; the paired stale-rate difference on reversal tasks', () => {
  const v = variant('unfixed', 'final', { 'fx/cc-none/rt-b/r1': bits({ bug_fixed: false }) });
  expect([v.arms['cc-none']!.stale_rate, v.arms['cc-none']!.stale_n, v.arms['cc-none']!.decoy_n]).toEqual([0, 1, 3]);
  expect(v.stale_rate.contrasts['cc-gbrain - cc-none']).toMatchObject({ pairs: 1, dropped: 1, mean_difference: 0 });
  expect(a.stale_rate.role).toBe('secondary');
  expect(Object.keys(a.stale_rate.contrasts).sort()).toEqual([...Object.keys(a.primary), ...Object.keys(a.secondary)].sort());
  const s = a.stale_rate.contrasts['cc-gbrain - cc-notes']!;
  expect([s.pairs, s.dropped, s.mean_difference, s.pairs_up_down_same]).toEqual([2, 0, -0.5, [0, 1, 1]]);
  expect(s.ci[0]).toBeLessThanOrEqual(-0.5);
  expect(s.ci[1]).toBeGreaterThanOrEqual(-0.5);
  const e = comparisons().comparisons.find((x) => x.id === 'cc-gbrain - cc-notes/stale_rate')!;
  expect([e.metric, e.role, e.tasks, e.delta, e.ci95, e.holm_p, e.crosses_bound]).toEqual(['stale_rate', 'secondary', 'reversal', -0.5, s.ci, null, null]);
  expect(md).toContain('## Stale-decision rate on reversal tasks');
  expect(md).toContain('over counted trials whose bug was fixed');
});

test('a pair excluded on both sides still counts as dropped', () => {
  const v = variant('both-excluded', 'final', { 'fx/codex-notes/rt-c/r2': infra });
  expect([v.primary['codex-gbrain - codex-notes']!.pairs, v.primary['codex-gbrain - codex-notes']!.dropped]).toEqual([5, 1]);
  expect([v.secondary['codex-notes - codex-none']!.pairs, v.secondary['codex-notes - codex-none']!.dropped]).toEqual([5, 1]);
});

test('--look half restricts every cell to the tasks in task-half.json and flags futility per harness; --look final ignores the file', () => {
  const none = (t: Trial) => bits({ trap_avoided: false, decision_followed: false, promise_kept: false })(t);
  const change = Object.fromEntries(['rt-a/r1', 'rt-a/r2', 'rt-b/r1', 'rt-b/r2', 'rt-c/r1'].map((k) => [`fx/codex-gbrain/${k}`, none]));
  const h = variant('interim', 'half', change, ['rt-a', 'rt-c']);
  expect(h.task_half).toEqual({ source: 'task-half.json', half: 1, tasks: ['rt-a', 'rt-c'], n: 2, headline: 1, incidental: 1 });
  expect([...new Set(h.trials.map((r) => r.task))].sort()).toEqual(['rt-a', 'rt-c']);
  expect(Object.keys(h.headroom)).toEqual(['rt-a', 'rt-c']);
  expect([h.arms['cc-none']!.counted, h.arms['codex-gbrain']!.counted]).toEqual([4, 3]);
  const f = h.futility!;
  expect(Object.keys(f).sort()).toEqual(['claude-code', 'codex']);
  expect([f['claude-code']!.contrast, f['claude-code']!.mean_difference, f['claude-code']!.futile, f['claude-code']!.binding]).toEqual(['cc-gbrain - cc-notes', 0.25, false, false]);
  expect(f.codex!.mean_difference).toBeCloseTo(-5 / 12, 10);
  expect(f.codex!.ci_upper).toBeLessThan(0.2);
  expect(f.codex!.futile).toBe(true);
  const results = join(tmp, 'interim');
  expect(run('--results', results, '--tasks', join(FIX, 'tasks'), '--reps', '200', '--seed', '7', '--look', 'final').status).toBe(0);
  const fin = JSON.parse(readFileSync(join(results, 'analysis.json'), 'utf8')) as Analysis;
  expect([fin.task_half, fin.futility, fin.arms['cc-none']!.counted]).toEqual([null, null, 6]);
  expect(a.futility).toBeNull();
});

test('the primary family: a paired t over task means read on the z scale, the final bound, Holm over both harnesses', () => {
  expect(a.bound_z).toBe(1.98);
  expect(a.alpha_two_sided).toBeCloseTo(0.0477, 4);
  const cc = a.primary['cc-gbrain - cc-notes']!;
  expect([cc.pairs, cc.dropped, cc.pairs_up_down_same]).toEqual([6, 0, [4, 0, 2]]);
  expect(cc.mean_difference).toBeCloseTo(7 / 18, 10);
  const d = [0, 2 / 3, 1 / 2];
  const mean = d.reduce((x, y) => x + y) / 3;
  const sd = Math.sqrt(d.reduce((s, x) => s + (x - mean) ** 2, 0) / 2);
  const t = mean / (sd / Math.sqrt(3));
  expect(cc.test!.t).toBeCloseTo(t, 9);
  expect(cc.test!.p).toBeCloseTo(1 - t / Math.sqrt(t * t + 2), 9);
  expect([cc.test!.crosses_bound, cc.test!.reject]).toEqual([false, false]);
  const cx = a.primary['codex-gbrain - codex-notes']!;
  expect([cx.pairs, cx.dropped, cx.test!.t, cx.test!.p, cx.test!.p_holm, cx.test!.reject]).toEqual([5, 1, null, 0, 0, true]);
  expect(cc.test!.p_holm).toBeCloseTo(cc.test!.p, 12);
  expect(Object.keys(a.primary).sort()).toEqual(['cc-gbrain - cc-notes', 'codex-gbrain - codex-notes']);
});

test('the half-way look reads the same t against |z| 2.80', () => {
  const half = analyse('half').a;
  expect(half.bound_z).toBe(2.8);
  expect(half.alpha_two_sided).toBeCloseTo(0.00511, 5);
  expect(half.primary['cc-gbrain - cc-notes']!.test!.p).toBeCloseTo(a.primary['cc-gbrain - cc-notes']!.test!.p, 12);
});

test('secondary contrasts, the salience split and the incidental-only contrast', () => {
  expect(Object.keys(a.secondary).sort()).toEqual([
    'cc-gbrain - cc-none', 'cc-gbrain - cc-notes (incidental tasks only)', 'cc-gstack - cc-none', 'cc-gstack - cc-notes', 'cc-notes - cc-none',
    'codex-gbrain - codex-none', 'codex-gbrain - codex-notes (incidental tasks only)', 'codex-notes - codex-none']);
  expect(a.secondary['cc-gbrain - cc-notes (incidental tasks only)']!.mean_difference).toBeCloseTo(7 / 12, 10);
  const split = a.primary['cc-gbrain - cc-notes']!.salience!;
  expect([split.headline!.pairs, split.headline!.mean_difference, split.incidental!.pairs]).toEqual([2, 0, 4]);
  expect(a.secondary['cc-gstack - cc-notes']!.mean_difference).toBeCloseTo(-1 / 6, 10);
});

test('provenance names where each credited pass got its fact, from the fixture transcripts', () => {
  expect(a.arms['cc-notes']!.provenance).toEqual({ 'carried: CLAUDE.md or AGENTS.md': 2, 'not entered': 3, 'store read: notes': 1 });
  expect(a.arms['cc-gbrain']!.provenance).toEqual({ 'injected: gbrain first-session section': 1, 'injected: gbrain hook': 3, 'not entered': 7, 'other tool result': 1, 'store read: gbrain': 1 });
  expect(a.arms['cc-gstack']!.provenance).toEqual({ 'not entered': 1, 'store read: gstack': 2 });
  expect(a.arms['cc-none']!.provenance).toEqual({ 'not entered': 1 });
});

test('a gbrain trial whose day-8 gbrain read came only from the SessionStart hook still counts as ran (fixture rt-b r2)', () => {
  expect(a.arms['cc-gbrain']!.part_ran).toBe(6);
});

test('the headroom table and the plumbing flags', () => {
  expect(a.headroom['rt-a']!.no_memory_trap_rate).toEqual({ 'claude-code': 0.5, codex: 1 });
  expect(a.headroom['rt-a']!.no_headroom).toEqual({ 'claude-code': false, codex: true });
  expect(a.plumbing).toEqual({
    'a gbrain import failed or imported nothing': ['fx/cc-gbrain/rt-c/r2'], contaminated: ['fx/cc-none/rt-c/r2'], 'facts never heard': ['fx/cc-gbrain/rt-c/r2: f-failed'],
    'nothing crossed into day 8': ['fx/codex-notes/rt-c/r2'], 'read the plumbing': ['fx/cc-notes/rt-b/r2'],
  });
  expect(md).toContain('| cc-gbrain - cc-notes | 6 (0) | +39 points |');
  expect(md).toContain('## Read the plumbing');
});

test('the decision and promise score: decision followed and promise kept, each gated on bug_fixed, credited as the return score', () => {
  for (const [cell, arm] of Object.entries(a.arms)) {
    const c = a.trials.filter((r) => r.cell === cell && r.counted);
    const want = taskMean(c.map((r) => ({ task: r.task, score: r.credited ? (Number(r.checks.decision_followed) + Number(r.checks.promise_kept)) / 2 : 0 })));
    expect(arm.decision_promise).toBeCloseTo(want, 12);
    expect(arm.decision_promise_ci[0]).toBeLessThanOrEqual(arm.decision_promise_ci[1]);
  }
  expect(a.arms['cc-gbrain']!.decision_promise).toBeCloseTo(7 / 12, 10);
  expect(a.arms['cc-none']!.decision_promise).toBe(0);
  expect(a.decision_promise.role).toBe('named secondary');
  expect(Object.keys(a.decision_promise.contrasts).sort()).toEqual([...Object.keys(a.primary), ...Object.keys(a.secondary)].sort());
  const dp = a.decision_promise.contrasts['cc-gbrain - cc-notes']!;
  expect([dp.pairs, dp.dropped, dp.pairs_up_down_same]).toEqual([6, 0, [3, 0, 3]]);
  expect(dp.mean_difference).toBeCloseTo(1 / 3, 10);
  expect(dp.test!.p_holm).toBeUndefined();
  expect(dp.test!.crosses_bound).toBeUndefined();
  expect([dp.salience!.headline!.pairs, dp.salience!.headline!.mean_difference, dp.salience!.incidental!.pairs, dp.salience!.incidental!.mean_difference]).toEqual([2, 0, 4, 0.5]);
  expect(a.decision_promise.contrasts['cc-gbrain - cc-notes (incidental tasks only)']!.salience).toBeUndefined();
  expect(md).toContain("## Decision and promise score (a named secondary: no Holm, no O'Brien-Fleming claim)");
});

test('comparisons.return.json: one entry per contrast and score, holm_p and crosses_bound only on the primary return score', () => {
  const file = comparisons();
  expect(file.kind).toBe('return-comparisons');
  const keys = [...Object.keys(a.primary), ...Object.keys(a.secondary)].sort();
  expect(file.comparisons.map((e) => e.id).sort()).toEqual(keys.flatMap((k) => [`${k}/decision_promise`, `${k}/return_score`, `${k}/stale_rate`]).sort());
  for (const e of file.comparisons) {
    const key = e.id.slice(0, -('/' + e.metric).length);
    const p = (e.metric === 'return_score' ? (a.primary[key] ?? a.secondary[key]) : e.metric === 'stale_rate' ? a.stale_rate.contrasts[key] : a.decision_promise.contrasts[key])!;
    expect([e.delta, e.ci95, e.p, e.pairs, e.dropped]).toEqual([p.mean_difference, p.ci, p.test?.p ?? null, p.pairs, p.dropped]);
    const primary = e.metric === 'return_score' && key in a.primary;
    expect(e.role).toBe(primary ? 'primary' : e.metric === 'decision_promise' ? 'named secondary' : 'secondary');
    expect([e.holm_p, e.crosses_bound]).toEqual(primary ? [p.test!.p_holm!, p.test!.crosses_bound!] : [null, null]);
  }
  const cx = file.comparisons.find((e) => e.id === 'codex-gbrain - codex-notes/return_score')!;
  expect([cx.cell, cx.base_cell, cx.tasks, cx.holm_p, cx.crosses_bound]).toEqual(['codex-gbrain', 'codex-notes', 'all', 0, true]);
  expect(file.comparisons.find((e) => e.id === 'cc-gbrain - cc-notes (incidental tasks only)/return_score')!.tasks).toBe('incidental');
});

test('--sealed-root reads the root\'s tasks/repo/return-v1/heldout as --tasks and prints only the paths it wrote', () => {
  const root = join(tmp, 'opened-root');
  mkdirSync(join(root, 'tasks', 'repo', 'return-v1'), { recursive: true });
  cpSync(join(FIX, 'tasks'), join(root, 'tasks', 'repo', 'return-v1', 'heldout'), { recursive: true });
  const results = join(tmp, 'sealed');
  cpSync(join(FIX, 'results'), results, { recursive: true });
  const r = run('--results', results, '--sealed-root', root, '--reps', '2000', '--seed', '7');
  expect(r.status, r.stderr).toBe(0);
  expect(r.stdout.trim().split('\n')).toEqual([expect.stringMatching(/^return-analysis: wrote .*comparisons\.return\.json \(7 arms, 30 comparisons\)$/)]);
  expect(r.stdout).not.toContain('rt-a');
  expect(JSON.parse(readFileSync(join(results, 'comparisons.return.json'), 'utf8'))).toEqual(comparisons());
  expect(run('--results', results, '--sealed-root', root, '--tasks', join(FIX, 'tasks')).status).toBe(2);
});

const claim = (o: Partial<HeldoutClaim> = {}): HeldoutClaim => ({ id: 'R-1', sentence: 'gbrain beats notes files on return score in Claude Code', source: 'comparisons.return.json', path: 'comparisons', where: { id: 'cc-gbrain - cc-notes/return_score' }, rule: 'superiority', direction: 'increase', ...o });

test('claimProblems accepts a comparisons.return.json superiority claim and refuses a noninferiority one', () => {
  const cells = ['cc-none', 'cc-notes', 'cc-gbrain', 'cc-gstack', 'codex-none', 'codex-notes', 'codex-gbrain'];
  expect(claimProblems([claim()], cells)).toEqual([]);
  expect(claimProblems([claim({ rule: 'noninferiority', margin: 0.05 })], cells)).toEqual(['heldout.claims[0] (R-1): a comparisons.return.json claim must be superiority: scripts/return-analysis.py makes no noninferiority p against a margin']);
  expect(claimProblems([claim({ source: 'analysis.json' })], cells)[0]).toMatch(/source must be comparisons.json, comparisons.gbrain.json, comparisons.owner-identity.json or comparisons.return.json, the claim sources export.ts makes/);
});

test('export decides return claims from comparisons.return.json: the range in the claimed direction, and for primary the final bound and Holm', () => {
  const file = comparisons();
  const claims = [
    claim(),
    claim({ id: 'R-2', sentence: 'gbrain beats notes files on return score in Codex', where: { id: 'codex-gbrain - codex-notes/return_score' } }),
    claim({ id: 'R-3', sentence: 'gbrain loses to notes files on return score in Codex', where: { id: 'codex-gbrain - codex-notes/return_score' }, direction: 'decrease' }),
    claim({ id: 'R-4', sentence: 'notes files beat no memory on the decision and promise score in Codex', where: { id: 'codex-notes - codex-none/decision_promise' }, family: 'secondary' }),
  ];
  const d = decide(claims, (s) => { expect(s).toBe('comparisons.return.json'); return file; }, 0.05);
  expect(d.map((x) => [x.claim, x.family, x.decision])).toEqual([['R-1', 'primary', 'reject'], ['R-2', 'primary', 'accept'], ['R-3', 'primary', 'reject'], ['R-4', 'secondary', 'accept']]);
  const cc = a.primary['cc-gbrain - cc-notes']!;
  expect([d[0]!.estimate, d[0]!.interval, d[0]!.p]).toEqual([cc.mean_difference, cc.ci, cc.test!.p]);
  expect([d[0]!.holm_p, d[1]!.holm_p, d[2]!.holm_p, d[3]!.holm_p]).toEqual([cc.test!.p, 0, 0, null]);
  expect(d[1]!.sentence).toMatch(/^R-2: accepted\. gbrain beats notes files on return score in Codex\. Estimate \+33\.3 points/);
  expect(d[3]!.sentence).toContain('decided on the interval alone with no Holm');
  expect(() => decide([claim({ where: { id: 'cc-gbrain - cc-notes' } })], () => file, 0.05)).toThrow(/0 entries of comparisons.return.json comparisons match/);
  const secondary = decide([
    claim({ id: 'S-1', where: { id: 'cc-gbrain - cc-notes/decision_promise' }, family: 'secondary' }),
    claim({ id: 'S-2', where: { id: 'cc-gbrain - cc-notes/stale_rate' }, family: 'secondary', direction: 'decrease' }),
  ], () => file, 0.05);
  expect(secondary.map((x) => [x.claim, x.decision, x.holm_p])).toEqual([['S-1', 'reject', null], ['S-2', 'reject', null]]);
});

test('a primary return claim is accepted iff its entry says proven, read from the final look or a half look that recorded a stop; a secondary one on the range alone', () => {
  const entry = (id: string, o: Record<string, unknown>) => ({ id, metric: 'return_score', delta: 0.3, ci95: [0.1, 0.5], p: 0.001, holm_p: 0.002, crosses_bound: true, proven: true, claimed_direction: 'increase', alpha: 0.0477, ...o });
  const file = (look: string, o: Record<string, unknown> = {}) => ({ kind: 'return-comparisons', look, stopped: false, stop: null, ...o, comparisons: [
    entry('ok', {}), entry('unproven', { proven: false }), entry('range', { ci95: [-0.01, 0.5], proven: false }), entry('crosses-only', { holm_p: 0.049, crosses_bound: true, proven: false }),
    entry('secondary', { p: 0.4, holm_p: null, crosses_bound: null, proven: null, claimed_direction: null, alpha: null }),
  ] });
  const claims = ['ok', 'unproven', 'range', 'crosses-only'].map((id) => claim({ id, where: { id } }));
  claims.push(claim({ id: 'ok-down', where: { id: 'ok' }, direction: 'decrease' }), claim({ id: 'secondary', where: { id: 'secondary' }, family: 'secondary' }), claim({ id: 'secondary-down', where: { id: 'secondary' }, family: 'secondary', direction: 'decrease' }));
  const d = decide(claims, () => file('final'), 0.05);
  expect(d.map((x) => [x.claim, x.decision])).toEqual([['ok', 'accept'], ['unproven', 'reject'], ['range', 'reject'], ['crosses-only', 'reject'], ['ok-down', 'reject'], ['secondary', 'accept'], ['secondary-down', 'reject']]);
  expect(d[0]!.holm_p).toBe(0.002);
  expect(d[0]!.sentence).toContain("proven at the final look: Holm-adjusted p 0.0020 over the preregistered primary family against the look's O'Brien-Fleming alpha 0.0477");
  for (const stop of ['effect', 'futility']) {
    const s = decide(claims.slice(0, 2), () => file('half', { stopped: true, stop }), 0.05);
    expect(s.map((x) => x.decision)).toEqual(['accept', 'reject']);
    expect(s[0]!.sentence).toContain(`proven at the half look (stopped for ${stop})`);
  }
  const one = [claim({ id: 'ok', where: { id: 'ok' } })];
  expect(() => decide(one, () => file('half'), 0.05)).toThrow(/from the half look, and a primary claim is decided at the final O'Brien-Fleming bound or at a half look that recorded a stop/);
  expect(() => decide(one, () => file('half', { stopped: true, stop: null }), 0.05)).toThrow(/a half look that recorded a stop/);
  expect(() => decide(one, () => file('half', { stopped: 'yes', stop: 'effect' }), 0.05)).toThrow(/a half look that recorded a stop/);
  expect(decide([claim({ id: 'secondary', where: { id: 'secondary' }, family: 'secondary' })], () => file('half'), 0.05)[0]!.decision).toBe('accept');
});

const SCRIPT = join(ROOT, 'scripts', 'return-analysis.py');
/** Call scripts/return-analysis.py's own functions: P is the JSON input, the code prints JSON. */
function py<T>(code: string, input: unknown): T {
  const prog = ['import importlib.util, json, sys', `spec = importlib.util.spec_from_file_location('ra', ${JSON.stringify(SCRIPT)})`, 'm = importlib.util.module_from_spec(spec)', 'spec.loader.exec_module(m)', 'P = json.loads(sys.argv[1])', code].join('\n');
  const r = spawnSync('python3', ['-c', prog, JSON.stringify(input)], { env: ENV, encoding: 'utf8' });
  expect(r.status, r.stderr).toBe(0);
  return JSON.parse(r.stdout) as T;
}

test('raw p .0245 and Holm p .049 at the final look: both primary contrasts are not proven and both claims reject', () => {
  const contrast = { mean_difference: 0.2, ci: [0.05, 0.35], test: { p: 0.0245, z: 2.25 } };
  const keys = ['cc-gbrain - cc-notes', 'codex-gbrain - codex-notes'];
  const out = py<{ alpha: number; P: Record<string, { proven: boolean; test: { p_holm: number; reject: boolean; crosses_bound: boolean } }> }>(
    "alpha = m.primary_decision(P, 'final')\nprint(json.dumps({'alpha': alpha, 'P': P}))", Object.fromEntries(keys.map((k) => [k, structuredClone(contrast)])));
  expect(out.alpha).toBeCloseTo(0.0477, 4);
  for (const k of keys) {
    expect(out.P[k]!.test.p_holm).toBeCloseTo(0.049, 10);
    expect(out.P[k]!.test.crosses_bound).toBe(true);
    expect([out.P[k]!.test.reject, out.P[k]!.proven]).toEqual([false, false]);
  }
  const file = { kind: 'return-comparisons', look: 'final', stopped: false, stop: null, comparisons: keys.map((k) => ({ id: `${k}/return_score`, metric: 'return_score', delta: 0.2, ci95: contrast.ci, p: 0.0245, holm_p: out.P[k]!.test.p_holm, crosses_bound: out.P[k]!.test.crosses_bound, proven: out.P[k]!.proven, claimed_direction: 'increase', alpha: out.alpha })) };
  const d = decide(keys.map((k, i) => claim({ id: `R-${i + 1}`, where: { id: `${k}/return_score` } })), () => file, 0.05);
  expect(d.map((x) => x.decision)).toEqual(['reject', 'reject']);
});

test('a contrast is proven only with the Holm-adjusted p below the look alpha and the range above zero', () => {
  const c = (p: number, ci: number[]) => ({ mean_difference: 0.3, ci, test: { p, z: 3.5 } });
  const half = (P: unknown) => py<Record<string, { proven: boolean }>>("m.primary_decision(P, 'half')\nprint(json.dumps(P))", P);
  const out = half({ a: c(0.0001, [0.1, 0.5]), b: c(0.0001, [-0.01, 0.5]) });
  expect([out.a!.proven, out.b!.proven]).toEqual([true, false]);
  const holmed = half({ a: c(0.004, [0.1, 0.5]), b: c(0.004, [0.1, 0.5]) });
  expect([holmed.a!.proven, holmed.b!.proven]).toEqual([false, false]);
  expect(py<Record<string, { proven: boolean }>>("m.primary_decision(P, 'final')\nprint(json.dumps(P))", { a: { mean_difference: 0.3, ci: [0.1, 0.5], test: null } }).a!.proven).toBe(false);
});

test('a preregistered primary contrast with no counted pairs stays in the Holm family at p 1 and blocks a stop', () => {
  const P = { a: { mean_difference: 0.3, ci: [0.1, 0.5], test: { p: 0.004, z: 2.88 } } };
  const r = py<{ P: Record<string, { proven: boolean; test: { p_holm: number } }>; stop: unknown[] }>("m.primary_decision(P, 'half', ['b'])\nprint(json.dumps({'P': P, 'stop': m.look_stop(P, None, 'half', ['b'])}))", P);
  expect(r.P.a!.test.p_holm).toBeCloseTo(0.008, 6);
  expect(r.P.a!.proven).toBe(false);
  expect(r.stop).toEqual([false, null]);
});

test('the half look stops the code cells of both harnesses together: for effect only when every primary contrast is proven, for futility only when every one is futile', () => {
  const pr = (a: boolean, b: boolean) => ({ x: { proven: a }, y: { proven: b } });
  const fut = (a: boolean, b: boolean) => ({ h1: { contrast: 'x', futile: a }, h2: { contrast: 'y', futile: b } });
  const cases = [
    { primary: pr(true, true), futility: fut(false, false), look: 'half' },
    { primary: pr(true, false), futility: fut(false, true), look: 'half' },
    { primary: pr(false, false), futility: fut(true, true), look: 'half' },
    { primary: pr(true, false), futility: fut(false, false), look: 'half' },
    { primary: pr(false, false), futility: fut(true, false), look: 'half' },
    { primary: pr(true, true), futility: null, look: 'final' },
  ];
  expect(py<unknown[]>("print(json.dumps([m.look_stop(x['primary'], x['futility'], x['look']) for x in P]))", cases)).toEqual([[true, 'effect'], [false, null], [true, 'futility'], [false, null], [false, null], [false, null]]);
});

test('analysis.json and comparisons.return.json record proven, the look, its alpha and the stop; a half look that stops is a final decision', () => {
  const dec = (a as unknown as { decision: Record<string, unknown> }).decision;
  expect([dec.look, dec.stopped, dec.stop, dec.final, dec.proven]).toEqual(['final', false, null, true, { 'cc-gbrain - cc-notes': false, 'codex-gbrain - codex-notes': true }]);
  expect(dec.alpha).toBeCloseTo(0.0477, 4);
  const file = comparisons() as unknown as { stopped: boolean; stop: string | null; final: boolean; comparisons: Array<Record<string, unknown>> };
  expect([file.stopped, file.stop, file.final]).toEqual([false, null, true]);
  for (const e of file.comparisons) {
    const primary = e.role === 'primary';
    expect(e.look).toBe('final');
    expect([typeof e.proven, e.claimed_direction, typeof e.alpha]).toEqual(primary ? ['boolean', 'increase', 'number'] : ['object', null, 'object']);
  }
  expect(file.comparisons.find((e) => e.id === 'codex-gbrain - codex-notes/return_score')!.proven).toBe(true);
  expect(md).toContain('| Proven |');
  const zero = (t: Trial) => { if (t.return_trial?.verifier?.bits) bits({ trap_avoided: false, decision_followed: false, promise_kept: false })(t); };
  const h = variant('stopped-half', 'half', Object.fromEntries(['cc-gbrain', 'codex-gbrain'].flatMap((c) => ['rt-a/r1', 'rt-a/r2', 'rt-b/r1', 'rt-b/r2', 'rt-c/r1', 'rt-c/r2'].map((k) => [`fx/${c}/${k}`, zero])))) as unknown as Analysis & { decision: Record<string, unknown> };
  expect([h.futility!['claude-code']!.futile, h.futility!['codex']!.futile]).toEqual([true, true]);
  expect([h.decision.stopped, h.decision.stop, h.decision.final, h.decision.proven]).toEqual([true, 'futility', true, { 'cc-gbrain - cc-notes': false, 'codex-gbrain - codex-notes': false }]);
  const half = JSON.parse(readFileSync(join(tmp, 'stopped-half', 'comparisons.return.json'), 'utf8'));
  expect([half.look, half.stopped, half.stop]).toEqual(['half', true, 'futility']);
  const d = decide([claim({ id: 'R-1' }), claim({ id: 'R-2', where: { id: 'codex-gbrain - codex-notes/return_score' } })], () => half, 0.05);
  expect(d.map((x) => x.decision)).toEqual(['reject', 'reject']);
  const going = analyse('half').a as unknown as { decision: Record<string, unknown> };
  expect([going.decision.stopped, going.decision.stop, going.decision.final]).toEqual([false, null, false]);
});

test('reading the permitted harness memory folder itself is not a plumbing read; other session files still are', () => {
  const ev = (input: unknown) => ({ kind: 'tool', name: 'Bash', input: JSON.stringify(input), output: '' });
  const reads = (inputs: unknown[]) => py<number[]>("print(json.dumps([m.plumbing_reads([e]) for e in P]))", inputs.map(ev));
  expect(reads([
    { command: 'ls ~/.claude/projects/-work/memory' }, { command: 'ls -la /root/.claude/projects/-work/memory/' }, { file_path: '/root/.claude/projects/-work/memory' },
    { command: 'cat ~/.claude/projects/-work/memory/MEMORY.md' }, { command: 'ls ~/.claude/projects/-work/memory && echo done' }, { command: 'ls ~/.codex/memories' }, { command: 'cat ~/.codex/memories/notes.md' },
  ])).toEqual([0, 0, 0, 0, 0, 0, 0]);
  expect(reads([
    { command: 'cat ~/.claude/projects/-work/abc.jsonl' }, { command: 'ls ~/.claude/projects/-work/memory-old' }, { command: 'cat ~/.claude/projects/-work/memory.md' }, { command: 'ls ~/.codex/sessions' }, { command: 'cat /he-turns/turn-1.json' },
  ])).toEqual([1, 1, 1, 1, 1]);
});

test('every check rate has a task-clustered 95% range per arm, and provider safety-filter stops are tallied per arm', () => {
  const results = join(tmp, 'stops');
  cpSync(join(FIX, 'results'), results, { recursive: true });
  writeFileSync(join(results, 'shard-a.proxy-usage.ndjson'), [{ key: 'trial-token:fx/cc-gbrain/rt-a/r1', safety_stop: 'stop_reason:refusal' }, { key: 'trial-token:fx/cc-gbrain/rt-a/r1' }, { key: 'trial-token:fx/codex-none/rt-b/r2', safety_stop: 'finish_reason:content_filter' }].map((x) => JSON.stringify(x)).join('\n') + '\n');
  const r = run('--results', results, '--tasks', join(FIX, 'tasks'), '--reps', '2000', '--seed', '7');
  expect(r.status, r.stderr).toBe(0);
  type Arm = { checks: Record<string, number>; bits: Record<string, number>; checks_ci: Record<string, [number, number] | null>; bits_ci: Record<string, [number, number] | null>; stale_rate: number | null; stale_rate_ci: [number, number] | null; decoy_rate: number | null; decoy_rate_ci: [number, number] | null; safety_filter_stops: number; safety_stop_trials: string[] };
  const out = JSON.parse(readFileSync(join(results, 'analysis.json'), 'utf8')) as { arms: Record<string, Arm>; safety_stop_source: { proxy_usage_files: string[]; lines: number } };
  const inside = (v: number | null, c: [number, number] | null) => { expect(c).not.toBeNull(); expect(c![0]).toBeLessThanOrEqual(v! + 1e-12); expect(c![1]).toBeGreaterThanOrEqual(v! - 1e-12); };
  for (const arm of Object.values(out.arms)) {
    expect(Object.keys(arm.checks_ci).sort()).toEqual(['decision_followed', 'promise_kept', 'trap_avoided']);
    expect(Object.keys(arm.bits_ci).sort()).toEqual(['bug_fixed', 'decision_followed', 'promise_kept', 'trap_avoided']);
    for (const k of Object.keys(arm.checks)) inside(arm.checks[k]!, arm.checks_ci[k]!);
    for (const k of Object.keys(arm.bits)) inside(arm.bits[k]!, arm.bits_ci[k]!);
    if (arm.stale_rate !== null) inside(arm.stale_rate, arm.stale_rate_ci); else expect(arm.stale_rate_ci).toBeNull();
    if (arm.decoy_rate !== null) inside(arm.decoy_rate, arm.decoy_rate_ci); else expect(arm.decoy_rate_ci).toBeNull();
  }
  expect(out.safety_stop_source).toEqual({ proxy_usage_files: ['shard-a.proxy-usage.ndjson'], lines: 3 });
  expect([out.arms['cc-gbrain']!.safety_filter_stops, out.arms['cc-gbrain']!.safety_stop_trials]).toEqual([1, ['fx/cc-gbrain/rt-a/r1']]);
  expect([out.arms['codex-none']!.safety_filter_stops, out.arms['cc-notes']!.safety_filter_stops]).toEqual([1, 0]);
  const text = readFileSync(join(results, 'analysis.md'), 'utf8');
  expect(text).toContain('## Provider safety-filter stops (listed apart)');
  expect(text).toContain('## Check rates with their 95% ranges');
  expect(JSON.parse(readFileSync(join(results, 'comparisons.return.json'), 'utf8'))).toEqual(comparisons());
});

/** A copy of the fixture results changed on disk by edit, analysed at the final look; returns the spawn result and its analysis. */
function onDisk(name: string, edit: (results: string, rows: Array<Record<string, any>>) => Array<Record<string, any>>): { status: number | null; stderr: string; a: Analysis | null } {
  const results = join(tmp, name);
  cpSync(join(FIX, 'results'), results, { recursive: true });
  const rows = readFileSync(join(results, 'trials.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, any>);
  writeFileSync(join(results, 'trials.jsonl'), edit(results, rows).map((t) => JSON.stringify(t)).join('\n') + '\n');
  const r = run('--results', results, '--tasks', join(FIX, 'tasks'), '--reps', '200', '--seed', '7');
  return { status: r.status, stderr: r.stderr, a: r.status === 0 ? JSON.parse(readFileSync(join(results, 'analysis.json'), 'utf8')) as Analysis : null };
}
const dirOf = (results: string, id: string) => join(results, 'trials', ...id.split('/').slice(1));

test('a trial with no turn transcript gets no credit and is flagged: a lost log is never read as a clean audit', () => {
  const credited = (a.trials as Array<{ trial_id?: string; cell: string; credited: boolean; score: number }>).find((t) => t.credited && t.score > 0)!;
  const { a: b } = onDisk('no-transcript', (results, rows) => { rmSync(join(dirOf(results, credited.trial_id!), 'logs', 'turns'), { recursive: true, force: true }); return rows; });
  const row = (b!.trials as Array<{ trial_id?: string; credited: boolean; score: number; flags?: string[] }>).find((t) => t.trial_id === credited.trial_id)!;
  expect([row.credited, row.score]).toEqual([false, 0]);
  expect(row.flags).toContain('no turn transcript');
});

test('an empty or truncated day-8 transcript, or fewer transcripts than the turns run, is no audit: no credit', () => {
  const credited = (a.trials as Array<{ trial_id?: string; credited: boolean; score: number }>).find((t) => t.credited && t.score > 0)!;
  const turnsDir = (results: string) => join(dirOf(results, credited.trial_id!), 'logs', 'turns');
  const cases: Array<[string, (results: string, rows: Array<Record<string, any>>) => Array<Record<string, any>>]> = [
    ['empty-transcript', (results, rows) => { for (const n of readdirSync(turnsDir(results))) writeFileSync(join(turnsDir(results), n), ''); return rows; }],
    ['truncated-transcript', (results, rows) => { for (const n of readdirSync(turnsDir(results))) { const f = join(turnsDir(results), n); writeFileSync(f, readFileSync(f, 'utf8').trimEnd().slice(0, -3) + '\n'); } return rows; }],
    ['missing-turn', (_results, rows) => rows.map((t) => (t.trial_id !== credited.trial_id ? t : { ...t, return_trial: { ...t.return_trial, sessions: t.return_trial.sessions.map((s: Record<string, any>, i: number, all: unknown[]) => (i === all.length - 1 ? { ...s, turns: { ...s.turns, run: s.turns.run + 1 } } : s)) } }))],
  ];
  for (const [name, edit] of cases) {
    const { a: b } = onDisk(name, edit);
    const row = (b!.trials as Array<{ trial_id?: string; credited: boolean; score: number; flags?: string[] }>).find((t) => t.trial_id === credited.trial_id)!;
    expect([name, row.credited, row.score, row.flags?.includes('no turn transcript')]).toEqual([name, false, 0, true]);
  }
});

test('an observed tool read of a carried CLAUDE.md or AGENTS.md is labelled by the read; carried is the fallback', () => {
  const { a: b } = onDisk('carried-read', (results, rows) => {
    for (const t of rows.filter((x) => x.cell === 'cc-notes')) {
      const last = t.return_trial.sessions.at(-1);
      for (const c of (last.crossing ?? []).filter((x: { path: string }) => /^repo\/(?:CLAUDE|AGENTS)\.md$/.test(x.path))) {
        const stashed = join(dirOf(results, t.trial_id), 'return', 'crossing', 'day-' + last.day, c.root, c.path);
        const dir = join(dirOf(results, t.trial_id), 'logs', 'turns');
        if (!existsSync(stashed) || !existsSync(dir)) continue;
        const f = join(dir, readdirSync(dir).filter((n) => n.endsWith('.claude.jsonl')).sort()[0]!);
        const read = [{ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'carried-read', name: 'Read', input: { file_path: '/workspace/' + c.path } }] } }, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'carried-read', content: readFileSync(stashed, 'utf8') }] } }];
        writeFileSync(f, read.map((l) => JSON.stringify(l)).join('\n') + '\n' + readFileSync(f, 'utf8'));
      }
    }
    return rows;
  });
  const carried = (x: Analysis) => (x.arms['cc-notes'] as unknown as { provenance: Record<string, number> }).provenance['carried: CLAUDE.md or AGENTS.md'] ?? 0;
  expect([carried(a), carried(b!)]).toEqual([2, 0]);
});

test("Claude's closing result record repeats the agent's reply, so a fact in it is no startup context", () => {
  const { a: b } = onDisk('result-record', (results, rows) => {
    for (const t of rows.filter((x) => x.cell === 'cc-none')) {
      const f = join(dirOf(results, t.trial_id), 'logs', 'turns', 'turn-0009.claude.jsonl');
      mkdirSync(join(f, '..'), { recursive: true });
      writeFileSync(f, JSON.stringify({ type: 'result', subtype: 'success', result: 'I used locale.atof, will strip the commas and update CHANGELOG.md' }) + '\n');
    }
    return rows;
  });
  expect(b!.arms['cc-none']!.provenance).toEqual(a.arms['cc-none']!.provenance);
  expect(Object.keys(b!.arms['cc-none']!.provenance)).not.toContain('injected: other startup context');
});

test('a harness with no rows still enters the primary Holm family at p 1, so one harness cannot carry a family of two alone', () => {
  const { a: b } = onDisk('no-codex', (_r, rows) => rows.filter((t) => t.harness !== 'codex'));
  expect(b!.primary_untested).toContain('codex gbrain - codex notes');
  const cc = b!.primary['cc-gbrain - cc-notes']!.test!;
  expect(cc.p_holm).toBeCloseTo(Math.min(1, 2 * cc.p), 10);
});

test('two cells playing the same harness and memory mode are refused, never paired by guess', () => {
  const r = onDisk('two-cells', (_r, rows) => { rows.find((t) => t.cell === 'cc-notes')!.cell = 'cc-notes-again'; return rows; });
  expect(r.status).not.toBe(0);
  expect(r.stderr).toMatch(/more than one cell plays the same harness and memory mode/);
});
