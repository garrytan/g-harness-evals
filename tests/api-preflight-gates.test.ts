import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  ApiPreflightReportSchema,
  EVAL_API_PREFLIGHT_SCHEMA,
  redactProviderText,
  resolveApiPreflightTargets,
  runApiPreflight,
  type ApiPreflightCode,
  type ApiPreflightProvider,
} from '../scripts/eval-rigor/api-preflight.ts';
import {
  enforceApiPreflightGate,
  enforcePreLaunchGates,
  enforceSelftestGate,
} from '../runner/preflight/gates.ts';
import { RunnerError } from '../runner/errors.ts';
import { BudgetRun, closeLedgers } from '../runner/ledger/budget-ledger.ts';
import { preflight as runLaunchPreflight } from '../scripts/launch-preflight.ts';
import { WEEK_PIN } from '../scripts/frontier-harbor/week-plan.ts';

const ROOT = resolve(import.meta.dir, '..');
const API_CLI = join(ROOT, 'scripts', 'eval-rigor', 'api-preflight.ts');
const RUN_CLI = join(ROOT, 'runner', 'run.ts');
const WEEK_CLI = join(ROOT, 'scripts', 'frontier-harbor', 'week.ts');

const tmp = mkdtempSync(join(tmpdir(), 'he-api-preflight-gates-'));
afterAll(() => {
  closeLedgers();
  rmSync(tmp, { recursive: true, force: true });
});

let seq = 0;
function freshDir(label: string): string {
  const dir = join(tmp, `${label}-${++seq}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

// Construct synthetic canary tokens at runtime from inert fragments so no credential-shaped literal lives in source.
function synthToken(parts: string[]): string {
  return parts.join('');
}

function cleanEnv(extra: Record<string, string> = {}): Record<string, string> {
  return {
    PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
    HOME: tmp,
    TMPDIR: tmp,
    LANG: 'C.UTF-8',
    TZ: 'UTC',
    ...extra,
  };
}

function runBun(args: string[], extraEnv: Record<string, string> = {}, cwd = ROOT) {
  return spawnSync(process.execPath, args, {
    cwd,
    env: cleanEnv(extraEnv),
    encoding: 'utf8',
    timeout: 60_000,
  });
}

async function runBunAsync(args: string[], extraEnv: Record<string, string> = {}, cwd = ROOT) {
  const proc = Bun.spawn([process.execPath, ...args], {
    cwd,
    env: cleanEnv(extraEnv),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [status, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { status, stdout, stderr };
}

// ====================================================================================================================
// 1. Target resolution & provider deduplication
// ====================================================================================================================

describe('api-preflight: target resolution and deduplication', () => {
  test('deduplicates multiple models per provider to 1 probe per required provider key and collects embeddings/utility/judges', () => {
    const targets = resolveApiPreflightTargets({
      prereg: {
        cells: [
          { id: 'c1', model: 'anthropic:claude-opus-5-5', harness: 'claude-code' },
          { id: 'c2', model: 'anthropic:claude-sonnet-4-6', harness: 'claude-code' },
          { id: 'c3', model: 'google:gemini-4-neon', harness: 'gemini-cli' },
          { id: 'c4', model: 'openai:gpt-6.2-sol', harness: 'codex' },
          { id: 'c5', model: 'anthropic:claude-opus-5-5', harness: 'cursor' },
        ],
        utility_models: ['openai:text-embedding-3-small'],
        gbrain: { embeddings: 'openai:text-embedding-3-small', extraction_model: 'google:gemini-4-neon' },
        judge_model: 'xai:grok-4.7',
      },
    });
    expect(targets.map((t) => t.provider).sort()).toEqual(['anthropic', 'google', 'openai', 'xai']);
    expect(targets.map((t) => t.env_var).sort()).toEqual([
      'ANTHROPIC_API_KEY',
      'GEMINI_API_KEY',
      'OPENAI_API_KEY',
      'XAI_API_KEY',
    ]);
    expect(targets.find((t) => t.provider === 'openai')?.kind).toBe('chat');
    expect(targets.find((t) => t.provider === 'openai')?.model).toBe('gpt-6.2-sol');
  });

  test('switches gemini-cli Google models to openrouter when geminiRoute=openrouter-fallback', () => {
    const targets = resolveApiPreflightTargets({
      prereg: {
        cells: [{ id: 'g1', model: 'google:gemini-4-neon', harness: 'gemini-cli' }],
      },
      geminiRoute: 'openrouter-fallback',
    });
    expect(targets.map((t) => t.provider)).toEqual(['openrouter']);
    expect(targets[0]!.env_var).toBe('OPENROUTER_API_KEY');
  });

  test('returns empty targets for purely scripted or cursor cells', () => {
    const targets = resolveApiPreflightTargets({
      manifest: {
        cells: [
          { id: 's1', model: 'anthropic:claude-opus-5-5', harness_mode: 'scripted' },
          { id: 'c1', model: 'openai:gpt-6.2-sol', harness: 'cursor' },
        ],
      },
    });
    expect(targets).toEqual([]);
  });

  test('uses embedding probe when only an embedding model is required for a provider', () => {
    const targets = resolveApiPreflightTargets({
      models: ['openai:text-embedding-3-small', 'voyage:voyage-3-lite'],
    });
    expect(targets.find((t) => t.provider === 'openai')?.kind).toBe('embedding');
    expect(targets.find((t) => t.provider === 'voyage')?.kind).toBe('embedding');
  });
});

// ====================================================================================================================
// 2. Mock HTTP server live probe tests (all failure modes + empty 200 + R60 zero-leak redaction)
// ====================================================================================================================

describe('api-preflight: mock-server HTTP status, empty-200, transport, and R60 zero-leak tests', () => {
  type MockMode = 'ok' | '401' | '402' | '403' | '429' | '500' | 'empty200' | 'echo_secret_401';
  const state: {
    mode: Record<string, MockMode | 'wrong_or_provider' | 'wrong_or_tier'>;
    calls: Record<string, number>;
    lastBody: Record<string, unknown>;
  } = {
    mode: {},
    calls: {},
    lastBody: {},
  };

  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const url = new URL(req.url);
      const provider = url.pathname.split('/')[1] ?? 'unknown';
      state.calls[provider] = (state.calls[provider] ?? 0) + 1;
      try { state.lastBody[provider] = await req.clone().json(); } catch { state.lastBody[provider] = null; }
      const mode = state.mode[provider] ?? 'ok';

      if (mode === 'echo_secret_401') {
        const auth = req.headers.get('authorization') ?? '';
        const xKey = req.headers.get('x-api-key') ?? '';
        const xGoog = req.headers.get('x-goog-api-key') ?? '';
        const qKey = url.searchParams.get('key') ?? '';
        const leaked = [auth, xKey, xGoog, qKey].filter(Boolean).join(' ');
        return new Response(
          JSON.stringify({
            error: {
              message: `Invalid key: ${leaked} encoded=${encodeURIComponent(leaked)} prefix=${leaked.slice(0, 14)}`,
            },
          }),
          { status: 401, headers: { 'content-type': 'application/json' } },
        );
      }
      if (mode === '401') return new Response(JSON.stringify({ error: { message: 'unauthorized' } }), { status: 401 });
      if (mode === '402') return new Response(JSON.stringify({ error: { message: 'insufficient credit balance' } }), { status: 402 });
      if (mode === '403') return new Response(JSON.stringify({ error: { message: 'forbidden workspace' } }), { status: 403 });
      if (mode === '429') return new Response(JSON.stringify({ error: { message: 'rate limit / quota exhausted' } }), { status: 429 });
      if (mode === '500') return new Response('upstream internal error', { status: 500 });
      if (mode === 'empty200') {
        if (provider === 'google') return Response.json({ candidates: [{ content: { parts: [{ text: '   ' }] } }] });
        if (provider === 'anthropic') return Response.json({ content: [{ type: 'text', text: '' }] });
        if (provider === 'openai' && url.pathname.endsWith('/embeddings')) return Response.json({ data: [{ embedding: [] }] });
        if (provider === 'openai') return Response.json({ output_text: '', output: [{ content: [{ type: 'output_text', text: '' }] }] });
        return Response.json({ choices: [{ message: { content: '' } }] });
      }

      if (provider === 'google') {
        return Response.json({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] });
      }
      if (provider === 'anthropic') {
        return Response.json({ content: [{ type: 'text', text: 'ok' }] });
      }
      if (provider === 'openai' && url.pathname.endsWith('/embeddings')) {
        return Response.json({ data: [{ embedding: [0.1, 0.2, 0.3] }] });
      }
      if (provider === 'openai') {
        return Response.json({ output_text: 'ok', output: [{ content: [{ type: 'output_text', text: 'ok' }] }] });
      }
      if (provider === 'voyage') {
        return Response.json({ data: [{ embedding: [0.5, -0.5] }] });
      }
      if (provider === 'openrouter') {
        if (mode === 'wrong_or_provider') {
          return Response.json({ provider: 'Google Vertex', service_tier: 'default', choices: [{ message: { content: 'ok' } }] });
        }
        if (mode === 'wrong_or_tier') {
          return Response.json({ provider: 'Google AI Studio', service_tier: 'flex', choices: [{ message: { content: 'ok' } }] });
        }
        const reqBody = (state.lastBody.openrouter ?? {}) as { model?: string };
        const served = reqBody.model === 'deepseek/deepseek-v4.1-flash-1017'
          ? 'DeepSeek'
          : reqBody.model === 'particle-ai/particle-1'
            ? 'Particle AI'
            : 'Google AI Studio';
        if (url.pathname.endsWith('/v1/messages')) {
          return Response.json({ provider: served, content: [{ type: 'text', text: 'ok' }] });
        }
        return Response.json({ provider: served, service_tier: 'default', choices: [{ message: { content: 'ok' } }] });
      }
      return Response.json({ choices: [{ message: { content: 'ok' } }] });
    },
  });

  afterAll(() => server.stop(true));

  function baseUrls(): Partial<Record<ApiPreflightProvider, string>> {
    const base = `http://127.0.0.1:${server.port}`;
    return {
      google: `${base}/google`,
      anthropic: `${base}/anthropic`,
      openai: `${base}/openai`,
      openrouter: `${base}/openrouter`,
      xai: `${base}/xai`,
      particle: `${base}/particle`,
      voyage: `${base}/voyage`,
    };
  }

  function mockEnv(): Record<string, string> {
    return {
      GEMINI_API_KEY: synthToken(['mock', '-google-', 'canary-', '998877665544']),
      ANTHROPIC_API_KEY: synthToken(['mock', '-anthro-', 'canary-', '112233445566']),
      OPENAI_API_KEY: synthToken(['mock', '-openai-', 'canary-', '665544332211']),
      OPENROUTER_API_KEY: synthToken(['mock', '-router-', 'canary-', '443322110099']),
      XAI_API_KEY: synthToken(['mock', '-xai-', 'canary-', '778899001122']),
      PARTICLE_API_KEY: synthToken(['mock', '-part-', 'canary-', '556677889900']),
      VOYAGE_API_KEY: synthToken(['mock', '-voyage-', 'canary-', '334455667788']),
    };
  }

  test('passes all 7 provider families with valid HTTP 200 non-empty replies and exactly 1 HTTP call per provider', async () => {
    state.mode = {};
    state.calls = {};
    const env = mockEnv();
    const targets = resolveApiPreflightTargets({
      models: [
        'google:gemini-4-neon',
        'google:gemini-2.5-flash',
        'anthropic:claude-opus-5-5',
        'openai:gpt-6.2-sol',
        'openrouter:deepseek/deepseek-v4.1-flash-1017',
        'xai:grok-4.7',
        'particle:particle-1',
        'voyage:voyage-3-lite',
      ],
    });
    const report = await runApiPreflight({
      targets,
      env,
      baseUrls: baseUrls(),
    });
    const parsed = ApiPreflightReportSchema.parse(report);
    expect(parsed.schema).toBe(EVAL_API_PREFLIGHT_SCHEMA);
    expect(parsed.verdict).toBe('pass');
    expect(parsed.summary.total).toBe(7);
    expect(parsed.summary.passed).toBe(7);
    expect(parsed.summary.failed).toBe(0);
    for (const p of ['google', 'anthropic', 'openai', 'openrouter', 'xai', 'particle', 'voyage']) {
      expect(state.calls[p]).toBe(1);
    }
    const serialized = JSON.stringify(parsed);
    for (const val of Object.values(env)) {
      expect(serialized).not.toContain(val);
      expect(serialized).not.toContain(val.slice(0, 8));
      expect(serialized).not.toContain(val.slice(-8));
    }
  });

  const STATUS_CASES: ReadonlyArray<{ mode: MockMode; code: ApiPreflightCode }> = [
    { mode: '401', code: 'API-PREFLIGHT-AUTH-401' },
    { mode: '402', code: 'API-PREFLIGHT-QUOTA-402' },
    { mode: '403', code: 'API-PREFLIGHT-FORBIDDEN-403' },
    { mode: '429', code: 'API-PREFLIGHT-RATE-OR-QUOTA-429' },
    { mode: '500', code: 'API-PREFLIGHT-SERVER-5XX' },
    { mode: 'empty200', code: 'API-PREFLIGHT-EMPTY-200' },
  ];

  for (const { mode: statusMode, code: expectedCode } of STATUS_CASES) {
    test(`fails closed on ${statusMode} across Google, Anthropic, OpenAI, and OpenRouter`, async () => {
      state.mode = {
        google: statusMode,
        anthropic: statusMode,
        openai: statusMode,
        openrouter: statusMode,
      };
      state.calls = {};
      const report = await runApiPreflight({
        targets: resolveApiPreflightTargets({
          models: [
            'google:gemini-4-neon',
            'anthropic:claude-opus-5-5',
            'openai:gpt-6.2-sol',
            'openrouter:google/gemini-4-carbon',
          ],
        }),
        env: mockEnv(),
        baseUrls: baseUrls(),
      });
      expect(report.verdict).toBe('fail');
      expect(report.summary.passed).toBe(0);
      expect(report.summary.failed).toBe(4);
      for (const r of report.probes) {
        expect(r.ok).toBe(false);
        expect(r.code).toBe(expectedCode);
      }
    });
  }

  test('fails closed on missing environment variable with 0 HTTP requests', async () => {
    state.mode = {};
    state.calls = {};
    const report = await runApiPreflight({
      targets: resolveApiPreflightTargets({
        models: ['google:gemini-4-neon', 'anthropic:claude-opus-5-5'],
      }),
      env: { GEMINI_API_KEY: mockEnv().GEMINI_API_KEY! },
      baseUrls: baseUrls(),
    });
    expect(report.verdict).toBe('fail');
    expect(report.summary.passed).toBe(1);
    expect(report.summary.failed).toBe(1);
    const anth = report.probes.find((r) => r.provider === 'anthropic');
    expect(anth?.code).toBe('API-PREFLIGHT-MISSING-KEY');
    expect(state.calls.anthropic ?? 0).toBe(0);
    expect(state.calls.google).toBe(1);
  });

  test('fails closed on transport error (unreachable loopback port)', async () => {
    const report = await runApiPreflight({
      targets: resolveApiPreflightTargets({ models: ['openai:gpt-6.2-sol'] }),
      env: mockEnv(),
      baseUrls: { openai: 'http://127.0.0.1:1' },
      timeoutMs: 2_000,
    });
    expect(report.verdict).toBe('fail');
    expect(report.probes[0]!.code).toBe('API-PREFLIGHT-TRANSPORT-ERROR');
  });

  test('R60 zero-leak: strips echoed raw keys, URL-encoded keys, and substrings from error details, CLI output, and JSON receipts', async () => {
    state.mode = {
      google: 'echo_secret_401',
      anthropic: 'echo_secret_401',
      openai: 'echo_secret_401',
    };
    const secretGoogle = synthToken(['AIza', 'SyMockLeakCheck99112233445566778899']);
    const secretAnthro = synthToken(['sk-ant-', 'api03-MockLeakCheckAABBCCDDEEFF001122']);
    const secretOpenai = synthToken(['sk-proj-', 'MockLeakCheckZZYYXXWWVVUU99887766']);
    const outPath = join(freshDir('r60-leak'), 'api-preflight.json');

    const r = await runBunAsync(
      [
        API_CLI,
        '--models',
        'google:gemini-4-neon,anthropic:claude-opus-5-5,openai:gpt-6.2-sol',
        '--base-url',
        `google=http://127.0.0.1:${server.port}/google`,
        '--base-url',
        `anthropic=http://127.0.0.1:${server.port}/anthropic`,
        '--base-url',
        `openai=http://127.0.0.1:${server.port}/openai`,
        '--json',
        '--out',
        outPath,
      ],
      {
        GEMINI_API_KEY: secretGoogle,
        ANTHROPIC_API_KEY: secretAnthro,
        OPENAI_API_KEY: secretOpenai,
      },
    );
    expect(r.status).toBe(1);
    const combined = r.stdout + '\n' + r.stderr + '\n' + readFileSync(outPath, 'utf8');
    for (const secret of [secretGoogle, secretAnthro, secretOpenai]) {
      expect(combined).not.toContain(secret);
      expect(combined).not.toContain(encodeURIComponent(secret));
      const tail = secret.slice(-16);
      expect(combined).not.toContain(tail.slice(0, 8));
      expect(combined).not.toContain(tail.slice(8));
    }
    expect(combined).toContain('[REDACTED]');
    const direct = redactProviderText(
      `bad token ${secretOpenai} prefix=${secretOpenai.slice(0, 14)}`,
      { OPENAI_API_KEY: secretOpenai },
    );
    expect(direct).not.toContain('MockLeak');
    expect(direct).toContain('[REDACTED]');
  });

  test('OpenRouter probe enforces endpoint pin, max_price, service_tier, and rejects unpinned or off-endpoint responses', async () => {
    state.mode = {};
    state.calls = {};
    state.lastBody = {};
    const env = mockEnv();

    // 1. Pinned OpenRouter model sends provider.only, allow_fallbacks: false, max_price, service_tier
    const okRep = await runApiPreflight({
      targets: resolveApiPreflightTargets({ models: ['openrouter:google/gemini-4-carbon'] }),
      env,
      baseUrls: baseUrls(),
    });
    expect(okRep.verdict).toBe('pass');
    const sent = state.lastBody.openrouter as Record<string, unknown>;
    expect(sent.service_tier).toBe('default');
    const prov = sent.provider as { only?: string[]; allow_fallbacks?: boolean; max_price?: { prompt?: number; completion?: number } };
    expect(prov.only).toEqual(['google-ai-studio']);
    expect(prov.allow_fallbacks).toBe(false);
    expect(typeof prov.max_price?.prompt).toBe('number');
    expect(typeof prov.max_price?.completion).toBe('number');

    // 2. Unpinned OpenRouter model fails closed with 0 HTTP calls
    state.calls = {};
    const unpinned = await runApiPreflight({
      targets: resolveApiPreflightTargets({ models: ['openrouter:unpinned/fake-model'] }),
      env,
      baseUrls: baseUrls(),
    });
    expect(unpinned.verdict).toBe('fail');
    expect(unpinned.probes[0]!.code).toBe('API-PREFLIGHT-ENDPOINT-PIN');
    expect(state.calls.openrouter ?? 0).toBe(0);

    // 3. OpenRouter HTTP 200 served from wrong backend or wrong tier fails closed
    state.mode = { openrouter: 'wrong_or_provider' };
    const wrongProv = await runApiPreflight({
      targets: resolveApiPreflightTargets({ models: ['openrouter:google/gemini-4-carbon'] }),
      env,
      baseUrls: baseUrls(),
    });
    expect(wrongProv.verdict).toBe('fail');
    expect(wrongProv.probes[0]!.code).toBe('API-PREFLIGHT-ENDPOINT-MISMATCH');

    state.mode = { openrouter: 'wrong_or_tier' };
    const wrongTier = await runApiPreflight({
      targets: resolveApiPreflightTargets({ models: ['openrouter:google/gemini-4-carbon'] }),
      env,
      baseUrls: baseUrls(),
    });
    expect(wrongTier.verdict).toBe('fail');
    expect(wrongTier.probes[0]!.code).toBe('API-PREFLIGHT-ENDPOINT-MISMATCH');
  });

  test('paid live-URL probes reserve and settle spend through BudgetRun + installPaidRequestGuard into SQLite ledger', async () => {
    const ledgerDir = freshDir('metered-ledger');
    const ledgerPath = join(ledgerDir, 'preflight-api-ledger.sqlite');
    const report = await runApiPreflight({
      targets: resolveApiPreflightTargets({ models: ['anthropic:claude-opus-5-5', 'openrouter:google/gemini-4-carbon'] }),
      env: mockEnv(),
      ledgerPath,
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('anthropic.com')) {
          return Response.json({
            type: 'message',
            content: [{ type: 'text', text: 'ok' }],
            usage: { input_tokens: 12, output_tokens: 2 },
          });
        }
        return Response.json({
          provider: 'Google AI Studio',
          service_tier: 'default',
          choices: [{ message: { content: 'ok' } }],
          usage: { prompt_tokens: 12, completion_tokens: 2 },
        });
      }) as unknown as typeof fetch,
    });
    expect(report.verdict).toBe('pass');
    expect(report.ledger.path).toBe(ledgerPath);
    expect(report.ledger.lease_usd).toBeGreaterThan(0);
    expect(report.ledger.spent_usd).toBeGreaterThan(0);
    expect(existsSync(ledgerPath)).toBe(true);
  });

  test('CLI rejects non-loopback --base-url and rejects any unknown/skip flags fail-closed (exit 2)', () => {
    const rRemote = runBun([
      API_CLI,
      '--models',
      'openai:gpt-6.2-sol',
      '--base-url',
      'openai=https://example.com',
    ]);
    expect(rRemote.status).toBe(2);
    expect(rRemote.stderr).toContain('loopback');

    const rSkip = runBun([API_CLI, '--models', 'openai:gpt-6.2-sol', '--skip-api-preflight']);
    expect(rSkip.status).toBe(2);
    expect(rSkip.stderr).toContain('unknown argument');
  });
});

// ====================================================================================================================
// 3. Shared fail-closed gate orchestrator (runner/preflight/gates.ts)
// ====================================================================================================================

describe('runner/preflight/gates: HE-EVAL-001 and HE-EVAL-002 fail-closed enforcement', () => {
  test('enforceSelftestGate throws HE-EVAL-001 when selftest fails and writes receipt', async () => {
    const outPath = join(freshDir('gate-selftest'), 'preflight-selftest.json');
    let err: unknown;
    try {
      await enforceSelftestGate({
        outPath,
        selftestFn: async () => ({
          schema: 'eval-selftest/1',
          checked_at: new Date().toISOString(),
          verdict: 'fail',
          suites: ['proxy-reservation'],
          summary: {
            total: 1,
            passed: 0,
            failed: 1,
            clean_baselines_passed: 0,
            clean_baselines_total: 0,
            mutations_caught: 0,
            mutations_total: 1,
          },
          cases: [
            {
              id: 'proxy-reservation.oversized-reservation',
              suite: 'proxy-reservation',
              kind: 'planted_mutation',
              description: 'oversized reservation test',
              expected: 'fail',
              observed: 'pass',
              ok: false,
              caught_codes: [],
              duration_ms: 1,
              detail: 'Planted mutation escaped detection',
            },
          ],
        }),
      });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(RunnerError);
    expect((err as RunnerError).code).toBe('HE-EVAL-001');
    expect(existsSync(outPath)).toBe(true);
  });

  test('enforcePreLaunchGates throws HE-EVAL-001 before calling api-preflight when selftest fails', async () => {
    let apiCalled = false;
    let err: unknown;
    try {
      await enforcePreLaunchGates({
        models: ['openai:gpt-6.2-sol'],
        selftestFn: async () => ({
          schema: 'eval-selftest/1',
          checked_at: new Date().toISOString(),
          verdict: 'fail',
          suites: ['decoy-checks'],
          summary: {
            total: 1,
            passed: 0,
            failed: 1,
            clean_baselines_passed: 0,
            clean_baselines_total: 0,
            mutations_caught: 0,
            mutations_total: 1,
          },
          cases: [
            {
              id: 'decoy-checks.clean-arm-skill-read',
              suite: 'decoy-checks',
              kind: 'planted_mutation',
              description: 'clean arm skill read test',
              expected: 'fail',
              observed: 'pass',
              ok: false,
              caught_codes: [],
              duration_ms: 1,
              detail: 'Escaped',
            },
          ],
        }),
        apiPreflightFn: async () => {
          apiCalled = true;
          throw new Error('should not run');
        },
      });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(RunnerError);
    expect((err as RunnerError).code).toBe('HE-EVAL-001');
    expect(apiCalled).toBe(false);
  });

  test('enforceApiPreflightGate throws HE-EVAL-002 on failed probe and writes redacted receipt', async () => {
    const outPath = join(freshDir('gate-api'), 'preflight-api.json');
    let err: unknown;
    try {
      await enforceApiPreflightGate({
        models: ['openai:gpt-6.2-sol'],
        env: {},
        outPath,
      });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(RunnerError);
    expect((err as RunnerError).code).toBe('HE-EVAL-002');
    expect(existsSync(outPath)).toBe(true);
    const receipt = ApiPreflightReportSchema.parse(JSON.parse(readFileSync(outPath, 'utf8')));
    expect(receipt.verdict).toBe('fail');
    expect(receipt.probes[0]!.code).toBe('API-PREFLIGHT-MISSING-KEY');
  });
});

// ====================================================================================================================
// 4. End-to-end entrypoint enforcement (runner/run.ts, launch-preflight.ts, Ubicloud run-shard.sh & fanout.sh, week.ts, vm-run.sh)
// ====================================================================================================================

describe('end-to-end fail-closed gate enforcement across runner, launch-preflight, Ubicloud, and Harbor', () => {
  test('runner/run.ts preflight and run both fail closed with HE-EVAL-002 when required provider key is missing or 402', async () => {
    const dir = freshDir('runner-gate');
    const manifestPath = join(dir, 'manifest.json');
    const ledgerPath = join(dir, 'ledger.sqlite');
    const mock402 = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch() {
        return new Response(JSON.stringify({ error: { message: 'out of credits' } }), { status: 402 });
      },
    });
    try {
      writeFileSync(
        manifestPath,
        JSON.stringify({
          schema_version: 2,
          run_id: 'gate-test-run',
          created_at: '2026-12-08T00:00:00Z',
          prereg_path: 'preregistrations/test.yaml',
          prereg_sha256: 'a'.repeat(64),
          git_commit: 'b'.repeat(40),
          cells: [
            {
              id: 'live-cell',
              harness: 'claude-code',
              harness_mode: 'live',
              model: 'anthropic:claude-opus-5-5',
              gbrain: false,
              gstack: false,
              tasks: [],
              repetitions: 1,
            },
          ],
          trials: [],
        }),
      );

      const pre = await runBunAsync(
        [
          RUN_CLI,
          'preflight',
          '--manifest',
          manifestPath,
          '--api-preflight-url',
          `anthropic=http://127.0.0.1:${mock402.port}`,
        ],
        { ANTHROPIC_API_KEY: synthToken(['mock', '-anthro-', '402-test-key']) },
      );
      expect(pre.status).not.toBe(0);
      expect(pre.stderr).toContain('HE-EVAL-002');
      expect(existsSync(join(dir, 'preflight-selftest.json'))).toBe(true);
      expect(existsSync(join(dir, 'preflight-api.json'))).toBe(true);

      const run = await runBunAsync([
        RUN_CLI,
        'run',
        '--manifest',
        manifestPath,
        '--ledger',
        ledgerPath,
        '--lease-usd',
        '1',
      ]);
      expect(run.status).not.toBe(0);
      expect(run.stderr).toContain('HE-EVAL-002');
      expect(existsSync(join(dir, 'trials.jsonl'))).toBe(false);

      // --harness-mode scripted overrides a live-cell manifest: selftest still runs, live API probe is skipped (no HE-EVAL-002)
      const preScripted = await runBunAsync([
        RUN_CLI,
        'preflight',
        '--manifest',
        manifestPath,
        '--harness-mode',
        'scripted',
      ]);
      expect(preScripted.stderr).not.toContain('HE-EVAL-002');
      expect(preScripted.stdout).toContain('PREFLIGHT: selftest pass');
      expect(preScripted.stdout).toContain('PREFLIGHT: api-preflight skipped (scripted_mode)');

      const runScripted = await runBunAsync([
        RUN_CLI,
        'run',
        '--manifest',
        manifestPath,
        '--harness-mode',
        'scripted',
        '--ledger',
        ledgerPath,
        '--lease-usd',
        '1',
      ]);
      expect(runScripted.stderr).not.toContain('HE-EVAL-002');
      expect(runScripted.stdout).toContain('PREFLIGHT: selftest pass');
      expect(runScripted.stdout).toContain('PREFLIGHT: api-preflight skipped (scripted_mode)');
    } finally {
      mock402.stop(true);
    }
  });

  test('scripts/launch-preflight.ts refuses with HE-EVAL-001 when selftest fails even if override is supplied', async () => {
    const dir = freshDir('launch-preflight-gate');
    const folder = join(dir, 'plan');
    const pilot = join(dir, 'pilot');
    mkdirSync(folder, { recursive: true });
    mkdirSync(pilot, { recursive: true });
    writeFileSync(
      join(folder, 'prereg-harbor-s0.json'),
      JSON.stringify({
        schema: 'frontier-harbor/1',
        run_id: 'lp-selftest-gate',
        concurrency: 1,
        cells: [{ id: 'c1', model: 'anthropic:claude-opus-5-5', attempts: 1, tasks: { from: 0, to: 5 } }],
        shards: [{ name: 's0', cells: ['c1'], lease_usd: 50 }],
      }),
    );
    writeFileSync(join(folder, 'PREREGISTRATION.md'), '## Cost projection\n\n- Spend stop: $500\n');
    writeFileSync(
      join(pilot, 'trials.jsonl'),
      Array.from({ length: 3 }, (_, i) =>
        JSON.stringify({ cell: 'c1', termination: 'completed', wall_ms: 1000, usage: { usd: 0.1 }, trial_id: `c1/${i}` }),
      ).join('\n') + '\n',
    );
    const ledger = join(dir, 'pilot.sqlite');
    const lease = BudgetRun.openLease({ runId: 'pilot', leaseUsd: 50, ledgerPath: ledger });
    lease.settle(lease.reserve(2, 'anthropic:claude-opus-5-5 chat'), { usd: 0.5, input_tokens: 1, output_tokens: 1 });

    let probeCalled = false;
    let err: unknown;
    try {
      await runLaunchPreflight({
        folder,
        manifest: null,
        shard: null,
        cells: ['c1'],
        leaseUsd: 50,
        dest: join(dir, 'dest'),
        ledgers: [ledger],
        pilot: [pilot],
        results: [],
        planFiles: [],
        map: {},
        stop: null,
        own: null,
        also: [],
        override: { reason: 'operator override attempt', by: 'TEST-1' },
        selftestFn: async () => ({
          schema: 'eval-selftest/1',
          checked_at: new Date().toISOString(),
          verdict: 'fail',
          suites: ['shard-cap-stop'],
          summary: {
            total: 1,
            passed: 0,
            failed: 1,
            clean_baselines_passed: 0,
            clean_baselines_total: 0,
            mutations_caught: 0,
            mutations_total: 1,
          },
          cases: [
            {
              id: 'shard-cap-stop.lease-refused-misclassified',
              suite: 'shard-cap-stop',
              kind: 'planted_mutation',
              description: 'lease refused test',
              expected: 'fail',
              observed: 'pass',
              ok: false,
              caught_codes: [],
              duration_ms: 1,
              detail: 'Escaped',
            },
          ],
        }),
        probe: {
          env: { ANTHROPIC_API_KEY: synthToken(['mock', '-anthro-', 'lp-key']) },
          fetchImpl: (async () => {
            probeCalled = true;
            return new Response('{}', { status: 200 });
          }) as unknown as typeof fetch,
          sleep: async () => {},
        },
      });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(RunnerError);
    expect((err as RunnerError).code).toBe('HE-EVAL-001');
    expect(probeCalled).toBe(false);
  });

  test('scripts/ubicloud/run-shard.sh refuses BEFORE booting any Ubicloud VM when selftest or api-preflight fails', () => {
    const repoDir = freshDir('ubicloud-run-shard-gate');
    const dest = join(repoDir, 'out-shard');
    const vmLog = join(repoDir, 'vm-boot-log.txt');

    mkdirSync(join(repoDir, 'scripts', 'ubicloud'), { recursive: true });
    mkdirSync(join(repoDir, 'scripts', 'eval-rigor'), { recursive: true });
    mkdirSync(join(repoDir, 'preregistrations'), { recursive: true });
    writeFileSync(join(repoDir, 'package.json'), JSON.stringify({ name: 'gate-test' }));
    writeFileSync(
      join(repoDir, 'scripts', 'ubicloud', 'run-shard.sh'),
      readFileSync(join(ROOT, 'scripts', 'ubicloud', 'run-shard.sh'), 'utf8'),
    );
    chmodSync(join(repoDir, 'scripts', 'ubicloud', 'run-shard.sh'), 0o755);
    writeFileSync(
      join(repoDir, 'scripts', 'ubicloud', 'provider-keys.sh'),
      readFileSync(join(ROOT, 'scripts', 'ubicloud', 'provider-keys.sh'), 'utf8'),
    );

    const stubRunner = join(repoDir, 'scripts', 'ubicloud', 'ubi-runner.sh');
    writeFileSync(stubRunner, `#!/usr/bin/env bash\necho "CALLED $*" >> "${vmLog}"\nexit 99\n`);
    chmodSync(stubRunner, 0o755);

    writeFileSync(
      join(repoDir, 'preregistrations', 'sample.json'),
      JSON.stringify({
        run_id: 'sample-gate-run',
        cells: [{ id: 'c1', harness: 'claude-code', model: 'anthropic:claude-opus-5-5', tasks: [] }],
      }),
    );

    const selftestStub = join(repoDir, 'scripts', 'eval-rigor', 'selftest.ts');
    writeFileSync(selftestStub, 'process.exit(1);\n');
    writeFileSync(join(repoDir, 'scripts', 'eval-rigor', 'api-preflight.ts'), 'process.exit(0);\n');

    const git = (args: string[]) =>
      spawnSync('git', args, {
        cwd: repoDir,
        env: cleanEnv({
          GIT_AUTHOR_NAME: 'Test',
          GIT_AUTHOR_EMAIL: 'test@example.com',
          GIT_COMMITTER_NAME: 'Test',
          GIT_COMMITTER_EMAIL: 'test@example.com',
        }),
        encoding: 'utf8',
      });
    expect(git(['init', '-b', 'main']).status).toBe(0);
    expect(git(['add', '.']).status).toBe(0);
    expect(git(['commit', '-m', 'init']).status).toBe(0);
    const commit = git(['rev-parse', 'HEAD']).stdout.trim();

    const commonArgs = [
      join(repoDir, 'scripts', 'ubicloud', 'run-shard.sh'),
      '--commit',
      commit,
      '--prereg',
      'preregistrations/sample.json',
      '--name',
      's1',
      '--cells',
      'c1',
      '--lease-usd',
      '5',
      '--dest',
      dest,
    ];

    const mockAnthro = synthToken(['mock', '-anthro-', 'run-shard-key']);
    const rSelftest = spawnSync('bash', commonArgs, {
      cwd: repoDir,
      env: cleanEnv({ UBICLOUD_API_KEY: 'stub', UBI_OWNER: 'TEST-1', ANTHROPIC_API_KEY: mockAnthro }),
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(rSelftest.status).toBe(2);
    expect(rSelftest.stderr).toContain('HE-EVAL-001');
    expect(existsSync(vmLog)).toBe(false);

    writeFileSync(selftestStub, 'process.exit(0);\n');
    writeFileSync(join(repoDir, 'scripts', 'eval-rigor', 'api-preflight.ts'), 'process.exit(1);\n');
    const rApi = spawnSync('bash', commonArgs, {
      cwd: repoDir,
      env: cleanEnv({ UBICLOUD_API_KEY: 'stub', UBI_OWNER: 'TEST-1', ANTHROPIC_API_KEY: mockAnthro }),
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(rApi.status).toBe(2);
    expect(rApi.stderr).toContain('HE-EVAL-002');
    expect(existsSync(vmLog)).toBe(false);
  });

  test('scripts/ubicloud/fanout.sh refuses BEFORE launching any shard/VM when selftest fails or launch-preflight receipt has failed selftest', () => {
    const repoDir = freshDir('ubicloud-fanout-gate');
    const dest = join(repoDir, 'fanout-out');
    const launchLog = join(repoDir, 'shard-launch-log.txt');
    mkdirSync(join(repoDir, 'scripts', 'ubicloud'), { recursive: true });
    mkdirSync(join(repoDir, 'scripts', 'eval-rigor'), { recursive: true });
    mkdirSync(dest, { recursive: true });
    writeFileSync(join(repoDir, 'package.json'), JSON.stringify({ name: 'fanout-gate-test' }));
    writeFileSync(
      join(repoDir, 'scripts', 'ubicloud', 'fanout.sh'),
      readFileSync(join(ROOT, 'scripts', 'ubicloud', 'fanout.sh'), 'utf8'),
    );
    chmodSync(join(repoDir, 'scripts', 'ubicloud', 'fanout.sh'), 0o755);

    const stubShard = join(repoDir, 'scripts', 'ubicloud', 'run-shard.sh');
    writeFileSync(stubShard, `#!/usr/bin/env bash\necho "SHARD $*" >> "${launchLog}"\nexit 99\n`);
    chmodSync(stubShard, 0o755);

    const stubUbi = join(repoDir, 'scripts', 'ubicloud', 'ubi-runner.sh');
    writeFileSync(stubUbi, `#!/usr/bin/env bash\necho "UBI $*" >> "${launchLog}"\nexit 99\n`);
    chmodSync(stubUbi, 0o755);

    writeFileSync(join(repoDir, 'prereg.json'), JSON.stringify({ run_id: 'fanout-gate-run', cells: [] }));
    writeFileSync(join(repoDir, 'scripts', 'eval-rigor', 'selftest.ts'), 'process.exit(1);\n');
    const git = (args: string[]) =>
      spawnSync('git', args, {
        cwd: repoDir,
        env: cleanEnv({
          GIT_AUTHOR_NAME: 'Test',
          GIT_AUTHOR_EMAIL: 'test@example.com',
          GIT_COMMITTER_NAME: 'Test',
          GIT_COMMITTER_EMAIL: 'test@example.com',
        }),
        encoding: 'utf8',
      });
    expect(git(['init', '-b', 'main']).status).toBe(0);
    expect(git(['add', '.']).status).toBe(0);
    expect(git(['commit', '-m', 'init']).status).toBe(0);
    const commit = git(['rev-parse', 'HEAD']).stdout.trim();

    const planPath = join(repoDir, 'plan.json');
    writeFileSync(
      planPath,
      JSON.stringify({
        commit,
        prereg: 'prereg.json',
        dest,
        size: 'standard-4',
        shards: [{ name: 's1', cells: 'c1', lease_usd: 5 }],
      }),
    );

    const shardDest = join(dest, 's1');
    mkdirSync(shardDest, { recursive: true });
    writeFileSync(
      join(shardDest, 'launch-preflight.json'),
      JSON.stringify({
        schema: 'launch-preflight/1',
        at: new Date().toISOString(),
        commit,
        run_id: 'fanout-gate-run',
        verdict: 'pass',
        selftest: { verdict: 'pass' },
        shard: { name: 's1', cells: ['c1'], lease_usd: 5 },
      }),
    );
    const rSelftest = spawnSync('bash', [join(repoDir, 'scripts', 'ubicloud', 'fanout.sh'), '--manifest', planPath], {
      cwd: repoDir,
      env: cleanEnv({ UBI_OWNER: 'TEST-1' }),
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(rSelftest.status).toBe(2);
    expect(rSelftest.stderr).toContain('HE-EVAL-001');
    expect(existsSync(launchLog)).toBe(false);

    writeFileSync(join(repoDir, 'scripts', 'eval-rigor', 'selftest.ts'), 'process.exit(0);\n');
    writeFileSync(
      join(shardDest, 'launch-preflight.json'),
      JSON.stringify({
        schema: 'launch-preflight/1',
        at: new Date().toISOString(),
        commit,
        run_id: 'fanout-gate-run',
        verdict: 'pass',
        selftest: { verdict: 'fail' },
        shard: { name: 's1', cells: ['c1'], lease_usd: 5 },
      }),
    );
    const rReceipt = spawnSync('bash', [join(repoDir, 'scripts', 'ubicloud', 'fanout.sh'), '--manifest', planPath], {
      cwd: repoDir,
      env: cleanEnv({ UBI_OWNER: 'TEST-1' }),
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(rReceipt.status).toBe(2);
    expect(rReceipt.stderr).toContain('selftest verdict');
    expect(existsSync(launchLog)).toBe(false);
  });

  test('scripts/frontier-harbor/week.ts fails closed with HE-EVAL-002 before checking Harbor when required provider key is missing', () => {
    const dir = freshDir('week-gate');
    const winDir = join(dir, 'w');
    const outDir = join(dir, 'root');
    mkdirSync(join(winDir, 'bundles'), { recursive: true });
    mkdirSync(join(winDir, 'environment'), { recursive: true });
    mkdirSync(join(winDir, 'tickets'), { recursive: true });
    mkdirSync(join(winDir, 'tests', 'hidden'), { recursive: true });
    writeFileSync(join(winDir, 'environment', 'Dockerfile'), 'FROM scratch\n');
    writeFileSync(join(winDir, 'bundles', 'b1.bundle'), '');
    writeFileSync(join(winDir, 'tickets', 't1.md'), 'Fix ticket 1.\n');
    writeFileSync(join(winDir, 'tests', 'test.sh'), '#!/usr/bin/env bash\nexit 0\n');
    writeFileSync(join(winDir, 'tests', 'hidden', 'h1.py'), '');
    writeFileSync(
      join(winDir, 'window.json'),
      JSON.stringify({
        window: 'win',
        repo: 'repo',
        url: 'https://example.com/r.git',
        licence: 'MIT',
        kind: 'test',
        workdir: '/work/repo',
        image: { recipe: 'environment/Dockerfile' },
        install: 'true',
        tickets: [
          {
            k: 1,
            ticket_id: 'win-t1',
            base_commit: 'f'.repeat(40),
            merge_commit: '1'.repeat(40),
            bundle: 'bundles/b1.bundle',
            instruction_ref: 'tickets/t1.md',
            hidden_test_files: ['hidden/h1.py'],
            f2p: ['t::x'],
            p2p_cmd: 'pytest',
          },
        ],
      }),
    );
    const preregPath = join(dir, 'prereg.json');
    writeFileSync(
      preregPath,
      JSON.stringify({
        schema: 'frontier-harbor-week/1',
        run_id: 'wk-gate-test',
        pin: WEEK_PIN,
        windows: [{ id: 'win', dir: winDir }],
        runs_per_window: 1,
        cells: [{ id: 'cc-plain', harness: 'claude-code', model: 'anthropic:claude-opus-5-5', arm: 'plain' }],
        lease_usd_per_week_run: 10,
        cap_usd: 100,
        reserve_usd: 10,
        agent_timeout_sec: 3600,
        verifier_timeout_sec: 900,
        shards: [{ name: 's1', week_runs: ['cc-plain/win/r1'] }],
      }),
    );

    const r = runBun([
      WEEK_CLI,
      'run',
      '--prereg',
      preregPath,
      '--shard',
      's1',
      '--root',
      outDir,
      '--harbor-venv',
      join(dir, 'no-such-venv'),
      '--uncounted',
      'gate-test',
    ]);
    expect(r.status).toBe(3);
    expect(r.stderr).toContain('HE-EVAL-002');
    expect(r.stderr).not.toContain('HE-WEEK-001');
    expect(existsSync(join(outDir, 'wk-gate-test', 'shards', 's1', 'preflight-selftest.json'))).toBe(true);
    expect(existsSync(join(outDir, 'wk-gate-test', 'shards', 's1', 'preflight-api.json'))).toBe(true);
  });

  test('scripts/frontier-harbor/vm-run.sh wires both selftest.ts and api-preflight.ts fail-closed before launching Harbor', () => {
    const vmRun = readFileSync(join(ROOT, 'scripts', 'frontier-harbor', 'vm-run.sh'), 'utf8');
    const selftestIdx = vmRun.indexOf('bun scripts/eval-rigor/selftest.ts');
    const apiIdx = vmRun.indexOf('bun scripts/eval-rigor/api-preflight.ts');
    const harborIdx = vmRun.indexOf('run_scrubbed setsid bun');
    expect(selftestIdx).toBeGreaterThan(-1);
    expect(apiIdx).toBeGreaterThan(selftestIdx);
    expect(harborIdx).toBeGreaterThan(apiIdx);
    expect(vmRun).toContain('HE-EVAL-001');
    expect(vmRun).toContain('HE-EVAL-002');
    expect(vmRun).not.toContain('--skip-api-preflight');
    expect(vmRun).not.toContain('--skip-selftest');
  });
});
