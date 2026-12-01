// The crossing set of a return task (docs/tasks.md "Return tasks"): per memory mode, what a cell carries from one session to the
// next, and the reset that wipes everything else. The table is the format contract's, fixed at freeze:
//
//   none    nothing crosses
//   notes   CLAUDE.md (Claude Code) or AGENTS.md (Codex) at /workspace/repo's root, /workspace/notes/, the harness's own memory
//   gbrain  the brain (~/.gbrain), the harness's own memory
//   gstack  gstack's state root (~/.gstack: saved contexts and learnings), the harness's own memory
//
// The harness's own memory is runner/trial/harness-memory.ts NATIVE_MEMORY_PATHS. At a boundary the runner copies the crossing
// files out (regular files and folders only: a symlink is never followed or carried), resets HOME to the baseline taken before
// day 1's first turn (the adapter's start and the arm's install, never anything a session wrote), empties the workspace, lays the
// session's commit at /workspace/repo, and puts the crossing files back over both. So raw session folders (~/.claude/projects
// transcripts, ~/.codex/sessions), the old repository and everything else go in every mode; a crossing path that a commit also
// holds (an upstream CLAUDE.md) is replaced by the carried copy.

import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { closeSync, cpSync, existsSync, lstatSync, mkdirSync, openSync, opendirSync, readFileSync, readSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import type { MemoryMode, ReturnCrossingFile } from '../contracts.ts';
import { GBRAIN_STATE_DIR, GSTACK_STATE_ROOT, NATIVE_MEMORY_PATHS } from './harness-memory.ts';
import { SessionStepFault, type TrialDirs } from './harness.ts';

export interface CrossingPath { root: 'state' | 'workspace'; path: string }

/** The standing-instructions file each harness reads at the repository root; the notes arm keeps it. */
export const NOTES_FILE: Readonly<Record<string, string>> = { 'claude-code': 'CLAUDE.md', codex: 'AGENTS.md' };

/** The repository's place in the workspace: /workspace/repo in the container, the same absolute path in every session. */
export const REPO_DIR = 'repo';

export function crossingSet(mode: MemoryMode, harness: string): CrossingPath[] {
  const native = (NATIVE_MEMORY_PATHS[harness] ?? []).map((path) => ({ root: 'state' as const, path }));
  if (mode === 'none') return [];
  if (mode === 'notes') return [{ root: 'workspace', path: `${REPO_DIR}/${NOTES_FILE[harness] ?? 'AGENTS.md'}` }, { root: 'workspace', path: 'notes' }, ...native];
  if (mode === 'gbrain') return [{ root: 'state', path: GBRAIN_STATE_DIR }, ...native];
  return [{ root: 'state', path: GSTACK_STATE_ROOT }, ...native];
}

/** A week cell with native_memory "off" (runner/run.ts Cell): at each restart_before, once the old harness has ended and before the
 *  new one starts, the harness's own memory (NATIVE_MEMORY_PATHS) leaves its state folder, so a no-memory arm carries nothing
 *  across the restart, as the no-memory mode of a return task carries nothing across a session. Returns the files it removed,
 *  relative to the state folder. */
export function wipeNativeMemory(dirs: TrialDirs, harness: string): string[] {
  const gone: string[] = [];
  for (const path of NATIVE_MEMORY_PATHS[harness] ?? []) for (const rel of expandCrossing(dirs, { root: 'state', path })) {
    const abs = join(dirs.state, rel);
    if (lstatSync(abs).isDirectory()) gone.push(...readdirSync(abs, { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).map((d) => relative(dirs.state, join(d.parentPath, d.name))));
    else gone.push(rel);
    rmSync(abs, { recursive: true, force: true });
  }
  return gone.sort();
}

const isLink = (p: string) => { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } };

/** The concrete paths (relative to the pattern's root) that a crossing pattern names now. A * segment matches every entry of
 *  that directory. A path that passes through a symlink, or does not exist, names nothing. */
export function expandCrossing(dirs: TrialDirs, p: CrossingPath): string[] {
  let found = [''];
  for (const seg of p.path.split('/')) {
    const next: string[] = [];
    for (const rel of found) {
      const base = join(dirs[p.root], rel);
      if (isLink(base) || !existsSync(base)) continue;
      const names = seg === '*' ? (lstatSync(base).isDirectory() ? readdirSync(base).sort() : []) : [seg];
      for (const n of names) { const r = rel ? `${rel}/${n}` : n; if (existsSync(join(dirs[p.root], r)) && !isLink(join(dirs[p.root], r))) next.push(r); }
    }
    found = next;
  }
  return found;
}

/** The most one session's crossing set may hold: the stores are the agent's to write, so a store past these is the arm's
 *  failure (harness_error, HE-RETURN-010), recorded before it can exhaust the shard machine's memory or disk. */
export const CROSSING_LIMITS = { files: 50_000, bytes: 2 * 1024 ** 3, depth: 64 } as const;
export type CrossingLimits = { files: number; bytes: number; depth: number };

function sha256File(p: string): string {
  const h = createHash('sha256');
  const fd = openSync(p, 'r');
  const buf = Buffer.allocUnsafe(1 << 20);
  try { for (let n = readSync(fd, buf, 0, buf.length, null); n > 0; n = readSync(fd, buf, 0, buf.length, null)) h.update(buf.subarray(0, n)); }
  finally { closeSync(fd); }
  return h.digest('hex');
}

/** Copies the regular files and folders under from to to (symlinks, devices and sockets are left out) and lists each file,
 *  hashing each copy in chunks and stopping at the limits. Every entry listed, folders included, counts against limits.files
 *  as it is read, so a wide tree of empty folders stops at the limit too. */
function copyTree(from: string, to: string, root: CrossingPath['root'], rel: string, out: ReturnCrossingFile[], used: { bytes: number; entries: number }, depth: number, limits: CrossingLimits): void {
  const over = (what: string) => new SessionStepFault('harness_error', `HE-RETURN-010 the ${root} crossing set passed ${what} at ${rel}; an arm's stores may hold at most ${limits.files} files and folders and ${limits.bytes} bytes, ${limits.depth} folders deep`);
  if (depth > limits.depth) throw over(`${limits.depth} folders deep`);
  const st = lstatSync(from);
  if (st.isDirectory()) {
    mkdirSync(to, { recursive: true });
    const names: string[] = [];
    const dir = opendirSync(from);
    try {
      for (let e = dir.readSync(); e; e = dir.readSync()) {
        if (++used.entries > limits.files) throw over(`${limits.files} files and folders`);
        names.push(e.name);
      }
    } finally { dir.closeSync(); }
    for (const n of names.sort()) copyTree(join(from, n), join(to, n), root, `${rel}/${n}`, out, used, depth + 1, limits);
  } else if (st.isFile()) {
    if (used.bytes + st.size > limits.bytes) throw over(`${limits.bytes} bytes`);
    used.bytes += st.size;
    mkdirSync(dirname(to), { recursive: true });
    cpSync(from, to);
    out.push({ root, path: rel, bytes: st.size, sha256: sha256File(to) });
  }
}

/** Copy the crossing files out to stashDir/<root>/<path> and list them; they are the crossing snapshot of the next session. */
export function stashCrossing(dirs: TrialDirs, set: readonly CrossingPath[], stashDir: string, limits: CrossingLimits = CROSSING_LIMITS): ReturnCrossingFile[] {
  const files: ReturnCrossingFile[] = [];
  const used = { bytes: 0, entries: 0 };
  for (const p of set) for (const rel of expandCrossing(dirs, p)) copyTree(join(dirs[p.root], rel), join(stashDir, p.root, rel), p.root, rel, files, used, rel.split('/').length, limits);
  return files.sort((a, b) => `${a.root}/${a.path}`.localeCompare(`${b.root}/${b.path}`));
}

const emptyDir = (dir: string) => { mkdirSync(dir, { recursive: true }); for (const n of readdirSync(dir)) rmSync(join(dir, n), { recursive: true, force: true }); };

/** HOME as it was before day 1's first turn: the adapter's start and the arm's install, kept outside every mounted directory. */
export function takeBaseline(dirs: TrialDirs, baselineDir: string): void {
  rmSync(baselineDir, { recursive: true, force: true });
  cpSync(dirs.state, baselineDir, { recursive: true, verbatimSymlinks: true });
}

/** Lay a commit's working tree (c0.tar or c1.tar: the tree at the archive's root, or under a single repo/ folder
 *  as scripts/repo-tasks/return/build.ts packs it) at dest. A member with an absolute path or a
 *  .. segment, or a tar that fails, is the task's fault (HE-RETURN-002), so the trial is exam_fault. */
export function layRepo(tar: string, dest: string): void {
  const env = { PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8' };
  const list = spawnSync('tar', ['-tf', tar], { env, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (list.status !== 0) throw new SessionStepFault('exam_fault', `HE-RETURN-002 ${tar} cannot be listed: ${(list.stderr || '').trim().slice(0, 300)}`);
  const bad = list.stdout.split('\n').filter((m) => m && (m.startsWith('/') || m.split('/').includes('..')));
  if (bad.length) throw new SessionStepFault('exam_fault', `HE-RETURN-002 ${tar} has ${bad.length} member(s) outside the tree (${bad.slice(0, 3).join(', ')})`);
  const members = list.stdout.split('\n').filter((m) => m && m !== './' && m !== '.');
  const strip = members.length && members.every((m) => /^\.\/repo(\/|$)/.test(m)) ? 2 : members.length && members.every((m) => /^repo(\/|$)/.test(m)) ? 1 : 0;
  emptyDir(dest);
  const x = spawnSync('tar', ['-xf', tar, '-C', dest, '--no-same-owner', ...(strip ? [`--strip-components=${strip}`] : [])], { env, encoding: 'utf8' });
  if (x.status !== 0) throw new SessionStepFault('exam_fault', `HE-RETURN-002 ${tar} did not extract: ${(x.stderr || '').trim().slice(0, 300)}`);
}

/** The reset between sessions: HOME back to the baseline, the workspace emptied, the session's commit at workspace/repo, then
 *  the stashed crossing files put back (each crossing path is removed first, so a file a session deleted stays deleted). */
export function resetForSession(dirs: TrialDirs, o: { baselineDir: string; set: readonly CrossingPath[]; stashDir: string; repoTar: string }): void {
  emptyDir(dirs.state);
  cpSync(o.baselineDir, dirs.state, { recursive: true, verbatimSymlinks: true });
  emptyDir(dirs.workspace);
  layRepo(o.repoTar, join(dirs.workspace, REPO_DIR));
  for (const p of o.set) for (const rel of expandCrossing(dirs, p)) rmSync(join(dirs[p.root], rel), { recursive: true, force: true });
  for (const root of ['state', 'workspace'] as const) {
    const from = join(o.stashDir, root);
    if (existsSync(from)) cpSync(from, dirs[root], { recursive: true, force: true });
  }
}

/** Files a crossing path holds before day 1 that the seed (the c0 tree at workspace/repo) did not put there: a store that is
 *  not fresh for this trial id. Empty when every store is fresh. It only lists paths (nothing is copied or hashed, and no
 *  crossing limit applies, so an oversized leftover store is still the exam_fault it is), and stops listing past
 *  CROSSING_LIMITS.files files or below CROSSING_LIMITS.depth folders, where the store is already not fresh. */
export function staleStoreFiles(dirs: TrialDirs, set: readonly CrossingPath[], seedFiles: ReadonlySet<string>): string[] {
  const out: string[] = [];
  const walk = (root: CrossingPath['root'], rel: string, depth: number): void => {
    if (out.length > CROSSING_LIMITS.files) return;
    const st = lstatSync(join(dirs[root], rel));
    if (st.isDirectory()) {
      if (depth > CROSSING_LIMITS.depth) { out.push(`${root}/${rel}/`); return; }
      for (const n of readdirSync(join(dirs[root], rel)).sort()) walk(root, `${rel}/${n}`, depth + 1);
    } else if (st.isFile() && !(root === 'workspace' && seedFiles.has(rel))) out.push(`${root}/${rel}`);
  };
  for (const p of set) for (const rel of expandCrossing(dirs, p)) walk(p.root, rel, rel.split('/').length);
  return out;
}

/** The files of a tar as workspace-relative paths under repo/ (for staleStoreFiles). */
export function tarFiles(tar: string): Set<string> {
  const list = spawnSync('tar', ['-tf', tar], { env: { PATH: '/usr/local/bin:/usr/bin:/bin' }, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const files = list.stdout.split('\n').filter((m) => m && !m.endsWith('/')).map((m) => m.replace(/^\.\//, ''));
  const packed = files.length > 0 && files.every((m) => m.startsWith(`${REPO_DIR}/`));
  return new Set(files.map((m) => (packed ? m : `${REPO_DIR}/${m}`)));
}

/** The process harness's own stdout and stderr files stay open across restarts, so they stay where they are. */
const KEPT_LOGS = new Set(['harness.stdout.log', 'harness.stderr.log']);

/** Move a finished session's logs and turn files out of the mounted directories, so a later session cannot read an earlier
 *  session's transcripts or requests through /he-logs or /he-turns. They stay in the trial directory under dest. */
export function archiveSessionLogs(dirs: TrialDirs, dest: string): void {
  for (const [dir, name] of [[dirs.logs, 'logs'], [dirs.turns, 'turns']] as const) {
    mkdirSync(join(dest, name), { recursive: true });
    for (const n of readdirSync(dir)) if (!(name === 'logs' && KEPT_LOGS.has(n))) renameSync(join(dir, n), join(dest, name, n));
  }
}
