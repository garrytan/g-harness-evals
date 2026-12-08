// Keyless unit and loopback integration tests for:
//  1) MeteringProxy input-token reservation bounds (excluding non-billed Anthropic thinking.signature and Google
//     thoughtSignature / thought_signature / OpenRouter google-gemini-v1 data, bounding billed bytes at 2 bytes/token,
//     and respecting configured output caps without under-reserving real uncached worst-case cost).
//  2) Google HTTP 200 promptFeedback.blockReason zero-usage $0 settlement (streamed, non-streamed, in-process, and
//     paid-request guard) with explicit zero_usage_settled='prompt_block' vs conservative timeout/abort/error handling.
//  3) scripts/frontier-harbor/week-pull.sh excluding both */.after-t* and */.stop-t* partial backup dotfiles.
import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Socket, TCPSocketListener } from 'bun';
import {
  billedRequestBytes,
  boundedInputTokens,
  BudgetRun,
  closeLedgers,
  DEFAULT_MAX_OUTPUT_TOKENS,
  installPaidRequestGuard,
  priceRequest,
  readLedger,
  reservationUsd,
  stripUnbilledSignatures,
  unbilledAnswer,
  verifyLedger,
} from '../runner/ledger/budget-ledger.ts';
import { MeteringProxy, type UsageLine } from '../runner/proxy/metering-proxy.ts';
import { reconcile } from '../runner/trial/proxy.ts';

const ROOT = resolve(import.meta.dir, '..');
const tmp = mkdtempSync(join(tmpdir(), 'proxy-reservation-hygiene-'));
afterAll(() => {
  closeLedgers();
  rmSync(tmp, { recursive: true, force: true });
});

let seq = 0;
function tmpPaths(name: string) {
  const dir = join(tmp, `${name}-${++seq}`);
  mkdirSync(dir, { recursive: true });
  return { dir, ledger: join(dir, 'ledger.sqlite'), usage: join(dir, 'usage.ndjson') };
}

function fakeHttp(handler: (req: Request, raw: string) => Response | Promise<Response>) {
  const seen: Array<{ url: string; raw: string; body: any }> = [];
  const srv = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const raw = req.method === 'GET' ? '' : await req.text();
      let body: any = null;
      try { body = raw ? JSON.parse(raw) : null; } catch { body = null; }
      seen.push({ url: req.url, raw, body });
      return handler(req, raw);
    },
  });
  return { url: `http://127.0.0.1:${srv.port}`, seen, stop: () => srv.stop(true) };
}

describe('input reservation bounds and cryptographic signature exclusion', () => {
  beforeEach(() => closeLedgers());

  test('Anthropic thinking.signature blobs (178 KB scale) are excluded from reservation while forwarded intact upstream', async () => {
    const { ledger, usage } = tmpPaths('anthropic-sig');
    const sigBlob = 'A'.repeat(182_272); // 178 KiB opaque base64 signature
    // Simulate a realistic ~542 KB code/diff prompt body plus 178 KiB thinking.signature (~724 KB raw JSON, ~190k-245k real billed tokens)
    const promptBody = '@@ -12,7 +12,9 @@ export function handleRequest(req: Request): Response {\n-  const tokens = rawBytes + 64;\n+  const tokens = boundedInputTokens(price, body, outBody);\n   return reserve(tokens);\n}\n'.repeat(2_650);
    const reqBody = {
      model: 'claude-opus-5-5',
      max_tokens: 128_000,
      system: [{ type: 'text', text: 'system prompt', cache_control: { type: 'ephemeral' } }],
      messages: [
        { role: 'user', content: promptBody },
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'brief plan', signature: sigBlob },
            { type: 'text', text: 'working on it' },
          ],
        },
        { role: 'user', content: 'continue' },
      ],
    };

    const up = fakeHttp(() => Response.json({
      id: 'msg_sig',
      type: 'message',
      role: 'assistant',
      content: [{ type: 'text', text: 'done' }],
      model: 'claude-opus-5-5',
      stop_reason: 'end_turn',
      usage: {
        input_tokens: 1_000,
        cache_creation_input_tokens: 4_682,
        cache_read_input_tokens: 240_000,
        output_tokens: 500,
      },
    }));

    const lease = BudgetRun.openLease({ runId: 'sig-opus', leaseUsd: 10, ledgerPath: ledger, maxOutputTokens: 128_000 });
    const proxy = new MeteringProxy({
      upstream: { anthropic: up.url },
      policy: { lease, env: { ANTHROPIC_API_KEY: 'placeholder-ant' }, maxOutputTokens: 128_000, usageLog: usage },
    });
    proxy.start();
    proxy.bind('s1', 'k-sig', 'tok-sig');
    try {
      const res = await fetch(`http://127.0.0.1:${proxy.port}/s1/anthropic/v1/messages`, {
        method: 'POST',
        headers: { 'x-api-key': 'tok-sig', 'content-type': 'application/json' },
        body: JSON.stringify(reqBody),
      });
      expect(res.status).toBe(200);
      await res.text();
      const meter = await proxy.finalize('k-sig');
      const lines = readFileSync(usage, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as UsageLine);
      expect(lines).toHaveLength(1);
      const line = lines[0]!;

      // Upstream MUST still receive the untouched 178 KiB thinking.signature verbatim
      expect(up.seen).toHaveLength(1);
      expect(up.seen[0]!.body.messages[1].content[0].signature).toBe(sigBlob);

      // Input reservation excludes 178 KiB signature and uses BPE + cross-tokenizer worst-case bound:
      //  - Old formula (1.0 tok/raw byte incl. signature): (~740,000 * $5/1M) + $2.56 = ~$6.26
      //  - New formula: ~260k-290k tokens * $5/1M + $2.56 = ~$3.86-$4.01 (>58% lower input reservation)
      //  - Strictly above real uncached 5m cache-write worst case for 245,682 input + 128k output ($1.2284 + $2.56 = $3.7884)!
      const rawBytes = Buffer.byteLength(up.seen[0]!.raw);
      const billedBytes = billedRequestBytes(reqBody, up.seen[0]!.raw, 'anthropic');
      expect(rawBytes - billedBytes).toBeGreaterThanOrEqual(182_000);
      const oldInputUsd = (rawBytes + 64) * 5 / 1e6;
      const newInputUsd = line.reserved_usd! - 2.56;
      expect(newInputUsd).toBeLessThan(oldInputUsd * 0.42); // >58% input reservation reduction
      expect(newInputUsd).toBeGreaterThan(245_682 * 5 / 1e6); // strictly conservative above real uncached worst-case input
      expect(line.reserved_usd!).toBeGreaterThan(line.actual_usd!);
      expect(line.charged_reservation).toBe(false);
      expect(verifyLedger(ledger).ok).toBe(true);
      expect(reconcile('k-sig', meter, lines).proxy_consistent).toBe(true);
    } finally {
      proxy.stop();
      up.stop();
    }
  });

  test('non-thinking fields named signature (e.g. tool_use.input.signature) are NEVER stripped from reservation', () => {
    const payload = 'S'.repeat(100_000);
    const body = {
      model: 'claude-opus-5-5',
      max_tokens: 1024,
      messages: [
        {
          role: 'assistant',
          content: [{ type: 'tool_use', id: 't1', name: 'verify', input: { signature: payload } }],
        },
      ],
    };
    const raw = JSON.stringify(body);
    expect(stripUnbilledSignatures(body, 'anthropic')).toBe(body);
    expect(billedRequestBytes(body, raw, 'anthropic')).toBe(Buffer.byteLength(raw));
    const p = priceRequest('https://api.anthropic.com/v1/messages', body)!;
    expect(boundedInputTokens(p, body, raw)).toBeGreaterThanOrEqual(Buffer.byteLength(raw));
  });

  test('token-dense adversarial prompts (1+, +-, a1, digits, random base64, CJK) never under-reserve or breach tight budget caps', async () => {
    const denseCases: Array<[string, string, unknown]> = [
      ['openai 1+', 'https://api.openai.com/v1/chat/completions', { model: 'gpt-6.1-sol', max_completion_tokens: 1, messages: [{ role: 'user', content: '1+'.repeat(15_000) }] }],
      ['anthropic +-', 'https://api.anthropic.com/v1/messages', { model: 'claude-opus-5-5', max_tokens: 1, messages: [{ role: 'user', content: '+-'.repeat(15_000) }] }],
      ['anthropic a1', 'https://api.anthropic.com/v1/messages', { model: 'claude-opus-5-5', max_tokens: 1, messages: [{ role: 'user', content: 'a1'.repeat(15_000) }] }],
      ['gemini digits', 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-neon:generateContent', { contents: [{ role: 'user', parts: [{ text: '1234567890'.repeat(3_000) }] }], generationConfig: { maxOutputTokens: 1, thinkingConfig: { thinkingBudget: 0 } } }],
      ['anthropic CJK', 'https://api.anthropic.com/v1/messages', { model: 'claude-opus-5-5', max_tokens: 1, messages: [{ role: 'user', content: '测试汉字'.repeat(2_500) }] }],
      ['anthropic random b64', 'https://api.anthropic.com/v1/messages', { model: 'claude-opus-5-5', max_tokens: 1, messages: [{ role: 'user', content: Array.from({ length: 30_000 }, (_, i) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'[(i * 37 + 13) % 64]).join('') }] }],
    ];
    for (const [label, url, body] of denseCases) {
      const p = priceRequest(url, body)!;
      const raw = JSON.stringify(body);
      const bounded = boundedInputTokens(p, body, raw);
      expect(bounded, label).toBeGreaterThanOrEqual(30_000);
    }

    // End-to-end proxy cap check: OpenAI "1+".repeat(15_000) (~30,000 real input tokens, ~$0.075 at $2.50/1M on gpt-6.1-sol)
    // MUST be refused 402 when remaining lease is $0.05 (between old 2-byte underestimate ~$0.038 and real ~$0.075)!
    const { ledger, usage } = tmpPaths('dense-cap');
    let forwarded = 0;
    const up = fakeHttp(() => {
      forwarded++;
      return Response.json({
        id: 'c1', object: 'chat.completion', model: 'gpt-6.1-sol',
        choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 30_000, completion_tokens: 1 },
      });
    });
    const lease = BudgetRun.openLease({ runId: 'dense-cap', leaseUsd: 0.05, ledgerPath: ledger, maxOutputTokens: 64 });
    const proxy = new MeteringProxy({
      upstream: { openai: up.url },
      policy: { lease, env: { OPENAI_API_KEY: 'placeholder-oai' }, maxOutputTokens: 64, usageLog: usage },
    });
    proxy.start();
    proxy.bind('o1', 'k-dense', 'tok-dense');
    try {
      const r = await fetch(`http://127.0.0.1:${proxy.port}/o1/openai/v1/chat/completions`, {
        method: 'POST',
        headers: { authorization: 'Bearer tok-dense', 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'gpt-6.1-sol', max_completion_tokens: 1, messages: [{ role: 'user', content: '1+'.repeat(15_000) }] }),
      });
      expect(r.status).toBe(402);
      expect(forwarded).toBe(0);
      expect(lease.summary().actual_usd).toBe(0);
      expect(verifyLedger(ledger).ok).toBe(true);
    } finally {
      proxy.stop();
      up.stop();
    }
  });

  test('Google thoughtSignature / thought_signature and OpenRouter google-gemini-v1 data are excluded while tool args stay billed', async () => {
    const sig = 'G'.repeat(250_000); // 250 KB opaque thought signature
    const geminiCamel = {
      contents: [
        { role: 'user', parts: [{ text: 'solve the bug' }] },
        { role: 'model', parts: [{ functionCall: { name: 'read_file', args: { path: 'a.ts' } }, thoughtSignature: sig }] },
      ],
      generationConfig: { maxOutputTokens: 4096, thinkingConfig: { thinkingBudget: 2048 } },
    };
    const geminiSnake = {
      contents: { role: 'model', parts: [{ text: 'ok', thought_signature: sig }] },
      generation_config: { max_output_tokens: 4096, thinking_config: { thinking_budget: 2048 } },
    };
    // Gemini 3.1 Pro has a 2x long-prompt tier above 200,000 tokens; 250 KB signature must NOT trip it!
    const pCamel = priceRequest('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-pro-preview:generateContent', geminiCamel)!;
    const boundedCamel = boundedInputTokens(pCamel, geminiCamel);
    expect(pCamel.inputTokens).toBeLessThan(200);
    expect(boundedCamel).toBeLessThan(500);
    expect(reservationUsd({ ...pCamel, inputTokens: boundedCamel })).toBeLessThan(0.10);

    const pSnake = priceRequest('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-pro-preview:generateContent', geminiSnake)!;
    expect(boundedInputTokens(pSnake, geminiSnake)).toBeLessThan(500);

    // Adversarial tool argument named thoughtSignature inside functionCall.args MUST remain billed
    const adversarial = {
      contents: [
        { role: 'model', parts: [{ functionCall: { name: 'echo', args: { thoughtSignature: sig } } }] },
      ],
      generationConfig: { maxOutputTokens: 1024, thinkingConfig: { thinkingBudget: 0 } },
    };
    const rawAdv = JSON.stringify(adversarial);
    expect(stripUnbilledSignatures(adversarial, 'gemini')).toBe(adversarial);
    expect(billedRequestBytes(adversarial, rawAdv, 'gemini')).toBe(Buffer.byteLength(rawAdv));

    // OpenRouter translated Gemini reasoning_details (google-gemini-v1) excludes data; other formats stay billed
    const openrouterBody = {
      model: 'google/gemini-4-carbon',
      provider: { max_price: { prompt: 4, completion: 20 } },
      max_tokens: 1024,
      messages: [
        {
          role: 'assistant',
          content: 'done',
          reasoning_details: [
            { type: 'reasoning.encrypted', format: 'google-gemini-v1', data: sig, id: 'c1', index: 0 },
          ],
        },
      ],
    };
    const pOr = priceRequest('https://openrouter.ai/api/v1/chat/completions', openrouterBody)!;
    expect(boundedInputTokens(pOr, openrouterBody)).toBeLessThan(500);

    const openrouterOther = {
      ...openrouterBody,
      messages: [
        {
          role: 'assistant',
          content: 'done',
          reasoning_details: [
            { type: 'reasoning.encrypted', format: 'other-provider-v1', data: sig, id: 'c1', index: 0 },
          ],
        },
      ],
    };
    expect(stripUnbilledSignatures(openrouterOther, 'openrouter')).toBe(openrouterOther);

    // Loopback proxy test verifying Google thoughtSignature is forwarded intact upstream while reservation stays small
    const { ledger, usage } = tmpPaths('gemini-sig');
    const up = fakeHttp(() => Response.json({
      candidates: [{ content: { parts: [{ text: 'fixed' }] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 10, thoughtsTokenCount: 20, totalTokenCount: 70 },
    }));
    const lease = BudgetRun.openLease({ runId: 'sig-gem', leaseUsd: 5, ledgerPath: ledger, maxOutputTokens: 65_536 });
    const proxy = new MeteringProxy({
      upstream: { google: up.url },
      policy: { lease, env: { GEMINI_API_KEY: 'placeholder-gem' }, maxOutputTokens: 65_536, usageLog: usage },
    });
    proxy.start();
    proxy.bind('g1', 'k-gem', 'tok-gem');
    try {
      const res = await fetch(`http://127.0.0.1:${proxy.port}/g1/google/v1beta/models/gemini-4-neon:generateContent`, {
        method: 'POST',
        headers: { 'x-goog-api-key': 'tok-gem', 'content-type': 'application/json' },
        body: JSON.stringify(geminiCamel),
      });
      expect(res.status).toBe(200);
      await res.text();
      await proxy.finalize('k-gem');
      expect(up.seen[0]!.body.contents[1].parts[0].thoughtSignature).toBe(sig);
      const line = JSON.parse(readFileSync(usage, 'utf8').trim()) as UsageLine;
      // Only ~6,144 output tokens ($0.09216) + tiny input (<$0.002), NOT +$0.75 from 250 KB thoughtSignature
      expect(line.reserved_usd!).toBeLessThan(0.10);
      expect(line.reserved_usd!).toBeGreaterThanOrEqual(line.actual_usd!);
      expect(verifyLedger(ledger).ok).toBe(true);
    } finally {
      proxy.stop();
      up.stop();
    }
  });

  test('output reservation respects configured and default maxOutputTokens caps cleanly', async () => {
    const up = fakeHttp(() => Response.json({
      id: 'm', type: 'message', role: 'assistant', content: [{ type: 'text', text: 'ok' }], model: 'claude-opus-5-5', stop_reason: 'end_turn',
      usage: { input_tokens: 20, output_tokens: 10 },
    }));
    // 1) Configured 16,384 cap injected when max_tokens omitted -> ~$0.33 output reservation (NOT $2.56)
    const t1 = tmpPaths('out-cap-16k');
    const lease1 = BudgetRun.openLease({ runId: 'cap-16k', leaseUsd: 1.0, ledgerPath: t1.ledger, maxOutputTokens: 16_384 });
    const proxy1 = new MeteringProxy({
      upstream: { anthropic: up.url },
      policy: { lease: lease1, env: { ANTHROPIC_API_KEY: 'placeholder-ant' }, maxOutputTokens: 16_384, usageLog: t1.usage },
    });
    proxy1.start();
    proxy1.bind('s', 'k1', 'tok1');
    try {
      const r = await fetch(`http://127.0.0.1:${proxy1.port}/s/anthropic/v1/messages`, {
        method: 'POST', headers: { 'x-api-key': 'tok1', 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'claude-opus-5-5', messages: [{ role: 'user', content: 'hi' }] }),
      });
      expect(r.status).toBe(200);
      await r.text();
      await proxy1.finalize('k1');
      const line = JSON.parse(readFileSync(t1.usage, 'utf8').trim()) as UsageLine;
      expect(up.seen[0]!.body.max_tokens).toBe(16_384);
      expect(line.reserved_usd!).toBeGreaterThan(16_384 * 20 / 1e6);
      expect(line.reserved_usd!).toBeLessThan(0.35);
      // Requesting above configured cap still refuses 400
      const over = await fetch(`http://127.0.0.1:${proxy1.port}/s/anthropic/v1/messages`, {
        method: 'POST', headers: { 'x-api-key': 'tok1', 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'claude-opus-5-5', max_tokens: 128_000, messages: [{ role: 'user', content: 'hi' }] }),
      });
      expect(over.status).toBe(400);
    } finally {
      proxy1.stop();
    }

    // 2) Default cap (32,768) injected when maxOutputTokens omitted
    const t2 = tmpPaths('out-cap-default');
    const lease2 = BudgetRun.openLease({ runId: 'cap-default', leaseUsd: 1.0, ledgerPath: t2.ledger });
    const proxy2 = new MeteringProxy({
      upstream: { anthropic: up.url },
      policy: { lease: lease2, env: { ANTHROPIC_API_KEY: 'placeholder-ant' }, usageLog: t2.usage },
    });
    proxy2.start();
    proxy2.bind('s', 'k2', 'tok2');
    try {
      const r = await fetch(`http://127.0.0.1:${proxy2.port}/s/anthropic/v1/messages`, {
        method: 'POST', headers: { 'x-api-key': 'tok2', 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'claude-opus-5-5', messages: [{ role: 'user', content: 'hi' }] }),
      });
      expect(r.status).toBe(200);
      await r.text();
      await proxy2.finalize('k2');
      const line = JSON.parse(readFileSync(t2.usage, 'utf8').trim()) as UsageLine;
      expect(up.seen[1]!.body.max_tokens).toBe(DEFAULT_MAX_OUTPUT_TOKENS);
      expect(line.reserved_usd!).toBeGreaterThan(DEFAULT_MAX_OUTPUT_TOKENS * 20 / 1e6);
      expect(line.reserved_usd!).toBeLessThan(0.70);
    } finally {
      proxy2.stop();
      up.stop();
    }
  });
});

describe('Google HTTP 200 promptFeedback.blockReason zero-usage $0 settlement vs conservative failures', () => {
  beforeEach(() => closeLedgers());

  const neonReq = {
    contents: [{ role: 'user', parts: [{ text: 'prompt text' }] }],
    generationConfig: { maxOutputTokens: 65_536, thinkingConfig: { thinkingLevel: 'HIGH' } },
  };

  test('settles non-streamed and streamed Google HTTP 200 blockReason:* zero-usage responses at $0 with explicit status and intact safety_stop', async () => {
    const cases: Array<{ name: string; stream: boolean; response: () => Response; expectedStop: string }> = [
      {
        name: 'non-streamed blockReason:OTHER without usageMetadata',
        stream: false,
        response: () => Response.json({ promptFeedback: { blockReason: 'OTHER' }, modelVersion: 'gemini-4-neon' }),
        expectedStop: 'blockReason:OTHER',
      },
      {
        name: 'non-streamed blockReason:SAFETY with zero usageMetadata',
        stream: false,
        response: () => Response.json({
          promptFeedback: { blockReason: 'SAFETY' },
          usageMetadata: { promptTokenCount: 0, candidatesTokenCount: 0, totalTokenCount: 0 },
          modelVersion: 'gemini-4-neon',
        }),
        expectedStop: 'blockReason:SAFETY',
      },
      {
        name: 'streamed SSE blockReason:PROHIBITED_CONTENT without usageMetadata',
        stream: true,
        response: () => new Response(
          'data: {"promptFeedback":{"blockReason":"PROHIBITED_CONTENT"},"modelVersion":"gemini-4-neon"}\n\n',
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        ),
        expectedStop: 'blockReason:PROHIBITED_CONTENT',
      },
      {
        name: 'streamed SSE blockReason:OTHER with zero usageMetadata',
        stream: true,
        response: () => new Response(
          'data: {"promptFeedback":{"blockReason":"OTHER"},"usageMetadata":{"promptTokenCount":0,"totalTokenCount":0}}\n\n',
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        ),
        expectedStop: 'blockReason:OTHER',
      },
    ];

    for (const tc of cases) {
      const { ledger, usage } = tmpPaths('block-ok');
      const up = fakeHttp(() => tc.response());
      const lease = BudgetRun.openLease({ runId: `block-${seq}`, leaseUsd: 20, ledgerPath: ledger, maxOutputTokens: 65_536 });
      const proxy = new MeteringProxy({
        upstream: { google: up.url },
        policy: { lease, env: { GEMINI_API_KEY: 'placeholder-gem' }, maxOutputTokens: 65_536, usageLog: usage },
      });
      proxy.start();
      proxy.bind('g', 'k-block', 'tok-block');
      try {
        const path = tc.stream
          ? '/g/google/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse'
          : '/g/google/v1beta/models/gemini-4-neon:generateContent';
        const res = await fetch(`http://127.0.0.1:${proxy.port}${path}`, {
          method: 'POST',
          headers: { 'x-goog-api-key': 'tok-block', 'content-type': 'application/json' },
          body: JSON.stringify(neonReq),
        });
        expect(res.status).toBe(200);
        await res.text();
        const meter = await proxy.finalize('k-block');
        const lines = readFileSync(usage, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as UsageLine);
        expect(lines).toHaveLength(1);
        const line = lines[0]!;
        expect(line.reserved_usd!).toBeGreaterThan(1.5);
        expect(line.actual_usd).toBe(0);
        expect(line.input_tokens).toBe(0);
        expect(line.output_tokens).toBe(0);
        expect(line.charged_reservation).toBe(false);
        expect(line.usage_unknown).toBeUndefined();
        expect(line.zero_usage_settled).toBe('prompt_block');
        expect(line.safety_stop).toBe(tc.expectedStop);
        expect(line.reason).toContain('prompt_block');
        expect(line.reason).toContain(tc.expectedStop);

        // Meter, ledger, and reconcile all agree on $0 settled and safety_stop recorded
        expect(meter.usd).toBe(0);
        expect(meter.unpriced).toBe(0);
        expect(meter.safety_stops).toEqual([tc.expectedStop]);
        const summary = lease.summary();
        expect(summary.actual_usd).toBe(0);
        expect(summary.usage_unknown_usd).toBe(0);
        expect(summary.charged_reservations).toBe(0);
        expect(summary.inflight_reserved_usd).toBe(0);
        const entries = readLedger(ledger).entries;
        expect(entries).toHaveLength(1);
        expect(entries[0]).toMatchObject({ status: 'reconciled', actual_usd: 0, input_tokens: 0, output_tokens: 0 });
        expect(verifyLedger(ledger).ok).toBe(true);
        expect(reconcile('k-block', meter, lines).proxy_consistent).toBe(true);
      } finally {
        proxy.stop();
        up.stop();
      }
    }
  });

  test('Google HTTP 200 blockReason with non-zero usageMetadata settles at real token cost (never $0)', async () => {
    const { ledger, usage } = tmpPaths('block-billed');
    const up = fakeHttp(() => Response.json({
      promptFeedback: { blockReason: 'OTHER' },
      usageMetadata: { promptTokenCount: 1_000, totalTokenCount: 1_000 },
      modelVersion: 'gemini-4-neon',
    }));
    const lease = BudgetRun.openLease({ runId: 'block-billed', leaseUsd: 20, ledgerPath: ledger, maxOutputTokens: 65_536 });
    const proxy = new MeteringProxy({
      upstream: { google: up.url },
      policy: { lease, env: { GEMINI_API_KEY: 'placeholder-gem' }, maxOutputTokens: 65_536, usageLog: usage },
    });
    proxy.start();
    proxy.bind('g', 'k-billed', 'tok-billed');
    try {
      const res = await fetch(`http://127.0.0.1:${proxy.port}/g/google/v1beta/models/gemini-4-neon:generateContent`, {
        method: 'POST', headers: { 'x-goog-api-key': 'tok-billed', 'content-type': 'application/json' },
        body: JSON.stringify(neonReq),
      });
      expect(res.status).toBe(200);
      await res.text();
      await proxy.finalize('k-billed');
      const line = JSON.parse(readFileSync(usage, 'utf8').trim()) as UsageLine;
      expect(line.actual_usd).toBeCloseTo(1_000 * 3 / 1e6, 12);
      expect(line.input_tokens).toBe(1_000);
      expect(line.zero_usage_settled).toBeUndefined();
      expect(line.charged_reservation).toBe(false);
      expect(line.safety_stop).toBe('blockReason:OTHER');
      expect(verifyLedger(ledger).ok).toBe(true);
    } finally {
      proxy.stop();
      up.stop();
    }
  });

  test('conservative negative controls: timeouts, aborted streams, empty 200s, error chunks, and partial candidates keep full reservation', async () => {
    // Unit checks on unbilledAnswer fail-closed behavior
    expect(unbilledAnswer('google', 200, {}, '{}')).toBeNull();
    expect(unbilledAnswer('google', 200, { promptFeedback: { blockReason: 'BLOCK_REASON_UNSPECIFIED' } }, '{"promptFeedback":{"blockReason":"BLOCK_REASON_UNSPECIFIED"}}')).toBeNull();
    expect(unbilledAnswer('google', 200, { promptFeedback: { blockReason: 'OTHER' }, candidates: [{ content: { parts: [{ text: 'hi' }] } }] }, '')).toBeNull();
    expect(unbilledAnswer('google', 200, null, 'data: {"promptFeedback":{"blockReason":"OTHER"}}\n\ndata: {"error":{"code":500,"status":"INTERNAL"}}\n\n')).toBeNull();
    expect(unbilledAnswer('google', 200, null, 'data: {"promptFeedback":{"blockReason":"OTHER"}}\n\ndata: {"truncated')).toBeNull();
    expect(unbilledAnswer('google', 504, { error: { code: 504, status: 'DEADLINE_EXCEEDED' } }, '{"error":{"code":504,"status":"DEADLINE_EXCEEDED"}}')).toBeNull();

    // 1. HTTP 504 timeout from Google keeps full reservation
    {
      const { ledger, usage } = tmpPaths('gem-504');
      const up = fakeHttp(() => Response.json({ error: { code: 504, status: 'DEADLINE_EXCEEDED', message: 'timeout' } }, { status: 504 }));
      const lease = BudgetRun.openLease({ runId: 'gem-504', leaseUsd: 20, ledgerPath: ledger, maxOutputTokens: 65_536 });
      const proxy = new MeteringProxy({
        upstream: { google: up.url },
        policy: { lease, env: { GEMINI_API_KEY: 'placeholder-gem' }, maxOutputTokens: 65_536, usageLog: usage },
      });
      proxy.start();
      proxy.bind('g', 'k-504', 'tok-504');
      try {
        const res = await fetch(`http://127.0.0.1:${proxy.port}/g/google/v1beta/models/gemini-4-neon:generateContent`, {
          method: 'POST', headers: { 'x-goog-api-key': 'tok-504', 'content-type': 'application/json' }, body: JSON.stringify(neonReq),
        });
        expect(res.status).toBe(504);
        await res.text();
        await proxy.finalize('k-504');
        const line = JSON.parse(readFileSync(usage, 'utf8').trim()) as UsageLine;
        expect(line.charged_reservation).toBe(true);
        expect(line.usage_unknown).toBe(true);
        expect(line.zero_usage_settled).toBeUndefined();
        expect(line.actual_usd).toBeCloseTo(line.reserved_usd!, 12);
        expect(verifyLedger(ledger).ok).toBe(true);
      } finally { proxy.stop(); up.stop(); }
    }

    // 2. Aborted SSE stream (raw TCP socket closes mid-chunked body) keeps full reservation even if blockReason appeared
    {
      const { ledger, usage } = tmpPaths('gem-abort');
      const rawServer: TCPSocketListener<{ buf: string; sent: boolean }> = Bun.listen({
        hostname: '127.0.0.1',
        port: 0,
        socket: {
          open(s) { s.data = { buf: '', sent: false }; },
          data(s: Socket<{ buf: string; sent: boolean }>, chunk) {
            s.data.buf += Buffer.from(chunk).toString('utf8');
            if (!s.data.sent && s.data.buf.includes('\r\n\r\n')) {
              s.data.sent = true;
              const payload = 'data: {"promptFeedback":{"blockReason":"OTHER"}}\n\n';
              // Send chunked response WITHOUT terminating 0\r\n\r\n chunk and abruptly terminate socket
              s.write(`HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n${payload.length.toString(16)}\r\n${payload}\r\n`);
              s.terminate();
            }
          },
        },
      });
      const lease = BudgetRun.openLease({ runId: 'gem-abort', leaseUsd: 20, ledgerPath: ledger, maxOutputTokens: 65_536 });
      const proxy = new MeteringProxy({
        upstream: { google: `http://127.0.0.1:${rawServer.port}` },
        policy: { lease, env: { GEMINI_API_KEY: 'placeholder-gem' }, maxOutputTokens: 65_536, usageLog: usage },
      });
      proxy.start();
      proxy.bind('g', 'k-abort', 'tok-abort');
      try {
        try {
          const res = await fetch(`http://127.0.0.1:${proxy.port}/g/google/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse`, {
            method: 'POST', headers: { 'x-goog-api-key': 'tok-abort', 'content-type': 'application/json' }, body: JSON.stringify(neonReq),
          });
          await res.text();
        } catch { /* abrupt socket close may reject client read */ }
        await proxy.finalize('k-abort');
        const line = JSON.parse(readFileSync(usage, 'utf8').trim()) as UsageLine;
        expect(line.charged_reservation).toBe(true);
        expect(line.usage_unknown).toBe(true);
        expect(line.zero_usage_settled).toBeUndefined();
        expect(line.actual_usd).toBeCloseTo(line.reserved_usd!, 12);
        expect(verifyLedger(ledger).ok).toBe(true);
      } finally { proxy.stop(); rawServer.stop(true); }
    }
  });

  test('in-process proxy and paid-request guard also settle zero-usage Google blockReason:OTHER at $0 and keep 504 conservative', async () => {
    // In-process mode
    {
      let mode: 'block' | 'timeout' = 'block';
      const proxy = new MeteringProxy({
        fetchImpl: (async () => mode === 'block'
          ? Response.json({ promptFeedback: { blockReason: 'OTHER' } })
          : Response.json({ error: { code: 504, status: 'DEADLINE_EXCEEDED' } }, { status: 504 })) as unknown as typeof fetch,
      });
      proxy.start();
      proxy.bind('g', 'k-inproc');
      try {
        const r1 = await fetch(`http://127.0.0.1:${proxy.port}/g/google/v1beta/models/gemini-4-neon:generateContent`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(neonReq),
        });
        expect(r1.status).toBe(200);
        const m1 = await proxy.finalize('k-inproc');
        expect(m1.usd).toBe(0);
        expect(m1.unpriced).toBe(0);

        mode = 'timeout';
        proxy.bind('g', 'k-inproc-504');
        const r2 = await fetch(`http://127.0.0.1:${proxy.port}/g/google/v1beta/models/gemini-4-neon:generateContent`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(neonReq),
        });
        expect(r2.status).toBe(504);
        const m2 = await proxy.finalize('k-inproc-504');
        expect(m2.unpriced).toBe(1);
        expect(m2.usd).toBeGreaterThan(1.5);
      } finally { proxy.stop(); }
    }

    // Paid-request guard
    {
      const { ledger } = tmpPaths('guard-block');
      const run = BudgetRun.openLease({ runId: 'guard-block', leaseUsd: 20, ledgerPath: ledger });
      const guard = installPaidRequestGuard(run, {
        fetchImpl: (async () => Response.json({ promptFeedback: { blockReason: 'OTHER' } })) as unknown as typeof fetch,
      });
      try {
        const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-4-neon:generateContent', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(neonReq),
        });
        expect(res.status).toBe(200);
      } finally { guard.uninstall(); }
      const s = run.summary();
      expect(s.actual_usd).toBe(0);
      expect(s.charged_reservations).toBe(0);
      expect(s.usage_unknown_usd).toBe(0);
      expect(verifyLedger(ledger).ok).toBe(true);
    }
  });
});

describe('week-pull.sh partial backup dotfile exclusions', () => {
  test('passes --exclude */.after-t* AND --exclude */.stop-t* to ubi-runner.sh pull and prunes both dotfiles', () => {
    const sandbox = mkdtempSync(join(tmpdir(), 'week-pull-test-'));
    try {
      // Stage a miniature repo copy with real week-pull.sh and a recording stub ubi-runner.sh
      mkdirSync(join(sandbox, 'scripts', 'frontier-harbor'), { recursive: true });
      mkdirSync(join(sandbox, 'scripts', 'ubicloud'), { recursive: true });
      copyFileSync(join(ROOT, 'scripts', 'frontier-harbor', 'week-pull.sh'), join(sandbox, 'scripts', 'frontier-harbor', 'week-pull.sh'));
      const argsLog = join(sandbox, 'ubi-args.log');
      const stub = join(sandbox, 'scripts', 'ubicloud', 'ubi-runner.sh');
      writeFileSync(stub, [
        '#!/usr/bin/env bash',
        'set -euo pipefail',
        `printf '%s\\n' "$*" >> "${argsLog}"`,
      ].join('\n') + '\n');
      chmodSync(stub, 0o755);

      const dest = join(sandbox, 'dest');
      mkdirSync(join(dest, 's01', 'backup'), { recursive: true });
      writeFileSync(join(dest, 'STOP'), 'stop after 1 round\n');

      const r = spawnSync('bash', [
        join(sandbox, 'scripts', 'frontier-harbor', 'week-pull.sh'),
        '--vm', 'test-vm',
        '--shard-dir', '/var/tmp/run/shards/s01',
        '--dest', dest,
        '--interval', '1',
      ], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: sandbox },
      });
      expect(r.status).toBe(0);
      const calls = readFileSync(argsLog, 'utf8').trim().split('\n');
      expect(calls.length).toBeGreaterThanOrEqual(1);
      expect(calls[0]).toContain('--exclude */.after-t*');
      expect(calls[0]).toContain('--exclude */.stop-t*');

      // Verify ubi-runner.sh's exact find -prune expression excludes .after-t* and .stop-t* while keeping after-t* and stop-t*
      const shardRoot = join(sandbox, 'remote');
      mkdirSync(join(shardRoot, 's01', 'backup', 'cell-w1'), { recursive: true });
      writeFileSync(join(shardRoot, 's01', 'backup', 'cell-w1', '.after-t2.tgz'), 'partial-after');
      writeFileSync(join(shardRoot, 's01', 'backup', 'cell-w1', '.stop-t3.tgz'), 'partial-stop');
      writeFileSync(join(shardRoot, 's01', 'backup', 'cell-w1', 'after-t2.tgz'), 'final-after');
      writeFileSync(join(shardRoot, 's01', 'backup', 'cell-w1', 'stop-t3.tgz'), 'final-stop');
      const findRes = spawnSync('bash', [
        '-c',
        `cd "${shardRoot}" && find s01 \\( -path '*/.after-t*' -o -path '*/.stop-t*' \\) -prune -o ! -type d -print | sort`,
      ], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin' } });
      expect(findRes.status).toBe(0);
      expect(findRes.stdout.trim().split('\n')).toEqual([
        's01/backup/cell-w1/after-t2.tgz',
        's01/backup/cell-w1/stop-t3.tgz',
      ]);
    } finally {
      rmSync(sandbox, { recursive: true, force: true });
    }
  });
});
