/**
 * The real Grok Build against the metering proxy's xai route, keyless: Grok Build 1.0.106 with the config.toml
 * Harbor 0.24.0's GrokBuild class writes (telemetry and codebase upload off, web search off) plus our overlay
 * (frontier_settings.py grok_config: the cell model and the session-title model on the proxy's xai route, on Responses,
 * with the window, output cap and effort menu), run the way Harbor runs it (--single, --always-approve, streaming JSON,
 * --reasoning-effort high), talks to the proxy, and the proxy talks to the fake xAI (scripts/frontier-harbor/fake-upstream.ts),
 * which answers two calls of Grok Build's shell tool, each after a reasoning item with encrypted content, and then text.
 * Grok Build is proprietary and never enters the repository: the test runs when HE_TEST_GROK_BIN names a binary whose sha256
 * is pin.json's and is skipped otherwise. Every key is a placeholder, and anything the CLI tries to reach off the loopback
 * (its model list on api.x.ai) goes to a dead proxy address.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BudgetRun, closeLedgers } from '../runner/ledger/budget-ledger.ts';
import { MeteringProxy, type UsageLine } from '../runner/proxy/metering-proxy.ts';
import { GROK_PROBE, GROK_SHELL, grokEncrypted, reply } from '../scripts/frontier-harbor/fake-upstream.ts';
import { loadPin } from '../scripts/frontier-harbor/materialize.ts';

type Json = Record<string, any>;
const BIN = process.env.HE_TEST_GROK_BIN ?? '';
const PIN = loadPin().harnesses['grok-build'] as unknown as { binary_sha256: string };
const runnable = !!BIN && existsSync(BIN) && createHash('sha256').update(readFileSync(BIN)).digest('hex') === PIN.binary_sha256;
const tmp = mkdtempSync(join(tmpdir(), 'grok-build-via-'));
const TOKEN = 'trial-token:t.' + '0'.repeat(32);
const seen: { path: string; body: Json; status: number }[] = [];
let n = 0;
const fake = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: async (req) => {
  const path = new URL(req.url).pathname;
  const body = req.method === 'POST' ? await req.json() as Json : {};
  const res = reply(path, body, ++n);
  seen.push({ path, body, status: res.status });
  return res;
} });
afterAll(() => { fake.stop(true); closeLedgers(); rmSync(tmp, { recursive: true, force: true }); });

/** TOML for config.toml's shape: top-level values, then tables, then arrays of tables (as Harbor's toml.dumps writes them). */
function toml(obj: Json, path: string[] = []): string {
  const key = (k: string) => (/^[A-Za-z0-9_-]+$/.test(k) ? k : JSON.stringify(k));
  const scalar = (v: unknown) => (typeof v === 'string' ? JSON.stringify(v) : String(v));
  const tables = Object.entries(obj).filter(([, v]) => v && typeof v === 'object' && !Array.isArray(v));
  const arrays = Object.entries(obj).filter(([, v]) => Array.isArray(v) && v.length && typeof v[0] === 'object');
  let out = Object.entries(obj).filter(([k]) => !tables.some(([t]) => t === k) && !arrays.some(([a]) => a === k)).map(([k, v]) => key(k) + ' = ' + scalar(v) + '\n').join('');
  for (const [k, items] of arrays) for (const item of items as Json[]) out += '[[' + [...path, k].map(key).join('.') + ']]\n' + toml(item, [...path, k]);
  for (const [k, v] of tables) {
    const inner = toml(v as Json, [...path, k]);
    const direct = Object.values(v as Json).some((x) => !(x && typeof x === 'object'));
    out += (direct ? '\n[' + [...path, k].map(key).join('.') + ']\n' : '') + inner;
  }
  return out;
}

function run(name: string, prompt: string) {
  const dir = join(tmp, name);
  mkdirSync(join(dir, 'home/.grok'), { recursive: true });
  mkdirSync(join(dir, 'work'), { recursive: true });
  // Grok Build 1.0.106 dispatches the grok-4.6 session_title call concurrently with turn 1, so both xAI
  // reasoning reservations ($3.81 + $3.01) can be in flight together; give the test lease $10.
  const lease = BudgetRun.openLease({ runId: 'grok-build-' + name, leaseUsd: 10, ledgerPath: join(dir, 'lease.sqlite') });
  const usageLog = join(dir, 'usage.ndjson');
  const proxy = new MeteringProxy({ upstream: { xai: 'http://127.0.0.1:' + fake.port + '/xai' },
    policy: { lease, env: { XAI_API_KEY: 'placeholder-xai' }, usageLog, maxOutputTokens: 128_000, refuseHostedTools: true } });
  proxy.start();
  const r = spawnSync('python3', [join(import.meta.dir, '../scripts/frontier-harbor/frontier_settings.py'), 'grok-build', 'xai:grok-4.7', 'http://127.0.0.1:' + proxy.port + '/t/xai', TOKEN], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin' } });
  if (r.status !== 0) throw new Error(r.stderr);
  const rendered = JSON.parse(r.stdout) as { env: Record<string, string>; config: Json; settings: { endpoint: { slot_models: string[] } } };
  const config = { disable_web_search: true, cli: { auto_update: false }, features: { telemetry: false }, harness: { disable_codebase_upload: true }, ...rendered.config };
  writeFileSync(join(dir, 'home/.grok/config.toml'), toml(config));
  proxy.bind('t', 'trial-token:t', TOKEN, rendered.settings.endpoint.slot_models);
  const from = seen.length;
  return new Promise<{ status: number | null; output: string; usage: UsageLine[]; upstream: typeof seen; env: Record<string, string> }>((resolve) => {
    const child = Bun.spawn([BIN, '--no-auto-update', '--single', prompt, '--always-approve', '--output-format', 'streaming-json', '--model', 'grok-4.7', '--background-wait-timeout', '5', '--reasoning-effort', 'high'], {
      cwd: join(dir, 'work'), stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
      env: { PATH: '/usr/bin:/bin', HOME: join(dir, 'home'), ...rendered.env, GROK_DISABLE_AUTOUPDATER: '1', RUST_LOG: 'warn',
        HTTPS_PROXY: 'http://127.0.0.1:9', HTTP_PROXY: 'http://127.0.0.1:9', NO_PROXY: '127.0.0.1,localhost' },
    });
    const kill = setTimeout(() => child.kill(), 150_000);
    void Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]).then(async ([out, err, status]) => {
      clearTimeout(kill);
      await Bun.sleep(100);
      const usage = existsSync(usageLog) ? readFileSync(usageLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as UsageLine) : [];
      proxy.stop();
      resolve({ status, output: out + err, usage, upstream: seen.slice(from), env: rendered.env });
    });
  });
}

describe.skipIf(!runnable)('Grok Build 1.0.106 through the proxy to the fake xAI', () => {
  test('a multi-turn tool loop on Responses: effort high on every agent request, each encrypted reasoning item sent back byte for byte, no stored conversation', async () => {
    const r = await run('loop', 'Run the probe commands you are given, then stop.');
    const agent = r.upstream.filter((u) => u.path === '/xai/v1/responses' && u.body.model === 'grok-4.7' && (u.body.tools ?? []).length > 0);
    if (r.status !== 0 || agent.length < 3) console.error(r.output.slice(-4000), JSON.stringify(r.usage.map((l) => [l.model, l.outcome, l.status, l.reason])));
    expect(r.status).toBe(0);
    expect(r.env).toEqual({ XAI_API_KEY: TOKEN });
    expect(agent.map((u) => u.status)).toEqual([200, 200, 200]);
    for (const u of agent) {
      expect(u.body.reasoning).toEqual({ effort: 'high', summary: 'concise' });
      expect(u.body.store).toBe(false);
      expect(u.body.include).toEqual(['reasoning.encrypted_content']);
      expect(u.body.max_output_tokens).toBe(128_000);
      expect(u.body.previous_response_id).toBeUndefined();
      expect(u.body.stream).toBe(true);
      expect(u.body.tools.some((t: Json) => t.name === GROK_SHELL)).toBe(true);
    }
    const last = agent[2]!.body.input as Json[];
    const calls = last.filter((i) => i.type === 'function_call');
    expect(calls.map((c) => JSON.parse(c.arguments).command)).toEqual([GROK_PROBE(1), GROK_PROBE(2)]);
    for (const c of calls) {
      const at = last.indexOf(c);
      expect(last[at - 1]).toMatchObject({ type: 'reasoning', encrypted_content: grokEncrypted(c.call_id) });
    }
    const outputs = last.filter((i) => i.type === 'function_call_output').map((i) => String(i.output));
    expect(outputs[0]).toContain('he-grok-probe-1-42');
    expect(outputs[1]).toContain('he-grok-probe-2-42');
    const title = r.upstream.filter((u) => u.body.model === 'grok-4.6');
    expect(title.length).toBeGreaterThanOrEqual(1);
    expect(title[0]!.body.tool_choice).toEqual({ type: 'function', name: 'session_title' });
    const lines = r.usage.filter((l) => l.outcome === 'forwarded');
    expect(lines.every((l) => l.provider === 'xai' && l.status === 200 && l.streamed === true)).toBe(true);
    expect(new Set(lines.map((l) => l.model))).toEqual(new Set(['grok-4.7', 'grok-4.6']));
    expect(lines.filter((l) => l.model === 'grok-4.7').every((l) => l.reasoning_effort === 'high')).toBe(true);
    expect(r.usage.filter((l) => l.outcome === 'refused')).toEqual([]);
  }, 180_000);
});
