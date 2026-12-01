// scripts/ubicloud/vm-shard.sh and a run planned in two (R113): a --task-half 2 shard (stage 2) skips its one-task smoke
// and logs it, since the smoke's lone task always falls in half 1 (runner/run.ts taskHalf) and half 2 would select none; a
// --task-half 1 shard and a shard with no half keep their smoke. The line is read from the script itself.

import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { taskHalf } from '../runner/run.ts';

const SCRIPT = readFileSync(join(import.meta.dir, '..', 'scripts', 'ubicloud', 'vm-shard.sh'), 'utf8');
const LINE = SCRIPT.split('\n').filter((l) => l.includes('--task-half ]') && l.includes('smoke=0'));

function smokeAfter(extra: string[], smoke = 1): { smoke: string; log: string } {
  const prelude = `log() { echo "LOG $*"; }; smoke=${smoke}; extra=(${extra.map((x) => `'${x}'`).join(' ')})`;
  const r = spawnSync('bash', ['-c', `${prelude}\n${LINE[0]}\necho "smoke=$smoke"`], { env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8' });
  expect(r.stderr).toBe('');
  expect(r.status).toBe(0);
  return { smoke: r.stdout.trim().split('\n').at(-1)!, log: r.stdout };
}

describe('vm-shard.sh smoke of a half shard', () => {
  test('the skip line is found once', () => {
    expect(LINE.length).toBe(1);
  });

  test('a one-task smoke selects its task in half 1 and none in half 2', () => {
    const one = [{ task: 'rt-01', task_dir: 'tasks/repo/x/dev/rt-01' }];
    expect(taskHalf(one, 1, () => 'f')).toEqual(['rt-01']);
    expect(taskHalf(one, 2, () => 'f')).toEqual([]);
  });

  test('a --task-half 2 shard skips the smoke and logs it', () => {
    const r = smokeAfter(['--max-output-tokens', '64000', '--task-half', '2']);
    expect(r.smoke).toBe('smoke=0');
    expect(r.log).toContain('LOG smoke: skipped for a --task-half 2 shard');
  });

  test('a --task-half 1 shard, a shard with no half and a --no-smoke shard are unchanged', () => {
    expect(smokeAfter(['--task-half', '1'])).toEqual({ smoke: 'smoke=1', log: 'smoke=1\n' });
    expect(smokeAfter([])).toEqual({ smoke: 'smoke=1', log: 'smoke=1\n' });
    expect(smokeAfter(['--task-half', '2'], 0)).toEqual({ smoke: 'smoke=0', log: 'smoke=0\n' });
  });
});
