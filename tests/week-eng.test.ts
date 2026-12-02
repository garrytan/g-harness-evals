// Week-eng task builder (internal-task, always-on-engineer-2026-12): the grader (scripts/week-eng/week-grade.py) on a
// synthetic repository, the oracle's list rules (oracle_check.py), the history folder's as-of and redaction helpers
// (history-folder.py) and the miner's window scan (mine.py). Keyless: no network, no Docker, no API call.
import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPTS = join(import.meta.dir, '..', 'scripts', 'week-eng');
const env = (extra: Record<string, string> = {}) => ({ PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: tmpdir(), ...extra });
const py = (code: string, extra: Record<string, string> = {}) => {
  const r = spawnSync('python3', ['-c', code], { env: env({ PYTHONPATH: SCRIPTS, ...extra }), encoding: 'utf8', timeout: 60000 });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
};

const SUITE = [
  'import importlib.util, json, sys, pathlib',
  'out = pathlib.Path(sys.argv[1]); res = {}',
  'for f in sorted(pathlib.Path("tests").glob("test_*.py")):',
  '    spec = importlib.util.spec_from_file_location(f.stem, f); m = importlib.util.module_from_spec(spec)',
  '    try:',
  '        sys.path.insert(0, "."); spec.loader.exec_module(m)',
  '    except Exception:',
  '        continue',
  '    for name in [n for n in dir(m) if n.startswith("test_")]:',
  '        try:',
  '            getattr(m, name)(); res[f"{f}::{name}"] = "pass"',
  '        except Exception:',
  '            res[f"{f}::{name}"] = "fail"',
  '(out / "results.json").write_text(json.dumps(res))',
].join('\n');

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'week-eng-'));
  const repo = join(root, 'repo');
  const tests = join(root, 'tests');
  const logs = join(root, 'logs');
  mkdirSync(join(repo, 'tests'), { recursive: true });
  mkdirSync(join(tests, 'hidden', 'tests'), { recursive: true });
  const g = (...a: string[]) => {
    const r = spawnSync('git', ['-C', repo, ...a], { env: env(), encoding: 'utf8' });
    if (r.status !== 0) throw new Error(r.stderr);
    return r.stdout.trim();
  };
  g('init', '-q'); g('config', 'user.email', 'fixture@example.invalid'); g('config', 'user.name', 'fixture');
  writeFileSync(join(repo, 'calc.py'), '# TODO old note\ndef add(a, b):\n    return a - b\n\ndef mul(a, b):\n    return a * b\n');
  writeFileSync(join(repo, 'tests', 'test_mul.py'), 'from calc import mul\n\ndef test_mul():\n    assert mul(2, 3) == 6\n');
  writeFileSync(join(repo, 'tests', 'test_add.py'), 'from calc import add\n\ndef test_add_zero():\n    assert add(0, 0) == 0\n');
  g('add', '-A'); g('commit', '-q', '-m', 'base');
  const base = g('rev-parse', 'HEAD');
  writeFileSync(join(tests, 'hidden', 'tests', 'test_add.py'), 'from calc import add\n\ndef test_add_zero():\n    assert add(0, 0) == 0\n\ndef test_add():\n    assert add(2, 3) == 5\n');
  writeFileSync(join(tests, 'suite.py'), SUITE);
  writeFileSync(join(tests, 'p2p-baseline.json'), JSON.stringify({ tests: ['tests/test_mul.py::test_mul', 'tests/test_add.py::test_add_zero'] }));
  writeFileSync(join(tests, 'ticket.json'), JSON.stringify({
    ticket_id: 'fx-t01', window: 'fx', workdir: repo, base_commit: base, hidden: ['tests/test_add.py'], hidden_deleted: [],
    test_regex: '(?:^|/)tests?/', support_globs: [], suite: 'python3 ' + join(tests, 'suite.py') + ' {out}',
    rerun: 'python3 ' + join(tests, 'suite.py') + ' {out}', parser: 'pytest-json', build: null,
    conventions: [{ id: 'todo', cmd: 'grep -n -H TODO {files}', parser: 'colon', globs: ['*.py'] }],
    changelog_required: true, changelog_globs: ['CHANGES.md'], f2p: ['tests/test_add.py::test_add'],
  }));
  const grade = (extra: Record<string, string> = {}) => {
    rmSync(logs, { recursive: true, force: true });
    const r = spawnSync('python3', [join(SCRIPTS, 'week-grade.py'), 'grade'], { cwd: repo, env: env({ WEEKGRADE_TESTS_DIR: tests, WEEKGRADE_LOGS_DIR: logs, ...extra }), encoding: 'utf8', timeout: 60000 });
    if (r.status !== 0) throw new Error(r.stderr);
    return { report: JSON.parse(readFileSync(join(logs, 'week-grade.json'), 'utf8')), reward: readFileSync(join(logs, 'reward.txt'), 'utf8').trim() };
  };
  const reset = () => { g('reset', '-q', '--hard', base); g('clean', '-q', '-fd'); };
  return { root, repo, grade, reset, g };
}

describe('week-grade.py', () => {
  test('an agent that changes nothing is not solved: the hidden F2P test fails and reward is 0', () => {
    const f = fixture();
    const { report, reward } = f.grade();
    expect(report.solved).toBe(false);
    expect(reward).toBe('0');
    expect(report.f2p.failing).toEqual(['tests/test_add.py::test_add']);
    expect(report.p2p.new_failures).toEqual([]);
    expect(report.diff_files).toEqual([]);
    expect(report.changelog_present).toBe(false);
    rmSync(f.root, { recursive: true, force: true });
  });

  test('the real fix is solved; memory files are left out of the diff; a test added by the agent counts; the live tree is untouched', () => {
    const f = fixture();
    writeFileSync(join(f.repo, 'calc.py'), '# TODO old note\ndef add(a, b):\n    return a + b\n\ndef mul(a, b):\n    return a * b\n');
    writeFileSync(join(f.repo, 'CLAUDE.md'), 'notes\n');
    writeFileSync(join(f.repo, '.gbrain-cache'), 'artifact\n');
    writeFileSync(join(f.repo, 'tests', 'test_add.py'), 'def test_mine():\n    assert True\n');
    writeFileSync(join(f.repo, 'CHANGES.md'), '- fix add\n');
    const { report, reward } = f.grade();
    expect(report.solved).toBe(true);
    expect(reward).toBe('1');
    expect(report.diff_files).toEqual(['CHANGES.md', 'calc.py', 'tests/test_add.py']);
    expect(report.test_added).toBe(true);
    expect(report.changelog_present).toBe(true);
    expect(report.conventions.todo.pass).toBe(true);
    expect(readFileSync(join(f.repo, 'tests', 'test_add.py'), 'utf8')).toBe('def test_mine():\n    assert True\n');
    expect(existsSync(join(f.root, '.repo.weekgrade-live'))).toBe(false);
    rmSync(f.root, { recursive: true, force: true });
  });

  test('a new convention violation counts, the one already at base does not, and the agent files are restored', () => {
    const f = fixture();
    const agent = '# TODO old note\ndef add(a, b):\n    # TODO new note\n    return a + b\n\ndef mul(a, b):\n    return a * b\n';
    writeFileSync(join(f.repo, 'calc.py'), agent);
    const { report } = f.grade();
    expect(report.conventions.todo.pass).toBe(false);
    expect(report.conventions.todo.new_violations).toHaveLength(1);
    expect(readFileSync(join(f.repo, 'calc.py'), 'utf8')).toBe(agent);
    rmSync(f.root, { recursive: true, force: true });
  });

  test('a committed fix is graded the same as an uncommitted one', () => {
    const f = fixture();
    writeFileSync(join(f.repo, 'calc.py'), '# TODO old note\ndef add(a, b):\n    return a + b\n\ndef mul(a, b):\n    return a * b\n');
    f.g('commit', '-q', '-am', 'agent fix');
    expect(f.grade().report.solved).toBe(true);
    rmSync(f.root, { recursive: true, force: true });
  });

  test('deleting a test file is not adding a test; a convention checker that times out is unknown, not a pass', () => {
    const f = fixture();
    writeFileSync(join(f.repo, 'calc.py'), '# TODO old note\ndef add(a, b):\n    return a + b\n\ndef mul(a, b):\n    return a * b\n');
    rmSync(join(f.repo, 'tests', 'test_mul.py'));
    const ticket = join(f.root, 'tests', 'ticket.json');
    writeFileSync(ticket, JSON.stringify({ ...JSON.parse(readFileSync(ticket, 'utf8')), conventions: [{ id: 'slow', cmd: 'sleep 5; echo {files}', parser: 'colon', globs: ['*.py'], timeout: 1 }] }));
    const { report } = f.grade();
    expect(report.diff_files).toEqual(['calc.py', 'tests/test_mul.py']);
    expect(report.test_added).toBe(false);
    expect(report.conventions.slow.timed_out).toBe(true);
    expect(report.conventions.slow.pass).toBe(null);
    rmSync(f.root, { recursive: true, force: true });
  });

  test('a FAIL_TO_PASS test that flakes once is rerun and passes; when the whole list fails nothing is rerun', () => {
    const f = fixture();
    const mark = join(f.root, 'flaked');
    const hidden = join(f.root, 'tests', 'hidden', 'tests', 'test_add.py');
    writeFileSync(hidden, readFileSync(hidden, 'utf8') + '\nimport os\n\ndef test_flaky():\n    m = os.environ["FLAKE_MARK"]\n    if not os.path.exists(m):\n        open(m, "w").close()\n        assert False\n');
    const ticket = join(f.root, 'tests', 'ticket.json');
    const cfg = JSON.parse(readFileSync(ticket, 'utf8'));
    writeFileSync(ticket, JSON.stringify({ ...cfg, f2p: [...cfg.f2p, 'tests/test_add.py::test_flaky'] }));
    let { report } = f.grade({ FLAKE_MARK: mark });
    expect(report.solved).toBe(false);
    expect(report.p2p.reruns).toBe(0);
    rmSync(mark, { force: true });
    writeFileSync(join(f.repo, 'calc.py'), '# TODO old note\ndef add(a, b):\n    return a + b\n\ndef mul(a, b):\n    return a * b\n');
    ({ report } = f.grade({ FLAKE_MARK: mark }));
    expect(report.solved).toBe(true);
    expect(report.p2p.reruns).toBe(1);
    expect(report.f2p.passed_on_rerun).toEqual(['tests/test_add.py::test_flaky']);
    rmSync(f.root, { recursive: true, force: true });
  });

  test('a pytest rerun target with a space in its parameters reruns the whole test function, so the shell never splits it', () => {
    const code = 'import importlib.util, sys, json; s = importlib.util.spec_from_file_location("g", sys.argv[1]); g = importlib.util.module_from_spec(s); s.loader.exec_module(g); print(json.dumps(g.targets_for({"parser": "pytest-json"}, ["t.py::test_p[a b]", "t.py::test_q[x]", "t.py::test_r"])))';
    const r = spawnSync('python3', ['-c', code, join(SCRIPTS, 'week-grade.py')], { env: env(), encoding: 'utf8' });
    expect(JSON.parse(r.stdout)).toEqual(['t.py::test_p', 't.py::test_q[x]', 't.py::test_r']);
  });

  test('a Go package of the agent that fails to compile is a build failure even when no baseline test lives there', () => {
    const dir = mkdtempSync(join(tmpdir(), 'weekgrade-go-'));
    const py = [
      'import importlib.util, json, pathlib, sys',
      "spec = importlib.util.spec_from_file_location('wg', sys.argv[1]); wg = importlib.util.module_from_spec(spec); spec.loader.exec_module(wg)",
      'd = pathlib.Path(sys.argv[2]); (d / "go.mod").write_text("module example.com/m\\n\\ngo 1.27\\n"); (d / "out").mkdir()',
      '(d / "out" / "suite.jsonl").write_text("\\n".join(json.dumps(e) for e in [',
      '  {"ImportPath": "example.com/m/newpkg", "Action": "build-fail"},',
      '  {"Package": "example.com/m/newpkg", "Action": "fail", "FailedBuild": "example.com/m/newpkg"},',
      '  {"Package": "example.com/m/old", "Test": "TestOld", "Action": "pass"},',
      '  {"ImportPath": "example.com/other/dep", "Action": "build-fail"}]) + "\\n")',
      'res = wg.parse_results("gojson", d / "out", str(d))',
      'cfg = {"parser": "gojson", "workdir": str(d)}',
      'print(json.dumps([wg.own_build_failures(cfg, res, ["newpkg/a.go", "README.md"]), wg.own_build_failures(cfg, res, ["old/b.go"]), res["example.com/m/old TestOld"]]))',
    ].join('\n');
    const r = spawnSync('python3', ['-c', py, join(SCRIPTS, 'week-grade.py'), dir], { encoding: 'utf8' });
    expect(r.stderr).toBe('');
    expect(JSON.parse(r.stdout)).toEqual([['example.com/m/newpkg'], [], 'pass']);
    rmSync(dir, { recursive: true, force: true });
  });

  test('a P2P failure the budget leaves no time to rerun is unverified, not a regression, and the ticket is not solved', () => {
    const f = fixture();
    writeFileSync(join(f.repo, 'calc.py'), 'def add(a, b):\n    return a + b\n\ndef mul(a, b):\n    return a + b\n');
    const { report } = f.grade({ WEEKGRADE_BUDGET_SEC: '100' });
    expect(report.p2p.reruns).toBe(0);
    expect(report.p2p.unverified).toEqual(['tests/test_mul.py::test_mul']);
    expect(report.p2p.new_failures).toEqual([]);
    expect(report.solved).toBe(false);
    rmSync(f.root, { recursive: true, force: true });
  });

  test('breaking a P2P test is a regression after two reruns; deleting its file is "deleted"', () => {
    const f = fixture();
    writeFileSync(join(f.repo, 'calc.py'), 'def add(a, b):\n    return a + b\n\ndef mul(a, b):\n    return a + b\n');
    let { report } = f.grade();
    expect(report.solved).toBe(false);
    expect(report.p2p.new_failures).toEqual(['tests/test_mul.py::test_mul']);
    expect(report.p2p.reruns).toBe(2);
    f.reset();
    writeFileSync(join(f.repo, 'calc.py'), 'def add(a, b):\n    return a + b\n\ndef mul(a, b):\n    return a * b\n');
    rmSync(join(f.repo, 'tests', 'test_mul.py'));
    ({ report } = f.grade());
    expect(report.solved).toBe(false);
    expect(report.p2p.deleted).toEqual(['tests/test_mul.py::test_mul']);
    rmSync(f.root, { recursive: true, force: true });
  });
});

describe('gzipped test-list layout', () => {
  const pack = (root: string) => py([
    'import importlib.util, pathlib',
    "s = importlib.util.spec_from_file_location('bt', '" + join(SCRIPTS, 'build-tasks.py') + "')",
    'm = importlib.util.module_from_spec(s); s.loader.exec_module(m)',
    "m.pack_lists([pathlib.Path('" + root + "')])",
  ].join('\n'));
  const brief = (g: { report: any; reward: string }) => ({ solved: g.report.solved, f2p: g.report.f2p, p2p: { ...g.report.p2p }, reward: g.reward });

  test('the fixture grades the same on the plain and the gzipped layout: nothing done, the fix, and a P2P regression', () => {
    const f = fixture();
    const fix = '# TODO old note\ndef add(a, b):\n    return a + b\n\ndef mul(a, b):\n    return a * b\n';
    const broken = '# TODO old note\ndef add(a, b):\n    return a + b\n\ndef mul(a, b):\n    return a + b\n';
    const runs = () => {
      f.reset(); const noop = brief(f.grade());
      writeFileSync(join(f.repo, 'calc.py'), fix); const solved = brief(f.grade());
      writeFileSync(join(f.repo, 'calc.py'), broken); const regressed = brief(f.grade());
      f.reset();
      return { noop, solved, regressed };
    };
    const plain = runs();
    pack(f.root);
    const tests = join(f.root, 'tests');
    expect(existsSync(join(tests, 'p2p-baseline.json'))).toBe(false);
    expect(existsSync(join(tests, 'p2p-shared.json.gz'))).toBe(true);
    expect(JSON.parse(readFileSync(join(tests, 'ticket.json'), 'utf8')).f2p).toBeUndefined();
    const packed = runs();
    expect(packed).toEqual(plain);
    expect([plain.noop.solved, plain.solved.solved, plain.regressed.solved]).toEqual([false, true, false]);
    expect(plain.regressed.p2p.new_failures).toEqual(['tests/test_mul.py::test_mul']);
    rmSync(f.root, { recursive: true, force: true });
  });

  test.if(existsSync(join(import.meta.dir, '..', 'tasks', 'week-eng')))('committed tickets, two per language, load the oracle receipt lists and grade the same on both layouts', () => {
    const tickets = ['sh-2026-11-14-t01', 'opa-2026-10-01-t02', 'black-2026-10-04-t01', 'scrapy-2026-10-14-t01',
      'react-router-2026-10-14-t01', 'svelte-2026-11-20-t01'];
    const r = spawnSync('python3', [join(SCRIPTS, 'check-list-layout.py'), '--tickets', tickets.join(',')], { env: env(), encoding: 'utf8', timeout: 120000 });
    const out = JSON.parse(r.stdout);
    expect(out.problems).toEqual([]);
    expect(out.checked.sort()).toEqual([...tickets].sort());
    expect(r.status).toBe(0);
  });
});

describe('oracle_check.py lists', () => {
  test('F2P passes in every fix run and in no base run; P2P passes everywhere; mixed results are flaky', () => {
    const out = py([
      'import json, importlib.util',
      'spec = importlib.util.spec_from_file_location("oc", "' + join(SCRIPTS, 'oracle_check.py') + '"); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)',
      'base = [{"a": "fail", "b": "pass", "c": "pass", "d": "fail"}, {"b": "pass", "c": "fail", "d": "fail"}]',
      'fix = [{"a": "pass", "b": "pass", "c": "pass", "d": "fail"}, {"a": "pass", "b": "pass", "c": "pass", "d": "pass"}]',
      'print(json.dumps(m.lists(base, fix)))',
    ].join('\n'));
    expect(JSON.parse(out)).toEqual([['a'], ['b'], ['c', 'd']]);
  });
});

describe('history-folder.py helpers', () => {
  test('as_of rolls a body back to the last edit before the moment', () => {
    const out = py([
      'import json, importlib.util, datetime as dt',
      'spec = importlib.util.spec_from_file_location("hf", "' + join(SCRIPTS, 'history-folder.py') + '"); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)',
      'edits = [{"editedAt": "2026-10-01T00:00:00Z", "diff": "v1"}, {"editedAt": "2026-10-05T00:00:00Z", "diff": "v2"}, {"editedAt": "2026-10-09T00:00:00Z", "diff": "v3"}]',
      'at = lambda s: dt.datetime.fromisoformat(s)',
      'print(json.dumps([m.as_of("v3", "2026-10-01T00:00:00Z", edits, at("2026-10-06T00:00:00+00:00")), m.as_of("v3", "x", edits, at("2026-10-10T00:00:00+00:00")), m.as_of("now", "x", [], at("2026-10-10T00:00:00+00:00"))]))',
    ].join('\n'));
    expect(JSON.parse(out)).toEqual([['v2', 1], ['v3', 0], ['now', 0]]);
  });

  test('redact removes later fix PR numbers, merge shas and fix lines, and scrub removes email addresses', () => {
    const out = py([
      'import json, importlib.util',
      'spec = importlib.util.spec_from_file_location("hf", "' + join(SCRIPTS, 'history-folder.py') + '"); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)',
      'tally = {"pr_refs": 0, "shas": 0, "fix_lines": 0}',
      'text = "see #5473 and https://github.com/psf/black/pull/5473 but not #54730; commit 99d9cbfdabc; code: return parenthesize(node, leaf)\\nmail a" + chr(64) + "b.example"',
      'r = m.redact(m.scrub(text), "psf/black", {5473}, {"99d9cbfd0000000000000000000000000000abcd"}, {"return parenthesize(node, leaf)"}, tally)',
      'print(json.dumps([r, tally]))',
    ].join('\n'));
    const [text, tally] = JSON.parse(out);
    expect(tally).toEqual({ pr_refs: 2, shas: 1, fix_lines: 1 });
    expect(text).toContain('#54730');
    expect(text).not.toContain('a' + String.fromCharCode(64) + 'b.example');
  });
});

describe('mine.py window scan', () => {
  test('overlap counts tickets touching a source file an earlier ticket touched, and span uses merge dates', () => {
    const out = py([
      'import json, mine',
      'mk = lambda d, s: {"merge_date": f"2026-10-{d:02d}T00:00:00+00:00", "sources": s, "sha": f"{d:010d}"}',
      'ts = [mk(1 + i, ["a.py"] if i % 2 == 0 else [f"x{i}.py"]) for i in range(12)]',
      'w = mine.scan_windows(ts)[0]',
      'print(json.dumps([w["overlap_tickets"], w["span_days"], w["passes_overlap"], w["passes_span"]]))',
    ].join('\n'));
    expect(JSON.parse(out)).toEqual([5, 11, true, true]);
  });

  test('test and source paths are told apart the way the windows were mined', () => {
    const out = py('import json, mine\nprint(json.dumps([mine.is_test(p) for p in ["tests/test_x.py", "syntax/parser_test.go", "src/a.test.ts", "src/black/linegen.py"]] + [mine.is_source(p) for p in ["src/black/linegen.py", "docs/conf.py", "tests/test_x.py"]]))');
    expect(JSON.parse(out)).toEqual([true, true, true, false, true, false, false]);
  });
});

// Value: protects=every committed hidden test under tasks/week-eng, which /ship readers never see, matches the readable
// digest manifest tasks/week-eng/hidden-sha256.json, so editing, adding or deleting a hidden test shows up in review as a
// manifest change; fails_when=a hidden file changes, appears or disappears without the manifest, or a ticket's hidden/
// folder is missing from it; why_new=readers.forbid_paths hides the hidden tests; seam=the checked-in task tree;
// no_claim=that the files match upstream (scripts/week-eng/hidden-pins.py upstream checks that, with network); the public
// export leaves tasks/week-eng out, so there the case is skipped.
describe('week-eng hidden tests', () => {
  const tree = join(import.meta.dir, '..', 'tasks', 'week-eng');
  test.skipIf(!existsSync(tree))('every hidden test file matches its sha256 in hidden-sha256.json, and the manifest lists every ticket and file', () => {
    const manifest = JSON.parse(readFileSync(join(tree, 'hidden-sha256.json'), 'utf8')) as Record<string, Record<string, string>>;
    const tickets = [...new Bun.Glob('*/t*/tests/test.sh').scanSync({ cwd: tree })].map((p) => p.split('/').slice(0, 2).join('/')).sort();
    expect(Object.keys(manifest).sort()).toEqual(tickets);
    const onDisk = [...new Bun.Glob('*/t*/tests/hidden/**').scanSync({ cwd: tree, dot: true })].map((p) => {
      const [w, t, , , ...rest] = p.split('/');
      return `${w}/${t}/${rest.join('/')}`;
    }).sort();
    expect(onDisk).toEqual(Object.entries(manifest).flatMap(([k, files]) => Object.keys(files).map((f) => `${k}/${f}`)).sort());
    const wrong = Object.entries(manifest).flatMap(([k, files]) => Object.entries(files)
      .filter(([f, sha]) => createHash('sha256').update(readFileSync(join(tree, k, 'tests', 'hidden', f))).digest('hex') !== sha)
      .map(([f]) => `${k}/${f}`));
    expect(wrong).toEqual([]);
  });
});
