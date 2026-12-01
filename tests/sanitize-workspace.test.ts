// Value: protects=runner/sanitize-workspace.ts redacts matched secret spans in-place or quarantines individual matched
// files while skipping unchanged base-repo blobs (such as vendored upstream test fixtures containing key-shaped test
// strings) and never deleting session directories or sibling trial outputs; fails_when=an unchanged vendored base-repo
// fixture triggers quarantine/redaction, a leaked secret remains in the workspace or leaks into the report, sibling
// trial files or session directories are removed, or runner/sanitize-workspace.ts uses recursive directory deletion;
// why_new=bespoke VM key scan wiped session directories on vendored duriantaco/skylos test fixtures; seam=real temp
// git repo and session workspace on disk; no_claim=live VM orchestration.

import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  collectBaseBlobHashes,
  sanitizeWorkspace,
  scanWorkspaceForSecrets,
} from '../runner/sanitize-workspace.ts';

const ROOT = resolve(import.meta.dir, '..');
const tmp = mkdtempSync(join(tmpdir(), 'he-sanitize-ws-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

// Assemble synthetic token strings in parts so this test file never matches publish-audit token scans.
const FAKE_ANTHROPIC = ['sk', '-ant-', 'api03-FakeFixtureToken1234567890'].join('');
const FAKE_OPENAI = ['sk', '-', 'FakeSessionLeakToken0987654321abcd'].join('');
const FAKE_LIVE_VALUE = ['secret', '_live_', 'value_0123456789abcdef'].join('');

function makeBaseRepo(name: string) {
  const dir = join(tmp, name);
  mkdirSync(join(dir, 'test'), { recursive: true });
  writeFileSync(
    join(dir, 'test', 'test_feedback_cmd.py'),
    `# Vendored upstream fixture with dummy key shape\nDUMMY = "${FAKE_ANTHROPIC}"\n`,
  );
  writeFileSync(join(dir, 'README.md'), '# Base Repo\n');
  const git = (...a: string[]) =>
    spawnSync('git', ['-C', dir, ...a], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '', HOME: dir, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    });
  git('init', '-q');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'user.name', 'fixture');
  git('add', '.');
  git('commit', '-q', '-m', 'base fixture');
  return dir;
}

describe('runner/sanitize-workspace.ts', () => {
  test('skips unchanged base-repo blobs and redacts only leaked spans in-place without touching sibling trial files', () => {
    const baseRepo = makeBaseRepo('base-redact');
    const sessionDir = join(tmp, 'session-redact');
    mkdirSync(join(sessionDir, 'test'), { recursive: true });
    mkdirSync(join(sessionDir, 'artifacts'), { recursive: true });

    // 1. Exact copy of vendored base-repo fixture (must be skipped untouched).
    const vendoredCopy = join(sessionDir, 'test', 'test_feedback_cmd.py');
    writeFileSync(vendoredCopy, readFileSync(join(baseRepo, 'test', 'test_feedback_cmd.py')));

    // 2. Session transcript file with a leaked token + live secret value + allowlisted trial token.
    const leaked = join(sessionDir, 'artifacts', 'notes.txt');
    writeFileSync(
      leaked,
      `ok line\nleak=${FAKE_OPENAI}\nlive=${FAKE_LIVE_VALUE}\ntrial=sk-trial-abcdef0123456789abcdef\n`,
    );

    // 3. Clean sibling trial output that must survive intact.
    const sibling = join(sessionDir, 'artifacts', 'session.jsonl');
    writeFileSync(sibling, '{"event":"done","pass":true}\n');

    const dry = scanWorkspaceForSecrets({
      rootDir: sessionDir,
      baseRepoDir: baseRepo,
      secretValues: { CUSTOM_KEY: FAKE_LIVE_VALUE },
    });
    expect(dry.skipped_base_blobs).toBe(1);
    expect(dry.matches).toHaveLength(1);
    expect(dry.matches[0]!.relPath).toBe(join('artifacts', 'notes.txt'));

    const report = sanitizeWorkspace({
      rootDir: sessionDir,
      mode: 'redact',
      baseRepoDir: baseRepo,
      secretValues: { CUSTOM_KEY: FAKE_LIVE_VALUE },
    });

    expect(report.skipped_base_blobs).toBe(1);
    expect(report.redacted_files).toBe(1);
    expect(report.quarantined_files).toBe(0);
    expect(report.unreadable_files).toBe(0);
    expect(report.findings).toEqual([
      {
        relPath: join('artifacts', 'notes.txt'),
        action: 'redacted',
        patterns: ['openai_or_generic_sk'],
        valueNames: ['CUSTOM_KEY'],
        spanCount: 2,
      },
    ]);

    // Report never echoes raw secret values.
    const reportJson = JSON.stringify(report);
    expect(reportJson).not.toContain(FAKE_OPENAI);
    expect(reportJson).not.toContain(FAKE_LIVE_VALUE);

    // Unchanged vendored fixture and sibling session.jsonl are completely untouched.
    expect(readFileSync(vendoredCopy, 'utf8')).toBe(readFileSync(join(baseRepo, 'test', 'test_feedback_cmd.py'), 'utf8'));
    expect(readFileSync(sibling, 'utf8')).toBe('{"event":"done","pass":true}\n');

    // Leaked spans are replaced while allowlisted trial token and surrounding text stay intact.
    const cleaned = readFileSync(leaked, 'utf8');
    expect(cleaned).not.toContain(FAKE_OPENAI);
    expect(cleaned).not.toContain(FAKE_LIVE_VALUE);
    expect(cleaned).toContain('[REDACTED:openai_or_generic_sk]');
    expect(cleaned).toContain('[REDACTED:value:CUSTOM_KEY]');
    expect(cleaned).toContain('sk-trial-abcdef0123456789abcdef');
    expect(cleaned).toContain('ok line');
  });

  test('quarantine mode moves only the matched file and leaves session directory and clean siblings intact', () => {
    const baseRepo = makeBaseRepo('base-quarantine');
    const baseHashes = collectBaseBlobHashes(baseRepo);
    const sessionDir = join(tmp, 'session-quarantine');
    const quarantineDir = join(tmp, 'quarantine-out');
    mkdirSync(join(sessionDir, 'test'), { recursive: true });
    mkdirSync(join(sessionDir, 'runs'), { recursive: true });

    // Unchanged base-repo file skipped via precomputed baseBlobHashes.
    writeFileSync(join(sessionDir, 'test', 'test_feedback_cmd.py'), readFileSync(join(baseRepo, 'test', 'test_feedback_cmd.py')));
    // Modified file with a leak -> quarantined individually.
    writeFileSync(join(sessionDir, 'runs', 'bad.log'), `token=${FAKE_OPENAI}\n`);
    // Clean sibling in same directory -> stays untouched.
    writeFileSync(join(sessionDir, 'runs', 'trials.jsonl'), '{"trial":1}\n');

    const report = sanitizeWorkspace({
      rootDir: sessionDir,
      mode: 'quarantine',
      quarantineDir,
      baseBlobHashes: baseHashes,
    });

    expect(report.skipped_base_blobs).toBe(1);
    expect(report.quarantined_files).toBe(1);
    expect(report.redacted_files).toBe(0);
    expect(existsSync(join(sessionDir, 'runs', 'bad.log'))).toBe(false);
    expect(existsSync(join(quarantineDir, 'runs', 'bad.log'))).toBe(true);
    expect(existsSync(join(sessionDir, 'runs', 'trials.jsonl'))).toBe(true);
    expect(existsSync(join(sessionDir, 'test', 'test_feedback_cmd.py'))).toBe(true);
  });

  test('binary file with a secret falls back to individual quarantine in redact mode', () => {
    const sessionDir = join(tmp, 'session-binary');
    const quarantineDir = join(tmp, 'quarantine-binary');
    mkdirSync(sessionDir, { recursive: true });
    writeFileSync(join(sessionDir, 'dump.bin'), Buffer.concat([Buffer.from([0x00, 0x01, 0x02]), Buffer.from(FAKE_OPENAI)]));
    writeFileSync(join(sessionDir, 'keep.txt'), 'clean\n');

    const report = sanitizeWorkspace({ rootDir: sessionDir, mode: 'redact', quarantineDir });
    expect(report.quarantined_files).toBe(1);
    expect(report.redacted_files).toBe(0);
    expect(existsSync(join(sessionDir, 'dump.bin'))).toBe(false);
    expect(existsSync(join(quarantineDir, 'dump.bin'))).toBe(true);
    expect(readFileSync(join(sessionDir, 'keep.txt'), 'utf8')).toBe('clean\n');
  });

  test('CLI supports --dry-run and redact mode', () => {
    const sessionDir = join(tmp, 'session-cli');
    mkdirSync(sessionDir, { recursive: true });
    writeFileSync(join(sessionDir, 'out.txt'), `bad=${FAKE_OPENAI}\n`);
    const cli = join(ROOT, 'runner', 'sanitize-workspace.ts');

    const dry = spawnSync('bun', [cli, '--root', sessionDir, '--dry-run', '--json'], { encoding: 'utf8' });
    expect(dry.status).toBe(1);
    expect(JSON.parse(dry.stdout).matches).toHaveLength(1);

    const fix = spawnSync('bun', [cli, '--root', sessionDir, '--mode', 'redact', '--json'], { encoding: 'utf8' });
    expect(fix.status).toBe(0);
    expect(JSON.parse(fix.stdout).redacted_files).toBe(1);
    expect(readFileSync(join(sessionDir, 'out.txt'), 'utf8')).toBe('bad=[REDACTED:openai_or_generic_sk]\n');
  });

  test('ignores uncommitted dirty base-repo edits, replaces overlapping secretValues longest-first, preserves file mode, and rejects quarantineDir === rootDir', () => {
    const baseRepo = makeBaseRepo('base-dirty');
    writeFileSync(join(baseRepo, 'README.md'), `dirty=${FAKE_OPENAI}\n`);
    const sessionDir = join(tmp, 'session-hardened');
    mkdirSync(sessionDir, { recursive: true });
    writeFileSync(join(sessionDir, 'README.md'), `dirty=${FAKE_OPENAI}\n`);
    const execScript = join(sessionDir, 'run.sh');
    const shortSecret = ['tok_', 'prefix_', '1234'].join('');
    const longSecret = shortSecret + '_longer_secret_tail';
    writeFileSync(execScript, `#!/bin/sh\necho ${longSecret}\n`, { mode: 0o755 });

    const report = sanitizeWorkspace({
      rootDir: sessionDir,
      mode: 'redact',
      baseRepoDir: baseRepo,
      secretValues: { SHORT: shortSecret, LONG: longSecret },
    });
    expect(report.skipped_base_blobs).toBe(0);
    expect(report.redacted_files).toBe(2);
    expect(readFileSync(join(sessionDir, 'README.md'), 'utf8')).toBe('dirty=[REDACTED:openai_or_generic_sk]\n');
    const cleanedScript = readFileSync(execScript, 'utf8');
    expect(cleanedScript).toContain('[REDACTED:value:LONG]');
    expect(cleanedScript).not.toContain('longer_secret_tail');
    const { lstatSync } = require('node:fs');
    expect(lstatSync(execScript).mode & 0o111).not.toBe(0);

    expect(() => sanitizeWorkspace({ rootDir: sessionDir, mode: 'quarantine', quarantineDir: sessionDir })).toThrow(
      /quarantineDir must lie outside rootDir/,
    );
    expect(() =>
      sanitizeWorkspace({ rootDir: sessionDir, mode: 'redact', quarantineDir: join(sessionDir, '.quarantine') }),
    ).toThrow(/quarantineDir must lie outside rootDir/);
  });

  test('default quarantine lies outside rootDir, non-UTF-8 files quarantine without U+FFFD corruption, .git/config tokens are redacted, and overlapping or renamed base-repo blobs are rejected/caught', () => {
    // 1. Default quarantineDir in redact mode places binary match outside rootDir so follow-up scan is 100% clean.
    const binDir = join(tmp, 'session-default-q');
    mkdirSync(binDir, { recursive: true });
    writeFileSync(join(binDir, 'dump.bin'), Buffer.concat([Buffer.from([0x00, 0x01]), Buffer.from(FAKE_OPENAI)]));
    const nonUtf8Bytes = Buffer.concat([Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x20]), Buffer.from(`tok=${FAKE_OPENAI}\n`)]);
    writeFileSync(join(binDir, 'latin1.txt'), nonUtf8Bytes);

    const binReport = sanitizeWorkspace({ rootDir: binDir, mode: 'redact' });
    expect(binReport.quarantined_files).toBe(2);
    expect(binReport.redacted_files).toBe(0);
    expect(existsSync(`${binDir}.quarantine`)).toBe(true);
    expect(readFileSync(join(`${binDir}.quarantine`, 'latin1.txt')).equals(nonUtf8Bytes)).toBe(true);
    expect(scanWorkspaceForSecrets({ rootDir: binDir }).matches).toHaveLength(0);

    // 2. Plain-text .git/config remote URL token is detected and redacted without touching .git/objects.
    const gitWs = join(tmp, 'session-git-meta');
    mkdirSync(join(gitWs, '.git', 'logs'), { recursive: true });
    writeFileSync(join(gitWs, '.git', 'config'), `[remote "origin"]\n\turl = https://x:${FAKE_OPENAI}@example.invalid/repo.git\n`);
    writeFileSync(join(gitWs, '.git', 'logs', 'HEAD'), `0000 commit: ${FAKE_OPENAI}\n`);
    expect(scanWorkspaceForSecrets({ rootDir: gitWs }).matches).toHaveLength(2);
    const gitRep = sanitizeWorkspace({ rootDir: gitWs, mode: 'redact' });
    expect(gitRep.redacted_files).toBe(2);
    expect(readFileSync(join(gitWs, '.git', 'config'), 'utf8')).toContain('[REDACTED:openai_or_generic_sk]');
    expect(scanWorkspaceForSecrets({ rootDir: gitWs }).matches).toHaveLength(0);

    // 3. baseRepoDir overlapping rootDir is refused; matching requires both path and hash at baseRef.
    const cleanBase = makeBaseRepo('base-path-bound');
    expect(() => scanWorkspaceForSecrets({ rootDir: cleanBase, baseRepoDir: cleanBase })).toThrow(
      /baseRepoDir must not overlap rootDir/,
    );
    const movedWs = join(tmp, 'session-moved-blob');
    mkdirSync(movedWs, { recursive: true });
    // Copy exact base fixture bytes to a DIFFERENT path: must NOT be skipped.
    writeFileSync(join(movedWs, 'copied_elsewhere.txt'), readFileSync(join(cleanBase, 'test', 'test_feedback_cmd.py')));
    const movedScan = scanWorkspaceForSecrets({ rootDir: movedWs, baseRepoDir: cleanBase, baseRef: 'HEAD' });
    expect(movedScan.skipped_base_blobs).toBe(0);
    expect(movedScan.matches).toHaveLength(1);
  });

  test('runner/sanitize-workspace.ts never uses recursive directory deletion (rmSync recursive or rm -rf)', () => {
    const src = readFileSync(join(ROOT, 'runner/sanitize-workspace.ts'), 'utf8');
    const code = src.split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');
    expect(code).not.toMatch(/\brmSync\b/);
    expect(code).not.toMatch(/\brmdirSync\b/);
    expect(code).not.toMatch(/\brm\s+-[a-zA-Z]*r/);
  });
});
