#!/usr/bin/env bun
// Stages a skills-at-scale shard's inputs on its machine and builds the images its cells run in (internal-task). Keyless.
// scripts/run-shard.sh runs it, in place of scripts/skill-resolver/shard-kit.ts, for a shard whose skill-arm cells carry a rung.
//
//   bun scripts/skills-at-scale/shard-kit.ts --prereg <prereg.json> --cells a,b --skill-root <dir> --out <dir> [--skip-build]
//
// The skill root's inputs/ holds what git does not: the request set under the file name of the cells' requests path, and one
// catalog folder per rung under the name of the cells' catalog folder (cat100/, cat351/ ...). Every input is checked against
// the preregistration's inputs first: the request set's sha256, and each catalog's manifest.json catalog_hash. The request
// set is copied to the path the cells name (outside the checkout, mode 0600, since the cells are private) and the catalogs to
// theirs (.skills-at-scale/, ignored by git). Then build-kit.ts builds harness-eval/<h>:sas-<rung> for each harness and rung in
// the shard (runner/trial/set-t.ts skillArmImage), at the preregistration's gbrain tag and commit; --skip-build builds only
// the ones that are missing or whose labels name another gbrain commit or catalog (reusableImage). Writes <out>/skill-kit.json (the staged inputs and image ids) and prints SKILL_KIT lines.
// Exit 0 when everything is staged and built, 1 when a check or build fails, 2 on usage.

import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';
import { imageCatalogOf, type Cell } from '../../runner/run.ts';
import { CATALOG_LABEL, GBRAIN_LABEL } from './build-kit.ts';

const ROOT = resolve(dirname(import.meta.path), '..', '..');
type Prereg = { cells: Cell[]; inputs?: Record<string, unknown>; gbrain?: { tag?: string; commit?: string } };

/** The catalog a rung cell's image carries: the cell's own, a sibling's of the same harness and rung (imageCatalogOf), or else
 *  the inputs entry frozen for that many skills, so a shard of set T cells alone (whose smoke preregistration keeps no
 *  sibling) still finds its rung's catalog. */
export function rungCatalogOf(c: Cell, p: Prereg): string | undefined {
  return imageCatalogOf(c, p.cells) ?? Object.entries(p.inputs ?? {}).find(([k, v]) => k.endsWith('/manifest.json') && (v as { skills?: unknown })?.skills === c.rung)?.[0];
}

/** What a shard needs: every request set the preregistration names (plan reads them all, whichever cells the shard runs), each
 *  catalog folder, and each rung's harnesses, from the shard's rung cells. */
export function shardKitPlan(p: Prereg, cellIds: string[]) {
  const cells = p.cells.filter((c) => cellIds.includes(c.id) && c.skill_arm && c.rung !== undefined);
  const problems: string[] = [];
  const requestSets = [...new Set(p.cells.map((c) => c.requests).filter((r): r is string => !!r))].map((path) => {
    const sha256 = (p.inputs?.[path] as { sha256?: unknown } | undefined)?.sha256;
    if (typeof sha256 !== 'string') problems.push('the preregistration\'s inputs freeze no sha256 for the request set ' + path);
    return { path, sha256: String(sha256 ?? '') };
  });
  const builds = [...new Set(cells.map((c) => c.rung!))].sort((a, b) => a - b).map((rung) => {
    const at = cells.filter((c) => c.rung === rung);
    const catalog = rungCatalogOf(at[0]!, p);
    if (!catalog) problems.push('no cell names a catalog for rung ' + rung);
    const hash = (p.inputs?.[catalog ?? ''] as { catalog_hash?: unknown } | undefined)?.catalog_hash;
    if (catalog && typeof hash !== 'string') problems.push('the preregistration\'s inputs freeze no catalog_hash for ' + catalog);
    if (at.some((c) => c.harness === 'qm')) problems.push('rung ' + rung + ' has a qm cell; the skills-at-scale kit builds no QM image');
    return { rung, catalog: catalog ?? '', catalogDir: catalog ? dirname(catalog) : '', catalogHash: String(hash ?? ''), harnesses: [...new Set(at.map((c) => c.harness))].sort() };
  });
  return { cells: cells.map((c) => c.id), requestSets, builds, problems };
}

const sha256File = (f: string) => createHash('sha256').update(readFileSync(f)).digest('hex');

/** Why a staging path for a private request set is refused: it is a symlink, or its folder resolves inside a git work tree. */
export function privateDestProblem(dest: string): string | null {
  if (lstatSync(dest, { throwIfNoEntry: false })?.isSymbolicLink()) return dest + ' is a symlink; a private request set is staged only as a plain file';
  let dir = dirname(resolve(dest));
  while (!existsSync(dir)) dir = dirname(dir);
  const real = realpathSync(dir);
  const git = spawnSync('git', ['-C', real, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' });
  if (git.status === 0) return dest + ' resolves inside the git work tree ' + git.stdout.trim() + '; a private request set is staged outside every checkout';
  return null;
}

/** Copies the request set from the skill root to the cells' path, mode 0600, after its sha256 matches the frozen one and the
 *  path is checked to resolve outside every git work tree, before and after its folder is made. */
export function stageRequestSet(src: string, dest: string, want: string): string | null {
  if (!existsSync(src)) return 'the skill root has no ' + src;
  const got = sha256File(src);
  if (got !== want) return src + ' has sha256 ' + got.slice(0, 12) + ', not the frozen ' + want.slice(0, 12);
  const before = privateDestProblem(dest);
  if (before) return before;
  mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
  const after = privateDestProblem(dest);
  if (after) return after;
  // A fresh mode-0600 file renamed over the path: a file already there, hard-linked from anywhere, is never written through.
  const tmp = dest + '.staging-' + process.pid;
  rmSync(tmp, { force: true });
  writeFileSync(tmp, readFileSync(src), { mode: 0o600, flag: 'wx' });
  renameSync(tmp, dest);
  return null;
}

/** Copies a rung's catalog folder from the skill root unless it is already staged; either way its catalog_hash must match. */
export function stageCatalog(src: string, dest: string, want: string): string | null {
  if (!existsSync(join(dest, 'manifest.json'))) {
    if (!existsSync(join(src, 'manifest.json'))) return 'the skill root has no ' + join(src, 'manifest.json');
    cpSync(src, dest, { recursive: true, dereference: true });
  }
  const got = (JSON.parse(readFileSync(join(dest, 'manifest.json'), 'utf8')) as { catalog_hash?: string }).catalog_hash;
  return got === want ? null : dest + ' has catalog_hash ' + String(got).slice(0, 12) + ', not the frozen ' + want.slice(0, 12);
}

/** The id of a built image a shard may use, or null: the image must exist and its labels must name the gbrain commit and the
 *  catalog_hash the shard needs. --skip-build rebuilds an image that fails this, and a freshly built image must pass it. */
export function reusableImage(tag: string, gbrainCommit: string, catalogHash: string): string | null {
  const r = spawnSync('docker', ['image', 'inspect', '-f', '{{.Id}} {{index .Config.Labels "' + GBRAIN_LABEL + '"}} {{index .Config.Labels "' + CATALOG_LABEL + '"}}', tag], { encoding: 'utf8' });
  const [id, gbrain, catalog] = r.status === 0 ? r.stdout.replace(/\n$/, '').split(' ') : [];
  return id && gbrain === gbrainCommit && catalog === catalogHash ? id : null;
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const arg = (k: string) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
  const [prereg, cellList, root, out] = [arg('--prereg'), arg('--cells'), arg('--skill-root'), arg('--out')];
  if (!prereg || !cellList || !out) { console.error('usage: shard-kit.ts --prereg <prereg.json> --cells a,b --skill-root <dir> --out <dir> [--skip-build]'); process.exit(2); }
  const p = JSON.parse(readFileSync(prereg, 'utf8')) as Prereg;
  const plan = shardKitPlan(p, cellList.split(','));
  if (!plan.cells.length) { console.log('SKILL_KIT: no skills-at-scale cell in this shard'); process.exit(0); }
  mkdirSync(out, { recursive: true });
  const images: Record<string, string | null> = {};
  const finish = (problems: string[]) => {
    writeFileSync(join(out, 'skill-kit.json'), JSON.stringify({ kit: 'skills-at-scale', skill_root: root ? resolve(root) : null, cells: plan.cells, request_sets: plan.requestSets, catalogs: plan.builds.map(({ rung, catalog, catalogHash }) => ({ rung, catalog, catalog_hash: catalogHash })), gbrain: p.gbrain ?? null, images, ok: problems.length === 0, problems }, null, 1) + '\n');
    for (const pr of problems) console.log('SKILL_KIT FAIL ' + pr);
    console.log('SKILL_KIT: ' + (problems.length ? 'failed' : 'ok') + ' (' + join(out, 'skill-kit.json') + ')');
    process.exit(problems.length ? 1 : 0);
  };
  if (!root) finish(['the shard has skills-at-scale cells; pass --skill-root <dir> holding inputs/ (the request set and the rung catalogs)']);
  if (!p.gbrain?.tag || !/^[0-9a-f]{40}$/.test(p.gbrain.commit ?? '')) plan.problems.push('the preregistration names no gbrain tag and full commit');
  if (plan.problems.length) finish(plan.problems);
  const staged = [
    ...plan.requestSets.map((s) => stageRequestSet(join(root!, 'inputs', basename(s.path)), s.path, s.sha256)),
    ...plan.builds.map((b) => stageCatalog(join(root!, 'inputs', basename(b.catalogDir)), join(ROOT, b.catalogDir), b.catalogHash)),
  ].filter((x): x is string => !!x);
  if (staged.length) finish(staged);
  console.log('SKILL_KIT inputs match the preregistration: ' + plan.requestSets.length + ' request set(s), catalogs at rungs ' + plan.builds.map((b) => b.rung).join(', '));
  const failed: string[] = [];
  for (const b of plan.builds) {
    const tags = b.harnesses.map((h) => 'harness-eval/' + h + ':sas-' + b.rung);
    const todo = argv.includes('--skip-build') ? b.harnesses.filter((_, i) => !reusableImage(tags[i]!, p.gbrain!.commit!, b.catalogHash)) : b.harnesses;
    if (todo.length) {
      const log = join(out, 'kit-' + b.rung + '.log');
      const r = spawnSync('bun', ['scripts/skills-at-scale/build-kit.ts', '--catalog', b.catalogDir, '--out', join(out, 'kit-' + b.rung), '--image', todo.join(','), '--tag', String(b.rung), '--gbrain', p.gbrain!.tag!, '--gbrain-commit', p.gbrain!.commit!], { cwd: ROOT, encoding: 'utf8' });
      writeFileSync(log, (r.stdout ?? '') + (r.stderr ?? ''));
      if (r.status !== 0) { failed.push('build-kit.ts for rung ' + b.rung + ' (' + todo.join(',') + ') exited ' + r.status + ' (' + log + ')'); continue; }
    }
    for (const t of tags) { images[t] = reusableImage(t, p.gbrain!.commit!, b.catalogHash); if (images[t]) console.log('SKILL_KIT image ' + t + ' ' + images[t]!.slice(0, 19)); else failed.push('image ' + t + ' is missing or its labels do not name gbrain ' + p.gbrain!.commit!.slice(0, 12) + ' and catalog ' + b.catalogHash.slice(0, 12)); }
  }
  finish(failed);
}
