/**
 * Shared fail-closed pre-launch gates (R152):
 *   1. Keyless planted-bug selftest (scripts/eval-rigor/selftest.ts, $0 API)
 *   2. 1-call live provider API key/quota preflight (scripts/eval-rigor/api-preflight.ts)
 *
 * Wired fail-closed into runner/run.ts (preflight and run), scripts/frontier-harbor/week.ts,
 * and Ubicloud fleet boot paths before any paid wave or VM boot starts.
 */

import { randomBytes } from 'node:crypto';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { RunnerError } from '../errors.ts';
import {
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

export interface ApiPreflightGateOptions extends ResolveTargetsInput {
  env?: Record<string, string | undefined>;
  baseUrls?: Partial<Record<ApiPreflightProvider, string>>;
  baseUrlSpecs?: readonly string[];
  fetchImpl?: typeof fetch;
  ledgerPath?: string;
  timeoutMs?: number;
  outPath?: string;
  skipReason?: 'capture_mode' | 'fake_upstream' | 'scripted_mode';
  apiPreflightFn?: (opts: RunApiPreflightOptions) => Promise<ApiPreflightReport>;
  log?: (line: string) => void;
}

export interface PreLaunchGatesOptions extends ApiPreflightGateOptions {
  selftestOutPath?: string;
  apiOutPath?: string;
  selftestFn?: () => Promise<SelftestReport>;
  skipApiReason?: 'capture_mode' | 'fake_upstream' | 'scripted_mode';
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
      ledger: { path: null, lease_usd: 0, spent_usd: 0 },
      summary: { total: 0, passed: 0, failed: 0 },
      probes: [],
    };
    if (opts.outPath) writeJsonAtomic(opts.outPath, skippedReport);
    opts.log?.(`PREFLIGHT: api-preflight skipped (${opts.skipReason})`);
    return skippedReport;
  }

  const env = opts.env ?? process.env;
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
      ledger: { path: null, lease_usd: 0, spent_usd: 0 },
      summary: { total: 0, passed: 0, failed: 0 },
      probes: [],
    };
    if (opts.outPath) writeJsonAtomic(opts.outPath, emptyReport);
    opts.log?.('PREFLIGHT: api-preflight ok (0 live provider keys required)');
    return emptyReport;
  }

  let baseUrls: Partial<Record<ApiPreflightProvider, string>>;
  try {
    baseUrls = {
      ...baseUrlsFromEnv(env),
      ...(opts.baseUrlSpecs?.length ? parseLoopbackBaseUrls(opts.baseUrlSpecs) : {}),
      ...(opts.baseUrls ?? {}),
    };
  } catch (err) {
    throw new RunnerError('HE-RUN-002', err instanceof Error ? err.message : String(err));
  }

  const ledgerPath = opts.ledgerPath ?? (opts.outPath ? join(dirname(resolve(opts.outPath)), 'preflight-api-ledger.sqlite') : undefined);
  const report = await (opts.apiPreflightFn ?? runApiPreflight)({
    targets,
    env,
    baseUrls,
    fetchImpl: opts.fetchImpl,
    ledgerPath,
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

  if (opts.skipApiReason) {
    opts.log?.(`PREFLIGHT: api-preflight skipped (${opts.skipApiReason})`);
    return { selftest, api: null };
  }

  const api = await enforceApiPreflightGate({
    ...opts,
    outPath: opts.apiOutPath ?? opts.outPath,
  });
  return { selftest, api };
}
