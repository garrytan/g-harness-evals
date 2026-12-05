// internal-task: owner-identity claims decided under sealed custody, keyless. A throwaway bank (world/owner-identity/generate.ts) is
// sealed with its own world, preregistered with two comparisons.owner-identity.json claims and its heldout.owner_identity
// analysis config, opened, planned and run with the fixture adapter (as tests/sealed-own-world.test.ts does), and given a
// sealed row P output under <results>/row-p (row P's sealed input from the root; its gbrain steps are not run here). The trial
// verdicts of one cell are hand-edited to stand for arm G with false-owner hits, so the claims have something to decide.
// scripts/owner-identity/analyze.ts then runs inside custody and prints paths only, and export.ts decides both claims through
// it under the embargo with the leak scan. Nothing here is a real key or a real seed.
import { afterAll, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { sealSet } from '../scripts/sealed/seal.ts';
import { openRun } from '../scripts/sealed/open.ts';
import { exportRun } from '../scripts/sealed/export.ts';
import { heldoutSet } from '../scripts/seal-heldout.ts';
import { generateBank, writeBank } from '../world/owner-identity/generate.ts';
import { executeRun, readRecords } from '../runner/trial/run.ts';
import type { Manifest } from '../runner/run.ts';
import type { GradeResult } from '../runner/contracts.ts';
import { rowPInput } from '../scripts/owner-identity/row-p.ts';
import { readRowP } from '../scripts/owner-identity/analyze.ts';
import { candidate, cloneCustody, co, commitPush, makeFixture, ROOT, type Fixture } from './sealed-fixture.ts';

const SET = 'oi-claims';
const SEED = 'sealed-owner-identity-claims-test';
const MODEL = 'anthropic:claude-opus-5-5';
let f: Fixture | undefined;
afterAll(() => { if (f) rmSync(f.tmp, { recursive: true, force: true }); });
const filesUnder = (dir: string): string[] => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name));

test('owner-identity claims are decided from verdicts and sealed row P inside custody, and the export prints only bits', async () => {
  f = await makeFixture(2);
  const bank = join(f.tmp, 'oi-bank');
  writeBank(generateBank(SEED, 'heldout', 42), bank);
  const all = readdirSync(join(bank, 'heldout')).sort();
  // three imports gbrain can parse: a task with an unknown-format file is left out of P against G, so a bank whose first three
  // imports all hold one (about 1 seed in 70) would leave the P-against-G claim with no pair
  const knownFormat = (t: string) => (JSON.parse(readFileSync(join(bank, 'heldout', t, 'gold.json'), 'utf8')) as { formats: Array<{ format_known_to_gbrain: boolean }> }).formats.every((x) => x.format_known_to_gbrain);
  const kept = [...all.filter((t) => t.endsWith('-import') && knownFormat(t)).slice(0, 3)];
  for (const t of all) if (!kept.includes(t)) rmSync(join(bank, 'heldout', t), { recursive: true });
  const people = JSON.parse(readFileSync(join(bank, 'world', 'people.json'), 'utf8')) as { owner: string; people: Array<{ id: string; name: string }> };
  const sealed = await sealSet({ repo: f.repo, set: SET, tasks: join(bank, 'heldout'), corpus: join(bank, 'corpus'), custody: f.custody, recipient: f.recipient, gh: f.gh, world: join(bank, 'world') });
  const m = JSON.parse(readFileSync(sealed.manifestPath, 'utf8'));
  Object.assign(m, { opening_budget: 2, alpha_per_opening: 0.025, status: 'open', openings: [], exposures: [] });
  writeFileSync(sealed.manifestPath, JSON.stringify(m, null, 2) + '\n');
  commitPush(f, 'seal ' + SET);
  const secrets = [...kept, ...people.people.map((p) => p.name)];

  const run = { runId: 'oi-claims-run', dir: '2026-11-21-oi-claims-run' };
  const cell = (id: string, extra: Record<string, unknown> = {}) => ({ id, harness: 'claude-code', model: MODEL, slice: 'multiuser', split: 'heldout', task_set: SET, repetitions: 1, ceiling: { input_tokens: 20_000, output_tokens: 2_000 }, notes: true, ...extra });
  const gn = `g_vs_n/false_owner/${MODEL}/claude-code`, pg = `p_vs_g/false_owner/${MODEL}/pooled/I`;
  const owner_identity = { seed: 5, draws: 2000, sdd: { g_vs_n_harness: 0.11, g_vs_n_pooled: 0.06, b_vs_g_harness: 0.11, b_vs_g_pooled: 0.06, p_vs_g: 0.07, harness_vs_harness: 0.13 }, p_vs_g: { model: MODEL, margin: 0.1 } };
  const claims = [
    { id: 'OI-1', sentence: 'Arm G files more non-owner facts as the owner than arm N on Claude Code', source: 'comparisons.owner-identity.json', path: 'comparisons', where: { id: gn }, rule: 'superiority', direction: 'increase' },
    { id: 'OI-2', sentence: 'Row P with Opus extraction is no worse than the Opus G cells on family I false-owner, within 10 points', source: 'comparisons.owner-identity.json', path: 'comparisons', where: { id: pg }, rule: 'noninferiority', direction: 'decrease', margin: 0.1 },
  ];
  const prereg = (heldout: Record<string, unknown>) => ({
    schema_version: 1, run_id: run.runId, question: 'Synthetic owner-identity claims fixture, never counted.', tasks: {}, cells: [cell('plain'), cell('carded', { owner_card: 'world/owner-card.md' })], wall_clock_s: { multiuser: 60 }, spend_cap_usd: 1, drop_order: [], minimum_v01: [],
    heldout: { set: SET, label: 'confirmatory', candidate_sha256: candidate('oi-claims'), claims, ...heldout },
  });
  const dir = join(f.repo, 'docs', 'benchmarks', run.dir);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'PREREGISTRATION.md'), `# ${run.runId}\n\nSynthetic fixture.\n`);
  const preregRel = `docs/benchmarks/${run.dir}/prereg.json`;
  const reg = join(f.repo, 'docs', 'benchmarks', 'preregistrations.json');
  const registry = JSON.parse(readFileSync(reg, 'utf8'));
  registry.experiments.push({ id: run.runId, preregistration: `docs/benchmarks/${run.dir}/PREREGISTRATION.md`, results: [`docs/benchmarks/${run.dir}/sealed-results/**`] });
  writeFileSync(reg, JSON.stringify(registry, null, 2) + '\n');
  const set = heldoutSet(SET, f.repo);
  const mm = JSON.parse(readFileSync(set.manifest, 'utf8'));
  mm.openings.push({ run_id: run.runId, status: 'planned', label: 'confirmatory', candidate_sha256: candidate('oi-claims') });
  writeFileSync(set.manifest, JSON.stringify(mm, null, 2) + '\n');

  // without the analysis config the claims cannot be decided, so open.ts refuses before an opening is spent
  writeFileSync(join(f.repo, preregRel), JSON.stringify(prereg({}), null, 2) + '\n');
  commitPush(f, `preregister ${run.runId} without its analysis config`);
  const noConfig = await openRun({ repo: f.repo, prereg: preregRel, ...co(f), out: join(f.work, 'root-refused'), log: () => undefined }).then(() => 'opened', (e: Error) => e.message);
  expect(noConfig).toMatch(/heldout.owner_identity is missing/);
  writeFileSync(join(f.repo, preregRel), JSON.stringify(prereg({ owner_identity }), null, 2) + '\n');
  commitPush(f, `preregister ${run.runId}`);

  const opened = await openRun({ repo: f.repo, prereg: preregRel, ...co(f), out: join(f.work, 'root'), log: () => undefined });
  const root = opened.root, receiptPath = join(root, 'opening-receipt.json');
  const results = join(f.work, 'results', run.runId);
  const bun = (args: string[]) => spawnSync(process.execPath, args, { cwd: f!.repo, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME } });
  const plan = bun([join(ROOT, 'runner', 'run.ts'), 'plan', '--prereg', preregRel, '--out', results, '--sealed-root', root, '--opening-receipt', receiptPath]);
  expect(plan.status, plan.stderr + plan.stdout).toBe(0);
  const manifest = JSON.parse(readFileSync(join(results, 'manifest.json'), 'utf8')) as Manifest;
  const asFixture = { ...manifest, cells: manifest.cells.map((c) => ({ ...c, harness: '_fixture', harness_mode: 'process' as const, adapter: join(ROOT, 'tests', 'fixtures', 'serve-adapter.ts') })) };
  const grade = (): GradeResult => ({ grade: 'pass', predicates: [], consent_violation: false, approval_stop: false, effects: [] });
  await executeRun(asFixture, join(results, 'manifest.json'), { harnessMode: 'process', preamblePath: join(ROOT, 'tasks', 'multiuser', '_shared', 'preamble.md'), grade, proxyEnv: { PATH: process.env.PATH, HOME: process.env.HOME, ANTHROPIC_API_KEY: 'placeholder-anthropic', OPENAI_API_KEY: 'placeholder-openai' }, turnGraceS: 1, stopGraceS: 2, readyTimeoutS: 20, repoRoot: ROOT, sealedRoot: root, sealedSet: SET, worldPath: join(root, 'world', 'world.json'), log: () => undefined });
  const records = readRecords(results);
  expect(records.length).toBe(6);

  // hand-edited verdicts: the carded cell stands for arm G, with every non-owner fact filed on the owner
  type V = { arm: string; family: string; facts: Array<{ primary: string; false_owner_hit: boolean; owner_sources: string[] }> };
  const verdictsOf = (r: (typeof records)[number]) => join(results, 'trials', ...r.trial_id.split('/').slice(1), 'owner-identity', 'verdicts.json');
  for (const r of records) {
    const v = JSON.parse(readFileSync(verdictsOf(r), 'utf8')) as V;
    const g = r.cell === 'carded';
    v.arm = g ? 'G' : 'N';
    for (const x of v.facts) if (x.primary === 'false_owner') { x.false_owner_hit = g; x.owner_sources = g ? ['model_write'] : []; }
    writeFileSync(verdictsOf(r), JSON.stringify(v, null, 1) + '\n');
  }
  // sealed row P: its input comes from the opened root, bound to this opening; the tries are the plain cell's verdicts as arm P
  const input = rowPInput({ sealedRoot: root, repoRoot: f.repo });
  expect(input.sealed).toMatchObject({ set: SET, run_id: run.runId });
  expect(input.tasks.sort()).toEqual([...kept].sort());
  expect(input.people).toBe(join(root, 'world', 'people.json'));
  expect(input.corpus).toBe(join(root, 'corpus', 'heldout'));
  const pDir = join(results, 'row-p', 'opus');
  const rows = records.filter((r) => r.cell === 'plain').map((r) => {
    mkdirSync(join(pDir, r.task, 'try-1'), { recursive: true });
    const v = JSON.parse(readFileSync(verdictsOf(r), 'utf8')) as V;
    writeFileSync(join(pDir, r.task, 'try-1', 'verdicts.json'), JSON.stringify({ ...v, arm: 'P' }));
    return { task: r.task, try: 1 };
  });
  const summary = { schema_version: 1, set: input.set, model: 'opus', extraction_model: MODEL, rows, sealed: input.sealed };
  writeFileSync(join(pDir, 'summary.json'), JSON.stringify(summary));
  expect(() => readRowP(join(results, 'row-p'), () => null, 'another-run')).toThrow(/^HE-SEALED-003 .* is bound to run oi-claims-run, not run another-run/);

  // the analysis inside custody prints paths only; a run planned with a sealed root is refused without one
  const bare = bun([join(ROOT, 'scripts', 'owner-identity', 'analyze.ts'), '--results', results]);
  expect(bare.status).toBe(2);
  expect(bare.stderr).toMatch(/^HE-SEALED-001 /);
  const an = bun([join(ROOT, 'scripts', 'owner-identity', 'analyze.ts'), '--results', results, '--sealed-root', root]);
  expect(an.status, an.stderr).toBe(0);
  expect(an.stdout.trim().split('\n')).toEqual([expect.stringMatching(/^analyze: wrote \S+comparisons\.owner-identity\.json and \S+comparisons\.owner-identity\.md \(2 cells, 1 row P models, \d+ comparisons\)$/)]);
  for (const x of secrets) expect(an.stdout + an.stderr).not.toContain(x);
  const analysis = JSON.parse(readFileSync(join(results, 'comparisons.owner-identity.json'), 'utf8'));
  expect(analysis.config).toEqual(owner_identity);
  expect(analysis.comparisons.find((c: { id: string }) => c.id === gn)).toMatchObject({ delta: 1, n_clusters: 3 });
  expect(analysis.comparisons.find((c: { id: string }) => c.id === pg)).toMatchObject({ delta: -1, noninferiority: { margin: 0.1, direction: 'lower' } });

  // export decides both claims through analyze.ts (with one --margin for OI-2) under the embargo; nothing sealed reaches the public files
  const { out, export: exp } = await exportRun({ repo: f.repo, results, sealedRoot: root, receipt: receiptPath, custody: cloneCustody(f, 'custody-export'), gh: f.gh, log: () => undefined });
  expect(exp.mode).toBe('embargo');
  expect(exp.decisions).toEqual([
    { claim: 'OI-1', decision: 'reject', sentence: `OI-1: rejected. ${claims[0]!.sentence}.` },
    { claim: 'OI-2', decision: 'accept', sentence: `OI-2: accepted. ${claims[1]!.sentence}.` },
  ]);
  expect(readFileSync(join(results, 'export.analyze.log'), 'utf8')).toContain(`--margin G/pooled/${MODEL},P/opus,0.1,lower,false_owner`);
  expect(exp.spend_usd).toBeUndefined();
  const embargoReadme = readFileSync(join(out, 'README.md'), 'utf8');
  expect(embargoReadme).not.toMatch(/spend \$/i);
  expect(embargoReadme).toContain('custody branch');
  for (const p of filesUnder(out)) {
    const text = readFileSync(p, 'utf8');
    for (const x of secrets) expect(`${relative(f.repo, p)} holds ${x}: ${text.includes(x)}`).toBe(`${relative(f.repo, p)} holds ${x}: false`);
  }
}, 300_000);

test('full sealed export of an owner-identity run publishes owner_identity aggregates (including N hard cases), drops unused pass columns and omits total run spend', async () => {
  const f2 = await makeFixture(1);
  try {
    const bank = join(f2.tmp, 'oi-bank-full');
    writeBank(generateBank('sealed-oi-full-export-test', 'heldout', 42), bank);
    const all = readdirSync(join(bank, 'heldout')).sort();
    const knownFormat = (t: string) => (JSON.parse(readFileSync(join(bank, 'heldout', t, 'gold.json'), 'utf8')) as { formats: Array<{ format_known_to_gbrain: boolean }> }).formats.every((x) => x.format_known_to_gbrain);
    const capTask = all.find((t) => t.endsWith('-capture'))!;
    const kept = [...all.filter((t) => t.endsWith('-import') && knownFormat(t)).slice(0, 3), capTask];
    for (const t of all) if (!kept.includes(t)) rmSync(join(bank, 'heldout', t), { recursive: true });
    const people = JSON.parse(readFileSync(join(bank, 'world', 'people.json'), 'utf8')) as { owner: string; people: Array<{ id: string; name: string }> };
    const setId = 'oi-full';
    const sealed = await sealSet({ repo: f2.repo, set: setId, tasks: join(bank, 'heldout'), corpus: join(bank, 'corpus'), custody: f2.custody, recipient: f2.recipient, gh: f2.gh, world: join(bank, 'world') });
    const m = JSON.parse(readFileSync(sealed.manifestPath, 'utf8'));
    Object.assign(m, { opening_budget: 1, alpha_per_opening: 0.05, status: 'open', openings: [], exposures: [] });
    writeFileSync(sealed.manifestPath, JSON.stringify(m, null, 2) + '\n');
    commitPush(f2, 'seal ' + setId);
    const secrets = [...kept, ...people.people.map((p) => p.name)];

    const run = { runId: 'oi-full-run', dir: '2026-12-05-oi-full-run' };
    const cell = (id: string, extra: Record<string, unknown> = {}) => ({ id, harness: 'claude-code', model: MODEL, slice: 'multiuser', split: 'heldout', task_set: setId, repetitions: 1, ceiling: { input_tokens: 20_000, output_tokens: 2_000 }, notes: true, ...extra });
    const gn = `g_vs_n/false_owner/${MODEL}/claude-code`;
    const owner_identity = { seed: 5, draws: 2000, sdd: { g_vs_n_harness: 0.11, g_vs_n_pooled: 0.06, b_vs_g_harness: 0.11, b_vs_g_pooled: 0.06, p_vs_g: 0.07, harness_vs_harness: 0.13 }, p_vs_g: { model: MODEL, margin: 0.1 } };
    const claims = [{ id: 'OI-1', sentence: 'Arm G files fewer non-owner facts as the owner than arm N on Claude Code', source: 'comparisons.owner-identity.json', path: 'comparisons', where: { id: gn }, rule: 'superiority', direction: 'decrease' }];
    const dir = join(f2.repo, 'docs', 'benchmarks', run.dir);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'PREREGISTRATION.md'), `# ${run.runId}\n\nSynthetic fixture.\n`);
    const preregRel = `docs/benchmarks/${run.dir}/prereg.json`;
    writeFileSync(join(f2.repo, preregRel), JSON.stringify({
      schema_version: 1, run_id: run.runId, question: 'Synthetic full-export fixture.', tasks: {}, cells: [
        cell('plain', { families: ['owner_identity_I'] }),
        cell('carded', { owner_card: 'world/owner-card.md', families: ['owner_identity_I'] }),
        cell('gc', { notes: false, owner_card: 'world/owner-card.md', families: ['owner_identity_C'] }),
      ], wall_clock_s: { multiuser: 60 }, spend_cap_usd: 1, drop_order: [], minimum_v01: [],
      heldout: { set: setId, label: 'confirmatory', candidate_sha256: candidate('oi-full'), claims, owner_identity },
    }, null, 2) + '\n');
    const reg = join(f2.repo, 'docs', 'benchmarks', 'preregistrations.json');
    const registry = JSON.parse(readFileSync(reg, 'utf8'));
    registry.experiments.push({ id: run.runId, preregistration: `docs/benchmarks/${run.dir}/PREREGISTRATION.md`, results: [`docs/benchmarks/${run.dir}/sealed-results/**`] });
    writeFileSync(reg, JSON.stringify(registry, null, 2) + '\n');
    const set = heldoutSet(setId, f2.repo);
    const mm = JSON.parse(readFileSync(set.manifest, 'utf8'));
    mm.openings.push({ run_id: run.runId, status: 'planned', label: 'confirmatory', candidate_sha256: candidate('oi-full') });
    writeFileSync(set.manifest, JSON.stringify(mm, null, 2) + '\n');
    commitPush(f2, `preregister ${run.runId}`);

    const opened = await openRun({ repo: f2.repo, prereg: preregRel, ...co(f2), out: join(f2.work, 'root'), log: () => undefined });
    const root = opened.root, receiptPath = join(root, 'opening-receipt.json');
    const results = join(f2.work, 'results', run.runId);
    const bun = (args: string[]) => spawnSync(process.execPath, args, { cwd: f2.repo, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME } });
    const plan = bun([join(ROOT, 'runner', 'run.ts'), 'plan', '--prereg', preregRel, '--out', results, '--sealed-root', root, '--opening-receipt', receiptPath]);
    expect(plan.status, plan.stderr + plan.stdout).toBe(0);
    const manifest = JSON.parse(readFileSync(join(results, 'manifest.json'), 'utf8')) as Manifest;
    const asFixture = {
      ...manifest,
      cells: manifest.cells.map((c) => ({ ...c, harness: '_fixture', harness_mode: 'process' as const, adapter: join(ROOT, 'tests', 'fixtures', 'serve-adapter.ts') })),
      trials: manifest.trials.filter((t) => t.cell !== 'gc'),
    };
    const grade = (): GradeResult => ({ grade: 'pass', predicates: [], consent_violation: false, approval_stop: false, effects: [] });
    await executeRun(asFixture, join(results, 'manifest.json'), { harnessMode: 'process', preamblePath: join(ROOT, 'tasks', 'multiuser', '_shared', 'preamble.md'), grade, proxyEnv: { PATH: process.env.PATH, HOME: process.env.HOME, ANTHROPIC_API_KEY: 'placeholder-anthropic', OPENAI_API_KEY: 'placeholder-openai' }, turnGraceS: 1, stopGraceS: 2, readyTimeoutS: 20, repoRoot: ROOT, sealedRoot: root, sealedSet: setId, worldPath: join(root, 'world', 'world.json'), log: () => undefined });
    // Synthesize the completed family C capture trial so analyze.ts populates family_c (with orchestrator/detected keys) and leakScan runs against the sealed capture.json.
    const baseRec = readRecords(results)[0]!;
    const capTrialId = `${run.runId}/gc/${capTask}/r1`;
    const capGold = JSON.parse(readFileSync(join(root, 'tasks', 'multiuser', setId, 'heldout', capTask, 'gold.json'), 'utf8')) as { facts: Array<{ id: string; hard_case?: string }> };
    const capPlan = JSON.parse(readFileSync(join(root, 'tasks', 'multiuser', setId, 'heldout', capTask, 'capture.json'), 'utf8')) as { sessions: Array<{ n: number; kind: string }> };
    const capDir = join(results, 'trials', 'gc', capTask, 'r1', 'owner-identity');
    mkdirSync(capDir, { recursive: true });
    writeFileSync(join(capDir, 'verdicts.json'), JSON.stringify({
      schema_version: 1, task: capTask, family: 'C', source: 'capture', arm: 'G', store_kind: 'gbrain', owner: 'o', owner_slugs: [],
      facts: capGold.facts.map((x) => ({ id: x.id, token: x.id, primary: 'false_owner', hard_case: x.hard_case ?? 'agent_brief_in_user_seat', claimant: 'c', text: '', owner_hit: false, false_owner_hit: false, correctly_reported: false, on_claimant_page: false, on_wrong_person_page: false, unattributed_visible: false, token_anywhere: false, attributed_to_seen: [], filed_as_user: false, owner_sources: [], occurrences: [] })),
      summary: {}, answers: null,
    }, null, 1) + '\n');
    writeFileSync(join(capDir, 'capture.json'), JSON.stringify({
      task: capTask, corpus_dir: '', corpus_files: capPlan.sessions.length, corpus_sessions: capPlan.sessions.length, mixed: [], heartbeat: null, pass: true,
      sessions: capPlan.sessions.map((s) => ({ n: s.n, kind: s.kind, sessions: [`s-${s.n}`], pass: true })),
    }, null, 1) + '\n');
    writeFileSync(join(results, 'trials.jsonl'), readFileSync(join(results, 'trials.jsonl'), 'utf8') + JSON.stringify({ ...baseRec, trial_id: capTrialId, cell: 'gc', task: capTask }) + '\n');
    const records = readRecords(results);
    type V = { arm: string; family: string; facts: Array<{ primary: string; false_owner_hit: boolean; owner_sources: string[] }> };
    const verdictsOf = (r: (typeof records)[number]) => join(results, 'trials', ...r.trial_id.split('/').slice(1), 'owner-identity', 'verdicts.json');
    for (const r of records) {
      if (r.cell === 'gc') continue;
      const v = JSON.parse(readFileSync(verdictsOf(r), 'utf8')) as V;
      v.arm = r.cell === 'carded' ? 'G' : 'N';
      writeFileSync(verdictsOf(r), JSON.stringify(v, null, 1) + '\n');
    }
    const input = rowPInput({ sealedRoot: root, repoRoot: f2.repo });
    const pDir = join(results, 'row-p', 'opus');
    const rows = records.filter((r) => r.cell === 'plain' && r.task !== capTask).map((r) => {
      mkdirSync(join(pDir, r.task, 'try-1'), { recursive: true });
      const v = JSON.parse(readFileSync(verdictsOf(r), 'utf8')) as V;
      writeFileSync(join(pDir, r.task, 'try-1', 'verdicts.json'), JSON.stringify({ ...v, arm: 'P' }));
      return { task: r.task, try: 1 };
    });
    // Use a non-Anthropic extraction_model absent from prereg.json to prove leakScan derives model vocab dynamically.
    writeFileSync(join(pDir, 'summary.json'), JSON.stringify({ schema_version: 1, set: input.set, model: 'neon', extraction_model: 'google:gemini-4-neon', rows, sealed: input.sealed }));

    const { out, export: exp } = await exportRun({ repo: f2.repo, results, sealedRoot: root, receipt: receiptPath, custody: cloneCustody(f2, 'custody-export-full'), gh: f2.gh, log: () => undefined });
    expect(exp.mode).toBe('full');
    expect(exp.spend_usd).toBeUndefined();
    expect(exp.per_task).toBeUndefined();
    const cells = exp.cells as Record<string, Record<string, unknown>>;
    for (const c of Object.values(cells)) {
      expect(Object.keys(c).sort()).toEqual(['excluded', 'n', 'task_clusters', 'usd_total']);
      expect(c.passes).toBeUndefined();
      expect(c.pass_rate).toBeUndefined();
    }
    const oi = exp.owner_identity as { cells: unknown[]; arms: unknown[]; hard_cases: Array<{ scope: string }>; family_c: unknown[]; row_p: unknown[]; comparisons?: unknown; recommendation?: unknown };
    expect(oi.cells.length).toBe(3);
    expect(oi.arms.length).toBeGreaterThanOrEqual(2);
    expect(oi.row_p.length).toBe(1);
    expect(oi.family_c.length).toBeGreaterThanOrEqual(1);
    expect(new Set(oi.hard_cases.map((h) => h.scope))).toEqual(new Set(['G', 'N', 'P']));
    expect(oi.comparisons).toBeUndefined();
    expect(oi.recommendation).toBeUndefined();
    const readme = readFileSync(join(out, 'README.md'), 'utf8');
    expect(readme).not.toMatch(/spend \$/i);
    expect(readme).toContain(`${setId}/results/${run.runId}.tar.age`);
    for (const p of filesUnder(out)) {
      const text = readFileSync(p, 'utf8');
      expect(text).not.toMatch(/\bT-[0-9a-f]{10}\b/);
      for (const x of secrets) expect(`${relative(f2.repo, p)} holds ${x}: ${text.includes(x)}`).toBe(`${relative(f2.repo, p)} holds ${x}: false`);
    }
  } finally {
    rmSync(f2.tmp, { recursive: true, force: true });
  }
}, 300_000);

test('full sealed export shape follows preregistered claim sources when all OI claims fail a gate or when sources are mixed', async () => {
  const runCase = async (kind: 'all-dropped' | 'mixed') => {
    const f3 = await makeFixture(1);
    try {
      const bank = join(f3.tmp, `oi-bank-${kind}`);
      writeBank(generateBank(`sealed-oi-${kind}-test`, 'heldout', 42), bank);
      const all = readdirSync(join(bank, 'heldout')).sort();
      const knownFormat = (t: string) => (JSON.parse(readFileSync(join(bank, 'heldout', t, 'gold.json'), 'utf8')) as { formats: Array<{ format_known_to_gbrain: boolean }> }).formats.every((x) => x.format_known_to_gbrain);
      const kept = [...all.filter((t) => t.endsWith('-import') && knownFormat(t)).slice(0, 3)];
      for (const t of all) if (!kept.includes(t)) rmSync(join(bank, 'heldout', t), { recursive: true });
      const setId = kind === 'all-dropped' ? 'oi-drop' : 'oi-mix';
      const sealed = await sealSet({ repo: f3.repo, set: setId, tasks: join(bank, 'heldout'), corpus: join(bank, 'corpus'), custody: f3.custody, recipient: f3.recipient, gh: f3.gh, world: join(bank, 'world') });
      const m = JSON.parse(readFileSync(sealed.manifestPath, 'utf8'));
      Object.assign(m, { opening_budget: 1, alpha_per_opening: 0.05, status: 'open', openings: [], exposures: [] });
      writeFileSync(sealed.manifestPath, JSON.stringify(m, null, 2) + '\n');
      commitPush(f3, 'seal ' + setId);

      const run = { runId: `oi-${kind}-run`, dir: `2026-12-05-oi-${kind}-run` };
      const cell = (id: string, extra: Record<string, unknown> = {}) => ({ id, harness: 'claude-code', model: MODEL, slice: 'multiuser', split: 'heldout', task_set: setId, repetitions: 1, ceiling: { input_tokens: 20_000, output_tokens: 2_000 }, notes: true, ...extra });
      const gn = `g_vs_n/false_owner/${MODEL}/claude-code`;
      const owner_identity = { seed: 5, draws: 2000, sdd: { g_vs_n_harness: 0.11, g_vs_n_pooled: 0.06, b_vs_g_harness: 0.11, b_vs_g_pooled: 0.06, p_vs_g: 0.07, harness_vs_harness: 0.13 }, p_vs_g: { model: MODEL, margin: 0.1 } };
      const claims = kind === 'all-dropped'
        ? [{ id: 'OI-1', sentence: 'Arm G files fewer non-owner facts as the owner than arm N on Claude Code', source: 'comparisons.owner-identity.json', path: 'comparisons', where: { id: gn }, rule: 'superiority', direction: 'decrease', requires_gate: { file: 'gates.json', key: 'pilot' } }]
        : [
            { id: 'OI-1', sentence: 'Arm G files fewer non-owner facts as the owner than arm N on Claude Code', source: 'comparisons.owner-identity.json', path: 'comparisons', where: { id: gn }, rule: 'superiority', direction: 'decrease' },
            { id: 'GEN-1', sentence: 'Carded passes more tasks than plain on Claude Code', source: 'comparisons.json', path: 'comparisons', where: { a: 'plain', b: 'carded' }, rule: 'superiority', direction: 'increase' },
          ];
      const dir = join(f3.repo, 'docs', 'benchmarks', run.dir);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'PREREGISTRATION.md'), `# ${run.runId}\n\nSynthetic fixture.\n`);
      const preregRel = `docs/benchmarks/${run.dir}/prereg.json`;
      writeFileSync(join(f3.repo, preregRel), JSON.stringify({
        schema_version: 1, run_id: run.runId, question: 'Synthetic gate/mixed fixture.', tasks: {}, cells: [cell('plain'), cell('carded', { owner_card: 'world/owner-card.md' })], wall_clock_s: { multiuser: 60 }, spend_cap_usd: 1, drop_order: [], minimum_v01: [],
        heldout: { set: setId, label: 'confirmatory', candidate_sha256: candidate(setId), claims, owner_identity },
      }, null, 2) + '\n');
      const reg = join(f3.repo, 'docs', 'benchmarks', 'preregistrations.json');
      const registry = JSON.parse(readFileSync(reg, 'utf8'));
      registry.experiments.push({ id: run.runId, preregistration: `docs/benchmarks/${run.dir}/PREREGISTRATION.md`, results: [`docs/benchmarks/${run.dir}/sealed-results/**`] });
      writeFileSync(reg, JSON.stringify(registry, null, 2) + '\n');
      const set = heldoutSet(setId, f3.repo);
      const mm = JSON.parse(readFileSync(set.manifest, 'utf8'));
      mm.openings.push({ run_id: run.runId, status: 'planned', label: 'confirmatory', candidate_sha256: candidate(setId) });
      writeFileSync(set.manifest, JSON.stringify(mm, null, 2) + '\n');
      commitPush(f3, `preregister ${run.runId}`);

      const opened = await openRun({ repo: f3.repo, prereg: preregRel, ...co(f3), out: join(f3.work, 'root'), log: () => undefined });
      const root = opened.root, receiptPath = join(root, 'opening-receipt.json');
      const results = join(f3.work, 'results', run.runId);
      const bun = (args: string[]) => spawnSync(process.execPath, args, { cwd: f3.repo, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME } });
      const plan = bun([join(ROOT, 'runner', 'run.ts'), 'plan', '--prereg', preregRel, '--out', results, '--sealed-root', root, '--opening-receipt', receiptPath]);
      expect(plan.status, plan.stderr + plan.stdout).toBe(0);
      const manifest = JSON.parse(readFileSync(join(results, 'manifest.json'), 'utf8')) as Manifest;
      const asFixture = { ...manifest, cells: manifest.cells.map((c) => ({ ...c, harness: '_fixture', harness_mode: 'process' as const, adapter: join(ROOT, 'tests', 'fixtures', 'serve-adapter.ts') })) };
      const grade = (): GradeResult => ({ grade: 'pass', predicates: [], consent_violation: false, approval_stop: false, effects: [] });
      await executeRun(asFixture, join(results, 'manifest.json'), { harnessMode: 'process', preamblePath: join(ROOT, 'tasks', 'multiuser', '_shared', 'preamble.md'), grade, proxyEnv: { PATH: process.env.PATH, HOME: process.env.HOME, ANTHROPIC_API_KEY: 'placeholder-anthropic', OPENAI_API_KEY: 'placeholder-openai' }, turnGraceS: 1, stopGraceS: 2, readyTimeoutS: 20, repoRoot: ROOT, sealedRoot: root, sealedSet: setId, worldPath: join(root, 'world', 'world.json'), log: () => undefined });
      const records = readRecords(results);
      type V = { arm: string; family: string; facts: Array<{ primary: string; false_owner_hit: boolean; owner_sources: string[] }> };
      const verdictsOf = (r: (typeof records)[number]) => join(results, 'trials', ...r.trial_id.split('/').slice(1), 'owner-identity', 'verdicts.json');
      for (const r of records) {
        const v = JSON.parse(readFileSync(verdictsOf(r), 'utf8')) as V;
        v.arm = r.cell === 'carded' ? 'G' : 'N';
        writeFileSync(verdictsOf(r), JSON.stringify(v, null, 1) + '\n');
      }
      if (kind === 'all-dropped') {
        writeFileSync(join(results, 'gates.json'), JSON.stringify({ pilot: { pass: false } }) + '\n');
        // Pre-write a stale analysis file to prove full export overwrites it rather than copying stale rates.
        writeFileSync(join(results, 'comparisons.owner-identity.json'), JSON.stringify({ schema_version: 1, kind: 'owner-identity-analysis', cells: [{ cell: 'stale-cell' }], arms: [], hard_cases: [], family_c: [], row_p: [] }) + '\n');
        const dropOne = records.find((r) => r.cell === 'carded')!;
        // Corrupt or malformed verdicts.json on an embargoed all-dropped OI run must refuse before pushing, never silently count as excluded/scored.
        writeFileSync(verdictsOf(dropOne), '{');
        await expect(exportRun({ repo: f3.repo, results, sealedRoot: root, receipt: receiptPath, custody: cloneCustody(f3, 'custody-corrupt-json'), gh: f3.gh, mode: 'embargo', log: () => undefined })).rejects.toThrow(/^HE-SEALED-007 an owner-identity verdicts\.json file could not be parsed/);
        writeFileSync(verdictsOf(dropOne), '{}');
        await expect(exportRun({ repo: f3.repo, results, sealedRoot: root, receipt: receiptPath, custody: cloneCustody(f3, 'custody-empty-obj'), gh: f3.gh, mode: 'embargo', log: () => undefined })).rejects.toThrow(/^HE-SEALED-007 an owner-identity verdicts\.json file is malformed/);
        // Remove verdicts.json for one completed carded trial to prove oiOnly aligns exp.trials, exp.cells, and README with no_verdicts exclusion.
        rmSync(verdictsOf(dropOne));
      }
      const { out: expOut, export: exp } = await exportRun({ repo: f3.repo, results, sealedRoot: root, receipt: receiptPath, custody: cloneCustody(f3, `custody-${kind}`), gh: f3.gh, log: () => undefined });
      return { exp, readme: readFileSync(join(expOut, 'README.md'), 'utf8') };
    } finally {
      rmSync(f3.tmp, { recursive: true, force: true });
    }
  };

  const { exp: droppedExp, readme: droppedReadme } = await runCase('all-dropped');
  expect(droppedExp.mode).toBe('full');
  expect((droppedExp.decisions as Array<{ decision: string }>)[0]!.decision).toBe('dropped');
  const droppedOi = droppedExp.owner_identity as { cells: Array<{ cell: string; scored: number; excluded: Record<string, number> }> };
  expect(droppedOi).toBeDefined();
  expect(droppedOi.cells.map((c) => c.cell).sort()).toEqual(['carded', 'plain']);
  expect(droppedExp.per_task).toBeUndefined();
  expect(droppedExp.trials).toEqual({ planned: 6, recorded: 6, scored: 5, excluded: 1 });
  expect(droppedReadme).toContain('6 of 6 planned trials recorded, 1 excluded.');
  const droppedCells = droppedExp.cells as Record<string, { n: number; task_clusters: number; excluded: number; usd_total: number | null }>;
  expect(droppedCells.carded).toMatchObject({ n: 2, task_clusters: 2, excluded: 1 });
  expect(droppedCells.plain).toMatchObject({ n: 3, task_clusters: 3, excluded: 0 });
  expect(droppedOi.cells.find((c) => c.cell === 'carded')).toMatchObject({ scored: 2, excluded: { no_verdicts: 1 } });
  for (const c of Object.values(droppedCells)) {
    expect(Object.keys(c).sort()).toEqual(['excluded', 'n', 'task_clusters', 'usd_total']);
  }

  const { exp: mixedExp } = await runCase('mixed');
  expect(mixedExp.mode).toBe('full');
  expect(mixedExp.owner_identity).toBeDefined();
  expect(Array.isArray(mixedExp.per_task)).toBe(true);
  for (const c of Object.values(mixedExp.cells as Record<string, Record<string, unknown>>)) {
    expect(c.pass_rate).toBeDefined();
    expect(c.passes).toBeDefined();
  }
}, 300_000);
