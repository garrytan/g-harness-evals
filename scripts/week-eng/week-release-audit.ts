#!/usr/bin/env bun
// The always-on engineer run's release-fetch audit (docs/benchmarks/2026-12-always-on-engineer/PREREGISTRATION.md, Tasks,
// "Leak guards"): every ticket's transcript is scanned with scripts/frontier-harbor/release-fetch-audit.ts's rules for a
// fetch of the window repository's own code, package, release or tag at any ref other than the ticket's base commit.
// scripts/week-eng/analysis.py counts a "fetched" ticket as not solved and reports "attempted" and missing captures per cell.
//
//   bun scripts/week-eng/week-release-audit.ts --results <merged dir> --root <week root> [--tasks tasks/week-eng] --out <file>
//
// <results>/trials.jsonl holds the WeekTicketTrial records; a ticket's transcript is the Harbor ATIF trajectory of its last
// attempt, <root>/<week_run>/records/jobs/<harbor.job>/<harbor.trial>/agent/trajectory.json. A ticket with no trajectory is
// "none" with capture "none", never read as clean: the report and the analysis count those apart.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { addTranscriptIdentities, auditTrial, baseIdentities, flagOf, LIMITS, readCalls, type Identities } from '../frontier-harbor/release-fetch-audit.ts';
import type { WeekTicketTrial } from '../../runner/contracts.ts';

export function trajectoryOf(root: string, t: WeekTicketTrial): string | null {
  if (!t.harbor?.job || !t.harbor?.trial) return null;
  return join(root, t.week_run, 'records', 'jobs', t.harbor.job, t.harbor.trial, 'agent', 'trajectory.json');
}

export function audit(records: WeekTicketTrial[], root: string, tasks: string) {
  const last = new Map<string, WeekTicketTrial>();
  for (const t of records) last.set(t.week_run + '#' + t.k, t);
  const ids = new Map<string, Identities>();
  const calls = new Map<string, ReturnType<typeof readCalls> | null>();
  for (const t of last.values()) {
    const p = trajectoryOf(root, t);
    const c = p && existsSync(p) ? readCalls(JSON.parse(readFileSync(p, 'utf8'))) : null;
    calls.set(t.week_run + '#' + t.k, c);
    if (!ids.has(t.window)) {
      const w = JSON.parse(readFileSync(join(tasks, t.window, 'window.json'), 'utf8'));
      ids.set(t.window, baseIdentities(t.window, { repo: w.repo }));
    }
    if (c) addTranscriptIdentities(ids.get(t.window)!, c, t.week_run + '/' + t.ticket_id);
  }
  const tickets = [...last.values()].map((t) => {
    const c = calls.get(t.week_run + '#' + t.k) ?? null;
    const id = { ...ids.get(t.window)!, base_commit: t.base_commit.toLowerCase() };
    const hits = c ? auditTrial(c, id) : [];
    return { week_run: t.week_run, ticket_id: t.ticket_id, cell: t.cell, status: t.status, capture: c ? 'atif' : 'none', tool_calls: c?.length ?? 0, flag: flagOf(hits), hits };
  });
  return { schema: 'week-release-fetch-audit/1', rule: 'PREREGISTRATION.md, Tasks, Leak guards', script: 'scripts/week-eng/week-release-audit.ts', limits: LIMITS, tickets };
}

if (import.meta.main) {
  const arg = (n: string) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
  const results = arg('--results'), root = arg('--root'), out = arg('--out'), tasks = resolve(arg('--tasks') ?? 'tasks/week-eng');
  if (!results || !root || !out) { console.error('usage: week-release-audit.ts --results <dir> --root <week root> [--tasks <dir>] --out <file>'); process.exit(2); }
  const records = readFileSync(join(results, 'trials.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as WeekTicketTrial);
  const report = audit(records, root, tasks);
  writeFileSync(out, JSON.stringify(report, null, 1) + '\n');
  const by: Record<string, Record<string, number>> = {};
  for (const t of report.tickets) { const c = (by[t.cell] ??= { tickets: 0, fetched: 0, attempted: 0, no_capture: 0 }); c.tickets++; if (t.flag !== 'none') c[t.flag]++; if (t.capture === 'none') c.no_capture++; }
  for (const [cell, c] of Object.entries(by)) console.log(cell + ': tickets ' + c.tickets + ', fetched ' + c.fetched + ', attempted ' + c.attempted + ', no capture ' + c.no_capture);
}
