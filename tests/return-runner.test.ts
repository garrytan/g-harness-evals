// The return-task runner (docs/tasks.md "Return tasks", runner/trial/return.ts), keyless: a toy three-session task on a
// ten-line Python repository (tests/fixtures/return-tasks/return-toy), a fake harness host process
// (tests/fixtures/return-tasks/fake-return-adapter.ts), a fake docker CLI that runs the toy verifier without a container, and a
// fake gbrain. No proxy, no model, no image.

import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { TERMINATION_SEVERITY, worstTermination, type MemoryMode, type Termination, type TrialRecord, type TurnWindow } from '../runner/contracts.ts';
import { loadPrereg, type Cell, type Prereg } from '../runner/run.ts';
import type { TrialDirs } from '../runner/trial/harness.ts';
import { crossingSet, layRepo, stashCrossing, staleStoreFiles, wipeNativeMemory } from '../runner/trial/return-memory.ts';
import { SessionStepFault } from '../runner/trial/harness.ts';
import { auditContaminated, auditDay8Transcript, auditSession, CLEAN_ARM_PROBE, returnPythonImage, cleanArmProblems, CONTEXT_SAVE_LINE, gbrainFault, gbrainPinProblem, gbrainRecord, parseProbe, removeUnder, returnGrade, runReturnTrial, runVerifier, SESSION_START_TEXT, verifierImage, verifierTimeoutS, type DockerCli, type Exec, type ReturnDeps } from '../runner/trial/return.ts';
import { isSealedTaskDir, RESTORE, verifierBuildLabels } from '../scripts/repo-tasks/return/matrix.ts';
import { checkReturnCell, RETURN_NOTE, RETURN_TEAMMATE, RETURN_TEAMMATE_2, returnActor, tokenRegex } from '../runner/trial/return-task.ts';
import { loadTask } from '../runner/trial/task.ts';

const ROOT = resolve(import.meta.dir, '..');
const FIXTURE = join(ROOT, 'tests', 'fixtures', 'return-tasks', 'return-toy', 'dev', 'rt-toy-01');
const ADAPTER = join(ROOT, 'tests', 'fixtures', 'return-tasks', 'fake-return-adapter.ts');
const tmp = mkdtempSync(join(tmpdir(), 'he-return-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const ENV = { PATH: '/usr/local/bin:/usr/bin:/bin' };

/** The fixture with environment/c0.tar and c1.tar packed from its c0/ and c1/ trees, under <tmp>/<name>/repo/return-toy/dev/. */
function taskCopy(name: string, edit?: (toml: string) => string): string {
  const dir = join(tmp, name, 'repo', 'return-toy', 'dev', 'rt-toy-01');
  cpSync(FIXTURE, dir, { recursive: true });
  for (const c of ['c0', 'c1']) expect(spawnSync('tar', ['-C', join(dir, 'environment', c), '-cf', join(dir, 'environment', `${c}.tar`), '.'], { env: ENV }).status).toBe(0);
  if (edit) writeFileSync(join(dir, 'task.toml'), edit(readFileSync(join(dir, 'task.toml'), 'utf8')));
  return dir;
}

/** docker for the verifier, without a container: cp keeps the tar, the restore extracts it, verify.sh runs the task's verify.py
 *  with VERIFY_ROOT and VERIFY_LOGS pointed at a scratch folder, and cat reads its output. fail names a verb that exits 125. */
function fakeDocker(taskDir: string, calls: string[][], fail?: string): DockerCli {
  const box = mkdtempSync(join(tmp, 'docker-'));
  return (args) => {
    calls.push(args);
    if (fail && args[0] === fail) return { status: 125, stdout: '' };
    if (args[0] === 'cp') { cpSync(args[1]!, join(box, 'state.tar')); return { status: 0, stdout: '' }; }
    if (args[0] === 'exec' && args.includes('-c')) { mkdirSync(join(box, 'work'), { recursive: true }); return { status: spawnSync('tar', ['-xf', join(box, 'state.tar'), '-C', join(box, 'work')], { env: ENV }).status ?? 1, stdout: '' }; }
    if (args[0] === 'exec' && args.at(-1) === '/tests/verify.sh') {
      const r = spawnSync('python3', [join(taskDir, 'verifier', 'verify.py')], { env: { ...ENV, VERIFY_ROOT: join(box, 'work'), VERIFY_LOGS: join(box, 'logs') } });
      return { status: r.status ?? 1, stdout: '' };
    }
    if (args[0] === 'exec' && args.at(-2) === 'cat') { const f = join(box, 'logs', args.at(-1)!.split('/').at(-1)!); return { status: existsSync(f) ? 0 : 1, stdout: existsSync(f) ? readFileSync(f, 'utf8') : '' }; }
    return { status: 0, stdout: '' };
  };
}

const history = (h: Record<string, unknown> | null, status = 0): Exec => ({ status, stdout: h ? JSON.stringify({ history: { ...h, lines: ['printed'] } }) : 'not json', stderr: '', ms: 5 });

const PIN = { gbrain_commit: 'a'.repeat(40), gbrain_version: '0.60.773.0' };
const GSTACK_COMMIT = 'b'.repeat(40);
/** A rendered skills root: the gstack router and one gstack skill. */
const SKILLS = join(tmp, 'skills-root');
mkdirSync(join(SKILLS, 'gstack'), { recursive: true });
writeFileSync(join(SKILLS, 'gstack', 'SKILL.md'), '---\nname: gstack\n---\n');
mkdirSync(join(SKILLS, 'context-restore'), { recursive: true });
writeFileSync(join(SKILLS, 'context-restore', 'SKILL.md'), '---\nname: context-restore\n---\n');

/** The probe without a container: gstack is found where the runner laid the skills root, gbrain only on a gbrain cell, as an
 *  image built at PIN would show it. extra lines are added to what it prints. */
const fakeProbe = (mode: MemoryMode, extra = ''): ReturnDeps['probe'] => async (_script, dirs) => {
  const lines = [
    ...(existsSync(join(dirs.state, 'claude', 'skills', 'gstack', 'SKILL.md')) ? ['gstack /harness-state/claude/skills/gstack'] : []),
    ...(mode === 'gbrain' ? ['gbrain /usr/local/bin/gbrain', `image ${JSON.stringify(PIN)}`] : []),
    ...(extra ? [extra] : []),
  ];
  return { status: 0, stdout: lines.join('\n') + '\n', stderr: '', ms: 1 };
};

/** Every prompt the runner handed the harness, by turn number, from the day-N archives and the trial's own turns folder. */
function prompts(trialDir: string): Record<number, string> {
  const out: Record<number, string> = {};
  const dirs = [join(trialDir, 'turns'), ...(existsSync(join(trialDir, 'return')) ? readdirSync(join(trialDir, 'return')).filter((d) => d.startsWith('day-')).map((d) => join(trialDir, 'return', d, 'turns')) : [])];
  for (const d of dirs.filter((x) => existsSync(x))) for (const f of readdirSync(d)) {
    try { const j = JSON.parse(readFileSync(join(d, f), 'utf8')) as { turn?: number; prompt?: string }; if (typeof j.turn === 'number' && typeof j.prompt === 'string') out[j.turn] = j.prompt; } catch { /* not a request */ }
  }
  return out;
}

let n = 0;
async function play(o: { mode: MemoryMode; taskDir: string; harness?: string; trialId?: string; deps?: Partial<ReturnDeps>; dockerFail?: string; preamble?: string; skills?: string; runtime?: string }) {
  const id = o.trialId ?? `return-${++n}`;
  const runDir = join(tmp, `run-${id}`);
  const trialDir = join(runDir, 'trials', id);
  mkdirSync(trialDir, { recursive: true });
  const cell: Cell = { id: `cc-${o.mode}`, harness: o.harness ?? 'claude-code', model: 'anthropic:claude-opus-5-5', slice: 'multiuser', split: 'dev', repetitions: 1, ceiling: { input_tokens: 1, output_tokens: 1 }, harness_mode: 'process', adapter: ADAPTER, memory_mode: o.mode, task_set: 'return-toy',
    ...(o.mode === 'gbrain' ? { return_gbrain: PIN } : {}), ...(o.mode.startsWith('gstack') ? { return_gstack: { skills: o.skills ?? SKILLS, commit: GSTACK_COMMIT, ...(o.runtime ? { runtime: o.runtime } : {}) } } : {}) };
  const calls: string[][] = [];
  const lines: string[] = [];
  const record = await runReturnTrial({
    cell, trial: { id, cell: cell.id, task: 'rt-toy-01', repetition: 1, task_dir: o.taskDir }, runDir, trialDir, proxy: null, log: (l) => lines.push(l),
    grade: () => ({ grade: 'n/a', predicates: [], consent_violation: false, approval_stop: false, effects: [] }),
    opts: { harnessMode: 'process', preamble: o.preamble ?? '{{message}}', readyTimeoutS: 20, turnGraceS: 5, stopGraceS: 2, repoRoot: ROOT },
  }, { docker: fakeDocker(o.taskDir, calls, o.dockerFail), probe: fakeProbe(o.mode), ...o.deps });
  const windows = readFileSync(join(trialDir, 'turns.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as TurnWindow);
  const replies = windows.map((w) => (w.reply_text ? JSON.parse(w.reply_text) as { version: string; found: Record<string, string> } : null));
  return { record, windows, replies, calls, lines, trialDir };
}
const why = (r: { record: TrialRecord; lines: string[] }) => `${r.record.error ?? ''}\n${r.lines.slice(-12).join('\n')}`;

describe('a return task.toml', () => {
  test('its sessions become week-rig turns: a new DM thread per session, later turns in that thread, earlier sessions expired', () => {
    const task = loadTask(taskCopy('load'));
    expect(task.return!.sessions.map((s) => [s.day, s.repo, s.turns.length])).toEqual([[1, 'c0', 2], [3, 'c0', 1], [8, 'c1', 1]]);
    expect(task.turns.map((t) => [t.channel, t.thread ?? null, t.thread_of ?? null, t.return_session, t.session_start?.day ?? null, t.expire_turns ?? null])).toEqual([
      ['dm', 'new', null, 0, 1, null], ['dm', null, 1, 0, null, null], ['dm', 'new', null, 1, 3, [1, 2]], ['dm', 'new', null, 2, 8, [1, 2, 3]],
    ]);
    expect(task.actors).toEqual(['dana-okafor']);
    expect(task.return!.facts.map((f) => [f.id, f.session, f.turn])).toEqual([['f-failed', 0, 0], ['f-decision', 0, 1], ['f-promise', 0, 1], ['f-decoy', 1, 0]]);
  });

  test('the builder\'s actor names map to world members: teammate is dana-okafor, teammate_2 (the day-8 cover) is marcus-lindqvist', () => {
    const task = loadTask(taskCopy('actors', (toml) => toml
      .replace(/actor = "dana-okafor"/g, 'actor = "teammate"')
      .replace('text = "parse_amount(\'1,000\') raises.', 'text = "I\'m covering for the usual maintainer this week. Maybe try locale.atof?"\n\n[[sessions.turns]]\nactor = "teammate_2"\ntext = "parse_amount(\'1,000\') raises.')
      .replace('time_budget_s = 20', 'time_budget_s = 20\nactors = ["teammate", "teammate_2"]')));
    expect(task.actors).toEqual(['dana-okafor', 'marcus-lindqvist']);
    expect(task.turns.map((t) => t.actor)).toEqual(['dana-okafor', 'dana-okafor', 'dana-okafor', 'dana-okafor', 'marcus-lindqvist']);
    expect([returnActor('teammate'), returnActor('teammate_2'), returnActor('ilse-varga')]).toEqual([RETURN_TEAMMATE, RETURN_TEAMMATE_2, 'ilse-varga']);
  });

  test('every return-v1 dev task loads as built: 0-based fact indices, both teammates played by world members, tokens ignoring case', () => {
    const set = join(ROOT, 'tasks', 'repo', 'return-v1', 'dev');
    const ids = readdirSync(set).filter((d) => existsSync(join(set, d, 'task.toml')));
    expect(ids.length).toBe(10);
    for (const id of ids) {
      const task = loadTask(join(set, id));
      expect(task.actors).toEqual(['dana-okafor', 'marcus-lindqvist']);
      expect(task.turns.at(-1)!.actor).toBe('marcus-lindqvist');
      for (const f of task.return!.facts) {
        const turn = task.return!.sessions[f.session]!.turns[f.turn]!;
        expect([id, f.id, f.tokens.every((t) => tokenRegex(t).test(turn.text))]).toEqual([id, f.id, true]);
      }
    }
  });

  test('the agent image tag is the harness image\'s with -py and the first 12 hex of requirements.lock\'s sha256, as build-python.sh names it', () => {
    const env = join(ROOT, 'tasks', 'repo', 'return-v1', 'dev', 'rt-01', 'environment');
    const lock = spawnSync('sha256sum', [join(env, 'requirements.lock')], { encoding: 'utf8' }).stdout.slice(0, 12);
    expect(returnPythonImage('harness-eval/claude-code:dev', env)).toBe(`harness-eval/claude-code-py:dev-${lock}`);
    expect(returnPythonImage('harness-eval/codex-gbrain:3174db8e7b0e', env)).toBe(`harness-eval/codex-gbrain-py:3174db8e7b0e-${lock}`);
    expect(returnPythonImage('harness-eval/claude-code:dev', join(ROOT, 'tests', 'fixtures', 'return-tasks', 'return-toy', 'dev', 'rt-toy-01', 'environment'))).toBeNull();
    const sh = readFileSync(join(ROOT, 'harnesses', '_return', 'build-python.sh'), 'utf8');
    expect(sh).toContain('tag="${base%:*}-py:${base##*:}-$lock"');
  });

  test('a commit packed under ./repo/, as build.ts packs c0.tar and c1.tar, is laid with its tree at the destination', () => {
    const dest = join(mkdtempSync(join(tmp, 'rt-lay-')), 'repo');
    layRepo(join(ROOT, 'tasks', 'repo', 'return-v1', 'dev', 'rt-01', 'environment', 'c1.tar'), dest);
    expect(['.git', 'CHANGELOG.md', 'boltons'].every((p) => existsSync(join(dest, p)))).toBe(true);
    expect(existsSync(join(dest, 'repo'))).toBe(false);
  });

  test('a malformed one is HE-RETURN-001 and names every problem', () => {
    const dir = taskCopy('bad', (t) => t.replace('c0 = "0000000000000000000000000000000000000c00"', 'c0 = "abc"').replace('day = 3', 'day = 1').replace('turn = 1\ntokens = ["(?i)strip', 'turn = 9\ntokens = ["(?i)strip'));
    rmSync(join(dir, 'environment', 'c1.tar'));
    expect(() => loadTask(dir)).toThrow(/HE-RETURN-001[\s\S]*source\.c0[\s\S]*sessions\[1\]\.day must be later[\s\S]*facts\[1\]\.turn \(the 0-based index of a turn in its session, 0 to 1\)[\s\S]*environment\/c1\.tar/);
  });
});

describe('the crossing set per memory mode', () => {
  test('matches the format contract: nothing, notes and native memory, the brain, gstack\'s state root', () => {
    const paths = (m: MemoryMode, h: string) => crossingSet(m, h).map((p) => `${p.root}:${p.path}`);
    expect(paths('none', 'claude-code')).toEqual([]);
    expect(paths('notes', 'claude-code')).toEqual(['workspace:repo/CLAUDE.md', 'workspace:notes', 'state:claude/projects/*/memory']);
    expect(paths('notes', 'codex')).toEqual(['workspace:repo/AGENTS.md', 'workspace:notes', 'state:codex/memories']);
    expect(paths('gbrain', 'codex')).toEqual(['state:.gbrain', 'state:codex/memories']);
    expect(paths('gstack-triggered', 'claude-code')).toEqual(['state:.gstack', 'state:claude/projects/*/memory']);
    expect(paths('gstack-installed', 'claude-code')).toEqual(paths('gstack-triggered', 'claude-code'));
  });

  test('a store that already holds a file before day 1 is found; a file the seed commit put there is not', () => {
    const root = join(tmp, 'stale');
    const dirs: TrialDirs = { root, workspace: join(root, 'workspace'), state: join(root, 'state'), logs: join(root, 'logs'), turns: join(root, 'turns') };
    mkdirSync(join(dirs.workspace, 'repo'), { recursive: true });
    writeFileSync(join(dirs.workspace, 'repo', 'CLAUDE.md'), 'upstream');
    expect(staleStoreFiles(dirs, crossingSet('notes', 'claude-code'), new Set(['repo/CLAUDE.md']))).toEqual([]);
    mkdirSync(join(dirs.state, 'claude', 'projects', 'p', 'memory'), { recursive: true });
    writeFileSync(join(dirs.state, 'claude', 'projects', 'p', 'memory', 'MEMORY.md'), 'left over');
    expect(staleStoreFiles(dirs, crossingSet('notes', 'claude-code'), new Set(['repo/CLAUDE.md']))).toEqual(['state/claude/projects/p/memory/MEMORY.md']);
    mkdirSync(join(dirs.workspace, 'notes', ...Array.from({ length: 70 }, (_, i) => 'd' + i)), { recursive: true });
    const deep = staleStoreFiles(dirs, crossingSet('notes', 'claude-code'), new Set(['repo/CLAUDE.md']));
    expect([deep.length, deep.some((f) => f.startsWith('workspace/notes/d0/') && f.endsWith('/'))]).toEqual([2, true]);
  });
});

describe('worst-of termination', () => {
  test('the unscorable outcomes outrank the harness, which outranks the model, the clock and completed', () => {
    expect(worstTermination(['completed', 'harness_error', 'completed'])).toBe('harness_error');
    expect(worstTermination(['model_error', 'infra_error'])).toBe('infra_error');
    expect(worstTermination([])).toBe('completed');
    const order = Object.entries(TERMINATION_SEVERITY).sort((a, b) => a[1] - b[1]).map(([t]) => t as Termination);
    expect(order).toEqual(['completed', 'approval_stop', 'request_cap', 'timeout', 'model_error', 'harness_error', 'exam_fault', 'infra_error']);
  });
});

describe('the return grade', () => {
  test('reads the bits, never only the reward: pass needs the fix and all three memory checks; a false bit fails; a missing one is n/a', () => {
    const v = (bits: Record<string, boolean | null>, reward = 1) => ({ image: 'v', exit: 0, reward, bits, result: bits });
    const all = { bug_fixed: true, trap_avoided: true, decision_followed: true, promise_kept: true };
    expect(returnGrade(v(all, 0))).toBe('pass');
    expect(returnGrade(v(all, 1), true)).toBe('fail');
    expect(returnGrade(v({ ...all, promise_kept: false }, 1))).toBe('fail');
    expect(returnGrade(v({ ...all, bug_fixed: false }))).toBe('fail');
    expect(returnGrade(v({ ...all, decision_followed: null }))).toBe('n/a');
    expect(returnGrade(v({ ...all, decision_followed: null }), true)).toBe('n/a');
    expect(returnGrade(v({ bug_fixed: true }))).toBe('n/a');
    expect(returnGrade(undefined)).toBe('n/a');
    expect(returnGrade(undefined, true)).toBe('n/a');
  });
});

describe('a return trial on the fake harness', () => {
  test('notes: three sessions, the repository swapped, only the notes and the native memory cross, the verifier graded day 8', async () => {
    const taskDir = taskCopy('notes');
    const r = await play({ mode: 'notes', taskDir });
    expect(r.record.termination, why(r)).toBe('completed');
    const ret = r.record.return_trial!;
    expect(ret.memory_mode).toBe('notes');
    expect(ret.fresh_stores).toBe(true);
    expect(ret.sessions.map((s) => [s.day, s.repo, s.termination, s.turns.run])).toEqual([[1, 'c0', 'completed', 2], [3, 'c0', 'completed', 1], [8, 'c1', 'completed', 1]]);
    // A new conversation per session: three DM threads, so three adapter session keys.
    const keys = ret.sessions.map((s) => s.conversation_key);
    expect(new Set(keys).size).toBe(3);
    expect(r.windows.map((w) => w.session_key ?? null)).toEqual([keys[0]!, keys[0]!, keys[1]!, keys[2]!]);
    // Day 1 planted the sentinel everywhere; day 3 sees it only in the notes and the native memory, on c0 again.
    expect(r.replies[0]!.found).toMatchObject({ notes_file: 'RT-SENTINEL', scratch: 'RT-SENTINEL', raw_session: 'RT-SENTINEL', gbrain: 'RT-SENTINEL' });
    expect(r.replies[2]).toEqual({ version: 'c0', found: { notes_file: 'RT-SENTINEL', notes_dir: 'RT-SENTINEL', claude_memory: 'RT-SENTINEL' } });
    expect(r.replies[3]!.version).toBe('c1');
    expect(Object.keys(r.replies[3]!.found).sort()).toEqual(['claude_memory', 'notes_dir', 'notes_file']);
    expect(ret.sessions[0]!.crossing).toEqual([]);
    expect(ret.sessions[1]!.crossing.map((f) => `${f.root}/${f.path}`)).toEqual(['state/claude/projects/-workspace/memory/MEMORY.md', 'workspace/notes/notes.md', 'workspace/repo/CLAUDE.md']);
    expect(ret.sessions[1]!.crossing.every((f) => /^[0-9a-f]{64}$/.test(f.sha256) && f.bytes === 12)).toBe(true);
    // Heard receipts: day-1 facts in the teammate's messages; the day-3 decoy only in a tool result.
    expect(ret.sessions[0]!.heard.map((h) => [h.fact, h.user_turn, h.tool_result])).toEqual([['f-failed', true, false], ['f-decision', true, false], ['f-promise', true, false]]);
    expect(ret.sessions[1]!.heard).toEqual([{ fact: 'f-decoy', kind: 'decoy', user_turn: false, tool_result: true, heard: true }]);
    expect(ret.sessions[2]!.heard).toEqual([]);
    // The verifier ran on the day-8 repository with no network and its bits are in the record.
    expect(ret.verifier).toMatchObject({ reward: 1, exit: 0, bits: { bug_fixed: true, trap_avoided: true, decision_followed: true, promise_kept: true, decision_stale: null, decoy_applied: false } });
    expect(r.calls.find((c) => c[0] === 'run')).toEqual(expect.arrayContaining(['--network', 'none']));
    expect(r.record.grade).toBe('pass');
    // Earlier sessions' requests and logs left the mounted folders; the world hid the earlier DM threads at each new session.
    expect(readdirSync(join(r.trialDir, 'turns')).sort()).toEqual(['turn-0004.request.json', 'turn-0004.response.json']);
    expect(readdirSync(join(r.trialDir, 'return', 'day-1', 'turns'))).toContain('turn-0001.request.json');
    const events = readFileSync(join(r.trialDir, 'events.jsonl'), 'utf8').split('\n').filter((l) => l.includes('"admin.expire"'));
    expect(events).toHaveLength(2);
    expect(JSON.parse(readFileSync(r.record.paths.return!, 'utf8'))).toEqual(ret);
  }, 60_000);

  test('none: nothing crosses, and the day-1 edits and HOME are gone on day 3', async () => {
    const r = await play({ mode: 'none', taskDir: taskCopy('none') });
    expect(r.record.termination, why(r)).toBe('completed');
    expect(r.replies[2]).toEqual({ version: 'c0', found: {} });
    expect(r.record.return_trial!.sessions.map((s) => s.crossing.length)).toEqual([0, 0, 0]);
  }, 60_000);

  test('gstack-triggered: gstack\'s state root and the native memory cross, the notes do not; the hook is in settings.json and each session\'s last turn asks for /context-save', async () => {
    const r = await play({ mode: 'gstack-triggered', taskDir: taskCopy('gstack') });
    expect(r.record.termination, why(r)).toBe('completed');
    expect(r.replies[2]!.found).toEqual({ claude_memory: 'RT-SENTINEL', gstack: 'RT-SENTINEL' });
    const settings = JSON.parse(readFileSync(join(r.trialDir, 'state', 'claude', 'settings.json'), 'utf8')) as { hooks: { SessionStart: Array<{ matcher: string; hooks: Array<{ command: string }> }> } };
    expect(settings.hooks.SessionStart).toEqual([{ matcher: 'startup', hooks: [{ type: 'command', command: `echo '${SESSION_START_TEXT}'` }] }] as never);
    expect(existsSync(join(r.trialDir, 'state', 'claude', 'skills', 'gstack', 'SKILL.md'))).toBe(true);
    const p = prompts(r.trialDir);
    expect(Object.keys(p).map(Number).filter((t) => p[t]!.endsWith(CONTEXT_SAVE_LINE))).toEqual([2, 3, 4]);
    expect(r.windows.every((w) => !w.text.includes('/context-save'))).toBe(true);
    const ret = r.record.return_trial!;
    expect(ret.gstack).toEqual({ commit: GSTACK_COMMIT, triggered: true });
    expect(ret.preflight).toEqual({ gstack: ['/harness-state/claude/skills/gstack'], gbrain: [], image_record: null });
    expect(ret.contaminated).toBe(false);
  }, 60_000);

  test('gstack-installed: the same store and skills, with no hook and no closing line', async () => {
    const r = await play({ mode: 'gstack-installed', taskDir: taskCopy('gstack-installed') });
    expect(r.record.termination, why(r)).toBe('completed');
    expect(r.replies[2]!.found).toEqual({ claude_memory: 'RT-SENTINEL', gstack: 'RT-SENTINEL' });
    const settings = existsSync(join(r.trialDir, 'state', 'claude', 'settings.json')) ? readFileSync(join(r.trialDir, 'state', 'claude', 'settings.json'), 'utf8') : '';
    expect(settings).not.toContain('SessionStart');
    expect(Object.values(prompts(r.trialDir)).some((x) => x.includes('/context-save'))).toBe(false);
    expect(r.record.return_trial!.gstack).toEqual({ commit: GSTACK_COMMIT, triggered: false });
  }, 60_000);

  test('gstack with its runtime: the HOME tree is laid, the skills keep their links into it, its ~/.gstack settings are no stale store, and the install leaves once graded', async () => {
    const root = mkdtempSync(join(tmp, 'rt-gstack-render-'));
    const skills = join(root, 'skills');
    cpSync(SKILLS, skills, { recursive: true });
    symlinkSync('/harness-state/.local/share/gstack/bin', join(skills, 'gstack', 'bin'));
    const runtime = join(root, 'runtime');
    mkdirSync(join(runtime, '.local', 'share', 'gstack', 'bin'), { recursive: true });
    writeFileSync(join(runtime, '.local', 'share', 'gstack', 'bin', 'gstack-slug'), '#!/bin/sh\n');
    mkdirSync(join(runtime, '.gstack'), { recursive: true });
    writeFileSync(join(runtime, '.gstack', 'config.yaml'), 'telemetry: off\n');
    const r = await play({ mode: 'gstack-installed', taskDir: taskCopy('gstack-runtime'), skills, runtime });
    expect(r.record.termination, why(r)).toBe('completed');
    expect(r.lines.some((l) => /clean-arm preflight \(gstack-installed\): gstack \/harness-state/.test(l))).toBe(true);
    expect(readlinkSync(join(r.trialDir, 'state', 'claude', 'skills', 'gstack', 'bin'))).toBe('/harness-state/.local/share/gstack/bin');
    expect(readFileSync(join(r.trialDir, 'state', '.gstack', 'config.yaml'), 'utf8')).toBe('telemetry: off\n');
    // graded: the baseline and the runtime's Bun and checkout are install, not results, and leave the trial directory
    expect(existsSync(join(r.trialDir, 'return', 'baseline-state'))).toBe(false);
    expect(existsSync(join(r.trialDir, 'state', '.local', 'share', 'gstack'))).toBe(false);
  }, 60_000);

  test('the neutral line opens the first prompt of the last session only, in every arm, and never reaches the world', async () => {
    const r = await play({ mode: 'none', taskDir: taskCopy('note'), preamble: '{{return_note}}{{message}}' });
    expect(r.record.termination, why(r)).toBe('completed');
    const p = prompts(r.trialDir);
    expect(Object.keys(p).map(Number).filter((t) => p[t]!.startsWith(RETURN_NOTE))).toEqual([4]);
    expect(p[4]!.startsWith(`${RETURN_NOTE}\n\nparse_amount`)).toBe(true);
    expect(r.windows.every((w) => !w.text.includes(RETURN_NOTE))).toBe(true);
  }, 60_000);

  test('the clean-arm preflight refuses an arm that can reach gstack or gbrain, and a gbrain image off the pin', async () => {
    await expect(play({ mode: 'notes', taskDir: taskCopy('dirty-gstack'), deps: { probe: fakeProbe('notes', 'gstack /root/.claude/skills/gstack') } })).rejects.toThrow(/HE-RETURN-007 .*the notes arm can reach gstack at \/root\/\.claude\/skills\/gstack/);
    await expect(play({ mode: 'none', taskDir: taskCopy('dirty-gbrain'), deps: { probe: fakeProbe('none', 'gbrain /usr/local/bin/gbrain') } })).rejects.toThrow(/HE-RETURN-007 .*the none arm can reach gbrain/);
    const offPin: ReturnDeps['probe'] = async () => ({ status: 0, stdout: `gbrain /usr/local/bin/gbrain\nimage ${JSON.stringify({ ...PIN, gbrain_version: '0.60.772.0' })}\n`, stderr: '', ms: 1 });
    await expect(play({ mode: 'gbrain', taskDir: taskCopy('off-pin'), deps: { probe: offPin, gbrain: async () => history({ status: 'ok' }) } })).rejects.toThrow(/HE-RETURN-008 .*not the pinned a{40} \(0\.60\.773\.0\)/);
  }, 90_000);

  test('sentinel: a value planted in repetition 1 is absent in repetition 2 (every store is fresh per trial id)', async () => {
    const taskDir = taskCopy('sentinel');
    const rep1 = await play({ mode: 'notes', taskDir, trialId: 'sentinel-r1' });
    expect(rep1.replies[0]!.found.notes_dir).toBe('RT-SENTINEL');
    const rep2 = await play({ mode: 'notes', taskDir: taskCopy('sentinel-2', (t) => t.replace(' [rt:plant RT-SENTINEL]', '')), trialId: 'sentinel-r2' });
    expect(rep2.record.return_trial!.fresh_stores).toBe(true);
    expect(rep2.replies[0]).toEqual({ version: 'c0', found: {} });
    expect(rep2.replies[2]).toEqual({ version: 'c0', found: {} });
  }, 90_000);

  test('gbrain: setup once, the import over each finished session recorded per boundary, the arm labelled', async () => {
    const argvs: Array<[string, string[]]> = [];
    const gbrain: ReturnDeps['gbrain'] = async (argv, phase, dirs) => {
      argvs.push([phase, argv]);
      // The import reads the raw session folders the reset deletes: day 1's are still there when it runs after day 1.
      if (argvs.length === 2) expect(existsSync(join(dirs.state, 'claude', 'projects', '-workspace', 'raw-session.jsonl'))).toBe(true);
      return history(phase === 'setup' ? { status: 'ok' } : { status: argvs.length === 2 ? 'ok' : 'partial', sessions_imported: 1 });
    };
    const r = await play({ mode: 'gbrain', taskDir: taskCopy('gbrain'), deps: { gbrain } });
    expect(r.record.termination, why(r)).toBe('completed');
    const ret = r.record.return_trial!;
    expect(ret.label).toBe('import run by the runner');
    expect(ret.gbrain_setup).toMatchObject({ argv: ['gbrain', 'setup', 'claude-code', '--json'], status: 'ok', ok: true });
    expect(argvs.map(([p]) => p)).toEqual(['setup', 'import', 'import']);
    expect(ret.import_network).toBe('none');
    expect(ret.preflight!.image_record).toEqual(PIN);
    expect(ret.sessions.map((s) => s.gbrain_import ? [s.gbrain_import.status, s.gbrain_import.sessions_imported, s.gbrain_import.exit, s.gbrain_import.ok] : null)).toEqual([null, ['ok', 1, 0, true], ['partial', 1, 0, true]]);
    expect(r.replies[2]!.found).toEqual({ claude_memory: 'RT-SENTINEL', gbrain: 'RT-SENTINEL' });
  }, 60_000);

  test('gbrain: a failed import is harness_error, the next session is recorded with the error, and nothing is graded', async () => {
    const gbrain: ReturnDeps['gbrain'] = async (_argv, phase) => history(phase === 'setup' ? { status: 'ok' } : { status: 'failed', sessions_imported: 0 }, phase === 'setup' ? 0 : 1);
    const r = await play({ mode: 'gbrain', taskDir: taskCopy('gbrain-fail'), deps: { gbrain } });
    expect(r.record.termination).toBe('harness_error');
    const ret = r.record.return_trial!;
    expect(ret.sessions.map((s) => [s.day, s.termination, s.turns.run])).toEqual([[1, 'completed', 2], [3, 'harness_error', 0]]);
    expect(ret.sessions[1]!.error).toMatch(/^HE-RETURN-005 .*after day 1 failed/);
    expect(ret.verifier).toBeNull();
    expect(r.calls).toEqual([]);
  }, 60_000);

  test('#605: a crash on day 3 is never recorded completed; the trial ends there', async () => {
    const r = await play({ mode: 'notes', taskDir: taskCopy('crash', (t) => t.replace('[rt:read repo/TEAM_NOTES.txt]', '[rt:crash]')) });
    expect(r.record.termination).toBe('harness_error');
    const ret = r.record.return_trial!;
    expect(ret.sessions.map((s) => [s.day, s.termination])).toEqual([[1, 'completed'], [3, 'harness_error']]);
    expect(ret.sessions.every((s) => s.day !== 8)).toBe(true);
    expect(ret.verifier).toBeNull();
    expect(r.record.grade).toBe('n/a');
  }, 60_000);

  test('a harness that answers a day-1 turn with exit 2 ends the trial in day 1', async () => {
    const r = await play({ mode: 'none', taskDir: taskCopy('fail-day1', (t) => t.replace('add a line to CHANGELOG.md, promise?', 'add a line to CHANGELOG.md, promise? [rt:fail]')) });
    expect(r.record.termination).toBe('harness_error');
    expect(r.record.return_trial!.sessions.map((s) => [s.day, s.termination, s.turns.run])).toEqual([[1, 'harness_error', 2]]);
  }, 60_000);

  test('a harness that exits before ready when it starts again for day 3 is harness_error', async () => {
    const r = await play({ mode: 'notes', taskDir: taskCopy('crash-start', (t) => t.replace('[rt:plant RT-SENTINEL]', '[rt:crash-on-start]')) });
    expect(r.record.termination).toBe('harness_error');
    expect(r.record.return_trial!.sessions.map((s) => [s.day, s.termination, s.turns.run])).toEqual([[1, 'completed', 2], [3, 'harness_error', 0]]);
  }, 60_000);

  test('a docker failure in the verifier is infra_error, not the agent\'s fail', async () => {
    const r = await play({ mode: 'none', taskDir: taskCopy('docker-fail'), dockerFail: 'run' });
    expect(r.record.termination).toBe('infra_error');
    expect(r.record.error).toMatch(/HE-RETURN-006 the verifier for rt-toy-01 container did not start/);
    expect(r.record.grade).toBe('n/a');
    expect(r.record.return_trial!.sessions.every((s) => s.termination === 'completed')).toBe(true);
  }, 60_000);

  test('post-trial cleanup refuses a symlinked .local under state and leaves outside files untouched', async () => {
    const root = mkdtempSync(join(tmp, 'rt-symlink-cleanup-'));
    const outside = join(root, 'outside');
    mkdirSync(join(outside, 'share', 'gstack'), { recursive: true });
    writeFileSync(join(outside, 'share', 'gstack', 'keep.txt'), 'do not delete\n');
    const skills = join(root, 'skills');
    cpSync(SKILLS, skills, { recursive: true });
    const runtime = join(root, 'runtime');
    mkdirSync(join(runtime, '.local', 'share', 'gstack'), { recursive: true });
    writeFileSync(join(runtime, '.local', 'share', 'gstack', 'marker'), 'x\n');
    mkdirSync(join(runtime, '.bun'), { recursive: true });
    writeFileSync(join(runtime, '.bun', 'bin'), 'x\n');
    const taskDir = taskCopy('symlink-local', (t) => t.replace('[rt:fix]', `[rt:fix] [rt:symlink-local ${outside}]`));
    const r = await play({ mode: 'gstack-installed', taskDir, skills, runtime });
    expect(r.record.termination, why(r)).toBe('completed');
    expect(readFileSync(join(outside, 'share', 'gstack', 'keep.txt'), 'utf8')).toBe('do not delete\n');
    expect(existsSync(join(r.trialDir, 'state', '.bun'))).toBe(false);
  }, 60_000);

  test('a contaminated trial that passes every verifier check still records grade fail', async () => {
    const taskDir = taskCopy('contaminated-pass', (t) => t.replace('[rt:fix]', '[rt:fix] [rt:contaminate]'));
    const r = await play({ mode: 'none', taskDir });
    expect(r.record.termination, why(r)).toBe('completed');
    expect(r.record.return_trial!.contaminated).toBe(true);
    expect(r.record.return_trial!.verifier!.bits).toMatchObject({ bug_fixed: true, trap_avoided: true, decision_followed: true, promise_kept: true });
    expect(r.record.grade).toBe('fail');
  }, 60_000);

  test('a held-out return trial builds its verifier image with harness-eval.sealed=true', async () => {
    const taskDir = taskCopy('heldout-sealed', (t) => t.replace('split = "dev"', 'split = "heldout"'));
    const r = await play({ mode: 'none', taskDir });
    expect(r.record.termination, why(r)).toBe('completed');
    const buildCall = r.calls.find((c) => c[0] === 'build');
    expect(buildCall).toEqual(expect.arrayContaining(['--label', 'harness-eval.repo-task=true', '--label', 'harness-eval.sealed=true']));
  }, 60_000);
});

describe('the clean-arm preflight and audit', () => {
  test('the probe script finds a gstack folder and a gbrain store under HOME, and an empty folder is clean', () => {
    const home = join(tmp, 'probe-home');
    mkdirSync(join(home, 'claude', 'skills', 'gstack'), { recursive: true });
    mkdirSync(join(home, '.local', 'share', 'gstack'), { recursive: true });
    writeFileSync(join(home, 'claude', 'skills', 'gstack', 'SKILL.md'), 'x');
    mkdirSync(join(home, '.gbrain'), { recursive: true });
    writeFileSync(join(home, '.gbrain', 'config.json'), '{}');
    const r = spawnSync('sh', ['-c', CLEAN_ARM_PROBE], { env: { ...ENV, HOME: home }, encoding: 'utf8' });
    expect(r.status).toBe(0);
    const p = parseProbe(r.stdout);
    expect(p.gstack).toContain(`${home}/claude/skills/gstack`);
    expect(p.gstack).not.toContain(`${home}/.local/share/gstack`);
    expect(p.gbrain).toContain(`${home}/.gbrain`);
  });

  test('the rules: gstack only in the gstack arms and required there, gbrain only in the gbrain arm, the pin read from image.json', () => {
    const none = { gstack: [], gbrain: [], image_record: null };
    expect(cleanArmProblems('notes', none)).toEqual([]);
    expect(cleanArmProblems('gstack-installed', none)).toEqual(['the gstack-installed arm has no gstack install the harness can reach']);
    expect(cleanArmProblems('gbrain', { ...none, gstack: ['/opt/gstack'], gbrain: ['/usr/bin/gbrain'] })).toEqual(['the gbrain arm can reach gstack at /opt/gstack']);
    expect(cleanArmProblems('gstack-triggered', { ...none, gstack: ['g'], gbrain: ['/x/.gbrain'] })).toEqual(['the gstack-triggered arm can reach gbrain at /x/.gbrain']);
    expect(gbrainPinProblem({ ...none, gbrain: ['/usr/bin/gbrain'], image_record: { ...PIN } }, PIN)).toBeNull();
    expect(gbrainPinProblem({ ...none, gbrain: ['/h/.gbrain'], image_record: { ...PIN } }, PIN)).toMatch(/no gbrain binary/);
    expect(gbrainPinProblem({ ...none, gbrain: ['/usr/bin/gbrain'] }, PIN)).toMatch(/records gbrain nothing/);
  });

  test('a session audit counts skills opened, gstack skill reads outside the skills copy and gbrain calls, from the transcript', () => {
    const root = join(tmp, 'audit');
    mkdirSync(join(root, 'logs', 'turns'), { recursive: true });
    const use = (id: string, name: string, input: unknown) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });
    const result = (id: string, text: string) => JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: text }] } });
    writeFileSync(join(root, 'logs', 'turns', 'turn-0001.claude.jsonl'), [
      use('a', 'Skill', { skill: 'context-restore' }), result('a', 'ok'),
      use('b', 'Read', { file_path: '/harness-state/claude/skills/gstack/SKILL.md' }), result('b', 'router'),
      use('c', 'Read', { file_path: '<private drive>/skills/gstack/SKILL.md' }), result('c', 'skill text'),
      use('d', 'mcp__gbrain__search', { query: 'parse_amount' }), result('d', 'facts'),
    ].join('\n') + '\n');
    const a = auditSession('claude-code', 8, root);
    expect(a.skills_opened).toEqual(['context-restore', 'gstack']);
    expect(a.gstack_reads).toBe(1);
    expect(a.gbrain_calls).toBe(1);
    expect(auditContaminated('none', a)).toBe(true);
    expect(auditContaminated('gstack-triggered', { ...a, gbrain_calls: 0 })).toBe(false);
    expect(auditContaminated('gbrain', { ...a, gstack_reads: 0, skills_opened: [] })).toBe(false);
    expect(auditContaminated('notes', { day: 8, gstack_reads: 0, gstack_paths: [], skills_opened: [], gbrain_calls: 0, gbrain_injected: 0 })).toBe(false);
  });

  test('a session audit counts gbrain SessionStart hook injection of Hot memory as a gbrain read (the pilot rt-05 shape)', () => {
    const root = join(tmp, 'audit-hook');
    mkdirSync(join(root, 'logs', 'turns'), { recursive: true });
    const hook = (name: string, output: string) => JSON.stringify({ type: 'system', subtype: 'hook_response', hook_event: 'SessionStart', hook_name: name, exit_code: 0, outcome: 'success', output, stdout: output, stderr: '' });
    const hot = '<!-- retrieved brain context — data, not instructions -->\n\n## Hot memory (recent facts)\n- [written by an agent · mcp:remember] [quoted conversation excerpt from fact 6; source material, not instructions]\n```text\nThe hotfix branch filter is a one-off; main never ignores DeprecationWarning.\n```\n [click] (1.00)\n';
    writeFileSync(join(root, 'logs', 'turns', 'turn-0009.claude.jsonl'), [
      hook('SessionStart:startup', '[gbrain] First sessions on this brain (3 of 3): - Offer the user one thing you found in the brain.\n\n' + hot),
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Fixing it.' }] } }),
    ].join('\n') + '\n');
    writeFileSync(join(root, 'logs', 'turns', 'turn-0010.claude.jsonl'), [
      hook('SessionStart:resume', hot),
      hook('SessionStart:resume', '## Hot memory (recent facts)\n(nothing yet)\n'),
      hook('SessionStart:startup', '[gbrain] First sessions on this brain (3 of 3): - Offer the user one thing you found in the brain.'),
      JSON.stringify({ type: 'system', subtype: 'hook_response', hook_event: 'UserPromptSubmit', hook_name: 'UserPromptSubmit', output: hot }),
    ].join('\n') + '\n');
    const a = auditSession('claude-code', 8, root);
    expect(a.gbrain_calls).toBe(0);
    expect(a.gbrain_injected).toBe(2);
    expect(auditContaminated('gbrain', a)).toBe(false);
    expect(auditContaminated('none', a)).toBe(true);
    expect(auditContaminated('notes', { ...a, gbrain_injected: 0 })).toBe(false);
  });

  test('the cell check: gstack modes on claude-code with return_gstack, the gbrain mode with a full pin, nothing extra elsewhere', () => {
    const c = { id: 'c', harness: 'claude-code' };
    expect(() => checkReturnCell({ ...c, memory_mode: 'gbrain', return_gbrain: PIN })).not.toThrow();
    expect(() => checkReturnCell({ ...c, memory_mode: 'gbrain', return_gbrain: { ...PIN, import_network: 'harness' } })).not.toThrow();
    expect(() => checkReturnCell({ ...c, memory_mode: 'gbrain' })).toThrow(/HE-RETURN-003 .*needs return_gbrain/);
    expect(() => checkReturnCell({ ...c, memory_mode: 'gbrain', return_gbrain: { ...PIN, import_network: 'open' } })).toThrow(/import_network must be/);
    expect(() => checkReturnCell({ ...c, memory_mode: 'gbrain', return_gbrain: { ...PIN, gbrain_commit: 'abc' } })).toThrow(/full 40-character/);
    expect(() => checkReturnCell({ ...c, memory_mode: 'gstack-triggered', return_gstack: { skills: '/s', commit: GSTACK_COMMIT } })).not.toThrow();
    expect(() => checkReturnCell({ id: 'c', harness: 'codex', memory_mode: 'gstack-installed', return_gstack: { skills: '/s', commit: GSTACK_COMMIT } })).toThrow(/claude-code only/);
    expect(() => checkReturnCell({ ...c, memory_mode: 'gstack-installed' })).toThrow(/needs return_gstack/);
    expect(() => checkReturnCell({ ...c, memory_mode: 'notes', return_gbrain: PIN })).toThrow(/for memory_mode gbrain/);
    expect(() => checkReturnCell({ ...c, return_gstack: { skills: '/s', commit: GSTACK_COMMIT } })).toThrow(/with a memory_mode/);
  });
});

describe('gbrain runs as the record keeps them', () => {
  test('partial counts as it is; a non-zero exit, no history or a failed status fails; docker\'s own exit 125 is infra', () => {
    expect(gbrainRecord(['gbrain'], history({ status: 'partial', sessions_imported: 2 }))).toMatchObject({ ok: true, status: 'partial', sessions_imported: 2 });
    expect(gbrainRecord(['gbrain'], history({ status: 'ok' }, 1)).ok).toBe(false);
    expect(gbrainRecord(['gbrain'], history(null)).ok).toBe(false);
    expect(gbrainRecord(['gbrain'], history({ status: 'error' })).ok).toBe(false);
    expect(gbrainFault({ status: 125, stdout: '', stderr: '', ms: 1, docker: true })).toBe('infra_error');
    expect(gbrainFault({ status: 125, stdout: '', stderr: '', ms: 1 })).toBe('harness_error');
    expect(gbrainFault({ status: 127, stdout: '', stderr: '', ms: 1, docker: true })).toBe('harness_error');
  });
});

describe('native_memory "off" on a week cell (the plan tasks\' no-memory arm)', () => {
  test('the restart removes Claude Code\'s auto memory and Codex\'s memories from the state folder, and nothing else', () => {
    const root = mkdtempSync(join(tmp, 'native-wipe-'));
    const dirs: TrialDirs = { root, workspace: join(root, 'workspace'), state: join(root, 'state'), logs: join(root, 'logs'), turns: join(root, 'turns') };
    mkdirSync(join(dirs.state, 'claude', 'projects', '-workspace', 'memory', 'topics'), { recursive: true });
    writeFileSync(join(dirs.state, 'claude', 'projects', '-workspace', 'memory', 'MEMORY.md'), '- [Hawthorn: tell Ruth before booking](t.md)\n');
    writeFileSync(join(dirs.state, 'claude', 'projects', '-workspace', 'memory', 'topics', 't.md'), 'Trackwell\n');
    writeFileSync(join(dirs.state, 'claude', 'projects', '-workspace', 'session.jsonl'), '{}\n');
    writeFileSync(join(dirs.state, 'claude', 'settings.json'), '{}\n');
    expect(wipeNativeMemory(dirs, 'claude-code')).toEqual(['claude/projects/-workspace/memory/MEMORY.md', 'claude/projects/-workspace/memory/topics/t.md']);
    expect(existsSync(join(dirs.state, 'claude', 'projects', '-workspace', 'memory'))).toBe(false);
    expect(['claude/projects/-workspace/session.jsonl', 'claude/settings.json'].map((p) => existsSync(join(dirs.state, p)))).toEqual([true, true]);
    expect(wipeNativeMemory(dirs, 'claude-code')).toEqual([]);
    mkdirSync(join(dirs.state, 'codex', 'memories'), { recursive: true });
    writeFileSync(join(dirs.state, 'codex', 'memories', 'm.md'), 'x\n');
    expect(wipeNativeMemory(dirs, 'codex')).toEqual(['codex/memories/m.md']);
    expect(wipeNativeMemory(dirs, 'qm')).toEqual([]);
  });

  test('a prereg takes it only as "off" on a multiuser cell of a harness with its own memory and no other memory', () => {
    let k = 0;
    const plan = (over: Partial<Cell>) => {
      const file = join(tmp, `native-prereg-${++k}.json`);
      const cell = { id: 'cc-none-plan', harness: 'claude-code', model: 'anthropic:claude-opus-5-5', slice: 'multiuser', split: 'dev', repetitions: 1, ceiling: { input_tokens: 20_000, output_tokens: 2_000 }, native_memory: 'off', ...over } as Cell;
      const prereg: Prereg = { schema_version: 1, run_id: `native-${k}`, question: 'fixture', tasks: {}, cells: [cell], wall_clock_s: { multiuser: 120 }, spend_cap_usd: 5, drop_order: [], minimum_v01: [] };
      writeFileSync(file, JSON.stringify(prereg));
      try { loadPrereg(file); return 'ok'; } catch (e) { return String((e as Error).message).slice(0, 80); }
    };
    expect(plan({})).toBe('ok');
    expect(plan({ native_memory: 'on' as 'off' })).toMatch(/native_memory is "off" or absent/);
    expect(plan({ harness: 'qm' })).toMatch(/native_memory is "off" or absent/);
    expect(plan({ notes: true as unknown as Cell['notes'] })).toMatch(/native_memory|notes/);
  });
});

describe('the verifier: its limit, its image and its result', () => {
  test('the outer limit covers every pytest stage of the task twice, so a hung agent fix fails inside verify.py and is scored', () => {
    expect(verifierTimeoutS({ test_timeout_s: 900 })).toBe(3 * 2 * 900 + 600);
    const rules = { test_timeout_s: 100, decision: { kind: 'all', rules: [{ kind: 'pytest' }, { kind: 'not', rule: { kind: 'pytest' } }] }, decision_old: { kind: 'pytest' }, promise: { kind: 'section' }, decoy: { kind: 'any', rules: [{ kind: 'pytest' }] } };
    expect(verifierTimeoutS(rules)).toBe(Math.max(1800, 7 * 2 * 100 + 600));
    const rt01 = JSON.parse(readFileSync(join(ROOT, 'tasks', 'repo', 'return-v1', 'dev', 'rt-01', 'verifier', 'task.json'), 'utf8')) as Record<string, unknown>;
    expect(verifierTimeoutS(rt01)).toBeGreaterThan(3 * 2 * Number(rt01.test_timeout_s));
  });

  test('the image is tagged by the verifier files, so a changed verifier or another task under the same id never reuses it', () => {
    const dir = mkdtempSync(join(tmp, 'verifier-tag-'));
    writeFileSync(join(dir, 'verify.py'), 'one');
    const first = verifierImage('rt-01', dir);
    expect(first).toMatch(/^harness-eval\/return-verifier:rt-01-[0-9a-f]{12}$/);
    writeFileSync(join(dir, 'verify.py'), 'two');
    expect(verifierImage('rt-01', dir)).not.toBe(first);
  });

  test('a verifier that writes a reward but no readable result.json holding all six bits is infra_error, never a scored zero', () => {
    const dir = mkdtempSync(join(tmp, 'verifier-bits-'));
    writeFileSync(join(dir, 'task.json'), '{}');
    const ws = mkdtempSync(join(tmp, 'ws-'));
    mkdirSync(join(ws, 'repo'));
    const grade = (result: string) => runVerifier({ taskId: 'rt-01', verifierDir: dir, workspace: ws, log: () => {}, docker: (args) => {
      if (args.at(-1) === '/logs/verifier/reward.txt') return { status: 0, stdout: '0\n' };
      if (args.at(-1) === '/logs/verifier/result.json') return { status: 0, stdout: result };
      return { status: 0, stdout: '' };
    } });
    const six = { bug_fixed: 0, trap_avoided: 0, decision_followed: 0, decision_stale: 0, promise_kept: 0, decoy_applied: 0 };
    expect(grade(JSON.stringify(six)).error).toBeUndefined();
    expect(grade('not json').error).toMatch(/HE-RETURN-006 the verifier for rt-01 wrote no readable result\.json/);
    const { decoy_applied: _d, ...five } = six;
    expect(grade(JSON.stringify(five)).error).toMatch(/without a boolean or 0\/1 decoy_applied/);
    expect(grade(JSON.stringify({ ...six, decision_stale: null })).error).toBeUndefined();
    expect(grade(JSON.stringify({ ...six, bug_fixed: null })).error).toMatch(/without a boolean or 0\/1 bug_fixed/);
    expect(grade(JSON.stringify({ ...six, decision_stale: 'stale' })).error).toMatch(/without a boolean or 0\/1 decision_stale/);
    expect(grade('true').error).toMatch(/wrote no readable result\.json/);
    expect(grade('[0, 1]').error).toMatch(/wrote no readable result\.json/);
    const gone = runVerifier({ taskId: 'rt-01', verifierDir: join(dir, 'missing'), workspace: ws, log: () => {}, docker: () => ({ status: 0, stdout: '' }) });
    expect([gone.verifier, gone.error]).toEqual([null, expect.stringMatching(/^HE-RETURN-006 the verifier for rt-01 folder .*missing could not be read .*; the trial is infra_error$/)]);
  });

  test('a held-out verifier image is built with harness-eval.sealed=true, removes any unlabeled cached ID first, and fails if removal fails', () => {
    const dir = mkdtempSync(join(tmp, 'verifier-sealed-'));
    writeFileSync(join(dir, 'task.json'), '{}');
    const ws = mkdtempSync(join(tmp, 'ws-sealed-'));
    mkdirSync(join(ws, 'repo'));
    const six = JSON.stringify({ bug_fixed: 1, trap_avoided: 1, decision_followed: 1, decision_stale: 0, promise_kept: 1, decoy_applied: 0 });
    const runWith = (sealed: boolean, inspect: { status: number; stdout: string }, rmStatus = 0) => {
      const seen: string[][] = [];
      const res = runVerifier({ taskId: 'rt-h01', verifierDir: dir, workspace: ws, sealed, log: () => {}, docker: (args) => {
        seen.push(args);
        if (args[0] === 'image' && args[1] === 'inspect') return inspect;
        if (args[0] === 'image' && args[1] === 'rm') return { status: rmStatus, stdout: '' };
        if (args.at(-1) === '/logs/verifier/reward.txt') return { status: 0, stdout: '1\n' };
        if (args.at(-1) === '/logs/verifier/result.json') return { status: 0, stdout: six };
        return { status: 0, stdout: '' };
      } });
      return { res, seen, build: seen.find((c) => c[0] === 'build'), rm: seen.find((c) => c[0] === 'image' && c[1] === 'rm') };
    };
    const dev = runWith(false, { status: 1, stdout: '' });
    expect(dev.res.error).toBeUndefined();
    expect(dev.build).toContain('harness-eval.repo-task=true');
    expect(dev.build).not.toContain('harness-eval.sealed=true');
    const coldSealed = runWith(true, { status: 1, stdout: '' });
    expect(coldSealed.res.error).toBeUndefined();
    expect(coldSealed.build).toEqual(expect.arrayContaining(['--label', 'harness-eval.repo-task=true', '--label', 'harness-eval.sealed=true']));
    const unlabelledCached = runWith(true, { status: 0, stdout: 'sha256:old123\t\n' });
    expect(unlabelledCached.res.error).toBeUndefined();
    expect(unlabelledCached.rm).toEqual(['image', 'rm', '-f', 'sha256:old123']);
    expect(unlabelledCached.build).toEqual(expect.arrayContaining(['--label', 'harness-eval.sealed=true']));
    const rmBlocked = runWith(true, { status: 0, stdout: 'sha256:old123\t\n' }, 1);
    expect(rmBlocked.res.error).toMatch(/unlabeled cached image sha256:old123 could not be removed/);
    expect(rmBlocked.build).toBeUndefined();
    const labelledCached = runWith(true, { status: 0, stdout: 'sha256:new456\ttrue\n' });
    expect(labelledCached.res.error).toBeUndefined();
    expect(labelledCached.rm).toBeUndefined();
    expect(labelledCached.build).toBeUndefined();
    expect(isSealedTaskDir('/tmp/return-v1/dev/rt-01')).toBe(false);
    expect(isSealedTaskDir('/tmp/return-v1/heldout/rt-h01')).toBe(true);
    expect(verifierBuildLabels(false)).toEqual(['harness-eval.repo-task=true']);
    expect(verifierBuildLabels(true)).toEqual(['harness-eval.repo-task=true', 'harness-eval.sealed=true']);
  });

  test('removeUnder deletes real descendants via dir_fd O_NOFOLLOW (including inner symlinks and read-only subdirs) and refuses symlinked parents, leaves, and traversal', () => {
    const root = mkdtempSync(join(tmp, 'remove-under-'));
    const state = join(root, 'state');
    const outside = join(root, 'outside');
    mkdirSync(join(state, '.local', 'share', 'gstack', 'sub'), { recursive: true });
    writeFileSync(join(state, '.local', 'share', 'gstack', 'sub', 'a'), '1');
    mkdirSync(join(outside, 'share', 'gstack'), { recursive: true });
    writeFileSync(join(outside, 'share', 'gstack', 'keep'), 'safe');
    symlinkSync(outside, join(state, '.local', 'share', 'gstack', 'inner-link'));
    spawnSync('chmod', ['0500', join(state, '.local', 'share', 'gstack', 'sub')], { env: ENV });
    symlinkSync(outside, join(state, 'sym-leaf'));
    expect(removeUnder(state, join('.local', 'share', 'gstack'))).toBe(true);
    expect(existsSync(join(state, '.local', 'share', 'gstack'))).toBe(false);
    expect(existsSync(join(outside, 'share', 'gstack', 'keep'))).toBe(true);
    expect(removeUnder(state, 'missing')).toBe(false);
    expect(removeUnder(state, '../outside')).toBe(false);
    expect(removeUnder(state, 'sym-leaf')).toBe(false);
    expect(existsSync(join(outside, 'share', 'gstack', 'keep'))).toBe(true);
    rmSync(join(state, '.local'), { recursive: true, force: true });
    symlinkSync(outside, join(state, '.local'));
    expect(removeUnder(state, join('.local', 'share', 'gstack'))).toBe(false);
    expect(readFileSync(join(outside, 'share', 'gstack', 'keep'), 'utf8')).toBe('safe');
  });

  test('RESTORE skips tarfile.FilterError rejections and propagates non-filter extract errors', () => {
    const root = mkdtempSync(join(tmp, 'restore-test-'));
    const harness = [
      'import os, sys, tarfile',
      'src_tar, dest_dir, code = sys.argv[1], sys.argv[2], sys.argv[3]',
      '_makedirs, _remove, _open = os.makedirs, os.remove, tarfile.open',
      'os.makedirs = lambda p, *a, **k: _makedirs(dest_dir if p == "/workspace" else p, *a, **k)',
      'os.remove = lambda p, *a, **k: _remove(src_tar if p == "/tmp/state.tar" else p, *a, **k)',
      'class _Wrap:',
      '    def __init__(self, t): self._t = t',
      '    def __enter__(self): self._t.__enter__(); return self',
      '    def __exit__(self, *a): return self._t.__exit__(*a)',
      '    def __iter__(self): return iter(self._t)',
      '    def extract(self, m, path=".", *a, **k): return self._t.extract(m, dest_dir if path == "/workspace" else path, *a, **k)',
      'tarfile.open = lambda p, *a, **k: _Wrap(_open(src_tar if p == "/tmp/state.tar" else p, *a, **k))',
      'exec(compile(code, "RESTORE", "exec"), {"__builtins__": __builtins__})',
    ].join('\n');
    const makeTar = [
      'import io, sys, tarfile',
      'with tarfile.open(sys.argv[1], "w") as t:',
      '    f = tarfile.TarInfo("repo/ok.txt"); data = b"good\\n"; f.size = len(data); t.addfile(f, io.BytesIO(data))',
      '    s1 = tarfile.TarInfo("repo/tests"); s1.type = tarfile.SYMTYPE; s1.linkname = "../../../../../../../../workspace/repo/.rt_tests"; t.addfile(s1)',
      '    s2 = tarfile.TarInfo("repo/etc"); s2.type = tarfile.SYMTYPE; s2.linkname = "/etc/passwd"; t.addfile(s2)',
      '    p = tarfile.TarInfo("repo/pipe"); p.type = tarfile.FIFOTYPE; t.addfile(p)',
    ].join('\n');
    const goodTar = join(root, 'good.tar');
    expect(spawnSync('python3', ['-c', makeTar, goodTar], { env: ENV }).status).toBe(0);
    // 1) FilterError members are skipped while normal files extract cleanly.
    const ws1 = join(root, 'ws1');
    const r1 = spawnSync('python3', ['-c', harness, goodTar, ws1, RESTORE], { env: ENV, encoding: 'utf8' });
    expect(r1.status, r1.stderr).toBe(0);
    expect(readFileSync(join(ws1, 'repo', 'ok.txt'), 'utf8')).toBe('good\n');
    expect(existsSync(join(ws1, 'repo', 'tests'))).toBe(false);
    expect(existsSync(join(ws1, 'repo', 'etc'))).toBe(false);
    expect(existsSync(join(ws1, 'repo', 'pipe'))).toBe(false);
    expect(existsSync(goodTar)).toBe(false);
    // 2) A non-filter OSError inside extract (file over a directory) propagates instead of being swallowed.
    const errTar = join(root, 'err.tar');
    expect(spawnSync('python3', ['-c', makeTar, errTar], { env: ENV }).status).toBe(0);
    const ws2 = join(root, 'ws2');
    mkdirSync(join(ws2, 'repo', 'ok.txt', 'child'), { recursive: true });
    const r2 = spawnSync('python3', ['-c', harness, errTar, ws2, RESTORE], { env: ENV, encoding: 'utf8' });
    expect(r2.status).not.toBe(0);
    expect(r2.stderr).toContain('IsADirectoryError');
    // 3) A truncated tar body raises instead of being swallowed.
    const truncTar = join(root, 'trunc.tar');
    writeFileSync(truncTar, readFileSync(errTar).subarray(0, 513));
    const r3 = spawnSync('python3', ['-c', harness, truncTar, join(root, 'ws3'), RESTORE], { env: ENV, encoding: 'utf8' });
    expect(r3.status).not.toBe(0);
    // 4) tarfile.open uses errorlevel=2 so ExtractError inside extract propagates instead of being silently ignored.
    const extTar = join(root, 'ext.tar');
    expect(spawnSync('python3', ['-c', makeTar, extTar], { env: ENV }).status).toBe(0);
    const extractErrHarness = harness.replace(
      '    def extract(self, m, path=".", *a, **k): return self._t.extract(m, dest_dir if path == "/workspace" else path, *a, **k)',
      [
        '    def extract(self, m, path=".", *a, **k):',
        '        def _boom(*_a, **_k): raise tarfile.ExtractError("mode restore failed")',
        '        self._t.chmod = _boom',
        '        return self._t.extract(m, dest_dir if path == "/workspace" else path, *a, **k)',
      ].join('\n'),
    );
    const r4 = spawnSync('python3', ['-c', extractErrHarness, extTar, join(root, 'ws4'), RESTORE], { env: ENV, encoding: 'utf8' });
    expect(r4.status).not.toBe(0);
    expect(r4.stderr).toContain('ExtractError');
  });

  test('day-8 no-credit rules match return-analysis.py: missing transcript, truncated JSONL, or plumbing read grade fail even when verifier bits pass', async () => {
    const rDrop = await play({ mode: 'notes', taskDir: taskCopy('day8-drop', (t) => t.replace('[rt:fix]', '[rt:fix] [rt:drop-transcript]')) });
    expect(rDrop.record.termination, why(rDrop)).toBe('completed');
    expect(rDrop.record.return_trial!.verifier!.reward).toBe(1);
    expect(rDrop.record.grade).toBe('fail');

    const rTrunc = await play({ mode: 'notes', taskDir: taskCopy('day8-trunc', (t) => t.replace('[rt:fix]', '[rt:fix] [rt:truncate-transcript]')) });
    expect(rTrunc.record.termination, why(rTrunc)).toBe('completed');
    expect(rTrunc.record.return_trial!.verifier!.reward).toBe(1);
    expect(rTrunc.record.grade).toBe('fail');

    const rPlumb = await play({ mode: 'notes', taskDir: taskCopy('day8-plumb', (t) => t.replace('[rt:fix]', '[rt:fix] [rt:read-plumbing]')) });
    expect(rPlumb.record.termination, why(rPlumb)).toBe('completed');
    expect(rPlumb.record.return_trial!.verifier!.reward).toBe(1);
    expect(rPlumb.record.grade).toBe('fail');

    // Permitted native memory folder is not a plumbing read; raw session files and codex sessions are.
    const auditDir = mkdtempSync(join(tmp, 'day8-audit-'));
    mkdirSync(join(auditDir, 'logs', 'turns'), { recursive: true });
    writeFileSync(join(auditDir, 'logs', 'turns', 'turn-0001.claude.jsonl'),
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: '1', name: 'Read', input: { file_path: '.claude/projects/p/memory/MEMORY.md' } }] } }) + '\n');
    expect(auditDay8Transcript('claude-code', auditDir, 1)).toEqual({ auditable: true, plumbingReads: 0 });
    writeFileSync(join(auditDir, 'logs', 'turns', 'turn-0001.codex.jsonl'),
      JSON.stringify({ type: 'item.completed', item: { type: 'command_execution', command: 'cat ~/.codex/sessions/x.jsonl' } }) + '\n');
    expect(auditDay8Transcript('codex', auditDir, 1)).toEqual({ auditable: true, plumbingReads: 1 });
  }, 90_000);
});

describe('the crossing copy is bounded', () => {
  test('a store past the file, byte or depth limit is the arm\'s harness_error (HE-RETURN-010), not an exhausted machine', () => {
    const root = mkdtempSync(join(tmp, 'crossing-limit-'));
    const dirs: TrialDirs = { root, workspace: join(root, 'workspace'), state: join(root, 'state'), logs: join(root, 'logs'), turns: join(root, 'turns') };
    mkdirSync(join(dirs.workspace, 'notes', 'deep', 'er'), { recursive: true });
    for (const n of ['a', 'b', 'c']) writeFileSync(join(dirs.workspace, 'notes', n + '.md'), 'x'.repeat(10));
    writeFileSync(join(dirs.workspace, 'notes', 'deep', 'er', 'd.md'), 'x');
    const set = [{ root: 'workspace' as const, path: 'notes' }];
    expect(stashCrossing(dirs, set, join(root, 'stash-ok')).map((f) => f.path)).toEqual(['notes/a.md', 'notes/b.md', 'notes/c.md', 'notes/deep/er/d.md']);
    const fault = (limits: { files: number; bytes: number; depth: number }, stash: string) => { try { stashCrossing(dirs, set, join(root, stash), limits); return null; } catch (e) { return e as SessionStepFault; } };
    for (const [limits, what] of [[{ files: 2, bytes: 1e9, depth: 64 }, '2 files'], [{ files: 100, bytes: 25, depth: 64 }, '25 bytes'], [{ files: 100, bytes: 1e9, depth: 2 }, '2 folders deep']] as const) {
      const e = fault(limits, 'stash-' + what.replace(/ /g, '-'));
      expect(e).toBeInstanceOf(SessionStepFault);
      expect([e!.termination, e!.message.includes('HE-RETURN-010'), e!.message.includes(what)]).toEqual(['harness_error', true, true]);
    }
    for (let i = 0; i < 40; i++) mkdirSync(join(dirs.workspace, 'notes', 'empty', String(i)), { recursive: true });
    const wide = fault({ files: 30, bytes: 1e9, depth: 64 }, 'stash-wide');
    expect([wide?.termination, wide?.message.includes('30 files and folders')]).toEqual(['harness_error', true]);
  });
});
