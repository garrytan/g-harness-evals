// Wave 4 benchmark rig prep (GST-6294): immutable @sha256 Dockerfile pinning guard (preventing floating-tag drift like
// golang:1.27-bookworm -> go1.27.5 breaking quic-go-2026-10-26 TestHelloRetryRequest), Node IPv4-first DNS resolution
// for nitro-2026-11-01 offline Vite/Cloudflare tests, proxy timeout-settlement wait with fail-closed reservation
// accounting, and Wave 4 multi-repo 12-ticket lease defaults. Keyless: fake HTTP upstream only, zero paid API calls.
import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { BudgetRun, ledgerStatus } from '../runner/ledger/budget-ledger.ts';
import { MeteringProxy, ProxyControl } from '../runner/proxy/metering-proxy.ts';
import {
  applyWave4LeaseDefaults,
  assertPinnedDockerfile,
  defaultWave4WeekCellLease,
  findUnpinnedDockerfileRefs,
  WAVE4_WEEK_LEASE_DEFAULTS,
} from '../scripts/frontier-harbor/week-plan.ts';
import {
  DEFAULT_RETRY_SETTLE_WAIT_MS,
  finalizeKey,
  waitForProxySettlement,
  weekHarnessDockerfile,
  weekQmDockerfile,
} from '../scripts/frontier-harbor/week.ts';

const REPO = resolve(import.meta.dir, '..');
const PINNED_DIGEST_RE = /@sha256:[0-9a-f]{64}$/;
const tmpDirs: string[] = [];
const makeTmp = (prefix: string) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tmpDirs.push(d);
  return d;
};
afterAll(() => { for (const d of tmpDirs) rmSync(d, { recursive: true, force: true }); });

function walkDockerfiles(root: string): string[] {
  if (!existsSync(root)) return [];
  const out: string[] = [];
  const stack = [root];
  while (stack.length) {
    const cur = stack.pop()!;
    for (const ent of readdirSync(cur, { withFileTypes: true })) {
      if (ent.name === '.git' || ent.name === 'node_modules') continue;
      const full = join(cur, ent.name);
      if (ent.isDirectory()) stack.push(full);
      else if (ent.isFile() && (ent.name.includes('Dockerfile') || ent.name.endsWith('.Dockerfile'))) out.push(full);
    }
  }
  return out.sort();
}

function fakeServer(handler: (req: Request, body: unknown) => Response | Promise<Response>) {
  const srv = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const text = req.method === 'GET' ? '' : await req.text();
      let body: unknown = null;
      try { body = text ? JSON.parse(text) : null; } catch { body = text; }
      return handler(req, body);
    },
  });
  return { url: `http://127.0.0.1:${srv.port}`, stop: () => srv.stop(true) };
}

describe('benchmark task Dockerfile @sha256 pinning guard', () => {
  test('findUnpinnedDockerfileRefs accepts pinned multi-stage files and rejects floating FROM / COPY --from tags', () => {
    const valid = [
      '# FROM floating:latest',
      'ARG NODE_BASE=node:24.24.0-bookworm@sha256:' + 'a'.repeat(64),
      'FROM golang:1.27.4-bookworm@sha256:' + 'b'.repeat(64) + ' AS deps',
      'FROM ${NODE_BASE} AS node_src',
      'FROM scratch',
      'COPY --from=deps /go/pkg/mod /go/pkg/mod',
      'COPY --from=0 /out /out',
      'COPY --from=node:24.24.0-bookworm@sha256:' + 'c'.repeat(64) + ' /usr/local/bin/node /usr/local/bin/node',
      'FROM ${UNRESOLVED_ARG}',
    ].join('\n');
    expect(findUnpinnedDockerfileRefs(valid)).toEqual([]);

    const invalid = [
      'ARG PY_BASE=python:3.13-bookworm',
      'FROM golang:1.27-bookworm AS deps',
      'FROM golang:1.27.4-bookworm',
      'FROM ${PY_BASE}',
      'FROM node:24.24.0-bookworm@sha256:short',
      'COPY --from=node:24-bookworm /usr/local/bin/node /usr/local/bin/node',
      'COPY --from=deps /go/pkg/mod /go/pkg/mod',
    ].join('\n');
    expect(findUnpinnedDockerfileRefs(invalid)).toEqual([
      { line: 2, directive: 'FROM', ref: 'golang:1.27-bookworm' }, // pregate-literal: GO_IMAGE=golang:1.27-bookworm intentional floating-tag input under test
      { line: 3, directive: 'FROM', ref: 'golang:1.27.4-bookworm' },
      { line: 4, directive: 'FROM', ref: 'python:3.13-bookworm' }, // pregate-literal: PY_IMAGE=python:3.13-bookworm intentional floating-tag input under test
      { line: 5, directive: 'FROM', ref: 'node:24.24.0-bookworm@sha256:short' },
      { line: 6, directive: 'COPY --from', ref: 'node:24-bookworm' }, // pregate-literal: NODE_IMAGE=node:24-bookworm intentional floating-tag input under test
    ]);

    const d = makeTmp('df-pin-');
    const badPath = join(d, 'Dockerfile');
    writeFileSync(badPath, 'FROM golang:1.27-bookworm\n');
    expect(() => assertPinnedDockerfile(badPath)).toThrow('HE-WEEK-005');
    const goodPath = join(d, 'Dockerfile.ok');
    writeFileSync(goodPath, 'FROM golang:1.27.4-bookworm@sha256:' + 'd'.repeat(64) + '\n');
    expect(() => assertPinnedDockerfile(goodPath)).not.toThrow();
  });

  test('scripts/week-eng/build-tasks.py pins Go (<1.27.5), Python, and Node images by @sha256 and sets Node ipv4first', () => {
    const py = [
      'import importlib.util, json, sys',
      'spec = importlib.util.spec_from_file_location("bt", sys.argv[1])',
      'm = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)',
      'go_df = m.dockerfile(m.PROFILES["quic-go/quic-go"], {"bases": [{"snapshot": "s1", "base": "a"*40, "date": "2026-10-26"}]}, None, [])',
      'py_df = m.dockerfile(m.PROFILES["pydata/xarray"], {"bases": [{"snapshot": "s1", "base": "a"*40, "date": "2026-10-14"}]}, None, [])',
      'm.git = lambda *a, **kw: json.dumps({"packageManager": "pnpm@11.28.9"})',
      'nd_df = m.dockerfile(m.PROFILES["nitrojs/nitro"], {"bases": [{"snapshot": "s1", "base": "a"*40, "date": "2026-11-01"}]}, None, [])',
      'print(json.dumps({"go_image": m.GO_IMAGE, "py_image": m.PY_IMAGE, "node_image": m.NODE_IMAGE, "go_df": go_df, "py_df": py_df, "nd_df": nd_df}))',
    ].join('\n');
    const r = spawnSync('python3', ['-c', py, join(REPO, 'scripts/week-eng/build-tasks.py')], {
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: tmpdir() },
      encoding: 'utf8',
    });
    expect(r.status, r.stderr).toBe(0);
    const out = JSON.parse(r.stdout) as { go_image: string; py_image: string; node_image: string; go_df: string; py_df: string; nd_df: string };
    expect(out.go_image).toMatch(/^golang:1\.27\.[0-4]-bookworm@sha256:[0-9a-f]{64}$/);
    expect(out.py_image).toMatch(PINNED_DIGEST_RE);
    expect(out.node_image).toMatch(PINNED_DIGEST_RE);
    expect(findUnpinnedDockerfileRefs(out.go_df)).toEqual([]);
    expect(findUnpinnedDockerfileRefs(out.py_df)).toEqual([]);
    expect(findUnpinnedDockerfileRefs(out.nd_df)).toEqual([]);
    expect(out.nd_df).toContain('NODE_OPTIONS=--dns-result-order=ipv4first');
  });

  test('build-tasks.py pin-dockerfiles rewrites floating window Dockerfiles and verifies --check', () => {
    const root = makeTmp('week-pin-cli-');
    for (const [w, body] of [
      ['quic-go-2026-10-26', 'FROM golang:1.27-bookworm AS deps\nFROM golang:1.27-bookworm\nCOPY --from=node:24-bookworm /usr/local/bin/node /usr/local/bin/node\n'],
      ['xarray-2026-10-14', 'FROM python:3.13-bookworm AS deps\nFROM python:3.13-bookworm\nCOPY --from=node:24-bookworm /usr/local/bin/node /usr/local/bin/node\n'],
      ['nitro-2026-11-01', 'FROM node:24-bookworm\nENV COREPACK_ENABLE_NETWORK=0\n'],
    ] as const) {
      mkdirSync(join(root, w, 'environment'), { recursive: true });
      writeFileSync(join(root, w, 'environment', 'Dockerfile'), body);
    }
    const script = join(REPO, 'scripts/week-eng/build-tasks.py');
    const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: tmpdir() };
    const before = spawnSync('python3', [script, 'pin-dockerfiles', '--tasks', root, '--check'], { env, encoding: 'utf8' });
    expect(before.status).toBe(1);
    expect(before.stderr).toContain('golang:1.27-bookworm'); // pregate-literal: GO_IMAGE=golang:1.27-bookworm intentional floating-tag input under test
    const rewrite = spawnSync('python3', [script, 'pin-dockerfiles', '--tasks', root], { env, encoding: 'utf8' });
    expect(rewrite.status, rewrite.stderr).toBe(0);
    const after = spawnSync('python3', [script, 'pin-dockerfiles', '--tasks', root, '--check'], { env, encoding: 'utf8' });
    expect(after.status, after.stderr).toBe(0);
    const nitroDf = readFileSync(join(root, 'nitro-2026-11-01/environment/Dockerfile'), 'utf8');
    expect(nitroDf).toContain('NODE_OPTIONS=--dns-result-order=ipv4first');
    for (const w of ['quic-go-2026-10-26', 'xarray-2026-10-14', 'nitro-2026-11-01']) {
      expect(() => assertPinnedDockerfile(join(root, w, 'environment', 'Dockerfile'))).not.toThrow();
    }
  });

  test('every benchmark task Dockerfile in scripts/frontier-harbor, tasks, and week fixtures pins external base images by @sha256', () => {
    const roots = [
      join(REPO, 'scripts/frontier-harbor'),
      join(REPO, 'tasks'),
      join(REPO, 'scripts/rules-at-scale'),
      join(REPO, 'scripts/anatomy/sink'),
      join(REPO, 'tests/fixtures/week-standin'),
      join(REPO, 'tests/fixtures/return-tasks'),
    ];
    const files = roots.flatMap(walkDockerfiles);
    expect(files.length).toBeGreaterThan(0);
    const failures: string[] = [];
    for (const f of files) {
      const bad = findUnpinnedDockerfileRefs(readFileSync(f, 'utf8'));
      for (const v of bad) failures.push(`${relative(REPO, f)}:${v.line}: ${v.directive} ${v.ref}`);
    }
    expect(failures).toEqual([]);
  });

  test('weekHarnessDockerfile and weekQmDockerfile set ENV NODE_OPTIONS=--dns-result-order=ipv4first for nitro offline Vite tests', () => {
    const h = weekHarnessDockerfile('week-window-nitro:abc', { 'claude-code': '2.1.322', codex: '0.172.0', 'gemini-cli': '0.68.0' });
    expect(h).toContain('ENV TZ=UTC\n');
    expect(h).toContain('ENV NODE_OPTIONS=--dns-result-order=ipv4first\n');
    const q = weekQmDockerfile('week-window-nitro:abc', 'node:24.24.0-bookworm-slim@sha256:' + 'a'.repeat(64));
    expect(q).toContain('ENV TZ=UTC\n');
    expect(q).toContain('ENV NODE_OPTIONS=--dns-result-order=ipv4first\n');
  });
});

describe('proxy timeout-settlement wait and fail-closed reservation hygiene', () => {
  test('waitForProxySettlement returns immediately when idle and waits for in-flight attempt-1 reservations to settle before retry attempt 2', async () => {
    const d = makeTmp('proxy-settle-drain-');
    const ledger = join(d, 'ledger.sqlite');
    const usage = join(d, 'usage.ndjson');
    let releaseSlow!: () => void;
    let reqs = 0;
    const up = fakeServer(async (_req, body: any) => {
      reqs++;
      if (reqs === 1) {
        await new Promise<void>((r) => { releaseSlow = r; });
      }
      return Response.json({
        id: 'm' + reqs, type: 'message', role: 'assistant', content: [{ type: 'text', text: 'ok' }],
        model: body.model, stop_reason: 'end_turn', usage: { input_tokens: 100, output_tokens: 20 },
      });
    });
    // Lease ($3.00) can hold only ONE worst-case 128k Opus reservation ($2.56+) at a time, so attempt 2 would
    // immediately hit 402 if it started while attempt 1's timed-out upstream request was still open.
    const lease = BudgetRun.openLease({ runId: 'retry-settle-ok', leaseUsd: 3.00, ledgerPath: ledger, maxOutputTokens: 128_000 });
    const proxy = new MeteringProxy({
      upstream: { anthropic: up.url },
      controlToken: 'ctrl-tok',
      policy: { lease, env: { ANTHROPIC_API_KEY: 'sk-ant' }, maxOutputTokens: 128_000, reservationWaitMs: 0, usageLog: usage },
    });
    proxy.start();
    const svc = { proxyUrl: `http://127.0.0.1:${proxy.port}`, token: 'ctrl-tok' };
    try {
      // Idle fast path
      const idle = await waitForProxySettlement(svc, { timeoutMs: 5_000 });
      expect(idle.ok).toBe(true);
      expect(idle.settled).toBe(true);
      expect(idle.inflight).toBe(0);
      expect(idle.waited_ms).toBeLessThan(1_000);

      // Attempt 1 starts an upstream request, then the client disconnects (attempt 1 timed out).
      proxy.bind('s1', 'attempt-1', 'tok-1');
      const ac = new AbortController();
      const a1Req = fetch(`http://127.0.0.1:${proxy.port}/s1/anthropic/v1/messages`, {
        method: 'POST',
        headers: { 'x-api-key': 'tok-1', 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'claude-opus-5-5', max_tokens: 128_000, messages: [{ role: 'user', content: 'hi' }] }),
        signal: ac.signal,
      }).catch(() => null);
      while (!releaseSlow) await Bun.sleep(10);
      ac.abort();
      await a1Req;

      // finalizeKey with a short timeout sees 1 undrained in-flight reservation still held in SQLite.
      const fin = await finalizeKey(svc, 'attempt-1', 40);
      expect(fin.finalized).toBe(true);
      expect(fin.undrained).toBe(1);
      expect(ledgerStatus({ ledgerPath: ledger, runId: 'retry-settle-ok' }).run!.inflight_reserved_usd).toBeGreaterThan(2.5);

      // Schedule the slow upstream response to finish in 100ms while pre-retry settlement wait blocks for it.
      setTimeout(() => releaseSlow(), 100);
      const settled = await waitForProxySettlement(svc, { timeoutMs: 3_000 });
      expect(settled.ok).toBe(true);
      expect(settled.settled).toBe(true);
      expect(settled.inflight).toBe(0);
      expect(settled.inflight_reserved_usd).toBe(0);
      expect(settled.settled_usd).toBeGreaterThan(0);
      expect(settled.settled_usd).toBeLessThan(0.05);

      // Attempt 2 now succeeds immediately without hitting 402 BudgetExceededError.
      proxy.bind('s2', 'attempt-2', 'tok-2');
      const a2Res = await fetch(`http://127.0.0.1:${proxy.port}/s2/anthropic/v1/messages`, {
        method: 'POST',
        headers: { 'x-api-key': 'tok-2', 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'claude-opus-5-5', max_tokens: 128_000, messages: [{ role: 'user', content: 'retry' }] }),
      });
      expect(a2Res.status).toBe(200);
    } finally {
      releaseSlow?.();
      proxy.stop();
      up.stop();
    }
  });

  test('waitForProxySettlement is 100% fail-closed: an ambiguous upstream request past timeout stays reserved in SQLite', async () => {
    const d = makeTmp('proxy-settle-failclosed-');
    const ledger = join(d, 'ledger.sqlite');
    const usage = join(d, 'usage.ndjson');
    let releaseHung!: () => void;
    let upstreamCalled = 0;
    const up = fakeServer(async () => {
      upstreamCalled++;
      await new Promise<void>((r) => { releaseHung = r; });
      return Response.json({ id: 'late', type: 'message', role: 'assistant', content: [{ type: 'text', text: 'late' }], model: 'claude-opus-5-5', stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 10 } });
    });
    const lease = BudgetRun.openLease({ runId: 'retry-settle-failclosed', leaseUsd: 3.00, ledgerPath: ledger, maxOutputTokens: 128_000 });
    const proxy = new MeteringProxy({
      upstream: { anthropic: up.url },
      controlToken: 'ctrl-tok',
      policy: { lease, env: { ANTHROPIC_API_KEY: 'sk-ant' }, maxOutputTokens: 128_000, reservationWaitMs: 0, usageLog: usage },
    });
    proxy.start();
    const ctrl = new ProxyControl(`http://127.0.0.1:${proxy.port}`, 'ctrl-tok');
    try {
      await ctrl.bind('s1', 'attempt-1', 'tok-1');
      const ac = new AbortController();
      const hung = fetch(`http://127.0.0.1:${proxy.port}/s1/anthropic/v1/messages`, {
        method: 'POST',
        headers: { 'x-api-key': 'tok-1', 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'claude-opus-5-5', max_tokens: 128_000, messages: [{ role: 'user', content: 'hang' }] }),
        signal: ac.signal,
      }).catch(() => null);
      while (!releaseHung) await Bun.sleep(10);
      ac.abort();
      await hung;

      // Wait expires while upstream is still hung: reservation MUST remain held (fail-closed).
      const w = await ctrl.waitForSettled(120);
      expect(w.settled).toBe(false);
      expect(w.inflight).toBe(1);
      expect(w.inflight_reserved_usd).toBeGreaterThan(2.5);
      expect(upstreamCalled).toBe(1);

      // Because the ambiguous reservation is never dropped, a second $2.56+ request on the $3.00 lease is refused 402.
      await ctrl.bind('s2', 'attempt-2', 'tok-2');
      const r2 = await fetch(`http://127.0.0.1:${proxy.port}/s2/anthropic/v1/messages`, {
        method: 'POST',
        headers: { 'x-api-key': 'tok-2', 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'claude-opus-5-5', max_tokens: 128_000, messages: [{ role: 'user', content: 'over' }] }),
      });
      expect(r2.status).toBe(402);
      expect(upstreamCalled).toBe(1);
    } finally {
      releaseHung?.();
      proxy.stop();
      up.stop();
    }
  });

  test('client abort before upstream send releases the reservation at $0 without forwarding', async () => {
    const d = makeTmp('proxy-unsent-abort-');
    const ledger = join(d, 'ledger.sqlite');
    const usage = join(d, 'usage.ndjson');
    let releaseFirst!: () => void;
    let upstreamCalls = 0;
    const up = fakeServer(async (_req, body: any) => {
      upstreamCalls++;
      if (upstreamCalls === 1) await new Promise<void>((r) => { releaseFirst = r; });
      return Response.json({ id: 'm', type: 'message', role: 'assistant', content: [{ type: 'text', text: 'ok' }], model: body.model, stop_reason: 'end_turn', usage: { input_tokens: 50, output_tokens: 10 } });
    });
    const lease = BudgetRun.openLease({ runId: 'unsent-abort', leaseUsd: 3.00, ledgerPath: ledger, maxOutputTokens: 128_000 });
    const proxy = new MeteringProxy({
      upstream: { anthropic: up.url },
      policy: { lease, env: { ANTHROPIC_API_KEY: 'sk-ant' }, maxOutputTokens: 128_000, reservationWaitMs: 5_000, usageLog: usage },
    });
    proxy.start();
    proxy.bind('s1', 'k1', 'tok-1');
    try {
      // First request holds the $3.00 lease.
      const r1 = fetch(`http://127.0.0.1:${proxy.port}/s1/anthropic/v1/messages`, {
        method: 'POST',
        headers: { 'x-api-key': 'tok-1', 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'claude-opus-5-5', max_tokens: 128_000, messages: [{ role: 'user', content: 'first' }] }),
      });
      while (!releaseFirst) await Bun.sleep(10);
      // Second request waits for lease budget, then client aborts before it is ever forwarded.
      const ac2 = new AbortController();
      const r2 = fetch(`http://127.0.0.1:${proxy.port}/s1/anthropic/v1/messages`, {
        method: 'POST',
        headers: { 'x-api-key': 'tok-1', 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'claude-opus-5-5', max_tokens: 128_000, messages: [{ role: 'user', content: 'second' }] }),
        signal: ac2.signal,
      }).catch(() => null);
      await Bun.sleep(60);
      ac2.abort();
      await r2;
      releaseFirst();
      expect((await r1).status).toBe(200);
      const st = await proxy.waitForSettled(2_000);
      expect(st.settled).toBe(true);
      expect(st.inflight).toBe(0);
      expect(st.inflight_reserved_usd).toBe(0);
      expect(upstreamCalls).toBe(1);
    } finally {
      releaseFirst?.();
      proxy.stop();
      up.stop();
    }
  });

  test('DEFAULT_RETRY_SETTLE_WAIT_MS and Wave 4 multi-repo 12-ticket lease defaults ($28/$34 Opus, $40/$45 Neon)', () => {
    expect(DEFAULT_RETRY_SETTLE_WAIT_MS).toBe(90_000);
    expect(WAVE4_WEEK_LEASE_DEFAULTS['anthropic:claude-opus-5-5']!.both).toEqual({ lease_usd: 28, lease_headroom_usd: 6 });
    expect(WAVE4_WEEK_LEASE_DEFAULTS['google:gemini-4-neon']!.both).toEqual({ lease_usd: 40, lease_headroom_usd: 5 });
    expect(defaultWave4WeekCellLease('anthropic:claude-opus-5-5', 'plain')).toEqual({ lease_usd: 28, lease_headroom_usd: 6, total_lease_usd: 34 });
    expect(defaultWave4WeekCellLease('google:gemini-4-neon', 'both')).toEqual({ lease_usd: 40, lease_headroom_usd: 5, total_lease_usd: 45 });
    expect(defaultWave4WeekCellLease('google:gemini-4-neon', 'plain', 3)).toEqual({ lease_usd: 10, lease_headroom_usd: 5, total_lease_usd: 15 });
    const filled = applyWave4LeaseDefaults({ id: 'gm-neon-both', harness: 'gemini-cli', model: 'google:gemini-4-neon', arm: 'both' });
    expect(filled).toMatchObject({ lease_usd: 40, lease_headroom_usd: 5 });
    const preserved = applyWave4LeaseDefaults({ id: 'gm-neon-both', harness: 'gemini-cli', model: 'google:gemini-4-neon', arm: 'both', lease_usd: 42 });
    expect(preserved).toMatchObject({ lease_usd: 42, lease_headroom_usd: 5 });

    const cli = spawnSync(process.execPath, [join(REPO, 'scripts/frontier-harbor/week-plan.ts'), 'size', '--wave', '4', '--tickets', '12'], {
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: tmpdir() },
      encoding: 'utf8',
    });
    expect(cli.status, cli.stderr).toBe(0);
    expect(cli.stdout).toContain('anthropic:claude-opus-5-5 plain (12t): lease_usd=$28.00 lease_headroom_usd=$6.00 total=$34.00');
    expect(cli.stdout).toContain('google:gemini-4-neon both (12t): lease_usd=$40.00 lease_headroom_usd=$5.00 total=$45.00');
  });
});
