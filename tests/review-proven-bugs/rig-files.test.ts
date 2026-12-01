// review-proven-bugs: the rig's data files are what the preregistration pins, keyless.
import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..', '..');
const read = (p: string) => readFileSync(join(ROOT, p));
const sha = (p: string) => createHash('sha256').update(read(p)).digest('hex');
const PREREG = read('docs/benchmarks/2026-12-review-proven-bugs/PREREGISTRATION.md').toString();

describe('rig data files', () => {
  test('the told line is byte-identical to review-real-bugs and its sha256 is the one the plan pins', () => {
    expect(sha('scripts/review-proven-bugs/rig/told-review.txt')).toBe(sha('docs/benchmarks/2026-11-review-real-bugs/rig/told-review.txt'));
    expect(PREREG).toContain(sha('scripts/review-proven-bugs/rig/told-review.txt'));
  });

  test('the findings-list suffix is the one the plan pins', () => {
    expect(PREREG).toContain(sha('scripts/review-proven-bugs/rig/findings-suffix.txt'));
  });

  test('the reader map names the pinned gstack commit', () => {
    const m = JSON.parse(read('scripts/review-proven-bugs/rig/reader-map-gstack-72eb8c3b.json').toString());
    expect(m.gstack.sha).toBe('72eb8c3bb551ef44829173d2a48682c998e66b4e');
    expect(PREREG).toContain(m.gstack.sha);
  });

  test('the excluded-repos list parses and names the SWE-bench family', () => {
    const x = JSON.parse(read('scripts/review-proven-bugs/excluded-repos.json').toString());
    expect(x['SWE-bench'].repos.length).toBeGreaterThan(0);
  });

  test('the SWE-bench family script compiles', () => {
    const r = spawnSync('python3', ['-c', 'import ast,sys; ast.parse(open(sys.argv[1]).read())', join(ROOT, 'scripts/review-proven-bugs/swe-family.py')], { encoding: 'utf8' });
    expect(r.status).toBe(0);
  });

  test('the pilot worker loads', async () => {
    await import(join(ROOT, 'scripts/review-proven-bugs/rig/pilot-worker.ts'));
  });
});
