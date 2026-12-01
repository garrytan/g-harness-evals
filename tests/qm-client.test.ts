// Value: protects=every TypeScript QM turn caller routes through harnesses/qm/client.ts postQmTurn with a mandatory
// origin ({ kind: 'human', messageTs } or { kind: 'direct' }), harnesses/qm/adapter.sh run mode sends a human origin
// by default, and no copy-pasted driver can silently post raw '/v1/turns' in direct mode; fails_when=a caller posts raw
// '/v1/turns' outside harnesses/qm/client.ts (or the two Node container bridges), postQmTurn accepts an omitted/invalid
// origin, HMAC signatures disagree with QM core, or adapter.sh run mode omits origin; why_new=six drivers omitted origin
// and silently ran QM in direct mode; seam=loopback fake QM core on 127.0.0.1 and git ls-files source check; no_claim=
// live QM core runtime.

import { afterAll, describe, expect, test } from 'bun:test';
import { createHmac } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  QM_TURNS_PATH,
  buildQmTurnPayload,
  directOrigin,
  humanOrigin,
  postQmTurn,
  postQmTurnWithApprovals,
  signQmRequest,
  type QmTurnOrigin,
} from '../harnesses/qm/client.ts';
import { qmClient } from '../harnesses/qm/gstack/qm-stack.ts';

const ROOT = resolve(import.meta.dir, '..');
const SECRET = 'placeholder-qm-client-secret';
const tmp = mkdtempSync(join(tmpdir(), 'he-qm-client-'));
const servers: Array<{ stop: (force?: boolean) => void }> = [];
afterAll(() => {
  for (const s of servers) s.stop(true);
  rmSync(tmp, { recursive: true, force: true });
});

function fakeQmCore(responses: Array<Record<string, unknown>> = [{ status: 'ok', reply: 'done' }]) {
  const seen: Array<{ method: string; path: string; body: Record<string, unknown>; admin: string | null; sigOk: boolean }> = [];
  let idx = 0;
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const raw = await req.text();
      const ts = Number(req.headers.get('x-timestamp') ?? '0');
      const expected = signQmRequest(SECRET, req.method, url.pathname, raw, ts).signature;
      const sigOk = req.headers.get('x-signature') === expected;
      seen.push({
        method: req.method,
        path: url.pathname,
        body: raw ? (JSON.parse(raw) as Record<string, unknown>) : {},
        admin: req.headers.get('x-admin-actor'),
        sigOk,
      });
      if (!sigOk) return Response.json({ error: 'bad_signature' }, { status: 401 });
      const body = responses[Math.min(idx++, responses.length - 1)]!;
      return Response.json(body);
    },
  });
  servers.push(server);
  return { url: `http://127.0.0.1:${server.port}`, seen };
}

describe('harnesses/qm/client.ts postQmTurn', () => {
  test('requires an explicit valid origin at runtime and formats human vs direct payloads', () => {
    const human = buildQmTurnPayload({
      actor: { externalId: 'U1', displayName: 'Dana Okafor' },
      conversation: { kind: 'dm', threadRef: 'dm:U1:1' },
      origin: humanOrigin('1772470800.000100'),
      text: 'hello',
    });
    expect(human).toEqual({
      surface: 'harness-eval',
      actor: { externalId: 'U1', displayName: 'Dana Okafor' },
      conversation: { kind: 'dm', threadRef: 'dm:U1:1' },
      origin: { kind: 'human', messageTs: '1772470800.000100' },
      text: 'hello',
    });

    const direct = buildQmTurnPayload({
      actor: { externalId: 'U1' },
      conversation: { kind: 'dm', threadRef: 'dm:U1:2' },
      origin: directOrigin(),
      text: 'timer tick',
    });
    expect(direct).toEqual({
      surface: 'harness-eval',
      actor: { externalId: 'U1' },
      conversation: { kind: 'dm', threadRef: 'dm:U1:2' },
      text: 'timer tick',
    });
    expect('origin' in direct).toBe(false);

    expect(() =>
      buildQmTurnPayload({
        actor: { externalId: 'U1' },
        conversation: { kind: 'dm', threadRef: 'dm:U1' },
        origin: undefined as unknown as QmTurnOrigin,
        text: 'bad',
      }),
    ).toThrow(/explicit origin/);

    expect(() => humanOrigin('')).toThrow(/messageTs/);
    expect(() =>
      buildQmTurnPayload({
        actor: { externalId: 'U1' },
        conversation: { kind: 'dm', threadRef: 'dm:U1' },
        origin: { kind: 'human', messageTs: '   ' },
        text: 'bad',
      }),
    ).toThrow(/messageTs/);
  });

  test('signs requests with CORE_SIGNING_SECRET over direct HTTP and via qmClient call adapter', async () => {
    const core = fakeQmCore();
    const directRes = await postQmTurn({
      url: core.url,
      secret: SECRET,
      actor: { externalId: 'U1', displayName: 'Dana Okafor' },
      conversation: { kind: 'dm', threadRef: 'dm:U1:direct-http' },
      origin: humanOrigin('1772470800.123456'),
      text: 'via direct http',
    });
    expect(directRes.http).toBe(200);
    expect(core.seen[0]!.sigOk).toBe(true);
    expect(core.seen[0]!.admin).toBeNull();
    expect(core.seen[0]!.path).toBe(QM_TURNS_PATH);
    expect(core.seen[0]!.body.origin).toEqual({ kind: 'human', messageTs: '1772470800.123456' });

    const call = qmClient(core.url, SECRET);
    const viaCall = await postQmTurn({
      call,
      actor: { externalId: 'U1' },
      conversation: { kind: 'dm', threadRef: 'dm:U1:via-call' },
      origin: humanOrigin('1772470801.654321'),
      text: 'via qmClient',
    });
    expect(viaCall.http).toBe(200);
    expect(core.seen[1]!.sigOk).toBe(true);
    expect(core.seen[1]!.admin).toBeNull();
    expect(core.seen[1]!.body.origin).toEqual({ kind: 'human', messageTs: '1772470801.654321' });
  });

  test('postQmTurnWithApprovals preserves the human origin across approval rounds', async () => {
    const core = fakeQmCore([
      { status: 'pending_approval', pendingApproval: { requestId: 'req-1', command: 'git status' } },
      { status: 'ok', reply: 'approved and finished' },
    ]);
    const origin = humanOrigin('1772470802.000001');
    const out = await postQmTurnWithApprovals({
      turn: {
        url: core.url,
        secret: SECRET,
        actor: { externalId: 'U1' },
        conversation: { kind: 'dm', threadRef: 'dm:U1:approve' },
        origin,
        text: 'run status',
      },
      nextApproval: (body, answered) => {
        const pending = (body as { pendingApproval?: { requestId: string; command: string } } | null)?.pendingApproval;
        if (!pending || answered.has(pending.requestId)) return null;
        return { requestId: pending.requestId, command: pending.command };
      },
    });
    expect(out.approvalStop).toBeNull();
    expect(out.approvals).toHaveLength(1);
    expect(out.last.http).toBe(200);
    expect(core.seen).toHaveLength(2);
    expect(core.seen[0]!.body.origin).toEqual(origin);
    expect(core.seen[1]!.body.origin).toEqual(origin);
    expect(core.seen[1]!.body.approval).toEqual({ requestId: 'req-1', approved: true, scope: 'once' });
  });

  test('adapter.sh run mode posts origin human with messageTs to QM core', async () => {
    const nodeCheck = spawnSync('node', ['--version']);
    if (nodeCheck.status !== 0) return;

    const core = fakeQmCore();
    const adapter = readFileSync(join(ROOT, 'harnesses', 'qm', 'adapter.sh'), 'utf8');
    const qmApi = join(ROOT, 'harnesses', 'qm', 'qm-api.mjs');
    const match = adapter.match(/node -e '[^']*' \\\n\s*"\$HE_LOG_DIR\/qm-run-job\.json" "\$QM_ACTOR_ID" "\$HE_TRIAL_ID" "\$text_file"/);
    expect(match).not.toBeNull();

    const dir = join(tmp, 'run-mode');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'prompt.md'), 'Fix the failing test');
    const script = join(dir, 'run-job.sh');
    writeFileSync(
      script,
      `set -euo pipefail\n${match![0]}\nnode ${JSON.stringify(qmApi)} turn "$QM_CORE_URL" "$QM_SIGNING_SECRET" "$HE_LOG_DIR/qm-run-job.json" 30\n`,
    );
    const proc = Bun.spawn(
      [
        'env',
        '-i',
        'PATH=' + (process.env.PATH ?? '/usr/bin:/bin'),
        'HE_LOG_DIR=' + dir,
        'QM_ACTOR_ID=U1',
        'HE_TRIAL_ID=trial-run-1',
        'text_file=' + join(dir, 'prompt.md'),
        'QM_CORE_URL=' + core.url,
        'QM_SIGNING_SECRET=' + SECRET,
        'bash',
        script,
      ],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    const exit = await proc.exited;
    const stderr = await new Response(proc.stderr).text();
    expect(exit, stderr).toBe(0);
    expect(core.seen).toHaveLength(1);
    expect(core.seen[0]!.sigOk).toBe(true);
    expect(core.seen[0]!.body.origin).toMatchObject({ kind: 'human' });
    expect((core.seen[0]!.body.origin as { messageTs: string }).messageTs).toMatch(/^\d{10}\.\d{6}$/);
  });

  test('postQmTurnWithApprovals handles { stop } and http === 0 transport failure cleanly', async () => {
    const core = fakeQmCore([
      { status: 'pending_approval', pendingApproval: { requestId: 'req-cap', command: 'echo test' } },
    ]);
    const stopped = await postQmTurnWithApprovals({
      turn: {
        url: core.url,
        secret: SECRET,
        actor: { externalId: 'U1' },
        conversation: { kind: 'dm', threadRef: 'dm:U1:stop' },
        origin: humanOrigin('1733000001.000000'),
        text: 'run command',
      },
      nextApproval: () => ({ stop: 'approval cap reached' }),
    });
    expect(stopped.approvalStop).toBe('approval cap reached');
    expect(stopped.approvals).toEqual([]);
    expect(core.seen).toHaveLength(1);

    let nextCalled = false;
    const failed = await postQmTurnWithApprovals({
      turn: {
        call: async (method, path) => ({ method, path, http: 0, ms: 12, body: null, error: 'connection refused' }),
        actor: { externalId: 'U1' },
        conversation: { kind: 'dm', threadRef: 'dm:U1:err' },
        origin: humanOrigin('1733000002.000000'),
        text: 'hello',
      },
      nextApproval: () => {
        nextCalled = true;
        return null;
      },
    });
    expect(failed.last.http).toBe(0);
    expect(failed.approvalStop).toBeNull();
    expect(failed.approvals).toEqual([]);
    expect(nextCalled).toBe(false);
  });

  test('bans raw /v1/turns endpoint strings in TypeScript files outside harnesses/qm/client.ts', () => {
    const tracked = spawnSync('git', ['-C', ROOT, 'ls-files', 'harnesses', 'scripts', 'runner'], { encoding: 'utf8' })
      .stdout.split('\n')
      .filter(Boolean);

    const allowedTs = new Set(['harnesses/qm/client.ts']);
    const allowedMjs = new Set(['harnesses/qm/qm-api.mjs', 'scripts/frontier-harbor/qm-call.mjs']);
    const offenders: string[] = [];

    for (const rel of tracked) {
      if (!rel.endsWith('.ts') && !rel.endsWith('.mjs')) continue;
      if (allowedTs.has(rel)) continue;
      const text = readFileSync(join(ROOT, rel), 'utf8');
      const codeLines = text.split('\n').filter((l) => {
        const t = l.trim();
        return !t.startsWith('//') && !t.startsWith('*');
      });
      for (const line of codeLines) {
        if (/['"`]\/v1\/turns['"`]/.test(line)) {
          if (allowedMjs.has(rel)) continue;
          offenders.push(`${rel}: ${line.trim()}`);
        }
      }
    }
    expect(offenders).toEqual([]);

    // Confirm qm-api.mjs rejects unknown origin.kind cleanly with exit 2.
    const nodeCheck = spawnSync('node', ['--version']);
    if (nodeCheck.status === 0) {
      const badDir = join(tmp, 'bad-origin');
      mkdirSync(badDir, { recursive: true });
      const badText = join(badDir, 't.txt');
      const badJob = join(badDir, 'job.json');
      writeFileSync(badText, 'hello');
      writeFileSync(badJob, JSON.stringify({ actor: { externalId: 'U1' }, conversation: { kind: 'dm', threadRef: 'dm:U1' }, origin: { kind: 'bogus' }, text_file: badText }));
      const bad = spawnSync('node', [join(ROOT, 'harnesses', 'qm', 'qm-api.mjs'), 'turn', 'http://127.0.0.1:1', SECRET, badJob, '5'], { encoding: 'utf8' });
      expect(bad.status).toBe(2);
      expect(bad.stderr).toContain('origin must be');
    }

    // Confirm both container-side Node bridges still explicitly handle origin.
    for (const mjs of allowedMjs) {
      const body = readFileSync(join(ROOT, mjs), 'utf8');
      expect(body, mjs).toContain('origin');
      expect(body, mjs).toContain('messageTs');
    }
  });
});
