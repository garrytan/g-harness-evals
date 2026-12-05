#!/usr/bin/env bun
// Merge a staged frontier Harbor run into the one results directory analyze.ts reads. merge-shards.ts takes
// one directory per shard; a frontier shard that ran stage 0 and the main stage on different VMs has two, under one
// shard name, and amendment 4 of frontier-harness-2026-11 adds rerun directories and an exclusion list.
//
//   bun scripts/frontier-harbor/merge-stages.ts --out <dir> --shard <name>:<label>=<results dir> [--shard ...]
//       [--exclude <list.json> [--rerun <name>:<label>=<results dir> ...]] [--prereg-sha <sha256> ...]
//
// Refusing (exit 2) rather than guessing:
//   manifest.json  every --shard directory's manifest.json must be the same run plan, byte for byte once parsed; the
//                  first is written. --prereg-sha names an earlier preregistration hash a directory may carry instead:
//                  its manifest may then differ from the first only in prereg_sha256, cap_usd and reserve_usd (a dated amendment
//                  that changed shard leases or the cap between stages, amendment 5 of frontier-harness-2026-11, or the
//                  reserve with them, amendment 10 of frontier-shootout-2026-11; shard leases are not in the manifest). tasks_tree_sha256 is left out of that comparison, because a shard's tree
//                  is the digest of the tasks its own cells run and per-model subsets give each model its own tree;
//                  the directories of one shard must share one tree, and shards whose records cover the same tasks (the
//                  arms of one model's subset, which its comparisons pair) must share one too. The merged manifest keeps
//                  the tree when every shard ran the same one, else null with tasks_tree_sha256_by_shard
//   trials.jsonl   every --shard record in the manifest's trial order; a trial id in two directories, a record outside
//                  the manifest, or a planned trial with no record is a refusal; each directory's shard.json must name
//                  its shard
//   --exclude      the { trial_ids } list from to-trials.ts scan-verifier: each id must be recorded. A listed trial with a
//                  rerun record is replaced by that record (same trial id; its frontier.rerun says it is a rerun, and its
//                  frontier.replaced_usd keeps the replaced run's recorded USD for analyze.ts --cost-with-replaced). A
//                  rerun record with infra_class lease_refused replaces nothing: it is written with frontier.first_run_usd
//                  holding the first run's recorded USD, which analyze.ts always counts, and merge.json counts it under
//                  rerun_lease_stopped, not replaced_by_rerun. A listed trial with none is written as infra_error, grade n/a, infra_class verifier_unavailable, so
//                  analyze.ts excludes it pairwise. The --shard directories are read and never written.
//   --rerun        records of listed trials only, each with frontier.rerun set, at most one per trial id. A rerun record
//                  whose own verifier output hits the verifier_unavailable signature (to-trials.ts, amendment 6) is
//                  written as verifier_unavailable too: no trial gets a third attempt
//   shards/<name>/<label>/  each directory's ledger.sqlite, proxy-usage.ndjson, run-summary.json, accounting.json,
//                  attestation.json, preflight-clean-arm.json, shard.json and shard-vm.json, where present
//   merge.json     per cell: records, replaced by a rerun, reruns that hit the signature again, reruns their lease
//                  stopped, excluded with no rerun
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { RunnerError } from '../../runner/errors.ts';
import { verifierUnavailable, type FrontierTrialRecord } from './to-trials.ts';
import { trialDir } from './trial-dir.ts';

const CODE = 'HE-FRONTIER-007';
const fail = (m: string): never => { throw new RunnerError(CODE, m); };
const RECEIPTS = ['ledger.sqlite', 'proxy-usage.ndjson', 'run-summary.json', 'accounting.json', 'attestation.json', 'preflight-clean-arm.json', 'shard.json', 'shard-vm.json'];
const lines = (f: string) => readFileSync(f, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as FrontierTrialRecord);

export interface StageDir { name: string; label: string; dir: string }
export function parseDir(v: string): StageDir {
  const m = /^([A-Za-z0-9][A-Za-z0-9._-]*):([A-Za-z0-9][A-Za-z0-9._-]*)=(.+)$/.exec(v);
  return m ? { name: m[1]!, label: m[2]!, dir: m[3]! } : fail('expected <name>:<label>=<results dir>, not ' + JSON.stringify(v));
}

export function mergeStages(shards: StageDir[], exclude: string[] = [], reruns: StageDir[] = [], preregShas: string[] = []) {
  if (!shards.length) fail('no --shard');
  if (reruns.length && !exclude.length) fail('--rerun needs --exclude: a rerun replaces a listed trial only');
  let manifest: { trials: Array<{ id: string; cell: string }> } & Record<string, unknown> | null = null;
  const records = new Map<string, FrontierTrialRecord>();
  const read = (s: StageDir) => {
    const shard = JSON.parse(readFileSync(join(s.dir, 'shard.json'), 'utf8')) as { name?: string };
    if (shard.name !== s.name) fail(s.dir + ': its shard.json names ' + shard.name + ', not ' + s.name);
    return lines(join(s.dir, 'trials.jsonl'));
  };
  const trees = new Map<string, string | null>();
  const tasks = new Map<string, Set<string>>();
  for (const s of shards) {
    const raw = JSON.parse(readFileSync(join(s.dir, 'manifest.json'), 'utf8'));
    const tree = (raw.tasks_tree_sha256 ?? null) as string | null;
    if (trees.has(s.name) && trees.get(s.name) !== tree) fail(s.dir + ': its tasks tree ' + tree + ' is not the one the other directories of shard ' + s.name + ' ran');
    trees.set(s.name, tree);
    const m = { ...raw, tasks_tree_sha256: null };
    if (!manifest) manifest = m;
    else if (JSON.stringify(m) !== JSON.stringify(manifest)) {
      const mOld = typeof m.prereg_sha256 === 'string' && preregShas.includes(m.prereg_sha256);
      const manOld = typeof manifest.prereg_sha256 === 'string' && preregShas.includes(manifest.prereg_sha256);
      const sameOther = JSON.stringify({ ...m, prereg_sha256: manifest.prereg_sha256, cap_usd: manifest.cap_usd, reserve_usd: manifest.reserve_usd }) === JSON.stringify(manifest);
      if (!((mOld || manOld) && m.prereg_sha256 !== manifest.prereg_sha256 && sameOther)) {
        fail(s.dir + ': its manifest.json is not the first directory\'s run plan');
      }
      if (manOld && !mOld) manifest = m;
    }
    for (const r of read(s)) {
      if (records.has(r.trial_id)) fail('trial ' + r.trial_id + ' is recorded twice (again in ' + s.dir + ')');
      records.set(r.trial_id, r);
      const own = tasks.get(s.name) ?? new Set<string>();
      own.add(r.task ?? r.trial_id.split('/').at(-2)!);
      tasks.set(s.name, own);
    }
  }
  const treeOfTasks = new Map<string, { shard: string; tree: string | null }>();
  for (const [name, own] of tasks) {
    const key = [...own].sort().join('\n');
    const first = treeOfTasks.get(key);
    if (!first) treeOfTasks.set(key, { shard: name, tree: trees.get(name) ?? null });
    else if (first.tree !== (trees.get(name) ?? null)) fail('shard ' + name + ' ran the same tasks as shard ' + first.shard + ' on another tasks tree (' + trees.get(name) + ', not ' + first.tree + ')');
  }
  const planned = new Set(manifest!.trials.map((t) => t.id));
  const extra = [...records.keys()].filter((id) => !planned.has(id));
  if (extra.length) fail(extra.length + ' record(s) are not trials of the manifest (first: ' + extra[0] + ')');
  const missing = manifest!.trials.filter((t) => !records.has(t.id));
  if (missing.length) fail(missing.length + ' planned trial(s) have no record (first: ' + missing[0]!.id + ')');
  const listed = new Set(exclude);
  const unknown = exclude.filter((id) => !records.has(id));
  if (unknown.length) fail(unknown.length + ' excluded trial id(s) have no record (first: ' + unknown[0] + ')');
  const unavailable = (r: FrontierTrialRecord, why: string) => ({ ...r, termination: 'infra_error', grade: 'n/a', predicates: [], error: CODE + ' verifier_unavailable (amendments 4 and 6): the verifier ran no test after a failed download from github.com; ' + why, frontier: { ...r.frontier, infra_class: 'verifier_unavailable' } }) as FrontierTrialRecord;
  const rerun = new Map<string, FrontierTrialRecord>();
  const rerunHit = new Set<string>();
  for (const s of reruns) for (const r of read(s)) {
    if (!listed.has(r.trial_id)) fail('rerun record ' + r.trial_id + ' (' + s.dir + ') is not in the --exclude list');
    if (!r.frontier?.rerun) fail('rerun record ' + r.trial_id + ' (' + s.dir + ') carries no frontier.rerun');
    if (rerun.has(r.trial_id)) fail('trial ' + r.trial_id + ' has two rerun records');
    const harbor = trialDir(r, s.dir).dir;
    const stdout = harbor ? join(harbor, 'verifier', 'test-stdout.txt') : null;
    const hit = r.frontier.infra_class === 'verifier_unavailable' || (stdout !== null && existsSync(stdout) && verifierUnavailable(readFileSync(stdout, 'utf8')));
    if (hit) rerunHit.add(r.trial_id);
    rerun.set(r.trial_id, hit ? unavailable(r, 'its rerun hit the signature again and gets no third attempt') : r);
  }
  const byCell: Record<string, { records: number; replaced_by_rerun: number; rerun_unavailable: number; rerun_lease_stopped: number; excluded_no_rerun: number }> = {};
  const out = manifest!.trials.map((t) => {
    const c = (byCell[t.cell] ??= { records: 0, replaced_by_rerun: 0, rerun_unavailable: 0, rerun_lease_stopped: 0, excluded_no_rerun: 0 });
    c.records++;
    const r = records.get(t.id)!;
    if (!listed.has(t.id)) return r;
    const again = rerun.get(t.id);
    if (again?.frontier.infra_class === 'lease_refused') { c.rerun_lease_stopped++; return { ...again, frontier: { ...again.frontier, first_run_usd: r.usage?.usd ?? 0, ...(r.usage?.usd_reserved !== undefined ? { first_run_usd_reserved: r.usage.usd_reserved } : {}) } }; }
    if (again) { c.replaced_by_rerun++; if (rerunHit.has(t.id)) c.rerun_unavailable++; return { ...again, frontier: { ...again.frontier, replaced_usd: r.usage?.usd ?? 0, ...(r.usage?.usd_reserved !== undefined ? { replaced_usd_reserved: r.usage.usd_reserved } : {}) } }; }
    c.excluded_no_rerun++;
    return unavailable(r, 'no rerun record');
  });
  const treeSet = [...new Set(trees.values())];
  const merged: NonNullable<typeof manifest> = treeSet.length === 1 ? { ...manifest!, tasks_tree_sha256: treeSet[0] } : { ...manifest!, tasks_tree_sha256: null, tasks_tree_sha256_by_shard: Object.fromEntries(trees) };
  return { manifest: merged, records: out, by_cell: byCell };
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const flag = (n: string) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : undefined);
  const flags = (n: string) => argv.flatMap((a, i) => (a === n && argv[i + 1] !== undefined ? [argv[i + 1]!] : []));
  try {
    const outDir = resolve(flag('--out') ?? fail('--out is required'));
    const shards = flags('--shard').map(parseDir), reruns = flags('--rerun').map(parseDir);
    const excludeFile = flag('--exclude');
    const exclude = excludeFile ? (JSON.parse(readFileSync(excludeFile, 'utf8')) as { trial_ids: string[] }).trial_ids : [];
    const m = mergeStages(shards, exclude, reruns, flags('--prereg-sha'));
    if (existsSync(join(outDir, 'trials.jsonl'))) fail(outDir + ' already holds trials.jsonl');
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(m.manifest, null, 2) + '\n');
    writeFileSync(join(outDir, 'trials.jsonl'), m.records.map((r) => JSON.stringify(r)).join('\n') + '\n');
    for (const s of [...shards, ...reruns]) {
      const to = join(outDir, 'shards', s.name, s.label);
      mkdirSync(to, { recursive: true });
      for (const f of RECEIPTS) if (existsSync(join(s.dir, f))) copyFileSync(join(s.dir, f), join(to, f));
    }
    writeFileSync(join(outDir, 'merge.json'), JSON.stringify({ shards: shards.map(({ name, label }) => name + ':' + label), accepted_prereg_sha256: flags('--prereg-sha'), reruns: reruns.map(({ name, label }) => name + ':' + label), excluded: exclude.length, by_cell: m.by_cell }, null, 1) + '\n');
    console.log('merge-stages: ' + m.records.length + ' trial records from ' + shards.length + ' directories; ' + exclude.length + ' listed, ' + Object.values(m.by_cell).reduce((a, c) => a + c.replaced_by_rerun, 0) + ' replaced by a rerun, ' + Object.values(m.by_cell).reduce((a, c) => a + c.rerun_lease_stopped, 0) + ' rerun(s) stopped by their lease');
  } catch (e) {
    if (e instanceof RunnerError) { console.error(e.message); process.exit(e.exit); }
    throw e;
  }
}
