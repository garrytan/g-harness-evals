#!/usr/bin/env bun
// Deterministically compiles committed scoreboard entries, benchmark receipts, published study reports,
// copy-paste recipes, and disclosures into the zero-backend static web scoreboard under docs/site/.
// Table rows and Pareto coordinates come directly from committed JSON receipts and paired-cost files.
//
// Usage:
//   bun scripts/scoreboard/build-site.ts                    (write docs/site/)
//   bun scripts/scoreboard/build-site.ts --check            (exit 1 when any file in docs/site/ differs)
//   bun scripts/scoreboard/build-site.ts --out <dir>        (write to a custom directory)
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { taskBootstrapMean } from '../../runner/stats/frontier.ts';
import {
  benchmarkFolders,
  buildAll,
  effortFor,
  getPath,
  pairedCostPath,
  rankRows,
  type RankedRow,
  type Row,
  type Table,
  type TaskCosts,
} from './build.ts';
import { validateReports, type ReportRow } from './schema.ts';

export const SITE_DATA_SCHEMA = 'harness-evals/site-data@1';
export const REPO_BLOB_BASE = 'https://github.com/garrytan/g-harness-evals/blob/main/';

export type SiteCategory =
  | 'coding'
  | 'multi-user'
  | 'memory'
  | 'code-review'
  | 'context-management'
  | 'method';

export interface CategoryMeta {
  id: Exclude<SiteCategory, 'method'>;
  label: string;
  short_label: string;
  description: string;
}

export const CATEGORIES: CategoryMeta[] = [
  {
    id: 'coding',
    label: 'Coding',
    short_label: 'Coding',
    description: 'Command-line engineering tasks and real GitHub issues with automated test verifiers.',
  },
  {
    id: 'multi-user',
    label: 'Multi-user Team Chat',
    short_label: 'Multi-user',
    description: 'Workspace assistants serving multiple teammates across channels, DMs, and access boundaries.',
  },
  {
    id: 'memory',
    label: 'Memory',
    short_label: 'Memory',
    description: 'Returning to a codebase after days away without repeating failed approaches or breaking promises.',
  },
  {
    id: 'code-review',
    label: 'Code Review',
    short_label: 'Code Review',
    description: 'Catching test-proven bugs in real merged open-source pull requests.',
  },
  {
    id: 'context-management',
    label: 'Context Management',
    short_label: 'Context Mgmt',
    description: 'Holding coding accuracy while reducing spend under tight context budgets.',
  },
];

export interface SiteBenchmarkRow {
  id: string;
  harness: string;
  version: string;
  model: string;
  setup: string;
  effort: string;
  pass_rate: number;
  pass_ci95: [number, number] | null;
  passes: number;
  scored: number;
  usd_per_solved: number | null;
  usd_per_solved_ci95: [number, number] | null;
  cost_corrected: boolean;
  original_usd_per_solved: number | null;
  usd_per_trial: number;
  wall_median_s: number | null;
  rank: number | null;
  cheapest: boolean;
  vs_cheapest: { ratio: number | null; ci95: [number, number] | null; note?: string | null } | null;
  pass_guarded: boolean;
  call: string;
  secondary_metric?: { label: string; value: number; ci95: [number, number] | null };
  caveats: string[];
}

export interface SiteBenchmark {
  id: string;
  title: string;
  short_title: string;
  category: Exclude<SiteCategory, 'method'>;
  split: string;
  public: boolean;
  effort_label: string;
  lead: string;
  report: string;
  x_label: string;
  y_label: string;
  has_ranks: boolean;
  caveats: string[];
  cant_run: { harness: string; model: string; reason: string }[];
  rows: SiteBenchmarkRow[];
}

export interface SiteStudy {
  folder: string;
  date: string;
  title: string;
  question: string;
  category: SiteCategory;
  grade: 'frontier' | 'method' | 'appendix' | 'unindexed';
  status: string;
  verdict: 'KEEP' | 'FIX-METHOD' | 'CUT-CANDIDATE' | 'INCONCLUSIVE' | null;
  verdict_quote: string | null;
  summary: string;
  superseded_by: string | null;
  report: string;
  reproduce: string | null;
  indexed: boolean;
}

export interface SiteRecipe {
  slug: string;
  title: string;
  category: Exclude<SiteCategory, 'method'>;
  impact: string;
  when_to_use: string;
  caveat: string;
  snippet_label: string;
  snippet: string;
  alt_snippet_label?: string;
  alt_snippet?: string;
  recipe_path: string;
  report_path: string;
}

export interface SiteData {
  schema: typeof SITE_DATA_SCHEMA;
  repo_blob_base: string;
  categories: CategoryMeta[];
  benchmarks: SiteBenchmark[];
  studies: SiteStudy[];
  recipes: SiteRecipe[];
  disclosures: string[];
  stats: {
    benchmark_count: number;
    setup_count: number;
    distinct_setup_count: number;
    published_studies_count: number;
    frontier_studies_count: number;
    recipe_count: number;
  };
}

const r4 = (n: number): number => Math.round(n * 10000) / 10000;
const r2 = (n: number): number => Math.round(n * 100) / 100;
const cleanProse = (s: string): string =>
  s
    .replace(/\s*\u2014\s*/g, ': ')
    .replace(/\s+/g, ' ')
    .trim();

const prettifyModel = (raw: string): string => {
  const map: Record<string, string> = {
    'anthropic:claude-opus-5-5': 'Claude Opus 5.5',
    'openai:gpt-6.2-sol': 'GPT-6.2 Sol',
    'particle:particle-1': 'particle-1',
    'google:gemini-4-neon': 'Gemini 4 Neon',
  };
  return map[raw] ?? raw;
};

const prettifyHarness = (raw: string): string => {
  const map: Record<string, string> = {
    'claude-code': 'Claude Code',
    codex: 'Codex',
    openclaw: 'OpenClaw',
    hermes: 'Hermes Agent',
    qm: 'QM',
    pi: 'Pi',
    'gemini-cli': 'Gemini CLI',
  };
  return map[raw] ?? raw;
};

const BENCHMARK_TITLES: Record<string, { title: string; short_title: string }> = {
  'gemini-neon-scoreboard-2026-12': {
    title: 'Coding harness comparison: 52 Terminal-Bench 2.1 tasks (Gemini 4 Neon)',
    short_title: 'TB 2.1 Gemini 4 Neon',
  },
  'frontier-shootout-2026-11-tb': {
    title: 'Coding shootout: 52 Terminal-Bench 2.1 tasks across 11 models',
    short_title: 'TB 2.1 Shootout (11 models)',
  },
  'frontier-harness-2026-11': {
    title: 'Coding harness comparison: 52 Terminal-Bench 2.1 tasks (Opus 5.5 & GPT-6.1 Sol)',
    short_title: 'TB 2.1 Core Harnesses',
  },
  'frontier-shootout-2026-11-qm': {
    title: 'Coding with QM added: 52 Terminal-Bench 2.1 tasks (Opus 5.5)',
    short_title: 'TB 2.1 + QM (Opus 5.5)',
  },
  'frontier-shootout-2026-11-fresh': {
    title: 'Fresh GitHub issues: 107 July 2026 issues in Pi (5 frontier models)',
    short_title: '107 Fresh Issues (Pi)',
  },
  'matrix-mu-2026-11': {
    title: 'Multi-user team chat: 20 public v0.3 tasks (Opus 5.5 & GPT-6.1 Sol)',
    short_title: 'Multi-user v0.3 Matrix',
  },
  'waterfall-frontier-2026-11': {
    title: 'Multi-user cost breakdown: 20 public v0.3 tasks (Opus 5.5 & GPT-6.1 Sol)',
    short_title: 'Multi-user v0.3 Cost Breakdown',
  },
};

function stripInlineMd(s: string): string {
  return cleanProse(
    s
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/`([^`]+)`/g, '$1'),
  );
}

function readPairedCosts(root: string, t: Table): { cells: TaskCosts; bootOpts: { seed: number; draws: number } } | null {
  const e = t.entry;
  if (!e.paired_cost) return null;
  const pcPath = join(root, pairedCostPath(e.run_id));
  if (!existsSync(pcPath)) {
    throw new Error(`${e.run_id}: missing paired-cost file ${pcPath}`);
  }
  const raw = JSON.parse(readFileSync(pcPath, 'utf8')) as { cells?: TaskCosts };
  if (!raw.cells) {
    throw new Error(`${e.run_id}: paired-cost file ${pcPath} has no cells`);
  }
  const reportDir = dirname(e.report);
  const readNum = (src: { file: string; path: string }, label: string): number => {
    const abs = join(root, reportDir, src.file);
    if (!existsSync(abs)) {
      throw new Error(`${e.run_id}: missing ${label} file ${abs}`);
    }
    const val = getPath(JSON.parse(readFileSync(abs, 'utf8')), src.path);
    if (typeof val !== 'number' || !Number.isFinite(val)) {
      throw new Error(`${e.run_id}: ${label} at ${src.file}#${src.path} is not a finite number`);
    }
    return val;
  };
  return {
    cells: raw.cells,
    bootOpts: {
      seed: readNum(e.paired_cost.seed, 'paired_cost.seed'),
      draws: readNum(e.paired_cost.draws, 'paired_cost.draws'),
    },
  };
}

function convertScoreboardTable(root: string, t: Table): SiteBenchmark {
  const e = t.entry;
  const category: Exclude<SiteCategory, 'method'> = e.use_case === 'codegen' ? 'coding' : 'multi-user';
  const titles = BENCHMARK_TITLES[e.run_id] ?? { title: e.task_set.label, short_title: e.run_id };

  const rankedById = new Map<string, RankedRow>();
  if (e.role === 'main') {
    const models = [...new Set(t.rows.map((r) => r.model))];
    for (const model of models) {
      const mRows = t.rows.filter((r) => r.model === model);
      if (mRows.length > 1) {
        const ranked = rankRows(
          mRows,
          t.pairs,
          (r: Row) => t.basis[r.id] ?? null,
          t.pass_pairs,
          (r: Row) => t.basis_pass_rate[r.id] ?? r.pass_rate,
        );
        for (const rr of ranked) rankedById.set(rr.row.id, rr);
      }
    }
  }

  const paired = readPairedCosts(root, t);

  const rows: SiteBenchmarkRow[] = t.rows.map((r) => {
    const rr = rankedById.get(r.id);
    const bc = t.basis_cost[r.id];
    const basisTasks = paired?.cells[r.id] ? Object.values(paired.cells[r.id]!) : null;
    const basisScored = basisTasks ? basisTasks.reduce((s, x) => s + x.scored, 0) : r.scored;
    const basisRecorded = basisTasks
      ? basisTasks.reduce((s, x) => s + (x.outcomes ? x.outcomes.length : x.scored), 0)
      : r.scored;
    const basisPassRate = t.basis_pass_rate[r.id] ?? r.pass_rate;
    const basisUsd = bc ? bc.usd_per_solve : null;
    const basisUsdPerTrial = bc && basisRecorded > 0 ? bc.usd / basisRecorded : r.usd_per_trial;

    const hasRegrade = Boolean(e.paired_cost?.correction?.regrade);
    const hasCostCorrection = Boolean(e.paired_cost?.correction);
    const passesChanged = Boolean(
      hasRegrade && bc && (bc.solves !== r.passes || basisScored !== r.scored || Math.abs(basisPassRate - r.pass_rate) > 1e-4),
    );
    const costChanged = Boolean(
      hasCostCorrection &&
        bc &&
        ((basisUsd === null) !== (r.usd_per_solved === null) ||
          (basisUsd !== null && r.usd_per_solved !== null && r2(basisUsd) !== r2(r.usd_per_solved)) ||
          Math.abs(basisUsdPerTrial - r.usd_per_trial) > 5e-4),
    );
    const isCorrected = passesChanged || costChanged;

    const effectivePasses = passesChanged && bc ? bc.solves : r.passes;
    const effectiveScored = passesChanged && basisTasks ? basisScored : r.scored;
    const effectivePassRate = passesChanged ? basisPassRate : r.pass_rate;
    let effectivePassCi: [number, number] = [r4(r.pass_ci95[0]), r4(r.pass_ci95[1])];
    if (passesChanged && basisTasks && paired) {
      const shares = basisTasks.filter((x) => x.scored > 0).map((x) => x.solves / x.scored);
      const boot = taskBootstrapMean(shares, paired.bootOpts);
      if (boot?.ci95) effectivePassCi = [r4(boot.ci95[0]), r4(boot.ci95[1])];
    }

    const effectiveUsd = isCorrected && bc ? basisUsd : r.usd_per_solved;
    const effectiveCi = isCorrected
      ? (bc?.ci95 ? ([r4(bc.ci95[0]), r4(bc.ci95[1])] as [number, number]) : null)
      : r.usd_per_solved_ci95
        ? ([r4(r.usd_per_solved_ci95[0]), r4(r.usd_per_solved_ci95[1])] as [number, number])
        : null;
    const effectiveUsdPerTrial = isCorrected && bc ? basisUsdPerTrial : r.usd_per_trial;
    const ef = effortFor(e, r.model);

    const rowCaveats = r.caveats.map(cleanProse);
    if (passesChanged) {
      rowCaveats.unshift(
        `‡ Pass rate, passes (${effectivePasses}/${effectiveScored}), cost/trial, and cost/solve are unified on the post-correction trial basis (originally published as ${(r.pass_rate * 100).toFixed(1)}%, ${r.passes}/${r.scored}).`,
      );
    }

    return {
      id: r.id,
      harness: r.harness,
      version: r.version,
      model: r.model,
      setup: 'Plain install',
      effort: ef.label,
      pass_rate: r4(effectivePassRate),
      pass_ci95: effectivePassCi,
      passes: effectivePasses,
      scored: effectiveScored,
      usd_per_solved: effectiveUsd === null ? null : r4(effectiveUsd),
      usd_per_solved_ci95: effectiveCi,
      cost_corrected: isCorrected,
      original_usd_per_solved: isCorrected && r.usd_per_solved !== null ? r4(r.usd_per_solved) : null,
      usd_per_trial: r4(effectiveUsdPerTrial),
      wall_median_s: Number(r.wall_median_s.toFixed(1)),
      rank: rr?.rank ?? null,
      cheapest: rr?.cheapest ?? false,
      vs_cheapest: rr?.vs_cheapest
        ? {
            ratio: rr.vs_cheapest.ratio === null ? null : r4(rr.vs_cheapest.ratio),
            ci95: rr.vs_cheapest.ci95 ? [r4(rr.vs_cheapest.ci95[0]), r4(rr.vs_cheapest.ci95[1])] : null,
            note: rr.vs_cheapest.note ?? null,
          }
        : null,
      pass_guarded: rr?.pass_guarded ?? false,
      call: cleanProse(r.call),
      caveats: rowCaveats,
    };
  });

  return {
    id: e.run_id,
    title: titles.title,
    short_title: titles.short_title,
    category,
    split: e.task_set.split,
    public: e.task_set.public,
    effort_label: e.effort.label,
    lead: stripInlineMd(t.lead),
    report: e.report,
    x_label: 'Cost per solved task (USD)',
    y_label: 'Pass rate (%)',
    has_ranks: rankedById.size > 0,
    caveats: e.caveats.map(cleanProse),
    cant_run: (e.cant_run ?? []).map((c) => ({
      harness: c.harness,
      model: c.model,
      reason: cleanProse(c.reason),
    })),
    rows,
  };
}

function buildReturnToProjectBenchmark(root: string): SiteBenchmark {
  const report = 'docs/benchmarks/2026-12-return-to-project/report.md';
  const exp = JSON.parse(
    readFileSync(join(root, 'docs/benchmarks/2026-12-return-to-project/sealed-results/export.json'), 'utf8'),
  ) as {
    cells: Record<
      string,
      { n: number; passes: number; pass_rate: number; ci95: [number, number]; excluded: number; usd_total: number }
    >;
  };
  const agg = JSON.parse(
    readFileSync(join(root, 'docs/benchmarks/2026-12-return-to-project/custodian-aggregates.json'), 'utf8'),
  ) as {
    code_analysis: {
      arms: Record<
        string,
        {
          harness: string;
          memory_mode: string;
          return_score: number;
          return_score_ci: [number, number];
        }
      >;
    };
  };

  const setupLabels: Record<string, string> = {
    none: 'No memory',
    notes: 'Plain notes (CLAUDE.md / AGENTS.md + notes/)',
    gbrain: 'gbrain v0.60.791.0 (session import)',
    'gstack-triggered': 'gstack triggered (/context-save + /context-restore)',
    'gstack-installed': 'gstack installed (no trigger)',
  };

  const order = [
    'codex-sol-files',
    'cc-opus-files',
    'cc-opus-gstack',
    'cc-opus-gbrain',
    'cc-opus-gstack-plain',
    'codex-sol-gbrain',
    'cc-opus-none',
    'codex-sol-none',
  ];

  const rows: SiteBenchmarkRow[] = order.map((id) => {
    const c = exp.cells[id];
    const a = agg.code_analysis.arms[id];
    if (!c || !a) throw new Error(`return-to-project missing cell ${id}`);
    const model = id.startsWith('cc-opus') ? 'Claude Opus 5.5' : 'GPT-6.2 Sol';
    const recorded = c.n + (c.excluded ?? 0);
    const usdPerTrial = recorded > 0 ? r4(c.usd_total / recorded) : 0;
    const usdPerSolved = c.passes > 0 ? r4(c.usd_total / c.passes) : null;
    const callById: Record<string, string> = {
      'codex-sol-files': '+43.5 pts return score vs no memory; beats gbrain by +26.9 pts',
      'cc-opus-files': '+41.2 pts return score vs no memory (alongside built-in auto-memory)',
      'cc-opus-gbrain': 'not distinguished from plain notes (+0.9 pts [-7.4, +10.2], Holm p = 0.822)',
      'cc-opus-gstack': 'not distinguished from plain notes (+0.9 pts [-6.9, +8.8]) at 2.27x per-trial cost',
      'cc-opus-gstack-plain': 'descriptive (1 rep/task); opened /context-restore 0/24 times',
      'codex-sol-gbrain': 'trailed plain notes by -26.9 pts [-38.0, -16.7] (Holm p = 0.000038)',
      'cc-opus-none': 'no memory baseline (4.2% full pass)',
      'codex-sol-none': 'no memory baseline (0 full passes; cost/solve undefined)',
    };
    return {
      id,
      harness: prettifyHarness(a.harness),
      version: 'pinned (Dec 2026)',
      model,
      setup: setupLabels[a.memory_mode] ?? a.memory_mode,
      effort: 'shipped defaults',
      pass_rate: r4(c.pass_rate),
      pass_ci95: [r4(c.ci95[0]), r4(c.ci95[1])],
      passes: c.passes,
      scored: c.n,
      usd_per_solved: usdPerSolved,
      usd_per_solved_ci95: null,
      cost_corrected: false,
      original_usd_per_solved: null,
      usd_per_trial: usdPerTrial,
      wall_median_s: null,
      rank: null,
      cheapest: false,
      vs_cheapest: null,
      pass_guarded: false,
      call: callById[id] ?? a.memory_mode,
      secondary_metric: {
        label: 'Return score (3-check mean)',
        value: r4(a.return_score),
        ci95: [r4(a.return_score_ci[0]), r4(a.return_score_ci[1])],
      },
      caveats:
        id === 'cc-opus-files'
          ? ['Claude Code built-in auto-memory also persisted across sessions.']
          : id === 'cc-opus-gstack-plain'
            ? ['Descriptive 1 repetition per task (n = 24); skill opened 0/24 times.']
            : [],
    };
  });

  return {
    id: 'return-to-project-2026-12',
    title: 'Returning to a project after days away: 24 sealed Python tasks',
    short_title: 'Return-to-Project Memory (24 sealed)',
    category: 'memory',
    split: 'heldout',
    public: false,
    effort_label: 'shipped defaults',
    lead: 'Plain instructed project notes beat no memory by over 40 return-score points on both Claude Code and Codex, matched gbrain and triggered gstack in Claude Code at lower cost, and beat gbrain by 26.9 points in Codex. Chart plots strict full-pass rate vs cost per full pass; hover for 3-check return score.',
    report,
    x_label: 'Cost per full pass (USD)',
    y_label: 'Full-pass rate (%)',
    has_ranks: false,
    caveats: [
      'Full pass requires fixing the bug AND passing every memory check on the same trial; hover any point for the headline 3-check return score.',
      'In Claude Code, built-in auto-memory also persisted across sessions on every memory setup.',
      'Codex with no memory achieved 0 full passes (cost per full pass undefined; listed in the table below).',
    ],
    cant_run: [],
    rows,
  };
}

function buildContextFoldingBenchmark(root: string): SiteBenchmark {
  const report = 'docs/benchmarks/2026-11-30-context-folding/report.md';
  const ana = JSON.parse(
    readFileSync(join(root, 'docs/benchmarks/2026-11-30-context-folding/results/analysis/analysis.json'), 'utf8'),
  ) as {
    cells: {
      cell: string;
      model: string;
      arm: string;
      trials: number;
      scored: number;
      passes: number;
      usd: number;
      usd_reserved: number;
      breaches: number;
      harness_errors: number;
    }[];
    fold_vs_plain: {
      by_model: Record<
        string,
        {
          pass: { delta: number; ci95: [number, number] };
          spend: { ratio: number; ci95: [number, number] };
          cost_per_solve: { ratio: number; ci95: [number, number] };
        }
      >;
    };
    api_vs_plain: Record<
      string,
      {
        pass: { delta: number; ci95: [number, number] } | null;
        spend: { ratio: number; ci95: [number, number] } | null;
        cost_per_solve: { ratio: number; ci95: [number, number] } | null;
      }
    >;
  };

  const setupNames: Record<string, string> = {
    plain: 'Plain OpenClaw compaction',
    fold: 'Deterministic folding + unfold(id)',
    api: 'Model-called context_compact (85% cue)',
  };

  const rows: SiteBenchmarkRow[] = ana.cells.map((c) => {
    // d1-analyze.ts already writes c.usd as usage.usd minus usd_reserved; do not subtract twice.
    const netUsd = c.usd;
    const passRate = c.scored > 0 ? r4(c.passes / c.scored) : 0;
    const usdPerTrial = c.trials > 0 ? r4(netUsd / c.trials) : 0;
    const usdPerSolved = c.passes > 0 ? r4(netUsd / c.passes) : null;
    const modelName = prettifyModel(c.model);
    let call = 'baseline (OpenClaw 2026.11.12 built-in compaction at 64K cap)';
    if (c.arm === 'fold') {
      const m = ana.fold_vs_plain.by_model[c.model];
      if (m) {
        const d = (m.pass.delta * 100).toFixed(1);
        call = `vs plain: ${Number(d) >= 0 ? '+' : ''}${d} pts pass, ${m.spend.ratio.toFixed(2)}x spend/trial, ${m.cost_per_solve.ratio.toFixed(2)}x cost/solve`;
      }
    } else if (c.arm === 'api') {
      const a = ana.api_vs_plain[c.model];
      if (a?.pass && a.cost_per_solve) {
        const fmtSigned = (x: number) => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}`;
        call = `vs plain (top-up): ${fmtSigned(a.pass.delta)} pts pass [${fmtSigned(a.pass.ci95[0])}, ${fmtSigned(a.pass.ci95[1])}], ${a.cost_per_solve.ratio.toFixed(2)}x cost/solve`;
      }
    }
    return {
      id: c.cell,
      harness: 'OpenClaw',
      version: '2026.11.12',
      model: modelName,
      setup: setupNames[c.arm] ?? c.arm,
      effort: '64K input cap',
      pass_rate: passRate,
      pass_ci95: null,
      passes: c.passes,
      scored: c.scored,
      usd_per_solved: usdPerSolved,
      usd_per_solved_ci95: null,
      cost_corrected: false,
      original_usd_per_solved: null,
      usd_per_trial: usdPerTrial,
      wall_median_s: null,
      rank: null,
      cheapest: false,
      vs_cheapest: null,
      pass_guarded: false,
      call,
      caveats: [
        ...(c.breaches > 0 ? [`${c.breaches} trials failed for at least one over-budget (>64K) request.`] : []),
        ...(c.harness_errors > 0 ? [`${c.harness_errors} harness errors counted as fails.`] : []),
        ...(c.arm === 'api'
          ? ['Requires an upstream host turn-rebuild call before shipping in production.']
          : []),
      ],
    };
  });

  return {
    id: 'context-folding-2026-12',
    title: 'Context folding under a 64K token cap: 76 real SWE-rebench GitHub issues',
    short_title: 'Context Folding (64K cap, 76 issues)',
    category: 'context-management',
    split: 'public',
    public: true,
    effort_label: '64K input cap (OpenClaw 2026.11.12)',
    lead: 'Deterministic folding of finished tool outputs with unfold(id) held pass rates flat (+0.7 pts [-3.0, +4.5]) while cutting spend per trial by 27% (0.73x) and cost per solve by 28% (0.72x). On GPT-6.2 Sol, model-called context_compact gained +7.9 pts at 0.48x cost per solve.',
    report,
    x_label: 'Cost per solved issue (USD)',
    y_label: 'Pass rate (%)',
    has_ranks: false,
    caveats: [
      'Every number describes a deliberately squeezed 64,000-token input cap, not full context windows.',
      'Includes a disclosed 16-trial top-up for shard spending stops; worst-case bounds without the top-up reach the same ship decisions.',
      'context_compact was tested on GPT-6.2 Sol only (OpenClaw 2026.11.12 did not expose token budgets on Opus).',
    ],
    cant_run: [
      {
        harness: 'OpenClaw (context_compact)',
        model: 'Claude Opus 5.5',
        reason: 'OpenClaw 2026.11.12 did not expose current turn or token budget on the Opus path.',
      },
    ],
    rows,
  };
}

function buildReviewProvenBugsBenchmark(root: string): SiteBenchmark {
  const report = 'docs/benchmarks/2026-12-review-proven-bugs/report.md';
  const ana = JSON.parse(
    readFileSync(join(root, 'docs/benchmarks/2026-12-review-proven-bugs/results/analysis/analysis.json'), 'utf8'),
  ) as {
    scope: { bug_units: number; clean_units: number };
    cells: {
      cell: string;
      harness: string;
      model: string;
      arms: {
        arm: string;
        usd_per_session: number;
        usd_per_caught_bug: number | null;
        median_wall_seconds: number;
      }[];
      verdict: { label: string; rule: string };
      told?: { any: { rate: { variant: number; reference: number }; delta: number; ci95: [number, number]; p_holm: number | null } };
      installed?: { any: { rate: { variant: number; reference: number }; delta: number; ci95: [number, number] } };
      versus?: { any: { rate: { variant: number; reference: number }; delta: number; ci95: [number, number] } };
    }[];
  };

  const setupNames: Record<string, string> = {
    plain: 'Plain review (no gstack)',
    installed: 'gstack installed (not named)',
    told: 'Explicitly told (/review or $review)',
  };

  const rows: SiteBenchmarkRow[] = [];
  for (const c of ana.cells) {
    const verdictLabel = c.verdict.label;
    const verdictRule = cleanProse(c.verdict.rule);
    const shortReason = verdictRule.includes('catch did not pass')
      ? 'catch-rate gain did not pass'
      : verdictRule.includes('clean PRs left')
        ? 'clean-PR guardrail unreadable (23 vs 40 needed)'
        : verdictRule.includes('never activated')
          ? 'did not activate unasked'
          : verdictRule;

    for (const a of c.arms) {
      let rate: number | null = null;
      let call = 'plain baseline';
      if (a.arm === 'plain') {
        rate = c.told?.any.rate.reference ?? c.versus?.any.rate.variant ?? null;
        if (c.versus) {
          const d = (c.versus.any.delta * 100).toFixed(1);
          call = `vs Claude Code plain (Opus 5.5): ${d} pts [${(c.versus.any.ci95[0] * 100).toFixed(1)}, ${(c.versus.any.ci95[1] * 100).toFixed(1)}] (${verdictLabel}: ${shortReason})`;
        }
      } else if (a.arm === 'told' && c.told) {
        rate = c.told.any.rate.variant;
        const d = (c.told.any.delta * 100).toFixed(1);
        const hp = c.told.any.p_holm !== null ? `, Holm p = ${c.told.any.p_holm.toFixed(4)}` : '';
        call = `vs plain: ${Number(d) >= 0 ? '+' : ''}${d} pts [${(c.told.any.ci95[0] * 100).toFixed(1)}, ${(c.told.any.ci95[1] * 100).toFixed(1)}]${hp} (${verdictLabel}: ${shortReason})`;
      } else if (a.arm === 'installed' && c.installed) {
        rate = c.installed.any.rate.variant;
        const d = (c.installed.any.delta * 100).toFixed(1);
        call = `vs plain: ${Number(d) >= 0 ? '+' : ''}${d} pts [${(c.installed.any.ci95[0] * 100).toFixed(1)}, ${(c.installed.any.ci95[1] * 100).toFixed(1)}]`;
      }
      if (rate === null) continue;
      rows.push({
        id: `${c.cell.toLowerCase()}-${a.arm}`,
        harness: prettifyHarness(c.harness),
        version: 'gstack v1.105.4.0',
        model: prettifyModel(c.model),
        setup: setupNames[a.arm] ?? a.arm,
        effort: 'shipped defaults',
        pass_rate: r4(rate),
        pass_ci95: null,
        passes: Math.round(rate * ana.scope.bug_units),
        scored: ana.scope.bug_units,
        usd_per_solved: a.usd_per_caught_bug === null ? null : r4(a.usd_per_caught_bug),
        usd_per_solved_ci95: null,
        cost_corrected: false,
        original_usd_per_solved: null,
        usd_per_trial: r4(a.usd_per_session),
        wall_median_s: Number(a.median_wall_seconds.toFixed(1)),
        rank: null,
        cheapest: false,
        vs_cheapest: null,
        pass_guarded: false,
        call,
        caveats: [
          `${c.cell} verdict: ${verdictLabel} (${verdictRule}).`,
        ],
      });
    }
  }

  return {
    id: 'review-proven-bugs-2026-12',
    title: 'Code review on 141 real proven-bug open-source PRs (83 repos)',
    short_title: 'Proven-Bug PR Review (141 PRs)',
    category: 'code-review',
    split: 'public',
    public: true,
    effort_label: 'shipped defaults (gstack v1.105.4.0)',
    lead: 'Telling Claude Code to run /review lifted bug catches by +13.5 pts on Opus 5.5 (35.5% vs 22.0%, Holm p = 0.00030) and +11.3 pts on particle-1 (31.9% vs 20.6%, Holm p = 0.0020), at higher spend per caught bug. Codex with GPT-6.2 Sol showed no clear gain (+3.5 pts [-1.4, +8.7]).',
    report,
    x_label: 'Cost per caught bug (USD)',
    y_label: 'Bug catch rate (%)',
    has_ranks: false,
    caveats: [
      'Cell verdicts from analysis.json: Claude Code Opus 5.5 (H1) and particle-1 (H4) are INCONCLUSIVE because 25 of 48 clean control PRs contained real bugs (leaving 23 vs 40 needed for the false-alarm guardrail); Codex GPT-6.2 Sol (H2) is INCONCLUSIVE because its catch-rate gain did not pass ([-1.4, +8.7] pts, Holm p = 0.274); QM Opus 5.5 (H3) has NO VERDICT (did not activate unasked).',
      'Cost per caught bug sums bug-PR sessions only (excludes clean-PR reviews), while Cost / trial shows the mean spend across all scored sessions (bug and clean). See report for per-bug-PR spend ($6.02 vs $0.34 on Opus 5.5).',
    ],
    cant_run: [],
    rows,
  };
}

function inferCategory(folder: string, text: string, grade: SiteStudy['grade']): SiteCategory {
  if (grade === 'method') return 'method';
  const f = folder.toLowerCase();
  const hay = `${folder} ${text}`.toLowerCase();
  if (/always-on-engineer|frontier-harness|frontier-shootout|qm-shootout|fable-|gstack-cheap|gstack-delivery|particle-swap|mcp-at-scale|rules-at-scale|skills-at-scale|skill-resolver/.test(f)) {
    return 'coding';
  }
  if (/review|proven-bugs/.test(f)) return 'code-review';
  if (/context-folding|waterfall|token/.test(f)) return 'context-management';
  if (/return-to-project|owner-identity|always-on-week|memory|first-wow|standing-rules|recall/.test(f)) return 'memory';
  if (/matrix-mu|shared-brain|shared-bot|access-leaks|company-brain|multi-user|rule-placement|instruction-placement|v03|v02|m3-|harness-zero|installer|prompt-archaeology|qm-/.test(f)) {
    return 'multi-user';
  }
  if (/review|proven-bugs/.test(hay)) return 'code-review';
  if (/context-folding|compact/.test(hay)) return 'context-management';
  if (/memory|recall/.test(hay)) return 'memory';
  return 'coding';
}

function dateFromFolder(folder: string): string {
  const m = /^(\d{4}-\d{2}(?:-\d{2})?)/.exec(folder);
  return m ? m[1]! : '2026-01';
}

function firstHeadingAndSummary(md: string): { title: string; summary: string; verdict: SiteStudy['verdict'] } {
  const lines = md.split('\n');
  let title = '';
  let summary = '';
  const verdicts = new Set<NonNullable<SiteStudy['verdict']>>();
  let inconclusive = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (!title && line.startsWith('# ')) {
      title = cleanProse(line.slice(2).replace(/`/g, ''));
      continue;
    }
    if (/\b(?:planned|primary)\s+verdict\s+is\s+INCONCLUSIVE\b/i.test(line)) {
      inconclusive = true;
    }
    const vm = /^(?:\*\*)?Verdict(?:[^:]{0,60})?:(?:\*\*)?\s*(?:\*\*)?(KEEP|FIX-METHOD|CUT-CANDIDATE|INCONCLUSIVE)\b/.exec(line);
    if (vm) verdicts.add(vm[1] as NonNullable<SiteStudy['verdict']>);
    if (
      title &&
      !summary &&
      line &&
      !line.startsWith('#') &&
      !line.startsWith('|') &&
      !line.startsWith('<!--') &&
      !line.startsWith('```') &&
      line.length > 35
    ) {
      let cleaned = line
        .replace(/^[-*]\s+/, '')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/`([^`]+)`/g, '$1');
      if (/(?:all-in|eval total|program total|total spend|total eval spend)/i.test(cleaned)) continue;
      if (/\bCaptain\b|\b(?:HARN|GST)-\d+\b/.test(cleaned)) continue;
      if (/^Status\s*\(/.test(cleaned)) continue;
      cleaned = cleanProse(cleaned);
      if (cleaned.length > 260) cleaned = cleaned.slice(0, 257).replace(/\s+\S*$/, '') + '...';
      summary = cleaned;
    }
  }
  const verdict: SiteStudy['verdict'] = inconclusive
    ? 'INCONCLUSIVE'
    : verdicts.size === 1
      ? [...verdicts][0]!
      : null;
  return { title, summary, verdict };
}

function compileStudies(root: string): SiteStudy[] {
  const rawReports = JSON.parse(readFileSync(join(root, 'docs/scoreboard/reports.json'), 'utf8'));
  const indexedRows: ReportRow[] = validateReports(rawReports, 'docs/scoreboard/reports.json');
  const indexedFolders = new Set(indexedRows.map((r) => r.folder));
  const studies: SiteStudy[] = [];

  for (const r of indexedRows) {
    if (!r.report) continue;
    const relReport = `docs/benchmarks/${r.folder}/${r.report}`;
    if (!existsSync(join(root, relReport))) continue;
    const md = readFileSync(join(root, relReport), 'utf8');
    const parsed = firstHeadingAndSummary(md);
    const relRepro =
      r.reproduce && existsSync(join(root, 'docs/benchmarks', r.folder, r.reproduce))
        ? `docs/benchmarks/${r.folder}/${r.reproduce}`
        : null;
    studies.push({
      folder: r.folder,
      date: dateFromFolder(r.folder),
      title: parsed.title || r.folder,
      question: cleanProse(r.question),
      category: inferCategory(r.folder, `${r.question} ${r.note ?? ''}`, r.grade),
      grade: r.grade,
      status: r.status,
      verdict: r.verdict,
      verdict_quote: r.verdict_quote ? cleanProse(r.verdict_quote) : null,
      summary: cleanProse(r.note ?? parsed.summary ?? r.question),
      superseded_by: r.superseded_by,
      report: relReport,
      reproduce: relRepro,
      indexed: true,
    });
  }

  for (const folder of benchmarkFolders(root)) {
    if (indexedFolders.has(folder)) continue;
    const candidate = existsSync(join(root, 'docs/benchmarks', folder, 'report.md'))
      ? 'report.md'
      : existsSync(join(root, 'docs/benchmarks', folder, 'README.md'))
        ? 'README.md'
        : null;
    if (!candidate) continue;
    const relReport = `docs/benchmarks/${folder}/${candidate}`;
    const md = readFileSync(join(root, relReport), 'utf8');
    const parsed = firstHeadingAndSummary(md);
    const relRepro = existsSync(join(root, 'docs/benchmarks', folder, 'reproduce.md'))
      ? `docs/benchmarks/${folder}/reproduce.md`
      : null;
    const grade: SiteStudy['grade'] = 'unindexed';
    const isMethod = /canary|dev check/i.test(parsed.title);
    studies.push({
      folder,
      date: dateFromFolder(folder),
      title: parsed.title || folder,
      question: parsed.title || folder,
      category: isMethod ? 'method' : inferCategory(folder, `${parsed.title} ${parsed.summary}`, grade),
      grade,
      status: 'reported',
      verdict: parsed.verdict,
      verdict_quote: null,
      summary: parsed.summary || 'Published benchmark report under docs/benchmarks/.',
      superseded_by: null,
      report: relReport,
      reproduce: relRepro,
      indexed: false,
    });
  }

  return studies.sort((a, b) => b.date.localeCompare(a.date) || a.folder.localeCompare(b.folder));
}

function extractCodeBlock(md: string, matchHint?: RegExp): string {
  const fence = /```[a-zA-Z0-9_-]*\n([\s\S]*?)\n```/g;
  const blocks = [...md.matchAll(fence)].map((m) => m[1]!.trim());
  if (!blocks.length) throw new Error('Recipe markdown has no fenced code block');
  if (matchHint) {
    const hit = blocks.find((b) => matchHint.test(b));
    if (!hit) throw new Error(`No recipe fenced code block matched ${String(matchHint)}`);
    return hit;
  }
  return blocks[0]!;
}

function compileRecipes(root: string): SiteRecipe[] {
  const specs: {
    slug: string;
    title: string;
    category: Exclude<SiteCategory, 'method'>;
    impact: string;
    when_to_use: string;
    caveat: string;
    snippet_label: string;
    snippet_match: RegExp;
    alt_snippet_label?: string;
    alt_snippet_match?: RegExp;
    recipe_path: string;
    report_path: string;
  }[] = [
    {
      slug: 'project-memory-notes',
      title: 'Project memory with plain notes',
      category: 'memory',
      impact: '+43.5 pts [+33.3, +53.7] Codex (GPT-6.2 Sol) · +41.2 pts [+28.2, +53.2] Claude Code (Opus 5.5)',
      when_to_use: 'Coding agents returning to a repository across sessions days apart.',
      caveat: 'In Claude Code, built-in auto-memory also persisted alongside the notes folder.',
      snippet_label: 'Repo-relative prompt (CLAUDE.md / AGENTS.md + notes/)',
      snippet_match: /up to date in CLAUDE\.md at the repository root/,
      alt_snippet_label: 'Codex & OpenClaw (AGENTS.md + notes/)',
      alt_snippet_match: /up to date in AGENTS\.md at the repository root/,
      recipe_path: 'docs/recipes/project-memory-notes.md',
      report_path: 'docs/benchmarks/2026-12-return-to-project/report.md',
    },
    {
      slug: 'owner-identity-card',
      title: 'Plain owner identity card',
      category: 'memory',
      impact: '+9.9 pts [+6.0, +13.7] pooled Opus 5.5 (+27.3 pts Claude Code) · 0.63% false-owner rate',
      when_to_use: 'Personal or team assistants reading chats, transcripts, emails, or exports.',
      caveat: 'Generic labels like "Speaker 2" still drop recall sharply (0% to 5.6%).',
      snippet_label: 'Copy-paste owner card (~/.claude/CLAUDE.md, ~/.codex/AGENTS.md, USER.md)',
      snippet_match: /^# Owner:/,
      recipe_path: 'docs/recipes/owner-identity-card.md',
      report_path: 'docs/benchmarks/2026-12-06-owner-identity-b2/report.md',
    },
    {
      slug: 'context-folding',
      title: 'Deterministic context folding + unfold(id)',
      category: 'context-management',
      impact: '-27% spend/trial (0.73x) at parity (+0.7 pts) · 0.48x cost/solve & +7.9 pts top-up (context_compact, Sol)',
      when_to_use: 'Long coding sessions hitting tight token limits where LLM summaries fail or waste spend.',
      caveat: 'Measured at a 64K token cap; benchmark he-fold plugin is isolated single-session process only (see recipe for shared-host TypeScript helper).',
      snippet_label: 'OpenClaw he-fold config (isolated single-session process only)',
      snippet_match: /"he-fold"/,
      recipe_path: 'docs/recipes/context-folding.md',
      report_path: 'docs/benchmarks/2026-11-30-context-folding/report.md',
    },
    {
      slug: 'rule-placement-and-hooks',
      title: 'Per-turn hooks, reader labels & explicit /review',
      category: 'multi-user',
      impact: '29-30/30 Sol (Claude Code: 29/30 file/sys, 22/30 hook) · 0/330 team leaks · +13.5 pts Opus / +11.3 pts particle-1 bug catches',
      when_to_use: 'Enforcing must-follow rules, scoping shared team memory, or running deep PR reviews.',
      caveat: 'Per-turn hooks raise spend 22% to 48% per turn (Claude Code system prompt up to 69%); Claude Code review verdicts stayed INCONCLUSIVE on clean PR count and Codex catch gain did not pass.',
      snippet_label: 'Claude Code UserPromptSubmit hook (.claude/settings.json)',
      snippet_match: /UserPromptSubmit/,
      recipe_path: 'docs/recipes/rule-placement-and-hooks.md',
      report_path: 'docs/benchmarks/2026-11-20-h10-rule-placement-rerun/report.md',
    },
  ];

  return specs.map((s) => {
    const absRecipe = join(root, s.recipe_path);
    const absReport = join(root, s.report_path);
    if (!existsSync(absRecipe)) throw new Error(`Missing recipe file: ${s.recipe_path}`);
    if (!existsSync(absReport)) throw new Error(`Missing report file: ${s.report_path}`);
    const md = readFileSync(absRecipe, 'utf8');
    return {
      slug: s.slug,
      title: s.title,
      category: s.category,
      impact: s.impact,
      when_to_use: s.when_to_use,
      caveat: s.caveat,
      snippet_label: s.snippet_label,
      snippet: extractCodeBlock(md, s.snippet_match),
      ...(s.alt_snippet_label && s.alt_snippet_match
        ? { alt_snippet_label: s.alt_snippet_label, alt_snippet: extractCodeBlock(md, s.alt_snippet_match) }
        : {}),
      recipe_path: s.recipe_path,
      report_path: s.report_path,
    };
  });
}

/** Pure Pareto frontier helper: returns IDs of non-dominated setups (lower cost and higher pass rate). */
export function computeParetoIds(
  rows: Pick<SiteBenchmarkRow, 'id' | 'usd_per_solved' | 'pass_rate'>[],
): string[] {
  const valid = rows.filter(
    (r): r is { id: string; usd_per_solved: number; pass_rate: number } =>
      typeof r.usd_per_solved === 'number' &&
      Number.isFinite(r.usd_per_solved) &&
      r.usd_per_solved > 0 &&
      Number.isFinite(r.pass_rate),
  );
  const frontier = valid.filter(
    (p) =>
      !valid.some(
        (q) =>
          q.id !== p.id &&
          q.usd_per_solved <= p.usd_per_solved &&
          q.pass_rate >= p.pass_rate &&
          (q.usd_per_solved < p.usd_per_solved || q.pass_rate > p.pass_rate),
      ),
  );
  frontier.sort((a, b) => a.usd_per_solved - b.usd_per_solved || b.pass_rate - a.pass_rate || a.id.localeCompare(b.id));
  return frontier.map((r) => r.id);
}

export function buildSiteData(root: string): SiteData {
  const { tables } = buildAll(root);
  const scoreboardOrder = [
    'frontier-shootout-2026-11-tb',
    'frontier-harness-2026-11',
    'frontier-shootout-2026-11-qm',
    'frontier-shootout-2026-11-fresh',
    'matrix-mu-2026-11',
    'waterfall-frontier-2026-11',
  ];
  const byId = new Map(tables.map((t) => [t.entry.run_id, t]));
  const orderedTables = [
    ...scoreboardOrder.map((id) => byId.get(id)).filter((t): t is Table => Boolean(t)),
    ...tables.filter((t) => !scoreboardOrder.includes(t.entry.run_id)),
  ];

  const benchmarks: SiteBenchmark[] = [
    ...orderedTables.map((t) => convertScoreboardTable(root, t)),
    buildReturnToProjectBenchmark(root),
    buildReviewProvenBugsBenchmark(root),
    buildContextFoldingBenchmark(root),
  ];

  const studies = compileStudies(root);
  const recipes = compileRecipes(root);
  const disclosuresDoc = JSON.parse(
    readFileSync(join(root, 'docs/scoreboard/disclosures.json'), 'utf8'),
  ) as { lines: Record<string, string> };
  const disclosures = Object.values(disclosuresDoc.lines);

  for (const b of benchmarks) {
    if (!existsSync(join(root, b.report))) throw new Error(`Broken benchmark report link: ${b.report}`);
  }
  for (const s of studies) {
    if (!existsSync(join(root, s.report))) throw new Error(`Broken study report link: ${s.report}`);
    if (s.reproduce && !existsSync(join(root, s.reproduce))) throw new Error(`Broken reproduce link: ${s.reproduce}`);
  }

  return {
    schema: SITE_DATA_SCHEMA,
    repo_blob_base: REPO_BLOB_BASE,
    categories: CATEGORIES,
    benchmarks,
    studies,
    recipes,
    disclosures,
    stats: (() => {
      const setupCount = benchmarks.reduce((sum, b) => sum + b.rows.length, 0);
      const tbIds = new Set(benchmarks.find((b) => b.id === 'frontier-shootout-2026-11-tb')?.rows.map((r) => r.id) ?? []);
      const qmReused = (benchmarks.find((b) => b.id === 'frontier-shootout-2026-11-qm')?.rows ?? []).filter((r) => tbIds.has(r.id)).length;
      return {
        benchmark_count: benchmarks.length,
        setup_count: setupCount,
        distinct_setup_count: setupCount - qmReused,
        published_studies_count: studies.length,
        frontier_studies_count: studies.filter((s) => s.grade === 'frontier').length,
        recipe_count: recipes.length,
      };
    })(),
  };
}

function renderIndexHtml(data: SiteData): string {
  const { stats } = data;
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>harness-evals · Interactive Pareto Scoreboard &amp; Playbooks</title>
  <meta name="description" content="Reproducible, receipt-backed benchmarks comparing AI agent harnesses with the model fixed: interactive Cost vs. Pass-Rate Pareto frontier, copy-paste playbooks, and all published studies." />
  <link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='7' fill='%23111827'/%3E%3Cpath d='M7 23 L13 15 L19 17 L25 9' fill='none' stroke='%2310b981' stroke-width='2.8' stroke-linecap='round' stroke-linejoin='round'/%3E%3Ccircle cx='13' cy='15' r='2.4' fill='%23f59e0b'/%3E%3Ccircle cx='25' cy='9' r='2.6' fill='%2310b981'/%3E%3C/svg%3E" />
  <script>
    (function () {
      var saved = null;
      try { saved = localStorage.getItem('he-theme'); } catch (e) {}
      var pref = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
      document.documentElement.setAttribute('data-theme', saved || pref);
    })();
  </script>
  <link rel="stylesheet" href="./styles.css" />
</head>
<body>
  <header class="topbar">
    <div class="container topbar-inner">
      <div class="brand">
        <span class="brand-mark" aria-hidden="true"></span>
        <a href="#top" class="brand-name">harness-evals</a>
        <span class="brand-tag">Interactive Scoreboard</span>
      </div>
      <nav class="topnav" aria-label="Primary">
        <a href="#pareto">Pareto Frontier</a>
        <a href="#recipes">Steal Patterns</a>
        <a href="#studies">Published Studies</a>
        <a href="#disclosures">Methodology</a>
        <a class="repo-link" href="https://github.com/garrytan/g-harness-evals" target="_blank" rel="noopener noreferrer">GitHub</a>
        <button type="button" id="theme-toggle" class="icon-btn" aria-label="Toggle color theme" title="Toggle light or dark theme">
          <span id="theme-icon" aria-hidden="true"></span>
        </button>
      </nav>
    </div>
  </header>

  <main id="top">
    <section class="hero">
      <div class="container">
        <p class="eyebrow">Receipt-backed AI agent harness benchmarks · Zero backend · Deterministic build</p>
        <h1>Which agent harness solves more for less?</h1>
        <p class="hero-lead">
          We hold the model and tasks fixed, grade real world state and event logs rather than self-reported replies, and report 95% task-clustered bootstrap ranges.
          Every number below compiles directly from committed results files in <code>garrytan/g-harness-evals</code>.
        </p>
        <div class="kpi-strip" aria-label="Repository overview">
          <div class="kpi-card">
            <span class="kpi-val" id="stat-benchmarks">${stats.benchmark_count}</span>
            <span class="kpi-label">Interactive benchmarks</span>
          </div>
          <div class="kpi-card">
            <span class="kpi-val" id="stat-setups">${stats.setup_count}</span>
            <span class="kpi-label">Benchmark rows (${stats.distinct_setup_count} distinct runs)</span>
          </div>
          <div class="kpi-card">
            <span class="kpi-val" id="stat-studies">${stats.published_studies_count}</span>
            <span class="kpi-label">Published reports (${stats.frontier_studies_count} frontier)</span>
          </div>
          <div class="kpi-card">
            <span class="kpi-val" id="stat-recipes">${stats.recipe_count}</span>
            <span class="kpi-label">Verified copy-paste recipes</span>
          </div>
        </div>
      </div>
    </section>

    <section id="pareto" class="section">
      <div class="container">
        <div class="section-head">
          <div>
            <h2>Cost vs. Pass-Rate Pareto Frontier</h2>
            <p class="section-sub">
              Upper-left is better: lower cost per solved task and higher pass rate.
              <strong>Never compare numbers across different benchmarks</strong>: switch benchmarks below to inspect each controlled run on its own scale.
            </p>
          </div>
          <div class="chart-toggles" role="group" aria-label="Chart options">
            <label class="toggle-chip"><input type="checkbox" id="toggle-frontier" checked /> Pareto line</label>
            <label class="toggle-chip"><input type="checkbox" id="toggle-ci" checked /> 95% intervals</label>
            <label class="toggle-chip"><input type="checkbox" id="toggle-log" /> Log cost axis</label>
          </div>
        </div>

        <div class="controls-panel">
          <div class="control-row">
            <span class="control-label">Category</span>
            <div id="category-tabs" class="pill-group" role="tablist" aria-label="Benchmark categories"></div>
          </div>
          <div class="control-row">
            <span class="control-label">Benchmark</span>
            <div id="benchmark-tabs" class="pill-group" role="tablist" aria-label="Benchmarks in category"></div>
          </div>
          <div class="control-row control-grid-2">
            <div class="select-wrap">
              <label for="model-filter" class="control-label">Model</label>
              <select id="model-filter" class="select-input" disabled></select>
            </div>
            <div class="select-wrap">
              <label for="setup-filter" class="control-label">Harness / Setup</label>
              <select id="setup-filter" class="select-input" disabled></select>
            </div>
          </div>
        </div>

        <div id="benchmark-banner" class="benchmark-banner"></div>

        <div class="chart-workspace">
          <div class="chart-card">
            <div class="chart-header">
              <div id="chart-legend" class="legend"></div>
              <span class="chart-hint">Hover or click any point to inspect 95% intervals &amp; report link</span>
            </div>
            <div class="svg-wrap" id="pareto-chart-wrap">
              <svg id="pareto-svg" role="img" aria-label="Cost versus pass-rate Pareto scatter plot"></svg>
              <div id="chart-tooltip" class="tooltip" hidden></div>
            </div>
          </div>

          <aside class="inspector-card" id="inspector-card" aria-live="polite">
            <div class="inspector-empty" id="inspector-empty">
              <h3>Setup inspector</h3>
              <p>Click any point on the Pareto plot or any row in the table below to pin its full breakdown, 95% intervals, rank notes, and source report link.</p>
            </div>
            <div id="inspector-body" hidden></div>
          </aside>
        </div>

        <div id="benchmark-caveats" class="caveat-box"></div>

        <div class="table-card">
          <div class="table-head">
            <h3>Filtered setups</h3>
            <span id="table-count" class="muted"></span>
          </div>
          <div class="table-scroll">
            <table class="data-table" id="benchmark-table">
              <thead>
                <tr>
                  <th data-sort="harness">Harness</th>
                  <th data-sort="model">Model</th>
                  <th data-sort="setup">Setup</th>
                  <th data-sort="pass_rate" class="num">Pass rate [95% CI]</th>
                  <th data-sort="passes" class="num">Passes / scored</th>
                  <th data-sort="usd_per_solved" class="num">Cost / solve [95% CI]</th>
                  <th data-sort="usd_per_trial" class="num">Cost / trial</th>
                  <th data-sort="wall_median_s" class="num">Median time</th>
                  <th>Verdict / call</th>
                </tr>
              </thead>
              <tbody id="benchmark-tbody"></tbody>
            </table>
          </div>
        </div>
      </div>
    </section>

    <section id="recipes" class="section section-alt">
      <div class="container">
        <div class="section-head">
          <div>
            <h2>Steal These Patterns</h2>
            <p class="section-sub">
              Four copy-paste playbooks backed by replicated frontier measurements. Start here before adding heavy memory layers or unhooked skill packs.
            </p>
          </div>
          <a class="btn-outline" href="https://github.com/garrytan/g-harness-evals/blob/main/docs/recipes/README.md" target="_blank" rel="noopener noreferrer">Open docs/recipes/</a>
        </div>
        <div id="recipes-grid" class="recipes-grid"></div>
      </div>
    </section>

    <section id="studies" class="section">
      <div class="container">
        <div class="section-head">
          <div>
            <h2>All Published Studies</h2>
            <p class="section-sub">
              Every merged report under <code>docs/benchmarks/</code>, including losses, inconclusive runs, and method fixes. Filter by category, grade, or verdict.
            </p>
          </div>
          <span id="studies-count" class="count-pill"></span>
        </div>

        <div class="study-filters">
          <input type="search" id="study-search" class="search-input" placeholder="Search studies, questions, models, harnesses, caveats..." aria-label="Search published studies" />
          <select id="study-category" class="select-input" aria-label="Filter studies by category">
            <option value="all">All categories</option>
            <option value="coding">Coding</option>
            <option value="multi-user">Multi-user Team Chat</option>
            <option value="memory">Memory</option>
            <option value="code-review">Code Review</option>
            <option value="context-management">Context Management</option>
            <option value="method">Method &amp; Pilots</option>
          </select>
          <select id="study-grade" class="select-input" aria-label="Filter studies by grade">
            <option value="all">All grades</option>
            <option value="frontier">Frontier (indexed)</option>
            <option value="method">Method</option>
            <option value="appendix">Appendix (older models)</option>
            <option value="unindexed">Unindexed reports</option>
          </select>
          <select id="study-verdict" class="select-input" aria-label="Filter studies by verdict">
            <option value="all">All verdicts</option>
            <option value="KEEP">KEEP</option>
            <option value="FIX-METHOD">FIX-METHOD</option>
            <option value="CUT-CANDIDATE">CUT-CANDIDATE</option>
            <option value="INCONCLUSIVE">INCONCLUSIVE</option>
            <option value="none">Descriptive / multi-verdict</option>
          </select>
        </div>

        <div id="studies-list" class="studies-list"></div>
      </div>
    </section>
  </main>

  <footer id="disclosures" class="footer">
    <div class="container">
      <div class="footer-grid">
        <div>
          <h3>How to read this scoreboard</h3>
          <ul class="glossary-list">
            <li><strong>Pareto frontier (point estimates):</strong> setups where no other visible setup in the same benchmark is both cheaper per solve and equal or higher on pass rate. The dashed curve ignores intervals; read the 95% crosshairs, Call text, and linked report for paired significance.</li>
            <li><strong>95% range [low, high]:</strong> task-clustered bootstrap interval resampled by task so a few lucky tasks cannot narrow uncertainty.</li>
            <li><strong>Official same-model rankings:</strong> published exclusively in <a href="https://github.com/garrytan/g-harness-evals/blob/main/README.md#harness-rankings" target="_blank" rel="noopener noreferrer">README.md</a> (ranked by paired cost per solved task with a pass-rate guard on rank 1). This explorer plots intervals, costs, and point-estimate Pareto curves without adding separate ranks.</li>
            <li><strong>Inline corrected cost (‡):</strong> recomputed from trial records after published billing corrections so dollar figures match paired ratios.</li>
            <li><strong>Verdicts:</strong> <code>KEEP</code> helps on frontier models; <code>FIX-METHOD</code> means the test hit a named fault; <code>CUT-CANDIDATE</code> did not beat the plain baseline.</li>
          </ul>
        </div>
        <div>
          <h3>Disclosures &amp; provenance</h3>
          <p class="footer-note">
            Every harness runs the same tasks, graders, opening prompts, and fixed model through the same metering proxy. Weigh gstack, gbrain, QM, Hermes, OpenAI, OpenClaw, and Particle rows with the disclosures below in mind.
          </p>
          <ul id="disclosures-list" class="disclosures-list"></ul>
        </div>
      </div>
      <div class="footer-bar">
        <span>Generated deterministically by <code>scripts/scoreboard/build-site.ts</code></span>
        <span>
          <a href="https://github.com/garrytan/g-harness-evals/blob/main/docs/scoreboard.md" target="_blank" rel="noopener noreferrer">Markdown Scoreboard</a> ·
          <a href="https://github.com/garrytan/g-harness-evals/blob/main/docs/harness-anatomy/README.md" target="_blank" rel="noopener noreferrer">Harness Anatomy</a> ·
          <a href="https://github.com/garrytan/g-harness-evals/blob/main/docs/methodology.md" target="_blank" rel="noopener noreferrer">Methodology</a>
        </span>
      </div>
    </div>
  </footer>

  <script src="./app.js" defer></script>
</body>
</html>
`;
}

function renderStylesCss(): string {
  return `/* harness-evals static scoreboard stylesheet: zero external dependencies, light & dark themes */
:root {
  --bg: #f8f8f6;
  --bg-alt: #f1f1ed;
  --surface: #ffffff;
  --surface-hover: #f6f7f9;
  --border: #e2e4e8;
  --border-strong: #cbd0d8;
  --text: #111827;
  --text-muted: #4b5563;
  --text-soft: #6b7280;
  --accent: #0f766e;
  --accent-soft: #ccfbf1;
  --accent-text: #115e59;
  --pareto: #059669;
  --keep-bg: #dcfce7;
  --keep-fg: #166534;
  --fix-bg: #fef3c7;
  --fix-fg: #92400e;
  --cut-bg: #ffe4e6;
  --cut-fg: #9f1239;
  --neutral-bg: #e5e7eb;
  --neutral-fg: #374151;
  --shadow: 0 1px 2px rgba(17, 24, 39, 0.05), 0 4px 14px rgba(17, 24, 39, 0.04);
  --shadow-lg: 0 10px 30px rgba(17, 24, 39, 0.14);
  --font-sans: "Inter", "IBM Plex Sans", "Segoe UI", ui-sans-serif, system-ui, sans-serif;
  --font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace;
}

[data-theme="dark"] {
  --bg: #0c1017;
  --bg-alt: #121822;
  --surface: #151c27;
  --surface-hover: #1b2432;
  --border: #253041;
  --border-strong: #37465d;
  --text: #f3f4f6;
  --text-muted: #b3becd;
  --text-soft: #8795a8;
  --accent: #2dd4bf;
  --accent-soft: rgba(45, 212, 191, 0.14);
  --accent-text: #5eead4;
  --pareto: #34d399;
  --keep-bg: rgba(22, 163, 74, 0.22);
  --keep-fg: #86efac;
  --fix-bg: rgba(217, 119, 6, 0.22);
  --fix-fg: #fcd34d;
  --cut-bg: rgba(225, 29, 72, 0.22);
  --cut-fg: #fda4af;
  --neutral-bg: #243044;
  --neutral-fg: #cbd5e1;
  --shadow: 0 1px 2px rgba(0, 0, 0, 0.25), 0 4px 14px rgba(0, 0, 0, 0.2);
  --shadow-lg: 0 12px 32px rgba(0, 0, 0, 0.5);
}

*, *::before, *::after { box-sizing: border-box; }
html { scroll-behavior: smooth; }
body {
  margin: 0;
  font-family: var(--font-sans);
  background: var(--bg);
  color: var(--text);
  line-height: 1.55;
  -webkit-font-smoothing: antialiased;
}
code {
  font-family: var(--font-mono);
  font-size: 0.88em;
  background: var(--bg-alt);
  padding: 0.12em 0.38em;
  border-radius: 4px;
}
a { color: var(--accent-text); text-decoration: none; }
a:hover { text-decoration: underline; }
.container { max-width: 1240px; margin: 0 auto; padding: 0 20px; }

.topbar {
  position: sticky;
  top: 0;
  z-index: 30;
  background: color-mix(in srgb, var(--bg) 90%, transparent);
  backdrop-filter: blur(10px);
  border-bottom: 1px solid var(--border);
}
.topbar-inner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  min-height: 58px;
  flex-wrap: wrap;
  padding-top: 6px;
  padding-bottom: 6px;
}
.brand { display: flex; align-items: center; gap: 10px; }
.brand-mark {
  width: 12px;
  height: 12px;
  border-radius: 3px;
  background: linear-gradient(135deg, #10b981, #0ea5e9);
  display: inline-block;
}
.brand-name { font-weight: 700; font-size: 1.05rem; color: var(--text); letter-spacing: -0.02em; }
.brand-tag {
  font-size: 0.75rem;
  font-weight: 600;
  color: var(--accent-text);
  background: var(--accent-soft);
  padding: 2px 8px;
  border-radius: 999px;
}
.topnav { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; font-size: 0.88rem; }
.topnav a { color: var(--text-muted); font-weight: 500; }
.topnav a:hover { color: var(--text); text-decoration: none; }
.topnav a.repo-link {
  padding: 4px 10px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  color: var(--text);
}
.copy-actions { display: flex; gap: 6px; flex-wrap: nowrap; flex-shrink: 0; }
.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 32px;
  border-radius: 6px;
  border: 1px solid var(--border-strong);
  background: var(--surface);
  color: var(--text);
  cursor: pointer;
  font-size: 0.95rem;
}
.icon-btn:hover { background: var(--surface-hover); }

.hero { padding: 40px 0 28px; border-bottom: 1px solid var(--border); }
.eyebrow {
  margin: 0 0 8px;
  font-size: 0.8rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--accent-text);
}
.hero h1 {
  margin: 0 0 12px;
  font-size: clamp(1.75rem, 3.2vw, 2.55rem);
  line-height: 1.15;
  letter-spacing: -0.03em;
}
.hero-lead { margin: 0 0 24px; max-width: 78ch; color: var(--text-muted); font-size: 1rem; }
.kpi-strip { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
.kpi-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 14px 16px;
  box-shadow: var(--shadow);
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.kpi-val {
  font-family: var(--font-mono);
  font-size: 1.45rem;
  font-weight: 700;
  letter-spacing: -0.02em;
  font-variant-numeric: tabular-nums;
}
.kpi-label { font-size: 0.82rem; color: var(--text-soft); }

.section { padding: 36px 0; scroll-margin-top: 68px; }
.section-alt { background: var(--bg-alt); border-top: 1px solid var(--border); border-bottom: 1px solid var(--border); }
.section-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
  margin-bottom: 18px;
}
.section-head h2 { margin: 0 0 4px; font-size: 1.45rem; letter-spacing: -0.02em; }
.section-sub { margin: 0; color: var(--text-muted); max-width: 74ch; font-size: 0.93rem; }

.controls-panel {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 14px 16px;
  margin-bottom: 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  box-shadow: var(--shadow);
}
.control-row { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.control-grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 320px)); gap: 12px; }
.control-label {
  font-size: 0.78rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--text-soft);
  min-width: 84px;
}
.select-wrap { display: flex; flex-direction: column; gap: 4px; }
.pill-group { display: flex; gap: 6px; flex-wrap: wrap; flex: 1; }
.pill {
  padding: 6px 12px;
  border-radius: 8px;
  border: 1px solid var(--border-strong);
  background: var(--surface);
  color: var(--text-muted);
  font-size: 0.85rem;
  font-weight: 500;
  cursor: pointer;
  transition: background 0.12s ease, border-color 0.12s ease, color 0.12s ease;
}
.pill:hover { background: var(--surface-hover); color: var(--text); }
.pill.active {
  background: var(--accent-soft);
  border-color: var(--accent);
  color: var(--accent-text);
  font-weight: 600;
}
.chart-toggles { display: flex; gap: 8px; flex-wrap: wrap; }
.toggle-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border-radius: 8px;
  border: 1px solid var(--border-strong);
  background: var(--surface);
  font-size: 0.83rem;
  color: var(--text-muted);
  cursor: pointer;
  user-select: none;
}
.toggle-chip input { accent-color: var(--accent); cursor: pointer; }
.select-input, .search-input {
  height: 36px;
  padding: 0 10px;
  border-radius: 8px;
  border: 1px solid var(--border-strong);
  background: var(--surface);
  color: var(--text);
  font-family: inherit;
  font-size: 0.88rem;
}
.search-input { flex: 1; min-width: 220px; }

.benchmark-banner {
  background: var(--accent-soft);
  border: 1px solid var(--border-strong);
  border-radius: 10px;
  padding: 13px 16px;
  margin-bottom: 14px;
  font-size: 0.9rem;
}
.benchmark-banner-top {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 4px;
}
.benchmark-banner h3 { margin: 0; font-size: 1rem; }
.benchmark-banner p { margin: 0; color: var(--text-muted); }
.meta-pills { display: flex; gap: 6px; flex-wrap: wrap; font-size: 0.77rem; }
.meta-pill {
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--bg-alt);
  color: var(--text-muted);
  border: 1px solid var(--border);
}

.chart-workspace { display: grid; grid-template-columns: minmax(0, 1fr) 330px; gap: 14px; align-items: stretch; }
.chart-card, .inspector-card, .table-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 12px;
  box-shadow: var(--shadow);
}
.chart-card { padding: 14px 16px 12px; display: flex; flex-direction: column; }
.chart-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 8px;
}
.legend { display: flex; gap: 12px; flex-wrap: wrap; font-size: 0.8rem; color: var(--text-muted); }
.legend-item { display: inline-flex; align-items: center; gap: 5px; }
.legend-dot { width: 10px; height: 10px; border-radius: 50%; display: inline-block; }
.chart-hint { font-size: 0.78rem; color: var(--text-soft); }
.svg-wrap { position: relative; width: 100%; min-height: 390px; }
#pareto-svg { width: 100%; height: 410px; display: block; overflow: visible; }
.grid-line { stroke: var(--border); stroke-dasharray: 2 3; pointer-events: none; }
.axis-line { stroke: var(--border-strong); pointer-events: none; }
.axis-text { fill: var(--text-soft); font-size: 11px; font-family: var(--font-mono); pointer-events: none; }
.axis-title { fill: var(--text-muted); font-size: 12px; font-weight: 600; pointer-events: none; }
.pareto-line { fill: none; stroke: var(--pareto); stroke-width: 2; stroke-dasharray: 6 4; opacity: 0.85; pointer-events: none; }
.ci-bar { stroke-width: 1.5; opacity: 0.45; pointer-events: none; }
.point-group { cursor: pointer; outline: none; }
.point-halo { fill: none; stroke: var(--pareto); stroke-width: 2; opacity: 0.85; }
.point-label { fill: var(--text); font-size: 11px; pointer-events: none; font-weight: 500; paint-order: stroke; stroke: var(--surface); stroke-width: 3.5px; stroke-linejoin: round; }
.point-group:focus-visible circle.point-core,
.point-group.selected circle.point-core { stroke: var(--text); stroke-width: 2.5; }

.tooltip {
  position: absolute;
  z-index: 25;
  pointer-events: none;
  max-width: 310px;
  background: var(--surface);
  color: var(--text);
  border: 1px solid var(--border-strong);
  border-radius: 10px;
  padding: 10px 12px;
  box-shadow: var(--shadow-lg);
  font-size: 0.82rem;
}
.tooltip-title { font-weight: 700; margin-bottom: 2px; }
.tooltip-sub { color: var(--text-soft); font-size: 0.77rem; margin-bottom: 6px; }
.tooltip-grid { display: grid; grid-template-columns: auto 1fr; gap: 3px 10px; font-variant-numeric: tabular-nums; }
.tooltip-grid dt { color: var(--text-soft); }
.tooltip-grid dd { margin: 0; font-family: var(--font-mono); text-align: right; }
.tooltip-call { margin-top: 6px; padding-top: 6px; border-top: 1px solid var(--border); color: var(--text-muted); font-size: 0.78rem; }

.inspector-card { padding: 16px; display: flex; flex-direction: column; }
.inspector-empty h3 { margin: 0 0 8px; font-size: 1rem; }
.inspector-empty p { margin: 0; color: var(--text-muted); font-size: 0.87rem; }
.insp-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; margin-bottom: 8px; }
.insp-head h3 { margin: 0; font-size: 1.02rem; }
.insp-model { font-size: 0.83rem; color: var(--text-soft); margin-bottom: 10px; }
.insp-metrics { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-bottom: 12px; }
.insp-stat {
  background: var(--bg-alt);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 8px 10px;
}
.insp-stat .k { font-size: 0.73rem; color: var(--text-soft); display: block; }
.insp-stat .v { font-family: var(--font-mono); font-size: 0.95rem; font-weight: 700; }
.insp-stat .ci { font-family: var(--font-mono); font-size: 0.73rem; color: var(--text-soft); display: block; }
.insp-note { font-size: 0.83rem; color: var(--text-muted); margin: 0 0 10px; }
.insp-caveats { margin: 0 0 12px; padding-left: 16px; font-size: 0.8rem; color: var(--text-soft); }
.insp-actions { margin-top: auto; display: flex; gap: 8px; flex-wrap: wrap; }

.caveat-box { margin: 12px 0 14px; font-size: 0.84rem; color: var(--text-muted); }
.caveat-box ul { margin: 4px 0 0; padding-left: 18px; }

.table-card { overflow: hidden; }
.table-head {
  padding: 12px 16px;
  border-bottom: 1px solid var(--border);
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.table-head h3 { margin: 0; font-size: 0.98rem; }
.table-scroll { overflow-x: auto; }
.data-table { width: 100%; border-collapse: collapse; font-size: 0.84rem; font-variant-numeric: tabular-nums; }
.data-table th, .data-table td { padding: 9px 12px; border-bottom: 1px solid var(--border); text-align: left; }
.data-table th {
  font-size: 0.76rem;
  text-transform: uppercase;
  letter-spacing: 0.03em;
  color: var(--text-soft);
  background: var(--bg-alt);
  cursor: pointer;
  white-space: nowrap;
  user-select: none;
}
.data-table th:hover { color: var(--text); }
.data-table th.num, .data-table td.num { text-align: right; font-family: var(--font-mono); white-space: nowrap; }
.data-table tbody tr { cursor: pointer; }
.data-table tbody tr:hover { background: var(--surface-hover); }
.data-table tbody tr.selected { background: var(--accent-soft); }
.pareto-badge {
  display: inline-block;
  font-size: 0.7rem;
  font-weight: 700;
  color: var(--keep-fg);
  background: var(--keep-bg);
  padding: 1px 6px;
  border-radius: 999px;
  margin-left: 4px;
  vertical-align: middle;
}

.recipes-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
.recipe-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 16px;
  box-shadow: var(--shadow);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.recipe-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; }
.recipe-head h3 { margin: 0; font-size: 1.05rem; }
.impact-pill {
  display: inline-block;
  font-size: 0.78rem;
  font-weight: 600;
  color: var(--keep-fg);
  background: var(--keep-bg);
  padding: 4px 9px;
  border-radius: 7px;
  line-height: 1.35;
}
.recipe-meta { margin: 0; font-size: 0.85rem; color: var(--text-muted); }
.snippet-box {
  border: 1px solid var(--border);
  border-radius: 8px;
  overflow: hidden;
  background: var(--bg);
}
.snippet-bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  background: var(--bg-alt);
  border-bottom: 1px solid var(--border);
  font-size: 0.76rem;
  color: var(--text-soft);
}
.snippet-pre {
  margin: 0;
  padding: 10px 12px;
  font-family: var(--font-mono);
  font-size: 0.77rem;
  line-height: 1.45;
  overflow-x: auto;
  max-height: 170px;
  white-space: pre-wrap;
  word-break: break-word;
}
.copy-btn, .btn-outline {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  border-radius: 6px;
  border: 1px solid var(--border-strong);
  background: var(--surface);
  color: var(--text);
  font-size: 0.78rem;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
}
.copy-btn:hover, .btn-outline:hover { background: var(--surface-hover); text-decoration: none; }
.copy-btn.copied { border-color: var(--pareto); color: var(--keep-fg); background: var(--keep-bg); }
.recipe-links { display: flex; gap: 14px; font-size: 0.83rem; font-weight: 500; margin-top: auto; }

.study-filters { display: flex; gap: 10px; flex-wrap: wrap; margin-bottom: 14px; }
.count-pill {
  font-family: var(--font-mono);
  font-size: 0.82rem;
  padding: 4px 10px;
  border-radius: 999px;
  background: var(--bg-alt);
  border: 1px solid var(--border);
  color: var(--text-muted);
}
.studies-list { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.study-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 14px 16px;
  box-shadow: var(--shadow);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.study-top { display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }
.study-date { font-family: var(--font-mono); font-size: 0.76rem; color: var(--text-soft); }
.badge-row { display: flex; gap: 6px; flex-wrap: wrap; }
.badge {
  font-size: 0.7rem;
  font-weight: 700;
  padding: 2px 7px;
  border-radius: 999px;
  letter-spacing: 0.02em;
  text-transform: uppercase;
}
.badge-keep { background: var(--keep-bg); color: var(--keep-fg); }
.badge-fix { background: var(--fix-bg); color: var(--fix-fg); }
.badge-cut { background: var(--cut-bg); color: var(--cut-fg); }
.badge-neutral { background: var(--neutral-bg); color: var(--neutral-fg); }
.study-title { margin: 0; font-size: 0.96rem; line-height: 1.35; }
.study-title a { color: var(--text); }
.study-title a:hover { color: var(--accent-text); }
.study-summary { margin: 0; font-size: 0.84rem; color: var(--text-muted); }
.study-foot { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; margin-top: auto; padding-top: 4px; font-size: 0.8rem; }

.footer { border-top: 1px solid var(--border); background: var(--bg-alt); padding: 34px 0 28px; font-size: 0.86rem; }
.footer-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 28px; margin-bottom: 24px; }
.footer h3 { margin: 0 0 10px; font-size: 0.98rem; }
.glossary-list, .disclosures-list { margin: 0; padding-left: 18px; color: var(--text-muted); display: flex; flex-direction: column; gap: 6px; }
.footer-note { margin: 0 0 10px; color: var(--text-muted); }
.footer-bar {
  border-top: 1px solid var(--border);
  padding-top: 16px;
  display: flex;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  color: var(--text-soft);
  font-size: 0.81rem;
}
.muted { color: var(--text-soft); font-size: 0.84rem; }

@media (max-width: 1024px) {
  .chart-workspace { grid-template-columns: 1fr; }
  .kpi-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .recipes-grid, .studies-list, .footer-grid { grid-template-columns: 1fr; }
}
@media (max-width: 640px) {
  .control-grid-2 { grid-template-columns: 1fr; }
  .kpi-strip { grid-template-columns: 1fr 1fr; }
  #pareto-svg { height: 340px; }
  .topnav { gap: 10px; font-size: 0.82rem; }
}
`;
}

function renderAppJs(): string {
  return `// harness-evals interactive Pareto scoreboard & study explorer (zero external dependencies)
(function () {
  'use strict';

  var PALETTE = {
    'Claude Code': '#2563eb',
    'Codex': '#059669',
    'OpenClaw': '#d97706',
    'Hermes Agent': '#7c3aed',
    'Pi': '#db2777',
    'QM': '#0891b2',
    'QM (Pi loop)': '#0891b2',
    'Gemini CLI': '#ea580c',
    'Grok Build': '#4f46e5',
    'Muse Code': '#65a30d',
  };
  var FALLBACK_COLORS = ['#2563eb', '#059669', '#d97706', '#7c3aed', '#db2777', '#0891b2', '#ea580c', '#4f46e5'];

  var state = {
    data: null,
    category: 'coding',
    benchmarkId: null,
    model: 'all',
    setup: 'all',
    showFrontier: true,
    showCi: true,
    logScale: false,
    selectedRowId: null,
    sortKey: 'usd_per_solved',
    sortDir: 1,
    studyQuery: '',
    studyCategory: 'all',
    studyGrade: 'all',
    studyVerdict: 'all',
  };

  function el(id) { return document.getElementById(id); }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtPct(v) { return (v * 100).toFixed(1) + '%'; }
  function fmtUsd(v, digits) {
    if (v === null || v === undefined || !isFinite(v)) return 'n/a';
    var d = digits !== undefined ? digits : (v < 0.1 ? 3 : 2);
    return '$' + v.toFixed(d);
  }
  function fmtCiPct(ci) { return ci ? '[' + fmtPct(ci[0]) + ', ' + fmtPct(ci[1]) + ']' : ''; }
  function fmtCiUsd(ci) { return ci ? '[' + fmtUsd(ci[0]) + ', ' + fmtUsd(ci[1]) + ']' : ''; }

  function shortModel(m) {
    var map = {
      'Claude Opus 5.5': 'Opus 5.5',
      'Claude Fable 5.2': 'Fable 5.2',
      'GPT-6 Astra': 'GPT-6 Astra',
      'GPT-6.1 Sol': 'Sol 6.1',
      'GPT-6.2 Sol': 'Sol 6.2',
      'Gemini 4 Carbon': 'Carbon',
      'Gemini 4 Hydrogen': 'Hydrogen',
      'DeepSeek V4.1 Flash 1017': 'DeepSeek V4.1',
      'Kimi K3.1 Pro': 'Kimi K3.1',
      'GLM 5.3 on Novita fp8 host': 'GLM 5.3',
      'Grok 4.7': 'Grok 4.7',
      'Muse Wonder': 'Muse Wonder',
      'particle-1': 'particle-1',
    };
    return map[m] || m;
  }

  function colorFor(harness) {
    if (PALETTE[harness]) return PALETTE[harness];
    var h = 0;
    for (var i = 0; i < harness.length; i++) h = (h * 31 + harness.charCodeAt(i)) >>> 0;
    return FALLBACK_COLORS[h % FALLBACK_COLORS.length];
  }

  function computePareto(rows) {
    var valid = rows.filter(function (r) {
      return typeof r.usd_per_solved === 'number' && isFinite(r.usd_per_solved) && r.usd_per_solved > 0 && isFinite(r.pass_rate);
    });
    var front = valid.filter(function (p) {
      return !valid.some(function (q) {
        return q.id !== p.id && q.usd_per_solved <= p.usd_per_solved && q.pass_rate >= p.pass_rate &&
          (q.usd_per_solved < p.usd_per_solved || q.pass_rate > p.pass_rate);
      });
    });
    front.sort(function (a, b) { return a.usd_per_solved - b.usd_per_solved || b.pass_rate - a.pass_rate; });
    return front;
  }

  function initTheme() {
    var btn = el('theme-toggle');
    var icon = el('theme-icon');
    function syncIcon() {
      var dark = document.documentElement.getAttribute('data-theme') === 'dark';
      icon.textContent = dark ? '☀' : '☾';
    }
    syncIcon();
    btn.addEventListener('click', function () {
      var cur = document.documentElement.getAttribute('data-theme');
      var next = cur === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      try { localStorage.setItem('he-theme', next); } catch (e) {}
      syncIcon();
    });
  }

  function currentBenchmark() {
    var list = state.data.benchmarks.filter(function (b) { return b.category === state.category; });
    var found = list.find(function (b) { return b.id === state.benchmarkId; });
    return found || list[0] || state.data.benchmarks[0];
  }

  function filteredRows(bench) {
    return bench.rows.filter(function (r) {
      if (state.model !== 'all' && r.model !== state.model) return false;
      if (state.setup !== 'all' && (r.harness + ' · ' + r.setup) !== state.setup && r.harness !== state.setup) return false;
      return true;
    });
  }

  function renderCategoryTabs() {
    var wrap = el('category-tabs');
    wrap.innerHTML = state.data.categories.map(function (c) {
      var active = c.id === state.category ? ' active' : '';
      return '<button type="button" role="tab" aria-selected="' + (c.id === state.category) + '" class="pill' + active + '" data-cat="' + escapeHtml(c.id) + '">' + escapeHtml(c.label) + '</button>';
    }).join('');
    wrap.querySelectorAll('button').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.category = btn.getAttribute('data-cat');
        var first = state.data.benchmarks.find(function (b) { return b.category === state.category; });
        state.benchmarkId = first ? first.id : null;
        state.model = 'all';
        state.setup = 'all';
        state.selectedRowId = null;
        renderAllBenchmarkViews();
      });
    });
  }

  function renderBenchmarkTabs() {
    var list = state.data.benchmarks.filter(function (b) { return b.category === state.category; });
    var bench = currentBenchmark();
    state.benchmarkId = bench.id;
    var wrap = el('benchmark-tabs');
    wrap.innerHTML = list.map(function (b) {
      var active = b.id === bench.id ? ' active' : '';
      return '<button type="button" role="tab" aria-selected="' + (b.id === bench.id) + '" class="pill' + active + '" data-bid="' + escapeHtml(b.id) + '">' + escapeHtml(b.short_title) + '</button>';
    }).join('');
    wrap.querySelectorAll('button').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.benchmarkId = btn.getAttribute('data-bid');
        state.model = 'all';
        state.setup = 'all';
        state.selectedRowId = null;
        renderAllBenchmarkViews();
      });
    });
  }

  function renderFilterSelects(bench) {
    var models = Array.from(new Set(bench.rows.map(function (r) { return r.model; })));
    var setups = Array.from(new Set(bench.rows.map(function (r) {
      return r.setup === 'Plain install' ? r.harness : (r.harness + ' · ' + r.setup);
    })));
    var mSel = el('model-filter');
    mSel.innerHTML = '<option value="all">All models (' + models.length + ')</option>' +
      models.map(function (m) { return '<option value="' + escapeHtml(m) + '">' + escapeHtml(m) + '</option>'; }).join('');
    mSel.value = models.includes(state.model) ? state.model : 'all';
    state.model = mSel.value;

    var sSel = el('setup-filter');
    sSel.innerHTML = '<option value="all">All setups (' + setups.length + ')</option>' +
      setups.map(function (s) { return '<option value="' + escapeHtml(s) + '">' + escapeHtml(s) + '</option>'; }).join('');
    sSel.value = setups.includes(state.setup) ? state.setup : 'all';
    state.setup = sSel.value;
  }

  function renderBannerAndCaveats(bench) {
    var reportUrl = state.data.repo_blob_base + bench.report;
    el('benchmark-banner').innerHTML =
      '<div class="benchmark-banner-top">' +
        '<h3>' + escapeHtml(bench.title) + '</h3>' +
        '<div class="meta-pills">' +
          '<span class="meta-pill">' + escapeHtml(bench.effort_label) + '</span>' +
          '<span class="meta-pill">' + escapeHtml(bench.split + (bench.public ? ' · public' : ' · sealed')) + '</span>' +
          '<a class="meta-pill" href="' + escapeHtml(reportUrl) + '" target="_blank" rel="noopener noreferrer">Full report ↗</a>' +
        '</div>' +
      '</div>' +
      '<p>' + escapeHtml(bench.lead) + '</p>';

    var cavs = bench.caveats.slice();
    if (bench.cant_run && bench.cant_run.length) {
      cavs.push('Could not run: ' + bench.cant_run.map(function (c) {
        return c.harness + ' on ' + c.model + ' (' + c.reason + ')';
      }).join('; ') + '.');
    }
    el('benchmark-caveats').innerHTML = cavs.length
      ? '<strong>Benchmark caveats:</strong><ul>' + cavs.map(function (c) { return '<li>' + escapeHtml(c) + '</li>'; }).join('') + '</ul>'
      : '';
  }

  function showTooltip(row, bench, isPareto, evt) {
    var tip = el('chart-tooltip');
    var wrap = el('pareto-chart-wrap');
    var rect = wrap.getBoundingClientRect();
    var secLine = row.secondary_metric
      ? '<dt>' + escapeHtml(row.secondary_metric.label) + '</dt><dd>' + fmtPct(row.secondary_metric.value) + ' ' + fmtCiPct(row.secondary_metric.ci95) + '</dd>'
      : '';
    var timeLine = row.wall_median_s !== null
      ? '<dt>Median time / try</dt><dd>' + row.wall_median_s.toFixed(1) + ' s</dd>'
      : '';
    tip.innerHTML =
      '<div class="tooltip-title">' + escapeHtml(row.harness) + (isPareto ? ' <span class="pareto-badge">Pareto</span>' : '') + '</div>' +
      '<div class="tooltip-sub">' + escapeHtml(row.model + ' · ' + row.setup) + '</div>' +
      '<dl class="tooltip-grid">' +
        '<dt>' + escapeHtml(bench.y_label) + '</dt><dd>' + fmtPct(row.pass_rate) + ' ' + fmtCiPct(row.pass_ci95) + '</dd>' +
        secLine +
        '<dt>Passes / scored</dt><dd>' + row.passes + ' / ' + row.scored + '</dd>' +
        '<dt>' + escapeHtml(bench.x_label) + '</dt><dd>' + fmtUsd(row.usd_per_solved) + (row.cost_corrected ? '‡' : '') + ' ' + fmtCiUsd(row.usd_per_solved_ci95) + '</dd>' +
        '<dt>Cost / trial</dt><dd>' + fmtUsd(row.usd_per_trial, 3) + '</dd>' +
        timeLine +
      '</dl>' +
      '<div class="tooltip-call">' + escapeHtml(row.call) + '</div>';
    tip.hidden = false;
    var x = evt.clientX - rect.left + 14;
    var y = evt.clientY - rect.top - 12;
    if (x + 315 > rect.width) x = Math.max(8, evt.clientX - rect.left - 320);
    if (y + tip.offsetHeight > rect.height) y = Math.max(8, rect.height - tip.offsetHeight - 8);
    if (y < 6) y = 6;
    tip.style.left = x + 'px';
    tip.style.top = y + 'px';
  }

  function hideTooltip() { el('chart-tooltip').hidden = true; }

  function renderInspector(bench, rows, paretoIds) {
    var empty = el('inspector-empty');
    var body = el('inspector-body');
    var row = rows.find(function (r) { return r.id === state.selectedRowId; });
    if (!row) {
      empty.hidden = false;
      body.hidden = true;
      return;
    }
    empty.hidden = true;
    body.hidden = false;
    var isPareto = paretoIds.has(row.id);
    var reportUrl = state.data.repo_blob_base + bench.report;
    var extra = [];
    if (row.cost_corrected && row.original_usd_per_solved !== null) {
      extra.push('‡ Inline corrected cost from trial records (originally published as ' + fmtUsd(row.original_usd_per_solved) + ').');
    }
    if (row.pass_guarded) {
      extra.push('§ Held out of rank 1 because pass rate trails the model leader on paired tasks.');
    }
    var allCavs = extra.concat(row.caveats || []);
    body.innerHTML =
      '<div class="insp-head">' +
        '<h3>' + escapeHtml(row.harness) + (isPareto ? '<span class="pareto-badge">Pareto</span>' : '') + '</h3>' +
        '<span class="meta-pill">' + escapeHtml(row.version) + '</span>' +
      '</div>' +
      '<div class="insp-model">' + escapeHtml(row.model + ' · ' + row.setup + ' · ' + row.effort) + '</div>' +
      '<div class="insp-metrics">' +
        '<div class="insp-stat"><span class="k">Pass rate</span><span class="v">' + fmtPct(row.pass_rate) + '</span><span class="ci">' + (fmtCiPct(row.pass_ci95) || (row.passes + ' / ' + row.scored)) + '</span></div>' +
        '<div class="insp-stat"><span class="k">Cost / solve</span><span class="v">' + fmtUsd(row.usd_per_solved) + (row.cost_corrected ? '‡' : '') + '</span><span class="ci">' + (fmtCiUsd(row.usd_per_solved_ci95) || (fmtUsd(row.usd_per_trial, 3) + ' / try')) + '</span></div>' +
        '<div class="insp-stat"><span class="k">Passes / scored</span><span class="v">' + row.passes + ' / ' + row.scored + '</span><span class="ci">' + (bench.has_ranks ? 'Ranks in README' : 'Unranked view') + '</span></div>' +
        '<div class="insp-stat"><span class="k">' + (row.secondary_metric ? escapeHtml(row.secondary_metric.label) : 'Median time') + '</span><span class="v">' +
          (row.secondary_metric ? fmtPct(row.secondary_metric.value) : (row.wall_median_s !== null ? row.wall_median_s.toFixed(1) + ' s' : 'n/a')) +
        '</span><span class="ci">' +
          (row.secondary_metric ? fmtCiPct(row.secondary_metric.ci95) : (row.vs_cheapest && row.vs_cheapest.ratio ? row.vs_cheapest.ratio.toFixed(2) + 'x cheapest' : (row.cheapest ? 'cheapest on model' : ''))) +
        '</span></div>' +
      '</div>' +
      '<p class="insp-note"><strong>Call:</strong> ' + escapeHtml(row.call) + '</p>' +
      (allCavs.length ? '<ul class="insp-caveats">' + allCavs.map(function (c) { return '<li>' + escapeHtml(c) + '</li>'; }).join('') + '</ul>' : '') +
      '<div class="insp-actions">' +
        '<a class="btn-outline" href="' + escapeHtml(reportUrl) + '" target="_blank" rel="noopener noreferrer">Open report ↗</a>' +
        '<button type="button" class="btn-outline" id="clear-insp">Clear</button>' +
      '</div>';
    el('clear-insp').addEventListener('click', function () {
      state.selectedRowId = null;
      renderChartAndTable(bench);
    });
  }

  function renderChart(bench, rows, pareto, paretoIds) {
    var svg = el('pareto-svg');
    var wrap = el('pareto-chart-wrap');
    var width = Math.max(320, Math.floor(wrap.clientWidth || 760));
    var height = width < 560 ? 340 : 410;
    svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);

    var plotted = rows.filter(function (r) {
      return typeof r.usd_per_solved === 'number' && isFinite(r.usd_per_solved) && r.usd_per_solved > 0;
    });

    var harnesses = Array.from(new Set(rows.map(function (r) { return r.harness; })));
    var visibleModels = new Set(rows.map(function (r) { return r.model; }));
    el('chart-legend').innerHTML = harnesses.map(function (h) {
      return '<span class="legend-item"><span class="legend-dot" style="background:' + colorFor(h) + '"></span>' + escapeHtml(h) + '</span>';
    }).join('');
    var hint = document.querySelector('.chart-hint');
    if (hint) {
      hint.textContent = visibleModels.size > 1
        ? 'Showing model-harness combinations across ' + visibleModels.size + ' models (select one model above to isolate harness effects)'
        : 'Fixed-model harness comparison (point-estimate Pareto line; hover or click for 95% intervals)';
    }

    if (!plotted.length) {
      svg.innerHTML = '<text x="' + (width / 2) + '" y="' + (height / 2) + '" text-anchor="middle" class="axis-title">No setups with positive solved cost match these filters.</text>';
      return;
    }

    var pad = { top: 24, right: 26, bottom: 48, left: 56 };
    var pw = width - pad.left - pad.right;
    var ph = height - pad.top - pad.bottom;

    var xs = plotted.map(function (r) { return r.usd_per_solved; });
    var ys = plotted.map(function (r) { return r.pass_rate; });
    if (state.showCi) {
      plotted.forEach(function (r) {
        if (r.usd_per_solved_ci95 && r.usd_per_solved_ci95[0] > 0) {
          xs.push(r.usd_per_solved_ci95[0], r.usd_per_solved_ci95[1]);
        }
        if (r.pass_ci95) ys.push(r.pass_ci95[0], r.pass_ci95[1]);
      });
    }

    var xMinRaw = Math.min.apply(null, xs);
    var xMaxRaw = Math.max.apply(null, xs);
    var yMinRaw = Math.min.apply(null, ys);
    var yMaxRaw = Math.max.apply(null, ys);

    var xMin, xMax, sx;
    if (state.logScale) {
      xMin = Math.max(0.01, xMinRaw * 0.82);
      xMax = Math.max(xMin * 1.5, xMaxRaw * 1.18);
      var lMin = Math.log10(xMin);
      var lMax = Math.log10(xMax);
      sx = function (v) { return pad.left + ((Math.log10(Math.max(xMin, v)) - lMin) / (lMax - lMin)) * pw; };
    } else {
      xMin = Math.max(0, xMinRaw - (xMaxRaw - xMinRaw) * 0.12);
      if (xMin < xMaxRaw * 0.12) xMin = 0;
      xMax = xMaxRaw + Math.max(0.05, (xMaxRaw - xMin) * 0.12);
      sx = function (v) { return pad.left + ((v - xMin) / (xMax - xMin)) * pw; };
    }

    var yMin = Math.max(0, Math.floor((yMinRaw - 0.06) * 10) / 10);
    var yMax = Math.min(1, Math.ceil((yMaxRaw + 0.05) * 10) / 10);
    if (yMax - yMin < 0.15) { yMin = Math.max(0, yMin - 0.1); yMax = Math.min(1, yMax + 0.1); }
    var sy = function (v) { return pad.top + ph - ((v - yMin) / (yMax - yMin)) * ph; };

    var parts = [];
    var ySteps = 5;
    for (var yi = 0; yi <= ySteps; yi++) {
      var yv = yMin + ((yMax - yMin) * yi) / ySteps;
      var py = sy(yv);
      parts.push('<line class="grid-line" x1="' + pad.left + '" x2="' + (pad.left + pw) + '" y1="' + py + '" y2="' + py + '" />');
      parts.push('<text class="axis-text" x="' + (pad.left - 8) + '" y="' + (py + 4) + '" text-anchor="end">' + Math.round(yv * 100) + '%</text>');
    }
    var xSteps = 5;
    var tickDigits = xMax < 0.5 ? 3 : 2;
    for (var xi = 0; xi <= xSteps; xi++) {
      var xv = state.logScale
        ? Math.pow(10, Math.log10(xMin) + ((Math.log10(xMax) - Math.log10(xMin)) * xi) / xSteps)
        : xMin + ((xMax - xMin) * xi) / xSteps;
      var px = sx(xv);
      parts.push('<line class="grid-line" x1="' + px + '" x2="' + px + '" y1="' + pad.top + '" y2="' + (pad.top + ph) + '" />');
      parts.push('<text class="axis-text" x="' + px + '" y="' + (pad.top + ph + 18) + '" text-anchor="middle">' + fmtUsd(xv, tickDigits) + '</text>');
    }

    parts.push('<line class="axis-line" x1="' + pad.left + '" x2="' + (pad.left + pw) + '" y1="' + (pad.top + ph) + '" y2="' + (pad.top + ph) + '" />');
    parts.push('<line class="axis-line" x1="' + pad.left + '" x2="' + pad.left + '" y1="' + pad.top + '" y2="' + (pad.top + ph) + '" />');
    parts.push('<text class="axis-title" x="' + (pad.left + pw / 2) + '" y="' + (height - 8) + '" text-anchor="middle">' + escapeHtml(bench.x_label + (state.logScale ? ' (log scale)' : '')) + '</text>');
    parts.push('<text class="axis-title" transform="rotate(-90)" x="' + (-(pad.top + ph / 2)) + '" y="16" text-anchor="middle">' + escapeHtml(bench.y_label) + '</text>');
    parts.push('<text class="axis-text" x="' + (pad.left + 8) + '" y="' + (pad.top + 14) + '" text-anchor="start">↖ Better (cheaper &amp; higher pass)</text>');

    if (state.showFrontier && pareto.length > 1) {
      var poly = pareto.map(function (r) { return sx(r.usd_per_solved).toFixed(1) + ',' + sy(r.pass_rate).toFixed(1); }).join(' ');
      parts.push('<polyline class="pareto-line" points="' + poly + '" />');
    }

    if (state.showCi) {
      plotted.forEach(function (r) {
        var col = colorFor(r.harness);
        var cx = sx(r.usd_per_solved);
        var cy = sy(r.pass_rate);
        if (r.usd_per_solved_ci95 && r.usd_per_solved_ci95[0] > 0) {
          parts.push('<line class="ci-bar" stroke="' + col + '" x1="' + sx(r.usd_per_solved_ci95[0]) + '" x2="' + sx(r.usd_per_solved_ci95[1]) + '" y1="' + cy + '" y2="' + cy + '" />');
        }
        if (r.pass_ci95) {
          parts.push('<line class="ci-bar" stroke="' + col + '" x1="' + cx + '" x2="' + cx + '" y1="' + sy(r.pass_ci95[0]) + '" y2="' + sy(r.pass_ci95[1]) + '" />');
        }
      });
    }

    function shortSetup(setup) {
      return String(setup || '')
        .replace(/^Plain notes \\(.*\\)$/, 'Plain notes')
        .replace(/^gbrain v[0-9.]+\\b.*$/, 'gbrain')
        .replace(/^gstack installed \\(no trigger\\)$/, 'gstack (no trigger)')
        .replace(/^gstack triggered\\b.*$/, 'gstack (triggered)');
    }
    var showLabels = plotted.length <= 10;
    var placedLabels = [];
    var labelParts = [];
    var orderedPoints = plotted.slice().sort(function (a, b) {
      return sy(a.pass_rate) - sy(b.pass_rate) || sx(a.usd_per_solved) - sx(b.usd_per_solved);
    });
    orderedPoints.forEach(function (r) {
      var cx = sx(r.usd_per_solved);
      var cy = sy(r.pass_rate);
      var col = colorFor(r.harness);
      var isP = paretoIds.has(r.id);
      var isSel = r.id === state.selectedRowId;
      var wantLabel = showLabels || isP || isSel;
      if (wantLabel) {
        var labelText = r.setup === 'Plain install'
          ? (r.harness + (state.model === 'all' ? ' (' + shortModel(r.model) + ')' : ''))
          : (r.harness + ' · ' + shortSetup(r.setup));
        if (labelText.length > 34) labelText = labelText.slice(0, 32) + '...';
        var estW = labelText.length * 6.4;
        var anchor = 'start';
        var lx = cx + 11;
        var ly = cy + 4;
        if (isP && !showLabels) {
          // Place Pareto frontier labels above the frontier envelope where no points sit.
          lx = cx;
          ly = Math.max(pad.top + 26, cy - 14);
          if (cx - estW / 2 < pad.left + 4) { anchor = 'start'; lx = Math.max(pad.left + 4, cx - 4); }
          else if (cx + estW / 2 > pad.left + pw - 4) { anchor = 'end'; lx = Math.min(pad.left + pw - 4, cx + 4); }
          else { anchor = 'middle'; }
        } else if (cx + 11 + estW > pad.left + pw - 4) {
          anchor = 'end';
          lx = cx - 11;
        }
        var boxLeft = anchor === 'start' ? lx : (anchor === 'end' ? lx - estW : lx - estW / 2);
        var boxRight = boxLeft + estW;
        for (var tries = 0; tries < 8; tries++) {
          var hit = placedLabels.some(function (prev) {
            return !(boxRight + 6 < prev.left || boxLeft - 6 > prev.right) && Math.abs(prev.y - ly) < 16;
          });
          if (!hit) break;
          ly += (isP && !showLabels ? -16 : 16);
          if (ly < pad.top + 16) ly = cy + 18 + tries * 14;
          if (ly > pad.top + ph - 6) ly = Math.max(pad.top + 16, cy - 14 - tries * 14);
        }
        placedLabels.push({ left: boxLeft, right: boxRight, y: ly });
        var anchorAttr = anchor === 'start' ? '' : ' text-anchor="' + anchor + '"';
        labelParts.push('<text class="point-label" style="pointer-events:none" x="' + lx.toFixed(1) + '" y="' + ly.toFixed(1) + '"' + anchorAttr + '>' + escapeHtml(labelText) + '</text>');
      }
      parts.push(
        '<g class="point-group' + (isSel ? ' selected' : '') + '" data-rid="' + escapeHtml(r.id) + '" tabindex="0" role="button" aria-label="' + escapeHtml(r.harness + ' ' + r.model + ' ' + fmtPct(r.pass_rate) + ' at ' + fmtUsd(r.usd_per_solved)) + '">' +
          '<circle class="point-hit" cx="' + cx + '" cy="' + cy + '" r="13" fill="transparent" />' +
          (isP ? '<circle class="point-halo" cx="' + cx + '" cy="' + cy + '" r="10" />' : '') +
          '<circle class="point-core" cx="' + cx + '" cy="' + cy + '" r="' + (isSel ? 7.5 : 6) + '" fill="' + col + '" stroke="#ffffff" stroke-width="1.5" />' +
        '</g>'
      );
    });
    parts.push.apply(parts, labelParts);

    svg.innerHTML = parts.join('');
    var rowById = new Map(plotted.map(function (r) { return [r.id, r]; }));
    svg.querySelectorAll('.point-group').forEach(function (g) {
      var rid = g.getAttribute('data-rid');
      var row = rowById.get(rid);
      if (!row) return;
      g.addEventListener('mouseenter', function (ev) { showTooltip(row, bench, paretoIds.has(rid), ev); });
      g.addEventListener('mousemove', function (ev) { showTooltip(row, bench, paretoIds.has(rid), ev); });
      g.addEventListener('mouseleave', hideTooltip);
      g.addEventListener('click', function () {
        state.selectedRowId = state.selectedRowId === rid ? null : rid;
        renderChartAndTable(bench);
      });
      g.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          state.selectedRowId = state.selectedRowId === rid ? null : rid;
          renderChartAndTable(bench);
        }
      });
    });
  }

  function renderTable(bench, rows, paretoIds) {
    var sorted = rows.slice().sort(function (a, b) {
      var k = state.sortKey;
      var va = a[k];
      var vb = b[k];
      var aNil = va === null || va === undefined;
      var bNil = vb === null || vb === undefined;
      if (aNil && bNil) return 0;
      if (aNil) return 1;
      if (bNil) return -1;
      if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * state.sortDir;
      return String(va).localeCompare(String(vb)) * state.sortDir;
    });
    el('table-count').textContent = sorted.length + ' setup' + (sorted.length === 1 ? '' : 's') + ' (' + paretoIds.size + ' on Pareto frontier)';
    var tbody = el('benchmark-tbody');
    tbody.innerHTML = sorted.map(function (r) {
      var isP = paretoIds.has(r.id);
      var isSel = r.id === state.selectedRowId;
      return '<tr data-rid="' + escapeHtml(r.id) + '" class="' + (isSel ? 'selected' : '') + '">' +
        '<td><span class="legend-dot" style="background:' + colorFor(r.harness) + ';margin-right:6px;"></span><strong>' + escapeHtml(r.harness) + '</strong>' + (isP ? '<span class="pareto-badge">Pareto</span>' : '') + '</td>' +
        '<td>' + escapeHtml(r.model) + '</td>' +
        '<td>' + escapeHtml(r.setup) + '</td>' +
        '<td class="num">' + fmtPct(r.pass_rate) + (r.pass_ci95 ? ' <span class="muted">' + fmtCiPct(r.pass_ci95) + '</span>' : '') + '</td>' +
        '<td class="num">' + r.passes + ' / ' + r.scored + '</td>' +
        '<td class="num">' + (r.usd_per_solved !== null ? fmtUsd(r.usd_per_solved) + (r.cost_corrected ? '‡' : '') : 'no solves') + (r.usd_per_solved_ci95 ? ' <span class="muted">' + fmtCiUsd(r.usd_per_solved_ci95) + '</span>' : '') + '</td>' +
        '<td class="num">' + fmtUsd(r.usd_per_trial, 3) + '</td>' +
        '<td class="num">' + (r.wall_median_s !== null ? r.wall_median_s.toFixed(1) + ' s' : 'n/a') + '</td>' +
        '<td>' + escapeHtml(r.call) + '</td>' +
      '</tr>';
    }).join('');
    tbody.querySelectorAll('tr').forEach(function (tr) {
      tr.addEventListener('click', function () {
        var rid = tr.getAttribute('data-rid');
        state.selectedRowId = state.selectedRowId === rid ? null : rid;
        renderChartAndTable(bench);
      });
    });
  }

  function renderChartAndTable(bench, autoPick) {
    var rows = filteredRows(bench);
    var pareto = computePareto(rows);
    var paretoIds = new Set(pareto.map(function (r) { return r.id; }));
    if (state.selectedRowId && !rows.some(function (r) { return r.id === state.selectedRowId; })) {
      state.selectedRowId = null;
    }
    if (autoPick && !state.selectedRowId && bench.has_ranks && pareto.length) {
      state.selectedRowId = pareto[pareto.length - 1].id;
    }
    renderChart(bench, rows, pareto, paretoIds);
    renderInspector(bench, rows, paretoIds);
    renderTable(bench, rows, paretoIds);
  }

  function renderAllBenchmarkViews() {
    var bench = currentBenchmark();
    var validCosts = bench.rows
      .map(function (r) { return r.usd_per_solved; })
      .filter(function (v) { return typeof v === 'number' && isFinite(v) && v > 0; });
    var spread = validCosts.length >= 2 ? (Math.max.apply(null, validCosts) / Math.min.apply(null, validCosts)) : 1;
    state.logScale = spread > 12;
    el('toggle-log').checked = state.logScale;
    renderCategoryTabs();
    renderBenchmarkTabs();
    renderFilterSelects(bench);
    renderBannerAndCaveats(bench);
    renderChartAndTable(bench, true);
  }

  function copyText(text, btn) {
    function flash(label, ok) {
      var prev = btn.textContent;
      btn.textContent = label;
      if (ok) btn.classList.add('copied');
      setTimeout(function () {
        btn.textContent = prev;
        btn.classList.remove('copied');
      }, 1600);
    }
    function done() { flash('Copied!', true); }
    function fail() { flash('Copy failed', false); }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text, done, fail); });
    } else {
      fallbackCopy(text, done, fail);
    }
  }

  function fallbackCopy(text, onOk, onFail) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    var ok = false;
    try { ok = Boolean(document.execCommand('copy')); } catch (e) { ok = false; }
    document.body.removeChild(ta);
    if (ok) onOk(); else onFail();
  }

  function renderRecipes() {
    var grid = el('recipes-grid');
    grid.innerHTML = state.data.recipes.map(function (r, idx) {
      return '<article class="recipe-card">' +
        '<div class="recipe-head">' +
          '<h3>' + escapeHtml(r.title) + '</h3>' +
          '<span class="meta-pill">' + escapeHtml(r.category) + '</span>' +
        '</div>' +
        '<div class="impact-pill">' + escapeHtml(r.impact) + '</div>' +
        '<p class="recipe-meta"><strong>When to use:</strong> ' + escapeHtml(r.when_to_use) + ' <strong>Caveat:</strong> ' + escapeHtml(r.caveat) + '</p>' +
        '<div class="snippet-box">' +
          '<div class="snippet-bar"><span>' + escapeHtml(r.snippet_label) + '</span><div class="copy-actions">' +
            '<button type="button" class="copy-btn" data-recipe-idx="' + idx + '" data-variant="primary">' + (r.alt_snippet ? 'Copy CLAUDE.md' : 'Copy snippet') + '</button>' +
            (r.alt_snippet ? '<button type="button" class="copy-btn" data-recipe-idx="' + idx + '" data-variant="alt">Copy AGENTS.md</button>' : '') +
          '</div></div>' +
          '<pre class="snippet-pre">' + escapeHtml(r.snippet) + (r.alt_snippet ? '\\n\\n# ' + escapeHtml(r.alt_snippet_label || 'Alternate') + ':\\n' + escapeHtml(r.alt_snippet) : '') + '</pre>' +
        '</div>' +
        '<div class="recipe-links">' +
          '<a href="' + escapeHtml(state.data.repo_blob_base + r.recipe_path) + '" target="_blank" rel="noopener noreferrer">Full recipe ↗</a>' +
          '<a href="' + escapeHtml(state.data.repo_blob_base + r.report_path) + '" target="_blank" rel="noopener noreferrer">Source report ↗</a>' +
        '</div>' +
      '</article>';
    }).join('');
    grid.querySelectorAll('.copy-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var idx = Number(btn.getAttribute('data-recipe-idx'));
        var variant = btn.getAttribute('data-variant');
        var rec = state.data.recipes[idx];
        if (rec) copyText(variant === 'alt' && rec.alt_snippet ? rec.alt_snippet : rec.snippet, btn);
      });
    });
  }

  function verdictBadge(v) {
    if (v === 'KEEP') return '<span class="badge badge-keep">KEEP</span>';
    if (v === 'FIX-METHOD') return '<span class="badge badge-fix">FIX-METHOD</span>';
    if (v === 'CUT-CANDIDATE') return '<span class="badge badge-cut">CUT-CANDIDATE</span>';
    if (v === 'INCONCLUSIVE') return '<span class="badge badge-fix">INCONCLUSIVE</span>';
    return '<span class="badge badge-neutral">Descriptive</span>';
  }

  function renderStudies() {
    var q = state.studyQuery.trim().toLowerCase();
    var hits = state.data.studies.filter(function (s) {
      if (state.studyCategory !== 'all' && s.category !== state.studyCategory) return false;
      if (state.studyGrade !== 'all' && s.grade !== state.studyGrade) return false;
      if (state.studyVerdict === 'none' && s.verdict !== null) return false;
      if (state.studyVerdict !== 'all' && state.studyVerdict !== 'none' && s.verdict !== state.studyVerdict) return false;
      if (q) {
        var hay = (s.folder + ' ' + s.title + ' ' + s.question + ' ' + s.summary + ' ' + (s.verdict || '')).toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    });
    el('studies-count').textContent = hits.length + ' of ' + state.data.studies.length + ' studies';
    var list = el('studies-list');
    if (!hits.length) {
      list.innerHTML = '<p class="muted">No studies match these filters.</p>';
      return;
    }
    list.innerHTML = hits.map(function (s) {
      var repUrl = state.data.repo_blob_base + s.report;
      var reproLink = s.reproduce
        ? '<a href="' + escapeHtml(state.data.repo_blob_base + s.reproduce) + '" target="_blank" rel="noopener noreferrer">Reproduce ↗</a>'
        : '';
      var sup = s.superseded_by ? '<span class="muted">Superseded by <code>' + escapeHtml(s.superseded_by) + '</code></span>' : '';
      return '<article class="study-card">' +
        '<div class="study-top">' +
          '<span class="study-date">' + escapeHtml(s.date + ' · ' + s.folder) + '</span>' +
          '<div class="badge-row">' +
            '<span class="badge badge-neutral">' + escapeHtml(s.grade) + '</span>' +
            '<span class="badge badge-neutral">' + escapeHtml(s.category) + '</span>' +
            verdictBadge(s.verdict) +
          '</div>' +
        '</div>' +
        '<h3 class="study-title"><a href="' + escapeHtml(repUrl) + '" target="_blank" rel="noopener noreferrer">' + escapeHtml(s.question) + '</a></h3>' +
        '<p class="study-summary">' + escapeHtml(s.summary) + '</p>' +
        '<div class="study-foot">' +
          '<a href="' + escapeHtml(repUrl) + '" target="_blank" rel="noopener noreferrer">Read report ↗</a>' +
          reproLink +
          sup +
        '</div>' +
      '</article>';
    }).join('');
  }

  function renderDisclosures() {
    el('disclosures-list').innerHTML = state.data.disclosures.map(function (line) {
      return '<li>' + escapeHtml(line) + '</li>';
    }).join('');
  }

  function bindControls() {
    el('model-filter').addEventListener('change', function (e) {
      if (!state.data) return;
      state.model = e.target.value;
      renderChartAndTable(currentBenchmark());
    });
    el('setup-filter').addEventListener('change', function (e) {
      if (!state.data) return;
      state.setup = e.target.value;
      renderChartAndTable(currentBenchmark());
    });
    el('toggle-frontier').addEventListener('change', function (e) {
      if (!state.data) return;
      state.showFrontier = e.target.checked;
      renderChartAndTable(currentBenchmark());
    });
    el('toggle-ci').addEventListener('change', function (e) {
      if (!state.data) return;
      state.showCi = e.target.checked;
      renderChartAndTable(currentBenchmark());
    });
    el('toggle-log').addEventListener('change', function (e) {
      if (!state.data) return;
      state.logScale = e.target.checked;
      renderChartAndTable(currentBenchmark());
    });
    document.querySelectorAll('#benchmark-table th[data-sort]').forEach(function (th) {
      th.addEventListener('click', function () {
        if (!state.data) return;
        var key = th.getAttribute('data-sort');
        if (state.sortKey === key) state.sortDir *= -1;
        else { state.sortKey = key; state.sortDir = key === 'pass_rate' ? -1 : 1; }
        renderChartAndTable(currentBenchmark());
      });
    });
    el('study-search').addEventListener('input', function (e) {
      if (!state.data) return;
      state.studyQuery = e.target.value;
      renderStudies();
    });
    el('study-category').addEventListener('change', function (e) {
      if (!state.data) return;
      state.studyCategory = e.target.value;
      renderStudies();
    });
    el('study-grade').addEventListener('change', function (e) {
      if (!state.data) return;
      state.studyGrade = e.target.value;
      renderStudies();
    });
    el('study-verdict').addEventListener('change', function (e) {
      if (!state.data) return;
      state.studyVerdict = e.target.value;
      renderStudies();
    });
    var resizeTimer = null;
    window.addEventListener('resize', function () {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () {
        if (state.data) renderChartAndTable(currentBenchmark());
      }, 120);
    });
  }

  initTheme();
  bindControls();

  fetch('./data.json')
    .then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status + ' loading data.json');
      return r.json();
    })
    .then(function (data) {
      state.data = data;
      el('model-filter').disabled = false;
      el('setup-filter').disabled = false;
      renderAllBenchmarkViews();
      renderRecipes();
      renderStudies();
      renderDisclosures();
    })
    .catch(function (err) {
      el('benchmark-banner').innerHTML = '<strong>Could not load scoreboard data:</strong> ' + escapeHtml(err.message);
    });
})();
`;
}

export function buildSiteFiles(root: string): Record<string, string> {
  const data = buildSiteData(root);
  return {
    'data.json': JSON.stringify(data, null, 2) + '\n',
    'index.html': renderIndexHtml(data),
    'styles.css': renderStylesCss(),
    'app.js': renderAppJs(),
  };
}

function listRelativeEntries(dir: string, prefix = ''): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const ent of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const rel = prefix ? `${prefix}/${ent.name}` : ent.name;
    if (ent.isDirectory()) {
      const sub = listRelativeEntries(join(dir, ent.name), rel);
      out.push(...(sub.length ? sub : [`${rel}/`]));
    } else {
      out.push(rel);
    }
  }
  return out;
}

export function checkOrWriteSite(root: string, outDir: string, checkOnly: boolean): { ok: boolean; drifted: string[] } {
  const files = buildSiteFiles(root);
  const expected = new Set(Object.keys(files));
  const drifted: string[] = [];
  for (const [name, content] of Object.entries(files)) {
    const target = join(outDir, name);
    const cur = existsSync(target) ? readFileSync(target, 'utf8') : null;
    if (cur !== content) {
      drifted.push(name);
      if (!checkOnly) {
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, content, 'utf8');
      }
    }
  }
  for (const rel of listRelativeEntries(outDir)) {
    if (!expected.has(rel)) {
      drifted.push(`unexpected:${rel}`);
    }
  }
  return { ok: drifted.length === 0, drifted };
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const check = argv.includes('--check');
  const outIdx = argv.indexOf('--out');
  const root = resolve(import.meta.dir, '../..');
  const outDir = outIdx >= 0 && argv[outIdx + 1] ? resolve(argv[outIdx + 1]!) : join(root, 'docs/site');

  const res = checkOrWriteSite(root, outDir, check);
  if (check) {
    if (!res.ok) {
      console.error('scoreboard-site: out of date (' + res.drifted.join(', ') + '); run bun scripts/scoreboard/build-site.ts');
      process.exit(1);
    }
    console.log('scoreboard-site: up to date');
  } else {
    console.log('scoreboard-site: wrote ' + Object.keys(buildSiteFiles(root)).join(', ') + ' to ' + outDir);
  }
}
