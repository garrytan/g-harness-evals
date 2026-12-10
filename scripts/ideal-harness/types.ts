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
}

export type IdealLayerName = 'folding' | 'gskills' | 'memory_notes' | 'lean_review';

export type ArmPresetName = 'plain' | 'folding' | 'memory-review' | 'full-stack';

export const ARM_PRESETS: Record<ArmPresetName, IdealHarnessFlags> = {
  plain: { folding: false, gskills: false, memoryNotes: false, leanReview: false },
  folding: { folding: true, gskills: false, memoryNotes: false, leanReview: false },
  'memory-review': { folding: false, gskills: false, memoryNotes: true, leanReview: true },
  'full-stack': { folding: true, gskills: true, memoryNotes: true, leanReview: true },
};

export interface FoldingLayerConfig {
  /** Nominal context budget in estimated tokens (default 18_000 for multi-turn ablation, 64_000 for long SWE sessions). */
  budgetTokens: number;
  /** Fold older tool outputs once estimated prompt tokens pass this fraction of budgetTokens (default 0.65). */
  triggerRatio: number;
  /** Target fraction of available room after folding (default 0.5). */
  targetRatio: number;
  /** Number of most-recent assistant tool-call steps kept whole (default 2). */
  keepSteps: number;
  /** Minimum char length before a tool output is eligible for folding (default 600). */
  minChars: number;
  /** Max characters returned by unfold(id) so one unfold cannot blow the budget (default 12_000). */
  unfoldCap: number;
  /** Budget utilization threshold at which the 1-line budget warning fires (default 0.85). */
  cueAt: number;
  /** Base overhead estimate in tokens for system prompt + tool definitions (default 1_800). */
  overheadTokens: number;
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
}

export type ExposureEventKind =
  | 'extension_loaded'
  | 'folding_triggered'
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
  | 'lean_review_ran';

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
  /** Detailed counts and diagnostics. */
  budget_warning_triggered: boolean;
  context_compact_called: boolean;
  notes_updated: boolean;
  counts: {
    fold_events: number;
    folded_outputs: number;
    tokens_saved_estimate: number;
    budget_warnings: number;
    context_compact_calls: number;
    unfold_calls: number;
    unfold_hits: number;
    gskills_resolve_calls: number;
    gskills_matched_calls: number;
    gskills_skill_reads: number;
    notes_reads: number;
    notes_updates: number;
    lean_review_calls: number;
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
  budgetTokens: 18_000,
  triggerRatio: 0.65,
  targetRatio: 0.5,
  keepSteps: 2,
  minChars: 600,
  unfoldCap: 12_000,
  cueAt: 0.85,
  overheadTokens: 1_800,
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

export function createDefaultConfig(
  overrides?: Partial<Omit<IdealHarnessConfig, 'flags' | 'folding' | 'gskills' | 'memoryNotes' | 'leanReview'>> & {
    flags?: Partial<IdealHarnessFlags>;
    folding?: Partial<FoldingLayerConfig>;
    gskills?: Partial<GskillsLayerConfig>;
    memoryNotes?: Partial<MemoryNotesLayerConfig>;
    leanReview?: Partial<LeanReviewLayerConfig>;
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
    },
    folding: { ...DEFAULT_FOLDING_CONFIG, ...(overrides?.folding ?? {}) },
    gskills: { ...DEFAULT_GSKILLS_CONFIG, ...(overrides?.gskills ?? {}) },
    memoryNotes: { ...DEFAULT_MEMORY_NOTES_CONFIG, ...(overrides?.memoryNotes ?? {}) },
    leanReview: { ...DEFAULT_LEAN_REVIEW_CONFIG, ...(overrides?.leanReview ?? {}) },
  };
}

/**
 * Parse independent layer flags from argv, strictly stopping at "--" so prompt text
 * after "--" can never accidentally enable or disable any layer.
 */
export function parseFlagsFromArgv(argv: readonly string[]): IdealHarnessFlags {
  const flags: IdealHarnessFlags = {
    folding: false,
    gskills: false,
    memoryNotes: false,
    leanReview: false,
  };
  for (const arg of argv) {
    if (arg === '--') break;
    if (arg === '--folding') flags.folding = true;
    else if (arg === '--no-folding') flags.folding = false;
    else if (arg === '--gskills') flags.gskills = true;
    else if (arg === '--no-gskills') flags.gskills = false;
    else if (arg === '--memory-notes') flags.memoryNotes = true;
    else if (arg === '--no-memory-notes') flags.memoryNotes = false;
    else if (arg === '--lean-review') flags.leanReview = true;
    else if (arg === '--no-lean-review') flags.leanReview = false;
  }
  return flags;
}

export function flagsToCliArgs(flags: IdealHarnessFlags): string[] {
  const args: string[] = [];
  if (flags.folding) args.push('--folding');
  if (flags.gskills) args.push('--gskills');
  if (flags.memoryNotes) args.push('--memory-notes');
  if (flags.leanReview) args.push('--lean-review');
  return args;
}

export function flagsToArmLabel(flags: IdealHarnessFlags): string {
  const parts: string[] = [];
  if (flags.folding) parts.push('F');
  if (flags.gskills) parts.push('S');
  if (flags.memoryNotes) parts.push('M');
  if (flags.leanReview) parts.push('R');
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
