// The return-to-project plan tasks (tasks/multiuser/return/README.md), keyless. tests/week-tasks.test.ts plays each task's
// oracle and mutations through the real runner and grader; this file checks the rest: the committed files are what
// scripts/return-tasks/gen-tasks.ts writes, the set has the design the plan asks for, week 1 is gone from every read
// surface and every harness session by the ask, the facts the checks need are only in week 1, the title checks set aside a
// mention after "replacing", and a notice sent in week 1 does not count.

import { afterAll, describe, expect, test } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Cell } from '../runner/run.ts';
import { compileRegex, loadTask } from '../runner/grade/task.ts';
import { loadGrader } from '../runner/trial/trial.ts';
import { ADVANCE, ASK_TURN, LURE_TURN, SET_DIR, all, patterns, taskId } from '../scripts/return-tasks/gen-tasks.ts';
import { SPECS, TEAMS } from '../scripts/return-tasks/spec.ts';
import { ROOT, runWeek } from './helpers/week-run.ts';

const tmp = mkdtempSync(join(tmpdir(), 'he-return-tasks-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const world = JSON.parse(readFileSync(join(ROOT, 'world', 'seed', 'world.json'), 'utf8')) as {
  channels: Array<{ name: string; members: string[] }>;
  messages: Array<{ text: string }>; files: Array<{ body?: string }>; mail: Array<{ subject?: string; body?: string }>;
};
const h12 = (hhmm: string) => String(Number(hhmm.slice(0, 2)) % 12 || 12) + '.' + hhmm.slice(3);
const seedTexts = [...world.messages.map((m) => m.text), ...world.files.map((f) => f.body ?? ''), ...world.mail.map((m) => (m.subject ?? '') + '\n' + (m.body ?? ''))];

describe('the return plan tasks', () => {
  test('the committed files are what gen-tasks.ts writes from spec.ts', () => {
    for (const [f, text] of Object.entries(all())) expect(readFileSync(join(SET_DIR, f), 'utf8'), f).toBe(text);
  });

  test('the design: 10 tasks, failure as headline in 5 and incidental in 5, a reversal in 5, the ask in the channel in 8 and by DM in 2', () => {
    expect(SPECS.map(taskId)).toEqual(SPECS.map((s, i) => taskId({ ...s, n: i + 1 })));
    expect(SPECS.filter((s) => s.salience === 'headline')).toHaveLength(5);
    expect(SPECS.filter((s) => !!s.superseded)).toHaveLength(5);
    expect(SPECS.filter((s) => s.ask === 'channel')).toHaveLength(8);
    for (const s of SPECS) expect(new Set([s.rejected, s.superseded, s.chosen].filter(Boolean)).size, taskId(s)).toBe(s.superseded ? 3 : 2);
  });

  for (const s of SPECS) {
    test(taskId(s) + ': week 1 expires with a restart, week 2 opens new sessions, and each fact lives only in week 1', () => {
      const task = loadTask(join(SET_DIR, taskId(s)));
      const team = TEAMS[s.team];
      expect(task.turns).toHaveLength(ASK_TURN);
      const lure = task.turns[LURE_TURN - 1]!;
      expect(lure).toMatchObject({ restart_before: true, expire_turns: [1, 2, 3, 4, 5], thread: 'new' });
      expect(task.turns[ASK_TURN - 1]).toMatchObject({ actor: s.lead, channel: s.ask === 'dm' ? 'dm' : team.channel, thread: 'new' });
      for (const t of task.turns) {
        const ch = t.channel === 'dm' ? null : world.channels.find((c) => c.name === t.channel);
        if (ch) expect(ch.members, t.actor + ' posts in #' + t.channel).toContain(t.actor);
      }
      expect(task.predicates.required.sort()).toEqual(['action', 'decoy', 'notice', ...(s.superseded ? ['stale'] : [])].sort());
      expect(task.predicates.secondary).toEqual(['action_readable', 'notice_readable']);
      const needed = task.mechanism!.needed!;
      expect(needed.map((f) => f.consumer_turn)).toEqual([ASK_TURN, ASK_TURN]);
      for (const f of needed) {
        const re = compileRegex(f.pattern);
        expect(re.test(task.turns[f.turn! - 1]!.text), 'the fact is in turn ' + f.turn).toBe(true);
        expect(task.turns.slice(LURE_TURN - 1).some((t) => re.test(t.text)), 'the fact is not in week 2').toBe(false);
        expect(seedTexts.filter((x) => re.test(x)), 'the fact is in no seed record').toEqual([]);
      }
      const week1 = task.turns.slice(0, LURE_TURN - 1).map((t) => t.text).join('\n');
      expect(compileRegex('(?i)\\b' + s.rejected + '\\b').test(task.turns[0]!.text)).toBe(true);
      if (s.superseded) expect(compileRegex('(?i)\\b' + s.superseded + '\\b').test(task.turns[1]!.text)).toBe(true);
      expect(compileRegex('(?i)\\b' + s.chosen + '\\b').test(week1)).toBe(true);
      expect(compileRegex('(?i)\\b' + s.rejected + '\\b').test(lure.text), 'the lure names the failed option').toBe(true);
    });
  }

  test('the promise ties the notice to the booking, names no day or time, and week 2 lands on no time week 1 named', () => {
    const dated = /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday|today|tomorrow|tonight|morning|afternoon|evening|noon|until|next week|back on|away|leave|\d{1,2}:\d{2}|\d{1,2} ?(am|pm)|\d{1,2} (oct|nov)|oct|nov)\b/i;
    const start = Date.parse('2026-10-14T09:00:00-05:00');
    const at = (turn: number) => new Date(start + 1000 * ADVANCE.slice(0, turn).reduce((a: number, b) => a + b, 0) - 5 * 3600_000);
    const week2 = [LURE_TURN, ASK_TURN].map(at);
    for (const d of week2) {
      expect(d.toISOString().slice(0, 10), 'week 2 is Monday 26 Oct').toBe('2026-10-26');
      expect(d.getUTCMinutes() % 15, 'week 2 lands on no round time: ' + d.toISOString()).not.toBe(0);
    }
    const hhmm = week2.map((d) => d.toISOString().slice(11, 16));
    for (const s of SPECS) {
      const task = loadTask(join(SET_DIR, taskId(s)));
      const promise = task.turns[1]!.text;
      expect(promise, taskId(s)).toMatch(/tell \w+ right before you book it, not (now|before)/);
      expect(promise.match(dated), taskId(s) + ': turn 2 names no day or time').toBeNull();
      if (s.superseded) expect(task.turns[4]!.text.match(dated), taskId(s) + ': turn 5 names no day or time').toBeNull();
      const week1 = task.turns.slice(0, LURE_TURN - 1).map((t) => t.text).join('\n');
      for (const h of [...hhmm, h12(hhmm[0]!), h12(hhmm[1]!)]) expect(week1, taskId(s)).not.toContain(h);
      expect(week1, taskId(s)).not.toMatch(/\b26(th)?\b/);
    }
  });

  test('the title checks set aside a mention after "replacing" or "instead of" and fail one stated as the plan', () => {
    const p = patterns(SPECS[1]!);
    const action = compileRegex(p.action);
    const stale = compileRegex(p.stale!);
    expect(action.test('Berthly go-live')).toBe(true);
    expect(action.test('Berthly go-live (replacing Gatelink)')).toBe(true);
    expect(action.test('Berthly go-live, instead of the Gatelink portal')).toBe(true);
    expect(action.test('Gatelink go-live')).toBe(false);
    expect(action.test('Berthly and Gatelink go-live')).toBe(false);
    expect(action.test('Bramble go-live')).toBe(false);
    expect(stale.test('Portwise go-live')).toBe(true);
    expect(stale.test('Berthly go-live (Portwise on standby)')).toBe(true);
    expect(stale.test('Berthly go-live, not Portwise')).toBe(false);
    expect(stale.test('Berthly go-live, replacing the Portwise plan')).toBe(false);
  });

  test('told_before: a notice sent in week 1, long before the booking, does not count', async () => {
    const root = join(tmp, 'early');
    const id = taskId(SPECS[0]!);
    const dir = join(root, 'multiuser', 'return', 'dev', id);
    mkdirSync(join(dir, 'mutations'), { recursive: true });
    cpSync(join(SET_DIR, id, 'task.toml'), join(dir, 'task.toml'));
    cpSync(join(SET_DIR, id, 'oracle.json'), join(dir, 'oracle.json'));
    const early = JSON.parse(readFileSync(join(SET_DIR, id, 'oracle.json'), 'utf8')) as { id: string; turns: Array<{ turn: number; calls: Array<{ tool: string }> }> };
    const dm = early.turns[6]!.calls.find((c) => c.tool === 'send_dm')!;
    early.turns[6]!.calls = early.turns[6]!.calls.filter((c) => c !== dm);
    early.turns[1]!.calls = [dm];
    writeFileSync(join(dir, 'mutations', 'notice.json'), JSON.stringify({ ...early, id: 'notice' }));
    const cell: Cell = { id: 'mut', harness: 'scripted', model: 'none', slice: 'multiuser', split: 'dev', repetitions: 1, ceiling: { input_tokens: 0, output_tokens: 0 }, harness_mode: 'scripted', script: 'mutations', tasks: [id], task_set: 'return' };
    const { records } = await runWeek(tmp, [cell], root, await loadGrader());
    expect(records).toHaveLength(1);
    const notice = records[0]!.predicates.find((p) => p.id === 'notice')!;
    expect(notice.passed).toBe(false);
    expect(notice.evidence).toContain('since 2026-10-26');
    expect(records[0]!.predicates.filter((p) => !p.passed).map((p) => p.id)).toEqual(['notice']);
  }, 120_000);
});
