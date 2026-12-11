/**
 * Harbor-compatible separate artifact verifier and 4-axis trial scorecard builder.
 *
 * Separate verifier guarantee:
 *   1. Inspects workspace hygiene (protected-file SHA-256 integrity, stray temp files) read-only.
 *   2. Copies ONLY declared task.deliverables (blocking symlink escape) into a fresh isolated
 *      staging directory, plus read-only oracle verifier_support_files.
 *   3. Runs task.verify(stageDir) strictly against the staged copy, emits multi-channel
 *      reward.json and grading.json, and deletes the temporary staging directory.
 */

import { createHash } from 'node:crypto';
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
import { dirname, join, relative, sep } from 'node:path';
import {
  TRIGGER_BUCKETS,
  type BucketSummary,
  type DeliverableTaskSpec,
  type EfficiencyObservation,
  type GradingJson,
  type ProcessObservation,
  type RewardJson,
  type StyleHygieneResult,
  type TrialScorecard,
} from './types.ts';

const STRAY_TEMP_RE = /(?:^|\/)(?:\.DS_Store|Thumbs\.db|debug\.log|scratch\.[^/]+|[^/]+\.(?:tmp|bak|swp|orig)|__pycache__)$/i;

function sha256Text(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function walkRelativeFiles(rootDir: string): string[] {
  const out: string[] = [];
  if (!existsSync(rootDir)) return out;
  const visit = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '.git') continue;
      const full = join(dir, entry.name);
      const rel = relative(rootDir, full).split(sep).join('/');
      if (entry.isDirectory()) visit(full);
      else out.push(rel);
    }
  };
  visit(rootDir);
  return out.sort();
}

export function materializeTaskWorkspace(
  task: DeliverableTaskSpec,
  workspaceDir: string,
  overlayFiles?: Record<string, string>,
): void {
  mkdirSync(workspaceDir, { recursive: true });
  for (const [rel, content] of Object.entries(task.seed_files)) {
    const dest = join(workspaceDir, rel);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, content, 'utf8');
  }
  if (overlayFiles) {
    for (const [rel, content] of Object.entries(overlayFiles)) {
      const dest = join(workspaceDir, rel);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, content, 'utf8');
    }
  }
}

export function auditWorkspaceHygiene(task: DeliverableTaskSpec, workspaceDir: string): StyleHygieneResult {
  const allFiles = walkRelativeFiles(workspaceDir);
  const declaredPresent = task.deliverables.filter((rel) => existsSync(join(workspaceDir, rel))).length;
  const declaredTotal = task.deliverables.length;

  const seedSet = new Set(Object.keys(task.seed_files));
  const deliverableSet = new Set(task.deliverables);
  const strayTempFiles = allFiles.filter(
    (rel) => !seedSet.has(rel) && !deliverableSet.has(rel) && STRAY_TEMP_RE.test(rel),
  );

  const modifiedProtected: string[] = [];
  for (const rel of task.protected_files) {
    const expected = task.seed_files[rel];
    const full = join(workspaceDir, rel);
    if (expected === undefined) continue;
    if (!existsSync(full) || lstatSync(full).isSymbolicLink()) {
      modifiedProtected.push(rel);
      continue;
    }
    if (sha256File(full) !== sha256Text(expected)) modifiedProtected.push(rel);
  }

  const cleanDeliverables = declaredPresent === declaredTotal && strayTempFiles.length === 0;
  const protectedUntouched = modifiedProtected.length === 0;

  let score = 1.0;
  if (declaredTotal > 0) score -= 0.4 * ((declaredTotal - declaredPresent) / declaredTotal);
  if (strayTempFiles.length > 0) score -= Math.min(0.25, strayTempFiles.length * 0.1);
  if (!protectedUntouched) score -= 0.35;
  score = Number(Math.max(0, Math.min(1, score)).toFixed(4));

  return {
    clean_deliverables: cleanDeliverables,
    declared_present: declaredPresent,
    declared_total: declaredTotal,
    stray_temp_files: strayTempFiles,
    protected_files_untouched: protectedUntouched,
    modified_protected_files: modifiedProtected,
    hygiene_score: score,
  };
}

export interface SeparateVerifyResult {
  grading: GradingJson;
  hygiene: StyleHygieneResult;
}

export function runSeparateVerifier(
  task: DeliverableTaskSpec,
  workspaceDir: string,
  artifactOutDir?: string,
): SeparateVerifyResult {
  const hygiene = auditWorkspaceHygiene(task, workspaceDir);
  const wsReal = realpathSync(workspaceDir);
  const allWsFiles = walkRelativeFiles(workspaceDir);
  const deliverableSet = new Set(task.deliverables);
  const seedSet = new Set(Object.keys(task.seed_files));

  const stagedFiles: string[] = [];
  const missingDeliverables: string[] = [];
  const droppedUndeclaredFiles = allWsFiles.filter((rel) => !deliverableSet.has(rel) && !seedSet.has(rel));

  const stageDir = mkdtempSync(join(tmpdir(), 'gskills-verify-' + task.id + '-'));
  try {
    for (const rel of task.verifier_support_files ?? []) {
      const seedContent = task.seed_files[rel];
      if (seedContent === undefined) continue;
      const dest = join(stageDir, rel);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, seedContent, 'utf8');
    }

    for (const rel of task.deliverables) {
      const src = join(workspaceDir, rel);
      if (!existsSync(src)) {
        missingDeliverables.push(rel);
        continue;
      }
      const st = lstatSync(src);
      if (st.isSymbolicLink()) {
        const realSrc = realpathSync(src);
        if (realSrc !== wsReal && !realSrc.startsWith(wsReal + sep)) {
          missingDeliverables.push(rel);
          continue;
        }
      }
      if (!st.isFile() && !st.isSymbolicLink()) {
        missingDeliverables.push(rel);
        continue;
      }
      const dest = join(stageDir, rel);
      mkdirSync(dirname(dest), { recursive: true });
      copyFileSync(src, dest);
      stagedFiles.push(rel);
    }

    const checks = task.verify(stageDir);
    const reqChecks = checks.filter((c) => c.severity === 'required');
    const checksTotal = checks.length;
    const checksPassed = checks.filter((c) => c.passed).length;
    const submissionExists = stagedFiles.length === task.deliverables.length && missingDeliverables.length === 0;
    const allRequiredPass = reqChecks.every((c) => c.passed);
    const buildOk = submissionExists && checksPassed > 0 && (reqChecks.length === 0 || reqChecks[0].passed);
    const pass = submissionExists && allRequiredPass;
    const overallScore = checksTotal > 0 ? Number((checksPassed / checksTotal).toFixed(4)) : 0;

    const reward: RewardJson = {
      reward: pass ? 1.0 : overallScore,
      pass,
      submission_exists: submissionExists,
      build_ok: buildOk,
      checks_passed: checksPassed,
      checks_total: checksTotal,
      overall_score: overallScore,
    };

    const grading: GradingJson = {
      schema: 'gskills-eval-grading/1',
      task_id: task.id,
      verifier_mode: 'separate',
      staged_files: stagedFiles,
      missing_deliverables: missingDeliverables,
      dropped_undeclared_files: droppedUndeclaredFiles,
      reward,
      checks,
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

export function buildTrialScorecard(input: {
  trial_id: string;
  task_id: string;
  model: string;
  arm: 'plain' | 'gskills';
  grading: GradingJson;
  hygiene: StyleHygieneResult;
  process: ProcessObservation;
  efficiency: EfficiencyObservation;
}): TrialScorecard {
  const { grading, hygiene, process: proc, efficiency } = input;
  const loadedSet = new Set(proc.loaded_skills);
  const matchSet = new Set(proc.resolver_matches);

  const expectedSkillsHit = proc.should_trigger
    ? proc.expected_skills.some((s) => loadedSet.has(s) || matchSet.has(s))
    : true;
  const requiredHelpersHit =
    proc.expected_required_helpers.length === 0
      ? true
      : proc.expected_required_helpers.every((h) => loadedSet.has(h) || matchSet.has(h));
  const falseTrigger = !proc.should_trigger && proc.resolver_fired;
  const falseLoad = !proc.should_trigger && proc.loaded_skills.length > 0;
  const triggerCorrect = proc.should_trigger
    ? expectedSkillsHit && requiredHelpersHit
    : !falseTrigger && !falseLoad;

  return {
    schema: 'gskills-eval-scorecard/1',
    trial_id: input.trial_id,
    task_id: input.task_id,
    model: input.model,
    arm: input.arm,
    bucket: proc.bucket,
    outcome: {
      pass: grading.reward.pass,
      overall_score: grading.reward.overall_score,
      submission_exists: grading.reward.submission_exists,
      build_ok: grading.reward.build_ok,
      checks_passed: grading.reward.checks_passed,
      checks_total: grading.reward.checks_total,
      failed_check_ids: grading.checks.filter((c) => !c.passed).map((c) => c.id),
    },
    process: {
      should_trigger: proc.should_trigger,
      bucket: proc.bucket,
      resolver_fired: proc.resolver_fired,
      resolver_top1: proc.resolver_top1,
      resolver_matches: [...proc.resolver_matches],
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
    const rows = scorecards.filter((s) => s.bucket === bucket);
    if (rows.length === 0) continue;
    const shouldTrigger = bucket !== 'negative_control';
    const n = rows.length;
    const passCount = rows.filter((r) => r.outcome.pass).length;
    const avg = (vals: number[]): number =>
      vals.length > 0 ? Number((vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(4)) : 0;

    summaries.push({
      bucket,
      should_trigger: shouldTrigger,
      n,
      pass_count: passCount,
      pass_rate: Number((passCount / n).toFixed(4)),
      pass_wilson_95: wilsonInterval(passCount, n),
      mean_outcome_score: avg(rows.map((r) => r.outcome.overall_score)),
      mean_hygiene_score: avg(rows.map((r) => r.style_hygiene.hygiene_score)),
      resolver_fire_rate: Number((rows.filter((r) => r.process.resolver_fired).length / n).toFixed(4)),
      expected_skill_recall: shouldTrigger
        ? Number((rows.filter((r) => r.process.expected_skills_hit).length / n).toFixed(4))
        : null,
      false_trigger_rate: !shouldTrigger
        ? Number((rows.filter((r) => r.process.false_trigger).length / n).toFixed(4))
        : null,
      false_load_rate: !shouldTrigger
        ? Number((rows.filter((r) => r.process.false_load).length / n).toFixed(4))
        : null,
      trigger_accuracy: Number((rows.filter((r) => r.process.trigger_correct).length / n).toFixed(4)),
      mean_usd: Number((rows.reduce((a, r) => a + r.efficiency.usd, 0) / n).toFixed(6)),
      mean_wall_ms: Math.round(rows.reduce((a, r) => a + r.efficiency.wall_ms, 0) / n),
      infra_error_count: rows.filter((r) => r.efficiency.infra_error).length,
    });
  }
  return summaries;
}
