// The prompt every review-proven-bugs session gets, and the cells and arms it runs in (plan
// handoffs/internal-task/plan.md, "Harness cells", "Arms per cell", decision F).
//
// A prompt is three parts:
//   [told prefix + " "] + review body + "\n\n" + findings suffix
// - The review body is review-real-bugs' TOLD_PR_TEMPLATE (scripts/review-bugs/told.ts, gstack-evals #344 byte for byte)
//   up to its findings instructions: the base, the PR's title and description, and the scratch-directory rule. So the
//   reviewer sees what stage 1's reviewers saw, minus their findings format.
// - The findings suffix is findings-suffix.txt, pinned by sha256, the same for every arm of every cell: file, a line range
//   in the head file's own numbers, one quoted line, blocking yes or no (R12's meaning) and a one-line claim.
// - The told prefix is rig/told-review.txt word for word on Claude Code (review-real-bugs' /review line), the same line
//   with Codex's skill call in place of "/review" on Codex, and the plan's trigger sentence on QM. plain and installed
//   arms get no prefix.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { prTextProblem, TOLD_PR_TEMPLATE } from '../../review-bugs/told.ts';

const HERE = import.meta.dir;
export const sha256 = (text: string | Buffer) => createHash('sha256').update(text).digest('hex');

export const SUFFIX_FILE = join(HERE, 'findings-suffix.txt');
export const SUFFIX_SHA256 = '6bf3a6a0f28cca766066cdbacf701b484435de3250f25a791cfa48d51dcf4592';
export const TOLD_FILE = join(HERE, 'told-review.txt');
/** review-real-bugs rig/told-review.txt, the same bytes (one trailing newline). */
export const TOLD_SHA256 = 'c6334bf77190ad4db057100d5e3e0b1ee27b454215739474e89a5e0cc7c93482';

function pinned(file: string, want: string): string {
  const bytes = readFileSync(file);
  if (sha256(bytes) !== want) throw new Error(file + ' has sha256 ' + sha256(bytes) + ', not the pinned ' + want);
  return bytes.toString('utf8');
}

export const SUFFIX = pinned(SUFFIX_FILE, SUFFIX_SHA256).trimEnd();
export const TOLD_LINE = pinned(TOLD_FILE, TOLD_SHA256).trimEnd();

/** The review body template: TOLD_PR_TEMPLATE up to its findings instructions, with {base} and {pr}. */
export const BODY_TEMPLATE = TOLD_PR_TEMPLATE.slice(0, TOLD_PR_TEMPLATE.indexOf('\n\nEnd your reply with one fenced json block'));
export const BODY_TEMPLATE_SHA256 = sha256(BODY_TEMPLATE);

export type Harness = 'claude-code' | 'codex' | 'qm';
export type Arm = 'plain' | 'installed' | 'told';
export type Route = 'anthropic' | 'openai' | 'openrouter';

/** The skill call that opens gstack's review on each host, in place of the told line's "/review".
 *  Claude Code: gstack's claude install registers the skill as review. Codex: gstack's codex install puts it in the
 *  gstack-review folder with `name: review`, Codex lists a skill by its name and calls it with $<name>, and a typed
 *  $gstack-review stays plain text (gstack docs/skill-routing-and-contracts.md at the pin). */
export const HOST_SKILL_CALL: Readonly<Record<Exclude<Harness, 'qm'>, string>> = { 'claude-code': '/review', codex: '$review' };
/** QM's told trigger (plan, "Exposure gate", H3), with the edition's skill name. */
export const QM_TOLD = 'Use the gstack-review skill to review this pull request.';

export function toldPrefix(harness: Harness): string {
  if (harness === 'qm') return QM_TOLD;
  return HOST_SKILL_CALL[harness] + TOLD_LINE.slice('/review'.length);
}

/** One arm of one cell. */
export interface ArmSpec {
  id: string; cell: 'H1' | 'H2' | 'H3' | 'H4'; harness: Harness; arm: Arm; model: string; route: Route;
  /** Routes the session may call besides its own: /review's second-model reader on a gstack arm. Plain arms get the same
   *  routes, so the proxy treats every arm of a cell alike; a plain-arm call there is still a contamination signal. */
  second_routes: Route[];
}

const cell = (c: ArmSpec['cell'], harness: Harness, model: string, route: Route, second: Route[], arms: Arm[]): ArmSpec[] =>
  arms.map((arm) => ({ id: c + '-' + arm, cell: c, harness, arm, model, route, second_routes: second }));

/** The 11 arms of the plan. H4's particle-1 model id is OpenRouter's (the only Anthropic-shaped route to it). */
export const ARMS: readonly ArmSpec[] = [
  ...cell('H1', 'claude-code', 'claude-opus-5-5', 'anthropic', ['openai'], ['plain', 'installed', 'told']),
  ...cell('H2', 'codex', 'gpt-6.2-sol', 'openai', ['anthropic'], ['plain', 'installed', 'told']),
  ...cell('H3', 'qm', 'claude-opus-5-5', 'anthropic', [], ['plain', 'installed', 'told']),
  ...cell('H4', 'claude-code', 'particle-ai/particle-1', 'openrouter', ['openai'], ['plain', 'told']),
];

export function armSpec(id: string): ArmSpec {
  const a = ARMS.find((x) => x.id === id);
  if (!a) throw new Error('unknown arm ' + id + '; arms are ' + ARMS.map((x) => x.id).join(', '));
  return a;
}

/** The whole prompt of one session. base must be a plain branch name; pr is the unit's pr.md (title and first
 *  description, the later fix's mentions removed by the unit builder). */
export function promptText(harness: Harness, arm: Arm, base: string, pr: string): string {
  if (!/^[\w./-]+$/.test(base)) throw new Error('base branch name ' + JSON.stringify(base) + ' must be letters, digits and . _ / -');
  const problem = prTextProblem(pr);
  if (problem) throw new Error('the PR text cannot be shown: ' + problem);
  const body = BODY_TEMPLATE.replaceAll('{base}', base).replace('{pr}', () => pr.trimEnd());
  return (arm === 'told' ? toldPrefix(harness) + ' ' : '') + body + '\n\n' + SUFFIX + '\n';
}

/** What a session record keeps about its prompt: every part's hash, so sessions can be shown to share all but the unit. */
export function promptRecord(harness: Harness, arm: Arm, text: string) {
  const prefix = arm === 'told' ? toldPrefix(harness) : '';
  return { sha256: sha256(text), prefix, prefix_sha256: prefix ? sha256(prefix) : null, told_file_sha256: arm === 'told' && harness !== 'qm' ? TOLD_SHA256 : null, body_template_sha256: BODY_TEMPLATE_SHA256, suffix_sha256: SUFFIX_SHA256 };
}
