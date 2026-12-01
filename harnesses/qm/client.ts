/**
 * Typed QM turn client for harness-evals.
 *
 * Every turn sent to QM core's POST /v1/turns must declare an explicit origin:
 * either a live human message ({ kind: 'human', messageTs }) or an explicit
 * automated turn ({ kind: 'direct' }). QM gates cross-scope memory sharing,
 * screening, approvals, and per-turn skill notes on origin, and defaults an
 * omitted origin to direct. Requiring origin here prevents eval drivers from
 * silently testing QM in direct mode.
 */
import { createHmac } from 'node:crypto';
import type { Call, QmCall } from './gstack/qm-stack.ts';

export const QM_TURNS_PATH = '/v1/turns';
export const DEFAULT_QM_SURFACE = 'harness-eval';

export type QmTurnOrigin =
  | { kind: 'human'; messageTs: string }
  | { kind: 'direct' };

export interface QmTurnActor {
  externalId: string;
  displayName?: string;
}

export interface QmTurnConversation {
  kind: 'dm' | 'channel';
  threadRef: string;
  channelRef?: string;
  channelName?: string;
}

export interface QmTurnApproval {
  requestId: string;
  approved: boolean;
  scope: 'once' | 'session' | 'always';
}

export interface QmTurnPayloadOptions {
  surface?: string;
  actor: QmTurnActor;
  conversation: QmTurnConversation;
  text: string;
  /** Mandatory origin: human message with messageTs, or explicit direct turn. */
  origin: QmTurnOrigin;
  approval?: QmTurnApproval;
}

export interface PostQmTurnTransportCall {
  call: QmCall;
  url?: undefined;
  secret?: undefined;
  fetchImpl?: undefined;
}

export interface PostQmTurnTransportHttp {
  call?: undefined;
  url: string;
  secret: string;
  fetchImpl?: typeof fetch;
}

export type PostQmTurnOptions = QmTurnPayloadOptions &
  (PostQmTurnTransportCall | PostQmTurnTransportHttp) & {
    timeoutMs?: number;
  };

export interface QmApprovalDecision {
  requestId: string;
  command: string;
  approved?: boolean;
  scope?: 'once' | 'session' | 'always';
}

export interface QmApprovalRecord {
  requestId: string;
  command: string;
  http: number;
  status: string | null;
}

export interface PostQmTurnWithApprovalsOptions {
  turn: PostQmTurnOptions;
  /** Inspect the latest turn body and return the next approval to answer, { stop } to halt, or null when done. */
  nextApproval: (
    body: unknown,
    answered: Set<string>,
  ) => QmApprovalDecision | { stop: string } | null;
}

export interface PostQmTurnWithApprovalsResult {
  last: Call;
  wallMs: number;
  approvals: QmApprovalRecord[];
  approvalStop: string | null;
}

/** Sign a QM source-authenticated request with HMAC-SHA256 (v0:<ts>:<METHOD>\n<path>\n<body>). */
export function signQmRequest(
  secret: string,
  method: string,
  path: string,
  body: string,
  ts = Math.floor(Date.now() / 1000),
): { ts: number; signature: string } {
  const signature =
    'v0=' +
    createHmac('sha256', secret)
      .update(`v0:${ts}:${method}\n${path}\n${body}`)
      .digest('hex');
  return { ts, signature };
}

/** Construct a human turn origin with a Slack-style messageTs (defaulting to current epoch seconds). */
export function humanOrigin(
  messageTs = (Date.now() / 1000).toFixed(6),
): { kind: 'human'; messageTs: string } {
  if (typeof messageTs !== 'string' || !messageTs.trim()) {
    throw new Error('qm client: human origin requires a non-empty messageTs string');
  }
  return { kind: 'human', messageTs: messageTs.trim() };
}

/** Construct an explicit automated (direct) turn origin (e.g. timer turns). */
export function directOrigin(): { kind: 'direct' } {
  return { kind: 'direct' };
}

/** Runtime validation so untyped or dynamic callers cannot bypass the mandatory origin parameter. */
export function validateQmTurnOrigin(origin: QmTurnOrigin): void {
  if (!origin || typeof origin !== 'object') {
    throw new Error('qm client: postQmTurn requires an explicit origin ({ kind: "human", messageTs } or { kind: "direct" })');
  }
  if (origin.kind === 'human') {
    if (typeof origin.messageTs !== 'string' || !origin.messageTs.trim()) {
      throw new Error('qm client: human origin requires a non-empty messageTs string');
    }
    return;
  }
  if (origin.kind === 'direct') return;
  throw new Error(`qm client: unsupported origin kind ${JSON.stringify((origin as { kind?: unknown }).kind)}`);
}

/**
 * Build the wire JSON body for POST /v1/turns.
 * Human turns send origin: { kind: 'human', messageTs }.
 * Direct turns omit origin on the wire so QM core records the turn as direct.
 */
export function buildQmTurnPayload(opts: QmTurnPayloadOptions): Record<string, unknown> {
  validateQmTurnOrigin(opts.origin);
  if (!opts.actor?.externalId) {
    throw new Error('qm client: actor.externalId is required');
  }
  if (!opts.conversation?.kind || !opts.conversation?.threadRef) {
    throw new Error('qm client: conversation.kind and conversation.threadRef are required');
  }
  return {
    surface: opts.surface ?? DEFAULT_QM_SURFACE,
    actor: opts.actor,
    conversation: opts.conversation,
    ...(opts.origin.kind === 'human'
      ? { origin: { kind: 'human', messageTs: opts.origin.messageTs.trim() } }
      : {}),
    text: opts.text,
    ...(opts.approval ? { approval: opts.approval } : {}),
  };
}

/** Send one signed POST /v1/turns request to QM core with a mandatory origin. */
export async function postQmTurn(opts: PostQmTurnOptions): Promise<Call> {
  const payload = buildQmTurnPayload(opts);
  const timeoutMs = opts.timeoutMs ?? 300_000;
  if (opts.call) {
    return opts.call('POST', QM_TURNS_PATH, payload, { admin: false, timeoutMs });
  }
  if (!opts.url || !opts.secret) {
    throw new Error('qm client: provide either { call } or { url, secret }');
  }
  const body = JSON.stringify(payload);
  const { ts, signature } = signQmRequest(opts.secret, 'POST', QM_TURNS_PATH, body);
  const baseUrl = opts.url.replace(/\/+$/, '');
  const send = opts.fetchImpl ?? fetch;
  const started = performance.now();
  try {
    const res = await send(baseUrl + QM_TURNS_PATH, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-timestamp': String(ts),
        'x-signature': signature,
      },
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      /* keep raw text */
    }
    return {
      method: 'POST',
      path: QM_TURNS_PATH,
      request: payload,
      http: res.status,
      ms: Math.round(performance.now() - started),
      body: parsed,
    };
  } catch (e) {
    return {
      method: 'POST',
      path: QM_TURNS_PATH,
      request: payload,
      http: 0,
      ms: Math.round(performance.now() - started),
      body: String((e as Error)?.message ?? e),
    };
  }
}

/** Send a QM turn and answer pending command approvals on the same validated origin. */
export async function postQmTurnWithApprovals(
  opts: PostQmTurnWithApprovalsOptions,
): Promise<PostQmTurnWithApprovalsResult> {
  let last = await postQmTurn(opts.turn);
  let wallMs = last.ms;
  const answered = new Set<string>();
  const approvals: QmApprovalRecord[] = [];
  let approvalStop: string | null = null;
  for (;;) {
    if (last.http === 0) break;
    const next = opts.nextApproval(last.body, answered);
    if (!next) break;
    if ('stop' in next) {
      approvalStop = next.stop;
      break;
    }
    answered.add(next.requestId);
    last = await postQmTurn({
      ...opts.turn,
      approval: {
        requestId: next.requestId,
        approved: next.approved ?? true,
        scope: next.scope ?? 'once',
      },
    });
    wallMs += last.ms;
    approvals.push({
      requestId: next.requestId,
      command: next.command.slice(0, 500),
      http: last.http,
      status: (last.body as { status?: string } | null)?.status ?? null,
    });
  }
  return { last, wallMs, approvals, approvalStop };
}
