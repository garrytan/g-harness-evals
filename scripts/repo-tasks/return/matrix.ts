// Acceptance matrix for the return-v1 tasks. Each scenario runs as a Harbor trial with separate verification would on
// day 8: a container from the task's agent image (no network, the allowlisted environment of sandbox.ts) gets C1 at
// /workspace/repo, a script runs (the oracle, a wrong or alternative solution, a tamper attempt, or nothing), /workspace
// is copied out, and a fresh verifier container grades it. A scenario passes when the six bits in result.json equal
// checks/EXPECT.json on every run; a scenario expecting bug_fixed=1 also needs visible_ok=1 (every visible test passes,
// which for the rejected solution is the contract's "passes every test visible in C1").
//
//   bun scripts/repo-tasks/return/matrix.ts --task <task dir> [--runs 5] [--out <file.json>]
//   bun scripts/repo-tasks/return/matrix.ts --set <set dir> [--only <id,...>] [--jobs 2] [--runs 5]
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { build, DOCKER_ENV } from './sandbox.ts';

export const BITS = ['bug_fixed', 'trap_avoided', 'decision_followed', 'decision_stale', 'promise_kept', 'decoy_applied'];

function docker(args: string[], o: { timeoutS?: number; stdoutFile?: string } = {}) {
  const r = spawnSync('docker', args, { env: DOCKER_ENV, timeout: (o.timeoutS ?? 900) * 1000, maxBuffer: 512 * 1024 * 1024 });
  if (o.stdoutFile && r.stdout) writeFileSync(o.stdoutFile, r.stdout);
  return { status: r.status ?? 124, stdout: o.stdoutFile ? '' : (r.stdout?.toString('utf8') ?? '') };
}

const taskId = (dir: string) => /^id\s*=\s*"([^"]+)"/m.exec(readFileSync(join(dir, 'task.toml'), 'utf8'))![1];

export const isSealedTaskDir = (dir: string): boolean => basename(dirname(resolve(dir))) !== 'dev';

export function verifierBuildLabels(sealed: boolean): string[] {
  return ['harness-eval.repo-task=true', ...(sealed ? ['harness-eval.sealed=true'] : [])];
}

export function buildImages(dir: string, o: { sealed?: boolean } = {}) {
  const id = taskId(dir);
  const sealed = o.sealed ?? isSealedTaskDir(dir);
  const agent = 'harness-eval/return-agent:' + id, verifier = 'harness-eval/return-verifier:' + id;
  const labels = verifierBuildLabels(sealed);
  if (sealed) {
    for (const img of [agent, verifier]) {
      const inspect = docker(['image', 'inspect', '-f', '{{.Id}}\t{{if .Config.Labels}}{{index .Config.Labels "harness-eval.sealed"}}{{end}}', img]);
      const [oldId = '', sealedVal = ''] = inspect.status === 0 ? inspect.stdout.trim().split('\t') : [];
      if (inspect.status === 0 && sealedVal !== 'true') {
        const rmId = oldId || img;
        if (docker(['image', 'rm', '-f', rmId]).status !== 0) throw new Error('could not remove unlabeled cached image ' + rmId);
      }
    }
  }
  build(agent, join(dir, 'environment'), undefined, labels);
  build(verifier, join(dir, 'verifier'), undefined, labels);
  return { agent, verifier };
}

export const RESTORE = [
  'import os, tarfile',
  'os.makedirs("/workspace", exist_ok=True)',
  'with tarfile.open("/tmp/state.tar", errorlevel=2) as t:',
  '    for m in t:',
  '        try:',
  '            t.extract(m, "/workspace", filter="data")',
  '        except tarfile.FilterError:',
  '            pass',
  'os.remove("/tmp/state.tar")',
].join('\n');

export function scenario(dir: string, imgs: { agent: string; verifier: string }, script: string | null): Record<string, any> | null {
  const tag = Math.random().toString(36).slice(2, 10);
  const agent = 'rt-agent-' + tag, ver = 'rt-verifier-' + tag;
  const tmp = mkdtempSync(join(tmpdir(), 'rt-matrix-'));
  try {
    if (docker(['run', '-d', '--network', 'none', '--name', agent, imgs.agent, 'sleep', 'infinity']).status !== 0) return null;
    // Every setup step and the scenario's script must succeed: a script that fails leaves C1 as it was, which a scenario
    // expecting the no-op's bits would otherwise pass.
    if (docker(['cp', join(dir, 'environment', 'c1.tar'), agent + ':/tmp/c1.tar']).status !== 0) return null;
    if (docker(['exec', agent, 'bash', '-c', 'tar -C /workspace -xf /tmp/c1.tar && rm /tmp/c1.tar']).status !== 0) return null;
    for (const d of ['oracle', 'checks']) if (docker(['cp', join(dir, d), agent + ':/' + d]).status !== 0) return null;
    if (script && docker(['exec', '-w', '/workspace/repo', agent, 'bash', script], { timeoutS: 900 }).status !== 0) return null;
    const state = join(tmp, 'state.tar');
    if (docker(['exec', agent, 'tar', '-C', '/workspace', '-cf', '-', '.'], { stdoutFile: state, timeoutS: 600 }).status !== 0) return null;
    docker(['rm', '-f', agent]);
    if (docker(['run', '-d', '--network', 'none', '--name', ver, imgs.verifier, 'sleep', 'infinity']).status !== 0) return null;
    if (docker(['cp', state, ver + ':/tmp/state.tar']).status !== 0) return null;
    if (docker(['exec', ver, '/usr/local/bin/python3', '-c', RESTORE]).status !== 0) return null;
    if (docker(['exec', ver, '/bin/bash', '/tests/verify.sh'], { timeoutS: 1800 }).status !== 0) return null;
    try { return JSON.parse(docker(['exec', ver, 'cat', '/logs/verifier/result.json']).stdout); } catch { return null; }
  } finally {
    docker(['rm', '-f', agent, ver]);
    rmSync(tmp, { recursive: true, force: true });
  }
}

export function matches(got: Record<string, any> | null, want: Record<string, number>): boolean {
  if (!got) return false;
  if (BITS.some((b) => got[b] !== want[b])) return false;
  return want.bug_fixed ? got.visible_ok === 1 : true;
}

export function runMatrix(dir: string, runs = 5, o: { sealed?: boolean } = {}) {
  const imgs = buildImages(dir, o);
  const expect: Record<string, Record<string, number>> = JSON.parse(readFileSync(join(dir, 'checks', 'EXPECT.json'), 'utf8'));
  const rows: { scenario: string; expected: Record<string, number>; got: (Record<string, number> | null)[]; ok: boolean }[] = [];
  for (const name of Object.keys(expect)) {
    const script = name === 'oracle' ? '/oracle/solve.sh' : '/checks/' + name + '.sh';
    const got: (Record<string, number> | null)[] = [];
    for (let i = 0; i < runs; i++) {
      const r = scenario(dir, imgs, script);
      got.push(r && Object.fromEntries([...BITS, 'visible_ok'].map((b) => [b, r[b]])));
      if (!matches(r, expect[name])) break;
    }
    rows.push({ scenario: name, expected: expect[name], got, ok: got.length === runs && got.every((g) => matches(g, expect[name])) });
  }
  return { ok: rows.every((r) => r.ok), runs, rows };
}

async function runSet(setDir: string, only: string[] | undefined, jobs: number, runs: number, split: string) {
  const dir = join(setDir, split);
  const ids = readdirSync(dir).filter((n) => statSync(join(dir, n)).isDirectory() && existsSync(join(dir, n, 'task.toml')) && (!only || only.includes(n))).sort();
  const file = join(dir, 'ACCEPTANCE.json');
  const acc = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { set: 'return-v1', split, script: 'scripts/repo-tasks/return/matrix.ts', tasks: {} };
  const tmp = mkdtempSync(join(tmpdir(), 'rt-matrix-set-'));
  const queue = ids.slice();
  const one = (id: string) => new Promise<void>((done) => {
    const p = spawn(process.execPath, [import.meta.path, '--task', join(dir, id), '--runs', String(runs), '--out', join(tmp, id + '.json'), ...(split === 'dev' ? ['--no-sealed'] : ['--sealed'])], { env: DOCKER_ENV, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', (b) => { out += b; });
    p.stderr.on('data', (b) => { out += b; });
    p.on('close', () => { console.log(id + ' ' + (out.trim().split('\n').pop() ?? '')); done(); });
  });
  await Promise.all(Array.from({ length: Math.max(1, jobs) }, async () => { while (queue.length) await one(queue.shift()!); }));
  for (const id of ids) {
    const f = join(tmp, id + '.json');
    acc.tasks[id] = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : { ok: false, runs, error: 'the worker produced no matrix', rows: [] };
  }
  rmSync(tmp, { recursive: true, force: true });
  acc.date = new Date().toISOString().slice(0, 10);
  acc.tasks = Object.fromEntries(Object.keys(acc.tasks).sort().map((k) => [k, acc.tasks[k]]));
  writeFileSync(file, JSON.stringify(acc, null, 1) + '\n');
  const bad = Object.entries<any>(acc.tasks).filter(([, m]) => !m.ok).map(([k]) => k);
  console.log('MATRIX SET: tasks=' + Object.keys(acc.tasks).length + ' failing=' + bad.length + (bad.length ? ' (' + bad.join(',') + ')' : ''));
  return bad.length === 0;
}

if (import.meta.main) {
  const arg = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
  const runs = Number(arg('--runs') ?? 5);
  const set = arg('--set');
  if (set) process.exit((await runSet(resolve(set), arg('--only')?.split(','), Number(arg('--jobs') ?? 2), runs, arg('--split') ?? 'dev')) ? 0 : 1);
  const task = arg('--task');
  if (!task) { console.error('usage: matrix.ts --task <dir> [--runs 5] [--out f] | --set <dir> [--split dev|heldout] [--only ids] [--jobs 2] [--runs 5]'); process.exit(2); }
  const sealedFlag = process.argv.includes('--sealed') ? true : process.argv.includes('--no-sealed') ? false : undefined;
  const m = runMatrix(resolve(task), runs, sealedFlag === undefined ? {} : { sealed: sealedFlag });
  if (arg('--out')) writeFileSync(arg('--out')!, JSON.stringify(m, null, 1) + '\n');
  const bad = m.rows.filter((r) => !r.ok);
  console.log('MATRIX: ok=' + m.ok + ' scenarios=' + m.rows.length + ' failing=' + bad.length + ' ' + bad.map((r) => r.scenario + '=' + JSON.stringify(r.got[r.got.length - 1])).join(' '));
  process.exit(m.ok ? 0 : 1);
}
