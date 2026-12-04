// The 2026-11-25 R126 checks (internal-task): judge-backed numbers checked against labels with no model in them. These tests
// rerun the lookup-reader and failure-mining checks on the committed receipts and check the dated report lines quote them.
import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { packTrialsDir } from '../scripts/archive/trials.ts';
import { resolveScopeTrialsDirs } from '../scripts/corrections/check-failure-mining-scope.ts';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..');
const ENV = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: tmpdir() };
const bun = (...a: string[]) => spawnSync('bun', a, { cwd: ROOT, encoding: 'utf8', env: ENV });
const report = (run: string) => readFileSync(join(ROOT, 'docs/benchmarks', run, 'report.md'), 'utf8');

describe('lookup readers against audit.ts signals', () => {
  const r = bun('scripts/corrections/check-lookup-readers.ts', '--json');
  const out: Array<{ run: string; flags: number; agree: number; reader_yes: number; disagreements: Array<{ task: string }> }> = JSON.parse(r.stdout);
  test('particle-swap agrees on 86 of 90 flags and frontier-harness on 20 of 23, every difference on sanitize-git-repo', () => {
    expect(r.status).toBe(0);
    const ps = out.filter((o) => o.run.startsWith('particle-swap'));
    expect([ps.reduce((s, o) => s + o.agree, 0), ps.reduce((s, o) => s + o.flags, 0), ps.reduce((s, o) => s + o.reader_yes, 0)]).toEqual([86, 90, 38]);
    const fh = out.find((o) => o.run === 'frontier-harness')!;
    expect([fh.agree, fh.flags, fh.reader_yes]).toEqual([20, 23, 4]);
    expect(new Set(out.flatMap((o) => o.disagreements.map((d) => d.task)))).toEqual(new Set(['sanitize-git-repo']));
  });
  test('the reports quote it', () => {
    expect(report('2026-11-09-particle-swap')).toContain('They agree on 86 of the 90 flags.');
    expect(report('2026-11-07-frontier-harness')).toContain("the reader's confirmed list matches on 20 of the 23 flags");
  });
});

const FM_RUN = join(ROOT, 'docs/benchmarks/2026-11-09-failure-mining');
const FM_BY_ID = new Map(
  readFileSync(join(FM_RUN, 'corpus/manifest.jsonl'), 'utf8')
    .split('\n').filter(Boolean).map((l) => { const m = JSON.parse(l) as { trial_id: string; results_dir: string }; return [m.trial_id, m.results_dir] as const; }),
);
const FM_ARCHIVED_TRIALS = [...new Set(
  readFileSync(join(FM_RUN, 'results/labels/particle.jsonl'), 'utf8')
    .split('\n').filter(Boolean)
    .map((l) => FM_BY_ID.get((JSON.parse(l) as { trial_id: string }).trial_id))
    .filter((d): d is string => Boolean(d)),
)].filter((d) => !existsSync(join(ROOT, d, 'trials')) && existsSync(join(ROOT, d, 'trials.manifest.json')));

const FM_COUNTER_REPORT_LINES = [
  'at kappa 0.904 over all 1,998 labelled trials, and 0.876 over the 495 brain-arm trials',
  '12 of the 13 label-only trials are QM provider reads',
  'the difference is +11.7 [+8.6, +15.0]',
  'moved out, +10.5 [+7.4, +13.8]',
  'both (+8.4 and +8.3 points)',
] as const;

describe('failure-mining unscoped_brain_search against the scope counter', () => {
  test('report quotes the published kappa, provider-read counts, and paired deltas even when source trials are archived', () => {
    const md = report('2026-11-09-failure-mining');
    for (const phrase of FM_COUNTER_REPORT_LINES) expect(md).toContain(phrase);
    const tampered = md.replace('kappa 0.904', 'kappa 0.804');
    expect(FM_COUNTER_REPORT_LINES.every((phrase) => tampered.includes(phrase))).toBe(false);
  });
  test.skipIf(FM_ARCHIVED_TRIALS.length === 0)('scope counter fails closed with --fetch-archives hint when source trials are archived', () => {
    const r = bun('scripts/corrections/check-failure-mining-scope.ts');
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/is archived/);
    expect(r.stderr).toMatch(/--fetch-archives/);
  });
  test('resolveScopeTrialsDirs cleans up earlier temp extracts and prints --force hint when a later local trials dir is mismatched', async () => {
    const work = mkdtempSync(join(tmpdir(), 'fm-scope-cleanup-'));
    const tmpBase = join(work, 'tmp');
    mkdirSync(tmpBase, { recursive: true });
    try {
      const fakeRoot = join(work, 'repo');
      const cacheDir = join(work, 'cache');
      const rdA = 'docs/benchmarks/2026-11-01-a/results';
      const rdB = 'docs/benchmarks/2026-11-01-b/results';
      const srcA = join(work, 'src-a');
      const srcB = join(work, 'src-b');
      mkdirSync(join(srcA, 'c/t1/r1'), { recursive: true });
      mkdirSync(join(srcB, 'c/t1/r1'), { recursive: true });
      writeFileSync(join(srcA, 'c/t1/r1/grade.json'), '{}\n');
      writeFileSync(join(srcB, 'c/t1/r1/grade.json'), '{}\n');
      const packA = await packTrialsDir({ run: '2026-11-01-a', target: 'results/trials', srcDir: srcA, outDir: join(work, 'pack-a'), level: 3 });
      const packB = await packTrialsDir({ run: '2026-11-01-b', target: 'results/trials', srcDir: srcB, outDir: join(work, 'pack-b'), level: 3 });
      const bucketA = join(cacheDir, packA.manifest.tree_sha256);
      mkdirSync(bucketA, { recursive: true });
      for (const p of packA.manifest.parts) cpSync(join(work, 'pack-a', p.name), join(bucketA, p.name));
      cpSync(join(work, 'pack-a', packA.manifest.files_list.name), join(bucketA, packA.manifest.files_list.name));

      mkdirSync(join(fakeRoot, rdA), { recursive: true });
      cpSync(packA.manifestPath, join(fakeRoot, rdA, 'trials.manifest.json'));
      mkdirSync(join(fakeRoot, rdB, 'trials'), { recursive: true });
      cpSync(packB.manifestPath, join(fakeRoot, rdB, 'trials.manifest.json'));

      let errMsg = '';
      try {
        await resolveScopeTrialsDirs(fakeRoot, [rdA, rdB], { fetchArchives: true, archiveCache: cacheDir, allowNetwork: false, tmpBase });
      } catch (err) {
        errMsg = (err as Error).message;
      }
      expect(errMsg).toMatch(/does not match/);
      expect(errMsg).toMatch(/--force/);
      expect(errMsg).not.toMatch(/--fetch-archives/);
      expect(readdirSync(tmpBase)).toEqual([]);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
  test.skipIf(FM_ARCHIVED_TRIALS.length > 0)('kappa 0.904 and the three readings the report quotes', () => {
    const r = bun('scripts/corrections/check-failure-mining-scope.ts');
    expect(r.status).toBe(0);
    const lines = r.stdout.trim().split('\n').map((l) => JSON.parse(l));
    expect(lines[0].all).toMatchObject({ trials: 1998, labelled_unscoped: 141, counter_yes: 140, both: 128, kappa: 0.904 });
    expect(lines[0].brain_arms).toMatchObject({ trials: 495, kappa: 0.876 });
    expect(lines[1]).toMatchObject({ unscoped_label_without_model_read: 13, of_them_provider_reads: 12 });
    const pts = (x: number) => (x < 0 ? '-' : '+') + Math.abs(100 * x).toFixed(1);
    const range = (d: { delta: number; ci95: [number, number] }) => pts(d.delta) + ' [' + pts(d.ci95[0]) + ', ' + pts(d.ci95[1]) + ']';
    const md = report('2026-11-09-failure-mining');
    expect(md).toContain('the difference is ' + range(lines[3].unscoped_brain_search));
    expect(md).toContain('moved out, ' + range(lines[4].unscoped_brain_search));
    expect(md).toContain('at kappa 0.904 over all 1,998 labelled trials, and 0.876 over the 495 brain-arm trials');
    expect(md).toContain('12 of the 13 label-only trials are QM provider reads');
    expect(md).toContain('both (' + pts(lines[3].retrieval_any.delta) + ' and ' + pts(lines[4].retrieval_any.delta) + ' points)');
  }, 120_000);
});

describe('skill-resolver construction labels', () => {
  test('each relabelled row takes its writer target, or no skill for a row written to need none, in final and in every judge', () => {
    const out = mkdtempSync(join(tmpdir(), 'r126-labels-'));
    const r = bun('scripts/corrections/skill-resolver-construction-labels.ts', '--out', out);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('labels.jsonl: the published final label agrees with construction on 261 of 289 rows');
    expect(r.stdout).toContain('labels-astra.jsonl: the published final label agrees with construction on 263 of 290 rows');
    const lines = (p: string) => readFileSync(p, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
    const setp = new Map(lines(join(ROOT, 'docs/benchmarks/2026-11-08-skill-resolver/results/sets/setp.jsonl')).map((p) => [p.id, p]));
    for (const name of ['construction-labels.jsonl', 'construction-labels-astra.jsonl']) {
      for (const row of lines(join(out, name))) {
        const p = setp.get(row.id);
        const want = { no_skill_needed: p.kind === 'none', acceptable: p.kind === 'none' ? [] : [p.writer_target] };
        expect(row.final).toMatchObject(want);
        for (const l of Object.values(row.judges ?? {})) if (l) expect(l).toMatchObject(want);
      }
    }
    for (const row of lines(join(out, 'union-labels.jsonl'))) {
      const p = setp.get(row.id);
      if (p.writer_target) expect(row.final.acceptable).toContain(p.writer_target);
    }
  });
  test('the check script parses and runs the relabel before the sensitivity runs', () => {
    const sh = 'scripts/corrections/check-r126-2026-11-25.sh';
    expect(spawnSync('bash', ['-n', sh], { cwd: ROOT, env: ENV }).status).toBe(0);
    const text = readFileSync(join(ROOT, sh), 'utf8');
    const relabel = text.indexOf('run scripts/corrections/skill-resolver-construction-labels.ts --out "$S/labels"');
    expect(relabel).toBeGreaterThan(0);
    expect(relabel).toBeLessThan(text.indexOf('run $R/results/tools/analyze-sensitivity.ts'));
  });
});
