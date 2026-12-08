/**
 * Shared fail-closed pre-launch gates (R152):
 *   1. Keyless planted-bug selftest (scripts/eval-rigor/selftest.ts, $0 API)
 *   2. 1-call live provider API key/quota preflight (scripts/eval-rigor/api-preflight.ts)
 *
 * Wired fail-closed into runner/run.ts (preflight and run), scripts/frontier-harbor/week.ts,
 * and Ubicloud fleet boot paths before any paid wave or VM boot starts.
 */

import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { RunnerError } from '../errors.ts';
import { ledgerStatus } from '../ledger/budget-ledger.ts';
import {
  API_PREFLIGHT_MOCK_URLS_ENV,
  baseUrlsFromEnv,
  EVAL_API_PREFLIGHT_SCHEMA,
  parseLoopbackBaseUrls,
  resolveApiPreflightTargets,
  runApiPreflight,
  type ApiPreflightProvider,
  type ApiPreflightReport,
  type ResolveTargetsInput,
  type RunApiPreflightOptions,
} from '../../scripts/eval-rigor/api-preflight.ts';
import { runEvalSelftest, type SelftestReport } from '../../scripts/eval-rigor/selftest.ts';

function writeJsonAtomic(outPath: string, data: unknown): void {
  const absOut = resolve(outPath);
  mkdirSync(dirname(absOut), { recursive: true });
  const tmpOut = join(dirname(absOut), `.${basename(absOut)}.tmp.${process.pid}.${randomBytes(6).toString('hex')}`);
  try {
    writeFileSync(tmpOut, JSON.stringify(data, null, 2) + '\n');
    renameSync(tmpOut, absOut);
  } catch (err) {
    try { rmSync(tmpOut, { force: true }); } catch { /* ignore */ }
    throw err;
  }
}

export interface SelftestGateOptions {
  outPath?: string;
  selftestFn?: () => Promise<SelftestReport>;
  log?: (line: string) => void;
}

export type ApiPreflightSkipReason =
  | 'capture_mode'
  | 'fake_upstream'
  | 'scripted_mode'
  | 'no_pending_trials'
  | 'spend_stopped';

export interface ApiPreflightGateOptions extends ResolveTargetsInput {
  env?: Record<string, string | undefined>;
  baseUrls?: Partial<Record<ApiPreflightProvider, string>>;
  baseUrlSpecs?: readonly string[];
  /** Explicit allow-flag for loopback mock URL overrides (default false: live/counted launches refuse all overrides). */
  allowMockBaseUrls?: boolean;
  /** Whether to read ambient HE_API_PREFLIGHT_MOCK_URLS when allowMockBaseUrls is true (default false for runner/run.ts). */
  allowEnvMockBaseUrls?: boolean;
  fetchImpl?: typeof fetch;
  ledgerPath?: string;
  /** Optional existing run/program ledger checked fail-closed BEFORE any probe is sent (never mutated). */
  checkBudgetLedgerPath?: string;
  checkBudgetRunId?: string;
  allowLeaseGrow?: boolean;
  /** Extra headroom above single-pass reservation when creating a brand-new probe ledger (never raises an existing cap). */
  initialHeadroomUsd?: number;
  timeoutMs?: number;
  outPath?: string;
  skipReason?: ApiPreflightSkipReason;
  apiPreflightFn?: (opts: RunApiPreflightOptions) => Promise<ApiPreflightReport>;
  log?: (line: string) => void;
}

export interface PreLaunchGatesOptions extends ApiPreflightGateOptions {
  selftestOutPath?: string;
  apiOutPath?: string;
  selftestFn?: () => Promise<SelftestReport>;
  skipApiReason?: ApiPreflightSkipReason;
}

export async function enforceSelftestGate(opts: SelftestGateOptions = {}): Promise<SelftestReport> {
  const report = await (opts.selftestFn ? opts.selftestFn() : runEvalSelftest());
  if (opts.outPath) writeJsonAtomic(opts.outPath, report);

  if (report.verdict !== 'pass') {
    const failedCases = report.cases.filter((c) => !c.ok).map((c) => `${c.id} (${c.detail})`);
    throw new RunnerError(
      'HE-EVAL-001',
      `keyless planted-bug selftest failed (${report.summary.failed}/${report.summary.total} failed: ${failedCases.slice(0, 4).join('; ')}${failedCases.length > 4 ? `; and ${failedCases.length - 4} more` : ''}); refusing to proceed. fix: run bun scripts/eval-rigor/selftest.ts and repair the broken gate before launching`,
    );
  }

  opts.log?.(
    `PREFLIGHT: selftest pass (${report.summary.clean_baselines_passed}/${report.summary.clean_baselines_total} clean baselines, ${report.summary.mutations_caught}/${report.summary.mutations_total} planted mutations caught across ${report.suites.join(', ')})`,
  );
  return report;
}

export async function enforceApiPreflightGate(opts: ApiPreflightGateOptions): Promise<ApiPreflightReport> {
  if (opts.skipReason) {
    const skippedReport: ApiPreflightReport = {
      schema: EVAL_API_PREFLIGHT_SCHEMA,
      verdict: 'pass',
      ok: true,
      checked_at: new Date().toISOString(),
      mocked: false,
      skipped_reason: opts.skipReason,
      ledger: { path: null, lease_usd: 0, committed_usd: 0, measured_usd: 0, usage_unknown_usd: 0, spent_usd: 0 },
      summary: { total: 0, passed: 0, failed: 0 },
      probes: [],
    };
    if (opts.outPath) writeJsonAtomic(opts.outPath, skippedReport);
    opts.log?.(`PREFLIGHT: api-preflight skipped (${opts.skipReason})`);
    return skippedReport;
  }

  const env = opts.env ?? process.env;
  const allowMocks = opts.allowMockBaseUrls === true;
  const hasEnvMocks = (env[API_PREFLIGHT_MOCK_URLS_ENV] ?? '').trim().length > 0;
  const hasExplicitMocks = (opts.baseUrlSpecs?.length ?? 0) > 0 || Object.keys(opts.baseUrls ?? {}).length > 0;
  if (!allowMocks && (hasExplicitMocks || hasEnvMocks)) {
    throw new RunnerError(
      'HE-RUN-002',
      `api-preflight mock URL overrides (--api-preflight-url / ${API_PREFLIGHT_MOCK_URLS_ENV}) are refused on live/counted runs`,
    );
  }
  if (allowMocks && !opts.allowEnvMockBaseUrls && hasEnvMocks && !hasExplicitMocks) {
    throw new RunnerError(
      'HE-RUN-002',
      `ambient ${API_PREFLIGHT_MOCK_URLS_ENV} is ignored on runner invocations; pass explicit --api-preflight-url on uncounted test runs only`,
    );
  }

  let targets;
  try {
    targets = resolveApiPreflightTargets({
      models: opts.models,
      providers: opts.providers,
      manifest: opts.manifest,
      prereg: opts.prereg,
      cells: opts.cells,
      shard: opts.shard,
      geminiRoute: opts.geminiRoute,
    });
  } catch (err) {
    throw new RunnerError('HE-RUN-002', `api-preflight target resolution failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  if (targets.length === 0) {
    const emptyReport: ApiPreflightReport = {
      schema: EVAL_API_PREFLIGHT_SCHEMA,
      verdict: 'pass',
      ok: true,
      checked_at: new Date().toISOString(),
      mocked: false,
      skipped_reason: 'no_live_providers',
      ledger: { path: null, lease_usd: 0, committed_usd: 0, measured_usd: 0, usage_unknown_usd: 0, spent_usd: 0 },
      summary: { total: 0, passed: 0, failed: 0 },
      probes: [],
    };
    if (opts.outPath) writeJsonAtomic(opts.outPath, emptyReport);
    opts.log?.('PREFLIGHT: api-preflight ok (0 live provider keys required)');
    return emptyReport;
  }

  let baseUrls: Partial<Record<ApiPreflightProvider, string>> = {};
  if (allowMocks) {
    try {
      baseUrls = {
        ...(opts.allowEnvMockBaseUrls ? baseUrlsFromEnv(env) : {}),
        ...(opts.baseUrlSpecs?.length ? parseLoopbackBaseUrls(opts.baseUrlSpecs) : {}),
        ...(opts.baseUrls ?? {}),
      };
    } catch (err) {
      throw new RunnerError('HE-RUN-002', err instanceof Error ? err.message : String(err));
    }
  }

  // Check the run's existing ledger (when present and probes are live/unmocked) BEFORE sending any paid probe.
  const hasLiveTarget = targets.some((t) => !baseUrls[t.provider]);
  if (hasLiveTarget && opts.checkBudgetLedgerPath && existsSync(opts.checkBudgetLedgerPath)) {
    let st;
    try {
      st = ledgerStatus({ ledgerPath: opts.checkBudgetLedgerPath, runId: opts.checkBudgetRunId });
    } catch (err) {
      throw new RunnerError(
        'HE-EVAL-002',
        `cannot read run ledger ${opts.checkBudgetLedgerPath} before live API preflight: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (st.totals.program_cap_usd !== null && (st.totals.remaining_usd ?? 0) <= 1e-9) {
      throw new RunnerError(
        'HE-EVAL-002',
        `run ledger ${opts.checkBudgetLedgerPath} is exhausted ($${st.totals.committed_usd.toFixed(4)} committed of $${st.totals.program_cap_usd.toFixed(2)} program cap); refusing paid API preflight`,
      );
    }
    if (st.run && st.run.remaining_usd <= 1e-9 && !opts.allowLeaseGrow) {
      throw new RunnerError(
        'HE-EVAL-002',
        `run lease ${st.run.run_id} in ${opts.checkBudgetLedgerPath} is exhausted ($${st.run.committed_usd.toFixed(4)} of $${st.run.budget_usd.toFixed(2)}); refusing paid API preflight`,
      );
    }
  }

  const ledgerPath = opts.ledgerPath ?? (opts.outPath ? join(dirname(resolve(opts.outPath)), 'preflight-api-ledger.sqlite') : undefined);
  const report = await (opts.apiPreflightFn ?? runApiPreflight)({
    targets,
    env,
    baseUrls,
    fetchImpl: opts.fetchImpl,
    ledgerPath,
    initialHeadroomUsd: opts.initialHeadroomUsd,
    timeoutMs: opts.timeoutMs,
  });

  if (opts.outPath) writeJsonAtomic(opts.outPath, report);

  if (!report.ok) {
    const failures = report.probes
      .filter((p) => !p.ok)
      .map((p) => `${p.provider} (${p.env_var}, model=${p.model}, status=${p.status ?? 'none'}, ${p.code}${p.error_summary ? `: ${p.error_summary}` : ''})`);
    throw new RunnerError(
      'HE-EVAL-002',
      `live provider API key/quota preflight failed for ${report.summary.failed}/${report.summary.total} provider(s): ${failures.join('; ')}; refusing to proceed. fix: verify API key, quota/credits, and model availability, then rerun`,
    );
  }

  const passedSummary = report.probes
    .map((p) => `${p.provider}:${p.model} HTTP ${p.status}`)
    .join(', ');
  opts.log?.(`PREFLIGHT: api-preflight pass (${report.summary.passed}/${report.summary.total}: ${passedSummary})`);
  return report;
}

export async function enforcePreLaunchGates(opts: PreLaunchGatesOptions): Promise<{
  selftest: SelftestReport;
  api: ApiPreflightReport | null;
}> {
  const selftest = await enforceSelftestGate({
    outPath: opts.selftestOutPath,
    selftestFn: opts.selftestFn,
    log: opts.log,
  });

  const api = await enforceApiPreflightGate({
    ...opts,
    skipReason: opts.skipApiReason ?? opts.skipReason,
    outPath: opts.apiOutPath ?? opts.outPath,
  });
  return { selftest, api };
}
