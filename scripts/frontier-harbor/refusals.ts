#!/usr/bin/env bun
// Provider safety refusals in a frontier Harbor run, found the same way in every harness (frontier-harness-2026-11,
// descriptive). Harbor names only some refusals AgentSafetyRefusalError; other harnesses surface the same provider
// refusal as an agent exit code or a scored attempt, so this reads each trial's own logs for the marker its harness
// writes when the provider refuses a request.
//
//   bun scripts/frontier-harbor/refusals.ts --out <list.json> <results dir> [...]
//
// A trial is listed when its Harbor exception.txt or any file under its agent/ directory contains one of MARKERS, OR
// when its proxy-usage.ndjson lines record a Google prompt block (blockReason:*) or safety finish reason
// (finish_reason / safety_stop SAFETY or PROHIBITED_CONTENT), so zero-turn prompt blocks are never missed by harness
// log parsers. It writes { markers, trial_ids, by_cell: { <cell>: { trials, pass, fail } } } over the records of each
// results dir's trials.jsonl (its trial_dir/harbor copy, or Harbor's run/jobs/ directory for a record recover rebuilt,
// trial-dir.ts), and prints counts only. A listed trial may still have passed: the harness carried on after the refused
// request.
import { lstatSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { UsageLine } from '../../runner/proxy/metering-proxy.ts';
import type { FrontierTrialRecord } from './to-trials.ts';
import { trialDir } from './trial-dir.ts';

export const MARKERS: Record<string, string> = {
  'claude-code, codex (Harbor exception)': 'AgentSafetyRefusalError',
  'hermes': 'safety filter refused this request',
  'openclaw': 'The provider refused this request',
  'pi': '"rawStopReason":"refusal"',
};

export const GOOGLE_PROXY_FINISH_REASONS = ['SAFETY', 'PROHIBITED_CONTENT'] as const;
const GOOGLE_BLOCK_STOP_RE = /^blockReason:[A-Z][A-Z0-9_]{0,39}$/;

const MAX_LOG_BYTES = 32 * 1024 * 1024;
const MAX_USAGE_BYTES = 128 * 1024 * 1024;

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

/** Regular (non-symlink) proxy-usage.ndjson files under a results directory (proxy-usage.ndjson,
 *  <shard>.proxy-usage.ndjson, and shards/<name>/<label>/proxy-usage.ndjson), skipping trials/ and run/. */
function safeUsageFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    const st = lstatSync(dir, { throwIfNoEntry: false });
    if (!st?.isDirectory()) return;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isSymbolicLink()) continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (depth < 4 && e.name !== 'trials' && e.name !== 'run') walk(p, depth + 1);
      } else if (e.isFile() && /(^|[.])proxy-usage[.]ndjson$/.test(e.name)) {
        out.push(p);
      }
    }
  };
  walk(root, 0);
  return out.sort();
}

/** Whether a proxy-usage.ndjson line records a Google prompt block (blockReason:*) or safety finish reason
 *  (SAFETY or PROHIBITED_CONTENT). */
export function isGoogleProxyRefusal(line: Partial<UsageLine>): boolean {
  if (line.provider !== undefined && line.provider !== 'google') return false;
  if (line.zero_usage_settled === 'prompt_block') return true;
  if (typeof line.safety_stop === 'string') {
    if (GOOGLE_BLOCK_STOP_RE.test(line.safety_stop) && line.safety_stop !== 'blockReason:BLOCK_REASON_UNSPECIFIED') return true;
    for (const f of GOOGLE_PROXY_FINISH_REASONS) {
      if (line.safety_stop === `finishReason:${f}`) return true;
    }
  }
  if (typeof line.finish_reason === 'string' && (GOOGLE_PROXY_FINISH_REASONS as readonly string[]).includes(line.finish_reason)) {
    return true;
  }
  return false;
}

/** Collect every proxy meter key (harbor trial name) in `dir` whose proxy-usage.ndjson carries a Google refusal. */
export function proxyRefusedKeys(dir: string): Set<string> {
  const keys = new Set<string>();
  for (const p of safeUsageFiles(dir)) {
    const st = lstatSync(p, { throwIfNoEntry: false });
    if (!st?.isFile() || st.size > MAX_USAGE_BYTES) continue;
    const rawLines = readFileSync(p, 'utf8').split('\n').filter((l) => l.trim());
    for (let i = 0; i < rawLines.length; i++) {
      let parsed: Partial<UsageLine>;
      try { parsed = JSON.parse(rawLines[i]!) as Partial<UsageLine>; }
      catch { continue; }
      if (!parsed || typeof parsed !== 'object' || typeof parsed.key !== 'string' || !parsed.key) continue;
      if (!isGoogleProxyRefusal(parsed)) continue;
      keys.add(parsed.key);
      if (parsed.key.startsWith('slot:')) keys.add(parsed.key.slice('slot:'.length));
      if (parsed.key.startsWith('trial-token:')) keys.add(parsed.key.slice('trial-token:'.length));
    }
  }
  return keys;
}

function recordMatchesProxyKeys(r: FrontierTrialRecord, keys: ReadonlySet<string>): boolean {
  if (!keys.size) return false;
  const candidates: string[] = [];
  const ht = r.frontier?.harbor_trial;
  if (ht) {
    candidates.push(ht, 'slot:' + ht, 'trial-token:' + ht);
  }
  const meterId = r.usage?.meter_id;
  if (typeof meterId === 'string' && meterId) {
    candidates.push(meterId);
    const hashIdx = meterId.lastIndexOf('#');
    if (hashIdx >= 0 && hashIdx + 1 < meterId.length) {
      const suffix = meterId.slice(hashIdx + 1);
      candidates.push(suffix, 'slot:' + suffix, 'trial-token:' + suffix);
    }
  }
  return candidates.some((k) => keys.has(k));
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
    const proxyKeys = proxyRefusedKeys(dir);
    for (const line of readFileSync(join(dir, 'trials.jsonl'), 'utf8').split('\n').filter((l) => l.trim())) {
      const r = JSON.parse(line) as FrontierTrialRecord;
      const harbor = trialDir(r, dir).dir;
      const hit = (harbor !== null && refused(harbor)) || recordMatchesProxyKeys(r, proxyKeys);
      if (!hit) continue;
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
