#!/usr/bin/env bun
/**
 * Fail-closed metered runner for 4-bucket x 4-axis gskills evaluations on Pi 1.5.0.
 *
 * Enforces:
 *   1. Keyless two-sided planted-bug selftest before touching live API keys (R152).
 *   2. 1-call live API preflight debited against the run's shared SQLite lease (R152).
 *   3. Strict SQLite lease metering proxy with hard USD cap (default $15.00), per-key
 *      control.finalize() + waitForSettled() draining, and fail-closed reconciliation.
 *   4. Isolated --internal Docker containers (zero outbound internet, zero DNS, zero host skill mounts
 *      on Plain arm, read-only /opt/gskills-repo mount ONLY on gskills arm, 3x RAM ceiling headroom,
 *      OOMKilled classified as infra_error, zero leftover containers on exit).
 *   5. Interleaved paired arm ordering (plain then gskills per task in the same UTC window).
 *   6. Harbor separate artifact-only verifier executed in --network none --read-only Docker sandbox,
 *      writing reward.json, grading.json, scorecard.json, and transcript.jsonl per trial.
 */

import { randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { BudgetRun, closeRun, ledgerStatus, verifyLedger } from '../../runner/ledger/budget-ledger.ts';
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
import { runGskillsEvalSelftest } from './selftest.ts';
import { GSKILLS_DELIVERABLE_TASKS } from './tasks.ts';
import type {
  BucketSummary,
  DeliverableTaskSpec,
  EfficiencyObservation,
  ProcessObservation,
  TrialErrorClass,
  TrialScorecard,
} from './types.ts';
import {
  aggregateBucketMatrix,
  buildTrialScorecard,
  computePairedRegressiveFlips,
  materializeTaskWorkspace,
  runSeparateVerifier,
} from './verifier.ts';

export const REPO_ROOT = resolve(import.meta.dir, '../..');
export const DEFAULT_PI_IMAGE = 'harness-eval/pi:dev';
export const DEFAULT_CAP_USD = 15.0;
export const DEFAULT_MODELS = ['anthropic:claude-opus-5-5', 'google:gemini-4-neon'] as const;
export const DEFAULT_ARMS = ['plain', 'gskills'] as const;

export type EvalArm = 'plain' | 'gskills';

export interface RunGskillsEvalOptions {
  outDir: string;
  runId?: string;
  capUsd?: number;
  models?: readonly string[];
  arms?: readonly EvalArm[];
  taskIds?: readonly string[];
  gskillsRepoDir?: string;
  catalogMode?: 'standalone' | 'all';
  topGate?: number;
  topK?: number;
  image?: string;
  concurrency?: number;
  timeoutSec?: number;
  maxOutputTokens?: number;
  skipPreflight?: boolean;
}

export interface RunGskillsEvalSummary {
  schema: 'gskills-eval-run/1';
  run_id: string;
  started_at: string;
  ended_at: string;
  cap_usd: number;
  models: string[];
  arms: EvalArm[];
  task_ids: string[];
  gskills_repo_dir: string | null;
  catalog_mode: 'standalone' | 'all';
  top_gate: number;
  reconciliation: {
    ledger_ok: boolean;
    ledger_problems: string[];
    proxy_usage_usd: number;
    ledger_committed_usd: number;
    preflight_usd: number;
    undrained_requests: number;
    diff_usd: number;
    reconciled_exact: boolean;
  };
  by_model_arm: Array<{
    model: string;
    arm: EvalArm;
    buckets: BucketSummary[];
  }>;
  trials: TrialScorecard[];
}

export function resolveProvider(canonicalModel: string): {
  provider: ProviderName;
  model: string;
  envVar: string;
} {
  const idx = canonicalModel.indexOf(':');
  if (idx <= 0 || idx === canonicalModel.length - 1) {
    throw new Error('Invalid canonical model (expected provider:model): ' + canonicalModel);
  }
  const provider = canonicalModel.slice(0, idx) as ProviderName;
  const model = canonicalModel.slice(idx + 1).trim();
  const envVar = KEY_ENV[provider];
  if (!envVar || !model) {
    throw new Error('Unsupported provider in canonical model: ' + canonicalModel);
  }
  return { provider, model, envVar };
}

export function buildPiModelsConfig(
  canonicalModel: string,
  proxyBaseUrl: string,
  maxTokens: number,
): { providerArg: string; modelArg: string; json: Record<string, unknown> } {
  const { provider, model } = resolveProvider(canonicalModel);
  if (provider === 'anthropic') {
    return {
      providerArg: 'anthropic',
      modelArg: model,
      json: {
        providers: {
          anthropic: {
            baseUrl: proxyBaseUrl + '/anthropic',
            apiKey: '$HE_MODEL_API_KEY',
            modelOverrides: {
              [model]: {
                maxTokens: Math.min(maxTokens, 10_240),
                compat: { supportsMidConvoEffort: false },
              },
            },
          },
        },
      },
    };
  }
  if (provider === 'google') {
    const geminiCap = Math.min(maxTokens, 24_576);
    return {
      providerArg: 'eval-google',
      modelArg: model,
      json: {
        providers: {
          'eval-google': {
            baseUrl: proxyBaseUrl + '/google/v1beta',
            apiKey: '$HE_MODEL_API_KEY',
            api: 'google-generative-ai',
            models: [
              {
                id: model,
                reasoning: true,
                contextWindow: 1_048_576,
                maxTokens: geminiCap,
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
  if (provider === 'openai') {
    return {
      providerArg: 'openai',
      modelArg: model,
      json: {
        providers: {
          openai: {
            baseUrl: proxyBaseUrl + '/openai/v1',
            apiKey: '$HE_MODEL_API_KEY',
            modelOverrides: { [model]: { maxTokens } },
          },
        },
      },
    };
  }
  throw new Error('Unsupported provider for Pi gskills runner: ' + canonicalModel);
}

export interface ParsedPiTranscript {
  turns: number;
  tool_calls: number;
  stop_reason: string | null;
  error_detail: string | null;
  resolver_observed: boolean;
  resolver_error: string | null;
  resolver_fired: boolean;
  resolver_top1: string | null;
  resolver_matches: string[];
  loaded_skills: string[];
  verified_before_finish: boolean;
}

export function classifyTrialErrorClass(input: {
  arm: EvalArm;
  executed: boolean;
  capRefused: number;
  oomKilled: boolean;
  timedOut: boolean;
  exitCode: number;
  stopReason: string | null;
  resolverObserved: boolean;
  resolverError: string | null;
  outcomePass: boolean;
}): TrialErrorClass {
  if (!input.executed || input.capRefused > 0) return 'cap_stopped';
  if (input.oomKilled || input.timedOut) return 'infra_error';
  if (input.exitCode !== 0 || input.stopReason === 'error') return 'harness_error';
  if (input.arm === 'gskills' && (!input.resolverObserved || input.resolverError !== null)) {
    return 'harness_error';
  }
  return input.outcomePass ? 'none' : 'model_failure';
}

export function parsePiTranscriptAndTrace(stdout: string, traceFile: string): ParsedPiTranscript {
  let turns = 0;
  let toolCalls = 0;
  let stopReason: string | null = null;
  let errorDetail: string | null = null;
  let lastWriteIdx = -1;
  let verifiedAfterLastWrite = false;
  // Authoritative loaded_skills derived strictly from host-captured Pi stdout toolCall stream
  // (never trusting agent-writable trace files inside /harness-state).
  const loadedSkills = new Set<string>();
  const resolverMatches = new Set<string>();
  let resolverObserved = false;
  let resolverError: string | null = null;
  let resolverFired = false;
  let resolverTop1: string | null = null;

  let seq = 0;
  for (const rawLine of stdout.split('\n')) {
    const trimmed = rawLine.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      const ev = JSON.parse(trimmed) as any;
      if (ev?.type === 'message_end' && ev?.message?.role === 'assistant') {
        turns += 1;
        if (typeof ev.message.stopReason === 'string') stopReason = ev.message.stopReason;
        if (typeof ev.message.errorMessage === 'string' && ev.message.errorMessage) {
          errorDetail = ev.message.errorMessage;
        }
        const content = Array.isArray(ev.message.content) ? ev.message.content : [];
        for (const block of content) {
          if (block?.type === 'toolCall' || block?.type === 'tool_use') {
            seq += 1;
            toolCalls += 1;
            const name = String(block.name ?? '').toLowerCase();
            const argStr = JSON.stringify(block.arguments ?? block.input ?? {});
            const skillMatches = argStr.matchAll(/\/skills\/([a-z0-9-]+)\/SKILL\.md/gi);
            for (const m of skillMatches) loadedSkills.add(m[1]);
            if (name === 'write' || name === 'edit') {
              lastWriteIdx = seq;
              verifiedAfterLastWrite = false;
            } else if ((name === 'bash' || name === 'read') && lastWriteIdx > 0 && seq > lastWriteIdx) {
              verifiedAfterLastWrite = true;
            }
          }
        }
      }
    } catch {
      // ignore non-JSON line
    }
  }

  if (existsSync(traceFile)) {
    for (const rawLine of readFileSync(traceFile, 'utf8').split('\n')) {
      if (!rawLine.trim()) continue;
      try {
        const rec = JSON.parse(rawLine) as any;
        if (rec.event === 'resolve') {
          resolverObserved = true;
          if (rec.fired) resolverFired = true;
          if (!resolverTop1 && typeof rec.top1 === 'string') resolverTop1 = rec.top1;
          for (const s of rec.suggestions ?? []) {
            if (s?.id) resolverMatches.add(String(s.id));
          }
        } else if (rec.event === 'resolve_error') {
          resolverError = String(rec.error ?? 'unknown resolve_error');
        }
      } catch {
        // ignore malformed trace line
      }
    }
  }

  return {
    turns,
    tool_calls: toolCalls,
    stop_reason: stopReason,
    error_detail: errorDetail,
    resolver_observed: resolverObserved,
    resolver_error: resolverError,
    resolver_fired: resolverFired,
    resolver_top1: resolverTop1,
    resolver_matches: [...resolverMatches],
    loaded_skills: [...loadedSkills],
    verified_before_finish: verifiedAfterLastWrite,
  };
}

function summarizeUsage(lines: readonly UsageLine[]): {
  usd: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cap_refused: number;
} {
  let usd = 0;
  let inp = 0;
  let out = 0;
  let cache = 0;
  let capRef = 0;
  for (const l of lines) {
    if (l.outcome === 'refused' && isCapRefusal(l)) capRef += 1;
    if (typeof l.actual_usd === 'number' && Number.isFinite(l.actual_usd)) usd += l.actual_usd;
    const i = Number(l.input_tokens ?? 0) || 0;
    const c = Number(l.cached_tokens ?? 0) || 0;
    inp += Math.max(i, c);
    out += Number(l.output_tokens ?? 0) || 0;
    cache += c;
  }
  return {
    usd: Number(usd.toFixed(6)),
    input_tokens: inp,
    output_tokens: out,
    cache_read_tokens: cache,
    cap_refused: capRef,
  };
}

function inspectOomKilled(containerName: string): boolean {
  const res = spawnSync('docker', ['inspect', '--format', '{{.State.OOMKilled}}', containerName], {
    encoding: 'utf8',
    timeout: 5_000,
  });
  return res.status === 0 && res.stdout.trim() === 'true';
}

function removeContainerBestEffort(containerName: string): void {
  spawnSync('docker', ['rm', '-f', containerName], { stdio: 'ignore', timeout: 10_000 });
}

async function runPiTrialContainer(opts: {
  image: string;
  networkName: string;
  gateway: string;
  workspaceDir: string;
  stateDir: string;
  arm: EvalArm;
  gskillsRepoDir: string | null;
  catalogMode: 'standalone' | 'all';
  topGate: number;
  topK: number;
  providerArg: string;
  modelArg: string;
  proxyToken: string;
  task: DeliverableTaskSpec;
  timeoutSec: number;
  transcriptFile: string;
}): Promise<{ exit_code: number; timed_out: boolean; oom_killed: boolean; wall_ms: number; stdout: string; stderr: string }> {
  const t0 = Date.now();
  const uid = process.getuid?.() ?? 1000;
  const gid = process.getgid?.() ?? 1000;
  const containerName = 'he-gskills-' + randomBytes(6).toString('hex');
  const envSpec = opts.task.resource_envelope;
  const extHostPath = join(REPO_ROOT, 'scripts', 'gskills-eval', 'pi-extension.ts');

  const dockerArgs = [
    'run',
    '--init',
    '--name',
    containerName,
    '--user',
    uid + ':' + gid,
    '--cpus',
    String(envSpec.cpu_ceiling),
    '--memory-reservation',
    envSpec.mem_floor_mb + 'm',
    '--memory',
    envSpec.mem_ceiling_mb + 'm',
    '--network',
    opts.networkName,
    '--add-host',
    'host.docker.internal:' + opts.gateway,
    '-w',
    '/workspace',
    '-v',
    resolve(opts.workspaceDir) + ':/workspace:rw',
    '-v',
    resolve(opts.stateDir) + ':/harness-state:rw',
    '-e',
    'HOME=/harness-state',
    '-e',
    'PI_CODING_AGENT_DIR=/harness-state/pi/agent',
    '-e',
    'PI_OFFLINE=1',
    '-e',
    'PI_SKIP_VERSION_CHECK=1',
    '-e',
    'PI_TELEMETRY=0',
    '-e',
    'CI=1',
    '-e',
    'TERM=dumb',
    '-e',
    'NO_COLOR=1',
    '-e',
    'TZ=UTC',
    '-e',
    'HE_MODEL_API_KEY=' + opts.proxyToken,
  ];

  if (opts.arm === 'gskills' && opts.gskillsRepoDir && existsSync(opts.gskillsRepoDir)) {
    dockerArgs.push(
      '-v',
      resolve(opts.gskillsRepoDir) + ':/opt/gskills-repo:ro',
      '-v',
      extHostPath + ':/opt/gskills-eval/pi-extension.ts:ro',
      '-e',
      'GSKILLS_REPO_DIR=/opt/gskills-repo',
      '-e',
      'GSKILLS_STATE_ROOT=/harness-state/gskills-state',
      '-e',
      'GSKILLS_TRACE_PATH=/harness-state/gskills-trace.jsonl',
      '-e',
      'GSKILLS_CATALOG_MODE=' + opts.catalogMode,
      '-e',
      'GSKILLS_TOP_GATE=' + String(opts.topGate),
      '-e',
      'GSKILLS_TOP_K=' + String(opts.topK),
    );
  }

  dockerArgs.push(
    '--entrypoint',
    '/opt/harness/node_modules/.bin/pi',
    opts.image,
    '--mode',
    'json',
    '--provider',
    opts.providerArg,
    '--model',
    opts.modelArg,
    '--thinking',
    'medium',
    '--session-dir',
    '/harness-state/pi/sessions',
  );
  if (opts.arm === 'gskills') {
    dockerArgs.push('-e', '/opt/gskills-eval/pi-extension.ts');
  }
  dockerArgs.push('--', opts.task.instruction);

  return await new Promise((resolvePromise) => {
    const child = spawn('docker', dockerArgs, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin', HOME: process.env.HOME ?? '/root' },
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    child.stdout.on('data', (c: Buffer) => { stdout += c.toString('utf8'); });
    child.stderr.on('data', (c: Buffer) => { stderr += c.toString('utf8'); });

    let killTimer: ReturnType<typeof setTimeout> | null = null;
    const timer = setTimeout(() => {
      timedOut = true;
      spawnSync('docker', ['kill', containerName], { stdio: 'ignore', timeout: 5_000 });
      child.kill('SIGTERM');
      killTimer = setTimeout(() => child.kill('SIGKILL'), 5_000);
    }, opts.timeoutSec * 1000);

    child.on('close', (code) => {
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      const oomKilled = inspectOomKilled(containerName);
      removeContainerBestEffort(containerName);
      try {
        writeFileSync(opts.transcriptFile, stdout + (stderr ? '\n# STDERR: ' + stderr : ''), 'utf8');
      } catch {}
      resolvePromise({
        exit_code: timedOut ? 124 : (code ?? 2),
        timed_out: timedOut,
        oom_killed: oomKilled,
        wall_ms: Date.now() - t0,
        stdout,
        stderr,
      });
    });
  });
}

export async function runGskillsEval(options: RunGskillsEvalOptions): Promise<RunGskillsEvalSummary> {
  const startedAt = new Date().toISOString();
  const outDirAbs = resolve(options.outDir);
  const runId = options.runId ?? 'gskills-eval-' + Date.now();
  const capUsd = options.capUsd ?? DEFAULT_CAP_USD;
  const models = [...(options.models ?? DEFAULT_MODELS)];
  const arms: EvalArm[] = [...(options.arms ?? DEFAULT_ARMS)];
  const tasks = options.taskIds
    ? GSKILLS_DELIVERABLE_TASKS.filter((t) => options.taskIds!.includes(t.id))
    : [...GSKILLS_DELIVERABLE_TASKS];
  const catalogMode = options.catalogMode ?? 'standalone';
  const topGate = options.topGate ?? 0.6;
  const topK = options.topK ?? 3;
  const image = options.image ?? DEFAULT_PI_IMAGE;
  const concurrency = Math.max(1, Math.min(4, options.concurrency ?? 2));
  const timeoutSec = Math.max(300, options.timeoutSec ?? 300);
  const maxOutputTokens = options.maxOutputTokens ?? 24_576;
  const gskillsRepoDir = options.gskillsRepoDir ? resolve(options.gskillsRepoDir) : null;

  if (!Number.isFinite(capUsd) || capUsd <= 0) throw new Error('capUsd must be positive');
  if (arms.includes('gskills')) {
    if (!gskillsRepoDir || !existsSync(join(gskillsRepoDir, 'lib/core/resolver.js'))) {
      throw new Error('gskills arm requires --gskills-repo containing lib/core/resolver.js');
    }
    if (catalogMode === 'standalone' && !existsSync(join(gskillsRepoDir, 'brain-modes.json'))) {
      throw new Error('standalone catalogMode requires brain-modes.json in --gskills-repo');
    }
  }
  for (const m of models) {
    resolveProvider(m);
    if (!canonicalLookup(m)) throw new Error('Model is not priced in model-pricing.ts: ' + m);
  }

  if (existsSync(outDirAbs) && readdirSync(outDirAbs).length > 0) {
    throw new Error('Refusing to write into non-empty outDir: ' + outDirAbs);
  }
  mkdirSync(outDirAbs, { recursive: true });
  const ledgerDir = join(outDirAbs, 'budget');
  mkdirSync(ledgerDir, { recursive: true });
  const ledgerPath = join(ledgerDir, 'ledger.sqlite');
  const usageLogPath = join(outDirAbs, 'proxy-usage.ndjson');

  // Gate 1: Keyless planted-bug selftest (R152)
  const selfReport = await runGskillsEvalSelftest();
  writeFileSync(join(outDirAbs, 'selftest.json'), JSON.stringify(selfReport, null, 2) + '\n');
  if (!selfReport.ok) {
    throw new Error('Keyless selftest failed (' + selfReport.failed + ' checks); refusing to spend.');
  }

  // Shared SQLite run lease
  BudgetRun.openLease({
    runId,
    leaseUsd: capUsd,
    ledgerPath,
    maxOutputTokens,
    newRun: true,
    allowGrow: false,
    runner: 'metering-proxy',
  });

  // Gate 2: 1-call live API preflight
  let preflightUsd = 0;
  if (!options.skipPreflight) {
    const byEnv = new Map<string, ApiPreflightTarget>();
    for (const m of models) {
      const { provider, model, envVar } = resolveProvider(m);
      if (!byEnv.has(envVar)) {
        byEnv.set(envVar, { provider, env_var: envVar, model, kind: 'chat' });
      }
    }
    const pf = await runApiPreflight({
      targets: [...byEnv.values()],
      ledgerPath,
      joinRunId: runId,
      maxBudgetUsd: capUsd,
      timeoutMs: 30_000,
    });
    writeFileSync(join(outDirAbs, 'api-preflight.json'), JSON.stringify(pf, null, 2) + '\n');
    preflightUsd = pf.ledger.spent_usd;
    if (!pf.ok) {
      try { closeRun(ledgerPath, runId); } catch {}
      throw new Error('API preflight failed: ' + pf.probes.filter((p) => !p.ok).map((p) => p.provider + ':' + p.error_summary).join('; '));
    }
  }

  // Gate 3: Isolated --internal Docker network
  const netName = 'he-gskills-net-' + randomBytes(4).toString('hex');
  const net = await ensureInternalNetwork(netName);

  const proxyEnv: Record<string, string | undefined> = {};
  for (const m of models) {
    const { envVar } = resolveProvider(m);
    if (!process.env[envVar]) throw new Error('Missing API key env var: ' + envVar);
    proxyEnv[envVar] = process.env[envVar];
  }

  const controlToken = 'gskctl-' + randomBytes(16).toString('hex');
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
      upstream: {},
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
  const control = new ProxyControl('http://' + net.gateway + ':' + proxy.port, controlToken);

  interface Job {
    index: number;
    model: string;
    arm: EvalArm;
    task: DeliverableTaskSpec;
    trialId: string;
  }
  const jobs: Job[] = [];
  let idx = 0;
  for (const task of tasks) {
    for (const model of models) {
      const mSlug = model.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
      for (const arm of arms) {
        jobs.push({ index: idx++, model, arm, task, trialId: mSlug + '__' + arm + '__' + task.id });
      }
    }
  }

  const readUsageForKey = (key: string): UsageLine[] => {
    if (!existsSync(usageLogPath)) return [];
    const out: UsageLine[] = [];
    for (const line of readFileSync(usageLogPath, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const parsed = JSON.parse(line) as UsageLine;
        if (parsed.key === key) out.push(parsed);
      } catch {}
    }
    return out;
  };

  const scorecards: TrialScorecard[] = new Array(jobs.length);
  let cursor = 0;
  let globalCapStopped = false;
  let undrainedRequests = 0;

  const runJob = async (job: Job): Promise<TrialScorecard> => {
    const trialDir = join(outDirAbs, 'trials', job.trialId);
    const wsDir = join(trialDir, 'workspace');
    const stateDir = join(trialDir, 'state');
    const piAgentDir = join(stateDir, 'pi', 'agent');
    mkdirSync(wsDir, { recursive: true });
    mkdirSync(piAgentDir, { recursive: true });
    materializeTaskWorkspace(job.task, wsDir);

    const skippedDueToCap = globalCapStopped;
    const utcNow = new Date().toISOString();
    const transcriptFile = join(trialDir, 'transcript.jsonl');
    const traceFile = join(stateDir, 'gskills-trace.jsonl');

    let runRes = { exit_code: 0, timed_out: false, oom_killed: false, wall_ms: 0, stdout: '', stderr: '' };
    let usage = { usd: 0, input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cap_refused: 0 };

    if (!skippedDueToCap) {
      const slot = 'g' + job.index + '-' + randomBytes(3).toString('hex');
      const proxyKey = runId + ':' + job.trialId;
      const token = 'tok-' + randomBytes(12).toString('hex');
      const containerProxyBase = 'http://host.docker.internal:' + proxy.port + '/' + slot;
      const modelCfg = buildPiModelsConfig(job.model, containerProxyBase, maxOutputTokens);
      writeFileSync(join(piAgentDir, 'models.json'), JSON.stringify(modelCfg.json, null, 2) + '\n');

      await control.bind(slot, proxyKey, token, [job.model]);
      try {
        runRes = await runPiTrialContainer({
          image,
          networkName: netName,
          gateway: net.gateway,
          workspaceDir: wsDir,
          stateDir,
          arm: job.arm,
          gskillsRepoDir,
          catalogMode,
          topGate,
          topK,
          providerArg: modelCfg.providerArg,
          modelArg: modelCfg.modelArg,
          proxyToken: token,
          task: job.task,
          timeoutSec,
          transcriptFile,
        });
      } finally {
        await control.unbind(slot).catch(() => {});
        const meter = await control.finalize(proxyKey, 30_000).catch(() => null);
        if (!meter) {
          undrainedRequests += 1;
        } else {
          if (meter.undrained) undrainedRequests += meter.undrained;
          if (meter.metering_errors) undrainedRequests += meter.metering_errors;
        }
      }

      usage = summarizeUsage(readUsageForKey(proxyKey));
      if (usage.cap_refused > 0) globalCapStopped = true;
    }

    const parsed = skippedDueToCap
      ? {
          turns: 0,
          tool_calls: 0,
          stop_reason: null,
          error_detail: 'skipped after prior cap_stopped',
          resolver_observed: false,
          resolver_error: null,
          resolver_fired: false,
          resolver_top1: null,
          resolver_matches: [],
          loaded_skills: [],
          verified_before_finish: false,
        }
      : parsePiTranscriptAndTrace(runRes.stdout, traceFile);

    // Run separate artifact verifier in isolated --network none --read-only Docker sandbox for executed trials.
    const { grading, hygiene } = runSeparateVerifier(
      job.task,
      wsDir,
      trialDir,
      skippedDueToCap ? { sandboxMode: 'node-permission' } : { sandboxMode: 'docker', dockerImage: image },
    );

    const errorClass = classifyTrialErrorClass({
      arm: job.arm,
      executed: !skippedDueToCap,
      capRefused: usage.cap_refused,
      oomKilled: runRes.oom_killed,
      timedOut: runRes.timed_out,
      exitCode: runRes.exit_code,
      stopReason: parsed.stop_reason,
      resolverObserved: parsed.resolver_observed,
      resolverError: parsed.resolver_error,
      outcomePass: grading.reward.pass,
    });

    const proc: ProcessObservation = {
      should_trigger: job.task.should_trigger,
      bucket: job.task.bucket,
      expected_skills: [...job.task.expected_skills],
      expected_required_helpers: [...(job.task.expected_required_helpers ?? [])],
      resolver_observed: parsed.resolver_observed,
      resolver_error: parsed.resolver_error,
      resolver_fired: parsed.resolver_fired,
      resolver_top1: parsed.resolver_top1,
      resolver_matches: parsed.resolver_matches,
      loaded_skills: parsed.loaded_skills,
      verified_before_finish: parsed.verified_before_finish,
      tool_calls: parsed.tool_calls,
    };
    const eff: EfficiencyObservation = {
      turns: parsed.turns,
      tool_calls: parsed.tool_calls,
      wall_ms: runRes.wall_ms,
      input_tokens: usage.input_tokens,
      output_tokens: usage.output_tokens,
      cache_read_tokens: usage.cache_read_tokens,
      usd: usage.usd,
      infra_error: runRes.oom_killed || runRes.timed_out,
      error_class: errorClass,
      regressive_flips: null,
      cpu_count: cpus().length,
      mem_mb: Math.round(totalmem() / (1024 * 1024)),
      utc_timestamp: utcNow,
    };

    const card = buildTrialScorecard({
      trial_id: job.trialId,
      task_id: job.task.id,
      model: job.model,
      arm: job.arm,
      executed: !skippedDueToCap,
      grading,
      hygiene,
      process: proc,
      efficiency: eff,
    });
    return card;
  };

  try {
    const workers = Array.from({ length: Math.min(concurrency, jobs.length) }, async () => {
      while (cursor < jobs.length) {
        const myIdx = cursor++;
        scorecards[myIdx] = await runJob(jobs[myIdx]);
      }
    });
    await Promise.all(workers);
    const settled = await control.waitForSettled(60_000).catch(() => null);
    if (!settled) {
      undrainedRequests += 1;
    } else if (!settled.settled) {
      undrainedRequests += Math.max(1, settled.inflight + (settled.open_entries ?? 0));
    }
  } finally {
    try { proxy.stop(); } catch {}
    try { closeRun(ledgerPath, runId); } catch {}
    spawnSync('docker', ['network', 'rm', netName], { stdio: 'ignore', timeout: 10_000 });
  }

  // Compute paired regressive flips after joining all completed pairs by (model, task_id), then write scorecards.
  computePairedRegressiveFlips(scorecards);
  for (const card of scorecards) {
    if (!card) continue;
    const trialDir = join(outDirAbs, 'trials', card.trial_id);
    mkdirSync(trialDir, { recursive: true });
    writeFileSync(join(trialDir, 'scorecard.json'), JSON.stringify(card, null, 2) + '\n');
  }

  const vLedger = verifyLedger(ledgerPath);
  const status = ledgerStatus({ ledgerPath, runId });
  const runRow = status.run;
  const allUsage = existsSync(usageLogPath)
    ? readFileSync(usageLogPath, 'utf8')
        .split('\n')
        .filter((l) => l.trim().length > 0)
        .map((l) => JSON.parse(l) as UsageLine)
    : [];
  const proxyUsd = Number(allUsage.reduce((a, l) => a + (Number(l.actual_usd) || 0), 0).toFixed(6));
  const committedUsd = Number((runRow?.committed_usd ?? 0).toFixed(6));
  const diffUsd = Number(Math.abs(committedUsd - (proxyUsd + preflightUsd)).toFixed(6));
  const reconciledExact = vLedger.ok && undrainedRequests === 0 && diffUsd <= 0.00001;

  const byModelArm: RunGskillsEvalSummary['by_model_arm'] = [];
  for (const model of models) {
    for (const arm of arms) {
      const sub = scorecards.filter((c) => c && c.model === model && c.arm === arm);
      byModelArm.push({ model, arm, buckets: aggregateBucketMatrix(sub) });
    }
  }

  const summary: RunGskillsEvalSummary = {
    schema: 'gskills-eval-run/1',
    run_id: runId,
    started_at: startedAt,
    ended_at: new Date().toISOString(),
    cap_usd: capUsd,
    models,
    arms,
    task_ids: tasks.map((t) => t.id),
    gskills_repo_dir: gskillsRepoDir,
    catalog_mode: catalogMode,
    top_gate: topGate,
    reconciliation: {
      ledger_ok: vLedger.ok,
      ledger_problems: vLedger.problems,
      proxy_usage_usd: proxyUsd,
      ledger_committed_usd: committedUsd,
      preflight_usd: Number(preflightUsd.toFixed(6)),
      undrained_requests: undrainedRequests,
      diff_usd: diffUsd,
      reconciled_exact: reconciledExact,
    },
    by_model_arm: byModelArm,
    trials: scorecards,
  };
  writeFileSync(join(outDirAbs, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');

  if (!reconciledExact) {
    throw new Error(
      `Metering reconciliation failed (ledger_ok=${vLedger.ok}, undrained=${undrainedRequests}, diff_usd=${diffUsd}); diagnostic receipt written to ${join(outDirAbs, 'summary.json')}`,
    );
  }
  return summary;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const getArg = (flag: string): string | undefined => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const outDir = getArg('--out-dir');
  if (!outDir) {
    console.error('Usage: bun scripts/gskills-eval/runner.ts --out-dir <dir> [--gskills-repo <dir>] [--cap-usd 15] [--models ...] [--arms plain,gskills] [--tasks ...] [--mode standalone|all] [--top-gate 0.6] [--concurrency 2]');
    process.exit(2);
  }
  const summary = await runGskillsEval({
    outDir,
    runId: getArg('--run-id'),
    capUsd: getArg('--cap-usd') ? Number(getArg('--cap-usd')) : DEFAULT_CAP_USD,
    models: getArg('--models')?.split(',').map((s) => s.trim()).filter(Boolean),
    arms: getArg('--arms')?.split(',').map((s) => s.trim()).filter(Boolean) as EvalArm[] | undefined,
    taskIds: getArg('--tasks')?.split(',').map((s) => s.trim()).filter(Boolean),
    gskillsRepoDir: getArg('--gskills-repo'),
    catalogMode: getArg('--mode') === 'all' ? 'all' : 'standalone',
    topGate: getArg('--top-gate') ? Number(getArg('--top-gate')) : 0.6,
    topK: getArg('--top-k') ? Number(getArg('--top-k')) : 3,
    image: getArg('--image') ?? DEFAULT_PI_IMAGE,
    concurrency: getArg('--concurrency') ? Number(getArg('--concurrency')) : 2,
    timeoutSec: getArg('--timeout-sec') ? Number(getArg('--timeout-sec')) : 300,
    skipPreflight: args.includes('--skip-preflight'),
  });
  console.log(JSON.stringify({ run_id: summary.run_id, trials: summary.trials.length, reconciliation: summary.reconciliation }, null, 2));
}
