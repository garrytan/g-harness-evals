// gstack-build.ts, the step vm-run.sh runs before any lease, spawned against the committed preregistration
// with a scrubbed environment and a stub docker on PATH, so no image is built and no model is called.
//
// Value: protects=an unknown --name exits 2 with HE-FRONTIER-005 and writes nothing; fails_when=the shard lookup's specFail
//   fallback or the RunnerError exit path is dropped; why_new=no test spawned gstack-build.ts; seam=none;
//   no_claim=vm-run.sh's handling of the exit (stub docker; unit only)
// Value: protects=a none-arm shard writes cells/<cell>.json with no uploads and the ABSENT paths, without calling docker;
//   fails_when=none cells are built or skipped, or the manifest drops absent; why_new=agents.py's manifest contract was
//   untested; seam=none; no_claim=agents.py's install of the manifest
// Value: protects=a built checkout off gstack_pin exits HE-FRONTIER-009; fails_when=the runtime.commit check is removed or
//   inverted; why_new=checkLock tests never reach main(); seam=none; no_claim=a real gstack builder image (stub docker)
// Value: protects=a builder HOME other than --home exits HE-FRONTIER-009; fails_when=the home check is removed;
//   why_new=untested; seam=none; no_claim=a real gstack builder image (stub docker)
import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dir, '..');
const RUN = 'docs/benchmarks/2026-11-10-gstack-skill-ablation';
const PREREG = join(ROOT, RUN, 'prereg-harbor.json');
const PIN = (JSON.parse(readFileSync(PREREG, 'utf8')) as { gstack_pin: { commit: string } }).gstack_pin.commit;
const HOME = '/home/agent';
const tmp = mkdtempSync(join(tmpdir(), 'frontier-gstack-build-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function build(name: string, fake: { commit?: string; home?: string } = {}) {
  const run = mkdtempSync(join(tmp, 'run-'));
  const bin = join(run, 'bin');
  const log = join(run, 'docker.log');
  mkdirSync(bin);
  writeFileSync(join(bin, 'docker'), `#!/bin/sh
echo "$*" >> '${log}'
[ "$1" = image ] && exit 0
[ "$1" = run ] || exit 1
out=""
while [ $# -gt 0 ]; do [ "$1" = -v ] && out="\${2%:/out}"; shift; done
mkdir -p "$out/arms/full/tree"
echo '${fake.commit ?? PIN}' > "$out/runtime.commit"
echo '${fake.home ?? HOME}' > "$out/home"
cp '${join(ROOT, RUN, 'locks/claude/full.lock.json')}' "$out/arms/full/loadout.lock.json"
`);
  chmodSync(join(bin, 'docker'), 0o755);
  const r = spawnSync('env', ['-i', 'PATH=' + bin + ':' + dirname(process.execPath) + ':/usr/bin:/bin', 'HOME=' + tmp,
    process.execPath, join(ROOT, 'scripts/frontier-harbor/gstack-build.ts'), '--prereg', PREREG, '--name', name, '--run', run, '--home', HOME], { cwd: ROOT, encoding: 'utf8' });
  return { status: r.status, stderr: r.stderr, run, docker: existsSync(log) ? readFileSync(log, 'utf8') : '' };
}

describe('gstack-build.ts', () => {
  test('a --name that is not a shard exits 2 with HE-FRONTIER-005 and writes no manifest', () => {
    const r = build('no-such-shard');
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('HE-FRONTIER-005');
    expect(r.stderr).toContain('no-such-shard is not a shard');
    expect(existsSync(join(r.run, 'gstack'))).toBe(false);
  });

  test('a none-arm shard writes its manifest with the absent paths and never calls docker', () => {
    const r = build('opus-none');
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(r.docker).toBe('');
    const m = JSON.parse(readFileSync(join(r.run, 'gstack/cells/opus-none.json'), 'utf8'));
    expect(m).toMatchObject({ schema: 'frontier-harbor-gstack-arm/1', cell: 'opus-none', arm: 'none', spec: 'none', host: 'claude', gstack_commit: PIN, home: HOME, layout: null, uploads: [], files: [], bun_version: null, eval_env: {} });
    expect(m.absent).toContain(HOME + '/.claude/skills/gstack');
    expect(m.absent).toContain(HOME + '/.local/share/gstack');
  });

  test('a built checkout off gstack_pin exits 2 with HE-FRONTIER-009 and writes no manifest', () => {
    const r = build('opus-full', { commit: '0'.repeat(40) });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('HE-FRONTIER-009');
    expect(r.stderr).toContain('not gstack_pin ' + PIN);
    expect(r.docker).toContain('run ');
    expect(existsSync(join(r.run, 'gstack/cells/opus-full.json'))).toBe(false);
  });

  test('a builder HOME other than --home exits 2 with HE-FRONTIER-009', () => {
    const r = build('opus-full', { home: '/root' });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('HE-FRONTIER-009');
    expect(r.stderr).toContain('HOME /root, not ' + HOME);
    expect(existsSync(join(r.run, 'gstack/cells/opus-full.json'))).toBe(false);
  });

  test('the builder renders with the model and plan mode gstack-runtime.json names for the host', () => {
    const render = (JSON.parse(readFileSync(join(ROOT, 'scripts/frontier-harbor/gstack-runtime.json'), 'utf8')) as { render: { plan_mode: string; models: Record<string, string> } }).render;
    for (const [name, host] of [['opus-full', 'claude'], ['sol-full', 'codex']] as const) {
      const run = build(name).docker.split('\n').find((l) => l.startsWith('run '));
      expect(run).toContain(`gstack-arm-build --host ${host} --model ${render.models[host]} --plan-mode ${render.plan_mode} --out /out`);
    }
  });
});
