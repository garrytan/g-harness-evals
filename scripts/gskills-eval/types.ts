/**
 * Shared types for the 4-bucket skill-trigger and 4-axis trial scorecard eval suite
 * (scripts/gskills-eval/). Harbor-compatible reward.json + grading.json + scorecard.json.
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
  /** True for explicit, implicit, contextual_noisy; false for negative_control. */
  should_trigger: boolean;
  /** Acceptable primary target skill slug(s) for positive prompts; empty for negative controls. */
  expected_skills: readonly string[];
  /** Composable required helper slug(s) that must accompany the primary skill when applicable. */
  expected_required_helpers?: readonly string[];
  /** Realistic user prompt sent verbatim to the resolver or agent. */
  prompt: string;
  /** Short category note for error slicing (e.g. "qr-svg", "cron-ops", "coding-negative"). */
  domain: string;
  near_miss_skill?: string;
  tags: string[];
}

export type SkillTriggerPrompt = GskillsEvalPrompt;

export interface ResourceEnvelope {
  cpu_floor: number;
  cpu_ceiling: number;
  mem_floor_mb: number;
  mem_ceiling_mb: number;
  timeout_s: number;
}

export interface GradingCheck {
  id: string;
  passed: boolean;
  severity: 'required' | 'advisory';
  detail: string;
  measured?: number | string;
  limit?: number | string;
}

export interface VerifyRuntimeOptions {
  /** 'docker' runs untrusted node scripts inside a throwaway --network none --read-only container;
   *  'node-permission' uses Node 24 --permission --allow-fs-read=<stageDir> for keyless tests. */
  sandboxMode?: 'docker' | 'node-permission';
  dockerImage?: string;
}

export interface DeliverableTaskSpec {
  id: string;
  bucket: TriggerBucket;
  should_trigger: boolean;
  expected_skills: readonly string[];
  expected_required_helpers?: readonly string[];
  title: string;
  instruction: string;
  /** Workspace-relative deliverable paths staged into the separate verifier. */
  deliverables: readonly string[];
  /** Seed files copied into workspace before agent starts; verified untouched unless listed in deliverables. */
  protected_files: readonly string[];
  seed_files: Readonly<Record<string, string>>;
  /** Immutable seed files copied into the separate verifier stage dir (e.g., trusted test files/data). */
  verifier_support_files?: readonly string[];
  /** Known-good artifact set (Harbor Oracle) that MUST score reward=1.0 in selftest. */
  gold_files: Readonly<Record<string, string>>;
  /** Known-broken artifact set (R152 planted bug) that MUST score pass=false on planted_bug_expected_check_id. */
  planted_bug_files: Readonly<Record<string, string>>;
  planted_bug_expected_check_id: string;
  resource_envelope: ResourceEnvelope;
  /** Separate artifact-only verifier executed solely on staged deliverables + immutable seed fixtures. */
  verify: (stageDir: string, runtimeOpts?: VerifyRuntimeOptions) => GradingCheck[];
}

/** Harbor-compatible verifier/reward.json payload. */
export interface HarborRewardJson {
  schema: 'harbor-reward/1';
  task_id: string;
  reward: number;
  pass: boolean;
  overall_score: number;
  submission_exists: boolean;
  build_ok: boolean;
  checks_passed: number;
  checks_total: number;
  verifier_infra_error: string | null;
}

/** Harbor-compatible verifier/grading.json payload. */
export interface GradingJson {
  schema: 'gskills-eval-grading/1';
  task_id: string;
  verifier_mode: 'separate';
  staged_files: string[];
  missing_deliverables: string[];
  dropped_undeclared_files: string[];
  verifier_infra_error: string | null;
  checks: GradingCheck[];
  reward: HarborRewardJson;
}

export interface StyleHygieneResult {
  stray_temp_files: string[];
  protected_files_untouched: boolean;
  modified_protected_files: string[];
  deliverables_present: boolean;
  hygiene_score: number;
}

export interface ProcessObservation {
  should_trigger: boolean;
  bucket: TriggerBucket;
  expected_skills: readonly string[];
  expected_required_helpers: readonly string[];
  /** True when a valid pre-turn resolver event was captured from host stdout on the gskills arm. */
  resolver_observed: boolean;
  /** Non-null if the resolver extension threw an error during before_agent_start. */
  resolver_error: string | null;
  resolver_fired: boolean;
  resolver_top1: string | null;
  resolver_matches: readonly string[];
  /** Skill slugs mentioned in assistant tool calls (attempts, including failed reads). */
  attempted_skills: readonly string[];
  /** Skill slugs confirmed loaded via correlated successful tool results (isError === false). */
  loaded_skills: readonly string[];
  /** True when a non-error bash/read verification step followed the last write/edit call. */
  verified_before_finish: boolean;
  tool_calls: number;
}

export type TrialErrorClass =
  | 'none'
  | 'model_failure'
  | 'model_error'
  | 'timeout'
  | 'harness_error'
  | 'infra_error'
  | 'cap_stopped';

export interface EfficiencyObservation {
  turns: number;
  tool_calls: number;
  wall_ms: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  usd: number;
  /** Count of proxy requests with usage_unknown (billed at worst-case reservation, not measured usage). */
  usage_unknown_requests?: number;
  /** Portion of usd attributable to usage_unknown worst-case reservations. */
  reserved_unknown_usd?: number;
  /** True when the retained diagnostic transcript file exceeded its diagnostic size cap (live scoring stays exact). */
  transcript_truncated?: boolean;
  infra_error: boolean;
  error_class: TrialErrorClass;
  /** 1 if paired plain trial passed and gskills trial failed; 0 if paired and non-regressive; null if unpaired/ineligible. */
  regressive_flips: number | null;
  cpu_count: number;
  mem_mb: number;
  utc_timestamp: string;
}

/** Unified 4-axis trial scorecard. */
export interface TrialScorecard {
  schema: 'gskills-eval-scorecard/1';
  trial_id: string;
  task_id: string;
  model: string;
  arm: 'plain' | 'gskills';
  bucket: TriggerBucket;
  /** False when the trial was skipped before container launch (e.g., after an earlier cap_stopped). */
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
    attempted_skills: string[];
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
  /** Total planned scorecards in this bucket (including skipped/cap_stopped/infra_error). */
  n_planned: number;
  /** Eligible outcome denominator (excludes cap_stopped and infra_error; keeps harness_error and timeout as fails). */
  n: number;
  /** Eligible routing denominator (excludes cap_stopped, infra_error, and unhealthy gskills resolver trials). */
  n_routing: number;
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
  model_error_count: number;
  timeout_count: number;
  harness_error_count: number;
  regressive_flips_total: number | null;
}
