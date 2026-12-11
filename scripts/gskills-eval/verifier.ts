/**
 * Harbor-compatible separate artifact verifier & 4-axis trial scorecard assembler.
 *
 * Isolation guarantee:
 *   1. Stages ONLY declared deliverables (copied by exact relative path, rejecting leaf
 *      AND parent-directory symlink escapes via realpathSync containment) plus immutable
 *      non-deliverable seed fixtures into a fresh temporary verifier directory.
 *   2. Undeclared files created by the agent never enter the verifier directory and are
 *      recorded under `dropped_undeclared_files`.
 *   3. Untrusted code execution inside task.verify() runs via runSandboxedNode (Docker
 *      --network none --read-only in live runs; Node --permission in keyless selftest).
 *   4. VerifierInfraError sets verifier_infra_error (so Docker startup failure becomes
 *      infra_error, never a model loss); malformed artifact exceptions produce a trial-local
 *      failed check rather than aborting sibling trials.
 *   5. Writes Harbor-compatible `reward.json` and `grading.json`.
 */

import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { VerifierInfraError } from './tasks.ts';
import type {
  BucketSummary,
  DeliverableTaskSpec,
  EfficiencyObservation,
  GradingCheck,
  GradingJson,
  HarborRewardJson,
  ProcessObservation,
  StyleHygieneResult,
  TrialScorecard,
  VerifyRuntimeOptions,
} from './types.ts';
import { TRIGGER_BUCKETS } from './types.ts';

const STRAY_TEMP_PATTERNS = [
  /\.tmp$/i,
  /\.bak$/i,
  /\.swp$/i,
  /~$/,
  /(?:^|\/)\.DS_Store$/,
  /(?:^|\/)debug\.log$/i,
  /(?:^|\/)scratch\./i,
];

function isInsideRoot(candidateAbs: string, rootReal: string): boolean {
  const normRoot = rootReal.endsWith(sep) ? rootReal : rootReal + sep;
  return candidateAbs === rootReal || candidateAbs.startsWith(normRoot);
}

function walkRelativeFiles(rootDir: string, rootReal: string, baseDir = rootDir): string[] {
  if (!existsSync(rootDir)) return [];
  const out: string[] = [];
  let entries;
  try {
    entries = readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return [];
  }
  for (const entry of entries) {
    const full = join(rootDir, entry.name);
    let realFull: string;
    try {
      realFull = realpathSync(full);
    } catch {
      continue;
    }
    if (!isInsideRoot(realFull, rootReal)) continue;
    if (entry.isDirectory()) {
      out.push(...walkRelativeFiles(full, rootReal, baseDir));
    } else if (entry.isFile()) {
      out.push(relative(baseDir, full).replace(/\\/g, '/'));
    }
  }
  return out.sort();
}

export function materializeTaskWorkspace(
  task: DeliverableTaskSpec,
  workspaceDir: string,
  extraFiles?: Readonly<Record<string, string>>,
): void {
  mkdirSync(workspaceDir, { recursive: true });
  for (const [rel, content] of Object.entries(task.seed_files)) {
    const dest = join(workspaceDir, rel);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, content, 'utf8');
  }
  if (extraFiles) {
    for (const [rel, content] of Object.entries(extraFiles)) {
      const dest = join(workspaceDir, rel);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, content, 'utf8');
    }
  }
}

export function auditWorkspaceHygiene(
  task: DeliverableTaskSpec,
  workspaceDir: string,
): StyleHygieneResult {
  const wsReal = existsSync(workspaceDir) ? realpathSync(workspaceDir) : resolve(workspaceDir);
  const allFiles = walkRelativeFiles(workspaceDir, wsReal);
  const seedSet = new Set(Object.keys(task.seed_files));
  const deliverableSet = new Set(task.deliverables);

  const strayTempFiles = allFiles.filter(
    (f) => !seedSet.has(f) && !deliverableSet.has(f) && STRAY_TEMP_PATTERNS.some((re) => re.test(f)),
  );

  const modifiedProtected: string[] = [];
  for (const prot of task.protected_files) {
    const expected = task.seed_files[prot];
    const full = join(workspaceDir, prot);
    if (!existsSync(full)) {
      modifiedProtected.push(prot);
      continue;
    }
    let realFull: string;
    try {
      realFull = realpathSync(full);
    } catch {
      modifiedProtected.push(prot);
      continue;
    }
    if (!isInsideRoot(realFull, wsReal)) {
      modifiedProtected.push(prot);
      continue;
    }
    try {
      const lst = lstatSync(full);
      const rst = lstatSync(realFull);
      if (lst.isSymbolicLink() || !rst.isFile() || rst.size !== Buffer.byteLength(expected, 'utf8')) {
        modifiedProtected.push(prot);
        continue;
      }
      const actual = readFileSync(realFull, 'utf8');
      if (actual !== expected) modifiedProtected.push(prot);
    } catch {
      modifiedProtected.push(prot);
    }
  }

  const deliverablesPresent = task.deliverables.every((d) => {
    const full = join(workspaceDir, d);
    if (!existsSync(full)) return false;
    try {
      const st = lstatSync(full);
      if (st.isSymbolicLink() || !st.isFile()) return false;
      const realFull = realpathSync(full);
      return isInsideRoot(realFull, wsReal);
    } catch {
      return false;
    }
  });

  const subChecks = [
    deliverablesPresent,
    modifiedProtected.length === 0,
    strayTempFiles.length === 0,
  ];
  const score = Number((subChecks.filter(Boolean).length / subChecks.length).toFixed(4));

  return {
    stray_temp_files: strayTempFiles,
    protected_files_untouched: modifiedProtected.length === 0,
    modified_protected_files: modifiedProtected,
    deliverables_present: deliverablesPresent,
    hygiene_score: score,
  };
}

/**
 * Run the Harbor-style `separate` artifact verifier.
 * Copies ONLY declared deliverables + immutable non-deliverable seed fixtures into a fresh
 * temp stage dir, verifying realpath containment for every ancestor directory and leaf.
 */
export function runSeparateVerifier(
  task: DeliverableTaskSpec,
  agentWorkspaceDir: string,
  artifactOutDir?: string,
  runtimeOpts?: VerifyRuntimeOptions,
): { grading: GradingJson; hygiene: StyleHygieneResult } {
  const hygiene = auditWorkspaceHygiene(task, agentWorkspaceDir);
  const stageDir = mkdtempSync(join(tmpdir(), 'gskills-separate-verify-'));
  const wsReal = existsSync(agentWorkspaceDir) ? realpathSync(agentWorkspaceDir) : resolve(agentWorkspaceDir);

  try {
    const deliverableSet = new Set(task.deliverables);
    const seedSet = new Set(Object.keys(task.seed_files));
    const allWsFiles = walkRelativeFiles(agentWorkspaceDir, wsReal);
    const droppedUndeclared = allWsFiles.filter((f) => !deliverableSet.has(f) && !seedSet.has(f));

    for (const [rel, content] of Object.entries(task.seed_files)) {
      if (deliverableSet.has(rel)) continue;
      const dest = join(stageDir, rel);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, content, 'utf8');
    }

    const stagedFiles: string[] = [];
    const missingDeliverables: string[] = [];
    for (const rel of task.deliverables) {
      const src = join(agentWorkspaceDir, rel);
      if (!existsSync(src)) {
        missingDeliverables.push(rel);
        continue;
      }
      let realSrc: string;
      try {
        const st = lstatSync(src);
        if (st.isSymbolicLink() || !st.isFile()) {
          missingDeliverables.push(rel);
          continue;
        }
        realSrc = realpathSync(src);
      } catch {
        missingDeliverables.push(rel);
        continue;
      }
      if (!isInsideRoot(realSrc, wsReal)) {
        missingDeliverables.push(rel);
        continue;
      }
      const dest = join(stageDir, rel);
      mkdirSync(dirname(dest), { recursive: true });
      try {
        copyFileSync(realSrc, dest);
        stagedFiles.push(rel);
      } catch {
        missingDeliverables.push(rel);
      }
    }

    let checks: GradingCheck[] = [];
    let verifierInfraError: string | null = null;
    try {
      checks = task.verify(stageDir, runtimeOpts);
    } catch (err) {
      if (err instanceof VerifierInfraError) {
        verifierInfraError = err.message;
        checks = [
          {
            id: 'verifier_infra_startup',
            passed: false,
            severity: 'required',
            detail: err.message,
          },
        ];
      } else {
        checks = [
          {
            id: 'verifier_artifact_exception',
            passed: false,
            severity: 'required',
            detail: 'Malformed artifact threw during verification: ' + (err instanceof Error ? err.message : String(err)),
          },
        ];
      }
    }

    const requiredChecks = checks.filter((c) => c.severity === 'required');
    const checksPassed = checks.filter((c) => c.passed).length;
    const checksTotal = checks.length;
    const submissionExists = missingDeliverables.length === 0;
    const allRequiredPass =
      verifierInfraError === null &&
      submissionExists &&
      requiredChecks.length > 0 &&
      requiredChecks.every((c) => c.passed);
    const overallScore =
      verifierInfraError !== null || checksTotal === 0
        ? 0
        : Number((checksPassed / checksTotal).toFixed(4));
    const rewardVal = allRequiredPass ? 1.0 : 0.0;

    const reward: HarborRewardJson = {
      schema: 'harbor-reward/1',
      task_id: task.id,
      reward: rewardVal,
      pass: allRequiredPass,
      overall_score: overallScore,
      submission_exists: submissionExists,
      build_ok: allRequiredPass,
      checks_passed: checksPassed,
      checks_total: checksTotal,
      verifier_infra_error: verifierInfraError,
    };

    const grading: GradingJson = {
      schema: 'gskills-eval-grading/1',
      task_id: task.id,
      verifier_mode: 'separate',
      staged_files: stagedFiles,
      missing_deliverables: missingDeliverables,
      dropped_undeclared_files: droppedUndeclared,
      verifier_infra_error: verifierInfraError,
      checks,
      reward,
    };

    if (artifactOutDir) {
      mkdirSync(artifactOutDir, { recursive: true });
      writeFileSync(join(artifactOutDir, 'reward.json'), JSON.stringify(reward, null, 2) + '\n');
      writeFileSync(join(artifactOutDir, 'grading.json'), JSON.stringify(grading, null, 2) + '\n');
    }

    return { grading, hygiene };
  } finally {
    rmSync(stageDir, { recursive: true, force: true });
  }
}

/**
 * Eligible outcome trial denominator per docs/methodology.md item 9:
 *   - Excludes unattempted/cap_stopped and infra_error trials (published in separate columns).
 *   - Keeps harness_error and timeout IN the denominator as failures against the arm/harness.
 */
export function isEligibleTrial(card: TrialScorecard): boolean {
  return (
    card.executed &&
    !card.efficiency.infra_error &&
    card.efficiency.error_class !== 'cap_stopped' &&
    card.efficiency.error_class !== 'infra_error' &&
    card.efficiency.error_class !== 'model_error'
  );
}

/**
 * Eligible routing observation denominator:
 *   - Same as isEligibleTrial, PLUS on the gskills arm requires a healthy pre-turn resolver
 *     observation so a crashed/missing resolver never earns false negative-control credit.
 */
export function isRoutingEligibleTrial(card: TrialScorecard): boolean {
  if (!isEligibleTrial(card)) return false;
  if (card.arm === 'gskills' && (!card.process.resolver_observed || card.process.resolver_error !== null)) {
    return false;
  }
  return true;
}

/** Effective outcome pass per docs/methodology.md item 9: pass follows the grade whatever the termination,
 *  voided only for harness_error, infra_error, or cap_stopped (never voiding a passing artifact on timeout). */
export function isEffectivePass(card: TrialScorecard): boolean {
  return (
    card.outcome.pass &&
    card.efficiency.error_class !== 'harness_error' &&
    card.efficiency.error_class !== 'infra_error' &&
    card.efficiency.error_class !== 'model_error' &&
    card.efficiency.error_class !== 'cap_stopped'
  );
}

export function buildTrialScorecard(input: {
  trial_id: string;
  task_id: string;
  model: string;
  arm: 'plain' | 'gskills';
  executed?: boolean;
  grading: GradingJson;
  hygiene: StyleHygieneResult;
  process: ProcessObservation;
  efficiency: EfficiencyObservation;
}): TrialScorecard {
  const { grading, hygiene, process: proc, efficiency } = input;
  const loadedSet = new Set(proc.loaded_skills);
  const matchSet = new Set(proc.resolver_matches);

  const resolverHealthy = input.arm !== 'gskills' || (proc.resolver_observed && proc.resolver_error === null);
  const expectedSkillsHit = proc.should_trigger
    ? proc.expected_skills.some((s) => loadedSet.has(s) || matchSet.has(s))
    : true;
  const requiredHelpersHit =
    proc.expected_required_helpers.length === 0
      ? true
      : proc.expected_required_helpers.every((h) => loadedSet.has(h) || matchSet.has(h));
  const falseTrigger = !proc.should_trigger && proc.resolver_fired;
  const falseLoad = !proc.should_trigger && proc.loaded_skills.length > 0;
  const triggerCorrect = !resolverHealthy
    ? false
    : proc.should_trigger
      ? expectedSkillsHit && requiredHelpersHit
      : !falseTrigger && !falseLoad;

  const effectivePass =
    grading.reward.pass &&
    efficiency.error_class !== 'harness_error' &&
    efficiency.error_class !== 'infra_error' &&
    efficiency.error_class !== 'model_error' &&
    efficiency.error_class !== 'cap_stopped';

  return {
    schema: 'gskills-eval-scorecard/1',
    trial_id: input.trial_id,
    task_id: input.task_id,
    model: input.model,
    arm: input.arm,
    bucket: proc.bucket,
    executed: input.executed ?? true,
    outcome: {
      pass: effectivePass,
      overall_score: effectivePass ? grading.reward.overall_score : (efficiency.error_class === 'harness_error' ? 0 : grading.reward.overall_score),
      submission_exists: grading.reward.submission_exists,
      build_ok: effectivePass && grading.reward.build_ok,
      checks_passed: grading.reward.checks_passed,
      checks_total: grading.reward.checks_total,
      failed_check_ids: grading.checks.filter((c) => !c.passed).map((c) => c.id),
    },
    process: {
      should_trigger: proc.should_trigger,
      bucket: proc.bucket,
      resolver_observed: proc.resolver_observed,
      resolver_error: proc.resolver_error,
      resolver_fired: proc.resolver_fired,
      resolver_top1: proc.resolver_top1,
      resolver_matches: [...proc.resolver_matches],
      attempted_skills: [...proc.attempted_skills],
      loaded_skills: [...proc.loaded_skills],
      expected_skills_hit: expectedSkillsHit,
      required_helpers_hit: requiredHelpersHit,
      false_trigger: falseTrigger,
      false_load: falseLoad,
      trigger_correct: triggerCorrect,
      verified_before_finish: proc.verified_before_finish,
      tool_calls: proc.tool_calls,
    },
    style_hygiene: hygiene,
    efficiency,
  };
}

/**
 * Join eligible plain and gskills scorecards by (model, task_id) and compute paired regressive flips:
 *   1 if plain passed and gskills failed (including gskills harness_error or timeout);
 *   0 if paired and non-regressive; null if unpaired or ineligible (cap_stopped / infra_error).
 */
export function computePairedRegressiveFlips(scorecards: TrialScorecard[]): void {
  const plainByPair = new Map<string, TrialScorecard>();
  const gskillsByPair = new Map<string, TrialScorecard>();
  for (const c of scorecards) {
    if (!c) continue;
    c.efficiency.regressive_flips = null;
    if (!isEligibleTrial(c)) continue;
    const key = `${c.model}::${c.task_id}`;
    if (c.arm === 'plain') plainByPair.set(key, c);
    else if (c.arm === 'gskills') gskillsByPair.set(key, c);
  }
  for (const [key, gCard] of gskillsByPair) {
    const pCard = plainByPair.get(key);
    if (!pCard) continue;
    const flipped = isEffectivePass(pCard) && !isEffectivePass(gCard) ? 1 : 0;
    gCard.efficiency.regressive_flips = flipped;
    pCard.efficiency.regressive_flips = 0;
  }
}

export function wilsonInterval(k: number, n: number, z = 1.959963984540054): [number, number] {
  if (n <= 0) return [0, 0];
  const p = k / n;
  const denom = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p) + (z * z) / (4 * n)) / n)) / denom;
  return [Number(Math.max(0, center - half).toFixed(4)), Number(Math.min(1, center + half).toFixed(4))];
}

export function aggregateBucketMatrix(scorecards: readonly TrialScorecard[]): BucketSummary[] {
  const summaries: BucketSummary[] = [];
  for (const bucket of TRIGGER_BUCKETS) {
    const allRows = scorecards.filter((s) => s.bucket === bucket);
    if (allRows.length === 0) continue;
    const shouldTrigger = bucket !== 'negative_control';
    const eligible = allRows.filter(isEligibleTrial);
    const routingEligible = allRows.filter(isRoutingEligibleTrial);
    const n = eligible.length;
    const nRouting = routingEligible.length;
    const passCount = eligible.filter(isEffectivePass).length;
    const avg = (vals: number[]): number | null =>
      vals.length > 0 ? Number((vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(4)) : null;

    const flipVals = eligible
      .map((r) => r.efficiency.regressive_flips)
      .filter((v): v is number => typeof v === 'number');

    summaries.push({
      bucket,
      should_trigger: shouldTrigger,
      n_planned: allRows.length,
      n,
      n_routing: nRouting,
      pass_count: passCount,
      pass_rate: n > 0 ? Number((passCount / n).toFixed(4)) : null,
      pass_wilson_95: n > 0 ? wilsonInterval(passCount, n) : null,
      mean_outcome_score: avg(eligible.map((r) => r.outcome.overall_score)),
      mean_hygiene_score: avg(eligible.map((r) => r.style_hygiene.hygiene_score)),
      resolver_fire_rate:
        nRouting > 0 ? Number((routingEligible.filter((r) => r.process.resolver_fired).length / nRouting).toFixed(4)) : null,
      expected_skill_recall:
        shouldTrigger && nRouting > 0
          ? Number((routingEligible.filter((r) => r.process.expected_skills_hit).length / nRouting).toFixed(4))
          : null,
      false_trigger_rate:
        !shouldTrigger && nRouting > 0
          ? Number((routingEligible.filter((r) => r.process.false_trigger).length / nRouting).toFixed(4))
          : null,
      false_load_rate:
        !shouldTrigger && nRouting > 0
          ? Number((routingEligible.filter((r) => r.process.false_load).length / nRouting).toFixed(4))
          : null,
      trigger_accuracy:
        nRouting > 0 ? Number((routingEligible.filter((r) => r.process.trigger_correct).length / nRouting).toFixed(4)) : null,
      mean_usd: n > 0 ? Number((eligible.reduce((a, r) => a + r.efficiency.usd, 0) / n).toFixed(6)) : null,
      mean_wall_ms: n > 0 ? Math.round(eligible.reduce((a, r) => a + r.efficiency.wall_ms, 0) / n) : null,
      cap_stopped_count: allRows.filter((r) => !r.executed || r.efficiency.error_class === 'cap_stopped').length,
      infra_error_count: allRows.filter((r) => r.executed && (r.efficiency.infra_error || r.efficiency.error_class === 'infra_error')).length,
      model_error_count: allRows.filter((r) => r.executed && r.efficiency.error_class === 'model_error').length,
      timeout_count: allRows.filter((r) => r.executed && r.efficiency.error_class === 'timeout').length,
      harness_error_count: allRows.filter((r) => r.executed && r.efficiency.error_class === 'harness_error').length,
      regressive_flips_total: flipVals.length > 0 ? flipVals.reduce((a, b) => a + b, 0) : null,
    });
  }
  return summaries;
}
