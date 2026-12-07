import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  collectTeardownData,
  GENERATED_BANNER,
  renderTeardownsMarkdown,
  runCli,
} from '../scripts/anatomy/build-teardown.ts';

const REPO_ROOT = resolve(import.meta.dir, '..');
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('scripts/anatomy/build-teardown.ts', () => {
  test('mines all 7 tested harnesses with exact first-request metrics from committed files', () => {
    const data = collectTeardownData(REPO_ROOT);
    expect(data.sources.length).toBeGreaterThanOrEqual(40);

    const byHarness = new Map(data.firstRequest.map((r) => [r.harness, r]));
    expect([...byHarness.keys()]).toEqual([
      'Pi',
      'Gemini CLI',
      'Codex',
      'QM',
      'OpenClaw',
      'Claude Code',
      'Hermes Agent',
    ]);

    expect(byHarness.get('Pi')).toMatchObject({ totalTokens: 2203, systemTokens: 542, toolTokens: 747, directTools: 4 });
    expect(byHarness.get('Gemini CLI')).toMatchObject({ totalTokens: 10974, systemTokens: 6150, toolTokens: 3564, directTools: 13 });
    expect(byHarness.get('Codex')).toMatchObject({ totalTokens: 12900, systemTokens: 5494, toolTokens: 5896, directTools: 11 });
    expect(byHarness.get('QM')).toMatchObject({ totalTokens: 13408, systemTokens: 3873, toolTokens: 8327, directTools: 15 });
    expect(byHarness.get('OpenClaw')).toMatchObject({ totalTokens: 18356, systemTokens: 10288, toolTokens: 6815, directTools: 14 });
    expect(byHarness.get('Claude Code')).toMatchObject({ totalTokens: 18416, systemTokens: 2910, toolTokens: 10780, directTools: 12 });
    expect(byHarness.get('Hermes Agent')).toMatchObject({ totalTokens: 20613, systemTokens: 4422, toolTokens: 15040, directTools: 24 });
    expect(byHarness.get('Hermes Agent')?.sideTraffic).toContain('24 model-discovery probes');
  });

  test('renders deterministically and matches committed docs/harness-anatomy/teardowns.md', () => {
    const a = renderTeardownsMarkdown(collectTeardownData(REPO_ROOT));
    const b = renderTeardownsMarkdown(collectTeardownData(REPO_ROOT));
    expect(a).toBe(b);
    expect(a.startsWith(GENERATED_BANNER)).toBe(true);

    const check = runCli(['--check', '--root', REPO_ROOT]);
    expect(check.ok).toBe(true);
    expect(check.message).toContain('teardowns: ok');
  });

  test('--check detects missing and drifted outputs and passes after generation', () => {
    const dir = mkdtempSync(join(tmpdir(), 'teardown-builder-'));
    tempDirs.push(dir);
    const outPath = join(dir, 'teardowns.md');

    const missing = runCli(['--check', '--root', REPO_ROOT, '--out', outPath]);
    expect(missing.ok).toBe(false);
    expect(missing.message).toContain('missing');

    const wrote = runCli(['--root', REPO_ROOT, '--out', outPath]);
    expect(wrote.ok).toBe(true);

    const okCheck = runCli(['--check', '--root', REPO_ROOT, '--out', outPath]);
    expect(okCheck.ok).toBe(true);

    writeFileSync(outPath, readFileSync(outPath, 'utf8') + '\ndrift\n');
    const drifted = runCli(['--check', '--root', REPO_ROOT, '--out', outPath]);
    expect(drifted.ok).toBe(false);
    expect(drifted.message).toContain('out of date');
  });

  test('fails closed on missing dataset files and invalid CLI flags', () => {
    const emptyDir = mkdtempSync(join(tmpdir(), 'teardown-empty-'));
    tempDirs.push(emptyDir);
    expect(() => collectTeardownData(emptyDir)).toThrow(/missing required dataset file/);
    expect(() => runCli(['--bogus-flag'])).toThrow(/unknown flag/);
    expect(() => runCli(['--root'])).toThrow(/--root requires a path/);
    expect(() => runCli(['--out'])).toThrow(/--out requires a path/);
  });

  test('marks unmeasured billing splits explicitly and enforces public-safety & plain-English rules', () => {
    const md = readFileSync(join(REPO_ROOT, 'docs/harness-anatomy/teardowns.md'), 'utf8');
    expect(md).toContain('| Pi | Opus 5.5 / GPT-6.1 Sol | not measured |');
    expect(md).toContain('| Gemini CLI | Gemini 4 Carbon | not measured |');

    const docs = [
      'docs/harness-anatomy/teardowns.md',
      'docs/harness-anatomy/ideal-harness.md',
      'docs/harness-anatomy/pi.md',
      'docs/harness-anatomy/gemini-cli.md',
    ];
    for (const rel of docs) {
      const text = readFileSync(join(REPO_ROOT, rel), 'utf8');
      expect(text).not.toContain('\u2014');
      expect(text).not.toMatch(/\b(HARN|GST|GSTA|GBRA|CAPY)-\d+\b/);
      expect(text).not.toMatch(/\bjam_[A-Za-z0-9]+\b/);
      expect(text).not.toMatch(/\bmachine_[A-Za-z0-9]+\b/);
      expect(text).not.toMatch(/\bCaptain\b/);
      expect(text).not.toContain('Spend (internal)');
    }
  });
});
