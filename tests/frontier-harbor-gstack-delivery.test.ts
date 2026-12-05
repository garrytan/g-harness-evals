// Keyless: gstack from the offline bundle on Terminal-Bench 2.1 (plan.ts gstack_delivery), and what to-trials.ts
// makes of its trials: the OpenAI served-model check, the workspace git setup, the web tools offered and the delivery's
// own codes, each its own infra class.
//
// Value: protects=a gstack_delivery job carries the arm, the bundle only on install arms and workspace_git on every cell;
// a trial another OpenAI model answered, whose git setup failed, that was offered a web tool or whose arm did not set up
// is an infra_error with its own class and never a scored row; fails_when=a none shard gets the bundle, an install shard
// runs without it, a dated Sol snapshot is read as a mismatch, or one of the four classes is lost; seam=plan.ts loadPlan
// and shardJobs, to-trials.ts infraClass, servedModels and convert on a fixture shard; no_claim=Harbor, a VM, a real
// gstack install or a live OpenAI answer (the pilot checks those).
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { CAPTURE_FILE } from '../runner/proxy/capture.ts';
import { loadPin } from '../scripts/frontier-harbor/materialize.ts';
import { loadPlan, shardJobs } from '../scripts/frontier-harbor/plan.ts';
import { convert, infraClass, servedAs, servedModels, type HarborTrial, type UsageLine } from '../scripts/frontier-harbor/to-trials.ts';

const ROOT = resolve(import.meta.dir, '..');
const FIXTURE = join(ROOT, 'tests/fixtures/frontier-harbor/prereg.json');
const tmp = mkdtempSync(join(tmpdir(), 'gstack-delivery-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;
const fresh = (name: string) => { const d = join(tmp, name + '-' + ++n); mkdirSync(d, { recursive: true }); return d; };
const SOL = 'openai:gpt-6.2-sol';
const CELLS: Array<[string, string, string]> = [['sol-h-none', 'hermes', 'none'], ['sol-h-inst', 'hermes', 'installed'], ['sol-o-told', 'openclaw', 'skill']];

function prereg(edit: (p: any) => void = () => {}) {
  const p = JSON.parse(readFileSync(FIXTURE, 'utf8'));
  p.gstack_delivery = { install: 'bundle', kind: 'build-check', workspace_git: true };
  p.cells = CELLS.map(([id, harness, arm], i) => ({ id, model: SOL, harness, arm, attempts: 1, tasks: { from: 0, to: 3 }, stage: 'core', priority: i + 1 }));
  p.shards = [{ name: 'none', cells: ['sol-h-none'], lease_usd: 100 }, { name: 'gs', cells: ['sol-h-inst', 'sol-o-told'], lease_usd: 200 }];
  edit(p);
  const f = join(fresh('prereg'), 'prereg.json');
  writeFileSync(f, JSON.stringify(p));
  return f;
}

describe('plan.ts gstack_delivery', () => {
  test('a Terminal-Bench 2.1 run with hermes and openclaw cells on the none, installed and skill arms loads', () => {
    expect(loadPlan(prereg()).cells.map((c) => c.arm)).toEqual(['none', 'installed', 'skill']);
  });
  test('it refuses another arm, another harness, a gstack block, repo_tasks and any other install or kind', () => {
    expect(() => loadPlan(prereg((p) => { p.cells[1].arm = 'hook'; }))).toThrow(/with gstack_delivery, arm must be one of none, installed, skill/);
    expect(() => loadPlan(prereg((p) => { p.cells[1].harness = 'pi'; }))).toThrow(/gstack_delivery runs on hermes and openclaw cells/);
    expect(() => loadPlan(prereg((p) => { p.gstack_delivery.install = 'network'; }))).toThrow(/gstack_delivery must be/);
    expect(() => loadPlan(prereg((p) => { p.gstack_delivery.kind = 'review'; }))).toThrow(/gstack_delivery must be/);
    expect(() => loadPlan(prereg((p) => { p.gstack_delivery.workspace_git = 'yes'; }))).toThrow(/workspace_git must be true or false/);
    expect(() => loadPlan(prereg((p) => { delete p.gstack_delivery; }))).toThrow(/arm applies to repo_tasks only/);
  });
  test('jobs: the delivery kwarg on every cell, the bundle only on install arms, workspace_git on every environment', () => {
    const plan = loadPlan(prereg());
    const pin = loadPin();
    const none = shardJobs(plan, 'none', '/run', 'http://127.0.0.1:8791', pin);
    const kw = (j: { config: Record<string, unknown> }) => (j.config as any).agents[0].kwargs.delivery;
    const tasks = (j: { config: Record<string, unknown> }) => ((j.config as any).tasks as Array<{ path: string }>).map((t) => t.path.split('/').at(-1)!);
    expect(none.map(kw)).toEqual([{ arm: 'none', install: 'bundle', kinds: Object.fromEntries(tasks(none[0]!).map((t) => [t, 'build-check'])) }]);
    expect(none.map((j) => (j.config as any).environment)).toEqual([{ import_path: 'egress:BlocklistDockerEnvironment', delete: true, kwargs: { workspace_git: true } }]);
    expect(() => shardJobs(plan, 'none', '/run', 'http://127.0.0.1:8791', pin, { gstackBundle: '/b.tgz', gstackBundleCheck: '/b.json' })).toThrow(/installs no gstack, so it takes no gstack bundle/);
    expect(() => shardJobs(plan, 'gs', '/run', 'http://127.0.0.1:8791', pin)).toThrow(/needs --gstack-bundle and --gstack-bundle-check/);
    const gs = shardJobs(plan, 'gs', '/run', 'http://127.0.0.1:8791', pin, { gstackBundle: '/b.tgz', gstackBundleCheck: '/b.json' });
    expect(gs.map((j) => [j.cell, kw(j).arm, kw(j).bundle, kw(j).bundle_check])).toEqual([['sol-h-inst', 'installed', '/b.tgz', '/b.json'], ['sol-o-told', 'skill', '/b.tgz', '/b.json']]);
    expect(gs.every((j) => (j.config as any).environment.kwargs.workspace_git === true)).toBe(true);
  });
  test('a run without gstack_delivery gets no environment kwargs and no delivery kwarg (unchanged)', () => {
    const jobs = shardJobs(loadPlan(FIXTURE), 's1', '/run', 'http://127.0.0.1:8791');
    expect(jobs.every((j) => (j.config as any).environment.kwargs === undefined && (j.config as any).agents[0].kwargs.delivery === undefined)).toBe(true);
  });
});

describe('the served-model check', () => {
  const line = (served: string | undefined, extra: Partial<UsageLine> = {}): UsageLine => ({ at: '2026-11-26T00:00:00Z', key: 't', provider: 'openai', route: '/v1/responses', model: 'gpt-6.2-sol', outcome: 'forwarded', status: 200, ...(served ? { served_model: served } : {}), ...extra });
  test('the model itself or a dated snapshot of it names the cell model; anything else does not', () => {
    expect(servedAs(SOL, 'gpt-6.2-sol')).toBe(true);
    expect(servedAs(SOL, 'gpt-6.2-sol-2026-11-01')).toBe(true);
    expect(servedAs(SOL, 'gpt-6.1-sol')).toBe(false);
    expect(servedAs(SOL, 'gpt-6.2-sol-mini')).toBe(false);
    expect(servedAs(SOL, 'gpt-6x2-sol')).toBe(false);
  });
  test('only forwarded 2xx lines for the cell model count, and lines with no served model are counted apart', () => {
    const lines = [line('gpt-6.2-sol'), line('gpt-6.2-sol'), line(undefined), line('gpt-6.1-sol', { status: 500 }), line('gpt-6-luna', { model: 'gpt-6-luna' }), line('x', { outcome: 'refused' })];
    expect(servedModels(lines, SOL)).toEqual({ served_models: { 'gpt-6.2-sol': 2 }, served_model_missing: 1 });
  });
  test('infra order: model_mismatch and workspace_git after openrouter_limit, web_tool_offered after gstack_contaminated', () => {
    const h = { name: 't', finished: true, exception: null, reward: 1 } as unknown as HarborTrial;
    const ok = [line('gpt-6.2-sol')];
    expect(infraClass(h, true, ok, null, null, false, false, {})).toBeNull();
    expect(infraClass(h, true, ok, null, null, true, true, { modelMismatch: true, workspaceGit: true, webTools: ['web_search'] })).toBe('model_mismatch');
    expect(infraClass(h, true, ok, null, null, true, true, { workspaceGit: true, webTools: ['web_search'] })).toBe('workspace_git');
    expect(infraClass(h, true, ok, null, null, false, true, { webTools: ['web_search'] })).toBe('gstack_contaminated');
    expect(infraClass(h, true, ok, null, null, false, false, { webTools: ['web_search'] })).toBe('web_tool_offered');
    expect(infraClass(h, true, ok, null, null, false, false, { webTools: [] })).toBeNull();
    expect(infraClass(h, true, [line('x', { outcome: 'refused', status: 402 })], null, null, false, false, { modelMismatch: true })).toBe('lease_refused');
  });
});

describe('to-trials.ts convert on a gstack_delivery shard', () => {
  type Spec = { served?: string; git?: Record<string, unknown>; exception?: string; tools?: unknown[]; found?: string[]; log?: string };
  function shardOf(cell: string, harness: string, arm: string, specs: Spec[]) {
    const pre = prereg();
    const plan = loadPlan(pre);
    const out = fresh('shard');
    const run = join(out, 'run');
    const job = cell + '__a1';
    const shard = plan.shards.find((s) => s.cells.includes(cell))!.name;
    const tasks = plan.cells.find((c) => c.id === cell)!.task_ids;
    writeFileSync(join(out, 'attestation.json'), JSON.stringify({ uncounted: true, reason: 'test', preregistration: pre, attested_at: '2026-11-26T00:00:00.000Z' }));
    const binds: object[] = [], usage: object[] = [];
    specs.forEach((s, i) => {
      const name = 't' + i;
      const dir = join(run, 'jobs', job, name);
      for (const d of ['verifier', 'agent', 'proxy-capture']) mkdirSync(join(dir, d), { recursive: true });
      writeFileSync(join(dir, 'config.json'), JSON.stringify({ task: { path: join(run, 'tasks', tasks[i]!) }, agent: { model_name: 'openai/gpt-6.2-sol', kwargs: { cell, attempt: 1 } } }));
      writeFileSync(join(dir, 'result.json'), JSON.stringify({ started_at: '2026-11-26T09:00:00Z', finished_at: '2026-11-26T09:05:00Z', verifier_result: s.exception ? null : { rewards: { reward: 1 } },
        exception_info: s.exception ? { exception_type: 'RuntimeError', exception_message: s.exception, exception_traceback: 'Traceback ...\nRuntimeError: ' + s.exception } : null }));
      if (s.log) writeFileSync(join(dir, 'agent', 'run.log'), s.log);
      writeFileSync(join(dir, 'verifier', 'test-stdout.txt'), '============================== 1 passed in 0.5s ===============================\n');
      writeFileSync(join(dir, 'agent', 'harness_settings.json'), JSON.stringify({ delivery: { arm, kind: 'build-check', health: [{ name: 'gstack start hook', when: 'setup', ok: !s.exception }], gstack_found_before: s.found ?? [] } }));
      writeFileSync(join(dir, 'agent', 'git-setup.json'), JSON.stringify({ schema: 'frontier-harbor-workspace-git/2', git_provided: 'image', sha: 'a'.repeat(40), ...(s.git ?? {}) }));
      writeFileSync(join(dir, 'proxy-capture', CAPTURE_FILE), JSON.stringify({ at: '2026-11-26T09:01:00Z', key: name, route: '/v1/responses', body: { model: 'gpt-6.2-sol', input: 'hi', tools: s.tools ?? [{ type: 'function', name: 'terminal', description: 'Run a shell command.' }] } }) + '\n');
      binds.push({ at: '2026-11-26T09:00:01Z', trial: name, cell, attempt: 1, harness, model: SOL, models: [SOL] });
      usage.push({ at: '2026-11-26T09:01:00Z', key: name, provider: 'openai', route: '/v1/responses', model: 'gpt-6.2-sol', outcome: 'forwarded', status: 200, actual_usd: 0.1, ...(s.served ? { served_model: s.served } : {}) });
    });
    writeFileSync(join(run, 'binds.jsonl'), binds.map((b) => JSON.stringify(b)).join('\n') + '\n');
    writeFileSync(join(out, 'proxy-usage.ndjson'), usage.map((u) => JSON.stringify(u)).join('\n') + '\n');
    writeFileSync(join(out, 'shard.json'), JSON.stringify({ name: shard }));
    return convert({ prereg: pre, out, shard, leaseRunId: 'r:' + shard }).records.filter((r) => r.cell === cell);
  }
  test('an installed arm: a clean trial scores; another model, a failed git setup, a web tool and a failed start hook are each their own infra_error', () => {
    const rs = shardOf('sol-h-inst', 'hermes', 'installed', [
      { served: 'gpt-6.2-sol-2026-11-01' },
      { served: 'gpt-6.1-sol' },
      { served: 'gpt-6.2-sol', git: { error: 'HEAD 1 is not origin/main 2' } },
    ]);
    expect(rs.map((r) => [r.termination, r.frontier.infra_class])).toEqual([['completed', null], ['infra_error', 'model_mismatch'], ['infra_error', 'workspace_git']]);
    expect(rs[0]!.frontier.gstack_delivery).toEqual({ arm: 'installed', served_models: { 'gpt-6.2-sol-2026-11-01': 1 }, served_model_missing: 0,
      workspace_git: { error: null, agent_check_ok: null, git_provided: 'image', sha: 'a'.repeat(40) }, web_tools_offered: [], health: [{ name: 'gstack start hook', when: 'setup', ok: true }], gstack_found: [] });
    expect(rs[1]!.error).toMatch(/1 OpenAI answer\(s\) for openai:gpt-6.2-sol came from gpt-6.1-sol/);
    expect(rs[2]!.error).toBe('HE-FRONTIER-016 workspace git setup failed: HEAD 1 is not origin/main 2');
    const more = shardOf('sol-o-told', 'openclaw', 'skill', [
      { served: 'gpt-6.2-sol', tools: [{ type: 'web_search' }, { type: 'function', name: 'exec', description: 'Run a command.' }] },
      { exception: 'HE-DELIVERY-005 openclaw skill: gstack start hook: got \'hook=inactive\', want \'visible=yes hook=active\'' },
    ]);
    expect(more.map((r) => [r.termination, r.frontier.infra_class])).toEqual([['infra_error', 'web_tool_offered'], ['infra_error', 'gstack_install_failed']]);
    expect(more[0]!.frontier.gstack_delivery!.web_tools_offered).toEqual(['web_search']);
    expect(more[1]!.error).toMatch(/^HE-DELIVERY-005 openclaw skill: gstack start hook/);
  });
  test('a code the agent writes into its own logs changes nothing: only Harbor\'s exception and the structured receipts classify a trial', () => {
    const log = 'HE-FRONTIER-016 workspace git setup failed: echoed by the agent\nHE-DELIVERY-005 hermes installed: gstack start hook: got nothing\nHE-DELIVERY-006 a none arm found gstack in the task container\n';
    const inst = shardOf('sol-h-inst', 'hermes', 'installed', [{ served: 'gpt-6.2-sol', log }]);
    expect(inst.map((r) => [r.termination, r.frontier.infra_class])).toEqual([['completed', null]]);
    const none = shardOf('sol-h-none', 'hermes', 'none', [{ served: 'gpt-6.2-sol', log }]);
    expect(none.map((r) => [r.termination, r.frontier.infra_class])).toEqual([['completed', null]]);
  });
  test('the none arm: gstack found in its container, or the probe\'s HE-DELIVERY-006 finding it, is gstack_contaminated; a failed probe is setup_failed; a missing served model is counted, not classed', () => {
    const rs = shardOf('sol-h-none', 'hermes', 'none', [
      {},
      { found: ['/root/.hermes/skills/gstack/SKILL.md'] },
      { exception: 'HE-DELIVERY-006 a none arm found gstack in the task container before: [\'/opt/gstack/SKILL.md\']' },
    ]);
    expect(rs.map((r) => [r.termination, r.frontier.infra_class])).toEqual([['completed', null], ['infra_error', 'gstack_contaminated'], ['infra_error', 'gstack_contaminated']]);
    const probe = shardOf('sol-h-none', 'hermes', 'none', [{ exception: 'HE-DELIVERY-006 the gstack probe failed: command timed out' }]);
    expect(probe.map((r) => [r.termination, r.frontier.infra_class])).toEqual([['infra_error', 'setup_failed']]);
    expect(probe[0]!.error).toBe('HE-DELIVERY-006 the gstack probe failed: command timed out');
    expect(rs[0]!.frontier.gstack_delivery!.served_model_missing).toBe(1);
    expect(rs[1]!.frontier.gstack_delivery!.gstack_found).toEqual(['/root/.hermes/skills/gstack/SKILL.md']);
    expect(rs[1]!.error).toContain('/root/.hermes/skills/gstack/SKILL.md');
    expect(rs[2]!.error).toMatch(/^HE-DELIVERY-006 a none arm found gstack/);
  });
});
