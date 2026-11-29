// scripts/ubicloud/run-shard.sh --skill-root (internal-task): skill-arm cells with a rung (skills-at-scale) take a root holding inputs/
// alone, streamed with its symlinks followed; any other skill-arm shard still needs kit/, gbrain-linux-x64-musl and inputs/, and its
// upload is unchanged. Keyless: a fake ubi-runner.sh (UBI_RUNNER) keeps the skill-root stream, so no VM, no ssh and no spend.
//
// Value: protects=(a) a rung shard uploads inputs/ alone with symlinked files as real files; (b) an inputs-only root is refused
// before any VM for skill-arm cells without a rung; (c) the skill-resolver layout still uploads kit/, gbrain-linux-x64-musl and
// inputs/ with symlinks kept as symlinks; (d) a half resolver layout is refused before any VM; fails_when=a rung shard needs files
// it never reads, a resolver shard launches without its kit, or the resolver upload changes; (e) teardown pulls shard/smoke only
// after deleting any unscrubbed private trial on the VM, and the pull itself leaves out every private staging folder, so one a
// still-running worker makes after the check never leaves the VM; (f) the mirror leaves out the built kits; seam=UBI_RUNNER, and a
// fake ssh on PATH that runs the real ubi-runner.sh pull in a local folder; no_claim=a real VM.

import { afterAll, describe, expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..');
const PLACEHOLDER = 'placeholder-not-a-key';
const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const read = (p: string) => (existsSync(p) ? readFileSync(p, 'utf8') : '');

type Cell = Record<string, unknown>;
function shard(cells: Cell[], layout: (root: string, dir: string) => void) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'ubi-skill-root-')));
  dirs.push(dir);
  const repo = join(dir, 'repo');
  mkdirSync(join(repo, 'scripts', 'ubicloud'), { recursive: true });
  copyFileSync(join(ROOT, 'scripts', 'run-shard.sh'), join(repo, 'scripts', 'run-shard.sh'));
  for (const f of ['run-shard.sh', 'bootstrap.sh', 'vm-shard.sh', 'provider-keys.sh', 'smoke-lease.ts']) copyFileSync(join(ROOT, 'scripts', 'ubicloud', f), join(repo, 'scripts', 'ubicloud', f));
  const g = (...a: string[]) => execFileSync('git', a, { cwd: repo, stdio: 'pipe' });
  g('init', '-q'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't'); g('add', '.'); g('commit', '-q', '-m', 'lane scripts');
  const calls = join(dir, 'calls'), upload = join(dir, 'skill-root.tgz');
  const fake = join(dir, 'ubi-runner.sh');
  writeFileSync(fake, [
    '#!/usr/bin/env bash',
    'echo "$1" >> ' + JSON.stringify(calls),
    'case $1 in',
    '  up) echo ubirun-harn7-legacy ;;',
    '  owner) echo harn7 ;;',
    '  unpack) if [ "$3" = skill-root ]; then cat > ' + JSON.stringify(upload) + '; else cat > /dev/null; fi ;;',
    '  ssh) case $3 in',
    '    *"bin/launch.sh &&"*) exit 1 ;;',
    '    *) cat > /dev/null ;;',
    '  esac ;;',
    '  pull) exit 1 ;;',
    'esac',
  ].join('\n') + '\n');
  chmodSync(fake, 0o755);
  const root = join(dir, 'skill-root');
  mkdirSync(root);
  layout(root, dir);
  writeFileSync(join(dir, 'prereg.json'), JSON.stringify({ run_id: 'skill-root-test', cells }));
  const dest = join(dir, 'dest');
  const r = spawnSync('bash', [join(repo, 'scripts', 'ubicloud', 'run-shard.sh'), '--commit', 'HEAD', '--prereg', join(dir, 'prereg.json'), '--name', 's1', '--cells', cells.map((c) => c.id).join(','), '--lease-usd', '1', '--dest', dest, '--no-smoke', '--skill-root', root], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 90_000,
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir, TMPDIR: dir, UBI_RUNNER: fake, UBI_RUNNER_STATE: join(dir, 'state'), UBI_OWNER: 'harn7', UBICLOUD_API_KEY: PLACEHOLDER, ANTHROPIC_API_KEY: PLACEHOLDER },
  });
  const listing = existsSync(upload) ? execFileSync('tar', ['-tzvf', upload], { encoding: 'utf8' }) : null;
  return { exit: r.status, stderr: r.stderr, calls: read(calls).split('\n').filter(Boolean), listing };
}

const rung: Cell = { id: 'sas', harness: 'claude-code', model: 'anthropic:claude-opus-5-5', skill_arm: 'native', rung: 100 };
const resolver: Cell = { id: 'res', harness: 'claude-code', model: 'anthropic:claude-opus-5-5', skill_arm: 'native' };
const inputsOnly = (root: string, dir: string) => {
  writeFileSync(join(dir, 'setl.jsonl'), '{}\n');
  mkdirSync(join(root, 'inputs'));
  symlinkSync(join(dir, 'setl.jsonl'), join(root, 'inputs', 'setl.jsonl'));
};
const full = (root: string, dir: string) => {
  inputsOnly(root, dir);
  mkdirSync(join(root, 'kit'));
  writeFileSync(join(root, 'kit', 'k'), 'k');
  writeFileSync(join(root, 'gbrain-linux-x64-musl'), 'bin');
};

describe('--skill-root layouts', () => {
  test('(a) skill-arm cells with a rung upload inputs/ alone, symlinks followed', () => {
    const r = shard([rung], inputsOnly);
    expect(r.calls, r.stderr).toContain('up');
    expect(r.listing).not.toBeNull();
    expect(r.listing).toMatch(/^-\S+ .*inputs\/setl\.jsonl$/m);
    expect(r.listing).not.toContain('kit');
    expect(r.listing).not.toContain('gbrain-linux-x64-musl');
  }, 90_000);
  test('(b) an inputs-only root is refused before any VM when a skill-arm cell has no rung', () => {
    const r = shard([rung, resolver], inputsOnly);
    expect(r.exit).toBe(2);
    expect(r.stderr).toContain('holds inputs/ alone, which only skill-arm cells with a rung take');
    expect(r.calls).not.toContain('up');
  }, 90_000);
  test('(c) the skill-resolver layout still uploads kit/, gbrain-linux-x64-musl and inputs/, symlinks kept', () => {
    const r = shard([resolver], full);
    expect(r.calls, r.stderr).toContain('up');
    expect(r.listing).toContain('kit/k');
    expect(r.listing).toContain('gbrain-linux-x64-musl');
    expect(r.listing).toMatch(/^l\S+ .*inputs\/setl\.jsonl -> /m);
  }, 90_000);
  test('(d) a half resolver layout is refused before any VM', () => {
    const r = shard([resolver], (root, dir) => { inputsOnly(root, dir); mkdirSync(join(root, 'kit')); });
    expect(r.exit).toBe(2);
    expect(r.stderr).toContain('needs kit/, gbrain-linux-x64-musl and inputs/, or inputs/ alone for cells with a rung');
    expect(r.calls).not.toContain('up');
  }, 90_000);
  test('(e) teardown deletes unscrubbed private trials on the VM and pulls shard/smoke only once none is left', () => {
    const sh = readFileSync(join(ROOT, 'scripts', 'ubicloud', 'run-shard.sh'), 'utf8');
    const td = sh.slice(sh.indexOf('teardown() {'));
    const guard = td.indexOf("if vssh 'rm -rf ~/shard/smoke/.*.private-trials ~/shard/.*.private-trials; ! ls -d ~/shard/smoke/.*.private-trials >/dev/null 2>&1'");
    const pull = td.indexOf('bash "$runner" pull "$vm" "shard/smoke" "$dest"');
    expect(guard).toBeGreaterThan(0);
    expect(pull).toBeGreaterThan(guard);
    expect(td.slice(guard, pull)).toContain('; then');
    expect(sh.split('pull "$vm" "shard/smoke"').length).toBe(2);
    expect(td.slice(pull).split('\n')[0]).toContain("--exclude '*/.*.private-trials'");
  });
  test('(e) the smoke pull itself leaves out a private staging folder made again after the teardown check', () => {
    const sh = readFileSync(join(ROOT, 'scripts', 'ubicloud', 'run-shard.sh'), 'utf8');
    const line = sh.split('\n').find((l) => l.includes('pull "$vm" "shard/smoke" "$dest"'))!;
    const excludes = [...line.matchAll(/--exclude '([^']+)'/g)].flatMap((m) => ['--exclude', m[1]!]);
    expect(excludes.length).toBeGreaterThan(0);
    const d = realpathSync(mkdtempSync(join(tmpdir(), 'ubi-smoke-pull-')));
    dirs.push(d);
    const vmHome = join(d, 'vm-home');
    for (const f of ['shard/smoke/results/trials.jsonl', 'shard/smoke/.results.private-trials/trials/c/t/r1/request.txt']) { mkdirSync(join(vmHome, f, '..'), { recursive: true }); writeFileSync(join(vmHome, f), 'x'); }
    const bin = join(d, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'ssh'), '#!/usr/bin/env bash\ncd "$FAKE_VM_HOME" && HOME="$FAKE_VM_HOME" exec bash -c "${@: -1}"\n', { mode: 0o755 });
    mkdirSync(join(d, 'state', 'vm1'), { recursive: true });
    writeFileSync(join(d, 'state', 'vm1', 'env'), 'IP=127.0.0.1\n');
    const env = { PATH: bin + ':/usr/bin:/bin', HOME: d, UBI_RUNNER_STATE: join(d, 'state'), FAKE_VM_HOME: vmHome, UBICLOUD_API_KEY: PLACEHOLDER };
    const r = spawnSync('bash', [join(ROOT, 'scripts', 'ubicloud', 'ubi-runner.sh'), 'pull', 'vm1', 'shard/smoke', join(d, 'dest'), ...excludes], { encoding: 'utf8', env });
    expect(r.status, r.stderr).toBe(0);
    expect(existsSync(join(d, 'dest', 'smoke', 'results', 'trials.jsonl'))).toBe(true);
    expect(existsSync(join(d, 'dest', 'smoke', '.results.private-trials'))).toBe(false);
  });
  test('(f) the mirror leaves out the built kit of each rung (a copy of the catalog), and keeps its build log', () => {
    const sh = readFileSync(join(ROOT, 'scripts', 'ubicloud', 'run-shard.sh'), 'utf8');
    const line = sh.split('\n').find((l) => l.includes('tar -C "$dest" -cf -') && l.includes('--exclude=./.mirror'))!;
    expect(line).toContain("--exclude='./results/kit-[0-9]*[0-9]'");
    expect(line).toContain("--exclude='./smoke/results/kit-[0-9]*[0-9]'");
    const d = realpathSync(mkdtempSync(join(tmpdir(), 'ubi-kit-mirror-')));
    dirs.push(d);
    for (const f of ['results/kit-1500/skills/a.md', 'results/kit-1500.log', 'smoke/results/kit-100/x', 'results/trials.jsonl']) { mkdirSync(join(d, 'src', f, '..'), { recursive: true }); writeFileSync(join(d, 'src', f), 'x'); }
    const listed = execFileSync('bash', ['-c', "tar -C src -cf - --exclude='./results/kit-[0-9]*[0-9]' --exclude='./smoke/results/kit-[0-9]*[0-9]' . | tar -tf -"], { cwd: d, encoding: 'utf8' });
    expect(listed).toContain('./results/kit-1500.log');
    expect(listed).toContain('./results/trials.jsonl');
    expect(listed).not.toContain('kit-1500/');
    expect(listed).not.toContain('kit-100/');
  });
});
