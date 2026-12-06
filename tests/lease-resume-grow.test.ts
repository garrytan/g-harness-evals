// Value: protects=HE-BUDGET-001 recovery (--resume --lease-usd <new> after set-cap) atomically extends an open budget
// lease strictly upward within the ledger's remaining program cap with lease_extensions auditability and $0.000000
// trial-to-ledger reconciliation, while keeping non-resume mismatches, shrinks, over-cap raises, closed leases, and
// output-cap mismatches fail-closed, and keeping fanout.sh / stage_ledger.py stage-cap sums accurate after a grown resume;
// fails_when=non-resume openLease accepts a mismatched amount, --resume --lease-usd fails with HE-PROXY-003 after set-cap,
// a lease grows past remaining program cap or scavenges closed-lease headroom, a lease shrinks below committed spend or
// current budget, a closed lease reopens, reconciliation drifts, or a grown resume is undercounted against stage_cap_usd;
// why_new=owner-identity-b2-2026-12 codex-sol-n cap stop could not resume after set-cap;
// seam=real SQLite ledger, real metering-proxy.ts subprocess, real executeRun + serve-adapter.ts + fake Anthropic HTTP server,
// and real fanout.sh / stage_ledger.py on a throwaway git repo with fake UBI_RUNNER; no_claim=live provider billing or VMs.

import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { GradeResult } from '../runner/contracts.ts';
import { RunnerError } from '../runner/errors.ts';
import {
  BudgetExceededError,
  BudgetRun,
  closeLedgers,
  closeRun,
  ledgerStatus,
  priceRequest,
  reservationUsd,
  setProgramCap,
  usageCost,
  verifyLedger,
} from '../runner/ledger/budget-ledger.ts';
import type { UsageLine } from '../runner/proxy/metering-proxy.ts';
import { buildManifest, loadPrereg, type Cell, type Prereg } from '../runner/run.ts';
import { RunProxy } from '../runner/trial/proxy.ts';
import { RUN_EXIT, executeRun, readRecords } from '../runner/trial/run.ts';
import { summarizeLedger, summarizeTrials } from '../scripts/reconcile-provider.ts';

const ROOT = resolve(import.meta.dir, '..');
const FIXTURES = join(ROOT, 'tests', 'fixtures');
const tmp = mkdtempSync(join(tmpdir(), 'he-lease-grow-'));
let seq = 0;
const ledgerFile = (tag = 'l') => join(tmp, `${tag}-${++seq}.sqlite`);

afterAll(() => {
  closeLedgers();
  rmSync(tmp, { recursive: true, force: true });
});

describe('BudgetRun.openLease atomic lease extension on --resume', () => {
  beforeEach(() => closeLedgers());

  test('normal openLease mismatch without allowGrow still fails closed on both higher and lower amounts', () => {
    const path = ledgerFile('no-grow');
    const first = BudgetRun.openLease({ runId: 'run-a', leaseUsd: 8, ledgerPath: path, maxOutputTokens: 128_000 });
    const r = first.reserve(2, 'prior call');
    first.settle(r, { usd: 1.5, input_tokens: 1000, output_tokens: 200 });
    setProgramCap({ ledgerPath: path, programCapUsd: 14, reason: 'owner approved +$6' });

    expect(() => BudgetRun.openLease({ runId: 'run-a', leaseUsd: 12, ledgerPath: path, maxOutputTokens: 128_000 }))
      .toThrow(/lease run-a was opened for \$8\.00, not \$12\.00/);
    expect(() => BudgetRun.openLease({ runId: 'run-a', leaseUsd: 4, ledgerPath: path, maxOutputTokens: 128_000 }))
      .toThrow(/lease run-a was opened for \$8\.00, not \$4\.00/);

    expect(ledgerStatus({ ledgerPath: path, runId: 'run-a' }).run!.budget_usd).toBeCloseTo(8, 9);
    expect(BudgetRun.leaseExtensions(path, 'run-a')).toEqual([]);
    expect(verifyLedger(path)).toMatchObject({ ok: true, problems: [] });
  });

  test('set-cap + allowGrow atomically extends the lease within cap, preserves committed spend, and audits extensions', () => {
    const path = ledgerFile('grow-ok');
    const first = BudgetRun.openLease({ runId: 'run-grow', leaseUsd: 8, ledgerPath: path, maxOutputTokens: 128_000 });
    const e1 = first.reserve(7.9, 'before cap stop');
    first.settle(e1, { usd: 7.9, input_tokens: 50_000, output_tokens: 10_000 });
    expect(() => first.reserve(0.4, 'hits $8 lease')).toThrow(/over its \$8\.00 budget/);

    // Growing before set-cap fails closed and names the exact CLI command.
    expect(() => BudgetRun.openLease({ runId: 'run-grow', leaseUsd: 12, ledgerPath: path, maxOutputTokens: 128_000, allowGrow: true }))
      .toThrow(/exceeds the \$8\.00 program cap.*bun runner\/ledger\/budget-ledger\.ts set-cap/);
    expect(ledgerStatus({ ledgerPath: path, runId: 'run-grow' }).run!.budget_usd).toBeCloseTo(8, 9);
    expect(BudgetRun.leaseExtensions(path, 'run-grow')).toEqual([]);

    // Raise program cap to $14, then grow lease to $12 (leaving $2 unused headroom in cap).
    setProgramCap({ ledgerPath: path, programCapUsd: 14, reason: 'owner approved +$6' });
    const logs: string[] = [];
    const resumed = BudgetRun.openLease({
      runId: 'run-grow',
      leaseUsd: 12,
      ledgerPath: path,
      maxOutputTokens: 128_000,
      allowGrow: true,
      log: (l) => logs.push(l),
    });
    expect(resumed.budgetUsd).toBeCloseTo(12, 9);
    expect(logs.some((l) => l.includes('extended lease run-grow from $8.00 to $12.00'))).toBe(true);

    // Prior committed spend ($7.90) is preserved; $4.00 fits under $12, $4.20 does not.
    const e2 = resumed.reserve(4.0, 'after resume');
    expect(() => resumed.reserve(0.2, 'over $12 lease')).toThrow(/over its \$12\.00 budget/);
    resumed.settle(e2, { usd: 3.1, input_tokens: 20_000, output_tokens: 5_000 });

    // Second extension $12 -> $14 succeeds; re-opening at $14 is idempotent with no extra row.
    const again = BudgetRun.openLease({ runId: 'run-grow', leaseUsd: 14, ledgerPath: path, maxOutputTokens: 128_000, allowGrow: true });
    expect(again.budgetUsd).toBeCloseTo(14, 9);
    BudgetRun.openLease({ runId: 'run-grow', leaseUsd: 14, ledgerPath: path, maxOutputTokens: 128_000, allowGrow: true });

    // Exceeding $14 program cap still fails closed.
    expect(() => BudgetRun.openLease({ runId: 'run-grow', leaseUsd: 14.01, ledgerPath: path, maxOutputTokens: 128_000, allowGrow: true }))
      .toThrow(/exceeds the \$14\.00 program cap/);

    const exts = BudgetRun.leaseExtensions(path, 'run-grow');
    expect(exts).toHaveLength(2);
    expect(exts[0]).toMatchObject({ run_id: 'run-grow', previous_budget_usd: 8, new_budget_usd: 12, program_cap_usd: 14 });
    expect(exts[0]!.committed_usd).toBeCloseTo(7.9, 9);
    expect(exts[1]).toMatchObject({ run_id: 'run-grow', previous_budget_usd: 12, new_budget_usd: 14, program_cap_usd: 14 });
    expect(exts[1]!.committed_usd).toBeCloseTo(11.0, 9);

    const status = ledgerStatus({ ledgerPath: path, runId: 'run-grow' });
    expect(status.run!.budget_usd).toBeCloseTo(14, 9);
    expect(status.run!.committed_usd).toBeCloseTo(11.0, 9);
    expect(verifyLedger(path)).toMatchObject({ ok: true, problems: [] });
  });

  test('parent envelope accounts for closed prior leases and overshoots so a resume cannot scavenge headroom', () => {
    // Case A: preflight ($0.05, closed, spent $0.001) + main ($8.00, open). Program cap starts at $8.05.
    const prePath = ledgerFile('preflight-env');
    const pre = BudgetRun.openLease({ runId: 'r-preflight', leaseUsd: 0.05, ledgerPath: prePath });
    pre.settle(pre.reserve(0.01, 'embed probe'), { usd: 0.001, input_tokens: 10, output_tokens: 0 });
    closeRun(prePath, 'r-preflight');
    const main = BudgetRun.openLease({ runId: 'r', leaseUsd: 8, ledgerPath: prePath });
    main.settle(main.reserve(7.5, 'trials'), { usd: 7.5, input_tokens: 1000, output_tokens: 500 });
    expect(ledgerStatus({ ledgerPath: prePath }).totals.program_cap_usd).toBeCloseTo(8.05, 9);

    // Operator sets cap to $14.00 (forgetting $0.05 preflight): $14.00 fails, $13.95 succeeds.
    setProgramCap({ ledgerPath: prePath, programCapUsd: 14, reason: 'raise to 14' });
    expect(() => BudgetRun.openLease({ runId: 'r', leaseUsd: 14, ledgerPath: prePath, allowGrow: true }))
      .toThrow(/other leases reserve \$0\.05, leaving at most \$13\.95 for this lease.*--program-cap-usd 14\.05/);
    const ok1395 = BudgetRun.openLease({ runId: 'r', leaseUsd: 13.95, ledgerPath: prePath, allowGrow: true });
    expect(ok1395.budgetUsd).toBeCloseTo(13.95, 9);

    // Case B: closed rerun-1 ($5 lease, spent only $1) + open rerun-2 ($5 lease, cap $10).
    // Without set-cap, rerun-2 cannot scavenge rerun-1's $4 unspent headroom.
    const multiPath = ledgerFile('multi-env');
    const r1 = BudgetRun.openLease({ runId: 'rerun-1', leaseUsd: 5, ledgerPath: multiPath });
    r1.settle(r1.reserve(1, 'small'), { usd: 1, input_tokens: 10, output_tokens: 5 });
    const r2 = BudgetRun.openLease({ runId: 'rerun-2', leaseUsd: 5, ledgerPath: multiPath, newRun: true });
    r2.settle(r2.reserve(4, 'r2 work'), { usd: 4, input_tokens: 10, output_tokens: 5 });
    expect(() => BudgetRun.openLease({ runId: 'rerun-2', leaseUsd: 6, ledgerPath: multiPath, allowGrow: true }))
      .toThrow(/exceeds the \$10\.00 program cap.*other leases reserve \$5\.00/);

    setProgramCap({ ledgerPath: multiPath, programCapUsd: 12, reason: 'approved +$2' });
    expect(() => BudgetRun.openLease({ runId: 'rerun-2', leaseUsd: 7.01, ledgerPath: multiPath, allowGrow: true }))
      .toThrow(/exceeds the \$12\.00 program cap/);
    expect(BudgetRun.openLease({ runId: 'rerun-2', leaseUsd: 7, ledgerPath: multiPath, allowGrow: true }).budgetUsd).toBeCloseTo(7, 9);

    // Case C: another closed lease overshot its $5 budget to $5.50; envelope counts max(budget, committed) = $5.50.
    const overPath = ledgerFile('overshoot-env');
    const o1 = BudgetRun.openLease({ runId: 'over-1', leaseUsd: 5, ledgerPath: overPath });
    o1.settle(o1.reserve(4, 'overshot'), { usd: 5.5, input_tokens: 100, output_tokens: 100 });
    BudgetRun.openLease({ runId: 'over-2', leaseUsd: 5, ledgerPath: overPath, newRun: true });
    setProgramCap({ ledgerPath: overPath, programCapUsd: 11, reason: 'raise to 11' });
    expect(() => BudgetRun.openLease({ runId: 'over-2', leaseUsd: 5.6, ledgerPath: overPath, allowGrow: true }))
      .toThrow(/other leases reserve \$5\.50, leaving at most \$5\.50/);
    expect(BudgetRun.openLease({ runId: 'over-2', leaseUsd: 5.5, ledgerPath: overPath, allowGrow: true }).budgetUsd).toBeCloseTo(5.5, 9);
    expect(verifyLedger(overPath)).toMatchObject({ ok: true, problems: [] });
  });

  test('shrinking a lease, setting below committed spend, closed lease, and output-cap mismatch all fail closed', () => {
    const path = ledgerFile('shrink-and-guards');
    const run = BudgetRun.openLease({ runId: 'run-s', leaseUsd: 8, ledgerPath: path, maxOutputTokens: 64_000 });
    run.settle(run.reserve(5, 'spent'), { usd: 5, input_tokens: 1000, output_tokens: 500 });
    setProgramCap({ ledgerPath: path, programCapUsd: 20, reason: 'headroom' });

    // Shrink below committed spend ($4 < $5).
    expect(() => BudgetRun.openLease({ runId: 'run-s', leaseUsd: 4, ledgerPath: path, maxOutputTokens: 64_000, allowGrow: true }))
      .toThrow(/cannot set lease run-s to \$4\.00: the lease has already committed \$5\.000000/);

    // Shrink above committed spend but below current lease ($6 < $8).
    expect(() => BudgetRun.openLease({ runId: 'run-s', leaseUsd: 6, ledgerPath: path, maxOutputTokens: 64_000, allowGrow: true }))
      .toThrow(/cannot shrink lease run-s from \$8\.00 to \$6\.00/);

    // Output-cap mismatch rejects before mutating budget_usd or lease_extensions.
    expect(() => BudgetRun.openLease({ runId: 'run-s', leaseUsd: 12, ledgerPath: path, maxOutputTokens: 128_000, allowGrow: true }))
      .toThrow(/output cap of 64000, not 128000/);
    expect(ledgerStatus({ ledgerPath: path, runId: 'run-s' }).run!.budget_usd).toBeCloseTo(8, 9);
    expect(BudgetRun.leaseExtensions(path, 'run-s')).toEqual([]);

    // Growing above budget_usd into a value still below an overshot committed_usd fails closed.
    const overPath = ledgerFile('overshoot-self');
    const overRun = BudgetRun.openLease({ runId: 'run-over', leaseUsd: 8, ledgerPath: overPath });
    overRun.settle(overRun.reserve(7, 'overshoot'), { usd: 9.5, input_tokens: 1000, output_tokens: 500 });
    setProgramCap({ ledgerPath: overPath, programCapUsd: 15, reason: 'raise' });
    expect(() => BudgetRun.openLease({ runId: 'run-over', leaseUsd: 9, ledgerPath: overPath, allowGrow: true }))
      .toThrow(/cannot set lease run-over to \$9\.00: the lease has already committed \$9\.500000/);
    expect(BudgetRun.openLease({ runId: 'run-over', leaseUsd: 10, ledgerPath: overPath, allowGrow: true }).budgetUsd).toBeCloseTo(10, 9);

    // Closed lease never reopens even with allowGrow.
    closeRun(path, 'run-s');
    expect(() => BudgetRun.openLease({ runId: 'run-s', leaseUsd: 12, ledgerPath: path, maxOutputTokens: 64_000, allowGrow: true }))
      .toThrow(/never reopened/);
  });

  test('pre-existing schema-2 ledger without lease_extensions table upgrades cleanly on extend and verifies', () => {
    const path = ledgerFile('legacy-v2');
    const run = BudgetRun.openLease({ runId: 'legacy-run', leaseUsd: 8, ledgerPath: path });
    run.settle(run.reserve(3, 'prior'), { usd: 3, input_tokens: 100, output_tokens: 50 });
    closeLedgers();
    const db = new Database(path, { readwrite: true });
    db.exec('DROP TABLE lease_extensions');
    db.close();
    expect(BudgetRun.leaseExtensions(path, 'legacy-run')).toEqual([]);
    expect(verifyLedger(path)).toMatchObject({ ok: true, problems: [] });

    setProgramCap({ ledgerPath: path, programCapUsd: 14, reason: 'upgrade test' });
    const extended = BudgetRun.openLease({ runId: 'legacy-run', leaseUsd: 12, ledgerPath: path, allowGrow: true });
    expect(extended.budgetUsd).toBeCloseTo(12, 9);
    expect(BudgetRun.leaseExtensions(path, 'legacy-run')).toHaveLength(1);
    expect(verifyLedger(path)).toMatchObject({ ok: true, problems: [] });
  });
});

describe('end-to-end HE-BUDGET-001 -> set-cap -> --resume --lease-usd recovery', () => {
  const PROXY_ENV = { PATH: process.env.PATH, HOME: process.env.HOME, ANTHROPIC_API_KEY: 'placeholder-anthropic', OPENAI_API_KEY: 'placeholder-openai' };
  const stubGrade = (): GradeResult => ({ grade: 'pass', predicates: [], consent_violation: false, approval_stop: false, effects: [] });

  test('cap stop prints exact set-cap + --resume --lease-usd command, non-resume fails with HE-PROXY-003, and set-cap + --resume finishes with $0.000000 reconciliation diff', async () => {
    const dir = join(tmp, 'e2e-cap-resume');
    const tasksRoot = join(dir, 'tasks');
    const ids = ['fx-cap-1', 'fx-cap-2', 'fx-cap-3'];
    for (const id of ids) {
      const tdir = join(tasksRoot, 'multiuser', 'dev', id);
      mkdirSync(tdir, { recursive: true });
      writeFileSync(join(tdir, 'task.toml'), `id = "${id}"
slice = "multiuser"
split = "dev"
time_budget_s = 20
actors = ["dana-okafor"]

[[turns]]
actor = "dana-okafor"
channel = "north-team"
text = "call the model [fx:model]"

[predicates]
required = []
forbidden_effects = []
`);
    }

    // Price a single call's actual cost and worst-case reservation on claude-sonnet-5-5 at maxOutputTokens=4096.
    // Fixture serve-adapter sends max_tokens=16; with output_tokens=1000 and input_tokens=10000, each completed call
    // settles to ~$0.045 while worst-case reservation with max_tokens=16 is ~$0.005. Set initial lease so trial 1
    // finishes (~$0.045) and trial 2's call is refused (HE-BUDGET-001) before trial 3 starts.
    const USAGE = { input_tokens: 20_000, output_tokens: 2_000 };
    const priced = priceRequest('https://api.anthropic.com/v1/messages', { model: 'claude-sonnet-5-5', max_tokens: 16, messages: [{ role: 'user', content: 'x'.repeat(200) }] })!;
    const callCost = usageCost(priced, { usage: USAGE })!.usd;
    const perCallRes = reservationUsd({ ...priced, inputTokens: 1000 });
    // Size initial lease strictly between callCost and callCost + min reservation so trial 1 finishes and settles cleanly,
    // trial 2's call is refused (HE-BUDGET-001, cap_stop), and trial 3 stays unstarted for --resume.
    const initialLease = Number((callCost + 0.0001).toFixed(6));
    expect(perCallRes).toBeGreaterThan(0.0002);

    const cell: Cell = {
      id: 'fx', harness: '_fixture', model: 'anthropic:claude-sonnet-5-5', slice: 'multiuser', split: 'dev', repetitions: 1, tasks: ids,
      ceiling: { input_tokens: 20_000, output_tokens: 2_000 }, harness_mode: 'process', adapter: join(FIXTURES, 'serve-adapter.ts'),
    };
    const runId = 'e2e-lease-grow';
    const runDir = join(dir, 'results');
    mkdirSync(runDir, { recursive: true });
    const preregFile = join(runDir, 'prereg.json');
    writeFileSync(preregFile, JSON.stringify({
      schema_version: 1, run_id: runId, question: 'fixture', tasks: {}, cells: [cell],
      wall_clock_s: { multiuser: 120 }, spend_cap_usd: initialLease, drop_order: [], minimum_v01: [],
    } satisfies Prereg));
    const { prereg, sha256 } = loadPrereg(preregFile);
    const manifest = buildManifest(prereg, sha256, '2026-12-06T00:00:00Z', { tasksRoot });
    const manifestPath = join(runDir, 'manifest.json');
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

    let upstreamCalls = 0;
    const fake = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: () => {
        upstreamCalls++;
        return Response.json({
          id: `msg_${upstreamCalls}`, type: 'message', role: 'assistant', model: 'claude-sonnet-5-5',
          content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: USAGE,
        });
      },
    });
    const ledgerPath = join(runDir, 'ledger.sqlite');
    const stderrLines: string[] = [];
    const origError = console.error;
    try {
      // 1. Initial run hits HE-BUDGET-001 on trial 2 and exits 3 with --stop-on-cap.
      console.error = (...a: unknown[]) => { stderrLines.push(a.map(String).join(' ')); };
      const first = await executeRun(manifest, manifestPath, {
        harnessMode: 'process', preamblePath: join(FIXTURES, 'preamble.md'), grade: stubGrade, proxyEnv: PROXY_ENV,
        leaseUsd: initialLease, maxOutputTokens: 4096, stopOnCap: true, turnGraceS: 1, stopGraceS: 2, readyTimeoutS: 20,
        repoRoot: ROOT, proxyUpstream: { anthropic: `http://127.0.0.1:${fake.port}` },
      });
      console.error = origError;

      expect(first.exit).toBe(RUN_EXIT.capStop);
      expect(first.cap_stop).toBe(true);
      expect(readRecords(runDir)).toHaveLength(2);
      expect(readRecords(runDir)[0]!.termination).toBe('completed');
      expect(readRecords(runDir)[1]!.cap_stop).toBe(true);
      expect(upstreamCalls).toBe(1);

      const budgetErr = stderrLines.find((l) => l.startsWith('HE-BUDGET-001'));
      expect(budgetErr).toBeDefined();
      expect(budgetErr).toContain(`bun runner/ledger/budget-ledger.ts set-cap --budget-ledger ${ledgerPath} --program-cap-usd <new-cap>`);
      expect(budgetErr).toContain('--resume --lease-usd <new-lease>');

      // 2. Resuming with a higher lease BEFORE set-cap fails closed with HE-PROXY-003.
      let beforeCapErr: unknown = null;
      await executeRun(manifest, manifestPath, {
        harnessMode: 'process', preamblePath: join(FIXTURES, 'preamble.md'), grade: stubGrade, proxyEnv: PROXY_ENV,
        resume: true, leaseUsd: 0.2, maxOutputTokens: 4096, stopOnCap: true, turnGraceS: 1, stopGraceS: 2, readyTimeoutS: 20,
        repoRoot: ROOT, proxyUpstream: { anthropic: `http://127.0.0.1:${fake.port}` },
      }).catch((e) => { beforeCapErr = e; });
      expect(beforeCapErr).toBeInstanceOf(RunnerError);
      expect((beforeCapErr as RunnerError).code).toBe('HE-PROXY-003');
      expect((beforeCapErr as Error).message).toContain('exceeds the');

      // 3. Run the exact documented CLI command to raise the ledger cap to $0.50.
      const setCapCli = spawnSync(process.execPath, [
        'runner/ledger/budget-ledger.ts', 'set-cap',
        '--budget-ledger', ledgerPath,
        '--program-cap-usd', '0.5',
        '--reason', 'owner approved +$0.454',
      ], { cwd: ROOT, encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: tmp } });
      expect(setCapCli.status, setCapCli.stderr).toBe(0);

      // 4. Non-resume RunProxy.start with a mismatched higher lease STILL fails closed with HE-PROXY-003.
      let nonResumeErr: unknown = null;
      await RunProxy.start({
        runId, runDir, ledgerPath, leaseUsd: 0.25, allowModels: ['anthropic:claude-sonnet-5-5'], maxOutputTokens: 4096,
        reachableFromContainers: false, env: PROXY_ENV, upstream: { anthropic: `http://127.0.0.1:${fake.port}` },
      }).catch((e) => { nonResumeErr = e; });
      expect(nonResumeErr).toBeInstanceOf(RunnerError);
      expect((nonResumeErr as RunnerError).code).toBe('HE-PROXY-003');
      expect((nonResumeErr as Error).message).toContain('was opened for');

      // 5. Resuming with a lease below committed spend fails closed with HE-PROXY-003.
      let shrinkErr: unknown = null;
      await executeRun(manifest, manifestPath, {
        harnessMode: 'process', preamblePath: join(FIXTURES, 'preamble.md'), grade: stubGrade, proxyEnv: PROXY_ENV,
        resume: true, leaseUsd: 0.01, maxOutputTokens: 4096, stopOnCap: true, turnGraceS: 1, stopGraceS: 2, readyTimeoutS: 20,
        repoRoot: ROOT, proxyUpstream: { anthropic: `http://127.0.0.1:${fake.port}` },
      }).catch((e) => { shrinkErr = e; });
      expect(shrinkErr).toBeInstanceOf(RunnerError);
      expect((shrinkErr as RunnerError).code).toBe('HE-PROXY-003');
      expect((shrinkErr as Error).message).toContain('has already committed');

      // 6. Resuming with --resume --lease-usd 0.25 succeeds, runs trial 3, and reconciles to $0.000000 diff.
      const resumed = await executeRun(manifest, manifestPath, {
        harnessMode: 'process', preamblePath: join(FIXTURES, 'preamble.md'), grade: stubGrade, proxyEnv: PROXY_ENV,
        resume: true, leaseUsd: 0.25, maxOutputTokens: 4096, stopOnCap: true, turnGraceS: 1, stopGraceS: 2, readyTimeoutS: 20,
        repoRoot: ROOT, proxyUpstream: { anthropic: `http://127.0.0.1:${fake.port}` },
      });
      expect(resumed.exit).toBe(RUN_EXIT.ok);
      expect(resumed.cap_stop).toBe(false);
      expect(resumed.skipped).toHaveLength(2);
      expect(resumed.records).toHaveLength(1);
      expect(resumed.records[0]!.termination).toBe('completed');
      expect(upstreamCalls).toBe(2);

      const allRecords = readRecords(runDir);
      expect(allRecords).toHaveLength(3);

      closeLedgers();
      expect(verifyLedger(ledgerPath)).toMatchObject({ ok: true, problems: [] });
      const ledgerSide = summarizeLedger(ledgerPath, runId)!;
      const trialsSide = summarizeTrials(allRecords);
      const usageLines = readFileSync(join(runDir, 'proxy-usage.ndjson'), 'utf8')
        .trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as UsageLine);
      const usageTotalUsd = usageLines.reduce((s, l) => s + (l.actual_usd ?? 0), 0);

      expect(ledgerSide.lease_usd).toBeCloseTo(0.25, 9);
      expect(ledgerSide.committed_usd).toBeCloseTo(callCost * 2, 9);
      expect(Math.abs(ledgerSide.committed_usd - trialsSide.usd)).toBeLessThan(1e-9);
      expect(Math.abs(ledgerSide.committed_usd - usageTotalUsd)).toBeLessThan(1e-9);
      expect(Math.abs(ledgerSide.settled_usd - ledgerSide.committed_usd)).toBeLessThan(1e-9);

      const exts = BudgetRun.leaseExtensions(ledgerPath, runId);
      expect(exts).toHaveLength(1);
      expect(exts[0]).toMatchObject({ run_id: runId, previous_budget_usd: initialLease, new_budget_usd: 0.25, program_cap_usd: 0.5 });

      const summaryCli = spawnSync(process.execPath, [
        'runner/proxy/metering-proxy.ts', 'summary', '--budget-ledger', ledgerPath, '--run-id', runId,
      ], { cwd: ROOT, encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: tmp } });
      expect(summaryCli.status, summaryCli.stderr).toBe(0);
      const summaryJson = JSON.parse(summaryCli.stdout) as { lease_usd: number; committed_usd: number; requests: number };
      expect(summaryJson.lease_usd).toBeCloseTo(0.25, 9);
      expect(Math.abs(summaryJson.committed_usd - trialsSide.usd)).toBeLessThan(1e-9);
      expect(summaryJson.requests).toBe(2);
    } finally {
      console.error = origError;
      fake.stop(true);
    }
  }, 120_000);
});

describe('Ubicloud stage-cap accounting counts a grown lease on resume', () => {
  test('fanout.sh counts a shard resumed at a higher lease_usd at its new amount for subsequent shards', () => {
    const dir = mkdtempSync(join(tmp, 'fanout-grow-'));
    const scriptsDir = join(dir, 'scripts', 'ubicloud');
    mkdirSync(scriptsDir, { recursive: true });
    copyFileSync(join(ROOT, 'scripts', 'ubicloud', 'fanout.sh'), join(scriptsDir, 'fanout.sh'));
    copyFileSync(join(ROOT, 'scripts', 'ubicloud', 'prune-pending.sh'), join(scriptsDir, 'prune-pending.sh'));
    copyFileSync(join(ROOT, 'scripts', 'ubicloud', 'stage_ledger.py'), join(scriptsDir, 'stage_ledger.py'));
    const launchedLog = join(dir, 'launched.log');
    const fakeRunShard = join(scriptsDir, 'run-shard.sh');
    writeFileSync(fakeRunShard, `#!/usr/bin/env bash\necho "$*" >> ${JSON.stringify(launchedLog)}\nexit 0\n`);
    chmodSync(fakeRunShard, 0o755);
    const fakeUbi = join(dir, 'ubi-runner.sh');
    writeFileSync(fakeUbi, '#!/usr/bin/env bash\ncase $1 in usage) echo "total 0 0" ;; esac\nexit 0\n');
    chmodSync(fakeUbi, 0o755);

    const dest = join(dir, 'dest');
    mkdirSync(join(dest, 'shard-a'), { recursive: true });
    // shard-a launched at $8, then resumed at $12.
    writeFileSync(join(dest, 'shard-a', 'leases.jsonl'), [
      JSON.stringify({ lease_usd: 8, launched_at: '2026-12-06T00:00:00Z', vm: 'vm-1', resume: false }),
      JSON.stringify({ lease_usd: 12, launched_at: '2026-12-06T01:00:00Z', vm: 'vm-2', resume: true }),
    ].join('\n') + '\n');
    writeFileSync(join(dest, 'shard-a', 'shard-vm.json'), JSON.stringify({ vm: 'vm-2', cleanup: 'done', launched_at: '2026-12-06T01:00:00Z', lease_usd: 12 }));

    // Stage cap is $15. Launching shard-b at $5 must see $12 (not $8) for shard-a and refuse ($5 + $12 = $17 > $15).
    const prereg = join(dir, 'prereg.json');
    writeFileSync(prereg, JSON.stringify({ run_id: 'fanout-grow-test' }));
    const manifestOver = join(dir, 'm-over.json');
    writeFileSync(manifestOver, JSON.stringify({
      commit: 'a'.repeat(40), prereg, dest, stage_cap_usd: 15,
      shards: [{ name: 'shard-b', cells: 'c2', lease_usd: 5 }],
    }));
    const over = spawnSync('bash', [join(scriptsDir, 'fanout.sh'), '--manifest', manifestOver], {
      encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir, UBI_RUNNER: fakeUbi, UBI_OWNER: 'test-owner' },
    });
    expect(over.status).toBe(2);
    expect(over.stderr).toContain('the shard leases sum to $5 plus $12 launched earlier');

    // Launching shard-b at $3 fits ($3 + $12 = $15 <= $15).
    const manifestOk = join(dir, 'm-ok.json');
    writeFileSync(manifestOk, JSON.stringify({
      commit: 'a'.repeat(40), prereg, dest, stage_cap_usd: 15,
      shards: [{ name: 'shard-b', cells: 'c2', lease_usd: 3 }],
    }));
    const ok = spawnSync('bash', [join(scriptsDir, 'fanout.sh'), '--manifest', manifestOk], {
      encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir, UBI_RUNNER: fakeUbi, UBI_OWNER: 'test-owner' },
    });
    expect(ok.status, ok.stderr).toBe(0);
  }, 60_000);

  test('fanout.sh refuses mixed shrink + grow on --resume so stage_cap_usd cannot be bypassed', () => {
    const dir = mkdtempSync(join(tmp, 'fanout-shrink-grow-'));
    const scriptsDir = join(dir, 'scripts', 'ubicloud');
    mkdirSync(scriptsDir, { recursive: true });
    copyFileSync(join(ROOT, 'scripts', 'ubicloud', 'fanout.sh'), join(scriptsDir, 'fanout.sh'));
    copyFileSync(join(ROOT, 'scripts', 'ubicloud', 'prune-pending.sh'), join(scriptsDir, 'prune-pending.sh'));
    copyFileSync(join(ROOT, 'scripts', 'ubicloud', 'stage_ledger.py'), join(scriptsDir, 'stage_ledger.py'));
    const launchedLog = join(dir, 'launched.log');
    const fakeRunShard = join(scriptsDir, 'run-shard.sh');
    writeFileSync(fakeRunShard, `#!/usr/bin/env bash\necho "$*" >> ${JSON.stringify(launchedLog)}\nexit 0\n`);
    chmodSync(fakeRunShard, 0o755);
    const fakeUbi = join(dir, 'ubi-runner.sh');
    writeFileSync(fakeUbi, '#!/usr/bin/env bash\ncase $1 in usage) echo "total 0 0" ;; esac\nexit 0\n');
    chmodSync(fakeUbi, 0o755);

    const dest = join(dir, 'dest');
    for (const [name, prior] of [['s1', 10], ['s2', 5]] as const) {
      mkdirSync(join(dest, name), { recursive: true });
      writeFileSync(join(dest, name, 'leases.jsonl'), JSON.stringify({ lease_usd: prior, launched_at: '2026-12-06T00:00:00Z', vm: 'vm-' + name, resume: false }) + '\n');
      writeFileSync(join(dest, name, 'shard-vm.json'), JSON.stringify({ vm: 'vm-' + name, cleanup: 'done', launched_at: '2026-12-06T00:00:00Z', lease_usd: prior }));
    }
    const prereg = join(dir, 'prereg.json');
    writeFileSync(prereg, JSON.stringify({ run_id: 'mixed-shrink-grow' }));
    const manifest = join(dir, 'm.json');
    // Stage cap is $15; prior leases are $10 and $5. Requesting $1 + $10 sums to $11 <= $15 but shrinks s1 -> must refuse!
    writeFileSync(manifest, JSON.stringify({
      commit: 'a'.repeat(40), prereg, dest, stage_cap_usd: 15, options: ['--resume'],
      shards: [{ name: 's1', cells: 'c1', lease_usd: 1 }, { name: 's2', cells: 'c2', lease_usd: 10 }],
    }));
    const r = spawnSync('bash', [join(scriptsDir, 'fanout.sh'), '--manifest', manifest], {
      encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir, UBI_RUNNER: fakeUbi, UBI_OWNER: 'test-owner' },
    });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('shrinking a lease is refused');
    expect(existsSync(launchedLog)).toBe(false);
  }, 60_000);

  test('fanout.sh seeds legacy shard-vm.json shards into leases.jsonl under the lock so their lease is never lost on resume', () => {
    const dir = mkdtempSync(join(tmp, 'fanout-legacy-seed-'));
    const scriptsDir = join(dir, 'scripts', 'ubicloud');
    mkdirSync(scriptsDir, { recursive: true });
    copyFileSync(join(ROOT, 'scripts', 'ubicloud', 'fanout.sh'), join(scriptsDir, 'fanout.sh'));
    copyFileSync(join(ROOT, 'scripts', 'ubicloud', 'prune-pending.sh'), join(scriptsDir, 'prune-pending.sh'));
    copyFileSync(join(ROOT, 'scripts', 'ubicloud', 'stage_ledger.py'), join(scriptsDir, 'stage_ledger.py'));
    const fakeUbi = join(dir, 'ubi-runner.sh');
    writeFileSync(fakeUbi, '#!/usr/bin/env bash\ncase $1 in usage) echo "total 0 0" ;; esac\nexit 0\n');
    chmodSync(fakeUbi, 0o755);

    const dest = join(dir, 'dest');
    mkdirSync(join(dest, 'legacy-a'), { recursive: true });
    // Legacy shard: only shard-vm.json, NO leases.jsonl.
    writeFileSync(join(dest, 'legacy-a', 'shard-vm.json'), JSON.stringify({ vm: 'vm-old', cleanup: 'done', launched_at: '2026-12-06T00:00:00Z', lease_usd: 10 }));
    const prereg = join(dir, 'prereg.json');
    writeFileSync(prereg, JSON.stringify({ run_id: 'legacy-seed-test' }));

    // Case 1: resume fails before launch -> fanout releases the resume reservation, but seeded prior $10 stays counted!
    const fakeFail = join(scriptsDir, 'run-shard.sh');
    writeFileSync(fakeFail, '#!/usr/bin/env bash\nexit 3\n');
    chmodSync(fakeFail, 0o755);
    const mResume = join(dir, 'm-resume.json');
    writeFileSync(mResume, JSON.stringify({
      commit: 'a'.repeat(40), prereg, dest, stage_cap_usd: 15, options: ['--resume'],
      shards: [{ name: 'legacy-a', cells: 'c1', lease_usd: 12 }],
    }));
    spawnSync('bash', [join(scriptsDir, 'fanout.sh'), '--manifest', mResume], {
      encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir, UBI_RUNNER: fakeUbi, UBI_OWNER: 'test-owner' },
    });
    expect(existsSync(join(dest, 'legacy-a', 'leases.jsonl'))).toBe(true);
    // Next shard asking $6 under $15 cap must see the seeded $10 ($6 + $10 = $16 > $15), not $0 or $12!
    const mNext = join(dir, 'm-next.json');
    writeFileSync(mNext, JSON.stringify({
      commit: 'a'.repeat(40), prereg, dest, stage_cap_usd: 15,
      shards: [{ name: 'shard-b', cells: 'c2', lease_usd: 6 }],
    }));
    const rNext = spawnSync('bash', [join(scriptsDir, 'fanout.sh'), '--manifest', mNext], {
      encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir, UBI_RUNNER: fakeUbi, UBI_OWNER: 'test-owner' },
    });
    expect(rNext.status).toBe(2);
    expect(rNext.stderr).toContain('the shard leases sum to $6 plus $10 launched earlier');

    // Case 2: shard-b at $5 fits ($5 + $10 = $15 <= $15).
    const fakeOk = join(scriptsDir, 'run-shard.sh');
    writeFileSync(fakeOk, '#!/usr/bin/env bash\nexit 0\n');
    chmodSync(fakeOk, 0o755);
    const mFit = join(dir, 'm-fit.json');
    writeFileSync(mFit, JSON.stringify({
      commit: 'a'.repeat(40), prereg, dest, stage_cap_usd: 15,
      shards: [{ name: 'shard-b', cells: 'c2', lease_usd: 5 }],
    }));
    const rFit = spawnSync('bash', [join(scriptsDir, 'fanout.sh'), '--manifest', mFit], {
      encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir, UBI_RUNNER: fakeUbi, UBI_OWNER: 'test-owner' },
    });
    expect(rFit.status, rFit.stderr).toBe(0);
  }, 60_000);

  test('direct scripts/ubicloud/run-shard.sh --resume refuses raising or shrinking an unsettled lease without fanout.sh', () => {
    const dir = mkdtempSync(join(tmp, 'ubi-direct-resume-'));
    const repo = join(dir, 'repo');
    mkdirSync(join(repo, 'scripts', 'ubicloud'), { recursive: true });
    copyFileSync(join(ROOT, 'scripts', 'run-shard.sh'), join(repo, 'scripts', 'run-shard.sh'));
    for (const f of ['run-shard.sh', 'bootstrap.sh', 'vm-shard.sh', 'provider-keys.sh', 'smoke-lease.ts', 'prune-pending.sh', 'stage_ledger.py']) {
      copyFileSync(join(ROOT, 'scripts', 'ubicloud', f), join(repo, 'scripts', 'ubicloud', f));
    }
    const g = (...a: string[]) => execFileSync('git', a, { cwd: repo, stdio: 'pipe', encoding: 'utf8' });
    writeFileSync(join(repo, 'prereg.json'), JSON.stringify({ run_id: 'direct-resume-test' }));
    g('init', '-q'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't'); g('add', '.'); g('commit', '-q', '-m', 'init');
    const runner = join(dir, 'ubi-runner.sh');
    const callsLog = join(dir, 'calls.log');
    writeFileSync(runner, `#!/usr/bin/env bash\necho "$*" >> ${JSON.stringify(callsLog)}\nexit 1\n`);
    chmodSync(runner, 0o755);

    const dest = join(dir, 'shard-a');
    mkdirSync(join(dest, 'results'), { recursive: true });
    writeFileSync(join(dest, 'results', 'trials.jsonl'), '{"id":"t1"}\n');
    writeFileSync(join(dest, 'results', 'shard.json'), JSON.stringify({ name: 'shard-a', lease_usd: 10 }) + '\n');
    writeFileSync(join(dest, 'shard-vm.json'), JSON.stringify({ vm: 'vm-1', cleanup: 'done', launched_at: '2026-12-06T00:00:00Z', lease_usd: 10 }));
    writeFileSync(join(dest, 'leases.jsonl'), JSON.stringify({ lease_usd: 10, launched_at: '2026-12-06T00:00:00Z', vm: 'vm-1', resume: false }) + '\n');

    const runDirect = (lease: string) => spawnSync('bash', [
      join(repo, 'scripts', 'ubicloud', 'run-shard.sh'),
      '--commit', 'HEAD', '--prereg', 'prereg.json', '--name', 'shard-a', '--cells', 'c1',
      '--lease-usd', lease, '--dest', dest, '--resume',
    ], {
      cwd: repo, encoding: 'utf8', timeout: 60_000,
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir, UBI_RUNNER: runner, UBI_OWNER: 'test-owner', UBICLOUD_API_KEY: 'placeholder-not-a-key', ANTHROPIC_API_KEY: 'placeholder-not-a-key' },
    });

    const grow = runDirect('20');
    expect(grow.status).toBe(2);
    expect(grow.stderr).toContain('raises the lease of');
    expect(grow.stderr).toContain('fanout.sh --resume');
    expect(existsSync(callsLog)).toBe(false);

    const shrink = runDirect('5');
    expect(shrink.status).toBe(2);
    expect(shrink.stderr).toContain('shrinking a lease is refused');
    expect(existsSync(callsLog)).toBe(false);
  }, 60_000);

  test('stage_ledger.py refuses unsupported qm-driver lease increases or shrinks on --resume without writing a row', () => {
    const dir = mkdtempSync(join(tmp, 'stage-qm-refuse-'));
    const repo = join(dir, 'repo');
    mkdirSync(repo, { recursive: true });
    const g = (...a: string[]) => execFileSync('git', a, { cwd: repo, stdio: 'pipe', encoding: 'utf8' });
    writeFileSync(join(repo, 'prereg.json'), JSON.stringify({ run_id: 'qm-grow-test', caps_usd: { main: 15 } }));
    g('init', '-q'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't'); g('add', '.'); g('commit', '-q', '-m', 'init');
    const commit = g('rev-parse', 'HEAD').trim();
    const rep = join(dir, 'rep');
    const destA = join(dir, 'dest-a');
    mkdirSync(rep, { recursive: true }); mkdirSync(destA, { recursive: true });

    const sl = (...a: string[]) => spawnSync('python3', [join(ROOT, 'scripts', 'ubicloud', 'stage_ledger.py'), ...a], { encoding: 'utf8' });

    const l1 = sl('launch', repo, commit, 'prereg.json', rep, destA, '8', '0', '', '--stage', 'main');
    expect(l1.status, l1.stderr).toBe(0);
    const rid = l1.stdout.trim();
    expect(sl('record', repo, commit, 'prereg.json', rep, destA, '8', '0', rid, '2026-12-06T00:00:00Z', 'vm-1', '--stage', 'main').status).toBe(0);
    const beforeLines = readFileSync(join(rep, 'stage-ledger.jsonl'), 'utf8').trim().split('\n').length;

    const grow = sl('launch', repo, commit, 'prereg.json', rep, destA, '12', '1', '', '--stage', 'main');
    expect(grow.status).not.toBe(0);
    expect(grow.stderr).toContain('qm-driver --resume cannot raise the lease');
    expect(readFileSync(join(rep, 'stage-ledger.jsonl'), 'utf8').trim().split('\n').length).toBe(beforeLines);

    const shrink = sl('launch', repo, commit, 'prereg.json', rep, destA, '4', '1', '', '--stage', 'main');
    expect(shrink.status).not.toBe(0);
    expect(shrink.stderr).toContain('qm-driver --resume cannot shrink the lease');
    expect(readFileSync(join(rep, 'stage-ledger.jsonl'), 'utf8').trim().split('\n').length).toBe(beforeLines);

    // Same-amount resume still succeeds cleanly.
    const same = sl('launch', repo, commit, 'prereg.json', rep, destA, '8', '1', '', '--stage', 'main');
    expect(same.status, same.stderr).toBe(0);
  }, 60_000);
});

describe('Review-hardening regressions: bare --resume, NaN lease validation, and cap hint rounding', () => {
  test('bare --resume without explicit --lease-usd does not silently grow a smaller open lease to manifest.spend_cap_usd', async () => {
    const runDir = mkdtempSync(join(tmp, 'bare-resume-'));
    const ledgerPath = join(runDir, 'ledger.sqlite');
    const runId = 'anatomy-capture-bare-resume';
    const tasksRoot = join(runDir, 'tasks');
    const muDir = join(tasksRoot, 'multiuser', 'dev', 't1');
    mkdirSync(muDir, { recursive: true });
    writeFileSync(join(muDir, 'task.toml'), 'id = "t1"\nslice = "multiuser"\nsplit = "dev"\ntime_budget_s = 20\nactors = ["dana-okafor"]\n\n[[turns]]\nactor = "dana-okafor"\nchannel = "north-team"\ntext = "hi"\n\n[predicates]\nrequired = []\nforbidden_effects = []\n');
    const cell: Cell = {
      id: 'fx', harness: '_fixture', model: 'anthropic:claude-sonnet-5-5', slice: 'multiuser', split: 'dev', repetitions: 1, tasks: ['t1'],
      ceiling: { input_tokens: 20_000, output_tokens: 2_000 }, harness_mode: 'process', adapter: join(FIXTURES, 'serve-adapter.ts'),
    };
    const preregPath = join(runDir, 'prereg.json');
    writeFileSync(preregPath, JSON.stringify({
      schema_version: 1, run_id: runId, question: 'bare resume guard', tasks: {}, cells: [cell],
      wall_clock_s: { multiuser: 120 }, spend_cap_usd: 10, drop_order: [], minimum_v01: [],
    } satisfies Prereg));
    const { prereg, sha256 } = loadPrereg(preregPath);
    const manifest = buildManifest(prereg, sha256, '2026-12-06T00:00:00Z', { tasksRoot });
    const manifestPath = join(runDir, 'manifest.json');
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

    // Seed an open lease of $1 and raise the program cap to $10.
    BudgetRun.openLease({ runId, leaseUsd: 1, ledgerPath, runner: 'metering-proxy' });
    setProgramCap({ ledgerPath, programCapUsd: 10, reason: 'headroom for another reason' });
    closeLedgers();

    // Bare --resume (no leaseUsd) defaults leaseUsd to manifest.spend_cap_usd ($10) but must NOT allow growth!
    let err: unknown;
    try {
      await executeRun(manifest, manifestPath, {
        harnessMode: 'process',
        resume: true,
        ledgerPath,
        capture: { upstream: { anthropic: 'http://127.0.0.1:1' }, dns: null },
        log: () => {},
      });
    } catch (e) {
      err = e;
    }
    expect(err).toBeDefined();
    expect(String(err)).toContain('HE-PROXY-003');
    expect(String(err)).toContain('was opened for $1.00, not $10.00');
    closeLedgers();
    expect(BudgetRun.leaseExtensions(ledgerPath, runId)).toHaveLength(0);
    // Explicit noLeaseGrow: true also keeps an explicit leaseUsd from growing under --resume (used by run-shard.sh implicit trials.jsonl continuation).
    let errNoGrow: unknown;
    try {
      await executeRun(manifest, manifestPath, {
        harnessMode: 'process',
        resume: true,
        noLeaseGrow: true,
        leaseUsd: 5,
        ledgerPath,
        capture: { upstream: { anthropic: 'http://127.0.0.1:1' }, dns: null },
        log: () => {},
      });
    } catch (e) {
      errNoGrow = e;
    }
    expect(errNoGrow).toBeDefined();
    expect(String(errNoGrow)).toContain('HE-PROXY-003');
    expect(String(errNoGrow)).toContain('was opened for $1.00, not $5.00');
    closeLedgers();
    expect(BudgetRun.leaseExtensions(ledgerPath, runId)).toHaveLength(0);
  }, 60_000);

  test('scripts/run-shard.sh rejects non-finite or non-positive --lease-usd before touching shard.json', () => {
    const dir = mkdtempSync(join(tmp, 'run-shard-nan-'));
    const out = join(dir, 'out');
    mkdirSync(out, { recursive: true });
    const shardJson = join(out, 'shard.json');
    const orig = JSON.stringify({ name: 's1', commit: 'a'.repeat(40), lease_usd: 5 }) + '\n';
    writeFileSync(shardJson, orig);
    const prereg = join(dir, 'prereg.json');
    writeFileSync(prereg, JSON.stringify({ run_id: 'nan-test' }));

    for (const bad of ['NaN', 'Infinity', '1e309', '0', '-5', 'abc']) {
      const r = spawnSync('bash', [
        join(ROOT, 'scripts', 'run-shard.sh'),
        '--prereg', prereg, '--name', 's1', '--cells', 'c1', '--lease-usd', bad, '--out', out, '--resume',
      ], { cwd: ROOT, encoding: 'utf8' });
      expect(r.status).toBe(2);
      expect(r.stderr).toContain('--lease-usd must be a finite positive number');
      expect(readFileSync(shardJson, 'utf8')).toBe(orig);
    }
  });

  test('over-cap error message rounds suggested --program-cap-usd upward so fractional overshoots succeed on retry', () => {
    const ledgerPath = join(mkdtempSync(join(tmp, 'cap-round-up-')), 'ledger.sqlite');
    const r1 = BudgetRun.openLease({ runId: 'closed-overshoot', leaseUsd: 2, ledgerPath });
    const h = r1.reserve(1, 'overshoot');
    r1.settle(h, { usd: 2.0000004 });
    closeRun(ledgerPath, 'closed-overshoot');
    BudgetRun.openLease({ runId: 'active-run', leaseUsd: 5, ledgerPath, newRun: true });

    let errMsg = '';
    try {
      BudgetRun.openLease({ runId: 'active-run', leaseUsd: 10, ledgerPath, allowGrow: true });
    } catch (e) {
      errMsg = e instanceof Error ? e.message : String(e);
    }
    const m = errMsg.match(/--program-cap-usd\s+([0-9.]+)/);
    expect(m, errMsg).not.toBeNull();
    const suggested = Number(m![1]);
    expect(suggested).toBeGreaterThanOrEqual(12.0000004);
    expect(m![1]).toBe('12.000001');

    // Setting the exact suggested cap must immediately admit the lease extension.
    setProgramCap({ ledgerPath, programCapUsd: suggested, reason: 'suggested cap' });
    const grown = BudgetRun.openLease({ runId: 'active-run', leaseUsd: 10, ledgerPath, allowGrow: true });
    expect(grown.budgetUsd).toBe(10);
    closeLedgers();
    expect(verifyLedger(ledgerPath)).toMatchObject({ ok: true, problems: [] });
  });
});
