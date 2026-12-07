import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { BudgetRun } from '../runner/ledger/budget-ledger.ts';
import { CANONICAL_PRICING } from '../runner/pricing/model-pricing.ts';
import { GEMINI_MAX_OUTPUT, MeteringProxy } from '../runner/proxy/metering-proxy.ts';
import { loadPin } from '../scripts/frontier-harbor/materialize.ts';
import { runHostPreflight } from '../scripts/frontier-harbor/clean-arm-preflight.ts';
import { loadPlan } from '../scripts/frontier-harbor/plan.ts';

const ROOT = resolve(import.meta.dir, '..');
const HERE = join(ROOT, 'scripts/frontier-harbor');
const FIXTURE = join(ROOT, 'tests/fixtures/frontier-harbor/prereg.json');
const PATH = process.env.PATH ?? '/usr/bin:/bin';
const NEON = 'google:gemini-4-neon';
const HARNESSES = ['gemini-cli', 'hermes', 'openclaw', 'pi'] as const;

const tmp = mkdtempSync(join(tmpdir(), 'frontier-neon-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let seq = 0;

const preregFor = (harnesses: readonly string[]) => {
  const base = JSON.parse(readFileSync(FIXTURE, 'utf8')) as Record<string, any>;
  base.cap_usd = 200;
  base.reserve_usd = 2;
  base.cells = harnesses.map((harness, i) => ({
    id: `neon-${harness}`,
    model: NEON,
    harness,
    attempts: 1,
    tasks: { from: 0, to: 4 },
    stage: 'core',
    priority: i + 1,
  }));
  base.shards = [{ name: 's1', cells: base.cells.map((c: { id: string }) => c.id), lease_usd: 100 }];
  const d = join(tmp, `prereg-${++seq}`);
  mkdirSync(d, { recursive: true });
  const f = join(d, 'prereg.json');
  writeFileSync(f, JSON.stringify(base));
  return f;
};

const renderSettings = (harness: string, token = 'trial-token:neon1.' + 'a'.repeat(32)) => {
  const r = spawnSync(
    'python3',
    [join(HERE, 'frontier_settings.py'), harness, NEON, 'http://172.17.0.1:8790/trial-neon/google', token],
    { env: { PATH }, encoding: 'utf8' },
  );
  if (r.status !== 0) throw new Error(r.stderr);
  return JSON.parse(r.stdout) as { env: Record<string, string>; config: any; settings: Record<string, any> };
};

describe('google:gemini-4-neon on the frontier Harbor path', () => {
  test('pin.json, pricing table, and GEMINI_MAX_OUTPUT match Google native specs', () => {
    const pin = loadPin();
    expect(pin.models[NEON]).toMatchObject({
      provider: 'google',
      context_window: 1_048_576,
      max_output_tokens: 65_536,
      harnesses: ['gemini-cli', 'hermes', 'openclaw', 'pi'],
    });
    expect(CANONICAL_PRICING[NEON]).toMatchObject({ input: 3, output: 15, cache_read: 0.15 });
    expect(GEMINI_MAX_OUTPUT['gemini-4-neon']).toBe(65_536);
  });

  test('plan.ts accepts all four native-Google harnesses and rejects unsupported harnesses', () => {
    const plan = loadPlan(preregFor(HARNESSES));
    expect(plan.cells.map(c => c.harness)).toEqual([...HARNESSES]);
    for (const bad of ['claude-code', 'codex', 'qm', 'grok-build', 'mini-swe-agent']) {
      expect(() => loadPlan(preregFor([bad]))).toThrow(/^HE-FRONTIER-012 /);
    }
  });

  test('frontier_settings.py pins effort high, 65536 max output, and native Google route with zero token leaks in config', () => {
    const token = 'trial-token:neon-check.' + 'b'.repeat(32);
    for (const h of HARNESSES) {
      const out = renderSettings(h, token);
      expect(JSON.stringify(out.config ?? {})).not.toContain(token);
      expect(JSON.stringify(out.settings)).not.toContain(token);
      expect(out.settings.effort.requested).toBe('high');
      expect(out.settings.max_output_tokens.value).toBe(h === 'hermes' ? 65_535 : 65_536);
      expect(out.settings.context_window.value).toBe(1_048_576);
    }
    const pi = renderSettings('pi');
    expect(pi.config.providers['harbor-endpoint']).toMatchObject({
      baseUrl: 'http://172.17.0.1:8790/trial-neon/google/v1beta',
      apiKey: '$GEMINI_API_KEY',
      api: 'google-generative-ai',
    });
    expect(pi.config.providers['harbor-endpoint'].models[0]).toMatchObject({
      id: 'gemini-4-neon',
      reasoning: true,
      maxTokens: 65_536,
      thinkingLevelMap: { high: 'high', xhigh: null },
    });
    const gem = renderSettings('gemini-cli');
    expect(gem.config).toEqual({
      privacy: { usageStatisticsEnabled: false },
      modelConfigs: {
        customOverrides: [
          {
            match: { model: 'gemini-4-neon' },
            modelConfig: { generateContentConfig: { thinkingConfig: { thinkingLevel: 'HIGH' } } },
          },
        ],
      },
    });
    const oc = renderSettings('openclaw');
    expect(oc.config.models.providers.google).toMatchObject({
      baseUrl: 'http://172.17.0.1:8790/trial-neon/google/v1beta',
      api: 'google-generative-ai',
    });
    expect(oc.config.agents.defaults).toMatchObject({
      model: { primary: 'google/gemini-4-neon' },
      thinkingDefault: 'high',
    });
    const hermes = renderSettings('hermes');
    expect(hermes.config.model).toMatchObject({
      provider: 'gemini',
      default: 'gemini-4-neon',
      context_length: 1_048_576,
    });
    expect(hermes.config.agent.reasoning_effort).toBe('high');
    expect(hermes.env.GEMINI_BASE_URL).toBe('http://172.17.0.1:8790/trial-neon/google/generativelanguage.googleapis.com/v1beta');
  });

  test('metering proxy injects 65536 maxOutputTokens (even under 128k proxy cap) and reconciles Neon cost ($0.0615) to $0.000000 ledger diff', async () => {
    const dir = join(tmp, `proxy-${++seq}`);
    mkdirSync(dir, { recursive: true });
    let seenBody: any = null;
    const upstream = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(req) {
        seenBody = await req.json();
        return Response.json({
          candidates: [{ content: { role: 'model', parts: [{ text: 'ok' }] }, finishReason: 'STOP' }],
          usageMetadata: { promptTokenCount: 20_000, cachedContentTokenCount: 10_000, candidatesTokenCount: 500, thoughtsTokenCount: 1_500 },
          modelVersion: 'gemini-4-neon',
        });
      },
    });
    const ledgerPath = join(dir, 'ledger.sqlite');
    const usageLog = join(dir, 'usage.ndjson');
    const lease = BudgetRun.openLease({ runId: 'neon-test', leaseUsd: 20, ledgerPath, runner: 'test', maxOutputTokens: 128_000, newRun: true });
    const proxy = new MeteringProxy({
      hostname: '127.0.0.1',
      port: 0,
      upstream: { google: `http://127.0.0.1:${upstream.port}` },
      policy: {
        lease,
        env: { GEMINI_API_KEY: 'fake-key' },
        allowModels: [NEON],
        maxOutputTokens: 128_000,
        usageLog,
      },
    });
    proxy.start();
    const baseUrl = `http://127.0.0.1:${proxy.port}`;
    try {
      const token = 'trial-token:slot-neon.' + 'd'.repeat(32);
      proxy.bind('slot-neon', 'trial-neon-1', token, [NEON]);
      const res = await fetch(`${baseUrl}/slot-neon/google/v1beta/models/gemini-4-neon:generateContent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': token },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: 'hello' }] }],
          generationConfig: { thinkingConfig: { thinkingLevel: 'HIGH' } },
        }),
      });
      expect(res.status).toBe(200);
      expect(seenBody.generationConfig.maxOutputTokens).toBe(65_536);

      // Refuses requests above 65,536 even when proxy maxOutputTokens is 128,000
      const tooBig = await fetch(`${baseUrl}/slot-neon/google/v1beta/models/gemini-4-neon:generateContent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': token },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: 'hello' }] }],
          generationConfig: { maxOutputTokens: 100_000 },
        }),
      });
      expect(tooBig.status).toBe(400);

      await proxy.finalize('trial-neon-1');
      const lines = readFileSync(usageLog, 'utf8').trim().split('\n').map(l => JSON.parse(l));
      const fwd = lines.find(l => l.outcome === 'forwarded');
      // 10k non-cached input @ $3/M = $0.03; 10k cached @ $0.15/M = $0.0015; 2k output+thoughts @ $15/M = $0.03 => $0.0615
      const expectedUsd = (10_000 * 3 + 10_000 * 0.15 + 2_000 * 15) / 1e6;
      expect(fwd.actual_usd).toBeCloseTo(expectedUsd, 9);
      expect(fwd.thinking_level).toBe('high');
      const state = lease.leaseState();
      expect(Math.abs(state.settled_usd - fwd.actual_usd)).toBeLessThan(1e-9);
    } finally {
      proxy.stop();
      upstream.stop(true);
    }
  });

  test('clean-arm-preflight passes on a clean host and flags gstack or drive directories', () => {
    const cleanHome = join(tmp, `clean-home-${++seq}`);
    mkdirSync(cleanHome, { recursive: true });
    const ok = runHostPreflight(cleanHome, []);
    expect(ok.clean).toBe(true);
    expect(ok.schema).toBe('harness-evals/clean-arm-preflight@1');
    expect(ok.host.found).toEqual([]);

    const dirtyHome = join(tmp, `dirty-home-${++seq}`);
    mkdirSync(join(dirtyHome, '.local', 'share', 'gstack'), { recursive: true });
    const bad = runHostPreflight(dirtyHome, []);
    expect(bad.clean).toBe(false);
    expect(bad.host.found).toContain(join(dirtyHome, '.local', 'share', 'gstack'));

    const codexDirty = join(tmp, `codex-dirty-${++seq}`);
    mkdirSync(join(codexDirty, '.codex', 'skills', 'gstack-review'), { recursive: true });
    const badCodex = runHostPreflight(codexDirty, []);
    expect(badCodex.clean).toBe(false);
    expect(badCodex.host.found).toContain(join(codexDirty, '.codex', 'skills', 'gstack-review'));

    const hermesDirty = join(tmp, `hermes-dirty-${++seq}`);
    mkdirSync(join(hermesDirty, '.hermes', 'skills', 'gstack-ship'), { recursive: true });
    const badHermes = runHostPreflight(hermesDirty, []);
    expect(badHermes.clean).toBe(false);
    expect(badHermes.host.found).toContain(join(hermesDirty, '.hermes', 'skills', 'gstack-ship'));

    const agentsDirty = join(tmp, `agents-dirty-${++seq}`);
    mkdirSync(join(agentsDirty, '.agents', 'skills', 'gstack-review'), { recursive: true });
    const badAgents = runHostPreflight(agentsDirty, []);
    expect(badAgents.clean).toBe(false);
    expect(badAgents.host.found).toContain(join(agentsDirty, '.agents', 'skills', 'gstack-review'));

    const stateDirty = join(tmp, `state-dirty-${++seq}`);
    mkdirSync(join(stateDirty, '.gstack'), { recursive: true });
    const badState = runHostPreflight(stateDirty, []);
    expect(badState.clean).toBe(false);
    expect(badState.host.found).toContain(join(stateDirty, '.gstack'));

    const openclawDirty = join(tmp, `openclaw-dirty-${++seq}`);
    mkdirSync(join(openclawDirty, '.openclaw', 'skills', 'gstack-review'), { recursive: true });
    const badOpenClaw = runHostPreflight(openclawDirty, []);
    expect(badOpenClaw.clean).toBe(false);
    expect(badOpenClaw.host.found).toContain(join(openclawDirty, '.openclaw', 'skills', 'gstack-review'));

    const piDirty = join(tmp, `pi-dirty-${++seq}`);
    mkdirSync(join(piDirty, '.pi', 'agent', 'skills', 'gstack-ship'), { recursive: true });
    const badPi = runHostPreflight(piDirty, []);
    expect(badPi.clean).toBe(false);
    expect(badPi.host.found).toContain(join(piDirty, '.pi', 'agent', 'skills', 'gstack-ship'));

    const homeDriveDirty = join(tmp, `home-drive-${++seq}`);
    mkdirSync(join(homeDriveDirty, '.capy', 'drive'), { recursive: true });
    const badHomeDrive = runHostPreflight(homeDriveDirty, []);
    expect(badHomeDrive.clean).toBe(false);
    expect(badHomeDrive.host.found).toContain(join(homeDriveDirty, '.capy', 'drive'));

    const extDrive = join(tmp, `ext-drive-${++seq}`);
    mkdirSync(extDrive, { recursive: true });
    const badExtDrive = runHostPreflight(cleanHome, [extDrive]);
    expect(badExtDrive.clean).toBe(false);
    expect(badExtDrive.host.found).toContain(extDrive);

    const danglingDirty = join(tmp, `dangling-${++seq}`);
    mkdirSync(join(danglingDirty, '.claude', 'skills'), { recursive: true });
    symlinkSync('/nonexistent/gstack-target', join(danglingDirty, '.claude', 'skills', 'gstack'));
    const badDangling = runHostPreflight(danglingDirty, []);
    expect(badDangling.clean).toBe(false);
    expect(badDangling.host.found).toContain(join(danglingDirty, '.claude', 'skills', 'gstack'));

    const nonDirSkills = join(tmp, `nondir-skills-${++seq}`);
    mkdirSync(join(nonDirSkills, '.claude'), { recursive: true });
    writeFileSync(join(nonDirSkills, '.claude', 'skills'), 'not-a-directory');
    const badNonDir = runHostPreflight(nonDirSkills, []);
    expect(badNonDir.clean).toBe(false);
    expect(badNonDir.host.found).toContain(join(nonDirSkills, '.claude', 'skills'));

    const missingOut = spawnSync('bun', [join(HERE, 'clean-arm-preflight.ts')], { env: { PATH }, encoding: 'utf8' });
    expect(missingOut.status).toBe(2);
  });

  test('vm-run.sh invokes public-safe clean-arm-preflight.ts and never scripts/v04/clean-arm-audit.ts', () => {
    const vmRun = readFileSync(join(HERE, 'vm-run.sh'), 'utf8');
    expect(vmRun).toContain('scripts/frontier-harbor/clean-arm-preflight.ts');
    expect(vmRun).not.toContain('scripts/v04/clean-arm-audit.ts');
  });
});
