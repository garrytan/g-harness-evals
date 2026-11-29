// scripts/run-shard.sh (internal-task): a shard whose skill-arm cells carry a rung runs scripts/skills-at-scale/shard-kit.ts; a
// skill-arm shard without a rung still runs scripts/skill-resolver/shard-kit.ts, and a shard with no skill arm runs neither.
// Also the kit's plan, its input checks and staging, and the sas-<rung> image name skillArmImage gives a rung cell.
// seam=fake docker, bun and build-gbrain-image.sh on PATH in a throwaway clean checkout holding a copy of the script;
// no_claim=a real kit or image build.
import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { shardKitPlan, stageCatalog, stageRequestSet } from '../scripts/skills-at-scale/shard-kit.ts';
import { skillArmImage } from '../runner/trial/set-t.ts';

const ROOT = join(import.meta.dir, '..');
const tmp = mkdtempSync(join(tmpdir(), 'run-shard-sas-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function shard(cell: Record<string, unknown>) {
  const dir = mkdtempSync(join(tmp, 'repo-'));
  const bin = join(dir, '.fake-bin');
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  mkdirSync(bin);
  copyFileSync(join(ROOT, 'scripts', 'run-shard.sh'), join(dir, 'scripts', 'run-shard.sh'));
  const script = (path: string, body: string) => { writeFileSync(path, '#!/usr/bin/env bash\n' + body + '\n'); chmodSync(path, 0o755); };
  script(join(dir, 'scripts', 'build-gbrain-image.sh'), 'exit 0');
  script(join(bin, 'docker'), 'if [ "$1 $2" = "image inspect" ]; then echo "sha256:id"; fi\nexit 0');
  const bunLog = join(dir, '.bun.log');
  script(join(bin, 'bun'), `echo "$*" >> '${bunLog}'\nexit 1`);
  writeFileSync(join(dir, 'prereg.json'), JSON.stringify({ run_id: 'sas-shard-test', cells: [{ id: 's', harness: 'claude-code', ...cell }] }));
  writeFileSync(join(dir, '.gitignore'), '.fake-bin/\nresults/\n.bun.log\n');
  const git = (...a: string[]) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir });
  git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'fixture');
  const p = spawnSync('bash', ['--noprofile', '--norc', join(dir, 'scripts', 'run-shard.sh'), '--prereg', 'prereg.json', '--name', 's', '--cells', 's', '--lease-usd', '1', '--skill-root', join(dir, 'root')],
    { cwd: dir, encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH ?? '/usr/bin:/bin'}`, HOME: mkdtempSync(join(tmp, 'home-')) } });
  return { status: p.status, bun: existsSync(bunLog) ? readFileSync(bunLog, 'utf8') : '', out: p.stderr + p.stdout };
}

describe('run-shard.sh picks the skill kit by the cells', () => {
  test('skill-arm cells with a rung run the skills-at-scale kit with the shard\'s cells and skill root', () => {
    const r = shard({ skill_arm: 'native', rung: 100, config: 'skills-catalog' });
    expect(r.bun).toContain('scripts/skills-at-scale/shard-kit.ts --prereg prereg.json --cells s --out');
    expect(r.bun).toContain('--skill-root');
    expect(r.bun).not.toContain('scripts/skill-resolver/shard-kit.ts');
    expect(r.status).toBe(2);
  }, 30_000);
  test('skill-arm cells without a rung still run the skill-resolver kit', () => {
    const r = shard({ skill_arm: 'native', config: 'skills-native' });
    expect(r.bun).toContain('scripts/skill-resolver/shard-kit.ts --prereg prereg.json --cells s --out');
    expect(r.bun).not.toContain('scripts/skills-at-scale/shard-kit.ts');
  }, 30_000);
  test('a shard with no skill arm runs no skill kit', () => {
    const r = shard({});
    expect(r.bun).not.toContain('shard-kit.ts');
  }, 30_000);
});

describe('scripts/skills-at-scale/shard-kit.ts', () => {
  const prereg = JSON.parse(readFileSync(join(ROOT, 'docs', 'benchmarks', '2026-11-skills-at-scale', 'prereg.json'), 'utf8'));
  test('the plan for real cells names the frozen request set, one catalog per rung and the harnesses at each rung', () => {
    const ids = prereg.cells.filter((c: { rung: number }) => c.rung === 100 || c.rung === 1500).map((c: { id: string }) => c.id);
    const plan = shardKitPlan(prereg, ids);
    expect(plan.problems).toEqual([]);
    expect(plan.requestSets).toEqual([{ path: '/var/tmp/skills-at-scale/setl.jsonl', sha256: prereg.inputs['/var/tmp/skills-at-scale/setl.jsonl'].sha256 }]);
    expect(plan.builds.map((b) => [b.rung, b.catalogDir, b.catalogHash])).toEqual([
      [100, '.skills-at-scale/cat100', prereg.inputs['.skills-at-scale/cat100/manifest.json'].catalog_hash],
      [1500, '.skills-at-scale/cat1500', prereg.inputs['.skills-at-scale/cat1500/manifest.json'].catalog_hash],
    ]);
    expect(plan.builds[0]!.harnesses).toEqual(['claude-code', 'codex', 'hermes', 'pi']);
  });
  test('the plan reports an unfrozen input, a missing catalog and a qm cell, and skips cells without a rung', () => {
    const cells = [
      { id: 'a', harness: 'codex', skill_arm: 'native', rung: 7, requests: '/x/set.jsonl' },
      { id: 'b', harness: 'qm', skill_arm: 'native', rung: 8, catalog: 'c8/manifest.json' },
      { id: 'c', harness: 'codex', skill_arm: 'native' },
    ];
    const plan = shardKitPlan({ cells, inputs: {} } as never, ['a', 'b', 'c']);
    expect(plan.cells).toEqual(['a', 'b']);
    expect(plan.problems.join('\n')).toContain('freeze no sha256 for the request set /x/set.jsonl');
    expect(plan.problems.join('\n')).toContain('no cell names a catalog for rung 7');
    expect(plan.problems.join('\n')).toContain('freeze no catalog_hash for c8/manifest.json');
    expect(plan.problems.join('\n')).toContain('rung 8 has a qm cell');
  });
  test('a shard of set T cells alone stages the request set plan reads and finds its catalog with no sibling cell', () => {
    const setT = prereg.cells.filter((c: { slice: string; rung: number; harness: string }) => c.slice === 'skill-tasks' && c.rung === 351 && c.harness === 'pi');
    const full = shardKitPlan(prereg, setT.map((c: { id: string }) => c.id));
    expect(full.problems).toEqual([]);
    expect(full.requestSets.map((s) => s.path)).toEqual(['/var/tmp/skills-at-scale/setl.jsonl']);
    const smoke = { ...prereg, cells: setT.slice(0, 1) };
    const plan = shardKitPlan(smoke, [setT[0].id]);
    expect(plan.problems).toEqual([]);
    expect(plan.requestSets).toEqual([]);
    expect(plan.builds.map((b) => [b.rung, b.catalogDir, b.catalogHash])).toEqual([[351, '.skills-at-scale/cat351', prereg.inputs['.skills-at-scale/cat351/manifest.json'].catalog_hash]]);
  });
  test('stageRequestSet refuses a path inside a git work tree or a symlink, and copies nothing', () => {
    const d = mkdtempSync(join(tmp, 'guard-'));
    writeFileSync(join(d, 'set.jsonl'), '{"id":"r1"}\n');
    const want = createHash('sha256').update('{"id":"r1"}\n').digest('hex');
    const repo = join(d, 'repo');
    mkdirSync(repo);
    spawnSync('git', ['init', '-q'], { cwd: repo });
    expect(stageRequestSet(join(d, 'set.jsonl'), join(repo, 'staged', 'set.jsonl'), want)).toContain('inside the git work tree');
    expect(existsSync(join(repo, 'staged'))).toBe(false);
    symlinkSync(repo, join(d, 'link'));
    expect(stageRequestSet(join(d, 'set.jsonl'), join(d, 'link', 'set.jsonl'), want)).toContain('inside the git work tree');
    expect(existsSync(join(repo, 'set.jsonl'))).toBe(false);
    mkdirSync(join(d, 'out'));
    symlinkSync(join(repo, 'target.jsonl'), join(d, 'out', 'set.jsonl'));
    expect(stageRequestSet(join(d, 'set.jsonl'), join(d, 'out', 'set.jsonl'), want)).toContain('is a symlink');
    expect(existsSync(join(repo, 'target.jsonl'))).toBe(false);
  });
  test('stageRequestSet replaces a hard-linked file at the path and never writes through it into a checkout', () => {
    const d = mkdtempSync(join(tmp, 'hardlink-'));
    writeFileSync(join(d, 'set.jsonl'), '{"id":"r1"}\n');
    const want = createHash('sha256').update('{"id":"r1"}\n').digest('hex');
    const repo = join(d, 'repo');
    mkdirSync(repo);
    spawnSync('git', ['init', '-q'], { cwd: repo });
    writeFileSync(join(repo, 'tracked.jsonl'), 'old\n');
    mkdirSync(join(d, 'out'));
    linkSync(join(repo, 'tracked.jsonl'), join(d, 'out', 'set.jsonl'));
    expect(stageRequestSet(join(d, 'set.jsonl'), join(d, 'out', 'set.jsonl'), want)).toBeNull();
    expect(readFileSync(join(repo, 'tracked.jsonl'), 'utf8')).toBe('old\n');
    expect(readFileSync(join(d, 'out', 'set.jsonl'), 'utf8')).toBe('{"id":"r1"}\n');
    expect(statSync(join(d, 'out', 'set.jsonl')).nlink).toBe(1);
    expect(statSync(join(d, 'out', 'set.jsonl')).mode & 0o777).toBe(0o600);
  });
  test('stageRequestSet copies a matching set at mode 0600 and refuses a changed one without copying it', () => {
    const d = mkdtempSync(join(tmp, 'stage-'));
    writeFileSync(join(d, 'set.jsonl'), '{"id":"r1"}\n');
    const want = createHash('sha256').update('{"id":"r1"}\n').digest('hex');
    expect(stageRequestSet(join(d, 'set.jsonl'), join(d, 'out', 'set.jsonl'), want)).toBeNull();
    expect(readFileSync(join(d, 'out', 'set.jsonl'), 'utf8')).toBe('{"id":"r1"}\n');
    expect(statSync(join(d, 'out', 'set.jsonl')).mode & 0o777).toBe(0o600);
    expect(stageRequestSet(join(d, 'set.jsonl'), join(d, 'other', 'set.jsonl'), 'f'.repeat(64))).toContain('not the frozen ffffffffffff');
    expect(existsSync(join(d, 'other'))).toBe(false);
    expect(stageRequestSet(join(d, 'none.jsonl'), join(d, 'other', 'set.jsonl'), want)).toContain('the skill root has no');
  });
  test('stageCatalog copies a catalog folder, then checks the staged manifest\'s catalog_hash', () => {
    const d = mkdtempSync(join(tmp, 'cat-'));
    mkdirSync(join(d, 'src', 'skills'), { recursive: true });
    writeFileSync(join(d, 'src', 'manifest.json'), JSON.stringify({ catalog_hash: 'abc' }));
    writeFileSync(join(d, 'src', 'skills', 'one.md'), 'one');
    expect(stageCatalog(join(d, 'src'), join(d, 'dest'), 'abc')).toBeNull();
    expect(readFileSync(join(d, 'dest', 'skills', 'one.md'), 'utf8')).toBe('one');
    expect(stageCatalog(join(d, 'src'), join(d, 'dest'), 'def')).toContain('has catalog_hash abc, not the frozen def');
    expect(stageCatalog(join(d, 'nowhere'), join(d, 'dest2'), 'abc')).toContain('the skill root has no');
  });
  test('skillArmImage gives a rung cell harness-eval/<h>:sas-<rung> and leaves cells without a rung as they were', () => {
    expect(skillArmImage({ harness: 'pi', skill_arm: 'native', rung: 351 })).toBe('harness-eval/pi:sas-351');
    expect(skillArmImage({ harness: 'claude-code', skill_arm: 'resolver-on', rung: 1500 })).toBe('harness-eval/claude-code:sas-1500');
    expect(skillArmImage({ harness: 'codex', skill_arm: 'native' })).toBe('harness-eval/codex:skills-kit');
    expect(skillArmImage({ harness: 'codex', rung: 100 })).toBeUndefined();
  });
  test('--skip-build reuses an image only when its labels name the requested gbrain commit and catalog, and build-kit writes both', () => {
    const commit = 'c'.repeat(40), hash = 'a'.repeat(64);
    const d = mkdtempSync(join(tmp, 'reuse-'));
    const bin = join(d, 'bin'), log = join(d, 'docker.log');
    mkdirSync(bin);
    writeFileSync(join(bin, 'docker'), '#!/usr/bin/env bash\necho "$*" >> ' + JSON.stringify(log) + '\n[ "$1" = build ] && { cat >/dev/null; exit 0; }\ncase "${@: -1}" in\n' +
      '  *:sas-100) echo "sha256:same ' + commit + ' ' + hash + '" ;;\n  *:sas-351) echo "sha256:unlabelled <no value> ' + hash + '" ;;\n' +
      '  *:sas-700) echo "sha256:othergbrain ' + 'd'.repeat(40) + ' ' + hash + '" ;;\n  *:sas-1500) echo "sha256:othercatalog ' + commit + ' ' + 'b'.repeat(64) + '" ;;\n  *:sas-empty) echo "sha256:emptycatalog ' + commit + ' " ;;\n  *) exit 1 ;;\nesac\n', { mode: 0o755 });
    const env = { PATH: bin + ':/usr/bin:/bin', HOME: d };
    const reuse = spawnSync(process.execPath, ['-e', 'import { reusableImage } from ' + JSON.stringify(join(ROOT, 'scripts/skills-at-scale/shard-kit.ts')) + ';\n' +
      'console.log(JSON.stringify([...["100", "351", "700", "1500", "missing"].map((r) => reusableImage("harness-eval/codex:sas-" + r, ' + JSON.stringify(commit) + ', ' + JSON.stringify(hash) + ')), reusableImage("harness-eval/codex:sas-empty", ' + JSON.stringify(commit) + ', "")]));'], { encoding: 'utf8', env });
    expect(reuse.status, reuse.stderr).toBe(0);
    expect(JSON.parse(reuse.stdout)).toEqual(['sha256:same', null, null, null, null, 'sha256:emptycatalog']);
    expect(readFileSync(log, 'utf8')).toContain('harness-eval.sas-gbrain');
    const kit = join(d, 'kit');
    mkdirSync(join(kit, 'bin'), { recursive: true });
    writeFileSync(join(kit, 'bin', 'sas-arm'), 'arm');
    writeFileSync(join(kit, 'kit.json'), JSON.stringify({ gbrain_tag: 'v0', gbrain_version: '0', gbrain_commit: commit, catalog_hash: hash }));
    const build = spawnSync(process.execPath, ['-e', 'import { buildImages } from ' + JSON.stringify(join(ROOT, 'scripts/skills-at-scale/build-kit.ts')) + ';\nbuildImages(' + JSON.stringify(kit) + ', ["codex"], "100");'], { encoding: 'utf8', env });
    expect(build.status, build.stderr).toBe(0);
    const built = readFileSync(log, 'utf8').split('\n').find((l) => l.startsWith('build') && l.includes('-t harness-eval/codex:sas-100'))!;
    expect(built).toContain('--label harness-eval.sas-catalog=' + hash);
    expect(built).toContain('--label harness-eval.sas-gbrain=' + commit);
  });
});
