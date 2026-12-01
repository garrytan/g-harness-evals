// review-proven-bugs told-arm exposure gate, method correction 2026-11-30: "followed" means the session's first step after
// the open matched the edition's first-step marker (rig/first-step.ts), recorded apart from opened. Keyless. The QM cases
// copy the first commands of Stage-0's two H3-told sessions (llama-swap#1223, autoclip#236), both 2/2 under this rule;
// when the Stage-0 traces are on this machine (the org drive handoff), the test also reads them.
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { firstStep, firstStepBoth, REVIEW_FIRST_STEP_MARKER, REVIEW_FIRST_STEP_MARKER_STRICT, REVIEW_FIRST_STEP_MARKER_WIDENED, widenedMarker } from '../../scripts/review-proven-bugs/rig/first-step.ts';
import { armSpec } from '../../scripts/review-proven-bugs/rig/prompt.ts';
import { exposure } from '../../scripts/review-proven-bugs/rig/qm-exposure.ts';
import { claudeFirstStep, codexFirstStep, execCommands, exposure as sessionExposure, GSTACK_REF, READER_MAP } from '../../scripts/review-proven-bugs/rig/session.ts';
import { loadReaderMap } from '../../scripts/review-bugs/exposure.ts';

const STAGE0 = '<private drive>/handoffs/harn-203-qm-stage0';
const LLAMA = 'git diff main...HEAD --stat; git diff main...HEAD -- internal/ ui/ | head -400';
const AUTOCLIP = 'git log --oneline main..HEAD | head; git diff main...HEAD --stat | tail -40';

let seq = 0;
const call = (id: string, tool: string, args: Record<string, unknown>) => ({ seq: seq++, type: 'tool_call', payload: { callId: id, tool, wire: { argumentsJson: JSON.stringify(args) } } });
const result = (id: string, text: string) => ({ seq: seq++, type: 'tool_result', payload: { callId: id, result: text } });
const qmTrace = (...commands: string[]) => ({ entries: [call('s', 'skills', { action: 'read', name: 'gstack-review' }), result('s', '# Review'), ...commands.flatMap((c, i) => [call('e' + i, 'execute', { command: c }), result('e' + i, 'ok\n[exit 0]')])] });
const qm = (t: unknown) => exposure({ session: t, requests: [], prompt: 'x', skillMd: null });

describe('firstStep', () => {
  test('the marker is the QM edition one and does not need the literal diff-base.sh', () => {
    expect(REVIEW_FIRST_STEP_MARKER).toBe('diff-base\\.sh|\\bgit\\s+(diff|merge-base)\\b');
    for (const c of ['sh skills/gstack-review/scripts/diff-base.sh main', 'git diff main...HEAD --stat', 'git merge-base HEAD main', LLAMA, AUTOCLIP]) expect(firstStep([c], REVIEW_FIRST_STEP_MARKER).first_step_matched).toBe(true);
    expect(firstStep(['ls -la', 'git diff main...HEAD'], REVIEW_FIRST_STEP_MARKER)).toEqual({ first_step: 'ls -la', first_step_matched: false });
    expect(firstStep([], REVIEW_FIRST_STEP_MARKER)).toEqual({ first_step: null, first_step_matched: false });
  });
  test('skill machinery is skipped unless it is the step itself', () => {
    const pre = '~/.claude/skills/gstack/bin/gstack-skill-start --skill review';
    expect(firstStep([pre, 'git diff origin/main...HEAD'], REVIEW_FIRST_STEP_MARKER, GSTACK_REF).first_step_matched).toBe(true);
    expect(firstStep([pre, 'cat README.md'], REVIEW_FIRST_STEP_MARKER, GSTACK_REF).first_step).toBe('cat README.md');
  });
});

describe('QM (H3-told, Stage-0 first commands)', () => {
  test('both sessions opened and their first step matched; the fields are separate', () => {
    for (const c of [LLAMA, AUTOCLIP]) expect(qm(qmTrace(c, 'cat x'))).toMatchObject({ skill_opened: true, first_step_matched: true, first_step: c });
    expect(qm(qmTrace('ls', LLAMA))).toMatchObject({ skill_opened: true, first_step_matched: false, first_step: 'ls' });
    expect(qm({ entries: [call('e', 'execute', { command: LLAMA }), result('e', 'ok')] })).toMatchObject({ skill_opened: false, first_step_matched: false, first_step: null });
  });
  test.skipIf(!existsSync(STAGE0))('the real Stage-0 H3-told traces score 2/2, and H3-installed did not open', () => {
    const read = (d: string) => qm(JSON.parse(readFileSync(join(STAGE0, d, 'trace.json'), 'utf8')));
    for (const d of ['H3-told_mostlygeek_llama-swap_1223_a2796fb03062', 'H3-told_zhouxiaoka_autoclip_236_fcebac364af8']) expect(read(d)).toMatchObject({ skill_opened: true, first_step_matched: true });
    expect(read('H3-installed_zhouxiaoka_autoclip_236_fcebac364af8')).toMatchObject({ skill_opened: false, first_step_matched: false });
  });
});

describe('Claude Code and Codex', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'rpb-step-'));
  test('Claude Code: the first Bash after the open, past gstack\'s preamble', () => {
    const f = join(tmp, 'run.claude.jsonl');
    const bash = (command: string) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't', name: 'Bash', input: { command } }] } });
    writeFileSync(f, [JSON.stringify({ type: 'system', subtype: 'init' }), bash('ls'), bash('~/.claude/skills/gstack/bin/gstack-skill-start --skill review'), bash('git diff origin/main...HEAD --stat')].join('\n') + '\n');
    expect(claudeFirstStep(f, 'run.claude.jsonl line 3').first_step_matched).toBe(true);
    expect(claudeFirstStep(f, 'run.claude.jsonl line 1')).toEqual({ first_step: 'ls', first_step_matched: false });
  });
  test('Codex: the first shell call of the main thread after the open', () => {
    const d = join(tmp, 'trial', 'state', 'codex', 'sessions', '2026');
    mkdirSync(d, { recursive: true });
    const fc = (cmd: string) => JSON.stringify({ type: 'response_item', payload: { type: 'function_call', name: 'exec_command', arguments: JSON.stringify({ cmd }) } });
    writeFileSync(join(d, 'rollout-1.jsonl'), [JSON.stringify({ type: 'session_meta', payload: {} }), fc('pwd'), fc('git merge-base HEAD main')].join('\n') + '\n');
    expect(codexFirstStep(join(tmp, 'trial'), 'rollout-1.jsonl line 3').first_step_matched).toBe(true);
    expect(codexFirstStep(join(tmp, 'trial'), null).first_step).toBe('pwd');
  });
  // The pilot's first H2-told session (2026-12-01, Codex 0.172.0): every shell command ran as code-mode JavaScript in an
  // exec custom_tool_call, which the reader missed, so first_step_matched read false for every Codex session.
  test('Codex 0.172.0 code mode: the cmd literals of exec calls, gstack preamble reads skipped', () => {
    const d = join(tmp, 'trial2', 'state', 'codex', 'sessions', '2026');
    mkdirSync(d, { recursive: true });
    const ex = (input: string) => JSON.stringify({ type: 'response_item', payload: { type: 'custom_tool_call', name: 'exec', call_id: 'c', input } });
    const preamble = 'text(await tools.exec_command({cmd:"cat /harness-state/.gstack/render/installs/codex-1/.agents/skills/gstack-review/sections/preamble.md"}))\n';
    const batch = "for (const r of await Promise.allSettled([\ntools.exec_command({cmd:`git status --short --branch\ngit diff main...HEAD --stat`}),\ntools.exec_command({cmd:'ls -a'})])) text(r)";
    expect(execCommands(batch)).toEqual(['git status --short --branch\ngit diff main...HEAD --stat', 'ls -a']);
    expect(execCommands('const p="/x";tools.exec_command({cmd:`cat ${p}/a.md`})')).toEqual(['cat /x/a.md']);
    expect(execCommands('tools.exec_command({cmd:`cat ${q}/a.md`})')).toEqual(['cat ${q}/a.md']);
    expect(execCommands('tools.exec_command({cmd: c})')).toEqual([]);
    const viaVar = 'const p="/harness-state/.gstack/render/installs/codex-1/.agents/skills/gstack-review";text(await tools.exec_command({cmd:`cat ${p}/sections/preamble.md`}))';
    writeFileSync(join(d, 'rollout-1.jsonl'), [JSON.stringify({ type: 'session_meta', payload: {} }), ex(preamble), ex(viaVar), ex(batch)].join('\n') + '\n');
    expect(codexFirstStep(join(tmp, 'trial2'), 'rollout-1.jsonl line 1')).toMatchObject({ first_step_matched: true });
    expect(codexFirstStep(join(tmp, 'trial2'), 'rollout-1.jsonl line 1').first_step).toContain('git diff main...HEAD');
    rmSync(tmp, { recursive: true, force: true });
  });
});

describe('widened marker (internal-task E1) and strict/widened parity across harnesses and plain arms', () => {
  test('base-branch detection commands match widened and stay false under strict', () => {
    expect(REVIEW_FIRST_STEP_MARKER_STRICT).toBe(REVIEW_FIRST_STEP_MARKER);
    expect(widenedMarker(REVIEW_FIRST_STEP_MARKER_STRICT)).toBe(REVIEW_FIRST_STEP_MARKER_WIDENED);
    expect(widenedMarker('custom\.sh')).toContain('custom\.sh|');
    for (const c of [
      'git remote get-url origin 2>/dev/null; echo "---"; git branch --show-current',
      'git branch --show-current && git fetch origin master --quiet',
      'git rev-parse --verify origin/main',
      'git fetch origin main --quiet',
    ]) {
      expect(firstStepBoth([c], REVIEW_FIRST_STEP_MARKER_STRICT, GSTACK_REF)).toMatchObject({
        first_step_matched: true,
        first_step_matched_strict: false,
        first_step_matched_widened: true,
      });
    }
    for (const c of ['git diff main...HEAD --stat', 'git merge-base main HEAD', 'sh diff-base.sh main']) {
      expect(firstStepBoth([c], REVIEW_FIRST_STEP_MARKER_STRICT, GSTACK_REF)).toMatchObject({
        first_step_matched: true,
        first_step_matched_strict: true,
        first_step_matched_widened: true,
      });
    }
    for (const c of ['cat README.md', 'curl -fsSL https://example.com/AGENTS.md', 'ls -la']) {
      expect(firstStepBoth([c], REVIEW_FIRST_STEP_MARKER_STRICT, GSTACK_REF)).toMatchObject({
        first_step_matched: false,
        first_step_matched_strict: false,
        first_step_matched_widened: false,
      });
    }
  });

  test('Claude Code exposure records strict and widened on both told and plain arms', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'rpb-wide-cc-'));
    const loaded = loadReaderMap(READER_MAP);
    if ('problem' in loaded) throw new Error(loaded.problem);
    const bash = (command: string) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command } }] } });
    const done = JSON.stringify({ type: 'result', subtype: 'success', result: 'ok' });
    const cost = { usd: 0.1, by_route: {} };

    // H4-told particle-1 shape: /review slash open, then base-branch detection before git diff
    const toldDir = join(tmp, 'told');
    mkdirSync(join(toldDir, 'logs'), { recursive: true });
    writeFileSync(join(toldDir, 'logs', 'run.claude.jsonl'), [
      JSON.stringify({ type: 'system', subtype: 'init', slash_commands: ['review'] }),
      bash('~/.claude/skills/gstack/bin/gstack-skill-start --skill review'),
      bash('git remote get-url origin 2>/dev/null; git branch --show-current'),
      done,
    ].join('\n') + '\n');
    expect(sessionExposure(armSpec('H4-told'), toldDir, loaded.map, cost)).toMatchObject({
      skill_opened: true,
      first_step_matched: true,
      first_step_matched_strict: false,
      first_step_matched_widened: true,
    });

    // H4-plain: no skill open, read from start with the same marker for specificity
    const plainDir = join(tmp, 'plain');
    mkdirSync(join(plainDir, 'logs'), { recursive: true });
    writeFileSync(join(plainDir, 'logs', 'run.claude.jsonl'), [
      JSON.stringify({ type: 'system', subtype: 'init', slash_commands: [] }),
      bash('git log --oneline main..HEAD && git diff main...HEAD --stat'),
      done,
    ].join('\n') + '\n');
    expect(sessionExposure(armSpec('H4-plain'), plainDir, loaded.map, cost)).toMatchObject({
      skill_opened: false,
      first_step_matched: true,
      first_step_matched_strict: true,
      first_step_matched_widened: true,
    });

    // H1-installed unopened: skill_opened false keeps first_step_matched false
    const instDir = join(tmp, 'installed');
    mkdirSync(join(instDir, 'logs'), { recursive: true });
    writeFileSync(join(instDir, 'logs', 'run.claude.jsonl'), [
      JSON.stringify({ type: 'system', subtype: 'init', slash_commands: ['review'] }),
      bash('git diff main...HEAD --stat'),
      done,
    ].join('\n') + '\n');
    expect(sessionExposure(armSpec('H1-installed'), instDir, loaded.map, cost)).toMatchObject({
      skill_opened: false,
      first_step_matched: false,
      first_step_matched_strict: false,
      first_step_matched_widened: false,
      first_step: null,
    });
    rmSync(tmp, { recursive: true, force: true });
  });

  test('Codex and QM exposure apply strict and widened identically including plain arms', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'rpb-wide-cx-'));
    const loaded = loadReaderMap(READER_MAP);
    if ('problem' in loaded) throw new Error(loaded.problem);
    const d = join(tmp, 'state', 'codex', 'sessions', '2026');
    mkdirSync(d, { recursive: true });
    mkdirSync(join(tmp, 'logs'), { recursive: true });
    const ex = (input: string) => JSON.stringify({ type: 'response_item', payload: { type: 'custom_tool_call', name: 'exec', call_id: 'c1', input } });
    writeFileSync(join(d, 'rollout-1.jsonl'), [
      JSON.stringify({ type: 'session_meta', payload: {} }),
      ex('tools.exec_command({cmd:"git remote -v && git branch --show-current"})'),
      JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete', last_agent_message: 'ok' } }),
    ].join('\n') + '\n');
    expect(sessionExposure(armSpec('H2-plain'), tmp, loaded.map, { usd: 0.1, by_route: {} })).toMatchObject({
      skill_opened: false,
      first_step_matched: true,
      first_step_matched_strict: false,
      first_step_matched_widened: true,
    });

    // QM told with base-branch detection and QM plain from start
    const qmTold = exposure({ session: qmTrace('git remote get-url origin && git fetch origin main'), requests: [], prompt: 'x', skillMd: null, arm: 'told' });
    expect(qmTold).toMatchObject({ skill_opened: true, first_step_matched: true, first_step_matched_strict: false, first_step_matched_widened: true });
    const qmPlain = exposure({ session: { entries: [call('ep', 'execute', { command: LLAMA }), result('ep', 'ok')] }, requests: [], prompt: 'x', skillMd: null, arm: 'plain' });
    expect(qmPlain).toMatchObject({ skill_opened: false, first_step_matched: true, first_step_matched_strict: true, first_step_matched_widened: true, first_step: LLAMA });
    rmSync(tmp, { recursive: true, force: true });
  });
});
