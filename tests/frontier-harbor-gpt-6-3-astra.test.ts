import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadPin } from '../scripts/frontier-harbor/materialize.ts';
import { scanRefusals } from '../scripts/frontier-harbor/refusals.ts';
import { buildHarborScoring, infraClass, readHostContainerInfra, type HarborTrial, type UsageLine } from '../scripts/frontier-harbor/to-trials.ts';
import { buildTrialInfra } from '../runner/infra.ts';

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
    writeFileSync(join(dir, 'container-infra.json'), JSON.stringify({ host_cpus: 4, host_ram_mb: 16384, oom_killed: false, container_mem_limit_mb: 8192, container_mem_reservation_mb: 2048, container_cpus: 2 }));
    writeFileSync(join(dir, 'qm-core-infra.json'), JSON.stringify({ host_cpus: 8, host_ram_mb: 32768, oom_killed: true, container_mem_limit_mb: 4096 }));
    const merged = readHostContainerInfra(dir);
    expect(merged).toEqual({
      present: true,
      host_cpus: 4,
      host_ram_mb: 16384,
      oom_killed: true,
      container_mem_limit_mb: 8192,
      container_mem_reservation_mb: 2048,
      container_cpus: 2,
    });

    // Offline reconversion preserves recorded execution-VM host hardware and never probes the converter machine when absent.
    const preserved = buildTrialInfra({ hostCpus: merged.host_cpus, hostRamMb: merged.host_ram_mb, skipHostProbe: true, oomKilled: merged.oom_killed });
    expect(preserved.host_cpus).toBe(4);
    expect(preserved.host_ram_mb).toBe(16384);
    const missingHost = buildTrialInfra({ hostCpus: null, hostRamMb: null, skipHostProbe: true, oomKilled: false });
    expect(missingHost.host_cpus).toBeNull();
    expect(missingHost.host_ram_mb).toBeNull();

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

  test('CANONICAL_PRICING, plan.ts, and MeteringProxy reconcile GPT-6.3 Astra standard and >272k tiers to $0.000000', async () => {
    const { CANONICAL_PRICING } = await import('../runner/pricing/model-pricing.ts');
    const { BudgetRun } = await import('../runner/ledger/budget-ledger.ts');
    const { MeteringProxy } = await import('../runner/proxy/metering-proxy.ts');
    const { loadPlan } = await import('../scripts/frontier-harbor/plan.ts');

    expect(CANONICAL_PRICING[ASTRA]).toMatchObject({ input: 8, output: 40, cache_read: 0.4 });
    expect(CANONICAL_PRICING[ASTRA]!.long_prompt).toMatchObject({ threshold_tokens: 272_000, input: 16, output: 60, cache_read: 0.8 });

    const mkPrereg = (harnesses: readonly string[]) => {
      const d = join(tmp, 'astra-plan-' + ++seq);
      mkdirSync(d, { recursive: true });
      const pf = join(d, 'prereg.json');
      writeFileSync(pf, JSON.stringify({
        schema: 'frontier-harbor/1',
        run_id: 'astra-test',
        task_list: { file: 'scripts/frontier-harbor/pin.json' },
        shared_order_seed: 'harn50-frontier-2026-11-07',
        cap_usd: 300,
        reserve_usd: 0,
        concurrency: 2,
        cells: harnesses.map((harness, i) => ({
          id: 'astra-' + harness,
          model: ASTRA,
          harness,
          attempts: 1,
          tasks: { from: 0, to: 2 },
          stage: 'core',
          priority: i + 1,
        })),
        shards: [{ name: 's1', cells: harnesses.map(h => 'astra-' + h), lease_usd: 200 }],
      }));
      return pf;
    };
    const plan = loadPlan(mkPrereg(HARNESSES));
    expect(plan.cells.map(c => c.harness)).toEqual([...HARNESSES]);
    for (const bad of ['claude-code', 'gemini-cli', 'grok-build', 'muse-code']) {
      expect(() => loadPlan(mkPrereg([bad]))).toThrow(/^HE-FRONTIER-012 /);
    }
    expect(() => loadPlan(mkPrereg(['cursor']))).toThrow(/^HE-CURSOR-001 /);

    const dir = join(tmp, 'proxy-astra-' + ++seq);
    mkdirSync(dir, { recursive: true });
    let callNum = 0;
    const upstream = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch() {
        callNum++;
        // Call 1: <=272k tier (20k total input, 10k cached, 2k output) => (10k*8 + 10k*0.4 + 2k*40)/1e6 = $0.164
        // Call 2: >272k tier (300k total input, 100k cached, 2k output) => (200k*16 + 100k*0.8 + 2k*60)/1e6 = $3.400
        const usage = callNum === 1
          ? { input_tokens: 20_000, input_tokens_details: { cached_tokens: 10_000 }, output_tokens: 2_000, total_tokens: 22_000 }
          : { input_tokens: 300_000, input_tokens_details: { cached_tokens: 100_000 }, output_tokens: 2_000, total_tokens: 302_000 };
        return Response.json({
          id: 'resp_' + callNum,
          object: 'response',
          status: 'completed',
          model: 'gpt-6.3-astra',
          output: [{ type: 'message', id: 'msg_' + callNum, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'ok' }] }],
          usage,
        });
      },
    });
    const ledgerPath = join(dir, 'ledger.sqlite');
    const usageLog = join(dir, 'usage.ndjson');
    const lease = BudgetRun.openLease({ runId: 'astra-test', leaseUsd: 40, ledgerPath, runner: 'test', maxOutputTokens: 128_000, newRun: true });
    const proxy = new MeteringProxy({
      hostname: '127.0.0.1',
      port: 0,
      upstream: { openai: 'http://127.0.0.1:' + upstream.port },
      policy: { lease, env: { OPENAI_API_KEY: 'fake-key' }, allowModels: [ASTRA], maxOutputTokens: 128_000, usageLog },
    });
    proxy.start();
    try {
      const token = 'trial-token:slot-astra.' + 'e'.repeat(32);
      proxy.bind('slot-astra', 'trial-astra-1', token, [ASTRA]);
      for (let i = 0; i < 2; i++) {
        const res = await fetch('http://127.0.0.1:' + proxy.port + '/slot-astra/openai/v1/responses', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
          body: JSON.stringify({ model: 'gpt-6.3-astra', reasoning: { effort: 'high' }, input: 'hi' }),
        });
        expect(res.status).toBe(200);
      }
      await proxy.finalize('trial-astra-1');
      const fwd = readFileSync(usageLog, 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(l => l.outcome === 'forwarded');
      expect(fwd.length).toBe(2);
      expect(fwd[0].actual_usd).toBeCloseTo(0.164, 9);
      expect(fwd[1].actual_usd).toBeCloseTo(3.400, 9);
      const state = lease.leaseState();
      expect(Math.abs(state.settled_usd - (fwd[0].actual_usd + fwd[1].actual_usd))).toBeLessThan(1e-9);
    } finally {
      proxy.stop();
      upstream.stop(true);
    }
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

  test('buildHarborScoring keeps unobserved submission, build, and hygiene checks null on both pass and fail trials', () => {
    const failed = buildHarborScoring({ grade: 'fail', reward: 0, bound: true, wallMs: 12_345, usage: { requests: 4, input_tokens: 1000, output_tokens: 200, cached_tokens: 500, usd: 0.05 } });
    expect(failed.reward_channels).toMatchObject({ pass: false, reward: 0, overall_score: 0, checks_passed: 0, checks_total: 1, submission_exists: null, build_ok: null });
    expect(failed.eval_axes?.outcome).toMatchObject({ pass: false, submission_exists: null, build_ok: null });
    expect(failed.eval_axes?.style_hygiene.clean).toBeNull();
    expect(failed.eval_axes?.process).toMatchObject({ skill_or_tool_activated: null, verify_loop_observed: null, steps_completed: 1, steps_planned: 1 });

    const passed = buildHarborScoring({ grade: 'pass', reward: 1, bound: true, wallMs: 9_000, usage: null });
    expect(passed.reward_channels).toMatchObject({ pass: true, reward: 1, overall_score: 1, checks_passed: 1, checks_total: 1, submission_exists: null, build_ok: null });
    expect(passed.eval_axes?.style_hygiene.clean).toBeNull();

    const ungraded = buildHarborScoring({ grade: 'n/a', reward: null, bound: false, wallMs: 0, usage: null });
    expect(ungraded).toEqual({});
  });
});
