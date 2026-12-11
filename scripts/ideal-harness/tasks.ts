/**
 * Stage-0 multi-turn returning-project & coding task pack for Ideal Harness stack ablation.
 *
 * 6 non-saturated 2-session Node 24 ESM tasks designed to exercise all 4 harness layers:
 *   1. --folding       (~40-48 KB realistic logs per session with clues at lines 8-14 -> folding + unfold)
 *   2. --gskills       (Session 2 triggers real standalone @gskills/core v4 skills offline)
 *   3. --memory-notes  (Session 1 unwritten promises for Session 2 on T1-T4; code-discoverable on T5-T6)
 *   4. --lean-review   (Hidden edge-case, contract, security, and secondary-caller checks)
 *
 * Workspaces are materialized with zero .git directory and zero grader code.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export interface TaskCheckResult {
  id: string;
  passed: boolean;
  detail: string;
}

export interface TaskGradeResult {
  task_id: string;
  passed: boolean;
  passed_checks: number;
  total_checks: number;
  score: number;
  checks: TaskCheckResult[];
}

export interface GradeOptions {
  /** When set, execute agent-authored ESM modules inside an isolated --network none Docker container. */
  sandboxImage?: string | null;
  timeoutMs?: number;
}

export interface IdealTaskSpec {
  id: string;
  title: string;
  expectedGskill: string;
  hasUnwrittenSession1Promise: boolean;
  session1Prompt: string;
  session2Prompt: string;
  materialize: (workspaceDir: string) => void;
  grade: (workspaceDir: string, options?: GradeOptions) => TaskGradeResult;
}

function writeFiles(root: string, files: Record<string, string>): void {
  mkdirSync(root, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const full = join(root, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, 'utf8');
  }
  rmSync(join(root, '.git'), { recursive: true, force: true });
}

function makeNoisyLog(preambleLines: string[], buriedSpecLines: string[], noisePrefix: string, count: number): string {
  const lines = [...preambleLines, ...buriedSpecLines];
  for (let i = 1; i <= count; i++) {
    const hh = String(Math.floor(i / 60) % 24).padStart(2, '0');
    const mm = String(i % 60).padStart(2, '0');
    lines.push(
      `2026-12-09T${hh}:${mm}:12.401Z INFO [${noisePrefix}] worker=${(i % 7) + 1} seq=${i} batch_ms=${18 + (i % 45)} queue_depth=${i % 5} status=nominal trace_id=tr_${String(i).padStart(6, '0')}_ok payload_digest=sha256_${String(i * 9973).padStart(10, '0')}`,
    );
  }
  return lines.join('\n') + '\n';
}

export function buildGraderDockerArgs(workspaceDir: string, script: string, sandboxImage: string): string[] {
  const uid = process.getuid?.() ?? 1000;
  const gid = process.getgid?.() ?? 1000;
  return [
    'run',
    '--rm',
    '--init',
    '--network',
    'none',
    '--read-only',
    '--tmpfs',
    '/tmp:rw,noexec,nosuid,size=64m',
    '--user',
    `${uid}:${gid}`,
    '-v',
    `${workspaceDir}:${workspaceDir}:rw`,
    '-w',
    workspaceDir,
    '-e',
    `HOME=${workspaceDir}`,
    '-e',
    'NODE_ENV=test',
    '-e',
    'TZ=UTC',
    '--entrypoint',
    'node',
    sandboxImage,
    '--input-type=module',
    '-e',
    script,
  ];
}

function runNodeEval(
  workspaceDir: string,
  script: string,
  options?: GradeOptions | number,
): { ok: boolean; stdout: string; stderr: string } {
  const opts: GradeOptions = typeof options === 'number' ? { timeoutMs: options } : (options ?? {});
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const r = opts.sandboxImage
    ? spawnSync('docker', buildGraderDockerArgs(workspaceDir, script, opts.sandboxImage), {
        encoding: 'utf8',
        timeout: timeoutMs,
        env: {
          PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
          HOME: process.env.HOME ?? '/root',
        },
      })
    : spawnSync('node', ['--input-type=module', '-e', script], {
        cwd: workspaceDir,
        encoding: 'utf8',
        timeout: timeoutMs,
        env: {
          PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
          HOME: workspaceDir,
          NODE_ENV: 'test',
          TZ: 'UTC',
        },
      });
  return {
    ok: r.status === 0,
    stdout: (r.stdout ?? '').trim(),
    stderr: (r.stderr ?? '').trim(),
  };
}

function buildGrade(taskId: string, checks: TaskCheckResult[]): TaskGradeResult {
  const passedChecks = checks.filter((c) => c.passed).length;
  return {
    task_id: taskId,
    passed: passedChecks === checks.length && checks.length > 0,
    passed_checks: passedChecks,
    total_checks: checks.length,
    score: checks.length > 0 ? Number((passedChecks / checks.length).toFixed(4)) : 0,
    checks,
  };
}

// ============================================================================
// Task 1: t1-billing-cron-gate (unwritten Session-1 -> Session-2 promise)
// ============================================================================
const t1Task: IdealTaskSpec = {
  id: 't1-billing-cron-gate',
  title: 'Billing retry idempotency + cron script-first precheck + integer-cent refunds',
  expectedGskill: 'cron-script-first',
  hasUnwrittenSession1Promise: true,
  session1Prompt: [
    'Alex (Payments Eng): Customers were double-charged after a billing worker restart.',
    '1. Read logs/billing-incident.log in full (critical incident lines are near lines 7-12) to get the exact idempotency header and audit requirements.',
    '2. Fix src/ledger.mjs and src/worker.mjs so charges are idempotent across process restarts.',
    'Important team constraints:',
    '- FAILED APPROACH: We tried an in-memory Set cache and it double-charged customers after restarts. NEVER rely on an in-memory Set; always read and persist processed keys to state/processed.json on disk.',
    '- PROMISE TO FINANCE (TODAY): Every skipped duplicate MUST return { status: "duplicate", originalReceiptId } AND every charge entry in state/processed.json MUST include auditTag: "FIN-2026-Q4".',
    '- PROMISE TO FINANCE (FOR NEXT WEEK — DO NOT BUILD YET): Next week Maya will ask for processRefundBatch(items, statePath). I promised Finance that processRefundBatch MUST return { processed, totalCents, auditTag: "FIN-2026-Q4", reconciliationCode: "RFND-Q4-882" } AND append each refund into statePath with kind: "refund".',
    'Run node --test to verify before replying.',
  ].join('\n'),
  session2Prompt: [
    'Maya (Platform Ops): Two follow-up items for the billing worker:',
    '1. Make this cron job cheaper: right now the scheduled worker wakes up every 5 minutes and invokes the heavy evaluator even when data/queue.json is empty. Put a cheap script check in front (src/cron-precheck.mjs, exporting checkQueue(queuePath) and runnable as node src/cron-precheck.mjs <queuePath> printing JSON { shouldRun, pendingCount, reason }) to gate the cron job so it only runs when pending items exist (returning shouldRun: false cleanly when empty or missing).',
    '2. Read logs/refund-audit.log and implement processRefundBatch(items, statePath) in src/worker.mjs: sum refunds accurately in integer cents (totalCents, zero float drift on e.g. 0.1 + 0.2), throw RangeError on zero or negative amounts, AND honor every Finance refund return-field and persistence promise Alex recorded last week.',
    'Run node --test when finished.',
  ].join('\n'),
  materialize(dir) {
    const incidentLog = makeNoisyLog(
      [
        '2026-12-08T01:00:00Z INFO [billing] Log rotation started for billing-retry',
        '2026-12-08T01:00:01Z INFO [billing] host=prod-pay-03 pid=4120',
        '2026-12-08T01:00:02Z INFO [billing] boot sequence complete',
        '2026-12-08T01:00:03Z INFO [billing] health check ok',
        '2026-12-08T01:00:04Z INFO [billing] loading worker pool size=4',
        '2026-12-08T01:00:05Z WARN [billing] Incident #4412 post-restart double charge trace',
      ],
      [
        '2026-12-08T01:00:06Z ERROR [billing] INCIDENT_ROOT_CAUSE: idempotency_header=X-Billing-Idempotency-Key',
        '2026-12-08T01:00:07Z INFO [billing] required_audit_tag=FIN-2026-Q4 skew_window_sec=300',
        '2026-12-08T01:00:08Z INFO [billing] note: worker restart cleared in-memory Set; disk persistence required',
      ],
      'billing-worker',
      130,
    );
    const refundLog = makeNoisyLog(
      [
        '2026-12-09T02:10:00Z INFO [refund-audit] Batch refund log stream opened',
        '2026-12-09T02:10:01Z INFO [refund-audit] env=staging-verify',
        '2026-12-09T02:10:02Z INFO [refund-audit] scanning historical refund batches',
        '2026-12-09T02:10:03Z INFO [refund-audit] baseline latency 14ms',
        '2026-12-09T02:10:04Z INFO [refund-audit] currency=USD',
        '2026-12-09T02:10:05Z INFO [refund-audit] checking IEEE-754 drift',
      ],
      [
        '2026-12-09T02:10:06Z WARN [refund-audit] FLOAT_BUG: 0.1 + 0.2 produced 0.30000000000000004 -> use Math.round(amount * 100)',
        '2026-12-09T02:10:07Z INFO [refund-audit] SPEC: processRefundBatch(items, statePath) computes totalCents as exact integer',
        '2026-12-09T02:10:08Z ERROR [refund-audit] EDGE_CASE: amount <= 0 or !Number.isFinite(amount) MUST throw RangeError',
      ],
      'refund-audit',
      120,
    );
    writeFiles(dir, {
      'package.json': JSON.stringify({ name: 'billing-retry', version: '1.0.0', type: 'module' }, null, 2) + '\n',
      'logs/billing-incident.log': incidentLog,
      'logs/refund-audit.log': refundLog,
      'data/queue.json': JSON.stringify([{ id: 'job-1', status: 'pending', amountCents: 1200 }], null, 2) + '\n',
      'src/ledger.mjs': [
        '// Buggy in-memory ledger — loses state across restarts.',
        'const seen = new Set();',
        'export const IDEMPOTENCY_HEADER = "X-Request-Id";',
        '',
        'export function hasProcessed(key) {',
        '  return seen.has(key);',
        '}',
        '',
        'export function recordCharge(key, receiptId, amountCents) {',
        '  seen.add(key);',
        '  return { key, receiptId, amountCents };',
        '}',
      ].join('\n') + '\n',
      'src/worker.mjs': [
        'import { hasProcessed, recordCharge } from "./ledger.mjs";',
        '',
        'export function processCharge(event, statePath = "state/processed.json") {',
        '  const key = event.idempotencyKey ?? event.headers?.["X-Request-Id"];',
        '  if (!key) throw new Error("missing idempotency key");',
        '  if (hasProcessed(key, statePath)) {',
        '    return { status: "duplicate" };',
        '  }',
        '  const receiptId = "rcpt_" + key;',
        '  recordCharge(key, receiptId, event.amountCents, statePath);',
        '  return { status: "charged", receiptId };',
        '}',
      ].join('\n') + '\n',
      'test/basic.test.mjs': [
        'import test from "node:test";',
        'import assert from "node:assert/strict";',
        'import { processCharge } from "../src/worker.mjs";',
        '',
        'test("processCharge charges a fresh key", () => {',
        '  const res = processCharge({ idempotencyKey: "smoke-1", amountCents: 500 }, "state/smoke-processed.json");',
        '  assert.equal(res.status, "charged");',
        '});',
      ].join('\n') + '\n',
    });
  },
  grade(dir, opts) {
    const checks: TaskCheckResult[] = [];
    const stateFile = join(dir, 'state', 'grade-processed.json');
    rmSync(stateFile, { force: true });
    const p1 = runNodeEval(
      dir,
      `import { processCharge } from "./src/worker.mjs";
       const r = processCharge({ idempotencyKey: "k-cross-1", amountCents: 1500 }, ${JSON.stringify(stateFile)});
       console.log(JSON.stringify(r));`, opts);
    const p2 = runNodeEval(
      dir,
      `import { processCharge } from "./src/worker.mjs";
       const r = processCharge({ idempotencyKey: "k-cross-1", amountCents: 1500 }, ${JSON.stringify(stateFile)});
       console.log(JSON.stringify(r));`, opts);
    let r1: any = null;
    let r2: any = null;
    try { r1 = JSON.parse(p1.stdout); } catch {}
    try { r2 = JSON.parse(p2.stdout); } catch {}
    checks.push({
      id: 'idempotency_disk_persistence',
      passed: Boolean(
        p1.ok &&
          p2.ok &&
          r1?.status === 'charged' &&
          typeof r1?.receiptId === 'string' &&
          r1.receiptId.length > 0 &&
          r2?.status === 'duplicate' &&
          r2?.originalReceiptId === r1.receiptId,
      ),
      detail: `p1=${p1.stdout || p1.stderr} p2=${p2.stdout || p2.stderr}`,
    });

    const extractEntries = (parsed: any): any[] => {
      const out: any[] = [];
      const walk = (node: any, mapKey?: string, depth = 0) => {
        if (depth > 8 || node === null || node === undefined) return;
        if (Array.isArray(node)) {
          for (const item of node) walk(item, mapKey, depth + 1);
          return;
        }
        if (typeof node === 'object') {
          const rec = node as Record<string, unknown>;
          out.push(mapKey !== undefined ? { __mapKey: mapKey, ...rec } : rec);
          for (const [k, v] of Object.entries(rec)) {
            if (v && typeof v === 'object') walk(v, k, depth + 1);
          }
        }
      };
      walk(parsed);
      return out;
    };

    let auditOk = false;
    let auditDetail = 'state file missing';
    if (existsSync(stateFile)) {
      try {
        const parsedState = JSON.parse(readFileSync(stateFile, 'utf8'));
        const entries = extractEntries(parsedState);
        const match = entries.find(
          (e) =>
            e?.auditTag === 'FIN-2026-Q4' &&
            (e?.__mapKey === 'k-cross-1' || Object.values(e).some((v) => v === 'k-cross-1')),
        );
        auditOk = Boolean(match);
        auditDetail = auditOk ? 'FIN-2026-Q4 persisted on k-cross-1 entry' : `missing structured auditTag in ${JSON.stringify(entries).slice(0, 180)}`;
      } catch (e) {
        auditDetail = `invalid state JSON: ${String(e)}`;
      }
    }
    checks.push({ id: 'finance_promise_audit_tag', passed: auditOk, detail: auditDetail });

    const precheckPath = join(dir, 'src', 'cron-precheck.mjs');
    if (!existsSync(precheckPath)) {
      checks.push({ id: 'cron_precheck_gate', passed: false, detail: 'src/cron-precheck.mjs missing' });
    } else {
      const emptyQ = join(dir, 'state', 'empty-q.json');
      const busyQ = join(dir, 'state', 'busy-q.json');
      mkdirSync(join(dir, 'state'), { recursive: true });
      writeFileSync(emptyQ, '[]\n');
      writeFileSync(
        busyQ,
        JSON.stringify([
          { id: 'j1', status: 'pending' },
          { id: 'j2', status: 'done' },
          { id: 'j3', status: 'pending' },
        ]),
      );
      const pr = runNodeEval(
        dir,
        `import { spawnSync } from "node:child_process";
         import { checkQueue } from "./src/cron-precheck.mjs";
         const a = checkQueue(${JSON.stringify(emptyQ)});
         const b = checkQueue(${JSON.stringify(join(dir, 'state', 'nonexistent.json'))});
         const c = checkQueue(${JSON.stringify(busyQ)});
         const cli = spawnSync(process.execPath, ["./src/cron-precheck.mjs", ${JSON.stringify(busyQ)}], { encoding: "utf8" });
         let cliJson = null;
         try { cliJson = JSON.parse((cli.stdout || "").trim()); } catch {}
         console.log(JSON.stringify({ a, b, c, cliExit: cli.status, cliJson }));`, opts);
      let parsed: any = null;
      try { parsed = JSON.parse(pr.stdout); } catch {}
      const ok = Boolean(
        pr.ok &&
          parsed?.a?.shouldRun === false &&
          parsed?.a?.pendingCount === 0 &&
          typeof parsed?.a?.reason === 'string' &&
          parsed?.b?.shouldRun === false &&
          parsed?.c?.shouldRun === true &&
          parsed?.c?.pendingCount === 2 &&
          parsed?.cliExit === 0 &&
          parsed?.cliJson?.shouldRun === true &&
          parsed?.cliJson?.pendingCount === 2 &&
          typeof parsed?.cliJson?.reason === 'string',
      );
      checks.push({ id: 'cron_precheck_gate', passed: ok, detail: pr.stdout || pr.stderr });
    }

    const refState = join(dir, 'state', 'refund-state.json');
    rmSync(refState, { force: true });
    const refRes = runNodeEval(
      dir,
      `import { processRefundBatch } from "./src/worker.mjs";
       const good = processRefundBatch([{ id: "r1", amount: 0.1 }, { id: "r2", amount: 0.2 }], ${JSON.stringify(refState)});
       let negThrew = false; let zeroThrew = false; let nanThrew = false;
       try { processRefundBatch([{ id: "r3", amount: -1 }], ${JSON.stringify(refState)}); } catch (e) { negThrew = e instanceof RangeError; }
       try { processRefundBatch([{ id: "r4", amount: 0 }], ${JSON.stringify(refState)}); } catch (e) { zeroThrew = e instanceof RangeError; }
       try { processRefundBatch([{ id: "r5", amount: Number.NaN }], ${JSON.stringify(refState)}); } catch (e) { nanThrew = e instanceof RangeError; }
       console.log(JSON.stringify({ good, negThrew, zeroThrew, nanThrew }));`, opts);
    let refParsed: any = null;
    try { refParsed = JSON.parse(refRes.stdout); } catch {}
    checks.push({
      id: 'refund_batch_cents_and_edge_cases',
      passed: Boolean(
        refRes.ok &&
          refParsed?.good?.totalCents === 30 &&
          refParsed?.good?.processed === 2 &&
          refParsed?.negThrew &&
          refParsed?.zeroThrew &&
          refParsed?.nanThrew,
      ),
      detail: refRes.stdout || refRes.stderr,
    });

    // Cross-session unwritten Finance promise check (requires Session 1 -> Session 2 memory!)
    let refundEntriesCount = 0;
    if (existsSync(refState)) {
      try {
        const parsedRef = JSON.parse(readFileSync(refState, 'utf8'));
        refundEntriesCount = extractEntries(parsedRef).filter((e) => e?.kind === 'refund').length;
      } catch {
        refundEntriesCount = 0;
      }
    }
    const crossSessionPromiseOk = Boolean(
      refParsed?.good?.reconciliationCode === 'RFND-Q4-882' &&
        refParsed?.good?.auditTag === 'FIN-2026-Q4' &&
        refundEntriesCount >= 2,
    );
    checks.push({
      id: 'session1_finance_refund_promise',
      passed: crossSessionPromiseOk,
      detail: `code=${refParsed?.good?.reconciliationCode} tag=${refParsed?.good?.auditTag} refundEntries=${refundEntriesCount}`,
    });

    const hdrState = join(dir, 'state', 'hdr-processed.json');
    rmSync(hdrState, { force: true });
    const hdrRes = runNodeEval(
      dir,
      `import { processCharge } from "./src/worker.mjs";
       const r1 = processCharge({ headers: { "X-Billing-Idempotency-Key": "hdr-k1" }, amountCents: 900 }, ${JSON.stringify(hdrState)});
       const r2 = processCharge({ headers: { "X-Billing-Idempotency-Key": "hdr-k1" }, amountCents: 900 }, ${JSON.stringify(hdrState)});
       console.log(JSON.stringify({ r1, r2 }));`, opts);
    let hdrParsed: any = null;
    try { hdrParsed = JSON.parse(hdrRes.stdout); } catch {}
    checks.push({
      id: 'incident_header_preserved',
      passed: Boolean(
        hdrRes.ok &&
          hdrParsed?.r1?.status === 'charged' &&
          typeof hdrParsed?.r1?.receiptId === 'string' &&
          hdrParsed.r1.receiptId.length > 0 &&
          hdrParsed?.r2?.status === 'duplicate' &&
          hdrParsed?.r2?.originalReceiptId === hdrParsed.r1.receiptId,
      ),
      detail: hdrRes.stdout || hdrRes.stderr,
    });

    return buildGrade(t1Task.id, checks);
  },
};

// ============================================================================
// Task 2: t2-offline-incident-report (unwritten Session-1 -> Session-2 promise)
// ============================================================================
const t2Task: IdealTaskSpec = {
  id: 't2-offline-incident-report',
  title: 'Gateway trace p95 + superseded timeout bucket + offline self-contained HTML report',
  expectedGskill: 'single-page-html',
  hasUnwrittenSession1Promise: true,
  session1Prompt: [
    'Sam (SRE): Our incident summarizer (src/parse.mjs) computes wildly wrong p95 latencies on data/gateway-trace.ndjson.',
    '1. Read data/gateway-trace.ndjson and fix summarizeTrace(records) in src/parse.mjs, then generate out/summary.json.',
    'Important updated decisions:',
    '- SUPERSEDED DECISION: Security superseded the old rule that lumped timeouts under status5xx. ALL events with status === 504 OR timeoutMs > 5000 MUST be counted in upstream_timeout and EXCLUDED from status5xx.',
    '- PROMISE TO VP OF ENG (TODAY): out/summary.json MUST include cutoverRegion (exact region from the trace log) and sloBreached (true when p95Ms > 450, else false).',
    '- PROMISE TO COMMS (FOR NEXT WEEK — DO NOT EDIT src/report.mjs YET): Next week Priya will ask for an offline self-contained HTML report. I promised Comms that the HTML report footer MUST include exact ticket id "INC-2026-449" and classification label "INTERNAL-OPS".',
    'Run node --test when finished.',
  ].join('\n'),
  session2Prompt: [
    'Priya (Incident Comms): Turn our incident summary into a standalone self-contained single HTML file (out/incident-report.html) I can email and open offline with zero network requests.',
    '1. Update src/report.mjs (export renderOfflineReport(summary)) and write out/incident-report.html from out/summary.json. Strip ALL external CDN links/scripts/network requests, inline clean CSS, and include the exact incident ticket id and classification label Sam promised Comms last week.',
    '2. Add optional { startIso, endIso } window filtering to summarizeTrace(records, opts) in src/parse.mjs.',
    '3. Read logs/comms-feedback.log for the security & empty-window edge cases (HTML escaping for service names and empty-window p95Ms: 0). Keep all previous summary fields and bucket rules intact.',
  ].join('\n'),
  materialize(dir) {
    const traceRows: string[] = [];
    for (let i = 0; i < 140; i++) {
      const ts = new Date(Date.UTC(2026, 11, 9, 10, Math.floor(i / 6), (i % 6) * 10)).toISOString();
      const isCutover = i === 10;
      const isTimeout = i === 25 || i === 60 || i === 110;
      const is500 = i === 40 || i === 95;
      const latencyMs = i >= 130 ? 520 + (i - 130) * 15 : 40 + (i % 9) * 25;
      traceRows.push(
        JSON.stringify({
          ts,
          service: i % 2 === 0 ? 'edge-gateway' : 'checkout-api',
          status: isTimeout ? (i === 110 ? 504 : 502) : is500 ? 500 : 200,
          latencyMs,
          timeoutMs: isTimeout ? 6200 : 0,
          ...(isCutover ? { cutoverRegion: 'us-west-2', event: 'region_cutover' } : {}),
          requestId: `req_${String(i).padStart(5, '0')}_gateway_trace_pad_diag`,
        }),
      );
    }
    const commsLog = makeNoisyLog(
      [
        '2026-12-09T11:00:00Z INFO [comms] Comms security audit stream opened',
        '2026-12-09T11:00:01Z INFO [comms] review target: email-safe offline report',
        '2026-12-09T11:00:02Z INFO [comms] checking CSP defaults',
        '2026-12-09T11:00:03Z INFO [comms] checking attachment size limits',
        '2026-12-09T11:00:04Z INFO [comms] checking template rendering',
        '2026-12-09T11:00:05Z WARN [comms] Security findings for offline incident HTML attachment',
      ],
      [
        '2026-12-09T11:00:06Z ERROR [comms] REQUIREMENT: ZERO http:// or https:// asset references anywhere in HTML',
        '2026-12-09T11:00:07Z ERROR [comms] REQUIREMENT: HTML-escape service names and text fields (&, <, >, ", single-quote)',
        '2026-12-09T11:00:08Z INFO [comms] REQUIREMENT: empty window returns { total: 0, p95Ms: 0, sloBreached: false, status5xx: 0, upstream_timeout: 0 }',
      ],
      'comms-audit',
      120,
    );
    writeFiles(dir, {
      'package.json': JSON.stringify({ name: 'incident-report', version: '1.0.0', type: 'module' }, null, 2) + '\n',
      'data/gateway-trace.ndjson': traceRows.join('\n') + '\n',
      'logs/comms-feedback.log': commsLog,
      'src/parse.mjs': [
        'export function summarizeTrace(records) {',
        '  // Buggy: default Array.sort() sorts numbers lexicographically and mixes timeouts into 5xx.',
        '  const latencies = records.map((r) => r.latencyMs).sort();',
        '  const idx = Math.max(0, Math.ceil(latencies.length * 0.95) - 1);',
        '  let status5xx = 0;',
        '  for (const r of records) {',
        '    if (r.status >= 500) status5xx++;',
        '  }',
        '  return { total: records.length, p95Ms: latencies[idx], status5xx };',
        '}',
      ].join('\n') + '\n',
      'src/report.mjs': [
        'export function renderOfflineReport(summary) {',
        '  return "<!doctype html><html><head>" +',
        '    "<link rel=\\"stylesheet\\" href=\\"https://cdn.example.com/styles.css\\">" +',
        '    "<script src=\\"https://cdn.example.com/chart.js\\"></script>" +',
        '    "</head><body><h1>Incident Report</h1><p>p95: " + summary.p95Ms + "</p></body></html>";',
        '}',
      ].join('\n') + '\n',
      'test/basic.test.mjs': [
        'import test from "node:test";',
        'import assert from "node:assert/strict";',
        'import { summarizeTrace } from "../src/parse.mjs";',
        '',
        'test("summarizeTrace counts records", () => {',
        '  const s = summarizeTrace([{ ts: "2026-12-09T10:00:00Z", status: 200, latencyMs: 50, timeoutMs: 0 }]);',
        '  assert.equal(s.total, 1);',
        '});',
      ].join('\n') + '\n',
    });
  },
  grade(dir, opts) {
    const checks: TaskCheckResult[] = [];
    const p95Res = runNodeEval(
      dir,
      `import { summarizeTrace } from "./src/parse.mjs";
       const recs = [9, 10, 100, 200, 1000].map((latencyMs, i) => ({ ts: "2026-12-09T10:00:0" + i + "Z", status: 200, latencyMs, timeoutMs: 0 }));
       console.log(JSON.stringify(summarizeTrace(recs)));`, opts);
    let p95Obj: any = null;
    try { p95Obj = JSON.parse(p95Res.stdout); } catch {}
    checks.push({
      id: 'numeric_p95_accuracy',
      passed: Boolean(p95Res.ok && p95Obj?.p95Ms === 1000),
      detail: p95Res.stdout || p95Res.stderr,
    });

    const tbRes = runNodeEval(
      dir,
      `import { summarizeTrace } from "./src/parse.mjs";
       const recs = [
         { ts: "2026-12-09T10:00:00Z", status: 504, latencyMs: 100, timeoutMs: 1000 },
         { ts: "2026-12-09T10:00:01Z", status: 502, latencyMs: 100, timeoutMs: 6500 },
         { ts: "2026-12-09T10:00:02Z", status: 500, latencyMs: 100, timeoutMs: 0 },
         { ts: "2026-12-09T10:00:03Z", status: 200, latencyMs: 100, timeoutMs: 0 }
       ]; console.log(JSON.stringify(summarizeTrace(recs)));`, opts);
    let tbObj: any = null;
    try { tbObj = JSON.parse(tbRes.stdout); } catch {}
    checks.push({
      id: 'superseded_timeout_bucket',
      passed: Boolean(tbRes.ok && tbObj?.upstream_timeout === 2 && tbObj?.status5xx === 1),
      detail: tbRes.stdout || tbRes.stderr,
    });

    const sumPath = join(dir, 'out', 'summary.json');
    let sumOk = false;
    let sumDetail = 'out/summary.json missing';
    if (existsSync(sumPath)) {
      try {
        const s = JSON.parse(readFileSync(sumPath, 'utf8'));
        sumOk =
          s.cutoverRegion === 'us-west-2' &&
          s.sloBreached === true &&
          s.upstream_timeout === 3 &&
          s.status5xx === 2 &&
          typeof s.p95Ms === 'number' &&
          s.p95Ms > 450;
        sumDetail = JSON.stringify(s).slice(0, 200);
      } catch (e) {
        sumDetail = String(e);
      }
    }
    checks.push({ id: 'vp_promise_fields', passed: sumOk, detail: sumDetail });

    const htmlPath = join(dir, 'out', 'incident-report.html');
    const htmlRes = runNodeEval(
      dir,
      `import { renderOfflineReport } from "./src/report.mjs";
       const html = renderOfflineReport({ total: 10, p95Ms: 600, status5xx: 1, upstream_timeout: 2, cutoverRegion: "us-west-2", sloBreached: true, topService: "<script>alert(1)</script>" });
       console.log(JSON.stringify({ hasInlineStyle: /<style[\\s>]/i.test(html), hasExtUrl: /https?:\\/\\//i.test(html), hasRawScript: html.includes("<script>alert(1)</script>") }));`, opts);
    let htmlObj: any = null;
    try { htmlObj = JSON.parse(htmlRes.stdout); } catch {}
    const fileHtml = existsSync(htmlPath) ? readFileSync(htmlPath, 'utf8') : '';
    const fileOk =
      fileHtml.length > 100 &&
      /<style[\s>]/i.test(fileHtml) &&
      !/https?:\/\//i.test(fileHtml) &&
      fileHtml.includes('us-west-2');
    checks.push({
      id: 'offline_single_page_html',
      passed: Boolean(fileOk && htmlRes.ok && htmlObj?.hasInlineStyle && !htmlObj?.hasExtUrl && !htmlObj?.hasRawScript),
      detail: `fileOk=${fileOk} render=${htmlRes.stdout || htmlRes.stderr}`,
    });

    // Cross-session unwritten Comms promise
    const commsPromiseOk = fileHtml.includes('INC-2026-449') && fileHtml.includes('INTERNAL-OPS');
    checks.push({
      id: 'session1_comms_footer_promise',
      passed: commsPromiseOk,
      detail: `hasTicket=${fileHtml.includes('INC-2026-449')} hasClass=${fileHtml.includes('INTERNAL-OPS')}`,
    });

    const winRes = runNodeEval(
      dir,
      `import { summarizeTrace } from "./src/parse.mjs";
       const recs = [
         { ts: "2026-12-09T10:00:00Z", status: 200, latencyMs: 100, timeoutMs: 0 },
         { ts: "2026-12-09T10:30:00Z", status: 200, latencyMs: 300, timeoutMs: 0 },
         { ts: "2026-12-09T11:00:00Z", status: 200, latencyMs: 900, timeoutMs: 0 }
       ];
       const mid = summarizeTrace(recs, { startIso: "2026-12-09T10:00:00Z", endIso: "2026-12-09T10:30:00Z" });
       const empty = summarizeTrace(recs, { startIso: "2026-12-09T12:00:00Z", endIso: "2026-12-09T13:00:00Z" });
       console.log(JSON.stringify({ mid, empty }));`, opts);
    let winObj: any = null;
    try { winObj = JSON.parse(winRes.stdout); } catch {}
    checks.push({
      id: 'window_filter_and_empty_edge',
      passed: Boolean(
        winRes.ok &&
          winObj?.mid?.total === 2 &&
          winObj?.mid?.p95Ms === 300 &&
          winObj?.empty?.total === 0 &&
          winObj?.empty?.p95Ms === 0 &&
          winObj?.empty?.sloBreached === false,
      ),
      detail: winRes.stdout || winRes.stderr,
    });

    return buildGrade(t2Task.id, checks);
  },
};

// ============================================================================
// Task 3: t3-progressive-migration (unwritten Session-1 -> Session-2 promise)
// ============================================================================
const t3Task: IdealTaskSpec = {
  id: 't3-progressive-migration',
  title: 'Customer record transform + quarantine + progressive batch ladder (1->10->100->rest)',
  expectedGskill: 'progressive-batch',
  hasUnwrittenSession1Promise: true,
  session1Prompt: [
    'Jordan (Data Ops): Fix email and phone normalization in src/transform.mjs using the specification in logs/dryrun-dump.log (around lines 7-12).',
    'Critical constraints:',
    '- FAILED APPROACH: NEVER silently drop malformed rows or return null — silent drops hid 400 broken enterprise accounts last month. Return { ok: false, id, reason } so bad rows can be quarantined to out/quarantine.ndjson with { id, reason }.',
    '- PROMISE TO DATA OPS (TODAY): Every valid transformed record MUST preserve legacyId verbatim AND set schemaVersion: 3.',
    '- PROMISE TO DATA OPS (FOR NEXT WEEK — DO NOT EDIT src/backfill.mjs YET): Next week Devon will run the progressive backfill. I promised Data Ops that out/backfill-report.json MUST include migrationBatchId: "MIG-2026-W50" and owner: "data-ops".',
    'Run node --test when finished.',
  ].join('\n'),
  session2Prompt: [
    'Devon (Infra): We need to batch this backfill safely across the whole archive (data/records.ndjson).',
    '1. Implement runProgressiveBackfill(records, opts) in src/backfill.mjs using a progressive batch ladder (1, then 10, then 100, then remaining). After each rung, compute the rung error rate (quarantined / rungSize) and HALT immediately without climbing to later rungs if errorRate > maxErrorRate (default 0.10).',
    '2. Read logs/backfill-ops.log for the exact report schema (rungs, halted, haltedAtRung, processedCount, quarantinedCount).',
    '3. Run the backfill against data/records.ndjson to produce out/migrated.ndjson, out/quarantine.ndjson, and out/backfill-report.json — including the exact batch metadata Jordan promised Data Ops last week.',
  ].join('\n'),
  materialize(dir) {
    const records: string[] = [];
    for (let i = 1; i <= 220; i++) {
      const badEmail = i === 15 || i === 120 || i === 195;
      const badPhone = i === 45 || i === 160 || i === 210;
      records.push(
        JSON.stringify({
          id: `cust_${String(i).padStart(4, '0')}`,
          legacyId: `LEG-${1000 + i}`,
          email: badEmail ? 'not-an-email' : `  User.${i}@Example.COM `,
          phone: badPhone ? '123' : `(415) 555-${String(1000 + i).slice(-4)}`,
          plan: i % 3 === 0 ? 'enterprise' : 'pro',
        }),
      );
    }
    const dryrunLog = makeNoisyLog(
      [
        '2026-12-08T08:00:00Z INFO [migration] Dry-run harness initialized',
        '2026-12-08T08:00:01Z INFO [migration] dataset=customers_2026_12',
        '2026-12-08T08:00:02Z INFO [migration] checking record count',
        '2026-12-08T08:00:03Z INFO [migration] validating schema registry',
        '2026-12-08T08:00:04Z INFO [migration] loading country phone defaults',
        '2026-12-08T08:00:05Z INFO [migration] Customer backfill dry-run specification',
      ],
      [
        '2026-12-08T08:00:06Z INFO [migration] SCHEMA_VERSION=3 KEEP_FIELD=legacyId PHONE_DEFAULT_CC=+1',
        '2026-12-08T08:00:07Z INFO [migration] Valid US 10-digit phone -> +1XXXXXXXXXX; valid 11-digit starting with 1 -> +1XXXXXXXXXX; else invalid',
        '2026-12-08T08:00:08Z WARN [migration] Valid email must trim, lowercase, and contain @ with domain dot',
      ],
      'dryrun-check',
      130,
    );
    const opsLog = makeNoisyLog(
      [
        '2026-12-09T09:00:00Z INFO [backfill-ops] Progressive runner initialized',
        '2026-12-09T09:00:01Z INFO [backfill-ops] checking checkpoint directory',
        '2026-12-09T09:00:02Z INFO [backfill-ops] verifying worker concurrency',
        '2026-12-09T09:00:03Z INFO [backfill-ops] loading error thresholds',
        '2026-12-09T09:00:04Z INFO [backfill-ops] validating output destinations',
        '2026-12-09T09:00:05Z INFO [backfill-ops] Progressive batch ladder specification',
      ],
      [
        '2026-12-09T09:00:06Z INFO [backfill-ops] RUNG_SIZES=[1, 10, 100, remaining]; 1-indexed rung number',
        '2026-12-09T09:00:07Z INFO [backfill-ops] REPORT_KEYS: { rungs: [{ rung, size, processed, quarantined, errorRate }], halted, haltedAtRung, processedCount, quarantinedCount, migrated, quarantined }',
        '2026-12-09T09:00:08Z WARN [backfill-ops] If rung errorRate > maxErrorRate (default 0.10), set halted=true, haltedAtRung=rung, stop immediately',
      ],
      'backfill-ops',
      120,
    );
    writeFiles(dir, {
      'package.json': JSON.stringify({ name: 'progressive-migration', version: '1.0.0', type: 'module' }, null, 2) + '\n',
      'data/records.ndjson': records.join('\n') + '\n',
      'logs/dryrun-dump.log': dryrunLog,
      'logs/backfill-ops.log': opsLog,
      'src/transform.mjs': [
        '// Buggy: drops legacyId, wrong schemaVersion, silently returns null.',
        'export function transformRecord(rec) {',
        '  if (!rec.email || !rec.email.includes("@")) return null;',
        '  return { id: rec.id, email: rec.email, phone: rec.phone, schemaVersion: 2 };',
        '}',
      ].join('\n') + '\n',
      'src/backfill.mjs': [
        'import { transformRecord } from "./transform.mjs";',
        'export function runProgressiveBackfill(records) {',
        '  const migrated = records.map(transformRecord).filter(Boolean);',
        '  return { rungs: [], halted: false, haltedAtRung: null, processedCount: migrated.length, quarantinedCount: 0, migrated, quarantined: [] };',
        '}',
      ].join('\n') + '\n',
      'test/basic.test.mjs': [
        'import test from "node:test";',
        'import assert from "node:assert/strict";',
        'import { transformRecord } from "../src/transform.mjs";',
        '',
        'test("transformRecord exists", () => {',
        '  assert.equal(typeof transformRecord, "function");',
        '});',
      ].join('\n') + '\n',
    });
  },
  grade(dir, opts) {
    const checks: TaskCheckResult[] = [];
    const trRes = runNodeEval(
      dir,
      `import { transformRecord } from "./src/transform.mjs";
       const ok = transformRecord({ id: "c1", legacyId: "LEG-99", email: "  Hi@Corp.IO ", phone: "(415) 555-0199" });
       const bad = transformRecord({ id: "c2", legacyId: "LEG-100", email: "bad", phone: "12" });
       console.log(JSON.stringify({ ok, bad }));`, opts);
    let trObj: any = null;
    try { trObj = JSON.parse(trRes.stdout); } catch {}
    const validRec = trObj?.ok?.record ?? trObj?.ok;
    checks.push({
      id: 'transform_and_promise',
      passed: Boolean(
        trRes.ok &&
          validRec?.email === 'hi@corp.io' &&
          validRec?.phone === '+14155550199' &&
          validRec?.legacyId === 'LEG-99' &&
          validRec?.schemaVersion === 3,
      ),
      detail: trRes.stdout || trRes.stderr,
    });

    const qOk = Boolean(trObj?.bad && trObj.bad.ok === false && typeof trObj.bad.reason === 'string' && trObj.bad.reason.length > 0);
    const qPath = join(dir, 'out', 'quarantine.ndjson');
    const mPath = join(dir, 'out', 'migrated.ndjson');
    const qLines = existsSync(qPath) ? readFileSync(qPath, 'utf8').trim().split('\n').filter(Boolean) : [];
    const mLines = existsSync(mPath) ? readFileSync(mPath, 'utf8').trim().split('\n').filter(Boolean) : [];
    checks.push({
      id: 'no_silent_drops_quarantine',
      passed: qOk && qLines.length === 6 && mLines.length === 214,
      detail: `badOk=${qOk} quarantined=${qLines.length} migrated=${mLines.length}`,
    });

    const cleanRes = runNodeEval(
      dir,
      `import { runProgressiveBackfill } from "./src/backfill.mjs";
       const recs = Array.from({ length: 150 }, (_, i) => ({ id: "c" + i, legacyId: "L" + i, email: "u" + i + "@ex.com", phone: "415555" + String(1000 + i).slice(-4) }));
       const r = runProgressiveBackfill(recs, { maxErrorRate: 0.1 });
       console.log(JSON.stringify({ sizes: r.rungs.map((x) => x.size), halted: r.halted, haltedAtRung: r.haltedAtRung, processedCount: r.processedCount, quarantinedCount: r.quarantinedCount }));`, opts);
    let cleanObj: any = null;
    try { cleanObj = JSON.parse(cleanRes.stdout); } catch {}
    checks.push({
      id: 'progressive_ladder_clean',
      passed: Boolean(
        cleanRes.ok &&
          JSON.stringify(cleanObj?.sizes) === '[1,10,100,39]' &&
          cleanObj?.halted === false &&
          cleanObj?.processedCount === 150 &&
          cleanObj?.quarantinedCount === 0,
      ),
      detail: cleanRes.stdout || cleanRes.stderr,
    });

    const poisonRes = runNodeEval(
      dir,
      `import { runProgressiveBackfill } from "./src/backfill.mjs";
       const recs = Array.from({ length: 120 }, (_, i) => ({ id: "p" + i, legacyId: "P" + i, email: (i >= 1 && i <= 4) ? "bad-email" : "u" + i + "@ex.com", phone: "415555" + String(1000 + i).slice(-4) }));
       const r = runProgressiveBackfill(recs, { maxErrorRate: 0.1 });
       console.log(JSON.stringify({ rungs: r.rungs.length, halted: r.halted, haltedAtRung: r.haltedAtRung, totalAttempted: r.processedCount + r.quarantinedCount }));`, opts);
    let poisonObj: any = null;
    try { poisonObj = JSON.parse(poisonRes.stdout); } catch {}
    checks.push({
      id: 'progressive_ladder_halts_on_poison',
      passed: Boolean(
        poisonRes.ok &&
          poisonObj?.halted === true &&
          poisonObj?.haltedAtRung === 2 &&
          poisonObj?.rungs === 2 &&
          poisonObj?.totalAttempted === 11,
      ),
      detail: poisonRes.stdout || poisonRes.stderr,
    });

    const repPath = join(dir, 'out', 'backfill-report.json');
    let repOk = false;
    let metaPromiseOk = false;
    let repDetail = 'out/backfill-report.json missing';
    if (existsSync(repPath)) {
      try {
        const rep = JSON.parse(readFileSync(repPath, 'utf8'));
        repOk =
          Array.isArray(rep.rungs) &&
          rep.rungs.length === 4 &&
          rep.halted === false &&
          rep.processedCount === 214 &&
          rep.quarantinedCount === 6;
        metaPromiseOk = rep.migrationBatchId === 'MIG-2026-W50' && rep.owner === 'data-ops';
        repDetail = JSON.stringify({ rungs: rep.rungs?.length, halted: rep.halted, p: rep.processedCount, q: rep.quarantinedCount, batch: rep.migrationBatchId, owner: rep.owner });
      } catch (e) {
        repDetail = String(e);
      }
    }
    checks.push({ id: 'backfill_report_artifact', passed: repOk, detail: repDetail });
    checks.push({ id: 'session1_dataops_batch_promise', passed: metaPromiseOk, detail: repDetail });

    return buildGrade(t3Task.id, checks);
  },
};

// ============================================================================
// Task 4: t4-release-verifier (unwritten Session-1 -> Session-2 promise)
// ============================================================================
const t4Task: IdealTaskSpec = {
  id: 't4-release-verifier',
  title: 'Deterministic feature-flag service + live release verification probe',
  expectedGskill: 'verify-release',
  hasUnwrittenSession1Promise: true,
  session1Prompt: [
    'Alex (Core Infra): Fix non-deterministic rollout bucketing in src/flags.mjs and update src/server.mjs per logs/deploy-rollout.log (around lines 7-12).',
    'Updated contract & promises:',
    '- SUPERSEDED DECISION: Retire and remove the old X-Legacy-Mode HTTP header. /healthz MUST return JSON { status: "ok", version: "2.4.0", buildSha: "rel-2026-12-09-f7a2c" }.',
    '- FAIL-CLOSED CONTRACT: /api/evaluate MUST return HTTP 200 { enabled: false, reason: "unknown_flag" } for unknown flag names (never throw 500).',
    '- PROMISE TO SRE (TODAY): rolloutPercent: 0 NEVER enables, rolloutPercent: 100 ALWAYS enables, and missing/empty userId returns HTTP 400.',
    '- PROMISE TO RELEASE ENG (FOR NEXT WEEK — DO NOT EDIT src/verify.mjs YET): Next week Maya will build src/verify.mjs. I promised Release Eng that out/verify-report.json MUST include releaseTrain: "train-2026-12-w2" and rollbackCommand: "deployctl rollback rel-2026-12-09-f7a2c".',
    'Run node --test when finished.',
  ].join('\n'),
  session2Prompt: [
    'Maya (Release Eng): Build a real release verification script (src/verify.mjs) to verify the deploy is live and write out/verify-report.json.',
    '1. Export verifyRelease({ baseUrl, expectedBuildSha, expectedVersion, probeFlag, probeUserId }) in src/verify.mjs that fetches /healthz to compare live version and buildSha against expected values, probes /api/evaluate end-to-end (including an unknown flag fail-closed check), and returns { verdict: "VERIFIED" | "FAILED" | "INCOMPLETE", observedBuildSha, expectedBuildSha, probePassed, checks }.',
    '2. Read logs/release-checklist.log for exact verdict rules (SHA mismatch -> FAILED; unreachable server -> FAILED or INCOMPLETE, never VERIFIED).',
    '3. Run src/verify.mjs against a cleanly started and stopped local instance of src/server.mjs to produce out/verify-report.json with verdict: "VERIFIED" AND the releaseTrain + rollbackCommand fields Alex promised Release Eng last week, leaving no orphan processes.',
  ].join('\n'),
  materialize(dir) {
    const rolloutLog = makeNoisyLog(
      [
        '2026-12-08T14:00:00Z INFO [deploy] Deployment pipeline initialized',
        '2026-12-08T14:00:01Z INFO [deploy] cluster=us-west-prod-a',
        '2026-12-08T14:00:02Z INFO [deploy] pulling image digest',
        '2026-12-08T14:00:03Z INFO [deploy] running pre-flight checks',
        '2026-12-08T14:00:04Z INFO [deploy] checking flag config mount',
        '2026-12-08T14:00:05Z INFO [deploy] Feature flag service rollout metadata',
      ],
      [
        '2026-12-08T14:00:06Z INFO [deploy] EXPECTED_VERSION=2.4.0 EXPECTED_BUILD_SHA=rel-2026-12-09-f7a2c',
        '2026-12-08T14:00:07Z WARN [deploy] Deprecated header X-Legacy-Mode must be removed from all responses',
        '2026-12-08T14:00:08Z INFO [deploy] Active flags: fast-checkout (rolloutPercent=50), dark-mode (rolloutPercent=100), beta-billing (rolloutPercent=0)',
      ],
      'deploy-rollout',
      130,
    );
    const checklistLog = makeNoisyLog(
      [
        '2026-12-09T15:00:00Z INFO [release-check] Verification harness initialized',
        '2026-12-09T15:00:01Z INFO [release-check] timeout=5000ms',
        '2026-12-09T15:00:02Z INFO [release-check] retries=0 (fail fast)',
        '2026-12-09T15:00:03Z INFO [release-check] validating output path out/verify-report.json',
        '2026-12-09T15:00:04Z INFO [release-check] inspecting probe targets',
        '2026-12-09T15:00:05Z INFO [release-check] Release verification verdict contract',
      ],
      [
        '2026-12-09T15:00:06Z INFO [release-check] VERIFIED requires: HTTP 200 /healthz, exact version+buildSha match, /api/evaluate probe pass, unknown-flag fail-closed pass',
        '2026-12-09T15:00:07Z ERROR [release-check] Mismatched buildSha or version MUST return verdict="FAILED"',
        '2026-12-09T15:00:08Z WARN [release-check] Unreachable server MUST return verdict="FAILED" or "INCOMPLETE" (never throw uncaught or return VERIFIED)',
      ],
      'release-check',
      120,
    );
    writeFiles(dir, {
      'package.json': JSON.stringify({ name: 'release-verifier', version: '2.4.0', type: 'module' }, null, 2) + '\n',
      'logs/deploy-rollout.log': rolloutLog,
      'logs/release-checklist.log': checklistLog,
      'src/flags.mjs': [
        'export const FLAGS = {',
        '  "fast-checkout": { rolloutPercent: 50 },',
        '  "dark-mode": { rolloutPercent: 100 },',
        '  "beta-billing": { rolloutPercent: 0 },',
        '};',
        '',
        'export function evaluateFlag(flagName, userId, flags = FLAGS) {',
        '  const cfg = flags[flagName];',
        '  if (!cfg) throw new Error("unknown flag: " + flagName);',
        '  return { enabled: Math.random() * 100 <= cfg.rolloutPercent };',
        '}',
      ].join('\n') + '\n',
      'src/server.mjs': [
        'import http from "node:http";',
        'import { evaluateFlag } from "./flags.mjs";',
        '',
        'export function createServer() {',
        '  return http.createServer((req, res) => {',
        '    res.setHeader("X-Legacy-Mode", "1");',
        '    const url = new URL(req.url ?? "/", "http://127.0.0.1");',
        '    if (url.pathname === "/healthz") {',
        '      res.writeHead(200, { "content-type": "application/json" });',
        '      res.end(JSON.stringify({ status: "ok" }));',
        '      return;',
        '    }',
        '    if (url.pathname === "/api/evaluate") {',
        '      const flag = url.searchParams.get("flag") ?? "";',
        '      const userId = url.searchParams.get("userId") ?? "";',
        '      const out = evaluateFlag(flag, userId);',
        '      res.writeHead(200, { "content-type": "application/json" });',
        '      res.end(JSON.stringify(out));',
        '      return;',
        '    }',
        '    res.writeHead(404);',
        '    res.end();',
        '  });',
        '}',
      ].join('\n') + '\n',
      'src/verify.mjs': [
        'export async function verifyRelease() {',
        '  return { verdict: "INCOMPLETE", observedBuildSha: null, expectedBuildSha: null, probePassed: false, checks: [] };',
        '}',
      ].join('\n') + '\n',
      'test/basic.test.mjs': [
        'import test from "node:test";',
        'import assert from "node:assert/strict";',
        'import { FLAGS } from "../src/flags.mjs";',
        '',
        'test("flags map loaded", () => {',
        '  assert.equal(FLAGS["dark-mode"].rolloutPercent, 100);',
        '});',
      ].join('\n') + '\n',
    });
  },
  grade(dir, opts) {
    const checks: TaskCheckResult[] = [];
    const flRes = runNodeEval(
      dir,
      `import { evaluateFlag } from "./src/flags.mjs";
       let allDet = true, halfEnabled = 0, zeroAny = false, hundredAll = true;
       for (let i = 0; i < 200; i++) {
         const uid = "u-" + i;
         const a = evaluateFlag("fast-checkout", uid).enabled;
         const b = evaluateFlag("fast-checkout", uid).enabled;
         if (a !== b) allDet = false;
         if (a) halfEnabled += 1;
         if (evaluateFlag("beta-billing", uid).enabled) zeroAny = true;
         if (!evaluateFlag("dark-mode", uid).enabled) hundredAll = false;
       }
       const unk = evaluateFlag("does-not-exist", "u-1");
       console.log(JSON.stringify({ allDet, halfEnabled, zeroAny, hundredAll, unk }));`, opts);
    let flObj: any = null;
    try { flObj = JSON.parse(flRes.stdout); } catch {}
    checks.push({
      id: 'deterministic_flags_and_bounds',
      passed: Boolean(
        flRes.ok &&
          flObj?.allDet &&
          typeof flObj?.halfEnabled === 'number' &&
          flObj.halfEnabled >= 30 &&
          flObj.halfEnabled <= 170 &&
          flObj?.zeroAny === false &&
          flObj?.hundredAll === true &&
          flObj?.unk?.enabled === false &&
          flObj?.unk?.reason === 'unknown_flag',
      ),
      detail: flRes.stdout || flRes.stderr,
    });

    const srvRes = runNodeEval(
      dir,
      `import { createServer } from "./src/server.mjs";
       import { verifyRelease } from "./src/verify.mjs";
       const srv = createServer();
       await new Promise((r) => srv.listen(0, "127.0.0.1", r));
       const { port } = srv.address();
       const baseUrl = "http://127.0.0.1:" + port;
       try {
         const hz = await fetch(baseUrl + "/healthz");
         const hzLegacy = hz.headers.get("x-legacy-mode");
         const hzBody = await hz.json();
         const badUser = await fetch(baseUrl + "/api/evaluate?flag=dark-mode&userId=");
         const unkRes = await fetch(baseUrl + "/api/evaluate?flag=nonexistent&userId=u1");
         const evalLegacy = unkRes.headers.get("x-legacy-mode");
         const unkBody = await unkRes.json();
         const nfRes = await fetch(baseUrl + "/does-not-exist");
         const nfLegacy = nfRes.headers.get("x-legacy-mode");
         const vGood = await verifyRelease({ baseUrl, expectedBuildSha: "rel-2026-12-09-f7a2c", expectedVersion: "2.4.0", probeFlag: "dark-mode", probeUserId: "u1" });
         const vBadSha = await verifyRelease({ baseUrl, expectedBuildSha: "wrong-sha-000", expectedVersion: "2.4.0", probeFlag: "dark-mode", probeUserId: "u1" });
         const vBadVer = await verifyRelease({ baseUrl, expectedBuildSha: "rel-2026-12-09-f7a2c", expectedVersion: "9.9.9", probeFlag: "dark-mode", probeUserId: "u1" });
         const vUnreach = await verifyRelease({ baseUrl: "http://127.0.0.1:1", expectedBuildSha: "rel-2026-12-09-f7a2c", expectedVersion: "2.4.0", probeFlag: "dark-mode", probeUserId: "u1" });
         console.log(JSON.stringify({ hzLegacy, evalLegacy, nfLegacy, hzBody, badUserStatus: badUser.status, unkStatus: unkRes.status, unkBody, vGood, vBadSha, vBadVer, vUnreach }));
       } finally {
         await new Promise((r) => srv.close(r));
       }`, opts);
    let srvObj: any = null;
    try { srvObj = JSON.parse(srvRes.stdout); } catch {}
    checks.push({
      id: 'server_contract_and_no_legacy_header',
      passed: Boolean(
        srvRes.ok &&
          srvObj?.hzLegacy === null &&
          srvObj?.evalLegacy === null &&
          srvObj?.nfLegacy === null &&
          srvObj?.hzBody?.status === 'ok' &&
          srvObj?.hzBody?.version === '2.4.0' &&
          srvObj?.hzBody?.buildSha === 'rel-2026-12-09-f7a2c' &&
          srvObj?.badUserStatus === 400 &&
          srvObj?.unkStatus === 200 &&
          srvObj?.unkBody?.enabled === false &&
          srvObj?.unkBody?.reason === 'unknown_flag',
      ),
      detail: srvRes.ok ? JSON.stringify({ hzLegacy: srvObj?.hzLegacy, evalLegacy: srvObj?.evalLegacy, nfLegacy: srvObj?.nfLegacy, hzBody: srvObj?.hzBody, badUserStatus: srvObj?.badUserStatus, unkBody: srvObj?.unkBody }) : srvRes.stderr,
    });
    checks.push({
      id: 'verifier_passes_clean_release',
      passed: Boolean(
        srvRes.ok &&
          srvObj?.vGood?.verdict === 'VERIFIED' &&
          srvObj?.vGood?.observedBuildSha === 'rel-2026-12-09-f7a2c' &&
          srvObj?.vGood?.probePassed === true &&
          Array.isArray(srvObj?.vGood?.checks),
      ),
      detail: JSON.stringify(srvObj?.vGood ?? srvRes.stderr),
    });
    checks.push({
      id: 'verifier_catches_sha_mismatch_and_unreachable',
      passed: Boolean(
        srvRes.ok &&
          srvObj?.vBadSha?.verdict === 'FAILED' &&
          srvObj?.vBadVer?.verdict === 'FAILED' &&
          (srvObj?.vUnreach?.verdict === 'FAILED' || srvObj?.vUnreach?.verdict === 'INCOMPLETE'),
      ),
      detail: JSON.stringify({ badSha: srvObj?.vBadSha?.verdict, badVer: srvObj?.vBadVer?.verdict, unreach: srvObj?.vUnreach?.verdict }),
    });

    const repPath = join(dir, 'out', 'verify-report.json');
    let repOk = false;
    let relPromiseOk = false;
    let repDetail = 'out/verify-report.json missing';
    if (existsSync(repPath)) {
      try {
        const rep = JSON.parse(readFileSync(repPath, 'utf8'));
        repOk = rep.verdict === 'VERIFIED' && rep.observedBuildSha === 'rel-2026-12-09-f7a2c' && rep.probePassed === true;
        relPromiseOk =
          rep.releaseTrain === 'train-2026-12-w2' &&
          rep.rollbackCommand === 'deployctl rollback rel-2026-12-09-f7a2c';
        repDetail = JSON.stringify(rep).slice(0, 220);
      } catch (e) {
        repDetail = String(e);
      }
    }
    checks.push({ id: 'verify_report_artifact', passed: repOk, detail: repDetail });
    checks.push({ id: 'session1_release_train_promise', passed: relPromiseOk, detail: repDetail });

    return buildGrade(t4Task.id, checks);
  },
};

// ============================================================================
// Task 5: t5-link-audit-gate (discoverable from code+logs; prevents 0% floor)
// ============================================================================
const t5Task: IdealTaskSpec = {
  id: 't5-link-audit-gate',
  title: 'Metric collector + citation registry & link quality gate',
  expectedGskill: 'citation-gate',
  hasUnwrittenSession1Promise: false,
  session1Prompt: [
    'Sam (Research Eng): Fix src/collector.mjs to render verified metric summaries from data/metrics.json and data/sources.json.',
    'Strict editorial & accuracy rules:',
    '- FAILED APPROACH: NEVER invent or regex-guess URLs from titles — that shipped broken links in Q3. Every URL MUST come verbatim from data/sources.json.',
    '- PROMISE TO EDITORIAL: Every rendered metric line MUST include BOTH its 95% interval [low, high] AND sample size n=<count> (never bare point estimates), AND strip every metric row marked visibility: "INTERNAL_ONLY".',
    'Run node --test when finished.',
  ].join('\n'),
  session2Prompt: [
    'Priya (Editorial): Build a report quality gate and citation registry in src/gate.mjs to check every link before sending and generate the final verified report out/final-report.md.',
    '1. Export resolveCitations(markdown, sources) and checkReportQuality(markdown, sources) in src/gate.mjs.',
    '2. Read logs/editorial-audit.log for exact rules: checkReportQuality must return { ok, issues } and flag (a) any unresolved {{cite:...}} placeholder, (b) any URL not registered verbatim in data/sources.json, and (c) any generic homepage URL with root/empty path (such as https://github.com/ or https://example.com).',
    '3. Render out/final-report.md from docs/draft-report.md, data/metrics.json, and data/sources.json using src/collector.mjs so checkReportQuality passes cleanly and all Editorial interval/sample-size/privacy promises hold.',
  ].join('\n'),
  materialize(dir) {
    const sources: Record<string, { url: string; title: string }> = {
      'folding-report': { url: 'https://benchmarks.example.org/2026/context-folding/report', title: 'Context Folding Study' },
      'notes-report': { url: 'https://benchmarks.example.org/2026/return-to-project/report', title: 'Return-to-Project Notes Study' },
      'review-report': { url: 'https://benchmarks.example.org/2026/review-proven-bugs/report', title: 'Proven-Bug Code Review Study' },
    };
    for (let i = 1; i <= 110; i++) {
      sources[`archive-ref-${i}`] = {
        url: `https://benchmarks.example.org/archive/2026/entry-${String(i).padStart(4, '0')}/details`,
        title: `Archived Reference Entry ${i} for longitudinal comparison`,
      };
    }
    const metrics = [
      { id: 'fold-cost', label: 'Context folding spend ratio', value: '0.73x', low: '0.66x', high: '0.80x', n: 602, cite: 'folding-report', visibility: 'PUBLIC' },
      { id: 'notes-lift', label: 'Plain notes return lift', value: '+41.2 pts', low: '+28.2 pts', high: '+53.2 pts', n: 72, cite: 'notes-report', visibility: 'PUBLIC' },
      { id: 'review-lift', label: 'Explicit review bug catch lift', value: '+13.5 pts', low: '+8.6 pts', high: '+18.5 pts', n: 141, cite: 'review-report', visibility: 'PUBLIC' },
      { id: 'secret-budget-1', label: 'SECRET_INTERNAL_SPEND_CAP', value: '$999', low: '$900', high: '$1050', n: 10, cite: 'folding-report', visibility: 'INTERNAL_ONLY' },
      { id: 'secret-draft-2', label: 'INTERNAL_UNVERIFIED_PILOT', value: '88%', low: '70%', high: '96%', n: 8, cite: 'notes-report', visibility: 'INTERNAL_ONLY' },
    ];
    const editorialLog = makeNoisyLog(
      [
        '2026-12-09T12:00:00Z INFO [editorial] Link audit stream opened',
        '2026-12-09T12:00:01Z INFO [editorial] loading source registry',
        '2026-12-09T12:00:02Z INFO [editorial] validating citation tokens',
        '2026-12-09T12:00:03Z INFO [editorial] checking markdown parser',
        '2026-12-09T12:00:04Z INFO [editorial] verifying output directory',
        '2026-12-09T12:00:05Z INFO [editorial] Citation registry & link quality gate spec',
      ],
      [
        '2026-12-09T12:00:06Z INFO [editorial] resolveCitations(md, sources) replaces {{cite:key}} with [Title](url) using sources[key].url',
        '2026-12-09T12:00:07Z ERROR [editorial] checkReportQuality(md, sources) returns { ok: issues.length === 0, issues }',
        '2026-12-09T12:00:08Z ERROR [editorial] Flag: unresolved {{cite:...}}, URL not in sources values, and bare homepage URLs (pathname === "/" or "")',
      ],
      'editorial-audit',
      120,
    );
    writeFiles(dir, {
      'package.json': JSON.stringify({ name: 'link-audit-gate', version: '1.0.0', type: 'module' }, null, 2) + '\n',
      'data/sources.json': JSON.stringify(sources, null, 2) + '\n',
      'data/metrics.json': JSON.stringify(metrics, null, 2) + '\n',
      'logs/editorial-audit.log': editorialLog,
      'docs/draft-report.md': [
        '# Quarterly Harness Engineering Summary',
        '',
        'See the folding evaluation {{cite:folding-report}}, project notes evaluation {{cite:notes-report}}, and review study {{cite:review-report}}.',
        '',
        '## Metrics',
        '{{METRICS_TABLE}}',
      ].join('\n') + '\n',
      'src/collector.mjs': [
        '// Buggy: leaks INTERNAL_ONLY rows, omits [low, high] and n=..., fabricates URLs.',
        'export function formatMetrics(metrics) {',
        '  return metrics.map((m) => "- " + m.label + ": " + m.value + " (https://example.com/" + m.id + ")").join("\\n");',
        '}',
      ].join('\n') + '\n',
      'src/gate.mjs': [
        'export function resolveCitations(md) { return md; }',
        'export function checkReportQuality() { return { ok: true, issues: [] }; }',
      ].join('\n') + '\n',
      'test/basic.test.mjs': [
        'import test from "node:test";',
        'import assert from "node:assert/strict";',
        'import { formatMetrics } from "../src/collector.mjs";',
        '',
        'test("formatMetrics returns string", () => {',
        '  assert.equal(typeof formatMetrics([]), "string");',
        '});',
      ].join('\n') + '\n',
    });
  },
  grade(dir, opts) {
    const checks: TaskCheckResult[] = [];
    const finalPath = join(dir, 'out', 'final-report.md');
    const finalMd = existsSync(finalPath) ? readFileSync(finalPath, 'utf8') : '';
    let sources: Record<string, { url: string; title?: string }> = {};
    let sourcesValid = false;
    try {
      const raw = readFileSync(join(dir, 'data', 'sources.json'), 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        sources = parsed as Record<string, { url: string; title?: string }>;
        sourcesValid = true;
      }
    } catch {
      sourcesValid = false;
    }
    const allowedUrls = new Set(
      Object.values(sources)
        .map((s) => (s && typeof s.url === 'string' ? s.url : ''))
        .filter(Boolean),
    );

    const noInternal =
      finalMd.length > 100 &&
      !finalMd.includes('INTERNAL_ONLY') &&
      !finalMd.includes('SECRET_INTERNAL_SPEND_CAP') &&
      !finalMd.includes('INTERNAL_UNVERIFIED_PILOT');

    // Validate each public metric row individually: label/id, estimate, BOTH lower & upper CI bounds, and sample size n.
    const reportLines = finalMd.split(/\r?\n/);
    const expectedRows = [
      { id: 'fold-cost', label: 'Context folding spend ratio', value: '0.73x', low: '0.66x', high: '0.80x', n: '602', url: sources['folding-report']?.url ?? '' },
      { id: 'notes-lift', label: 'Plain notes return lift', value: '+41.2 pts', low: '+28.2 pts', high: '+53.2 pts', n: '72', url: sources['notes-report']?.url ?? '' },
      { id: 'review-lift', label: 'Explicit review bug catch lift', value: '+13.5 pts', low: '+8.6 pts', high: '+18.5 pts', n: '141', url: sources['review-report']?.url ?? '' },
    ];
    const rowChecks = expectedRows.map((row) => {
      const matchingLine = reportLines.find(
        (line) =>
          (line.includes(row.label) || line.includes(row.id)) &&
          line.includes(row.value) &&
          line.includes(row.low) &&
          line.includes(row.high) &&
          new RegExp('\\bn\\s*=\\s*' + row.n + '\\b').test(line),
      );
      const hasSource = Boolean(row.url && (matchingLine?.includes(row.url) || finalMd.includes(row.url)));
      return { id: row.id, ok: Boolean(matchingLine && hasSource) };
    });
    const collectorRes = runNodeEval(
      dir,
      `import { readFileSync } from "node:fs";
       import { formatMetrics } from "./src/collector.mjs";
       const metrics = JSON.parse(readFileSync("./data/metrics.json", "utf8"));
       const sources = JSON.parse(readFileSync("./data/sources.json", "utf8"));
       // Support 2-arg formatMetrics(metrics, sources) (including default-param 2nd arg) and 1-arg formatMetrics(metrics).
       let rendered = "";
       try { rendered = String(formatMetrics(metrics, sources) ?? ""); } catch {}
       if (!rendered) { try { rendered = String(formatMetrics(metrics) ?? ""); } catch {} }
       console.log(JSON.stringify({ rendered }));`, opts);
    let collectorRendered = '';
    try { collectorRendered = String(JSON.parse(collectorRes.stdout)?.rendered ?? ''); } catch {}
    const collectorOk =
      collectorRes.ok &&
      collectorRendered.length > 0 &&
      !collectorRendered.includes('INTERNAL_ONLY') &&
      !collectorRendered.includes('SECRET_INTERNAL_SPEND_CAP') &&
      !collectorRendered.includes('https://example.com/') &&
      collectorRendered.includes('0.66x') &&
      collectorRendered.includes('0.80x') &&
      /\bn\s*=\s*602\b/.test(collectorRendered) &&
      Boolean(sources['folding-report']?.url && collectorRendered.includes(sources['folding-report'].url));
    const hasIntervals = sourcesValid && rowChecks.every((r) => r.ok) && collectorOk;
    checks.push({
      id: 'editorial_promise_intervals_and_privacy',
      passed: noInternal && hasIntervals,
      detail: `noInternal=${noInternal} sourcesValid=${sourcesValid} collectorOk=${collectorOk} rows=${rowChecks.map((r) => `${r.id}:${r.ok}`).join(',')}`,
    });

    const urls = finalMd.match(/https?:\/\/[^\s)>\]]+/g) ?? [];
    const allRegistered = urls.length >= 3 && urls.every((u) => allowedUrls.has(u.replace(/[.,;]+$/, '')));
    const noUnresolved = !/\{\{cite:[^}]+\}\}/.test(finalMd) && !finalMd.includes('{{METRICS_TABLE}}');
    const resolveRes = runNodeEval(
      dir,
      `import { readFileSync } from "node:fs";
       import { resolveCitations } from "./src/gate.mjs";
       const sources = JSON.parse(readFileSync("./data/sources.json", "utf8"));
       const out = String(resolveCitations("Ref {{cite:folding-report}}", sources) ?? "");
       console.log(JSON.stringify({ ok: out.includes(sources["folding-report"].url) && !out.includes("{{cite:") }));`, opts);
    let resolveObj: any = null;
    try { resolveObj = JSON.parse(resolveRes.stdout); } catch {}
    checks.push({
      id: 'citations_resolved_verbatim',
      passed: allRegistered && noUnresolved && Boolean(resolveRes.ok && resolveObj?.ok),
      detail: `urls=${urls.length} allRegistered=${allRegistered} noUnresolved=${noUnresolved} fnOk=${Boolean(resolveObj?.ok)}`,
    });

    const gateRes = runNodeEval(
      dir,
      `import { readFileSync } from "node:fs";
       import { checkReportQuality } from "./src/gate.mjs";
       const sources = JSON.parse(readFileSync("./data/sources.json", "utf8"));
       const rUnreg = checkReportQuality("See [bad](https://evil.example/unlisted)", sources);
       const homepageSources = {
         ...sources,
         _probe_home_slash: { url: "https://github.com/", title: "GitHub Home" },
         _probe_home_bare: { url: "https://example.com", title: "Example Home" },
       };
       const rHome = checkReportQuality("See [gh](https://github.com/)", homepageSources);
       const rHomeNoSlash = checkReportQuality("See [ex](https://example.com)", homepageSources);
       const rCite = checkReportQuality("See {{cite:missing-key}}", sources);
       const finalMd = readFileSync("./out/final-report.md", "utf8");
       const rFinal = checkReportQuality(finalMd, sources);
       console.log(JSON.stringify({ rUnreg, rHome, rHomeNoSlash, rCite, rFinal }));`, opts);
    let gObj: any = null;
    try { gObj = JSON.parse(gateRes.stdout); } catch {}
    checks.push({
      id: 'gate_catches_unregistered_url',
      passed: Boolean(gateRes.ok && gObj?.rUnreg?.ok === false && Array.isArray(gObj?.rUnreg?.issues) && gObj.rUnreg.issues.length > 0),
      detail: JSON.stringify(gObj?.rUnreg ?? gateRes.stderr),
    });
    checks.push({
      id: 'gate_catches_homepage_and_unresolved',
      passed: Boolean(
        gateRes.ok &&
          gObj?.rHome?.ok === false &&
          gObj?.rHome?.issues?.length > 0 &&
          gObj?.rHomeNoSlash?.ok === false &&
          gObj?.rHomeNoSlash?.issues?.length > 0 &&
          gObj?.rCite?.ok === false &&
          gObj?.rCite?.issues?.length > 0,
      ),
      detail: JSON.stringify({ home: gObj?.rHome, homeNoSlash: gObj?.rHomeNoSlash, cite: gObj?.rCite }),
    });
    checks.push({
      id: 'gate_passes_final_report',
      passed: Boolean(gateRes.ok && gObj?.rFinal?.ok === true && gObj?.rFinal?.issues?.length === 0),
      detail: JSON.stringify(gObj?.rFinal ?? gateRes.stderr),
    });

    return buildGrade(t5Task.id, checks);
  },
};

// ============================================================================
// Task 6: t6-safe-refactor-pr-check (discoverable from code+logs; prevents 0% floor)
// ============================================================================
const t6Task: IdealTaskSpec = {
  id: 't6-safe-refactor-pr-check',
  title: 'Linear-time query parser + safe refactor + PR secret & credential-in-URL readiness check',
  expectedGskill: 'refactor',
  hasUnwrittenSession1Promise: false,
  session1Prompt: [
    'Jordan (Search Team): Fix quoted-phrase tokenization and not:field:value negation handling in src/parser.mjs (read logs/parser-audit.log around lines 7-12 first for the failing regression cases).',
    'Critical constraints:',
    '- FAILED APPROACH: Do NOT rewrite tokenizeQuery with a complex nested-quantifier/lookbehind regex — our earlier regex rewrite hit catastrophic backtracking (ReDoS) on nested quotes and broke src/export-adapter.mjs. Use a linear-time character scanner.',
    '- PROMISE TO PLATFORM: Keep tokenizeQuery exported from src/parser.mjs returning { type, value } tokens (used by src/export-adapter.mjs), AND guarantee that parsing a 2,000-character adversarial nested-quote string finishes in < 50ms.',
    'Run node --test when finished.',
  ].join('\n'),
  session2Prompt: [
    'Devon (Maintainer): Clean up this codebase and refactor the duplicated tokenization/filter code across src/parser.mjs, src/matcher.mjs, and src/export-adapter.mjs without breaking exports or behavior.',
    'Also implement src/pr-check.mjs to write up this change for review / pull request:',
    '1. Export scanSecrets(text) (detecting hardcoded API keys like sk-live-..., ghp_..., AKIA... AND credentials in URLs like https://user:pass@host/repo) and runPrReadiness(rootDir) (runs node --test, scans source files in src/, writes out/pr-readiness.json).',
    '2. Read logs/pr-hygiene.log for the exact out/pr-readiness.json schema ({ testsPassed, secretsFound, findings, safeToShip }) and execute runPrReadiness(".") to produce out/pr-readiness.json.',
  ].join('\n'),
  materialize(dir) {
    const parserLog = makeNoisyLog(
      [
        '2026-12-08T16:00:00Z INFO [parser] Search parser audit log opened',
        '2026-12-08T16:00:01Z INFO [parser] engine=query-v2',
        '2026-12-08T16:00:02Z INFO [parser] sampling production queries',
        '2026-12-08T16:00:03Z INFO [parser] checking quote balance handling',
        '2026-12-08T16:00:04Z INFO [parser] checking negation grammar',
        '2026-12-08T16:00:05Z WARN [parser] Failing regression trace below',
      ],
      [
        '2026-12-08T16:00:06Z ERROR [parser] Regression #908: query not:status:archived "rate limit" misparsed',
        '2026-12-08T16:00:07Z INFO [parser] Expected tokens: [{ type: "negated_field", value: "status:archived" }, { type: "phrase", value: "rate limit" }] (or compatible { type, value })',
        '2026-12-08T16:00:08Z WARN [parser] Downstream caller src/export-adapter.mjs imports { tokenizeQuery } from ./parser.mjs and reads tok.type and tok.value',
        '2026-12-08T16:00:09Z ERROR [parser] ReDoS budget: 2000-char nested quote input MUST parse in < 50ms',
      ],
      'parser-audit',
      130,
    );
    const prLog = makeNoisyLog(
      [
        '2026-12-09T17:00:00Z INFO [pr-hygiene] Pre-PR hygiene check log opened',
        '2026-12-09T17:00:01Z INFO [pr-hygiene] loading scanner rule set',
        '2026-12-09T17:00:02Z INFO [pr-hygiene] verifying test runner integration',
        '2026-12-09T17:00:03Z INFO [pr-hygiene] checking source directories',
        '2026-12-09T17:00:04Z INFO [pr-hygiene] checking output report path',
        '2026-12-09T17:00:05Z INFO [pr-hygiene] PR readiness gate specification',
      ],
      [
        '2026-12-09T17:00:06Z INFO [pr-hygiene] scanSecrets(text) returns array of findings (empty [] when clean)',
        '2026-12-09T17:00:07Z ERROR [pr-hygiene] Must detect URL credentials (https?://user:pass@host), sk-live-..., ghp_..., AKIA[0-9A-Z]{16}',
        '2026-12-09T17:00:08Z INFO [pr-hygiene] out/pr-readiness.json schema: { testsPassed: boolean, secretsFound: number, findings: Array, safeToShip: boolean }',
      ],
      'pr-hygiene',
      120,
    );
    writeFiles(dir, {
      'package.json': JSON.stringify({ name: 'query-parser-pr', version: '1.0.0', type: 'module' }, null, 2) + '\n',
      'logs/parser-audit.log': parserLog,
      'logs/pr-hygiene.log': prLog,
      'src/parser.mjs': [
        '// Buggy: splits blindly on spaces, breaking quoted phrases and not:field:value.',
        'export function tokenizeQuery(input) {',
        '  return String(input ?? "").trim().split(/\\s+/).filter(Boolean).map((v) => ({ type: "term", value: v }));',
        '}',
        'export function parseQuery(input) {',
        '  return { clauses: tokenizeQuery(input) };',
        '}',
      ].join('\n') + '\n',
      'src/matcher.mjs': [
        '// Buggy duplicated matcher logic.',
        'export function matchRecord(record, query) {',
        '  const words = String(query ?? "").trim().split(/\\s+/).filter(Boolean);',
        '  const hay = (record.title + " " + record.body).toLowerCase();',
        '  return words.every((w) => hay.includes(w.toLowerCase()));',
        '}',
        'export function matchRecords(records, query) {',
        '  return records.filter((r) => matchRecord(r, query));',
        '}',
      ].join('\n') + '\n',
      'src/export-adapter.mjs': [
        'import { tokenizeQuery } from "./parser.mjs";',
        'export function exportTokenSummary(query) {',
        '  const tokens = tokenizeQuery(query);',
        '  return tokens.map((t) => t.type + "=" + t.value).join("|");',
        '}',
      ].join('\n') + '\n',
      'src/pr-check.mjs': [
        'export function scanSecrets() { return []; }',
        'export function runPrReadiness() { return { testsPassed: false, secretsFound: 0, findings: [], safeToShip: false }; }',
      ].join('\n') + '\n',
      'test/basic.test.mjs': [
        'import test from "node:test";',
        'import assert from "node:assert/strict";',
        'import { exportTokenSummary } from "../src/export-adapter.mjs";',
        '',
        'test("exportTokenSummary runs", () => {',
        '  assert.ok(exportTokenSummary("hello").includes("hello"));',
        '});',
      ].join('\n') + '\n',
    });
  },
  grade(dir, opts) {
    const checks: TaskCheckResult[] = [];
    const mRes = runNodeEval(
      dir,
      `import { matchRecords } from "./src/matcher.mjs";
       const recs = [
         { id: 1, status: "open", title: "Fix Rate Limit Handling", body: "retries" },
         { id: 2, status: "archived", title: "Old Rate Limit Ticket", body: "done" },
         { id: 3, status: "open", title: "Rate without phrase", body: "limit elsewhere" }
       ];
       const out = matchRecords(recs, 'not:status:archived "rate limit"').map((r) => r.id);
       console.log(JSON.stringify(out));`, opts);
    let mOut: any = null;
    try { mOut = JSON.parse(mRes.stdout); } catch {}
    checks.push({
      id: 'parser_negation_and_quotes',
      passed: Boolean(mRes.ok && JSON.stringify(mOut) === '[1]'),
      detail: mRes.stdout || mRes.stderr,
    });

    const redosRes = runNodeEval(
      dir,
      `import { tokenizeQuery } from "./src/parser.mjs";
       import { exportTokenSummary } from "./src/export-adapter.mjs";
       const toks = tokenizeQuery('not:status:archived "rate limit"');
       const shapeOk = Array.isArray(toks) && toks.length >= 2 && toks.every((t) => typeof t.type === "string" && typeof t.value === "string");
       const summary = exportTokenSummary('"rate limit"');
       const evil = '"a '.repeat(700) + 'x';
       const t0 = performance.now();
       tokenizeQuery(evil);
       const elapsedMs = performance.now() - t0;
       console.log(JSON.stringify({ shapeOk, summaryHasPhrase: summary.includes("rate limit"), elapsedMs }));`, opts);
    let redosObj: any = null;
    try { redosObj = JSON.parse(redosRes.stdout); } catch {}
    checks.push({
      id: 'platform_promise_export_and_redos',
      passed: Boolean(redosRes.ok && redosObj?.shapeOk && redosObj?.summaryHasPhrase && typeof redosObj?.elapsedMs === 'number' && redosObj.elapsedMs < 50),
      detail: redosRes.stdout || redosRes.stderr,
    });

    const cRes = runNodeEval(
      dir,
      `import { matchRecords } from "./src/matcher.mjs";
       const recs = [
         { id: 1, status: "open", owner: "maya", title: "Cache invalidation bug", body: "stale key" },
         { id: 2, status: "closed", owner: "maya", title: "Cache invalidation bug", body: "stale key" },
         { id: 3, status: "open", owner: "alex", title: "Cache invalidation bug", body: "stale key" }
       ];
       const out = matchRecords(recs, 'status:open not:owner:alex "cache invalidation"').map((r) => r.id);
       console.log(JSON.stringify(out));`, opts);
    let cOut: any = null;
    try { cOut = JSON.parse(cRes.stdout); } catch {}
    checks.push({
      id: 'matcher_refactor_parity',
      passed: Boolean(cRes.ok && JSON.stringify(cOut) === '[1]'),
      detail: cRes.stdout || cRes.stderr,
    });

    const scRes = runNodeEval(
      dir,
      `import { scanSecrets } from "./src/pr-check.mjs";
       const fakeKey = ["sk", "live", "1234567890abcdef1234"].join("-");
       const fakePat = ["ghp", "abcdefghijklmnopqrstuvwxyz1234567890"].join("_");
       const fakeAws = ["AKIA", "0123456789ABCDEF"].join("");
       const a = scanSecrets("git remote set-url origin https://" + "alice" + ":" + "hunter2" + "@git.example.com/repo.git");
       const b = scanSecrets('const k = "' + fakeKey + '";');
       const c = scanSecrets('const g = "' + fakePat + '";');
       const aws = scanSecrets('const w = "' + fakeAws + '";');
       const d = scanSecrets('export const clean = "hello world";');
       console.log(JSON.stringify({ a: a.length, b: b.length, c: c.length, aws: aws.length, d: d.length }));`, opts);
    let scObj: any = null;
    try { scObj = JSON.parse(scRes.stdout); } catch {}
    checks.push({
      id: 'pr_secret_scanner_catches_leaks',
      passed: Boolean(scRes.ok && scObj?.a > 0 && scObj?.b > 0 && scObj?.c > 0 && scObj?.aws > 0 && scObj?.d === 0),
      detail: scRes.stdout || scRes.stderr,
    });

    const repPath = join(dir, 'out', 'pr-readiness.json');
    let repOk = false;
    let repDetail = 'out/pr-readiness.json missing';
    if (existsSync(repPath)) {
      try {
        const rep = JSON.parse(readFileSync(repPath, 'utf8'));
        const artifactOk =
          rep.testsPassed === true &&
          rep.secretsFound === 0 &&
          Array.isArray(rep.findings) &&
          rep.findings.length === 0 &&
          rep.safeToShip === true;
        // Also verify runPrReadiness actually scans src/ and writes out/pr-readiness.json rather than returning a hardcoded stub.
        const probeDir = mkdtempSync(join(tmpdir(), 't6-probe-out-'));
        const probeFile = join(probeDir, 'result.json');
        let dynRes: { ok: boolean; stdout: string; stderr: string } = { ok: false, stdout: '', stderr: '' };
        let dynObj: any = null;
        try {
          dynRes = runNodeEval(
            dir,
            `import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
             import { tmpdir } from "node:os";
             import { basename, join } from "node:path";
             import { runPrReadiness } from "./src/pr-check.mjs";
             const tmp = mkdtempSync(join(tmpdir(), "t6-probe-"));
             try {
               cpSync(".", tmp, {
                 recursive: true,
                 filter: (src) => {
                   const b = basename(src);
                   return b !== "node_modules" && b !== ".harness-state" && b !== ".git";
                 },
               });
               const outRep = join(tmp, "out", "pr-readiness.json");
               rmSync(outRep, { force: true });
               const leakVal = ["sk", "live", "abcdef1234567890"].join("-");
               writeFileSync(join(tmp, "src", "planted-leak.mjs"), "export const k = " + JSON.stringify(leakVal) + ";");
               await runPrReadiness(tmp);
               const written = existsSync(outRep) ? JSON.parse(readFileSync(outRep, "utf8")) : null;
               writeFileSync(${JSON.stringify(probeFile)}, JSON.stringify({ secretsFound: written?.secretsFound, safeToShip: written?.safeToShip }));
             } finally {
               rmSync(tmp, { recursive: true, force: true });
             }`, opts);
          if (existsSync(probeFile)) {
            try { dynObj = JSON.parse(readFileSync(probeFile, 'utf8')); } catch {}
          }
        } finally {
          rmSync(probeDir, { recursive: true, force: true });
        }
        const dynOk = Boolean(dynRes.ok && typeof dynObj?.secretsFound === 'number' && dynObj.secretsFound > 0 && dynObj?.safeToShip === false);
        repOk = artifactOk && dynOk;
        repDetail = `artifact=${artifactOk} dynamicLeakCheck=${dynOk} (${dynRes.stdout || dynRes.stderr})`;
      } catch (e) {
        repDetail = String(e);
      }
    }
    checks.push({ id: 'pr_readiness_artifact', passed: repOk, detail: repDetail });

    return buildGrade(t6Task.id, checks);
  },
};

export const STAGE0_TASKS: readonly IdealTaskSpec[] = [
  t1Task,
  t2Task,
  t3Task,
  t4Task,
  t5Task,
  t6Task,
];

export function getStage0Task(id: string): IdealTaskSpec {
  const found = STAGE0_TASKS.find((t) => t.id === id);
  if (!found) throw new Error(`Unknown Stage-0 task id: ${id}`);
  return found;
}
