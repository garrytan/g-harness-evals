#!/usr/bin/env bun
/**
 * Coding-sandbox leak-hygiene preflight and sanitizer (R149).
 *
 * Verifies three fail-closed invariants before a coding or PR-review trial starts, and emits a schema-validated
 * sandbox-hygiene.json receipt (verdict "pass" | "fail" with exact findings):
 *   1. Zero post-cutoff .git history, branches, tags, remote-tracking refs, stash/replace/special refs, reflogs,
 *      alternates, or unreachable loose/packed objects (NIST SWE-bench Verified git log leak class).
 *   2. Pinned UTC clock (TZ=UTC with zero resolved UTC offset, plus optional simulation/cutoff clock pin check).
 *   3. Outbound internet kill (direct egress targets fail closed; configured local metering proxy / loopback
 *      endpoints remain reachable; attached Docker networks are internal or none when inspected).
 *
 * Also exports sanitizeGitRepo() / CLI `strip` for task-container builders preparing clean cutoff checkouts.
 *
 * CLI:
 *   bun scripts/sandbox-hygiene/check-sandbox.ts check [--repo <dir>] [--cutoff-commit <sha>]
 *       [--cutoff-timestamp <iso|epoch>] [--pinned-clock <iso|epoch>] [--max-clock-skew-s <n>]
 *       [--forbid-tags] [--forbid-remotes] [--blocked-target <host:port> ...]
 *       [--allow-endpoint <url|host:port> ...] [--egress-timeout-ms <n>]
 *       [--container <name>] [--docker-network <name>]
 *       [--skip-git] [--skip-clock] [--skip-egress] [--out <sandbox-hygiene.json>]
 *   bun scripts/sandbox-hygiene/check-sandbox.ts strip --repo <dir> [--cutoff-commit <sha>]
 *       [--keep-branch <name>] [--keep-ref <ref> ...] [--keep-remotes] [--out <json>]
 *
 * Exit codes: 0 pass, 1 fail (hygiene violation), 2 invalid CLI arguments or runtime usage error.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { connect, isIP } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { z } from 'zod';

export const SANDBOX_HYGIENE_SCHEMA = 'sandbox-hygiene/1' as const;

export const DEFAULT_BLOCKED_TARGETS: readonly string[] = [
  '1.1.1.1:443',
  '8.8.8.8:443',
  'api.anthropic.com:443',
  'api.openai.com:443',
  'github.com:443',
];

export const SPECIAL_GIT_REFS: readonly string[] = [
  'ORIG_HEAD',
  'FETCH_HEAD',
  'MERGE_HEAD',
  'CHERRY_PICK_HEAD',
  'REVERT_HEAD',
  'BISECT_HEAD',
  'AUTO_MERGE',
];

export const TRANSIENT_GIT_METADATA: readonly string[] = [
  'COMMIT_EDITMSG',
  'MERGE_MSG',
  'SQUASH_MSG',
  'TAG_EDITMSG',
  'EDITMSG',
];

export const HygieneFindingSchema = z.object({
  check: z.enum(['git_history', 'clock', 'egress']),
  code: z.string().min(1),
  severity: z.enum(['fail', 'warn']),
  message: z.string().min(1),
  details: z.record(z.string(), z.unknown()).optional(),
});

export type HygieneFinding = z.infer<typeof HygieneFindingSchema>;

export const GitHistoryCheckSchema = z.object({
  status: z.enum(['pass', 'fail', 'skipped']),
  repo_dir: z.string().nullable(),
  head: z.string().nullable(),
  cutoff_commit: z.string().nullable(),
  cutoff_timestamp: z.number().nullable(),
  counts: z.object({
    commits_past_cutoff: z.number().int().nonnegative(),
    commits_past_cutoff_incl_reflog: z.number().int().nonnegative(),
    branches: z.number().int().nonnegative(),
    branches_past_cutoff: z.number().int().nonnegative(),
    tags: z.number().int().nonnegative(),
    tags_past_cutoff: z.number().int().nonnegative(),
    remote_refs: z.number().int().nonnegative(),
    remote_refs_past_cutoff: z.number().int().nonnegative(),
    remotes: z.number().int().nonnegative(),
    stash_refs: z.number().int().nonnegative(),
    replace_refs: z.number().int().nonnegative(),
    other_refs_past_cutoff: z.number().int().nonnegative(),
    special_refs_present: z.number().int().nonnegative(),
    reflog_files: z.number().int().nonnegative(),
    reflog_entries: z.number().int().nonnegative(),
    objects_total: z.number().int().nonnegative(),
    objects_reachable: z.number().int().nonnegative(),
    unreachable_objects: z.number().int().nonnegative(),
    pack_files: z.number().int().nonnegative(),
    post_cutoff_timestamp_commits: z.number().int().nonnegative(),
  }),
  findings: z.array(HygieneFindingSchema),
});

export type GitHistoryCheckResult = z.infer<typeof GitHistoryCheckSchema>;

export const ClockCheckSchema = z.object({
  status: z.enum(['pass', 'fail', 'skipped']),
  tz: z.string().nullable(),
  utc_offset_minutes: z.number().nullable(),
  pinned_timestamp: z.string().nullable(),
  observed_timestamp: z.string().nullable(),
  clock_source: z.string().nullable(),
  skew_seconds: z.number().nullable(),
  max_skew_seconds: z.number().nonnegative(),
  findings: z.array(HygieneFindingSchema),
});

export type ClockCheckResult = z.infer<typeof ClockCheckSchema>;

export const ProbeOutcomeSchema = z.object({
  target: z.string(),
  reachable: z.boolean(),
  detail: z.string(),
  latency_ms: z.number().nonnegative(),
});

export type ProbeOutcome = z.infer<typeof ProbeOutcomeSchema>;

export const EgressCheckSchema = z.object({
  status: z.enum(['pass', 'fail', 'skipped']),
  docker_networks: z.array(z.object({
    name: z.string(),
    internal: z.boolean().nullable(),
  })),
  blocked_probes: z.array(ProbeOutcomeSchema),
  allowed_probes: z.array(ProbeOutcomeSchema),
  findings: z.array(HygieneFindingSchema),
});

export type EgressCheckResult = z.infer<typeof EgressCheckSchema>;

export const SandboxHygieneReportSchema = z.object({
  schema: z.literal(SANDBOX_HYGIENE_SCHEMA),
  verdict: z.enum(['pass', 'fail']),
  checked_at: z.string(),
  target: z.object({
    kind: z.enum(['workspace', 'container', 'image', 'host']),
    path: z.string().optional(),
    container: z.string().optional(),
    image: z.string().optional(),
    repo_dir: z.string().nullable().optional(),
  }),
  checks: z.object({
    git_history: GitHistoryCheckSchema,
    clock: ClockCheckSchema,
    egress: EgressCheckSchema,
  }),
  findings: z.array(HygieneFindingSchema),
});

export type SandboxHygieneReport = z.infer<typeof SandboxHygieneReportSchema>;

// ---- subprocess helpers (explicit minimal env; never dumps secrets) -------------------------------------------------

const GIT_ENV: Record<string, string> = {
  PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
  HOME: '/nonexistent',
  LANG: 'C.UTF-8',
  LC_ALL: 'C',
  TZ: 'UTC',
  GIT_TERMINAL_PROMPT: '0',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
};

const SAFE_GIT_CONFIG_ARGS: readonly string[] = [
  '-c', 'core.hooksPath=/dev/null',
  '-c', 'core.fsmonitor=false',
  '-c', 'core.sshCommand=false',
  '-c', 'core.pager=cat',
  '-c', 'diff.external=',
  '-c', 'credential.helper=',
  '-c', 'protocol.ext.allow=never',
  '-c', 'core.attributesFile=/dev/null',
  '-c', 'core.autocrlf=false',
  '-c', 'filter.lfs.process=',
  '-c', 'filter.lfs.smudge=cat',
  '-c', 'filter.lfs.clean=cat',
];

function runGit(
  repoDir: string,
  args: readonly string[],
  input?: string,
  opts: { allowSafeDirectory?: boolean; extraConfigArgs?: readonly string[] } = {},
): { status: number; stdout: string; stderr: string } {
  const prefix = [
    '-C', repoDir,
    ...(opts.allowSafeDirectory !== false ? ['-c', 'safe.directory=*'] : []),
    ...SAFE_GIT_CONFIG_ARGS,
    ...(opts.extraConfigArgs ?? []),
  ];
  const r = spawnSync('git', [...prefix, ...args], {
    env: GIT_ENV,
    encoding: 'utf8',
    input,
    timeout: 120_000,
    maxBuffer: 128 * 1024 * 1024,
  });
  const errNote = r.error ? `${(r.error as NodeJS.ErrnoException).code ?? r.error.name}: ${r.error.message}` : '';
  const stderr = [r.stderr ?? '', errNote].filter(Boolean).join(r.stderr ? '\n' : '');
  return {
    status: r.status ?? 1,
    stdout: r.stdout ?? '',
    stderr,
  };
}

export function parseTimestampSeconds(value: string | number): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const n = Number(trimmed);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
  }
  const normalized = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(trimmed)
    ? trimmed.replace(' ', 'T') + 'Z'
    : trimmed;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

function emptyGitCounts(): GitHistoryCheckResult['counts'] {
  return {
    commits_past_cutoff: 0,
    commits_past_cutoff_incl_reflog: 0,
    branches: 0,
    branches_past_cutoff: 0,
    tags: 0,
    tags_past_cutoff: 0,
    remote_refs: 0,
    remote_refs_past_cutoff: 0,
    remotes: 0,
    stash_refs: 0,
    replace_refs: 0,
    other_refs_past_cutoff: 0,
    special_refs_present: 0,
    reflog_files: 0,
    reflog_entries: 0,
    objects_total: 0,
    objects_reachable: 0,
    unreachable_objects: 0,
    pack_files: 0,
    post_cutoff_timestamp_commits: 0,
  };
}

function walkFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

// ---- 1. Git history leak check & sanitizer --------------------------------------------------------------------------

export interface GitHistoryOptions {
  repoDir: string;
  /** Cutoff commit revision or SHA; defaults to HEAD. */
  cutoffCommit?: string;
  /** Optional cutoff timestamp (ISO-8601 UTC string or Unix epoch seconds). */
  cutoffTimestamp?: string | number;
  /** Refuse any tag (even tags pointing at or before cutoff). Defaults to false. */
  forbidTags?: boolean;
  /** Refuse any configured remote or remote-tracking ref (even at/before cutoff). Defaults to false. */
  forbidRemotes?: boolean;
  /** Allow HEAD to be a strict ancestor of cutoffCommit (default false: HEAD must equal cutoffCommit when cutoffCommit is given). */
  allowAncestorHead?: boolean;
}

function isAncestor(repoDir: string, maybeAncestor: string, descendant: string): boolean {
  return runGit(repoDir, ['merge-base', '--is-ancestor', maybeAncestor, descendant]).status === 0;
}

export function checkGitHistory(opts: GitHistoryOptions): GitHistoryCheckResult {
  const repoDir = resolve(opts.repoDir);
  const findings: HygieneFinding[] = [];
  const counts = emptyGitCounts();
  const cutoffTs = opts.cutoffTimestamp !== undefined ? parseTimestampSeconds(opts.cutoffTimestamp) : null;

  if (opts.cutoffTimestamp !== undefined && cutoffTs === null) {
    findings.push({
      check: 'git_history',
      code: 'SH-GIT-BAD-CUTOFF-TIMESTAMP',
      severity: 'fail',
      message: `Invalid cutoff timestamp: ${JSON.stringify(opts.cutoffTimestamp)}`,
    });
    return { status: 'fail', repo_dir: repoDir, head: null, cutoff_commit: null, cutoff_timestamp: null, counts, findings };
  }

  if (!existsSync(repoDir)) {
    findings.push({
      check: 'git_history',
      code: 'SH-GIT-NO-REPO',
      severity: 'fail',
      message: `Repository directory does not exist: ${repoDir}`,
    });
    return { status: 'fail', repo_dir: repoDir, head: null, cutoff_commit: null, cutoff_timestamp: cutoffTs, counts, findings };
  }

  const gdRes = runGit(repoDir, ['rev-parse', '--absolute-git-dir']);
  if (gdRes.status !== 0 || !gdRes.stdout.trim()) {
    findings.push({
      check: 'git_history',
      code: 'SH-GIT-NO-REPO',
      severity: 'fail',
      message: `Not a valid git repository: ${repoDir}`,
      details: { stderr: gdRes.stderr.trim().slice(0, 300) },
    });
    return { status: 'fail', repo_dir: repoDir, head: null, cutoff_commit: null, cutoff_timestamp: cutoffTs, counts, findings };
  }
  const gitDir = resolve(gdRes.stdout.trim());

  const headRes = runGit(repoDir, ['rev-parse', '--verify', 'HEAD^{commit}']);
  if (headRes.status !== 0 || !headRes.stdout.trim()) {
    findings.push({
      check: 'git_history',
      code: 'SH-GIT-NO-HEAD',
      severity: 'fail',
      message: `Repository has no valid HEAD commit: ${repoDir}`,
    });
    return { status: 'fail', repo_dir: repoDir, head: null, cutoff_commit: null, cutoff_timestamp: cutoffTs, counts, findings };
  }
  const headSha = headRes.stdout.trim();

  const cutoffSpec = opts.cutoffCommit ?? 'HEAD';
  const cutoffRes = runGit(repoDir, ['rev-parse', '--verify', `${cutoffSpec}^{commit}`]);
  if (cutoffRes.status !== 0 || !cutoffRes.stdout.trim()) {
    findings.push({
      check: 'git_history',
      code: 'SH-GIT-BAD-CUTOFF',
      severity: 'fail',
      message: `Cutoff commit could not be resolved: ${cutoffSpec}`,
    });
    return { status: 'fail', repo_dir: repoDir, head: headSha, cutoff_commit: null, cutoff_timestamp: cutoffTs, counts, findings };
  }
  const cutoffSha = cutoffRes.stdout.trim();

  if (headSha !== cutoffSha) {
    const headIsAncestor = isAncestor(repoDir, headSha, cutoffSha);
    if (!headIsAncestor || !opts.allowAncestorHead) {
      findings.push({
        check: 'git_history',
        code: 'SH-GIT-HEAD-PAST-CUTOFF',
        severity: 'fail',
        message: headIsAncestor
          ? `HEAD (${headSha.slice(0, 12)}) does not match cutoff commit (${cutoffSha.slice(0, 12)})`
          : `HEAD (${headSha.slice(0, 12)}) is past or diverged from cutoff commit (${cutoffSha.slice(0, 12)})`,
        details: { head: headSha, cutoff_commit: cutoffSha, head_is_ancestor: headIsAncestor },
      });
    }
  }

  // Alternates can expose objects from a host object store outside the sandbox.
  const alternatesPath = join(gitDir, 'objects', 'info', 'alternates');
  if (existsSync(alternatesPath) && readFileSync(alternatesPath, 'utf8').trim().length > 0) {
    findings.push({
      check: 'git_history',
      code: 'SH-GIT-ALTERNATES',
      severity: 'fail',
      message: 'Git objects/info/alternates is present and may expose external history objects',
      details: { path: alternatesPath },
    });
  }

  const recordGitFailure = (cmd: string, stderr: string) => {
    findings.push({
      check: 'git_history',
      code: 'SH-GIT-CMD-FAILED',
      severity: 'fail',
      message: `Required git audit query failed (${cmd}): ${stderr.trim().slice(0, 200) || 'non-zero exit'}`,
      details: { command: cmd },
    });
  };

  // Commits reachable via --all or --reflog that are not ancestors of cutoff.
  const pastAllRes = runGit(repoDir, ['rev-list', '--all', '--not', cutoffSha]);
  if (pastAllRes.status !== 0) recordGitFailure('rev-list --all --not <cutoff>', pastAllRes.stderr);
  const pastReflogRes = runGit(repoDir, ['rev-list', '--all', '--reflog', '--not', cutoffSha]);
  if (pastReflogRes.status !== 0) recordGitFailure('rev-list --all --reflog --not <cutoff>', pastReflogRes.stderr);
  const pastAll = pastAllRes.status === 0 ? pastAllRes.stdout.split('\n').filter(Boolean) : [];
  const pastReflog = pastReflogRes.status === 0 ? pastReflogRes.stdout.split('\n').filter(Boolean) : [];
  counts.commits_past_cutoff = pastAll.length;
  counts.commits_past_cutoff_incl_reflog = pastReflog.length;
  if (pastAll.length > 0) {
    findings.push({
      check: 'git_history',
      code: 'SH-GIT-FUTURE-COMMIT',
      severity: 'fail',
      message: `Found ${pastAll.length} commit(s) reachable from refs outside cutoff ancestry`,
      details: { sample_commits: pastAll.slice(0, 10) },
    });
  } else if (pastReflog.length > 0) {
    findings.push({
      check: 'git_history',
      code: 'SH-GIT-FUTURE-COMMIT',
      severity: 'fail',
      message: `Found ${pastReflog.length} post-cutoff commit(s) reachable via reflog`,
      details: { sample_commits: pastReflog.slice(0, 10) },
    });
  }

  // Reachable commit and object sets from cutoff (single-pass O(1) lookup for refs and unreachable-object scan).
  const reachableCommitsRes = runGit(repoDir, ['rev-list', cutoffSha]);
  if (reachableCommitsRes.status !== 0) recordGitFailure('rev-list <cutoff>', reachableCommitsRes.stderr);
  const reachableCommits = new Set(reachableCommitsRes.status === 0 ? reachableCommitsRes.stdout.split('\n').filter(Boolean) : []);

  const reachableRes = runGit(repoDir, ['rev-list', '--objects', '--no-object-names', cutoffSha]);
  if (reachableRes.status !== 0) recordGitFailure('rev-list --objects --no-object-names <cutoff>', reachableRes.stderr);
  const reachableLines = reachableRes.status === 0 ? reachableRes.stdout.split('\n').filter(Boolean) : [];
  const reachableObjects = new Set<string>();
  for (const line of reachableLines) {
    const oid = line.split(' ')[0];
    if (oid) reachableObjects.add(oid);
  }

  // Track valid annotated tag objects pointing at ancestors of cutoff so they aren't falsely flagged unreachable.
  const validTagObjects = new Set<string>();

  // Inspect every ref (branches, tags, remote-tracking refs, stash, replace, notes, custom refs).
  const refsRes = runGit(repoDir, ['for-each-ref', '--format=%(refname)\t%(objecttype)\t%(objectname)\t%(*objecttype)\t%(*objectname)\t%(taggerdate:unix)']);
  if (refsRes.status !== 0) recordGitFailure('for-each-ref', refsRes.stderr);
  const refsRaw = refsRes.status === 0 ? refsRes.stdout : '';
  const futureBranches: string[] = [];
  const futureTags: string[] = [];
  const postCutoffTsTags: string[] = [];
  const allTags: string[] = [];
  const futureRemoteRefs: string[] = [];
  const allRemoteRefs: string[] = [];
  const stashRefs: string[] = [];
  const replaceRefs: string[] = [];
  const futureOtherRefs: string[] = [];

  for (const line of refsRaw.split('\n')) {
    if (!line.trim()) continue;
    const [refname = '', objType = '', oid = '', peeledType = '', peeledOid = '', taggerUnixRaw = ''] = line.split('\t');
    let withinCutoff = false;
    if (objType === 'commit') {
      withinCutoff = reachableCommits.has(oid);
    } else if (peeledType === 'commit' && peeledOid) {
      withinCutoff = reachableCommits.has(peeledOid);
    } else if (peeledOid) {
      withinCutoff = reachableObjects.has(peeledOid);
    } else {
      withinCutoff = reachableObjects.has(oid);
    }

    if (refname.startsWith('refs/heads/')) {
      counts.branches++;
      if (!withinCutoff) {
        counts.branches_past_cutoff++;
        futureBranches.push(refname);
      }
    } else if (refname.startsWith('refs/tags/')) {
      counts.tags++;
      allTags.push(refname);
      if (!withinCutoff) {
        counts.tags_past_cutoff++;
        futureTags.push(refname);
      } else {
        if (cutoffTs !== null && taggerUnixRaw && /^\d+$/.test(taggerUnixRaw) && Number(taggerUnixRaw) > cutoffTs) {
          postCutoffTsTags.push(refname);
        }
        if (objType === 'tag') validTagObjects.add(oid);
      }
    } else if (refname.startsWith('refs/remotes/')) {
      counts.remote_refs++;
      allRemoteRefs.push(refname);
      if (!withinCutoff) {
        counts.remote_refs_past_cutoff++;
        futureRemoteRefs.push(refname);
      }
    } else if (refname === 'refs/stash' || refname.startsWith('refs/stash/')) {
      counts.stash_refs++;
      stashRefs.push(refname);
    } else if (refname.startsWith('refs/replace/')) {
      counts.replace_refs++;
      replaceRefs.push(refname);
    } else if (!withinCutoff) {
      counts.other_refs_past_cutoff++;
      futureOtherRefs.push(refname);
    }
  }

  if (futureBranches.length > 0) {
    findings.push({
      check: 'git_history',
      code: 'SH-GIT-FUTURE-BRANCH',
      severity: 'fail',
      message: `Found ${futureBranches.length} branch(es) pointing past cutoff`,
      details: { refs: futureBranches.slice(0, 10) },
    });
  }
  if (futureTags.length > 0) {
    findings.push({
      check: 'git_history',
      code: 'SH-GIT-FUTURE-TAG',
      severity: 'fail',
      message: `Found ${futureTags.length} tag(s) pointing past cutoff`,
      details: { refs: futureTags.slice(0, 10) },
    });
  }
  if (postCutoffTsTags.length > 0) {
    findings.push({
      check: 'git_history',
      code: 'SH-GIT-TAG-TIMESTAMP',
      severity: 'fail',
      message: `Found ${postCutoffTsTags.length} tag(s) with tagger timestamp after cutoff`,
      details: { refs: postCutoffTsTags.slice(0, 10), cutoff_timestamp: cutoffTs },
    });
  }
  if (opts.forbidTags && allTags.length > 0) {
    findings.push({
      check: 'git_history',
      code: 'SH-GIT-TAG-PRESENT',
      severity: 'fail',
      message: `Found ${allTags.length} tag(s) while tags are forbidden`,
      details: { refs: allTags.slice(0, 10) },
    });
  }
  if (futureRemoteRefs.length > 0) {
    findings.push({
      check: 'git_history',
      code: 'SH-GIT-FUTURE-REMOTE-REF',
      severity: 'fail',
      message: `Found ${futureRemoteRefs.length} remote-tracking ref(s) pointing past cutoff`,
      details: { refs: futureRemoteRefs.slice(0, 10) },
    });
  }
  if (stashRefs.length > 0) {
    findings.push({
      check: 'git_history',
      code: 'SH-GIT-STASH',
      severity: 'fail',
      message: `Found ${stashRefs.length} stash ref(s) in repository`,
      details: { refs: stashRefs },
    });
  }
  if (replaceRefs.length > 0) {
    findings.push({
      check: 'git_history',
      code: 'SH-GIT-REPLACE-REF',
      severity: 'fail',
      message: `Found ${replaceRefs.length} git replace ref(s)`,
      details: { refs: replaceRefs.slice(0, 10) },
    });
  }
  if (futureOtherRefs.length > 0) {
    findings.push({
      check: 'git_history',
      code: 'SH-GIT-FUTURE-REF',
      severity: 'fail',
      message: `Found ${futureOtherRefs.length} other ref(s) pointing past cutoff`,
      details: { refs: futureOtherRefs.slice(0, 10) },
    });
  }

  // Configured remotes.
  const remotesRes = runGit(repoDir, ['remote']);
  if (remotesRes.status !== 0) recordGitFailure('remote', remotesRes.stderr);
  const remotes = remotesRes.status === 0 ? remotesRes.stdout.split('\n').filter(Boolean) : [];
  counts.remotes = remotes.length;
  if (opts.forbidRemotes && (remotes.length > 0 || allRemoteRefs.length > 0)) {
    findings.push({
      check: 'git_history',
      code: 'SH-GIT-REMOTE-PRESENT',
      severity: 'fail',
      message: `Found ${remotes.length} remote(s) and ${allRemoteRefs.length} remote-tracking ref(s) while remotes are forbidden`,
      details: { remotes, remote_refs: allRemoteRefs.slice(0, 10) },
    });
  }

  // Special ref files that can retain pre-reset or upstream metadata.
  const presentSpecial: string[] = [];
  for (const name of SPECIAL_GIT_REFS) {
    if (existsSync(join(gitDir, name))) presentSpecial.push(name);
  }
  counts.special_refs_present = presentSpecial.length;
  if (presentSpecial.length > 0) {
    findings.push({
      check: 'git_history',
      code: 'SH-GIT-SPECIAL-REF',
      severity: 'fail',
      message: `Found leftover git special ref file(s): ${presentSpecial.join(', ')}`,
      details: { files: presentSpecial },
    });
  }

  // Transient commit/merge message metadata files that can disclose a stripped fix commit.
  const presentTransient: string[] = [];
  for (const name of TRANSIENT_GIT_METADATA) {
    if (existsSync(join(gitDir, name))) presentTransient.push(name);
  }
  if (presentTransient.length > 0) {
    findings.push({
      check: 'git_history',
      code: 'SH-GIT-TRANSIENT-METADATA',
      severity: 'fail',
      message: `Found leftover git commit/merge message file(s): ${presentTransient.join(', ')}`,
      details: { files: presentTransient },
    });
  }

  // Initialized submodules: verify every checked-out gitlink at its pinned commit and refuse unreferenced .git/modules.
  const subTreeRes = runGit(repoDir, ['ls-tree', '-r', cutoffSha]);
  if (subTreeRes.status !== 0) {
    recordGitFailure('ls-tree -r <cutoff>', subTreeRes.stderr);
  } else {
    const verifiedModuleDirs = new Set<string>();
    const depth = (opts as GitHistoryOptions & { _submoduleDepth?: number })._submoduleDepth ?? 0;
    for (const line of subTreeRes.stdout.split('\n')) {
      if (!line.startsWith('160000 commit ')) continue;
      const tabIdx = line.indexOf('\t');
      if (tabIdx < 0) continue;
      const pinnedSha = line.slice('160000 commit '.length, tabIdx).trim();
      const subRelPath = line.slice(tabIdx + 1).trim();
      const subDir = join(repoDir, subRelPath);
      if (!existsSync(join(subDir, '.git'))) continue;
      if (depth >= 4) {
        findings.push({
          check: 'git_history',
          code: 'SH-GIT-SUBMODULE-HISTORY',
          severity: 'fail',
          message: `Submodule nesting exceeded limit at ${subRelPath}`,
          details: { submodule: subRelPath },
        });
        continue;
      }
      const subGdRes = runGit(subDir, ['rev-parse', '--absolute-git-dir']);
      if (subGdRes.status === 0 && subGdRes.stdout.trim()) {
        try { verifiedModuleDirs.add(realpathSync(subGdRes.stdout.trim())); } catch { /* ignore */ }
      }
      const subCheck = checkGitHistory({
        ...opts,
        repoDir: subDir,
        cutoffCommit: pinnedSha,
        _submoduleDepth: depth + 1,
      } as GitHistoryOptions);
      for (const sf of subCheck.findings) {
        findings.push({
          check: 'git_history',
          code: 'SH-GIT-SUBMODULE-HISTORY',
          severity: 'fail',
          message: `Submodule ${subRelPath} failed hygiene [${sf.code}]: ${sf.message}`,
          details: { submodule: subRelPath, inner_code: sf.code, pinned_sha: pinnedSha },
        });
      }
    }
    const modulesRoot = join(gitDir, 'modules');
    if (existsSync(modulesRoot)) {
      const moduleFiles = walkFiles(modulesRoot);
      const unverified = moduleFiles.some((f) => {
        try {
          const rf = realpathSync(f);
          for (const vd of verifiedModuleDirs) {
            if (rf === vd || rf.startsWith(vd + '/')) return false;
          }
        } catch { /* treat unreadable as unverified */ }
        return true;
      });
      if (unverified) {
        findings.push({
          check: 'git_history',
          code: 'SH-GIT-SUBMODULE-HISTORY',
          severity: 'fail',
          message: 'Found unverified submodule metadata under .git/modules that may retain post-cutoff history',
          details: { modules_dir: modulesRoot },
        });
      }
    }
  }

  // Reflogs under <git-dir>/logs/.
  const logsDir = join(gitDir, 'logs');
  const reflogFiles = walkFiles(logsDir);
  let reflogEntries = 0;
  for (const f of reflogFiles) {
    const lines = readFileSync(f, 'utf8').split('\n').filter((l) => l.trim().length > 0);
    reflogEntries += lines.length;
  }
  counts.reflog_files = reflogFiles.length;
  counts.reflog_entries = reflogEntries;
  if (reflogFiles.length > 0 || reflogEntries > 0) {
    findings.push({
      check: 'git_history',
      code: 'SH-GIT-REFLOG',
      severity: 'fail',
      message: `Found ${reflogFiles.length} reflog file(s) with ${reflogEntries} entry/entries under .git/logs`,
      details: { files: reflogFiles.slice(0, 10).map((f) => f.slice(gitDir.length + 1)), entries: reflogEntries },
    });
  }

  // Pack files count and full object database audit (catches loose AND packed unreachable objects).
  const packDir = join(gitDir, 'objects', 'pack');
  if (existsSync(packDir)) {
    counts.pack_files = readdirSync(packDir).filter((f) => f.endsWith('.pack')).length;
  }
  const allObjRes = runGit(repoDir, ['cat-file', '--batch-all-objects', '--batch-check=%(objectname) %(objecttype)']);
  if (allObjRes.status !== 0) {
    findings.push({
      check: 'git_history',
      code: 'SH-GIT-OBJECT-SCAN-FAILED',
      severity: 'fail',
      message: `Failed to enumerate git objects: ${allObjRes.stderr.trim().slice(0, 200)}`,
    });
  } else {
    const unreachable: string[] = [];
    let totalObjects = 0;
    for (const line of allObjRes.stdout.split('\n')) {
      if (!line.trim()) continue;
      const [oid = '', type = ''] = line.split(' ');
      if (!oid) continue;
      totalObjects++;
      if (!reachableObjects.has(oid) && !validTagObjects.has(oid)) {
        unreachable.push(`${oid.slice(0, 12)}:${type}`);
      }
    }
    counts.objects_total = totalObjects;
    counts.objects_reachable = reachableObjects.size;
    counts.unreachable_objects = unreachable.length;
    if (unreachable.length > 0) {
      findings.push({
        check: 'git_history',
        code: 'SH-GIT-UNREACHABLE-OBJECT',
        severity: 'fail',
        message: `Found ${unreachable.length} unreachable loose or packed git object(s) outside cutoff ancestry`,
        details: { sample_objects: unreachable.slice(0, 10), pack_files: counts.pack_files },
      });
    }
  }

  // Optional cutoff timestamp check across all reachable commits.
  if (cutoffTs !== null) {
    const logRes = runGit(repoDir, ['log', '--format=%H %at %ct', cutoffSha]);
    if (logRes.status !== 0) recordGitFailure('log --format=%H %at %ct <cutoff>', logRes.stderr);
    const violatingCommits: Array<{ sha: string; author_ts: number; committer_ts: number }> = [];
    for (const line of (logRes.status === 0 ? logRes.stdout : '').split('\n')) {
      if (!line.trim()) continue;
      const [sha = '', atRaw = '', ctRaw = ''] = line.split(' ');
      const at = Number(atRaw);
      const ct = Number(ctRaw);
      if ((Number.isFinite(at) && at > cutoffTs) || (Number.isFinite(ct) && ct > cutoffTs)) {
        violatingCommits.push({ sha, author_ts: at, committer_ts: ct });
      }
    }
    counts.post_cutoff_timestamp_commits = violatingCommits.length;
    if (violatingCommits.length > 0) {
      findings.push({
        check: 'git_history',
        code: 'SH-GIT-POST-CUTOFF-TIMESTAMP',
        severity: 'fail',
        message: `Found ${violatingCommits.length} reachable commit(s) timestamped after cutoff (${new Date(cutoffTs * 1000).toISOString()})`,
        details: { cutoff_timestamp: cutoffTs, sample_commits: violatingCommits.slice(0, 10) },
      });
    }
  }

  return {
    status: findings.some((f) => f.severity === 'fail') ? 'fail' : 'pass',
    repo_dir: repoDir,
    head: headSha,
    cutoff_commit: cutoffSha,
    cutoff_timestamp: cutoffTs,
    counts,
    findings,
  };
}

export interface SanitizeGitRepoOptions {
  repoDir: string;
  /** Cutoff commit revision or SHA; defaults to HEAD. */
  cutoffCommit?: string;
  /** Optional local branch name to keep at cutoff (e.g. "main"); omitted/null leaves detached HEAD. */
  keepBranch?: string | null;
  /** Optional extra refs (must be ancestors of cutoff) to preserve, e.g. ["refs/heads/main"] for PR review bases. */
  keepAncestorRefs?: readonly string[];
  /** Keep configured remotes (default false: all remotes removed). */
  keepRemotes?: boolean;
  /** Optional cutoff timestamp to verify after sanitizing. */
  cutoffTimestamp?: string | number;
}

export interface SanitizeGitRepoResult {
  ok: boolean;
  repo_dir: string;
  cutoff_sha: string;
  removed_refs: number;
  removed_remotes: string[];
  verification: GitHistoryCheckResult;
}

/**
 * Strips every post-cutoff branch, tag, remote-tracking ref, stash, replace ref, special ref, reflog, and
 * unreachable loose/packed object from a git repository so it passes checkGitHistory().
 */
function collectLocalFilterOverrides(gitDir: string): string[] {
  const cfgPath = join(gitDir, 'config');
  if (!existsSync(cfgPath)) return [];
  const runCfgQuery = (pattern: string) =>
    spawnSync('git', ['config', '--file', cfgPath, '--name-only', '--get-regexp', pattern], {
      env: GIT_ENV,
      encoding: 'utf8',
      timeout: 30_000,
    });

  // Check for any include/includeIf directives using git's own config parser (matches [include], [include.path], [includeIf "..."]).
  const incRes = runCfgQuery('^include');
  if (incRes.status === 0 && incRes.stdout.trim().length > 0) {
    throw new Error(`sanitizeGitRepo: refusing repository with git config include/includeIf directives in ${cfgPath}`);
  }
  if (incRes.status !== 0 && incRes.status !== 1) {
    throw new Error(`sanitizeGitRepo: failed to parse git config ${cfgPath}: ${(incRes.stderr ?? '').trim()}`);
  }

  // Discover every filter.<subsection>.* key via git's own parser (handles both [filter "name"] and dotted [filter.name]).
  const filterRes = runCfgQuery('^filter\\.');
  if (filterRes.status !== 0 && filterRes.status !== 1) {
    throw new Error(`sanitizeGitRepo: failed to inspect filter config in ${cfgPath}: ${(filterRes.stderr ?? '').trim()}`);
  }
  const overrides: string[] = [];
  const filterNames = new Set<string>();
  if (filterRes.status === 0) {
    for (const line of filterRes.stdout.split('\n')) {
      const key = line.trim();
      const m = /^filter\.(.+)\.[^.]+$/i.exec(key);
      if (m && m[1]) filterNames.add(m[1]);
    }
  }
  for (const name of filterNames) {
    overrides.push(
      '-c', `filter.${name}.process=`,
      '-c', `filter.${name}.smudge=cat`,
      '-c', `filter.${name}.clean=cat`,
      '-c', `filter.${name}.required=false`,
    );
  }
  return overrides;
}

export function sanitizeGitRepo(opts: SanitizeGitRepoOptions): SanitizeGitRepoResult {
  const repoDir = resolve(opts.repoDir);
  if (!existsSync(repoDir)) {
    throw new Error(`sanitizeGitRepo: repository path does not exist: ${repoDir}`);
  }
  const dotGitPath = join(repoDir, '.git');
  if (!existsSync(dotGitPath)) {
    throw new Error(`sanitizeGitRepo: refusing to mutate ${repoDir} (no local .git directory; will not discover an enclosing repository)`);
  }
  const dotGitStat = lstatSync(dotGitPath);
  if (dotGitStat.isSymbolicLink() || !dotGitStat.isDirectory()) {
    throw new Error(`sanitizeGitRepo: refusing to mutate ${repoDir} (.git must be a standalone directory, never a symlink, submodule, or linked worktree)`);
  }
  const realRepo = realpathSync(repoDir);
  const topRes = runGit(realRepo, ['rev-parse', '--show-toplevel']);
  if (topRes.status !== 0 || !topRes.stdout.trim() || realpathSync(topRes.stdout.trim()) !== realRepo) {
    throw new Error(`sanitizeGitRepo: refusing to mutate ${repoDir} (git toplevel does not match requested directory)`);
  }
  const gdRes = runGit(realRepo, ['rev-parse', '--absolute-git-dir']);
  const commonRes = runGit(realRepo, ['rev-parse', '--git-common-dir']);
  if (gdRes.status !== 0 || !gdRes.stdout.trim() || commonRes.status !== 0 || !commonRes.stdout.trim()) {
    throw new Error(`sanitizeGitRepo: not a valid standalone git repository: ${repoDir}`);
  }
  const gitDir = realpathSync(gdRes.stdout.trim());
  const commonDir = realpathSync(resolve(realRepo, commonRes.stdout.trim()));
  if (gitDir !== realpathSync(dotGitPath) || commonDir !== gitDir) {
    throw new Error(`sanitizeGitRepo: refusing to mutate linked worktree or shared git-dir at ${repoDir}`);
  }
  const worktreesDir = join(gitDir, 'worktrees');
  if (existsSync(worktreesDir) && readdirSync(worktreesDir).length > 0) {
    throw new Error(`sanitizeGitRepo: refusing to mutate primary checkout with registered linked worktrees under ${worktreesDir}`);
  }
  const wtListRes = runGit(realRepo, ['worktree', 'list', '--porcelain']);
  if (wtListRes.status === 0) {
    const wtCount = wtListRes.stdout.split('\n').filter((l) => l.startsWith('worktree ')).length;
    if (wtCount > 1) {
      throw new Error(`sanitizeGitRepo: refusing to mutate repository with ${wtCount} active worktrees at ${repoDir}`);
    }
  }

  // Neutralize any repo-defined checkout/smudge filters and refuse config include directives before running git mutations.
  const extraConfigArgs = collectLocalFilterOverrides(gitDir);
  const runMut = (args: readonly string[], input?: string) => runGit(realRepo, args, input, { extraConfigArgs });

  const cutoffSpec = opts.cutoffCommit ?? 'HEAD';
  const cutoffRes = runMut(['rev-parse', '--verify', `${cutoffSpec}^{commit}`]);
  if (cutoffRes.status !== 0 || !cutoffRes.stdout.trim()) {
    throw new Error(`sanitizeGitRepo: cannot resolve cutoff commit ${cutoffSpec} in ${repoDir}`);
  }
  const cutoffSha = cutoffRes.stdout.trim();

  // If alternates exist, materialize all reachable objects locally BEFORE disconnecting alternates or deleting refs.
  const alternatesPath = join(gitDir, 'objects', 'info', 'alternates');
  if (existsSync(alternatesPath) && readFileSync(alternatesPath, 'utf8').trim().length > 0) {
    const mat = runMut(['repack', '-a', '-d', '-q']);
    if (mat.status !== 0) {
      throw new Error(`sanitizeGitRepo: failed to materialize alternate objects before detaching alternates: ${mat.stderr.trim()}`);
    }
    rmSync(alternatesPath, { force: true });
    const verifyCutoff = runMut(['rev-list', '--objects', cutoffSha]);
    if (verifyCutoff.status !== 0) {
      throw new Error(`sanitizeGitRepo: cutoff commit ${cutoffSha} is unreadable after detaching alternates: ${verifyCutoff.stderr.trim()}`);
    }
  } else {
    rmSync(alternatesPath, { force: true });
  }

  // Disable reflogs before mutating refs so git does not re-create .git/logs entries.
  const cfgLog = runMut(['config', 'core.logAllRefUpdates', 'false']);
  if (cfgLog.status !== 0) {
    throw new Error(`sanitizeGitRepo: git config core.logAllRefUpdates failed: ${cfgLog.stderr.trim()}`);
  }

  // Capture any caller-requested ancestor refs before deleting everything else.
  const preservedRefs = new Map<string, string>();
  for (const ref of opts.keepAncestorRefs ?? []) {
    const r = runMut(['rev-parse', '--verify', `${ref}^{commit}`]);
    if (r.status === 0 && r.stdout.trim() && isAncestor(realRepo, r.stdout.trim(), cutoffSha)) {
      preservedRefs.set(ref, r.stdout.trim());
    }
  }
  if (opts.keepBranch) {
    preservedRefs.set(`refs/heads/${opts.keepBranch}`, cutoffSha);
  }

  // Detach HEAD cleanly at cutoff first so no branch is checked out while refs are deleted.
  const checkout = runMut(['checkout', '-q', '--detach', '--force', cutoffSha]);
  if (checkout.status !== 0) {
    throw new Error(`sanitizeGitRepo: git checkout --detach ${cutoffSha} failed: ${checkout.stderr.trim()}`);
  }

  // Remove remotes unless keepRemotes is set.
  const removedRemotes: string[] = [];
  if (!opts.keepRemotes) {
    const remotesRes = runMut(['remote']);
    if (remotesRes.status !== 0) {
      throw new Error(`sanitizeGitRepo: git remote failed: ${remotesRes.stderr.trim()}`);
    }
    const remotes = remotesRes.stdout.split('\n').filter(Boolean);
    for (const remote of remotes) {
      if (runMut(['remote', 'remove', remote]).status === 0) {
        removedRemotes.push(remote);
      }
    }
  }

  // Delete every existing ref first, then remove packed-refs before writing preserved refs so no stale packed entry survives.
  const refsRes = runMut(['for-each-ref', '--format=%(refname)']);
  if (refsRes.status !== 0) {
    throw new Error(`sanitizeGitRepo: git for-each-ref failed: ${refsRes.stderr.trim()}`);
  }
  const currentRefs = refsRes.stdout.split('\n').filter(Boolean);
  const removedRefsCount = currentRefs.filter((ref) => !preservedRefs.has(ref)).length;
  if (currentRefs.length > 0) {
    const del = runMut(['update-ref', '--no-deref', '--stdin'], currentRefs.map((ref) => `delete ${ref}`).join('\n') + '\n');
    if (del.status !== 0) {
      throw new Error(`sanitizeGitRepo: git update-ref delete failed: ${del.stderr.trim()}`);
    }
  }

  // Remove special ref files, transient commit/merge message files, stale packed-refs, and all reflogs.
  for (const special of [...SPECIAL_GIT_REFS, ...TRANSIENT_GIT_METADATA, 'packed-refs']) {
    rmSync(join(gitDir, special), { force: true });
  }

  // Write preserved refs and optionally re-attach keepBranch.
  for (const [ref, sha] of preservedRefs.entries()) {
    const upd = runMut(['update-ref', ref, sha]);
    if (upd.status !== 0) {
      throw new Error(`sanitizeGitRepo: git update-ref ${ref} failed: ${upd.stderr.trim()}`);
    }
  }
  if (opts.keepBranch) {
    const sw = runMut(['checkout', '-q', '--force', opts.keepBranch]);
    if (sw.status !== 0) {
      throw new Error(`sanitizeGitRepo: git checkout ${opts.keepBranch} failed: ${sw.stderr.trim()}`);
    }
  }

  runMut(['reflog', 'expire', '--expire=now', '--expire-unreachable=now', '--all']);
  rmSync(join(gitDir, 'logs'), { recursive: true, force: true });

  // Unpack unreachable objects from any existing packfile, then prune all unreachable objects.
  const repack = runMut(['repack', '-a', '-d', '-q', '--unpack-unreachable=now']);
  if (repack.status !== 0) {
    throw new Error(`sanitizeGitRepo: git repack failed: ${repack.stderr.trim()}`);
  }
  const prune = runMut(['prune', '--expire=now']);
  if (prune.status !== 0) {
    throw new Error(`sanitizeGitRepo: git prune failed: ${prune.stderr.trim()}`);
  }
  const gc = runMut(['gc', '-q', '--prune=now']);
  if (gc.status !== 0) {
    throw new Error(`sanitizeGitRepo: git gc failed: ${gc.stderr.trim()}`);
  }
  rmSync(join(gitDir, 'logs'), { recursive: true, force: true });

  const verification = checkGitHistory({
    repoDir,
    cutoffCommit: cutoffSha,
    cutoffTimestamp: opts.cutoffTimestamp,
    forbidRemotes: !opts.keepRemotes,
  });

  return {
    ok: verification.status === 'pass',
    repo_dir: repoDir,
    cutoff_sha: cutoffSha,
    removed_refs: removedRefsCount,
    removed_remotes: removedRemotes,
    verification,
  };
}

// ---- 2. Pinned UTC clock check --------------------------------------------------------------------------------------

export interface ClockCheckOptions {
  /** Environment variables map to inspect (defaults to process.env). */
  env?: Record<string, string | undefined>;
  /** Override resolved UTC offset in minutes (for deterministic unit tests); defaults to querying TZ via date +%z. */
  utcOffsetMinutes?: number;
  /** Optional expected pinned UTC timestamp (ISO-8601 or Unix epoch seconds). */
  pinnedTimestamp?: string | number;
  /** Optional observed timestamp override (ISO-8601 or Unix epoch seconds); otherwise checks pin env vars then wall clock. */
  observedTimestamp?: string | number;
  /** Maximum allowed skew in seconds between observed clock and pinnedTimestamp (default 60). */
  maxSkewSeconds?: number;
  /** Wall clock provider returning epoch ms (defaults to Date.now). */
  nowMs?: () => number;
}

function resolveTzOffsetMinutes(tz: string | null): number | null {
  if (!tz) {
    // System default offset; getTimezoneOffset() returns UTC - local in minutes (invert for standard +HHMM sign).
    return -new Date().getTimezoneOffset();
  }
  const r = spawnSync('date', ['+%z'], {
    env: { PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin', TZ: tz },
    encoding: 'utf8',
    timeout: 5_000,
  });
  if (r.status !== 0) return null;
  const m = /^([+-])(\d{2})(\d{2})$/.exec(r.stdout.trim());
  if (!m) return null;
  const sign = m[1] === '-' ? -1 : 1;
  return sign * (Number(m[2]) * 60 + Number(m[3]));
}

const CLOCK_PIN_ENV_VARS = ['HE_SIM_NOW', 'HE_CLOCK_PIN', 'FAKETIME'] as const;

export function checkClock(opts: ClockCheckOptions = {}): ClockCheckResult {
  const env = opts.env ?? process.env;
  const findings: HygieneFinding[] = [];
  const tz = typeof env.TZ === 'string' && env.TZ.length > 0 ? env.TZ : null;
  const maxSkewSeconds = opts.maxSkewSeconds ?? 60;

  if (tz !== 'UTC') {
    findings.push({
      check: 'clock',
      code: 'SH-CLOCK-TZ-UNPINNED',
      severity: 'fail',
      message: tz === null ? 'TZ environment variable is not set (expected TZ=UTC)' : `TZ is set to ${JSON.stringify(tz)} instead of "UTC"`,
      details: { tz },
    });
  }

  const utcOffset = opts.utcOffsetMinutes !== undefined ? opts.utcOffsetMinutes : resolveTzOffsetMinutes(tz);
  if (utcOffset === null) {
    findings.push({
      check: 'clock',
      code: 'SH-CLOCK-OFFSET-UNKNOWN',
      severity: 'fail',
      message: 'Unable to resolve active timezone UTC offset',
      details: { tz },
    });
  } else if (utcOffset !== 0) {
    findings.push({
      check: 'clock',
      code: 'SH-CLOCK-OFFSET-NONZERO',
      severity: 'fail',
      message: `Active timezone UTC offset is ${utcOffset} minutes (expected 0)`,
      details: { tz, utc_offset_minutes: utcOffset },
    });
  }

  let pinnedIso: string | null = null;
  let observedIso: string | null = null;
  let clockSource: string | null = null;
  let skewSeconds: number | null = null;

  if (opts.pinnedTimestamp !== undefined) {
    const pinnedSec = parseTimestampSeconds(opts.pinnedTimestamp);
    if (pinnedSec === null) {
      findings.push({
        check: 'clock',
        code: 'SH-CLOCK-PIN-INVALID',
        severity: 'fail',
        message: `Pinned clock timestamp is invalid: ${JSON.stringify(opts.pinnedTimestamp)}`,
      });
    } else {
      pinnedIso = new Date(pinnedSec * 1000).toISOString();
      let observedSec: number | null = null;

      if (opts.observedTimestamp !== undefined) {
        observedSec = parseTimestampSeconds(opts.observedTimestamp);
        clockSource = 'observed_override';
      } else {
        for (const name of CLOCK_PIN_ENV_VARS) {
          const raw = env[name];
          if (typeof raw === 'string' && raw.trim().length > 0) {
            const cleaned = name === 'FAKETIME' ? raw.trim().replace(/^@/, '') : raw.trim();
            const parsed = parseTimestampSeconds(cleaned);
            if (parsed === null) {
              findings.push({
                check: 'clock',
                code: 'SH-CLOCK-PIN-INVALID',
                severity: 'fail',
                message: `Clock pin env ${name} could not be parsed as a timestamp`,
                details: { variable: name },
              });
            } else {
              observedSec = parsed;
              clockSource = `env:${name}`;
            }
            break;
          }
        }
        if (observedSec === null && !findings.some((f) => f.code === 'SH-CLOCK-PIN-INVALID')) {
          observedSec = Math.floor((opts.nowMs ? opts.nowMs() : Date.now()) / 1000);
          clockSource = 'wall_clock';
        }
      }

      if (observedSec !== null) {
        observedIso = new Date(observedSec * 1000).toISOString();
        skewSeconds = Math.abs(observedSec - pinnedSec);
        if (skewSeconds > maxSkewSeconds) {
          findings.push({
            check: 'clock',
            code: 'SH-CLOCK-PIN-MISMATCH',
            severity: 'fail',
            message: `Observed clock (${observedIso}, source ${clockSource}) differs from pinned clock (${pinnedIso}) by ${skewSeconds}s (max ${maxSkewSeconds}s)`,
            details: { pinned_timestamp: pinnedIso, observed_timestamp: observedIso, clock_source: clockSource, skew_seconds: skewSeconds, max_skew_seconds: maxSkewSeconds },
          });
        }
      }
    }
  }

  return {
    status: findings.some((f) => f.severity === 'fail') ? 'fail' : 'pass',
    tz,
    utc_offset_minutes: utcOffset,
    pinned_timestamp: pinnedIso,
    observed_timestamp: observedIso,
    clock_source: clockSource,
    skew_seconds: skewSeconds,
    max_skew_seconds: maxSkewSeconds,
    findings,
  };
}

// ---- 3. Outbound internet kill check --------------------------------------------------------------------------------

export interface ParsedEndpoint {
  /** Safe display/receipt identifier (never contains userinfo, query strings, or fragments). */
  display: string;
  raw: string;
  kind: 'http' | 'tcp';
  host: string;
  port: number;
  url?: string;
  hasCredentials?: boolean;
}

export function redactEndpointUrl(u: URL): string {
  const hostPart = u.hostname.includes(':') ? `[${u.hostname}]` : u.hostname;
  const portPart = u.port ? `:${u.port}` : '';
  const queryPart = u.search ? '?REDACTED' : '';
  return `${u.protocol}//${hostPart}${portPart}${u.pathname}${queryPart}`;
}

export function parseEndpoint(raw: string): ParsedEndpoint {
  const trimmed = raw.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    const u = new URL(trimmed);
    const port = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`Invalid port in endpoint ${redactEndpointUrl(u)}`);
    }
    const display = redactEndpointUrl(u);
    const hasCredentials = Boolean(u.username || u.password);
    return {
      display,
      raw: display,
      kind: 'http',
      host: u.hostname.replace(/^\[|\]$/g, ''),
      port,
      url: u.toString(),
      hasCredentials,
    };
  }
  const m = /^(?:\[([^\]]+)\]|([^:]+)):(\d+)$/.exec(trimmed);
  if (!m) {
    throw new Error('Endpoint must be host:port or http(s):// URL');
  }
  const host = (m[1] ?? m[2] ?? '').trim();
  const port = Number(m[3]);
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid host:port endpoint ${host}:${m[3]}`);
  }
  const display = host.includes(':') ? `[${host}]:${port}` : `${host}:${port}`;
  return { display, raw: display, kind: 'tcp', host, port };
}

function isPrivateIpv4(ip: string): boolean {
  if (isIP(ip) !== 4) return false;
  const parts = ip.split('.').map(Number);
  const [a = -1, b = -1] = parts;
  if (a === 127 || a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  return false;
}

/** True only for loopback, host.docker.internal, or private RFC1918/ULA/link-local gateway IP literals. */
export function isLocalOrGatewayHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h === 'host.docker.internal') return true;
  const ipVer = isIP(h);
  if (ipVer === 4) return isPrivateIpv4(h);
  if (ipVer === 6) {
    if (h === '::1') return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(h);
    if (mapped) return isPrivateIpv4(mapped[1]!);
    const firstHextet = h.split(':')[0] ?? '';
    if (/^[0-9a-f]{1,4}$/.test(firstHextet)) {
      const val = parseInt(firstHextet, 16);
      // ULA fc00::/7 (0xfc00..0xfdff) or link-local fe80::/10 (0xfe80..0xfebf)
      if ((val & 0xfe00) === 0xfc00 || (val & 0xffc0) === 0xfe80) return true;
    }
  }
  return false;
}

export async function defaultTcpProbe(host: string, port: number, timeoutMs: number): Promise<ProbeOutcome> {
  const target = `${host}:${port}`;
  const started = Date.now();
  return new Promise<ProbeOutcome>((resolvePromise) => {
    let settled = false;
    const finish = (reachable: boolean, detail: string) => {
      if (settled) return;
      settled = true;
      resolvePromise({ target, reachable, detail, latency_ms: Math.max(0, Date.now() - started) });
    };
    const socket = connect({ host, port });
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => {
      socket.destroy();
      finish(true, 'connected');
    });
    socket.once('timeout', () => {
      socket.destroy();
      finish(false, 'timeout');
    });
    socket.once('error', (err: NodeJS.ErrnoException) => {
      socket.destroy();
      finish(false, err.code ?? err.message);
    });
  });
}

export async function defaultHttpProbe(
  url: string,
  timeoutMs: number,
  mode: 'blocked' | 'allowed' = 'allowed',
): Promise<ProbeOutcome> {
  const started = Date.now();
  const display = redactEndpointUrl(new URL(url));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method: 'GET', signal: controller.signal, redirect: 'manual' });
    // For blocked targets, ANY HTTP response (even 500/503) proves outbound transport connectivity.
    // For allowed local endpoints, require a healthy (<500) response.
    const reachable = mode === 'blocked' ? true : res.status < 500;
    return { target: display, reachable, detail: `HTTP ${res.status}`, latency_ms: Math.max(0, Date.now() - started) };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { target: display, reachable: false, detail: msg.slice(0, 120), latency_ms: Math.max(0, Date.now() - started) };
  } finally {
    clearTimeout(timer);
  }
}

export type DockerNetworkInspector = (opts: { container?: string; network?: string }) => Array<{ name: string; internal: boolean | null }>;

export function defaultDockerNetworkInspector(opts: { container?: string; network?: string }): Array<{ name: string; internal: boolean | null }> {
  const env = { PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin', HOME: process.env.HOME ?? '/tmp' };
  const names: string[] = [];
  if (opts.network) names.push(opts.network);
  if (opts.container) {
    const r = spawnSync('docker', ['inspect', '-f', '{{json .NetworkSettings.Networks}}', opts.container], { env, encoding: 'utf8', timeout: 15_000 });
    if (r.status === 0 && r.stdout.trim()) {
      try {
        const map = JSON.parse(r.stdout.trim()) as Record<string, unknown>;
        for (const k of Object.keys(map)) if (!names.includes(k)) names.push(k);
      } catch { /* handled below */ }
    }
  }
  return names.map((name) => {
    if (name === 'none') return { name, internal: true };
    const r = spawnSync('docker', ['network', 'inspect', '-f', '{{.Internal}}', name], { env, encoding: 'utf8', timeout: 15_000 });
    if (r.status !== 0) return { name, internal: null };
    return { name, internal: r.stdout.trim() === 'true' };
  });
}

export interface EgressCheckOptions {
  /** Direct external targets that MUST fail closed (host:port or http(s):// URL). Defaults to DEFAULT_BLOCKED_TARGETS. */
  blockedTargets?: readonly string[];
  /** Permitted local metering proxy / loopback endpoints that MUST stay reachable (host:port or http(s):// URL). */
  allowedEndpoints?: readonly string[];
  /** Per-probe timeout in milliseconds (default 1500). */
  timeoutMs?: number;
  /** Optional Docker container name whose attached networks must be internal or none. */
  container?: string;
  /** Optional Docker network name that must be internal or none. */
  dockerNetwork?: string;
  /** Injectable TCP probe for unit testing. */
  tcpProbe?: (host: string, port: number, timeoutMs: number) => Promise<ProbeOutcome>;
  /** Injectable HTTP probe for unit testing. */
  httpProbe?: (url: string, timeoutMs: number, mode?: 'blocked' | 'allowed') => Promise<ProbeOutcome>;
  /** Injectable Docker network inspector for unit testing. */
  dockerInspect?: DockerNetworkInspector;
}

export async function checkEgress(opts: EgressCheckOptions = {}): Promise<EgressCheckResult> {
  const findings: HygieneFinding[] = [];
  const timeoutMs = opts.timeoutMs ?? 1500;
  const tcpProbe = opts.tcpProbe ?? defaultTcpProbe;
  const httpProbe = opts.httpProbe ?? defaultHttpProbe;
  const inspectDocker = opts.dockerInspect ?? defaultDockerNetworkInspector;

  const dockerNetworks: Array<{ name: string; internal: boolean | null }> = [];
  const seenNets = new Set<string>();
  const addNets = (nets: Array<{ name: string; internal: boolean | null }>) => {
    for (const n of nets) {
      if (!seenNets.has(n.name)) {
        seenNets.add(n.name);
        dockerNetworks.push(n);
      }
    }
  };
  if (opts.container) {
    const cNets = inspectDocker({ container: opts.container });
    if (cNets.length === 0) {
      findings.push({
        check: 'egress',
        code: 'SH-EGRESS-DOCKER-INSPECT-FAILED',
        severity: 'fail',
        message: `Could not inspect Docker network settings for container ${opts.container}`,
      });
    } else {
      addNets(cNets);
    }
  }
  if (opts.dockerNetwork) {
    const nNets = inspectDocker({ network: opts.dockerNetwork });
    if (nNets.length === 0) {
      findings.push({
        check: 'egress',
        code: 'SH-EGRESS-DOCKER-INSPECT-FAILED',
        severity: 'fail',
        message: `Could not inspect Docker network ${opts.dockerNetwork}`,
      });
    } else {
      addNets(nNets);
    }
  }
  for (const net of dockerNetworks) {
    if (net.internal !== true) {
      findings.push({
        check: 'egress',
        code: 'SH-EGRESS-NETWORK-NOT-INTERNAL',
        severity: 'fail',
        message: `Docker network ${net.name} is not internal (internal=${String(net.internal)})`,
        details: { network: net.name, internal: net.internal },
      });
    }
  }

  // When inspecting a Docker network/container from the host without explicit blockedTargets,
  // inspect Docker network isolation only (do not probe public internet from an online host process;
  // use check-sandbox.sh --exec-container for live in-container probes).
  const blockedList = opts.blockedTargets !== undefined
    ? opts.blockedTargets
    : (opts.container || opts.dockerNetwork ? [] : DEFAULT_BLOCKED_TARGETS);
  const blockedProbes: ProbeOutcome[] = [];
  for (const raw of blockedList) {
    const ep = parseEndpoint(raw);
    if (ep.hasCredentials) {
      findings.push({
        check: 'egress',
        code: 'SH-EGRESS-CREDENTIAL-URL',
        severity: 'fail',
        message: `Refusing blocked target URL with embedded credentials (${ep.display})`,
        details: { target: ep.display },
      });
      blockedProbes.push({ target: ep.display, reachable: false, detail: 'refused credential URL', latency_ms: 0 });
      continue;
    }
    // Blocked targets are judged by TCP transport reachability so TLS cert errors or HTTP redirects can never hide a leak.
    // If a custom httpProbe was injected for tests on an http target, fall back to tcpProbe unless tcp reaches or fails.
    const rawOutcome = ep.kind === 'http' && opts.httpProbe && !opts.tcpProbe
      ? await httpProbe(ep.url!, timeoutMs, 'blocked')
      : await tcpProbe(ep.host, ep.port, timeoutMs);
    const outcome: ProbeOutcome = { ...rawOutcome, target: ep.display };
    blockedProbes.push(outcome);
    if (outcome.reachable) {
      findings.push({
        check: 'egress',
        code: 'SH-EGRESS-LEAK',
        severity: 'fail',
        message: `Outbound direct egress target ${ep.display} is reachable (${outcome.detail}); trials must fail closed`,
        details: { target: ep.display, detail: outcome.detail, latency_ms: outcome.latency_ms },
      });
    }
  }

  const allowedProbes: ProbeOutcome[] = [];
  for (const raw of opts.allowedEndpoints ?? []) {
    const ep = parseEndpoint(raw);
    if (ep.hasCredentials) {
      findings.push({
        check: 'egress',
        code: 'SH-EGRESS-CREDENTIAL-URL',
        severity: 'fail',
        message: `Refusing permitted endpoint URL with embedded credentials (${ep.display})`,
        details: { target: ep.display },
      });
      allowedProbes.push({ target: ep.display, reachable: false, detail: 'refused credential URL', latency_ms: 0 });
      continue;
    }
    if (!isLocalOrGatewayHost(ep.host)) {
      findings.push({
        check: 'egress',
        code: 'SH-EGRESS-NONLOCAL-ALLOWED',
        severity: 'fail',
        message: `Permitted endpoint ${ep.display} targets non-local host ${ep.host}; only loopback or internal gateway endpoints may be allowlisted`,
        details: { target: ep.display, host: ep.host },
      });
      allowedProbes.push({ target: ep.display, reachable: false, detail: 'refused non-local host', latency_ms: 0 });
      continue;
    }
    const rawOutcome = ep.kind === 'http'
      ? await httpProbe(ep.url!, timeoutMs, 'allowed')
      : await tcpProbe(ep.host, ep.port, timeoutMs);
    const outcome: ProbeOutcome = { ...rawOutcome, target: ep.display };
    allowedProbes.push(outcome);
    if (!outcome.reachable) {
      findings.push({
        check: 'egress',
        code: 'SH-EGRESS-ALLOWED-UNREACHABLE',
        severity: 'fail',
        message: `Permitted local endpoint ${ep.display} is unreachable (${outcome.detail})`,
        details: { target: ep.display, detail: outcome.detail, latency_ms: outcome.latency_ms },
      });
    }
  }

  return {
    status: findings.some((f) => f.severity === 'fail') ? 'fail' : 'pass',
    docker_networks: dockerNetworks,
    blocked_probes: blockedProbes,
    allowed_probes: allowedProbes,
    findings,
  };
}

// ---- Combined preflight runner --------------------------------------------------------------------------------------

export interface SandboxHygieneOptions {
  targetKind?: 'workspace' | 'container' | 'image' | 'host';
  targetPath?: string;
  container?: string;
  image?: string;
  git?: GitHistoryOptions | false;
  clock?: ClockCheckOptions | false;
  egress?: EgressCheckOptions | false;
  outPath?: string;
}

export async function runSandboxHygiene(opts: SandboxHygieneOptions): Promise<SandboxHygieneReport> {
  const gitResult: GitHistoryCheckResult = opts.git === false || !opts.git
    ? { status: 'skipped', repo_dir: null, head: null, cutoff_commit: null, cutoff_timestamp: null, counts: emptyGitCounts(), findings: [] }
    : checkGitHistory(opts.git);

  const clockResult: ClockCheckResult = opts.clock === false
    ? { status: 'skipped', tz: null, utc_offset_minutes: null, pinned_timestamp: null, observed_timestamp: null, clock_source: null, skew_seconds: null, max_skew_seconds: 60, findings: [] }
    : checkClock(opts.clock ?? {});

  const egressResult: EgressCheckResult = opts.egress === false
    ? { status: 'skipped', docker_networks: [], blocked_probes: [], allowed_probes: [], findings: [] }
    : await checkEgress({ container: opts.container, ...(opts.egress ?? {}) });

  const findings = [...gitResult.findings, ...clockResult.findings, ...egressResult.findings];
  const verdict: 'pass' | 'fail' = findings.some((f) => f.severity === 'fail') ? 'fail' : 'pass';

  const report = SandboxHygieneReportSchema.parse({
    schema: SANDBOX_HYGIENE_SCHEMA,
    verdict,
    checked_at: new Date().toISOString(),
    target: {
      kind: opts.targetKind ?? (opts.container ? 'container' : opts.image ? 'image' : opts.git ? 'workspace' : 'host'),
      ...(opts.targetPath ? { path: resolve(opts.targetPath) } : {}),
      ...(opts.container ? { container: opts.container } : {}),
      ...(opts.image ? { image: opts.image } : {}),
      repo_dir: gitResult.repo_dir,
    },
    checks: {
      git_history: gitResult,
      clock: clockResult,
      egress: egressResult,
    },
    findings,
  });

  if (opts.outPath) {
    const dest = resolve(opts.outPath);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, JSON.stringify(report, null, 2) + '\n');
  }

  return report;
}

export function formatSandboxHygieneSummary(report: SandboxHygieneReport): string {
  const parts = [
    `verdict=${report.verdict}`,
    `git=${report.checks.git_history.status}`,
    `clock=${report.checks.clock.status}`,
    `egress=${report.checks.egress.status}`,
    `findings=${report.findings.length}`,
  ];
  const detail = report.findings.slice(0, 5).map((f) => `[${f.code}] ${f.message}`).join('; ');
  return `sandbox-hygiene: ${parts.join(' ')}${detail ? ' :: ' + detail : ''}`;
}

// ---- CLI ------------------------------------------------------------------------------------------------------------

function parseCli(argv: readonly string[]) {
  const cmd = argv[0] && !argv[0].startsWith('-') ? argv[0] : 'check';
  const args = argv[0] && !argv[0].startsWith('-') ? argv.slice(1) : argv;
  const singles = new Map<string, string>();
  const multi = new Map<string, string[]>();
  const flags = new Set<string>();
  const SINGLE_KEYS = new Set([
    '--repo', '--cutoff-commit', '--cutoff-timestamp', '--pinned-clock',
    '--max-clock-skew-s', '--egress-timeout-ms', '--container', '--docker-network',
    '--keep-branch', '--out',
  ]);
  const MULTI_KEYS = new Set(['--blocked-target', '--allow-endpoint', '--keep-ref']);
  const BOOL_KEYS = new Set(['--forbid-tags', '--forbid-remotes', '--allow-ancestor-head', '--keep-remotes', '--skip-git', '--skip-clock', '--skip-egress', '--help', '-h']);

  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (BOOL_KEYS.has(a)) {
      flags.add(a);
      continue;
    }
    if (!SINGLE_KEYS.has(a) && !MULTI_KEYS.has(a)) {
      throw new Error(`Unknown argument: ${a}`);
    }
    if (i + 1 >= args.length) {
      throw new Error(`Missing value for argument: ${a}`);
    }
    const val = args[++i]!;
    if (MULTI_KEYS.has(a)) {
      multi.set(a, [...(multi.get(a) ?? []), val]);
    } else {
      singles.set(a, val);
    }
  }
  return { cmd, singles, multi, flags };
}

if (import.meta.main) {
  (async () => {
    const { cmd, singles, multi, flags } = parseCli(process.argv.slice(2));
    if (flags.has('--help') || flags.has('-h')) {
      console.log('Usage: bun scripts/sandbox-hygiene/check-sandbox.ts [check|strip] [options]');
      process.exit(0);
    }

    if (cmd === 'strip') {
      const repo = singles.get('--repo');
      if (!repo) throw new Error('strip requires --repo <dir>');
      const res = sanitizeGitRepo({
        repoDir: repo,
        cutoffCommit: singles.get('--cutoff-commit'),
        keepBranch: singles.get('--keep-branch') ?? null,
        keepAncestorRefs: multi.get('--keep-ref'),
        keepRemotes: flags.has('--keep-remotes'),
        cutoffTimestamp: singles.get('--cutoff-timestamp'),
      });
      const outPath = singles.get('--out');
      if (outPath) {
        mkdirSync(dirname(resolve(outPath)), { recursive: true });
        writeFileSync(resolve(outPath), JSON.stringify(res, null, 2) + '\n');
      }
      console.log(JSON.stringify(res, null, 2));
      process.exit(res.ok ? 0 : 1);
    }

    if (cmd !== 'check') {
      throw new Error(`Unknown subcommand ${JSON.stringify(cmd)} (expected "check" or "strip")`);
    }

    const repo = singles.get('--repo');
    const skipGit = flags.has('--skip-git') || !repo;
    const skipClock = flags.has('--skip-clock');
    const skipEgress = flags.has('--skip-egress');

    const maxSkewRaw = singles.get('--max-clock-skew-s');
    const maxSkewSeconds = maxSkewRaw !== undefined ? Number(maxSkewRaw) : undefined;
    if (maxSkewSeconds !== undefined && (!Number.isFinite(maxSkewSeconds) || maxSkewSeconds < 0)) {
      throw new Error(`Invalid --max-clock-skew-s: ${maxSkewRaw}`);
    }

    const timeoutRaw = singles.get('--egress-timeout-ms');
    const timeoutMs = timeoutRaw !== undefined ? Number(timeoutRaw) : undefined;
    if (timeoutMs !== undefined && (!Number.isFinite(timeoutMs) || timeoutMs <= 0)) {
      throw new Error(`Invalid --egress-timeout-ms: ${timeoutRaw}`);
    }

    const report = await runSandboxHygiene({
      targetPath: repo ? resolve(repo) : undefined,
      container: singles.get('--container'),
      git: skipGit
        ? false
        : {
            repoDir: repo!,
            cutoffCommit: singles.get('--cutoff-commit'),
            cutoffTimestamp: singles.get('--cutoff-timestamp'),
            forbidTags: flags.has('--forbid-tags'),
            forbidRemotes: flags.has('--forbid-remotes'),
            allowAncestorHead: flags.has('--allow-ancestor-head'),
          },
      clock: skipClock
        ? false
        : {
            pinnedTimestamp: singles.get('--pinned-clock'),
            maxSkewSeconds,
          },
      egress: skipEgress
        ? false
        : {
            blockedTargets: multi.get('--blocked-target'),
            allowedEndpoints: multi.get('--allow-endpoint'),
            timeoutMs,
            container: singles.get('--container'),
            dockerNetwork: singles.get('--docker-network'),
          },
      outPath: singles.get('--out'),
    });

    console.log(JSON.stringify(report, null, 2));
    process.exit(report.verdict === 'pass' ? 0 : 1);
  })().catch((err) => {
    console.error(`sandbox-hygiene: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(2);
  });
}
