/**
 * Composable Ideal Harness extension for Pi 1.5.0.
 *
 * Mounts up to 5 strictly independent layers toggled by CLI flags or HE_IDEAL_HARNESS_CONFIG:
 *   --folding        Compaction-only append-only folding + unfold(id) + 85% cue + context_compact
 *   --gskills        Offline @gskills/core 1.1.0 v4 skill resolver + resolve_skill(query)
 *   --memory-notes   Compact AGENTS.md + notes/ project-memory rules + read/write tracking
 *   --lean-review    Single-pass pre-finish diff inspection via lean_review (works without .git)
 *   --stop-gate      Clean-room agent_before_settle turn-termination verification stop-gate
 *
 * Flag precedence: explicit programmatic override > CLI (--flag / --no-flag) > HE_IDEAL_HARNESS_CONFIG > false.
 * When a flag is false, its layer registers ZERO tools, ZERO prompt injections, and ZERO hooks.
 */

import { ExposureRecorder } from './exposure.ts';
import { registerFoldingLayer, type FoldingController } from './layers/folding.ts';
import { registerGskillsLayer } from './layers/gskills.ts';
import { registerLeanReviewLayer } from './layers/lean-review.ts';
import { registerMemoryNotesLayer } from './layers/memory-notes.ts';
import { registerStopGateLayer, type StopGateController, type StopGateEvaluatorFn } from './layers/stop-gate.ts';
import {
  createDefaultConfig,
  parseEnvConfig,
  parseFlagOverridesFromArgv,
  parseStopGateCliFromArgv,
  type IdealHarnessConfig,
  type PiExtensionLike,
} from './types.ts';

export interface MountedIdealHarness {
  config: IdealHarnessConfig;
  recorder: ExposureRecorder;
  folding: FoldingController | null;
  gskills: ReturnType<typeof registerGskillsLayer>;
  memoryNotes: ReturnType<typeof registerMemoryNotesLayer>;
  leanReview: ReturnType<typeof registerLeanReviewLayer>;
  stopGate: StopGateController | null;
}

export interface MountIdealHarnessOptions {
  stopGateEvaluator?: StopGateEvaluatorFn;
}

export function resolveRuntimeConfig(
  argv: readonly string[] = process.argv.slice(2),
  env: Record<string, string | undefined> = process.env,
  explicit?: Parameters<typeof createDefaultConfig>[0],
): IdealHarnessConfig {
  const fromEnv = parseEnvConfig(env);
  const cliFlagOverrides = parseFlagOverridesFromArgv(argv);
  const cliStopGate = parseStopGateCliFromArgv(argv);
  const envFlags = fromEnv?.flags;

  const mergedFlags = {
    folding: explicit?.flags?.folding ?? cliFlagOverrides.folding ?? envFlags?.folding ?? false,
    gskills: explicit?.flags?.gskills ?? cliFlagOverrides.gskills ?? envFlags?.gskills ?? false,
    memoryNotes: explicit?.flags?.memoryNotes ?? cliFlagOverrides.memoryNotes ?? envFlags?.memoryNotes ?? false,
    leanReview: explicit?.flags?.leanReview ?? cliFlagOverrides.leanReview ?? envFlags?.leanReview ?? false,
    stopGate: explicit?.flags?.stopGate ?? cliFlagOverrides.stopGate ?? envFlags?.stopGate ?? false,
  };

  const mergedStopGate = { ...(fromEnv?.stopGate ?? {}), ...cliStopGate, ...(explicit?.stopGate ?? {}) };
  if (
    mergedStopGate.maxReminds !== undefined &&
    (!Number.isInteger(mergedStopGate.maxReminds) || mergedStopGate.maxReminds < 0 || mergedStopGate.maxReminds > 5)
  ) {
    throw new Error(`stopGate.maxReminds must be an integer between 0 and 5 (got ${String(mergedStopGate.maxReminds)})`);
  }

  return createDefaultConfig({
    sessionId: explicit?.sessionId ?? fromEnv?.sessionId ?? env.HE_IDEAL_SESSION_ID ?? 'pi-' + process.pid,
    workspaceDir: explicit?.workspaceDir ?? fromEnv?.workspaceDir ?? env.HE_IDEAL_WORKSPACE_DIR ?? process.cwd(),
    exposureLogPath: explicit?.exposureLogPath ?? fromEnv?.exposureLogPath ?? env.HE_IDEAL_EXPOSURE_LOG,
    observePassiveNotes: explicit?.observePassiveNotes ?? fromEnv?.observePassiveNotes ?? true,
    flags: mergedFlags,
    folding: { ...(fromEnv?.folding ?? {}), ...(explicit?.folding ?? {}) },
    gskills: { ...(fromEnv?.gskills ?? {}), ...(explicit?.gskills ?? {}) },
    memoryNotes: { ...(fromEnv?.memoryNotes ?? {}), ...(explicit?.memoryNotes ?? {}) },
    leanReview: { ...(fromEnv?.leanReview ?? {}), ...(explicit?.leanReview ?? {}) },
    stopGate: mergedStopGate,
  });
}

export function mountIdealHarness(
  pi: PiExtensionLike,
  config: IdealHarnessConfig,
  options?: MountIdealHarnessOptions,
): MountedIdealHarness {
  pi.registerFlag('folding', {
    description: 'Enable compaction-only append-only folding + unfold(id) + 85% budget cue + context_compact',
    type: 'boolean',
    default: false,
  });
  pi.registerFlag('gskills', {
    description: 'Enable offline @gskills/core v4 skill resolver + resolve_skill(query)',
    type: 'boolean',
    default: false,
  });
  pi.registerFlag('memory-notes', {
    description: 'Enable compact project-memory notes (AGENTS.md + notes/) session continuity layer',
    type: 'boolean',
    default: false,
  });
  pi.registerFlag('lean-review', {
    description: 'Enable lean single-pass /review pre-finish diff check tool',
    type: 'boolean',
    default: false,
  });
  pi.registerFlag('stop-gate', {
    description: 'Enable clean-room agent_before_settle turn-termination verification stop-gate',
    type: 'boolean',
    default: false,
  });
  pi.registerFlag('stop-gate-model', {
    description: 'Optional provider:model override for --stop-gate (defaults to active session model)',
    type: 'string',
    default: '',
  });
  pi.registerFlag('stop-gate-effort', {
    description: 'Reasoning effort for --stop-gate (low|medium|high; default high)',
    type: 'string',
    default: 'high',
  });
  pi.registerFlag('stop-gate-max-reminds', {
    description: 'Max stop-gate remind cycles per session (default 2)',
    type: 'string',
    default: '2',
  });

  const recorder = new ExposureRecorder(config.sessionId, config.flags, config.exposureLogPath);
  const folding = registerFoldingLayer(pi, config, recorder);
  const gskills = registerGskillsLayer(pi, config, recorder);
  const memoryNotes = registerMemoryNotesLayer(pi, config, recorder);
  const leanReview = registerLeanReviewLayer(pi, config, recorder);
  const stopGate = registerStopGateLayer(pi, config, recorder, options?.stopGateEvaluator);

  recorder.record('extension_loaded', 'core', {
    flags: config.flags,
    registered_tools: recorder.summarize().registered_tools,
    workspace_dir: config.workspaceDir,
  });

  return { config, recorder, folding, gskills, memoryNotes, leanReview, stopGate };
}

export default function idealHarnessExtension(pi: PiExtensionLike): void {
  const config = resolveRuntimeConfig(process.argv.slice(2), process.env);
  mountIdealHarness(pi, config);
}
