// Tests for the zero-backend interactive Pareto web scoreboard (scripts/scoreboard/build-site.ts, docs/site/,
// .github/workflows/pages.yml, and docs/recipes/).
//
// Value: protects=docs/site/ matches committed scoreboard and benchmark receipts byte-for-byte, stays deterministic
// across builds, carries zero broken report/recipe links, zero external CDN dependencies, zero public-safety marker
// leaks, valid Pareto frontier math, and a least-privilege Pages workflow; fails_when=docs/site/ drifts from
// build-site.ts, a report/recipe link breaks, a CDN URL or spend-total/crew marker slips into generated files, a
// subsection Why-null verdict overrides an INCONCLUSIVE planned verdict, or pages.yml widens permissions;
// why_new=first static Pareto web scoreboard for garrytan/g-harness-evals; seam=scripts/scoreboard/build-site.ts CLI
// and exported helpers on the real repository tree plus temp-dir drift checks; no_claim=live GitHub Pages hosting.
import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildAll } from '../scripts/scoreboard/build.ts';
import {
  buildSiteFiles,
  CATEGORIES,
  checkOrWriteSite,
  computeParetoIds,
  SITE_DATA_SCHEMA,
  type SiteData,
} from '../scripts/scoreboard/build-site.ts';

const ROOT = resolve(import.meta.dir, '..');
const SITE_DIR = join(ROOT, 'docs/site');
const CLEAN_ENV = {
  PATH: process.env.PATH ?? '/usr/bin:/bin',
  HOME: tmpdir(),
  TMPDIR: tmpdir(),
};

const tmps: string[] = [];
afterAll(() => {
  for (const d of tmps) rmSync(d, { recursive: true, force: true });
});

describe('scoreboard site generator', () => {
  const filesA = buildSiteFiles(ROOT);
  const data = JSON.parse(filesA['data.json']!) as SiteData;

  test('buildSiteFiles is byte-for-byte deterministic', () => {
    const filesB = buildSiteFiles(ROOT);
    expect(filesB).toEqual(filesA);
  });

  test('committed docs/site/ files match build-site.ts (--check passes)', () => {
    expect(checkOrWriteSite(ROOT, SITE_DIR, true)).toEqual({ ok: true, drifted: [] });
    const res = spawnSync('bun', [join(ROOT, 'scripts/scoreboard/build-site.ts'), '--check'], {
      cwd: ROOT,
      encoding: 'utf8',
      env: CLEAN_ENV,
    });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('scoreboard-site: up to date');
  });

  test('--check fails and names the drifted file when a site artifact changes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'he-site-check-'));
    tmps.push(dir);
    expect(checkOrWriteSite(ROOT, dir, false).ok).toBe(false);
    expect(checkOrWriteSite(ROOT, dir, true)).toEqual({ ok: true, drifted: [] });
    writeFileSync(join(dir, 'data.json'), readFileSync(join(dir, 'data.json'), 'utf8') + ' ');
    const res = spawnSync('bun', [join(ROOT, 'scripts/scoreboard/build-site.ts'), '--check', '--out', dir], {
      cwd: ROOT,
      encoding: 'utf8',
      env: CLEAN_ENV,
    });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('data.json');

    // Extra unexpected publishable files in docs/site must also fail --check
    checkOrWriteSite(ROOT, dir, false);
    writeFileSync(join(dir, 'obsolete.html'), '<h1>stale</h1>');
    const extra = checkOrWriteSite(ROOT, dir, true);
    expect(extra.ok).toBe(false);
    expect(extra.drifted).toContain('unexpected:obsolete.html');
  });

  test('data.json satisfies schema, covers all 5 categories, and matches buildAll scoreboard rows', () => {
    expect(data.schema).toBe(SITE_DATA_SCHEMA);
    expect(data.categories.map((c) => c.id)).toEqual(CATEGORIES.map((c) => c.id));
    for (const cat of CATEGORIES) {
      const inCat = data.benchmarks.filter((b) => b.category === cat.id);
      expect(inCat.length).toBeGreaterThanOrEqual(1);
      expect(inCat.every((b) => b.rows.length > 0)).toBe(true);
    }
    expect(data.studies.length).toBeGreaterThanOrEqual(26);
    expect(data.recipes.length).toBe(4);
    expect(data.stats.benchmark_count).toBe(data.benchmarks.length);
    expect(data.stats.published_studies_count).toBe(data.studies.length);
    expect(data.stats.recipe_count).toBe(data.recipes.length);

    for (const b of data.benchmarks) {
      for (const r of b.rows) {
        expect(Number.isFinite(r.pass_rate)).toBe(true);
        expect(r.pass_rate).toBeGreaterThanOrEqual(0);
        expect(r.pass_rate).toBeLessThanOrEqual(1);
        expect(r.passes).toBeGreaterThanOrEqual(0);
        expect(r.passes).toBeLessThanOrEqual(r.scored);
        expect(r.usd_per_trial).toBeGreaterThanOrEqual(0);
        if (r.usd_per_solved !== null) expect(r.usd_per_solved).toBeGreaterThan(0);
      }
    }

    const { tables } = buildAll(ROOT);
    for (const runId of ['frontier-harness-2026-11', 'matrix-mu-2026-11', 'frontier-shootout-2026-11-tb']) {
      const src = tables.find((t) => t.entry.run_id === runId)!;
      const dst = data.benchmarks.find((b) => b.id === runId)!;
      expect(dst.rows.length).toBe(src.rows.length);
      for (const sr of src.rows) {
        const dr = dst.rows.find((x) => x.id === sr.id)!;
        expect(dr).toBeDefined();
        const bc = src.basis_cost[sr.id];
        const expectedPasses = dr.cost_corrected && bc ? bc.solves : sr.passes;
        const expectedPassRate = dr.cost_corrected && src.basis_pass_rate[sr.id] != null ? src.basis_pass_rate[sr.id]! : sr.pass_rate;
        expect(dr.passes).toBe(expectedPasses);
        expect(Math.abs(dr.pass_rate - expectedPassRate)).toBeLessThan(0.0002);
        if (dr.cost_corrected && bc && bc.usd_per_solve !== null) {
          expect(dr.usd_per_solved!).toBeCloseTo(bc.usd_per_solve, 4);
        }
      }
    }

    // Regression guard: matrix-mu Opus uses one consistent corrected basis (OpenClaw 67/78 = 86.25% stays on the Opus Pareto frontier)
    const mm = data.benchmarks.find((b) => b.id === 'matrix-mu-2026-11')!;
    const mmOpus = mm.rows.filter((r) => r.model === 'Opus 5.5');
    const ocOpus = mmOpus.find((r) => r.id === 'openclaw-opus-none-mu-v03-dev')!;
    expect(ocOpus.passes).toBe(67);
    expect(ocOpus.scored).toBe(78);
    expect(ocOpus.pass_rate).toBeCloseTo(0.8625, 4);
    expect(ocOpus.usd_per_solved!).toBeCloseTo(0.3972, 4);
    expect(computeParetoIds(mmOpus)).toContain('openclaw-opus-none-mu-v03-dev');

    // Regression guard: frontier-harness sol-codex usd_per_trial matches corrected spend / 104 recorded trials ($0.2559)
    const fh = data.benchmarks.find((b) => b.id === 'frontier-harness-2026-11')!;
    const solCodex = fh.rows.find((r) => r.id === 'sol-codex')!;
    expect(solCodex.usd_per_solved!).toBeCloseTo(0.3059, 4);
    expect(solCodex.usd_per_trial).toBeCloseTo(26.611148 / 104, 4);

    // Regression guard: INCONCLUSIVE planned verdict stays INCONCLUSIVE, distinct from Descriptive / null
    const rev = data.studies.find((s) => s.folder === '2026-12-review-proven-bugs');
    expect(rev).toBeDefined();
    expect(rev!.verdict).toBe('INCONCLUSIVE');

    // Regression guard: unindexed folders never count as indexed frontier studies, multi-verdict stays null, dev checks stay in method
    expect(data.studies.filter((s) => !s.indexed && s.grade === 'frontier')).toEqual([]);
    expect(data.stats.frontier_studies_count).toBe(data.studies.filter((s) => s.indexed && s.grade === 'frontier').length);
    const h10 = data.studies.find((s) => s.folder === '2026-11-20-h10-rule-placement-rerun');
    expect(h10).toBeDefined();
    expect(h10!.verdict).toBeNull();
    for (const f of ['2026-11-09-regression-canary', '2026-11-10-harness-zero-h2h-recall-rerun']) {
      const s = data.studies.find((x) => x.folder === f)!;
      expect(s).toBeDefined();
      expect(s.category).toBe('method');
    }
  });

  test('hand-built benchmarks match their committed analysis.json and export.json numbers exactly', () => {
    const foldAna = JSON.parse(
      readFileSync(join(ROOT, 'docs/benchmarks/2026-11-30-context-folding/results/analysis/analysis.json'), 'utf8'),
    ) as { cells: { cell: string; trials: number; scored: number; passes: number; usd: number }[] };
    const foldBench = data.benchmarks.find((b) => b.id === 'context-folding-2026-12')!;
    expect(foldBench.rows.length).toBe(foldAna.cells.length);
    for (const c of foldAna.cells) {
      const row = foldBench.rows.find((r) => r.id === c.cell)!;
      expect(row).toBeDefined();
      expect(row.passes).toBe(c.passes);
      expect(row.scored).toBe(c.scored);
      expect(row.usd_per_trial).toBeCloseTo(c.usd / c.trials, 4);
      expect(row.usd_per_solved!).toBeCloseTo(c.usd / c.passes, 4);
    }

    const rtpExp = JSON.parse(
      readFileSync(join(ROOT, 'docs/benchmarks/2026-12-return-to-project/sealed-results/export.json'), 'utf8'),
    ) as { cells: Record<string, { n: number; excluded: number; passes: number; usd_total: number }> };
    const rtpBench = data.benchmarks.find((b) => b.id === 'return-to-project-2026-12')!;
    for (const row of rtpBench.rows) {
      const src = rtpExp.cells[row.id]!;
      expect(src).toBeDefined();
      expect(row.passes).toBe(src.passes);
      expect(row.scored).toBe(src.n);
      expect(row.usd_per_trial).toBeCloseTo(src.usd_total / (src.n + src.excluded), 4);
      if (src.passes > 0) expect(row.usd_per_solved!).toBeCloseTo(src.usd_total / src.passes, 4);
    }

    const reviewBench = data.benchmarks.find((b) => b.id === 'review-proven-bugs-2026-12')!;
    expect(reviewBench.caveats.join(' ')).toContain('excludes clean-PR reviews');

    // Context-folding breach caveats identify the counted unit as trials, not requests
    const opusPlainFold = foldBench.rows.find((r) => r.id === 'oc-opus-plain-64k')!;
    expect(opusPlainFold.caveats.join(' ')).toContain('trials failed for at least one over-budget');

    // Every recipe snippet matches its expected playbook code block; project-memory provides separate CLAUDE.md and AGENTS.md copy snippets
    const pmnRec = data.recipes.find((r) => r.slug === 'project-memory-notes')!;
    expect(pmnRec.snippet).toContain('CLAUDE.md');
    expect(pmnRec.alt_snippet).toContain('AGENTS.md');
    expect(data.recipes.find((r) => r.slug === 'owner-identity-card')!.snippet).toContain('# Owner:');
    const foldRec = data.recipes.find((r) => r.slug === 'context-folding')!;
    expect(foldRec.snippet).toContain('"he-fold"');
    expect(foldRec.snippet).toContain('"contextEngine"');
    expect(foldRec.caveat).toContain('isolated single-session process only');
    const ruleRec = data.recipes.find((r) => r.slug === 'rule-placement-and-hooks')!;
    expect(ruleRec.snippet).toContain('UserPromptSubmit');
    expect(ruleRec.caveat).toContain('22% to 48%');
  });

  test('every benchmark report, study report, reproduce link, and recipe path resolves on disk', () => {
    for (const b of data.benchmarks) {
      expect(existsSync(join(ROOT, b.report))).toBe(true);
    }
    for (const s of data.studies) {
      expect(existsSync(join(ROOT, s.report))).toBe(true);
      if (s.reproduce) expect(existsSync(join(ROOT, s.reproduce))).toBe(true);
    }
    for (const r of data.recipes) {
      expect(existsSync(join(ROOT, r.recipe_path))).toBe(true);
      expect(existsSync(join(ROOT, r.report_path))).toBe(true);
      expect(r.snippet.length).toBeGreaterThan(20);
    }
    const disclosures = JSON.parse(readFileSync(join(ROOT, 'docs/scoreboard/disclosures.json'), 'utf8')) as {
      lines: Record<string, string>;
    };
    expect(data.disclosures).toEqual(Object.values(disclosures.lines));
  });

  test('generated site has zero external CDN dependencies, stays under 2 MB/file, and passes style/safety guards', () => {
    const cdnRe = /https?:\/\/(?:cdn\.|unpkg\.com|jsdelivr\.net|fonts\.googleapis\.com|fonts\.gstatic\.com|cdnjs\.)/i;
    const spendTotalRe = /(?:all-in|eval total|program total|total spend|total eval spend)[^\n]{0,80}\$[0-9]|\$[0-9][^\n]{0,80}(?:all-in|eval total|program total|total spend|total eval spend)/i;
    const internalRe = new RegExp('\\b(?:crew threads?|needs' + '_you|Capy Drive|Capt' + 'ain)\\b');

    expect(() => new Function(filesA['app.js'])).not.toThrow();

    for (const [name, content] of Object.entries(filesA)) {
      const bytes = Buffer.byteLength(content, 'utf8');
      expect(bytes).toBeGreaterThan(200);
      expect(bytes).toBeLessThan(2 * 1024 * 1024);
      expect(cdnRe.test(content)).toBe(false);
      expect(spendTotalRe.test(content)).toBe(false);
      expect(internalRe.test(content)).toBe(false);
      expect(content.includes('\u2014')).toBe(false);
      expect(name).toMatch(/\.(json|html|css|js)$/);
    }
  });

  test('computeParetoIds returns exact non-dominated frontier sorted by ascending cost', () => {
    const ids = computeParetoIds([
      { id: 'cheap-low', usd_per_solved: 0.2, pass_rate: 0.5 },
      { id: 'dominated-1', usd_per_solved: 0.4, pass_rate: 0.5 },
      { id: 'dominated-2', usd_per_solved: 0.6, pass_rate: 0.65 },
      { id: 'mid-good', usd_per_solved: 0.5, pass_rate: 0.75 },
      { id: 'expensive-best', usd_per_solved: 1.2, pass_rate: 0.9 },
      { id: 'no-solves', usd_per_solved: null, pass_rate: 0.0 },
      { id: 'zero-cost', usd_per_solved: 0, pass_rate: 0.95 },
    ]);
    expect(ids).toEqual(['cheap-low', 'mid-good', 'expensive-best']);
  });

  test('.github/workflows/pages.yml deploys docs/site with least-privilege permissions and SHA-pinned actions', () => {
    const wfText = readFileSync(join(ROOT, '.github/workflows/pages.yml'), 'utf8');
    const wf = Bun.YAML.parse(wfText) as {
      permissions: Record<string, string>;
      concurrency: { group: string; 'cancel-in-progress': boolean };
      jobs: { deploy: { 'runs-on': string; steps: { uses?: string; with?: Record<string, unknown> }[] } };
    };
    expect(wf.permissions).toEqual({ contents: 'read', pages: 'write', 'id-token': 'write' });
    expect(wf.concurrency['cancel-in-progress']).toBe(true);
    expect(wf.concurrency.group).toContain("refs/heads/main");
    expect((wf.jobs.deploy as { if?: string }).if).toContain("refs/heads/main");
    expect(wf.jobs.deploy['runs-on']).toBe('ubuntu-latest');
    const checkStepIdx = wf.jobs.deploy.steps.findIndex((s) => (s as { run?: string }).run?.includes('build-site.ts --check'));
    const uploadIdx = wf.jobs.deploy.steps.findIndex((s) => s.uses?.startsWith('actions/upload-pages-artifact@'));
    expect(checkStepIdx).toBeGreaterThanOrEqual(0);
    expect(uploadIdx).toBeGreaterThan(checkStepIdx);
    const upload = wf.jobs.deploy.steps[uploadIdx];
    expect(upload?.with?.path).toBe('docs/site');
    const cfg = wf.jobs.deploy.steps.find((s) => s.uses?.startsWith('actions/configure-pages@'));
    expect(cfg?.with?.enablement).toBe(true);
    for (const step of wf.jobs.deploy.steps) {
      if (step.uses) expect(step.uses).toMatch(/@[0-9a-f]{40}$/);
    }
  });
});
