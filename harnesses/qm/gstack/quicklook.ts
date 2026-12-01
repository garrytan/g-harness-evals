#!/usr/bin/env bun
// Quick look for a gstack QM edition revision (internal-task, R112): one command that runs an edition commit against plain QM
// (the R44 no-gstack arm) on Claude Opus 5.5 and GPT-6.2 Sol, on a fixed slice of a review bank, through the metering
// proxy under a lease of at most $100, and grades the replies with review-grade/4.1. It publishes no number: its report only
// says whether a revision shows a gain worth a full counted rerun.
//
//   bun harnesses/qm/gstack/quicklook.ts --edition-sha <gstack sha> --attempt <n> --qm-commit <yc-software/qm sha>
//       --bank <bank.json> --seed-file <seed> [--slice <slice.json>] [--reps 3] [--seed 4173]
//       --ledger <ledger.sqlite> --lease-usd <usd, at most 100> [--new-run] [--work <dir>] [--out <dir>] [--skip-build]
//   bun harnesses/qm/gstack/quicklook.ts --dry-run --edition-sha <sha> --qm-commit <sha> [--work <dir>] [--out <dir>]
//
// The trial loop, the arms, the clean-arm check and the exposure counts are s1e-probe.ts's (runTrial, s1e-count.ts); this
// file adds the quick-look inputs: the edition by commit, QM built at --qm-commit (QM main at launch, CREW), the models
// under test today and their QM housekeeping models, tasks generated from the bank and seed outside the checkout, a slice,
// and the cap. --dry-run runs one test-only review task per arm and model against the scripted fakes, keyless and $0.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { generate, type KeyRecord } from './edition-fixture.ts';
import { imageInfo, lockHost, DUMMY_KEY_PREFIX } from './qm-stack.ts';
import { buildFixture } from './s1-fixture.ts';
import { APPROVAL_PROBE, build, MEMBER, DRY_RUN_TASKS, dryRunChecks, dryRunScript, empty, inputProblems, names, newSince, nextAttempts, preflight, readEdition, runTrial } from './s1e-probe.ts';
import { layerBundle, summarize, trialPlan, type Task, type TurnRecord } from './s1e-count.ts';
import { RunProxy } from '../../../runner/trial/proxy.ts';
import { CAPTURE_DUMMY_KEYS } from '../../../runner/trial/capture.ts';
import { startFakeAnthropic, type FakeAnthropic, type Turn } from '../../../scripts/gsta-135/fake-anthropic.ts';
import { startFakeResponses, type Turn as ResponsesTurn } from '../../../tests/fixtures/fake-responses.ts';

export const QUICKLOOK_CAP_USD = 100;
export const RUN_PREFIX = 'qm-review-quicklook';
/** The models under test (R54) and the housekeeping models QM calls for each at main d6927cb8: the provider's auxiliary
 *  model (src/model/pi-models.ts auxiliaryModelFor) and, for Anthropic, the session-title model TITLE_MODEL_ID. Metered,
 *  never an arm (CREW, harness housekeeping models). */
export const QL_MODELS = {
  opus: { model: 'anthropic:claude-opus-5-5', housekeeping: ['anthropic:claude-haiku-5-5', 'anthropic:claude-sonnet-5-5'] },
  sol: { model: 'openai:gpt-6.2-sol', housekeeping: ['openai:gpt-5.6-luna'] },
} as const;
const EDITION_REPO = 'https://github.com/garrytan/gstack';
const SHA = /^[0-9a-f]{40}$/;
const sha256 = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');

/** Why the quick-look inputs can't run, or null. */
export function quicklookProblem(o: { dryRun: boolean; editionSha?: string; qmCommit?: string; attempt: number; leaseUsd: number; reps: number }): string | null {
  if (!o.editionSha || !SHA.test(o.editionSha)) return '--edition-sha needs a full 40-character gstack commit';
  if (!o.qmCommit || !SHA.test(o.qmCommit)) return '--qm-commit needs the full 40-character yc-software/qm commit (QM main at launch)';
  if (o.dryRun) return null;
  if (!(Number.isInteger(o.attempt) && o.attempt >= 0)) return '--attempt needs a whole number (0 is the baseline on the current edition)';
  if (!(o.leaseUsd > 0 && o.leaseUsd <= QUICKLOOK_CAP_USD)) return '--lease-usd must be above 0 and at most ' + QUICKLOOK_CAP_USD + ' (R112)';
  if (!(Number.isInteger(o.reps) && o.reps > 0)) return '--reps must be a positive integer';
  return null;
}

/** The task records the slice keeps, in the slice's order; every id must exist. */
export function sliceTasks<T extends { id: string }>(tasks: T[], slice: string[] | null): T[] {
  if (!slice) return tasks;
  const missing = slice.filter((id) => !tasks.some((t) => t.id === id));
  if (missing.length) throw new Error('quicklook: the slice names tasks the bank does not make: ' + missing.join(', '));
  return slice.map((id) => tasks.find((t) => t.id === id)!);
}

function editionAt(work: string, sha: string): string {
  const dir = join(work, 'gstack-edition-' + sha.slice(0, 12));
  const git = (...a: string[]) => spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', GIT_TERMINAL_PROMPT: '0' } });
  if (git('rev-parse', 'HEAD').stdout.trim() === sha && !git('status', '--porcelain', '--', 'qm').stdout.trim()) return dir;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  git('init', '-q');
  const f = git('fetch', '-q', '--depth', '1', EDITION_REPO, sha);
  if (f.status !== 0 || git('checkout', '-q', 'FETCH_HEAD').status !== 0) throw new Error('quicklook: could not fetch gstack ' + sha + ': ' + f.stderr);
  return dir;
}

function arg(name: string): string | undefined { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; }
const has = (name: string) => process.argv.includes(name);

async function main(): Promise<number> {
  const dryRun = has('--dry-run');
  const editionSha = arg('--edition-sha'), qmCommit = arg('--qm-commit');
  const attempt = Number(arg('--attempt') ?? (dryRun ? 0 : NaN));
  const reps = Number(arg('--reps') ?? (dryRun ? 1 : 3));
  const leaseUsd = Number(arg('--lease-usd') ?? (dryRun ? 5 : NaN));
  const seed = Number(arg('--seed') ?? 4173);
  const fail = (m: string) => { console.error('quicklook: ' + m); return 2; };
  const bad = quicklookProblem({ dryRun, editionSha, qmCommit, attempt, leaseUsd, reps });
  if (bad) return fail(bad);
  const work = resolve(arg('--work') ?? join(homedir(), '.capy', 'work', 'qm-quicklook'));
  const results = resolve(arg('--out') ?? join(work, dryRun ? 'dry-run-results' : 'attempt-' + attempt));
  const runId = dryRun ? 'anatomy-capture-' + RUN_PREFIX + '-dry-run' : RUN_PREFIX + '-attempt-' + attempt + '-' + editionSha!.slice(0, 8);
  const ledgerPath = dryRun ? join(work, 'ledger.sqlite') : arg('--ledger');
  if (!dryRun && (!ledgerPath || !existsSync(ledgerPath))) return fail('a paid run needs --ledger <an initialised ledger>');
  const unlock = lockHost(['work-' + sha256(work).slice(0, 12)]);
  process.on('exit', unlock);
  mkdirSync(results, { recursive: true });
  const runFile = join(results, 'run.json');
  if (dryRun && existsSync(runFile) && (JSON.parse(readFileSync(runFile, 'utf8')) as { run_id?: string }).run_id !== runId) return fail(runFile + ' records a paid quick look; a dry run needs another --out');
  if (dryRun) for (const f of ['run.json', 'turns.jsonl', 'summary.json']) rmSync(join(results, f), { force: true });

  const loaded = readEdition(editionAt(work, editionSha!), join(work, 'deploy'));
  const { skills: edition, markers, tools: editionTools } = loaded;
  let tasks: Task[];
  let keys: Record<string, KeyRecord> = {};
  let bankSha: string | null = null, seedSha: string | null = null;
  if (dryRun) {
    tasks = DRY_RUN_TASKS.filter((t) => t.family === 'review').map((t) => ({ ...t, repo_dir: join(work, 'dry-run-tasks', t.id, 'repo') }));
    for (const t of tasks) buildFixture(t.repo_dir);
  } else {
    const bankPath = arg('--bank'), seedPath = arg('--seed-file');
    if (!bankPath || !seedPath) return fail('a paid run needs --bank <bank.json> and --seed-file <seed>');
    const bankText = readFileSync(resolve(bankPath), 'utf8');
    const seedText = readFileSync(resolve(seedPath), 'utf8');
    bankSha = sha256(bankText);
    seedSha = sha256(seedText);
    const genDir = join(work, 'tasks-' + bankSha.slice(0, 12));
    rmSync(genDir, { recursive: true, force: true });
    const gen = generate(bankText, seedText, genDir);
    const slice = arg('--slice') ? (JSON.parse(readFileSync(resolve(arg('--slice')!), 'utf8')) as { tasks: string[] }).tasks : null;
    tasks = sliceTasks(gen.tasks.filter((t) => t.family === 'review'), slice) as Task[];
    keys = Object.fromEntries(tasks.map((t) => [t.id, gen.keys[t.id]!]));
  }
  const problems = inputProblems(tasks, edition, markers);
  if (problems.length) return fail('inputs: ' + problems.join('; '));

  const arms = ['plain', 'edition'] as const;
  const models = ['opus', 'sol'] as const;
  const design = { run_id: runId, attempt, edition_sha: editionSha, edition_manifest_sha256: loaded.manifest_sha256, layer_sha256: sha256(JSON.stringify(layerBundle(edition, editionTools))), qm_commit: qmCommit, qm_commit_date: arg('--qm-commit-date') ?? null, bank_sha256: bankSha, seed_file_sha256: seedSha, tasks: tasks.map((t) => t.id), seed, arms, models: models.map((m) => QL_MODELS[m].model), reps, lease_usd: leaseUsd };
  if (existsSync(runFile) && readFileSync(runFile, 'utf8') !== JSON.stringify(design, null, 2) + '\n') return fail(runFile + ' records another quick look; pass another --out');
  writeFileSync(runFile, JSON.stringify(design, null, 2) + '\n');
  if (!dryRun) writeFileSync(join(results, 'keys.json'), JSON.stringify(keys, null, 2) + '\n');
  const turnsFile = join(results, 'turns.jsonl');
  const prior = (existsSync(turnsFile) ? readFileSync(turnsFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []) as TurnRecord[];
  const plan = trialPlan(tasks, [...arms], [...models], reps, seed);
  const todo = nextAttempts(plan, prior.map((r) => r.trial_id), false);

  process.env.QM_PIN_COMMIT = qmCommit;
  const images = build(work, has('--skip-build'), tasks, qmCommit);
  const built = [images.core.qm_commit, images.sandbox.qm_commit];
  if (built.some((c) => c !== qmCommit)) return fail('the rig images are QM ' + built.join(' and ') + ', not ' + qmCommit + '; rebuild without --skip-build');
  const inCore = (script: string) => spawnSync('docker', ['run', '--rm', '--network', 'none', '--entrypoint', 'node', images.core.name, '--input-type=module', '-e', script], { encoding: 'utf8' });
  const scopeRead = inCore("const m = await import('/app/src/directory/person-refs.ts'); console.log('personal:' + m.foundingUserId(" + JSON.stringify(MEMBER) + '))');
  const scope = scopeRead.stdout.trim();
  if (scopeRead.status !== 0 || !/^personal:[0-9a-f-]{36}$/.test(scope)) return fail('could not read the personal scope QM ' + qmCommit + ' gives ' + MEMBER + ': ' + scopeRead.stderr.slice(-300));
  const policyRead = inCore("const m = await import('/app/src/policy/command-policy.ts'); console.log((await m.evaluateCommand(" + JSON.stringify(APPROVAL_PROBE) + ', m.defaultOrgPolicy())).decision)');
  const probeDecision = policyRead.stdout.trim();
  if (policyRead.status !== 0 || !['allow', 'require_approval', 'deny'].includes(probeDecision)) return fail('could not read how QM ' + qmCommit + "'s shipped command policy treats the approval probe: " + policyRead.stderr.slice(-300));
  const pre = preflight(dryRun, edition, images);
  writeFileSync(join(results, 'preflight.json'), JSON.stringify({ ...design, dry_run: dryRun, date: new Date().toISOString(), images, personal_scope: scope, approval_probe_decision: probeDecision, ...pre }, null, 2) + '\n');
  console.log('quicklook: preflight ' + (pre.problems.length ? 'FAILED: ' + pre.problems.join('; ') : 'ok'));
  if (pre.problems.length) return 3;

  let fake: FakeAnthropic | null = null;
  const front = dryRun ? Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req) {
    if (!fake) return new Response('no fake model for this trial', { status: 503 });
    const u = new URL(req.url);
    return fetch(fake.url + u.pathname + u.search, { method: req.method, headers: req.headers, body: req.method === 'GET' ? undefined : await req.arrayBuffer() });
  } }) : null;
  const responses = dryRun ? startFakeResponses({ host: '127.0.0.1', port: 0, log: join(results, 'fake-responses.ndjson'), requireKeyPrefix: CAPTURE_DUMMY_KEYS.OPENAI_API_KEY }) : null;
  const setFake = (provider: 'anthropic' | 'openai', script: Turn[]) => {
    if (provider === 'openai') { responses!.setScript(script as ResponsesTurn[]); return; }
    fake?.stop();
    fake = startFakeAnthropic({ host: '127.0.0.1', port: 0, log: join(results, 'fake-requests.ndjson'), requireKeyPrefix: DUMMY_KEY_PREFIX, script });
  };
  const allowModels = models.flatMap((m) => [QL_MODELS[m].model, ...QL_MODELS[m].housekeeping]);
  const upstream = front && responses ? { anthropic: 'http://127.0.0.1:' + front.port, openai: 'http://127.0.0.1:' + responses.port } : null;
  const proxy = await RunProxy.start({ runId, runDir: results, ledgerPath: ledgerPath!, leaseUsd, allowModels, maxOutputTokens: 128_000, reachableFromContainers: false, newRun: has('--new-run') || dryRun, ...(upstream ? { capture: { upstream, dns: null } } : {}) });
  const baseline = names();
  const rows: Array<{ record: TurnRecord; detail: Record<string, unknown> }> = [];
  try {
    for (const { trial, attempt: next } of todo) {
      const residue = newSince(baseline, names());
      if (!empty(residue)) { console.error('quicklook: an earlier trial left ' + JSON.stringify(residue) + '; the run stops'); break; }
      const row = await runTrial(trial, next, { scope, models: QL_MODELS, proxy, work, results, edition, tools: editionTools, markers, images, dryRun, runId, setFake });
      rows.push(row);
      const c = row.record.counts;
      console.log('quicklook: ' + row.record.trial_id + ' ' + row.record.status + ' open=' + c.open_matched + ' first_step=' + c.first_step + ' contaminated=' + c.contaminated + ' usd=' + (row.record.usage?.usd ?? 0).toFixed(4));
      if (row.detail.cap_stop) { console.error('quicklook: cap stop; the quick look is incomplete'); break; }
    }
  } finally {
    await proxy.stop();
    (fake as FakeAnthropic | null)?.stop();
    responses?.stop();
    front?.stop(true);
  }
  const latest = new Map<string, TurnRecord>();
  for (const r of [...prior, ...rows.map((x) => x.record)]) latest.set(r.trial_id.replace(/-r\d+$/, ''), r);
  const missing = plan.filter((t) => !latest.has(t.trial_id)).map((t) => t.trial_id);
  const leftover = newSince(baseline, names());
  const checks = dryRun ? dryRunChecks(rows, plan.length, edition, leftover, false, pre.image_checks.every((c) => c.git !== null), probeDecision === 'require_approval' ? 1 : 0, editionTools) : null;
  const summary = { ...design, dry_run: dryRun, date: new Date().toISOString(), trials_recorded: latest.size, complete: !missing.length && !rows.some((r) => r.detail.cap_stop), missing, cells: summarize([...latest.values()]), leftover, ...(checks ? { checks } : {}) };
  writeFileSync(join(results, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  if (checks) { console.log('quicklook: dry-run checks ' + JSON.stringify(checks)); return Object.values(checks).every(Boolean) ? 0 : 1; }
  console.log('quicklook: ' + latest.size + ' trials recorded; next: bun harnesses/qm/gstack/quicklook-report.ts --results ' + results);
  return summary.complete ? 0 : 1;
}

if (import.meta.main) process.exit(await main());
