#!/usr/bin/env bun
// Assembles review-proven-bugs' candidate suite and attrition funnel from the pulled worker ledgers (plan internal-task,
// "Units", steps 6 and 7).
//
//   bun scripts/review-proven-bugs/suite.ts --work <dir> [--band 76,1175]
//
// --band fixes the decoy size band (wave 3 keeps wave 2's band, 76 to 1,175 changed lines) instead of taking it from
// the current bug PRs.
//
// Reads <work>/repos.json and every <work>/shards/*/out/ledger/*.jsonl and repos/*.json, takes the latest ledger line per
// candidate fix, and writes, under <work>/suite/ (never into git: it names units and will be sealed):
// - candidate-suite.json: one entry per verified bug PR (at most PER_REPO_CAP per repository, one per PR), with the
//   repository, PR, base, head, fix commit, failing test ids, failure signature, bug location, stratum, language, the
//   introducing and fix dates and the licence;
// - decoy-candidates.json and decoy-funnel.json: the clean PRs whose full suite passed three times, each marked in or out
//   of the bug PRs' size band (10th to 90th percentile of their changed lines), and the decoy drop counts;
// - funnel.json and funnel.md: the counts at each step and per drop code, by language, with no unit named, so the table
//   can be published with the suite's digest.
// Prints both files' sha256.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { atomicWrite, DROP_CODES, PER_REPO_CAP, readJsonl, type Lang, type LedgerLine } from './common.ts';
import type { DecoyLine } from './decoys.ts';
import type { RepoRow } from './repos.ts';
import { onlyApiMismatch } from './verify.ts';
import { latest } from './worker.ts';

export interface SuiteEntry {
  id: string; repo: string; language: Lang; licence: string; pr: number; pr_title: string; base: string; head: string; merge_commit: string;
  introduced_at: string; fix: { sha: string; pr: number | null; fixed_at: string; test_files: string[]; test_names: string[] };
  test_ids: string[]; failure_signature: string; location: Array<{ path: string; ranges: Array<[number, number]> }>; stratum: 'modification' | 'insertion';
  base_status: 'passes' | 'new-in-pr'; fix_mode: 'hunks' | 'fix-tree'; test_mode: 'patch' | 'overlay';
  /** direct: the fix's own test diff and code hunks applied to the head; fallback: a whole-file overlay or the fix commit's tree stood in. */
  evidence: 'direct' | 'fallback'; install: string; diff: { lines: number; files: number }; log_sha256: string;
}

export function toEntry(l: Extract<LedgerLine, { stage: 'verified' }>): SuiteEntry {
  const c = l.candidate, v = l.verified;
  return {
    id: c.id, repo: c.repo, language: c.lang, licence: c.licence, pr: c.pr, pr_title: c.pr_title, base: c.base, head: c.head, merge_commit: c.merge_commit,
    introduced_at: c.merged_at, fix: { sha: c.fix.sha, pr: c.fix.pr, fixed_at: c.fix.date, test_files: c.fix.tests, test_names: c.fix.test_names },
    test_ids: v.failure.ids, failure_signature: v.failure.signature, location: c.location, stratum: c.stratum,
    base_status: v.base, fix_mode: v.fix_mode, test_mode: v.test_mode, evidence: v.test_mode === 'patch' && v.fix_mode === 'hunks' ? 'direct' : 'fallback', install: v.install, diff: c.diff, log_sha256: v.log_sha256,
  };
}

/** A verified line whose every head run failed only on an API the head lacks, by verify.ts's current rule, drops as BUILD_FAIL. */
export function recheckVerified(l: LedgerLine, log: string | null): LedgerLine {
  if (l.stage !== 'verified' || log === null) return l;
  const heads = log.split('\n----\n').filter((s) => /^head run\d/.test(s));
  if (!heads.length || !heads.every((s) => onlyApiMismatch(l.candidate.lang, s))) return l;
  return { at: l.at, repo: l.repo, fix: l.fix, stage: 'dropped', code: 'BUILD_FAIL', detail: 'on recheck, the head runs failed only on an API the head does not have', pr: l.candidate.pr };
}

/** Verified entries, one per PR and at most PER_REPO_CAP per repository, in ledger order. */
export function suiteEntries(lines: Iterable<LedgerLine>): SuiteEntry[] {
  const out: SuiteEntry[] = [];
  const perRepo = new Map<string, number>();
  const prs = new Set<string>();
  for (const l of lines) {
    if (l.stage !== 'verified') continue;
    const key = l.repo + '#' + l.candidate.pr;
    if (prs.has(key) || (perRepo.get(l.repo) ?? 0) >= PER_REPO_CAP) continue;
    prs.add(key);
    perRepo.set(l.repo, (perRepo.get(l.repo) ?? 0) + 1);
    out.push(toEntry(l));
  }
  return out;
}

/** The 10th to 90th percentile of the verified bug PRs' changed lines: the band decoys are matched to. */
export function sizeBand(lines: readonly number[]): [number, number] | null {
  if (!lines.length) return null;
  const s = [...lines].sort((a, b) => a - b);
  const q = (p: number) => s[Math.min(s.length - 1, Math.max(0, Math.round(p * (s.length - 1))))]!;
  return [q(0.1), q(0.9)];
}

/** Decoys whose full suite passed three times, marked in or out of the bug PRs' size band, at most one per PR. */
export function decoyEntries(lines: Iterable<DecoyLine>, band: [number, number] | null) {
  const seen = new Set<string>();
  const out: Array<Extract<DecoyLine, { stage: 'decoy-verified' }>['decoy'] & { suite: Extract<DecoyLine, { stage: 'decoy-verified' }>['suite']; in_band: boolean }> = [];
  for (const l of lines) {
    if (l.stage !== 'decoy-verified' || seen.has(l.repo + '#' + l.pr)) continue;
    seen.add(l.repo + '#' + l.pr);
    out.push({ ...l.decoy, suite: l.suite, in_band: band !== null && l.decoy.diff.lines >= band[0] && l.decoy.diff.lines <= band[1] });
  }
  return out;
}

export interface Funnel { [lang: string]: Record<string, number> }

/** Counts per language: commits scanned, candidate fixes, each final drop code, mined units and verified units. */
export function funnel(lines: Iterable<LedgerLine>, langOf: (repo: string) => Lang, summaries: ReadonlyArray<{ repo: string; scanned?: number; candidates?: number }>): Funnel {
  const f: Funnel = {};
  const bump = (lang: string, k: string, n = 1) => { f[lang] ??= {}; f[lang][k] = (f[lang][k] ?? 0) + n; };
  for (const s of summaries) for (const lang of [langOf(s.repo), 'all']) { bump(lang, 'repos_mined'); bump(lang, 'commits_since_2026-08-01', s.scanned ?? 0); bump(lang, 'candidate_fixes', s.candidates ?? 0); }
  for (const l of lines) for (const lang of [langOf(l.repo), 'all']) {
    if (l.stage === 'dropped') bump(lang, l.code);
    else if (l.stage === 'verified') bump(lang, 'verified');
    else bump(lang, 'awaiting_verification');
  }
  return f;
}

export function funnelMarkdown(f: Funnel): string {
  const langs = ['go', 'rust', 'python', 'ts', 'all'].filter((l) => f[l]);
  const rows = ['repos_mined', 'commits_since_2026-08-01', 'candidate_fixes', ...DROP_CODES, 'awaiting_verification', 'verified'].filter((k) => langs.some((l) => f[l]![k]));
  return ['| Step or drop code | ' + langs.join(' | ') + ' |', '| --- |' + langs.map(() => ' ---: |').join(''), ...rows.map((k) => '| ' + k + ' | ' + langs.map((l) => String(f[l]![k] ?? 0)).join(' | ') + ' |')].join('\n') + '\n';
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const val = (k: string, d: string) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1]! : d; };
  const work = resolve(val('--work', join(process.env.HOME ?? '.', '.capy/work/review-proven-bugs')));
  const repos = (JSON.parse(readFileSync(join(work, 'repos.json'), 'utf8')) as { selected: RepoRow[] }).selected;
  const langs = new Map(repos.map((r) => [r.repo, r.lang]));
  const lines: LedgerLine[] = [];
  const summaries: Array<{ repo: string; scanned?: number; candidates?: number }> = [];
  const decoyLines: DecoyLine[] = [];
  const shards = join(work, 'shards');
  for (const s of existsSync(shards) ? readdirSync(shards).sort() : []) {
    const out = join(shards, s, 'out');
    for (const f of existsSync(join(out, 'ledger')) ? readdirSync(join(out, 'ledger')).sort() : []) lines.push(...[...latest(readJsonl<LedgerLine>(join(out, 'ledger', f))).values()].map((l) => {
      const log = l.stage === 'verified' ? join(out, 'logs', l.candidate.id.replace(/[^\w.-]+/g, '_') + '.log') : '';
      return recheckVerified(l, log && existsSync(log) ? readFileSync(log, 'utf8') : null);
    }));
    for (const f of existsSync(join(out, 'decoys')) ? readdirSync(join(out, 'decoys')).sort() : []) decoyLines.push(...readJsonl<DecoyLine>(join(out, 'decoys', f)));
    for (const f of existsSync(join(out, 'repos')) ? readdirSync(join(out, 'repos')).filter((x) => x.endsWith('.json')).sort() : []) summaries.push(JSON.parse(readFileSync(join(out, 'repos', f), 'utf8')));
  }
  lines.splice(0, lines.length, ...latest(lines).values());
  const entries = suiteEntries(lines);
  const f = funnel(lines, (r) => langs.get(r) ?? 'ts', summaries);
  mkdirSync(join(work, 'suite'), { recursive: true });
  const text = JSON.stringify({ id: 'review-proven-bugs-candidates', generated_at: new Date().toISOString(), per_repo_cap: PER_REPO_CAP, units: entries }, null, 1) + '\n';
  atomicWrite(join(work, 'suite', 'candidate-suite.json'), text);
  atomicWrite(join(work, 'suite', 'funnel.json'), JSON.stringify(f, null, 1) + '\n');
  atomicWrite(join(work, 'suite', 'funnel.md'), funnelMarkdown(f));
  const fixed = val('--band', '').split(',').filter(Boolean).map(Number);
  const band: [number, number] | null = fixed.length === 2 ? [fixed[0]!, fixed[1]!] : sizeBand(entries.map((e) => e.diff.lines));
  process.stdout.write('bug PRs\' own 10th to 90th percentile band now: ' + JSON.stringify(sizeBand(entries.map((e) => e.diff.lines))) + '\n');
  const decoys = decoyEntries(decoyLines, band);
  const decoyText = JSON.stringify({ id: 'review-proven-bugs-decoy-candidates', generated_at: new Date().toISOString(), size_band_lines: band, lookout_days: 60, units: decoys }, null, 1) + '\n';
  atomicWrite(join(work, 'suite', 'decoy-candidates.json'), decoyText);
  const dcount: Record<string, number> = {};
  for (const l of decoyLines) { const k = l.stage === 'decoy-verified' ? 'clean' : l.code; dcount[k] = (dcount[k] ?? 0) + 1; }
  atomicWrite(join(work, 'suite', 'decoy-funnel.json'), JSON.stringify({ size_band_lines: band, in_band: decoys.filter((d) => d.in_band).length, counts: dcount }, null, 1) + '\n');
  process.stdout.write('decoys: ' + decoys.length + ' passed their full suite, ' + decoys.filter((d) => d.in_band).length + ' in the band ' + JSON.stringify(band) + '\n');
  process.stdout.write('sha256 ' + createHash('sha256').update(decoyText).digest('hex') + '  ' + join(work, 'suite', 'decoy-candidates.json') + '\n');
  const by = (l: Lang) => entries.filter((e) => e.language === l).length;
  process.stdout.write('suite: ' + entries.length + ' verified bug PRs from ' + new Set(entries.map((e) => e.repo)).size + ' repositories (go ' + by('go') + ', rust ' + by('rust') + ', python ' + by('python') + ', ts ' + by('ts') + ')\n');
  process.stdout.write('sha256 ' + createHash('sha256').update(text).digest('hex') + '  ' + join(work, 'suite', 'candidate-suite.json') + '\n');
}
