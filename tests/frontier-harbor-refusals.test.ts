// Keyless check of refusals.ts: each harness's own refusal marker is found, and a trial without one is not.
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GOOGLE_PROXY_FINISH_REASONS, isGoogleProxyRefusal, MARKERS, scanRefusals } from '../scripts/frontier-harbor/refusals.ts';

const tmp = mkdtempSync(join(tmpdir(), 'frontier-refusals-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('refusals.ts', () => {
  test('every harness marker lists its trial, wherever under agent/ or in exception.txt it sits', () => {
    const rows: object[] = [];
    const put = (id: string, grade: string, file: string | null, text: string) => {
      const dir = join(tmp, 'trials', id);
      mkdirSync(join(dir, 'harbor', 'agent', 'sessions'), { recursive: true });
      if (file) writeFileSync(join(dir, 'harbor', file), text);
      rows.push({ trial_id: 'r/' + id, cell: id.split('-')[0], grade, paths: { trial_dir: 'trials/' + id } });
    };
    put('cc-1', 'fail', 'exception.txt', 'AgentSafetyRefusalError: refused');
    put('hermes-1', 'fail', 'agent/hermes.txt', "Anthropic's safety filter refused this request, so the model didn't answer.");
    put('openclaw-1', 'fail', 'agent/sessions/log.jsonl', 'error=The provider refused this request (category: bio).');
    put('pi-1', 'pass', 'agent/pi.txt', '{"stopReason":"error","rawStopReason":"refusal"}');
    put('pi-2', 'pass', 'agent/pi.txt', 'I wonder if nh3 could be used as a secondary safety filter for cleaned HTML');
    put('cc-2', 'pass', null, '');
    writeFileSync(join(tmp, 'trials.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
    const s = scanRefusals([tmp]);
    expect(s.trial_ids).toEqual(['r/cc-1', 'r/hermes-1', 'r/openclaw-1', 'r/pi-1']);
    expect(s.by_cell).toEqual({ cc: { trials: 1, pass: 0, fail: 1 }, hermes: { trials: 1, pass: 0, fail: 1 }, openclaw: { trials: 1, pass: 0, fail: 1 }, pi: { trials: 1, pass: 1, fail: 0 } });
    expect(Object.keys(MARKERS)).toHaveLength(4);
  });

  test('skips dangling symlinks, directory symlink cycles, and symlinks pointing outside the trial dir', () => {
    const dir = mkdtempSync(join(tmpdir(), 'frontier-refusals-symlinks-'));
    try {
      const hostSecret = join(dir, 'host-secret.txt');
      writeFileSync(hostSecret, 'AgentSafetyRefusalError: host file outside trial');
      const trialRoot = join(dir, 'trials', 'sym-1', 'harbor');
      mkdirSync(join(trialRoot, 'agent'), { recursive: true });
      symlinkSync('/nonexistent/target/file', join(trialRoot, 'agent', 'dangling.txt'));
      symlinkSync('.', join(trialRoot, 'agent', 'loop'));
      symlinkSync(hostSecret, join(trialRoot, 'agent', 'escape.txt'));
      symlinkSync(hostSecret, join(trialRoot, 'exception.txt'));
      const symAgentRoot = join(dir, 'trials', 'sym-2', 'harbor');
      mkdirSync(symAgentRoot, { recursive: true });
      const outsideAgentDir = join(dir, 'outside-agent');
      mkdirSync(outsideAgentDir, { recursive: true });
      writeFileSync(join(outsideAgentDir, 'log.txt'), 'The provider refused this request');
      symlinkSync(outsideAgentDir, join(symAgentRoot, 'agent'));
      writeFileSync(join(dir, 'trials.jsonl'), [
        JSON.stringify({ trial_id: 'r/sym-1', cell: 'cc', grade: 'pass', paths: { trial_dir: 'trials/sym-1' } }),
        JSON.stringify({ trial_id: 'r/sym-2', cell: 'cc', grade: 'pass', paths: { trial_dir: 'trials/sym-2' } }),
      ].join('\n') + '\n');
      const s = scanRefusals([dir]);
      expect(s.trial_ids).toEqual([]);
      expect(s.by_cell).toEqual({});
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('detects Google blockReason:* and finish_reason SAFETY|PROHIBITED_CONTENT directly from proxy-usage.ndjson', () => {
    expect(GOOGLE_PROXY_FINISH_REASONS).toEqual(['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'RECITATION', 'SPII', 'IMAGE_SAFETY']);
    expect(isGoogleProxyRefusal({ provider: 'google', safety_stop: 'finishReason:BLOCKLIST' })).toBe(true);
    expect(isGoogleProxyRefusal({ provider: 'google', finish_reason: 'RECITATION' })).toBe(true);
    expect(isGoogleProxyRefusal({ provider: 'google', safety_stop: 'finishReason:SPII' })).toBe(true);
    expect(isGoogleProxyRefusal({ provider: 'google', finish_reason: 'IMAGE_SAFETY' })).toBe(true);
    // --google-via openrouter logs provider: 'google' with upstream OpenRouter content_filter stop spelling
    expect(isGoogleProxyRefusal({ provider: 'google', finish_reason: 'content_filter' })).toBe(true);
    expect(isGoogleProxyRefusal({ provider: 'google', safety_stop: 'finish_reason:content_filter' })).toBe(true);
    expect(isGoogleProxyRefusal({ provider: 'google', safety_stop: 'blockReason:OTHER' })).toBe(true);
    expect(isGoogleProxyRefusal({ provider: 'google', safety_stop: 'blockReason:SAFETY' })).toBe(true);
    expect(isGoogleProxyRefusal({ provider: 'google', safety_stop: 'blockReason:BLOCK_REASON_UNSPECIFIED' })).toBe(false);
    expect(isGoogleProxyRefusal({ provider: 'google', finish_reason: 'SAFETY' })).toBe(true);
    expect(isGoogleProxyRefusal({ provider: 'google', finish_reason: 'PROHIBITED_CONTENT' })).toBe(true);
    expect(isGoogleProxyRefusal({ provider: 'google', safety_stop: 'finishReason:SAFETY' })).toBe(true);
    expect(isGoogleProxyRefusal({ provider: 'google', safety_stop: 'finishReason:PROHIBITED_CONTENT' })).toBe(true);
    expect(isGoogleProxyRefusal({ provider: 'google', zero_usage_settled: 'prompt_block' })).toBe(true);
    expect(isGoogleProxyRefusal({ provider: 'google', finish_reason: 'STOP' })).toBe(false);
    expect(isGoogleProxyRefusal({ provider: 'google', finish_reason: 'MAX_TOKENS' })).toBe(false);
    expect(isGoogleProxyRefusal({ provider: 'openai', finish_reason: 'SAFETY' })).toBe(false);

    const dir = mkdtempSync(join(tmpdir(), 'frontier-refusals-google-proxy-'));
    try {
      // Trial 1: zero-turn blockReason:OTHER with NO harbor/ directory at all (would be missed by log parsing).
      // Trial 2: finish_reason: SAFETY in <shard>.proxy-usage.ndjson with clean harbor/agent/ logs.
      // Trial 3: finish_reason: PROHIBITED_CONTENT in shards/s03/w1/proxy-usage.ndjson (multi-stage layout).
      // Trial 4: matched by BOTH agent/ log and proxy-usage.ndjson (must only be listed once).
      // Trial 5: normal Google STOP (must NOT be listed).
      // Trial 6: symlinked proxy-usage.ndjson outside dir (must be skipped safely).
      mkdirSync(join(dir, 'trials', 'pi-safety', 'harbor', 'agent'), { recursive: true });
      writeFileSync(join(dir, 'trials', 'pi-safety', 'harbor', 'agent', 'pi.txt'), 'clean log without refusal marker');
      mkdirSync(join(dir, 'trials', 'hermes-both', 'harbor', 'agent'), { recursive: true });
      writeFileSync(join(dir, 'trials', 'hermes-both', 'harbor', 'agent', 'hermes.txt'), 'safety filter refused this request');
      mkdirSync(join(dir, 'shards', 's03', 'w1'), { recursive: true });

      writeFileSync(join(dir, 'proxy-usage.ndjson'), [
        JSON.stringify({ at: '2026-12-08T00:00:00Z', key: 'dna__t1', provider: 'google', route: '/v1beta/models/gemini-4-neon:generateContent', model: 'gemini-4-neon', outcome: 'forwarded', status: 200, actual_usd: 0, safety_stop: 'blockReason:OTHER', zero_usage_settled: 'prompt_block' }),
        JSON.stringify({ at: '2026-12-08T00:00:01Z', key: 'slot:hermes__t4', provider: 'google', route: '/v1beta/models/gemini-4-neon:generateContent', model: 'gemini-4-neon', outcome: 'forwarded', status: 200, actual_usd: 0, safety_stop: 'blockReason:OTHER' }),
        JSON.stringify({ at: '2026-12-08T00:00:02Z', key: 'clean__t5', provider: 'google', route: '/v1beta/models/gemini-4-neon:generateContent', model: 'gemini-4-neon', outcome: 'forwarded', status: 200, actual_usd: 0.05, finish_reason: 'STOP' }),
      ].join('\n') + '\n');

      writeFileSync(join(dir, 's02-pi.proxy-usage.ndjson'), [
        JSON.stringify({ at: '2026-12-08T00:00:03Z', key: 'bio__t2', provider: 'google', route: '/v1beta/models/gemini-4-neon:streamGenerateContent', model: 'gemini-4-neon', outcome: 'forwarded', status: 200, actual_usd: 0.02, finish_reason: 'SAFETY' }),
      ].join('\n') + '\n');

      // Pad across >2 MiB (spanning multiple 1 MiB readSync chunks) with a BLOCKLIST line split across chunk boundaries
      const padLine = JSON.stringify({ at: '2026-12-08T00:00:04Z', key: 'clean__t5', provider: 'google', route: '/v1beta/models/gemini-4-neon:generateContent', model: 'gemini-4-neon', outcome: 'forwarded', status: 200, actual_usd: 0.01, finish_reason: 'STOP', note: 'x'.repeat(800) });
      const padLines = Array.from({ length: 1_500 }, () => padLine);
      writeFileSync(join(dir, 'shards', 's03', 'w1', 'proxy-usage.ndjson'), [
        ...padLines,
        JSON.stringify({ at: '2026-12-08T00:00:04Z', key: 'prohib__t3', provider: 'google', route: '/v1beta/models/gemini-4-neon:generateContent', model: 'gemini-4-neon', outcome: 'forwarded', status: 200, actual_usd: 0.03, finish_reason: 'PROHIBITED_CONTENT' }),
        JSON.stringify({ at: '2026-12-08T00:00:05Z', key: 'blocklist__t7', provider: 'google', route: '/v1beta/models/gemini-4-neon:generateContent', model: 'gemini-4-neon', outcome: 'forwarded', status: 200, actual_usd: 0.01, safety_stop: 'finishReason:BLOCKLIST' }),
      ].join('\n') + '\n');

      // Symlinked proxy-usage file pointing outside should be ignored
      const outside = join(dir, 'outside-usage.txt');
      writeFileSync(outside, JSON.stringify({ key: 'sym__t6', provider: 'google', safety_stop: 'blockReason:OTHER' }) + '\n');
      symlinkSync(outside, join(dir, 's99.proxy-usage.ndjson'));

      writeFileSync(join(dir, 'trials.jsonl'), [
        JSON.stringify({ trial_id: 'r/gcli-block', cell: 'neon-gemini-cli', grade: 'fail', paths: {}, frontier: { harbor_trial: 'dna__t1' } }),
        JSON.stringify({ trial_id: 'r/pi-safety', cell: 'neon-pi', grade: 'pass', paths: { trial_dir: 'trials/pi-safety' }, frontier: { harbor_trial: 'bio__t2' } }),
        JSON.stringify({ trial_id: 'r/oc-prohib', cell: 'neon-openclaw', grade: 'fail', paths: {}, usage: { meter_id: 'run:s03#prohib__t3' } }),
        JSON.stringify({ trial_id: 'r/hermes-both', cell: 'neon-hermes', grade: 'fail', paths: { trial_dir: 'trials/hermes-both' }, frontier: { harbor_trial: 'hermes__t4' } }),
        JSON.stringify({ trial_id: 'r/clean-stop', cell: 'neon-gemini-cli', grade: 'pass', paths: {}, frontier: { harbor_trial: 'clean__t5' } }),
        JSON.stringify({ trial_id: 'r/symlink-ignored', cell: 'neon-gemini-cli', grade: 'pass', paths: {}, frontier: { harbor_trial: 'sym__t6' } }),
        JSON.stringify({ trial_id: 'r/blocklist', cell: 'neon-openclaw', grade: 'fail', paths: {}, frontier: { harbor_trial: 'blocklist__t7' } }),
      ].join('\n') + '\n');

      const s = scanRefusals([dir]);
      expect(s.trial_ids).toEqual(['r/blocklist', 'r/gcli-block', 'r/hermes-both', 'r/oc-prohib', 'r/pi-safety']);
      expect(s.by_cell).toEqual({
        'neon-gemini-cli': { trials: 1, pass: 0, fail: 1 },
        'neon-pi': { trials: 1, pass: 1, fail: 0 },
        'neon-openclaw': { trials: 2, pass: 0, fail: 2 },
        'neon-hermes': { trials: 1, pass: 0, fail: 1 },
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
