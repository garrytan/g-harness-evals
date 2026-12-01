#!/usr/bin/env bun
// Told-arm exposure stop rule and arm-scoped container sweep (internal-task WP2).
//
// Evaluates a told arm's first N completed sessions (default 4) using the widened first-step marker
// (first_step_matched_widened; falling back to re-testing first_step against REVIEW_FIRST_STEP_MARKER_WIDENED for older
// session.json files that predate the widened field). When a stop fires, the container sweep touches ONLY containers
// belonging to the watched arm (he-*-<arm-slug>-*), never a sibling or subsequent arm's session container.
//
//   bun scripts/review-proven-bugs/rig/told-stop.ts --arm H4-told --results <dir> [--window 4] [--min-opened 1]
//     [--min-matched 1] [--sweep] [--watch-pid <pid>] [--interval-ms 5000]
// Exit 0: ok / passed window; 3: told stop triggered; 64: usage.
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { REVIEW_FIRST_STEP_MARKER_STRICT, REVIEW_FIRST_STEP_MARKER_WIDENED } from './first-step.ts';
import type { SessionRecord } from './record.ts';

export interface ToldStopOptions {
  arm: string;
  window?: number;
  minOpened?: number;
  minMatched?: number;
  /** Disabled in counted mode (PREREGISTRATION.md: neither first-step marker gates). */
  counted?: boolean;
}

export interface ToldStopDecision {
  arm: string;
  checked: number;
  window: number;
  opened: number;
  matched_widened: number;
  matched_strict: number;
  stop: boolean;
  reason: string | null;
}

const WIDENED_RE = new RegExp(REVIEW_FIRST_STEP_MARKER_WIDENED);
const STRICT_RE = new RegExp(REVIEW_FIRST_STEP_MARKER_STRICT);

/** Whether one session matched the widened first-step marker. Prefers the recorded first_step_matched_widened boolean;
 *  falls back to testing first_step against REVIEW_FIRST_STEP_MARKER_WIDENED for pre-E1 session records. */
export function sessionWidenedMatched(session: Pick<SessionRecord, 'exposure'>): boolean {
  const e = session.exposure;
  if (!e) return false;
  if (typeof e.first_step_matched_widened === 'boolean') return e.first_step_matched_widened;
  return e.skill_opened === true && typeof e.first_step === 'string' && WIDENED_RE.test(e.first_step);
}

/** Whether one session matched the strict first-step marker. */
export function sessionStrictMatched(session: Pick<SessionRecord, 'exposure'>): boolean {
  const e = session.exposure;
  if (!e) return false;
  if (typeof e.first_step_matched_strict === 'boolean') return e.first_step_matched_strict;
  return e.skill_opened === true && typeof e.first_step === 'string' && STRICT_RE.test(e.first_step);
}

/** Evaluate the told-stop rule over a told arm's completed sessions in run order. Stops only once at least `window`
 *  sessions exist and the first `window` sessions miss minOpened or minMatched under the widened marker. */
export function evaluateToldStop(
  sessions: ReadonlyArray<Pick<SessionRecord, 'exposure'>>,
  opts: ToldStopOptions,
): ToldStopDecision {
  const window = opts.window ?? 4;
  if (opts.counted) {
    return { arm: opts.arm, checked: 0, window, opened: 0, matched_widened: 0, matched_strict: 0, stop: false, reason: null };
  }
  const minOpened = opts.minOpened ?? 1;
  const minMatched = opts.minMatched ?? 1;
  const sample = sessions.slice(0, window);
  const opened = sample.filter((s) => s.exposure?.skill_opened === true).length;
  const matched_widened = sample.filter((s) => sessionWidenedMatched(s)).length;
  const matched_strict = sample.filter((s) => sessionStrictMatched(s)).length;
  const ready = sample.length >= window;
  const stop = ready && (opened < minOpened || matched_widened < minMatched);
  const reason = stop
    ? 'TOLD STOP: ' + opts.arm + ' first ' + window + ' sessions: skill opened ' + opened + ', first_step_matched_widened ' + matched_widened + ' (strict ' + matched_strict + ')'
    : null;
  return { arm: opts.arm, checked: sample.length, window, opened, matched_widened, matched_strict, stop, reason };
}

const escapeRe = (s: string) => s.replace(/[.*+?^$()|[\]\\]/g, '\\$&');

/** True only for harness-eval containers belonging to this exact arm (e.g. he-rpb-pilot-h4-told-mx462g2nuvv for H4-told).
 *  Never matches another arm's containers (such as he-rpb-pilot-h4-plain-* or he-rpb-pilot-h1-told-*). */
export function isArmContainer(name: string, armId: string): boolean {
  const slug = armId.trim().toLowerCase();
  if (!slug) return false;
  const re = new RegExp('^he-(?:[a-z0-9]+-)*' + escapeRe(slug) + '(?:-|$)', 'i');
  return re.test(name);
}

export function containersForArm(names: readonly string[], armId: string): string[] {
  return names.filter((n) => isArmContainer(n, armId));
}

function listRunningContainers(): string[] {
  const r = spawnSync('docker', ['ps', '--format', '{{.Names}}'], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.split('\n').map((s) => s.trim()).filter(Boolean) : [];
}

function killContainers(names: string[]): void {
  if (!names.length) return;
  spawnSync('docker', ['kill', ...names], { stdio: 'ignore' });
}

/** Kill only running containers belonging to armId, returning the exact names swept. */
export function sweepArmContainers(
  armId: string,
  ops: { list?: () => string[]; kill?: (names: string[]) => void } = {},
): string[] {
  const targets = containersForArm((ops.list ?? listRunningContainers)(), armId);
  if (targets.length) (ops.kill ?? killContainers)(targets);
  return targets;
}

/** Read completed session.json files under <results>/sessions/<armId>/ ordered by file mtime (oldest first). */
export function readArmSessions(resultsDir: string, armId: string): Array<{ path: string; mtimeMs: number; record: SessionRecord }> {
  const root = join(resultsDir, 'sessions', armId);
  if (!existsSync(root)) return [];
  const found: Array<{ path: string; mtimeMs: number; record: SessionRecord }> = [];
  for (const passDir of readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory())) {
    const pPath = join(root, passDir.name);
    for (const unitDir of readdirSync(pPath, { withFileTypes: true }).filter((e) => e.isDirectory())) {
      const f = join(pPath, unitDir.name, 'session.json');
      if (!existsSync(f)) continue;
      try {
        const record = JSON.parse(readFileSync(f, 'utf8')) as SessionRecord;
        if (record.arm_id && record.arm_id !== armId) continue;
        found.push({ path: f, mtimeMs: statSync(f).mtimeMs, record });
      } catch { /* ignore partially written file */ }
    }
  }
  return found.sort((a, b) => a.mtimeMs - b.mtimeMs || (a.path < b.path ? -1 : 1));
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const one = (k: string, d?: string) => { const i = argv.lastIndexOf(k); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1]! : d; };
  const arm = one('--arm'), results = one('--results');
  if (!arm || !results) { console.error('told-stop: --arm <arm> --results <dir> required'); process.exit(64); }
  const opts: ToldStopOptions = {
    arm,
    window: Number(one('--window', '4')),
    minOpened: Number(one('--min-opened', '1')),
    minMatched: Number(one('--min-matched', '1')),
    counted: argv.includes('--counted'),
  };
  const sweep = argv.includes('--sweep');
  const watchPid = one('--watch-pid') ? Number(one('--watch-pid')) : null;
  const intervalMs = Number(one('--interval-ms', '5000'));
  const logFile = one('--log-file') ?? join(results, 'told-stop.log');
  const pidAlive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

  const checkOnce = (): ToldStopDecision => {
    const sessions = readArmSessions(results, arm).map((s) => s.record);
    return evaluateToldStop(sessions, opts);
  };

  if (watchPid === null) {
    const d = checkOnce();
    let killed: string[] = [];
    if (d.stop && sweep) killed = sweepArmContainers(arm);
    console.log(JSON.stringify({ ...d, killed }));
    process.exit(d.stop ? 3 : 0);
  }

  for (;;) {
    const d = checkOnce();
    if (d.stop) {
      const line = new Date().toISOString() + ' ' + d.reason;
      console.log(line);
      appendFileSync(logFile, line + '\n');
      try { process.kill(watchPid, 'SIGTERM'); } catch { /* already exited */ }
      const killed = sweep ? sweepArmContainers(arm) : [];
      if (killed.length) appendFileSync(logFile, new Date().toISOString() + ' swept ' + arm + ': ' + killed.join(', ') + '\n');
      process.exit(3);
    }
    if (d.checked >= d.window || !pidAlive(watchPid)) process.exit(0);
    await Bun.sleep(intervalMs);
  }
}
