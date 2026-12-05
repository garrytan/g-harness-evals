// A raw results bundle over what one pushed file may hold (95 MiB; tests lower the limit) goes to an asset of a release on
// the private custody repository instead of the custody branch, pinned by sha256 and size on the run's exported line.
// export.ts uploads and verifies it before the exported line is pushed, and refuses a public repository or a failed
// upload with no line pushed; a rerun reuses the run's release and recognises a landed export through the asset.
// cleanup.ts removes nothing until the asset verifies; release.ts downloads it, checks its digest and only then decrypts.
// The stand-in gh keeps releases in a directory and answers only the calls these scripts make.
import { afterAll, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { decryptWith, sha256, unpackTar } from '../runner/heldout/sealed.ts';
import { eventProblems, readAccessLog, resultsAsset, resultsAssetOf, verifyResultsAsset } from '../scripts/sealed/custody.ts';
import { exportRun } from '../scripts/sealed/export.ts';
import { releaseSet } from '../scripts/sealed/release.ts';
import { cleanup } from '../scripts/sealed/cleanup.ts';
import { candidate, cloneCustody, co, commitPush, makeFixture, register, ROOT, SET, type Fixture } from './sealed-fixture.ts';

let f: Fixture | undefined;
afterAll(() => { if (f) rmSync(f.tmp, { recursive: true, force: true }); });

/** A stand-in gh with its state in dir: private holds the visibility answer, rel/<tag>/ each release's assets; a file
 *  fail-upload makes uploads fail, nodigest makes release view list no digest; calls logs every release call and hosts the
 *  GH_HOST each ran under. Its github.com login has failed and its git.capy.ai login works. */
function releaseGh(dir: string): { gh: string; state: string } {
  const state = join(dir, 'state');
  mkdirSync(join(state, 'rel'), { recursive: true });
  writeFileSync(join(state, 'private'), 'true\n');
  const gh = join(dir, 'gh');
  writeFileSync(gh, `#!/usr/bin/env bash
S='${state}'
if [ "$1 $2 $3 $4" = "api repos/garrytan/harness-evals -q .private" ]; then cat "$S/private"; exit 0; fi
if [ "$1 $2 $3 $4" = "auth status --json hosts" ]; then [ -f "$S/hosts.json" ] && { cat "$S/hosts.json"; exit 0; }; echo '{"hosts":{"github.com":[{"state":"error","active":true}],"git.capy.ai":[{"state":"success","active":true}]}}'; exit 0; fi
[ "$1" = release ] && [ "$4 $5" = "-R garrytan/harness-evals" ] || { echo "unexpected gh call: $*" >&2; exit 9; }
echo "$*" >> "$S/calls"
echo "\${GH_HOST:-unset}" >> "$S/hosts"
case "$2" in
  view) [ -d "$S/rel/$3" ] || { echo "release not found" >&2; echo "A new release of gh is available: 2.0.0 -> 2.1.0" >&2; exit 1; }
    [ "$7" = tagName ] && { echo "{\\"tagName\\":\\"$3\\"}"; exit 0; }
    printf '{"assets":['; sep=''
    for a in "$S/rel/$3"/*; do [ -e "$a" ] || continue
      if [ -e "$S/nodigest" ]; then d=null; else d="\\"sha256:$(sha256sum "$a" | cut -d' ' -f1)\\""; fi
      printf '%s{"name":"%s","size":%s,"digest":%s}' "$sep" "$(basename "$a")" "$(stat -c %s "$a")" "$d"; sep=,
    done; printf ']}\\n' ;;
  create) mkdir -p "$S/rel/$3" ;;
  upload) [ -e "$S/fail-upload" ] && { echo "upload failed: connection reset" >&2; exit 1; }; cp "$6" "$S/rel/$3/" ;;
  download) [ -f "$S/rel/$3/$7" ] || { echo "no asset $7" >&2; exit 1; }; cp "$S/rel/$3/$7" "$9" ;;
  *) echo "unexpected gh call: $*" >&2; exit 9 ;;
esac
`);
  chmodSync(gh, 0o755);
  return { gh, state };
}

test('an exported line names a release asset only with exactly the fields resultsAsset gives', () => {
  const sha = 'a'.repeat(64);
  const line = (extra: Record<string, unknown>) => JSON.stringify({ schema_version: 1, event: 'exported', at: 't', run_id: 'r1', set: 'vsyn', results_bundle_sha256: sha, ...extra, custodian: 'test' });
  expect(eventProblems(line({}))).toEqual([]);
  expect(eventProblems(line({ ...resultsAsset('r1', sha, 7) }))).toEqual([]);
  expect(resultsAsset('r1', sha, 7)).toEqual({ storage: 'release', repo: 'garrytan/harness-evals', release_tag: 'sealed-raw-r1', asset_name: `r1-${'a'.repeat(12)}.tar.age`, size_bytes: 7 });
  for (const bad of [{ ...resultsAsset('r1', sha, 7), repo: 'garrytan/g-harness-evals' }, { ...resultsAsset('r1', sha, 7), asset_name: 'r1-other.tar.age' }, { ...resultsAsset('r1', sha, 7), size_bytes: 0 }, { storage: 'release' }]) {
    expect(eventProblems(line(bad)).join('; ')).toMatch(/release fields are not garrytan\/harness-evals release sealed-raw-r1|size_bytes is not a positive integer/);
  }
  expect(eventProblems(JSON.stringify({ schema_version: 1, event: 'opened', at: 't', run_id: 'r1', set: 'vsyn', ...resultsAsset('r1', sha, 7), custodian: 'test' }))).toContain('storage, repo, release_tag, asset_name, size_bytes only on exported lines');
  expect(resultsAssetOf('r1', { results_bundle_sha256: sha })).toBeNull();
  for (const bad of ['../up', 'a/b', 'run*', 'run#x', '-flag', 'a..b', 'run.', 'run.lock']) {
    expect(() => resultsAsset(bad, sha, 7)).toThrow(/^HE-SEALED-007 run id .* cannot name a release asset/);
    expect(typeof resultsAssetOf(bad, { results_bundle_sha256: sha, storage: 'release', repo: 'garrytan/harness-evals', release_tag: `sealed-raw-${bad}`, asset_name: `${bad}-${sha.slice(0, 12)}.tar.age`, size_bytes: 7 })).toBe('string');
  }
});

test('export puts a large bundle on a private release; cleanup and release verify it', async () => {
  f = await makeFixture(2);
  const run = { runId: 'syn-big', dir: '2026-11-10-syn-big', label: 'confirmatory' as const, candidate: candidate('big') };
  register(f, run);
  const prereg = `docs/benchmarks/${run.dir}/prereg.json`;
  const { openRun } = await import('../scripts/sealed/open.ts');
  const opened = await openRun({ repo: f.repo, prereg, ...co(f), out: join(f.work, 'root'), log: () => undefined });
  const root = opened.root, receipt = join(root, 'opening-receipt.json');
  const sealedFlags = ['--sealed-root', root, '--opening-receipt', receipt];
  const results = join(f.work, 'results', run.runId);
  const bun = (args: string[]) => spawnSync(process.execPath, args, { cwd: f!.repo, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME } });
  expect(bun([join(ROOT, 'runner', 'run.ts'), 'plan', '--prereg', prereg, '--out', results, ...sealedFlags]).stderr).toBe('');
  const exec = bun([join(ROOT, 'runner', 'run.ts'), 'run', '--manifest', join(results, 'manifest.json'), '--harness-mode', 'scripted', ...sealedFlags]);
  expect(exec.status, exec.stderr + exec.stdout).toBe(0);

  const { gh, state } = releaseGh(join(f.tmp, 'release-gh'));
  const rel = join(state, 'rel', `sealed-raw-${run.runId}`);
  const exportClone = cloneCustody(f, 'custody-export');
  const exporting = () => exportRun({ repo: f!.repo, results, sealedRoot: root, receipt, custody: exportClone, gh, maxInlineBytes: 1, log: () => undefined });
  const exportedLines = () => readAccessLog(cloneCustody(f!, `custody-check-${Math.random().toString(36).slice(2)}`)).filter((e) => e.event === 'exported');

  // a repository that is not private is refused before anything is uploaded or pushed
  writeFileSync(join(state, 'private'), 'false\n');
  await expect(exporting()).rejects.toThrow(/^HE-SEALED-013 garrytan\/harness-evals is not private/);
  expect(existsSync(rel)).toBe(false);
  writeFileSync(join(state, 'private'), 'true\n');

  // a failed upload pushes no exported line; the release it made is reused by the next attempt
  writeFileSync(join(state, 'fail-upload'), '');
  await expect(exporting()).rejects.toThrow(/^HE-SEALED-007 the raw results bundle is .* MiB, over the 0 MiB one pushed file may hold, so it goes to a release asset on the private custody repository, and garrytan\/harness-evals release sealed-raw-syn-big asset syn-big-[0-9a-f]{12}\.tar\.age: gh release upload exited 1: upload failed: connection reset; no exported line was pushed and nothing was published$/);
  expect(exportedLines()).toEqual([]);
  expect(readdirSync(rel)).toEqual([]);
  rmSync(join(state, 'fail-upload'));

  const { out, export: exp } = await exporting();
  const sr = exp.sealed_results as Record<string, unknown> & { results_bundle_sha256: string; trials_jsonl_sha256: string };
  const asset = resultsAsset(run.runId, sr.results_bundle_sha256, sr.size_bytes as number);
  expect(sr).toMatchObject(asset);
  expect(sr.repository_path).toBeUndefined();
  expect(exp.spend_usd).toBeUndefined();
  const readme = readFileSync(join(out, 'README.md'), 'utf8');
  expect(readme).not.toMatch(/spend \$/i);
  expect(readme).toContain(`storage: ${asset.storage}`);
  expect(readme).toContain(asset.asset_name);
  expect([...new Set(readFileSync(join(state, 'hosts'), 'utf8').trim().split('\n'))]).toEqual(['git.capy.ai']);
  expect(readFileSync(join(state, 'calls'), 'utf8').split('\n').filter((l) => l.startsWith('release create'))).toEqual([`release create sealed-raw-${run.runId} -R garrytan/harness-evals --target main --latest=false --title sealed raw results ${run.runId} --notes Encrypted (age) raw results of a sealed run, custody only (docs/sealed-custody.md); the exported line on refs/heads/custody pins each asset by sha256. Never make this repository or release public.`]);
  const lines = exportedLines();
  expect(lines.length).toBe(1);
  expect(lines[0]).toMatchObject({ ...asset, results_bundle_sha256: sr.results_bundle_sha256 });
  const custodyCheck = cloneCustody(f, 'custody-no-results');
  expect(existsSync(join(custodyCheck, SET, 'results'))).toBe(false);
  const assetPath = join(rel, asset.asset_name);
  const bundle = readFileSync(assetPath);
  expect([bundle.length, sha256(bundle)]).toEqual([asset.size_bytes, sr.results_bundle_sha256]);
  const raw = unpackTar(gunzipSync(await decryptWith(f.identity, new Uint8Array(bundle))));
  expect(sha256(raw.find((e) => e.path === 'trials.jsonl')!.data)).toBe(sr.trials_jsonl_sha256);

  // a rerun finds the export landed through the asset: it finishes a missing public copy, then refuses as complete
  rmSync(join(out, 'export.json'));
  expect((await exporting()).export.sealed_results).toEqual(sr);
  // a staged export.json whose asset fields differ from the pinned asset never replaces the public copy
  const staged = join(results, 'export-pending', sr.results_bundle_sha256, 'export.json');
  const stagedText = readFileSync(staged, 'utf8');
  writeFileSync(staged, stagedText.replace(`"size_bytes": ${asset.size_bytes}`, `"size_bytes": ${asset.size_bytes + 1}`));
  expect(readFileSync(staged, 'utf8')).not.toBe(stagedText);
  rmSync(join(out, 'export.json'));
  await expect(exporting()).rejects.toThrow(/^HE-SEALED-007 run syn-big is already exported and its public export cannot be finished: .*export\.json is missing/);
  // crash recovery refuses legacy staged files that still hold run-total spend (export.json spend_usd or README spend clause)
  const legacyExp = JSON.stringify({ ...JSON.parse(stagedText), spend_usd: 1.25 }, null, 1) + '\n';
  writeFileSync(staged, legacyExp);
  await expect(exporting()).rejects.toThrow(/^HE-SEALED-007 run syn-big is already exported .* fail current public-format checks \(run-total spend/);
  expect(existsSync(join(out, 'export.json'))).toBe(false);
  writeFileSync(staged, stagedText);
  const stagedReadmePath = join(results, 'export-pending', sr.results_bundle_sha256, 'README.md');
  const stagedReadmeText = readFileSync(stagedReadmePath, 'utf8');
  writeFileSync(stagedReadmePath, stagedReadmeText.replace('excluded.', 'excluded; spend $1.25.'));
  await expect(exporting()).rejects.toThrow(/^HE-SEALED-007 run syn-big is already exported .* fail current public-format checks \(run-total spend/);
  expect(existsSync(join(out, 'export.json'))).toBe(false);
  // legacy README naming custody branch when the verified bundle is a private release asset is also refused
  writeFileSync(stagedReadmePath, stagedReadmeText.replace(/as a private release asset \([^)]+\)/, 'on the repository\'s custody branch'));
  await expect(exporting()).rejects.toThrow(/^HE-SEALED-007 run syn-big is already exported .*README\.md does not match the verified storage location/);
  expect(existsSync(join(out, 'export.json'))).toBe(false);
  writeFileSync(stagedReadmePath, stagedReadmeText);
  expect((await exporting()).export.sealed_results).toEqual(sr);
  await expect(exporting()).rejects.toThrow(/^HE-SEALED-007 run syn-big is already exported and its public export is complete: .* names garrytan\/harness-evals release sealed-raw-syn-big asset syn-big-[0-9a-f]{12}\.tar\.age \([0-9a-f]{12}\), which its exported line on refs\/heads\/custody pins/);
  // with the asset gone, it cannot be finished
  const kept = join(f.tmp, 'kept-asset');
  writeFileSync(kept, bundle);
  rmSync(assetPath);
  await expect(exporting()).rejects.toThrow(/^HE-SEALED-007 run syn-big is already exported and its public export cannot be finished: refs\/heads\/custody has 1 exported line\(s\) for the run but no vsyn\/results\/syn-big\.tar\.age, and the first line names garrytan\/harness-evals release sealed-raw-syn-big asset .* which does not verify: .* does not exist/);
  writeFileSync(assetPath, bundle);
  expect(exportedLines().length).toBe(1);

  // cleanup removes nothing until the asset verifies, by GitHub's digest or, with none listed, by its downloaded bytes
  commitPush(f, 'sealed export of syn-big');
  const cleaning = () => cleanup({ repo: f!.repo, exportJson: join(out, 'export.json'), sealedRoot: root, results: [results], custody: exportClone, gh, log: () => undefined });
  rmSync(assetPath);
  expect(cleaning).toThrow(/^HE-SEALED-014 garrytan\/harness-evals release sealed-raw-syn-big asset \S+ does not exist; the encrypted copy is not proven, so nothing was removed$/);
  writeFileSync(assetPath, bundle);
  appendFileSync(assetPath, 'x');
  expect(cleaning).toThrow(/^HE-SEALED-014 garrytan\/harness-evals release sealed-raw-syn-big asset \S+ is \d+ bytes, not the recorded \d+; the encrypted copy is not proven, so nothing was removed$/);
  writeFileSync(join(state, 'nodigest'), '');
  writeFileSync(assetPath, Buffer.concat([bundle.subarray(0, -1), Buffer.from([bundle.at(-1)! ^ 1])]));
  expect(cleaning).toThrow(/^HE-SEALED-014 garrytan\/harness-evals release sealed-raw-syn-big asset \S+ is \d+ bytes with sha256 [0-9a-f]{12}, not the recorded \d+ bytes with [0-9a-f]{12}; the encrypted copy is not proven, so nothing was removed$/);
  writeFileSync(join(state, 'private'), 'false\n');
  expect(cleaning).toThrow(/^HE-SEALED-013 garrytan\/harness-evals is not private/);
  process.env.GH_HOST = 'ghe.example.com';
  try { expect(cleaning).toThrow(/^HE-SEALED-013 GH_HOST is ghe\.example\.com, not github\.com or git\.capy\.ai/); } finally { delete process.env.GH_HOST; }
  writeFileSync(join(state, 'hosts.json'), '{"hosts":{"ghe.example.com":[{"state":"success","active":true}]}}');
  expect(cleaning).toThrow(/^HE-SEALED-013 gh is logged in to ghe\.example\.com, none of them github\.com or git\.capy\.ai/);
  rmSync(join(state, 'hosts.json'));
  writeFileSync(join(state, 'private'), 'true\n');
  expect(existsSync(root) && existsSync(results)).toBe(true);
  writeFileSync(assetPath, bundle);
  // gh naming no working login leaves no call unpinned: it goes to github.com
  writeFileSync(join(state, 'hosts.json'), 'not json');
  expect(verifyResultsAsset(asset, sr.results_bundle_sha256, gh)).toBeNull();
  expect(readFileSync(join(state, 'hosts'), 'utf8').trim().split('\n').at(-1)).toBe('github.com');
  rmSync(join(state, 'hosts.json'));
  const cleanLog: string[] = [];
  expect(cleanup({ repo: f.repo, exportJson: join(out, 'export.json'), sealedRoot: root, results: [results], custody: exportClone, gh, log: (l) => cleanLog.push(l) }).removed).toEqual([root, results]);
  expect(cleanLog[0]).toContain(`encrypted copy verified as garrytan/harness-evals release sealed-raw-syn-big asset ${asset.asset_name}, pinned on refs/heads/custody`);
  rmSync(join(state, 'nodigest'));

  // release downloads the asset and refuses, writing nothing, bytes that are not the committed digest
  const relOpts = { repo: f.repo, set: SET, ...co(f), gh, custody: cloneCustody(f, 'custody-release'), log: () => undefined };
  writeFileSync(join(state, 'private'), 'false\n');
  await expect(releaseSet(relOpts)).rejects.toThrow(/^HE-SEALED-013 garrytan\/harness-evals is not private/);
  writeFileSync(join(state, 'private'), 'true\n');
  writeFileSync(assetPath, Buffer.concat([bundle.subarray(0, -1), Buffer.from([bundle.at(-1)! ^ 1])]));
  await expect(releaseSet(relOpts)).rejects.toThrow(/^HE-SEALED-008 garrytan\/harness-evals release sealed-raw-syn-big asset \S+ is \d+ bytes with sha256 [0-9a-f]{12}, not the recorded \d+ bytes with [0-9a-f]{12}, so it is not the raw results bundle \S+ committed; nothing was written$/);
  expect(existsSync(join(f.repo, 'docs', 'benchmarks', run.dir, 'results'))).toBe(false);
  writeFileSync(assetPath, bundle);
  expect(await releaseSet(relOpts)).toEqual({ runs: ['syn-big'], tasks: 2 });
  expect(sha256(readFileSync(join(f.repo, 'docs', 'benchmarks', run.dir, 'results', 'trials.jsonl')))).toBe(sr.trials_jsonl_sha256);
}, 180_000);
