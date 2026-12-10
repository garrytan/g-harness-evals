/**
 * Scorecard computation and Markdown/JSON rendering for quick-eval.
 *
 * Follows repository reporting rules:
 *   - Reports pass rates with Wilson 95% intervals and n (never composites or ranks).
 *   - Labels local contract-smoke runs explicitly as non-comparable to full container-backed
 *     benchmark baselines, displaying pinned baselines strictly as reference anchors.
 *   - Reconciles proxy usage logs against the SQLite budget ledger.
 *   - States clearly that 10 public tasks are a fast diagnostic smoke check, not a sealed confirmation.
 */

import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { TaskGradeResult, TaskTermination } from './adapter.ts';
import {
  CATEGORY_LABELS,
  type QuickEvalCategory,
  type QuickEvalSuite,
  type SanityTask,
} from './pack.ts';
import type { LedgerReconciliation, TaskMeterSummary } from './proxy-harness.ts';

export const SCORECARD_SCHEMA = 'quick-eval-scorecard/1' as const;

export interface TaskOutcomeRecord {
  taskId: string;
  slug: string;
  category: QuickEvalCategory;
  title: string;
  passed: boolean;
  termination: TaskTermination;
  reason: string;
  wallMs: number;
  meter: TaskMeterSummary;
  baseline: {
    scope: 'task' | 'cohort';
    referenceLabel: string;
    passRate: number;
    passes: number;
    n: number;
    avgUsd: number;
    costPerSolveUsd: number | null;
    contrastLabel: string;
  };
}

export interface CategoryScorecard {
  category: QuickEvalCategory;
  label: string;
  passed: number;
  evaluated: number;
  attempted: number;
  totalInSuite: number;
  passRate: number | null;
  passRateCi95: [number, number] | null;
  spendUsd: number;
  costPerSolveUsd: number | null;
  cacheHitRate: number;
  baselinePassRate: number;
  baselineAvgUsd: number;
  baselineCostPerSolveUsd: number | null;
}

export interface QuickEvalScorecard {
  schema: typeof SCORECARD_SCHEMA;
  runId: string;
  generatedAt: string;
  mode: 'mock' | 'live';
  fixtureScope: 'local-contract-smoke';
  baselineComparability: 'reference_only_non_comparable';
  suite: QuickEvalSuite;
  adapter: string;
  model: string;
  capUsd: number;
  capStopped: boolean;
  capStopTaskId: string | null;
  interrupted: boolean;
  summary: {
    passed: number;
    evaluated: number;
    attempted: number;
    totalInSuite: number;
    passRate: number | null;
    passRateCi95: [number, number] | null;
    spendUsd: number;
    costPerSolveUsd: number | null;
    cacheHitRate: number;
    totalRequests: number;
    baselinePassRate: number;
    baselineExpectedUsd: number;
    baselineCostPerSolveUsd: number | null;
  };
  categories: CategoryScorecard[];
  tasks: TaskOutcomeRecord[];
  reconciliation: LedgerReconciliation;
  caveat: string;
}

/** Wilson score 95% confidence interval for a binomial proportion (z = 1.959964). */
export function wilsonCi95(passes: number, total: number): [number, number] {
  if (total <= 0) return [0, 0];
  const z = 1.959963984540054;
  const p = passes / total;
  const z2 = z * z;
  const denom = 1 + z2 / total;
  const center = (p + z2 / (2 * total)) / denom;
  const margin = (z * Math.sqrt((p * (1 - p) + z2 / (4 * total)) / total)) / denom;
  return [
    Math.max(0, roundNum(center - margin, 4)),
    Math.min(1, roundNum(center + margin, 4)),
  ];
}

const SECRET_FLAG_RE =
  /^--?(?:[A-Za-z0-9_-]*[-_])?(?:token|key|secret|password|passwd|auth|bearer)(?:[-_][A-Za-z0-9_-]*)?$/i;
const ATTACHED_HEADER_RE = /^-H[^=\s]+:/;

function isHeaderFlag(flag: string): boolean {
  return flag === '-H' || /^--(?:[A-Za-z0-9_-]*[-_])?headers?$/i.test(flag);
}

function findClosingQuote(input: string, quoteStart: number): number {
  const q = input[quoteStart]!;
  let i = quoteStart + 1;
  while (i < input.length) {
    if (q === '"' && input[i] === '\\' && i + 1 < input.length) {
      i += 2;
      continue;
    }
    if (input[i] === q) return i;
    i++;
  }
  return -1;
}

function isSecretAssignmentOrFlagPrefix(prefix: string): boolean {
  if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(prefix)) return true;
  const decoded = decodeShellWord(prefix);
  if (decoded === '-H' || ATTACHED_HEADER_RE.test(decoded)) return true;
  const eqIdx = decoded.indexOf('=');
  if (eqIdx > 0) {
    const flag = decoded.slice(0, eqIdx);
    if (isHeaderFlag(flag) || SECRET_FLAG_RE.test(flag)) return true;
  }
  return false;
}

function readShellWord(input: string, start: number, consumeUnclosedQuote = false): number {
  let i = start;
  const startedWithQuote = input[start] === '"' || input[start] === "'";
  while (i < input.length) {
    const ch = input[i]!;
    if (ch === '\\' && i + 1 < input.length) {
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const isSecretPrefix = isSecretAssignmentOrFlagPrefix(input.slice(start, i));
      // Only quotes inside a quote-started word or after a secret prefix may span separators;
      // mid-word apostrophes like "don't" stay literal so they never pair with a later quoted secret.
      if (!consumeUnclosedQuote && !startedWithQuote && i > start && !isSecretPrefix) {
        i++;
        continue;
      }
      const closeIdx = findClosingQuote(input, i);
      if (closeIdx >= 0) {
        i = closeIdx + 1;
        continue;
      }
      if (consumeUnclosedQuote || isSecretPrefix) {
        return input.length;
      }
      i++;
      continue;
    }
    if (/[\s;|&()]/.test(ch)) break;
    i++;
  }
  return i;
}

function isSingleQuotedSpan(word: string): boolean {
  if (word.length < 2) return false;
  const q = word[0];
  if (q !== '"' && q !== "'") return false;
  let i = 1;
  while (i < word.length) {
    if (q === '"' && word[i] === '\\' && i + 1 < word.length) {
      i += 2;
      continue;
    }
    if (word[i] === q) return i === word.length - 1;
    i++;
  }
  return false;
}

function decodeShellWord(word: string): string {
  let out = '';
  let i = 0;
  while (i < word.length) {
    const ch = word[i]!;
    if (ch === "'" || ch === '"') {
      const closeIdx = findClosingQuote(word, i);
      if (closeIdx >= 0) {
        if (ch === "'") {
          out += word.slice(i + 1, closeIdx);
        } else {
          for (let j = i + 1; j < closeIdx; j++) {
            if (word[j] === '\\' && j + 1 < closeIdx && '"\\$`'.includes(word[j + 1]!)) {
              out += word[j + 1]!;
              j++;
            } else {
              out += word[j]!;
            }
          }
        }
        i = closeIdx + 1;
        continue;
      }
    }
    if (ch === '\\' && i + 1 < word.length) {
      out += word[i + 1]!;
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/**
 * Quote-aware single-pass redactor for inline shell VAR=value assignments and secret-bearing CLI
 * flags (including -H/--header) before persisting adapter commands.
 */
export function sanitizeAdapterLabel(adapter: string): string {
  let out = '';
  let i = 0;
  while (i < adapter.length) {
    const ch = adapter[i]!;
    if (/[\s;|&()]/.test(ch)) {
      out += ch;
      i++;
      continue;
    }

    const end = readShellWord(adapter, i);
    const word = adapter.slice(i, end);

    const envMatch = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(word);
    if (envMatch) {
      out += `${envMatch[1]}=[REDACTED]`;
      i = end;
      continue;
    }

    const decodedWord = decodeShellWord(word);

    if (
      (word.length > 2 && word.startsWith('-H') && (word[2] === '"' || word[2] === "'")) ||
      ATTACHED_HEADER_RE.test(decodedWord)
    ) {
      out += '-H [REDACTED]';
      i = end;
      continue;
    }

    const eqIdx = decodedWord.indexOf('=');
    if (eqIdx > 0) {
      const flag = decodedWord.slice(0, eqIdx);
      if (isHeaderFlag(flag) || SECRET_FLAG_RE.test(flag)) {
        out += `${flag}=[REDACTED]`;
        i = end;
        continue;
      }
    }

    if (isHeaderFlag(decodedWord) || SECRET_FLAG_RE.test(decodedWord)) {
      const wsMatch = /^\s+/.exec(adapter.slice(end));
      if (wsMatch) {
        const valStart = end + wsMatch[0].length;
        if (valStart < adapter.length && !/[\s;|&()]/.test(adapter[valStart]!)) {
          const valEnd = readShellWord(adapter, valStart, true);
          const valWord = adapter.slice(valStart, valEnd);
          const isQuotedVal = valWord.startsWith('"') || valWord.startsWith("'");
          if (isQuotedVal || !decodeShellWord(valWord).startsWith('--')) {
            out += `${word}${wsMatch[0]}[REDACTED]`;
            i = valEnd;
            continue;
          }
        }
      }
      out += word;
      i = end;
      continue;
    }

    if (isSingleQuotedSpan(word)) {
      const q = word[0]!;
      if (q === '"') {
        const cleaned = sanitizeAdapterLabel(decodedWord);
        out += cleaned !== decodedWord ? JSON.stringify(cleaned) : word;
      } else {
        out += `${q}${sanitizeAdapterLabel(word.slice(1, -1))}${q}`;
      }
      i = end;
      continue;
    }

    if ((word[0] === '"' || word[0] === "'") && word.length >= 2) {
      if (decodedWord.length < word.length && sanitizeAdapterLabel(decodedWord) !== decodedWord) {
        out += '[REDACTED]';
        i = end;
        continue;
      }
    }

    out += word;
    i = end;
  }
  return out;
}

function roundNum(value: number, digits = 4): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function weightedCacheHitRate(records: readonly TaskOutcomeRecord[]): number {
  let cacheRead = 0;
  let promptDenom = 0;
  for (const rec of records) {
    const m = rec.meter;
    // m.inputTokens is already the normalized total input token count (including cached tokens)
    // produced by budget-ledger.ts usageCost().
    cacheRead += m.cacheReadTokens;
    promptDenom += Math.max(m.inputTokens, m.cacheReadTokens);
  }
  return promptDenom > 0 ? roundNum(Math.min(1, cacheRead / promptDenom), 4) : 0;
}

export function buildTaskOutcome(
  task: SanityTask,
  grade: TaskGradeResult,
  meter: TaskMeterSummary,
  wallMs: number,
): TaskOutcomeRecord {
  return {
    taskId: task.id,
    slug: task.slug,
    category: task.category,
    title: task.title,
    passed: grade.passed,
    termination: grade.termination,
    reason: grade.reason,
    wallMs,
    meter,
    baseline: {
      scope: task.baseline.scope,
      referenceLabel: task.baseline.referenceLabel,
      passRate: roundNum(task.baseline.passRate, 4),
      passes: task.baseline.passes,
      n: task.baseline.n,
      avgUsd: roundNum(task.baseline.avgUsd, 4),
      costPerSolveUsd: task.baseline.costPerSolveUsd === null ? null : roundNum(task.baseline.costPerSolveUsd, 4),
      contrastLabel: task.baseline.contrastLabel,
    },
  };
}

export function buildScorecard(options: {
  runId: string;
  mode: 'mock' | 'live';
  suite: QuickEvalSuite;
  adapter: string;
  model: string;
  capUsd: number;
  suiteTasks: readonly SanityTask[];
  outcomes: readonly TaskOutcomeRecord[];
  reconciliation: LedgerReconciliation;
  capStopped: boolean;
  capStopTaskId: string | null;
  interrupted?: boolean;
}): QuickEvalScorecard {
  const { suiteTasks, outcomes } = options;
  const evaluatedOutcomes = outcomes.filter(
    (o) => o.termination !== 'cap_exceeded' && o.termination !== 'interrupted' && o.termination !== 'infra_error',
  );
  const passed = evaluatedOutcomes.filter((o) => o.passed).length;
  const evaluated = evaluatedOutcomes.length;
  const attempted = outcomes.length;
  const totalInSuite = suiteTasks.length;
  const passRate = evaluated > 0 ? roundNum(passed / evaluated, 4) : null;
  const passRateCi95 = evaluated > 0 ? wilsonCi95(passed, evaluated) : null;

  const spendUsd = roundNum(options.reconciliation.settledUsd, 6);
  const costPerSolveUsd = passed > 0 ? roundNum(spendUsd / passed, 4) : null;
  const cacheHitRate = weightedCacheHitRate(outcomes);
  const totalRequests = outcomes.reduce((sum, o) => sum + o.meter.requests, 0);

  const baselinePassRate = totalInSuite > 0
    ? roundNum(suiteTasks.reduce((sum, t) => sum + t.baseline.passRate, 0) / totalInSuite, 4)
    : 0;
  // avgUsd is cost per paid attempt; derive expected solves per paid attempt from avgUsd / costPerSolveUsd
  // so numerator and denominator share the same paid-attempt basis even when unscored attempts exist.
  const paidSolveProb = (t: SanityTask): number =>
    t.baseline.costPerSolveUsd && t.baseline.costPerSolveUsd > 0
      ? t.baseline.avgUsd / t.baseline.costPerSolveUsd
      : t.baseline.passRate;

  const baselineExpectedUsd = roundNum(suiteTasks.reduce((sum, t) => sum + t.baseline.avgUsd, 0), 4);
  const baselineExpectedSolves = suiteTasks.reduce((sum, t) => sum + paidSolveProb(t), 0);
  const baselineCostPerSolveUsd = baselineExpectedSolves > 0
    ? roundNum(baselineExpectedUsd / baselineExpectedSolves, 4)
    : null;

  const categoriesPresent: QuickEvalCategory[] = ['coding', 'memory', 'context', 'review'].filter(
    (cat) => suiteTasks.some((t) => t.category === cat),
  ) as QuickEvalCategory[];

  const categories: CategoryScorecard[] = categoriesPresent.map((cat) => {
    const catTasks = suiteTasks.filter((t) => t.category === cat);
    const catOutcomes = outcomes.filter((o) => o.category === cat);
    const catEvaluatedOutcomes = catOutcomes.filter(
      (o) => o.termination !== 'cap_exceeded' && o.termination !== 'interrupted' && o.termination !== 'infra_error',
    );
    const catPassed = catEvaluatedOutcomes.filter((o) => o.passed).length;
    const catEvaluated = catEvaluatedOutcomes.length;
    const catTotal = catTasks.length;
    const catRate = catEvaluated > 0 ? roundNum(catPassed / catEvaluated, 4) : null;
    const catCi = catEvaluated > 0 ? wilsonCi95(catPassed, catEvaluated) : null;
    const catSpend = roundNum(catOutcomes.reduce((sum, o) => sum + o.meter.usd, 0), 6);
    const catBaseRate = catTotal > 0
      ? roundNum(catTasks.reduce((sum, t) => sum + t.baseline.passRate, 0) / catTotal, 4)
      : 0;
    const catBaseUsd = roundNum(catTasks.reduce((sum, t) => sum + t.baseline.avgUsd, 0), 4);
    const catBaseSolves = catTasks.reduce((sum, t) => sum + paidSolveProb(t), 0);

    return {
      category: cat,
      label: CATEGORY_LABELS[cat],
      passed: catPassed,
      evaluated: catEvaluated,
      attempted: catOutcomes.length,
      totalInSuite: catTotal,
      passRate: catRate,
      passRateCi95: catCi,
      spendUsd: catSpend,
      costPerSolveUsd: catPassed > 0 ? roundNum(catSpend / catPassed, 4) : null,
      cacheHitRate: weightedCacheHitRate(catOutcomes),
      baselinePassRate: catBaseRate,
      baselineAvgUsd: catTotal > 0 ? roundNum(catBaseUsd / catTotal, 4) : 0,
      baselineCostPerSolveUsd: catBaseSolves > 0 ? roundNum(catBaseUsd / catBaseSolves, 4) : null,
    };
  });

  return {
    schema: SCORECARD_SCHEMA,
    runId: options.runId,
    generatedAt: new Date().toISOString(),
    mode: options.mode,
    fixtureScope: 'local-contract-smoke',
    baselineComparability: 'reference_only_non_comparable',
    suite: options.suite,
    adapter: sanitizeAdapterLabel(options.adapter),
    model: options.model,
    capUsd: options.capUsd,
    capStopped: options.capStopped,
    capStopTaskId: options.capStopTaskId,
    interrupted: Boolean(options.interrupted),
    summary: {
      passed,
      evaluated,
      attempted,
      totalInSuite,
      passRate,
      passRateCi95,
      spendUsd,
      costPerSolveUsd,
      cacheHitRate,
      totalRequests,
      baselinePassRate,
      baselineExpectedUsd,
      baselineCostPerSolveUsd,
    },
    categories,
    tasks: [...outcomes],
    reconciliation: options.reconciliation,
    caveat:
      'Local contract-smoke check only (not comparable to full container benchmarks): quick-eval stages lightweight local fixtures for 10 public tasks rather than the full container-backed repositories, and 10 public tasks carry wide confidence intervals. Pinned benchmark numbers are reference anchors only; use preregistered container runs and sealed held-out task sets for publishable comparisons.',
  };
}

function fmtPct(rate: number | null): string {
  if (rate === null) return 'n/a';
  return `${(rate * 100).toFixed(1)}%`;
}

function fmtCi(ci: [number, number] | null): string {
  if (ci === null) return 'n/a';
  return `[${(ci[0] * 100).toFixed(1)}%, ${(ci[1] * 100).toFixed(1)}%]`;
}

function fmtPassSummary(passed: number, evaluated: number, totalInSuite: number, rate: number | null, ci: [number, number] | null): string {
  if (evaluated === 0) {
    return `n/a (0/${totalInSuite} evaluated)`;
  }
  const cov = evaluated < totalInSuite ? `, ${evaluated}/${totalInSuite} evaluated` : '';
  return `${passed}/${evaluated} (${fmtPct(rate)} ${fmtCi(ci)}${cov})`;
}

function fmtUsd(usd: number | null, digits = 4): string {
  if (usd === null) return 'n/a';
  return `$${usd.toFixed(digits)}`;
}

export function renderScorecardMarkdown(card: QuickEvalScorecard): string {
  const s = card.summary;
  const r = card.reconciliation;
  const summaryLine = s.evaluated > 0
    ? `Passed **${s.passed}/${s.evaluated}** evaluated (${fmtPct(s.passRate)}, 95% CI ${fmtCi(s.passRateCi95)}; coverage ${s.evaluated}/${s.totalInSuite} planned)`
    : `No tasks evaluated (coverage 0/${s.totalInSuite} planned)`;
  const lines: string[] = [
    `# Quick-Eval Contract-Smoke Scorecard (${card.runId})`,
    '',
    `**Local smoke result (stub fixtures, not comparable to full container benchmarks):** ${summaryLine} in **${card.mode}** mode using adapter \`${card.adapter}\` and model \`${card.model}\`.`,
    '',
    `**Metering:** Run spend ${fmtUsd(s.spendUsd, 4)} under hard cap ${fmtUsd(card.capUsd, 2)} | Local cost per solve ${fmtUsd(s.costPerSolveUsd, 4)} | Cache-hit rate ${fmtPct(s.cacheHitRate)} | Ledger verified: **${r.ledgerVerified ? 'YES' : 'NO'}**.`,
  ];

  if (card.interrupted) {
    lines.push(
      '',
      `> **Run interrupted by signal:** Active adapter process group was terminated and partial spend reconciled (${fmtUsd(r.settledUsd, 4)} settled).`,
    );
  }

  if (card.capStopped) {
    lines.push(
      '',
      `> **Spend cap halted run cleanly:** HTTP 402 cap refusal triggered on \`${card.capStopTaskId ?? 'unknown'}\`. Evaluated ${s.evaluated}/${s.totalInSuite} planned tasks (${s.attempted} attempted); settled spend stayed at ${fmtUsd(r.settledUsd, 4)} (cap ${fmtUsd(r.capUsd, 2)}).`,
    );
  }

  lines.push(
    '',
    '## Dimension Summary (Local Contract-Smoke vs Full-Benchmark Reference)',
    '',
    '> Reference anchors only: local quick-eval uses lightweight stub fixtures to verify adapter wiring, metering, cache reuse, context-cap discipline, and structured output grading. Do not subtract local stub pass rates from full container benchmark baselines. Pass rates and Wilson 95% intervals divide by evaluated tasks only; unattempted or cap-halted tasks are reported in coverage.',
    '',
    '| Dimension | Local Smoke Pass (95% CI) | Local Spend | Local Cost / Solve | Cache-Hit Rate | Full-Benchmark Ref. Pass | Full-Benchmark Ref. Cost / Solve |',
    '|---|---:|---:|---:|---:|---:|---:|',
  );

  for (const cat of card.categories) {
    lines.push(
      `| ${cat.label} | ${fmtPassSummary(cat.passed, cat.evaluated, cat.totalInSuite, cat.passRate, cat.passRateCi95)} | ${fmtUsd(cat.spendUsd, 4)} | ${fmtUsd(cat.costPerSolveUsd, 4)} | ${fmtPct(cat.cacheHitRate)} | ${fmtPct(cat.baselinePassRate)} | ${fmtUsd(cat.baselineCostPerSolveUsd, 2)} |`,
    );
  }

  lines.push(
    '',
    '## Per-Task Breakdown',
    '',
    '| Task ID | Dimension | Local Smoke | Termination | Spend | Cache-Hit | Full-Benchmark Ref. Pass | Ref. $/Trial | Grading Note |',
    '|---|---|---|---|---:|---:|---:|---:|---|',
  );

  for (const t of card.tasks) {
    const resultLabel = t.passed ? 'PASS' : 'FAIL';
    const baseLabel = `${fmtPct(t.baseline.passRate)} (${t.baseline.passes}/${t.baseline.n}${t.baseline.scope === 'cohort' ? ' cohort' : ''})`;
    const safeReason = t.reason.replace(/\|/g, '/').slice(0, 120);
    lines.push(
      `| \`${t.taskId}\` | ${t.category} | ${resultLabel} | ${t.termination} | ${fmtUsd(t.meter.usd, 4)} | ${fmtPct(t.meter.cacheHitRate)} | ${baseLabel} | $${t.baseline.avgUsd.toFixed(2)} | ${safeReason} |`,
    );
  }

  lines.push(
    '',
    '## Budget Ledger Reconciliation',
    '',
    '| Check | Value |',
    '|---|---|',
    `| Hard cap | ${fmtUsd(r.capUsd, 2)} |`,
    `| Settled ledger spend | ${fmtUsd(r.settledUsd, 6)} |`,
    `| Committed ledger spend | ${fmtUsd(r.committedUsd, 6)} |`,
    `| Proxy usage-log sum | ${fmtUsd(r.usageLogSumUsd, 6)} |`,
    `| Reconciliation delta | ${fmtUsd(r.reconcileDeltaUsd, 6)} |`,
    `| Within cap | ${r.withinCap ? 'yes' : 'NO'} |`,
    `| SQLite ledger integrity | ${r.ledgerVerified ? 'verified' : `FAILED (${r.ledgerProblems.join('; ')})`} |`,
    `| Proxy HTTP requests | ${r.totalRequests} (${r.capRefusals} spend-cap HTTP 402 refusals, ${r.undrainedRequests} undrained) |`,
    '',
    '## Honest Caveat',
    '',
    card.caveat,
    '',
  );

  return lines.join('\n');
}

export function renderTerminalSummary(card: QuickEvalScorecard, mdPath: string, jsonPath: string): string {
  const s = card.summary;
  const r = card.reconciliation;
  const lines: string[] = [
    `quick-eval ${card.interrupted ? 'INTERRUPTED' : card.capStopped ? 'CAP-STOPPED' : 'COMPLETE'} (${card.mode} mode, local contract-smoke, run ${card.runId})`,
    `  Local smoke:   ${fmtPassSummary(s.passed, s.evaluated, s.totalInSuite, s.passRate, s.passRateCi95)} | Full-benchmark ref. mean: ${fmtPct(s.baselinePassRate)} (reference only)`,
    `  Run spend:     ${fmtUsd(s.spendUsd, 4)} / ${fmtUsd(card.capUsd, 2)} cap | Local cost/solve: ${fmtUsd(s.costPerSolveUsd, 4)} (full-benchmark ref. ${fmtUsd(s.baselineCostPerSolveUsd, 2)})`,
    `  Cache-hit:     ${fmtPct(s.cacheHitRate)} across ${s.totalRequests} proxy request(s)`,
    `  Ledger check:  verified=${r.ledgerVerified} within_cap=${r.withinCap} undrained=${r.undrainedRequests} delta=${fmtUsd(r.reconcileDeltaUsd, 6)}`,
  ];
  if (card.capStopped) {
    lines.push(`  Cap halt:      stopped cleanly on ${card.capStopTaskId} after spend-cap HTTP 402 from metering proxy`);
  }
  lines.push(
    `  Scorecard MD:  ${mdPath}`,
    `  Scorecard JSON:${jsonPath}`,
    `  Note:          ${card.caveat}`,
  );
  return lines.join('\n');
}

function atomicWrite(filePath: string, content: string): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp`;
  writeFileSync(tmp, content);
  renameSync(tmp, filePath);
}

export function writeScorecardArtifacts(
  outDir: string,
  card: QuickEvalScorecard,
): { mdPath: string; jsonPath: string } {
  const mdPath = join(outDir, 'scorecard.md');
  const jsonPath = join(outDir, 'scorecard.json');
  atomicWrite(jsonPath, JSON.stringify(card, null, 2) + '\n');
  atomicWrite(mdPath, renderScorecardMarkdown(card));
  return { mdPath, jsonPath };
}
