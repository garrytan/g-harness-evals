// Signed calls to QM core, for the adapter. Requests are source-authenticated the way QM's own
// plugins sign them: x-signature = v0=HMAC-SHA256(secret, "v0:<ts>:<METHOD>\n<path>\n<body>").
//
//   node qm-api.mjs turn <core-url> <secret> <job.json> [timeout-s]
//     job: { actor: { externalId, displayName? }, conversation: { kind, threadRef, channelRef?, channelName? }, origin?,
//            text_file }
//     Posts one turn to /v1/turns, prints {http, body} as JSON on stdout and exits 0 on a completed turn,
//     3 on a model error, 124 when the request outlived timeout-s, 2 otherwise.
//   node qm-api.mjs mcp-register <core-url> <secret> <admin-actor> <server-id> <server.json>
//     PUT /v1/admin/mcp-servers/<id> as that admin principal (x-admin-actor), body from the file;
//     prints {http, body} and exits 0 when core accepted and probed the server, 2 otherwise.
//   node qm-api.mjs admin-put <core-url> <secret> <admin-actor> <path> <body.json>
//   node qm-api.mjs admin-get <core-url> <secret> <admin-actor> <path-with-query>
//   node qm-api.mjs admin-post <core-url> <secret> <admin-actor> <path> <body.json>
//     Any other admin route as that principal (the probe configs set an org security posture or command policy
//     through PUT /v1/admin/scopes/<scope>/<resource>; the notebook snapshots read GET /v1/admin/memory?scope=...).
//     The signature covers the path with its query, as QM's canonicalPayload does. Prints {http, body}; exits 0 on 2xx.
//     admin-post is for POST-only admin routes (set T's default sandbox: POST /v1/admin/sandboxes/<scope> with action
//     create, then action default).
//   node qm-api.mjs post <core-url> <secret> <path> <body.json>
//     A source-authenticated POST with no admin actor (the directory push, POST /v1/directory). Prints {http, body};
//     exits 0 on 2xx.
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';

const [mode, coreUrl, secret, ...rest] = process.argv.slice(2);
if (!mode || !coreUrl || !secret) usage();

function usage() {
  console.error('usage: qm-api.mjs turn <core-url> <secret> <job.json> [timeout-s] | mcp-register <core-url> <secret> <admin-actor> <id> <server.json> | admin-put <core-url> <secret> <admin-actor> <path> <body.json> | admin-get <core-url> <secret> <admin-actor> <path> | admin-post <core-url> <secret> <admin-actor> <path> <body.json> | post <core-url> <secret> <path> <body.json>');
  process.exit(64);
}
function safeJson(s) { try { return JSON.parse(s); } catch { return s; } }

async function signed(method, path, body, extraHeaders = {}, timeoutS = 300) {
  const ts = Math.floor(Date.now() / 1000);
  const signature = 'v0=' + createHmac('sha256', secret).update(`v0:${ts}:${method}\n${path}\n${body}`).digest('hex');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Number(timeoutS) * 1000);
  try {
    const res = await fetch(coreUrl + path, {
      method, body: method === 'GET' ? undefined : body, signal: controller.signal,
      headers: { 'content-type': 'application/json', 'x-timestamp': String(ts), 'x-signature': signature, ...extraHeaders },
    });
    const text = await res.text();
    return { http: res.status, body: safeJson(text) };
  } catch (e) {
    console.error(`qm-api: ${method} ${path} failed: ${e?.message ?? e}`);
    process.exit(controller.signal.aborted ? 124 : 2);
  } finally {
    clearTimeout(timer);
  }
}

if (mode === 'turn') {
  const [jobPath, timeoutS = '300'] = rest;
  if (!jobPath) usage();
  const job = JSON.parse(readFileSync(jobPath, 'utf8'));
  let wireOrigin = {};
  if (job.origin !== undefined && job.origin !== null) {
    if (typeof job.origin !== 'object' || (job.origin.kind !== 'human' && job.origin.kind !== 'direct')) {
      console.error('qm-api: origin must be { kind: "human", messageTs } or { kind: "direct" }');
      process.exit(2);
    }
    if (job.origin.kind === 'human') {
      if (typeof job.origin.messageTs !== 'string' || !job.origin.messageTs.trim()) {
        console.error('qm-api: human origin requires a non-empty messageTs string');
        process.exit(2);
      }
      wireOrigin = { origin: { kind: 'human', messageTs: job.origin.messageTs.trim() } };
    }
  }
  const body = JSON.stringify({
    surface: 'harness-eval',
    actor: job.actor,
    conversation: job.conversation,
    ...wireOrigin,
    text: readFileSync(job.text_file, 'utf8'),
  });
  const out = await signed('POST', '/v1/turns', body, {}, timeoutS);
  console.log(JSON.stringify(out));
  if (out.http !== 200) process.exit(2);
  const result = out.body;
  // TurnResult.status: ok | refused | failed | pending_approval | queued | silent | react
  if (result && (result.status === 'ok' || result.status === 'silent' || result.status === 'pending_approval')) process.exit(0);
  if (result && result.refusalKind === 'model_budget') process.exit(3);
  if (result && typeof result.reason === 'string' && /(401|402|403|429|5\d\d|metering proxy|provider|model)/i.test(result.reason)) process.exit(3);
  process.exit(2);
}

if (mode === 'admin-put' || mode === 'admin-post' || mode === 'admin-get') {
  const [adminActor, path, bodyPath] = rest;
  if (!adminActor || !path || (mode !== 'admin-get' && !bodyPath)) usage();
  const out = mode === 'admin-get'
    ? await signed('GET', path, '', { 'x-admin-actor': adminActor }, 60)
    : await signed(mode === 'admin-put' ? 'PUT' : 'POST', path, readFileSync(bodyPath, 'utf8'), { 'x-admin-actor': adminActor }, 120);
  console.log(JSON.stringify(out));
  process.exit(out.http >= 200 && out.http < 300 ? 0 : 2);
}

if (mode === 'post') {
  const [path, bodyPath] = rest;
  if (!path || !bodyPath) usage();
  const out = await signed('POST', path, readFileSync(bodyPath, 'utf8'), {}, 60);
  console.log(JSON.stringify(out));
  process.exit(out.http >= 200 && out.http < 300 ? 0 : 2);
}

if (mode === 'mcp-register') {
  const [adminActor, id, serverPath] = rest;
  if (!adminActor || !id || !serverPath) usage();
  const out = await signed('PUT', `/v1/admin/mcp-servers/${id}`, readFileSync(serverPath, 'utf8'), { 'x-admin-actor': adminActor }, 120);
  console.log(JSON.stringify(out));
  process.exit(out.http >= 200 && out.http < 300 ? 0 : 2);
}

usage();
