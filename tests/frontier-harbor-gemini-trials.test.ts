/**
 * Per-trial effort and reasoning-replay records for Gemini API cells (amendment 2 of frontier-shootout-2026-11): a capture of
 * Google's own generateContent bodies, which name no model, still yields the agent-loop requests (by route), their
 * thinkingLevel (in any case: Hermes writes high, OpenClaw and Pi HIGH), and whether each earlier model function call came
 * back with its thoughtSignature.
 * Keyless: capture files are written by hand.
 *
 * Value: protects=the replay gate and effort flag on the Carbon and Hydrogen cells of Hermes, OpenClaw and Pi and on Gemini
 * CLI; fails_when=Gemini bodies count as zero agent-loop requests (effort passes vacuously), a missing signature reads as
 * carried, or a housekeeping or countTokens call counts; no_claim=what the harnesses send, which the replay test checks.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agentLoopRequests } from '../scripts/frontier-harbor/gstack-exposure.ts';
import { agentLoopEfforts, effortsSent, reasoningReplay, type UsageLine } from '../scripts/frontier-harbor/to-trials.ts';

const tmp = mkdtempSync(join(tmpdir(), 'gemini-trials-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;
const capture = (requests: Array<{ route: string; body: Record<string, unknown> }>) => {
  const file = join(tmp, 'capture-' + ++n + '.ndjson');
  writeFileSync(file, requests.map((r, i) => JSON.stringify({ seq: i, prev: null, ...r })).join('\n') + '\n');
  return file;
};
const MODEL = 'google:gemini-4-carbon';
const ROUTE = '/v1beta/models/gemini-4-carbon:streamGenerateContent';
const TOOLS = [{ functionDeclarations: [{ name: 'terminal', parameters: { type: 'object' } }] }];
const call = (id: string, signature?: string) => ({ role: 'model', parts: [{ thought: true, text: 'thinking' }, { functionCall: { name: 'terminal', args: { command: id } }, ...(signature ? { thoughtSignature: signature } : {}) }] });
const answer = { role: 'user', parts: [{ functionResponse: { name: 'terminal', response: { output: 'ok' } } }] };
const body = (level: string, ...turns: unknown[]) => ({ contents: [{ role: 'user', parts: [{ text: 'go' }] }, ...turns], tools: TOOLS, generationConfig: { thinkingConfig: { includeThoughts: true, thinkingLevel: level } } });

describe('Gemini API captures in to-trials', () => {
  test('agent-loop requests are the cell model\'s generateContent calls that declare tools, matched by route', () => {
    const file = capture([
      { route: ROUTE, body: body('HIGH') },
      { route: '/v1beta/models/gemini-4-carbon:generateContent', body: { contents: [{ role: 'user', parts: [{ text: 'title' }] }] } },
      { route: '/v1beta/models/gemini-4-carbon:countTokens', body: { contents: [] } },
      { route: '/v1beta/models/gemini-4-hydrogen:streamGenerateContent', body: body('HIGH') },
      { route: '/v1beta/models/gemini-4-carbonx:streamGenerateContent', body: body('HIGH') },
    ]);
    expect(agentLoopEfforts(file, MODEL, 'high')).toEqual({ requests: 1, matching: 1, sent: { 'thinking_level=high': 1 } });
    expect(agentLoopRequests([{ route: ROUTE, body: body('HIGH'), bytes: 1 }], 'openrouter:google/gemini-4-carbon')).toEqual([]);
  });

  test('thinkingLevel high matches in either case, and anything else is a mismatch', () => {
    expect(agentLoopEfforts(capture([{ route: ROUTE, body: body('high') }, { route: ROUTE, body: body('HIGH') }]), MODEL, 'high')).toMatchObject({ requests: 2, matching: 2 });
    expect(agentLoopEfforts(capture([{ route: ROUTE, body: body('LOW') }, { route: ROUTE, body: body('HIGH') }]), MODEL, 'high')).toMatchObject({ requests: 2, matching: 1 });
    const lines = [{ outcome: 'forwarded', provider: 'google', model: 'gemini-4-carbon', status: 200, thinking_level: 'high' }] as unknown as UsageLine[];
    expect(effortsSent(lines)).toEqual({ [MODEL]: { thinking_level: { high: 1 } } });
  });

  test('a replayed model function call counts as carried only with its thoughtSignature', () => {
    const replays = capture([
      { route: ROUTE, body: body('HIGH') },
      { route: ROUTE, body: body('HIGH', call('a', 'c2lnLWE='), answer) },
      { route: ROUTE, body: body('HIGH', call('a', 'c2lnLWE='), answer, call('b', 'c2lnLWI='), answer) },
    ]);
    expect(reasoningReplay(replays, MODEL)).toEqual({ requests: 3, replaying: 2, with_reasoning: 2, fields: { thoughtSignature: 2 } });
    const partial = capture([
      { route: ROUTE, body: body('HIGH', call('a', 'c2lnLWE='), answer) },
      { route: ROUTE, body: body('HIGH', call('a', 'c2lnLWE='), answer, call('b'), answer) },
    ]);
    expect(reasoningReplay(partial, MODEL)).toEqual({ requests: 2, replaying: 2, with_reasoning: 1, fields: { thoughtSignature: 2 } });
    const drops = capture([{ route: ROUTE, body: body('HIGH', call('a', ''), answer) }]);
    expect(reasoningReplay(drops, MODEL)).toEqual({ requests: 1, replaying: 1, with_reasoning: 0, fields: {} });
  });
});
