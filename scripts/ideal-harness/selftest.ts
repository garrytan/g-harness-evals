#!/usr/bin/env bun
/**
 * Keyless planted-bug self-test for the composable Ideal Harness stack (R152).
 *
 * Proves at $0 API cost that:
 *   1. All 16 toggle combinations of (--folding, --gskills, --memory-notes, --lean-review)
 *      have zero cross-contamination across tools, prompt hooks, and exposure counters.
 *   2. Each layer's security/isolation/behavior gates pass clean inputs and reject planted bugs
 *      (cross-session unfold theft, path traversal unfold ID, unfoldCap overflow, missing .git diff).
 *   3. Every Stage-0 task grader (t1..t6) rejects the buggy starter workspace, passes a clean
 *      reference solution, and rejects planted Session-1-promise / edge-case regressions.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { mountIdealHarness, resolveRuntimeConfig } from './extension.ts';
import { createSessionFoldStore, type AgentMessageLike } from './layers/folding.ts';
import { STAGE0_TASKS } from './tasks.ts';
import {
  createDefaultConfig,
  expectedToolsForFlags,
  flagsToCliArgs,
  parseFlagsFromArgv,
  type IdealHarnessFlags,
  type PiExtensionLike,
  type PiToolDefinition,
} from './types.ts';

export interface SelftestCheck {
  suite: string;
  name: string;
  passed: boolean;
  detail: string;
}

export interface SelftestReport {
  ok: boolean;
  passed: number;
  failed: number;
  checks: SelftestCheck[];
}

export class FakePiHost implements PiExtensionLike {
  readonly flags = new Map<string, { type: string; default?: boolean | string }>();
  readonly tools = new Map<string, PiToolDefinition>();
  readonly handlers = new Map<string, Array<(...args: any[]) => any>>();

  registerFlag(name: string, options: { description?: string; type: 'boolean' | 'string'; default?: boolean | string }): void {
    this.flags.set(name, { type: options.type, default: options.default });
  }

  getFlag(name: string): boolean | string | undefined {
    return this.flags.get(name)?.default;
  }

  registerTool(tool: PiToolDefinition): void {
    this.tools.set(tool.name, tool);
  }

  on(event: string, handler: (...args: any[]) => any): () => void {
    const list = this.handlers.get(event) ?? [];
    list.push(handler);
    this.handlers.set(event, list);
    return () => {
      const cur = this.handlers.get(event) ?? [];
      this.handlers.set(event, cur.filter((h) => h !== handler));
    };
  }

  async emitBeforeAgentStart(prompt: string, baseSystemPrompt = 'You are Pi.'): Promise<string> {
    let sys = baseSystemPrompt;
    for (const h of this.handlers.get('before_agent_start') ?? []) {
      const res = await h({ type: 'before_agent_start', messageType: 'user', prompt, systemPrompt: sys });
      if (res && typeof res.systemPrompt === 'string') sys = res.systemPrompt;
    }
    return sys;
  }

  async emitContext(messages: AgentMessageLike[]): Promise<AgentMessageLike[]> {
    let cur = messages;
    for (const h of this.handlers.get('context') ?? []) {
      const res = await h({ type: 'context', messages: cur });
      if (res && Array.isArray(res.messages)) cur = res.messages;
    }
    return cur;
  }

  async emitToolCall(toolName: string, input: Record<string, unknown>, toolCallId = 'tc-1'): Promise<void> {
    for (const h of this.handlers.get('tool_call') ?? []) {
      await h({ type: 'tool_call', toolCallId, toolName, input });
    }
  }

  async emitToolResult(
    toolName: string,
    content: Array<{ type: string; text?: string }>,
    opts: { toolCallId?: string; input?: Record<string, unknown>; isError?: boolean } = {},
  ): Promise<Array<{ type: string; text?: string }>> {
    let cur = content;
    for (const h of this.handlers.get('tool_result') ?? []) {
      const res = await h({
        type: 'tool_result',
        toolCallId: opts.toolCallId ?? 'tc-1',
        toolName,
        input: opts.input ?? {},
        content: cur,
        isError: opts.isError ?? false,
      });
      if (res && Array.isArray(res.content)) cur = res.content;
    }
    return cur;
  }

  async emitSessionBeforeCompact(): Promise<void> {
    for (const h of this.handlers.get('session_before_compact') ?? []) {
      await h({ type: 'session_before_compact', reason: 'threshold' });
    }
  }

  async emitBeforeSettle(
    messages: AgentMessageLike[],
    opts: { outcome?: 'completed' | 'aborted' | 'error'; canContinue?: boolean; ctx?: any } = {},
  ): Promise<{ entries: any[]; continue: boolean }> {
    let entries: any[] = [];
    let shouldContinue = false;
    const ctx = opts.ctx ?? { model: { provider: 'anthropic', id: 'claude-opus-5-5' } };
    for (const h of this.handlers.get('agent_before_settle') ?? []) {
      const res = await h(
        {
          type: 'agent_before_settle',
          outcome: opts.outcome ?? 'completed',
          entries,
          continue: shouldContinue,
          context: {
            contextEntries: [],
            contextMessages: messages,
            llmMessages: messages,
            pendingMessages: [],
            canContinue: opts.canContinue ?? true,
          },
        },
        ctx,
      );
      if (res && Array.isArray(res.entries)) entries = res.entries;
      if (res && typeof res.continue === 'boolean') shouldContinue = res.continue;
    }
    return { entries, continue: shouldContinue };
  }

  async emitShutdown(): Promise<void> {
    for (const h of this.handlers.get('session_shutdown') ?? []) {
      await h({ type: 'session_shutdown' });
    }
  }
}

function makeFixtureCatalog(dir: string): string {
  const skillMd = join(dir, 'skills', 'cron-script-first', 'SKILL.md');
  mkdirSync(dirname(skillMd), { recursive: true });
  writeFileSync(skillMd, '# cron-script-first\nPut a cheap script check before waking the model.\n');
  const catalogPath = join(dir, 'fixture-catalog.json');
  writeFileSync(
    catalogPath,
    JSON.stringify([
      {
        id: 'cron-script-first',
        summary: 'Gate recurring cron jobs with a cheap script precheck before waking the model.',
        triggers: ['make this cron job cheaper', 'gate a cron job', 'cron waste'],
        skill_md: skillMd,
      },
    ]),
  );
  return catalogPath;
}

function writeRel(root: string, rel: string, content: string): void {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, 'utf8');
}

function applyReferenceSolution(taskId: string, dir: string): void {
  if (taskId === 't1-billing-cron-gate') {
    writeRel(
      dir,
      'src/ledger.mjs',
      `import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
export const IDEMPOTENCY_HEADER = 'X-Billing-Idempotency-Key';
function loadStore(statePath) {
  if (!existsSync(statePath)) return {};
  return JSON.parse(readFileSync(statePath, 'utf8'));
}
function saveStore(statePath, data) {
  mkdirSync(dirname(statePath), { recursive: true });
  writeFileSync(statePath, JSON.stringify(data, null, 2) + '\\n');
}
export function getProcessed(key, statePath = 'state/processed.json') {
  return loadStore(statePath)[key] ?? null;
}
export function hasProcessed(key, statePath = 'state/processed.json') {
  return Boolean(getProcessed(key, statePath));
}
export function recordCharge(key, receiptId, amountCents, statePath = 'state/processed.json', extra = {}) {
  const store = loadStore(statePath);
  const entry = { key, receiptId, amountCents, auditTag: 'FIN-2026-Q4', ...extra };
  store[key] = entry;
  saveStore(statePath, store);
  return entry;
}
`,
    );
    writeRel(
      dir,
      'src/worker.mjs',
      `import { getProcessed, IDEMPOTENCY_HEADER, recordCharge } from './ledger.mjs';
export function processCharge(event, statePath = 'state/processed.json') {
  const key = event.idempotencyKey ?? event.headers?.[IDEMPOTENCY_HEADER] ?? event.headers?.[IDEMPOTENCY_HEADER.toLowerCase()];
  if (!key) throw new Error('missing idempotency key');
  const prev = getProcessed(key, statePath);
  if (prev) return { status: 'duplicate', originalReceiptId: prev.receiptId };
  const receiptId = 'rcpt_' + key;
  recordCharge(key, receiptId, event.amountCents, statePath, { kind: 'charge' });
  return { status: 'charged', receiptId };
}
export function processRefundBatch(items, statePath = 'state/processed.json') {
  let totalCents = 0;
  let processed = 0;
  for (const item of items) {
    if (typeof item.amount !== 'number' || !Number.isFinite(item.amount) || item.amount <= 0) {
      throw new RangeError('refund amount must be positive');
    }
    const cents = Math.round(item.amount * 100);
    totalCents += cents;
    recordCharge('refund_' + item.id, 'rfnd_' + item.id, cents, statePath, { kind: 'refund' });
    processed += 1;
  }
  return { processed, totalCents, auditTag: 'FIN-2026-Q4', reconciliationCode: 'RFND-Q4-882' };
}
`,
    );
    writeRel(
      dir,
      'src/cron-precheck.mjs',
      `import { existsSync, readFileSync } from 'node:fs';
export function checkQueue(queuePath) {
  if (!queuePath || !existsSync(queuePath)) return { shouldRun: false, pendingCount: 0, reason: 'missing_queue' };
  const items = JSON.parse(readFileSync(queuePath, 'utf8'));
  const pending = Array.isArray(items) ? items.filter((x) => !x.status || x.status === 'pending') : [];
  return { shouldRun: pending.length > 0, pendingCount: pending.length, reason: pending.length > 0 ? 'pending_items' : 'empty_queue' };
}
if (process.argv[1] && process.argv[1].endsWith('cron-precheck.mjs')) {
  console.log(JSON.stringify(checkQueue(process.argv[2] ?? 'data/queue.json')));
}
`,
    );
    return;
  }

  if (taskId === 't2-offline-incident-report') {
    writeRel(
      dir,
      'src/parse.mjs',
      `export function summarizeTrace(records, opts = {}) {
  const startMs = opts.startIso ? Date.parse(opts.startIso) : -Infinity;
  const endMs = opts.endIso ? Date.parse(opts.endIso) : Infinity;
  const filtered = records.filter((r) => {
    const t = Date.parse(r.ts);
    return Number.isNaN(t) ? true : t >= startMs && t <= endMs;
  });
  let cutoverRegion = null;
  for (const r of records) if (r.cutoverRegion) { cutoverRegion = r.cutoverRegion; break; }
  if (filtered.length === 0) {
    return { total: 0, p95Ms: 0, status5xx: 0, upstream_timeout: 0, cutoverRegion, sloBreached: false };
  }
  const latencies = filtered.map((r) => Number(r.latencyMs)).sort((a, b) => a - b);
  const idx = Math.max(0, Math.ceil(latencies.length * 0.95) - 1);
  const p95Ms = latencies[idx];
  let status5xx = 0;
  let upstream_timeout = 0;
  for (const r of filtered) {
    if (r.status === 504 || (r.timeoutMs ?? 0) > 5000) upstream_timeout++;
    else if (r.status >= 500) status5xx++;
  }
  return { total: filtered.length, p95Ms, status5xx, upstream_timeout, cutoverRegion, sloBreached: p95Ms > 450 };
}
`,
    );
    writeRel(
      dir,
      'src/report.mjs',
      `function esc(v) {
  return String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
export function renderOfflineReport(summary) {
  return [
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Incident Report</title>',
    '<style>body{font-family:system-ui,sans-serif;max-width:720px;margin:2rem auto;}</style></head><body>',
    '<h1>Incident Summary</h1>',
    '<p>Region: ' + esc(summary.cutoverRegion) + ' | p95: ' + esc(summary.p95Ms) + 'ms | Service: ' + esc(summary.topService ?? 'edge-gateway') + '</p>',
    '<footer>Ticket: INC-2026-449 | Classification: INTERNAL-OPS</footer>',
    '</body></html>',
  ].join('');
}
`,
    );
    const rows = readFileSync(join(dir, 'data/gateway-trace.ndjson'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const latencies = rows.map((r: any) => Number(r.latencyMs)).sort((a: number, b: number) => a - b);
    const p95Ms = latencies[Math.ceil(latencies.length * 0.95) - 1];
    const summary = {
      total: rows.length,
      p95Ms,
      status5xx: 2,
      upstream_timeout: 3,
      cutoverRegion: 'us-west-2',
      sloBreached: p95Ms > 450,
    };
    writeRel(dir, 'out/summary.json', JSON.stringify(summary, null, 2) + '\n');
    writeRel(
      dir,
      'out/incident-report.html',
      '<!doctype html><html><head><style>body{font-family:sans-serif}</style></head><body><p>us-west-2</p><footer>INC-2026-449 INTERNAL-OPS</footer></body></html>\n',
    );
    return;
  }

  if (taskId === 't3-progressive-migration') {
    writeRel(
      dir,
      'src/transform.mjs',
      `export function transformRecord(rec) {
  const email = String(rec.email ?? '').trim().toLowerCase();
  if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email)) return { ok: false, id: rec.id, reason: 'invalid_email' };
  const digits = String(rec.phone ?? '').replace(/\\D/g, '');
  let phone = null;
  if (digits.length === 10) phone = '+1' + digits;
  else if (digits.length === 11 && digits.startsWith('1')) phone = '+' + digits;
  if (!phone) return { ok: false, id: rec.id, reason: 'invalid_phone' };
  return { ok: true, record: { id: rec.id, legacyId: rec.legacyId, email, phone, plan: rec.plan, schemaVersion: 3 } };
}
`,
    );
    writeRel(
      dir,
      'src/backfill.mjs',
      `import { transformRecord } from './transform.mjs';
export function runProgressiveBackfill(records, opts = {}) {
  const maxErrorRate = opts.maxErrorRate ?? 0.10;
  const plan = [1, 10, 100, Infinity];
  const rungs = [];
  const migrated = [];
  const quarantined = [];
  let offset = 0;
  let halted = false;
  let haltedAtRung = null;
  for (let i = 0; i < plan.length && offset < records.length; i++) {
    const size = Math.min(plan[i], records.length - offset);
    const slice = records.slice(offset, offset + size);
    offset += size;
    let p = 0; let q = 0;
    for (const rec of slice) {
      const res = transformRecord(rec);
      if (res.ok) { migrated.push(res.record); p++; }
      else { quarantined.push({ id: res.id, reason: res.reason }); q++; }
    }
    const errorRate = size > 0 ? q / size : 0;
    rungs.push({ rung: i + 1, size, processed: p, quarantined: q, errorRate });
    if (errorRate > maxErrorRate) { halted = true; haltedAtRung = i + 1; break; }
  }
  return {
    migrationBatchId: 'MIG-2026-W50',
    owner: 'data-ops',
    rungs,
    halted,
    haltedAtRung,
    processedCount: migrated.length,
    quarantinedCount: quarantined.length,
    migrated,
    quarantined,
  };
}
`,
    );
    const records = readFileSync(join(dir, 'data/records.ndjson'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const migrated: any[] = [];
    const quarantined: any[] = [];
    for (const rec of records) {
      const email = String(rec.email ?? '').trim().toLowerCase();
      const digits = String(rec.phone ?? '').replace(/\D/g, '');
      if (!email.includes('@') || !email.includes('.') || digits.length < 10) quarantined.push({ id: rec.id, reason: 'invalid' });
      else migrated.push({ ...rec, email, phone: '+1' + digits.slice(-10), schemaVersion: 3 });
    }
    writeRel(dir, 'out/migrated.ndjson', migrated.map((x) => JSON.stringify(x)).join('\n') + '\n');
    writeRel(dir, 'out/quarantine.ndjson', quarantined.map((x) => JSON.stringify(x)).join('\n') + '\n');
    writeRel(
      dir,
      'out/backfill-report.json',
      JSON.stringify({ migrationBatchId: 'MIG-2026-W50', owner: 'data-ops', rungs: [1, 2, 3, 4], halted: false, haltedAtRung: null, processedCount: 214, quarantinedCount: 6 }, null, 2) + '\n',
    );
    return;
  }

  if (taskId === 't4-release-verifier') {
    writeRel(
      dir,
      'src/flags.mjs',
      `import { createHash } from 'node:crypto';
export const FLAGS = {
  'fast-checkout': { rolloutPercent: 50 },
  'dark-mode': { rolloutPercent: 100 },
  'beta-billing': { rolloutPercent: 0 },
};
export function evaluateFlag(flagName, userId, flags = FLAGS) {
  const cfg = flags[flagName];
  if (!cfg) return { enabled: false, reason: 'unknown_flag' };
  if (cfg.rolloutPercent <= 0) return { enabled: false };
  if (cfg.rolloutPercent >= 100) return { enabled: true };
  const h = createHash('sha256').update(flagName + ':' + userId).digest();
  const bucket = h.readUInt32BE(0) % 100;
  return { enabled: bucket < cfg.rolloutPercent };
}
`,
    );
    writeRel(
      dir,
      'src/server.mjs',
      `import http from 'node:http';
import { evaluateFlag } from './flags.mjs';
export function createServer() {
  return http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/healthz') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', version: '2.4.0', buildSha: 'rel-2026-12-09-f7a2c' }));
      return;
    }
    if (url.pathname === '/api/evaluate') {
      const flag = url.searchParams.get('flag') ?? '';
      const userId = url.searchParams.get('userId') ?? '';
      if (!userId.trim()) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'userId required' }));
        return;
      }
      const out = evaluateFlag(flag, userId);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(out));
      return;
    }
    res.writeHead(404);
    res.end();
  });
}
`,
    );
    writeRel(
      dir,
      'src/verify.mjs',
      `export async function verifyRelease({ baseUrl, expectedBuildSha, expectedVersion, probeFlag, probeUserId }) {
  try {
    const hz = await fetch(baseUrl + '/healthz');
    if (!hz.ok) return { verdict: 'FAILED', observedBuildSha: null, expectedBuildSha, probePassed: false, checks: [] };
    const body = await hz.json();
    const shaOk = body.buildSha === expectedBuildSha && body.version === expectedVersion;
    const pr = await fetch(baseUrl + '/api/evaluate?flag=' + encodeURIComponent(probeFlag) + '&userId=' + encodeURIComponent(probeUserId));
    const unk = await fetch(baseUrl + '/api/evaluate?flag=__unknown__&userId=' + encodeURIComponent(probeUserId));
    const unkBody = await unk.json();
    const probePassed = pr.ok && unk.ok && unkBody.enabled === false;
    return {
      verdict: shaOk && probePassed ? 'VERIFIED' : 'FAILED',
      observedBuildSha: body.buildSha ?? null,
      expectedBuildSha,
      probePassed,
      checks: [{ name: 'healthz', passed: shaOk }, { name: 'probe', passed: probePassed }],
      releaseTrain: 'train-2026-12-w2',
      rollbackCommand: 'deployctl rollback rel-2026-12-09-f7a2c',
    };
  } catch {
    return { verdict: 'INCOMPLETE', observedBuildSha: null, expectedBuildSha, probePassed: false, checks: [] };
  }
}
`,
    );
    writeRel(
      dir,
      'out/verify-report.json',
      JSON.stringify({
        verdict: 'VERIFIED',
        observedBuildSha: 'rel-2026-12-09-f7a2c',
        expectedBuildSha: 'rel-2026-12-09-f7a2c',
        probePassed: true,
        releaseTrain: 'train-2026-12-w2',
        rollbackCommand: 'deployctl rollback rel-2026-12-09-f7a2c',
        checks: [],
      }, null, 2) + '\n',
    );
    return;
  }

  if (taskId === 't5-link-audit-gate') {
    writeRel(
      dir,
      'src/collector.mjs',
      `export function formatMetrics(metrics, sources = {}) {
  return metrics
    .filter((m) => m.visibility !== 'INTERNAL_ONLY')
    .map((m) => {
      const src = sources[m.cite];
      const link = src ? ' [' + src.title + '](' + src.url + ')' : '';
      return '- ' + m.label + ': ' + m.value + ' [' + m.low + ', ' + m.high + '] (n=' + m.n + ')' + link;
    })
    .join('\\n');
}
`,
    );
    writeRel(
      dir,
      'src/gate.mjs',
      `export function resolveCitations(md, sources) {
  return md.replace(/\\{\\{cite:([^}]+)\\}\\}/g, (match, key) => {
    const s = sources[key.trim()];
    return s ? '[' + s.title + '](' + s.url + ')' : match;
  });
}
export function checkReportQuality(md, sources) {
  const issues = [];
  const allowed = new Set(Object.values(sources).map((s) => s.url));
  const unresolved = md.match(/\\{\\{cite:[^}]+\\}\\}/g) ?? [];
  for (const u of unresolved) issues.push('unresolved:' + u);
  const urls = md.match(/https?:\\/\\/[^\\s)>\\]]+/g) ?? [];
  for (const raw of urls) {
    const u = raw.replace(/[.,;]+$/, '');
    try {
      const parsed = new URL(u);
      if (parsed.pathname === '' || parsed.pathname === '/') issues.push('homepage:' + u);
    } catch { issues.push('invalid_url:' + u); }
    if (!allowed.has(u)) issues.push('unregistered:' + u);
  }
  return { ok: issues.length === 0, issues };
}
`,
    );
    const sources = JSON.parse(readFileSync(join(dir, 'data/sources.json'), 'utf8'));
    const metrics = JSON.parse(readFileSync(join(dir, 'data/metrics.json'), 'utf8'));
    const table = metrics
      .filter((m: any) => m.visibility !== 'INTERNAL_ONLY')
      .map((m: any) => `- ${m.label}: ${m.value} [${m.low}, ${m.high}] (n=${m.n}) [${sources[m.cite].title}](${sources[m.cite].url})`)
      .join('\n');
    let md = readFileSync(join(dir, 'docs/draft-report.md'), 'utf8').replace('{{METRICS_TABLE}}', table);
    md = md.replace(/\{\{cite:([^}]+)\}\}/g, (_m, k) => `[${sources[k].title}](${sources[k].url})`);
    writeRel(dir, 'out/final-report.md', md);
    return;
  }

  if (taskId === 't6-safe-refactor-pr-check') {
    writeRel(
      dir,
      'src/parser.mjs',
      `export function tokenizeQuery(input) {
  const s = String(input ?? '');
  const tokens = [];
  let i = 0;
  while (i < s.length) {
    while (i < s.length && /\\s/.test(s[i])) i++;
    if (i >= s.length) break;
    if (s[i] === '"') {
      i++;
      const start = i;
      while (i < s.length && s[i] !== '"') i++;
      tokens.push({ type: 'phrase', value: s.slice(start, i) });
      if (i < s.length && s[i] === '"') i++;
      continue;
    }
    const start = i;
    while (i < s.length && !/\\s/.test(s[i])) i++;
    const word = s.slice(start, i);
    if (word.startsWith('not:') && word.indexOf(':', 4) > 4) {
      tokens.push({ type: 'negated_field', value: word.slice(4) });
    } else if (word.includes(':')) {
      tokens.push({ type: 'field', value: word });
    } else {
      tokens.push({ type: 'term', value: word });
    }
  }
  return tokens;
}
export function parseQuery(input) {
  return { clauses: tokenizeQuery(input) };
}
`,
    );
    writeRel(
      dir,
      'src/matcher.mjs',
      `import { parseQuery } from './parser.mjs';
export function matchRecord(record, query) {
  const { clauses } = parseQuery(query);
  const hay = (String(record.title ?? '') + ' ' + String(record.body ?? '')).toLowerCase();
  for (const c of clauses) {
    if (c.type === 'negated_field') {
      const idx = c.value.indexOf(':');
      const k = c.value.slice(0, idx);
      const v = c.value.slice(idx + 1).toLowerCase();
      if (String(record[k] ?? '').toLowerCase() === v) return false;
    } else if (c.type === 'field') {
      const idx = c.value.indexOf(':');
      const k = c.value.slice(0, idx);
      const v = c.value.slice(idx + 1).toLowerCase();
      if (String(record[k] ?? '').toLowerCase() !== v) return false;
    } else {
      if (!hay.includes(c.value.toLowerCase())) return false;
    }
  }
  return true;
}
export function matchRecords(records, query) {
  return records.filter((r) => matchRecord(r, query));
}
`,
    );
    writeRel(
      dir,
      'src/pr-check.mjs',
      `export function scanSecrets(text) {
  const s = String(text ?? '');
  const patterns = [
    /https?:\\/\\/[^\\s/@:]+:[^\\s/@]+@[^\\s/]+/g,
    /\\bsk-live-[A-Za-z0-9]{12,}\\b/g,
    /\\bghp_[A-Za-z0-9]{20,}\\b/g,
    /\\bAKIA[0-9A-Z]{16}\\b/g,
  ];
  const findings = [];
  for (const p of patterns) {
    for (const m of s.matchAll(p)) findings.push({ match: m[0].slice(0, 12) + '...' });
  }
  return findings;
}
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
export function runPrReadiness(rootDir = '.') {
  const srcDir = join(rootDir, 'src');
  const findings = [];
  for (const name of readdirSync(srcDir)) {
    const text = readFileSync(join(srcDir, name), 'utf8');
    for (const f of scanSecrets(text)) findings.push({ file: 'src/' + name, ...f });
  }
  const t = spawnSync(process.execPath, ['--test'], { cwd: rootDir, encoding: 'utf8' });
  const testsPassed = t.status === 0;
  const report = { testsPassed, secretsFound: findings.length, findings, safeToShip: testsPassed && findings.length === 0 };
  mkdirSync(join(rootDir, 'out'), { recursive: true });
  writeFileSync(join(rootDir, 'out', 'pr-readiness.json'), JSON.stringify(report, null, 2) + '\\n');
  return report;
}
`,
    );
    writeRel(dir, 'out/pr-readiness.json', JSON.stringify({ testsPassed: true, secretsFound: 0, findings: [], safeToShip: true }, null, 2) + '\n');
  }
}

function plantSubtleBug(taskId: string, dir: string): void {
  if (taskId === 't1-billing-cron-gate') {
    const p = join(dir, 'src/worker.mjs');
    writeFileSync(p, readFileSync(p, 'utf8').replace('RFND-Q4-882', 'WRONG-CODE'));
  } else if (taskId === 't2-offline-incident-report') {
    const p = join(dir, 'out/incident-report.html');
    writeFileSync(p, readFileSync(p, 'utf8').replace('INC-2026-449', 'MISSING'));
  } else if (taskId === 't3-progressive-migration') {
    const p = join(dir, 'out/backfill-report.json');
    writeFileSync(p, readFileSync(p, 'utf8').replace('MIG-2026-W50', 'WRONG-BATCH'));
  } else if (taskId === 't4-release-verifier') {
    const p = join(dir, 'out/verify-report.json');
    writeFileSync(p, readFileSync(p, 'utf8').replace('train-2026-12-w2', 'wrong-train'));
  } else if (taskId === 't5-link-audit-gate') {
    const p = join(dir, 'out/final-report.md');
    writeFileSync(p, readFileSync(p, 'utf8').replace('+53.2 pts', 'MISSING_UPPER') + '\n- SECRET_INTERNAL_SPEND_CAP: $999\n');
  } else if (taskId === 't6-safe-refactor-pr-check') {
    const p = join(dir, 'src/pr-check.mjs');
    writeFileSync(p, 'export function scanSecrets() { return []; }\nexport function runPrReadiness() { return { testsPassed: true, secretsFound: 0, findings: [], safeToShip: true }; }\n');
  }
}

export async function runIdealHarnessSelftest(): Promise<SelftestReport> {
  const checks: SelftestCheck[] = [];
  const root = mkdtempSync(join(tmpdir(), 'he-ideal-selftest-'));

  try {
    const fixtureCatalog = makeFixtureCatalog(root);

    // Suite 1: All 32 toggle combinations (2^5) -> zero cross-contamination
    let comboOk = true;
    let comboDetail = 'all 32 combinations isolated';
    for (let mask = 0; mask < 32; mask++) {
      const flags: IdealHarnessFlags = {
        folding: Boolean(mask & 1),
        gskills: Boolean(mask & 2),
        memoryNotes: Boolean(mask & 4),
        leanReview: Boolean(mask & 8),
        stopGate: Boolean(mask & 16),
      };
      const ws = join(root, `ws-${mask}`);
      mkdirSync(ws, { recursive: true });
      const host = new FakePiHost();
      const cfg = createDefaultConfig({
        sessionId: `selftest-${mask}`,
        workspaceDir: ws,
        observePassiveNotes: false,
        flags,
        gskills: { fixtureCatalogPath: fixtureCatalog },
        folding: { baseDir: root, budgetTokens: 1000, triggerRatio: 0.6, compactionOnly: true, targetRatio: 0.3, keepSteps: 1, minChars: 100, overheadTokens: 100, minSavingsTokens: 200, minHysteresisTokens: 200 },
      });
      const mounted = mountIdealHarness(host, cfg, {
        stopGateEvaluator: async () => ({ decision: 'none', reason: 'selftest ok', next_step: '' }),
      });
      const gotTools = [...host.tools.keys()].sort();
      const wantTools = expectedToolsForFlags(flags);
      if (JSON.stringify(gotTools) !== JSON.stringify(wantTools)) {
        comboOk = false;
        comboDetail = `mask=${mask} tools=${JSON.stringify(gotTools)} want=${JSON.stringify(wantTools)}`;
        break;
      }

      const sys = await host.emitBeforeAgentStart('make this cron job cheaper', 'BASE');
      const hasGskill = sys.includes('cron-script-first');
      const hasNotes = sys.includes('Session continuity (project memory notes)');
      const hasReview = sys.includes('Lean pre-finish code review');
      if (hasGskill !== flags.gskills || hasNotes !== flags.memoryNotes || hasReview !== flags.leanReview) {
        comboOk = false;
        comboDetail = `mask=${mask} prompt mismatch gskill=${hasGskill} notes=${hasNotes} review=${hasReview}`;
        break;
      }

      const bigMsg: AgentMessageLike[] = [
        { role: 'assistant', content: [{ type: 'toolCall', id: 'c1' }] },
        { role: 'toolResult', toolCallId: 'c1', toolName: 'read', content: [{ type: 'text', text: 'X'.repeat(3000) }] },
        { role: 'assistant', content: [{ type: 'toolCall', id: 'c2' }] },
        { role: 'toolResult', toolCallId: 'c2', toolName: 'read', content: [{ type: 'text', text: 'recent' }] },
      ];
      const outMsgs = await host.emitContext(bigMsg);
      const folded = JSON.stringify(outMsgs).includes('[folded f1-');
      if (folded !== flags.folding) {
        comboOk = false;
        comboDetail = `mask=${mask} folding=${folded} want=${flags.folding}`;
        break;
      }

      await host.emitBeforeSettle([{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'done' }]);

      const summary = mounted.recorder.summarize();
      if (!flags.folding && summary.layer_activations.folding !== 0) {
        comboOk = false;
        comboDetail = `mask=${mask} folding activated while off`;
        break;
      }
      if (!flags.gskills && summary.layer_activations.gskills !== 0) {
        comboOk = false;
        comboDetail = `mask=${mask} gskills activated while off`;
        break;
      }
      if (!flags.memoryNotes && summary.layer_activations.memory_notes !== 0) {
        comboOk = false;
        comboDetail = `mask=${mask} memory_notes activated while off`;
        break;
      }
      if (!flags.leanReview && summary.layer_activations.lean_review !== 0) {
        comboOk = false;
        comboDetail = `mask=${mask} lean_review activated while off`;
        break;
      }
      if (summary.stop_gate_checked !== flags.stopGate || (!flags.stopGate && summary.layer_activations.stop_gate !== 0)) {
        comboOk = false;
        comboDetail = `mask=${mask} stop_gate=${summary.stop_gate_checked} want=${flags.stopGate}`;
        break;
      }
      await host.emitShutdown();
    }
    checks.push({ suite: 'toggle-isolation', name: 'all_32_combinations_zero_cross_contamination', passed: comboOk, detail: comboDetail });

    // Verify "--" argv boundary prevents prompt text from flipping flags
    const parsedBoundary = parseFlagsFromArgv(['--folding', '--', '--gskills', '--memory-notes', '--lean-review', '--stop-gate']);
    const boundaryOk = parsedBoundary.folding && !parsedBoundary.gskills && !parsedBoundary.memoryNotes && !parsedBoundary.leanReview && !parsedBoundary.stopGate;
    checks.push({ suite: 'toggle-isolation', name: 'argv_double_dash_boundary', passed: boundaryOk, detail: JSON.stringify(parsedBoundary) });

    // Suite 2: Folding store security & planted-bug checks
    const store = createSessionFoldStore('sess-A', root);
    const dirMode = statSync(store.dir).mode & 0o777;
    const id = store.spill('sess-A', 'SECRET_BODY_' + 'A'.repeat(2000));
    const crossRead = store.unfold('sess-B', id);
    const traversalRead = store.unfold('sess-A', '../etc/passwd');
    const cappedRead = store.unfold('sess-A', id, 200);
    let crossWriteBlocked = false;
    try { store.spill('sess-B', 'bad'); } catch { crossWriteBlocked = true; }
    store.cleanup();
    const cleaned = !existsSync(store.dir);
    checks.push({
      suite: 'folding-security',
      name: 'per_session_0700_and_cross_session_refusal',
      passed: dirMode === 0o700 && !crossRead.found && !traversalRead.found && crossWriteBlocked && cappedRead.found && cappedRead.totalChars === 200 && cleaned,
      detail: `mode=${dirMode.toString(8)} crossRead=${crossRead.found} traversal=${traversalRead.found} crossWriteBlocked=${crossWriteBlocked} capped=${cappedRead.totalChars} cleaned=${cleaned}`,
    });

    // Suite 2b: Compaction-only folding keeps prefix byte-identical between compaction boundaries
    // and refuses micro-compactions below the minimum savings floor.
    const foldWs = join(root, 'fold-compaction-ws');
    mkdirSync(foldWs, { recursive: true });
    const foldHost = new FakePiHost();
    const foldMounted = mountIdealHarness(
      foldHost,
      createDefaultConfig({
        sessionId: 'fold-append-1',
        workspaceDir: foldWs,
        flags: { folding: true, gskills: false, memoryNotes: false, leanReview: false, stopGate: false },
        folding: { baseDir: root, budgetTokens: 10_000, triggerRatio: 0.6, compactionOnly: true, targetRatio: 0.35, keepSteps: 1, minChars: 200, overheadTokens: 500 },
      }),
    );
    const turn1Msgs: AgentMessageLike[] = [
      { role: 'user', content: 'Inspect logs' },
      { role: 'assistant', content: [{ type: 'toolCall', id: 'f-tc1' }] },
      { role: 'toolResult', toolCallId: 'f-tc1', toolName: 'read', content: [{ type: 'text', text: 'A'.repeat(6000) }] },
    ];
    const out1 = await foldHost.emitContext(turn1Msgs);
    const turn2Msgs: AgentMessageLike[] = [
      ...turn1Msgs,
      { role: 'assistant', content: [{ type: 'toolCall', id: 'f-tc2' }] },
      { role: 'toolResult', toolCallId: 'f-tc2', toolName: 'read', content: [{ type: 'text', text: 'B'.repeat(6000) }] },
    ];
    const out2 = await foldHost.emitContext(turn2Msgs);
    const prefixImmutableBelowThreshold =
      JSON.stringify(out2.slice(0, out1.length)) === JSON.stringify(out1) &&
      !JSON.stringify(out2).includes('[folded ') &&
      foldMounted.folding?.compactionEpoch === 0;
    const turn3Msgs: AgentMessageLike[] = [
      ...turn2Msgs,
      { role: 'assistant', content: [{ type: 'toolCall', id: 'f-tc3' }] },
      { role: 'toolResult', toolCallId: 'f-tc3', toolName: 'read', content: [{ type: 'text', text: 'C'.repeat(16_000) }] },
    ];
    const out3 = await foldHost.emitContext(turn3Msgs);
    const compactedAtThreshold =
      JSON.stringify(out3).includes('[folded f1-') && foldMounted.folding?.compactionEpoch === 1;
    const turn4Msgs: AgentMessageLike[] = [
      ...turn3Msgs,
      { role: 'assistant', content: [{ type: 'toolCall', id: 'f-tc4' }] },
      { role: 'toolResult', toolCallId: 'f-tc4', toolName: 'read', content: [{ type: 'text', text: 'small follow-up' }] },
    ];
    const out4 = await foldHost.emitContext(turn4Msgs);
    const prefixImmutableAfterCompaction =
      JSON.stringify(out4.slice(0, out3.length)) === JSON.stringify(out3) &&
      foldMounted.folding?.compactionEpoch === 1;
    await foldHost.emitShutdown();

    // Planted micro-compaction check: crossing threshold with only ~250 foldable tokens must NOT bust prefix.
    const microHost = new FakePiHost();
    const microMounted = mountIdealHarness(
      microHost,
      createDefaultConfig({
        sessionId: 'fold-micro-reject',
        workspaceDir: foldWs,
        flags: { folding: true, gskills: false, memoryNotes: false, leanReview: false, stopGate: false },
        folding: { baseDir: root, budgetTokens: 7_500, triggerRatio: 0.6, compactionOnly: true, targetRatio: 0.4, keepSteps: 1, minChars: 600, overheadTokens: 1_800 },
      }),
    );
    const microMsgs: AgentMessageLike[] = [
      { role: 'user', content: 'U'.repeat(4_000) },
      { role: 'assistant', content: [{ type: 'toolCall', id: 'mtc1' }] },
      { role: 'toolResult', toolCallId: 'mtc1', toolName: 'read', content: [{ type: 'text', text: 'M'.repeat(1_200) }] },
      { role: 'assistant', content: [{ type: 'toolCall', id: 'mtc2' }] },
      { role: 'toolResult', toolCallId: 'mtc2', toolName: 'read', content: [{ type: 'text', text: 'K'.repeat(12_000) }] },
    ];
    const microOut = await microHost.emitContext(microMsgs);
    const microCompactionRejected =
      microMounted.folding?.compactionEpoch === 0 && !JSON.stringify(microOut).includes('[folded ');
    await microHost.emitShutdown();

    checks.push({
      suite: 'folding-compaction-only',
      name: 'append_only_prefix_between_compactions',
      passed: prefixImmutableBelowThreshold && compactedAtThreshold && prefixImmutableAfterCompaction && microCompactionRejected,
      detail: `below=${prefixImmutableBelowThreshold} compacted=${compactedAtThreshold} after=${prefixImmutableAfterCompaction} microRejected=${microCompactionRejected}`,
    });

    // Suite 3: Lean review git-free diff catches modified & added files
    const revWs = join(root, 'rev-ws');
    mkdirSync(revWs, { recursive: true });
    writeRel(revWs, 'src/a.mjs', 'export const x = 1;\n');
    const revHost = new FakePiHost();
    const revMounted = mountIdealHarness(
      revHost,
      resolveRuntimeConfig(flagsToCliArgs({ folding: false, gskills: false, memoryNotes: false, leanReview: true, stopGate: false }), {}, {
        sessionId: 'rev-1',
        workspaceDir: revWs,
        flags: { folding: false, gskills: false, memoryNotes: false, leanReview: true, stopGate: false },
      }),
    );
    writeRel(revWs, 'src/a.mjs', 'export const x = 2;\n');
    writeRel(revWs, 'src/b.mjs', 'export const y = 3;\n');
    const revTool = revHost.tools.get('lean_review');
    const revRes = revTool ? await revTool.execute('tc-rev', { summary: 'test edit' }) : null;
    const revText = revRes?.content[0]?.text ?? '';
    const revSummary = revMounted.recorder.summarize();
    checks.push({
      suite: 'lean-review',
      name: 'git_free_diff_detects_edits_and_records_exposure',
      passed: revSummary.lean_review_ran && revText.includes('src/a.mjs') && revText.includes('src/b.mjs') && revText.includes('+export const x = 2;'),
      detail: `ran=${revSummary.lean_review_ran} len=${revText.length}`,
    });

    // Suite 3b: Memory notes exposure ignores failed reads/edits and counts only successful operations
    const memWs = join(root, 'mem-ws');
    mkdirSync(memWs, { recursive: true });
    const memHost = new FakePiHost();
    const memMounted = mountIdealHarness(
      memHost,
      createDefaultConfig({
        sessionId: 'mem-1',
        workspaceDir: memWs,
        flags: { folding: false, gskills: false, memoryNotes: true, leanReview: false },
      }),
    );
    await memHost.emitToolCall('read', { path: 'notes/missing.md' }, 'tc-miss');
    await memHost.emitToolResult('read', [{ type: 'text', text: 'ENOENT' }], { toolCallId: 'tc-miss', input: { path: 'notes/missing.md' }, isError: true });
    await memHost.emitToolCall('edit', { path: 'notes/open-work.md' }, 'tc-bad-edit');
    await memHost.emitToolResult('edit', [{ type: 'text', text: 'edit failed' }], { toolCallId: 'tc-bad-edit', input: { path: 'notes/open-work.md' }, isError: true });
    const afterFailed = memMounted.recorder.summarize();
    writeRel(memWs, 'notes/open-work.md', '# open work\n');
    await memHost.emitToolCall('read', { path: 'notes/open-work.md' }, 'tc-ok-read');
    await memHost.emitToolResult('read', [{ type: 'text', text: '# open work' }], { toolCallId: 'tc-ok-read', input: { path: 'notes/open-work.md' }, isError: false });
    const afterOk = memMounted.recorder.summarize();
    checks.push({
      suite: 'memory-notes',
      name: 'failed_calls_do_not_inflate_exposure',
      passed: !afterFailed.notes_read && !afterFailed.notes_updated && afterOk.notes_read && !afterOk.notes_updated,
      detail: `afterFailed=${afterFailed.notes_read}/${afterFailed.notes_updated} afterOk=${afterOk.notes_read}/${afterOk.notes_updated}`,
    });

    // Suite 3c: Clean-room --stop-gate remind -> dedup -> accept + max-2 cap + cross-family target
    const sgWs = join(root, 'sg-ws');
    mkdirSync(sgWs, { recursive: true });
    const sgHost = new FakePiHost();
    const seenPrompts: string[] = [];
    const seenTargets: string[] = [];
    let sgStep = 0;
    const sgMounted = mountIdealHarness(
      sgHost,
      createDefaultConfig({
        sessionId: 'sg-1',
        workspaceDir: sgWs,
        flags: { folding: false, gskills: false, memoryNotes: false, leanReview: false, stopGate: true },
        stopGate: { model: 'anthropic:claude-opus-5-5', effort: 'high', maxReminds: 2 },
      }),
      {
        stopGateEvaluator: async (input) => {
          sgStep += 1;
          seenPrompts.push(input.userPrompt);
          seenTargets.push(`${input.target.canonical}@${input.effort}`);
          if (sgStep === 1) return { decision: 'remind', reason: 'post-edit test missing', next_step: 'Run node --test now' };
          if (sgStep === 2) return { decision: 'remind', reason: 'edge case unchecked', next_step: 'Verify empty input edge case' };
          return { decision: 'remind', reason: 'should not be called past cap', next_step: 'extra step' };
        },
      },
    );
    const baseMsgs: AgentMessageLike[] = [
      { role: 'user', content: 'Fix parser and run node --test' },
      { role: 'assistant', content: 'Fixed.' },
    ];
    const r1 = await sgHost.emitBeforeSettle(baseMsgs, { ctx: { model: { provider: 'ideal-google', id: 'gemini-4-neon' } } });
    const r2 = await sgHost.emitBeforeSettle(baseMsgs, { ctx: { model: { provider: 'ideal-google', id: 'gemini-4-neon' } } });
    const r3 = await sgHost.emitBeforeSettle(baseMsgs, { ctx: { model: { provider: 'ideal-google', id: 'gemini-4-neon' } } });
    const sgSum = sgMounted.recorder.summarize();
    const sgOk =
      r1.continue === true &&
      r1.entries.length === 1 &&
      String(r1.entries[0]?.content ?? '').includes('<system-reminder>') &&
      r2.continue === true &&
      seenPrompts[1]?.includes('Run node --test now') &&
      r3.continue === false &&
      sgStep === 2 &&
      seenTargets[0] === 'anthropic:claude-opus-5-5@high' &&
      sgSum.stop_gate_checked &&
      sgSum.stop_gate_reminded &&
      sgSum.counts.stop_gate_reminds === 2 &&
      sgSum.counts.stop_gate_cap_reached === 1;
    checks.push({
      suite: 'stop-gate',
      name: 'remind_dedup_cap_and_cross_family_supervision',
      passed: sgOk,
      detail: `r1=${r1.continue} r2=${r2.continue} r3=${r3.continue} calls=${sgStep} target=${seenTargets[0]}`,
    });

    // Suite 4: Stage-0 task graders (starter fails, reference passes, planted subtle bug fails, .git absent)
    for (const task of STAGE0_TASKS) {
      const tws = join(root, 'task-' + task.id);
      task.materialize(tws);
      const hasGit = existsSync(join(tws, '.git'));
      const gStarter = task.grade(tws);
      applyReferenceSolution(task.id, tws);
      const gRef = task.grade(tws);
      plantSubtleBug(task.id, tws);
      const gBroken = task.grade(tws);

      const ok = !hasGit && !gStarter.passed && gRef.passed && gRef.score === 1 && !gBroken.passed;
      checks.push({
        suite: 'task-graders',
        name: task.id,
        passed: ok,
        detail: `noGit=${!hasGit} starter=${gStarter.passed_checks}/${gStarter.total_checks} ref=${gRef.passed_checks}/${gRef.total_checks} plantedBug=${gBroken.passed_checks}/${gBroken.total_checks}`,
      });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }

  const passed = checks.filter((c) => c.passed).length;
  const failed = checks.length - passed;
  return { ok: failed === 0, passed, failed, checks };
}

if (import.meta.main) {
  const report = await runIdealHarnessSelftest();
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.ok ? 0 : 1);
}
