/**
 * Shared configuration, toggle flags, arm presets, and exposure instrumentation types
 * for the composable Ideal Harness layer on top of Pi 1.5.0.
 *
 * Pure Node/TypeScript (zero third-party imports) so extension.ts loads cleanly inside
 * isolated Pi 1.5.0 containers with no extra node_modules.
 */

export interface IdealHarnessFlags {
  folding: boolean;
  gskills: boolean;
  memoryNotes: boolean;
  leanReview: boolean;
  stopGate: boolean;
}

export type IdealLayerName = 'folding' | 'gskills' | 'memory_notes' | 'lean_review' | 'stop_gate';

export type ArmPresetName =
  | 'plain'
  | 'folding'
  | 'memory-review'
  | 'folding-memory-review'
  | 'stop-gate'
  | 'full-stack'
  | 'full-stack-stop-gate';

export const ARM_PRESETS: Record<ArmPresetName, IdealHarnessFlags> = {
  plain: { folding: false, gskills: false, memoryNotes: false, leanReview: false, stopGate: false },
  folding: { folding: true, gskills: false, memoryNotes: false, leanReview: false, stopGate: false },
  'memory-review': { folding: false, gskills: false, memoryNotes: true, leanReview: true, stopGate: false },
  'folding-memory-review': { folding: true, gskills: false, memoryNotes: true, leanReview: true, stopGate: false },
  'stop-gate': { folding: false, gskills: false, memoryNotes: false, leanReview: false, stopGate: true },
  'full-stack': { folding: true, gskills: true, memoryNotes: true, leanReview: true, stopGate: false },
  'full-stack-stop-gate': { folding: true, gskills: true, memoryNotes: true, leanReview: true, stopGate: true },
};

export interface FoldingLayerConfig {
  /** Nominal context window budget in estimated tokens (default 200_000 for frontier models). */
  budgetTokens: number;
  /** Compaction threshold fraction of budgetTokens (default 0.60 -> 60% of context window). */
  triggerRatio: number;
  /** Optional explicit token threshold overriding budgetTokens * triggerRatio. */
  compactionThresholdTokens?: number;
  /** Keep conversation history strictly append-only between compaction boundaries (default true). */
  compactionOnly: boolean;
  /** Target fraction of available room after a compaction boundary folds older outputs (default 0.40). */
  targetRatio: number;
  /** Number of most-recent assistant tool-call steps kept whole at compaction boundaries (default 2). */
  keepSteps: number;
  /** Minimum char length before a tool output is eligible for folding at compaction (default 600). */
  minChars: number;
  /** Max characters returned by unfold(id) so one unfold cannot blow the budget (default 12_000). */
  unfoldCap: number;
  /** Budget utilization threshold at which the 1-line tail budget cue fires (default 0.85). */
  cueAt: number;
  /** Base overhead estimate in tokens for system prompt + tool definitions (default 1_800). */
  overheadTokens: number;
  /** Minimum absolute estimated token savings required before an automatic threshold compaction rewrites the prefix (default 2_000). */
  minSavingsTokens?: number;
  /** Minimum fractional estimated token savings of message tokens before an automatic threshold compaction rewrites the prefix (default 0.25). */
  minSavingsRatio?: number;
  /** Minimum hysteresis token growth after a compaction or rejected threshold check before re-checking (default 4_000). */
  minHysteresisTokens?: number;
  /** Parent directory where per-session 0o700 fold stores are created (default os.tmpdir()). */
  baseDir?: string;
}

export interface GskillsLayerConfig {
  /** Path to local offline garrytan/gskills checkout (default ~/.gskills/repo). */
  repoDir?: string;
  /** Writable state directory for @gskills/core local BM25 index (default os.tmpdir()/he-ideal-gskills-state). */
  stateRoot?: string;
  /** Whether to include GBrain-dependent skills in addition to standalone skills (default false). */
  includeBrain: boolean;
  /** Max candidate skills returned per resolution query (default 3). */
  topK: number;
  /** Minimum resolver score required for automatic prompt-start injection (default 4.5). */
  minScore: number;
  /** Optional offline JSON fixture catalog path for deterministic keyless unit tests. */
  fixtureCatalogPath?: string;
}

export interface MemoryNotesLayerConfig {
  /** Root instructions file name (default AGENTS.md). */
  agentsFile: string;
  /** Relative notes directory inside workspace (default notes). */
  notesDir: string;
}

export interface LeanReviewLayerConfig {
  /** Maximum diff characters returned by lean_review tool (default 10_000). */
  maxDiffChars: number;
  /** Maximum individual file size in bytes to snapshot for git-free diffs (default 262_144). */
  maxFileBytes: number;
}

export type StopGateEffort = 'low' | 'medium' | 'high';
export type StopGateDecision = 'none' | 'remind';

export interface StopGateLayerConfig {
  /** Optional canonical provider:model override (e.g. 'anthropic:claude-opus-5-5'); undefined uses main session model. */
  model?: string;
  /** Reasoning effort for the turn-termination stop-gate evaluator (default 'high'). */
  effort: StopGateEffort;
  /** Maximum reminder cycles per session before allowing settlement (default 2). */
  maxReminds: number;
  /** Maximum output tokens for one stop-gate API call (default 8_000). */
  maxTokens: number;
  /** Per-call HTTP timeout in milliseconds (default 300_000; 420_000 preferred for Gemini 4 Neon). */
  timeoutMs: number;
  /** Optional metering proxy base URL (e.g. http://host.docker.internal:PORT/obs-slot). */
  proxyBaseUrl?: string;
  /** Env var holding the observer API/proxy token (default 'HE_STOP_GATE_API_KEY', falls back to 'HE_MODEL_API_KEY'). */
  apiKeyEnvVar?: string;
  /** Maximum transcript characters included in the stop-gate prompt (default 36_000). */
  maxTranscriptChars: number;
}

export interface IdealHarnessConfig {
  sessionId: string;
  workspaceDir: string;
  exposureLogPath?: string;
  /** Observe passive AGENTS.md / notes/*.md reads even when --memory-notes is off (never injects prompts/tools). */
  observePassiveNotes: boolean;
  flags: IdealHarnessFlags;
  folding: FoldingLayerConfig;
  gskills: GskillsLayerConfig;
  memoryNotes: MemoryNotesLayerConfig;
  leanReview: LeanReviewLayerConfig;
  stopGate: StopGateLayerConfig;
}

export type ExposureEventKind =
  | 'extension_loaded'
  | 'folding_triggered'
  | 'folding_prefix_preserved'
  | 'budget_warning_triggered'
  | 'context_compact_called'
  | 'context_compact_applied'
  | 'unfold_called'
  | 'gskills_resolved'
  | 'gskills_skill_read'
  | 'memory_notes_prompt_injected'
  | 'notes_read_attempted'
  | 'notes_updated_attempted'
  | 'notes_read'
  | 'notes_updated'
  | 'lean_review_prompt_injected'
  | 'lean_review_ran'
  | 'stop_gate_checked'
  | 'stop_gate_reminded'
  | 'stop_gate_skipped'
  | 'stop_gate_cap_reached';

export interface ExposureEvent {
  at: string;
  session_id: string;
  kind: ExposureEventKind;
  layer: IdealLayerName | 'core';
  detail: Record<string, unknown>;
}

export interface ExposureSummary {
  flags: IdealHarnessFlags;
  registered_tools: string[];
  /** Required top-level boolean exposure indicators. */
  folding_triggered: boolean;
  unfold_called: boolean;
  gskills_resolved: boolean;
  notes_read: boolean;
  lean_review_ran: boolean;
  stop_gate_checked: boolean;
  stop_gate_reminded: boolean;
  /** Detailed counts and diagnostics. */
  budget_warning_triggered: boolean;
  context_compact_called: boolean;
  notes_updated: boolean;
  counts: {
    fold_events: number;
    folded_outputs: number;
    tokens_saved_estimate: number;
    folding_prefix_preserved_turns: number;
    budget_warnings: number;
    context_compact_calls: number;
    context_compact_cleared_calls: number;
    unfold_calls: number;
    unfold_hits: number;
    gskills_resolve_calls: number;
    gskills_matched_calls: number;
    gskills_skill_reads: number;
    notes_reads: number;
    notes_updates: number;
    lean_review_calls: number;
    stop_gate_calls: number;
    stop_gate_reminds: number;
    stop_gate_errors: number;
    stop_gate_cap_reached: number;
  };
  unfold_ids: string[];
  gskills_matched_ids: string[];
  notes_files_read: string[];
  notes_files_updated: string[];
  layer_activations: Record<IdealLayerName, number>;
}

export interface PiToolDefinition {
  name: string;
  label?: string;
  description: string;
  parameters: Record<string, unknown>;
  execute: (
    toolCallId: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
  ) => Promise<{ content: Array<{ type: 'text'; text: string }>; details?: unknown; isError?: boolean }>;
}

export interface PiExtensionLike {
  registerFlag: (
    name: string,
    options: { description?: string; type: 'boolean' | 'string'; default?: boolean | string },
  ) => void;
  getFlag: (name: string) => boolean | string | undefined;
  registerTool: (tool: PiToolDefinition) => void;
  on: (event: string, handler: (...args: any[]) => any) => (() => void) | void;
}

export const DEFAULT_FOLDING_CONFIG: FoldingLayerConfig = {
  budgetTokens: 200_000,
  triggerRatio: 0.60,
  compactionOnly: true,
  targetRatio: 0.40,
  keepSteps: 2,
  minChars: 600,
  unfoldCap: 12_000,
  cueAt: 0.85,
  overheadTokens: 1_800,
  minSavingsTokens: 2_000,
  minSavingsRatio: 0.25,
  minHysteresisTokens: 4_000,
};

export const DEFAULT_GSKILLS_CONFIG: GskillsLayerConfig = {
  includeBrain: false,
  topK: 3,
  minScore: 4.5,
};

export const DEFAULT_MEMORY_NOTES_CONFIG: MemoryNotesLayerConfig = {
  agentsFile: 'AGENTS.md',
  notesDir: 'notes',
};

export const DEFAULT_LEAN_REVIEW_CONFIG: LeanReviewLayerConfig = {
  maxDiffChars: 10_000,
  maxFileBytes: 262_144,
};

export const DEFAULT_STOP_GATE_CONFIG: StopGateLayerConfig = {
  effort: 'high',
  maxReminds: 2,
  maxTokens: 8_000,
  timeoutMs: 300_000,
  apiKeyEnvVar: 'HE_STOP_GATE_API_KEY',
  maxTranscriptChars: 36_000,
};

export function createDefaultConfig(
  overrides?: Partial<
    Omit<IdealHarnessConfig, 'flags' | 'folding' | 'gskills' | 'memoryNotes' | 'leanReview' | 'stopGate'>
  > & {
    flags?: Partial<IdealHarnessFlags>;
    folding?: Partial<FoldingLayerConfig>;
    gskills?: Partial<GskillsLayerConfig>;
    memoryNotes?: Partial<MemoryNotesLayerConfig>;
    leanReview?: Partial<LeanReviewLayerConfig>;
    stopGate?: Partial<StopGateLayerConfig>;
  },
): IdealHarnessConfig {
  return {
    sessionId: overrides?.sessionId ?? 'session-default',
    workspaceDir: overrides?.workspaceDir ?? process.cwd(),
    exposureLogPath: overrides?.exposureLogPath,
    observePassiveNotes: overrides?.observePassiveNotes ?? true,
    flags: {
      folding: overrides?.flags?.folding ?? false,
      gskills: overrides?.flags?.gskills ?? false,
      memoryNotes: overrides?.flags?.memoryNotes ?? false,
      leanReview: overrides?.flags?.leanReview ?? false,
      stopGate: overrides?.flags?.stopGate ?? false,
    },
    folding: { ...DEFAULT_FOLDING_CONFIG, ...(overrides?.folding ?? {}) },
    gskills: { ...DEFAULT_GSKILLS_CONFIG, ...(overrides?.gskills ?? {}) },
    memoryNotes: { ...DEFAULT_MEMORY_NOTES_CONFIG, ...(overrides?.memoryNotes ?? {}) },
    leanReview: { ...DEFAULT_LEAN_REVIEW_CONFIG, ...(overrides?.leanReview ?? {}) },
    stopGate: { ...DEFAULT_STOP_GATE_CONFIG, ...(overrides?.stopGate ?? {}) },
  };
}

/**
 * Parse ONLY explicitly present layer flags (--foo -> true, --no-foo -> false),
 * leaving omitted flags undefined so CLI --no-* cleanly overrides env config.
 * Strictly stops at "--" so prompt text after "--" can never flip any flag.
 */
export function parseFlagOverridesFromArgv(argv: readonly string[]): Partial<IdealHarnessFlags> {
  const overrides: Partial<IdealHarnessFlags> = {};
  for (const arg of argv) {
    if (arg === '--') break;
    if (arg === '--folding') overrides.folding = true;
    else if (arg === '--no-folding') overrides.folding = false;
    else if (arg === '--gskills') overrides.gskills = true;
    else if (arg === '--no-gskills') overrides.gskills = false;
    else if (arg === '--memory-notes') overrides.memoryNotes = true;
    else if (arg === '--no-memory-notes') overrides.memoryNotes = false;
    else if (arg === '--lean-review') overrides.leanReview = true;
    else if (arg === '--no-lean-review') overrides.leanReview = false;
    else if (arg === '--stop-gate') overrides.stopGate = true;
    else if (arg === '--no-stop-gate') overrides.stopGate = false;
  }
  return overrides;
}

/**
 * Parse independent layer flags from argv, strictly stopping at "--" so prompt text
 * after "--" can never accidentally enable or disable any layer.
 */
export function parseFlagsFromArgv(argv: readonly string[]): IdealHarnessFlags {
  const ov = parseFlagOverridesFromArgv(argv);
  return {
    folding: ov.folding ?? false,
    gskills: ov.gskills ?? false,
    memoryNotes: ov.memoryNotes ?? false,
    leanReview: ov.leanReview ?? false,
    stopGate: ov.stopGate ?? false,
  };
}

export function normalizeStopGateEffort(raw: unknown): StopGateEffort | undefined {
  if (raw === 'low' || raw === 'medium' || raw === 'high') return raw;
  return undefined;
}

/**
 * Parse stop-gate CLI options (--stop-gate-model, --stop-gate-effort, --stop-gate-max-reminds),
 * strictly stopping at "--".
 */
export function parseStopGateCliFromArgv(argv: readonly string[]): Partial<StopGateLayerConfig> {
  const out: Partial<StopGateLayerConfig> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') break;
    if (arg === '--stop-gate-model' && i + 1 < argv.length) {
      const val = argv[++i].trim();
      if (val) out.model = val;
    } else if (arg.startsWith('--stop-gate-model=')) {
      const val = arg.slice('--stop-gate-model='.length).trim();
      if (val) out.model = val;
    } else if (arg === '--stop-gate-effort' && i + 1 < argv.length) {
      const eff = normalizeStopGateEffort(argv[++i].trim().toLowerCase());
      if (eff) out.effort = eff;
    } else if (arg.startsWith('--stop-gate-effort=')) {
      const eff = normalizeStopGateEffort(arg.slice('--stop-gate-effort='.length).trim().toLowerCase());
      if (eff) out.effort = eff;
    } else if (arg === '--stop-gate-max-reminds' && i + 1 < argv.length) {
      const raw = argv[++i];
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 0 || n > 5) {
        throw new Error(`--stop-gate-max-reminds must be an integer between 0 and 5 (got ${raw})`);
      }
      out.maxReminds = n;
    } else if (arg.startsWith('--stop-gate-max-reminds=')) {
      const raw = arg.slice('--stop-gate-max-reminds='.length);
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 0 || n > 5) {
        throw new Error(`--stop-gate-max-reminds must be an integer between 0 and 5 (got ${raw})`);
      }
      out.maxReminds = n;
    }
  }
  return out;
}

export function flagsToCliArgs(
  flags: IdealHarnessFlags,
  stopGate?: Partial<Pick<StopGateLayerConfig, 'model' | 'effort' | 'maxReminds'>>,
): string[] {
  const args: string[] = [];
  if (flags.folding) args.push('--folding');
  if (flags.gskills) args.push('--gskills');
  if (flags.memoryNotes) args.push('--memory-notes');
  if (flags.leanReview) args.push('--lean-review');
  if (flags.stopGate) {
    args.push('--stop-gate');
    if (stopGate?.model) args.push('--stop-gate-model', stopGate.model);
    if (stopGate?.effort) args.push('--stop-gate-effort', stopGate.effort);
    if (stopGate?.maxReminds !== undefined) args.push('--stop-gate-max-reminds', String(stopGate.maxReminds));
  }
  return args;
}

export function flagsToArmLabel(flags: IdealHarnessFlags): string {
  const parts: string[] = [];
  if (flags.folding) parts.push('F');
  if (flags.gskills) parts.push('S');
  if (flags.memoryNotes) parts.push('M');
  if (flags.leanReview) parts.push('R');
  if (flags.stopGate) parts.push('G');
  return parts.length === 0 ? 'plain' : '+' + parts.join('+');
}

export function expectedToolsForFlags(flags: IdealHarnessFlags): string[] {
  const tools: string[] = [];
  if (flags.folding) tools.push('unfold', 'context_compact');
  if (flags.gskills) tools.push('resolve_skill');
  if (flags.leanReview) tools.push('lean_review');
  return tools.sort();
}

export function parseEnvConfig(env: Record<string, string | undefined>): Partial<IdealHarnessConfig> | null {
  const raw = env.HE_IDEAL_HARNESS_CONFIG;
  if (!raw || !raw.trim()) return null;
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('HE_IDEAL_HARNESS_CONFIG must be a JSON object');
  }
  return parsed as Partial<IdealHarnessConfig>;
}
