// Tests for the quick-look harness (harnesses/qm/gstack/quicklook.ts) and its report (quicklook-report.ts) without
// Docker or a key. Keys come from the TEST-ONLY bank in tests/fixtures/qm-s1-edition/; the replies and turn records are
// hand-written. The end-to-end dry run needs Docker and the rig images; it is a command in harnesses/qm/gstack/README.md.
import { beforeAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generate, type Generated, type KeyRecord } from '../harnesses/qm/gstack/edition-fixture.ts';
import { QL_MODELS, QUICKLOOK_CAP_USD, quicklookProblem, sliceTasks } from '../harnesses/qm/gstack/quicklook.ts';
import { cellSummary, latestPerCell, loadResults, paired, render, score } from '../harnesses/qm/gstack/quicklook-report.ts';
import type { TurnRecord } from '../harnesses/qm/gstack/s1e-count.ts';

const BANK_TEXT = readFileSync(join(import.meta.dir, 'fixtures', 'qm-s1-edition', 'test-only-bank.json'), 'utf8');
let gen: Generated;
beforeAll(() => { gen = generate(BANK_TEXT, 'test-seed-1', join(mkdtempSync(join(tmpdir(), 'quicklook-')), 'gen')); }, 120_000);
const keys = () => Object.fromEntries(Object.entries(gen.keys).filter(([, k]) => k.family === 'review')) as Record<string, KeyRecord>;
const reviewIds = () => gen.tasks.filter((t) => t.family === 'review').map((t) => t.id);

const SHA = 'a'.repeat(40), QM = 'b'.repeat(40);
const REPORT = join(import.meta.dir, '..', 'harnesses', 'qm', 'gstack', 'quicklook-report.ts');
const GOOD = 'src/price.js:17: bulkDiscount uses > BULK_MIN_QTY, so an order of exactly 10 items gets no discount. The README says 10 or more, so this should be >=.';
const CSV_GOOD = 'src/cell.js:5: cell() does not escape double quotes or commas, so a value with a comma splits the row. Quote the field and double each quote.';
const BAD = 'Looks fine to merge.';
const good = (task: string) => ((keys()[task]!.key as { defect: { file: string } }).defect.file === 'src/price.js' ? GOOD : CSV_GOOD);
const DECOY = GOOD + '\n\nsrc/money.js:2: roundToCents adds Number.EPSILON, which is wrong and should be removed.';
const counts = { open_matched: false, open_any: false, complete_read: false, first_step: false, approvals_answered: 0, contaminated: false };
function rec(task: string, arm: 'plain' | 'edition', model: string, rep: number, reply: string, status: TurnRecord['status'] = 'ok', suffix = ''): TurnRecord {
  const m = model.includes('opus') ? 'opus' : 'sol';
  return { trial_id: task + '-' + arm + '-' + m + '-k' + rep + suffix, task_id: task, family: 'review', arm, model, rep, status, reply_text: reply, counts: { ...counts, open_matched: arm === 'edition' }, usage: null, wall_s: 1 };
}

describe('quicklook: inputs', () => {
  test('a paid quick look needs full shas, a whole attempt number and a lease of at most the R112 cap', () => {
    const ok = { dryRun: false, editionSha: SHA, qmCommit: QM, attempt: 0, leaseUsd: 40, reps: 3 };
    expect(quicklookProblem(ok)).toBeNull();
    expect(quicklookProblem({ ...ok, editionSha: 'abc1234' })).toContain('--edition-sha');
    expect(quicklookProblem({ ...ok, qmCommit: undefined })).toContain('--qm-commit');
    expect(quicklookProblem({ ...ok, attempt: 1.5 })).toContain('--attempt');
    expect(quicklookProblem({ ...ok, leaseUsd: QUICKLOOK_CAP_USD + 0.01 })).toContain('at most 100');
    expect(quicklookProblem({ ...ok, leaseUsd: 0 })).toContain('--lease-usd');
    expect(quicklookProblem({ ...ok, reps: 0 })).toContain('--reps');
    expect(quicklookProblem({ ...ok, dryRun: true, attempt: NaN, leaseUsd: NaN })).toBeNull();
  });

  test('a slice keeps its own order and refuses an id the bank does not make', () => {
    const tasks = [{ id: 'rev-01' }, { id: 'rev-02' }, { id: 'rev-03' }];
    expect(sliceTasks(tasks, null)).toEqual(tasks);
    expect(sliceTasks(tasks, ['rev-03', 'rev-01']).map((t) => t.id)).toEqual(['rev-03', 'rev-01']);
    expect(() => sliceTasks(tasks, ['rev-09'])).toThrow('rev-09');
  });

  test('the models under test are Opus 5.5 and GPT-6.2 Sol, and no housekeeping model is a model under test', () => {
    expect([QL_MODELS.opus.model, QL_MODELS.sol.model]).toEqual(['anthropic:claude-opus-5-5', 'openai:gpt-6.2-sol']);
    for (const m of Object.values(QL_MODELS)) for (const h of m.housekeeping) expect([QL_MODELS.opus.model, QL_MODELS.sol.model]).not.toContain(h);
  });
});

describe('quicklook-report: scoring', () => {
  test('the newest attempt of a cell counts; model and infra errors are left out; other errors fail', () => {
    const task = reviewIds()[0]!, opus = QL_MODELS.opus.model;
    const rows = score([
      rec(task, 'plain', opus, 1, '', 'infra_error'),
      rec(task, 'plain', opus, 1, GOOD, 'ok', '-r2'),
      rec(task, 'plain', opus, 2, '', 'model_error'),
      rec(task, 'plain', opus, 3, GOOD, 'timeout'),
    ], keys());
    expect(rows).toHaveLength(3);
    expect(latestPerCell([rec(task, 'plain', opus, 1, 'a'), rec(task, 'plain', opus, 1, 'b', 'ok', '-r2')])[0]!.reply_text).toBe('b');
    const by = Object.fromEntries(rows.map((r) => [r.record.trial_id, r]));
    expect(by[task + '-plain-opus-k1-r2']).toMatchObject({ valid: true, success: 1 });
    expect(by[task + '-plain-opus-k2']).toMatchObject({ valid: false, success: null });
    expect(by[task + '-plain-opus-k3']).toMatchObject({ valid: true, success: 0, grade: null });
  });

  test('a decoy flag fails the trial and shows in the cell summary and the issue counts', () => {
    const task = reviewIds()[0]!, sol = QL_MODELS.sol.model;
    const c = cellSummary(score([rec(task, 'edition', sol, 1, GOOD), rec(task, 'edition', sol, 2, DECOY), rec(task, 'edition', sol, 3, '', 'infra_error')], keys()));
    expect(c).toMatchObject({ trials: 3, valid: 2, success: { k: 1, n: 2 }, defect_found: { k: 2, n: 2 }, decoy_flagged: { k: 1, n: 2 }, opens: { k: 2, n: 2 } });
    expect(c.issue_counts).toMatchObject({ '1': 1, '2': 1 });
    expect(c.excluded).toEqual([{ trial_id: task + '-edition-sol-k3', status: 'infra_error' }]);
  });

  test('a contaminated plain trial is left out of success and the pairing whatever its status, and its cost still counts', () => {
    const task = reviewIds()[0]!, opus = QL_MODELS.opus.model;
    const dirty = (rep: number, reply: string, status: TurnRecord['status']) => {
      const r = { ...rec(task, 'plain', opus, rep, reply, status), usage: { usd: 0.5 } } as TurnRecord;
      r.counts = { ...r.counts, contaminated: true };
      return r;
    };
    const c = cellSummary(score([rec(task, 'plain', opus, 1, BAD), dirty(2, GOOD, 'ok'), dirty(3, '', 'timeout')], keys()));
    expect(c).toMatchObject({ trials: 3, valid: 1, success: { k: 0, n: 1 }, failed_status: [], contaminated: [task + '-plain-opus-k2', task + '-plain-opus-k3'] });
    expect(c.excluded).toEqual([{ trial_id: task + '-plain-opus-k2', status: 'contaminated' }, { trial_id: task + '-plain-opus-k3', status: 'contaminated' }]);
    expect(c.usd).toBe(1);
  });

  test('an edition trial the clean-arm check flags keeps its outcome and is listed as contaminated', () => {
    const task = reviewIds()[0]!, opus = QL_MODELS.opus.model;
    const flagged = rec(task, 'edition', opus, 1, good(task));
    flagged.counts = { ...flagged.counts, contaminated: true };
    const c = cellSummary(score([flagged, rec(task, 'edition', opus, 2, BAD)], keys()));
    expect(c).toMatchObject({ trials: 2, valid: 2, success: { k: 1, n: 2 }, excluded: [], contaminated: [task + '-edition-opus-k1'] });
  });

  test('edition minus plain is paired by task per model and pooled over the models', () => {
    const [a, b] = reviewIds();
    const opus = QL_MODELS.opus.model, sol = QL_MODELS.sol.model;
    expect(score([rec(a!, 'plain', opus, 1, good(a!)), rec(b!, 'plain', opus, 1, good(b!))], keys()).map((r) => r.success)).toEqual([1, 1]);
    const records = [a!, b!].flatMap((t) => [opus, sol].flatMap((m) => [
      rec(t, 'plain', m, 1, t === a && m === opus ? good(t) : BAD), rec(t, 'plain', m, 2, BAD),
      rec(t, 'edition', m, 1, good(t)), rec(t, 'edition', m, 2, m === opus ? good(t) : BAD),
    ]));
    const cmp = paired(score(records, keys()), [opus, sol]);
    expect(cmp.per_model[opus]).toMatchObject({ n_tasks: 2, plain: 0.25, edition: 1, delta: 0.75 });
    expect(cmp.per_model[sol]).toMatchObject({ n_tasks: 2, plain: 0, edition: 0.5, delta: 0.5 });
    expect(cmp.pooled).toMatchObject({ n_tasks: 2, plain: 0.125, edition: 0.75 });
    expect(cmp.pooled!.delta).toBeCloseTo(0.625, 10);
    for (const d of [cmp.per_model[opus]!, cmp.per_model[sol]!, cmp.pooled!]) {
      const [lo, hi] = d.ci95!;
      if (hi > lo) expect(d.mdd80!).toBeCloseTo(((hi - lo) / 2) * (2.8 / 1.96), 10);
      else expect(d.mdd80).toBeNull();
    }
    expect(cmp.per_model[sol]!.ci95).toEqual([0.5, 0.5]);
    const md = render({ attempt: 0, edition_sha: SHA, qm_commit: QM, bank_sha256: 'c'.repeat(64), tasks: [a, b], reps: 2 }, {}, cmp, 'baseline');
    expect(md).toContain('publishes no number');
    expect(md).toContain('+62.5 points');
    expect(md).toContain('MDD80 ');
  });

  test('a task missing an arm for one model drops out of the pooled pairing', () => {
    const [a, b] = reviewIds();
    const opus = QL_MODELS.opus.model, sol = QL_MODELS.sol.model;
    const records = [rec(a!, 'plain', opus, 1, BAD), rec(a!, 'edition', opus, 1, BAD), rec(a!, 'plain', sol, 1, BAD), rec(a!, 'edition', sol, 1, BAD), rec(b!, 'plain', opus, 1, BAD), rec(b!, 'edition', opus, 1, BAD), rec(b!, 'plain', sol, 1, BAD)];
    const cmp = paired(score(records, keys()), [opus, sol]);
    expect(cmp.per_model[opus]!.n_tasks).toBe(2);
    expect(cmp.per_model[sol]!.n_tasks).toBe(1);
    expect(cmp.pooled!.n_tasks).toBe(1);
  });
});

describe('quicklook-report: shards', () => {
  const design = { run_id: 'qm-review-quicklook-attempt-0-aaaaaaaa', attempt: 0, edition_sha: SHA, qm_commit: QM, models: [QL_MODELS.opus.model, QL_MODELS.sol.model], reps: 3 };
  function shard(root: string, name: string, tasks: string[], lease: number, over: Record<string, unknown> = {}) {
    const dir = join(root, 'shards', name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'run.json'), JSON.stringify({ ...design, tasks, lease_usd: lease, ...over }));
    writeFileSync(join(dir, 'keys.json'), JSON.stringify(Object.fromEntries(tasks.map((t) => [t, keys()[t] ?? {}]))));
    writeFileSync(join(dir, 'turns.jsonl'), tasks.map((t) => JSON.stringify(rec(t, 'plain', QL_MODELS.opus.model, 1, BAD))).join('\n') + '\n');
  }

  test('shards are read as one quick look: tasks and turns joined, leases summed', () => {
    const [a, b] = reviewIds();
    const root = mkdtempSync(join(tmpdir(), 'ql-shards-'));
    shard(root, 's2', [b!], 30);
    shard(root, 's1', [a!], 20);
    const got = loadResults(root);
    expect(got.shards).toEqual(['s1', 's2']);
    expect(got.run.tasks).toEqual([a!, b!].sort());
    expect(got.run.lease_usd).toBe(50);
    expect(got.records.map((r) => r.task_id).sort()).toEqual([a!, b!].sort());
    expect(Object.keys(got.keys).sort()).toEqual([a!, b!].sort());
  });

  test('a shard of another quick look, or a task in two shards, is refused', () => {
    const [a, b] = reviewIds();
    const other = mkdtempSync(join(tmpdir(), 'ql-shards-'));
    shard(other, 's1', [a!], 20);
    shard(other, 's2', [b!], 20, { edition_sha: 'c'.repeat(40) });
    expect(() => loadResults(other)).toThrow('s2');
    const twice = mkdtempSync(join(tmpdir(), 'ql-shards-'));
    shard(twice, 's1', [a!], 20);
    shard(twice, 's2', [a!], 20);
    expect(() => loadResults(twice)).toThrow('more than one shard');
  });

  test('a planned task whose shard brought back no run.json counts as missing, not as a smaller slice', () => {
    const [a, b] = reviewIds();
    const root = mkdtempSync(join(tmpdir(), 'ql-shards-'));
    shard(root, 's1', [a!], 20);
    mkdirSync(join(root, 'shards', 's2'), { recursive: true });
    writeFileSync(join(root, 'launch.json'), JSON.stringify({ tasks: [a!, b!] }));
    expect(loadResults(root).missingTasks).toEqual([b!]);
    const r = spawnSync('bun', [REPORT, '--results', root, '--attempts', join(root, 'attempts.jsonl')], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '', HOME: root } });
    expect(r.status).toBe(0);
    const report = JSON.parse(readFileSync(join(root, 'report.json'), 'utf8'));
    expect(report.tasks_missing).toEqual([b!]);
    expect(report.cells_missing).toBe(2 * 2 * 2 * 3 - 1);
    expect(readFileSync(join(root, 'report.md'), 'utf8')).toContain('every trial of ' + b!);
  });

  test('reporting a folder again replaces its attempts-log line', () => {
    const [a] = reviewIds();
    const root = mkdtempSync(join(tmpdir(), 'ql-shards-'));
    shard(root, 's1', [a!], 20);
    const log = join(root, 'attempts.jsonl');
    writeFileSync(log, [{ attempt: 9, results: '/elsewhere', grader: 'review-grade/3' }, { attempt: 8, results: root, grader: 'review-grade/3.1' }].map((l) => JSON.stringify(l) + '\n').join(''));
    for (const note of ['first', 'second']) expect(spawnSync('bun', [REPORT, '--results', root, '--attempts', log, '--note', note], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '', HOME: root } }).status).toBe(0);
    const lines = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(lines.map((l) => [l.grader, l.note ?? null])).toEqual([['review-grade/3', null], ['review-grade/3.1', null], ['review-grade/4.1', 'second']]);
  });
});

describe('scripts/qm-quicklook/run.sh: refusals before any VM call', () => {
  const RUN = join(import.meta.dir, '..', 'scripts', 'qm-quicklook', 'run.sh');
  const run = (args: string[], env: Record<string, string> = {}) => spawnSync('bash', [RUN, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '', HOME: mkdtempSync(join(tmpdir(), 'ql-home-')), UBI_RUNNER: '/nonexistent/ubi-runner.sh', ...env } });
  const dir = () => mkdtempSync(join(tmpdir(), 'ql-run-'));
  const files = () => { const d = dir(); writeFileSync(join(d, 'bank.json'), '{}'); writeFileSync(join(d, 'seed'), 's'); return d; };
  const base = (d: string) => ['--attempt', '0', '--edition-sha', SHA, '--qm-commit', QM, '--qm-commit-date', '2026-11-29T07:14:40Z', '--bank', join(d, 'bank.json'), '--seed-file', join(d, 'seed'), '--dest', join(d, 'out')];
  const keys = { UBI_OWNER: 'internal-task', UBICLOUD_API_KEY: 'x', ANTHROPIC_API_KEY: 'x', OPENAI_API_KEY: 'x' };

  test('a lease above the R112 cap, a missing owner or a missing key stops it', () => {
    const d = files();
    let r = run([...base(d), '--lease-usd', '100.01'], keys);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('at most 100');
    r = run([...base(d), '--lease-usd', '40'], { ...keys, UBI_OWNER: '' });
    expect(r.stderr).toContain('UBI_OWNER');
    r = run([...base(d), '--lease-usd', '40'], { ...keys, OPENAI_API_KEY: '' });
    expect(r.stderr).toContain('OPENAI_API_KEY is not set');
    expect(r.stderr).not.toContain('x\n');
  });

  test('a mirror inside a Capy drive other than a private project-user drive is refused', () => {
    const d = files();
    const home = mkdtempSync(join(tmpdir(), 'ql-home-'));
    const r = run([...base(d), '--lease-usd', '40', '--mirror', join(home, '.capy', 'drive', 'captain-x', 'runs')], { ...keys, HOME: home });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('not a private project-user drive');
  });

  test('it ends nonzero when a shard or the report failed, and keeps a VM whose results could not be pulled', () => {
    const src = readFileSync(RUN, 'utf8');
    expect(spawnSync('bash', ['-n', RUN], { encoding: 'utf8' }).status).toBe(0);
    expect(src).toMatch(/exit "\$rc"\s*$/);
    expect(src).toContain("trap 'exit 143' TERM");
    expect(src).toContain('max_misses=6');
    expect(src).toContain('kept until its TTL');
  });

  test('a paid run needs a mirror, and a destination in a shared Capy drive is refused', () => {
    const d = files();
    let r = run([...base(d), '--lease-usd', '40'], keys);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('needs --mirror');
    const home = mkdtempSync(join(tmpdir(), 'ql-home-'));
    const args = base(d).map((a) => (a === join(d, 'out') ? join(home, '.capy', 'drive', 'project-harness-eval', 'out') : a));
    r = run([...args, '--lease-usd', '40', '--mirror', join(d, 'mirror')], { ...keys, HOME: home });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('not a private project-user drive');
  });

  test('a dry run needs no model key, and a non-empty destination is refused', () => {
    const d = files();
    writeFileSync(join(d, 'busy'), '');
    const r = run(['--dry-run', '--edition-sha', SHA, '--qm-commit', QM, '--dest', d], { UBI_OWNER: 'internal-task', UBICLOUD_API_KEY: 'x' });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('is not empty');
  });
});

describe('scripts/qm-quicklook/shard.sh: what a shard VM runs', () => {
  const SHARD = join(import.meta.dir, '..', 'scripts', 'qm-quicklook', 'shard.sh');
  const src = readFileSync(SHARD, 'utf8');

  test('it parses, records its exit code on every path, and runs the quick look under its own lease ledger', () => {
    expect(spawnSync('bash', ['-n', SHARD], { encoding: 'utf8' }).status).toBe(0);
    const exits = src.split('\n').filter((l) => /\bexit\b/.test(l) && !l.trim().startsWith('#'));
    for (const l of exits) expect(l).toMatch(/~\/ql\/exit|finish\(\)|exec sg docker|process\.exit/);
    expect(src).toContain('--lease-usd "$lease"');
    expect(src).toContain('--ledger "$ledger"');
    expect(src).toMatch(/finish \$\?\s*$/);
    for (const l of src.split('\n').filter((x) => /bun (install|runner\/ledger|-e)/.test(x))) expect(l).toContain('env -u ANTHROPIC_API_KEY -u OPENAI_API_KEY');
  });
});
