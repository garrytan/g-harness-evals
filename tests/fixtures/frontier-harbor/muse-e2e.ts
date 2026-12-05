/**
 * One Muse Code run through broker.ts and the metering proxy to the fake OpenRouter Responses route (fake-upstream.ts
 * museReply), keyless, for tests/muse-code-via-openrouter.test.ts. The test runs this inside a network namespace with only
 * loopback (unshare -rn), so the binary can reach nothing but the proxy. Muse runs the way Harbor 0.24.0's MuseCode class runs
 * it (muse exec --json --yolo --user-input-auto-resolve, a prompt file, XDG config and data homes), with the settings.json
 * frontier_settings.py renders for the bound slot. Prints one JSON object: exit status, output tail, the upstream requests,
 * the usage lines, and what gstack-exposure.ts and to-trials.ts read from the slot's capture.
 *
 *   bun tests/fixtures/frontier-harbor/muse-e2e.ts <muse binary> <work dir>
 */
import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { BudgetRun, closeLedgers } from '../../../runner/ledger/budget-ledger.ts';
import { MeteringProxy } from '../../../runner/proxy/metering-proxy.ts';
import { createBroker } from '../../../scripts/frontier-harbor/broker.ts';
import { reply } from '../../../scripts/frontier-harbor/fake-upstream.ts';
import { agentLoopRequests, readCaptureFile } from '../../../scripts/frontier-harbor/gstack-exposure.ts';
import { agentLoopEfforts, reasoningReplay } from '../../../scripts/frontier-harbor/to-trials.ts';

const [bin, dir] = process.argv.slice(2) as [string, string];
const ROOT = resolve(import.meta.dir, '../../..');
const MODEL = 'openrouter:meta/muse-wonder';
for (const d of ['work', 'home', 'config/muse', 'data', 'jobs']) mkdirSync(join(dir, d), { recursive: true });
const upstream: { path: string; body: Record<string, any>; status: number }[] = [];
let n = 0;
const fake = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req) {
  const path = new URL(req.url).pathname;
  const body = req.method === 'POST' ? await req.json() as Record<string, any> : {};
  const res = reply(path, body, ++n);
  upstream.push({ path, body, status: res.status });
  return res;
} });
const control = randomBytes(16).toString('hex');
const lease = BudgetRun.openLease({ runId: 'muse-e2e:s1', leaseUsd: 100, ledgerPath: join(dir, 'ledger.sqlite') });
const usageLog = join(dir, 'usage.ndjson');
const proxy = new MeteringProxy({ controlToken: control, upstream: { openrouter: 'http://127.0.0.1:' + fake.port + '/openrouter' },
  policy: { lease, env: { OPENROUTER_API_KEY: 'fake-key-canary-' + randomBytes(16).toString('hex') }, usageLog, maxOutputTokens: 128_000, refuseHostedTools: true, captureRoot: join(dir, 'jobs'), allowModels: [MODEL] } });
proxy.start();
const base = 'http://127.0.0.1:' + proxy.port;
const broker = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: createBroker({ proxy: base, gateway: base, models: [MODEL], log: join(dir, 'binds.jsonl'), controlToken: control, capture: true }) });
try {
  const trial = 'muse-wonder__' + randomBytes(3).toString('hex');
  const slot = await (await fetch('http://127.0.0.1:' + broker.port + '/bind', { method: 'POST', body: JSON.stringify({ trial, cell: 'muse-wonder', attempt: 1, harness: 'muse-code', model: MODEL, models: [MODEL] }) })).json() as { token: string; base_url: string };
  const r = spawnSync('python3', [join(ROOT, 'scripts/frontier-harbor/frontier_settings.py'), 'muse-code', MODEL, slot.base_url, slot.token], { env: { PATH: process.env.PATH ?? '/usr/bin:/bin' }, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr);
  const rendered = JSON.parse(r.stdout) as { env: Record<string, string>; harbor_kwargs: { reasoning_effort: string }; config: unknown };
  writeFileSync(join(dir, 'config/muse/settings.json'), JSON.stringify(rendered.config, null, 2) + '\n');
  writeFileSync(join(dir, 'prompt.txt'), 'Run the probe commands with your bash tool, then say ok.');
  const child = Bun.spawn([bin, 'exec', '--json', '--yolo', '--user-input-auto-resolve', '--session-id', randomUUID(), '--prompt-file', join(dir, 'prompt.txt'), '--model', 'meta/muse-wonder', '--reasoning-effort', rendered.harbor_kwargs.reasoning_effort], {
    cwd: join(dir, 'work'), stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
    env: { PATH: '/usr/bin:/bin', HOME: join(dir, 'home'), XDG_CONFIG_HOME: join(dir, 'config'), XDG_DATA_HOME: join(dir, 'data'), MUSE_NO_AUTO_UPDATE: '1', ...rendered.env } });
  const timer = setTimeout(() => child.kill('SIGKILL'), 150_000);
  const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  const exit = await child.exited;
  clearTimeout(timer);
  await Bun.sleep(200);
  await proxy.finalize(trial, 10_000);
  const captureFile = join(dir, 'jobs', 'muse-wonder__a1', trial, 'proxy-capture', 'proxy-requests.ndjson');
  const captured = existsSync(captureFile) ? readCaptureFile(captureFile) ?? [] : [];
  console.log(JSON.stringify({
    exit, out: (out + '\n--- stderr ---\n' + err).slice(-6000), token: slot.token, upstream,
    usage: existsSync(usageLog) ? readFileSync(usageLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [],
    captured: captured.length, loop: agentLoopRequests(captured, MODEL).map((x) => x.body.prompt_cache_key ?? null),
    efforts: existsSync(captureFile) ? agentLoopEfforts(captureFile, MODEL, 'high') : null,
    replay: existsSync(captureFile) ? reasoningReplay(captureFile, MODEL) : null,
  }));
} finally {
  broker.stop(true); proxy.stop(); fake.stop(true); closeLedgers();
}
