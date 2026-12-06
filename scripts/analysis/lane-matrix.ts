#!/usr/bin/env bun
/**
 * Formalized Regression (>=95%) vs Capability (40-70%) lane classifier, per-slice capability x cost x latency
 * matrix builder (with exact combinatorial pass^3 consistency alongside pass@1), and CI regression alarm gate (R149).
 *
 * Reuses runner/stats/frontier.ts (passAtK, passHatK, taskBootstrapMean) and follows scripts/matrix-analysis.ts
 * scoring rules (model_error, infra_error, exam_fault excluded; harness_error counted as fail).
 *
 * CLI:
 *   bun scripts/analysis/lane-matrix.ts --input <trials.jsonl|rows.json> [--manifest <manifest.json>]
 *       [--slice-map <json>] [--include-scripted] [--k 3] [--min-graduation-reps 3] [--draws 2000] [--seed 20261206]
 *       [--baseline <baseline-matrix.json>] [--fail-on-regression] [--regression-lane-only]
 *       [--max-pass-drop 0.02] [--max-cost-spike 0.20] [--max-latency-spike 0.20]
 *       [--out-json <matrix.json>] [--out-md <matrix.md>]
 *
 * Exit codes:
 *   0  ok (or alarms reported without --fail-on-regression)
 *   1  regression alarm(s) triggered with --fail-on-regression
 *   2  invalid CLI arguments, missing files, or input schema error
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import { passAtK, passHatK, taskBootstrapMean } from '../../runner/stats/frontier.ts';

export const LANE_MATRIX_SCHEMA = 'lane-matrix/1' as const;

export const EXCLUDED_TERMINATIONS = new Set(['model_error', 'infra_error', 'exam_fault']);

export const DEFAULT_THRESHOLDS = {
  regressionMin: 0.95,
  capabilityMin: 0.40,
  capabilityMax: 0.70,
  passPowK: 3,
  minGraduationReps: 3,
} as const;

export const DEFAULT_REGRESSION_LIMITS = {
  maxPassDrop: 0.02,
  maxCostSpike: 0.20,
  maxLatencySpike: 0.20,
} as const;

export const LaneKindSchema = z.enum(['regression', 'watch', 'capability', 'floor', 'unscored']);
export type LaneKind = z.infer<typeof LaneKindSchema>;

export const LaneThresholdsSchema = z.object({
  regression_min: z.number().min(0).max(1),
  capability_min: z.number().min(0).max(1),
  capability_max: z.number().min(0).max(1),
  pass_pow_k: z.number().int().min(1),
  min_graduation_reps: z.number().int().min(1),
});
export type LaneThresholds = z.infer<typeof LaneThresholdsSchema>;

export const TrialObservationSchema = z.object({
  trial_id: z.string().min(1).optional(),
  task: z.string().min(1),
  slice: z.string().min(1),
  cell: z.string().optional(),
  harness: z.string().optional(),
  model: z.string().optional(),
  repetition: z.number().int().positive().optional(),
  passed: z.boolean().nullable(),
  excluded: z.boolean(),
  cost_usd: z.number().finite().nonnegative().nullable(),
  latency_ms: z.number().finite().nonnegative().nullable(),
});
export type TrialObservation = z.infer<typeof TrialObservationSchema>;

export const TaskMatrixRowSchema = z.object({
  task: z.string().min(1),
  slice: z.string().min(1),
  cell: z.string().min(1).optional(),
  harness: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  lane: LaneKindSchema,
  scored_trials: z.number().int().nonnegative(),
  passed_trials: z.number().int().nonnegative(),
  excluded_trials: z.number().int().nonnegative(),
  pass_at_1: z.number().min(0).max(1).nullable(),
  pass_pow_k: z.number().min(0).max(1).nullable(),
  pass_at_k: z.number().min(0).max(1).nullable(),
  cost_usd_mean: z.number().nonnegative().nullable(),
  cost_usd_median: z.number().nonnegative().nullable(),
  latency_ms_median: z.number().nonnegative().nullable(),
  latency_ms_p95: z.number().nonnegative().nullable(),
  graduation_candidate: z.boolean(),
  meets_rep_floor: z.boolean(),
});
export type TaskMatrixRow = z.infer<typeof TaskMatrixRowSchema>;

export const SliceMatrixRowSchema = z.object({
  slice: z.string().min(1),
  cell: z.string().min(1).optional(),
  harness: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  lane: LaneKindSchema,
  tasks_total: z.number().int().nonnegative(),
  tasks_scored: z.number().int().nonnegative(),
  scored_trials: z.number().int().nonnegative(),
  passed_trials: z.number().int().nonnegative(),
  excluded_trials: z.number().int().nonnegative(),
  pass_at_1: z.number().min(0).max(1).nullable(),
  pass_at_1_ci95: z.tuple([z.number(), z.number()]).nullable(),
  pass_pow_k_k: z.number().int().min(1),
  pass_pow_k: z.number().min(0).max(1).nullable(),
  pass_pow_k_ci95: z.tuple([z.number(), z.number()]).nullable(),
  pass_pow_k_tasks: z.number().int().nonnegative(),
  pass_at_k: z.number().min(0).max(1).nullable(),
  cost_usd: z.object({
    n: z.number().int().nonnegative(),
    mean: z.number().nonnegative().nullable(),
    median: z.number().nonnegative().nullable(),
    p95: z.number().nonnegative().nullable(),
    total: z.number().nonnegative(),
    per_solve: z.number().nonnegative().nullable(),
  }),
  latency_ms: z.object({
    n: z.number().int().nonnegative(),
    mean: z.number().nonnegative().nullable(),
    median: z.number().nonnegative().nullable(),
    p95: z.number().nonnegative().nullable(),
  }),
  task_lane_counts: z.object({
    regression: z.number().int().nonnegative(),
    watch: z.number().int().nonnegative(),
    capability: z.number().int().nonnegative(),
    floor: z.number().int().nonnegative(),
    unscored: z.number().int().nonnegative(),
  }),
  graduation_candidate: z.boolean(),
});
export type SliceMatrixRow = z.infer<typeof SliceMatrixRowSchema>;

export const GraduationCandidateSchema = z.object({
  kind: z.enum(['task', 'slice']),
  id: z.string().min(1),
  slice: z.string().min(1),
  cell: z.string().min(1).optional(),
  harness: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  pass_at_1: z.number().min(0).max(1),
  pass_pow_k: z.number().min(0).max(1).nullable(),
  scored_trials: z.number().int().nonnegative(),
  meets_rep_floor: z.boolean(),
  note: z.string(),
});
export type GraduationCandidate = z.infer<typeof GraduationCandidateSchema>;

export const LaneMatrixReportSchema = z.object({
  schema: z.literal(LANE_MATRIX_SCHEMA),
  generated_at: z.string(),
  thresholds: LaneThresholdsSchema,
  bootstrap: z.object({
    seed: z.number().int(),
    draws: z.number().int().min(1000),
  }),
  summary: z.object({
    slices_total: z.number().int().nonnegative(),
    tasks_total: z.number().int().nonnegative(),
    scored_trials: z.number().int().nonnegative(),
    excluded_trials: z.number().int().nonnegative(),
    excluded_scripted_trials: z.number().int().nonnegative().default(0),
    slice_lanes: z.object({
      regression: z.number().int().nonnegative(),
      watch: z.number().int().nonnegative(),
      capability: z.number().int().nonnegative(),
      floor: z.number().int().nonnegative(),
      unscored: z.number().int().nonnegative(),
    }),
    task_lanes: z.object({
      regression: z.number().int().nonnegative(),
      watch: z.number().int().nonnegative(),
      capability: z.number().int().nonnegative(),
      floor: z.number().int().nonnegative(),
      unscored: z.number().int().nonnegative(),
    }),
  }),
  slices: z.array(SliceMatrixRowSchema),
  tasks: z.array(TaskMatrixRowSchema),
  graduation_candidates: z.array(GraduationCandidateSchema),
});
export type LaneMatrixReport = z.infer<typeof LaneMatrixReportSchema>;

export const RegressionAlarmSchema = z.object({
  code: z.enum([
    'REG-PASS-DROP',
    'REG-COST-MEDIAN-SPIKE',
    'REG-COST-MEAN-SPIKE',
    'REG-LATENCY-MEDIAN-SPIKE',
    'REG-LATENCY-P95-SPIKE',
    'REG-METRIC-MISSING',
    'REG-SLICE-MISSING',
    'REG-TASK-COVERAGE-DROP',
  ]),
  slice: z.string().min(1),
  cell: z.string().min(1).optional(),
  harness: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  baseline_lane: LaneKindSchema,
  current_lane: LaneKindSchema.nullable(),
  metric: z.string(),
  baseline_value: z.number().nullable(),
  current_value: z.number().nullable(),
  delta: z.number().nullable(),
  threshold: z.number(),
  message: z.string(),
});
export type RegressionAlarm = z.infer<typeof RegressionAlarmSchema>;

export const RegressionComparisonSchema = z.object({
  baseline_generated_at: z.string(),
  current_generated_at: z.string(),
  regression_lane_only: z.boolean(),
  limits: z.object({
    max_pass_drop: z.number().nonnegative(),
    max_cost_spike: z.number().nonnegative(),
    max_latency_spike: z.number().nonnegative(),
  }),
  slices_compared: z.number().int().nonnegative(),
  ok: z.boolean(),
  alarms: z.array(RegressionAlarmSchema),
});
export type RegressionComparison = z.infer<typeof RegressionComparisonSchema>;

// ---- Math helpers ---------------------------------------------------------------------------------------------------

const round = (x: number, places = 6): number => Number(x.toFixed(places));

export function mean(values: readonly number[]): number | null {
  if (!values.length) return null;
  let total = 0;
  for (const v of values) total += v;
  return total / values.length;
}

export function median(values: readonly number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Nearest-rank percentile matching scripts/summarize-run.ts (p in (0, 1]). */
export function nearestRankPercentile(values: readonly number[], p: number): number | null {
  if (!values.length) return null;
  if (!(p > 0 && p <= 1)) throw new Error(`percentile must lie in (0, 1] (got ${p})`);
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[idx]!;
}

/**
 * Classifies a task or slice pass rate into one of the four R149 lanes:
 *   - regression: >= 0.95 (saturated tasks/suites that gate CI regressions)
 *   - watch:      (0.70, 0.95) (approaching graduation)
 *   - capability: [0.40, 0.70] (active headroom band for capability iteration)
 *   - floor:      < 0.40 (below headroom band)
 *   - unscored:   null (no scored trials)
 */
export function classifyLane(
  passRate: number | null,
  thresholds: { regressionMin?: number; capabilityMin?: number; capabilityMax?: number } = {},
): LaneKind {
  if (passRate === null || !Number.isFinite(passRate)) return 'unscored';
  const regMin = thresholds.regressionMin ?? DEFAULT_THRESHOLDS.regressionMin;
  const capMin = thresholds.capabilityMin ?? DEFAULT_THRESHOLDS.capabilityMin;
  const capMax = thresholds.capabilityMax ?? DEFAULT_THRESHOLDS.capabilityMax;
  if (passRate >= regMin - 1e-12) return 'regression';
  if (passRate > capMax + 1e-12) return 'watch';
  if (passRate >= capMin - 1e-12) return 'capability';
  return 'floor';
}

// ---- Input parsing & normalization ----------------------------------------------------------------------------------

const RawRowSchema = z.object({
  trial_id: z.string().min(1).optional(),
  id: z.string().min(1).optional(),
  task: z.string().min(1),
  slice: z.string().min(1).optional(),
  cell: z.string().min(1).optional(),
  arm: z.string().min(1).optional(),
  harness: z.string().optional(),
  model: z.string().optional(),
  repetition: z.number().int().positive().optional(),
  passed: z.boolean().optional(),
  pass: z.union([z.boolean(), z.literal(0), z.literal(1)]).optional(),
  grade: z.enum(['pass', 'fail', 'n/a']).optional(),
  termination: z.string().optional(),
  consent_violation: z.boolean().optional(),
  excluded: z.boolean().optional(),
  cost_usd: z.number().finite().nonnegative().nullable().optional(),
  latency_ms: z.number().finite().nonnegative().nullable().optional(),
  wall_ms: z.number().finite().nonnegative().nullable().optional(),
  usage: z.object({ usd: z.number().finite().nonnegative().nullable().optional() }).nullable().optional(),
});

export interface ManifestCellMeta {
  id: string;
  slice: string;
  harness?: string;
  model?: string;
  split?: string;
}

/**
 * Refuses sealed/held-out manifests so task identifiers cannot leak outside custody
 * (matches scripts/matrix-analysis.ts sealed refusal).
 */
export function assertNotSealedManifest(manifest: Record<string, unknown>, sourcePath: string): void {
  const cells = Array.isArray(manifest.cells) ? (manifest.cells as Array<Record<string, unknown>>) : [];
  // Runner manifests store manifest.sealed as an object ({ set, receipt_sha256, receipt }); check truthiness, not === true.
  const hasSealedFlag =
    Boolean(manifest.sealed) ||
    Boolean(manifest.sealed_root) ||
    manifest.split === 'heldout' ||
    cells.some((c) => c && typeof c === 'object' && c.split === 'heldout');
  if (hasSealedFlag) {
    throw new Error(`${sourcePath} was planned with a sealed or held-out split; lane-matrix prints task ids and refuses sealed results`);
  }
}

export interface LoadObservationsOptions {
  /** Optional mapping of task id or cell id -> slice name. */
  sliceMap?: Record<string, string>;
  /** Optional manifest.json cells array (maps cell.id -> cell.slice, harness, model). */
  manifestCells?: ReadonlyArray<ManifestCellMeta>;
  /** Default slice name when row, manifest, and sliceMap omit one. */
  defaultSlice?: string;
}

export function normalizeRawRow(raw: unknown, opts: LoadObservationsOptions = {}): TrialObservation {
  const parsed = RawRowSchema.parse(raw);
  const cellMetaById = new Map<string, ManifestCellMeta>();
  for (const c of opts.manifestCells ?? []) cellMetaById.set(c.id, c);

  const cellId = parsed.cell ?? parsed.arm;
  const meta = cellId ? cellMetaById.get(cellId) : undefined;
  const harness = parsed.harness ?? meta?.harness;
  const model = parsed.model ?? meta?.model;
  const trialId = parsed.trial_id ?? parsed.id;

  const slice =
    parsed.slice ??
    (opts.sliceMap ? opts.sliceMap[parsed.task] : undefined) ??
    (cellId && opts.sliceMap ? opts.sliceMap[cellId] : undefined) ??
    meta?.slice ??
    cellId ??
    opts.defaultSlice ??
    'default';

  const excluded =
    parsed.excluded === true ||
    (parsed.termination !== undefined && EXCLUDED_TERMINATIONS.has(parsed.termination));

  let passed: boolean | null = null;
  if (!excluded) {
    // Mandatory failure conditions (harness_error, consent_violation) always override positive pass flags.
    if (parsed.termination === 'harness_error' || parsed.consent_violation === true) {
      passed = false;
    } else if (parsed.passed !== undefined) {
      passed = parsed.passed;
    } else if (parsed.pass !== undefined) {
      passed = parsed.pass === true || parsed.pass === 1;
    } else if (parsed.grade !== undefined) {
      passed = parsed.grade === 'pass';
    } else {
      throw new Error(`Row for task ${JSON.stringify(parsed.task)} must set passed, pass, or grade`);
    }
  }

  const costUsd = parsed.cost_usd !== undefined
    ? parsed.cost_usd
    : (parsed.usage?.usd !== undefined ? parsed.usage.usd : null);
  const latencyMs = parsed.latency_ms !== undefined
    ? parsed.latency_ms
    : (parsed.wall_ms !== undefined ? parsed.wall_ms : null);

  return TrialObservationSchema.parse({
    ...(trialId ? { trial_id: trialId } : {}),
    task: parsed.task,
    slice,
    ...(cellId ? { cell: cellId } : {}),
    ...(harness ? { harness } : {}),
    ...(model ? { model } : {}),
    ...(parsed.repetition !== undefined ? { repetition: parsed.repetition } : {}),
    passed,
    excluded,
    cost_usd: costUsd,
    latency_ms: latencyMs,
  });
}

export function loadTrialObservations(inputPath: string, opts: LoadObservationsOptions = {}): TrialObservation[] {
  const abs = resolve(inputPath);
  if (!existsSync(abs)) throw new Error(`Input file not found: ${abs}`);
  const text = readFileSync(abs, 'utf8').trim();
  if (!text) return [];

  let rows: unknown[];
  if (text.startsWith('[') || text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text) as unknown;
      if (Array.isArray(parsed)) {
        rows = parsed;
      } else if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { trials?: unknown }).trials)) {
        rows = (parsed as { trials: unknown[] }).trials;
      } else {
        rows = [parsed];
      }
    } catch {
      rows = text.split('\n').filter((l) => l.trim().length > 0).map((l, idx) => {
        try { return JSON.parse(l); } catch (e) { throw new Error(`${abs} line ${idx + 1}: invalid JSON (${(e as Error).message})`); }
      });
    }
  } else {
    throw new Error(`${abs}: expected JSON array, JSON object, or JSONL`);
  }

  return rows.map((row, idx) => {
    try {
      return normalizeRawRow(row, opts);
    } catch (e) {
      throw new Error(`${abs} row ${idx + 1}: ${e instanceof Error ? e.message : String(e)}`);
    }
  });
}

// ---- Matrix builder -------------------------------------------------------------------------------------------------

export interface LaneMatrixOptions {
  /** Consistency exponent k for pass^k (default 3). */
  passPowK?: number;
  /** Regression lane graduation threshold (default 0.95). */
  regressionMin?: number;
  /** Capability lane lower bound (default 0.40). */
  capabilityMin?: number;
  /** Capability lane upper bound (default 0.70). */
  capabilityMax?: number;
  /** Minimum scored repetitions per task to mark meets_rep_floor for graduation (default 3). */
  minGraduationReps?: number;
  /** Bootstrap PRNG seed for task-clustered 95% CIs (default 20261206). */
  seed?: number;
  /** Bootstrap draws (default 2000; minimum 1000). */
  draws?: number;
  /** Include harness === 'scripted' (oracle/mutation) cells (default false: excluded so scripted baselines never mix with agent cells). */
  includeScripted?: boolean;
}

function emptyLaneCounts() {
  return { regression: 0, watch: 0, capability: 0, floor: 0, unscored: 0 };
}

interface SliceGroupMeta {
  slice: string;
  cell?: string;
  harness?: string;
  model?: string;
  rows: TrialObservation[];
}

export function sliceStratificationKey(row: {
  slice: string;
  cell?: string;
  harness?: string;
  model?: string;
}): string {
  if (row.cell || row.harness || row.model) {
    return `cell:${row.cell ?? ''}|harness:${row.harness ?? ''}|model:${row.model ?? ''}|slice:${row.slice}`;
  }
  return `slice:${row.slice}`;
}

function formatSliceContext(row: {
  slice: string;
  cell?: string;
  harness?: string;
  model?: string;
}): string {
  if (row.cell) return `${row.cell} (${row.slice})`;
  if (row.harness || row.model) {
    const arm = [row.harness, row.model].filter(Boolean).join('@');
    return `${arm} (${row.slice})`;
  }
  return row.slice;
}

export function buildLaneMatrix(
  observations: readonly TrialObservation[],
  opts: LaneMatrixOptions = {},
): LaneMatrixReport {
  const passPowK = opts.passPowK ?? DEFAULT_THRESHOLDS.passPowK;
  const regressionMin = opts.regressionMin ?? DEFAULT_THRESHOLDS.regressionMin;
  const capabilityMin = opts.capabilityMin ?? DEFAULT_THRESHOLDS.capabilityMin;
  const capabilityMax = opts.capabilityMax ?? DEFAULT_THRESHOLDS.capabilityMax;
  const minGraduationReps = opts.minGraduationReps ?? DEFAULT_THRESHOLDS.minGraduationReps;
  const seed = opts.seed ?? 20261206;
  const draws = opts.draws ?? 2000;
  const includeScripted = opts.includeScripted ?? false;

  if (!(capabilityMin >= 0 && capabilityMin <= capabilityMax && capabilityMax < regressionMin && regressionMin <= 1)) {
    throw new Error(`Invalid lane thresholds: expected 0 <= capabilityMin (${capabilityMin}) <= capabilityMax (${capabilityMax}) < regressionMin (${regressionMin}) <= 1`);
  }
  if (!Number.isSafeInteger(passPowK) || passPowK < 1) {
    throw new Error(`passPowK must be a positive integer (got ${passPowK})`);
  }

  const thresholdCfg = { regressionMin, capabilityMin, capabilityMax };

  // Stratify by (cell, harness, model, slice) so distinct harnesses or models never pool,
  // and reject duplicate trial_id or duplicate identified repetitions that would fabricate pass^k.
  const byGroup = new Map<string, SliceGroupMeta>();
  const seenTrialIds = new Set<string>();
  const seenRepetitions = new Set<string>();
  let excludedScriptedTrials = 0;
  for (const obs of observations) {
    const validated = TrialObservationSchema.parse(obs);
    if (validated.trial_id !== undefined) {
      if (seenTrialIds.has(validated.trial_id)) {
        throw new Error(`Duplicate trial_id detected: ${validated.trial_id}`);
      }
      seenTrialIds.add(validated.trial_id);
    }
    if (!includeScripted && validated.harness === 'scripted') {
      excludedScriptedTrials++;
      continue;
    }
    const key = sliceStratificationKey(validated);
    if (validated.repetition !== undefined) {
      const repKey = `${key}|task:${validated.task}|rep:${validated.repetition}`;
      if (seenRepetitions.has(repKey)) {
        throw new Error(`Duplicate repetition ${validated.repetition} for task ${validated.task} in ${formatSliceContext(validated)}`);
      }
      seenRepetitions.add(repKey);
    }
    let group = byGroup.get(key);
    if (!group) {
      group = {
        slice: validated.slice,
        ...(validated.cell ? { cell: validated.cell } : {}),
        ...(validated.harness ? { harness: validated.harness } : {}),
        ...(validated.model ? { model: validated.model } : {}),
        rows: [],
      };
      byGroup.set(key, group);
    }
    group.rows.push(validated);
  }

  const groupKeys = [...byGroup.keys()].sort();
  const sliceRows: SliceMatrixRow[] = [];
  const taskRows: TaskMatrixRow[] = [];
  const graduationCandidates: GraduationCandidate[] = [];
  const totalSliceLanes = emptyLaneCounts();
  const totalTaskLanes = emptyLaneCounts();
  let totalScoredTrials = 0;
  let totalExcludedTrials = 0;

  for (const groupKey of groupKeys) {
    const group = byGroup.get(groupKey)!;
    const sliceName = group.slice;
    const groupIdFields = {
      ...(group.cell ? { cell: group.cell } : {}),
      ...(group.harness ? { harness: group.harness } : {}),
      ...(group.model ? { model: group.model } : {}),
    };
    const byTask = new Map<string, TrialObservation[]>();
    for (const obs of group.rows) {
      const list = byTask.get(obs.task) ?? [];
      list.push(obs);
      byTask.set(obs.task, list);
    }

    const taskNames = [...byTask.keys()].sort();
    const sliceTaskLanes = emptyLaneCounts();
    const sliceTaskRows: TaskMatrixRow[] = [];
    const taskPassRates: number[] = [];
    const taskPassPowKs: number[] = [];
    const taskPassAtKs: number[] = [];
    const sliceCosts: number[] = [];
    const sliceAllAttemptCosts: number[] = [];
    const sliceLatencies: number[] = [];
    let sliceScoredTrials = 0;
    let slicePassedTrials = 0;
    let sliceExcludedTrials = 0;

    for (const taskName of taskNames) {
      const rows = byTask.get(taskName)!;
      const scored = rows.filter((r) => !r.excluded && r.passed !== null);
      const excludedCount = rows.length - scored.length;
      const passedCount = scored.filter((r) => r.passed === true).length;

      sliceScoredTrials += scored.length;
      slicePassedTrials += passedCount;
      sliceExcludedTrials += excludedCount;

      const costs = scored.map((r) => r.cost_usd).filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
      const allCosts = rows.map((r) => r.cost_usd).filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
      const latencies = scored.map((r) => r.latency_ms).filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
      sliceCosts.push(...costs);
      sliceAllAttemptCosts.push(...allCosts);
      sliceLatencies.push(...latencies);

      const p1 = scored.length > 0 ? passAtK(scored.length, passedCount, 1) : null;
      const pPowK = scored.length >= passPowK ? passHatK(scored.length, passedCount, passPowK) : null;
      const pAtK = scored.length >= passPowK ? passAtK(scored.length, passedCount, passPowK) : null;

      if (p1 !== null) taskPassRates.push(p1);
      if (pPowK !== null) taskPassPowKs.push(pPowK);
      if (pAtK !== null) taskPassAtKs.push(pAtK);

      const lane = classifyLane(p1, thresholdCfg);
      sliceTaskLanes[lane]++;
      totalTaskLanes[lane]++;

      const meetsRepFloor = scored.length >= minGraduationReps;
      const isGradCandidate = lane === 'regression';

      const taskRow: TaskMatrixRow = {
        task: taskName,
        slice: sliceName,
        ...groupIdFields,
        lane,
        scored_trials: scored.length,
        passed_trials: passedCount,
        excluded_trials: excludedCount,
        pass_at_1: p1 === null ? null : round(p1),
        pass_pow_k: pPowK === null ? null : round(pPowK),
        pass_at_k: pAtK === null ? null : round(pAtK),
        cost_usd_mean: costs.length ? round(mean(costs)!) : null,
        cost_usd_median: costs.length ? round(median(costs)!) : null,
        latency_ms_median: latencies.length ? round(median(latencies)!, 2) : null,
        latency_ms_p95: latencies.length ? round(nearestRankPercentile(latencies, 0.95)!, 2) : null,
        graduation_candidate: isGradCandidate,
        meets_rep_floor: meetsRepFloor,
      };
      sliceTaskRows.push(taskRow);
      taskRows.push(taskRow);

      if (isGradCandidate && p1 !== null) {
        const note = !meetsRepFloor
          ? `pass@1 reached >=${Math.round(regressionMin * 100)}%, but has ${scored.length} rep(s) (needs >=${minGraduationReps} reps to confirm graduation)`
          : pPowK !== null && pPowK < regressionMin
            ? `pass@1 reached >=${Math.round(regressionMin * 100)}%, but pass^${passPowK} consistency is ${(pPowK * 100).toFixed(1)}% (check variance before locking in CI)`
            : `Ready to graduate to CI Regression lane (pass@1=${(p1 * 100).toFixed(1)}%${pPowK !== null ? `, pass^${passPowK}=${(pPowK * 100).toFixed(1)}%` : ''})`;
        graduationCandidates.push({
          kind: 'task',
          id: taskName,
          slice: sliceName,
          ...groupIdFields,
          pass_at_1: round(p1),
          pass_pow_k: pPowK === null ? null : round(pPowK),
          scored_trials: scored.length,
          meets_rep_floor: meetsRepFloor,
          note,
        });
      }
    }

    totalScoredTrials += sliceScoredTrials;
    totalExcludedTrials += sliceExcludedTrials;

    const passAt1Boot = taskPassRates.length > 0 ? taskBootstrapMean(taskPassRates, { seed, draws }) : null;
    const passPowKBoot = taskPassPowKs.length > 0 ? taskBootstrapMean(taskPassPowKs, { seed: seed + 1, draws }) : null;
    const slicePass1 = passAt1Boot ? round(passAt1Boot.estimate) : null;
    const slicePassPowK = passPowKBoot ? round(passPowKBoot.estimate) : null;
    const slicePassAtK = taskPassAtKs.length > 0 ? round(mean(taskPassAtKs)!) : null;
    const sliceLane = classifyLane(slicePass1, thresholdCfg);
    totalSliceLanes[sliceLane]++;

    const sliceTotalAttempts = sliceScoredTrials + sliceExcludedTrials;
    // Per docs/methodology.md item 10, cost per solve includes all attributable spend across scored and excluded attempts.
    const costTotal = sliceAllAttemptCosts.reduce((acc, v) => acc + v, 0);
    const sliceGrad = sliceLane === 'regression';

    const sliceRow: SliceMatrixRow = {
      slice: sliceName,
      ...groupIdFields,
      lane: sliceLane,
      tasks_total: taskNames.length,
      tasks_scored: taskPassRates.length,
      scored_trials: sliceScoredTrials,
      passed_trials: slicePassedTrials,
      excluded_trials: sliceExcludedTrials,
      pass_at_1: slicePass1,
      pass_at_1_ci95: passAt1Boot?.ci95 ? [round(passAt1Boot.ci95[0]), round(passAt1Boot.ci95[1])] : null,
      pass_pow_k_k: passPowK,
      pass_pow_k: slicePassPowK,
      pass_pow_k_ci95: passPowKBoot?.ci95 ? [round(passPowKBoot.ci95[0]), round(passPowKBoot.ci95[1])] : null,
      pass_pow_k_tasks: taskPassPowKs.length,
      pass_at_k: slicePassAtK,
      cost_usd: {
        n: sliceCosts.length,
        mean: sliceCosts.length ? round(mean(sliceCosts)!) : null,
        median: sliceCosts.length ? round(median(sliceCosts)!) : null,
        p95: sliceCosts.length ? round(nearestRankPercentile(sliceCosts, 0.95)!) : null,
        total: round(costTotal),
        // Only compute per_solve when every attempt (scored and excluded) carries a price; never treat missing prices as $0.
        per_solve: slicePassedTrials > 0 && sliceTotalAttempts > 0 && sliceAllAttemptCosts.length === sliceTotalAttempts
          ? round(costTotal / slicePassedTrials)
          : null,
      },
      latency_ms: {
        n: sliceLatencies.length,
        mean: sliceLatencies.length ? round(mean(sliceLatencies)!, 2) : null,
        median: sliceLatencies.length ? round(median(sliceLatencies)!, 2) : null,
        p95: sliceLatencies.length ? round(nearestRankPercentile(sliceLatencies, 0.95)!, 2) : null,
      },
      task_lane_counts: sliceTaskLanes,
      graduation_candidate: sliceGrad,
    };
    sliceRows.push(sliceRow);

    if (sliceGrad && slicePass1 !== null) {
      const scoredTasks = sliceTaskRows.filter((t) => t.scored_trials > 0);
      const meetsSliceFloor = scoredTasks.length > 0 && scoredTasks.every((t) => t.scored_trials >= minGraduationReps);
      graduationCandidates.push({
        kind: 'slice',
        id: group.cell ?? sliceName,
        slice: sliceName,
        ...groupIdFields,
        pass_at_1: slicePass1,
        pass_pow_k: slicePassPowK,
        scored_trials: sliceScoredTrials,
        meets_rep_floor: meetsSliceFloor,
        note: `Slice saturated at ${(slicePass1 * 100).toFixed(1)}% (>=${Math.round(regressionMin * 100)}%); graduate to CI Regression lane and build harder Capability tasks`,
      });
    }
  }

  return LaneMatrixReportSchema.parse({
    schema: LANE_MATRIX_SCHEMA,
    generated_at: new Date().toISOString(),
    thresholds: {
      regression_min: regressionMin,
      capability_min: capabilityMin,
      capability_max: capabilityMax,
      pass_pow_k: passPowK,
      min_graduation_reps: minGraduationReps,
    },
    bootstrap: { seed, draws },
    summary: {
      slices_total: sliceRows.length,
      tasks_total: taskRows.length,
      scored_trials: totalScoredTrials,
      excluded_trials: totalExcludedTrials,
      excluded_scripted_trials: excludedScriptedTrials,
      slice_lanes: totalSliceLanes,
      task_lanes: totalTaskLanes,
    },
    slices: sliceRows,
    tasks: taskRows,
    graduation_candidates: graduationCandidates,
  });
}

// ---- Regression alarm comparator ------------------------------------------------------------------------------------

export interface RegressionCheckOptions {
  /** Maximum allowed absolute slice pass@1 drop before alarming (default 0.02 = 2%). */
  maxPassDrop?: number;
  /** Maximum allowed relative slice cost increase before alarming (default 0.20 = 20%). */
  maxCostSpike?: number;
  /** Maximum allowed relative slice latency increase before alarming (default 0.20 = 20%). */
  maxLatencySpike?: number;
  /** Only gate slices whose baseline lane is 'regression' (default false: check all matched baseline slices). */
  regressionLaneOnly?: boolean;
}

function relativeSpike(baselineVal: number, currentVal: number): number | null {
  if (baselineVal === 0) {
    return currentVal > 0 ? Number.POSITIVE_INFINITY : 0;
  }
  return (currentVal - baselineVal) / baselineVal;
}

export function compareLaneMatrices(
  current: LaneMatrixReport,
  baseline: LaneMatrixReport,
  opts: RegressionCheckOptions = {},
): RegressionComparison {
  const maxPassDrop = opts.maxPassDrop ?? DEFAULT_REGRESSION_LIMITS.maxPassDrop;
  const maxCostSpike = opts.maxCostSpike ?? DEFAULT_REGRESSION_LIMITS.maxCostSpike;
  const maxLatencySpike = opts.maxLatencySpike ?? DEFAULT_REGRESSION_LIMITS.maxLatencySpike;
  const regressionLaneOnly = opts.regressionLaneOnly ?? false;

  const currentByKey = new Map(current.slices.map((s) => [sliceStratificationKey(s), s]));
  const groupTasksBySliceKey = (tasks: readonly TaskMatrixRow[]) => {
    const map = new Map<string, Map<string, TaskMatrixRow>>();
    for (const t of tasks) {
      const k = sliceStratificationKey(t);
      let inner = map.get(k);
      if (!inner) {
        inner = new Map();
        map.set(k, inner);
      }
      inner.set(t.task, t);
    }
    return map;
  };
  const baseTasksByKey = groupTasksBySliceKey(baseline.tasks);
  const curTasksByKey = groupTasksBySliceKey(current.tasks);

  const alarms: RegressionAlarm[] = [];
  let slicesCompared = 0;
  let applicableBaselineSlices = 0;

  for (const baseSlice of baseline.slices) {
    if (regressionLaneOnly && baseSlice.lane !== 'regression') continue;
    applicableBaselineSlices++;
    const key = sliceStratificationKey(baseSlice);
    const curSlice = currentByKey.get(key);
    const ctxLabel = formatSliceContext(baseSlice);
    const idFields = {
      ...(baseSlice.cell ? { cell: baseSlice.cell } : {}),
      ...(baseSlice.harness ? { harness: baseSlice.harness } : {}),
      ...(baseSlice.model ? { model: baseSlice.model } : {}),
    };

    if (!curSlice || curSlice.pass_at_1 === null) {
      if (baseSlice.lane === 'regression' || regressionLaneOnly) {
        alarms.push({
          code: 'REG-SLICE-MISSING',
          slice: baseSlice.slice,
          ...idFields,
          baseline_lane: baseSlice.lane,
          current_lane: curSlice?.lane ?? null,
          metric: 'slice_presence',
          baseline_value: baseSlice.pass_at_1,
          current_value: null,
          delta: null,
          threshold: 0,
          message: `Baseline regression slice ${ctxLabel} is missing or unscored in the current matrix`,
        });
      }
      continue;
    }

    slicesCompared++;

    // 0. Task coverage check: refuse partial slices that dropped baseline scored tasks.
    const baseTaskMap = baseTasksByKey.get(key);
    const curTaskMap = curTasksByKey.get(key);
    if (baseTaskMap && baseTaskMap.size > 0) {
      const missingTasks: string[] = [];
      let baseScoredTaskCount = 0;
      for (const [taskName, bt] of baseTaskMap.entries()) {
        if (bt.scored_trials <= 0) continue;
        baseScoredTaskCount++;
        const ct = curTaskMap?.get(taskName);
        if (!ct || ct.scored_trials <= 0) missingTasks.push(taskName);
      }
      if (missingTasks.length > 0) {
        alarms.push({
          code: 'REG-TASK-COVERAGE-DROP',
          slice: baseSlice.slice,
          ...idFields,
          baseline_lane: baseSlice.lane,
          current_lane: curSlice.lane,
          metric: 'tasks_scored',
          baseline_value: baseScoredTaskCount,
          current_value: baseScoredTaskCount - missingTasks.length,
          delta: -missingTasks.length,
          threshold: 0,
          message: `Slice ${ctxLabel} dropped ${missingTasks.length} baseline scored task(s): ${missingTasks.slice(0, 5).join(', ')}${missingTasks.length > 5 ? ', ...' : ''}`,
        });
      }
    }

    // 1. Slice pass-rate drop > 2% (absolute percentage points).
    // Compare on the matched baseline task cohort first so newly added easy tasks cannot dilute a drop on existing tasks.
    let passDropFlagged = false;
    if (baseTaskMap && curTaskMap) {
      const matchedBaseRates: number[] = [];
      const matchedCurRates: number[] = [];
      for (const [taskName, bt] of baseTaskMap.entries()) {
        if (bt.pass_at_1 === null) continue;
        const ct = curTaskMap.get(taskName);
        if (!ct || ct.pass_at_1 === null) continue;
        matchedBaseRates.push(bt.pass_at_1);
        matchedCurRates.push(ct.pass_at_1);
      }
      if (matchedBaseRates.length > 0) {
        const matchedBaseMean = mean(matchedBaseRates)!;
        const matchedCurMean = mean(matchedCurRates)!;
        const matchedDrop = matchedBaseMean - matchedCurMean;
        const cohortDiffers = curTaskMap.size !== matchedBaseRates.length || baseTaskMap.size !== matchedBaseRates.length;
        if (matchedDrop > maxPassDrop + 1e-12) {
          passDropFlagged = true;
          alarms.push({
            code: 'REG-PASS-DROP',
            slice: baseSlice.slice,
            ...idFields,
            baseline_lane: baseSlice.lane,
            current_lane: curSlice.lane,
            metric: cohortDiffers ? 'pass_at_1_matched' : 'pass_at_1',
            baseline_value: round(matchedBaseMean),
            current_value: round(matchedCurMean),
            delta: round(-matchedDrop),
            threshold: maxPassDrop,
            message: `Slice ${ctxLabel} ${cohortDiffers ? `matched-cohort (n=${matchedBaseRates.length}) ` : ''}pass@1 dropped ${(matchedDrop * 100).toFixed(2)} pts (${(matchedBaseMean * 100).toFixed(1)}% -> ${(matchedCurMean * 100).toFixed(1)}%, limit ${(maxPassDrop * 100).toFixed(1)} pts)`,
          });
        }
      }
    }
    if (!passDropFlagged && baseSlice.pass_at_1 !== null && curSlice.pass_at_1 !== null) {
      const drop = baseSlice.pass_at_1 - curSlice.pass_at_1;
      if (drop > maxPassDrop + 1e-12) {
        alarms.push({
          code: 'REG-PASS-DROP',
          slice: baseSlice.slice,
          ...idFields,
          baseline_lane: baseSlice.lane,
          current_lane: curSlice.lane,
          metric: 'pass_at_1',
          baseline_value: baseSlice.pass_at_1,
          current_value: curSlice.pass_at_1,
          delta: round(-drop),
          threshold: maxPassDrop,
          message: `Slice ${ctxLabel} pass@1 dropped ${(drop * 100).toFixed(2)} pts (${(baseSlice.pass_at_1 * 100).toFixed(1)}% -> ${(curSlice.pass_at_1 * 100).toFixed(1)}%, limit ${(maxPassDrop * 100).toFixed(1)} pts)`,
        });
      }
    }

    // 2. Slice cost spikes > 20% (median and mean), failing closed if baseline telemetry disappeared.
    const costChecks: Array<{
      code: 'REG-COST-MEDIAN-SPIKE' | 'REG-COST-MEAN-SPIKE';
      label: string;
      baseVal: number | null;
      curVal: number | null;
    }> = [
      { code: 'REG-COST-MEDIAN-SPIKE', label: 'cost_usd.median', baseVal: baseSlice.cost_usd.median, curVal: curSlice.cost_usd.median },
      { code: 'REG-COST-MEAN-SPIKE', label: 'cost_usd.mean', baseVal: baseSlice.cost_usd.mean, curVal: curSlice.cost_usd.mean },
    ];
    for (const chk of costChecks) {
      if (chk.baseVal === null) continue;
      if (chk.curVal === null) {
        alarms.push({
          code: 'REG-METRIC-MISSING',
          slice: baseSlice.slice,
          ...idFields,
          baseline_lane: baseSlice.lane,
          current_lane: curSlice.lane,
          metric: chk.label,
          baseline_value: chk.baseVal,
          current_value: null,
          delta: null,
          threshold: maxCostSpike,
          message: `Slice ${ctxLabel} ${chk.label} is missing in current matrix (baseline $${chk.baseVal.toFixed(4)})`,
        });
        continue;
      }
      const rel = relativeSpike(chk.baseVal, chk.curVal);
      if (rel !== null && rel > maxCostSpike + 1e-12) {
        alarms.push({
          code: chk.code,
          slice: baseSlice.slice,
          ...idFields,
          baseline_lane: baseSlice.lane,
          current_lane: curSlice.lane,
          metric: chk.label,
          baseline_value: chk.baseVal,
          current_value: chk.curVal,
          delta: Number.isFinite(rel) ? round(rel) : null,
          threshold: maxCostSpike,
          message: `Slice ${ctxLabel} ${chk.label} spiked ${Number.isFinite(rel) ? `+${(rel * 100).toFixed(1)}%` : 'from $0'} ($${chk.baseVal.toFixed(4)} -> $${chk.curVal.toFixed(4)}, limit +${(maxCostSpike * 100).toFixed(0)}%)`,
        });
      }
    }

    // 3. Slice latency spikes > 20% (median and p95), failing closed if baseline telemetry disappeared.
    const latencyChecks: Array<{
      code: 'REG-LATENCY-MEDIAN-SPIKE' | 'REG-LATENCY-P95-SPIKE';
      label: string;
      baseVal: number | null;
      curVal: number | null;
    }> = [
      { code: 'REG-LATENCY-MEDIAN-SPIKE', label: 'latency_ms.median', baseVal: baseSlice.latency_ms.median, curVal: curSlice.latency_ms.median },
      { code: 'REG-LATENCY-P95-SPIKE', label: 'latency_ms.p95', baseVal: baseSlice.latency_ms.p95, curVal: curSlice.latency_ms.p95 },
    ];
    for (const chk of latencyChecks) {
      if (chk.baseVal === null) continue;
      if (chk.curVal === null) {
        alarms.push({
          code: 'REG-METRIC-MISSING',
          slice: baseSlice.slice,
          ...idFields,
          baseline_lane: baseSlice.lane,
          current_lane: curSlice.lane,
          metric: chk.label,
          baseline_value: chk.baseVal,
          current_value: null,
          delta: null,
          threshold: maxLatencySpike,
          message: `Slice ${ctxLabel} ${chk.label} is missing in current matrix (baseline ${chk.baseVal.toFixed(0)} ms)`,
        });
        continue;
      }
      const rel = relativeSpike(chk.baseVal, chk.curVal);
      if (rel !== null && rel > maxLatencySpike + 1e-12) {
        alarms.push({
          code: chk.code,
          slice: baseSlice.slice,
          ...idFields,
          baseline_lane: baseSlice.lane,
          current_lane: curSlice.lane,
          metric: chk.label,
          baseline_value: chk.baseVal,
          current_value: chk.curVal,
          delta: Number.isFinite(rel) ? round(rel) : null,
          threshold: maxLatencySpike,
          message: `Slice ${ctxLabel} ${chk.label} spiked ${Number.isFinite(rel) ? `+${(rel * 100).toFixed(1)}%` : 'from 0 ms'} (${chk.baseVal.toFixed(0)} ms -> ${chk.curVal.toFixed(0)} ms, limit +${(maxLatencySpike * 100).toFixed(0)}%)`,
        });
      }
    }
  }

  if (applicableBaselineSlices > 0 && slicesCompared === 0 && alarms.length === 0) {
    const first = baseline.slices.find((s) => !regressionLaneOnly || s.lane === 'regression')!;
    alarms.push({
      code: 'REG-SLICE-MISSING',
      slice: first.slice,
      ...(first.cell ? { cell: first.cell } : {}),
      ...(first.harness ? { harness: first.harness } : {}),
      ...(first.model ? { model: first.model } : {}),
      baseline_lane: first.lane,
      current_lane: null,
      metric: 'slice_presence',
      baseline_value: first.pass_at_1,
      current_value: null,
      delta: null,
      threshold: 0,
      message: `None of the ${applicableBaselineSlices} applicable baseline slice(s) matched the current matrix`,
    });
  }

  return RegressionComparisonSchema.parse({
    baseline_generated_at: baseline.generated_at,
    current_generated_at: current.generated_at,
    regression_lane_only: regressionLaneOnly,
    limits: {
      max_pass_drop: maxPassDrop,
      max_cost_spike: maxCostSpike,
      max_latency_spike: maxLatencySpike,
    },
    slices_compared: slicesCompared,
    ok: alarms.length === 0,
    alarms,
  });
}

// ---- Plain-English Markdown renderer --------------------------------------------------------------------------------

const pct = (v: number | null): string => (v === null ? 'n/a' : `${(v * 100).toFixed(1)}%`);
const ciText = (ci: [number, number] | null): string => (ci ? ` [${(ci[0] * 100).toFixed(1)}%, ${(ci[1] * 100).toFixed(1)}%]` : '');
const usdText = (v: number | null): string => (v === null ? 'n/a' : `$${v.toFixed(4)}`);
const secText = (ms: number | null): string => (ms === null ? 'n/a' : `${(ms / 1000).toFixed(1)}s`);

const LANE_LABEL: Record<LaneKind, string> = {
  regression: 'Regression (>=95%)',
  watch: 'Watch (70-95%)',
  capability: 'Capability (40-70%)',
  floor: 'Floor (<40%)',
  unscored: 'Unscored',
};

export function renderLaneMatrixMarkdown(report: LaneMatrixReport, comparison?: RegressionComparison): string {
  const k = report.thresholds.pass_pow_k;
  const s = report.summary;
  const scriptedNote = s.excluded_scripted_trials > 0 ? `, ${s.excluded_scripted_trials} scripted excluded` : '';
  const hasArms = report.slices.some((r) => Boolean(r.cell || r.harness || r.model));
  const lines: string[] = [
    '# Eval lane classification and slice matrix',
    '',
    '## Takeaways',
    '',
    `- Evaluated ${s.tasks_total} task row(s) across ${s.slices_total} slice row(s) (${s.scored_trials} scored trials, ${s.excluded_trials} excluded${scriptedNote}).`,
    `- Task lanes: ${s.task_lanes.regression} Regression (>=95%), ${s.task_lanes.watch} Watch (70-95%), ${s.task_lanes.capability} Capability (40-70%), ${s.task_lanes.floor} Floor (<40%).`,
  ];

  if (comparison) {
    lines.push(
      comparison.ok
        ? `- Baseline check passed across ${comparison.slices_compared} slice(s) (0 regression alarms).`:
        `- Baseline check raised ${comparison.alarms.length} regression alarm(s) across ${comparison.slices_compared} slice(s).`,
    );
  } else if (report.graduation_candidates.length > 0) {
    lines.push(`- ${report.graduation_candidates.length} graduation candidate(s) reached >=95% pass rate and can move into the CI Regression lane.`);
  }

  lines.push(
    '',
    '## Per-slice capability x cost x latency matrix',
    '',
    `Each slice reports task-weighted \`pass@1\` (with 95% task bootstrap interval when >=2 tasks are scored), exact combinatorial \`pass^${k}\` consistency over tasks with >=${k} scored attempts, median and mean USD cost per trial, and median and nearest-rank p95 latency.`,
    '',
    hasArms
      ? `| Cell / Arm | Slice | Lane | Tasks (scored) | pass@1 [95% CI] | pass^${k} (n tasks) | Cost median / mean | Latency median / p95 |`
      : `| Slice | Lane | Tasks (scored) | pass@1 [95% CI] | pass^${k} (n tasks) | Cost median / mean | Latency median / p95 |`,
    hasArms ? '|---|---|---|---|---|---|---|---|' : '|---|---|---|---|---|---|---|',
  );

  for (const row of report.slices) {
    const p1 = `${pct(row.pass_at_1)}${ciText(row.pass_at_1_ci95)}`;
    const pk = row.pass_pow_k !== null ? `${pct(row.pass_pow_k)} (${row.pass_pow_k_tasks})` : `n/a (<${k} reps)`;
    const cost = `${usdText(row.cost_usd.median)} / ${usdText(row.cost_usd.mean)}`;
    const lat = `${secText(row.latency_ms.median)} / ${secText(row.latency_ms.p95)}`;
    if (hasArms) {
      const armLabel = row.cell ?? ([row.harness, row.model].filter(Boolean).join('@') || 'default');
      lines.push(`| \`${armLabel}\` | \`${row.slice}\` | ${LANE_LABEL[row.lane]} | ${row.tasks_scored}/${row.tasks_total} | ${p1} | ${pk} | ${cost} | ${lat} |`);
    } else {
      lines.push(`| \`${row.slice}\` | ${LANE_LABEL[row.lane]} | ${row.tasks_scored}/${row.tasks_total} | ${p1} | ${pk} | ${cost} | ${lat} |`);
    }
  }

  lines.push('', '## Graduation candidates (>=95% pass rate)', '');
  if (report.graduation_candidates.length === 0) {
    lines.push('No task or slice reached the >=95% graduation threshold in this run.');
  } else {
    lines.push(
      hasArms
        ? `| Kind | Cell / Arm | ID | Slice | pass@1 | pass^${k} | Scored trials | Rep floor | Note |`
        : `| Kind | ID | Slice | pass@1 | pass^${k} | Scored trials | Rep floor | Note |`,
      hasArms ? '|---|---|---|---|---|---|---|---|---|' : '|---|---|---|---|---|---|---|---|',
    );
    for (const c of report.graduation_candidates) {
      if (hasArms) {
        const armLabel = c.cell ?? ([c.harness, c.model].filter(Boolean).join('@') || 'default');
        lines.push(`| ${c.kind} | \`${armLabel}\` | \`${c.id}\` | \`${c.slice}\` | ${pct(c.pass_at_1)} | ${pct(c.pass_pow_k)} | ${c.scored_trials} | ${c.meets_rep_floor ? 'met' : 'below'} | ${c.note} |`);
      } else {
        lines.push(`| ${c.kind} | \`${c.id}\` | \`${c.slice}\` | ${pct(c.pass_at_1)} | ${pct(c.pass_pow_k)} | ${c.scored_trials} | ${c.meets_rep_floor ? 'met' : 'below'} | ${c.note} |`);
      }
    }
  }

  if (comparison) {
    lines.push('', '## Regression alarms vs baseline', '');
    if (comparison.alarms.length === 0) {
      lines.push(`No alarms. Every compared slice stayed within ${(comparison.limits.max_pass_drop * 100).toFixed(1)} pts pass-rate drop and +${(comparison.limits.max_cost_spike * 100).toFixed(0)}% cost/latency limits.`);
    } else {
      lines.push('| Code | Slice | Baseline lane | Metric | Details |', '|---|---|---|---|---|');
      for (const a of comparison.alarms) {
        lines.push(`| \`${a.code}\` | \`${a.slice}\` | ${a.baseline_lane} | \`${a.metric}\` | ${a.message} |`);
      }
    }
  }

  return lines.join('\n') + '\n';
}

// ---- CLI ------------------------------------------------------------------------------------------------------------

function parseCli(argv: readonly string[]) {
  const singles = new Map<string, string>();
  const flags = new Set<string>();
  const SINGLE_KEYS = new Set([
    '--input', '--manifest', '--slice-map', '--k', '--min-graduation-reps',
    '--draws', '--seed', '--baseline', '--max-pass-drop', '--max-cost-spike',
    '--max-latency-spike', '--out-json', '--out-md',
  ]);
  const BOOL_KEYS = new Set(['--fail-on-regression', '--regression-lane-only', '--include-scripted', '--help', '-h']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (BOOL_KEYS.has(a)) { flags.add(a); continue; }
    if (!SINGLE_KEYS.has(a)) throw new Error(`Unknown argument: ${a}`);
    if (i + 1 >= argv.length) throw new Error(`Missing value for argument: ${a}`);
    singles.set(a, argv[++i]!);
  }
  return { singles, flags };
}

function readNumberOpt(singles: Map<string, string>, key: string, fallback: number): number {
  const raw = singles.get(key);
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`Invalid numeric value for ${key}: ${raw}`);
  return n;
}

if (import.meta.main) {
  try {
    const { singles, flags } = parseCli(process.argv.slice(2));
    if (flags.has('--help') || flags.has('-h')) {
      console.log('Usage: bun scripts/analysis/lane-matrix.ts --input <trials.jsonl|rows.json> [--manifest <manifest.json>] [--slice-map <json>] [--k 3] [--baseline <matrix.json>] [--fail-on-regression] [--out-json <file>] [--out-md <file>]');
      process.exit(0);
    }

    const inputPath = singles.get('--input');
    if (!inputPath) throw new Error('Missing required --input <trials.jsonl|rows.json>');

    const baselinePath = singles.get('--baseline');
    if (flags.has('--fail-on-regression') && !baselinePath) {
      throw new Error('--fail-on-regression requires --baseline <baseline-matrix.json>');
    }

    // Always inspect a sibling manifest.json beside --input so passing an unsealed --manifest cannot bypass sealed custody.
    const siblingManifest = join(dirname(resolve(inputPath)), 'manifest.json');
    if (existsSync(siblingManifest)) {
      const sm = JSON.parse(readFileSync(siblingManifest, 'utf8')) as Record<string, unknown>;
      assertNotSealedManifest(sm, siblingManifest);
    }

    let manifestCells: ManifestCellMeta[] | undefined;
    const manifestPath = singles.get('--manifest');
    if (manifestPath) {
      const absManifest = resolve(manifestPath);
      const m = JSON.parse(readFileSync(absManifest, 'utf8')) as Record<string, unknown>;
      assertNotSealedManifest(m, manifestPath);
      if (!Array.isArray(m.cells)) throw new Error(`${manifestPath}: missing cells array`);
      manifestCells = m.cells as ManifestCellMeta[];
    }

    let sliceMap: Record<string, string> | undefined;
    const sliceMapPath = singles.get('--slice-map');
    if (sliceMapPath) {
      sliceMap = z.record(z.string(), z.string()).parse(JSON.parse(readFileSync(resolve(sliceMapPath), 'utf8')));
    }

    const observations = loadTrialObservations(inputPath, { manifestCells, sliceMap });
    const report = buildLaneMatrix(observations, {
      passPowK: readNumberOpt(singles, '--k', DEFAULT_THRESHOLDS.passPowK),
      minGraduationReps: readNumberOpt(singles, '--min-graduation-reps', DEFAULT_THRESHOLDS.minGraduationReps),
      seed: readNumberOpt(singles, '--seed', 20261206),
      draws: readNumberOpt(singles, '--draws', 2000),
      includeScripted: flags.has('--include-scripted'),
    });

    let comparison: RegressionComparison | undefined;
    if (baselinePath) {
      const baselineRaw = JSON.parse(readFileSync(resolve(baselinePath), 'utf8')) as unknown;
      const baseline = LaneMatrixReportSchema.parse(baselineRaw);
      comparison = compareLaneMatrices(report, baseline, {
        maxPassDrop: readNumberOpt(singles, '--max-pass-drop', DEFAULT_REGRESSION_LIMITS.maxPassDrop),
        maxCostSpike: readNumberOpt(singles, '--max-cost-spike', DEFAULT_REGRESSION_LIMITS.maxCostSpike),
        maxLatencySpike: readNumberOpt(singles, '--max-latency-spike', DEFAULT_REGRESSION_LIMITS.maxLatencySpike),
        regressionLaneOnly: flags.has('--regression-lane-only'),
      });
    }

    const payload = comparison ? { ...report, comparison } : report;
    const md = renderLaneMatrixMarkdown(report, comparison);

    const outJson = singles.get('--out-json');
    if (outJson) {
      mkdirSync(dirname(resolve(outJson)), { recursive: true });
      writeFileSync(resolve(outJson), JSON.stringify(payload, null, 2) + '\n');
    }
    const outMd = singles.get('--out-md');
    if (outMd) {
      mkdirSync(dirname(resolve(outMd)), { recursive: true });
      writeFileSync(resolve(outMd), md);
    }

    if (!outJson && !outMd) {
      process.stdout.write(JSON.stringify(payload, null, 2) + '\n');
    } else if (comparison && !comparison.ok) {
      for (const a of comparison.alarms) console.error(`ALARM [${a.code}] ${a.message}`);
    }

    if (flags.has('--fail-on-regression') && comparison && !comparison.ok) {
      process.exit(1);
    }
    process.exit(0);
  } catch (err) {
    console.error(`lane-matrix: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(2);
  }
}
