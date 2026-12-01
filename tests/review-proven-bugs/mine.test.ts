import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { GIT_ENV, hunks } from '../../scripts/review-bugs/git.ts';
import { FIX_WORDS, isBot, mapLine, seededOrder, toRanges } from '../../scripts/review-proven-bugs/common.ts';
import { enclosingTests, fixTargets, isTestMaterial, isTrivialLine, mainCommits, parseBlame, pickPr, prOfSubject, traceFix } from '../../scripts/review-proven-bugs/mine.ts';

/** A repository whose main gets a feature PR (a merge commit, #1) that slips in a bug, then a fix commit (#2) with a test. */
function fixture() {
  const dir = join(mkdtempSync(join(tmpdir(), 'rpb-mine-')), 'src');
  mkdirSync(dir, { recursive: true });
  const g = (date: string, ...a: string[]) => {
    const r = spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8', env: { ...GIT_ENV, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
    if (r.status !== 0) throw new Error('git ' + a.join(' ') + ': ' + r.stderr);
    return r.stdout.trim();
  };
  const put = (p: string, s: string) => { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), s); };
  const lines = (n: number, f: (i: number) => string) => Array.from({ length: n }, (_, i) => f(i + 1)).join('\n') + '\n';
  g('2026-05-01T00:00:00Z', 'init', '-q', '-b', 'main');
  g('2026-05-01T00:00:00Z', 'config', 'user.email', 'dev@example.com');
  g('2026-05-01T00:00:00Z', 'config', 'user.name', 'dev');
  put('pkg/list.go', lines(20, (i) => 'var v' + i + ' = ' + i));
  put('pkg/list_test.go', 'package pkg\n');
  g('2026-05-01T00:00:00Z', 'add', '-A');
  g('2026-05-01T00:00:00Z', 'commit', '-q', '-m', 'base');
  const base = g('2026-05-01T00:00:00Z', 'rev-parse', 'HEAD');
  g('2026-06-01T00:00:00Z', 'checkout', '-q', '-b', 'feature');
  put('pkg/list.go', lines(20, (i) => 'var v' + i + ' = ' + i) + 'func Last(xs []int) []int { return xs[:len(xs)-1] }\n');
  g('2026-06-01T00:00:00Z', 'add', '-A');
  g('2026-06-01T00:00:00Z', 'commit', '-q', '-m', 'Add Last');
  const head = g('2026-06-01T00:00:00Z', 'rev-parse', 'HEAD');
  g('2026-06-02T00:00:00Z', 'checkout', '-q', 'main');
  g('2026-06-02T00:00:00Z', 'merge', '-q', '--no-ff', '-m', 'Merge pull request #1 from dev/feature', 'feature');
  put('pkg/list.go', lines(20, (i) => 'var v' + i + ' = ' + i) + 'func Last(xs []int) []int { return xs[len(xs)-1:] }\n');
  put('pkg/list_test.go', 'package pkg\n\nfunc TestLast(t *testing.T) {\n\tif Last([]int{1, 2})[0] != 2 { t.Fatal() }\n}\n');
  g('2026-08-10T00:00:00Z', 'add', '-A');
  g('2026-08-10T00:00:00Z', 'commit', '-q', '-m', 'Fix Last returning the wrong slice (#2)');
  return { dir, base, head, fix: g('2026-08-10T00:00:00Z', 'rev-parse', 'HEAD') };
}

describe('review-proven-bugs line arithmetic', () => {
  test('map an old line through a zero-context diff', () => {
    const hs = hunks('@@ -5,0 +6,2 @@\n@@ -10,2 +12,1 @@\n@@ -20,1 +20,0 @@');
    expect([3, 5, 6, 9, 10, 11, 12, 19, 20, 21].map((n) => mapLine(hs, n))).toEqual([3, 5, 8, 11, null, null, 13, 20, null, 21]);
  });
  test('merge lines into ranges', () => expect(toRanges([5, 3, 4, 9, 9, 1])).toEqual([[1, 1], [3, 5], [9, 9]]));
  test('know bots and fix words', () => {
    expect(['dependabot[bot]', 'renovate', 'github-actions[bot]@users.noreply.github.com', 'Jane Dev'].map(isBot)).toEqual([true, true, true, false]);
    expect(['fix: off by one', 'Fixes #12', 'Add feature', 'Handle crash on empty input', 'refactor'].map((s) => FIX_WORDS.test(s))).toEqual([true, true, false, true, false]);
  });
  test('seeded order is stable and depends on the seed', () => {
    const xs = ['a', 'b', 'c', 'd', 'e'];
    expect(seededOrder(xs, (x) => x, 's')).toEqual(seededOrder([...xs].reverse(), (x) => x, 's'));
    expect(seededOrder(xs, (x) => x, 's').join('')).not.toBe(seededOrder(xs, (x) => x, 't').join(''));
  });
});

describe('review-proven-bugs miner', () => {
  test('read PR numbers from default-branch subjects', () => {
    expect(['Fix x (#123)', 'Merge pull request #45 from a/b', 'Auto merge of #7 - a:b', 'Merge #9', 'no pr'].map(prOfSubject)).toEqual([123, 45, 7, 9, null]);
  });
  test('target changed lines and insertion anchors', () => {
    expect(fixTargets(hunks('@@ -3,2 +3,2 @@\n@@ -10,0 +11,3 @@\n@@ -40,0 +44,1 @@'), 40)).toEqual({ mod: [3, 4], anchor: [10, 11, 40] });
  });
  test('parse line-porcelain blame', () => {
    const sha = 'a'.repeat(40);
    expect(parseBlame(sha + ' 7 12 1\nauthor x\nboundary\nfilename src/a.go\n\tcode\n' + sha + ' 8 13\nauthor x\nfilename src/a.go\n\tmore\n')).toEqual([
      { sha, origLine: 7, finalLine: 12, origPath: 'src/a.go', boundary: true }, { sha, origLine: 8, finalLine: 13, origPath: 'src/a.go', boundary: false },
    ]);
  });
  test('pick the PR with the most changed lines, then anchors, then the newest', () => {
    expect(pickPr(new Map([[1, { mod: 2, anchor: 0, date: '2026-07-01' }], [2, { mod: 3, anchor: 0, date: '2026-06-01' }]]))).toBe(2);
    expect(pickPr(new Map([[1, { mod: 1, anchor: 2, date: '2026-07-01' }], [2, { mod: 1, anchor: 1, date: '2026-08-01' }]]))).toBe(1);
    expect(pickPr(new Map([[1, { mod: 1, anchor: 1, date: '2026-07-01' }], [2, { mod: 1, anchor: 1, date: '2026-08-01' }]]))).toBe(2);
    expect(pickPr(new Map())).toBeNull();
  });
  test('tell trivial lines and test material apart', () => {
    expect(['  }', '', '\treturn', ')', 'return nil', 'x := 1'].map(isTrivialLine)).toEqual([true, true, true, true, false, false]);
    expect(['pkg/a_test.go', 'src/__snapshots__/a.test.ts.snap', 'tests/fixtures/x.json', 'src/a.go'].map(isTestMaterial)).toEqual([true, true, true, false]);
  });
  test('find the tests enclosing changed lines', () => {
    expect(enclosingTests('go', 'package p\nfunc TestA(t *testing.T) {\n\tx := 1\n}\nfunc helper() {\n}\n', [3, 6])).toEqual(['TestA']);
    expect(enclosingTests('python', 'class T:\n    def test_one(self):\n        assert f()\n', [3])).toEqual(['test_one']);
    expect(enclosingTests('ts', "describe('d', () => {\n  it('keeps order', () => {\n    expect(1).toBe(1);\n  });\n});\n", [3])).toEqual(['keeps order']);
  });
  test('trace a fix back to the PR that introduced its bug', async () => {
    const fx = fixture();
    const main = mainCommits(fx.dir, '2026-01-01');
    const fix = main.get(fx.fix)!;
    const o = await traceFix(fx.dir, main, { repo: 'o/r', lang: 'go', licence: 'MIT' }, fix);
    expect(o && 'candidate' in o).toBe(true);
    const c = (o as { candidate: import('../../scripts/review-proven-bugs/common.ts').Candidate }).candidate;
    expect({ pr: c.pr, head: c.head, base: c.base, stratum: c.stratum, location: c.location, tests: c.fix.tests, names: c.fix.test_names, fixPr: c.fix.pr }).toEqual({ pr: 1, head: fx.head, base: fx.base, stratum: 'modification', location: [{ path: 'pkg/list.go', ranges: [[21, 21]] }], tests: ['pkg/list_test.go'], names: ['TestLast'], fixPr: 2 });
  });
  test('drop a commit whose message names no fix', async () => {
    const fx = fixture();
    const main = mainCommits(fx.dir, '2026-01-01');
    const fix = { ...main.get(fx.fix)!, subject: 'Change Last', body: '' };
    expect(await traceFix(fx.dir, main, { repo: 'o/r', lang: 'go', licence: 'MIT' }, fix)).toEqual({ code: 'NOT_FIX', detail: 'the commit message names no fix' });
  });
});
