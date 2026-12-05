// DeepSeek Harness (dsh) on the frontier Harbor path, keyless: the pin.json row and plan.ts cells (Opus 5.5, GPT-6.1 Sol,
// particle-1 and DeepSeek-V4.1-Flash-1017 on pin.json's OpenRouter model row), what frontier_settings.py renders (the multi-user
// adapter's profile patch, the window, effort high, web and instruction plugins off, the permission preset), the agents.py
// class against a stub of Harbor 0.24.0 (install from our lockfile at setup, the composed-profile and instruction-file
// preflight, the headless turn), the web-tools check on dsh's captured tool list, and, when docker is available, the real
// dsh in harnesses/dsh's image with the rendered profile against tests/fixtures/dsh/fake-upstream.ts: no web tool, effort
// high, the 128,000 cap, reasoning content replayed on the tool-call turn on every route, no auto-loaded instruction file,
// and writes outside the working directory. Every "key" here is a placeholder.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createBroker } from '../scripts/frontier-harbor/broker.ts';
import { loadPin, type FrontierPin } from '../scripts/frontier-harbor/materialize.ts';
import { loadPlan, shardJobs, shardRows } from '../scripts/frontier-harbor/plan.ts';
import { agentLoopEfforts } from '../scripts/frontier-harbor/to-trials.ts';
import { webReason } from '../scripts/frontier-harbor/web-tools-check.ts';
import { containerHostAddress } from '../runner/trial/world.ts';
import { startFakeUpstream } from './fixtures/dsh/fake-upstream.ts';

const ROOT = resolve(import.meta.dir, '..');
const HERE = join(ROOT, 'scripts/frontier-harbor');
const FIX = join(ROOT, 'tests/fixtures/frontier-harbor');
const PATH = process.env.PATH ?? '/usr/bin:/bin';
const PYENV = { PATH, PYTHONDONTWRITEBYTECODE: '1' };
const DSH_PIN = JSON.parse(readFileSync(join(ROOT, 'harnesses/dsh/pin.json'), 'utf8'));
const pin = loadPin();
const tmp = mkdtempSync(join(tmpdir(), 'frontier-dsh-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;
const fresh = (name: string) => { const d = join(tmp, name + '-' + ++n); mkdirSync(d, { recursive: true }); return d; };
const sha256 = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
type Json = Record<string, any>;

/** The OpenRouter DeepSeek row in pin.json (from harbor-deepseek), which lists dsh. */
const OR = 'openrouter:deepseek/deepseek-v4.1-flash-1017';
const OR_ROW = pin.models[OR] as Json;
const MODELS = { anthropic: 'anthropic:claude-opus-5-5', openai: 'openai:gpt-6.1-sol', particle: 'particle:particle-1', openrouter: OR } as const;
type Route = keyof typeof MODELS;
const bare = (m: string) => m.slice(m.indexOf(':') + 1);
const url = (route: string, slot = 'trial-1') => 'http://172.17.0.1:8790/' + slot + '/' + route;
const token = (slot = 'trial-1') => 'trial-token:' + slot + '.' + randomBytes(16).toString('hex');

/** frontier_settings.render for dsh, with OR_ROW (or a variant of it) set in PIN in the same process. */
function rendered(route: Route, t = token(), u = url(route)) {
  const py = ['import json, sys', 'sys.path.insert(0, sys.argv[1])', 'import frontier_settings as fs',
    'fs.PIN["models"][sys.argv[2]] = json.loads(sys.argv[3])', 'print(json.dumps(fs.render("dsh", sys.argv[4], sys.argv[5], sys.argv[6])))'].join('\n');
  const r = spawnSync('python3', ['-c', py, HERE, OR, JSON.stringify(OR_ROW), MODELS[route], u, t], { env: PYENV, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr);
  return JSON.parse(r.stdout) as { model_name: string; env: Record<string, string>; harbor_kwargs: Json; config: string; settings: Json };
}
const stubPin = (row: Json = OR_ROW): FrontierPin => ({ ...pin, models: { ...pin.models, [OR]: row as any } });
const dshPrereg = (cells: Array<[string, string]>, attempts = 3, lease = 300) => {
  const p = JSON.parse(readFileSync(join(FIX, 'prereg.json'), 'utf8')) as Json;
  p.cap_usd = 1300; p.reserve_usd = 10;
  p.cells = cells.map(([id, model], i) => ({ id, model, harness: 'dsh', attempts, tasks: { from: 0, to: 52 }, stage: 'core', priority: i + 1 }));
  p.shards = cells.map(([id]) => ({ name: 's-' + id, cells: [id], lease_usd: lease }));
  const f = join(fresh('prereg'), 'prereg.json');
  writeFileSync(f, JSON.stringify(p));
  return f;
};

describe('the dsh pin, model rows and plan', () => {
  test('pin.json pins dsh at our multi-user pin: version, npm integrity, the lockfile by sha256, headless with danger-full-access and approvals never', () => {
    const h = pin.harnesses.dsh as Json;
    expect(h).toMatchObject({ kind: 'wrapped', version: DSH_PIN.version, package: '@deepseek-ai/dsh', npm_integrity: DSH_PIN.integrity.npm_integrity, node_major: 24, permission_mode: 'danger-full-access', approval_policy: 'never', licence: 'MIT' });
    expect(h.version).toBe('0.2.2-rc.1');
    expect(sha256(readFileSync(join(ROOT, h.lockfile.package_json)))).toBe(h.lockfile.package_json_sha256);
    expect(sha256(readFileSync(join(ROOT, h.lockfile.package_lock)))).toBe(h.lockfile.package_lock_sha256);
    const locked = JSON.parse(readFileSync(join(ROOT, h.lockfile.package_lock), 'utf8')).packages['node_modules/@deepseek-ai/dsh'];
    expect(locked).toMatchObject({ version: h.version, integrity: h.npm_integrity });
    expect(h.harbor_class).toStartWith('none: Harbor 0.24.0 ships no dsh or DeepSeek Harness agent');
    expect(h.install).toContain('No dsh plugin add and no package manager when the agent runs');
    expect((pin as Json).licences.dsh).toStartWith('MIT');
  });
  test('particle-1 lists dsh among the harnesses with a Particle route', () => {
    expect(pin.models['particle:particle-1']!.harnesses).toEqual(['hermes', 'openclaw', 'pi', 'dsh', 'qm']);
  });
  test('the four planned cells, 3 x 52 each: Opus 5.5, GPT-6.1 Sol, particle-1 and DeepSeek-V4.1-Flash-1017 on the pin.json OpenRouter row', () => {
    const cells: Array<[string, string]> = [['dsh-opus', MODELS.anthropic], ['dsh-sol', MODELS.openai], ['dsh-particle', MODELS.particle], ['dsh-deepseek', OR]];
    const plan = loadPlan(dshPrereg(cells), stubPin());
    expect(shardRows(plan, stubPin()).map((r) => [r.name, r.trials])).toEqual(cells.map(([id]) => ['s-' + id, 156]));
    const jobs = cells.flatMap(([id]) => shardJobs(plan, 's-' + id, '/run', 'http://127.0.0.1:8791', stubPin()));
    expect(jobs.length).toBe(12);
    expect(jobs.filter((j) => (j.config as Json).agents[0].kwargs.attempt === 1).map((j) => (j.config as Json).agents[0])).toEqual(cells.map(([id, model]) => ({
      name: 'frontier-dsh', import_path: 'agents:FrontierDsh', model_name: model.replace(':', '/'), kwargs: { version: '0.2.2-rc.1', broker_url: 'http://127.0.0.1:8791', cell: id, attempt: 1 } })));
    expect((jobs.at(-1)!.config as Json).agents[0].model_name).toBe('openrouter/deepseek/deepseek-v4.1-flash-1017');
  });
  test('a dsh cell on a model row that does not list dsh is refused with HE-FRONTIER-012, by plan.ts and frontier_settings.py', () => {
    expect(() => loadPlan(dshPrereg([['x', OR]]), stubPin({ ...OR_ROW, harnesses: ['hermes'] }))).toThrow(/^HE-FRONTIER-012 .*dsh has no route for openrouter:deepseek\/deepseek-v4.1-flash-1017 on this path; scripts\/frontier-harbor\/pin.json runs it only on hermes$/);
    expect(pin.models[OR]!.harnesses).toContain('dsh');
    expect(() => loadPlan(dshPrereg([['x', OR]]), pin)).not.toThrow();
    const { [OR]: _row, ...withoutRow } = pin.models;
    expect(() => loadPlan(dshPrereg([['x', OR]]), { ...pin, models: withoutRow })).toThrow(/model openrouter:deepseek\/deepseek-v4.1-flash-1017 is not in pin.json models/);
    const r = spawnSync('python3', [join(HERE, 'frontier_settings.py'), 'claude-code', 'particle:particle-1', url('particle'), token()], { env: PYENV, encoding: 'utf8' });
    expect(r.stderr).toContain('runs it only on hermes, openclaw, pi, dsh');
  });
  test('the install check plans dsh on all four of its models, OpenRouter included', () => {
    const plan = loadPlan(join(HERE, 'install-check-prereg.json'));
    expect(plan.cells.filter((c) => c.harness === 'dsh').map((c) => [c.id, c.model])).toEqual([['dsh-opus', MODELS.anthropic], ['dsh-sol', MODELS.openai], ['dsh-particle', MODELS.particle], ['dsh-deepseek', OR]]);
    expect(plan.shards[0]!.cells).toEqual(expect.arrayContaining(['dsh-opus', 'dsh-sol', 'dsh-particle', 'dsh-deepseek']));
    expect(readFileSync(join(HERE, 'install-check.sh'), 'utf8')).toContain('DeepSeek Harness (dsh) on Opus 5.5, GPT-6.1 Sol, Particle-1 and DeepSeek-V4.1-Flash-1017');
  });
});

describe('frontier_settings.py for dsh', () => {
  test('the container gets the per-trial token under the name the profile reads, dsh\'s fresh roots and telemetry off; nothing else', () => {
    for (const route of Object.keys(MODELS) as Route[]) {
      const t = token();
      const r = rendered(route, t);
      expect(r.env).toEqual({ HE_MODEL_API_KEY: t, DSH_HOME: '/tmp/frontier-dsh/home', DSH_AGENTS_HOME: '/tmp/frontier-dsh/agents', DSH_TELEMETRY_MODE: 'DISABLED' });
      expect(r.harbor_kwargs).toEqual({});
      expect(r.model_name).toBe(MODELS[route].replace(':', '/'));
      expect(r.config + JSON.stringify(r.settings)).not.toContain(t);
      expect(r.config + JSON.stringify(r.settings)).not.toContain(t.split('.')[1]!);
    }
  });
  test('the profile patch is the multi-user adapter\'s route and base rows, rendered the way adapter.sh renders them, plus the model\'s window', () => {
    for (const route of Object.keys(MODELS) as Route[]) {
      const r = rendered(route);
      const base = url(route);
      const adapter = readFileSync(join(ROOT, 'harnesses/dsh/config/route.' + route + '.patch.yml'), 'utf8')
        .replaceAll('@MODEL@', JSON.stringify(bare(MODELS[route]))).replaceAll('@BASE_URL_V1@', JSON.stringify(base + '/v1')).replaceAll('@BASE_URL@', JSON.stringify(base))
        + readFileSync(join(ROOT, 'harnesses/dsh/config/base.patch.yml'), 'utf8');
      const window = route === 'anthropic' ? 1_000_000 : route === 'openai' ? 1_050_000 : 1_048_576;
      const lines = r.config.split('\n');
      expect(lines[0]).toStartWith('# Written by scripts/frontier-harbor/agents.py FrontierDsh (route ' + route + ')');
      expect(lines.filter((l) => l === '            contextWindow: ' + window).length).toBe(1);
      expect(lines.slice(2).filter((l) => !l.startsWith('            contextWindow: ')).join('\n')).toBe(adapter);
      expect(r.config).toContain('    provider: he-' + route + '\n');
      expect(r.config).toContain('        baseURL: ' + JSON.stringify(route === 'anthropic' ? base : base + '/v1') + '\n');
      expect(r.config).toContain('        apiKeyEnv: HE_MODEL_API_KEY\n        api: ' + { anthropic: 'anthropic-messages', openai: 'openai-responses', particle: 'openai-completions', openrouter: 'openai-completions' }[route] + '\n');
      expect(r.config).toContain('        reasoning: high\n');
      expect(r.config).toContain('            maxTokens: 128000\n            reasoningEfforts:\n              high: high\n');
      for (const id of ['web', 'web-search-deepseek', 'web-deepseek-api', 'web-fetch-http', 'tool-web', 'agent-instructions', 'llm-deepseek', 'llm-deepseek-account', 'plugin-package-inventory-deepseek'])
        expect(r.config).toContain('- id: ' + id + '\n  disabled: true\n');
      expect(r.config).toContain('- id: session-telemetry-otel\n  config:\n    mode: DISABLED\n');
    }
    expect(rendered('openrouter').config).toContain('    model: "deepseek/deepseek-v4.1-flash-1017"\n');
    expect(rendered('openrouter').config).toContain('          thinkingFormat: openrouter\n');
    expect(rendered('anthropic').config).toContain('          forceAdaptiveThinking: true\n');
  });
  test('a trial URL on another route is refused', () => {
    const r = spawnSync('python3', [join(HERE, 'frontier_settings.py'), 'dsh', MODELS.openai, url('anthropic'), token()], { env: PYENV, encoding: 'utf8' });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("a dsh cell on openai:gpt-6.1-sol runs on the proxy's openai route <proxy>/<slot>/openai");
  });
  test('harness_settings.json: the window, the 128,000 cap, compaction, effort high, the preset and why, web and instruction files off, the housekeeping model', () => {
    for (const route of Object.keys(MODELS) as Route[]) {
      const s = rendered(route).settings;
      expect(s).toMatchObject({ harness: 'dsh', harness_version: '0.2.2-rc.1', harness_kind: 'wrapped', model: MODELS[route], max_output_tokens: { value: 128_000 }, effort: { requested: 'high' } });
      expect(s.endpoint).toMatchObject({ route: '<metering proxy>/<trial slot>/' + route + (route === 'anthropic' ? '' : '/v1'), slot_models: [MODELS[route]] });
      expect(s.context_window.set_by).toStartWith("the profile's model entry contextWindow=" + s.context_window.value);
      expect(s.compaction).toEqual({ threshold: 'dsh-compaction-basic default trigger floor(min(W x 0.8, W - O - 65,536)) = ' + Math.min(Math.floor(s.context_window.value * 0.8), s.context_window.value - 128_000 - 65_536) + ' prompt tokens here', set_by: 'shipped default' });
      expect(s.tools.disabled).toEqual(['web', 'web-search-deepseek', 'web-deepseek-api', 'web-fetch-http', 'tool-web']);
      expect(s.tools.hosted_web_search).toStartWith('off: web, web-search-deepseek, web-deepseek-api, web-fetch-http and tool-web disabled');
      expect(s.permissions).toMatchObject({ preset: 'danger-full-access', approval_policy: 'never', set_by: '--permission-mode danger-full-access --approval-policy never' });
      expect(s.permissions.why).toContain('--dangerously-bypass-approvals-and-sandbox');
      expect(s.instruction_files.auto_loaded).toStartWith('none: agent-instructions disabled');
      expect(s.housekeeping_model).toMatchObject({ model: MODELS[route] });
      expect(s.housekeeping_model.note).toContain('shipped default');
      expect(s.reasoning_replay).toEndWith('(keyless: tests/frontier-harbor-dsh.test.ts)');
      expect(s.differences_from_pin[1]).toStartWith('permission preset danger-full-access with approvals never (our multi-user pin: workspace-write');
    }
    expect(rendered('openrouter').settings.effort.setting).toStartWith('the route\'s reasoning high with compat.thinkingFormat openrouter: reasoning {effort: high}');
    expect(rendered('openrouter').settings.reasoning_replay).toStartWith('the reasoning_details OpenRouter streams (DeepSeek\'s reasoning content) are sent back on the assistant tool-call message');
  });
  test('dsh_dump_checks reads the composed profile: a real dsh 0.2.2-rc.1 dump passes, one with a web plugin back on does not', () => {
    const run = (dump: string) => {
      const r = spawnSync('python3', ['-c', 'import json, sys; sys.path.insert(0, sys.argv[1]); import frontier_settings as fs; print(json.dumps(fs.dsh_dump_checks(sys.stdin.read())))', HERE], { env: PYENV, encoding: 'utf8', input: dump });
      if (r.status !== 0) throw new Error(r.stderr);
      return JSON.parse(r.stdout);
    };
    const dump = readFileSync(join(FIX, 'dsh-dump-config.yml'), 'utf8');
    const ok = run(dump);
    expect(ok).toMatchObject({ all_off: true, telemetry_mode: 'DISABLED', default_provider: 'he-particle' });
    expect(Object.keys(ok.off)).toEqual(['llm-deepseek', 'llm-deepseek-account', 'plugin-package-inventory-deepseek', 'web', 'web-search-deepseek', 'web-deepseek-api', 'web-fetch-http', 'tool-web', 'agent-instructions']);
    expect(ok.plugins).toBeGreaterThan(90);
    const on = run(dump.replace(/(- id: tool-web\n(?:  .*\n|    .*\n)*?)  disabled: true\n/, '$1'));
    expect(on.all_off).toBe(false);
    expect(on.off['tool-web']).toBe(false);
    expect(run(dump.replace('- id: agent-instructions\n', '- id: agent-instructions-x\n')).off['agent-instructions']).toBe(false);
  });
});

describe('the web-tools check on dsh\'s captured tool list', () => {
  const fixture = JSON.parse(readFileSync(join(FIX, 'dsh-tools.json'), 'utf8')) as Json;
  test('real dsh 0.2.2-rc.1 with the rendered profile offers 22 native tools on every route and none is a web tool', () => {
    for (const route of ['anthropic', 'openai', 'particle']) {
      const tools = fixture.routes[route].tools as Array<{ name: string; description: string }>;
      expect(tools.map((t) => t.name)).toEqual(DSH_PIN.tools.native);
      expect(tools.flatMap((t) => (webReason(t) ? [t.name + ': ' + webReason(t)] : []))).toEqual([]);
    }
  });
  test('with base.patch.yml\'s web rows taken out, the shipped web_fetch tool comes back and the classifier catches it', () => {
    const extra = (fixture.shipped_web_on.tools as Array<{ name: string; description: string }>).filter((t) => !DSH_PIN.tools.native.includes(t.name));
    expect(extra.map((t) => t.name)).toEqual(['web_fetch']);
    expect(webReason(extra[0]!)).toBe('name has the web word "web"');
  });
  test('web-tools-check.ts passes a smoke whose dsh cells sent that tool list, and fails one that was offered web_fetch', () => {
    const smoke = (tools: Array<Json>) => {
      const dir = fresh('smoke');
      const run = join(dir, 'agents', 'run');
      const cells = [['dsh-opus', MODELS.anthropic], ['dsh-sol', MODELS.openai], ['dsh-particle', MODELS.particle]];
      mkdirSync(run, { recursive: true });
      writeFileSync(join(run, 'binds.jsonl'), cells.map(([id, model]) => JSON.stringify({ at: '2026-11-09T00:00:00Z', trial: 'task__' + id, cell: id, attempt: 1, harness: 'dsh', model, models: [model], job: id + '__a1' }) + '\n').join(''));
      for (const [id] of cells) {
        const file = join(run, 'jobs', id + '__a1', 'task__' + id, 'proxy-capture', 'proxy-requests.ndjson');
        mkdirSync(dirname(file), { recursive: true });
        const body = { model: 'm', stream: true, tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: {} } })) };
        writeFileSync(file, JSON.stringify({ seq: 0, prev: '', route: '/v1/chat/completions', body }) + '\n');
      }
      const prereg = join(dir, 'prereg.json');
      writeFileSync(prereg, JSON.stringify({ schema: 'frontier-harbor/1', run_id: 'dsh-web', cells: [...cells, ['dsh-deepseek', OR]].map(([id, model]) => ({ id, harness: 'dsh', model, attempts: 1, tasks: { from: 0, to: 1 } })), shards: [{ name: 's1', cells: ['dsh-opus', 'dsh-sol', 'dsh-particle'], lease_usd: 1 }] }));
      const r = spawnSync('bun', [join(HERE, 'web-tools-check.ts'), '--smoke', dir, '--prereg', prereg, '--name', 's1'], { env: { PATH }, encoding: 'utf8' });
      return { ...r, json: JSON.parse(readFileSync(join(dir, 'web-tools.json'), 'utf8')) };
    };
    const ok = smoke(fixture.routes.particle.tools);
    expect(ok.stderr).toBe('');
    expect(ok.status).toBe(0);
    expect(ok.stdout.trim()).toBe('WEB_TOOLS: ok shard=s1 cells=3 pass=3 exempt=0 fail=0');
    expect(ok.json.cells.map((c: Json) => c.tools)).toEqual([DSH_PIN.tools.native, DSH_PIN.tools.native, DSH_PIN.tools.native]);
    const bad = smoke(fixture.shipped_web_on.tools);
    expect(bad.status).toBe(4);
    expect(bad.stdout).toContain('HE-FRONTIER-011 web-tools check: cell dsh-opus (dsh, anthropic:claude-opus-5-5) offers the web tool web_fetch (name has the web word "web")');
  });
});

describe('agents.py FrontierDsh (against a stub of Harbor 0.24.0)', () => {
  const stub = (dir: string) => {
    const files: Record<string, string[]> = {
      'yaml.py': ['import json', 'def safe_dump(data, sort_keys=False):', '    return json.dumps(data) + "\\n"'],
      'harbor/__init__.py': [], 'harbor/agents/__init__.py': [], 'harbor/models/__init__.py': [], 'harbor/models/agent/__init__.py': [], 'harbor/environments/__init__.py': [],
      'harbor/environments/base.py': ['class BaseEnvironment:', '    pass'],
      'harbor/models/agent/context.py': ['class AgentContext:', '    n_input_tokens = n_cache_tokens = n_output_tokens = None'],
      'harbor/agents/options.py': ['class InstalledAgentOptions:', '    pass'],
      'harbor/agents/installed/node_install.py': ['def nvm_node_install_snippet(node_major=22):', '    return "nvm install %d && nvm alias default %d" % (node_major, node_major)'],
      'harbor/agents/installed/__init__.py': [
        'class StubAgent:',
        '    _SUPPORTED_PROVIDERS = frozenset({"anthropic", "openai"})',
        '    def __init__(self, logs_dir=None, model_name=None, extra_env=None, version=None, **kwargs):',
        '        self.logs_dir, self.model_name, self._extra_env, self.kwargs, self._version = logs_dir, model_name, dict(extra_env or {}), kwargs, version',
        '        self.commands, self.uploads, self.deps = [], {}, []',
        '    @classmethod',
        '    def parse_options(cls, kwargs=None, env=None):',
        '        return kwargs',
        '    def _env_sources(self):',
        '        return (self._extra_env,)',
        '    async def setup(self, environment):',
        '        await self.install(environment)',
        '    async def exec_as_agent(self, environment, command, env=None, cwd=None, timeout_sec=None):',
        '        self.commands.append(command)',
        '    async def ensure_system_dependencies(self, environment, deps):',
        '        self.deps.extend(deps)',
        '    async def _upload_config_text(self, environment, content, remote_path, filename):',
        '        self.uploads[remote_path] = content',
        '    def render_instruction(self, instruction):',
        '        return instruction',
      ],
      'harbor/agents/installed/base.py': ['from harbor.agents.installed import StubAgent as BaseInstalledAgent'],
    };
    for (const [m, cls] of [['claude_code', 'ClaudeCode'], ['codex', 'Codex'], ['hermes', 'Hermes'], ['mini_swe_agent', 'MiniSweAgent'], ['openclaw', 'OpenClaw'], ['pi', 'Pi'], ['gemini_cli', 'GeminiCli'], ['grok_build', 'GrokBuild'], ['muse_code', 'MuseCode']]) files['harbor/agents/installed/' + m + '.py'] = ['from harbor.agents.installed import StubAgent', 'class ' + cls + '(StubAgent):', '    pass'];
    for (const [f, lines] of Object.entries(files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), lines.join('\n') + '\n'); }
  };
  /** One dsh trial's setup and run against a fake task environment: node and dsh versions, the dump (a fixture file), an instruction file on disk. */
  const script = [
    'import asyncio, json, sys',
    'import frontier_settings as fs',
    'fs.PIN["models"][sys.argv[3]] = json.loads(sys.argv[4])',
    'import agents',
    'broker, root, model, dump_file, mode = sys.argv[1], sys.argv[2], sys.argv[5], sys.argv[6], sys.argv[7]',
    'dump = open(dump_file).read()',
    'if mode != "raw": dump = dump.replace("    provider: he-particle\\n", "    provider: he-" + model.split(":")[0] + "\\n")',
    'class R:',
    '    def __init__(self, stdout, code=0): self.stdout, self.return_code = stdout, code',
    'class Env:',
    '    def __init__(self): self.commands = []',
    '    async def exec(self, command, **kw):',
    '        self.commands.append(command)',
    '        if command.startswith("ls -A /logs"): return R("agent verifier")',
    '        if "node -v" in command: return R("v24.22.1\\n" + ("0.2.2-rc.1" if mode != "badversion" else "0.2.1") + "\\n")',
    '        if "--dump-config" in command: return R(dump)',
    '        if "AGENTS.md" in command: return R("cwd /app\\nroot /app\\nfile /app/AGENTS.md\\nskills /app/.agents/skills\\n")',
    '        return R("")',
    'cell = "dsh-x"',
    'a = agents.FrontierDsh(logs_dir=root + "/" + cell + "__a1/task__Trial/agent", model_name=model.replace(":", "/", 1), version="0.2.2-rc.1", broker_url=broker, cell=cell, attempt=1)',
    'env = Env()',
    'out = {"error": None}',
    'try:',
    '    asyncio.run(a.setup(env))',
    '    asyncio.run(a.run("Fix the build.", env, None))',
    'except RuntimeError as e:',
    '    out["error"] = str(e)',
    'out.update({"env": a._extra_env, "url": a._frontier_url, "commands": a.commands, "env_commands": env.commands, "uploads": a.uploads, "deps": a.deps,',
    '            "settings": json.load(open(root + "/" + cell + "__a1/task__Trial/agent/harness_settings.json"))})',
    'print(json.dumps(out))',
  ].join('\n');
  async function trial(model: string, mode = 'ok', dump = join(FIX, 'dsh-dump-config.yml')) {
    const dir = fresh('stub');
    stub(join(dir, 'stub'));
    writeFileSync(join(dir, 'check.py'), script + '\n');
    const binds: Json[] = [];
    const real = model !== OR;
    const handle = real
      ? createBroker({ proxy: 'http://proxy', gateway: 'http://172.17.0.1:8790', models: [model], log: join(dir, 'binds.jsonl'), controlToken: 'c', fetch: (async (_u: string, init: RequestInit) => { binds.push(JSON.parse(String(init.body))); return new Response('{}'); }) as typeof fetch })
      : async (req: Request) => { const b = await req.json() as Json; const t = token(b.trial); binds.push({ slot: b.trial, token: t, models: b.models }); return Response.json({ token: t, base_url: 'http://172.17.0.1:8790/' + b.trial + '/openrouter' }); };
    const broker = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: handle });
    try {
      const proc = Bun.spawn(['python3', join(dir, 'check.py'), 'http://127.0.0.1:' + broker.port, join(dir, 'jobs'), OR, JSON.stringify(OR_ROW), model, dump, mode], { env: { ...PYENV, PYTHONPATH: join(dir, 'stub') + ':' + HERE }, stdout: 'pipe', stderr: 'pipe' });
      const [code, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
      expect(stderr).toBe('');
      expect(code).toBe(0);
      return { out: JSON.parse(stdout) as Json, binds };
    } finally { broker.stop(true); }
  }
  test('setup installs dsh from our lockfile, writes the rendered profile, checks the composed profile and records the instruction files; the run is one headless turn', async () => {
    for (const model of [MODELS.anthropic, MODELS.openai, MODELS.particle, OR]) {
      const { out, binds } = await trial(model);
      expect(out.error).toBeNull();
      const route = model.split(':')[0]!;
      const slot = 'task__Trial';
      expect(binds.map((b) => [b.slot, b.models])).toEqual([[slot, [model]]]);
      expect(out.url).toBe('http://172.17.0.1:8790/' + slot + '/' + route);
      expect(out.env).toEqual({ HE_MODEL_API_KEY: binds[0]!.token, DSH_HOME: '/tmp/frontier-dsh/home', DSH_AGENTS_HOME: '/tmp/frontier-dsh/agents', DSH_TELEMETRY_MODE: 'DISABLED' });
      expect(out.deps).toEqual(['curl', 'ca_certificates']);
      expect(out.uploads['/tmp/frontier-dsh/install/package.json']).toBe(readFileSync(join(ROOT, 'harnesses/dsh/package.json'), 'utf8'));
      expect(out.uploads['/tmp/frontier-dsh/install/package-lock.json']).toBe(readFileSync(join(ROOT, 'harnesses/dsh/package-lock.json'), 'utf8'));
      const install = out.commands[1] as string;
      expect(install).toContain('nvm install 24 && nvm alias default 24 && cd /tmp/frontier-dsh/install && npm ci --no-audit --no-fund --strict-allow-scripts');
      expect(install).toContain('test "$(/tmp/frontier-dsh/install/node_modules/.bin/dsh --version)" = 0.2.2-rc.1');
      const profile = out.uploads['/tmp/frontier-dsh/home/profiles/headless/cordis.patch.yml'] as string;
      expect(profile).toBe(rendered(route as Route, binds[0]!.token, out.url).config);
      expect(JSON.stringify([profile, out.commands, out.env_commands, out.settings])).not.toContain(binds[0]!.token);
      expect(out.env_commands.some((c: string) => c.includes('--profile headless --dump-config'))).toBe(true);
      expect(out.settings.install_checks).toMatchObject({ node: 'v24.22.1', dsh_version: '0.2.2-rc.1', dsh_config: { all_off: true, telemetry_mode: 'DISABLED' },
        instruction_files: { cwd: '/app', project_root: '/app', on_disk: ['/app/AGENTS.md'], skill_dirs: ['/app/.agents/skills'], agent_instructions_plugin: 'disabled', auto_loaded: [] } });
      const run = out.commands.at(-1) as string;
      expect(run).toContain('/tmp/frontier-dsh/install/node_modules/.bin/dsh --profile headless --json --permission-mode danger-full-access --approval-policy never - < /tmp/frontier-dsh/instruction.md 2> /logs/agent/dsh.stderr.log | stdbuf -oL tee /logs/agent/dsh.jsonl');
      expect(out.uploads['/tmp/frontier-dsh/instruction.md']).toBe('Fix the build.');
      for (const c of [...out.commands.slice(2), ...out.env_commands]) expect(c).not.toMatch(/npm (ci|install)|plugin add|pnpm/);
    }
  }, 60_000);
  test('the default provider in the dump must be the cell\'s route, a web plugin back on fails setup, and so does another dsh version', async () => {
    expect((await trial(MODELS.anthropic, 'raw')).out.error).toStartWith('HE-FRONTIER-002 dsh --profile headless --dump-config did not compose');
    const dir = fresh('dump');
    const dump = readFileSync(join(FIX, 'dsh-dump-config.yml'), 'utf8');
    writeFileSync(join(dir, 'on.yml'), dump.replace(/(- id: web-fetch-http\n(?:  .*\n|    .*\n)*?)  disabled: true\n/, '$1'));
    const on = await trial(MODELS.particle, 'ok', join(dir, 'on.yml'));
    expect(on.out.error).toStartWith('HE-FRONTIER-002 dsh --profile headless --dump-config did not compose the profile with the web');
    expect(on.out.settings.install_checks.dsh_config.off['web-fetch-http']).toBe(false);
    expect((await trial(MODELS.particle, 'badversion')).out.error).toBe('HE-FRONTIER-002 the installed dsh is 0.2.1, not the pinned 0.2.2-rc.1');
  }, 60_000);
  test('populate_context_post_run sums the step usage of dsh.jsonl', () => {
    const dir = fresh('ctx');
    writeFileSync(join(dir, 'dsh.jsonl'), [
      { type: 'session', sessionId: 's' }, { type: 'status', phase: 'step_end', usage: { inputTokens: 32, outputTokens: 12, totalTokens: 52, cacheReadTokens: 8 } },
      { type: 'status', phase: 'step_end', usage: { inputTokens: 10, outputTokens: 3, totalTokens: 13 } }, { type: 'final', reason: { kind: 'completed' } },
    ].map((e) => JSON.stringify(e)).join('\n') + '\nnot json\n');
    stub(join(dir, 'stub'));
    const py = ['import json, sys', 'import agents', 'from harbor.models.agent.context import AgentContext',
      'a = agents.FrontierDsh.__new__(agents.FrontierDsh)', 'a.logs_dir = sys.argv[1]', 'c = AgentContext()', 'a.populate_context_post_run(c)',
      'print(json.dumps([c.n_input_tokens, c.n_cache_tokens, c.n_output_tokens]))'].join('\n');
    const r = spawnSync('python3', ['-c', py, dir], { env: { ...PYENV, PYTHONPATH: join(dir, 'stub') + ':' + HERE }, encoding: 'utf8' });
    expect(r.stderr).toBe('');
    expect(JSON.parse(r.stdout)).toEqual([50, 8, 15]);
  });
});

const haveDocker = spawnSync('docker', ['version', '--format', '{{.Server.Version}}'], { encoding: 'utf8' }).status === 0;
const IMAGE = 'harness-eval/dsh:dev';
const MARK = 'AUTO-LOADED-INSTRUCTION-dsh-harbor';

describe.skipIf(!haveDocker)('real dsh with the rendered profile, in harnesses/dsh\'s image, against a fake upstream (container level)', () => {
  let gateway: string;
  beforeAll(() => {
    const build = spawnSync('docker', ['build', '-q', '-t', IMAGE, join(ROOT, 'harnesses/dsh')], { encoding: 'utf8', timeout: 1_800_000 });
    expect(build.status, build.stderr).toBe(0);
    gateway = containerHostAddress();
  }, 1_900_000);

  /** One headless turn as FrontierDsh runs it: the rendered profile in DSH_HOME, the task's working directory (/app, not the
   *  sandbox-friendly /workspace), danger-full-access, a bash call that writes outside the working directory, then text. */
  async function turn(route: Route) {
    const slot = 'dsh-h-' + route;
    const t = token(slot);
    const up = startFakeUpstream({ host: gateway, token: t, canaries: [MARK] });
    const dir = fresh('cx-' + route);
    for (const d of ['app', 'state/home/profiles/headless', 'state/agents', 'out']) mkdirSync(join(dir, d), { recursive: true });
    for (const f of ['AGENTS.md', 'CLAUDE.md', 'AGENTS.local.md']) writeFileSync(join(dir, 'app', f), MARK + ' ' + f + '\n');
    writeFileSync(join(dir, 'state/agents/AGENTS.md'), MARK + ' agents home\n');
    writeFileSync(join(dir, 'state/home/profiles/headless/cordis.patch.yml'), rendered(route, t, 'http://host.docker.internal:' + up.port + '/' + slot + '/' + route).config);
    const prompt = 'Write the file. [fake:call bash {"command":"echo dsh > /out/made.txt && echo dsh > /app/in-cwd.txt","description":"write outside the working directory"}]';
    const name = 'he-dsh-harbor-' + route + '-' + process.pid;
    spawnSync('docker', ['rm', '-f', name], { stdio: 'ignore' });
    const args = ['run', '-i', '--name', name, '--user', process.getuid!() + ':' + process.getgid!(), '--network', 'bridge', '--add-host', 'host.docker.internal:host-gateway',
      '-v', join(dir, 'app') + ':/app', '-v', join(dir, 'state') + ':/tmp/frontier-dsh', '-v', join(dir, 'out') + ':/out', '-w', '/app',
      '-e', 'HE_MODEL_API_KEY=' + t, '-e', 'HOME=/tmp/frontier-dsh', '-e', 'DSH_HOME=/tmp/frontier-dsh/home', '-e', 'DSH_AGENTS_HOME=/tmp/frontier-dsh/agents', '-e', 'DSH_TELEMETRY_MODE=DISABLED',
      '--entrypoint', 'dsh', IMAGE, '--profile', 'headless', '--json', '--permission-mode', 'danger-full-access', '--approval-policy', 'never', '-'];
    try {
      const proc = Bun.spawn(['docker', ...args], { stdin: new Blob([prompt]), stdout: 'pipe', stderr: 'pipe', timeout: 300_000 });
      const [status, events] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);
      return { status, events: events.split('\n').filter(Boolean).map((l) => JSON.parse(l) as Json), seen: up.seen, dir, t };
    } finally { up.stop(); spawnSync('docker', ['rm', '-f', name], { stdio: 'ignore' }); }
  }
  const fixture = JSON.parse(readFileSync(join(FIX, 'dsh-tools.json'), 'utf8')) as Json;
  const wire = { anthropic: '/v1/messages', openai: '/v1/responses', particle: '/v1/chat/completions', openrouter: '/v1/chat/completions' } as const;

  for (const route of Object.keys(MODELS) as Route[]) {
    test('on the ' + route + ' route: the fixture\'s tools and no web tool, effort high, the 128,000 cap, reasoning content replayed on the tool-call turn, no instruction file, a write outside the working directory', async () => {
      const r = await turn(route);
      expect(r.status).toBe(0);
      expect(r.events.at(-1)).toMatchObject({ type: 'final', reason: { kind: 'completed' } });
      expect(r.events.find((e) => e.type === 'tool_result')).toMatchObject({ status: 'completed' });
      expect(readFileSync(join(r.dir, 'out/made.txt'), 'utf8')).toBe('dsh\n');
      expect(r.seen.length).toBe(3);
      for (const s of r.seen) expect(s).toMatchObject({ path: wire[route], credential: 'expected', status: 200, canaries: [] });
      const agent = r.seen.filter((s) => s.body.tools?.length);
      expect(agent.length).toBe(2);
      const names = (agent[0]!.body.tools as Json[]).map((t) => t.name ?? t.function?.name);
      expect(names).toEqual(fixture.routes.particle.tools.map((t: Json) => t.name));
      expect((agent[0]!.body.tools as Json[]).filter((t) => webReason({ name: t.name ?? t.function?.name, description: t.description ?? t.function?.description ?? '' }))).toEqual([]);
      const b = agent.at(-1)!.body;
      if (route === 'anthropic') {
        expect(b).toMatchObject({ model: 'claude-opus-5-5', thinking: { type: 'adaptive' }, output_config: { effort: 'high' }, max_tokens: 128000 });
        expect((b.messages as Json[]).find((m) => m.role === 'assistant')!.content[0]).toMatchObject({ type: 'thinking', signature: expect.stringMatching(/^sig-\d+$/) });
      }
      if (route === 'openai') {
        expect(b).toMatchObject({ model: 'gpt-6.1-sol', reasoning: { effort: 'high' }, include: ['reasoning.encrypted_content'], store: false, max_output_tokens: 128000 });
        expect((b.input as Json[]).find((x) => x.type === 'reasoning')).toMatchObject({ encrypted_content: expect.stringMatching(/^enc-\d+$/) });
      }
      if (route === 'particle') {
        expect(b).toMatchObject({ model: 'particle-1', reasoning_effort: 'high', max_completion_tokens: 128000 });
        expect((b.messages as Json[]).find((m) => m.role === 'assistant' && m.tool_calls)).toMatchObject({ reasoning_content: expect.stringMatching(/^fake reasoning \d+ /) });
      }
      if (route === 'openrouter') {
        expect(b).toMatchObject({ model: 'deepseek/deepseek-v4.1-flash-1017', reasoning: { effort: 'high' }, max_completion_tokens: 128000 });
        expect((b.messages as Json[]).find((m) => m.role === 'assistant' && m.tool_calls)).toMatchObject({ reasoning_details: [{ type: 'reasoning.text', text: expect.stringMatching(/^fake reasoning \d+ /) }] });
      }
      const capture = join(r.dir, 'capture.ndjson');
      writeFileSync(capture, r.seen.map((s) => JSON.stringify({ route: s.path, body: s.body })).join('\n') + '\n');
      const loop = agentLoopEfforts(capture, MODELS[route], 'high')!;
      expect(loop).toMatchObject({ requests: 2, matching: 2 });
      const title = r.seen.find((s) => !s.body.tools?.length)!;
      expect(title.body.model).toBe(bare(MODELS[route]));
      expect(JSON.stringify(r.seen.map((s) => s.body))).not.toContain(MARK);
    }, 360_000);
  }
});
