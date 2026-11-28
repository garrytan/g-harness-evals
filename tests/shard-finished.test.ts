// internal-task: a skills-at-scale shard whose VM was destroyed before the code sync was recorded with exit 0 and cleanup done,
// so the launcher counted it finished and a whole cell (410 trials) went missing for three days. Keyless, no VM.
//
// Value: protects=(a) scripts/ubicloud/run-shard.sh records exit 3, and exits 3, for a shard that says exit 0 but brought
// back neither its shard.json nor a trial record, while a shard with its records still records exit 0; (b) fanout.sh's
// table fails a harness shard that exited 0 without a record for every trial its own manifest plans for its cells, names
// no trial id for a sealed shard, and still prints its table when a record file is unreadable; fails_when=an empty or partial shard reads as finished; seam=UBI_RUNNER
// with a fake ubi-runner.sh driven through --attach, and a fake run-shard.sh beside fanout.sh; no_claim=a real VM, ssh or
// tar, and the reason a real controller recorded exit 0 for hermes-100-a.
import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..');
const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const read = (p: string) => (existsSync(p) ? readFileSync(p, 'utf8') : '');
function script(file: string, body: string) {
  writeFileSync(file, '#!/usr/bin/env bash\n' + body + '\n');
  chmodSync(file, 0o755);
}

describe('ubicloud/run-shard.sh never records an empty shard as finished', () => {
  function attach(pulled: string) {
    const dir = mkdtempSync(join(tmpdir(), 'he-shard-finished-'));
    dirs.push(dir);
    const calls = join(dir, 'calls.log');
    const dest = join(dir, 'dest');
    script(join(dir, 'ubi-runner.sh'), [
      'cmd=$1; shift',
      'printf "%s\\n" "$cmd $*" >> "' + calls + '"',
      'case "$cmd" in',
      '  pull) case "$2" in shard/results) mkdir -p "$3/results" && ' + pulled + ' ;; *) exit 1 ;; esac ;;',
      '  ssh) case "$2" in *"cat ~/shard/exit"*) echo 0; echo "::trials 0" ;; esac; cat > /dev/null ;;',
      '  *) exit 0 ;;',
      'esac',
    ].join('\n'));
    mkdirSync(dest);
    writeFileSync(join(dest, 'shard-vm.json'), JSON.stringify({ name: 's1', vm: 'vm1', size: 'standard-16', sealed: false, workload: 'harness', cleanup: 'pending' }));
    const r = spawnSync('bash', [join(ROOT, 'scripts', 'ubicloud', 'run-shard.sh'), '--attach', '--dest', dest, '--poll-seconds', '1'], {
      cwd: ROOT, encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'],
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir, UBI_RUNNER: join(dir, 'ubi-runner.sh'), UBI_RUNNER_STATE: join(dir, 'state'), UBI_OWNER: 'test-owner', UBICLOUD_API_KEY: 'placeholder-not-a-key' },
    });
    return { code: r.status, err: r.stderr, calls: read(calls), shardVm: JSON.parse(read(join(dest, 'shard-vm.json'))), lane: read(join(dest, 'lane.log')) };
  }

  test('exit 0 with no shard.json and no trial record is recorded as exit 3, and the VM is still destroyed', () => {
    const r = attach('echo log > "$3/results/run-shard.log"');
    expect(r.code, r.err).toBe(3);
    expect(r.shardVm.exit).toBe(3);
    expect(r.shardVm.cleanup).toBe('done');
    expect(r.calls).toContain('down vm1');
    expect(r.lane).toContain('holds no shard.json and no trials.jsonl line, so it is recorded as exit 3 (did not run), not as finished');
  }, 60_000);

  test('exit 0 with its records stays exit 0', () => {
    const r = attach('echo \'{"name": "s1"}\' > "$3/results/shard.json" && echo \'{"trial_id": "t"}\' > "$3/results/trials.jsonl"');
    expect(r.code, r.err).toBe(0);
    expect(r.shardVm.exit).toBe(0);
    expect(r.lane).not.toContain('did not run');
  }, 60_000);
});

describe("fanout.sh's table checks each finished shard's records against its plan", () => {
  type Shard = { trials?: string[]; planned?: string[]; exit?: number; sealed?: boolean; raw?: string };
  const id = (t: string) => 'run/c-s1/' + t + '/r1';
  function fanout(s: Shard) {
    const dir = mkdtempSync(join(tmpdir(), 'he-fanout-gap-'));
    dirs.push(dir);
    copyFileSync(join(ROOT, 'scripts', 'ubicloud', 'fanout.sh'), join(dir, 'fanout.sh'));
    const fixture = join(dir, 'fixture');
    mkdirSync(join(fixture, 'results'), { recursive: true });
    writeFileSync(join(fixture, 'shard-vm.json'), JSON.stringify({ name: 's1', exit: s.exit ?? 0, cleanup: 'done', sealed: s.sealed ?? false }));
    if (s.planned) writeFileSync(join(fixture, 'results', 'manifest.json'), JSON.stringify({ trials: [...s.planned.map((t) => ({ id: id(t), cell: 'c-s1', task: t })), { id: 'run/c-other/a/r1', cell: 'c-other', task: 'a' }] }));
    writeFileSync(join(fixture, 'results', 'trials.jsonl'), (s.trials ?? []).map((t) => JSON.stringify({ trial_id: id(t), cell: 'c-s1' }) + '\n').join('') + (s.raw ?? ''));
    script(join(dir, 'run-shard.sh'), 'd=$(sed -E "s/.*--dest ([^ ]+).*/\\1/" <<<"$*"); mkdir -p "$d" && cp -r "' + fixture + '/." "$d/"; exit ' + (s.exit ?? 0));
    script(join(dir, 'ubi-runner.sh'), 'echo "total 0 0"');
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ commit: 'a'.repeat(40), prereg: 'prereg.json', dest: join(dir, 'dest'), size: 'standard-16', shards: [{ name: 's1', cells: 'c-s1', lease_usd: 1 }] }));
    const r = spawnSync('bash', [join(dir, 'fanout.sh'), '--manifest', join(dir, 'manifest.json')], { cwd: dir, encoding: 'utf8', timeout: 60_000, env: { PATH: process.env.PATH ?? '', HOME: dir, UBI_OWNER: 'test-owner', UBI_RUNNER: join(dir, 'ubi-runner.sh') } });
    return { code: r.status, out: r.stdout, err: r.stderr };
  }

  test('every planned trial recorded passes', () => {
    const r = fanout({ planned: ['a', 'b'], trials: ['a', 'b'] });
    expect(r.code, r.err + r.out).toBe(0);
    expect(r.out).toContain('0 with a coverage gap');
  }, 60_000);

  test('a missing trial fails the fan-out and names the shard', () => {
    const r = fanout({ planned: ['a', 'b'], trials: ['a'] });
    expect(r.code).toBe(1);
    expect(r.out).toContain('gap: shard s1 exited 0 but 1 of 2 planned trial(s) have no record, such as run/c-s1/b/r1');
    expect(r.out).toContain('1 with a coverage gap');
  }, 60_000);

  test('a sealed shard\'s gap line gives counts only, never a trial id', () => {
    const r = fanout({ planned: ['a', 'b'], trials: ['a'], sealed: true });
    expect(r.code).toBe(1);
    expect(r.out).toContain('gap: shard s1 exited 0 but 1 of 2 planned trial(s) have no record; finish it with');
    expect(r.out + r.err).not.toContain('run/c-s1/b/r1');
  }, 60_000);

  test('an unreadable trial record is a gap, and the table and total still print', () => {
    const r = fanout({ planned: ['a', 'b'], trials: ['a'], raw: '{"trial_' });
    expect(r.code).toBe(1);
    expect(r.out).toContain('gap: shard s1 exited 0 but its results/manifest.json or trial records could not be read (JSONDecodeError)');
    expect(r.out).toContain('total: 1 shard(s)');
  }, 60_000);

  test('an exit 0 with no manifest is a gap', () => {
    const r = fanout({});
    expect(r.code).toBe(1);
    expect(r.out).toContain('gap: shard s1 exited 0 but no results/manifest.json, so its planned trials cannot be checked');
  }, 60_000);
});
