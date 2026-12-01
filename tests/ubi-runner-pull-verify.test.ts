// ubi-runner.sh run --pull never destroys a VM before its results are copied off it. On 2026-11-29 a paid smoke's
// command wrote its results and metering ledger to <checkout>/rpb-results, but its --pull named the relative path
// rpb-results, which pull resolves against the VM's login directory /home/ubi. The pull matched nothing, cmd_pull
// logged "nothing matches" and returned 0, and run destroyed the VM with the only copy of the ledger.
//
// Value: protects=run refuses a relative --pull remote path before any create; a --pull that matches nothing, or whose
// copy holds no files, keeps the VM (left=1 kept=1, UBI_PULL_FAILED) and exits non-zero; a good pull still destroys the
// VM, and so does one whose VM side also holds a socket, which tar skips; fails_when=a relative --pull creates a VM, or a destroy follows an empty or missing copy; why_new=a pull that
// matched nothing counted as a success; seam=the fake Ubicloud API and fake ssh in tests/helpers/ubi-runner-fake-vm.ts;
// no_claim=a real VM, ssh or tar over a network.
import { describe, expect, test } from 'bun:test';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakeVm, type FakeVm } from './helpers/ubi-runner-fake-vm';

const ROWS = '{"trial":1,"usage":{"usd":0.5}}\n'.repeat(20);

function pull(remote: (f: FakeVm) => void) {
  const f = fakeVm();
  remote(f);
  const dest = join(f.root, 'local');
  const r = f.run(['run', '--src', f.src, '--pull', '/home/ubi/rpb-results:' + dest, '--', 'true'], { UBI_REAP: '0', UBI_PULL_PAUSE: '0' });
  return { f, dest, r, err: r.stderr.toString() };
}

function expectKept(f: FakeVm, exitCode: number | null, err: string) {
  expect(exitCode, err).toBe(1);
  expect(f.calls()).not.toContain('destroy');
  const vm = /UBICLOUD: left=1 owner=thrd1 vm=(\S+) kept=1/.exec(err)?.[1];
  expect(vm, err).toBeTruthy();
  expect(f.listed()).toContain(vm!);
  expect(err).toContain('UBI_PULL_FAILED: kept ' + vm + ' (it carries its TTL)');
}

describe('ubi-runner run --pull verifies the copy before teardown', () => {
  test('a relative --pull remote path is refused before any VM is created, naming the checkout path to use', () => {
    const f = fakeVm();
    try {
      const r = f.run(['run', '--src', f.src, '--pull', 'rpb-results:' + join(f.root, 'local'), '--', 'true'], { UBI_REAP: '0' });
      const err = r.stderr.toString();
      expect(r.exitCode, err).toBe(1);
      expect(err).toContain('run --pull rpb-results:');
      expect(err).toContain('must be absolute');
      expect(err).toContain('Write /home/ubi/work/src/rpb-results if the command writes it inside the checkout');
      expect(f.calls()).not.toContain('"create"');
      expect(f.listed()).toBe('');
    } finally { rmSync(f.root, { recursive: true, force: true }); }
  });

  test('a --pull that matches nothing keeps the VM and exits non-zero', () => {
    const { f, r, err } = pull(() => {});
    try {
      expectKept(f, r.exitCode, err);
      expect(err).toContain('pull failed: nothing on ');
      expect(err).not.toContain('try 1 of 3');
    } finally { rmSync(f.root, { recursive: true, force: true }); }
  });

  test('a pulled directory that holds no files keeps the VM and exits non-zero', () => {
    const { f, r, err } = pull((v) => mkdirSync(join(v.root, 'remote-fs/rpb-results/empty'), { recursive: true }));
    try {
      expectKept(f, r.exitCode, err);
      expect(err).toContain('/rpb-results holds no files after the pull');
      expect(err).toContain('pull failed: /home/ubi/rpb-results:');
    } finally { rmSync(f.root, { recursive: true, force: true }); }
  });

  test('a socket beside the results, which tar skips, does not keep the VM', () => {
    const { f, dest, r, err } = pull((v) => {
      mkdirSync(join(v.root, 'remote-fs/rpb-results'), { recursive: true });
      writeFileSync(join(v.root, 'remote-fs/rpb-results/trials.jsonl'), ROWS);
      const sock = Bun.spawnSync(['python3', '-c', 'import socket,sys; socket.socket(socket.AF_UNIX).bind(sys.argv[1])', join(v.root, 'remote-fs/rpb-results/proxy.sock')]);
      expect(sock.exitCode, sock.stderr.toString()).toBe(0);
    });
    try {
      expect(r.exitCode, err).toBe(0);
      expect(readFileSync(join(dest, 'rpb-results/trials.jsonl'), 'utf8')).toBe(ROWS);
      expect(f.calls()).toContain('destroy');
    } finally { rmSync(f.root, { recursive: true, force: true }); }
  });

  test('a good pull copies every file and still destroys the VM', () => {
    const { f, dest, r, err } = pull((v) => {
      mkdirSync(join(v.root, 'remote-fs/rpb-results/ledger'), { recursive: true });
      writeFileSync(join(v.root, 'remote-fs/rpb-results/trials.jsonl'), ROWS);
      writeFileSync(join(v.root, 'remote-fs/rpb-results/ledger/ledger.sqlite'), 'db');
    });
    try {
      expect(r.exitCode, err).toBe(0);
      expect(readFileSync(join(dest, 'rpb-results/trials.jsonl'), 'utf8')).toBe(ROWS);
      expect(readFileSync(join(dest, 'rpb-results/ledger/ledger.sqlite'), 'utf8')).toBe('db');
      expect(f.ssh()).toContain('find rpb-results -type f -print0 | LC_ALL=C sort -z | xargs -0 -r sha256sum');
      expect(err).not.toContain('pull verify:');
      expect(f.calls()).toContain('destroy');
      expect(f.listed()).toBe('');
      expect(err).toMatch(/UBICLOUD: left=0 owner=thrd1 /);
    } finally { rmSync(f.root, { recursive: true, force: true }); }
  });
});
