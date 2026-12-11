#!/usr/bin/env bun
// Preregistration of the always-on-engineer week run (internal-task), schema frontier-harbor-week/1, and the task builder's
// window files. week.ts runs it; this file only reads and checks.
//
// A week-run is one cell (harness, model, arm) on one window, run r: the window's tickets in order, one Harbor trial each,
// on one VM, with the repository's parent folder and the agent's home folder kept between tickets. The preregistration
// names the cells, the windows, the runs per window, one lease per week-run, and the shards; a shard holds whole
// week-runs and never splits one across machines. The half-way look's units are the first half of the windows, in the plan's order, in every cell.
//
//   bun scripts/frontier-harbor/week-plan.ts show --prereg <prereg.json>
//   bun scripts/frontier-harbor/week-plan.ts check --prereg <prereg.json>
//   bun scripts/frontier-harbor/week-plan.ts shard --prereg <prereg.json> --name <shard>    prints its week-runs, one a line
//   bun scripts/frontier-harbor/week-plan.ts go --prereg <prereg.json> --interim <analysis.json> --meter-usd <n>
//       --projection-usd <n> --out <go.json>    the go file for the second half (checkGo); refuses past the all-in stop
//       [--look-manifest <manifest.json>] [--commit <sha>] [--dirty | --no-dirty] [--fake-upstream | --live-upstream]
//       [--uncounted <reason> | --counted] [--look-metered-usd <n>]
//     The look's provenance for a fresh-VM rest start comes from --look-manifest or from the flags: a clean counted look
//     is --commit <sha> --no-dirty --live-upstream --counted (--clean and --no-fake-upstream are the same as --no-dirty
//     and --live-upstream). --look-metered-usd may not be under the look spend the interim analysis itself reports.
//
// The window (tasks/week-eng/<window>/window.json, the contract in handoffs/internal-task/week-contract.md) is checked by
// loadWindow: repo, url, licence, kind, workdir, the image recipe, the offline install command, and tickets[] with k
// from 1 in order, ticket_id <window>-t<k>, full base and merge commits, the instruction file, hidden test files, f2p ids,
// the pass-to-pass command, convention checks, the changelog fields and the ticket's git bundle (bundles/b<k>.bundle
// unless the ticket names another), which must hold the history up to the ticket's base and nothing later.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { WEEK_ARMS, type WeekArm } from '../../runner/contracts.ts';

const REPO = resolve(import.meta.dir, '../..');
const CODE = 'HE-WEEK-001';
export const WEEK_SCHEMA = 'frontier-harbor-week/1';
export const WEEK_PIN = 'scripts/frontier-harbor/pin-week-eng-2026-12.json';
export const WEEK_PIN_W3 = 'scripts/frontier-harbor/pin-week-eng-2026-12-w3.json';
export const WEEK_PINS = [WEEK_PIN, WEEK_PIN_W3] as const;
export const WEEK_HOSTS = ['claude-code', 'codex', 'gemini-cli', 'qm'] as const;
/** QM runs as shipped (yc-software/qm main at launch, the week pin's qm entry): the plain arm only, no gstack or gbrain. */
export const QM_WEEK_ARMS: readonly WeekArm[] = ['plain'];
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SHA = /^[0-9a-f]{40}$/;

export function fail(message: string): never {
  throw new Error(CODE + ' ' + message);
}

const PINNED_IMAGE_DIGEST_RE = /@sha256:[0-9a-f]{64}$/;

export interface DockerfilePinViolation {
  line: number;
  directive: 'FROM' | 'COPY --from' | 'RUN --mount' | '# escape';
  ref: string;
}

const PURE_ARG_REF_RE = /^\$(?:\{[A-Za-z0-9_]+\}|[A-Za-z0-9_]+)$/;

/** Return every external FROM, COPY --from, or RUN --mount=...,from= image reference in a Dockerfile lacking an immutable
 *  @sha256:<64 hex> digest. Substitutes defined ARG defaults anywhere in a reference; ignores scratch, prior build stage
 *  names, numeric stage references, local harness-eval/* images (unless allowLocalImages is false, as for benchmark window
 *  recipes), and pure unresolved ${VAR} build-arg bases. */
export function findUnpinnedDockerfileRefs(dockerfileText: string, opts: { allowLocalImages?: boolean } = {}): DockerfilePinViolation[] {
  const local = (ref: string) => opts.allowLocalImages !== false && ref.startsWith('harness-eval/');
  const stages = new Set<string>();
  // Docker BuildKit separates global ARGs (before the first FROM, visible to all FROM lines) from stage-local ARGs
  // (declared inside a stage and cleared on each FROM, never altering later FROM lines).
  const globalArgs = new Map<string, string>();
  const stageArgs = new Map<string, string>();
  let inStage = false;
  const violations: DockerfilePinViolation[] = [];
  const expandVars = (token: string, lookup: (k: string) => string | undefined): string => {
    let cur = token;
    for (let hop = 0; hop < 16; hop++) {
      const next = cur.replace(/\$(?:\{([A-Za-z0-9_]+)\}|([A-Za-z0-9_]+))/g, (whole, braced, bare) => lookup(braced ?? bare) ?? whole);
      if (next === cur) break;
      cur = next;
    }
    return cur;
  };
  const resolveFromArg = (token: string): string => expandVars(token, (k) => globalArgs.get(k));
  const resolveStageArg = (token: string): string => expandVars(token, (k) => stageArgs.get(k) ?? globalArgs.get(k));
  const esc = dockerfileText.match(/^(?:[ \t]*#[ \t]*\w+[ \t]*=.*\r?\n)*?[ \t]*#[ \t]*escape[ \t]*=[ \t]*(\S)/i);
  if (esc && esc[1] !== '\\') violations.push({ line: 1, directive: '# escape', ref: esc[1]! });
  const phys = dockerfileText.split(/\r?\n/);
  const instructions: Array<{ line: number; text: string }> = [];
  for (let i = 0; i < phys.length; i++) {
    const first = phys[i]!;
    if (/^\s*(#|$)/.test(first)) continue;
    const startLine = i + 1;
    let acc = first;
    while (/\\[ \t]*$/.test(acc) && i + 1 < phys.length) {
      acc = acc.replace(/\\[ \t]*$/, ' ');
      i++;
      while (i < phys.length && /^\s*(#.*)?$/.test(phys[i]!)) i++;
      if (i < phys.length) acc += phys[i]!.trimStart();
    }
    instructions.push({ line: startLine, text: acc });
  }
  for (const { line, text: raw } of instructions) {
    const argBody = raw.match(/^\s*ARG\s+(.+)$/i)?.[1];
    if (argBody) {
      for (const m of argBody.matchAll(/(?:^|\s)([A-Za-z0-9_]+)(?:=(?:"([^"]*)"|'([^']*)'|(\S+)))?/g)) {
        const name = m[1]!;
        const val = m[2] ?? m[3] ?? m[4];
        if (!inStage) {
          if (val !== undefined) globalArgs.set(name, resolveFromArg(val));
        } else if (val !== undefined) {
          stageArgs.set(name, resolveStageArg(val));
        } else if (globalArgs.has(name)) {
          stageArgs.set(name, globalArgs.get(name)!);
        }
      }
      continue;
    }
    const fromMatch = raw.match(/^\s*FROM\s+(?:--platform=\S+\s+)?(\S+)(?:\s+AS\s+(\S+))?/i);
    if (fromMatch) {
      const img = fromMatch[1]!;
      const stage = fromMatch[2];
      const resolved = resolveFromArg(img);
      const isStage = stages.has(resolved.toLowerCase());
      inStage = true;
      stageArgs.clear();
      if (stage) stages.add(stage.toLowerCase());
      if (
        resolved.toLowerCase() !== 'scratch'
        && !isStage
        && !local(resolved)
        && !PURE_ARG_REF_RE.test(resolved)
        && !PINNED_IMAGE_DIGEST_RE.test(resolved)
      ) {
        violations.push({ line, directive: 'FROM', ref: resolved });
      }
      continue;
    }
    if (/^\s*COPY\s/i.test(raw)) {
      for (const copyMatch of raw.matchAll(/--from=(\S+)/g)) {
        const ref = resolveStageArg(copyMatch[1]!);
        if (stages.has(ref.toLowerCase()) || /^\d+$/.test(ref) || local(ref) || PURE_ARG_REF_RE.test(ref)) continue;
        if (!PINNED_IMAGE_DIGEST_RE.test(ref)) {
          violations.push({ line, directive: 'COPY --from', ref });
        }
      }
      continue;
    }
    if (/^\s*RUN\s/i.test(raw)) {
      for (const mountMatch of raw.matchAll(/--mount=(\S+)/g)) {
        for (const field of mountMatch[1]!.split(',')) {
          const fm = field.match(/^from=(.+)$/);
          if (!fm) continue;
          const ref = resolveStageArg(fm[1]!);
          if (ref.toLowerCase() === 'scratch' || stages.has(ref.toLowerCase()) || /^\d+$/.test(ref) || local(ref) || PURE_ARG_REF_RE.test(ref)) continue;
          if (!PINNED_IMAGE_DIGEST_RE.test(ref)) {
            violations.push({ line, directive: 'RUN --mount', ref });
          }
        }
      }
    }
  }
  return violations;
}

/** Refuse to build a benchmark window Dockerfile containing any floating external FROM or COPY --from reference. */
export function assertPinnedDockerfile(dockerfilePath: string): void {
  const text = readFileSync(dockerfilePath, 'utf8');
  const violations = findUnpinnedDockerfileRefs(text);
  if (violations.length) {
    const detail = violations.map((v) => 'L' + v.line + ' ' + v.directive + ' ' + v.ref).join(', ');
    throw new Error('HE-WEEK-005 unpinned base image(s) in ' + dockerfilePath + ': ' + detail + '; pin by immutable @sha256:<64 hex> digest (scripts/week-eng/build-tasks.py pin-dockerfiles)');
  }
}

/** runs: week-runs per window for this cell (default runs_per_window); lease_usd: this cell's lease per week-run (default
 *  lease_usd_per_week_run); max_cell_usd: a ceiling on the cell's total leases (runs x windows x the full lease the proxy
 *  is given, leaseOf: lease_usd plus lease_headroom_usd), such as a pilot's tenth of the counted cell budget (R111);
 *  spend_stop_usd: a week-run starts no new ticket once its metered spend reaches this, and the rest are written
 *  incomplete as a lease stop (HE-WEEK-009). The ticket in progress finishes and can spend up to the lease, so the
 *  ceiling check counts the full lease per week-run, never the spend stop. */
export interface WeekCell { id: string; harness: (typeof WEEK_HOSTS)[number]; model: string; arm: WeekArm; runs?: number; lease_usd?: number; max_cell_usd?: number; spend_stop_usd?: number; lease_headroom_usd?: number }
export interface WeekShard { name: string; week_runs: string[] }
export interface WeekPrereg {
  schema: typeof WEEK_SCHEMA;
  run_id: string;
  pin: string;
  /** single_tickets: each listed ticket runs as its own week-run from fresh state (r<i> is the i-th listed ticket), for
   *  every cell, in place of the cell's runs. */
  windows: Array<{ id: string; dir: string; window_sha256?: string; recipe_sha256?: string; single_tickets?: number[]; history_digest?: string }>;
  runs_per_window: number;
  cells: WeekCell[];
  lease_usd_per_week_run: number;
  /** Optional reservation headroom added to each week-run's proxy lease (counted against cap_usd); when set without an
   *  explicit spend_stop_usd, the week-run still stops between tickets at its base lease_usd. */
  lease_headroom_usd?: number;
  cap_usd: number;
  reserve_usd: number;
  agent_timeout_sec: number;
  verifier_timeout_sec: number;
  shards: WeekShard[];
  /** A pilot's ticket limit: each window runs only its first N tickets. */
  first_tickets?: number;
  /** A check's run-wide spend stop: a shard starts no new week-run once the run's metered spend reaches this. Single-host:
   *  week.ts reads the shards under the run's folder on its own machine (their ledgers and usage logs) plus the go file's
   *  look_metered_usd; shards on other machines are stopped by the controller (the halt file), not by this field. */
  run_spend_stop_usd?: number;
  /** The thread's all-in spend stop (model use, paid runs and VMs on every machine), which no machine can read. When set,
   *  a counted shard runs in two phases: look (the half-way week-runs) and rest, which needs a go file from the look. */
  all_in_stop_usd?: number;
  /** When true, the half-way interim look is operational and descriptive only (e.g. fewer than 10 look windows, below the
   *  inferential cluster floor in docs/methodology.md), so buildGo keeps every model in continue regardless of stop_for_win. */
  interim_descriptive_only?: boolean;
}
export interface WeekTicket {
  k: number; ticket_id: string; merge_commit: string; base_commit: string; issue: unknown; pr: unknown; instruction_ref: string;
  hidden_test_files: string[]; f2p: string[]; p2p_cmd: string; p2p_baseline_ref: string | null;
  convention_checks: Array<{ id: string; cmd: string; parser: string }>; fix_adds_test: boolean; changelog_required: boolean;
  changelog_globs: string[]; fix_files: string[]; bundle: string;
  /** Resolved by loadWindow: the ticket text file, the git bundle file and the ticket's grader folder (copied whole into
   *  the Harbor task's tests/ when the window keeps one per ticket, task_dir). */
  instruction_file: string; bundle_file: string; tests_dir: string; task_dir: string | null;
}
export interface WeekWindow {
  dir: string; window: string; repo: string; url: string; licence: string; kind: string; workdir: string; default_branch: string;
  image: { recipe: string }; install: string; egress_blocklist_add: Array<{ host: string; why: string }>; tickets: WeekTicket[]; sha256: string;
  /** The background folder (plan C1): issues and pull requests from before the window, copied to ~/team-history before ticket 1. */
  history_dir: string | null;
  /** repo as window.json gives it (owner/name from the task builder); repo itself is the folder name under /work. */
  repo_slug: string;
}
export interface WeekRun { key: string; cell: WeekCell; window: string; run: number; tickets?: number[] }
export interface WeekPlan { prereg: WeekPrereg; file: string; windows: Record<string, WeekWindow>; weekRuns: WeekRun[]; halfWay: string[] }

export const weekRunKey = (cell: string, window: string, run: number) => cell + '/' + window + '/r' + run;

function pathOf(p: string, base: string): string {
  return isAbsolute(p) ? p : existsSync(join(REPO, p)) ? join(REPO, p) : join(base, p);
}

/** A window folder from the task builder (tasks/week-eng/<window>, per-ticket graders in t<k>/tests/) or a stand-in (one
 *  tests/ folder). With cache (the builder's private cache, never committed: <cache>/<window>/bundles/, <cache>/text/<window>/
 *  and <cache>/history/<window>/), an instruction_ref that is a sha256 names <cache>/text/<window>/<ticket_id>.md and must
 *  match it, a bundle missing from the window folder is read from <cache>/<window>/, and the history folder must match
 *  the window's history-digest.json. runs names the tickets the plan runs: a bundle may be missing only for a ticket it
 *  does not run (bundle_file is then ''). historyDigest replaces the window's history-digest.json, for a plan whose
 *  background folder was rebuilt later from GitHub and differs from the builder's (the plan names and commits it). */
export function loadWindow(dir: string, cache: string | null = null, runs: (k: number) => boolean = () => true, historyDigest: string | null = null): WeekWindow {
  const file = join(dir, 'window.json');
  if (!existsSync(file)) fail('no window.json in ' + dir);
  const text = readFileSync(file, 'utf8');
  const w = JSON.parse(text) as Omit<WeekWindow, 'dir' | 'sha256' | 'history_dir' | 'repo_slug'> & { image_recipe?: string; tickets: Array<Partial<WeekTicket>> };
  for (const k of ['window', 'repo', 'url', 'licence', 'kind', 'workdir', 'install'] as const) if (typeof w[k] !== 'string' || !w[k]) fail(file + ': ' + k + ' must be a non-empty string');
  const slug = w.repo;
  if (/^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(slug)) w.repo = slug.split('/')[1]!;
  if (!NAME.test(w.window) || !NAME.test(w.repo)) fail(file + ': window must be a plain name and repo a plain name or owner/name');
  if (!/^\/work\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(w.workdir)) fail(file + ': workdir must be /work/<name> (the repository sits in the persisted /work), not ' + w.workdir);
  w.repo = w.workdir.slice('/work/'.length);
  const recipe = w.image?.recipe ?? w.image_recipe;
  if (!recipe || !existsSync(join(dir, recipe))) fail(file + ': image.recipe (or image_recipe) must name the window image\'s Dockerfile in the window folder');
  const add = w.egress_blocklist_add ?? [];
  if (!Array.isArray(add) || add.some((h) => !h?.host || !h?.why)) fail(file + ': egress_blocklist_add holds {host, why} entries');
  if (!Array.isArray(w.tickets) || !w.tickets.length) fail(file + ': tickets[] is empty');
  const priv = cache ? join(cache, w.window) : null;
  const seenIds = new Set<string>();
  const tickets = w.tickets.map((t, i): WeekTicket => {
    const at = file + ' ticket ' + (i + 1) + ': ';
    if (t.k !== i + 1) fail(at + 'k must count from 1 in order');
    const id = String(t.ticket_id);
    if (!id.startsWith(w.window + '-t') || !/^\d+$/.test(id.slice(w.window.length + 2)) || seenIds.has(id)) fail(at + 'ticket_id must be ' + w.window + '-t<n>, unique in the window (the builder keeps a candidate\'s number, so ticket k can be t02)');
    seenIds.add(id);
    if (!SHA.test(String(t.base_commit)) || !SHA.test(String(t.merge_commit))) fail(at + 'base_commit and merge_commit must be full shas');
    let instruction = '';
    if (/^[0-9a-f]{64}$/.test(String(t.instruction_ref))) {
      if (!cache) fail(at + 'instruction_ref is a sha256, so the ticket text comes from the private cache: give --cache');
      instruction = join(cache, 'text', w.window, t.ticket_id + '.md');
      if (!existsSync(instruction)) fail(at + 'the ticket text ' + instruction + ' is missing from the cache');
      const got = createHash('sha256').update(readFileSync(instruction)).digest('hex');
      if (got !== t.instruction_ref) fail(at + 'the ticket text ' + instruction + ' is ' + got + ', not the window\'s ' + t.instruction_ref);
    } else {
      instruction = join(dir, String(t.instruction_ref ?? ''));
      if (!t.instruction_ref || !existsSync(instruction)) fail(at + 'instruction_ref must name a file in the window folder or the sha256 of a cached ticket text');
    }
    const taskDir = (t as { task_dir?: string }).task_dir ?? null;
    const tests = taskDir ? join(dir, taskDir, 'tests') : join(dir, 'tests');
    if (!existsSync(join(tests, 'test.sh'))) fail(at + 'its grader ' + join(tests, 'test.sh') + ' is missing');
    for (const h of t.hidden_test_files ?? []) if (!existsSync(join(tests, taskDir ? 'hidden' : '', h))) fail(at + 'hidden test file ' + h + ' is missing from ' + tests);
    let f2p = t.f2p;
    const ref = t as { f2p_ref?: string; f2p_sha256?: string; f2p_count?: number };
    if (!Array.isArray(f2p) && ref.f2p_ref) {
      const gz = join(dir, ref.f2p_ref);
      if (!existsSync(gz)) fail(at + 'its F2P list ' + gz + ' is missing');
      f2p = (JSON.parse(new TextDecoder().decode(Bun.gunzipSync(readFileSync(gz)))) as { tests?: string[] }).tests ?? [];
      const got = createHash('sha256').update([...f2p].sort().join('\n')).digest('hex');
      if (got !== ref.f2p_sha256 || f2p.length !== ref.f2p_count) fail(at + 'its F2P list ' + gz + ' does not match f2p_sha256 and f2p_count in window.json');
    }
    if (!Array.isArray(f2p) || !f2p.length) fail(at + 'f2p is empty');
    if (!t.p2p_cmd) fail(at + 'p2p_cmd is missing');
    const bundle = t.bundle ?? 'bundles/b' + t.k + '.bundle';
    const bundleFile = existsSync(join(dir, bundle)) ? join(dir, bundle) : priv && existsSync(join(priv, bundle)) ? join(priv, bundle) : !runs(t.k!) ? '' : fail(at + 'its git bundle ' + bundle + ' is in neither ' + dir + (priv ? ' nor ' + priv : ' (give --cache for the private cache)'));
    return { ...t, f2p, ticket_id: t.ticket_id!, issue: t.issue ?? null, pr: t.pr ?? null, p2p_baseline_ref: t.p2p_baseline_ref ?? null, convention_checks: t.convention_checks ?? [], fix_adds_test: t.fix_adds_test ?? false,
      changelog_required: t.changelog_required ?? false, changelog_globs: t.changelog_globs ?? [], fix_files: t.fix_files ?? [], bundle, instruction_file: instruction, bundle_file: bundleFile, tests_dir: tests, task_dir: taskDir } as WeekTicket;
  });
  let history: string | null = null;
  const digestFile = historyDigest ?? join(dir, 'history-digest.json');
  if (cache && existsSync(join(cache, 'history', w.window))) history = join(cache, 'history', w.window);
  else if (existsSync(join(dir, 'history'))) history = join(dir, 'history');
  if (existsSync(digestFile)) {
    if (!history) fail(file + ': history-digest.json names a background folder, but ' + (cache ? join(cache, 'history', w.window) : 'the cache (give --cache)') + ' is missing');
    const want = JSON.parse(readFileSync(digestFile, 'utf8')) as { digest: string; files: Record<string, string> };
    const got = Object.keys(want.files).sort().map((n) => n + '\0' + (existsSync(join(history, n)) ? createHash('sha256').update(readFileSync(join(history, n))).digest('hex') : 'missing') + '\n').join('');
    if (createHash('sha256').update(got).digest('hex') !== want.digest) fail(file + ': the background folder ' + history + ' does not match history-digest.json');
    const listed = new Set(Object.keys(want.files));
    const walk = (rel: string): void => {
      for (const e of readdirSync(join(history!, rel), { withFileTypes: true })) {
        const r = rel ? rel + '/' + e.name : e.name;
        if (e.isSymbolicLink()) fail(file + ': the background folder holds a symlink, ' + r);
        else if (e.isDirectory()) walk(r);
        else if (!listed.has(r)) fail(file + ': the background folder holds ' + r + ', which history-digest.json does not list');
      }
    };
    walk('');
  }
  return { ...w, repo_slug: slug, image: { recipe: recipe! }, egress_blocklist_add: add, default_branch: w.default_branch ?? 'main', tickets, dir, sha256: createHash('sha256').update(text).digest('hex'), history_dir: history };
}

export function loadWeekPin(pinPath: string) {
  if (typeof pinPath !== 'string' || !(WEEK_PINS as readonly string[]).includes(pinPath)) fail('pin must be one of ' + WEEK_PINS.join(', ') + ', not ' + String(pinPath));
  const pin = JSON.parse(readFileSync(join(REPO, pinPath), 'utf8'));
  if (pin.schema !== 'frontier-harbor-source/1' || pin.source?.name !== 'week-eng-2026-12') fail(pinPath + ' is not the week source pin');
  return pin;
}

export function loadWeekPlan(path: string, cache: string | null = null): WeekPlan {
  const file = resolve(path);
  const p = JSON.parse(readFileSync(file, 'utf8')) as WeekPrereg;
  if (p.schema !== WEEK_SCHEMA) fail(file + ': schema must be ' + WEEK_SCHEMA);
  if (!NAME.test(String(p.run_id))) fail('run_id must be a plain name');
  loadWeekPin(p.pin);
  const models = Object.keys(JSON.parse(readFileSync(join(REPO, 'scripts/frontier-harbor/pin.json'), 'utf8')).models);
  const ids = new Set<string>();
  for (const c of p.cells ?? []) {
    if (!NAME.test(String(c.id)) || ids.has(c.id)) fail('cell id ' + c.id + ' is not a unique plain name');
    ids.add(c.id);
    if (!(WEEK_HOSTS as readonly string[]).includes(c.harness)) fail('cell ' + c.id + ': harness ' + c.harness + ' has no week arms (' + WEEK_HOSTS.join(', ') + ')');
    if (!(WEEK_ARMS as readonly string[]).includes(c.arm)) fail('cell ' + c.id + ': arm ' + c.arm + ' is not one of ' + WEEK_ARMS.join(', '));
    if (c.harness === 'qm' && !QM_WEEK_ARMS.includes(c.arm)) fail('cell ' + c.id + ': QM runs as shipped, so its only arm is ' + QM_WEEK_ARMS.join(', ') + ', not ' + c.arm);
    if (!models.includes(c.model)) fail('cell ' + c.id + ': model ' + c.model + ' is not in pin.json models');
    if (c.runs !== undefined && !(Number.isInteger(c.runs) && c.runs >= 1)) fail('cell ' + c.id + ': runs must be a positive integer');
    for (const k of ['lease_usd', 'max_cell_usd', 'spend_stop_usd'] as const) if (c[k] !== undefined && !(typeof c[k] === 'number' && c[k]! > 0)) fail('cell ' + c.id + ': ' + k + ' must be a positive number');
    if (c.lease_headroom_usd !== undefined && !(typeof c.lease_headroom_usd === 'number' && c.lease_headroom_usd >= 0)) fail('cell ' + c.id + ': lease_headroom_usd must be a non-negative number');
  }
  if (!ids.size) fail('no cells');
  if (!Number.isInteger(p.runs_per_window) || p.runs_per_window < 1) fail('runs_per_window must be a positive integer');
  for (const k of ['lease_usd_per_week_run', 'cap_usd', 'reserve_usd'] as const) if (!(typeof p[k] === 'number' && p[k] >= 0)) fail(k + ' must be a number');
  for (const k of ['agent_timeout_sec', 'verifier_timeout_sec'] as const) if (!(Number.isInteger(p[k]) && p[k] >= 0)) fail(k + ' must be a non-negative integer');
  if (p.lease_headroom_usd !== undefined && !(typeof p.lease_headroom_usd === 'number' && p.lease_headroom_usd >= 0)) fail('lease_headroom_usd must be a non-negative number');
  const windows: Record<string, WeekWindow> = {};
  for (const w of p.windows ?? []) {
    const win = loadWindow(pathOf(w.dir, dirname(file)), cache, (k) => (w.single_tickets ? w.single_tickets.includes(k) : p.first_tickets === undefined || k <= p.first_tickets),
      w.history_digest ? pathOf(w.history_digest, dirname(file)) : null);
    if (win.window !== w.id) fail('window ' + w.id + ' has window.json window ' + win.window);
    if (w.window_sha256 && w.window_sha256 !== win.sha256) fail('window ' + w.id + "'s window.json is " + win.sha256 + ', not the preregistered ' + w.window_sha256);
    if (w.recipe_sha256 !== undefined && !/^[0-9a-f]{64}$/.test(String(w.recipe_sha256))) fail('window ' + w.id + ': recipe_sha256 must be 64 lowercase hex characters when supplied');
    if (w.recipe_sha256) {
      const actualRecipeSha = createHash('sha256').update(readFileSync(join(win.dir, win.image.recipe))).digest('hex');
      if (actualRecipeSha !== w.recipe_sha256) fail('window ' + w.id + "'s Dockerfile is " + actualRecipeSha + ', not the preregistered ' + w.recipe_sha256);
    }
    windows[w.id] = p.first_tickets === undefined ? win : { ...win, tickets: win.tickets.slice(0, p.first_tickets) };
  }
  if (p.first_tickets !== undefined && !(Number.isInteger(p.first_tickets) && p.first_tickets >= 1)) fail('first_tickets must be a positive integer');
  if (p.run_spend_stop_usd !== undefined && !(typeof p.run_spend_stop_usd === 'number' && p.run_spend_stop_usd > 0)) fail('run_spend_stop_usd must be a positive number');
  if (p.all_in_stop_usd !== undefined && !(typeof p.all_in_stop_usd === 'number' && p.all_in_stop_usd > 0)) fail('all_in_stop_usd must be a positive number');
  if (p.interim_descriptive_only !== undefined && typeof p.interim_descriptive_only !== 'boolean') fail('interim_descriptive_only must be a boolean');
  if (!Object.keys(windows).length) fail('no windows');
  const singles: Record<string, number[]> = {};
  for (const w of p.windows) {
    if (w.single_tickets === undefined) continue;
    const ks = w.single_tickets;
    if (!Array.isArray(ks) || !ks.length || new Set(ks).size !== ks.length || ks.some((k) => !windows[w.id]!.tickets.some((t) => t.k === k))) fail('window ' + w.id + ': single_tickets must list distinct tickets of the window');
    singles[w.id] = ks;
  }
  const weekRuns: WeekRun[] = [];
  for (const c of p.cells) for (const w of Object.keys(windows)) {
    if (singles[w]) singles[w]!.forEach((k, i) => weekRuns.push({ key: weekRunKey(c.id, w, i + 1), cell: c, window: w, run: i + 1, tickets: [k] }));
    else for (let r = 1; r <= (c.runs ?? p.runs_per_window); r++) weekRuns.push({ key: weekRunKey(c.id, w, r), cell: c, window: w, run: r });
  }
  const seen = new Map<string, string>();
  for (const s of p.shards ?? []) {
    if (!NAME.test(String(s.name))) fail('shard name ' + s.name + ' is not a plain name');
    for (const k of s.week_runs ?? []) {
      if (!weekRuns.some((x) => x.key === k)) fail('shard ' + s.name + ' names ' + k + ', not a week-run of the plan');
      if (seen.has(k)) fail(k + ' is in shards ' + seen.get(k) + ' and ' + s.name + '; a week-run runs on one machine');
      seen.set(k, s.name);
    }
  }
  const missing = weekRuns.filter((x) => !seen.has(x.key));
  if (missing.length) fail(missing.length + ' week-run(s) are in no shard, the first ' + missing[0]!.key);
  const leases = weekRuns.reduce((n, x) => n + leaseOf(p, x.cell), 0);
  if (leases + p.reserve_usd > p.cap_usd + 1e-9) fail('the leases ($' + leases.toFixed(2) + ' over ' + weekRuns.length + ' week-runs) plus the reserve $' + p.reserve_usd + ' pass the cap $' + p.cap_usd);
  for (const c of p.cells) {
    // The ceiling bounds what the proxy may spend: the full lease (base plus headroom), since a ticket in progress runs past the spend stop.
    const total = weekRuns.filter((x) => x.cell.id === c.id).length * leaseOf(p, c);
    if (c.max_cell_usd !== undefined && total > c.max_cell_usd + 1e-9) fail('cell ' + c.id + ': its leases ($' + total.toFixed(2) + ') pass its ceiling $' + c.max_cell_usd);
  }
  return { prereg: p, file, windows, weekRuns, halfWay: weekRuns.filter((x) => p.windows.findIndex((w) => w.id === x.window) < p.windows.length / 2).map((x) => x.key) };
}

export const WAVE3_DEFAULT_WEEK_TICKETS = 12;

export interface WeekCellLeaseDefault {
  /** Base 12-ticket week spend budget (also the between-ticket spend_stop_usd when headroom is added). */
  lease_usd: number;
  /** Single-request proxy reservation headroom calibrated post-#53 (token-aware estimator, unscaled by ticket count). */
  lease_headroom_usd: number;
}

/** Wave 3 per-week-run lease defaults for full 12-ticket windows after PR #53 fixed encrypted-thinking over-reservations.
 *  Opus 5.5 is calibrated from Wave 2 + #53 ($2.56 per-call reservation at max_tokens=128k plus ~$1.0-$1.7 bounded input
 *  tokens at 150k-250k context), so $6.00 headroom and $20-$28 base leases avoid Wave 2's premature truncation ($2.80 headroom /
 *  $8.75-$9.50 base). Gemini 4 Neon values are initial Wave 3 pre-Stage-0 sizing estimates pending Stage-0 calibration. */
export const WAVE3_WEEK_LEASE_DEFAULTS: Readonly<Record<string, Readonly<Record<WeekArm, WeekCellLeaseDefault>>>> = {
  'anthropic:claude-opus-5-5': {
    plain: { lease_usd: 20, lease_headroom_usd: 6 },
    'plain-told': { lease_usd: 20, lease_headroom_usd: 6 },
    gbrain: { lease_usd: 20, lease_headroom_usd: 6 },
    gstack: { lease_usd: 26, lease_headroom_usd: 6 },
    both: { lease_usd: 28, lease_headroom_usd: 6 },
  },
  'google:gemini-4-neon': {
    plain: { lease_usd: 30, lease_headroom_usd: 5 },
    'plain-told': { lease_usd: 30, lease_headroom_usd: 5 },
    gbrain: { lease_usd: 32, lease_headroom_usd: 5 },
    gstack: { lease_usd: 36, lease_headroom_usd: 5 },
    both: { lease_usd: 38, lease_headroom_usd: 5 },
  },
};

const roundCentsUp = (usd: number) => Math.ceil(usd * 100 - 1e-9) / 100;

/** Wave 3 lease sizing for one week-run of (model, arm) over `tickets` tickets (default 12).
 *  Scales base lease_usd linearly with ticket count while preserving full single-request lease_headroom_usd. */
export function defaultWeekCellLease(
  model: string,
  arm: WeekArm,
  tickets = WAVE3_DEFAULT_WEEK_TICKETS,
): { lease_usd: number; lease_headroom_usd: number; total_lease_usd: number } | null {
  if (!Number.isInteger(tickets) || tickets < 1) fail('tickets must be a positive integer, not ' + tickets);
  const row = WAVE3_WEEK_LEASE_DEFAULTS[model]?.[arm];
  if (!row) return null;
  const lease_usd = tickets === WAVE3_DEFAULT_WEEK_TICKETS
    ? row.lease_usd
    : roundCentsUp(row.lease_usd * (tickets / WAVE3_DEFAULT_WEEK_TICKETS));
  const lease_headroom_usd = row.lease_headroom_usd;
  return { lease_usd, lease_headroom_usd, total_lease_usd: Math.round((lease_usd + lease_headroom_usd) * 100) / 100 };
}

/** Wave 4 multi-repo 12-ticket lease defaults calibrated from Wave 3 Half 1 multi-repo actuals (docs/benchmarks/2026-12-always-on-engineer-w3/report.md):
 *  $28 spend ceiling / $34 lease on Opus 5.5 ($6 headroom; Wave 3 peak spend-stop $24.30, peak reservation $3.85) and
 *  $40 spend ceiling / $45 lease on Gemini 4 Neon ($5 headroom; covers large TypeScript repos nitro/xstate without premature HE-WEEK-009 stops). */
export const WAVE4_WEEK_LEASE_DEFAULTS: Readonly<Record<string, Readonly<Record<WeekArm, WeekCellLeaseDefault>>>> = {
  'anthropic:claude-opus-5-5': {
    plain: { lease_usd: 28, lease_headroom_usd: 6 },
    'plain-told': { lease_usd: 28, lease_headroom_usd: 6 },
    gbrain: { lease_usd: 28, lease_headroom_usd: 6 },
    gstack: { lease_usd: 28, lease_headroom_usd: 6 },
    both: { lease_usd: 28, lease_headroom_usd: 6 },
  },
  'google:gemini-4-neon': {
    plain: { lease_usd: 40, lease_headroom_usd: 5 },
    'plain-told': { lease_usd: 40, lease_headroom_usd: 5 },
    gbrain: { lease_usd: 40, lease_headroom_usd: 5 },
    gstack: { lease_usd: 40, lease_headroom_usd: 5 },
    both: { lease_usd: 40, lease_headroom_usd: 5 },
  },
};

/** Wave 4 multi-repo lease sizing for one week-run of (model, arm) over `tickets` tickets (default 12).
 *  Scales base lease_usd linearly with ticket count while preserving full single-request lease_headroom_usd. */
export function defaultWave4WeekCellLease(
  model: string,
  arm: WeekArm,
  tickets = WAVE3_DEFAULT_WEEK_TICKETS,
): { lease_usd: number; lease_headroom_usd: number; total_lease_usd: number } | null {
  if (!Number.isInteger(tickets) || tickets < 1) fail('tickets must be a positive integer, not ' + tickets);
  const row = WAVE4_WEEK_LEASE_DEFAULTS[model]?.[arm];
  if (!row) return null;
  const lease_usd = tickets === WAVE3_DEFAULT_WEEK_TICKETS
    ? row.lease_usd
    : roundCentsUp(row.lease_usd * (tickets / WAVE3_DEFAULT_WEEK_TICKETS));
  const lease_headroom_usd = row.lease_headroom_usd;
  return { lease_usd, lease_headroom_usd, total_lease_usd: Math.round((lease_usd + lease_headroom_usd) * 100) / 100 };
}

/** Populate missing lease_usd and/or lease_headroom_usd on a cell using Wave 4 multi-repo defaults without overriding explicit values. */
export function applyWave4LeaseDefaults<T extends WeekCell>(cell: T, tickets = WAVE3_DEFAULT_WEEK_TICKETS): T {
  const rec = defaultWave4WeekCellLease(cell.model, cell.arm, tickets);
  if (!rec) return { ...cell };
  return {
    ...cell,
    lease_usd: cell.lease_usd ?? rec.lease_usd,
    lease_headroom_usd: cell.lease_headroom_usd ?? rec.lease_headroom_usd,
  };
}

/** Populate missing lease_usd and/or lease_headroom_usd on a cell using Wave 3 defaults without overriding explicit values. */
export function applyWave3LeaseDefaults<T extends WeekCell>(cell: T, tickets = WAVE3_DEFAULT_WEEK_TICKETS): T {
  const rec = defaultWeekCellLease(cell.model, cell.arm, tickets);
  if (!rec) return { ...cell };
  return {
    ...cell,
    lease_usd: cell.lease_usd ?? rec.lease_usd,
    lease_headroom_usd: cell.lease_headroom_usd ?? rec.lease_headroom_usd,
  };
}

/** Advisory checks flagging week-plan cells whose lease_usd or lease_headroom_usd falls below the Wave 3 defaults
 *  for their window ticket count (e.g., Wave 2's $2.80 Opus headroom or $8.75-$9.50 12-ticket plain/gbrain leases). */
export function leaseSizingWarnings(plan: WeekPlan): string[] {
  const p = plan.prereg;
  const out: string[] = [];
  for (const c of p.cells) {
    const cellRuns = plan.weekRuns.filter((x) => x.cell.id === c.id);
    if (!cellRuns.length) continue;
    const maxTickets = Math.max(...cellRuns.map((x) => x.tickets?.length ?? plan.windows[x.window]!.tickets.length));
    const rec = defaultWeekCellLease(c.model, c.arm, maxTickets);
    if (!rec) continue;
    const base = c.lease_usd ?? p.lease_usd_per_week_run;
    const headroom = c.lease_headroom_usd ?? p.lease_headroom_usd ?? 0;
    if (headroom + 1e-9 < rec.lease_headroom_usd) {
      out.push('cell ' + c.id + ': lease_headroom_usd $' + headroom.toFixed(2) + ' is below the Wave 3 post-#53 default $' + rec.lease_headroom_usd.toFixed(2) + ' for ' + c.model);
    }
    if (base + 1e-9 < rec.lease_usd) {
      out.push('cell ' + c.id + ': base lease_usd $' + base.toFixed(2) + ' is below the Wave 3 ' + maxTickets + '-ticket default $' + rec.lease_usd.toFixed(2) + ' for ' + c.model + ' (' + c.arm + ')');
    }
  }
  return out;
}

/** The lease of one week-run of a cell: the cell's own lease_usd (else the plan's lease_usd_per_week_run) plus any
 *  preregistered reservation headroom (lease_headroom_usd). */
export function leaseOf(p: WeekPrereg, c: WeekCell): number {
  const base = c.lease_usd ?? p.lease_usd_per_week_run;
  const headroom = c.lease_headroom_usd ?? p.lease_headroom_usd ?? 0;
  return base + headroom;
}

/** The between-ticket spend stop for one week-run of a cell: the cell's spend_stop_usd when set, else its base lease_usd
 *  whenever lease_headroom_usd adds reservation headroom above it. */
export function spendStopOf(p: WeekPrereg, c: WeekCell): number | undefined {
  if (c.spend_stop_usd !== undefined) return c.spend_stop_usd;
  const headroom = c.lease_headroom_usd ?? p.lease_headroom_usd ?? 0;
  return headroom > 0 ? (c.lease_usd ?? p.lease_usd_per_week_run) : undefined;
}

export function shardWeekRuns(plan: WeekPlan, name: string): WeekRun[] {
  const s = plan.prereg.shards.find((x) => x.name === name) ?? fail('shard ' + name + ' is not a shard of the preregistration');
  return s.week_runs.map((k) => plan.weekRuns.find((x) => x.key === k)!);
}

/** The tickets the half-way look reads: every ticket of every half-way week-run. */
export function lookTickets(plan: WeekPlan): number {
  return plan.weekRuns.filter((x) => plan.halfWay.includes(x.key)).reduce((n, x) => n + plan.windows[x.window]!.tickets.length, 0);
}

export interface WeekGo { schema: 'week-look-go/1'; run_id: string; prereg_sha256: string; look_tickets: number; decisions: Record<string, 'continue' | 'stop'>;
  meter_usd: number; projection_usd: number; all_in_stop_usd: number; written_at: string;
  /** Look runner provenance bound for fresh-VM --phase rest starts without a copied look manifest.json. */
  commit?: string; dirty?: boolean; uncounted?: string | null; fake_upstream?: boolean;
  /** Verified metered spend accumulated during --phase look, carried into run_spend_stop_usd on fresh rest VMs. */
  look_metered_usd?: number }

/** The go file for the second half: the look read every ticket of the half-way week-runs, the all-in meter is under the
 *  stop, the re-projection from counted prices is not above it, and every model has a decision. */
export function checkGo(plan: WeekPlan, go: WeekGo): WeekGo {
  const stopAt = plan.prereg.all_in_stop_usd ?? fail('the plan has no all_in_stop_usd');
  if (go.schema !== 'week-look-go/1') fail('the go file is not week-look-go/1');
  if (go.run_id !== plan.prereg.run_id) fail('the go file is for run ' + go.run_id + ', not ' + plan.prereg.run_id);
  if (go.prereg_sha256 !== createHash('sha256').update(readFileSync(plan.file)).digest('hex')) fail('the go file was written for another version of ' + plan.file);
  if (go.look_tickets !== lookTickets(plan)) fail('the look read ' + go.look_tickets + ' tickets, not the ' + lookTickets(plan) + ' of the half-way week-runs');
  if (!(typeof go.meter_usd === 'number' && go.meter_usd < stopAt)) fail('the all-in meter reads $' + go.meter_usd + ', at or past the $' + stopAt + ' stop');
  if (!(typeof go.projection_usd === 'number' && go.projection_usd <= stopAt)) fail('the re-projected total is $' + go.projection_usd + ', above the $' + stopAt + ' stop');
  for (const m of new Set(plan.prereg.cells.map((c) => c.model))) {
    const dec = go.decisions?.[m];
    if (dec !== 'continue' && dec !== 'stop') fail('the go file has no decision for ' + m);
    if (plan.prereg.interim_descriptive_only && dec === 'stop') fail('the go file sets ' + m + ' to stop, which is refused for an interim_descriptive_only plan (no early inferential stop)');
  }
  if (go.commit !== undefined && !(typeof go.commit === 'string' && /^[0-9a-f]{40}$/i.test(go.commit))) fail('the go file commit must be a 40-character git SHA');
  if (go.dirty !== undefined && typeof go.dirty !== 'boolean') fail('the go file dirty flag must be a boolean');
  if (go.uncounted !== undefined && go.uncounted !== null && typeof go.uncounted !== 'string') fail('the go file uncounted must be a string or null');
  if (go.fake_upstream !== undefined && typeof go.fake_upstream !== 'boolean') fail('the go file fake_upstream flag must be a boolean');
  if (go.look_metered_usd !== undefined && !(typeof go.look_metered_usd === 'number' && Number.isFinite(go.look_metered_usd) && go.look_metered_usd >= 0)) fail('the go file look_metered_usd must be a non-negative finite number');
  // The all-in meter counts the look's metered spend among its parts, so it can never read less than that part alone.
  if (go.look_metered_usd !== undefined && go.look_metered_usd > go.meter_usd + 1e-6) fail('the go file look_metered_usd ($' + go.look_metered_usd + ') is above its all-in meter_usd ($' + go.meter_usd + '); the all-in meter includes the look\'s metered spend and cannot be less than it');
  return go;
}

export interface LookManifestProvenance {
  schema?: string;
  run_id?: string;
  prereg_sha256?: string;
  phase?: string;
  commit?: string;
  dirty?: boolean;
  uncounted?: string | null;
  fake_upstream?: boolean;
}

type InterimCellStats = { spend_usd?: unknown; tickets?: unknown; infra_errors?: unknown; harness_errors?: unknown };
type InterimCells = Record<string, InterimCellStats | null> | Array<InterimCellStats | null>;
const INTERIM_OPERATIONAL_MAX_ERROR_RATE = 0.10;

/** The look's metered spend as the interim analysis reports it: the sum of every finite spend_usd over models[*].cells[*].
 *  With `plan`, every cell of the plan must be there with a finite, non-negative spend_usd, at models[<model>].cells[<arm>]
 *  (scripts/week-eng/analysis.py keys a QM cell as "qm", any other by its arm): a report that lacks a planned cell, or
 *  holds no number for it, is partial and cannot stand as the floor under --look-metered-usd (HE-WEEK-001). */
export function interimMeteredUsd(interim: { models?: Record<string, { cells?: InterimCells } | null> }, plan?: WeekPlan): number {
  if (plan) {
    for (const cell of plan.prereg.cells) {
      const key = cell.harness === 'qm' ? 'qm' : cell.arm;
      const cells = interim.models?.[cell.model]?.cells;
      const v = cells && !Array.isArray(cells) ? cells[key]?.spend_usd : undefined;
      if (!(typeof v === 'number' && Number.isFinite(v) && v >= 0)) fail('the interim analysis reports no spend_usd for planned cell ' + cell.id + ' (models["' + cell.model + '"].cells["' + key + '"]); a partial report cannot bound --look-metered-usd');
    }
  }
  let sum = 0;
  for (const m of Object.values(interim.models ?? {})) {
    const cells = m?.cells;
    for (const c of Array.isArray(cells) ? cells : Object.values(cells ?? {})) {
      const v = c?.spend_usd;
      if (typeof v === 'number' && Number.isFinite(v)) sum += v;
    }
  }
  return sum;
}

/** The go command's provenance flags. Each pair is exclusive; a flag left out leaves its field for --look-manifest. */
export function goFlags(argv: string[]): { commit?: string; dirty?: boolean; uncounted?: string | null; fakeUpstream?: boolean } {
  const has = (...names: string[]) => names.some((n) => argv.includes(n));
  const value = (n: string) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : undefined);
  const clean = has('--no-dirty', '--clean');
  const live = has('--live-upstream', '--no-fake-upstream');
  if (has('--dirty') && clean) fail('--dirty and --no-dirty (or --clean) cannot both be given');
  if (has('--fake-upstream') && live) fail('--fake-upstream and --live-upstream (or --no-fake-upstream) cannot both be given');
  if (has('--uncounted') && has('--counted')) fail('--uncounted and --counted cannot both be given');
  const reason = value('--uncounted');
  if (has('--uncounted') && (!reason || reason.startsWith('--'))) fail('--uncounted needs a reason');
  return {
    ...(value('--commit') !== undefined ? { commit: value('--commit') } : {}),
    ...(has('--dirty') ? { dirty: true } : clean ? { dirty: false } : {}),
    ...(has('--fake-upstream') ? { fakeUpstream: true } : live ? { fakeUpstream: false } : {}),
    ...(has('--uncounted') ? { uncounted: reason } : has('--counted') ? { uncounted: null } : {}),
  };
}

/** Build and validate a week-look-go/1 receipt, binding optional look manifest provenance to the plan and rejecting conflicting
 *  overrides. look_metered_usd, when given, may not be under the look spend the interim analysis reports (interimMeteredUsd):
 *  the rest phase adds it to run_spend_stop_usd's meter, so a lower figure would hide spend the look already made. */
export function buildGo(
  plan: WeekPlan,
  interim: { plan_sha256?: string; look_windows?: string[]; look_tickets?: number; models?: Record<string, { interim?: { stop_for_win?: boolean }; cells?: InterimCells }> },
  o: {
    meterUsd: number;
    projectionUsd: number;
    lookManifest?: LookManifestProvenance | null;
    commit?: string;
    dirty?: boolean;
    uncounted?: string | null;
    fakeUpstream?: boolean;
    lookMeteredUsd?: number;
  },
): WeekGo {
  const planSha = createHash('sha256').update(readFileSync(plan.file)).digest('hex');
  if (interim.plan_sha256 !== planSha) fail('the interim analysis read another plan (' + interim.plan_sha256 + '), not ' + plan.file);
  const ids = plan.prereg.windows.map((w) => w.id);
  if (JSON.stringify(interim.look_windows) !== JSON.stringify(ids.slice(0, Math.ceil(ids.length / 2)))) fail('the interim analysis read other look windows than the first half of the plan');
  if (plan.prereg.interim_descriptive_only) {
    for (const cell of plan.prereg.cells) {
      const key = cell.harness === 'qm' ? 'qm' : cell.arm;
      const cells = interim.models?.[cell.model]?.cells;
      const row = cells && !Array.isArray(cells) ? cells[key] : undefined;
      const tickets = row?.tickets;
      const infra = row?.infra_errors;
      const harness = row?.harness_errors;
      if (!(typeof tickets === 'number' && Number.isInteger(tickets) && tickets > 0)
        || !(typeof infra === 'number' && Number.isInteger(infra) && infra >= 0)
        || !(typeof harness === 'number' && Number.isInteger(harness) && harness >= 0)) {
        fail('the interim analysis lacks finite tickets/infra_errors/harness_errors for planned cell ' + cell.id + ' (models["' + cell.model + '"].cells["' + key + '"]); operational gate fails closed');
      }
      const errs = infra + harness;
      if (errs / tickets > INTERIM_OPERATIONAL_MAX_ERROR_RATE + 1e-12) {
        fail('cell ' + cell.id + ' has ' + errs + '/' + tickets + ' (' + ((100 * errs) / tickets).toFixed(1) + '%) infra+harness errors, exceeding the 10% operational gate; stop and fix before releasing the second half');
      }
    }
  }
  const decisions: Record<string, 'continue' | 'stop'> = {};
  for (const m of new Set(plan.prereg.cells.map((c) => c.model))) {
    const d = interim.models?.[m]?.interim ?? fail('the interim analysis has no look decision for ' + m);
    decisions[m] = plan.prereg.interim_descriptive_only ? 'continue' : (d.stop_for_win ? 'stop' : 'continue');
  }
  const lm = o.lookManifest ?? null;
  if (lm !== null) {
    if (lm.schema !== 'week-shard-manifest/1') fail('the --look-manifest has wrong schema (' + String(lm.schema) + '); expected week-shard-manifest/1');
    if (lm.run_id !== plan.prereg.run_id) fail('the --look-manifest is for run ' + String(lm.run_id) + ', not ' + plan.prereg.run_id);
    if (lm.prereg_sha256 !== planSha) fail('the --look-manifest has prereg_sha256 ' + String(lm.prereg_sha256) + ', not ' + planSha);
    if (lm.phase !== 'look' && lm.phase !== 'all') fail('the --look-manifest has phase ' + String(lm.phase) + '; expected look or all');
    if (typeof lm.commit !== 'string' || !/^[0-9a-f]{40}$/i.test(lm.commit)) fail('the --look-manifest commit must be a 40-character git SHA');
    if (typeof lm.dirty !== 'boolean') fail('the --look-manifest dirty flag must be a boolean');
    if (lm.uncounted !== null && lm.uncounted !== undefined && typeof lm.uncounted !== 'string') fail('the --look-manifest uncounted must be a string or null');
    if (typeof lm.fake_upstream !== 'boolean') fail('the --look-manifest fake_upstream flag must be a boolean');
    const lmUncounted = lm.uncounted ?? null;
    if (o.commit !== undefined && o.commit !== lm.commit) fail('--commit (' + o.commit + ') conflicts with --look-manifest commit (' + lm.commit + ')');
    if (o.dirty !== undefined && o.dirty !== lm.dirty) fail('--dirty conflicts with --look-manifest dirty (' + lm.dirty + ')');
    if (o.uncounted !== undefined && o.uncounted !== lmUncounted) fail('--uncounted (' + String(o.uncounted) + ') conflicts with --look-manifest uncounted (' + String(lmUncounted) + ')');
    if (o.fakeUpstream !== undefined && o.fakeUpstream !== lm.fake_upstream) fail('--fake-upstream conflicts with --look-manifest fake_upstream (' + lm.fake_upstream + ')');
  }
  const goCommit = o.commit ?? lm?.commit;
  const goDirty = o.dirty ?? lm?.dirty;
  const goUncounted = o.uncounted !== undefined ? o.uncounted : lm !== null ? (lm.uncounted ?? null) : undefined;
  const goFake = o.fakeUpstream ?? lm?.fake_upstream;
  if (o.lookMeteredUsd !== undefined) {
    const floor = interimMeteredUsd(interim, plan);
    if (!(o.lookMeteredUsd >= floor - 1e-6)) fail('--look-metered-usd ($' + o.lookMeteredUsd + ') is under the look spend the interim analysis reports ($' + floor.toFixed(6) + ', the sum of spend_usd over its cells); give the look\'s metered spend, which is at least that');
  }
  return checkGo(plan, {
    schema: 'week-look-go/1', run_id: plan.prereg.run_id, prereg_sha256: planSha,
    look_tickets: interim.look_tickets as number, decisions, meter_usd: o.meterUsd,
    projection_usd: o.projectionUsd, all_in_stop_usd: plan.prereg.all_in_stop_usd!, written_at: new Date().toISOString(),
    ...(goCommit !== undefined ? { commit: goCommit } : {}), ...(goDirty !== undefined ? { dirty: goDirty } : {}),
    ...(goUncounted !== undefined ? { uncounted: goUncounted } : {}), ...(goFake !== undefined ? { fake_upstream: goFake } : {}),
    ...(o.lookMeteredUsd !== undefined ? { look_metered_usd: o.lookMeteredUsd } : {}),
  });
}

if (import.meta.main) {
  const [cmd, ...argv] = process.argv.slice(2);
  const flag = (n: string) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : undefined);
  try {
    if (cmd === 'size') {
      let tickets = WAVE3_DEFAULT_WEEK_TICKETS;
      if (argv.includes('--tickets')) {
        const raw = flag('--tickets');
        if (!raw || raw.startsWith('--')) fail('size --tickets needs a positive integer');
        tickets = Number(raw);
      }
      let wave = '3';
      if (argv.includes('--wave')) {
        const rawWave = flag('--wave');
        if (rawWave !== '3' && rawWave !== '4') fail('size --wave must be 3 or 4');
        wave = rawWave;
      }
      const table = wave === '4' ? WAVE4_WEEK_LEASE_DEFAULTS : WAVE3_WEEK_LEASE_DEFAULTS;
      const calc = wave === '4' ? defaultWave4WeekCellLease : defaultWeekCellLease;
      for (const [model, arms] of Object.entries(table)) {
        for (const arm of Object.keys(arms) as WeekArm[]) {
          const s = calc(model, arm, tickets)!;
          console.log(model + ' ' + arm + ' (' + tickets + 't): lease_usd=$' + s.lease_usd.toFixed(2) + ' lease_headroom_usd=$' + s.lease_headroom_usd.toFixed(2) + ' total=$' + s.total_lease_usd.toFixed(2));
        }
      }
      process.exit(0);
    }
    const plan = loadWeekPlan(flag('--prereg') ?? fail(cmd + ' needs --prereg'), flag('--cache') ?? null);
    if (cmd === 'go') {
      const interim = JSON.parse(readFileSync(flag('--interim') ?? fail('go needs --interim <results>/interim/analysis.json'), 'utf8'));
      const lookManifestPath = flag('--look-manifest');
      const lookManifest = lookManifestPath ? JSON.parse(readFileSync(lookManifestPath, 'utf8')) as LookManifestProvenance : null;
      const lookMeteredFlag = flag('--look-metered-usd');
      const go = buildGo(plan, interim, {
        meterUsd: Number(flag('--meter-usd') ?? fail('go needs --meter-usd')),
        projectionUsd: Number(flag('--projection-usd') ?? fail('go needs --projection-usd')),
        lookManifest,
        ...goFlags(argv),
        lookMeteredUsd: lookMeteredFlag !== undefined ? Number(lookMeteredFlag) : undefined,
      });
      writeFileSync(flag('--out') ?? fail('go needs --out'), JSON.stringify(go, null, 2) + '\n');
      console.log('go: ' + Object.entries(go.decisions).map(([m, d]) => m + ' ' + d).join(', ') + '; meter $' + go.meter_usd + ', projection $' + go.projection_usd + ' of $' + go.all_in_stop_usd);
    } else if (cmd === 'shard') for (const r of shardWeekRuns(plan, flag('--name') ?? fail('shard needs --name'))) console.log(r.key);
    else if (cmd === 'show' || cmd === 'check') {
      const p = plan.prereg;
      console.log('run ' + p.run_id + ': ' + p.cells.length + ' cell(s), ' + Object.keys(plan.windows).length + ' window(s), ' + p.runs_per_window + ' run(s) per window, ' + plan.weekRuns.length + ' week-run(s), ' + p.shards.length + ' shard(s), $' + plan.weekRuns.reduce((n, x) => n + leaseOf(p, x.cell), 0).toFixed(2) + ' of leases');
      if (cmd === 'show') {
        for (const w of Object.values(plan.windows)) console.log('window ' + w.window + ': ' + w.tickets.length + ' ticket(s), ' + w.repo + ' (' + w.licence + ')' + (w.history_dir ? ', background folder ' + w.history_dir : ''));
        for (const c of p.cells) console.log('cell ' + c.id + ': ' + plan.weekRuns.filter((x) => x.cell.id === c.id).length + ' week-run(s) at $' + leaseOf(p, c) + (c.max_cell_usd ? ', ceiling $' + c.max_cell_usd : ''));
        console.log('half-way look: ' + plan.halfWay.length + ' week-run(s), the first half of the windows in plan order in every cell');
        for (const w of leaseSizingWarnings(plan)) console.log('lease-warning: ' + w);
      }
    } else fail('unknown command ' + cmd);
  } catch (e) {
    console.error((e as Error).message);
    process.exit(2);
  }
}
