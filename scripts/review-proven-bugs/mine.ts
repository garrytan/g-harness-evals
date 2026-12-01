#!/usr/bin/env bun
// The bug-unit miner for review-proven-bugs (plan internal-task, "Units", steps 2, 4 and 5). Runs per repository, on a
// Ubicloud VM beside the verifier (worker.ts), from a full clone of the default branch since CLONE_SINCE.
//
//   bun scripts/review-proven-bugs/mine.ts --clone <dir> --repo <owner/name> --lang <go|rust|python|ts> --licence <spdx>
//       --ledger <file>
//
// Candidate fixes: first-parent commits on the default branch committed (merged) on or after 2026-08-01 that change
// non-test code in one of the four languages and add or change a test file. Each is mapped to its PR from its subject
// (squash "(#N)", "Merge pull request #N", bors), with no GitHub API call.
//
// Introducing PR: git blame -w -M -C --first-parent at the fix's parent, on the old-side lines the fix changed or
// deleted, plus, for each pure insertion, the two lines around the insertion point (the insertion anchor). With
// --first-parent each blamed commit is a merge or squash commit on the default branch, so its subject names the PR.
// The PR that owns the most changed lines (then anchor lines, then the newest) among those merged at most 120 days
// before the fix is kept; it must not be a bot's (the most common author of its commits), and its diff (merge-base to
// refs/pull/N/head) must be at most 1,500 changed lines and 30 files.
//
// Bug location: the blamed lines carried from the blamed commit to the PR head through git diff -U0, intersected with
// the lines the PR added or changed; at least one line must overlap and carry code (not only blanks or punctuation),
// and not every overlapping line may be a line the PR itself removed elsewhere (a move). The stratum is modification
// when a changed line overlaps, else insertion. Every candidate gets one ledger line, mined or dropped with its code.

import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { addedRanges, git, gitAsync, hunks, isCodePath, TEST_PATH, type Hunk } from '../review-bugs/git.ts';
import { addedTestNames, langOf } from '../review-bugs/repro.ts';
import {
  appendJsonl, daysBetween, FIX_FROM, FIX_WORDS, INTRO_MAX_DAYS, inRanges, isBot, mapLine, MAX_PR_FILES, MAX_PR_LINES, readJsonl,
  toRanges, type Candidate, type DropCode, type Lang, type LedgerLine,
} from './common.ts';

export interface MainCommit { sha: string; parents: string[]; date: string; subject: string; body: string; author: string; email: string; pr: number | null }

/** The PR a default-branch subject names: a squash suffix, a GitHub merge, or a bors merge. */
export function prOfSubject(subject: string): number | null {
  const n = /\(#(\d+)\)\s*$/.exec(subject)?.[1] ?? /^Merge pull request #(\d+)\b/.exec(subject)?.[1] ?? /^(?:Auto|Rollup) merge of (?:[\w.-]+\/[\w.-]+)?#(\d+)\b/.exec(subject)?.[1] ?? /^Merge #(\d+)\b/.exec(subject)?.[1];
  return n ? Number(n) : null;
}

/** First-parent commits of the default branch since a date, by sha, oldest first. */
export function mainCommits(dir: string, since: string): Map<string, MainCommit> {
  const r = git(dir, ['log', '--first-parent', '--reverse', 'HEAD', '--since=' + since, '--format=%H%x1f%P%x1f%cI%x1f%an%x1f%ae%x1f%s%x1f%b%x1e']);
  const m = new Map<string, MainCommit>();
  for (const rec of r.out.split('\x1e')) {
    const t = rec.replace(/^\n/, '');
    if (!t) continue;
    const [sha, parents, date, author, email, subject, body] = t.split('\x1f') as string[];
    m.set(sha!, { sha: sha!, parents: parents!.split(' ').filter(Boolean), date: date!, subject: subject!, body: (body ?? '').trim(), author: author!, email: email!, pr: prOfSubject(subject!) });
  }
  return m;
}

/** Test material a fix's test patch carries: test files, snapshots and fixtures. */
export const isTestMaterial = (p: string) => TEST_PATH.test(p) || /(^|\/)__snapshots__\/|\.snap$|(^|\/)(fixtures?|testdata|__fixtures__)\//.test(p);

/** Names of the test functions or cases enclosing the given new-side lines of a test file. */
export function enclosingTests(lang: Lang, text: string, lines: readonly number[]): string[] {
  const src = text.split('\n');
  const re: Record<Lang, RegExp> = {
    go: /^func (Test\w+)\s*\(/,
    rust: /^\s*(?:pub\s+)?(?:async\s+)?fn (\w+)\s*\(/,
    python: /^\s*(?:async\s+)?def (test\w*)\s*\(/,
    ts: /^\s*(?:it|test)(?:\.\w+)?\(\s*(['"\x60])(.+?)\1/,
  };
  const out = new Set<string>();
  for (const n of lines) {
    for (let i = Math.min(n, src.length) - 1; i >= 0; i--) {
      const m = re[lang].exec(src[i]!);
      if (m) { out.add(lang === 'ts' ? m[2]! : m[1]!); break; }
      if (lang === 'go' && /^func /.test(src[i]!)) break;
      if (lang === 'python' && /^(def|class) /.test(src[i]!) && !/^class /.test(src[i]!)) break;
    }
  }
  return [...out];
}

export interface BlamedLine { kind: 'mod' | 'anchor'; line: number; sha: string; origLine: number; origPath: string; boundary: boolean }

/** Parses git blame --line-porcelain output into one record per line. */
export function parseBlame(out: string): Array<{ sha: string; origLine: number; finalLine: number; origPath: string; boundary: boolean }> {
  const rows: Array<{ sha: string; origLine: number; finalLine: number; origPath: string; boundary: boolean }> = [];
  let cur: { sha: string; origLine: number; finalLine: number; origPath: string; boundary: boolean } | null = null;
  for (const l of out.split('\n')) {
    const h = /^([0-9a-f]{40}) (\d+) (\d+)/.exec(l);
    if (h && !cur) { cur = { sha: h[1]!, origLine: Number(h[2]), finalLine: Number(h[3]), origPath: '', boundary: false }; continue; }
    if (!cur) continue;
    if (l === 'boundary') cur.boundary = true;
    else if (l.startsWith('filename ')) cur.origPath = l.slice(9);
    else if (l.startsWith('\t')) { rows.push(cur); cur = null; }
  }
  return rows;
}

/** Old-side lines a file's fix hunks change, and the insertion anchors of its pure insertions, clipped to the file. */
export function fixTargets(hs: readonly Hunk[], oldLength: number): { mod: number[]; anchor: number[] } {
  const mod = new Set<number>(), anchor = new Set<number>();
  for (const h of hs) {
    if (h.oldCount > 0) for (let i = 0; i < h.oldCount; i++) mod.add(h.oldStart + i);
    else for (const a of [h.oldStart, h.oldStart + 1]) if (a >= 1 && a <= oldLength) anchor.add(a);
  }
  for (const m of mod) anchor.delete(m);
  return { mod: [...mod].sort((a, b) => a - b), anchor: [...anchor].sort((a, b) => a - b) };
}

/** The PR to blame: most changed lines, then anchor lines, then the newest merge. */
export function pickPr(groups: ReadonlyMap<number, { mod: number; anchor: number; date: string }>): number | null {
  let best: [number, { mod: number; anchor: number; date: string }] | null = null;
  for (const [pr, g] of groups) {
    if (!best || g.mod > best[1].mod || (g.mod === best[1].mod && (g.anchor > best[1].anchor || (g.anchor === best[1].anchor && g.date > best[1].date)))) best = [pr, g];
  }
  return best ? best[0] : null;
}

/** Whether an overlapping line is code at all, not a blank, a bracket or a lone keyword. */
export const isTrivialLine = (s: string) => !/[A-Za-z0-9_]/.test(s.replace(/^\s*(\}|\)|\]|end|else|fi|done|pass|return|break|continue)\s*[;,)]*\s*$/, ''));

const LINES_CAP = 400;

/** Fetches refs/pull/<pr>/head into refs/pr/<pr> unless present, retrying over HTTP/1.1 (GitHub resets some HTTP/2 fetches under load). */
export async function fetchPr(dir: string, pr: number): Promise<void> {
  const ref = 'refs/pr/' + pr;
  if (git(dir, ['remote', 'get-url', 'origin']).code !== 0) return;
  for (let i = 0; i < 4 && git(dir, ['rev-parse', '--verify', '--quiet', ref]).code !== 0; i++) {
    if (i) await new Promise((r) => setTimeout(r, 20_000 * i));
    await gitAsync(dir, ['-c', 'http.version=HTTP/1.1', 'fetch', '-q', '--no-tags', 'origin', '+refs/pull/' + pr + '/head:' + ref], 900_000);
  }
}

type Outcome = { candidate: Candidate } | { code: DropCode; detail: string; pr?: number };

export async function traceFix(dir: string, main: ReadonlyMap<string, MainCommit>, repo: { repo: string; lang: Lang; licence: string }, fix: MainCommit): Promise<Outcome | null> {
  const parent = fix.parents[0]!;
  const files = git(dir, ['diff', '--no-renames', '--name-only', parent, fix.sha]).out.split('\n').filter(Boolean);
  const code = files.filter((p) => isCodePath(p) && langOf(p) !== null && !isTestMaterial(p));
  if (!code.length || !files.some((p) => TEST_PATH.test(p))) return null;
  if (!FIX_WORDS.test(fix.subject + '\n' + fix.body)) return { code: 'NOT_FIX', detail: 'the commit message names no fix' };
  const tests = files.filter((p) => TEST_PATH.test(p) && langOf(p) === repo.lang && git(dir, ['cat-file', '-e', fix.sha + ':' + p]).code === 0);
  if (!tests.length) return { code: 'NO_TEST', detail: 'the fix changes no ' + repo.lang + ' test file that exists after it' };

  const blamed: BlamedLine[] = [];
  for (const f of code) {
    const old = git(dir, ['show', parent + ':' + f]);
    if (old.code !== 0) continue;
    const t = fixTargets(hunks(git(dir, ['diff', '-U0', '--no-ext-diff', parent, fix.sha, '--', f]).out), old.out.split('\n').length - (old.out.endsWith('\n') ? 1 : 0));
    const kinds = new Map<number, 'mod' | 'anchor'>([...t.anchor.map((n) => [n, 'anchor'] as const), ...t.mod.map((n) => [n, 'mod'] as const)]);
    const want = [...kinds.keys()].sort((a, b) => a - b).slice(0, LINES_CAP);
    if (!want.length) continue;
    const ranges = toRanges(want).flatMap(([a, b]) => ['-L', a + ',' + b]);
    const b = await gitAsync(dir, ['blame', '--line-porcelain', '-w', '-M', '-C', '--first-parent', ...ranges, parent, '--', f], 900_000);
    if (b.code !== 0) continue;
    for (const row of parseBlame(b.out)) blamed.push({ kind: kinds.get(row.finalLine) ?? 'mod', line: row.finalLine, sha: row.sha, origLine: row.origLine, origPath: row.origPath || f, boundary: row.boundary });
  }
  if (!blamed.length) return { code: 'NO_BLAME', detail: 'no changed or anchor line of the fix exists before it' };

  const groups = new Map<number, { mod: number; anchor: number; date: string }>();
  let noPr = 0, recent = 0;
  for (const l of blamed) {
    const c = main.get(l.sha);
    if (l.boundary || !c) continue;
    const age = daysBetween(c.date, fix.date);
    if (age < 0 || age > INTRO_MAX_DAYS) continue;
    recent += 1;
    if (c.pr === null) { noPr += 1; continue; }
    const g = groups.get(c.pr) ?? { mod: 0, anchor: 0, date: c.date };
    g[l.kind] += 1;
    groups.set(c.pr, g);
  }
  const pr = pickPr(groups);
  if (pr === null) return recent && noPr ? { code: 'NO_PR', detail: noPr + ' recent blamed lines map to no PR (direct push or rebase merge)' } : { code: 'TOO_OLD', detail: 'every blamed line is older than ' + INTRO_MAX_DAYS + ' days before the fix' };
  const mine = blamed.filter((l) => main.get(l.sha)?.pr === pr && !l.boundary);
  const merge = main.get(mine[0]!.sha)!;

  let head = merge.parents.length > 1 ? merge.parents[1]! : null;
  const ref = 'refs/pr/' + pr;
  await fetchPr(dir, pr);
  const fetched = git(dir, ['rev-parse', '--verify', '--quiet', ref + '^{commit}']);
  if (fetched.code === 0) head = fetched.out.trim();
  if (!head) return { code: 'NO_PR_HEAD', detail: 'refs/pull/' + pr + '/head could not be fetched', pr };
  const base = git(dir, ['merge-base', head, merge.parents[0]!]).out.trim();
  if (!base) return { code: 'NO_PR_HEAD', detail: 'the PR head shares no merge-base with the default branch', pr };

  const authors = git(dir, ['log', '--no-merges', '--format=%an%x1f%ae', base + '..' + head]).out.split('\n').filter(Boolean);
  const counts = new Map<string, number>();
  for (const a of authors) counts.set(a, (counts.get(a) ?? 0) + 1);
  const author = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? merge.author + '\x1f' + merge.email;
  if (author.split('\x1f').some(isBot)) return { code: 'BOT', detail: 'the PR\'s commits are a bot\'s (' + author.split('\x1f')[0] + ')', pr };
  const stat = git(dir, ['diff', '--shortstat', base, head]).out;
  const lines = Number(/(\d+) insertion/.exec(stat)?.[1] ?? 0) + Number(/(\d+) deletion/.exec(stat)?.[1] ?? 0);
  const nfiles = Number(/(\d+) files? changed/.exec(stat)?.[1] ?? 0);
  if (lines > MAX_PR_LINES || nfiles > MAX_PR_FILES) return { code: 'TOO_BIG', detail: lines + ' changed lines in ' + nfiles + ' files', pr };

  const location: Candidate['location'] = [];
  let modOverlap = false;
  const contents: string[] = [];
  const byPath = new Map<string, BlamedLine[]>();
  for (const l of mine) byPath.set(l.origPath, [...(byPath.get(l.origPath) ?? []), l]);
  for (const [path, ls] of byPath) {
    if (git(dir, ['cat-file', '-e', head + ':' + path]).code !== 0) continue;
    const toHead = hunks(git(dir, ['diff', '-U0', '--no-ext-diff', '--no-renames', merge.sha, head, '--', path]).out);
    const prAdded = addedRanges(hunks(git(dir, ['diff', '-U0', '--no-ext-diff', '--no-renames', base, head, '--', path]).out));
    const headText = git(dir, ['show', head + ':' + path]).out.split('\n');
    const hit = new Set<number>();
    for (const l of ls) {
      const n = mapLine(toHead, l.origLine);
      if (n === null || !inRanges(prAdded, n)) continue;
      hit.add(n);
      if (l.kind === 'mod') modOverlap = true;
    }
    if (!hit.size) continue;
    location.push({ path, ranges: toRanges(hit) });
    for (const n of hit) contents.push(headText[n - 1] ?? '');
  }
  if (!location.length) return { code: 'NO_OVERLAP', detail: 'no blamed line lands on a line the PR added or changed', pr };
  if (contents.every(isTrivialLine)) return { code: 'NO_OVERLAP', detail: 'only blank or punctuation lines overlap', pr };
  const removed = new Set(git(dir, ['diff', '-U0', '--no-ext-diff', base, head]).out.split('\n').filter((l) => l.startsWith('-') && !l.startsWith('---')).map((l) => l.slice(1).trim()));
  if (contents.filter((s) => !isTrivialLine(s)).every((s) => removed.has(s.trim()))) return { code: 'MOVE_ONLY', detail: 'every overlapping line is one the PR removed elsewhere (a move)', pr };

  const names = new Set(addedTestNames(repo.lang, git(dir, ['diff', '--no-ext-diff', parent, fix.sha, '--', ...tests]).out));
  for (const t of tests) {
    const newLines = addedRanges(hunks(git(dir, ['diff', '-U0', '--no-ext-diff', parent, fix.sha, '--', t]).out)).flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => a + i));
    for (const n of enclosingTests(repo.lang, git(dir, ['show', fix.sha + ':' + t]).out, newLines)) names.add(n);
  }
  const others = [...groups.keys()].filter((n) => n !== pr).sort((a, b) => a - b);
  return {
    candidate: {
      id: repo.repo + '#' + pr + ':' + fix.sha.slice(0, 12), repo: repo.repo, lang: repo.lang, licence: repo.licence,
      pr, pr_title: merge.subject.replace(/\s*\(#\d+\)\s*$/, '').replace(/^Merge pull request #\d+ from \S+\s*/, ''), merge_commit: merge.sha, merged_at: merge.date,
      head, base, author: author.split('\x1f')[0]!, diff: { lines, files: nfiles },
      fix: { sha: fix.sha, parent, pr: fix.pr, date: fix.date, subject: fix.subject, tests, test_names: [...names].slice(0, 30), code_files: code },
      location, stratum: modOverlap ? 'modification' : 'insertion', blame: { lines: blamed.length, to_pr: mine.length, other_prs: others },
    },
  };
}

/** Mines every candidate fix of one repository not already in the ledger; returns how many commits and candidates it saw. */
export async function mineRepo(dir: string, repo: { repo: string; lang: Lang; licence: string }, ledger: string, since: string): Promise<{ scanned: number; candidates: number }> {
  mkdirSync(dirname(ledger), { recursive: true });
  const done = new Set(readJsonl<LedgerLine>(ledger).map((l) => l.fix));
  const main = mainCommits(dir, since);
  let scanned = 0, candidates = 0;
  for (const c of main.values()) {
    if (Date.parse(c.date) < Date.parse(FIX_FROM + 'T00:00:00Z') || c.parents.length === 0) continue;
    scanned += 1;
    if (done.has(c.sha)) { candidates += 1; continue; }
    const o = await traceFix(dir, main, repo, c);
    if (!o) continue;
    candidates += 1;
    const at = new Date().toISOString();
    if ('candidate' in o) appendJsonl(ledger, { at, repo: repo.repo, fix: c.sha, stage: 'mined', candidate: o.candidate } satisfies LedgerLine);
    else appendJsonl(ledger, { at, repo: repo.repo, fix: c.sha, stage: 'dropped', code: o.code, detail: o.detail, ...(o.pr ? { pr: o.pr } : {}) } satisfies LedgerLine);
  }
  return { scanned, candidates };
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const val = (k: string) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1]! : ''; };
  const r = await mineRepo(val('--clone'), { repo: val('--repo'), lang: val('--lang') as Lang, licence: val('--licence') }, val('--ledger'), val('--since') || '2025-12-01');
  process.stderr.write('mine: ' + val('--repo') + ' ' + r.scanned + ' commits since ' + FIX_FROM + ', ' + r.candidates + ' candidate fixes\n');
}
