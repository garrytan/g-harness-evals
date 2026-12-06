// Shared coding-sandbox leak-hygiene preflight hook for runner/ and coding eval rigs (R149).
// Wraps scripts/sandbox-hygiene/check-sandbox.ts with RunnerError('HE-SANDBOX-001', ...) fail-closed semantics.

import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { RunnerError } from '../errors.ts';
import {
  formatSandboxHygieneSummary,
  runSandboxHygiene,
  type ClockCheckOptions,
  type EgressCheckOptions,
  type GitHistoryOptions,
  type SandboxHygieneReport,
} from '../../scripts/sandbox-hygiene/check-sandbox.ts';

export interface WorkspaceHygieneHookOptions {
  /** Workspace or git repository directory to check. */
  repoDir: string;
  /** Where to write sandbox-hygiene.json. */
  outPath: string;
  /** Context label for error messages (e.g. "return-v1 day 1" or "preflight"). */
  label: string;
  /** Require .git to be present in repoDir (default false: non-git toy fixtures skip git check cleanly). */
  requireGit?: boolean;
  /** Optional git history check overrides (cutoffCommit, cutoffTimestamp, forbidTags, forbidRemotes). */
  git?: Omit<GitHistoryOptions, 'repoDir'>;
  /** Clock check options, or false to skip clock check. Defaults to checking TZ=UTC. */
  clock?: ClockCheckOptions | false;
  /** Egress check options, or false to skip egress check (default false for host-side static workspace checks). */
  egress?: EgressCheckOptions | false;
}

/**
 * Verifies a coding workspace before trial execution, writes sandbox-hygiene.json, and throws
 * RunnerError('HE-SANDBOX-001', ...) on any hygiene finding so the trial fails closed before spending tokens.
 */
export async function assertWorkspaceSandboxHygiene(opts: WorkspaceHygieneHookOptions): Promise<SandboxHygieneReport> {
  const repoDir = resolve(opts.repoDir);
  const hasGit = existsSync(join(repoDir, '.git'));
  const gitOpt: GitHistoryOptions | false = hasGit || opts.requireGit
    ? { repoDir, ...(opts.git ?? {}) }
    : false;

  const report = await runSandboxHygiene({
    targetKind: 'workspace',
    targetPath: repoDir,
    git: gitOpt,
    clock: opts.clock ?? false,
    egress: opts.egress ?? false,
    outPath: opts.outPath,
  });

  if (report.verdict !== 'pass') {
    throw new RunnerError(
      'HE-SANDBOX-001',
      `${opts.label}: ${formatSandboxHygieneSummary(report)} (receipt: ${opts.outPath}); fix: sanitize the task repository with scripts/sandbox-hygiene/check-sandbox.ts strip and verify TZ=UTC and internal networking before running trials`,
    );
  }
  return report;
}

/**
 * Verifies host/runner preflight invariants (TZ=UTC, optional Docker network / repository hygiene) and writes
 * sandbox-hygiene.json under runDir.
 */
export async function runRunnerSandboxPreflight(opts: {
  outPath: string;
  label: string;
  repoDir?: string;
  cutoffCommit?: string;
  cutoffTimestamp?: string | number;
  pinnedTimestamp?: string | number;
  dockerNetwork?: string;
  blockedTargets?: readonly string[];
  allowedEndpoints?: readonly string[];
  env?: Record<string, string | undefined>;
  checkEgress?: boolean;
}): Promise<SandboxHygieneReport> {
  const report = await runSandboxHygiene({
    targetKind: opts.repoDir ? 'workspace' : 'host',
    targetPath: opts.repoDir,
    git: opts.repoDir
      ? { repoDir: opts.repoDir, cutoffCommit: opts.cutoffCommit, cutoffTimestamp: opts.cutoffTimestamp }
      : false,
    clock: { env: opts.env, pinnedTimestamp: opts.pinnedTimestamp },
    egress: opts.checkEgress || opts.dockerNetwork
      ? {
          dockerNetwork: opts.dockerNetwork,
          // When only dockerNetwork is provided on an online host, inspect Docker --internal without host TCP probes.
          blockedTargets: opts.blockedTargets !== undefined ? opts.blockedTargets : (opts.checkEgress ? undefined : []),
          allowedEndpoints: opts.allowedEndpoints,
        }
      : false,
    outPath: opts.outPath,
  });

  if (report.verdict !== 'pass') {
    throw new RunnerError(
      'HE-SANDBOX-001',
      `${opts.label}: ${formatSandboxHygieneSummary(report)} (receipt: ${opts.outPath})`,
    );
  }
  return report;
}
