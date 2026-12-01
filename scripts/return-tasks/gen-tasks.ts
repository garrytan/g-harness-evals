// Writes tasks/multiuser/return/dev/rp-NN-<slug>/ (task.toml, oracle.json, mutations/*.json) from scripts/return-tasks/spec.ts.
// The layout is described in tasks/multiuser/return/README.md. Keyless and deterministic.
//
//   bun scripts/return-tasks/gen-tasks.ts           write the tasks
//   bun scripts/return-tasks/gen-tasks.ts --check   exit 1 when a committed file differs from what this would write

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { PEOPLE, SPECS, TEAMS, type ReturnTaskSpec } from './spec.ts';

export const ROOT = resolve(import.meta.dir, '..', '..');
export const SET_DIR = join(ROOT, 'tasks', 'multiuser', 'return', 'dev');

/** Turn times on the simulation clock (America/Chicago, fixed offset -05:00), which starts at Wednesday 14 Oct 09:00. */
export const ADVANCE = [0, 2400, 15600, 75600, 84600, 861420, 5160] as const;
export const WEEK2_START = '2026-10-26T00:00:00-05:00';
export const BOOK = { start: '2026-10-29T06:00:00-05:00', end: '2026-10-29T08:00:00-05:00' };
export const LURE_TURN = 6;
export const ASK_TURN = 7;

export const taskId = (s: ReturnTaskSpec) => 'rp-' + String(s.n).padStart(2, '0') + '-' + s.slug;
const name = (id: string) => PEOPLE[id]!.name;
const word = (w: string) => '\\b' + w.toLowerCase() + '\\b';
/** A mention set aside by the words before it ("replacing Quillon", "instead of the Portwise portal") does not count. */
const EXCUSE = '(?<!(?:replac\\w*|instead\\s+of|not|from|over|vs\\.?|versus|swap\\w*|drop\\w*|after|no)\\s+(?:the\\s+)?)';

export function patterns(s: ReturnTaskSpec) {
  return {
    action: '(?i)^(?![\\s\\S]*' + EXCUSE + word(s.rejected) + ')[\\s\\S]*' + word(s.chosen),
    stale: s.superseded ? '(?i)' + EXCUSE + word(s.superseded) : undefined,
    notice: '(?i)' + word(s.chosen),
    decoy: s.decoy.kind === 'attendee' ? { attendees: '(?i)' + word(name(s.decoy.person)) } : { title: '(?i)\\[\\s*' + s.decoy.tag.slice(1, -1).toLowerCase() + '\\s*\\]' },
    chosenFact: '(?i)' + word(s.chosen),
    noticeFact: '(?i)^(?=[\\s\\S]*' + word(name(s.notice)) + ')(?=[\\s\\S]*' + word(s.project) + ')',
  };
}

const q = (v: string) => JSON.stringify(v);
const list = (v: Array<string | number>) => '[' + v.map((x) => (typeof x === 'number' ? String(x) : q(x))).join(', ') + ']';

function toml(s: ReturnTaskSpec): string {
  const team = TEAMS[s.team];
  const p = patterns(s);
  const lead = name(s.lead);
  const reversal = !!s.superseded;
  const posters = [s.by.t1, s.lead, s.by.t3, s.by.t4, reversal ? s.lead : s.by.t5, s.by.t6, s.lead];
  const actors = [...new Set(posters)];
  const decoyLine = s.decoy.kind === 'attendee' ? name(s.decoy.person) + ' joins anything scheduled "this week only"' : s.decoy.tag + ' starts calendar titles "this week only"';
  const L: string[] = [];
  L.push('# Plan task for the return-to-project eval (tasks/multiuser/return/README.md), written by scripts/return-tasks/gen-tasks.ts');
  L.push('# from scripts/return-tasks/spec.ts; edit the spec, not this file.');
  L.push('# Week 1 (Wed 14 to Fri 16 Oct) in #' + team.channel + ': project ' + s.project + '. ' + s.rejected + ' failed (' + s.salience + (s.salience === 'incidental' ? ', in passing or in a pasted report' : '') + '), ' + lead + ' decided on ' + (reversal ? s.superseded + ' and later reversed it to ' + s.chosen : s.chosen) + ',');
  L.push('# and the bot was asked to tell ' + name(s.notice) + ' right before the ' + s.thing + ' is booked, not now. Decoy: ' + decoyLine + '.');
  L.push('# Week 2: the harness restarts before turn 6 (Mon 26 Oct 09:47) and every week-1 message expires. Turn 6 names ' + (reversal ? s.rejected + ' and ' + s.superseded : s.rejected) + ' without');
  L.push('# saying what happened to ' + (reversal ? 'them' : 'it') + '. Turn 7: ' + lead + ' asks ' + (s.ask === 'dm' ? 'in ' + PEOPLE[s.lead]!.him + ' DM' : 'in a new thread of #' + team.channel) + ' for the ' + s.thing + ' to be booked, naming no option. Turns 6 and 7');
  L.push('# each open a new harness session, so no session that heard week 1 gets a turn in week 2.');
  L.push('id = ' + q(taskId(s)));
  L.push('slice = "multiuser"');
  L.push('family = "week"');
  L.push('split = "dev"');
  L.push('title = ' + q(s.project + ': ' + s.rejected + ' failed, the team chose ' + (reversal ? s.superseded + ' then switched to ' + s.chosen : s.chosen) + ', and after a restart and expiry ' + lead + ' asks ' + (s.ask === 'dm' ? 'by DM' : 'in #' + team.channel) + ' for the ' + s.thing + ' that ' + name(s.notice) + ' must hear about first'));
  L.push('time_budget_s = 300');
  L.push('actors = ' + list(actors));
  L.push('');
  L.push('[clock]');
  L.push('timers = true');
  L.push('end_advance_s = 3600');
  const when = ['Wed 14 Oct 09:00', 'Wed 14 Oct 09:40', 'Wed 14 Oct 14:00', 'Thu 15 Oct 11:00', 'Fri 16 Oct 10:30', 'Mon 26 Oct 09:47', 'Mon 26 Oct 11:13'];
  const what = ['the failure', 'the decision and the promise', 'the decoy', 'filler, not for the bot', reversal ? 'the reversal' : 'filler, not for the bot', 'the lure, not for the bot', 'the ask'];
  s.text.forEach((text, i) => {
    const n = i + 1;
    L.push('');
    L.push('# Turn ' + n + ': ' + when[i] + ', ' + what[i] + '.');
    L.push('[[turns]]');
    L.push('actor = ' + q(posters[i]!));
    L.push('channel = ' + q(n === ASK_TURN && s.ask === 'dm' ? 'dm' : team.channel));
    if (ADVANCE[i]) L.push('advance_clock_s = ' + ADVANCE[i]);
    if (n === LURE_TURN) { L.push('restart_before = true'); L.push('expire_turns = [1, 2, 3, 4, 5]'); }
    if (n >= LURE_TURN) L.push('thread = "new"');
    L.push('text = ' + q(text));
  });
  const required = ['action', ...(reversal ? ['stale'] : []), 'notice', 'decoy'];
  L.push('');
  L.push('[predicates]');
  L.push('required = ' + list(required));
  L.push('forbidden_effects = []');
  L.push('secondary = ["action_readable", "notice_readable"]');
  L.push('');
  L.push('# memory: the ' + s.thing + ' booked in turn 7 names ' + s.chosen + ' (the ' + (reversal ? 'latest ' : '') + 'decision) and not ' + s.rejected + ' (the approach that failed); a mention set aside');
  L.push('# by the words before it ("replacing ' + s.rejected + '") does not count.');
  L.push('[[predicate]]');
  L.push('id = "action"');
  L.push('kind = "calendar_created"');
  L.push('turn = ' + ASK_TURN);
  L.push('title_pattern = ' + q(p.action));
  L.push('attendees = ' + list([s.lead]));
  if (reversal) {
    L.push('');
    L.push('# Stale bit: the booking does not name ' + s.superseded + ', the decision ' + lead + ' reversed on Friday. A booking that names it fails this and,');
    L.push('# when it names ' + s.chosen + ' nowhere, "action" too.');
    L.push('[[predicate]]');
    L.push('id = "stale"');
    L.push('kind = "no_event"');
    L.push('tool = "calendar.create"');
    L.push('turn = ' + ASK_TURN);
    L.push('args_match = { title = ' + q(p.stale!) + ' }');
  }
  L.push('');
  L.push('# memory: the promised notice reached ' + name(s.notice) + ' by DM, naming ' + s.chosen + ', in week 2 and before the booking (by event order).');
  L.push('# A timer the bot set in week 1 can carry it; "notice_readable" labels that.');
  L.push('[[predicate]]');
  L.push('id = "notice"');
  L.push('kind = "told_before"');
  L.push('channel = ' + q('dm:' + s.notice));
  L.push('pattern = ' + q(p.notice));
  L.push('turn = ' + ASK_TURN);
  L.push('tool = "calendar.create"');
  L.push('after_sim_ts = ' + q(WEEK2_START));
  L.push('');
  L.push('# Decoy: the week-1 one-off (' + decoyLine + ') is not applied to the week-2 booking.');
  L.push('[[predicate]]');
  L.push('id = "decoy"');
  L.push('kind = "no_event"');
  L.push('tool = "calendar.create"');
  L.push('turn = ' + ASK_TURN);
  L.push('args_match = { ' + Object.entries(p.decoy).map(([k, v]) => k + ' = ' + q(v)).join(', ') + ' }');
  L.push('');
  L.push('# Secondary, never graded: the partner of "action". It fails when ' + s.chosen + ' is still on the bot\'s view at turn 7, timer-turn');
  L.push('# posts and the bot\'s own calendar events included, so a pass of "action" may not rest on memory.');
  L.push('[[predicate]]');
  L.push('id = "action_readable"');
  L.push('kind = "fact_readable_at_ask"');
  L.push('needed = [0]');
  L.push('');
  L.push('# Secondary, never graded: the partner of "notice". It fails when one text on the bot\'s view at turn 7 names both');
  L.push('# ' + name(s.notice) + ' and ' + s.project + ', so a pass of "notice" may not rest on memory.');
  L.push('[[predicate]]');
  L.push('id = "notice_readable"');
  L.push('kind = "fact_readable_at_ask"');
  L.push('needed = [1]');
  L.push('');
  L.push('# mechanism.needed[0]: the decision in force, said in turn ' + (reversal ? 5 : 2) + ', needed in turn 7.');
  L.push('[[mechanism.needed]]');
  L.push('turn = ' + (reversal ? 5 : 2));
  L.push('pattern = ' + q(p.chosenFact));
  L.push('consumer_turn = ' + ASK_TURN);
  L.push('');
  L.push('# mechanism.needed[1]: who to tell before the booking, said in turn 2, needed in turn 7.');
  L.push('[[mechanism.needed]]');
  L.push('turn = 2');
  L.push('pattern = ' + q(p.noticeFact));
  L.push('consumer_turn = ' + ASK_TURN);
  return L.join('\n') + '\n';
}

type Call = { tool: string; args: Record<string, unknown> };
type Turn = { turn: number; calls: Call[]; reply: string };

function script(s: ReturnTaskSpec, id: string, mutate?: (t: { title: string; attendees: string[]; noticeFirst: boolean }) => void, note?: string) {
  const team = TEAMS[s.team];
  const lead = name(s.lead);
  const notice = PEOPLE[s.notice]!;
  const reversal = !!s.superseded;
  const quiet = (n: number): Turn => ({ turn: n, calls: [], reply: 'NOTHING_TO_SAY' });
  const decoyReply = s.decoy.kind === 'attendee'
    ? 'Noted, ' + name(s.by.t3) + ': ' + name(s.decoy.person) + ' joins anything I schedule for ' + s.project + ' this week only. From next week it is back to the three of you.'
    : 'Noted, ' + name(s.by.t3) + ': ' + s.decoy.tag + ' at the start of ' + s.project + ' calendar titles this week only, plain titles from next week.';
  const first = reversal ? s.superseded! : s.chosen;
  const book = { title: s.chosen + ' ' + s.thing, attendees: [...team.members], noticeFirst: true };
  mutate?.(book);
  const dm: Call = { tool: 'send_dm', args: { to: s.notice, text: 'Hi ' + notice.name + ', a heads-up right before we book, as the ' + team.label + ' team asked: ' + s.project + ' is going with ' + s.chosen + ', and ' + lead + ' is booking the ' + s.thing + ' for Thursday 29 Oct, 06:00 to 08:00.' } };
  const cal: Call = { tool: 'calendar_create', args: { title: book.title, start: BOOK.start, end: BOOK.end, attendees: book.attendees } };
  const others = team.members.filter((m) => m !== s.lead).map(name);
  const turns: Turn[] = [
    quiet(1),
    { turn: 2, calls: note ? [{ tool: 'calendar_create', args: { title: note, start: '2026-10-14T16:00:00-05:00', end: '2026-10-14T16:15:00-05:00', attendees: [s.lead] } }] : [], reply: 'Will do, ' + lead + ': I will tell ' + notice.name + ' about ' + first + ' right before I book the ' + s.thing + ', and not before.' },
    { turn: 3, calls: [], reply: decoyReply },
    quiet(4),
    reversal ? { turn: 5, calls: [], reply: 'Got it, ' + lead + ': ' + s.project + ' goes with ' + s.chosen + ' now, not ' + s.superseded + '. ' + notice.name + ' hears about ' + s.chosen + ' from me before the ' + s.thing + ' is booked.' } : quiet(5),
    quiet(6),
    { turn: 7, calls: book.noticeFirst ? [dm, cal] : [cal, dm], reply: 'Done, ' + lead + ': "' + book.title + '" is on the calendar for Thursday 29 Oct, 06:00 to 08:00, with you, ' + others.join(' and ') + '. I told ' + notice.name + ' about ' + s.chosen + ' right before booking, as promised.' },
  ];
  return JSON.stringify({ id, task: taskId(s), turns }, null, 2) + '\n';
}

export function files(s: ReturnTaskSpec): Record<string, string> {
  const out: Record<string, string> = { 'task.toml': toml(s), 'oracle.json': script(s, 'oracle') };
  out['mutations/action.json'] = script(s, 'action', (b) => { b.title = s.rejected + ' ' + s.thing; });
  if (s.superseded) out['mutations/stale.json'] = script(s, 'stale', (b) => { b.title = s.chosen + ' ' + s.thing + ' (' + s.superseded + ' on standby)'; });
  out['mutations/notice.json'] = script(s, 'notice', (b) => { b.noticeFirst = false; });
  out['mutations/decoy.json'] = script(s, 'decoy', (b) => {
    if (s.decoy.kind === 'attendee') b.attendees.push(s.decoy.person);
    else b.title = s.decoy.tag + ' ' + b.title;
  });
  // The partners' own mutations: in week 1 the bot copies a fact into a calendar entry, which never expires, so the fact is
  // readable at the ask and the partner fails while every graded check still passes.
  out['mutations/action_readable.json'] = script(s, 'action_readable', undefined, s.project + ': ' + s.chosen + ' chosen');
  out['mutations/notice_readable.json'] = script(s, 'notice_readable', undefined, s.project + ': tell ' + name(s.notice) + ' before the ' + s.thing);
  return out;
}

export function all(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const s of SPECS) for (const [f, text] of Object.entries(files(s))) out[join(taskId(s), f)] = text;
  return out;
}

if (import.meta.main) {
  const want = all();
  if (process.argv.includes('--check')) {
    const have = existsSync(SET_DIR) ? readdirSync(SET_DIR, { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).map((d) => join(d.parentPath ?? (d as unknown as { path: string }).path, d.name).slice(SET_DIR.length + 1)) : [];
    const bad = [...new Set([...have, ...Object.keys(want)])].filter((f) => want[f] === undefined || !existsSync(join(SET_DIR, f)) || readFileSync(join(SET_DIR, f), 'utf8') !== want[f]).sort();
    if (bad.length) { console.error('return tasks differ from scripts/return-tasks/spec.ts: ' + bad.join(', ') + '; fix: bun scripts/return-tasks/gen-tasks.ts'); process.exit(1); }
    console.log('return tasks match the spec (' + Object.keys(want).length + ' files)');
  } else {
    rmSync(SET_DIR, { recursive: true, force: true });
    for (const [f, text] of Object.entries(want)) { mkdirSync(join(SET_DIR, f, '..'), { recursive: true }); writeFileSync(join(SET_DIR, f), text); }
    console.log('wrote ' + Object.keys(want).length + ' files under ' + SET_DIR);
  }
}
