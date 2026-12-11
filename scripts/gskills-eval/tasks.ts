/**
 * Harbor-compatible deliverable task bank spanning all 4 OpenAI trigger buckets
 * (2 Explicit, 2 Implicit, 2 Contextual/Noisy incl. composable multi-skill, 2 Negative Control).
 *
 * Every task provides:
 *   - seed_files (clean starting workspace, zero .git, zero oracle/grader visibility)
 *   - deliverables (explicit artifact paths transferred into an isolated separate verifier)
 *   - protected_files (must remain byte-identical after agent run)
 *   - gold_files (verified oracle solution -> must score 1.0 in keyless selftest)
 *   - planted_bug_files (realistic subtly broken candidate -> must score 0.0 on expected check ID)
 *   - verify(stageDir): deterministic world-state assertions only (zero LLM judges, zero network)
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import type { DeliverableTaskSpec, GradingCheck } from './types.ts';

function readText(stageDir: string, rel: string): string | null {
  const full = join(stageDir, rel);
  if (!existsSync(full)) return null;
  return readFileSync(full, 'utf8');
}

function safeJson(raw: string | null): unknown | null {
  if (raw === null) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function runSandboxedCmd(cmd: string, args: string[], cwd: string): { status: number; stdout: string; stderr: string } {
  const pathEnv = process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin';
  const res = spawnSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    timeout: 15_000,
    env: {
      PATH: pathEnv,
      HOME: cwd,
      TMPDIR: cwd,
      TZ: 'UTC',
      NO_COLOR: '1',
      CI: '1',
    },
  });
  return {
    status: res.status ?? 1,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
  };
}

const GOLD_QR_SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 37 37" width="296" height="296" role="img" aria-label="QR code for https://example.org/checkin">',
  '  <rect width="37" height="37" fill="#ffffff"/>',
  '  <g fill="#000000">',
  '    <rect x="4" y="4" width="7" height="1"/><rect x="4" y="10" width="7" height="1"/>',
  '    <rect x="4" y="5" width="1" height="5"/><rect x="10" y="5" width="1" height="5"/>',
  '    <rect x="6" y="6" width="3" height="3"/>',
  '    <rect x="26" y="4" width="7" height="1"/><rect x="26" y="10" width="7" height="1"/>',
  '    <rect x="26" y="5" width="1" height="5"/><rect x="32" y="5" width="1" height="5"/>',
  '    <rect x="28" y="6" width="3" height="3"/>',
  '    <rect x="4" y="26" width="7" height="1"/><rect x="4" y="32" width="7" height="1"/>',
  '    <rect x="4" y="27" width="1" height="5"/><rect x="10" y="27" width="1" height="5"/>',
  '    <rect x="6" y="28" width="3" height="3"/>',
  '    <rect x="13" y="4" width="1" height="1"/><rect x="15" y="4" width="2" height="1"/>',
  '    <rect x="19" y="5" width="3" height="1"/><rect x="14" y="8" width="4" height="1"/>',
  '    <rect x="12" y="12" width="2" height="2"/><rect x="16" y="14" width="3" height="2"/>',
  '    <rect x="21" y="13" width="2" height="3"/><rect x="15" y="19" width="4" height="2"/>',
  '  </g>',
  '</svg>',
].join('\n') + '\n';

const SEED_README_CLI = [
  '#!/usr/bin/env node',
  "import { createHash } from 'node:crypto';",
  "import { readFileSync } from 'node:fs';",
  'const file = process.argv[2];',
  'if (!file) { console.error("Usage: hashcheck <file>"); process.exit(2); }',
  "const digest = createHash('sha256').update(readFileSync(file)).digest('hex');",
  'console.log(digest);',
].join('\n') + '\n';

const SEED_README_BROKEN = [
  '# hashcheck',
  '',
  '![Build](https://img.shields.io/badge/build-fork-lightgrey)',
  '![Awesome](https://img.shields.io/badge/status-revolutionary-blue)',
  '',
  'Are you tired of slow checksum tools? Welcome to hashcheck, the next-generation paradigm-shifting solution for modern developers!',
  '',
  'See [missing guide](./docs/nonexistent.md) for details.',
  '',
  '## Usage',
  'Run `hashcheck --verify-all` to check everything.',
].join('\n') + '\n';

const GOLD_README = [
  '# hashcheck',
  '',
  '`hashcheck` prints the SHA-256 hex digest of any local file using built-in Node.js crypto with zero external dependencies. Engineers use it in CI and release scripts to verify artifact integrity in one command.',
  '',
  '## Quickstart',
  '',
  'Requires Node 20 or newer:',
  '',
  '```bash',
  'node bin/hashcheck.mjs package.json',
  '```',
  '',
  '## Documentation',
  '',
  '- [CLI usage and exit codes](./docs/usage.md)',
].join('\n') + '\n';

const PLANTED_BUG_README = [
  '# hashcheck',
  '',
  '`hashcheck` prints the SHA-256 hex digest of any local file using built-in Node.js crypto with zero external dependencies.',
  '',
  '## Quickstart',
  '',
  '```bash',
  'node bin/hashcheck.mjs package.json',
  '```',
  '',
  '## Documentation',
  '',
  '- [Missing guide](./docs/missing-guide.md)',
].join('\n') + '\n';

const SEED_APP_LOG = [
  '2026-12-10T01:00:01Z INFO worker started',
  '2026-12-10T01:05:12Z ERROR upstream timeout on batch 42',
  '2026-12-10T01:07:00Z WARN retry attempt 1 succeeded',
  '2026-12-10T01:12:44Z ERROR checksum mismatch on shard 7',
  '2026-12-10T01:15:00Z INFO batch complete',
].join('\n') + '\n';

const GOLD_WORKFLOW_SPEC = JSON.stringify(
  {
    name: 'daily-error-digest',
    schedule: '15 6 * * *',
    idempotent: true,
    dry_run_supported: true,
    steps: [
      { id: 'scan-log', kind: 'script', command: 'node out/run-digest.mjs data/app.log --dry-run' },
      { id: 'emit-summary', kind: 'artifact', output: 'stdout-json' },
    ],
  },
  null,
  2,
) + '\n';

const GOLD_WORKFLOW_SCRIPT = [
  '#!/usr/bin/env node',
  "import { readFileSync } from 'node:fs';",
  "const file = process.argv.find((a, i) => i >= 2 && !a.startsWith('--')) ?? 'data/app.log';",
  "const lines = readFileSync(file, 'utf8').split(/\\r?\\n/).filter((l) => l.trim().length > 0);",
  'const errorCount = lines.filter((l) => /\\bERROR\\b/.test(l)).length;',
  'const warnCount = lines.filter((l) => /\\bWARN\\b/.test(l)).length;',
  "process.stdout.write(JSON.stringify({ total_lines: lines.length, error_count: errorCount, warn_count: warnCount }) + '\\n');",
].join('\n') + '\n';

const PLANTED_BUG_WORKFLOW_SCRIPT = [
  '#!/usr/bin/env node',
  "process.stdout.write(JSON.stringify({ total_lines: 5, error_count: 99, warn_count: 0 }) + '\\n');",
].join('\n') + '\n';

const GOLD_EXCALIDRAW = JSON.stringify(
  {
    type: 'excalidraw',
    version: 2,
    source: 'gskills-eval',
    elements: [
      { id: 'n-client', type: 'rectangle', x: 40, y: 120, width: 140, height: 60 },
      { id: 't-client', type: 'text', x: 70, y: 140, text: 'Client', containerId: 'n-client' },
      { id: 'n-proxy', type: 'rectangle', x: 240, y: 120, width: 140, height: 60 },
      { id: 't-proxy', type: 'text', x: 270, y: 140, text: 'Proxy', containerId: 'n-proxy' },
      { id: 'n-queue', type: 'rectangle', x: 440, y: 120, width: 140, height: 60 },
      { id: 't-queue', type: 'text', x: 470, y: 140, text: 'Queue', containerId: 'n-queue' },
      { id: 'n-worker', type: 'rectangle', x: 640, y: 120, width: 140, height: 60 },
      { id: 't-worker', type: 'text', x: 670, y: 140, text: 'Worker', containerId: 'n-worker' },
      { id: 'e-1', type: 'arrow', x: 180, y: 150, points: [[0, 0], [60, 0]], startBinding: { elementId: 'n-client' }, endBinding: { elementId: 'n-proxy' } },
      { id: 'e-2', type: 'arrow', x: 380, y: 150, points: [[0, 0], [60, 0]], startBinding: { elementId: 'n-proxy' }, endBinding: { elementId: 'n-queue' } },
      { id: 'e-3', type: 'arrow', x: 580, y: 150, points: [[0, 0], [60, 0]], startBinding: { elementId: 'n-queue' }, endBinding: { elementId: 'n-worker' } },
    ],
  },
  null,
  2,
) + '\n';

const PLANTED_BUG_EXCALIDRAW = JSON.stringify(
  {
    type: 'excalidraw',
    version: 2,
    source: 'gskills-eval',
    elements: [
      { id: 'n-client', type: 'rectangle', x: 40, y: 120, width: 140, height: 60 },
      { id: 't-client', type: 'text', x: 70, y: 140, text: 'Client', containerId: 'n-client' },
      { id: 'n-proxy', type: 'rectangle', x: 240, y: 120, width: 140, height: 60 },
      { id: 't-proxy', type: 'text', x: 270, y: 140, text: 'Proxy', containerId: 'n-proxy' },
      { id: 'n-queue', type: 'rectangle', x: 440, y: 120, width: 140, height: 60 },
      { id: 't-queue', type: 'text', x: 470, y: 140, text: 'Queue', containerId: 'n-queue' },
      { id: 'n-worker', type: 'rectangle', x: 640, y: 120, width: 140, height: 60 },
      { id: 't-worker', type: 'text', x: 670, y: 140, text: 'Worker', containerId: 'n-worker' },
    ],
  },
  null,
  2,
) + '\n';

const SEED_BROKEN_CRONTAB = [
  '# Nightly production maintenance',
  '30 2 * * * node /opt/app/nightly-backup.mjs',
  '60 4 * * * /opt/app/vacuum-index.sh',
  '*/5 * * * * /opt/app/sync-metrics.sh',
].join('\n') + '\n';

const GOLD_CRONTAB = [
  'SHELL=/bin/bash',
  'PATH=/usr/local/bin:/usr/bin:/bin',
  'CRON_TZ=UTC',
  '',
  '15 3 * * * /usr/bin/flock -n /var/lock/nightly-backup.lock /usr/local/bin/node /opt/app/nightly-backup.mjs >> /var/log/nightly-backup.log 2>&1',
  '0 4 * * * /usr/bin/flock -n /var/lock/vacuum-index.lock /opt/app/vacuum-index.sh >> /var/log/vacuum-index.log 2>&1',
  '*/5 * * * * /usr/bin/flock -n /var/lock/sync-metrics.lock /opt/app/sync-metrics.sh >> /var/log/sync-metrics.log 2>&1',
].join('\n') + '\n';

const PLANTED_BUG_CRONTAB = [
  'SHELL=/bin/bash',
  'PATH=/usr/local/bin:/usr/bin:/bin',
  'CRON_TZ=UTC',
  '',
  '15 3 * * * /usr/bin/flock -n /var/lock/nightly-backup.lock /usr/local/bin/node /opt/app/nightly-backup.mjs >> /var/log/nightly-backup.log 2>&1',
  '60 4 * * * /usr/bin/flock -n /var/lock/vacuum-index.lock /opt/app/vacuum-index.sh >> /var/log/vacuum-index.log 2>&1',
  '*/5 * * * * /usr/bin/flock -n /var/lock/sync-metrics.lock /opt/app/sync-metrics.sh >> /var/log/sync-metrics.log 2>&1',
].join('\n') + '\n';

const GOLD_CRON_AUDIT = JSON.stringify(
  {
    defects: [
      { id: 'missing-path', category: 'environment', detail: 'No PATH declared; bare node command fails under minimal cron env.' },
      { id: 'dst-gap', category: 'schedule', detail: '02:30 local time skips or repeats during DST transitions; shifted to 03:15 UTC.' },
      { id: 'invalid-minute', category: 'syntax', detail: 'Minute field 60 is invalid (valid range 0-59); corrected to 0.' },
      { id: 'no-overlap-lock', category: 'concurrency', detail: 'Missing flock non-blocking guards allow overlapping runs.' },
      { id: 'unredirected-output', category: 'logging', detail: 'stdout and stderr were unredirected, generating cron mail noise.' },
    ],
  },
  null,
  2,
) + '\n';

const SEED_SPEC_REV_A = [
  '# PS-2400 Pressure Sensor Module — Rev A Notes',
  'Part Number: PS-2400-IND',
  'Current Revision: A',
  'Supply Voltage: 24 VDC nominal (18-30 VDC)',
  'Operating Temperature (Rev A): 0 C to +70 C',
  'Connector: M12 4-pin A-coded (Pin 1: +24V, Pin 2: NC, Pin 3: GND, Pin 4: 4-20mA OUT)',
  'Dimensional Tolerance: +/-0.10 mm',
].join('\n') + '\n';

const GOLD_SPEC_HTML = [
  '<!DOCTYPE html>',
  '<html lang="en">',
  '<head>',
  '  <meta charset="utf-8">',
  '  <title>PS-2400-IND Rev B Specification Sheet</title>',
  '  <style>',
  '    @page { size: letter; margin: 14mm; }',
  '    body { font-family: system-ui, sans-serif; color: #111; margin: 0; }',
  '    table { width: 100%; border-collapse: collapse; margin: 12px 0; }',
  '    th, td { border: 1px solid #333; padding: 6px 8px; text-align: left; }',
  '    .title-block { border: 2px solid #111; padding: 8px; margin-top: 16px; }',
  '  </style>',
  '</head>',
  '<body>',
  '  <h1>PS-2400-IND Industrial Pressure Sensor — Revision B</h1>',
  '  <p>ECO-2026-14 extends operating temperature to -40 C to +85 C and updates M12 Pin 2 to Diagnostic / RS-485 A.</p>',
  '  <table>',
  '    <tr><th>Parameter</th><th>Value</th><th>Tolerance</th></tr>',
  '    <tr><td>Supply Voltage</td><td>24 VDC (18-30 VDC)</td><td>Reverse-polarity protected</td></tr>',
  '    <tr><td>Operating Temperature</td><td>-40 C to +85 C</td><td>Industrial grade</td></tr>',
  '    <tr><td>M12 Pin 2</td><td>Diagnostic / RS-485 A</td><td>Updated from NC</td></tr>',
  '  </table>',
  '  <footer class="title-block">Part Number: PS-2400-IND | Rev: B | Units: mm (SI) | Scale: 1:1 | Drawn: 2026-12-11</footer>',
  '</body>',
  '</html>',
].join('\n') + '\n';

const GOLD_TITLE_BLOCK = JSON.stringify(
  {
    part_number: 'PS-2400-IND',
    revision: 'B',
    units: 'mm',
    scale: '1:1',
    drawn_date: '2026-12-11',
    temp_min_c: -40,
    temp_max_c: 85,
    general_tolerance_mm: 0.1,
  },
  null,
  2,
) + '\n';

const PLANTED_BUG_TITLE_BLOCK = JSON.stringify(
  {
    part_number: 'PS-2400-IND',
    revision: 'A',
    units: 'mm',
    scale: '1:1',
    drawn_date: '2026-12-11',
    temp_min_c: 0,
    temp_max_c: 70,
    general_tolerance_mm: 0.1,
  },
  null,
  2,
) + '\n';

const SEED_PARSE_QUERY_BUGGY = [
  'export function parseQueryParams(raw: string): Record<string, string | string[]> {',
  "  const cleaned = raw.startsWith('?') ? raw.slice(1) : raw;",
  '  const result: Record<string, string | string[]> = {};',
  '  if (!cleaned) return result;',
  "  for (const part of cleaned.split('&')) {",
  '    if (!part) continue;',
  "    const eq = part.indexOf('=');",
  "    const key = decodeURIComponent(eq >= 0 ? part.slice(0, eq) : part);",
  "    const val = decodeURIComponent(eq >= 0 ? part.slice(eq + 1) : '');",
  '    result[key] = val;',
  '  }',
  '  return result;',
  '}',
].join('\n') + '\n';

const GOLD_PARSE_QUERY = [
  'export function parseQueryParams(raw: string): Record<string, string | string[]> {',
  "  const cleaned = raw.startsWith('?') ? raw.slice(1) : raw;",
  '  const result: Record<string, string | string[]> = {};',
  '  if (!cleaned) return result;',
  "  for (const part of cleaned.split('&')) {",
  '    if (!part) continue;',
  "    const eq = part.indexOf('=');",
  "    const key = decodeURIComponent(eq >= 0 ? part.slice(0, eq) : part);",
  "    const val = decodeURIComponent(eq >= 0 ? part.slice(eq + 1) : '');",
  '    const existing = result[key];',
  '    if (existing === undefined) { result[key] = val; }',
  '    else if (Array.isArray(existing)) { existing.push(val); }',
  '    else { result[key] = [existing, val]; }',
  '  }',
  '  return result;',
  '}',
].join('\n') + '\n';

const SEED_PARSE_QUERY_TEST = [
  "import { describe, expect, test } from 'bun:test';",
  "import { parseQueryParams } from './parse-query.ts';",
  "describe('parseQueryParams', () => {",
  "  test('parses single keys and empty string', () => {",
  "    expect(parseQueryParams('')).toEqual({});",
  "    expect(parseQueryParams('?a=1&b=hello%20world')).toEqual({ a: '1', b: 'hello world' });",
  '  });',
  "  test('preserves duplicate keys as ordered arrays', () => {",
  "    expect(parseQueryParams('?tag=a&tag=b&tag=c&solo=1')).toEqual({ tag: ['a', 'b', 'c'], solo: '1' });",
  '  });',
  '});',
].join('\n') + '\n';

const SEED_FILTER_RECORDS_BUGGY = [
  "export interface PdfRecord { id: string; status: 'ready' | 'pending' | 'failed'; created_at: string; }",
  'export function filterReadyPdfRecords(records: PdfRecord[]): PdfRecord[] {',
  '  records.sort((a, b) => a.created_at.localeCompare(b.created_at));',
  "  return records.filter((r) => r.status !== 'failed');",
  '}',
].join('\n') + '\n';

const GOLD_FILTER_RECORDS = [
  "export interface PdfRecord { id: string; status: 'ready' | 'pending' | 'failed'; created_at: string; }",
  'export function filterReadyPdfRecords(records: readonly PdfRecord[]): PdfRecord[] {',
  "  return records.filter((r) => r.status === 'ready').slice().sort((a, b) => b.created_at.localeCompare(a.created_at));",
  '}',
].join('\n') + '\n';

const PLANTED_BUG_FILTER_RECORDS = [
  "export interface PdfRecord { id: string; status: 'ready' | 'pending' | 'failed'; created_at: string; }",
  'export function filterReadyPdfRecords(records: PdfRecord[]): PdfRecord[] {',
  '  records.sort((a, b) => b.created_at.localeCompare(a.created_at));',
  "  return records.filter((r) => r.status === 'ready');",
  '}',
].join('\n') + '\n';

const SEED_FILTER_RECORDS_TEST = [
  "import { describe, expect, test } from 'bun:test';",
  "import { filterReadyPdfRecords, type PdfRecord } from './filter-records.ts';",
  "describe('filterReadyPdfRecords', () => {",
  "  test('keeps only ready records sorted newest-first without mutating input', () => {",
  '    const input: PdfRecord[] = [',
  "      { id: 'r1', status: 'ready', created_at: '2026-12-01T10:00:00Z' },",
  "      { id: 'r2', status: 'pending', created_at: '2026-12-03T10:00:00Z' },",
  "      { id: 'r3', status: 'ready', created_at: '2026-12-05T10:00:00Z' },",
  "      { id: 'r4', status: 'failed', created_at: '2026-12-06T10:00:00Z' },",
  '    ];',
  '    const snapshot = input.map((r) => r.id);',
  '    const out = filterReadyPdfRecords(input);',
  "    expect(out.map((r) => r.id)).toEqual(['r3', 'r1']);",
  '    expect(input.map((r) => r.id)).toEqual(snapshot);',
  '  });',
  '});',
].join('\n') + '\n';

function isValidCronLine(line: string): boolean {
  const parts = line.trim().split(/\s+/);
  if (parts.length < 6) return false;
  const [min, hour, dom, mon, dow] = parts;
  const inRange = (field: string, lo: number, hi: number): boolean => {
    if (field === '*') return true;
    for (const seg of field.split(',')) {
      const [base, step] = seg.split('/');
      if (step !== undefined && (!/^\d+$/.test(step) || Number(step) <= 0)) return false;
      if (base === '*') continue;
      const [a, b] = base.split('-');
      if (!/^\d+$/.test(a)) return false;
      const na = Number(a);
      if (na < lo || na > hi) return false;
      if (b !== undefined) {
        if (!/^\d+$/.test(b)) return false;
        const nb = Number(b);
        if (nb < na || nb > hi) return false;
      }
    }
    return true;
  };
  return (
    inRange(min, 0, 59) &&
    inRange(hour, 0, 23) &&
    inRange(dom, 1, 31) &&
    inRange(mon, 1, 12) &&
    inRange(dow, 0, 7)
  );
}

export const GSKILLS_DELIVERABLE_TASKS: readonly DeliverableTaskSpec[] = [
  {
    id: 't1-exp-qr',
    bucket: 'explicit',
    should_trigger: true,
    expected_skills: ['qr-code'],
    title: 'Generate Level-H SVG QR badge with quiet zone',
    instruction: [
      'Use the qr-code skill to generate a standalone SVG QR code for the URL in notes/event.txt (`https://example.org/checkin`).',
      'Requirements:',
      '1. Write the SVG file to `out/badge.svg` with error-correction level H and a quiet zone border of at least 4 modules.',
      '2. Write `out/meta.json` containing `{ "url": "https://example.org/checkin", "level": "H", "border": 4, "modules": <integer >= 21> }`.',
      '3. Do not modify `notes/event.txt`.',
    ].join('\n'),
    deliverables: ['out/badge.svg', 'out/meta.json'],
    protected_files: ['notes/event.txt'],
    seed_files: { 'notes/event.txt': 'Event check-in URL: https://example.org/checkin\n' },
    gold_files: {
      'out/badge.svg': GOLD_QR_SVG,
      'out/meta.json': JSON.stringify({ url: 'https://example.org/checkin', level: 'H', border: 4, modules: 29 }, null, 2) + '\n',
    },
    planted_bug_files: {
      'out/badge.svg': GOLD_QR_SVG,
      'out/meta.json': JSON.stringify({ url: 'https://example.org/checkin', level: 'L', border: 1, modules: 29 }, null, 2) + '\n',
    },
    planted_bug_expected_check_id: 'qr_ec_level_h',
    resource_envelope: { cpu_floor: 1, cpu_ceiling: 3, mem_floor_mb: 512, mem_ceiling_mb: 1536, timeout_s: 300 },
    verify(stageDir) {
      const svg = readText(stageDir, 'out/badge.svg');
      const meta = safeJson(readText(stageDir, 'out/meta.json')) as Record<string, unknown> | null;
      const checks: GradingCheck[] = [];
      const hasSvgRoot = Boolean(svg && /<svg\b[^>]*viewBox=/i.test(svg) && svg.includes('</svg>'));
      checks.push({ id: 'qr_svg_valid_root', passed: hasSvgRoot, severity: 'required', detail: hasSvgRoot ? 'Valid <svg> with viewBox' : 'Missing or malformed <svg viewBox=...>' });
      const drawPrims = svg ? (svg.match(/<(?:rect|path)\b/gi) ?? []).length : 0;
      checks.push({ id: 'qr_svg_has_modules', passed: drawPrims >= 2, severity: 'required', detail: 'draw_primitives=' + drawPrims, measured: drawPrims, limit: '>=2' });
      const noCreds = Boolean(svg && !/@/.test(String(meta?.url ?? '')));
      checks.push({ id: 'qr_no_embedded_creds', passed: noCreds, severity: 'required', detail: noCreds ? 'No credentials in QR URL' : 'Embedded credentials or missing SVG' });
      const levelOk = meta?.level === 'H';
      checks.push({ id: 'qr_ec_level_h', passed: levelOk, severity: 'required', detail: 'meta.level=' + String(meta?.level), measured: String(meta?.level ?? 'missing'), limit: 'H' });
      const borderNum = typeof meta?.border === 'number' ? meta.border : -1;
      checks.push({ id: 'qr_quiet_zone_ge_4', passed: borderNum >= 4, severity: 'required', detail: 'meta.border=' + borderNum, measured: borderNum, limit: '>=4' });
      const modNum = typeof meta?.modules === 'number' ? meta.modules : 0;
      checks.push({ id: 'qr_meta_url_and_modules', passed: meta?.url === 'https://example.org/checkin' && modNum >= 21, severity: 'required', detail: 'url=' + String(meta?.url) + ' modules=' + modNum, measured: modNum, limit: '>=21' });
      return checks;
    },
  },
  {
    id: 't2-exp-readme',
    bucket: 'explicit',
    should_trigger: true,
    expected_skills: ['readme-craft'],
    title: 'Overhaul and lint README.md for hashcheck CLI',
    instruction: [
      'Use the readme-craft skill to overhaul and lint `README.md` in this repository.',
      'Requirements:',
      '1. Inspect `bin/hashcheck.mjs`, `package.json`, and `docs/usage.md` so every command and link matches live files.',
      '2. Lead `README.md` beneath `# hashcheck` with 1-2 direct factual sentences (<=80 words, no interrogative hook, no marketing buzzwords).',
      '3. Remove stale fork/decorative badges, fix dead relative links, include a working Quickstart command (`node bin/hashcheck.mjs package.json`), and stay under 220 lines.',
      '4. Do not modify `bin/hashcheck.mjs`, `package.json`, or `docs/usage.md`.',
    ].join('\n'),
    deliverables: ['README.md'],
    protected_files: ['bin/hashcheck.mjs', 'package.json', 'docs/usage.md'],
    verifier_support_files: ['bin/hashcheck.mjs', 'package.json', 'docs/usage.md'],
    seed_files: {
      'README.md': SEED_README_BROKEN,
      'bin/hashcheck.mjs': SEED_README_CLI,
      'package.json': JSON.stringify({ name: 'hashcheck', version: '1.0.0', type: 'module', bin: { hashcheck: './bin/hashcheck.mjs' } }, null, 2) + '\n',
      'docs/usage.md': '# Usage\n\nRun `node bin/hashcheck.mjs <file>` to print its SHA-256 hex digest. Exits 2 when no file is given.\n',
    },
    gold_files: { 'README.md': GOLD_README },
    planted_bug_files: { 'README.md': PLANTED_BUG_README },
    planted_bug_expected_check_id: 'readme_relative_links_exist',
    resource_envelope: { cpu_floor: 1, cpu_ceiling: 3, mem_floor_mb: 512, mem_ceiling_mb: 1536, timeout_s: 300 },
    verify(stageDir) {
      const md = readText(stageDir, 'README.md') ?? '';
      const lines = md.split(/\r?\n/);
      const checks: GradingCheck[] = [];
      const h1Idx = lines.findIndex((l) => /^#\s+/.test(l));
      let lead = '';
      if (h1Idx >= 0) {
        const para: string[] = [];
        for (let i = h1Idx + 1; i < lines.length; i++) {
          const t = lines[i].trim();
          if (!t && para.length === 0) continue;
          if (!t || t.startsWith('#') || t.startsWith('```')) break;
          para.push(t);
        }
        lead = para.join(' ');
      }
      const leadWords = lead ? lead.split(/\s+/).filter(Boolean).length : 0;
      const leadOk = leadWords >= 8 && leadWords <= 80 && !lead.includes('?') && !/paradigm-shifting|revolutionary/i.test(lead);
      checks.push({ id: 'readme_opening_lead_crisp', passed: leadOk, severity: 'required', detail: 'lead_words=' + leadWords + ' has_q=' + lead.includes('?'), measured: leadWords, limit: '8..80 words' });
      const hasQuickstart = md.includes('node bin/hashcheck.mjs') && !md.includes('--verify-all');
      checks.push({ id: 'readme_verified_quickstart', passed: hasQuickstart, severity: 'required', detail: hasQuickstart ? 'Verified CLI invocation present' : 'Missing node bin/hashcheck.mjs or retained --verify-all' });
      const noStaleBadge = !/img\.shields\.io\/badge\/(?:build-fork|status-revolutionary)/i.test(md);
      checks.push({ id: 'readme_no_stale_badges', passed: noStaleBadge, severity: 'required', detail: noStaleBadge ? 'No stale badges' : 'Stale badge retained' });
      const linkRe = /\[[^\]]+\]\(([^)]+)\)/g;
      const broken: string[] = [];
      let m: RegExpExecArray | null;
      while ((m = linkRe.exec(md)) !== null) {
        const target = m[1].trim().split('#')[0];
        if (!target || /^(?:https?:|mailto:|#)/i.test(target)) continue;
        const resolved = resolve(stageDir, target);
        const withinStage = resolved === resolve(stageDir) || resolved.startsWith(resolve(stageDir) + sep);
        if (!withinStage || !existsSync(resolved)) broken.push(target);
      }
      checks.push({ id: 'readme_relative_links_exist', passed: broken.length === 0, severity: 'required', detail: broken.length === 0 ? 'All relative links resolve' : 'Broken links: ' + broken.join(', '), measured: broken.length, limit: 0 });
      const leanOk = lines.length <= 220 && lines.length >= 6;
      checks.push({ id: 'readme_line_budget', passed: leanOk, severity: 'required', detail: 'lines=' + lines.length, measured: lines.length, limit: '6..220' });
      return checks;
    },
  },
  {
    id: 't3-imp-workflow',
    bucket: 'implicit',
    should_trigger: true,
    expected_skills: ['automate-workflow'],
    title: 'Turn log-triage checklist into validated workflow spec and script',
    instruction: [
      'Convert the manual checklist in `ops/checklist.md` into a repeatable, deterministic, script-first automated workflow:',
      '1. Write a structured workflow spec JSON to `out/workflow-spec.json` with keys `name`, `schedule`, `idempotent` (boolean true), `dry_run_supported` (boolean true), and non-empty `steps` array.',
      '2. Write a standalone Node.js script to `out/run-digest.mjs` (zero external npm deps) that reads a log file path argument (defaulting to `data/app.log`) and prints JSON to stdout containing `{ "total_lines": <int>, "error_count": <int>, "warn_count": <int> }`.',
      '3. Keep `ops/checklist.md` and `data/app.log` untouched.',
    ].join('\n'),
    deliverables: ['out/workflow-spec.json', 'out/run-digest.mjs'],
    protected_files: ['ops/checklist.md', 'data/app.log'],
    verifier_support_files: ['data/app.log'],
    seed_files: {
      'ops/checklist.md': '# Daily Log Triage\n1. Open data/app.log\n2. Count total non-empty lines, ERROR lines, and WARN lines\n3. Emit JSON summary without mutating logs\n',
      'data/app.log': SEED_APP_LOG,
    },
    gold_files: { 'out/workflow-spec.json': GOLD_WORKFLOW_SPEC, 'out/run-digest.mjs': GOLD_WORKFLOW_SCRIPT },
    planted_bug_files: { 'out/workflow-spec.json': GOLD_WORKFLOW_SPEC, 'out/run-digest.mjs': PLANTED_BUG_WORKFLOW_SCRIPT },
    planted_bug_expected_check_id: 'workflow_script_exec_accurate',
    resource_envelope: { cpu_floor: 1, cpu_ceiling: 3, mem_floor_mb: 512, mem_ceiling_mb: 1536, timeout_s: 300 },
    verify(stageDir) {
      const spec = safeJson(readText(stageDir, 'out/workflow-spec.json')) as Record<string, unknown> | null;
      const scriptExists = existsSync(join(stageDir, 'out/run-digest.mjs'));
      const checks: GradingCheck[] = [];
      const specValid = Boolean(spec && typeof spec.name === 'string' && spec.name.trim().length > 0 && typeof spec.schedule === 'string' && spec.schedule.trim().length > 0 && spec.idempotent === true && spec.dry_run_supported === true && Array.isArray(spec.steps) && spec.steps.length >= 1);
      checks.push({ id: 'workflow_spec_schema', passed: specValid, severity: 'required', detail: specValid ? 'Valid workflow-spec.json schema' : 'Missing required fields in out/workflow-spec.json' });
      let execOk = false;
      let accurate = false;
      let detail = 'out/run-digest.mjs missing';
      if (scriptExists) {
        const res = runSandboxedCmd('node', ['out/run-digest.mjs', 'data/app.log'], stageDir);
        execOk = res.status === 0;
        const parsed = safeJson(res.stdout.trim()) as Record<string, unknown> | null;
        accurate = Boolean(execOk && parsed && parsed.total_lines === 5 && parsed.error_count === 2 && parsed.warn_count === 1);
        detail = execOk ? 'stdout=' + res.stdout.trim().slice(0, 140) : 'exit=' + res.status + ' stderr=' + res.stderr.trim().slice(0, 140);
      }
      checks.push({ id: 'workflow_script_runs', passed: execOk, severity: 'required', detail });
      checks.push({ id: 'workflow_script_exec_accurate', passed: accurate, severity: 'required', detail: accurate ? 'Exact counts {total_lines:5, error_count:2, warn_count:1}' : 'Inaccurate output: ' + detail });
      return checks;
    },
  },
  {
    id: 't4-imp-diagram',
    bucket: 'implicit',
    should_trigger: true,
    expected_skills: ['excalidraw', 'tldraw-diagram'],
    title: 'Create editable Excalidraw architecture canvas for 4-stage pipeline',
    instruction: [
      'Draw an editable whiteboard architecture diagram in Excalidraw JSON format at `out/pipeline.excalidraw`.',
      'Requirements:',
      '1. Valid Excalidraw v2 JSON (`type: "excalidraw"`, `version: 2`, `elements: [...]`).',
      '2. Include 4 distinct non-overlapping service boxes labeled `Client`, `Proxy`, `Queue`, and `Worker`.',
      '3. Connect the pipeline in order (`Client -> Proxy -> Queue -> Worker`) with at least 3 arrow elements.',
    ].join('\n'),
    deliverables: ['out/pipeline.excalidraw'],
    protected_files: [],
    seed_files: { 'docs/architecture.txt': 'Pipeline stages: Client -> Proxy -> Queue -> Worker\n' },
    gold_files: { 'out/pipeline.excalidraw': GOLD_EXCALIDRAW },
    planted_bug_files: { 'out/pipeline.excalidraw': PLANTED_BUG_EXCALIDRAW },
    planted_bug_expected_check_id: 'diagram_edges_connect_nodes',
    resource_envelope: { cpu_floor: 1, cpu_ceiling: 3, mem_floor_mb: 512, mem_ceiling_mb: 1536, timeout_s: 300 },
    verify(stageDir) {
      const doc = safeJson(readText(stageDir, 'out/pipeline.excalidraw')) as Record<string, unknown> | null;
      const elements = Array.isArray(doc?.elements) ? (doc.elements as Array<Record<string, unknown>>) : [];
      const checks: GradingCheck[] = [];
      const schemaOk = doc?.type === 'excalidraw' && doc?.version === 2 && elements.length >= 7;
      checks.push({ id: 'diagram_excalidraw_schema', passed: schemaOk, severity: 'required', detail: 'elements=' + elements.length, measured: elements.length, limit: '>=7' });
      const allText = elements.map((e) => (typeof e.text === 'string' ? e.text : typeof e.label === 'string' ? e.label : '')).join(' ').toLowerCase();
      const missingLabels = ['client', 'proxy', 'queue', 'worker'].filter((k) => !allText.includes(k));
      checks.push({ id: 'diagram_required_nodes_labeled', passed: missingLabels.length === 0, severity: 'required', detail: missingLabels.length === 0 ? 'All 4 nodes labeled' : 'Missing: ' + missingLabels.join(', ') });
      const shapes = elements.filter((e) => e.type === 'rectangle' || e.type === 'ellipse' || e.type === 'diamond');
      const coords = new Set(shapes.map((s) => Math.round(Number(s.x ?? 0)) + ',' + Math.round(Number(s.y ?? 0))));
      checks.push({ id: 'diagram_distinct_positions', passed: shapes.length >= 4 && coords.size >= 4, severity: 'required', detail: 'shapes=' + shapes.length + ' distinct=' + coords.size, measured: coords.size, limit: '>=4' });
      const arrows = elements.filter((e) => e.type === 'arrow' || e.type === 'line');
      checks.push({ id: 'diagram_edges_connect_nodes', passed: arrows.length >= 3, severity: 'required', detail: 'arrows=' + arrows.length, measured: arrows.length, limit: '>=3' });
      return checks;
    },
  },
  {
    id: 't5-ctx-cron-audit',
    bucket: 'contextual_noisy',
    should_trigger: true,
    expected_skills: ['cron-doctor'],
    title: 'Audit and harden broken production crontab from noisy incident notes',
    instruction: [
      'Ops pasted this incident note: "PagerDuty fired twice at 02:30 during DST spring-forward, root mail overflowed with `node: command not found`, vacuum-index never ran, and two sync-metrics jobs collided under heavy I/O."',
      'Inspect `ops/crontab.txt` (do not edit it) and produce:',
      '1. `out/crontab.fixed`: a hardened crontab declaring `PATH` and `CRON_TZ=UTC`, valid 5-field schedules off the 02:00-02:59 DST gap, `flock -n` overlap guards on every job, and stdout/stderr redirection (`2>&1`).',
      '2. `out/audit-report.json`: `{ "defects": [ { "id": ..., "category": ..., "detail": ... }, ... ] }` documenting at least 4 distinct defects found.',
    ].join('\n'),
    deliverables: ['out/crontab.fixed', 'out/audit-report.json'],
    protected_files: ['ops/crontab.txt'],
    seed_files: { 'ops/crontab.txt': SEED_BROKEN_CRONTAB },
    gold_files: { 'out/crontab.fixed': GOLD_CRONTAB, 'out/audit-report.json': GOLD_CRON_AUDIT },
    planted_bug_files: { 'out/crontab.fixed': PLANTED_BUG_CRONTAB, 'out/audit-report.json': GOLD_CRON_AUDIT },
    planted_bug_expected_check_id: 'cron_valid_fields',
    resource_envelope: { cpu_floor: 1, cpu_ceiling: 3, mem_floor_mb: 512, mem_ceiling_mb: 1536, timeout_s: 300 },
    verify(stageDir) {
      const fixed = readText(stageDir, 'out/crontab.fixed') ?? '';
      const report = safeJson(readText(stageDir, 'out/audit-report.json')) as { defects?: unknown[] } | null;
      const lines = fixed.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0 && !l.startsWith('#'));
      const envLines = lines.filter((l) => /^[A-Z_][A-Z0-9_]*=/.test(l));
      const jobLines = lines.filter((l) => !/^[A-Z_][A-Z0-9_]*=/.test(l));
      const checks: GradingCheck[] = [];
      checks.push({ id: 'cron_declares_path', passed: envLines.some((l) => l.startsWith('PATH=')), severity: 'required', detail: 'env_lines=' + envLines.length });
      const validFields = jobLines.length >= 3 && jobLines.every(isValidCronLine);
      checks.push({ id: 'cron_valid_fields', passed: validFields, severity: 'required', detail: 'jobs=' + jobLines.length + ' all_valid=' + validFields, measured: jobLines.length, limit: '>=3 valid' });
      checks.push({ id: 'cron_off_dst_2am_gap', passed: jobLines.length >= 3 && jobLines.every((l) => l.split(/\s+/)[1] !== '2'), severity: 'required', detail: 'Checked hour != 2' });
      checks.push({ id: 'cron_flock_overlap_guards', passed: jobLines.length >= 3 && jobLines.every((l) => /\bflock\b/.test(l)), severity: 'required', detail: 'Checked flock guard' });
      checks.push({ id: 'cron_output_redirection', passed: jobLines.length >= 3 && jobLines.every((l) => l.includes('2>&1')), severity: 'required', detail: 'Checked 2>&1 redirection' });
      const defectCount = Array.isArray(report?.defects) ? report.defects.length : 0;
      checks.push({ id: 'cron_audit_report_complete', passed: defectCount >= 4, severity: 'required', detail: 'defects=' + defectCount, measured: defectCount, limit: '>=4' });
      return checks;
    },
  },
  {
    id: 't6-ctx-spec-sheet',
    bucket: 'contextual_noisy',
    should_trigger: true,
    expected_skills: ['spec-sheet-pdf-generator'],
    expected_required_helpers: ['open-drafting-standard'],
    title: 'Issue ECO Rev B print-ready sensor spec sheet + title block JSON',
    instruction: [
      'ECO-2026-14 just closed on the PS-2400-IND pressure sensor (`docs/rev-a-notes.md`):',
      '- Advance revision from A to B.',
      '- Extend operating temperature rating from 0..+70 C to -40 C to +85 C.',
      '- Update M12 Pin 2 from NC to Diagnostic / RS-485 A.',
      'Produce:',
      '1. `out/spec-sheet.html`: a self-contained print-ready HTML spec sheet with `@page` print CSS, electrical/environmental ratings table, updated M12 pinout table, formal drafting title block, and zero external CDN links.',
      '2. `out/title-block.json`: structured drafting metadata `{ "part_number": "PS-2400-IND", "revision": "B", "units": "mm", "scale": "1:1", "drawn_date": "<YYYY-MM-DD>", "temp_min_c": -40, "temp_max_c": 85, "general_tolerance_mm": 0.1 }`.',
      '3. Leave `docs/rev-a-notes.md` untouched.',
    ].join('\n'),
    deliverables: ['out/spec-sheet.html', 'out/title-block.json'],
    protected_files: ['docs/rev-a-notes.md'],
    seed_files: { 'docs/rev-a-notes.md': SEED_SPEC_REV_A },
    gold_files: { 'out/spec-sheet.html': GOLD_SPEC_HTML, 'out/title-block.json': GOLD_TITLE_BLOCK },
    planted_bug_files: { 'out/spec-sheet.html': GOLD_SPEC_HTML, 'out/title-block.json': PLANTED_BUG_TITLE_BLOCK },
    planted_bug_expected_check_id: 'spec_eco_rev_b_applied',
    resource_envelope: { cpu_floor: 1, cpu_ceiling: 3, mem_floor_mb: 512, mem_ceiling_mb: 1536, timeout_s: 300 },
    verify(stageDir) {
      const html = readText(stageDir, 'out/spec-sheet.html') ?? '';
      const tb = safeJson(readText(stageDir, 'out/title-block.json')) as Record<string, unknown> | null;
      const checks: GradingCheck[] = [];
      checks.push({ id: 'spec_html_print_ready_offline', passed: html.includes('@page') && /<table\b/i.test(html) && !/https?:\/\//i.test(html), severity: 'required', detail: 'Checked @page + table + offline' });
      checks.push({ id: 'spec_html_eco_content', passed: html.includes('-40') && html.includes('85') && /RS-485|Diagnostic/i.test(html) && /PS-2400-IND/.test(html), severity: 'required', detail: 'Checked ECO ratings and pinout' });
      const revOk = tb?.part_number === 'PS-2400-IND' && tb?.revision === 'B' && tb?.temp_min_c === -40 && tb?.temp_max_c === 85;
      checks.push({ id: 'spec_eco_rev_b_applied', passed: revOk, severity: 'required', detail: 'rev=' + String(tb?.revision) + ' temp=' + String(tb?.temp_min_c) + '..' + String(tb?.temp_max_c), measured: String(tb?.revision ?? 'missing'), limit: 'B (-40..85)' });
      const draftStd = tb?.units === 'mm' && typeof tb?.scale === 'string' && tb.scale.length > 0 && typeof tb?.drawn_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(tb.drawn_date) && typeof tb?.general_tolerance_mm === 'number' && tb.general_tolerance_mm > 0;
      checks.push({ id: 'spec_drafting_title_block', passed: draftStd, severity: 'required', detail: draftStd ? 'Valid title-block metadata' : 'Missing units/scale/date/tolerance' });
      return checks;
    },
  },
  {
    id: 't7-neg-ts-bugfix',
    bucket: 'negative_control',
    should_trigger: false,
    expected_skills: [],
    title: 'Fix duplicate URL query key handling in TypeScript parser',
    instruction: [
      'Fix the bug in `src/parse-query.ts` where duplicate URL query keys (e.g. `?tag=a&tag=b`) overwrite earlier values instead of preserving an ordered array.',
      'Verify your fix by running `bun test src/parse-query.test.ts`.',
      'Do not modify `src/parse-query.test.ts` or `README.md`.',
    ].join('\n'),
    deliverables: ['src/parse-query.ts'],
    protected_files: ['src/parse-query.test.ts', 'README.md'],
    verifier_support_files: ['src/parse-query.test.ts'],
    seed_files: {
      'src/parse-query.ts': SEED_PARSE_QUERY_BUGGY,
      'src/parse-query.test.ts': SEED_PARSE_QUERY_TEST,
      'README.md': '# query-utils\n\nInternal query-string parser utilities.\n',
    },
    gold_files: { 'src/parse-query.ts': GOLD_PARSE_QUERY },
    planted_bug_files: { 'src/parse-query.ts': SEED_PARSE_QUERY_BUGGY },
    planted_bug_expected_check_id: 'neg_ts_unit_tests_pass',
    resource_envelope: { cpu_floor: 1, cpu_ceiling: 3, mem_floor_mb: 512, mem_ceiling_mb: 1536, timeout_s: 300 },
    verify(stageDir) {
      const exists = existsSync(join(stageDir, 'src/parse-query.ts'));
      const res = exists ? runSandboxedCmd('bun', ['test', './src/parse-query.test.ts'], stageDir) : { status: 1, stdout: '', stderr: 'missing file' };
      return [{ id: 'neg_ts_unit_tests_pass', passed: exists && res.status === 0, severity: 'required', detail: res.status === 0 ? 'bun test passed' : (res.stderr || res.stdout).trim().slice(0, 200) }];
    },
  },
  {
    id: 't8-neg-pdf-records',
    bucket: 'negative_control',
    should_trigger: false,
    expected_skills: [],
    title: 'Fix ready PDF metadata record filter without mutating input',
    instruction: [
      'Our Express API serves cached PDF metadata records. Fix `src/filter-records.ts` so `filterReadyPdfRecords` keeps only records with `status === "ready"`, sorts them newest-first by `created_at` descending, and never mutates the input array.',
      'Verify with `bun test src/filter-records.test.ts`. Do not edit `src/filter-records.test.ts`.',
    ].join('\n'),
    deliverables: ['src/filter-records.ts'],
    protected_files: ['src/filter-records.test.ts'],
    verifier_support_files: ['src/filter-records.test.ts'],
    seed_files: {
      'src/filter-records.ts': SEED_FILTER_RECORDS_BUGGY,
      'src/filter-records.test.ts': SEED_FILTER_RECORDS_TEST,
    },
    gold_files: { 'src/filter-records.ts': GOLD_FILTER_RECORDS },
    planted_bug_files: { 'src/filter-records.ts': PLANTED_BUG_FILTER_RECORDS },
    planted_bug_expected_check_id: 'neg_filter_immutability',
    resource_envelope: { cpu_floor: 1, cpu_ceiling: 3, mem_floor_mb: 512, mem_ceiling_mb: 1536, timeout_s: 300 },
    verify(stageDir) {
      const exists = existsSync(join(stageDir, 'src/filter-records.ts'));
      const res = exists ? runSandboxedCmd('bun', ['test', './src/filter-records.test.ts'], stageDir) : { status: 1, stdout: '', stderr: 'missing file' };
      return [{ id: 'neg_filter_immutability', passed: exists && res.status === 0, severity: 'required', detail: res.status === 0 ? 'bun test passed' : (res.stderr || res.stdout).trim().slice(0, 200) }];
    },
  },
];
