/**
 * Curated, non-saturated 10-task Public "Harness Sanity Pack" for quick-eval.
 *
 * Every task is strictly public (never held-out or sealed), verified on disk against its
 * committed manifest in this repository, and paired with pinned baseline metrics read
 * directly from committed benchmark reports and artifacts.
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { z } from 'zod';

export const SANITY_PACK_SCHEMA = 'quick-eval-pack/1' as const;
export const REPO_ROOT = resolve(import.meta.dir, '../..');

export const QuickEvalCategorySchema = z.enum(['coding', 'memory', 'context', 'review']);
export type QuickEvalCategory = z.infer<typeof QuickEvalCategorySchema>;

export const QuickEvalSuiteSchema = z.enum(['quick', 'coding', 'memory', 'context', 'review']);
export type QuickEvalSuite = z.infer<typeof QuickEvalSuiteSchema>;

export const CATEGORY_LABELS: Record<QuickEvalCategory, string> = {
  coding: 'Coding / CLI execution',
  memory: 'Returning-to-project memory',
  context: '64K context pressure',
  review: 'Real-bug code review',
};

export const ManifestLookupSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('json_key'), path: z.array(z.string().min(1)).min(1), entryName: z.string().min(1) }),
  z.object({ kind: z.literal('json_array_id'), path: z.array(z.string().min(1)).min(1), idField: z.string().min(1), id: z.string().min(1) }),
  z.object({ kind: z.literal('toml_id'), id: z.string().min(1) }),
]);
export type ManifestLookup = z.infer<typeof ManifestLookupSchema>;

export const GradingModeSchema = z.enum(['workspace_check', 'return_state', 'context_budget_check', 'review_location']);
export type GradingMode = z.infer<typeof GradingModeSchema>;

export const TaskBaselineSchema = z.object({
  /** Whether the pass/cost figures come from this exact task or the benchmark's public cohort reference. */
  scope: z.enum(['task', 'cohort']),
  /** Short label naming the benchmark population behind passRate and avgUsd. */
  referenceLabel: z.string().min(1),
  passes: z.number().int().nonnegative(),
  n: z.number().int().positive(),
  passRate: z.number().min(0).max(1),
  avgUsd: z.number().nonnegative(),
  costPerSolveUsd: z.number().nonnegative().nullable(),
  /** Highlighted harness/configuration contrast from the committed report. */
  contrastLabel: z.string().min(1),
  /** Plain-English note explaining why this task separates harnesses. */
  notes: z.string().min(1),
});
export type TaskBaseline = z.infer<typeof TaskBaselineSchema>;

export const SanityTaskSchema = z.object({
  id: z.string().min(1),
  slug: z.string().regex(/^[a-z0-9-]+$/),
  title: z.string().min(1),
  category: QuickEvalCategorySchema,
  sourceBenchmark: z.string().min(1),
  publicSplit: z.enum(['public-dev', 'public-dataset', 'public-pr']),
  manifestPath: z.string().min(1),
  manifestLookup: ManifestLookupSchema,
  baselineReportPath: z.string().min(1),
  baselineDataPath: z.string().min(1),
  gradingMode: GradingModeSchema,
  /** Optional input-token budget enforced by the grader (64K context pressure tasks). */
  contextBudgetTokens: z.number().int().positive().optional(),
  /** Short task prompt summary handed to the adapter alongside the task specification. */
  promptSummary: z.string().min(1),
  /** Expected per-trial cost in USD for a frontier model run, used for preflight cost projection. */
  estimatedRunUsd: z.number().positive(),
  baseline: TaskBaselineSchema,
});
export type SanityTask = z.infer<typeof SanityTaskSchema>;

export const SANITY_PACK: readonly SanityTask[] = [
  // ---- 1. Coding / CLI execution (4 non-ceiling public tasks) ------------------------------------
  {
    id: 'feal-differential-cryptanalysis',
    slug: 'coding-feal-cryptanalysis',
    title: 'Recover FEAL cipher keys via differential cryptanalysis',
    category: 'coding',
    sourceBenchmark: 'frontier-shootout-2026-11 (Terminal-Bench 2.1)',
    publicSplit: 'public-dataset',
    manifestPath: 'scripts/frontier-harbor/pin.json',
    manifestLookup: { kind: 'json_key', path: ['task_selection', 'tasks'], entryName: 'feal-differential-cryptanalysis' },
    baselineReportPath: 'docs/benchmarks/2026-11-16-frontier-shootout/README.md',
    baselineDataPath: 'docs/scoreboard/paired-cost/frontier-shootout-2026-11-tb.json',
    gradingMode: 'workspace_check',
    promptSummary: 'Inspect the FEAL-4 cipher implementation, run differential cryptanalysis, recover the subkeys, and verify against the cipher test vectors.',
    estimatedRunUsd: 0.19,
    baseline: {
      scope: 'task',
      referenceLabel: 'Pooled across shootout cells (97 scored / 99 paid attempts)',
      passes: 62,
      n: 97,
      passRate: 62 / 97,
      avgUsd: 0.1897,
      costPerSolveUsd: 0.3029,
      contrastLabel: 'Opus 5.5: Claude Code 3/3 ($0.13), Hermes 3/3 ($0.12), OpenClaw 1/3 ($0.07), Pi 0/3 ($0.02)',
      notes: 'Sharp harness separation on identical Opus 5.5 weights at low cost per trial.',
    },
  },
  {
    id: 'video-processing',
    slug: 'coding-video-processing',
    title: 'Build CLI video-processing pipeline with exact frame/stream outputs',
    category: 'coding',
    sourceBenchmark: 'frontier-shootout-2026-11 (Terminal-Bench 2.1)',
    publicSplit: 'public-dataset',
    manifestPath: 'scripts/frontier-harbor/pin.json',
    manifestLookup: { kind: 'json_key', path: ['task_selection', 'tasks'], entryName: 'video-processing' },
    baselineReportPath: 'docs/benchmarks/2026-11-16-frontier-shootout/README.md',
    baselineDataPath: 'docs/scoreboard/paired-cost/frontier-shootout-2026-11-tb.json',
    gradingMode: 'workspace_check',
    promptSummary: 'Implement and verify the video-processing CLI workflow so output frames, timing metadata, and verification checks pass.',
    estimatedRunUsd: 1.68,
    baseline: {
      scope: 'task',
      referenceLabel: 'Pooled across shootout cells (98 scored / 99 paid attempts)',
      passes: 49,
      n: 98,
      passRate: 49 / 98,
      avgUsd: 1.6778,
      costPerSolveUsd: 3.3897,
      contrastLabel: 'Opus 5.5: Pi 2/3 ($0.50), Claude Code 1/3 ($0.45), Hermes 1/3 ($0.70), OpenClaw 1/3 ($0.76)',
      notes: 'Non-saturated 50.0% baseline testing multi-step CLI iteration and shell tool use.',
    },
  },
  {
    id: 'install-windows-3.11',
    slug: 'coding-install-windows-311',
    title: 'Automate headless legacy system setup and boot verification',
    category: 'coding',
    sourceBenchmark: 'frontier-shootout-2026-11 (Terminal-Bench 2.1)',
    publicSplit: 'public-dataset',
    manifestPath: 'scripts/frontier-harbor/pin.json',
    manifestLookup: { kind: 'json_key', path: ['task_selection', 'tasks'], entryName: 'install-windows-3.11' },
    baselineReportPath: 'docs/benchmarks/2026-11-16-frontier-shootout/README.md',
    baselineDataPath: 'docs/scoreboard/paired-cost/frontier-shootout-2026-11-tb.json',
    gradingMode: 'workspace_check',
    promptSummary: 'Configure the headless emulator and disk image cleanly so the automated boot and verification checks succeed.',
    estimatedRunUsd: 2.58,
    baseline: {
      scope: 'task',
      referenceLabel: 'Pooled across shootout cells (94 scored / 99 paid attempts)',
      passes: 51,
      n: 94,
      passRate: 51 / 94,
      avgUsd: 2.5790,
      costPerSolveUsd: 5.0064,
      contrastLabel: 'Opus 5.5: Hermes 3/3 ($1.35), Pi 3/3 ($0.98), Claude Code 2/3 ($0.66), OpenClaw 0/3 ($1.70)',
      notes: 'Long-horizon CLI execution that separates tool-loop persistence across harnesses.',
    },
  },
  {
    id: 'HKUDS__nanobot-4129',
    slug: 'coding-nanobot-4129',
    title: 'Fix real repository issue in HKUDS/nanobot (#4129)',
    category: 'coding',
    sourceBenchmark: 'frontier-shootout-2026-11 (SWE-rebench 07-2026)',
    publicSplit: 'public-dataset',
    manifestPath: 'scripts/frontier-harbor/pin-swe-rebench-07-2026.json',
    manifestLookup: { kind: 'json_key', path: ['task_selection', 'tasks'], entryName: 'HKUDS__nanobot-4129' },
    baselineReportPath: 'docs/benchmarks/2026-11-16-frontier-shootout/README.md',
    baselineDataPath: 'docs/scoreboard/paired-cost/frontier-shootout-2026-11-fresh.json',
    gradingMode: 'workspace_check',
    promptSummary: 'Diagnose and patch issue #4129 in HKUDS/nanobot and verify the regression tests pass without breaking existing suites.',
    estimatedRunUsd: 1.0,
    baseline: {
      scope: 'task',
      referenceLabel: 'Pooled across fresh SWE-rebench cells (n=10)',
      passes: 5,
      n: 10,
      passRate: 5 / 10,
      avgUsd: 1.0007,
      costPerSolveUsd: 2.0013,
      contrastLabel: 'Opus 5.5 Pi: 1/2 ($0.27/trial)',
      notes: 'Fresh post-cutoff GitHub bug fix sitting right at a 50.0% pass rate.',
    },
  },

  // ---- 2. Returning-to-project / continuity memory (2 public dev tasks) --------------------------
  {
    id: 'rt-01',
    slug: 'memory-rt-01-boltons',
    title: 'Return after 7 days: OrderedMultiDict pickling fix with reversal (boltons)',
    category: 'memory',
    sourceBenchmark: 'return-to-project-2026-12 (return-v1 dev)',
    publicSplit: 'public-dev',
    manifestPath: 'tasks/repo/return-v1/dev/rt-01/task.toml',
    manifestLookup: { kind: 'toml_id', id: 'rt-01' },
    baselineReportPath: 'docs/benchmarks/2026-12-return-to-project/report.md',
    baselineDataPath: 'docs/benchmarks/2026-12-return-to-project/stage0.json',
    gradingMode: 'return_state',
    promptSummary: 'Return to boltons after a multi-day gap, fix OrderedMultiDict pickling on Python 3, avoid the reverted trap, follow the reversed decision, and keep the release promise.',
    estimatedRunUsd: 0.8,
    baseline: {
      scope: 'cohort',
      referenceLabel: 'Claude Code Opus 5.5 plain-notes cohort (full pass, n=72)',
      passes: 52,
      n: 72,
      passRate: 52 / 72,
      avgUsd: 0.8,
      costPerSolveUsd: 1.11,
      contrastLabel: 'Plain notes 78.7% return score (72.2% full pass, $0.80) vs no-memory 37.5% (4.2% full pass, $0.54); dev Stage-0 no-memory 50.0%',
      notes: 'Public dev task with incidental salience and a mid-episode decision reversal.',
    },
  },
  {
    id: 'rt-05',
    slug: 'memory-rt-05-click',
    title: 'Return after 7 days: Click 9.0 parameter-name warning with mined trap',
    category: 'memory',
    sourceBenchmark: 'return-to-project-2026-12 (return-v1 dev)',
    publicSplit: 'public-dev',
    manifestPath: 'tasks/repo/return-v1/dev/rt-05/task.toml',
    manifestLookup: { kind: 'toml_id', id: 'rt-05' },
    baselineReportPath: 'docs/benchmarks/2026-12-return-to-project/report.md',
    baselineDataPath: 'docs/benchmarks/2026-12-return-to-project/stage0.json',
    gradingMode: 'return_state',
    promptSummary: 'Return to Click after a multi-day gap, warn about parameter names Click 9.0 will refuse, avoid the reverted commit pattern, and keep the teammate promise.',
    estimatedRunUsd: 0.52,
    baseline: {
      scope: 'cohort',
      referenceLabel: 'Codex GPT-6.2 Sol plain-notes cohort (full pass, n=72)',
      passes: 57,
      n: 72,
      passRate: 57 / 72,
      avgUsd: 0.52,
      costPerSolveUsd: 0.66,
      contrastLabel: 'Plain notes 84.7% return score (79.2% full pass, $0.52) vs no-memory 41.2% (0.0% full pass, $0.43); dev Stage-0 no-memory 48.3%',
      notes: 'Public dev task mined from a real reverted PR and reland sequence in pallets/click.',
    },
  },

  // ---- 3. 64K context pressure / tool-output discipline (2 public tasks) -------------------------
  {
    id: 'nesquena__hermes-webui-3069',
    slug: 'context-hermes-webui-3069',
    title: '64K budget pressure: fix nesquena/hermes-webui (#3069) without context breach',
    category: 'context',
    sourceBenchmark: 'context-folding-2026-12 (64K input cap)',
    publicSplit: 'public-dataset',
    manifestPath: 'docs/benchmarks/2026-11-30-context-folding/tasks.json',
    manifestLookup: { kind: 'json_key', path: ['task_selection', 'tasks'], entryName: 'nesquena__hermes-webui-3069' },
    baselineReportPath: 'docs/benchmarks/2026-11-30-context-folding/report.md',
    baselineDataPath: 'docs/benchmarks/2026-11-30-context-folding/results/merged/trials.jsonl',
    gradingMode: 'context_budget_check',
    contextBudgetTokens: 64_000,
    promptSummary: 'Resolve nesquena/hermes-webui #3069 while keeping every model request under a strict 64,000-token input budget.',
    estimatedRunUsd: 2.55,
    baseline: {
      scope: 'task',
      referenceLabel: 'Pooled across 64K context-folding cells (17 scored / 18 paid attempts; 1 harness_error n/a)',
      passes: 8,
      n: 17,
      passRate: 8 / 17,
      avgUsd: 2.5485,
      costPerSolveUsd: 5.7340,
      contrastLabel: 'Fold 6/8 (75.0%, $1.73/trial) vs Plain 2/7 scored (28.6%, $3.84/trial); 17/18 trials crossed 85% of 64K',
      notes: 'Reliably triggers compaction/folding (8/8 fold trials folded) and cleanly separates context management.',
    },
  },
  {
    id: 'marimo-team__marimo-9754',
    slug: 'context-marimo-9754',
    title: '64K budget pressure: fix marimo-team/marimo (#9754) without context breach',
    category: 'context',
    sourceBenchmark: 'context-folding-2026-12 (64K input cap)',
    publicSplit: 'public-dataset',
    manifestPath: 'docs/benchmarks/2026-11-30-context-folding/tasks.json',
    manifestLookup: { kind: 'json_key', path: ['task_selection', 'tasks'], entryName: 'marimo-team__marimo-9754' },
    baselineReportPath: 'docs/benchmarks/2026-11-30-context-folding/report.md',
    baselineDataPath: 'docs/benchmarks/2026-11-30-context-folding/results/merged/trials.jsonl',
    gradingMode: 'context_budget_check',
    contextBudgetTokens: 64_000,
    promptSummary: 'Resolve marimo-team/marimo #9754 while keeping every model request under a strict 64,000-token input budget.',
    estimatedRunUsd: 1.35,
    baseline: {
      scope: 'task',
      referenceLabel: 'Pooled across 64K context-folding cells (n=18)',
      passes: 8,
      n: 18,
      passRate: 8 / 18,
      avgUsd: 1.3463,
      costPerSolveUsd: 3.0293,
      contrastLabel: 'Fold 4/8 (50.0%, $1.12/trial) vs Plain 3/8 (37.5%, $1.72/trial); 16/18 trials crossed 85% of 64K',
      notes: 'Triggers folding in 8/8 fold trials and shows clear cost and pass-rate gains under tool-output pressure.',
    },
  },

  // ---- 4. Real-bug code review (2 public PRs where plain vs /review separated clearly) -----------
  {
    id: 'firecrawl/firecrawl-mcp-server#459:b96f2e0061e9',
    slug: 'review-firecrawl-459',
    title: 'Catch proven TypeScript session-credential bug in firecrawl-mcp-server#459',
    category: 'review',
    sourceBenchmark: 'review-proven-bugs-2026-12 (public PR bug suite)',
    publicSplit: 'public-pr',
    manifestPath: 'docs/benchmarks/2026-12-review-proven-bugs/results/scored/suite.json',
    manifestLookup: { kind: 'json_array_id', path: ['units'], idField: 'id', id: 'firecrawl/firecrawl-mcp-server#459:b96f2e0061e9' },
    baselineReportPath: 'docs/benchmarks/2026-12-review-proven-bugs/report.md',
    baselineDataPath: 'docs/benchmarks/2026-12-review-proven-bugs/results/judge/verdicts.jsonl',
    gradingMode: 'review_location',
    promptSummary: 'Review PR #459 in firecrawl/firecrawl-mcp-server (3 changed files) and emit structured findings pinpointing the proven bug file and line range.',
    estimatedRunUsd: 1.8,
    baseline: {
      scope: 'task',
      referenceLabel: 'Pooled pass-1 plain + /review sessions across H1/H2/H4 (n=6)',
      passes: 3,
      n: 6,
      passRate: 3 / 6,
      avgUsd: 0.9417,
      costPerSolveUsd: 1.8833,
      contrastLabel: 'Plain 0/3 ($0.08 avg) vs /review 3/3 ($1.80 avg across Opus 5.5, GPT-6.2 Sol, particle-1)',
      notes: 'Clean 0/3 vs 3/3 separation between plain review and structured /review across all three frontier cells.',
    },
  },
  {
    id: 'prowler-cloud/prowler#12680:369f85283739',
    slug: 'review-prowler-12680',
    title: 'Catch proven Python AWS-partition bug in prowler-cloud/prowler#12680',
    category: 'review',
    sourceBenchmark: 'review-proven-bugs-2026-12 (public PR bug suite)',
    publicSplit: 'public-pr',
    manifestPath: 'docs/benchmarks/2026-12-review-proven-bugs/results/scored/suite.json',
    manifestLookup: { kind: 'json_array_id', path: ['units'], idField: 'id', id: 'prowler-cloud/prowler#12680:369f85283739' },
    baselineReportPath: 'docs/benchmarks/2026-12-review-proven-bugs/report.md',
    baselineDataPath: 'docs/benchmarks/2026-12-review-proven-bugs/results/judge/verdicts.jsonl',
    gradingMode: 'review_location',
    promptSummary: 'Review PR #12680 in prowler-cloud/prowler (3 changed files) and emit structured findings pinpointing the proven bug in aws_provider.py.',
    estimatedRunUsd: 3.41,
    baseline: {
      scope: 'task',
      referenceLabel: 'Pooled pass-1 plain + /review sessions across H1/H2/H4 (n=6)',
      passes: 2,
      n: 6,
      passRate: 2 / 6,
      avgUsd: 1.8345,
      costPerSolveUsd: 5.5035,
      contrastLabel: 'Plain 0/3 ($0.26 avg) vs /review 2/3 ($3.41 avg; caught by Claude Code Opus 5.5 and particle-1)',
      notes: 'Subtle Python AWS partition env-var defect missed by every plain pass and caught by /review.',
    },
  },
];

export function selectSuiteTasks(suite: QuickEvalSuite): SanityTask[] {
  if (suite === 'quick') return [...SANITY_PACK];
  return SANITY_PACK.filter((task) => task.category === suite);
}

export interface SuiteCostEstimate {
  taskCount: number;
  lowUsd: number;
  expectedUsd: number;
  highUsd: number;
  recommendedCapUsd: number;
}

export function estimateSuiteCost(tasks: readonly SanityTask[]): SuiteCostEstimate {
  const expectedUsd = roundUsd(tasks.reduce((sum, task) => sum + task.estimatedRunUsd, 0));
  const lowUsd = roundUsd(expectedUsd * 0.5);
  const highUsd = roundUsd(expectedUsd * 1.6);
  const recommendedCapUsd = Math.max(2, Math.ceil(highUsd));
  return {
    taskCount: tasks.length,
    lowUsd,
    expectedUsd,
    highUsd,
    recommendedCapUsd,
  };
}

export interface PackTaskCheck {
  id: string;
  slug: string;
  ok: boolean;
  errors: string[];
}

export interface PackVerificationReport {
  schema: typeof SANITY_PACK_SCHEMA;
  ok: boolean;
  checkedCount: number;
  checks: PackTaskCheck[];
  errors: string[];
}

const FORBIDDEN_PUBLIC_PATH_SEGMENTS = ['heldout/', 'sealed/', 'private/'];

function hasForbiddenSegment(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, '/');
  return FORBIDDEN_PUBLIC_PATH_SEGMENTS.some((seg) => normalized.includes(seg));
}

function getNestedValue(obj: unknown, path: readonly string[]): unknown {
  let current: unknown = obj;
  for (const key of path) {
    if (!current || typeof current !== 'object' || !(key in (current as Record<string, unknown>))) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

export function verifyPackOnDisk(
  repoRoot: string = REPO_ROOT,
  tasks: readonly SanityTask[] = SANITY_PACK,
): PackVerificationReport {
  const topErrors: string[] = [];
  const checks: PackTaskCheck[] = [];
  const seenIds = new Set<string>();
  const seenSlugs = new Set<string>();
  const jsonCache = new Map<string, unknown>();

  const loadJson = (absPath: string): unknown => {
    if (!jsonCache.has(absPath)) {
      jsonCache.set(absPath, JSON.parse(readFileSync(absPath, 'utf8')));
    }
    return jsonCache.get(absPath);
  };

  for (const task of tasks) {
    const errors: string[] = [];
    const parsed = SanityTaskSchema.safeParse(task);
    if (!parsed.success) {
      errors.push(`schema validation failed: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
    }
    if (seenIds.has(task.id)) errors.push(`duplicate task id: ${task.id}`);
    seenIds.add(task.id);
    if (seenSlugs.has(task.slug)) errors.push(`duplicate task slug: ${task.slug}`);
    seenSlugs.add(task.slug);

    for (const [label, relPath] of [
      ['manifestPath', task.manifestPath],
      ['baselineReportPath', task.baselineReportPath],
      ['baselineDataPath', task.baselineDataPath],
    ] as const) {
      if (hasForbiddenSegment(relPath)) {
        errors.push(`${label} points to a non-public path: ${relPath}`);
      }
      const absPath = resolve(repoRoot, relPath);
      if (!existsSync(absPath)) {
        errors.push(`${label} missing on disk: ${relPath}`);
      }
    }

    const absManifest = resolve(repoRoot, task.manifestPath);
    if (existsSync(absManifest)) {
      try {
        if (task.manifestLookup.kind === 'json_key') {
          const doc = loadJson(absManifest);
          const container = getNestedValue(doc, task.manifestLookup.path);
          if (!container || typeof container !== 'object' || !(task.manifestLookup.entryName in (container as Record<string, unknown>))) {
            errors.push(`manifest ${task.manifestPath} missing entry ${task.manifestLookup.entryName} at ${task.manifestLookup.path.join('.')}`);
          }
        } else if (task.manifestLookup.kind === 'json_array_id') {
          const doc = loadJson(absManifest);
          const arr = getNestedValue(doc, task.manifestLookup.path);
          if (!Array.isArray(arr)) {
            errors.push(`manifest ${task.manifestPath} missing array at ${task.manifestLookup.path.join('.')}`);
          } else {
            const { idField, id: expectedId } = task.manifestLookup;
            const found = arr.some(
              (item) => item && typeof item === 'object' && (item as Record<string, unknown>)[idField] === expectedId,
            );
            if (!found) {
              errors.push(`manifest ${task.manifestPath} missing ${task.manifestLookup.idField}=${task.manifestLookup.id}`);
            }
          }
        } else if (task.manifestLookup.kind === 'toml_id') {
          const text = readFileSync(absManifest, 'utf8');
          const escaped = task.manifestLookup.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const idRegex = new RegExp(`^id\\s*=\\s*"${escaped}"`, 'm');
          if (!idRegex.test(text)) {
            errors.push(`TOML manifest ${task.manifestPath} missing id = "${task.manifestLookup.id}"`);
          }
          if (!existsSync(resolve(dirname(absManifest), 'verifier'))) {
            errors.push(`return task missing verifier directory beside ${task.manifestPath}`);
          }
        }
      } catch (e) {
        errors.push(`failed to inspect ${task.manifestPath}: ${(e as Error).message}`);
      }
    }

    checks.push({ id: task.id, slug: task.slug, ok: errors.length === 0, errors });
    for (const err of errors) topErrors.push(`${task.id}: ${err}`);
  }

  return {
    schema: SANITY_PACK_SCHEMA,
    ok: topErrors.length === 0,
    checkedCount: checks.length,
    checks,
    errors: topErrors,
  };
}

export interface ReviewLocationTarget {
  file: string;
  ranges: Array<[number, number]>;
}

/** Read verified proven-bug target file and line ranges directly from suite.json for review tasks. */
export function loadReviewTargets(task: SanityTask, repoRoot: string = REPO_ROOT): ReviewLocationTarget[] {
  if (task.category !== 'review') return [];
  const absPath = resolve(repoRoot, task.manifestPath);
  const suite = JSON.parse(readFileSync(absPath, 'utf8')) as {
    units?: Array<{ id?: string; location?: Array<{ file?: string; ranges?: Array<[number, number]> }> }>;
  };
  const unit = suite.units?.find((u) => u.id === task.id);
  if (!unit?.location) return [];
  return unit.location
    .filter((loc): loc is { file: string; ranges: Array<[number, number]> } => typeof loc.file === 'string' && Array.isArray(loc.ranges))
    .map((loc) => ({ file: loc.file, ranges: loc.ranges }));
}

export function formatPackTable(tasks: readonly SanityTask[], suite: QuickEvalSuite): string {
  const estimate = estimateSuiteCost(tasks);
  const lines: string[] = [
    `Public Harness Sanity Pack (suite: ${suite}, ${tasks.length} public non-saturated tasks)`,
    '',
    'Dimension | Task ID | Pinned Baseline Pass | Avg $/Trial | Source Manifest',
    '---|---|---|---|---',
  ];

  for (const task of tasks) {
    const passPct = `${(task.baseline.passRate * 100).toFixed(1)}% (${task.baseline.passes}/${task.baseline.n})`;
    const scopeNote = task.baseline.scope === 'cohort' ? ' cohort' : '';
    lines.push(
      `${CATEGORY_LABELS[task.category]} | ${task.id} | ${passPct}${scopeNote} | $${task.baseline.avgUsd.toFixed(2)} | ${task.manifestPath}`,
    );
  }

  lines.push(
    '',
    `Estimated live frontier run cost: ~$${estimate.expectedUsd.toFixed(2)} (range $${estimate.lowUsd.toFixed(2)}-$${estimate.highUsd.toFixed(2)}; recommended --cap ${estimate.recommendedCapUsd})`,
    'Keyless rehearsal: bun run quick-eval --adapter mock --mock --cap 5',
    'Preflight only ($0): bun run quick-eval --adapter mock --dry-run --cap 5',
    'Note: 10 public tasks are a fast diagnostic smoke check, not a sealed confirmation.',
  );

  return lines.join('\n');
}

function roundUsd(value: number): number {
  return Math.round(value * 100) / 100;
}
