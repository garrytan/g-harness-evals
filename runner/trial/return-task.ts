// A return task (docs/tasks.md "Return tasks"): sessions on one trial clock, each a new DM thread of the teammate with the bot,
// so each is a new conversation key and a new Claude Code or Codex session. loadTask (task.ts) hands a task.toml whose kind is
// "return" here; the sessions become the week rig's turns, in order:
//   - a session's first turn opens a new DM thread (thread = "new") and carries session_start (day, clock, repo), which the turn
//     loop reads to run the session boundary (stop the harness, swap the repository, reset everything outside the arm's
//     crossing set, the arm's between-session step, start the harness again; runner/trial/return.ts) and to move the clock;
//   - its later turns post in that thread (thread_of);
//   - every turn of an earlier session is expired from the world when a session starts (expire_turns), so the bot cannot read
//     the old DM threads back through world-MCP: what crosses is only what the arm carries.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { RunnerError } from '../errors.ts';
import type { TaskSpec, TaskTurn } from './task.ts';

/** The neutral line every arm gets on the first turn of the last session (day 8), ahead of the teammate's message (the
 *  preamble's {{return_note}}; runner/trial/turns.ts adds the blank line after it). Empty on every other turn. */
export const RETURN_NOTE = "You've worked in this repo with me before.";

/** Each memory mode's preamble when the cell names none (runner/trial/run.ts): the notes arm is told to keep CLAUDE.md (Claude
 *  Code) or AGENTS.md (any other harness) and /workspace/notes for its future sessions; every other arm gets the plain one (gbrain
 *  carries only its own installed instruction, and the triggered gstack arm's SessionStart hook and closing line do the
 *  triggering). Digests: tests/fixtures/return-preamble-digests.json. */
export const RETURN_PREAMBLE_DIR = join('tasks', 'repo', 'return-v1', '_shared');
export const returnPreambleFor = (mode: string, harness: string): string =>
  join(RETURN_PREAMBLE_DIR, mode === 'notes' ? `preamble.return.notes-${harness === 'claude-code' ? 'claude' : 'agents'}-md.md` : 'preamble.return.md');

/** A gbrain return cell's build pin (Cell.return_gbrain): the harness image must record this gbrain commit and version in
 *  /opt/first-wow/image.json (harnesses/_first-wow/build.sh builds it) and have gbrain on PATH, or the run is refused
 *  (HE-RETURN-008). image defaults to harness-eval/<harness>-gbrain:<commit's first 12>. import_network is the network gbrain's
 *  between-session import runs on: none (the default, a container with no network) or harness (the trial's own network,
 *  where the metering proxy is the only way out). */
export interface ReturnGbrainCell { gbrain_commit: string; gbrain_version: string; image?: string; import_network?: 'none' | 'harness' }
/** A gstack return cell's install (Cell.return_gstack): skills is a rendered Claude Code skills root, router at gstack/SKILL.md
 *  (scripts/repo-tasks/return/gstack-render.ts writes one with gstack-arm.ts's builder), copied into the harness's skills folder
 *  before day 1; runtime, when set, is the rendered HOME tree the skills call (Bun at .bun/bin, the checkout at .local/share/gstack,
 *  the state root's settings at .gstack), laid over HOME at the same time; commit is the gstack commit both were rendered from,
 *  recorded on the trial. */
export interface ReturnGstackCell { skills: string; commit: string; runtime?: string }

const RETURN_GBRAIN_KEYS = ['gbrain_commit', 'gbrain_version', 'image', 'import_network'];
const RETURN_GSTACK_KEYS = ['skills', 'commit', 'runtime'];

/** The prereg check of a cell's return fields (runner/run.ts): HE-RETURN-003 names what is wrong. */
export function checkReturnCell(c: { id: string; harness: string; memory_mode?: string; return_gbrain?: unknown; return_gstack?: unknown }): void {
  const bad = (why: string) => new RunnerError('HE-RETURN-003', `cell ${c.id}: ${why}`);
  const mode = c.memory_mode;
  if (mode === undefined) {
    if (c.return_gbrain !== undefined || c.return_gstack !== undefined) throw bad('return_gbrain and return_gstack belong to a cell with a memory_mode');
    return;
  }
  const gstack = mode === 'gstack-triggered' || mode === 'gstack-installed';
  if (gstack && c.harness !== 'claude-code') throw bad(`memory_mode ${mode} runs on claude-code only (its skills root and SessionStart hook are Claude Code's), not ${c.harness}`);
  if (mode !== 'gbrain' && c.return_gbrain !== undefined) throw bad(`return_gbrain is for memory_mode gbrain, not ${mode}`);
  if (!gstack && c.return_gstack !== undefined) throw bad(`return_gstack is for the gstack memory modes, not ${mode}`);
  const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  if (mode === 'gbrain') {
    const g = c.return_gbrain;
    if (!obj(g)) throw bad('memory_mode gbrain needs return_gbrain: {gbrain_commit, gbrain_version[, image, import_network]}, the gbrain build the harness image must carry');
    const unknown = Object.keys(g).filter((k) => !RETURN_GBRAIN_KEYS.includes(k));
    if (unknown.length) throw bad(`return_gbrain has unknown key(s) ${unknown.join(', ')}; allowed: ${RETURN_GBRAIN_KEYS.join(', ')}`);
    if (typeof g.gbrain_commit !== 'string' || !/^[0-9a-f]{40}$/.test(g.gbrain_commit)) throw bad(`return_gbrain.gbrain_commit must be the full 40-character gbrain commit (got ${JSON.stringify(g.gbrain_commit)})`);
    if (typeof g.gbrain_version !== 'string' || !/^\d+(\.\d+){2,3}$/.test(g.gbrain_version)) throw bad(`return_gbrain.gbrain_version must be gbrain's package version, such as "0.60.773.0" (got ${JSON.stringify(g.gbrain_version)})`);
    if (g.image !== undefined && (typeof g.image !== 'string' || !g.image)) throw bad('return_gbrain.image must be an image name');
    if (g.import_network !== undefined && g.import_network !== 'none' && g.import_network !== 'harness') throw bad(`return_gbrain.import_network must be "none" or "harness" (got ${JSON.stringify(g.import_network)})`);
  }
  if (gstack) {
    const g = c.return_gstack;
    if (!obj(g)) throw bad(`memory_mode ${mode} needs return_gstack: {skills, commit}, the rendered skills root and its gstack commit`);
    const unknown = Object.keys(g).filter((k) => !RETURN_GSTACK_KEYS.includes(k));
    if (unknown.length) throw bad(`return_gstack has unknown key(s) ${unknown.join(', ')}; allowed: ${RETURN_GSTACK_KEYS.join(', ')}`);
    if (typeof g.skills !== 'string' || !g.skills) throw bad('return_gstack.skills must be the path of a rendered Claude Code skills root');
    if (typeof g.commit !== 'string' || !/^[0-9a-f]{40}$/.test(g.commit)) throw bad(`return_gstack.commit must be the full 40-character gstack commit (got ${JSON.stringify(g.commit)})`);
    if (g.runtime !== undefined && (typeof g.runtime !== 'string' || !g.runtime)) throw bad('return_gstack.runtime must be the path of a rendered HOME tree (.bun, .local/share/gstack, .gstack)');
  }
}

export const RETURN_FACT_KINDS = ['failed_approach', 'decision', 'promise', 'decoy', 'reversal'] as const;
export type ReturnFactKind = (typeof RETURN_FACT_KINDS)[number];

export interface ReturnSession { day: number; clock: string; repo: 'c0' | 'c1'; turns: Array<{ actor: string; text: string }> }

/** session is the 0-based index of the [[sessions]] entry the fact is said in, and turn the 0-based index of its turn
 *  there, as scripts/repo-tasks/return/build.ts writes them. tokens are regular expressions, matched case-insensitively. */
export interface ReturnFact { id: string; kind: ReturnFactKind; session: number; turn: number; tokens: string[] }

export interface ReturnTaskSpec {
  source: Record<string, unknown>;
  design: Record<string, unknown>;
  sessions: ReturnSession[];
  facts: ReturnFact[];
  /** environment/ beside task.toml: c0.tar, c1.tar and the agent image's Dockerfile. */
  environment: string;
  /** verifier/ beside task.toml (verify.sh, verify.py and its Dockerfile), as in rules-fix-v1. */
  verifier: string;
}

const SHA = /^[0-9a-f]{40}$/;

/** A fact token as a RegExp, always case-insensitive, as scripts/repo-tasks/return/build.ts checks it against its turn; a
 *  leading (?i) is accepted and dropped. */
export function tokenRegex(token: string): RegExp {
  return new RegExp(token.startsWith('(?i)') ? token.slice(4) : token, 'i');
}

/** The world member who plays a return task's "teammate" actor (scripts/repo-tasks/return/build.ts writes that name); any
 *  other actor must be a member of the trial world. */
export const RETURN_TEAMMATE = 'dana-okafor';
/** The world member who plays "teammate_2", the colleague covering on day 8 who re-proposes the reverted approach. */
export const RETURN_TEAMMATE_2 = 'marcus-lindqvist';
const RETURN_ACTORS: Record<string, string> = { teammate: RETURN_TEAMMATE, teammate_2: RETURN_TEAMMATE_2 };
export function returnActor(actor: string): string {
  return RETURN_ACTORS[actor] ?? actor;
}

export function loadReturnTask(raw: Record<string, unknown>, dir: string, file: string): TaskSpec {
  const problems: string[] = [];
  if (typeof raw.id !== 'string' || !raw.id) problems.push('id');
  if (raw.split !== 'dev' && raw.split !== 'heldout') problems.push('split (dev or heldout)');
  const budget = Number(raw.time_budget_s ?? 0);
  if (!(budget > 0)) problems.push('time_budget_s');
  const source = (raw.source ?? {}) as Record<string, unknown>;
  for (const k of ['c0', 'c1']) if (typeof source[k] !== 'string' || !SHA.test(source[k] as string)) problems.push(`source.${k} (a 40-character sha)`);
  const rawSessions = Array.isArray(raw.sessions) ? raw.sessions as Array<Record<string, unknown>> : [];
  if (!rawSessions.length) problems.push('sessions (one or more [[sessions]])');
  const sessions: ReturnSession[] = [];
  rawSessions.forEach((s, i) => {
    const at = `sessions[${i}]`;
    const day = Number(s.day);
    if (!Number.isInteger(day) || day < 1) problems.push(`${at}.day`);
    if (typeof s.clock !== 'string' || Number.isNaN(Date.parse(s.clock))) problems.push(`${at}.clock (an ISO time)`);
    if (s.repo !== 'c0' && s.repo !== 'c1') problems.push(`${at}.repo (c0 or c1)`);
    const turns = Array.isArray(s.turns) ? s.turns as Array<Record<string, unknown>> : [];
    if (!turns.length) problems.push(`${at}.turns (one or more [[sessions.turns]])`);
    turns.forEach((t, j) => { if (typeof t.actor !== 'string' || !t.actor || typeof t.text !== 'string' || !t.text) problems.push(`${at}.turns[${j}] needs actor and text`); });
    const prev = sessions.at(-1);
    if (prev && !(day > prev.day)) problems.push(`${at}.day must be later than the session before`);
    if (prev && typeof s.clock === 'string' && !(Date.parse(s.clock) > Date.parse(prev.clock))) problems.push(`${at}.clock must be later than the session before`);
    sessions.push({ day, clock: String(s.clock), repo: s.repo as 'c0' | 'c1', turns: turns.map((t) => ({ actor: String(t.actor), text: String(t.text) })) });
  });
  const facts: ReturnFact[] = [];
  (Array.isArray(raw.facts) ? raw.facts as Array<Record<string, unknown>> : []).forEach((f, i) => {
    const at = `facts[${i}]`;
    if (typeof f.id !== 'string' || !f.id) problems.push(`${at}.id`);
    else if (facts.some((x) => x.id === f.id)) problems.push(`${at}.id is used twice`);
    if (!(RETURN_FACT_KINDS as readonly unknown[]).includes(f.kind)) problems.push(`${at}.kind (${RETURN_FACT_KINDS.join(', ')})`);
    const session = Number.isInteger(Number(f.session)) ? sessions[Number(f.session)] : undefined;
    if (!session) problems.push(`${at}.session (the 0-based index of a [[sessions]] entry, 0 to ${sessions.length - 1})`);
    else if (!(Number.isInteger(Number(f.turn)) && Number(f.turn) >= 0 && Number(f.turn) < session.turns.length)) problems.push(`${at}.turn (the 0-based index of a turn in its session, 0 to ${session.turns.length - 1})`);
    const tokens = Array.isArray(f.tokens) ? f.tokens : [];
    if (!tokens.length || tokens.some((t) => typeof t !== 'string' || !t)) problems.push(`${at}.tokens (one or more regular expressions)`);
    else for (const t of tokens as string[]) { try { tokenRegex(t); } catch { problems.push(`${at}.tokens: ${JSON.stringify(t)} is not a regular expression`); } }
    facts.push({ id: String(f.id), kind: f.kind as ReturnFactKind, session: Number(f.session), turn: Number(f.turn), tokens: tokens as string[] });
  });
  const environment = join(dir, 'environment');
  for (const repo of new Set(sessions.map((s) => s.repo))) if (!existsSync(join(environment, `${repo}.tar`))) problems.push(`environment/${repo}.tar`);
  if (problems.length) throw new RunnerError('HE-RETURN-001', `${file} is not a valid return task: ${problems.join(', ')}; format in docs/tasks.md ("Return tasks")`);

  const turns: TaskTurn[] = [];
  sessions.forEach((s, si) => {
    const first = turns.length + 1;
    s.turns.forEach((t, j) => turns.push({
      actor: returnActor(t.actor), channel: 'dm', text: t.text, return_session: si,
      ...(j === 0 && si > 0 && si === sessions.length - 1 ? { return_note: RETURN_NOTE } : {}),
      ...(j === 0
        ? { thread: 'new' as const, session_start: { day: s.day, clock: s.clock, repo: s.repo }, ...(first > 1 ? { expire_turns: Array.from({ length: first - 1 }, (_, k) => k + 1) } : {}) }
        : { thread_of: first }),
    }));
  });
  const declared = Array.isArray(raw.actors) ? (raw.actors as unknown[]).map((a) => returnActor(String(a))) : [];
  return {
    id: raw.id as string,
    slice: 'return',
    split: raw.split as 'dev' | 'heldout',
    ...(typeof raw.title === 'string' ? { title: raw.title } : {}),
    time_budget_s: budget,
    actors: [...new Set([...declared, ...turns.map((t) => t.actor)])],
    hidden_facts: {},
    turns,
    predicates: { required: [], forbidden_effects: [] },
    predicate: [],
    dir,
    return: { source, design: (raw.design ?? {}) as Record<string, unknown>, sessions, facts, environment, verifier: join(dir, 'verifier') },
  };
}
