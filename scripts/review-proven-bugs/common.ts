// Shared types and helpers for review-proven-bugs (plan internal-task, "Units"): the drop codes, the resumable ledger, the
// candidate record and the line arithmetic the miner and the verifier both use. Git helpers come from
// scripts/review-bugs/git.ts and the language table from scripts/review-bugs/repro.ts, reused unchanged.

import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { Hunk } from '../review-bugs/git.ts';
import type { Lang } from '../review-bugs/repro.ts';

export type { Lang };

/** The window the fixes come from, and how far before a fix its introducing PR may have merged. */
export const FIX_FROM = '2026-08-01';
export const INTRO_MAX_DAYS = 120;
export const MAX_PR_LINES = 1500;
export const MAX_PR_FILES = 30;
export const PER_REPO_CAP = 4;
/** History the miner clones: early enough for an introducing PR 120 days before the first fix, plus slack for blame. */
export const CLONE_SINCE = '2025-12-01';

/**
 * Why a candidate fix or unit left the funnel. Mining: NOT_FIX (the commit message names no fix), NO_TEST (the fix
 * changes no test in the repository's language), NO_BLAME (no changed or anchor line exists before the fix, e.g. only new
 * files), TOO_OLD (every blamed line is older than 120 days before the fix), NO_PR (the blamed commit maps to no PR),
 * NO_PR_HEAD (refs/pull/N/head could not be fetched), BOT, TOO_BIG, NO_OVERLAP, MOVE_ONLY, DUP_PR (an earlier fix already
 * traced to the same PR). Verification: APPLY_FAIL, BUILD_FAIL, NO_REPRO (the fix's tests pass at the head), FIX_FAILS
 * (they still fail with the fix applied), FLAKY, BASE_FAILS, TIMEOUT, ENV_LEAK, PER_REPO_CAP (the repository already has
 * four verified units), NOT_TRIED (the repository's verification budget ran out first), BUILD_SKIP (the repository's
 * first five attempts all failed to build, so the rest were skipped). Repository level:
 * NO_LICENCE and the selection reasons live in repos.json.
 */
export const DROP_CODES = [
  'NOT_FIX', 'NO_TEST', 'NO_BLAME', 'TOO_OLD', 'NO_PR', 'NO_PR_HEAD', 'BOT', 'TOO_BIG', 'NO_OVERLAP', 'MOVE_ONLY', 'DUP_PR',
  'APPLY_FAIL', 'BUILD_FAIL', 'NO_REPRO', 'FIX_FAILS', 'FLAKY', 'BASE_FAILS', 'TIMEOUT', 'ENV_LEAK', 'PER_REPO_CAP', 'NOT_TRIED', 'BUILD_SKIP', 'NO_LICENCE',
] as const;
export type DropCode = (typeof DROP_CODES)[number];

export type Range = [number, number];

export interface Fix { sha: string; parent: string; pr: number | null; date: string; subject: string; tests: string[]; test_names: string[]; code_files: string[] }

/** One mined bug: the introducing PR, the later fix, and where the bug sits in the PR head. */
export interface Candidate {
  id: string; repo: string; lang: Lang; licence: string;
  pr: number; pr_title: string; merge_commit: string; merged_at: string; head: string; base: string; author: string;
  diff: { lines: number; files: number };
  fix: Fix;
  /** Head lines the fix changed (or its insertion anchors) that the PR added or changed, per head path. */
  location: Array<{ path: string; ranges: Range[] }>;
  stratum: 'modification' | 'insertion';
  blame: { lines: number; to_pr: number; other_prs: number[] };
}

export interface RunResult { kind: 'fail' | 'pass' | 'build' | 'none' | 'timeout'; ids: string[]; exit: number | null }

/** What the verifier adds to a kept candidate. */
export interface Verified {
  test_mode: 'patch' | 'overlay'; fix_mode: 'hunks' | 'fix-tree'; base: 'passes' | 'new-in-pr';
  failure: { ids: string[]; signature: string }; install: string; env: { scanned: number; needles: number; hits: string[]; self: string[] };
  log_sha256: string;
}

export type LedgerLine =
  | { at: string; repo: string; fix: string; stage: 'mined'; candidate: Candidate }
  | { at: string; repo: string; fix: string; stage: 'dropped'; code: DropCode; detail: string; pr?: number }
  | { at: string; repo: string; fix: string; stage: 'verified'; candidate: Candidate; verified: Verified };

/** A JSONL file's records; a last line with no newline that does not parse (an append still being written) is left out. */
export const readJsonl = <T>(f: string): T[] => {
  if (!existsSync(f)) return [];
  const text = readFileSync(f, 'utf8');
  const lines = text.split('\n');
  const partial = !text.endsWith('\n') ? lines.pop()! : '';
  const out = lines.filter(Boolean).map((l) => JSON.parse(l) as T);
  if (partial) { try { out.push(JSON.parse(partial) as T); } catch { /* still being written */ } }
  return out;
};
export const appendJsonl = (f: string, row: unknown) => appendFileSync(f, JSON.stringify(row) + '\n');
export function atomicWrite(file: string, data: string): void {
  const tmp = file + '.' + process.pid + '.tmp';
  writeFileSync(tmp, data);
  renameSync(tmp, file);
}
export const slug = (repo: string) => repo.replace('/', '__');
export const daysBetween = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86_400_000;

/** The new-side line an old-side line lands on through a zero-context diff, or null when a hunk changed it. */
export function mapLine(hs: readonly Hunk[], line: number): number | null {
  let delta = 0;
  for (const h of [...hs].sort((a, b) => a.oldStart - b.oldStart)) {
    const os = h.oldCount === 0 ? h.oldStart + 1 : h.oldStart;
    const ns = h.newCount === 0 ? h.newStart + 1 : h.newStart;
    if (line < os) break;
    if (line < os + h.oldCount) return null;
    delta = ns + h.newCount - (os + h.oldCount);
  }
  return line + delta;
}

/** Sorted, merged ranges covering a set of lines. */
export function toRanges(lines: Iterable<number>): Range[] {
  const s = [...new Set(lines)].sort((a, b) => a - b);
  const out: Range[] = [];
  for (const n of s) {
    const last = out[out.length - 1];
    if (last && n === last[1] + 1) last[1] = n;
    else out.push([n, n]);
  }
  return out;
}

export const inRanges = (rs: readonly Range[], n: number) => rs.some(([a, b]) => n >= a && n <= b);

/** Bot accounts by commit name or email: GitHub App bots and the dependency and CI tools that commit as users. */
export const isBot = (nameOrEmail: string) => /\[bot\]|^(dependabot|renovate|github-actions|pre-commit-ci|mergify|allcontributors|copilot-swe-agent|devin-ai-integration)\b/i.test(nameOrEmail.trim());

/** Commit text that names a fix. */
export const FIX_WORDS = /\b(fix(e[sd])?|fixing|bugs?|bugfix|hotfix|regression|regress(ed|es)?|crash(es|ed)?|panic(s|ked)?|broken|incorrect(ly)?|wrong(ly)?|erroneous|faulty|mistaken(ly)?)\b/i;

/** Seeded order: a stable shuffle by sha256 of seed and key. */
export function seededOrder<T>(items: readonly T[], key: (t: T) => string, seed: string): T[] {
  const h = (s: string) => createHash('sha256').update(seed + ' ' + s).digest('hex');
  return [...items].map((t) => [h(key(t)), t] as const).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map(([, t]) => t);
}
