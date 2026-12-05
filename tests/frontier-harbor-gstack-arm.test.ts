// The gstack arms of the frontier Harbor path, keyless: loadout-spec parsing, the lock check and its error
// codes, the 64 single-removal renders per host committed in skills.json, where each host's tree goes (Harbor's
// skills_dir), that every absolute path a rendered tree names resolves inside what the container holds, the per-cell
// gstack block and gstack_pin in plan.ts, and task subsets.
import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ABSENT, ALLOWED_ABSENT, armSha, checkArm, checkLock, harborSkillFiles, inBundle, layout, namedPaths, noneLock, parseSpec, publishedFiles, refusal, refusalCode, specSha256, straySkillFiles, unresolvedPaths } from '../scripts/frontier-harbor/gstack-arm.ts';
import { agentsRun, bodyText, checkReasons, gstackListed, imageReport, parseListing, scrub, skillStartRow } from '../scripts/frontier-harbor/gstack-check.ts';
import { canonicalName, GSTACK_HOSTS, listedName, listedNames, lockSkills, nameMap, skillPath, type GstackHost, type Lock } from '../scripts/frontier-harbor/gstack-names.ts';
import { loadPin, sharedOrder } from '../scripts/frontier-harbor/materialize.ts';
import { checkShard, loadPlan, planTrials, shardJobs, stageTrials } from '../scripts/frontier-harbor/plan.ts';

const ROOT = resolve(import.meta.dir, '..');
const HERE = join(ROOT, 'scripts/frontier-harbor');
const RUN = 'docs/benchmarks/2026-11-10-gstack-skill-ablation';
const SKILLS = JSON.parse(readFileSync(join(ROOT, RUN, 'skills.json'), 'utf8')) as any;
const CATALOG = JSON.parse(readFileSync(join(HERE, 'gstack-catalog.json'), 'utf8')) as { commit: string; skills: string[]; pinned: string[] };
const lockOf = (host: string, arm: string) => JSON.parse(readFileSync(join(ROOT, RUN, 'locks', host, arm + '.lock.json'), 'utf8')) as Lock;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const tmp = mkdtempSync(join(tmpdir(), 'frontier-gstack-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const code = (fn: () => unknown) => { try { fn(); } catch (e) { return String((e as Error).message); } return 'no error'; };

describe('loadout specs', () => {
  test('none, full and sorted single-skill removals parse; anything else is refused with HE-FRONTIER-005', () => {
    expect(parseSpec('none')).toBeNull();
    expect(parseSpec('full')).toEqual([]);
    expect(parseSpec('full,-skill:investigate')).toEqual(['investigate']);
    expect(parseSpec('full,-skill:canary,-skill:retro')).toEqual(['canary', 'retro']);
    for (const bad of ['lite', 'full,-skill:retro,-skill:canary', 'full,-skill:a,-skill:a', 'full,+skill:x', 'full,-section:ship/review-army', 'full,', 'none,-skill:x', 'full,-skill:Bad']) {
      expect(code(() => parseSpec(bad))).toContain('HE-FRONTIER-005');
    }
  });
  test('an arm id must fit its spec', () => {
    checkArm('none', 'none');
    checkArm('full', 'full');
    checkArm('minus-review', 'full,-skill:review');
    checkArm('diet', 'full,-skill:canary,-skill:retro');
    for (const [arm, spec] of [['full', 'none'], ['minus-review', 'full,-skill:retro'], ['minus-review', 'full'], ['diet', 'full'], ['lite', 'full']]) {
      expect(code(() => checkArm(arm!, spec!))).toContain('HE-FRONTIER-005');
    }
  });
  test('spec_sha256 is sha256 of the spec text, the rule gstack writes into its locks; full falls back to it', () => {
    expect(specSha256('full,-skill:review')).toBe(sha('full,-skill:review'));
    const full = lockOf('claude', 'full');
    expect(full.spec).toBe('full');
    expect(full.spec_sha256).toBeNull();
    expect(armSha(full)).toBe(sha('full'));
    expect(armSha(lockOf('codex', 'none'))).toBe(sha('none'));
  });
});

describe('the lock check', () => {
  const full = lockOf('claude', 'full');
  const cell = { arm: 'full', spec: 'full', spec_sha256: sha('full') };
  test('the same lock passes', () => { checkLock(full, structuredClone(full), cell); });
  test('a changed file fails HE-FRONTIER-009 naming the arm, the spec, both spec_sha256 values and the first differing file', () => {
    const other = structuredClone(full);
    other.files[3]!.sha256 = '0'.repeat(64);
    const m = code(() => checkLock(full, other, cell));
    expect(m).toStartWith('HE-FRONTIER-009 gstack arm full (spec full)');
    expect(m).toContain('expected spec_sha256 ' + sha('full') + ', actual ' + sha('full'));
    expect(m).toContain('first differing file ' + full.files[3]!.path);
    expect(m).toContain('Side effects: none');
  });
  test('a lock for another spec, a missing file or another install root fails', () => {
    const minus = { ...structuredClone(full), spec: 'full,-skill:retro', spec_sha256: sha('full,-skill:retro') };
    expect(code(() => checkLock(full, minus, cell))).toContain('actual ' + sha('full,-skill:retro'));
    const short = structuredClone(full); short.files.pop();
    expect(code(() => checkLock(full, short, cell))).toContain('actual absent');
    const moved = { ...structuredClone(full), install_root: '/opt/alt/.local/share/gstack' };
    expect(code(() => checkLock(full, moved, cell))).toContain('install_root');
    expect(code(() => checkLock(full, full, { ...cell, spec_sha256: sha('none') }))).toContain('HE-FRONTIER-009');
  });
  test('a gstack refusal passes through as HE-FRONTIER-008 with the arm id and gstack\'s own line', () => {
    const stderr = 'MODULE_PINNED: skill:ship holds pinned section:ship/review-army and can never be excluded; fix: drop -skill:ship from the spec\n';
    const e = refusal('minus-ship', 'full,-skill:ship', stderr, 2);
    expect(e.code).toBe('HE-FRONTIER-008');
    expect(e.exit).not.toBe(0);
    expect(e.message).toStartWith('HE-FRONTIER-008 gstack arm minus-ship (spec full,-skill:ship): gstack refused the render (exit 2): MODULE_PINNED: skill:ship');
    expect(refusalCode(stderr)).toBe('MODULE_PINNED');
  });
  test('docs/errors.md has both codes with anchors', () => {
    const doc = readFileSync(join(ROOT, 'docs/errors.md'), 'utf8');
    for (const c of ['008', '009']) expect(doc).toContain('<a id="he-frontier-' + c + '"></a>HE-FRONTIER-' + c + ' |');
  });
});

describe('the 64 single removals at the pin (skills.json)', () => {
  test('skills.json is for the catalog\'s pin and covers every skill on every host', () => {
    expect(SKILLS.gstack_pin).toEqual({ repo: 'garrytan/gstack', commit: CATALOG.commit });
    expect(CATALOG.skills.length).toBe(64);
    expect(Object.keys(SKILLS.skills).sort()).toEqual(CATALOG.skills);
    for (const s of CATALOG.skills) for (const h of GSTACK_HOSTS) expect(SKILLS.skills[s][h].single_removal.spec).toBe('full,-skill:' + s);
  });
  test('ship, gstack and gstack-upgrade are pinned and qa is unsafe to remove, on every host', () => {
    for (const h of GSTACK_HOSTS) {
      for (const s of ['ship', 'gstack', 'gstack-upgrade']) expect(SKILLS.skills[s][h].single_removal.refusal).toBe('MODULE_PINNED');
      expect(SKILLS.skills.qa[h].single_removal.refusal).toBe('MODULE_EXCLUSION_UNSAFE');
    }
  });
  test('every rendered single removal carries gstack\'s spec_sha256, the rule this path checks', () => {
    for (const s of CATALOG.skills) for (const h of GSTACK_HOSTS) {
      const r = SKILLS.skills[s][h].single_removal;
      if (r.refusal) { expect(r.refusal).toMatch(/^MODULE_/); continue; }
      expect(r.spec_sha256).toBe(sha('full,-skill:' + s));
      expect(r.lock_sha256).toMatch(/^[0-9a-f]{64}$/);
    }
  });
  test('the names of each host\'s full lock are the names its rendered frontmatter gave, and the host lists all but its unlisted', () => {
    for (const h of GSTACK_HOSTS) {
      const lock = lockOf(h, 'full');
      const rendered = Object.entries(SKILLS.skills).filter(([, v]: any) => v[h].rendered_as).map(([s, v]: any) => [v[h].rendered_as as string, s]);
      expect(listedNames(lock, h)).toEqual(rendered.map((r) => r[0]!).sort());
      const map = nameMap(lock, h);
      for (const [name, s] of rendered) { expect(map.get(name!)).toBe(s); expect(listedName(s!, h)).toBe(name); expect(canonicalName(name!, h)).toBe(s); expect(SKILLS.skills[s!][h].path).toBe(skillPath(s!, h)); }
      expect(lockSkills(lock)).toEqual(rendered.map((r) => r[1]!).sort());
      expect(SKILLS.hosts[h].full.rendered).toBe(rendered.length);
      expect(SKILLS.hosts[h].full.listed).toBe(rendered.length - SKILLS.hosts[h].unlisted.length);
      for (const s of SKILLS.hosts[h].unlisted) { expect(SKILLS.skills[s][h].listed_as).toBeNull(); expect(SKILLS.skills[s][h].rendered_as).toBe(listedName(s, h)); }
      expect(lockSkills(lockOf(h, 'none'))).toEqual([]);
    }
    expect(SKILLS.hosts.claude.unlisted).toEqual(['land-and-deploy', 'modernize']);
    expect(SKILLS.hosts.codex.unlisted).toEqual([]);
    expect(SKILLS.hosts.hermes.unlisted).toEqual([]);
    expect(nameMap(lockOf('claude', 'full'), 'claude').get('review')).toBe('review');
    expect(nameMap(lockOf('claude', 'full'), 'claude').get('gstack')).toBe('gstack');
    expect(nameMap(lockOf('hermes', 'full'), 'hermes').get('gstack-review')).toBe('review');
    expect(nameMap(lockOf('hermes', 'full'), 'hermes').get('gstack-upgrade')).toBe('gstack-upgrade');
    const codex = nameMap(lockOf('codex', 'full'), 'codex');
    expect([codex.get('review'), codex.get('gstack-review'), codex.get('gstack-upgrade'), codex.get('gstack')]).toEqual(['review', 'review', 'gstack-upgrade', 'gstack']);
    expect([canonicalName('gstack-review', 'codex'), canonicalName('review', 'codex'), canonicalName('gstack-upgrade', 'codex')]).toEqual(['review', 'review', 'gstack-upgrade']);
  });
  test('listing bytes are name plus listed description, Hermes cut at 57 characters', () => {
    for (const h of GSTACK_HOSTS) {
      const sum = Object.values(SKILLS.skills).reduce((n: number, v: any) => n + (v[h].listing_bytes ?? 0), 0);
      expect(sum).toBe(SKILLS.hosts[h].full.listing_bytes);
    }
    for (const v of Object.values(SKILLS.skills) as any[]) if (v.hermes.listing_bytes) expect(v.hermes.listing_bytes).toBeLessThanOrEqual(v.hermes.listed_as.length + 60 * 3);
  });
});

describe('where each host\'s tree goes', () => {
  test('Harbor\'s skills_dir per host, and the folder Harbor copies it to', () => {
    expect(layout('claude', '/root')).toMatchObject({ tree: '/root/.claude/skills', skills_dir: '/root/.claude/skills', harbor_target: '$CLAUDE_CONFIG_DIR/skills', checkout: '/root/.local/share/gstack', bun: '/root/.bun/bin/bun' });
    expect(layout('codex', '/root')).toMatchObject({ tree: '/root/.gstack/arms/codex', skills_dir: '/root/.gstack/arms/codex/.agents/skills', harbor_target: '$HOME/.agents/skills' });
    expect(layout('hermes', '/root')).toMatchObject({ tree: '/root/.gstack/arms/hermes', skills_dir: '/root/.gstack/arms/hermes-skills', harbor_target: '/tmp/hermes/skills' });
    expect(code(() => layout('claude', 'root'))).toContain('HE-FRONTIER-005');
  });
  test('every listed SKILL.md is a published file under skills_dir, and Harbor\'s copy must leave it in the target', () => {
    for (const h of GSTACK_HOSTS) {
      const lock = lockOf(h, 'full');
      const l = layout(h, '/root');
      const files = new Set(publishedFiles(lock, l).map((f) => f.path));
      const want = harborSkillFiles(lock, h);
      expect(want.length).toBe(lockSkills(lock).length);
      for (const f of want) expect(files.has(l.skills_dir + '/' + f)).toBe(true);
      expect(publishedFiles(lock, l).every((f) => f.path.startsWith(l.tree + '/') || f.path.startsWith(l.skills_dir + '/'))).toBe(true);
    }
    expect(harborSkillFiles(lockOf('claude', 'full'), 'claude')).toContain('gstack/SKILL.md');
    expect(harborSkillFiles(lockOf('codex', 'full'), 'codex')).toContain('gstack-review/SKILL.md');
    expect(harborSkillFiles(lockOf('hermes', 'full'), 'hermes')).toContain('gstack/gstack-review/SKILL.md');
    expect(publishedFiles(noneLock('claude'), layout('claude', '/root'))).toEqual([]);
  });
  test('frontier_settings.py: a gstack cell gets the eval markers, the copy check names the target, the none arm checks absence', () => {
    const m = { arm: 'full', spec: 'full', spec_sha256: sha('full'), lock: RUN + '/locks/codex/full.lock.json', host: 'codex', home: '/root', layout: layout('codex', '/root'), files: [{ path: '/root/.gstack/arms/codex/.agents/skills/gstack/SKILL.md', sha256: 'a'.repeat(64) }], harbor_skill_files: ['gstack/SKILL.md'], eval_env: { GSTACK_EVAL_DIR: '/tmp/gstack-eval', EVALS_RUN_ID: 'r' }, bun_version: '1.4.2', gstack_commit: CATALOG.commit, gstack_version: '1.98.0.0', expected_skills: ['gstack'], absent: ['/root/.local/share/gstack'] };
    const py = 'import json,sys; sys.path.insert(0, sys.argv[1]); import frontier_settings as f; m=json.loads(sys.argv[2]); e=f.container_env("codex","openai:gpt-6.1-sol","http://x/s/openai","tok",m); print(json.dumps({"env": {k: e[k] for k in ("GSTACK_EVAL_DIR","EVALS_RUN_ID")}, "plain": "GSTACK_EVAL_DIR" in f.container_env("codex","openai:gpt-6.1-sol","http://x/s/openai","tok"), "copy": f.gstack_copy_check(m), "verify": f.gstack_verify_script(m), "absent": f.gstack_absent_script(m), "root": f.gstack_root_script(m, "1000"), "settings": f.gstack_settings(m)["arm"]}))';
    const r = spawnSync('python3', ['-c', py, HERE, JSON.stringify(m)], { env: { PATH: process.env.PATH ?? '/usr/bin:/bin' }, encoding: 'utf8' });
    expect(r.status).toBe(0);
    const o = JSON.parse(r.stdout);
    expect(o.env).toEqual({ GSTACK_EVAL_DIR: '/tmp/gstack-eval', EVALS_RUN_ID: 'r' });
    expect(o.plain).toBe(false);
    expect(o.copy).toContain('$HOME/.agents/skills/$f');
    expect(o.copy).toContain('/logs/agent/gstack-skills-copy.txt');
    expect(o.verify).toContain('sha256sum -c --quiet --strict');
    expect(o.verify).toContain('/root/.local/share/gstack/.git/HEAD');
    expect(o.root).toContain('ln -sf /root/.bun/bin/bun /usr/local/bin/bun');
    expect(o.root).toContain('chown -R 1000');
    expect(o.absent).toContain('/root/.local/share/gstack');
    expect(o.settings).toBe('full');
  });
  test('the none arm\'s absent check finds Codex and Hermes gstack-<dir> skills, and a check that did not finish is not clean', () => {
    const home = join(tmp, 'absent-home');
    mkdirSync(join(home, '.agents/skills/gstack-review'), { recursive: true });
    writeFileSync(join(home, '.agents/skills/gstack-review/SKILL.md'), 'x');
    mkdirSync(join(home, '.hermes/skills/gstack-qa'), { recursive: true });
    const m = { absent: ABSENT(home) };
    const py = 'import json,subprocess,sys; sys.path.insert(0, sys.argv[1]); import frontier_settings as f; m=json.loads(sys.argv[2]); r=subprocess.run(["bash","-c",f.gstack_absent_script(m)],capture_output=True,text=True,env={"HOME":sys.argv[3],"PATH":"/usr/bin:/bin"})\n'
      + 'def t(rc, out):\n  try: return f.gstack_absent_found(m, rc, out)\n  except RuntimeError as e: return str(e)\n'
      + 'print(json.dumps({"found": t(r.returncode, r.stdout), "failed": t(1, r.stdout), "silent": t(0, None), "clean": t(0, "checked %d\\n" % len(m["absent"]))}))';
    const r = spawnSync('python3', ['-c', py, HERE, JSON.stringify(m), home], { env: { PATH: process.env.PATH ?? '/usr/bin:/bin' }, encoding: 'utf8' });
    expect(r.status).toBe(0);
    const o = JSON.parse(r.stdout);
    expect(o.found).toEqual([home + '/.agents/skills/gstack-review', home + '/.hermes/skills/gstack-qa']);
    expect(o.failed).toStartWith('HE-FRONTIER-009 gstack arm none: the no-gstack check did not finish (exit 1)');
    expect(o.silent).toStartWith('HE-FRONTIER-009');
    expect(o.clean).toEqual([]);
  });
});

describe('absolute paths in a rendered tree', () => {
  test('namedPaths expands ~, $HOME and $GSTACK_ROOT and keeps only paths under the install', () => {
    const l = layout('claude', '/root');
    const text = 'Run ~/.claude/skills/gstack/bin/gstack-skill-start, read /root/.claude/skills/review/sections/a.md. $GSTACK_ROOT/bin/x and $HOME/.local/share/gstack/ETHOS.md; not ~/.gstack/projects/foo or /tmp/x or /usr/bin/env.';
    expect(namedPaths(text, l)).toEqual(['/root/.claude/skills/gstack/bin/gstack-skill-start', '/root/.claude/skills/review/sections/a.md', '/root/.local/share/gstack/ETHOS.md', '/root/.local/share/gstack/bin/x']);
  });
  test('inBundle follows links whose targets are container paths into the runtime upload', () => {
    const tree = join(tmp, 'tree'), rt = join(tmp, 'runtime');
    mkdirSync(join(tree, 'root/.claude/skills/gstack'), { recursive: true });
    mkdirSync(join(rt, 'root/.local/share/gstack/bin'), { recursive: true });
    writeFileSync(join(rt, 'root/.local/share/gstack/bin/gstack-skill-start'), '#!/bin/sh\n');
    symlinkSync('/root/.local/share/gstack/bin', join(tree, 'root/.claude/skills/gstack/bin'));
    expect(inBundle('/root/.claude/skills/gstack/bin/gstack-skill-start', [tree, rt])).toBe(join(rt, 'root/.local/share/gstack/bin/gstack-skill-start'));
    expect(inBundle('/root/.claude/skills/gstack/bin/missing', [tree, rt])).toBeNull();
    const l = layout('claude', '/root');
    const bad = unresolvedPaths([{ path: 'x.md', text: 'run ~/.claude/skills/gstack/bin/gstack-skill-start then ~/.claude/skills/gstack/bin/nope' }], l, (p) => inBundle(p, [tree, rt]));
    expect(bad).toEqual([{ path: '/root/.claude/skills/gstack/bin/nope', in: 'x.md' }]);
  });
  test('a SKILL.md the lock does not list, reachable through a link in the published skills folder, is found (Codex lists every depth, Claude Code one level)', () => {
    const out = join(tmp, 'stray'), tree = join(out, 'arms', 'full', 'tree'), rt = join(out, 'runtime');
    const cx = layout('codex', '/root');
    mkdirSync(join(tree, cx.skills_dir.slice(1), 'gstack-review'), { recursive: true });
    mkdirSync(join(tree, cx.skills_dir.slice(1), 'gstack'), { recursive: true });
    writeFileSync(join(tree, cx.skills_dir.slice(1), 'gstack-review', 'SKILL.md'), '---\nname: review\n---\n');
    mkdirSync(join(rt, 'root/.local/share/gstack/qa'), { recursive: true });
    writeFileSync(join(rt, 'root/.local/share/gstack/qa/SKILL.md'), '---\nname: qa\n---\n');
    symlinkSync('/root/.local/share/gstack/qa', join(tree, cx.skills_dir.slice(1), 'gstack', 'qa'));
    expect(straySkillFiles(out, 'full', cx, ['gstack-review/SKILL.md'])).toEqual(['gstack/qa/SKILL.md']);
    const cl = layout('claude', '/root');
    mkdirSync(join(tree, cl.skills_dir.slice(1), 'gstack'), { recursive: true });
    symlinkSync('/root/.local/share/gstack/qa', join(tree, cl.skills_dir.slice(1), 'gstack', 'qa'));
    writeFileSync(join(tree, cl.skills_dir.slice(1), 'gstack', 'SKILL.md'), '---\nname: gstack\n---\n');
    expect(straySkillFiles(out, 'full', cl, ['gstack/SKILL.md'])).toEqual([]);
    expect(straySkillFiles(out, 'full', cl, [])).toEqual(['gstack/SKILL.md']);
  });
  test('every absolute path each host\'s full render names resolves in its uploaded runtime and tree (checked at the build, recorded in skills.json)', () => {
    for (const h of GSTACK_HOSTS) {
      expect(SKILLS.hosts[h].path_check.markdown_files).toBeGreaterThan(100);
      expect(SKILLS.hosts[h].path_check.unresolved).toEqual([]);
      expect(SKILLS.hosts[h].install_root).toBe('/root/.local/share/gstack');
    }
    expect(ALLOWED_ABSENT.every((a) => a.reason.length > 20)).toBe(true);
  });
});

describe('the install check\'s first requests (tests/fixtures/frontier-harbor-gstack, scrubbed)', () => {
  const FIX = join(ROOT, 'tests/fixtures/frontier-harbor-gstack');
  const listing = (host: GstackHost, arm: string) => parseListing(bodyText((JSON.parse(readFileSync(join(FIX, host + '-' + arm + '-first-request.json'), 'utf8')) as { body: unknown }).body), host);
  test('each host lists exactly the lock\'s skills, less the ones it does not list, once each; the none arm lists no gstack name', () => {
    for (const h of GSTACK_HOSTS) {
      const none = listing(h, 'none');
      expect(none.length).toBeGreaterThan(0);
      const names = new Set(CATALOG.skills.map((s) => listedName(s, h)));
      expect(none.filter((l) => names.has(l.name) && !(h === 'hermes' && l.where !== 'gstack'))).toEqual([]);
      for (const arm of ['full', 'minus-retro']) {
        const lock = arm === 'full' ? lockOf(h, 'full') : lockOf(h, 'minus-retro');
        const got = gstackListed(listing(h, arm), none).map((l) => canonicalName(l.name, h));
        const want = lockSkills(lock).filter((s) => !SKILLS.hosts[h].unlisted.includes(s));
        expect(got.length).toBe(new Set(got).size);
        expect([...got].sort()).toEqual(want);
      }
    }
  });
  test('the router is listed on every host, retro is gone from minus-retro, and Claude Code hides land-and-deploy and modernize', () => {
    const cl = listing('claude', 'full').map((l) => l.name);
    expect(cl).toContain('gstack');
    expect(cl).not.toContain('land-and-deploy');
    expect(listing('codex', 'full').map((l) => l.name)).toContain('land-and-deploy');
    expect(listing('hermes', 'full').filter((l) => l.where === 'gstack').map((l) => l.name)).toContain('gstack');
    for (const h of GSTACK_HOSTS) expect(gstackListed(listing(h, 'minus-retro'), listing(h, 'none')).map((l) => canonicalName(l.name, h))).not.toContain('retro');
  });
  test('the fixtures hold no credential-shaped string', () => {
    for (const f of readdirSync(FIX).filter((x) => x.endsWith('-first-request.json'))) expect(scrub(readFileSync(join(FIX, f), 'utf8'))).toBe(readFileSync(join(FIX, f), 'utf8'));
  });
});

describe('plan.ts: gstack cells and task subsets', () => {
  const base = () => JSON.parse(readFileSync(join(ROOT, 'tests/fixtures/frontier-harbor/prereg.json'), 'utf8')) as any;
  let n = 0;
  const write = (p: any) => { const f = join(tmp, 'prereg-' + ++n + '.json'); writeFileSync(f, JSON.stringify(p)); return f; };
  const gcell = (id: string, arm: string, spec: string, host = 'claude', harness = 'claude-code', model = 'anthropic:claude-opus-5-5') => ({ id, model, harness, attempts: 1, tasks: { subset: 'tests/fixtures/frontier-harbor-gstack/subsets.json', key: harness === 'codex' ? 'sol' : 'opus' }, stage: 'core', priority: 3, gstack: { arm, spec, lock: RUN + '/locks/' + host + '/' + arm + '.lock.json', spec_sha256: sha(spec) } });
  const withGstack = (edit: (p: any) => void = () => {}) => {
    const p = base();
    p.gstack_pin = { repo: 'garrytan/gstack', commit: CATALOG.commit };
    p.cells.push(gcell('opus-cc-none', 'none', 'none'), gcell('opus-cc-full', 'full', 'full'), gcell('sol-codex-full', 'full', 'full', 'codex', 'codex', 'openai:gpt-6.1-sol'));
    p.shards[0].cells.push('opus-cc-none', 'opus-cc-full');
    p.shards[1].cells.push('sol-codex-full');
    edit(p);
    return write(p);
  };
  test('gstack cells of one model and harness differ by arm; a cell without gstack is a plain cell', () => {
    const plan = loadPlan(withGstack());
    expect(plan.prereg.gstack_pin!.commit).toBe(CATALOG.commit);
    expect(plan.cells.find((c) => c.id === 'opus-cc')!.gstack).toBeUndefined();
    expect(plan.cells.find((c) => c.id === 'opus-cc-full')!.gstack!.arm).toBe('full');
  });
  test('two cells with one model, harness and arm, a bad pin, a hash that is not the spec\'s, a lock for another host or a gstack cell on pi is refused', () => {
    const refuse = (edit: (p: any) => void, want: string) => expect(code(() => loadPlan(withGstack(edit)))).toContain(want);
    refuse((p) => { p.cells.push(gcell('opus-cc-full2', 'full', 'full')); p.shards[0].cells.push('opus-cc-full2'); }, 'same model and harness and gstack arm');
    refuse((p) => { p.gstack_pin.commit = 'abc'; }, 'gstack_pin must be');
    refuse((p) => { delete p.gstack_pin; }, 'needs the preregistration\'s top-level gstack_pin');
    refuse((p) => { p.cells[4].gstack.spec_sha256 = sha('none'); }, 'is not sha256 of the spec');
    refuse((p) => { p.cells[4].gstack.lock = RUN + '/locks/codex/full.lock.json'; }, 'ending in locks/claude/full.lock.json');
    refuse((p) => { p.cells[4].gstack.arm = 'minus-review'; }, 'does not fit spec');
    refuse((p) => { p.cells[2].gstack = gcell('x', 'full', 'full').gstack; }, 'arms run on claude-code, codex or hermes');
    for (const m of [(p: any) => { p.gstack_pin.commit = 'abc'; }]) expect(code(() => loadPlan(withGstack(m)))).toStartWith('HE-FRONTIER-005');
  });
  test('a subset cell runs the listed tasks in the shared order, and its jobs carry the gstack block and its manifest path', () => {
    const plan = loadPlan(withGstack());
    const want = sharedOrder(['train-fasttext', 'cobol-modernization', 'adaptive-rejection-sampler', 'chess-best-move'], plan.prereg.shared_order_seed);
    expect(plan.cells.find((c) => c.id === 'opus-cc-full')!.task_ids).toEqual(want);
    expect(want).toEqual(loadPin().shared_order.order.filter((t) => want.includes(t)));
    expect(plan.cells.find((c) => c.id === 'sol-codex-full')!.task_ids.length).toBe(3);
    const jobs = shardJobs(plan, 's1', '/run', 'http://127.0.0.1:8791');
    const j = jobs.find((x) => x.cell === 'opus-cc-full')!;
    const kw = (j.config as any).agents[0].kwargs;
    expect(kw.gstack).toEqual({ ...plan.cells.find((c) => c.id === 'opus-cc-full')!.gstack, manifest: '/run/gstack/cells/opus-cc-full.json' });
    expect((jobs.find((x) => x.cell === 'opus-cc')!.config as any).agents[0].kwargs.gstack).toBeUndefined();
    expect(planTrials(plan).filter((t) => t.cell === 'opus-cc-full').map((t) => t.task)).toEqual(want);
  });
  test('a subset with an unpinned task, a missing key or a wrong sha256 is refused with HE-FRONTIER-005', () => {
    const bad = (edit: (p: any) => void) => code(() => loadPlan(withGstack(edit)));
    expect(bad((p) => { p.cells[4].tasks.key = 'bad'; })).toMatch(/^HE-FRONTIER-005 .*not pinned tasks in scripts\/frontier-harbor\/pin.json \(first: not-a-pinned-task\)/);
    expect(bad((p) => { p.cells[4].tasks.key = 'haiku'; })).toContain('has no subsets.haiku.tasks list (keys: opus, sol, bad)');
    expect(bad((p) => { p.cells[4].tasks.sha256 = '0'.repeat(64); })).toContain('does not have the preregistered sha256');
    expect(bad((p) => { p.cells[4].tasks = { subset: 'tests/fixtures/frontier-harbor-gstack/none.json', key: 'opus' }; })).toContain('not found');
  });
  test('check-shard counts a subset cell\'s trials, and a trial already recorded is never run twice', () => {
    const plan = loadPlan(withGstack());
    const row = checkShard(plan, 's1', 250);
    const s1 = plan.cells.filter((c) => plan.shards[0]!.cells.includes(c.id));
    expect(row.trials).toBe(s1.reduce((n, c) => n + c.attempts * c.task_ids.length, 0));
    const ids = planTrials(plan).filter((t) => t.cell === 'opus-cc-full').map((t) => t.id);
    const j = shardJobs(plan, 's1', '/run', 'http://127.0.0.1:8791', loadPin(), { done: new Set(ids.slice(0, 3)) }).find((x) => x.cell === 'opus-cc-full')!;
    expect(j.tasks).toBe(1);
    expect((j.config as any).tasks.map((t: any) => t.path)).toEqual(['/run/tasks/' + plan.cells.find((c) => c.id === 'opus-cc-full')!.task_ids[3]]);
    expect(shardJobs(plan, 's1', '/run', 'http://x', loadPin(), { done: new Set(ids) }).some((x) => x.cell === 'opus-cc-full')).toBe(false);
  });
  test('a stage selects a subset or positions of a subset cell, and a trial still belongs to one stage', () => {
    const subsetSel = { attempts: [1], tasks: { subset: 'tests/fixtures/frontier-harbor-gstack/subsets.json', key: 'opus' } };
    const plan = loadPlan(withGstack((p) => { p.stages = [{ name: 'stage0', trials: { 'opus-cc-full': subsetSel, 'opus-cc-none': { attempts: [1], tasks: { from: 0, to: 2 } } } }]; }));
    const st = stageTrials(plan, 'stage0');
    expect(st.filter((t) => t.cell === 'opus-cc-full').length).toBe(4);
    expect(st.filter((t) => t.cell === 'opus-cc-none').map((t) => t.task)).toEqual(plan.cells.find((c) => c.id === 'opus-cc-none')!.task_ids.slice(0, 2));
    expect(code(() => loadPlan(withGstack((p) => { p.stages = [{ name: 'a', trials: { 'opus-cc-full': subsetSel } }, { name: 'b', trials: { 'opus-cc-full': subsetSel } }]; })))).toContain('belongs to one stage');
    expect(code(() => loadPlan(withGstack((p) => { p.stages = [{ name: 'a', trials: { 'opus-cc-full': { attempts: [1], tasks: { subset: 'tests/fixtures/frontier-harbor-gstack/subsets.json', key: 'sol' } } } }]; })))).toContain('are not tasks of the cell');
    expect(code(() => loadPlan(withGstack((p) => { p.stages = [{ name: 'a', trials: { 'opus-cc-full': { attempts: [1], tasks: { from: 0, to: 9 } } } }]; })))).toContain('positions of the cell\'s own task list [0, 4)');
  });
});

describe('gstack-check.ts', () => {
  test('the agent check passes only at vm-run exit 0, with a record per cell, complete accounting and no canary in any file', () => {
    const dir = join(tmp, 'gcheck-agents');
    mkdirSync(join(dir, 'trials/x'), { recursive: true });
    writeFileSync(join(dir, 'trials.jsonl'), ['a', 'b'].map((cell) => JSON.stringify({ cell })).join('\n') + '\n');
    writeFileSync(join(dir, 'accounting.json'), JSON.stringify({ complete: true }));
    writeFileSync(join(dir, 'canary.txt'), 'fake-provider-key-canary-0123');
    writeFileSync(join(dir, 'trials/x/leak.txt'), 'key=fake-provider-key-canary-0123');
    expect(agentsRun(dir, 1, ['a', 'b'])).toMatchObject({ canary_checked: true, canary_files: ['trials/x/leak.txt'], pass: false });
    writeFileSync(join(dir, 'trials/x/leak.txt'), 'clean');
    expect(agentsRun(dir, 1, ['a', 'b'])).toMatchObject({ vm_run_exit: 1, trial_records: 2, cells_without_record: [], accounting_complete: true, canary_files: [], reasons: ['agents: vm-run.sh exited 1'], pass: false });
    expect(agentsRun(dir, 0, ['a', 'b'])).toMatchObject({ reasons: [], pass: true });
    expect(agentsRun(dir, 6, ['a', 'b']).pass).toBe(false);
    expect(agentsRun(dir, 3, ['a', 'b']).reasons).toEqual(['agents: vm-run.sh exited 3']);
    expect(agentsRun(dir, null, ['a', 'b'])).toMatchObject({ reasons: ['agents: no vm-run.sh exit code was recorded'], pass: false });
    expect(agentsRun(dir, Number('x'), ['a', 'b'])).toMatchObject({ reasons: ['agents: no vm-run.sh exit code was recorded'], pass: false });
    expect(agentsRun(dir, 0, ['a', 'b', 'c'])).toMatchObject({ cells_without_record: ['c'], pass: false });
    writeFileSync(join(dir, 'accounting.json'), JSON.stringify({ complete: false }));
    expect(agentsRun(dir, 0, ['a', 'b']).pass).toBe(false);
  });
  test('the image probe records the bun and node an image ships without failing it', () => {
    const out = join(tmp, 'gcheck-images');
    mkdirSync(join(out, 'images'), { recursive: true });
    writeFileSync(join(out, 'images/list.txt'), 'a img-a@sha256:1\nb img-b@sha256:2\n');
    const base = 'home=/root\nuid=0\nbash=/bin/bash\nsha256sum=/usr/bin/sha256sum\ngit=/usr/bin/git\nbun=1.4.2\n';
    writeFileSync(join(out, 'images/a.txt'), base + 'image_bun=/usr/local/bin/bun 1.1.0\nimage_node=/usr/bin/node v20.1.0\n');
    writeFileSync(join(out, 'images/b.txt'), base + 'image_bun=\nimage_node=\n');
    expect(imageReport(out, '1.4.2')).toMatchObject({ probed: 2, ships_bun: [{ id: 'a', found: '/usr/local/bin/bun 1.1.0' }], ships_node: [{ id: 'a', found: '/usr/bin/node v20.1.0' }], cannot_install: [], pass: true });
    expect(imageReport(join(tmp, 'no-images'), '1.4.2')).toBeNull();
  });
  test('the skill start fails closed on an empty preamble, a capture that never listened, a missing exit or a packet that left', () => {
    const out = join(tmp, 'gcheck-skill-start');
    const ss = join(out, 'skill-start');
    mkdirSync(ss, { recursive: true });
    const listening = 'tcpdump: verbose output suppressed, use -v[v]... for full protocol decode\nlistening on any, link-type LINUX_SLL2 (Linux cooked v2), snapshot length 262144 bytes\n';
    const housekeeping = '2026-11-11 19:19:48.507130 eth0  M   IP6 fe80::1 > ff02::16: HBH ICMP6, multicast listener report v2, 2 group record(s), length 48\n';
    const write = (host: string, files: Record<string, string>) => { for (const [n, body] of Object.entries(files)) writeFileSync(join(ss, host + '.' + n), body); };
    const good = { 'preamble.sh': '_UPD=$(~/.claude/skills/gstack/bin/gstack-skill-start 2>/dev/null || true)\n', 'run1.exit': '0\n', 'run2.exit': '0\n', 'packets.txt': listening + housekeeping, 'run1.txt': 'BRANCH: main\n' };
    write('ok', good);
    expect(skillStartRow(out, 'ok')).toMatchObject({ exits: [0, 0], link_local_housekeeping: 1, packets: 0, reasons: [], pass: true });
    write('empty', { ...good, 'preamble.sh': '' });
    expect(skillStartRow(out, 'empty')).toMatchObject({ preamble: null, reasons: ['skill start (empty): no gstack-skill-start preamble was extracted from the review skill'], pass: false });
    write('deaf', { ...good, 'packets.txt': 'Error response from daemon: No such container: cap-claude-1\n' });
    expect(skillStartRow(out, 'deaf')).toMatchObject({ packets: 0, reasons: ['skill start (deaf): the tcpdump sidecar never started listening'], pass: false });
    write('exit', { ...good, 'run2.exit': '' });
    expect(skillStartRow(out, 'exit')).toMatchObject({ exits: [0, null], reasons: ['skill start (exit): the preamble exited 0 then unknown'], pass: false });
    write('leak', { ...good, 'packets.txt': listening + '2026-11-11 19:19:49.000000 eth0  Out IP 172.17.0.2.40000 > 140.82.112.3.443: Flags [S], length 0\n' });
    expect(skillStartRow(out, 'leak')).toMatchObject({ packets: 1, reasons: ['skill start (leak): 1 packet(s) left the container'], pass: false });
    expect(skillStartRow(out, 'missing')).toMatchObject({ pass: false });
    expect(skillStartRow(out, 'missing').reasons).toContain('skill start (missing): no packet capture was written');
  });
  test('a gstack arm whose none arm captured no request fails with a reason instead of crashing the report', () => {
    const out = join(tmp, 'gcheck-no-baseline');
    const run = join(out, 'agents/run');
    const prereg = JSON.parse(readFileSync(join(HERE, 'install-check-gstack-prereg.json'), 'utf8')) as { cells: Array<{ id: string }> };
    mkdirSync(join(run, 'gstack/cells'), { recursive: true });
    for (const c of prereg.cells) writeFileSync(join(run, 'gstack/cells', c.id + '.json'), JSON.stringify({ expected_listed: [], unlisted: [], harbor_skill_files: [] }));
    const capture = join(run, 'jobs/hermes-opus-full__a1/t1/proxy-capture');
    mkdirSync(capture, { recursive: true });
    const listing = '<available_skills>\n  autonomous-ai-agents:\n    - claude-code: Hermes built-in skill\n</available_skills>';
    writeFileSync(join(capture, 'proxy-requests.ndjson'), JSON.stringify({ route: 'anthropic', body: { system: listing } }) + '\n');
    const r = spawnSync('bun', [join(HERE, 'gstack-check.ts'), '--out', out, '--agents-rc', '0', '--images', 'none'], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: tmp } });
    expect(r.stderr).not.toContain('renders gstack skills');
    expect(r.status).toBe(1);
    const report = JSON.parse(readFileSync(join(out, 'gstack-check.json'), 'utf8')) as { cells: Record<string, unknown>; reasons: string[] };
    expect(report.cells['hermes-opus-full']).toMatchObject({ host: 'hermes', arm: 'full', pass: false, note: 'no none-baseline request for hermes' });
    expect(report.reasons).toContain('cell hermes-opus-full: failed (no none-baseline request for hermes)');
  });
  test('the whole check passes only with no reasons, and an image probe that was asked for must have run', () => {
    const agents = { reasons: [] as string[] };
    const ok = { a: { pass: true } };
    const start = { claude: { reasons: [] as string[] } };
    expect(checkReasons(agents, ok, start, null, 'none')).toEqual([]);
    expect(checkReasons(agents, ok, start, null, 'all')).toEqual(['images: the image probe was asked for but did not run']);
    expect(checkReasons(agents, ok, start, { pass: false, probed: 2, cannot_install: [{ id: 'b' }] }, 'all')).toEqual(['images: 1 image(s) cannot take the install: b']);
    expect(checkReasons({ reasons: ['agents: vm-run.sh exited 1'] }, { a: { pass: false, exception: 'CancelledError' }, b: { pass: false, note: 'no captured request' } }, { codex: { reasons: ['skill start (codex): 2 packet(s) left the container'] } }, null, 'none')).toEqual([
      'agents: vm-run.sh exited 1', 'cell a: failed (CancelledError)', 'cell b: failed (no captured request)', 'skill start (codex): 2 packet(s) left the container',
    ]);
  });
});

describe('the frontier install check fails closed', () => {
  const pinned = (JSON.parse(readFileSync(join(HERE, 'pin.json'), 'utf8')) as { terminal_bench: { commit: string } }).terminal_bench.commit;
  const stubs = (name: string, git: string, bash?: string) => {
    const home = join(tmp, name);
    mkdirSync(join(home, '.local/bin'), { recursive: true });
    writeFileSync(join(home, '.local/bin/git'), '#!/bin/sh\n' + git + '\n', { mode: 0o755 });
    if (bash) writeFileSync(join(home, '.local/bin/bash'), '#!/bin/sh\n' + bash + '\n', { mode: 0o755 });
    const out = join(home, 'out');
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, 'gstack-check.json'), JSON.stringify({ pass: true, note: 'stale report from an earlier run' }));
    return { home, out };
  };
  const runCheck = (home: string, out: string) => spawnSync('/bin/bash', [join(HERE, 'gstack-check.sh'), out, '--images', 'none'], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: home } });
  test('a stale passing gstack-check.json is replaced by a failing one when gstack-check.sh stops early', () => {
    const { home, out } = stubs('gcheck-setup', 'exit 1');
    const r = runCheck(home, out);
    expect(r.status).not.toBe(0);
    expect(JSON.parse(readFileSync(join(out, 'gstack-check.json'), 'utf8'))).toMatchObject({ pass: false, exit: r.status, reasons: [`gstack-check.sh stopped during step setup with exit ${r.status}`] });
  });
  test('a usage refusal replaces a stale passing gstack-check.json with a failing one', () => {
    const { home, out } = stubs('gcheck-usage', 'exit 1');
    const r = spawnSync('/bin/bash', [join(HERE, 'gstack-check.sh'), out, '--images', 'bogus'], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: home } });
    expect(r.status).toBe(2);
    expect(JSON.parse(readFileSync(join(out, 'gstack-check.json'), 'utf8'))).toMatchObject({ pass: false, exit: 2, reasons: ['gstack-check.sh stopped during step setup with exit 2'] });
  });
  test('vm-run.sh exiting non-zero before it builds the arms writes the reason and vm_run_exit into gstack-check.json', () => {
    const { home, out } = stubs('gcheck-vmrun', `case "$*" in *rev-parse*) echo ${pinned} ;; *) exit 1 ;; esac`, 'case "$1" in */vm-run.sh) exit 1 ;; esac; exec /bin/bash "$@"');
    mkdirSync(join(out, 'agents'), { recursive: true });
    writeFileSync(join(out, 'agents/trials.jsonl'), JSON.stringify({ cell: 'stale-from-an-earlier-run' }) + '\n');
    const r = runCheck(home, out);
    expect(r.status).toBe(3);
    expect(existsSync(join(out, 'agents/trials.jsonl'))).toBe(false);
    expect(JSON.parse(readFileSync(join(out, 'gstack-check.json'), 'utf8'))).toMatchObject({ pass: false, exit: 3, agents: { vm_run_exit: 1 }, reasons: [`agents: vm-run.sh exited 1 before building the gstack arms (no ${out}/agents/run/gstack/cells)`] });
  });
  const plainTrial = (cell: string): any => ({ cell, harness: 'h', model: 'm', termination: 'completed', usage: { requests: 3, refused: 0 }, paths: { trial_dir: 'trials/' + cell },
    frontier: { infra_class: null, exception: null, reward: 0, efforts_requested: null, efforts_sent: null } });
  const installCheck = (name: string, trial: (cell: string) => any, settings: Record<string, unknown> = {}) => {
    const src = readFileSync(join(HERE, 'install-check.sh'), 'utf8');
    const start = src.indexOf("\n", src.indexOf('python3 - "$out" "$here/pin.json"')) + 1;
    const py = src.slice(start, src.indexOf('\nPY\n', start));
    const home = join(tmp, name);
    const out = join(home, 'out');
    mkdirSync(join(home, '.frontier-harbor/venv/bin'), { recursive: true });
    mkdirSync(join(home, 'bin'), { recursive: true });
    writeFileSync(join(home, '.frontier-harbor/venv/bin/python'), '#!/bin/sh\necho Python 3.12.3\n', { mode: 0o755 });
    writeFileSync(join(home, 'bin/docker'), '#!/bin/sh\necho Docker version 29.9.3\n', { mode: 0o755 });
    mkdirSync(join(out, 'agents'), { recursive: true });
    mkdirSync(join(out, 'gstack'), { recursive: true });
    const cells = (JSON.parse(readFileSync(join(HERE, 'install-check-prereg.json'), 'utf8')) as { cells: Array<{ id: string }> }).cells.map((c) => c.id);
    writeFileSync(join(out, 'agents/trials.jsonl'), cells.map((cell) => JSON.stringify(trial(cell))).join('\n') + '\n');
    for (const [cell, s] of Object.entries(settings)) {
      mkdirSync(join(out, 'agents/trials', cell, 'harbor/agent'), { recursive: true });
      writeFileSync(join(out, 'agents/trials', cell, 'harbor/agent/harness_settings.json'), JSON.stringify(s));
    }
    writeFileSync(join(out, 'gstack/gstack-check.json'), JSON.stringify({ pass: true, reasons: [] }));
    return (agentsRc: number, gstackRc: number) => {
      const r = spawnSync('python3', ['-', out, join(HERE, 'pin.json'), ROOT, String(agentsRc), '', 'a', String(gstackRc)], { input: py, encoding: 'utf8', env: { PATH: join(home, 'bin') + ':/usr/bin:/bin', HOME: home } });
      expect(r.stderr).toBe('');
      return JSON.parse(readFileSync(join(out, 'install-check.json'), 'utf8')) as { agents: { pass: boolean; cells: Record<string, any> }; gstack: { pass: boolean; gstack_check_exit: number }; reasons: string[]; pass: boolean };
    };
  };
  test("install-check.json fails when vm-run.sh or gstack-check.sh exited non-zero, whatever their reports say", () => {
    const report = installCheck('icheck', plainTrial);
    const clean = report(0, 0);
    expect([clean.agents.pass, clean.gstack.pass]).toEqual([true, true]);
    expect(clean.reasons.filter((x) => /^(agents|gstack):/.test(x))).toEqual([]);
    const failed = report(1, 1);
    expect([failed.agents.pass, failed.gstack.pass, failed.gstack.gstack_check_exit, failed.pass]).toEqual([false, false, 1, false]);
    expect(failed.reasons).toContain('agents: vm-run.sh exited 1');
    expect(failed.reasons).toContain('gstack: gstack-check.sh exited 1');
  });
  test('a Cursor cell that stopped keyless (HE-CURSOR-002) passes with effort_flag unchecked, and every other effort flag still fails', () => {
    const cursorStop = (flag: string) => (cell: string) => {
      const t = plainTrial(cell);
      if (cell !== 'cursor-opus') return t;
      return { ...t, harness: 'cursor', usage: null, error: 'HE-CURSOR-002 no CURSOR_API_KEY: the trial stopped at agent setup', frontier: { ...t.frontier, effort_flag: flag } };
    };
    const keyless = { 'cursor-opus': { install_checks: { cursor_api_key: 'absent' } } };
    const ok = installCheck('icheck-keyless', cursorStop('unchecked'), keyless)(0, 0);
    expect(ok.agents.cells['cursor-opus']).toMatchObject({ keyless_stop: true, ran: true, effort_flag: 'unchecked' });
    expect(ok.agents.pass).toBe(true);
    expect(ok.reasons.filter((x) => x.includes('effort flag'))).toEqual([]);
    const flagged = installCheck('icheck-flagged', (cell) => {
      const t = cursorStop('mismatch')(cell);
      return cell === 'hermes-opus' ? { ...t, frontier: { ...t.frontier, effort_flag: 'unchecked' } } : t;
    }, keyless)(0, 0);
    expect(flagged.agents.pass).toBe(false);
    expect(flagged.reasons.filter((x) => x.includes('effort flag'))).toEqual(['agents: cell hermes-opus has effort flag unchecked', 'agents: cell cursor-opus has effort flag mismatch']);
  });
  const replayTrial = (seen: Record<string, [number, number]>) => {
    const cells = (JSON.parse(readFileSync(join(HERE, 'install-check-prereg.json'), 'utf8')) as { cells: Array<{ id: string; harness: string; model: string }> }).cells;
    return (cell: string) => {
      const c = cells.find((x) => x.id === cell)!;
      const t = plainTrial(cell);
      if (c.harness === 'cursor') return t;
      const [replaying, withReasoning] = seen[cell] ?? [2, 2];
      const replay = /^(openrouter|xai|google):/.test(c.model) ? { requests: 3, replaying, with_reasoning: withReasoning, fields: {} } : undefined;
      return { ...t, harness: c.harness, model: c.model, frontier: { ...t.frontier, reasoning_replay: replay } };
    };
  };
  test('an OpenRouter, xAI or Gemini API cell passes on the reasoning replay verdict pin.json declares for its harness and model: Hermes replays Muse and OpenClaw partly replays Muse (amendment 1), and Carbon and Hydrogen on the google route replay in every harness (amendment 2)', () => {
    const r = installCheck('icheck-replay-declared', replayTrial({ 'openclaw-muse': [2, 1] }))(0, 0);
    expect(r.reasons.filter((x) => x.includes('reasoning replay'))).toEqual([]);
    expect(r.agents.pass).toBe(true);
    expect(r.agents.cells['hermes-carbon'].replay_verdict).toEqual({ seen: 'replays', declared: 'replays' });
    expect(r.agents.cells['hermes-muse'].replay_verdict).toEqual({ seen: 'replays', declared: 'replays' });
    expect(r.agents.cells['openclaw-muse'].replay_verdict).toEqual({ seen: 'partial', declared: 'partial' });
    expect(r.agents.cells['openclaw-carbon'].replay_verdict).toEqual({ seen: 'replays', declared: 'replays' });
    expect(r.agents.cells['pi-carbon'].replay_verdict).toEqual({ seen: 'replays', declared: 'replays' });
    for (const c of ['pi-grok', 'hermes-grok', 'openclaw-grok', 'grok-build-grok']) expect(r.agents.cells[c].replay_verdict).toEqual({ seen: 'replays', declared: 'replays' });
    expect(r.agents.cells['hermes-opus'].replay_verdict).toBeUndefined();
  });
  test('any replay verdict pin.json does not declare fails the cell and is named: a drop where a full replay is due, a replay where a drop is declared, no replayed turn at all', () => {
    const r = installCheck('icheck-replay-mismatch', replayTrial({ 'pi-deepseek': [0, 0], 'pi-carbon': [2, 0], 'openclaw-muse': [2, 0], 'hermes-carbon': [2, 0], 'hermes-muse': [2, 1], 'hermes-grok': [2, 0] }))(0, 0);
    expect(r.agents.pass).toBe(false);
    expect(r.pass).toBe(false);
    expect(r.reasons.filter((x) => x.includes('reasoning replay'))).toEqual([
      'agents: cell pi-deepseek reasoning replay not seen, pin.json declares replays for pi on openrouter:deepseek/deepseek-v4.1-flash-1017',
      'agents: cell pi-carbon reasoning replay drops, pin.json declares replays for pi on google:gemini-4-carbon',
      'agents: cell openclaw-muse reasoning replay drops, pin.json declares partial for openclaw on openrouter:meta/muse-wonder',
      'agents: cell hermes-carbon reasoning replay drops, pin.json declares replays for hermes on google:gemini-4-carbon',
      'agents: cell hermes-muse reasoning replay partial, pin.json declares replays for hermes on openrouter:meta/muse-wonder',
      'agents: cell hermes-grok reasoning replay drops, pin.json declares replays for hermes on xai:grok-4.7',
    ]);
  });
});
