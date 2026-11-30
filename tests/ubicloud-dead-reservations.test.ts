// Dead stage-cap reservations (2026-11-30, from the owner-identity run's deviations): a shard that
// launched and failed before any trial, and the reservations of a fan-out whose controller died. Keyless: fake
// ubi-runner.sh and run-shard.sh beside copies of fanout.sh and stage_ledger.py, and run-shard.sh --attach against a fake
// runner, so no VM, no ssh and no spend.
//
// Value: protects=(a) a shard whose run-shard.sh exited non-zero before it started anything on a VM gives back its
// reservation at the end of its fan-out, and one with a launch line, or a shard-vm.json launch, keeps it; (b) a launch that
// failed before any record is settled at the dollars its ledger metered once its VM is destroyed, and fanout.sh and
// stage_ledger.py count that until a later --resume reopens the lease; (c) --sweep-dead releases only this run's
// reservations in this dest whose controller provably ended (no process holds its lock on this boot, or a stale
// heartbeat after a restart), as a dry run unless --release is given, each with its reason, and leaves a live controller's,
// another run's (the stage ledger a pinned run shares included), another host's and an older line's untouched;
// fails_when=a failed or never-started shard holds stage-cap room it never spent, or a sweep releases a live, foreign or
// unprovable reservation; seam=UBI_RUNNER, a fake run-shard.sh and a SIGKILL to a real fan-out's process group;
// no_claim=a real VM, ssh, metering proxy or Capy machine sleep.

import { afterAll, describe, expect, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const ROOT = join(import.meta.dir, '..');
const UBI = join(ROOT, 'scripts', 'ubicloud');
const PLACEHOLDER = 'placeholder-not-a-key';
const BOOT = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
const GIT = spawnSync('bash', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const tmp = (p: string) => { const d = realpathSync(mkdtempSync(join(tmpdir(), p))); dirs.push(d); return d; };
const read = (p: string) => (existsSync(p) ? readFileSync(p, 'utf8') : '');
const rows = (p: string) => read(p).split('\n').filter(Boolean).map((l) => JSON.parse(l));
const script = (f: string, body: string) => { writeFileSync(f, '#!/usr/bin/env bash\n' + body + '\n'); chmodSync(f, 0o755); };
const jsonl = (p: string, xs: object[]) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, xs.map((x) => JSON.stringify(x) + '\n').join('')); };

type Shard = { name: string; cells: string; lease_usd: number; args?: string[] };
const qm = (name: string, lease: number): Shard => ({ name, cells: name, lease_usd: lease, args: ['--stage', 'main', '--shards', '8'] });

// A lane folder (fanout.sh, stage_ledger.py, prune-pending.sh, a fake runner and a fake run-shard.sh running shardBody)
// and a manifest for dest; run() runs fanout.sh with extra arguments.
function lane(o: { dest?: string; shards: Shard[]; cap: number; workload?: string; replica?: string; shardBody?: string; runId?: string; options?: string[] }) {
  const dir = tmp('he-dead-res-');
  for (const f of ['fanout.sh', 'prune-pending.sh', 'stage_ledger.py']) copyFileSync(join(UBI, f), join(dir, f));
  writeFileSync(join(dir, 'prereg.json'), JSON.stringify({ run_id: o.runId ?? 'stage-test', caps_usd: { main: o.cap } }));
  script(join(dir, 'run-shard.sh'), 'echo "$* reservation=${UBI_LEASE_RESERVATION:-}" >> ' + JSON.stringify(join(dir, 'launched')) + '\n' + (o.shardBody ?? 'exit 0'));
  script(join(dir, 'ubi-runner.sh'), 'echo "$*" >> ' + JSON.stringify(join(dir, 'calls')) + '\ncase $1 in usage) echo "total 0 0" ;; esac');
  const dest = o.dest ?? join(dir, 'dest');
  const manifest = join(dir, 'manifest.json');
  writeFileSync(manifest, JSON.stringify({ commit: 'a'.repeat(40), prereg: join(dir, 'prereg.json'), dest, stage_cap_usd: o.cap, shards: o.shards, ...(o.options ? { options: o.options } : {}) }));
  const argv = (extra: string[]) => [join(dir, 'fanout.sh'), '--manifest', manifest, ...(o.workload ? ['--workload', o.workload] : []), ...(o.replica ? ['--replicate-to', o.replica] : []), ...extra];
  const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir, UBI_RUNNER: join(dir, 'ubi-runner.sh'), UBI_RUNNER_STATE: join(dir, 'state'), UBI_OWNER: 'test-owner', UBICLOUD_API_KEY: PLACEHOLDER, ANTHROPIC_API_KEY: PLACEHOLDER, TMPDIR: dir };
  const run = (extra: string[] = [], more: Record<string, string> = {}) => {
    const r = spawnSync('bash', argv(extra), { encoding: 'utf8', timeout: 60_000, env: { ...env, ...more } });
    return { code: r.status, out: r.stdout, err: r.stderr, launched: read(join(dir, 'launched')).split('\n').filter(Boolean) };
  };
  return { dir, dest, run, argv, env };
}

// A reservation line as fanout.sh writes one, with a controller record whose lock and heartbeat sit in dest/.controllers.
function reservation(dest: string, rid: string, lease: number, c: { runId?: string | null; host?: string; boot?: string; beatAge?: number; controller?: boolean; workload?: string } = {}) {
  const ctl = join(dest, '.controllers', rid);
  mkdirSync(join(dest, '.controllers'), { recursive: true });
  writeFileSync(ctl + '.lock', '');
  writeFileSync(ctl + '.beat', String(Math.floor(Date.now() / 1000) - (c.beatAge ?? 0)) + '\n');
  const row: Record<string, unknown> = { reservation: rid, lease_usd: lease, reserved_at: '2026-11-28T21:50:00Z', by: 'fanout.sh', resume: false };
  if (c.runId !== null) row.run_id = c.runId ?? 'stage-test';
  if (c.runId !== null) row.workload = c.workload ?? 'harness';
  if (c.controller !== false) row.controller = { host: c.host ?? hostname(), boot_id: c.boot ?? BOOT, lock: ctl + '.lock', beat: ctl + '.beat' };
  return row;
}

describe('(a) a shard whose run-shard.sh stopped before it launched gives its reservation back', () => {
  test('exit 3 with no launch line is released at the end of the fan-out, and the relaunch fits under the cap', () => {
    const first = lane({ cap: 6, shards: [{ name: 's1', cells: 'c1', lease_usd: 5 }], shardBody: 'exit 3' });
    expect(first.run().code).toBe(1);
    const lines = rows(join(first.dest, 's1', 'leases.jsonl'));
    expect(lines.map((x) => Boolean(x.released))).toEqual([false, true]);
    expect(lines[1].reservation).toBe(lines[0].reservation);
    const again = lane({ dest: first.dest, cap: 6, shards: [{ name: 's1', cells: 'c1', lease_usd: 5 }] }).run();
    expect(again.code, again.err).toBe(0);
    expect(again.launched.length).toBe(1);
  }, 60_000);

  test('a launch line, or a shard-vm.json launch after the reservation, keeps it counted', () => {
    const grab = 'd=$(sed -E "s/.*--dest ([^ ]+).*/\\1/" <<<"$*"); ';
    const launched = lane({ cap: 6, shards: [{ name: 's1', cells: 'c1', lease_usd: 5 }],
      shardBody: grab + 'printf \'{"lease_usd": 5, "launched_at": "2099-01-01T00:00:00Z", "vm": "vmX", "resume": false, "reservation": "%s"}\\n\' "$UBI_LEASE_RESERVATION" >> "$d/leases.jsonl"; exit 3' });
    expect(launched.run().code).toBe(1);
    expect(rows(join(launched.dest, 's1', 'leases.jsonl')).some((x) => x.released)).toBe(false);
    const vmOnly = lane({ cap: 6, shards: [{ name: 's1', cells: 'c1', lease_usd: 5 }],
      shardBody: grab + 'echo \'{"vm": "vmY", "cleanup": "done", "launched_at": "2099-01-01T00:00:00Z"}\' > "$d/shard-vm.json"; exit 3' });
    const r = vmOnly.run();
    expect(r.code).toBe(1);
    expect(r.err).toContain('s1 may have launched under its reservation');
    expect(rows(join(vmOnly.dest, 's1', 'leases.jsonl')).some((x) => x.released)).toBe(false);
    expect(lane({ dest: vmOnly.dest, cap: 6, shards: [{ name: 's2', cells: 'c2', lease_usd: 5 }] }).run().code).toBe(2);
  }, 60_000);
});

describe('(b) a settled launch counts what its ledger metered, until a --resume reopens it', () => {
  const at = '2026-11-28T08:00:00Z';
  const seeded = (dest: string, extra: object[] = []) => jsonl(join(dest, 's0', 'leases.jsonl'), [
    { reservation: 'r0', lease_usd: 5, reserved_at: '2026-11-28T07:59:00Z', by: 'fanout.sh', resume: false },
    { lease_usd: 5, launched_at: at, vm: 'vm0', resume: false, reservation: 'r0' },
    { lease_usd: 5, launched_at: at, vm: 'vm0', resume: false, settled: true, settled_usd: 0.4, reason: 'exit 4 before any record', reservation: 'r0', by: 'run-shard.sh' },
    ...extra]);
  test('fanout.sh counts $0.40 for a settled $5 launch, and the whole $5 again after a --resume line', () => {
    const l = lane({ cap: 6, shards: [{ name: 's1', cells: 'c1', lease_usd: 5 }] });
    seeded(l.dest);
    const r = l.run();
    expect(r.code, r.err).toBe(0);
    const reopened = lane({ cap: 6, shards: [{ name: 's1', cells: 'c1', lease_usd: 5 }] });
    seeded(reopened.dest, [{ lease_usd: 5, launched_at: '2026-11-28T09:00:00Z', vm: 'vm1', resume: true }]);
    const refused = reopened.run();
    expect(refused.code).toBe(2);
    expect(refused.err).toContain('the shard leases sum to $5 plus $5 launched earlier');
  }, 60_000);

  test('the stage ledger counts a settled launch from another dest the same way', () => {
    const replica = join(tmp('he-dead-res-replica-'), 'replica');
    const other = join(tmp('he-dead-res-other-'), 's0');
    const ledger = (extra: object[] = []) => jsonl(join(replica, 'stage-ledger.jsonl'), [
      { run_id: 'stage-test', stage: 'main', dest: other, lease_usd: 5, resume: false, reservation: 'r0', reserved_at: at, by: 'fanout.sh' },
      { run_id: 'stage-test', stage: 'main', dest: other, lease_usd: 5, resume: false, reservation: 'r0', launched_at: at, vm: 'vm0', by: 'run-shard.sh' },
      { run_id: 'stage-test', stage: 'main', dest: other, lease_usd: 5, resume: false, reservation: 'r0', settled: true, settled_usd: 0.4, by: 'run-shard.sh' },
      ...extra]);
    ledger();
    const fits = lane({ cap: 6, workload: 'qm-driver', replica, shards: [qm('m1', 5)] }).run();
    expect(fits.code, fits.err).toBe(0);
    ledger([{ run_id: 'stage-test', stage: 'main', dest: other, lease_usd: 5, resume: true, launched_at: '2026-11-28T09:00:00Z', vm: 'vm1', by: 'run-shard.sh' }]);
    const refused = lane({ cap: 6, workload: 'qm-driver', replica, shards: [qm('m2', 5)] }).run();
    expect(refused.code).toBe(2);
    expect(refused.err).toContain('above the preregistered stage cap of $6');
  }, 60_000);

  test('run-shard.sh --resume of a settled qm-driver shard is refused when the reopened lease would pass the stage cap', () => {
    const dir = tmp('he-dead-res-resume-');
    const replica = join(dir, 'replica');
    const [a, b, c] = ['a', 'b', 'c'].map((n) => join(dir, n));
    const prereg = join(dir, 'prereg.json');
    const line = (dest: string, extra: object) => ({ run_id: 'stage-test', stage: 'main', dest, lease_usd: 5, resume: false, ...extra });
    jsonl(join(replica, 'stage-ledger.jsonl'), [
      line(a, { reservation: 'ra', reserved_at: at, by: 'fanout.sh' }),
      line(a, { reservation: 'ra', launched_at: at, vm: 'vm0', by: 'run-shard.sh' }),
      line(a, { reservation: 'ra', settled: true, settled_usd: 0, by: 'run-shard.sh' }),
      line(b, { reservation: 'rb', reserved_at: at, by: 'fanout.sh' }),
      line(c, { reservation: 'rc', reserved_at: at, by: 'fanout.sh' })]);
    const resume = (cap: number) => {
      writeFileSync(prereg, JSON.stringify({ run_id: 'stage-test', caps_usd: { main: cap } }));
      return spawnSync('python3', [join(UBI, 'stage_ledger.py'), 'launch', ROOT, 'HEAD', prereg, replica, a, '5', '1', '', '--stage', 'main'], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin' } });
    };
    const refused = resume(10);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('this --resume reopens a settled lease of ' + a);
    expect(refused.stderr).toContain('above the preregistered stage cap of $10');
    const fits = resume(15);
    expect(fits.status, fits.stderr).toBe(0);
    expect(fits.stdout).toBe('');
    const reopen = rows(join(replica, 'stage-ledger.jsonl')).at(-1);
    expect(reopen).toMatchObject({ dest: a, resume: true, by: 'run-shard.sh' });
    expect(reopen.reopened_at).toBeTruthy();
    const fresh = spawnSync('python3', [join(UBI, 'stage_ledger.py'), 'launch', ROOT, 'HEAD', prereg, replica, join(dir, 'd'), '5', '0', '', '--stage', 'main'], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin' } });
    expect(fresh.status).toBe(1);
    expect(fresh.stderr).toContain('above the preregistered stage cap of $15');
  }, 60_000);

  test('a --resume reopens the lease of the last launch, not a later reservation that was released', () => {
    const replica = join(tmp('he-dead-res-reopen-'), 'replica');
    const a = join(dirname(replica), 'a');
    const line = (extra: object) => ({ run_id: 'stage-test', stage: 'main', dest: a, lease_usd: 5, resume: false, ...extra });
    const ledger = [
      line({ reservation: 'r1', reserved_at: at, by: 'fanout.sh' }),
      line({ reservation: 'r1', launched_at: at, vm: 'vm0', by: 'run-shard.sh' }),
      line({ reservation: 'r1', settled: true, settled_usd: 0, by: 'run-shard.sh' }),
      line({ reservation: 'r2', reserved_at: '2026-11-28T09:00:00Z', by: 'fanout.sh' }),
      line({ reservation: 'r2', released: true, by: 'fanout.sh' })];
    const units = (extra: object[]) => {
      jsonl(join(replica, 'stage-ledger.jsonl'), [...ledger, ...extra]);
      const r = spawnSync('python3', ['-c', 'import json, sys; sys.path.insert(0, sys.argv[1]); import stage_ledger as s; print(json.dumps(s.units(sys.argv[2], "stage-test", "main", "t", "t")))', UBI, replica], { encoding: 'utf8' });
      return JSON.parse(r.stdout)[a];
    };
    expect(units([])).toEqual({ r1: 0 });
    expect(units([line({ resume: true, launched_at: '2026-11-28T10:00:00Z', vm: 'vm1', by: 'run-shard.sh' })])).toEqual({ r1: 5 });
    const l = lane({ cap: 6, shards: [{ name: 's1', cells: 'c1', lease_usd: 5 }] });
    jsonl(join(l.dest, 's0', 'leases.jsonl'), [
      { reservation: 'r1', lease_usd: 5, reserved_at: at, by: 'fanout.sh', resume: false },
      { lease_usd: 5, launched_at: at, vm: 'vm0', resume: false, reservation: 'r1' },
      { lease_usd: 5, launched_at: at, vm: 'vm0', resume: false, settled: true, settled_usd: 0, reservation: 'r1', by: 'run-shard.sh' },
      { reservation: 'r2', lease_usd: 5, reserved_at: '2026-11-28T09:00:00Z', by: 'fanout.sh', resume: false },
      { reservation: 'r2', lease_usd: 5, released: true, by: 'fanout.sh', resume: false },
      { lease_usd: 5, launched_at: '2026-11-28T10:00:00Z', vm: 'vm1', resume: true }]);
    const refused = l.run();
    expect(refused.code).toBe(2);
    expect(refused.err).toContain('the shard leases sum to $5 plus $5 launched earlier');
  }, 60_000);

  test('run-shard.sh --resume of a settled harness shard is refused unless fanout.sh launched it, before any VM call', () => {
    const dir = tmp('he-dead-res-harness-resume-');
    const runner = join(dir, 'ubi-runner.sh');
    script(runner, 'echo "$*" >> ' + JSON.stringify(join(dir, 'calls')) + '\nexit 1');
    mkdirSync(join(dir, 'bin'));
    script(join(dir, 'bin', 'git'), 'if [ "$1" = clone ]; then echo "stub git: clone stopped after the guard" >&2; exit 1; fi\nexec ' + JSON.stringify(GIT) + ' "$@"');
    const dest = join(dir, 'dest');
    mkdirSync(join(dest, 'results'), { recursive: true });
    writeFileSync(join(dest, 'results', 'shard.json'), JSON.stringify({ name: 's1' }));
    writeFileSync(join(dest, 'shard-vm.json'), JSON.stringify({ vm: 'vm0', cleanup: 'done' }));
    jsonl(join(dest, 'leases.jsonl'), [
      { lease_usd: 5, launched_at: at, vm: 'vm0', resume: false },
      { lease_usd: 5, launched_at: at, vm: 'vm0', resume: false, settled: true, settled_usd: 0, by: 'run-shard.sh' }]);
    const prereg = join(dir, 'prereg.json');
    writeFileSync(prereg, JSON.stringify({ run_id: 'resume-test', cells: [{ id: 'c1', harness: 'hermes' }] }));
    const launch = (env: Record<string, string>) => spawnSync('bash', [join(UBI, 'run-shard.sh'), '--commit', 'HEAD', '--prereg', prereg, '--name', 's1', '--cells', 'c1', '--lease-usd', '5', '--dest', dest, '--resume'], {
      cwd: ROOT, encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'],
      env: { PATH: join(dir, 'bin') + ':' + (process.env.PATH ?? '/usr/bin:/bin'), HOME: dir, TMPDIR: dir, UBI_RUNNER: runner, UBI_RUNNER_STATE: join(dir, 'state'), UBI_OWNER: 'test-owner', UBICLOUD_API_KEY: PLACEHOLDER, ANTHROPIC_API_KEY: PLACEHOLDER, ...env } });
    const refused = launch({});
    expect(refused.status).toBe(2);
    expect(refused.stderr).toContain('was settled at what it metered, so a --resume reopens its whole lease');
    expect(read(join(dir, 'calls'))).toBe('');
    const checked = launch({ UBI_STAGE_CHECKED: '1' });
    expect(checked.stderr).not.toContain('was settled at what it metered');
    expect(checked.stderr).toContain('stub git: clone stopped after the guard');
    writeFileSync(join(dest, 'leases.jsonl'), '{"lease_usd": 5, "launched_at": "' + at + '"\n');
    const torn = launch({});
    expect(torn.status).toBe(2);
    expect(torn.stderr).toContain('leases.jsonl cannot be read, so whether this --resume reopens a settled lease is not known');
    expect(read(join(dir, 'calls'))).toBe('');
    rmSync(join(dest, 'leases.jsonl'));
    const none = launch({});
    expect(none.stderr).not.toContain('refused');
    expect(none.stderr).toContain('stub git: clone stopped after the guard');
  }, 60_000);

  test('fanout.sh --resume of a settled shard books the reopened lease under the stage-cap lock, before its launch', () => {
    const dest = join(tmp('he-dead-res-window-'), 'dest');
    jsonl(join(dest, 's1', 'leases.jsonl'), [
      { reservation: 'r1', lease_usd: 5, reserved_at: '2026-11-28T07:59:00Z', by: 'fanout.sh', resume: false },
      { lease_usd: 5, launched_at: at, vm: 'vm0', resume: false, reservation: 'r1' },
      { lease_usd: 5, launched_at: at, vm: 'vm0', resume: false, settled: true, settled_usd: 0, reservation: 'r1', by: 'run-shard.sh' }]);
    const other = lane({ dest, cap: 6, shards: [{ name: 's2', cells: 'c2', lease_usd: 5 }] });
    const verdict = join(other.dir, 'verdict');
    const during = other.argv([]).map((x) => "'" + x.replace(/'/g, "'\\''") + "'").join(' ');
    const resumed = lane({ dest, cap: 6, shards: [{ name: 's1', cells: 'c1', lease_usd: 5 }], options: ['--resume'],
      shardBody: 'UBI_RUNNER=' + JSON.stringify(join(other.dir, 'ubi-runner.sh')) + ' bash ' + during + ' > /dev/null 2>&1; echo $? > ' + JSON.stringify(verdict) + '; exit 1' });
    const r = resumed.run();
    expect(r.launched.length, r.err).toBe(1);
    const reopen = rows(join(dest, 's1', 'leases.jsonl')).find((x) => x.resume && x.by === 'fanout.sh');
    expect(reopen).toMatchObject({ resume: true, by: 'fanout.sh', lease_usd: 5, run_id: 'stage-test' });
    expect(r.launched[0]).toContain('reservation=' + reopen.reservation);
    expect(read(verdict).trim()).toBe('2');
    expect(read(join(other.dir, 'launched'))).toBe('');
  }, 60_000);

  test('a fanout.sh --resume whose shard never launches gives the reopening back, and a queued reservation of the same shard still counts', () => {
    const settledS1 = (dest: string, extra: object[] = []) => jsonl(join(dest, 's1', 'leases.jsonl'), [
      { reservation: 'r1', lease_usd: 5, reserved_at: '2026-11-28T07:59:00Z', by: 'fanout.sh', resume: false },
      { lease_usd: 5, launched_at: at, vm: 'vm0', resume: false, reservation: 'r1' },
      { lease_usd: 5, launched_at: at, vm: 'vm0', resume: false, settled: true, settled_usd: 0, reservation: 'r1', by: 'run-shard.sh' }, ...extra]);
    const resumed = lane({ cap: 6, shards: [{ name: 's1', cells: 'c1', lease_usd: 5 }], options: ['--resume'], shardBody: 'exit 3' });
    settledS1(resumed.dest);
    expect(resumed.run().launched.length).toBe(1);
    const lines = rows(join(resumed.dest, 's1', 'leases.jsonl'));
    expect(lines.at(-1)).toMatchObject({ reservation: lines.at(-2).reservation, released: true });
    const fresh = lane({ dest: resumed.dest, cap: 6, shards: [{ name: 's2', cells: 'c2', lease_usd: 5 }] }).run();
    expect(fresh.code, fresh.err).toBe(0);
    const queued = lane({ cap: 6, shards: [{ name: 's1', cells: 'c1', lease_usd: 5 }], options: ['--resume'] });
    settledS1(queued.dest, [{ reservation: 'r2', lease_usd: 5, reserved_at: '2026-11-28T09:00:00Z', by: 'fanout.sh', resume: false }]);
    const refused = queued.run();
    expect(refused.code).toBe(2);
    expect(refused.err).toContain('the shard leases sum to $5 plus $5 launched earlier');
    expect(refused.launched.length).toBe(0);
  }, 60_000);
});

// run-shard.sh --attach to a launched shard whose VM exits 4 with no record; the pull brings back a ledger that committed
// $0.25 settled plus a $0.12 reservation still open. records puts trial lines in results; seed(dest) runs before the attach.
// smoke: the shard/smoke pull brings back an empty folder (unset), a smoke ledger that committed that many dollars, or fails (null).
const ledgerDb = (db: string, usd: number) => spawnSync('python3', ['-c', 'import sqlite3, sys; d = sqlite3.connect(sys.argv[1]); d.execute("CREATE TABLE entries (seq INTEGER PRIMARY KEY, id TEXT, run_id TEXT, reserved_usd REAL, actual_usd REAL, status TEXT)"); d.execute("INSERT INTO entries (id, run_id, reserved_usd, actual_usd, status) VALUES (?, ?, ?, ?, ?)", ("s", "smoke", 1.0, float(sys.argv[2]), "reconciled")); d.commit()', db, String(usd)]);
function attach(o: { workload?: string; records?: string; replica?: string; seed?: (dest: string) => void; smoke?: number | null; walWarn?: boolean; vm?: string }) {
  const dir = tmp('he-dead-res-attach-');
  const dest = join(dir, 'dest');
  const at = '2026-11-28T08:00:00Z';
  mkdirSync(dest, { recursive: true });
  const db = join(dir, 'ledger.sqlite');
  spawnSync('python3', ['-c', 'import sqlite3, sys; d = sqlite3.connect(sys.argv[1]); d.execute("CREATE TABLE entries (seq INTEGER PRIMARY KEY, id TEXT, run_id TEXT, reserved_usd REAL, actual_usd REAL, status TEXT)"); d.execute("INSERT INTO entries (id, run_id, reserved_usd, actual_usd, status) VALUES (?, ?, ?, ?, ?)", ("a", "r", 1.0, 0.25, "reconciled")); d.execute("INSERT INTO entries (id, run_id, reserved_usd, actual_usd, status) VALUES (?, ?, ?, ?, ?)", ("b", "r", 0.12, None, "reserved")); d.commit()', db]);
  const workload = o.workload ?? 'harness';
  const recordFile = workload === 'qm-driver' ? 'turns.jsonl' : 'trials.jsonl';
  const vm = o.vm ?? 'vm1';
  writeFileSync(join(dest, 'shard-vm.json'), JSON.stringify({ name: 's1', vm, size: 'standard-16', sealed: false, workload, cleanup: 'pending', launched_at: at, lease_usd: 5 }));
  jsonl(join(dest, 'leases.jsonl'), [
    { reservation: 'r1', lease_usd: 5, reserved_at: '2026-11-28T07:59:00Z', by: 'fanout.sh', resume: false },
    { lease_usd: 5, launched_at: at, vm, resume: false, reservation: 'r1' }]);
  o.seed?.(dest);
  const smokeDb = join(dir, 'smoke-ledger.sqlite');
  if (typeof o.smoke === 'number') ledgerDb(smokeDb, o.smoke);
  const smokePull = o.smoke === null ? 'exit 1' : 'mkdir -p "$3/smoke/results"' + (typeof o.smoke === 'number' ? ' && cp ' + JSON.stringify(smokeDb) + ' "$3/smoke/results/ledger.sqlite"' : '');
  const runner = join(dir, 'ubi-runner.sh');
  script(runner, [
    'cmd=$1; shift',
    'case "$cmd" in',
    '  pull) case "$2" in shard/results) mkdir -p "$3/results" && cp ' + JSON.stringify(db) + ' "$3/results/ledger.sqlite"' + (o.records ? ' && printf %s ' + JSON.stringify(o.records) + ' > "$3/results/' + recordFile + '"' : '') + (o.walWarn ? ' && echo "tar: results/ledger.sqlite-wal: Cannot open: Permission denied" >&2 && exit 1' : '') + ' ;; shard/smoke) ' + smokePull + ' ;; *) exit 1 ;; esac ;;',
    '  ssh) case "$2" in *"cat ~/shard/exit"*) echo 4; echo "::trials 0" ;; *shard-results=yes*) echo shard-results=yes ;; esac; cat > /dev/null ;;',
    '  *) exit 0 ;;',
    'esac'].join('\n'));
  const r = spawnSync('bash', [join(UBI, 'run-shard.sh'), '--attach', '--dest', dest, '--poll-seconds', '1', ...(o.replica ? ['--replicate-to', o.replica] : [])], {
    cwd: ROOT, encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir, TMPDIR: dir, UBI_RUNNER: runner, UBI_RUNNER_STATE: join(dir, 'state'), UBI_OWNER: 'test-owner', UBICLOUD_API_KEY: PLACEHOLDER },
  });
  return { code: r.status, err: r.stderr, dest, lane: read(join(dest, 'lane.log')), leases: rows(join(dest, 'leases.jsonl')) };
}

describe('(b) run-shard.sh settles a launch that failed before any record', () => {
  test('exit 4 with no trial record: the lease is settled at the $0.37 its ledger committed, once the VM is destroyed', () => {
    const r = attach({});
    expect(r.code).toBe(4);
    expect(JSON.parse(read(join(r.dest, 'shard-vm.json'))).cleanup).toBe('done');
    const s = r.leases.filter((x) => x.settled);
    expect(s.length, r.lane).toBe(1);
    expect(s[0]).toMatchObject({ reservation: 'r1', launched_at: '2026-11-28T08:00:00Z', vm: 'vm1', lease_usd: 5, settled_usd: 0.37, resume: false, by: 'run-shard.sh' });
    expect(s[0].reason).toContain('exit 4 before any record; metered $0.37 in results/ledger.sqlite');
    expect(r.lane).toContain('lease settled at $0.37 of $5');
  }, 60_000);

  test('a harness canary whose paid smoke failed is settled at what its smoke ledger metered, and not at all when shard/smoke did not come back', () => {
    const paid = attach({ smoke: 0.5 });
    expect(paid.code).toBe(4);
    const s = paid.leases.filter((x) => x.settled);
    expect(s.length, paid.lane).toBe(1);
    expect(s[0].settled_usd).toBe(0.87);
    expect(s[0].reason).toContain('metered $0.87 in results/ledger.sqlite, smoke/results/ledger.sqlite');
    const lost = attach({ smoke: null });
    expect(lost.code).toBe(4);
    expect(lost.leases.some((x) => x.settled)).toBe(false);
    expect(lost.lane).toContain('lease not settled: the harness smoke spends under its own ledger');
  }, 60_000);

  test('a ledger with an unmerged -wal settles nothing', () => {
    const r = attach({ seed: (dest) => { mkdirSync(join(dest, 'smoke', 'results'), { recursive: true }); writeFileSync(join(dest, 'smoke', 'results', 'ledger.sqlite-wal'), 'x'); writeFileSync(join(dest, 'smoke', 'results', 'ledger.sqlite'), ''); } });
    expect(r.code).toBe(4);
    expect(r.leases.some((x) => x.settled)).toBe(false);
    expect(r.lane).toContain('has an unmerged -wal');
  }, 60_000);

  test('a teardown pull that could not read the ledger\'s -wal keeps the VM, names it with the reason and its TTL, and settles nothing', () => {
    const vm = 'he-s1-4102444800-ab12-t5';
    const r = attach({ walWarn: true, vm });
    expect(r.code).toBe(4);
    expect(r.leases.some((x) => x.settled)).toBe(false);
    const v = JSON.parse(read(join(r.dest, 'shard-vm.json')));
    expect(v.cleanup).toBe('pending');
    expect(v).toMatchObject({ cleanup_reason: 'stale ledger: the teardown pull could not read a ledger\'s -wal or -shm; VM kept', ttl_ends_at: '2100-01-01T05:00:00Z' });
    expect(read(join(r.dest, 'cleanup-pending'))).toBe(vm + '\n');
    expect(r.err).toContain('UBICLOUD: left=1 owner=test-owner vm=' + vm + ' kept=1 reason=stale-ledger ttl_ends=2100-01-01T05:00:00Z');
    expect(r.lane).toContain('so ' + vm + ' is NOT destroyed (its TTL ends at 2100-01-01T05:00:00Z');
    expect(r.lane).not.toContain('destroying ' + vm);
    expect(r.leases.at(-1)).toMatchObject({ kept_vm: vm, reason: v.cleanup_reason.split('; VM kept')[0], ttl_ends_at: '2100-01-01T05:00:00Z', by: 'run-shard.sh' });
    const prereg = join(r.dest, 'prereg.json');
    writeFileSync(prereg, JSON.stringify({ run_id: 'kept-test', cells: [{ id: 'c1', harness: 'hermes' }] }));
    const runner = join(dirname(r.dest), 'refusing-runner.sh');
    script(runner, 'echo "$*" >> ' + JSON.stringify(join(dirname(r.dest), 'calls')) + '\nexit 1');
    const again = spawnSync('bash', [join(UBI, 'run-shard.sh'), '--commit', 'HEAD', '--prereg', prereg, '--name', 's1', '--cells', 'c1', '--lease-usd', '5', '--dest', r.dest, '--resume'], { cwd: ROOT, encoding: 'utf8', timeout: 60_000, env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: r.dest, UBI_OWNER: 'test-owner', UBICLOUD_API_KEY: PLACEHOLDER, ANTHROPIC_API_KEY: PLACEHOLDER, UBI_RUNNER: runner, UBI_RUNNER_STATE: join(dirname(r.dest), 'state') } });
    expect(again.status).toBe(2);
    expect(again.stderr).toContain('has a kept VM (' + vm);
    expect(read(join(dirname(r.dest), 'calls'))).not.toContain('create');
  }, 60_000);

  test('a qm-driver VM kept for a stale ledger is named in the stage ledger too, and the line counts nothing there', () => {
    const replica = join(tmp('he-dead-res-replica-'), 'replica');
    const r = attach({ workload: 'qm-driver', replica, walWarn: true, seed: (dest) => jsonl(join(replica, 'stage-ledger.jsonl'), [
      { run_id: 'qm-run', stage: 'main', dest, lease_usd: 5, resume: false, reservation: 'r1', reserved_at: '2026-11-28T07:59:00Z', by: 'fanout.sh' },
      { run_id: 'qm-run', stage: 'main', dest, lease_usd: 5, resume: false, reservation: 'r1', launched_at: '2026-11-28T08:00:00Z', vm: 'vm1', by: 'run-shard.sh' }]) });
    expect(r.code).toBe(4);
    const l = rows(join(replica, 'stage-ledger.jsonl'));
    expect(l.some((x) => x.settled)).toBe(false);
    expect(l.at(-1)).toMatchObject({ run_id: 'qm-run', stage: 'main', dest: r.dest, kept_vm: 'vm1', ttl_ends_at: null, by: 'run-shard.sh' });
    expect(l.at(-1).reason).toContain('stale ledger');
    expect(r.err).toContain('reason=stale-ledger ttl_ends=none');
    const u = spawnSync('python3', ['-c', 'import json, sys; sys.path.insert(0, sys.argv[1]); sys.dont_write_bytecode = True; import stage_ledger as s; print(json.dumps(s.units(sys.argv[2], "qm-run", "main", "t", "w")))', UBI, replica], { encoding: 'utf8' });
    expect(u.status, u.stderr).toBe(0);
    expect(JSON.parse(u.stdout)).toEqual({ [r.dest]: { r1: 5 } });
  }, 60_000);

  test('a shard with a trial record is not settled: its whole lease still counts', () => {
    const r = attach({ records: '{"trial_id": "t1"}\n' });
    expect(r.code).toBe(4);
    expect(r.leases.some((x) => x.settled)).toBe(false);
  }, 60_000);

  test('a qm-driver launch is settled in the stage ledger too, under its reservation\'s run id and stage', () => {
    const replica = join(tmp('he-dead-res-replica-'), 'replica');
    const r = attach({ workload: 'qm-driver', replica, seed: (dest) => jsonl(join(replica, 'stage-ledger.jsonl'), [
      { run_id: 'qm-run', stage: 'main', dest, lease_usd: 5, resume: false, reservation: 'r1', reserved_at: '2026-11-28T07:59:00Z', by: 'fanout.sh' },
      { run_id: 'qm-run', stage: 'main', dest, lease_usd: 5, resume: false, reservation: 'r1', launched_at: '2026-11-28T08:00:00Z', vm: 'vm1', by: 'run-shard.sh' }]) });
    expect(r.code).toBe(4);
    const s = rows(join(replica, 'stage-ledger.jsonl')).filter((x) => x.settled);
    expect(s.length, r.lane).toBe(1);
    expect(s[0]).toMatchObject({ run_id: 'qm-run', stage: 'main', dest: r.dest, reservation: 'r1', settled_usd: 0.37 });
  }, 60_000);
});

describe('(c) --sweep-dead releases only reservations whose fan-out provably ended', () => {
  test('a dead controller on this boot: a dry run changes nothing, --release writes the release with its reason, and the relaunch fits', () => {
    const l = lane({ cap: 6, shards: [{ name: 's1', cells: 'c1', lease_usd: 5 }] });
    jsonl(join(l.dest, 's1', 'leases.jsonl'), [reservation(l.dest, 'r-dead', 5)]);
    const before = read(join(l.dest, 's1', 'leases.jsonl'));
    const dry = l.run(['--sweep-dead']);
    expect(dry.code, dry.err).toBe(0);
    expect(dry.out).toContain('s1 reservation r-dead ($5): would release: nothing holds its controller lock');
    expect(dry.out).toContain('dry run: 1 reservation(s), $5, would be released');
    expect(read(join(l.dest, 's1', 'leases.jsonl'))).toBe(before);
    expect(l.run().err).toContain('1 stage-cap reservation(s), $5, in ' + l.dest + ' belong to a fan-out that has provably ended');
    const rel = l.run(['--sweep-dead', '--release']);
    expect(rel.code, rel.err).toBe(0);
    const last = rows(join(l.dest, 's1', 'leases.jsonl')).at(-1);
    expect(last).toMatchObject({ reservation: 'r-dead', released: true, by: 'fanout.sh sweep' });
    expect(last.reason).toContain('nothing holds its controller lock');
    const after = l.run();
    expect(after.code, after.err).toBe(0);
    expect(after.launched.length).toBe(1);
  }, 60_000);

  test('a live controller (its lock held), another run, an older line, another host, a launched shard and a live VM are all left', async () => {
    const l = lane({ cap: 6, shards: [{ name: 's1', cells: 'c1', lease_usd: 1 }] });
    const live = reservation(l.dest, 'r-live', 1);
    jsonl(join(l.dest, 's1', 'leases.jsonl'), [live]);
    jsonl(join(l.dest, 's2', 'leases.jsonl'), [reservation(l.dest, 'r-other', 1, { runId: 'owner-identity-2026-11' })]);
    jsonl(join(l.dest, 's3', 'leases.jsonl'), [reservation(l.dest, 'r-old', 1, { runId: null, controller: false })]);
    jsonl(join(l.dest, 's4', 'leases.jsonl'), [reservation(l.dest, 'r-host', 1, { host: 'another-machine' })]);
    jsonl(join(l.dest, 's5', 'leases.jsonl'), [reservation(l.dest, 'r-run', 1), { lease_usd: 1, launched_at: '2026-11-28T21:55:00Z', vm: 'vm5', resume: false, reservation: 'r-run' }]);
    jsonl(join(l.dest, 's6', 'leases.jsonl'), [reservation(l.dest, 'r-vm', 1)]);
    jsonl(join(l.dest, 's7', 'leases.jsonl'), [reservation(l.dest, 'r-qm', 1, { workload: 'qm-driver' })]);
    writeFileSync(join(l.dest, 's6', 'shard-vm.json'), JSON.stringify({ vm: 'vm6', cleanup: 'pending' }));
    const before = ['s1', 's2', 's3', 's4', 's5', 's6', 's7'].map((s) => read(join(l.dest, s, 'leases.jsonl')));
    const holder = spawn('flock', [(live.controller as { lock: string }).lock, 'sleep', '30'], { stdio: 'ignore' });
    try {
      await Bun.sleep(500);
      const r = l.run(['--sweep-dead', '--release']);
      expect(r.code, r.err).toBe(0);
      expect(r.out).toContain('s1 reservation r-live ($1): left counted: its fan-out, or a shard it started, still holds');
      expect(r.out).toContain('s2 reservation r-other ($1): left counted: reserved for run owner-identity-2026-11, not stage-test');
      expect(r.out).toContain('s3 reservation r-old ($1): left counted: written before reservations named their run and controller');
      expect(r.out).toContain('s4 reservation r-host ($1): left counted: its fan-out ran on host another-machine');
      expect(r.out).toContain('s6 reservation r-vm ($1): left counted:');
      expect(r.out).toContain('whose cleanup is not done (run-shard.sh --attach first)');
      expect(r.out).toContain('s7 reservation r-qm ($1): left counted: it was reserved by a --workload qm-driver fan-out, so this --workload harness sweep cannot release it');
      expect(r.out).not.toContain('r-run');
      expect(r.out).toContain('no reservation in ' + l.dest + ' belongs to a fan-out that has provably ended');
      expect(['s1', 's2', 's3', 's4', 's5', 's6', 's7'].map((s) => read(join(l.dest, s, 'leases.jsonl')))).toEqual(before);
    } finally { holder.kill(); }
  }, 60_000);

  test('after a restart (another boot id), only a heartbeat older than UBI_CONTROLLER_STALE_SECONDS proves the fan-out ended', () => {
    const l = lane({ cap: 6, shards: [{ name: 's1', cells: 'c1', lease_usd: 1 }] });
    jsonl(join(l.dest, 's1', 'leases.jsonl'), [reservation(l.dest, 'r-stale', 1, { boot: 'another-boot', beatAge: 3600 })]);
    jsonl(join(l.dest, 's2', 'leases.jsonl'), [reservation(l.dest, 'r-fresh', 1, { boot: 'another-boot', beatAge: 60 })]);
    const r = l.run(['--sweep-dead', '--release']);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain('s1 reservation r-stale ($1): released: this machine restarted since (boot id changed) and its heartbeat stopped 60 minutes ago');
    expect(r.out).toMatch(/s2 reservation r-fresh \(\$1\): left counted: its heartbeat is \d+s old, not over UBI_CONTROLLER_STALE_SECONDS/);
    expect(rows(join(l.dest, 's2', 'leases.jsonl')).length).toBe(1);
  }, 60_000);

  test('qm-driver: the sweep releases this run\'s dead reservation in both ledgers and leaves another run\'s live line in the shared stage ledger', async () => {
    const replica = join(tmp('he-dead-res-replica-'), 'replica');
    const l = lane({ cap: 6, workload: 'qm-driver', replica, shards: [qm('m1', 5)] });
    const pinnedDest = join(tmp('he-dead-res-pinned-'), 'dest');
    const theirs = reservation(pinnedDest, 'r-theirs', 5, { runId: 'owner-identity-2026-11', workload: 'qm-driver' });
    const mine = reservation(l.dest, 'r-mine', 5, { workload: 'qm-driver' });
    jsonl(join(pinnedDest, 'p1', 'leases.jsonl'), [theirs]);
    jsonl(join(l.dest, 'm0', 'leases.jsonl'), [mine]);
    jsonl(join(replica, 'stage-ledger.jsonl'), [
      { run_id: 'owner-identity-2026-11', stage: 'main', dest: join(pinnedDest, 'p1'), lease_usd: 5, resume: false, reservation: 'r-theirs', reserved_at: theirs.reserved_at, by: 'fanout.sh' },
      { run_id: 'stage-test', stage: 'main', dest: join(l.dest, 'm0'), lease_usd: 5, resume: false, reservation: 'r-mine', reserved_at: mine.reserved_at, by: 'fanout.sh' }]);
    const ledgerBefore = read(join(replica, 'stage-ledger.jsonl'));
    const theirsBefore = read(join(pinnedDest, 'p1', 'leases.jsonl'));
    const holder = spawn('flock', [(theirs.controller as { lock: string }).lock, 'sleep', '30'], { stdio: 'ignore' });
    try {
      await Bun.sleep(500);
      expect(l.run().code).toBe(2);
      const r = l.run(['--sweep-dead', '--release']);
      expect(r.code, r.err).toBe(0);
      expect(r.out).toContain('m0 reservation r-mine ($5): released');
      expect(r.out).not.toContain('r-theirs');
      const ledger = read(join(replica, 'stage-ledger.jsonl'));
      expect(ledger.startsWith(ledgerBefore)).toBe(true);
      const added = ledger.slice(ledgerBefore.length).split('\n').filter(Boolean).map((x) => JSON.parse(x));
      expect(added.length).toBe(1);
      expect(added[0]).toMatchObject({ run_id: 'stage-test', stage: 'main', dest: join(l.dest, 'm0'), reservation: 'r-mine', released: true });
      expect(read(join(pinnedDest, 'p1', 'leases.jsonl'))).toBe(theirsBefore);
      const after = l.run();
      expect(after.code, after.err).toBe(0);
    } finally { holder.kill(); }
  }, 60_000);

  test('a real fan-out killed with SIGKILL: its reservations name it, a sweep while it runs leaves them, and one after it died releases them', async () => {
    const l = lane({ cap: 10, shards: [{ name: 's1', cells: 'c1', lease_usd: 5 }, { name: 's2', cells: 'c2', lease_usd: 5 }], shardBody: 'sleep 30; exit 0' });
    const child = spawn('bash', l.argv([]), { env: l.env, detached: true, stdio: 'ignore' });
    try {
      const p = join(l.dest, 's2', 'leases.jsonl');
      for (let i = 0; i < 100 && !(existsSync(p) && read(join(l.dir, 'launched')).split('\n').filter(Boolean).length >= 2); i++) await Bun.sleep(200);
      const reserved = rows(p)[0];
      expect(reserved).toMatchObject({ run_id: 'stage-test', by: 'fanout.sh' });
      expect(reserved.controller).toMatchObject({ host: hostname(), boot_id: BOOT });
      expect(reserved.controller.lock.startsWith(join(l.dest, '.controllers') + '/')).toBe(true);
      const alive = l.run(['--sweep-dead', '--release']);
      expect(alive.out).toContain('left counted: its fan-out, or a shard it started, still holds');
      expect(rows(p).length).toBe(1);
    } finally { process.kill(-child.pid!, 'SIGKILL'); }
    await Bun.sleep(1000);
    const dead = l.run(['--sweep-dead', '--release']);
    expect(dead.code, dead.err).toBe(0);
    expect(dead.out).toContain('s1 reservation');
    expect(dead.out).toContain('s2 reservation');
    expect(dead.out.match(/: released: nothing holds its controller lock/g)?.length).toBe(2);
    expect(rows(join(l.dest, 's1', 'leases.jsonl')).at(-1)).toMatchObject({ released: true, by: 'fanout.sh sweep' });
  }, 60_000);
});
