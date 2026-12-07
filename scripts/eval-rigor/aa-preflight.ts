#!/usr/bin/env bun
/**
 * A/A noise-floor preflight (R152).
 *
 * Deterministic statistical preflight measuring same-arm stochastic jitter from replicate trials
 * before launching a counted wave. Computes pooled within-task SD, a seeded A-vs-A permutation
 * null-difference (1 - alpha) interval (default 95%), and the effective minimum detectable effect
 * (MDE) at the current cluster and replicate count.
 *
 * Fails closed (status "fail", exit 1) whenever:
 *   - empirical A/A null half-width exceeds the preregistered --mdd, OR
 *   - replicates or clusters are insufficient to estimate the noise floor.
 *
 * Exits 2 on invalid CLI arguments, NaN/non-finite/missing scores, out-of-range scores, or mixed
 * arms/cells without --cell / --arm.
 *
 * CLI:
 *   bun scripts/eval-rigor/aa-preflight.ts --input <trials.jsonl|json> --mdd <points>
 *       [--mode paired|unpaired] [--units points|raw] [--cell <id>] [--manifest <manifest.json>]
 *       [--alpha 0.05] [--power 0.8] [--draws 2000] [--seed 20261206] [--min-clusters 2]
 *       [--strict-replicates] [--json] [--out <aa-preflight.json>]
 *
 * Exit codes:
 *   0  pass (empirical A/A null half-width <= mdd)
 *   1  fail (noise floor > mdd, or insufficient replicates/clusters)
 *   2  invalid arguments, invalid/non-finite input, sealed manifest, or mixed arms without --cell
 */

import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import { normalQuantile, seededRandom } from '../../runner/stats/paired.ts';
import { assertNotSealedManifest, EXCLUDED_TERMINATIONS } from '../analysis/lane-matrix.ts';

export const AA_PREFLIGHT_SCHEMA = 'aa-preflight/1' as const;
export const DEFAULT_AA_ALPHA = 0.05;
export const DEFAULT_AA_POWER = 0.80;
export const DEFAULT_AA_DRAWS = 2000;
export const DEFAULT_AA_SEED = 20261206;
export const DEFAULT_MIN_CLUSTERS = 2;
export const MIN_UNPAIRED_CLUSTERS = 4;

export const AaModeSchema = z.enum(['paired', 'unpaired']);
export type AaMode = z.infer<typeof AaModeSchema>;

export const AaUnitsSchema = z.enum(['points', 'raw']);
export type AaUnits = z.infer<typeof AaUnitsSchema>;

export const AaObservationSchema = z.object({
  trial_id: z.string().optional(),
  task: z.string().min(1),
  cluster: z.string().min(1),
  cell: z.string().optional(),
  arm: z.string().optional(),
  model: z.string().optional(),
  harness: z.string().optional(),
  repetition: z.number().int().optional(),
  score: z.number().nullable(),
  excluded: z.boolean(),
});
export type AaObservation = z.infer<typeof AaObservationSchema>;

export const AaPreflightReportSchema = z.object({
  schema: z.literal(AA_PREFLIGHT_SCHEMA),
  status: z.enum(['pass', 'fail']),
  mode: AaModeSchema,
  units: AaUnitsSchema,
  cell: z.string().nullable(),
  mdd: z.number().positive(),
  alpha: z.number().gt(0).lt(0.5),
  power: z.number().gte(0.5).lt(1),
  draws: z.number().int().min(200),
  seed: z.number().int(),
  n_scored_trials: z.number().int().nonnegative(),
  n_excluded_trials: z.number().int().nonnegative(),
  n_tasks: z.number().int().nonnegative(),
  n_clusters: z.number().int().nonnegative(),
  n_eligible_clusters: z.number().int().nonnegative(),
  dropped_single_rep_tasks: z.number().int().nonnegative(),
  replicates_per_task: z.object({
    min: z.number().int().nonnegative().nullable(),
    median: z.number().nonnegative().nullable(),
    max: z.number().int().nonnegative().nullable(),
  }),
  mean_score: z.number().nullable(),
  within_task_sd: z.number().nonnegative().nullable(),
  between_cluster_sd: z.number().nonnegative().nullable(),
  se_aa: z.number().nonnegative().nullable(),
  null_diff_ci: z.tuple([z.number(), z.number()]).nullable(),
  null_diff_half_width: z.number().nonnegative().nullable(),
  null_diff_max_abs: z.number().nonnegative().nullable(),
  effective_mde: z.number().nonnegative().nullable(),
  zero_variance: z.boolean(),
  estimated_clusters_for_null_floor: z.number().int().positive().nullable(),
  estimated_clusters_for_mde: z.number().int().positive().nullable(),
  reasons: z.array(z.string()),
  warnings: z.array(z.string()),
});
export type AaPreflightReport = z.infer<typeof AaPreflightReportSchema>;

// ---- Row parsing & loading -----------------------------------------------------------------------------------------

export interface NormalizeAaRowOptions {
  units?: AaUnits;
  rowIndex?: number;
}

function parseFiniteScore(rawValue: unknown, label: string): number {
  if (typeof rawValue === 'number') {
    if (!Number.isFinite(rawValue)) {
      throw new Error(`${label}: non-finite score (${String(rawValue)})`);
    }
    return rawValue;
  }
  throw new Error(`${label}: score must be a finite number, received ${typeof rawValue} (${JSON.stringify(rawValue)})`);
}

/**
 * Normalize one trial record into an AaObservation.
 * Fails closed on missing/non-finite/NaN scores or out-of-range scores under points units.
 */
export function normalizeAaRow(raw: unknown, opts: NormalizeAaRowOptions = {}): AaObservation {
  const label = opts.rowIndex !== undefined ? `row ${opts.rowIndex + 1}` : 'row';
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`${label}: expected a JSON object`);
  }
  const obj = raw as Record<string, unknown>;
  const units = opts.units ?? 'points';

  const hasExplicitTaskField = obj.task !== undefined || obj.task_id !== undefined;
  const rawTask = obj.task ?? obj.task_id ?? obj.id;
  if (typeof rawTask !== 'string' || rawTask.trim().length === 0) {
    throw new Error(`${label}: missing non-empty task identifier (task, task_id, or id)`);
  }
  const task = rawTask.trim();

  const rawCluster = obj.cluster;
  let cluster = task;
  if (rawCluster !== undefined && rawCluster !== null) {
    if (typeof rawCluster !== 'string' || rawCluster.trim().length === 0) {
      throw new Error(`${label}: cluster must be a non-empty string when provided`);
    }
    cluster = rawCluster.trim();
  }

  let cell: string | undefined;
  if (obj.cell !== undefined && obj.cell !== null) {
    if (typeof obj.cell !== 'string' || obj.cell.trim().length === 0) {
      throw new Error(`${label}: cell must be a non-empty string when provided`);
    }
    cell = obj.cell.trim();
  }
  let arm: string | undefined;
  if (obj.arm !== undefined && obj.arm !== null) {
    if (typeof obj.arm !== 'string' || obj.arm.trim().length === 0) {
      throw new Error(`${label}: arm must be a non-empty string when provided`);
    }
    arm = obj.arm.trim();
  }
  // When only arm is supplied (no cell field), treat arm as the cell label for --cell compatibility while still preserving arm.
  if (cell === undefined && arm !== undefined) {
    cell = arm;
  }

  const rawModel = obj.model ?? obj.model_id;
  let model: string | undefined;
  if (rawModel !== undefined && rawModel !== null) {
    if (typeof rawModel !== 'string' || rawModel.trim().length === 0) {
      throw new Error(`${label}: model must be a non-empty string when provided`);
    }
    model = rawModel.trim();
  }

  const rawHarness = obj.harness ?? obj.arm_harness;
  let harness: string | undefined;
  if (rawHarness !== undefined && rawHarness !== null) {
    if (typeof rawHarness !== 'string' || rawHarness.trim().length === 0) {
      throw new Error(`${label}: harness must be a non-empty string when provided`);
    }
    harness = rawHarness.trim();
  }

  const rawRep = obj.repetition ?? obj.rep ?? obj.replicate;
  let repetition: number | undefined;
  if (rawRep !== undefined && rawRep !== null) {
    if (typeof rawRep !== 'number' || !Number.isInteger(rawRep)) {
      throw new Error(`${label}: repetition must be an integer`);
    }
    repetition = rawRep;
  }

  // Preserve id as trial_id when task/task_id already identifies the task (matching lane-matrix.ts).
  const rawTrialId = obj.trial_id ?? (hasExplicitTaskField ? obj.id : undefined);
  const trialId = typeof rawTrialId === 'string' && rawTrialId.trim().length > 0 ? rawTrialId.trim() : undefined;
  if (obj.termination !== undefined && obj.termination !== null) {
    if (typeof obj.termination !== 'string' || obj.termination.trim().length === 0) {
      throw new Error(`${label}: termination must be a non-empty string when provided, received ${JSON.stringify(obj.termination)}`);
    }
  }
  const termination = typeof obj.termination === 'string' ? obj.termination.trim() : undefined;
  if (obj.excluded !== undefined && typeof obj.excluded !== 'boolean') {
    throw new Error(`${label}: excluded must be a boolean when provided, received ${JSON.stringify(obj.excluded)}`);
  }
  if (obj.consent_violation !== undefined && typeof obj.consent_violation !== 'boolean') {
    throw new Error(`${label}: consent_violation must be a boolean when provided, received ${JSON.stringify(obj.consent_violation)}`);
  }
  const excluded = obj.excluded === true || (termination !== undefined && EXCLUDED_TERMINATIONS.has(termination));

  if (excluded) {
    return AaObservationSchema.parse({
      ...(trialId ? { trial_id: trialId } : {}),
      task,
      cluster,
      ...(cell ? { cell } : {}),
      ...(arm ? { arm } : {}),
      ...(model ? { model } : {}),
      ...(harness ? { harness } : {}),
      ...(repetition !== undefined ? { repetition } : {}),
      score: null,
      excluded: true,
    });
  }

  let score: number;
  if (termination === 'harness_error' || obj.consent_violation === true) {
    score = 0;
  } else if ('score' in obj && obj.score !== undefined) {
    score = parseFiniteScore(obj.score, label);
  } else if ('passed' in obj && obj.passed !== undefined) {
    if (typeof obj.passed !== 'boolean') {
      throw new Error(`${label}: passed must be a boolean, received ${JSON.stringify(obj.passed)}`);
    }
    score = obj.passed ? 1 : 0;
  } else if ('pass' in obj && obj.pass !== undefined) {
    if (obj.pass === true || obj.pass === 1) score = 1;
    else if (obj.pass === false || obj.pass === 0) score = 0;
    else throw new Error(`${label}: pass must be boolean or 0/1, received ${JSON.stringify(obj.pass)}`);
  } else if ('grade' in obj && obj.grade !== undefined) {
    if (obj.grade === 'pass') score = 1;
    else if (obj.grade === 'fail') score = 0;
    else throw new Error(`${label}: non-excluded grade must be "pass" or "fail", received ${JSON.stringify(obj.grade)}`);
  } else {
    throw new Error(`${label} (task ${JSON.stringify(task)}): must provide score, passed, pass, or grade`);
  }

  if (units === 'points' && (score < 0 || score > 1)) {
    throw new Error(
      `${label} (task ${JSON.stringify(task)}): score ${score} is outside [0, 1] under --units points (pass --units raw for unscaled scores)`,
    );
  }

  return AaObservationSchema.parse({
    ...(trialId ? { trial_id: trialId } : {}),
    task,
    cluster,
    ...(cell ? { cell } : {}),
    ...(arm ? { arm } : {}),
    ...(model ? { model } : {}),
    ...(harness ? { harness } : {}),
    ...(repetition !== undefined ? { repetition } : {}),
    score,
    excluded: false,
  });
}

export interface LoadAaObservationsOptions {
  units?: AaUnits;
  manifestPath?: string;
  /** Optional cell/arm selector: when set, skip rows from other cells before scoring so unscoreable other-cell rows do not abort loading. */
  cell?: string;
}

/** Load same-arm trial observations from JSONL or JSON (array or { trials | rows }). */
export function loadAaObservations(inputPath: string, opts: LoadAaObservationsOptions = {}): AaObservation[] {
  const abs = resolve(inputPath);
  if (!existsSync(abs)) {
    throw new Error(`input file not found: ${abs}`);
  }

  const checkManifestPath = (manifestPath: string) => {
    const manifestObj = JSON.parse(readFileSync(manifestPath, 'utf8')) as unknown;
    if (!manifestObj || typeof manifestObj !== 'object' || Array.isArray(manifestObj)) {
      throw new Error(`invalid manifest JSON (expected object): ${manifestPath}`);
    }
    assertNotSealedManifest(manifestObj as Record<string, unknown>, manifestPath);
  };

  const checkedManifests = new Set<string>();
  const maybeCheckManifest = (manifestPath: string) => {
    const resolved = resolve(manifestPath);
    if (!existsSync(resolved)) return;
    const real = realpathSync(resolved);
    if (checkedManifests.has(real)) return;
    checkedManifests.add(real);
    checkManifestPath(resolved);
  };

  // Check manifests beside both the supplied input path AND its canonical realpath target (catches symlinked held-out files).
  maybeCheckManifest(join(dirname(abs), 'manifest.json'));
  const canonAbs = realpathSync(abs);
  maybeCheckManifest(join(dirname(canonAbs), 'manifest.json'));
  if (opts.manifestPath) {
    const explicitManifest = resolve(opts.manifestPath);
    if (!existsSync(explicitManifest)) {
      throw new Error(`manifest file not found: ${explicitManifest}`);
    }
    maybeCheckManifest(explicitManifest);
  }

  const text = readFileSync(abs, 'utf8').trim();
  if (!text) {
    throw new Error(`input file is empty: ${abs}`);
  }

  const rawRows: unknown[] = [];
  let parsedAsSingleJson = false;
  if (text.startsWith('[') || text.startsWith('{')) {
    let parsedSingle: unknown;
    try {
      parsedSingle = JSON.parse(text) as unknown;
      parsedAsSingleJson = true;
    } catch {
      parsedAsSingleJson = false;
    }
    if (parsedAsSingleJson) {
      if (Array.isArray(parsedSingle)) {
        rawRows.push(...parsedSingle);
      } else if (parsedSingle && typeof parsedSingle === 'object') {
        const obj = parsedSingle as Record<string, unknown>;
        if (Array.isArray(obj.trials)) rawRows.push(...obj.trials);
        else if (Array.isArray(obj.rows)) rawRows.push(...obj.rows);
        else rawRows.push(parsedSingle);
      } else {
        throw new Error(`unsupported JSON top-level structure in ${abs}`);
      }
    }
  }

  if (!parsedAsSingleJson) {
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!.trim();
      if (!line) continue;
      try {
        rawRows.push(JSON.parse(line) as unknown);
      } catch (err) {
        throw new Error(`invalid JSON on line ${i + 1} of ${abs}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  if (rawRows.length === 0) {
    throw new Error(`no trial rows found in ${abs}`);
  }

  const out: AaObservation[] = [];
  for (let idx = 0; idx < rawRows.length; idx++) {
    const row = rawRows[idx];
    if (opts.cell !== undefined && row && typeof row === 'object' && !Array.isArray(row)) {
      const rec = row as Record<string, unknown>;
      const rowCell = typeof rec.cell === 'string' ? rec.cell.trim() : undefined;
      const rowArm = typeof rec.arm === 'string' ? rec.arm.trim() : undefined;
      if (rowCell !== opts.cell && rowArm !== opts.cell) {
        continue;
      }
    }
    out.push(normalizeAaRow(row, { units: opts.units, rowIndex: idx }));
  }
  if (opts.cell !== undefined && out.length === 0) {
    throw new Error(`no rows matched --cell/--arm ${JSON.stringify(opts.cell)} in ${abs}`);
  }
  return out;
}

// ---- Statistics helpers --------------------------------------------------------------------------------------------

/** Order-invariant, Neumaier-compensated sum so large/small raw values (e.g. [1e16, 1, -1e16]) never lose precision or depend on arrival order. */
function stableSum(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => Math.abs(b) - Math.abs(a) || a - b);
  let sum = 0;
  let c = 0;
  for (const x of sorted) {
    const t = sum + x;
    if (Math.abs(sum) >= Math.abs(x)) c += (sum - t) + x;
    else c += (x - t) + sum;
    sum = t;
  }
  return sum + c;
}

function stableMean(values: readonly number[]): number {
  return values.length > 0 ? stableSum(values) / values.length : 0;
}

function sampleVariance(values: readonly number[]): number {
  const n = values.length;
  if (n < 2) return 0;
  const meanVal = stableMean(values);
  let sq = 0;
  for (const v of values) {
    const d = v - meanVal;
    sq += d * d;
  }
  return sq / (n - 1);
}

function linearQuantile(sorted: readonly number[], p: number): number {
  const n = sorted.length;
  if (n === 0) throw new Error('cannot compute quantile of empty sample');
  if (n === 1) return sorted[0]!;
  const pos = (n - 1) * p;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const frac = pos - lo;
  return sorted[lo]! * (1 - frac) + sorted[hi]! * frac;
}

function medianNumber(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function shuffleInPlace<T>(arr: T[], rng: () => number): void {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = arr[i]!;
    arr[i] = arr[j]!;
    arr[j] = tmp;
  }
}

// ---- Core A/A noise-floor preflight --------------------------------------------------------------------------------

export interface AaPreflightOptions {
  /** Pre-stated minimum detectable difference (percentage points under units="points", raw units under units="raw"). */
  mdd: number;
  /** Two-sided significance level (default 0.05 -> 95% null interval). */
  alpha?: number;
  /** Target statistical power for effective_mde calculation (default 0.80). */
  power?: number;
  /** Number of seeded A-vs-A permutation draws (default 2000). */
  draws?: number;
  /** Deterministic PRNG seed (default 20261206). */
  seed?: number;
  /** Cluster design: paired within-task splits (default) vs unpaired between-cluster splits. */
  mode?: AaMode;
  /** Score & MDD units: "points" scales [0,1] scores by 100 to percentage points (default); "raw" uses raw units. */
  units?: AaUnits;
  /** Optional cell/arm filter when input contains multiple arms. */
  cell?: string;
  /** Minimum eligible clusters required (default 2 for paired, at least 4 for unpaired). */
  minClusters?: number;
  /** When true in paired mode, fail closed if any scored task has fewer than 2 replicates. */
  strictReplicates?: boolean;
}

export function runAaPreflight(
  observations: readonly AaObservation[],
  opts: AaPreflightOptions,
): AaPreflightReport {
  const mode: AaMode = opts.mode ?? 'paired';
  const units: AaUnits = opts.units ?? 'points';
  const alpha = opts.alpha ?? DEFAULT_AA_ALPHA;
  const power = opts.power ?? DEFAULT_AA_POWER;
  const draws = opts.draws ?? DEFAULT_AA_DRAWS;
  const seed = opts.seed ?? DEFAULT_AA_SEED;
  const minClusters = opts.minClusters ?? (mode === 'unpaired' ? MIN_UNPAIRED_CLUSTERS : DEFAULT_MIN_CLUSTERS);
  const strictReplicates = opts.strictReplicates === true;

  if (!Number.isFinite(opts.mdd) || opts.mdd <= 0) {
    throw new Error(`mdd must be a positive finite number, received ${String(opts.mdd)}`);
  }
  if (units === 'points' && opts.mdd > 100) {
    throw new Error(`mdd (${opts.mdd}) cannot exceed 100 under --units points`);
  }
  if (!Number.isFinite(alpha) || alpha <= 0 || alpha >= 0.5) {
    throw new Error(`alpha must be strictly between 0 and 0.5, received ${String(alpha)}`);
  }
  if (!Number.isFinite(power) || power < 0.5 || power >= 1) {
    throw new Error(`power must be in [0.5, 1), received ${String(power)}`);
  }
  if (!Number.isSafeInteger(draws) || draws < 200) {
    throw new Error(`draws must be an integer >= 200, received ${String(draws)}`);
  }
  if (!Number.isSafeInteger(seed)) {
    throw new Error(`seed must be a safe integer, received ${String(seed)}`);
  }
  const minClusterFloor = mode === 'unpaired' ? MIN_UNPAIRED_CLUSTERS : DEFAULT_MIN_CLUSTERS;
  if (!Number.isSafeInteger(minClusters) || minClusters < minClusterFloor) {
    throw new Error(`minClusters for ${mode} mode must be an integer >= ${minClusterFloor}, received ${String(minClusters)}`);
  }

  // Filter / enforce single-arm invariant so A and B arms or unlabeled rows are never silently mixed into an A/A test.
  const distinctCells = new Set<string>();
  let unlabeledCellCount = 0;
  for (const row of observations) {
    if (row.cell) distinctCells.add(row.cell);
    else unlabeledCellCount++;
  }
  let filtered: readonly AaObservation[] = observations;
  let activeCell: string | null = opts.cell ?? null;
  if (opts.cell) {
    filtered = observations.filter((r) => r.cell === opts.cell || r.arm === opts.cell);
    if (filtered.length === 0) {
      const avail = [...new Set([...distinctCells, ...observations.map((r) => r.arm).filter((x): x is string => Boolean(x))])].sort();
      throw new Error(`no rows matched --cell/--arm ${JSON.stringify(opts.cell)} (available: ${avail.join(', ') || 'none'})`);
    }
  } else if (distinctCells.size > 1) {
    throw new Error(
      `input contains multiple cells/arms (${[...distinctCells].sort().join(', ')}); pass --cell <id> so A/A preflight only measures same-arm replicates`,
    );
  } else if (distinctCells.size === 1) {
    if (unlabeledCellCount > 0) {
      throw new Error(
        `input mixes labeled cell/arm rows (${[...distinctCells][0]!}) with ${unlabeledCellCount} unlabeled row(s); label every row consistently or pass --cell <id>`,
      );
    }
    activeCell = [...distinctCells][0]!;
  }

  // Enforce single cell, arm, model, and harness identity within the selected slice so distinct treatments are never mixed.
  const distinctFilteredCells = new Set<string>();
  const distinctArms = new Set<string>();
  let unlabeledArmCount = 0;
  const distinctModels = new Set<string>();
  let unlabeledModelCount = 0;
  const distinctHarnesses = new Set<string>();
  let unlabeledHarnessCount = 0;
  for (const row of filtered) {
    if (row.cell) distinctFilteredCells.add(row.cell);
    if (row.arm) distinctArms.add(row.arm);
    else unlabeledArmCount++;
    if (row.model) distinctModels.add(row.model);
    else unlabeledModelCount++;
    if (row.harness) distinctHarnesses.add(row.harness);
    else unlabeledHarnessCount++;
  }
  if (distinctFilteredCells.size > 1) {
    throw new Error(
      `selected slice mixes multiple cells (${[...distinctFilteredCells].sort().join(', ')}); filter to a single cell`,
    );
  }
  if (distinctArms.size > 1) {
    throw new Error(
      `selected slice mixes multiple arms (${[...distinctArms].sort().join(', ')}); pass --arm <id> so A/A preflight only measures same-arm replicates`,
    );
  }
  if (distinctArms.size === 1 && unlabeledArmCount > 0) {
    throw new Error(
      `selected slice mixes rows labeled with arm ${[...distinctArms][0]!} and ${unlabeledArmCount} unlabeled arm row(s); label every row consistently`,
    );
  }
  if (distinctModels.size > 1) {
    throw new Error(
      `selected arm mixes multiple models (${[...distinctModels].sort().join(', ')}); pass --cell <id> or filter to one model so A/A preflight only measures same-arm replicates`,
    );
  }
  if (distinctModels.size === 1 && unlabeledModelCount > 0) {
    throw new Error(
      `selected arm mixes rows labeled with model ${[...distinctModels][0]!} and ${unlabeledModelCount} unlabeled model row(s); label every row consistently`,
    );
  }
  if (distinctHarnesses.size > 1) {
    throw new Error(
      `selected arm mixes multiple harnesses (${[...distinctHarnesses].sort().join(', ')}); pass --cell <id> or filter to one harness so A/A preflight only measures same-arm replicates`,
    );
  }
  if (distinctHarnesses.size === 1 && unlabeledHarnessCount > 0) {
    throw new Error(
      `selected arm mixes rows labeled with harness ${[...distinctHarnesses][0]!} and ${unlabeledHarnessCount} unlabeled harness row(s); label every row consistently`,
    );
  }

  const seenTrialIds = new Set<string>();
  const seenTaskReps = new Set<string>();
  const taskClusterMap = new Map<string, string>();
  const scored: Array<{ task: string; cluster: string; score: number; repetition?: number }> = [];
  let excludedCount = 0;
  for (let i = 0; i < filtered.length; i++) {
    const row = filtered[i]!;
    if (row.trial_id !== undefined) {
      if (seenTrialIds.has(row.trial_id)) {
        throw new Error(`Duplicate trial_id detected: ${JSON.stringify(row.trial_id)}`);
      }
      seenTrialIds.add(row.trial_id);
    }
    if (row.repetition !== undefined) {
      const repKey = JSON.stringify([row.cell ?? '', row.cluster, row.task, row.repetition]);
      if (seenTaskReps.has(repKey)) {
        throw new Error(
          `Duplicate repetition ${row.repetition} detected for task ${JSON.stringify(row.task)} in cluster ${JSON.stringify(row.cluster)}`,
        );
      }
      seenTaskReps.add(repKey);
    }
    const prevCluster = taskClusterMap.get(row.task);
    if (prevCluster !== undefined && prevCluster !== row.cluster) {
      throw new Error(
        `Inconsistent cluster assignment for task ${JSON.stringify(row.task)}: found both ${JSON.stringify(prevCluster)} and ${JSON.stringify(row.cluster)}`,
      );
    }
    taskClusterMap.set(row.task, row.cluster);
    if (row.excluded) {
      excludedCount++;
      continue;
    }
    if (row.score === null || !Number.isFinite(row.score)) {
      throw new Error(`observation ${i + 1} (task ${JSON.stringify(row.task)}): non-finite or null score on non-excluded trial`);
    }
    if (units === 'points' && (row.score < 0 || row.score > 1)) {
      throw new Error(
        `observation ${i + 1} (task ${JSON.stringify(row.task)}): score ${row.score} is outside [0, 1] under units="points"`,
      );
    }
    scored.push({
      task: row.task,
      cluster: row.cluster,
      score: row.score,
      ...(row.repetition !== undefined ? { repetition: row.repetition } : {}),
    });
  }

  const scale = units === 'points' ? 100 : 1;

  // Group scored trials by cluster -> task -> records[] in deterministic sorted order.
  const clusterMap = new Map<string, Map<string, Array<{ score: number; repetition?: number }>>>();
  const taskScoresMap = new Map<string, number[]>();
  for (const obs of scored) {
    let tasksInCluster = clusterMap.get(obs.cluster);
    if (!tasksInCluster) {
      tasksInCluster = new Map<string, Array<{ score: number; repetition?: number }>>();
      clusterMap.set(obs.cluster, tasksInCluster);
    }
    let arr = tasksInCluster.get(obs.task);
    if (!arr) {
      arr = [];
      tasksInCluster.set(obs.task, arr);
    }
    arr.push({
      score: obs.score,
      ...(obs.repetition !== undefined ? { repetition: obs.repetition } : {}),
    });

    let tArr = taskScoresMap.get(obs.task);
    if (!tArr) {
      tArr = [];
      taskScoresMap.set(obs.task, tArr);
    }
    tArr.push(obs.score);
  }

  const sortedClusterIds = [...clusterMap.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const sortedTaskIds = [...taskScoresMap.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const repCounts = sortedTaskIds.map((t) => taskScoresMap.get(t)!.length);
  const singleRepTasks = repCounts.filter((c) => c < 2).length;

  const repsSummary = {
    min: repCounts.length > 0 ? Math.min(...repCounts) : null,
    median: medianNumber(repCounts),
    max: repCounts.length > 0 ? Math.max(...repCounts) : null,
  };

  // Pooled within-task SD across all tasks with >= 2 replicates (ANOVA degrees-of-freedom weighted).
  let dfWithin = 0;
  let ssWithin = 0;
  for (const taskId of sortedTaskIds) {
    const vals = taskScoresMap.get(taskId)!;
    if (vals.length >= 2) {
      const df = vals.length - 1;
      dfWithin += df;
      ssWithin += df * sampleVariance(vals);
    }
  }
  const withinTaskSd = dfWithin > 0 ? Math.sqrt(ssWithin / dfWithin) * scale : null;

  // Cluster means and between-cluster SD (order-invariant compensated summation).
  const clusterMeans: number[] = [];
  for (const cid of sortedClusterIds) {
    const tMap = clusterMap.get(cid)!;
    const tIds = [...tMap.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const taskMeans: number[] = [];
    for (const tid of tIds) {
      const vals = tMap.get(tid)!;
      taskMeans.push(stableMean(vals.map((v) => v.score)));
    }
    clusterMeans.push(stableMean(taskMeans));
  }
  const meanScore = clusterMeans.length > 0
    ? stableMean(clusterMeans) * scale
    : null;
  const betweenClusterVar = clusterMeans.length >= 2 ? sampleVariance(clusterMeans) : null;
  const betweenClusterSd = betweenClusterVar !== null ? Math.sqrt(betweenClusterVar) * scale : null;

  const reasons: string[] = [];
  const warnings: string[] = [];
  const rng = seededRandom(seed);
  const zCrit = normalQuantile(1 - alpha / 2);
  const zPower = normalQuantile(power);

  const makeFailReport = (nEligibleClusters: number): AaPreflightReport => AaPreflightReportSchema.parse({
    schema: AA_PREFLIGHT_SCHEMA,
    status: 'fail',
    mode,
    units,
    cell: activeCell,
    mdd: opts.mdd,
    alpha,
    power,
    draws,
    seed,
    n_scored_trials: scored.length,
    n_excluded_trials: excludedCount,
    n_tasks: sortedTaskIds.length,
    n_clusters: sortedClusterIds.length,
    n_eligible_clusters: nEligibleClusters,
    dropped_single_rep_tasks: singleRepTasks,
    replicates_per_task: repsSummary,
    mean_score: meanScore,
    within_task_sd: withinTaskSd,
    between_cluster_sd: betweenClusterSd,
    se_aa: null,
    null_diff_ci: null,
    null_diff_half_width: null,
    null_diff_max_abs: null,
    effective_mde: null,
    zero_variance: false,
    estimated_clusters_for_null_floor: null,
    estimated_clusters_for_mde: null,
    reasons,
    warnings,
  });

  if (mode === 'paired') {
    // Build cluster-level replicate series so multi-task clusters keep repetition identity intact (one split per cluster).
    const eligibleClusters: Array<{ cluster: string; repMeans: number[]; half: number; variance: number }> = [];
    for (const cid of sortedClusterIds) {
      const tMap = clusterMap.get(cid)!;
      const tIds = [...tMap.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      const eligibleTaskIds = tIds.filter((tid) => tMap.get(tid)!.length >= 2);
      if (eligibleTaskIds.length === 0) continue;

      if (eligibleTaskIds.length === 1) {
        const recs = tMap.get(eligibleTaskIds[0]!)!;
        const repMeans = recs.every((r) => r.repetition !== undefined)
          ? [...recs].sort((a, b) => a.repetition! - b.repetition!).map((r) => r.score)
          : recs.map((r) => r.score).sort((a, b) => a - b);
        eligibleClusters.push({
          cluster: cid,
          repMeans,
          half: Math.floor(repMeans.length / 2),
          variance: sampleVariance(repMeans),
        });
      } else {
        // Multi-task cluster: require explicit repetition on every row so cluster splits never depend on arrival/shard order.
        const allExplicit = eligibleTaskIds.every((tid) => tMap.get(tid)!.every((r) => r.repetition !== undefined));
        if (!allExplicit) {
          throw new Error(
            `multi-task cluster ${JSON.stringify(cid)} has rows without explicit repetition indices; supply repetition on every row in multi-task clusters so cluster splits are invariant to row order`,
          );
        }
        const byRep = new Map<number, number[]>();
        for (const tid of eligibleTaskIds) {
          const recs = tMap.get(tid)!;
          for (const rec of recs) {
            const repKey = rec.repetition!;
            let bucket = byRep.get(repKey);
            if (!bucket) {
              bucket = [];
              byRep.set(repKey, bucket);
            }
            bucket.push(rec.score);
          }
        }
        const allRepKeys = [...byRep.keys()].sort((a, b) => a - b);
        // Keep only complete cluster repetitions covering every eligible task so task-mix imbalance cannot corrupt A/A diffs.
        const completeRepKeys = allRepKeys.filter((k) => byRep.get(k)!.length === eligibleTaskIds.length);
        if (completeRepKeys.length < allRepKeys.length) {
          warnings.push(
            `Multi-task cluster ${JSON.stringify(cid)} dropped ${allRepKeys.length - completeRepKeys.length} incomplete repetition(s) missing one or more tasks.`,
          );
        }
        if (completeRepKeys.length < 2) continue;
        const repMeans = completeRepKeys.map((k) => stableMean(byRep.get(k)!));
        eligibleClusters.push({
          cluster: cid,
          repMeans,
          half: Math.floor(repMeans.length / 2),
          variance: sampleVariance(repMeans),
        });
      }
    }

    if (singleRepTasks > 0) {
      warnings.push(
        `${singleRepTasks} task(s) had fewer than 2 scored replicates and could not enter paired A/A splits.`,
      );
    }

    if (eligibleClusters.length === 0) {
      reasons.push('insufficient_replicates: no task has >= 2 scored replicates for paired A/A preflight');
      return makeFailReport(0);
    }
    if (eligibleClusters.length < minClusters) {
      reasons.push(`insufficient_clusters: found ${eligibleClusters.length} eligible paired cluster(s), need at least ${minClusters}`);
      return makeFailReport(eligibleClusters.length);
    }
    const droppedClusters = sortedClusterIds.length - eligibleClusters.length;
    if (droppedClusters > 0) {
      warnings.push(
        `${droppedClusters} cluster(s) could not supply >= 2 complete paired repetitions and were excluded from paired A/A splits.`,
      );
    }
    if (strictReplicates && (singleRepTasks > 0 || droppedClusters > 0)) {
      reasons.push(
        `incomplete_replicates: ${singleRepTasks} task(s) had < 2 scored replicates and ${droppedClusters} cluster(s) lacked >= 2 complete paired repetitions under --strict-replicates`,
      );
      return makeFailReport(eligibleClusters.length);
    }

    const G = eligibleClusters.length;
    let sumClusterDiffVar = 0;
    let allZeroWithin = true;
    for (const c of eligibleClusters) {
      if (c.variance > 0) allZeroWithin = false;
      // Exact variance of (mean(A2) - mean(A1)) for two disjoint halves of size m drawn without replacement is 2*s^2/m.
      sumClusterDiffVar += (2 * c.variance) / c.half;
    }
    const seAa = Math.sqrt(sumClusterDiffVar / (G * G)) * scale;

    if (allZeroWithin) {
      warnings.push(
        'Zero within-cluster replicate variance across all paired replicates (noise floor = 0).',
      );
      const minClusterReps = Math.min(...eligibleClusters.map((c) => c.repMeans.length));
      if (G < 10 || minClusterReps < 3) {
        warnings.push(
          `Small-sample zero variance (${G} cluster(s), min ${minClusterReps} replicate(s)): observed zero jitter on small samples cannot rule out moderate underlying stochasticity.`,
        );
      }
      if (units === 'points' && meanScore !== null && (meanScore === 0 || meanScore === 100)) {
        warnings.push(
          'All scored trials sit at 0% or 100%; verify non-ceiling/non-floor headroom separately before counting a wave.',
        );
      }
      return AaPreflightReportSchema.parse({
        schema: AA_PREFLIGHT_SCHEMA,
        status: 'pass',
        mode,
        units,
        cell: activeCell,
        mdd: opts.mdd,
        alpha,
        power,
        draws,
        seed,
        n_scored_trials: scored.length,
        n_excluded_trials: excludedCount,
        n_tasks: sortedTaskIds.length,
        n_clusters: sortedClusterIds.length,
        n_eligible_clusters: G,
        dropped_single_rep_tasks: singleRepTasks,
        replicates_per_task: repsSummary,
        mean_score: meanScore,
        within_task_sd: withinTaskSd ?? 0,
        between_cluster_sd: betweenClusterSd,
        se_aa: 0,
        null_diff_ci: [0, 0],
        null_diff_half_width: 0,
        null_diff_max_abs: 0,
        effective_mde: 0,
        zero_variance: true,
        estimated_clusters_for_null_floor: G,
        estimated_clusters_for_mde: G,
        reasons: [],
        warnings,
      });
    }

    // Seeded cluster-preserving paired A-vs-A split permutation distribution (one split per cluster).
    const diffs = new Array<number>(draws);
    const scratchIndices: number[][] = eligibleClusters.map((c) =>
      Array.from({ length: c.repMeans.length }, (_, idx) => idx),
    );

    for (let b = 0; b < draws; b++) {
      let sumClusterDiff = 0;
      for (let ci = 0; ci < G; ci++) {
        const cluster = eligibleClusters[ci]!;
        const idxArr = scratchIndices[ci]!;
        shuffleInPlace(idxArr, rng);
        const m = cluster.half;
        let sumA1 = 0;
        let sumA2 = 0;
        for (let j = 0; j < m; j++) {
          sumA1 += cluster.repMeans[idxArr[j]!]!;
          sumA2 += cluster.repMeans[idxArr[m + j]!]!;
        }
        sumClusterDiff += (sumA2 - sumA1) / m;
      }
      diffs[b] = (sumClusterDiff / G) * scale;
    }

    diffs.sort((a, b) => a - b);
    const ciLo = linearQuantile(diffs, alpha / 2);
    const ciHi = linearQuantile(diffs, 1 - alpha / 2);
    const halfWidth = Math.max(0, (ciHi - ciLo) / 2);
    const maxAbs = Math.max(Math.abs(ciLo), Math.abs(ciHi));
    const effectiveMde = (zCrit + zPower) * seAa;

    const estNullClusters = halfWidth > 0 ? Math.max(G, Math.ceil(G * (halfWidth / opts.mdd) ** 2)) : G;
    const estMdeClusters = effectiveMde > 0 ? Math.max(G, Math.ceil(G * (effectiveMde / opts.mdd) ** 2)) : G;

    const tol = 1e-12 * Math.max(Math.abs(opts.mdd), Math.abs(halfWidth));
    const exceeds = halfWidth > opts.mdd + tol;
    if (exceeds) {
      reasons.push(
        `noise_floor_exceeds_mdd: empirical A/A ${Math.round((1 - alpha) * 100)}% null half-width (${halfWidth.toFixed(3)} ${units}) exceeds preregistered MDD (${opts.mdd} ${units}); need ~ ${estNullClusters} clusters for null floor or ~ ${estMdeClusters} clusters for ${Math.round(power * 100)}% power`,
      );
    }

    return AaPreflightReportSchema.parse({
      schema: AA_PREFLIGHT_SCHEMA,
      status: exceeds ? 'fail' : 'pass',
      mode,
      units,
      cell: activeCell,
      mdd: opts.mdd,
      alpha,
      power,
      draws,
      seed,
      n_scored_trials: scored.length,
      n_excluded_trials: excludedCount,
      n_tasks: sortedTaskIds.length,
      n_clusters: sortedClusterIds.length,
      n_eligible_clusters: G,
      dropped_single_rep_tasks: singleRepTasks,
      replicates_per_task: repsSummary,
      mean_score: meanScore,
      within_task_sd: withinTaskSd,
      between_cluster_sd: betweenClusterSd,
      se_aa: seAa,
      null_diff_ci: [ciLo, ciHi],
      null_diff_half_width: halfWidth,
      null_diff_max_abs: maxAbs,
      effective_mde: effectiveMde,
      zero_variance: false,
      estimated_clusters_for_null_floor: estNullClusters,
      estimated_clusters_for_mde: estMdeClusters,
      reasons,
      warnings,
    });
  }

  // ---- Unpaired mode: randomly split G clusters into two disjoint halves of floor(G/2) ----
  const G = clusterMeans.length;
  if (G < minClusters) {
    reasons.push(`insufficient_clusters: unpaired A/A preflight found ${G} cluster(s), need at least ${minClusters}`);
    return makeFailReport(G);
  }

  const halfG = Math.floor(G / 2);
  const sBetweenVar = betweenClusterVar ?? 0;
  const seAa = Math.sqrt((2 * sBetweenVar) / halfG) * scale;

  if (sBetweenVar === 0) {
    warnings.push('Zero between-cluster variance across all clusters (unpaired noise floor = 0).');
    if (units === 'points' && meanScore !== null && (meanScore === 0 || meanScore === 100)) {
      warnings.push(
        'All clusters sit at 0% or 100%; verify non-ceiling/non-floor headroom separately before counting a wave.',
      );
    }
    return AaPreflightReportSchema.parse({
      schema: AA_PREFLIGHT_SCHEMA,
      status: 'pass',
      mode,
      units,
      cell: activeCell,
      mdd: opts.mdd,
      alpha,
      power,
      draws,
      seed,
      n_scored_trials: scored.length,
      n_excluded_trials: excludedCount,
      n_tasks: sortedTaskIds.length,
      n_clusters: G,
      n_eligible_clusters: G,
      dropped_single_rep_tasks: 0,
      replicates_per_task: repsSummary,
      mean_score: meanScore,
      within_task_sd: withinTaskSd,
      between_cluster_sd: 0,
      se_aa: 0,
      null_diff_ci: [0, 0],
      null_diff_half_width: 0,
      null_diff_max_abs: 0,
      effective_mde: 0,
      zero_variance: true,
      estimated_clusters_for_null_floor: G,
      estimated_clusters_for_mde: G,
      reasons: [],
      warnings,
    });
  }

  const diffs = new Array<number>(draws);
  const idxArr = Array.from({ length: G }, (_, i) => i);
  for (let b = 0; b < draws; b++) {
    shuffleInPlace(idxArr, rng);
    let sumA1 = 0;
    let sumA2 = 0;
    for (let j = 0; j < halfG; j++) {
      sumA1 += clusterMeans[idxArr[j]!]!;
      sumA2 += clusterMeans[idxArr[halfG + j]!]!;
    }
    diffs[b] = ((sumA2 - sumA1) / halfG) * scale;
  }

  diffs.sort((a, b) => a - b);
  const ciLo = linearQuantile(diffs, alpha / 2);
  const ciHi = linearQuantile(diffs, 1 - alpha / 2);
  const halfWidth = Math.max(0, (ciHi - ciLo) / 2);
  const maxAbs = Math.max(Math.abs(ciLo), Math.abs(ciHi));
  const effectiveMde = (zCrit + zPower) * seAa;

  const estNullClusters = halfWidth > 0 ? Math.max(G, Math.ceil(G * (halfWidth / opts.mdd) ** 2)) : G;
  const estMdeClusters = effectiveMde > 0 ? Math.max(G, Math.ceil(G * (effectiveMde / opts.mdd) ** 2)) : G;

  const tol = 1e-12 * Math.max(Math.abs(opts.mdd), Math.abs(halfWidth));
  const exceeds = halfWidth > opts.mdd + tol;
  if (exceeds) {
    reasons.push(
      `noise_floor_exceeds_mdd: empirical unpaired A/A ${Math.round((1 - alpha) * 100)}% null half-width (${halfWidth.toFixed(3)} ${units}) exceeds preregistered MDD (${opts.mdd} ${units}); need ~ ${estNullClusters} clusters for null floor or ~ ${estMdeClusters} clusters for ${Math.round(power * 100)}% power`,
    );
  }

  return AaPreflightReportSchema.parse({
    schema: AA_PREFLIGHT_SCHEMA,
    status: exceeds ? 'fail' : 'pass',
    mode,
    units,
    cell: activeCell,
    mdd: opts.mdd,
    alpha,
    power,
    draws,
    seed,
    n_scored_trials: scored.length,
    n_excluded_trials: excludedCount,
    n_tasks: sortedTaskIds.length,
    n_clusters: G,
    n_eligible_clusters: G,
    dropped_single_rep_tasks: 0,
    replicates_per_task: repsSummary,
    mean_score: meanScore,
    within_task_sd: withinTaskSd,
    between_cluster_sd: betweenClusterSd,
    se_aa: seAa,
    null_diff_ci: [ciLo, ciHi],
    null_diff_half_width: halfWidth,
    null_diff_max_abs: maxAbs,
    effective_mde: effectiveMde,
    zero_variance: false,
    estimated_clusters_for_null_floor: estNullClusters,
    estimated_clusters_for_mde: estMdeClusters,
    reasons,
    warnings,
  });
}

export function formatAaPreflightSummary(report: AaPreflightReport): string {
  const unitLabel = report.units === 'points' ? 'pts' : 'units';
  const ciPct = Math.round((1 - report.alpha) * 100);
  const lines = [
    `aa-preflight: ${report.status.toUpperCase()} (mode=${report.mode}, clusters=${report.n_eligible_clusters}/${report.n_clusters}, scored=${report.n_scored_trials}, mdd=${report.mdd} ${unitLabel})`,
  ];
  if (report.within_task_sd !== null) {
    lines.push(`  within_task_sd: ${report.within_task_sd.toFixed(3)} ${unitLabel}`);
  }
  if (report.null_diff_ci !== null && report.null_diff_half_width !== null) {
    lines.push(
      `  null_diff_${ciPct}%_ci: [${report.null_diff_ci[0].toFixed(3)}, ${report.null_diff_ci[1].toFixed(3)}] ${unitLabel} (half-width ${report.null_diff_half_width.toFixed(3)} ${unitLabel})`,
    );
  }
  if (report.effective_mde !== null) {
    lines.push(`  effective_mde (${Math.round(report.power * 100)}% power): ${report.effective_mde.toFixed(3)} ${unitLabel}`);
  }
  for (const r of report.reasons) lines.push(`  FAIL: ${r}`);
  for (const w of report.warnings) lines.push(`  WARN: ${w}`);
  return lines.join('\n');
}

// ---- CLI -----------------------------------------------------------------------------------------------------------

function parseArgs(argv: string[]) {
  const singles = new Map<string, string>();
  const flags = new Set<string>();
  const valueFlags = new Set([
    '--input',
    '--mdd',
    '--alpha',
    '--power',
    '--draws',
    '--seed',
    '--mode',
    '--units',
    '--cell',
    '--arm',
    '--manifest',
    '--min-clusters',
    '--out',
  ]);
  const boolFlags = new Set(['--json', '--strict-replicates', '--help', '-h']);

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (boolFlags.has(a)) {
      flags.add(a);
    } else if (valueFlags.has(a)) {
      const next = argv[i + 1];
      if (next === undefined || next === '' || (next.startsWith('--') && (valueFlags.has(next) || boolFlags.has(next)))) {
        throw new Error(`missing value for ${a}`);
      }
      singles.set(a, next);
      i++;
    } else {
      throw new Error(`unknown argument: ${a}`);
    }
  }
  return { singles, flags };
}

function readNum(singles: Map<string, string>, flag: string, fallback: number): number {
  const raw = singles.get(flag);
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`invalid numeric value for ${flag}: ${raw}`);
  return n;
}

function usage(): string {
  return [
    'Usage:',
    '  bun scripts/eval-rigor/aa-preflight.ts --input <trials.jsonl|json> --mdd <points>',
    '      [--mode paired|unpaired] [--units points|raw] [--cell <id>] [--manifest <manifest.json>]',
    '      [--alpha 0.05] [--power 0.8] [--draws 2000] [--seed 20261206] [--min-clusters 2]',
    '      [--strict-replicates] [--json] [--out <aa-preflight.json>]',
  ].join('\n');
}

if (import.meta.main) {
  try {
    const { singles, flags } = parseArgs(process.argv.slice(2));
    if (flags.has('--help') || flags.has('-h')) {
      console.log(usage());
      process.exit(0);
    }

    const inputPath = singles.get('--input');
    const mddRaw = singles.get('--mdd');
    if (!inputPath) throw new Error('missing required --input <trials.jsonl|json>');
    if (mddRaw === undefined) throw new Error('missing required --mdd <points>');
    const mdd = Number(mddRaw);
    if (!Number.isFinite(mdd)) throw new Error(`invalid --mdd: ${mddRaw}`);

    const modeRaw = singles.get('--mode') ?? 'paired';
    const mode = AaModeSchema.parse(modeRaw);
    const unitsRaw = singles.get('--units') ?? 'points';
    const units = AaUnitsSchema.parse(unitsRaw);

    const cellFlag = singles.get('--cell') ?? singles.get('--arm');
    if (singles.has('--cell') && singles.has('--arm') && singles.get('--cell') !== singles.get('--arm')) {
      throw new Error('conflicting --cell and --arm values');
    }

    const minClustersRaw = singles.get('--min-clusters');
    const minClusters = minClustersRaw !== undefined ? Number(minClustersRaw) : undefined;
    if (minClusters !== undefined && !Number.isSafeInteger(minClusters)) {
      throw new Error(`invalid --min-clusters: ${minClustersRaw}`);
    }

    const outPath = singles.get('--out');
    if (outPath) {
      const absOut = resolve(outPath);
      const absInput = resolve(inputPath);
      const protectedInputs = [absInput, join(dirname(absInput), 'manifest.json')];
      if (existsSync(absInput)) {
        protectedInputs.push(join(dirname(realpathSync(absInput)), 'manifest.json'));
      }
      if (singles.has('--manifest')) protectedInputs.push(resolve(singles.get('--manifest')!));
      const outExists = existsSync(absOut);
      const outReal = outExists ? realpathSync(absOut) : null;
      const outStat = outExists ? statSync(absOut) : null;
      for (const p of protectedInputs) {
        if (absOut === p) {
          throw new Error(`refusing to overwrite input or manifest file with --out: ${outPath}`);
        }
        if (outExists && existsSync(p)) {
          const pReal = realpathSync(p);
          const pStat = statSync(p);
          if (outReal === pReal || (outStat!.dev === pStat.dev && outStat!.ino === pStat.ino)) {
            throw new Error(`refusing to overwrite input or manifest file (same underlying file) with --out: ${outPath}`);
          }
        }
      }
    }

    const observations = loadAaObservations(inputPath, {
      units,
      manifestPath: singles.get('--manifest'),
      cell: cellFlag,
    });

    const report = runAaPreflight(observations, {
      mdd,
      alpha: readNum(singles, '--alpha', DEFAULT_AA_ALPHA),
      power: readNum(singles, '--power', DEFAULT_AA_POWER),
      draws: readNum(singles, '--draws', DEFAULT_AA_DRAWS),
      seed: readNum(singles, '--seed', DEFAULT_AA_SEED),
      mode,
      units,
      cell: cellFlag,
      minClusters,
      strictReplicates: flags.has('--strict-replicates'),
    });

    if (outPath) {
      const absOut = resolve(outPath);
      mkdirSync(dirname(absOut), { recursive: true });
      const tmpOut = join(dirname(absOut), `.${basename(absOut)}.tmp.${process.pid}.${randomBytes(6).toString('hex')}`);
      try {
        writeFileSync(tmpOut, JSON.stringify(report, null, 2) + '\n');
        renameSync(tmpOut, absOut);
      } catch (err) {
        try { rmSync(tmpOut, { force: true }); } catch { /* ignore cleanup error */ }
        throw err;
      }
    }

    if (flags.has('--json')) {
      process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    } else {
      console.log(formatAaPreflightSummary(report));
    }
    process.exitCode = report.status === 'pass' ? 0 : 1;
  } catch (err) {
    console.error(`aa-preflight: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 2;
  }
}
