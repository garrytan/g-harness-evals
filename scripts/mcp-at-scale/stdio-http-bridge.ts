#!/usr/bin/env bun
// A streamable HTTP front for a stdio MCP server, for harnesses that take only HTTP MCP servers (QM: its core registers
// http(s) URLs only, and runs in its own container). The bridge runs one child for the trial, as a stdio client would run
// the server once, however many MCP sessions the client opens (QM opens one per call): a server that admits one process
// per store, as gbrain's pglite brain does, then sees one process (Amendment 8). The first initialize starts the child and
// is passed through; every later initialize gets a new Mcp-Session-Id and that first result, and only the first
// notifications/initialized reaches the child. Requests from every session go to the child one at a time, in arrival
// order, each under a bridge-owned JSON-RPC id that is mapped back, so sessions that reuse ids never collide. Other
// client notifications get 202 and are dropped, as are messages the child sends unasked (the plain JSON response mode has
// no stream for them); their counts go to stderr. DELETE ends the session only. If the child exits, every waiting request
// gets an error and the next initialize starts a new child. SIGTERM and SIGINT stop the child. GET /healthz answers ok.
//
//   bun stdio-http-bridge.ts --host <address> --port 58090 -- <command> [args...]
// --host is required and never a wildcard: the caller names the one address its client reaches.
import { spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import { randomUUID } from 'node:crypto';

interface Child { proc: ChildProcessByStdio<Writable, Readable, null>; pending: Map<number, (m: any) => void>; init?: Promise<any>; initialized: boolean }

const argv = process.argv.slice(2);
const sep = argv.indexOf('--');
const flag = (n: string) => { const i = argv.indexOf(n); return i >= 0 && (sep < 0 || i < sep) ? argv[i + 1] : undefined; };
const command = sep >= 0 ? argv.slice(sep + 1) : [];
const port = Number(flag('--port'));
const host = flag('--host');
if (!command.length || !Number.isInteger(port) || !host || /^(0+\.){3}0+$|^\[?::\]?$/.test(host)) {
  console.error('usage: stdio-http-bridge.ts --host <address, not a wildcard> --port <n> -- <command> [args...]');
  process.exit(64);
}
const sessions = new Set<string>();
let child: Child | null = null;
let nextId = 1;
let queue: Promise<unknown> = Promise.resolve();
let dropped = 0;
let unasked = 0;
const rpcError = (id: unknown, message: string, status: number) => Response.json({ jsonrpc: '2.0', id: id ?? null, error: { code: -32000, message } }, { status });

function start(): Child {
  const proc = spawn(command[0]!, command.slice(1), { stdio: ['pipe', 'pipe', 'inherit'] });
  const c: Child = { proc, pending: new Map(), initialized: false };
  proc.stdin.on('error', (e) => console.error('stdio-http-bridge: child stdin: ' + e.message));
  let buf = '';
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (d: string) => {
    buf += d;
    for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      let m: any;
      try { m = JSON.parse(line); } catch { continue; }
      const answer = m && typeof m.id === 'number' && m.method === undefined ? c.pending.get(m.id) : undefined;
      if (answer) { c.pending.delete(m.id); answer(m); } else console.error('stdio-http-bridge: not delivered (' + ++unasked + '): ' + String(m?.method ?? 'response'));
    }
  });
  proc.on('exit', (code) => {
    if (child === c) child = null;
    for (const [id, answer] of c.pending) answer({ jsonrpc: '2.0', id, error: { code: -32000, message: 'the server exited (' + code + ')' } });
    c.pending.clear();
  });
  return c;
}

function send(c: Child, msg: any): Promise<any> {
  const id = nextId++;
  const reply = new Promise((resolve) => c.pending.set(id, resolve));
  c.proc.stdin.write(JSON.stringify({ ...msg, id }) + '\n');
  return reply;
}

function request(c: Child, msg: any): Promise<any> {
  const turn = queue.then(() => (child === c ? send(c, msg) : { jsonrpc: '2.0', error: { code: -32000, message: 'the server exited' } }));
  queue = turn.catch(() => undefined);
  return turn.then((r: any) => ({ ...r, id: msg.id }));
}

for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, () => { child?.proc.kill(); process.exit(0); });

Bun.serve({
  hostname: host, port, idleTimeout: 255,
  async fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === '/healthz') return new Response('ok');
    if (path !== '/mcp') return new Response('not found', { status: 404 });
    const sid = req.headers.get('mcp-session-id');
    if (req.method === 'DELETE') return new Response(null, { status: sessions.delete(sid ?? '') ? 200 : 404 });
    if (req.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'POST, DELETE' } });
    let msg: any;
    try { msg = await req.json(); } catch { return rpcError(null, 'the body is not JSON', 400); }
    if (Array.isArray(msg)) return rpcError(null, 'batches are not supported', 400);
    if (msg?.method === 'initialize') {
      const c = child ?? (child = start());
      c.init ??= request(c, msg);
      const first = await c.init;
      if (first.error) { if (c.init && child === c) c.init = undefined; return Response.json({ ...first, id: msg.id }); }
      const id = randomUUID();
      sessions.add(id);
      return Response.json({ ...first, id: msg.id }, { headers: { 'mcp-session-id': id } });
    }
    if (!sid) return rpcError(msg?.id, 'Mcp-Session-Id is required', 400);
    if (!sessions.has(sid)) return rpcError(msg?.id, 'unknown Mcp-Session-Id', 404);
    const headers = { 'mcp-session-id': sid };
    const c = child;
    if (msg?.id === undefined) {
      if (msg?.method === 'notifications/initialized' && c && !c.initialized) { c.initialized = true; c.proc.stdin.write(JSON.stringify(msg) + '\n'); }
      else console.error('stdio-http-bridge: notification not passed on (' + ++dropped + '): ' + String(msg?.method));
      return new Response(null, { status: 202, headers });
    }
    if (!c) return Response.json({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'the server exited' } }, { headers });
    return Response.json(await request(c, msg), { headers });
  },
});
