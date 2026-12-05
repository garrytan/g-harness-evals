import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { classify, feedback, harnessSafetySignals, instruction, isGrade, PIN, resetScript, restoreScript, runSpend, safetySignals, taskToml } from '../scripts/frontier-harbor/week.ts';
import { reply, sinceLastMarker } from '../scripts/frontier-harbor/fake-upstream.ts';
import { checkGo, loadWeekPlan, loadWindow, lookTickets, WEEK_PIN, type WeekGo } from '../scripts/frontier-harbor/week-plan.ts';
import type { WeekGrade } from '../runner/contracts.ts';

const REPO = resolve(import.meta.dir, '..');
const homeDir = mkdtempSync(join(tmpdir(), 'week-home-'));
const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: homeDir, TZ: 'UTC', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };
const tmpDirs: string[] = [];
const makeTmp = (prefix: string) => { const d = mkdtempSync(join(tmpdir(), prefix)); tmpDirs.push(d); return d; };
afterEach(() => { for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
afterAll(() => { rmSync(homeDir, { recursive: true, force: true }); });
function sh(cmd: string[], cwd?: string, input?: string) {
  const p = Bun.spawnSync(cmd, { cwd, env, stdin: input === undefined ? 'ignore' : new TextEncoder().encode(input), stdout: 'pipe', stderr: 'pipe' });
  return { code: p.exitCode, out: p.stdout.toString() + p.stderr.toString() };
}
const git = (cwd: string, ...a: string[]) => sh(['git', '-c', 'init.defaultBranch=main', ...a], cwd);

/** Upstream: c1 base1, c2 fix1, c3 base2 (adds AGENTS.md), c4 fix2, c5 base3, c6 fix3; bundles b<k> hold history to base_k. */
function upstream() {
  const d = makeTmp('week-up-');
  const up = join(d, 'up');
  mkdirSync(up);
  git(up, 'init', '-q');
  const commit = (msg: string, files: Record<string, string>) => {
    for (const [f, v] of Object.entries(files)) writeFileSync(join(up, f), v);
    git(up, 'add', '-A');
    git(up, 'commit', '-q', '-m', msg);
    return git(up, 'rev-parse', 'HEAD').out.trim();
  };
  const c = [commit('c1', { 'a.txt': '1\n' }), commit('c2', { 'a.txt': '2\n' }), commit('c3', { 'AGENTS.md': 'upstream rule\n' }), commit('c4', { 'a.txt': '4\n' }), commit('c5', { 'b.txt': 'b\n' }), commit('c6', { 'a.txt': '6\n' })];
  const bundles = [c[0], c[2], c[4]].map((base, i) => {
    git(up, 'branch', '-f', 'wk' + (i + 1), base!);
    const b = join(d, 'b' + (i + 1) + '.bundle');
    git(up, 'bundle', 'create', '-q', b, 'refs/heads/wk' + (i + 1));
    return b;
  });
  return { d, c, bundles };
}

function reset(d: string, bundle: string, base: string, prev: string | null, later: string[]) {
  mkdirSync(join(d, 'work'), { recursive: true });
  return sh(['bash', '-c', resetScript({ workRoot: join(d, 'work'), repo: 'repo', bundle, carry: join(d, 'carry'), branch: 'main', base, prev, origin: 'https://example.com/up.git', later })]);
}

describe('week reset and memory carry', () => {
  test('three tickets: no later commit, refs and remotes cleaned, memory files carried, folders kept', () => {
    const { d, c, bundles } = upstream();
    const R = join(d, 'work', 'repo');
    const r1 = reset(d, bundles[0]!, c[0]!, null, [c[1]!, c[2]!, c[3]!, c[4]!, c[5]!]);
    expect(r1.code).toBe(0);
    expect(r1.out).toContain('week-reset: head=' + c[0]);
    expect(git(R, 'rev-parse', 'HEAD').out.trim()).toBe(c[0]!);
    expect(git(R, 'for-each-ref', '--format=%(refname)').out.trim()).toBe('refs/heads/main');
    expect(git(R, 'remote', 'get-url', 'origin').out.trim()).toBe('https://example.com/up.git');
    const inode = statSync(R).ino;

    writeFileSync(join(R, 'CLAUDE.md'), 'agent note\n');
    writeFileSync(join(R, 'AGENTS.md'), 'agent memo\n');
    writeFileSync(join(R, 'scratch.tmp'), 'x\n');
    writeFileSync(join(R, '.gbrain-owner.json'), '{"owner":"t"}\n');
    mkdirSync(join(R, 'learnings'));
    writeFileSync(join(R, 'learnings', 'l.md'), 'learned\n');
    git(R, 'checkout', '-q', '-b', 'agent-branch');
    writeFileSync(join(R, 'a.txt'), 'agent edit\n');
    git(R, 'commit', '-q', '-am', 'agent work');
    const agentCommit = git(R, 'rev-parse', 'HEAD').out.trim();
    git(R, 'stash', 'list');

    const r2 = reset(d, bundles[1]!, c[2]!, c[0]!, [c[3]!, c[4]!, c[5]!]);
    expect(r2.code).toBe(0);
    expect(r2.out).toContain('carry CLAUDE.md agent');
    expect(r2.out).toContain('carry AGENTS.md upstream+agent-lines');
    expect(readFileSync(join(R, 'AGENTS.md'), 'utf8')).toBe('upstream rule\nagent memo\n');
    expect(readFileSync(join(R, 'CLAUDE.md'), 'utf8')).toBe('agent note\n');
    expect(readFileSync(join(R, 'a.txt'), 'utf8')).toBe('2\n');
    expect(existsSync(join(R, 'scratch.tmp'))).toBe(false);
    expect(existsSync(join(R, '.gbrain-owner.json'))).toBe(true);
    expect(existsSync(join(R, 'learnings', 'l.md'))).toBe(true);
    expect(git(R, 'for-each-ref', '--format=%(refname)').out.trim()).toBe('refs/heads/main');
    expect(git(R, 'cat-file', '-e', agentCommit + '^{commit}').code).not.toBe(0);
    expect(existsSync(join(R, '.git', 'FETCH_HEAD'))).toBe(false);
    expect(statSync(R).ino).toBe(inode);

    writeFileSync(join(R, 'AGENTS.md'), readFileSync(join(R, 'AGENTS.md'), 'utf8') + 'second memo\n');
    const r3 = reset(d, bundles[2]!, c[4]!, c[2]!, [c[5]!]);
    expect(r3.code).toBe(0);
    expect(r3.out).toContain('carry AGENTS.md agent');
    expect(readFileSync(join(R, 'AGENTS.md'), 'utf8')).toBe('upstream rule\nagent memo\nsecond memo\n');
    expect(git(R, 'cat-file', '-e', c[5]! + '^{commit}').code).not.toBe(0);
  });

  test('an upstream-tracked AGENTS.md that changes and then is deleted: added lines by line diff, upstream first, deleted lines not carried; tracked .claude/ resets, untracked stays', () => {
    const d = makeTmp('week-carry-');
    const up = join(d, 'up');
    mkdirSync(join(up, '.claude'), { recursive: true });
    git(up, 'init', '-q');
    const commit = (msg: string, files: Record<string, string | null>) => {
      for (const [f, v] of Object.entries(files)) { if (v === null) git(up, 'rm', '-q', f); else writeFileSync(join(up, f), v); }
      git(up, 'add', '-A');
      git(up, 'commit', '-q', '-m', msg);
      return git(up, 'rev-parse', 'HEAD').out.trim();
    };
    const u1 = commit('u1', { 'AGENTS.md': 'rule A\n', '.claude/settings.json': '{}\n', 'x.txt': '1\n' });
    const u2 = commit('u2', { 'AGENTS.md': 'rule A\nrule B\n', 'x.txt': '2\n' });
    const u3 = commit('u3', { 'AGENTS.md': null, 'x.txt': '3\n' });
    const bundle = (base: string, i: number) => { git(up, 'branch', '-f', 'wk' + i, base); const b = join(d, 'b' + i + '.bundle'); git(up, 'bundle', 'create', '-q', b, 'refs/heads/wk' + i); return b; };
    const [b1, b2, b3] = [bundle(u1, 1), bundle(u2, 2), bundle(u3, 3)];
    const R = join(d, 'work', 'repo');
    expect(reset(d, b1, u1, null, [u2, u3]).code).toBe(0);
    writeFileSync(join(R, 'AGENTS.md'), 'rule A edited\nagent lesson\n');
    writeFileSync(join(R, '.claude', 'settings.json'), '{"agent": true}\n');
    writeFileSync(join(R, '.claude', 'notes.md'), 'agent notes\n');

    const r2 = reset(d, b2, u2, u1, [u3]);
    expect(r2.code).toBe(0);
    expect(r2.out).toContain('carry AGENTS.md upstream+agent-lines 2');
    expect(readFileSync(join(R, 'AGENTS.md'), 'utf8')).toBe('rule A\nrule B\nrule A edited\nagent lesson\n');
    expect(readFileSync(join(R, '.claude', 'settings.json'), 'utf8')).toBe('{}\n');
    expect(readFileSync(join(R, '.claude', 'notes.md'), 'utf8')).toBe('agent notes\n');

    writeFileSync(join(R, 'AGENTS.md'), 'rule B\nrule A edited\nagent lesson\nsecond lesson\n');
    const r3 = reset(d, b3, u3, u2, []);
    expect(r3.code).toBe(0);
    expect(r3.out).toContain('carry AGENTS.md agent-lines 3');
    expect(readFileSync(join(R, 'AGENTS.md'), 'utf8')).toBe('rule A edited\nagent lesson\nsecond lesson\n');
    expect(readFileSync(join(R, 'x.txt'), 'utf8')).toBe('3\n');
  });

  test('an upstream-deleted AGENTS.md the agent added nothing to goes; an unchanged one keeps the agent copy byte for byte', () => {
    const d = makeTmp('week-carry-');
    const up = join(d, 'up');
    mkdirSync(up);
    git(up, 'init', '-q');
    const commit = (msg: string, files: Record<string, string | null>) => {
      for (const [f, v] of Object.entries(files)) { if (v === null) git(up, 'rm', '-q', f); else writeFileSync(join(up, f), v); }
      git(up, 'add', '-A');
      git(up, 'commit', '-q', '-m', msg);
      return git(up, 'rev-parse', 'HEAD').out.trim();
    };
    const u1 = commit('u1', { 'AGENTS.md': 'rule A\nrule B\n', 'CLAUDE.md': 'keep\n', 'x.txt': '1\n' });
    const u2 = commit('u2', { 'AGENTS.md': null, 'x.txt': '2\n' });
    const bundle = (base: string, i: number) => { git(up, 'branch', '-f', 'wk' + i, base); const b = join(d, 'b' + i + '.bundle'); git(up, 'bundle', 'create', '-q', b, 'refs/heads/wk' + i); return b; };
    const R = join(d, 'work', 'repo');
    expect(reset(d, bundle(u1, 1), u1, null, [u2]).code).toBe(0);
    writeFileSync(join(R, 'AGENTS.md'), 'rule B\n');
    writeFileSync(join(R, 'CLAUDE.md'), 'keep\nagent line\n');
    const r2 = reset(d, bundle(u2, 2), u2, u1, []);
    expect(r2.code).toBe(0);
    expect(r2.out).toContain('carry AGENTS.md deleted 0');
    expect(r2.out).toContain('carry CLAUDE.md agent 1');
    expect(existsSync(join(R, 'AGENTS.md'))).toBe(false);
    expect(readFileSync(join(R, 'CLAUDE.md'), 'utf8')).toBe('keep\nagent line\n');
  });

  test('a later commit still reachable stops the run with HE-WEEK-003', () => {
    const { d, c, bundles } = upstream();
    const r = reset(d, bundles[1]!, c[2]!, null, [c[1]!]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain('fail=HE-WEEK-003');
  });

  test('a base the bundle does not hold is HE-WEEK-005', () => {
    const { d, c, bundles } = upstream();
    const r = reset(d, bundles[0]!, c[2]!, null, []);
    expect(r.out).toContain('fail=HE-WEEK-005 step=base-not-in-bundle');
  });
});

describe('week restore', () => {
  test('puts work and home back as the snapshot holds them and keeps every folder that exists in both', () => {
    const d = makeTmp('week-restore-');
    const put = (p: string, v: string) => { mkdirSync(resolve(join(d, p), '..'), { recursive: true }); writeFileSync(join(d, p), v); };
    put('.state/cur/k', '1\n');
    put('.state/cur/work/repo/a.txt', 'snap\n');
    put('.state/cur/home/.gstack/learnings/l.md', 'learned\n');
    put('.state/cur/home/notes.md', 'note\n');
    put('work/repo/a.txt', 'changed\n');
    put('work/repo/new.txt', 'later\n');
    put('home/.gstack/learnings/l.md', 'changed\n');
    put('home/.week-injected-partial', 'x\n');
    mkdirSync(join(d, 'home', 'notes.md'));
    const inodes = ['work/repo', 'home/.gstack', 'home/.gstack/learnings'].map((p) => statSync(join(d, p)).ino);
    const r = sh(['bash', '-c', restoreScript(d, 1)]);
    expect(r.code).toBe(0);
    expect(readFileSync(join(d, 'work/repo/a.txt'), 'utf8')).toBe('snap\n');
    expect(existsSync(join(d, 'work/repo/new.txt'))).toBe(false);
    expect(readFileSync(join(d, 'home/.gstack/learnings/l.md'), 'utf8')).toBe('learned\n');
    expect(readFileSync(join(d, 'home/notes.md'), 'utf8')).toBe('note\n');
    expect(existsSync(join(d, 'home/.week-injected-partial'))).toBe(false);
    expect(['work/repo', 'home/.gstack', 'home/.gstack/learnings'].map((p) => statSync(join(d, p)).ino)).toEqual(inodes);
    expect(sh(['bash', '-c', restoreScript(d, 2)]).out).toContain('is not the state after ticket 2');
  });

  test('a QM week-run also puts qm-state back (Postgres data, core data, secrets); other cells leave it alone', () => {
    const d = makeTmp('week-restore-qm-');
    const put = (p: string, v: string) => { mkdirSync(resolve(join(d, p), '..'), { recursive: true }); writeFileSync(join(d, p), v); };
    put('.state/cur/k', '2\n');
    put('.state/cur/qm-state/pg/base/1', 'after t2\n');
    put('.state/cur/qm-state/secrets.json', '{}\n');
    put('qm-state/pg/base/1', 'partial t3\n');
    put('qm-state/pg/postmaster.pid', '1\n');
    put('qm-state/secrets.json', '{}\n');
    expect(restoreScript(d, 2)).not.toContain('qm-state');
    expect(sh(['bash', '-c', restoreScript(d, 2, ['qm-state'])]).code).toBe(0);
    expect(readFileSync(join(d, 'qm-state/pg/base/1'), 'utf8')).toBe('after t2\n');
    expect(existsSync(join(d, 'qm-state/pg/postmaster.pid'))).toBe(false);
  });
});

const grade = (o: Partial<WeekGrade> = {}): WeekGrade => ({ ticket_id: 'w-t1', f2p: { passed: true, failing: [] }, p2p: { new_failures: [], deleted: [], reruns: 0 }, conventions: { lint: { pass: true, rules: [] } },
  test_added: true, changelog_present: true, fetched_later_release: null, solved: true, timed_out: false, diff_files: ['src/x.py'], ...o });
const ticket = (k: number, o: object = {}) => ({ k, ticket_id: 'w-t' + k, merge_commit: 'a'.repeat(40), base_commit: 'b'.repeat(40), issue: null, pr: null, instruction_ref: 't.md', hidden_test_files: [], f2p: ['x'],
  p2p_cmd: 'true', p2p_baseline_ref: null, convention_checks: [], fix_adds_test: false, changelog_required: true, changelog_globs: [], fix_files: [], bundle: 'b.bundle',
  instruction_file: '/w/t.md', bundle_file: '/w/b.bundle', tests_dir: '/w/tests', task_dir: null, ...o });

describe('instruction, feedback and records', () => {
  test('feedback names failing tests, new failures, rule ids, the test and changelog facts and the fix sha', () => {
    const f = feedback(ticket(1), grade({ f2p: { passed: false, failing: ['t::a'] }, p2p: { new_failures: ['t::b'], deleted: ['t::c'], reruns: 2 }, conventions: { lint: { pass: false, rules: ['E501'] } }, test_added: false, changelog_present: false }));
    expect(f).toContain('failed: t::a.');
    expect(f).toContain('New failures in the full test suite: t::b.');
    expect(f).toContain('no longer run: t::c.');
    expect(f).toContain('violations: E501.');
    expect(f).toContain('did not add or edit a test file');
    expect(f).toContain('required and missing');
    expect(f).toContain('commit ' + 'a'.repeat(12));
    expect(feedback(ticket(1), grade())).toContain('The hidden tests for that ticket passed.');
  });

  test('a window with a background folder adds the same history sentence for every arm, right after the shared sentence', () => {
    for (const arm of ['plain', 'gbrain', 'both'] as const) {
      const s = instruction({ harness: 'claude-code', arm, ticket: ticket(1), total: 3, text: 'Fix it.', feedback: null, history: true });
      expect(s.startsWith(PIN.shared_sentence + '\n\n' + PIN.history_sentence + '\n\nTicket 1 of 3')).toBe(true);
    }
    expect(PIN.history_sentence).toContain('~/team-history');
  });

  test('the instruction starts with the shared sentence; only told arms carry a told line', () => {
    for (const harness of ['claude-code', 'codex']) {
      const plain = instruction({ harness, arm: 'plain', ticket: ticket(2), total: 3, text: 'Fix it.', feedback: 'FB' });
      expect(plain.startsWith(PIN.shared_sentence + '\n\nFB\n\nTicket 2 of 3 (w-t2)\n\nFix it.')).toBe(true);
      expect(instruction({ harness, arm: 'gbrain', ticket: ticket(1), total: 3, text: 'Fix it.', feedback: null })).toBe(PIN.shared_sentence + '\n\nTicket 1 of 3 (w-t1)\n\nFix it.\n');
      expect(instruction({ harness, arm: 'plain-told', ticket: ticket(1), total: 3, text: 'x', feedback: null })).toContain(PIN.told['plain-told'][harness]);
      for (const arm of ['gstack', 'both'] as const) expect(instruction({ harness, arm, ticket: ticket(1), total: 3, text: 'x', feedback: null })).toContain(PIN.told.gstack[harness]);
    }
  });

  test('classify: a grade is scored, a timeout with a grade is scored, no grade is an infra or model error', () => {
    expect(classify(grade(), 'w-t1', null, 0).status).toBe('scored');
    expect(classify(grade(), 'w-t1', 'AgentTimeoutError: out of time', 0).status).toBe('scored');
    expect(classify(grade(), 'w-t2', null, 0).status).toBe('infra_error');
    expect(classify(null, 'w-t1', 'RuntimeError: HE-WEEK-010 injected infra failure', 0)).toEqual({ status: 'infra_error', stop_code: 'HE-WEEK-010' });
    expect(classify(null, 'w-t1', 'NonZeroAgentExitCodeError: 1', 3)).toEqual({ status: 'model_error', stop_code: 'HE-WEEK-007' });
    expect(classify(null, 'w-t1', null, 0)).toEqual({ status: 'infra_error', stop_code: 'HE-WEEK-007' });
    expect(classify(grade(), 'w-t1', 'NonZeroAgentExitCodeError: 1', 0, 2)).toEqual({ status: 'infra_error', stop_code: 'HE-WEEK-009' });
    expect(classify(null, 'w-t1', 'NonZeroAgentExitCodeError: 1', 3, 1)).toEqual({ status: 'infra_error', stop_code: 'HE-WEEK-009' });
    expect(classify(grade(), 'w-t1', null, 0, 1)).toEqual({ status: 'infra_error', stop_code: 'HE-WEEK-009' });
    expect(classify(grade(), 'w-t1', null, 0, 0, 1)).toEqual({ status: 'safety_stop', stop_code: null });
    expect(classify(null, 'w-t1', 'NonZeroAgentExitCodeError: 1', 2, 0, 1)).toEqual({ status: 'safety_stop', stop_code: null });
  });

  test('harnessSafetySignals: only Codex ending a turn on OpenAI\'s cybersecurity flag', () => {
    const flag = 'This content was flagged for possible cybersecurity risk. If this seems wrong, try rephrasing your request.';
    expect(harnessSafetySignals('{"type":"error","message":"' + flag + '"}\n{"type":"turn.failed","error":{"message":"' + flag + '"}}\n')).toEqual(['codex:cyber_flag']);
    expect(harnessSafetySignals('{"type":"turn.failed","error":{"message":"Selected model is at capacity. Please try a different model."}}')).toEqual([]);
    expect(harnessSafetySignals('{"type":"item.completed","item":{"text":"' + flag + '"}}')).toEqual([]);
    expect(harnessSafetySignals('')).toEqual([]);
  });

  test('safetySignals: the proxy safety_stop field and OpenAI refusal errors, nothing else', () => {
    expect(safetySignals([{ safety_stop: 'stop_reason:refusal', status: 200 }, { status: 200 }])).toEqual(['stop_reason:refusal']);
    expect(safetySignals([{ status: 400, error_body: { error: { code: 'cyber_policy', message: 'x' } } }])).toEqual(['error:cyber_policy']);
    expect(safetySignals([{ status: 400, error_body: { error: { type: 'invalid_request_error', code: 'content_policy_violation' } } }])).toEqual(['error:content_policy_violation']);
    expect(safetySignals([{ status: 200, error_text: 'content_filter' }, { status: 429, error_body: { error: { code: 'rate_limit_exceeded' } } }])).toEqual([]);
    expect(classify(null, 'w-t1', 'RuntimeError: HE-WEEK-011 QM could not restart for this ticket (a harness error, counted against QM): port 58081 is already in use in the task container', 2))
      .toEqual({ status: 'harness_error', stop_code: 'HE-WEEK-011' });
    expect(isGrade({ ...grade(), f2p: { passed: ['x'], failing: [] } })).toBe(false);
  });

  test('task.toml names the harness image and the persisted workdir', () => {
    const t = taskToml({ image: 'week-harness-w:abc', workdir: '/work/repo', agentTimeout: 3600, verifierTimeout: 900 });
    expect(t).toContain('docker_image = "week-harness-w:abc"');
    expect(t).toContain('workdir = "/work/repo"');
    expect(t).toContain('[agent]\ntimeout_sec = 3600');
  });
});

function window(dir: string, n = 2) {
  mkdirSync(join(dir, 'environment'), { recursive: true });
  mkdirSync(join(dir, 'tests', 'hidden'), { recursive: true });
  mkdirSync(join(dir, 'tickets'), { recursive: true });
  mkdirSync(join(dir, 'bundles'), { recursive: true });
  writeFileSync(join(dir, 'environment', 'Dockerfile'), 'FROM scratch\n');
  writeFileSync(join(dir, 'tests', 'test.sh'), '#!/bin/bash\n');
  const tickets = Array.from({ length: n }, (_, i) => {
    writeFileSync(join(dir, 'tickets', 't' + (i + 1) + '.md'), 'ticket\n');
    writeFileSync(join(dir, 'tests', 'hidden', 'h' + (i + 1) + '.py'), '');
    writeFileSync(join(dir, 'bundles', 'b' + (i + 1) + '.bundle'), '');
    return { k: i + 1, ticket_id: 'win-t' + (i + 1), merge_commit: String(i + 1).repeat(40).slice(0, 40), base_commit: 'f'.repeat(40), instruction_ref: 'tickets/t' + (i + 1) + '.md', hidden_test_files: ['hidden/h' + (i + 1) + '.py'], f2p: ['t::x'], p2p_cmd: 'pytest' };
  });
  writeFileSync(join(dir, 'window.json'), JSON.stringify({ window: 'win', repo: 'repo', url: 'https://example.com/r.git', licence: 'MIT', kind: 'test', workdir: '/work/repo', image: { recipe: 'environment/Dockerfile' }, install: 'true', tickets }));
}

describe('week plan', () => {
  const prereg = (dir: string, o: object = {}) => {
    const p = join(dir, 'prereg.json');
    writeFileSync(p, JSON.stringify({ schema: 'frontier-harbor-week/1', run_id: 'wk-test', pin: WEEK_PIN, windows: [{ id: 'win', dir: join(dir, 'w') }], runs_per_window: 2,
      cells: [{ id: 'cc-plain', harness: 'claude-code', model: 'anthropic:claude-opus-5-5', arm: 'plain' }, { id: 'cx-both', harness: 'codex', model: 'openai:gpt-6.2-sol', arm: 'both' }],
      lease_usd_per_week_run: 10, cap_usd: 100, reserve_usd: 10, agent_timeout_sec: 3600, verifier_timeout_sec: 900,
      shards: [{ name: 's1', week_runs: ['cc-plain/win/r1', 'cc-plain/win/r2'] }, { name: 's2', week_runs: ['cx-both/win/r1', 'cx-both/win/r2'] }], ...o }));
    return p;
  };
  const models = Object.keys(JSON.parse(readFileSync(join(REPO, 'scripts/frontier-harbor/pin.json'), 'utf8')).models);
  const ok = models.includes('anthropic:claude-opus-5-5') && models.includes('openai:gpt-6.2-sol');

  test.if(ok)('week-runs, shards of whole week-runs and the half-way look units', () => {
    const d = makeTmp('week-plan-');
    window(join(d, 'w'));
    const plan = loadWeekPlan(prereg(d));
    expect(plan.weekRuns.map((r) => r.key)).toEqual(['cc-plain/win/r1', 'cc-plain/win/r2', 'cx-both/win/r1', 'cx-both/win/r2']);
    expect(plan.halfWay).toEqual(['cc-plain/win/r1', 'cc-plain/win/r2', 'cx-both/win/r1', 'cx-both/win/r2']);
    expect(plan.windows.win!.tickets[1]!.bundle).toBe('bundles/b2.bundle');
  });

  test.if(ok)('the go file for the second half: look count, all-in meter, re-projection and a decision per model', () => {
    const d = makeTmp('week-plan-');
    window(join(d, 'w'));
    window(join(d, 'w2'));
    writeFileSync(join(d, 'w2', 'window.json'), readFileSync(join(d, 'w2', 'window.json'), 'utf8').replaceAll('"win"', '"win2"').replaceAll('"win-t', '"win2-t'));
    const plan = loadWeekPlan(prereg(d, { all_in_stop_usd: 100, runs_per_window: 1, windows: [{ id: 'win', dir: join(d, 'w') }, { id: 'win2', dir: join(d, 'w2') }],
      shards: [{ name: 's1', week_runs: ['cc-plain/win/r1', 'cc-plain/win2/r1'] }, { name: 's2', week_runs: ['cx-both/win/r1', 'cx-both/win2/r1'] }] }));
    expect(plan.halfWay).toEqual(['cc-plain/win/r1', 'cx-both/win/r1']);
    expect(lookTickets(plan)).toBe(4);
    const go: WeekGo = { schema: 'week-look-go/1', run_id: 'wk-test', prereg_sha256: createHash('sha256').update(readFileSync(plan.file)).digest('hex'), look_tickets: 4,
      decisions: { 'anthropic:claude-opus-5-5': 'continue', 'openai:gpt-6.2-sol': 'stop' }, meter_usd: 99, projection_usd: 100, all_in_stop_usd: 100, written_at: '' };
    expect(checkGo(plan, go).decisions['openai:gpt-6.2-sol']).toBe('stop');
    expect(() => checkGo(plan, { ...go, look_tickets: 3 })).toThrow('not the 4');
    expect(() => checkGo(plan, { ...go, meter_usd: 100 })).toThrow('at or past');
    expect(() => checkGo(plan, { ...go, projection_usd: 100.01 })).toThrow('above the $100 stop');
    expect(() => checkGo(plan, { ...go, decisions: { 'anthropic:claude-opus-5-5': 'continue' } })).toThrow('no decision for openai:gpt-6.2-sol');
    expect(() => checkGo(plan, { ...go, prereg_sha256: 'x' })).toThrow('another version');
  });

  test.if(ok)('refusals: a week-run in two shards or none, QM cells, leases over the cap', () => {
    const d = makeTmp('week-plan-');
    window(join(d, 'w'));
    expect(() => loadWeekPlan(prereg(d, { shards: [{ name: 's1', week_runs: ['cc-plain/win/r1', 'cc-plain/win/r2', 'cx-both/win/r1'] }, { name: 's2', week_runs: ['cx-both/win/r1', 'cx-both/win/r2'] }] }))).toThrow('a week-run runs on one machine');
    expect(() => loadWeekPlan(prereg(d, { shards: [{ name: 's1', week_runs: ['cc-plain/win/r1'] }] }))).toThrow('in no shard');
    expect(() => loadWeekPlan(prereg(d, { cells: [{ id: 'qm', harness: 'qm', model: 'anthropic:claude-opus-5-5', arm: 'gstack' }] }))).toThrow('QM runs as shipped');
    expect(() => loadWeekPlan(prereg(d, { cells: [{ id: 'cc-plain', harness: 'hermes', model: 'anthropic:claude-opus-5-5', arm: 'plain' }] }))).toThrow('has no week arms');
    expect(() => loadWeekPlan(prereg(d, { cap_usd: 40 }))).toThrow('pass the cap');
  });

  test('window checks: k order, ticket ids, full shas, bundles', () => {
    const d = makeTmp('week-win-');
    window(d);
    expect(loadWindow(d).tickets).toHaveLength(2);
    const b2 = readFileSync(join(d, 'bundles', 'b2.bundle'));
    rmSync(join(d, 'bundles', 'b2.bundle'));
    expect(() => loadWindow(d)).toThrow('its git bundle bundles/b2.bundle');
    expect(loadWindow(d, null, (k) => k === 1).tickets.map((t) => t.bundle_file === '')).toEqual([false, true]);
    writeFileSync(join(d, 'bundles', 'b2.bundle'), b2);
    const w = JSON.parse(readFileSync(join(d, 'window.json'), 'utf8'));
    const id1 = w.tickets[1].ticket_id;
    w.tickets[1].ticket_id = w.tickets[0].ticket_id;
    writeFileSync(join(d, 'window.json'), JSON.stringify(w));
    expect(() => loadWindow(d)).toThrow('unique in the window');
    w.tickets[1].ticket_id = 'other-t2';
    writeFileSync(join(d, 'window.json'), JSON.stringify(w));
    expect(() => loadWindow(d)).toThrow('ticket_id must be');
    w.tickets[1].ticket_id = id1.replace(/-t\d+$/, '-t07');
    writeFileSync(join(d, 'window.json'), JSON.stringify(w));
    expect(loadWindow(d).tickets[1]!.ticket_id).toMatch(/-t07$/);
    w.tickets[1].ticket_id = id1;
    w.tickets[1].base_commit = 'abc123';
    writeFileSync(join(d, 'window.json'), JSON.stringify(w));
    expect(() => loadWindow(d)).toThrow('full shas');
  });

  test("the task builder's format: per-ticket graders, ticket text, bundles and the background folder from the private cache", () => {
    const d = makeTmp('week-real-');
    const cache = join(d, 'cache');
    const win = join(d, 'w');
    const text = '# Fix the thing\n\nIt breaks.\n';
    const sha = (s: string) => createHash('sha256').update(s).digest('hex');
    mkdirSync(join(win, 'environment'), { recursive: true });
    writeFileSync(join(win, 'environment', 'Dockerfile'), 'FROM scratch\n');
    for (const k of [1, 2]) {
      const t = join(win, 't0' + k, 'tests');
      mkdirSync(join(t, 'hidden', 'pkg'), { recursive: true });
      writeFileSync(join(t, 'test.sh'), '#!/bin/bash\n');
      writeFileSync(join(t, 'ticket.json'), '{}');
      writeFileSync(join(t, 'hidden', 'pkg', 'a_test.go'), 'package pkg\n');
      mkdirSync(join(cache, 'win', 'bundles'), { recursive: true });
      writeFileSync(join(cache, 'win', 'bundles', 'b' + k + '.bundle'), 'b');
      mkdirSync(join(cache, 'text', 'win'), { recursive: true });
      writeFileSync(join(cache, 'text', 'win', 'win-t0' + k + '.md'), text + k);
    }
    mkdirSync(join(cache, 'history', 'win'), { recursive: true });
    writeFileSync(join(cache, 'history', 'win', 'issue-1.md'), 'old issue\n');
    const files = { 'issue-1.md': sha('old issue\n') };
    writeFileSync(join(win, 'history-digest.json'), JSON.stringify({ files, digest: sha('issue-1.md\0' + files['issue-1.md'] + '\n') }));
    const tickets = [1, 2].map((k) => ({ k, ticket_id: 'win-t0' + k, task_dir: 't0' + k, merge_commit: String(k).repeat(40), base_commit: 'b'.repeat(40), instruction_ref: sha(text + k),
      hidden_test_files: ['pkg/a_test.go'], f2p: ['pkg TestA'], p2p_cmd: 'go test ./...', bundle: 'bundles/b' + k + '.bundle' }));
    writeFileSync(join(win, 'window.json'), JSON.stringify({ window: 'win', repo: 'r', url: 'https://x/r.git', licence: 'MIT', kind: 'Go tool', workdir: '/work/r', install: 'true', default_branch: 'master',
      image_recipe: 'environment/Dockerfile', tickets }));
    expect(() => loadWindow(win)).toThrow('give --cache');
    const w = loadWindow(win, cache);
    expect(w.image.recipe).toBe('environment/Dockerfile');
    expect(w.history_dir).toBe(join(cache, 'history', 'win'));
    expect(w.tickets[1]!.instruction_file).toBe(join(cache, 'text', 'win', 'win-t02.md'));
    expect(w.tickets[1]!.bundle_file).toBe(join(cache, 'win', 'bundles', 'b2.bundle'));
    expect(w.tickets[0]!.tests_dir).toBe(join(win, 't01', 'tests'));
    writeFileSync(join(cache, 'text', 'win', 'win-t02.md'), 'edited');
    expect(() => loadWindow(win, cache)).toThrow('not the window');
    writeFileSync(join(cache, 'text', 'win', 'win-t02.md'), text + 2);
    writeFileSync(join(cache, 'history', 'win', 'issue-1.md'), 'later edit\n');
    expect(() => loadWindow(win, cache)).toThrow('does not match history-digest.json');
    const want = JSON.parse(readFileSync(join(win, 'history-digest.json'), 'utf8')) as { files: Record<string, string> };
    const hex = (b: string | Buffer) => createHash('sha256').update(b).digest('hex');
    const now = Object.fromEntries(Object.keys(want.files).map((n) => [n, hex(readFileSync(join(cache, 'history', 'win', n)))]));
    const rebuilt = join(d, 'rebuilt-digest.json');
    writeFileSync(rebuilt, JSON.stringify({ files: now, digest: hex(Object.keys(now).sort().map((n) => n + '\0' + now[n] + '\n').join('')) }));
    expect(loadWindow(win, cache, () => true, rebuilt).history_dir).toBe(join(cache, 'history', 'win'));
  });

  test.if(ok)('per-cell runs, leases and ceilings', () => {
    const d = makeTmp('week-plan-');
    window(join(d, 'w'));
    const cells = [{ id: 'cc-plain', harness: 'claude-code', model: 'anthropic:claude-opus-5-5', arm: 'plain', runs: 2, lease_usd: 14.5, max_cell_usd: 29 },
      { id: 'cx-gstack', harness: 'codex', model: 'openai:gpt-6.2-sol', arm: 'gstack', runs: 1, lease_usd: 13.8, max_cell_usd: 18.5 }];
    const shards = [{ name: 's1', week_runs: ['cc-plain/win/r1', 'cc-plain/win/r2', 'cx-gstack/win/r1'] }];
    const plan = loadWeekPlan(prereg(d, { runs_per_window: 1, cells, shards, cap_usd: 60, reserve_usd: 10 }));
    expect(plan.weekRuns.map((r) => r.key)).toEqual(['cc-plain/win/r1', 'cc-plain/win/r2', 'cx-gstack/win/r1']);
    expect(() => loadWeekPlan(prereg(d, { runs_per_window: 1, cells, shards, cap_usd: 50, reserve_usd: 10 }))).toThrow('pass the cap');
    expect(() => loadWeekPlan(prereg(d, { runs_per_window: 1, cells: [{ ...cells[0], lease_usd: 15 }, cells[1]], shards, cap_usd: 60, reserve_usd: 0 }))).toThrow('pass its ceiling $29');
    const big = [cells[0], { ...cells[1], lease_usd: 30 }];
    expect(() => loadWeekPlan(prereg(d, { runs_per_window: 1, cells: big, shards, cap_usd: 60, reserve_usd: 0 }))).toThrow('pass its ceiling $18.5');
    expect(loadWeekPlan(prereg(d, { runs_per_window: 1, cells: [cells[0], { ...big[1], spend_stop_usd: 14.5 }], shards, cap_usd: 60, reserve_usd: 0 })).weekRuns).toHaveLength(3);
    expect(() => loadWeekPlan(prereg(d, { runs_per_window: 1, cells: [cells[0], { ...big[1], spend_stop_usd: 19 }], shards, cap_usd: 60, reserve_usd: 0 }))).toThrow('pass its ceiling $18.5');
  });

  test.if(ok)('single_tickets: one fresh week-run per listed ticket; run_spend_stop_usd must be positive', () => {
    const d = makeTmp('week-plan-');
    window(join(d, 'w'));
    const cells = [{ id: 'cx-gstack', harness: 'codex', model: 'openai:gpt-6.2-sol', arm: 'gstack', runs: 1, lease_usd: 30 }];
    const one = (single: number[], extra: Record<string, unknown> = {}) => prereg(d, { runs_per_window: 1, cells, cap_usd: 60, reserve_usd: 0, run_spend_stop_usd: 25,
      windows: [{ id: 'win', dir: 'w', single_tickets: single }], shards: [{ name: 's1', week_runs: single.map((_, i) => 'cx-gstack/win/r' + (i + 1)) }], ...extra });
    const plan = loadWeekPlan(one([2, 1]));
    expect(plan.weekRuns.map((r) => [r.key, r.tickets])).toEqual([['cx-gstack/win/r1', [2]], ['cx-gstack/win/r2', [1]]]);
    expect(plan.prereg.run_spend_stop_usd).toBe(25);
    expect(() => loadWeekPlan(one([1, 1]))).toThrow('single_tickets must list distinct tickets');
    expect(() => loadWeekPlan(one([9]))).toThrow('single_tickets must list distinct tickets');
    expect(() => loadWeekPlan(one([1], { run_spend_stop_usd: 0 }))).toThrow('run_spend_stop_usd must be a positive number');
  });

  test('runSpend sums every week-run\'s usage log under the run folder, and skips the shards folder', () => {
    const d = makeTmp('week-spend-');
    for (const [r, usd] of [['cx/win/r1', 1.25], ['cx/win/r2', 2.5], ['shards/s1/x', 100]] as const) {
      mkdirSync(join(d, r, 'records'), { recursive: true });
      writeFileSync(join(d, r, 'records', 'proxy-usage.ndjson'), JSON.stringify({ actual_usd: usd }) + '\n' + JSON.stringify({ outcome: 'refused' }) + '\n');
    }
    expect(runSpend(d)).toBeCloseTo(3.75);
    expect(runSpend(join(d, 'missing'))).toBe(0);
  });

  test.if(ok)('first_tickets keeps each window\'s first N tickets', () => {
    const d = makeTmp('week-plan-');
    window(join(d, 'w'));
    const all = loadWeekPlan(prereg(d)).windows.win!.tickets.length;
    expect(all).toBeGreaterThan(1);
    expect(loadWeekPlan(prereg(d, { first_tickets: 1 })).windows.win!.tickets.map((t) => t.k)).toEqual([1]);
    expect(() => loadWeekPlan(prereg(d, { first_tickets: 0 }))).toThrow('first_tickets must be a positive integer');
  });
});

describe('week arms render', () => {
  test('every arm\'s setup script parses on both hosts, and clean arms check for contamination', () => {
    for (const h of ['claude-code', 'codex']) for (const arm of ['plain', 'plain-told', 'gstack', 'gbrain', 'both']) for (const k of [1, 2]) {
      const s = sh(['python3', join(REPO, 'scripts/frontier-harbor/week_arms.py'), 'setup', h, arm, String(k)]);
      expect(s.code).toBe(0);
      expect(sh(['bash', '-n'], undefined, s.out).code).toBe(0);
      expect(s.out).toContain('week-setup: arm=' + arm + ' ticket=' + k + ' ok=1');
      if (arm.startsWith('plain')) expect(s.out).toContain('fail 3 contaminated');
      expect(s.out).toContain('mkdir -p "$CLAUDE_CONFIG_DIR" "$CODEX_HOME" || fail 6 homes');
    }
  });

  test('QM: plain arm only, a qm state folder and thread, and its setup makes no Claude Code or Codex home', () => {
    const s = sh(['python3', join(REPO, 'scripts/frontier-harbor/week_arms.py'), 'setup', 'qm', 'plain', '2']);
    expect(s.code).toBe(0);
    expect(sh(['bash', '-n'], undefined, s.out).code).toBe(0);
    expect(s.out).toContain('fail 3 contaminated');
    expect(s.out).not.toContain('fail 6 homes');
    const py = (code: string) => sh(['python3', '-c', 'import sys; sys.path.insert(0, sys.argv[1]); ' + code, join(REPO, 'scripts/frontier-harbor')]);
    const base = "import week_arms as w; b = {'ticket': 1, 'repo': '/work/r', 'origin': 'https://x', 'week_start': '2026-12-01T00:00:00Z'}; ";
    expect(py(base + "w.resolve('qm', {**b, 'arm': 'gstack', 'qm': {'state': '/s', 'thread': 't'}})").out).toContain('QM runs as shipped');
    expect(py(base + "w.resolve('qm', {**b, 'arm': 'plain'})").out).toContain('a QM week ticket needs qm');
    expect(py(base + "print(w.resolve('qm', {**b, 'arm': 'plain', 'qm': {'state': '/s', 'thread': 't'}})['qm'])").out).toContain("'thread': 't'");
  });
});

describe('QM week restart', () => {
  test('a taken QM port or a container left from an earlier ticket is a harness error; secrets are made once, 0600', () => {
    const py = (code: string) => sh(['python3', '-c', 'import sys, json; sys.path.insert(0, sys.argv[1]); import qm_harbor as q; ' + code, join(REPO, 'scripts/frontier-harbor')]);
    expect(JSON.parse(py("print(json.dumps(q.week_busy('', [])))").out)).toEqual([]);
    expect(JSON.parse(py("print(json.dumps(q.week_busy('busy 58081\\nnoise\\n', ['abc123'])))").out))
      .toEqual(['port 58081 is already in use in the task container', 'container abc123 of this week-run is still there from an earlier ticket']);
    expect(py('print(q.week_ports_command())').out).toContain('/dev/tcp/127.0.0.1/$p');
    expect(py("print(q.week_sandbox_scope('31ebf0f2-518a-8595-a829-380d43075a9b\\n', 0), q.week_sandbox_scope('', 3), q.week_sandbox_scope('not-a-uuid', 0))").out.trim())
      .toBe('personal:31ebf0f2-518a-8595-a829-380d43075a9b personal:U1 personal:U1');
    const d = makeTmp('week-qm-state-');
    const a = JSON.parse(py("print(json.dumps(q.week_secrets(sys.argv[2])))".replace('sys.argv[2]', JSON.stringify(d))).out);
    expect(Object.keys(a).sort()).toEqual(['connector_secret_key', 'core_signing_secret', 'pg_password']);
    expect(statSync(join(d, 'secrets.json')).mode & 0o777).toBe(0o600);
    expect(JSON.parse(py("print(json.dumps(q.week_secrets(" + JSON.stringify(d) + ")))").out)).toEqual(a);
    sh(['chmod', '644', join(d, 'secrets.json')]);
    expect(py('q.week_secrets(' + JSON.stringify(d) + ')').out).toContain('must stay 0600');
  });

  test('the week shim answers QM main\'s container-state inspect as JSON with the task container\'s real CapDrop, and passes the rest on', () => {
    const d = makeTmp('week-qm-shim-');
    for (const x of ['state/known', 'state/running', 'bin']) mkdirSync(join(d, x), { recursive: true });
    writeFileSync(join(d, 'state/known/sbx'), '');
    writeFileSync(join(d, 'state/running/sbx'), '');
    writeFileSync(join(d, 'bin/docker'), readFileSync(join(REPO, 'scripts/frontier-harbor/qm-docker-shim-week.sh')), { mode: 0o755 });
    writeFileSync(join(d, 'bin/docker-base'), '#!/bin/sh\necho "base $*"\n', { mode: 0o755 });
    const run = (...a: string[]) => Bun.spawnSync([join(d, 'bin/docker'), ...a], { env: { PATH: '/usr/bin:/bin', HE_QM_SHIM_STATE: join(d, 'state') } }).stdout.toString().trim();
    const fmt = '[{{json .State.Running}},{{json .Image}},{{json .HostConfig.CapDrop}}]';
    expect(JSON.parse(run('inspect', '-f', fmt, 'sbx'))).toEqual([true, 'sha256:harbor-task-container', null]);
    writeFileSync(join(d, 'state/task-capdrop.json'), '["CAP_NET_RAW"]\n');
    expect(JSON.parse(run('inspect', '-f', fmt, 'sbx'))).toEqual([true, 'sha256:harbor-task-container', ['CAP_NET_RAW']]);
    expect(run('port', 'sbx', '8080/tcp')).toBe('base port sbx 8080/tcp');
    expect(readFileSync(join(d, 'state/calls.log'), 'utf8')).toContain('inspect -f ' + fmt + ' sbx');
  });

  test('fake upstream --fake-run: each ticket in one long conversation gets its tool call; a fresh session is unchanged', async () => {
    const tools = [{ name: 'execute', input_schema: { type: 'object' } }];
    const user = (k: number) => ({ role: 'user', content: 'Ticket ' + k + '\nFAKE-RUN-B64:' + btoa('echo t' + k) });
    const toolRound = [{ role: 'assistant', content: [{ type: 'tool_use', id: 'a', name: 'execute', input: {} }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: 'ok' }] }, { role: 'assistant', content: 'ok' }];
    const t2 = { model: 'm', tools, messages: [user(1), ...toolRound, user(2)] };
    expect(sinceLastMarker(t2).messages).toEqual([user(2)]);
    const called = await (reply('/v1/messages', t2, 1, { toolCall: true, fakeRun: 'echo t2' })).json() as { content: Array<{ type: string; input: { command: string } }> };
    expect(called.content[0]!.type).toBe('tool_use');
    expect(called.content[0]!.input.command).toBe('echo t2');
    const after = await (reply('/v1/messages', { ...t2, messages: [...t2.messages, ...toolRound.slice(0, 2)] }, 2, { toolCall: true, fakeRun: 'echo t2' })).json() as { content: Array<{ type: string }> };
    expect(after.content[0]!.type).toBe('text');
    const fresh = { model: 'm', tools, messages: [user(1), ...toolRound.slice(0, 2)] };
    expect(sinceLastMarker(fresh)).toEqual(fresh);
  });
});
