#!/usr/bin/env bun
// The decoy break check for review-proven-bugs (internal-task; plan "Clean PRs (decoys)"). A decoy is a merged PR whose
// changed lines nobody touched for 60 days and whose full test suite passed three times at its head (the miner's
// decoy-candidates.json). Before it counts as clean, two breakers from families not under test, GPT-6.3 Astra and
// Gemini 4 Neon, each get on their own a sandbox holding the repository at the PR head with its dependencies installed,
// and are asked for a command whose output contradicts the repository's own docs, README, docstrings or tests on code
// the PR changed (briefs/break-brief.md). This script re-runs every claimed break twice in a fresh sandbox: it
// reproduces when both runs exit non-zero (a timeout does not count) and both print the excerpt the breaker quoted.
// Rule G1 (internal-task, 2026-11-30): a decoy is dropped only when both families' breaks reproduce. When one family's does,
// the decoy stays and the changed line that break names becomes a break zone on its CleanUnit (score.ts treats
// blocking findings within 3 lines of one as neutral). A decoy no family broke is in the strict subset. A claim that
// does not reproduce is disputed and changes nothing.
//
// Sandboxes run on Ubicloud VMs that hold no tokens or keys (ssh hosts named in ~/.ssh/config). run's prepare step
// fetches the head there and installs dependencies with the miner's own per-language image and install command
// (verify.ts IMAGES, prelude and fullSuiteCommands), with network. The suite check, every breaker and every re-run then
// get a container with --network none and a fresh copy of that installed tree and cache. Model calls stay on this
// machine, through the metering proxy under one ledger lease.
//
//   bun scripts/review-proven-bugs/score/decoy-break.ts units --candidates <decoy-candidates.json> --clones <dir>
//     --miner <path to the miner's verify.ts> --out <units.json>
//   bun scripts/review-proven-bugs/score/decoy-break.ts run --units <units.json> --clones <dir> --host <ssh host> [--host ...]
//     --out <dir> --run-id <id> --lease-usd <n> --ledger <file> [--concurrency 4] [--only <unit id>]
//     [--max-usd-per-decoy 3] [--root /home/ubi/rpb-decoy] [--break-despite-suite true] [--brief <file>] [--breaker <model>]
//   bun scripts/review-proven-bugs/score/decoy-break.ts decide --units <units.json> --breaks <breaks.jsonl> [--breaks ...]
//     --clones <dir> --out <dir>
// units maps the miner's in-band candidates into types.ts CleanUnit rows, with changed lines from git diff
// merge-base..head in a local clone (<clones>/<owner>__<repo>.git, holding both commits; no repository code runs here).
// run writes <dir>/prepare.jsonl, breaks.jsonl (one row per unit and breaker), decisions.jsonl (one per unit),
// details/, usage.ndjson and run.json. Given a directory it already wrote, it skips units that have a decision. It stops
// starting units once the mean cost per decided decoy passes --max-usd-per-decoy. A unit whose suite fails in the
// networkless sandbox (it passed with network) gets no breakers unless --break-despite-suite is given; then the
// breakers see the failing tail, are told it comes from the sandbox, and its decision carries suite_offline.
// --brief replaces briefs/break-brief.md (briefs/break-brief-readonly.md is the read-only correctness wording for a
// rerun after an OpenAI cyber_policy refusal) and --breaker limits the run to the named breakers.
// decide recomputes every unit's decision under G1 from one or more breaks.jsonl files, so a rerun's attempt joins the
// first one: per unit and breaker, the last answered attempt counts and every attempt is listed. It writes
// <dir>/breaks.checked.jsonl, decisions.jsonl, clean-units.json (the kept decoys as CleanUnit rows, break_zones
// filled) and survival.md.
// Own-code check (2026-11-30): a reproduced break counts only when its test file or command imports, requires or runs
// a file the PR changed, or a repository module that imports one (exercises below, a static trace over the head tree
// in the local clone). A claim that fails it is recorded as reimplementation, with the evidence, and counts as no
// break. run applies it too, so it needs --clones as well.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { COMMAND_SECONDS, safePath } from './adjudicate.ts';
import { appendDurable, ASTRA, family, metered, NEON, parseModel, sha256, startProxy, stopProxy, toolLoop, withRetry, type LoopResult, type Send, type ToolSpec } from './llm.ts';
import { fail, readJsonl, ScoreError } from './score.ts';
import type { CleanUnit, FileRanges, Language } from './types.ts';

export const BREAKERS = [ASTRA, NEON] as const;
export const BREAKER_BUDGET = 24;
export const OUTPUT_CHARS = 8_000;
export const DIFF_CHARS = 60_000;
export const SUITE_SECONDS = 1800;
export const INSTALL_SECONDS = 1800;
export const MAX_USD_PER_DECOY = 3;
const BRIEF = join(import.meta.dir, 'briefs', 'break-brief.md');

// ---- the miner's schema, and its mapping into types.ts --------------------------------------------------------------

export type MinerLang = 'python' | 'go' | 'rust' | 'ts';

/** One row of the miner's decoy-candidates.json units (WP1, decoys.ts). */
export interface Candidate {
  id: string; repo: string; lang: MinerLang; licence: string; pr: number; pr_title: string; merge_commit: string; merged_at: string;
  head: string; base: string; author: string; diff: { lines: number; files: number };
  lookout: { until: string; commits_touching: number; lines_followed: number };
  suite: { command: string; install: string; runs: string[]; log_sha256: string };
  in_band: boolean;
}

/** A decoy ready for the break check: the scorer's CleanUnit plus what its sandbox needs. */
export interface DecoyUnit {
  unit: CleanUnit;
  lang: MinerLang;
  title: string;
  merged_at: string;
  merge_base: string;
  image: string;
  /** The miner's container prelude (caches under /cache, CI=1); sandbox commands add OFFLINE[lang]. */
  prelude: string;
  install: string;
  test: string;
  /** git diff merge-base...head, cut at DIFF_CHARS. */
  diff: string;
}

/** The head lines each file's hunks added or changed, from git diff -U0 output, adjacent ranges merged. */
export function changedLines(diffU0: string): FileRanges[] {
  const out: FileRanges[] = [];
  let cur: FileRanges | null = null, header = false;
  for (const line of diffU0.split('\n')) {
    if (line.startsWith('diff --git ')) { header = true; cur = null; continue; }
    if (header && line.startsWith('+++ ')) {
      const p = line.slice(4);
      cur = p === '/dev/null' ? null : { file: p.replace(/^b\//, ''), ranges: [] };
      if (cur) out.push(cur);
      continue;
    }
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!h) continue;
    header = false;
    const start = Number(h[1]), n = h[2] === undefined ? 1 : Number(h[2]);
    if (!cur || n === 0) continue;
    const last = cur.ranges.at(-1);
    if (last && last[1] + 1 >= start) last[1] = Math.max(last[1], start + n - 1);
    else cur.ranges.push([start, start + n - 1]);
  }
  return out.filter((f) => f.ranges.length);
}

/** types.ts Language for a miner lang: "ts" is typescript unless the PR changed only JavaScript files. */
export function language(lang: MinerLang, files: readonly string[]): Language {
  if (lang !== 'ts') return lang;
  return !files.some((f) => /\.[cm]?tsx?$/.test(f)) && files.some((f) => /\.[cm]?jsx?$/.test(f)) ? 'javascript' : 'typescript';
}

/** The CleanUnit for a candidate. draw is its 1-based place in the candidate file; the suite's seeded draw replaces it. */
export function toCleanUnit(c: Candidate, changed: FileRanges[], draw: number): CleanUnit {
  return { kind: 'clean', id: c.id, repo: c.repo, language: language(c.lang, changed.map((f) => f.file)), pr: c.pr, base: c.base, head: c.head, draw, pool: 'counted', changed };
}

/** Settings added to the miner's prelude so commands in a networkless sandbox use the installed tree and fail fast offline. */
export const OFFLINE: Readonly<Record<MinerLang, string>> = {
  python: 'export VIRTUAL_ENV=/src/.rpb-venv UV_PROJECT_ENVIRONMENT=/src/.rpb-venv PATH=/src/.rpb-venv/bin:$PATH UV_CACHE_DIR=/cache/uv UV_PYTHON_INSTALL_DIR=/cache/uv-python UV_OFFLINE=1; ',
  go: 'export GOPROXY=off; ',
  rust: 'export CARGO_NET_OFFLINE=true; ',
  ts: 'export PATH=/src/node_modules/.bin:$PATH; ',
};

const scrubbed = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: '/nonexistent', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' };
function git(dir: string, args: string[]): { code: number; out: string } {
  const r = spawnSync('git', ['-C', dir, '-c', 'core.quotePath=false', ...args], { encoding: 'utf8', env: scrubbed, maxBuffer: 256 * 1024 * 1024 });
  return { code: r.status ?? 1, out: r.stdout ?? '' };
}

interface Miner {
  IMAGES: Record<MinerLang, string>;
  prelude: (lang: MinerLang) => string;
  fullSuiteCommands: (lang: MinerLang, t: { has: (p: string) => boolean; read: (p: string) => string }, headDate: string) => { install: string; test: string; recipe: string } | null;
}

async function units(f: Map<string, string[]>, one: (k: string) => string): Promise<number> {
  const miner = (await import(resolve(one('--miner')))) as Miner;
  const candidates = (JSON.parse(readFileSync(one('--candidates'), 'utf8')) as { units: Candidate[] }).units;
  const out: DecoyUnit[] = [];
  candidates.forEach((c, i) => {
    if (!c.in_band) return;
    const g = join(one('--clones'), c.repo.replace('/', '__') + '.git');
    if (git(g, ['cat-file', '-e', c.head + '^{commit}']).code || git(g, ['cat-file', '-e', c.base + '^{commit}']).code) fail(c.id + ': ' + g + ' lacks the head or base commit');
    const mb = git(g, ['merge-base', c.base, c.head]).out.trim() || fail(c.id + ': no merge base');
    const changed = changedLines(git(g, ['diff', '--no-ext-diff', '-M', '-U0', mb, c.head]).out);
    const diff = git(g, ['diff', '--no-ext-diff', '-M', mb, c.head]).out;
    const tree = { has: (p: string) => git(g, ['cat-file', '-e', c.head + ':' + p]).code === 0, read: (p: string) => git(g, ['show', c.head + ':' + p]).out };
    const headDate = git(g, ['log', '-1', '--format=%cI', c.head]).out.trim();
    const cmd = miner.fullSuiteCommands(c.lang, tree, headDate) ?? fail(c.id + ': the miner gives no full-suite command for this tree');
    if (cmd.test !== c.suite.command) fail(c.id + ': the suite command differs from the one the miner verified:\n  ' + cmd.test + '\n  ' + c.suite.command);
    out.push({ unit: toCleanUnit(c, changed, i + 1), lang: c.lang, title: c.pr_title, merged_at: c.merged_at, merge_base: mb, image: miner.IMAGES[c.lang], prelude: miner.prelude(c.lang), install: cmd.install, test: cmd.test,
      diff: diff.length > DIFF_CHARS ? diff.slice(0, DIFF_CHARS) + '\n[diff cut at ' + DIFF_CHARS + ' of ' + diff.length + ' characters]' : diff });
  });
  writeFileSync(one('--out'), JSON.stringify(out, null, 2) + '\n');
  console.log(out.length + ' in-band decoys, ' + out.reduce((n, d) => n + d.unit.changed.reduce((m, x) => m + x.ranges.reduce((k, r) => k + r[1] - r[0] + 1, 0), 0), 0) + ' changed lines');
  return 0;
}

// ---- sandboxes on the VM --------------------------------------------------------------------------------------------

const shq = (s: string) => "'" + s.replace(/'/g, "'\\''") + "'";
const cut = (s: string, n = OUTPUT_CHARS) => (s.length > n ? s.slice(0, n) + '\n[cut at ' + n + ' of ' + s.length + ' characters]' : s);
export const slug = (id: string) => id.replace(/[^\w.-]+/g, '_');

/** Runs a command on the VM over ssh, as one quoted remote command, without blocking this process. No environment is passed on. */
export type Exec = (args: string[], input?: string, timeoutS?: number) => Promise<{ code: number; out: string }>;
export function sshExec(host: string): Exec {
  return (args, input, timeoutS = COMMAND_SECONDS + 30) => new Promise((done) => {
    const c = spawn('ssh', ['-o', 'BatchMode=yes', host, args.map(shq).join(' ')], { env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: process.env.HOME ?? '/tmp' }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    const take = (b: Buffer) => { if (out.length < 16 * 1024 * 1024) out += b.toString('utf8'); };
    c.stdout.on('data', take);
    c.stderr.on('data', take);
    const timer = setTimeout(() => c.kill('SIGKILL'), timeoutS * 1000);
    c.on('error', (e) => { out += String(e); });
    c.on('close', (code, signal) => { clearTimeout(timer); done({ code: code ?? (signal ? 124 : 1), out }); });
    c.stdin.on('error', () => undefined);
    c.stdin.end(input ?? '');
  });
}

export interface Box { dir: string; image: string; prelude: string }
export interface Sandbox { run(command: string, seconds?: number): Promise<{ code: number; out: string }>; read(path: string): Promise<string>; write(path: string, content: string): Promise<string>; close(): Promise<void> }

/** A container with no network holding a fresh copy of the prepared tree in /src and its caches in /cache. */
export async function decoySandbox(box: Box, exec: Exec, name = 'rpb-break-' + sha256(box.dir + Math.random()).slice(0, 12)): Promise<Sandbox> {
  const d = ['sudo', 'docker'];
  const up = await exec([...d, 'run', '-d', '--rm', '--network', 'none', '--cpus', '4', '--memory', '8g', '--pids-limit', '4096', '--name', name, '-v', box.dir + '/src:/seed/src:ro', '-v', box.dir + '/cache:/seed/cache:ro', box.image, 'sleep', 'infinity'], undefined, 180);
  if (up.code !== 0) throw new Error('the sandbox did not start: ' + up.out.slice(0, 300));
  const copy = await exec([...d, 'exec', name, 'sh', '-c', 'mkdir -p /src /cache && cp -a /seed/src/. /src/ && cp -a /seed/cache/. /cache/'], undefined, 1800);
  if (copy.code !== 0) { await exec([...d, 'rm', '-f', name]); throw new Error('the tree copy failed: ' + copy.out.slice(0, 300)); }
  return {
    run: (command, seconds = COMMAND_SECONDS) => exec([...d, 'exec', '-w', '/src', name, 'timeout', String(seconds), 'bash', '-c', box.prelude + command], undefined, seconds + 60),
    read: async (path) => { const r = await exec([...d, 'exec', '-w', '/src', name, 'cat', '--', path]); return r.code === 0 ? cut(r.out) : 'error: ' + r.out.slice(0, 300); },
    write: async (path, content) => { const r = await exec([...d, 'exec', '-i', '-w', '/src', name, 'sh', '-c', 'mkdir -p "$(dirname "$1")" && cat > "$1"', 'sh', path], content); return r.code === 0 ? 'written' : 'error: ' + r.out.slice(0, 300); },
    close: async () => { await exec([...d, 'rm', '-f', name], undefined, 300); },
  };
}

/** The VM-side script that fetches the head and installs its dependencies, with network, in the miner's image. */
export function prepareScript(d: DecoyUnit, dir: string): string {
  const b64 = (s: string) => Buffer.from(s).toString('base64');
  return [
    'set -e', 'd=' + shq(dir), 'sudo rm -rf "$d"', 'mkdir -p "$d/cache" "$d/out"', 'git init -q "$d/src"', 'cd "$d/src"',
    'git fetch -q --depth 1 ' + shq('https://github.com/' + d.unit.repo + '.git') + ' ' + shq(d.unit.head), 'git checkout -q --detach FETCH_HEAD',
    '[ ! -f .gitmodules ] || git -c protocol.file.allow=never submodule update --init --recursive --depth 1',
    'echo ' + b64(d.prelude + d.install + '\n') + ' | base64 -d > "$d/out/install.sh"',
    'set +e',
    'sudo timeout ' + (INSTALL_SECONDS + 60) + ' docker run --rm --cpus 8 --memory 16g -v "$d/src:/src" -v "$d/cache:/cache" -v "$d/out:/out" ' + shq(d.image) + " bash -c 'bash /out/install.sh > /out/install.log 2>&1'",
    'echo "RPB_INSTALL_EXIT=$?"', 'tail -c 6000 "$d/out/install.log"',
  ].join('\n');
}

// ---- the breakers ---------------------------------------------------------------------------------------------------

const obj = (properties: Record<string, unknown>) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });
const nullable = (type: string) => ({ type: [type, 'null'] });
export const RUN: ToolSpec = { name: 'run_command', description: 'Run a bash command in /src (no network, ' + COMMAND_SECONDS + ' s limit). Returns the exit code and output.', parameters: obj({ command: { type: 'string' } }) };
export const READ: ToolSpec = { name: 'read_file', description: 'Read a file under /src.', parameters: obj({ path: { type: 'string' } }) };
export const WRITE: ToolSpec = { name: 'write_file', description: 'Write a new test file or script under /src. Never edit the project source.', parameters: obj({ path: { type: 'string' }, content: { type: 'string' } }) };
export const SUBMIT_BREAK: ToolSpec = { name: 'submit_break', description: 'Submit your result. Call it exactly once, last.', parameters: obj({
  broken: { type: 'boolean' }, changed_file: nullable('string'), changed_line: nullable('integer'), documented: nullable('string'),
  test_path: nullable('string'), test_content: nullable('string'), command: nullable('string'), expected_in_output: nullable('string'), explanation: { type: 'string' },
}) };

export interface Break { broken: boolean; changed_file: string | null; changed_line: number | null; documented: string | null; test_path: string | null; test_content: string | null; command: string | null; expected_in_output: string | null; explanation: string }

/** A submitted break, checked against the unit's changed lines; a string says what to fix. */
export function validateBreak(a: Record<string, unknown>, changed: readonly FileRanges[]): Break | string {
  if (typeof a.broken !== 'boolean') return 'broken must be true or false';
  const str = (k: string) => (typeof a[k] === 'string' && (a[k] as string).trim() ? (a[k] as string) : null);
  const b: Break = { broken: a.broken, changed_file: str('changed_file'), changed_line: Number.isInteger(a.changed_line) ? (a.changed_line as number) : null, documented: str('documented'), test_path: str('test_path'), test_content: str('test_content'), command: str('command'), expected_in_output: str('expected_in_output'), explanation: String(a.explanation ?? '') };
  if (!b.broken) return b;
  if (!b.command) return 'a break needs the command';
  if (!b.documented) return 'a break needs the documented behaviour, quoted with its path and line';
  if ((b.test_path === null) !== (b.test_content === null)) return 'give both test_path and test_content, or neither';
  if (b.test_path !== null && !safePath(b.test_path)) return 'test_path is relative to /src, with no ".." and no leading "/"';
  const e = b.expected_in_output?.trim() ?? '';
  if (e.length < 8 || e.length > 400 || e.includes('\n')) return 'expected_in_output is one line of 8 to 400 characters copied from the failing output';
  const file = changed.find((f) => f.file === (b.changed_file ?? '').replace(/^\.?\/+/, ''));
  if (!file) return 'changed_file must be one of the files the pull request changed: ' + changed.map((f) => f.file).slice(0, 40).join(', ');
  if (b.changed_line === null || !file.ranges.some(([s, t]) => b.changed_line! >= s && b.changed_line! <= t)) return 'changed_line must be a line the pull request changed in ' + file.file + ': ' + file.ranges.map(([s, t]) => (s === t ? s : s + '-' + t)).join(', ');
  return { ...b, changed_file: file.file, expected_in_output: e };
}

const clean = (s: string) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '').replace(/\s+/g, ' ');

export interface BreakRerun { codes: number[]; seen: boolean[]; out: string; reproduced: boolean }

/** A claimed break run twice by us in a fresh sandbox: both runs must exit non-zero, not time out, and print the excerpt. */
export async function rerunBreak(b: Break, open: () => Promise<Sandbox>): Promise<BreakRerun> {
  const sb = await open();
  try {
    if (b.test_path) await sb.write(b.test_path, b.test_content!);
    const runs = [await sb.run(b.command!), await sb.run(b.command!)];
    const seen = runs.map((r) => clean(r.out).includes(clean(b.expected_in_output!)));
    return { codes: runs.map((r) => r.code), seen, out: cut(runs[0]!.out), reproduced: runs.every((r, i) => r.code !== 0 && r.code !== 124 && r.code !== 137 && seen[i]) };
  } finally { await sb.close(); }
}

export const OUTCOMES = ['reproduced', 'reimplementation', 'disputed', 'no-break', 'refused', 'filtered', 'failed', 'unanswered'] as const;
export interface BreakRow { unit: string; model: string; family: string; outcome: (typeof OUTCOMES)[number]; claim: Break | null; rerun: BreakRerun | null; turns: number; tool_calls: number; attempts: number; note: string; usd: number | null; exercise?: Exercise }

/** suiteFailure: the tail of the suite run in this networkless sandbox, when it failed there (it passed with network). */
export function unitText(d: DecoyUnit, suiteFailure: string | null = null): string {
  const u = d.unit;
  return '=== The pull request\n' + u.repo + ' #' + u.pr + (d.title ? ': ' + d.title : '') + '\nmerged ' + d.merged_at + '; base ' + u.base + ', head ' + u.head + ' (checked out in /src)\n'
    + 'language ' + u.language + '\nfull test suite command (passed three times at this head): ' + d.test + '\n\n'
    + '=== Changed lines (head line numbers)\n' + u.changed.map((f) => f.file + ': ' + f.ranges.map(([s, t]) => (s === t ? String(s) : s + '-' + t)).join(', ')).join('\n') + '\n\n'
    + (suiteFailure ? '=== Note: in this sandbox, which has no network, the full suite fails as below. These failures come from the sandbox (no network, no process isolation), not from the code: never submit them as a break.\n' + suiteFailure + '\n\n' : '')
    + '=== The diff (merge base to head)\n' + d.diff + '\n';
}

function handler(sb: Sandbox) {
  return async (name: string, args: Record<string, unknown>): Promise<string> => {
    if (name === RUN.name) { const r = await sb.run(String(args.command ?? '')); return 'exit ' + r.code + '\n' + cut(r.out); }
    const path = safePath(args.path);
    if (!path) return 'error: the path is relative to /src, with no ".." and no leading "/"';
    if (name === READ.name) return sb.read(path);
    if (name === WRITE.name) return sb.write(path, String(args.content ?? ''));
    return 'error: unknown tool';
  };
}

/** One breaker's attempt on one decoy, and our re-run of its claim. */
export async function breakUnit(d: DecoyUnit, model: string, open: () => Promise<Sandbox>, send: Send, brief = readFileSync(BRIEF, 'utf8'), suiteFailure: string | null = null): Promise<Omit<BreakRow, 'usd'>> {
  const m = parseModel(model);
  const loop = await withRetry(async (): Promise<LoopResult<Break>> => {
    const sb = await open();
    try { return await toolLoop(m, send, [brief, unitText(d, suiteFailure)], { tools: [RUN, READ, WRITE], submit: SUBMIT_BREAK, budget: BREAKER_BUDGET, handle: handler(sb), validate: (a) => validateBreak(a, d.unit.changed) }); } finally { await sb.close(); }
  });
  const row = { unit: d.unit.id, model, family: family(model), claim: loop.value, rerun: null, turns: loop.turns, tool_calls: loop.tool_calls, attempts: loop.attempts, note: loop.note };
  if (loop.outcome !== 'done') return { ...row, outcome: loop.outcome };
  if (!loop.value!.broken) return { ...row, outcome: 'no-break' };
  const again = await rerunBreak(loop.value!, open);
  return { ...row, rerun: again, outcome: again.reproduced ? 'reproduced' : 'disputed' };
}

const ANSWERED = new Set(['reproduced', 'reimplementation', 'disputed', 'no-break']);

export interface Decision {
  unit: string;
  rule: 'G1';
  kept: boolean;
  /** Kept with no reproduced break from any family. */
  strict: boolean;
  /** Every breaker answered (reproduced, disputed or no break). */
  complete: boolean;
  /** Breakers whose claim reproduced; both means dropped. */
  broken_by: string[];
  disputed: string[];
  /** Breakers that found no break, or whose reproduced claim failed the own-code check (reimplementation). */
  no_break: string[];
  reimplementation: string[];
  incomplete: Array<{ model: string; outcome: string }>;
  /** The changed lines the reproduced breaks name, when the decoy is kept: its CleanUnit break_zones. */
  zones: FileRanges[];
  /** Every attempt per breaker, in order, when there was more than one. */
  attempts: Record<string, string[]>;
  usd: Record<string, number | null>;
  usd_total: number;
}

/**
 * Rule G1 over one unit's attempts: per breaker the last answered attempt counts (else its last); dropped only when
 * every breaker reproduced. A reimplementation (a reproduced claim that fails the own-code check) counts as no break.
 */
const ASTRA_BREAKERS: ReadonlySet<string> = new Set([ASTRA, 'openai:gpt-6.2-astra', 'openai:gpt-6-astra']);

/** Resolve the two-family breaker roster for a recorded decoy replay without silently mixing Astra revisions. */
export function resolveBreakers(rows: readonly BreakRow[]): [string, string] {
  const astraModels = [...new Set(rows.map((r) => r.model).filter((m) => ASTRA_BREAKERS.has(m)))];
  if (astraModels.length > 1) throw new Error('HE-RPB-DECOY-001 decoy rows mix multiple Astra breaker models: ' + astraModels.sort().join(', '));
  return [astraModels[0] ?? ASTRA, NEON];
}

export function decide(unit: string, rows: readonly BreakRow[]): Decision {
  const breakers = resolveBreakers(rows);
  const models = [...new Set([...breakers, ...rows.map((r) => r.model)])];
  const counted = models.flatMap((m) => {
    const mine = rows.filter((r) => r.model === m);
    const pick = mine.filter((r) => ANSWERED.has(r.outcome)).at(-1) ?? mine.at(-1);
    return pick ? [pick] : [];
  });
  const by = (o: string) => counted.filter((r) => r.outcome === o).map((r) => r.model);
  const broken = by('reproduced');
  const kept = !breakers.every((m) => broken.includes(m));
  const zones = new Map<string, number[]>();
  if (kept) for (const r of counted) if (r.outcome === 'reproduced') zones.set(r.claim!.changed_file!, [...(zones.get(r.claim!.changed_file!) ?? []), r.claim!.changed_line!]);
  return { unit, rule: 'G1', kept, strict: kept && broken.length === 0, complete: breakers.every((m) => counted.some((r) => r.model === m && ANSWERED.has(r.outcome))), broken_by: broken, disputed: by('disputed'), no_break: [...by('no-break'), ...by('reimplementation')], reimplementation: by('reimplementation'),
    incomplete: counted.filter((r) => !ANSWERED.has(r.outcome)).map((r) => ({ model: r.model, outcome: r.outcome })),
    zones: [...zones].sort(([a], [b]) => a.localeCompare(b)).map(([file, lines]) => ({ file, ranges: [...new Set(lines)].sort((x, y) => x - y).map((l): [number, number] => [l, l]) })),
    attempts: Object.fromEntries(models.map((m) => [m, rows.filter((r) => r.model === m).map((r) => r.outcome)]).filter(([, a]) => a!.length > 1)),
    usd: Object.fromEntries(models.map((m) => [m, rows.some((r) => r.model === m && r.usd !== null) ? rows.filter((r) => r.model === m).reduce((n, r) => n + (r.usd ?? 0), 0) : null])), usd_total: rows.reduce((n, r) => n + (r.usd ?? 0), 0) };
}

/** The kept decoys as the suite's CleanUnit rows, with their break zones. */
export function keptUnits(units: readonly DecoyUnit[], decisions: readonly Decision[]): CleanUnit[] {
  const by = new Map(decisions.map((d) => [d.unit, d]));
  return units.flatMap((d) => {
    const x = by.get(d.unit.id);
    if (!x?.kept) return [];
    return [x.zones.length ? { ...d.unit, break_zones: x.zones } : d.unit];
  });
}

const short = (m: string) => (ASTRA_BREAKERS.has(m) ? 'Astra' : m === NEON ? 'Neon' : m);

/** The survival table: every decoy, both breakers' counted outcomes, the G1 decision and its zones. */
export function survivalTable(units: readonly DecoyUnit[], decisions: readonly Decision[], rows: readonly BreakRow[]): string {
  const [astra, neon] = resolveBreakers(rows);
  const by = new Map(decisions.map((d) => [d.unit, d]));
  const outcome = (unit: string, m: string) => {
    const mine = rows.filter((r) => r.unit === unit && r.model === m);
    return mine.length ? mine.map((r) => r.outcome).join(' then ') : 'not run';
  };
  const ds = units.map((u) => by.get(u.unit.id)).filter((x): x is Decision => !!x);
  const n = (f: (x: Decision) => boolean) => ds.filter(f).length;
  const out = [
    '| Decoy | Language | Astra | Neon | G1 decision | Break zones | Cost |',
    '|---|---|---|---|---|---|---|',
    ...units.filter((u) => by.has(u.unit.id)).map((u) => {
      const x = by.get(u.unit.id)!;
      const decision = !x.kept ? 'dropped (both reproduced)' : x.strict ? 'kept, strict' : 'kept, zone from ' + x.broken_by.map(short).join(' and ');
      return '| ' + u.unit.id.replace(/:decoy$/, '') + ' | ' + u.unit.language + ' | ' + outcome(u.unit.id, astra) + ' | ' + outcome(u.unit.id, neon) + ' | ' + decision + (x.complete ? '' : ' (incomplete)') + ' | '
        + (x.zones.map((z) => z.file + ':' + z.ranges.map(([s]) => s).join(',')).join('; ') || '-') + ' | $' + x.usd_total.toFixed(2) + ' |';
    }),
    '',
    ds.length + ' decoys: ' + n((x) => x.kept) + ' kept (' + n((x) => x.kept && !x.strict) + ' with a break zone, ' + n((x) => x.strict) + ' strict), ' + n((x) => !x.kept) + ' dropped. '
      + n((x) => !x.complete) + ' incomplete. Cost $' + ds.reduce((s, x) => s + x.usd_total, 0).toFixed(2) + ', $' + (ds.reduce((s, x) => s + x.usd_total, 0) / Math.max(1, ds.length)).toFixed(2) + ' per decoy.',
  ];
  return out.join('\n') + '\n';
}

function decideCmd(f: Map<string, string[]>, one: (k: string) => string): number {
  const all = JSON.parse(readFileSync(one('--units'), 'utf8')) as DecoyUnit[];
  const trees = new Map<string, Tree>();
  const treeOf = (d: DecoyUnit) => trees.get(d.unit.id) ?? trees.set(d.unit.id, cloneTree(join(one('--clones'), d.unit.repo.replace('/', '__') + '.git'), d.unit.head)).get(d.unit.id)!;
  const rows = checkRows((f.get('--breaks') ?? fail('decide needs --breaks')).flatMap((p) => readJsonl<BreakRow>(p)), new Map(all.map((d) => [d.unit.id, d])), treeOf);
  resolveBreakers(rows);
  const decisions = all.filter((d) => rows.some((r) => r.unit === d.unit.id)).map((d) => decide(d.unit.id, rows.filter((r) => r.unit === d.unit.id)));
  const table = survivalTable(all, decisions, rows);
  const out = resolve(one('--out'));
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'breaks.checked.jsonl'), rows.map((x) => JSON.stringify(x)).join('\n') + '\n');
  writeFileSync(join(out, 'decisions.jsonl'), decisions.map((x) => JSON.stringify(x)).join('\n') + '\n');
  writeFileSync(join(out, 'clean-units.json'), JSON.stringify(keptUnits(all, decisions), null, 2) + '\n');
  writeFileSync(join(out, 'survival.md'), '# Decoy survival under rule G1\n\n' + table);
  process.stdout.write(table);
  return 0;
}

// ---- the own-code check -------------------------------------------------------------------------------------------

/** The repository at the head, read from the local clone: its tracked files and their text. */
export interface Tree { files: ReadonlySet<string>; read(path: string): string }

export function cloneTree(clone: string, head: string): Tree {
  const files = new Set(git(clone, ['ls-tree', '-r', '--name-only', head]).out.split('\n').filter(Boolean));
  const cache = new Map<string, string>();
  return { files, read: (p) => { if (!cache.has(p)) cache.set(p, files.has(p) ? git(clone, ['show', head + ':' + p]).out : ''); return cache.get(p)!; } };
}

/** Whether a claim runs the repository's own code, with the evidence: what it imports or runs that the PR changed. */
export interface Exercise { ok: boolean; evidence: string[] }

const repoPath = (s: string) => s.replace(/^\/src\//, '').replace(/^(\.\/)+/, '');
const dirOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
function normalize(p: string): string {
  const out: string[] = [];
  for (const seg of p.split('/')) { if (seg === '..') out.pop(); else if (seg && seg !== '.') out.push(seg); }
  return out.join('/');
}
const JS_EXT = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '.vue', '.svelte', '.json'];
const langOfFile = (p: string): 'python' | 'js' | 'go' | 'rust' | null => (/\.py$/.test(p) ? 'python' : /\.([cm]?[jt]sx?|vue|svelte)$/.test(p) ? 'js' : /\.go$/.test(p) ? 'go' : /\.rs$/.test(p) ? 'rust' : null);

/** Files a piece of source imports, resolved in the tree. from is the importing file, or null for a command line. */
export function importsOf(text: string, from: string | null, tree: Tree): string[] {
  const base = from ? dirOf(from) : '';
  const lang = from ? langOfFile(from) : null;
  const out = new Set<string>();
  const ending = (cand: string) => { for (const f of tree.files) if (f === cand || f.endsWith('/' + cand)) out.add(f); };
  if (lang === null || lang === 'python') {
    const mods: Array<[string, string[]]> = [];
    const fromRe = lang === null
      ? /(?:^|;|\\n|-c[ \t]*\$?['"]|-c[ \t]+)[ \t]*from[ \t]+(\.*[\w.]*)[ \t]+import[ \t]+(?:\(([^)]*)\)|([\w*, \t]+))/gm
      : /(?:^|;)[ \t]*from[ \t]+(\.*[\w.]*)[ \t]+import[ \t]+(?:\(([^)]*)\)|([\w*, \t]+))/gm;
    const impRe = lang === null
      ? /(?:^|;|\\n|-c[ \t]*\$?['"]|-c[ \t]+)[ \t]*import[ \t]+([\w.]+(?:[ \t]+as[ \t]+\w+)?(?:[ \t]*,[ \t]*[\w.]+(?:[ \t]+as[ \t]+\w+)?)*)/gm
      : /(?:^|;)[ \t]*import[ \t]+([\w.]+(?:[ \t]+as[ \t]+\w+)?(?:[ \t]*,[ \t]*[\w.]+(?:[ \t]+as[ \t]+\w+)?)*)/gm;
    for (const m of text.matchAll(fromRe)) mods.push([m[1]!, (m[2] ?? m[3]!).split(/[\s,]+/).filter((x) => /^\w+$/.test(x))]);
    for (const m of text.matchAll(impRe)) for (const x of m[1]!.split(',')) mods.push([x.replace(/[ \t]+as[ \t]+\w+[ \t]*$/, '').trim(), []]);
    for (const m of text.matchAll(/(?:import_module|run_module|__import__)\(\s*['"]([\w.]+)['"]/g)) mods.push([m[1]!, []]);
    for (const m of text.matchAll(/import_module\(\s*['"](\.+[\w.]*)['"]\s*,\s*(?:package\s*=\s*)?['"]([\w.]+)['"]/g)) mods.push([m[2]! + '.' + m[1]!.replace(/^\.+/, ''), []]);
    for (const m of text.matchAll(/(?:spec_from_file_location|SourceFileLoader)\([^)]*['"]([^'"\n]+\.py)['"]/g)) { const p = repoPath(m[1]!); if (tree.files.has(p)) out.add(p); }
    for (const m of text.matchAll(/(?:^|\s)-m[ \t]+([\w.]+)/g)) mods.push([m[1]!, []]);
    for (const [mod, names] of mods) {
      const dots = /^\.*/.exec(mod)![0].length;
      const rest = mod.slice(dots).replace(/\./g, '/');
      if (dots) {
        let d = base;
        for (let i = 1; i < dots; i++) d = dirOf(d);
        const at = (x: string) => normalize((d ? d + '/' : '') + x);
        for (const c of [rest + '.py', rest + '/__init__.py', ...names.map((n) => (rest ? rest + '/' : '') + n + '.py')]) if (c !== '.py' && tree.files.has(at(c))) out.add(at(c));
        continue;
      }
      if (!rest) continue;
      for (const c of [rest + '.py', rest + '/__init__.py', ...names.map((n) => rest + '/' + n + '.py')]) ending(c);
    }
  }
  if (lang === null || lang === 'js') {
    const specs = [...text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"]([^'"\n]+)['"]/g)].map((m) => m[1]!);
    const pkgs = new Map<string, string>();
    for (const f of tree.files) if (/(^|\/)package\.json$/.test(f) && !f.includes('node_modules/')) { try { const n = JSON.parse(tree.read(f)).name; if (typeof n === 'string') pkgs.set(n, dirOf(f)); } catch { /* not JSON */ } }
    const tryPath = (p: string) => {
      const alts = [p, ...(/\.[cm]?js$/.test(p) ? [p.replace(/\.([cm]?)js$/, '.$1ts'), p.replace(/\.js$/, '.tsx')] : [])];
      for (const a of alts) for (const e of JS_EXT) for (const c of [a + e, a + '/index' + e]) if (tree.files.has(c)) { out.add(c); return true; }
      return false;
    };
    for (const s of specs) {
      if (s.startsWith('.')) { tryPath(normalize((base ? base + '/' : '') + s)); continue; }
      if (s.startsWith('/src/') || s.startsWith('/')) { tryPath(repoPath(s)); continue; }
      const alias = /^(?:@|~|#)\/(.+)$/.exec(s);
      if (alias) { if (!tryPath('src/' + alias[1])) tryPath(alias[1]!); continue; }
      const name = s.startsWith('@') ? s.split('/').slice(0, 2).join('/') : s.split('/')[0]!;
      const dir = pkgs.get(name);
      if (dir === undefined) continue;
      const sub = s.slice(name.length).replace(/^\//, '');
      const at = (x: string) => normalize((dir ? dir + '/' : '') + x);
      if (sub) { if (!tryPath(at(sub))) tryPath(at('src/' + sub)); continue; }
      let main = '';
      try { const j = JSON.parse(tree.read(at('package.json'))); main = typeof j.main === 'string' ? j.main : typeof j.module === 'string' ? j.module : ''; } catch { /* no package.json */ }
      if (!(main && tryPath(at(main)))) if (!tryPath(at('src/index'))) tryPath(at('index'));
    }
  }
  return [...out];
}

interface GoMod { dir: string; path: string }
const goMods = (tree: Tree): GoMod[] => [...tree.files].filter((f) => /(^|\/)go\.mod$/.test(f) && !f.startsWith('vendor/') && !f.includes('/vendor/')).flatMap((f) => { const m = /^module\s+(\S+)/m.exec(tree.read(f)); return m ? [{ dir: dirOf(f), path: m[1]! }] : []; });
const goImports = (text: string) => [...[...text.matchAll(/\bimport\s*\(([\s\S]*?)\)/g)].flatMap((b) => [...b[1]!.matchAll(/"([^"\n]+)"/g)].map((m) => m[1]!)), ...[...text.matchAll(/\bimport\s+(?:[\w.]+\s+)?"([^"\n]+)"/g)].map((m) => m[1]!)];
function goDir(imp: string, mods: GoMod[], tree: Tree): string | null {
  for (const m of mods) {
    const vendored = (m.dir ? m.dir + '/' : '') + 'vendor/' + imp;
    if ([...tree.files].some((f) => dirOf(f) === vendored && f.endsWith('.go'))) return vendored;
    if (imp === m.path) return m.dir;
    if (imp.startsWith(m.path + '/')) return normalize((m.dir ? m.dir + '/' : '') + imp.slice(m.path.length + 1));
  }
  return null;
}

interface Crate { dir: string; name: string }
const crates = (tree: Tree): Crate[] => [...tree.files].filter((f) => /(^|\/)Cargo\.toml$/.test(f)).flatMap((f) => { const m = /\[package\][\s\S]*?^\s*name\s*=\s*"([^"]+)"/m.exec(tree.read(f)); return m ? [{ dir: dirOf(f), name: m[1]! }] : []; });
const crateOf = (file: string, cs: Crate[]) => cs.filter((c) => !c.dir || file === c.dir || file.startsWith(c.dir + '/')).sort((a, b) => b.dir.length - a.dir.length)[0] ?? null;

const NOT_RUN = /^(cat|head|tail|grep|egrep|rg|sed|awk|less|more|wc|diff|ls|stat|file|sha256sum|md5sum|xxd)$/;
const RUNNABLE = /\.(py|[cm]?js|[cm]?ts|tsx|sh|bash|zsh|rb|pl)$/;
const EXEC_API = /\b(subprocess|execSync|execFileSync|spawnSync|spawn|execFile|child_process|exec\.Command|Command::new|os\.system|os\.popen|runpy|importlib|require\s*\(|import\s*\()/;

/**
 * The own-code check on a claim: its test file or command must import, require or run a file the PR changed, or a
 * repository module that imports one. Go counts a package (a changed .go file in an imported or tested package
 * directory, vendored or not), Rust a crate (a changed .rs file in the crate the test lives in, names with -p or uses).
 */
export function exercises(d: DecoyUnit, b: Break, tree: Tree): Exercise {
  const changed = new Set(d.unit.changed.map((f) => f.file));
  const evidence: string[] = [];
  const hit = (why: string) => evidence.push(why);
  const test = b.test_path ? repoPath(b.test_path) : null;
  const sources: Array<{ path: string | null; text: string }> = [{ path: null, text: b.command ?? '' }, ...(test ? [{ path: test, text: b.test_content ?? '' }] : [])];
  const entries = new Map<string, string>();
  for (const s of sources) for (const f of importsOf(s.text, s.path, tree)) entries.set(f, (s.path ?? 'the command') + ' imports ' + f);
  const cmdTokens = (b.command ?? '').split(/[\s;&|()<>"'=]+/).filter(Boolean);
  const runsSomething = cmdTokens.some((t) => /(^|\/)(python[\d.]*|node|bash|sh|zsh|tsx|ts-node|bun|deno|go|cargo|pytest|vitest|jest|mocha|npx|pnpm|yarn|npm|make|ruby|perl)$/.test(t));
  const cds = ['', ...cmdTokens.flatMap((t, i) => (cmdTokens[i - 1] === 'cd' ? [repoPath(t)] : []))];
  const inRepo = (t: string) => cds.map((c) => normalize((c ? c + '/' : '') + repoPath(t).replace(/::.*$/, ''))).find((f) => tree.files.has(f)) ?? null;
  cmdTokens.forEach((t, i) => { const f = inRepo(t); if (f && runsSomething && !NOT_RUN.test(cmdTokens[i - 1] ?? '') && !entries.has(f)) entries.set(f, 'the command runs ' + f); });
  if (test && EXEC_API.test(b.test_content ?? '')) for (const m of (b.test_content ?? '').matchAll(/['"\x60]([^'"\x60\n]+)['"\x60]/g)) { const f = repoPath(m[1]!); if (tree.files.has(f) && RUNNABLE.test(f) && !entries.has(f)) entries.set(f, test + ' runs ' + f); }
  if (cmdTokens.some((t) => /(^|\/)pytest$/.test(t))) for (const f of [...entries.keys(), ...(test ? [test] : [])]) for (let dir = dirOf(f); ; dir = dirOf(dir)) {
    const conf = (dir ? dir + '/' : '') + 'conftest.py';
    if (changed.has(conf)) hit('pytest loads ' + conf + ' for ' + f);
    if (!dir) break;
  }
  for (const c of changed) { const m = /(?:^|\/)([\w-]+)\.config\.[cm]?[jt]s$/.exec(c); if (m && cds.includes(dirOf(c)) && cmdTokens.some((t) => t === m[1] || t.endsWith('/' + m[1]))) hit('the command runs ' + m[1] + ', which loads ' + c); }
  for (const [f, why] of entries) if (changed.has(f)) hit(why);
  for (const [f, why] of entries) if (!changed.has(f)) for (const g of importsOf(tree.read(f), f, tree)) if (changed.has(g)) hit(why + ', which imports ' + g);
  const goChanged = new Set([...changed].filter((f) => f.endsWith('.go')).map(dirOf));
  if (goChanged.size) {
    const mods = goMods(tree);
    const pkgs = new Map<string, string>();
    if (test?.endsWith('.go')) pkgs.set(dirOf(test), test + ' is in package ' + (dirOf(test) || '.'));
    cmdTokens.forEach((t, i) => { if (/^\.\/[\w./-]*$/.test(t) && !t.endsWith('/...') && cmdTokens.slice(0, i).includes('go') && !pkgs.has(normalize(t.endsWith('.go') ? dirOf(repoPath(t)) : repoPath(t)))) pkgs.set(normalize(t.endsWith('.go') ? dirOf(repoPath(t)) : repoPath(t)), 'the command builds ' + t); });
    for (const s of sources) if (s.path === null || s.path.endsWith('.go')) for (const imp of goImports(s.text)) { const dir = goDir(imp, mods, tree); if (dir !== null && !pkgs.has(dir)) pkgs.set(dir, (s.path ?? 'the command') + ' imports ' + imp); }
    for (const [dir, why] of pkgs) if (goChanged.has(dir)) hit(why + ', a package the PR changed');
    for (const [dir, why] of pkgs) if (!goChanged.has(dir)) for (const f of tree.files) if (dirOf(f) === dir && f.endsWith('.go') && !f.endsWith('_test.go')) for (const imp of goImports(tree.read(f))) { const to = goDir(imp, mods, tree); if (to !== null && goChanged.has(to)) hit(why + ', whose ' + f + ' imports ' + imp + ', a package the PR changed'); }
  }
  const rsChanged = [...changed].filter((f) => f.endsWith('.rs'));
  if (rsChanged.length) {
    const cs = crates(tree);
    const hitCrates = new Set(rsChanged.map((f) => crateOf(f, cs)?.name).filter((x): x is string => !!x));
    const named = new Map<string, string>();
    if (test?.endsWith('.rs')) { const c = crateOf(test, cs); if (c) named.set(c.name, test + ' is in crate ' + c.name); }
    cmdTokens.forEach((t, i) => { if ((cmdTokens[i - 1] === '-p' || cmdTokens[i - 1] === '--package') && cs.some((c) => c.name === t)) named.set(t, 'the command tests crate ' + t); });
    for (const s of sources) for (const c of cs) if (new RegExp('\\b(?:use|extern crate)\\s+' + c.name.replace(/-/g, '_') + '\\b|\\b' + c.name.replace(/-/g, '_') + '::').test(s.text)) named.set(c.name, (s.path ?? 'the command') + ' uses crate ' + c.name);
    const bins = new Map<string, string>(cs.flatMap((c) => [[c.name, c.name] as [string, string], ...[...tree.read((c.dir ? c.dir + '/' : '') + 'Cargo.toml').matchAll(/\[\[bin\]\][^[]*?name\s*=\s*"([^"]+)"/g)].map((m) => [m[1]!, c.name] as [string, string])]));
    for (const s of sources) for (const m of s.text.matchAll(/target[}'"]?\/(?:debug|release)\/([\w-]+)/g)) { const c = bins.get(m[1]!); if (c) named.set(c, (s.path ?? 'the command') + ' runs the ' + m[1] + ' binary of crate ' + c); }
    for (const s of sources) for (const m of s.text.matchAll(/cargo\s+run\b[^\n;&|]*?(?:-p|--package|--bin)\s+([\w-]+)/g)) { const c = bins.get(m[1]!); if (c) named.set(c, (s.path ?? 'the command') + ' runs crate ' + c); }
    for (const [name, why] of named) if (hitCrates.has(name)) hit(why + ', a crate the PR changed');
    for (const [name, why] of named) if (!hitCrates.has(name)) { const c = cs.find((x) => x.name === name)!; const toml = tree.read((c.dir ? c.dir + '/' : '') + 'Cargo.toml'); for (const h of hitCrates) if (new RegExp('^\\s*' + h.replace(/[-]/g, '[-_]') + '\\s*=', 'm').test(toml)) hit(why + ', which depends on ' + h + ', a crate the PR changed'); }
  }
  return { ok: evidence.length > 0, evidence: [...new Set(evidence)] };
}

/** Reproduced claims that fail the own-code check become reimplementation (and a prior reimplementation whose rerun reproduced is restored when the check passes); every claim with a command gets its evidence. */
export function checkRows(rows: readonly BreakRow[], units: ReadonlyMap<string, DecoyUnit>, treeOf: (d: DecoyUnit) => Tree): BreakRow[] {
  return rows.map((r) => {
    const d = units.get(r.unit);
    if (!d || !r.claim?.broken || !r.claim.command) return r;
    const exercise = exercises(d, r.claim, treeOf(d));
    const outcome = r.outcome === 'reproduced' && !exercise.ok ? 'reimplementation'
      : r.outcome === 'reimplementation' && r.rerun?.reproduced && exercise.ok ? 'reproduced'
      : r.outcome;
    return { ...r, exercise, outcome };
  });
}

// ---- run --------------------------------------------------------------------------------------------------------------

async function run(f: Map<string, string[]>, one: (k: string) => string): Promise<number> {
  const all = JSON.parse(readFileSync(one('--units'), 'utf8')) as DecoyUnit[];
  const only = new Set(f.get('--only') ?? []);
  const hosts = f.get('--host') ?? fail('run needs --host (an ssh host for a Ubicloud VM with no keys)');
  const root = f.get('--root')?.[0] ?? '/home/ubi/rpb-decoy';
  const clones = one('--clones');
  const maxUsd = Number(f.get('--max-usd-per-decoy')?.[0] ?? MAX_USD_PER_DECOY);
  const out = resolve(one('--out'));
  mkdirSync(join(out, 'details'), { recursive: true });
  const decided = existsSync(join(out, 'decisions.jsonl')) ? readJsonl<Decision>(join(out, 'decisions.jsonl')) : [];
  const todo = all.filter((d) => (!only.size || only.has(d.unit.id)) && !decided.some((x) => x.unit === d.unit.id));
  const runId = one('--run-id');
  const brief = readFileSync(f.get('--brief')?.[0] ?? BRIEF, 'utf8');
  const breakers = f.get('--breaker') ?? [...BREAKERS];
  for (const m of breakers) if (!(BREAKERS as readonly string[]).includes(m)) fail('--breaker ' + m + ' is not one of ' + BREAKERS.join(', '));
  const proxy = await startProxy({ dir: out, ledger: resolve(one('--ledger')), leaseUsd: Number(one('--lease-usd')), runId, models: breakers });
  let n = 0, stopped: string | null = null;
  const spent = () => { const ds = [...decided].filter((x) => x.usd_total > 0 || x.complete); return { usd: ds.reduce((s, x) => s + x.usd_total, 0), n: ds.length }; };
  const log = (l: string) => process.stderr.write(new Date().toISOString() + ' decoy-break: ' + l + '\n');
  const q = todo.map((d, i) => ({ d, host: hosts[i % hosts.length]! }));
  try {
    await Promise.all(Array.from({ length: Math.min(Number(f.get('--concurrency')?.[0] ?? 4), q.length) }, async () => {
      while (q.length && !stopped) {
        const { d, host } = q.shift()!;
        const exec = sshExec(host);
        const dir = root + '/' + slug(d.unit.id);
        const box: Box = { dir, image: d.image, prelude: d.prelude + OFFLINE[d.lang] };
        log(d.unit.id + ': preparing on ' + host);
        const prep = await exec(['bash', '-c', prepareScript(d, dir)], undefined, INSTALL_SECONDS + 900);
        const install = Number(/RPB_INSTALL_EXIT=(\d+)/.exec(prep.out)?.[1] ?? -1);
        let suite: { code: number; out: string } | null = null;
        if (install === 0) {
          try { const sb = await decoySandbox(box, exec); try { suite = await sb.run(d.test, SUITE_SECONDS); } finally { await sb.close(); } } catch (e) { suite = { code: -1, out: (e as Error).message }; }
        }
        appendDurable(join(out, 'prepare.jsonl'), JSON.stringify({ unit: d.unit.id, host, dir, install, suite: suite?.code ?? null, at: new Date().toISOString() }));
        writeFileSync(join(out, 'details', slug(d.unit.id) + '.prepare.log'), prep.out.slice(-20_000) + '\n---- suite\n' + (suite?.out.slice(-20_000) ?? ''));
        log(d.unit.id + ': install ' + install + ', suite ' + (suite?.code ?? 'not run'));
        const offline = install === 0 && suite?.code !== 0 && f.has('--break-despite-suite');
        if (install !== 0 || (suite?.code !== 0 && !offline)) {
          const x: Decision = { ...decide(d.unit.id, []), complete: false, incomplete: [{ model: 'sandbox', outcome: install !== 0 ? 'install-failed' : 'suite-failed' }] };
          decided.push(x);
          appendDurable(join(out, 'decisions.jsonl'), JSON.stringify(x));
          continue;
        }
        const rows = await Promise.all(breakers.map(async (model): Promise<BreakRow> => {
          const key = 'decoy-break:' + runId + ':' + d.unit.id + ':' + model + ':' + Date.now().toString(36);
          const r = await metered(proxy, 's' + ++n, key, [model], (send) => breakUnit(d, model, () => decoySandbox(box, exec), send, brief, offline ? cut(suite!.out.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').slice(-3000), 3000) : null));
          const row: BreakRow = r.value ? checkRows([{ ...r.value, usd: r.usd }], new Map([[d.unit.id, d]]), () => cloneTree(join(clones, d.unit.repo.replace('/', '__') + '.git'), d.unit.head))[0]! : { unit: d.unit.id, model, family: family(model), outcome: 'failed', claim: null, rerun: null, turns: 0, tool_calls: 0, attempts: 0, note: r.error ?? 'no result', usd: r.usd };
          if (r.error && /lease|budget|cap/i.test(r.error)) stopped = 'stopped on ' + key + ': ' + r.error;
          appendDurable(join(out, 'breaks.jsonl'), JSON.stringify(row));
          writeFileSync(join(out, 'details', slug(d.unit.id) + '.' + family(model) + '.json'), JSON.stringify({ row, error: r.error }, null, 2) + '\n');
          log(d.unit.id + ': ' + model + ' ' + row.outcome + ', $' + (r.usd ?? 0).toFixed(3));
          return row;
        }));
        const x = { ...decide(d.unit.id, rows), ...(offline ? { suite_offline: 'failed' } : {}) };
        decided.push(x);
        appendDurable(join(out, 'decisions.jsonl'), JSON.stringify(x));
        await exec(['sudo', 'rm', '-rf', dir], undefined, 600);
        const s = spent();
        log(d.unit.id + ': ' + (x.kept ? 'kept' + (x.broken_by.length ? ', zone from ' + x.broken_by.join(', ') : '') : 'dropped by ' + x.broken_by.join(', ')) + ', $' + x.usd_total.toFixed(2) + '; mean $' + (s.usd / Math.max(1, s.n)).toFixed(2) + ' over ' + s.n);
        if (s.n && s.usd / s.n > maxUsd) stopped = 'the mean cost per decoy, $' + (s.usd / s.n).toFixed(2) + ' over ' + s.n + ', passed $' + maxUsd;
      }
    }));
  } finally { await stopProxy(proxy); }
  const s = spent();
  const kept = decided.filter((x) => x.kept).length;
  writeFileSync(join(out, 'run.json'), JSON.stringify({ version: 1, run_id: runId, units: all.length, decided: decided.length, kept, dropped: decided.length - kept, usd: s.usd, stopped, units_sha256: sha256(readFileSync(one('--units'))), brief_sha256: sha256(brief), breakers, budget: BREAKER_BUDGET }, null, 2) + '\n');
  console.log(decided.length + ' of ' + all.length + ' decided: ' + kept + ' kept, ' + (decided.length - kept) + ' dropped, $' + s.usd.toFixed(2) + (stopped ? '; stopped: ' + stopped : ''));
  return stopped ? 3 : 0;
}

function main(argv: string[]): Promise<number> {
  const f = new Map<string, string[]>();
  for (let i = 1; i < argv.length; i++) f.set(argv[i]!, [...(f.get(argv[i]!) ?? []), argv[++i] ?? fail(argv[i - 1] + ' needs a value')]);
  const one = (k: string) => f.get(k)?.[0] ?? fail('decoy-break needs ' + k);
  if (argv[0] === 'units') return units(f, one);
  if (argv[0] === 'run') return run(f, one);
  if (argv[0] === 'decide') return Promise.resolve(decideCmd(f, one));
  return fail('usage: decoy-break.ts units|run|decide ... (see the file head)');
}

if (import.meta.main) {
  main(process.argv.slice(2)).then((c) => process.exit(c), (e) => {
    process.stderr.write('decoy-break: ' + (e as Error).message + '\n');
    process.exit(e instanceof ScoreError ? 2 : 1);
  });
}
