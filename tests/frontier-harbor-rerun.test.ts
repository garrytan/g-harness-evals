// Amendments 4 and 6 of frontier-harness-2026-11: the verifier_unavailable class (to-trials.ts), the rerun mode (plan.ts --rerun,
// vm-run.sh --rerun, --rerun-stage) and the staged merge with its exclusion list (merge-stages.ts). Keyless.
import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadPin } from '../scripts/frontier-harbor/materialize.ts';
import { doneSpendUsd, loadPlan, planTrials, rerunTrials, shardJobs } from '../scripts/frontier-harbor/plan.ts';
import { convert, infraClass, scanVerifier, verifierUnavailable, writeConverted, type HarborTrial, type UsageLine } from '../scripts/frontier-harbor/to-trials.ts';
import { mergeStages } from '../scripts/frontier-harbor/merge-stages.ts';
import { subset } from '../scripts/frontier-harbor/subset.ts';

const ROOT = resolve(import.meta.dir, '..');
const HERE = join(ROOT, 'scripts/frontier-harbor');
const FIXTURE = join(ROOT, 'tests/fixtures/frontier-harbor/prereg.json');
const tmp = mkdtempSync(join(tmpdir(), 'frontier-rerun-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;
const fresh = (name: string) => { const d = join(tmp, name + '-' + ++n); mkdirSync(d, { recursive: true }); return d; };
const pin = loadPin();
const order = pin.shared_order.order;
const BOOT_FAIL = 'downloading uv 0.9.5 x86_64-unknown-linux-gnu\ncurl: (22) The requested URL returned error: 504\nfailed to download https://github.com/astral-sh/uv/releases/download/0.9.5/uv-x86_64-unknown-linux-gnu.tar.gz\n/tests/test.sh: line 24: uvx: command not found\n';
const RETRIED = BOOT_FAIL.replace('uvx: command not found', '============================= test session starts ==============================\n============================== 1 passed in 0.5s ===============================');
const PASSED = '============================= test session starts ==============================\n============================== 3 passed in 1.2s ===============================\n';
const PYTHON_FAIL = 'downloading uv 0.9.5 x86_64-unknown-linux-gnu\nInstalled 1 executable: uv\nerror: Failed to install requested Python version\n  Caused by: Failed to download https://github.com/astral-sh/python-build-standalone/releases/download/20251014/cpython-3.13.9.tar.gz\n  Caused by: HTTP status server error (504 Gateway Timeout) for url (https://github.com/astral-sh/python-build-standalone/releases/download/20251014/cpython-3.13.9.tar.gz)\n';

describe('the verifier_unavailable signature', () => {
  test('a failed uv download from github.com with no test session is unavailable; a retry that reached the tests is not', () => {
    expect(verifierUnavailable(BOOT_FAIL)).toBe(true);
    expect(verifierUnavailable(RETRIED)).toBe(false);
    expect(verifierUnavailable(PASSED)).toBe(false);
    expect(verifierUnavailable('uvx: command not found\n')).toBe(false);
  });
  test('amendment 6: no pytest summary line and a failed github.com download, whatever uv was downloading', () => {
    expect(verifierUnavailable(PYTHON_FAIL)).toBe(true);
    expect(verifierUnavailable(PYTHON_FAIL + '============================== 2 failed, 1 passed in 4.31s ==============================\n')).toBe(false);
    expect(verifierUnavailable(PYTHON_FAIL + '============================= no tests ran in 0.01s =============================\n')).toBe(false);
    expect(verifierUnavailable('error: Failed to install requested Python version\n  Caused by: HTTP status server error (504 Gateway Timeout)\n')).toBe(false);
    expect(verifierUnavailable('FAILED ../tests/test_outputs.py::test_model_file_exists - AssertionError\n')).toBe(false);
  });
  test('it comes after unfinished, a lease refusal and a missed effort, and before a timeout, a 429 and the rest', () => {
    const h = (exception: string | null, unavailable: boolean, finished = true) => ({ name: 't', finished, exception, reward: 0, verifier_unavailable: unavailable }) as unknown as HarborTrial;
    const ok: UsageLine = { at: '2026-11-08T09:00:00Z', key: 't', provider: 'anthropic', route: '/v1/messages', model: 'claude-opus-5-5', outcome: 'forwarded', status: 200 };
    const miss = { requests: 4, matching: 1, sent: {} };
    expect(infraClass(h(null, true), true, [ok])).toBe('verifier_unavailable');
    expect(infraClass(h('AgentTimeoutError', true), true, [ok])).toBe('verifier_unavailable');
    expect(infraClass(h('AgentSafetyRefusalError', true), true, [{ ...ok, status: 429 }])).toBe('verifier_unavailable');
    expect(infraClass(h(null, true), true, [ok], miss)).toBe('effort_mismatch');
    expect(infraClass(h(null, true, false), true, [ok])).toBe('unfinished');
    expect(infraClass(h('AgentTimeoutError', false), true, [ok])).toBe('agent_timeout');
  });
});

/** A shard results directory with Harbor trials of opus-pi (fixture shard s1) under the given job, converted. */
function shardOf(job: string, trials: Array<{ task: string; attempt?: number; reward: number; stdout: string }>) {
  const out = fresh('shard');
  const run = join(out, 'run');
  writeFileSync(join(out, 'attestation.json'), JSON.stringify({ uncounted: true, reason: 'test', preregistration: FIXTURE, attested_at: '2026-11-08T00:00:00.000Z' }));
  const binds: object[] = [], usage: object[] = [];
  trials.forEach((t, i) => {
    const name = 't' + i;
    const dir = join(run, 'jobs', job, name);
    mkdirSync(join(dir, 'verifier'), { recursive: true });
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ task: { path: join(run, 'tasks', t.task) }, agent: { model_name: 'anthropic/claude-opus-5-5', kwargs: { cell: 'opus-pi', attempt: t.attempt ?? 1 } } }));
    writeFileSync(join(dir, 'result.json'), JSON.stringify({ started_at: '2026-11-08T09:00:00Z', finished_at: '2026-11-08T09:05:00Z', verifier_result: { rewards: { reward: t.reward } }, exception_info: null }));
    writeFileSync(join(dir, 'verifier', 'test-stdout.txt'), t.stdout);
    binds.push({ at: '2026-11-08T09:00:01Z', trial: name, cell: 'opus-pi', attempt: t.attempt ?? 1, harness: 'pi', model: 'anthropic:claude-opus-5-5', models: ['anthropic:claude-opus-5-5'] });
    usage.push({ at: '2026-11-08T09:01:00Z', key: name, provider: 'anthropic', route: '/v1/messages', model: 'claude-opus-5-5', outcome: 'forwarded', status: 200, actual_usd: 0.5 });
  });
  writeFileSync(join(run, 'binds.jsonl'), binds.map((b) => JSON.stringify(b)).join('\n') + '\n');
  writeFileSync(join(out, 'proxy-usage.ndjson'), usage.map((u) => JSON.stringify(u)).join('\n') + '\n');
  writeFileSync(join(out, 'shard.json'), JSON.stringify({ name: 's1' }));
  const r = convert({ prereg: FIXTURE, out, shard: 's1', leaseRunId: 'r:s1' });
  writeConverted(out, r);
  return { out, records: r.records };
}

describe('to-trials.ts: verifier_unavailable records and rerun records', () => {
  test('an unavailable verifier makes an infra_error with grade n/a; a rerun job marks rerun 1 under its own lease', () => {
    const first = shardOf('opus-pi__a1', [{ task: order[0]!, reward: 0, stdout: BOOT_FAIL }, { task: order[1]!, reward: 1, stdout: RETRIED }, { task: order[2]!, reward: 0, stdout: PASSED }]);
    const by = Object.fromEntries(first.records.map((r) => [r.task, r]));
    expect(by[order[0]!]).toMatchObject({ termination: 'infra_error', grade: 'n/a', predicates: [], frontier: { infra_class: 'verifier_unavailable', rerun: null, stage: null } });
    expect(by[order[0]!]!.error).toContain('ran no test after a failed download from github.com');
    expect(by[order[1]!]).toMatchObject({ termination: 'completed', grade: 'pass', frontier: { infra_class: null } });
    expect(by[order[2]!]).toMatchObject({ termination: 'completed', grade: 'fail' });
    const again = shardOf('opus-pi__a1__rerun1', [{ task: order[0]!, reward: 1, stdout: PASSED }]);
    expect(again.records).toHaveLength(1);
    expect(again.records[0]).toMatchObject({ trial_id: by[order[0]!]!.trial_id, grade: 'pass', frontier: { stage: 'rerun1', rerun: 1, harbor_job: 'opus-pi__a1__rerun1' }, usage: { meter_id: 'r:s1:rerun1#t0' } });
  });
  test('amendment 2 of the regression canary: a chunk suffix __k<i> is not a stage, and a staged chunk keeps its stage', () => {
    const plain = shardOf('opus-pi__a1__k3', [{ task: order[0]!, reward: 1, stdout: PASSED }]);
    expect(plain.records[0]).toMatchObject({ grade: 'pass', frontier: { stage: null, rerun: null, harbor_job: 'opus-pi__a1__k3' }, usage: { meter_id: 'r:s1#t0' } });
    const staged = shardOf('opus-pi__a1__rerun1__k0', [{ task: order[0]!, reward: 1, stdout: PASSED }]);
    expect(staged.records[0]).toMatchObject({ frontier: { stage: 'rerun1', rerun: 1, harbor_job: 'opus-pi__a1__rerun1__k0' }, usage: { meter_id: 'r:s1:rerun1#t0' } });
  });
  test('scan-verifier lists the signature\'s trials from stored records and keeps a retried download graded', () => {
    const a = shardOf('opus-pi__a1', [{ task: order[0]!, reward: 0, stdout: BOOT_FAIL }, { task: order[1]!, reward: 1, stdout: RETRIED }, { task: order[2]!, reward: 0, stdout: PASSED }]);
    const id = (i: number) => a.records.find((r) => r.task === order[i])!.trial_id;
    expect(scanVerifier([a.out])).toEqual({ rule: expect.stringContaining('(amendment 6)'), trial_ids: [id(0)], by_cell: { 'opus-pi': 1 }, retried_and_graded: [id(1)], rerun_hits: [] });
    const list = join(fresh('list'), 'list.json');
    const cli = spawnSync('bun', [join(HERE, 'to-trials.ts'), 'scan-verifier', '--out', list, a.out], { encoding: 'utf8' });
    expect(cli.status).toBe(0);
    expect(cli.stdout).toBe('scan-verifier: 1 verifier_unavailable trial(s) in 1 results dir(s); 1 retried and graded; 0 rerun record(s) hit\n');
    expect(JSON.parse(readFileSync(list, 'utf8')).trial_ids).toEqual([id(0)]);
  });
  test('scan-verifier --previous lists the first runs an earlier list missed, apart from rerun records that hit again', () => {
    const a = shardOf('opus-pi__a1', [{ task: order[0]!, reward: 0, stdout: BOOT_FAIL }, { task: order[1]!, reward: 0, stdout: PYTHON_FAIL }, { task: order[2]!, reward: 0, stdout: PASSED }]);
    const re = shardOf('opus-pi__a1__rerun1', [{ task: order[0]!, reward: 0, stdout: PYTHON_FAIL }]);
    const id = (i: number) => a.records.find((r) => r.task === order[i])!.trial_id;
    expect(re.records[0]).toMatchObject({ trial_id: id(0), frontier: { infra_class: 'verifier_unavailable', rerun: 1 } });
    expect(scanVerifier([a.out, re.out], [id(0)])).toMatchObject({ trial_ids: [id(0), id(1)].sort(), rerun_hits: [id(0)], new_trial_ids: [id(1)], new_by_cell: { 'opus-pi': 1 }, previous_not_found: [] });
    const d = fresh('list'), prev = join(d, 'prev.json'), all = join(d, 'all.json'), again = join(d, 'rerun.json');
    writeFileSync(prev, JSON.stringify({ trial_ids: [id(0)] }));
    const cli = spawnSync('bun', [join(HERE, 'to-trials.ts'), 'scan-verifier', '--out', all, '--previous', prev, '--rerun-out', again, a.out, re.out], { encoding: 'utf8' });
    expect(cli.status).toBe(0);
    expect(cli.stdout).toContain('2 verifier_unavailable trial(s) in 2 results dir(s); 0 retried and graded; 1 rerun record(s) hit; 1 not in ' + prev + ', 0 of its ids not found');
    expect(JSON.parse(readFileSync(again, 'utf8'))).toMatchObject({ trial_ids: [id(1)], by_cell: { 'opus-pi': 1 } });
  });
  test('a rerun1-a<m> job is a first rerun too: rerun 1, under its own lease', () => {
    const again = shardOf('opus-pi__a1__rerun1-a6', [{ task: order[0]!, reward: 1, stdout: PASSED }]);
    expect(again.records[0]).toMatchObject({ grade: 'pass', frontier: { stage: 'rerun1-a6', rerun: 1 }, usage: { meter_id: 'r:s1:rerun1-a6#t0' } });
  });
});

describe('plan.ts stage names', () => {
  const withStage = (name: string) => {
    const p = JSON.parse(readFileSync(FIXTURE, 'utf8'));
    p.stages = [{ name, trials: { 'opus-pi': { attempts: [1], tasks: { from: 0, to: 4 } } } }];
    const f = join(fresh('stage-name'), 'prereg.json');
    writeFileSync(f, JSON.stringify(p));
    return f;
  };
  test('a stage named k and digits is refused, since a __k<i> job suffix is an interleave_chunk chunk', () => {
    for (const name of ['k3', 'k0', 'k12', 'probe__k3']) expect(() => loadPlan(withStage(name))).toThrow(/is reserved/);
  });
  test('the stage names in use still load', () => {
    for (const name of ['stage0', 'main', 'probe', 'k3a', 'kept', 'probe_k3', 'probe__k3a']) expect(loadPlan(withStage(name)).stages[0]!.name).toBe(name);
  });
});

describe('plan.ts --rerun', () => {
  const plan = loadPlan(FIXTURE);
  const ids = planTrials(plan).filter((t) => t.cell === 'opus-pi').map((t) => t.id);
  test('jobs --rerun emits only the listed trials of the shard, under <cell>__a<n>__rerun1, less those already in --own', () => {
    const jobs = shardJobs(plan, 's1', '/run', 'http://127.0.0.1:8791', pin, { rerun: [ids[3]!, ids[0]!], done: new Set([ids[3]!]) });
    expect(jobs.map((j) => [j.config.job_name, j.tasks])).toEqual([['opus-pi__a1__rerun1', 1]]);
    expect((jobs[0]!.config as any).tasks.map((t: any) => t.path)).toEqual(['/run/tasks/' + order[0]]);
    expect(shardJobs(plan, 's2', '/run', 'http://127.0.0.1:8791', pin, { rerun: [ids[0]!] })).toEqual([]);
    expect(() => rerunTrials(plan, ['frontier-fixture/opus-pi/nope/a1'])).toThrow(/not trials of the preregistration/);
    expect(() => shardJobs(plan, 's1', '/run', 'x', pin, { rerun: [ids[0]!], stage: 'stage0' })).toThrow(/takes no --stage/);
  });
  test('jobs --rerun-stage rerun1-a<m> names a later list\'s first rerun, and nothing else', () => {
    const jobs = shardJobs(plan, 's1', '/run', 'http://127.0.0.1:8791', pin, { rerun: [ids[0]!], rerunStage: 'rerun1-a6' });
    expect(jobs.map((j) => j.config.job_name)).toEqual(['opus-pi__a1__rerun1-a6']);
    expect(() => shardJobs(plan, 's1', '/run', 'x', pin, { rerun: [ids[0]!], rerunStage: 'rerun2' })).toThrow(/--rerun-stage/);
    expect(() => shardJobs(plan, 's1', '/run', 'x', pin, { rerunStage: 'rerun1-a6' })).toThrow(/--rerun-stage needs --rerun/);
  });
  const s1 = planTrials(plan).filter((t) => plan.shards.find((s) => s.name === 's1')!.cells.includes(t.cell));
  const shardRecords = (usd: Record<string, number>, skip: string[] = []) => s1.filter((t) => !skip.includes(t.id)).map((t) => JSON.stringify({ trial_id: t.id, cell: t.cell, usage: { usd: usd[t.id] ?? 0 }, frontier: { stage: null } })).join('\n') + '\n';
  test('check-shard --rerun needs every planned trial of the shard in a --done file and counts its spend', () => {
    const d = fresh('check');
    const list = join(d, 'list.json');
    writeFileSync(list, JSON.stringify({ trial_ids: [ids[0], ids[1]] }));
    const done = join(d, 'trials.jsonl');
    writeFileSync(done, shardRecords({ [ids[0]!]: 7 }, [ids[1]!]));
    const run = (lease: string, ...extra: string[]) => spawnSync('bun', [join(HERE, 'plan.ts'), 'check-shard', '--prereg', FIXTURE, '--name', 's1', '--lease-usd', lease, '--rerun', list, ...extra], { encoding: 'utf8' });
    expect(run('150', '--done', done).stderr).toContain('1 planned trial(s) (first: ' + ids[1] + ') are in no --done file');
    writeFileSync(done, shardRecords({ [ids[0]!]: 7, [ids[1]!]: 7 }));
    const ok = run('150', '--done', done);
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain('2 trial(s) to rerun, lease $150 plus $14.00 already spent');
    expect(run('150', '--done', done, '--stage', 'stage0').status).not.toBe(0);
    expect(run('150', '--done', done, '--rerun-stage', 'rerun2').stderr).toContain('--rerun-stage needs a name like rerun1 or rerun1-a6');
  });
  test('a later rerun stage refuses without an earlier rerun stage\'s records of the shard, unless --no-earlier-rerun', () => {
    const d = fresh('later');
    const list = join(d, 'list.json');
    writeFileSync(list, JSON.stringify({ trial_ids: [ids[0]] }));
    const main = join(d, 'main.jsonl');
    writeFileSync(main, shardRecords({ [ids[0]!]: 7 }));
    const rec = (stage: string) => JSON.stringify({ trial_id: ids[0], cell: 'opus-pi', usage: { usd: 5 }, frontier: { stage } }) + '\n';
    const rerun = join(d, 'rerun.jsonl');
    writeFileSync(rerun, rec('rerun1'));
    const same = join(d, 'same.jsonl');
    writeFileSync(same, rec('rerun1-a6'));
    const check = (...extra: string[]) => spawnSync('bun', [join(HERE, 'plan.ts'), 'check-shard', '--prereg', FIXTURE, '--name', 's1', '--lease-usd', '150', '--rerun', list, '--done', main, ...extra], { encoding: 'utf8' });
    expect(check('--rerun-stage', 'rerun1-a6').stderr).toContain('rerun1-a6 is a later rerun stage, and no --done or --own file holds a record of the shard from an earlier rerun stage');
    expect(check('--rerun-stage', 'rerun1-a6', '--own', same).stderr).toContain('is a later rerun stage');
    const ok = check('--rerun-stage', 'rerun1-a6', '--done', rerun);
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain('lease $150 plus $12.00 already spent');
    expect(check('--rerun-stage', 'rerun1-a6', '--own', rerun).status).toBe(0);
    const none = check('--rerun-stage', 'rerun1-a6', '--no-earlier-rerun');
    expect(none.status).toBe(0);
    expect(none.stdout).toContain('lease $150 plus $7.00 already spent');
    expect(check().status).toBe(0);
  });
  test('a rerun\'s spend adds to its first run\'s, and the same record in two --done files counts once', () => {
    const d = fresh('spend');
    const rec = (id: string, stage: string | null, usd: number) => JSON.stringify({ trial_id: id, cell: 'opus-pi', usage: { usd }, frontier: { stage } });
    const main = join(d, 'main.jsonl');
    const rerun = join(d, 'rerun.jsonl');
    writeFileSync(main, [rec(ids[0]!, null, 7), rec(ids[1]!, null, 3)].join('\n') + '\n');
    writeFileSync(rerun, rec(ids[0]!, 'rerun1', 5) + '\n');
    expect(doneSpendUsd([main, rerun], ['opus-pi'])).toBe(15);
    expect(doneSpendUsd([main, main, rerun], ['opus-pi'])).toBe(15);
    expect(doneSpendUsd([main, rerun], ['opus-pi'], { files: [rerun], stage: 'rerun1' })).toBe(10);
    const list = join(d, 'list.json');
    writeFileSync(list, JSON.stringify({ trial_ids: [ids[0]] }));
    writeFileSync(main, shardRecords({ [ids[0]!]: 7, [ids[1]!]: 3 }));
    const check = (...extra: string[]) => spawnSync('bun', [join(HERE, 'plan.ts'), 'check-shard', '--prereg', FIXTURE, '--name', 's1', '--lease-usd', '150', '--rerun', list, '--done', main, ...extra], { encoding: 'utf8' });
    const ok = check('--done', rerun);
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain('lease $150 plus $15.00 already spent');
    const own = join(d, 'own.jsonl');
    writeFileSync(own, [rec(ids[2]!, 'rerun1', 4), rec(ids[0]!, 'rerun1-a6', 9)].join('\n') + '\n');
    const later = check('--done', rerun, '--own', own, '--rerun-stage', 'rerun1-a6');
    expect(later.status).toBe(0);
    expect(later.stdout).toContain('lease $150 plus $19.00 already spent');
  });
});

describe('merge-stages.ts', () => {
  const rec = (id: string, cell: string, extra: Record<string, unknown> = {}) => ({ trial_id: id, cell, termination: 'completed', grade: 'fail', predicates: [{ id: 'verifier_reward' }], frontier: { rerun: null, infra_class: null }, ...extra });
  const dir = (name: string, manifest: object, rows: object[]) => {
    const d = fresh(name);
    writeFileSync(join(d, 'manifest.json'), JSON.stringify(manifest));
    writeFileSync(join(d, 'shard.json'), JSON.stringify({ name: 's1' }));
    writeFileSync(join(d, 'trials.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
    return d;
  };
  const manifest = { run_id: 'r', trials: [{ id: 'r/c/t1/a1', cell: 'c' }, { id: 'r/c/t2/a1', cell: 'c' }, { id: 'r/c/t3/a1', cell: 'c' }] };
  test('stages merge in manifest order; a listed trial takes its rerun record or becomes an excluded verifier_unavailable', () => {
    const s0 = dir('s0', manifest, [rec('r/c/t2/a1', 'c')]);
    const main = dir('main', manifest, [rec('r/c/t3/a1', 'c'), rec('r/c/t1/a1', 'c', { usage: { usd: 2.5 } })]);
    const re = dir('re', manifest, [rec('r/c/t1/a1', 'c', { grade: 'pass', usage: { usd: 1 }, frontier: { rerun: 1, stage: 'rerun1' } })]);
    const m = mergeStages([{ name: 's1', label: 'stage0', dir: s0 }, { name: 's1', label: 'main', dir: main }], ['r/c/t1/a1', 'r/c/t3/a1'], [{ name: 's1', label: 'rerun1', dir: re }]);
    expect(m.records.map((r) => [r.trial_id, r.termination, r.grade, r.frontier.infra_class ?? null, r.frontier.rerun])).toEqual([
      ['r/c/t1/a1', 'completed', 'pass', null, 1], ['r/c/t2/a1', 'completed', 'fail', null, null], ['r/c/t3/a1', 'infra_error', 'n/a', 'verifier_unavailable', null]]);
    expect(m.by_cell).toEqual({ c: { records: 3, replaced_by_rerun: 1, rerun_unavailable: 0, rerun_lease_stopped: 0, excluded_no_rerun: 1 } });
    expect(m.records[0]!.usage?.usd).toBe(1);
    expect(m.records[0]!.frontier.replaced_usd).toBe(2.5);
    expect(m.records[1]!.frontier.replaced_usd).toBeUndefined();
    expect(readFileSync(join(main, 'trials.jsonl'), 'utf8')).toContain('"grade":"fail"');
  });
  test('a rerun record whose own verifier output hits the signature stays verifier_unavailable (no third attempt)', () => {
    const main = dir('main', manifest, [rec('r/c/t1/a1', 'c'), rec('r/c/t2/a1', 'c'), rec('r/c/t3/a1', 'c')]);
    const re = dir('re', manifest, [rec('r/c/t1/a1', 'c', { grade: 'fail', paths: { trial_dir: 'trials/c/t1/a1' }, frontier: { rerun: 1, stage: 'rerun1', infra_class: null } })]);
    mkdirSync(join(re, 'trials/c/t1/a1/harbor/verifier'), { recursive: true });
    writeFileSync(join(re, 'trials/c/t1/a1/harbor/verifier/test-stdout.txt'), PYTHON_FAIL);
    const m = mergeStages([{ name: 's1', label: 'main', dir: main }], ['r/c/t1/a1'], [{ name: 's1', label: 'rerun1', dir: re }]);
    expect(m.records[0]).toMatchObject({ trial_id: 'r/c/t1/a1', termination: 'infra_error', grade: 'n/a', frontier: { infra_class: 'verifier_unavailable', rerun: 1 } });
    expect(m.records[0]!.error).toContain('no third attempt');
    expect(m.by_cell).toEqual({ c: { records: 3, replaced_by_rerun: 1, rerun_unavailable: 1, rerun_lease_stopped: 0, excluded_no_rerun: 0 } });
  });
  test('a rerun its lease stopped replaces nothing: the first run keeps its spend as first_run_usd', () => {
    const main = dir('main', manifest, [rec('r/c/t1/a1', 'c', { usage: { usd: 0.5 } }), rec('r/c/t2/a1', 'c'), rec('r/c/t3/a1', 'c')]);
    const re = dir('re', manifest, [rec('r/c/t1/a1', 'c', { termination: 'model_error', grade: 'n/a', cap_stop: true, usage: { usd: 0.1 }, frontier: { rerun: 1, stage: 'rerun1', infra_class: 'lease_refused' } })]);
    const m = mergeStages([{ name: 's1', label: 'main', dir: main }], ['r/c/t1/a1'], [{ name: 's1', label: 'rerun1', dir: re }]);
    expect(m.records[0]).toMatchObject({ trial_id: 'r/c/t1/a1', termination: 'model_error', grade: 'n/a', usage: { usd: 0.1 }, frontier: { infra_class: 'lease_refused', rerun: 1, first_run_usd: 0.5 } });
    expect(m.records[0]!.frontier.replaced_usd).toBeUndefined();
    expect(m.by_cell).toEqual({ c: { records: 3, replaced_by_rerun: 0, rerun_unavailable: 0, rerun_lease_stopped: 1, excluded_no_rerun: 0 } });
  });
  test('it refuses a duplicate, a missing trial, an unlisted or unmarked rerun, and a disagreeing manifest', () => {
    const a = dir('a', manifest, [rec('r/c/t1/a1', 'c'), rec('r/c/t2/a1', 'c'), rec('r/c/t3/a1', 'c')]);
    const S = (d: string, label = 'main') => ({ name: 's1', label, dir: d });
    expect(() => mergeStages([S(a), S(dir('b', manifest, [rec('r/c/t1/a1', 'c')]), 'b')])).toThrow(/recorded twice/);
    expect(() => mergeStages([S(dir('c', manifest, [rec('r/c/t1/a1', 'c')]))])).toThrow(/2 planned trial\(s\) have no record/);
    expect(() => mergeStages([S(a), S(dir('d', { ...manifest, run_id: 'x' }, []), 'd')])).toThrow(/not the first directory's run plan/);
    expect(() => mergeStages([S(a)], ['r/c/t1/a1'], [S(dir('e', manifest, [rec('r/c/t2/a1', 'c', { frontier: { rerun: 1 } })]), 'rerun1')])).toThrow(/not in the --exclude list/);
    expect(() => mergeStages([S(a)], ['r/c/t1/a1'], [S(dir('f', manifest, [rec('r/c/t1/a1', 'c')]), 'rerun1')])).toThrow(/carries no frontier.rerun/);
    expect(() => mergeStages([S(a)], [], [S(a, 'rerun1')])).toThrow(/--rerun needs --exclude/);
  });
  test('--prereg-sha lets a stage carry a named earlier preregistration hash, and nothing else may differ', () => {
    const now = { ...manifest, prereg_sha256: 'new' }, old = { ...manifest, prereg_sha256: 'old' };
    const probe = dir('probe', old, [rec('r/c/t1/a1', 'c')]);
    const rest = dir('rest', now, [rec('r/c/t2/a1', 'c'), rec('r/c/t3/a1', 'c')]);
    const S = (d: string, label: string) => ({ name: 's1', label, dir: d });
    expect(() => mergeStages([S(rest, 'main'), S(probe, 'probe')])).toThrow(/not the first directory's run plan/);
    expect(mergeStages([S(rest, 'main'), S(probe, 'probe')], [], [], ['old']).manifest.prereg_sha256).toBe('new');
    const other = dir('other', { ...old, run_id: 'x' }, [rec('r/c/t1/a1', 'c')]);
    expect(() => mergeStages([S(rest, 'main'), S(other, 'probe')], [], [], ['old'])).toThrow(/not the first directory's run plan/);
    const capped = dir('capped', { ...now, cap_usd: 870 }, [rec('r/c/t2/a1', 'c'), rec('r/c/t3/a1', 'c')]);
    const oldCap = dir('oldcap', { ...old, cap_usd: 820 }, [rec('r/c/t1/a1', 'c')]);
    expect(mergeStages([S(capped, 'main'), S(oldCap, 'probe')], [], [], ['old']).manifest).toMatchObject({ prereg_sha256: 'new', cap_usd: 870 });
    expect(() => mergeStages([S(capped, 'main'), S(dir('newcap', { ...now, cap_usd: 820 }, [rec('r/c/t1/a1', 'c')]), 'probe')], [], [], ['old'])).toThrow(/not the first directory's run plan/);
    const reserved = dir('reserved', { ...now, cap_usd: 870, reserve_usd: 15 }, [rec('r/c/t2/a1', 'c'), rec('r/c/t3/a1', 'c')]);
    const oldReserve = dir('oldreserve', { ...old, cap_usd: 820, reserve_usd: 10 }, [rec('r/c/t1/a1', 'c')]);
    expect(mergeStages([S(reserved, 'main'), S(oldReserve, 'probe')], [], [], ['old']).manifest).toMatchObject({ prereg_sha256: 'new', cap_usd: 870, reserve_usd: 15 });
    expect(mergeStages([S(oldReserve, 'probe'), S(reserved, 'main')], [], [], ['old']).manifest).toMatchObject({ prereg_sha256: 'new', cap_usd: 870, reserve_usd: 15 });
    expect(() => mergeStages([S(reserved, 'main'), S(dir('newreserve', { ...now, cap_usd: 820, reserve_usd: 10 }, [rec('r/c/t1/a1', 'c')]), 'probe')], [], [], ['old'])).toThrow(/not the first directory's run plan/);
    expect(() => mergeStages([S(oldReserve, 'probe'), S(dir('oldreserve2', { ...old, cap_usd: 870, reserve_usd: 15 }, [rec('r/c/t2/a1', 'c'), rec('r/c/t3/a1', 'c')]), 'main')], [], [], ['old'])).toThrow(/not the first directory's run plan/);
  });

  test('shards with their own tasks trees merge, and one shard keeps one tree', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'merge-trees-'));
    const plan = { run_id: 'r', prereg_sha256: 'p', cap_usd: 10, trials: [{ id: 'r/a/t1/a1', cell: 'a' }, { id: 'r/b/t2/a1', cell: 'b' }] };
    const mk = (name: string, shard: string, tree: string, recs: unknown[]) => {
      const d = join(tmp, name);
      mkdirSync(d, { recursive: true });
      writeFileSync(join(d, 'manifest.json'), JSON.stringify({ ...plan, tasks_tree_sha256: tree }));
      writeFileSync(join(d, 'shard.json'), JSON.stringify({ name: shard }));
      writeFileSync(join(d, 'trials.jsonl'), recs.map((r) => JSON.stringify(r)).join('\n') + '\n');
      return { name: shard, label: name, dir: d };
    };
    const r1 = { trial_id: 'r/a/t1/a1', cell: 'a', frontier: {} }, r2 = { trial_id: 'r/b/t2/a1', cell: 'b', frontier: {} };
    const m = mergeStages([mk('a', 'a', 'tree-a', [r1]), mk('b', 'b', 'tree-b', [r2])]);
    expect(m.manifest.tasks_tree_sha256).toBeNull();
    expect((m.manifest as Record<string, unknown>).tasks_tree_sha256_by_shard).toEqual({ a: 'tree-a', b: 'tree-b' });
    expect(mergeStages([mk('c', 'a', 'same', [r1]), mk('d', 'b', 'same', [r2])]).manifest.tasks_tree_sha256).toBe('same');
    expect(() => mergeStages([mk('e', 'a', 'one', []), mk('f', 'a', 'two', [r1]), mk('g', 'b', 'one', [r2])])).toThrow(/is not the one the other directories of shard a ran/);
    const same = { ...plan, trials: [{ id: 'r/a/t1/a1', cell: 'a' }, { id: 'r/b/t1/a1', cell: 'b' }] };
    const mkSame = (name: string, shard: string, tree: string, rec: unknown) => {
      const d = join(tmp, name);
      mkdirSync(d, { recursive: true });
      writeFileSync(join(d, 'manifest.json'), JSON.stringify({ ...same, tasks_tree_sha256: tree }));
      writeFileSync(join(d, 'shard.json'), JSON.stringify({ name: shard }));
      writeFileSync(join(d, 'trials.jsonl'), JSON.stringify(rec) + '\n');
      return { name: shard, label: name, dir: d };
    };
    const s1 = { trial_id: 'r/a/t1/a1', cell: 'a', task: 't1', frontier: {} }, s2 = { trial_id: 'r/b/t1/a1', cell: 'b', task: 't1', frontier: {} };
    expect(() => mergeStages([mkSame('h', 'a', 'tree-a', s1), mkSame('i', 'b', 'tree-b', s2)])).toThrow(/ran the same tasks as shard a on another tasks tree/);
    expect(mergeStages([mkSame('j', 'a', 'same', s1), mkSame('k', 'b', 'same', s2)]).manifest.tasks_tree_sha256).toBe('same');
  });
});

describe('subset.ts', () => {
  const r = (id: string, task: string, ended: string, exception: string | null = null, rerun: number | null = null) => ({ trial_id: id, cell: id.split('/')[1], task, ended_at: ended, frontier: { exception, rerun } }) as any;
  const rows = [r('r/a/t1/a1', 't1', '2026-11-08T08:00:00Z'), r('r/a/t2/a1', 't2', '2026-11-08T09:00:00Z', 'AgentSafetyRefusalError'), r('r/b/t1/a2', 't1', '2026-11-08T10:00:00Z', null, 1), r('r/b/t3/a1', 't3', '2026-11-08T12:07:59Z')];
  const manifest = { run_id: 'r', trials: rows.map((x) => ({ id: x.trial_id, cell: x.cell })) };
  test('each rule drops its trials from the records and the planned trials, and counts them per cell', () => {
    const ids = (s: ReturnType<typeof subset>) => s.records.map((x) => x.trial_id);
    const t = subset(rows, manifest, { tasks: ['t1'] });
    expect(ids(t)).toEqual(['r/a/t2/a1', 'r/b/t3/a1']);
    expect(t.manifest.trials.map((x) => x.id)).toEqual(ids(t));
    expect(t.by_cell).toEqual({ a: 1, b: 1 });
    expect(ids(subset(rows, manifest, { exception: 'AgentSafetyRefusalError' }))).toEqual(['r/a/t1/a1', 'r/b/t1/a2', 'r/b/t3/a1']);
    const w = subset(rows, manifest, { from: '2026-11-08T08:45:00Z', to: '2026-11-08T12:08:00Z' });
    expect(ids(w)).toEqual(['r/a/t1/a1', 'r/b/t1/a2']);
    expect(w.dropped).toBe(2);
    expect(ids(subset(rows, manifest, { trial_ids: ['r/a/t2/a1', 'r/b/t3/a1'] }))).toEqual(['r/a/t1/a1', 'r/b/t1/a2']);
  });
  test('--infra-as-fail drops nothing and scores only that harness\'s infra_error trials of that task as fails', () => {
    const x = (id: string, harness: string, task: string, termination: string) => ({ trial_id: id, cell: id.split('/')[1], harness, task, termination, grade: termination === 'infra_error' ? 'n/a' : 'pass', predicates: [], frontier: {} }) as any;
    const recs = [x('r/p/t1/a1', 'pi', 't1', 'infra_error'), x('r/p/t1/a2', 'pi', 't1', 'completed'), x('r/p/t2/a1', 'pi', 't2', 'infra_error'), x('r/h/t1/a1', 'hermes', 't1', 'infra_error')];
    const s = subset(recs, { trials: recs.map((y) => ({ id: y.trial_id, cell: y.cell })) }, { infra_as_fail: { harness: 'pi', task: 't1' } });
    expect(s.records.map((y) => [y.trial_id, y.termination, y.grade])).toEqual([['r/p/t1/a1', 'harness_error', 'fail'], ['r/p/t1/a2', 'completed', 'pass'], ['r/p/t2/a1', 'infra_error', 'n/a'], ['r/h/t1/a1', 'infra_error', 'n/a']]);
    expect(s.dropped).toBe(0);
    expect(s.manifest.trials).toHaveLength(4);
    expect(s.by_cell).toEqual({ p: 1 });
  });
});
