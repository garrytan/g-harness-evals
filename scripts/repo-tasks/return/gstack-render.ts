#!/usr/bin/env bun
// Renders the gstack install of the return eval's gstack arms (memory_mode gstack-triggered and gstack-installed on Claude Code):
// gstack at a pinned commit, installed the way a user installs it (the frontier Harbor builder: the checkout fetched by sha,
// bun install --frozen-lockfile, ./setup --host claude --no-browser, then gstack-modules render of the full loadout), with HOME at
// the Claude Code harness image's /harness-state so every path the skills name is the path the container has.
//
//   bun scripts/repo-tasks/return/gstack-render.ts --commit <40 hex> --out <dir>
//
// It writes <dir>/arms/full/tree/harness-state/.claude/skills (a cell's return_gstack.skills) and <dir>/runtime/harness-state
// (its return_gstack.runtime: Bun, the checkout and the state root's settings), and prints both. It exits non-zero with the
// builder's message when gstack refuses or the builder fails, and when the runtime's commit is not the one asked for.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { buildHost, loadRuntime, readArm } from '../../frontier-harbor/gstack-arm.ts';

export const RETURN_GSTACK_HOME = '/harness-state';

const arg = (n: string) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
const commit = arg('--commit') ?? '';
const out = resolve(arg('--out') ?? '');
if (!/^[0-9a-f]{40}$/.test(commit) || !arg('--out')) { console.error('usage: bun scripts/repo-tasks/return/gstack-render.ts --commit <40 hex> --out <dir>'); process.exit(2); }
const rt = loadRuntime();
try {
  buildHost({ pin: { repo: rt.repo_url, commit }, rt, host: 'claude', home: RETURN_GSTACK_HOME, out, arms: [{ id: 'full', spec: 'full', keep: true }], runtime: true, log: join(out, 'build.log') });
} catch (e) { console.error((e as Error).message); process.exit(1); }
const arm = readArm(out, 'full', 'full', 'claude');
if ('refusal' in arm) { console.error(`gstack refused the full loadout (exit ${arm.exit}): ${arm.refusal.trim()}`); process.exit(1); }
const skills = join(out, 'arms', 'full', 'tree', RETURN_GSTACK_HOME.slice(1), '.claude', 'skills');
const runtime = join(out, 'runtime', RETURN_GSTACK_HOME.slice(1));
const got = existsSync(join(out, 'runtime.commit')) ? readFileSync(join(out, 'runtime.commit'), 'utf8').trim() : '';
if (got !== commit || !existsSync(join(skills, 'gstack', 'SKILL.md'))) { console.error(`the render is incomplete: runtime commit ${got || 'missing'}, router ${existsSync(join(skills, 'gstack', 'SKILL.md')) ? 'present' : 'missing'}`); process.exit(1); }
console.log(`RETURN_GSTACK_SKILLS: ${skills}`);
console.log(`RETURN_GSTACK_RUNTIME: ${runtime}`);
