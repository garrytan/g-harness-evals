#!/usr/bin/env bun
// Provider safety refusals in a frontier Harbor run, found the same way in every harness (frontier-harness-2026-11,
// descriptive). Harbor names only some refusals AgentSafetyRefusalError; other harnesses surface the same provider
// refusal as an agent exit code or a scored attempt, so this reads each trial's own logs for the marker its harness
// writes when the provider refuses a request.
//
//   bun scripts/frontier-harbor/refusals.ts --out <list.json> <results dir> [...]
//
// A trial is listed when its Harbor exception.txt or any file under its agent/ directory contains one of MARKERS. It
// writes { markers, trial_ids, by_cell: { <cell>: { trials, pass, fail } } } over the records of each results dir's
// trials.jsonl (its trial_dir/harbor copy, or Harbor's run/jobs/ directory for a record recover rebuilt, trial-dir.ts),
// and prints counts only. A listed trial may still have passed: the harness
// carried on after the refused request.
import { lstatSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { FrontierTrialRecord } from './to-trials.ts';
import { trialDir } from './trial-dir.ts';

export const MARKERS: Record<string, string> = {
  'claude-code, codex (Harbor exception)': 'AgentSafetyRefusalError',
  'hermes': 'safety filter refused this request',
  'openclaw': 'The provider refused this request',
  'pi': '"rawStopReason":"refusal"',
};

const MAX_LOG_BYTES = 32 * 1024 * 1024;

function files(dir: string): string[] {
  const st = lstatSync(dir, { throwIfNoEntry: false });
  if (!st?.isDirectory()) return [];
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isSymbolicLink()) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...files(p));
    else if (e.isFile()) out.push(p);
  }
  return out;
}

export function refused(trialDir: string): boolean {
  const candidates = [join(trialDir, 'exception.txt'), ...files(join(trialDir, 'agent'))];
  return candidates.some((f) => {
    const st = lstatSync(f, { throwIfNoEntry: false });
    if (!st?.isFile() || st.size > MAX_LOG_BYTES) return false;
    const t = readFileSync(f, 'utf8');
    return Object.values(MARKERS).some((m) => t.includes(m));
  });
}

export function scanRefusals(dirs: string[]) {
  const ids: string[] = [];
  const byCell: Record<string, { trials: number; pass: number; fail: number }> = {};
  for (const dir of dirs) {
    for (const line of readFileSync(join(dir, 'trials.jsonl'), 'utf8').split('\n').filter((l) => l.trim())) {
      const r = JSON.parse(line) as FrontierTrialRecord;
      const harbor = trialDir(r, dir).dir;
      if (!harbor || !refused(harbor)) continue;
      ids.push(r.trial_id);
      const c = (byCell[r.cell] ??= { trials: 0, pass: 0, fail: 0 });
      c.trials++;
      if (r.grade === 'pass') c.pass++; else if (r.grade === 'fail') c.fail++;
    }
  }
  return { markers: MARKERS, trial_ids: ids.sort(), by_cell: byCell };
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const out = argv.includes('--out') ? argv[argv.indexOf('--out') + 1]! : (console.error('--out is required'), process.exit(2));
  const dirs = argv.filter((a, i) => a !== '--out' && argv[i - 1] !== '--out').map((d) => resolve(d));
  const s = scanRefusals(dirs);
  writeFileSync(resolve(out), JSON.stringify(s, null, 1) + '\n');
  console.log('refusals: ' + s.trial_ids.length + ' trial(s) with a provider refusal in ' + dirs.length + ' results dir(s)');
}
