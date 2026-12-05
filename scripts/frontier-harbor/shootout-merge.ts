#!/usr/bin/env bun
// The merge of frontier-shootout-2026-11: every shard's results directories, from the plan file, through
// merge-stages.ts, then amendments 22 and 23 of the run applied to the merged records.
//
//   bun scripts/frontier-harbor/shootout-merge.ts --plan <merge-plan.json> --dests <dir> --out <dir> [--shard <name> ...]
//
// The plan names, per shard, its --shard directories in order, its rerun directories and any earlier preregistration
// hash a directory carries (merge-stages.ts --prereg-sha). Paths are relative to --dests. Each directory is first copied
// into <out>/staging/<shard>/<label>/ and merge-stages.ts reads only those copies, so no results directory is written:
//   trials.jsonl   the directory's lines byte for byte; "cell" keeps only that cell's lines and "take" only the listed trial
//                  ids (amendment 24's split of one rerun directory into one per cell, and a rerun of a rerun)
//   manifest.json  the directory's own, or the plan's "manifest" file (a manifest rebuilt with to-trials.ts buildManifest
//                  from the plan file the directory ran, for a directory that to-trials.ts recover rebuilt with none)
//   shard.json     the directory's own; when it has none or names another shard, the plan must give "shard_json_reason",
//                  and the copy names the plan's shard with that reason
//   receipts       merge-stages.ts's receipt files, where present
// --exclude is every trial id of the shard's rerun directories, so each listed trial has exactly one rerun record.
//
// Then, on <out>/<shard>/trials.jsonl as merge-stages.ts wrote it:
//   amendment 23   a record whose Harbor trial got xAI's credit stop (a 403 permission-denied answer saying the team used its
//                  credits or reached its spending limit, in any usage log of the shard) becomes infra_error, grade n/a,
//                  infra_class provider_credit_stop
//   amendment 22   otherwise, a completed or timeout record with no 2xx answer in usage.upstream.statuses becomes
//                  infra_error, grade n/a, infra_class no_model_response
// Each keeps its usage, and frontier.reclassified holds the amendment and what was recorded. merge.json gains both lists
// with each trial's recorded termination, grade and statuses, the staging notes and the record count per cell. A shard
// whose merged records are not its manifest's planned trials is refused by merge-stages.ts.
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { RunnerError } from '../../runner/errors.ts';
import type { FrontierTrialRecord } from './to-trials.ts';

const CODE = 'HE-FRONTIER-007';
const fail = (m: string): never => { throw new RunnerError(CODE, m); };
const RECEIPTS = ['ledger.sqlite', 'proxy-usage.ndjson', 'run-summary.json', 'accounting.json', 'attestation.json', 'preflight-clean-arm.json', 'shard-vm.json'];

export interface PlanDir { label: string; path: string; cell?: string; take?: string[]; manifest?: string; shard_json_reason?: string }
export interface PlanShard { shard: string; dirs: PlanDir[]; reruns?: PlanDir[]; prereg_sha256?: string[] }
export interface MergePlan { run_id: string; shards: PlanShard[] }

export const CREDIT_STOP = /used all available credits|reached its monthly spending limit/;

export interface UsageLine { key?: string; provider?: string; status?: number; error_body?: { code?: string; error?: string } }
export const creditStop = (l: UsageLine) => l.provider === 'xai' && l.status === 403 && l.error_body?.code === 'permission-denied' && CREDIT_STOP.test(String(l.error_body?.error ?? ''));

const has2xx = (r: FrontierTrialRecord) => Object.keys(r.usage?.upstream?.statuses ?? {}).some((s) => /^2\d\d$/.test(s));

/** Amendments 23 and 22 on merged records; creditKeys are the Harbor trial names whose requests met xAI's credit stop. */
export function reclassify(records: FrontierTrialRecord[], creditKeys: Set<string>) {
  const listed: Record<'amendment_22' | 'amendment_23', Array<{ trial_id: string; termination: string; grade: string; statuses: Record<string, number> }>> = { amendment_22: [], amendment_23: [] };
  const out = records.map((r) => {
    const credit = r.frontier?.harbor_trial !== undefined && creditKeys.has(r.frontier.harbor_trial);
    const noAnswer = (r.termination === 'completed' || r.termination === 'timeout') && !has2xx(r);
    if (!credit && !noAnswer) return r;
    const amendment = credit ? 'amendment_23' : 'amendment_22';
    const infraClass = credit ? 'provider_credit_stop' : 'no_model_response';
    const statuses = (r.usage?.upstream?.statuses ?? {}) as Record<string, number>;
    listed[amendment].push({ trial_id: r.trial_id, termination: r.termination, grade: r.grade, statuses });
    const why = credit ? 'amendment 23: a request met xAI\'s credit stop (403 permission-denied)' : 'amendment 22: no 2xx answer from the model';
    return { ...r, termination: 'infra_error', grade: 'n/a', error: CODE + ' ' + infraClass + ' (' + why + ')', frontier: { ...r.frontier, infra_class: infraClass, reclassified: { amendment: amendment.replace('_', ' '), termination: r.termination, grade: r.grade } } } as FrontierTrialRecord;
  });
  return { records: out, listed };
}

const textLines = (f: string) => readFileSync(f, 'utf8').split('\n').filter((l) => l.trim());

/** Copy one plan directory into its staging directory; returns the staged path and what was changed on the way. */
export function stage(dests: string, shard: string, d: PlanDir, planDir: string, to: string) {
  const from = join(dests, d.path);
  if (!existsSync(join(from, 'trials.jsonl'))) fail(shard + ': ' + from + ' holds no trials.jsonl');
  mkdirSync(to, { recursive: true });
  if (existsSync(join(to, 'trials.jsonl'))) fail(to + ' is already staged');
  const notes: string[] = [];
  let lines = textLines(join(from, 'trials.jsonl'));
  if (d.cell) { lines = lines.filter((l) => (JSON.parse(l) as FrontierTrialRecord).cell === d.cell); notes.push('only cell ' + d.cell + "'s " + lines.length + ' record(s), byte for byte'); }
  if (d.take) {
    const want = new Set(d.take);
    lines = lines.filter((l) => want.has((JSON.parse(l) as FrontierTrialRecord).trial_id));
    if (lines.length !== want.size) fail(shard + ': ' + d.path + ' holds ' + lines.length + ' of the ' + want.size + ' trial(s) the plan takes');
    notes.push('only ' + d.take.join(', ') + ', byte for byte');
  }
  writeFileSync(join(to, 'trials.jsonl'), lines.join('\n') + (lines.length ? '\n' : ''));
  const manifest = d.manifest ? join(planDir, d.manifest) : join(from, 'manifest.json');
  if (existsSync(manifest)) copyFileSync(manifest, join(to, 'manifest.json'));
  if (d.manifest) notes.push('manifest.json is the plan\'s ' + d.manifest);
  const own = existsSync(join(from, 'shard.json')) ? JSON.parse(readFileSync(join(from, 'shard.json'), 'utf8')) as Record<string, unknown> : null;
  if (own?.name === shard) copyFileSync(join(from, 'shard.json'), join(to, 'shard.json'));
  else {
    if (!d.shard_json_reason) fail(shard + ': ' + d.path + (own ? "'s shard.json names " + own.name : ' holds no shard.json') + ', and the plan gives no shard_json_reason');
    writeFileSync(join(to, 'shard.json'), JSON.stringify({ ...(own ?? {}), name: shard, ...(own ? { name_in_directory: own.name } : {}), written_at_merge: d.shard_json_reason }, null, 1) + '\n');
    notes.push('shard.json written at merge: ' + d.shard_json_reason);
  }
  for (const f of RECEIPTS) if (existsSync(join(from, f))) copyFileSync(join(from, f), join(to, f));
  return { label: d.label, path: d.path, records: lines.length, notes };
}

function usageLines(dir: string): UsageLine[] {
  const out: UsageLine[] = [];
  const walk = (p: string) => {
    for (const n of readdirSync(p, { withFileTypes: true })) {
      if (n.isDirectory()) walk(join(p, n.name));
      else if (n.name === 'proxy-usage.ndjson') for (const l of textLines(join(p, n.name))) { try { out.push(JSON.parse(l)); } catch { /* a cut last line */ } }
    }
  };
  walk(dir);
  return out;
}

export function mergeShard(plan: PlanShard, dests: string, planDir: string, out: string) {
  const staging = join(out, 'staging', plan.shard);
  const staged = [...plan.dirs.map((d) => ({ kind: 'shard', ...stage(dests, plan.shard, d, planDir, join(staging, d.label)) })), ...(plan.reruns ?? []).map((d) => ({ kind: 'rerun', ...stage(dests, plan.shard, d, planDir, join(staging, d.label)) }))];
  const rerunIds = (plan.reruns ?? []).flatMap((d) => textLines(join(staging, d.label, 'trials.jsonl')).map((l) => (JSON.parse(l) as FrontierTrialRecord).trial_id));
  if (new Set(rerunIds).size !== rerunIds.length) fail(plan.shard + ': a trial id is in two rerun directories');
  const args = [join(import.meta.dir, 'merge-stages.ts'), '--out', join(out, plan.shard), ...plan.dirs.flatMap((d) => ['--shard', plan.shard + ':' + d.label + '=' + join(staging, d.label)])];
  if (rerunIds.length) {
    writeFileSync(join(staging, 'exclude.json'), JSON.stringify({ trial_ids: rerunIds }, null, 1) + '\n');
    args.push('--exclude', join(staging, 'exclude.json'), ...(plan.reruns ?? []).flatMap((d) => ['--rerun', plan.shard + ':' + d.label + '=' + join(staging, d.label)]));
  }
  for (const sha of plan.prereg_sha256 ?? []) args.push('--prereg-sha', sha);
  const run = spawnSync(process.execPath, args, { encoding: 'utf8' });
  if (run.status !== 0) fail(plan.shard + ': merge-stages.ts refused: ' + (run.stderr || run.stdout).trim());
  const dir = join(out, plan.shard);
  const records = textLines(join(dir, 'trials.jsonl')).map((l) => JSON.parse(l) as FrontierTrialRecord);
  const creditKeys = new Set(usageLines(dir).filter(creditStop).map((l) => String(l.key)));
  const r = reclassify(records, creditKeys);
  writeFileSync(join(dir, 'trials.jsonl'), r.records.map((t) => JSON.stringify(t)).join('\n') + '\n');
  const merge = JSON.parse(readFileSync(join(dir, 'merge.json'), 'utf8')) as Record<string, unknown>;
  const byCell: Record<string, Record<string, number>> = {};
  for (const t of r.records) { const c = (byCell[t.cell] ??= {}); c[t.termination] = (c[t.termination] ?? 0) + 1; }
  writeFileSync(join(dir, 'merge.json'), JSON.stringify({ ...merge, staged, amendment_22: r.listed.amendment_22, amendment_23: r.listed.amendment_23, terminations_by_cell: byCell }, null, 1) + '\n');
  return { shard: plan.shard, records: r.records.length, merge_stages: run.stdout.trim(), amendment_22: r.listed.amendment_22.length, amendment_23: r.listed.amendment_23.length };
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const flag = (n: string) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : undefined);
  const only = argv.flatMap((a, i) => (a === '--shard' && argv[i + 1] ? [argv[i + 1]!] : []));
  try {
    const planFile = resolve(flag('--plan') ?? fail('--plan is required'));
    const plan = JSON.parse(readFileSync(planFile, 'utf8')) as MergePlan;
    const dests = resolve(flag('--dests') ?? fail('--dests is required')), out = resolve(flag('--out') ?? fail('--out is required'));
    for (const s of plan.shards.filter((s) => !only.length || only.includes(s.shard))) console.log(JSON.stringify(mergeShard(s, dests, join(planFile, '..'), out)));
  } catch (e) {
    if (e instanceof RunnerError) { console.error(e.message); process.exit(e.exit); }
    throw e;
  }
}
