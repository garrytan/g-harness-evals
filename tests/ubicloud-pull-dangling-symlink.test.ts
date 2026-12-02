// scripts/ubicloud/run-shard.sh pull_results merges pulled files over <dest>/results/. When an earlier pull left a
// dangling symlink at a path that a later pull overwrites with a regular file, plain cp -a fails with
// "cp: not writing through dangling symlink", aborting teardown. Passing --remove-destination unlinks existing
// non-directory destination entries before copying so dangling and live symlinks are cleanly replaced without writing
// through any symlink target. Keyless, no VM.
//
// Value: protects=run-shard.sh pull_results replaces existing dangling and live symlinks with pulled files cleanly,
// never writes through a live symlink target, updates symlink-to-symlink paths, preserves untouched files, and completes
// teardown; fails_when=cp -a fails with "not writing through dangling symlink" or writes through a live symlink target;
// why_new=pull_results had no test overwriting pre-existing symlinks in <dest>/results/; seam=real run-shard.sh --attach
// driven with a fake ubi-runner.sh under an explicit minimal env; no_claim=a real Ubicloud VM or ssh transport.

import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..');
const PLACEHOLDER = 'placeholder-not-a-key';
const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const scratch = () => { const d = mkdtempSync(join(tmpdir(), 'he-ubi-dangling-')); dirs.push(d); return d; };

describe('run-shard.sh pull_results symlink overwrite', () => {
  test('replaces dangling and live symlinks in dest/results without failing or writing through targets', () => {
    const dir = scratch();
    const outside = scratch();
    const sentinel = join(outside, 'sentinel.txt');
    const outsideDir = join(outside, 'outside-dir');
    mkdirSync(outsideDir, { recursive: true });
    writeFileSync(sentinel, 'untouched-outside-target');
    writeFileSync(join(outsideDir, 'keep-outside.txt'), 'untouched-outside-dir');

    const dest = join(dir, 'dest');
    const prevState = join(dest, 'results', 'trials', 'c1', 't1', 'state');
    const existingRealDir = join(prevState, 'existing-dir');
    mkdirSync(existingRealDir, { recursive: true });
    symlinkSync('/nonexistent/old-target', join(prevState, 'replaced-file'));
    symlinkSync(sentinel, join(prevState, 'live-link'));
    symlinkSync('/nonexistent/link-v1', join(prevState, 'updated-link'));
    symlinkSync('/nonexistent/old-pkg', join(prevState, 'dangling-to-dir'));
    symlinkSync(outsideDir, join(prevState, 'live-to-dir'));
    writeFileSync(join(prevState, 'keep.txt'), 'preserved-from-earlier-pull');
    writeFileSync(join(existingRealDir, 'prior.txt'), 'kept-in-real-dir');
    writeFileSync(join(dest, 'shard-vm.json'), JSON.stringify({ name: 's1', vm: 'vm1', size: 'standard-16', sealed: false, workload: 'harness', cleanup: 'pending' }));

    const calls = join(dir, 'calls.log');
    const runner = join(dir, 'ubi-runner.sh');
    writeFileSync(runner, [
      '#!/usr/bin/env bash',
      'cmd=$1; shift',
      'printf "%s\n" "$cmd $*" >> ' + JSON.stringify(calls),
      'case "$cmd" in',
      '  pull)',
      '    out="$3/results/trials/c1/t1/state"',
      '    mkdir -p "$out"',
      '    printf "new-regular-file" > "$out/replaced-file"',
      '    printf "new-over-live-link" > "$out/live-link"',
      '    ln -s /nonexistent/link-v2 "$out/updated-link"',
      '    mkdir -p "$out/dangling-to-dir/nested" "$out/live-to-dir/nested" "$out/existing-dir"',
      '    printf "from-dir-over-dangling" > "$out/dangling-to-dir/nested/pkg.txt"',
      '    printf "from-dir-over-live" > "$out/live-to-dir/nested/pkg.txt"',
      '    printf "added-in-real-dir" > "$out/existing-dir/new.txt"',
      '    printf "{\"trial_id\":\"t1\"}\n" > "$3/results/trials.jsonl"',
      '    ;;',
      '  ssh)',
      '    case "$2" in *"cat ~/shard/exit"*) echo 0; echo "::trials 1" ;; esac',
      '    cat > /dev/null',
      '    ;;',
      '  down) exit 0 ;;',
      '  *) exit 0 ;;',
      'esac',
    ].join('\n') + '\n', { mode: 0o755 });

    const env = {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: dir,
      UBI_RUNNER: runner,
      UBI_RUNNER_STATE: join(dir, 'state'),
      UBI_OWNER: 'test-owner',
      UBICLOUD_API_KEY: PLACEHOLDER,
    };
    const r = spawnSync('bash', [join(ROOT, 'scripts/ubicloud/run-shard.sh'), '--attach', '--dest', dest, '--poll-seconds', '1'], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 60_000,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const laneLog = existsSync(join(dest, 'lane.log')) ? readFileSync(join(dest, 'lane.log'), 'utf8') : '';
    expect(r.status, r.stderr + '\n' + laneLog).toBe(0);
    expect(readFileSync(calls, 'utf8')).toContain('down vm1');

    const replaced = join(prevState, 'replaced-file');
    expect(lstatSync(replaced).isSymbolicLink()).toBe(false);
    expect(lstatSync(replaced).isFile()).toBe(true);
    expect(readFileSync(replaced, 'utf8')).toBe('new-regular-file');

    const live = join(prevState, 'live-link');
    expect(lstatSync(live).isSymbolicLink()).toBe(false);
    expect(lstatSync(live).isFile()).toBe(true);
    expect(readFileSync(live, 'utf8')).toBe('new-over-live-link');
    expect(readFileSync(sentinel, 'utf8')).toBe('untouched-outside-target');

    const updatedLink = join(prevState, 'updated-link');
    expect(lstatSync(updatedLink).isSymbolicLink()).toBe(true);
    expect(readlinkSync(updatedLink)).toBe('/nonexistent/link-v2');

    const danglingDir = join(prevState, 'dangling-to-dir');
    expect(lstatSync(danglingDir).isSymbolicLink()).toBe(false);
    expect(lstatSync(danglingDir).isDirectory()).toBe(true);
    expect(readFileSync(join(danglingDir, 'nested', 'pkg.txt'), 'utf8')).toBe('from-dir-over-dangling');

    const liveDir = join(prevState, 'live-to-dir');
    expect(lstatSync(liveDir).isSymbolicLink()).toBe(false);
    expect(lstatSync(liveDir).isDirectory()).toBe(true);
    expect(readFileSync(join(liveDir, 'nested', 'pkg.txt'), 'utf8')).toBe('from-dir-over-live');
    expect(existsSync(join(outsideDir, 'nested'))).toBe(false);
    expect(readFileSync(join(outsideDir, 'keep-outside.txt'), 'utf8')).toBe('untouched-outside-dir');

    expect(readFileSync(join(existingRealDir, 'prior.txt'), 'utf8')).toBe('kept-in-real-dir');
    expect(readFileSync(join(existingRealDir, 'new.txt'), 'utf8')).toBe('added-in-real-dir');
    expect(readFileSync(join(prevState, 'keep.txt'), 'utf8')).toBe('preserved-from-earlier-pull');
    expect(existsSync(join(dest, '.pull'))).toBe(false);
  }, 60_000);
});
