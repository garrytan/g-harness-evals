// A frontier-harbor shard's finished trials survive the loss of its VM and its controller together (CREW R16, #337 Red
// Team). Keyless: the shard is the REAL fake upstream, metering proxy, broker and journal (to-trials.ts journal,
// started with vm-run.sh's arguments), and a Harbor stand-in (tests/fixtures/frontier-harbor/fake-harbor.ts); the
// controller is the REAL scripts/ubicloud/run-shard.sh --workload frontier-harbor mirroring to --replicate-to through a
// fake ubi-runner.sh whose "VM" is a local directory. vm-run.sh itself does not run here: its clean-arm preflight refuses a
// machine with local drive mounts, and it materializes the pinned Terminal-Bench 2.1 checkout.
//
// Value: protects=every trial that finished before the last mirror is rebuilt from the mirror alone, with its grade,
// meter and effort check, labelled recovered; no request capture, job tree or key reaches the mirror; fails_when=records
// exist only after finish(), the mirror carries proxy-capture/ or results/run/, or recover needs the VM or the dest;
// seam=UBI_RUNNER (a fake ubi-runner.sh), a Harbor stand-in; no_claim=a real VM, Harbor, Docker or provider.
import { afterAll, describe, expect, test } from 'bun:test';
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadPin } from '../scripts/frontier-harbor/materialize.ts';
import { doneTrials, loadPlan, shardJobs } from '../scripts/frontier-harbor/plan.ts';
import { convert, journal, JOURNAL, readJournal, recover, type FrontierTrialRecord } from '../scripts/frontier-harbor/to-trials.ts';

const ROOT = resolve(import.meta.dir, '..');
const FIXTURE = join(ROOT, 'tests/fixtures/frontier-harbor/prereg.json');
const PLACEHOLDER = 'placeholder-not-a-key';
const dirs: string[] = [];
const procs: ChildProcess[] = [];
const killGroup = (p: ChildProcess) => { try { process.kill(-p.pid!, 'SIGKILL'); } catch { /* gone */ } };
afterAll(() => { for (const p of procs) killGroup(p); for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const tmp = (p: string) => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; };
const read = (p: string) => (existsSync(p) ? readFileSync(p, 'utf8') : '');
const scrubbed = (home: string, extra: Record<string, string> = {}) => ({ PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, TZ: 'UTC', ...extra });
// Every server stays open until all the ports are read, so the kernel cannot hand the same free port out twice (the
// fake upstream and the broker once both got 127.0.0.1:34971 and the upstream died on EADDRINUSE).
const freePorts = (n: number) => { const s = Array.from({ length: n }, () => Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() })); const ports = s.map((x) => x.port!); for (const x of s) x.stop(true); return ports; };
const files = (d: string): string[] => (existsSync(d) ? readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? [p + '/', ...files(p)] : [p]; }) : []);
/** A packed frontier replica (<shard>/results.tar.zst or .gz) unpacked into a fresh directory; empty before the first mirror. */
function unpacked(shard: string): string {
  const d = tmp('he-frontier-view-');
  for (const [ext, flag] of [['zst', '--zstd'], ['gz', '-z']] as const) if (existsSync(join(shard, 'results.tar.' + ext))) spawnSync('tar', ['-C', d, flag, '-xf', join(shard, 'results.tar.' + ext)]);
  return d;
}
async function until(what: string, ok: () => boolean, ms = 90_000) {
  for (const t0 = Date.now(); !ok(); await Bun.sleep(200)) if (Date.now() - t0 > ms) throw new Error('timed out waiting for ' + what);
}
function start(cmd: string[], env: Record<string, string>, log: string, cwd = ROOT) {
  const p = spawn(cmd[0]!, cmd.slice(1), { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  p.stdout!.on('data', (b) => appendFileSync(log, b));
  p.stderr!.on('data', (b) => appendFileSync(log, b));
  procs.push(p);
  return p;
}

// run-shard.sh in a throwaway git repo, against a fake ubi-runner.sh whose VM is <vm>: every pull of shard/results tars
// <vm>/shard/results as it stands (exit 1 when a file changed while read, as tar does), and the shard never reports an exit.
function controller(dir: string, vm: string, home: string) {
  const repo = join(dir, 'lane');
  mkdirSync(join(repo, 'scripts', 'ubicloud'), { recursive: true });
  copyFileSync(join(ROOT, 'scripts', 'run-shard.sh'), join(repo, 'scripts', 'run-shard.sh'));
  for (const f of ['run-shard.sh', 'bootstrap.sh', 'vm-shard.sh', 'provider-keys.sh', 'smoke-lease.ts', 'prune-pending.sh']) copyFileSync(join(ROOT, 'scripts', 'ubicloud', f), join(repo, 'scripts', 'ubicloud', f));
  const g = (...a: string[]) => execFileSync('git', a, { cwd: repo, stdio: 'pipe', encoding: 'utf8' });
  g('init', '-q'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't'); g('add', '.'); g('commit', '-q', '-m', 'lane scripts');
  writeFileSync(join(dir, 'lane-prereg.json'), JSON.stringify({ run_id: 'frontier-fixture', cells: [{ id: 'opus-cc', harness: 'claude-code' }] }));
  const runner = join(dir, 'ubi-runner.sh');
  writeFileSync(runner, ['#!/usr/bin/env bash', 'cmd=$1; shift', 'case "$cmd" in',
    '  up) echo vm1 ;;', '  owner) echo test-owner ;;',
    '  pull) [ "$2" = shard/results ] || exit 1; mkdir -p "$3" && tar -C ' + JSON.stringify(join(vm, 'shard')) + ' -cf - results 2>/dev/null | tar -C "$3" -xf - ;;',
    '  ssh) case "$2" in *"::trials"*) echo "::trials 0" ;; *) cat > /dev/null ;; esac ;;',
    '  *) exit 0 ;;', 'esac', ''].join('\n'));
  chmodSync(runner, 0o755);
  const dest = join(dir, 'dest');
  const rep = join(dir, 'rep');
  const p = start(['bash', join(repo, 'scripts', 'ubicloud', 'run-shard.sh'), '--commit', g('rev-parse', 'HEAD').trim(), '--prereg', join(dir, 'lane-prereg.json'), '--name', 's1', '--cells', 'opus-cc', '--lease-usd', '250',
    '--dest', dest, '--poll-seconds', '1', '--replicate-seconds', '1', '--replicate-to', rep, '--workload', 'frontier-harbor'],
    scrubbed(home, { UBI_RUNNER: runner, UBI_RUNNER_STATE: join(dir, 'state'), UBI_OWNER: 'test-owner', UBICLOUD_API_KEY: PLACEHOLDER, ANTHROPIC_API_KEY: PLACEHOLDER, OPENAI_API_KEY: PLACEHOLDER, TMPDIR: dir }), join(dir, 'controller.out'), dir);
  return { p, dest, rep };
}

describe('a frontier-harbor shard killed mid-run', () => {
  test('its finished trials come back from the mirror alone, labelled recovered; no capture, job tree or key is in the mirror', async () => {
    const dir = tmp('he-frontier-mirror-');
    const home = join(dir, 'home');
    const vm = join(dir, 'vm');
    const out = join(vm, 'shard', 'results');
    const run = join(out, 'run');
    mkdirSync(home, { recursive: true });
    mkdirSync(join(run, 'jobs'), { recursive: true });
    const canary = 'fake-provider-key-canary-' + randomBytes(16).toString('hex');
    const control = randomBytes(32).toString('hex');
    const [up, px, br] = freePorts(3);
    const tasks = loadPin().shared_order.order.slice(0, 4);
    const log = join(dir, 'shard.out');

    const attest = spawnSync(process.execPath, ['scripts/frontier-harbor/to-trials.ts', 'attest', '--prereg', FIXTURE, '--out', out, '--uncounted', 'keyless mirror test'], { cwd: ROOT, env: scrubbed(home), encoding: 'utf8' });
    expect(attest.status, attest.stderr).toBe(0);
    const shard = [
      start([process.execPath, 'scripts/frontier-harbor/fake-upstream.ts', '--listen', '127.0.0.1:' + up, '--log', join(out, 'fake-upstream.jsonl'), '--bodies', join(out, 'fake-upstream-bodies.jsonl'), '--canary-env', 'FAKE_UPSTREAM_CANARY'], scrubbed(home, { FAKE_UPSTREAM_CANARY: canary }), log),
      start([process.execPath, 'runner/proxy/metering-proxy.ts', '--listen', '127.0.0.1:' + px, '--budget-ledger', join(out, 'ledger.sqlite'), '--lease-usd', '250', '--run-id', 'frontier-fixture:s1', '--new-run',
        '--usage-log', join(out, 'proxy-usage.ndjson'), '--allow-models', 'anthropic:claude-opus-5-5', '--refuse-hosted-tools', '--capture-bodies', join(run, 'jobs'), '--max-output-tokens', '128000', '--upstream', 'anthropic=http://127.0.0.1:' + up],
        scrubbed(home, { ANTHROPIC_API_KEY: canary, SHOOTOUT_PROXY_CONTROL_TOKEN: control }), log),
      start([process.execPath, 'scripts/frontier-harbor/broker.ts', '--listen', '127.0.0.1:' + br, '--proxy', 'http://127.0.0.1:' + px, '--gateway', 'http://127.0.0.1:' + px, '--models', 'anthropic:claude-opus-5-5', '--log', join(run, 'binds.jsonl'), '--capture'],
        scrubbed(home, { SHOOTOUT_PROXY_CONTROL_TOKEN: control }), log),
    ];
    await until('the proxy and the broker', () => spawnSync('curl', ['-fsS', 'http://127.0.0.1:' + px + '/__proxy/status']).status === 0 && spawnSync('curl', ['-fsS', 'http://127.0.0.1:' + br + '/binds']).status === 0, 30_000);
    shard.push(start([process.execPath, 'scripts/frontier-harbor/to-trials.ts', 'journal', '--prereg', FIXTURE, '--out', out, '--shard', 's1', '--lease-run-id', 'frontier-fixture:s1', '--every', '1'], scrubbed(home), join(out, 'run.log')));
    shard.push(start([process.execPath, join(ROOT, 'tests/fixtures/frontier-harbor/fake-harbor.ts'), '--run', run, '--broker', 'http://127.0.0.1:' + br, '--cell', 'opus-cc', '--attempt', '1', '--tasks', tasks.join(','), '--finish', '3'], scrubbed(home), log));
    const lane = controller(dir, vm, home);
    const mirrored = () => join(unpacked(join(lane.rep, 's1')), 'results', JOURNAL);
    try {
      await until('three journaled trials and the hung fourth', () => readJournal(join(out, JOURNAL)).rows.length === 3 && read(log).includes('trial 4 started and hangs'));
      await until('a mirror holding the three', () => readJournal(mirrored()).rows.length === 3);
    } catch (e) { throw new Error((e as Error).message + '\n' + read(log).slice(-2000) + read(join(out, 'run.log')).slice(-2000) + read(join(lane.dest, 'lane.log')).slice(-2000)); }
    for (const p of [...shard, lane.p]) killGroup(p);

    const finished = files(join(run, 'jobs')).filter((f) => f.endsWith('/result.json')).map((f) => ({ trial: f.split('/').at(-2)!, reward: JSON.parse(readFileSync(f, 'utf8')).verifier_result.rewards.reward as number }));
    expect(finished).toHaveLength(3);
    expect(files(join(run, 'jobs')).filter((f) => f.endsWith('/proxy-capture/'))).toHaveLength(4);
    expect(existsSync(join(out, 'trials.jsonl'))).toBe(false);
    expect(files(lane.dest).some((f) => f.includes('/proxy-capture/'))).toBe(true);
    rmSync(vm, { recursive: true, force: true });
    rmSync(lane.dest, { recursive: true, force: true });

    expect(readdirSync(join(lane.rep, 's1')).filter((f) => f === 'results' || f === 'smoke' || f.endsWith('.tmp'))).toEqual([]);
    const view = unpacked(join(lane.rep, 's1'));
    const mirror = [...files(lane.rep), ...files(view)];
    expect(mirror.filter((f) => f.includes('proxy-capture'))).toEqual([]);
    expect(existsSync(join(view, 'results', 'run'))).toBe(false);
    for (const f of mirror.filter((x) => !x.endsWith('/'))) { expect(read(f)).not.toContain(canary); expect(read(f)).not.toContain('trial-token:'); }

    const recovered = join(dir, 'recovered');
    const r = spawnSync(process.execPath, ['scripts/frontier-harbor/to-trials.ts', 'recover', '--mirror', join(lane.rep, 's1'), '--out', recovered], { cwd: ROOT, env: scrubbed(home), encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('recover: 3 trial record(s) recovered from the mirror (pass 2)');
    const rows = read(join(recovered, 'trials.jsonl')).split('\n').filter(Boolean).map((l) => JSON.parse(l) as FrontierTrialRecord);
    const want = finished.map((f) => ({ id: 'frontier-fixture/opus-cc/' + f.trial.split('__')[0] + '/a1', trial: f.trial, grade: f.reward >= 1 ? 'pass' : 'fail' })).sort((a, b) => a.id.localeCompare(b.id));
    expect(rows.map((t) => ({ id: t.trial_id, trial: t.frontier.harbor_trial, grade: t.grade as string })).sort((a, b) => a.id.localeCompare(b.id))).toEqual(want);
    for (const t of rows) {
      expect(t).toMatchObject({ cell: 'opus-cc', termination: 'completed', paths: {}, frontier: { attempt: 1, stage: null, infra_class: null, effort_flag: null, efforts_agent_loop: { requests: 2, matching: 2 }, recovered: { from: 'mirror' } } });
      expect(t.usage).toMatchObject({ meter_id: 'frontier-fixture:s1#' + t.frontier.harbor_trial, requests: 2 });
      expect(t.usage!.usd).toBeGreaterThan(0);
    }
    const summary = JSON.parse(read(join(recovered, 'recovery.json')));
    expect(summary).toMatchObject({ journal_rows: 3, recovered: 3, pass: 2, already_in_trials_jsonl: 0 });
    expect(summary.spend.not_in_a_recovered_record_usd).toBeGreaterThan(0);
    const plan = loadPlan(FIXTURE);
    const jobs = shardJobs(plan, 's1', join(dir, 'rerun'), 'http://127.0.0.1:1', loadPin(), { done: doneTrials([join(recovered, 'trials.jsonl')]) });
    expect(jobs.find((j) => j.cell === 'opus-cc' && j.attempt === 1)!.tasks).toBe(52 - 3);
  }, 180_000);
});

describe('to-trials.ts journal and recover', () => {
  const row = (id: string, at = '2026-11-09T01:00:00Z') => JSON.stringify({ journaled_at: at, meter_total_usd: 1, record: { trial_id: id, cell: 'opus-cc', started_at: '2026-11-09T00:30:00Z', grade: 'pass', usage: { usd: 0.5 }, paths: { trial_dir: 'trials/x' }, frontier: { stage: null } } });
  const mirror = (journal: string, o: { trials?: string; usage?: string; attestation?: object | null } = {}) => {
    const m = tmp('he-frontier-recover-');
    mkdirSync(join(m, 'results'));
    writeFileSync(join(m, 'results', JOURNAL), journal);
    if (o.attestation !== null) writeFileSync(join(m, 'results', 'attestation.json'), JSON.stringify(o.attestation ?? { uncounted: true, reason: 'test', preregistration: FIXTURE, attested_at: '2026-11-09T00:00:00Z' }));
    if (o.trials) writeFileSync(join(m, 'results', 'trials.jsonl'), o.trials);
    if (o.usage !== undefined) writeFileSync(join(m, 'results', 'proxy-usage.ndjson'), o.usage);
    return m;
  };
  test('a partial last line (a copy taken mid-append) is left out and counted; a bad line before the end is refused', () => {
    const r = recover(mirror(row('a') + '\n' + row('b').slice(0, 40)));
    expect(r.records.map((t) => t.trial_id)).toEqual(['a']);
    expect(r.summary).toMatchObject({ journal_rows: 1, journal_partial_lines: 1, usage_partial_lines: 0 });
    expect(() => recover(mirror(row('a').slice(0, 40) + '\n' + row('b') + '\n'))).toThrow(/HE-FRONTIER-006.*line 1 is not JSON/);

    const usageLine = JSON.stringify({ at: '2026-11-09T00:31:00Z', key: 't1', provider: 'anthropic', route: '/v1/messages', model: 'claude-opus-5-5', outcome: 'forwarded', actual_usd: 0.75 });
    const rTornUsage = recover(mirror(row('a') + '\n', { usage: usageLine + '\n' + usageLine.slice(0, 25) }));
    expect(rTornUsage.records.map((t) => t.trial_id)).toEqual(['a']);
    expect(rTornUsage.summary).toMatchObject({ journal_rows: 1, usage_partial_lines: 1, spend: { usage_log_usd: 0.75, recovered_trials_usd: 0.5, not_in_a_recovered_record_usd: 0.25 } });
    expect(() => recover(mirror(row('a') + '\n', { usage: usageLine.slice(0, 25) + '\n' + usageLine + '\n' }))).toThrow(/HE-FRONTIER-006.*line 1 is not JSON/);

    const priorTrial = JSON.stringify({ trial_id: 'prior', cell: 'opus-cc', usage: { usd: 1.2 }, frontier: { harbor_trial: 't_prior', stage: 'half' } });
    const usageMulti = [
      JSON.stringify({ at: '2026-11-09T00:10:00Z', key: 't_prior', provider: 'anthropic', route: '/v1/messages', model: 'claude-opus-5-5', outcome: 'forwarded', actual_usd: 1.2 }),
      JSON.stringify({ at: '2026-11-09T00:31:00Z', key: 't_rec', provider: 'anthropic', route: '/v1/messages', model: 'claude-opus-5-5', outcome: 'forwarded', actual_usd: 0.5 }),
      JSON.stringify({ at: '2026-11-09T00:40:00Z', key: 't_inflight', provider: 'anthropic', route: '/v1/messages', model: 'claude-opus-5-5', outcome: 'forwarded', actual_usd: 0.3 }),
    ].join('\n') + '\n';
    const rMulti = recover(mirror(row('a') + '\n', { trials: priorTrial + '\n', usage: usageMulti }));
    expect(rMulti.summary).toMatchObject({ spend: { usage_log_usd: 2.0, recovered_trials_usd: 0.5, not_in_a_recovered_record_usd: 0.3 } });
  });
  test('a trial the mirror\'s trials.jsonl records is not recovered again, and one id gives one record', () => {
    const r = recover(mirror([row('a'), row('b'), row('b', '2026-11-09T02:00:00Z')].join('\n') + '\n', { trials: JSON.stringify({ trial_id: 'a' }) + '\n' }));
    expect(r.records.map((t) => [t.trial_id, t.frontier.recovered!.journaled_at])).toEqual([['b', '2026-11-09T01:00:00Z']]);
    expect(r.summary).toMatchObject({ already_in_trials_jsonl: 1, recovered: 1 });
  });
  test('a mirror with no journal or no attestation, a counted attestation after a trial started, or an --out with trials.jsonl is refused', () => {
    expect(() => recover(tmp('he-frontier-empty-'))).toThrow(/no trials.journal.jsonl/);
    expect(() => recover(mirror(row('a') + '\n', { attestation: null }))).toThrow(/no attestation.json/);
    expect(() => recover(mirror(row('a') + '\n', { attestation: { preregistration: 'p', preregistration_commit: 'c', runner_commit: 'r', attested_at: '2026-11-09T00:45:00Z' } }))).toThrow(/dated after a recovered trial started/);
    const out = tmp('he-frontier-out-');
    writeFileSync(join(out, 'trials.jsonl'), '');
    const r = spawnSync(process.execPath, ['scripts/frontier-harbor/to-trials.ts', 'recover', '--mirror', mirror(row('a') + '\n'), '--out', out], { cwd: ROOT, env: scrubbed(tmp('he-home-')), encoding: 'utf8' });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('recover writes only into a directory without one');
  });
  test('a finished trial whose usage log lags its capture waits for a later pass, holds no other trial back, and is written flagged once the proxy deadline has passed', () => {
    const out = tmp('he-frontier-lag-');
    const order = loadPin().shared_order.order;
    writeFileSync(join(out, 'attestation.json'), JSON.stringify({ uncounted: true, reason: 'test', preregistration: FIXTURE, attested_at: '2026-11-09T00:00:00Z' }));
    const body = { model: 'claude-opus-5-5', output_config: { effort: 'high' }, tools: [{ name: 'bash' }], messages: [] };
    const usageLine = (key: string) => JSON.stringify({ at: '2026-11-09T01:01:00Z', key, provider: 'anthropic', route: '/v1/messages', model: 'claude-opus-5-5', outcome: 'forwarded', status: 200, actual_usd: 0.5, output_config_effort: 'high' }) + '\n';
    const trials = ['slow__a', 'fast__b', 'lost__c'];
    trials.forEach((name, i) => {
      const dir = join(out, 'run', 'jobs', 'opus-cc__a1', name);
      mkdirSync(join(dir, 'agent'), { recursive: true });
      mkdirSync(join(dir, 'proxy-capture'));
      writeFileSync(join(dir, 'config.json'), JSON.stringify({ task: { path: join(out, 'run', 'tasks', order[i]!) }, agent: { model_name: 'anthropic/claude-opus-5-5', kwargs: { cell: 'opus-cc', attempt: 1 } } }));
      writeFileSync(join(dir, 'agent', 'harness_settings.json'), JSON.stringify({ effort: { requested: 'high' }, endpoint: { slot_models: ['anthropic:claude-opus-5-5'] } }));
      writeFileSync(join(dir, 'proxy-capture', 'proxy-requests.ndjson'), [1, 2].map(() => JSON.stringify({ route: '/v1/messages', body }) + '\n').join(''));
      writeFileSync(join(dir, 'result.json'), JSON.stringify({ started_at: '2026-11-09T01:00:00Z', finished_at: name === 'lost__c' ? '2026-11-09T01:05:00Z' : new Date().toISOString(), verifier_result: { rewards: { reward: 1 } }, exception_info: null }));
    });
    writeFileSync(join(out, 'run', 'binds.jsonl'), trials.map((trial) => JSON.stringify({ at: '2026-11-09T00:30:00Z', trial, cell: 'opus-cc', attempt: 1, harness: 'claude-code', model: 'anthropic:claude-opus-5-5', models: ['anthropic:claude-opus-5-5'] }) + '\n').join(''));
    const usage = join(out, 'proxy-usage.ndjson');
    const refused = JSON.stringify({ at: '2026-11-09T01:02:00Z', key: 'slot:slow__a', provider: 'anthropic', route: '/v1/messages', model: null, outcome: 'refused', status: 403 }) + '\n';
    writeFileSync(usage, usageLine('slow__a') + refused + usageLine('fast__b') + usageLine('fast__b') + usageLine('lost__c'));
    const o = { prereg: FIXTURE, out, shard: 's1', leaseRunId: 'frontier-fixture:s1' };
    expect(journal(o)).toBe(2);
    expect(readJournal(join(out, JOURNAL)).rows.map((r) => [r.record.frontier.harbor_trial, r.record.frontier.unmetered_requests])).toEqual([['fast__b', undefined], ['lost__c', 1]]);
    const slow = convert(o).records.find((t) => t.frontier.harbor_trial === 'slow__a')!;
    expect(slow.frontier).toMatchObject({ unmetered_requests: 1, efforts_agent_loop: { requests: 2 } });
    expect(slow.usage).toMatchObject({ requests: 1 });
    expect(journal(o)).toBe(0);
    appendFileSync(usage, usageLine('slow__a'));
    expect(journal(o)).toBe(1);
    const rows = readJournal(join(out, JOURNAL)).rows.map((r) => r.record);
    expect(rows.map((t) => t.frontier.harbor_trial)).toEqual(['fast__b', 'lost__c', 'slow__a']);
    for (const t of [rows[0]!, rows[2]!]) {
      expect(t.usage).toMatchObject({ meter_id: 'frontier-fixture:s1#' + t.frontier.harbor_trial, requests: 2 });
      expect(t.frontier.unmetered_requests).toBeUndefined();
    }
  });
  test('a finished trial whose capture hit the size cap waits for the proxy deadline even when every counted request has a usage line', () => {
    const out = tmp('he-frontier-cap-');
    const order = loadPin().shared_order.order;
    writeFileSync(join(out, 'attestation.json'), JSON.stringify({ uncounted: true, reason: 'test', preregistration: FIXTURE, attested_at: '2026-11-09T00:00:00Z' }));
    const body = { model: 'claude-opus-5-5', output_config: { effort: 'high' }, tools: [{ name: 'bash' }], messages: [] };
    const dir = join(out, 'run', 'jobs', 'opus-cc__a1', 'capped__a');
    mkdirSync(join(dir, 'agent'), { recursive: true });
    mkdirSync(join(dir, 'proxy-capture'));
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ task: { path: join(out, 'run', 'tasks', order[0]!) }, agent: { model_name: 'anthropic/claude-opus-5-5', kwargs: { cell: 'opus-cc', attempt: 1 } } }));
    writeFileSync(join(dir, 'agent', 'harness_settings.json'), JSON.stringify({ effort: { requested: 'high' }, endpoint: { slot_models: ['anthropic:claude-opus-5-5'] } }));
    writeFileSync(join(dir, 'proxy-capture', 'proxy-requests.ndjson'), JSON.stringify({ route: '/v1/messages', body }) + '\n' + JSON.stringify({ truncated: true }) + '\n');
    const result = (finished: string) => writeFileSync(join(dir, 'result.json'), JSON.stringify({ started_at: '2026-11-09T01:00:00Z', finished_at: finished, verifier_result: { rewards: { reward: 1 } }, exception_info: null }));
    result(new Date().toISOString());
    writeFileSync(join(out, 'run', 'binds.jsonl'), JSON.stringify({ at: '2026-11-09T00:30:00Z', trial: 'capped__a', cell: 'opus-cc', attempt: 1, harness: 'claude-code', model: 'anthropic:claude-opus-5-5', models: ['anthropic:claude-opus-5-5'] }) + '\n');
    writeFileSync(join(out, 'proxy-usage.ndjson'), JSON.stringify({ at: '2026-11-09T01:01:00Z', key: 'capped__a', provider: 'anthropic', route: '/v1/messages', model: 'claude-opus-5-5', outcome: 'forwarded', status: 200, actual_usd: 0.5, output_config_effort: 'high' }) + '\n');
    const o = { prereg: FIXTURE, out, shard: 's1', leaseRunId: 'frontier-fixture:s1' };
    expect(convert(o).records[0]!.frontier.unmetered_requests).toBeUndefined();
    expect(journal(o)).toBe(0);
    result('2026-11-09T01:05:00Z');
    expect(journal(o)).toBe(1);
    expect(readJournal(join(out, JOURNAL)).rows.map((r) => r.record.frontier.harbor_trial)).toEqual(['capped__a']);
  });
  test('vm-run.sh runs the journal scrubbed beside Harbor, outside run/, and stops it in finish() before the records are written', () => {
    const src = readFileSync(join(ROOT, 'scripts/frontier-harbor/vm-run.sh'), 'utf8');
    expect(src).toContain('(cd "$repo" && exec "${safe_env[@]}" bun scripts/frontier-harbor/to-trials.ts journal --prereg "$prereg" --out "$out" --shard "$name" --lease-run-id "$run_id:$name" --every 60) >> "$out/run.log" 2>&1 &');
    const fin = src.slice(src.indexOf('finish() {'));
    expect(fin.indexOf('kill "$journal_pid"')).toBeGreaterThan(0);
    expect(fin.indexOf('kill "$journal_pid"')).toBeLessThan(fin.indexOf('to-trials.ts convert'));
    expect(src.indexOf('to-trials.ts journal')).toBeLessThan(src.indexOf('for cfg in $jobs; do'));
  });
});

describe('to-trials.ts recover reads a packed replica (Amendment 1, added 2026-11-15 (3))', () => {
  const row = (id: string) => JSON.stringify({ journaled_at: '2026-11-09T01:00:00Z', meter_total_usd: 1, record: { trial_id: id, cell: 'opus-cc', started_at: '2026-11-09T00:30:00Z', grade: 'pass', usage: { usd: 0.5 }, paths: { trial_dir: 'trials/x' }, frontier: { stage: null } } });
  for (const [ext, flag] of [['zst', '--zstd'], ['gz', '-z']] as const) {
    test('a <shard>/results.tar.' + ext + ' beside shard-vm.json is unpacked and read like a results/ tree', () => {
      const src = tmp('he-frontier-packed-src-');
      mkdirSync(join(src, 'results'));
      writeFileSync(join(src, 'results', JOURNAL), row('a') + '\n' + row('b') + '\n');
      writeFileSync(join(src, 'results', 'attestation.json'), JSON.stringify({ uncounted: true, reason: 'test', preregistration: FIXTURE, attested_at: '2026-11-09T00:00:00Z' }));
      writeFileSync(join(src, 'results', 'trials.jsonl'), JSON.stringify({ trial_id: 'a' }) + '\n');
      const rep = tmp('he-frontier-packed-');
      writeFileSync(join(rep, 'shard-vm.json'), '{}');
      execFileSync('tar', ['-C', src, flag, '-cf', join(rep, 'results.tar.' + ext), 'results']);
      const r = recover(rep);
      expect(r.records.map((t) => t.trial_id)).toEqual(['b']);
      expect(r.summary).toMatchObject({ journal_rows: 2, already_in_trials_jsonl: 1, recovered: 1, mirror: rep });
    });
  }
});

