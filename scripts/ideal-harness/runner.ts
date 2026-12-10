#!/usr/bin/env bun
/**
 * Fail-closed Stage-0 factorial ablation runner for the composable Ideal Harness on Pi 1.5.0.
 *
 * Security & methodology invariants:
 *   - Runs keyless planted-bug selftest first (R152).
 *   - Runs 1-call live API preflight first on live runs (R152).
 *   - Routes every model request through runner/proxy/metering-proxy.ts in strict lease mode
 *     backed by runner/ledger/budget-ledger.ts with a hard USD cap (default $25.00).
 *   - Runs Pi 1.5.0 inside isolated Docker containers on an --internal network (enable_icc=false):
 *     zero outbound internet, zero DNS, zero inter-container traffic, zero real API keys in container,
 *     zero host skill/drive mounts, .git stripped from every workspace.
 *   - Mounts local offline garrytan/gskills read-only ONLY when flags.gskills === true.
 *   - Reconciles proxy usage log against SQLite ledger to $0.000000 on exit.
 */

import { randomBytes, randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { closeRun, ledgerStatus, verifyLedger } from '../../runner/ledger/budget-ledger.ts';
import { canonicalLookup } from '../../runner/pricing/model-pricing.ts';
import {
  KEY_ENV,
  ProxyControl,
  startLeaseProxy,
  type MeteringProxy,
  type ProviderName,
  type UsageLine,
} from '../../runner/proxy/metering-proxy.ts';
import { ensureInternalNetwork } from '../../runner/trial/docker.ts';
import { isCapRefusal } from '../../runner/trial/proxy.ts';
import { runApiPreflight, type ApiPreflightTarget } from '../eval-rigor/api-preflight.ts';
import { aggregateExposureEvents, readExposureLog } from './exposure.ts';
import { runIdealHarnessSelftest } from './selftest.ts';
import { STAGE0_TASKS, type IdealTaskSpec, type TaskGradeResult } from './tasks.ts';
import {
  ARM_PRESETS,
  flagsToArmLabel,
  flagsToCliArgs,
  type ArmPresetName,
  type ExposureSummary,
  type IdealHarnessFlags,
} from './types.ts';

export const REPO_ROOT = resolve(import.meta.dir, '../..');
export const DEFAULT_PI_IMAGE = 'harness-eval/pi:dev';
export const DEFAULT_STAGE0_CAP_USD = 25.0;
export const DEFAULT_STAGE0_MODELS = ['anthropic:claude-opus-5-5', 'google:gemini-4-neon'] as const;
export const DEFAULT_STAGE0_ARMS: readonly ArmPresetName[] = ['plain', 'folding', 'memory-review', 'full-stack'];

export interface TrialUsageSummary {
  requests: number;
  refused: number;
  cap_refused: number;
  failed: number;
  usd: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  max_input_tokens: number;
}

export interface SessionRunResult {
  session: 1 | 2;
  session_id: string;
  exit_code: number;
  timed_out: boolean;
  wall_ms: number;
  stop_reason: string | null;
  error_detail: string | null;
}

export interface Stage0TrialRecord {
  trial_id: string;
  model: string;
  arm: ArmPresetName;
  arm_label: string;
  flags: IdealHarnessFlags;
  task_id: string;
  has_unwritten_promise: boolean;
  sessions: SessionRunResult[];
  grade: TaskGradeResult;
  exposure: ExposureSummary;
  usage: TrialUsageSummary;
  wall_ms: number;
  status: 'ok' | 'cap_stopped' | 'error';
  error?: string;
}

export interface ArmAggregate {
  model: string;
  arm: ArmPresetName;
  arm_label: string;
  n: number;
  solved: number;
  solve_rate: number;
  wilson_ci_95: [number, number];
  mean_check_score: number;
  total_usd: number;
  mean_usd_per_trial: number;
  cost_per_solved_usd: number | null;
  mean_input_tokens: number;
  mean_output_tokens: number;
  mean_cache_read_tokens: number;
  mean_wall_ms: number;
  cap_stops: number;
  exposure_rates: {
    folding_triggered: number;
    unfold_called: number;
    budget_warning_triggered: number;
    context_compact_called: number;
    gskills_resolved: number;
    notes_read: number;
    notes_updated: number;
    lean_review_ran: number;
  };
}

export interface InteractionDiagnostic {
  model: string;
  plain_solve_rate: number;
  folding_solve_rate: number;
  memory_review_solve_rate: number;
  full_stack_solve_rate: number;
  delta_folding: number;
  delta_memory_review: number;
  expected_additive_solve_rate: number;
  interaction_solve_delta: number;
  full_beats_plain: boolean;
  full_beats_or_ties_each_layer: boolean;
  cost_per_solve_plain: number | null;
  cost_per_solve_folding: number | null;
  cost_per_solve_memory_review: number | null;
  cost_per_solve_full_stack: number | null;
  cost_ratio_full_vs_mr: number | null;
  cost_ratio_folding_vs_plain: number | null;
  collision_tasks: Array<{
    task_id: string;
    full_passed: boolean;
    mr_passed: boolean;
    folding_passed: boolean;
    plain_passed: boolean;
    full_failed_checks: string[];
  }>;
}

export interface Stage0RunSummary {
  run_id: string;
  started_at: string;
  ended_at: string;
  cap_usd: number;
  models: string[];
  arms: ArmPresetName[];
  task_ids: string[];
  mock: boolean;
  reconciliation: {
    ledger_ok: boolean;
    ledger_problems: string[];
    proxy_usage_usd: number;
    ledger_committed_usd: number;
    preflight_usd: number;
    diff_usd: number;
    reconciled_exact: boolean;
  };
  arm_aggregates: ArmAggregate[];
  pooled_aggregates: ArmAggregate[];
  interactions: InteractionDiagnostic[];
  stage0_gates: {
    plain_headroom_pass: boolean;
    plain_pooled_solve_rate: number;
    exposure_pass: boolean;
    exposure_details: Record<string, number>;
    zero_cross_contamination: boolean;
    ready_for_prereg: boolean;
  };
  trials: Stage0TrialRecord[];
}

export function wilsonInterval(k: number, n: number, z = 1.959963984540054): [number, number] {
  if (n <= 0) return [0, 0];
  const p = k / n;
  const denom = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p) + (z * z) / (4 * n)) / n)) / denom;
  return [
    Number(Math.max(0, center - half).toFixed(4)),
    Number(Math.min(1, center + half).toFixed(4)),
  ];
}

export function aggregateArmTrials(
  model: string,
  arm: ArmPresetName,
  trials: readonly Stage0TrialRecord[],
): ArmAggregate {
  const n = trials.length;
  const solved = trials.filter((t) => t.grade.passed).length;
  const solveRate = n > 0 ? solved / n : 0;
  const meanCheckScore = n > 0 ? trials.reduce((a, t) => a + t.grade.score, 0) / n : 0;
  const totalUsd = trials.reduce((a, t) => a + t.usage.usd, 0);
  const meanUsd = n > 0 ? totalUsd / n : 0;
  const costPerSolved = solved > 0 ? totalUsd / solved : null;
  const rate = (pred: (t: Stage0TrialRecord) => boolean) => (n > 0 ? Number((trials.filter(pred).length / n).toFixed(4)) : 0);

  return {
    model,
    arm,
    arm_label: flagsToArmLabel(ARM_PRESETS[arm]),
    n,
    solved,
    solve_rate: Number(solveRate.toFixed(4)),
    wilson_ci_95: wilsonInterval(solved, n),
    mean_check_score: Number(meanCheckScore.toFixed(4)),
    total_usd: Number(totalUsd.toFixed(6)),
    mean_usd_per_trial: Number(meanUsd.toFixed(6)),
    cost_per_solved_usd: costPerSolved !== null ? Number(costPerSolved.toFixed(6)) : null,
    mean_input_tokens: n > 0 ? Math.round(trials.reduce((a, t) => a + t.usage.input_tokens, 0) / n) : 0,
    mean_output_tokens: n > 0 ? Math.round(trials.reduce((a, t) => a + t.usage.output_tokens, 0) / n) : 0,
    mean_cache_read_tokens: n > 0 ? Math.round(trials.reduce((a, t) => a + t.usage.cache_read_tokens, 0) / n) : 0,
    mean_wall_ms: n > 0 ? Math.round(trials.reduce((a, t) => a + t.wall_ms, 0) / n) : 0,
    cap_stops: trials.filter((t) => t.status === 'cap_stopped' || t.usage.cap_refused > 0).length,
    exposure_rates: {
      folding_triggered: rate((t) => t.exposure.folding_triggered),
      unfold_called: rate((t) => t.exposure.unfold_called),
      budget_warning_triggered: rate((t) => t.exposure.budget_warning_triggered),
      context_compact_called: rate((t) => t.exposure.context_compact_called),
      gskills_resolved: rate((t) => t.exposure.gskills_resolved),
      notes_read: rate((t) => t.exposure.notes_read),
      notes_updated: rate((t) => t.exposure.notes_updated),
      lean_review_ran: rate((t) => t.exposure.lean_review_ran),
    },
  };
}

export function computeInteractionDiagnostic(
  model: string,
  trials: readonly Stage0TrialRecord[],
): InteractionDiagnostic {
  const byArm = (arm: ArmPresetName) => aggregateArmTrials(model, arm, trials.filter((t) => t.arm === arm));
  const plain = byArm('plain');
  const folding = byArm('folding');
  const mr = byArm('memory-review');
  const full = byArm('full-stack');

  const deltaF = Number((folding.solve_rate - plain.solve_rate).toFixed(4));
  const deltaMR = Number((mr.solve_rate - plain.solve_rate).toFixed(4));
  const expectedAdditive = Number(Math.min(1, Math.max(0, plain.solve_rate + deltaF + deltaMR)).toFixed(4));
  const interactionDelta = Number((full.solve_rate - expectedAdditive).toFixed(4));

  const taskIds = [...new Set(trials.map((t) => t.task_id))].sort();
  const collisionTasks: InteractionDiagnostic['collision_tasks'] = [];
  for (const tid of taskIds) {
    const get = (arm: ArmPresetName) => trials.find((t) => t.task_id === tid && t.arm === arm);
    const tFull = get('full-stack');
    const tMr = get('memory-review');
    const tF = get('folding');
    const tP = get('plain');
    if (tFull && !tFull.grade.passed && (tMr?.grade.passed || tF?.grade.passed || tP?.grade.passed)) {
      collisionTasks.push({
        task_id: tid,
        full_passed: false,
        mr_passed: Boolean(tMr?.grade.passed),
        folding_passed: Boolean(tF?.grade.passed),
        plain_passed: Boolean(tP?.grade.passed),
        full_failed_checks: tFull.grade.checks.filter((c) => !c.passed).map((c) => c.id),
      });
    }
  }

  return {
    model,
    plain_solve_rate: plain.solve_rate,
    folding_solve_rate: folding.solve_rate,
    memory_review_solve_rate: mr.solve_rate,
    full_stack_solve_rate: full.solve_rate,
    delta_folding: deltaF,
    delta_memory_review: deltaMR,
    expected_additive_solve_rate: expectedAdditive,
    interaction_solve_delta: interactionDelta,
    full_beats_plain: full.solve_rate > plain.solve_rate,
    full_beats_or_ties_each_layer:
      full.solve_rate >= folding.solve_rate && full.solve_rate >= mr.solve_rate,
    cost_per_solve_plain: plain.cost_per_solved_usd,
    cost_per_solve_folding: folding.cost_per_solved_usd,
    cost_per_solve_memory_review: mr.cost_per_solved_usd,
    cost_per_solve_full_stack: full.cost_per_solved_usd,
    cost_ratio_full_vs_mr:
      full.cost_per_solved_usd !== null && mr.cost_per_solved_usd !== null && mr.cost_per_solved_usd > 0
        ? Number((full.cost_per_solved_usd / mr.cost_per_solved_usd).toFixed(4))
        : null,
    cost_ratio_folding_vs_plain:
      folding.mean_usd_per_trial > 0 && plain.mean_usd_per_trial > 0
        ? Number((folding.mean_usd_per_trial / plain.mean_usd_per_trial).toFixed(4))
        : null,
    collision_tasks: collisionTasks,
  };
}

export function buildPiModelsJson(
  canonicalModel: string,
  proxyBaseUrl: string,
  maxTokens: number,
): { providerArg: string; modelArg: string; json: Record<string, unknown> } {
  const idx = canonicalModel.indexOf(':');
  const provider = canonicalModel.slice(0, idx);
  const modelName = canonicalModel.slice(idx + 1);

  if (provider === 'anthropic') {
    return {
      providerArg: 'anthropic',
      modelArg: modelName,
      json: {
        providers: {
          anthropic: {
            baseUrl: `${proxyBaseUrl}/anthropic`,
            apiKey: '$HE_MODEL_API_KEY',
            modelOverrides: {
              [modelName]: {
                maxTokens,
                compat: { supportsMidConvoEffort: false },
              },
            },
          },
        },
      },
    };
  }

  if (provider === 'google') {
    return {
      providerArg: 'ideal-google',
      modelArg: modelName,
      json: {
        providers: {
          'ideal-google': {
            baseUrl: `${proxyBaseUrl}/google/v1beta`,
            apiKey: '$HE_MODEL_API_KEY',
            api: 'google-generative-ai',
            models: [
              {
                id: modelName,
                reasoning: true,
                contextWindow: 1_048_576,
                maxTokens,
                thinkingLevelMap: {
                  off: null,
                  minimal: null,
                  low: 'low',
                  medium: 'medium',
                  high: 'high',
                  xhigh: null,
                  max: null,
                },
              },
            ],
          },
        },
      },
    };
  }

  throw new Error(`Unsupported model provider for Ideal Harness Stage-0: ${canonicalModel}`);
}

function parsePiStreamOutcome(stdout: string): { stopReason: string | null; errorDetail: string | null } {
  let lastStop: string | null = null;
  let lastErr: string | null = null;
  for (const line of stdout.split('\n')) {
    if (!line.trim().startsWith('{')) continue;
    try {
      const ev = JSON.parse(line) as any;
      if (ev?.type === 'message_end' && ev?.message?.role === 'assistant') {
        lastStop = typeof ev.message.stopReason === 'string' ? ev.message.stopReason : lastStop;
        if (typeof ev.message.errorMessage === 'string' && ev.message.errorMessage) {
          lastErr = ev.message.errorMessage;
        }
      }
    } catch {
      // Ignore non-JSON line.
    }
  }
  return { stopReason: lastStop, errorDetail: lastErr };
}

function summarizeUsageLines(lines: readonly UsageLine[]): TrialUsageSummary {
  let requests = 0;
  let refused = 0;
  let capRefused = 0;
  let failed = 0;
  let usd = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let maxInputTokens = 0;

  for (const l of lines) {
    requests += 1;
    if (l.outcome === 'refused') {
      refused += 1;
      if (isCapRefusal(l)) capRefused += 1;
    } else if (l.outcome === 'failed') {
      failed += 1;
    }
    if (typeof l.actual_usd === 'number' && Number.isFinite(l.actual_usd)) usd += l.actual_usd;
    const inp = Number(l.input_tokens ?? 0) || 0;
    const out = Number(l.output_tokens ?? 0) || 0;
    const cr = Number(l.cached_tokens ?? 0) || 0;
    const cw = Number(l.cache_write_tokens ?? 0) || 0;
    const totalCtx = Math.max(inp, cr);
    inputTokens += totalCtx;
    outputTokens += out;
    cacheReadTokens += cr;
    cacheWriteTokens += cw;
    if (totalCtx > maxInputTokens) maxInputTokens = totalCtx;
  }

  return {
    requests,
    refused,
    cap_refused: capRefused,
    failed,
    usd: Number(usd.toFixed(6)),
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    cache_read_tokens: cacheReadTokens,
    cache_write_tokens: cacheWriteTokens,
    max_input_tokens: maxInputTokens,
  };
}

function startMockProviderServer(host: string): { url: string; stop: () => void } {
  let reqSeq = 0;
  const srv = Bun.serve({
    hostname: host,
    port: 0,
    async fetch(req) {
      reqSeq += 1;
      const url = new URL(req.url);
      let body: any = {};
      try { body = await req.json(); } catch {}
      const wantsStream = body.stream === true || url.pathname.includes('streamGenerateContent');

      if (url.pathname.endsWith('/v1/messages')) {
        const model = typeof body.model === 'string' ? body.model : 'claude-opus-5-5';
        const text = 'Mock completed turn ' + reqSeq;
        const usage = { input_tokens: 400, output_tokens: 40, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
        if (wantsStream) {
          const chunks = [
            `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { id: 'msg_' + reqSeq, type: 'message', role: 'assistant', model, content: [], usage: { ...usage, output_tokens: 1 } } })}\n\n`,
            `event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })}\n\n`,
            `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })}\n\n`,
            `event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 0 })}\n\n`,
            `event: message_delta\ndata: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 40 } })}\n\n`,
            `event: message_stop\ndata: ${JSON.stringify({ type: 'message_stop' })}\n\n`,
          ];
          return new Response(chunks.join(''), { status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8' } });
        }
        return Response.json({ id: 'msg_' + reqSeq, type: 'message', role: 'assistant', model, content: [{ type: 'text', text }], stop_reason: 'end_turn', usage });
      }

      // Google Gemini generateContent / streamGenerateContent
      const payload = {
        candidates: [{ content: { role: 'model', parts: [{ text: 'Mock Gemini completed turn ' + reqSeq }] }, finishReason: 'STOP', index: 0 }],
        usageMetadata: { promptTokenCount: 400, candidatesTokenCount: 40, totalTokenCount: 440, cachedContentTokenCount: 0 },
      };
      if (wantsStream) {
        return new Response(`data: ${JSON.stringify(payload)}\n\n`, {
          status: 200,
          headers: { 'content-type': 'text/event-stream; charset=utf-8' },
        });
      }
      return Response.json(payload);
    },
  });
  return { url: `http://${host}:${srv.port}`, stop: () => srv.stop(true) };
}

async function runPiContainerSession(opts: {
  image: string;
  networkName: string;
  gateway: string;
  workspaceDir: string;
  stateDir: string;
  gskillsRepoDir: string | null;
  providerArg: string;
  modelArg: string;
  sessionNumber: 1 | 2;
  sessionId: string;
  flags: IdealHarnessFlags;
  idealConfigJson: string;
  proxyToken: string;
  prompt: string;
  timeoutSec: number;
  logFile: string;
}): Promise<SessionRunResult> {
  const t0 = Date.now();
  const uid = process.getuid?.() ?? 1000;
  const gid = process.getgid?.() ?? 1000;
  const idealExtHostDir = join(REPO_ROOT, 'scripts', 'ideal-harness');

  const dockerArgs = [
    'run',
    '--rm',
    '--init',
    '--user',
    `${uid}:${gid}`,
    '--network',
    opts.networkName,
    '--add-host',
    `host.docker.internal:${opts.gateway}`,
    '-w',
    '/workspace',
    '-v',
    `${opts.workspaceDir}:/workspace:rw`,
    '-v',
    `${opts.stateDir}:/harness-state:rw`,
    '-v',
    `${idealExtHostDir}:/opt/ideal-harness:ro`,
  ];

  // Mount offline gskills repo read-only ONLY when flags.gskills is true!
  if (opts.flags.gskills && opts.gskillsRepoDir && existsSync(opts.gskillsRepoDir)) {
    dockerArgs.push('-v', `${opts.gskillsRepoDir}:/opt/gskills-repo:ro`);
  }

  dockerArgs.push(
    '-e', 'HOME=/harness-state',
    '-e', 'PI_CODING_AGENT_DIR=/harness-state/pi/agent',
    '-e', 'PI_OFFLINE=1',
    '-e', 'PI_SKIP_VERSION_CHECK=1',
    '-e', 'PI_TELEMETRY=0',
    '-e', 'CI=1',
    '-e', 'TERM=dumb',
    '-e', 'NO_COLOR=1',
    '-e', 'TZ=UTC',
    '-e', `HE_MODEL_API_KEY=${opts.proxyToken}`,
    '-e', `HE_IDEAL_HARNESS_CONFIG=${opts.idealConfigJson}`,
    '--entrypoint', '/opt/harness/node_modules/.bin/pi',
    opts.image,
    '--mode', 'json',
    '--provider', opts.providerArg,
    '--model', opts.modelArg,
    '--thinking', 'medium',
    '--session-dir', '/harness-state/pi/sessions',
    '--session-id', opts.sessionId,
    '-e', '/opt/ideal-harness/extension.ts',
    ...flagsToCliArgs(opts.flags),
    '--',
    opts.prompt,
  );

  return await new Promise<SessionRunResult>((resolvePromise) => {
    const child = spawn('docker', dockerArgs, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin', HOME: process.env.HOME ?? '/root' },
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;

    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 5_000);
    }, opts.timeoutSec * 1000);

    child.on('close', (code) => {
      clearTimeout(timer);
      try {
        writeFileSync(opts.logFile, stdout + (stderr ? `\n--- STDERR ---\n${stderr}` : ''), 'utf8');
      } catch {}
      const { stopReason, errorDetail } = parsePiStreamOutcome(stdout);
      resolvePromise({
        session: opts.sessionNumber,
        session_id: opts.sessionId,
        exit_code: timedOut ? 124 : (code ?? 2),
        timed_out: timedOut,
        wall_ms: Date.now() - t0,
        stop_reason: stopReason,
        error_detail: errorDetail ?? (stderr.trim() ? stderr.trim().slice(0, 400) : null),
      });
    });
  });
}

export interface RunStage0Options {
  outDir: string;
  runId?: string;
  capUsd?: number;
  models?: readonly string[];
  arms?: readonly ArmPresetName[];
  taskIds?: readonly string[];
  concurrency?: number;
  sessionTimeoutSec?: number;
  maxOutputTokens?: number;
  foldingBudgetTokens?: number;
  image?: string;
  gskillsRepoDir?: string;
  mock?: boolean;
  skipPreflight?: boolean;
}

export async function runStage0Ablation(options: RunStage0Options): Promise<Stage0RunSummary> {
  const startedAt = new Date().toISOString();
  const runId = options.runId ?? `ideal-stage0-${Date.now()}`;
  const capUsd = options.capUsd ?? DEFAULT_STAGE0_CAP_USD;
  const models = [...(options.models ?? DEFAULT_STAGE0_MODELS)];
  const arms = [...(options.arms ?? DEFAULT_STAGE0_ARMS)];
  const tasks: IdealTaskSpec[] = options.taskIds
    ? STAGE0_TASKS.filter((t) => options.taskIds!.includes(t.id))
    : [...STAGE0_TASKS];
  const concurrency = Math.max(1, Math.min(8, options.concurrency ?? 4));
  const sessionTimeoutSec = options.sessionTimeoutSec ?? 180;
  const maxOutputTokens = options.maxOutputTokens ?? 16_384;
  const foldingBudgetTokens = options.foldingBudgetTokens ?? 7_500;
  const image = options.image ?? DEFAULT_PI_IMAGE;
  const mock = Boolean(options.mock);
  const gskillsRepoDir = options.gskillsRepoDir ?? join(homedir(), '.gskills', 'repo');

  if (!Number.isFinite(capUsd) || capUsd <= 0) throw new Error('capUsd must be positive');
  for (const m of models) {
    if (!canonicalLookup(m)) throw new Error(`Model ${m} is not priced in runner/pricing/model-pricing.ts`);
  }

  mkdirSync(options.outDir, { recursive: true });
  const ledgerDir = join(options.outDir, 'budget');
  mkdirSync(ledgerDir, { recursive: true });
  const ledgerPath = join(ledgerDir, 'ledger.sqlite');
  const usageLogPath = join(options.outDir, 'proxy-usage.ndjson');

  // Gate 1: Keyless planted-bug selftest (R152)
  const selfReport = await runIdealHarnessSelftest();
  writeFileSync(join(options.outDir, 'selftest.json'), JSON.stringify(selfReport, null, 2) + '\n');
  if (!selfReport.ok) {
    throw new Error(`Keyless selftest failed (${selfReport.failed} failures); refusing to run Stage-0.`);
  }

  // Gate 2: 1-call live API preflight (R152) on live runs
  let preflightUsd = 0;
  if (!mock && !options.skipPreflight) {
    const targets: ApiPreflightTarget[] = models.map((m) => {
      const idx = m.indexOf(':');
      const provider = m.slice(0, idx) as 'anthropic' | 'google';
      const model = m.slice(idx + 1);
      return {
        provider,
        env_var: provider === 'anthropic' ? 'ANTHROPIC_API_KEY' : 'GEMINI_API_KEY',
        model,
        kind: 'chat',
      };
    });
    const pf = await runApiPreflight({
      targets,
      ledgerPath: join(ledgerDir, 'preflight-ledger.sqlite'),
      maxBudgetUsd: 1.0,
      timeoutMs: 30_000,
    });
    writeFileSync(join(options.outDir, 'api-preflight.json'), JSON.stringify(pf, null, 2) + '\n');
    preflightUsd = pf.ledger.spent_usd;
    if (!pf.ok) {
      throw new Error(`API preflight failed: ${pf.probes.filter((p) => !p.ok).map((p) => `${p.provider}:${p.error_summary}`).join('; ')}`);
    }
  }

  // Gate 3: Ensure isolated --internal Docker network (zero outbound internet, zero DNS, zero ICC)
  const netName = `he-ideal-net-${randomBytes(4).toString('hex')}`;
  const net = await ensureInternalNetwork(netName);

  // Start optional local mock upstream or verify real host keys
  let mockUpstream: { url: string; stop: () => void } | null = null;
  let upstreamMap: Partial<Record<ProviderName, string>> = {};
  const proxyEnv: Record<string, string | undefined> = {};
  if (mock) {
    mockUpstream = startMockProviderServer(net.gateway);
    upstreamMap = { anthropic: mockUpstream.url, google: mockUpstream.url };
    proxyEnv[KEY_ENV.anthropic] = 'mock-anthropic-key';
    proxyEnv[KEY_ENV.google] = 'mock-google-key';
  } else {
    for (const m of models) {
      const prov = m.slice(0, m.indexOf(':')) as ProviderName;
      const envName = KEY_ENV[prov];
      if (!process.env[envName]) throw new Error(`Missing required API key env var: ${envName}`);
      proxyEnv[envName] = process.env[envName];
    }
  }

  const controlToken = `idealctl-${randomBytes(16).toString('hex')}`;
  const proxy: MeteringProxy = startLeaseProxy(
    {
      host: net.gateway,
      port: 0,
      ledger: ledgerPath,
      leaseUsd: capUsd,
      runId,
      usageLog: usageLogPath,
      allowModels: models,
      maxOutputTokens,
      forbiddenMarkers: [],
      streaming: 'meter',
      upstream: upstreamMap,
      newRun: false,
      allowLeaseGrow: false,
      controlToken,
      freeCountTokens: false,
      ablationLog: null,
      logSections: false,
      portFile: null,
      refuseHostedTools: true,
      captureBodies: null,
      captureMaxBytes: null,
      routeTexts: null,
      googleVia: null,
      reservationWaitMs: 60_000,
    },
    proxyEnv,
  );
  const proxyControlUrl = `http://${net.gateway}:${proxy.port}`;
  const control = new ProxyControl(proxyControlUrl, controlToken);

  const readUsageForKey = (key: string): UsageLine[] => {
    if (!existsSync(usageLogPath)) return [];
    const out: UsageLine[] = [];
    for (const raw of readFileSync(usageLogPath, 'utf8').split('\n')) {
      if (!raw.trim()) continue;
      try {
        const parsed = JSON.parse(raw) as UsageLine;
        if (parsed.key === key) out.push(parsed);
      } catch {}
    }
    return out;
  };

  interface JobItem {
    model: string;
    arm: ArmPresetName;
    task: IdealTaskSpec;
    index: number;
  }
  const jobs: JobItem[] = [];
  let jobIdx = 0;
  for (const model of models) {
    for (const arm of arms) {
      for (const task of tasks) {
        jobs.push({ model, arm, task, index: jobIdx++ });
      }
    }
  }

  const trials: Stage0TrialRecord[] = new Array(jobs.length);
  let cursor = 0;
  let globalCapStopped = false;

  const runOneJob = async (job: JobItem): Promise<Stage0TrialRecord> => {
    const t0 = Date.now();
    const flags = { ...ARM_PRESETS[job.arm] };
    const armLabel = flagsToArmLabel(flags);
    const modelSlug = job.model.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
    const trialId = `${modelSlug}__${job.arm}__${job.task.id}`;
    const trialDir = join(options.outDir, 'trials', trialId);
    const wsDir = join(trialDir, 'workspace');
    const stateDir = join(trialDir, 'state');
    const logsDir = join(trialDir, 'logs');
    mkdirSync(wsDir, { recursive: true });
    mkdirSync(join(stateDir, 'pi', 'agent'), { recursive: true });
    mkdirSync(join(stateDir, 'pi', 'sessions'), { recursive: true });
    mkdirSync(logsDir, { recursive: true });

    job.task.materialize(wsDir);

    const slot = `s${job.index}-${randomBytes(3).toString('hex')}`;
    const proxyKey = `${runId}:${trialId}`;
    const token = `tok-${randomBytes(12).toString('hex')}`;
    const containerProxyBase = `http://host.docker.internal:${proxy.port}/${slot}`;
    const modelMaxOut = job.model.startsWith('anthropic:') ? Math.min(maxOutputTokens, 10_240) : maxOutputTokens;
    const modelCfg = buildPiModelsJson(job.model, containerProxyBase, modelMaxOut);
    writeFileSync(join(stateDir, 'pi', 'agent', 'models.json'), JSON.stringify(modelCfg.json, null, 2) + '\n');

    await control.bind(slot, proxyKey, token, [job.model]);

    const sessions: SessionRunResult[] = [];
    const exposureFileHost = join(stateDir, 'exposure.jsonl');
    let trialError: string | undefined;

    try {
      for (const sessionNum of [1, 2] as const) {
        if (globalCapStopped) break;
        // Brand-new Pi session ID for Session 2 -> zero chat transcript carried across sessions!
        const sessionId = randomUUID();
        const idealConfig = {
          sessionId,
          workspaceDir: '/workspace',
          exposureLogPath: '/harness-state/exposure.jsonl',
          observePassiveNotes: true,
          flags,
          folding: {
            budgetTokens: foldingBudgetTokens,
            triggerRatio: 0.55,
            targetRatio: 0.40,
            keepSteps: 1,
            minChars: 600,
            unfoldCap: 12_000,
            cueAt: 0.85,
            overheadTokens: 1_500,
            baseDir: '/harness-state',
          },
          gskills: {
            repoDir: '/opt/gskills-repo',
            stateRoot: '/harness-state/gskills-state',
            includeBrain: false,
            topK: 3,
            minScore: 7.0,
          },
        };

        const res = await runPiContainerSession({
          image,
          networkName: net.name,
          gateway: net.gateway,
          workspaceDir: wsDir,
          stateDir,
          gskillsRepoDir: flags.gskills ? gskillsRepoDir : null,
          providerArg: modelCfg.providerArg,
          modelArg: modelCfg.modelArg,
          sessionNumber: sessionNum,
          sessionId,
          flags,
          idealConfigJson: JSON.stringify(idealConfig),
          proxyToken: token,
          prompt: sessionNum === 1 ? job.task.session1Prompt : job.task.session2Prompt,
          timeoutSec: sessionTimeoutSec,
          logFile: join(logsDir, `session-${sessionNum}.jsonl`),
        });
        sessions.push(res);

        const partialUsage = summarizeUsageLines(readUsageForKey(proxyKey));
        if (partialUsage.cap_refused > 0) {
          globalCapStopped = true;
          break;
        }
      }
    } catch (err) {
      trialError = err instanceof Error ? err.message : String(err);
    } finally {
      try { await control.unbind(slot); } catch {}
      try { await control.finalize(proxyKey); } catch {}
    }

    const grade = job.task.grade(wsDir);
    const events = readExposureLog(exposureFileHost);
    const exposure = aggregateExposureEvents(events, flags);
    const usage = summarizeUsageLines(readUsageForKey(proxyKey));
    const status: Stage0TrialRecord['status'] =
      usage.cap_refused > 0 ? 'cap_stopped' : trialError ? 'error' : 'ok';

    const record: Stage0TrialRecord = {
      trial_id: trialId,
      model: job.model,
      arm: job.arm,
      arm_label: armLabel,
      flags,
      task_id: job.task.id,
      has_unwritten_promise: job.task.hasUnwrittenSession1Promise,
      sessions,
      grade,
      exposure,
      usage,
      wall_ms: Date.now() - t0,
      status,
      ...(trialError ? { error: trialError } : {}),
    };

    writeFileSync(join(trialDir, 'trial-result.json'), JSON.stringify(record, null, 2) + '\n');
    console.log(
      `[stage0] ${trialId} pass=${grade.passed} (${grade.passed_checks}/${grade.total_checks}) ` +
        `usd=$${usage.usd.toFixed(4)} fold=${exposure.folding_triggered} unfold=${exposure.unfold_called} ` +
        `gskill=${exposure.gskills_resolved} notes=${exposure.notes_read}/${exposure.notes_updated} rev=${exposure.lean_review_ran} ` +
        `wall=${Math.round(record.wall_ms / 1000)}s`,
    );
    return record;
  };

  try {
    const workers = Array.from({ length: Math.min(concurrency, jobs.length) }, async () => {
      for (;;) {
        const idx = cursor++;
        if (idx >= jobs.length) return;
        trials[idx] = await runOneJob(jobs[idx]);
      }
    });
    await Promise.all(workers);
  } finally {
    try { proxy.stop(); } catch {}
    try { mockUpstream?.stop(); } catch {}
    try { closeRun(ledgerPath, runId); } catch {}
    spawnSync('docker', ['network', 'rm', net.name], { stdio: 'ignore' });
  }

  // Reconcile proxy usage NDJSON against SQLite ledger to $0.000000
  const allUsageLines: UsageLine[] = [];
  if (existsSync(usageLogPath)) {
    for (const raw of readFileSync(usageLogPath, 'utf8').split('\n')) {
      if (!raw.trim()) continue;
      try { allUsageLines.push(JSON.parse(raw) as UsageLine); } catch {}
    }
  }
  const proxyUsageUsd = Number(allUsageLines.reduce((a, l) => a + (Number(l.actual_usd ?? 0) || 0), 0).toFixed(6));
  const ledgerVerify = verifyLedger(ledgerPath);
  const ledgerStat = ledgerStatus({ ledgerPath, runId });
  const ledgerCommittedUsd = Number((ledgerStat.run?.committed_usd ?? 0).toFixed(6));
  const diffUsd = Number(Math.abs(proxyUsageUsd - ledgerCommittedUsd).toFixed(6));

  const completedTrials = trials.filter(Boolean);
  const armAggregates: ArmAggregate[] = [];
  for (const model of models) {
    for (const arm of arms) {
      armAggregates.push(aggregateArmTrials(model, arm, completedTrials.filter((t) => t.model === model && t.arm === arm)));
    }
  }
  const pooledAggregates: ArmAggregate[] = arms.map((arm) =>
    aggregateArmTrials('pooled', arm, completedTrials.filter((t) => t.arm === arm)),
  );
  const interactions: InteractionDiagnostic[] = [
    ...models.map((m) => computeInteractionDiagnostic(m, completedTrials.filter((t) => t.model === m))),
    computeInteractionDiagnostic('pooled', completedTrials),
  ];

  // Stage-0 gates (R139): headroom <75% on plain Pi, >=50% exposure on enabled layers, 0% contamination on disabled layers
  const plainPooled = pooledAggregates.find((a) => a.arm === 'plain');
  const fullPooled = pooledAggregates.find((a) => a.arm === 'full-stack');
  const plainRate = plainPooled?.solve_rate ?? 0;
  const plainHeadroomPass = plainRate < 0.75;

  const exposureDetails: Record<string, number> = {
    folding_triggered: fullPooled?.exposure_rates.folding_triggered ?? 0,
    unfold_called: fullPooled?.exposure_rates.unfold_called ?? 0,
    gskills_resolved: fullPooled?.exposure_rates.gskills_resolved ?? 0,
    notes_read: fullPooled?.exposure_rates.notes_read ?? 0,
    notes_updated: fullPooled?.exposure_rates.notes_updated ?? 0,
    lean_review_ran: fullPooled?.exposure_rates.lean_review_ran ?? 0,
  };
  const coreLayerExposures = [
    exposureDetails.folding_triggered,
    exposureDetails.gskills_resolved,
    Math.max(exposureDetails.notes_read, exposureDetails.notes_updated),
    exposureDetails.lean_review_ran,
  ];
  const exposurePass = coreLayerExposures.every((v) => v >= 0.5);

  const zeroCrossContamination = completedTrials.every((t) => {
    const f = t.flags;
    if (!f.folding && (t.exposure.folding_triggered || t.exposure.unfold_called || t.exposure.context_compact_called)) return false;
    if (!f.gskills && t.exposure.gskills_resolved) return false;
    if (!f.memoryNotes && t.exposure.layer_activations.memory_notes > 0) return false;
    if (!f.leanReview && t.exposure.lean_review_ran) return false;
    return true;
  });

  const summary: Stage0RunSummary = {
    run_id: runId,
    started_at: startedAt,
    ended_at: new Date().toISOString(),
    cap_usd: capUsd,
    models,
    arms,
    task_ids: tasks.map((t) => t.id),
    mock,
    reconciliation: {
      ledger_ok: ledgerVerify.ok,
      ledger_problems: ledgerVerify.problems,
      proxy_usage_usd: proxyUsageUsd,
      ledger_committed_usd: ledgerCommittedUsd,
      preflight_usd: Number(preflightUsd.toFixed(6)),
      diff_usd: diffUsd,
      reconciled_exact: ledgerVerify.ok && diffUsd <= 1e-5,
    },
    arm_aggregates: armAggregates,
    pooled_aggregates: pooledAggregates,
    interactions,
    stage0_gates: {
      plain_headroom_pass: plainHeadroomPass,
      plain_pooled_solve_rate: plainRate,
      exposure_pass: exposurePass,
      exposure_details: exposureDetails,
      zero_cross_contamination: zeroCrossContamination,
      ready_for_prereg: plainHeadroomPass && exposurePass && zeroCrossContamination,
    },
    trials: completedTrials,
  };

  writeFileSync(join(options.outDir, 'stage0-summary.json'), JSON.stringify(summary, null, 2) + '\n');
  writeFileSync(
    join(options.outDir, 'trials.jsonl'),
    completedTrials.map((t) => JSON.stringify(t)).join('\n') + '\n',
  );

  return summary;
}

function parseCli(argv: readonly string[]): RunStage0Options {
  let outDir = join(homedir(), '.capy', 'work', 'ideal-harness-stage0');
  let runId: string | undefined;
  let capUsd = DEFAULT_STAGE0_CAP_USD;
  let models: string[] = [...DEFAULT_STAGE0_MODELS];
  let arms: ArmPresetName[] = [...DEFAULT_STAGE0_ARMS];
  let taskIds: string[] | undefined;
  let concurrency = 4;
  let sessionTimeoutSec = 180;
  let maxOutputTokens = 16_384;
  let foldingBudgetTokens = 7_500;
  let mock = false;
  let skipPreflight = false;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out') outDir = resolve(argv[++i]);
    else if (a === '--run-id') runId = argv[++i];
    else if (a === '--cap') capUsd = Number(argv[++i]);
    else if (a === '--models') models = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--arms') arms = argv[++i].split(',').map((s) => s.trim()).filter(Boolean) as ArmPresetName[];
    else if (a === '--tasks') taskIds = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--concurrency') concurrency = Number(argv[++i]);
    else if (a === '--timeout') sessionTimeoutSec = Number(argv[++i]);
    else if (a === '--max-output-tokens') maxOutputTokens = Number(argv[++i]);
    else if (a === '--folding-budget') foldingBudgetTokens = Number(argv[++i]);
    else if (a === '--mock') mock = true;
    else if (a === '--skip-preflight') skipPreflight = true;
    else if (a === '--help' || a === '-h') {
      console.log(
        'Usage: bun scripts/ideal-harness/runner.ts [--out <dir>] [--cap 25] [--models a,b] [--arms plain,folding,memory-review,full-stack] [--tasks t1,...] [--concurrency 4] [--mock]',
      );
      process.exit(0);
    }
  }
  return {
    outDir,
    runId,
    capUsd,
    models,
    arms,
    taskIds,
    concurrency,
    sessionTimeoutSec,
    maxOutputTokens,
    foldingBudgetTokens,
    mock,
    skipPreflight,
  };
}

if (import.meta.main) {
  const opts = parseCli(process.argv.slice(2));
  const summary = await runStage0Ablation(opts);
  console.log('\n=== STAGE-0 SUMMARY ===');
  console.log(
    JSON.stringify(
      {
        run_id: summary.run_id,
        reconciliation: summary.reconciliation,
        stage0_gates: summary.stage0_gates,
        pooled_aggregates: summary.pooled_aggregates,
        interactions: summary.interactions,
      },
      null,
      2,
    ),
  );
  if (!summary.reconciliation.reconciled_exact) {
    console.error('LEDGER RECONCILIATION MISMATCH');
    process.exit(1);
  }
}
