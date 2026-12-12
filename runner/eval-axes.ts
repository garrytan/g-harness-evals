/**
 * Shared multi-channel partial-credit reward (Harbor / EDA-bench), trajectory
 * non-regression tracking (IC-Atlas regressive_flips), and 4-axis trial scoring
 * (OpenAI eval-skills: outcome, process, style_hygiene, efficiency).
 *
 * Pure TypeScript with zero external dependencies so every runner and offline
 * analyzer can import and re-score trials at $0 API cost.
 */

/** Harbor / EDA-bench-compatible multi-channel reward emitted alongside strict binary pass/solved. */
export interface MultiChannelReward {
  /** Continuous 0..1 partial-credit reward (matches overall_score). */
  reward: number;
  /** Strict binary pass/solved bit (never relaxed). */
  pass: boolean;
  /** True when a diff/deliverable exists, false when verified empty, null when snapshot was truncated/unknown. */
  submission_exists: boolean | null;
  /** True when build/syntax/module execution succeeded without build failure, or null when unobserved. */
  build_ok: boolean | null;
  /** Number of checks passed. */
  checks_passed: number;
  /** Total number of checks evaluated. */
  checks_total: number;
  /** Continuous 0..1 aggregate score across checks. */
  overall_score: number;
  /** Optional channel breakdown for suites with hidden (f2p) and baseline (p2p) suites. */
  f2p_passed?: number;
  f2p_total?: number;
  f2p_pass_fraction?: number | null;
  p2p_passed?: number;
  p2p_total?: number;
  p2p_pass_fraction?: number | null;
}

/** One verification checkpoint in a multi-step session or multi-ticket run. */
export interface CheckCheckpoint {
  /** Step identifier, e.g. 'session-1', 'session-2', or 'repo-t1'. */
  step: string;
  /** Map of check/test id -> pass (true) or fail (false). */
  checks: Record<string, boolean>;
}

/** One observed fix-B -> break-A transition where a previously passing check turned FAIL. */
export interface RegressiveFlipEvent {
  id: string;
  passed_at: string;
  regressed_at: string;
}

/** Multi-step trajectory non-regression summary across checkpoints. */
export interface TrajectorySummary {
  checkpoints: number;
  /** Count of PASS -> FAIL transitions across consecutive checkpoints (fix B -> break A). */
  regressive_flips: number;
  /** Sorted unique check/test IDs that regressed at least once. */
  regressed_ids: string[];
  /** Ordered list of observed regression transitions. */
  flips: RegressiveFlipEvent[];
  /**
   * Fraction of previously-passing check IDs that did not regress on later checkpoints.
   * Null when fewer than 2 checkpoints or no check passed prior to the last checkpoint.
   */
  retention_rate: number | null;
}

/** OpenAI 4-axis trial scorecard (Outcome, Process, Style/Hygiene, Efficiency). */
export interface EvalAxesSummary {
  outcome: {
    pass: boolean | null;
    overall_score: number | null;
    checks_passed: number;
    checks_total: number;
    submission_exists: boolean | null;
    build_ok: boolean | null;
  };
  process: {
    skill_or_tool_activated: boolean | null;
    verify_loop_observed: boolean | null;
    steps_completed: number;
    steps_planned: number;
    activations: Record<string, number>;
  };
  style_hygiene: {
    clean: boolean | null;
    convention_violations: number;
    hygiene_issues: string[];
    changed_files: number | null;
    /** Whether the agent's diff added or modified a test file (distinct from execution verification). */
    test_added?: boolean | null;
  };
  efficiency: {
    wall_ms: number;
    requests: number | null;
    input_tokens: number | null;
    output_tokens: number | null;
    cache_read_tokens: number | null;
    usd: number | null;
    regressive_flips: number;
    retention_rate: number | null;
  };
}

/** Deterministic IEEE-754 half-up 4-decimal rounding (exact parity with scripts/week-eng/week-grade.py). */
export const round4 = (n: number): number => {
  const c = Math.max(0, Math.min(1, n));
  return Math.floor(c * 10000 + 0.5) / 10000;
};

/**
 * Compute regressive flips (fix B -> break A) across ordered verification checkpoints.
 *
 * Only genuine PASS -> FAIL transitions are counted as flips: a check that flips PASS -> FAIL
 * at step 2 and stays FAIL at step 3 counts as 1 flip; if it recovers PASS at step 3 and
 * breaks again at step 4, that counts as 2 flips.
 */
export function computeRegressiveFlips(checkpoints: readonly CheckCheckpoint[]): TrajectorySummary {
  if (checkpoints.length === 0) {
    return { checkpoints: 0, regressive_flips: 0, regressed_ids: [], flips: [], retention_rate: null };
  }

  const lastState = new Map<string, boolean>();
  const lastPassedAt = new Map<string, string>();
  const everPassedBeforeLast = new Set<string>();
  const flips: RegressiveFlipEvent[] = [];

  for (let i = 0; i < checkpoints.length; i++) {
    const cp = checkpoints[i]!;
    const isLast = i === checkpoints.length - 1;
    for (const [id, passed] of Object.entries(cp.checks)) {
      const prev = lastState.get(id);
      if (passed) {
        lastState.set(id, true);
        lastPassedAt.set(id, cp.step);
        if (!isLast) everPassedBeforeLast.add(id);
      } else {
        if (prev === true) {
          flips.push({
            id,
            passed_at: lastPassedAt.get(id) ?? checkpoints[i - 1]!.step,
            regressed_at: cp.step,
          });
        }
        lastState.set(id, false);
      }
    }
  }

  const regressedSet = new Set(flips.map((f) => f.id));
  const regressed_ids = [...regressedSet].sort();
  const retention_rate =
    checkpoints.length >= 2 && everPassedBeforeLast.size > 0
      ? round4((everPassedBeforeLast.size - regressedSet.size) / everPassedBeforeLast.size)
      : null;

  return {
    checkpoints: checkpoints.length,
    regressive_flips: flips.length,
    regressed_ids,
    flips,
    retention_rate,
  };
}

/** Build Harbor/EDA-bench-compatible multi-channel reward from an Ideal Harness TaskGradeResult. */
export function buildIdealHarnessReward(
  grade: {
    passed: boolean;
    passed_checks: number;
    total_checks: number;
    score: number;
    checks: ReadonlyArray<{ id: string; passed: boolean; detail: string }>;
  },
  opts: { submissionExists?: boolean | null; buildOk?: boolean } = {},
): MultiChannelReward {
  const checks_total = Math.max(0, Math.floor(grade.total_checks));
  const checks_passed = Math.max(0, Math.min(checks_total, Math.floor(grade.passed_checks)));
  const hasGraderException = grade.checks.some((c) => c.id === 'grader_exception' && !c.passed);
  const hasSyntaxOrImportError = grade.checks.some(
    (c) =>
      !c.passed &&
      /\b(?:SyntaxError|ERR_MODULE_NOT_FOUND|ERR_INVALID_MODULE_SPECIFIER|Cannot find module)\b/.test(c.detail),
  );
  const build_ok = opts.buildOk ?? (!hasGraderException && !hasSyntaxOrImportError);
  // Keep unknown snapshot completeness (null) distinct from a verified empty diff (false):
  // verified empty diff zeroes non-passing credit; unknown completeness preserves measured grader check credit.
  const submission_exists: boolean | null =
    opts.submissionExists === null
      ? null
      : (opts.submissionExists ?? (checks_passed > 0 || !hasGraderException));
  let overall_score =
    !grade.passed && opts.submissionExists === false
      ? 0
      : checks_total > 0
        ? round4(checks_passed / checks_total)
        : 0;
  if (grade.passed) overall_score = 1;
  else if (overall_score >= 1) overall_score = 0.9999;

  return {
    reward: overall_score,
    pass: Boolean(grade.passed),
    submission_exists,
    build_ok,
    checks_passed,
    checks_total,
    overall_score,
  };
}

export interface WeekGradeLike {
  ticket_id: string;
  f2p: { passed: boolean; failing: readonly string[]; total?: number; passed_count?: number };
  p2p: {
    new_failures: readonly string[];
    deleted: readonly string[];
    unverified?: readonly string[];
    build_failures?: readonly string[];
    baseline_size?: number;
  };
  conventions?: Record<string, { pass: boolean | null; rules: readonly string[]; checked_files?: number }>;
  test_added?: boolean;
  changelog_present?: boolean | null;
  solved: boolean;
  timed_out?: boolean;
  diff_files: readonly string[];
  build?: { exit?: number | null };
}

/**
 * Build Harbor/EDA-bench-compatible multi-channel reward from a week-eng WeekGrade.
 *
 * Captures both hidden-test (f2p) pass fraction and baseline-suite (p2p) pass fraction.
 * Uses overall_score = f2p_pass_fraction * p2p_pass_fraction (halved if build failed) so:
 *   - 0%-diff do-nothing runs never inflate score from passing baseline tests (0 * 1.0 = 0),
 *   - partial hidden-test progress (e.g. 44.8% f2p with 100% p2p) preserves full signal (0.448),
 *   - baseline regressions discount partial credit proportionally,
 *   - overall_score === 1.0 if and only if strict binary pass (solved) is true.
 */
export function buildWeekReward(
  grade: WeekGradeLike | null,
  opts: { f2pTotal?: number } = {},
): MultiChannelReward {
  if (!grade) {
    const f2pTotal = Math.max(0, Math.floor(opts.f2pTotal ?? 0));
    return {
      reward: 0,
      pass: false,
      submission_exists: false,
      build_ok: false,
      checks_passed: 0,
      checks_total: f2pTotal,
      overall_score: 0,
      f2p_passed: 0,
      f2p_total: f2pTotal,
      f2p_pass_fraction: null,
      p2p_passed: 0,
      p2p_total: 0,
      p2p_pass_fraction: null,
    };
  }

  const f2pFailing = grade.f2p.failing.length;
  const declaredF2pTotal =
    typeof grade.f2p.total === 'number' && Number.isFinite(grade.f2p.total) && grade.f2p.total >= 0
      ? Math.floor(grade.f2p.total)
      : typeof opts.f2pTotal === 'number' && Number.isFinite(opts.f2pTotal) && opts.f2pTotal >= 0
        ? Math.floor(opts.f2pTotal)
        : f2pFailing > 0
          ? f2pFailing
          : grade.f2p.passed
            ? 1
            : 0;
  const f2p_total = Math.max(declaredF2pTotal, f2pFailing);
  const f2p_passed =
    typeof grade.f2p.passed_count === 'number' && Number.isFinite(grade.f2p.passed_count)
      ? Math.max(0, Math.min(f2p_total, Math.floor(grade.f2p.passed_count)))
      : Math.max(0, f2p_total - f2pFailing);
  const f2p_pass_fraction = f2p_total > 0 ? round4(f2p_passed / f2p_total) : (grade.f2p.passed ? 1 : 0);

  const p2pFailed =
    grade.p2p.new_failures.length +
    grade.p2p.deleted.length +
    (grade.p2p.unverified?.length ?? 0);
  const declaredP2pTotal =
    typeof grade.p2p.baseline_size === 'number' && Number.isFinite(grade.p2p.baseline_size) && grade.p2p.baseline_size >= 0
      ? Math.floor(grade.p2p.baseline_size)
      : p2pFailed;
  const p2p_total = Math.max(declaredP2pTotal, p2pFailed);
  const p2p_passed = Math.max(0, p2p_total - p2pFailed);
  const p2p_pass_fraction = p2p_total > 0 ? round4(p2p_passed / p2p_total) : (p2pFailed === 0 ? 1 : 0);

  const submission_exists = grade.diff_files.length > 0;
  const buildExit = grade.build?.exit;
  const buildFailures = grade.p2p.build_failures?.length ?? 0;
  const build_ok = (buildExit === undefined || buildExit === null || buildExit === 0) && buildFailures === 0;

  const checks_passed = f2p_passed + p2p_passed;
  const checks_total = f2p_total + p2p_total;

  let overall_score: number;
  if (grade.solved) {
    overall_score = 1;
  } else {
    const raw = f2p_pass_fraction * p2p_pass_fraction;
    const adjusted = build_ok ? raw : raw * 0.5;
    overall_score = round4(adjusted);
    if (overall_score >= 1) overall_score = 0.9999;
  }

  return {
    reward: overall_score,
    pass: Boolean(grade.solved),
    submission_exists,
    build_ok,
    checks_passed,
    checks_total,
    overall_score,
    f2p_passed,
    f2p_total,
    f2p_pass_fraction,
    p2p_passed,
    p2p_total,
    p2p_pass_fraction,
  };
}

/** Build Harbor/EDA-bench-compatible multi-channel reward from core runner predicate results. */
export function buildPredicateReward(grade: {
  grade: 'pass' | 'fail' | 'n/a';
  predicates: ReadonlyArray<{ id: string; kind: 'required' | 'forbidden_effect' | 'secondary'; passed: boolean }>;
}): MultiChannelReward {
  const primary = grade.predicates.filter((p) => p.kind !== 'secondary');
  const checks_total = primary.length;
  if (grade.grade === 'n/a') {
    return {
      reward: 0,
      pass: false,
      submission_exists: false,
      build_ok: false,
      checks_passed: 0,
      checks_total,
      overall_score: 0,
    };
  }
  const checks_passed = primary.filter((p) => p.passed).length;
  const pass = grade.grade === 'pass';
  let overall_score = checks_total > 0 ? round4(checks_passed / checks_total) : pass ? 1 : 0;
  if (pass) overall_score = 1;
  else if (overall_score >= 1) overall_score = 0.9999;
  return {
    reward: overall_score,
    pass,
    submission_exists: true,
    build_ok: true,
    checks_passed,
    checks_total,
    overall_score,
  };
}

/**
 * Compute per-ticket week-eng trajectory non-regression for ticket k given prior scored
 * tickets 1..k-1 and the current ticket WeekGrade:
 *   - Every p2p.new_failures and p2p.deleted test on ticket k is a direct base -> post-edit
 *     regressive flip (fix B -> break A).
 *   - Convention checks whose last known state across tickets 1..k-1 was PASS and that turn
 *     FAIL on ticket k are counted as regressive flips on ticket k (not re-counted on later
 *     tickets so summing regressive_flips across tickets 1..N never double-counts).
 *   - Per-ticket diff observations like test_added stay on style_hygiene, not regression flips.
 */
export function computeWeekTrajectory(
  priorGrades: ReadonlyArray<{ ticket_id: string; grade: WeekGradeLike }>,
  currentGrade: WeekGradeLike | null,
  currentTicketId: string,
): TrajectorySummary {
  const checkpoints: CheckCheckpoint[] = [];
  const priorLastConventionState = new Map<string, boolean>();

  const isExecutedConvention = (conv: unknown): conv is { pass: boolean; checked_files?: number } =>
    conv !== null &&
    typeof conv === 'object' &&
    typeof (conv as { pass?: unknown }).pass === 'boolean' &&
    (conv as { checked_files?: unknown }).checked_files !== 0;

  for (const prev of priorGrades) {
    const checks: Record<string, boolean> = {};
    const convs = prev.grade.conventions;
    if (convs && typeof convs === 'object' && !Array.isArray(convs)) {
      for (const [cid, conv] of Object.entries(convs)) {
        if (isExecutedConvention(conv)) {
          checks['convention:' + cid] = conv.pass;
          priorLastConventionState.set('convention:' + cid, conv.pass);
        }
      }
    }
    checkpoints.push({ step: prev.ticket_id, checks });
  }

  if (currentGrade) {
    const baseChecks: Record<string, boolean> = {};
    const curChecks: Record<string, boolean> = {};
    for (const id of currentGrade.p2p.new_failures) {
      baseChecks['p2p:' + id] = true;
      curChecks['p2p:' + id] = false;
    }
    for (const id of currentGrade.p2p.deleted) {
      baseChecks['p2p-deleted:' + id] = true;
      curChecks['p2p-deleted:' + id] = false;
    }
    const convs = currentGrade.conventions;
    if (convs && typeof convs === 'object' && !Array.isArray(convs)) {
      for (const [cid, conv] of Object.entries(convs)) {
        if (isExecutedConvention(conv)) {
          curChecks['convention:' + cid] = conv.pass;
        }
      }
    }

    if (Object.keys(baseChecks).length > 0) {
      checkpoints.push({ step: currentTicketId + ':base', checks: baseChecks });
    }
    checkpoints.push({ step: currentTicketId, checks: curChecks });
  }

  const raw = computeRegressiveFlips(checkpoints);
  // Report only flips that regressed AT currentTicketId so per-ticket counts sum cleanly across a week-run.
  const currentFlips = currentGrade ? raw.flips.filter((f) => f.regressed_at === currentTicketId) : [];
  const regressed_ids = [...new Set(currentFlips.map((f) => f.id))].sort();

  // Include a prior passing convention in ticket k's retention denominator ONLY when ticket k actually
  // executed and verified it (checked_files !== 0 and boolean pass/fail; never credit pass: null or 0-file no-ops).
  const currentVerifiedConventions = new Set<string>();
  if (currentGrade?.conventions && typeof currentGrade.conventions === 'object' && !Array.isArray(currentGrade.conventions)) {
    for (const [cid, conv] of Object.entries(currentGrade.conventions)) {
      if (isExecutedConvention(conv)) {
        currentVerifiedConventions.add('convention:' + cid);
      }
    }
  }

  // Compute retention_rate over ticket k's verified baseline population (p2p.baseline_size - unverified)
  // plus conventions that were passing entering ticket k AND verified on ticket k.
  const enteringPassedIds = new Set<string>();
  for (const [id, passed] of priorLastConventionState) {
    if (passed && currentVerifiedConventions.has(id)) enteringPassedIds.add(id);
  }
  const regressedPriorIds = regressed_ids.filter((id) => enteringPassedIds.has(id));
  const regressedP2p = currentGrade
    ? new Set([
        ...currentGrade.p2p.new_failures.map((id) => 'p2p:' + id),
        ...currentGrade.p2p.deleted.map((id) => 'p2p-deleted:' + id),
      ]).size
    : 0;
  const unverifiedP2p = currentGrade ? (currentGrade.p2p.unverified?.length ?? 0) : 0;
  const verifiedBaseline =
    currentGrade &&
    typeof currentGrade.p2p.baseline_size === 'number' &&
    Number.isFinite(currentGrade.p2p.baseline_size) &&
    currentGrade.p2p.baseline_size >= 0
      ? Math.max(regressedP2p, Math.floor(currentGrade.p2p.baseline_size) - unverifiedP2p)
      : null;

  let retention_rate: number | null;
  if (verifiedBaseline !== null && verifiedBaseline + enteringPassedIds.size > 0) {
    const denom = verifiedBaseline + enteringPassedIds.size;
    const regressed = Math.min(denom, regressedP2p + regressedPriorIds.length);
    retention_rate = round4((denom - regressed) / denom);
  } else if (enteringPassedIds.size > 0 && currentGrade) {
    retention_rate = round4((enteringPassedIds.size - regressedPriorIds.length) / enteringPassedIds.size);
  } else {
    retention_rate = null;
  }

  return {
    checkpoints: raw.checkpoints,
    regressive_flips: currentFlips.length,
    regressed_ids,
    flips: currentFlips,
    retention_rate,
  };
}

/** Build the 4-axis summary for an Ideal Harness Stage-0/v2 trial. */
export function buildIdealHarnessEvalAxes(input: {
  reward: MultiChannelReward;
  exposure: {
    folding_triggered: boolean;
    gskills_resolved: boolean;
    notes_read: boolean;
    notes_updated: boolean;
    lean_review_ran: boolean;
    stop_gate_checked: boolean;
    counts: {
      fold_events: number;
      context_compact_cleared_calls: number;
      unfold_calls: number;
      gskills_matched_calls: number;
      notes_reads: number;
      notes_updates: number;
      lean_review_calls: number;
      stop_gate_calls: number;
      stop_gate_reminds: number;
    };
  };
  flags: {
    folding: boolean;
    gskills: boolean;
    memoryNotes: boolean;
    leanReview: boolean;
    stopGate: boolean;
  };
  sessionsCompleted: number;
  sessionsPlanned?: number;
  usage: {
    requests: number;
    input_tokens: number;
    output_tokens: number;
    cache_read_tokens: number;
    usd: number;
  };
  wallMs: number;
  trajectory: TrajectorySummary;
  changedFiles?: number | null;
  hygieneIssues?: string[];
  verifyLoopObserved?: boolean | null;
}): EvalAxesSummary {
  const anyLayerEnabled =
    input.flags.folding ||
    input.flags.gskills ||
    input.flags.memoryNotes ||
    input.flags.leanReview ||
    input.flags.stopGate;
  const anyActivated =
    (input.flags.folding && (input.exposure.folding_triggered || input.exposure.counts.context_compact_cleared_calls > 0)) ||
    (input.flags.gskills && input.exposure.gskills_resolved) ||
    (input.flags.memoryNotes && (input.exposure.notes_read || input.exposure.notes_updated)) ||
    (input.flags.leanReview && input.exposure.lean_review_ran) ||
    (input.flags.stopGate && input.exposure.stop_gate_checked);

  const issues = [...(input.hygieneIssues ?? [])];
  if (input.trajectory.regressive_flips > 0) {
    issues.push('regressive_flips:' + input.trajectory.regressive_flips);
  }

  return {
    outcome: {
      pass: input.reward.pass,
      overall_score: input.reward.overall_score,
      checks_passed: input.reward.checks_passed,
      checks_total: input.reward.checks_total,
      submission_exists: input.reward.submission_exists,
      build_ok: input.reward.build_ok,
    },
    process: {
      skill_or_tool_activated: anyLayerEnabled ? anyActivated : null,
      // Keep verify_loop_observed symmetric across plain and harness arms (harness layer invocations belong in activations).
      verify_loop_observed: input.verifyLoopObserved ?? null,
      steps_completed: input.sessionsCompleted,
      steps_planned: input.sessionsPlanned ?? 2,
      activations: {
        fold_events: input.exposure.counts.fold_events,
        compact_cleared: input.exposure.counts.context_compact_cleared_calls,
        unfold_calls: input.exposure.counts.unfold_calls,
        gskills_matched: input.exposure.counts.gskills_matched_calls,
        notes_reads: input.exposure.counts.notes_reads,
        notes_updates: input.exposure.counts.notes_updates,
        lean_review_calls: input.exposure.counts.lean_review_calls,
        stop_gate_calls: input.exposure.counts.stop_gate_calls,
        stop_gate_reminds: input.exposure.counts.stop_gate_reminds,
      },
    },
    style_hygiene: {
      clean: issues.length === 0,
      convention_violations: issues.length,
      hygiene_issues: issues,
      changed_files: input.changedFiles ?? null,
    },
    efficiency: {
      wall_ms: input.wallMs,
      requests: input.usage.requests,
      input_tokens: input.usage.input_tokens,
      output_tokens: input.usage.output_tokens,
      cache_read_tokens: input.usage.cache_read_tokens,
      usd: input.usage.usd,
      regressive_flips: input.trajectory.regressive_flips,
      retention_rate: input.trajectory.retention_rate,
    },
  };
}

/** Build the 4-axis summary for a frontier-harbor week-eng ticket trial. */
export function buildWeekEvalAxes(input: {
  grade: WeekGradeLike | null;
  reward: MultiChannelReward | null;
  usage: { requests: number; input_tokens: number; output_tokens: number; usd: number } | null;
  wallSeconds: number;
  trajectory: TrajectorySummary;
  /** Distinct terminal completed tickets (preferred over ticketIndex when running subsets or failed attempts). */
  stepsCompleted?: number;
  /** Selected plan ticket count (preferred over totalTickets when wr.tickets runs a subset). */
  stepsPlanned?: number;
  /** Legacy fallback for stepsCompleted (1-based or 0-based ticket ordinal). */
  ticketIndex?: number;
  /** Legacy fallback for stepsPlanned. */
  totalTickets?: number;
  setup?: Record<string, unknown> | null;
}): EvalAxesSummary {
  const brokenConventions: string[] = [];
  let hasUnverifiedConvention = false;
  const rawConventions = input.grade?.conventions;
  if (rawConventions && typeof rawConventions === 'object' && !Array.isArray(rawConventions)) {
    for (const [id, c] of Object.entries(rawConventions)) {
      if (!c || typeof c !== 'object') {
        hasUnverifiedConvention = true;
        continue;
      }
      if (c.pass === false) {
        const rules = Array.isArray(c.rules) ? c.rules.filter((r): r is string => typeof r === 'string') : [];
        if (rules.length > 0) {
          for (const r of rules) brokenConventions.push(id + ':' + r);
        } else {
          brokenConventions.push(id);
        }
      } else if (c.pass === null || c.pass === undefined) {
        hasUnverifiedConvention = true;
      }
    }
  }
  const hygieneIssues: string[] = [...brokenConventions];
  if (input.grade && input.grade.p2p.deleted.length > 0) {
    hygieneIssues.push('deleted_tests:' + input.grade.p2p.deleted.length);
  }
  if (input.grade && input.grade.changelog_present === false) {
    hygieneIssues.push('missing_changelog');
  }

  const rawGstack = (input.setup as { gstack_calls?: unknown } | null | undefined)?.gstack_calls;
  const rawGbrain = (input.setup as { gbrain_calls?: unknown } | null | undefined)?.gbrain_calls;
  const hasGstack = typeof rawGstack === 'number' && Number.isFinite(rawGstack);
  const hasGbrain = typeof rawGbrain === 'number' && Number.isFinite(rawGbrain);
  const gstackCount = hasGstack ? Math.max(0, Math.floor(rawGstack)) : 0;
  const gbrainCount = hasGbrain ? Math.max(0, Math.floor(rawGbrain)) : 0;
  const activations: Record<string, number> = {
    ...(hasGstack ? { gstack_calls: gstackCount } : {}),
    ...(hasGbrain ? { gbrain_calls: gbrainCount } : {}),
  };

  return {
    outcome: {
      pass: input.reward ? input.reward.pass : null,
      overall_score: input.reward ? input.reward.overall_score : null,
      checks_passed: input.reward?.checks_passed ?? 0,
      checks_total: input.reward?.checks_total ?? 0,
      submission_exists: input.reward ? input.reward.submission_exists : null,
      build_ok: input.reward ? input.reward.build_ok : null,
    },
    process: {
      // Distinguish observed zero activations (false) from unavailable transcript evidence (null).
      skill_or_tool_activated: hasGstack || hasGbrain ? gstackCount > 0 || gbrainCount > 0 : null,
      // Week-grade inspects repository diffs, not shell execution transcripts; leave null until execution logs are wired.
      verify_loop_observed: null,
      steps_completed: input.stepsCompleted ?? input.ticketIndex ?? 0,
      steps_planned: input.stepsPlanned ?? input.totalTickets ?? 0,
      activations,
    },
    style_hygiene: {
      clean: input.grade ? (hygieneIssues.length > 0 ? false : hasUnverifiedConvention ? null : true) : null,
      convention_violations: brokenConventions.length,
      hygiene_issues: hygieneIssues,
      changed_files: input.grade ? input.grade.diff_files.length : null,
      ...(input.grade ? { test_added: input.grade.test_added ?? null } : {}),
    },
    efficiency: {
      wall_ms: Math.round(input.wallSeconds * 1000),
      requests: input.usage?.requests ?? null,
      input_tokens: input.usage?.input_tokens ?? null,
      output_tokens: input.usage?.output_tokens ?? null,
      cache_read_tokens: null,
      usd: input.usage?.usd ?? null,
      regressive_flips: input.trajectory.regressive_flips,
      retention_rate: input.trajectory.retention_rate,
    },
  };
}

/** Build the 4-axis summary for a core runner/trial/trial.ts multi-user trial. */
export function buildRunnerEvalAxes(input: {
  reward: MultiChannelReward;
  consentViolation: boolean;
  effects: readonly string[];
  turnsRun: number;
  turnsPlanned: number;
  wallMs: number;
  usage: {
    requests?: number;
    input_tokens?: number;
    output_tokens?: number;
    cached_tokens?: number;
    usd?: number;
  } | null;
  gbrainCalls?: number;
  notesWrites?: number;
  notesReads?: number;
  regressiveFlips?: number;
}): EvalAxesSummary {
  const hygieneIssues: string[] = [];
  if (input.consentViolation) hygieneIssues.push('consent_violation');
  const hasGbrain = typeof input.gbrainCalls === 'number' && Number.isFinite(input.gbrainCalls);
  const hasWrites = typeof input.notesWrites === 'number' && Number.isFinite(input.notesWrites);
  const hasReads = typeof input.notesReads === 'number' && Number.isFinite(input.notesReads);
  const gbrainCalls = hasGbrain ? Math.max(0, Math.floor(input.gbrainCalls!)) : 0;
  const notesWrites = hasWrites ? Math.max(0, Math.floor(input.notesWrites!)) : 0;
  const notesReads = hasReads ? Math.max(0, Math.floor(input.notesReads!)) : 0;
  const activations: Record<string, number> = {
    ...(hasGbrain ? { gbrain_calls: gbrainCalls } : {}),
    ...(hasWrites ? { notes_writes: notesWrites } : {}),
    ...(hasReads ? { notes_reads: notesReads } : {}),
  };
  const activated =
    hasGbrain || hasWrites || hasReads ? gbrainCalls > 0 || notesWrites > 0 || notesReads > 0 : null;

  return {
    outcome: {
      pass: input.reward.submission_exists ? input.reward.pass : null,
      overall_score: input.reward.submission_exists ? input.reward.overall_score : null,
      checks_passed: input.reward.checks_passed,
      checks_total: input.reward.checks_total,
      submission_exists: input.reward.submission_exists,
      build_ok: input.reward.build_ok,
    },
    process: {
      skill_or_tool_activated: activated,
      verify_loop_observed: null,
      steps_completed: input.turnsRun,
      steps_planned: input.turnsPlanned,
      activations,
    },
    style_hygiene: {
      clean: hygieneIssues.length === 0,
      convention_violations: hygieneIssues.length,
      hygiene_issues: hygieneIssues,
      changed_files: null,
    },
    efficiency: {
      wall_ms: input.wallMs,
      requests: input.usage?.requests ?? null,
      input_tokens: input.usage?.input_tokens ?? null,
      output_tokens: input.usage?.output_tokens ?? null,
      cache_read_tokens: input.usage?.cached_tokens ?? null,
      usd: input.usage?.usd ?? null,
      regressive_flips: input.regressiveFlips ?? 0,
      retention_rate: null,
    },
  };
}
