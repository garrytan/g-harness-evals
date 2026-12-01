/**
 * Claude Code on the OpenRouter Messages route, review-proven-bugs H4 (particle-1), keyless. Two layers:
 *   1. process level, always on: adapter.sh with the stand-in claude CLI (tests/fixtures/claude-code/bin/claude) accepts a
 *      HE_MODEL_BASE_URL ending in /openrouter, points ANTHROPIC_BASE_URL at it and names the cell model in every model
 *      setting, and still refuses every other route.
 *   2. container level, when docker is available: the image built from the checkout runs one turn through the real metering
 *      proxy in lease mode to a fake OpenRouter Messages endpoint in this process, which answers in the shape OpenRouter
 *      returned for particle-1 on 2026-11-29. No model is called and no key is read: the proxy's upstream key is a placeholder.
 */
import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { trialKey, trialToken } from '../../runner/trial/proxy.ts';
import { containerHostAddress } from '../../runner/trial/world.ts';
import { stream } from '../../scripts/gsta-135/fake-anthropic.ts';

const ROOT = resolve(import.meta.dir, '../..');
const DIR = join(ROOT, 'harnesses/claude-code');
const ADAPTER = join(DIR, 'adapter.sh');
const STUB_BIN = join(ROOT, 'tests/fixtures/claude-code/bin');
const NODE = Bun.which('node');
const PATH = [STUB_BIN, ...(NODE ? [dirname(NODE)] : []), '/usr/local/bin', '/usr/bin', '/bin'].join(':');
const MODEL = 'particle-ai/particle-1';
const MODEL_VARS = ['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_FABLE_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL', 'CLAUDE_CODE_WORKFLOW_SUBAGENT_MODEL', 'CLAUDE_CODE_AUTO_MODE_MODEL', 'CLAUDE_CODE_BG_CLASSIFIER_MODEL'];

function trial(instruction: string) {
  const dir = mkdtempSync(join(tmpdir(), 'he-cc-openrouter-'));
  const t = { dir, workspace: join(dir, 'workspace'), state: join(dir, 'state'), logs: join(dir, 'logs'), turns: join(dir, 'turns'), stubLog: join(dir, 'stub.ndjson') };
  for (const d of [t.workspace, t.state, t.logs, t.turns]) mkdirSync(d);
  writeFileSync(join(t.workspace, 'instruction.md'), instruction);
  return t;
}
type Trial = ReturnType<typeof trial>;
const orApiKey = trialKey('cc-or') + '.' + '0123456789abcdef'.repeat(2);
const runAdapter = (t: Trial, base: string) => spawnSync('bash', [ADAPTER, 'run'], { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: 90_000, env: {
  PATH, HE_WORKSPACE_DIR: t.workspace, HE_SESSION_STATE_DIR: t.state, HE_LOG_DIR: t.logs, HE_TURNS_DIR: t.turns, HE_MODEL_BASE_URL: base,
  HE_MODEL_API_KEY: orApiKey, HE_MODEL_NAME: MODEL, HE_TIME_BUDGET_S: '10', HE_TASK_SLICE: 'smoke', HE_TRIAL_ID: 'cc-or', STUB_LOG: t.stubLog,
} });
const stubCalls = (t: Trial) => existsSync(t.stubLog) ? readFileSync(t.stubLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
const adapterLog = (t: Trial) => existsSync(join(t.logs, 'adapter.log')) ? readFileSync(join(t.logs, 'adapter.log'), 'utf8') : '';

describe.skipIf(!NODE)('claude-code adapter on the openrouter route, process level', () => {
  test('a base URL ending in /openrouter runs the turn with ANTHROPIC_BASE_URL there and every model setting on particle-1', () => {
    for (const base of ['http://127.0.0.1:1/cc-or/openrouter', 'http://127.0.0.1:1/cc-or/openrouter/']) {
      const t = trial('Say hello.');
      const r = runAdapter(t, base);
      expect(r.status, r.stderr).toBe(0);
      const [call] = stubCalls(t);
      expect(call.args.slice(4, 6)).toEqual(['--model', MODEL]);
      expect(call.env.ANTHROPIC_BASE_URL).toBe(base);
      expect(call.api_key_is_trial_token).toBe(true);
      for (const v of MODEL_VARS) expect(call.models[v]).toBe(MODEL);
      expect(adapterLog(t)).toContain(' model=openrouter/' + MODEL + ' ');
    }
  });

  test('every other route is still 2 before any turn', () => {
    for (const base of ['http://127.0.0.1:1/cc-or/particle', 'http://127.0.0.1:1/cc-or/openrouter/v1', 'http://127.0.0.1:1/cc-or/openai', 'http://127.0.0.1:1/openrouter-x']) {
      const t = trial('hello');
      expect(runAdapter(t, base).status, base).toBe(2);
      expect(stubCalls(t)).toEqual([]);
      expect(adapterLog(t)).toContain('HE_MODEL_BASE_URL ' + base + ' does not end in /anthropic: claude-code runs only on an anthropic cell (the proxy route <proxy>/<slot>/anthropic) or the openrouter particle-1 cell (<proxy>/<slot>/openrouter)');
    }
  });
});

const DOCKER_ENV: Record<string, string> = { PATH: '/usr/local/bin:/usr/bin:/bin', ...(process.env.HOME ? { HOME: process.env.HOME } : {}), ...(process.env.DOCKER_HOST ? { DOCKER_HOST: process.env.DOCKER_HOST } : {}) };
const docker = (args: string[], timeout = 120_000) => spawnSync('docker', args, { encoding: 'utf8', env: DOCKER_ENV, timeout });
const haveDocker = docker(['version', '--format', '{{.Server.Version}}'], 15_000).status === 0;
const IMAGE = 'harness-eval/claude-code:dev';
const UPSTREAM_KEY = 'placeholder-upstream-openrouter-key';

describe.skipIf(!haveDocker)('claude-code image on the openrouter route, container level', () => {
  test('one turn through the real proxy: every request on /v1/messages, pinned to Particle AI, metered at the particle-1 row', async () => {
    expect(docker(['build', '-q', '-t', IMAGE, DIR], 900_000).status).toBe(0);
    const gw = containerHostAddress();
    const dir = mkdtempSync(join(tmpdir(), 'he-cc-openrouter-docker-'));
    const seen: Array<{ path: string; authorization: string | null; apiKey: string | null; beta: string | null; body: Record<string, any> }> = [];
    const fake = Bun.serve({ port: 0, hostname: '127.0.0.1', async fetch(req) {
      const body = await req.json() as Record<string, any>;
      seen.push({ path: new URL(req.url).pathname, authorization: req.headers.get('authorization'), apiKey: req.headers.get('x-api-key'), beta: req.headers.get('anthropic-beta'), body });
      const usage = { input_tokens: 100, output_tokens: 5, cache_read_input_tokens: 0 };
      const content = [{ type: 'text', text: 'fake particle reply ' + seen.length }];
      const msg = { id: 'msg_or_' + seen.length, type: 'message', role: 'assistant', model: body.model, content, stop_reason: 'end_turn', stop_sequence: null, provider: 'Particle AI' };
      if (!body.stream) return Response.json({ ...msg, usage });
      return new Response(stream(msg, content, 'end_turn', usage), { headers: { 'content-type': 'text/event-stream' } });
    } });
    const t = { workspace: join(dir, 'workspace'), state: join(dir, 'state'), logs: join(dir, 'logs'), turns: join(dir, 'turns') };
    for (const d of Object.values(t)) mkdirSync(d);
    writeFileSync(join(t.workspace, 'instruction.md'), 'Say hello in one line.');
    const trialId = 'cc-or-docker-' + process.pid;
    const usageLog = join(dir, 'usage.ndjson'), control = 'control-' + process.pid;
    const proc = Bun.spawn([process.execPath, 'runner/proxy/metering-proxy.ts', '--listen', gw + ':0', '--port-file', join(dir, 'port'), '--budget-ledger', join(dir, 'ledger.sqlite'),
      '--lease-usd', '5', '--run-id', 'cc-or-container', '--new-run', '--max-output-tokens', '128000', '--allow-models', 'openrouter:' + MODEL,
      '--upstream', 'openrouter=http://127.0.0.1:' + fake.port, '--usage-log', usageLog, '--control-token', control],
      { cwd: ROOT, env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: process.env.HOME ?? '/tmp', OPENROUTER_API_KEY: UPSTREAM_KEY }, stdout: 'pipe', stderr: 'pipe' });
    const name = 'he-cc-openrouter-' + process.pid;
    try {
      for (let i = 0; i < 200 && !existsSync(join(dir, 'port')); i++) await Bun.sleep(50);
      const port = readFileSync(join(dir, 'port'), 'utf8').trim();
      const token = trialToken(trialId);
      const bound = await fetch('http://' + gw + ':' + port + '/__proxy/bind', { method: 'POST', headers: { 'content-type': 'application/json', 'x-proxy-control': control },
        body: JSON.stringify({ slot: trialId, key: trialKey(trialId), token, models: ['openrouter:' + MODEL] }) });
      expect(bound.status).toBe(200);
      const env: Record<string, string> = {
        HE_MODEL_BASE_URL: 'http://host.docker.internal:' + port + '/' + trialId + '/openrouter', HE_MODEL_API_KEY: token, HE_MODEL_NAME: MODEL,
        HE_TIME_BUDGET_S: '90', HE_LOG_DIR: '/he-logs', HE_SESSION_STATE_DIR: '/harness-state', HE_TURNS_DIR: '/he-turns', HE_TASK_SLICE: 'smoke', HE_TRIAL_ID: trialId,
      };
      const run = Bun.spawn(['docker', 'run', '--rm', '-i', '--name', name, '--user', process.getuid!() + ':' + process.getgid!(), '--add-host', 'host.docker.internal:host-gateway',
        '-v', t.workspace + ':/workspace', '-v', t.state + ':/harness-state', '-v', t.logs + ':/he-logs', '-v', t.turns + ':/he-turns',
        ...Object.entries(env).flatMap(([k, v]) => ['-e', k + '=' + v]), IMAGE, 'run'], { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', env: DOCKER_ENV });
      const [status, stderr] = await Promise.all([run.exited, new Response(run.stderr).text(), new Response(run.stdout).text()]);
      expect(status, stderr.slice(-2000)).toBe(0);
      expect(readFileSync(join(t.logs, 'adapter.log'), 'utf8')).toContain(' model=openrouter/' + MODEL + ' ');
      expect(readFileSync(join(t.logs, 'stdout.log'), 'utf8')).toContain('fake particle reply');
      writeFileSync(join(dir, 'seen.json'), JSON.stringify(seen, null, 2));
      expect(seen.length).toBeGreaterThan(0);
      for (const s of seen) {
        expect(s.path).toBe('/v1/messages');
        expect(s.authorization).toBe('Bearer ' + UPSTREAM_KEY);
        expect(s.apiKey).toBeNull();
        expect(s.body.model).toBe(MODEL);
        expect(s.body.provider).toEqual({ only: ['particle-ai'], allow_fallbacks: false, max_price: { prompt: 0.07, completion: 0.5 } });
      }
      await fetch('http://' + gw + ':' + port + '/__proxy/finalize', { method: 'POST', headers: { 'content-type': 'application/json', 'x-proxy-control': control }, body: JSON.stringify({ key: trialKey(trialId) }) });
      const usage = readFileSync(usageLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, any>);
      expect(usage.filter((u) => u.outcome !== 'forwarded')).toEqual([]);
      expect(usage).toHaveLength(seen.length);
      for (const u of usage) {
        expect(u).toMatchObject({ key: trialKey(trialId), provider: 'openrouter', route: '/v1/messages', model: MODEL, served_provider: 'Particle AI', charged_reservation: false });
        expect(u.served_elsewhere).toBeUndefined();
        expect(u.actual_usd).toBeCloseTo((100 * 0.07 + 5 * 0.5) / 1e6, 12);
      }
      expect(readFileSync(usageLog, 'utf8')).not.toContain(UPSTREAM_KEY);
    } finally {
      docker(['rm', '-f', name]);
      fake.stop(true);
      proc.kill('SIGTERM'); await proc.exited;
    }
  }, 900_000);
});
