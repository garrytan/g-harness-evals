import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  assertNotSealedManifest,
  buildLaneMatrix,
  classifyLane,
  compareLaneMatrices,
  LaneMatrixReportSchema,
  loadTrialObservations,
  nearestRankPercentile,
  normalizeRawRow,
  renderLaneMatrixMarkdown,
  type TrialObservation,
} from '../scripts/analysis/lane-matrix.ts';

const ROOT = resolve(import.meta.dir, '..');
const CLI = join(ROOT, 'scripts', 'analysis', 'lane-matrix.ts');

const tmp = mkdtempSync(join(tmpdir(), 'he-lane-matrix-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function obs(o: Partial<TrialObservation> & { task: string; slice: string; passed: boolean | null }): TrialObservation {
  return {
    excluded: false,
    cost_usd: 0.10,
    latency_ms: 1000,
    ...o,
  };
}

function makeReps(slice: string, task: string, passes: number, total: number, cost = 0.10, latency = 1000): TrialObservation[] {
  const out: TrialObservation[] = [];
  for (let i = 0; i < total; i++) {
    out.push(obs({ slice, task, repetition: i + 1, passed: i < passes, cost_usd: cost, latency_ms: latency }));
  }
  return out;
}

describe('lane-matrix: lane classification thresholds', () => {
  test('classifies Regression (>=95%), Watch (70-95%), Capability (40-70%), Floor (<40%), and Unscored', () => {
    expect(classifyLane(1.0)).toBe('regression');
    expect(classifyLane(0.95)).toBe('regression');
    expect(classifyLane(0.9499)).toBe('watch');
    expect(classifyLane(0.7001)).toBe('watch');
    expect(classifyLane(0.70)).toBe('capability');
    expect(classifyLane(0.55)).toBe('capability');
    expect(classifyLane(0.40)).toBe('capability');
    expect(classifyLane(0.3999)).toBe('floor');
    expect(classifyLane(0.0)).toBe('floor');
    expect(classifyLane(null)).toBe('unscored');
  });
});

describe('lane-matrix: exact pass@1, pass^3 consistency, cost/latency matrix, and graduation candidates', () => {
  test('computes exact combinatorial pass^3 alongside pass@1, handles <3 reps cleanly, and emits graduation candidates', () => {
    const rows: TrialObservation[] = [
      ...makeReps('coding-regression', 't-reg-1', 3, 3, 0.20, 2000),
      ...makeReps('coding-regression', 't-reg-2', 3, 3, 0.30, 4000),
      ...makeReps('coding-capability', 't-cap-1', 3, 3, 0.50, 5000),
      ...makeReps('coding-capability', 't-cap-2', 2, 3, 0.60, 6000),
      ...makeReps('coding-capability', 't-cap-3', 4, 5, 0.70, 7000),
      ...makeReps('coding-capability', 't-cap-4', 0, 3, 0.80, 20000),
      obs({ slice: 'coding-capability', task: 't-cap-4', passed: null, excluded: true, cost_usd: 99, latency_ms: 999_999 }),
      ...makeReps('thin-floor', 't-floor-1', 0, 2, 0.15, 1500),
    ];

    const report = buildLaneMatrix(rows);
    expect(LaneMatrixReportSchema.parse(report).schema).toBe('lane-matrix/1');

    const reg = report.slices.find((s) => s.slice === 'coding-regression')!;
    expect(reg.lane).toBe('regression');
    expect(reg.pass_at_1).toBe(1);
    expect(reg.pass_pow_k).toBe(1);
    expect(reg.pass_pow_k_tasks).toBe(2);
    expect(reg.cost_usd.median).toBeCloseTo(0.25, 6);
    expect(reg.cost_usd.mean).toBeCloseTo(0.25, 6);
    expect(reg.latency_ms.median).toBe(3000);
    expect(reg.latency_ms.p95).toBe(4000);
    expect(reg.graduation_candidate).toBe(true);

    const cap = report.slices.find((s) => s.slice === 'coding-capability')!;
    expect(cap.lane).toBe('capability');
    expect(cap.excluded_trials).toBe(1);
    expect(cap.scored_trials).toBe(14);
    expect(cap.pass_at_1).toBeCloseTo((1 + 2 / 3 + 0.8 + 0) / 4, 5);
    expect(cap.pass_pow_k).toBeCloseTo((1 + 0 + 0.4 + 0) / 4, 5);
    expect(cap.pass_pow_k_tasks).toBe(4);
    expect(cap.pass_at_1_ci95).not.toBeNull();
    expect(cap.latency_ms.p95).toBe(20000);
    expect(cap.task_lane_counts).toEqual({ regression: 1, watch: 1, capability: 1, floor: 1, unscored: 0 });

    const thin = report.slices.find((s) => s.slice === 'thin-floor')!;
    expect(thin.lane).toBe('floor');
    expect(thin.pass_at_1).toBe(0);
    expect(thin.pass_pow_k).toBeNull();
    expect(thin.pass_pow_k_tasks).toBe(0);

    const gradIds = report.graduation_candidates.map((c) => `${c.kind}:${c.id}`).sort();
    expect(gradIds).toEqual(['slice:coding-regression', 'task:t-cap-1', 'task:t-reg-1', 'task:t-reg-2']);
    expect(report.graduation_candidates.every((c) => c.meets_rep_floor)).toBe(true);
  });

  test('computes nearest-rank p95 latency accurately', () => {
    const vals = Array.from({ length: 20 }, (_, i) => (i + 1) * 100);
    expect(nearestRankPercentile(vals, 0.95)).toBe(1900);
  });
});

describe('lane-matrix: regression alarms (>2% pass drop, >20% cost/latency spike)', () => {
  const buildBaseline = () =>
    buildLaneMatrix([
      ...Array.from({ length: 50 }, (_, i) => obs({ slice: 'reg-suite', task: `r-${i}`, passed: true, cost_usd: 1.0, latency_ms: 1000 })),
      ...Array.from({ length: 10 }, (_, i) => obs({ slice: 'cap-suite', task: `c-${i}`, passed: i < 6, cost_usd: 2.0, latency_ms: 2000 })),
    ]);

  test('passes with zero alarms at exact 2.0% pass drop and exact +20.0% cost/latency boundary', () => {
    const base = buildBaseline();
    const cur = buildLaneMatrix([
      ...Array.from({ length: 50 }, (_, i) => obs({ slice: 'reg-suite', task: `r-${i}`, passed: i < 49, cost_usd: 1.2, latency_ms: 1200 })),
      ...Array.from({ length: 10 }, (_, i) => obs({ slice: 'cap-suite', task: `c-${i}`, passed: i < 6, cost_usd: 2.4, latency_ms: 2400 })),
    ]);
    const cmp = compareLaneMatrices(cur, base);
    expect(cmp.ok).toBe(true);
    expect(cmp.alarms).toEqual([]);
  });

  test('flags >2% pass-rate drop (REG-PASS-DROP)', () => {
    const base = buildBaseline();
    const cur = buildLaneMatrix([
      ...Array.from({ length: 50 }, (_, i) => obs({ slice: 'reg-suite', task: `r-${i}`, passed: i < 48, cost_usd: 1.0, latency_ms: 1000 })),
      ...Array.from({ length: 10 }, (_, i) => obs({ slice: 'cap-suite', task: `c-${i}`, passed: i < 6, cost_usd: 2.0, latency_ms: 2000 })),
    ]);
    const cmp = compareLaneMatrices(cur, base);
    expect(cmp.ok).toBe(false);
    expect(cmp.alarms.map((a) => a.code)).toEqual(['REG-PASS-DROP']);
    expect(cmp.alarms[0]?.slice).toBe('reg-suite');
  });

  test('flags >20% median/mean cost spike and >20% median/p95 latency spike', () => {
    const base = buildBaseline();
    const cur = buildLaneMatrix([
      ...Array.from({ length: 50 }, (_, i) =>
        obs({
          slice: 'reg-suite',
          task: `r-${i}`,
          passed: true,
          cost_usd: 1.25,
          latency_ms: i >= 47 ? 1500 : 1100,
        }),
      ),
      ...Array.from({ length: 10 }, (_, i) => obs({ slice: 'cap-suite', task: `c-${i}`, passed: i < 6, cost_usd: 2.0, latency_ms: 2000 })),
    ]);
    const cmp = compareLaneMatrices(cur, base);
    expect(cmp.ok).toBe(false);
    const codes = cmp.alarms.map((a) => a.code).sort();
    expect(codes).toEqual(['REG-COST-MEAN-SPIKE', 'REG-COST-MEDIAN-SPIKE', 'REG-LATENCY-P95-SPIKE']);
  });

  test('flags missing baseline regression slice and respects regressionLaneOnly option', () => {
    const base = buildBaseline();
    const capDrop = buildLaneMatrix([
      ...Array.from({ length: 50 }, (_, i) => obs({ slice: 'reg-suite', task: `r-${i}`, passed: true, cost_usd: 1.0, latency_ms: 1000 })),
      ...Array.from({ length: 10 }, (_, i) => obs({ slice: 'cap-suite', task: `c-${i}`, passed: i < 5, cost_usd: 2.0, latency_ms: 2000 })),
    ]);
    expect(compareLaneMatrices(capDrop, base).ok).toBe(false);
    expect(compareLaneMatrices(capDrop, base, { regressionLaneOnly: true }).ok).toBe(true);

    const missingReg = buildLaneMatrix([
      ...Array.from({ length: 10 }, (_, i) => obs({ slice: 'cap-suite', task: `c-${i}`, passed: i < 6, cost_usd: 2.0, latency_ms: 2000 })),
    ]);
    const cmpMissing = compareLaneMatrices(missingReg, base);
    expect(cmpMissing.ok).toBe(false);
    expect(cmpMissing.alarms.map((a) => a.code)).toContain('REG-SLICE-MISSING');
  });
});

describe('lane-matrix: TrialRecord JSONL loading, Markdown output, and CLI gating', () => {
  test('loads TrialRecord trials.jsonl + manifest.json, renders Markdown, and exits non-zero on --fail-on-regression', () => {
    const dir = mkdtempSync(join(tmp, 'cli-'));
    const manifestPath = join(dir, 'manifest.json');
    const baseTrialsPath = join(dir, 'base-trials.jsonl');
    const curTrialsPath = join(dir, 'cur-trials.jsonl');
    const baseOut = join(dir, 'baseline-matrix.json');
    const curOut = join(dir, 'current-matrix.json');
    const curMd = join(dir, 'current-matrix.md');

    writeFileSync(
      manifestPath,
      JSON.stringify({
        run_id: 'test-run',
        cells: [
          { id: 'cell-reg', slice: 'multiuser-regression' },
          { id: 'cell-cap', slice: 'coding-capability' },
        ],
      }),
    );

    const makeTrialLine = (cell: string, task: string, grade: 'pass' | 'fail', termination: string, usd: number, wallMs: number) =>
      JSON.stringify({
        trial_id: `${cell}/${task}/${Math.random()}`,
        cell,
        task,
        harness: 'codex',
        harness_mode: 'docker',
        model: 'openai:gpt-6.2-sol',
        script: null,
        termination,
        grade,
        consent_violation: false,
        approval_stop: false,
        effects: [],
        predicates: [],
        cap_stop: false,
        turns: { planned: 1, run: 1, exits: [0] },
        usage: { usd },
        wall_ms: wallMs,
        started_at: '2026-12-01T00:00:00Z',
        ended_at: '2026-12-01T00:00:01Z',
        paths: {},
      });

    const baseLines = [
      makeTrialLine('cell-reg', 't1', 'pass', 'completed', 0.10, 1000),
      makeTrialLine('cell-reg', 't1', 'pass', 'completed', 0.10, 1000),
      makeTrialLine('cell-reg', 't1', 'pass', 'completed', 0.10, 1000),
      makeTrialLine('cell-reg', 't2', 'pass', 'completed', 0.10, 1000),
      makeTrialLine('cell-reg', 't2', 'pass', 'completed', 0.10, 1000),
      makeTrialLine('cell-reg', 't2', 'pass', 'completed', 0.10, 1000),
      makeTrialLine('cell-reg', 't2', 'fail', 'model_error', 0.50, 9000),
    ];
    writeFileSync(baseTrialsPath, baseLines.join('\n') + '\n');

    const loaded = loadTrialObservations(baseTrialsPath, {
      manifestCells: [{ id: 'cell-reg', slice: 'multiuser-regression' }],
    });
    expect(loaded).toHaveLength(7);
    expect(loaded.filter((x) => x.excluded)).toHaveLength(1);

    const rBase = spawnSync(process.execPath, [CLI, '--input', baseTrialsPath, '--manifest', manifestPath, '--out-json', baseOut], { encoding: 'utf8' });
    expect(rBase.status).toBe(0);

    const curLines = [
      makeTrialLine('cell-reg', 't1', 'pass', 'completed', 0.10, 2500),
      makeTrialLine('cell-reg', 't1', 'pass', 'completed', 0.10, 2500),
      makeTrialLine('cell-reg', 't1', 'pass', 'completed', 0.10, 2500),
      makeTrialLine('cell-reg', 't2', 'pass', 'completed', 0.10, 2500),
      makeTrialLine('cell-reg', 't2', 'pass', 'completed', 0.10, 2500),
      makeTrialLine('cell-reg', 't2', 'pass', 'harness_error', 0.10, 2500),
    ];
    writeFileSync(curTrialsPath, curLines.join('\n') + '\n');

    const rCur = spawnSync(
      process.execPath,
      [CLI, '--input', curTrialsPath, '--manifest', manifestPath, '--baseline', baseOut, '--fail-on-regression', '--out-json', curOut, '--out-md', curMd],
      { encoding: 'utf8' },
    );
    expect(rCur.status).toBe(1);
    const outPayload = JSON.parse(readFileSync(curOut, 'utf8'));
    expect(outPayload.comparison.ok).toBe(false);
    expect(outPayload.comparison.alarms.map((a: { code: string }) => a.code)).toContain('REG-PASS-DROP');
    expect(outPayload.comparison.alarms.map((a: { code: string }) => a.code)).toContain('REG-LATENCY-MEDIAN-SPIKE');

    const md = readFileSync(curMd, 'utf8');
    expect(md).toContain('## Per-slice capability x cost x latency matrix');
    expect(md).toContain('pass^3');
    expect(md).toContain('REG-PASS-DROP');

    const rClean = spawnSync(
      process.execPath,
      [CLI, '--input', baseTrialsPath, '--manifest', manifestPath, '--baseline', baseOut, '--fail-on-regression'],
      { encoding: 'utf8' },
    );
    expect(rClean.status).toBe(0);

    const emptyMd = renderLaneMatrixMarkdown(buildLaneMatrix([]));
    expect(emptyMd).toContain('Evaluated 0 task row(s) across 0 slice row(s)');
  });

  test('stratifies cells sharing a manifest slice across harnesses/models and excludes scripted cells by default', () => {
    const dir = mkdtempSync(join(tmp, 'multi-cell-'));
    const manifestPath = join(dir, 'manifest.json');
    const trialsPath = join(dir, 'trials.jsonl');
    const manifestCells = [
      { id: 'c0-oracle', slice: 'multiuser', harness: 'scripted', model: 'none' },
      { id: 'c1-claude', slice: 'multiuser', harness: 'claude-code', model: 'anthropic:claude-opus-5-5' },
      { id: 'c2-codex', slice: 'multiuser', harness: 'codex', model: 'openai:gpt-6.2-sol' },
    ];
    writeFileSync(manifestPath, JSON.stringify({ cells: manifestCells }));

    const row = (cell: string, passed: boolean, cost: number, latency: number) =>
      JSON.stringify({ cell, task: 't1', passed, cost_usd: cost, latency_ms: latency });

    writeFileSync(
      trialsPath,
      [
        row('c0-oracle', true, 0, 10),
        row('c0-oracle', true, 0, 10),
        row('c0-oracle', true, 0, 10),
        row('c1-claude', true, 0.2, 1000),
        row('c1-claude', false, 0.2, 1000),
        row('c1-claude', false, 0.2, 1000),
        row('c2-codex', true, 0.15, 800),
        row('c2-codex', true, 0.15, 800),
        row('c2-codex', true, 0.15, 800),
      ].join('\n') + '\n',
    );

    const obs = loadTrialObservations(trialsPath, { manifestCells });
    const report = buildLaneMatrix(obs, { draws: 1000, seed: 42 });

    // Scripted oracle cell is excluded by default; real harness cells never pool together.
    expect(report.summary.excluded_scripted_trials).toBe(3);
    expect(report.slices).toHaveLength(2);
    expect(report.tasks).toHaveLength(2);

    const claudeSlice = report.slices.find((s) => s.cell === 'c1-claude')!;
    const codexSlice = report.slices.find((s) => s.cell === 'c2-codex')!;
    expect(claudeSlice.slice).toBe('multiuser');
    expect(claudeSlice.harness).toBe('claude-code');
    expect(claudeSlice.pass_at_1).toBeCloseTo(1 / 3, 5);
    expect(claudeSlice.lane).toBe('floor');
    expect(codexSlice.slice).toBe('multiuser');
    expect(codexSlice.harness).toBe('codex');
    expect(codexSlice.pass_at_1).toBe(1);
    expect(codexSlice.lane).toBe('regression');

    // Including scripted cells keeps oracle isolated in its own row rather than pooling.
    const withScripted = buildLaneMatrix(obs, { draws: 1000, seed: 42, includeScripted: true });
    expect(withScripted.summary.excluded_scripted_trials).toBe(0);
    expect(withScripted.slices).toHaveLength(3);
    expect(withScripted.slices.find((s) => s.cell === 'c0-oracle')!.harness).toBe('scripted');

    // Baseline comparison catches a drop in one harness without another harness on the same slice masking it.
    const degradedObs = obs.map((o) => (o.cell === 'c1-claude' ? { ...o, passed: false } : o));
    const degraded = buildLaneMatrix(degradedObs, { draws: 1000, seed: 42 });
    const cmp = compareLaneMatrices(degraded, report);
    expect(cmp.ok).toBe(false);
    expect(cmp.alarms.some((a) => a.code === 'REG-PASS-DROP' && a.cell === 'c1-claude')).toBe(true);
    expect(cmp.alarms.some((a) => a.cell === 'c2-codex')).toBe(false);

    const md = renderLaneMatrixMarkdown(report, cmp);
    expect(md).toContain('| Cell / Arm | Slice |');
    expect(md).toContain('| Kind | Cell / Arm | ID | Slice |');
    expect(md).toContain('c1-claude');
    expect(md).toContain('3 scripted excluded');
  });

  test('hardening: sealed manifest refusal, duplicate rejection, harness_error precedence, incomplete price null, task coverage drop, per-task rep floor, and strict CLI flags', () => {
    // 1. Sealed/held-out manifests are refused (explicit and sibling manifest.json).
    expect(() => assertNotSealedManifest({ sealed: true, cells: [] }, 'manifest.json')).toThrow(/sealed or held-out/);
    const sealedDir = mkdtempSync(join(tmp, 'sealed-run-'));
    writeFileSync(join(sealedDir, 'manifest.json'), JSON.stringify({ sealed: true, cells: [{ id: 'c1', slice: 's1' }] }));
    writeFileSync(join(sealedDir, 'trials.jsonl'), JSON.stringify({ cell: 'c1', task: 'secret-t1', passed: true }) + '\n');
    const rSealedSibling = spawnSync(process.execPath, [CLI, '--input', join(sealedDir, 'trials.jsonl')], { encoding: 'utf8' });
    expect(rSealedSibling.status).toBe(2);
    expect(rSealedSibling.stderr).toContain('sealed or held-out');

    // 2. Mandatory failure conditions override generic pass flags.
    const errRow = normalizeRawRow({ task: 't1', slice: 's1', passed: true, termination: 'harness_error' });
    expect(errRow.passed).toBe(false);
    const consentRow = normalizeRawRow({ task: 't1', slice: 's1', pass: 1, consent_violation: true });
    expect(consentRow.passed).toBe(false);

    // 3. Reused cell IDs with distinct harness/model never pool.
    const reused = buildLaneMatrix([
      obs({ task: 't1', slice: 's1', passed: true, cell: 'c1', harness: 'h1', model: 'm1' }),
      obs({ task: 't1', slice: 's1', passed: false, cell: 'c1', harness: 'h2', model: 'm2' }),
    ], { draws: 1000, seed: 1 });
    expect(reused.slices).toHaveLength(2);

    // 4. Duplicate trial_id or duplicate repetition throws.
    expect(() => buildLaneMatrix([
      obs({ task: 't1', slice: 's1', passed: true, trial_id: 'dup-1' }),
      obs({ task: 't1', slice: 's1', passed: true, trial_id: 'dup-1' }),
    ], { draws: 1000 })).toThrow(/Duplicate trial_id/);
    expect(() => buildLaneMatrix([
      obs({ task: 't1', slice: 's1', passed: true, repetition: 1 }),
      obs({ task: 't1', slice: 's1', passed: true, repetition: 1 }),
    ], { draws: 1000 })).toThrow(/Duplicate repetition/);

    // 5. Partial pricing produces per_solve === null (never treats null cost as $0).
    const partialPrice = buildLaneMatrix([
      obs({ task: 't1', slice: 's1', passed: true, cost_usd: 1.0 }),
      obs({ task: 't2', slice: 's1', passed: true, cost_usd: null }),
    ], { draws: 1000, seed: 1 });
    expect(partialPrice.slices[0]!.cost_usd.per_solve).toBeNull();

    // 6. Slice graduation meets_rep_floor requires EVERY scored task to have >= minGraduationReps.
    const oneRepEach = buildLaneMatrix([
      obs({ task: 't1', slice: 's1', passed: true }),
      obs({ task: 't2', slice: 's1', passed: true }),
      obs({ task: 't3', slice: 's1', passed: true }),
    ], { draws: 1000, seed: 1, minGraduationReps: 3 });
    const sliceCand = oneRepEach.graduation_candidates.find((c) => c.kind === 'slice')!;
    expect(sliceCand.meets_rep_floor).toBe(false);

    // 7. Partial regression slice missing a baseline task triggers REG-TASK-COVERAGE-DROP.
    const partialCur = buildLaneMatrix([obs({ task: 't1', slice: 's1', passed: true })], { draws: 1000, seed: 1 });
    const cmpPartial = compareLaneMatrices(partialCur, oneRepEach);
    expect(cmpPartial.ok).toBe(false);
    expect(cmpPartial.alarms.some((a) => a.code === 'REG-TASK-COVERAGE-DROP')).toBe(true);

    // 8. --fail-on-regression without --baseline and unknown CLI flags exit 2.
    const rNoBase = spawnSync(process.execPath, [CLI, '--input', join(sealedDir, 'trials.jsonl'), '--fail-on-regression'], { encoding: 'utf8' });
    expect(rNoBase.status).toBe(2);
    const rUnknown = spawnSync(process.execPath, [CLI, '--input', join(sealedDir, 'trials.jsonl'), '--unknown-flag', '1'], { encoding: 'utf8' });
    expect(rUnknown.status).toBe(2);
  });

  test('sealed object manifests, decoy --manifest bypass refusal, excluded-attempt cost accounting, REG-METRIC-MISSING, and matched-cohort pass drop', () => {
    // 1. Runner object-valued manifest.sealed ({ set, receipt_sha256, receipt }) is refused.
    expect(() => assertNotSealedManifest({
      sealed: { set: 'return-v1', receipt_sha256: 'abc123', receipt: { schema: 'opening/1' } },
      cells: [],
    }, 'manifest.json')).toThrow(/sealed or held-out/);

    // 2. Passing an unsealed --manifest cannot bypass a sealed sibling manifest.json beside --input.
    const sealedRun = mkdtempSync(join(tmp, 'sealed-obj-run-'));
    const decoyManifest = join(tmp, 'decoy-unsealed-manifest.json');
    writeFileSync(join(sealedRun, 'manifest.json'), JSON.stringify({
      sealed: { set: 'heldout-set', receipt_sha256: 'deadbeef' },
      cells: [{ id: 'c1', slice: 's1' }],
    }));
    writeFileSync(join(sealedRun, 'trials.jsonl'), JSON.stringify({ cell: 'c1', task: 'secret-t1', passed: true }) + '\n');
    writeFileSync(decoyManifest, JSON.stringify({ cells: [{ id: 'c1', slice: 's1' }] }));
    const rBypass = spawnSync(process.execPath, [CLI, '--input', join(sealedRun, 'trials.jsonl'), '--manifest', decoyManifest], { encoding: 'utf8' });
    expect(rBypass.status).toBe(2);
    expect(rBypass.stderr).toContain('sealed or held-out');

    // 3. Excluded-attempt spend is included in cost_usd.total and cost_usd.per_solve (docs/methodology.md item 10),
    //    and an unpriced excluded attempt yields per_solve: null rather than silently understating cost.
    const withExclSpend = buildLaneMatrix([
      obs({ task: 't1', slice: 's1', passed: true, cost_usd: 2.0 }),
      obs({ task: 't1', slice: 's1', passed: null, excluded: true, cost_usd: 1.0 }),
    ], { draws: 1000, seed: 1 });
    expect(withExclSpend.slices[0]!.cost_usd.total).toBeCloseTo(3.0, 6);
    expect(withExclSpend.slices[0]!.cost_usd.per_solve).toBeCloseTo(3.0, 6);

    const withUnpricedExcl = buildLaneMatrix([
      obs({ task: 't1', slice: 's1', passed: true, cost_usd: 2.0 }),
      obs({ task: 't1', slice: 's1', passed: null, excluded: true, cost_usd: null }),
    ], { draws: 1000, seed: 1 });
    expect(withUnpricedExcl.slices[0]!.cost_usd.per_solve).toBeNull();

    // 4. REG-METRIC-MISSING fires when baseline had cost/latency telemetry and current drops it to null.
    const baseWithTelemetry = buildLaneMatrix([
      obs({ task: 't1', slice: 's1', passed: true, cost_usd: 1.0, latency_ms: 5000 }),
      obs({ task: 't2', slice: 's1', passed: true, cost_usd: 1.0, latency_ms: 5000 }),
    ], { draws: 1000, seed: 1 });
    const curMissingTelemetry = buildLaneMatrix([
      obs({ task: 't1', slice: 's1', passed: true, cost_usd: null, latency_ms: null }),
      obs({ task: 't2', slice: 's1', passed: true, cost_usd: null, latency_ms: null }),
    ], { draws: 1000, seed: 1 });
    const cmpMissing = compareLaneMatrices(curMissingTelemetry, baseWithTelemetry);
    expect(cmpMissing.ok).toBe(false);
    expect(cmpMissing.alarms.filter((a) => a.code === 'REG-METRIC-MISSING').length).toBe(4);

    // 5. Adding easy passing tasks cannot dilute a >2% drop on the matched baseline task cohort.
    const baseCohort = buildLaneMatrix(
      Array.from({ length: 10 }, (_, i) => obs({ task: `base-${i}`, slice: 's1', passed: true, cost_usd: 1.0, latency_ms: 1000 })),
      { draws: 1000, seed: 1 },
    );
    const dilutedCur = buildLaneMatrix([
      // 1 of 10 baseline tasks fails (matched cohort drops 10 pts: 100% -> 90%)...
      obs({ task: 'base-0', slice: 's1', passed: false, cost_usd: 1.0, latency_ms: 1000 }),
      ...Array.from({ length: 9 }, (_, i) => obs({ task: `base-${i + 1}`, slice: 's1', passed: true, cost_usd: 1.0, latency_ms: 1000 })),
      // ...while 50 easy new tasks pass (overall slice pass@1 is 59/60 = 98.3%, only a 1.7 pt overall drop).
      ...Array.from({ length: 50 }, (_, i) => obs({ task: `easy-${i}`, slice: 's1', passed: true, cost_usd: 1.0, latency_ms: 1000 })),
    ], { draws: 1000, seed: 1 });
    const cmpDiluted = compareLaneMatrices(dilutedCur, baseCohort);
    expect(cmpDiluted.ok).toBe(false);
    const passAlarm = cmpDiluted.alarms.find((a) => a.code === 'REG-PASS-DROP');
    expect(passAlarm).toBeDefined();
    expect(passAlarm!.metric).toBe('pass_at_1_matched');
  });
});
