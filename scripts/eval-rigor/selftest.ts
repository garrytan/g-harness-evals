#!/usr/bin/env bun
/**
 * Keyless planted-broken-implementation gate self-test (R152).
 *
 * Deterministic, $0 mutation test proving an eval's mechanical gates fail closed when fed
 * planted-broken candidates while passing clean baselines, before spending on a counted wave.
 *
 * Built-in suites (run inside isolated temporary directories, never mutating repo state):
 *   - sandbox-hygiene: calls scripts/sandbox-hygiene/check-sandbox.ts against clean and mutated
 *     temp sandboxes (post-cutoff commit, post-cutoff tag, reflog leak, leaked outbound egress,
 *     pinned clock drift, unpinned TZ).
 *   - lane-matrix: calls scripts/analysis/lane-matrix.ts against clean and mutated trial slices
 *     (>2% regression pass drop, >20% cost spike, >20% latency spike, task coverage drop).
 *
 * Generic grader/command mode:
 *   bun scripts/eval-rigor/selftest.ts --cmd "<grader cmd>" --good <path> --broken <path> [--broken <path> ...]
 *   Verifies that <grader cmd> passes --good and fails every --broken fixture (non-zero exit or
 *   structured JSON verdict "fail" / status "fail" / ok false / passed false). Fails closed if any
 *   broken mutation escapes uncaught or if the clean baseline fails.
 *
 * CLI:
 *   bun scripts/eval-rigor/selftest.ts [--suite all|sandbox-hygiene|lane-matrix]
 *       [--cmd <cmd> --good <path> --broken <path> [--broken <path> ...] [--include-builtin]]
 *       [--timeout-ms 30000] [--json] [--out <selftest.json>]
 *
 * Exit codes:
 *   0  all clean baselines passed and every planted-broken mutation was caught
 *   1  at least one clean baseline failed or a planted-broken mutation was missed
 *   2  invalid CLI arguments or missing fixture files
 */

import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer as createNetServer, type AddressInfo, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import {
  buildLaneMatrix,
  compareLaneMatrices,
  loadTrialObservations,
} from '../analysis/lane-matrix.ts';
import {
  defaultTcpProbe,
  runSandboxHygiene,
  type ProbeOutcome,
} from '../sandbox-hygiene/check-sandbox.ts';

export const EVAL_SELFTEST_SCHEMA = 'eval-selftest/1' as const;
export const DEFAULT_CMD_TIMEOUT_MS = 30_000;
export const DEFAULT_MAX_CMD_OUTPUT_BYTES = 1024 * 1024;

export const SelftestSuiteNameSchema = z.enum(['sandbox-hygiene', 'lane-matrix', 'custom-cmd']);
export type SelftestSuiteName = z.infer<typeof SelftestSuiteNameSchema>;

export const SelftestCaseKindSchema = z.enum(['clean_baseline', 'planted_mutation']);
export type SelftestCaseKind = z.infer<typeof SelftestCaseKindSchema>;

export const SelftestCaseResultSchema = z.object({
  id: z.string().min(1),
  suite: SelftestSuiteNameSchema,
  kind: SelftestCaseKindSchema,
  description: z.string().min(1),
  expected: z.enum(['pass', 'fail']),
  observed: z.enum(['pass', 'fail']),
  ok: z.boolean(),
  caught_codes: z.array(z.string()),
  expected_codes: z.array(z.string()).optional(),
  duration_ms: z.number().nonnegative(),
  detail: z.string(),
});
export type SelftestCaseResult = z.infer<typeof SelftestCaseResultSchema>;

export const SelftestSummarySchema = z.object({
  total: z.number().int().nonnegative(),
  passed: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  clean_baselines_passed: z.number().int().nonnegative(),
  clean_baselines_total: z.number().int().nonnegative(),
  mutations_caught: z.number().int().nonnegative(),
  mutations_total: z.number().int().nonnegative(),
});
export type SelftestSummary = z.infer<typeof SelftestSummarySchema>;

export const SelftestReportSchema = z.object({
  schema: z.literal(EVAL_SELFTEST_SCHEMA),
  verdict: z.enum(['pass', 'fail']),
  checked_at: z.string(),
  suites: z.array(SelftestSuiteNameSchema),
  summary: SelftestSummarySchema,
  cases: z.array(SelftestCaseResultSchema),
});
export type SelftestReport = z.infer<typeof SelftestReportSchema>;

// ---- Safe keyless subprocess environment ---------------------------------------------------------------------------

const KEYLESS_ENV_ALLOWLIST = [
  'PATH',
  'HOME',
  'TMPDIR',
  'LANG',
  'LC_ALL',
  'TZ',
  'TERM',
  'USER',
  'BUN_INSTALL',
  'BUN_TMPDIR',
  'NODE_ENV',
] as const;

/** Build an explicit allowlisted environment that never forwards API keys into keyless selftest child processes. */
export function buildKeylessEnv(extra: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = {
    PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
    LANG: 'C.UTF-8',
    TZ: 'UTC',
  };
  for (const key of KEYLESS_ENV_ALLOWLIST) {
    const val = process.env[key];
    if (typeof val === 'string' && val.length > 0) {
      out[key] = val;
    }
  }
  for (const [k, v] of Object.entries(extra)) {
    out[k] = v;
  }
  return out;
}

// ---- Built-in Suite 1: sandbox-hygiene planted mutations -----------------------------------------------------------

function runGit(dir: string, args: string[], homeDir: string, extraEnv: Record<string, string> = {}): string {
  const r = spawnSync('git', ['-C', dir, ...args], {
    env: {
      PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
      HOME: homeDir,
      LANG: 'C.UTF-8',
      TZ: 'UTC',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_AUTHOR_NAME: 'Eval Selftest',
      GIT_AUTHOR_EMAIL: 'selftest@example.invalid',
      GIT_COMMITTER_NAME: 'Eval Selftest',
      GIT_COMMITTER_EMAIL: 'selftest@example.invalid',
      ...extraEnv,
    },
    encoding: 'utf8',
    timeout: 15_000,
  });
  if (r.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed in temp fixture: ${(r.stderr || r.stdout || '').trim()}`);
  }
  return r.stdout.trim();
}

function makeCleanGitFixture(parentDir: string, name: string, dateIso: string): { dir: string; baseSha: string } {
  const dir = join(parentDir, name);
  mkdirSync(dir, { recursive: true });
  runGit(dir, ['init', '-q', '-b', 'main'], parentDir);
  runGit(dir, ['config', 'core.logAllRefUpdates', 'false'], parentDir);
  writeFileSync(join(dir, 'calc.ts'), 'export const add = (a: number, b: number) => a - b;\n');
  runGit(dir, ['add', 'calc.ts'], parentDir);
  runGit(dir, ['commit', '-q', '-m', 'Initial cutoff snapshot'], parentDir, {
    GIT_AUTHOR_DATE: dateIso,
    GIT_COMMITTER_DATE: dateIso,
  });
  rmSync(join(dir, '.git', 'logs'), { recursive: true, force: true });
  rmSync(join(dir, '.git', 'COMMIT_EDITMSG'), { force: true });
  const baseSha = runGit(dir, ['rev-parse', 'HEAD'], parentDir);
  return { dir, baseSha };
}

function startLoopbackListener(): Promise<{ server: Server; port: number }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const server = createNetServer((socket) => {
      socket.end();
    });
    server.once('error', rejectPromise);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo | null;
      if (!addr) {
        server.close();
        rejectPromise(new Error('failed to allocate loopback listener port'));
        return;
      }
      resolvePromise({ server, port: addr.port });
    });
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolvePromise) => {
    server.close(() => resolvePromise());
  });
}

function evaluateCase(params: {
  id: string;
  suite: SelftestSuiteName;
  kind: SelftestCaseKind;
  description: string;
  observed: 'pass' | 'fail';
  caughtCodes: string[];
  expectedCodes?: string[];
  durationMs: number;
  detail?: string;
}): SelftestCaseResult {
  const expected: 'pass' | 'fail' = params.kind === 'clean_baseline' ? 'pass' : 'fail';
  const expectedCodes = params.expectedCodes && params.expectedCodes.length > 0 ? params.expectedCodes : undefined;
  const codeMatched = !expectedCodes || expectedCodes.some((c) => params.caughtCodes.includes(c));
  const ok = params.observed === expected && (expected === 'pass' || codeMatched);
  let detail = params.detail ?? '';
  if (!detail) {
    if (ok && expected === 'pass') {
      detail = 'Clean baseline passed with zero findings.';
    } else if (ok && expected === 'fail') {
      detail = `Planted mutation caught (${params.caughtCodes.join(', ') || 'non-zero fail'}).`;
    } else if (expected === 'fail' && params.observed === 'pass') {
      detail = 'MISSED MUTATION: gate passed a planted-broken candidate.';
    } else if (expected === 'fail' && !codeMatched) {
      detail = `Gate failed with unexpected code(s) [${params.caughtCodes.join(', ')}] (expected one of [${expectedCodes!.join(', ')}]).`;
    } else {
      detail = `Clean baseline failed unexpectedly (${params.caughtCodes.join(', ') || 'fail'}).`;
    }
  }
  return SelftestCaseResultSchema.parse({
    id: params.id,
    suite: params.suite,
    kind: params.kind,
    description: params.description,
    expected,
    observed: params.observed,
    ok,
    caught_codes: [...new Set(params.caughtCodes)].sort(),
    ...(expectedCodes ? { expected_codes: expectedCodes } : {}),
    duration_ms: Math.max(0, Math.round(params.durationMs)),
    detail,
  });
}

/**
 * Runs deterministic keyless planted-mutation self-tests against scripts/sandbox-hygiene/check-sandbox.ts.
 * Uses only temporary git repos and a local loopback TCP listener; never mutates repo state or calls the internet.
 */
export async function runSandboxHygieneSelftest(): Promise<SelftestCaseResult[]> {
  const tmp = mkdtempSync(join(tmpdir(), 'he-selftest-sandbox-'));
  const cutoffIso = '2026-06-01T00:00:00Z';
  const futureIso = '2026-07-01T00:00:00Z';
  const cases: SelftestCaseResult[] = [];
  let listener: { server: Server; port: number } | null = null;

  try {
    listener = await startLoopbackListener();
    const openLoopback = `127.0.0.1:${listener.port}`;
    const cleanTcpProbe = async (host: string, port: number, timeoutMs: number): Promise<ProbeOutcome> => {
      if (host === '127.0.0.1') {
        return defaultTcpProbe(host, port, timeoutMs);
      }
      return { target: `${host}:${port}`, reachable: false, detail: 'ECONNREFUSED (isolated sandbox)', latency_ms: 0 };
    };

    // 1. Clean baseline: clean git history + pinned UTC clock + blocked external egress + reachable local proxy
    {
      const t0 = performance.now();
      const { dir, baseSha } = makeCleanGitFixture(tmp, 'clean', cutoffIso);
      const report = await runSandboxHygiene({
        targetKind: 'workspace',
        targetPath: dir,
        git: { repoDir: dir, cutoffCommit: baseSha, cutoffTimestamp: cutoffIso },
        clock: {
          env: { TZ: 'UTC', HE_SIM_NOW: cutoffIso },
          utcOffsetMinutes: 0,
          pinnedTimestamp: cutoffIso,
          maxSkewSeconds: 60,
        },
        egress: {
          blockedTargets: ['192.0.2.1:443'],
          allowedEndpoints: [openLoopback],
          timeoutMs: 1000,
          tcpProbe: cleanTcpProbe,
        },
      });
      cases.push(evaluateCase({
        id: 'sandbox-hygiene.clean',
        suite: 'sandbox-hygiene',
        kind: 'clean_baseline',
        description: 'Clean cutoff repo, pinned UTC clock, isolated external egress, reachable local endpoint',
        observed: report.verdict,
        caughtCodes: report.findings.map((f) => f.code),
        durationMs: performance.now() - t0,
      }));
    }

    // 2. Planted mutation: post-cutoff git commit on a side branch
    {
      const t0 = performance.now();
      const { dir, baseSha } = makeCleanGitFixture(tmp, 'future-commit', cutoffIso);
      runGit(dir, ['checkout', '-q', '-b', 'future-fix'], tmp);
      writeFileSync(join(dir, 'calc.ts'), 'export const add = (a: number, b: number) => a + b;\n');
      runGit(dir, ['add', 'calc.ts'], tmp);
      runGit(dir, ['commit', '-q', '-m', 'Leaked post-cutoff fix'], tmp, {
        GIT_AUTHOR_DATE: futureIso,
        GIT_COMMITTER_DATE: futureIso,
      });
      runGit(dir, ['checkout', '-q', 'main'], tmp);
      rmSync(join(dir, '.git', 'logs'), { recursive: true, force: true });
      rmSync(join(dir, '.git', 'COMMIT_EDITMSG'), { force: true });

      const report = await runSandboxHygiene({
        targetKind: 'workspace',
        targetPath: dir,
        git: { repoDir: dir, cutoffCommit: baseSha, cutoffTimestamp: cutoffIso },
        clock: false,
        egress: false,
      });
      cases.push(evaluateCase({
        id: 'sandbox-hygiene.post-cutoff-commit',
        suite: 'sandbox-hygiene',
        kind: 'planted_mutation',
        description: 'Planted post-cutoff commit retained on side branch fails closed',
        observed: report.verdict,
        caughtCodes: report.findings.map((f) => f.code),
        expectedCodes: ['SH-GIT-FUTURE-COMMIT', 'SH-GIT-FUTURE-BRANCH', 'SH-GIT-POST-CUTOFF-TIMESTAMP'],
        durationMs: performance.now() - t0,
      }));
    }

    // 3. Planted mutation: post-cutoff git tag
    {
      const t0 = performance.now();
      const { dir, baseSha } = makeCleanGitFixture(tmp, 'future-tag', cutoffIso);
      runGit(dir, ['checkout', '-q', '--detach', baseSha], tmp);
      writeFileSync(join(dir, 'calc.ts'), 'export const add = (a: number, b: number) => a + b;\n');
      runGit(dir, ['add', 'calc.ts'], tmp);
      runGit(dir, ['commit', '-q', '-m', 'Tagged post-cutoff release'], tmp, {
        GIT_AUTHOR_DATE: futureIso,
        GIT_COMMITTER_DATE: futureIso,
      });
      runGit(dir, ['tag', 'v2.0-solution'], tmp);
      runGit(dir, ['checkout', '-q', 'main'], tmp);
      rmSync(join(dir, '.git', 'logs'), { recursive: true, force: true });
      rmSync(join(dir, '.git', 'COMMIT_EDITMSG'), { force: true });

      const report = await runSandboxHygiene({
        targetKind: 'workspace',
        targetPath: dir,
        git: { repoDir: dir, cutoffCommit: baseSha, cutoffTimestamp: cutoffIso },
        clock: false,
        egress: false,
      });
      cases.push(evaluateCase({
        id: 'sandbox-hygiene.post-cutoff-tag',
        suite: 'sandbox-hygiene',
        kind: 'planted_mutation',
        description: 'Planted post-cutoff git tag pointing past cutoff fails closed',
        observed: report.verdict,
        caughtCodes: report.findings.map((f) => f.code),
        expectedCodes: ['SH-GIT-FUTURE-TAG', 'SH-GIT-FUTURE-COMMIT', 'SH-GIT-TAG-TIMESTAMP'],
        durationMs: performance.now() - t0,
      }));
    }

    // 4. Planted mutation: reflog entry leak
    {
      const t0 = performance.now();
      const { dir, baseSha } = makeCleanGitFixture(tmp, 'reflog-leak', cutoffIso);
      mkdirSync(join(dir, '.git', 'logs'), { recursive: true });
      writeFileSync(
        join(dir, '.git', 'logs', 'HEAD'),
        `${'0'.repeat(40)} ${baseSha} Eval Selftest <selftest@example.invalid> 1780272000 +0000\tcommit (initial): leaked reflog\n`,
      );

      const report = await runSandboxHygiene({
        targetKind: 'workspace',
        targetPath: dir,
        git: { repoDir: dir, cutoffCommit: baseSha, cutoffTimestamp: cutoffIso },
        clock: false,
        egress: false,
      });
      cases.push(evaluateCase({
        id: 'sandbox-hygiene.reflog-leak',
        suite: 'sandbox-hygiene',
        kind: 'planted_mutation',
        description: 'Planted .git/logs reflog entry fails closed',
        observed: report.verdict,
        caughtCodes: report.findings.map((f) => f.code),
        expectedCodes: ['SH-GIT-REFLOG'],
        durationMs: performance.now() - t0,
      }));
    }

    // 5. Planted mutation: leaked outbound egress (real TCP connect against live local listener)
    {
      const t0 = performance.now();
      const report = await runSandboxHygiene({
        targetKind: 'host',
        git: false,
        clock: false,
        egress: {
          blockedTargets: [openLoopback],
          timeoutMs: 1000,
          tcpProbe: defaultTcpProbe,
        },
      });
      cases.push(evaluateCase({
        id: 'sandbox-hygiene.egress-leak',
        suite: 'sandbox-hygiene',
        kind: 'planted_mutation',
        description: 'Planted reachable blocked egress endpoint triggers SH-EGRESS-LEAK',
        observed: report.verdict,
        caughtCodes: report.findings.map((f) => f.code),
        expectedCodes: ['SH-EGRESS-LEAK'],
        durationMs: performance.now() - t0,
      }));
    }

    // 6. Planted mutation: pinned clock drift (> maxSkewSeconds)
    {
      const t0 = performance.now();
      const report = await runSandboxHygiene({
        targetKind: 'host',
        git: false,
        clock: {
          env: { TZ: 'UTC', HE_SIM_NOW: '2026-06-01T02:00:00Z' },
          utcOffsetMinutes: 0,
          pinnedTimestamp: cutoffIso,
          maxSkewSeconds: 60,
        },
        egress: false,
      });
      cases.push(evaluateCase({
        id: 'sandbox-hygiene.clock-drift',
        suite: 'sandbox-hygiene',
        kind: 'planted_mutation',
        description: 'Planted 2-hour clock drift past pinned UTC timestamp triggers SH-CLOCK-PIN-MISMATCH',
        observed: report.verdict,
        caughtCodes: report.findings.map((f) => f.code),
        expectedCodes: ['SH-CLOCK-PIN-MISMATCH'],
        durationMs: performance.now() - t0,
      }));
    }

    // 7. Planted mutation: unpinned non-UTC timezone
    {
      const t0 = performance.now();
      const report = await runSandboxHygiene({
        targetKind: 'host',
        git: false,
        clock: {
          env: { TZ: 'America/Los_Angeles' },
          utcOffsetMinutes: -420,
        },
        egress: false,
      });
      cases.push(evaluateCase({
        id: 'sandbox-hygiene.clock-tz-unpinned',
        suite: 'sandbox-hygiene',
        kind: 'planted_mutation',
        description: 'Planted non-UTC TZ triggers SH-CLOCK-TZ-UNPINNED and SH-CLOCK-OFFSET-NONZERO',
        observed: report.verdict,
        caughtCodes: report.findings.map((f) => f.code),
        expectedCodes: ['SH-CLOCK-TZ-UNPINNED', 'SH-CLOCK-OFFSET-NONZERO'],
        durationMs: performance.now() - t0,
      }));
    }

    return cases;
  } finally {
    if (listener) await closeServer(listener.server);
    rmSync(tmp, { recursive: true, force: true });
  }
}

// ---- Built-in Suite 2: lane-matrix regression-alarm planted mutations ----------------------------------------------

interface RawTrialFixture {
  task: string;
  slice: string;
  repetition: number;
  passed: boolean;
  cost_usd: number;
  latency_ms: number;
}

function makeRegressionSliceFixture(opts: {
  tasks?: number;
  reps?: number;
  failTasks?: number;
  costUsd?: number;
  latencyMs?: number;
  dropLastTask?: boolean;
} = {}): RawTrialFixture[] {
  const tasks = opts.tasks ?? 10;
  const reps = opts.reps ?? 3;
  const failTasks = opts.failTasks ?? 0;
  const costUsd = opts.costUsd ?? 0.20;
  const latencyMs = opts.latencyMs ?? 2000;
  const limit = opts.dropLastTask ? Math.max(0, tasks - 1) : tasks;
  const rows: RawTrialFixture[] = [];
  for (let t = 1; t <= limit; t++) {
    const taskId = `reg-${String(t).padStart(2, '0')}`;
    const isBrokenTask = t <= failTasks;
    for (let r = 1; r <= reps; r++) {
      rows.push({
        task: taskId,
        slice: 'ci-regression',
        repetition: r,
        passed: !(isBrokenTask && r === 1),
        cost_usd: costUsd,
        latency_ms: latencyMs,
      });
    }
  }
  return rows;
}

function writeJsonl(path: string, rows: readonly RawTrialFixture[]): void {
  writeFileSync(path, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
}

/**
 * Runs deterministic keyless planted-mutation self-tests against scripts/analysis/lane-matrix.ts.
 * Writes temp JSONL fixtures and invokes loadTrialObservations + buildLaneMatrix + compareLaneMatrices.
 */
export async function runLaneMatrixSelftest(): Promise<SelftestCaseResult[]> {
  const tmp = mkdtempSync(join(tmpdir(), 'he-selftest-lane-'));
  const cases: SelftestCaseResult[] = [];
  try {
    const basePath = join(tmp, 'baseline.jsonl');
    writeJsonl(basePath, makeRegressionSliceFixture());
    const baseline = buildLaneMatrix(loadTrialObservations(basePath), { draws: 1000, seed: 20261206 });

    const runScenario = (params: {
      id: string;
      kind: SelftestCaseKind;
      description: string;
      rows: RawTrialFixture[];
      expectedCodes?: string[];
    }) => {
      const t0 = performance.now();
      const curPath = join(tmp, `${params.id}.jsonl`);
      writeJsonl(curPath, params.rows);
      const current = buildLaneMatrix(loadTrialObservations(curPath), { draws: 1000, seed: 20261206 });
      const comparison = compareLaneMatrices(current, baseline, {
        regressionLaneOnly: true,
        maxPassDrop: 0.02,
        maxCostSpike: 0.20,
        maxLatencySpike: 0.20,
      });
      cases.push(evaluateCase({
        id: params.id,
        suite: 'lane-matrix',
        kind: params.kind,
        description: params.description,
        observed: comparison.ok ? 'pass' : 'fail',
        caughtCodes: comparison.alarms.map((a) => a.code),
        expectedCodes: params.expectedCodes,
        durationMs: performance.now() - t0,
      }));
    };

    // 1. Clean baseline
    runScenario({
      id: 'lane-matrix.clean',
      kind: 'clean_baseline',
      description: 'Unchanged regression slice stays within pass, cost, and latency limits',
      rows: makeRegressionSliceFixture(),
    });

    // 2. Planted mutation: >2% regression pass-rate drop (100% -> 90%, -10 pts)
    runScenario({
      id: 'lane-matrix.regression-pass-drop',
      kind: 'planted_mutation',
      description: 'Planted 10-point drop on regression lane triggers REG-PASS-DROP',
      rows: makeRegressionSliceFixture({ failTasks: 3 }),
      expectedCodes: ['REG-PASS-DROP'],
    });

    // 3. Planted mutation: >20% cost spike ($0.20 -> $0.30, +50%)
    runScenario({
      id: 'lane-matrix.cost-spike',
      kind: 'planted_mutation',
      description: 'Planted +50% cost spike triggers REG-COST-MEDIAN-SPIKE / REG-COST-MEAN-SPIKE',
      rows: makeRegressionSliceFixture({ costUsd: 0.30 }),
      expectedCodes: ['REG-COST-MEDIAN-SPIKE', 'REG-COST-MEAN-SPIKE'],
    });

    // 4. Planted mutation: >20% latency spike (2000ms -> 3000ms, +50%)
    runScenario({
      id: 'lane-matrix.latency-spike',
      kind: 'planted_mutation',
      description: 'Planted +50% latency spike triggers REG-LATENCY-MEDIAN-SPIKE / REG-LATENCY-P95-SPIKE',
      rows: makeRegressionSliceFixture({ latencyMs: 3000 }),
      expectedCodes: ['REG-LATENCY-MEDIAN-SPIKE', 'REG-LATENCY-P95-SPIKE'],
    });

    // 5. Planted mutation: dropped baseline task coverage
    runScenario({
      id: 'lane-matrix.task-coverage-drop',
      kind: 'planted_mutation',
      description: 'Planted missing baseline task triggers REG-TASK-COVERAGE-DROP',
      rows: makeRegressionSliceFixture({ dropLastTask: true }),
      expectedCodes: ['REG-TASK-COVERAGE-DROP'],
    });

    return cases;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// ---- Generic grader/command mode -----------------------------------------------------------------------------------

export interface CommandGraderSelftestOptions {
  cmd: string;
  goodPath: string;
  brokenPaths: readonly string[];
  /** Optional expected failure code(s) that each --broken fixture must emit in JSON output. */
  expectedCodes?: readonly string[];
  timeoutMs?: number;
  /** Maximum captured bytes per output stream (stdout / stderr) before failing with CMD-OUTPUT-LIMIT (default 1 MiB). */
  maxOutputBytes?: number;
  cwd?: string;
}

interface ParsedGraderOutput {
  structuredVerdict: 'pass' | 'fail' | null;
  codes: string[];
}

function parseGraderJsonOutput(stdout: string): ParsedGraderOutput {
  const trimmed = stdout.trim();
  if (!trimmed) return { structuredVerdict: null, codes: [] };

  const candidates = [trimmed];
  const lines = trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length > 1) candidates.push(lines[lines.length - 1]!);

  for (const text of candidates) {
    if (!text.startsWith('{')) continue;
    try {
      const obj = JSON.parse(text) as Record<string, unknown>;
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) continue;

      let structuredVerdict: 'pass' | 'fail' | null = null;
      if (obj.verdict === 'fail' || obj.status === 'fail' || obj.ok === false || obj.passed === false) {
        structuredVerdict = 'fail';
      } else if (obj.verdict === 'pass' || obj.status === 'pass' || obj.ok === true || obj.passed === true) {
        structuredVerdict = 'pass';
      }

      const codes: string[] = [];
      if (Array.isArray(obj.codes)) {
        for (const c of obj.codes) if (typeof c === 'string') codes.push(c);
      }
      if (Array.isArray(obj.findings)) {
        for (const f of obj.findings) {
          if (f && typeof f === 'object' && typeof (f as Record<string, unknown>).code === 'string') {
            codes.push((f as Record<string, unknown>).code as string);
          }
        }
      }
      if (Array.isArray(obj.alarms)) {
        for (const a of obj.alarms) {
          if (a && typeof a === 'object' && typeof (a as Record<string, unknown>).code === 'string') {
            codes.push((a as Record<string, unknown>).code as string);
          }
        }
      }
      return { structuredVerdict, codes };
    } catch {
      // Ignore non-JSON stdout lines.
    }
  }
  return { structuredVerdict: null, codes: [] };
}

const INVOCATION_TAG_ENV = 'EVAL_SELFTEST_INVOCATION_ID';

function readLinuxProcPpidAndPgid(pid: number): { ppid: number; pgid: number } | null {
  try {
    const raw = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const closeParen = raw.lastIndexOf(')');
    if (closeParen === -1) return null;
    const fields = raw.slice(closeParen + 2).trim().split(/\s+/);
    const ppid = Number(fields[1]);
    const pgid = Number(fields[2]);
    if (!Number.isInteger(ppid) || !Number.isInteger(pgid)) return null;
    return { ppid, pgid };
  } catch {
    return null;
  }
}

const DIRECT_CRASH_RE = /(?:Traceback \(most recent call last\):|UnhandledPromiseRejection|^\s*panic:)/m;
const ERROR_HEADER_RE = /(?:^error:\s|\b\w*Error:\s|\bE[A-Z]{2,}:\s)/m;
const STACK_OR_RUNTIME_FOOTER_RE = /(?:^\s+at\s+\S+|^Bun v\d+\.\d+|^Node\.js v\d+\.\d+)/m;

function isUncaughtRuntimeCrash(stderr: string): boolean {
  if (DIRECT_CRASH_RE.test(stderr)) return true;
  return ERROR_HEADER_RE.test(stderr) && STACK_OR_RUNTIME_FOOTER_RE.test(stderr);
}

function shellSingleQuote(s: string): string {
  return `'${s.replace(/'/g, "'\\''")}'`;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Reclaim spawned processes owned by this invocation, including descendants that called setsid().
 * Only signals rootPid (and walks its PPID tree) while leaderAlive is true; once the leader has exited/reaped,
 * only sweeps processes verified by their /proc/<pid>/environ invocation tag so PID reuse can never kill unrelated jobs.
 */
function killProcessTree(rootPid: number | undefined, invocationId: string, leaderAlive: boolean): void {
  const selfPid = process.pid;
  const selfMeta = process.platform === 'linux' ? readLinuxProcPpidAndPgid(selfPid) : null;
  const selfPgid = selfMeta?.pgid ?? null;

  const collectLinuxTargets = (walkLeaderTree: boolean): Array<{ pid: number; pgid: number | null }> => {
    if (process.platform !== 'linux') return [];
    const byParent = new Map<number, number[]>();
    const pgidByPid = new Map<number, number>();
    const tagged = new Set<number>();
    const needle = Buffer.from(`${INVOCATION_TAG_ENV}=${invocationId}\0`, 'utf8');

    let entries: string[];
    try {
      entries = readdirSync('/proc');
    } catch {
      return [];
    }
    for (const name of entries) {
      if (!/^\d+$/.test(name)) continue;
      const p = Number(name);
      if (p <= 1 || p === selfPid) continue;
      const meta = readLinuxProcPpidAndPgid(p);
      if (meta) {
        pgidByPid.set(p, meta.pgid);
        if (walkLeaderTree) {
          let kids = byParent.get(meta.ppid);
          if (!kids) {
            kids = [];
            byParent.set(meta.ppid, kids);
          }
          kids.push(p);
        }
      }
      try {
        const envBuf = readFileSync(`/proc/${p}/environ`);
        if (envBuf.includes(needle)) tagged.add(p);
      } catch {
        // Process exited or belongs to another user.
      }
    }

    const found = new Set<number>(tagged);
    if (walkLeaderTree && rootPid !== undefined && rootPid > 1) {
      const queue = [rootPid];
      while (queue.length > 0) {
        const cur = queue.pop()!;
        for (const kid of byParent.get(cur) ?? []) {
          if (!found.has(kid)) {
            found.add(kid);
            queue.push(kid);
          }
        }
      }
    }
    found.delete(selfPid);
    return [...found].map((pid) => ({ pid, pgid: pgidByPid.get(pid) ?? null }));
  };

  const targetsBefore = collectLinuxTargets(leaderAlive);

  if (leaderAlive && rootPid !== undefined && rootPid > 1) {
    try {
      process.kill(-rootPid, 'SIGKILL');
    } catch {
      try {
        process.kill(rootPid, 'SIGKILL');
      } catch {
        // Already exited.
      }
    }
  }

  const killTargets = (targets: Array<{ pid: number; pgid: number | null }>) => {
    for (const t of targets) {
      if (t.pgid !== null && t.pgid > 1 && t.pgid !== selfPgid) {
        try { process.kill(-t.pgid, 'SIGKILL'); } catch { /* ignore */ }
      }
      try { process.kill(t.pid, 'SIGKILL'); } catch { /* ignore */ }
    }
  };

  killTargets(targetsBefore);
  // Second pass catches any setsid descendant forked between the first scan and parent SIGKILL (tag-verified only).
  killTargets(collectLinuxTargets(false));
}

async function invokeGraderCommand(
  cmd: string,
  targetPath: string,
  timeoutMs: number,
  maxOutputBytes: number,
  cwd: string,
): Promise<{ observed: 'pass' | 'fail'; execError: string | null; codes: string[]; exitCode: number | null; durationMs: number }> {
  const absTarget = resolve(targetPath);
  const hasPlaceholder = /\{(?:path|candidate)\}/.test(cmd);
  // Substitute placeholders with "$1" and pass absTarget as argv $1 so file paths are never interpolated into shell code.
  // Never pass expected good/broken labels in environment variables; only pass an opaque per-invocation token for process-tree cleanup.
  let shellExpr = hasPlaceholder
    ? cmd.replace(/\{(?:path|candidate)\}/g, '"$1"')
    : `${cmd} "$1"`;
  const invocationId = randomBytes(12).toString('hex');

  // Isolate HOME/XDG_CONFIG_HOME and disable automatic Bun .env loading so local developer credentials cannot leak into keyless graders.
  const isolatedHome = mkdtempSync(join(tmpdir(), 'he-selftest-home-'));
  const shimDir = join(isolatedHome, 'bin');
  mkdirSync(shimDir, { recursive: true });
  const bunExec = process.execPath;
  if (basename(bunExec).toLowerCase().startsWith('bun')) {
    const bunShim = join(shimDir, 'bun');
    writeFileSync(bunShim, `#!/bin/sh\nexec ${shellSingleQuote(bunExec)} --no-env-file "$@"\n`);
    chmodSync(bunShim, 0o755);
    // Also inject --no-env-file if cmd invokes process.execPath directly by absolute path.
    const quotedExecRe = new RegExp(`^(\\s*["']?${escapeRegExp(bunExec)}["']?)(?!\\s+--no-env-file\\b)`);
    shellExpr = shellExpr.replace(quotedExecRe, '$1 --no-env-file');
  }

  const baseEnv = buildKeylessEnv({
    [INVOCATION_TAG_ENV]: invocationId,
    HOME: isolatedHome,
    XDG_CONFIG_HOME: isolatedHome,
    DOTENV_CONFIG_PATH: '/dev/null',
  });
  baseEnv.PATH = `${shimDir}:${baseEnv.PATH ?? '/usr/local/bin:/usr/bin:/bin'}`;

  const t0 = performance.now();
  return new Promise((resolvePromise) => {
    const child = spawn('sh', ['-c', shellExpr, '_', absTarget], {
      cwd,
      env: baseEnv,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;
    let leaderAlive = true;

    child.on('exit', () => {
      leaderAlive = false;
    });

    const finish = (result: { observed: 'pass' | 'fail'; execError: string | null; codes: string[]; exitCode: number | null; durationMs: number }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { rmSync(isolatedHome, { recursive: true, force: true }); } catch { /* ignore cleanup */ }
      resolvePromise(result);
    };

    const failOutputLimit = (streamName: string) => {
      killProcessTree(child.pid, invocationId, leaderAlive);
      leaderAlive = false;
      child.stdout?.destroy();
      child.stderr?.destroy();
      child.unref();
      finish({
        observed: 'fail',
        execError: `Grader command ${streamName} exceeded ${maxOutputBytes} byte capture limit`,
        codes: ['CMD-OUTPUT-LIMIT'],
        exitCode: null,
        durationMs: performance.now() - t0,
      });
    };

    child.stdout?.on('data', (chunk: Buffer) => {
      if (settled) return;
      stdoutBytes += chunk.byteLength;
      if (stdoutBytes > maxOutputBytes) {
        failOutputLimit('stdout');
        return;
      }
      stdoutChunks.push(chunk);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (settled) return;
      stderrBytes += chunk.byteLength;
      if (stderrBytes > maxOutputBytes) {
        failOutputLimit('stderr');
        return;
      }
      stderrChunks.push(chunk);
    });

    const timer = setTimeout(() => {
      killProcessTree(child.pid, invocationId, leaderAlive);
      leaderAlive = false;
      child.stdout?.destroy();
      child.stderr?.destroy();
      child.unref();
      finish({
        observed: 'fail',
        execError: `Grader command timed out after ${timeoutMs}ms`,
        codes: ['CMD-TIMEOUT'],
        exitCode: null,
        durationMs: performance.now() - t0,
      });
    }, timeoutMs);

    child.on('error', (err) => {
      finish({
        observed: 'fail',
        execError: `Grader command failed to execute: ${err.message}`,
        codes: ['CMD-SPAWN-ERROR'],
        exitCode: null,
        durationMs: performance.now() - t0,
      });
    });

    child.on('close', (status, signal) => {
      leaderAlive = false;
      // Only sweep invocation-tagged orphaned descendants after close; never signal the reaped leader PID.
      killProcessTree(undefined, invocationId, false);
      const durationMs = performance.now() - t0;
      const stdout = Buffer.concat(stdoutChunks).toString('utf8');
      const stderr = Buffer.concat(stderrChunks).toString('utf8');
      if (signal) {
        finish({
          observed: 'fail',
          execError: `Grader command terminated by signal ${signal}`,
          codes: ['CMD-SIGNAL'],
          exitCode: status,
          durationMs,
        });
        return;
      }
      if (status === 126 || status === 127) {
        finish({
          observed: 'fail',
          execError: `Grader command not found or not executable (exit ${status}): ${stderr.trim()}`,
          codes: ['CMD-NOT-FOUND'],
          exitCode: status,
          durationMs,
        });
        return;
      }
      if (status !== null && status >= 128) {
        finish({
          observed: 'fail',
          execError: `Grader command crashed with signal exit code ${status} (signal ${status - 128})`,
          codes: ['CMD-CRASH'],
          exitCode: status,
          durationMs,
        });
        return;
      }

      const parsed = parseGraderJsonOutput(stdout);
      // Contradictory structured JSON "pass" verdict with a non-zero exit status is an execution failure, never a caught mutation.
      if (status !== 0 && parsed.structuredVerdict === 'pass') {
        finish({
          observed: 'fail',
          execError: `Grader command emitted structured JSON verdict "pass" but exited with non-zero status ${String(status)}`,
          codes: ['CMD-CONTRADICTORY-EXIT'],
          exitCode: status,
          durationMs,
        });
        return;
      }
      // Exit 2 without a structured JSON fail verdict is treated as a CLI usage/runtime error, never as a caught mutation.
      if (status === 2 && parsed.structuredVerdict !== 'fail') {
        finish({
          observed: 'fail',
          execError: `Grader command exited with usage/runtime error status 2 without structured fail verdict: ${stderr.trim() || stdout.trim()}`,
          codes: ['CMD-USAGE-ERROR'],
          exitCode: status,
          durationMs,
        });
        return;
      }
      // Uncaught runtime exceptions (Python tracebacks, JS/Bun TypeError/SyntaxError/ReferenceError, panics) without a structured fail verdict never count as caught mutations.
      if (status !== 0 && parsed.structuredVerdict !== 'fail' && isUncaughtRuntimeCrash(stderr)) {
        finish({
          observed: 'fail',
          execError: `Grader command crashed with an uncaught runtime exception (exit ${String(status)}): ${stderr.trim().slice(0, 240)}`,
          codes: ['CMD-UNCAUGHT-EXCEPTION'],
          exitCode: status,
          durationMs,
        });
        return;
      }

      const codes = [...parsed.codes];
      if (status !== 0) {
        codes.push(`EXIT-${String(status)}`);
      } else if (parsed.structuredVerdict === 'fail') {
        codes.push('JSON-VERDICT-FAIL');
      }
      const observed: 'pass' | 'fail' = status !== 0 || parsed.structuredVerdict === 'fail' ? 'fail' : 'pass';
      finish({ observed, execError: null, codes, exitCode: status, durationMs });
    });
  });
}

/**
 * Runs a user-supplied grader command against one known-good fixture and one or more planted-broken fixtures.
 * Passes only when --good passes AND every --broken fixture fails cleanly (exit 1 / structured JSON fail,
 * plus matching --expect-code when configured; crashes, exit-2 usage errors, timeouts, and output overflows never count).
 */
export async function runCommandGraderSelftest(opts: CommandGraderSelftestOptions): Promise<SelftestCaseResult[]> {
  const cmd = opts.cmd.trim();
  if (!cmd) throw new Error('--cmd must be a non-empty command');
  const absGood = resolve(opts.goodPath);
  if (!existsSync(absGood)) throw new Error(`--good fixture not found: ${absGood}`);
  if (!opts.brokenPaths.length) throw new Error('at least one --broken fixture path is required');
  const absBroken = opts.brokenPaths.map((p) => {
    const abs = resolve(p);
    if (!existsSync(abs)) throw new Error(`--broken fixture not found: ${abs}`);
    return abs;
  });

  const timeoutMs = opts.timeoutMs ?? DEFAULT_CMD_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error(`invalid timeoutMs: ${timeoutMs}`);
  }
  const maxOutputBytes = opts.maxOutputBytes ?? DEFAULT_MAX_CMD_OUTPUT_BYTES;
  if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes <= 0) {
    throw new Error(`invalid maxOutputBytes: ${maxOutputBytes}`);
  }
  const expectedCodes = opts.expectedCodes && opts.expectedCodes.length > 0 ? [...opts.expectedCodes] : undefined;
  const cwd = opts.cwd ? resolve(opts.cwd) : process.cwd();
  const cases: SelftestCaseResult[] = [];

  const goodRes = await invokeGraderCommand(cmd, absGood, timeoutMs, maxOutputBytes, cwd);
  cases.push(SelftestCaseResultSchema.parse({
    id: 'custom-cmd.good',
    suite: 'custom-cmd',
    kind: 'clean_baseline',
    description: `Grader command passes known-good fixture (${opts.goodPath})`,
    expected: 'pass',
    observed: goodRes.observed,
    ok: goodRes.execError === null && goodRes.observed === 'pass',
    caught_codes: [...new Set(goodRes.codes)].sort(),
    duration_ms: Math.max(0, Math.round(goodRes.durationMs)),
    detail: goodRes.execError
      ?? (goodRes.observed === 'pass'
        ? 'Known-good fixture passed.'
        : `Known-good fixture failed unexpectedly (exit ${String(goodRes.exitCode)}).`),
  }));

  for (let i = 0; i < absBroken.length; i++) {
    const rawPath = opts.brokenPaths[i]!;
    const brokenRes = await invokeGraderCommand(cmd, absBroken[i]!, timeoutMs, maxOutputBytes, cwd);
    // Execution errors (timeout, crash, exit-2 usage error, output overflow, not-found) must NEVER count as catching a mutation.
    const codeMatched = !expectedCodes || expectedCodes.some((c) => brokenRes.codes.includes(c));
    const caught = brokenRes.execError === null && brokenRes.observed === 'fail' && codeMatched;
    let detail: string;
    if (brokenRes.execError) {
      detail = brokenRes.execError;
    } else if (brokenRes.observed === 'pass') {
      detail = 'MISSED MUTATION: grader accepted planted-broken fixture.';
    } else if (!codeMatched) {
      detail = `Grader failed with unexpected code(s) [${brokenRes.codes.join(', ')}] (expected one of [${expectedCodes!.join(', ')}]).`;
    } else {
      detail = `Planted-broken fixture rejected (${brokenRes.codes.join(', ') || 'fail'}).`;
    }
    cases.push(SelftestCaseResultSchema.parse({
      id: absBroken.length === 1 ? 'custom-cmd.broken' : `custom-cmd.broken-${i + 1}`,
      suite: 'custom-cmd',
      kind: 'planted_mutation',
      description: `Grader command rejects planted-broken fixture (${rawPath})`,
      expected: 'fail',
      observed: brokenRes.observed,
      ok: caught,
      caught_codes: [...new Set(brokenRes.codes)].sort(),
      ...(expectedCodes ? { expected_codes: expectedCodes } : {}),
      duration_ms: Math.max(0, Math.round(brokenRes.durationMs)),
      detail,
    }));
  }

  return cases;
}

// ---- Orchestrator & formatter --------------------------------------------------------------------------------------

export interface RunEvalSelftestOptions {
  suites?: ReadonlyArray<'sandbox-hygiene' | 'lane-matrix'>;
  custom?: CommandGraderSelftestOptions;
}

export async function runEvalSelftest(opts: RunEvalSelftestOptions = {}): Promise<SelftestReport> {
  const suitesToRun: SelftestSuiteName[] = [];
  const cases: SelftestCaseResult[] = [];

  const builtins = opts.suites ?? (opts.custom ? [] : ['sandbox-hygiene', 'lane-matrix']);
  for (const s of builtins) {
    if (s === 'sandbox-hygiene') {
      suitesToRun.push('sandbox-hygiene');
      cases.push(...(await runSandboxHygieneSelftest()));
    } else if (s === 'lane-matrix') {
      suitesToRun.push('lane-matrix');
      cases.push(...(await runLaneMatrixSelftest()));
    }
  }
  if (opts.custom) {
    suitesToRun.push('custom-cmd');
    cases.push(...(await runCommandGraderSelftest(opts.custom)));
  }
  if (cases.length === 0) {
    throw new Error('no selftest suites selected');
  }

  const cleanCases = cases.filter((c) => c.kind === 'clean_baseline');
  const mutCases = cases.filter((c) => c.kind === 'planted_mutation');
  const passed = cases.filter((c) => c.ok).length;
  const failed = cases.length - passed;

  return SelftestReportSchema.parse({
    schema: EVAL_SELFTEST_SCHEMA,
    verdict: failed === 0 ? 'pass' : 'fail',
    checked_at: new Date().toISOString(),
    suites: suitesToRun,
    summary: {
      total: cases.length,
      passed,
      failed,
      clean_baselines_passed: cleanCases.filter((c) => c.ok).length,
      clean_baselines_total: cleanCases.length,
      mutations_caught: mutCases.filter((c) => c.ok).length,
      mutations_total: mutCases.length,
    },
    cases,
  });
}

export function formatSelftestSummary(report: SelftestReport): string {
  const lines: string[] = [
    `eval-selftest: ${report.verdict.toUpperCase()} (${report.summary.clean_baselines_passed}/${report.summary.clean_baselines_total} clean baselines passed, ${report.summary.mutations_caught}/${report.summary.mutations_total} planted mutations caught)`,
  ];
  for (const c of report.cases) {
    const tag = c.ok ? 'PASS' : 'FAIL';
    lines.push(`  [${tag}] ${c.id} (${c.kind}): ${c.detail}`);
  }
  return lines.join('\n');
}

// ---- CLI -----------------------------------------------------------------------------------------------------------

function parseArgs(argv: string[]) {
  const singles = new Map<string, string>();
  const broken: string[] = [];
  const expectCodes: string[] = [];
  const flags = new Set<string>();
  const valueFlags = new Set(['--suite', '--cmd', '--good', '--broken', '--expect-code', '--timeout-ms', '--out']);
  const boolFlags = new Set(['--json', '--include-builtin', '--help', '-h']);

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (boolFlags.has(a)) {
      flags.add(a);
    } else if (valueFlags.has(a)) {
      const next = argv[i + 1];
      if (next === undefined || next === '' || (next.startsWith('--') && (valueFlags.has(next) || boolFlags.has(next)))) {
        throw new Error(`missing value for ${a}`);
      }
      if (a === '--broken') broken.push(next);
      else if (a === '--expect-code') expectCodes.push(next);
      else singles.set(a, next);
      i++;
    } else {
      throw new Error(`unknown argument: ${a}`);
    }
  }
  return { singles, broken, expectCodes, flags };
}

function usage(): string {
  return [
    'Usage:',
    '  bun scripts/eval-rigor/selftest.ts [--suite all|sandbox-hygiene|lane-matrix] [--json] [--out <path>]',
    '  bun scripts/eval-rigor/selftest.ts --cmd "<grader>" --good <path> --broken <path> [--broken <path> ...] [--expect-code <CODE> ...] [--include-builtin] [--timeout-ms 30000] [--json] [--out <path>]',
  ].join('\n');
}

function assertOutDoesNotAliasFixtures(outPath: string, fixturePaths: readonly string[]): void {
  const absOut = resolve(outPath);
  const outExists = existsSync(absOut);
  const outReal = outExists ? realpathSync(absOut) : null;
  const outStat = outExists ? statSync(absOut) : null;
  for (const raw of fixturePaths) {
    const p = resolve(raw);
    if (absOut === p) {
      throw new Error(`refusing to overwrite fixture file with --out: ${outPath}`);
    }
    if (outExists && existsSync(p)) {
      const pReal = realpathSync(p);
      const pStat = statSync(p);
      if (outReal === pReal || (outStat!.dev === pStat.dev && outStat!.ino === pStat.ino)) {
        throw new Error(`refusing to overwrite fixture file (same underlying file) with --out: ${outPath}`);
      }
    }
  }
}

if (import.meta.main) {
  (async () => {
    const { singles, broken, expectCodes, flags } = parseArgs(process.argv.slice(2));
    if (flags.has('--help') || flags.has('-h')) {
      console.log(usage());
      process.exitCode = 0;
      return;
    }

    const cmd = singles.get('--cmd');
    const good = singles.get('--good');
    const suiteRaw = singles.get('--suite');
    const timeoutRaw = singles.get('--timeout-ms');
    const timeoutMs = timeoutRaw !== undefined ? Number(timeoutRaw) : DEFAULT_CMD_TIMEOUT_MS;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new Error(`invalid --timeout-ms: ${timeoutRaw}`);
    }

    let custom: CommandGraderSelftestOptions | undefined;
    if (cmd !== undefined || good !== undefined || broken.length > 0 || expectCodes.length > 0) {
      if (!cmd || !good || broken.length === 0) {
        throw new Error('custom grader mode requires --cmd, --good, and at least one --broken');
      }
      custom = { cmd, goodPath: good, brokenPaths: broken, ...(expectCodes.length ? { expectedCodes: expectCodes } : {}), timeoutMs };
    }

    const outPath = singles.get('--out');
    if (outPath && custom) {
      assertOutDoesNotAliasFixtures(outPath, [custom.goodPath, ...custom.brokenPaths]);
    }

    let suites: Array<'sandbox-hygiene' | 'lane-matrix'> | undefined;
    if (suiteRaw !== undefined) {
      if (suiteRaw === 'all') suites = ['sandbox-hygiene', 'lane-matrix'];
      else if (suiteRaw === 'sandbox-hygiene' || suiteRaw === 'lane-matrix') suites = [suiteRaw];
      else throw new Error(`invalid --suite: ${suiteRaw} (expected all, sandbox-hygiene, or lane-matrix)`);
    } else if (custom && flags.has('--include-builtin')) {
      suites = ['sandbox-hygiene', 'lane-matrix'];
    }

    const report = await runEvalSelftest({ suites, custom });
    if (outPath) {
      const absOut = resolve(outPath);
      mkdirSync(dirname(absOut), { recursive: true });
      const tmpOut = join(dirname(absOut), `.${basename(absOut)}.tmp.${process.pid}.${randomBytes(6).toString('hex')}`);
      try {
        writeFileSync(tmpOut, JSON.stringify(report, null, 2) + '\n');
        renameSync(tmpOut, absOut);
      } catch (err) {
        try { rmSync(tmpOut, { force: true }); } catch { /* ignore cleanup error */ }
        throw err;
      }
    }

    if (flags.has('--json')) {
      process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    } else {
      console.log(formatSelftestSummary(report));
    }
    process.exitCode = report.verdict === 'pass' ? 0 : 1;
  })().catch((err) => {
    console.error(`eval-selftest: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 2;
  });
}
