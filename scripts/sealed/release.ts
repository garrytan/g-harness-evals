#!/usr/bin/env bun
/**
 * Retire a sealed set and release it (custodian only; docs/sealed-custody.md).
 *
 *   bun scripts/sealed/release.ts --task-set <set> --retire [--custody <isolated custody clone>] [--identity <drive copy>]
 *        [--repo .] [--remote origin]
 *
 * The identity comes from the drive copy after the escrow check (identity.ts custodyIdentity); the bundles and the access
 * log come from refs/heads/custody through the isolated custody clone (scripts/sealed/custody.ts).
 * Decrypts the set's bundle and every raw results bundle its sealed exports name, verifies each against the digests the
 * public files committed (bundle_sha256, tree_sha256, world_slice_sha256, heldout_corpus_sha256 in the set's
 * MANIFEST.json; results_bundle_sha256, raw_tree_sha256 and raw_files in each docs/benchmarks/<run>/sealed-results/
 * export.json; the task tree and corpus digests are computed on the decrypted entries in memory; a raw results bundle
 * export.ts put on a release asset is downloaded from the private custody repository, after checkPrivate, and checked
 * against the digest and size its export.json and exported line both record before it is decrypted), and only when every
 * digest holds and no destination exists as a link or with other bytes (an identical file is accepted, so a rerun can
 * finish a release) writes into the public checkout:
 *   tasks/multiuser/<set>/heldout/<task>/...         the task tree
 *   tasks/multiuser/<set>/sealed-world/slice.json   the world slice, sealed-world/corpus/heldout/ its corpus pages,
 *                                                   sealed-world/extras/ the files sealed.extras lists (seal.ts --include), and
 *                                                   sealed-world/world/ the own-world files sealed.own_world lists (seal.ts --world),
 *                                                   sealed-world/opaque-salt, which maps the opaque task ids back
 *   docs/benchmarks/<run>/results/                   each run's raw receipts, where every plaintext run keeps them
 * and rewrites the set's MANIFEST.json as a plaintext manifest (files and tasks listed, the same tree_sha256, ledger
 * status "retired", the sealed commitments kept under "released"), so bun scripts/seal-heldout.ts --check checks it as any
 * plaintext set. A "released" line goes to the access log. Nothing is committed in the public repository: the custodian
 * commits the release on a branch and opens its pull request, after which the full per-task numbers can be written from
 * the released receipts. It refuses, before anything is decrypted or written, while another set in sealed custody and not
 * retired shares its world slice or corpus digest, while a set in its replaced_by chain is in sealed custody and not retired
 * as a replaced set, or while another set's manifest does not parse or validate (a reseal and the set it replaced; the
 * empty-corpus digest never counts;
 * checked again before the first write and before the "released" push, so a reseal that reaches main meanwhile is seen),
 * when the access log has an "opened" line for
 * a run of the set with no "exported" line (a released set takes no export, so that run would never get a decision or an
 * encrypted copy of its raw results: finish and export it first), and when it has an "exported" line for a run of the set
 * that has no docs/benchmarks/<run>/sealed-results/export.json (finish that export first: a rerun of
 * scripts/sealed/export.ts completes it from the files it staged). Every other refusal comes before the first write, so the
 * public checkout is unchanged. Each file is written to <name>.release-part beside it and renamed into place, so a failed
 * write leaves no truncated file (a rerun overwrites the part file). The "released" line is pushed after the files are
 * written and before the manifest turns plaintext, so a failed push leaves the set sealed and a rerun, which accepts the
 * identical files, finishes the release. That push's admission reads the synced access log again and refuses, leaving the
 * manifest sealed, when an "opened" line for a run with no "exported" line, or an "exported" line for a run whose export
 * release did not verify, landed in the meantime.
 *
 * A repo set (MANIFEST.json "kind": "repo"): its task tree is written to tasks/repo/<set>/released/<task>/ (a repo
 * set's held-out directory holds MANIFEST.json only, sealed or released, so gstack-pregate sealed can refuse every other
 * path under it), and its generator/, extras/ and opaque-salt to tasks/repo/<set>/sealed-bundle/. There is no slice or
 * corpus to check; the generator's files are checked against sealed.generator_sha256 instead.
 */
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { dirname, join, relative, resolve } from 'node:path';
import { RunnerError } from '../../runner/errors.ts';
import { bundleEntryProblem, decryptWith, sha256, unpackTar, type TarEntry } from '../../runner/heldout/sealed.ts';
import { heldoutSet, openingsLedger, ownUnreadable, readManifest, walk, type HeldoutManifest } from '../seal-heldout.ts';
import { compareAndPush, CUSTODY_REF, custodyClone, ESCROW_FILE, fetchResultsAsset, liveSharersCurrent, readAccessLog, resultsAssetOf, syncCustody, type AccessEvent, type ResultsAsset } from './custody.ts';
import { custodyIdentity } from './identity.ts';
import { entriesDigest } from './export.ts';

export interface ReleaseOptions { repo: string; set: string; custody?: string; custodyUrl?: string; publicMainUrl?: string; identityPath?: string; env?: Record<string, string | undefined>; remote?: string; /** The gh binary that fetches a release-stored raw results bundle (default gh on PATH). */ gh?: string; custodian?: string; now?: () => string; log?: (l: string) => void; beforePush?: () => void }

export async function releaseSet(o: ReleaseOptions): Promise<{ runs: string[]; tasks: number }> {
  const repo = resolve(o.repo);
  const log = o.log ?? ((l: string) => console.log(l));
  const now = o.now ?? (() => new Date().toISOString());
  const fail = (msg: string): never => { throw new RunnerError('HE-SEALED-008', msg); };
  const set = heldoutSet(o.set, repo);
  const kind = set.kind;
  const m = readManifest(set);
  if (m?.custody !== 'sealed' || !m.sealed) return fail(`set ${o.set} is not in sealed custody`);
  const s = m.sealed;
  const remote = o.remote ?? 'origin';
  const clone = custodyClone({ dir: o.custody, repo, remote, custodyUrl: o.custodyUrl, custodyRemote: remote });
  syncCustody(clone, remote);
  const refuseShared = (outcome: string) => {
    const { live, unknown } = liveSharersCurrent(o.set, repo, clone, remote, o.publicMainUrl ? { publicMainUrl: o.publicMainUrl } : undefined);
    if (unknown.length) fail(`set ${o.set}: ${unknown.join(', ')} ha${unknown.length === 1 ? 's' : 've'} a bundle on ${CUSTODY_REF} and no manifest on main or in this checkout that commits to ${unknown.length === 1 ? 'its' : 'their'} sha256, so whether ${unknown.length === 1 ? 'it shares' : 'they share'} the world slice or corpus of ${o.set} is unknown; releasing ${o.set} could publish that set's content. Release it once ${unknown.length === 1 ? 'that manifest is' : 'those manifests are'} on main and in this checkout. ${outcome}`);
    if (ownUnreadable(o.set, live)) fail(`set ${o.set}: its own MANIFEST.json on main or in this checkout does not parse or validate, so it counts as live; fix it first. ${outcome}`);
    if (live.length) fail(`set ${o.set} shares its world slice or corpus with ${live.join(', ')}, still in sealed custody and not retired; releasing ${o.set} would publish that set's content. Release it after the retirement of ${live.join(', ')} is on main and in this checkout. ${outcome}`);
  };
  refuseShared('Nothing was decrypted or written');
  const bench = join(repo, 'docs', 'benchmarks');
  const published = (existsSync(bench) ? readdirSync(bench).sort() : []).map((d) => ({ d, p: join(bench, d, 'sealed-results', 'export.json') })).filter((x) => existsSync(x.p))
    .map((x) => ({ ...x, exp: JSON.parse(readFileSync(x.p, 'utf8')) })).filter((x) => x.exp.set === o.set);
  const logged = readAccessLog(clone).filter((e) => e.set === o.set);
  /** Runs of the set with an "opened" line and no "exported" line: releasing would leave each without a decision and
   *  without the encrypted copy of its raw results that cleanup.ts needs before it removes the plaintext. */
  const unexported = (log: AccessEvent[]) => { const done = new Set(log.filter((e) => e.event === 'exported').map((e) => e.run_id)); return [...new Set(log.filter((e) => e.event === 'opened' && !done.has(e.run_id)).map((e) => e.run_id))]; };
  const stranded = unexported(logged);
  if (stranded.length) fail(`the access log has an "opened" line and no "exported" line for ${stranded.length} run(s) of set ${o.set} (${stranded.join(', ')}); a released set takes no export, so releasing now would leave each run without a decision and without an encrypted copy of its raw results. Finish and export each run first. Nothing was decrypted or written`);
  const unpublished = [...new Set(logged.filter((e) => e.event === 'exported').map((e) => e.run_id))].filter((r) => !published.some((x) => x.exp.run_id === r));
  if (unpublished.length) fail(`the access log has an "exported" line for ${unpublished.length} run(s) of set ${o.set} with no docs/benchmarks/*/sealed-results/export.json (${unpublished.join(', ')}); release finds raw results only through export.json, so finish each export first (a rerun of scripts/sealed/export.ts completes it from the files it staged). Nothing was written`);
  const bundle = readFileSync(join(clone, s.bundle));
  if (sha256(bundle) !== s.bundle_sha256) fail(`${s.bundle} does not have the committed bundle_sha256`);
  const identity = await custodyIdentity({ identityPath: o.identityPath, escrowPath: join(clone, ESCROW_FILE), recipient: s.recipient, env: o.env });
  const entries = unpackTar(await decryptWith(identity, new Uint8Array(bundle)));
  const prefix = `tasks/${kind}/${o.set}/heldout/`;
  const problem = bundleEntryProblem(entries, o.set, s.extras, kind, s.own_world);
  if (problem) fail(`${problem}; nothing was written`);
  const extraDir = join(repo, 'tasks', kind, o.set, kind === 'repo' ? 'sealed-bundle' : 'sealed-world');
  const staged = new Map<string, Uint8Array>();
  const execs = new Set<string>();
  for (const e of entries) {
    const dest = e.path.startsWith(prefix) ? join(set.tree, e.path.slice(prefix.length)) : e.path === 'world/slice.json' ? join(extraDir, 'slice.json') : join(extraDir, e.path);
    staged.set(dest, e.data);
    if (e.exec) execs.add(dest);
  }
  // The digest sealed.ts corpusDigest computes on disk, computed here on the decrypted entries under a directory prefix.
  const dirDigest = (under: string) => sha256(entries.filter((e) => e.path.startsWith(under)).map((e) => [e.path.slice(under.length), sha256(e.data)] as const).sort((a, b) => Buffer.compare(Buffer.from(a[0]), Buffer.from(b[0]))).map(([r, h]) => `${h}  ${r}\n`).join(''));
  const sliceBytes = entries.find((e) => e.path === 'world/slice.json')?.data;
  if (kind === 'multiuser' && (!sliceBytes || sha256(sliceBytes) !== s.world_slice_sha256)) fail('the bundle\'s world/slice.json does not have the committed world_slice_sha256');
  if (kind === 'repo' && (entries.some((e) => e.path.startsWith('generator/')) ? dirDigest('generator/') : null) !== (s.generator_sha256 ?? null)) fail('the bundle\'s generator/ does not have the committed generator_sha256; nothing was written');
  // The digests seal-heldout.ts treeFiles and sealed.ts corpusDigest compute on disk, computed here on the decrypted entries:
  // the task tree in walk order (names compared with localeCompare level by level), the corpus pages in byte order.
  const walkOrder = (a: string, b: string) => { const x = a.split('/'), y = b.split('/'); const i = x.findIndex((seg, k) => seg !== y[k]); return i < 0 ? x.length - y.length : x[i]!.localeCompare(y[i] ?? ''); };
  const files: Record<string, string> = Object.fromEntries(entries.filter((e) => e.path.startsWith(prefix)).map((e) => [e.path.slice(prefix.length), sha256(e.data)] as const).sort((a, b) => walkOrder(a[0], b[0])));
  const treeSha = sha256(Object.entries(files).map(([k, v]) => `${v}  ${k}`).join('\n'));
  if (treeSha !== m.tree_sha256) fail(`the bundle's task tree has digest ${treeSha.slice(0, 12)}, the manifest committed ${m.tree_sha256.slice(0, 12)}; nothing was written`);
  if (kind === 'multiuser' && dirDigest('corpus/') !== s.heldout_corpus_sha256) fail('the bundle\'s corpus pages do not have the committed heldout_corpus_sha256; nothing was written');

  const exports: Array<{ dir: string; run_id: string; exp: { sealed_results: { repository_path?: string; results_bundle_sha256: string; raw_tree_sha256: string; raw_files: Record<string, string> } }; entries: TarEntry[] }> = [];
  for (const { d, p, exp } of published) {
    // A bundle too large for the custody branch is a release asset on the private custody repository (custody.ts
    // resultsAsset), pinned by the run's exported line; it is downloaded and checked against that digest before decryption.
    const named = resultsAssetOf(exp.run_id, exp.sealed_results);
    if (typeof named === 'string') fail(`${relative(repo, p)}: ${named}; nothing was written`);
    const asset = named as ResultsAsset | null;
    let rb: Uint8Array;
    if (asset) {
      const line = logged.find((e) => e.event === 'exported' && e.run_id === exp.run_id && e.results_bundle_sha256 === exp.sealed_results.results_bundle_sha256);
      if (!line || JSON.stringify(resultsAssetOf(exp.run_id, line as unknown as Record<string, unknown>)) !== JSON.stringify(asset)) fail(`${relative(repo, p)} names ${asset.repo} release ${asset.release_tag} asset ${asset.asset_name}, and no "exported" line of ${exp.run_id} on ${CUSTODY_REF} pins that asset with the same digest; nothing was written`);
      const got = fetchResultsAsset(asset, exp.sealed_results.results_bundle_sha256, o.gh);
      if ('problem' in got) fail(`${got.problem}, so it is not the raw results bundle ${relative(repo, p)} committed; nothing was written`);
      rb = (got as { bytes: Buffer }).bytes;
    } else {
      rb = readFileSync(join(clone, String(exp.sealed_results.repository_path)));
      if (sha256(rb) !== exp.sealed_results.results_bundle_sha256) fail(`${exp.sealed_results.repository_path} does not have the results_bundle_sha256 that ${relative(repo, p)} committed`);
    }
    const es = unpackTar(gunzipSync(await decryptWith(identity, new Uint8Array(rb))));
    if (entriesDigest(es) !== exp.sealed_results.raw_tree_sha256) fail(`the raw results of ${exp.run_id} do not have the committed raw_tree_sha256`);
    for (const [f, h] of Object.entries(exp.sealed_results.raw_files as Record<string, string>)) if (sha256(es.find((e) => e.path === f)?.data ?? new Uint8Array()) !== h) fail(`${exp.run_id}: ${f} does not have the committed sha256`);
    exports.push({ dir: d, run_id: exp.run_id, exp, entries: es });
  }

  // Every digest checked against the bytes in memory. A destination (or a directory above it) that is a link, or a file
  // there with other bytes, is refused; an identical file is kept. A file in the task tree or sealed-world/ that the
  // bundle does not hold would change the released digests, so it is refused too; a part file a failed write left beside
  // a file still to be written is removed (a link itself, never its target) and written again exclusively, not refused.
  const writes = new Map(staged);
  for (const x of exports) for (const e of x.entries) writes.set(join(bench, x.dir, 'results', e.path), e.data);
  const conflicts = [...writes].filter(([p, data]) => {
    for (let q = dirname(p); q.startsWith(repo + '/'); q = dirname(q)) { const st = lstatSync(q, { throwIfNoEntry: false }); if (st && !st.isDirectory()) return true; }
    const st = lstatSync(p, { throwIfNoEntry: false });
    return !!st && (!st.isFile() || !readFileSync(p).equals(data));
  }).map(([p]) => p);
  const PART = '.release-part';
  for (const dir of [set.tree, extraDir]) for (const p of existsSync(dir) ? walk(dir) : []) if (p !== set.manifest && !writes.has(p) && !(p.endsWith(PART) && writes.has(p.slice(0, -PART.length)) && !existsSync(p.slice(0, -PART.length)))) conflicts.push(p);
  refuseShared('Nothing was written');
  if (conflicts.length) fail(`${conflicts.length} destination(s) in the public checkout already exist as a link, with other bytes, or beside the released tree without being in the bundle (path sha256 ${conflicts.slice(0, 3).map((p) => sha256(relative(repo, p)).slice(0, 12)).join(', ')}${conflicts.length > 3 ? ', ...' : ''}); release writes only new files or identical ones, so nothing was written`);
  for (const [p, data] of writes) {
    if (existsSync(p)) { if (execs.has(p) !== ((statSync(p).mode & 0o111) !== 0)) chmodSync(p, execs.has(p) ? 0o755 : 0o644); continue; }
    mkdirSync(dirname(p), { recursive: true });
    rmSync(p + PART, { force: true });
    try { writeFileSync(p + PART, data, { flag: 'wx', mode: execs.has(p) ? 0o755 : 0o644 }); renameSync(p + PART, p); } catch (e) { rmSync(p + PART, { force: true }); throw e; }
  }

  const ledger = openingsLedger(m);
  const { custody: _c, sealed: _s, ...rest } = m;
  const released: HeldoutManifest & { released: typeof s & { released_at: string } } = {
    ...rest, tasks: [...new Set(Object.keys(files).map((f) => f.split('/')[0]!))].filter((d) => files[`${d}/task.toml`]), files,
    ...(ledger ? { status: 'retired' as const } : {}), released: { ...s, released_at: now() },
  };
  // The "released" line lands before the manifest turns plaintext, so a failed push leaves the set sealed and a rerun
  // (which rewrites the same verified files) can finish the release.
  const verified = new Set(exports.map((x) => x.run_id));
  compareAndPush(clone, {
    remote, beforePush: o.beforePush, message: () => `release set ${o.set}`, onFailure: 'the manifest is left sealed; rerun the release',
    decide: () => {
      refuseShared('The released files are in this checkout, where check-sealed-publication.ts refuses them; the manifest is left sealed and the released line was not pushed');
      const current = readAccessLog(clone).filter((e) => e.set === o.set);
      const late = [...new Set([...unexported(current), ...current.filter((e) => e.event === 'exported' && !verified.has(e.run_id)).map((e) => e.run_id)])];
      if (late.length) fail(`the access log has an "opened" line with no "exported" line, or an "exported" line release did not verify, for ${late.length} run(s) of set ${o.set} that landed after release read it (${late.join(', ')}); the manifest is left sealed and the released line was not pushed. Finish and export each run, then rerun the release, which accepts the files already written`);
      return { schema_version: 1, event: 'released', at: now(), run_id: '*', set: o.set, bundle_sha256: s.bundle_sha256, custodian: o.custodian ?? 'scripts/sealed/release.ts' };
    },
  });
  writeFileSync(set.manifest, JSON.stringify(released, null, 2) + '\n');
  log(`RELEASE: set ${o.set}: ${released.tasks.length} tasks and ${exports.length} run(s) (${exports.map((x) => x.run_id).join(', ') || 'none'}) written and verified; MANIFEST.json is plaintext with status retired; commit on a branch and open the release pull request`);
  return { runs: exports.map((x) => x.run_id), tasks: released.tasks.length };
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const flag = (n: string) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };
  if (!flag('task-set') || !argv.includes('--retire')) { console.error('HE-RUN-002 usage: bun scripts/sealed/release.ts --task-set <set> --retire [--custody <clone>] [--custody-url <url>] [--public-main-url <url>] [--identity <drive copy>] [--repo .] [--remote origin]  (--retire confirms the set is retired: no opening of it will ever count again)'); process.exit(2); }
  try {
    await releaseSet({ repo: flag('repo') ?? process.cwd(), set: flag('task-set')!, custody: flag('custody'), custodyUrl: flag('custody-url'), publicMainUrl: flag('public-main-url'), identityPath: flag('identity'), remote: flag('remote') });
  } catch (e) {
    console.error(e instanceof RunnerError ? e.message : `HE-SEALED-008 release failed: ${e instanceof Error ? e.constructor.name : 'error'} (message withheld)`);
    process.exit(2);
  }
}
