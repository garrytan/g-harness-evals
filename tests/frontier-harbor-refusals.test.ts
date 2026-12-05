// Keyless check of refusals.ts: each harness's own refusal marker is found, and a trial without one is not.
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MARKERS, scanRefusals } from '../scripts/frontier-harbor/refusals.ts';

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
});
