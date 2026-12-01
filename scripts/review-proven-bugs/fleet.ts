#!/usr/bin/env bun
// The controller for review-proven-bugs' mining and verification fan-out (plan internal-task, "Units"). Runs on the Capy
// machine; every repository's code runs on Ubicloud VMs, inside containers, never here.
//
//   UBICLOUD_API_KEY=... bun scripts/review-proven-bugs/fleet.ts run --work <dir> [--parallel 4] [--ttl-hours 48]
//       [--poll-minutes 10] [--max-hours 5.5] [--no-launch]
//   (--no-launch only pulls, checks and tears down VMs already running, for when the team has no vCPU room)
//   bun scripts/review-proven-bugs/fleet.ts plan --work <dir> [--vms 4] [--limit N] [--redo <file of owner/name lines>]
//       [--worker-args '--decoys 2 --decoy-attempts 5']
//   bun scripts/review-proven-bugs/fleet.ts requeue --work <dir> [--vms 4] [--codes BUILD_FAIL,NOT_TRIED]
//   bun scripts/review-proven-bugs/fleet.ts status --work <dir>
//
// requeue plans new shards for the finished repositories (repos/<slug>.done pulled) that are under the per-repository cap and have drops
// with one of --codes, seeds each with the repository's ledger, and runs worker.ts --requeue on them (after a verifier
// fix); suite.ts takes the later shard's line for each fix.
//
// plan splits <work>/repos.json's selected repositories not yet in a shard (or the first --limit of them, for a canary)
// into --vms shards balanced by language; --redo first moves the named repositories' pulled outputs to <work>/superseded/
// and plans them again (for a repository a network failure cut short). run, for each shard whose worker has not started: creates a standard-16 VM with scripts/ubicloud/ubi-runner.sh up
// (UBI_OWNER=internal-task, UBI_TTL_HOURS=--ttl-hours), syncs a bundle holding only scripts/review-bugs and
// scripts/review-proven-bugs, runs the bundle's vm-setup.sh (Docker, Bun, the four language images), and starts
// worker.ts detached on the VM. It then pulls each VM's out/ directory into <work>/shards/<shard>/ every --poll-minutes,
// and destroys a VM once its worker has written WORKER-DONE, the last pull succeeded and a pull check matched: the sha256
// of every file under the VM's out/ equals the pulled copy's (verifyPull). The shard map lives in
// <work>/fleet.json, so a rerun reattaches to live VMs instead of creating new ones. No key or token goes to a VM.

import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { atomicWrite, PER_REPO_CAP, readJsonl, seededOrder, slug, type LedgerLine } from './common.ts';
import { latest } from './worker.ts';
import type { RepoRow } from './repos.ts';
import { BUILT_IMAGES, IMAGES } from './verify.ts';

const ROOT = resolve(import.meta.dir, '..', '..');
const RUNNER = join(ROOT, 'scripts', 'ubicloud', 'ubi-runner.sh');
const OWNER = 'internal-task';

export interface Shard { name: string; repos: RepoRow[]; requeue?: string; args?: string; vm: string | null; started: boolean; created_at: string | null; destroyed_at: string | null; last_pull: string | null; done: boolean }
interface Fleet { shards: Shard[] }

/** Splits repositories into n shards, dealing each language's repositories round-robin so every shard mixes languages. */
export function makeShards(repos: readonly RepoRow[], n: number, seed: string): RepoRow[][] {
  const out: RepoRow[][] = Array.from({ length: n }, () => []);
  let k = 0;
  for (const lang of ['rust', 'ts', 'python', 'go']) for (const r of seededOrder(repos.filter((x) => x.lang === lang), (x) => x.repo, seed)) out[k++ % n]!.push(r);
  return out.filter((s) => s.length);
}

function ubi(args: string[], opts: { input?: string; ttl?: number } = {}): { code: number; out: string; err: string } {
  const env: Record<string, string> = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: process.env.HOME ?? '/tmp', UBI_OWNER: OWNER, UBI_TTL_HOURS: String(opts.ttl ?? 48) };
  if (process.env.UBICLOUD_API_KEY) env.UBICLOUD_API_KEY = process.env.UBICLOUD_API_KEY;
  const r = spawnSync('bash', [RUNNER, ...args], { env, input: opts.input, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 3_600_000 });
  return { code: r.status ?? 1, out: r.stdout ?? '', err: r.stderr ?? '' };
}

/** The bundle a VM gets: the two script directories as a tiny git repository (ubi-runner.sh sync streams a checkout). */
function bundle(work: string): string {
  const dir = join(work, 'bundle', 'rpb');
  rmSync(dir, { recursive: true, force: true });
  for (const d of ['scripts/review-bugs', 'scripts/review-proven-bugs']) cpSync(join(ROOT, d), join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'vm-setup.sh'), [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    'export DEBIAN_FRONTEND=noninteractive',
    'command -v unzip >/dev/null || (sudo apt-get update -q >/dev/null && sudo apt-get install -y -q unzip >/dev/null)',
    'command -v docker >/dev/null || (curl -fsSL --retry 5 https://get.docker.com | sudo sh >/dev/null)',
    'sudo systemctl start docker',
    '[ -x "$HOME/.bun/bin/bun" ] || (curl -fsSL --retry 5 https://bun.sh/install | bash >/dev/null)',
    'for img in ' + Object.values(IMAGES).filter((i) => !BUILT_IMAGES[i]).join(' ') + '; do for i in 1 2 3; do sudo docker pull -q "$img" >/dev/null && break; sleep 10; done; done',
    ...Object.entries(BUILT_IMAGES).map(([tag, df]) => 'echo ' + Buffer.from(df).toString('base64') + ' | base64 -d | sudo docker build -q -t ' + tag + ' - >/dev/null'),
    'echo vm-setup-ok',
    '',
  ].join('\n'));
  const g = (...a: string[]) => spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: '/nonexistent', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 'rpb', GIT_AUTHOR_EMAIL: 'rpb@localhost', GIT_COMMITTER_NAME: 'rpb', GIT_COMMITTER_EMAIL: 'rpb@localhost' } });
  g('init', '-q');
  g('add', '-A');
  g('commit', '-q', '-m', 'bundle');
  return dir;
}

const now = () => new Date().toISOString();

/** vCPUs the Harness Evals crew (owners harn*) and this owner use now, from ubi-runner.sh usage; null when unreadable. */
export function crewUse(usage: string): { crew: number; mine: number } | null {
  let crew = 0, mine = 0, seen = false;
  for (const l of usage.split('\n')) {
    const m = /^(\S+)\s+\d+\s+(\d+)/.exec(l.trim());
    if (!m || m[1] === 'OWNER') continue;
    seen = true;
    if (/^harn/.test(m[1]!)) crew += Number(m[2]);
    if (m[1] === 'harn203') mine += Number(m[2]);
  }
  return seen ? { crew, mine } : null;
}
export const CREW_VCPUS = 208;
export const MY_VCPUS = 64;

async function launch(work: string, s: Shard, ttl: number, parallel: number, log: (l: string) => void, save: () => void): Promise<void> {
  if (!s.vm) {
    const up = ubi(['up', '-s', 'standard-16', '-S', '320'], { ttl });
    const vm = up.out.trim().split('\n').pop() ?? '';
    if (up.code !== 0 || !/^ubirun-/.test(vm)) { log(s.name + ': up failed (' + up.code + '): ' + up.err.trim().split('\n').slice(-3).join(' | ')); return; }
    s.vm = vm;
    s.created_at = now();
    save();
  }
  const name = s.vm;
  const dir = bundle(work);
  writeFileSync(join(dir, 'shard.json'), JSON.stringify(s.repos));
  if (s.requeue) cpSync(join(work, 'shards', s.name, 'seed'), join(dir, 'seed'), { recursive: true });
  spawnSync('git', ['-C', dir, 'add', '-A'], { env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: '/nonexistent', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } });
  const sync = ubi(['sync', name, dir]);
  if (sync.code !== 0) { log(s.name + ': sync failed: ' + sync.err.trim().split('\n').pop()); return; }
  const setup = ubi(['ssh', name, 'cd work/rpb && bash vm-setup.sh']);
  log(s.name + ': ' + name + ' setup exit ' + setup.code + ' ' + setup.out.trim().split('\n').pop());
  if (setup.code !== 0) return;
  const seed = s.requeue ? 'mkdir -p rpb/out/ledger && cp -n work/rpb/seed/ledger/*.jsonl rpb/out/ledger/ && ' : '';
  const start = ubi(['ssh', name, seed + 'mkdir -p rpb/out && sudo systemd-run --unit rpb-worker --uid=$(id -u) --gid=$(id -g) --setenv=HOME=$HOME --setenv=PATH=$PATH -p WorkingDirectory=$HOME/work/rpb bash -c "exec $HOME/.bun/bin/bun scripts/review-proven-bugs/worker.ts --repos shard.json --root $HOME/rpb --parallel ' + parallel + (s.requeue ? ' --requeue ' + s.requeue : '') + (s.args ? ' ' + s.args : '') + ' >> $HOME/rpb/out/worker.log 2>&1 < /dev/null" && echo started']);
  log(s.name + ': worker ' + start.out.trim());
  s.started = start.code === 0;
}

/** Whether every file under the VM's out/ has the same sha256 in the pulled copy; logs the first differences. */
function verifyPull(work: string, s: Shard, log: (l: string) => void): boolean {
  const list = 'find out -type f -print0 | sort -z | xargs -0 -r sha256sum';
  const remote = ubi(['ssh', s.vm!, 'cd rpb && ' + list]);
  const local = spawnSync('bash', ['-c', 'cd ' + JSON.stringify(join(work, 'shards', s.name)) + ' && ' + list], { encoding: 'utf8', maxBuffer: 1 << 28 });
  if (remote.code !== 0 || local.status !== 0) { log(s.name + ': pull check could not list files (remote ' + remote.code + ', local ' + local.status + ')'); return false; }
  const have = new Set(local.stdout.split('\n').filter(Boolean));
  const missing = remote.out.split('\n').filter((l) => l && !have.has(l));
  if (missing.length) { log(s.name + ': pull check: ' + missing.length + ' files differ, first ' + missing[0]!.slice(66)); return false; }
  log(s.name + ': pull check matched ' + have.size + ' files');
  return true;
}

function pull(work: string, s: Shard, log: (l: string) => void): boolean {
  const dest = join(work, 'shards', s.name);
  mkdirSync(dest, { recursive: true });
  const r = ubi(['pull', s.vm!, 'rpb/out', dest]);
  if (r.code !== 0) { log(s.name + ': pull failed: ' + r.err.trim().split('\n').pop()); return false; }
  s.last_pull = now();
  return true;
}

if (import.meta.main) {
  const [cmd, ...argv] = process.argv.slice(2);
  const val = (k: string, d: string) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1]! : d; };
  const work = resolve(val('--work', join(process.env.HOME ?? '.', '.capy/work/review-proven-bugs')));
  const fleetFile = join(work, 'fleet.json');
  const log = (l: string) => process.stderr.write(now() + ' ' + l + '\n');
  const fleet: Fleet = existsSync(fleetFile) ? JSON.parse(readFileSync(fleetFile, 'utf8')) : { shards: [] };
  const save = () => atomicWrite(fleetFile, JSON.stringify(fleet, null, 1) + '\n');
  if (cmd === 'plan') {
    const selected = (JSON.parse(readFileSync(join(work, 'repos.json'), 'utf8')) as { selected: RepoRow[] }).selected;
    const redo = new Set(val('--redo', '') ? readFileSync(val('--redo', ''), 'utf8').split('\n').map((l) => l.trim()).filter(Boolean) : []);
    for (const s of fleet.shards) for (const r of s.repos.filter((x) => redo.has(x.repo))) {
      const slugName = r.repo.replace('/', '__');
      for (const sub of ['ledger/' + slugName + '.jsonl', 'decoys/' + slugName + '.jsonl', 'repos/' + slugName + '.json', 'repos/' + slugName + '.done']) {
        const from = join(work, 'shards', s.name, 'out', sub);
        if (!existsSync(from)) continue;
        const to = join(work, 'superseded', s.name, sub);
        mkdirSync(dirname(to), { recursive: true });
        renameSync(from, to);
      }
    }
    const taken = new Set(fleet.shards.flatMap((s) => s.repos.map((r) => r.repo)).filter((r) => !redo.has(r)));
    const fresh = selected.filter((r) => !taken.has(r.repo)).slice(0, Number(val('--limit', String(selected.length))));
    const groups = makeShards(fresh, Number(val('--vms', '4')), 'shards');
    const args = val('--worker-args', '') || undefined;
    for (const g of groups) fleet.shards.push({ name: 's' + String(fleet.shards.length + 1).padStart(2, '0'), repos: g, args, vm: null, started: false, created_at: null, destroyed_at: null, last_pull: null, done: false });
    save();
    log('plan: ' + groups.length + ' new shards: ' + groups.map((g) => g.length).join(', ') + ' repositories');
  } else if (cmd === 'requeue') {
    const codes = val('--codes', 'BUILD_FAIL,NOT_TRIED');
    const want = new Set(codes.split(','));
    const queued = new Set(fleet.shards.filter((x) => x.requeue).flatMap((x) => x.repos.map((r) => r.repo)));
    const rows: Array<{ row: RepoRow; ledger: string }> = [];
    for (const s of fleet.shards.filter((x) => !x.requeue)) for (const r of s.repos.filter((x) => !queued.has(x.repo))) {
      const ledger = join(work, 'shards', s.name, 'out', 'ledger', slug(r.repo) + '.jsonl');
      if (!existsSync(ledger) || !existsSync(join(work, 'shards', s.name, 'out', 'repos', slug(r.repo) + '.done'))) continue;
      const state = [...latest(readJsonl<LedgerLine>(ledger)).values()];
      if (state.filter((l) => l.stage === 'verified').length >= PER_REPO_CAP || !state.some((l) => l.stage === 'dropped' && want.has(l.code))) continue;
      rows.push({ row: r, ledger });
    }
    const groups = makeShards(rows.map((x) => x.row), Number(val('--vms', '4')), 'requeue');
    for (const g of groups.filter((x) => x.length)) {
      const name = 's' + String(fleet.shards.length + 1).padStart(2, '0');
      mkdirSync(join(work, 'shards', name, 'seed', 'ledger'), { recursive: true });
      for (const r of g) cpSync(rows.find((x) => x.row.repo === r.repo)!.ledger, join(work, 'shards', name, 'seed', 'ledger', slug(r.repo) + '.jsonl'));
      fleet.shards.push({ name, repos: g, requeue: codes, vm: null, started: false, created_at: null, destroyed_at: null, last_pull: null, done: false });
    }
    save();
    log('requeue: ' + rows.length + ' repositories in ' + groups.filter((x) => x.length).length + ' shards: ' + groups.map((g) => g.length).join(', '));
  } else if (cmd === 'run') {
    const ttl = Number(val('--ttl-hours', '48'));
    const parallel = Number(val('--parallel', '4'));
    const pollMs = Number(val('--poll-minutes', '10')) * 60_000;
    const until = Date.now() + Number(val('--max-hours', '5.5')) * 3_600_000;
    const ours = () => fleet.shards.filter((x) => x.vm && !x.done).length * 16;
    while (Date.now() < until) {
      for (const s of argv.includes('--no-launch') ? [] : fleet.shards.filter((x) => !x.done && !x.started)) {
        if (!s.vm) {
          const use = crewUse(ubi(['usage']).out);
          if (!use || use.crew + 16 > CREW_VCPUS || ours() + 16 > MY_VCPUS) { log(s.name + ': waiting for room (crew ' + (use?.crew ?? '?') + ' of ' + CREW_VCPUS + ' vCPUs, ours ' + ours() + ')'); break; }
        }
        await launch(work, s, ttl, parallel, log, save);
        save();
      }
      for (const s of fleet.shards.filter((x) => !x.done && x.started)) {
        if (!pull(work, s, log)) continue;
        save();
        if (existsSync(join(work, 'shards', s.name, 'out', 'WORKER-DONE')) && verifyPull(work, s, log)) {
          const d = ubi(['down', s.vm!]);
          log(s.name + ': worker done; down ' + s.vm + ' exit ' + d.code);
          if (d.code === 0) { s.done = true; s.destroyed_at = now(); }
          save();
        }
      }
      if (fleet.shards.every((x) => x.done)) break;
      await new Promise((r) => setTimeout(r, pollMs));
    }
    log('run: ' + fleet.shards.filter((x) => x.done).length + '/' + fleet.shards.length + ' shards done');
  } else if (cmd === 'status') {
    for (const s of fleet.shards) process.stdout.write([s.name, s.vm ?? '-', s.repos.length + ' repos', s.done ? 'done' : 'live', 'pulled ' + (s.last_pull ?? '-')].join('  ') + '\n');
  } else { process.stderr.write('usage: see the header of scripts/review-proven-bugs/fleet.ts\n'); process.exit(2); }
}
