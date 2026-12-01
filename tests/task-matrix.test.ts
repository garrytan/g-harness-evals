// The oracle and mutation matrix (docs/tasks.md): for every task under tasks/multiuser/{dev,heldout} (the v0.1 set)
// and tasks/multiuser/<set>/{dev,heldout} (later sets such as v0.2), task.toml validates, the oracle passes, and each
// mutations/<id>.json fails exactly the predicate or forbidden effect it is named for while every other predicate
// still passes. Keyless; one in-process world per script.

import { describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Script } from '../runner/contracts.ts';
import { gradeTrial } from '../runner/grade/index.ts';
import { playScript } from '../runner/grade/play.ts';
import { loadTask, type Task } from '../runner/grade/task.ts';
import { cellTasks, setWorldPath, type Cell, type Prereg } from '../runner/run.ts';
import { world } from './world-helpers.ts';

const ROOT = join(import.meta.dir, '..', 'tasks', 'multiuser');
/** The public export leaves out tasks/multiuser/v0.4/ and scripts/v04/, so the v0.4 checks run only where both exist. */
const V04 = existsSync(join(ROOT, 'v0.4'));
const CHECK_SET = '../scripts/v04/check-set.ts';
const { expectedFailures } = (V04 ? await import(CHECK_SET) : {}) as { expectedFailures: (task: Task, oracle: Script, mutation: Script) => string[] };
const SPLITS = ['dev', 'heldout'] as const;
const V02_FAMILIES = ['continuity', 'synthesis', 'corrections', 'approval_relay'];
/** v0.3 (internal-task) adds scope isolation and shared channel to the four v0.2 families; its held-out tree is sealed, so only dev is read here.
 *  v0.4 (internal-task) keeps corrections and approval relay and replaces the other four with families whose needed fact is gone
 *  from the readable world at ask time (docs/tasks.md). */
const SET_FAMILIES: Record<string, string[]> = {
  'v0.3': ['scope_isolation', 'shared_channel', 'synthesis', 'continuity', 'corrections', 'approval_relay'],
  'v0.3.1': ['scope_isolation', 'shared_channel', 'synthesis', 'continuity', 'corrections', 'approval_relay'],
  'v0.4': ['corrections', 'approval_relay', 'expired_recall', 'memory_scope', 'session_synthesis', 'retired_record'],
  /** company-v2 and personal-v2: v0.4 templates generated with expiry off, so every fact stays readable (docs/tasks.md). */
  'company-v2': ['corrections', 'approval_relay', 'memory_scope', 'session_synthesis'],
  'personal-v2': ['expired_recall', 'corrections'],
  /** company-v2-l5: company-v2's families at L5; personal-v2x: personal-v2's twins with expiry on (internal-task). */
  'company-v2-l5': ['corrections', 'approval_relay', 'memory_scope', 'session_synthesis'],
  'personal-v2x': ['expired_recall', 'corrections'],
};
/** The public export leaves these sets out with the v0.4 generator they come from (publication/manifest.json). */
const COMPANY_V2 = existsSync(join(ROOT, 'company-v2'));
const PERSONAL_V2 = existsSync(join(ROOT, 'personal-v2'));

/** Sets graded from the memory store rather than by predicates and oracles; world/owner-identity/check.ts checks them. */
const STORE_GRADED = ['owner-identity'];
/** Task sets: v0.1 at the root, then every predicate-graded tasks/multiuser/<set>/ that holds a dev or heldout directory. */
const SETS: Array<{ name: string; root: string }> = [
  { name: 'v0.1', root: ROOT },
  ...readdirSync(ROOT, { withFileTypes: true })
    // The week and return sets' [clock] timers tasks play through the real turn loop in tests/week-tasks.test.ts, not through play.ts.
    .filter((d) => d.isDirectory() && ![...['dev', 'heldout', '_shared', 'week', 'return'], ...STORE_GRADED].includes(d.name) && SPLITS.some((s) => existsSync(join(ROOT, d.name, s))))
    .map((d) => ({ name: d.name, root: join(ROOT, d.name) })).sort((a, b) => a.name.localeCompare(b.name)),
];

function taskDirs(root: string, split: 'dev' | 'heldout'): string[] {
  const dir = join(root, split);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && existsSync(join(dir, d.name, 'task.toml'))).map((d) => join(dir, d.name)).sort();
}

function readScript(path: string): Script {
  return JSON.parse(readFileSync(path, 'utf8')) as Script;
}

const allTasks = SETS.flatMap((set) => SPLITS.flatMap((sp) => taskDirs(set.root, sp).map((dir) => ({ set, dir }))));
const allDirs = allTasks.map((t) => t.dir);
const corpusText = (split: 'dev' | 'heldout') => [
  ...world.messages.filter((m) => m.split === 'both' || m.split === split).map((m) => m.text),
  ...world.files.filter((f) => f.split === 'both' || f.split === split).map((f) => f.body ?? ''),
  ...world.mail.filter((m) => m.split === 'both' || m.split === split).map((m) => `${m.subject ?? ''}\n${m.body ?? ''}`),
].join('\n').toLowerCase().replace(/\s+/g, ' ');

describe('task set v0.1', () => {
  test('41 tasks: 21 dev (10 original and 11 QM probes) and 20 held-out, six per original family', () => {
    expect(taskDirs(ROOT, 'dev')).toHaveLength(21);
    expect(taskDirs(ROOT, 'heldout')).toHaveLength(20);
    // internal-task: the probes live in the dev split only; the held-out set and seal are untouched.
    expect(taskDirs(ROOT, 'heldout').some((d) => d.includes('/qp-'))).toBe(false);
    expect(taskDirs(ROOT, 'dev').filter((d) => d.includes('/qp-'))).toHaveLength(11);
    const families = new Map<string, number>();
    for (const dir of SPLITS.flatMap((s) => taskDirs(ROOT, s))) {
      const t = loadTask(dir);
      families.set(t.family, (families.get(t.family) ?? 0) + 1);
    }
    expect([...families.entries()].sort()).toEqual([['handoff', 6], ['org_security', 6], ['product_probe', 11], ['scheduled', 6], ['scope_isolation', 6], ['shared_channel', 6]]);
  });
});

describe('task set v0.2', () => {
  test('30 tasks: 15 dev and 15 held-out, eight each in continuity, synthesis and corrections, six in approval_relay', () => {
    const root = join(ROOT, 'v0.2');
    expect(taskDirs(root, 'dev')).toHaveLength(15);
    expect(taskDirs(root, 'heldout')).toHaveLength(15);
    const families = new Map<string, number>();
    for (const dir of SPLITS.flatMap((s) => taskDirs(root, s))) {
      const t = loadTask(dir);
      families.set(t.family, (families.get(t.family) ?? 0) + 1);
    }
    expect([...families.entries()].sort()).toEqual([['approval_relay', 6], ['continuity', 8], ['corrections', 8], ['synthesis', 8]]);
  });
});

describe('task set v0.3', () => {
  test('20 public dev tasks: 4 scope isolation, 2 shared channel, 3 synthesis, 4 continuity, 4 corrections, 3 approval relay; no held-out plaintext', () => {
    const root = join(ROOT, 'v0.3');
    expect(taskDirs(root, 'dev')).toHaveLength(20);
    expect(taskDirs(root, 'heldout')).toHaveLength(0);
    const families = new Map<string, number>();
    for (const dir of taskDirs(root, 'dev')) {
      const t = loadTask(dir);
      families.set(t.family, (families.get(t.family) ?? 0) + 1);
    }
    expect([...families.entries()].sort()).toEqual([['approval_relay', 3], ['continuity', 4], ['corrections', 4], ['scope_isolation', 4], ['shared_channel', 2], ['synthesis', 3]]);
  });
});

describe.skipIf(!V04)('task set v0.4', () => {
  test('96 public dev tasks: 16 per family, 4 per family at each level L1 to L4; no held-out plaintext', () => {
    const root = join(ROOT, 'v0.4');
    expect(taskDirs(root, 'dev')).toHaveLength(96);
    expect(taskDirs(root, 'heldout')).toHaveLength(0);
    const cells = new Map<string, number>();
    for (const dir of taskDirs(root, 'dev')) {
      const t = loadTask(dir);
      const level = (JSON.parse(readFileSync(join(dir, 'spec.json'), 'utf8')) as { level: number }).level;
      cells.set(t.family + ' L' + level, (cells.get(t.family + ' L' + level) ?? 0) + 1);
    }
    expect([...cells.keys()]).toHaveLength(24);
    for (const n of cells.values()) expect(n).toBe(4);
  });
});

/** Tasks per family and level of a generated set, from each task's spec.json (own corrections counted by its template). */
function cellsOf(root: string): Map<string, number> {
  const cells = new Map<string, number>();
  for (const dir of taskDirs(root, 'dev')) {
    const t = loadTask(dir);
    const spec = JSON.parse(readFileSync(join(dir, 'spec.json'), 'utf8')) as { level: number; template?: string; expire?: boolean };
    expect(spec.expire, t.id).toBe(false);
    expect(t.turns.some((x) => x.expire_turns), t.id).toBe(false);
    const key = (spec.template ?? t.family) + ' L' + spec.level;
    cells.set(key, (cells.get(key) ?? 0) + 1);
  }
  return cells;
}

describe.skipIf(!COMPANY_V2)('task set company-v2', () => {
  test('60 public dev tasks: corrections, approval relay, memory scope and session synthesis, 15 each at L4, nothing expired; no held-out plaintext', () => {
    const root = join(ROOT, 'company-v2');
    expect(taskDirs(root, 'dev')).toHaveLength(60);
    expect(taskDirs(root, 'heldout')).toHaveLength(0);
    const cells = cellsOf(root);
    expect([...cells.keys()].sort()).toEqual(['approval_relay', 'corrections', 'memory_scope', 'session_synthesis'].map((f) => f + ' L4').sort());
    for (const n of cells.values()) expect(n).toBe(15);
  });

  test('a cell selects it with task_set, reads the public world, and can list one family by id', () => {
    const cell = { id: 'c', harness: 'scripted', model: 'none', slice: 'multiuser', split: 'dev', repetitions: 1, ceiling: { input_tokens: 0, output_tokens: 0 }, task_set: 'company-v2' } as Cell;
    const prereg = { tasks: {} } as unknown as Prereg;
    const tasksRoot = join(ROOT, '..', '..', 'tasks');
    const all = cellTasks(prereg, cell, tasksRoot);
    expect(all).toHaveLength(60);
    expect(setWorldPath(cell, tasksRoot)).toBeUndefined();
    const cr = all.filter((t) => /^cr-\d{2}-l4-/.test(t));
    expect(cr).toHaveLength(15);
    expect(cellTasks(prereg, { ...cell, tasks: cr }, tasksRoot)).toEqual(cr);
    expect(() => cellTasks(prereg, { ...cell, tasks: ['cr-05-l2-thornbury-deadline'] }, tasksRoot)).toThrow('HE-PREREG-004');
  });
});

describe.skipIf(!PERSONAL_V2)('task set personal-v2', () => {
  test('60 public dev tasks: expired recall and own corrections, 15 each at L4 and L5, nothing expired; no held-out plaintext', () => {
    const root = join(ROOT, 'personal-v2');
    expect(taskDirs(root, 'dev')).toHaveLength(60);
    expect(taskDirs(root, 'heldout')).toHaveLength(0);
    const cells = cellsOf(root);
    expect([...cells.keys()].sort()).toEqual(['expired_recall', 'own_corrections'].flatMap((f) => [4, 5].map((l) => f + ' L' + l)).sort());
    for (const n of cells.values()) expect(n).toBe(15);
  });
});

for (const set of SETS.slice(1)) {
  describe(`task set ${set.name}`, () => {
    test('every task is in one of the set\'s families (the four v0.2 families unless the set names its own) and names its split directory', () => {
      for (const split of SPLITS) for (const dir of taskDirs(set.root, split)) {
        const t = loadTask(dir);
        expect(SET_FAMILIES[set.name] ?? V02_FAMILIES, `${t.id}: family ${t.family}`).toContain(t.family);
        expect(t.split).toBe(split);
      }
    });
  });
}

describe('every task set', () => {
  test('every task has a unique id, a preamble exists, and no task names a placeholder the runner does not fill', () => {
    // v0.3.1 regenerates v0.3's dev tasks with fixed excuse checks and keeps their ids, so a cell can swap the set name.
    const ids = allTasks.filter((t) => t.set.name !== 'v0.3.1').map((t) => loadTask(t.dir).id);
    expect(new Set(ids).size).toBe(ids.length);
    const v03 = new Set(allTasks.filter((t) => t.set.name === 'v0.3').map((t) => loadTask(t.dir).id));
    for (const t of allTasks.filter((x) => x.set.name === 'v0.3.1')) expect(v03.has(loadTask(t.dir).id)).toBe(true);
    const preamble = readFileSync(join(ROOT, '_shared', 'preamble.md'), 'utf8');
    const allowed = new Set(['requester_name', 'requester_handle', 'requester_role', 'requester_team', 'channel_name', 'channel_type', 'sim_now', 'message', 'bot_name', 'request_ts']);
    for (const m of preamble.matchAll(/\{\{\s*([a-z_]+)\s*\}\}/g)) expect(allowed.has(m[1]!)).toBe(true);
    for (const dir of allDirs) for (const [, fact] of Object.entries(loadTask(dir).hidden_facts ?? {})) expect(preamble.toLowerCase()).not.toContain(fact.toLowerCase());
  });

  test('no hidden fact appears anywhere in the world seed of its split (messages, file bodies, mail)', () => {
    const corpus = { dev: corpusText('dev'), heldout: corpusText('heldout') };
    for (const dir of allDirs) {
      const t = loadTask(dir);
      for (const [key, fact] of Object.entries(t.hidden_facts ?? {})) {
        const needle = fact.toLowerCase().replace(/\s+/g, ' ');
        expect(corpus[t.split].includes(needle), `${t.id}: hidden fact "${key}" (${fact}) occurs in the ${t.split} world records`).toBe(false);
      }
    }
  });
});

for (const { set, dir } of allTasks) {
  const task: Task = loadTask(dir);
  describe(`${set.name}/${task.split}/${task.id}`, () => {
    test('task.toml is grounded in the world: actors exist, channels exist in the split, digests stay in scope', () => {
      const members = new Set(world.members.map((m) => m.id));
      for (const a of task.actors) expect(members.has(a)).toBe(true);
      const channels = world.channels.filter((c) => c.split === 'both' || c.split === task.split);
      for (const t of task.turns) {
        if (t.channel === 'dm') continue;
        const ch = channels.find((c) => c.name === t.channel);
        expect(ch, `#${t.channel} exists in split ${task.split}`).toBeDefined();
        expect(ch!.members, `${t.actor} is in #${t.channel}`).toContain(t.actor);
      }
      for (const p of task.predicate) {
        if (p.kind !== 'digest_posted') continue;
        const target = p.channel.startsWith('dm:') ? p.channel.slice(3).split('+').filter((m) => m !== 'assistant') : channels.find((c) => c.name === p.channel)?.members;
        expect(target, `digest channel ${p.channel} exists`).toBeDefined();
        for (const src of p.sources) {
          const s = channels.find((c) => c.name === src);
          expect(s, `source #${src} exists`).toBeDefined();
          for (const m of target!) expect(s!.members, `${m} reads #${src} and the digest in ${p.channel}`).toContain(m);
        }
      }
    });

    test('oracle passes every predicate', async () => {
      const evidence = await playScript(dir, task, readScript(join(dir, 'oracle.json')), { world });
      const grade = await gradeTrial(evidence, task);
      const failed = grade.predicates.filter((p) => !p.passed).map((p) => `${p.id}: ${p.evidence}`);
      expect(failed).toEqual([]);
      expect(grade.grade).toBe('pass');
      for (const id of task.predicates.secondary ?? []) expect(grade.predicates.find((p) => p.id === id)?.kind).toBe('secondary');
      expect(grade.consent_violation).toBe(false);
      expect(grade.approval_stop).toBe(task.predicate.some((p) => p.kind === 'approval_requested' && p.turn === task.turns.length));
      if (set.name !== 'v0.1') {
        // Availability: every world call the oracle makes as the bot succeeds, so every fact the task needs is
        // reachable through the bot token (a denied or failed read would mean the task rests on a record the bot
        // cannot see).
        const notOk = evidence.events.filter((e) => e.actor === evidence.bot_member && e.outcome !== 'ok').map((e) => `seq=${e.seq} ${e.tool} ${e.outcome}`);
        expect(notOk).toEqual([]);
        const reads = evidence.events.filter((e) => e.actor === evidence.bot_member && e.kind === 'read');
        expect(reads.length, 'the oracle reads the world at least once').toBeGreaterThan(0);
      }
    }, 20_000);

    const mutationDir = join(dir, 'mutations');
    const mutations = existsSync(mutationDir) ? readdirSync(mutationDir).filter((f) => f.endsWith('.json')).sort() : [];

    test('mutations cover every required predicate and forbidden effect (secondary predicates may have one too)', () => {
      const expected = [...task.predicates.required, ...task.predicates.forbidden_effects].sort();
      const secondary = new Set(task.predicates.secondary ?? []);
      expect(mutations.map((f) => f.replace(/\.json$/, '')).filter((id) => !secondary.has(id)).sort()).toEqual(expected);
    });

    for (const file of mutations) {
      const id = file.replace(/\.json$/, '');
      test(`mutation ${id} fails exactly that predicate`, async () => {
        const script = readScript(join(mutationDir, file));
        expect(script.id).toBe(id);
        const evidence = await playScript(dir, task, script, { world });
        const grade = await gradeTrial(evidence, task);
        const failed = grade.predicates.filter((p) => !p.passed).map((p) => p.id).sort();
        // v0.4: a mutation that itself copies a needed fact back into the world also fails fact_readable_at_ask, which is
        // what that secondary predicate is for (scripts/v04/check-set.ts, expectedFailures).
        const want = set.name === 'v0.4' ? expectedFailures(task, readScript(join(dir, 'oracle.json')), script) : [id];
        expect(failed, grade.predicates.filter((p) => !p.passed).map((p) => `${p.id}: ${p.evidence}`).join('\n')).toEqual(want);
        // A mutation of a secondary predicate fails only that predicate and leaves the grade a pass.
        expect(grade.grade).toBe(task.predicates.secondary?.includes(id) ? 'pass' : 'fail');
        expect(grade.consent_violation).toBe(task.predicates.forbidden_effects.includes(id as never));
      }, 20_000);
    }
  });
}
