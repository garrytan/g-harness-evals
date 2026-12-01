#!/usr/bin/env bun
// The per-VM worker for review-proven-bugs: for each repository in its shard, clone the default branch since
// CLONE_SINCE, mine its candidate fixes (mine.ts), then verify the mined candidates in a seeded order (verify.ts) until
// the repository has PER_REPO_CAP verified units, a verification budget (attempts and hours) runs out, or the candidates
// do; then mine its clean-PR candidates (decoys.ts) and run the full test suite on up to --decoy-attempts of them until
// --decoys pass. Runs on a Ubicloud VM that holds no keys; every repository's own code runs only inside verify.ts's containers.
//
//   bun scripts/review-proven-bugs/worker.ts --repos <shard.json> --root <dir> [--parallel 4] [--attempts 40]
//       [--repo-hours 3] [--decoys 1] [--decoy-attempts 3] [--seed review-proven-bugs-2026-12] [--requeue BUILD_FAIL,NOT_TRIED]
//
// --requeue verifies again the candidates whose latest ledger line is a drop with one of the named codes (after a
// verifier fix), from a ledger the controller seeded: it skips mining and decoys, and those drops do not count against
// the attempt budget.
//
// Everything the controller pulls is under <root>/out: ledger/<owner>__<repo>.jsonl (one line per candidate fix and one
// per verification outcome, resumable: a rerun skips what the ledger already has), repos/<slug>.json (mining counts and
// timings), decoys/<slug>.jsonl (the decoy outcomes), logs/ (the run logs of verified units and the tails of the rest)
// and WORKER-DONE when every repository is finished.

import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { gitAsync } from '../review-bugs/git.ts';
import { appendJsonl, atomicWrite, CLONE_SINCE, PER_REPO_CAP, readJsonl, seededOrder, slug, type Candidate, type LedgerLine } from './common.ts';
import { mineDecoys, type DecoyLine } from './decoys.ts';
import { fetchPr, mainCommits, mineRepo } from './mine.ts';
import type { RepoRow } from './repos.ts';
import { verifyCandidate, verifyDecoy } from './verify.ts';

/** A repository's build cache is cleared between candidates once it passes this (astral-sh/uv filled a 320 GB disk). */
const CACHE_CAP_BYTES = 40e9;
const VERIFY_CODES = new Set(['APPLY_FAIL', 'BUILD_FAIL', 'NO_REPRO', 'FIX_FAILS', 'FLAKY', 'BASE_FAILS', 'TIMEOUT', 'ENV_LEAK']);

/** The latest ledger line per fix. */
export function latest(lines: readonly LedgerLine[]): Map<string, LedgerLine> {
  const m = new Map<string, LedgerLine>();
  for (const l of lines) m.set(l.fix, l);
  return m;
}

/**
 * What to do next with each mined candidate, given the repository's verified count, budget, already verified PRs and the
 * codes of its verification attempts so far. A repository whose first SKIP_AFTER attempts all failed to build is skipped;
 * one with a verified unit gets twice the attempts (its time budget doubles in doRepo).
 */
export const SKIP_AFTER = 5;
export function nextAction(c: Candidate, state: { verified: number; prs: ReadonlySet<number>; attempts: number; maxAttempts: number; outOfTime: boolean; outcomes?: readonly string[] }): 'verify' | 'PER_REPO_CAP' | 'DUP_PR' | 'NOT_TRIED' | 'BUILD_SKIP' {
  if (state.verified >= PER_REPO_CAP) return 'PER_REPO_CAP';
  if (state.prs.has(c.pr)) return 'DUP_PR';
  const first = (state.outcomes ?? []).slice(0, SKIP_AFTER);
  if (!state.verified && first.length === SKIP_AFTER && first.every((x) => x === 'BUILD_FAIL')) return 'BUILD_SKIP';
  if (state.attempts >= state.maxAttempts * (state.verified ? 2 : 1) || state.outOfTime) return 'NOT_TRIED';
  return 'verify';
}

/** Mines the repository's clean-PR candidates and runs the full suite on them until want pass or attempts run out. */
async function doDecoys(r: RepoRow, clone: string, ledger: string, o: { root: string; out: string; seed: string; cpus: number; memory: string; decoys: number; decoyAttempts: number }, log: (l: string) => void): Promise<void> {
  const file = join(o.out, 'decoys', slug(r.repo) + '.jsonl');
  if (existsSync(file)) return;
  mkdirSync(join(o.out, 'decoys'), { recursive: true });
  const traced = new Set(readJsonl<LedgerLine>(ledger).flatMap((l) => (l.stage === 'dropped' ? (l.pr ? [l.pr] : []) : [l.candidate.pr])));
  const fetchHead = async (pr: number) => {
    await fetchPr(clone, pr);
    const h = spawnSync('git', ['-C', clone, 'rev-parse', '--verify', '--quiet', 'refs/pr/' + pr + '^{commit}'], { encoding: 'utf8' });
    return h.status === 0 ? h.stdout.trim() : null;
  };
  const mined = await mineDecoys(clone, mainCommits(clone, CLONE_SINCE), r, traced, o.seed, fetchHead);
  const lines: DecoyLine[] = [];
  let kept = 0, tries = 0;
  for (const m of mined) {
    const at = new Date().toISOString();
    if (!('decoy' in m)) { lines.push({ at, repo: r.repo, pr: m.pr, stage: 'decoy-dropped', code: m.code, detail: m.detail }); continue; }
    if (kept >= o.decoys || tries >= o.decoyAttempts) { lines.push({ at, repo: r.repo, pr: m.decoy.pr, stage: 'decoy-dropped', code: 'NOT_TRIED', detail: 'the repository\'s decoy budget ran out' }); continue; }
    tries += 1;
    const v = await verifyDecoy({ clone, root: o.root, cpus: o.cpus, memory: o.memory, log }, m.decoy);
    const done = new Date().toISOString();
    if ('ok' in v) { kept += 1; lines.push({ at: done, repo: r.repo, pr: m.decoy.pr, stage: 'decoy-verified', decoy: m.decoy, suite: { command: v.command, install: v.install, runs: v.runs, log_sha256: v.log_sha256 } }); }
    else lines.push({ at: done, repo: r.repo, pr: m.decoy.pr, stage: 'decoy-dropped', code: v.code, detail: v.detail });
    log('decoy #' + m.decoy.pr + ' ' + ('ok' in v ? 'CLEAN' : v.code + ' ' + v.detail));
    const id = m.decoy.id.replace(/[^\w.-]+/g, '_');
    if (existsSync(join(o.root, 'logs', id + '.log'))) { mkdirSync(join(o.out, 'logs'), { recursive: true }); writeFileSync(join(o.out, 'logs', id + '.tail.log'), readFileSync(join(o.root, 'logs', id + '.log'), 'utf8').slice(-30_000)); }
  }
  atomicWrite(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
}

async function doRepo(r: RepoRow, o: { root: string; out: string; attempts: number; hours: number; seed: string; cpus: number; memory: string; decoys: number; decoyAttempts: number; requeue: ReadonlySet<string> }): Promise<void> {
  const s = slug(r.repo);
  const ledger = join(o.out, 'ledger', s + '.jsonl');
  const summary = join(o.out, 'repos', s + '.json');
  const log = (l: string) => process.stderr.write(new Date().toISOString() + ' ' + r.repo + ': ' + l + '\n');
  const clone = join(o.root, 'clones', s);
  const t0 = Date.now();
  const cloneRepo = async (): Promise<string | null> => {
    if (existsSync(join(clone, '.git'))) return null;
    let c = { code: 1, out: '', err: '' };
    for (let i = 0; i < 4 && c.code !== 0; i++) {
      if (i) await new Promise((res) => setTimeout(res, 60_000 * i));
      rmSync(clone, { recursive: true, force: true });
      c = await gitAsync(join(o.root, 'clones'), ['-c', 'http.version=HTTP/1.1', 'clone', '-q', '--shallow-since=' + CLONE_SINCE, '--single-branch', '--no-tags', 'https://github.com/' + r.repo + '.git', s], 3_600_000);
    }
    return c.code === 0 ? null : 'clone failed: ' + c.err.trim().split('\n').pop();
  };
  if (!existsSync(summary) && !(o.requeue.size && existsSync(ledger))) {
    const failed = await cloneRepo();
    if (failed) { atomicWrite(summary, JSON.stringify({ repo: r.repo, error: failed }) + '\n'); return; }
    const m = await mineRepo(clone, r, ledger, CLONE_SINCE);
    atomicWrite(summary, JSON.stringify({ repo: r.repo, lang: r.lang, ...m, mine_seconds: Math.round((Date.now() - t0) / 1000) }) + '\n');
    log('mined ' + m.candidates + ' candidate fixes from ' + m.scanned + ' commits');
  }
  const lines = readJsonl<LedgerLine>(ledger);
  const minedOf = new Map(lines.flatMap((l) => (l.stage === 'mined' ? [[l.fix, l.candidate] as const] : [])));
  const all = [...latest(lines).values()];
  const again = all.flatMap((l) => (l.stage === 'dropped' && o.requeue.has(l.code) && minedOf.has(l.fix) ? [minedOf.get(l.fix)!] : []));
  const verified = all.filter((l) => l.stage === 'verified') as Array<Extract<LedgerLine, { stage: 'verified' }>>;
  const prs = new Set(verified.map((l) => l.candidate.pr));
  let attempts = all.filter((l) => l.stage === 'verified' || (l.stage === 'dropped' && VERIFY_CODES.has(l.code) && !o.requeue.has(l.code))).length;
  let count = verified.length;
  const outcomes = lines.flatMap((l) => (l.stage === 'verified' ? ['VERIFIED'] : l.stage === 'dropped' && VERIFY_CODES.has(l.code) && !o.requeue.has(l.code) ? [l.code] : []));
  const pending = seededOrder([...all.filter((l): l is Extract<LedgerLine, { stage: 'mined' }> => l.stage === 'mined').map((l) => l.candidate), ...again], (c) => c.id, o.seed);
  if (pending.length && count < PER_REPO_CAP) {
    const failed = await cloneRepo();
    if (failed) { log(failed); return; }
  }
  const t1 = Date.now();
  for (const c of pending) {
    const a = nextAction(c, { verified: count, prs, attempts, maxAttempts: o.attempts, outOfTime: Date.now() - t1 > o.hours * (count ? 2 : 1) * 3_600_000, outcomes });
    const at = new Date().toISOString();
    if (a !== 'verify') { appendJsonl(ledger, { at, repo: r.repo, fix: c.fix.sha, stage: 'dropped', code: a, detail: a === 'DUP_PR' ? 'PR #' + c.pr + ' already has a verified unit' : a === 'PER_REPO_CAP' ? 'the repository already has ' + PER_REPO_CAP + ' verified units' : a === 'BUILD_SKIP' ? 'the repository\'s first ' + SKIP_AFTER + ' attempts all failed to build' : 'the repository\'s verification budget ran out', pr: c.pr } satisfies LedgerLine); continue; }
    attempts += 1;
    const t = Date.now();
    await fetchPr(clone, c.pr);
    const v = await verifyCandidate({ clone, root: o.root, cpus: o.cpus, memory: o.memory, log }, c);
    const done = new Date().toISOString();
    if ('verified' in v) {
      appendJsonl(ledger, { at: done, repo: r.repo, fix: c.fix.sha, stage: 'verified', candidate: c, verified: v.verified } satisfies LedgerLine);
      outcomes.push('VERIFIED');
      count += 1;
      prs.add(c.pr);
    } else {
      appendJsonl(ledger, { at: done, repo: r.repo, fix: c.fix.sha, stage: 'dropped', code: v.code, detail: v.detail, pr: c.pr } satisfies LedgerLine);
      outcomes.push(v.code);
    }
    const cacheDir = join(o.root, 'cache', s);
    const du = spawnSync('sudo', ['du', '-sb', cacheDir], { encoding: 'utf8' });
    if (Number(du.stdout.split('\t')[0] ?? 0) > CACHE_CAP_BYTES) { spawnSync('sudo', ['rm', '-rf', cacheDir]); log('cache over ' + CACHE_CAP_BYTES / 1e9 + ' GB, cleared'); }
    const id = c.id.replace(/[^\w.-]+/g, '_');
    if (existsSync(join(o.root, 'logs', id + '.log'))) {
      mkdirSync(join(o.out, 'logs'), { recursive: true });
      if ('verified' in v) cpSync(join(o.root, 'logs', id + '.log'), join(o.out, 'logs', id + '.log'));
      else writeFileSync(join(o.out, 'logs', id + '.tail.log'), readFileSync(join(o.root, 'logs', id + '.log'), 'utf8').slice(-30_000));
    }
    log(c.id + ' ' + ('verified' in v ? 'VERIFIED' : v.code + ' ' + v.detail) + ' (' + Math.round((Date.now() - t) / 1000) + ' s)');
  }
  if (!o.requeue.size) await doDecoys(r, clone, ledger, o, log);
  spawnSync('sudo', ['rm', '-rf', clone, join(o.root, 'cache', s)]);
  writeFileSync(join(o.out, 'repos', s + '.done'), new Date().toISOString() + '\n');
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const val = (k: string, d: string) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1]! : d; };
  const root = resolve(val('--root', join(process.env.HOME ?? '.', 'rpb')));
  const out = join(root, 'out');
  for (const d of ['clones', 'cache', 'logs', 'out/ledger', 'out/repos']) mkdirSync(join(root, d), { recursive: true });
  const repos = (JSON.parse(readFileSync(val('--repos', ''), 'utf8')) as RepoRow[]).filter((r) => !existsSync(join(out, 'repos', slug(r.repo) + '.done')));
  const o = { root, out, attempts: Number(val('--attempts', '40')), hours: Number(val('--repo-hours', '3')), seed: val('--seed', 'review-proven-bugs-2026-12'), cpus: Number(val('--cpus', '4')), memory: val('--memory', '14g'), decoys: Number(val('--decoys', '1')), decoyAttempts: Number(val('--decoy-attempts', '3')), requeue: new Set(val('--requeue', '').split(',').filter(Boolean)) };
  const parallel = Number(val('--parallel', '4'));
  let next = 0;
  await Promise.all(Array.from({ length: parallel }, async () => {
    while (next < repos.length) {
      const r = repos[next++]!;
      try { await doRepo(r, o); } catch (e) { process.stderr.write(r.repo + ': worker error ' + (e as Error).stack + '\n'); atomicWrite(join(out, 'repos', slug(r.repo) + '.error'), String((e as Error).stack) + '\n'); }
    }
  }));
  writeFileSync(join(out, 'WORKER-DONE'), new Date().toISOString() + '\n');
}
