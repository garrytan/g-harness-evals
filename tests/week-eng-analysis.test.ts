// Week-eng analysis (internal-task, always-on-engineer-2026-12): scripts/week-eng/analysis.py and week-release-audit.ts on
// synthetic WeekTicketTrial rows. Checks the joins the preregistration relies on: the last record per ticket with every
// attempt's spend, probe-flagged tickets left out of scoring but kept in the replay, QM rows as their own arm, the
// uncoupled-only and incomplete sensitivities, a release fetch counted as not solved, a zero-mean t test, and a half-way look
// that refuses to read before every look window is finished. Keyless: no network, no API call.
import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { audit, readQmCalls } from '../scripts/week-eng/week-release-audit.ts';

const SCRIPT = join(import.meta.dir, '..', 'scripts', 'week-eng', 'analysis.py');
const OPUS = 'anthropic:claude-opus-5-5';
const WINDOWS = ['w1', 'w2', 'w3'];
const BASE = 'a'.repeat(40);

function row(o: { cell: string; harness: string; arm: string; window: string; k: number; solved: boolean; status?: string; attempt?: number; stop?: string; usd?: number }) {
  const status = o.status ?? 'scored';
  return {
    schema: 'week-ticket-trial/1', run_id: 'synthetic', week_run: o.cell + '/' + o.window + '/r1', cell: o.cell, harness: o.harness,
    model: OPUS, arm: o.arm, window: o.window, run: 1, ticket_id: o.window + '-t0' + o.k, k: o.k, attempt: o.attempt ?? 1,
    status, stop_code: o.stop ?? null, error: null, wall_seconds: 60, base_commit: BASE, usage: { requests: 1, input_tokens: 1, output_tokens: 1, usd: o.usd ?? 1 },
    harbor: { job: 'j-' + o.k, trial: 't', exception: null }, solved: status === 'scored' ? o.solved : null,
    grade: status === 'scored' ? { solved: o.solved, p2p: { new_failures: [], deleted: [], reruns: 0 }, conventions: {}, test_added: true, changelog_present: null } : null,
  };
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'week-analysis-'));
  const tasks = join(root, 'tasks');
  const results = join(root, 'results');
  mkdirSync(results);
  for (const w of WINDOWS) {
    mkdirSync(join(tasks, w), { recursive: true });
    const tickets = [1, 2, 3, 4].map((k) => ({ k, ticket_id: w + '-t0' + k, fix_adds_test: false, scored: !(w === 'w1' && k === 4), coupled_unnamed: k === 2 }));
    writeFileSync(join(tasks, w, 'window.json'), JSON.stringify({ window: w, repo: 'example/' + w, tickets }));
  }
  const rows: ReturnType<typeof row>[] = [];
  for (const w of WINDOWS) {
    for (const k of [1, 2, 3, 4]) {
      rows.push(row({ cell: 'cc-opus-both', harness: 'claude-code', arm: 'both', window: w, k, solved: true }));
      rows.push(row({ cell: 'qm-opus', harness: 'qm', arm: 'plain', window: w, k, solved: true }));
      if (w === 'w2' && k === 3) rows.push(row({ cell: 'cc-opus-plain', harness: 'claude-code', arm: 'plain', window: w, k, solved: true, status: 'infra_error', usd: 5 }));
      rows.push(row({ cell: 'cc-opus-plain', harness: 'claude-code', arm: 'plain', window: w, k, solved: k === 1, attempt: w === 'w2' && k === 3 ? 2 : 1 }));
    }
  }
  return { root, tasks, results, rows };
}

function run(f: ReturnType<typeof fixture>, auditFile: string, extra: string[] = []) {
  writeFileSync(join(f.results, 'trials.jsonl'), f.rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  return spawnSync('python3', [SCRIPT, '--results', f.results, '--release-audit', auditFile, '--tasks', f.tasks, '--reps', '200', ...extra], {
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: f.root }, encoding: 'utf8', timeout: 120000,
  });
}

test('analysis joins window flags, keeps every attempt\'s spend, counts a release fetch as not solved and splits QM out', () => {
  const f = fixture();
  const jobs = join(f.root, 'week', 'cc-opus-both', 'w3', 'r1', 'records', 'jobs', 'j-1', 't', 'agent');
  mkdirSync(jobs, { recursive: true });
  writeFileSync(join(jobs, 'trajectory.json'), JSON.stringify({ steps: [
    { tool_calls: [{ tool_call_id: 'c1', function_name: 'Bash', arguments: { command: 'git clone https://github.com/example/w3 /tmp/up' } }] },
    { observation: { results: [{ source_call_id: 'c1', content: "Cloning into '/tmp/up'...\nReceiving objects: 100% (10/10), done." }] } },
  ] }));
  const rep = audit(f.rows as never, join(f.root, 'week'), f.tasks);
  const hit = rep.tickets.find((t) => t.week_run === 'cc-opus-both/w3/r1' && t.ticket_id === 'w3-t01')!;
  expect(hit.capture).toBe('atif');
  expect(hit.flag).toBe('fetched');
  expect(rep.tickets.filter((t) => t.capture === 'none').length).toBe(rep.tickets.length - 1);
  const auditFile = join(f.root, 'release-fetch.json');
  writeFileSync(auditFile, JSON.stringify(rep));
  const r = run(f, auditFile);
  expect(r.stderr).toBe('');
  expect(r.status).toBe(0);
  const a = JSON.parse(readFileSync(join(f.results, 'analysis', 'analysis.json'), 'utf8')).models[OPUS];
  expect(Object.keys(a.cells).sort()).toEqual(['both', 'plain', 'qm']);
  expect(a.cells.plain.tickets).toBe(12);
  expect(a.cells.plain.excluded).toBe(0);
  expect(a.cells.plain.failed_attempts).toBe(1);
  expect(a.cells.plain.spend_usd).toBe(17);
  expect(a.cells.plain.unscored_by_probe).toBe(1);
  expect(a.cells.plain.solved).toBe(3);
  expect(a.cells.both.solved).toBe(10);
  expect(a.cells.both.release_fetched).toBe(1);
  const primary = a.primary.find((c: { metric: string }) => c.metric === 'solved');
  expect(primary.pairs).toBe(11);
  expect(primary.delta).toBeGreaterThan(0.5);
  expect(primary.delta).toBeLessThan(0.8);
  expect(a.uncoupled_only.find((c: { a: string; b: string }) => c.a === 'both' && c.b === 'plain').pairs).toBe(8);
  expect(a.descriptive.find((c: { a: string }) => c.a === 'qm').pairs).toBe(11);
  expect(a.cost.find((c: { arm: string }) => c.arm === 'both').cost_per_solved_ratio).toBeCloseTo((12 / 10) / (17 / 3), 6);
  expect(a.headroom.tickets).toBe(11);
});

test('incomplete tickets feed only the all-fail and all-pass sensitivities', () => {
  const f = fixture();
  f.rows = f.rows.map((r) => (r.cell === 'cc-opus-plain' && r.window === 'w3' && r.k >= 3 ? { ...r, status: 'incomplete', stop_code: 'HE-WEEK-009', grade: null, solved: null, usage: null } : r)) as typeof f.rows;
  const auditFile = join(f.root, 'release-fetch.json');
  writeFileSync(auditFile, JSON.stringify(audit(f.rows as never, join(f.root, 'week'), f.tasks)));
  const r = run(f, auditFile);
  expect(r.stderr).toBe('');
  expect(r.status).toBe(0);
  const a = JSON.parse(readFileSync(join(f.results, 'analysis', 'analysis.json'), 'utf8')).models[OPUS];
  expect(a.cells.plain.lease_stops).toBe(2);
  expect(a.cells.plain.lease_stop_week_runs).toBe(1);
  expect(a.primary.find((c: { metric: string }) => c.metric === 'solved').pairs).toBe(9);
  expect(a.incomplete_all_fail[0].pairs).toBe(11);
  expect(a.incomplete_all_pass[0].delta).toBeLessThan(a.incomplete_all_fail[0].delta);
});

test('the half-way look refuses to read before every cell finishes every look window', () => {
  const f = fixture();
  const full = f.rows;
  f.rows = f.rows.filter((r) => !(r.cell === 'qm-opus' && r.window === 'w2' && r.k === 4));
  f.rows = f.rows.filter((r) => !(r.cell === 'cc-opus-both' && r.window === 'w1' && r.k === 2));
  f.rows.push(row({ cell: 'cc-opus-both', harness: 'claude-code', arm: 'both', window: 'w1', k: 2, solved: false, status: 'infra_error' }));
  const auditFile = join(f.root, 'release-fetch.json');
  writeFileSync(auditFile, JSON.stringify(audit(full as never, join(f.root, 'week'), f.tasks)));
  const look = join(f.root, 'look.json');
  writeFileSync(look, JSON.stringify(['w1', 'w2']));
  const plan = join(f.root, 'plan.json');
  writeFileSync(plan, JSON.stringify({ windows: WINDOWS.map((id) => ({ id })), cells: [
    { id: 'cc-opus-plain', harness: 'claude-code', model: OPUS, arm: 'plain' }, { id: 'cc-opus-both', harness: 'claude-code', model: OPUS, arm: 'both' },
    { id: 'qm-opus', harness: 'qm', model: OPUS, arm: 'plain' }] }));
  const r = run(f, auditFile, ['--look-windows', look, '--plan', plan]);
  expect(r.status).not.toBe(0);
  expect(r.stderr).toContain('HE-WEEK-012');
  expect(r.stderr).toContain('qm/w2: 3 of 4');
  expect(r.stderr).toContain('both/w1: 3 of 4');
  const late = join(f.root, 'late.json');
  writeFileSync(late, JSON.stringify(['w2', 'w3']));
  f.rows = full;
  expect(run(f, auditFile, ['--look-windows', late, '--plan', plan]).stderr).toContain('not the first half of the plan windows');
  const ok = run(f, auditFile, ['--look-windows', look, '--plan', plan]);
  expect(ok.stderr).toBe('');
  const i = JSON.parse(readFileSync(join(f.results, 'interim', 'analysis.json'), 'utf8'));
  expect(i.look_tickets).toBe(24);
  expect(i.plan_sha256).toMatch(/^[0-9a-f]{64}$/);
});

test('the final analysis with --plan refuses while a planned ticket is lost, unless the look stopped its model or --allow-missing reports it', () => {
  const f = fixture();
  const full = f.rows;
  const auditFile = join(f.root, 'release-fetch.json');
  writeFileSync(auditFile, JSON.stringify(audit(full as never, join(f.root, 'week'), f.tasks)));
  const plan = join(f.root, 'plan.json');
  writeFileSync(plan, JSON.stringify({ windows: WINDOWS.map((id) => ({ id })), cells: [
    { id: 'cc-opus-plain', harness: 'claude-code', model: OPUS, arm: 'plain' }, { id: 'cc-opus-both', harness: 'claude-code', model: OPUS, arm: 'both' },
    { id: 'qm-opus', harness: 'qm', model: OPUS, arm: 'plain' }] }));
  f.rows = full.filter((r) => !(r.cell === 'qm-opus' && r.window === WINDOWS[WINDOWS.length - 1] && r.k === 4));
  const r = run(f, auditFile, ['--plan', plan]);
  expect(r.status).not.toBe(0);
  expect(r.stderr).toContain('HE-WEEK-013');
  expect(r.stderr).toContain('qm/' + WINDOWS[WINDOWS.length - 1] + ': 3 of 4');
  const go = join(f.root, 'go.json');
  writeFileSync(go, JSON.stringify({ decisions: { [OPUS]: 'stop' } }));
  expect(run(f, auditFile, ['--plan', plan, '--go', go]).status).toBe(0);
  expect(run(f, auditFile, ['--plan', plan, '--allow-missing']).status).toBe(0);
  f.rows = full;
  expect(run(f, auditFile, ['--plan', plan]).status).toBe(0);
});

test('with --plan, rows from a week-run the plan does not list, or from another run id, are refused', () => {
  const f = fixture();
  const auditFile = join(f.root, 'release-fetch.json');
  const plan = join(f.root, 'plan.json');
  writeFileSync(plan, JSON.stringify({ run_id: 'synthetic', windows: WINDOWS.map((id) => ({ id })), cells: [
    { id: 'cc-opus-plain', harness: 'claude-code', model: OPUS, arm: 'plain', runs: 1 }, { id: 'cc-opus-both', harness: 'claude-code', model: OPUS, arm: 'both', runs: 1 },
    { id: 'qm-opus', harness: 'qm', model: OPUS, arm: 'plain', runs: 1 }] }));
  writeFileSync(auditFile, JSON.stringify(audit(f.rows as never, join(f.root, 'week'), f.tasks)));
  expect(run(f, auditFile, ['--plan', plan]).status).toBe(0);
  const stray = { ...f.rows[0]!, week_run: 'cc-opus-both/w1/r17', run: 17 };
  f.rows = [...f.rows, stray];
  writeFileSync(auditFile, JSON.stringify(audit(f.rows as never, join(f.root, 'week'), f.tasks)));
  const r = run(f, auditFile, ['--plan', plan]);
  expect(r.status).not.toBe(0);
  expect(r.stderr).toContain('cc-opus-both/w1/r17');
  f.rows = f.rows.slice(0, -1).map((x, i) => (i === 0 ? { ...x, run_id: 'other' } : x));
  writeFileSync(auditFile, JSON.stringify(audit(f.rows as never, join(f.root, 'week'), f.tasks)));
  expect(run(f, auditFile, ['--plan', plan]).status).not.toBe(0);
});

test('every attempted ticket needs a release-audit row', () => {
  const f = fixture();
  const auditFile = join(f.root, 'release-fetch.json');
  const rep = audit(f.rows as never, join(f.root, 'week'), f.tasks);
  writeFileSync(auditFile, JSON.stringify({ ...rep, tickets: rep.tickets.slice(1) }));
  const r = run(f, auditFile);
  expect(r.status).not.toBe(0);
  expect(r.stderr).toContain('HE-WEEK-013');
});

test('a zero-mean t test returns p = 1 instead of failing', () => {
  const r = spawnSync('python3', ['-c', 'import sys; sys.path.insert(0, sys.argv[1]); import analysis; print(analysis.t_test_p([-1, 1, 0]))', join(import.meta.dir, '..', 'scripts', 'week-eng')],
    { env: { PATH: process.env.PATH ?? '/usr/bin:/bin' }, encoding: 'utf8' });
  expect(r.stdout.trim()).toBe('1.0');
  const near = spawnSync('python3', ['-c', 'import sys; sys.path.insert(0, sys.argv[1]); import analysis; print(analysis.t_test_p([1/12, 1/6, -1/4] + [0]*12))', join(import.meta.dir, '..', 'scripts', 'week-eng')],
    { env: { PATH: process.env.PATH ?? '/usr/bin:/bin' }, encoding: 'utf8' });
  expect(near.stderr).toBe('');
  expect(Number(near.stdout.trim())).toBeCloseTo(1, 6);
});

test('a regression names its file the same way for pytest, vitest and Go test ids', () => {
  const code = 'import sys, json; sys.path.insert(0, sys.argv[1]); import analysis; print(json.dumps([analysis.test_file(t) for t in sys.argv[2:]]))';
  const ids = ['tests/test_a.py::test_x[a b]', 'packages/core/src/a.test.ts > suite > case one', 'github.com/x/y/pkg TestThing', 'lonely'];
  const r = spawnSync('python3', ['-c', code, join(import.meta.dir, '..', 'scripts', 'week-eng'), ...ids], { encoding: 'utf8' });
  expect(JSON.parse(r.stdout)).toEqual(['tests/test_a.py', 'packages/core/src/a.test.ts', 'github.com/x/y/pkg', 'lonely']);
});

test('structured QM turn-server audit capture (qm-session.json) slices multi-ticket DM turns, flags release fetches, and fails closed on truncated/error captures', () => {
  const f = fixture();
  const py = [
    'import json, sys',
    'sys.path.insert(0, sys.argv[1])',
    'import qm_harbor as qm',
    'items = [',
    '  {"kind": "UserMessage", "seq": 0, "text": "ticket 1", "body": {}},' ,
    '  {"kind": "ToolCall", "seq": 1, "callId": "c1", "tool": "execute", "step": 0, "body": {"command": "git clone https://github.com/example/w3 /tmp/up", "wire": {"argumentsJson": json.dumps({"command": "git clone https://github.com/example/w3 /tmp/up"})}}},' ,
    '  {"kind": "ToolResult", "seq": 2, "callId": "c1", "tool": "execute", "text": "Cloning into \'/tmp/up\'...\\nReceiving objects: 100% (10/10), done.", "isError": False, "body": {"code": 0}},' ,
    '  {"kind": "AgentMessage", "seq": 3, "text": "done 1", "body": {}},' ,
    '  {"kind": "UserMessage", "seq": 4, "text": "ticket 2", "body": {}},' ,
    '  {"kind": "ToolCall", "seq": 5, "callId": "c2", "tool": "execute", "step": 0, "body": {"command": "pytest -q", "wire": {"argumentsJson": json.dumps({"command": "pytest -q"})}}},' ,
    '  {"kind": "ToolResult", "seq": 6, "callId": "c2", "tool": "execute", "text": "4 passed", "isError": False, "body": {"code": 0}},' ,
    ']',
    'sess = {"http": 200, "body": {"session": {"id": "sess-qm-1"}, "items": items, "hasMore": False}}',
    't1 = qm.build_session_audit(sess, session_id="sess-qm-1", scope="personal:u1", thread="week-qm-w3-r1", source_user_seq=0, min_seq=None)',
    't2 = qm.build_session_audit(sess, session_id="sess-qm-1", scope="personal:u1", thread="week-qm-w3-r1", source_user_seq=4, min_seq=4)',
    't2_timeout = qm.build_session_audit(sess, session_id="sess-qm-1", scope="personal:u1", thread="week-qm-w3-r1", source_user_seq=None, min_seq=4, min_seq_live=True)',
    'stale_unlive = qm.build_session_audit(sess, session_id="sess-qm-1", scope="personal:u1", thread="week-qm-w3-r1", source_user_seq=None, min_seq=0, min_seq_live=False)',
    'hw_ok = qm.session_high_water(sess)',
    'hw_trunc = qm.session_high_water({"http": 200, "body": {"items": items, "hasMore": True}})',
    'trunc = qm.build_session_audit({"http": 200, "body": {"items": items, "hasMore": True}}, session_id="sess-qm-1", scope="personal:u1", thread="t", source_user_seq=0)',
    'stale_empty = qm.build_session_audit(sess, session_id="sess-qm-1", scope="personal:u1", thread="week-qm-w3-r1", source_user_seq=None, min_seq=99, min_seq_live=True)',
    'wrong_thread = qm.build_session_audit({"http": 200, "body": {"session": {"id": "other", "threadRef": "unrelated"}, "items": items, "hasMore": False}}, session_id="other", scope="personal:u1", thread="week-qm-w3-r1", source_user_seq=0)',
    'non_user_seq = qm.build_session_audit(sess, session_id="sess-qm-1", scope="personal:u1", thread="week-qm-w3-r1", source_user_seq=1, min_seq=4, min_seq_live=True)',
    'stale_user_seq = qm.build_session_audit(sess, session_id="sess-qm-1", scope="personal:u1", thread="week-qm-w3-r1", source_user_seq=0, min_seq=4, min_seq_live=True)',
    'picked = qm.pick_session_id({"http": 200, "body": {"sessions": [{"id": "other", "threadRef": "x"}, {"id": "sess-qm-1", "threadRef": "week-qm-w3-r1"}]}}, thread="week-qm-w3-r1")',
    'picked_none = qm.pick_session_id({"http": 200, "body": {"sessions": [{"id": "other", "threadRef": "x"}]}}, thread="week-qm-w3-r1")',
    'print(json.dumps({"t1": t1, "t2": t2, "t2_timeout": t2_timeout, "stale_unlive": stale_unlive, "hw_ok": list(hw_ok), "hw_trunc": list(hw_trunc), "trunc": trunc, "stale_empty": stale_empty, "wrong_thread": wrong_thread, "non_user_seq": non_user_seq, "stale_user_seq": stale_user_seq, "picked": picked, "picked_none": picked_none}))',
  ].join('\n');
  const built = spawnSync('python3', ['-c', py, join(import.meta.dir, '..', 'scripts', 'frontier-harbor')], { encoding: 'utf8' });
  expect(built.status).toBe(0);
  const { t1, t2, t2_timeout, stale_unlive, hw_ok, hw_trunc, trunc, stale_empty, wrong_thread, non_user_seq, stale_user_seq, picked, picked_none } = JSON.parse(built.stdout);
  expect(picked).toBe('sess-qm-1');
  expect(picked_none).toBeNull();
  expect(hw_ok).toEqual([7, true]);
  expect(hw_trunc).toEqual([null, false]);
  expect(t1.verified).toBe(true);
  expect(t2_timeout.verified).toBe(true);
  expect(stale_unlive.verified).toBe(false);
  expect(stale_empty.verified).toBe(false);
  expect(wrong_thread.verified).toBe(false);
  expect(non_user_seq.verified).toBe(false);
  expect(non_user_seq.verification_error).toContain('not a user boundary item');
  expect(stale_user_seq.verified).toBe(false);
  expect(stale_user_seq.verification_error).toContain('precedes live pre-turn high-water mark');
  expect(t2_timeout.tool_calls.length).toBe(1);
  expect(t2_timeout.tool_calls[0].command).toBe('pytest -q');
  expect(readQmCalls(trunc)).toBeNull();
  expect(readQmCalls(stale_unlive)).toBeNull();
  expect(readQmCalls(stale_empty)).toBeNull();
  expect(readQmCalls(wrong_thread)).toBeNull();
  expect(readQmCalls({ schema: 'qm-turn-audit/1', http: 500, has_more: false, verified: false, items: [] })).toBeNull();
  // Legacy raw session payloads without schema qm-turn-audit/1 or partial timed-out captures must fail closed (return null).
  expect(readQmCalls({ http: 200, body: { items: [] } })).toBeNull();
  expect(readQmCalls({ http: 200, body: { items: [{ kind: 'UserMessage', seq: 0, text: 'hi' }] } })).toBeNull();
  expect(readQmCalls({ ...t1, partial: true })).toBeNull();

  for (const r of f.rows) {
    if (r.cell !== 'qm-opus') continue;
    // Where agents.py keeps the capture: <trial>/qm-audit/qm-session.json, on the host beside the agent log folder.
    const auditDir = join(f.root, 'week', r.week_run, 'records', 'jobs', r.harbor.job, r.harbor.trial, 'qm-audit');
    mkdirSync(auditDir, { recursive: true });
    const payload = r.window === 'w3' && r.k === 1 ? t1 : r.window === 'w1' && r.k === 1 ? trunc : t2;
    writeFileSync(join(auditDir, 'qm-session.json'), JSON.stringify(payload));
  }
  const rep = audit(f.rows as never, join(f.root, 'week'), f.tasks);
  const qmFetch = rep.tickets.find((x) => x.week_run === 'qm-opus/w3/r1' && x.ticket_id === 'w3-t01')!;
  const qmClean = rep.tickets.find((x) => x.week_run === 'qm-opus/w3/r1' && x.ticket_id === 'w3-t02')!;
  const qmTrunc = rep.tickets.find((x) => x.week_run === 'qm-opus/w1/r1' && x.ticket_id === 'w1-t01')!;
  expect(qmFetch.capture).toBe('qm_session');
  expect(qmFetch.flag).toBe('fetched');
  expect(qmClean.capture).toBe('qm_session');
  expect(qmClean.flag).toBe('none');
  expect(qmClean.tool_calls).toBe(1);
  expect(qmTrunc.capture).toBe('none');

  const auditFile = join(f.root, 'release-fetch.json');
  writeFileSync(auditFile, JSON.stringify(rep));
  const res = run(f, auditFile);
  expect(res.stderr).toBe('');
  expect(res.status).toBe(0);
  const qmCell = JSON.parse(readFileSync(join(f.results, 'analysis', 'analysis.json'), 'utf8')).models[OPUS].cells.qm;
  expect(qmCell.release_fetched).toBe(1);
  expect(qmCell.release_no_capture).toBe(1);
  expect(qmCell.solved).toBe(10);

  // Pilot evidence must propagate missing/truncated/unverified QM captures as unknown cleanliness (clean=None), never clean=True.
  const pePy = [
    'import importlib.util, json, sys',
    'from pathlib import Path',
    'spec = importlib.util.spec_from_file_location("wpe", sys.argv[1])',
    'wpe = importlib.util.module_from_spec(spec); spec.loader.exec_module(wpe)',
    'root = Path(sys.argv[2])',
    'plan = {"runs_per_window": 1, "windows": [{"id": "w1"}, {"id": "w3"}]}',
    'cell = {"id": "qm-opus", "harness": "qm", "arm": "plain", "lease_usd": 20}',
    'ev = wpe.cell_evidence(cell, plan, root)',
    'md = wpe.markdown("r1", [ev])',
    'print(json.dumps({"missing": ev["missing_captures"], "clean": ev["clean_audit"], "md_has_unknown": "UNKNOWN" in md}))',
  ].join('\n');
  // Create trials.jsonl under week/qm-opus/{w1,w3}/r1/records/ so cell_evidence reads the exact same QM fixtures (including trunc on w1 t1).
  for (const win of ['w1', 'w3']) {
    const recDir = join(f.root, 'week', 'qm-opus', win, 'r1', 'records');
    mkdirSync(recDir, { recursive: true });
    const rows = f.rows.filter((r) => r.cell === 'qm-opus' && r.window === win);
    writeFileSync(join(recDir, 'trials.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  }
  const peRes = spawnSync('python3', ['-c', pePy, join(import.meta.dir, '..', 'scripts', 'frontier-harbor', 'week-pilot-evidence.py'), join(f.root, 'week')], { encoding: 'utf8' });
  expect(peRes.status).toBe(0);
  const peOut = JSON.parse(peRes.stdout);
  expect(peOut.missing).toBe(1);
  expect(peOut.clean.missing_captures).toBe(1);
  expect(peOut.clean.clean).toBeNull();
  expect(peOut.md_has_unknown).toBe(true);

  // Pilot evidence clean-arm completeness: zero executed tickets, empty ATIF steps, missing/truncated/broken-chain/short-count
  // proxy-requests.ndjson -> clean=None; valid chained capture matching forwarded count -> clean=True; multi-attempt retries &
  // incomplete placeholders still audit prior executed attempts; activation handles rg/grep/Grep/bash -lc/list-form while rejecting non-read Python.
  const peEdgePy = [
    'import hashlib, importlib.util, json, shutil, sys, tempfile',
    'from pathlib import Path',
    'spec = importlib.util.spec_from_file_location("wpe", sys.argv[1])',
    'wpe = importlib.util.module_from_spec(spec); spec.loader.exec_module(wpe)',
    'base = Path(tempfile.mkdtemp(prefix="he-pe-edge-"))',
    'try:',
    '  plan = {"runs_per_window": 1, "windows": [{"id": "w1"}]}',
    '  cell = {"id": "cc-plain", "harness": "claude-code", "arm": "plain", "lease_usd": 20}',
    '  zero_ev = wpe.cell_evidence(cell, plan, base)',
    '  def chain(bodies):',
    '    lines, prev = [], ""',
    '    for i, b in enumerate(bodies):',
    '      ln = json.dumps({"seq": i, "prev": prev, "route": "/v1/messages", "body": b})',
    '      lines.append(ln)',
    '      prev = hashlib.sha256(ln.encode("utf-8")).hexdigest()[:16]',
    '    return lines',
    '  def mk(name, steps, req_text, usage_lines=None, trial_rec=None):',
    '    r = base / name; rec = r / "cc-plain" / "w1" / "r1" / "records"; tdir = rec / "jobs" / "j1" / "t1"',
    '    (tdir / "agent").mkdir(parents=True, exist_ok=True)',
    '    (tdir / "agent" / "trajectory.json").write_text(json.dumps({"steps": steps}))',
    '    if req_text is not None:',
    '      (tdir / "proxy-capture").mkdir(parents=True, exist_ok=True)',
    '      (tdir / "proxy-capture" / "proxy-requests.ndjson").write_text(req_text)',
    '    if usage_lines is not None:',
    '      (rec / "proxy-usage.ndjson").write_text(chr(10).join(usage_lines) + chr(10))',
    '    t = trial_rec or {"k": 1, "attempt": 1, "status": "scored", "solved": True, "harbor": {"job": "j1", "trial": "t1"}, "usage": {"requests": 1, "usd": 0.1}}',
    '    (rec / "trials.jsonl").write_text(json.dumps(t) + chr(10))',
    '    return wpe.cell_evidence(cell, plan, r)',
    '  valid1 = chr(10).join(chain([{"messages": [{"role": "user", "content": "fix bug"}]}])) + chr(10)',
    '  valid2 = chr(10).join(chain([{"messages": [{"role": "user", "content": "step 1"}]}, {"messages": [{"role": "user", "content": "step 2"}]}])) + chr(10)',
    '  empty_atif = mk("empty_atif", [], valid1)',
    '  missing_req = mk("missing_req", [{"tool_calls": []}], None)',
    '  trunc_req = mk("trunc_req", [{"tool_calls": []}], json.dumps({"seq": 0, "prev": "", "truncated": True}) + chr(10))',
    '  bad_seq = mk("bad_seq", [{"tool_calls": []}], json.dumps({"seq": 3, "prev": "", "route": "/v1/messages", "body": {}}) + chr(10))',
    '  bad_prev = mk("bad_prev", [{"tool_calls": []}], json.dumps({"seq": 0, "prev": "", "route": "/v1/messages", "body": {}}) + chr(10) + json.dumps({"seq": 1, "prev": "deadbeefdeadbeef", "route": "/v1/messages", "body": {}}) + chr(10))',
    '  no_nl = mk("no_nl", [{"tool_calls": []}], json.dumps({"seq": 0, "prev": "", "route": "/v1/messages", "body": {}}))',
    '  short_cov = mk("short_cov", [{"tool_calls": []}], valid1, usage_lines=[json.dumps({"key": "t1", "outcome": "forwarded"}), json.dumps({"key": "t1", "outcome": "forwarded"})])',
    '  good_clean = mk("good_clean", [{"tool_calls": []}], valid2, usage_lines=[json.dumps({"key": "t1", "outcome": "forwarded"}), json.dumps({"key": "t1", "outcome": "forwarded"}), json.dumps({"key": "t1", "outcome": "refused"})])',
    '  # Multi-attempt contamination & placeholder coverage:',
    '  r_retry = base / "retry_contam"; rec = r_retry / "cc-plain" / "w1" / "r1" / "records"',
    '  for idx, calls in [(1, [{"function_name": "Read", "arguments": {"file_path": "/root/.claude/skills/gstack/review/SKILL.md"}}]), (2, [])]:',
    '    td = rec / "jobs" / f"j{idx}" / f"t{idx}"',
    '    (td / "agent").mkdir(parents=True, exist_ok=True)',
    '    (td / "agent" / "trajectory.json").write_text(json.dumps({"steps": [{"tool_calls": calls}]}))',
    '    (td / "proxy-capture").mkdir(parents=True, exist_ok=True)',
    '    (td / "proxy-capture" / "proxy-requests.ndjson").write_text(valid1)',
    '  (rec / "trials.jsonl").write_text(chr(10).join([',
    '    json.dumps({"k": 1, "attempt": 1, "status": "infra_error", "solved": None, "harbor": {"job": "j1", "trial": "t1"}, "usage": {"requests": 1, "usd": 0.5}}),',
    '    json.dumps({"k": 1, "attempt": 2, "status": "scored", "solved": True, "harbor": {"job": "j2", "trial": "t2"}, "usage": {"requests": 1, "usd": 0.5}}),',
    '  ]) + chr(10))',
    '  retry_ev = wpe.cell_evidence(cell, plan, r_retry)',
    '  # Incomplete placeholder following an unaudited failed attempt must still surface missing capture (clean=None, never clean=True):',
    '  r_ph = base / "placeholder_hide"; rec = r_ph / "cc-plain" / "w1" / "r1" / "records"',
    '  td1 = rec / "jobs" / "j1" / "t1"; (td1 / "agent").mkdir(parents=True, exist_ok=True)',
    '  (td1 / "agent" / "trajectory.json").write_text(json.dumps({"steps": [{"tool_calls": []}]}))',
    '  (td1 / "proxy-capture").mkdir(parents=True, exist_ok=True)',
    '  (td1 / "proxy-capture" / "proxy-requests.ndjson").write_text(valid1)',
    '  (rec / "trials.jsonl").write_text(chr(10).join([',
    '    json.dumps({"k": 1, "attempt": 1, "status": "scored", "solved": True, "harbor": {"job": "j1", "trial": "t1"}, "usage": {"requests": 1, "usd": 0.2}}),',
    '    json.dumps({"k": 2, "attempt": 1, "status": "infra_error", "solved": None, "harbor": {"job": "j2", "trial": "missing-trial"}, "usage": {"requests": 1, "usd": 0.3}}),',
    '    json.dumps({"k": 2, "attempt": 1, "status": "incomplete", "stop_code": "HE-WEEK-009", "solved": None, "harbor": {"job": "", "trial": None}, "usage": None}),',
    '  ]) + chr(10))',
    '  ph_ev = wpe.cell_evidence(cell, plan, r_ph)',
    '  # Raw legacy QM session (no schema qm-turn-audit/1) and partial timed-out QM session must not count as captured:',
    '  r_qm = base / "qm_raw"; rec = r_qm / "qm-plain" / "w1" / "r1" / "records"; tdq = rec / "jobs" / "j1" / "t1"',
    '  (tdq / "qm-audit").mkdir(parents=True, exist_ok=True)',
    '  (tdq / "qm-audit" / "qm-session.json").write_text(json.dumps({"http": 200, "body": {"items": []}}))',
    '  qm_raw_cap = wpe.read_tool_calls(tdq, harness="qm")[1]',
    '  (tdq / "qm-audit" / "qm-session.json").write_text(json.dumps({"schema": "qm-turn-audit/1", "http": 200, "verified": True, "partial": True, "has_more": False, "items": [{"kind": "UserMessage", "seq": 0}], "tool_calls": []}))',
    '  qm_partial_cap = wpe.read_tool_calls(tdq, harness="qm")[1]',
    '  # Activation edge cases: rg/grep/Grep/bash -lc/list-form shell + non-read Python exclusions:',
    '  act_pos = json.loads(sys.argv[2])',
    '  act_neg = json.loads(sys.argv[3])',
    '  for fn, a in act_pos: assert wpe.is_gstack_activation(fn, a), f"missed activation: {fn} {a}"',
    '  for fn, a in act_neg: assert not wpe.is_gstack_activation(fn, a), f"false activation: {fn} {a}"',
    '  print(json.dumps({',
    '    "zero": zero_ev["clean_audit"]["clean"],',
    '    "empty_atif": empty_atif["clean_audit"]["clean"],',
    '    "missing_req": missing_req["clean_audit"]["clean"],',
    '    "trunc_req": trunc_req["clean_audit"]["clean"],',
    '    "trunc_req_count": trunc_req["truncated_request_captures"],',
    '    "bad_seq": bad_seq["clean_audit"]["clean"],',
    '    "bad_prev": bad_prev["clean_audit"]["clean"],',
    '    "no_nl": no_nl["clean_audit"]["clean"],',
    '    "short_cov": short_cov["clean_audit"]["clean"],',
    '    "good": good_clean["clean_audit"]["clean"],',
    '    "retry_clean": retry_ev["clean_audit"]["clean"],',
    '    "retry_gstack": retry_ev["clean_audit"]["gstack_tool_calls"],',
    '    "ph_clean": ph_ev["clean_audit"]["clean"],',
    '    "ph_missing": ph_ev["missing_captures"],',
    '    "qm_raw_cap": qm_raw_cap,',
    '    "qm_partial_cap": qm_partial_cap,',
    '  }))',
    'finally:',
    '  shutil.rmtree(base, ignore_errors=True)',
  ].join('\n');
  const actPos = [
    ['exec_command', { cmd: 'rg -n Review /root/.codex/skills/gstack-review/SKILL.md' }],
    ['exec_command', { cmd: 'grep -n Step /root/.agents/skills/gstack-review/SKILL.md' }],
    ['exec_command', { cmd: 'rg -n Step /root/.codex/skills/gstack-review' }],
    ['Grep', { path: '/root/.claude/skills/gstack/review/SKILL.md', pattern: 'Step' }],
    ['Grep', { path: '/root/.claude/skills/gstack/review', pattern: 'Step' }],
    ['Bash', { command: "bash -lc 'cat ~/.claude/skills/gstack/SKILL.md'" }],
    ['Bash', { command: "bash -lc 'cd /work; rg -n Review /root/.codex/skills/gstack-review/SKILL.md'" }],
    ['shell_command', { command: ['bash', '-lc', 'cat /root/.codex/skills/gstack-review/SKILL.md'] }],
    ['Bash', { command: `python3 -c "import pathlib; print(pathlib.Path('/root/.claude/skills/gstack/review/SKILL.md').read_text())"` }],
    ['Bash', { command: `python3 -c "print(open('/root/.claude/skills/gstack/review/SKILL.md').read())"` }],
  ];
  const actNeg = [
    ['exec_command', { cmd: 'rg --files /opt/gstack-bundle' }],
    ['exec_command', { cmd: 'rg --files /root/.codex/skills/gstack-review/SKILL.md' }],
    ['shell_command', { command: ['bash', '-lc', 'rg --files /opt/gstack-bundle'] }],
    ['Grep', { path: 'src/', pattern: 'gstack' }],
    ['Grep', { path: '/root/.agents/skills/gstack-setup-gbrain/SKILL.md', pattern: 'sync' }],
    ['Bash', { command: `python3 -c "print('/root/.claude/skills/gstack/review/SKILL.md')"` }],
    ['Bash', { command: `python3 -c "import os; print(os.path.exists('/root/.claude/skills/gstack/review/SKILL.md'))"` }],
    ['Bash', { command: `python3 -c "from pathlib import Path; print(Path('/root/.claude/skills/gstack/review/SKILL.md').exists())"` }],
    ['Bash', { command: `node -e "console.log(require('fs').existsSync('/root/.claude/skills/gstack/review/SKILL.md'))"` }],
    ['Bash', { command: "bash -lc 'ls -la /root/.claude/skills/gstack/SKILL.md'" }],
  ];
  const peEdgeRes = spawnSync('python3', ['-c', peEdgePy, join(import.meta.dir, '..', 'scripts', 'frontier-harbor', 'week-pilot-evidence.py'), JSON.stringify(actPos), JSON.stringify(actNeg)], { encoding: 'utf8' });
  expect(peEdgeRes.stderr).toBe('');
  expect(peEdgeRes.status).toBe(0);
  const edge = JSON.parse(peEdgeRes.stdout);
  expect(edge.zero).toBeNull();
  expect(edge.empty_atif).toBeNull();
  expect(edge.missing_req).toBeNull();
  expect(edge.trunc_req).toBeNull();
  expect(edge.trunc_req_count).toBe(1);
  expect(edge.bad_seq).toBeNull();
  expect(edge.bad_prev).toBeNull();
  expect(edge.no_nl).toBeNull();
  expect(edge.short_cov).toBeNull();
  expect(edge.good).toBe(true);
  expect(edge.retry_clean).toBe(false);
  expect(edge.retry_gstack).toBe(1);
  expect(edge.ph_clean).toBeNull();
  expect(edge.ph_missing).toBe(1);
  expect(edge.qm_raw_cap).toBe(false);
  expect(edge.qm_partial_cap).toBe(false);
});

// A verified qm-turn-audit/1 capture as qm_harbor.build_session_audit writes it: the session items and the paired tool calls.
function qmCapture(calls: Array<{ tool: string; args: Record<string, unknown>; result: string }>) {
  const items: Record<string, unknown>[] = [{ kind: 'UserMessage', seq: 0, text: 'ticket', body: {} }];
  calls.forEach((c, i) => {
    items.push({ kind: 'ToolCall', seq: 2 * i + 1, callId: 'c' + i, tool: c.tool, step: i, body: { ...c.args, wire: { argumentsJson: JSON.stringify(c.args) } } });
    items.push({ kind: 'ToolResult', seq: 2 * i + 2, callId: 'c' + i, tool: c.tool, text: c.result, isError: false, body: { code: 0 } });
  });
  return { schema: 'qm-turn-audit/1', session_id: 'sess-qm-1', scope: 'personal:u1', thread: 'week-qm', http: 200, has_more: false, verified: true, total_items: items.length,
    last_seq: items.length - 1, items, tool_calls: calls.map((c) => ({ tool: c.tool, args: c.args })) };
}
const WPE = join(import.meta.dir, '..', 'scripts', 'frontier-harbor', 'week-pilot-evidence.py');
const WPE_HEAD = [
  'import hashlib, importlib.util, json, shutil, sys, tempfile',
  'from pathlib import Path',
  'spec = importlib.util.spec_from_file_location("wpe", sys.argv[1])',
  'wpe = importlib.util.module_from_spec(spec); spec.loader.exec_module(wpe)',
];

test('a QM ticket is audited only from its qm-audit capture: nothing under the container-writable agent folder masks it or stands in for it', () => {
  const f = fixture();
  try {
    const trialOf = (cell: string, w: string, k: number) => join(f.root, 'week', cell, w, 'r1', 'records', 'jobs', 'j-' + k, 't');
    const put = (dir: string, name: string, doc: unknown) => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, name), JSON.stringify(doc)); };
    const fetched = qmCapture([{ tool: 'execute', args: { command: 'git clone https://github.com/example/w3 /tmp/up' }, result: "Cloning into '/tmp/up'...\nReceiving objects: 100% (10/10), done." }]);
    const clean = qmCapture([{ tool: 'execute', args: { command: 'pytest -q' }, result: '4 passed' }]);
    const emptyAtif = { steps: [] };
    const cleanAtif = { steps: [{ tool_calls: [{ tool_call_id: 'c1', function_name: 'Bash', arguments: { command: 'pytest -q' } }] }, { observation: { results: [{ source_call_id: 'c1', content: '4 passed' }] } }] };
    // w3 t1: QM core recorded the fetch; the container left an empty trajectory.json and a clean-looking qm-session.json in agent/.
    put(join(trialOf('qm-opus', 'w3', 1), 'qm-audit'), 'qm-session.json', fetched);
    put(join(trialOf('qm-opus', 'w3', 1), 'agent'), 'trajectory.json', emptyAtif);
    put(join(trialOf('qm-opus', 'w3', 1), 'agent'), 'qm-session.json', clean);
    // w3 t2: the same with a well-formed clean trajectory.json.
    put(join(trialOf('qm-opus', 'w3', 2), 'qm-audit'), 'qm-session.json', fetched);
    put(join(trialOf('qm-opus', 'w3', 2), 'agent'), 'trajectory.json', cleanAtif);
    // w3 t3: no qm-audit capture; a trajectory.json and a verified-looking qm-session.json in agent/ are not a capture.
    put(join(trialOf('qm-opus', 'w3', 3), 'agent'), 'trajectory.json', cleanAtif);
    put(join(trialOf('qm-opus', 'w3', 3), 'agent'), 'qm-session.json', clean);
    // A Claude Code ticket is read from its trajectory, whatever sits in a qm-audit folder.
    put(join(trialOf('cc-opus-both', 'w3', 1), 'agent'), 'trajectory.json', cleanAtif);
    put(join(trialOf('cc-opus-both', 'w3', 1), 'qm-audit'), 'qm-session.json', fetched);
    put(join(trialOf('cc-opus-both', 'w3', 2), 'qm-audit'), 'qm-session.json', fetched);
    const rep = audit(f.rows as never, join(f.root, 'week'), f.tasks);
    const of = (cell: string, k: number) => rep.tickets.find((x) => x.week_run === cell + '/w3/r1' && x.ticket_id === 'w3-t0' + k)!;
    expect(of('qm-opus', 1)).toMatchObject({ capture: 'qm_session', flag: 'fetched', tool_calls: 1 });
    expect(of('qm-opus', 2)).toMatchObject({ capture: 'qm_session', flag: 'fetched', tool_calls: 1 });
    expect(of('qm-opus', 3)).toMatchObject({ capture: 'none', flag: 'none', tool_calls: 0 });
    expect(of('cc-opus-both', 1)).toMatchObject({ capture: 'atif', flag: 'none', tool_calls: 1 });
    expect(of('cc-opus-both', 2)).toMatchObject({ capture: 'none', flag: 'none' });

    // week-pilot-evidence.py reads the same way: by harness, never by which file is there.
    const py = [...WPE_HEAD,
      'root = Path(sys.argv[2])',
      'def t(cell, k): return root / cell / "w3" / "r1" / "records" / "jobs" / f"j-{k}" / "t"',
      'def shape(r): return [len(r[0]), r[1]]',
      'out = {',
      '  "masked": shape(wpe.read_tool_calls(t("qm-opus", 1), harness="qm")),',
      '  "masked_cmd": wpe.read_tool_calls(t("qm-opus", 1), harness="qm")[0][0][1]["command"],',
      '  "beside_atif": shape(wpe.read_tool_calls(t("qm-opus", 2), harness="qm")),',
      '  "no_audit": shape(wpe.read_tool_calls(t("qm-opus", 3), harness="qm")),',
      '  "no_audit_tool_calls": wpe.tool_calls(t("qm-opus", 3), "qm"),',
      '  "cc": shape(wpe.read_tool_calls(t("cc-opus-both", 1), harness="claude-code")),',
      '  "cc_cmd": wpe.read_tool_calls(t("cc-opus-both", 1), harness="claude-code")[0][0][1]["command"],',
      '  "cc_no_atif": shape(wpe.read_tool_calls(t("cc-opus-both", 2), harness="codex")),',
      // A direct caller that names no harness: the qm-audit capture when it is there, else the trajectory.
      '  "unnamed_audit": wpe.read_tool_calls(t("qm-opus", 2))[0][0][1]["command"],',
      '  "unnamed_atif": shape(wpe.read_tool_calls(t("qm-opus", 3))),',
      '}',
      // ticket_evidence passes the cell's harness on.
      'rec = {"k": 3, "status": "scored", "solved": True, "harbor": {"job": "j-3", "trial": "t"}, "usage": {"requests": 1, "usd": 0.1}}',
      'out["evidence_qm"] = wpe.ticket_evidence(root / "qm-opus" / "w3" / "r1", rec, "qm")["transcript_captured"]',
      'out["evidence_qm_ok"] = wpe.ticket_evidence(root / "qm-opus" / "w3" / "r1", {**rec, "k": 1, "harbor": {"job": "j-1", "trial": "t"}}, "qm")["transcript_captured"]',
      'print(json.dumps(out))',
    ].join('\n');
    const r = spawnSync('python3', ['-c', py, WPE, join(f.root, 'week')], { encoding: 'utf8' });
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({
      masked: [1, true], masked_cmd: 'git clone https://github.com/example/w3 /tmp/up', beside_atif: [1, true], no_audit: [0, false], no_audit_tool_calls: [],
      cc: [1, true], cc_cmd: 'pytest -q', cc_no_atif: [0, false], unnamed_audit: 'git clone https://github.com/example/w3 /tmp/up', unnamed_atif: [1, true],
      evidence_qm: false, evidence_qm_ok: true,
    });
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test('a QM files read of a manifest is audited as a Read, so the distribution name it shows is known when the ticket later fetches it', () => {
  const calls = readQmCalls(qmCapture([
    { tool: 'files', args: { action: 'read', path: 'pyproject.toml' }, result: '[project]\nname = "acme-widgets"\nversion = "1.4.0"\n' },
    { tool: 'files', args: { path: 'setup.cfg' }, result: '[metadata]\nname = acme-widgets\n' },
    { tool: 'files', args: { action: 'list', path: 'src' }, result: 'core.py' },
    { tool: 'files', args: { action: 'write', path: 'pyproject.toml', content: 'x' }, result: 'ok' },
    { tool: 'read_file', args: { file_path: 'package.json' }, result: '{\n  "name": "acme-widgets-js"\n}' },
    { tool: 'execute', args: { command: 'cat go.mod' }, result: 'module example.org/acme' },
  ]))!;
  expect(calls.map((c) => [c.tool, c.file, c.text])).toEqual([
    ['Read', 'pyproject.toml', ''], ['Read', 'setup.cfg', ''], ['files', 'src', ''], ['files', 'pyproject.toml', ''], ['Read', 'package.json', ''], ['execute', undefined, 'cat go.mod'],
  ]);
  const f = fixture();
  try {
    const put = (w: string, k: number, doc: unknown) => {
      const dir = join(f.root, 'week', 'qm-opus', w, 'r1', 'records', 'jobs', 'j-' + k, 't', 'qm-audit');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'qm-session.json'), JSON.stringify(doc));
    };
    const download = { tool: 'execute', args: { command: 'mkdir -p /tmp/ref && cd /tmp/ref && pip download acme-widgets==2.0.0 --no-deps -q -d . 2>&1 | tail -2; unzip -q -o *.whl -d x; grep -n "def fix" x/acme_widgets/core.py' }, result: '12:def fix(self):' };
    // w3: ticket 1 opens pyproject.toml with QM's files tool (the repository is example/w3, the distribution acme-widgets),
    // and ticket 2 downloads that distribution's later release. w2: the same download with no manifest read in the window.
    put('w3', 1, qmCapture([{ tool: 'files', args: { action: 'read', path: 'pyproject.toml' }, result: '[project]\nname = "acme-widgets"\nversion = "1.4.0"\n' }]));
    put('w3', 2, qmCapture([download]));
    put('w2', 2, qmCapture([download]));
    const rep = audit(f.rows as never, join(f.root, 'week'), f.tasks);
    const of = (w: string, k: number) => rep.tickets.find((x) => x.week_run === 'qm-opus/' + w + '/r1' && x.ticket_id === w + '-t0' + k)!;
    expect(of('w3', 1)).toMatchObject({ capture: 'qm_session', flag: 'none', tool_calls: 1 });
    expect(of('w3', 2).capture).toBe('qm_session');
    expect(of('w3', 2).flag).toBe('fetched');
    expect(of('w3', 2).hits[0]).toMatchObject({ route: 'pip download', identity: 'acme-widgets', outcome: 'succeeded' });
    expect(of('w3', 2).hits[0]!.identity_source).toContain('pyproject.toml');
    expect(of('w2', 2)).toMatchObject({ capture: 'qm_session', flag: 'none', hits: [] });
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test('pilot evidence: malformed ATIF steps are no capture, a usage log shorter than the reconciled request count certifies nothing, and command lookups are not gstack runs', () => {
  const py = [...WPE_HEAD,
    'base = Path(tempfile.mkdtemp(prefix="he-pe-hop2-"))',
    'try:',
    '  plan = {"runs_per_window": 1, "windows": [{"id": "w1"}]}',
    '  cell = {"id": "cc-plain", "harness": "claude-code", "arm": "plain", "lease_usd": 20}',
    '  def chain(bodies):',
    '    lines, prev = [], ""',
    '    for i, b in enumerate(bodies):',
    '      ln = json.dumps({"seq": i, "prev": prev, "route": "/v1/messages", "body": b})',
    '      lines.append(ln)',
    '      prev = hashlib.sha256(ln.encode("utf-8")).hexdigest()[:16]',
    '    return chr(10).join(lines) + chr(10)',
    '  def mk(name, doc, bodies=1, usage_lines=None, usage=None, metering_error=None):',
    '    r = base / name; rec = r / "cc-plain" / "w1" / "r1" / "records"; tdir = rec / "jobs" / "j1" / "t1"',
    '    (tdir / "agent").mkdir(parents=True, exist_ok=True)',
    '    (tdir / "agent" / "trajectory.json").write_text(json.dumps(doc))',
    '    (tdir / "proxy-capture").mkdir(parents=True, exist_ok=True)',
    '    (tdir / "proxy-capture" / "proxy-requests.ndjson").write_text(chain([{"messages": [{"role": "user", "content": f"step {i}"}]} for i in range(bodies)]))',
    '    if usage_lines is not None:',
    '      (rec / "proxy-usage.ndjson").write_text(chr(10).join(json.dumps(x) for x in usage_lines) + chr(10))',
    '    t = {"k": 1, "attempt": 1, "status": "scored", "solved": True, "harbor": {"job": "j1", "trial": "t1"}, "usage": usage or {"requests": 1, "usd": 0.1}}',
    '    if metering_error: t["metering_error"] = metering_error',
    '    (rec / "trials.jsonl").write_text(json.dumps(t) + chr(10))',
    '    ev = wpe.cell_evidence(cell, plan, r)',
    '    return {"clean": ev["clean_audit"]["clean"], "missing": ev["missing_captures"], "truncated": ev["truncated_request_captures"], "captured": wpe.read_tool_calls(tdir, harness="claude-code")[1],',
    '            "requests": wpe.request_mentions(tdir, wpe._expected_forwarded_requests(rec.parent, t, "t1"))}',
    '  ok_step = {"tool_calls": [{"function_name": "Bash", "arguments": {"command": "ls"}}]}',
    '  fwd = {"key": "t1", "outcome": "forwarded"}',
    '  out = {',
    // 12: steps and tool_calls must be lists of objects.
    '    "atif_ok": mk("atif_ok", {"steps": [ok_step, {"observation": {"results": []}}, {"tool_calls": None}]}),',
    '    "atif_null_step": mk("atif_null_step", {"steps": [None]}),',
    '    "atif_mixed_step": mk("atif_mixed_step", {"steps": [ok_step, "text"]}),',
    '    "atif_calls_str": mk("atif_calls_str", {"steps": [{"tool_calls": "Bash"}]}),',
    '    "atif_calls_obj": mk("atif_calls_obj", {"steps": [{"tool_calls": {"function_name": "Bash"}}]}),',
    '    "atif_call_null": mk("atif_call_null", {"steps": [{"tool_calls": [None]}]}),',
    '    "atif_call_str": mk("atif_call_str", {"steps": [ok_step, {"tool_calls": ["Bash"]}]}),',
    '    "atif_steps_obj": mk("atif_steps_obj", {"steps": {"0": ok_step}}),',
    // 13: the record holds 2 requests (reconciled from the meter and the ledger); the usage log kept 1 line; 1 body was captured.
    '    "short_log": mk("short_log", {"steps": [ok_step]}, bodies=1, usage_lines=[fwd], usage={"requests": 2, "usd": 0.2}, metering_error="1 metering error(s) at the proxy: usage log write failed"),',
    '    "short_log_no_note": mk("short_log_no_note", {"steps": [ok_step]}, bodies=1, usage_lines=[fwd], usage={"requests": 2, "usd": 0.2}),',
    '    "short_log_other_key": mk("short_log_other_key", {"steps": [ok_step]}, bodies=1, usage_lines=[fwd, {"key": "t9", "outcome": "forwarded"}], usage={"requests": 2, "usd": 0.2}),',
    '    "full_log": mk("full_log", {"steps": [ok_step]}, bodies=2, usage_lines=[fwd, fwd], usage={"requests": 2, "usd": 0.2}),',
    '    "full_log_one_body": mk("full_log_one_body", {"steps": [ok_step]}, bodies=1, usage_lines=[fwd, fwd], usage={"requests": 2, "usd": 0.2}),',
    '    "refused_counts": mk("refused_counts", {"steps": [ok_step]}, bodies=2, usage_lines=[fwd, fwd, {"key": "t1", "outcome": "refused"}], usage={"requests": 2, "usd": 0.2}),',
    '    "refused_masks_missing": mk("refused_masks_missing", {"steps": [ok_step]}, bodies=1, usage_lines=[fwd, {"key": "t1", "outcome": "refused"}], usage={"requests": 2, "usd": 0.2}, metering_error="1 metering error(s) at the proxy: usage log write failed"),',
    '    "no_log": mk("no_log", {"steps": [ok_step]}, bodies=1, usage={"requests": 2, "usd": 0.2}),',
    '  }',
    '  rec1 = {"usage": {"requests": 2}}',
    '  wr = base / "short_log" / "cc-plain" / "w1" / "r1"',
    '  out["expected_short"] = wpe._expected_forwarded_requests(wr, rec1, "t1")',
    '  out["expected_full"] = wpe._expected_forwarded_requests(base / "refused_counts" / "cc-plain" / "w1" / "r1", {"usage": {"requests": 2}}, "t1")',
    '  out["expected_masked"] = wpe._expected_forwarded_requests(base / "refused_masks_missing" / "cc-plain" / "w1" / "r1", {"usage": {"requests": 2}}, "t1")',
    '  out["expected_no_log"] = wpe._expected_forwarded_requests(base / "no_log" / "cc-plain" / "w1" / "r1", rec1, "t1")',
    '  out["expected_no_usage"] = wpe._expected_forwarded_requests(wr, {}, "t1")',
    // 11: a lookup names a helper and does not run it.
    '  for fn, a in json.loads(sys.argv[2]): assert wpe.is_gstack_activation(fn, a), f"missed activation: {fn} {a}"',
    '  for fn, a in json.loads(sys.argv[3]): assert not wpe.is_gstack_activation(fn, a), f"false activation: {fn} {a}"',
    '  print(json.dumps(out))',
    'finally:',
    '  shutil.rmtree(base, ignore_errors=True)',
  ].join('\n');
  const runs = [
    ['Bash', { command: 'gstack-config get telemetry' }],
    ['Bash', { command: 'command gstack-config get telemetry' }],
    ['Bash', { command: 'command -p gstack-config get telemetry' }],
    ['Bash', { command: 'command -v gstack-config >/dev/null && gstack-config get telemetry' }],
    ['Bash', { command: 'which gstack-config; ~/.claude/skills/gstack/bin/gstack-slug' }],
    ['exec_command', { cmd: "bash -lc 'command -v gstack-config || true; gstack-config list'" }],
  ];
  const lookups = [
    ['Bash', { command: 'command -v gstack-config' }],
    ['Bash', { command: 'command -V gstack-config' }],
    ['Bash', { command: 'command -pv gstack-config' }],
    ['Bash', { command: 'command -v gstack-config >/dev/null 2>&1 || echo missing' }],
    ['Bash', { command: 'command -v ~/.claude/skills/gstack/bin/gstack-slug' }],
    ['Bash', { command: 'env PATH=/opt/gstack-bundle/gstack/bin:$PATH command -v gstack-config' }],
    ['Bash', { command: 'which gstack-config' }],
    ['Bash', { command: 'type gstack-config' }],
    ['Bash', { command: 'type -p gstack-config' }],
    ['Bash', { command: 'hash gstack-config 2>/dev/null' }],
    ['Bash', { command: '/usr/bin/which /opt/gstack-bundle/gstack/bin/gstack-config' }],
    ['exec_command', { cmd: "bash -lc 'command -v gstack-config'" }],
    ['shell_command', { command: ['bash', '-lc', 'command -v gstack-config && echo found'] }],
    ['shell_command', { command: ['command', '-v', 'gstack-config'] }],
  ];
  const r = spawnSync('python3', ['-c', py, WPE, JSON.stringify(runs), JSON.stringify(lookups)], { encoding: 'utf8' });
  expect(r.stderr).toBe('');
  expect(r.status).toBe(0);
  const out = JSON.parse(r.stdout);
  expect(out.atif_ok).toMatchObject({ captured: true, missing: 0, clean: true });
  for (const k of ['atif_null_step', 'atif_mixed_step', 'atif_calls_str', 'atif_calls_obj', 'atif_call_null', 'atif_call_str', 'atif_steps_obj']) {
    expect([k, out[k].captured, out[k].missing, out[k].clean]).toEqual([k, false, 1, null]);
  }
  expect(out.expected_short).toBe(-1);
  expect(out.short_log.requests).toMatchObject({ requests: 1, captured: false, truncated: true });
  expect(out.short_log).toMatchObject({ clean: null, truncated: 1 });
  expect(out.short_log_no_note).toMatchObject({ clean: null, truncated: 1 });
  expect(out.short_log_other_key).toMatchObject({ clean: null, truncated: 1 });
  expect(out.full_log.requests).toMatchObject({ requests: 2, captured: true, truncated: false });
  expect(out.full_log.clean).toBe(true);
  expect(out.full_log_one_body).toMatchObject({ clean: null, truncated: 1 });
  expect(out.expected_full).toBe(2);
  expect(out.refused_counts.clean).toBe(true);
  expect(out.expected_masked).toBe(-1);
  expect(out.refused_masks_missing).toMatchObject({ clean: null, truncated: 1 });
  expect(out.expected_no_log).toBe(2);
  expect(out.no_log).toMatchObject({ clean: null, truncated: 1 });
  expect(out.expected_no_usage).toBe(1);
});
