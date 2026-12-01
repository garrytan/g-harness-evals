// The exposure signals and the clean-arm audit of one review-proven-bugs session on QM (cell H3, plan "Exposure gate"),
// read from QM's own record: the stored session trace (GET /v1/admin/sessions/:id), the model requests QM captured for
// it (GET /v1/admin/sessions/:id/llm), the deployment layer, the org SOUL, the files QM synced under .agent-skills and the
// unit image's file listing. Pure, no I/O; qm-session.ts calls it once per session and
// tests/review-proven-bugs/qm-session.test.ts feeds it fixtures.
//
//   skill_opened   gstack-review was opened: a skills read, a files read of gstack-review/SKILL.md or a clean shell read of
//                  it (harnesses/qm/skill-opens.ts's rule), whose answer holds a line of the installed SKILL.md body when the
//                  installed edition ships one. skill_open_how names the first such open's route (skills, files, execute).
//   readers        QM's subagent launches and the reports that reached the reviewing session before its turn ended
//                  (harnesses/qm/gstack/review-signals.ts), when QM offered its subagents tool (on every turn at the
//                  crew pin). null when it offered none and nothing was launched, since no reader could start.
//   first_step_matched  the first execute after the open matches the edition's first_step_marker (first-step.ts);
//                  false when the skill was not opened. first_step is that command.
//   second_model   null on QM: gstack's QM edition has no second-model reader and the cell runs one model route.
//   audit          reads of any gstack path in the session: a skills read of a skill named gstack*, a files read of a path
//                  holding the word gstack, or a shell read of one (got-skill.ts's reader rule), each call counted once.
//                  The preflight adds, for every arm, the deployment layer's skill files, the gstack word in the org SOUL
//                  and in the first system prompt, gstack files in the unit image and gstack folders QM synced under
//                  .agent-skills. The unit repo's own skills (.agents/skills/*, skills/*, .claude/skills/* in the work tree)
//                  are not gstack: their reads are repo_skill_reads and their files image_repo_skill_files (skill-files.ts).
//                  A plain arm is clean only with no read and no gstack anywhere in that list, contaminated
//                  with any, and unobservable when some evidence could not be read. installed and told arms are
//                  not-applicable; their preflight shows the edition in the layer and every edition skill listed whole.
import { requestCalls, skillOpens, traceCalls } from '../../../harnesses/qm/skill-opens.ts';
import { reviewSignals, type ReaderMap } from '../../../harnesses/qm/gstack/review-signals.ts';
import { indexHas, indexIntact } from '../../../harnesses/qm/gstack/s1e-count.ts';
import { shellReadArgs } from '../../skill-resolver/got-skill.ts';
import type { Arm } from './prompt.ts';
import type { SessionRecord } from './record.ts';
import { isSkillMd, skillFileKind } from './skill-files.ts';
import { firstStep, firstStepBoth, REVIEW_FIRST_STEP_MARKER, REVIEW_FIRST_STEP_MARKER_STRICT } from './first-step.ts';

export const REVIEW_SKILL = 'gstack-review';
export const GSTACK_WORD = /(?:^|[^a-z])gstack/i;
const NO_MAP: ReaderMap = { schema_version: 1, gstack: { repo: '', sha: '' }, checklists: {}, adversarial: [] };
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

type Body = Record<string, unknown>;
type Call = ReturnType<typeof traceCalls>[number];

/** Every tool call of the session once: the stored trace's, then any the captured requests hold that the trace lacks. */
export function sessionCalls(session: unknown, requests: readonly Body[]): Call[] {
  const trace = traceCalls(session);
  const seen = new Set(trace.map((c) => c.id).filter(Boolean));
  const extra = new Map<string, Call>();
  for (const body of requests) for (const c of requestCalls(body)) {
    if (c.id && seen.has(c.id)) continue;
    const key = c.id ?? JSON.stringify([c.tool, c.args]);
    const prev = extra.get(key);
    if (!prev || (prev.resultText === null && c.resultText !== null)) extra.set(key, c);
  }
  return [...trace, ...extra.values()];
}

/** The first line of a SKILL.md body long enough to identify it in a tool answer, or null. */
export function bodyLine(skillMd: string | null): string | null {
  if (!skillMd) return null;
  const body = skillMd.replace(/^---\n[\s\S]*?\n---\n/, '');
  return body.split('\n').map((l) => l.trim()).find((l) => l.length >= 24 && !l.startsWith('<!--')) ?? null;
}

/** Whether gstack-review was opened, and how. skillMd is the installed edition's gstack-review/SKILL.md, or null when the
 *  arm installs none (plain, or an edition without the skill): then any open QM answered counts. */
export function reviewOpen(session: unknown, requests: readonly Body[], skillMd: string | null): { opened: boolean; how: string | null; refused: number } {
  const { call_id: _, ...open } = reviewOpenAt(session, requests, skillMd);
  return open;
}

/** reviewOpen plus the call id of the first delivered open, where the first step starts. */
export function reviewOpenAt(session: unknown, requests: readonly Body[], skillMd: string | null): { opened: boolean; how: string | null; refused: number; call_id: string | null } {
  const opens = skillOpens({ catalog: [REVIEW_SKILL], session, requests: [...requests] });
  const calls = sessionCalls(session, requests);
  const line = bodyLine(skillMd);
  const delivered = opens.opens.filter((o) => {
    if (!line) return true;
    const c = calls.find((x) => x.id === o.call_id);
    return !!c && (c.resultText ?? '').includes(line);
  });
  const refused = opens.refused.filter((o) => o.skill === REVIEW_SKILL).length;
  return { opened: delivered.length > 0, how: delivered[0] ? delivered[0].via + ' (' + delivered[0].source + ')' : null, refused, call_id: delivered[0]?.call_id ?? null };
}

/** QM's reader launches and reports, or nulls when QM offered no subagents tool and nothing was launched. */
export function readers(session: unknown, requests: readonly Body[], prompt: string): Pick<SessionRecord['exposure'], 'readers_started' | 'readers_returned' | 'readers_refused'> & { offered: boolean | null; note: string | null } {
  const s = reviewSignals({ session, requests: [...requests], map: NO_MAP, told: prompt, skill: REVIEW_SKILL });
  if (s.subagent_tool_offered !== true && !s.launches.length) return { readers_started: null, readers_returned: null, readers_refused: null, offered: s.subagent_tool_offered, note: 'QM offered no subagents tool, so no reader could start' };
  const name = (sid: string) => (s.launches.find((x) => x.session_id === sid)?.name ?? 'reader') + ':' + sid;
  return {
    readers_started: s.launches.filter((l) => l.session_id).map((l) => name(l.session_id!)),
    readers_returned: s.readers.filter((r) => r.returned_before_end).map((r) => name(r.session_id)),
    readers_refused: s.launches.filter((l) => l.refused).length,
    offered: s.subagent_tool_offered,
    note: null,
  };
}

/** The work tree QM's shell starts in (qm-session.ts WORKDIR); repo skill paths are read relative to it. */
export const WORK_TREES = ['/root/workspace'];
const repoSkill = (path: string) => isSkillMd(path) && skillFileKind(path, null, { workTrees: WORK_TREES, gstackShas: new Set() }) === 'repo_skill';

/** Reads of any gstack path, one line per call. A read of the unit repo's own skill (.agents/skills/*, skills/*,
 *  .claude/skills/* in the work tree) is never a gstack read; repoSkillReads lists those. */
export function gstackReads(calls: readonly Call[]): string[] {
  const out: string[] = [];
  for (const c of calls) {
    const action = str(c.args.action);
    if (c.tool === 'skills' && action === 'read' && GSTACK_WORD.test(str(c.args.name))) out.push('skills read ' + str(c.args.name));
    else if (c.tool === 'files' && action === 'read' && GSTACK_WORD.test(str(c.args.path)) && !repoSkill(str(c.args.path))) out.push('files read ' + str(c.args.path));
    else if (c.tool === 'execute' && shellReadArgs(str(c.args.command)).some((w) => GSTACK_WORD.test(w) && !repoSkill(w))) out.push('execute ' + str(c.args.command).replace(/\s+/g, ' ').slice(0, 160));
  }
  return out;
}

/** Reads of the unit repo's own SKILL.md files (repo_skill_read): recorded, never contamination. */
export function repoSkillReads(calls: readonly Call[]): string[] {
  const out: string[] = [];
  for (const c of calls) {
    if (c.tool === 'files' && str(c.args.action) === 'read' && repoSkill(str(c.args.path))) out.push('files read ' + str(c.args.path));
    else if (c.tool === 'execute') for (const w of shellReadArgs(str(c.args.command)).filter(repoSkill)) out.push('execute read ' + w);
  }
  return out;
}

/** What the driver read back around the turn; null where it could not be read. */
export interface Evidence {
  layer_paths: string[] | null;
  soul: string | null;
  first_system: string | null;
  image_gstack: string[] | null;
  agent_skills: string[] | null;
  /** the unit repo's own SKILL.md files in the image (qm-session.ts classifyListing); recorded, never contamination */
  image_repo_skills?: string[] | null;
}
/** The installed edition, for the preflight of an installed or told arm. */
export interface InstalledEdition { layer_paths: string[]; skills: Array<{ name: string; description: string }> }

export function preflight(arm: Arm, ev: Evidence, edition: InstalledEdition | null): { problems: string[]; unread: string[]; record: Record<string, unknown> } {
  const unread = Object.entries(ev).filter(([k, v]) => v === null && k !== 'image_repo_skills').map(([k]) => k);
  const problems: string[] = [];
  const syncedGstack = (ev.agent_skills ?? []).filter((p) => GSTACK_WORD.test(p.split('/.agent-skills/')[1] ?? p));
  const indexLines = ev.first_system === null ? null : ev.first_system.split('\n').filter((l) => l.startsWith('- ') && GSTACK_WORD.test(l.split(' ')[1] ?? ''));
  if (ev.image_gstack?.length) problems.push('the unit image holds gstack file(s): ' + ev.image_gstack.slice(0, 3).join(', '));
  if (ev.soul !== null && GSTACK_WORD.test(ev.soul)) problems.push('the org SOUL names gstack');
  if (arm === 'plain') {
    if (ev.layer_paths?.length) problems.push('the deployment layer holds ' + ev.layer_paths.length + ' skill file(s)');
    if (ev.first_system !== null && GSTACK_WORD.test(ev.first_system)) problems.push('the first system prompt names gstack');
    if (syncedGstack.length) problems.push('.agent-skills holds gstack file(s): ' + syncedGstack.slice(0, 3).join(', '));
  } else if (edition) {
    if (ev.layer_paths !== null && JSON.stringify(ev.layer_paths.slice().sort()) !== JSON.stringify(edition.layer_paths.slice().sort())) problems.push('the deployment layer differs from the edition');
    if (ev.first_system !== null) for (const s of edition.skills) {
      if (!indexHas(ev.first_system, s.name)) problems.push('the first system prompt does not list ' + s.name);
      else if (!indexIntact(ev.first_system, s)) problems.push('the first system prompt shortens the ' + s.name + ' description');
    }
  } else problems.push('no edition given for a ' + arm + ' arm');
  const record = {
    layer_skill_files: ev.layer_paths?.length ?? null,
    soul_names_gstack: ev.soul === null ? null : GSTACK_WORD.test(ev.soul),
    first_system_names_gstack: ev.first_system === null ? null : GSTACK_WORD.test(ev.first_system),
    first_system_gstack_index: indexLines,
    image_gstack_files: ev.image_gstack,
    image_repo_skill_files: ev.image_repo_skills ?? null,
    synced_gstack_files: ev.agent_skills === null ? null : syncedGstack,
    unread,
    problems,
  };
  return { problems, unread, record };
}

/** The record's audit block. */
export function audit(arm: Arm, calls: readonly Call[], ev: Evidence, edition: InstalledEdition | null): SessionRecord['audit'] {
  const reads = gstackReads(calls);
  const pf = preflight(arm, ev, edition);
  const verdict: SessionRecord['audit']['verdict'] = arm !== 'plain' ? 'not-applicable' : reads.length || pf.problems.length ? 'contaminated' : pf.unread.length ? 'unobservable' : 'clean';
  return { gstack_reads: reads.length, examples: reads.slice(0, 10), verdict, preflight: pf.record, repo_skill_reads: repoSkillReads(calls) };
}

/** The record's exposure block. A trace the readers detector cannot read (no prompt in it) leaves the reader fields null
 *  and says why. */
export function exposure(o: { session: unknown; requests: readonly Body[]; prompt: string; skillMd: string | null; marker?: string | null; arm?: Arm }): SessionRecord['exposure'] {
  const open = reviewOpenAt(o.session, o.requests, o.skillMd);
  const checkStep = open.opened || o.arm === 'plain';
  const step = checkStep
    ? firstStepBoth(qmExecuteCommands(sessionCalls(o.session, o.requests), open.opened ? open.call_id : null), o.marker ?? REVIEW_FIRST_STEP_MARKER_STRICT)
    : { first_step: null, first_step_matched: false, first_step_matched_strict: false, first_step_matched_widened: false };
  let r: ReturnType<typeof readers>;
  try { r = readers(o.session, o.requests, o.prompt); } catch (e) { r = { readers_started: null, readers_returned: null, readers_refused: null, offered: null, note: 'readers unread: ' + String((e as Error)?.message ?? e).slice(0, 200) }; }
  const notes = [
    r.note,
    'second-model reader: not applicable on QM (the edition has no second-model reader; one model route)',
    open.refused ? open.refused + ' gstack-review open(s) QM answered with no such skill' : null,
  ].filter(Boolean);
  return {
    skill_opened: open.opened, skill_open_how: open.how,
    first_step_matched: step.first_step_matched,
    first_step_matched_strict: step.first_step_matched_strict,
    first_step_matched_widened: step.first_step_matched_widened,
    first_step: step.first_step,
    readers_started: r.readers_started, readers_returned: r.readers_returned, readers_refused: r.readers_refused, second_model: null, note: notes.join('; '),
  };
}

/** Execute commands after openCallId (or from the start when openCallId is null). */
export function qmExecuteCommands(calls: readonly Call[], openCallId: string | null): string[] {
  const at = openCallId ? calls.findIndex((c) => c.id === openCallId) : -1;
  return calls.slice(at + 1).filter((c) => c.tool === 'execute').map((c) => str(c.args.command));
}

/** The first execute command after the open call (from the start when the open has no call id), against the marker. */
export function qmFirstStep(calls: readonly Call[], openCallId: string | null, marker: string) {
  return firstStep(qmExecuteCommands(calls, openCallId), marker);
}
