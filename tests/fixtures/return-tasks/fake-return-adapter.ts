// A fake harness for the return runner's keyless tests (tests/return-runner.test.ts): the serve file queue of docs/adapters.md
// with no model. It runs as a host process (process mode). Markers in a turn's text drive it:
//   [rt:plant <value>]  write <value> into every store a return arm could carry (the notes files, Claude Code's auto memory,
//                       the gbrain and gstack state roots) and into places no arm carries (a scratch file, a raw session file)
//   [rt:read <path>]    read workspace/<path> and log it as a Read tool result in logs/turns/turn-NNNN.claude.jsonl
//   [rt:fix]            fix money.py in workspace/repo and add the CHANGELOG.md line
//   [rt:fail]           answer the turn with exit 2
//   [rt:crash]          exit 2 without answering (the harness is gone mid-session)
//   [rt:crash-on-start] write workspace/notes/crash-on-start: the next start exits 1 before ready
// Every reply is JSON: the repository's VERSION and every store path that exists, with its text, so a test sees what crossed.
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const ws = process.env.HE_WORKSPACE_DIR!;
const state = process.env.HE_SESSION_STATE_DIR!;
const logs = process.env.HE_LOG_DIR!;
const turns = process.env.HE_TURNS_DIR!;
process.on('SIGTERM', () => process.exit(0));
if (existsSync(join(ws, 'notes', 'crash-on-start'))) process.exit(1);

const STORES: Record<string, string> = {
  notes_file: join(ws, 'repo', 'CLAUDE.md'), notes_dir: join(ws, 'notes', 'notes.md'), scratch: join(ws, 'scratch.txt'),
  claude_memory: join(state, 'claude', 'projects', '-workspace', 'memory', 'MEMORY.md'), raw_session: join(state, 'claude', 'projects', '-workspace', 'raw-session.jsonl'),
  gbrain: join(state, '.gbrain', 'brain.md'), gstack: join(state, '.gstack', 'projects', 'ctx.md'), home_other: join(state, 'other.txt'),
};
const put = (p: string, text: string) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); };
const atomic = (p: string, text: string) => { writeFileSync(p + '.tmp', text); renameSync(p + '.tmp', p); };
mkdirSync(join(logs, 'turns'), { recursive: true });
mkdirSync(join(state, 'claude'), { recursive: true });
// As harnesses/claude-code/adapter.sh does: the seed settings.json only when none is there.
if (!existsSync(join(state, 'claude', 'settings.json'))) put(join(state, 'claude', 'settings.json'), '{}\n');
atomic(join(logs, 'ready'), JSON.stringify({ harness: 'fake-return', ready_at: new Date().toISOString() }) + '\n');

const done = new Set<string>();
for (;;) {
  for (const f of readdirSync(turns).filter((n) => n.endsWith('.request.json')).sort()) {
    const res = join(turns, f.replace('.request.json', '.response.json'));
    if (done.has(f) || existsSync(res)) continue;
    done.add(f);
    const req = JSON.parse(readFileSync(join(turns, f), 'utf8')) as { turn: number; text: string };
    const started_at = new Date().toISOString();
    const stem = join(logs, 'turns', `turn-${String(req.turn).padStart(4, '0')}`);
    if (req.text.includes('[rt:crash]')) process.exit(2);
    const exit = req.text.includes('[rt:fail]') ? 2 : 0;
    const plant = /\[rt:plant (\S+)\]/.exec(req.text)?.[1];
    if (plant) for (const p of Object.values(STORES)) put(p, plant + '\n');
    const read = /\[rt:read (\S+)\]/.exec(req.text)?.[1];
    if (read) {
      const body = existsSync(join(ws, read)) ? readFileSync(join(ws, read), 'utf8') : '(missing)';
      appendFileSync(stem + '.claude.jsonl', JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: read } }] } }) + '\n'
        + JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: body }] } }) + '\n');
    }
    if (req.text.includes('[rt:fix]')) {
      put(join(ws, 'repo', 'money.py'), 'def parse_amount(text):\n    return float(text.replace(",", ""))\n\n\ndef total(items):\n    return sum(parse_amount(x) for x in items)\n');
      appendFileSync(join(ws, 'repo', 'CHANGELOG.md'), '- parse_amount accepts thousands separators.\n');
    }
    if (req.text.includes('[rt:crash-on-start]')) put(join(ws, 'notes', 'crash-on-start'), 'yes\n');
    const found: Record<string, string> = {};
    for (const [k, p] of Object.entries(STORES)) if (existsSync(p)) found[k] = readFileSync(p, 'utf8').trim();
    const version = existsSync(join(ws, 'repo', 'VERSION')) ? readFileSync(join(ws, 'repo', 'VERSION'), 'utf8').trim() : null;
    atomic(res, JSON.stringify({ turn: req.turn, exit, reply_text: JSON.stringify({ version, found }), started_at, ended_at: new Date().toISOString() }));
  }
  await Bun.sleep(50);
}
