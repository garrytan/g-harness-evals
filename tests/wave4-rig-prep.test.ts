// Wave 4 benchmark rig prep: immutable @sha256 Dockerfile pinning guard (preventing floating-tag drift like
// golang:1.27-bookworm -> go1.27.5 breaking quic-go-2026-10-26 TestHelloRetryRequest), Node IPv4-first DNS resolution
// for nitro-2026-11-01 offline Vite/Cloudflare tests, proxy timeout-settlement wait with fail-closed reservation
// accounting, and Wave 4 multi-repo 12-ticket lease defaults. Keyless: fake HTTP upstream only, zero paid API calls.
import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { BudgetRun, ledgerStatus } from '../runner/ledger/budget-ledger.ts';
import { MeteringProxy, ProxyControl } from '../runner/proxy/metering-proxy.ts';
import { createBroker } from '../scripts/frontier-harbor/broker.ts';
import {
  applyWave4LeaseDefaults,
  assertPinnedDockerfile,
  defaultWave4WeekCellLease,
  findUnpinnedDockerfileRefs,
  loadWeekPlan,
  WAVE4_WEEK_LEASE_DEFAULTS,
  WEEK_PIN,
  WEEK_PIN_W3,
  WEEK_SCHEMA,
} from '../scripts/frontier-harbor/week-plan.ts';
import {
  assertPinnedQmNodeImage,
  checkQmNodeImagePin,
  DEFAULT_RETRY_SETTLE_WAIT_MS,
  finalizeKey,
  LEGACY_UNPINNED_QM_PINS,
  prepareWindowBuildRecipe,
  isPinnedQmNodeImage,
  qmNodeImageTag,
  reconcileTicketMetering,
  unbindTrialSlots,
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
      'ARG REG=docker.io',
      'FROM golang:1.27-bookworm AS deps',
      'FROM golang:1.27.4-bookworm',
      'FROM ${PY_BASE}',
      'FROM ${REG}/library/golang:1.27-bookworm',
      'FROM node:24.24.0-bookworm@sha256:short',
      'COPY --from=node:24-bookworm /usr/local/bin/node /usr/local/bin/node',
      'RUN --mount=type=bind,from=node:24-bookworm,source=/usr/local/bin/node,target=/mnt/node ls /mnt/node',
      'RUN --mount=type=bind,from=deps,source=/go/pkg/mod,target=/mnt/mod ls /mnt/mod',
      'COPY --from=deps /go/pkg/mod /go/pkg/mod',
      'COPY --chown=1:1 \\',
      '  --from=node:24-bookworm /usr/local/bin/node /tmp/n',
      'RUN --mount=type=cache,target=/c \\',
      '  # comment inside continuation',
      '  --mount=type=bind,from=python:3.13-bookworm,source=/a,target=/b ls /b',
    ].join('\n');
    expect(findUnpinnedDockerfileRefs(invalid)).toEqual([
      { line: 3, directive: 'FROM', ref: 'golang:1.27-bookworm' }, // pregate-literal: GO_IMAGE=golang:1.27-bookworm intentional floating-tag input under test
      { line: 4, directive: 'FROM', ref: 'golang:1.27.4-bookworm' },
      { line: 5, directive: 'FROM', ref: 'python:3.13-bookworm' }, // pregate-literal: PY_IMAGE=python:3.13-bookworm intentional floating-tag input under test
      { line: 6, directive: 'FROM', ref: 'docker.io/library/golang:1.27-bookworm' },
      { line: 7, directive: 'FROM', ref: 'node:24.24.0-bookworm@sha256:short' },
      { line: 8, directive: 'COPY --from', ref: 'node:24-bookworm' }, // pregate-literal: NODE_IMAGE=node:24-bookworm intentional floating-tag input under test
      { line: 9, directive: 'RUN --mount', ref: 'node:24-bookworm' }, // pregate-literal: NODE_IMAGE=node:24-bookworm intentional floating-tag input under test
      { line: 12, directive: 'COPY --from', ref: 'node:24-bookworm' }, // pregate-literal: NODE_IMAGE=node:24-bookworm intentional floating-tag input under test
      { line: 14, directive: 'RUN --mount', ref: 'python:3.13-bookworm' }, // pregate-literal: PY_IMAGE=python:3.13-bookworm intentional floating-tag input under test
    ]);

    const d = makeTmp('df-pin-');
    const badPath = join(d, 'Dockerfile');
    writeFileSync(badPath, 'FROM golang:1.27-bookworm\n');
    expect(() => assertPinnedDockerfile(badPath)).toThrow('HE-WEEK-005');
    const goodPath = join(d, 'Dockerfile.ok');
    writeFileSync(goodPath, 'FROM golang:1.27.4-bookworm@sha256:' + 'd'.repeat(64) + '\n');
    expect(() => assertPinnedDockerfile(goodPath)).not.toThrow();

    // Global ARG vs stage-local ARG isolation + multi-variable ARG line:
    // a stage-local pinned redeclaration must never mask a floating global ARG on a later FROM.
    const scopedArgDf = [
      'ARG X=1 BASE=golang:1.27-bookworm',
      'FROM golang:1.27.4-bookworm@sha256:' + 'e'.repeat(64) + ' AS s1',
      'ARG BASE=golang:1.27.4-bookworm@sha256:' + 'f'.repeat(64),
      'FROM ${BASE}',
    ].join('\n');
    expect(findUnpinnedDockerfileRefs(scopedArgDf)).toEqual([
      { line: 4, directive: 'FROM', ref: 'golang:1.27-bookworm' }, // pregate-literal: GO_IMAGE=golang:1.27-bookworm intentional floating-tag input under test
    ]);

    // BuildKit backslash-newline continuations concatenate without inserting a space and preserve next-line indentation:
    // split tokens like --mount=type=bind,\ + unindented from= must be joined and caught, while indented continuations
    // without a space before \ stay whitespace-separated.
    const splitContDf = [
      'FROM\\',
      '  golang:1.27-bookworm AS deps',
      'COPY --chown=1:1\\',
      '  --from=node:24-bookworm /usr/local/bin/node /tmp/n',
      'RUN --mount=type=bind,\\',
      'from=node:24-bookworm,source=/a,target=/b ls /b',
      'RUN --mount=type=bind,\\',
      '  # comment inside split mount option',
      'from=python:3.13-bookworm,source=/a,target=/b ls /b',
      'RUN --mount=type=bind,from=node:\\',
      '24-bookworm,source=/a,target=/b ls /b',
    ].join('\n');
    expect(findUnpinnedDockerfileRefs(splitContDf)).toEqual([
      { line: 1, directive: 'FROM', ref: 'golang:1.27-bookworm' }, // pregate-literal: GO_IMAGE=golang:1.27-bookworm intentional floating-tag input under test
      { line: 3, directive: 'COPY --from', ref: 'node:24-bookworm' }, // pregate-literal: NODE_IMAGE=node:24-bookworm intentional floating-tag input under test
      { line: 5, directive: 'RUN --mount', ref: 'node:24-bookworm' }, // pregate-literal: NODE_IMAGE=node:24-bookworm intentional floating-tag input under test
      { line: 7, directive: 'RUN --mount', ref: 'python:3.13-bookworm' }, // pregate-literal: PY_IMAGE=python:3.13-bookworm intentional floating-tag input under test
      { line: 10, directive: 'RUN --mount', ref: 'node:24-bookworm' }, // pregate-literal: NODE_IMAGE=node:24-bookworm intentional floating-tag input under test
    ]);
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
      ['nitro-2026-11-01', 'FROM node:24-bookworm\nRUN --mount=type=bind,from=node:24-bookworm,target=/mnt ls /mnt\nENV COREPACK_ENABLE_NETWORK=0\n'],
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
    expect(rewrite.stdout).toContain('re-verify window F2P/P2P baselines');
    const pyEdge = spawnSync('python3', ['-c', [
      'import importlib.util, json, sys',
      'spec = importlib.util.spec_from_file_location("bt", sys.argv[1])',
      'm = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)',
      'df = "ARG REG=docker.io\\nFROM ${REG}/library/golang:1.27-bookworm AS d\\nRUN --mount=type=bind,from=node:24-bookworm,source=/a,target=/b ls\\nRUN --mount=type=bind,from=d,source=/a,target=/b ls\\nCOPY --chown=1:1 \\\\ \\n  --from=node:24-bookworm /a /b\\nRUN \\\\ \\n  # mid comment\\n  --mount=type=bind,from=python:3.13-bookworm,source=/a,target=/b ls\\n"',
      'print(json.dumps(m.find_unpinned_dockerfile_refs(df)))',
    ].join('\n'), script], { env, encoding: 'utf8' });
    expect(pyEdge.status, pyEdge.stderr).toBe(0);
    expect(JSON.parse(pyEdge.stdout)).toEqual([
      [2, 'FROM', 'docker.io/library/golang:1.27-bookworm'],
      [3, 'RUN --mount', 'node:24-bookworm'], // pregate-literal: NODE_IMAGE=node:24-bookworm intentional floating-tag input under test
      [5, 'COPY --from', 'node:24-bookworm'], // pregate-literal: NODE_IMAGE=node:24-bookworm intentional floating-tag input under test
      [7, 'RUN --mount', 'python:3.13-bookworm'], // pregate-literal: PY_IMAGE=python:3.13-bookworm intentional floating-tag input under test
    ]);
    const missingDir = spawnSync('python3', [script, 'pin-dockerfiles', '--tasks', join(root, 'does-not-exist'), '--check'], { env, encoding: 'utf8' });
    expect(missingDir.status).toBe(1);
    const emptyDir = makeTmp('week-pin-empty-');
    const emptyRes = spawnSync('python3', [script, 'pin-dockerfiles', '--tasks', emptyDir, '--check'], { env, encoding: 'utf8' });
    expect(emptyRes.status).toBe(1);

    // Python global vs stage-local ARG isolation + multi-variable ARG
    const pyScoped = spawnSync('python3', ['-c', [
      'import importlib.util, json, sys',
      'spec = importlib.util.spec_from_file_location("bt", sys.argv[1])',
      'm = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)',
      'df = "ARG X=1 BASE=golang:1.27-bookworm\\nFROM golang:1.27.4-bookworm@sha256:" + "e"*64 + " AS s1\\nARG BASE=golang:1.27.4-bookworm@sha256:" + "f"*64 + "\\nFROM ${BASE}\\n"',
      'print(json.dumps(m.find_unpinned_dockerfile_refs(df)))',
    ].join('\n'), script], { env, encoding: 'utf8' });
    expect(pyScoped.status, pyScoped.stderr).toBe(0);
    expect(JSON.parse(pyScoped.stdout)).toEqual([
      [4, 'FROM', 'golang:1.27-bookworm'], // pregate-literal: GO_IMAGE=golang:1.27-bookworm intentional floating-tag input under test
    ]);

    // Python BuildKit continuation parity: unindented split --mount=...,\ + from= and no-space-before-\ indented lines
    const pySplitCont = spawnSync('python3', ['-c', [
      'import importlib.util, json, sys',
      'spec = importlib.util.spec_from_file_location("bt", sys.argv[1])',
      'm = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)',
      'df = "\\n".join([',
      '  "FROM\\\\",',
      '  "  golang:1.27-bookworm AS deps",',
      '  "COPY --chown=1:1\\\\",',
      '  "  --from=node:24-bookworm /usr/local/bin/node /tmp/n",',
      '  "RUN --mount=type=bind,\\\\",',
      '  "from=node:24-bookworm,source=/a,target=/b ls /b",',
      '  "RUN --mount=type=bind,\\\\",',
      '  "  # comment inside split mount option",',
      '  "from=python:3.13-bookworm,source=/a,target=/b ls /b",',
      '  "RUN --mount=type=bind,from=node:\\\\",',
      '  "24-bookworm,source=/a,target=/b ls /b",',
      '])',
      'print(json.dumps(m.find_unpinned_dockerfile_refs(df)))',
    ].join('\n'), script], { env, encoding: 'utf8' });
    expect(pySplitCont.status, pySplitCont.stderr).toBe(0);
    expect(JSON.parse(pySplitCont.stdout)).toEqual([
      [1, 'FROM', 'golang:1.27-bookworm'], // pregate-literal: GO_IMAGE=golang:1.27-bookworm intentional floating-tag input under test
      [3, 'COPY --from', 'node:24-bookworm'], // pregate-literal: NODE_IMAGE=node:24-bookworm intentional floating-tag input under test
      [5, 'RUN --mount', 'node:24-bookworm'], // pregate-literal: NODE_IMAGE=node:24-bookworm intentional floating-tag input under test
      [7, 'RUN --mount', 'python:3.13-bookworm'], // pregate-literal: PY_IMAGE=python:3.13-bookworm intentional floating-tag input under test
      [10, 'RUN --mount', 'node:24-bookworm'], // pregate-literal: NODE_IMAGE=node:24-bookworm intentional floating-tag input under test
    ]);

    // Atomicity: if one Dockerfile has an unknown unpinned base, pin-dockerfiles exits 1 without modifying sibling files
    const atomicRoot = makeTmp('week-pin-atomic-');
    mkdirSync(join(atomicRoot, 'a-valid/environment'), { recursive: true });
    mkdirSync(join(atomicRoot, 'b-unknown/environment'), { recursive: true });
    const origValid = 'FROM golang:1.27-bookworm\n';
    writeFileSync(join(atomicRoot, 'a-valid/environment/Dockerfile'), origValid);
    writeFileSync(join(atomicRoot, 'b-unknown/environment/Dockerfile'), 'FROM ruby:3.3-bookworm\n');
    const atomicRes = spawnSync('python3', [script, 'pin-dockerfiles', '--tasks', atomicRoot], { env, encoding: 'utf8' });
    expect(atomicRes.status).toBe(1);
    expect(readFileSync(join(atomicRoot, 'a-valid/environment/Dockerfile'), 'utf8')).toBe(origValid);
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

  test('weekHarnessDockerfile and weekQmDockerfile set ENV NODE_OPTIONS=--dns-result-order=ipv4first and enforce QM node_image @sha256 pinning', () => {
    const h = weekHarnessDockerfile('week-window-nitro:abc', { 'claude-code': '2.1.322', codex: '0.172.0', 'gemini-cli': '0.68.0' });
    expect(h).toContain('ENV TZ=UTC\n');
    expect(h).toContain('ENV NODE_OPTIONS=--dns-result-order=ipv4first\n');
    const pinnedNode = 'node:24.24.0-bookworm-slim@sha256:' + '115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8';
    const q = weekQmDockerfile('week-window-nitro:abc', pinnedNode);
    expect(q).toContain('ENV TZ=UTC\n');
    expect(q).toContain('ENV NODE_OPTIONS=--dns-result-order=ipv4first\n');
    expect(qmNodeImageTag(pinnedNode)).toBe('115c0283a426');
    expect(qmNodeImageTag('node:24.22.3-bookworm-slim')).toBe('24.22.3-bookworm-slim');
    expect(() => assertPinnedQmNodeImage(pinnedNode)).not.toThrow();
    expect(() => assertPinnedQmNodeImage('node:24.22.3-bookworm-slim')).toThrow('HE-WEEK-005');
    // Frozen historical pins warn instead of breaking historical QM reproductions; any new Wave 4+ pin fails closed.
    const legacyChk = checkQmNodeImagePin('node:24.22.3-bookworm-slim', WEEK_PIN);
    expect(legacyChk.enforced).toBe(false);
    expect(legacyChk.warning).toContain('frozen historical pin');
    expect(checkQmNodeImagePin('node:24.22.3-bookworm-slim', WEEK_PIN_W3).enforced).toBe(false);
    expect(() => checkQmNodeImagePin('node:24.22.3-bookworm-slim', 'scripts/frontier-harbor/pin-week-eng-2026-12-w4.json')).toThrow('HE-WEEK-005');
    expect(checkQmNodeImagePin(pinnedNode, 'scripts/frontier-harbor/pin-week-eng-2026-12-w4.json')).toEqual({ enforced: true });
  });

  test('loadWeekPlan enforces optional preregistered recipe_sha256 against the window Dockerfile', () => {
    const d = makeTmp('week-recipe-sha-');
    const winDir = join(d, 'win');
    mkdirSync(join(winDir, 'environment'), { recursive: true });
    mkdirSync(join(winDir, 'tests', 'hidden'), { recursive: true });
    mkdirSync(join(winDir, 'tickets'), { recursive: true });
    mkdirSync(join(winDir, 'bundles'), { recursive: true });
    const recipePath = join(winDir, 'environment', 'Dockerfile');
    writeFileSync(recipePath, 'FROM scratch\n');
    writeFileSync(join(winDir, 'tests', 'test.sh'), '#!/bin/bash\n');
    writeFileSync(join(winDir, 'tickets', 't1.md'), 'ticket\n');
    writeFileSync(join(winDir, 'tests', 'hidden', 'h1.py'), '');
    writeFileSync(join(winDir, 'bundles', 'b1.bundle'), '');
    writeFileSync(join(winDir, 'window.json'), JSON.stringify({
      window: 'win', repo: 'repo', url: 'https://example.com/r.git', licence: 'MIT', kind: 'test', workdir: '/work/repo',
      image: { recipe: 'environment/Dockerfile' }, install: 'true',
      tickets: [{ k: 1, ticket_id: 'win-t1', merge_commit: '1'.repeat(40), base_commit: 'f'.repeat(40), instruction_ref: 'tickets/t1.md', hidden_test_files: ['hidden/h1.py'], f2p: ['t::x'], p2p_cmd: 'pytest' }],
    }));
    const trueRecipeSha = createHash('sha256').update(readFileSync(recipePath, 'utf8')).digest('hex');
    const writePlan = (recipeSha: string) => {
      const p = join(d, 'plan.json');
      writeFileSync(p, JSON.stringify({
        schema: WEEK_SCHEMA,
        run_id: 'recipe-sha-check',
        pin: WEEK_PIN_W3,
        windows: [{ id: 'win', dir: winDir, recipe_sha256: recipeSha }],
        runs_per_window: 1,
        cells: [{ id: 'cc-plain', harness: 'claude-code', model: 'anthropic:claude-opus-5-5', arm: 'plain' }],
        lease_usd_per_week_run: 28,
        lease_headroom_usd: 6,
        cap_usd: 50,
        reserve_usd: 5,
        agent_timeout_sec: 300,
        verifier_timeout_sec: 120,
        shards: [{ name: 's1', week_runs: ['cc-plain/win/r1'] }],
      }));
      return p;
    };
    expect(() => loadWeekPlan(writePlan(trueRecipeSha))).not.toThrow();
    expect(() => loadWeekPlan(writePlan('0'.repeat(64)))).toThrow('not the preregistered');
    rmSync(recipePath);
    expect(() => loadWeekPlan(writePlan(trueRecipeSha))).toThrow('HE-WEEK-001');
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

  test('keyed waitForSettled does not strand a concurrent finalize on the same key', async () => {
    const d = makeTmp('proxy-keyed-wait-');
    const ledger = join(d, 'ledger.sqlite');
    const usage = join(d, 'usage.ndjson');
    let releaseSlow!: () => void;
    const up = fakeServer(async (_req, body: any) => {
      await new Promise<void>((r) => { releaseSlow = r; });
      return Response.json({ id: 'm1', type: 'message', role: 'assistant', content: [{ type: 'text', text: 'ok' }], model: body.model, stop_reason: 'end_turn', usage: { input_tokens: 50, output_tokens: 10 } });
    });
    const lease = BudgetRun.openLease({ runId: 'keyed-wait', leaseUsd: 5.00, ledgerPath: ledger, maxOutputTokens: 128_000 });
    const proxy = new MeteringProxy({
      upstream: { anthropic: up.url },
      controlToken: 'ctrl-tok',
      policy: { lease, env: { ANTHROPIC_API_KEY: 'sk-ant' }, maxOutputTokens: 128_000, reservationWaitMs: 0, usageLog: usage },
    });
    proxy.start();
    proxy.bind('s1', 'k1', 'tok-1');
    try {
      const reqPromise = fetch(`http://127.0.0.1:${proxy.port}/s1/anthropic/v1/messages`, {
        method: 'POST',
        headers: { 'x-api-key': 'tok-1', 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'claude-opus-5-5', max_tokens: 128_000, messages: [{ role: 'user', content: 'hi' }] }),
      });
      while (!releaseSlow) await Bun.sleep(10);
      // Register a keyed waitForSettled BEFORE finalize('k1', ...) on the same key.
      const waitPromise = proxy.waitForSettled(5_000, 'k1');
      const finStarted = performance.now();
      const finPromise = proxy.finalize('k1', 4_000);
      setTimeout(() => releaseSlow(), 80);
      const [w, fin, res] = await Promise.all([waitPromise, finPromise, reqPromise]);
      const finElapsed = performance.now() - finStarted;
      expect(res.status).toBe(200);
      expect(w.settled).toBe(true);
      expect(w.inflight).toBe(0);
      expect(fin.requests).toBe(1);
      expect(fin.undrained ?? 0).toBe(0);
      // gstack-timing-ok: proves concurrent finalize wakes on settled() instead of waiting its 4000ms timeout
      expect(finElapsed).toBeLessThan(2_000);
    } finally {
      releaseSlow?.();
      proxy.stop();
      up.stop();
    }
  });

  test('waitForSettled reports settled: false when SQLite holds an open reservation even with zero active handlers', async () => {
    const d = makeTmp('proxy-resumed-open-');
    const ledger = join(d, 'ledger.sqlite');
    const usage = join(d, 'usage.ndjson');
    const lease1 = BudgetRun.openLease({ runId: 'resumed-open', leaseUsd: 5.00, ledgerPath: ledger, maxOutputTokens: 128_000 });
    // Leave one durable reservation open in SQLite (as if an earlier proxy crashed or settlement failed).
    const openEntryId = lease1.reserve(2.75, 'anthropic:claude-opus-5-5 /v1/messages [ticket-1]');
    expect(openEntryId.length).toBeGreaterThan(0);
    // Start a fresh proxy on the same resumed lease: 0 active in-memory handlers, but SQLite still holds the open entry.
    const lease2 = BudgetRun.openLease({ runId: 'resumed-open', leaseUsd: 5.00, ledgerPath: ledger, maxOutputTokens: 128_000 });
    const proxy = new MeteringProxy({
      upstream: { anthropic: 'http://127.0.0.1:1' },
      policy: { lease: lease2, env: { ANTHROPIC_API_KEY: 'sk-ant' }, maxOutputTokens: 128_000, reservationWaitMs: 0, usageLog: usage },
    });
    proxy.start();
    try {
      const leaseWide = await proxy.waitForSettled(0);
      expect(leaseWide.inflight).toBe(0);
      expect(leaseWide.settled).toBe(false);
      expect(leaseWide.inflight_reserved_usd).toBeGreaterThan(2.5);
      const keyedOpen = await proxy.waitForSettled(0, 'ticket-1');
      expect(keyedOpen.inflight).toBe(0);
      expect(keyedOpen.settled).toBe(false);
      const keyedClean = await proxy.waitForSettled(0, 'ticket-2');
      expect(keyedClean.inflight).toBe(0);
      expect(keyedClean.settled).toBe(true);
      expect(keyedClean.open_entries).toBe(0);
    } finally {
      proxy.stop();
    }

    // $0 open reservation must ALSO report settled: false on both lease-wide and keyed checks (actual_usd IS NULL count).
    const dZero = makeTmp('proxy-zero-open-');
    const ledgerZero = join(dZero, 'ledger.sqlite');
    const leaseZero = BudgetRun.openLease({ runId: 'zero-open', leaseUsd: 5.00, ledgerPath: ledgerZero, maxOutputTokens: 128_000 });
    leaseZero.reserve(0, 'anthropic:claude-opus-5-5 /v1/messages [ticket-z]');
    const proxyZero = new MeteringProxy({
      upstream: { anthropic: 'http://127.0.0.1:1' },
      policy: { lease: leaseZero, env: { ANTHROPIC_API_KEY: 'sk-ant' }, maxOutputTokens: 128_000, reservationWaitMs: 0, usageLog: join(dZero, 'u.ndjson') },
    });
    proxyZero.start();
    try {
      const lw = await proxyZero.waitForSettled(0);
      expect(lw.inflight).toBe(0);
      expect(lw.open_entries).toBe(1);
      expect(lw.settled).toBe(false);
      const kw = await proxyZero.waitForSettled(0, 'ticket-z');
      expect(kw.inflight).toBe(0);
      expect(kw.open_entries).toBe(1);
      expect(kw.settled).toBe(false);
      // Removing the ledger file makes accounting unverified -> fail closed (settled: false, open_entries: null).
      rmSync(ledgerZero, { force: true });
      const missing = await proxyZero.waitForSettled(0);
      expect(missing.settled).toBe(false);
      expect(missing.open_entries).toBeNull();
    } finally {
      proxyZero.stop();
    }
  });

  test('in-process proxy without a backing lease policy fails closed on waitForSettled', async () => {
    const proxy = new MeteringProxy();
    proxy.start();
    try {
      const w = await proxy.waitForSettled(0);
      expect(w.inflight).toBe(0);
      expect(w.open_entries).toBeNull();
      expect(w.settled).toBe(false);
    } finally {
      proxy.stop();
    }
  });

  test('unbindTrialSlots blocks late post-timeout requests while already-accepted in-flight requests still settle', async () => {
    const d = makeTmp('proxy-unbind-drain-');
    const ledger = join(d, 'ledger.sqlite');
    const usage = join(d, 'usage.ndjson');
    let releaseSlow!: () => void;
    let upstreamCalls = 0;
    const up = fakeServer(async (_req, body: any) => {
      upstreamCalls++;
      await new Promise<void>((r) => { releaseSlow = r; });
      return Response.json({ id: 'm1', type: 'message', role: 'assistant', content: [{ type: 'text', text: 'ok' }], model: body.model, stop_reason: 'end_turn', usage: { input_tokens: 40, output_tokens: 10 } });
    });
    const lease = BudgetRun.openLease({ runId: 'unbind-drain', leaseUsd: 5.00, ledgerPath: ledger, maxOutputTokens: 128_000 });
    const proxy = new MeteringProxy({
      upstream: { anthropic: up.url },
      controlToken: 'ctrl-tok',
      policy: { lease, env: { ANTHROPIC_API_KEY: 'sk-ant' }, maxOutputTokens: 128_000, reservationWaitMs: 0, usageLog: usage },
    });
    proxy.start();
    proxy.bind('trial-1', 'trial-1', 'tok-1');
    try {
      const inflightReq = fetch(`http://127.0.0.1:${proxy.port}/trial-1/anthropic/v1/messages`, {
        method: 'POST',
        headers: { 'x-api-key': 'tok-1', 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'claude-opus-5-5', max_tokens: 128_000, messages: [{ role: 'user', content: 'slow' }] }),
      });
      while (!releaseSlow) await Bun.sleep(10);

      // Unbind the finished trial slot BEFORE draining.
      const unbound = await unbindTrialSlots({ proxyUrl: `http://127.0.0.1:${proxy.port}`, token: 'ctrl-tok' }, 'trial-1');
      expect(unbound).toEqual({ ok: true, error: null });
      // A revocation the proxy refuses (wrong control token) or cannot receive is reported, never assumed.
      const refused = await unbindTrialSlots({ proxyUrl: `http://127.0.0.1:${proxy.port}`, token: 'wrong-tok' }, 'trial-1');
      expect(refused.ok).toBe(false);
      expect(refused.error).toContain('proxy unbind trial-1 returned HTTP');
      const gone = await unbindTrialSlots({ brokerUrl: 'http://127.0.0.1:1', proxyUrl: 'http://127.0.0.1:1', token: 'ctrl-tok' }, 'trial-1');
      expect(gone.ok).toBe(false);
      expect(gone.error).toContain('broker unbind-all failed');

      // Any late request from a winding-down container after unbind must be refused (403), never forwarded or charged.
      const lateReq = await fetch(`http://127.0.0.1:${proxy.port}/trial-1/anthropic/v1/messages`, {
        method: 'POST',
        headers: { 'x-api-key': 'tok-1', 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'claude-opus-5-5', max_tokens: 128_000, messages: [{ role: 'user', content: 'late' }] }),
      });
      expect(lateReq.status).toBe(403);
      expect(upstreamCalls).toBe(1);

      // Already-accepted in-flight request drains cleanly through waitForProxySettlement and settles.
      setTimeout(() => releaseSlow(), 60);
      const settled = await waitForProxySettlement({ proxyUrl: `http://127.0.0.1:${proxy.port}`, token: 'ctrl-tok' }, { timeoutMs: 5_000 });
      const firstRes = await inflightReq;
      expect(firstRes.status).toBe(200);
      expect(settled.ok).toBe(true);
      expect(settled.settled).toBe(true);
      expect(settled.open_entries).toBe(0);
    } finally {
      releaseSlow?.();
      proxy.stop();
      up.stop();
    }
  });

  test('chained ARG defaults, blank-line continuations, single-buffer recipe_sha256, and hardcoded legacy QM exemption', () => {
    // 1. Multi-hop chained ARG defaults and blank-line continuations are caught in both TS and Python.
    const chainedDf = [
      'ARG TAG=1.27-bookworm',
      'ARG A=golang:${TAG}',
      'ARG B=$A',
      'ARG EXT',
      'ARG EXT_CHAIN=$EXT',
      'ARG CYC_A=$CYC_B',
      'ARG CYC_B=$CYC_A',
      'FROM $B',
      'RUN \\',
      '',
      '  --mount=type=bind,from=node:24-bookworm,source=/usr/local/bin/node,target=/mnt/node ls /mnt/node', // pregate-literal: NODE_IMAGE=node:24-bookworm intentional floating-tag input under test
    ].join('\n') + '\n';
    const v = findUnpinnedDockerfileRefs(chainedDf);
    expect(v.map((x) => [x.directive, x.ref])).toEqual([
      ['FROM', 'golang:1.27-bookworm'], // pregate-literal: GO_IMAGE=golang:1.27-bookworm intentional floating-tag input under test
      ['RUN --mount', 'node:24-bookworm'], // pregate-literal: NODE_IMAGE=node:24-bookworm intentional floating-tag input under test
    ]);
    // Pure external ARG chain (no default) remains allowed.
    expect(findUnpinnedDockerfileRefs('ARG EXT\nARG EXT_CHAIN=$EXT\nFROM $EXT_CHAIN\n')).toEqual([]);

    const pyDir = makeTmp('py-chained-');
    mkdirSync(join(pyDir, 'w1', 'environment'), { recursive: true });
    writeFileSync(join(pyDir, 'w1', 'environment', 'Dockerfile'), chainedDf);
    const pyChk = spawnSync('python3', [join(REPO, 'scripts/week-eng/build-tasks.py'), 'pin-dockerfiles', '--tasks', pyDir, '--check'], {
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: tmpdir() },
      encoding: 'utf8',
    });
    expect(pyChk.status).not.toBe(0);
    expect(pyChk.stderr).toContain('unpinned FROM golang:1.27-bookworm'); // pregate-literal: GO_IMAGE=golang:1.27-bookworm intentional floating-tag input under test
    expect(pyChk.stderr).toContain('unpinned RUN --mount node:24-bookworm'); // pregate-literal: NODE_IMAGE=node:24-bookworm intentional floating-tag input under test

    // 2. Single-buffer prepareWindowBuildRecipe checks exact raw bytes against recipe_sha256 and pinning.
    const pinnedContent = 'FROM golang:1.27.4-bookworm@sha256:ce59b414be0b8e5a7f6c9a57bc66c5dc54f125cf95e3a6e6ee23eb79ff7e92dd\n';
    const bufDir = makeTmp('recipe-buf-');
    const dfPath = join(bufDir, 'Dockerfile');
    writeFileSync(dfPath, pinnedContent);
    const expectedSha = createHash('sha256').update(Buffer.from(pinnedContent)).digest('hex');
    const prep = prepareWindowBuildRecipe(dfPath, expectedSha);
    expect(prep.sha256).toBe(expectedSha);
    expect(new TextDecoder().decode(prep.bytes)).toBe(pinnedContent);
    expect(() => prepareWindowBuildRecipe(dfPath, '0'.repeat(64))).toThrow('HE-WEEK-005');

    // 3. LEGACY_UNPINNED_QM_PINS holds ONLY the two frozen historical Wave 1-3 pins (never Wave 4+).
    expect([...LEGACY_UNPINNED_QM_PINS].sort()).toEqual([WEEK_PIN, WEEK_PIN_W3].sort());
    expect(() => checkQmNodeImagePin('node:24.22.3-bookworm-slim', 'scripts/frontier-harbor/pin-week-eng-2026-12-w4.json')).toThrow('HE-WEEK-005');
  });

  test('unverified settlement or revocation forces per-key ledger reconciliation instead of a clean $0 meter', () => {
    const cls = { status: 'scored', stop_code: null } as any;
    const fin = { finalized: true, usd: 0, requests: 0, unpriced: 0, undrained: 0, meteringErrors: 0 };
    const orphan = { usd: 2.75, requests: 1 };
    const clean = reconcileTicketMetering({ cls, logUsage: null, fin, ledger: orphan });
    expect(clean.usage!.usd).toBe(0);
    expect(clean.meteringError).toBeNull();
    const held = reconcileTicketMetering({ cls, logUsage: null, fin, ledger: orphan, settleNote: 'pre-finalize settlement not verified (0 in flight, 1 open ledger entries)' });
    expect(held.usage!.usd).toBe(2.75);
    expect(held.usage!.requests).toBe(1);
    expect(held.meteringError).toContain('pre-finalize settlement not verified');
    expect(held.cls).toEqual(cls);
    const unread = reconcileTicketMetering({ cls, logUsage: null, fin, ledger: null, ledgerError: 'SQLITE_BUSY', settleNote: 'slot revocation not confirmed: proxy unbind t1 returned HTTP 503' });
    expect(unread.meteringError).toContain('slot revocation not confirmed');
    expect(unread.meteringError).toContain('the ledger was not read for this key (SQLITE_BUSY)');
  });

  test('QM node_image must be one @sha256 reference; harness-eval/, stage, ARG and empty values never pass', () => {
    const digest = '@sha256:' + 'a'.repeat(64);
    for (const ok of ['node:24.24.0-bookworm-slim' + digest, 'mirror.gcr.io:443/library/node:24' + digest, 'node' + digest]) {
      expect(isPinnedQmNodeImage(ok)).toBe(true);
      expect(() => assertPinnedQmNodeImage(ok)).not.toThrow();
    }
    for (const bad of ['', ' node' + digest, 'node' + digest + ' --chown=0:0', '0', '$NODE_IMAGE', '${NODE_IMAGE}', 'harness-eval/node:latest', 'harness-eval/node' + digest, 'node:24-bookworm']) { // pregate-literal: NODE_IMAGE=node:24-bookworm intentional floating-tag input under test
      expect(isPinnedQmNodeImage(bad)).toBe(false);
      expect(() => assertPinnedQmNodeImage(bad)).toThrow('HE-WEEK-005');
      expect(() => checkQmNodeImagePin(bad, 'scripts/frontier-harbor/pin-week-eng-2026-12-w4.json')).toThrow('HE-WEEK-005');
    }
    expect(checkQmNodeImagePin('harness-eval/node:latest', WEEK_PIN)).toMatchObject({ enforced: false });
  });

  test('a non-backslash escape directive is refused, and pin-dockerfiles rewrites only image operands', () => {
    const escDf = '# escape=`\nFROM scratch\nCOPY `\n  --from=python:3.13-bookworm /a /b\n'; // pregate-literal: PY_IMAGE=python:3.13-bookworm intentional floating-tag input under test
    expect(findUnpinnedDockerfileRefs(escDf).map((v) => v.directive)).toContain('# escape');
    expect(findUnpinnedDockerfileRefs('# escape=\\\nFROM scratch\n')).toEqual([]);

    const d = makeTmp('py-scoped-');
    mkdirSync(join(d, 'esc', 'environment'), { recursive: true });
    writeFileSync(join(d, 'esc', 'environment', 'Dockerfile'), escDf);
    const escChk = spawnSync('python3', [join(REPO, 'scripts/week-eng/build-tasks.py'), 'pin-dockerfiles', '--tasks', d, '--check'], { env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: tmpdir() }, encoding: 'utf8' });
    expect(escChk.status).not.toBe(0);
    expect(escChk.stderr).toContain('# escape');
    rmSync(join(d, 'esc'), { recursive: true, force: true });

    mkdirSync(join(d, 'w1', 'environment'), { recursive: true });
    const df = join(d, 'w1', 'environment', 'Dockerfile');
    writeFileSync(df, [
      'FROM golang:1.27-bookworm', // pregate-literal: GO_IMAGE=golang:1.27-bookworm intentional floating-tag input under test
      'COPY --from=node:24-bookworm /usr/local/bin/node /usr/local/bin/node', // pregate-literal: NODE_IMAGE=node:24-bookworm intentional floating-tag input under test
      'RUN echo node:24-bookworm > /opt/expected-tag', // pregate-literal: NODE_IMAGE=node:24-bookworm intentional floating-tag input under test
      'RUN printf "%s\\n" --from=node:24-bookworm > /opt/expected-arg', // pregate-literal: NODE_IMAGE=node:24-bookworm intentional floating-tag input under test
      '',
    ].join('\n'));
    const run = spawnSync('python3', [join(REPO, 'scripts/week-eng/build-tasks.py'), 'pin-dockerfiles', '--tasks', d], { env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: tmpdir() }, encoding: 'utf8' });
    expect(run.status, run.stderr).toBe(0);
    const lines = readFileSync(df, 'utf8').split('\n');
    expect(lines[0]).toMatch(/^FROM golang:1\.27\.4-bookworm@sha256:[0-9a-f]{64}$/);
    expect(lines[1]).toMatch(/^COPY --from=node:24\.24\.0-bookworm@sha256:[0-9a-f]{64} /);
    expect(lines[2]).toBe('RUN echo node:24-bookworm > /opt/expected-tag'); // pregate-literal: NODE_IMAGE=node:24-bookworm intentional floating-tag input under test
    expect(lines[3]).toBe('RUN printf "%s\\n" --from=node:24-bookworm > /opt/expected-arg'); // pregate-literal: NODE_IMAGE=node:24-bookworm intentional floating-tag input under test
  });

  test('revocation is confirmed only by the proxy for the slot, and the broker reports a proxy that refuses an unbind', async () => {
    const d = makeTmp('unbind-confirm-');
    const proxy = new MeteringProxy({ controlToken: 'real-tok' });
    proxy.start();
    proxy.bind('trial-1', 'trial-1', 'slot-tok');
    const okBroker = fakeServer(() => Response.json({ unbound: 1 }));
    const log = join(d, 'binds.jsonl');
    writeFileSync(log, JSON.stringify({ at: 'x', trial: 'trial-1', cell: null, attempt: null, harness: 'codex', model: 'anthropic:claude-opus-5-5', models: ['anthropic:claude-opus-5-5'] }) + '\n');
    const broker = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: createBroker({ proxy: `http://127.0.0.1:${proxy.port}`, gateway: `http://127.0.0.1:${proxy.port}`, models: ['anthropic:claude-opus-5-5'], log, controlToken: 'wrong-tok' }) });
    try {
      const masked = await unbindTrialSlots({ brokerUrl: okBroker.url, proxyUrl: `http://127.0.0.1:${proxy.port}`, token: 'wrong-tok' }, 'trial-1');
      expect(masked.ok).toBe(false);
      expect(masked.error).toContain('proxy unbind trial-1 returned HTTP 403');
      const all = await fetch(`http://127.0.0.1:${broker.port}/unbind-all`, { method: 'POST' });
      expect(all.status).toBe(502);
      expect(((await all.json()) as { error: string }).error).toContain('trial-1');
      const confirmed = await unbindTrialSlots({ brokerUrl: `http://127.0.0.1:${broker.port}`, proxyUrl: `http://127.0.0.1:${proxy.port}`, token: 'real-tok' }, 'trial-1');
      expect(confirmed.ok).toBe(true);
    } finally {
      broker.stop(true);
      okBroker.stop();
      proxy.stop();
    }
  });

  test('window recipes get no harness-eval/ exemption, and a supplied recipe_sha256 must be 64 hex', () => {
    const local = 'FROM harness-eval/claude-code:dev\n';
    expect(findUnpinnedDockerfileRefs(local)).toEqual([]);
    expect(findUnpinnedDockerfileRefs(local, { allowLocalImages: false }).map((v) => v.ref)).toEqual(['harness-eval/claude-code:dev']);
    const d = makeTmp('window-local-');
    const df = join(d, 'Dockerfile');
    writeFileSync(df, local);
    expect(() => prepareWindowBuildRecipe(df)).toThrow('HE-WEEK-005');
    mkdirSync(join(d, 'w1', 'environment'), { recursive: true });
    writeFileSync(join(d, 'w1', 'environment', 'Dockerfile'), 'FROM scratch\nCOPY --from=harness-eval/node:24 /a /b\n');
    const chk = spawnSync('python3', [join(REPO, 'scripts/week-eng/build-tasks.py'), 'pin-dockerfiles', '--tasks', d, '--check'], { env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: tmpdir() }, encoding: 'utf8' });
    expect(chk.status).not.toBe(0);
    expect(chk.stderr).toContain('unpinned COPY --from harness-eval/node:24');

    const pinned = join(d, 'Pinned.Dockerfile');
    writeFileSync(pinned, 'FROM scratch\n');
    for (const bad of ['', 'abc', 'A'.repeat(64)]) expect(() => prepareWindowBuildRecipe(pinned, bad)).toThrow('not 64 lowercase hex');
    expect(prepareWindowBuildRecipe(pinned).sha256).toHaveLength(64);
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
