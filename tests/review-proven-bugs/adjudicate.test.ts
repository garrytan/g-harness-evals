import { expect, test } from 'bun:test';
import { adjudicate, adjudicationItems, dockerSandbox, safePath, validateRepro, type Exec, type Item, type Sandbox } from '../../scripts/review-proven-bugs/score/adjudicate.ts';
import { ASTRA, NEON, OPUS, type Send } from '../../scripts/review-proven-bugs/score/llm.ts';
import { isCompletedAdjudication } from '../../scripts/review-proven-bugs/score/score.ts';
import { synth } from './fixture.ts';

const item: Item = { key: 'H1/told/1/example-org__tool-0#200/f1', cell: 'H1', arm: 'told', pass: 1, unit: 'example-org__tool-0#200', repo: 'example-org/tool-0', pr: 200, base: 'b'.repeat(40), head: 'a'.repeat(40),
  finding: { id: 'f1', file: 'lib/c0.py', lines: [3, 3], blocking: true, claim: '**[P1]** This could raise on empty input.' } };

/** A sandbox that records calls; commands named in fails exit 1. */
function fakeBox(log: string[], fails: (cmd: string) => boolean): () => Sandbox {
  return () => ({
    run: (c) => { log.push('run ' + c); return fails(c) ? { code: 1, out: 'AssertionError: expected [] got error' } : { code: 0, out: 'ok' }; },
    read: (p) => { log.push('read ' + p); return 'contents'; },
    write: (p) => { log.push('write ' + p); return 'written'; },
    close: () => { log.push('close'); },
  });
}
const openaiCall = (name: string, args: unknown) => JSON.stringify({ output: [{ type: 'function_call', call_id: 'c' + Math.random(), name, arguments: JSON.stringify(args) }], usage: { input_tokens: 5, output_tokens: 5 } });
const anthropicCall = (name: string, args: unknown) => JSON.stringify({ content: [{ type: 'tool_use', id: 't' + Math.random(), name, input: args }], usage: { input_tokens: 5, output_tokens: 5 } });
const geminiCall = (name: string, args: unknown) => JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ functionCall: { name, args } }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 5 } });
const repro = { reproduced: true, test_path: 'tests/test_repro.py', test_content: 'def test_empty():\n    assert parse("") == []\n', command: 'python -m pytest -q tests/test_repro.py', explanation: 'The docstring says empty input gives [].' };

function scripted(log: string[], confirmRunCmd: string | null = 'python -m pytest -q tests/test_repro.py'): Send {
  let adj = 0, conf = 0;
  return async (m, body) => {
    log.push('model ' + m.id);
    if (m.id === NEON) {
      if (confirmRunCmd !== null && conf++ === 0) return { status: 200, text: geminiCall('run_command', { command: confirmRunCmd }) };
      return { status: 200, text: geminiCall('submit_confirmation', { confirmed: true, explanation: 'The docstring promises [].' }) };
    }
    const call = m.provider === 'openai' ? openaiCall : anthropicCall;
    expect(JSON.stringify(body)).not.toContain('P1');
    return { status: 200, text: adj++ === 0 ? call('run_command', { command: 'cat lib/c0.py' }) : call('submit_reproduction', repro) };
  };
}

test('reproduced, failing twice in a fresh sandbox and confirmed after second-family execution reclassifies', async () => {
  const log: string[] = [];
  const d = await adjudicate(item, 'anthropic:claude-opus-5-5', fakeBox(log, (c) => c.includes('pytest')), scripted(log), { adjudicator: 'A', confirm: 'C' });
  expect(d.adjudicator).toBe(ASTRA);
  expect(d.confirmer).toBe(NEON);
  expect(d.row.adjudicator).toEqual({ model: ASTRA, outcome: 'reproduced' });
  expect(d.row.confirmer).toEqual({ model: NEON, outcome: 'confirmed', ran_failing_command: true });
  expect(d.confirm_runs).toEqual([{ command: 'python -m pytest -q tests/test_repro.py', code: 1 }]);
  expect(d.rerun).toEqual({ codes: [1, 1], out: 'AssertionError: expected [] got error', failed_both: true, ran: true });
  expect(log.filter((l) => l === 'close').length).toBe(3);
  expect(log.filter((l) => l.startsWith('write tests/test_repro.py')).length).toBe(2);
});

test('confirmer cannot confirm without running a failing test or command; timeout or passing command does not confirm', async () => {
  // Never runs any command -> rejected until loop stops as failed, never confirmed
  const logNoRun: string[] = [];
  const noRun = await adjudicate(item, 'anthropic:claude-opus-5-5', fakeBox(logNoRun, (c) => c.includes('pytest')), scripted(logNoRun, null), { adjudicator: 'A', confirm: 'C' });
  expect(noRun.row.adjudicator.outcome).toBe('reproduced');
  expect(noRun.row.confirmer).toEqual({ model: NEON, outcome: 'failed', ran_failing_command: false });
  expect(noRun.confirm_runs).toEqual([]);

  // Runs a different failing command -> not the reproduction, cannot confirm
  const logOther: string[] = [];
  const other = await adjudicate(item, 'anthropic:claude-opus-5-5', fakeBox(logOther, (c) => c.includes('pytest') || c.includes('false')), scripted(logOther, 'false'), { adjudicator: 'A', confirm: 'C' });
  expect(other.row.confirmer).toEqual({ model: NEON, outcome: 'failed', ran_failing_command: false });

  // A command that never ran (127) and a test file that was not written are failed checks, never completed non-reproductions
  const missing = (): Sandbox => ({ run: () => ({ code: 127, out: 'sh: python: not found' }), read: () => 'contents', write: () => 'written', close: () => {} });
  const notFound = await adjudicate(item, 'anthropic:claude-opus-5-5', missing, scripted([]), { adjudicator: 'A', confirm: 'C' });
  expect(notFound.row.adjudicator.outcome).toBe('failed');
  expect(isCompletedAdjudication(notFound.row)).toBe(false);
  const unwritable = (): Sandbox => ({ run: () => ({ code: 1, out: 'fail' }), read: () => 'contents', write: () => 'error: read-only', close: () => {} });
  const noWrite = await adjudicate(item, 'anthropic:claude-opus-5-5', unwritable, scripted([]), { adjudicator: 'A', confirm: 'C' });
  expect(noWrite.rerun).toMatchObject({ codes: [], failed_both: false, ran: false });
  expect(noWrite.row.adjudicator.outcome).toBe('failed');
  expect(isCompletedAdjudication(noWrite.row)).toBe(false);

  // Runs a command that exits 0 (passes) -> cannot confirm
  const logPass: string[] = [];
  const passRun = await adjudicate(item, 'anthropic:claude-opus-5-5', fakeBox(logPass, (c) => c.includes('pytest')), scripted(logPass, 'echo ok'), { adjudicator: 'A', confirm: 'C' });
  expect(passRun.row.confirmer).toEqual({ model: NEON, outcome: 'failed', ran_failing_command: false });
  expect(passRun.confirm_runs).toEqual([{ command: 'echo ok', code: 0 }]);

  // Rerun exit 124 (timeout) is a failed check, not a reproduction, and never invokes the confirmer
  const logTo: string[] = [];
  const timeoutBox = (): Sandbox => ({
    run: (c) => { logTo.push('run ' + c); return { code: 124, out: 'timed out' }; },
    read: () => 'contents',
    write: () => 'written',
    close: () => { logTo.push('close'); },
  });
  const timedOut = await adjudicate(item, 'anthropic:claude-opus-5-5', timeoutBox, scripted(logTo), { adjudicator: 'A', confirm: 'C' });
  expect(timedOut.row.adjudicator.outcome).toBe('failed');
  expect(timedOut.row.confirmer.outcome).toBe('not-run');
  expect(timedOut.rerun!.failed_both).toBe(false);
  expect(isCompletedAdjudication(timedOut.row)).toBe(false);
  expect(logTo.includes('model ' + NEON)).toBe(false);
});

test('a command that passes on our re-run is not reproduced, and the confirmer never runs', async () => {
  const log: string[] = [];
  const d = await adjudicate(item, 'openai:gpt-6.2-sol', fakeBox(log, () => false), scripted(log), { adjudicator: 'A', confirm: 'C' });
  expect(d.adjudicator).toBe(OPUS);
  expect(d.row.adjudicator.outcome).toBe('not-reproduced');
  expect(d.row.confirmer.outcome).toBe('not-run');
  expect(log.includes('model ' + NEON)).toBe(false);
});

test('a reproduction must carry a command, and paths stay inside the repository', () => {
  expect(validateRepro({ reproduced: true, test_path: null, test_content: null, command: null, explanation: '' })).toBe('a reproduction needs the command');
  expect(validateRepro({ reproduced: true, test_path: 'x.py', test_content: null, command: 'true', explanation: '' })).toContain('both');
  expect(validateRepro({ reproduced: true, test_path: '../x.py', test_content: 'x', command: 'true', explanation: '' })).toContain('relative');
  expect(validateRepro({ reproduced: false, test_path: null, test_content: null, command: null, explanation: 'no' })).toEqual({ reproduced: false, test_path: null, test_content: null, command: null, explanation: 'no' });
  expect(safePath('tests/a.py')).toBe('tests/a.py');
  expect(safePath('/etc/passwd')).toBeNull();
  expect(safePath('a/../../b')).toBeNull();
  expect(safePath('-rf')).toBeNull();
});

test('the docker sandbox has no network and gets no environment', () => {
  const calls: string[][] = [];
  const exec: Exec = (args) => { calls.push(args); return { code: 0, out: '' }; };
  const sb = dockerSandbox({ image: 'rpb-unit:python', repo_dir: '/srv/units/u1', host: 'vm-1' }, exec, 'box1');
  sb.run('pytest -q');
  sb.close();
  expect(calls[0]!.slice(0, 5)).toEqual(['docker', 'run', '-d', '--rm', '--network']);
  expect(calls[0]![5]).toBe('none');
  expect(calls[0]!.includes('-e') || calls[0]!.includes('--env')).toBe(false);
  expect(calls[0]!.join(' ')).toContain('/srv/units/u1:/src:ro');
  expect(calls[2]).toEqual(['docker', 'exec', '-w', '/work', 'box1', 'timeout', '300', 'sh', '-c', 'pytest -q']);
  expect(calls.at(-1)).toEqual(['docker', 'rm', '-f', 'box1']);
});

test('items: every blocking flag on a clean PR, with its unit', () => {
  const s = synth({ repos: 3, bugsPerRepo: 1, cleanPerRepo: 1, seed: 1, cells: [{ id: 'H1', model: 'anthropic:claude-opus-5-5', arms: ['plain', 'told'] }], rates: { plain: { catch: 0.5, flags: 1 }, told: { catch: 0.5, flags: 2 } } });
  const items = adjudicationItems(s.suite, s.sessions);
  expect(items.length).toBe(9);
  expect(items.every((i) => i.finding.blocking && i.pr >= 200)).toBe(true);
});
