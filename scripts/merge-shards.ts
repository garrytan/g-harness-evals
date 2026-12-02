#!/usr/bin/env bun
// Merge the shards of one run into the results directory the report scripts read (CREW.md, Parallelism: a long run is
// sharded by whole cells across machines, each shard a clean checkout at the same commit running `plan` itself, trials
// sequential within a shard).
//
//   bun scripts/merge-shards.ts --out <results dir> --shard <name>=<shard results dir> [--shard <name>=<dir> ...] [--sealed-root <dir>] [--partial [--vm-lost <cell> ...]] [--stage1-look | --stopped-at-look] [--skipped-by-rule <cell>[=<reason>] ...] [--cells a,b] [--amendment <commit> ...]
//
// --partial (internal-task, plan decision 9's stop rule): a run that stopped on its cap is reported from what exists and is never
// resumed or backfilled. The merge then accepts manifest trials that no shard recorded, writes them, in manifest order,
// to unstarted.json ({ run_id, count, trials: [{ id, cell }], cap_stops }) and writes trials.jsonl with the recorded trials
// only. Each shard with unstarted trials must show its own cap stop: the trials it runs (its cells' trials, interleaved in
// manifest order, and for a half shard only its half's tasks) have an unbroken recorded start whose last record has cap_stop
// (scripts/run-shard.sh runs the runner with --stop-on-cap, which records the refused trial and ends the shard), backed by
// a cap refusal under that trial's key at or after its started_at in the shard's proxy-usage.ndjson (cap_stop alone can come
// from an earlier attempt, runner/trial/proxy.ts summarizeUsage; see TODOS.md). A shard with no record, with a hole before
// a later record, or whose last record is not a cap stop, is refused, and so is a cell no shard given runs: a shard lost to
// a crash or a failed copy-back is finished with run --resume. cap_stops lists the evidence for every cell with unstarted
// trials ({ cell, shard, cap_stop_trial }, the shard's one cap stop for each of its cells). Every other refusal still applies.
// Without --partial a missing trial is a refusal.
// --stage1-look (a run planned in two, R113): the preregistered look after stage 1 merges the half 1 shards alone, so a cell
// held by a half 1 shard owes only the tasks its task-half.json lists. A half 2 shard is refused. Without it, a cell held by
// half shards owes every planned trial, so a final merge that leaves out a half's shard is refused, with --partial too.
// Either way the halves' task-half.json lists must split each cell's tasks (no task in both, none in neither), and a half 1
// list must hold at least half the cell's tasks.
// --stopped-at-look (a run planned in two whose look stopped, R113): the look stops every code cell together or none, and
// then no stage 2 runs, so the final results are the half 1 code shards and the plan cells' whole shards. It owes what
// --stage1-look owes (a half shard's cell exactly its half 1 tasks, every other cell all its planned trials) and refuses a
// half 2 shard, --stage1-look, and half 1 lists that differ between shards. With --partial, a cell that stopped on its cap
// (a plan cell's whole shard, or a code cell's half 1 shard) is taken as --partial takes it, reported incomplete. shards.json records it under
// stopped_at_look ({ half: 1, cells, shards, reason }), which scripts/sealed/export.ts reads to decide the run at the half
// look. Without it, a cell held by one half's shard alone is still refused.
// Both look merges write the half 1 shards' task list to <out>/task-half.json when every half shard lists the same tasks,
// for scripts/return-analysis.py --look half.
// --vm-lost <cell> (with --partial; matrix-mu-2026-11, whose preregistration refuses --resume): a cell whose VM was lost
// mid-run is merged with no trial at all, its shard left out, and listed in unstarted.json's vm_lost. Its partial trials
// are reported from the backup copy, apart from the comparisons. A named cell with any recorded trial is refused.
// --skipped-by-rule <cell>[=<reason>] (with or without --partial; harness-zero-select-2026-11's conditional no-eh-sol cell): a
// planned cell that the preregistration's own conditional rule did not run is merged with no trial. It must be in the manifest,
// have no recorded trial and not also be --vm-lost. Its trials are neither missing nor unstarted, and shards.json records it
// under skipped_by_rule ({ cell, reason, planned_trials }), with "the preregistration's conditional rule did not run this
// cell" as the reason when none is given. A missing cell that is not named is still refused.
//
// What it builds, refusing (exit 2, naming the offender) rather than guessing:
//   manifest.json      the first shard's; every other shard's manifest must agree once created_at is removed (run_id,
//                      prereg sha256, cells, trials, ceilings) and is kept as <name>.manifest.json; a sealed block must
//                      name the same set and the same opening (openingDiff on its receipt), so a shard planned from a
//                      receipt rewritten by resuming that opening merges
//   trials.jsonl       every shard's records in the manifest's trial order; a trial id in two shards, in no shard, or in a
//                      shard but not in the manifest is a refusal
//   trials/            each shard's trial directories; a cell directory present in two shards is a refusal, except in the two
//                      shards of a run planned in two (scripts/run-shard.sh --task-half; shard.json task_half 1 and 2), whose
//                      trial ids and trial directories must not overlap; shards.json's task_halves names those cells' shards
//   <name>.ledger.sqlite, <name>.proxy.log, <name>.proxy-usage.ndjson, <name>.ablation.ndjson (prompt archaeology), <name>.run-summary.json, <name>.run.log,
//   <name>.recovery.json (to-trials.ts recover's counts and spend, which analyze.ts reads for a recovered shard),
//   <name>.reconcile*.json, <name>.leak-preflight-<scope>-<split>[-conversation].json, <name>.preflight-*/ (without tokens.json or ingest-tokens.json: the brain's tokens stay on the shard), <name>.laneb/ (a Lane B
//                      shard's Lane B run root: Harbor jobs, Lane B proxy sessions and ledger, docs/gstack-laneb.md), <name>.gbrain-install/ (the first shard's gbrain-install/ is also copied
//                      under its own name), <name>.shard.json: each shard's own files under its name
//   set-worlds.json    the shards' set-world pins (runner/run.ts SET_WORLDS_FILE), which must be identical; absent when no
//                      shard has one
//   shards.json        { cells: { <cell id>: <shard name> }, shards: { <name>: { machine, commit, images, source, trials,
//                      cells } } }, machine, commit and images from the shard's shard.json ({name, machine, commit, images},
//                      written by whoever dispatched the shard) when it carries one, null otherwise; a shard.json whose
//                      name is not the --shard name is a refusal
// compare-run.ts --pair gbrain reads shards.json to label every cost and latency row with the machines the two cells ran on.
// --cells a,b (v0.4): the run ran only these cells of its preregistration (a calibration round or the frozen-dev read,
// whose rule picks a subset of the preregistered cells). Only their trials are planned: every rule above reads the listed
// cells' trials as the manifest, a trial of an unlisted cell is a refusal, and a listed cell the manifest does not hold is a
// refusal, and so is a shard without a preflight-clean-arm.json that records clean: true (the v0.4 runs' clean-arm
// preflight, scripts/run-shard.sh --clean-arm-preflight). manifest.json is then the first shard's restricted to those cells (cells, trials, per-cell ceilings and their
// total) with a "subset" block giving the preregistration's full cell and trial counts; every shard's own manifest is kept whole.
// --amendment <commit> (shared-brain-access-2026-11's lease amendment): shards planned after a dated amendment changed the
// preregistration hold a different prereg_sha256 and spend_cap_usd. Each --amendment names a commit in this checkout's history
// whose preregistration for the run hashes to such a shard's prereg_sha256; a shard planned under it may differ from the first
// shard's manifest in those two fields only. An amendment that no shard was planned under, or that names the first shard's own
// preregistration, is refused, and shards.json lists each amendment with its shards. Without --amendment any difference is refused.
// The merged manifest.json stays the first shard's, with the original prereg_sha256 and spend_cap_usd; the amended values are in
// shards.json's amendments and in each amended shard's <name>.manifest.json. So name a shard planned under the original
// preregistration first: the order of --shard decides which plan manifest.json carries.
// Nothing is written until every check has passed, and an --out that already holds trials.jsonl, unstarted.json or a
// proxy usage log is refused.
// A sealed run (its manifest.json has a "sealed" block, docs/sealed-custody.md) is merged inside custody with
// --sealed-root <the opened root>, or refused under HE-SEALED-001: a refusal names trial ids, which carry task ids, so
// under the sealed output guard it goes whole to <out>/merge-shards.sealed.log and the terminal gets the merged counts only.
// Every shard's manifest decides: a mix of sealed and plaintext shards is HE-SEALED-001. Before the guard writes its log,
// a sealed merge refuses (HE-SEALED-002) an --out, a --sealed-root or a shard directory inside a git work tree, and
// (HE-SEALED-003) a root whose opening-receipt.json is missing or names another opening than the manifest's. A manifest,
// trials.jsonl or receipt that is not JSON is refused naming the file, the line and the parser's error class only.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { UsageLine } from '../runner/proxy/metering-proxy.ts';
import { isCapRefusal } from '../runner/trial/proxy.ts';
import type { TrialRecord } from '../runner/contracts.ts';
import { RunnerError } from '../runner/errors.ts';
import { sealedGuard } from '../runner/heldout/guard.ts';
import { openingDiff, readJsonFile, readJsonLines, type OpeningReceipt } from '../runner/heldout/sealed.ts';
import { insideGitTree } from './sealed/custody.ts';
import { SET_WORLDS_FILE } from '../runner/run.ts';
import { layoutProblem, type LeakPreflightRecord } from '../runner/trial/gbrain-leak-preflight.ts';

export interface ShardInput { name: string; dir: string }
export interface ShardInfo { name: string; machine: string | null; commit: string | null; images: unknown; source: string; trials: number; cells: string[] }
export interface CapStopEvidence { cell: string; shard: string; cap_stop_trial: string }
export interface SkippedByRule { cell: string; reason: string; planned_trials: number }
export interface AmendedPlan { commit: string; prereg_sha256: string }
export interface AmendmentRecord extends AmendedPlan { spend_cap_usd: unknown; shards: string[] }
export interface StoppedAtLook { half: 1; cells: string[]; shards: string[]; reason: string }
export interface ShardsFile { cells: Record<string, string>; shards: Record<string, ShardInfo>; skipped_by_rule?: SkippedByRule[]; amendments?: AmendmentRecord[]; task_halves?: Record<string, string[]>; stopped_at_look?: StoppedAtLook; stage1_look?: Stage1Look }
/** The input of the half look (--stage1-look): half 1 alone, never a run's results, so scripts/sealed/export.ts refuses it. */
export interface Stage1Look { half: 1; shards: string[]; reason: string }

export class MergeError extends Error {}

const canonical = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x));
export const SECRET_FILES = new Set(['token', 'token.tmp', 'tokens.json', 'ingest-tokens.json', 'tokens.json.tmp', 'ingest-tokens.json.tmp']);
const PER_SHARD_FILES = ['ledger.sqlite', 'proxy.log', 'proxy-usage.ndjson', 'ablation.ndjson', 'run-summary.json', 'run.log', 'shard.json', 'recovery.json'];
const perShard = (entry: string) => PER_SHARD_FILES.includes(entry) || /^reconcile.*\.json$/.test(entry) || /^(leak-)?preflight-/.test(entry) || entry === 'gbrain-install' || entry === 'laneb';

/** A leak preflight record whose layout hashes read the shard's own copies of the files it hashed, with what differs between
 *  two builds of one layout left out: the manifest without built_at and the import timings (duration_s), and the ingest
 *  tokens by the sources they write to, not the token values. A record whose files the shard holds no copy of is refused. */
function crossShardLayout(dir: string, record: LeakPreflightRecord, at: string): LeakPreflightRecord {
  const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
  const copies = readdirSync(dir).filter((e) => /^preflight-/.test(e) && statSync(join(dir, e)).isDirectory());
  const find = (file: string, hash: string) => copies.map((e) => join(dir, e, file)).find((p) => existsSync(p) && sha(readFileSync(p)) === hash);
  const manifestPath = find('manifest.json', record.layout.manifest_sha256);
  const tokensPath = find('ingest-tokens.json', record.layout.ingest_tokens_sha256);
  if (!manifestPath || !tokensPath) throw new MergeError(`${at}: no preflight directory in its shard holds the ${manifestPath ? 'ingest-tokens.json' : 'manifest.json'} whose sha256 the record names, so its brain layout can't be compared with other shards`);
  const stable = (v: unknown): unknown => Array.isArray(v) ? v.map(stable) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([k]) => k !== 'built_at' && k !== 'duration_s').map(([k, x]) => [k, stable(x)])) : v;
  const tokens = readJsonFile<{ schema_version?: unknown; brain?: unknown; split?: unknown; sources?: Record<string, unknown> }>(tokensPath);
  return { ...record, layout: { ...record.layout, manifest_sha256: sha(canonical(stable(readJsonFile<unknown>(manifestPath)))), ingest_tokens_sha256: sha(canonical({ schema_version: tokens.schema_version, brain: tokens.brain, split: tokens.split, sources: Object.keys(tokens.sources ?? {}).sort() })) } };
}

/** Plan the merge without writing: every refusal is raised here. */
export interface MergeOptions { partial?: boolean; stage1Look?: boolean; stoppedAtLook?: boolean; vmLost?: string[]; skippedByRule?: Array<{ cell: string; reason: string }>; cells?: string[]; amendments?: AmendedPlan[] }

export function planMerge(out: string, shards: ShardInput[], options: MergeOptions = {}): { manifest: { run_id: string; trials: Array<{ id: string; cell: string }> } & Record<string, unknown>; subset: boolean; rows: TrialRecord[]; shardsFile: ShardsFile; copies: Array<{ from: string; to: string }>; unstarted: Array<{ id: string; cell: string }>; capStops: CapStopEvidence[]; vmLost: string[]; taskHalf: { half: 1; tasks: string[] } | null } {
  const only = options.cells;
  const look = options.stoppedAtLook ? '--stopped-at-look' : options.stage1Look ? '--stage1-look' : null;
  if (options.stoppedAtLook && options.stage1Look) throw new MergeError('--stopped-at-look and --stage1-look are exclusive: --stage1-look merges the half 1 shards for the look, --stopped-at-look merges them as the final results of a run the look stopped');
  if (!shards.length) throw new MergeError('no shards: pass --shard <name>=<dir> at least once');
  const names = new Set<string>();
  for (const s of shards) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(s.name)) throw new MergeError(`shard name ${JSON.stringify(s.name)} must be letters, digits, dot, underscore or dash`);
    if (names.has(s.name)) throw new MergeError(`shard name ${s.name} given twice`);
    names.add(s.name);
    for (const f of ['manifest.json', 'trials.jsonl']) if (!existsSync(join(s.dir, f))) throw new MergeError(`shard ${s.name}: ${join(s.dir, f)} is missing`);
  }
  if (existsSync(join(out, 'trials.jsonl'))) throw new MergeError(`${out} already holds trials.jsonl; merge into an empty directory`);
  const stale = existsSync(out) ? readdirSync(out).filter((f) => f === 'unstarted.json' || /(^|[.])proxy-usage[.]ndjson$/.test(f)) : [];
  if (stale.length) throw new MergeError(`${out} already holds ${stale.slice(0, 3).join(', ')} from an earlier merge; merge into an empty directory`);
  type Sealed = { set: string; receipt_sha256?: string; receipt: OpeningReceipt };
  const manifests = shards.map((s) => readJsonFile<{ run_id: string; created_at?: string; sealed?: Sealed; trials: Array<{ id: string; cell: string; task?: string }> } & Record<string, unknown>>(join(s.dir, 'manifest.json')));
  const strip = ({ created_at: _c, sealed: _s, ...rest }: Record<string, unknown>) => rest;
  const first = manifests[0]!;
  // A shard planned after the opening was resumed holds the rewritten receipt (and its sha256): the same opening merges.
  const sealedDiff = (a?: Sealed, b?: Sealed): string[] => (!a || !b ? (a || b ? ['sealed'] : []) : a.set !== b.set ? ['sealed.set'] : openingDiff(a.receipt, b.receipt).map((k) => `sealed.receipt.${k}`));
  const amended = new Set((options.amendments ?? []).map((x) => x.prereg_sha256));
  manifests.forEach((m, i) => {
    if (i === 0) return;
    const a = strip(first), b = strip(m);
    const differing = [...[...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => canonical(a[k]) !== canonical(b[k])), ...sealedDiff(first.sealed, m.sealed)];
    if (differing.length && amended.has(String(m.prereg_sha256)) && differing.every((k) => k === 'prereg_sha256' || k === 'spend_cap_usd')) return;
    if (differing.length) throw new MergeError(`shard ${shards[i]!.name}: manifest.json differs from shard ${shards[0]!.name}'s in ${differing.join(', ')}; every shard must run plan at the same commit on the same preregistration`);
  });
  const amendments: AmendmentRecord[] = (options.amendments ?? []).map((x) => {
    if (x.prereg_sha256 === first.prereg_sha256) throw new MergeError(`--amendment ${x.commit}: its preregistration is the one shard ${shards[0]!.name} was planned under; an amendment names a later preregistration`);
    const under = shards.filter((_, i) => manifests[i]!.prereg_sha256 === x.prereg_sha256);
    if (!under.length) throw new MergeError(`--amendment ${x.commit}: no shard was planned under its preregistration (sha256 ${x.prereg_sha256.slice(0, 12)})`);
    return { ...x, spend_cap_usd: manifests[shards.indexOf(under[0]!)]!.spend_cap_usd, shards: under.map((u) => u.name) };
  });
  const manifestCells = (first.cells as Array<{ id: string }> | undefined)?.map((c) => c.id) ?? [...new Set(first.trials.map((t) => t.cell))];
  if (only) {
    if (!only.length || new Set(only).size !== only.length) throw new MergeError('--cells takes a non-empty list of distinct cell ids');
    if (!Array.isArray(first.cells)) throw new MergeError("--cells needs shard manifests that list their cells (runner/run.ts plan writes them); this manifest.json has none");
    for (const s of shards) {
      const pf = join(s.dir, 'preflight-clean-arm.json');
      if (!existsSync(pf)) throw new MergeError(`shard ${s.name}: ${pf} is missing; a --cells merge needs every shard's clean-arm preflight (scripts/run-shard.sh --clean-arm-preflight)`);
      if (readJsonFile<{ clean?: unknown }>(pf).clean !== true) throw new MergeError(`shard ${s.name}: ${pf} does not record clean: true; its arms cannot be shown clean`);
    }
    const unknown = only.filter((c) => !manifestCells.includes(c));
    if (unknown.length) throw new MergeError(`--cells names ${unknown.join(', ')}, not in the manifest`);
  }
  const plannedTrials = only ? first.trials.filter((t) => only.includes(t.cell)) : first.trials;
  const owner = new Map<string, string>();
  const rowsById = new Map<string, TrialRecord>();
  const infos: Record<string, ShardInfo> = {};
  const cellShards = new Map<string, string[]>();
  const listedCells = new Map<string, string[] | null>();
  const halfOf = new Map(shards.map((s) => {
    const half = existsSync(join(s.dir, 'shard.json')) ? readJsonFile<{ task_half?: unknown }>(join(s.dir, 'shard.json')).task_half : undefined;
    return [s.name, half === 1 || half === 2 ? half : null] as const;
  }));
  const halves = (a: string, b: string) => halfOf.get(a) !== null && halfOf.get(b) !== null && halfOf.get(a) !== halfOf.get(b);
  const cellHalves = new Map<string, string[]>();
  for (const s of shards) {
    const rows = readJsonLines<TrialRecord>(join(s.dir, 'trials.jsonl'));
    for (const t of rows) {
      const other = owner.get(t.trial_id);
      if (other) throw new MergeError(`trial ${t.trial_id} is in shards ${other} and ${s.name}; a cell runs on one shard`);
      owner.set(t.trial_id, s.name);
      rowsById.set(t.trial_id, t);
      const held = cellShards.get(t.cell) ?? [];
      if (held.includes(s.name)) continue;
      const clash = held.find((other) => !halves(other, s.name));
      if (clash) throw new MergeError(`cell ${t.cell} has trials in shards ${clash} and ${s.name}; a cell runs on one shard, or on the two shards of a run planned in two (shard.json task_half 1 and 2)`);
      held.push(s.name);
      cellShards.set(t.cell, held);
      if (held.length === 2) cellHalves.set(t.cell, [...held].sort((a, b) => halfOf.get(a)! - halfOf.get(b)!));
    }
    let meta: { name?: unknown; machine?: unknown; commit?: unknown; images?: unknown; cells?: unknown } = {};
    if (existsSync(join(s.dir, 'shard.json'))) {
      meta = readJsonFile<typeof meta>(join(s.dir, 'shard.json'));
      if (meta.name !== undefined && meta.name !== s.name) throw new MergeError(`shard ${s.name}: its shard.json names itself ${JSON.stringify(meta.name)}`);
    }
    listedCells.set(s.name, typeof meta.cells === 'string' && meta.cells ? meta.cells.split(',').map((c) => c.trim()) : null);
    infos[s.name] = { name: s.name, machine: typeof meta.machine === 'string' ? meta.machine : null, commit: typeof meta.commit === 'string' ? meta.commit : null, images: meta.images ?? null, source: s.dir, trials: rows.length, cells: [...new Set(rows.map((t) => t.cell))].sort() };
  }
  const planned = new Set(plannedTrials.map((t) => t.id));
  const halfTasks = new Map<string, Set<string>>();
  for (const s of shards) {
    const half = halfOf.get(s.name);
    if (half === null || half === undefined) continue;
    const file = join(s.dir, 'task-half.json');
    if (!existsSync(file)) throw new MergeError(`shard ${s.name}: shard.json records task_half ${half} but task-half.json, the half's task list the runner writes, is missing, so the half's planned trials cannot be told apart from the other half's`);
    const listed = readJsonFile<{ half?: unknown; tasks?: unknown }>(file);
    if (listed.half !== half || !Array.isArray(listed.tasks) || listed.tasks.some((x) => typeof x !== 'string')) throw new MergeError(`shard ${s.name}: task-half.json does not name half ${half} and its tasks`);
    halfTasks.set(s.name, new Set(listed.tasks as string[]));
  }
  const taskOf = (t: { id: string; task?: string }) => t.task ?? t.id.split('/').at(-2)!;
  for (const [trial, name] of owner) {
    const tasks = halfTasks.get(name);
    if (tasks && !tasks.has(taskOf({ id: trial, task: rowsById.get(trial)!.task }))) throw new MergeError(`shard ${name} records trial ${trial}, whose task is not in its task-half.json (half ${halfOf.get(name)}); a half shard runs only its own half's tasks, and a resume that left out its --task-half ran the other half's too`);
  }
  let taskHalf: { half: 1; tasks: string[] } | null = null;
  if (look) {
    const second = [...halfTasks.keys()].filter((s) => halfOf.get(s) === 2);
    if (second.length) throw new MergeError(`${look} merges the half 1 shards of a run planned in two, and ${second.join(', ')} ${second.length > 1 ? 'are half 2 shards' : 'is a half 2 shard'}`);
    if (!halfTasks.size) throw new MergeError(`${look} merges the half 1 shards of a run planned in two (shard.json task_half 1), and no shard given is one`);
    // The look's analysis (scripts/return-analysis.py --look half) reads one task-half.json beside trials.jsonl.
    const lists = [...halfTasks.values()].map((t) => [...t].sort());
    if (lists.every((l) => JSON.stringify(l) === JSON.stringify(lists[0]))) taskHalf = { half: 1, tasks: lists[0]! };
    else if (options.stoppedAtLook) throw new MergeError(`--stopped-at-look: the half 1 shards' task-half.json lists differ (${[...halfTasks.keys()].join(', ')}), so the results cannot name the one half the look stopped at`);
  }
  const halvesPlanning = (cell: string) => [...halfTasks.keys()].filter((s) => (listedCells.get(s) ?? infos[s]!.cells).includes(cell));
  const owedTrials = look ? plannedTrials.filter((t) => { const hs = halvesPlanning(t.cell); return !hs.length || hs.some((s) => halfTasks.get(s)!.has(taskOf(t))); }) : plannedTrials;
  for (const cell of [...new Set(plannedTrials.map((t) => t.cell))]) {
    const hs = halvesPlanning(cell);
    if (!hs.length) continue;
    const tasks = [...new Set(plannedTrials.filter((t) => t.cell === cell).map(taskOf))];
    const lists = hs.map((s) => tasks.filter((x) => halfTasks.get(s)!.has(x)));
    if (lists.length === 2) {
      const both = lists[0]!.filter((x) => lists[1]!.includes(x)), neither = tasks.filter((x) => !lists[0]!.includes(x) && !lists[1]!.includes(x));
      if (both.length || neither.length) throw new MergeError(`cell ${cell}: the task-half.json lists of shards ${hs.join(' and ')} ${both.length ? `share ${both.join(', ')}` : `leave out ${neither.join(', ')}`}; the two halves of a run planned in two split the cell's tasks between them`);
    }
    hs.forEach((s, i) => {
      if (halfOf.get(s) === 1 && lists[i]!.length < Math.ceil(tasks.length / 2)) throw new MergeError(`shard ${s}: its task-half.json lists ${lists[i]!.length} of cell ${cell}'s ${tasks.length} tasks; half 1 takes the 1st, 3rd, 5th ... task of every family, at least ${Math.ceil(tasks.length / 2)}`);
    });
  }
  const skipped = options.skippedByRule ?? [];
  const skippedCells = skipped.map((s) => s.cell);
  const twice = skippedCells.filter((c, i) => skippedCells.indexOf(c) !== i);
  if (twice.length) throw new MergeError(`--skipped-by-rule names cell(s) twice: ${[...new Set(twice)].join(', ')}`);
  const unknownSkipped = skippedCells.filter((c) => !plannedTrials.some((t) => t.cell === c));
  if (unknownSkipped.length) throw new MergeError(`--skipped-by-rule names cell(s) not in the manifest: ${unknownSkipped.join(', ')}`);
  const recordedSkipped = skippedCells.filter((c) => plannedTrials.some((t) => t.cell === c && owner.has(t.id)));
  if (recordedSkipped.length) throw new MergeError(`--skipped-by-rule cell(s) ${recordedSkipped.join(', ')} have recorded trials in the shards given; a cell the preregistration's rule skipped has none`);
  const lostAndSkipped = skippedCells.filter((c) => (options.vmLost ?? []).includes(c));
  if (lostAndSkipped.length) throw new MergeError(`cell(s) ${lostAndSkipped.join(', ')} named by both --vm-lost and --skipped-by-rule; a cell is one or the other`);
  const missing = owedTrials.filter((t) => !owner.has(t.id) && !skippedCells.includes(t.cell)).map((t) => t.id);
  const shardLogs = new Map<string, UsageLine[]>();
  const capRefusedAfterStart = (dir: string, t: TrialRecord) => {
    const log = join(dir, 'proxy-usage.ndjson');
    if (!shardLogs.has(dir)) shardLogs.set(dir, existsSync(log) ? readFileSync(log, 'utf8').split('\n').flatMap((l) => { try { return [JSON.parse(l) as UsageLine]; } catch { return []; } }) : []);
    const keys = [t.usage?.meter_id, `trial-token:${t.trial_id}`, `sk-trial-${t.trial_id}`].filter(Boolean);
    const start = t.started_at ? Date.parse(t.started_at) : -Infinity;
    return shardLogs.get(dir)!.some((row) => keys.includes(row.key) && Date.parse(row.at) >= start && isCapRefusal(row));
  };
  const vmLost = options.vmLost ?? [];
  if (vmLost.length && !options.partial) throw new MergeError('--vm-lost needs --partial');
  const unknownLost = vmLost.filter((c) => !plannedTrials.some((t) => t.cell === c));
  if (unknownLost.length) throw new MergeError(`--vm-lost names cell(s) not in the manifest: ${unknownLost.join(', ')}`);
  const recordedLost = vmLost.filter((c) => plannedTrials.some((t) => t.cell === c && owner.has(t.id)));
  if (recordedLost.length) throw new MergeError(`--vm-lost cell(s) ${recordedLost.join(', ')} have recorded trials in the shards given; a lost cell is merged with none (leave its shard out and report its partial trials from the backup copy)`);
  const capStops: CapStopEvidence[] = [];
  const unexplained: string[] = [];
  // A cap stop ends its whole shard (scripts/run-shard.sh runs the runner with --stop-on-cap), and a shard runs its cells'
  // trials interleaved in manifest order, so the trials owed after a gap are grouped by the shard that runs them: a shard that
  // stopped on its cap leaves an unstarted suffix of its own order, whatever cells that suffix holds.
  const runsOn = (t: { id: string; cell: string; task?: string }): string | null => {
    const hs = halvesPlanning(t.cell);
    if (hs.length) return hs.find((s) => halfTasks.get(s)!.has(taskOf(t))) ?? null;
    return shards.find((s) => !halfTasks.has(s.name) && (listedCells.get(s.name) ?? infos[s.name]!.cells).includes(t.cell))?.name ?? null;
  };
  const byShard = new Map<string | null, typeof owedTrials>();
  for (const t of owedTrials) {
    if (vmLost.includes(t.cell) || skippedCells.includes(t.cell)) continue;
    const s = runsOn(t);
    byShard.set(s, [...(byShard.get(s) ?? []), t]);
  }
  for (const [name, planned] of byShard) {
    if (name === null) {
      for (const cell of [...new Set(planned.filter((t) => !owner.has(t.id)).map((t) => t.cell))]) {
        const rest = planned.filter((t) => t.cell === cell && !owner.has(t.id));
        unexplained.push(halvesPlanning(cell).length ? `${cell} (${rest.length} trial(s) of a half with no shard given, such as ${rest[0]!.id}; a final merge takes both halves' shards, the stage-1 look takes --stage1-look, and a run the look stopped takes --stopped-at-look)` : `${cell} (no recorded trial)`);
      }
      continue;
    }
    const gap = planned.findIndex((t) => !owner.has(t.id));
    if (gap < 0) continue;
    const label = `${[...new Set(planned.map((t) => t.cell))].join(', ')}${halfTasks.has(name) ? ` in shard ${name}` : ''}`;
    const last = gap > 0 ? rowsById.get(planned[gap - 1]!.id)! : undefined;
    const late = planned.slice(gap).find((t) => owner.has(t.id));
    if (late) unexplained.push(`${label} (${planned[gap]!.id} is missing but the later ${late.id} was recorded)`);
    else if (last?.cap_stop && capRefusedAfterStart(shards.find((s) => s.name === name)!.dir, last)) {
      for (const cell of [...new Set(planned.slice(gap).map((t) => t.cell))]) capStops.push({ cell, shard: name, cap_stop_trial: last.trial_id });
    } else if (last?.cap_stop) unexplained.push(`${label} (last record ${last.trial_id} has cap_stop, but shard ${name}'s proxy-usage.ndjson shows no cap refusal for it at or after its started_at)`);
    else unexplained.push(last ? `${label} (last record ${last.trial_id} is not a cap stop)` : `${label} (no recorded trial)`);
  }
  if (options.partial && unexplained.length) throw new MergeError(`${missing.length} manifest trial(s) in no shard, and ${unexplained.length} cell(s) with unstarted trials show no cap stop: ${unexplained.slice(0, 10).join('; ')}${unexplained.length > 10 ? '; ...' : ''}. --partial merges only cells that stopped on their cap (the last recorded trial has cap_stop and a cap refusal at or after its started_at in its shard's proxy-usage.ndjson); an incomplete shard without one is finished with run --resume before the merge`);
  if (missing.length && !options.partial) throw new MergeError(`${missing.length} manifest trial(s) in no shard: ${missing.slice(0, 20).join(', ')}${missing.length > 20 ? `, and ${missing.length - 20} more` : ''}; an incomplete shard is finished with run --resume before the merge, or, after a cap stop that is never resumed, merged with --partial${halfTasks.size ? '; the stage-1 look of a run planned in two merges its half 1 shards with --stage1-look, and a run the look stopped merges them as its final results with --stopped-at-look' : ''}`);
  const stray = [...owner.keys()].filter((id) => !planned.has(id));
  if (stray.length) throw new MergeError(`${stray.length} trial(s) not in the manifest${only ? "'s --cells" : ''}: ${stray.slice(0, 20).map((id) => `${id} (shard ${owner.get(id)})`).join(', ')}`);
  const cells: Record<string, string> = {};
  for (const t of plannedTrials) if (owner.has(t.id)) cells[t.cell] = cellShards.get(t.cell)![0]!;
  const copies: Array<{ from: string; to: string }> = [];
  const trialDirs = new Map<string, string[]>();
  shards.forEach((s, i) => {
    const trialsDir = join(s.dir, 'trials');
    if (existsSync(trialsDir)) {
      for (const cell of readdirSync(trialsDir)) {
        const others = trialDirs.get(cell) ?? [];
        const clash = others.find((other) => !halves(other, s.name));
        if (clash) throw new MergeError(`trials/${cell} is in shards ${clash} and ${s.name}`);
        trialDirs.set(cell, [...others, s.name]);
        if (others.length) {
          for (const other of others) {
            const earlier = new Set(readdirSync(join(shards.find((x) => x.name === other)!.dir, 'trials', cell)));
            const both = readdirSync(join(trialsDir, cell)).filter((e) => earlier.has(e));
            if (both.length) throw new MergeError(`trials/${cell}/${both[0]} is in shards ${other} and ${s.name}; the two halves of a run planned in two hold different trials`);
          }
          for (const e of readdirSync(join(trialsDir, cell))) copies.push({ from: join(trialsDir, cell, e), to: join(out, 'trials', cell, e) });
          continue;
        }
        copies.push({ from: join(trialsDir, cell), to: join(out, 'trials', cell) });
      }
    }
    for (const entry of readdirSync(s.dir)) {
      if (perShard(entry)) copies.push({ from: join(s.dir, entry), to: join(out, `${s.name}.${entry}`) });
    }
    if (i > 0) copies.push({ from: join(s.dir, 'manifest.json'), to: join(out, `${s.name}.manifest.json`) });
    if (i === 0 && existsSync(join(s.dir, 'gbrain-install'))) copies.push({ from: join(s.dir, 'gbrain-install'), to: join(out, 'gbrain-install') });
  });
  const pinFiles = shards.map((s) => join(s.dir, SET_WORLDS_FILE)).filter((f) => existsSync(f));
  const pins = pinFiles.map((f) => readFileSync(f, 'utf8'));
  if (pins.some((p) => p !== pins[0])) throw new MergeError(`${SET_WORLDS_FILE} differs between shards; every shard must run at the same commit`);
  // Amendment 1 (2026-11-22): the leak preflight compares the open and rules arms only when one shard holds both, so the merge
  // compares every shard's leak preflight records of a split against one another: one brain layout across the whole run.
  // Each shard builds its own image and brain, so its manifest.json carries its own built_at and import timings and its
  // ingest tokens are minted fresh: the record's hashes match only within one shard. Records from one shard are compared as
  // they are; across shards each record is compared through its shard's own copies of the files it hashed (crossShardLayout).
  // A shard resumed on a new VM (internal-task) also holds the records of its first image, kept as <record>.image-<id>.json: they
  // are compared too, through crossShardLayout, since the two images are separate builds.
  const leak = shards.flatMap((s) => readdirSync(s.dir).filter((f) => /^leak-preflight-(open|member-sources)-[a-z]+(-conversation)?(\.image-[a-z0-9]+(-\d+)?)?\.json$/.test(f)).map((f) => {
    const at = `${s.name}/${f}`;
    const record = readJsonFile<LeakPreflightRecord>(join(s.dir, f));
    return { at, shard: s.name, dir: s.dir, record };
  }));
  for (const split of new Set(leak.map((x) => x.record.split))) {
    const same = leak.filter((x) => x.record.split === split);
    const first = same.find((x) => x.record.arm === 'open') ?? same[0]!;
    for (const x of same) {
      const problem = x.shard === first.shard && x.record.image_id === first.record.image_id ? layoutProblem(first.record, x.record) : layoutProblem(crossShardLayout(first.dir, first.record, first.at), crossShardLayout(x.dir, x.record, x.at));
      if (problem) throw new MergeError(`${problem} (${first.at} against ${x.at}): every shard's leak preflight of a split must record one brain layout`);
    }
  }
  if (pinFiles.length) copies.push({ from: pinFiles[0]!, to: join(out, SET_WORLDS_FILE) });
  const rows = plannedTrials.filter((t) => rowsById.has(t.id)).map((t) => rowsById.get(t.id)!);
  const unstarted = owedTrials.filter((t) => !owner.has(t.id) && !skippedCells.includes(t.cell)).map((t) => ({ id: t.id, cell: t.cell }));
  const skippedByRule = skipped.map((s) => ({ cell: s.cell, reason: s.reason, planned_trials: plannedTrials.filter((t) => t.cell === s.cell).length }));
  const stoppedAtLook: StoppedAtLook | null = options.stoppedAtLook
    ? { half: 1, cells: [...new Set(plannedTrials.filter((t) => halvesPlanning(t.cell).length).map((t) => t.cell))].sort(), shards: [...halfTasks.keys()].sort(), reason: 'the preregistered look at half stopped the code cells, so they end at their half 1 tasks and no stage 2 ran' }
    : null;
  const shardsFile = { cells, shards: infos, ...(cellHalves.size ? { task_halves: Object.fromEntries(cellHalves) } : {}), ...(skippedByRule.length ? { skipped_by_rule: skippedByRule } : {}), ...(amendments.length ? { amendments } : {}), ...(stoppedAtLook ? { stopped_at_look: stoppedAtLook } : {}), ...(options.stage1Look ? { stage1_look: { half: 1 as const, shards: [...halfTasks.keys()].sort(), reason: 'the half 1 shards merged for the preregistered look; the final merge, or --stopped-at-look when the look stops the run, makes the results' } } : {}) };
  if (!only) return { manifest: first, subset: false, rows, shardsFile, copies, unstarted, capStops, vmLost, taskHalf };
  const perCell = Object.fromEntries(Object.entries((first.per_cell_ceiling_usd as Record<string, number> | undefined) ?? {}).filter(([c]) => only.includes(c)));
  const manifest = {
    ...first,
    cells: (first.cells as Array<{ id: string }>).filter((c) => only.includes(c.id)),
    trials: plannedTrials,
    ...(first.per_cell_ceiling_usd ? { per_cell_ceiling_usd: perCell, cost_ceiling_usd: +Object.values(perCell).reduce((x, y) => x + y, 0).toFixed(2) } : {}),
    subset: { prereg_cells: manifestCells.length, prereg_trials: first.trials.length, cells: only.length, trials: plannedTrials.length },
  };
  return { manifest, subset: true, rows, shardsFile, copies, unstarted, capStops, vmLost, taskHalf };
}

/** Resolve --amendment <commit>: a commit in this checkout's history and the sha256 of the run's preregistration there. */
export function resolveAmendment(commit: string, runId: string, cwd = process.cwd()): AmendedPlan {
  const git = (...args: string[]) => spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const rev = git('rev-parse', '--verify', '--quiet', `${commit}^{commit}`);
  if (rev.status !== 0) throw new MergeError(`--amendment ${commit}: not a commit in this checkout`);
  const sha = rev.stdout.trim();
  if (git('merge-base', '--is-ancestor', sha, 'HEAD').status !== 0) throw new MergeError(`--amendment ${commit}: not in this checkout's history; merge from a checkout that holds the amendment`);
  const files = git('ls-tree', '-r', '--name-only', sha, '--', 'docs/benchmarks').stdout.split('\n').filter((f) => f.endsWith('/prereg.json'));
  const hits = files.flatMap((f) => {
    const text = git('show', `${sha}:${f}`).stdout;
    try { return (JSON.parse(text) as { run_id?: unknown }).run_id === runId ? [text] : []; } catch { return []; }
  });
  if (hits.length !== 1) throw new MergeError(`--amendment ${commit}: ${hits.length ? 'more than one' : 'no'} docs/benchmarks/*/prereg.json at that commit has run_id ${runId}`);
  return { commit: sha, prereg_sha256: createHash('sha256').update(hits[0]!).digest('hex') };
}

export function shouldCopyShardEntry(src: string): boolean {
  if (SECRET_FILES.has(basename(src))) return false;
  const st = lstatSync(src);
  return st.isFile() || st.isDirectory() || st.isSymbolicLink();
}

export function mergeShards(out: string, shards: ShardInput[], options: MergeOptions = {}): ShardsFile & { unstarted: number } {
  const plan = planMerge(out, shards, options);
  mkdirSync(out, { recursive: true });
  const eligibleCopies = plan.copies.filter((c) => shouldCopyShardEntry(c.from));
  const copied = new Map<string, string>(eligibleCopies.map((c) => [resolve(c.from), resolve(c.to)]));
  copied.set(resolve(shards[0]!.dir, 'manifest.json'), resolve(out, 'manifest.json'));
  const copiedDirs = eligibleCopies
    .filter((c) => lstatSync(c.from).isDirectory())
    .map((c) => [resolve(c.from), resolve(c.to)] as const);
  const remapTarget = (absTarget: string): string | null => {
    const exact = copied.get(absTarget);
    if (exact) return exact;
    for (const [src, dst] of copiedDirs) {
      const rel = relative(src, absTarget);
      if (rel && !rel.startsWith('..') && !isAbsolute(rel)) return join(dst, rel);
    }
    return null;
  };
  for (const c of plan.copies) {
    // A preflight directory is a sidecar's own out directory: its bearer token (`token`) and, on a brain with member tokens,
    // tokens.json and ingest-tokens.json (gbrain/entrypoint.sh). They stay on the shard and never enter the merged results
    // directory, whatever its .gitignore says. Special files (FIFOs, sockets, devices) under trial scratch dirs are skipped
    // because cpSync fails with EINVAL on them, symlinks inside unchanged subtrees are copied verbatim without dereferencing,
    // and top-level symlinks between renamed shard artifacts are remapped to their merged destinations.
    if (!shouldCopyShardEntry(c.from)) continue;
    const st = lstatSync(c.from);
    if (st.isDirectory()) cpSync(c.from, c.to, { recursive: true, verbatimSymlinks: true, filter: shouldCopyShardEntry });
    else if (st.isSymbolicLink()) {
      mkdirSync(dirname(c.to), { recursive: true });
      const rawTarget = readlinkSync(c.from);
      const mapped = remapTarget(resolve(dirname(c.from), rawTarget));
      symlinkSync(mapped ? relative(dirname(resolve(c.to)), mapped) : rawTarget, c.to);
    } else {
      mkdirSync(dirname(c.to), { recursive: true });
      cpSync(c.from, c.to);
    }
  }
  if (plan.subset) writeFileSync(join(out, 'manifest.json'), JSON.stringify(plan.manifest, null, 2) + '\n');
  else cpSync(join(shards[0]!.dir, 'manifest.json'), join(out, 'manifest.json'));
  writeFileSync(join(out, 'trials.jsonl'), plan.rows.map((t) => JSON.stringify(t)).join('\n') + '\n');
  writeFileSync(join(out, 'shards.json'), JSON.stringify(plan.shardsFile, null, 1) + '\n');
  if (plan.taskHalf) writeFileSync(join(out, 'task-half.json'), JSON.stringify(plan.taskHalf) + '\n');
  if (options.partial) writeFileSync(join(out, 'unstarted.json'), JSON.stringify({ run_id: plan.manifest.run_id, count: plan.unstarted.length, trials: plan.unstarted, cap_stops: plan.capStops, ...(plan.vmLost.length ? { vm_lost: plan.vmLost } : {}) }, null, 1) + '\n');
  return { ...plan.shardsFile, unstarted: plan.unstarted.length };
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const out = argv[argv.indexOf('--out') + 1];
  const shards: ShardInput[] = [];
  argv.forEach((a, i) => { if (a === '--shard') { const v = argv[i + 1] ?? ''; const eq = v.indexOf('='); if (eq < 1) { console.error(`--shard takes <name>=<dir>, not ${JSON.stringify(v)}`); process.exit(2); } shards.push({ name: v.slice(0, eq), dir: v.slice(eq + 1) }); } });
  const partial = argv.includes('--partial');
  const stage1Look = argv.includes('--stage1-look');
  const stoppedAtLook = argv.includes('--stopped-at-look');
  const vmLost = argv.flatMap((a, i) => (a === '--vm-lost' ? [argv[i + 1] ?? ''] : []));
  const skippedByRule = argv.flatMap((a, i) => {
    if (a !== '--skipped-by-rule') return [];
    const v = argv[i + 1] ?? '';
    const eq = v.indexOf('=');
    const cell = eq < 0 ? v : v.slice(0, eq);
    if (!cell || cell.startsWith('--')) { console.error(`--skipped-by-rule takes <cell>[=<reason>], not ${JSON.stringify(v)}`); process.exit(2); }
    return [{ cell, reason: (eq < 0 ? '' : v.slice(eq + 1).trim()) || "the preregistration's conditional rule did not run this cell" }];
  });
  if (!argv.includes('--out') || !out || !shards.length) {
    console.error('usage: bun scripts/merge-shards.ts --out <results dir> --shard <name>=<shard results dir> [--shard <name>=<dir> ...] [--sealed-root <dir>] [--partial [--vm-lost <cell> ...]] [--stage1-look | --stopped-at-look] [--skipped-by-rule <cell>[=<reason>] ...] [--cells a,b] [--amendment <commit> ...]');
    process.exit(2);
  }
  const sealedRoot = argv.includes('--sealed-root') ? argv[argv.indexOf('--sealed-root') + 1] : undefined;
  const only = argv.includes('--cells') ? (argv[argv.indexOf('--cells') + 1] ?? '').split(',').map((c) => c.trim()).filter(Boolean) : undefined;
  const refuse = (msg: string): never => { console.error(msg); process.exit(2); };
  const quiet = <T>(read: () => T): T => { try { return read(); } catch (e) { if (e instanceof RunnerError) refuse(e.message); throw e; } };
  type Planned = { run_id: string; sealed?: { set: string; receipt: OpeningReceipt } };
  const planned = shards.filter((s) => existsSync(join(s.dir, 'manifest.json'))).map((s) => ({ s, m: quiet(() => readJsonFile<Planned>(join(s.dir, 'manifest.json'))) }));
  const sealedShards = planned.filter((p) => p.m.sealed);
  if (sealedShards.length && sealedShards.length < planned.length) refuse(`HE-SEALED-001 shards ${sealedShards.map((p) => p.s.name).join(', ')} were planned with a sealed root and ${planned.filter((p) => !p.m.sealed).map((p) => p.s.name).join(', ')} without one; a merge holds the shards of one run, planned the same way`);
  const sealedRun = sealedShards[0]?.m;
  const sealed = sealedRun?.sealed;
  if (sealed && !sealedRoot) refuse(`HE-SEALED-001 shard ${sealedShards[0]!.s.name} was planned with a sealed root (set ${sealed.set}); merge it inside custody with --sealed-root <the opened root> (docs/sealed-custody.md)`);
  if (sealedRun && sealed && sealedRoot) {
    const inTree = [['--out', out], ['--sealed-root', sealedRoot], ...shards.map((s) => [`--shard ${s.name}`, s.dir])].filter(([, p]) => insideGitTree(p!));
    if (inTree.length) refuse(`HE-SEALED-002 ${inTree.map(([k, p]) => `${k} ${p}`).join(', ')} ${inTree.length > 1 ? 'are' : 'is'} inside a git work tree; a sealed run's raw results and its root stay outside every checkout until release. Nothing was written`);
    const receiptPath = join(sealedRoot, 'opening-receipt.json');
    if (!existsSync(receiptPath)) refuse(`HE-SEALED-003 --sealed-root ${sealedRoot} has no opening-receipt.json; pass the root scripts/sealed/open.ts opened for run ${sealedRun.run_id}`);
    const differs = openingDiff(quiet(() => readJsonFile<OpeningReceipt>(receiptPath)), sealed.receipt);
    if (differs.length) refuse(`HE-SEALED-003 ${receiptPath} is not the opening the shards were planned with (run ${sealedRun.run_id}; it differs in ${differs.join(', ')}); pass that run's opened root`);
  }
  if (sealed) sealedGuard({ root: sealedRoot!, set: sealed.set, repoRoot: process.cwd(), preregJson: sealed.receipt?.prereg_json, logFile: join(out, 'merge-shards.sealed.log'), allow: [/^Merged \d+ shard\(s\) into /, /^\| /, /^Partial merge: \d+ manifest trial/], label: 'scripts/merge-shards.ts' });
  try {
    const amendments = argv.flatMap((a, i) => (a === '--amendment' ? [argv[i + 1] ?? ''] : [])).map((c) => resolveAmendment(c, planned[0]?.m.run_id ?? ''));
    const f = mergeShards(out, shards, { partial, stage1Look, stoppedAtLook, vmLost, skippedByRule, cells: only, amendments });
    const cellsOf = (name: string) => Object.entries(f.cells).filter(([, s]) => s === name).map(([c]) => c);
    console.log([`Merged ${shards.length} shard(s) into ${out}: ${Object.keys(f.cells).length} cells, ${Object.values(f.shards).reduce((s, i) => s + i.trials, 0)} trials.`, '', '| Shard | Machine | Commit | Trials | Cells |', '|---|---|---|---|---|',
      ...Object.values(f.shards).map((i) => `| ${i.name} | ${i.machine ?? 'unknown'} | ${i.commit ?? 'unknown'} | ${i.trials} | ${cellsOf(i.name).join(', ')} |`)].join('\n'));
    for (const s of f.skipped_by_rule ?? []) console.log(`Skipped by rule: ${s.cell} (${s.planned_trials} planned trials, none run): ${s.reason}`);
    if (f.stopped_at_look) console.log(`Stopped at the look: code cells ${f.stopped_at_look.cells.join(', ')} end at their half 1 tasks (shards ${f.stopped_at_look.shards.join(', ')}); recorded in shards.json stopped_at_look`);
    for (const a of f.amendments ?? []) console.log(`Amendment ${a.commit.slice(0, 10)}: ${a.shards.length} shard(s) planned under its preregistration (spend_cap_usd ${a.spend_cap_usd}): ${a.shards.join(', ')}`);
    if (partial) console.log(`Partial merge: ${f.unstarted} manifest trial(s) unstarted, listed in ${join(out, 'unstarted.json')}; nothing was backfilled.`);
  } catch (e) {
    if (e instanceof MergeError || e instanceof RunnerError) { console.error(e instanceof MergeError ? `merge-shards: ${e.message}` : e.message); process.exit(2); }
    throw e;
  }
}
