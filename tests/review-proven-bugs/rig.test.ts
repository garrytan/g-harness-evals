import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { diffPositionLine, normalise, parseFindings, quoteLines, readLines, resolvePath, type HeadView, type ParseOutcome, type RawFinding } from '../../scripts/review-proven-bugs/rig/findings.ts';
import { isRigFailure, RIG_FAILURE_STATES, routeLeaseStop, routeStops, terminalState } from '../../scripts/review-proven-bugs/rig/gaps.ts';
import { ARMS, armSpec, BODY_TEMPLATE, promptRecord, promptText, sha256, SUFFIX, SUFFIX_SHA256, TOLD_LINE, TOLD_SHA256, toldPrefix } from '../../scripts/review-proven-bugs/rig/prompt.ts';
import { audit, claudeSkillOpen, codexChildren, codexSkillOpen, imageRefusal, meter, shippedConfig } from '../../scripts/review-proven-bugs/rig/session.ts';
import { armReservationHeadroom, CODEX_REVIEW_CONCURRENCY, CODEX_REVIEW_HEADROOM_USD, imageFor, reviewSmokeLeaseUsd, slotModels } from '../../scripts/review-proven-bugs/rig/smoke.ts';

const block = (v: unknown) => 'Done.\n\n\`\`\`json\n' + JSON.stringify(v) + '\n\`\`\`\n';
const item = (o: Record<string, unknown> = {}) => ({ file: 'src/a.ts', lines: '3-4', quote: 'const x = 1;', blocking: 'yes', claim: 'x is wrong', ...o });

describe('parseFindings', () => {
  test('reads the last json block, an empty list is a real zero', () => {
    expect(parseFindings(block([{ file: 'x', claim: 'old', blocking: 'no' }]) + block([]))).toEqual({ kind: 'findings', findings: [] });
  });
  test('no block is missing, a broken block is malformed', () => {
    expect(parseFindings('no findings here').kind).toBe('missing');
    expect(parseFindings('\`\`\`json\n[{\n\`\`\`').kind).toBe('malformed');
    expect(parseFindings(block({ file: 'x' })).kind).toBe('malformed');
    expect(parseFindings(block([item({ claim: '' })])).kind).toBe('malformed');
    expect(parseFindings(block([item({ blocking: 'maybe' })])).kind).toBe('malformed');
    expect(parseFindings(block([item({ lines: 'near the top' })])).kind).toBe('malformed');
  });
  test('lenient where the meaning is plain', () => {
    const r = parseFindings(block([item(), item({ blocking: false, lines: 7 }), item({ blocking: 'Y', lines: [9, 5] }), item({ lines: undefined, start_line: 2, end_line: 6 })]));
    if (r.kind !== 'findings') throw new Error(r.kind);
    expect(r.findings.map((f) => [f.start, f.end, f.blocking])).toEqual([[3, 4, true], [7, 7, false], [5, 9, true], [2, 6, true]]);
  });
  test('line range shapes', () => {
    expect(readLines({ lines: 'L12-L20' })).toEqual({ start: 12, end: 20 });
    expect(readLines({ lines: { start: 4 } })).toEqual({ start: 4, end: 4 });
    expect(readLines({})).toEqual({ start: null, end: null });
    expect(readLines({ lines: 0 })).toBeUndefined();
  });
});

describe('normalise', () => {
  const text = ['import a', 'const x = 1;', 'const y = 2;', 'function f() {', '  return x + y;', '}', ''].join('\n');
  const diff = ['diff --git a/src/a.ts b/src/a.ts', '--- a/src/a.ts', '+++ b/src/a.ts', '@@ -1,4 +1,5 @@', ' import a', '-const x = 0;', '+const x = 1;', ' const y = 2;', '+function f() {', ''].join('\n');
  const view: HeadView = { files: ['src/a.ts', 'lib/b.ts', 'lib/x/b.ts'], read: (p) => (p === 'src/a.ts' ? text : null), diff: (p) => (p === 'src/a.ts' ? diff : null) };
  const raw = (o: Partial<RawFinding>): RawFinding => ({ file: 'src/a.ts', start: null, end: null, quote: null, blocking: true, claim: 'c', ...o });

  test('paths', () => {
    expect(resolvePath('/workspace/src/a.ts', view.files)).toBe('src/a.ts');
    expect(resolvePath('./src/a.ts:12', view.files)).toBe('src/a.ts');
    expect(resolvePath('b/src/a.ts', view.files)).toBe('src/a.ts');
    expect(resolvePath('a.ts', view.files)).toBe('src/a.ts');
    expect(resolvePath('b.ts', view.files)).toBeNull();
  });
  test('quote lines collapse whitespace', () => {
    expect(quoteLines(text, '  return   x + y;')).toEqual([5]);
    expect(quoteLines(text, 'x')).toEqual([]);
  });
  test('diff positions count from the first hunk and skip removed lines', () => {
    expect(diffPositionLine(diff, 1)).toBe(1);
    expect(diffPositionLine(diff, 2)).toBeNull();
    expect(diffPositionLine(diff, 3)).toBe(2);
    expect(diffPositionLine(diff, 5)).toBe(4);
    expect(diffPositionLine(diff, 40)).toBeNull();
  });
  test('anchors', () => {
    expect(normalise(raw({ start: 2, end: 2, quote: 'const x = 1;' }), view).anchor).toBe('lines');
    const q = normalise(raw({ start: 40, end: 41, quote: 'return x + y' }), view);
    expect([q.anchor, q.head_start, q.head_end]).toEqual(['quote', 5, 6]);
    const d = normalise(raw({ start: 30, end: 30 }), view);
    expect(d.anchor).toBe('file_only');
    expect(normalise(raw({ start: 3, end: 5, quote: 'return x + y' }), { ...view, read: () => text.split('\n').slice(0, 2).join('\n') }).anchor).toBe('diff_position');
    expect(normalise(raw({}), view).anchor).toBe('file_only');
    expect(normalise(raw({ file: 'nope.ts' }), view).anchor).toBe('unanchored');
  });
});

describe('terminalState', () => {
  const ok: ParseOutcome = { kind: 'findings', findings: [] };
  test('one state per session', () => {
    expect(terminalState({ exit_code: 0, parse: ok, own_route_stops: [] }).state).toBe('ok');
    expect(terminalState({ exit_code: 0, parse: { kind: 'missing' }, own_route_stops: [] }).state).toBe('unparseable');
    expect(terminalState({ exit_code: 0, parse: null, own_route_stops: [] }).state).toBe('unparseable');
    expect(terminalState({ exit_code: 124, parse: null, own_route_stops: [] }).state).toBe('timeout');
    expect(terminalState({ exit_code: 2, parse: null, own_route_stops: [] }).state).toBe('harness_error');
    expect(terminalState({ exit_code: 0, parse: ok, own_route_stops: [], harness_error: 'port busy' }).state).toBe('harness_error');
    expect(terminalState({ exit_code: 3, parse: null, own_route_stops: ['refusal'] }).state).toBe('safety_stop');
    expect(terminalState({ exit_code: 0, parse: ok, own_route_stops: ['refusal'] }).state).toBe('ok');
    expect(terminalState({ exit_code: 3, parse: null, own_route_stops: [] }).state).toBe('failed');
    expect(RIG_FAILURE_STATES).toEqual(['rig_budget_stop', 'rig_pin_mismatch']);
    expect(isRigFailure('rig_budget_stop')).toBe(true);
    expect(isRigFailure('rig_pin_mismatch')).toBe(true);
    expect(isRigFailure('failed')).toBe(false);
    expect(isRigFailure('timeout')).toBe(false);
  });
  test('only the session route stops count', () => {
    const lines = [{ key: 'k', provider: 'openai', safety_stop: 'refusal' }, { key: 'k', provider: 'anthropic', error_code: 'cyber_policy' }, { key: 'j', provider: 'anthropic', safety_stop: 'x' }];
    expect(routeStops(lines, 'k', 'anthropic')).toEqual(['error_code:cyber_policy']);
  });
  test('recovered subagent cyber_policy followed by terminal HTTP 402 proxy lease stop classifies as failed, not safety_stop', () => {
    const lines = [
      { key: 'k', provider: 'openai', outcome: 'forwarded', status: 200 },
      { key: 'k', provider: 'openai', outcome: 'forwarded', status: 400, safety_stop: 'error:cyber_policy' },
      { key: 'k', provider: 'openai', outcome: 'forwarded', status: 200 },
      { key: 'k', provider: 'openai', outcome: 'refused', status: 402, reason: 'reserving $4.5900 would take this run to $52.6100, over its $48.50 budget' },
      // An already-in-flight parallel subagent settling 200 after the 402 refusal must not erase the lease stop.
      { key: 'k', provider: 'openai', outcome: 'forwarded', status: 200 },
    ];
    expect(routeStops(lines, 'k', 'openai')).toEqual([]);
    const leaseStop = routeLeaseStop(lines, 'k', 'openai');
    expect(leaseStop).toContain('proxy lease stop (HTTP 402)');
    expect(leaseStop).toContain('over its $48.50 budget');
    for (const exit_code of [3, 2, 0]) {
      const res = terminalState({ exit_code, parse: null, own_route_stops: routeStops(lines, 'k', 'openai'), own_route_lease_stop: leaseStop });
      expect(res.state).toBe('failed');
      expect(res.detail).toContain('HTTP 402');
    }
    // Direct call with both signals still prioritizes the terminal HTTP 402 lease stop unless findings parsed or harness_error set.
    expect(terminalState({ exit_code: 3, parse: null, own_route_stops: ['error:cyber_policy'], own_route_lease_stop: leaseStop }).state).toBe('failed');
    expect(terminalState({ exit_code: 0, parse: ok, own_route_stops: ['error:cyber_policy'], own_route_lease_stop: leaseStop }).state).toBe('ok');
    expect(terminalState({ exit_code: 2, parse: null, own_route_stops: ['error:cyber_policy'], own_route_lease_stop: leaseStop, harness_error: 'wrapper failed' }).state).toBe('harness_error');
  });
  test('earlier transient HTTP 402 followed by terminal cyber_policy still classifies as safety_stop, and second-route 402 is ignored', () => {
    const recovered402ThenSafety = [
      { key: 'k', provider: 'openai', outcome: 'refused', status: 402, reason: 'transient concurrent spike' },
      { key: 'k', provider: 'openai', outcome: 'forwarded', status: 200 },
      { key: 'k', provider: 'openai', outcome: 'forwarded', status: 400, safety_stop: 'error:cyber_policy' },
    ];
    expect(routeLeaseStop(recovered402ThenSafety, 'k', 'openai')).toBeNull();
    expect(routeStops(recovered402ThenSafety, 'k', 'openai')).toEqual(['error:cyber_policy']);
    expect(terminalState({ exit_code: 2, parse: null, own_route_stops: routeStops(recovered402ThenSafety, 'k', 'openai'), own_route_lease_stop: routeLeaseStop(recovered402ThenSafety, 'k', 'openai') }).state).toBe('safety_stop');

    const secondRoute402 = [
      { key: 'k', provider: 'openai', outcome: 'forwarded', status: 400, safety_stop: 'error:cyber_policy' },
      { key: 'k', provider: 'anthropic', outcome: 'refused', status: 402, reason: 'second route refused' },
    ];
    expect(routeLeaseStop(secondRoute402, 'k', 'openai')).toBeNull();
    expect(routeStops(secondRoute402, 'k', 'openai')).toEqual(['error:cyber_policy']);
  });
});

describe('review smoke lease sizing', () => {
  test('multi-subagent Codex review arms reserve at least 6 concurrent subagents and >= $25 headroom', () => {
    const h2Inst = armReservationHeadroom(armSpec('H2-installed'));
    const h2Told = armReservationHeadroom(armSpec('H2-told'));
    const h2Plain = armReservationHeadroom(armSpec('H2-plain'));
    expect(h2Inst.concurrent).toBe(CODEX_REVIEW_CONCURRENCY);
    expect(h2Inst.headroomUsd).toBeGreaterThanOrEqual(CODEX_REVIEW_HEADROOM_USD);
    expect(h2Told.concurrent).toBeGreaterThanOrEqual(CODEX_REVIEW_CONCURRENCY);
    expect(h2Told.headroomUsd).toBeGreaterThanOrEqual(CODEX_REVIEW_HEADROOM_USD);
    expect(h2Plain.concurrent).toBe(2);

    const singleCodex = reviewSmokeLeaseUsd([armSpec('H2-told')], 5);
    expect(singleCodex.headroomUsd).toBe(40);
    expect(singleCodex.leaseUsd).toBe(45);
    expect(reviewSmokeLeaseUsd([armSpec('H2-installed')], 3).leaseUsd).toBe(33);
    expect(reviewSmokeLeaseUsd([armSpec('H2-plain')], 1).leaseUsd).toBe(11);
  });
});

describe('prompt', () => {
  test('pinned parts', () => {
    expect(sha256(SUFFIX + '\n')).toBe(SUFFIX_SHA256);
    expect(sha256(TOLD_LINE + '\n')).toBe(TOLD_SHA256);
    expect(TOLD_LINE.startsWith('/review')).toBe(true);
    expect(BODY_TEMPLATE).toContain('{pr}');
  });
  test('arms differ only by the told prefix', () => {
    const pr = '# Fix retry\n\nRetries now back off.';
    const plain = promptText('codex', 'plain', 'main', pr);
    expect(promptText('codex', 'installed', 'main', pr)).toBe(plain);
    const told = promptText('codex', 'told', 'main', pr);
    expect(told).toBe(toldPrefix('codex') + ' ' + plain);
    expect(toldPrefix('claude-code')).toBe(TOLD_LINE);
    expect(toldPrefix('codex')).toBe('$review' + TOLD_LINE.slice('/review'.length));
    expect(toldPrefix('qm')).toBe('Use the gstack-review skill to review this pull request.');
    expect(plain.endsWith(SUFFIX + '\n')).toBe(true);
    expect(promptRecord('codex', 'told', told).prefix).toBe(toldPrefix('codex'));
    expect(() => promptText('codex', 'plain', 'main; rm -rf /', pr)).toThrow();
  });
  test('eleven arms', () => {
    expect(ARMS.map((a) => a.id)).toEqual(['H1-plain', 'H1-installed', 'H1-told', 'H2-plain', 'H2-installed', 'H2-told', 'H3-plain', 'H3-installed', 'H3-told', 'H4-plain', 'H4-told']);
    expect(imageFor(armSpec('H1-plain'))).toBe('harness-eval/claude-code:rpb-none');
    expect(imageFor(armSpec('H2-told'))).toBe('harness-eval/codex:rpb-72eb8c3b');
    expect(slotModels(armSpec('H2-told'))).toContain('anthropic:claude-opus-5-5');
    expect(slotModels(armSpec('H4-plain'))[0]).toBe('openrouter:particle-ai/particle-1');
    expect(slotModels(armSpec('H2-plain'))).toEqual(slotModels(armSpec('H2-told')));
    expect(slotModels(armSpec('H2-plain'))).toContain('openai:gpt-6-astra');
  });
});

describe('session checks', () => {
  test('repo-shipped config is refused', () => {
    const repo = mkdtempSync(join(tmpdir(), 'rpb-'));
    expect(shippedConfig(repo)).toEqual([]);
    mkdirSync(join(repo, '.claude', 'commands'), { recursive: true });
    writeFileSync(join(repo, '.claude', 'commands', 'review.md'), 'x');
    writeFileSync(join(repo, '.claude', 'settings.json'), '{"hooks":{}}');
    writeFileSync(join(repo, '.mcp.json'), '{}');
    expect(shippedConfig(repo).sort()).toEqual(['.claude/commands/review.md', '.claude/settings.json (hooks or MCP)', '.mcp.json']);
  });
  test('images must match the arm', () => {
    const sha = '72eb8c3bb551ef44829173d2a48682c998e66b4e';
    expect(imageRefusal({ overlay: 'codex', commit: 'none' } as any, armSpec('H2-plain'))).toBeNull();
    expect(imageRefusal({ overlay: 'codex', commit: sha } as any, armSpec('H2-plain'))).toContain('GSTACK_COMMIT=none');
    expect(imageRefusal({ overlay: 'codex', commit: 'none' } as any, armSpec('H2-told'))).toContain('40-character');
    expect(imageRefusal({ overlay: 'codex', commit: 'a'.repeat(40) } as any, armSpec('H2-told'))).toContain('frozen gstack pin');
    expect(imageRefusal({ overlay: 'codex', commit: sha } as any, armSpec('H2-told'))).toBeNull();
    expect(imageRefusal({ overlay: 'claude-code', commit: sha } as any, armSpec('H2-told'))).toContain('overlay');
  });
  test('audit', () => {
    expect(audit(armSpec('H1-plain'), ['ls src'], { gstack_absent: true }).verdict).toBe('clean');
    expect(audit(armSpec('H1-plain'), ['cat ~/.claude/skills/gstack-review/SKILL.md'], { gstack_absent: true }).verdict).toBe('contaminated');
    expect(audit(armSpec('H1-plain'), [], { gstack_absent: false }).verdict).toBe('contaminated');
    expect(audit(armSpec('H1-plain'), [], null).verdict).toBe('unobservable');
    expect(audit(armSpec('H1-told'), ['/opt/gstack/bin/x'], null).verdict).toBe('not-applicable');
  });
  test('meter per route', () => {
    const lines = [
      { key: 'k', provider: 'anthropic', model: 'm', outcome: 'forwarded', actual_usd: 0.5, input_tokens: 10, output_tokens: 2 },
      { key: 'k', provider: 'anthropic', model: 'm', outcome: 'refused' },
      { key: 'k', provider: 'openai', model: 'o', outcome: 'forwarded', usage_unknown: true },
      { key: 'other', provider: 'openai', model: 'o', outcome: 'forwarded', actual_usd: 9 },
    ];
    const c = meter(lines, 'k');
    expect(c.by_route.anthropic).toMatchObject({ requests: 1, refused: 1, usd: 0.5, input_tokens: 10 });
    expect(c.by_route.openai).toMatchObject({ requests: 1, unknown: 1, usd: null });
    expect(c.usd).toBeNull();
    expect(meter(lines.slice(0, 2), 'k').usd).toBe(0.5);
    const mixed = meter([lines[0]!, { key: 'k', provider: 'anthropic', model: 'm', outcome: 'forwarded', usage_unknown: true }], 'k');
    expect(mixed.by_route.anthropic).toMatchObject({ requests: 2, unknown: 1, usd: null });
    expect(mixed.usd).toBeNull();
    expect(meter([lines[0]!, { key: 'k', provider: 'anthropic', model: 'm', outcome: 'forwarded', charged_reservation: true, actual_usd: 0.25 }], 'k').usd).toBe(0.75);
  });
  test('codex skill open from the rollout', () => {
    const trial = mkdtempSync(join(tmpdir(), 'rpb-'));
    const dir = join(trial, 'state', 'codex', 'sessions', '2026', '11', '29');
    mkdirSync(dir, { recursive: true });
    const lines = [
      { type: 'session_meta', payload: {} },
      { type: 'response_item', payload: { type: 'function_call', call_id: 'c1', arguments: JSON.stringify({ cmd: 'gstack-skill-start --skill review' }) } },
      { type: 'response_item', payload: { type: 'function_call_output', call_id: 'c1', output: 'SKILL_START_PROTO: v1' } },
    ];
    writeFileSync(join(dir, 'rollout-1.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    expect(codexSkillOpen(trial)).toMatchObject({ opened: true, how: 'review skill preamble: gstack-skill-start --skill review' });
    writeFileSync(join(dir, 'rollout-1.jsonl'), JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<skill>\n# Pre-Landing PR Review\n</skill>' }] } }) + '\n');
    expect(codexSkillOpen(trial).how).toBe('skill body in the turn input ($review)');
  });
  test('claude code skill open without a Skill call', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rpb-'));
    const f = join(dir, 'run.claude.jsonl');
    const init = { type: 'system', subtype: 'init', slash_commands: ['review', 'ship'] };
    const read = { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'sed -n 1,200p ~/.claude/skills/gstack/review/sections/review-army.md' } }] } };
    writeFileSync(f, JSON.stringify(init) + '\n');
    expect(claudeSkillOpen(armSpec('H1-told'), f).how).toBe('slash command /review, listed in the init record');
    expect(claudeSkillOpen(armSpec('H1-installed'), f).opened).toBe(false);
    writeFileSync(f, JSON.stringify({ ...init, slash_commands: [] }) + '\n' + JSON.stringify(read) + '\n');
    expect(claudeSkillOpen(armSpec('H1-told'), f).how).toBe('Bash of a review skill file');
    expect(claudeSkillOpen(armSpec('H1-installed'), f).opened).toBe(true);
  });
  test('codex subagents read from their own rollouts', () => {
    const trial = mkdtempSync(join(tmpdir(), 'rpb-'));
    const dir = join(trial, 'state', 'codex', 'sessions', '2026', '11', '30');
    mkdirSync(dir, { recursive: true });
    const child = [
      { type: 'session_meta', payload: { id: 'c', parent_thread_id: 'p' } },
      { type: 'event_msg', payload: { type: 'thread_settings_applied', thread_settings: { model: 'gpt-6.2-sol' } } },
      { type: 'response_item', payload: { type: 'agent_message', recipient: '/root/testing', content: [{ type: 'input_text', text: 'Task name: /root/testing' }, { type: 'encrypted', data: 'gAAAA' }] } },
      { type: 'response_item', payload: { type: 'custom_tool_call', input: 'tools.exec_command({cmd:"cat /harness-state/codex/skills/gstack/review/specialists/testing.md"})' } },
      { type: 'event_msg', payload: { type: 'task_complete', last_agent_message: 'NO FINDINGS' } },
    ];
    writeFileSync(join(dir, 'rollout-2.jsonl'), child.map((l) => JSON.stringify(l)).join('\n') + '\n');
    writeFileSync(join(dir, 'rollout-1.jsonl'), JSON.stringify({ type: 'session_meta', payload: { id: 'p' } }) + '\n');
    const [c] = codexChildren(trial);
    expect(codexChildren(trial)).toHaveLength(1);
    expect([c!.task, c!.returned, c!.model]).toEqual(['testing', true, 'gpt-6.2-sol']);
    expect(c!.prompt).toContain('review/specialists/testing.md');
  });
});
