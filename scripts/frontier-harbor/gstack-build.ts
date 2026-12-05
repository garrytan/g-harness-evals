#!/usr/bin/env bun
// The build step of the gstack arms, vm-run.sh's step before any lease:
//
//   bun scripts/frontier-harbor/gstack-build.ts --prereg <prereg.json> --name <shard> --run <run root> [--home <dir>]
//
// For every gstack cell of the shard it builds the arm with gstack-arm.ts's builder, checks the lock against the
// preregistered one and the tree against the container, and writes <run>/gstack/cells/<cell>.json, the manifest
// agents.py reads. A lock mismatch exits HE-FRONTIER-009; a gstack refusal, a failed builder or an unresolved path exits
// HE-FRONTIER-008. It loads the plan with plan.ts, so it stays out of the public copy with plan.ts.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { RunnerError } from '../../runner/errors.ts';
import { ABSENT, buildHost, checkLock, harborSkillFiles, HOST_OF, layout, loadRuntime, LOCK_CODE, publishedFiles, readArm, refusal, REFUSAL_CODE, SIDE_EFFECTS, specFail, straySkillFiles, treeUnresolved, type Manifest } from './gstack-arm.ts';
import { GSTACK_HOSTS, lockSkills, type Lock } from './gstack-names.ts';
import { hostUnlisted } from './gstack-singles.ts';
import { isAblationArm, loadPlan, type AblationGstack } from './plan.ts';

const REPO = resolve(import.meta.dir, '../..');

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const flag = (n: string) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : undefined);
  const need = (n: string) => flag(n) ?? specFail('gstack-build.ts needs ' + n);
  try {
  const plan = loadPlan(resolve(need('--prereg')));
  const shard = plan.shards.find((s) => s.name === need('--name')) ?? specFail('shard ' + need('--name') + ' is not a shard of the preregistration');
  const cells = plan.cells.filter((c): c is typeof c & { gstack: AblationGstack } => shard.cells.includes(c.id) && isAblationArm(c.gstack));
  const runRoot = resolve(need('--run'));
  const rt = loadRuntime();
  const home = flag('--home') ?? rt.home;
  const pin = plan.prereg.gstack_pin!;
  mkdirSync(join(runRoot, 'gstack', 'cells'), { recursive: true });
  for (const host of GSTACK_HOSTS) {
    const mine = cells.filter((c) => HOST_OF[c.harness] === host);
    if (!mine.length) continue;
    const out = join(runRoot, 'gstack', host);
    const built = mine.filter((c) => c.gstack!.spec !== 'none');
    if (built.length) buildHost({ pin, rt, host, home, out, runtime: true, arms: [...new Map(built.map((c) => [c.gstack!.arm, { id: c.gstack!.arm, spec: c.gstack!.spec, keep: true }])).values()], log: join(runRoot, 'gstack', 'build.log') });
    const l = layout(host, home);
    const read = (f: string) => (existsSync(join(out, f)) ? readFileSync(join(out, f), 'utf8').trim() : null);
    for (const c of mine) {
      const g = c.gstack!;
      const none = g.spec === 'none';
      const expected = JSON.parse(readFileSync(resolve(REPO, g.lock), 'utf8')) as Lock;
      const res = readArm(out, g.arm, g.spec, host);
      if ('refusal' in res) throw refusal(g.arm, g.spec, res.refusal, res.exit);
      checkLock(expected, res.lock, g);
      if (!none) {
        if (read('runtime.commit') !== pin.commit) throw new RunnerError(LOCK_CODE, 'gstack arm ' + g.arm + ': the built checkout is at ' + read('runtime.commit') + ', not gstack_pin ' + pin.commit + '. ' + SIDE_EFFECTS);
        if (read('home') !== home) throw new RunnerError(LOCK_CODE, 'gstack arm ' + g.arm + ': the builder ran with HOME ' + read('home') + ', not ' + home + '. ' + SIDE_EFFECTS);
        const bad = treeUnresolved(out, g.arm, l);
        if (bad.length) throw new RunnerError(REFUSAL_CODE, 'gstack arm ' + g.arm + ' (spec ' + g.spec + '): the tree names ' + bad.length + ' path(s) the container will not have (first: ' + bad[0]!.path + ' in ' + bad[0]!.in + '). ' + SIDE_EFFECTS);
        const stray = straySkillFiles(out, g.arm, l, harborSkillFiles(res.lock, host));
        if (stray.length) throw new RunnerError(REFUSAL_CODE, 'gstack arm ' + g.arm + ' (spec ' + g.spec + '): the published skills folder holds ' + stray.length + ' SKILL.md file(s) the lock does not list, which the host would list as extra skills (first: ' + stray[0] + '). ' + SIDE_EFFECTS);
      }
      const unlisted = none ? [] : hostUnlisted(join(out, 'arms', g.arm, 'tree') + l.tree, res.lock, host);
      const manifest: Manifest = {
        schema: 'frontier-harbor-gstack-arm/1', cell: c.id, arm: g.arm, spec: g.spec, spec_sha256: g.spec_sha256, lock: g.lock, host,
        gstack_commit: pin.commit, gstack_version: res.lock.gstack_version ?? null, bun_version: none ? null : read('runtime.bun'),
        home, layout: none ? null : l,
        uploads: none ? [] : [{ src: join(out, 'runtime'), dst: '/' }, { src: join(out, 'arms', g.arm, 'tree'), dst: '/' }],
        files: none ? [] : publishedFiles(res.lock, l),
        harbor_skill_files: none ? [] : harborSkillFiles(res.lock, host),
        expected_skills: lockSkills(res.lock),
        unlisted,
        expected_listed: lockSkills(res.lock).filter((s) => !unlisted.includes(s)),
        eval_env: none ? {} : Object.fromEntries(Object.entries(rt.eval_env).map(([k, v]) => [k, v.replace('<run_id>', plan.prereg.run_id)])),
        absent: none ? ABSENT(home) : [],
      };
      writeFileSync(join(runRoot, 'gstack', 'cells', c.id + '.json'), JSON.stringify(manifest, null, 2) + '\n');
      console.log('gstack arm ' + g.arm + ' for cell ' + c.id + ' (' + host + '): ' + manifest.expected_skills.length + ' skill(s), spec_sha256 ' + g.spec_sha256.slice(0, 12) + ', lock matches');
    }
  }
  } catch (e) {
    if (e instanceof RunnerError) { console.error(e.message); process.exit(e.exit); }
    throw e;
  }
}
