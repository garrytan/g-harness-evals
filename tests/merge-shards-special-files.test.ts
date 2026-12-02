// scripts/merge-shards.ts copies trial directories containing harness scratch state (state/tmp/, workspace/) that can
// hold Unix FIFO pipes, Unix domain sockets, and dangling symlinks. cpSync throws EINVAL on FIFOs and sockets unless
// filtered by lstatSync, and symlinks must be copied verbatim without dereferencing.
//
// Value: protects=mergeShards succeeds on shard trees containing FIFOs, Unix sockets, and dangling/live symlinks inside
// trial state directories, skips special files and SECRET_FILES, preserves symlinks verbatim, and produces a merged tree
// that scripts/sealed/export.ts rawEntries archives cleanly; fails_when=cpSync throws on a FIFO/socket or dereferences
// symlinks during shard merging; why_new=merge-shards tests previously only covered regular files and directories;
// seam=real mergeShards and rawEntries on temporary directories with real mkfifo pipes, AF_UNIX sockets, and symlinks;
// no_claim=device nodes requiring root mknod or remote VM pulls (covered by tests/ubicloud-pull-dangling-symlink.test.ts).

import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mergeShards, shouldCopyShardEntry } from '../scripts/merge-shards.ts';
import { rawEntries } from '../scripts/sealed/export.ts';

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const scratch = () => { const d = mkdtempSync(join(tmpdir(), 'he-merge-special-')); dirs.push(d); return d; };

function makeFifo(path: string): void {
  const r = spawnSync('mkfifo', [path], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`mkfifo failed: ${r.stderr}`);
}

function makeSocket(path: string): void {
  const r = spawnSync('python3', ['-c', 'import socket,sys; s=socket.socket(socket.AF_UNIX); s.bind(sys.argv[1])', path], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`unix socket bind failed: ${r.stderr}`);
}

describe('merge-shards special files and symlinks', () => {
  test('shouldCopyShardEntry skips FIFOs, Unix sockets, and secret files while allowing regular files, directories, and symlinks', () => {
    const dir = scratch();
    const reg = join(dir, 'ok.txt');
    const sub = join(dir, 'sub');
    const fifo = join(dir, 'p.fifo');
    const sock = join(dir, 's.sock');
    const dangling = join(dir, 'dangling');
    const secret = join(dir, 'token');
    const secretLink = join(dir, 'tokens.json');
    writeFileSync(reg, 'ok');
    mkdirSync(sub);
    makeFifo(fifo);
    makeSocket(sock);
    symlinkSync('/nonexistent/target', dangling);
    writeFileSync(secret, 'not-copied');
    symlinkSync('/nonexistent/tokens', secretLink);

    expect(shouldCopyShardEntry(reg)).toBe(true);
    expect(shouldCopyShardEntry(sub)).toBe(true);
    expect(shouldCopyShardEntry(dangling)).toBe(true);
    expect(shouldCopyShardEntry(fifo)).toBe(false);
    expect(shouldCopyShardEntry(sock)).toBe(false);
    expect(shouldCopyShardEntry(secret)).toBe(false);
    expect(shouldCopyShardEntry(secretLink)).toBe(false);
  });

  test('mergeShards skips FIFOs and Unix sockets under state/tmp, copies symlinks verbatim, excludes secrets, and passes export rawEntries', () => {
    const root = scratch();
    const outside = scratch();
    const outsideFile = join(outside, 'outside.txt');
    writeFileSync(outsideFile, 'do-not-dereference');

    const s1 = join(root, 's1');
    const trialDir = join(s1, 'trials', 'c1', 't1', 'r1');
    const stateTmp = join(trialDir, 'state', 'tmp');
    const preflightDir = join(s1, 'preflight-open');
    mkdirSync(stateTmp, { recursive: true });
    mkdirSync(preflightDir, { recursive: true });

    const manifest = {
      schema_version: 1,
      run_id: 'run-special',
      prereg_sha256: 'abc',
      created_at: '2026-12-02T00:00:00Z',
      cells: [{ id: 'c1' }],
      trials: [{ id: 'run-special/c1/t1/r1', cell: 'c1', task: 't1', repetition: 1 }],
    };
    writeFileSync(join(s1, 'manifest.json'), JSON.stringify(manifest));
    writeFileSync(join(s1, 'trials.jsonl'), JSON.stringify({ trial_id: 'run-special/c1/t1/r1', cell: 'c1', task: 't1', termination: 'completed', grade: 'pass' }) + '\n');
    writeFileSync(join(trialDir, 'trial.json'), '{"ok":true}\n');
    writeFileSync(join(stateTmp, 'note.txt'), 'scratch-ok');
    makeFifo(join(stateTmp, 'claude.fifo'));
    makeSocket(join(stateTmp, 'ipc.sock'));
    symlinkSync('/opt/harness/missing-binary', join(stateTmp, 'dangling-abs'));
    symlinkSync('../missing-rel', join(stateTmp, 'dangling-rel'));
    symlinkSync(outsideFile, join(stateTmp, 'live-outside'));
    writeFileSync(join(preflightDir, 'manifest.json'), '{"brain":1}\n');
    writeFileSync(join(preflightDir, 'token'), 'secret-bearer');
    writeFileSync(join(preflightDir, 'tokens.json'), '{}');

    const out = join(root, 'merged');
    const merged = mergeShards(out, [{ name: 's1', dir: s1 }]);
    expect(merged.cells).toEqual({ c1: 's1' });

    const outTmp = join(out, 'trials', 'c1', 't1', 'r1', 'state', 'tmp');
    expect(readFileSync(join(outTmp, 'note.txt'), 'utf8')).toBe('scratch-ok');
    expect(() => lstatSync(join(outTmp, 'claude.fifo'))).toThrow();
    expect(() => lstatSync(join(outTmp, 'ipc.sock'))).toThrow();
    expect(lstatSync(join(outTmp, 'dangling-abs')).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(outTmp, 'dangling-abs'))).toBe('/opt/harness/missing-binary');
    expect(lstatSync(join(outTmp, 'dangling-rel')).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(outTmp, 'dangling-rel'))).toBe('../missing-rel');
    expect(lstatSync(join(outTmp, 'live-outside')).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(outTmp, 'live-outside'))).toBe(outsideFile);
    expect(existsSync(join(out, 's1.preflight-open', 'manifest.json'))).toBe(true);
    expect(existsSync(join(out, 's1.preflight-open', 'token'))).toBe(false);
    expect(existsSync(join(out, 's1.preflight-open', 'tokens.json'))).toBe(false);

    const entries = rawEntries(out).map((e) => e.path).sort();
    expect(entries).toContain('trials/c1/t1/r1/trial.json');
    expect(entries).toContain('trials.jsonl');
    expect(entries.some((p) => p.includes('/state/'))).toBe(false);
  });

  test('mergeShards remaps top-level per-shard symlinks that point to renamed shard artifacts', () => {
    const root = scratch();
    const s1 = join(root, 's1');
    const preflightDir = join(s1, 'preflight-open');
    mkdirSync(preflightDir, { recursive: true });
    const manifest = {
      schema_version: 1,
      run_id: 'run-symlink-remap',
      prereg_sha256: 'abc',
      created_at: '2026-12-02T00:00:00Z',
      cells: [{ id: 'c1' }],
      trials: [{ id: 'run-symlink-remap/c1/t1/r1', cell: 'c1', task: 't1', repetition: 1 }],
    };
    writeFileSync(join(s1, 'manifest.json'), JSON.stringify(manifest));
    writeFileSync(join(s1, 'trials.jsonl'), JSON.stringify({ trial_id: 'run-symlink-remap/c1/t1/r1', cell: 'c1', task: 't1', termination: 'completed', grade: 'pass' }) + '\n');
    writeFileSync(join(s1, 'proxy.log'), 'proxy-lines\n');
    writeFileSync(join(preflightDir, 'manifest.json'), '{"layout":1}\n');
    symlinkSync('proxy.log', join(s1, 'run.log'));
    symlinkSync('preflight-open/manifest.json', join(s1, 'ablation.ndjson'));

    const out = join(root, 'merged');
    mergeShards(out, [{ name: 'a', dir: s1 }]);
    rmSync(s1, { recursive: true, force: true });

    expect(lstatSync(join(out, 'a.run.log')).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(out, 'a.run.log'))).toBe('a.proxy.log');
    expect(readFileSync(join(out, 'a.run.log'), 'utf8')).toBe('proxy-lines\n');
    expect(lstatSync(join(out, 'a.ablation.ndjson')).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(out, 'a.ablation.ndjson'))).toBe('a.preflight-open/manifest.json');
    expect(readFileSync(join(out, 'a.ablation.ndjson'), 'utf8')).toBe('{"layout":1}\n');
  });
});
