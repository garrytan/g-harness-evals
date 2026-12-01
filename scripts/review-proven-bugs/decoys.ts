// Clean-PR (decoy) candidates for review-proven-bugs (plan internal-task, "Clean PRs (decoys)"), mined from the same clones
// as the bug units by worker.ts.
//
// A decoy is a PR merged on the default branch between 2026-04-03 (the earliest an introducing PR can merge) and
// DECOY_TO (2026-09-30 in waves 1 and 2; 2026-10-10 from wave 3, so the latest merges have about 51 days of history to
// follow instead of 60), that changes code in the repository's language, is not a bot's, is 76 to 1,175 changed lines
// (from wave 3 the bug PRs' size band from wave 2; 20 to 1,500 before) in at most 30 files, is not a revert, bump, release or chore, and that no candidate fix in the ledger blamed. Its added and
// changed lines are followed forward through every default-branch commit in the 60 days after its merge (git diff -U0
// per commit, mapLine); a commit that changes one of them and whose message names a fix, bug or regression makes it
// unclean (NOT_CLEAN). Linked issue titles are not read (no GitHub API). A clean candidate then has to pass the
// repository's full test suite at its head three times in the verification containers (verify.ts fullSuite).

import { addedRanges, git, hunks, isCodePath, TEST_PATH } from '../review-bugs/git.ts';
import { langOf } from '../review-bugs/repro.ts';
import { daysBetween, isBot, mapLine, MAX_PR_FILES, MAX_PR_LINES, seededOrder, type Lang } from './common.ts';
import type { MainCommit } from './mine.ts';

export const DECOY_FROM = '2026-04-03';
export const DECOY_TO = '2026-10-10';
export const LOOKOUT_DAYS = 60;
export const MIN_DECOY_LINES = 76;
export const MAX_DECOY_LINES = 1175;
export const DECOY_FIX_WORDS = /\b(fix(e[sd])?|fixing|bugs?|bugfix|hotfix|regression|regress(ed|es)?)\b/i;
const DULL_TITLE = /\b(revert|bump|deps?|dependencies|release|chore)\b/i;

export interface Decoy {
  id: string; repo: string; lang: Lang; licence: string; pr: number; pr_title: string; merge_commit: string; merged_at: string;
  head: string; base: string; author: string; diff: { lines: number; files: number };
  lookout: { until: string; commits_touching: number; lines_followed: number };
}
export type DecoyCode = 'NOT_CLEAN' | 'TRACED' | 'BOT' | 'TOO_BIG' | 'TOO_SMALL' | 'NO_CODE' | 'NO_PR_HEAD' | 'DULL' | 'SUITE_FAILS' | 'SUITE_FLAKY' | 'BUILD_FAIL' | 'TIMEOUT' | 'NOT_TRIED';
export type DecoyLine =
  | { at: string; repo: string; pr: number; stage: 'decoy-verified'; decoy: Decoy; suite: { command: string; install: string; runs: string[]; log_sha256: string } }
  | { at: string; repo: string; pr: number; stage: 'decoy-dropped'; code: DecoyCode; detail: string };

/**
 * Follows line sets forward through later commits: for each commit (oldest first) and each file, whether a hunk changes a
 * followed line, then every surviving line's new number. Returns the commits that changed a followed line.
 */
export function followLines(start: ReadonlyMap<string, readonly number[]>, commits: ReadonlyArray<{ sha: string; diffs: ReadonlyMap<string, ReturnType<typeof hunks>> }>): string[] {
  const live = new Map([...start].map(([f, ls]) => [f, [...ls]] as const));
  const touching: string[] = [];
  for (const c of commits) {
    let touched = false;
    for (const [f, ls] of live) {
      const hs = c.diffs.get(f);
      if (!hs?.length) continue;
      const next: number[] = [];
      for (const n of ls) { const m = mapLine(hs, n); if (m === null) touched = true; else next.push(m); }
      live.set(f, next);
    }
    if (touched) touching.push(c.sha);
  }
  return touching;
}

export async function mineDecoys(dir: string, main: ReadonlyMap<string, MainCommit>, repo: { repo: string; lang: Lang; licence: string }, traced: ReadonlySet<number>, seed: string, fetchHead: (pr: number) => Promise<string | null>): Promise<Array<{ decoy: Decoy } | { pr: number; code: DecoyCode; detail: string }>> {
  const commits = [...main.values()];
  const pool = seededOrder(commits.filter((c) => c.pr !== null && Date.parse(c.date) >= Date.parse(DECOY_FROM + 'T00:00:00Z') && Date.parse(c.date) <= Date.parse(DECOY_TO + 'T23:59:59Z')), (c) => c.sha, seed);
  const out: Array<{ decoy: Decoy } | { pr: number; code: DecoyCode; detail: string }> = [];
  for (const m of pool) {
    if (out.filter((o) => 'decoy' in o).length >= 6) break;
    const pr = m.pr!;
    if (traced.has(pr)) { out.push({ pr, code: 'TRACED', detail: 'a candidate fix blamed this PR' }); continue; }
    if (DULL_TITLE.test(m.subject)) { out.push({ pr, code: 'DULL', detail: 'a revert, bump, release or chore' }); continue; }
    const files = git(dir, ['diff', '--no-renames', '--name-only', m.parents[0]!, m.sha]).out.split('\n').filter(Boolean);
    const code = files.filter((p) => isCodePath(p) && langOf(p) === repo.lang && !TEST_PATH.test(p));
    if (!code.length) { out.push({ pr, code: 'NO_CODE', detail: 'changes no ' + repo.lang + ' code' }); continue; }
    const head = await fetchHead(pr) ?? (m.parents.length > 1 ? m.parents[1]! : null);
    if (!head) { out.push({ pr, code: 'NO_PR_HEAD', detail: 'refs/pull/' + pr + '/head could not be fetched' }); continue; }
    const base = git(dir, ['merge-base', head, m.parents[0]!]).out.trim();
    if (!base) { out.push({ pr, code: 'NO_PR_HEAD', detail: 'no merge-base' }); continue; }
    const authors = git(dir, ['log', '--no-merges', '--format=%an%x1f%ae', base + '..' + head]).out.split('\n').filter(Boolean);
    if (authors.length && authors.every((a) => a.split('\x1f').some(isBot))) { out.push({ pr, code: 'BOT', detail: 'a bot\'s PR' }); continue; }
    const stat = git(dir, ['diff', '--shortstat', base, head]).out;
    const lines = Number(/(\d+) insertion/.exec(stat)?.[1] ?? 0) + Number(/(\d+) deletion/.exec(stat)?.[1] ?? 0);
    const nfiles = Number(/(\d+) files? changed/.exec(stat)?.[1] ?? 0);
    if (lines > MAX_PR_LINES || nfiles > MAX_PR_FILES) { out.push({ pr, code: 'TOO_BIG', detail: lines + ' lines in ' + nfiles + ' files' }); continue; }
    if (lines < MIN_DECOY_LINES) { out.push({ pr, code: 'TOO_SMALL', detail: lines + ' lines' }); continue; }
    if (lines > MAX_DECOY_LINES) { out.push({ pr, code: 'TOO_BIG', detail: lines + ' lines, above the bug PRs\' band' }); continue; }
    const start = new Map(code.map((f) => [f, addedRanges(hunks(git(dir, ['diff', '-U0', '--no-ext-diff', m.parents[0]!, m.sha, '--', f]).out)).flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => a + i))] as const));
    const until = new Date(Date.parse(m.date) + LOOKOUT_DAYS * 86_400_000).toISOString();
    const later = commits.filter((c) => Date.parse(c.date) > Date.parse(m.date) && daysBetween(m.date, c.date) <= LOOKOUT_DAYS);
    const touchingFiles = new Set(git(dir, ['log', '--first-parent', '--format=%H', m.sha + '..' + (later[later.length - 1]?.sha ?? m.sha), '--', ...code]).out.split('\n').filter(Boolean));
    const steps = later.filter((c) => touchingFiles.has(c.sha)).map((c) => ({ sha: c.sha, diffs: new Map(code.map((f) => [f, hunks(git(dir, ['diff', '-U0', '--no-ext-diff', c.parents[0]!, c.sha, '--', f]).out)] as const)) }));
    const touching = followLines(start, steps);
    const fixes = touching.filter((s) => { const c = main.get(s)!; return DECOY_FIX_WORDS.test(c.subject + '\n' + c.body); });
    if (fixes.length) { out.push({ pr, code: 'NOT_CLEAN', detail: fixes.length + ' later fix commits changed its lines within ' + LOOKOUT_DAYS + ' days' }); continue; }
    out.push({ decoy: {
      id: repo.repo + '#' + pr + ':decoy', repo: repo.repo, lang: repo.lang, licence: repo.licence, pr, pr_title: m.subject.replace(/\s*\(#\d+\)\s*$/, '').replace(/^Merge pull request #\d+ from \S+\s*/, ''),
      merge_commit: m.sha, merged_at: m.date, head, base, author: (authors[0] ?? m.author).split('\x1f')[0]!, diff: { lines, files: nfiles },
      lookout: { until, commits_touching: touching.length, lines_followed: [...start.values()].reduce((a, l) => a + l.length, 0) },
    } });
  }
  return out;
}
