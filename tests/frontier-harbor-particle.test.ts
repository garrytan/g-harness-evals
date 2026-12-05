// The frontier Harbor path on Particle-1, keyless: the pin.json row and its price, the broker's model check, plan.ts
// cells and the HE-FRONTIER-012 refusal, what frontier_settings.py renders for Hermes, OpenClaw and Pi on the proxy's
// Particle route, the agents.py glue (against a stub of Harbor's classes), vm-run.sh's key handling, and the dummy-key
// canary through the real chain (broker.ts, the metering proxy and fake-upstream.ts on the Particle route). Every "key"
// here is a placeholder or a random canary.
import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { BudgetRun, closeLedgers } from '../runner/ledger/budget-ledger.ts';
import { CANONICAL_PRICING } from '../runner/pricing/model-pricing.ts';
import { MeteringProxy } from '../runner/proxy/metering-proxy.ts';
import { createBroker } from '../scripts/frontier-harbor/broker.ts';
import { reply } from '../scripts/frontier-harbor/fake-upstream.ts';
import { loadPin } from '../scripts/frontier-harbor/materialize.ts';
import { loadPlan, perCallReserveUsd, shardJobs, shardRows } from '../scripts/frontier-harbor/plan.ts';
import { agentLoopEfforts, effortsSent, type UsageLine } from '../scripts/frontier-harbor/to-trials.ts';

const ROOT = resolve(import.meta.dir, '..');
const HERE = join(ROOT, 'scripts/frontier-harbor');
const FIXTURE = join(ROOT, 'tests/fixtures/frontier-harbor/prereg.json');
const MODEL = 'particle:particle-1';
const ROUTED = ['hermes', 'openclaw', 'pi'];
const tmp = mkdtempSync(join(tmpdir(), 'frontier-particle-'));
afterAll(() => { closeLedgers(); rmSync(tmp, { recursive: true, force: true }); });
let n = 0;
const fresh = (name: string) => { const d = join(tmp, name + '-' + ++n); mkdirSync(d, { recursive: true }); return d; };
const pin = loadPin();
const PATH = process.env.PATH ?? '/usr/bin:/bin';
const url = 'http://172.17.0.1:8790/trial-1/particle';
const token = () => 'trial-token:trial-1.' + randomBytes(16).toString('hex');
const settings = (harness: string, model = MODEL, u = url, t = token(), env: Record<string, string> = {}) => spawnSync('python3', [join(HERE, 'frontier_settings.py'), harness, model, u, t], { env: { PATH, ...env }, encoding: 'utf8' });
const rendered = (harness: string, t = token()) => {
  const r = settings(harness, MODEL, url, t);
  if (r.status !== 0) throw new Error(r.stderr);
  return JSON.parse(r.stdout) as { model_name: string; env: Record<string, string>; harbor_kwargs: Record<string, any>; config: any; settings: Record<string, any> };
};
const particlePrereg = (cells: Array<[string, string]>, lease = 10) => {
  const p = JSON.parse(readFileSync(FIXTURE, 'utf8')) as Record<string, any>;
  p.cap_usd = 20; p.reserve_usd = 2;
  p.cells = cells.map(([id, harness], i) => ({ id, model: MODEL, harness, attempts: 1, tasks: { from: 0, to: 52 }, stage: 'core', priority: i + 1 }));
  p.shards = [{ name: 's1', cells: cells.map(([id]) => id), lease_usd: lease }];
  const f = join(fresh('prereg'), 'prereg.json');
  writeFileSync(f, JSON.stringify(p));
  return f;
};

describe('the Particle-1 pin, price and plan', () => {
  test('pin.json has a Particle-1 row: its window, the 128,000 output cap, Chat Completions, and the three harnesses with a route', () => {
    expect(pin.models[MODEL]).toMatchObject({ provider: 'particle', context_window: 1_048_576, max_output_tokens: 128_000, harnesses: [...ROUTED, 'dsh', 'qm'] });
    expect(pin.models[MODEL]!.api).toContain('Chat Completions');
    expect(Math.max(...Object.values(pin.models).map((m) => m.max_output_tokens))).toBe(128_000);
  });
  test('a lease reservation prices Particle-1 from the dated price table: 4/3 of the window in, 128,000 out', () => {
    const price = CANONICAL_PRICING[MODEL]!;
    expect(price).toMatchObject({ input: 0.25, output: 1 });
    const want = (Math.ceil((1_048_576 * 4) / 3) * price.input + 128_000 * price.output) / 1e6;
    expect(perCallReserveUsd(MODEL)).toBeCloseTo(want, 9);
    const plan = loadPlan(particlePrereg([['hermes-p1', 'hermes'], ['openclaw-p1', 'openclaw'], ['pi-p1', 'pi']]));
    expect(shardRows(plan)).toEqual([{ name: 's1', cells: ['hermes-p1', 'openclaw-p1', 'pi-p1'], trials: 156, lease_usd: 10, floor_usd: Math.ceil(4 * want * 100 - 1e-9) / 100 }]);
    expect(shardRows(plan)[0]!.floor_usd).toBe(1.92);
  });
  test('jobs name the Particle model and each harness\'s own class', () => {
    const jobs = shardJobs(loadPlan(particlePrereg([['hermes-p1', 'hermes'], ['openclaw-p1', 'openclaw'], ['pi-p1', 'pi']])), 's1', '/run', 'http://127.0.0.1:8791');
    expect(jobs.map((j) => (j.config as any).agents[0])).toEqual([
      { name: 'frontier-hermes', import_path: 'agents:FrontierHermes', model_name: 'particle/particle-1', kwargs: { version: 'v0.23.1', broker_url: 'http://127.0.0.1:8791', cell: 'hermes-p1', attempt: 1 } },
      { name: 'frontier-openclaw', import_path: 'agents:FrontierOpenClaw', model_name: 'particle/particle-1', kwargs: { version: '2026.10.6', broker_url: 'http://127.0.0.1:8791', cell: 'openclaw-p1', attempt: 1 } },
      { name: 'frontier-pi', import_path: 'agents:FrontierPi', model_name: 'particle/particle-1', kwargs: { version: '1.5.0', broker_url: 'http://127.0.0.1:8791', cell: 'pi-p1', attempt: 1 } },
    ]);
  });
  test('a Particle cell on Claude Code, Codex or mini-swe-agent is refused with HE-FRONTIER-012, by plan.ts and by frontier_settings.py', () => {
    for (const harness of ['claude-code', 'codex', 'mini-swe-agent']) {
      expect(() => loadPlan(particlePrereg([['x', harness]]))).toThrow(new RegExp('^HE-FRONTIER-012 .*' + harness + ' has no route for particle:particle-1 on this path; scripts/frontier-harbor/pin.json runs it only on hermes, openclaw, pi, dsh, qm$'));
      const r = settings(harness);
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain('HE-FRONTIER-012 ' + harness + ' has no route for particle:particle-1');
    }
    const cli = spawnSync('bun', [join(HERE, 'plan.ts'), 'check-shard', '--prereg', particlePrereg([['cc-p1', 'claude-code']]), '--name', 's1', '--lease-usd', '5'], { env: { PATH }, encoding: 'utf8' });
    expect(cli.status).toBe(2);
    expect(cli.stderr).toContain('HE-FRONTIER-012');
  });
  test('docs/errors.md has the HE-FRONTIER-012 row', () => {
    expect(readFileSync(join(ROOT, 'docs/errors.md'), 'utf8')).toMatch(/^\| HE-FRONTIER-012 \| .*Particle-1.*Claude Code, Codex or mini-swe-agent/m);
  });
  test('the install check plans one Particle cell per routed harness', () => {
    const plan = loadPlan(join(HERE, 'install-check-prereg.json'));
    expect(plan.cells.filter((c) => c.model === MODEL).map((c) => c.harness)).toEqual([...ROUTED, 'dsh']);
    expect(plan.shards[0]!.cells).toEqual(expect.arrayContaining(['hermes-particle', 'openclaw-particle', 'pi-particle', 'dsh-particle']));
  });
});

describe('broker.ts', () => {
  test('binds a Particle trial on the run\'s model list and returns the slot\'s Particle route; a malformed Particle id is refused', async () => {
    const calls: any[] = [];
    const handle = createBroker({ proxy: 'http://proxy', gateway: 'http://172.17.0.1:8790/', models: [MODEL], log: join(fresh('broker'), 'binds.jsonl'), controlToken: 'c',
      fetch: (async (_u: string, init: RequestInit) => { calls.push(JSON.parse(String(init.body))); return new Response('{}'); }) as typeof fetch });
    const bind = (b: object) => handle(new Request('http://127.0.0.1:8791/bind', { method: 'POST', body: JSON.stringify(b) }));
    const ok = await bind({ trial: 'p1__AbC', harness: 'pi', model: MODEL });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { base_url: string }).base_url).toBe('http://172.17.0.1:8790/p1__AbC/particle');
    expect(calls[0]).toMatchObject({ slot: 'p1__AbC', key: 'p1__AbC', models: [MODEL] });
    for (const model of ['particle:', 'particle:bad model', 'particle-1', 'particle/particle-1']) expect((await bind({ trial: 'p1__' + ++n, harness: 'pi', model })).status).toBe(400);
    expect((await bind({ trial: 'p1__other', harness: 'pi', model: 'particle:particle-2' })).status).toBe(403);
  });
});

describe('frontier_settings.py on Particle-1', () => {
  test('the container gets the per-trial token and the proxy\'s Particle route only, never a Particle-named variable or an OpenAI URL', () => {
    for (const harness of ROUTED) {
      const t = token();
      const r = rendered(harness, t);
      expect(r.model_name).toBe('particle/particle-1');
      expect(r.env).toEqual({ OPENAI_BASE_URL: url + '/v1', OPENAI_API_KEY: t });
      expect(JSON.stringify([r.env, r.config, r.settings.endpoint])).not.toContain('api.openai.com');
      expect(Object.keys(r.env).filter((k) => /PARTICLE/.test(k))).toEqual([]);
    }
    const wrong = settings('pi', MODEL, 'http://172.17.0.1:8790/trial-1/openai');
    expect(wrong.status).not.toBe(0);
    expect(wrong.stderr).toContain("must be the proxy's Particle route");
  });
  test('harness_settings.json records the Particle route, the window, the 128,000 cap, effort high and hosted search off, per harness', () => {
    for (const harness of ROUTED) {
      const s = rendered(harness).settings;
      expect(s).toMatchObject({ harness, model: MODEL, model_limits: { context_window: 1_048_576, max_output_tokens: 128_000 },
        endpoint: { route: '<metering proxy>/<trial slot>/particle/v1', slot_models: [MODEL] },
        context_window: { value: 1_048_576 }, max_output_tokens: { value: 128_000 }, effort: { requested: 'high' } });
      expect(s.tools.hosted_web_search).toMatch(/^(off|none):/);
      expect(s.housekeeping_model.model === null || s.housekeeping_model.model === MODEL).toBe(true);
      expect(JSON.stringify(s.differences_from_pin)).toMatch(/Particle/);
    }
  });
  test('each harness keeps its switches: effort high, web tools off on OpenClaw, the real window and the 128,000 cap', () => {
    const hermes = rendered('hermes');
    expect(hermes.harbor_kwargs).toEqual({});
    expect(hermes.config).toMatchObject({ model: { provider: 'custom:particle', default: 'particle-1', base_url: '$' + '{OPENAI_BASE_URL}', context_length: 1_048_576 },
      agent: { reasoning_effort: 'high' }, security: { allow_lazy_installs: false } });
    expect(hermes.config.custom_providers).toEqual([{ name: 'particle', base_url: '$' + '{OPENAI_BASE_URL}', key_env: 'OPENAI_API_KEY', extra_body: { reasoning_effort: 'high', max_completion_tokens: 128_000 } }]);
    const oc = rendered('openclaw');
    expect(oc.harbor_kwargs).toEqual({ thinking: 'high', disable_web_search: true });
    expect(oc.config).toEqual({
      models: { mode: 'merge', providers: { particle: { baseUrl: url + '/v1', apiKey: '$' + '{OPENAI_API_KEY}', api: 'openai-completions',
        models: [{ id: 'particle-1', name: 'particle-1', reasoning: true, input: ['text'], contextWindow: 1_048_576, maxTokens: 128_000, compat: { maxTokensField: 'max_completion_tokens', supportsUsageInStreaming: true } }] } } },
      agents: { defaults: { model: { primary: 'particle/particle-1' }, utilityModel: 'particle/particle-1', thinkingDefault: 'high', skipBootstrap: true } },
      memory: { search: { provider: 'none' } },
      tools: { deny: ['group:web', 'browser'], web: { search: { enabled: false }, fetch: { enabled: false } } },
    });
    const pi = rendered('pi');
    expect(pi.harbor_kwargs).toEqual({ thinking: 'high', model_api: 'openai-completions' });
    expect(pi.config).toEqual({ providers: { 'harbor-endpoint': { baseUrl: url + '/v1', apiKey: '$OPENAI_API_KEY', api: 'openai-completions', models: [{ id: 'particle-1', reasoning: true, contextWindow: 1_048_576, maxTokens: 128_000 }] } } });
  });
  test('canary: the per-trial token appears only in the container environment, and a PARTICLE_API_KEY in the caller\'s environment appears nowhere', () => {
    const canary = 'fake-particle-key-canary-' + randomBytes(16).toString('hex');
    for (const harness of ROUTED) {
      const t = token();
      const r = settings(harness, MODEL, url, t, { PARTICLE_API_KEY: canary });
      expect(r.status).toBe(0);
      expect(r.stdout + r.stderr).not.toContain(canary);
      const out = JSON.parse(r.stdout);
      expect(JSON.stringify(out.settings)).not.toContain(t);
      expect(JSON.stringify(out.config)).not.toContain(t);
      expect(Object.entries(out.env).filter(([, v]) => v === t).map(([k]) => k)).toEqual(['OPENAI_API_KEY']);
    }
  });
});

describe('agents.py on Particle-1 (against a stub of Harbor 0.24.0\'s classes)', () => {
  const stub = (dir: string) => {
    const files: Record<string, string[]> = {
      'yaml.py': ['import json', 'def safe_dump(data, sort_keys=False):', '    return json.dumps(data) + "\\n"'],
      'harbor/__init__.py': [], 'harbor/agents/__init__.py': [], 'harbor/models/__init__.py': [], 'harbor/models/agent/__init__.py': [], 'harbor/environments/__init__.py': [],
      'harbor/environments/base.py': ['class BaseEnvironment:', '    pass'],
      'harbor/models/agent/context.py': ['class AgentContext:', '    pass'],
      'harbor/agents/options.py': ['class InstalledAgentOptions:', '    pass'],
      'harbor/agents/installed/node_install.py': ['def nvm_node_install_snippet(node_major=22):', '    return "nvm install %d" % node_major'],
      'harbor/agents/installed/base.py': ['from harbor.agents.installed import StubAgent as BaseInstalledAgent'],
      'harbor/agents/installed/__init__.py': [
        'class StubAgent:',
        '    _SUPPORTED_PROVIDERS = frozenset({"anthropic", "nvidia", "openai"})',
        '    def __init__(self, logs_dir=None, model_name=None, extra_env=None, **kwargs):',
        '        self.logs_dir, self.model_name, self._extra_env, self.kwargs, self.commands = logs_dir, model_name, dict(extra_env or {}), kwargs, []',
        '    @classmethod',
        '    def parse_options(cls, kwargs=None, env=None):',
        '        return kwargs',
        '    def _env_sources(self):',
        '        return (self._extra_env,)',
        '    def _build_register_skills_command(self):',
        '        return None',
        '    async def exec_as_agent(self, environment, command, env=None, cwd=None, timeout_sec=None):',
        '        self.commands.append(command)',
        '    @classmethod',
        '    def _provider_env_keys(cls, provider):',
        '        return (provider.upper() + "_API_KEY", provider.upper() + "_BASE_URL")',
        '    def build_cli_flags(self):',
        '        return "--thinking high"',
        '    def _build_custom_models_json(self, access, model_id):',
        '        raise AssertionError("the stock Pi custom endpoint was asked for a Particle model")',
        '    def _build_full_openclaw_config(self):',
        '        return {"agents": {"defaults": {"workspace": "."}}, "tools": {"deny": ["message"]}}',
        '    @staticmethod',
        '    def _deep_merge(base, override):',
        '        for k, v in override.items():',
        '            if isinstance(v, dict) and isinstance(base.get(k), dict):',
        '                StubAgent._deep_merge(base[k], v)',
        '            else:',
        '                base[k] = v',
        '        return base',
      ],
    };
    for (const [m, cls] of [['claude_code', 'ClaudeCode'], ['codex', 'Codex'], ['hermes', 'Hermes'], ['mini_swe_agent', 'MiniSweAgent'], ['openclaw', 'OpenClaw'], ['pi', 'Pi'], ['gemini_cli', 'GeminiCli'], ['grok_build', 'GrokBuild'], ['muse_code', 'MuseCode']]) files['harbor/agents/installed/' + m + '.py'] = ['from harbor.agents.installed import StubAgent', 'class ' + cls + '(StubAgent):', '    pass'];
    for (const [f, lines] of Object.entries(files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), lines.join('\n') + '\n'); }
  };
  const script = [
    'import asyncio, json, sys',
    'import agents',
    'broker, root = sys.argv[1], sys.argv[2]',
    'out = {}',
    'def make(cls, cell):',
    '    return cls(logs_dir=root + "/" + cell + "__a1/" + cell + "__Trial/agent", model_name="particle/particle-1", broker_url=broker, cell=cell, attempt=1)',
    'pi = make(agents.FrontierPi, "pi-p1")',
    'asyncio.run(pi._frontier_bind())',
    'out["pi"] = {"env": pi._extra_env, "url": pi._frontier_url, "models_json": pi._build_custom_models_json(None, "particle-1"), "kwargs": pi.kwargs, "cli_flags": pi.build_cli_flags()}',
    'oc = make(agents.FrontierOpenClaw, "openclaw-p1")',
    'asyncio.run(oc._frontier_bind())',
    'out["openclaw"] = {"env": oc._extra_env, "config": oc._build_full_openclaw_config(), "supported": sorted(oc._SUPPORTED_PROVIDERS),',
    '    "env_keys": {p: list(oc._provider_env_keys(p)) for p in ("particle", "openai")}}',
    'h = make(agents.FrontierHermes, "hermes-p1")',
    'asyncio.run(h._frontier_bind())',
    'asyncio.run(h.run("Fix the build.", None, None))',
    'out["hermes"] = {"env": h._extra_env, "commands": h.commands}',
    'out["refused"] = {}',
    'for name, cls in (("claude-code", agents.FrontierClaudeCode), ("codex", agents.FrontierCodex), ("mini-swe-agent", agents.FrontierMiniSweAgent)):',
    '    try:',
    '        make(cls, "x")',
    '        out["refused"][name] = None',
    '    except ValueError as e:',
    '        out["refused"][name] = str(e)',
    'print(json.dumps(out))',
  ].join('\n');
  test('Hermes runs custom:particle, OpenClaw and Pi get Particle provider blocks on the slot\'s route, each keyed by the per-trial token', async () => {
    const dir = fresh('stub');
    stub(join(dir, 'stub'));
    writeFileSync(join(dir, 'check.py'), script + '\n');
    const binds: any[] = [];
    const broker = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: createBroker({ proxy: 'http://proxy', gateway: 'http://172.17.0.1:8790', models: [MODEL], log: join(dir, 'binds.jsonl'), controlToken: 'c',
      fetch: (async (_u: string, init: RequestInit) => { binds.push(JSON.parse(String(init.body))); return new Response('{}'); }) as typeof fetch }) });
    try {
      const proc = Bun.spawn(['python3', join(dir, 'check.py'), 'http://127.0.0.1:' + broker.port, join(dir, 'jobs')], { env: { PATH, PYTHONPATH: join(dir, 'stub') + ':' + HERE }, stdout: 'pipe', stderr: 'pipe' });
      const [code, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
      expect(stderr).toBe('');
      expect(code).toBe(0);
      const out = JSON.parse(stdout);
      const tokens = binds.map((b) => b.token as string);
      expect(binds.map((b) => [b.slot, b.models])).toEqual([['pi-p1__Trial', [MODEL]], ['openclaw-p1__Trial', [MODEL]], ['hermes-p1__Trial', [MODEL]]]);
      const route = (cell: string) => 'http://172.17.0.1:8790/' + cell + '__Trial/particle';
      expect(out.pi.env).toEqual({ OPENAI_BASE_URL: route('pi-p1') + '/v1', OPENAI_API_KEY: tokens[0] });
      expect(out.pi.kwargs).toMatchObject({ thinking: 'high', model_api: 'openai-completions' });
      expect(out.pi.cli_flags).toBe('--thinking high --');
      expect(out.pi.models_json.providers['harbor-endpoint']).toMatchObject({ baseUrl: route('pi-p1') + '/v1', apiKey: '$OPENAI_API_KEY', api: 'openai-completions', models: [{ id: 'particle-1', reasoning: true, contextWindow: 1_048_576, maxTokens: 128_000 }] });
      expect(out.openclaw.env).toEqual({ OPENAI_BASE_URL: route('openclaw-p1') + '/v1', OPENAI_API_KEY: tokens[1] });
      expect(out.openclaw.supported).toContain('particle');
      expect(out.openclaw.env_keys).toEqual({ particle: [], openai: ['OPENAI_API_KEY', 'OPENAI_BASE_URL'] });
      expect(out.openclaw.config.models.providers.particle).toMatchObject({ baseUrl: route('openclaw-p1') + '/v1', apiKey: '$' + '{OPENAI_API_KEY}', api: 'openai-completions' });
      expect(out.openclaw.config.agents.defaults).toMatchObject({ workspace: '.', model: { primary: 'particle/particle-1' }, thinkingDefault: 'high' });
      expect(out.openclaw.config.tools).toEqual({ deny: ['message', 'group:web', 'browser'], web: { search: { enabled: false }, fetch: { enabled: false } } });
      expect(out.hermes.commands[0]).toContain('"disabled_toolsets": ["web", "browser"]}, "web": {"keyless_fallback": false}');
      expect(out.hermes.env).toEqual({ OPENAI_BASE_URL: route('hermes-p1') + '/v1', OPENAI_API_KEY: tokens[2] });
      expect(out.hermes.commands[0]).toContain('"custom_providers": [{"name": "particle"');
      expect(out.hermes.commands[1]).toContain('--model particle-1 --provider custom:particle ');
      for (const name of ['claude-code', 'codex', 'mini-swe-agent']) expect(out.refused[name]).toStartWith('HE-FRONTIER-012 ' + name + ' has no route for particle:particle-1');
      for (const t of tokens) {
        expect(JSON.stringify([out.pi.models_json, out.openclaw.config, out.hermes.commands])).not.toContain(t);
      }
    } finally {
      broker.stop(true);
    }
  }, 30_000);
});

describe('vm-run.sh keeps PARTICLE_API_KEY to the proxy', () => {
  const src = readFileSync(join(HERE, 'vm-run.sh'), 'utf8');
  test('the key is held back like the others and exported only into the metering proxy\'s scrubbed subshell', () => {
    expect(src).toContain('. "$repo/scripts/ubicloud/provider-keys.sh"');
    expect(src).toContain('export -n "$' + '{provider_keys[@]}" 2>/dev/null || true');
    expect(src).toMatch(/^unset UBICLOUD_API_KEY VOYAGE_API_KEY GOOGLE_API_KEY CURSOR_API_KEY$/m);
    const keeps = [...src.matchAll(/KEEP="?([^"]+?)"? run_scrubbed setsid bun (\S+)/g)].map((m) => [m[2], m[1]!.split(' ')]);
    expect(keeps).toEqual([
      ['scripts/frontier-harbor/fake-upstream.ts', ['FAKE_UPSTREAM_CANARY']],
      ['runner/proxy/metering-proxy.ts', ['$' + '{proxy_keys[*]}', 'SHOOTOUT_PROXY_CONTROL_TOKEN']],
      ['scripts/frontier-harbor/broker.ts', ['SHOOTOUT_PROXY_CONTROL_TOKEN']],
    ]);
    expect(src).toContain('harbor_env=("$' + '{safe_env[@]}" "PYTHONPATH=$here")');
    expect(src).toContain('for k in "$' + '{proxy_keys[@]}"; do export "$k=$canary"; done;');
    expect(src).toContain('--upstream particle=http://127.0.0.1:8799/particle');
  });
  test('run_scrubbed passes PARTICLE_API_KEY on only where KEEP names it', () => {
    const fn = src.match(/^run_scrubbed\(\) \{\n[\s\S]*?\n\}\n/m)![0];
    const canary = 'fake-particle-key-canary-' + randomBytes(8).toString('hex');
    const probe = (keep: string) => spawnSync('bash', ['-c', fn + '(KEEP="' + keep + '" run_scrubbed python3 -c \'import os, sys; sys.stdout.write(str("PARTICLE_API_KEY" in os.environ))\')'], { env: { PATH, PARTICLE_API_KEY: canary }, encoding: 'utf8' });
    expect(probe('SHOOTOUT_PROXY_CONTROL_TOKEN').stdout).toBe('False');
    expect(probe('FAKE_UPSTREAM_CANARY').stdout).toBe('False');
    expect(probe('ANTHROPIC_API_KEY OPENAI_API_KEY PARTICLE_API_KEY SHOOTOUT_PROXY_CONTROL_TOKEN').stdout).toBe('True');
  });
  test('a shard with Particle cells needs PARTICLE_API_KEY before anything runs', () => {
    const prereg = particlePrereg([['pi-p1', 'pi']]);
    const tb21 = fresh('tb21');
    const run = (env: Record<string, string>) => spawnSync('bash', [join(HERE, 'vm-run.sh'), '--prereg', prereg, '--name', 's1', '--lease-usd', '5', '--out', fresh('out'), '--tb21', tb21], { env: { PATH, HOME: fresh('home'), ...env }, encoding: 'utf8' });
    const none = run({});
    expect(none.status).toBe(2);
    expect(none.stderr).toContain('none of the provider keys (ANTHROPIC_API_KEY OPENAI_API_KEY PARTICLE_API_KEY OPENROUTER_API_KEY GEMINI_API_KEY XAI_API_KEY) is set');
    const openaiOnly = run({ OPENAI_API_KEY: 'fake-openai-key-canary-' + randomBytes(8).toString('hex') });
    expect(openaiOnly.status).toBe(2);
    expect(openaiOnly.stdout).toContain('the shard uses particle models and PARTICLE_API_KEY is not set');
    expect(openaiOnly.stdout).toContain('shard s1: cells pi-p1');
  }, 60_000);
});

describe('the chain on the Particle route, keyless (broker.ts, the metering proxy, fake-upstream.ts)', () => {
  test('fake-upstream answers its Particle route the way Particle does, and its other chat route as before', async () => {
    const p = await reply('/particle/v1/chat/completions', { model: 'particle-1' }, 1).json() as any;
    expect(p.model).toBe('particle-ai/particle-1');
    expect(p.choices[0].message.reasoning_content).toBeTruthy();
    expect(p.usage.completion_tokens_details.reasoning_tokens).toBeGreaterThan(0);
    const streamed = await reply('/particle/v1/chat/completions', { model: 'particle-1', stream: true }, 2).text();
    expect(streamed.indexOf('reasoning_content')).toBeLessThan(streamed.indexOf('Fake upstream reply'));
    expect(streamed).toContain('"usage"');
    const o = await reply('/v1/chat/completions', { model: 'gpt-6.1-sol' }, 3).json() as any;
    expect(o.model).toBe('gpt-6.1-sol');
    expect(o.choices[0].message.reasoning_content).toBeUndefined();
  });
  test('a Particle trial reaches the fake model only with its own token; the provider key never comes back and the token never goes upstream', async () => {
    const dir = fresh('chain');
    const canary = 'fake-particle-key-canary-' + randomBytes(16).toString('hex');
    const control = randomBytes(16).toString('hex');
    const seen: Array<{ path: string; cred: string; body: string }> = [];
    let k = 0;
    const upstream = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req) {
      const body = req.method === 'POST' ? await req.text() : '';
      const path = new URL(req.url).pathname;
      seen.push({ path, cred: (req.headers.get('authorization') ?? '').replace(/^Bearer /, ''), body });
      return reply(path, body ? JSON.parse(body) : {}, ++k);
    } });
    const lease = BudgetRun.openLease({ runId: 'particle-chain:s1', leaseUsd: 20, ledgerPath: join(dir, 'ledger.sqlite') });
    const usageLog = join(dir, 'usage.ndjson');
    const proxy = new MeteringProxy({ controlToken: control, upstream: { particle: 'http://127.0.0.1:' + upstream.port + '/particle' },
      policy: { lease, env: { PARTICLE_API_KEY: canary }, usageLog, maxOutputTokens: 128_000, refuseHostedTools: true, captureRoot: join(dir, 'jobs'), allowModels: [MODEL] } });
    proxy.start();
    const base = 'http://127.0.0.1:' + proxy.port;
    const log = join(dir, 'binds.jsonl');
    const broker = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: createBroker({ proxy: base, gateway: base, models: [MODEL], log, controlToken: control, capture: true }) });
    try {
      const slot = await (await fetch('http://127.0.0.1:' + broker.port + '/bind', { method: 'POST', body: JSON.stringify({ trial: 'p1__AbC', cell: 'pi-p1', attempt: 1, harness: 'pi', model: MODEL }) })).json() as { token: string; base_url: string };
      expect(slot.base_url).toBe(base + '/p1__AbC/particle');
      const chat = (body: object, t = slot.token, route = '/v1/chat/completions') => fetch(slot.base_url + route, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + t }, body: JSON.stringify(body) });
      const msg = { model: 'particle-1', stream: true, stream_options: { include_usage: true }, reasoning_effort: 'high', max_completion_tokens: 128_000, tools: [{ type: 'function', function: { name: 'bash', parameters: { type: 'object' } } }], messages: [{ role: 'user', content: 'hi' }] };
      const rs = await chat(msg);
      const ts = await rs.text();
      const rn = await chat({ ...msg, stream: false });
      const tn = await rn.text();
      expect([rs.status, rn.status]).toEqual([200, 200]);
      expect(ts).toContain('particle-ai/particle-1');
      expect(ts).toContain('reasoning_content');
      expect(tn).toContain('particle-ai/particle-1');
      expect((await chat({ ...msg, tools: [{ type: 'web_search' }] })).status).toBe(400);
      expect((await chat({ ...msg, model: 'gpt-6.1-sol' })).status).toBeGreaterThanOrEqual(400);
      expect((await chat(msg, 'trial-token:p1__AbC.' + 'f'.repeat(32))).status).toBe(403);
      expect((await chat({ model: 'particle-1', input: 'hi' }, slot.token, '/v1/responses')).status).toBeGreaterThanOrEqual(400);
      await fetch('http://127.0.0.1:' + broker.port + '/unbind-all', { method: 'POST' });
      expect((await chat(msg)).status).toBe(403);
      expect(seen.map((s) => s.path)).toEqual(['/particle/v1/chat/completions', '/particle/v1/chat/completions']);
      expect(seen.every((s) => s.cred === canary)).toBe(true);
      expect(seen.some((s) => s.body.includes('trial-token:'))).toBe(false);
      const captureFile = join(dir, 'jobs', 'pi-p1__a1', 'p1__AbC', 'proxy-capture', 'proxy-requests.ndjson');
      const cap = readFileSync(captureFile, 'utf8');
      expect(JSON.parse(cap.split('\n')[0]!)).toMatchObject({ seq: 0, route: '/v1/chat/completions', body: { model: 'particle-1', reasoning_effort: 'high', max_completion_tokens: 128_000 } });
      for (const text of [cap, ts, tn, readFileSync(usageLog, 'utf8'), readFileSync(log, 'utf8')]) expect(text).not.toContain(canary);
      expect(cap).not.toContain(slot.token);
      expect(readFileSync(log, 'utf8')).not.toContain(slot.token);
      const lines = readFileSync(usageLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as UsageLine);
      const forwarded = lines.filter((l) => l.outcome === 'forwarded');
      expect(forwarded.map((l) => [l.provider, l.model, l.status])).toEqual([['particle', 'particle-1', 200], ['particle', 'particle-1', 200]]);
      expect(forwarded.every((l) => (l.actual_usd ?? 0) > 0)).toBe(true);
      expect(effortsSent(lines.filter((l) => l.key === 'p1__AbC'))).toEqual({ [MODEL]: { reasoning_effort: { high: 2 } } });
      expect(agentLoopEfforts(captureFile, MODEL, 'high')).toMatchObject({ requests: 2, matching: 2 });
    } finally {
      broker.stop(true);
      proxy.stop();
      upstream.stop(true);
    }
  });
});
