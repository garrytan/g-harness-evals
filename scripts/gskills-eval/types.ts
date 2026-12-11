/**
 * Contracts for the 4-bucket skill-trigger matrix and 4-axis trial scorecard
 * used to evaluate offline @gskills/core routing and live agent deliverables.
 */

export const TRIGGER_BUCKETS = [
  'explicit',
  'implicit',
  'contextual_noisy',
  'negative_control',
] as const;

export type TriggerBucket = (typeof TRIGGER_BUCKETS)[number];

export interface GskillsEvalPrompt {
  id: string;
  bucket: TriggerBucket;
  should_trigger: boolean;
  domain: string;
  prompt: string;
  /** Acceptable primary skill slugs for should_trigger: true prompts (empty for negative controls). */
  expected_skills: string[];
  /** Required composed helper slugs expected alongside the primary skill. */
  expected_required_helpers?: string[];
  /** Domain-adjacent skill that a negative-control prompt risks false-triggering. */
  near_miss_skill?: string;
  tags: string[];
}

export interface ResourceEnvelope {
  cpu_floor: number;
  cpu_ceiling: number;
  mem_floor_mb: number;
  mem_ceiling_mb: number;
  timeout_s: number;
}

export interface VerifyRuntimeOptions {
  /** Execution isolation for agent-authored code checks: 'docker' (--network none --read-only) or 'node-permission'. */
  sandboxMode?: 'node-permission' | 'docker';
  dockerImage?: string;
}

export interface GradingCheck {
  id: string;
  passed: boolean;
  severity: 'required' | 'advisory';
  detail: string;
  measured?: number | string;
  limit?: number | string;
}

/** Multi-channel Harbor-compatible reward artifact emitted alongside binary pass. */
export interface RewardJson {
  reward: number;
  pass: boolean;
  submission_exists: boolean;
  build_ok: boolean;
  checks_passed: number;
  checks_total: number;
  overall_score: number;
}

export interface GradingJson {
  schema: 'gskills-eval-grading/1';
  task_id: string;
  verifier_mode: 'separate';
  staged_files: string[];
  missing_deliverables: string[];
  dropped_undeclared_files: string[];
  reward: RewardJson;
  checks: GradingCheck[];
}

export interface DeliverableTaskSpec {
  id: string;
  bucket: TriggerBucket;
  should_trigger: boolean;
  expected_skills: string[];
  expected_required_helpers?: string[];
  title: string;
  /** Pure task prompt shown to the agent (zero grader hints). */
  instruction: string;
  /** Declared deliverable paths transferred to the isolated separate verifier. */
  deliverables: string[];
  /** Seeded files that the agent must not modify. */
  protected_files: string[];
  /** Read-only seeded verifier support files (e.g. unit test harness) staged from oracle seed, never agent workspace. */
  verifier_support_files?: string[];
  /** Clean starting workspace (no .git, no grader/oracle files). */
  seed_files: Record<string, string>;
  /** Verified gold oracle deliverables (must score 1.0 in keyless selftest). */
  gold_files: Record<string, string>;
  /** Realistic subtly broken deliverables (must score 0.0 on planted_bug_expected_check_id). */
  planted_bug_files: Record<string, string>;
  planted_bug_expected_check_id: string;
  resource_envelope: ResourceEnvelope;
  /** Deterministic verifier invoked ONLY against an isolated staging directory containing declared deliverables. */
  verify: (stageDir: string, runtimeOpts?: VerifyRuntimeOptions) => GradingCheck[];
}

export interface ProcessObservation {
  should_trigger: boolean;
  bucket: TriggerBucket;
  expected_skills: string[];
  expected_required_helpers: string[];
  resolver_observed: boolean;
  resolver_error: string | null;
  resolver_fired: boolean;
  resolver_top1: string | null;
  resolver_matches: string[];
  loaded_skills: string[];
  verified_before_finish: boolean;
  tool_calls: number;
}

export interface StyleHygieneResult {
  clean_deliverables: boolean;
  declared_present: number;
  declared_total: number;
  stray_temp_files: string[];
  protected_files_untouched: boolean;
  modified_protected_files: string[];
  hygiene_score: number;
}

export type TrialErrorClass =
  | 'none'
  | 'model_failure'
  | 'infra_error'
  | 'cap_stopped'
  | 'harness_error';

export interface EfficiencyObservation {
  turns: number;
  tool_calls: number;
  wall_ms: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  usd: number;
  infra_error: boolean;
  error_class: TrialErrorClass;
  /** Paired plain-pass -> gskills-fail regression count (0 or 1 when paired & eligible; null when unpaired/ineligible). */
  regressive_flips: number | null;
  cpu_count: number;
  mem_mb: number;
  utc_timestamp: string;
}

/** Four-axis trial scorecard (Outcome, Process, Style/Hygiene, Efficiency). */
export interface TrialScorecard {
  schema: 'gskills-eval-scorecard/1';
  trial_id: string;
  task_id: string;
  model: string;
  arm: 'plain' | 'gskills';
  bucket: TriggerBucket;
  /** False when skipped after a prior cap stop before container launch. */
  executed: boolean;
  outcome: {
    pass: boolean;
    overall_score: number;
    submission_exists: boolean;
    build_ok: boolean;
    checks_passed: number;
    checks_total: number;
    failed_check_ids: string[];
  };
  process: {
    should_trigger: boolean;
    bucket: TriggerBucket;
    resolver_observed: boolean;
    resolver_error: string | null;
    resolver_fired: boolean;
    resolver_top1: string | null;
    resolver_matches: string[];
    loaded_skills: string[];
    expected_skills_hit: boolean;
    required_helpers_hit: boolean;
    false_trigger: boolean;
    false_load: boolean;
    trigger_correct: boolean;
    verified_before_finish: boolean;
    tool_calls: number;
  };
  style_hygiene: StyleHygieneResult;
  efficiency: EfficiencyObservation;
}

export interface BucketSummary {
  bucket: TriggerBucket;
  should_trigger: boolean;
  /** Total planned trials in this bucket. */
  n_planned: number;
  /** Eligible counted trials (executed, excluding cap_stopped, infra_error, and harness_error). */
  n: number;
  pass_count: number;
  pass_rate: number | null;
  pass_wilson_95: [number, number] | null;
  mean_outcome_score: number | null;
  mean_hygiene_score: number | null;
  resolver_fire_rate: number | null;
  expected_skill_recall: number | null;
  false_trigger_rate: number | null;
  false_load_rate: number | null;
  trigger_accuracy: number | null;
  mean_usd: number | null;
  mean_wall_ms: number | null;
  cap_stopped_count: number;
  infra_error_count: number;
  harness_error_count: number;
  regressive_flips_total: number | null;
}
