// Value: protects=HE-BUDGET-001 recovery (--resume --lease-usd <new> after set-cap) atomically extends an open budget
// lease strictly upward within the ledger's remaining program cap with lease_extensions auditability and $0.000000
// trial-to-ledger reconciliation, while keeping non-resume mismatches, bare --resume, --no-lease-grow, shrinks,
// over-cap raises, closed leases, output-cap mismatches, and legacy ledger.json migrations fail-closed;
// fails_when=non-resume openLease accepts a mismatched amount, --resume --lease-usd fails with HE-PROXY-003 after set-cap,
// a lease grows past remaining program cap or scavenges closed-lease headroom, a lease shrinks below committed spend or
// current budget, a closed lease reopens, reconciliation drifts, or a legacy ledger.json migration mutates its recorded
// cap on a refused shrink or non-allowGrow mismatch;
// why_new=owner-identity-b2-2026-12 codex-sol-n cap stop could not resume after set-cap (GST-5307);
// seam=real SQLite ledger, real metering-proxy.ts subprocess, and real executeRun + serve-adapter.ts + fake Anthropic
// HTTP server; no_claim=live provider billing or VMs.

import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { GradeResult } from '../runner/contracts.ts';
import { RunnerError } from '../runner/errors.ts';
import {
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
import { MeteringProxy, parseProxyArgs, type UsageLine } from '../runner/proxy/metering-proxy.ts';
import { buildManifest, loadPrereg, parseRunnerFlags, type Cell, type Prereg } from '../runner/run.ts';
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

    // Second extension up to the full $14 cap succeeds and appends a second audit row.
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

  test('verifyLedger detects corrupted lease_extensions rows (orphan run_id, invalid bounds, budget below extension)', () => {
    const path = ledgerFile('corrupt-ext');
    BudgetRun.openLease({ runId: 'run-v', leaseUsd: 5, ledgerPath: path });
    setProgramCap({ ledgerPath: path, programCapUsd: 10, reason: 'raise' });
    BudgetRun.openLease({ runId: 'run-v', leaseUsd: 8, ledgerPath: path, allowGrow: true });
    closeLedgers();

    const db = new Database(path, { readwrite: true });
    db.query('INSERT INTO lease_extensions (run_id, previous_budget_usd, new_budget_usd, program_cap_usd, committed_usd, by, at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('ghost-run', 1, 2, 10, 0, 'test', '2026-12-06T00:00:00Z');
    db.query('INSERT INTO lease_extensions (run_id, previous_budget_usd, new_budget_usd, program_cap_usd, committed_usd, by, at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('run-v', 8, 7, 10, 0, 'test', '2026-12-06T00:00:00Z');
    db.query('UPDATE runs SET budget_usd = 6 WHERE run_id = ?').run('run-v');
    db.close();

    const report = verifyLedger(path);
    expect(report.ok).toBe(false);
    expect(report.problems.some((p) => p.includes('lease_extensions rows name no run'))).toBe(true);
    expect(report.problems.some((p) => p.includes('has invalid bounds'))).toBe(true);
    expect(report.problems.some((p) => p.includes('is below recorded extension'))).toBe(true);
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

  test('IEEE-754 boundary extension ($1 to $1.000000001) passes verifyLedger and spaces in ledger paths are shell-quoted in hints', () => {
    const spacedDir = mkdtempSync(join(tmp, 'dir with spaces '));
    const path = join(spacedDir, 'my ledger.sqlite');
    BudgetRun.openLease({ runId: 'eps-run', leaseUsd: 1, ledgerPath: path });
    expect(() => BudgetRun.openLease({ runId: 'eps-run', leaseUsd: 2, ledgerPath: path, allowGrow: true }))
      .toThrow(/--budget-ledger '[^']*my ledger\.sqlite'/);

    setProgramCap({ ledgerPath: path, programCapUsd: 2, reason: 'epsilon boundary' });
    const ext = BudgetRun.openLease({ runId: 'eps-run', leaseUsd: 1.000000001, ledgerPath: path, allowGrow: true });
    expect(ext.budgetUsd).toBe(1.000000001);
    expect(BudgetRun.leaseExtensions(path, 'eps-run')).toHaveLength(1);
    closeLedgers();
    expect(verifyLedger(path)).toMatchObject({ ok: true, problems: [] });
  });

  test('live MeteringProxy.status() and BudgetRun.summary() reflect an extension performed on the same open lease', () => {
    const path = ledgerFile('live-status');
    const first = BudgetRun.openLease({ runId: 'live-run', leaseUsd: 5, ledgerPath: path });
    const proxy = new MeteringProxy({
      hostname: '127.0.0.1',
      port: 0,
      policy: { lease: first, env: { PATH: process.env.PATH, HOME: tmp }, usageLog: join(tmp, 'live-status.ndjson') },
    });
    expect(proxy.status().lease_usd).toBeCloseTo(5, 9);
    expect(first.summary().budget_usd).toBeCloseTo(5, 9);

    setProgramCap({ ledgerPath: path, programCapUsd: 12, reason: 'live extension' });
    BudgetRun.openLease({ runId: 'live-run', leaseUsd: 9, ledgerPath: path, allowGrow: true });

    expect(proxy.status().lease_usd).toBeCloseTo(9, 9);
    expect(first.summary().budget_usd).toBeCloseTo(9, 9);
  });

  test('parseProxyArgs supports --flag=value for literal flag-shaped values without flipping boolean switches', () => {
    const asEqValue = parseProxyArgs([
      '--budget-ledger', '/tmp/a.sqlite',
      '--lease-usd', '5',
      '--run-id=--allow-lease-grow',
      '--usage-log=--refuse-hosted-tools',
      '--refuse-hosted-tools',
      '--control-token=tok-123',
    ]);
    expect(asEqValue.runId).toBe('--allow-lease-grow');
    expect(asEqValue.usageLog).toBe('--refuse-hosted-tools');
    expect(asEqValue.allowLeaseGrow).toBe(false);
    expect(asEqValue.newRun).toBe(false);
    expect(asEqValue.refuseHostedTools).toBe(true);
    expect(asEqValue.controlToken).toBe('tok-123');

    const standalone = parseProxyArgs([
      '--budget-ledger', '/tmp/a.sqlite',
      '--lease-usd', '5',
      '--run-id', 'real-run',
      '--allow-lease-grow',
    ]);
    expect(standalone.allowLeaseGrow).toBe(true);
    expect(standalone.newRun).toBe(false);

    const dashDashEq = parseProxyArgs([
      '--budget-ledger', '/tmp/a.sqlite',
      '--lease-usd', '5',
      '--run-id=--',
    ]);
    expect(dashDashEq.runId).toBe('--');
  });

  test('parseProxyArgs rejects omitted values before bool/value flags, stray --, unknown flags, and empty values without leaking secrets', () => {
    const base = ['--budget-ledger', '/tmp/a.sqlite', '--lease-usd', '5', '--run-id', 'r1'];
    // Omitted filename before --refuse-hosted-tools must fail instead of disabling hosted-tool refusal.
    expect(() => parseProxyArgs([...base, '--usage-log', '--refuse-hosted-tools'])).toThrow(/--usage-log requires a value/);
    // Omitted value before --allow-lease-grow or --allow-models must fail.
    expect(() => parseProxyArgs(['--budget-ledger', '/tmp/a.sqlite', '--lease-usd', '5', '--run-id', '--allow-lease-grow'])).toThrow(/--run-id requires a value/);
    expect(() => parseProxyArgs([...base, '--usage-log', '--allow-models', 'anthropic:claude-sonnet-5-5'])).toThrow(/--usage-log requires a value/);
    // Omitted filename before --control-token (space or = form) must fail without echoing the secret token value.
    const sentinel = 'secret-control-sentinel-987654';
    for (const bad of [
      [...base, '--usage-log', '--control-token', sentinel],
      [...base, '--usage-log', `--control-token=${sentinel}`],
    ]) {
      let tokenErr = '';
      try { parseProxyArgs(bad); } catch (e) { tokenErr = (e as Error).message; }
      expect(tokenErr).toContain('--usage-log requires a value');
      expect(tokenErr).not.toContain(sentinel);
    }
    // Bare -- cannot be used as a value or to silently drop trailing security flags.
    expect(() => parseProxyArgs([...base, '--usage-log', '--', '--refuse-hosted-tools'])).toThrow(/--usage-log requires a value/);
    expect(() => parseProxyArgs([...base, '--', '--allow-models', 'anthropic:claude-sonnet-5-5'])).toThrow(/unexpected argument/);
    // Unknown --flag=secret must not echo its value.
    let unknownErr = '';
    try {
      parseProxyArgs([...base, `--unknown-token=${sentinel}`]);
    } catch (e) {
      unknownErr = (e as Error).message;
    }
    expect(unknownErr).toContain('unexpected argument');
    expect(unknownErr).not.toContain(sentinel);
    // Empty --control-token and --reservation-wait-ms values via = or space are rejected.
    expect(() => parseProxyArgs([...base, '--control-token='])).toThrow(/--control-token must be non-empty/);
    expect(() => parseProxyArgs([...base, '--control-token', ''])).toThrow(/--control-token must be non-empty/);
    expect(() => parseProxyArgs([...base, '--reservation-wait-ms='])).toThrow(/--reservation-wait-ms must be/);
    expect(() => parseProxyArgs([...base, '--allow-models='])).toThrow(/--allow-models must name at least one model/);
    expect(() => parseProxyArgs([...base, '--allow-models', ''])).toThrow(/--allow-models must name at least one model/);
    // Trailing value flag with missing value.
    expect(() => parseProxyArgs(['--budget-ledger', '/tmp/a.sqlite', '--lease-usd', '5', '--run-id'])).toThrow(/--run-id requires a value/);
    // Malformed --upstream without '='.
    expect(() => parseProxyArgs([...base, '--upstream', 'openai'])).toThrow(/--upstream must look like/);
  });

  test('BudgetRun.summary() and ledgerStatus() read runs, entries, and caps in one atomic snapshot', async () => {
    const path = ledgerFile('atomic-summary');
    const runId = 'atomic-snap';
    const lease = BudgetRun.openLease({ runId, leaseUsd: 5, ledgerPath: path });

    // Hold an uncommitted transaction raising cap, growing lease, and inserting an entry exceeding the old lease.
    const writer = new Database(path, { readwrite: true, create: false, strict: true });
    try {
      writer.exec('BEGIN IMMEDIATE');
      writer.query(`INSERT INTO caps (at, program_cap_usd, kind, reason, by) VALUES ('2026-12-06T00:00:01Z', 15, 'set_cap', 'bump', 'test')`).run();
      writer.query(`UPDATE runs SET budget_usd = 15, committed_usd = 10 WHERE run_id = ?`).run(runId);
      writer.query(`INSERT INTO entries (id, run_id, participant, created_at, description, reserved_usd, actual_usd, settled_at, status)
        VALUES ('e1', ?, NULL, '2026-12-06T00:00:01Z', 'call', 10, 10, '2026-12-06T00:00:01Z', 'reconciled')`).run(runId);

      // Before commit, summary() and ledgerStatus() observe the coherent pre-commit snapshot.
      const preSum = lease.summary();
      expect(preSum.budget_usd).toBeCloseTo(5, 9);
      expect(preSum.actual_usd).toBeCloseTo(0, 9);
      expect(preSum.program_cap_usd).toBeCloseTo(5, 9);
      const preStatus = ledgerStatus({ ledgerPath: path, runId });
      expect(preStatus.totals.program_cap_usd).toBeCloseTo(5, 9);
      expect(preStatus.run!.budget_usd).toBeCloseTo(5, 9);

      writer.exec('COMMIT');
    } finally {
      writer.close();
    }

    const postSum = lease.summary();
    expect(postSum.budget_usd).toBeCloseTo(15, 9);
    expect(postSum.actual_usd).toBeCloseTo(10, 9);
    expect(postSum.program_cap_usd).toBeCloseTo(15, 9);

    // Concurrent child writer performs atomic (cap + lease + entry) steps while parent polls summary() and ledgerStatus().
    const childCode = `
      import { Database } from 'bun:sqlite';
      const db = new Database(process.argv[1], { readwrite: true, create: false, strict: true });
      db.exec('PRAGMA busy_timeout = 10000;');
      const runId = process.argv[2];
      for (let i = 1; i <= 50; i++) {
        db.transaction(() => {
          const next = 15 + i * 10;
          const prev = next - 10;
          db.query("INSERT INTO caps (at, program_cap_usd, kind, reason, by) VALUES ('2026-12-06T00:00:02Z', ?, 'set_cap', 'step', 'test')").run(next);
          db.query("UPDATE runs SET budget_usd = ?, committed_usd = committed_usd + 10 WHERE run_id = ?").run(next, runId);
          db.query("INSERT INTO lease_extensions (run_id, previous_budget_usd, new_budget_usd, program_cap_usd, committed_usd, by, at) VALUES (?, ?, ?, ?, ?, 'test', '2026-12-06T00:00:02Z')").run(runId, prev, next, next, 10 + (i - 1) * 10);
          db.query("INSERT INTO entries (id, run_id, participant, created_at, description, reserved_usd, actual_usd, settled_at, status) VALUES (?, ?, NULL, '2026-12-06T00:00:02Z', 'step', 10, 10, '2026-12-06T00:00:02Z', 'reconciled')").run('c' + i, runId);
        }).immediate();
      }
      db.close();
    `;
    const child = Bun.spawn([process.execPath, '-e', childCode, path, runId], {
      cwd: ROOT, stdout: 'ignore', stderr: 'pipe',
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: tmp },
    });
    let checks = 0;
    while (child.exitCode === null) {
      const s = lease.summary();
      expect(s.actual_usd).toBeLessThanOrEqual(s.budget_usd + 1e-9);
      expect(s.budget_usd).toBeLessThanOrEqual(s.program_cap_usd + 1e-9);
      const st = ledgerStatus({ ledgerPath: path, runId });
      expect(st.run!.budget_usd).toBeLessThanOrEqual(st.totals.program_cap_usd! + 1e-9);
      expect(st.run!.committed_usd).toBeLessThanOrEqual(st.run!.budget_usd + 1e-9);
      checks++;
      if (checks % 25 === 0) await Bun.sleep(1);
    }
    const exitCode = await child.exited;
    expect(exitCode).toBe(0);
    expect(checks).toBeGreaterThan(0);
    expect(lease.summary()).toMatchObject({ budget_usd: 515, actual_usd: 510, program_cap_usd: 515 });
  });
});

describe('Legacy ledger.json migration preserves recorded lease cap fail-closed', () => {
  beforeEach(() => closeLedgers());

  function writeLegacyLease(tag: string, runs: Array<{ run_id: string; runner: string; budget_usd: number; finished_at?: string | null }>, programCapUsd = 999) {
    const dir = mkdtempSync(join(tmp, `legacy-${tag}-`));
    const ledgerPath = join(dir, 'ledger.sqlite');
    const legacyPath = join(dir, 'ledger.json');
    writeFileSync(legacyPath, JSON.stringify({
      schema_version: 1,
      program_cap_usd: programCapUsd,
      entries: [],
      runs: runs.map((r) => ({
        run_id: r.run_id,
        runner: r.runner,
        budget_usd: r.budget_usd,
        estimate_usd: null,
        started_at: '2026-11-01T00:00:00.000Z',
        finished_at: r.finished_at ?? null,
      })),
    }));
    return { dir, ledgerPath, legacyPath };
  }

  test('growing a migrated legacy lease without set-cap refuses and preserves recorded cap until set-cap runs', () => {
    const { ledgerPath } = writeLegacyLease('grow', [{ run_id: 'legacy-lease', runner: 'metering-proxy', budget_usd: 2 }], 2);
    expect(() => BudgetRun.openLease({ runId: 'legacy-lease', leaseUsd: 5, ledgerPath, allowGrow: true, log: () => {} }))
      .toThrow(/exceeds the \$2\.00 program cap/);

    const status = ledgerStatus({ ledgerPath, runId: 'legacy-lease' });
    expect(status.totals.program_cap_usd).toBeCloseTo(2, 9);
    expect(status.run!.budget_usd).toBeCloseTo(2, 9);
    expect(BudgetRun.leaseExtensions(ledgerPath, 'legacy-lease')).toEqual([]);

    setProgramCap({ ledgerPath, programCapUsd: 5, reason: 'owner raise' });
    expect(BudgetRun.openLease({ runId: 'legacy-lease', leaseUsd: 5, ledgerPath, allowGrow: true }).budgetUsd).toBeCloseTo(5, 9);
    closeLedgers();
    expect(verifyLedger(ledgerPath)).toMatchObject({ ok: true, problems: [] });
  });

  test('refused shrink on legacy ledger.json leaves the migrated cap and lease untouched at the recorded amount', () => {
    const { ledgerPath } = writeLegacyLease('shrink', [{ run_id: 'legacy-shrink', runner: 'metering-proxy', budget_usd: 8 }], 8);
    expect(() => BudgetRun.openLease({ runId: 'legacy-shrink', leaseUsd: 4, ledgerPath, allowGrow: true, log: () => {} }))
      .toThrow(/cannot shrink lease legacy-shrink from \$8\.00 to \$4\.00/);

    const status = ledgerStatus({ ledgerPath, runId: 'legacy-shrink' });
    expect(status.totals.program_cap_usd).toBeCloseTo(8, 9);
    expect(status.run!.budget_usd).toBeCloseTo(8, 9);
    expect(BudgetRun.leaseExtensions(ledgerPath, 'legacy-shrink')).toEqual([]);

    // Resuming at the true recorded amount ($8) works and the full $8 remains usable.
    const resumed = BudgetRun.openLease({ runId: 'legacy-shrink', leaseUsd: 8, ledgerPath });
    expect(resumed.budgetUsd).toBeCloseTo(8, 9);
    const h = resumed.reserve(7.5, 'within preserved $8 cap');
    resumed.settle(h, { usd: 7.5 });
    closeLedgers();
    expect(verifyLedger(ledgerPath)).toMatchObject({ ok: true, problems: [] });
  });

  test('non-allowGrow mismatch (higher or lower) on legacy ledger.json leaves the migrated cap untouched', () => {
    // Higher non-allowGrow mismatch must NOT adopt the requested $12 as the migrated program cap.
    const hi = writeLegacyLease('mismatch-hi', [{ run_id: 'legacy-hi', runner: 'metering-proxy', budget_usd: 8 }], 8);
    expect(() => BudgetRun.openLease({ runId: 'legacy-hi', leaseUsd: 12, ledgerPath: hi.ledgerPath, log: () => {} }))
      .toThrow(/lease legacy-hi was opened for \$8\.00, not \$12\.00/);

    const hiStatus = ledgerStatus({ ledgerPath: hi.ledgerPath, runId: 'legacy-hi' });
    expect(hiStatus.totals.program_cap_usd).toBeCloseTo(8, 9);
    expect(hiStatus.run!.budget_usd).toBeCloseTo(8, 9);
    // A subsequent allowGrow at $12 must STILL fail until set-cap raises the cap from $8.
    expect(() => BudgetRun.openLease({ runId: 'legacy-hi', leaseUsd: 12, ledgerPath: hi.ledgerPath, allowGrow: true }))
      .toThrow(/exceeds the \$8\.00 program cap/);

    // Lower non-allowGrow mismatch must NOT lower the migrated program cap to $3.
    const lo = writeLegacyLease('mismatch-lo', [{ run_id: 'legacy-lo', runner: 'metering-proxy', budget_usd: 8 }], 8);
    expect(() => BudgetRun.openLease({ runId: 'legacy-lo', leaseUsd: 3, ledgerPath: lo.ledgerPath, log: () => {} }))
      .toThrow(/lease legacy-lo was opened for \$8\.00, not \$3\.00/);

    const loStatus = ledgerStatus({ ledgerPath: lo.ledgerPath, runId: 'legacy-lo' });
    expect(loStatus.totals.program_cap_usd).toBeCloseTo(8, 9);
    expect(loStatus.run!.budget_usd).toBeCloseTo(8, 9);
    closeLedgers();
    expect(verifyLedger(hi.ledgerPath)).toMatchObject({ ok: true, problems: [] });
    expect(verifyLedger(lo.ledgerPath)).toMatchObject({ ok: true, problems: [] });
  });

  test('multi-run legacy lease ledger migrates at the sum of recorded leases and non-lease legacy ledger refuses before migrating', () => {
    const multi = writeLegacyLease('multi', [
      { run_id: 'r-preflight', runner: 'metering-proxy', budget_usd: 0.05, finished_at: '2026-11-01T00:05:00.000Z' },
      { run_id: 'r-main', runner: 'metering-proxy', budget_usd: 8 },
    ], 50);
    expect(() => BudgetRun.openLease({ runId: 'r-main', leaseUsd: 10, ledgerPath: multi.ledgerPath, allowGrow: true, log: () => {} }))
      .toThrow(/exceeds the \$8\.05 program cap.*other leases reserve \$0\.05/);
    expect(ledgerStatus({ ledgerPath: multi.ledgerPath }).totals.program_cap_usd).toBeCloseTo(8.05, 9);

    // Non-lease legacy ledger.json refuses before creating ledger.sqlite or tombstoning ledger.json.
    const nonLease = writeLegacyLease('non-lease', [{ run_id: 'campaign-1', runner: 'gbrain', budget_usd: 20 }], 500);
    const beforeRaw = readFileSync(nonLease.legacyPath, 'utf8');
    expect(() => BudgetRun.openLease({ runId: 'sneaky', leaseUsd: 5, ledgerPath: nonLease.ledgerPath, log: () => {} }))
      .toThrow(/not a lease ledger/);
    expect(existsSync(nonLease.ledgerPath)).toBe(false);
    expect(readFileSync(nonLease.legacyPath, 'utf8')).toBe(beforeRaw);
  });

  test('already-migrated SQLite ledger with excess pre-upgrade migration cap refuses growth until explicit set-cap runs', () => {
    // Simulate a pre-upgrade origin/main migration where a rejected $8 -> $12 attempt migrated ledger.json with
    // kind='migration' program_cap_usd=12 and left runs.budget_usd=8 on disk with no set_cap row.
    const leg = writeLegacyLease('pre-upgrade', [{ run_id: 'pre-up-run', runner: 'metering-proxy', budget_usd: 8 }]);
    // First migrate normally, then simulate the pre-upgrade excess migration cap in caps.
    BudgetRun.openLease({ runId: 'pre-up-run', leaseUsd: 8, ledgerPath: leg.ledgerPath, log: () => {} });
    closeLedgers();
    const db = new Database(leg.ledgerPath, { readwrite: true, create: false, strict: true });
    try {
      db.query(`UPDATE caps SET program_cap_usd = 12 WHERE kind = 'migration'`).run();
    } finally {
      db.close();
    }

    // Resuming at the same $8 still works without set-cap.
    expect(BudgetRun.openLease({ runId: 'pre-up-run', leaseUsd: 8, ledgerPath: leg.ledgerPath, allowGrow: true }).budgetUsd).toBeCloseTo(8, 9);
    // Attempting to grow to $12 using unauthorized migration headroom must fail closed until set-cap runs.
    expect(() => BudgetRun.openLease({ runId: 'pre-up-run', leaseUsd: 12, ledgerPath: leg.ledgerPath, allowGrow: true }))
      .toThrow(/no recorded set-cap authorization since migration.*set-cap --budget-ledger/);
    expect(ledgerStatus({ ledgerPath: leg.ledgerPath, runId: 'pre-up-run' }).run!.budget_usd).toBeCloseTo(8, 9);
    expect(BudgetRun.leaseExtensions(leg.ledgerPath, 'pre-up-run')).toHaveLength(0);

    // Even if a later --new-run lease appends a kind='lease' cap row, unauthorized migration headroom stays refused.
    BudgetRun.openLease({ runId: 'pre-up-next', leaseUsd: 2, ledgerPath: leg.ledgerPath, newRun: true });
    expect(() => BudgetRun.openLease({ runId: 'pre-up-next', leaseUsd: 6, ledgerPath: leg.ledgerPath, allowGrow: true }))
      .toThrow(/no recorded set-cap authorization since migration/);

    // After explicit set-cap, growth within the authorized cap succeeds.
    setProgramCap({ ledgerPath: leg.ledgerPath, programCapUsd: 14, reason: 'explicit owner cap authorization' });
    const grown = BudgetRun.openLease({ runId: 'pre-up-next', leaseUsd: 6, ledgerPath: leg.ledgerPath, allowGrow: true });
    expect(grown.budgetUsd).toBeCloseTo(6, 9);
    expect(BudgetRun.leaseExtensions(leg.ledgerPath, 'pre-up-next')).toHaveLength(1);
    expect(verifyLedger(leg.ledgerPath)).toMatchObject({ ok: true, problems: [] });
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
      // Persisted run-summary.json reflects allRecords (trial 2 remains cap_stop: true), while invocation result stays separate.
      const runSummary = JSON.parse(readFileSync(join(runDir, 'run-summary.json'), 'utf8')) as {
        trials_recorded: number; trials_planned: number; cap_stop: boolean; complete: boolean;
      };
      expect(runSummary).toMatchObject({ trials_recorded: 3, trials_planned: 3, cap_stop: true, complete: false });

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

  test('bare --resume and --no-lease-grow do not grow a smaller open lease', async () => {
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

    // Bare --resume (no leaseUsd) defaults leaseUsd to manifest.spend_cap_usd ($10) but must NOT allow growth.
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

    // Explicit noLeaseGrow: true keeps an explicit leaseUsd from growing under --resume.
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

    // CLI runner/run.ts forwards --no-lease-grow and refuses malformed --lease-usd fail-closed.
    const cliNoGrow = spawnSync(process.execPath, [
      'runner/run.ts', 'run',
      '--manifest', manifestPath,
      '--harness-mode', 'process',
      '--resume',
      '--no-lease-grow',
      '--lease-usd', '5',
      '--ledger', ledgerPath,
      '--capture-upstream', 'anthropic=http://127.0.0.1:1',
    ], { cwd: ROOT, encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: tmp } });
    expect(cliNoGrow.status).toBe(2);
    expect(cliNoGrow.stderr).toContain('HE-PROXY-003');
    expect(cliNoGrow.stderr).toContain('was opened for $1.00, not $5.00');
    expect(BudgetRun.leaseExtensions(ledgerPath, runId)).toHaveLength(0);

    const cliEmptyLease = spawnSync(process.execPath, [
      'runner/run.ts', 'run',
      '--manifest', manifestPath,
      '--harness-mode', 'process',
      '--resume',
      '--ledger', ledgerPath,
      '--capture-upstream', 'anthropic=http://127.0.0.1:1',
      '--lease-usd', '',
    ], { cwd: ROOT, encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: tmp } });
    expect(cliEmptyLease.status).toBe(2);
    expect(cliEmptyLease.stderr).toContain('HE-PROXY-003');
    expect(cliEmptyLease.stderr).toContain('--lease-usd must be a positive number of dollars');

    // Positional parsing in runner/run.ts: option values like --image=--resume, --image --resume, or tokens after --
    // can never enable --resume or drop --no-lease-grow.
    const eqParsed = parseRunnerFlags(['--manifest', manifestPath, '--image=--resume', '--lease-usd=5'], true);
    expect(eqParsed.flag('--image')).toBe('--resume');
    expect(eqParsed.flag('--lease-usd')).toBe('5');
    expect(eqParsed.has('--resume')).toBe(false);

    const afterDash = parseRunnerFlags(['--manifest', manifestPath, '--', '--resume', '--lease-usd', '5'], true);
    expect(afterDash.has('--resume')).toBe(false);
    expect(afterDash.has('--lease-usd')).toBe(false);

    expect(() => parseRunnerFlags(['--manifest', manifestPath, '--image', '--resume', '--lease-usd', '5'], true))
      .toThrow(/--image requires a value/);
    expect(() => parseRunnerFlags(['--manifest', manifestPath, '--image', '--no-lease-grow', '--resume', '--lease-usd', '5'], true))
      .toThrow(/--image requires a value/);
    expect(() => parseRunnerFlags(['--manifest', manifestPath, '--lease-usd'], true))
      .toThrow(/--lease-usd requires a value/);

    const cliImgResume = spawnSync(process.execPath, [
      'runner/run.ts', 'run',
      '--manifest', manifestPath,
      '--harness-mode', 'process',
      '--image', '--resume',
      '--lease-usd', '5',
      '--ledger', ledgerPath,
      '--capture-upstream', 'anthropic=http://127.0.0.1:1',
    ], { cwd: ROOT, encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: tmp } });
    expect(cliImgResume.status).toBe(2);
    expect(cliImgResume.stderr).toContain('HE-RUN-002');
    expect(cliImgResume.stderr).toContain('--image requires a value');
    expect(BudgetRun.leaseExtensions(ledgerPath, runId)).toHaveLength(0);

    const cliImgEqResume = spawnSync(process.execPath, [
      'runner/run.ts', 'run',
      '--manifest', manifestPath,
      '--harness-mode', 'process',
      '--image=--resume',
      '--lease-usd=5',
      '--ledger', ledgerPath,
      '--capture-upstream', 'anthropic=http://127.0.0.1:1',
    ], { cwd: ROOT, encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: tmp } });
    expect(cliImgEqResume.status).toBe(2);
    expect(cliImgEqResume.stderr).toContain('HE-PROXY-003');
    expect(cliImgEqResume.stderr).toContain('was opened for $1.00, not $5.00');
    expect(BudgetRun.leaseExtensions(ledgerPath, runId)).toHaveLength(0);
  }, 60_000);

  test('filtered --cells resume preserves unresolved startup cap_stop from not-started.jsonl until that trial is recorded', async () => {
    let calls = 0;
    const fake = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: () => {
        calls++;
        return Response.json({
          id: `msg_ns_${calls}`, type: 'message', role: 'assistant', model: 'claude-sonnet-5-5',
          content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn',
          usage: { input_tokens: 1_000, output_tokens: 100 },
        });
      },
    });
    const origError = console.error;
    console.error = () => {};
    try {
      const runDir = mkdtempSync(join(tmp, 'not-started-cap-'));
      const ledgerPath = join(runDir, 'ledger.sqlite');
      const runId = 'anatomy-capture-not-started-cap';
      const tasksRoot = join(runDir, 'tasks');
      const muDir = join(tasksRoot, 'multiuser', 'dev', 't1');
      mkdirSync(muDir, { recursive: true });
      writeFileSync(join(muDir, 'task.toml'), 'id = "t1"\nslice = "multiuser"\nsplit = "dev"\ntime_budget_s = 20\nactors = ["dana-okafor"]\n\n[[turns]]\nactor = "dana-okafor"\nchannel = "north-team"\ntext = "hi"\n\n[predicates]\nrequired = []\nforbidden_effects = []\n');
      const baseCell = {
        harness: '_fixture', model: 'anthropic:claude-sonnet-5-5', slice: 'multiuser' as const, split: 'dev' as const,
        repetitions: 1, tasks: ['t1'], ceiling: { input_tokens: 20_000, output_tokens: 2_000 },
        harness_mode: 'process' as const, adapter: join(FIXTURES, 'serve-adapter.ts'),
      };
      const preregPath = join(runDir, 'prereg.json');
      writeFileSync(preregPath, JSON.stringify({
        schema_version: 1, run_id: runId, question: 'not-started startup cap stop persistence', tasks: {},
        cells: [{ ...baseCell, id: 'cellA' }, { ...baseCell, id: 'cellB' }],
        wall_clock_s: { multiuser: 120 }, spend_cap_usd: 1.0, drop_order: [], minimum_v01: [],
      } satisfies Prereg));
      const { prereg, sha256 } = loadPrereg(preregPath);
      const manifest = buildManifest(prereg, sha256, '2026-12-06T00:00:00Z', { tasksRoot });
      const manifestPath = join(runDir, 'manifest.json');
      writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

      const trialA = manifest.trials.find((t) => t.cell === 'cellA')!;
      // Record an unresolved startup cap_stop for cellA in not-started.jsonl.
      writeFileSync(join(runDir, 'not-started.jsonl'), JSON.stringify({
        at: '2026-12-06T00:00:00Z', trial_id: trialA.id, cell: 'cellA', error: 'startup cap stop', usd: 0, undrained: 0, cap_stop: true,
      }) + '\n');

      BudgetRun.openLease({ runId, leaseUsd: 0.25, ledgerPath, runner: 'metering-proxy' });
      setProgramCap({ ledgerPath, programCapUsd: 1.0, reason: 'not-started cap_stop test' });
      closeLedgers();

      // Filtered --cells cellB resume succeeds for cellB, yet run-summary.json must still report cap_stop: true for unresolved cellA.
      const rB = await executeRun(manifest, manifestPath, {
        harnessMode: 'process',
        resume: true,
        cells: ['cellB'],
        leaseUsd: 0.5,
        ledgerPath,
        capture: { upstream: { anthropic: `http://127.0.0.1:${fake.port}` }, dns: null },
        proxyEnv: PROXY_ENV,
        grade: stubGrade,
        log: () => {},
      });
      expect(rB.exit).toBe(RUN_EXIT.ok);
      const summaryAfterB = JSON.parse(readFileSync(join(runDir, 'run-summary.json'), 'utf8')) as {
        trials_recorded: number; trials_planned: number; cap_stop: boolean; complete: boolean;
      };
      expect(summaryAfterB).toMatchObject({ trials_recorded: 1, trials_planned: 2, cap_stop: true, complete: false });

      // Retrying cellA resolves the not-started startup cap_stop and marks the run complete.
      const rA = await executeRun(manifest, manifestPath, {
        harnessMode: 'process',
        resume: true,
        cells: ['cellA'],
        leaseUsd: 0.5,
        ledgerPath,
        capture: { upstream: { anthropic: `http://127.0.0.1:${fake.port}` }, dns: null },
        proxyEnv: PROXY_ENV,
        grade: stubGrade,
        log: () => {},
      });
      expect(rA.exit).toBe(RUN_EXIT.ok);
      const summaryAfterA = JSON.parse(readFileSync(join(runDir, 'run-summary.json'), 'utf8')) as {
        trials_recorded: number; trials_planned: number; cap_stop: boolean; complete: boolean;
      };
      expect(summaryAfterA).toMatchObject({ trials_recorded: 2, trials_planned: 2, cap_stop: false, complete: true });
    } finally {
      console.error = origError;
      fake.stop(true);
    }
  }, 120_000);
});
