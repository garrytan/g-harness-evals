// review-proven-bugs judge and adjudicator tool loop (score/llm.ts), keyless: after the tool budget, only the submit tool is
// offered for 3 more turns.
import { expect, test } from 'bun:test';
import { parseModel, toolLoop, type Send } from '../../scripts/review-proven-bugs/score/llm.ts';

test('after the tool budget the loop gives the model exactly 3 more turns to submit', async () => {
  let sends = 0;
  const send: Send = async () => {
    sends++;
    return { status: 200, text: JSON.stringify({ content: [{ type: 'tool_use', id: 'c' + sends, name: 'run', input: { command: 'ls' } }], stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 } }) };
  };
  const spec = (name: string) => ({ name, description: name, parameters: { type: 'object', properties: {} } });
  const r = await toolLoop(parseModel('anthropic:claude-opus-5-5'), send, ['brief', 'case'], { tools: [spec('run')], submit: spec('submit'), budget: 1, handle: async () => 'ok', validate: () => 'never' });
  expect(r.tool_calls).toBe(1);
  expect(sends).toBe(4);
  expect(r.note).toBe('no accepted submit within 3 turns after the tool budget');
});
