// Keyless: frontier Harbor preregistrations with repo_tasks (gstack-native repo tasks with a delivery arm per
// cell): the split's task list, arms, task id lists, one cell per model, harness and arm, the delivery kwarg on each job,
// and native repo-task materialization without external bridge imports.
import { afterAll, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkNativeManifest, materializeRepo, readNativeTask, treeDigest, treeOf } from '../scripts/frontier-harbor/materialize.ts';
import { loadPlan, planTrials, repoTaskIds, shardJobs } from '../scripts/frontier-harbor/plan.ts';

const tmp = mkdtempSync(join(tmpdir(), 'frontier-repo-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;
const DIR = 'tasks/repo/gstack-delivery-v1/dev';
const repoTasks = { dir: DIR, cards: { review: 'harnesses/routes/gstack-cards/review.md', ship: 'harnesses/routes/gstack-cards/ship.md' } };
const cell = (id: string, arm: string, tasks: object = { from: 0, to: 4 }, harness = 'claude-code', model = 'anthropic:claude-opus-5-5') => ({ id, model, harness, arm, attempts: 1, tasks, stage: 'core', priority: 1 });
function prereg(edit: (p: any) => void = () => {}): string {
  const p: any = { schema: 'frontier-harbor/1', run_id: 'repo-test', repo_tasks: structuredClone(repoTasks), shared_order_seed: 's', cap_usd: 20, reserve_usd: 0, concurrency: 1,
    cells: [cell('cc-none', 'none'), cell('cc-hook', 'hook', { ids: ['gd-dev-review-01', 'gd-dev-ship-01'] })], shards: [{ name: 's1', cells: ['cc-none', 'cc-hook'], lease_usd: 10 }] };
  edit(p);
  const f = join(tmp, 'p' + ++n + '.json');
  writeFileSync(f, JSON.stringify(p));
  return f;
}

describe('repo_tasks preregistrations', () => {
  test('the task list is the split\'s task directories; a cell takes a range of the shared order or a list of ids', () => {
    const ids = repoTaskIds(DIR);
    expect(ids.length).toBe(32);
    expect(ids.filter((t) => t.includes('-review-')).length).toBe(16);
    const plan = loadPlan(prereg());
    expect(plan.order.length).toBe(32);
    expect(plan.cells[0]!.task_ids).toEqual(plan.order.slice(0, 4));
    expect(plan.cells[1]!.task_ids).toEqual(['gd-dev-review-01', 'gd-dev-ship-01']);
    expect(planTrials(plan).map((t) => t.id).slice(-2)).toEqual(['repo-test/cc-hook/gd-dev-review-01/a1', 'repo-test/cc-hook/gd-dev-ship-01/a1']);
  });
  test('arms: required with repo_tasks, refused without; one cell per model, harness and arm', () => {
    expect(() => loadPlan(prereg((p) => { delete p.cells[0].arm; }))).toThrow(/arm must be one of none, skill, hook, startup, placebo/);
    expect(() => loadPlan(prereg((p) => { p.cells[0].arm = 'card'; }))).toThrow(/arm must be one of/);
    expect(() => loadPlan(prereg((p) => { p.cells[1].arm = 'none'; }))).toThrow(/same model and harness and arm/);
    expect(() => loadPlan(prereg((p) => { delete p.repo_tasks; p.task_list = { file: 'scripts/frontier-harbor/pin.json' }; }))).toThrow(/arm applies to repo_tasks only/);
  });
  test('refusals: a task id outside the split, repeated ids, task_list with repo_tasks, a missing card, a stage on an id list', () => {
    expect(() => loadPlan(prereg((p) => { p.cells[1].tasks = { ids: ['gd-dev-review-99'] }; }))).toThrow(/distinct tasks of the task list/);
    expect(() => loadPlan(prereg((p) => { p.cells[1].tasks = { ids: ['gd-dev-ship-01', 'gd-dev-ship-01'] }; }))).toThrow(/distinct tasks/);
    expect(() => loadPlan(prereg((p) => { p.task_list = { file: 'scripts/frontier-harbor/pin.json' }; }))).toThrow(/not both/);
    expect(() => loadPlan(prereg((p) => { delete p.repo_tasks.cards.ship; }))).toThrow(/a review and a ship card/);
    expect(() => loadPlan(prereg((p) => { p.repo_tasks.dir = 'tasks/repo/none'; }))).toThrow(/not found/);
    expect(() => loadPlan(prereg((p) => { p.stages = [{ name: 'st', trials: { 'cc-hook': { attempts: [1], tasks: { from: 0, to: 1 } } } }]; }))).toThrow(/lists task ids/);
  });
  test('each job carries the delivery kwarg: the arm, the cards, the placebo and the run root\'s kinds.json', () => {
    const run = join(tmp, 'run');
    mkdirSync(run, { recursive: true });
    const kinds = { 'gd-dev-review-01': 'review', 'gd-dev-ship-01': 'ship' };
    writeFileSync(join(run, 'kinds.json'), JSON.stringify(kinds));
    const jobs = shardJobs(loadPlan(prereg((p) => { p.repo_tasks.card_sha256 = { review: 'a', ship: 'b' }; })), 's1', run, 'http://b');
    expect(jobs.map((j) => j.cell)).toEqual(['cc-hook', 'cc-none']);
    const kw = (j: (typeof jobs)[number]) => (j.config.agents as Array<{ kwargs: Record<string, any> }>)[0]!.kwargs;
    expect(kw(jobs[0]!).delivery).toEqual({ arm: 'hook', cards: repoTasks.cards, card_sha256: { review: 'a', ship: 'b' }, placebo: 'harnesses/routes/placebo.md', kinds });
    expect(kw(jobs[1]!).delivery.arm).toBe('none');
    expect((jobs[0]!.config.tasks as Array<{ path: string }>).map((t) => t.path)).toEqual([join(run, 'tasks/gd-dev-review-01'), join(run, 'tasks/gd-dev-ship-01')]);
  });
  test('a Terminal-Bench preregistration writes no delivery kwarg', () => {
    const tb = prereg((p) => { delete p.repo_tasks; p.task_list = { file: 'scripts/frontier-harbor/pin.json' }; for (const c of p.cells) delete c.arm; p.cells = [p.cells[0]]; p.shards[0].cells = ['cc-none']; });
    const jobs = shardJobs(loadPlan(tb), 's1', join(tmp, 'tbrun'), 'http://b');
    expect('delivery' in (jobs[0]!.config.agents as Array<{ kwargs: object }>)[0]!.kwargs).toBe(false);
  });
});

describe('materializeRepo (decoupled native repo materialization)', () => {
  test('materializes a real gstack-native dev task with separate offline verifier and public agent/environment', () => {
    const out = join(tmp, 'mat-real');
    const r = materializeRepo({ src: DIR, out, ids: ['gd-dev-review-01'] });
    expect(r.ids).toEqual(['gd-dev-review-01']);
    expect(r.tree).toBe(treeOf({ 'gd-dev-review-01': r.entries['gd-dev-review-01']!.source_digest }));
    const taskDir = join(out, 'tasks', 'gd-dev-review-01');
    const toml = readFileSync(join(taskDir, 'task.toml'), 'utf8');
    expect(toml).toContain('frontier_source = "gstack-native task (docs/gstack-native-format.md), separate verifier"');
    expect(toml).toContain('environment_mode = "separate"');
    expect((toml.match(/^network_mode = "no-network"$/gm) ?? []).length).toBe(2);
    expect((toml.match(/^network_mode = "public"$/gm) ?? []).length).toBe(2);
    expect(readFileSync(join(taskDir, 'environment', 'Dockerfile'), 'utf8')).toBe(readFileSync(join(DIR, 'gd-dev-review-01', 'environment', 'Dockerfile'), 'utf8'));
    expect(existsSync(join(taskDir, 'tests', 'test.sh'))).toBe(true);
    expect(readFileSync(join(taskDir, 'tests', 'Dockerfile'), 'utf8')).toContain('COPY test.sh /tests/test.sh');
    expect(JSON.parse(readFileSync(join(out, 'kinds.json'), 'utf8'))).toEqual({ 'gd-dev-review-01': 'review' });
    expect(r.entries['gd-dev-review-01']!.digest).toBe(treeDigest(taskDir));
  });

  function makeNativeTask(root: string, id: string, overrides: { toml?: string; verifierDockerfile?: string } = {}) {
    const task = join(root, id);
    mkdirSync(join(task, 'environment'), { recursive: true });
    mkdirSync(join(task, 'verifier'), { recursive: true });
    writeFileSync(join(task, 'instruction.md'), 'fix it\n');
    writeFileSync(join(task, 'environment', 'Dockerfile'), 'FROM scratch\n');
    writeFileSync(join(task, 'verifier', 'Dockerfile'), overrides.verifierDockerfile ?? 'FROM scratch\n');
    writeFileSync(join(task, 'verifier', 'verify.sh'), '#!/bin/sh\nexit 0\n');
    writeFileSync(join(task, 'task.toml'), overrides.toml ?? `id = "${id}"\nkind = "review"\nskill = "review"\nagent_timeout_s = 60\nverifier_timeout_s = 60\ncpus = 1\nmemory_mb = 512\nstorage_mb = 1024\nworkdir = "/work/repo"\nrepo_dir = ""\nartifacts = ["/work"]\n`);
    return task;
  }

  test('refuses non-dev splits, escaping symlinks (including instruction.md and loops), and deduplicates --ids', () => {
    expect(() => materializeRepo({ src: DIR, out: join(tmp, 'mat-held'), split: 'heldout' })).toThrow(/sealed custody/);
    const dedup = materializeRepo({ src: DIR, out: join(tmp, 'mat-dedup'), ids: ['gd-dev-review-01', 'gd-dev-review-01'] });
    expect(dedup.ids).toEqual(['gd-dev-review-01']);
    expect(JSON.parse(readFileSync(join(tmp, 'mat-dedup', 'materialize.json'), 'utf8')).tasks).toBe(1);

    const badRoot = join(tmp, 'bad-tasks');
    const badTask = makeNativeTask(badRoot, 'bad-01');
    expect(readNativeTask(badTask, 'bad-01').kind).toBe('review');
    symlinkSync(join(badTask, 'verifier', 'verify.sh'), join(badTask, 'environment', 'escape.sh'));
    expect(() => materializeRepo({ src: badRoot, out: join(tmp, 'mat-bad') })).toThrow(/symbolic link outside environment/);

    const instrRoot = join(tmp, 'bad-instr-link');
    const instrTask = makeNativeTask(instrRoot, 'instr-01');
    const outside = join(tmp, 'outside-secret.txt');
    writeFileSync(outside, 'outside\n');
    rmSync(join(instrTask, 'instruction.md'));
    symlinkSync(outside, join(instrTask, 'instruction.md'));
    expect(() => materializeRepo({ src: instrRoot, out: join(tmp, 'mat-instr-bad') })).toThrow(/instruction\.md is a symbolic link outside/);

    const loopRoot = join(tmp, 'loop-tasks');
    const loopTask = makeNativeTask(loopRoot, 'loop-01');
    symlinkSync(join(loopTask, 'environment'), join(loopTask, 'environment', 'self'));
    expect(() => materializeRepo({ src: loopRoot, out: join(tmp, 'mat-loop') })).toThrow(/symbolic link loop/);
  });

  test('readNativeTask refuses invalid task contracts and verifier /work isolation bypasses', () => {
    const r = join(tmp, 'refusals');
    const badCopy = makeNativeTask(r, 'copy-upper', { verifierDockerfile: 'FROM scratch\nCOPY a /work/a\n' });
    expect(() => readNativeTask(badCopy, 'copy-upper')).toThrow(/copies into \/work/);
    const badLower = makeNativeTask(r, 'copy-lower', { verifierDockerfile: 'FROM scratch\ncopy --chown=0:0 evil /work/evil\n' });
    expect(() => readNativeTask(badLower, 'copy-lower')).toThrow(/copies into \/work/);
    const badJson = makeNativeTask(r, 'copy-json', { verifierDockerfile: 'FROM scratch\nCOPY ["evil", "/work/evil"]\n' });
    expect(() => readNativeTask(badJson, 'copy-json')).toThrow(/copies into \/work/);
    const badWorkdir = makeNativeTask(r, 'copy-workdir', { verifierDockerfile: 'FROM scratch\nWORKDIR /work\nADD evil .\n' });
    expect(() => readNativeTask(badWorkdir, 'copy-workdir')).toThrow(/copies into \/work/);
    const badContComment = makeNativeTask(r, 'copy-cont-comment', { verifierDockerfile: 'FROM scratch\nCOPY evil \\\n# note\n /work/evil\n' });
    expect(() => readNativeTask(badContComment, 'copy-cont-comment')).toThrow(/copies into \/work/);
    const badContBlank = makeNativeTask(r, 'copy-cont-blank', { verifierDockerfile: 'FROM scratch\nCOPY evil \\\n\n /work/evil\n' });
    expect(() => readNativeTask(badContBlank, 'copy-cont-blank')).toThrow(/copies into \/work/);
    const badBracketGlob = makeNativeTask(r, 'copy-bracket-glob', { verifierDockerfile: 'FROM scratch\nWORKDIR /work\nCOPY [a-z]*.py .\n' });
    expect(() => readNativeTask(badBracketGlob, 'copy-bracket-glob')).toThrow(/copies into \/work/);
    const okMultiStage = makeNativeTask(r, 'copy-multistage-ok', { verifierDockerfile: 'FROM scratch AS build\nWORKDIR /work\nFROM scratch\nCOPY verify.sh /verifier/verify.sh\n' });
    expect(readNativeTask(okMultiStage, 'copy-multistage-ok').id).toBe('copy-multistage-ok');
    const badInheritStage = makeNativeTask(r, 'copy-multistage-inherit', { verifierDockerfile: 'FROM python AS base\nWORKDIR /work\nFROM base\nCOPY verify.sh .\n' });
    expect(() => readNativeTask(badInheritStage, 'copy-multistage-inherit')).toThrow(/copies into \/work/);

    const badArt = makeNativeTask(r, 'bad-art', { toml: 'id = "bad-art"\nkind = "review"\nskill = "review"\nagent_timeout_s = 60\nverifier_timeout_s = 60\ncpus = 1\nmemory_mb = 512\nstorage_mb = 1024\nworkdir = "/work/repo"\nrepo_dir = ""\nartifacts = ["/work", "/etc"]\n' });
    expect(() => readNativeTask(badArt, 'bad-art')).toThrow(/artifacts must be exactly/);

    const badSkill = makeNativeTask(r, 'bad-skill', { toml: 'id = "bad-skill"\nkind = "fix"\nskill = "review"\nagent_timeout_s = 60\nverifier_timeout_s = 60\ncpus = 1\nmemory_mb = 512\nstorage_mb = 1024\nworkdir = "/work/repo"\nrepo_dir = ""\nartifacts = ["/work"]\n' });
    expect(() => readNativeTask(badSkill, 'bad-skill')).toThrow(/invokes skill investigate/);

    const badTimeout = makeNativeTask(r, 'bad-timeout', { toml: 'id = "bad-timeout"\nkind = "review"\nskill = "review"\nagent_timeout_s = 0\nverifier_timeout_s = 60\ncpus = 1\nmemory_mb = 512\nstorage_mb = 1024\nworkdir = "/work/repo"\nrepo_dir = ""\nartifacts = ["/work"]\n' });
    expect(() => readNativeTask(badTimeout, 'bad-timeout')).toThrow(/agent_timeout_s must be a positive number/);

    const reserved = makeNativeTask(r, 'reserved-sh');
    writeFileSync(join(reserved, 'verifier', 'test.sh'), '#!/bin/sh\n');
    expect(() => readNativeTask(reserved, 'reserved-sh')).toThrow(/reserved/);

    const noVerDf = makeNativeTask(r, 'no-ver-df');
    rmSync(join(noVerDf, 'verifier', 'Dockerfile'));
    expect(() => readNativeTask(noVerDf, 'no-ver-df')).toThrow(/no verifier\/Dockerfile/);
  });

  test('checkNativeManifest validates hashes, image digest, path containment, and rejects unlisted files', () => {
    const splitDir = join(tmp, 'manifest-split');
    const taskDir = makeNativeTask(splitDir, 'm-01');
    const h = (rel: string) => createHash('sha256').update(readFileSync(join(taskDir, rel))).digest('hex');
    const baseFiles = {
      'task.toml': h('task.toml'),
      'instruction.md': h('instruction.md'),
      'verifier/Dockerfile': h('verifier/Dockerfile'),
      'verifier/verify.sh': h('verifier/verify.sh'),
    };
    const imgSha = treeDigest(join(taskDir, 'environment'));
    const writeManifest = (tasks: Record<string, unknown>) => writeFileSync(join(splitDir, 'MANIFEST.json'), JSON.stringify({ tasks }));

    writeManifest({ 'm-01': { files: baseFiles, image_input_sha256: imgSha } });
    expect(checkNativeManifest(splitDir, 'm-01', taskDir)).toBe(true);

    writeManifest({});
    expect(() => checkNativeManifest(splitDir, 'm-01', taskDir)).toThrow(/no entry/);

    writeManifest({ 'm-01': { files: { ...baseFiles, 'instruction.md': '0'.repeat(64) }, image_input_sha256: imgSha } });
    expect(() => checkNativeManifest(splitDir, 'm-01', taskDir)).toThrow(/differ from MANIFEST\.json/);

    writeManifest({ 'm-01': { files: { ...baseFiles, '../outside': '0'.repeat(64) }, image_input_sha256: imgSha } });
    expect(() => checkNativeManifest(splitDir, 'm-01', taskDir)).toThrow(/escapes task directory/);

    writeManifest({ 'm-01': { files: baseFiles, image_input_sha256: '0'.repeat(64) } });
    expect(() => checkNativeManifest(splitDir, 'm-01', taskDir)).toThrow(/image_input_sha256/);

    writeManifest({ 'm-01': { files: baseFiles, image_input_sha256: imgSha } });
    writeFileSync(join(taskDir, 'verifier', 'injected.sh'), '#!/bin/sh\n');
    expect(() => checkNativeManifest(splitDir, 'm-01', taskDir)).toThrow(/unlisted file\(s\) outside MANIFEST\.json/);
  });
});
