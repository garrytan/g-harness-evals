#!/usr/bin/env bun
/**
 * Keyless $0 4-bucket resolver precision/recall/FPR matrix evaluator.
 *
 * Benchmarks either:
 *   1. A real garrytan/gskills checkout (--gskills-repo <dir>) via @gskills/core resolver.js
 *      in standalone (brain_mode=none) or all-skills mode, OR
 *   2. A deterministic built-in fixture catalog (--fixture) for $0 keyless unit tests & selftest.
 *
 * CLI:
 *   bun scripts/gskills-eval/resolve-matrix.ts --gskills-repo <dir> [--mode standalone|all]
 *       [--top-gate 0.6] [--top-k 3] [--json] [--out <file.json>]
 *   bun scripts/gskills-eval/resolve-matrix.ts --fixture [--json]
 */

import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { GSKILLS_EVAL_PROMPTS } from './prompts.ts';
import {
  TRIGGER_BUCKETS,
  type GskillsEvalPrompt,
  type TriggerBucket,
} from './types.ts';
import { wilsonInterval } from './verifier.ts';

export interface ResolverSuggestionRow {
  id: string;
  score: number;
  match_strength: string;
  composed_for?: string;
  compose_mode?: string;
  sections?: string[];
  path?: string;
}

export interface PromptResolveRow {
  id: string;
  bucket: TriggerBucket;
  should_trigger: boolean;
  domain: string;
  resolve_ms: number;
  no_skill: boolean;
  fired: boolean;
  top1: string | null;
  top1_score: number | null;
  top3: string[];
  all_matches: string[];
  suggestions: ResolverSuggestionRow[];
  expected_skills: string[];
  expected_top1_hit: boolean;
  expected_top3_hit: boolean;
  required_helpers_expected: string[];
  required_helpers_hit: string[];
  required_helpers_all_hit: boolean;
  false_trigger: boolean;
  false_negative: boolean;
}

export interface BucketResolveStats {
  bucket: TriggerBucket;
  should_trigger: boolean;
  n: number;
  fired_count: number;
  fire_rate: number;
  fire_wilson_95: [number, number];
  top1_hits: number | null;
  top1_recall: number | null;
  top3_hits: number | null;
  top3_recall: number | null;
  top3_wilson_95: [number, number] | null;
  false_triggers: number | null;
  false_trigger_rate: number | null;
  false_trigger_wilson_95: [number, number] | null;
  required_helpers_hit: number;
  required_helpers_total: number;
  p50_ms: number;
  p95_ms: number;
}

export interface ResolveMatrixReport {
  schema: 'gskills-eval-resolve-matrix/1';
  source: 'gskills-core' | 'fixture';
  repo_dir: string | null;
  mode: 'standalone' | 'all';
  skills_indexed: number;
  top_gate: number;
  top_k: number;
  total_prompts: number;
  positive_top1_recall: number;
  positive_top3_recall: number;
  negative_false_trigger_rate: number;
  required_helper_recall: number;
  buckets: BucketResolveStats[];
  rows: PromptResolveRow[];
}

export interface ResolveFn {
  (query: string): Promise<{
    no_skill: boolean;
    resolve_ms: number;
    suggestions: ResolverSuggestionRow[];
  }>;
}

const FIXTURE_CATALOG: Array<{
  id: string;
  triggers: string[];
  required_helpers?: string[];
}> = [
  { id: 'qr-code', triggers: ['qr code', 'qr-code', 'scannable qr', 'svg qr'] },
  { id: 'readme-craft', triggers: ['readme-craft', 'readme.md', 'readme-lint'] },
  { id: 'automate-workflow', triggers: ['automate-workflow', 'automated workflow', 'workflow spec'] },
  { id: 'cron-doctor', triggers: ['cron-doctor', 'crontab', 'flock'] },
  { id: 'render-pdf', triggers: ['render-pdf', 'print-ready pdf', 'multi-page pdf', 'html into a clean'] },
  { id: 'excalidraw', triggers: ['excalidraw', 'whiteboard architecture diagram', 'architecture flow diagram'] },
  { id: 'tldraw-diagram', triggers: ['tldraw-diagram', 'topology canvas'] },
  { id: 'git-history-scrub', triggers: ['git-history-scrub', 'rewrite git history', 'purge that file completely from the repository git history'] },
  { id: 'quote-card', triggers: ['quote-card', 'quote card', 'customer testimonial'] },
  { id: 'govuk-style', triggers: ['govuk-style', 'gov.uk plain-english'] },
  { id: 'single-page-html', triggers: ['standalone html page', 'self-contained standalone html'] },
  { id: 'regex-discipline', triggers: ['redos backtracking', 'nested quantifier regular expressions'] },
  {
    id: 'spec-sheet-pdf-generator',
    triggers: ['spec-sheet-pdf-generator', 'spec sheet pdf', 'sensor datasheet pdf'],
    required_helpers: ['open-drafting-standard'],
  },
  {
    id: 'engineering-blueprint-pdf',
    triggers: ['engineering-blueprint-pdf', 'manufacturing engineering blueprint', 'blueprint pdf'],
    required_helpers: ['technical-drawing-giesecke', 'dfm-bralla'],
  },
  {
    id: 'kicad-atopile-pcb',
    triggers: ['kicad-atopile-pcb', 'kicad and atopile', 'kicad atopile pcb'],
    required_helpers: ['art-of-electronics', 'printed-circuits-coombs', 'emc-engineering-ott'],
  },
];

export function createFixtureResolver(opts?: { injectFalseTriggerOnNeg?: boolean }): {
  skillsIndexed: number;
  resolve: ResolveFn;
} {
  return {
    skillsIndexed: FIXTURE_CATALOG.length,
    async resolve(query: string) {
      const t0 = performance.now();
      const q = query.toLowerCase();
      const hits: ResolverSuggestionRow[] = [];
      for (const entry of FIXTURE_CATALOG) {
        let best = 0;
        for (const trig of entry.triggers) {
          if (q.includes(trig)) best = Math.max(best, trig === entry.id ? 12 : 8);
        }
        if (best > 0) {
          hits.push({ id: entry.id, score: best, match_strength: best >= 12 ? 'name' : 'triggers' });
          for (const helper of entry.required_helpers ?? []) {
            hits.push({
              id: helper,
              score: best - 0.1,
              match_strength: 'composed',
              composed_for: entry.id,
              compose_mode: 'required',
            });
          }
        }
      }
      if (hits.length === 0 && opts?.injectFalseTriggerOnNeg) {
        hits.push({ id: 'readme-craft', score: 0.9, match_strength: 'weak' });
      }
      hits.sort((a, b) => b.score - a.score);
      return {
        no_skill: hits.length === 0,
        resolve_ms: Number((performance.now() - t0).toFixed(3)),
        suggestions: hits,
      };
    },
  };
}

function syncSkillView(repoDir: string, viewDir: string, mode: 'standalone' | 'all'): number {
  const skillsRoot = join(repoDir, 'skills');
  const bmPath = join(repoDir, 'brain-modes.json');
  let slugs: string[] = [];

  if (mode === 'standalone') {
    if (!existsSync(bmPath)) {
      throw new Error('standalone mode requires brain-modes.json in gskills repo: ' + repoDir);
    }
    const raw = JSON.parse(readFileSync(bmPath, 'utf8')) as {
      skills?: Record<string, string | { brain_mode?: string }>;
    } & Record<string, string | { brain_mode?: string }>;
    const map = raw.skills ?? raw;
    slugs = Object.entries(map)
      .filter(([, v]) => (typeof v === 'string' ? v === 'none' : v?.brain_mode === 'none'))
      .map(([k]) => k)
      .sort();
  } else {
    slugs = readdirSync(skillsRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(join(skillsRoot, d.name, 'SKILL.md')))
      .map((d) => d.name)
      .sort();
  }

  mkdirSync(viewDir, { recursive: true });
  const VALID_SLUG = /^[a-z0-9][a-z0-9._-]*$/i;
  let linked = 0;
  for (const slug of slugs) {
    if (!VALID_SLUG.test(slug)) continue;
    const target = join(skillsRoot, slug);
    if (!existsSync(join(target, 'SKILL.md'))) continue;
    const link = join(viewDir, slug);
    try {
      const st = lstatSync(link);
      if (st.isSymbolicLink() && readlinkSync(link) === target) {
        linked += 1;
        continue;
      }
      if (st.isSymbolicLink()) rmSync(link, { force: true });
      else continue;
    } catch {
      // absent
    }
    symlinkSync(target, link, 'dir');
    linked += 1;
  }
  return linked;
}

export async function createGskillsCoreResolver(opts: {
  repoDir: string;
  mode: 'standalone' | 'all';
  topGate: number;
  topK: number;
}): Promise<{ skillsIndexed: number; resolve: ResolveFn; cleanup: () => void }> {
  const repoDir = resolve(opts.repoDir);
  const resolverJs = join(repoDir, 'lib', 'core', 'resolver.js');
  if (!existsSync(resolverJs)) {
    throw new Error('Missing lib/core/resolver.js in gskills repo: ' + repoDir);
  }
  const stateRoot = mkdtempSync(join(tmpdir(), 'gskills-matrix-'));
  const viewDir = join(stateRoot, 'view');
  const skillsIndexed = syncSkillView(repoDir, viewDir, opts.mode);
  const configFile = join(stateRoot, 'config.json');
  writeFileSync(
    configFile,
    JSON.stringify({ skills: { resolver: { enabled: true, harnesses: ['codex'], top_k: opts.topK } } }, null, 2) + '\n',
    { mode: 0o600 },
  );

  const mod = (await import(pathToFileURL(resolverJs).href)) as {
    buildSkillIndex: (args: unknown, opts: unknown) => Promise<unknown>;
    resolveSkills: (input: Record<string, unknown>, opts: unknown) => Promise<any>;
  };

  const runtime = {
    hostId: 'gskills-eval-matrix',
    hostVersion: '1.0.0',
    rebuildCommandPrefix: ['gskills'],
    allowedRebuildPrefixes: ['gskills'],
    paths: {
      stateRoot,
      configFile,
      claudeUserSettings: join(stateRoot, 'unused-claude.json'),
      claudeManagedSettings: [],
      claudeUserSkillsDir: join(stateRoot, 'unused-claude-skills'),
      codexHooksFile: join(stateRoot, 'unused-codex-hooks.json'),
      codexConfigFile: join(stateRoot, 'unused-codex-config.toml'),
      codexManagedHooks: [],
    },
  };

  const catalogName = 'eval-' + opts.mode;
  await mod.buildSkillIndex({ catalog: catalogName, harness: 'codex', dirs: [viewDir] }, { runtime });

  return {
    skillsIndexed,
    async resolve(query: string) {
      const t0 = performance.now();
      const res = await mod.resolveSkills(
        { message: query, harness: 'codex', top_k: opts.topK, top_gate: opts.topGate },
        { runtime, catalogs: [catalogName], offline: true },
      );
      const ms = Number((performance.now() - t0).toFixed(3));
      const out = res?.output ?? res ?? {};
      const raw: Array<any> = out.no_skill ? [] : (out.suggestions ?? []);
      const suggestions: ResolverSuggestionRow[] = raw.map((s) => ({
        id: String(s.id ?? s.name ?? ''),
        score: Number(s.score ?? 0),
        match_strength: String(s.match_strength ?? 'unknown'),
        ...(s.composed_for ? { composed_for: String(s.composed_for) } : {}),
        ...(s.compose_mode ? { compose_mode: String(s.compose_mode) } : {}),
        ...(Array.isArray(s.sections) ? { sections: s.sections.map(String) } : {}),
        ...(s.path ? { path: String(s.path) } : {}),
      }));
      return { no_skill: Boolean(out.no_skill || suggestions.length === 0), resolve_ms: ms, suggestions };
    },
    cleanup() {
      rmSync(stateRoot, { recursive: true, force: true });
    },
  };
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(3));
}

export async function runResolveMatrix(opts: {
  prompts?: readonly GskillsEvalPrompt[];
  source: 'gskills-core' | 'fixture';
  repoDir?: string | null;
  mode?: 'standalone' | 'all';
  topGate?: number;
  topK?: number;
  resolveFn: ResolveFn;
  skillsIndexed: number;
}): Promise<ResolveMatrixReport> {
  const prompts = opts.prompts ?? GSKILLS_EVAL_PROMPTS;
  const rows: PromptResolveRow[] = [];

  for (const p of prompts) {
    const r = await opts.resolveFn(p.prompt);
    const primarySuggestions = r.suggestions.filter((s) => s.match_strength !== 'composed');
    const allIds = [...new Set(r.suggestions.map((s) => s.id))];
    const top1 = primarySuggestions[0]?.id ?? r.suggestions[0]?.id ?? null;
    const top1Score = primarySuggestions[0]?.score ?? r.suggestions[0]?.score ?? null;
    const top3 = [...new Set(primarySuggestions.slice(0, 3).map((s) => s.id))];
    const fired = !r.no_skill && r.suggestions.length > 0;
    const expectedSet = new Set(p.expected_skills);
    const top1Hit = p.should_trigger ? Boolean(top1 && expectedSet.has(top1)) : false;
    const top3Hit = p.should_trigger ? top3.some((id) => expectedSet.has(id)) : false;
    const reqExpected = p.expected_required_helpers ?? [];
    const reqHit = reqExpected.filter((h) => allIds.includes(h));
    const reqAllHit = reqExpected.length === 0 || reqHit.length === reqExpected.length;

    rows.push({
      id: p.id,
      bucket: p.bucket,
      should_trigger: p.should_trigger,
      domain: p.domain,
      resolve_ms: r.resolve_ms,
      no_skill: r.no_skill,
      fired,
      top1,
      top1_score: top1Score !== null ? Number(top1Score.toFixed(4)) : null,
      top3,
      all_matches: allIds,
      suggestions: r.suggestions,
      expected_skills: [...p.expected_skills],
      expected_top1_hit: top1Hit,
      expected_top3_hit: top3Hit,
      required_helpers_expected: [...reqExpected],
      required_helpers_hit: reqHit,
      required_helpers_all_hit: reqAllHit,
      false_trigger: !p.should_trigger && fired,
      false_negative: p.should_trigger && !top3Hit,
    });
  }

  const buckets: BucketResolveStats[] = [];
  for (const b of TRIGGER_BUCKETS) {
    const subset = rows.filter((r) => r.bucket === b);
    if (subset.length === 0) continue;
    const should = b !== 'negative_control';
    const n = subset.length;
    const firedCount = subset.filter((r) => r.fired).length;
    const latencies = subset.map((r) => r.resolve_ms).sort((a, c) => a - c);
    const top1Hits = should ? subset.filter((r) => r.expected_top1_hit).length : null;
    const top3Hits = should ? subset.filter((r) => r.expected_top3_hit).length : null;
    const falseTriggers = !should ? subset.filter((r) => r.false_trigger).length : null;
    const reqTotal = subset.reduce((a, r) => a + r.required_helpers_expected.length, 0);
    const reqHitTotal = subset.reduce((a, r) => a + r.required_helpers_hit.length, 0);

    buckets.push({
      bucket: b,
      should_trigger: should,
      n,
      fired_count: firedCount,
      fire_rate: Number((firedCount / n).toFixed(4)),
      fire_wilson_95: wilsonInterval(firedCount, n),
      top1_hits: top1Hits,
      top1_recall: top1Hits !== null ? Number((top1Hits / n).toFixed(4)) : null,
      top3_hits: top3Hits,
      top3_recall: top3Hits !== null ? Number((top3Hits / n).toFixed(4)) : null,
      top3_wilson_95: top3Hits !== null ? wilsonInterval(top3Hits, n) : null,
      false_triggers: falseTriggers,
      false_trigger_rate: falseTriggers !== null ? Number((falseTriggers / n).toFixed(4)) : null,
      false_trigger_wilson_95: falseTriggers !== null ? wilsonInterval(falseTriggers, n) : null,
      required_helpers_hit: reqHitTotal,
      required_helpers_total: reqTotal,
      p50_ms: percentile(latencies, 50),
      p95_ms: percentile(latencies, 95),
    });
  }

  const pos = rows.filter((r) => r.should_trigger);
  const neg = rows.filter((r) => !r.should_trigger);
  const reqTotalAll = pos.reduce((a, r) => a + r.required_helpers_expected.length, 0);
  const reqHitAll = pos.reduce((a, r) => a + r.required_helpers_hit.length, 0);

  return {
    schema: 'gskills-eval-resolve-matrix/1',
    source: opts.source,
    repo_dir: opts.repoDir ?? null,
    mode: opts.mode ?? 'standalone',
    skills_indexed: opts.skillsIndexed,
    top_gate: opts.topGate ?? 0.6,
    top_k: opts.topK ?? 3,
    total_prompts: rows.length,
    positive_top1_recall: pos.length > 0 ? Number((pos.filter((r) => r.expected_top1_hit).length / pos.length).toFixed(4)) : 0,
    positive_top3_recall: pos.length > 0 ? Number((pos.filter((r) => r.expected_top3_hit).length / pos.length).toFixed(4)) : 0,
    negative_false_trigger_rate: neg.length > 0 ? Number((neg.filter((r) => r.false_trigger).length / neg.length).toFixed(4)) : 0,
    required_helper_recall: reqTotalAll > 0 ? Number((reqHitAll / reqTotalAll).toFixed(4)) : 1,
    buckets,
    rows,
  };
}

export function formatResolveMatrixMarkdown(report: ResolveMatrixReport): string {
  const lines: string[] = [
    `### 4-Bucket Resolver Matrix (${report.source}, mode=${report.mode}, skills=${report.skills_indexed}, top_gate=${report.top_gate})`,
    '',
    '| Bucket | should_trigger | n | Fired | Top-1 Recall | Top-3 Recall (95% CI) | False-Trigger Rate (95% CI) | Req Helpers | p50 / p95 ms |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|',
  ];
  const pct = (x: number | null) => (x === null ? '-' : `${(x * 100).toFixed(1)}%`);
  const ci = (arr: [number, number] | null) => (arr === null ? '' : ` [${(arr[0] * 100).toFixed(1)}%, ${(arr[1] * 100).toFixed(1)}%]`);
  for (const b of report.buckets) {
    const req = b.required_helpers_total > 0 ? `${b.required_helpers_hit}/${b.required_helpers_total}` : '-';
    lines.push(
      `| ${b.bucket} | ${b.should_trigger} | ${b.n} | ${b.fired_count}/${b.n} | ${pct(b.top1_recall)} | ${pct(b.top3_recall)}${ci(b.top3_wilson_95)} | ${pct(b.false_trigger_rate)}${ci(b.false_trigger_wilson_95)} | ${req} | ${b.p50_ms} / ${b.p95_ms} |`,
    );
  }
  return lines.join('\n');
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const getArg = (flag: string): string | undefined => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const useFixture = args.includes('--fixture');
  const repoDir = getArg('--gskills-repo');
  const mode = (getArg('--mode') === 'all' ? 'all' : 'standalone') as 'standalone' | 'all';
  const topGate = Number(getArg('--top-gate') ?? '0.6');
  const topK = Number(getArg('--top-k') ?? '3');
  const asJson = args.includes('--json');
  const outPath = getArg('--out');

  if (!useFixture && !repoDir) {
    console.error('Usage: bun scripts/gskills-eval/resolve-matrix.ts (--fixture | --gskills-repo <dir>) [--mode standalone|all] [--top-gate 0.6] [--top-k 3] [--json] [--out <file>]');
    process.exit(2);
  }

  let report: ResolveMatrixReport;
  if (useFixture) {
    const fx = createFixtureResolver();
    report = await runResolveMatrix({
      source: 'fixture',
      mode,
      topGate,
      topK,
      resolveFn: fx.resolve,
      skillsIndexed: fx.skillsIndexed,
    });
  } else {
    const core = await createGskillsCoreResolver({ repoDir: repoDir!, mode, topGate, topK });
    try {
      report = await runResolveMatrix({
        source: 'gskills-core',
        repoDir: resolve(repoDir!),
        mode,
        topGate,
        topK,
        resolveFn: core.resolve,
        skillsIndexed: core.skillsIndexed,
      });
    } finally {
      core.cleanup();
    }
  }

  if (outPath) {
    writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n');
  }
  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatResolveMatrixMarkdown(report));
  }
}
