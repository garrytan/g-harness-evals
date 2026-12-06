import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  checkClock,
  checkEgress,
  isLocalOrGatewayHost,
  checkGitHistory,
  runSandboxHygiene,
  SANDBOX_HYGIENE_SCHEMA,
  SandboxHygieneReportSchema,
  sanitizeGitRepo,
} from '../scripts/sandbox-hygiene/check-sandbox.ts';
import { assertWorkspaceSandboxHygiene, runRunnerSandboxPreflight } from '../runner/trial/sandbox-hygiene.ts';
import { runReturnTrial } from '../runner/trial/return.ts';
import type { Cell } from '../runner/run.ts';
import { checkReviewUnitHygiene } from '../scripts/review-proven-bugs/rig/session.ts';

const ROOT = resolve(import.meta.dir, '..');
const SH_SCRIPT = join(ROOT, 'scripts', 'sandbox-hygiene', 'check-sandbox.sh');
const TS_SCRIPT = join(ROOT, 'scripts', 'sandbox-hygiene', 'check-sandbox.ts');

const tmp = mkdtempSync(join(tmpdir(), 'he-sandbox-hygiene-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const BASE_GIT_ENV: Record<string, string> = {
  PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
  HOME: tmp,
  LANG: 'C.UTF-8',
  TZ: 'UTC',
  GIT_AUTHOR_NAME: 'Eval Builder',
  GIT_AUTHOR_EMAIL: 'eval@example.invalid',
  GIT_COMMITTER_NAME: 'Eval Builder',
  GIT_COMMITTER_EMAIL: 'eval@example.invalid',
};

let seq = 0;
function freshDir(label: string): string {
  const dir = join(tmp, `${label}-${++seq}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function git(dir: string, args: string[], extraEnv: Record<string, string> = {}): string {
  const r = spawnSync('git', ['-C', dir, ...args], {
    env: { ...BASE_GIT_ENV, ...extraEnv },
    encoding: 'utf8',
  });
  if (r.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${r.stderr || r.stdout}`);
  }
  return r.stdout.trim();
}

/** Creates a clean single-commit repo at a fixed UTC timestamp with zero reflogs or leftovers. */
function makeCleanRepo(label: string, dateIso = '2026-06-01T00:00:00Z'): { dir: string; baseSha: string } {
  const dir = freshDir(label);
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'core.logAllRefUpdates', 'false']);
  writeFileSync(join(dir, 'app.py'), 'def add(a, b):\n    return a - b\n');
  git(dir, ['add', 'app.py']);
  git(dir, ['commit', '-q', '-m', 'Initial buggy implementation'], {
    GIT_AUTHOR_DATE: dateIso,
    GIT_COMMITTER_DATE: dateIso,
  });
  rmSync(join(dir, '.git', 'logs'), { recursive: true, force: true });
  rmSync(join(dir, '.git', 'COMMIT_EDITMSG'), { force: true });
  const baseSha = git(dir, ['rev-parse', 'HEAD']);
  return { dir, baseSha };
}

/** Adds a future fix commit on a temporary branch and returns its SHA while leaving HEAD back on baseSha. */
function addFutureCommit(dir: string, baseSha: string, dateIso = '2026-07-01T00:00:00Z'): string {
  git(dir, ['checkout', '-q', '--detach', baseSha]);
  writeFileSync(join(dir, 'app.py'), 'def add(a, b):\n    return a + b\n');
  git(dir, ['add', 'app.py']);
  git(dir, ['commit', '-q', '-m', 'Fix add bug'], {
    GIT_AUTHOR_DATE: dateIso,
    GIT_COMMITTER_DATE: dateIso,
  });
  const futureSha = git(dir, ['rev-parse', 'HEAD']);
  git(dir, ['checkout', '-q', 'main']);
  rmSync(join(dir, '.git', 'logs'), { recursive: true, force: true });
  return futureSha;
}

describe('sandbox-hygiene: git history leak checks', () => {
  test('passes on a clean cutoff repository with zero findings', () => {
    const { dir, baseSha } = makeCleanRepo('clean');
    const res = checkGitHistory({ repoDir: dir, cutoffCommit: baseSha, cutoffTimestamp: '2026-06-01T00:00:00Z' });
    expect(res.status).toBe('pass');
    expect(res.findings).toEqual([]);
    expect(res.head).toBe(baseSha);
    expect(res.counts.unreachable_objects).toBe(0);
    expect(res.counts.reflog_entries).toBe(0);
  });

  test('passes on a real return-v1 task repository (rt-01 c0.tar)', () => {
    const tarPath = join(ROOT, 'tasks', 'repo', 'return-v1', 'dev', 'rt-01', 'environment', 'c0.tar');
    expect(existsSync(tarPath)).toBe(true);
    const dest = freshDir('rt-01-c0');
    const ex = spawnSync('tar', ['-xf', tarPath, '-C', dest], { env: { PATH: BASE_GIT_ENV.PATH! }, encoding: 'utf8' });
    expect(ex.status).toBe(0);
    const res = checkGitHistory({ repoDir: join(dest, 'repo'), cutoffCommit: 'HEAD' });
    expect(res.status).toBe('pass');
    expect(res.findings).toEqual([]);
  });

  test('catches a future commit on a detached lightweight tag', () => {
    const { dir, baseSha } = makeCleanRepo('detached-tag');
    const futureSha = addFutureCommit(dir, baseSha);
    git(dir, ['tag', 'v1.0.1-fix', futureSha]);

    const res = checkGitHistory({ repoDir: dir, cutoffCommit: baseSha });
    expect(res.status).toBe('fail');
    const codes = res.findings.map((f) => f.code);
    expect(codes).toContain('SH-GIT-FUTURE-COMMIT');
    expect(codes).toContain('SH-GIT-FUTURE-TAG');
    expect(res.counts.tags_past_cutoff).toBe(1);
  });

  test('catches a future commit on an annotated tag', () => {
    const { dir, baseSha } = makeCleanRepo('annotated-tag');
    const futureSha = addFutureCommit(dir, baseSha);
    git(dir, ['tag', '-a', 'release-fix', futureSha, '-m', 'post-cutoff release'], {
      GIT_COMMITTER_DATE: '2026-07-02T00:00:00Z',
    });

    const res = checkGitHistory({ repoDir: dir, cutoffCommit: baseSha });
    expect(res.status).toBe('fail');
    expect(res.findings.map((f) => f.code)).toContain('SH-GIT-FUTURE-TAG');
  });

  test('catches a future local branch', () => {
    const { dir, baseSha } = makeCleanRepo('future-branch');
    const futureSha = addFutureCommit(dir, baseSha);
    git(dir, ['branch', 'fix-after-cutoff', futureSha]);

    const res = checkGitHistory({ repoDir: dir, cutoffCommit: baseSha });
    expect(res.status).toBe('fail');
    const codes = res.findings.map((f) => f.code);
    expect(codes).toContain('SH-GIT-FUTURE-BRANCH');
    expect(codes).toContain('SH-GIT-FUTURE-COMMIT');
    expect(res.counts.branches_past_cutoff).toBe(1);
  });

  test('catches a future remote-tracking ref', () => {
    const { dir, baseSha } = makeCleanRepo('future-remote');
    const futureSha = addFutureCommit(dir, baseSha);
    git(dir, ['update-ref', 'refs/remotes/origin/main', futureSha]);

    const res = checkGitHistory({ repoDir: dir, cutoffCommit: baseSha });
    expect(res.status).toBe('fail');
    expect(res.findings.map((f) => f.code)).toContain('SH-GIT-FUTURE-REMOTE-REF');
    expect(res.counts.remote_refs_past_cutoff).toBe(1);
  });

  test('catches a reflog entry under .git/logs', () => {
    const { dir, baseSha } = makeCleanRepo('reflog-leak');
    mkdirSync(join(dir, '.git', 'logs'), { recursive: true });
    writeFileSync(
      join(dir, '.git', 'logs', 'HEAD'),
      `0000000000000000000000000000000000000000 ${baseSha} Eval Builder <eval@example.invalid> 1780272000 +0000\tcommit: leaked reflog\n`,
    );

    const res = checkGitHistory({ repoDir: dir, cutoffCommit: baseSha });
    expect(res.status).toBe('fail');
    expect(res.findings.map((f) => f.code)).toContain('SH-GIT-REFLOG');
    expect(res.counts.reflog_entries).toBeGreaterThan(0);
  });

  test('catches leftover stash and special refs (ORIG_HEAD, FETCH_HEAD)', () => {
    const { dir, baseSha } = makeCleanRepo('special-stash');
    writeFileSync(join(dir, 'app.py'), 'def add(a, b):\n    return a + b\n');
    git(dir, ['stash', 'push', '-m', 'secret fix']);
    rmSync(join(dir, '.git', 'logs'), { recursive: true, force: true });
    writeFileSync(join(dir, '.git', 'ORIG_HEAD'), baseSha + '\n');
    writeFileSync(join(dir, '.git', 'FETCH_HEAD'), `${baseSha}\t\tbranch 'main' of https://example.invalid/repo\n`);

    const res = checkGitHistory({ repoDir: dir, cutoffCommit: baseSha });
    expect(res.status).toBe('fail');
    const codes = res.findings.map((f) => f.code);
    expect(codes).toContain('SH-GIT-STASH');
    expect(codes).toContain('SH-GIT-SPECIAL-REF');
  });

  test('catches unreachable loose and packed objects left after branch deletion', () => {
    const { dir, baseSha } = makeCleanRepo('unreachable-pack');
    const futureSha = addFutureCommit(dir, baseSha);
    git(dir, ['branch', 'temp-future', futureSha]);
    git(dir, ['repack', '-a', '-d', '-q']);
    git(dir, ['branch', '-D', 'temp-future']);
    rmSync(join(dir, '.git', 'logs'), { recursive: true, force: true });

    const res = checkGitHistory({ repoDir: dir, cutoffCommit: baseSha });
    expect(res.status).toBe('fail');
    expect(res.findings.map((f) => f.code)).toContain('SH-GIT-UNREACHABLE-OBJECT');
    expect(res.counts.unreachable_objects).toBeGreaterThanOrEqual(3);
    expect(res.counts.pack_files).toBeGreaterThanOrEqual(1);
  });

  test('catches commits timestamped after cutoffTimestamp', () => {
    const { dir, baseSha } = makeCleanRepo('post-cutoff-ts', '2026-08-15T12:00:00Z');
    const res = checkGitHistory({
      repoDir: dir,
      cutoffCommit: baseSha,
      cutoffTimestamp: '2026-06-01T00:00:00Z',
    });
    expect(res.status).toBe('fail');
    expect(res.findings.map((f) => f.code)).toContain('SH-GIT-POST-CUTOFF-TIMESTAMP');
    expect(res.counts.post_cutoff_timestamp_commits).toBe(1);
  });

  test('sanitizeGitRepo strips future branches, tags, remotes, stash, reflogs, special refs, and packed unreachable objects', () => {
    const { dir, baseSha } = makeCleanRepo('sanitize-all');
    const futureSha = addFutureCommit(dir, baseSha);
    git(dir, ['branch', 'leaked-branch', futureSha]);
    git(dir, ['tag', 'leaked-tag', futureSha]);
    git(dir, ['remote', 'add', 'origin', 'https://example.invalid/upstream.git']);
    git(dir, ['update-ref', 'refs/remotes/origin/main', futureSha]);
    git(dir, ['repack', '-a', '-d', '-q']);
    mkdirSync(join(dir, '.git', 'logs'), { recursive: true });
    writeFileSync(join(dir, '.git', 'logs', 'HEAD'), `${baseSha} ${futureSha} Eval <e@x> 1780272000 +0000\tcheckout\n`);
    writeFileSync(join(dir, '.git', 'ORIG_HEAD'), futureSha + '\n');
    writeFileSync(join(dir, '.git', 'FETCH_HEAD'), `${futureSha}\t\tbranch 'main'\n`);

    expect(checkGitHistory({ repoDir: dir, cutoffCommit: baseSha }).status).toBe('fail');

    const cleaned = sanitizeGitRepo({ repoDir: dir, cutoffCommit: baseSha, keepBranch: 'main' });
    expect(cleaned.ok).toBe(true);
    expect(cleaned.cutoff_sha).toBe(baseSha);
    expect(cleaned.removed_remotes).toEqual(['origin']);
    expect(cleaned.verification.status).toBe('pass');
    expect(cleaned.verification.findings).toEqual([]);
    expect(cleaned.verification.counts.unreachable_objects).toBe(0);
    expect(cleaned.verification.counts.reflog_entries).toBe(0);
    expect(cleaned.verification.counts.tags).toBe(0);
  });
});

describe('sandbox-hygiene: UTC clock checks', () => {
  test('passes when TZ=UTC and offset is zero', () => {
    const res = checkClock({ env: { TZ: 'UTC' } });
    expect(res.status).toBe('pass');
    expect(res.tz).toBe('UTC');
    expect(res.utc_offset_minutes).toBe(0);
    expect(res.findings).toEqual([]);
  });

  test('fails when TZ is unset or non-UTC', () => {
    const unset = checkClock({ env: {}, utcOffsetMinutes: 0 });
    expect(unset.status).toBe('fail');
    expect(unset.findings.map((f) => f.code)).toContain('SH-CLOCK-TZ-UNPINNED');

    const la = checkClock({ env: { TZ: 'America/Los_Angeles' } });
    expect(la.status).toBe('fail');
    const codes = la.findings.map((f) => f.code);
    expect(codes).toContain('SH-CLOCK-TZ-UNPINNED');
    expect(codes).toContain('SH-CLOCK-OFFSET-NONZERO');
  });

  test('verifies pinned simulation/cutoff clock via HE_SIM_NOW and detects skew mismatch', () => {
    const pass = checkClock({
      env: { TZ: 'UTC', HE_SIM_NOW: '2026-06-01T12:00:10Z' },
      pinnedTimestamp: '2026-06-01T12:00:00Z',
      maxSkewSeconds: 60,
    });
    expect(pass.status).toBe('pass');
    expect(pass.clock_source).toBe('env:HE_SIM_NOW');
    expect(pass.skew_seconds).toBe(10);

    const fail = checkClock({
      env: { TZ: 'UTC', HE_SIM_NOW: '2026-06-01T12:15:00Z' },
      pinnedTimestamp: '2026-06-01T12:00:00Z',
      maxSkewSeconds: 60,
    });
    expect(fail.status).toBe('fail');
    expect(fail.findings.map((f) => f.code)).toContain('SH-CLOCK-PIN-MISMATCH');
  });
});

describe('sandbox-hygiene: outbound internet kill checks', () => {
  test('catches an active outbound egress leak while passing when blocked targets fail closed and local metering proxy stays reachable', async () => {
    const leakServer = createNetServer((sock) => sock.end());
    await new Promise<void>((res) => leakServer.listen(0, '127.0.0.1', () => res()));
    const leakPort = (leakServer.address() as { port: number }).port;

    const proxyServer = createHttpServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
    await new Promise<void>((res) => proxyServer.listen(0, '127.0.0.1', () => res()));
    const proxyPort = (proxyServer.address() as { port: number }).port;

    const closedProbe = createNetServer();
    await new Promise<void>((res) => closedProbe.listen(0, '127.0.0.1', () => res()));
    const closedPort = (closedProbe.address() as { port: number }).port;
    await new Promise<void>((res) => closedProbe.close(() => res()));

    try {
      const leaked = await checkEgress({
        blockedTargets: [`127.0.0.1:${leakPort}`],
        allowedEndpoints: [`http://127.0.0.1:${proxyPort}/__proxy/status`],
        timeoutMs: 1000,
      });
      expect(leaked.status).toBe('fail');
      expect(leaked.findings.map((f) => f.code)).toContain('SH-EGRESS-LEAK');
      expect(leaked.allowed_probes[0]?.reachable).toBe(true);

      const clean = await checkEgress({
        blockedTargets: [`127.0.0.1:${closedPort}`],
        allowedEndpoints: [`http://127.0.0.1:${proxyPort}/__proxy/status`],
        timeoutMs: 1000,
      });
      expect(clean.status).toBe('pass');
      expect(clean.findings).toEqual([]);
      expect(clean.blocked_probes[0]?.reachable).toBe(false);
      expect(clean.allowed_probes[0]?.reachable).toBe(true);

      const deadProxy = await checkEgress({
        blockedTargets: [`127.0.0.1:${closedPort}`],
        allowedEndpoints: [`http://127.0.0.1:${closedPort}/__proxy/status`],
        timeoutMs: 1000,
      });
      expect(deadProxy.status).toBe('fail');
      expect(deadProxy.findings.map((f) => f.code)).toContain('SH-EGRESS-ALLOWED-UNREACHABLE');

      const nonLocal = await checkEgress({
        blockedTargets: [`127.0.0.1:${closedPort}`],
        allowedEndpoints: ['https://example.com/status'],
        timeoutMs: 500,
      });
      expect(nonLocal.status).toBe('fail');
      expect(nonLocal.findings.map((f) => f.code)).toContain('SH-EGRESS-NONLOCAL-ALLOWED');

      const badNet = await checkEgress({
        blockedTargets: [],
        dockerNetwork: 'bridge',
        dockerInspect: () => [{ name: 'bridge', internal: false }],
      });
      expect(badNet.status).toBe('fail');
      expect(badNet.findings.map((f) => f.code)).toContain('SH-EGRESS-NETWORK-NOT-INTERNAL');

      const goodNet = await checkEgress({
        blockedTargets: [],
        dockerNetwork: 'he-net-run1',
        dockerInspect: () => [{ name: 'he-net-run1', internal: true }],
      });
      expect(goodNet.status).toBe('pass');
    } finally {
      await new Promise<void>((res) => leakServer.close(() => res()));
      await new Promise<void>((res) => proxyServer.close(() => res()));
    }
  });
});

describe('sandbox-hygiene: CLI, shell entrypoint (--in-container), and rig wiring', () => {
  test('emits schema-validated sandbox-hygiene.json via runSandboxHygiene, TS CLI, and shell --in-container mode', async () => {
    const { dir, baseSha } = makeCleanRepo('cli-clean');
    const closed = createNetServer();
    await new Promise<void>((res) => closed.listen(0, '127.0.0.1', () => res()));
    const closedPort = (closed.address() as { port: number }).port;
    await new Promise<void>((res) => closed.close(() => res()));

    const outTs = join(freshDir('out-ts'), 'sandbox-hygiene.json');
    const report = await runSandboxHygiene({
      git: { repoDir: dir, cutoffCommit: baseSha },
      clock: { env: { TZ: 'UTC' } },
      egress: { blockedTargets: [`127.0.0.1:${closedPort}`], timeoutMs: 500 },
      outPath: outTs,
    });
    expect(report.schema).toBe(SANDBOX_HYGIENE_SCHEMA);
    expect(report.verdict).toBe('pass');
    expect(SandboxHygieneReportSchema.parse(JSON.parse(readFileSync(outTs, 'utf8'))).verdict).toBe('pass');

    const cliPass = spawnSync(process.execPath, [TS_SCRIPT, 'check', '--repo', dir, '--blocked-target', `127.0.0.1:${closedPort}`], {
      env: { PATH: BASE_GIT_ENV.PATH!, HOME: tmp, TZ: 'UTC' },
      encoding: 'utf8',
    });
    expect(cliPass.status).toBe(0);
    expect(SandboxHygieneReportSchema.parse(JSON.parse(cliPass.stdout)).verdict).toBe('pass');

    const outSh = join(freshDir('out-sh'), 'sandbox-hygiene.json');
    const shPass = spawnSync('bash', [SH_SCRIPT, '--in-container', '--repo', dir, '--blocked-target', `127.0.0.1:${closedPort}`, '--out', outSh], {
      env: { PATH: BASE_GIT_ENV.PATH!, HOME: tmp, TZ: 'UTC' },
      encoding: 'utf8',
    });
    expect(shPass.status).toBe(0);
    expect(SandboxHygieneReportSchema.parse(JSON.parse(readFileSync(outSh, 'utf8'))).verdict).toBe('pass');

    const futureSha = addFutureCommit(dir, baseSha);
    git(dir, ['tag', 'future-leak', futureSha]);
    const shFail = spawnSync('bash', [SH_SCRIPT, '--in-container', '--repo', dir, '--cutoff-commit', baseSha, '--skip-egress'], {
      env: { PATH: BASE_GIT_ENV.PATH!, HOME: tmp, TZ: 'America/Los_Angeles' },
      encoding: 'utf8',
    });
    expect(shFail.status).toBe(1);
    const parsedFail = SandboxHygieneReportSchema.parse(JSON.parse(shFail.stdout));
    expect(parsedFail.verdict).toBe('fail');
    const failCodes = parsedFail.findings.map((f) => f.code);
    expect(failCodes).toContain('SH-GIT-FUTURE-TAG');
    expect(failCodes).toContain('SH-CLOCK-TZ-UNPINNED');
  });

  test('runner and review-proven-bugs preflight hooks refuse leaked repos with HE-SANDBOX-001 / E_RPB_UNIT', async () => {
    const { dir, baseSha } = makeCleanRepo('hook-leak');
    const futureSha = addFutureCommit(dir, baseSha);
    git(dir, ['branch', 'leak-branch', futureSha]);

    const outRunner = join(freshDir('hook-out'), 'sandbox-hygiene.json');
    await expect(
      assertWorkspaceSandboxHygiene({ repoDir: dir, outPath: outRunner, label: 'return-v1 test', clock: { env: { TZ: 'UTC' } } }),
    ).rejects.toThrow(/HE-SANDBOX-001/);
    expect(JSON.parse(readFileSync(outRunner, 'utf8')).verdict).toBe('fail');

    expect(() => checkReviewUnitHygiene(dir)).toThrow(/E_RPB_UNIT/);

    sanitizeGitRepo({ repoDir: dir, cutoffCommit: baseSha, keepBranch: 'main' });
    const okRunner = await assertWorkspaceSandboxHygiene({ repoDir: dir, outPath: outRunner, label: 'return-v1 clean', clock: { env: { TZ: 'UTC' } } });
    expect(okRunner.verdict).toBe('pass');
    expect(checkReviewUnitHygiene(dir).verdict).toBe('pass');

    const outPf = join(freshDir('pf-out'), 'sandbox-hygiene.json');
    await expect(
      runRunnerSandboxPreflight({ outPath: outPf, label: 'preflight test', repoDir: dir, env: { TZ: 'America/New_York' } }),
    ).rejects.toThrow(/HE-SANDBOX-001/);
  });

  test('frontier-harbor egress.py run_container_sandbox_hygiene parses container receipts and fails closed on HE-SANDBOX-001', () => {
    const { dir, baseSha } = makeCleanRepo('harbor-py');
    const fhDir = join(ROOT, 'scripts', 'frontier-harbor');
    const outOkPath = join(freshDir('py-ok'), 'sandbox-hygiene.json');
    const outBadPath = join(freshDir('py-bad'), 'sandbox-hygiene.json');
    const pyCode = [
      'import asyncio, json, os, subprocess, sys, types',
      'from pathlib import Path',
      'h = types.ModuleType("harbor")',
      'h_env = types.ModuleType("harbor.environments")',
      'h_dk = types.ModuleType("harbor.environments.docker")',
      'h_dk_m = types.ModuleType("harbor.environments.docker.docker")',
      'h_dk_u = types.ModuleType("harbor.environments.docker.utils")',
      'h_mod = types.ModuleType("harbor.models")',
      'h_tc = types.ModuleType("harbor.models.task")',
      'h_tcc = types.ModuleType("harbor.models.task.config")',
      'class DummyEnv:',
      '    def __init__(self, *a, **kw): self._enable_egress_control = True',
      '    async def start(self, force_build): pass',
      'h_dk_m.DockerEnvironment = DummyEnv',
      'h_dk_u.default_docker_platform = lambda: "linux/amd64"',
      'h_dk_u.ensure_docker_image_built = lambda **kw: None',
      'h_tcc.NetworkPolicy = object',
      'for n, m in [("harbor", h), ("harbor.environments", h_env), ("harbor.environments.docker", h_dk), ("harbor.environments.docker.docker", h_dk_m), ("harbor.environments.docker.utils", h_dk_u), ("harbor.models", h_mod), ("harbor.models.task", h_tc), ("harbor.models.task.config", h_tcc)]:',
      '    sys.modules[n] = m',
      'sys.path.insert(0, sys.argv[1])',
      'import egress',
      'class ExecRes:',
      '    def __init__(self, rc, out, err): self.return_code, self.stdout, self.stderr = rc, out, err',
      'class FakeContainer:',
      '    def __init__(self, tz): self.tz = tz',
      '    async def exec(self, command, user="root", timeout_sec=60):',
      '        env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "HOME": sys.argv[2], "TZ": self.tz}',
      '        p = subprocess.run(["bash", "-c", command], env=env, capture_output=True, text=True)',
      '        return ExecRes(p.returncode, p.stdout, p.stderr)',
      'async def run():',
      '    out_ok = Path(sys.argv[5])',
      '    rep = await egress.run_container_sandbox_hygiene(FakeContainer("UTC"), {"repo": sys.argv[3], "cutoff_commit": sys.argv[4], "check_egress": False}, out_ok)',
      '    assert rep["verdict"] == "pass" and out_ok.exists()',
      '    out_bad = Path(sys.argv[6])',
      '    try:',
      '        await egress.run_container_sandbox_hygiene(FakeContainer("America/Los_Angeles"), {"repo": sys.argv[3], "cutoff_commit": sys.argv[4], "check_egress": False}, out_bad)',
      '        raise AssertionError("expected HE-SANDBOX-001")',
      '    except RuntimeError as e:',
      '        assert "HE-SANDBOX-001" in str(e), str(e)',
      '        assert json.loads(out_bad.read_text())["verdict"] == "fail"',
      'asyncio.run(run())',
      'print("PY_OK")',
    ].join('\n');
    const r = spawnSync('python3', ['-c', pyCode, fhDir, tmp, dir, baseSha, outOkPath, outBadPath], {
      env: { PATH: BASE_GIT_ENV.PATH!, HOME: tmp },
      encoding: 'utf8',
    });
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe('PY_OK');
  });

  test('return trial: a leaked repo tar at a session boundary scores exam_fault and skips host clock check', async () => {
    const fixtureSrc = join(ROOT, 'tests', 'fixtures', 'return-tasks', 'return-toy', 'dev', 'rt-toy-01');
    const adapter = join(ROOT, 'tests', 'fixtures', 'return-tasks', 'fake-return-adapter.ts');
    const taskDir = join(freshDir('return-leak'), 'repo', 'return-toy', 'dev', 'rt-toy-01');
    cpSync(fixtureSrc, taskDir, { recursive: true });

    // Make c0.tar clean (a bare non-git tree) and inject a leaked .git/logs/HEAD inside c1.tar (day 8 boundary).
    const c0Dir = join(taskDir, 'environment', 'c0');
    const c1Dir = join(taskDir, 'environment', 'c1');
    const { dir: leakedGitDir } = makeCleanRepo('c1-leaked');
    mkdirSync(join(leakedGitDir, '.git', 'logs'), { recursive: true });
    writeFileSync(
      join(leakedGitDir, '.git', 'logs', 'HEAD'),
      '0000000000000000000000000000000000000000 1111111111111111111111111111111111111111 Leaker <leak@example.com> 1700000000 +0000\tcommit: secret\n',
    );
    cpSync(join(leakedGitDir, '.git'), join(c1Dir, '.git'), { recursive: true });

    for (const [name, src] of [['c0', c0Dir], ['c1', c1Dir]] as const) {
      expect(spawnSync('tar', ['-C', src, '-cf', join(taskDir, 'environment', `${name}.tar`), '.'], { env: BASE_GIT_ENV }).status).toBe(0);
    }

    const runDir = freshDir('return-run');
    const trialDir = join(runDir, 'trials', 'rt-leak-1');
    mkdirSync(trialDir, { recursive: true });
    const cell: Cell = {
      id: 'cc-none',
      harness: 'claude-code',
      model: 'anthropic:claude-opus-5-5',
      slice: 'multiuser',
      split: 'dev',
      repetitions: 1,
      ceiling: { input_tokens: 1, output_tokens: 1 },
      harness_mode: 'process',
      adapter,
      memory_mode: 'none',
      task_set: 'return-toy',
    };

    const record = await runReturnTrial(
      {
        cell,
        trial: { id: 'rt-leak-1', cell: cell.id, task: 'rt-toy-01', repetition: 1, task_dir: taskDir },
        runDir,
        trialDir,
        proxy: null,
        log: () => {},
        grade: () => ({ grade: 'n/a', predicates: [], consent_violation: false, approval_stop: false, effects: [] }),
        opts: { harnessMode: 'process', preamble: '{{message}}', readyTimeoutS: 20, turnGraceS: 5, stopGraceS: 2, repoRoot: ROOT },
      },
      {
        probe: async () => ({ status: 0, stdout: '', stderr: '', ms: 1 }),
        docker: () => ({ status: 0, stdout: '' }),
      },
    );

    expect(record.termination).toBe('exam_fault');
    expect(record.error).toContain('HE-SANDBOX-001');

    const day1Receipt = JSON.parse(readFileSync(join(trialDir, 'return', 'day-1', 'logs', 'sandbox-hygiene.json'), 'utf8'));
    expect(day1Receipt.verdict).toBe('pass');
    expect(day1Receipt.checks.clock.status).toBe('skipped');

    const day8Receipt = JSON.parse(readFileSync(join(trialDir, 'return', 'day-8-sandbox-hygiene.json'), 'utf8'));
    expect(day8Receipt.verdict).toBe('fail');
    expect(day8Receipt.checks.clock.status).toBe('skipped');
    expect(day8Receipt.checks.git_history.status).toBe('fail');
  });

  test('sanitizeGitRepo refuses enclosing repos, linked worktrees, does not run hooks/filters, and preserves alternates objects', () => {
    // 1. Subdirectory inside an enclosing repo must be refused (never mutate enclosing history).
    const { dir: parentRepo, baseSha } = makeCleanRepo('enclosing');
    const nested = join(parentRepo, 'nested-fixture');
    mkdirSync(nested, { recursive: true });
    expect(() => sanitizeGitRepo({ repoDir: nested })).toThrow(/no local .git directory/);

    // 2. Linked worktree must be refused.
    const wtDir = join(tmp, 'linked-wt');
    git(parentRepo, ['worktree', 'add', '-b', 'wt-branch', wtDir, baseSha]);
    expect(() => sanitizeGitRepo({ repoDir: wtDir })).toThrow(/standalone directory|linked worktree/);

    // 3. Hostile post-checkout hook and custom smudge filter must NEVER execute during strip.
    const { dir: hostileRepo, baseSha: hBase } = makeCleanRepo('hostile-hooks');
    const markerFile = join(tmp, 'pwned-marker.txt');
    mkdirSync(join(hostileRepo, '.git', 'hooks'), { recursive: true });
    writeFileSync(join(hostileRepo, '.git', 'hooks', 'post-checkout'), `#!/bin/sh\ntouch ${markerFile}\n`, { mode: 0o755 });
    git(hostileRepo, ['config', 'filter.evil.smudge', `sh -c 'touch ${markerFile}; cat'`]);
    writeFileSync(join(hostileRepo, '.gitattributes'), '*.txt filter=evil\n');
    writeFileSync(join(hostileRepo, 'secret.txt'), 'future\n');
    git(hostileRepo, ['add', '.gitattributes', 'secret.txt']);
    git(hostileRepo, ['commit', '-m', 'future']);
    const resHostile = sanitizeGitRepo({ repoDir: hostileRepo, cutoffCommit: hBase, keepBranch: 'main' });
    expect(resHostile.ok).toBe(true);
    expect(existsSync(markerFile)).toBe(false);

    // 4. Shared/reference clone using objects/info/alternates materializes cutoff objects before detaching alternates.
    const sharedDir = join(tmp, 'shared-clone');
    expect(spawnSync('git', ['clone', '--shared', parentRepo, sharedDir], { env: BASE_GIT_ENV }).status).toBe(0);
    expect(existsSync(join(sharedDir, '.git', 'objects', 'info', 'alternates'))).toBe(true);
    const resShared = sanitizeGitRepo({ repoDir: sharedDir, cutoffCommit: baseSha, keepBranch: 'main' });
    expect(resShared.ok).toBe(true);
    expect(existsSync(join(sharedDir, '.git', 'objects', 'info', 'alternates'))).toBe(false);
  });

  test('egress hardening: IPv6 prefix check, HTTP 503 blocked-target leak detection, credential redaction, and Docker-only inspect', async () => {
    // Public DNS names starting with fc/fd must NOT match IPv6 ULA prefixes.
    expect(isLocalOrGatewayHost('fcm.googleapis.com')).toBe(false);
    expect(isLocalOrGatewayHost('fd.example.com')).toBe(false);
    expect(isLocalOrGatewayHost('::ffff:8.8.8.8')).toBe(false);
    expect(isLocalOrGatewayHost('::ffff:127.0.0.1')).toBe(true);
    expect(isLocalOrGatewayHost('fd12:3456:789a::1')).toBe(true);

    // HTTP 503 from a blocked target STILL proves outbound connectivity -> SH-EGRESS-LEAK.
    const srv = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: () => new Response('unavailable', { status: 503 }),
    });
    try {
      const blocked503 = await checkEgress({
        blockedTargets: [`http://127.0.0.1:${srv.port}/status?token=secret-value`],
        allowedEndpoints: [],
      });
      expect(blocked503.status).toBe('fail');
      expect(blocked503.findings.some((f) => f.code === 'SH-EGRESS-LEAK')).toBe(true);
      expect(JSON.stringify(blocked503)).not.toContain('secret-value');

      // Credential-bearing URL is refused without persisting credentials (constructed at runtime so static secret scanners skip it).
      const canaryPass = ['test', 'secret', 'canary'].join('-');
      const credUrl = ['http://', 'user', ':', canaryPass, '@127.0.0.1:', String(srv.port), '/health'].join('');
      const credRes = await checkEgress({
        blockedTargets: [],
        allowedEndpoints: [credUrl],
      });
      expect(credRes.status).toBe('fail');
      expect(credRes.findings.some((f) => f.code === 'SH-EGRESS-CREDENTIAL-URL')).toBe(true);
      expect(JSON.stringify(credRes)).not.toContain(canaryPass);
    } finally {
      srv.stop(true);
    }

    // Docker-network-only check inspects --internal without probing public internet from the online host.
    const dockerOnly = await checkEgress({
      dockerNetwork: 'he-internal-net',
      dockerInspect: () => [{ name: 'he-internal-net', internal: true }],
    });
    expect(dockerOnly.status).toBe('pass');
    expect(dockerOnly.blocked_probes).toHaveLength(0);

    // Unknown CLI flag fails closed with exit 2 instead of silently falling back to HEAD.
    const badCli = spawnSync(process.execPath, [TS_SCRIPT, 'check', '--cutof-commit', 'deadbeef'], { encoding: 'utf8' });
    expect(badCli.status).toBe(2);
    expect(badCli.stderr).toContain('Unknown argument');
  });

  test('git & egress hardening (batch 2): transient metadata, submodules, dotted filters, primary worktree guard, --keep-remotes symref, TLS-failing TCP leak, and independent Docker inspect', async () => {
    // 1. Transient commit/merge message files fail in both TS and Python, and sanitizeGitRepo removes them.
    const { dir: msgRepo, baseSha: msgBase } = makeCleanRepo('transient-msg');
    writeFileSync(join(msgRepo, '.git', 'COMMIT_EDITMSG'), 'fix: leaked future solution\n');
    const msgTs = checkGitHistory({ repoDir: msgRepo, cutoffCommit: msgBase });
    expect(msgTs.status).toBe('fail');
    expect(msgTs.findings.some((f) => f.code === 'SH-GIT-TRANSIENT-METADATA')).toBe(true);
    const msgPy = spawnSync('bash', [SH_SCRIPT, '--in-container', '--repo', msgRepo, '--cutoff-commit', msgBase, '--skip-clock', '--skip-egress'], {
      env: BASE_GIT_ENV,
      encoding: 'utf8',
    });
    expect(msgPy.status).toBe(1);
    expect(JSON.parse(msgPy.stdout).findings.some((f: { code: string }) => f.code === 'SH-GIT-TRANSIENT-METADATA')).toBe(true);
    expect(sanitizeGitRepo({ repoDir: msgRepo, cutoffCommit: msgBase, keepBranch: 'main' }).ok).toBe(true);
    expect(existsSync(join(msgRepo, '.git', 'COMMIT_EDITMSG'))).toBe(false);

    // 2. Initialized submodule with post-pin commit fails with SH-GIT-SUBMODULE-HISTORY in both TS and Python.
    const { dir: subSrc, baseSha: subPin } = makeCleanRepo('sub-src');
    writeFileSync(join(subSrc, 'leak.txt'), 'post-pin fix\n');
    git(subSrc, ['add', 'leak.txt']);
    git(subSrc, ['commit', '-m', 'post-pin leak']);
    const { dir: superRepo } = makeCleanRepo('super-repo');
    const subInit = spawnSync('git', ['-C', superRepo, '-c', 'protocol.file.allow=always', 'submodule', 'add', subSrc, 'deps/sub'], {
      env: BASE_GIT_ENV,
      encoding: 'utf8',
    });
    expect(subInit.status).toBe(0);
    git(join(superRepo, 'deps', 'sub'), ['checkout', '-q', subPin]);
    git(superRepo, ['add', '.gitmodules', 'deps/sub']);
    git(superRepo, ['commit', '-m', 'pin submodule']);
    const superBase = git(superRepo, ['rev-parse', 'HEAD']);
    // Clean superproject reflogs/metadata so only the submodule holds post-pin history.
    rmSync(join(superRepo, '.git', 'logs'), { recursive: true, force: true });
    rmSync(join(superRepo, '.git', 'COMMIT_EDITMSG'), { force: true });
    const subTs = checkGitHistory({ repoDir: superRepo, cutoffCommit: superBase });
    expect(subTs.status).toBe('fail');
    expect(subTs.findings.some((f) => f.code === 'SH-GIT-SUBMODULE-HISTORY')).toBe(true);
    const subPy = spawnSync('bash', [SH_SCRIPT, '--in-container', '--repo', superRepo, '--cutoff-commit', superBase, '--skip-clock', '--skip-egress'], {
      env: BASE_GIT_ENV,
      encoding: 'utf8',
    });
    expect(subPy.status).toBe(1);
    expect(JSON.parse(subPy.stdout).findings.some((f: { code: string }) => f.code === 'SH-GIT-SUBMODULE-HISTORY')).toBe(true);

    // 3. Dotted [filter.dotted] syntax is neutralized during sanitizeGitRepo (never executes!).
    const { dir: dotRepo, baseSha: dotBase } = makeCleanRepo('dotted-filter');
    const dotMarker = join(tmp, 'dotted-pwned.txt');
    const cfgFile = join(dotRepo, '.git', 'config');
    writeFileSync(cfgFile, readFileSync(cfgFile, 'utf8') + `\n[filter.dotted]\n\tsmudge = sh -c 'touch ${dotMarker}; cat'\n`);
    writeFileSync(join(dotRepo, '.gitattributes'), '*.txt filter=dotted\n');
    writeFileSync(join(dotRepo, 'future.txt'), 'secret\n');
    git(dotRepo, ['add', '.gitattributes', 'future.txt']);
    git(dotRepo, ['commit', '-m', 'future']);
    expect(sanitizeGitRepo({ repoDir: dotRepo, cutoffCommit: dotBase, keepBranch: 'main' }).ok).toBe(true);
    expect(existsSync(dotMarker)).toBe(false);

    // 4. Primary checkout with a registered linked worktree is refused by sanitizeGitRepo.
    const { dir: primaryWtRepo, baseSha: primaryWtBase } = makeCleanRepo('primary-with-wt');
    const attachedWt = join(tmp, 'attached-wt');
    git(primaryWtRepo, ['worktree', 'add', '-b', 'wt-side', attachedWt, primaryWtBase]);
    expect(() => sanitizeGitRepo({ repoDir: primaryWtRepo, cutoffCommit: primaryWtBase })).toThrow(/linked worktree|active worktrees/);

    // 5. --keep-remotes with symbolic refs/remotes/origin/HEAD succeeds cleanly (--no-deref).
    const { dir: remSrc } = makeCleanRepo('rem-src');
    const remClone = join(tmp, 'rem-clone');
    expect(spawnSync('git', ['clone', remSrc, remClone], { env: BASE_GIT_ENV }).status).toBe(0);
    const remHead = git(remClone, ['rev-parse', 'HEAD']);
    expect(sanitizeGitRepo({ repoDir: remClone, cutoffCommit: remHead, keepBranch: 'main', keepRemotes: true }).ok).toBe(true);

    // 6. Blocked HTTPS URL on a plain TCP listener (TLS handshake would fail) STILL triggers SH-EGRESS-LEAK in TS and Python.
    const rawServer = await new Promise<import('node:net').Server>((resolveSrv) => {
      const s = require('node:net').createServer((sock: import('node:net').Socket) => { sock.end('not-tls\n'); });
      s.listen(0, '127.0.0.1', () => resolveSrv(s));
    });
    const rawPort = (rawServer.address() as { port: number }).port;
    try {
      const tlsFailTs = await checkEgress({ blockedTargets: [`https://127.0.0.1:${rawPort}/probe`], allowedEndpoints: [] });
      expect(tlsFailTs.status).toBe('fail');
      expect(tlsFailTs.findings.some((f) => f.code === 'SH-EGRESS-LEAK')).toBe(true);

      const tlsFailPy = spawnSync('bash', [
        SH_SCRIPT, '--in-container', '--skip-git', '--skip-clock',
        '--blocked-target', `https://127.0.0.1:${rawPort}/probe`,
      ], { env: BASE_GIT_ENV, encoding: 'utf8' });
      expect(tlsFailPy.status).toBe(1);
      expect(JSON.parse(tlsFailPy.stdout).findings.some((f: { code: string }) => f.code === 'SH-EGRESS-LEAK')).toBe(true);
    } finally {
      rawServer.close();
    }

    // 7. Passing both container (inspect fails) and dockerNetwork (internal) emits SH-EGRESS-DOCKER-INSPECT-FAILED.
    const mixedDocker = await checkEgress({
      container: 'missing-container',
      dockerNetwork: 'he-internal-net',
      dockerInspect: (q) => (q.network === 'he-internal-net' ? [{ name: 'he-internal-net', internal: true }] : []),
    });
    expect(mixedDocker.status).toBe('fail');
    expect(mixedDocker.findings.some((f) => f.code === 'SH-EGRESS-DOCKER-INSPECT-FAILED')).toBe(true);
  });

  test('frontier-harbor egress.py enforces BlocklistDockerEnvironment and WeekDockerEnvironment sandbox_hygiene contracts', () => {
    const { dir: weekRepo, baseSha: weekBase } = makeCleanRepo('week-py');
    const fhDir = join(ROOT, 'scripts', 'frontier-harbor');
    const workTmp = freshDir('harbor-contract');
    const pyCode = [
      'import asyncio, json, os, subprocess, sys, types',
      'from pathlib import Path',
      'h = types.ModuleType("harbor")',
      'h_env = types.ModuleType("harbor.environments")',
      'h_dk = types.ModuleType("harbor.environments.docker")',
      'h_dk_m = types.ModuleType("harbor.environments.docker.docker")',
      'h_dk_u = types.ModuleType("harbor.environments.docker.utils")',
      'h_mod = types.ModuleType("harbor.models")',
      'h_tc = types.ModuleType("harbor.models.task")',
      'h_tcc = types.ModuleType("harbor.models.task.config")',
      'class DummyEnv:',
      '    def __init__(self, *a, **kw):',
      '        self._enable_egress_control = True',
      '        self.trial_paths = types.SimpleNamespace(agent_dir=sys.argv[2])',
      '        self.task_env_config = types.SimpleNamespace(docker_image="test")',
      '        self.environment_name = "test"',
      '    async def start(self, force_build): pass',
      'h_dk_m.DockerEnvironment = DummyEnv',
      'h_dk_u.default_docker_platform = lambda: "linux/amd64"',
      'h_dk_u.ensure_docker_image_built = lambda **kw: None',
      'h_tcc.NetworkPolicy = object',
      'for n, m in [("harbor", h), ("harbor.environments", h_env), ("harbor.environments.docker", h_dk), ("harbor.environments.docker.docker", h_dk_m), ("harbor.environments.docker.utils", h_dk_u), ("harbor.models", h_mod), ("harbor.models.task", h_tc), ("harbor.models.task.config", h_tcc)]:',
      '    sys.modules[n] = m',
      'sys.path.insert(0, sys.argv[1])',
      'import egress',
      '# 1. BlocklistDockerEnvironment(sandbox_hygiene=True) without workspace_git=True fails fast.',
      'try:',
      '    egress.BlocklistDockerEnvironment(sandbox_hygiene=True)',
      '    raise AssertionError("expected HE-SANDBOX-001")',
      'except RuntimeError as e:',
      '    assert "HE-SANDBOX-001" in str(e), str(e)',
      '# 2. BlocklistDockerEnvironment(workspace_git=True, sandbox_hygiene=True) enables workspace git hygiene only (no gost-breaking TCP probes).',
      'b = egress.BlocklistDockerEnvironment(workspace_git=True, sandbox_hygiene=True)',
      'assert b._sandbox_hygiene == {"skip_clock": True, "check_egress": False, "repo": "."}',
      'cmd = egress._sandbox_hygiene_command(b._sandbox_hygiene)',
      'assert "--repo ." in cmd and "--skip-egress" in cmd and "--skip-clock" in cmd, cmd',
      '# 3. Empty/no-op dict fails fast.',
      'try:',
      '    egress.BlocklistDockerEnvironment(sandbox_hygiene={"skip_git": True, "skip_clock": True, "skip_egress": True})',
      '    raise AssertionError("expected HE-SANDBOX-001")',
      'except RuntimeError as e:',
      '    assert "HE-SANDBOX-001" in str(e), str(e)',
      '# 4. WeekDockerEnvironment normalizes top-level sandbox_hygiene=True once, suppressing parent pre-install execution.',
      'w = egress.WeekDockerEnvironment(week={"repo": sys.argv[3], "base_commit": sys.argv[4], "install": "true"}, sandbox_hygiene=True)',
      'assert w._sandbox_hygiene is None, w._sandbox_hygiene',
      'assert w._week_sandbox_hygiene["repo"] == sys.argv[3] and w._week_sandbox_hygiene["cutoff_commit"] == sys.argv[4]',
      'calls = []',
      'class ExecRes:',
      '    def __init__(self, rc, out, err): self.return_code, self.stdout, self.stderr = rc, out, err',
      'async def fake_exec(command, user="root", timeout_sec=60):',
      '    calls.append(command)',
      '    env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "HOME": sys.argv[2]}',
      '    p = subprocess.run(["bash", "-c", command], env=env, capture_output=True, text=True)',
      '    return ExecRes(p.returncode, p.stdout, p.stderr)',
      'w.exec = fake_exec',
      'asyncio.run(w.start(False))',
      'hygiene_calls = [c for c in calls if "/tmp/he-check-sandbox.sh" in c and "--in-container" in c]',
      'assert len(hygiene_calls) == 1, hygiene_calls',
      'rep = json.loads((Path(sys.argv[2]) / "sandbox-hygiene.json").read_text())',
      'assert rep["verdict"] == "pass" and rep["checks"]["git_history"]["status"] == "pass"',
      'print("EGRESS_CONTRACT_OK")',
    ].join('\n');
    const r = spawnSync('python3', ['-c', pyCode, fhDir, workTmp, weekRepo, weekBase], {
      env: { PATH: BASE_GIT_ENV.PATH!, HOME: workTmp },
      encoding: 'utf8',
    });
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe('EGRESS_CONTRACT_OK');
  });
});
