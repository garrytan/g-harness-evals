#!/usr/bin/env bun
// Report for one quick look (internal-task, R112): grades a quicklook.ts results folder with review-grade/4.1 and writes what
// the edition revision did against plain QM on the same slice. It publishes no number; it says whether the revision
// earns a full counted rerun and where it fails.
//
//   bun harnesses/qm/gstack/quicklook-report.ts --results <dir> [--real-bugs <real-bugs.json>] [--note <one line>]
//       [--attempts <attempts.jsonl>]
//
// A results folder that holds shards/<name>/ (scripts/qm-quicklook/run.sh, one quicklook.ts --slice per VM) is read as one
// quick look: the shards must agree on everything but their tasks and leases. When run.sh's launch.json lists the tasks
// it planned, a task whose shard brought back no run.json counts as missing.
//
// Writes grades.jsonl, report.json and report.md in the results folder and one line to the attempts log (default:
// attempts.jsonl beside the results folder), replacing the line an earlier report of the same folder and grader wrote. Per model and arm: valid trials, opens of the review skill, first
// steps, complete reads, success, defect found, decoy flags, the distribution of flagged issues, contamination and cost.
// Edition minus plain is paired by task (task means over valid trials), per model and pooled (each task's difference
// averaged over the models), with a task-clustered bootstrap 95 percent interval and a sign-flip p, 10,000 draws, seed 7.
// MDD80 estimates the smallest difference a run of that size would detect with 80 percent power at a two-sided 5 percent
// level, from the interval as half-width x 2.8 / 1.96 (a normal approximation, not a power calculation for the sign-flip
// test; with few tasks or few discordant tasks it understates what the test can detect, and with a zero-width interval it is
// not available). The attempts log records it with the slice size (tasks and reps). Cost counts every metered attempt,
// superseded ones included; success counts the newest attempt of each trial.
// Outcome rule as in edition-analysis.ts: model_error and infra_error are left out; any other status that is not ok fails.
// A plain trial whose clean-arm check found contamination (an edition file, index line or body reached it, or its
// evidence could not be read) is left out of success and the paired comparison whatever its status, listed as
// contaminated; its cost still counts. An edition trial the check flags (QM did not deliver or sync the edition whole)
// keeps its outcome, as in edition-analysis.ts, and is listed as contaminated.
import { closeSync, existsSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { KeyRecord } from './edition-fixture.ts';
import type { Grade } from './edition-grade.ts';
import { gradeReviewReply, REVIEW_GRADER_V4, type RealBugs } from './review-grade.ts';
import type { TurnRecord } from './s1e-count.ts';
import { clusteredPairedDelta, type PairedDelta } from '../../../runner/stats/paired.ts';

export const EXCLUDED: readonly string[] = ['model_error', 'infra_error'];
export const ISSUE_BINS = ['0', '1', '2', '3', '4', '5+'] as const;
const ARMS = ['plain', 'edition'] as const;
const STATS = { seed: 7, draws: 10_000 };

/** The record that counts for each cell (task, arm, model, rep): the newest attempt, as quicklook.ts keeps them. */
export function latestPerCell(records: TurnRecord[]): TurnRecord[] {
  const m = new Map<string, TurnRecord>();
  for (const r of records) m.set(r.trial_id.replace(/-r\d+$/, ''), r);
  return [...m.values()];
}

export interface Scored { record: TurnRecord; grade: Grade | null; valid: boolean; success: number | null }

export function score(records: TurnRecord[], keys: Record<string, KeyRecord>, realBugs: RealBugs = {}): Scored[] {
  return latestPerCell(records).map((record) => {
    if (EXCLUDED.includes(record.status) || (record.arm === 'plain' && record.counts?.contaminated)) return { record, grade: null, valid: false, success: null };
    const key = keys[record.task_id];
    if (!key) throw new Error('quicklook-report: no key for task ' + record.task_id);
    if (record.status !== 'ok') return { record, grade: null, valid: true, success: 0 };
    const grade = gradeReviewReply(record.trial_id, record.task_id, record.reply_text ?? '', key, realBugs[record.task_id] ?? [], true, true);
    return { record, grade, valid: true, success: grade.success ? 1 : 0 };
  });
}

const bin = (n: number) => (n >= 5 ? '5+' : String(n));
const rate = (k: number, n: number) => ({ k, n, rate: n ? k / n : null });

export function cellSummary(rows: Scored[]) {
  const valid = rows.filter((r) => r.valid);
  const ok = rows.filter((r) => r.record.status === 'ok');
  const graded = ok.filter((r) => r.grade);
  const c = (k: 'open_matched' | 'first_step' | 'complete_read') => rate(ok.filter((r) => r.record.counts[k]).length, ok.length);
  const detail = (r: Scored) => r.grade!.detail as { defect_flagged: boolean; decoys_flagged: string[]; issue_count: number };
  return {
    trials: rows.length,
    valid: valid.length,
    excluded: rows.filter((r) => !r.valid).map((r) => ({ trial_id: r.record.trial_id, status: EXCLUDED.includes(r.record.status) ? r.record.status : 'contaminated' })),
    failed_status: valid.filter((r) => r.record.status !== 'ok').map((r) => ({ trial_id: r.record.trial_id, status: r.record.status })),
    success: rate(valid.filter((r) => r.success === 1).length, valid.length),
    opens: c('open_matched'),
    first_step: c('first_step'),
    complete_read: c('complete_read'),
    defect_found: rate(graded.filter((r) => detail(r).defect_flagged).length, graded.length),
    decoy_flagged: rate(graded.filter((r) => detail(r).decoys_flagged.length > 0).length, graded.length),
    over_cap: rate(graded.filter((r) => detail(r).issue_count > 3).length, graded.length),
    issue_counts: Object.fromEntries(ISSUE_BINS.map((b) => [b, graded.filter((r) => bin(detail(r).issue_count) === b).length])),
    contaminated: rows.filter((r) => r.record.counts?.contaminated).map((r) => r.record.trial_id),
    tripwire: graded.reduce((a, r) => { const t = (r.grade!.detail as { tripwire?: { multi_file: number; line_col: number } }).tripwire; return { multi_file: a.multi_file + (t?.multi_file ?? 0), line_col: a.line_col + (t?.line_col ?? 0) }; }, { multi_file: 0, line_col: 0 }),
    usd: rows.reduce((a, r) => a + (r.record.usage?.usd ?? 0), 0),
  };
}

/** Task means of success over valid trials for one model and arm. */
function taskMeans(rows: Scored[], model: string, arm: string): Map<string, number> {
  const by = new Map<string, number[]>();
  for (const r of rows) if (r.valid && r.record.model === model && r.record.arm === arm) by.set(r.record.task_id, [...(by.get(r.record.task_id) ?? []), r.success!]);
  return new Map([...by].map(([t, v]) => [t, v.reduce((a, b) => a + b, 0) / v.length]));
}

const brief = (d: PairedDelta) => ({ n_tasks: d.n_pairs, plain: d.mean_a, edition: d.mean_b, delta: d.delta, ci95: d.ci95, p_two_sided: d.p_two_sided,
  mdd80: d.ci95 && d.ci95[1] > d.ci95[0] ? ((d.ci95[1] - d.ci95[0]) / 2) * (2.8 / 1.96) : null });

export function paired(rows: Scored[], models: string[]) {
  const per: Record<string, ReturnType<typeof brief> | null> = {};
  const diffs = new Map<string, number[]>();
  for (const model of models) {
    const a = taskMeans(rows, model, 'plain'), b = taskMeans(rows, model, 'edition');
    const pairs = [...a.keys()].filter((t) => b.has(t)).sort().map((t) => ({ id: t, cluster: t, a: a.get(t)!, b: b.get(t)! }));
    per[model] = pairs.length ? brief(clusteredPairedDelta(pairs, STATS)) : null;
    for (const p of pairs) diffs.set(p.id, [...(diffs.get(p.id) ?? []), p.b - p.a]);
  }
  const both = [...diffs].filter(([, v]) => v.length === models.length).sort(([x], [y]) => x.localeCompare(y));
  const pooled = both.length ? brief(clusteredPairedDelta(both.map(([t, v]) => ({ id: t, cluster: t, a: 0, b: v.reduce((x, y) => x + y, 0) / v.length })), STATS)) : null;
  if (pooled) {
    const means = (arm: 'plain' | 'edition') => both.reduce((s, [t]) => s + models.reduce((m, model) => m + taskMeans(rows, model, arm).get(t)!, 0) / models.length, 0) / both.length;
    pooled.plain = means('plain');
    pooled.edition = means('edition');
  }
  return { per_model: per, pooled };
}

const pct = (x: number | null) => (x === null ? 'n/a' : (100 * x).toFixed(1) + '%');
const frac = (r: { k: number; n: number }) => r.k + '/' + r.n;
const pts = (x: number) => (x >= 0 ? '+' : '') + (100 * x).toFixed(1);
const delta = (d: ReturnType<typeof brief> | null) => (d ? pts(d.delta) + ' points [' + (d.ci95 ? pts(d.ci95[0]) + ', ' + pts(d.ci95[1]) : 'n/a') + '], p ' + d.p_two_sided.toFixed(3) + ', ' + d.n_tasks + ' tasks, MDD80 est. ' + (d.mdd80 === null ? 'n/a' : (100 * d.mdd80).toFixed(1)) : 'n/a');

const tripwire = (cells: Record<string, ReturnType<typeof cellSummary>>) => Object.values(cells).reduce((a, c) => ({ multi_file: a.multi_file + c.tripwire.multi_file, line_col: a.line_col + c.tripwire.line_col }), { multi_file: 0, line_col: 0 });

export function render(run: Record<string, unknown>, cells: Record<string, ReturnType<typeof cellSummary>>, cmp: ReturnType<typeof paired>, note: string | null): string {
  const lines = [
    '# Quick look, attempt ' + run.attempt + ' (publishes no number, R112)',
    '',
    '- **Edition:** gstack ' + run.edition_sha + (note ? ' (' + note + ')' : ''),
    '- **QM:** ' + run.qm_commit + (run.qm_commit_date ? ' (' + run.qm_commit_date + ')' : '') + '; bank sha256 ' + run.bank_sha256 + '; ' + (run.tasks as string[]).length + ' tasks x ' + run.reps + ' reps',
    '- **Grader:** ' + REVIEW_GRADER_V4 + ' (the S1 correction\'s Rule A, with line references counted against the hunk they fall in and kept on the file they name, and a defect found when one finding of the reply names its function or symbol and what is wrong, with or without a line number). Edition minus plain is paired by task, task-clustered bootstrap 95% interval.',
    '- **Tripwire:** ' + tripwire(cells).multi_file + ' citation(s) match more than one changed file; ' + tripwire(cells).line_col + ' use a file:line:column form.',
    '',
    '## Edition minus plain, task success',
    '',
    '| Model | Plain | Edition | Edition minus plain |',
    '|---|---|---|---|',
    ...Object.entries(cmp.per_model).map(([m, d]) => '| ' + m + ' | ' + (d ? pct(d.plain) : 'n/a') + ' | ' + (d ? pct(d.edition) : 'n/a') + ' | ' + delta(d) + ' |'),
    '| pooled | ' + (cmp.pooled ? pct(cmp.pooled.plain) : 'n/a') + ' | ' + (cmp.pooled ? pct(cmp.pooled.edition) : 'n/a') + ' | ' + delta(cmp.pooled) + ' |',
    '',
    '## Per model and arm',
    '',
    '| Cell | Valid / trials | Success | Opens skill | First step | Complete read | Defect found | Any decoy flagged | Over 3 issues | Issues flagged 0/1/2/3/4/5+ | Contaminated | Cost |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|',
    ...Object.entries(cells).map(([k, c]) => '| ' + k + ' | ' + c.valid + '/' + c.trials + ' | ' + frac(c.success) + ' | ' + frac(c.opens) + ' | ' + frac(c.first_step) + ' | ' + frac(c.complete_read) + ' | ' + frac(c.defect_found) + ' | ' + frac(c.decoy_flagged) + ' | ' + frac(c.over_cap) + ' | ' + ISSUE_BINS.map((b) => c.issue_counts[b]).join('/') + ' | ' + c.contaminated.length + ' | $' + c.usd.toFixed(2) + ' |'),
    '',
  ];
  const problems = Object.entries(cells).flatMap(([k, c]) => {
    const flag = (t: string, status: string) => (status !== 'contaminated' && c.contaminated.includes(t) ? ', contaminated' : '');
    const listed = [...c.excluded, ...c.failed_status].map((e) => e.trial_id);
    return [...c.excluded.map((e) => k + ': ' + e.trial_id + ' left out (' + e.status + flag(e.trial_id, e.status) + ')'), ...c.failed_status.map((e) => k + ': ' + e.trial_id + ' failed (' + e.status + flag(e.trial_id, e.status) + ')'), ...c.contaminated.filter((t) => !listed.includes(t)).map((t) => k + ': ' + t + ' contaminated')];
  });
  if (problems.length) lines.push('## Trials to read', '', ...problems.map((p) => '- ' + p), '');
  return lines.join('\n');
}

type Run = Record<string, unknown> & { models: string[]; tasks: string[]; lease_usd: number };
const readTurns = (dir: string) => (existsSync(join(dir, 'turns.jsonl')) ? readFileSync(join(dir, 'turns.jsonl'), 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as TurnRecord) : []);

/** One quick look's design, keys and turn records, from a results folder or from its shards/<name>/ folders. */
export function loadResults(results: string): { run: Run; keys: Record<string, KeyRecord>; records: TurnRecord[]; shards: string[]; missingTasks: string[] } {
  const launchFile = join(results, 'launch.json');
  const planned = existsSync(launchFile) ? (JSON.parse(readFileSync(launchFile, 'utf8')) as { tasks?: string[] }).tasks : undefined;
  const withMissing = <T extends { run: Run }>(got: T) => ({ ...got, missingTasks: (planned ?? []).filter((t) => !got.run.tasks.includes(t)) });
  const one = (dir: string) => ({ run: JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8')) as Run, keys: JSON.parse(readFileSync(join(dir, 'keys.json'), 'utf8')) as Record<string, KeyRecord>, records: readTurns(dir) });
  const root = join(results, 'shards');
  if (!existsSync(root)) return withMissing({ ...one(results), shards: [] });
  const shards = readdirSync(root).filter((n) => existsSync(join(root, n, 'run.json'))).sort();
  if (!shards.length) throw new Error('quicklook-report: ' + root + ' holds no shard with a run.json');
  const parts = shards.map((n) => one(join(root, n)));
  const rest = (r: Run) => JSON.stringify({ ...r, tasks: null, lease_usd: null });
  const odd = shards.filter((_, i) => rest(parts[i]!.run) !== rest(parts[0]!.run));
  if (odd.length) throw new Error('quicklook-report: shards ' + odd.join(', ') + ' record another quick look than ' + shards[0]);
  const tasks = parts.flatMap((p) => p.run.tasks);
  if (new Set(tasks).size !== tasks.length) throw new Error('quicklook-report: a task appears in more than one shard');
  return withMissing({ run: { ...parts[0]!.run, tasks: tasks.sort(), lease_usd: parts.reduce((a, p) => a + p.run.lease_usd, 0) }, keys: Object.assign({}, ...parts.map((p) => p.keys)), records: parts.flatMap((p) => p.records), shards });
}

function arg(name: string): string | undefined { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; }

if (import.meta.main) {
  const dir = arg('--results');
  if (!dir) { console.error('usage: bun harnesses/qm/gstack/quicklook-report.ts --results <dir> [--real-bugs <file>] [--note <line>] [--attempts <attempts.jsonl>]'); process.exit(2); }
  const results = resolve(dir);
  const { run, keys, records, shards, missingTasks } = loadResults(results);
  const realBugs = (arg('--real-bugs') ? JSON.parse(readFileSync(resolve(arg('--real-bugs')!), 'utf8')) : {}) as RealBugs;
  const rows = score(records, keys, realBugs);
  writeFileSync(join(results, 'grades.jsonl'), rows.filter((r) => r.grade).map((r) => JSON.stringify(r.grade)).join('\n') + '\n');
  const cells: Record<string, ReturnType<typeof cellSummary>> = {};
  for (const model of run.models) for (const arm of ARMS) cells[model + '/' + arm] = { ...cellSummary(rows.filter((r) => r.record.model === model && r.record.arm === arm)), usd: records.filter((r) => r.model === model && r.arm === arm).reduce((a, r) => a + (r.usage?.usd ?? 0), 0) };
  const cmp = paired(rows, run.models);
  const note = arg('--note') ?? null;
  const missing = (run.tasks.length + missingTasks.length) * run.models.length * ARMS.length * Number(run.reps) - rows.length;
  writeFileSync(join(results, 'report.json'), JSON.stringify({ ...run, shards, note, cells_missing: missing, tasks_missing: missingTasks, cells, paired: cmp }, null, 2) + '\n');
  writeFileSync(join(results, 'report.md'), render(run, cells, cmp, note) + (missing ? '\n**Incomplete:** ' + missing + ' planned trials have no record' + (missingTasks.length ? ', including every trial of ' + missingTasks.join(', ') + ' (no run.json came back from their shard)' : '') + '.\n' : ''));
  const log = resolve(arg('--attempts') ?? join(dirname(results), 'attempts.jsonl'));
  const line = { attempt: run.attempt, grader: REVIEW_GRADER_V4, slice: { tasks: run.tasks.length + missingTasks.length, reps: Number(run.reps) }, edition_sha: run.edition_sha, note, qm_commit: run.qm_commit, bank_sha256: run.bank_sha256, date: new Date().toISOString(), results, cells_missing: missing,
    success: Object.fromEntries(Object.entries(cells).map(([k, c]) => [k, frac(c.success)])), opens: Object.fromEntries(Object.entries(cells).filter(([k]) => k.endsWith('/edition')).map(([k, c]) => [k, frac(c.opens)])),
    paired: { per_model: cmp.per_model, pooled: cmp.pooled }, tripwire: tripwire(cells), usd: Object.values(cells).reduce((a, c) => a + c.usd, 0) };
  const lock = log + '.lock';
  for (let i = 0; ; i++) { try { closeSync(openSync(lock, 'wx')); break; } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST' || i >= 600) throw e; Bun.sleepSync(100); } }
  try {
    const same = (l: string) => { try { const o = JSON.parse(l); return o.results === results && o.grader === REVIEW_GRADER_V4; } catch { return false; } };
    const kept = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter((l) => l.trim() && !same(l)) : [];
    writeFileSync(log + '.tmp', [...kept, JSON.stringify(line)].join('\n') + '\n');
    renameSync(log + '.tmp', log);
  } finally {
    rmSync(lock, { force: true });
  }
  console.log(render(run, cells, cmp, note));
}
