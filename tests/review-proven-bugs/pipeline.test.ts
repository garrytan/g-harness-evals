import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import type { Candidate, LedgerLine, RunResult } from '../../scripts/review-proven-bugs/common.ts';
import { canaryScript, compareVersions, envProblems, needles, parseCanary } from '../../scripts/review-proven-bugs/env-canary.ts';
import { crewUse, makeShards } from '../../scripts/review-proven-bugs/fleet.ts';
import { REVIEW_SKILL, rowProblem, treeProblem, type RepoRow } from '../../scripts/review-proven-bugs/repos.ts';
import { decoyEntries, funnel, funnelMarkdown, recheckVerified, sizeBand, suiteEntries } from '../../scripts/review-proven-bugs/suite.ts';
import { classifyRun, commands, failingIds, fullSuiteCommands, isRunnableTest, judge } from '../../scripts/review-proven-bugs/verify.ts';
import { DECOY_FIX_WORDS, followLines } from '../../scripts/review-proven-bugs/decoys.ts';
import { hunks } from '../../scripts/review-bugs/git.ts';
import { latest, nextAction } from '../../scripts/review-proven-bugs/worker.ts';

const tree = (files: Record<string, string>) => ({ has: (p: string) => p in files, read: (p: string) => files[p] ?? '' });
const run = (kind: RunResult['kind'], ids: string[] = []): RunResult => ({ kind, ids, exit: kind === 'pass' ? 0 : 1 });
const row = (repo: string, lang: RepoRow['lang'], over: Partial<RepoRow> = {}): RepoRow => ({ repo, lang, language: 'Go', licence: 'MIT', stars: 500, disk_kb: 1000, created_at: '2024-01-01T00:00:00Z', pushed_at: '2026-11-20T00:00:00Z', default_branch: 'main', commits_since: 300, ...over });

describe('review-proven-bugs verifier commands', () => {
  test('pick runnable test files per language', () => {
    expect([isRunnableTest('go', 'a/b_test.go'), isRunnableTest('go', 'tests/x.go'), isRunnableTest('python', 'tests/conftest.py'), isRunnableTest('python', 'tests/test_a.py'), isRunnableTest('ts', 'src/a.spec.ts'), isRunnableTest('ts', 'test/util.js')]).toEqual([true, false, false, true, true, true]);
  });
  test('Go runs the named tests in the test packages of one module', () => {
    const c = commands('go', tree({ 'go.mod': '' }), ['pkg/a/a_test.go', 'pkg/a/b_test.go'], ['TestA', 'TestB'], '2026-06-01T00:00:00Z');
    expect(c.test).toBe("cd '.' && go test -count=1 -vet=off -v -run '^(TestA|TestB)$' './pkg/a'");
    expect(c.install).toContain('go mod download');
  });
  test('Rust runs an integration test target of the right package', () => {
    const c = commands('rust', tree({ 'Cargo.lock': '', 'crates/core/Cargo.toml': '[package]\nname = "core-x"\n' }), ['crates/core/tests/last.rs'], ['keeps_last'], 'd');
    expect(c.test).toBe("cd '.' && cargo test --locked -p 'core-x' --test 'last' -- 'keeps_last'");
  });
  test('Python uses the lockfile when there is one, else a date-bounded install', () => {
    const locked = commands('python', tree({ 'pyproject.toml': '', 'uv.lock': '' }), ['tests/test_a.py'], ['test_a'], '2026-06-01T00:00:00Z');
    expect(locked.install).toContain('uv sync --frozen');
    expect(locked.test).toContain("pytest -p no:cacheprovider -rfE -q 'tests/test_a.py' -k 'test_a'");
    expect(commands('python', tree({ 'setup.py': '' }), ['tests/test_a.py'], [], '2026-06-01T00:00:00Z').install).toContain("--exclude-newer '2026-06-01T00:00:00Z'");
  });
  test('TypeScript installs from the root lockfile and runs the package runner', () => {
    const c = commands('ts', tree({ 'pnpm-lock.yaml': '', 'package.json': '{"scripts":{"build":"tsc"}}', 'packages/a/package.json': '{"devDependencies":{"vitest":"1"}}' }), ['packages/a/src/x.test.ts'], ['keeps (order)'], 'd');
    expect(c.install).toContain('pnpm install --frozen-lockfile');
    expect(c.install).toContain('build');
    expect(c.test).toContain("cd 'packages/a' && vitest run --reporter=verbose 'src/x.test.ts' -t 'keeps \\(order\\)'");
  });

  test('TypeScript installs where the lockfile is and runs from a parent runner config', () => {
    const sub = commands('ts', tree({ 'package.json': '{}', 'server/package.json': '{"scripts":{"test":"mocha"}}', 'server/package-lock.json': '' }), ['server/test/a.test.js'], [], 'd');
    expect(sub.install).toContain("cd 'server' && npm ci");
    expect(sub.test).toContain("cd 'server' && mocha 'test/a.test.js'");
    const rooted = commands('ts', tree({ 'pnpm-lock.yaml': '', 'package.json': '{"devDependencies":{"jest":"29"}}', 'jest.config.js': '', 'packages/p/package.json': '{"scripts":{"test":"jest"}}' }), ['packages/p/test/helpers.ts', 'packages/p/src/a.test.ts'], [], 'd');
    expect(rooted.test).toContain("cd '.' && jest --ci 'packages/p/src/a.test.ts' 'packages/p/test/helpers.ts'");
    const script = commands('ts', tree({ 'bun.lock': '', 'package.json': '{"scripts":{"test":"bun test"},"devDependencies":{"vitest":"4"}}' }), ['src/bun/__tests__/x.test.ts'], [], 'd');
    expect(script.test).toContain("cd '.' && bun test 'src/bun/__tests__/x.test.ts'");
  });
});

describe('review-proven-bugs decoys', () => {
  test('follow a PR\'s lines through later commits and report the ones that change them', () => {
    const start = new Map([['a.go', [10, 11, 12]]]);
    const commits = [
      { sha: 'c1', diffs: new Map([['a.go', hunks('@@ -2,0 +3,2 @@')]]) },
      { sha: 'c2', diffs: new Map([['b.go', hunks('@@ -12,1 +12,1 @@')]]) },
      { sha: 'c3', diffs: new Map([['a.go', hunks('@@ -13,1 +13,1 @@')]]) },
      { sha: 'c4', diffs: new Map([['a.go', hunks('@@ -30,1 +30,1 @@')]]) },
    ];
    expect(followLines(start, commits)).toEqual(['c3']);
    expect(['Fix crash', 'fixes #3', 'Refactor parser', 'regression in sort'].map((s) => DECOY_FIX_WORDS.test(s))).toEqual([true, true, false, true]);
  });
  test('full-suite commands run at the repository root', () => {
    expect(fullSuiteCommands('go', tree({ 'go.mod': '' }), 'd')?.test).toBe('go test -count=1 -vet=off ./...');
    expect(fullSuiteCommands('rust', tree({ 'Cargo.toml': '', 'Cargo.lock': '' }), 'd')?.test).toBe('cargo test --workspace --locked');
    expect(fullSuiteCommands('python', tree({ 'pyproject.toml': '' }), 'd')?.test).toEndWith('-m pytest -p no:cacheprovider -rfE -q');
    expect(fullSuiteCommands('ts', tree({ 'package.json': '{"scripts":{"test":"vitest run"}}', 'pnpm-lock.yaml': '' }), 'd')?.test).toEndWith('pnpm test');
    expect(fullSuiteCommands('ts', tree({ 'package.json': '{"scripts":{"test":"echo \\"Error: no test specified\\""}}' }), 'd')).toBeNull();
  });
});

describe('review-proven-bugs run classification', () => {
  test('read failing test ids', () => {
    expect(failingIds('go', '=== RUN TestA\n--- FAIL: TestA (0.00s)\n    --- FAIL: TestA/sub (0.00s)\nFAIL')).toEqual(['TestA', 'TestA/sub']);
    expect(failingIds('rust', 'test a::b ... FAILED\ntest a::c ... ok\n')).toEqual(['a::b']);
    expect(failingIds('python', 'FAILED tests/test_a.py::test_x - AssertionError: 1\nFAILED tests/test_a.py::test_y\n')).toEqual(['tests/test_a.py::test_x', 'tests/test_a.py::test_y']);
    expect(failingIds('ts', ' FAIL  src/a.test.ts > list > keeps order\n  ● list › drops\n  ● Test suite failed to run\n(fail) bun case [1.2ms]\n')).toEqual(['bun case', 'list › drops', 'src/a.test.ts > list > keeps order']);
  });
  test('tell a test failure from a build error, a pass and no tests', () => {
    expect(classifyRun('go', 1, '--- FAIL: TestA (0.00s)\nFAIL\tx\t0.1s').kind).toBe('fail');
    expect(classifyRun('go', 1, 'FAIL\tx [build failed]').kind).toBe('build');
    expect(classifyRun('go', 0, 'testing: warning: no tests to run\nok\tx\t0.1s').kind).toBe('none');
    expect(classifyRun('go', 0, '--- PASS: TestA\nok\tx\t0.1s').kind).toBe('pass');
    expect(classifyRun('rust', 101, 'error[E0425]: cannot find value').kind).toBe('build');
    expect(classifyRun('rust', 0, 'test result: ok. 2 passed; 0 failed').kind).toBe('pass');
    expect(classifyRun('python', 1, 'FAILED t.py::test_a - x\n1 failed').kind).toBe('fail');
    expect(classifyRun('python', 2, 'ERROR collecting t.py').kind).toBe('build');
    expect(classifyRun('python', 1, "FAILED t.py::test_a - ImportError: cannot import name 'X' from 'p'\n1 failed").kind).toBe('build');
    expect(classifyRun('ts', 1, ' FAIL  a.test.ts > x\nTypeError: parse is not a function\n Tests  1 failed').kind).toBe('build');
    expect(classifyRun('python', 5, 'no tests ran').kind).toBe('none');
    expect(classifyRun('ts', 1, ' FAIL  a.test.ts > x\n Tests  1 failed | 2 passed').kind).toBe('fail');
    expect(classifyRun('ts', 1, "Error: Cannot find module './x'").kind).toBe('build');
    expect(classifyRun('ts', 0, ' Tests  3 passed (3)').kind).toBe('pass');
    expect(classifyRun('ts', 124, '').kind).toBe('timeout');
    const nodeSpec = '✔ keeps (1.2ms)\n✖ search rejects (587.5ms)\n  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal\nℹ tests 2\nℹ pass 1\nℹ fail 1\n\n✖ failing tests:\n\ntest at t.mjs:1:1\n✖ search rejects (587.5ms)\n';
    expect(failingIds('ts', nodeSpec)).toEqual(['search rejects']);
    expect(classifyRun('ts', 1, nodeSpec).kind).toBe('fail');
    expect(classifyRun('ts', 1, "✖ tests/a.test.mjs (20ms)\n  Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'x' imported from /src/tests/a.test.mjs\nℹ fail 1\n").kind).toBe('build');
    expect(classifyRun('ts', 1, ' RUN  v4.1.12 /src/ghost\nNo test files found, exiting with code 1\n').kind).toBe('none');
    expect(classifyRun('ts', 0, 'ℹ tests 3\nℹ pass 3\nℹ fail 0\n').kind).toBe('pass');
  });
  test('judge three runs per phase', () => {
    const f = run('fail', ['T']), p = run('pass'), b = run('build');
    expect(judge([f, f, f], [p, p, p], [p, p, p])).toEqual({ ok: true, base: 'passes', ids: ['T'] });
    expect(judge([f, f, f], [p, p, p], [b])).toEqual({ ok: true, base: 'new-in-pr', ids: ['T'] });
    expect(judge([p], [], [])).toMatchObject({ code: 'NO_REPRO' });
    expect(judge([b], [], [])).toMatchObject({ code: 'BUILD_FAIL' });
    expect(judge([f, f, run('fail', ['U'])], [], [])).toMatchObject({ code: 'FLAKY' });
    expect(judge([f, f, f], [f], [])).toMatchObject({ code: 'FIX_FAILS' });
    expect(judge([f, f, f], [p, p, p], [f])).toMatchObject({ code: 'BASE_FAILS' });
    expect(judge([f, f, f], [p, p, p], [p, b])).toMatchObject({ code: 'FLAKY' });
  });
});

describe('review-proven-bugs environment canary', () => {
  test('choose specific fix lines the head lacks', () => {
    const head = 'const existing = computeTheThing(a, b);\n';
    expect(needles([{ path: 'a.ts', line: '  const existing = computeTheThing(a, b);' }, { path: 'a.ts', line: '  return items.slice(items.length - 1, items.length);' }, { path: 'a.ts', line: '  }' }, { path: 'a.ts', line: '  // a long comment line about the fix here' }, { path: 'a.ts', line: "import { somethingLong, another } from './module';" }], () => head)).toEqual(['return items.slice(items.length - 1, items.length);']);
  });
  test('the canary script is valid bash for every language', () => {
    for (const lang of ['go', 'rust', 'python', 'ts'] as const) expect(spawnSync('bash', ['-n'], { input: canaryScript(lang, '/src/.rpb-venv'), env: { PATH: '/usr/bin:/bin' } }).status).toBe(0);
  });
  test('read the canary output and judge leaks', () => {
    const r = parseCanary('DIR /a\nDIR /b\nHIT 3 /b/x.py\nHIT 1 /b/y.py\nSELF mypkg 2.0.0 /b/mypkg-2.0.0.dist-info\nCANARY-DONE\n');
    expect(r).toEqual({ dirs: 2, hits: [{ count: 3, path: '/b/x.py' }, { count: 1, path: '/b/y.py' }], self: [{ name: 'mypkg', version: '2.0.0', path: '/b/mypkg-2.0.0.dist-info' }], done: true });
    expect(envProblems('python', r, { mypkg: '1.5.0' }, 10, () => null)).toEqual(['3 fix lines are installed in /b/x.py', "own package mypkg@2.0.0 is newer than the head's 1.5.0"]);
    expect(envProblems('python', { ...r, hits: [{ count: 1, path: '/b/y.py' }] }, { mypkg: '2.0.0' }, 10, () => null)).toEqual([]);
    expect(envProblems('python', { ...r, hits: [{ count: 1, path: '/b/y.py' }], self: [] }, {}, 1, () => null)).toEqual(['1 fix lines are installed in /b/y.py']);
    expect(envProblems('go', { dirs: 1, hits: [], self: [{ name: 'example.com/x/sub', version: 'v0.0.0-20260101-abcdefabcdef', path: '/m' }], done: true }, {}, 0, () => false)).toEqual(["own module example.com/x/sub@v0.0.0-20260101-abcdefabcdef is not in the head's history"]);
    expect(envProblems('ts', { dirs: 0, hits: [], self: [], done: false }, {}, 0, () => null)).toEqual(['the canary did not finish']);
  });
  test('compare versions', () => {
    expect([compareVersions('v1.10.0', '1.9.9'), compareVersions('2.0', '2.0.0'), compareVersions('1.0.0-rc1', '1.0.1'), compareVersions('dev', '1.0')]).toEqual([1, 0, -1, null]);
  });
});

describe('review-proven-bugs repository selection', () => {
  test('filter search rows', () => {
    const ex = new Set(['django/django']);
    expect(rowProblem(row('a/b', 'go'), ex)).toBeNull();
    expect(rowProblem(row('garrytan/x', 'go'), ex)).toBe('excluded owner');
    expect(rowProblem(row('Django/Django', 'python'), ex)).toContain('excluded');
    expect(rowProblem(row('a/b', 'go', { licence: 'NOASSERTION' }), ex)).toBe('NO_LICENCE NOASSERTION');
    expect(rowProblem(row('a/b', 'go', { commits_since: 20 }), ex)).toContain('commits');
  });
  test('refuse repositories that ship a review skill or name gstack', () => {
    expect(['.claude/commands/review.md', '.claude/skills/code-review/SKILL.md', '.codex/prompts/review-pr.md', '.github/prompts/review.prompt.md', 'docs/review.md', '.claude/commands/test.md', '.github/workflows/claude-code-review.yml'].map((p) => REVIEW_SKILL.test(p))).toEqual([true, true, true, true, false, false, false]);
    const tests = Array.from({ length: 25 }, (_, i) => 'pkg/x' + i + '_test.go');
    expect(treeProblem('go', [...tests, 'go.mod', 'go.sum'], () => '')).toBeNull();
    expect(treeProblem('go', [...tests, 'go.mod'], () => '')).toBe('no go.sum');
    expect(treeProblem('go', [...tests, 'go.sum', 'AGENTS.md'], () => 'use gstack')).toBe('names gstack in AGENTS.md');
    expect(treeProblem('ts', [...tests.map((t) => t.replace('_test.go', '.test.ts')), 'package-lock.json', 'package.json'], () => '{"devDependencies":{"jest":"1"}}')).toBeNull();
  });
  test('read the crew\'s vCPU use', () => {
    expect(crewUse('OWNER           VMS  VCPUS\nharn199           9    144\nharn203           1     16  (you)\ngeva540           1      2\ntotal            11    162\n')).toEqual({ crew: 160, mine: 16 });
    expect(crewUse('error')).toBeNull();
  });
  test('deal shards across languages', () => {
    const repos = ['go', 'go', 'rust', 'python', 'ts', 'ts'].map((l, i) => row('o/r' + i, l as RepoRow['lang']));
    const s = makeShards(repos, 2, 'x');
    expect(s.map((g) => g.length)).toEqual([3, 3]);
    expect(new Set(s.flat().map((r) => r.repo)).size).toBe(6);
  });
});

const cand = (repo: string, pr: number, fix: string): Candidate => ({
  id: repo + '#' + pr + ':' + fix, repo, lang: 'go', licence: 'MIT', pr, pr_title: 't', merge_commit: 'm', merged_at: '2026-07-01', head: 'h', base: 'b', author: 'a', diff: { lines: 10, files: 1 },
  fix: { sha: fix, parent: 'p', pr: 9, date: '2026-08-02', subject: 'fix', tests: ['a_test.go'], test_names: ['TestA'], code_files: ['a.go'] }, location: [{ path: 'a.go', ranges: [[1, 1]] }], stratum: 'modification', blame: { lines: 1, to_pr: 1, other_prs: [] },
});
const verified = (c: Candidate): LedgerLine => ({ at: 't', repo: c.repo, fix: c.fix.sha, stage: 'verified', candidate: c, verified: { test_mode: 'patch', fix_mode: 'hunks', base: 'passes', failure: { ids: ['TestA'], signature: 's' }, install: 'go', env: { scanned: 1, needles: 0, hits: [], self: [] }, log_sha256: 'l' } });

describe('review-proven-bugs worker and suite', () => {
  test('decide the next step for a candidate', () => {
    const s = { verified: 0, prs: new Set<number>(), attempts: 0, maxAttempts: 16, outOfTime: false };
    expect(nextAction(cand('o/r', 1, 'f'), s)).toBe('verify');
    expect(nextAction(cand('o/r', 1, 'f'), { ...s, verified: 4 })).toBe('PER_REPO_CAP');
    expect(nextAction(cand('o/r', 1, 'f'), { ...s, prs: new Set([1]) })).toBe('DUP_PR');
    expect(nextAction(cand('o/r', 1, 'f'), { ...s, attempts: 16 })).toBe('NOT_TRIED');
    expect(nextAction(cand('o/r', 1, 'f'), { ...s, outcomes: ['BUILD_FAIL', 'BUILD_FAIL', 'BUILD_FAIL', 'BUILD_FAIL', 'BUILD_FAIL'] })).toBe('BUILD_SKIP');
    expect(nextAction(cand('o/r', 1, 'f'), { ...s, outcomes: ['BUILD_FAIL', 'BUILD_FAIL', 'NO_REPRO', 'BUILD_FAIL', 'BUILD_FAIL', 'BUILD_FAIL'] })).toBe('verify');
    expect(nextAction(cand('o/r', 1, 'f'), { ...s, attempts: 16, verified: 1 })).toBe('verify');
  });
  test('keep the latest ledger line per fix, one unit per PR and four per repository', () => {
    const lines: LedgerLine[] = [{ at: 't', repo: 'o/r', fix: 'f1', stage: 'mined', candidate: cand('o/r', 1, 'f1') }, verified(cand('o/r', 1, 'f1'))];
    expect([...latest(lines).values()].map((l) => l.stage)).toEqual(['verified']);
    const many = [1, 1, 2, 3, 4, 5].map((pr, i) => verified(cand('o/r', pr, 'f' + i)));
    expect(suiteEntries(many).map((e) => e.pr)).toEqual([1, 2, 3, 4]);
  });
  test('recheck a verified unit whose head runs failed only on a changed signature', () => {
    const c = { ...cand('o/r', 1, 'f1'), lang: 'python' as const };
    const run = (n: number, reasons: string[]) => 'head run' + n + ' 1\n' + reasons.map((r, i) => 'FAILED tests/t.py::test_' + i + ' - ' + r).join('\n');
    const sig = ['TypeError: probe() takes 0 positional arguments but 1 was g', 'TypeError: Facts.__init__() takes from 2 to 4 positional arguments but 5 were given'];
    const log = ['head install 0\n', run(1, sig), run(2, sig), run(3, sig), 'fixed run1 0\n2 passed'].join('\n----\n');
    expect(recheckVerified(verified(c), log)).toMatchObject({ stage: 'dropped', code: 'BUILD_FAIL', pr: 1 });
    const mixed = [1, 2, 3].map((n) => run(n, [...sig, "AssertionError: assert 'a' == 'b'"])).join('\n----\n');
    expect(recheckVerified(verified(c), mixed).stage).toBe('verified');
    expect(recheckVerified(verified(c), null).stage).toBe('verified');
  });
  test('match decoys to the bug PRs\' size band', () => {
    expect(sizeBand([10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110])).toEqual([20, 100]);
    expect(sizeBand([])).toBeNull();
    const d = (pr: number, lines: number) => ({ at: 't', repo: 'o/r', pr, stage: 'decoy-verified' as const, decoy: { id: 'o/r#' + pr, repo: 'o/r', lang: 'go' as const, licence: 'MIT', pr, pr_title: 't', merge_commit: 'm', merged_at: 'x', head: 'h', base: 'b', author: 'a', diff: { lines, files: 1 }, lookout: { until: 'u', commits_touching: 0, lines_followed: 1 } }, suite: { command: 'go test ./...', install: 'go', runs: ['pass', 'pass', 'pass'], log_sha256: 'l' } });
    expect(decoyEntries([d(1, 50), d(1, 50), d(2, 500)], [20, 100]).map((e) => [e.pr, e.in_band])).toEqual([[1, true], [2, false]]);
  });
  test('count the funnel per language', () => {
    const lines: LedgerLine[] = [verified(cand('o/r', 1, 'f1')), { at: 't', repo: 'o/r', fix: 'f2', stage: 'dropped', code: 'NO_REPRO', detail: '' }];
    const f = funnel(lines, () => 'go', [{ repo: 'o/r', scanned: 10, candidates: 2 }]);
    expect(f.go).toEqual({ repos_mined: 1, 'commits_since_2026-08-01': 10, candidate_fixes: 2, verified: 1, NO_REPRO: 1 });
    expect(funnelMarkdown(f)).toContain('| NO_REPRO | 1 | 1 |');
  });
});
