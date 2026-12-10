// The frontier shootout lineup on the frontier Harbor path, keyless: every lineup model has a pin.json row and a dated price row,
// Claude Sonnet 5.5 is a plain near-frontier row (Garry's one-eval exception to R54, 2026-11-15), each new row runs only in
// the harnesses it lists (HE-FRONTIER-012), and frontier_settings.py renders Pi's catalog shaping and each harness's
// reasoning replay for the new OpenRouter models. Gemini CLI, Grok Build and Muse Code are pinned but have no wrapper yet.
// Since amendment 2 of frontier-shootout-2026-11, Carbon and Hydrogen run in Pi, Hermes and OpenClaw on Google's Gemini API
// (google:<model>), and their OpenRouter rows list no harness.
import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { CANONICAL_PRICING } from '../runner/pricing/model-pricing.ts';
import { loadPin } from '../scripts/frontier-harbor/materialize.ts';
import { loadPlan } from '../scripts/frontier-harbor/plan.ts';

const ROOT = resolve(import.meta.dir, '..');
const HERE = join(ROOT, 'scripts/frontier-harbor');
const FIXTURE = join(ROOT, 'tests/fixtures/frontier-harbor/prereg.json');
const PATH = process.env.PATH ?? '/usr/bin:/bin';
const pin = loadPin();
const tmp = mkdtempSync(join(tmpdir(), 'frontier-lineup-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;
const NEAR = ['pi', 'hermes', 'openclaw'];
const SONNET = 'anthropic:claude-sonnet-5-5';
const OPENROUTER_NEW = ['google/gemini-4-carbon', 'google/gemini-4-hydrogen', 'meta/muse-wonder', 'moonshotai/kimi-k3.1-pro', 'z-ai/glm-5.3'];
const OPENROUTER_RUN = OPENROUTER_NEW.filter((m) => !m.startsWith('google/'));
const GEMINI = ['gemini-4-carbon', 'gemini-4-hydrogen'];
const LINEUP = [
  'anthropic:claude-opus-5-5', 'anthropic:claude-fable-5-2', 'openai:gpt-6-astra', 'google:gemini-4-carbon', 'xai:grok-4.7', 'openai:gpt-6.1-sol',
  'openrouter:deepseek/deepseek-v4.1-flash-1017', SONNET, ...OPENROUTER_NEW.map((m) => 'openrouter:' + m), 'google:gemini-4-hydrogen',
];
const prereg = (model: string, harnesses: string[]) => {
  const p = JSON.parse(readFileSync(FIXTURE, 'utf8')) as Record<string, any>;
  p.cap_usd = 200; p.reserve_usd = 2;
  p.cells = harnesses.map((harness, i) => ({ id: 'c' + i, model, harness, attempts: 1, tasks: { from: 0, to: 52 }, stage: 'core', priority: i + 1 }));
  p.shards = [{ name: 's1', cells: p.cells.map((c: { id: string }) => c.id), lease_usd: 100 }];
  const d = join(tmp, 'prereg-' + ++n); mkdirSync(d, { recursive: true });
  const f = join(d, 'prereg.json'); writeFileSync(f, JSON.stringify(p));
  return f;
};
const render = (harness: string, model: string) => {
  const route = model.slice(0, model.indexOf(':'));
  const r = spawnSync('python3', [join(HERE, 'frontier_settings.py'), harness, model, 'http://172.17.0.1:8790/trial-1/' + route, 'trial-token:trial-1.' + '0'.repeat(32)], { env: { PATH }, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr);
  return JSON.parse(r.stdout) as { config: any; settings: Record<string, any> };
};

describe('the frontier shootout lineup', () => {
  test('every lineup model has a pin.json row and a row in the dated price table', () => {
    for (const m of LINEUP) {
      expect(pin.models[m], m).toBeTruthy();
      expect(CANONICAL_PRICING[m], m).toBeTruthy();
    }
  });
  test('Claude Sonnet 5.5 is a plain near-frontier row in Pi, Hermes and OpenClaw, with no switch of its own', () => {
    const row = pin.models[SONNET] as unknown as Record<string, unknown>;
    expect(row).toMatchObject({ provider: 'anthropic', context_window: 1_000_000, max_output_tokens: 128_000, harnesses: NEAR });
    expect(Object.keys(row).sort()).toEqual(['context_window', 'harnesses', 'max_output_tokens', 'note', 'provider', 'source']);
    expect(loadPlan(prereg(SONNET, NEAR)).cells.map((c) => c.harness)).toEqual(NEAR);
    for (const h of ['claude-code', 'mini-swe-agent']) expect(() => loadPlan(prereg(SONNET, [h]))).toThrow(/^HE-FRONTIER-012 .*has no route for anthropic:claude-sonnet-5-5/);
  });
  test('the new OpenRouter rows run in Pi, Hermes and OpenClaw only (Muse Wonder in Muse Code too), at the 128,000 cap or below, and the Gemini rows in none but QM (amendment 2; QM has no Gemini provider)', () => {
    for (const m of OPENROUTER_NEW.filter((x) => x.startsWith('google/'))) {
      expect(pin.models['openrouter:' + m]!.harnesses, m).toEqual(m === 'google/gemini-4-carbon' ? ['qm'] : []);
      for (const h of NEAR) expect(() => loadPlan(prereg('openrouter:' + m, [h]))).toThrow(/^HE-FRONTIER-012 /);
    }
    for (const m of OPENROUTER_RUN) {
      const row = pin.models['openrouter:' + m]!;
      expect(row.harnesses, m).toEqual(m === 'meta/muse-wonder' ? [...NEAR, 'muse-code'] : NEAR);
      expect(row.max_output_tokens).toBeLessThanOrEqual(128_000);
      expect(loadPlan(prereg('openrouter:' + m, NEAR)).cells).toHaveLength(3);
      expect(() => loadPlan(prereg('openrouter:' + m, ['dsh']))).toThrow(/^HE-FRONTIER-012 /);
    }
  });
  test('Carbon on Google runs in Gemini CLI, Pi, Hermes and OpenClaw, Hydrogen in Pi, Hermes and OpenClaw, Grok 4.7 in Grok Build, Pi, Hermes and OpenClaw, and every other harness is refused', () => {
    expect(pin.models['google:gemini-4-carbon']!.harnesses).toEqual(['gemini-cli', 'hermes', 'openclaw', 'pi']);
    expect(pin.models['google:gemini-4-hydrogen']!.harnesses).toEqual(['hermes', 'openclaw', 'pi']);
    expect(pin.models['google:gemini-4-hydrogen']!.max_output_tokens).toBe(65_536);
    for (const m of GEMINI) expect(() => loadPlan(prereg('google:' + m, NEAR))).not.toThrow();
    for (const h of ['claude-code', 'codex', 'mini-swe-agent', 'dsh', 'grok-build']) expect(() => loadPlan(prereg('google:gemini-4-carbon', [h]))).toThrow(/^HE-FRONTIER-012 /);
    expect(() => loadPlan(prereg('google:gemini-4-hydrogen', ['gemini-cli']))).toThrow(/^HE-FRONTIER-012 /);
    expect(pin.models['xai:grok-4.7']!.harnesses).toEqual(['grok-build', 'pi', 'hermes', 'openclaw']);
    expect(() => loadPlan(prereg('xai:grok-4.7', NEAR))).not.toThrow();
    for (const h of ['claude-code', 'codex', 'mini-swe-agent', 'dsh']) expect(() => loadPlan(prereg('xai:grok-4.7', [h]))).toThrow(/^HE-FRONTIER-012 /);
    expect(() => loadPlan(prereg('xai:grok-4.7', ['gemini-cli']))).toThrow(/^HE-FRONTIER-012 /);
    expect(() => loadPlan(prereg('google:gemini-4-carbon', ['gemini-cli']))).not.toThrow();
    expect(() => loadPlan(prereg('xai:grok-4.7', ['grok-build']))).not.toThrow();
  });
  test('pin.json pins Gemini CLI, Grok Build and Muse Code, and says Muse Code runs through Harbor\'s MuseCode', () => {
    expect(pin.harnesses['gemini-cli']).toMatchObject({ version: '0.68.0', package: '@google/gemini-cli' });
    expect(pin.harnesses['grok-build']).toMatchObject({ version: '1.0.106', binary_sha256: '73e6e0dcb737e85ead1f463073fae12662262493e4bbc4df5368042ae0bfa1cd' });
    const muse = pin.harnesses['muse-code'] as unknown as Record<string, string>;
    expect(muse).toMatchObject({ version: '1.4.28-R10562.1', binary_sha256: '987080744b3928c3dd9b6ad1165632991b089c044609af7daec1efcd303d4202' });
    expect(muse.status).toStartWith('runnable');
    expect(muse.harbor_class).toBe('harbor.agents.installed.muse_code:MuseCode');
  });
  test("Pi's models.json carries each new model's catalog shaping, and Carbon and Hydrogen take the Argon row", () => {
    for (const m of GEMINI) {
      const out = render('pi', 'google:' + m);
      const provider = out.config.providers['harbor-endpoint'];
      expect(provider).toMatchObject({ baseUrl: 'http://172.17.0.1:8790/trial-1/google/v1beta', apiKey: '$GEMINI_API_KEY', api: 'google-generative-ai' });
      expect(provider.models[0]).toMatchObject({ id: m, reasoning: true, maxTokens: 65_536, thinkingLevelMap: { high: 'high', xhigh: null } });
      expect(provider.models[0].compat).toBeUndefined();
      expect(out.settings.differences_from_pin.join('\n')).toContain('chat:gemini-4-argon');
    }
    for (const m of OPENROUTER_RUN) {
      const out = render('pi', 'openrouter:' + m);
      const entry = out.config.providers['harbor-endpoint'].models[0];
      expect(entry.id).toBe(m);
      expect(entry.compat).toMatchObject({ thinkingFormat: 'openrouter', maxTokensField: 'max_completion_tokens', sessionAffinityFormat: 'openrouter' });
      expect(entry.compat.requiresReasoningContentOnAssistantMessages).toBeUndefined();
      expect(entry.thinkingLevelMap.high).toBe('high');
      expect(out.settings.differences_from_pin.join('\n')).toContain(m.startsWith('google/') ? 'chat:google/gemini-4-argon' : 'chat:' + m);
    }
  });
  test('the reasoning replay records give what the real binaries did behind the proxy: Pi and Hermes replay every OpenRouter model, OpenClaw all but Muse encrypted reasoning, and all three replay Gemini signatures on the google route', () => {
    const replay = (h: string, m: string) => render(h, 'openrouter:' + m).settings.reasoning_replay;
    for (const h of NEAR) for (const m of GEMINI) {
      const r = render(h, 'google:' + m).settings.reasoning_replay;
      expect(r).toMatchObject({ field: 'thoughtSignature on functionCall parts', verdict: 'replays' });
      expect(r.checked).toStartWith('keyless, tests/frontier-harbor-replay.test.ts');
    }
    for (const m of ['meta/muse-wonder', 'moonshotai/kimi-k3.1-pro', 'z-ai/glm-5.3', 'deepseek/deepseek-v4.1-flash-1017']) {
      expect(replay('hermes', m)).toMatchObject({ field: 'reasoning_details, reasoning and reasoning_content', verdict: 'replays' });
      expect(replay('hermes', m).how).toContain('route_reasoning_carriers');
      expect(replay('pi', m)).toMatchObject({ field: 'reasoning_details', verdict: 'replays' });
    }
    expect(replay('openclaw', 'meta/muse-wonder')).toMatchObject({ field: 'reasoning', verdict: 'partial' });
    for (const m of ['moonshotai/kimi-k3.1-pro', 'z-ai/glm-5.3']) expect(replay('openclaw', m)).toMatchObject({ field: 'reasoning', verdict: 'replays' });
    for (const h of NEAR) for (const m of [...OPENROUTER_RUN, 'deepseek/deepseek-v4.1-flash-1017']) expect(replay(h, m).checked).toStartWith('keyless, tests/frontier-harbor-replay.test.ts');
    expect(render('hermes', 'anthropic:claude-sonnet-5-5').settings.reasoning_replay).toMatchObject({ field: null, verdict: 'drops' });
    for (const h of ['pi', 'openclaw']) expect(render(h, 'anthropic:claude-sonnet-5-5').settings.reasoning_replay).toMatchObject({ field: 'thinking blocks with signature', verdict: 'replays' });
    for (const h of NEAR) expect(render(h, 'openai:gpt-6.1-sol').settings.reasoning_replay).toMatchObject({ field: 'reasoning items with encrypted_content', verdict: 'replays' });
  });
  test("pin.json declares a harness's reasoning replay on an OpenRouter model exactly where its record is not a full replay, for the install check to accept", () => {
    for (const [model, spec] of Object.entries(pin.models as Record<string, { harnesses: string[]; reasoning_replay?: Record<string, string> }>)) {
      if (!model.startsWith('openrouter:')) continue;
      const declared = spec.reasoning_replay ?? {};
      for (const h of Object.keys(declared)) expect([model, h, spec.harnesses.includes(h) && NEAR.includes(h)]).toEqual([model, h, true]);
      for (const h of NEAR.filter((x) => spec.harnesses.includes(x))) expect([model, h, declared[h] ?? 'replays']).toEqual([model, h, render(h, model).settings.reasoning_replay.verdict]);
    }
  });
});
