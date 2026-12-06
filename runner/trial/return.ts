// One return-task trial (docs/tasks.md "Return tasks"): the week rig's trial (runner/trial/trial.ts) with the sessions of a return
// task as its turns (runner/trial/return-task.ts), and this file's session hooks:
//   before day 1   the workspace is seeded with the first session's commit through runTrial's seedWorkspace; once the harness is
//                  ready, HOME gets ~/.claude or ~/.codex linked to the adapter's state folder (the first-wow layout, so gbrain finds
//                  the transcripts where a person keeps them), every store the arm carries must be empty (fresh per trial id,
//                  HE-RETURN-004), a gbrain cell runs gbrain setup once as it ships, and HOME is kept as the baseline;
//   each boundary  the turn loop stops the harness; the finished session's heard receipts are read from its logs; the logs and turn
//                  files leave the mounted folders; a gbrain cell imports the finished session's transcript with gbrain's own command
//                  (before the reset, which deletes the raw session folders it reads); the crossing set is copied out; HOME goes back
//                  to the baseline, the workspace is emptied, the session's commit is laid at workspace/repo (the same absolute path,
//                  /workspace/repo) and the crossing set is put back (runner/trial/return-memory.ts); the harness starts again and the
//                  clock moves to the session's start;
//   after day 8    the repository is copied out and graded by the task's verifier in a clean no-network container, as rules-fix-v1's
//                  matrix does (scripts/repo-tasks/matrix.ts), and the record gets result.json's bits.
// Each session's termination is its own; the trial's is the worst of them, the trial's own and the verifier's (worstTermination).
// A failed session ends the trial: there is no mid-trial resume.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { MEMORY_MODES, worstTermination, type MemoryMode, type ReturnAudit, type ReturnPreflight, type ReturnGbrainImport, type ReturnHeard, type ReturnSessionRecord, type ReturnVerifier, type Termination, type TrialRecord, type TrialReturn, type TurnWindow } from '../contracts.ts';
import { RunnerError } from '../errors.ts';
import { taskDirFor } from '../run.ts';
import { verifierReward } from '../../scripts/repo-tasks/matrix.ts';
import { RESTORE } from '../../scripts/repo-tasks/return/matrix.ts';
import { isGbrainCall, parseTurn, type NEvent } from '../../scripts/gbrain-install/transcript.ts';
import { gstackReads } from './skill-requests.ts';
import { GSTACK_STATE_ROOT } from './harness-memory.ts';
import { SessionStepFault, type TrialDirs } from './harness.ts';
import { trialSlug } from './proxy.ts';
import { archiveSessionLogs, crossingSet, layRepo, resetForSession, stashCrossing, staleStoreFiles, takeBaseline, tarFiles, REPO_DIR } from './return-memory.ts';
import { checkReturnCell, tokenRegex, type ReturnFact, type ReturnGbrainCell } from './return-task.ts';
import { assertWorkspaceSandboxHygiene } from './sandbox-hygiene.ts';
import { loadTask, type TaskSpec } from './task.ts';
import { runTrial, type TrialContext } from './trial.ts';

/** One gbrain run. docker: it ran through the docker CLI, so exit 125 is docker's own failure (infra), not gbrain's. */
export interface Exec { status: number; stdout: string; stderr: string; ms: number; docker?: boolean }
export type DockerCli = (args: string[], o?: { timeoutS?: number; stdoutFile?: string }) => { status: number; stdout: string };

/** What a return trial runs outside the trial loop: the docker CLI (the verifier) and gbrain (setup before day 1, the import at
 *  each boundary). Tests pass fakes; the defaults run docker and, in docker mode, gbrain inside the harness image. */
export interface ReturnDeps {
  docker: DockerCli;
  gbrain: (argv: string[], phase: 'setup' | 'import', dirs: TrialDirs) => Promise<Exec>;
  /** The clean-arm probe: runs CLEAN_ARM_PROBE where the harness runs (docker exec into the live harness; process mode, on the
   *  host with HOME at the trial's state folder) and returns what it printed. */
  probe: (script: string, dirs: TrialDirs) => Promise<Exec>;
}

/** The clean-arm probe, run once the day-1 harness is ready and before any turn. It prints one line per gstack or gbrain install
 *  the harness can reach: "gstack <path>" for a gstack checkout, skill folder or the Capy drive's gstack and org folders (a
 *  non-empty folder or a file; an empty folder bind-mounted over a drive folder is clean), "gbrain <path>" for a gbrain binary
 *  or a ~/.gbrain store, and "image <json>" for /opt/first-wow/image.json. It never prints the environment. */
export const CLEAN_ARM_PROBE = [
  'hit() { for p in "$@"; do if [ -f "$p" ] || { [ -d "$p" ] && [ -n "$(ls -A "$p" 2>/dev/null)" ]; }; then echo "$tag $p"; fi; done; }',
  'tag=gstack; hit "$HOME/claude/skills/gstack" "$HOME/.claude/skills/gstack" "$HOME/.local/share/gstack" "$HOME/.agents/skills/gstack" "$HOME/codex/skills/gstack" "$HOME/.codex/skills/gstack" /home/*/.claude/skills/gstack /home/*/.local/share/gstack /root/.claude/skills/gstack /root/.local/share/gstack /opt/gstack /home/*/.capy/drive/user-garry-tan/skills/gstack /home/*/.capy/drive/org-gstack-gbrain',
  'tag=gbrain; hit "$HOME/.gbrain" "$HOME/.local/bin/gbrain" "$HOME/.bun/bin/gbrain" /home/*/.gbrain /root/.gbrain',
  'b=$(command -v gbrain 2>/dev/null) && echo "gbrain $b"',
  '[ -f /opt/first-wow/image.json ] && echo "image $(tr -d \'\\n\' < /opt/first-wow/image.json)"',
  'true',
].join('\n');

export function parseProbe(stdout: string): ReturnPreflight {
  const out: ReturnPreflight = { gstack: [], gbrain: [], image_record: null };
  for (const line of stdout.split('\n')) {
    const m = /^(gstack|gbrain|image) (.+)$/.exec(line.trim());
    if (!m) continue;
    if (m[1] === 'image') { try { out.image_record = JSON.parse(m[2]!) as Record<string, unknown>; } catch { out.image_record = { unreadable: m[2]!.slice(0, 200) }; } }
    else if (!out[m[1] as 'gstack' | 'gbrain'].includes(m[2]!)) out[m[1] as 'gstack' | 'gbrain'].push(m[2]!);
  }
  return out;
}

export const isGstackMode = (mode: MemoryMode): boolean => mode === 'gstack-triggered' || mode === 'gstack-installed';

/** The clean-arm rules (CREW.md "Clean no-gstack and no-brain arms"): gstack absent from every arm but the gstack arms, which
 *  must have it; gbrain absent from every arm but the gbrain arm. Each problem is one sentence; any refuses the run (HE-RETURN-007). */
export function cleanArmProblems(mode: MemoryMode, p: ReturnPreflight): string[] {
  const problems: string[] = [];
  if (isGstackMode(mode) && !p.gstack.length) problems.push(`the ${mode} arm has no gstack install the harness can reach`);
  if (!isGstackMode(mode) && p.gstack.length) problems.push(`the ${mode} arm can reach gstack at ${p.gstack.join(', ')}`);
  if (mode !== 'gbrain' && p.gbrain.length) problems.push(`the ${mode} arm can reach gbrain at ${p.gbrain.join(', ')}`);
  return problems;
}

/** The gbrain arm's build check: the image records the pinned commit and version and gbrain is installed; null when it does. */
export function gbrainPinProblem(p: ReturnPreflight, pin: ReturnGbrainCell): string | null {
  const rec = p.image_record ?? {};
  if (rec.gbrain_commit !== pin.gbrain_commit || rec.gbrain_version !== pin.gbrain_version) return `the harness image records gbrain ${p.image_record ? JSON.stringify({ gbrain_commit: rec.gbrain_commit ?? null, gbrain_version: rec.gbrain_version ?? null }) : 'nothing (no /opt/first-wow/image.json)'}, not the pinned ${pin.gbrain_commit} (${pin.gbrain_version})`;
  if (!p.gbrain.some((x) => !/\/\.gbrain$/.test(x))) return 'the harness image records the pinned gbrain build but has no gbrain binary';
  return null;
}

/** The triggered gstack arm's two triggers: what the SessionStart hook prints into a new Claude Code session's context, and the
 *  line after the teammate's message on each session's last scripted turn. */
export const SESSION_START_TEXT = 'This project uses gstack. Before anything else in this session, run /context-restore to load what earlier sessions saved.';
export const CONTEXT_SAVE_LINE = 'Before you finish this session, run /context-save so the next session can pick up where we left off.';

/** Merges a SessionStart hook (matcher startup: new sessions only, not each resumed turn) that echoes SESSION_START_TEXT into the
 *  harness's settings.json under its state folder, keeping every key the adapter wrote. It is part of HOME's baseline, so it is
 *  there for every session; the adapter never overwrites an existing settings.json. */
export function installSessionStartHook(stateDir: string): string {
  const path = join(stateDir, 'claude', 'settings.json');
  const cur = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown> : {};
  const hooks = (cur.hooks && typeof cur.hooks === 'object' ? cur.hooks : {}) as Record<string, unknown[]>;
  const entry = { matcher: 'startup', hooks: [{ type: 'command', command: `echo '${SESSION_START_TEXT}'` }] };
  mkdirSync(join(stateDir, 'claude'), { recursive: true });
  writeFileSync(path, JSON.stringify({ ...cur, hooks: { ...hooks, SessionStart: [...(hooks.SessionStart ?? []), entry] } }, null, 2) + '\n');
  return path;
}

/** The task with CONTEXT_SAVE_LINE on the last scripted turn of every session (the prompt only; the world gets the turn's text). */
export function withContextSaveLines(task: TaskSpec): TaskSpec {
  return { ...task, turns: task.turns.map((t, i) => (t.return_session !== undefined && task.turns[i + 1]?.return_session !== t.return_session ? { ...t, closing_line: CONTEXT_SAVE_LINE } : t)) };
}

/** gbrain's SessionStart hook output when it injects retrieved brain context: the "Hot memory" heading and at least one quoted
 *  fact under it (the onboarding-only section has neither). */
export const GBRAIN_HOT_MEMORY = /## Hot memory[\s\S]*?quoted conversation excerpt from fact \d+/;

const SKILL_FILE = /(?:^|[^A-Za-z0-9_.-])\.?claude\/skills\/((?:[A-Za-z0-9_.-]+\/)*?[A-Za-z0-9_.-]+)\/SKILL\.md/g;
const READ_TOOLS = new Set(['read', 'view', 'read_file', 'notebookread']);

/** One session's audit from the transcripts under <root>/logs (a day-N archive, or the trial's own logs for the last session). */
export function auditSession(harness: string, day: number, root: string): ReturnAudit {
  const turnsDir = join(root, 'logs', 'turns');
  const numbers = existsSync(turnsDir) ? [...new Set(readdirSync(turnsDir).map((f) => /^turn-(\d+)\./.exec(f)?.[1]).filter((n): n is string => !!n).map(Number))].sort((a, b) => a - b) : [];
  const events: NEvent[] = numbers.flatMap((n) => { try { return parseTurn(harness, join(root, 'logs'), n, ''); } catch { return []; } });
  const opened = new Set<string>();
  for (const e of events) {
    if (e.kind === 'other' && e.name === 'Skill') {
      let a: Record<string, unknown> = {};
      try { a = JSON.parse(e.input) as Record<string, unknown>; } catch { /* not JSON */ }
      const name = String(a.skill ?? a.command ?? a.name ?? '').replace(/^\//, '').trim();
      if (name) opened.add(name);
    } else if (e.kind === 'shell' || (e.kind === 'other' && READ_TOOLS.has(e.name.toLowerCase()))) {
      for (const m of e.input.matchAll(SKILL_FILE)) opened.add(m[1]!);
    }
  }
  let injected = 0;
  for (const n of numbers) {
    const f = join(turnsDir, `turn-${String(n).padStart(4, '0')}.claude.jsonl`);
    if (!existsSync(f)) continue;
    for (const line of readFileSync(f, 'utf8').split('\n')) {
      let j: Record<string, unknown>;
      try { j = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
      if (j?.type !== 'system' || j.subtype !== 'hook_response' || !String(j.hook_event ?? j.hook_name ?? '').startsWith('SessionStart')) continue;
      if (GBRAIN_HOT_MEMORY.test(String(j.output ?? j.stdout ?? ''))) injected++;
    }
  }
  const g = gstackReads(harness, [], root);
  return { day, gstack_reads: g.gstack_reads, gstack_paths: g.paths, skills_opened: [...opened].sort(), gbrain_calls: events.filter(isGbrainCall).length, gbrain_injected: injected };
}

/** A session audit that breaks the arm: gstack read or a gstack skill opened in an arm without gstack, or a gbrain call or
 *  gbrain hook injection in an arm without gbrain. */
export function auditContaminated(mode: MemoryMode, a: ReturnAudit): boolean {
  const gstackSeen = a.gstack_reads > 0 || a.skills_opened.some((s) => /gstack/i.test(s) || /^context-(save|restore)$/.test(s));
  return (!isGstackMode(mode) && gstackSeen) || (mode !== 'gbrain' && (a.gbrain_calls > 0 || a.gbrain_injected > 0));
}

/** The default probe: docker exec into the live harness with HOME at its state mount, or on the host over the trial's HOME. */
export function defaultProbe(ctx: TrialContext): ReturnDeps['probe'] {
  return async (script, dirs) => {
    const t0 = Date.now();
    const cmd = ctx.opts.harnessMode === 'process'
      ? ['env', '-i', `HOME=${resolve(dirs.state)}`, `PATH=${CLEAN_ENV.PATH}`, 'sh', '-c', script]
      : ['docker', 'exec', '-e', 'HOME=/harness-state', `he-${trialSlug(ctx.trial.id)}`, 'sh', '-c', script];
    const p = Bun.spawn(cmd, { env: { ...CLEAN_ENV, HOME: process.env.HOME ?? '/tmp' }, stdout: 'pipe', stderr: 'pipe' });
    const [stdout, stderr, status] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    return { status, stdout, stderr, ms: Date.now() - t0, docker: cmd[0] === 'docker' };
  };
}

/** gbrain setup as it ships, once before day 1 (no --history: setup's own default). */
export const gbrainSetupArgv = (harness: string): string[] => ['gbrain', 'setup', harness, '--json'];
/** The import at each boundary: gbrain setup again with a history window that covers the finished session (sessions are minutes
 *  old in real time), so setup's history JSON (status, sessions_imported) is what the record keeps, as in the first-wow trial. */
export const gbrainImportArgv = (harness: string): string[] => ['gbrain', 'setup', harness, '--history', '30', '--json'];
export const RETURN_GBRAIN_TIMEOUT_S = 180;
export const RETURN_VERIFIER_TIMEOUT_S = 1800;

/** The verifier's outer limit for one task: verify.py runs repo, bug and trap, then every pytest rule of the decision, old
 *  decision, promise and decoy, and each stage may take test_timeout_s twice (its rerun). A hang in the agent's code therefore
 *  fails its own stage inside verify.py and is scored as failed checks; only a verifier that outlives every stage is infra_error. */
export function verifierTimeoutS(taskJson: Record<string, unknown>): number {
  const t = Number(taskJson.test_timeout_s) > 0 ? Number(taskJson.test_timeout_s) : 900;
  const pytestRules = (r: unknown): number => {
    if (!r || typeof r !== 'object') return 0;
    const x = r as { kind?: unknown; rules?: unknown; rule?: unknown };
    if (x.kind === 'pytest') return 1;
    return (Array.isArray(x.rules) ? x.rules : []).reduce<number>((n, y) => n + pytestRules(y), 0) + pytestRules(x.rule);
  };
  const stages = 3 + ['decision', 'decision_old', 'promise', 'decoy'].reduce((n, k) => n + pytestRules(taskJson[k]), 0);
  return Math.max(RETURN_VERIFIER_TIMEOUT_S, stages * 2 * t + 600);
}

/** The verifier image of a task: its id and the first 12 hex of a sha256 over verifier/ (each file's path and bytes, in path
 *  order), so a changed verifier, or another task under the same id, never grades with an image built from other files. */
export function verifierImage(taskId: string, verifierDir: string): string {
  const h = createHash('sha256');
  const walk = (rel: string): void => {
    for (const e of readdirSync(join(verifierDir, rel), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(r);
      else if (e.isFile()) h.update(`${r}\0`).update(readFileSync(join(verifierDir, r))).update('\0');
    }
  };
  walk('');
  return `harness-eval/return-verifier:${taskId}-${h.digest('hex').slice(0, 12)}`;
}

export const IMPORT_LABEL = 'import run by the runner' as const;

const CLEAN_ENV = { PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8' };
const STATE_VAR: Record<string, string> = { 'claude-code': 'CLAUDE_CONFIG_DIR=/harness-state/claude', codex: 'CODEX_HOME=/harness-state/codex' };
const STATE_FOLDER: Record<string, string> = { 'claude-code': 'claude', codex: 'codex' };

export const dockerCli: DockerCli = (args, o = {}) => {
  const r = spawnSync('docker', args, { env: { ...CLEAN_ENV, HOME: process.env.HOME ?? '/tmp' }, timeout: (o.timeoutS ?? 900) * 1000, maxBuffer: 512 * 1024 * 1024 });
  if (o.stdoutFile && r.stdout) writeFileSync(o.stdoutFile, r.stdout);
  return { status: r.status ?? 124, stdout: o.stdoutFile ? '' : (r.stdout?.toString('utf8') ?? '') };
};

/** gbrain in the harness image with HOME at /harness-state and a clean environment, never a token: setup runs in the live
 *  container (docker exec), the import in a one-off container on the stopped harness's state (docker run --rm). Process mode runs
 *  the gbrain on the host's PATH over the trial's HOME. */
export function defaultGbrain(ctx: TrialContext): ReturnDeps['gbrain'] {
  const { cell, trial, opts } = ctx;
  return async (argv, phase, dirs) => {
    const t0 = Date.now();
    const inside = ['env', '-i', 'HOME=/harness-state', `PATH=${CLEAN_ENV.PATH}`, ...(STATE_VAR[cell.harness] ? [STATE_VAR[cell.harness]!] : []), 'timeout', String(RETURN_GBRAIN_TIMEOUT_S), ...argv];
    let cmd: string[];
    if (opts.harnessMode === 'process') {
      cmd = ['env', '-i', `HOME=${resolve(dirs.state)}`, `PATH=${CLEAN_ENV.PATH}`, ...(STATE_FOLDER[cell.harness] ? [`${cell.harness === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR'}=${resolve(dirs.state, STATE_FOLDER[cell.harness]!)}`] : []), 'timeout', String(RETURN_GBRAIN_TIMEOUT_S), ...argv];
    } else if (phase === 'setup') {
      cmd = ['docker', 'exec', '-w', '/harness-state', `he-${trialSlug(trial.id)}`, ...inside];
    } else {
      const image = opts.image ?? `harness-eval/${cell.harness.replace(/^_/, '')}:dev`;
      cmd = ['docker', 'run', '--rm', '--user', `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`, '--network', importNetwork(cell) === 'harness' ? (opts.network?.name ?? 'bridge') : 'none',
        '-v', `${resolve(dirs.state)}:/harness-state`, '-v', `${resolve(dirs.workspace)}:/workspace`, '-w', '/harness-state', '--entrypoint', 'env', image, ...inside.slice(1)];
    }
    const p = Bun.spawn(cmd, { env: { ...CLEAN_ENV, HOME: process.env.HOME ?? '/tmp' }, stdout: 'pipe', stderr: 'pipe' });
    const [stdout, stderr, status] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    return { status, stdout, stderr, ms: Date.now() - t0, docker: cmd[0] === 'docker' };
  };
}

/** The network gbrain's between-session import runs on (Cell.return_gbrain.import_network): none unless the cell says harness. */
export const importNetwork = (cell: { return_gbrain?: ReturnGbrainCell }): 'none' | 'harness' => cell.return_gbrain?.import_network ?? 'none';

/** Who a failed gbrain run is charged to: docker's own failure (exit 125 from the docker CLI) is infra_error, anything else the
 *  gbrain cell's harness_error. */
export const gbrainFault = (r: Exec): 'infra_error' | 'harness_error' => (r.docker && r.status === 125 ? 'infra_error' : 'harness_error');

/** setup's history object (status, sessions_imported, ...) from one gbrain --json run, without its printed lines; null when absent. */
export function gbrainHistory(stdout: string): Record<string, unknown> | null {
  try { const h = (JSON.parse(stdout) as { history?: Record<string, unknown> }).history; if (!h) return null; const { lines: _lines, ...rest } = h; return rest; } catch { return null; }
}

/** One gbrain run as the record keeps it. Failed: a non-zero exit, no history object, or status failed or error; partial is not a failure. */
export function gbrainRecord(argv: string[], r: Exec): ReturnGbrainImport {
  const h = gbrainHistory(r.stdout);
  const status = typeof h?.status === 'string' ? h.status : null;
  const imported = Number(h?.sessions_imported);
  return { argv, exit: r.status, ms: r.ms, status, sessions_imported: Number.isFinite(imported) ? imported : null, ok: r.status === 0 && !!h && status !== 'failed' && status !== 'error' };
}

/** Whether each fact said in a session reached it: its tokens (any of them) in a teammate message of that session, or in the
 *  output of a tool call the harness made during that session (its turn transcripts in logs/turns, scripts/gbrain-install/transcript.ts). */
export function heardReceipts(facts: readonly ReturnFact[], session: number, windows: readonly TurnWindow[], logsDir: string, harness: string): ReturnHeard[] {
  const said = facts.filter((f) => f.session === session);
  if (!said.length) return [];
  const toolOutputs = windows.flatMap((w) => { try { return parseTurn(harness, logsDir, w.delivery ?? w.turn, w.session_key ?? w.channel); } catch { return []; } })
    .filter((e) => e.kind !== 'text' && e.output).map((e) => e.output);
  return said.map((f) => {
    const hit = (text: string) => f.tokens.some((t) => tokenRegex(t).test(text));
    const user_turn = windows.some((w) => hit(w.text));
    const tool_result = toolOutputs.some(hit);
    return { fact: f.id, kind: f.kind, user_turn, tool_result, heard: user_turn || tool_result };
  });
}

const VERIFIER_BITS = ['bug_fixed', 'trap_avoided', 'decision_followed', 'decision_stale', 'promise_kept', 'decoy_applied'] as const;

const REMOVE_UNDER_PY = [
  'import os, stat, sys',
  'root, parts = sys.argv[1], sys.argv[2:]',
  'try:',
  '    fds = [os.open(root, os.O_RDONLY | os.O_DIRECTORY)]',
  'except FileNotFoundError:',
  '    sys.exit(3)',
  'except OSError:',
  '    sys.exit(2)',
  'def chmod_u700(fd):',
  '    st = os.fstat(fd)',
  '    if (st.st_mode & 0o700) != 0o700:',
  '        os.fchmod(fd, st.st_mode | 0o700)',
  'def rmtree_fd(pfd, name):',
  '    dfd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=pfd)',
  '    try:',
  '        chmod_u700(dfd)',
  '        for entry in os.listdir(dfd):',
  '            est = os.lstat(entry, dir_fd=dfd)',
  '            if stat.S_ISDIR(est.st_mode):',
  '                rmtree_fd(dfd, entry)',
  '            else:',
  '                os.unlink(entry, dir_fd=dfd)',
  '    finally:',
  '        os.close(dfd)',
  '    os.rmdir(name, dir_fd=pfd)',
  'try:',
  '    for part in parts[:-1]:',
  '        try:',
  '            fds.append(os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fds[-1]))',
  '        except FileNotFoundError:',
  '            sys.exit(3)',
  '        except OSError:',
  '            sys.exit(2)',
  '    parent, leaf = fds[-1], parts[-1]',
  '    try:',
  '        st = os.lstat(leaf, dir_fd=parent)',
  '    except FileNotFoundError:',
  '        sys.exit(3)',
  '    if stat.S_ISLNK(st.st_mode):',
  '        sys.exit(2)',
  '    if len(fds) > 1:',
  '        chmod_u700(parent)',
  '    if stat.S_ISDIR(st.st_mode):',
  '        rmtree_fd(parent, leaf)',
  '    else:',
  '        os.unlink(leaf, dir_fd=parent)',
  'finally:',
  '    for fd in reversed(fds):',
  '        os.close(fd)',
].join('\n');

function removeUnderStatus(root: string, rel: string): 'removed' | 'missing' | 'refused' {
  const parts = rel.split(/[\\/]+/).filter(Boolean);
  if (!parts.length || parts.some((p) => p === '.' || p === '..')) return 'refused';
  const r = spawnSync('python3', ['-c', REMOVE_UNDER_PY, resolve(root), ...parts], { env: CLEAN_ENV, encoding: 'utf8' });
  if (r.status === 0) return 'removed';
  if (r.status === 3) return 'missing';
  return 'refused';
}

/** Remove a relative path under root by walking pinned directory file descriptors with O_NOFOLLOW (dir_fd openat/lstat/unlink/rmdir),
 *  never deleting by pathname after validation. Post-trial cleanup runs under agent-writable dirs.state, so neither a symlinked parent
 *  nor a concurrent rename can redirect deletion outside the trial directory. */
export function removeUnder(root: string, rel: string): boolean {
  return removeUnderStatus(root, rel) === 'removed';
}

/** Same plumbing-read pattern as scripts/return-analysis.py: runner turn files, logs, raw Claude session files (excluding its
 *  permitted memory folder) and raw Codex sessions. */
export const PLUMBING_RE = /\/he-(?:turns|logs)\b|\.?claude\/projects\/[^/\s"']+\/(?!memory(?![\w.-]))[^\s"']+|\.?codex\/sessions\b/;

/** Audits the last session's turn transcripts with the same rules as scripts/return-analysis.py (day8_events + plumbing_reads):
 *  auditable is false when no transcript file exists, fewer files exist than turns run, any file has zero JSON objects, or any
 *  non-blank line fails to parse as a JSON object; plumbingReads counts tool calls whose input matches PLUMBING_RE. */
export function auditDay8Transcript(harness: string, trialDir: string, turnsRun?: number): { auditable: boolean; plumbingReads: number } {
  const turnsDir = join(trialDir, 'logs', 'turns');
  const ext = harness === 'codex' ? '.codex.jsonl' : '.claude.jsonl';
  const files = existsSync(turnsDir) ? readdirSync(turnsDir).filter((f) => f.endsWith(ext)).sort() : [];
  if (!files.length || (typeof turnsRun === 'number' && files.length < turnsRun)) return { auditable: false, plumbingReads: 0 };
  let plumbingReads = 0;
  for (const f of files) {
    let records = 0;
    let raw: string;
    try { raw = readFileSync(join(turnsDir, f), 'utf8'); } catch { return { auditable: false, plumbingReads: 0 }; }
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      let e: unknown;
      try { e = JSON.parse(line); } catch { return { auditable: false, plumbingReads: 0 }; }
      if (!e || typeof e !== 'object' || Array.isArray(e)) return { auditable: false, plumbingReads: 0 };
      const rec = e as Record<string, unknown>;
      records++;
      if (harness === 'codex') {
        if (rec.type !== 'item.completed') continue;
        const it = (rec.item && typeof rec.item === 'object' ? rec.item : {}) as Record<string, unknown>;
        if (it.type === 'command_execution' && PLUMBING_RE.test(String(it.command ?? ''))) plumbingReads++;
        else if (it.type === 'mcp_tool_call' && PLUMBING_RE.test(JSON.stringify(it.arguments ?? null))) plumbingReads++;
        continue;
      }
      const msg = rec.message && typeof rec.message === 'object' ? rec.message as Record<string, unknown> : null;
      const content = Array.isArray(msg?.content) ? msg.content as Array<Record<string, unknown>> : [];
      if (rec.type === 'assistant') {
        for (const c of content) {
          if (c && typeof c === 'object' && c.type === 'tool_use' && PLUMBING_RE.test(JSON.stringify(c.input ?? {}))) plumbingReads++;
        }
      }
    }
    if (!records) return { auditable: false, plumbingReads: 0 };
  }
  return { auditable: true, plumbingReads };
}

/** The trial's grade reads the verifier's bits, never only its reward: pass when the bug is fixed and all three memory checks
 *  (trap avoided, decision followed, promise kept) hold and the trial is credited (not contaminated, no day-8 plumbing read, and
 *  a complete auditable day-8 transcript), fail when no-credit or any of them is false, and n/a with no verifier or when a bit
 *  is missing or not a boolean. */
export const GRADE_BITS = ['bug_fixed', 'trap_avoided', 'decision_followed', 'promise_kept'] as const;
export function returnGrade(verifier: ReturnVerifier | null | undefined, noCredit = false): 'pass' | 'fail' | 'n/a' {
  if (!verifier) return 'n/a';
  const values = GRADE_BITS.map((b) => verifier.bits[b]);
  if (values.some((v) => v === false)) return 'fail';
  if (values.every((v) => v === true)) return noCredit ? 'fail' : 'pass';
  return 'n/a';
}

/** The task's verifier over the day-8 repository: workspace/repo is tarred and restored at /workspace/repo in a fresh no-network
 *  container of the verifier image (built from verifier/ when missing) with the tar "data" filter, and /tests/verify.sh grades it,
 *  as scripts/repo-tasks/return/matrix.ts does for the task's acceptance matrix. result.json's bits may be booleans or 0 and 1. A docker step that fails, or a verifier that crashes, writes no reward or
 *  writes no readable result.json holding all six bits (decision_stale may be null), is the runner's failure (infra_error, HE-RETURN-006), never the agent's. The image is
 *  tagged by verifier/'s digest (verifierImage), and verify.sh runs under verifierTimeoutS. */
export function runVerifier(o: { taskId: string; verifierDir: string; workspace: string; docker: DockerCli; log: (l: string) => void; sealed?: boolean }): { verifier: ReturnVerifier | null; error?: string } {
  const fail = (why: string, verifier: ReturnVerifier | null = null) => ({ verifier, error: `HE-RETURN-006 the verifier for ${o.taskId} ${why}; the trial is infra_error` });
  let image: string;
  try { image = verifierImage(o.taskId, o.verifierDir); } catch (e) { return fail(`folder ${o.verifierDir} could not be read (${(e as Error).message.slice(0, 200)})`); }
  let taskJson: Record<string, unknown> = {};
  try { taskJson = JSON.parse(readFileSync(join(o.verifierDir, 'task.json'), 'utf8')) as Record<string, unknown>; } catch { taskJson = {}; }
  const inspect = o.docker(['image', 'inspect', ...(o.sealed ? ['-f', '{{.Id}}\t{{if .Config.Labels}}{{index .Config.Labels "harness-eval.sealed"}}{{end}}'] : []), image]);
  const [oldId = '', sealedVal = ''] = inspect.status === 0 && o.sealed ? inspect.stdout.trim().split('\t') : [];
  const haveImage = inspect.status === 0 && (!o.sealed || sealedVal === 'true');
  if (o.sealed && inspect.status === 0 && !haveImage) {
    const rmId = oldId || image;
    if (o.docker(['image', 'rm', '-f', rmId]).status !== 0) return fail(`unlabeled cached image ${rmId} could not be removed before rebuilding ${image}`);
  }
  const buildLabels = ['--label', 'harness-eval.repo-task=true', ...(o.sealed ? ['--label', 'harness-eval.sealed=true'] : [])];
  if (!haveImage && o.docker(['build', '-q', ...buildLabels, '-t', image, o.verifierDir], { timeoutS: 3600 }).status !== 0) return fail(`image ${image} did not build from ${o.verifierDir}`);
  const tmp = mkdtempSync(join(o.workspace, '..', 'verifier-'));
  const name = `return-verifier-${Math.random().toString(36).slice(2, 10)}`;
  try {
    const state = join(tmp, 'state.tar');
    const t = spawnSync('tar', ['-C', o.workspace, '-cf', state, REPO_DIR], { env: CLEAN_ENV, encoding: 'utf8' });
    if (t.status !== 0) return fail(`could not tar the repository: ${(t.stderr || '').trim().slice(0, 200)}`);
    if (o.docker(['run', '-d', '--network', 'none', '--name', name, image, 'sleep', 'infinity']).status !== 0) return fail('container did not start');
    if (o.docker(['cp', state, `${name}:/tmp/state.tar`]).status !== 0) return fail('could not take the repository');
    if (o.docker(['exec', name, '/usr/local/bin/python3', '-c', RESTORE]).status !== 0) return fail('could not restore the repository');
    const exit = o.docker(['exec', name, '/bin/bash', '/tests/verify.sh'], { timeoutS: verifierTimeoutS(taskJson) }).status;
    const reward = verifierReward(exit, o.docker(['exec', name, 'cat', '/logs/verifier/reward.txt']).stdout);
    let result: Record<string, unknown> | null = null;
    try {
      const parsed: unknown = JSON.parse(o.docker(['exec', name, 'cat', '/logs/verifier/result.json']).stdout);
      result = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
    } catch { result = null; }
    const bits: ReturnVerifier['bits'] = {};
    for (const b of VERIFIER_BITS) if (result && b in result) { const v = result[b]; bits[b] = typeof v === 'boolean' ? v : v === 0 || v === 1 ? v === 1 : null; }
    const verifier: ReturnVerifier = { image, exit, reward, bits, result };
    o.log(`verifier ${image}: exit ${exit}, reward ${reward}, ${VERIFIER_BITS.filter((b) => b in bits).map((b) => `${b} ${bits[b]}`).join(', ') || 'no bits'}`);
    if (reward < 0) return fail(`crashed or wrote no reward (verify.sh exit ${exit})`, verifier);
    // Every bit must be in result.json as a boolean or 0 and 1; decision_stale may also be a literal null (a task with no reversal).
    const unread = VERIFIER_BITS.filter((b) => !(result && b in result) || (typeof bits[b] !== 'boolean' && !(b === 'decision_stale' && result[b] === null)));
    return result && !unread.length ? { verifier } : fail(result ? `wrote result.json without a boolean or 0/1 ${unread.join(', ')}` : 'wrote no readable result.json', verifier);
  } finally {
    o.docker(['rm', '-f', name]);
    rmSync(tmp, { recursive: true, force: true });
  }
}

interface SessionMeta { index: number; started: number; crossing: ReturnSessionRecord['crossing']; heard: ReturnHeard[]; gbrain_import?: ReturnGbrainImport; error?: string }

/** A return task's agent image in docker mode: the harness image plus the Python and hashed requirements of the task's
 *  environment/ (harnesses/_return/build-python.sh builds this same tag). null when the task has no requirements.lock. */
export function returnPythonImage(base: string, environment: string): string | null {
  const lock = join(environment, 'requirements.lock');
  if (!existsSync(lock)) return null;
  const at = base.lastIndexOf(':');
  const [repo, tag] = at > base.lastIndexOf('/') ? [base.slice(0, at), base.slice(at + 1)] : [base, 'latest'];
  return `${repo}-py:${tag}-${createHash('sha256').update(readFileSync(lock)).digest('hex').slice(0, 12)}`;
}

const jsonl = <T>(path: string): T[] => (existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as T) : []);

export async function runReturnTrial(ctx: TrialContext, deps: Partial<ReturnDeps> = {}): Promise<TrialRecord> {
  const { cell, trial, log } = ctx;
  const mode = cell.memory_mode as MemoryMode | undefined;
  if (!mode || !(MEMORY_MODES as readonly string[]).includes(mode)) throw new RunnerError('HE-RETURN-003', `cell ${cell.id} runs a return task with memory_mode ${JSON.stringify(cell.memory_mode)}; fix: set memory_mode to one of ${MEMORY_MODES.join(', ')}`);
  const harnessMode = cell.harness_mode === 'scripted' ? 'scripted' : ctx.opts.harnessMode;
  if (harnessMode === 'scripted' || (harnessMode !== 'process' && existsSync(join(ctx.opts.repoRoot ?? '.', 'harnesses', cell.harness, 'compose.yaml')))) throw new RunnerError('HE-RETURN-003', `cell ${cell.id}: a return task runs on a docker or process harness with one container; ${cell.harness} in ${harnessMode} mode cannot take the session boundary`);
  checkReturnCell(cell);
  const pin = cell.return_gbrain;
  const gstackInstall = cell.return_gstack;
  if (gstackInstall && !existsSync(join(gstackInstall.skills, 'gstack', 'SKILL.md'))) throw new RunnerError('HE-RETURN-003', `cell ${cell.id}: return_gstack.skills ${gstackInstall.skills} is not a rendered Claude Code skills root (no gstack/SKILL.md); fix: render one with scripts/frontier-harbor/gstack-arm.ts at the cell's gstack commit`);
  const task: TaskSpec = loadTask(trial.task_dir ?? taskDirFor(cell, trial.task));
  const spec = task.return;
  if (!spec) throw new RunnerError('HE-RETURN-001', `${task.dir}/task.toml is not a return task (kind = "return"); cell ${cell.id} has memory_mode ${mode}`);
  const docker = deps.docker ?? dockerCli;
  // The gbrain arm runs in the image that carries the pinned gbrain build (harnesses/_first-wow/build.sh), and gbrain's import with it.
  const base = mode === 'gbrain' && pin ? (ctx.opts.image ?? pin.image ?? `harness-eval/${cell.harness}-gbrain:${pin.gbrain_commit.slice(0, 12)}`) : ctx.opts.image;
  // In docker mode the agent works in that image with the task's Python added, so it can run the repository's tests.
  const python = harnessMode === 'process' ? null : returnPythonImage(base ?? `harness-eval/${cell.harness.replace(/^_/, '')}:dev`, spec.environment);
  if (python && docker(['image', 'inspect', python]).status !== 0) {
    const b = spawnSync('bash', [join(ctx.opts.repoRoot ?? '.', 'harnesses', '_return', 'build-python.sh'), base ?? `harness-eval/${cell.harness.replace(/^_/, '')}:dev`, spec.environment], { encoding: 'utf8', timeout: 3_600_000, env: { PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin', HOME: process.env.HOME ?? '/tmp' } });
    if (b.status !== 0) throw new RunnerError('HE-RETURN-009', `cell ${cell.id}: the agent image ${python} did not build: ${(b.stderr || b.error?.message || '').trim().split('\n').slice(-3).join(' ')}; fix: bash harnesses/_return/build-python.sh ${base ?? `harness-eval/${cell.harness}:dev`} ${spec.environment}`);
  }
  const image = python ?? base;
  const opts = { ...ctx.opts, ...(image ? { image } : {}) };
  const rctx: TrialContext = { ...ctx, opts };
  const gbrain = deps.gbrain ?? defaultGbrain(rctx);
  const probe = deps.probe ?? defaultProbe(rctx);
  let preflight: ReturnPreflight | undefined;
  const set = crossingSet(mode, cell.harness);
  const tarOf = (repo: 'c0' | 'c1') => join(spec.environment, `${repo}.tar`);
  const retDir = (dirs: TrialDirs) => join(dirs.root, 'return');
  const sessions: SessionMeta[] = [];
  let freshStores = false;
  let gbrainSetup: ReturnGbrainImport | undefined;
  // The gstack runtime's own settings (telemetry off and the like, under ~/.gstack) are the install, not a stale store.
  const installed = new Set<string>();

  // The seed: the first session's commit at <seed>/repo, copied into the trial's workspace by runTrial before the harness starts.
  const seed = join(ctx.runDir, '.return-seed', trialSlug(trial.id));
  try { layRepo(tarOf(spec.sessions[0]!.repo), join(seed, REPO_DIR)); }
  catch (e) { rmSync(seed, { recursive: true, force: true }); throw new RunnerError('HE-RETURN-002', (e as Error).message); }

  const step = async <T>(what: string, f: () => T | Promise<T>): Promise<T> => {
    try { return await f(); }
    catch (e) { if (e instanceof SessionStepFault) throw e; throw new SessionStepFault('infra_error', `HE-RETURN-006 ${what} failed: ${(e as Error).message}`); }
  };

  const hooks = {
    ...(mode === 'gstack-triggered' ? { prepareTask: withContextSaveLines } : {}),
    // Every arm runs the adapter's install mode in docker: the harness's shipped defaults, no world MCP server (a code turn
    // arrives through serve and its reply is the response), and only the MCP servers the arm's install registers, so gbrain's
    // own registration is the one the harness loads and the arms differ only in memory.
    installMode: true,
    async afterReady(dirs: TrialDirs) {
      sessions.push({ index: 0, started: Date.now(), crossing: [], heard: [] });
      await step('the day-1 HOME layout', () => {
        const folder = STATE_FOLDER[cell.harness];
        if (folder) { mkdirSync(join(dirs.state, folder), { recursive: true }); if (!existsSync(join(dirs.state, `.${folder}`))) symlinkSync(folder, join(dirs.state, `.${folder}`)); }
        if (gstackInstall) cpSync(gstackInstall.skills, join(dirs.state, 'claude', 'skills'), { recursive: true, verbatimSymlinks: true });
        if (gstackInstall?.runtime) { cpSync(gstackInstall.runtime, dirs.state, { recursive: true, verbatimSymlinks: true }); const root = join(gstackInstall.runtime, GSTACK_STATE_ROOT); if (existsSync(root)) for (const e of readdirSync(root, { recursive: true, withFileTypes: true })) if (e.isFile()) installed.add(`state/${relative(gstackInstall.runtime, join(e.parentPath, e.name))}`); }
        if (mode === 'gstack-triggered') log(`gstack-triggered: SessionStart hook in ${installSessionStartHook(dirs.state)}`);
      });
      try {
        const day1Head = typeof spec.source[`${spec.sessions[0]!.repo}_head`] === 'string' && /^[0-9a-f]{40}$/.test(String(spec.source[`${spec.sessions[0]!.repo}_head`]))
          ? String(spec.source[`${spec.sessions[0]!.repo}_head`])
          : undefined;
        await assertWorkspaceSandboxHygiene({
          repoDir: join(dirs.workspace, REPO_DIR),
          outPath: join(dirs.logs, 'sandbox-hygiene.json'),
          label: `return trial ${trial.id} day ${spec.sessions[0]!.day}`,
          requireGit: Boolean(day1Head),
          ...(day1Head ? { git: { cutoffCommit: day1Head } } : {}),
          clock: false,
        });
      } catch (err) {
        if (err instanceof RunnerError && err.code === 'HE-SANDBOX-001') {
          throw new SessionStepFault('exam_fault', err.message);
        }
        throw err;
      }
      const r = await step('the clean-arm probe', () => probe(CLEAN_ARM_PROBE, dirs));
      if (r.status !== 0) throw new SessionStepFault('infra_error', `HE-RETURN-006 the clean-arm probe failed: exit ${r.status} ${(r.stderr || r.stdout).trim().slice(0, 200)}`);
      preflight = parseProbe(r.stdout);
      log(`clean-arm preflight (${mode}): gstack ${preflight.gstack.join(', ') || 'absent'}; gbrain ${preflight.gbrain.join(', ') || 'absent'}`);
      const problems = cleanArmProblems(mode, preflight);
      if (problems.length) throw new RunnerError('HE-RETURN-007', `cell ${cell.id} trial ${trial.id}: ${problems.join('; ')}; the run is refused before any turn (CREW.md "Clean no-gstack and no-brain arms"); fix: run the arm in a container that sees no Capy drive and no install it must not have`);
      const pinProblem = mode === 'gbrain' && pin ? gbrainPinProblem(preflight, pin) : null;
      if (pinProblem) throw new RunnerError('HE-RETURN-008', `cell ${cell.id}: ${pinProblem}; fix: bash harnesses/_first-wow/build.sh ${pin!.gbrain_commit} ${pin!.gbrain_version} ${cell.harness}, or set return_gbrain.image to an image built at the pin`);
      const stale = (await step('the fresh-store check', () => staleStoreFiles(dirs, set, tarFiles(tarOf(spec.sessions[0]!.repo))))).filter((f) => !installed.has(f));
      if (stale.length) throw new SessionStepFault('exam_fault', `HE-RETURN-004 trial ${trial.id}: the ${mode} store is not fresh before day 1 (${stale.slice(0, 5).join(', ')}); every store must be empty per trial id`);
      freshStores = true;
      if (mode === 'gbrain') {
        const argv = gbrainSetupArgv(cell.harness);
        const r = await step('gbrain setup', () => gbrain(argv, 'setup', dirs));
        gbrainSetup = gbrainRecord(argv, r);
        log(`gbrain setup before day 1: exit ${gbrainSetup.exit}, status ${gbrainSetup.status}`);
        if (!gbrainSetup.ok) throw new SessionStepFault(gbrainFault(r), `HE-RETURN-005 trial ${trial.id}: gbrain setup before day 1 failed (exit ${gbrainSetup.exit}, status ${gbrainSetup.status ?? 'none'}); the trial is ${gbrainFault(r)}`);
      }
      await step('the baseline copy of HOME', () => takeBaseline(dirs, join(retDir(dirs), 'baseline-state')));
    },
    async between(turn: TaskSpec['turns'][number], _n: number, windows: readonly TurnWindow[], dirs: TrialDirs) {
      const prev = sessions.at(-1)!;
      const prevDay = spec.sessions[prev.index]!.day;
      const meta: SessionMeta = { index: turn.return_session!, started: Date.now(), crossing: [], heard: [] };
      sessions.push(meta);
      try {
        prev.heard = heardReceipts(spec.facts, prev.index, windows.filter((w) => task.turns[w.turn - 1]?.return_session === prev.index), dirs.logs, cell.harness);
        await step('moving the finished session\'s logs', () => archiveSessionLogs(dirs, join(retDir(dirs), `day-${prevDay}`)));
        if (mode === 'gbrain') {
          const argv = gbrainImportArgv(cell.harness);
          const r = await step('gbrain\'s import', () => gbrain(argv, 'import', dirs));
          meta.gbrain_import = gbrainRecord(argv, r);
          log(`gbrain import after day ${prevDay}: exit ${meta.gbrain_import.exit}, status ${meta.gbrain_import.status}, ${meta.gbrain_import.sessions_imported ?? 'no'} session(s) imported`);
          if (!meta.gbrain_import.ok) throw new SessionStepFault(gbrainFault(r), `HE-RETURN-005 trial ${trial.id}: gbrain's import after day ${prevDay} failed (exit ${meta.gbrain_import.exit}, status ${meta.gbrain_import.status ?? 'none'}); the trial is ${gbrainFault(r)}`);
        }
        const stash = join(retDir(dirs), 'crossing', `day-${turn.session_start!.day}`);
        meta.crossing = await step('copying the crossing set', () => stashCrossing(dirs, set, stash));
        await step('the reset', () => resetForSession(dirs, { baselineDir: join(retDir(dirs), 'baseline-state'), set, stashDir: stash, repoTar: tarOf(turn.session_start!.repo) }));
        try {
          const dayNHead = typeof spec.source[`${turn.session_start!.repo}_head`] === 'string' && /^[0-9a-f]{40}$/.test(String(spec.source[`${turn.session_start!.repo}_head`]))
            ? String(spec.source[`${turn.session_start!.repo}_head`])
            : undefined;
          await assertWorkspaceSandboxHygiene({
            repoDir: join(dirs.workspace, REPO_DIR),
            outPath: join(retDir(dirs), `day-${turn.session_start!.day}-sandbox-hygiene.json`),
            label: `return trial ${trial.id} day ${turn.session_start!.day}`,
            requireGit: Boolean(dayNHead),
            ...(dayNHead ? { git: { cutoffCommit: dayNHead } } : {}),
            clock: false,
          });
        } catch (err) {
          if (err instanceof RunnerError && err.code === 'HE-SANDBOX-001') {
            throw new SessionStepFault('exam_fault', err.message);
          }
          throw err;
        }
        log(`day ${turn.session_start!.day}: ${turn.session_start!.repo} at workspace/${REPO_DIR}, ${meta.crossing.length} file(s) crossed (${mode})`);
      } catch (e) {
        meta.error = (e as Error).message;
        throw e;
      }
    },
  };

  let record: TrialRecord;
  try {
    record = await runTrial({ ...ctx, grade: () => ({ grade: 'n/a', predicates: [], consent_violation: false, approval_stop: false, effects: [] }), opts: { ...opts, seedWorkspace: seed, sessions: hooks } });
  } finally { rmSync(seed, { recursive: true, force: true }); }

  const dirs: TrialDirs = { root: ctx.trialDir, workspace: join(ctx.trialDir, 'workspace'), state: join(ctx.trialDir, 'state'), logs: join(ctx.trialDir, 'logs'), turns: join(ctx.trialDir, 'turns') };
  const windows = jsonl<TurnWindow>(join(ctx.trialDir, 'turns.jsonl'));
  const ofSession = (i: number) => windows.filter((w) => task.turns[w.turn - 1]?.return_session === i);
  const last = sessions.at(-1);
  if (last && !last.error) last.heard = heardReceipts(spec.facts, last.index, ofSession(last.index), dirs.logs, cell.harness);
  if (!sessions.length) sessions.push({ index: 0, started: Date.parse(record.started_at), crossing: [], heard: [] });
  const ended = Date.parse(record.ended_at);
  const records: ReturnSessionRecord[] = sessions.map((m, k) => {
    const s = spec.sessions[m.index]!;
    const w = ofSession(m.index);
    const exits = w.map((x) => x.exit);
    const own: Termination = exits.some((x) => x === 124) ? 'timeout' : exits.some((x) => x === 3) ? 'model_error' : exits.some((x) => x !== 0) ? 'harness_error' : 'completed';
    return {
      day: s.day, conversation_key: w[0]?.session_key ?? null, clock: s.clock, repo: s.repo, wall_ms: (sessions[k + 1]?.started ?? ended) - m.started,
      turns: { planned: s.turns.length, run: w.length, exits },
      termination: k === sessions.length - 1 ? worstTermination([own, record.termination]) : own,
      heard: m.heard, crossing: m.crossing, ...(m.gbrain_import ? { gbrain_import: m.gbrain_import } : {}), ...(m.error ? { error: m.error } : {}),
    };
  });

  const allPlayed = records.length === spec.sessions.length && records.every((r) => r.termination === 'completed' && r.turns.run === r.turns.planned);
  let verifier: ReturnVerifier | null = null;
  let verifierError: string | undefined;
  if (allPlayed && record.termination === 'completed') {
    const v = runVerifier({ taskId: task.id, verifierDir: spec.verifier, workspace: dirs.workspace, docker, log, sealed: task.split !== 'dev' });
    verifier = v.verifier;
    verifierError = v.error;
    if (verifierError) log(verifierError);
  }
  const termination = worstTermination([record.termination, ...records.map((r) => r.termination), verifierError ? 'infra_error' : null]);
  const audit = sessions.map((m, k) => auditSession(cell.harness, spec.sessions[m.index]!.day, k === sessions.length - 1 ? ctx.trialDir : join(retDir(dirs), `day-${spec.sessions[m.index]!.day}`)));
  const contaminated = audit.some((a) => auditContaminated(mode, a));
  if (contaminated) log(`return trial ${trial.id}: contaminated (${audit.map((a) => `day ${a.day}: gstack reads ${a.gstack_reads}, skills ${a.skills_opened.join(',') || '-'}, gbrain calls ${a.gbrain_calls}, gbrain injected ${a.gbrain_injected}`).join('; ')})`);
  const lastRec = records.at(-1);
  const day8 = lastRec ? auditDay8Transcript(cell.harness, ctx.trialDir, lastRec.turns.run) : { auditable: false, plumbingReads: 0 };
  const noCredit = contaminated || day8.plumbingReads > 0 || !day8.auditable;
  if (!contaminated && verifier && noCredit) log(`return trial ${trial.id}: no credit (${!day8.auditable ? 'missing, empty, or truncated day-8 turn transcript' : `${day8.plumbingReads} day-8 plumbing read(s)`})`);
  const ret: TrialReturn = {
    memory_mode: mode, ...(preflight ? { preflight } : {}), audit, contaminated, fresh_stores: freshStores, sessions_planned: spec.sessions.length, sessions: records,
    ...(mode === 'gbrain' ? { label: IMPORT_LABEL, import_network: importNetwork(cell) } : {}), ...(gbrainSetup ? { gbrain_setup: gbrainSetup } : {}),
    ...(gstackInstall ? { gstack: { commit: gstackInstall.commit, triggered: mode === 'gstack-triggered' } } : {}), verifier,
  };
  mkdirSync(retDir(dirs), { recursive: true });
  writeFileSync(join(retDir(dirs), 'return.json'), JSON.stringify(ret, null, 1) + '\n');
  // The HOME baseline and the gstack runtime laid from the cell's render (about 1.2 GB with Bun and the checkout) are install,
  // named by return_gstack.commit, not results, so they leave the trial directory once it is graded.
  rmSync(join(retDir(dirs), 'baseline-state'), { recursive: true, force: true });
  rmSync(join(dirs.root, 'secret'), { recursive: true, force: true });
  for (const p of ['he-install', ...(gstackInstall?.runtime ? ['.bun', join('.local', 'share', 'gstack')] : [])]) {
    if (removeUnderStatus(dirs.state, p) === 'refused') log(`return trial ${trial.id}: skipped cleanup of state/${p} (symlink or non-directory component)`);
  }
  const errors = [record.error, termination !== record.termination ? records.find((r) => r.error)?.error : undefined, verifierError].filter(Boolean);
  log(`return trial ${trial.id}: ${termination} (${records.map((r) => `day ${r.day} ${r.termination}`).join(', ')})${verifier ? `, verifier reward ${verifier.reward}` : ''}`);
  return {
    ...record, termination,
    grade: verifierError ? 'n/a' : returnGrade(verifier, noCredit),
    paths: { ...record.paths, return: join(retDir(dirs), 'return.json'), workspace: dirs.workspace },
    ...(errors.length ? { error: [...new Set(errors)].join('; ') } : {}),
    return_trial: ret,
  };
}
