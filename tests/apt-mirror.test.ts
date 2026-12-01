// Unit tests for scripts/ubicloud/apt-mirror.sh and its wiring in CI and Ubicloud bootstrap scripts.
// Keyless: probes run against local Bun HTTP stubs or a fake curl binary, writing only to throwaway apt etc directories.
//
// Value: protects=CI and Ubicloud VM bootstrap switch off a down Canonical Ubuntu mirror to a healthy official mirror
// with bounded apt timeouts/retries, suite-aware InRelease probing, mirror-advancing failover and dpkg recovery while
// preserving DEB822 Signed-By fields, legacy sources.list options, file modes, comments, path case and third-party
// repositories; fails_when=a mirror rewrite strips or weakens GPG verification, changes permissions, crashes on
// non-UTF-8 comments, confuses case-sensitive custom mirror paths, skips mirror+file:/etc/apt/apt-mirrors.txt or
// DEB822/legacy fixtures, fails to advance past a broken mirror, runs apt-get install against stale indexes after a
// mirror switch, blacklists mirrors across unrelated steps, runs untrusted remote checkout code in vm_tree or pr-check,
// or drifts from CI/bootstrap wiring; seam=local Bun.serve mirror stubs, HE_APT_ETC_DIR and a fake curl shim;
// no_claim=live apt-get downloads.

import { afterAll, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dir, '..');
const PR_CHECK = join(ROOT, 'scripts', 'ubicloud', 'pr-check.sh');
const UBI_RUNNER = join(ROOT, 'scripts', 'ubicloud', 'ubi-runner.sh');

const TEMP_DIRS: string[] = [];
const SERVERS: { stop(closeActive?: boolean): void }[] = [];

afterAll(() => {
  for (const s of SERVERS) s.stop(true);
  for (const d of TEMP_DIRS) rmSync(d, { recursive: true, force: true });
});

// When pr-check.sh runs on a PR checkout (shipped by ubi-runner cmd_pack as detached HEAD or branch
// refs/heads/detached-<12 hex>), it copies the lane's own apt-mirror.sh and bootstrap.sh over the working tree before
// running checks so lane-owned scripts execute on the VM. Detect that exact overwrite so tests verify the PR's
// committed scripts while still testing local edits on normal branches.
function resolveRepoScript(relPath: string, root = ROOT): { path: string; text: string } {
  const diskPath = join(root, relPath);
  const diskText = readFileSync(diskPath, 'utf8');
  const headCheck = Bun.spawnSync(['git', 'symbolic-ref', '-q', 'HEAD'], { cwd: root, stdout: 'pipe', stderr: 'ignore' });
  const headRef = headCheck.exitCode === 0 ? new TextDecoder().decode(headCheck.stdout).trim() : '';
  const isDetachedOrPacked = headCheck.exitCode !== 0 || /^refs\/heads\/detached-[0-9a-f]{12}$/.test(headRef);
  if (isDetachedOrPacked) {
    const diffCheck = Bun.spawnSync(['git', 'diff', '--quiet', '--', relPath], {
      cwd: root,
      stdout: 'ignore',
      stderr: 'ignore',
    });
    if (diffCheck.exitCode === 1) {
      const show = Bun.spawnSync(['git', 'show', `HEAD:${relPath}`], {
        cwd: root,
        stdout: 'pipe',
        stderr: 'ignore',
      });
      if (show.exitCode === 0) {
        const committed = new TextDecoder().decode(show.stdout);
        const dir = mkdtempSync(join(tmpdir(), 'repo-script-head-'));
        TEMP_DIRS.push(dir);
        const out = join(dir, basename(relPath));
        writeFileSync(out, committed);
        chmodSync(out, 0o755);
        return { path: out, text: committed };
      }
    }
  }
  return { path: diskPath, text: diskText };
}

const SCRIPT_RESOLVED = resolveRepoScript('scripts/ubicloud/apt-mirror.sh');
const SCRIPT = SCRIPT_RESOLVED.path;

function makeEtc(files: Record<string, string | Uint8Array> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'apt-mirror-test-'));
  TEMP_DIRS.push(dir);
  mkdirSync(join(dir, 'sources.list.d'), { recursive: true });
  mkdirSync(join(dir, 'apt.conf.d'), { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    writeFileSync(join(dir, rel), content);
  }
  return dir;
}

function startMirror(handler: (req: Request) => Response | Promise<Response>, prefix = '/ubuntu/') {
  const paths: string[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req) {
      paths.push(new URL(req.url).pathname);
      return handler(req);
    },
  });
  SERVERS.push(server);
  return {
    port: server.port,
    baseUrl: `http://127.0.0.1:${server.port}${prefix}`,
    hits: () => paths.length,
    paths: () => [...paths],
    reset: () => {
      paths.length = 0;
    },
  };
}

async function runHelper(etcDir: string, args: string[], env: Record<string, string> = {}) {
  const proc = Bun.spawn(['bash', SCRIPT, '--etc-dir', etcDir, ...args], {
    cwd: ROOT,
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: etcDir,
      ...env,
    },
  });
  const [status, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { status, stdout, stderr };
}

describe('apt-mirror.sh DEB822 ubuntu.sources rewriting', () => {
  test('probes configured Ubuntu suite InRelease paths and rewrites archive, security, regional and mirror+file URIs while preserving Signed-By and third-party stanzas', async () => {
    const allowedPaths = new Set([
      '/ubuntu/dists/noble/InRelease',
      '/ubuntu/dists/noble-updates/InRelease',
      '/ubuntu/dists/noble-backports/InRelease',
      '/ubuntu/dists/noble-security/InRelease',
    ]);
    const healthy = startMirror((req) =>
      allowedPaths.has(new URL(req.url).pathname) ? new Response('ok', { status: 200 }) : new Response('not found', { status: 404 }),
    );
    const fixture = [
      '## Ubuntu 24.04 DEB822 sources',
      'Types: deb',
      'URIs: https://archive.ubuntu.com/ubuntu/',
      'Suites: noble noble-updates noble-backports',
      'Components: main universe restricted multiverse',
      'Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg',
      '',
      'Types: deb',
      'URIs: https://security.ubuntu.com/ubuntu/',
      'Suites: noble-security',
      'Components: main universe restricted multiverse',
      'Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg',
      '',
      'Types: deb',
      'URIs: mirror+file:/etc/apt/apt-mirrors.txt',
      'Suites: noble',
      'Components: main',
      'Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg',
      '',
      'Types: deb',
      'URIs: http://eu-central-1.ec2.archive.ubuntu.com/ubuntu mirror://mirrors.ubuntu.com/mirrors.txt',
      'Suites: noble-updates',
      'Components: main',
      'Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg',
      '',
      '# Third-party and non-archive stanzas must remain untouched and must not be probed',
      'Types: deb',
      'URIs: https://esm.ubuntu.com/apps/ubuntu/',
      'Suites: noble-apps-security',
      'Components: main',
      'Signed-By: /usr/share/keyrings/ubuntu-pro-esm-apps.gpg',
      '',
      'Types: deb',
      'URIs: https://archive.ubuntu.com.attacker.invalid/ubuntu/',
      'Suites: noble',
      'Components: main',
      'Signed-By: /usr/share/keyrings/custom.gpg',
      '',
      'Types: deb',
      'URIs: https://deb.nodesource.com/node_22.x',
      'Suites: nodistro',
      'Components: main',
      'Signed-By: /usr/share/keyrings/nodesource.gpg',
      '',
    ].join('\n');

    const etcDir = makeEtc({ 'sources.list.d/ubuntu.sources': fixture });
    const r = await runHelper(etcDir, ['--mirror', healthy.baseUrl]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain(`selected ${healthy.baseUrl}`);
    expect(r.stdout).toContain('updated=1 file(s)');
    expect(new Set(healthy.paths())).toEqual(allowedPaths);

    const after = readFileSync(join(etcDir, 'sources.list.d', 'ubuntu.sources'), 'utf8');
    const expected = [
      '## Ubuntu 24.04 DEB822 sources',
      'Types: deb',
      `URIs: ${healthy.baseUrl}`,
      'Suites: noble noble-updates noble-backports',
      'Components: main universe restricted multiverse',
      'Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg',
      '',
      'Types: deb',
      `URIs: ${healthy.baseUrl}`,
      'Suites: noble-security',
      'Components: main universe restricted multiverse',
      'Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg',
      '',
      'Types: deb',
      `URIs: ${healthy.baseUrl}`,
      'Suites: noble',
      'Components: main',
      'Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg',
      '',
      'Types: deb',
      `URIs: ${healthy.baseUrl}`,
      'Suites: noble-updates',
      'Components: main',
      'Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg',
      '',
      '# Third-party and non-archive stanzas must remain untouched and must not be probed',
      'Types: deb',
      'URIs: https://esm.ubuntu.com/apps/ubuntu/',
      'Suites: noble-apps-security',
      'Components: main',
      'Signed-By: /usr/share/keyrings/ubuntu-pro-esm-apps.gpg',
      '',
      'Types: deb',
      'URIs: https://archive.ubuntu.com.attacker.invalid/ubuntu/',
      'Suites: noble',
      'Components: main',
      'Signed-By: /usr/share/keyrings/custom.gpg',
      '',
      'Types: deb',
      'URIs: https://deb.nodesource.com/node_22.x',
      'Suites: nodistro',
      'Components: main',
      'Signed-By: /usr/share/keyrings/nodesource.gpg',
      '',
    ].join('\n');
    expect(after).toBe(expected);
    expect(after).not.toContain('Trusted:');
    expect(after).not.toContain('AllowInsecure');
  });

  test('handles folded multi-line URIs, inline PGP Signed-By blocks and azure->archive failback', async () => {
    const healthy = startMirror(() => new Response('ok', { status: 200 }));
    const fixture = [
      'Types: deb',
      'URIs:',
      '# primary and security',
      ' https://azure.archive.ubuntu.com/ubuntu/',
      ' https://security.ubuntu.com/ubuntu/',
      ' https://internal.example.invalid/ubuntu/',
      'Suites: noble noble-security',
      'Components: main',
      'Signed-By:',
      ' -----BEGIN PGP PUBLIC KEY BLOCK-----',
      ' .',
      ' mQINBFExampleKeyLineOne',
      ' mQINBFExampleKeyLineTwo',
      ' -----END PGP PUBLIC KEY BLOCK-----',
      '',
    ].join('\n');

    const etcDir = makeEtc({ 'sources.list.d/ubuntu.sources': fixture });
    const r = await runHelper(etcDir, ['--mirror', healthy.baseUrl]);
    expect(r.status, r.stderr).toBe(0);

    const after = readFileSync(join(etcDir, 'sources.list.d', 'ubuntu.sources'), 'utf8');
    expect(after).toBe([
      'Types: deb',
      'URIs:',
      '# primary and security',
      ` ${healthy.baseUrl}`,
      ' https://internal.example.invalid/ubuntu/',
      'Suites: noble noble-security',
      'Components: main',
      'Signed-By:',
      ' -----BEGIN PGP PUBLIC KEY BLOCK-----',
      ' .',
      ' mQINBFExampleKeyLineOne',
      ' mQINBFExampleKeyLineTwo',
      ' -----END PGP PUBLIC KEY BLOCK-----',
      '',
    ].join('\n'));
  });
});

describe('apt-mirror.sh legacy sources.list rewriting', () => {
  test('rewrites Ubuntu archive lines while keeping signed-by options, comments, cdrom, file mode and non-UTF-8 bytes intact', async () => {
    const healthy = startMirror(() => new Response('ok', { status: 200 }));
    const headBytes = Buffer.concat([
      Buffer.from('# See http://help.ubuntu.com/community/UpgradeNotes '),
      Buffer.from([0x80, 0xff]),
      Buffer.from('\n'),
    ]);
    const body = [
      'deb cdrom:[Ubuntu 22.04.4 LTS]/ jammy main restricted',
      '',
      'deb http://archive.ubuntu.com/ubuntu jammy main restricted universe multiverse',
      'deb-src http://us.archive.ubuntu.com/ubuntu/ jammy-updates main restricted # keep comment',
      'deb [arch=amd64 signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] https://security.ubuntu.com/ubuntu/ jammy-security main universe',
      'deb mirror+file:/etc/apt/apt-mirrors.txt jammy-backports main',
      '# deb http://archive.ubuntu.com/ubuntu/ jammy-proposed main',
      'deb http://ppa.launchpadcontent.net/git-core/ppa/ubuntu jammy main',
      'deb [signed-by=/usr/share/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main',
      'deb http://ports.ubuntu.com/ubuntu-ports/ jammy main',
      'deb http://archive.ubuntu.com/ubuntu',
      '',
    ].join('\n');

    const etcDir = makeEtc({ 'sources.list': Buffer.concat([headBytes, Buffer.from(body)]) });
    const listPath = join(etcDir, 'sources.list');
    chmodSync(listPath, 0o600);

    const r = await runHelper(etcDir, ['--mirror', healthy.baseUrl]);
    expect(r.status, r.stderr).toBe(0);
    expect(statSync(listPath).mode & 0o777).toBe(0o600);

    const rawAfter = readFileSync(listPath);
    expect(rawAfter.subarray(0, headBytes.length)).toEqual(headBytes);
    const bodyAfter = rawAfter.subarray(headBytes.length).toString('utf8');
    expect(bodyAfter).toBe([
      'deb cdrom:[Ubuntu 22.04.4 LTS]/ jammy main restricted',
      '',
      `deb ${healthy.baseUrl} jammy main restricted universe multiverse`,
      `deb-src ${healthy.baseUrl} jammy-updates main restricted # keep comment`,
      `deb [arch=amd64 signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] ${healthy.baseUrl} jammy-security main universe`,
      `deb ${healthy.baseUrl} jammy-backports main`,
      '# deb http://archive.ubuntu.com/ubuntu/ jammy-proposed main',
      'deb http://ppa.launchpadcontent.net/git-core/ppa/ubuntu jammy main',
      'deb [signed-by=/usr/share/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main',
      'deb http://ports.ubuntu.com/ubuntu-ports/ jammy main',
      'deb http://archive.ubuntu.com/ubuntu',
      '',
    ].join('\n'));
    expect(bodyAfter).not.toContain('trusted=yes');
  });

  test('leaves comment-only Ubuntu 24.04 sources.list untouched while rewriting ubuntu.sources', async () => {
    const healthy = startMirror(() => new Response('ok', { status: 200 }));
    const commentList = '# Ubuntu sources have moved to /etc/apt/sources.list.d/ubuntu.sources\n';
    const ubuntuSources = [
      'Types: deb',
      'URIs: https://archive.ubuntu.com/ubuntu/',
      'Suites: noble',
      'Components: main',
      'Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg',
      '',
    ].join('\n');
    const etcDir = makeEtc({
      'sources.list': commentList,
      'sources.list.d/ubuntu.sources': ubuntuSources,
    });
    const r = await runHelper(etcDir, ['--mirror', healthy.baseUrl]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('updated=1 file(s)');
    expect(readFileSync(join(etcDir, 'sources.list'), 'utf8')).toBe(commentList);
    expect(readFileSync(join(etcDir, 'sources.list.d', 'ubuntu.sources'), 'utf8')).toContain(`URIs: ${healthy.baseUrl}`);
  });
});

describe('apt-mirror.sh probing, failover, apt.conf.d, IPv4 fallback and safety guards', () => {
  test('rejects a mirror serving /dists/ when a configured suite InRelease returns 503 and fails over to backup', async () => {
    const partial = startMirror((req) => {
      const p = new URL(req.url).pathname;
      if (p === '/ubuntu/dists/' || p === '/ubuntu/dists/noble/InRelease') {
        return new Response('ok', { status: 200 });
      }
      return new Response('suite missing', { status: 503 });
    });
    const backup = startMirror(() => new Response('ok', { status: 200 }));
    const etcDir = makeEtc({
      'sources.list.d/ubuntu.sources':
        'Types: deb\nURIs: https://archive.ubuntu.com/ubuntu/\nSuites: noble noble-updates\nComponents: main\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n',
    });

    const r = await runHelper(etcDir, ['--mirror', partial.baseUrl, '--mirror', backup.baseUrl]);
    expect(r.status, r.stderr).toBe(0);
    expect(partial.paths()).toEqual(['/ubuntu/dists/noble/InRelease', '/ubuntu/dists/noble-updates/InRelease']);
    expect(backup.paths()).toEqual(['/ubuntu/dists/noble/InRelease', '/ubuntu/dists/noble-updates/InRelease']);
    expect(readFileSync(join(etcDir, 'sources.list.d', 'ubuntu.sources'), 'utf8')).toContain(`URIs: ${backup.baseUrl}`);

    const conf = readFileSync(join(etcDir, 'apt.conf.d', '99-resilient-apt'), 'utf8');
    expect(conf).toContain('Acquire::Retries "5";');
    expect(conf).toContain('Acquire::http::Timeout "15";');
    expect(conf).toContain('Acquire::https::Timeout "15";');
    expect(conf).toContain('DPkg::Lock::Timeout "60";');
    expect(conf).not.toContain('Acquire::ForceIPv4');
    expect(conf).not.toMatch(/AllowInsecure|AllowUnauthenticated|AllowDowngradeToInsecure/i);
  });

  test('--exclude-mirror advances past a previously selected custom mirror while preserving path case and leaving distinct paths untouched', async () => {
    const upper = startMirror(() => new Response('ok', { status: 200 }), '/Ubuntu/');
    const backup = startMirror(() => new Response('ok', { status: 200 }), '/UbuntuBackup/');
    const distinctLower = `http://127.0.0.1:${upper.port}/ubuntu/`;
    const etcDir = makeEtc({
      'sources.list.d/ubuntu.sources': [
        'Types: deb',
        `URIs: HTTP://127.0.0.1:${upper.port}/Ubuntu/`,
        'Suites: noble',
        'Components: main',
        'Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg',
        '',
        'Types: deb',
        `URIs: ${distinctLower}`,
        'Suites: distinct-suite',
        'Components: main',
        'Signed-By: /usr/share/keyrings/custom.gpg',
        '',
        'Types: deb',
        'URIs: https://deb.nodesource.com/node_22.x',
        'Suites: nodistro',
        'Components: main',
        'Signed-By: /usr/share/keyrings/nodesource.gpg',
        '',
      ].join('\n'),
    });

    const r = await runHelper(etcDir, ['--exclude-mirror', upper.baseUrl, '--mirror', upper.baseUrl, '--mirror', backup.baseUrl]);
    expect(r.status, r.stderr).toBe(0);
    expect(upper.hits()).toBe(0);
    expect(backup.paths()).toEqual(['/UbuntuBackup/dists/noble/InRelease']);
    expect(r.stdout).toContain(`selected ${backup.baseUrl}`);
    expect(r.stdout).toContain('updated=1 file(s)');

    const after = readFileSync(join(etcDir, 'sources.list.d', 'ubuntu.sources'), 'utf8');
    expect(after).toContain(`URIs: ${backup.baseUrl}`);
    expect(after).toContain(`URIs: ${distinctLower}`);
    expect(after).toContain('URIs: https://deb.nodesource.com/node_22.x');
  });

  test('falls back to IPv4 and writes Acquire::ForceIPv4 when default curl probe fails but -4 succeeds', async () => {
    const etcDir = makeEtc({
      'sources.list.d/ubuntu.sources': 'Types: deb\nURIs: https://archive.ubuntu.com/ubuntu/\nSuites: noble\nComponents: main\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n',
    });
    const fakeBin = mkdtempSync(join(tmpdir(), 'apt-mirror-curl-'));
    TEMP_DIRS.push(fakeBin);
    writeFileSync(
      join(fakeBin, 'curl'),
      [
        '#!/usr/bin/env bash',
        'for a in "$@"; do',
        '  if [ "$a" = "-4" ]; then exit 0; fi',
        'done',
        'exit 7',
        '',
      ].join('\n'),
    );
    chmodSync(join(fakeBin, 'curl'), 0o755);

    const r = await runHelper(
      etcDir,
      ['--mirror', 'https://azure.archive.ubuntu.com/ubuntu/'],
      { PATH: `${fakeBin}:${process.env.PATH ?? '/usr/bin:/bin'}` },
    );
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('ipv4_only=yes');
    const conf = readFileSync(join(etcDir, 'apt.conf.d', '99-resilient-apt'), 'utf8');
    expect(conf).toContain('Acquire::ForceIPv4 "true";');
    expect(readFileSync(join(etcDir, 'sources.list.d', 'ubuntu.sources'), 'utf8')).toContain('URIs: https://azure.archive.ubuntu.com/ubuntu/');
  });

  test('keeps existing sources untouched and writes apt.conf.d when all probes fail (exit 0 default, exit 1 --strict)', async () => {
    const broken = startMirror(() => new Response('down', { status: 503 }));
    const original = 'Types: deb\nURIs: https://archive.ubuntu.com/ubuntu/\nSuites: noble\nComponents: main\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n';
    const etcDir = makeEtc({ 'sources.list.d/ubuntu.sources': original });

    const rDefault = await runHelper(etcDir, ['--timeout', '1', '--mirror', broken.baseUrl]);
    expect(rDefault.status).toBe(0);
    expect(rDefault.stderr).toContain('no candidate mirror answered');
    expect(readFileSync(join(etcDir, 'sources.list.d', 'ubuntu.sources'), 'utf8')).toBe(original);
    expect(readFileSync(join(etcDir, 'apt.conf.d', '99-resilient-apt'), 'utf8')).toContain('Acquire::Retries "5";');

    const rStrict = await runHelper(etcDir, ['--timeout', '1', '--strict', '--mirror', broken.baseUrl]);
    expect(rStrict.status).toBe(1);
    expect(readFileSync(join(etcDir, 'sources.list.d', 'ubuntu.sources'), 'utf8')).toBe(original);
  });

  test('skips mirror rewrite on non-x86 architectures when using default mirrors', async () => {
    const original = 'Types: deb\nURIs: mirror+file:/etc/apt/apt-mirrors.txt\nSuites: noble\nComponents: main\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n';
    const etcDir = makeEtc({ 'sources.list.d/ubuntu.sources': original });
    const r = await runHelper(etcDir, [], { HE_APT_ARCH: 'arm64' });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('arch arm64 does not use archive.ubuntu.com');
    expect(readFileSync(join(etcDir, 'sources.list.d', 'ubuntu.sources'), 'utf8')).toBe(original);
    expect(readFileSync(join(etcDir, 'apt.conf.d', '99-resilient-apt'), 'utf8')).toContain('Acquire::http::Timeout "15";');
  });

  test('rejects invalid mirror URLs (newline/injection) and refuses symlinked sources', async () => {
    const etcDir = makeEtc({
      'sources.list.d/ubuntu.sources': 'Types: deb\nURIs: https://archive.ubuntu.com/ubuntu/\nSuites: noble\nComponents: main\n',
    });
    const bad = await runHelper(etcDir, ['--mirror', 'https://azure.archive.ubuntu.com/ubuntu/\nTrusted: yes']);
    expect(bad.status).toBe(2);
    expect(bad.stderr).toContain('invalid mirror URL');

    const healthy = startMirror(() => new Response('ok', { status: 200 }));
    const linkDir = makeEtc({});
    const target = join(linkDir, 'outside.txt');
    writeFileSync(target, 'Types: deb\nURIs: https://archive.ubuntu.com/ubuntu/\nSuites: noble\nComponents: main\n');
    symlinkSync(target, join(linkDir, 'sources.list.d', 'ubuntu.sources'));
    const sym = await runHelper(linkDir, ['--mirror', healthy.baseUrl]);
    expect(sym.status).toBe(1);
    expect(sym.stderr).toContain('refusing to rewrite symlink');

    // Writable ubuntu.sources beside a symlinked sources.list must fail before modifying ubuntu.sources.
    const ubuntuOrig = 'Types: deb\nURIs: https://archive.ubuntu.com/ubuntu/\nSuites: noble\nComponents: main\n';
    const mixedDir = makeEtc({ 'sources.list.d/ubuntu.sources': ubuntuOrig });
    const legacyTarget = join(mixedDir, 'outside-legacy.list');
    writeFileSync(legacyTarget, 'deb http://archive.ubuntu.com/ubuntu/ noble main\n');
    symlinkSync(legacyTarget, join(mixedDir, 'sources.list'));
    const mixedSym = await runHelper(mixedDir, ['--mirror', healthy.baseUrl]);
    expect(mixedSym.status).toBe(1);
    expect(mixedSym.stderr).toContain('refusing to rewrite symlink');
    expect(readFileSync(join(mixedDir, 'sources.list.d', 'ubuntu.sources'), 'utf8')).toBe(ubuntuOrig);
  });

  test('skips rewriting without touching sources when consolidation would create conflicting Signed-By values for the same suite', async () => {
    const healthy = startMirror(() => new Response('ok', { status: 200 }));
    const conflictList = [
      'deb [signed-by=/usr/share/keyrings/key-a.gpg] http://archive.ubuntu.com/ubuntu/ noble main',
      'deb-src [signed-by=/usr/share/keyrings/key-b.gpg] http://security.ubuntu.com/ubuntu/ noble main',
      '',
    ].join('\n');
    const etcDir = makeEtc({ 'sources.list': conflictList });

    const rDefault = await runHelper(etcDir, ['--mirror', healthy.baseUrl]);
    expect(rDefault.status).toBe(0);
    expect(rDefault.stderr).toContain('conflicting Signed-By values for suite noble');
    expect(rDefault.stdout).not.toContain('selected ');
    expect(readFileSync(join(etcDir, 'sources.list'), 'utf8')).toBe(conflictList);

    const rStrict = await runHelper(etcDir, ['--strict', '--mirror', healthy.baseUrl]);
    expect(rStrict.status).toBe(1);
    expect(readFileSync(join(etcDir, 'sources.list'), 'utf8')).toBe(conflictList);
  });

  test('runs python3 in isolated mode (-I) so shadowed stdlib modules in cwd never execute, and preserves CRLF line endings', async () => {
    const healthy = startMirror(() => new Response('ok', { status: 200 }));
    const hostileCwd = mkdtempSync(join(tmpdir(), 'apt-mirror-cwd-'));
    TEMP_DIRS.push(hostileCwd);
    writeFileSync(join(hostileCwd, 're.py'), 'raise RuntimeError("cwd re.py must not be imported")\n');
    writeFileSync(join(hostileCwd, 'tempfile.py'), 'raise RuntimeError("cwd tempfile.py must not be imported")\n');

    const crlfFixture = [
      'Types: deb',
      'URIs: https://archive.ubuntu.com/ubuntu/',
      'Suites: noble',
      'Components: main',
      'Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg',
      '',
      'Types: deb',
      'URIs: https://deb.nodesource.com/node_22.x',
      'Suites: nodistro',
      'Components: main',
      'Signed-By: /usr/share/keyrings/nodesource.gpg',
      '',
    ].join('\r\n');
    const etcDir = makeEtc({ 'sources.list.d/ubuntu.sources': crlfFixture });

    const proc = Bun.spawn(['bash', SCRIPT, '--etc-dir', etcDir, '--mirror', healthy.baseUrl], {
      cwd: hostileCwd,
      stdout: 'pipe',
      stderr: 'pipe',
      env: {
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        HOME: etcDir,
        PYTHONPATH: hostileCwd,
      },
    });
    const [status, stdout, stderr] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    expect(status, stdout + stderr).toBe(0);
    const after = readFileSync(join(etcDir, 'sources.list.d', 'ubuntu.sources'), 'utf8');
    expect(after).toBe(crlfFixture.replace('https://archive.ubuntu.com/ubuntu/', healthy.baseUrl));
  });
});

describe('workflow and Ubicloud script wiring', () => {
  test('every curl call in apt-mirror.sh carries --max-time', () => {
    const lines = SCRIPT_RESOLVED.text.split('\n').filter((l) => !l.trimStart().startsWith('#'));
    const curlStarts = lines.map((l, i) => (/\bcurl\s+-/.test(l) ? i : -1)).filter((i) => i >= 0);
    expect(curlStarts.length).toBeGreaterThanOrEqual(2);
    for (const i of curlStarts) {
      const cmd = lines.slice(i, i + 4).join(' ');
      expect(cmd).toContain('--max-time');
    }
  });

  test('ci.yml and test-map.yml run apt-mirror.sh with --exclude-mirror failover and ubuntu.sources-scoped --error-on=any', () => {
    const ci = readFileSync(join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
    const gitStepIdx = ci.indexOf('name: Ubuntu archive git, as on the Ubicloud VMs');
    expect(gitStepIdx).toBeGreaterThan(0);
    const nextStepIdx = ci.indexOf('\n      - name:', gitStepIdx + 1);
    const gitStep = ci.slice(gitStepIdx, nextStepIdx > 0 ? nextStepIdx : gitStepIdx + 2400);
    const helperIdx = gitStep.indexOf('scripts/ubicloud/apt-mirror.sh');
    const updateIdx = gitStep.indexOf('apt-get update -qq --error-on=any');
    expect(helperIdx).toBeGreaterThan(0);
    expect(updateIdx).toBeGreaterThan(helperIdx);
    expect(gitStep).toContain('--exclude-mirror');
    expect(gitStep).toContain('Dir::Etc::sourcelist=/etc/apt/sources.list.d/ubuntu.sources');
    expect(gitStep).not.toContain('APT::List-Cleanup=0');
    expect(gitStep).toContain('timeout -k 15');
    expect(gitStep).toContain('apt-mirror.sh "${exclude_args[@]+"${exclude_args[@]}"}") || true');

    const testMap = readFileSync(join(ROOT, '.github', 'workflows', 'test-map.yml'), 'utf8');
    expect(testMap.indexOf('scripts/ubicloud/apt-mirror.sh')).toBeGreaterThan(0);
    expect(testMap.indexOf('apt-get update -qq --error-on=any')).toBeGreaterThan(testMap.indexOf('scripts/ubicloud/apt-mirror.sh'));
    expect(testMap).toContain('--exclude-mirror');
    expect(testMap).toContain('Dir::Etc::sourcelist=/etc/apt/sources.list.d/ubuntu.sources');
    expect(testMap).toContain('APT::List-Cleanup=0');
    expect(testMap).toContain('timeout -k 15');
    expect(testMap).toContain('apt-mirror.sh "${exclude_args[@]+"${exclude_args[@]}"}") || true');
  });

  test('bootstrap.sh configures apt mirror and bounds/retries apt and NodeSource setup; run-shard.sh uploads apt-mirror.sh', () => {
    const boot = resolveRepoScript('scripts/ubicloud/bootstrap.sh').text;
    expect(boot).toContain('configure_apt_mirror ||');
    expect(boot).toContain('apt_update_ubuntu');
    expect(boot).toContain('APT::List-Cleanup=0');
    expect(boot).toContain('timeout -k 15');
    expect(boot).toContain('v22.*');
    expect(boot).toContain('run_apt_retry "apt-get update" "$apt_step_s" 1 __ubuntu_update__');
    expect(boot).toContain('run_apt_retry "NodeSource setup" "$node_setup_s" 0');
    expect(boot).toContain('run_apt_retry "apt-get install nodejs" "$apt_step_s" 1');
    expect(boot).toContain('run_apt_retry "apt-get install nftables" "$apt_step_s" 1');
    const retryCalls = boot.split('\n').filter((l) => /\brun_apt_retry\s+"/.test(l));
    expect(retryCalls.length).toBeGreaterThanOrEqual(5);
    for (const call of retryCalls) {
      expect(call).toMatch(/run_apt_retry\s+"[^"]+"\s+"\$[a-z_]+"\s+[01]\s+/);
    }
    expect(boot).toContain('dpkg --configure -a');
    expect(boot).toContain('index_dirty=1');

    const runShard = readFileSync(join(ROOT, 'scripts', 'ubicloud', 'run-shard.sh'), 'utf8');
    expect(runShard).toContain('apt-mirror.sh');
  });

  test('ubi-runner.sh vm_tree streams controller-owned apt-mirror.sh with 2-mirror retry and without executing remote checkout code', () => {
    const ubi = readFileSync(UBI_RUNNER, 'utf8');
    const vmTreeIdx = ubi.indexOf('vm_tree()');
    expect(vmTreeIdx).toBeGreaterThan(0);
    const vmTreeBlock = ubi.slice(vmTreeIdx, ubi.indexOf('\n}', vmTreeIdx) + 2);
    expect(vmTreeBlock).toContain('BASH_SOURCE[0]');
    expect(vmTreeBlock).toContain('sudo bash -s" < "$helper"');
    expect(vmTreeBlock).toContain('bash -c $(sq ');
    expect(vmTreeBlock).toContain('--exclude-mirror');
    expect(vmTreeBlock).toContain('for i in 1 2; do');
    expect(vmTreeBlock).toContain('timeout -k 15');
    expect(vmTreeBlock).toContain('APT::List-Cleanup=0');
    expect(vmTreeBlock).toContain('dpkg --configure -a');
    expect(vmTreeBlock).not.toContain('$2/scripts/ubicloud/apt-mirror.sh');
    expect(vmTreeBlock).toContain('Acquire::Retries=5');
    expect(vmTreeBlock).toContain('--error-on=any');
  });

  test.skipIf(!existsSync(PR_CHECK))('pr-check.sh safely copies lane-owned apt-mirror.sh without following checkout symlinks', () => {
    const prCheck = readFileSync(PR_CHECK, 'utf8');
    expect(prCheck).toContain('[ -L "$src/scripts" ] || [ -L "$src/scripts/ubicloud" ]');
    expect(prCheck).toContain('for f in apt-mirror.sh bootstrap.sh checks.sh docker-applies.sh; do');
    expect(prCheck).toContain('rm -f "$src/scripts/ubicloud/$f"');
    expect(prCheck).toContain('cp "$here/$f" "$src/scripts/ubicloud/$f"');
  });

  test('resolveRepoScript reads HEAD when ubi-runner cmd_pack ships refs/heads/detached-<sha12> with main scripts staged on disk', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'packed-branch-test-'));
    TEMP_DIRS.push(scratch);
    mkdirSync(join(scratch, 'scripts', 'ubicloud'), { recursive: true });
    const git = (args: string[]) => {
      const r = Bun.spawnSync(['git', ...args], {
        cwd: scratch,
        stdout: 'pipe',
        stderr: 'pipe',
        env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: scratch, GIT_CONFIG_NOSYSTEM: '1' },
      });
      expect(r.exitCode, new TextDecoder().decode(r.stderr)).toBe(0);
    };
    git(['init', '-q']);
    git(['config', 'user.name', 'Test']);
    git(['config', 'user.email', 'test@example.invalid']);
    writeFileSync(join(scratch, 'scripts', 'ubicloud', 'bootstrap.sh'), '# committed PR version\n');
    git(['add', 'scripts/ubicloud/bootstrap.sh']);
    git(['commit', '-q', '-m', 'pr head']);
    git(['checkout', '-q', '-b', 'detached-1234567890ab']);
    writeFileSync(join(scratch, 'scripts', 'ubicloud', 'bootstrap.sh'), '# main version staged by pr-check\n');

    const resolved = resolveRepoScript('scripts/ubicloud/bootstrap.sh', scratch);
    expect(resolved.text).toBe('# committed PR version\n');
  });
});

describe('bootstrap.sh apt mirror configuration and retry behavior', () => {
  test('scopes mirror exclusions per retry, gates install retries on successful index refresh, repairs dpkg, and does not exclude mirrors on NodeSource errors', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bootstrap-apt-retry-'));
    TEMP_DIRS.push(dir);
    const repo = join(dir, 'repo');
    mkdirSync(join(repo, '.github', 'workflows'), { recursive: true });
    mkdirSync(join(repo, 'scripts', 'ubicloud'), { recursive: true });
    writeFileSync(join(repo, '.github', 'workflows', 'ci.yml'), '          bun-version: 1.4.3\n');
    writeFileSync(join(repo, 'scripts', 'ubicloud', 'apt-mirror.sh'), readFileSync(SCRIPT));
    chmodSync(join(repo, 'scripts', 'ubicloud', 'apt-mirror.sh'), 0o755);

    const etcDir = makeEtc({
      'sources.list.d/ubuntu.sources': 'Types: deb\nURIs: https://archive.ubuntu.com/ubuntu/\nSuites: noble\nComponents: main\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n',
    });
    const mirror1 = startMirror(() => new Response('ok', { status: 200 }));
    const mirror2 = startMirror(() => new Response('ok', { status: 200 }));
    const mirror3 = startMirror(() => new Response('ok', { status: 200 }));
    const nodeScript = startMirror(() => new Response('#!/usr/bin/env bash\nexit 0\n', { status: 200 }));

    const home = join(dir, 'home');
    mkdirSync(join(home, '.bun', 'bin'), { recursive: true });
    writeFileSync(join(home, '.bun', 'bin', 'bun'), '#!/usr/bin/env bash\necho 1.4.3\n');
    chmodSync(join(home, '.bun', 'bin', 'bun'), 0o755);

    const bin = join(dir, 'bin');
    mkdirSync(bin, { recursive: true });
    const logFile = join(dir, 'calls.log');
    const stateDir = join(dir, 'counts');
    mkdirSync(stateDir, { recursive: true });

    for (const tool of ['bash', 'cat', 'chmod', 'curl', 'cut', 'date', 'dirname', 'grep', 'head', 'ln', 'mkdir', 'mktemp', 'mv', 'printf', 'pwd', 'python3', 'rm', 'sed', 'sleep', 'tail', 'timeout', 'uname']) {
      const resolved = Bun.which(tool);
      if (resolved) symlinkSync(resolved, join(bin, tool));
    }
    writeFileSync(join(bin, 'jq'), '#!/usr/bin/env bash\necho jq-1.7\n');
    chmodSync(join(bin, 'jq'), 0o755);
    writeFileSync(join(bin, 'docker'), '#!/usr/bin/env bash\necho "Docker version 27.0.0"\n');
    chmodSync(join(bin, 'docker'), 0o755);
    writeFileSync(join(bin, 'systemctl'), '#!/usr/bin/env bash\nexit 0\n');
    chmodSync(join(bin, 'systemctl'), 0o755);
    writeFileSync(join(bin, 'usermod'), '#!/usr/bin/env bash\nexit 0\n');
    chmodSync(join(bin, 'usermod'), 0o755);

    // Scenario exercised by this shim:
    // 1. Initial configure selects mirror1. Strict apt-get update #1 fails -> excludes mirror1, selects mirror2. Strict update #2 succeeds.
    // 2. Base package install try 1 fails on mirror2 -> excludes mirror2 (scoped locally; mirror1 is eligible again!), switches to mirror1 (index_dirty=1).
    // 3. Post-switch strict update #3 on mirror1 fails -> install MUST NOT run against stale lists -> excludes mirror1+mirror2, switches to mirror3.
    // 4. Post-switch strict update #4 on mirror3 succeeds -> base package install try 3 runs and succeeds!
    // 5. NodeSource setup try 1 fails -> retried WITHOUT calling apt-mirror.sh or excluding mirror3.
    writeFileSync(
      join(bin, 'sudo'),
      [
        '#!/usr/bin/env bash',
        'set -euo pipefail',
        'orig_args="$*"',
        'while [ $# -gt 0 ]; do',
        '  case $1 in',
        '    -E) shift ;;',
        '    *=*) export "$1"; shift ;;',
        '    *) break ;;',
        '  esac',
        'done',
        'echo "sudo $orig_args" >> ' + JSON.stringify(logFile),
        'if [ "$1" = bash ] && [[ "$2" == *apt-mirror.sh ]]; then',
        '  helper=$2; shift 2',
        '  exec bash "$helper" --etc-dir ' +
          JSON.stringify(etcDir) +
          ' --mirror ' +
          JSON.stringify(mirror1.baseUrl) +
          ' --mirror ' +
          JSON.stringify(mirror2.baseUrl) +
          ' --mirror ' +
          JSON.stringify(mirror3.baseUrl) +
          ' "$@"',
        'fi',
        'if [ "$1" = timeout ]; then shift; if [ "$1" = -k ]; then shift 2; fi; shift; fi',
        'case $1 in',
        '  apt-get)',
        '    sub=$2',
        '    if [ "$sub" = update ]; then',
        '      if [[ "$*" != *"--error-on=any"* ]]; then exit 0; fi',
        '      f=' + JSON.stringify(join(stateDir, 'apt-update-strict')),
        '      n=$(( $(cat "$f" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$f"',
        '      if [ "$n" -eq 1 ] || [ "$n" -eq 3 ]; then echo "transient mirror timeout #$n" >&2; exit 100; fi',
        '      exit 0',
        '    fi',
        '    if [ "$sub" = install ] && [[ "$*" == *" ca-certificates "* ]]; then',
        '      f=' + JSON.stringify(join(stateDir, 'apt-install-base')),
        '      n=$(( $(cat "$f" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$f"',
        '      if [ "$n" -eq 1 ]; then echo "mirror2 package fetch failed" >&2; exit 100; fi',
        '      exit 0',
        '    fi',
        '    if [ "$sub" = install ] && [[ "$*" == *" nodejs"* ]]; then',
        '      cat > ' + JSON.stringify(join(bin, 'node')) + ' <<EOF',
        '#!/usr/bin/env bash',
        'echo v22.0.0',
        'EOF',
        '      chmod +x ' + JSON.stringify(join(bin, 'node')),
        '      exit 0',
        '    fi',
        '    exit 0 ;;',
        '  bash)',
        '    f=' + JSON.stringify(join(stateDir, 'node-setup')),
        '    n=$(( $(cat "$f" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$f"',
        '    if [ "$n" -eq 1 ]; then echo "nodesource transient error" >&2; exit 124; fi',
        '    exit 0 ;;',
        '  docker)',
        '    echo "Docker version 27.0.0"; exit 0 ;;',
        '  *) exit 0 ;;',
        'esac',
        '',
      ].join('\n'),
    );
    chmodSync(join(bin, 'sudo'), 0o755);

    const bootstrapPath = resolveRepoScript('scripts/ubicloud/bootstrap.sh').path;
    const proc = Bun.spawn(['bash', bootstrapPath], {
      cwd: repo,
      stdout: 'pipe',
      stderr: 'pipe',
      env: {
        PATH: bin,
        HOME: home,
        USER: 'tester',
        TMPDIR: dir,
        HE_APT_ETC_DIR: etcDir,
        HE_LANE_FIREWALL: 'off',
        HE_RETRY_BASE_S: '1',
        HE_RETRY_MAX_S: '1',
        HE_APT_TRIES: '3',
        HE_APT_STEP_S: '30',
        HE_NODE_SETUP_TIMEOUT_S: '30',
        HE_NODESOURCE_SETUP_URL: nodeScript.baseUrl,
      },
    });
    const [status, stdout, stderr] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    expect(status, stdout + stderr).toBe(0);
    expect(stdout).toContain('apt-get update try 1 of 3 failed');
    expect(stdout).toContain('apt-get install base packages try 1 of 3 failed');
    expect(stdout).toContain('apt-get install base packages try 2 of 3 failed');
    expect(stdout).toContain('NodeSource setup try 1 of 3 failed');
    expect(stdout).toContain('node v22.0.0');

    const calls = readFileSync(logFile, 'utf8').trim().split('\n');
    const firstMirrorIdx = calls.findIndex((c) => c.includes('apt-mirror.sh'));
    const firstAptIdx = calls.findIndex((c) => c.includes('apt-get update -qq --error-on=any'));
    expect(firstMirrorIdx).toBeGreaterThanOrEqual(0);
    expect(firstAptIdx).toBeGreaterThan(firstMirrorIdx);
    expect(calls.some((c) => c.includes('dpkg --configure -a'))).toBe(true);

    // Base package install ran exactly twice: once on try 1 (failed on mirror2) and once on try 3 (succeeded after mirror3 refresh);
    // try 2 skipped install because mirror1's post-switch index refresh failed.
    const baseInstalls = calls.filter((c) => c.includes('apt-get install') && c.includes('ca-certificates'));
    expect(baseInstalls.length).toBe(2);

    // When install try 1 failed on mirror2, exclusions were scoped locally (only --exclude-mirror mirror2, NOT mirror1).
    const firstInstallIdx = calls.findIndex((c) => c.includes('apt-get install') && c.includes('ca-certificates'));
    const switchAfterInstallFail = calls.find((c, i) => i > firstInstallIdx && c.includes('apt-mirror.sh'));
    expect(switchAfterInstallFail).toContain(`--exclude-mirror ${mirror2.baseUrl}`);
    expect(switchAfterInstallFail).not.toContain(`--exclude-mirror ${mirror1.baseUrl}`);

    // NodeSource setup failure must not trigger apt-mirror.sh or exclude mirror3.
    const firstNodeSetupIdx = calls.findIndex((c) => c.includes('bash ') && !c.includes('apt-mirror.sh'));
    expect(firstNodeSetupIdx).toBeGreaterThan(firstInstallIdx);
    const mirrorCallsAfterNodeSetup = calls.slice(firstNodeSetupIdx).filter((c) => c.includes('apt-mirror.sh'));
    expect(mirrorCallsAfterNodeSetup).toEqual([]);

    expect(calls.some((c) => c.includes('timeout -k 15'))).toBe(true);
    expect(calls.some((c) => c.includes('APT::List-Cleanup=0'))).toBe(true);
    expect(calls.some((c) => c.startsWith('sudo -E ') && c.includes('bash ') && !c.includes('apt-mirror.sh'))).toBe(true);
    expect(readFileSync(join(etcDir, 'sources.list.d', 'ubuntu.sources'), 'utf8')).toContain(`URIs: ${mirror3.baseUrl}`);
    expect(readFileSync(join(etcDir, 'apt.conf.d', '99-resilient-apt'), 'utf8')).toContain('Acquire::Retries "5";');
  }, 30_000);

  test('fails closed if apt-get install nodejs installs a non-v22 Node version (e.g. Ubuntu archive fallback)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bootstrap-node-ver-'));
    TEMP_DIRS.push(dir);
    const repo = join(dir, 'repo');
    mkdirSync(join(repo, '.github', 'workflows'), { recursive: true });
    mkdirSync(join(repo, 'scripts', 'ubicloud'), { recursive: true });
    writeFileSync(join(repo, '.github', 'workflows', 'ci.yml'), '          bun-version: 1.4.3\n');
    writeFileSync(join(repo, 'scripts', 'ubicloud', 'apt-mirror.sh'), readFileSync(SCRIPT));
    chmodSync(join(repo, 'scripts', 'ubicloud', 'apt-mirror.sh'), 0o755);

    const nodeScript = startMirror(() => new Response('#!/usr/bin/env bash\nexit 0\n', { status: 200 }));
    const home = join(dir, 'home');
    mkdirSync(join(home, '.bun', 'bin'), { recursive: true });
    writeFileSync(join(home, '.bun', 'bin', 'bun'), '#!/usr/bin/env bash\necho 1.4.3\n');
    chmodSync(join(home, '.bun', 'bin', 'bun'), 0o755);

    const bin = join(dir, 'bin');
    mkdirSync(bin, { recursive: true });
    for (const tool of ['bash', 'cat', 'chmod', 'curl', 'cut', 'date', 'dirname', 'grep', 'head', 'ln', 'mkdir', 'mktemp', 'mv', 'printf', 'pwd', 'python3', 'rm', 'sed', 'sleep', 'tail', 'timeout', 'uname']) {
      const resolved = Bun.which(tool);
      if (resolved) symlinkSync(resolved, join(bin, tool));
    }
    writeFileSync(join(bin, 'jq'), '#!/usr/bin/env bash\necho jq-1.7\n');
    chmodSync(join(bin, 'jq'), 0o755);
    writeFileSync(
      join(bin, 'sudo'),
      [
        '#!/usr/bin/env bash',
        'set -euo pipefail',
        'while [ $# -gt 0 ]; do case $1 in -E) shift ;; *=*) export "$1"; shift ;; *) break ;; esac; done',
        'if [ "$1" = timeout ]; then shift; [ "$1" = -k ] && shift 2; shift; fi',
        'if [ "$1" = apt-get ] && [ "$2" = install ] && [[ "$*" == *" nodejs"* ]]; then',
        '  printf "#!/usr/bin/env bash\necho v18.19.1\n" > ' + JSON.stringify(join(bin, 'node')),
        '  chmod +x ' + JSON.stringify(join(bin, 'node')),
        'fi',
        'exit 0',
        '',
      ].join('\n'),
    );
    chmodSync(join(bin, 'sudo'), 0o755);

    const bootstrapPath = resolveRepoScript('scripts/ubicloud/bootstrap.sh').path;
    const proc = Bun.spawn(['bash', bootstrapPath], {
      cwd: repo,
      stdout: 'pipe',
      stderr: 'pipe',
      env: {
        PATH: bin,
        HOME: home,
        USER: 'tester',
        TMPDIR: dir,
        HE_LANE_FIREWALL: 'off',
        HE_RETRY_BASE_S: '1',
        HE_RETRY_MAX_S: '1',
        HE_APT_TRIES: '1',
        HE_NODESOURCE_SETUP_URL: nodeScript.baseUrl,
      },
    });
    const [status, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
    expect(status).toBe(2);
    expect(stderr).toContain('expected Node 22.x from NodeSource, got v18.19.1');

    // A second invocation on the same VM where v18.19.1 is now already on PATH must still fail closed.
    const rerun = Bun.spawn(['bash', bootstrapPath], {
      cwd: repo,
      stdout: 'pipe',
      stderr: 'pipe',
      env: {
        PATH: bin,
        HOME: home,
        USER: 'tester',
        TMPDIR: dir,
        HE_LANE_FIREWALL: 'off',
        HE_RETRY_BASE_S: '1',
        HE_RETRY_MAX_S: '1',
        HE_APT_TRIES: '1',
        HE_NODESOURCE_SETUP_URL: nodeScript.baseUrl,
      },
    });
    const [status2, stderr2] = await Promise.all([rerun.exited, new Response(rerun.stderr).text()]);
    expect(status2).toBe(2);
    expect(stderr2).toContain('expected Node 22.x from NodeSource, got v18.19.1');
  }, 30_000);
});
