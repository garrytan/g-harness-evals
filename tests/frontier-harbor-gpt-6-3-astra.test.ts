import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadPin } from '../scripts/frontier-harbor/materialize.ts';
import { scanRefusals } from '../scripts/frontier-harbor/refusals.ts';
import { infraClass, readHostContainerInfra, type HarborTrial, type UsageLine } from '../scripts/frontier-harbor/to-trials.ts';

const ROOT = resolve(import.meta.dir, '..');
const HERE = join(ROOT, 'scripts/frontier-harbor');
const PATH = process.env.PATH ?? '/usr/bin:/bin';
const ASTRA = 'openai:gpt-6.3-astra';
const HARNESSES = ['codex', 'hermes', 'openclaw', 'pi', 'qm'] as const;

const tmp = mkdtempSync(join(tmpdir(), 'frontier-astra-63-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let seq = 0;

const renderSettings = (harness: string, token = 'trial-token:astra63.' + 'a'.repeat(32)) => {
  const r = spawnSync(
    'python3',
    [join(HERE, 'frontier_settings.py'), harness, ASTRA, 'http://172.17.0.1:8790/trial-astra/openai', token],
    { env: { PATH }, encoding: 'utf8' },
  );
  if (r.status !== 0) throw new Error(r.stderr);
  return JSON.parse(r.stdout) as { env: Record<string, string>; config: any; settings: Record<string, any> };
};

describe('openai:gpt-6.3-astra on the frontier Harbor path', () => {
  test('pin.json registers GPT-6.3 Astra across all five OpenAI-native harnesses and pins QM at 85740a70', () => {
    const pin = loadPin();
    expect(pin.models[ASTRA]).toMatchObject({
      provider: 'openai',
      context_window: 1_050_000,
      max_output_tokens: 128_000,
      harnesses: ['codex', 'hermes', 'openclaw', 'pi', 'qm'],
    });
    const qmPin = JSON.parse(readFileSync(join(ROOT, 'harnesses/qm/pin.json'), 'utf8'));
    expect(qmPin.commit).toBe('85740a70a6be4fa58c9e5e4003ea23dfcb7c7c21');
    expect((pin.harnesses.qm as any).commit).toBe(qmPin.commit);
    expect((pin.harnesses.qm as any).models).toContain(ASTRA);
  });

  test('frontier_settings.py pins effort high across all five harnesses with zero token leaks', () => {
    const token = 'trial-token:astra-check.' + 'b'.repeat(32);
    for (const h of HARNESSES) {
      const out = renderSettings(h, token);
      expect(JSON.stringify(out.config ?? {})).not.toContain(token);
      expect(JSON.stringify(out.settings)).not.toContain(token);
      expect(out.settings.effort.requested).toBe('high');
      expect(out.settings.max_output_tokens.value).toBe(128_000);
      expect(out.settings.context_window.value).toBe(h === 'codex' ? 872_000 : 1_050_000);
    }
    const qm = renderSettings('qm');
    expect(qm.settings.endpoint.slot_models).toEqual([ASTRA, 'openai:gpt-5.6-luna']);
    const codex = renderSettings('codex');
    expect(codex.config.model).toBe('gpt-6.3-astra');
    expect(codex.config.model_reasoning_effort).toBe('high');
    const pi = renderSettings('pi');
    expect(pi.config).toMatchObject({ contextWindow: 1_050_000, maxTokens: 128_000 });
    expect((pi as any).harbor_kwargs).toMatchObject({ thinking: 'high', model_api: 'openai-responses' });
  });

  test('refusals.ts detects OpenAI cyber_policy, content_filter, and refusal markers from proxy-usage.ndjson', () => {
    const root = join(tmp, 'refusals-' + ++seq);
    mkdirSync(join(root, 'trials', 'astra-codex', 'task-a', 'a1'), { recursive: true });
    mkdirSync(join(root, 'trials', 'astra-pi', 'task-b', 'a1'), { recursive: true });
    mkdirSync(join(root, 'trials', 'astra-hermes', 'task-c', 'a1'), { recursive: true });
    const rows = [
      { trial_id: 't1', cell: 'astra-codex', task: 'task-a', harness: 'codex', model: ASTRA, grade: 'fail', termination: 'completed', paths: { trial_dir: 'trials/astra-codex/task-a/a1' }, frontier: { harbor_trial: 'ht1', attempt: 1 } },
      { trial_id: 't2', cell: 'astra-pi', task: 'task-b', harness: 'pi', model: ASTRA, grade: 'fail', termination: 'completed', paths: { trial_dir: 'trials/astra-pi/task-b/a1' }, frontier: { harbor_trial: 'ht2', attempt: 1 } },
      { trial_id: 't3', cell: 'astra-hermes', task: 'task-c', harness: 'hermes', model: ASTRA, grade: 'pass', termination: 'completed', paths: { trial_dir: 'trials/astra-hermes/task-c/a1' }, frontier: { harbor_trial: 'ht3', attempt: 1 } },
    ];
    writeFileSync(join(root, 'trials.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
    const usage = [
      { key: 'ht1', outcome: 'forwarded', status: 400, provider: 'openai', model: 'gpt-6.3-astra', safety_stop: 'error:cyber_policy' },
      { key: 'ht2', outcome: 'forwarded', status: 200, provider: 'openai', model: 'gpt-6.3-astra', safety_stop: 'incomplete_details:content_filter', finish_reason: 'incomplete:content_filter' },
      { key: 'ht3', outcome: 'forwarded', status: 200, provider: 'openai', model: 'gpt-6.3-astra', finish_reason: 'completed' },
    ];
    writeFileSync(join(root, 'proxy-usage.ndjson'), usage.map(u => JSON.stringify(u)).join('\n') + '\n');
    const report = scanRefusals([root]);
    expect(report.trial_ids).toEqual(['t1', 't2']);
    expect(report.by_cell['astra-codex']).toEqual({ trials: 1, pass: 0, fail: 1 });
    expect(report.by_cell['astra-pi']).toEqual({ trials: 1, pass: 0, fail: 1 });
  });

  test('to-trials.ts merges host container-infra.json + qm-core-infra.json, ignores symlinks, and enforces OOM/cap precedence', () => {
    const dir = join(tmp, 'infra-' + ++seq);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'container-infra.json'), JSON.stringify({ oom_killed: false, container_mem_limit_mb: 8192, container_mem_reservation_mb: 2048, container_cpus: 2 }));
    writeFileSync(join(dir, 'qm-core-infra.json'), JSON.stringify({ oom_killed: true, container_mem_limit_mb: 4096 }));
    const merged = readHostContainerInfra(dir);
    expect(merged).toEqual({
      present: true,
      oom_killed: true,
      container_mem_limit_mb: 8192,
      container_mem_reservation_mb: 2048,
      container_cpus: 2,
    });

    const symDir = join(tmp, 'infra-sym-' + ++seq);
    mkdirSync(symDir, { recursive: true });
    symlinkSync(join(dir, 'qm-core-infra.json'), join(symDir, 'container-infra.json'));
    expect(readHostContainerInfra(symDir).present).toBe(false);

    const h: HarborTrial = { name: 'ht-oom', dir, task: 't', cell: 'c', attempt: 1, model: ASTRA, started_at: '2026-12-11T00:00:00Z', finished_at: '2026-12-11T00:01:00Z', finished: true, reward: 1, exception: null };
    const okLines: UsageLine[] = [{ at: '2026-12-11T00:00:10Z', key: 'ht-oom', provider: 'openai', route: '/v1/responses', model: 'gpt-6.3-astra', outcome: 'forwarded', status: 200 }];
    expect(infraClass(h, true, okLines, null, null, false, false, { containerOom: true })).toBe('container_oom');

    const capLines: UsageLine[] = [{ at: '2026-12-11T00:00:10Z', key: 'ht-oom', provider: 'openai', route: '/v1/responses', model: 'gpt-6.3-astra', outcome: 'refused', status: 402 }];
    expect(infraClass(h, true, capLines, null, null, false, false, { containerOom: true })).toBe('lease_refused');
  });

  test('vm-run.sh enables --reservation-wait-ms 60000 for high-tier concurrent leases', () => {
    const vmRun = readFileSync(join(HERE, 'vm-run.sh'), 'utf8');
    expect(vmRun).toContain('--reservation-wait-ms 60000');
  });

  test('plan.ts emits cap_drop=["CAP_NET_RAW"] on QM jobs and leaves non-QM jobs unchanged', async () => {
    const { loadPlan, shardJobs } = await import('../scripts/frontier-harbor/plan.ts');
    const dir = join(tmp, 'plan-capdrop-' + ++seq);
    mkdirSync(dir, { recursive: true });
    const pf = join(dir, 'prereg.json');
    writeFileSync(pf, JSON.stringify({
      schema: 'frontier-harbor/1',
      run_id: 'test-capdrop',
      task_list: { file: 'scripts/frontier-harbor/pin.json' },
      shared_order_seed: 'harn50-frontier-2026-11-07',
      cap_usd: 200,
      reserve_usd: 0,
      concurrency: 1,
      cells: [
        { id: 'c-qm', model: 'openai:gpt-6.2-sol', harness: 'qm', attempts: 1, tasks: { from: 0, to: 1 }, stage: 'core', priority: 1 },
        { id: 'c-pi', model: 'openai:gpt-6.2-sol', harness: 'pi', attempts: 1, tasks: { from: 0, to: 1 }, stage: 'core', priority: 2 },
      ],
      shards: [{ name: 's1', cells: ['c-qm', 'c-pi'], lease_usd: 100 }],
    }));
    const jobs = shardJobs(loadPlan(pf), 's1', join(dir, 'run'), 'http://127.0.0.1:8791');
    const qmJob = jobs.find(j => j.cell === 'c-qm')!;
    const piJob = jobs.find(j => j.cell === 'c-pi')!;
    expect((qmJob.config.environment as any).kwargs).toEqual({ cap_drop: ['CAP_NET_RAW'] });
    expect((piJob.config.environment as any).kwargs).toBeUndefined();
  });
});
