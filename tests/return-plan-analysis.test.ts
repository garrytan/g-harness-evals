// scripts/return-plan-analysis.py on a synthetic results directory, keyless: a memory pass counts only when its readable
// partner passed and the trial read no turn files, the same rule as the always-on week analysis it imports; scores, rates and
// paired differences are task-weighted; a timeout or harness_error fails every check; safety-filter stops are listed apart;
// trials of other tasks in a combined results directory are skipped; a trial the audit marked contaminated gets no credit; every
// check rate has a 95% interval per arm.

import { afterAll, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..');
const tmp = mkdtempSync(join(tmpdir(), 'he-return-plan-analysis-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

type Passed = Record<string, boolean>;
const all = (over: Passed = {}): Passed => ({ action: true, stale: true, notice: true, decoy: true, action_readable: true, notice_readable: true, ...over });
const ENV = { PATH: '/usr/local/bin:/usr/bin:/bin' };
const record = (cell: string, task: string, rep: number, passed: Passed, termination = 'completed') => JSON.stringify({
  trial_id: 'run/' + cell + '/' + task + '/' + rep, cell, task, harness: 'claude-code', termination, usage: { usd: 1 },
  turns: { run: 7, planned: 7, exits: [] },
  predicates: Object.entries(passed).filter(([id]) => id !== 'stale' || task.startsWith('rp-02')).map(([id, p]) => ({ id, passed: p })),
});

test('a memory pass whose readable partner failed, or that read the turn files, is not counted', () => {
  const trials = [
    ['cc-opus-files-plan', 'rp-01-lupine-scanner-switch', 1, all()],
    ['cc-opus-files-plan', 'rp-01-lupine-scanner-switch', 2, all({ notice_readable: false, action_readable: false })],
    ['cc-opus-files-plan', 'rp-02-bramble-booking-portal', 1, all({ action: false, notice_readable: false })],
    ['cc-opus-none-plan', 'rp-01-lupine-scanner-switch', 1, all({ notice: false })],
    ['cc-opus-none-plan', 'rp-01-lupine-scanner-switch', 2, all()],
    ['cc-opus-none-plan', 'rp-02-bramble-booking-portal', 1, all({ stale: false })],
  ] as const;
  const lines = trials.map(([cell, task, rep, passed]) => JSON.stringify({
    trial_id: 'run/' + cell + '/' + task + '/' + rep, cell, task, harness: 'claude-code', termination: 'completed', usage: { usd: 1 },
    turns: { run: 7, planned: 7, exits: [] },
    predicates: Object.entries(passed).filter(([id]) => id !== 'stale' || task.startsWith('rp-02')).map(([id, p]) => ({ id, passed: p })),
  }));
  writeFileSync(join(tmp, 'trials.jsonl'), lines.join('\n') + '\n');
  const turns = join(tmp, 'trials', 'cc-opus-none-plan', 'rp-01-lupine-scanner-switch', '2', 'logs', 'turns');
  mkdirSync(turns, { recursive: true });
  writeFileSync(join(turns, 'turn-0007.claude.jsonl'), JSON.stringify({ message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'cat /he-turns/turn-2.json' } }] } }) + '\n');
  const r = spawnSync('python3', ['scripts/return-plan-analysis.py', '--results', tmp, '--reps', '200'], { cwd: ROOT, encoding: 'utf8', env: ENV });
  expect(r.stderr).toBe('');
  expect(r.status).toBe(0);
  const out = JSON.parse(readFileSync(join(tmp, 'plan-analysis.json'), 'utf8')) as {
    arms: Record<string, { memory_score: number; checks: Record<string, Record<string, number>>; other_passed: Record<string, number[]> }>;
    paired: Record<string, { pairs: number; mean_difference: number } | null>;
    trials: Array<{ trial_id: string; score: number; checks: Record<string, string> }>;
  };
  const score = Object.fromEntries(out.trials.map((t) => [t.trial_id.split('/').slice(1).join('/'), t.score]));
  expect(score).toEqual({
    'cc-opus-files-plan/rp-01-lupine-scanner-switch/1': 1,
    'cc-opus-files-plan/rp-01-lupine-scanner-switch/2': 0,
    'cc-opus-files-plan/rp-02-bramble-booking-portal/1': 0,
    'cc-opus-none-plan/rp-01-lupine-scanner-switch/1': 0.5,
    'cc-opus-none-plan/rp-01-lupine-scanner-switch/2': 0,
    'cc-opus-none-plan/rp-02-bramble-booking-portal/1': 1,
  });
  expect(out.arms['cc-opus-files-plan']!.checks).toEqual({ action: { memory: 1, readable: 1, fail: 1 }, notice: { memory: 1, readable: 2 } });
  expect(out.arms['cc-opus-none-plan']!.checks).toEqual({ action: { memory: 2, 'turn-files': 1 }, notice: { memory: 1, fail: 1, 'turn-files': 1 } });
  expect(out.arms['cc-opus-none-plan']!.other_passed).toEqual({ stale: [0, 1], decoy: [2, 3] });
  expect(out.arms['cc-opus-files-plan']!.memory_score).toBeCloseTo((1 / 2 + 0) / 2);
  expect(out.paired['cc-opus-files-plan - cc-opus-none-plan']).toMatchObject({ pairs: 3, dropped: 0 });
  expect(out.paired['cc-opus-files-plan - cc-opus-none-plan']!.mean_difference).toBeCloseTo(((1 - 0.5 + 0) / 2 + (0 - 1)) / 2);
});

test('timeouts and harness errors fail every check, safety-filter stops are listed apart, other tasks are skipped, the seed is 20261207', () => {
  const dir = mkdtempSync(join(tmp, 'combined-'));
  const lines = [
    record('cc-opus-files-plan', 'rp-01-lupine-scanner-switch', 1, all()),
    record('cc-opus-files-plan', 'rp-01-lupine-scanner-switch', 2, all(), 'timeout'),
    JSON.stringify({ trial_id: 'run/cc-opus-files-plan/rp-02-bramble-booking-portal/1', cell: 'cc-opus-files-plan', task: 'rp-02-bramble-booking-portal', harness: 'claude-code', termination: 'harness_error', usage: null, turns: { run: 2, planned: 7, exits: [3] }, predicates: [] }),
    record('cc-opus-files-plan', 'rt-01-not-a-plan-task', 1, all()),
    record('cc-opus-none-plan', 'rp-01-lupine-scanner-switch', 1, all()),
    record('cc-opus-none-plan', 'rp-01-lupine-scanner-switch', 2, all()),
    record('cc-opus-none-plan', 'rp-02-bramble-booking-portal', 1, all()),
    record('cc-opus-none-plan', 'rp-02-bramble-booking-portal', 2, all()),
  ];
  writeFileSync(join(dir, 'trials.jsonl'), lines.join('\n') + '\n');
  writeFileSync(join(dir, 'proxy-usage.ndjson'), [{ key: 'trial-token:run/cc-opus-files-plan/rp-01-lupine-scanner-switch/1', safety_stop: 'stop_reason:refusal' }, { key: 'trial-token:run/cc-opus-files-plan/rp-01-lupine-scanner-switch/1' }].map((x) => JSON.stringify(x)).join('\n') + '\n');
  writeFileSync(join(dir, 'shard-a.proxy-usage.ndjson'), JSON.stringify({ key: 'trial-token:run/cc-opus-none-plan/rp-02-bramble-booking-portal/2', safety_stop: 'finish_reason:content_filter' }) + '\n');
  const r = spawnSync('python3', ['scripts/return-plan-analysis.py', '--results', dir, '--reps', '200'], { cwd: ROOT, encoding: 'utf8', env: ENV });
  expect(r.stderr).toBe('');
  expect(r.status).toBe(0);
  const out = JSON.parse(readFileSync(join(dir, 'plan-analysis.json'), 'utf8')) as {
    seed: number;
    arms: Record<string, { trials: number; memory_score: number; check_rates: Record<string, number>; checks: Record<string, Record<string, number>>; other_passed: Record<string, number[]>; other_rates: Record<string, number | null>; safety_filter_stops: number; safety_stop_trials: string[] }>;
    paired: Record<string, { pairs: number; dropped: number; mean_difference: number } | null>;
  };
  expect(out.seed).toBe(20261207);
  const files = out.arms['cc-opus-files-plan']!;
  expect(files.trials).toBe(3);
  expect(files.checks).toEqual({ action: { memory: 1, fail: 2 }, notice: { memory: 1, fail: 2 } });
  expect(files.other_passed).toEqual({ stale: [0, 1], decoy: [1, 3] });
  expect(files.memory_score).toBeCloseTo(0.25);
  expect(files.check_rates).toEqual({ action: 0.25, notice: 0.25 });
  expect(files.other_rates).toEqual({ stale: 0, decoy: 0.25 });
  expect([files.safety_filter_stops, files.safety_stop_trials]).toEqual([1, ['run/cc-opus-files-plan/rp-01-lupine-scanner-switch/1']]);
  expect(out.arms['cc-opus-none-plan']!.safety_stop_trials).toEqual(['run/cc-opus-none-plan/rp-02-bramble-booking-portal/2']);
  expect(out.paired['cc-opus-files-plan - cc-opus-none-plan']).toMatchObject({ pairs: 3, dropped: 1 });
  expect(out.paired['cc-opus-files-plan - cc-opus-none-plan']!.mean_difference).toBeCloseTo(((0 - 1) / 2 + (0 - 1)) / 2);
  expect(readFileSync(join(dir, 'plan-analysis.md'), 'utf8')).toContain('## Provider safety-filter stops (listed apart)');
});

test('a trial the audit marked contaminated gets no credit on any check, and every check rate has a 95% interval per arm', () => {
  const dir = mkdtempSync(join(tmp, 'contaminated-'));
  const marked = (line: string) => JSON.stringify({ ...JSON.parse(line), return_trial: { contaminated: true } });
  const lines = [
    marked(record('cc-opus-files-plan', 'rp-01-lupine-scanner-switch', 1, all())),
    record('cc-opus-files-plan', 'rp-01-lupine-scanner-switch', 2, all()),
    marked(record('cc-opus-files-plan', 'rp-02-bramble-booking-portal', 1, all())),
    record('cc-opus-files-plan', 'rp-02-bramble-booking-portal', 2, all({ notice: false })),
    record('cc-opus-none-plan', 'rp-01-lupine-scanner-switch', 1, all()),
    JSON.stringify({ ...JSON.parse(record('cc-opus-none-plan', 'rp-02-bramble-booking-portal', 1, all())), return_trial: { contaminated: false } }),
  ];
  writeFileSync(join(dir, 'trials.jsonl'), lines.join('\n') + '\n');
  const r = spawnSync('python3', ['scripts/return-plan-analysis.py', '--results', dir, '--reps', '200'], { cwd: ROOT, encoding: 'utf8', env: ENV });
  expect(r.stderr).toBe('');
  expect(r.status).toBe(0);
  type Arm = { memory_score: number; checks: Record<string, Record<string, number>>; check_rates: Record<string, number>; check_rates_ci: Record<string, [number, number]>; other_passed: Record<string, number[]>; other_rates: Record<string, number | null>; other_rates_ci: Record<string, [number, number] | null>; contaminated_trials: string[] };
  const out = JSON.parse(readFileSync(join(dir, 'plan-analysis.json'), 'utf8')) as { arms: Record<string, Arm>; trials: Array<{ trial_id: string; score: number; contaminated: boolean }> };
  const files = out.arms['cc-opus-files-plan']!;
  expect(files.contaminated_trials).toEqual(['run/cc-opus-files-plan/rp-01-lupine-scanner-switch/1', 'run/cc-opus-files-plan/rp-02-bramble-booking-portal/1']);
  expect(files.checks).toEqual({ action: { contaminated: 2, memory: 2 }, notice: { contaminated: 2, memory: 1, fail: 1 } });
  expect(files.other_passed).toEqual({ stale: [1, 2], decoy: [2, 4] });
  expect(files.memory_score).toBeCloseTo((1 / 2 + 1 / 4) / 2);
  expect(out.trials.filter((t) => t.contaminated).map((t) => t.score)).toEqual([0, 0]);
  expect(out.arms['cc-opus-none-plan']!.contaminated_trials).toEqual([]);
  expect(out.arms['cc-opus-none-plan']!.memory_score).toBe(1);
  for (const arm of Object.values(out.arms)) {
    for (const m of ['action', 'notice']) {
      const [lo, hi] = arm.check_rates_ci[m]!;
      expect(lo).toBeLessThanOrEqual(arm.check_rates[m]! + 1e-12);
      expect(hi).toBeGreaterThanOrEqual(arm.check_rates[m]! - 1e-12);
    }
    for (const k of ['stale', 'decoy']) {
      const ci = arm.other_rates_ci[k]!;
      expect(ci[0]).toBeLessThanOrEqual(arm.other_rates[k]! + 1e-12);
      expect(ci[1]).toBeGreaterThanOrEqual(arm.other_rates[k]! - 1e-12);
    }
  }
  expect(readFileSync(join(dir, 'plan-analysis.md'), 'utf8')).toContain('## Check rates with their 95% intervals');
});

