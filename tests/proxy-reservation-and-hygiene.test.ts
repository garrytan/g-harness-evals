// Keyless unit and loopback integration tests for:
//  1) MeteringProxy input-token reservation bounds (pricing base64 encrypted thinking signatures at 1 token/4 bytes
//     for Anthropic thinking.signature / redacted_thinking.data, Google thoughtSignature / thought_signature, and
//     OpenRouter google-gemini-v1 data, bounding remaining JSON with max(o200k_base, cl100k_base) * 1.35 plus
//     cross-tokenizer floors, and respecting configured output caps without under-reserving real uncached cost).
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
  extractEncryptedThinking,
  geminiStreamIncomplete,
  installPaidRequestGuard,
  priceRequest,
  readLedger,
  reservationUsd,
  SIGNATURE_BYTES_PER_TOKEN,
  stripEncryptedThinking,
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

      // Input reservation prices 178 KiB encrypted thinking signature at 1 token/4 base64 bytes (~45.6k tokens,
      // covering decrypted thinking replay) and uses max(o200k_base, cl100k_base) * 1.35 + floors on the prompt:
      //  - Old formula (1.0 tok/raw byte incl. signature): (~740,000 * $5/1M) + $2.56 = ~$6.26
      //  - New formula: ~300k-340k tokens * $5/1M + $2.56 = ~$4.06-$4.26 (>50% lower input reservation)
      //  - Strictly above real uncached worst case for 245,682 input + 128k output ($1.2284 + $2.56 = $3.7884)!
      const rawBytes = Buffer.byteLength(up.seen[0]!.raw);
      const billedBytes = billedRequestBytes(reqBody, up.seen[0]!.raw, 'anthropic');
      expect(rawBytes - billedBytes).toBeGreaterThanOrEqual(182_000);
      const oldInputUsd = (rawBytes + 64) * 5 / 1e6;
      const newInputUsd = line.reserved_usd! - 2.56;
      expect(newInputUsd).toBeLessThan(oldInputUsd * 0.50); // >50% input reservation reduction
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
    expect(stripEncryptedThinking(body, 'anthropic')).toBe(body);
    expect(billedRequestBytes(body, raw, 'anthropic')).toBe(Buffer.byteLength(raw));
    const p = priceRequest('https://api.anthropic.com/v1/messages', body)!;
    expect(boundedInputTokens(p, body, raw)).toBeGreaterThanOrEqual(Buffer.byteLength(raw));
  });

  test('token-dense adversarial prompts (1+, +-, a1, digits, random base64, CJK) never under-reserve or breach tight budget caps', async () => {
    const denseCases: Array<[string, string, unknown]> = [
      ['openai 1+', 'https://api.openai.com/v1/chat/completions', { model: 'gpt-6.1-sol', max_completion_tokens: 1, messages: [{ role: 'user', content: '1+'.repeat(15_000) }] }],
      ['anthropic +-', 'https://api.anthropic.com/v1/messages', { model: 'claude-opus-5-5', max_tokens: 1, messages: [{ role: 'user', content: '+-'.repeat(15_000) }] }],
      ['anthropic a1', 'https://api.anthropic.com/v1/messages', { model: 'claude-opus-5-5', max_tokens: 1, messages: [{ role: 'user', content: 'a1'.repeat(15_000) }] }],
      ['gemini digits', 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-neon:generateContent', { contents: [{ role: 'user', parts: [{ text: '01234567'.repeat(3_750) }] }], generationConfig: { maxOutputTokens: 1, thinkingConfig: { thinkingBudget: 0 } } }],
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
    // Gemini 3.1 Pro has a 2x long-prompt tier above 200,000 tokens; 250 KB signature priced at 1 tok/4 base64 bytes
    // reserves ~62,500 tokens (covering decrypted thinking replay while staying far below the 200k long-prompt tier!)
    const sigTokens = Math.ceil(sig.length / SIGNATURE_BYTES_PER_TOKEN);
    const pCamel = priceRequest('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-pro-preview:generateContent', geminiCamel)!;
    const boundedCamel = boundedInputTokens(pCamel, geminiCamel);
    expect(pCamel.inputTokens).toBeGreaterThanOrEqual(sigTokens);
    expect(pCamel.inputTokens).toBeLessThan(sigTokens + 200);
    expect(boundedCamel).toBeGreaterThanOrEqual(sigTokens);
    expect(boundedCamel).toBeLessThan(sigTokens + 500);
    expect(boundedCamel).toBeLessThan(200_000);
    // $2/1M * ~62.7k input (~$0.125) + $12/1M * 6,144 output ($0.074) ≈ $0.20 (vs ~$1.11 at 1 tok/raw byte crossing >200k tier!)
    expect(reservationUsd({ ...pCamel, inputTokens: boundedCamel })).toBeLessThan(0.22);

    const pSnake = priceRequest('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-pro-preview:generateContent', geminiSnake)!;
    expect(boundedInputTokens(pSnake, geminiSnake)).toBeGreaterThanOrEqual(sigTokens);
    expect(boundedInputTokens(pSnake, geminiSnake)).toBeLessThan(sigTokens + 500);

    // Adversarial tool argument named thoughtSignature inside functionCall.args MUST remain billed at full rate
    const adversarial = {
      contents: [
        { role: 'model', parts: [{ functionCall: { name: 'echo', args: { thoughtSignature: sig } } }] },
      ],
      generationConfig: { maxOutputTokens: 1024, thinkingConfig: { thinkingBudget: 0 } },
    };
    const rawAdv = JSON.stringify(adversarial);
    expect(stripEncryptedThinking(adversarial, 'gemini')).toBe(adversarial);
    expect(billedRequestBytes(adversarial, rawAdv, 'gemini')).toBe(Buffer.byteLength(rawAdv));
    const pAdv = priceRequest('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-pro-preview:generateContent', adversarial)!;
    expect(boundedInputTokens(pAdv, adversarial, rawAdv)).toBeGreaterThanOrEqual(250_000);

    // OpenRouter translated Gemini reasoning_details (google-gemini-v1) prices encrypted data at 1 tok/4 bytes; other formats stay full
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
    expect(boundedInputTokens(pOr, openrouterBody)).toBeGreaterThanOrEqual(sigTokens);
    expect(boundedInputTokens(pOr, openrouterBody)).toBeLessThan(sigTokens + 500);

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
    expect(stripEncryptedThinking(openrouterOther, 'openrouter')).toBe(openrouterOther);

    // Loopback proxy test verifying Google thoughtSignature is forwarded intact upstream while reservation stays 4x below raw bytes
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
      // 4,096 combined output ($0.061 at $15/1M) + ~62.7k encrypted-signature input ($0.188 at $3/1M) ≈ $0.25 (NOT $0.84 from 250k raw bytes)
      expect(line.reserved_usd!).toBeLessThan(0.27);
      expect(line.reserved_usd!).toBeGreaterThanOrEqual(line.actual_usd!);
      expect(verifyLedger(ledger).ok).toBe(true);
    } finally {
      proxy.stop();
      up.stop();
    }
  });

  test('Pass 1 regressions: cl100k_base embeddings, literal <|endoftext|>, redacted_thinking.data, multi-MB BPE cap, and stale Gemini SSE usage', async () => {
    // 1. text-embedding-3-small (cl100k_base) with " fyrir".repeat(350) (1,050 actual cl100k tokens) must reserve >= 1,050
    const embBody = { model: 'text-embedding-3-small', input: ' fyrir'.repeat(350) };
    const embPrice = priceRequest('https://api.openai.com/v1/embeddings', embBody)!;
    const embBound = boundedInputTokens(embPrice, embBody, JSON.stringify(embBody));
    expect(embBound).toBeGreaterThanOrEqual(1_050);

    // 2. Literal special-token spellings like <|endoftext|> must NOT throw during tokenization and forward verbatim
    const specialBody = {
      model: 'claude-opus-5-5',
      max_tokens: 64,
      messages: [{ role: 'user', content: 'Explain what <|endoftext|>, <|fim_prefix|>, and <|endofprompt|> mean.' }],
    };
    const specialPrice = priceRequest('https://api.anthropic.com/v1/messages', specialBody)!;
    expect(boundedInputTokens(specialPrice, specialBody, JSON.stringify(specialBody))).toBeGreaterThan(64);
    {
      const { ledger, usage } = tmpPaths('special-tok');
      const up = fakeHttp(() => Response.json({
        id: 'msg_sp', type: 'message', role: 'assistant', content: [{ type: 'text', text: 'explained' }],
        model: 'claude-opus-5-5', stop_reason: 'end_turn', usage: { input_tokens: 20, output_tokens: 5 },
      }));
      const lease = BudgetRun.openLease({ runId: 'special-tok', leaseUsd: 1, ledgerPath: ledger, maxOutputTokens: 128 });
      const proxy = new MeteringProxy({
        upstream: { anthropic: up.url },
        policy: { lease, env: { ANTHROPIC_API_KEY: 'placeholder-ant' }, maxOutputTokens: 128, usageLog: usage },
      });
      proxy.start();
      proxy.bind('s', 'k-sp', 'tok-sp');
      try {
        const res = await fetch(`http://127.0.0.1:${proxy.port}/s/anthropic/v1/messages`, {
          method: 'POST', headers: { 'x-api-key': 'tok-sp', 'content-type': 'application/json' },
          body: JSON.stringify(specialBody),
        });
        expect(res.status).toBe(200);
        await res.text();
        await proxy.finalize('k-sp');
        expect(up.seen[0]!.body.messages[0].content).toContain('<|endoftext|>');
      } finally { proxy.stop(); up.stop(); }
    }

    // 3. Anthropic omitted thinking (empty thinking string + signature) and redacted_thinking.data share the 1 tok/4 byte floor
    const encBlob = 'E'.repeat(40_000);
    const omittedAndRedacted = {
      model: 'claude-opus-5-5',
      max_tokens: 128,
      messages: [
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: '', signature: encBlob },
            { type: 'redacted_thinking', data: encBlob },
          ],
        },
      ],
    };
    const extracted = extractEncryptedThinking(omittedAndRedacted, 'anthropic');
    expect(extracted.signatureBytes).toBe(80_000);
    const pEnc = priceRequest('https://api.anthropic.com/v1/messages', omittedAndRedacted)!;
    const bEnc = boundedInputTokens(pEnc, omittedAndRedacted);
    expect(bEnc).toBeGreaterThanOrEqual(20_000);
    expect(bEnc).toBeLessThan(21_000);

    // 4. Multi-MB payload (>1 MiB BPE cap) bypasses BPE on tail bytes past 1 MiB and prices the tail at 1 token/byte
    const line = 'export function step(x: number) { return x + 1; }\n'; // 50 bytes (51 in JSON)
    const atCapBody = { model: 'claude-opus-5-5', max_tokens: 64, messages: [{ role: 'user', content: line.repeat(30_000) }] }; // ~1.53 MiB
    const overCapBody = { model: 'claude-opus-5-5', max_tokens: 64, messages: [{ role: 'user', content: line.repeat(32_000) }] }; // ~1.63 MiB
    const atCapBound = boundedInputTokens(priceRequest('https://api.anthropic.com/v1/messages', atCapBody)!, atCapBody);
    const overCapBound = boundedInputTokens(priceRequest('https://api.anthropic.com/v1/messages', overCapBody)!, overCapBody);
    // Past the 1 MiB BPE cap (where bpeEst dominates crossFloor), each extra JSON byte adds exactly 1 token without BPE
    expect(overCapBound - atCapBound).toBe(Buffer.byteLength(JSON.stringify(overCapBody)) - Buffer.byteLength(JSON.stringify(atCapBody)));

    // 4b. Voyage rerank bills query once per document: dense query * documents.length must never under-reserve
    const rerankBody = { model: 'rerank-2.5', query: 'a '.repeat(500), documents: ['short doc one', 'short doc two'] };
    const rerankPrice = priceRequest('https://api.voyageai.com/v1/rerank', rerankBody)!;
    const rerankBound = boundedInputTokens(rerankPrice, rerankBody, JSON.stringify(rerankBody));
    expect(rerankBound).toBeGreaterThanOrEqual(1_050);

    // 4c. Large inline base64 image payloads (>=256 unbroken base64 chars) reserve at 1 token/byte without BPE slowdown
    const fakeImg = Array.from({ length: 120_000 }, (_, i) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'[(i * 29 + 7) % 64]).join('');
    const imgBody = {
      model: 'claude-opus-5-5',
      max_tokens: 64,
      messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: fakeImg } }] }],
    };
    const imgBound = boundedInputTokens(priceRequest('https://api.anthropic.com/v1/messages', imgBody)!, imgBody);
    expect(imgBound).toBeGreaterThanOrEqual(120_000);

    // 4d. Small inline images (ten 32x32 PNGs at 244 base64 chars each) reserve >= 2,580 Gemini image tokens
    const tinyPng = 'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAACXBIWXMAAAsTAAALEwEAmpwYAAAA' + 'A'.repeat(168);
    expect(tinyPng.length).toBe(244);
    const tinyGemBody = {
      contents: [{ role: 'user', parts: Array.from({ length: 10 }, () => ({ inlineData: { mimeType: 'image/png', data: tinyPng } })) }],
      generationConfig: { maxOutputTokens: 1, thinkingConfig: { thinkingBudget: 0 } },
    };
    const tinyGemPrice = priceRequest('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent', tinyGemBody)!;
    expect(boundedInputTokens(tinyGemPrice, tinyGemBody)).toBeGreaterThanOrEqual(2_580);

    // 5. Gemini SSE stream where chunk 2 adds generated text + finishReason WITHOUT camelCase usageMetadata (including
    //    unpriceable snake_case usage_metadata) must be flagged incomplete so stale chunk 1 usage is never settled
    const staleSse = [
      'data: ' + JSON.stringify({ candidates: [{ content: { parts: [{ text: 'hi' }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 1, totalTokenCount: 11 } }),
      'data: ' + JSON.stringify({ candidates: [{ content: { parts: [{ text: ' much longer answer omitted from usage' }] }, finishReason: 'STOP' }] }),
    ].join('\n\n') + '\n\n';
    expect(geminiStreamIncomplete(staleSse)).toBe('the terminal Gemini stream chunk added output after the last usageMetadata');
    const snakeTerminalSse = [
      'data: ' + JSON.stringify({ candidates: [{ content: { parts: [{ text: 'hi' }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 1, totalTokenCount: 11 } }),
      'data: ' + JSON.stringify({ candidates: [{ content: { parts: [{ text: ' 200 more tokens' }] }, finishReason: 'STOP' }], usage_metadata: { prompt_token_count: 10, candidates_token_count: 200 } }),
    ].join('\n\n') + '\n\n';
    expect(geminiStreamIncomplete(snakeTerminalSse)).toBe('the terminal Gemini stream chunk added output after the last usageMetadata');
    // Multi-candidate Gemini stream where candidate 0 finished but candidate 1 emitted partial text without finishReason
    const multiCandIncomplete = [
      'data: ' + JSON.stringify({ candidates: [{ index: 0, content: { parts: [{ text: 'done' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 4 } }),
      'data: ' + JSON.stringify({ candidates: [{ index: 1, content: { parts: [{ text: 'partial' }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 9 } }),
    ].join('\n\n') + '\n\n';
    expect(geminiStreamIncomplete(multiCandIncomplete)).toBe('the end of the stream came before a candidate finishReason');

    // End-to-end paid-request guard charges conservative reservation on stale terminal chunk (not 1-token chunk 1 usage)
    const { ledger: gLedger } = tmpPaths('stale-gem-guard');
    const gRun = BudgetRun.openLease({ runId: 'test-stale-gem', leaseUsd: 5, ledgerPath: gLedger });
    const guard = installPaidRequestGuard(gRun, {
      fetchImpl: (async () => new Response(staleSse, { status: 200, headers: { 'content-type': 'text/event-stream' } })) as unknown as typeof fetch,
    });
    try {
      const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'write a story' }] }], generationConfig: { maxOutputTokens: 2048, thinkingConfig: { thinkingBudget: 0 } } }),
      });
      await res.text();
    } finally {
      guard.uninstall();
    }
    // Reservation for 2048 output tokens at $15/1M is ~$0.0307; stale chunk 1 usage would have been ~$0.000035
    expect(gRun.summary().actual_usd).toBeGreaterThan(0.03);
    expect(gRun.summary().charged_reservations).toBe(1);
    expect(verifyLedger(gLedger).ok).toBe(true);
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
        expect(line.reserved_usd!).toBeGreaterThan(0.98);
        expect(line.reserved_usd!).toBeLessThan(1.05);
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
    // Non-zero per-modality detail counts or uninterpretable usageMetadata MUST reject $0 settlement (fail closed)
    expect(unbilledAnswer('google', 200, { promptFeedback: { blockReason: 'SAFETY' }, usageMetadata: { promptTokensDetails: [{ modality: 'TEXT', tokenCount: 32 }] } }, '')).toBeNull();
    expect(unbilledAnswer('google', 200, { promptFeedback: { blockReason: 'SAFETY' }, usageMetadata: { candidatesTokensDetails: [{ modality: 'TEXT', tokenCount: 1 }] } }, '')).toBeNull();
    expect(unbilledAnswer('google', 200, { promptFeedback: { blockReason: 'SAFETY' }, usageMetadata: { promptTokenCount: '12' } }, '')).toBeNull();
    expect(unbilledAnswer('google', 200, { promptFeedback: { blockReason: 'SAFETY' }, usageMetadata: { promptTokenCount: ' ' } }, '')).toBeNull();
    expect(unbilledAnswer('google', 200, { promptFeedback: { blockReason: 'SAFETY' }, usageMetadata: { promptTokenCount: '' } }, '')).toBeNull();
    expect(unbilledAnswer('google', 200, { promptFeedback: { blockReason: 'SAFETY' }, usageMetadata: 'unexpected' }, '')).toBeNull();
    expect(unbilledAnswer('google', 200, { promptFeedback: { blockReason: 'SAFETY' }, usageMetadata: [] }, '')).toBeNull();
    expect(unbilledAnswer('google', 200, { promptFeedback: { blockReason: 'SAFETY' }, usageMetadata: { promptTokenCount: true } }, '')).toBeNull();
    expect(unbilledAnswer('google', 200, { promptFeedback: { blockReason: 'SAFETY' }, usageMetadata: { promptTokenCount: null } }, '')).toBeNull();
    expect(unbilledAnswer('google', 200, { promptFeedback: { blockReason: 'SAFETY' }, usageMetadata: { promptTokenCount: false } }, '')).toBeNull();
    expect(unbilledAnswer('google', 200, { promptFeedback: { blockReason: 'SAFETY' }, usageMetadata: { totalTokenCount: ['27'] } }, '')).toBeNull();
    expect(unbilledAnswer('google', 200, { promptFeedback: { blockReason: 'SAFETY' }, usageMetadata: { promptTokenCount: [null] } }, '')).toBeNull();
    expect(unbilledAnswer('google', 200, { promptFeedback: { blockReason: 'SAFETY' }, usageMetadata: { promptTokensDetails: ['malformed'] } }, '')).toBeNull();
    // Explicitly zero per-modality detail counts + trafficType string still settle $0 cleanly
    expect(unbilledAnswer('google', 200, { promptFeedback: { blockReason: 'SAFETY' }, usageMetadata: { promptTokenCount: 0, totalTokenCount: 0, trafficType: 'ON_DEMAND', promptTokensDetails: [{ modality: 'TEXT', tokenCount: 0 }] } }, '')).toEqual({ type: 'blockReason:SAFETY', zero_usage_settled: 'prompt_block' });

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
        expect(m2.usd).toBeGreaterThan(0.98);
        expect(m2.usd).toBeLessThan(1.05);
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

describe('Gemini 4 Neon combined maxOutputTokens + thinkingBudget reservation bounds', () => {
  const NEON_URL = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse';

  test('priceRequest respects combined maxOutputTokens across small/large caps, thinkingLevel, thinkingBudget, and omitted cap', () => {
    const baseContents = [{ role: 'user', parts: [{ text: 'Fix the billing worker idempotency bug.' }] }];
    const pSmall = priceRequest(NEON_URL, {
      contents: baseContents,
      generationConfig: { maxOutputTokens: 8_192, thinkingConfig: { thinkingLevel: 'HIGH', includeThoughts: true } },
    })!;
    expect(pSmall.maxOutputTokens).toBe(8_192);
    expect(reservationUsd(pSmall)).toBeCloseTo((pSmall.inputTokens * 3 + 8_192 * 15) / 1e6, 9);
    expect(reservationUsd(pSmall)).toBeLessThan(0.15);

    const pMed = priceRequest(NEON_URL, {
      contents: baseContents,
      generationConfig: { maxOutputTokens: 32_768, thinkingConfig: { thinkingLevel: 'HIGH' } },
    })!;
    expect(pMed.maxOutputTokens).toBe(32_768);
    expect(reservationUsd(pMed)).toBeCloseTo((pMed.inputTokens * 3 + 32_768 * 15) / 1e6, 9);

    const pLarge = priceRequest(NEON_URL, {
      contents: baseContents,
      generationConfig: { maxOutputTokens: 65_536, thinkingConfig: { thinkingLevel: 'XHIGH' } },
    })!;
    expect(pLarge.maxOutputTokens).toBe(65_536);

    // Omitted maxOutputTokens reserves Google's 65,536 synchronous ceiling once (never 131,072).
    const pOmitted = priceRequest(NEON_URL, {
      contents: baseContents,
      generationConfig: { thinkingConfig: { thinkingLevel: 'HIGH' } },
    })!;
    expect(pOmitted.maxOutputTokens).toBe(65_536);

    // Explicit thinkingBudget <= maxOutputTokens stays at maxOutputTokens; thinkingBudget > maxOutputTokens raises fail-closed.
    expect(priceRequest(NEON_URL, {
      contents: baseContents,
      generationConfig: { maxOutputTokens: 8_192, thinkingConfig: { thinkingBudget: 0 } },
    })!.maxOutputTokens).toBe(8_192);
    expect(priceRequest(NEON_URL, {
      contents: baseContents,
      generationConfig: { maxOutputTokens: 8_192, thinkingConfig: { thinkingBudget: -1 } },
    })!.maxOutputTokens).toBe(8_192);
    expect(priceRequest(NEON_URL, {
      contents: baseContents,
      generationConfig: { maxOutputTokens: 8_192, thinkingConfig: { thinkingBudget: 2_048 } },
    })!.maxOutputTokens).toBe(8_192);
    expect(priceRequest(NEON_URL, {
      contents: baseContents,
      generationConfig: { maxOutputTokens: 8_192, thinkingConfig: { thinkingBudget: 24_576 } },
    })!.maxOutputTokens).toBe(24_576);
    expect(priceRequest(NEON_URL, {
      contents: baseContents,
      generationConfig: { thinkingConfig: { thinkingBudget: 100_000 } },
    })!.maxOutputTokens).toBe(100_000);
  });

  test('MeteringProxy on Gemini 4 Neon with --max-output-tokens 8192 eliminates $1.12-$1.85 over-reservation while staying fail-closed', async () => {
    const { ledger, usage } = tmpPaths('neon-8192');
    const up = fakeHttp(() => Response.json({
      candidates: [{ content: { role: 'model', parts: [{ text: 'done' }] }, finishReason: 'STOP' }],
      usageMetadata: {
        promptTokenCount: 40_000,
        cachedContentTokenCount: 35_000,
        candidatesTokenCount: 1_192,
        thoughtsTokenCount: 7_000,
        totalTokenCount: 48_192,
      },
      modelVersion: 'gemini-4-neon',
    }));
    // Tight lease ($1.85) with $0.58 already settled -> $1.27 remaining.
    // Previously a 40k-token Neon call with maxOutputTokens=8192 reserved ~$1.28-$1.35 and died with HTTP 402.
    const lease = BudgetRun.openLease({ runId: 'neon-probe-d', leaseUsd: 1.85, ledgerPath: ledger, maxOutputTokens: 8_192 });
    const prior = lease.reserve(0.58, 'google:gemini-4-neon prior turns');
    lease.settle(prior, { usd: 0.58, input_tokens: 300_000, output_tokens: 10_000 });

    const proxy = new MeteringProxy({
      upstream: { google: up.url },
      policy: { lease, env: { GEMINI_API_KEY: 'placeholder-gem' }, maxOutputTokens: 8_192, usageLog: usage },
    });
    proxy.start();
    proxy.bind('g', 'k-neon', 'tok-neon', ['google:gemini-4-neon']);
    try {
      const promptBody = {
        systemInstruction: { parts: [{ text: 'You are Pi, a coding assistant.\n'.repeat(40) }] },
        contents: Array.from({ length: 8 }, (_, i) => ({
          role: i % 2 === 0 ? 'user' : 'model',
          parts: [
            { text: 'export function processCharge(event) { return event.idempotencyKey; }\n'.repeat(90) },
            ...(i % 2 === 1 ? [{ thought: true, text: 'plan', thoughtSignature: 'S'.repeat(4_000) }] : []),
          ],
        })),
        generationConfig: { maxOutputTokens: 8_192, thinkingConfig: { thinkingLevel: 'HIGH', includeThoughts: true } },
      };
      const r1 = await fetch(`http://127.0.0.1:${proxy.port}/g/google/v1beta/models/gemini-4-neon:generateContent`, {
        method: 'POST',
        headers: { 'x-goog-api-key': 'tok-neon', 'content-type': 'application/json' },
        body: JSON.stringify(promptBody),
      });
      expect(r1.status).toBe(200);
      await r1.text();

      // Omitted maxOutputTokens inherits proxy cap (8,192) and reserves cleanly without +65,536 surcharge.
      const r2 = await fetch(`http://127.0.0.1:${proxy.port}/g/google/v1beta/models/gemini-4-neon:generateContent`, {
        method: 'POST',
        headers: { 'x-goog-api-key': 'tok-neon', 'content-type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: 'ping' }] }],
          generationConfig: { thinkingConfig: { thinkingLevel: 'HIGH' } },
        }),
      });
      expect(r2.status).toBe(200);
      await r2.text();
      expect(up.seen[1]!.body.generationConfig.maxOutputTokens).toBe(8_192);

      await proxy.finalize('k-neon');
      const lines = readFileSync(usage, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as UsageLine);
      expect(lines).toHaveLength(2);
      // Turn 1: 40k input + 8,192 max output worst-case reserves ~$0.25-$0.35 (never $1.28+) and covers full 8,192 actual output.
      expect(lines[0]!.reserved_usd!).toBeGreaterThanOrEqual(lines[0]!.actual_usd!);
      expect(lines[0]!.reserved_usd!).toBeLessThan(0.45);
      // Turn 2: tiny prompt + 8,192 output reserves ~$0.123-$0.14 (never $1.12+).
      expect(lines[1]!.reserved_usd!).toBeGreaterThanOrEqual(8_192 * 15 / 1e6);
      expect(lines[1]!.reserved_usd!).toBeLessThan(0.15);

      // Fail-closed check: a lease with only $0.10 remaining MUST still refuse an 8,192-output request ($0.12288 worst-case output).
      const { ledger: tightLedger, usage: tightUsage } = tmpPaths('neon-fail-closed');
      const tightLease = BudgetRun.openLease({ runId: 'neon-tight', leaseUsd: 0.10, ledgerPath: tightLedger, maxOutputTokens: 8_192 });
      const tightProxy = new MeteringProxy({
        upstream: { google: up.url },
        policy: { lease: tightLease, env: { GEMINI_API_KEY: 'placeholder-gem' }, maxOutputTokens: 8_192, usageLog: tightUsage },
      });
      tightProxy.start();
      tightProxy.bind('g', 'k-tight', 'tok-tight', ['google:gemini-4-neon']);
      try {
        const beforeCount = up.seen.length;
        const rRefused = await fetch(`http://127.0.0.1:${tightProxy.port}/g/google/v1beta/models/gemini-4-neon:generateContent`, {
          method: 'POST',
          headers: { 'x-goog-api-key': 'tok-tight', 'content-type': 'application/json' },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
            generationConfig: { maxOutputTokens: 8_192, thinkingConfig: { thinkingLevel: 'HIGH' } },
          }),
        });
        expect(rRefused.status).toBe(402);
        expect(up.seen.length).toBe(beforeCount);
      } finally {
        tightProxy.stop();
      }
      expect(verifyLedger(ledger).ok).toBe(true);
    } finally {
      proxy.stop();
      up.stop();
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
