// QM on the frontier Harbor path, keyless: the pin.json row and plan.ts cells (Opus 5.5 on Anthropic, GPT-6.1 Sol on OpenAI,
// Gemini 4 Carbon through a QM custom provider on the proxy's OpenRouter route), what qm_harbor.py and frontier_settings.py
// render (core's environment, the admin calls, the settings record), and the agents.py class against a stub of Harbor
// 0.24.0. The end-to-end check (real QM core, Postgres and daemon against a fake upstream) is qm-install-check.sh, whose
// result is install-check-qm.json. Every "key" here is a placeholder.
import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { loadPin } from '../scripts/frontier-harbor/materialize.ts';
import { loadPlan, shardRows } from '../scripts/frontier-harbor/plan.ts';

const ROOT = resolve(import.meta.dir, '..');
const HERE = join(ROOT, 'scripts/frontier-harbor');
const FIX = join(ROOT, 'tests/fixtures/frontier-harbor');
const PYENV = { PATH: process.env.PATH ?? '/usr/bin:/bin', PYTHONDONTWRITEBYTECODE: '1' };
const pin = loadPin();
const tmp = mkdtempSync(join(tmpdir(), 'frontier-qm-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;
const fresh = (name: string) => { const d = join(tmp, name + '-' + ++n); mkdirSync(d, { recursive: true }); return d; };
type Json = Record<string, any>;

const MODELS = { anthropic: 'anthropic:claude-opus-5-5', openai: 'openai:gpt-6.1-sol', openrouter: 'openrouter:google/gemini-4-carbon', particle: 'particle:particle-1' } as const;
const SOL_62 = 'openai:gpt-6.2-sol';
const ASTRA_63 = 'openai:gpt-6.3-astra';
type Route = keyof typeof MODELS;
const url = (route: string) => 'http://172.17.0.1:8790/trial-1/' + route;
const token = () => 'trial-token:trial-1.' + randomBytes(16).toString('hex');

/** Runs a Python snippet with qm_harbor and frontier_settings importable; argv[1:] are the extra arguments, the result is its JSON stdout. */
function py(lines: string[], ...args: string[]): Json {
  const r = spawnSync('python3', ['-c', ['import json, sys', 'sys.path.insert(0, "' + HERE + '")', 'import frontier_settings as fs', 'import qm_harbor as qm', ...lines].join('\n'), ...args], { env: PYENV, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr);
  return JSON.parse(r.stdout);
}
const qmPrereg = (cells: Array<[string, string]>) => {
  const p = JSON.parse(readFileSync(join(FIX, 'prereg.json'), 'utf8')) as Json;
  p.cap_usd = 300; p.reserve_usd = 10;
  p.cells = cells.map(([id, model], i) => ({ id, model, harness: 'qm', attempts: 1, tasks: { from: 4, to: 5 }, stage: 'core', priority: i + 1 }));
  p.shards = [{ name: 's-qm', cells: cells.map(([id]) => id), lease_usd: 200 }];
  const f = join(fresh('prereg'), 'prereg.json');
  writeFileSync(f, JSON.stringify(p));
  return f;
};

describe('the qm pin and plan', () => {
  test('pin.json pins QM at harnesses/qm/pin.json\'s commit, with its six models and Postgres by digest', () => {
    const h = pin.harnesses.qm as Json;
    const qmPin = JSON.parse(readFileSync(join(ROOT, 'harnesses/qm/pin.json'), 'utf8'));
    expect(h).toMatchObject({ kind: 'service', commit: qmPin.commit, node_major: 24, licence: expect.stringMatching(/^MIT/) });
    expect(h.models).toEqual([MODELS.anthropic, MODELS.openai, SOL_62, ASTRA_63, MODELS.openrouter, MODELS.particle]);
    expect(h.postgres_image).toMatch(/^pgvector\/pgvector:[^@]+@sha256:[0-9a-f]{64}$/);
    expect(h.daemon_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(pin.models[MODELS.openrouter]!.harnesses).toContain('qm');
  });
  test('plan.ts accepts a cell per QM model, one shard, one task each (task ranges are half-open)', () => {
    const cells: Array<[string, string]> = Object.entries(MODELS).map(([r, m]) => ['qm-' + r, m]);
    const plan = loadPlan(qmPrereg(cells), pin);
    expect(shardRows(plan, pin).map((r) => [r.name, r.trials])).toEqual([['s-qm', 4]]);
  });
  test('a QM cell on a model QM is not pinned for is refused with HE-FRONTIER-012', () => {
    expect(() => loadPlan(qmPrereg([['x', 'openai:gpt-6-astra']]), pin)).toThrow(/^HE-FRONTIER-012 /);
  });
});

describe('qm_harbor rendering', () => {
  test.each(Object.keys(MODELS) as Route[])('core_env on %s: the token reaches core through one provider variable only, and core.env\'s budget keys are dropped', (route) => {
    const t = token();
    const env = py(['print(json.dumps(qm.core_env(sys.argv[1], sys.argv[2], sys.argv[3], "s" * 32, "c" * 32, "pg")))'], MODELS[route], url(route), t) as Record<string, string>;
    const holding = Object.entries(env).filter(([, v]) => v.includes(t)).map(([k]) => k);
    expect(holding).toEqual([{ anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY', openrouter: 'HE_QM_PROXY_TOKEN', particle: 'HE_QM_PROXY_TOKEN' }[route]]);
    for (const k of ['BUDGET_USD_PER_WINDOW', 'ORG_BUDGET_USD_PER_WINDOW', 'BUDGET_WINDOW_MS']) expect(env[k]).toBeUndefined();
    expect(env.PI_MODEL).toBe({ openrouter: 'custom/he-openrouter/google/gemini-4-carbon', particle: 'custom/he-particle/particle-1' }[route as string] ?? MODELS[route].split(':')[1]);
    if (route === 'anthropic') expect(env.ANTHROPIC_BASE_URL).toBe(url(route));
    if (route === 'openai') expect(env.OPENAI_BASE_URL).toBe(url(route) + '/v1');
    if (route === 'openrouter' || route === 'particle') expect(env.PRIVATE_NETWORK_ALLOWED_ORIGINS).toBe('http://172.17.0.1:8790');
    else expect(env.PRIVATE_NETWORK_ALLOWED_ORIGINS).toBeUndefined();
  });
  test('core_env refuses a URL on another route and a short signing secret', () => {
    expect(() => py(['qm.core_env(sys.argv[1], sys.argv[2], "t", "s" * 32, "c", "p")'], MODELS.anthropic, url('openai'))).toThrow(/runs on the proxy's anthropic route/);
    expect(() => py(['qm.core_env(sys.argv[1], sys.argv[2], "t", "short", "c", "p")'], MODELS.anthropic, url('anthropic'))).toThrow(/at least 32 characters/);
  });
  test('admin calls: the custom provider (OpenRouter only, key as the placeholder), then the runtime at effort high, then an empty command policy', () => {
    const calls = py(['print(json.dumps({r: qm.admin_calls(m, u) for r, m, u in json.loads(sys.argv[1])}))'], JSON.stringify(Object.entries(MODELS).map(([r, m]) => [r, m, url(r)])));
    expect(calls.anthropic.map((c: Json) => c.name)).toEqual(['runtime', 'command_policy']);
    expect(calls.openai.map((c: Json) => c.name)).toEqual(['runtime', 'command_policy']);
    expect(calls.openrouter.map((c: Json) => c.name)).toEqual(['custom_provider', 'runtime', 'command_policy']);
    const custom = calls.openrouter[0].body;
    expect(custom).toMatchObject({ protocol: 'openai', baseUrl: url('openrouter') + '/v1', apiKey: '@HE_QM_PROXY_TOKEN@', validate: false });
    expect(custom.models[0]).toMatchObject({ id: 'google/gemini-4-carbon', reasoning: true });
    expect(calls.particle.map((c: Json) => c.name)).toEqual(['custom_provider', 'runtime', 'command_policy']);
    expect(calls.particle[0]).toMatchObject({ path: '/v1/admin/custom-providers/he-particle', body: { name: 'Particle through the metering proxy', protocol: 'openai', baseUrl: url('particle') + '/v1', models: [{ id: 'particle-1' }] } });
    for (const r of Object.keys(MODELS)) {
      expect(calls[r].at(-2).body).toMatchObject({ effortLevel: 'high', fastMode: false });
      expect(calls[r].at(-1).body).toEqual({ mode: 'denylist', rules: [] });
    }
  });
  test('a model QM is not pinned for is refused with HE-QM-001', () => {
    expect(() => py(['qm.route(sys.argv[1])'], 'openai:gpt-6-astra')).toThrow(/HE-QM-001 /);
  });
  test('GPT-6.2 Sol is a QM model (pin.json row and harnesses.qm.models): it takes the OpenAI route with Luna as housekeeping', () => {
    expect(py(['print(json.dumps(qm.route(sys.argv[1])))'], SOL_62)).toEqual({ provider: 'openai', pi_model: 'gpt-6.2-sol', housekeeping: ['openai:gpt-5.6-luna'], custom: null });
  });
  test('registry_models reads the ids in QM\'s model registry, at 90e4ced7 (no 6.2 Sol) and at 77024e79', () => {
    const pinSrc = 'export const MODELS = [\n  {\n    id: "gpt-5.6-luna",\n    auxiliary: true,\n  },\n  {\n    id: "gpt-6.1-sol",\n    request: { model: "gpt-6.1-sol" },\n  },\n];\n';
    const mainSrc = pinSrc.replace('  {\n    id: "gpt-6.1-sol"', '  {\n    id: "gpt-6.2-sol",\n  },\n  {\n    id: "gpt-6.1-sol"');
    expect(py(['print(json.dumps([qm.registry_models(a) for a in sys.argv[1:]]))'], pinSrc, mainSrc))
      .toEqual([['gpt-5.6-luna', 'gpt-6.1-sol'], ['gpt-5.6-luna', 'gpt-6.2-sol', 'gpt-6.1-sol']]);
  });
  test('title_models reads the model ids QM\'s session-title code names, at the pin and on newer main', () => {
    const pinSrc = 'export const TITLE_GENERATION_PROMPT = "x";\nexport const DESCRIPTIVE_TITLE_MODEL_ID = "claude-sonnet-5-5";\n';
    const mainSrc = 'export const TITLE_MODEL_ID = "claude-sonnet-5-5";\n';
    expect(py(['print(json.dumps([qm.title_models(a) for a in sys.argv[1:]] + [qm.title_model_provider(m) for m in ("claude-sonnet-5-5", "gpt-5.6-luna", "google/gemini-4-carbon")]))'], pinSrc, mainSrc, ''))
      .toEqual([['claude-sonnet-5-5'], ['claude-sonnet-5-5'], [], 'anthropic', 'openai', null]);
  });
  test('redact removes every secret from a log line', () => {
    const t = token();
    const out = py(['print(json.dumps(qm.redact("a " + sys.argv[1] + " b " + sys.argv[1], [sys.argv[1]])))'], t) as unknown as string;
    expect(out).not.toContain(t);
  });
});

describe('frontier_settings for qm', () => {
  test.each(Object.keys(MODELS) as Route[])('render on %s: the task container gets no environment, the admin calls are the config, housekeeping is QM\'s shipped default', (route) => {
    const r = py(['print(json.dumps(fs.render("qm", sys.argv[1], sys.argv[2], sys.argv[3])))'], MODELS[route], url(route), token());
    expect(r.env).toEqual({});
    expect(r.harbor_kwargs).toEqual({});
    expect(r.config.admin_calls.map((c: Json) => c.name)).toContain('runtime');
    expect(r.settings.housekeeping_model.models).toEqual({ anthropic: ['anthropic:claude-haiku-5-5', 'anthropic:claude-sonnet-5-5'], openai: ['openai:gpt-5.6-luna'], openrouter: [MODELS.openrouter], particle: [MODELS.particle] }[route]);
    expect(py(['print(json.dumps(fs.slot_models("qm", sys.argv[1])))'], MODELS[route])).toEqual([MODELS[route], ...{ anthropic: ['anthropic:claude-haiku-5-5', 'anthropic:claude-sonnet-5-5'], openai: ['openai:gpt-5.6-luna'], openrouter: [], particle: [] }[route]]);
    expect(r.settings.effort.requested).toBe('high');
    expect('reasoning_replay' in r.settings).toBe(route === 'openrouter');
  });
});

/** A stub of the Harbor 0.24.0 modules agents.py imports; returns the directory to put on PYTHONPATH. */
function stubHarbor(): string {
  const dir = fresh('stub');
  const files: Record<string, string[]> = {
    'yaml.py': ['import json', 'def safe_dump(data, sort_keys=False):', '    return json.dumps(data) + "\\n"'],
    'harbor/__init__.py': [], 'harbor/agents/__init__.py': [], 'harbor/models/__init__.py': [], 'harbor/models/agent/__init__.py': [], 'harbor/environments/__init__.py': [],
    'harbor/environments/base.py': ['class BaseEnvironment:', '    pass'],
    'harbor/models/agent/context.py': ['class AgentContext:', '    n_input_tokens = n_cache_tokens = n_output_tokens = None'],
    'harbor/agents/options.py': ['class InstalledAgentOptions:', '    pass'],
    'harbor/agents/installed/node_install.py': ['def nvm_node_install_snippet(node_major=22):', '    return ""'],
    'harbor/agents/installed/__init__.py': ['class StubAgent:', '    _SUPPORTED_PROVIDERS = frozenset({"anthropic", "openai"})'],
    'harbor/agents/installed/base.py': ['from harbor.agents.installed import StubAgent as BaseInstalledAgent'],
  };
  for (const [m, cls] of [['claude_code', 'ClaudeCode'], ['codex', 'Codex'], ['hermes', 'Hermes'], ['mini_swe_agent', 'MiniSweAgent'], ['openclaw', 'OpenClaw'], ['pi', 'Pi'], ['gemini_cli', 'GeminiCli'], ['grok_build', 'GrokBuild'], ['muse_code', 'MuseCode']]) files['harbor/agents/installed/' + m + '.py'] = ['from harbor.agents.installed import StubAgent', 'class ' + cls + '(StubAgent):', '    pass'];
  for (const [f, lines] of Object.entries(files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), lines.join('\n') + '\n'); }
  return dir;
}

describe('agents.py FrontierQm (against a stub of Harbor 0.24.0)', () => {
  test('imports, is registered, names itself frontier-qm, and a subclass can run another QM commit (QM_COMMIT), recorded in harness_settings.json', () => {
    const dir = stubHarbor();
    const r = spawnSync('python3', ['-c', 'import json, agents; print(json.dumps([agents.FrontierQm.name(), agents.FrontierQm.HARNESS, any(v is agents.FrontierQm for v in agents.CLASSES.values())]))'], { env: { ...PYENV, PYTHONPATH: dir + ':' + HERE }, encoding: 'utf8' });
    expect(r.stderr).toBe('');
    expect(JSON.parse(r.stdout)).toEqual(['frontier-qm', 'qm', true]);
    const logs = fresh('logs');
    const py = ['import json, sys', 'import agents, qm_harbor as qm',
      'class Newer(agents.FrontierQm):', '    QM_COMMIT = "a" * 40', '    QM_DAEMON_SHA256 = "b" * 64',
      'out = {}',
      'for cls in (agents.FrontierQm, Newer):',
      '    a = cls.__new__(cls)',
      '    a.logs_dir, a._frontier_model, a._frontier_gstack_release, a._frontier_version = sys.argv[1] + "/" + cls.__name__, sys.argv[2], None, None',
      '    a._frontier_cell, a._frontier_attempt, a._frontier_checks, a._frontier_gstack, a._frontier_delivery = "c", 1, {}, None, None',
      '    a._write_settings()',
      '    s = json.load(open(a.logs_dir + "/harness_settings.json"))',
      '    out[cls.__name__] = {"commit": s["qm"]["commit"], "image": s["qm"]["image"], "differs": [d for d in s["differences_from_pin"] if d.startswith("QM at ")], "images": qm.images(cls.QM_COMMIT)}',
      'print(json.dumps(out))'].join('\n');
    const w = spawnSync('python3', ['-c', py, logs, MODELS.anthropic], { env: { ...PYENV, PYTHONPATH: dir + ':' + HERE }, encoding: 'utf8' });
    expect(w.stderr).toBe('');
    const o = JSON.parse(w.stdout);
    const pinned = JSON.parse(readFileSync(join(ROOT, 'harnesses/qm/pin.json'), 'utf8')).commit as string;
    expect(o.FrontierQm).toEqual({ commit: pinned, image: 'harness-eval/qm:' + pinned.slice(0, 12), differs: [], images: ['harness-eval/qm:' + pinned.slice(0, 12), 'harness-eval/qm-src:' + pinned.slice(0, 12)] });
    expect(o.Newer).toEqual({ commit: 'a'.repeat(40), image: 'harness-eval/qm:aaaaaaaaaaaa', differs: ['QM at ' + 'a'.repeat(40) + ', set by Newer.QM_COMMIT, not pin.json\'s ' + pinned], images: ['harness-eval/qm:aaaaaaaaaaaa', 'harness-eval/qm-src:aaaaaaaaaaaa'] });
  });
  test('teardown stops core and the daemon before collecting logs, then removes core and Postgres, with every secret redacted; an unfinished turn raises HE-QM-003', () => {
    const dir = stubHarbor();
    const py = ['import asyncio, json, sys, tempfile', 'from pathlib import Path', 'import agents',
      'tok, pg, secret = "trial-token:trial-1." + "0" * 32, "p" * 32, "s" * 64',
      'async def run(case):',
      '    a = agents.FrontierQm.__new__(agents.FrontierQm)',
      '    a.logs_dir = sys.argv[1] + "/" + case + "/trial-1/agent"',
      '    a._qm_secrets, a._qm_core, a._qm_names, a._qm_dir = [tok, pg, secret], "he-qm-t-core", ["he-qm-t-core", "he-qm-t-pg"], Path(tempfile.mkdtemp())',
      '    a.render_instruction = a._frontier_instruction = lambda t: t',
      '    calls = []',
      '    async def docker(*args, stdin=None, timeout=300, env=None):',
      '        calls.append(" ".join(args[:2]))',
      '        if args[0] == "logs":',
      '            return 0, "core " + pg + " " + secret + " " + tok, ""',
      '        if args[0] == "cp":',
      '            Path(args[2]).write_text("run " + tok + "\\n")',
      '        return 0, "", ""',
      '    async def call(*args, body=None, timeout=300):',
      '        calls.append("turn")',
      '        if case == "cancelled":',
      '            raise asyncio.CancelledError()',
      '        return {"http": 200, "body": {"status": "pending_approval", "reason": "needs " + tok}}',
      '    class Env:',
      '        async def exec(self, command, user=None, timeout_sec=None):',
      '            calls.append("daemon kill")',
      '    a._docker, a._qm_call = docker, call',
      '    try:',
      '        await a.run("do the task", Env(), None)',
      '        err = None',
      '    except BaseException as e:',
      '        err = type(e).__name__ + ": " + str(e)',
      '    logs = Path(a.logs_dir)',
      '    text = "".join(f.read_text() for f in logs.iterdir())',
      '    return {"error": err, "calls": calls, "files": sorted(f.name for f in logs.iterdir()), "leaked": [s for s in (tok, pg, secret) if s in text], "dir_left": a._qm_dir.exists()}',
      'print(json.dumps({c: asyncio.run(run(c)) for c in ("pending", "cancelled")}))'].join('\n');
    const w = spawnSync('python3', ['-c', py, fresh('teardown')], { env: { ...PYENV, PYTHONPATH: dir + ':' + HERE }, encoding: 'utf8' });
    expect(w.stderr).toBe('');
    const o = JSON.parse(w.stdout);
    const order = ['turn', 'kill he-qm-t-core', 'daemon kill', 'logs he-qm-t-core', 'cp he-qm-t-core:/data/shim/calls.log', 'inspect --format', 'inspect --format', 'rm -f', 'rm -f'];
    for (const c of ['pending', 'cancelled']) {
      expect(o[c].calls).toEqual(order);
      expect(o[c].files).toEqual(['qm-core.log', 'qm-docker-shim-calls.log', 'qm-turn.json']);
      expect(o[c].leaked).toEqual([]);
      expect(o[c].dir_left).toBe(false);
    }
    expect(o.pending.error).toMatch(/^RuntimeError: HE-QM-003 the QM turn did not finish: http 200, status pending_approval, needs <redacted>$/);
    expect(o.cancelled.error).toBe('CancelledError: ');
  });
  test('a setup step that fails after QM started (a gstack install, a delivery) still stops QM and removes its containers', () => {
    const dir = stubHarbor();
    const py = ['import asyncio, json, sys, tempfile', 'from pathlib import Path', 'import agents',
      'async def boom(self, environment):',
      '    raise RuntimeError("HE-FRONTIER-002 a later setup step failed")',
      'agents._Frontier.setup = boom',
      'def make(case):',
      '    a = agents.FrontierQm.__new__(agents.FrontierQm)',
      '    a.logs_dir = sys.argv[1] + "/" + case + "/jobs/job-1/trial-1/agent"',
      '    a._qm_secrets, a._qm_core, a._qm_names, a._qm_dir = [], "he-qm-t-core", ["he-qm-t-core", "he-qm-t-pg"], Path(tempfile.mkdtemp())',
      '    calls = []',
      '    async def docker(*args, stdin=None, timeout=300, env=None):',
      '        calls.append(" ".join(args[:2]))',
      '        if args[0] == "cp":',
      '            Path(args[2]).write_text("run\\n")',
      '        return 0, "", ""',
      '    async def call(*args, body=None, timeout=300):',
      '        calls.append("turn")',
      '        return {"http": 200, "body": {"status": "ok"}}',
      '    class Env:',
      '        async def exec(self, command, user=None, timeout_sec=None):',
      '            calls.append("daemon kill")',
      '    a._docker, a._qm_call = docker, call',
      '    return a, calls, Env()',
      'async def setup():',
      '    a, calls, env = make("setup")',
      '    try:',
      '        await a.setup(env)',
      '        err = None',
      '    except BaseException as e:',
      '        err = str(e)',
      '    return {"error": err, "calls": calls, "names": a._qm_names, "core": a._qm_core, "dir_left": a._qm_dir.exists()}',
      'async def render():',
      '    a, calls, env = make("render")',
      '    def bad(text):',
      '        raise ValueError("the instruction did not render")',
      '    a._frontier_instruction, a.render_instruction = (lambda t: t), bad',
      '    try:',
      '        await a.run("do the task", env, None)',
      '        err = None',
      '    except BaseException as e:',
      '        err = type(e).__name__ + ": " + str(e)',
      '    return {"error": err, "calls": calls, "files": sorted(f.name for f in Path(a.logs_dir).iterdir())}',
      'print(json.dumps({"setup": asyncio.run(setup()), "render": asyncio.run(render())}))'].join('\n');
    const w = spawnSync('python3', ['-c', py, fresh('setup-fail')], { env: { ...PYENV, PYTHONPATH: dir + ':' + HERE }, encoding: 'utf8' });
    expect(w.stderr).toBe('');
    const o = JSON.parse(w.stdout);
    const stop = ['kill he-qm-t-core', 'daemon kill', 'logs he-qm-t-core', 'cp he-qm-t-core:/data/shim/calls.log', 'inspect --format', 'inspect --format', 'rm -f', 'rm -f'];
    expect(o.setup).toEqual({ error: 'HE-FRONTIER-002 a later setup step failed', calls: stop, names: [], core: '', dir_left: false });
    expect(o.render.error).toBe('ValueError: the instruction did not render');
    expect(o.render.calls).toEqual(stop);
    expect(o.render.files).toContain('qm-turn.json');
  });
  test('the passwordless Postgres probe passes only on an authentication refusal, and every QM container carries its Harbor run\'s jobs directory, which vm-run.sh\'s cleanup filters on', () => {
    const dir = stubHarbor();
    const py = ['import asyncio, json, sys', 'import agents, qm_harbor as qm',
      'class Res:',
      '    def __init__(self, stdout):',
      '        self.stdout, self.stderr, self.return_code = stdout, "", 0',
      'class Env:',
      '    session_id = "sess-1"',
      '    async def exec(self, command, user=None, timeout_sec=None):',
      '        if "CapBnd" in command:',
      '            return Res("CapBnd:\\t00000000a80405fb\\n")',
      '        return Res("{\\"ok\\":true}")',
      'async def probe(case, code, err):',
      '    a = agents.FrontierQm.__new__(agents.FrontierQm)',
      '    a.logs_dir = sys.argv[1] + "/" + case + "/jobs/job-1/trial-1/agent"',
      '    a._frontier_checks, a._qm_secrets, a._qm_names, a._qm_core, a._qm_dir = {}, [], [], "", None',
      '    a._frontier_model, a._qm_slot = sys.argv[2], {"base_url": "http://172.17.0.1:8790/trial-1/anthropic", "token": "trial-token:trial-1." + "0" * 32}',
      '    labels = []',
      '    async def root(environment, command=None, **kw):',
      '        return None',
      '    async def main_c(environment):',
      '        return "main-cid"',
      '    async def target(environment):',
      '        return "tgt"',
      '    async def docker(*args, stdin=None, timeout=300, env=None):',
      '        if args[0] == "inspect":',
      '            return 0, json.dumps([["NET_RAW"], False, None]), ""',
      '        if args[0] == "run":',
      '            labels.append([args[i + 1] for i, x in enumerate(args) if x == "--label"])',
      '            return (1, "", "core refused to start") if "--env-file" in args else (0, "", "")',
      '        if args[0] == "exec" and args[2] == "psql":',
      '            return code, "", err',
      '        return 0, "", ""',
      '    a.exec_as_root, a._qm_main, a._qm_target, a._docker = root, main_c, target, docker',
      '    try:',
      '        await a._qm_start(Env())',
      '        e = None',
      '    except BaseException as x:',
      '        e = str(x)',
      '    if a._qm_dir is not None:',
      '        import shutil; shutil.rmtree(a._qm_dir, ignore_errors=True)',
      '    return {"error": e, "labels": labels, "jobs": a._qm_jobs_dir}',
      'cases = {"auth": (2, "psql: error: connection to server at \\"127.0.0.1\\", port 5432 failed: fe_sendauth: no password supplied"),',
      '         "refused": (2, "psql: error: connection to server at \\"127.0.0.1\\", port 5432 failed: Connection refused"),',
      '         "timeout": (124, "docker exec timed out after 30s"), "accepted": (0, "")}',
      'print(json.dumps({c: asyncio.run(probe(c, *v)) for c, v in cases.items()}))'].join('\n');
    const logs = fresh('probe');
    const w = spawnSync('python3', ['-c', py, logs, MODELS.anthropic], { env: { ...PYENV, PYTHONPATH: dir + ':' + HERE }, encoding: 'utf8' });
    expect(w.stderr).toBe('');
    const o = JSON.parse(w.stdout);
    expect(o.auth.error).toMatch(/^HE-QM-002 QM core did not start/);
    for (const c of ['refused', 'timeout']) expect(o[c].error).toMatch(/^HE-QM-002 the passwordless Postgres probe failed for a reason other than an authentication refusal/);
    expect(o.accepted.error).toMatch(/^HE-QM-002 Postgres accepted a connection from 127\.0\.0\.1 with no password/);
    expect(o.auth.jobs).toBe(join(logs, 'auth/jobs'));
    expect(o.auth.labels).toEqual([0, 1].map(() => ['harness-eval.frontier-qm=trial-1', 'harness-eval.frontier-qm.jobs=' + join(logs, 'auth/jobs')]));
    const vmRun = readFileSync(join(HERE, 'vm-run.sh'), 'utf8');
    expect(vmRun).toContain('docker ps -aq --filter "label=harness-eval.frontier-qm.jobs=$run/jobs"');
    expect(vmRun).not.toContain('--filter label=harness-eval.frontier-qm ');
  });
});

describe('qm-call.mjs admin', () => {
  const admin = async (body: string, token = 'proxy-token-' + randomBytes(8).toString('hex')) => {
    const seen: string[] = [];
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req) {
      const text = await req.text();
      seen.push(text);
      return Response.json({ echoed: text });
    } });
    try {
      const proc = Bun.spawn(['node', join(HERE, 'qm-call.mjs'), 'admin', 'PUT', '/v1/admin/x'], { env: { PATH: PYENV.PATH, CORE_SIGNING_SECRET: 'placeholder-signing-secret', PORT: String(server.port), HE_QM_PROXY_TOKEN: token }, stdin: new TextEncoder().encode(body), stdout: 'pipe' });
      const printed = await new Response(proc.stdout).text();
      return { code: await proc.exited, sent: seen[0]!, printed, token };
    } finally {
      server.stop(true);
    }
  };
  test('puts the per-trial token only in the top-level apiKey, and prints the reply without it', async () => {
    const r = await admin(JSON.stringify({ name: 'p', apiKey: '@HE_QM_PROXY_TOKEN@' }));
    expect(r.code).toBe(0);
    expect(JSON.parse(r.sent)).toEqual({ name: 'p', apiKey: r.token });
    expect(r.printed).not.toContain(r.token);
  });
  test('sends the marker anywhere else as written, so a SOUL holding it never carries the token', async () => {
    const soul = JSON.stringify({ content: 'Rule: never print @HE_QM_PROXY_TOKEN@.' });
    const r = await admin(soul);
    expect(r.code).toBe(0);
    expect(r.sent).toBe(soul);
    expect(r.sent).not.toContain(r.token);
  });
});

describe('qm-call.mjs turn', () => {
  test('sends the task as a person\'s message (origin human with a messageTs), signed as QM\'s plugins sign', async () => {
    const seen: Array<{ path: string; body: string; ts: string | null; sig: string | null }> = [];
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req) {
      seen.push({ path: new URL(req.url).pathname, body: await req.text(), ts: req.headers.get('x-timestamp'), sig: req.headers.get('x-signature') });
      return Response.json({ status: 'ok' });
    } });
    try {
      const secret = 'placeholder-signing-secret-' + randomBytes(8).toString('hex');
      const proc = Bun.spawn(['node', join(HERE, 'qm-call.mjs'), 'turn', 'trial-1'], { env: { PATH: PYENV.PATH, CORE_SIGNING_SECRET: secret, PORT: String(server.port) }, stdin: new TextEncoder().encode('Create /app/hello.txt'), stdout: 'pipe' });
      expect(await proc.exited).toBe(0);
      expect(JSON.parse(await new Response(proc.stdout).text())).toEqual({ http: 200, body: { status: 'ok' } });
      expect(seen.map((r) => r.path)).toEqual(['/v1/turns']);
      const body = JSON.parse(seen[0]!.body);
      expect(body).toMatchObject({ surface: 'harness-eval', actor: { externalId: 'U1' }, conversation: { kind: 'dm', threadRef: 'trial-1' }, text: 'Create /app/hello.txt', origin: { kind: 'human' } });
      expect(body.origin.messageTs).toMatch(/^\d{10}\.\d{6}$/);
      const { createHmac } = await import('node:crypto');
      expect(seen[0]!.sig).toBe('v0=' + createHmac('sha256', secret).update('v0:' + seen[0]!.ts + ':POST\n/v1/turns\n' + seen[0]!.body).digest('hex'));
    } finally {
      server.stop(true);
    }
  });
  test('prints a reply over 384 KiB whole before it exits, so a long turn result reaches the agent untruncated', async () => {
    const big = 'x'.repeat(600 * 1024);
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => Response.json({ status: 'ok', text: big }) });
    try {
      const proc = Bun.spawn(['node', join(HERE, 'qm-call.mjs'), 'turn', 'trial-1'], { env: { PATH: PYENV.PATH, CORE_SIGNING_SECRET: 'placeholder-signing-secret', PORT: String(server.port) }, stdin: new TextEncoder().encode('go'), stdout: 'pipe' });
      await Bun.sleep(500); // gstack-timing-ok: hold stdout unread so qm-call.mjs must drain >384 KiB before exiting
      const text = await new Response(proc.stdout).text();
      expect(await proc.exited).toBe(0);
      expect(JSON.parse(text).body.text.length).toBe(big.length);
    } finally {
      server.stop(true);
    }
  });
});
