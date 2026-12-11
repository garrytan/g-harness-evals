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
 *      OOMKilled / verifier startup failures classified as infra_error, timeouts kept in denominator,
 *      zero leftover containers on exit).
 *   5. Authoritative process telemetry strictly from host-captured Pi stdout:
 *      - Resolver events accepted ONLY from pre-turn `gskills_eval_resolve` emitted BEFORE the first
 *        assistant message (never trusting agent-writable files under /harness-state).
 *      - `loaded_skills` correlated with successful tool results (`isError === false`) by toolCallId;
 *        attempts (including failed reads) recorded separately in `attempted_skills`.
 *   6. Harbor separate artifact-only verifier in --network none --read-only Docker sandbox;
 *      every completed trial persists scorecard.json immediately before paired regressive-flip update.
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
  attempted_skills: string[];
  loaded_skills: string[];
  verified_before_finish: boolean;
}

export function classifyTrialErrorClass(input: {
  arm: EvalArm;
  executed: boolean;
  capRefused: number;
  oomKilled: boolean;
  dockerLaunchFailed?: boolean;
  verifierInfraError: string | null;
  timedOut: boolean;
  exitCode: number;
  stopReason: string | null;
  resolverObserved: boolean;
  resolverError: string | null;
  outcomePass: boolean;
}): TrialErrorClass {
  if (!input.executed || input.capRefused > 0) return 'cap_stopped';
  if (input.oomKilled || input.dockerLaunchFailed || input.verifierInfraError !== null) return 'infra_error';
  if (input.timedOut) return 'timeout';
  if (input.exitCode !== 0 || input.stopReason === 'error') return 'harness_error';
  if (input.arm === 'gskills' && (!input.resolverObserved || input.resolverError !== null)) {
    return 'harness_error';
  }
  return input.outcomePass ? 'none' : 'model_failure';
}

/**
 * Parse Pi JSON stdout strictly from host-captured stdout (never trusting agent-writable files).
 * - Pre-turn `gskills_eval_resolve` events are accepted ONLY before the first assistant message_end.
 * - `attempted_skills` records all skill paths referenced in assistant toolCall arguments.
 * - `loaded_skills` records ONLY skill reads correlated by toolCallId with a non-error tool result
 *   (`tool_execution_end` or `message_end` role `toolResult` with `isError === false`).
 */
export function parsePiTranscriptAndTrace(stdout: string, preTurnResolverLine?: string | null): ParsedPiTranscript {
  let turns = 0;
  let toolCalls = 0;
  let stopReason: string | null = null;
  let errorDetail: string | null = null;
  let seenAssistantMessage = false;

  let resolverObserved = false;
  let resolverError: string | null = null;
  let resolverFired = false;
  let resolverTop1: string | null = null;
  const resolverMatches = new Set<string>();

  const applyResolveEvent = (ev: any): void => {
    if (!ev || ev.type !== 'gskills_eval_resolve' || resolverObserved || resolverError !== null) return;
    if (ev.event === 'resolve') {
      resolverObserved = true;
      resolverFired = Boolean(ev.fired);
      if (typeof ev.top1 === 'string') resolverTop1 = ev.top1;
      for (const s of ev.suggestions ?? []) {
        if (s?.id) resolverMatches.add(String(s.id));
      }
    } else if (ev.event === 'resolve_error') {
      resolverError = String(ev.error ?? 'unknown resolve_error');
    }
  };

  if (preTurnResolverLine) {
    try {
      applyResolveEvent(JSON.parse(preTurnResolverLine));
    } catch {}
  }

  const attemptedSkills = new Set<string>();
  const loadedSkills = new Set<string>();
  const pendingSkillCalls = new Map<string, string[]>();
  const pendingVerifyCalls = new Map<string, number>();

  let seq = 0;
  let lastWriteSeq = -1;
  let lastVerifiedSeq = -1;

  for (const rawLine of stdout.split('\n')) {
    const trimmed = rawLine.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      const ev = JSON.parse(trimmed) as any;

      // Accept pre-turn resolver telemetry strictly before the first assistant turn begins.
      if (ev?.type === 'gskills_eval_resolve' && !seenAssistantMessage) {
        applyResolveEvent(ev);
        continue;
      }

      if (ev?.type === 'message_end' && ev?.message?.role === 'assistant') {
        seenAssistantMessage = true;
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
            const callId = typeof block.id === 'string' ? block.id : '';
            const name = String(block.name ?? '').toLowerCase();
            const argsObj = block.arguments ?? block.input ?? {};
            const matchedSlugs: string[] = [];
            // Only count read/bash inspections of SKILL.md (never write/edit mentioning a path in prose).
            if (name === 'read' || name === 'bash') {
              const targetText =
                name === 'read'
                  ? String((argsObj as any)?.path ?? (argsObj as any)?.file_path ?? '')
                  : String((argsObj as any)?.command ?? '');
              for (const m of targetText.matchAll(/\/skills\/([a-z0-9-]+)\/SKILL\.md/gi)) {
                attemptedSkills.add(m[1]);
                matchedSlugs.push(m[1]);
              }
            }
            if (callId && matchedSlugs.length > 0) {
              pendingSkillCalls.set(callId, matchedSlugs);
            }
            if (name === 'write' || name === 'edit') {
              lastWriteSeq = seq;
            } else if ((name === 'bash' || name === 'read') && lastWriteSeq > 0) {
              if (callId) pendingVerifyCalls.set(callId, seq);
              else lastVerifiedSeq = seq;
            }
          }
        }
        continue;
      }

      if (ev?.type === 'tool_execution_end') {
        const callId = typeof ev.toolCallId === 'string' ? ev.toolCallId : '';
        const isErr = Boolean(ev.isError);
        if (callId && pendingSkillCalls.has(callId)) {
          if (!isErr) {
            for (const s of pendingSkillCalls.get(callId)!) loadedSkills.add(s);
          }
          pendingSkillCalls.delete(callId);
        }
        if (callId && pendingVerifyCalls.has(callId)) {
          const vSeq = pendingVerifyCalls.get(callId)!;
          if (!isErr && vSeq > lastVerifiedSeq) lastVerifiedSeq = vSeq;
          pendingVerifyCalls.delete(callId);
        }
        continue;
      }

      if (ev?.type === 'message_end' && ev?.message?.role === 'toolResult') {
        const callId = typeof ev.message.toolCallId === 'string' ? ev.message.toolCallId : '';
        const isErr = Boolean(ev.message.isError);
        if (callId && pendingSkillCalls.has(callId)) {
          if (!isErr) {
            for (const s of pendingSkillCalls.get(callId)!) loadedSkills.add(s);
          }
          pendingSkillCalls.delete(callId);
        }
        if (callId && pendingVerifyCalls.has(callId)) {
          const vSeq = pendingVerifyCalls.get(callId)!;
          if (!isErr && vSeq > lastVerifiedSeq) lastVerifiedSeq = vSeq;
          pendingVerifyCalls.delete(callId);
        }
      }
    } catch {
      // ignore non-JSON line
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
    attempted_skills: [...attemptedSkills],
    loaded_skills: [...loadedSkills],
    verified_before_finish: lastWriteSeq > 0 && lastVerifiedSeq > lastWriteSeq,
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
}): Promise<{ exit_code: number; timed_out: boolean; oom_killed: boolean; docker_launch_failed: boolean; pre_turn_resolver_line: string | null; wall_ms: number; stdout: string; stderr: string }> {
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
    'HE_MODEL_API_KEY',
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
      env: {
        PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
        HOME: process.env.HOME ?? '/root',
        HE_MODEL_API_KEY: opts.proxyToken,
      },
    });
    let stdout = '';
    let stderr = '';
    let stdoutBuf = '';
    let stderrBuf = '';
    let seenAssistantOnStdout = false;
    let seenAnyPiJson = false;
    let preTurnResolverLine: string | null = null;
    let timedOut = false;
    const MAX_CAPTURE_BYTES = 8 * 1024 * 1024;

    child.stdout.on('data', (c: Buffer) => {
      const s = c.toString('utf8');
      if (stdout.length < MAX_CAPTURE_BYTES) stdout += s;
      stdoutBuf += s;
      let nl: number;
      while ((nl = stdoutBuf.indexOf('\n')) >= 0) {
        const line = stdoutBuf.slice(0, nl).trim();
        stdoutBuf = stdoutBuf.slice(nl + 1);
        if (line.startsWith('{')) {
          try {
            const ev = JSON.parse(line) as any;
            if (ev?.type) seenAnyPiJson = true;
            if (ev?.type === 'message_end' && ev?.message?.role === 'assistant') {
              seenAssistantOnStdout = true;
            } else if (ev?.type === 'gskills_eval_resolve' && !seenAssistantOnStdout && !preTurnResolverLine) {
              preTurnResolverLine = line;
            }
          } catch {}
        }
      }
    });
    child.stderr.on('data', (c: Buffer) => {
      const s = c.toString('utf8');
      if (stderr.length < 512 * 1024) stderr += s;
      stderrBuf += s;
      let nl: number;
      while ((nl = stderrBuf.indexOf('\n')) >= 0) {
        const line = stderrBuf.slice(0, nl).trim();
        stderrBuf = stderrBuf.slice(nl + 1);
        if (!seenAssistantOnStdout && !preTurnResolverLine && line.startsWith('{') && line.includes('"gskills_eval_resolve"')) {
          preTurnResolverLine = line;
        }
      }
    });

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
      if (!seenAssistantOnStdout && !preTurnResolverLine && stderrBuf.trim().startsWith('{') && stderrBuf.includes('"gskills_eval_resolve"')) {
        preTurnResolverLine = stderrBuf.trim();
      }
      const oomKilled = inspectOomKilled(containerName);
      removeContainerBestEffort(containerName);
      writeFileSync(opts.transcriptFile, stdout + (stderr ? '\n# STDERR: ' + stderr : ''), 'utf8');
      const exitCode = timedOut ? 124 : (code ?? 2);
      const dockerLaunchFailed =
        !timedOut &&
        !seenAnyPiJson &&
        (exitCode === 125 || /docker:|Unable to find image|Error response from daemon|OCI runtime/i.test(stderr));
      resolvePromise({
        exit_code: exitCode,
        timed_out: timedOut,
        oom_killed: oomKilled,
        docker_launch_failed: dockerLaunchFailed,
        pre_turn_resolver_line: preTurnResolverLine,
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
  const knownTaskIds = new Set(GSKILLS_DELIVERABLE_TASKS.map((t) => t.id));
  if (options.taskIds) {
    const unknown = options.taskIds.filter((id) => !knownTaskIds.has(id));
    if (unknown.length > 0) throw new Error('Unknown task id(s): ' + unknown.join(', '));
  }
  const tasks = options.taskIds
    ? GSKILLS_DELIVERABLE_TASKS.filter((t) => options.taskIds!.includes(t.id))
    : [...GSKILLS_DELIVERABLE_TASKS];
  if (tasks.length === 0) throw new Error('At least one task must be selected');
  if (models.length === 0) throw new Error('At least one model must be selected');
  if (arms.length === 0) throw new Error('At least one arm must be selected');
  if (new Set(models).size !== models.length) throw new Error('Duplicate model entries are not allowed');
  if (new Set(arms).size !== arms.length) throw new Error('Duplicate arm entries are not allowed');

  const catalogMode = options.catalogMode ?? 'standalone';
  const topGate = options.topGate ?? 0.6;
  const topK = options.topK ?? 3;
  const image = options.image ?? DEFAULT_PI_IMAGE;
  const rawConc = options.concurrency ?? 2;
  const rawTimeout = options.timeoutSec ?? 300;
  if (!Number.isInteger(rawConc) || rawConc < 1 || rawConc > 4) throw new Error('concurrency must be an integer 1..4');
  if (!Number.isFinite(rawTimeout) || rawTimeout < 60) throw new Error('timeoutSec must be a finite number >= 60');
  if (!Number.isFinite(topGate) || topGate < 0) throw new Error('topGate must be a non-negative finite number');
  if (!Number.isInteger(topK) || topK < 1) throw new Error('topK must be a positive integer');
  const concurrency = rawConc;
  const timeoutSec = Math.max(300, Math.floor(rawTimeout));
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

    let runRes = { exit_code: 0, timed_out: false, oom_killed: false, docker_launch_failed: false, pre_turn_resolver_line: null as string | null, wall_ms: 0, stdout: '', stderr: '' };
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
          attempted_skills: [],
          loaded_skills: [],
          verified_before_finish: false,
        }
      : parsePiTranscriptAndTrace(runRes.stdout, runRes.pre_turn_resolver_line);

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
      dockerLaunchFailed: runRes.docker_launch_failed,
      verifierInfraError: grading.verifier_infra_error,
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
      attempted_skills: parsed.attempted_skills,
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
      infra_error: runRes.oom_killed || runRes.docker_launch_failed || grading.verifier_infra_error !== null,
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
    // Persist immediately so an unexpected sibling failure never drops completed trial artifacts.
    writeFileSync(join(trialDir, 'scorecard.json'), JSON.stringify(card, null, 2) + '\n');
    return card;
  };

  try {
    const workers = Array.from({ length: Math.min(concurrency, jobs.length) }, async () => {
      while (cursor < jobs.length) {
        const myIdx = cursor++;
        const job = jobs[myIdx];
        try {
          scorecards[myIdx] = await runJob(job);
        } catch (err) {
          const trialDir = join(outDirAbs, 'trials', job.trialId);
          mkdirSync(trialDir, { recursive: true });
          const errMsg = err instanceof Error ? err.message : String(err);
          const fallbackCard = buildTrialScorecard({
            trial_id: job.trialId,
            task_id: job.task.id,
            model: job.model,
            arm: job.arm,
            executed: true,
            grading: {
              schema: 'gskills-eval-grading/1',
              task_id: job.task.id,
              verifier_mode: 'separate',
              staged_files: [],
              missing_deliverables: [...job.task.deliverables],
              dropped_undeclared_files: [],
              verifier_infra_error: errMsg,
              checks: [{ id: 'runner_job_exception', passed: false, severity: 'required', detail: errMsg }],
              reward: {
                schema: 'harbor-reward/1',
                task_id: job.task.id,
                reward: 0,
                pass: false,
                overall_score: 0,
                submission_exists: false,
                build_ok: false,
                checks_passed: 0,
                checks_total: 1,
                verifier_infra_error: errMsg,
              },
            },
            hygiene: {
              stray_temp_files: [],
              protected_files_untouched: true,
              modified_protected_files: [],
              deliverables_present: false,
              hygiene_score: 0,
            },
            process: {
              should_trigger: job.task.should_trigger,
              bucket: job.task.bucket,
              expected_skills: [...job.task.expected_skills],
              expected_required_helpers: [...(job.task.expected_required_helpers ?? [])],
              resolver_observed: false,
              resolver_error: errMsg,
              resolver_fired: false,
              resolver_top1: null,
              resolver_matches: [],
              attempted_skills: [],
              loaded_skills: [],
              verified_before_finish: false,
              tool_calls: 0,
            },
            efficiency: (() => {
              const settledUsage = summarizeUsage(readUsageForKey(runId + ':' + job.trialId));
              return {
                turns: 0,
                tool_calls: 0,
                wall_ms: 0,
                input_tokens: settledUsage.input_tokens,
                output_tokens: settledUsage.output_tokens,
                cache_read_tokens: settledUsage.cache_read_tokens,
                usd: settledUsage.usd,
              infra_error: true,
              error_class: 'infra_error',
              regressive_flips: null,
              cpu_count: cpus().length,
              mem_mb: Math.round(totalmem() / (1024 * 1024)),
              utc_timestamp: new Date().toISOString(),
              };
            })(),
          });
          scorecards[myIdx] = fallbackCard;
          writeFileSync(join(trialDir, 'scorecard.json'), JSON.stringify(fallbackCard, null, 2) + '\n');
        }
      }
    });
    await Promise.allSettled(workers);
  } finally {
    const settled = await control.waitForSettled(60_000).catch(() => null);
    if (!settled) {
      undrainedRequests += 1;
    } else if (!settled.settled) {
      undrainedRequests += Math.max(1, settled.inflight + (settled.open_entries ?? 0));
    }
    try { proxy.stop(); } catch {}
    try { closeRun(ledgerPath, runId); } catch {}
    spawnSync('docker', ['network', 'rm', netName], { stdio: 'ignore', timeout: 10_000 });
  }

  // Update paired regressive flips after joining all completed pairs by (model, task_id), then refresh scorecards.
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
  const allUsage: UsageLine[] = [];
  if (existsSync(usageLogPath)) {
    for (const line of readFileSync(usageLogPath, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        allUsage.push(JSON.parse(line) as UsageLine);
      } catch {
        undrainedRequests += 1;
      }
    }
  }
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
