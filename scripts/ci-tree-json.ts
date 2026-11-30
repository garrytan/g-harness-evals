// Writes the tree.json that gstack's CI carry reads (gstack docs/pregate.md#ci-carry; the "ci/checks" run profile in
// .gstack/pregate.json): this run, its attempt and event, the runner OS (RUNNER_OS, which the profile's "os" must match), the
// commit it tested and that commit's tree, and every test file
// bun ran with the test count, taken from bun's JUnit report. A pull_request run tests GitHub's merge commit, so `sha` is
// that commit and `head_sha` the pull request's head (PR_HEAD_SHA); a push run names the pushed commit for both. With
// several --junit reports (scripts/run-tests.sh writes one per phase) the record covers them all.
// `skipped_files` lists the files with any skipped test on the runner, which the carry does not count as covered.
// ci.yml splits the suite over several checks-shard jobs: each writes a part (--part-out: the commit, its tree and each
// file's test count and skips, from its own JUnit reports, nothing when it ran none), and the checks job writes tree.json
// from every part (--part, repeated), refusing a part that names another commit or tree. A file that ran in two shards
// (an image builder) counts once, as skipped when either shard skipped a test in it.
// Usage: bun scripts/ci-tree-json.ts --junit <bun junit.xml> [--junit <bun junit.xml>]... --out <tree.json>
//        bun scripts/ci-tree-json.ts [--junit <bun junit.xml>]... --part-out <part.json>
//        bun scripts/ci-tree-json.ts --part <part.json> [--part <part.json>]... --out <tree.json>
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const unescape = (s: string) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/**
 * The test files a bun JUnit report names (a testsuite per file, nested ones per describe block), the tests that ran (the
 * report's total less the skipped and todo ones), and the files with at least one skipped or todo test (skipped_files:
 * gstack's carry runs those whole on the /ship machine instead of counting them as covered, so a test CI skipped for
 * want of an image, a drive path or an installed gstack still runs where it can). A file's own testsuite comes before its
 * nested ones, so its counts are the first ones seen for that file.
 */
export function testedFiles(junit: string): { files: string[]; tests: number; skipped_files: string[] } {
  const files = new Set<string>();
  const skipped = new Set<string>();
  const num = (tag: string, attr: string) => Number(new RegExp(`\\b${attr}="(\\d+)"`).exec(tag)?.[1] ?? 0);
  for (const [tag] of junit.matchAll(/<testsuite\b[^>]*>/g)) {
    const raw = /\bfile="([^"]*)"/.exec(tag)?.[1];
    if (!raw) continue;
    const file = unescape(raw).replace(/^(\.\/)+/, '');
    if (files.has(file)) continue;
    files.add(file);
    if (num(tag, 'skipped') > 0) skipped.add(file);
  }
  const root = /<testsuites\b[^>]*>/.exec(junit)?.[0] ?? '';
  const tests = num(root, 'tests') - num(root, 'skipped');
  return { files: [...files].sort(), tests, skipped_files: [...skipped].sort() };
}

export type Counts = Record<string, { tests: number; skipped: boolean }>;

/** Each test file a bun JUnit report names, with the tests that ran in it and whether any was skipped or todo, from the file's own testsuite. */
export function testedCounts(junit: string): Counts {
  const out: Counts = {};
  const num = (tag: string, attr: string) => Number(new RegExp(`\\b${attr}="(\\d+)"`).exec(tag)?.[1] ?? 0);
  for (const [tag] of junit.matchAll(/<testsuite\b[^>]*>/g)) {
    const raw = /\bfile="([^"]*)"/.exec(tag)?.[1];
    if (!raw) continue;
    const file = unescape(raw).replace(/^(\.\/)+/, '');
    if (!(file in out)) out[file] = { tests: num(tag, 'tests') - num(tag, 'skipped'), skipped: num(tag, 'skipped') > 0 };
  }
  return out;
}

function git(...args: string[]): string {
  const r = spawnSync('git', args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr.trim()}`);
  return r.stdout.trim();
}

if (import.meta.main) {
  const arg = (name: string) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
  const all = (flag: string) => process.argv.flatMap((a, i) => (a === flag ? [process.argv[i + 1] ?? ''] : []));
  const junitPaths = all('--junit'), partPaths = all('--part');
  const out = arg('--out'), partOut = arg('--part-out');
  const env = (name: string) => { const v = process.env[name]; if (!v) throw new Error(`${name} is not set`); return v; };
  if ((out ? 1 : 0) + (partOut ? 1 : 0) !== 1 || (partOut ? partPaths.length > 0 : !junitPaths.length && !partPaths.length)) {
    console.error('usage: bun scripts/ci-tree-json.ts --junit <bun junit.xml> [--junit <bun junit.xml>]... --out <tree.json>\n       bun scripts/ci-tree-json.ts [--junit <bun junit.xml>]... --part-out <part.json>\n       bun scripts/ci-tree-json.ts --part <part.json> [--part <part.json>]... --out <tree.json>');
    process.exit(2);
  }
  for (const [flag, paths, what] of [['--junit', junitPaths, 'report'], ['--part', partPaths, 'part']] as const) {
    const notPath = paths.find((p) => !p || p.startsWith('-'));
    if (notPath !== undefined) { console.error(`ci-tree-json: ${flag} needs a ${what} path, not ${notPath || 'nothing'}`); process.exit(2); }
    if (new Set(paths.map((p) => resolve(p))).size !== paths.length) { console.error(`ci-tree-json: a ${flag} ${what} is given twice: ${paths.join(' ')}`); process.exit(2); }
  }
  const inputs = [...junitPaths, ...partPaths];
  try {
    const sha = env('GITHUB_SHA');
    const head = git('rev-parse', 'HEAD');
    if (head !== sha) throw new Error(`HEAD is ${head}, not GITHUB_SHA ${sha}: tree.json must describe the commit this run tested`);
    const tree = git('rev-parse', 'HEAD^{tree}');
    if (partOut) {
      const files: Counts = {};
      for (const p of junitPaths) for (const [f, c] of Object.entries(testedCounts(readFileSync(p, 'utf8')))) files[f] ??= c;
      mkdirSync(dirname(partOut), { recursive: true });
      writeFileSync(partOut, JSON.stringify({ sha, tree, files }) + '\n');
      console.log(`ci-tree-json: part with ${Object.keys(files).length} file(s), tree ${tree} -> ${partOut}`);
      process.exit(0);
    }
    const reports = junitPaths.map((p) => testedFiles(readFileSync(p, 'utf8')));
    const merged: Counts = {};
    for (const p of partPaths) {
      const part = JSON.parse(readFileSync(p, 'utf8')) as { sha?: string; tree?: string; files?: Counts };
      if (part.sha !== sha || part.tree !== tree) throw new Error(`${p} names commit ${part.sha} tree ${part.tree}, not ${sha} tree ${tree}`);
      for (const [f, c] of Object.entries(part.files ?? {})) merged[f] = { tests: Math.max(merged[f]?.tests ?? 0, c.tests), skipped: (merged[f]?.skipped ?? false) || c.skipped };
    }
    const files = [...new Set([...reports.flatMap((r) => r.files), ...Object.keys(merged)])].sort();
    const tests = reports.reduce((n, r) => n + r.tests, 0) + Object.values(merged).reduce((n, c) => n + c.tests, 0);
    const skipped_files = [...new Set([...reports.flatMap((r) => r.skipped_files), ...Object.keys(merged).filter((f) => merged[f]!.skipped)])].sort();
    if (!files.length || tests === 0) throw new Error(`${inputs.join(' + ')} names no test file or no test`);
    const record = {
      run_id: Number(env('GITHUB_RUN_ID')),
      run_attempt: Number(env('GITHUB_RUN_ATTEMPT')),
      event: env('GITHUB_EVENT_NAME'),
      os: env('RUNNER_OS'),
      sha,
      head_sha: process.env.PR_HEAD_SHA || sha,
      tree,
      files,
      tests,
      skipped_files,
    };
    mkdirSync(dirname(out!), { recursive: true });
    writeFileSync(out!, JSON.stringify(record, null, 2) + '\n');
    console.log(`ci-tree-json: ${files.length} file(s), ${skipped_files.length} with skipped tests, ${tests} test(s), tree ${record.tree} -> ${out}`);
  } catch (e) {
    console.error(`ci-tree-json: ${(e as Error).message}`);
    process.exit(1);
  }
}
