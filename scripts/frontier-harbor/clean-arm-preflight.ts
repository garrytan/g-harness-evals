#!/usr/bin/env bun
/**
 * Host-only clean-arm preflight for the frontier Harbor runner (vm-run.sh).
 * Verifies the runner machine holds no Capy drive mount and no user-level gstack
 * install before any shard trial launches, writing the harness-evals/clean-arm-preflight@1
 * receipt expected by merge-stages.ts and shootout-merge.ts.
 *
 *   bun scripts/frontier-harbor/clean-arm-preflight.ts --out <file.json> [--home <dir>]
 */
import { lstatSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, sep } from 'node:path';

export const PREFLIGHT_SCHEMA = 'harness-evals/clean-arm-preflight@1';
const GSTACK_WORD = /(?:^|[^a-z])gstack/i;
const DEFAULT_DRIVE_ROOT = join(sep, 'home', 'user', '.capy', 'drive');

export interface Side { checked: string[]; found: string[] }
export interface PreflightReport {
  schema: typeof PREFLIGHT_SCHEMA;
  host: Side;
  images: Record<string, Side>;
  plain_images: string[];
  clean: boolean;
}

function pathPresent(p: string): boolean {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

export function hostPreflight(home = homedir(), driveRoots = [DEFAULT_DRIVE_ROOT]): Side {
  const skillRoots = [
    join(home, '.claude', 'skills'),
    join(home, '.codex', 'skills'),
    join(home, '.agents', 'skills'),
    join(home, '.hermes', 'skills'),
    join(home, '.openclaw', 'skills'),
    join(home, '.pi', 'agent', 'skills'),
  ];
  const checked = [...new Set([
    join(home, '.capy', 'drive'),
    ...driveRoots,
    join(home, '.local', 'share', 'gstack'),
    join(home, '.gstack'),
    ...skillRoots.map(d => join(d, 'gstack')),
  ])];
  const found = checked.filter(pathPresent);
  for (const skills of skillRoots) {
    if (!pathPresent(skills)) continue;
    try {
      if (!statSync(skills).isDirectory()) {
        if (!found.includes(skills)) found.push(skills);
        continue;
      }
      for (const entry of readdirSync(skills)) {
        const full = join(skills, entry);
        if (GSTACK_WORD.test(entry) && !found.includes(full)) found.push(full);
      }
    } catch {
      if (!found.includes(skills)) found.push(skills);
    }
  }
  return { checked, found };
}

export function runHostPreflight(home = homedir(), driveRoots = [DEFAULT_DRIVE_ROOT]): PreflightReport {
  const host = hostPreflight(home, driveRoots);
  return { schema: PREFLIGHT_SCHEMA, host, images: {}, plain_images: [], clean: host.found.length === 0 };
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const arg = (name: string) => {
    const i = argv.indexOf(`--${name}`);
    const v = i >= 0 ? argv[i + 1] : undefined;
    return v && !v.startsWith('--') ? v : undefined;
  };
  const out = arg('out');
  if (!out) {
    console.error('usage: bun scripts/frontier-harbor/clean-arm-preflight.ts --out <file.json> [--home <dir>]');
    process.exit(2);
  }
  if (argv.includes('--home') && !arg('home')) {
    console.error('--home requires a directory path');
    process.exit(2);
  }
  const home = arg('home') ?? homedir();
  const report = runHostPreflight(home);
  try {
    writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
  } catch (err) {
    console.error(`clean-arm preflight: failed to write ${out}: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(2);
  }
  console.log(`clean-arm preflight: ${report.clean ? 'clean' : 'NOT CLEAN'}: machine ${report.host.found.length ? report.host.found.join(', ') : 'no Capy drive, no gstack'} -> ${out}`);
  process.exit(report.clean ? 0 : 1);
}
