// A stdio MCP server that admits one process per store, as gbrain's pglite brain does: it takes an exclusive lock
// file at start, and while another process holds it, every tools/call is refused with serve_status_only. Each call
// takes about 200 ms. Every start is logged. Used by tests/mcp-at-scale-qm.test.ts (Amendment 8).
import { appendFileSync, closeSync, openSync, unlinkSync } from 'node:fs';
const [lock, log] = process.argv.slice(2) as [string, string];
let holds = false;
try { closeSync(openSync(lock, 'wx')); holds = true; } catch {}
appendFileSync(log, JSON.stringify({ pid: process.pid, holds }) + '\n');
const release = () => { if (holds) { holds = false; try { unlinkSync(lock); } catch {} } };
process.on('exit', release);
for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, () => process.exit(0));
process.stdin.on('end', () => process.exit(0));
const reply = (m: object) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d: string) => {
  buf += d;
  for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
    const m = JSON.parse(buf.slice(0, i));
    buf = buf.slice(i + 1);
    if (m.id === undefined) continue;
    if (m.method === 'initialize') reply({ id: m.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'one-store', version: '0' } } });
    else if (m.method === 'tools/list') reply({ id: m.id, result: { tools: [{ name: 'get_page', inputSchema: { type: 'object' } }] } });
    else setTimeout(() => reply(holds
      ? { id: m.id, result: { content: [{ type: 'text', text: 'page ' + m.params?.arguments?.slug }] } }
      : { id: m.id, result: { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: 'serve_status_only', message: 'This brain is open in another gbrain serve' }) }] } }), 200);
  }
});
