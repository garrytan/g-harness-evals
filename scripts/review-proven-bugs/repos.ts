#!/usr/bin/env bun
// Repository selection for review-proven-bugs (plan internal-task, "Units", step 1).
//
//   bun scripts/review-proven-bugs/repos.ts --work <dir> [--per-lang 40] [--counts go=145,python=145,ts=90,rust=85] [--seed review-proven-bugs-2026-12]
//
// --counts sets a share per language instead of --per-lang. The draw is in a seeded order, so a larger share keeps every
// repository a smaller one selected and adds the next ones (a later wave).
//
// Lists public repositories with GraphQL search, one query per language, star band and page (cost 1 each), with the
// licence, stars, size, creation and push dates and the default branch's commit count since 2026-08-01 in the same
// query. Keeps a repository that has an OSI licence, at least 200 stars, at least 100 commits on its default branch since
// the fix window opened, at most 1.5 GB on GitHub, was created by 2026-03-01 (so its introducing PRs have history
// around them), is not a fork or archived, and is not excluded: the SWE-bench family (excluded-repos.json, from
// swe-family.py), review-real-bugs' suites, and the owners gstack, gbrain, garrytan, harness-evals and yc-software.
//
// Then draws repositories per language (Go, Rust, Python, and TypeScript with JavaScript) in a seeded order and runs the
// tree checks on a depth-1 blobless clone of each until --per-lang pass: mine.ts's clone checks (no .gstack, gstack
// named in no agent file, at least 20 test files), no repository-shipped review skill or command, and a lockfile or
// manifest a container can install from (go.sum; Cargo.lock; package-lock.json, pnpm-lock.yaml, yarn.lock or bun.lock
// with a known test runner; pyproject.toml, setup.py or setup.cfg). Equal shares per language keep any one under 40%.
// Writes <work>/repos.json. Search answers are cached under <work>/gh-cache, so a rerun asks GitHub only for new pages.

import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Gh } from '../review-bugs/github.ts';
import { git, gitAsync, TEST_PATH } from '../review-bugs/git.ts';
import { OSI } from '../review-bugs/mine.ts';
import { atomicWrite, FIX_FROM, seededOrder, slug, type Lang } from './common.ts';

export const EXCLUDED_OWNERS = ['gstack', 'gbrain', 'garrytan', 'harness-evals', 'yc-software'];
export const SEARCH_LANGS: ReadonlyArray<[string, Lang]> = [['Go', 'go'], ['Rust', 'rust'], ['Python', 'python'], ['TypeScript', 'ts'], ['JavaScript', 'ts']];
export const STAR_BANDS = ['200..349', '350..599', '600..999', '1000..1799', '1800..3499', '3500..7999', '8000..19999', '>=20000'];
const PAGES_PER_BAND = 2;
const MIN_COMMITS = 100;
const MAX_DISK_KB = 1_500_000;
const CREATED_BY = '2026-03-01T00:00:00Z';
const PUSHED_SINCE = '2026-11-15';

export interface RepoRow {
  repo: string; lang: Lang; language: string; licence: string; stars: number; disk_kb: number; created_at: string;
  pushed_at: string; default_branch: string; commits_since: number;
}

/** The excluded repository names (lowercase owner/name) and where each set came from. */
export function exclusions(root: string): { repos: Set<string>; sources: Record<string, number> } {
  const sources: Record<string, number> = {};
  const repos = new Set<string>();
  const fam = JSON.parse(readFileSync(join(root, 'scripts/review-proven-bugs/excluded-repos.json'), 'utf8')) as Record<string, { repos: string[] }>;
  for (const [k, v] of Object.entries(fam)) { sources[k] = v.repos.length; for (const r of v.repos) repos.add(r.toLowerCase()); }
  for (const f of ['review-real-bugs-2026-11.json', 'review-real-bugs-2026-11-stage1.json']) {
    const suite = JSON.parse(readFileSync(join(root, 'docs/benchmarks/2026-11-review-real-bugs/results/suite', f), 'utf8')) as { units: Array<{ repo: string }> };
    const names = new Set(suite.units.map((u) => u.repo.toLowerCase()));
    sources['review-real-bugs ' + f] = names.size;
    for (const r of names) repos.add(r);
  }
  return { repos, sources };
}

/** Why a search node fails the repository filters, or null when it passes. */
export function rowProblem(r: RepoRow, excluded: ReadonlySet<string>): string | null {
  const owner = r.repo.split('/')[0]!.toLowerCase();
  if (EXCLUDED_OWNERS.includes(owner)) return 'excluded owner';
  if (excluded.has(r.repo.toLowerCase())) return 'excluded: SWE-bench family or review-real-bugs suite';
  if (!OSI.includes(r.licence)) return 'NO_LICENCE ' + (r.licence || 'none');
  if (r.stars < 200) return 'fewer than 200 stars';
  if (r.commits_since < MIN_COMMITS) return 'fewer than ' + MIN_COMMITS + ' commits since ' + FIX_FROM;
  if (r.disk_kb > MAX_DISK_KB) return 'over 1.5 GB';
  if (r.created_at > CREATED_BY) return 'created after 2026-03-01';
  return null;
}

const QUERY_FIELDS = 'nameWithOwner stargazerCount diskUsage pushedAt createdAt isFork isArchived licenseInfo { spdxId } primaryLanguage { name } defaultBranchRef { name target { ... on Commit { history(since: "' + FIX_FROM + 'T00:00:00Z") { totalCount } } } }';

async function search(gh: Gh, language: string, lang: Lang, band: string): Promise<RepoRow[]> {
  const rows: RepoRow[] = [];
  let after: string | null = null;
  for (let page = 0; page < PAGES_PER_BAND; page++) {
    const q = 'language:' + language + ' stars:' + band + ' pushed:>=' + PUSHED_SINCE + ' archived:false fork:false is:public';
    const res = (await gh.graphql('query { search(query: ' + JSON.stringify(q) + ', type: REPOSITORY, first: 100' + (after ? ', after: ' + JSON.stringify(after) : '') + ') { pageInfo { hasNextPage endCursor } nodes { ... on Repository { ' + QUERY_FIELDS + ' } } } }')) as any;
    const s = res?.data?.search;
    for (const n of s?.nodes ?? []) {
      if (!n?.nameWithOwner || n.isFork || n.isArchived || n.primaryLanguage?.name !== language) continue;
      rows.push({ repo: n.nameWithOwner, lang, language, licence: n.licenseInfo?.spdxId ?? '', stars: n.stargazerCount, disk_kb: n.diskUsage ?? 0, created_at: n.createdAt, pushed_at: n.pushedAt, default_branch: n.defaultBranchRef?.name ?? '', commits_since: n.defaultBranchRef?.target?.history?.totalCount ?? 0 });
    }
    if (!s?.pageInfo?.hasNextPage) break;
    after = s.pageInfo.endCursor;
  }
  return rows;
}

const AGENT_FILE = /(^|\/)(AGENTS\.md|CLAUDE\.md|GEMINI\.md|\.cursorrules|copilot-instructions\.md)$|(^|\/)\.cursor\/rules\/|(^|\/)\.claude\//;
/** A review skill, command or prompt the repository ships for an agent host. */
export const REVIEW_SKILL = /(^|\/)\.(claude|codex|cursor|gemini|opencode|agents?|github|windsurf|qwen|kiro)\/(commands?|skills|prompts|agents)\/(.*\/)?[^/]*review[^/]*(\/SKILL\.md|\.(md|toml|prompt\.md|ya?ml))?$/i;
const TEST_RUNNER = /"(vitest|jest|mocha|ava|@playwright\/test)"|\b(vitest|jest|mocha)\b|bun test|node --test/;

/** Why a repository's tree at ref fails the checks, from its file list and a reader for small files. */
export function treeProblem(lang: Lang, paths: readonly string[], read: (p: string) => string): string | null {
  if (paths.some((p) => p === '.gstack' || p.startsWith('.gstack/'))) return 'has a .gstack directory';
  for (const p of paths.filter((x) => AGENT_FILE.test(x))) if (/gstack/i.test(read(p))) return 'names gstack in ' + p;
  const skill = paths.find((p) => REVIEW_SKILL.test(p));
  if (skill) return 'ships a review skill or command: ' + skill;
  const tests = paths.filter((p) => TEST_PATH.test(p)).length;
  if (tests < 20) return 'only ' + tests + ' test files';
  const has = (re: RegExp) => paths.some((p) => re.test(p));
  if (lang === 'go' && !has(/(^|\/)go\.sum$/)) return 'no go.sum';
  if (lang === 'rust' && !has(/(^|\/)Cargo\.lock$/)) return 'no Cargo.lock';
  if (lang === 'python' && !has(/(^|\/)(pyproject\.toml|setup\.py|setup\.cfg)$/)) return 'no pyproject.toml, setup.py or setup.cfg';
  if (lang === 'ts') {
    if (!paths.some((p) => /^(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?)$/.test(p))) return 'no root lockfile';
    const pkgs = paths.filter((p) => /(^|\/)package\.json$/.test(p) && !p.includes('node_modules/')).sort((a, b) => a.split('/').length - b.split('/').length).slice(0, 30);
    if (!pkgs.some((p) => TEST_RUNNER.test(read(p)))) return 'no known test runner in package.json';
  }
  return null;
}

async function checkTree(work: string, r: RepoRow): Promise<string | null> {
  const dir = join(work, 'probe', slug(r.repo));
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(work, 'probe'), { recursive: true });
  const c = await gitAsync(join(work, 'probe'), ['clone', '-q', '--depth', '1', '--filter=blob:none', '--no-checkout', 'https://github.com/' + r.repo + '.git', slug(r.repo)], 600_000);
  if (c.code !== 0) return 'clone failed: ' + c.err.trim().split('\n').pop();
  const paths = git(dir, ['ls-tree', '-r', '--name-only', 'HEAD']).out.split('\n').filter(Boolean);
  const why = treeProblem(r.lang, paths, (p) => git(dir, ['cat-file', '-p', 'HEAD:' + p]).out);
  rmSync(dir, { recursive: true, force: true });
  return why;
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const val = (k: string, d: string) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1]! : d; };
  const work = resolve(val('--work', join(process.env.HOME ?? '.', '.capy/work/review-proven-bugs')));
  const perLang = Number(val('--per-lang', '40'));
  const counts = Object.fromEntries(val('--counts', '').split(',').filter(Boolean).map((kv) => [kv.split('=')[0]!, Number(kv.split('=')[1])]));
  const seed = val('--seed', 'review-proven-bugs-2026-12');
  mkdirSync(work, { recursive: true });
  const root = resolve(import.meta.dir, '..', '..');
  const gh = new Gh({ cacheDir: join(work, 'gh-cache') });
  const ex = exclusions(root);
  const seen = new Map<string, RepoRow>();
  for (const [language, lang] of SEARCH_LANGS) for (const band of STAR_BANDS) for (const r of await search(gh, language, lang, band)) seen.set(r.repo.toLowerCase(), r);
  process.stderr.write('repos: ' + seen.size + ' repositories from search (' + gh.requests + ' GraphQL requests)\n');
  const dropped: Array<{ repo: string; why: string }> = [];
  const eligible: RepoRow[] = [];
  for (const r of seen.values()) { const why = rowProblem(r, ex.repos); if (why) dropped.push({ repo: r.repo, why }); else eligible.push(r); }
  const checksFile = join(work, 'tree-checks.json');
  const checks: Record<string, string | null> = existsSync(checksFile) ? JSON.parse(readFileSync(checksFile, 'utf8')) : {};
  const selected: RepoRow[] = [];
  for (const lang of ['go', 'rust', 'python', 'ts'] as Lang[]) {
    let kept = 0;
    const share = counts[lang] ?? perLang;
    for (const r of seededOrder(eligible.filter((x) => x.lang === lang), (x) => x.repo.toLowerCase(), seed)) {
      if (kept >= share) { dropped.push({ repo: r.repo, why: 'not drawn (language share full)' }); continue; }
      if (!(r.repo in checks)) { checks[r.repo] = await checkTree(work, r); atomicWrite(checksFile, JSON.stringify(checks, null, 1) + '\n'); }
      const why = checks[r.repo];
      if (why) { dropped.push({ repo: r.repo, why }); continue; }
      selected.push(r);
      kept += 1;
      process.stderr.write('repos: ' + lang + ' ' + kept + '/' + share + ' ' + r.repo + '\n');
    }
  }
  atomicWrite(join(work, 'repos.json'), JSON.stringify({ seed, filters: { min_stars: 200, min_commits_since: MIN_COMMITS, max_disk_kb: MAX_DISK_KB, created_by: CREATED_BY, pushed_since: PUSHED_SINCE, osi: OSI, excluded_owners: EXCLUDED_OWNERS, excluded_sources: ex.sources }, graphql_requests: gh.requests, selected, dropped }, null, 1) + '\n');
  const by = (l: Lang) => selected.filter((r) => r.lang === l).length;
  process.stderr.write('repos: selected ' + selected.length + ' (go ' + by('go') + ', rust ' + by('rust') + ', python ' + by('python') + ', ts ' + by('ts') + '), dropped ' + dropped.length + '\n');
}
