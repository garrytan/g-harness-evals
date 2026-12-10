/**
 * Gemini CLI and Grok Build on the frontier Harbor path, keyless: plan.ts accepts a cell for each on the model its
 * pin.json row names and writes the Harbor job for agents.py's class, the broker binds their slots with the housekeeping
 * models frontier_settings.py lists, and the settings render the per-trial token under the names each harness reads, on its
 * own proxy route only. With HE_TEST_HARBOR_PYTHON naming a Python that has Harbor 0.24.0 installed, agents.py's two
 * classes also run against Harbor's real GeminiCli and GrokBuild: the settings.json and config.toml Harbor writes with our
 * overlays, the run command and its environment, and the Grok binary check (HE-FRONTIER-014), and Pi, OpenClaw and Hermes
 * run Grok 4.7 on their own xAI wire (the Responses API) at the proxy's xai route.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createBroker } from '../scripts/frontier-harbor/broker.ts';
import { grokEncrypted, PROBE_COMMAND, reply } from '../scripts/frontier-harbor/fake-upstream.ts';
import { loadPin } from '../scripts/frontier-harbor/materialize.ts';
import { CLASSES, loadPlan, shardJobs, shardRows } from '../scripts/frontier-harbor/plan.ts';

const ROOT = resolve(import.meta.dir, '..');
const HERE = join(ROOT, 'scripts/frontier-harbor');
const tmp = mkdtempSync(join(tmpdir(), 'frontier-gemini-grok-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;
const fresh = (name: string) => { const d = join(tmp, name + '-' + ++n); mkdirSync(d, { recursive: true }); return d; };
const pin = loadPin();
const HARBOR_PY = process.env.HE_TEST_HARBOR_PYTHON ?? '';
const CARBON = 'google:gemini-4-carbon', GROK = 'xai:grok-4.7';
const GEMINI_SLOT = [CARBON, 'google:gemini-3-flash-preview', 'google:gemini-3.1-pro-preview-customtools'];
const GROK_SLOT = [GROK, 'xai:grok-4.6'];

const prereg = (cells: Record<string, unknown>[]) => {
  const base = JSON.parse(readFileSync(join(ROOT, 'tests/fixtures/frontier-harbor/prereg.json'), 'utf8')) as Record<string, any>;
  const f = join(fresh('prereg'), 'prereg.json');
  writeFileSync(f, JSON.stringify({ ...base, cells, shards: [{ name: 's1', cells: cells.map((c) => c.id), lease_usd: 200 }] }));
  return f;
};
const cell = (id: string, model: string, harness: string) => ({ id, model, harness, attempts: 1, tasks: { from: 0, to: 2 }, stage: 'core', priority: 1 });
const settings = (harness: string, model: string, url: string, token = 'trial-token:t1.' + 'c'.repeat(32)) => {
  const r = spawnSync('python3', [join(HERE, 'frontier_settings.py'), harness, model, url, token], { env: { PATH: process.env.PATH ?? '/usr/bin:/bin' }, encoding: 'utf8' });
  return r.status === 0 ? { ok: true as const, out: JSON.parse(r.stdout) as Record<string, any> } : { ok: false as const, err: r.stderr };
};

describe('plan.ts and the broker take Gemini CLI and Grok Build cells', () => {
  test('a gemini-cli cell on Gemini 4 Carbon and a grok-build cell on Grok 4.7 plan, and their Harbor jobs name agents.py\'s classes', () => {
    expect(CLASSES['gemini-cli']).toBe('FrontierGeminiCli');
    expect(CLASSES['grok-build']).toBe('FrontierGrokBuild');
    const plan = loadPlan(prereg([cell('carbon-gemini', CARBON, 'gemini-cli'), cell('grok-grok', GROK, 'grok-build')]));
    const jobs = shardJobs(plan, 's1', fresh('jobs'), 'http://127.0.0.1:8791', pin);
    expect(jobs.map((j) => (j.config as any).agents[0]).map((a: any) => [a.import_path, a.model_name, a.kwargs.version, a.kwargs.broker_url])).toEqual([
      ['agents:FrontierGeminiCli', 'google/gemini-4-carbon', '0.68.0', 'http://127.0.0.1:8791'],
      ['agents:FrontierGrokBuild', 'xai/grok-4.7', '1.0.106', 'http://127.0.0.1:8791'],
    ]);
    expect(jobs.every((j) => (j.config as any).environment.import_path === 'egress:BlocklistDockerEnvironment')).toBe(true);
    expect(shardRows(plan)[0]!.floor_usd).toBeGreaterThan(0);
  });

  test('each runs only on its own provider, and their models run on no other harness but Hermes, OpenClaw and Pi (Carbon since amendment 2)', () => {
    expect(() => loadPlan(prereg([cell('x', GROK, 'gemini-cli')]))).toThrow(/HE-FRONTIER-012|runs only on google/);
    expect(() => loadPlan(prereg([cell('x', CARBON, 'grok-build')]))).toThrow(/HE-FRONTIER-012|runs only on xai/);
    expect(() => loadPlan(prereg([cell('x', 'anthropic:claude-opus-5-5', 'gemini-cli')]))).toThrow(/runs only on google/);
    expect(() => loadPlan(prereg([cell('x', 'openai:gpt-6.1-sol', 'grok-build')]))).toThrow(/runs only on xai/);
    expect(() => loadPlan(prereg([cell('x', CARBON, 'codex')]))).toThrow(/HE-FRONTIER-012/);
    expect(() => loadPlan(prereg([cell('x', CARBON, 'claude-code')]))).toThrow(/HE-FRONTIER-012/);
    expect(() => loadPlan(prereg([cell('x', CARBON, 'pi'), cell('y', CARBON, 'hermes'), cell('z', CARBON, 'openclaw')]))).not.toThrow();
    expect(() => loadPlan(prereg([cell('x', 'openrouter:google/gemini-4-carbon', 'pi')]))).toThrow(/HE-FRONTIER-012/);
    expect(() => loadPlan(prereg([cell('x', GROK, 'codex')]))).toThrow(/HE-FRONTIER-012/);
    expect(() => loadPlan(prereg([cell('x', GROK, 'mini-swe-agent')]))).toThrow(/HE-FRONTIER-012/);
    expect(() => loadPlan(prereg([cell('x', GROK, 'pi'), cell('y', GROK, 'hermes'), cell('z', GROK, 'openclaw')]))).not.toThrow();
  });

  test('the broker binds a google or xai slot with the housekeeping models frontier_settings.py lists', async () => {
    const dir = fresh('broker');
    const binds: any[] = [];
    const handle = createBroker({ proxy: 'http://proxy', gateway: 'http://172.17.0.1:8790', models: [...GEMINI_SLOT, ...GROK_SLOT], log: join(dir, 'binds.jsonl'), controlToken: 'c',
      fetch: (async (_u: string, init: RequestInit) => { binds.push(JSON.parse(String(init.body))); return new Response('{}'); }) as typeof fetch });
    const bind = (trial: string, harness: string, model: string, models: string[]) => handle(new Request('http://b/bind', { method: 'POST', body: JSON.stringify({ trial, harness, model, models }) }));
    const g = await (await bind('g1', 'gemini-cli', CARBON, GEMINI_SLOT)).json() as any;
    const k = await (await bind('k1', 'grok-build', GROK, GROK_SLOT)).json() as any;
    expect([g.base_url, k.base_url]).toEqual(['http://172.17.0.1:8790/g1/google', 'http://172.17.0.1:8790/k1/xai']);
    expect(binds.map((b) => b.models)).toEqual([GEMINI_SLOT, GROK_SLOT]);
  });
});

describe('frontier_settings.py for Gemini CLI and Grok Build', () => {
  test('the per-trial token goes under the name each harness reads, on its own route only, with its housekeeping models on the slot', () => {
    const g = settings('gemini-cli', CARBON, 'http://172.17.0.1:8790/t1/google');
    const k = settings('grok-build', GROK, 'http://172.17.0.1:8790/t1/xai');
    if (!g.ok || !k.ok) throw new Error((g.ok ? '' : g.err) + (k.ok ? '' : k.err));
    const token = 'trial-token:t1.' + 'c'.repeat(32);
    expect(g.out.env).toEqual({ GEMINI_API_KEY: token, GOOGLE_GEMINI_BASE_URL: 'http://172.17.0.1:8790/t1/google' });
    expect(k.out.env).toEqual({ XAI_API_KEY: token });
    expect([g.out.harbor_kwargs, k.out.harbor_kwargs]).toEqual([{ reasoning_effort: 'high', disable_web_search: true }, { reasoning_effort: 'high', disable_web_search: true }]);
    expect(g.out.settings.endpoint.slot_models).toEqual(GEMINI_SLOT);
    expect(k.out.settings.endpoint.slot_models).toEqual(GROK_SLOT);
    expect(JSON.stringify([g.out.settings, g.out.config, k.out.settings, k.out.config])).not.toContain(token);
    expect(settings('gemini-cli', CARBON, 'http://172.17.0.1:8790/t1/openrouter')).toMatchObject({ ok: false });
    expect(settings('grok-build', GROK, 'http://172.17.0.1:8790/t1/openai')).toMatchObject({ ok: false });
  });

  test('the overlays: thinkingLevel HIGH on every Carbon request and usage statistics off; the Grok model blocks on the xai route with the effort menu', () => {
    const g = settings('gemini-cli', CARBON, 'http://172.17.0.1:8790/t1/google');
    const k = settings('grok-build', GROK, 'http://172.17.0.1:8790/t1/xai');
    if (!g.ok || !k.ok) throw new Error('render failed');
    expect(g.out.config).toEqual({ privacy: { usageStatisticsEnabled: false }, modelConfigs: { customOverrides: [{ match: { model: 'gemini-4-carbon' }, modelConfig: { generateContentConfig: { thinkingConfig: { thinkingLevel: 'HIGH' } } } }] } });
    expect(k.out.config).toEqual({ model: {
      'grok-4.7': { name: 'grok-4.7', model: 'grok-4.7', base_url: 'http://172.17.0.1:8790/t1/xai/v1', env_key: 'XAI_API_KEY', api_backend: 'responses', context_window: 500_000, max_completion_tokens: 128_000, reasoning_efforts: [{ value: 'high', default: true }] },
      'grok-4.6': { base_url: 'http://172.17.0.1:8790/t1/xai/v1', env_key: 'XAI_API_KEY', api_backend: 'responses' } } });
    expect(g.out.settings.housekeeping_model.note).toContain('harness housekeeping, shipped default');
    expect(k.out.settings.housekeeping_model.note).toContain('harness housekeeping, shipped default');
    expect(g.out.settings.max_output_tokens.value).toBe(65_536);
    expect(k.out.settings.binary.sha256).toBe((pin.harnesses['grok-build'] as any).binary_sha256);
  });
});

describe.skipIf(!HARBOR_PY || !existsSync(HARBOR_PY))('agents.py against Harbor 0.24.0\'s GeminiCli and GrokBuild, and its Pi, OpenClaw and Hermes on Grok 4.7', () => {
  test('Harbor writes our overlays, runs each CLI with the slot\'s token and route, and a Grok binary with another sha256 stops the trial', async () => {
    const dir = fresh('harbor');
    const binds: any[] = [];
    const broker = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: createBroker({ proxy: 'http://proxy', gateway: 'http://172.17.0.1:8790', models: [...GEMINI_SLOT, ...GROK_SLOT], log: join(dir, 'binds.jsonl'), controlToken: 'c',
      fetch: (async (_u: string, init: RequestInit) => { binds.push(JSON.parse(String(init.body))); return new Response('{}'); }) as typeof fetch }) });
    try {
      const sha = (pin.harnesses['grok-build'] as any).binary_sha256 as string;
      const proc = Bun.spawn([HARBOR_PY, join(ROOT, 'tests/fixtures/frontier-harbor/gemini_grok_check.py'), 'http://127.0.0.1:' + broker.port, join(dir, 'jobs'), sha],
        { env: { PATH: '/usr/bin:/bin', PYTHONPATH: HERE }, stdout: 'pipe', stderr: 'pipe' });
      const [code, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
      expect(stderr).toBe('');
      expect(code).toBe(0);
      const out = JSON.parse(stdout);
      const [gt, kt] = binds.map((b) => b.token as string);
      expect(binds.map((b) => [b.slot, b.models])).toEqual([['gemini-carbon__Trial', GEMINI_SLOT], ['grok-47__Trial', GROK_SLOT]]);
      const groute = 'http://172.17.0.1:8790/gemini-carbon__Trial/google';
      expect(out.gemini.extra_env).toEqual({ GEMINI_API_KEY: gt, GOOGLE_GEMINI_BASE_URL: groute });
      expect(out.gemini.run_env).toEqual({ GEMINI_CLI_TRUST_WORKSPACE: 'true', GEMINI_API_KEY: gt, GOOGLE_GEMINI_BASE_URL: groute });
      expect(out.gemini.run_command).toContain("gemini --yolo --model=harbor-gemini-4-carbon-high --prompt='Fix the build.'");
      expect(out.gemini.settings).toEqual({
        security: { auth: { selectedType: 'gemini-api-key' } },
        modelConfigs: { customAliases: { 'harbor-gemini-4-carbon-high': { modelConfig: { model: 'gemini-4-carbon', generateContentConfig: { thinkingConfig: { includeThoughts: true, thinkingLevel: 'HIGH' } } } } },
          customOverrides: [{ match: { model: 'gemini-4-carbon' }, modelConfig: { generateContentConfig: { thinkingConfig: { thinkingLevel: 'HIGH' } } } }] },
        tools: { exclude: ['google_web_search', 'web_fetch'] }, experimental: { skills: true }, privacy: { usageStatisticsEnabled: false } });
      expect(out.gemini.settings_written).toHaveLength(1);
      const kroute = 'http://172.17.0.1:8790/grok-47__Trial/xai/v1';
      expect(out.grok.extra_env).toEqual({ XAI_API_KEY: kt });
      expect(out.grok.run_env).toMatchObject({ XAI_API_KEY: kt, GROK_DISABLE_AUTOUPDATER: '1' });
      expect(out.grok.run_command).toContain("grok --no-auto-update --single 'Fix the build.' --always-approve --output-format streaming-json");
      expect(out.grok.run_command).toContain('--model grok-4.7');
      expect(out.grok.run_command).toContain('--reasoning-effort high');
      expect(out.grok.config).toMatchObject({ disable_web_search: true, features: { telemetry: false }, harness: { disable_codebase_upload: true },
        model: { 'grok-4.7': { base_url: kroute, env_key: 'XAI_API_KEY', api_backend: 'responses', reasoning_efforts: [{ value: 'high', default: true }] }, 'grok-4.6': { base_url: kroute, api_backend: 'responses' } } });
      expect(JSON.stringify(out.grok.config)).not.toContain(kt);
      expect(out.grok.config.models).toBeUndefined();
      expect(out.grok.checks).toEqual({ binary: { binary_sha256: sha, matches_pin: true } });
      expect(out.grok.mismatch).toContain('HE-FRONTIER-014');
    } finally {
      broker.stop(true);
    }
  }, 60_000);
  test("Harbor runs Pi, OpenClaw and Hermes on Grok 4.7 with the slot's token and xai route, each on its own xAI wire", async () => {
    const dir = fresh('harbor-near');
    const binds: any[] = [];
    const broker = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: createBroker({ proxy: 'http://proxy', gateway: 'http://172.17.0.1:8790', models: [GROK], log: join(dir, 'binds.jsonl'), controlToken: 'c',
      fetch: (async (_u: string, init: RequestInit) => { binds.push(JSON.parse(String(init.body))); return new Response('{}'); }) as typeof fetch }) });
    try {
      const proc = Bun.spawn([HARBOR_PY, join(ROOT, 'tests/fixtures/frontier-harbor/grok_near_check.py'), 'http://127.0.0.1:' + broker.port, join(dir, 'jobs')],
        { env: { PATH: '/usr/bin:/bin', PYTHONPATH: HERE }, stdout: 'pipe', stderr: 'pipe' });
      const [code, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
      expect(stderr).toBe('');
      expect(code).toBe(0);
      const out = JSON.parse(stdout);
      const tokens = Object.fromEntries(binds.map((b) => [b.slot.split('-grok__')[0], b.token as string]));
      for (const h of ['pi', 'openclaw', 'hermes']) {
        const route = 'http://172.17.0.1:8790/' + h + '-grok__Trial/xai/v1';
        expect([h, out[h].error]).toEqual([h, null]);
        expect(out[h].extra_env).toEqual({ XAI_BASE_URL: route, XAI_API_KEY: tokens[h] });
      }
      expect(out.pi.run_command).toContain('--provider harbor-endpoint --model grok-4.7 --thinking high');
      expect(out.pi.run_env).toEqual({ XAI_API_KEY: tokens.pi, XAI_BASE_URL: 'http://172.17.0.1:8790/pi-grok__Trial/xai/v1' });
      expect(out.pi.models_json.providers['harbor-endpoint']).toMatchObject({ apiKey: '$XAI_API_KEY', api: 'openai-responses', models: [{ id: 'grok-4.7', compat: { supportsLongCacheRetention: false } }] });
      expect(out.openclaw.run_command).toContain('--thinking high --model xai/grok-4.7');
      expect(out.openclaw.run_env).toEqual({ XAI_API_KEY: tokens.openclaw, XAI_BASE_URL: 'http://172.17.0.1:8790/openclaw-grok__Trial/xai/v1' });
      expect(out.openclaw.config.models.providers.xai).toMatchObject({ apiKey: '${XAI_API_KEY}', api: 'openai-responses' });
      expect(JSON.stringify(out.openclaw.config)).not.toContain(tokens.openclaw);
      expect(out.hermes.run_command).toContain('--model grok-4.7 --provider xai');
      expect(out.hermes.writes.join('\n')).toContain('model:\n  provider: xai\n  default: grok-4.7\n  context_length: 500000');
    } finally {
      broker.stop(true);
    }
  });
  for (const name of ['gemini-4-carbon', 'gemini-4-hydrogen']) {
    test('Harbor runs Pi, OpenClaw and Hermes on ' + name + ' with the slot\'s token on the google route, each through its own Gemini provider (amendment 2)', async () => {
      const dir = fresh('harbor-gemini');
      const binds: any[] = [];
      const model = 'google:' + name;
      const broker = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: createBroker({ proxy: 'http://proxy', gateway: 'http://172.17.0.1:8790', models: [model], log: join(dir, 'binds.jsonl'), controlToken: 'c',
        fetch: (async (_u: string, init: RequestInit) => { binds.push(JSON.parse(String(init.body))); return new Response('{}'); }) as typeof fetch }) });
      try {
        const proc = Bun.spawn([HARBOR_PY, join(ROOT, 'tests/fixtures/frontier-harbor/gemini_direct_check.py'), 'http://127.0.0.1:' + broker.port, join(dir, 'jobs'), name],
          { env: { PATH: '/usr/bin:/bin', PYTHONPATH: HERE }, stdout: 'pipe', stderr: 'pipe' });
        const [code, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
        expect(stderr).toBe('');
        expect(code).toBe(0);
        const out = JSON.parse(stdout);
        const tokens = Object.fromEntries(binds.map((b) => [b.slot.split('-gemini__')[0], b.token as string]));
        expect(binds.map((b) => b.models)).toEqual([[model], [model], [model]]);
        const route = (h: string) => 'http://172.17.0.1:8790/' + h + '-gemini__Trial/google';
        for (const h of ['pi', 'openclaw', 'hermes']) {
          expect([h, out[h].error]).toEqual([h, null]);
          expect(out[h].extra_env).toEqual({ GEMINI_API_KEY: tokens[h], ...(h === 'hermes' ? { GEMINI_BASE_URL: route(h) + '/generativelanguage.googleapis.com/v1beta' } : {}) });
          expect(JSON.stringify([out[h].writes, out[h].models_json, out[h].config ?? null])).not.toContain(tokens[h]);
        }
        expect(out.pi.run_command).toContain('--provider harbor-endpoint --model ' + name + ' --thinking high');
        expect(out.pi.models_json.providers['harbor-endpoint']).toMatchObject({ baseUrl: route('pi') + '/v1beta', apiKey: '$GEMINI_API_KEY', api: 'google-generative-ai',
          models: [{ id: name, reasoning: true, maxTokens: 65_536, thinkingLevelMap: { high: 'high' } }] });
        expect(out.openclaw.run_command).toContain('--thinking high --model google/' + name);
        expect(out.openclaw.config.models.providers).toEqual({ google: expect.objectContaining({ baseUrl: route('openclaw') + '/v1beta', apiKey: '${GEMINI_API_KEY}', api: 'google-generative-ai' }) });
        expect(out.hermes.run_command).toContain('--model ' + name + ' --provider gemini');
        expect(out.hermes.writes.join('\n')).toContain('model:\n  provider: gemini\n  default: ' + name + '\n  base_url: ${GEMINI_BASE_URL}\n  context_length: 1048576');
      } finally {
        broker.stop(true);
      }
    });
  }
});

describe('vm-run.sh key check for a Gemini CLI shard', () => {
  const vmRun = (route: string[], keys: Record<string, string>) => spawnSync('bash', [join(HERE, 'vm-run.sh'), '--prereg', prereg([cell('carbon-gemini', CARBON, 'gemini-cli')]), '--name', 's1', '--lease-usd', '200', '--out', fresh('out'), '--tb21', fresh('tb21'), ...route],
    { env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: fresh('home'), ...keys }, encoding: 'utf8' });

  test('on the native route (the default) a shard with Gemini cells needs GEMINI_API_KEY, and an OpenRouter key alone does not pass', () => {
    const r = vmRun([], { OPENROUTER_API_KEY: 'fake-openrouter-key-placeholder' });
    expect(r.status).toBe(2);
    expect(r.stdout).toContain("the shard uses google models, which the proxy reaches directly on Gemini CLI's native route, and GEMINI_API_KEY is not set");
  }, 60_000);

  test('on --gemini-cli-route openrouter-fallback it needs OPENROUTER_API_KEY, and a Gemini key alone does not pass; any other route is refused', () => {
    const r = vmRun(['--gemini-cli-route', 'openrouter-fallback'], { GEMINI_API_KEY: 'fake-gemini-key-placeholder' });
    expect(r.status).toBe(2);
    expect(r.stdout).toContain('the shard uses google models, which the proxy reaches through OpenRouter on --gemini-cli-route openrouter-fallback, and OPENROUTER_API_KEY is not set');
    const bad = vmRun(['--gemini-cli-route', 'vertex'], { GEMINI_API_KEY: 'fake-gemini-key-placeholder' });
    expect(bad.status).toBe(2);
    expect(bad.stderr).toContain('--gemini-cli-route is native (the default) or openrouter-fallback, not vertex');
  }, 60_000);

  test('the fallback is refused for a shard with a Gemini cell in another harness, which stays on Google\'s API (amendment 2)', () => {
    for (const h of ['hermes', 'openclaw', 'pi']) {
      const r = spawnSync('bash', [join(HERE, 'vm-run.sh'), '--prereg', prereg([cell('carbon-' + h, CARBON, h)]), '--name', 's1', '--lease-usd', '200', '--out', fresh('out'), '--tb21', fresh('tb21'), '--gemini-cli-route', 'openrouter-fallback'],
        { env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: fresh('home'), OPENROUTER_API_KEY: 'fake-openrouter-key-placeholder' }, encoding: 'utf8' });
      expect(r.status).toBe(2);
      expect(r.stdout).toContain("--gemini-cli-route openrouter-fallback is Gemini CLI's named fallback alone; this shard's google cells in " + h + " stay on Google's Gemini API");
    }
  }, 60_000);
});

describe('Grok 4.7 in Pi, Hermes and OpenClaw, each on its own xAI route (the Responses API)', () => {
  const URL_XAI = 'http://172.17.0.1:8790/t1/xai';
  const TOKEN = 'trial-token:t1.' + 'c'.repeat(32);
  test('the per-trial token and the proxy route go under XAI_API_KEY and XAI_BASE_URL only, and another route is refused', () => {
    for (const h of ['pi', 'hermes', 'openclaw']) {
      const s = settings(h, GROK, URL_XAI);
      if (!s.ok) throw new Error(s.err);
      expect(s.out.env).toEqual({ XAI_BASE_URL: URL_XAI + '/v1', XAI_API_KEY: TOKEN });
      const bad = settings(h, GROK, 'http://172.17.0.1:8790/t1/openai');
      expect(bad.ok).toBe(false);
      if (!bad.ok) expect(bad.err).toContain("an xAI cell's endpoint must be the proxy's xai route");
    }
  });
  test("each harness's config names its own xAI wire: Hermes's xai provider, OpenClaw's xai provider on openai-responses, Pi's catalog row on openai-responses", () => {
    const h = settings('hermes', GROK, URL_XAI), o = settings('openclaw', GROK, URL_XAI), p = settings('pi', GROK, URL_XAI);
    if (!h.ok || !o.ok || !p.ok) throw new Error('render failed');
    expect(h.out.config.model).toEqual({ provider: 'xai', default: 'grok-4.7', context_length: 500000 });
    expect(h.out.config.custom_providers).toBeUndefined();
    expect(o.out.config.models.providers.xai).toMatchObject({ baseUrl: URL_XAI + '/v1', apiKey: '${XAI_API_KEY}', api: 'openai-responses', models: [{ id: 'grok-4.7', reasoning: true, contextWindow: 500000, maxTokens: 128000 }] });
    expect(o.out.config.agents.defaults).toMatchObject({ model: { primary: 'xai/grok-4.7' }, thinkingDefault: 'high' });
    expect(p.out.config.providers['harbor-endpoint']).toMatchObject({ baseUrl: URL_XAI + '/v1', apiKey: '$XAI_API_KEY', api: 'openai-responses',
      models: [{ id: 'grok-4.7', reasoning: true, contextWindow: 500000, maxTokens: 128000, compat: { supportsLongCacheRetention: false }, thinkingLevelMap: { high: 'high', xhigh: 'xhigh' } }] });
    expect(p.out.harbor_kwargs).toEqual({ thinking: 'high', model_api: 'openai-responses' });
  });
  test("the records: every harness replays the encrypted reasoning without a stored response, and only Hermes leaves the effort to xAI's default", () => {
    for (const h of ['pi', 'hermes', 'openclaw']) {
      const s = settings(h, GROK, URL_XAI);
      if (!s.ok) throw new Error(s.err);
      expect(s.out.settings.reasoning_replay).toMatchObject({ field: 'reasoning items with encrypted_content', verdict: 'replays' });
      expect(s.out.settings.reasoning_replay.how).toContain('no previous_response_id');
      expect(s.out.settings.reasoning_replay.checked).toStartWith('keyless, tests/frontier-harbor-replay.test.ts');
      expect(s.out.settings.effort.requested).toBe('high');
      expect(s.out.settings.effort.unsent_default).toBe(h === 'hermes' ? 'high' : undefined);
    }
    expect((pin.models[GROK] as unknown as { api: string }).api).toContain('Chat Completions is not used');
  });
  test("the fake xAI answers another harness's shell tool with one call after a reasoning item carrying encrypted_content, then text", async () => {
    const tools = [{ type: 'function', name: 'bash', parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } }];
    const first = await reply('/xai/v1/responses', { model: 'grok-4.7', tools, input: [{ role: 'user', content: 'go' }] }, 7).json() as any;
    expect(first.output.map((i: any) => i.type)).toEqual(['reasoning', 'function_call']);
    expect(first.output[0].encrypted_content).toBe(grokEncrypted('call_fake_xai_7'));
    expect(first.output[1]).toMatchObject({ call_id: 'call_fake_xai_7', name: 'bash', arguments: JSON.stringify({ command: PROBE_COMMAND }) });
    const next = await reply('/xai/v1/responses', { model: 'grok-4.7', tools, input: [{ role: 'user', content: 'go' }, ...first.output, { type: 'function_call_output', call_id: 'call_fake_xai_7', output: 'he-delivery-probe-42' }] }, 8).json() as any;
    expect(next.output.map((i: any) => i.type)).toEqual(['message']);
  });
});
