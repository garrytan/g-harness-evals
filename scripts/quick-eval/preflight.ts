/**
 * Keyless --dry-run preflight for quick-eval ($0 paid API spend).
 *
 * Reuses the repository's existing mechanical gates:
 *   - scripts/eval-rigor/selftest.ts (planted-broken mutation self-test)
 *   - scripts/sandbox-hygiene/check-sandbox.ts (git-history & UTC clock hygiene)
 *   - scripts/quick-eval/pack.ts (on-disk manifest & public-only verification)
 *   - runner/pricing/model-pricing.ts (fail-closed canonical price lookup)
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runEvalSelftest, type SelftestReport } from '../eval-rigor/selftest.ts';
import { runSandboxHygiene, type SandboxHygieneReport } from '../sandbox-hygiene/check-sandbox.ts';
import { checkAdapterCommand, prepareTaskWorkspace, type AdapterCommandCheck } from './adapter.ts';
import {
  REPO_ROOT,
  estimateSuiteCost,
  verifyPackOnDisk,
  type PackVerificationReport,
  type QuickEvalSuite,
  type SanityTask,
  type SuiteCostEstimate,
} from './pack.ts';
import { validateCanonicalModel } from './proxy-harness.ts';
import { sanitizeAdapterLabel } from './scorecard.ts';

export const QUICK_EVAL_PREFLIGHT_SCHEMA = 'quick-eval-preflight/1' as const;

export interface PreflightCheckItem {
  name: string;
  ok: boolean;
  detail: string;
}

export interface PreflightReport {
  schema: typeof QUICK_EVAL_PREFLIGHT_SCHEMA;
  ok: boolean;
  checkedAt: string;
  suite: QuickEvalSuite;
  adapter: string;
  model: string;
  capUsd: number;
  mock: boolean;
  checks: PreflightCheckItem[];
  warnings: string[];
  costProjection: SuiteCostEstimate;
  pack: PackVerificationReport;
  adapterCheck: AdapterCommandCheck;
  selftest: SelftestReport;
  sandboxHygiene: SandboxHygieneReport;
}

export interface RunPreflightOptions {
  suite: QuickEvalSuite;
  tasks: readonly SanityTask[];
  adapter: string;
  model: string;
  capUsd: number;
  mock: boolean;
  allowBuiltinAdapter?: boolean;
  repoRoot?: string;
}

export async function runPreflight(options: RunPreflightOptions): Promise<PreflightReport> {
  const repoRoot = options.repoRoot ?? REPO_ROOT;
  const checks: PreflightCheckItem[] = [];
  const warnings: string[] = [];

  // 1. Spend cap validation (fail-closed)
  const capOk = Number.isFinite(options.capUsd) && options.capUsd > 0;
  checks.push({
    name: 'spend-cap',
    ok: capOk,
    detail: capOk
      ? `hard spend cap set to $${options.capUsd.toFixed(2)}`
      : `invalid spend cap: ${String(options.capUsd)} (must be > 0)`,
  });

  // 2. Pack manifest & public-only verification
  const pack = verifyPackOnDisk(repoRoot, options.tasks);
  checks.push({
    name: 'pack-manifests',
    ok: pack.ok,
    detail: pack.ok
      ? `${pack.checkedCount}/${options.tasks.length} public tasks verified on disk`
      : `${pack.errors.length} pack verification error(s): ${pack.errors.slice(0, 3).join('; ')}`,
  });

  // 3. Adapter command check (redact inline VAR=value prefixes in all emitted diagnostics)
  const safeAdapterLabel = sanitizeAdapterLabel(options.adapter);
  const rawAdapterCheck = checkAdapterCommand(options.adapter, options.mock || Boolean(options.allowBuiltinAdapter));
  const adapterCheck: AdapterCommandCheck = rawAdapterCheck.error
    ? { ...rawAdapterCheck, error: sanitizeAdapterLabel(rawAdapterCheck.error) }
    : rawAdapterCheck;
  checks.push({
    name: 'adapter-command',
    ok: adapterCheck.ok,
    detail: adapterCheck.ok
      ? `${adapterCheck.kind} adapter resolved: ${adapterCheck.resolved}`
      : adapterCheck.error ?? 'adapter check failed',
  });

  // 4. Canonical model pricing check (metering proxy fails closed on unpriced models)
  const modelCheck = validateCanonicalModel(options.model);
  checks.push({
    name: 'model-pricing',
    ok: modelCheck.ok,
    detail: modelCheck.ok
      ? `${options.model} found in canonical price table`
      : modelCheck.error ?? 'model pricing check failed',
  });

  // 5. Eval-rigor keyless mutation self-test (scripts/eval-rigor/selftest.ts)
  const selftest = await runEvalSelftest({ suites: ['sandbox-hygiene', 'lane-matrix'] });
  checks.push({
    name: 'eval-rigor-selftest',
    ok: selftest.verdict === 'pass',
    detail: `${selftest.verdict.toUpperCase()} (${selftest.summary.clean_baselines_passed}/${selftest.summary.clean_baselines_total} clean baselines, ${selftest.summary.mutations_caught}/${selftest.summary.mutations_total} planted mutations caught)`,
  });

  // 6. Sandbox hygiene check on a staged quick-eval task workspace (scripts/sandbox-hygiene/check-sandbox.ts)
  const sandboxTmp = mkdtempSync(join(tmpdir(), 'quick-eval-preflight-'));
  let sandboxHygiene: SandboxHygieneReport;
  try {
    const sampleTask = options.tasks[0]!;
    const staged = prepareTaskWorkspace(sampleTask, sandboxTmp, repoRoot);
    sandboxHygiene = await runSandboxHygiene({
      targetKind: 'workspace',
      targetPath: staged.workspaceDir,
      git: {
        repoDir: staged.workspaceDir,
        cutoffTimestamp: '2026-11-01T00:00:00Z',
        forbidTags: true,
        forbidRemotes: true,
      },
      clock: { env: { TZ: 'UTC' } },
      egress: false,
    });
  } finally {
    rmSync(sandboxTmp, { recursive: true, force: true });
  }
  checks.push({
    name: 'sandbox-hygiene',
    ok: sandboxHygiene.verdict === 'pass',
    detail: sandboxHygiene.verdict === 'pass'
      ? 'staged workspace passed git-history cutoff and UTC clock hygiene checks'
      : `sandbox hygiene failed (${sandboxHygiene.findings.map((f) => f.code).join(', ')})`,
  });

  // 7. Cost projection vs cap
  const costProjection = estimateSuiteCost(options.tasks);
  if (!options.mock && options.capUsd < costProjection.expectedUsd) {
    warnings.push(
      `--cap $${options.capUsd.toFixed(2)} is below the estimated live frontier cost (~$${costProjection.expectedUsd.toFixed(2)}); the proxy will halt cleanly if the cap is reached (recommended --cap ${costProjection.recommendedCapUsd})`,
    );
  }

  return {
    schema: QUICK_EVAL_PREFLIGHT_SCHEMA,
    ok: checks.every((c) => c.ok),
    checkedAt: new Date().toISOString(),
    suite: options.suite,
    adapter: safeAdapterLabel,
    model: options.model,
    capUsd: options.capUsd,
    mock: options.mock,
    checks,
    warnings,
    costProjection,
    pack,
    adapterCheck,
    selftest,
    sandboxHygiene,
  };
}

export function formatPreflightSummary(report: PreflightReport): string {
  const lines: string[] = [
    `quick-eval preflight: ${report.ok ? 'PASS' : 'FAIL'} ($0 spend)`,
    `Suite: ${report.suite} (${report.costProjection.taskCount} tasks) | Adapter: ${report.adapter} | Model: ${report.model} | Cap: $${report.capUsd.toFixed(2)}`,
    '',
  ];
  for (const check of report.checks) {
    lines.push(`  [${check.ok ? 'PASS' : 'FAIL'}] ${check.name}: ${check.detail}`);
  }
  lines.push(
    '',
    `Projected live frontier cost: ~$${report.costProjection.expectedUsd.toFixed(2)} (range $${report.costProjection.lowUsd.toFixed(2)}-$${report.costProjection.highUsd.toFixed(2)}; recommended --cap ${report.costProjection.recommendedCapUsd})`,
  );
  for (const warning of report.warnings) {
    lines.push(`  [WARN] ${warning}`);
  }
  return lines.join('\n');
}
