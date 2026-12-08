// Tests for the decision guide on the static site (scripts/scoreboard/site-guide.ts and the picks, plain-English
// verdicts, and recipe results it writes into docs/site/data.json and docs/site/index.html).
//
// Value: protects=every pick on the site's first screen is the setup its stated rule selects from the committed
// benchmark rows, every figure in a pick traces to those rows or the benchmark's own notes, recipe figures appear in
// the report they cite, figures parsed out of a benchmark note match the report or correction table they summarise,
// a detection limit is never worded as a tie rule, displayed pass rates round the same way as the repository
// scoreboard, and text shown by default carries no research shorthand; fails_when=a pick is edited by hand or its
// rule drifts from the rows, a number is typed into guide text without a source, a recipe figure no longer matches
// its report, a note's list of costs or times falls out of step with its table, a pass rate is rounded twice, or
// shorthand such as "arm" or "cell" reaches default-visible text; why_new=first decision guide on
// the site; seam=buildSiteData on the real repository tree; no_claim=that a pick is the right choice for a reader's
// own workload, or anything about visual layout.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { buildAll } from '../scripts/scoreboard/build.ts';
import { buildSiteData, buildSiteFiles, type SiteBenchmark, type SiteBenchmarkRow } from '../scripts/scoreboard/build-site.ts';
import { buildDecisions, findJargon, fmtPct, fmtPts, fmtTime, fmtTimes, fmtUsd, plainify } from '../scripts/scoreboard/site-guide.ts';
import { APP_JS } from '../scripts/scoreboard/site-app.ts';
import { renderAppJs, renderIndexHtml, renderStylesCss } from '../scripts/scoreboard/site-render.ts';
import { STYLES_CSS } from '../scripts/scoreboard/site-styles.ts';

const ROOT = resolve(import.meta.dir, '..');
const data = buildSiteData(ROOT);
const files = buildSiteFiles(ROOT);
const bench = (id: string): SiteBenchmark => data.benchmarks.find((b) => b.id === id)!;
const decision = (id: string) => data.decisions.find((d) => d.id === id)!;
const priced = (rows: SiteBenchmarkRow[]) => rows.filter((r) => typeof r.usd_per_solved === 'number');
const cheapest = (rows: SiteBenchmarkRow[]) => priced(rows).reduce((a, r) => (r.usd_per_solved! < a.usd_per_solved! ? r : a));
const best = (rows: SiteBenchmarkRow[]) => rows.reduce((a, r) => (r.pass_rate > a.pass_rate ? r : a));

describe('site decision guide', () => {
  test('each pick is the row its stated rule selects', () => {
    expect(data.decisions.map((d) => d.id)).toEqual([
      'daily-coding', 'lowest-cost', 'gemini-neon', 'code-review', 'team-chat', 'long-sessions', 'return-to-repo',
    ]);
    for (const d of data.decisions) {
      const b = bench(d.benchmark_id);
      expect(b).toBeDefined();
      const row = b.rows.find((r) => r.id === d.row_id)!;
      expect(row).toBeDefined();
      expect(d.pick).toBe(`${row.harness} + ${row.model === 'Opus 5.5' ? 'Claude Opus 5.5' : row.model}`);
      if (d.kind === 'setup') expect(d.headline).toBe(d.pick);
      else expect(d.pick_note).toContain(d.pick);
      expect(d.limit.length).toBeGreaterThan(10);
      expect(d.limit.length).toBeLessThanOrEqual(70);
      expect(d.glance.length).toBeLessThanOrEqual(70);
      if (d.kind === 'technique') expect(d.glance).toContain(d.pick);
      expect(d.report).toBe(b.report);
      expect(d.rule.length).toBeGreaterThan(20);
      expect(d.watch_out.length).toBeGreaterThan(0);
      for (const a of d.alternatives) if (a.row_id) expect(b.rows.some((r) => r.id === a.row_id)).toBe(true);
    }

    const core = bench('frontier-harness-2026-11');
    expect(decision('daily-coding').row_id).toBe(best(core.rows.filter((r) => r.rank === 1)).id);

    const shootout = bench('frontier-shootout-2026-11-tb');
    const referenceRows = shootout.rows.filter((r) => r.model === 'Claude Opus 5.5');
    const keptUp = shootout.rows.filter((r) => r.model !== 'Claude Opus 5.5' && /^(within \d+ points of|ahead of) /.test(r.call));
    expect(referenceRows.length).toBeGreaterThan(0);
    expect(decision('lowest-cost').row_id).toBe(cheapest([...referenceRows, ...keptUp]).id);
    expect(decision('lowest-cost').why).toContain(`Cheapest of the ${priced(keptUp).length} setups on other models whose pass rate held up`);
    expect(decision('lowest-cost').why).toContain(`all ${priced(referenceRows).length} Claude Opus 5.5 setups`);

    const cheapReference = structuredClone(data.benchmarks);
    const refRow = cheapReference.find((b) => b.id === shootout.id)!.rows.find((r) => r.model === 'Claude Opus 5.5' && typeof r.usd_per_solved === 'number')!;
    refRow.usd_per_solved = 0.01;
    const rerun = buildDecisions(cheapReference, data.disclosures).find((d) => d.id === 'lowest-cost')!;
    expect(rerun.row_id).toBe(refRow.id);
    expect(rerun.glance).toContain('on the reference model');
    expect(rerun.why).not.toContain('all ');

    const neon = bench('gemini-neon-scoreboard-2026-12');
    expect(decision('gemini-neon').row_id).toBe(neon.rows.find((r) => r.rank === 1)!.id);
    expect(neon.rows.filter((r) => r.rank === 1).length).toBe(1);

    expect(decision('code-review').row_id).toBe(best(bench('review-proven-bugs-2026-12').rows).id);

    const team = bench('matrix-mu-2026-11');
    expect(decision('team-chat').row_id).toBe(best(team.rows.filter((r) => r.rank === 1)).id);

    const folding = bench('context-folding-2026-12');
    const shippable = folding.rows.filter((r) => !r.caveats.some((c) => /before shipping/.test(c)));
    expect(shippable.length).toBeLessThan(folding.rows.length);
    expect(decision('long-sessions').row_id).toBe(cheapest(shippable).id);

    const back = bench('return-to-project-2026-12');
    expect(decision('return-to-repo').row_id).toBe(best(back.rows).id);
  });

  test('every figure in a pick traces to its benchmark rows or the benchmark notes', () => {
    for (const d of data.decisions) {
      const b = bench(d.benchmark_id);
      const allowed = new Set<string>();
      const add = (v: string) => allowed.add(v.replace(/^\+/, ''));
      const pct = (v: number | null | undefined) => { if (typeof v === 'number') { add(fmtPct(v)); add(fmtPts(v)); add(fmtPts(v).replace(/^-/, '')); } };
      const usd = (v: number | null | undefined) => { if (typeof v === 'number') add(fmtUsd(v)); };
      const times = (v: number | null | undefined) => { if (typeof v === 'number') add(fmtTimes(v)); };
      for (const r of b.rows) {
        pct(r.pass_rate); pct(r.original_pass_rate); r.pass_ci95?.forEach(pct);
        usd(r.usd_per_solved); usd(r.usd_per_trial); r.usd_per_solved_ci95?.forEach(usd);
        add(String(r.passes)); add(String(r.scored)); add(String(r.scored - r.passes));
        if (r.wall_median_s !== null) { add(fmtTime(r.wall_median_s).split(' ')[0]!); add(String(Math.round(r.wall_median_s))); }
        times(r.vs_cheapest?.ratio); r.vs_cheapest?.ci95?.forEach(times);
        const v = r.vs_baseline;
        if (v) {
          pct(v.delta); v.ci95?.forEach(pct); times(v.cost_ratio); v.cost_ratio_ci95?.forEach(times);
          pct(v.paired_rate); pct(v.paired_baseline_rate);
        }
      }
      const pickRow = b.rows.find((r) => r.id === d.row_id)!;
      for (const r of b.rows) {
        add(Math.abs((pickRow.pass_rate - r.pass_rate) * 100).toFixed(1));
        if (r.usd_per_solved !== null && pickRow.usd_per_solved !== null) { times(r.usd_per_solved / pickRow.usd_per_solved); times(pickRow.usd_per_solved / r.usd_per_solved); }
        if (r.secondary_metric) { pct(r.secondary_metric.value); r.secondary_metric.ci95?.forEach(pct); }
        for (const other of data.benchmarks) {
          if (other.id === b.id) continue;
          for (const o of other.rows) if (o.harness === r.harness && o.model === r.model) { pct(o.pass_rate); usd(o.usd_per_solved); add(String(new Set(other.rows.map((x) => x.model)).size)); }
        }
      }
      const notes = [b.lead, b.title, ...b.caveats, ...b.rows.flatMap((r) => [r.call, r.model, r.setup]), JSON.stringify(b.design), String(b.rows.length),
        String(new Set(b.rows.map((r) => r.model)).size), String(new Set(b.rows.map((r) => r.harness)).size)].join(' ').replace(/,(?=\d{3})/g, '');
      const text = [d.glance, d.limit, d.pick_note ?? '', d.why, ...d.watch_out, ...d.stats.flatMap((s) => [s.value, s.detail]), ...d.alternatives.map((a) => a.numbers)].join(' ');
      const tokens = text.replace(/,(?=\d{3})/g, '').match(/\$?\d+(?:\.\d+)?[%x]?/g) ?? [];
      const stray = tokens.filter((t) => {
        if (allowed.has(t)) return false;
        if (t === '95%') return false;
        const bare = t.replace(/^\$/, '').replace(/[%x]$/, '');
        return !new RegExp(`(^|[^\\d.])${bare.replace('.', '\\.')}(?![\\d]|\\.\\d)`).test(notes);
      });
      expect({ decision: d.id, stray }).toEqual({ decision: d.id, stray: [] });
    }
  });

  test('displayed pass rates round the same way as the repository scoreboard', () => {
    const { tables } = buildAll(ROOT);
    let checked = 0;
    for (const t of tables) {
      const dst = data.benchmarks.find((b) => b.id === t.entry.run_id);
      if (!dst) continue;
      for (const sr of t.rows) {
        const dr = dst.rows.find((x) => x.id === sr.id);
        if (!dr) continue;
        const source = dr.cost_corrected && t.basis_pass_rate[sr.id] != null ? t.basis_pass_rate[sr.id]! : sr.pass_rate;
        expect(fmtPct(dr.pass_rate)).toBe(fmtPct(source));
        if (typeof dr.original_pass_rate === 'number') expect(fmtPct(dr.original_pass_rate)).toBe(fmtPct(sr.pass_rate));
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(50);
  });

  test('recipe result figures appear in the report they cite', () => {
    for (const r of data.recipes) {
      expect(r.results.length).toBeGreaterThan(0);
      for (const res of r.results) {
        const src = readFileSync(join(ROOT, res.source), 'utf8').replace(/,(?=\d{3})/g, '');
        const tokens = res.value.replace(/,(?=\d{3})/g, '').match(/\d+(?:\.\d+)?/g) ?? [];
        const missing = tokens.filter((t) => t !== '95' && !new RegExp(`(^|[^\\d.])${t.replace('.', '\\.')}(?![\\d]|\\.\\d)`).test(src));
        expect({ recipe: r.slug, value: res.value, missing }).toEqual({ recipe: r.slug, value: res.value, missing: [] });
      }
    }
  });

  test('figures parsed from benchmark notes match the tables they summarise', () => {
    const neon = bench('gemini-neon-scoreboard-2026-12');
    const report = readFileSync(join(ROOT, neon.report), 'utf8');
    const pick = decision('gemini-neon');
    const billedLine = pick.watch_out.find((w) => /upper bound, not Google's bill/.test(w))!;
    expect(billedLine).toBeDefined();
    const billed = new Map<string, number>();
    for (const r of neon.rows) {
      const line = report.split('\n').find((l) => l.startsWith(`| ${r.harness} (`))!;
      expect(line).toBeDefined();
      const cells = line.split('|').map((c) => c.trim());
      const merged = /^\$[\d.]+ \/ (\$[\d.]+)$/.exec(cells.find((c) => /^\$[\d.]+ \/ \$[\d.]+$/.test(c))!)![1]!;
      expect(billedLine).toContain(`${merged} on ${r.harness}`);
      billed.set(r.id, Number(merged.slice(1)));
      const marked = /^(\d+) \(([\d.]+)%\)$/.exec(cells.find((c) => /^\d+ \([\d.]+%\)$/.test(c))!)!;
      if (r.id === pick.row_id) expect(pick.limit).toContain(`${marked[2]}% of tries hit safety blocks`);
    }
    const billedLow = neon.rows.reduce((a, r) => (billed.get(r.id)! < billed.get(a.id)! ? r : a));
    expect(billedLow.id).not.toBe(pick.row_id);
    expect(pick.limit).toContain(`worst-case cost favours ${billedLow.harness}`);
    expect(pick.alternatives.some((a) => a.row_id === billedLow.id && a.numbers.includes(fmtUsd(billed.get(billedLow.id)!)))).toBe(true);
    expect(pick.watch_out.join(' ')).not.toMatch(/each stop counts as a failed try/);

    const team = decision('team-chat');
    const teamRow = bench(team.benchmark_id).rows.find((r) => r.id === team.row_id)!;
    expect(typeof teamRow.original_pass_rate).toBe('number');
    expect(team.correction).not.toBeNull();
    const correction = readFileSync(join(ROOT, team.correction!.path), 'utf8');
    expect(correction).toContain(`${teamRow.passes}/${teamRow.scored}, ${fmtPct(teamRow.pass_rate)}`);
    const timing = correction.slice(correction.indexOf('| Run | Cell | Published | In turns | Outside turns |'));
    const inTurn = (cell: string): string => /\| [\d.]+ \| ([\d.]+) \|/.exec(timing.split('\n').find((l) => l.startsWith(`| matrix-mu | ${cell}, Opus |`))!)![1]!;
    expect(team.stats.find((s) => s.label === 'Typical time per try')!.detail).toContain(`${inTurn('Claude Code')} s of that is the harness working`);
    expect(team.why).toContain(`took ${inTurn('QM')} s against ${inTurn('Claude Code')} s for Claude Code`);
    expect(files['index.html']!).toContain(`${team.correction!.path}"`);

    for (const d of data.decisions) {
      const text = [d.limit, d.why, ...d.watch_out].join(' ');
      expect(text).not.toMatch(/count as ties|as a tie\b/);
    }
    for (const b of data.benchmarks) expect(b.plain.limits.join(' ')).not.toMatch(/count as ties|as a tie\b/);

    const shootout = bench('frontier-shootout-2026-11-tb');
    const top = best(shootout.rows);
    const others = shootout.rows.filter((r) => r.id !== top.id && (r.pass_ci95 ? r.pass_ci95[1] : r.pass_rate) >= (top.pass_ci95 ? top.pass_ci95[0] : top.pass_rate)).length;
    expect(shootout.plain.answer).toContain(`${others} of the other ${shootout.rows.length - 1} setups`);
  });

  test('the page, its styles and its browser script are the modules the build writes', () => {
    expect(files['index.html']).toBe(renderIndexHtml(data));
    expect(files['styles.css']).toBe(renderStylesCss());
    expect(files['app.js']).toBe(renderAppJs());
    expect(files['app.js']!).toContain(APP_JS.trim().slice(0, 200));
    expect(files['styles.css']!).toContain(STYLES_CSS.trim().slice(0, 200));
    expect(() => new Function(APP_JS)).not.toThrow();

    const html = files['index.html']!;
    const text = (t: string): string => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    for (const d of data.decisions) {
      const tab = html.slice(html.indexOf(`id="tab-${d.id}"`), html.indexOf(`id="panel-${d.id}"`));
      expect(tab).toContain(`<span class="job-name">${text(d.job)}</span>`);
      expect(tab).toContain(`<span class="job-limit">${text(d.limit)}</span>`);
      expect(html).toContain(`id="panel-${d.id}"`);
    }
    const lookedUp = [...new Set([...APP_JS.matchAll(/\bel\('([a-z0-9-]+)'\)/g)].map((m) => m[1]!))];
    expect(lookedUp).toContain('sort-select');
    expect(lookedUp.length).toBeGreaterThan(10);
    expect(lookedUp.filter((id) => !html.includes(`id="${id}"`))).toEqual([]);

    const phone = STYLES_CSS.slice(STYLES_CSS.indexOf('@media (max-width: 860px)'));
    expect(phone.length).toBeGreaterThan(200);
    expect(phone).not.toMatch(/\.job-limit\s*\{[^}]*display:\s*none/);
    expect(STYLES_CSS).toContain('[data-theme="dark"]');
    expect(STYLES_CSS).not.toMatch(/https?:\/\//);
  });

  test('a figure keeps the outcome its report measured', () => {
    const access = data.recipes.flatMap((r) => r.results).find((x) => /shared-brain-access/.test(x.source) && x.value.includes('53.5%'))!;
    const report = readFileSync(join(ROOT, access.source), 'utf8');
    expect(report).toContain('whether or not the bot then repeated them');
    expect(access.outcome).toContain('handed the agent a page the asker may not read');
    expect(access.value).toContain('whether or not the bot repeated the page');
    expect(`${access.outcome} ${access.value}`).not.toMatch(/wrong person|leak/i);

    const review = bench('review-proven-bugs-2026-12');
    const plainRows = review.rows.filter((r) => /^Plain review/.test(r.setup));
    expect(plainRows.length).toBeGreaterThan(0);
    for (const r of plainRows) {
      expect(r.version).not.toContain('gstack v');
      expect(r.call_plain).not.toContain('never ran without being asked');
    }
    const qm = plainRows.find((r) => r.harness === 'QM')!;
    expect(qm.call_plain).toContain('QM ran the plain review only');
    for (const r of review.rows.filter((x) => !/^Plain review/.test(x.setup))) expect(r.version).toMatch(/^gstack v[\d.]+$/);
  });

  test('rates on hand-built tests print the way their reports print them', () => {
    const fromSource = (v: number) => `${(v * 100).toFixed(1)}%`;
    const ret = bench('return-to-project-2026-12');
    const agg = JSON.parse(readFileSync(join(ROOT, 'docs/benchmarks/2026-12-return-to-project/custodian-aggregates.json'), 'utf8')) as Record<string, unknown>;
    const found: { return_score: number; return_score_ci: [number, number] }[] = [];
    const walk = (v: unknown): void => {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') {
        const o = v as Record<string, unknown>;
        if (typeof o.return_score === 'number' && Array.isArray(o.return_score_ci)) found.push(o as never);
        Object.values(o).forEach(walk);
      }
    };
    walk(agg);
    expect(found.length).toBeGreaterThan(0);
    const report = readFileSync(join(ROOT, ret.report), 'utf8');
    const shown = ret.rows.filter((r) => r.secondary_metric?.ci95);
    expect(shown.length).toBeGreaterThan(0);
    for (const r of shown) {
      const src = found.find((a) => Math.abs(a.return_score - r.secondary_metric!.value) < 1e-5 && Math.abs(a.return_score_ci[0] - r.secondary_metric!.ci95![0]) < 1e-5 && Math.abs(a.return_score_ci[1] - r.secondary_metric!.ci95![1]) < 1e-5)!;
      expect({ row: r.id, found: src !== undefined }).toEqual({ row: r.id, found: true });
      expect(fmtPct(r.secondary_metric!.value)).toBe(fromSource(src.return_score));
      expect(fmtPct(r.secondary_metric!.ci95![0])).toBe(fromSource(src.return_score_ci[0]));
      expect(fmtPct(r.secondary_metric!.ci95![1])).toBe(fromSource(src.return_score_ci[1]));
    }
    expect(report).toContain('64.4%');
    expect(shown.some((r) => fmtPct(r.secondary_metric!.ci95![0]) === '64.4%')).toBe(true);
    expect(shown.some((r) => fmtPct(r.secondary_metric!.ci95![0]) === '64.3%')).toBe(false);
  });

  test('a verdict label says what the study decided, not that the tested change worked', () => {
    const joint = data.studies.find((st) => st.folder === '2026-11-06-prompt-archaeology-joint')!;
    expect(joint.verdict).toBe('KEEP');
    expect(joint.verdict_quote).toContain('not safe');
    expect(files['app.js']).toContain("'KEEP': 'Verdict: keep'");
    expect(files['app.js']).not.toContain('Worked');
    expect(files['index.html']).not.toContain('>Worked<');
    const fresh = data.benchmarks.find((b) => b.id === 'frontier-shootout-2026-11-fresh')!;
    expect(fresh.plain.answer).not.toContain('too close to separate');
    expect(fresh.plain.answer).toContain('they were not compared with each other');
    expect(fresh.rows.filter((r) => /^within \d+ points of Claude Opus 5\.5/.test(r.call)).length).toBe(fresh.rows.length - 1);
  });

  test('a cost ratio names what it is measured against', () => {
    const team = bench('matrix-mu-2026-11');
    const d = decision('team-chat');
    const ratios = d.alternatives.filter((a) => /\dx /.test(a.numbers));
    expect(ratios.length).toBeGreaterThan(0);
    for (const a of ratios) {
      const r = team.rows.find((x) => x.id === a.row_id)!;
      const low = team.rows.find((x) => x.model === r.model && x.cheapest)!;
      expect(a.numbers).toContain(fmtTimes(r.vs_cheapest!.ratio!));
      expect(a.numbers).toMatch(new RegExp(`(${low.harness.replace(/[()]/g, '\\$&')}|the cheapest harness) on the same model`));
      expect(a.numbers).not.toContain('lowest cost in this test');
    }
    expect(team.plain.answer).toContain('the cheapest harness on the same model');
    expect(files['app.js']).toContain("the cheapest harness on this model, on the tasks both ran");
  });

  test('every tie the authors disclose is flagged on the picks that name its subject', () => {
    const subjects: [RegExp, string, RegExp][] = [
      [/openclaw/i, 'OpenClaw', /benefactor of OpenClaw/], [/hermes/i, 'Hermes', /investor in Hermes/], [/\bqm\b/i, 'QM', /QM is a project/],
      [/\bgpt|openai|codex/i, 'OpenAI', /OpenAI began/], [/particle/i, 'Particle', /investor in Particle/], [/gstack/i, 'gstack', /^gstack is/], [/gbrain/i, 'gbrain', /^gbrain is/],
    ];
    let flagged = 0;
    for (const d of data.decisions) {
      const named = [d.pick, d.headline, ...d.alternatives.map((a) => a.use)].join(' ; ');
      for (const [re, name, line] of subjects) {
        if (!re.test(named)) continue;
        flagged++;
        expect({ pick: d.id, name, shown: d.also_disclosed.includes(name) || line.test(d.disclosure ?? '') }).toEqual({ pick: d.id, name, shown: true });
      }
      for (const name of d.also_disclosed) expect(data.disclosures.some((l) => l.includes(name))).toBe(true);
    }
    expect(flagged).toBeGreaterThan(7);
    expect(files['index.html']).toContain('<a href="#conflicts">disclosed ties</a>');
    expect(files['index.html']).toContain('id="conflicts"');
  });

  test('plain wording leaves run identifiers alone', () => {
    expect(plainify('Run gbrain-arm-2026-10, 15 cells, 1,500 trials')).toBe('Run gbrain-arm-2026-10, 15 setups, 1,500 tries');
    expect(plainify('told +13.5 points, Holm p 0.00030. With particle-1: +11.3, Holm p = 0.0020.'))
      .toBe('told +13.5 points, p = 0.00030 after correcting for multiple comparisons. With particle-1: +11.3, p = 0.0020 after correcting for multiple comparisons.');
    expect(data.studies.filter((st) => /\d\. after correcting for multiple comparisons/.test(st.summary_plain))).toEqual([]);
    expect(data.studies.some((st) => st.summary_plain.includes('gbrain-arm-2026-10'))).toBe(true);
    expect(data.studies.filter((st) => /gbrain-setup-/.test(st.summary_plain))).toEqual([]);
  });

  test('text shown by default carries no research shorthand', () => {
    const visible: string[] = [];
    for (const d of data.decisions) {
      visible.push(d.job, d.job_hint, d.pick, d.headline, d.limit, d.pick_note ?? '', d.glance, d.why, d.rule, d.tested, ...d.watch_out,
        ...d.stats.flatMap((s) => [s.label, s.value, s.detail]), ...d.alternatives.flatMap((a) => [a.when, a.use, a.numbers]));
    }
    for (const b of data.benchmarks) {
      visible.push(b.plain.name, b.plain.question, b.plain.answer, b.plain.how, b.plain.settings, ...b.plain.limits);
      for (const r of b.rows) visible.push(r.call_plain);
    }
    for (const p of data.principles) visible.push(p.plain, p.plain_why);
    expect(data.principles.length).toBe(7);
    for (const r of data.recipes) visible.push(r.caveat_plain, ...r.results.flatMap((x) => [x.outcome, x.value]));
    const hits = visible.filter((s) => findJargon(s).length > 0);
    expect(hits).toEqual([]);

    const html = files['index.html']!;
    const shown = html.replace(/<details[\s\S]*?<\/details>/g, ' ').replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<[^>]+>/g, ' ');
    expect(findJargon(shown)).toEqual([]);
    expect(html).toContain('Which AI model and agent harness should you use?');
    for (const d of data.decisions) expect(shown).toContain(d.headline.replace(/&/g, '&amp;'));
  });
});
