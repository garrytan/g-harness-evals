// Value: protects=ubi-runner.sh programmatically enforces the 208-vCPU per-crew cap with a 32-vCPU carve-out reserved
// for the merge lane (176 vCPUs for normal crew callers, 208 with UBI_MERGE_LANE=1), ignores other crews' VMs, fails
// closed on unreadable usage, and caps fanout.sh batches by crew room too; fails_when=a crew caller launches past 176
// vCPUs without UBI_MERGE_LANE=1, a merge lane is blocked below 208 vCPUs or allowed past 208 vCPUs, another crew's VMs
// are counted against harn, or unreadable usage fails open for crew callers; why_new=Nov 30 224/208 crew vCPU breach;
// seam=fake Ubicloud API and fake ssh in tests/helpers/ubi-runner-fake-vm.ts; no_claim=live Ubicloud API.

import { describe, expect, test } from 'bun:test';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeVm, run, creates } from './helpers/ubi-runner-fake-vm';

const FANOUT = join(import.meta.dir, '..', 'scripts', 'ubicloud', 'fanout.sh');

const FUTURE_EPOCH = 4_102_444_800;

function vms(prefix: string, count: number): string {
  return Array.from({ length: count }, (_, i) => `eu-central-h1 ubirun-${prefix}${i}-${FUTURE_EPOCH}-${String(i).padStart(4, '0')}-t3\n`).join('');
}

describe('ubi-runner.sh 208-vCPU crew guard and 32-vCPU merge-lane reserve', () => {
  test('enforces 176 vCPUs for normal crew callers, reserves 32 vCPUs for UBI_MERGE_LANE=1 up to 208, and ignores other crews', () => {
    const f160 = fakeVm({ listed: vms('harn', 10) + vms('other', 10) });
    try {
      const roomNormal = run(f160, ['room'], { UBI_OWNER: 'harn218', UBI_REAP: '0' });
      expect(roomNormal.exitCode).toBe(0);
      expect(roomNormal.stdout.toString().trim()).toBe('UBICLOUD_ROOM: room=1 size=standard-16 used=320 booked=0 max=none crew_used=160 crew_booked=0 crew_max=176');

      const roomMerge = run(f160, ['room'], { UBI_OWNER: 'harn196', UBI_MERGE_LANE: '1', UBI_REAP: '0' });
      expect(roomMerge.exitCode).toBe(0);
      expect(roomMerge.stdout.toString().trim()).toBe('UBICLOUD_ROOM: room=3 size=standard-16 used=320 booked=0 max=none crew_used=160 crew_booked=0 crew_max=208');

      const ok = run(f160, ['up'], { UBI_OWNER: 'harn218', UBI_REAP: '0' });
      expect(ok.exitCode, ok.stderr.toString()).toBe(0);
      expect(creates(f160)).toBe(1);
    } finally { rmSync(f160.root, { recursive: true, force: true }); }

    const f176 = fakeVm({ listed: vms('harn', 11) });
    try {
      const refused = run(f176, ['up'], { UBI_OWNER: 'harn218', UBI_REAP: '0' });
      expect(refused.exitCode).toBe(1);
      expect(refused.stderr.toString()).toContain('crew harn already uses 176 of 176');
      expect(refused.stderr.toString()).toContain('merge-lane reserve 32 vCPUs');
      expect(creates(f176)).toBe(0);

      const mergeOk = run(f176, ['up'], { UBI_OWNER: 'harn196', UBI_MERGE_LANE: '1', UBI_REAP: '0' });
      expect(mergeOk.exitCode, mergeOk.stderr.toString()).toBe(0);
      expect(creates(f176)).toBe(1);

      const disabled = run(f176, ['up'], { UBI_OWNER: 'harn218', UBI_CREW_QUOTA_VCPUS: '0', UBI_REAP: '0' });
      expect(disabled.exitCode, disabled.stderr.toString()).toBe(0);
    } finally { rmSync(f176.root, { recursive: true, force: true }); }

    const f208 = fakeVm({ listed: vms('harn', 13) });
    try {
      const refusedMerge = run(f208, ['up'], { UBI_OWNER: 'harn196', UBI_MERGE_LANE: '1', UBI_REAP: '0' });
      expect(refusedMerge.exitCode).toBe(1);
      expect(refusedMerge.stderr.toString()).toContain('crew harn already uses 208 of 208');
      expect(creates(f208)).toBe(0);
    } finally { rmSync(f208.root, { recursive: true, force: true }); }
  }, 90_000);

  test('fails closed with UBI_QUOTA_UNREADABLE when usage cannot be read for a crew owner', () => {
    const f = fakeVm({ listed: vms('harn', 2) });
    try {
      writeFileSync(join(f.root, 'listed.list-fails'), '');
      const r = run(f, ['up'], { UBI_OWNER: 'harn218', UBI_REAP: '0' });
      expect(r.exitCode).toBe(1);
      expect(r.stderr.toString()).toContain('UBI_QUOTA_UNREADABLE');
      expect(r.stderr.toString()).toContain('crew harn ceiling 176');
      expect(r.stderr.toString()).not.toContain('UBI_QUOTA_VCPUS= ');
      expect(creates(f)).toBe(0);
    } finally { rmSync(f.root, { recursive: true, force: true }); }
  }, 60_000);

  test('fanout.sh batch_room enforces the 176-vCPU crew eval cap and allows merge lane up to 208', () => {
    const dir = mkdtempSync(join(tmpdir(), 'he-fanout-crew-'));
    try {
      const ubi = join(dir, 'scripts', 'ubicloud');
      mkdirSync(ubi, { recursive: true });
      copyFileSync(FANOUT, join(ubi, 'fanout.sh'));
      writeFileSync(join(ubi, 'run-shard.sh'), '#!/usr/bin/env bash\nexit 0\n');
      chmodSync(join(ubi, 'run-shard.sh'), 0o755);
      writeFileSync(join(dir, 'ubi-runner.sh'), '#!/usr/bin/env bash\nprintf "OWNER           VMS  VCPUS\nharn10           11    176\ntotal            11    176\n"\n');
      chmodSync(join(dir, 'ubi-runner.sh'), 0o755);
      const prereg = join(dir, 'scratch-prereg.json');
      writeFileSync(prereg, '{"run_id":"crew-test"}\n');
      const manifest = join(dir, 'fanout.json');
      writeFileSync(manifest, JSON.stringify({ commit: 'HEAD', prereg, dest: join(dir, 'dest'), size: 'standard-16', shards: [{ name: 's1', cells: 'c1', lease_usd: 1 }] }));

      const normal = spawnSync('bash', [join(ubi, 'fanout.sh'), '--manifest', manifest, '--dry-run'], {
        cwd: dir, encoding: 'utf8',
        env: { PATH: process.env.PATH ?? '', HOME: dir, UBI_OWNER: 'harn218', UBI_RUNNER: join(dir, 'ubi-runner.sh') },
      });
      expect(normal.status).toBe(3);
      expect(normal.stderr).toContain('crew harn uses 176 of 176 vCPUs');

      const merge = spawnSync('bash', [join(ubi, 'fanout.sh'), '--manifest', manifest, '--dry-run'], {
        cwd: dir, encoding: 'utf8',
        env: { PATH: process.env.PATH ?? '', HOME: dir, UBI_OWNER: 'harn196', UBI_MERGE_LANE: '1', UBI_RUNNER: join(dir, 'ubi-runner.sh') },
      });
      expect(merge.status, merge.stderr).toBe(0);
      expect(merge.stderr).toContain('crew harn uses 176 of 208 vCPUs');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
