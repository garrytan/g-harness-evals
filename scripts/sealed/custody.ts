#!/usr/bin/env bun
/**
 * The custody branch (docs/sealed-custody.md). Sealed bundles, encrypted raw results, the identity
 * escrow and the access log live on an orphan branch, refs/heads/custody, of private garrytan/harness-evals, never on
 * main. Every custody command works in an isolated custody clone (a separate directory whose HEAD is the custody branch,
 * never the public checkout) and keeps two refs apart: the public ref (<remote>/main, on garrytan/g-harness-evals or
 * legacy garrytan/harness-evals) for preregistrations and the ledger, and the custody ref (refs/heads/custody on private
 * garrytan/harness-evals) for ciphertext and the access log. A raw results bundle too large for one pushed file is an asset
 * of a release on the same private repository instead (resultsAsset), pinned by the exported line's sha256 and size.
 *
 * Every write is one compare-and-push transaction under the clone's lock (withCustodyLock: a custody.lock directory in the
 * clone's git directory, so two processes sharing the default clone take turns): fetch the custody ref, reset the clone to
 * it, let the caller decide on the current state (admission), commit one appended access-log line plus any new ciphertext,
 * validate that commit (validateCustodyChange) and push that commit's sha to refs/heads/custody without force. A rejected
 * push means another custodian step landed first; the loop fetches and decides again. Every custody fetch and push first
 * checks each URL the remote resolves to (checkCustodyRemoteOf): a network URL must name garrytan/harness-evals on
 * github.com or git.capy.ai, over https or ssh; public main fetches check checkPublicRemoteOf (garrytan/g-harness-evals
 * or garrytan/harness-evals on the same hosts and schemes).
 *
 *   bun scripts/sealed/custody.ts --init <dir> --url <remote url> [--repo <public checkout>]   make an isolated clone
 *   bun scripts/sealed/custody.ts --validate <clone> [--base <commit>]                         check HEAD against base
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Encrypter } from 'age-encryption';
import { RunnerError } from '../../runner/errors.ts';
import { sha256 } from '../../runner/heldout/sealed.ts';
import { BACKUPS_FILE, heldoutSet, heldoutSets, isUnreadable, liveSharers, liveSharersAmong, manifestEntry, manifestSetName, parseManifest, SET_NAME, type ManifestEntry, type SealedCommitments } from '../seal-heldout.ts';

/** The repository whose custody branch holds the ciphertext; it must stay private (checkPrivate). */
export const CUSTODY_REPO = 'garrytan/harness-evals';
/** The public repository whose main branch holds preregistrations, ledgers and manifests after the public-first cutover. */
export const PUBLIC_REPO = 'garrytan/g-harness-evals';
/** Repositories accepted as a public checkout remote for main: public garrytan/g-harness-evals and legacy garrytan/harness-evals. */
export const PUBLIC_REPOS = [PUBLIC_REPO, CUSTODY_REPO] as const;
export type PublicRepo = (typeof PUBLIC_REPOS)[number];
/** Committed file on main naming the single authoritative repository for main (garrytan/harness-evals before cutover,
 *  garrytan/g-harness-evals at and after cutover). Missing defaults to CUSTODY_REPO for legacy checkouts and fixtures. */
export const MAIN_REPO_FILE = 'sealed/main-repo.txt';
export const CUSTODY_HOSTS = ['github.com', 'git.capy.ai'];
export const CUSTODY_BRANCH = 'custody';
export const CUSTODY_REF = 'refs/heads/custody';
export const ACCESS_LOG = 'access-log.jsonl';
export const ESCROW_FILE = 'escrow/identity.age';
/** Where custody commands keep their isolated clone when --custody is not given: outside every checkout, on this machine. */
export const DEFAULT_CUSTODY_CLONE = join(homedir(), '.capy', 'work', 'custody', 'harness-evals');
/** How long a custody command waits for another process's lock on the same clone (a large export push takes minutes). */
export const CUSTODY_LOCK_WAIT_MS = 10 * 60_000;
/** A real age identity: the bech32 charset, 58 characters after the prefix. */
export const IDENTITY_MARKER = /AGE-SECRET-KEY-1[QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L]{58}/;
const AGE_HEADER = 'age-encryption.org/v1\n';

export interface AccessEvent {
  schema_version: 1;
  event: 'sealed' | 'opened' | 'resumed' | 'exported' | 'released' | 'escrowed' | 'reencrypted' | 'compared';
  at: string;
  run_id: string;
  set: string;
  label?: 'confirmatory' | 'dev';
  candidate_sha256?: string;
  prereg_json?: string;
  prereg_sha256?: string;
  public_commit?: string;
  public_ref?: string;
  bundle_sha256?: string;
  opened_event_sha256?: string;
  results_bundle_sha256?: string;
  /** export.ts, for a raw results bundle too large for the custody branch: where the bundle is instead (resultsAsset). */
  storage?: 'release';
  repo?: string;
  release_tag?: string;
  asset_name?: string;
  size_bytes?: number;
  escrow_sha256?: string;
  /** rekey.ts ("reencrypted") and compare-backups.ts ("compared"): the backup read, and the file written (rekey) or the
   *  second backup read (compare). seal.ts --from-backup ("sealed"): the backup the set was sealed from, which no other
   *  set's "sealed" line may name. */
  source_sha256?: string;
  output_sha256?: string;
  /** rekey.ts: the age X25519 recipient the backup was re-encrypted to. */
  recipient?: string;
  /** rekey.ts and compare-backups.ts: the backups bound to the set with --declare-backup (sealed/backups.json records them for no set). */
  declared_sha256?: string[];
  custodian: string;
}

export const ACCESS_EVENTS = ['sealed', 'opened', 'resumed', 'exported', 'released', 'escrowed', 'reencrypted', 'compared'] as const;

const EVENT_FIELDS: Record<string, 'string' | 'hex' | 'hexlist' | 'label' | 'recipient' | 'count'> = {
  at: 'string', run_id: 'string', set: 'string', custodian: 'string', prereg_json: 'string', public_ref: 'string', label: 'label',
  storage: 'string', repo: 'string', release_tag: 'string', asset_name: 'string', size_bytes: 'count',
  candidate_sha256: 'hex', prereg_sha256: 'hex', bundle_sha256: 'hex', opened_event_sha256: 'hex', results_bundle_sha256: 'hex', escrow_sha256: 'hex', public_commit: 'string',
  source_sha256: 'hex', output_sha256: 'hex', recipient: 'recipient', declared_sha256: 'hexlist',
};

export { SET_NAME };

/** The fields of the two regeneration events (rekey.ts, compare-backups.ts); no other event carries the four new ones.
 *  declared_sha256 is optional: the backups the custodian bound to the set with --declare-backup because sealed/backups.json
 *  on main records them for no set. */
const REGENERATION_FIELDS: Record<string, string[]> = {
  reencrypted: ['schema_version', 'event', 'at', 'run_id', 'set', 'custodian', 'source_sha256', 'output_sha256', 'recipient', 'declared_sha256'],
  compared: ['schema_version', 'event', 'at', 'run_id', 'set', 'custodian', 'source_sha256', 'output_sha256', 'declared_sha256'],
};

/** Whether s is an age X25519 recipient: lowercase age1 plus 58 bech32 characters, accepted by the age library's own
 *  recipient parser (bech32 checksum, prefix "age", 32 bytes). Hybrid and tag recipients are refused. */
export function isX25519Recipient(s: unknown): s is string {
  if (typeof s !== 'string' || !/^age1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{58}$/.test(s)) return false;
  try { new Encrypter().addRecipient(s); return true; } catch { return false; }
}

const hexList = (v: unknown) => Array.isArray(v) && v.length > 0 && v.every((d) => typeof d === 'string' && /^[0-9a-f]{64}$/.test(d)) && new Set(v).size === v.length;

/** Schema problems of one access-log line. */
export function eventProblems(line: string): string[] {
  let e: Record<string, unknown>;
  try { e = JSON.parse(line); } catch { return ['not JSON']; }
  if (!e || typeof e !== 'object' || Array.isArray(e)) return ['not an object'];
  const problems: string[] = [];
  if (e.schema_version !== 1) problems.push('schema_version is not 1');
  if (!(ACCESS_EVENTS as readonly string[]).includes(e.event as string)) problems.push('unknown event');
  const regen = REGENERATION_FIELDS[e.event as string];
  if (regen) {
    for (const k of Object.keys(e)) if (EVENT_FIELDS[k] && !regen.includes(k)) problems.push(`${k} is not a field of a ${e.event as string} line`);
    for (const k of regen) if (['source_sha256', 'output_sha256', 'recipient'].includes(k) && e[k] === undefined) problems.push(`${k} missing`);
    if (e.run_id !== undefined && e.run_id !== '*') problems.push('run_id is not *');
    if (typeof e.set === 'string' && e.set && !SET_NAME.test(e.set)) problems.push('set is not a set name');
    const read = e.event === 'compared' ? [e.source_sha256, e.output_sha256] : [e.source_sha256];
    if (hexList(e.declared_sha256) && !(e.declared_sha256 as unknown[]).every((d) => read.includes(d))) problems.push('declared_sha256 names a digest that is not a backup this line read');
  } else for (const k of ['source_sha256', 'output_sha256', 'recipient', 'declared_sha256']) {
    if (k === 'source_sha256' && e.event === 'sealed') continue;
    if (k in e) problems.push(`${k} is only on ${k === 'source_sha256' ? 'sealed, ' : ''}reencrypted and compared lines`);
  }
  const stored = RELEASE_FIELDS.filter((k) => k in e);
  if (stored.length && e.event !== 'exported') problems.push(`${stored.join(', ')} only on exported lines`);
  else if (stored.length) { const a = resultsAssetOf(String(e.run_id), e); if (typeof a === 'string') problems.push(a); }
  for (const k of ['at', 'run_id', 'set', 'custodian']) if (typeof e[k] !== 'string' || !e[k]) problems.push(`${k} missing`);
  for (const [k, v] of Object.entries(e)) {
    if (k === 'schema_version' || k === 'event') continue;
    const kind = EVENT_FIELDS[k];
    if (!kind) { problems.push(`unknown field ${k}`); continue; }
    if (kind === 'hex' && !(typeof v === 'string' && /^[0-9a-f]{64}$/.test(v))) problems.push(`${k} is not a sha256`);
    if (kind === 'hexlist' && !hexList(v)) problems.push(`${k} is not a list of distinct sha256 digests`);
    if (kind === 'label' && v !== 'confirmatory' && v !== 'dev') problems.push(`${k} is not confirmatory or dev`);
    if (kind === 'recipient' && !isX25519Recipient(v)) problems.push(`${k} is not an age X25519 recipient`);
    if (kind === 'string' && (typeof v !== 'string' || v.length > 512)) problems.push(`${k} is not a short string`);
    if (kind === 'count' && !(Number.isSafeInteger(v) && (v as number) > 0)) problems.push(`${k} is not a positive integer`);
  }
  if (IDENTITY_MARKER.test(line)) problems.push('carries an age identity');
  return problems;
}

export function git(cwd: string, args: string[], env?: NodeJS.ProcessEnv): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024, env }).trim();
}

/** The environment of every custody network call: GIT_ALLOW_PROTOCOL allows no transport but https, ssh and local files
 *  and overrides every protocol.* setting in git config, so no remote helper (ext::, fd::, <name>::) runs, whatever URL or
 *  config a checkout supplies. The URL is checked first (checkCustodyRemoteOf). */
export const netEnv = (): NodeJS.ProcessEnv => ({ ...process.env, GIT_ALLOW_PROTOCOL: 'https:ssh:file' });

/**
 * What stands in the way of releasing or regenerating set, read from the synced custody clone and from main.
 *  - live: liveSharers over the public checkout and over main fetched fresh from the custody remote's one URL (checked by
 *    checkCustodyRemoteOf), the one the custody branch is pushed to, never through the checkout's own remote, which may be
 *    a fork. A custody remote with more than one fetch or push URL, or a rewrite in the checkout's git config that sends
 *    its URL elsewhere, is refused with HE-SEALED-013. main is fetched into a ref of this process, deleted afterwards (and
 *    refs/sealed/main or the ref of a process no longer running, left by an earlier run, is deleted first).
 *  - unknown: other sets whose <name>/bundle.tar.age is on the custody branch but whose manifest, on that main or in the
 *    checkout, does not commit to that bundle's sha256 (a missing, malformed or empty manifest, or one naming another
 *    bundle, counts as none). seal.ts pushes a bundle before the set's manifest can reach main, and every custody push is
 *    compare-and-push, so a caller deciding under the custody lock sees a successor either by its manifest or by its bundle.
 *  - main and backups: the manifests on that main by set (one that does not parse or validate as such, and counted as a
 *    live sharer), with the checkout's manifest of set added when main has none, and the text of sealed/backups.json on
 *    that main (null when it has none), which rekey.ts and compare-backups.ts bind a backup to its set by.
 * release.ts, rekey.ts and compare-backups.ts call it before decrypting and again in decide().
 */
export function liveSharersCurrent(
  set: string,
  repo: string,
  clone: string,
  remote = 'origin',
  opts?: { publicMainUrl?: string },
): { live: string[]; unknown: string[]; main: Map<string, ManifestEntry>; backups: string | null } {
  const urls = [...new Set(checkCustodyRemoteOf(clone, remote))];
  if (urls.length !== 1) throw new RunnerError('HE-SEALED-013', `the custody remote ${redactRemote(remote)} of ${clone} has more than one fetch or push URL, so main fetched from it might not be main of the repository the custody branch is pushed to; give the remote one URL. Refused, and nothing was pushed or written`);
  const custodyUrl = resolveLocalRemote(urls[0]!, clone);
  const custodyParsed = parseRepoRemote(custodyUrl, clone);
  if (git(repo, ['ls-remote', '--get-url', custodyUrl]) !== custodyUrl) throw new RunnerError('HE-SEALED-013', `the public checkout ${repo} rewrites the custody remote URL (a url.<base>.insteadOf rule in its git config), so main fetched there could come from another repository; remove the rule. Refused, and nothing was pushed or written`);
  const derivedPublic = publicUrlFromCustodyUrl(custodyUrl, clone);
  if (derivedPublic && git(repo, ['ls-remote', '--get-url', derivedPublic]) !== derivedPublic) {
    throw new RunnerError('HE-SEALED-013', `the public checkout ${repo} rewrites the public remote URL (a url.<base>.insteadOf rule in its git config), so main fetched there could come from another repository; remove the rule. Refused, and nothing was pushed or written`);
  }
  let explicitMain: string | null = null;
  let explicitOrigParsed: ParsedRepoRemote | null = null;
  let explicitParsed: ParsedRepoRemote | null = null;
  if (opts?.publicMainUrl !== undefined) {
    const base = isLocalDir(resolve(opts.publicMainUrl)) ? process.cwd() : repo;
    checkPublicRemote(opts.publicMainUrl, base);
    const origExplicit = parseRepoRemote(opts.publicMainUrl, base);
    const rawMain = resolveLocalRemote(opts.publicMainUrl, base);
    for (const u of remoteUrlsOf(clone, rawMain)) checkPublicRemote(u, clone);
    const baseline = git(clone, ['ls-remote', '--get-url', rawMain]);
    checkPublicRemote(baseline, clone);
    const baselineParsed = parseRepoRemote(baseline, clone);
    if (custodyParsed?.kind === 'network' && (origExplicit?.kind !== 'network' || baselineParsed?.kind !== 'network')) {
      throw new RunnerError('HE-SEALED-013', `--public-main-url must name a network repository when custody uses a network remote (local overrides are only for local test fixtures); nothing was pushed or written`);
    }
    if (git(repo, ['ls-remote', '--get-url', baseline]) !== baseline) throw new RunnerError('HE-SEALED-013', `the public checkout ${repo} rewrites the public remote URL (a url.<base>.insteadOf rule in its git config), so main fetched there could come from another repository; remove the rule. Refused, and nothing was pushed or written`);
    explicitMain = baseline;
    explicitOrigParsed = origExplicit;
    explicitParsed = baselineParsed;
  }
  for (const r of git(repo, ['for-each-ref', '--format=%(refname)', 'refs/sealed/']).split('\n').filter(Boolean)) {
    const pid = /^refs\/sealed\/main-(\d+)$/.exec(r)?.[1];
    if (r === 'refs/sealed/main' || (pid && !running(Number(pid)))) spawnSync('git', ['update-ref', '-d', r], { cwd: repo });
  }
  const ref = `refs/sealed/main-${process.pid}`;
  const main = new Map<string, ManifestEntry>();
  let backups: string | null = null;
  const fetchMainRef = (src: string, label: string) => {
    try {
      git(repo, ['fetch', '-q', '--no-tags', '--no-write-fetch-head', src, `+refs/heads/main:${ref}`], netEnv());
    } catch {
      throw new RunnerError('HE-SEALED-011', `could not fetch main from ${label} into ${repo} to check for a sealed set that shares set ${set}'s world slice or corpus; refused, and nothing was pushed or written`);
    }
  };
  const refMainRepo = () => readMainRepoAuthority(repo, ref);
  try {
    if (explicitMain !== null) {
      if (custodyParsed?.kind === 'network') {
        fetchMainRef(custodyUrl, 'the custody remote');
        const auth = refMainRepo();
        if (explicitOrigParsed?.kind !== 'network' || explicitOrigParsed.repo !== auth || explicitParsed?.kind !== 'network' || explicitParsed.repo !== auth) {
          const named = explicitOrigParsed?.kind === 'network' ? explicitOrigParsed.repo : explicitParsed?.kind === 'network' ? explicitParsed.repo : 'a non-network remote';
          throw new RunnerError('HE-SEALED-013', `--public-main-url names ${named}, but ${MAIN_REPO_FILE} on ${CUSTODY_REPO} designates ${auth} as the authoritative main repository; nothing was pushed or written`);
        }
        fetchMainRef(explicitMain, 'the public remote');
        const overrideAuth = refMainRepo();
        if (overrideAuth !== auth) {
          throw new RunnerError('HE-SEALED-013', `${MAIN_REPO_FILE} on ${CUSTODY_REPO} designates ${auth}, but --public-main-url main designates ${overrideAuth}; nothing was pushed or written`);
        }
      } else {
        fetchMainRef(explicitMain, 'the public remote');
        const auth = refMainRepo();
        if (explicitParsed?.kind === 'network' && explicitParsed.repo !== auth) {
          throw new RunnerError('HE-SEALED-013', `--public-main-url names ${explicitParsed.repo}, but ${MAIN_REPO_FILE} on its main designates ${auth} as the authoritative main repository; nothing was pushed or written`);
        }
      }
    } else {
      fetchMainRef(custodyUrl, 'the custody remote');
      const auth = refMainRepo();
      if (auth === PUBLIC_REPO && derivedPublic) {
        fetchMainRef(derivedPublic, 'the public remote');
        const publicAuth = refMainRepo();
        if (publicAuth !== PUBLIC_REPO) {
          throw new RunnerError('HE-SEALED-013', `${MAIN_REPO_FILE} on ${CUSTODY_REPO} designates ${PUBLIC_REPO}, but ${PUBLIC_REPO} main still designates ${publicAuth}; wait for the cutover sync to finish before running custody checks. Refused, and nothing was pushed or written`);
        }
      }
    }
    for (const p of git(repo, ['ls-tree', '-r', '--name-only', ref, '--', 'tasks']).split('\n')) {
      const name = manifestSetName(p);
      if (name) main.set(name, parseManifest(git(repo, ['show', `${ref}:${p}`])));
    }
    if (git(repo, ['ls-tree', '--name-only', ref, '--', BACKUPS_FILE])) backups = git(repo, ['show', `${ref}:${BACKUPS_FILE}`]);
  } finally {
    spawnSync('git', ['update-ref', '-d', ref], { cwd: repo });
  }
  const local = manifestEntry(heldoutSet(set, repo));
  if (!main.has(set) && local) main.set(set, local);
  const checkout = new Map(heldoutSets(repo).map((s) => [s.name, manifestEntry(s)]));
  const commits = (m: ManifestEntry | null | undefined) => (!m || isUnreadable(m) ? undefined : (m.sealed ?? (m as { released?: SealedCommitments }).released)?.bundle_sha256);
  const unknown = readdirSync(clone).filter((d) => d !== set && d !== '.git' && existsSync(join(clone, d, 'bundle.tar.age'))).filter((d) => {
    const bundle = sha256(readFileSync(join(clone, d, 'bundle.tar.age')));
    return commits(main.get(d)) !== bundle && commits(checkout.get(d)) !== bundle;
  }).sort();
  return { live: [...new Set([...liveSharers(set, repo), ...liveSharersAmong(set, main)])].sort(), unknown, main, backups };
}

/** Whether a path (or its nearest existing ancestor) is inside a git work tree. */
export function insideGitTree(path: string): boolean {
  let p = resolve(path);
  while (!existsSync(p)) p = dirname(p);
  const r = spawnSync('git', ['-C', p, 'rev-parse', '--is-inside-work-tree'], { encoding: 'utf8' });
  return r.status === 0 && r.stdout.trim() === 'true';
}

/** Top-level directories of the public tree; checkCustodyClone refuses a clone holding one, so no set or custody file uses them. */
export const PUBLIC_TREES = ['runner', 'tasks', 'docs'];

/** Refuse anything but an isolated custody clone: its own git directory, not the public checkout or inside it, no public
 *  tree in its work tree, and HEAD on the custody branch (or unborn). */
export function checkCustodyClone(clone: string, publicRepo?: string): void {
  const c = resolve(clone);
  if (!existsSync(join(c, '.git'))) throw new RunnerError('HE-SEALED-011', `--custody ${c} is not a git clone (make one with bun scripts/sealed/custody.ts --init <dir> --url <remote>)`);
  const top = realpathSync(git(c, ['rev-parse', '--show-toplevel']));
  if (top !== realpathSync(c)) throw new RunnerError('HE-SEALED-011', `--custody ${c} is inside the work tree ${top}; the custody clone is its own repository`);
  if (publicRepo) {
    const pub = realpathSync(git(resolve(publicRepo), ['rev-parse', '--show-toplevel']));
    const common = (d: string) => realpathSync(resolve(d, git(d, ['rev-parse', '--git-common-dir'])));
    if (pub === top || common(pub) === common(top) || !relative(pub, top).startsWith('..')) throw new RunnerError('HE-SEALED-011', `--custody ${c} is the public checkout or shares its repository; custody uses an isolated clone`);
  }
  for (const d of PUBLIC_TREES) if (existsSync(join(c, d))) throw new RunnerError('HE-SEALED-011', `--custody ${c} holds ${d}/, a public tree; the custody clone checks out refs/heads/custody only`);
  const head = spawnSync('git', ['symbolic-ref', '-q', 'HEAD'], { cwd: c, encoding: 'utf8' }).stdout.trim();
  if (head !== CUSTODY_REF) throw new RunnerError('HE-SEALED-011', `--custody ${c} has HEAD at ${head || 'a detached commit'}, not ${CUSTODY_REF}`);
}

/** Make an isolated custody clone at dir from url: the custody branch when the remote has it, else an unborn orphan. */
export function initCustodyClone(dir: string, url: string, publicRepo?: string, remote = 'origin'): void {
  const d = resolve(dir);
  if (existsSync(d)) throw new RunnerError('HE-SEALED-011', `${d} exists; a custody clone is made in a new directory`);
  if (insideGitTree(d)) throw new RunnerError('HE-SEALED-011', `${d} is inside a git work tree; the custody clone is its own repository`);
  checkCustodyRemote(url);
  mkdirSync(dirname(d), { recursive: true, mode: 0o700 });
  try {
    mkdirSync(d, { mode: 0o700 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw new RunnerError('HE-SEALED-011', `${d} exists; a custody clone is made in a new directory`);
    throw e;
  }
  try {
    git(d, ['init', '-q']);
    git(d, ['remote', 'add', remote, url]);
    const origParsed = parseRepoRemote(url, process.cwd());
    const existing = checkCustodyRemoteOf(d, remote);
    if (origParsed?.kind === 'network') {
      const expanded = git(d, ['ls-remote', '--get-url', url]);
      checkCustodyRemote(expanded, d);
      const wantParsed = parseRepoRemote(expanded, d);
      const allNet = wantParsed?.kind === 'network' && wantParsed.repo === CUSTODY_REPO && existing.every((u) => {
        const p = parseRepoRemote(u, d);
        return p?.kind === 'network' && p.repo === CUSTODY_REPO;
      });
      if (!allNet) {
        throw new RunnerError('HE-SEALED-013', `custody URL ${redactRemote(url)} was rewritten to a local destination in ${d} (${redactRemote(remote)}); a network custody URL must stay on ${CUSTODY_REPO}. Nothing was read or written`);
      }
    }
    git(d, ['symbolic-ref', 'HEAD', CUSTODY_REF]);
    syncCustody(d, remote);
    checkCustodyClone(d, publicRepo);
  } catch (e) {
    rmSync(d, { recursive: true, force: true });
    throw e;
  }
}

/** The custody clone a command uses: dir (default DEFAULT_CUSTODY_CLONE), made from custodyUrl or derived from the
 *  public checkout's remote URL (mapping garrytan/g-harness-evals to private garrytan/harness-evals) when it does not
 *  exist yet, and checked isolated and custody-only either way. */
export function custodyClone(o: { dir?: string; repo: string; remote?: string; custodyUrl?: string; custodyRemote?: string }): string {
  const d = resolve(o.dir ?? DEFAULT_CUSTODY_CLONE);
  const repo = resolve(o.repo), remote = o.remote ?? 'origin', cRemote = o.custodyRemote ?? 'origin';
  const explicit = o.custodyUrl !== undefined
    ? (() => {
        const base = isLocalDir(resolve(o.custodyUrl)) ? process.cwd() : repo;
        checkCustodyRemote(o.custodyUrl, base);
        return { url: resolveLocalRemote(o.custodyUrl, base), orig: parseRepoRemote(o.custodyUrl, base)! };
      })()
    : undefined;
  const created = !existsSync(d);
  if (created) {
    if (explicit !== undefined) {
      initCustodyClone(d, explicit.url, o.repo, cRemote);
    } else {
      checkPublicRemoteOf(repo, remote);
      const named = git(repo, ['remote']).split('\n').includes(remote);
      const rawUrl = named ? git(repo, ['remote', 'get-url', remote]) : remote;
      const derived = custodyUrlFromPublicUrl(rawUrl, repo);
      initCustodyClone(d, resolveLocalRemote(derived, repo), o.repo, cRemote);
    }
  }
  try {
    checkCustodyClone(d, o.repo);
    const existing = checkCustodyRemoteOf(d, cRemote);
    if (explicit !== undefined) {
      for (const u of remoteUrlsOf(d, explicit.url)) checkCustodyRemote(u, d);
      const wantExpanded = git(d, ['ls-remote', '--get-url', explicit.url]);
      checkCustodyRemote(wantExpanded, d);
      if (explicit.orig.kind === 'network') {
        const wantParsed = parseRepoRemote(wantExpanded, d);
        const allNet = wantParsed?.kind === 'network' && wantParsed.repo === CUSTODY_REPO && existing.every((u) => {
          const p = parseRepoRemote(u, d);
          return p?.kind === 'network' && p.repo === CUSTODY_REPO;
        });
        if (!allNet) {
          throw new RunnerError('HE-SEALED-013', `--custody-url ${redactRemote(o.custodyUrl!)} was rewritten to a local destination in ${d} (${redactRemote(cRemote)}); a network custody URL must stay on ${CUSTODY_REPO}. Nothing was read or written`);
        }
      }
      const want = canonicalRemote(wantExpanded, d);
      const got = [...new Set(existing.map((u) => canonicalRemote(u, d)))];
      if (got.length !== 1 || got[0] !== want) {
        throw new RunnerError('HE-SEALED-013', `--custody ${d} (${redactRemote(cRemote)}) points to ${redactRemote(existing[0] ?? '')}, not --custody-url ${redactRemote(o.custodyUrl!)}; nothing was read or written`);
      }
    }
  } catch (e) {
    if (created) rmSync(d, { recursive: true, force: true });
    throw e;
  }
  return d;
}

type ParsedRepoRemote =
  | { kind: 'local' }
  | { kind: 'network'; host: string; repo: string; prefix: string; suffix: string };

const isLocalDir = (p: string) => { try { return statSync(p).isDirectory(); } catch { return false; } };

/** Redact userinfo, query strings and fragments from a remote URL before printing or logging it. */
export function redactRemote(url: string): string {
  const hasQf = /[?#]/.test(url);
  const base = url
    .replace(/[?#][\s\S]*$/, '')
    .replace(/:\/\/[^/]*@/, '://')
    .replace(/^[^/]*@/, '');
  return hasQf ? `${base} (query/fragment redacted)` : base;
}

/** Redact the value half of an unknown --flag=<value> argument (or any raw URL) before printing it to stderr. */
export function safeFlagName(arg: string): string {
  if (arg.startsWith('--') && arg.includes('=')) return `${arg.slice(0, arg.indexOf('='))}=<redacted>`;
  return redactRemote(arg);
}

function parseRepoRemote(url: string, cwd = process.cwd()): ParsedRepoRemote | null {
  if (/^file:\/\//i.test(url) || (url && !/^[a-z][a-z0-9+.-]*:\/\//i.test(url) && !/^[^/]*:/.test(url) && isLocalDir(resolve(cwd, url)))) return { kind: 'local' };
  if (/[\s?#\\]/.test(url)) return null;
  const m = /^((?:https|ssh):\/\/(?:[^/@]*@)?([^/:@]+)(?::\d*)?\/)([^/]+\/[^/]+?)((?:\.git)?\/?)$/.exec(url)
    ?? /^((?:[^/@:]+@)?([^/:@]+):\/?)([^/]+\/[^/]+?)((?:\.git)?\/?)$/.exec(url);
  if (!m || !CUSTODY_HOSTS.includes(m[2]!.toLowerCase())) return null;
  return { kind: 'network', prefix: m[1]!, host: m[2]!.toLowerCase(), repo: m[3]!, suffix: m[4]! };
}

function resolveLocalRemote(url: string, cwd: string): string {
  return /^file:\/\//i.test(url) || /^[a-z][a-z0-9+.-]*:\/\//i.test(url) || /^[^/]*:/.test(url) ? url : resolve(cwd, url);
}

function canonicalRemote(url: string, cwd: string): string {
  const parsed = parseRepoRemote(url, cwd);
  if (parsed?.kind === 'local') {
    let fsPath: string;
    if (/^file:\/\//i.test(url)) {
      try { fsPath = fileURLToPath(url); } catch { return url; }
    } else {
      fsPath = resolve(cwd, url);
    }
    try { return `local:${realpathSync(fsPath)}`; } catch { return `local:${resolve(fsPath)}`; }
  }
  if (parsed?.kind === 'network') return `network:${parsed.host}/${parsed.repo}`;
  return url;
}

function remoteUrlsOf(dir: string, remote: string): string[] {
  const named = git(dir, ['remote']).split('\n').includes(remote);
  const rules = (spawnSync('git', ['config', '--get-regexp', '^url\\..*\\.(pushinsteadof|insteadof)$'], { cwd: dir, encoding: 'utf8' }).stdout ?? '').split('\n').filter(Boolean);
  return named
    ? [...git(dir, ['remote', 'get-url', '--all', remote]).split('\n'), ...git(dir, ['remote', 'get-url', '--push', '--all', remote]).split('\n')]
    : [remote, ...rules.flatMap((l) => { const [key, prefix = ''] = l.split(' '); return prefix && remote.startsWith(prefix) ? [key!.slice(4, key!.lastIndexOf('.')) + remote.slice(prefix.length)] : []; })];
}

/** checkPrivate asks about CUSTODY_REPO, so a network URL a custody command fetches from or pushes to must name that
 *  repository as its whole owner/name path on an allowed host (CUSTODY_HOSTS: github.com, or git.capy.ai, the git proxy
 *  for it; any port), over https:// or ssh:// (git's scp form is ssh). Any other scheme is refused: http:// and git://
 *  do not authenticate the server, and any other name hands the transfer to a remote helper program. A network URL
 *  holding whitespace, ?, # or a backslash is refused, since git may read its host differently. Local means only a file:// URL, or a path with no scheme and no host: prefix (git's scp form is a colon
 *  before the first slash) that is an existing directory, resolved from cwd (a bare repository on this machine, as the
 *  tests use); it publishes nothing. Everything else, the scp form without a user included, is network. */
export function checkCustodyRemote(url: string, cwd = process.cwd()): string {
  const parsed = parseRepoRemote(url, cwd);
  if (!parsed || (parsed.kind === 'network' && parsed.repo !== CUSTODY_REPO)) {
    throw new RunnerError('HE-SEALED-013', `the custody remote URL ${redactRemote(url)} is not ${CUSTODY_REPO} on ${CUSTODY_HOSTS.join(' or ')} over https or ssh, the repository whose visibility is checked; custody material goes nowhere else. Nothing was read or written`);
  }
  return url;
}

/** Check every URL a fetch or push through remote reaches from the clone. A remote configured in the clone gives all its
 *  fetch and push URLs (git remote get-url --all and --push --all, which expand insteadOf and pushInsteadOf); any other
 *  value is itself the URL or path git uses, plus whatever an insteadOf or pushInsteadOf rule rewrites it to. */
export function checkCustodyRemoteOf(clone: string, remote: string): string[] {
  const urls = remoteUrlsOf(clone, remote);
  for (const u of urls) checkCustodyRemote(u, clone);
  return urls;
}

/** Check a public checkout remote URL used to read main or derive the private custody repository URL: local, or
 *  garrytan/g-harness-evals or garrytan/harness-evals on CUSTODY_HOSTS over https or ssh. Custody writes never use it. */
export function checkPublicRemote(url: string, cwd = process.cwd()): string {
  const parsed = parseRepoRemote(url, cwd);
  if (!parsed || (parsed.kind === 'network' && !(PUBLIC_REPOS as readonly string[]).includes(parsed.repo))) {
    throw new RunnerError('HE-SEALED-013', `the public checkout remote URL ${redactRemote(url)} is not ${PUBLIC_REPOS.join(' or ')} on ${CUSTODY_HOSTS.join(' or ')} over https or ssh. Nothing was read or written`);
  }
  return url;
}

/** Check every URL a fetch through remote reaches from the public checkout (fetch and push URLs, plus insteadOf/pushInsteadOf). */
export function checkPublicRemoteOf(repo: string, remote: string): string[] {
  const urls = remoteUrlsOf(repo, remote);
  for (const u of urls) checkPublicRemote(u, repo);
  return urls;
}

/** Map a validated public checkout remote URL to the private custody repository URL on the same host and scheme.
 *  Local directories and garrytan/harness-evals URLs stay unchanged; garrytan/g-harness-evals rewrites to garrytan/harness-evals. */
export function custodyUrlFromPublicUrl(url: string, cwd = process.cwd()): string {
  checkPublicRemote(url, cwd);
  const parsed = parseRepoRemote(url, cwd)!;
  if (parsed.kind === 'local' || parsed.repo === CUSTODY_REPO) return url;
  return checkCustodyRemote(`${parsed.prefix}${CUSTODY_REPO}${parsed.suffix}`, cwd);
}

/** Parse sealed/main-repo.txt (null when absent on legacy checkouts, defaulting to CUSTODY_REPO). Any unrecognized value fails closed. */
export function parseMainRepoAuthority(text: string | null): PublicRepo {
  if (text === null) return CUSTODY_REPO;
  const v = text.trim();
  if ((PUBLIC_REPOS as readonly string[]).includes(v)) return v as PublicRepo;
  throw new RunnerError('HE-SEALED-013', `${MAIN_REPO_FILE} holds ${JSON.stringify(v.slice(0, 64))}, not ${PUBLIC_REPOS.join(' or ')}; refusing to guess the authoritative main repository. Nothing was read or written`);
}

/** Read committed sealed/main-repo.txt at rev (default HEAD) in repo (defaults to CUSTODY_REPO when absent; ignores untracked files). */
export function readMainRepoAuthority(repo: string, rev = 'HEAD'): PublicRepo {
  const cwd = resolve(repo);
  const tracked = git(cwd, ['ls-tree', '--name-only', rev, '--', MAIN_REPO_FILE]);
  return parseMainRepoAuthority(tracked ? git(cwd, ['show', `${rev}:${MAIN_REPO_FILE}`]) : null);
}

/** Verify that every network fetch URL of remote in repo names the authoritative main repository (expected). Local test repos pass. */
export function checkMainRepoRemoteOf(repo: string, remote: string, expected: PublicRepo): string[] {
  const named = git(repo, ['remote']).split('\n').includes(remote);
  const rules = (spawnSync('git', ['config', '--get-regexp', '^url\\..*\\.insteadof$'], { cwd: repo, encoding: 'utf8' }).stdout ?? '').split('\n').filter(Boolean);
  const fetchUrls = named
    ? git(repo, ['remote', 'get-url', '--all', remote]).split('\n').filter(Boolean)
    : [remote, ...rules.flatMap((l) => { const [key, prefix = ''] = l.split(' '); return prefix && remote.startsWith(prefix) ? [key!.slice(4, key!.lastIndexOf('.')) + remote.slice(prefix.length)] : []; })];
  for (const u of fetchUrls) {
    checkPublicRemote(u, repo);
    const parsed = parseRepoRemote(u, repo);
    if (parsed?.kind === 'network' && parsed.repo !== expected) {
      throw new RunnerError('HE-SEALED-013', `the public checkout remote URL ${redactRemote(u)} fetches ${parsed.repo}, but ${MAIN_REPO_FILE} on main designates ${expected} as the authoritative main repository; nothing was read or written`);
    }
  }
  return fetchUrls;
}

/** Map a validated network custody repository URL to the public repository URL on the same host and scheme, or null when local. */
export function publicUrlFromCustodyUrl(url: string, cwd = process.cwd()): string | null {
  const parsed = parseRepoRemote(url, cwd);
  if (parsed?.kind !== 'network' || parsed.repo !== CUSTODY_REPO) return null;
  return `${parsed.prefix}${PUBLIC_REPO}${parsed.suffix}`;
}

const heldLocks = new Set<string>();
const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const ageMs = (p: string) => { try { return Date.now() - statSync(p).mtimeMs; } catch { return 0; } };
const lockOwner = (lock: string) => { try { const n = Number.parseInt(readFileSync(join(lock, 'pid'), 'utf8'), 10); return Number.isInteger(n) && n > 0 ? n : null; } catch { return null; } };
const running = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };

/**
 * Run fn holding the clone's custody lock: a directory custody.lock in the clone's git directory holding the owner's pid,
 * made atomically with it (a temporary directory with the pid file, renamed to custody.lock only when no lock exists; a
 * rename onto a lock that appeared meanwhile fails, so the lock is held). Another process waits up to waitMs, polling, and takes over a lock whose pid no longer runs
 * (or that has had no pid for 30 s) under a second mkdir guard that rechecks the owner and the staleness, so two waiters
 * never both remove it. Reentrant within one process; released when fn returns or throws.
 */
export function withCustodyLock<T>(clone: string, fn: () => T, waitMs = CUSTODY_LOCK_WAIT_MS): T {
  const lock = join(git(clone, ['rev-parse', '--absolute-git-dir']), 'custody.lock');
  if (heldLocks.has(lock)) return fn();
  const deadline = Date.now() + waitMs;
  for (;;) {
    if (!existsSync(lock)) {
      const fresh = `${lock}.${process.pid}.new`;
      rmSync(fresh, { recursive: true, force: true });
      mkdirSync(fresh);
      writeFileSync(join(fresh, 'pid'), `${process.pid}\n`);
      try { renameSync(fresh, lock); break; } catch (e) { rmSync(fresh, { recursive: true, force: true }); if (!['EEXIST', 'ENOTEMPTY'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e; }
    }
    const owner = lockOwner(lock);
    const stale = (o: number | null) => (o === null ? ageMs(lock) > 30_000 : !running(o));
    if (stale(owner)) {
      const guard = `${lock}.takeover`;
      try { mkdirSync(guard); } catch { if (ageMs(guard) > 30_000) rmSync(guard, { recursive: true, force: true }); continue; }
      try { if (lockOwner(lock) === owner && stale(owner)) rmSync(lock, { recursive: true, force: true }); } finally { rmSync(guard, { recursive: true, force: true }); }
      continue;
    }
    if (Date.now() > deadline) throw new RunnerError('HE-SEALED-011', `the custody clone ${clone} is locked by process ${owner ?? '(no pid yet)'} (${lock}) and stayed locked for ${Math.round(waitMs / 1000)} s; another custody command is using this clone. Nothing was read or written; if no custody command is running, remove ${lock}`);
    pause(200);
  }
  heldLocks.add(lock);
  try {
    return fn();
  } finally {
    heldLocks.delete(lock);
    rmSync(lock, { recursive: true, force: true });
  }
}

/**
 * Refuse unless the custody repository is private: the custody branch's ciphertext and escrow are only as hidden as the
 * repository. Asks gh api repos/<repo> for .private; anything but "true" (false, an error, no gh, no answer) refuses.
 */
export function checkPrivate(repo = CUSTODY_REPO, gh = 'gh', env = ghEnv(gh)): void {
  const r = spawnSync(gh, ['api', `repos/${repo}`, '-q', '.private'], { encoding: 'utf8', timeout: 20_000, env });
  const answer = r.status === 0 ? (r.stdout ?? '').trim() : '';
  if (answer === 'true') return;
  if (answer === 'false') throw new RunnerError('HE-SEALED-013', `${repo} is not private; its custody branch would publish the sealed ciphertext and the escrow. Nothing was read or written. Before any visibility change, move or delete the custody branch and every sealed-raw-* release, and re-key (docs/sealed-custody.md, "If the repository is to become public")`);
  throw new RunnerError('HE-SEALED-013', `could not read the visibility of ${repo} (gh api repos/${repo} -q .private ${r.error ? 'did not run' : `exited ${r.status}`}${answer ? ` and answered ${JSON.stringify(answer.slice(0, 40))}` : ''}); an unknown visibility counts as public, so nothing was read or written`);
}

/** GitHub refuses a pushed file over 100 MiB, so an encrypted raw results bundle over this goes to a release asset. */
export const MAX_INLINE_RESULTS_BYTES = 95 * 1024 * 1024;
/** A bundle over this is refused (split bundles are not supported). GitHub keeps release assets up to 2 GiB, but export.ts
 *  and release.ts hold the whole tar, gzip and age stream in memory (about 8.5 times the bundle at peak, measured on a
 *  100 MiB bundle), so 1 GiB keeps a release under 16 GiB of RAM. */
export const MAX_RESULTS_ASSET_BYTES = 1024 ** 3;
const RELEASE_FIELDS = ['storage', 'repo', 'release_tag', 'asset_name', 'size_bytes'] as const;

/** Where export.ts puts a raw results bundle over MAX_INLINE_RESULTS_BYTES: an asset of a release on the private custody
 *  repository, one release per run, one asset per bundle digest, so an export retried after a crash adds an asset to the
 *  run's release and never replaces one. The exported line and export.json's sealed_results record these fields. */
export interface ResultsAsset { storage: 'release'; repo: string; release_tag: string; asset_name: string; size_bytes: number }
const safeRunId = (runId: string) => /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(runId) && !runId.includes('..') && !runId.endsWith('.') && !runId.endsWith('.lock');
export const resultsAsset = (runId: string, bundleSha: string, size: number): ResultsAsset => {
  if (!safeRunId(runId)) throw new RunnerError('HE-SEALED-007', `run id ${JSON.stringify(runId.slice(0, 80))} is not 1 to 100 letters, digits, dots, dashes and underscores starting with a letter or digit, without ".." and not ending in "." or ".lock", so it cannot name a release asset; nothing was uploaded or pushed`);
  return { storage: 'release', repo: CUSTODY_REPO, release_tag: `sealed-raw-${runId}`, asset_name: `${runId}-${bundleSha.slice(0, 12)}.tar.age`, size_bytes: size };
};
/** The release asset a record (an exported line or export.json's sealed_results) names, null for a bundle on the custody
 *  branch, or a problem when its fields are not exactly the asset resultsAsset names for its run and digest. */
export function resultsAssetOf(runId: string, r: Record<string, unknown>): ResultsAsset | null | string {
  if (!RELEASE_FIELDS.some((k) => k in r)) return null;
  const sha = r.results_bundle_sha256, size = r.size_bytes;
  const want = safeRunId(runId) && typeof sha === 'string' && /^[0-9a-f]{64}$/.test(sha) && Number.isSafeInteger(size) && (size as number) > 0 ? resultsAsset(runId, sha, size as number) : null;
  return want && RELEASE_FIELDS.every((k) => r[k] === want[k]) ? want : `its release fields are not ${CUSTODY_REPO} release sealed-raw-${runId} with asset ${runId}-<first 12 of results_bundle_sha256>.tar.age and a positive size_bytes`;
}
const where = (a: ResultsAsset) => `${a.repo} release ${a.release_tag} asset ${a.asset_name}`;

/** The environment gh runs in for a visibility check or a release call, with GH_HOST pinned to a host of CUSTODY_HOSTS:
 *  GH_HOST when it names one, else the first of them with an active, working gh login, else github.com when gh names no
 *  working login (an old gh, a timeout, an unreadable answer). When gh's only working logins are on other hosts it is
 *  refused, so a check or a bundle never reaches a same-named repository on another GitHub host. gh's update notice and
 *  prompts are off. */
function ghEnv(gh: string): NodeJS.ProcessEnv {
  const set = process.env.GH_HOST?.toLowerCase();
  if (set && !CUSTODY_HOSTS.includes(set)) throw new RunnerError('HE-SEALED-013', `GH_HOST is ${set}, not ${CUSTODY_HOSTS.join(' or ')}; custody visibility and the sealed raw results release are read on ${CUSTODY_REPO} there only. Nothing was read or written`);
  const quiet = { ...process.env, GH_NO_UPDATE_NOTIFIER: '1', GH_PROMPT_DISABLED: '1' };
  if (set) return { ...quiet, GH_HOST: set };
  const r = spawnSync(gh, ['auth', 'status', '--json', 'hosts'], { encoding: 'utf8', timeout: 20_000, env: quiet });
  let working: string[] = [];
  try {
    const hosts = (JSON.parse(r.stdout ?? '') as { hosts?: Record<string, Array<{ state?: string; active?: boolean }>> }).hosts ?? {};
    working = Object.entries(hosts).filter(([, accounts]) => Array.isArray(accounts) && accounts.some((a) => a.active && a.state === 'success')).map(([h]) => h.toLowerCase());
  } catch { working = []; }
  const host = CUSTODY_HOSTS.find((h) => working.includes(h));
  if (host) return { ...quiet, GH_HOST: host };
  if (working.length) throw new RunnerError('HE-SEALED-013', `gh is logged in to ${working.join(', ')}, none of them ${CUSTODY_HOSTS.join(' or ')}, so ${CUSTODY_REPO} would be read on another host. Nothing was read or written`);
  return { ...quiet, GH_HOST: 'github.com' };
}

function ghRun(gh: string, args: string[], env: NodeJS.ProcessEnv, cwd?: string) {
  const r = spawnSync(gh, args, { encoding: 'utf8', timeout: 30 * 60_000, maxBuffer: 64 * 1024 * 1024, env, cwd });
  return { ok: r.status === 0, out: r.stdout ?? '', missing: /release not found/i.test(r.stderr ?? ''), err: `${r.error ? 'did not run' : `exited ${r.status}`}: ${(r.stderr ?? '').trim().split('\n').pop() ?? ''}`.slice(0, 300) };
}

/** The asset as GitHub lists it on its release, null when the release or the asset is missing; throws when gh cannot say. */
function viewAsset(a: ResultsAsset, gh: string, env: NodeJS.ProcessEnv): { size: number; digest: string | null } | null {
  const r = ghRun(gh, ['release', 'view', a.release_tag, '-R', a.repo, '--json', 'assets'], env);
  if (!r.ok) { if (r.missing) return null; throw new Error(`gh release view ${a.release_tag} ${r.err}`); }
  const found = (JSON.parse(r.out) as { assets?: Array<{ name?: string; size?: number; digest?: string | null }> }).assets?.find((x) => x.name === a.asset_name);
  return found ? { size: Number(found.size), digest: typeof found.digest === 'string' ? found.digest : null } : null;
}

/** Download the asset into a fresh private temporary directory and return its bytes once its size and sha256 are the ones
 *  given; a problem otherwise. checkPrivate runs first. */
export function fetchResultsAsset(a: ResultsAsset, bundleSha: string, gh = 'gh'): { bytes: Buffer } | { problem: string } {
  const env = ghEnv(gh);
  checkPrivate(a.repo, gh, env);
  const dir = mkdtempSync(join(tmpdir(), 'sealed-raw-'));
  try {
    const file = join(dir, 'bundle.tar.age');
    const r = ghRun(gh, ['release', 'download', a.release_tag, '-R', a.repo, '-p', a.asset_name, '-O', file, '--clobber'], env);
    if (!r.ok || !existsSync(file)) return { problem: `${where(a)} could not be downloaded (gh release download ${r.err})` };
    const bytes = readFileSync(file);
    if (bytes.length !== a.size_bytes || sha256(bytes) !== bundleSha) return { problem: `${where(a)} is ${bytes.length} bytes with sha256 ${sha256(bytes).slice(0, 12)}, not the recorded ${a.size_bytes} bytes with ${bundleSha.slice(0, 12)}` };
    return { bytes };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** Null when the asset is on its release with the recorded size and sha256 (GitHub's digest, or the downloaded bytes when
 *  GitHub lists none), a problem otherwise. checkPrivate runs first. */
export function verifyResultsAsset(a: ResultsAsset, bundleSha: string, gh = 'gh'): string | null {
  const env = ghEnv(gh);
  checkPrivate(a.repo, gh, env);
  let seen: ReturnType<typeof viewAsset>;
  try { seen = viewAsset(a, gh, env); } catch (e) { return `${where(a)} could not be read (${(e as Error).message})`; }
  if (!seen) return `${where(a)} does not exist`;
  if (seen.size !== a.size_bytes) return `${where(a)} is ${seen.size} bytes, not the recorded ${a.size_bytes}`;
  if (seen.digest) return seen.digest === `sha256:${bundleSha}` ? null : `${where(a)} has GitHub digest ${seen.digest.slice(0, 19)}, not sha256:${bundleSha.slice(0, 12)}`;
  const got = fetchResultsAsset(a, bundleSha, gh);
  return 'problem' in got ? got.problem : null;
}

/** Put the bundle on the asset's release (made, not marked latest, when missing) unless that asset already holds these
 *  exact bytes, then verify it; an asset of that name with other bytes is never replaced. The bytes pass through a 0600
 *  file in dir, removed after. Returns a problem, or null once the asset verifies. checkPrivate runs first. */
export function uploadResultsAsset(a: ResultsAsset, bytes: Uint8Array, bundleSha: string, dir: string, gh = 'gh'): string | null {
  const env = ghEnv(gh);
  checkPrivate(a.repo, gh, env);
  let seen: ReturnType<typeof viewAsset>;
  try { seen = viewAsset(a, gh, env); } catch (e) { return `${where(a)} could not be read (${(e as Error).message})`; }
  if (seen) { const p = verifyResultsAsset(a, bundleSha, gh); return p && `${where(a)} already exists with other bytes and is never replaced (${p})`; }
  const made = ghRun(gh, ['release', 'view', a.release_tag, '-R', a.repo, '--json', 'tagName'], env);
  if (!made.ok) {
    if (!made.missing) return `${where(a)}: gh release view ${made.err}`;
    const c = ghRun(gh, ['release', 'create', a.release_tag, '-R', a.repo, '--target', 'main', '--latest=false', '--title', `sealed raw results ${a.release_tag.slice('sealed-raw-'.length)}`, '--notes', 'Encrypted (age) raw results of a sealed run, custody only (docs/sealed-custody.md); the exported line on refs/heads/custody pins each asset by sha256. Never make this repository or release public.'], env);
    if (!c.ok) return `${where(a)}: gh release create ${c.err}`;
  }
  const file = join(dir, a.asset_name);
  try {
    writeFileSync(file, bytes, { mode: 0o600 });
    const u = ghRun(gh, ['release', 'upload', a.release_tag, '-R', a.repo, a.asset_name], env, dir);
    if (!u.ok) return `${where(a)}: gh release upload ${u.err}`;
  } catch (e) { return `${where(a)}: the bundle could not be staged for upload (${(e as Error).message})`; } finally { rmSync(file, { force: true }); }
  return verifyResultsAsset(a, bundleSha, gh);
}

/** Fetch the custody ref and reset the clone to it, holding the clone's lock and after checking every URL of remote.
 *  Returns the remote commit, or null when the remote has no custody branch yet (the clone is then an unborn orphan with
 *  an empty tree). */
export function syncCustody(clone: string, remote: string): string | null {
  return withCustodyLock(clone, () => {
    checkCustodyRemoteOf(clone, remote);
    const ls = spawnSync('git', ['ls-remote', '--exit-code', remote, CUSTODY_REF], { cwd: clone, encoding: 'utf8', env: netEnv() });
    if (ls.status === 2) {
      if (spawnSync('git', ['rev-parse', '-q', '--verify', 'HEAD'], { cwd: clone }).status === 0) throw new RunnerError('HE-SEALED-011', `${redactRemote(remote)} has no ${CUSTODY_REF} but the clone ${clone} has commits on it; refusing to create the branch from a stale clone`);
      return null;
    }
    if (ls.status !== 0) throw new RunnerError('HE-SEALED-011', `could not read ${CUSTODY_REF} from ${redactRemote(remote)} (git ls-remote exit ${ls.status})`);
    git(clone, ['fetch', '-q', remote, `+${CUSTODY_REF}:refs/remotes/${remote}/${CUSTODY_BRANCH}`], netEnv());
    git(clone, ['checkout', '-q', '-B', CUSTODY_BRANCH, `refs/remotes/${remote}/${CUSTODY_BRANCH}`]);
    git(clone, ['reset', '-q', '--hard', `refs/remotes/${remote}/${CUSTODY_BRANCH}`]);
    git(clone, ['clean', '-q', '-fdx']);
    return git(clone, ['rev-parse', 'HEAD']);
  });
}

/** What a custody commit may change against its base: access-log.jsonl appended with schema-valid lines; new
 *  <set>/bundle.tar.age and <set>/results/<run_id>.tar.age that are age ciphertext to an X25519 recipient; a new
 *  or replaced escrow/identity.age that is age scrypt ciphertext; README.md as text. Nothing deleted, renamed or re-moded, nothing
 *  else, nothing under a top-level runner/, tasks/ or docs/, and no age identity anywhere. */
export function validateCustodyChange(clone: string, base: string | null, head = 'HEAD'): string[] {
  const problems: string[] = [];
  const blob = (rev: string, p: string) => execFileSync('git', ['cat-file', 'blob', `${rev}:${p}`], { cwd: clone, maxBuffer: 1024 * 1024 * 1024 });
  const changes = base
    ? git(clone, ['diff', '--no-renames', '--name-status', base, head]).split('\n').filter(Boolean).map((l) => { const [s, ...p] = l.split('\t'); return { status: s!, path: p.join('\t') }; })
    : git(clone, ['ls-tree', '-r', '--name-only', head]).split('\n').filter(Boolean).map((p) => ({ status: 'A', path: p }));
  const modes = git(clone, ['ls-tree', '-r', head]).split('\n').filter(Boolean).map((l) => l.split(/\s+/));
  for (const [mode, type, , path] of modes) if (mode !== '100644' || type !== 'blob') problems.push(`${path}: mode ${mode} ${type}; custody holds regular files only`);
  const name = /^[A-Za-z0-9._-]{1,64}$/;
  for (const { status, path } of changes) {
    const parts = path.split('/');
    const data = status === 'D' ? null : blob(head, path);
    if (data && IDENTITY_MARKER.test(data.toString('latin1'))) problems.push(`${path}: holds an age identity`);
    if (path === ACCESS_LOG) {
      if (status !== 'A' && status !== 'M') { problems.push(`${path}: ${status} is not an append`); continue; }
      const before = status === 'M' ? blob(base!, path).toString('utf8') : '';
      const after = data!.toString('utf8');
      if (!after.startsWith(before) || (before && !before.endsWith('\n'))) { problems.push(`${path}: the change is not an append to the existing lines`); continue; }
      const added = after.slice(before.length);
      if (!added.endsWith('\n')) problems.push(`${path}: the appended text does not end in a newline`);
      for (const [i, line] of added.split('\n').filter(Boolean).entries()) for (const p of eventProblems(line)) problems.push(`${path}: appended line ${i + 1}: ${p}`);
      continue;
    }
    if (status !== 'A' && !(status === 'M' && path === ESCROW_FILE)) { problems.push(`${path}: ${status}; custody files are added once and never changed or removed (the escrow alone is replaced, by keygen.ts --re-escrow)`); continue; }
    if (PUBLIC_TREES.includes(parts[0]!)) { problems.push(`${path}: under ${parts[0]}/, a public tree; checkCustodyClone refuses every clone holding it`); continue; }
    const text = data!.subarray(0, 64).toString('latin1');
    const isAge = text.startsWith(AGE_HEADER);
    if ((parts.length === 2 && name.test(parts[0]!) && parts[1] === 'bundle.tar.age') || (parts.length === 3 && name.test(parts[0]!) && parts[1] === 'results' && /^[A-Za-z0-9._-]{1,128}\.tar\.age$/.test(parts[2]!))) {
      if (!isAge || !text.slice(AGE_HEADER.length).startsWith('-> X25519 ')) problems.push(`${path}: not age ciphertext to an X25519 recipient`);
    } else if (path === ESCROW_FILE) {
      if (!isAge || !text.slice(AGE_HEADER.length).startsWith('-> scrypt ')) problems.push(`${path}: not age scrypt ciphertext`);
    } else if (path === 'README.md') {
      if (data!.includes(0)) problems.push(`${path}: not text`);
    } else problems.push(`${path}: not a file the custody branch holds (access-log.jsonl, <set>/bundle.tar.age, <set>/results/<run_id>.tar.age, ${ESCROW_FILE}, README.md)`);
  }
  return problems;
}

export function readAccessLog(clone: string): AccessEvent[] {
  const p = join(clone, ACCESS_LOG);
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as AccessEvent);
}

/** The first "opened" line per run of one set, with the sha256 of the line as it stands in the log. */
export function openedRuns(clone: string, set: string): Map<string, { event: AccessEvent; sha256: string }> {
  const out = new Map<string, { event: AccessEvent; sha256: string }>();
  const p = join(clone, ACCESS_LOG);
  if (!existsSync(p)) return out;
  for (const line of readFileSync(p, 'utf8').split('\n').filter((l) => l.trim())) {
    const e = JSON.parse(line) as AccessEvent;
    if (e.set === set && e.event === 'opened' && !out.has(e.run_id)) out.set(e.run_id, { event: e, sha256: sha256(line) });
  }
  return out;
}

/**
 * One custody transaction, holding the clone's lock from the sync through the push (withCustodyLock; lockWaitMs bounds the
 * wait for another process, default CUSTODY_LOCK_WAIT_MS): sync the clone to the custody ref (checking every URL of the
 * remote), let decide() read the current state and return the line to append (or throw to refuse), write it with any files
 * stage() adds, commit, validate that commit against the synced base, and push its sha to refs/heads/custody without
 * force. Returns the pushed commit. A rejected push syncs and decides again, up to five times.
 */
export function compareAndPush(clone: string, o: { remote?: string; message: (e: AccessEvent) => string; decide: () => AccessEvent; stage?: () => string[]; beforePush?: () => void; onFailure?: string; lockWaitMs?: number }): { event: AccessEvent; line: string; sha256: string; commit: string } {
  const remote = o.remote ?? 'origin';
  return withCustodyLock(clone, () => {
    const attempts = 5;
    let last = '';
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const base = syncCustody(clone, remote);
      const event = o.decide();
      const line = JSON.stringify(event);
      const lineProblems = eventProblems(line);
      if (lineProblems.length) throw new RunnerError('HE-SEALED-011', `the access-log line is invalid: ${lineProblems.join('; ')}`);
      const p = join(clone, ACCESS_LOG);
      const before = existsSync(p) ? readFileSync(p, 'utf8') : '';
      writeFileSync(p, before + (before && !before.endsWith('\n') ? '\n' : '') + line + '\n');
      const extra = o.stage?.() ?? [];
      git(clone, ['add', '--', ACCESS_LOG, ...extra]);
      git(clone, ['commit', '-q', '-m', o.message(event)]);
      const commit = git(clone, ['rev-parse', 'HEAD']);
      const problems = validateCustodyChange(clone, base, commit);
      if (problems.length) throw new RunnerError('HE-SEALED-011', `the custody commit would change what the custody branch may not hold: ${problems.slice(0, 5).join('; ')}; nothing was pushed`);
      o.beforePush?.();
      const push = spawnSync('git', ['push', '-q', '--no-force-with-lease', remote, `${commit}:${CUSTODY_REF}`], { cwd: clone, encoding: 'utf8', env: netEnv() });
      if (push.status === 0) return { event, line, sha256: sha256(line), commit };
      last = (push.stderr || '').trim().split('\n').pop() ?? '';
    }
    throw new RunnerError('HE-SEALED-006', `the push to ${remote} ${CUSTODY_REF} was rejected ${attempts} times (${last}); ${o.onFailure ?? 'nothing was decrypted'}`);
  }, o.lockWaitMs);
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const flag = (n: string) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };
  try {
    if (flag('init')) {
      if (!flag('url')) throw new RunnerError('HE-RUN-002', 'usage: bun scripts/sealed/custody.ts --init <dir> --url <remote url> [--repo <public checkout>]');
      initCustodyClone(flag('init')!, flag('url')!, flag('repo'));
      console.log(`CUSTODY: isolated clone ${resolve(flag('init')!)} on ${CUSTODY_REF}`);
    } else if (flag('validate')) {
      const problems = validateCustodyChange(resolve(flag('validate')!), flag('base') ?? null);
      if (problems.length) { console.error(`HE-SEALED-011 ${problems.join('\n  ')}`); process.exit(1); }
      console.log('CUSTODY: the change holds only validated ciphertext and schema-checked access-log appends');
    } else throw new RunnerError('HE-RUN-002', 'usage: bun scripts/sealed/custody.ts --init <dir> --url <remote url> | --validate <clone> [--base <commit>]');
  } catch (e) {
    console.error(e instanceof RunnerError ? e.message : `HE-SEALED-011 ${e instanceof Error ? e.constructor.name : 'error'} (message withheld)`);
    process.exit(2);
  }
}
