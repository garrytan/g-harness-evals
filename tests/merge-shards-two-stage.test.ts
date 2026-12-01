// merge-shards.ts and the two-stage return-to-project run (R113): stage 1 runs one half 1 shard per code cell and the plan
// cells whole in their own shards; stage 2, only when the look says continue, runs one half 2 shard per code cell. The final
// merge joins each code cell's two halves into one complete cell beside the whole plan shards. When the look stops the code
// cells (together, both harnesses), --stopped-at-look merges the half 1 code shards and the whole plan shards as the final
// results, records it in shards.json and writes the half's task-half.json; without the flag a half-only cell is refused.

import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mergeShards, planMerge } from '../scripts/merge-shards.ts';
import { returnLookArgs } from '../scripts/sealed/export.ts';

const RUN = 'two-stage-fixture-2026-12';
const TMP = mkdtempSync(join(tmpdir(), 'he-two-stage-'));
afterAll(() => rmSync(TMP, { recursive: true, force: true }));
const CODE = ['cc-gbrain', 'codex-gbrain'];
const PLAN = 'cc-plan';
const TASKS = ['t1', 't2', 't3', 't4'];
const PLAN_TASKS = ['p1', 'p2'];
const H1 = ['t1', 't3'];
const H2 = ['t2', 't4'];
const id = (cell: string, task: string) => `${RUN}/${cell}/${task}/r1`;
const manifest = { run_id: RUN, created_at: '2026-12-01T00:00:00.000Z', trials: [...CODE.flatMap((c) => TASKS.map((t) => ({ id: id(c, t), cell: c, task: t }))), ...PLAN_TASKS.map((t) => ({ id: id(PLAN, t), cell: PLAN, task: t }))] };

type Spec = { cell: string; half?: 1 | 2; tasks: string[]; listed?: string[] };
function build(specs: Record<string, Spec>): { root: string; input: Array<{ name: string; dir: string }> } {
  const root = mkdtempSync(join(TMP, 'build-'));
  const input = Object.entries(specs).map(([name, s]) => {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest));
    writeFileSync(join(dir, 'shard.json'), JSON.stringify({ name, commit: 'c'.repeat(40), cells: s.cell, ...(s.half ? { task_half: s.half } : {}) }));
    if (s.half) writeFileSync(join(dir, 'task-half.json'), JSON.stringify({ half: s.half, tasks: s.listed ?? (s.half === 1 ? H1 : H2) }));
    writeFileSync(join(dir, 'trials.jsonl'), s.tasks.map((t) => JSON.stringify({ trial_id: id(s.cell, t), cell: s.cell, task: t, termination: 'completed', grade: 'pass', cap_stop: false, usage: null, started_at: '' })).join('\n') + '\n');
    for (const t of s.tasks) {
      mkdirSync(join(dir, 'trials', s.cell, t, 'r1'), { recursive: true });
      writeFileSync(join(dir, 'trials', s.cell, t, 'r1', 'trial.json'), JSON.stringify({ id: id(s.cell, t) }));
    }
    return { name, dir };
  });
  return { root, input };
}
const stage1 = (over: Record<string, Spec> = {}): Record<string, Spec> => ({ 'a-h1': { cell: CODE[0]!, half: 1, tasks: H1 }, 'b-h1': { cell: CODE[1]!, half: 1, tasks: H1 }, plan: { cell: PLAN, tasks: PLAN_TASKS }, ...over });
const stage2 = (over: Record<string, Spec> = {}): Record<string, Spec> => ({ 'a-h2': { cell: CODE[0]!, half: 2, tasks: H2 }, 'b-h2': { cell: CODE[1]!, half: 2, tasks: H2 }, ...over });

describe('merge-shards: a run planned in two stages, code cells by halves and plan cells whole', () => {
  test('each code cell joins its half 1 and half 2 shards into every planned trial, beside the whole plan shard', () => {
    const { root, input } = build({ ...stage1(), ...stage2() });
    const out = join(root, 'out');
    const merged = mergeShards(out, input);
    expect(merged.task_halves).toEqual({ [CODE[0]!]: ['a-h1', 'a-h2'], [CODE[1]!]: ['b-h1', 'b-h2'] });
    expect(merged.cells).toEqual({ [CODE[0]!]: 'a-h1', [CODE[1]!]: 'b-h1', [PLAN]: 'plan' });
    expect(merged.stopped_at_look).toBeUndefined();
    expect(merged.stage1_look).toBeUndefined();
    const rows = readFileSync(join(out, 'trials.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l).trial_id);
    expect(rows).toEqual(manifest.trials.map((t) => t.id));
    for (const c of CODE) for (const t of TASKS) expect(existsSync(join(out, 'trials', c, t, 'r1', 'trial.json'))).toBe(true);
    expect(existsSync(join(out, 'task-half.json'))).toBe(false);
  });

  test('the final merge refuses a missing task, a code cell with no half 2 shard, or halves whose lists overlap', () => {
    const missing = build({ ...stage1(), ...stage2({ 'b-h2': { cell: CODE[1]!, half: 2, tasks: ['t2'] } }) });
    expect(() => planMerge(join(missing.root, 'out'), missing.input)).toThrow(`1 manifest trial(s) in no shard: ${id(CODE[1]!, 't4')}`);
    const oneHalf = build({ ...stage1(), 'a-h2': { cell: CODE[0]!, half: 2, tasks: H2 } });
    expect(() => planMerge(join(oneHalf.root, 'out'), oneHalf.input)).toThrow(`2 manifest trial(s) in no shard: ${id(CODE[1]!, 't2')}, ${id(CODE[1]!, 't4')}`);
    const overlap = build({ ...stage1(), ...stage2({ 'b-h2': { cell: CODE[1]!, half: 2, tasks: H2, listed: ['t2', 't3', 't4'] } }) });
    expect(() => planMerge(join(overlap.root, 'out'), overlap.input)).toThrow(`cell ${CODE[1]}: the task-half.json lists of shards b-h1 and b-h2 share t3`);
  });

  test('--stopped-at-look merges the half 1 code shards and the whole plan shard as the final results and records it', () => {
    const { root, input } = build(stage1());
    const out = join(root, 'out');
    const merged = mergeShards(out, input, { stoppedAtLook: true });
    expect(merged.stopped_at_look).toEqual({ half: 1, cells: [...CODE].sort(), shards: ['a-h1', 'b-h1'], reason: 'the preregistered look at half stopped the code cells, so they end at their half 1 tasks and no stage 2 ran' });
    expect(JSON.parse(readFileSync(join(out, 'shards.json'), 'utf8')).stopped_at_look.cells).toEqual([...CODE].sort());
    expect(JSON.parse(readFileSync(join(out, 'task-half.json'), 'utf8'))).toEqual({ half: 1, tasks: H1 });
    expect(readFileSync(join(out, 'trials.jsonl'), 'utf8').trim().split('\n')).toHaveLength(2 * H1.length + PLAN_TASKS.length);
    expect(merged.unstarted).toBe(0);
  });

  test('--stopped-at-look with --partial takes a plan cell whose lease ran out, reported incomplete, beside the half 1 code shards', () => {
    const { root, input } = build(stage1({ plan: { cell: PLAN, tasks: ['p1'] } }));
    const dir = input.find((s) => s.name === 'plan')!.dir;
    writeFileSync(join(dir, 'trials.jsonl'), JSON.stringify({ trial_id: id(PLAN, 'p1'), cell: PLAN, task: 'p1', termination: 'model_error', grade: 'n/a', cap_stop: true, usage: null, started_at: '2026-12-01T00:00:00.000Z' }) + '\n');
    writeFileSync(join(dir, 'proxy-usage.ndjson'), JSON.stringify({ at: '2026-12-01T00:01:00.000Z', key: 'trial-token:' + id(PLAN, 'p1'), outcome: 'refused', reason: 'trial-token over its $1 budget', actual_usd: 0 }) + '\n');
    expect(() => planMerge(join(root, 'out-np'), input, { stoppedAtLook: true })).toThrow(`1 manifest trial(s) in no shard: ${id(PLAN, 'p2')}`);
    const merged = mergeShards(join(root, 'out'), input, { stoppedAtLook: true, partial: true });
    expect(merged.stopped_at_look!.cells).toEqual([...CODE].sort());
    expect(merged.unstarted).toBe(1);
  });

  test('without --stopped-at-look the same half-only cells are refused', () => {
    const { root, input } = build(stage1());
    expect(() => planMerge(join(root, 'out'), input)).toThrow(/manifest trial\(s\) in no shard: .*a run the look stopped merges them as its final results with --stopped-at-look/);
  });

  test('--stopped-at-look takes exactly the half 1 tasks and nothing else', () => {
    const short = build(stage1({ 'b-h1': { cell: CODE[1]!, half: 1, tasks: ['t1'] } }));
    expect(() => planMerge(join(short.root, 'out'), short.input, { stoppedAtLook: true })).toThrow(`1 manifest trial(s) in no shard: ${id(CODE[1]!, 't3')}`);
    const extra = build(stage1({ 'b-h1': { cell: CODE[1]!, half: 1, tasks: ['t1', 't2', 't3'] } }));
    expect(() => planMerge(join(extra.root, 'out'), extra.input, { stoppedAtLook: true })).toThrow(`shard b-h1 records trial ${id(CODE[1]!, 't2')}, whose task is not in its task-half.json`);
    const both = build({ ...stage1(), ...stage2() });
    expect(() => planMerge(join(both.root, 'out'), both.input, { stoppedAtLook: true })).toThrow('--stopped-at-look merges the half 1 shards of a run planned in two, and a-h2, b-h2 are half 2 shards');
    const plan = build(stage1({ plan: { cell: PLAN, tasks: ['p1'] } }));
    expect(() => planMerge(join(plan.root, 'out'), plan.input, { stoppedAtLook: true })).toThrow(`1 manifest trial(s) in no shard: ${id(PLAN, 'p2')}`);
    const differ = build(stage1({ 'b-h1': { cell: CODE[1]!, half: 1, tasks: ['t1', 't3', 't4'], listed: ['t1', 't3', 't4'] } }));
    expect(() => planMerge(join(differ.root, 'out'), differ.input, { stoppedAtLook: true })).toThrow("--stopped-at-look: the half 1 shards' task-half.json lists differ");
    const ok = build(stage1());
    expect(() => planMerge(join(ok.root, 'out'), ok.input, { stoppedAtLook: true, partial: true })).not.toThrow();
    expect(() => planMerge(join(ok.root, 'out'), ok.input, { stoppedAtLook: true, stage1Look: true })).toThrow('--stopped-at-look and --stage1-look are exclusive');
    const none = build({ plan: { cell: PLAN, tasks: PLAN_TASKS } });
    expect(() => planMerge(join(none.root, 'out'), none.input, { stoppedAtLook: true })).toThrow('--stopped-at-look merges the half 1 shards of a run planned in two (shard.json task_half 1), and no shard given is one');
  });
});

describe('the look a sealed export decides a return run at', () => {
  test("the stage-1 look's merge records stage1_look and is refused as a run's results; a stopped run is decided at the half look, a finished one at the final", () => {
    const look = build(stage1());
    const merged = mergeShards(join(look.root, 'out'), look.input, { stage1Look: true });
    expect(merged.stage1_look).toEqual({ half: 1, shards: ['a-h1', 'b-h1'], reason: expect.stringContaining('preregistered look') });
    expect(() => returnLookArgs(join(look.root, 'out'))).toThrow(/HE-SEALED-007 the results are the half look's merge/);
    const stopped = build(stage1());
    mergeShards(join(stopped.root, 'out'), stopped.input, { stoppedAtLook: true });
    expect(returnLookArgs(join(stopped.root, 'out'))).toEqual(['--look', 'half']);
    const done = build({ ...stage1(), ...stage2() });
    mergeShards(join(done.root, 'out'), done.input);
    expect(returnLookArgs(join(done.root, 'out'))).toEqual([]);
    const lone = join(done.root, 'lone-half-1-shard');
    mkdirSync(lone, { recursive: true });
    writeFileSync(join(lone, 'trials.jsonl'), '');
    writeFileSync(join(lone, 'task-half.json'), JSON.stringify({ half: 1, tasks: ['t1', 't2'] }));
    expect(() => returnLookArgs(lone)).toThrow(/HE-SEALED-007 .* has no shards\.json, so it is not a finished merge-shards\.ts merge/);
    writeFileSync(join(lone, 'shards.json'), JSON.stringify({ cells: {}, shards: {} }));
    expect(() => returnLookArgs(lone)).toThrow(/holds task-half\.json but its shards\.json records no stopped_at_look/);
  });
});
