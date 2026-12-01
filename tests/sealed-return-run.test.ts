// A sealed repo-kind held-out set of return tasks (tasks/repo/<set>/heldout/, the format of tasks/repo/return-v1) planned
// through runner/run.ts with --sealed-root and --opening-receipt, keyless: the toy return task of
// tests/fixtures/return-tasks is sealed as a one-task repo set next to the fixture's multiuser set, preregistered with two
// held-out return cells and a dev plan cell of tasks/multiuser/return, opened, and planned.
//
// Value: protects=plan accepts a held-out return cell of a sealed repo set and reads its task from the opened root's
// tasks/repo/<set>/heldout/<task>/, a dev plan cell shares the run, a repo opening's world is the public world a dev run reads
// and its gbrain image stays public (sealedBrain), and a multiuser opening still reads its root's world and the sealed image;
// fails_when=a repo root is asked for a world/world.json it does not have, the held-out task is read from the checkout, or a
// multiuser root loses its sealed world; why_new=no repo-kind set ran through the runner before the return eval;
// seam=the fixture custody chain (tests/sealed-fixture.ts) and the plan CLI on a throwaway repository; no_claim=a return
// trial itself (tests/return-runner.test.ts) and the shard script (tests/sealed-shard.test.ts).
import { afterAll, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { openSealedContext, sealedBrain } from '../runner/run.ts';
import { DEFAULT_WORLD_PATH } from '../runner/trial/world.ts';
import { sha256 } from '../runner/heldout/sealed.ts';
import { heldoutSet } from '../scripts/seal-heldout.ts';
import { sealSet } from '../scripts/sealed/seal.ts';
import { openRun } from '../scripts/sealed/open.ts';
import { candidate, co, commitPush, makeFixture, register, ROOT, SCRUBBED_ENV, SET as MU_SET, type Fixture } from './sealed-fixture.ts';

const RSET = 'rtoy';
const TASK = 'rt-toy-01';
const PLAN_TASK = 'rp-01-lupine-scanner-switch';
const TOY = join(ROOT, 'tests', 'fixtures', 'return-tasks', 'return-toy', 'dev', TASK);

let f: Fixture | undefined;
afterAll(() => { if (f) rmSync(f.tmp, { recursive: true, force: true }); });
const write = (p: string, s: string) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, s); };

/** The toy return task as a held-out task: split heldout, its two commits packed, and the sealed label seal.ts requires. */
function writeToyHeldout(dir: string) {
  const task = join(dir, 'heldout', TASK);
  cpSync(TOY, task, { recursive: true });
  const toml = join(task, 'task.toml');
  writeFileSync(toml, readFileSync(toml, 'utf8').replace('split = "dev"', 'split = "heldout"'));
  for (const c of ['c0', 'c1']) expect(spawnSync('tar', ['-C', join(task, 'environment', c), '-cf', join(task, 'environment', c + '.tar'), '.'], { env: SCRUBBED_ENV }).status).toBe(0);
  write(join(task, 'environment', 'Dockerfile'), 'FROM scratch\nLABEL harness-eval.sealed=true\n');
}

const cell = (id: string, extra: Record<string, unknown>) => ({ id, harness: 'claude-code', model: 'anthropic:claude-opus-5-5', slice: 'multiuser', repetitions: 1, ceiling: { input_tokens: 1000, output_tokens: 100 }, network: 'internal', ...extra });

function registerReturn(fx: Fixture, runId: string, dir: string, cand: string): string {
  const prereg = {
    schema_version: 1, run_id: runId, question: 'Synthetic sealed return-set fixture, never counted.', tasks: {}, wall_clock_s: { multiuser: 60 }, spend_cap_usd: 1, drop_order: [], minimum_v01: [],
    cells: [
      cell('cc-none', { split: 'heldout', task_set: RSET, memory_mode: 'none' }),
      cell('cc-files', { split: 'heldout', task_set: RSET, memory_mode: 'notes' }),
      cell('cc-plan', { split: 'dev', task_set: 'return', tasks: [PLAN_TASK], native_memory: 'off' }),
    ],
    heldout: { set: RSET, label: 'confirmatory', candidate_sha256: cand, claims: [{ id: 'C1', sentence: 'The notes cell passes more often than the none cell', source: 'comparisons.json', path: 'comparisons', where: { a: 'cc-none', b: 'cc-files' }, rule: 'superiority', direction: 'increase' }] },
  };
  write(join(fx.repo, 'docs', 'benchmarks', dir, 'PREREGISTRATION.md'), '# ' + runId + '\n\nSynthetic fixture.\n');
  write(join(fx.repo, 'docs', 'benchmarks', dir, 'prereg.json'), JSON.stringify(prereg, null, 2) + '\n');
  const reg = join(fx.repo, 'docs', 'benchmarks', 'preregistrations.json');
  const r = JSON.parse(readFileSync(reg, 'utf8'));
  r.experiments.push({ id: runId, preregistration: 'docs/benchmarks/' + dir + '/PREREGISTRATION.md', results: ['docs/benchmarks/' + dir + '/sealed-results/**'] });
  writeFileSync(reg, JSON.stringify(r, null, 2) + '\n');
  const manifest = heldoutSet(RSET, fx.repo).manifest;
  const m = JSON.parse(readFileSync(manifest, 'utf8'));
  m.openings.push({ run_id: runId, status: 'planned', label: 'confirmatory', candidate_sha256: cand });
  writeFileSync(manifest, JSON.stringify(m, null, 2) + '\n');
  commitPush(fx, 'preregister ' + runId);
  return 'docs/benchmarks/' + dir + '/prereg.json';
}

test('a sealed repo set of return tasks plans with --sealed-root, reads its task from the root and keeps the public world; a multiuser root keeps its own', async () => {
  f = await makeFixture(2);
  const fx = f;
  // the dev plan cell's task, from the public checkout, as the return eval's plan cells read it
  cpSync(join(ROOT, 'tasks', 'multiuser', 'return', 'dev', PLAN_TASK), join(fx.repo, 'tasks', 'multiuser', 'return', 'dev', PLAN_TASK), { recursive: true });
  const plain = join(fx.tmp, 'rtoy-plain');
  writeToyHeldout(plain);
  const sealed = await sealSet({ repo: fx.repo, set: RSET, kind: 'repo', tasks: join(plain, 'heldout'), custody: fx.custody, recipient: fx.recipient, gh: fx.gh });
  expect(sealed.manifest.kind).toBe('repo');
  const m = JSON.parse(readFileSync(sealed.manifestPath, 'utf8'));
  Object.assign(m, { opening_budget: 1, alpha_per_opening: 0.025, status: 'open', openings: [], exposures: [] });
  writeFileSync(sealed.manifestPath, JSON.stringify(m, null, 2) + '\n');
  commitPush(fx, 'seal rtoy and add a return plan task');

  const runId = 'rtoy-run', cand = candidate('rtoy');
  const preregPath = registerReturn(fx, runId, '2026-12-01-rtoy-run', cand);
  const root = join(fx.work, 'rtoy-root');
  const opened = await openRun({ repo: fx.repo, prereg: preregPath, ...co(fx), out: root, log: () => undefined });
  expect(opened.receipt).toMatchObject({ kind: 'repo', set: RSET, world_sha256: null, heldout_corpus_sha256: null });
  const receiptPath = join(root, 'opening-receipt.json');

  // plan: the held-out return cells and the dev plan cell share one sealed run
  const out = join(fx.work, 'rtoy-plan');
  const plan = spawnSync('bun', [join(ROOT, 'runner', 'run.ts'), 'plan', '--prereg', preregPath, '--out', out, '--sealed-root', root, '--opening-receipt', receiptPath], { cwd: fx.repo, encoding: 'utf8', env: SCRUBBED_ENV, timeout: 60_000 });
  expect(plan.status, plan.stderr).toBe(0);
  expect(plan.stdout).toContain('SEALED: set ' + RSET + ' opened for run ' + runId);
  expect(plan.stdout + plan.stderr).not.toContain(TASK);
  const manifest = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8')) as { sealed: { set: string; receipt: { kind: string } }; trials: Array<{ cell: string; task: string; task_dir: string }> };
  expect([manifest.sealed.set, manifest.sealed.receipt.kind]).toEqual([RSET, 'repo']);
  expect(manifest.trials.map((t) => [t.cell, t.task, t.task_dir]).sort()).toEqual([
    ['cc-files', TASK, 'tasks/repo/' + RSET + '/heldout/' + TASK],
    ['cc-none', TASK, 'tasks/repo/' + RSET + '/heldout/' + TASK],
    ['cc-plan', PLAN_TASK, 'tasks/multiuser/return/dev/' + PLAN_TASK],
  ]);
  // the held-out task_dir is relative to the root, where the task is (the checkout's heldout/ holds MANIFEST.json only)
  expect(readFileSync(join(root, manifest.trials.find((t) => t.cell === 'cc-none')!.task_dir, 'task.toml'), 'utf8')).toContain('id = "' + TASK + '"');

  // the repo opening reads the public world (the path a dev run uses) and keeps the public gbrain image
  const preregSha = sha256(readFileSync(join(fx.repo, preregPath)));
  const ctx = openSealedContext({ sealedRoot: root, receiptPath, set: RSET, runId, preregSha, candidate: cand, label: 'confirmatory', root: fx.repo });
  expect(ctx.worldPath).toBe(DEFAULT_WORLD_PATH);
  expect(sealedBrain(ctx)).toBeUndefined();

  // a multiuser opening still reads its root's merged world and builds the sealed gbrain image
  const mu = { runId: 'syn-mu-world', dir: '2026-12-01-syn-mu-world', label: 'confirmatory' as const, candidate: candidate('mu') };
  register(fx, mu);
  const muRoot = join(fx.work, 'mu-root');
  await openRun({ repo: fx.repo, prereg: 'docs/benchmarks/' + mu.dir + '/prereg.json', ...co(fx), out: muRoot, log: () => undefined });
  const muCtx = openSealedContext({ sealedRoot: muRoot, receiptPath: join(muRoot, 'opening-receipt.json'), set: MU_SET, runId: mu.runId, preregSha: sha256(readFileSync(join(fx.repo, 'docs', 'benchmarks', mu.dir, 'prereg.json'))), candidate: mu.candidate, label: 'confirmatory', root: fx.repo });
  expect(muCtx.worldPath).toBe(join(muRoot, 'world', 'world.json'));
  expect(sealedBrain(muCtx)).toBe(muCtx);
}, 180_000);
