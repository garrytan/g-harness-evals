#!/usr/bin/env bun
/**
 * Splits a test list into shards for ci.yml's checks-shard and public-export legs, so each leg runs a part of the suite
 * through scripts/run-tests.sh --only on its own runner and the legs finish at about the same time.
 *
 *   bun scripts/ci/shard-tests.ts --shards <n> --workers <p> --out <dir> [--root <repo>] [--only <file>]
 *
 * The list is every test file tracked under tests/ in --root (default: this checkout), or the files --only names (a
 * pull request's selection). It writes <dir>/shard-1.txt to <dir>/shard-<n>.txt, one test file per line, and prints
 * `shards=<n> files=<count> digest=<sha256 of the split>`. Every leg runs it on the same tree with the same arguments, so
 * every leg computes the same split, and the legs compare the digest to prove it.
 * Each file lands in exactly one shard. scripts/run-tests.sh's phases decide the cost: its BUILDERS, PROXY and SERIAL files
 * run one at a time, every other file runs beside the rest on <p> workers, so a shard's estimated time is the sum of its
 * one-at-a-time files plus the larger of its slowest other file and their total over <p>. Times come from
 * tests/.timings.json (a file missing from it counts as the median). A test whose docker cases run a builder's image
 * (its source, with the sources of the modules it imports by relative path, mentions docker and names the image with its
 * tag, or builds the name: IMAGE_USE; which builders,
 * scripts/ci/select-tests.ts buildersNamed) shares its shard with those builders, which run first in that shard, because
 * a test file that loads before its image exists skips its docker cases. A builder runs in every shard that needs it. The heaviest unit goes first, each to the shard with
 * the lowest estimate after it (the lowest shard number on a tie).
 */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { TEST_FILE, buildersNamed } from './select-tests.ts';

/** A test that runs a builder's image names it with its tag (harness-eval/codex:dev) or builds the name (a template). */
export const IMAGE_USE = /harness-eval\/(?:\$\{|['"`]\s*\+|(?:fake|claude-code|codex):)/;

/** A relative import (from './x' or '../../scripts/x.ts'): a docker test that takes its image name from a module it imports (tests/review-bugs/wait-canary.test.ts's DEFAULT_IMAGE.codex) is read together with that module's source. */
const LOCAL_IMPORT = /\bfrom\s+['"](\.{1,2}\/[^'"]+)['"]/g;

export interface Phases { builders: string[]; proxy: string[]; serial: string[] }

/** The BUILDERS, PROXY and SERIAL arrays of a scripts/run-tests.sh. */
export function phasesOf(script: string): Phases {
  const array = (name: string) => {
    const m = new RegExp('^' + name + '=\\(\\n([^)]*)\\)', 'm').exec(script);
    if (!m) throw new Error('scripts/run-tests.sh has no ' + name + ' array');
    return m[1]!.split('\n').map((l) => l.trim()).filter(Boolean);
  };
  return { builders: array('BUILDERS'), proxy: array('PROXY'), serial: array('SERIAL') };
}

/**
 * The split of files into n shards. needs gives the builders a test's docker cases need, weight a file's time in
 * milliseconds, workers the parallel phase's worker count. A builder can land in more than one shard: each shard that
 * holds a test needing its image runs it first.
 */
export function split(files: readonly string[], phases: Phases, needs: ReadonlyMap<string, readonly string[]>, weight: (f: string) => number, n: number, workers: number): string[][] {
  const list = [...new Set(files)].sort();
  const builders = phases.builders.filter((b) => list.includes(b));
  const oneAtATime = new Set([...phases.builders, ...phases.proxy, ...phases.serial]);
  type Load = { files: Set<string>; seq: number; sum: number; max: number };
  const add = (l: Load, fs: readonly string[]): Load => fs.filter((f) => !l.files.has(f)).reduce((a, f) => (oneAtATime.has(f) ? { ...a, seq: a.seq + weight(f) } : { ...a, sum: a.sum + weight(f), max: Math.max(a.max, weight(f)) }), { ...l, files: new Set([...l.files, ...fs]) });
  const est = (l: Load) => l.seq + Math.max(l.max, l.sum / workers);
  const zero: Load = { files: new Set(), seq: 0, sum: 0, max: 0 };
  const units = list.filter((f) => !builders.includes(f)).map((f) => [...(needs.get(f) ?? []).filter((b) => builders.includes(b)), f]);
  for (const b of builders) if (!units.some((u) => u.includes(b))) units.push([b]);
  const order = units.map((fs) => ({ fs, cost: est(add(zero, fs)) })).sort((a, b) => b.cost - a.cost || (a.fs.at(-1)! < b.fs.at(-1)! ? -1 : 1));
  const loads: Load[] = Array.from({ length: n }, () => zero);
  for (const u of order) {
    let best = 0;
    for (let i = 1; i < n; i++) if (est(add(loads[i]!, u.fs)) < est(add(loads[best]!, u.fs))) best = i;
    loads[best] = add(loads[best]!, u.fs);
  }
  return loads.map((l) => [...l.files].sort());
}

function main(argv: string[]): number {
  const arg = (name: string) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  const n = Number(arg('--shards')), workers = Number(arg('--workers')), out = arg('--out'), only = arg('--only');
  const root = resolve(arg('--root') ?? '.');
  if (!Number.isInteger(n) || n < 1 || !Number.isInteger(workers) || workers < 1 || !out) {
    console.error('usage: bun scripts/ci/shard-tests.ts --shards <n> --workers <p> --out <dir> [--root <repo>] [--only <file>]');
    return 2;
  }
  const ls = spawnSync('git', ['-C', root, 'ls-files', '-z', '--', 'tests'], { encoding: 'utf8', maxBuffer: 1 << 28 });
  if (ls.status !== 0) { console.error('shard-tests: git ls-files failed in ' + root + ': ' + ls.stderr.trim()); return 1; }
  const tracked = ls.stdout.split('\0').filter((p) => TEST_FILE.test(p));
  const files = only ? readFileSync(only, 'utf8').split('\n').map((l) => l.trim().replace(/^\.\//, '')).filter(Boolean) : tracked;
  const missing = files.filter((f) => !tracked.includes(f));
  if (missing.length) { console.error('shard-tests: not a tracked test file in ' + root + ': ' + missing.slice(0, 5).join(' ')); return 1; }
  const phases = phasesOf(readFileSync(join(root, 'scripts/run-tests.sh'), 'utf8'));
  const timings = (JSON.parse(readFileSync(join(root, 'tests/.timings.json'), 'utf8')) as { files: Record<string, number> }).files;
  const known = Object.values(timings).sort((a, b) => a - b);
  const median = known.length ? known[Math.floor(known.length / 2)]! : 1000;
  const needs = new Map<string, string[]>();
  for (const f of files) {
    let text = readFileSync(join(root, f), 'utf8');
    if (!text.includes('docker')) continue;
    for (const [, rel] of text.matchAll(LOCAL_IMPORT)) {
      const source = [rel!, rel + '.ts', rel + '/index.ts'].map((p) => resolve(root, dirname(f), p)).find((p) => existsSync(p) && statSync(p).isFile());
      if (source) text += '\n' + readFileSync(source, 'utf8');
    }
    if (IMAGE_USE.test(text)) needs.set(f, buildersNamed(text));
  }
  const shards = split(files, phases, needs, (f) => timings[f] ?? median, n, workers);
  mkdirSync(out, { recursive: true });
  shards.forEach((s, i) => writeFileSync(join(out, 'shard-' + (i + 1) + '.txt'), s.map((f) => f + '\n').join('')));
  const digest = createHash('sha256').update(JSON.stringify(shards)).digest('hex');
  console.log('shards=' + n + ' files=' + files.length + ' digest=' + digest);
  return 0;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
