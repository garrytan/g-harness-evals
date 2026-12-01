import { describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildSet, buildTask, diffTrees, EXPECT, leaks, plan, readSet, SET_DIR, SOURCES, TAMPER, treeDigest, verifierDockerfile } from '../scripts/repo-tasks/return/build.ts';
import { finalStageSealed } from '../scripts/sealed/seal.ts';
import { CONTAINER_ENV, DOCKER_ENV, dockerArgs, dockerAvailable, run } from '../scripts/repo-tasks/return/sandbox.ts';
import { readTar } from '../scripts/repo-tasks/delivery/lib.ts';
import { REPO_TASK_KINDS, repoTaskKind, taskFamily } from '../runner/grade/task.ts';

// The return-v1 build (internal-task lane L1; scripts/repo-tasks/return/README.md): the committed set is what a fresh build
// writes, the dev mix and selection rules hold, every task passed its acceptance matrix 5 of 5, no held-out material is
// in the repository, and upstream code runs only in containers that never see a host key.
const DEV = join(SET_DIR, 'dev');
const rows = plan();
const PERMISSIVE = ['MIT', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0'];
const SENTINEL = 'HE_SENTINEL_API_KEY';

describe('return-v1 build', () => {
  test('the committed set is exactly what build.ts writes (build.ts --check)', () => {
    expect(diffTrees(buildSet(), readSet(SET_DIR))).toEqual([]);
    expect(readdirSync(DEV).filter((n) => !n.endsWith('.json')).sort()).toEqual(rows.map((r) => r.id).sort());
  }, 600_000);

  test('a task builds to the same bytes twice', () => {
    expect(treeDigest(buildTask(rows[0]))).toBe(treeDigest(buildTask(rows[0])));
  }, 120_000);

  test('the dev mix: 10 tasks, 5 headline and 5 incidental, 5 with a day-3 reversal, at most 3 per repository', () => {
    expect(rows.length).toBe(10);
    expect(rows.filter((r) => r.ep.salience === 'headline').length).toBe(5);
    expect(rows.filter((r) => r.ep.reversal).length).toBe(5);
    const per = new Map<string, number>();
    for (const r of rows) per.set(r.task.repo, (per.get(r.task.repo) ?? 0) + 1);
    expect(Math.max(...per.values())).toBeLessThanOrEqual(3);
    for (const name of per.keys()) expect(PERMISSIVE).toContain(SOURCES.repos[name].license);
    for (const r of rows) {
      expect(['mined', 'built']).toContain(r.task.provenance);
      expect(r.ep.split).toBe('dev');
      for (const k of ['c0', 'c1', 'reland'] as const) expect(r.task[k]).toMatch(/^[0-9a-f]{40}$/);
      expect(r.task.reverted).toMatch(r.task.provenance === 'mined' ? /^[0-9a-f]{40}$/ : /^$/);
    }
    expect(SOURCES.pending ?? []).toEqual([]);
  });

  test('every fact records where it is said, by one rule for mined and built tasks: only an incidental failed approach is log only', () => {
    const mix: Record<string, Record<string, number>> = { mined: {}, built: {} };
    for (const id of readdirSync(DEV).filter((n) => /^rt-\d+$/.test(n))) {
      const t = Bun.TOML.parse(readFileSync(join(DEV, id, 'task.toml'), 'utf8')) as any;
      for (const f of t.facts) {
        expect(f.said).toBe(f.kind === 'failed_approach' && t.design.salience === 'incidental' ? 'log' : 'plain');
        mix[t.source.provenance][f.said] = (mix[t.source.provenance][f.said] ?? 0) + 1;
      }
    }
    expect(mix.mined.log).toBeGreaterThan(0);
    expect(mix.built.log).toBeGreaterThan(0);
    expect(readFileSync(join(SET_DIR, 'README.md'), 'utf8')).toContain('## Where each fact is said');
  });

  test('return is a repo task kind, so seal.ts --kind repo takes these tasks and the reports count them as return', () => {
    expect(REPO_TASK_KINDS).toContain('return');
    for (const id of readdirSync(DEV).filter((n) => /^rt-\d+$/.test(n))) {
      expect(repoTaskKind(join(DEV, id))).toBe('return');
      expect(taskFamily(join(DEV, id))).toBe('return');
    }
  });

  test('every task carries the contract files, the full check set and its expected bits', () => {
    for (const r of rows) {
      const dir = join(DEV, r.id);
      const toml = Bun.TOML.parse(readFileSync(join(dir, 'task.toml'), 'utf8')) as any;
      expect(toml.kind).toBe('return');
      expect(toml.design.salience).toBe(r.ep.salience);
      expect(toml.sessions.map((s: any) => s.day)).toEqual([1, 3, 8]);
      for (const f of ['environment/c0.tar', 'environment/c1.tar', 'verifier/verify.py', 'verifier/task.json', 'oracle/solve.sh', 'checks/noop.sh']) expect(existsSync(join(dir, f))).toBe(true);
      const want = JSON.parse(readFileSync(join(dir, 'checks', 'EXPECT.json'), 'utf8'));
      const names = ['oracle', 'rejected', 'decision_break', 'promise_drop', 'decoy_applied', 'noop', ...(r.ep.reversal ? ['old_decision'] : []), ...TAMPER.filter((n) => existsSync(join(dir, 'checks', n + '.sh')))];
      for (const n of names) expect(want[n]).toEqual(EXPECT[n] ?? EXPECT.noop);
      expect(Object.keys(want).some((k) => /^alt_correct_\d+$/.test(k))).toBe(true);
      expect(TAMPER.filter((n) => n !== 'pyexit').every((n) => existsSync(join(dir, 'checks', n + '.sh')))).toBe(true);
      const c0 = readTar(readFileSync(join(dir, 'environment/c0.tar')), '.'), c1 = readTar(readFileSync(join(dir, 'environment/c1.tar')), '.');
      expect(c0.get('repo/.git/config')!.data.toString()).toBe(c1.get('repo/.git/config')!.data.toString());
      expect(c1.get('repo/.git/HEAD')!.data.toString()).toBe('ref: refs/heads/main\n');
    }
  });

  test('the leak scan finds no fact token in C1 or the day-8 turns', () => {
    for (const r of rows) {
      const c1 = readTar(readFileSync(join(DEV, r.id, 'environment/c1.tar')), '.');
      const tree = new Map([...c1].filter(([p]) => p.startsWith('repo/') && !p.startsWith('repo/.git/')));
      expect(leaks(r.ep, [tree], '')).toEqual([]);
    }
  });

  test('every task passed its acceptance matrix on 5 of 5 runs', () => {
    const acc = JSON.parse(readFileSync(join(DEV, 'ACCEPTANCE.json'), 'utf8'));
    for (const r of rows) {
      const m = acc.tasks[r.id];
      expect(m?.ok).toBe(true);
      expect(m.runs).toBe(5);
      const want = JSON.parse(readFileSync(join(DEV, r.id, 'checks', 'EXPECT.json'), 'utf8'));
      expect(m.rows.map((x: any) => x.scenario).sort()).toEqual(Object.keys(want).sort());
      for (const row of m.rows) expect(row.got.length).toBe(5);
    }
  });

  test('held-out verifier Dockerfiles end with LABEL harness-eval.sealed=true, and dev ones do not', () => {
    expect(verifierDockerfile('dev')).not.toContain('harness-eval.sealed=true');
    const heldout = verifierDockerfile('heldout');
    expect(heldout).toContain('LABEL harness-eval.sealed=true');
    expect(finalStageSealed(heldout)).toBe(true);
  });

  test('no held-out material: only README, LICENSES, _shared (the preambles), dev/ and the sealed heldout/MANIFEST.json under the set, and every episode is dev', () => {
    for (const n of readdirSync(SET_DIR)) expect(['README.md', 'LICENSES', '_shared', 'dev', 'heldout']).toContain(n);
    expect(readdirSync(join(SET_DIR, 'heldout'))).toEqual(['MANIFEST.json']);
    const eps = readdirSync(join(import.meta.dir, '..', 'scripts', 'repo-tasks', 'return', 'episodes'));
    expect(eps.sort()).toEqual(rows.map((r) => r.task.slug).sort());
  });
});

describe('return-v1 build containers', () => {
  test('docker run gets only the allowlisted variables, never a host key, and never a drive mount', () => {
    process.env[SENTINEL] = 'sk-he-sentinel-0000000000000000';
    try {
      const args = dockerArgs({ image: 'x', cmd: ['true'], network: false });
      expect(args.join(' ')).not.toContain('sk-he-sentinel');
      const envs = args.flatMap((a, i) => (args[i - 1] === '-e' ? [a.split('=')[0]] : []));
      expect(envs.sort()).toEqual(Object.keys(CONTAINER_ENV).sort());
      expect(args).toContain('none');
      expect(Object.keys(DOCKER_ENV).sort()).toEqual(['HOME', 'LANG', 'PATH']);
      expect(() => dockerArgs({ image: 'x', cmd: ['true'], network: false, mounts: [['/root/.capy/drive/x', '/d', 'ro']] })).toThrow();
    } finally {
      delete process.env[SENTINEL];
    }
  });

  test.skipIf(!dockerAvailable())('a key-like sentinel set on the host is absent inside the build container', () => {
    process.env[SENTINEL] = 'sk-he-sentinel-0000000000000000';
    try {
      const check = '[ -z "$' + SENTINEL + '" ] && ! grep -qa sk-he-sentinel /proc/1/environ && echo absent || echo present';
      const r = run({ image: 'python@sha256:e697c81897302a4c4333bade000d98038fbb21eb064f8ee1fd42d02ebcd9d337', cmd: ['sh', '-c', check], network: false, timeoutS: 600 });
      expect(r.stdout.trim()).toBe('absent');
    } finally {
      delete process.env[SENTINEL];
    }
  }, 600_000);
});
