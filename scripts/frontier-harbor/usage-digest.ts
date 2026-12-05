// The usage digest of one frontier-shootout shard: the few proxy usage facts shootout.ts reads, written as
// digest.proxy-usage.ndjson beside the shard's committed trials.jsonl, so the published analysis rebuilds from committed
// files (scripts/verify/runs/2026-11-16-frontier-shootout.json). The full proxy-usage.ndjson logs (about 200 MB) stay in
// the private raw release. Per trial record, in the order shootout.ts reads them:
//   - a Hermes effort_mismatch record (amendment 6 checks it line by line) keeps every usage line of its trial and slot;
//   - any other record keeps each line that is a safety stop signal (stopSignals), cut to the fields stopSignals reads, and
//     one line with outcome "estimated" carrying the OpenRouter-reported cost of its trial and slot lines, summed in
//     shootout.ts's order, when that sum is not 0.
// An estimated line is one no provider saw, so no count, cost or check reads it but the OpenRouter cost sum.
// After them, one estimated line per stage named with --unrecorded, keyed unrecorded:<label>: the spend that stage's usage
// log holds for no record (analyze.ts unrecordedSpend), which shootout.ts counts in the cell's cost (amendment 7 section 3).
//
//   bun scripts/frontier-harbor/usage-digest.ts --from <shard results dir with the proxy logs> --trials <committed shard dir>
//     [--unrecorded <stage label>=<recovered stage results dir> ...]
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FrontierTrialRecord, UsageLine } from './to-trials.ts';
import { unrecordedSpend } from './analyze.ts';
import { stopSignals } from './shootout.ts';
import { readUsageLines } from './truncation-recovery.ts';

type Line = UsageLine & { safety_stop?: string; openrouter_cost_usd?: number; error_body?: { error?: string }; cell?: string; unrecorded_usd?: number; unrecorded_usd_reserved?: number };

const readRecords = (dir: string) => readFileSync(join(dir, 'trials.jsonl'), 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as FrontierTrialRecord);

/** The digest line of one recovered stage: its unrecorded spend, metered and charged at reservation, and its cell. */
export function unrecordedLine(label: string, stage: string): Line | null {
  const spend = Object.entries(unrecordedSpend(stage, readRecords(stage)));
  if (!spend.length) return null;
  const [cell, s] = spend[0]!;
  return { at: '', key: 'unrecorded:' + label, provider: 'digest', route: 'unrecorded', model: null, outcome: 'estimated', cell, unrecorded_usd: s.usd - s.usd_reserved, unrecorded_usd_reserved: s.usd_reserved };
}

export function digest(records: FrontierTrialRecord[], usage: UsageLine[]): Line[] {
  const byKey = new Map<string, Line[]>();
  for (const l of usage as Line[]) byKey.set(l.key, [...(byKey.get(l.key) ?? []), l]);
  const out: Line[] = [];
  for (const r of records) {
    const name = r.frontier.harbor_trial;
    const lines = [...(byKey.get(name) ?? []), ...(byKey.get('slot:' + name) ?? [])];
    if (r.harness === 'hermes' && r.frontier?.infra_class === 'effort_mismatch') { out.push(...lines); continue; }
    for (const l of lines) {
      if (!stopSignals([l]).length) continue;
      out.push({ at: l.at, key: l.key, provider: l.provider, route: l.route, model: l.model, outcome: l.outcome, status: l.status, ...(l.safety_stop ? { safety_stop: l.safety_stop } : { error_body: { error: l.error_body?.error } }) });
    }
    const usd = lines.reduce((s, l) => s + (l.openrouter_cost_usd ?? 0), 0);
    if (usd !== 0) out.push({ at: lines[0]!.at, key: name, provider: 'digest', route: 'digest', model: null, outcome: 'estimated', openrouter_cost_usd: usd });
  }
  return out;
}

if (import.meta.main) {
  const arg = (n: string) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : undefined; };
  const from = arg('--from'), to = arg('--trials');
  if (!from || !to) { console.error('usage: bun scripts/frontier-harbor/usage-digest.ts --from <shard results dir> --trials <committed shard dir> [--unrecorded <label>=<stage dir> ...]'); process.exit(2); }
  const records = readRecords(to);
  const stages = process.argv.flatMap((a, i) => (a === '--unrecorded' ? [process.argv[i + 1]!] : []));
  const lines = [...digest(records, readUsageLines(from)), ...stages.flatMap((s) => { const eq = s.indexOf('='); const l = unrecordedLine(s.slice(0, eq), s.slice(eq + 1)); return l ? [l] : []; })];
  writeFileSync(join(to, 'digest.proxy-usage.ndjson'), lines.map((l) => JSON.stringify(l)).join('\n') + (lines.length ? '\n' : ''));
  console.log('USAGE_DIGEST: ' + to + ': ' + records.length + ' records, ' + lines.length + ' lines');
}
