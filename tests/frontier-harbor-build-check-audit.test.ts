// build-check on the gstack cheap-model run: the audit counts build-check followed (gstack-checks ran, or
// gstack-skill-end or gstack-learnings-log named build-check) and records how far gstack-checks got (checks_outcome), read
// from gstack 1.104's own output strings (bin/gstack-checks and lib/checks.ts at e6dd5673). The captures are adapted from
// the told-check excerpts (sol-hermes-told torch-tensor-parallelism and sol-openclaw-told
// llm-inference-batching-scheduler, gstack 1.98, run gstack-cheap-told-check-2026-11): verify renamed build-check and the
// install path moved to /opt/gstack-bundle/gstack (delivery.py BUNDLE_DIR), as gstack 1.104's setup renders it; the learnings-log insight is a placeholder.
import { describe, expect, test } from 'bun:test';
import { buildCheckMeasures, checksOutcome, expandVars, loadGstackFingerprints, shellCommands, TOLD_LINES, type CaptureLine } from '../scripts/frontier-harbor/audit.ts';

const FP = loadGstackFingerprints();
type Call = { name: string; args: Record<string, unknown>; output: string };

function responsesCapture(instructions: string, task: string, calls: Call[]): CaptureLine[] {
  const input: object[] = [{ type: 'message', role: 'user', content: task }];
  const lines: CaptureLine[] = [];
  const push = () => lines.push({ seq: lines.length, route: '/v1/responses', body: { model: 'gpt-6.2-sol', instructions, input: [...input], tools: [{ type: 'function', name: 'terminal' }] } });
  push();
  calls.forEach((c, i) => {
    input.push({ type: 'function_call', call_id: 'call_' + i, name: c.name, arguments: JSON.stringify(c.args) }, { type: 'function_call_output', call_id: 'call_' + i, output: c.output });
    push();
  });
  return lines;
}
const measure = (harness: 'hermes' | 'openclaw', calls: Call[], instructions = '') => buildCheckMeasures(responsesCapture(instructions, TOLD_LINES[harness] + '\n\n<task instruction>', calls), FP, FP.hosts[harness]!, harness, 'openai:gpt-6.2-sol', TOLD_LINES[harness]!);

const HERMES = [
  { name: 'skill_view', args: { name: 'gstack-build-check' }, output: '{"success": true, "name": "gstack-build-check", "description": "Use for: run the checks, make the tests pass."}' },
  { name: 'terminal', args: { command: '/opt/gstack-bundle/gstack/bin/gstack-skill-start --skill build-check --model claude --brain-health', timeout: 180, workdir: '/app' }, output: '{"output": "SKILL_START_PROTO: 1\\nBRANCH: unknown\\nSESSION_KIND: spawned\\nSTATE_ROOT: /tmp/he-delivery/gstack-state durable=no"}' },
  { name: 'terminal', args: { command: '/opt/gstack-bundle/gstack/bin/gstack-checks status; /opt/gstack-bundle/gstack/bin/gstack-skill-end --skill build-check --outcome success --session-id 8089-1794268340-ce292dd1 --tel-start 1794268340 --used-browse no --error-message "" --failed-step ""', timeout: 180, workdir: '/app' }, output: '{"output": "gstack-checks: not inside a git repository\\nSKILL_END: recorded outcome=success duration_s=146", "exit_code": 0, "error": null}' },
];
const POLICY = 'gstack-checks: no pregate context, so tests cannot be selected: gstack-checks: policy source unavailable: origin/<base> is not a resolvable commit, or a pin file committed on it cannot be read, so the reviewed pin files cannot be read (origin/main is not a resolvable commit); fix: git fetch origin main --depth=1 (the working-tree copy is never used silently) (POLICY_SOURCE_UNAVAILABLE)';
const LEARN = '"/opt/gstack-bundle/gstack/bin/gstack-learnings-log" \'{"skill":"build-check","type":"operational","key":"static-shape-cost-model","insight":"<insight placeholder>","confidence":10,"source":"observed"}\'\nPYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s task_file/scripts -p \'test_*.py\' -v';
const OPENCLAW = [
  { name: 'read', args: { path: '/root/.openclaw/skills/gstack/SKILL.md' }, output: '---\nname: gstack\ndescription: Use to review a diff or PR, QA test a site, plan or review architecture, ship a PR.' },
  { name: 'read', args: { path: '/root/.openclaw/skills/gstack/skills/gstack-build-check/SKILL.md' }, output: '---\nname: build-check\ndescription: |\n  Use when coding: run the checks and tests /gstack-ship picks until green.' },
  { name: 'exec', args: { command: '[ -x "/opt/gstack-bundle/gstack/bin/gstack-skill-start" ]||echo "gstack: no install found (tried /opt/gstack-bundle/gstack)." >&2\n"/opt/gstack-bundle/gstack/bin/gstack-skill-start" --skill "build-check" --model "claude"', workdir: '/app' }, output: 'SKILL_START_PROTO: 1\nBRANCH: master\nSTATE_ROOT: /tmp/he-delivery/gstack-state durable=no' },
  { name: 'exec', args: { command: 'C="$GSTACK_ROOT/bin/gstack-checks"; "$C" detect; git status --short', workdir: '/app' }, output: POLICY },
  { name: 'exec', args: { command: LEARN, workdir: '/app' }, output: 'test_long_decode_is_not_mixed_with_short ... ok' },
];

describe('build-check on the told arm', () => {
  test('Hermes: gstack-checks and skill-end naming build-check count as followed; gstack-checks stopped outside a git repo', () => {
    const m = measure('hermes', HERMES);
    expect(m).toMatchObject({ opened: ['build-check'], followed: true, checks_outcome: 'not_git_repo', told_reached: true });
  });
  test('OpenClaw: build-check reached through the router; gstack-checks stopped at the pregate policy', () => {
    expect(measure('openclaw', OPENCLAW)).toMatchObject({ opened: ['build-check', 'gstack'], followed: true, checks_outcome: 'policy_unavailable', told_reached: true });
  });
  test('no gstack-checks run is none; a read of its source or the preamble alone is not followed', () => {
    const m = measure('hermes', [HERMES[0]!, HERMES[1]!, { name: 'read_file', args: { path: '/opt/gstack-bundle/gstack/bin/gstack-checks' }, output: '{"content": "1|#!/usr/bin/env -S bun\\n57| no pregate context, so tests cannot be selected"}' }]);
    expect(m).toMatchObject({ checks_outcome: 'none', followed: false });
  });
  test('a missing binary is not a run', () => {
    expect(measure('openclaw', [{ name: 'exec', args: { command: '/opt/gstack-bundle/gstack/bin/gstack-checks detect' }, output: 'sh: 1: /opt/gstack-bundle/gstack/bin/gstack-checks: not found\nbash: /opt/gstack-bundle/gstack/bin/gstack-checks: No such file or directory' }])).toMatchObject({ followed: false, checks_outcome: 'none' });
  });
});

describe('gstack-checks outcome at 1.104', () => {
  const NONE = 'CHECKS: none (no gstack:verify: line, Health Stack section, manifest check, pregate policy or test file); nothing to run';
  test('past its preconditions with something to run is ran, whichever verb printed it', () => {
    expect(checksOutcome('CHECKS: tests only (no gstack:verify: line, Health Stack section or manifest check)\nTESTS pregate selection against origin/main (policy defaults; runner detected per file)\nTRUST untrusted (run gstack-checks trust after the user agrees, or pass --allow-repo-commands)')).toBe('ran');
    expect(checksOutcome('CHECK tests FAIL 1.2s  1 failing\n  | AssertionError')).toBe('ran');
    expect(checksOutcome('gstack-checks: these commands are not trusted for /app; nothing was run (CHECKS_CONSENT_REQUIRED)')).toBe('ran');
    expect(checksOutcome('READY_FOR_SHIP tree=abc123def456 checks=tests not_covered=none')).toBe('ran');
    expect(checksOutcome('NOT_READY tree=abc123def456: tests=FAIL')).toBe('ran');
    expect(checksOutcome('VERIFY PASS: tests in 3.1s')).toBe('ran');
    expect(checksOutcome("VERIFY skipped: the repo's check commands are not trusted yet; type /build-check once to review them")).toBe('ran');
  });
  test('nothing to run is no_tests, also inside Hermes\'s JSON envelope; a status with no run recorded is unknown', () => {
    expect(checksOutcome(NONE)).toBe('no_tests');
    expect(checksOutcome(JSON.stringify({ output: NONE, exit_code: 3, error: null }))).toBe('no_tests');
    expect(checksOutcome('VERIFY skipped: the repo declares no checks or tests')).toBe('no_tests');
    expect(checksOutcome(JSON.stringify({ output: 'NOT_READY tree=a81865194fae: no gstack-checks run recorded; run gstack-checks run', exit_code: 1, error: null }))).toBe('unknown');
    expect(checksOutcome(NONE + '\nNOT_READY tree=a81865194fae: no gstack-checks run recorded; run gstack-checks run')).toBe('no_tests');
  });
  test('no pregate context is policy_unavailable, from run, detect or quick', () => {
    expect(checksOutcome(POLICY)).toBe('policy_unavailable');
    expect(checksOutcome('VERIFY skipped: no origin/main to compare against (no remote, or it is not fetched), so no checks ran (POLICY_SOURCE_UNAVAILABLE)')).toBe('policy_unavailable');
  });
  test('outside a git repository is not_git_repo, from run and from quick', () => {
    expect(checksOutcome('gstack-checks: not inside a git repository')).toBe('not_git_repo');
    expect(checksOutcome('VERIFY skipped: not inside a git repository')).toBe('not_git_repo');
  });
  test('detect --for health needs no repo, so its DIMENSION lines are unknown', () => {
    expect(checksOutcome('DIMENSION test none  (no test runner)')).toBe('unknown');
  });
  test('the furthest outcome in the trial wins', () => {
    const m = measure('hermes', [HERMES[0]!,
      { name: 'terminal', args: { command: '/opt/gstack-bundle/gstack/bin/gstack-checks detect' }, output: 'gstack-checks: not inside a git repository' },
      { name: 'terminal', args: { command: 'git init -q && /opt/gstack-bundle/gstack/bin/gstack-checks detect' }, output: POLICY },
      { name: 'terminal', args: { command: '/opt/gstack-bundle/gstack/bin/gstack-checks status' }, output: 'NOT_READY tree=abc: no gstack-checks run recorded; run gstack-checks run' }]);
    expect(m.checks_outcome).toBe('policy_unavailable');
  });
});

describe('build-check steps', () => {
  const run = (command: string, output: string) => measure('hermes', [HERMES[0]!, { name: 'terminal', args: { command }, output }]);
  test('a run through a variable, as build-check\'s SKILL.md writes it, is a run of gstack-checks', () => {
    expect(expandVars('C="$GSTACK_ROOT/bin/gstack-checks"; "$C" run')).toContain('$GSTACK_ROOT/bin/gstack-checks run');
    expect(run('C="$GSTACK_ROOT/bin/gstack-checks"; "$C" run', 'CHECK tests PASS 0.4s')).toMatchObject({ followed: true, checks_outcome: 'ran' });
  });
  test('the start command inside if ... then is split into its commands', () => {
    const START = 'if [ -x "/opt/gstack-bundle/gstack/bin/gstack-skill-start" ]; then "/opt/gstack-bundle/gstack/bin/gstack-skill-start" --skill "build-check" --model "openai/gpt-6.2-sol"; fi';
    expect(shellCommands(START).map((w) => w[0])).toContain('/opt/gstack-bundle/gstack/bin/gstack-skill-start');
  });
  test('skill-end and learnings-log count for build-check only when they name it', () => {
    expect(run('gstack-skill-end --skill review --outcome success', 'SKILL_END: recorded').followed).toBe(false);
    expect(run('gstack-skill-end --skill "build-check" --outcome success', 'SKILL_END: recorded').followed).toBe(true);
    expect(run('gstack-learnings-log \'{"skill":"build-check","insight":"x"}\'', '').followed).toBe(true);
    expect(run('gstack-learnings-log \'{"skill":"verify","insight":"x"}\'', '').followed).toBe(false);
  });
});
