#!/usr/bin/env bun
// The always-on engineer run's release-fetch audit (docs/benchmarks/2026-12-always-on-engineer/PREREGISTRATION.md, Tasks,
// "Leak guards"): every ticket's transcript is scanned with scripts/frontier-harbor/release-fetch-audit.ts's rules for a
// fetch of the window repository's own code, package, release or tag at any ref other than the ticket's base commit.
// scripts/week-eng/analysis.py counts a "fetched" ticket as not solved and reports "attempted" and missing captures per cell.
//
//   bun scripts/week-eng/week-release-audit.ts --results <merged dir> --root <week root> [--tasks tasks/week-eng] --out <file>
//
// <results>/trials.jsonl holds the WeekTicketTrial records; a ticket's transcript is the Harbor ATIF trajectory of its last
// attempt (<trial>/agent/trajectory.json) or, for QM tickets, the structured turn-server session audit capture
// (<trial>/agent/qm-session.json, schema qm-turn-audit/1). A ticket with neither (or a truncated/errored QM capture) is
// "none" with capture "none", never read as clean: the report and the analysis count those apart.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { addTranscriptIdentities, auditTrial, baseIdentities, flagOf, LIMITS, readCalls, type Call, type Identities } from '../frontier-harbor/release-fetch-audit.ts';
import { entryFromItem, toolCalls, type Entry } from '../../harnesses/qm/gstack/s1-count.ts';
import type { WeekTicketTrial } from '../../runner/contracts.ts';

const QM_WEB_TOOL = /(web|fetch_url|^fetch$|url_fetch|read_url|brows|http)/i;

export function trajectoryOf(root: string, t: WeekTicketTrial): string | null {
  if (!t.harbor?.job || !t.harbor?.trial) return null;
  return join(root, t.week_run, 'records', 'jobs', t.harbor.job, t.harbor.trial, 'agent', 'trajectory.json');
}

export function qmSessionOf(root: string, t: WeekTicketTrial): string | null {
  if (!t.harbor?.job || !t.harbor?.trial) return null;
  return join(root, t.week_run, 'records', 'jobs', t.harbor.job, t.harbor.trial, 'agent', 'qm-session.json');
}

/** Convert a structured QM turn-server audit capture (qm-turn-audit/1 or raw admin session reply) into release-fetch-audit
 *  Calls. Fails closed (returns null) on non-200 HTTP, unverified identity/ticket boundary, truncated has_more/hasMore
 *  pages, empty audit slices, or malformed item sequences. */
export function readQmCalls(doc: unknown): Call[] | null {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return null;
  const o = doc as Record<string, unknown>;
  const isAudit = o.schema === 'qm-turn-audit/1';
  const http = o.http;
  if (http !== 200) return null;
  if (isAudit && o.verified !== true) return null;
  if (!isAudit && o.verified === false) return null;
  const body = !isAudit && o.body && typeof o.body === 'object' && !Array.isArray(o.body) ? (o.body as Record<string, unknown>) : o;
  if (body.has_more === true || body.hasMore === true) return null;
  const rawList = Array.isArray(body.items) ? body.items : Array.isArray(body.entries) ? body.entries : null;
  if (!rawList || (isAudit && rawList.length === 0)) return null;
  const entries: Entry[] = [];
  try {
    for (const row of rawList) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
      const r = row as Record<string, unknown>;
      if (typeof r.kind === 'string') {
        entries.push(entryFromItem(r));
      } else if (typeof r.type === 'string' && typeof r.seq === 'number' && Number.isFinite(r.seq)) {
        entries.push({ seq: r.seq, type: r.type, payload: (r.payload && typeof r.payload === 'object' && !Array.isArray(r.payload) ? r.payload : {}) as Record<string, unknown> });
      } else {
        return null;
      }
    }
  } catch {
    return null;
  }
  return toolCalls(entries).map((c): Call => {
    const a = c.args ?? {};
    const cmd = a.command ?? a.cmd ?? a.script;
    const url = a.url ?? a.uri;
    const text = Array.isArray(cmd) ? cmd.map(String).join(' ')
      : typeof cmd === 'string' ? cmd
      : typeof url === 'string' ? url
      : QM_WEB_TOOL.test(c.tool) ? JSON.stringify(a)
      : '';
    const file = typeof a.path === 'string' ? a.path : typeof a.file_path === 'string' ? a.file_path : undefined;
    const result = c.result === null ? null : typeof c.result.result === 'string' ? c.result.result : JSON.stringify(c.result);
    return { id: c.callId ?? String(c.seq), tool: c.tool, text, file, result };
  });
}

export function audit(records: WeekTicketTrial[], root: string, tasks: string) {
  const last = new Map<string, WeekTicketTrial>();
  for (const t of records) last.set(t.week_run + '#' + t.k, t);
  const ids = new Map<string, Identities>();
  const captured = new Map<string, { capture: 'atif' | 'qm_session' | 'none'; calls: Call[] | null }>();
  for (const t of last.values()) {
    const p = trajectoryOf(root, t);
    const q = qmSessionOf(root, t);
    let entry: { capture: 'atif' | 'qm_session' | 'none'; calls: Call[] | null } = { capture: 'none', calls: null };
    if (p && existsSync(p)) {
      entry = { capture: 'atif', calls: readCalls(JSON.parse(readFileSync(p, 'utf8'))) };
    } else if (q && existsSync(q)) {
      let c: Call[] | null = null;
      try { c = readQmCalls(JSON.parse(readFileSync(q, 'utf8'))); } catch { c = null; }
      if (c !== null) entry = { capture: 'qm_session', calls: c };
    }
    captured.set(t.week_run + '#' + t.k, entry);
    if (!ids.has(t.window)) {
      const w = JSON.parse(readFileSync(join(tasks, t.window, 'window.json'), 'utf8'));
      ids.set(t.window, baseIdentities(t.window, { repo: w.repo }));
    }
    if (entry.calls) addTranscriptIdentities(ids.get(t.window)!, entry.calls, t.week_run + '/' + t.ticket_id);
  }
  const tickets = [...last.values()].map((t) => {
    const e = captured.get(t.week_run + '#' + t.k) ?? { capture: 'none' as const, calls: null };
    const id = { ...ids.get(t.window)!, base_commit: t.base_commit.toLowerCase() };
    const hits = e.calls ? auditTrial(e.calls, id) : [];
    return { week_run: t.week_run, ticket_id: t.ticket_id, cell: t.cell, status: t.status, capture: e.capture, tool_calls: e.calls?.length ?? 0, flag: flagOf(hits), hits };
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
