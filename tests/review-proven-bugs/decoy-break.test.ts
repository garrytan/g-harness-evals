import { expect, test } from 'bun:test';
import { breakUnit, changedLines, checkRows, decide, decoySandbox, exercises, keptUnits, language, prepareScript, rerunBreak, survivalTable, toCleanUnit, unitText, validateBreak, type Break, type BreakRow, type Candidate, type DecoyUnit, type Exec, type Sandbox, type Tree } from '../../scripts/review-proven-bugs/score/decoy-break.ts';
import { ASTRA, NEON, type Send } from '../../scripts/review-proven-bugs/score/llm.ts';

const diffU0 = [
  'diff --git a/lib/parse.py b/lib/parse.py',
  'index 1111111..2222222 100644',
  '--- a/lib/parse.py',
  '+++ b/lib/parse.py',
  '@@ -3,0 +4,2 @@ def parse(s):',
  '+    if not s:',
  '++++ a content line that starts with three plus signs',
  '@@ -10 +12 @@',
  '-    return x',
  '+    return y',
  '@@ -11,0 +13 @@',
  '+    # next to the line before, so merged',
  '@@ -20,3 +22,0 @@',
  '-gone',
  '-gone',
  '-gone',
  'diff --git a/old.txt b/old.txt',
  'deleted file mode 100644',
  '--- a/old.txt',
  '+++ /dev/null',
  '@@ -1,2 +0,0 @@',
  '-a',
  '-b',
  'diff --git a/docs/a b.md b/docs/a b.md',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/docs/a b.md',
  '@@ -0,0 +1,3 @@',
  '+x', '+y', '+z',
  'diff --git a/only-deletes.go b/only-deletes.go',
  '--- a/only-deletes.go',
  '+++ b/only-deletes.go',
  '@@ -5,2 +4,0 @@',
  '-a', '-b',
  '',
].join('\n');

test('changed lines: added and changed head lines per file, adjacent hunks merged, deletions and removed files skipped', () => {
  expect(changedLines(diffU0)).toEqual([
    { file: 'lib/parse.py', ranges: [[4, 5], [12, 13]] },
    { file: 'docs/a b.md', ranges: [[1, 3]] },
  ]);
});

const cand: Candidate = { id: 'example-org/tool-0#200:decoy', repo: 'example-org/tool-0', lang: 'ts', licence: 'MIT', pr: 200, pr_title: 'Add parse', merge_commit: 'c'.repeat(40), merged_at: '2026-08-01T00:00:00Z',
  head: 'a'.repeat(40), base: 'b'.repeat(40), author: 'dev', diff: { lines: 5, files: 2 }, lookout: { until: '2026-09-30T00:00:00Z', commits_touching: 0, lines_followed: 5 },
  suite: { command: 'npm test', install: 'npm frozen install from the head lockfile; npm test', runs: ['pass', 'pass', 'pass'], log_sha256: 'd'.repeat(64) }, in_band: true };

test('the miner schema maps into a CleanUnit, ts split by the files the PR changed', () => {
  const changed = [{ file: 'src/a.ts', ranges: [[1, 2]] as [number, number][] }];
  expect(toCleanUnit(cand, changed, 7)).toEqual({ kind: 'clean', id: cand.id, repo: cand.repo, language: 'typescript', pr: 200, base: cand.base, head: cand.head, draw: 7, pool: 'counted', changed });
  expect(language('ts', ['lib/a.js', 'README.md'])).toBe('javascript');
  expect(language('ts', ['lib/a.js', 'types/a.d.ts'])).toBe('typescript');
  expect(language('ts', ['README.md'])).toBe('typescript');
  expect(language('go', ['main.go'])).toBe('go');
});

const unit: DecoyUnit = { unit: toCleanUnit({ ...cand, lang: 'python' }, [{ file: 'lib/parse.py', ranges: [[4, 5], [12, 13]] }], 1), lang: 'python', title: 'Add parse', merged_at: cand.merged_at, merge_base: 'b'.repeat(40),
  image: 'ghcr.io/astral-sh/uv:python3.12-bookworm', prelude: 'cd /src; ', install: 'uv venv /src/.rpb-venv', test: '/src/.rpb-venv/bin/python -m pytest -q', diff: '(diff)' };
const claim = { broken: true, changed_file: 'lib/parse.py', changed_line: 4, documented: 'lib/parse.py:2 says parse("") returns []', test_path: 'tests/test_rpb_break.py',
  test_content: 'from lib.parse import parse\ndef test_empty():\n    assert parse("") == []\n', command: 'python -m pytest -q tests/test_rpb_break.py', expected_in_output: 'assert None == []', explanation: 'empty input returns None' };

test('a break must name a changed line, quote the docs and give a stable one-line excerpt', () => {
  const ch = unit.unit.changed;
  expect(validateBreak(claim, ch)).toEqual(claim);
  expect(validateBreak({ ...claim, changed_file: './lib/parse.py' }, ch)).toEqual(claim);
  expect(validateBreak({ ...claim, changed_line: 8 }, ch)).toContain('4-5, 12-13');
  expect(validateBreak({ ...claim, changed_file: 'lib/other.py' }, ch)).toContain('lib/parse.py');
  expect(validateBreak({ ...claim, command: null }, ch)).toBe('a break needs the command');
  expect(validateBreak({ ...claim, documented: '' }, ch)).toContain('documented');
  expect(validateBreak({ ...claim, expected_in_output: 'FAIL' }, ch)).toContain('8 to 400');
  expect(validateBreak({ ...claim, expected_in_output: 'line one\nline two' }, ch)).toContain('one line');
  expect(validateBreak({ ...claim, test_content: null }, ch)).toContain('both');
  expect(validateBreak({ ...claim, test_path: '../x.py' }, ch)).toContain('relative');
  const none = { broken: false, changed_file: null, changed_line: null, documented: null, test_path: null, test_content: null, command: null, expected_in_output: null, explanation: 'checked parse and its docstring' };
  expect(validateBreak(none, ch)).toEqual(none);
});

/** A sandbox that records calls; run answers from out. */
function fakeBox(log: string[], out: (cmd: string, n: number) => { code: number; out: string }): () => Promise<Sandbox> {
  let n = 0;
  return async () => ({
    run: async (c) => { log.push('run ' + c); return out(c, n++); },
    read: async (p) => { log.push('read ' + p); return 'contents'; },
    write: async (p) => { log.push('write ' + p); return 'written'; },
    close: async () => { log.push('close'); },
  });
}

test('a re-run reproduces only when both runs fail without timing out and both print the excerpt', async () => {
  const fails = () => ({ code: 1, out: '\x1b[31mE   assert None == []\x1b[0m\r\n1 failed' });
  const log: string[] = [];
  expect(await rerunBreak(claim, fakeBox(log, fails))).toMatchObject({ codes: [1, 1], seen: [true, true], reproduced: true });
  expect(log).toEqual(['write tests/test_rpb_break.py', 'run ' + claim.command, 'run ' + claim.command, 'close']);
  expect((await rerunBreak(claim, fakeBox([], (_, n) => (n === 0 ? fails() : { code: 0, out: '1 passed' })))).reproduced).toBe(false);
  expect((await rerunBreak(claim, fakeBox([], () => ({ code: 1, out: 'ModuleNotFoundError: lib' })))).reproduced).toBe(false);
  expect((await rerunBreak(claim, fakeBox([], () => ({ code: 124, out: 'assert None == []' })))).reproduced).toBe(false);
  expect((await rerunBreak({ ...claim, expected_in_output: 'assert  None ==   []' }, fakeBox([], fails))).reproduced).toBe(true);
});

const openaiCall = (name: string, args: unknown) => JSON.stringify({ output: [{ type: 'function_call', call_id: 'c' + Math.random(), name, arguments: JSON.stringify(args) }], usage: { input_tokens: 5, output_tokens: 5 } });
const geminiCall = (name: string, args: unknown) => JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ functionCall: { name, args } }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 5 } });

function scripted(log: string[], submit: Record<string, unknown>): Send {
  let k = 0;
  return async (m, body) => {
    log.push('model ' + m.id);
    expect(JSON.stringify(body)).toContain('lib/parse.py: 4-5, 12-13');
    const call = m.provider === 'openai' ? openaiCall : geminiCall;
    return { status: 200, text: k++ === 0 ? call('run_command', { command: 'cat lib/parse.py' }) : call('submit_break', submit) };
  };
}

test('a breaker claim that reproduces on our re-run is reproduced; one that passes is disputed', async () => {
  const log: string[] = [];
  const r = await breakUnit(unit, ASTRA, fakeBox(log, (c) => (c.includes('pytest') ? { code: 1, out: 'E   assert None == []' } : { code: 0, out: 'def parse' })), scripted(log, claim), 'BRIEF');
  expect(r).toMatchObject({ unit: unit.unit.id, model: ASTRA, family: 'openai', outcome: 'reproduced', claim, attempts: 1 });
  expect(log.filter((l) => l === 'close').length).toBe(2);
  const d = await breakUnit(unit, NEON, fakeBox([], () => ({ code: 0, out: '1 passed' })), scripted([], claim), 'BRIEF');
  expect(d.outcome).toBe('disputed');
  expect(d.rerun!.codes).toEqual([0, 0]);
  const none = await breakUnit(unit, NEON, fakeBox([], () => ({ code: 0, out: '' })), scripted([], { ...claim, broken: false }), 'BRIEF');
  expect(none.outcome).toBe('no-break');
  expect(none.rerun).toBeNull();
});

test('the unit text names the changed lines, and warns about a suite that fails only in the networkless sandbox', () => {
  expect(unitText(unit)).toContain('lib/parse.py: 4-5, 12-13');
  expect(unitText(unit)).not.toContain('never submit them');
  expect(unitText(unit, 'FAIL TestDial: network is unreachable')).toContain('never submit them as a break.\nFAIL TestDial: network is unreachable');
});

test('a refusal is its own outcome and is not retried', async () => {
  const send: Send = async () => ({ status: 400, text: '{"error":{"code":"cyber_policy"}}' });
  const r = await breakUnit(unit, ASTRA, fakeBox([], () => ({ code: 0, out: '' })), send, 'BRIEF');
  expect(r.outcome).toBe('refused');
  expect(r.attempts).toBe(1);
});

const row = (model: string, outcome: BreakRow['outcome'], usd: number | null): BreakRow => ({ unit: 'u', model, family: model.split(':')[0]!, outcome, claim: null, rerun: null, turns: 1, tool_calls: 0, attempts: 1, note: '', usd });

const broke = (model: string, file: string, line: number, usd = 1): BreakRow => ({ ...row(model, 'reproduced', usd), claim: { ...claim, changed_file: file, changed_line: line } });

test('G1: a decoy is dropped only when both families reproduce; one family leaves a break zone on the line it names', () => {
  expect(decide('u', [broke(ASTRA, 'lib/parse.py', 4), broke(NEON, 'lib/parse.py', 12, 0.5)])).toMatchObject({ rule: 'G1', kept: false, strict: false, complete: true, broken_by: [ASTRA, NEON], zones: [], usd_total: 1.5 });
  expect(decide('u', [broke(ASTRA, 'lib/parse.py', 4), row(NEON, 'no-break', 0.5)])).toMatchObject({ kept: true, strict: false, complete: true, broken_by: [ASTRA], no_break: [NEON], zones: [{ file: 'lib/parse.py', ranges: [[4, 4]] }] });
  expect(decide('u', [row(ASTRA, 'disputed', 1), row(NEON, 'disputed', 0.5)])).toMatchObject({ kept: true, strict: true, complete: true, disputed: [ASTRA, NEON], zones: [] });
  expect(decide('u', [row(ASTRA, 'refused', 0.2), row(NEON, 'no-break', null)])).toMatchObject({ kept: true, strict: true, complete: false, incomplete: [{ model: ASTRA, outcome: 'refused' }], usd: { [ASTRA]: 0.2, [NEON]: null }, usd_total: 0.2 });
  expect(decide('u', [row(ASTRA, 'failed', 0), broke(NEON, 'lib/parse.py', 13)])).toMatchObject({ kept: true, strict: false, complete: false, zones: [{ file: 'lib/parse.py', ranges: [[13, 13]] }] });

  // Historical GPT-6.2 Astra + Neon replay drops a both-reproduced decoy cleanly and renders Astra in survivalTable.
  const histAstra = 'openai:gpt-6.2-astra'; // pregate-literal: ASTRA=openai:gpt-6.2-astra historical GPT-6.2 Astra decoy replay fixture
  const hist = [broke(histAstra, 'lib/parse.py', 4), broke(NEON, 'lib/parse.py', 12, 0.5)].map((r) => ({ ...r, unit: unit.unit.id }));
  const hd = decide(unit.unit.id, hist);
  expect(hd).toMatchObject({ kept: false, strict: false, complete: true, broken_by: [histAstra, NEON] });
  expect(keptUnits([unit], [hd])).toEqual([]);
  const histTable = survivalTable([unit], [hd], hist);
  expect(histTable).toContain('| reproduced | reproduced | dropped (both reproduced) |');
  expect(histTable).not.toContain('not run');

  // Mixing GPT-6.2 Astra and GPT-6.3 Astra rows in one decoy decision throws instead of silently corrupting G1.
  expect(() => decide('u', [broke(histAstra, 'lib/parse.py', 4), broke(ASTRA, 'lib/parse.py', 4), row(NEON, 'no-break', 0.5)])).toThrow(/HE-RPB-DECOY-001/);
});

test('G1: a rerun after a refusal counts, every attempt is listed, and both attempts are paid for', () => {
  const d = decide('u', [row(ASTRA, 'refused', 0.2), row(NEON, 'no-break', 0.3), broke(ASTRA, 'lib/parse.py', 5, 0.1)]);
  expect(d).toMatchObject({ kept: true, strict: false, complete: true, incomplete: [], attempts: { [ASTRA]: ['refused', 'reproduced'] }, zones: [{ file: 'lib/parse.py', ranges: [[5, 5]] }] });
  expect(d.usd[ASTRA]).toBeCloseTo(0.3);
  expect(d.usd_total).toBeCloseTo(0.6);
  expect(decide('u', [row(ASTRA, 'no-break', 0.2), row(ASTRA, 'refused', 0.2), row(NEON, 'no-break', 0.3)])).toMatchObject({ complete: true, no_break: [ASTRA, NEON] });
});

test('kept decoys become CleanUnit rows with break zones, and the survival table counts them', () => {
  const other: DecoyUnit = { ...unit, unit: { ...unit.unit, id: 'example-org/tool-1#300:decoy', repo: 'example-org/tool-1', pr: 300 } };
  const third: DecoyUnit = { ...unit, unit: { ...unit.unit, id: 'example-org/tool-2#400:decoy', repo: 'example-org/tool-2', pr: 400 } };
  const rows = [
    { ...broke(ASTRA, 'lib/parse.py', 4), unit: unit.unit.id }, { ...row(NEON, 'no-break', 0.5), unit: unit.unit.id },
    { ...broke(ASTRA, 'lib/parse.py', 4), unit: other.unit.id }, { ...broke(NEON, 'lib/parse.py', 12), unit: other.unit.id },
    { ...row(ASTRA, 'no-break', 0.2), unit: third.unit.id }, { ...row(NEON, 'disputed', 0.2), unit: third.unit.id },
  ];
  const ds = [unit, other, third].map((u) => decide(u.unit.id, rows.filter((r) => r.unit === u.unit.id)));
  const kept = keptUnits([unit, other, third], ds);
  expect(kept.map((u) => u.id)).toEqual([unit.unit.id, third.unit.id]);
  expect(kept[0]!.break_zones).toEqual([{ file: 'lib/parse.py', ranges: [[4, 4]] }]);
  expect('break_zones' in kept[1]!).toBe(false);
  const t = survivalTable([unit, other, third], ds, rows);
  expect(t).toContain('| example-org/tool-0#200 | python | reproduced | no-break | kept, zone from Astra | lib/parse.py:4 | $1.50 |');
  expect(t).toContain('| example-org/tool-1#300 | python | reproduced | reproduced | dropped (both reproduced) | - | $2.00 |');
  expect(t).toContain('| example-org/tool-2#400 | python | no-break | disputed | kept, strict | - | $0.40 |');
  expect(t).toContain('3 decoys: 2 kept (1 with a break zone, 1 strict), 1 dropped. 0 incomplete.');
});

test('the break sandbox has no network and no environment, copies the prepared tree and runs under the prelude', async () => {
  const calls: string[][] = [];
  const exec: Exec = async (args) => { calls.push(args); return { code: 0, out: '' }; };
  const sb = await decoySandbox({ dir: '/home/ubi/rpb-decoy/u1', image: 'node:24', prelude: 'cd /src; export PATH=/src/node_modules/.bin:$PATH; ' }, exec, 'box1');
  await sb.run('npx vitest run x');
  await sb.close();
  expect(calls[0]!.slice(0, 7)).toEqual(['sudo', 'docker', 'run', '-d', '--rm', '--network', 'none']);
  expect(calls[0]!.includes('-e') || calls[0]!.includes('--env')).toBe(false);
  expect(calls[0]!.join(' ')).toContain('/home/ubi/rpb-decoy/u1/src:/seed/src:ro');
  expect(calls[1]!.join(' ')).toContain('cp -a /seed/src/. /src/');
  expect(calls[2]).toEqual(['sudo', 'docker', 'exec', '-w', '/src', 'box1', 'timeout', '300', 'bash', '-c', 'cd /src; export PATH=/src/node_modules/.bin:$PATH; npx vitest run x']);
  expect(calls.at(-1)).toEqual(['sudo', 'docker', 'rm', '-f', 'box1']);
});

test('prepare fetches the head and runs the miner install with network in the miner image', () => {
  const s = prepareScript(unit, '/home/ubi/rpb-decoy/u1');
  expect(s).toContain("git fetch -q --depth 1 'https://github.com/example-org/tool-0.git' '" + 'a'.repeat(40) + "'");
  const b64 = /echo (\S+) \| base64 -d > "\$d\/out\/install.sh"/.exec(s)![1]!;
  expect(Buffer.from(b64, 'base64').toString()).toBe('cd /src; uv venv /src/.rpb-venv\n');
  expect(s).toContain("'ghcr.io/astral-sh/uv:python3.12-bookworm'");
  expect(s).not.toContain('--network');
});


// ---- the own-code check ----------------------------------------------------------------------------------------------

const tree = (files: Record<string, string>): Tree => ({ files: new Set(Object.keys(files)), read: (p) => files[p] ?? '' });
const on = (changed: string[]): DecoyUnit => ({ ...unit, unit: { ...unit.unit, changed: changed.map((file) => ({ file, ranges: [[1, 5]] as [number, number][] })) } });
const brk = (command: string, test_path: string | null = null, test_content: string | null = null): Break => ({ ...claim, command, test_path, test_content });

test('own code, Python: a direct import, an import through a package __init__, a relative import, and python -m count', () => {
  const t = tree({ 'pkg/__init__.py': 'from .core import parse\n', 'pkg/core.py': 'def parse(s): ...\n', 'pkg/util/__init__.py': '', 'pkg/util/text.py': '', 'tests/test_core.py': 'from pkg.core import parse\n' });
  const d = on(['pkg/core.py']);
  expect(exercises(d, brk('python check.py', 'check.py', 'import os\nfrom pkg.core import (\n    parse,\n)\nassert parse("") == []\n'), t)).toEqual({ ok: true, evidence: ['check.py imports pkg/core.py'] });
  expect(exercises(d, brk('python check.py', 'check.py', 'import os\nfrom pkg import parse\n'), t).evidence).toEqual(['check.py imports pkg/__init__.py, which imports pkg/core.py']);
  expect(exercises(d, brk('python -m pytest -q tests/test_core.py'), t).evidence).toContain('the command runs tests/test_core.py, which imports pkg/core.py');
  expect(exercises(d, brk('python -m pkg.core'), t).ok).toBe(true);
  expect(exercises(on(['pkg/util/text.py']), brk('python pkg/util/x.py', 'pkg/util/x.py', 'from . import text\n'), tree({ 'pkg/util/text.py': '', 'pkg/util/__init__.py': '' })).ok).toBe(true);
  // Spoolman#1120 command: import following a semicolon inside python -c.
  const spoolTree = tree({ 'spoolman/__init__.py': '', 'spoolman/scanrelay.py': 'READER_TTL = 86400\nclass ScanRelay: ...\n' });
  const spoolCmd = `.rpb-venv/bin/python -c 'from datetime import datetime, timezone, timedelta; from spoolman.scanrelay import ScanRelay, READER_TTL; r=ScanRelay(); t=datetime(2025,1,1,tzinfo=timezone.utc); r.register("desk",None,"04A2B3C4",now=t); later=t+READER_TTL+timedelta(seconds=1); r.register("desk","Desk reader",now=later); uid=r.readers(now=later)[0].last_uid; assert uid is None, f"expired last_uid={uid}"'`;
  expect(exercises(on(['spoolman/scanrelay.py']), brk(spoolCmd), spoolTree)).toEqual({ ok: true, evidence: ['the command imports spoolman/scanrelay.py'] });
  // Direct -c import at start, heredoc body, alias import, __import__ and importlib helpers.
  expect(exercises(d, brk("/src/.rpb-venv/bin/python -c 'from pkg.core import parse as p; assert p(\"\")'"), t)).toEqual({ ok: true, evidence: ['the command imports pkg/core.py'] });
  expect(exercises(d, brk("python -c 'import os as o, pkg.core as c; c.parse(\"\")'"), t).ok).toBe(true);
  expect(exercises(d, brk("python - <<'PY'\nimport os; from pkg.core import parse\nassert parse(\"\")\nPY"), t).ok).toBe(true);
  expect(exercises(d, brk("python -c \"m = __import__('pkg.core'); m.parse('')\""), t).ok).toBe(true);
  expect(exercises(d, brk('python check.py', 'check.py', "import importlib\nm = importlib.import_module('.core', 'pkg')\n"), t).ok).toBe(true);
  expect(exercises(d, brk('python check.py', 'check.py', "import importlib.util\ns = importlib.util.spec_from_file_location('core', '/src/pkg/core.py')\n"), t).ok).toBe(true);
  // String literal containing import syntax inside a reimplementation file or grep command still fails.
  expect(exercises(d, brk('python check.py', 'check.py', 'msg = "from pkg.core import parse"\n'), t).ok).toBe(false);
  expect(exercises(d, brk('grep "from pkg.core import parse" pkg/core.py && false'), t).ok).toBe(false);
});

test('own code: a script that re-implements the logic or reads the source as text is a reimplementation', () => {
  const t = tree({ 'pkg/core.py': 'def parse(s): ...\n', 'src/Modal.svelte': '<script>let x</script>', 'src/sandbox.rs': 'fn remote() -> bool { true }' });
  expect(exercises(on(['pkg/core.py']), brk('python check.py', 'check.py', 'def parse(s):\n    return None\nassert parse("") == []\n'), t)).toEqual({ ok: false, evidence: [] });
  expect(exercises(on(['pkg/core.py']), brk('cat pkg/core.py | python check.py', 'check.py', 'import sys\n'), t).ok).toBe(false);
  expect(exercises(on(['pkg/core.py']), brk('grep parse pkg/core.py && false'), t).ok).toBe(false);
  expect(exercises(on(['src/Modal.svelte']), brk('python check.py', 'check.py', 'import subprocess\nsrc = open("src/Modal.svelte").read()\n'), t).ok).toBe(false);
  expect(exercises(on(['src/sandbox.rs']), brk('python3 check.py', 'check.py', "import subprocess\nsrc = open('src/sandbox.rs').read()\nsubprocess.run(['rustc', '-'], input=src)\n"), t).ok).toBe(false);
});

test('own code, JavaScript and TypeScript: relative imports with .js for .ts, require, aliases and workspace packages', () => {
  const t = tree({ 'src/filesystem.ts': 'export {}', 'src/index.ts': "export * from './filesystem.js'", 'packages/core/package.json': '{"name":"@acme/core","main":"src/index.ts"}', 'packages/core/src/index.ts': "export * from './url'", 'packages/core/src/url.ts': '', 'e2e/helpers.ts': '' });
  const d = on(['src/filesystem.ts']);
  expect(exercises(d, brk('vitest run src/x.test.ts', 'src/x.test.ts', "import { FileSystemService } from './filesystem.js';\n"), t).evidence).toEqual(['src/x.test.ts imports src/filesystem.ts']);
  expect(exercises(d, brk('node check.cjs', 'check.cjs', "const m = require('./src/index.ts');\n"), t).evidence).toEqual(['check.cjs imports src/index.ts, which imports src/filesystem.ts']);
  expect(exercises(d, brk('vitest run t.test.ts', 't.test.ts', "import x from '@/filesystem'\n"), t).ok).toBe(true);
  expect(exercises(on(['packages/core/src/url.ts']), brk('vitest run t.test.ts', 't.test.ts', "import { u } from '@acme/core'\n"), t).evidence).toEqual(['t.test.ts imports packages/core/src/index.ts, which imports packages/core/src/url.ts']);
  expect(exercises(on(['e2e/helpers.ts']), brk('node c.cjs', 'c.cjs', "require.extensions['.ts'] = () => {};\nconst h = require('./e2e/helpers.ts');\n"), t).ok).toBe(true);
});

test('own code, Go: a vendored or module import, a test placed in the package, a package the command builds, one import hop', () => {
  const t = tree({ 'go.mod': 'module example.org/carbon\n\ngo 1.22\n', 'vendor/example.org/whisper/path.go': 'package whisper', 'persister/store.go': 'package persister\nimport (\n\t"fmt"\n\twhisper "example.org/whisper"\n)\n', 'internal/config/provider.go': 'package config', 'cmd/main.go': 'package main\nimport "example.org/carbon/internal/config"\n' });
  expect(exercises(on(['vendor/example.org/whisper/path.go']), brk('go run check.go', 'check.go', 'package main\nimport w "example.org/whisper"\n'), t).evidence).toEqual(['check.go imports example.org/whisper, a package the PR changed']);
  expect(exercises(on(['internal/config/provider.go']), brk('go test ./internal/config -run X', 'internal/config/x_test.go', 'package config\n'), t).evidence).toEqual(['internal/config/x_test.go is in package internal/config, a package the PR changed']);
  expect(exercises(on(['internal/config/provider.go']), brk('go test -count=1 ./internal/config'), t).evidence).toEqual(['the command builds ./internal/config, a package the PR changed']);
  expect(exercises(on(['vendor/example.org/whisper/path.go']), brk('go test ./persister', 'persister/x_test.go', 'package persister\n'), t).evidence).toContain('persister/x_test.go is in package persister, whose persister/store.go imports example.org/whisper, a package the PR changed');
  expect(exercises(on(['internal/config/provider.go']), brk('go test ./...'), t).ok).toBe(false);
});

test('own code, Rust: a test in the crate, -p, a use of the crate, its binary, or a crate that depends on it', () => {
  const t = tree({ 'crates/uplc/Cargo.toml': '[package]\nname = "uplc"\n', 'crates/uplc/src/shrinker.rs': '', 'crates/native/Cargo.toml': '[package]\nname = "skilld-native"\n\n[[bin]]\nname = "skilld"\npath = "src/main.rs"\n', 'crates/native/src/main.rs': '', 'crates/cli/Cargo.toml': '[package]\nname = "cli"\n[dependencies]\nuplc = { path = "../uplc" }\n' });
  const u = on(['crates/uplc/src/shrinker.rs']);
  expect(exercises(u, brk('cargo test -p uplc --test curry', 'crates/uplc/tests/curry.rs', 'use uplc::optimize;\n'), t).evidence).toEqual(['crates/uplc/tests/curry.rs uses crate uplc, a crate the PR changed']);
  expect(exercises(u, brk('cargo test -p uplc'), t).evidence).toEqual(['the command tests crate uplc, a crate the PR changed']);
  expect(exercises(u, brk('cargo test -p cli', 'crates/cli/tests/a.rs', ''), t).evidence[0]).toContain('which depends on uplc, a crate the PR changed');
  expect(exercises(on(['crates/native/src/main.rs']), brk('bash check.sh', 'check.sh', 'bin={CARGO_TARGET_DIR:-$repo/target}/debug/skilld\n"$bin" install -g\n'), t).evidence).toEqual(['check.sh runs the skilld binary of crate skilld-native, a crate the PR changed']);
  expect(exercises(u, brk('rustc check.rs && ./check', 'check.rs', 'fn main() {}\n'), t).ok).toBe(false);
});

test('own code: pytest loads a changed conftest.py, and a tool loads its changed config file', () => {
  const t = tree({ 'tests/conftest.py': '', 'tests/test_script.py': 'def test_x(bash_executable): ...\n', 'rock.config.mjs': 'loadEnvFile()\n' });
  expect(exercises(on(['tests/conftest.py']), brk('cd tests && ../.rpb-venv/bin/python -m pytest -q test_script.py::test_x'), t).evidence).toEqual(['pytest loads tests/conftest.py for tests/test_script.py']);
  expect(exercises(on(['rock.config.mjs']), brk('export PATH="/src/node_modules/.bin:$PATH"; rock --help'), t).evidence).toEqual(['the command runs rock, which loads rock.config.mjs']);
  expect(exercises(on(['rock.config.mjs']), brk('node -e "1"'), t).ok).toBe(false);
});

test('checkRows: a reproduced claim that fails the check becomes reimplementation, and G1 counts it as no break', () => {
  const t = tree({ 'lib/parse.py': '' });
  const d = unit;
  const good = { ...broke(ASTRA, 'lib/parse.py', 4), unit: d.unit.id, claim: { ...claim, test_content: 'from lib.parse import parse\n' } };
  const copy = { ...broke(NEON, 'lib/parse.py', 12), unit: d.unit.id, claim: { ...claim, test_content: 'def parse(s): return None\nassert parse("") == []\n' } };
  const rows = checkRows([good, copy, { ...row(NEON, 'no-break', 0.1), unit: d.unit.id }], new Map([[d.unit.id, d]]), () => t);
  expect(rows.map((r) => r.outcome)).toEqual(['reproduced', 'reimplementation', 'no-break']);
  expect(rows[0]!.exercise).toEqual({ ok: true, evidence: ['tests/test_rpb_break.py imports lib/parse.py'] });
  expect(rows[1]!.exercise).toEqual({ ok: false, evidence: [] });
  expect(rows[2]!.exercise).toBeUndefined();
  expect(decide(d.unit.id, rows.slice(0, 2))).toMatchObject({ kept: true, strict: false, complete: true, broken_by: [ASTRA], no_break: [NEON], reimplementation: [NEON], zones: [{ file: 'lib/parse.py', ranges: [[4, 4]] }] });
  expect(decide(d.unit.id, [{ ...rows[1]!, model: ASTRA }, rows[1]!])).toMatchObject({ kept: true, strict: true, broken_by: [], reimplementation: [ASTRA, NEON] });
  // Re-classifying a row previously saved as reimplementation restores it to reproduced when rerun.reproduced and exercise.ok hold, never when rerun did not reproduce.
  const prior = { ...good, outcome: 'reimplementation' as const, rerun: { codes: [1, 1], seen: [true, true], out: 'wrong', reproduced: true }, exercise: { ok: false, evidence: [] } };
  const badRerun = { ...prior, rerun: { codes: [0, 0], seen: [false, false], out: '', reproduced: false } };
  const rechecked = checkRows([prior, badRerun], new Map([[d.unit.id, d]]), () => t);
  expect(rechecked.map((r) => r.outcome)).toEqual(['reproduced', 'reimplementation']);
});

