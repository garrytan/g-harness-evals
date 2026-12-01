// internal-task phase 3, sealed custody: where custody writes may go and how two processes share one custody clone.
//
// Value: protects=checkCustodyRemote classifies only a file:// URL or an existing local directory as local and requires
// every other URL to be https, ssh or the scp form (with or without a user) naming garrytan/harness-evals, refusing
// http://, git:// and remote-helper schemes; every fetch and push
// checks each URL the remote resolves to (configured fetch and push URLs, a raw --remote value, insteadOf and
// pushInsteadOf rewrites) before anything leaves the clone; compareAndPush holds the clone's lock from the sync through
// the push and pushes the commit it validated, so two processes on one clone both land and each gets back the commit
// holding its own line; a lock whose pid is dead, or that has had no pid for 30 s, is taken over and a live one times out
// with HE-SEALED-011;
// fails_when=a fork URL, a push URL or a rewrite to a fork reaches git push, a same-clone race loses a line or returns
// another process's commit, or a stale lock blocks custody forever; why_new=the remote resolution and the clone lock are
// new; seam=custody.ts in-process and as bun subprocesses, keygen.ts --re-escrow as a subprocess, against a throwaway bare
// repository with an orphan custody branch; no_claim=GitHub's own access control, or which hosts may serve the repository.
import { afterAll, describe, expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { generateX25519Identity, identityToRecipient } from 'age-encryption';
import { checkCustodyRemote, checkMainRepoRemoteOf, checkPublicRemote, checkPublicRemoteOf, compareAndPush, custodyClone, custodyUrlFromPublicUrl, initCustodyClone, liveSharersCurrent, parseMainRepoAuthority, publicUrlFromCustodyUrl, readAccessLog, readMainRepoAuthority, redactRemote, safeFlagName, syncCustody, type AccessEvent } from '../scripts/sealed/custody.ts';
import { encryptEscrow, identityFileText } from '../scripts/sealed/identity.ts';
import { openRun } from '../scripts/sealed/open.ts';
import { sealSet } from '../scripts/sealed/seal.ts';
import { candidate, ENV_VALUE, fakeGh, preregFor, SET, writePlaintext } from './sealed-fixture.ts';

const ROOT = join(import.meta.dir, '..');
const tmp = mkdtempSync(join(tmpdir(), 'he-custody-remote-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const g = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const FORK = 'https://github.com/someone/harness-evals.git';

const bare = join(tmp, 'origin.git');
execFileSync('git', ['init', '-q', '--bare', bare]);
const seed = join(tmp, 'seed');
execFileSync('git', ['init', '-q', '-b', 'custody', seed]);
g(seed, 'config', 'user.email', 'custody-remote-test@example.invalid'); g(seed, 'config', 'user.name', 'custody remote test');
writeFileSync(join(seed, 'README.md'), 'synthetic custody branch\n');
g(seed, 'add', '-A'); g(seed, 'commit', '-q', '-m', 'custody: readme'); g(seed, 'push', '-q', bare, 'HEAD:refs/heads/custody');

let clones = 0;
function clone(): string {
  const d = join(tmp, `clone-${++clones}`);
  initCustodyClone(d, bare);
  g(d, 'config', 'user.email', 'custody-remote-test@example.invalid');
  g(d, 'config', 'user.name', 'custody remote test');
  return d;
}
const event = (run: string): AccessEvent => ({ schema_version: 1, event: 'opened', at: 't', run_id: run, set: 'remote', label: 'dev', custodian: run });
const tip = () => g(bare, 'rev-parse', 'refs/heads/custody');

// synthetic userinfo in these URLs is split at the @ so the pregate's credential scanner does not read a test input as a secret
const AT = '@';

describe('the custody remote', () => {
  test('checkCustodyRemote accepts garrytan/harness-evals over the network and existing local directories, and refuses everything else', () => {
    mkdirSync(join(tmp, 'local-bare'));
    const accepted = ['https://github.com/garrytan/harness-evals.git', 'https://github.com/garrytan/harness-evals', 'git@github.com:garrytan/harness-evals.git', 'ssh://git@github.com/garrytan/harness-evals.git', 'https://git.capy.ai/garrytan/harness-evals.git', 'github.com:garrytan/harness-evals.git', bare, 'local-bare', './local-bare', `file://${join(tmp, 'anything')}`];
    for (const url of accepted) expect(checkCustodyRemote(url, tmp)).toBe(url);
    const refused = [FORK, 'https://github.com/someone/fork.git', 'ssh://git@github.com/someone/fork.git', 'git@github.com:someone/fork.git', 'github.com:someone/fork.git', 'missing:dir/repo', 'missing-dir/sub:repo', 'local-bare:x', 'https://github.com/garrytan/harness-evals-fork.git', 'https://github.com/garrytan/harness-evals.git/extra', ''];
    for (const url of refused) expect(() => checkCustodyRemote(url, tmp), url).toThrow(/^HE-SEALED-013 the custody remote URL .* is not garrytan\/harness-evals/);
    // the refusal names the URL without its credentials
    let message = '';
    try { checkCustodyRemote(`https://user:secret-token${AT}github.com/someone/fork.git`, tmp); } catch (e) { message = (e as Error).message; }
    expect(message).toContain('https://github.com/someone/fork.git');
    expect(message).not.toContain('secret-token');
  });

  test('checkCustodyRemote allows only github.com and git.capy.ai as the host of a network custody URL', () => {
    const accepted = ['https://GitHub.com/garrytan/harness-evals.git', 'ssh://git@github.com:22/garrytan/harness-evals.git', `https://user:token${AT}git.capy.ai/garrytan/harness-evals.git`, 'git@git.capy.ai:garrytan/harness-evals.git', 'git.capy.ai:garrytan/harness-evals'];
    for (const url of accepted) expect(checkCustodyRemote(url, tmp)).toBe(url);
    const refused = ['https://gitlab.com/garrytan/harness-evals.git', 'git@evil.example:garrytan/harness-evals.git', 'evil.example:garrytan/harness-evals', 'ssh://git@capy.ai/garrytan/harness-evals.git', 'https://github.com.evil.example/garrytan/harness-evals.git', 'https://evil.example/github.com/garrytan/harness-evals.git', 'https://github.com/x/garrytan/harness-evals.git', 'https://user@evil.example@github.com/garrytan/harness-evals.git', 'http://127.0.0.1/garrytan/harness-evals.git', `http://127.0.0.1:9#${AT}github.com/garrytan/harness-evals.git`, `http://127.0.0.1:9?${AT}github.com/garrytan/harness-evals.git`, 'https://evil.example\\@github.com/garrytan/harness-evals.git', 'https://github.com/garrytan/harness-evals.git#x', 'https://github.com/garrytan/harness-evals.git?x', 'evil.example# @github.com:garrytan/harness-evals.git', 'http://github.com/garrytan/harness-evals', 'http://github.com/garrytan/harness-evals.git', 'git://github.com/garrytan/harness-evals.git', 'foo://github.com/garrytan/harness-evals', 'git+ssh://git@github.com/garrytan/harness-evals.git', 'HTTPS://github.com/garrytan/harness-evals.git', 'ext::github.com/garrytan/harness-evals', 'github.com::garrytan/harness-evals'];
    for (const url of refused) expect(() => checkCustodyRemote(url, tmp), url).toThrow(/^HE-SEALED-013 the custody remote URL .* is not garrytan\/harness-evals on github\.com or git\.capy\.ai over https or ssh/);
  });

  test('a fork as --remote, as a configured remote, as a push URL or through a pushInsteadOf rewrite is refused before any fetch or push', () => {
    const before = tip();
    const decisions: string[] = [];
    const attempt = (c: string, remote: string) => () => compareAndPush(c, { remote, message: () => 'must not land', decide: () => { decisions.push(remote); return event('fork'); } });
    const c = clone();
    expect(attempt(c, FORK)).toThrow(/HE-SEALED-013/);
    expect(() => syncCustody(c, FORK)).toThrow(/HE-SEALED-013/);
    g(c, 'remote', 'add', 'fork', 'github.com:someone/fork.git');
    expect(attempt(c, 'fork')).toThrow(/HE-SEALED-013/);
    g(c, 'remote', 'set-url', '--push', 'origin', FORK);
    expect(attempt(c, 'origin')).toThrow(/HE-SEALED-013/);
    const r = clone();
    g(r, 'config', `url.${FORK}.pushInsteadOf`, bare);
    expect(attempt(r, bare)).toThrow(/HE-SEALED-013/);
    expect(decisions).toEqual([]);
    expect(tip()).toBe(before);
    expect(existsSync(join(c, '.git', 'custody.lock'))).toBe(false);
    // the same clone pushes once every URL of its remote is the custody repository's
    g(c, 'remote', 'set-url', '--delete', '--push', 'origin', FORK);
    expect(compareAndPush(c, { message: () => 'lands', decide: () => event('origin-ok') }).commit).toBe(tip());
  }, 60_000);

  test('keygen.ts --re-escrow --remote <a fork> is refused with HE-SEALED-013 before anything is pushed', () => {
    const repo = join(tmp, 'public');
    execFileSync('git', ['init', '-q', repo]);
    mkdirSync(join(repo, 'sealed'));
    writeFileSync(join(repo, 'sealed', 'recipient.txt'), 'age1syntheticrecipientforthecustodyremotetest\n');
    g(repo, 'remote', 'add', 'origin', bare);
    const c = clone();
    const before = tip();
    const r = spawnSync('bun', [join(ROOT, 'scripts', 'sealed', 'keygen.ts'), '--re-escrow', '--identity', join(tmp, 'no-identity'), '--custody', c, '--repo', repo, '--remote', FORK, '--gh', fakeGh(join(tmp, 'gh-bin'), 'true')],
      { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, UBICLOUD_API_KEY: 'throwaway-value-for-the-remote-test' } });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('HE-SEALED-013 the custody remote URL https://github.com/someone/harness-evals.git is not garrytan/harness-evals');
    expect(r.stderr).not.toContain('throwaway-value');
    expect(tip()).toBe(before);
  }, 60_000);
});

describe('the custody clone lock', () => {
  test('two processes appending to one clone both land, and each gets back the commit that holds its own line', async () => {
    const c = clone();
    const script = join(tmp, 'append.ts');
    writeFileSync(script, `import { compareAndPush } from ${JSON.stringify(join(ROOT, 'scripts', 'sealed', 'custody.ts'))};
const [clone, name] = process.argv.slice(2);
const r = compareAndPush(clone!, {
  message: () => 'append ' + name,
  decide: () => ({ schema_version: 1, event: 'opened', at: 't', run_id: name!, set: 'lock', label: 'dev', custodian: name! }),
  beforePush: () => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500); },
});
console.log(JSON.stringify({ commit: r.commit, line: r.line }));
`);
    const procs = ['lock-a', 'lock-b'].map((name) => Bun.spawn(['bun', script, c, name], { stdout: 'pipe', stderr: 'pipe' }));
    const results = await Promise.all(procs.map(async (p) => ({ code: await p.exited, out: await new Response(p.stdout).text(), err: await new Response(p.stderr).text() })));
    for (const r of results) expect(r.code, r.err).toBe(0);
    const pushed = results.map((r) => JSON.parse(r.out) as { commit: string; line: string });
    expect(pushed[0]!.commit).not.toBe(pushed[1]!.commit);
    for (const p of pushed) expect(execFileSync('git', ['cat-file', 'blob', `${p.commit}:access-log.jsonl`], { cwd: bare, encoding: 'utf8' }).split('\n')).toContain(p.line);
    expect(readAccessLog(clone()).filter((e) => e.set === 'lock').map((e) => e.run_id).sort()).toEqual(['lock-a', 'lock-b']);
    expect([pushed[0]!.commit, pushed[1]!.commit]).toContain(tip());
    expect(existsSync(join(c, '.git', 'custody.lock'))).toBe(false);
  }, 60_000);

  test('a lock left by a dead process is taken over; a lock held by a live process times out with HE-SEALED-011 and nothing is pushed', () => {
    const c = clone();
    const lock = join(c, '.git', 'custody.lock');
    const dead = spawnSync('true').pid;
    mkdirSync(lock);
    writeFileSync(join(lock, 'pid'), `${dead}\n`);
    const r = compareAndPush(c, { message: () => 'after a dead lock', decide: () => event('dead-lock') });
    expect(r.commit).toBe(tip());
    expect(existsSync(lock)).toBe(false);
    mkdirSync(lock);
    writeFileSync(join(lock, 'pid'), `${process.pid}\n`);
    const before = tip();
    try {
      expect(() => compareAndPush(c, { lockWaitMs: 600, message: () => 'blocked', decide: () => event('blocked') })).toThrow(`HE-SEALED-011 the custody clone ${c} is locked by process ${process.pid} (${lock})`);
    } finally { rmSync(lock, { recursive: true, force: true }); }
    expect(tip()).toBe(before);
  }, 60_000);

  test('a lock with no pid is taken over only once it is 30 s old; a lock made by a custody command holds its pid', () => {
    const c = clone();
    const lock = join(c, '.git', 'custody.lock');
    mkdirSync(lock);
    const before = tip();
    expect(() => compareAndPush(c, { lockWaitMs: 600, message: () => 'blocked', decide: () => event('no-pid-young') })).toThrow(`HE-SEALED-011 the custody clone ${c} is locked by process (no pid yet) (${lock})`);
    expect(tip()).toBe(before);
    const old = new Date(Date.now() - 60_000);
    utimesSync(lock, old, old);
    let pid = '';
    const r = compareAndPush(c, { message: () => 'after a pid-less lock', decide: () => { pid = readFileSync(join(lock, 'pid'), 'utf8').trim(); return event('no-pid-old'); } });
    expect(r.commit).toBe(tip());
    expect(pid).toBe(String(process.pid));
    expect(readdirSync(join(c, '.git')).filter((n) => n.startsWith('custody.lock'))).toEqual([]);
  }, 60_000);
});

describe('public vs private custody repository split', () => {
  test('checkPublicRemote accepts garrytan/g-harness-evals and garrytan/harness-evals while checkCustodyRemote refuses garrytan/g-harness-evals', () => {
    const publicUrls = [
      'https://github.com/garrytan/g-harness-evals.git',
      'https://github.com/garrytan/g-harness-evals',
      'https://github.com/garrytan/g-harness-evals/',
      'git@github.com:garrytan/g-harness-evals.git',
      'ssh://git@github.com:22/garrytan/g-harness-evals.git',
      'https://git.capy.ai/garrytan/g-harness-evals.git',
      'git.capy.ai:garrytan/g-harness-evals',
      `https://user:token${AT}git.capy.ai/garrytan/g-harness-evals.git`,
    ];
    const legacyUrls = [
      'https://github.com/garrytan/harness-evals.git',
      'git@github.com:garrytan/harness-evals.git',
      'https://git.capy.ai/garrytan/harness-evals.git',
      bare,
      `file://${join(tmp, 'anything')}`,
    ];
    for (const url of [...publicUrls, ...legacyUrls]) expect(checkPublicRemote(url, tmp), url).toBe(url);
    for (const url of publicUrls) {
      expect(() => checkCustodyRemote(url, tmp), url).toThrow(/^HE-SEALED-013 the custody remote URL .* is not garrytan\/harness-evals on github\.com or git\.capy\.ai over https or ssh/);
    }
    const refused = [
      FORK,
      'https://github.com/someone/g-harness-evals.git',
      'https://gitlab.com/garrytan/g-harness-evals.git',
      'http://github.com/garrytan/g-harness-evals.git',
      'git://github.com/garrytan/g-harness-evals.git',
      'evil::g-harness-evals',
      'https://github.com/garrytan/g-harness-evals.git#frag',
      'https://github.com/garrytan/g-harness-evals.git?q=1',
      'https://github.com/garrytan/g-harness-evals-fork.git',
    ];
    for (const url of refused) {
      expect(() => checkPublicRemote(url, tmp), url).toThrow(/^HE-SEALED-013 the public checkout remote URL .* is not garrytan\/g-harness-evals or garrytan\/harness-evals/);
    }
    let msg = '';
    try { checkPublicRemote(`https://user:secret-pub${AT}github.com/someone/g-harness-evals.git`, tmp); } catch (e) { msg = (e as Error).message; }
    expect(msg).toContain('https://github.com/someone/g-harness-evals.git');
    expect(msg).not.toContain('secret-pub');
    // Query strings, fragments, and multi-@ userinfo are redacted from HE-SEALED-013 errors too
    for (const bad of [
      'https://github.com/garrytan/harness-evals.git?token=query-secret-val',
      'https://github.com/garrytan/g-harness-evals.git#frag-secret-val',
      `https://user:p${AT}ss${AT}github.com/someone/fork.git?sig=qs-secret`,
    ]) {
      let err = '';
      try { checkCustodyRemote(bad, tmp); } catch (e) { err = (e as Error).message; }
      expect(err).toMatch(/^HE-SEALED-013/);
      expect(err).not.toContain('query-secret-val');
      expect(err).not.toContain('frag-secret-val');
      expect(err).not.toContain('qs-secret');
      expect(err).not.toContain(`p${AT}ss`);
    }
    expect(redactRemote(`https://u:tok${AT}github.com/garrytan/harness-evals.git?x=1#y`)).toBe('https://github.com/garrytan/harness-evals.git (query/fragment redacted)');
  });

  test('custodyUrlFromPublicUrl and publicUrlFromCustodyUrl map between garrytan/g-harness-evals and garrytan/harness-evals preserving host and scheme', () => {
    const pairs: Array<[string, string]> = [
      ['https://github.com/garrytan/g-harness-evals.git', 'https://github.com/garrytan/harness-evals.git'],
      ['https://github.com/garrytan/g-harness-evals', 'https://github.com/garrytan/harness-evals'],
      ['https://git.capy.ai/garrytan/g-harness-evals.git', 'https://git.capy.ai/garrytan/harness-evals.git'],
      ['git@github.com:garrytan/g-harness-evals.git', 'git@github.com:garrytan/harness-evals.git'],
      ['ssh://git@github.com:22/garrytan/g-harness-evals.git', 'ssh://git@github.com:22/garrytan/harness-evals.git'],
      [`https://user:tok${AT}git.capy.ai/garrytan/g-harness-evals.git`, `https://user:tok${AT}git.capy.ai/garrytan/harness-evals.git`],
    ];
    for (const [pub, priv] of pairs) {
      expect(custodyUrlFromPublicUrl(pub, tmp)).toBe(priv);
      expect(custodyUrlFromPublicUrl(priv, tmp)).toBe(priv);
      expect(publicUrlFromCustodyUrl(priv, tmp)).toBe(pub);
      expect(publicUrlFromCustodyUrl(pub, tmp)).toBeNull();
    }
    expect(custodyUrlFromPublicUrl(bare, tmp)).toBe(bare);
    expect(publicUrlFromCustodyUrl(bare, tmp)).toBeNull();
    expect(publicUrlFromCustodyUrl(`file://${bare}`, tmp)).toBeNull();
    expect(() => custodyUrlFromPublicUrl(FORK, tmp)).toThrow(/HE-SEALED-013/);
  });

  test('initCustodyClone refuses garrytan/g-harness-evals before creating the clone directory', () => {
    const dir = join(tmp, 'refused-public-custody');
    expect(() => initCustodyClone(dir, 'https://github.com/garrytan/g-harness-evals.git')).toThrow(/^HE-SEALED-013 the custody remote URL/);
    expect(existsSync(dir)).toBe(false);
  });

  test('checkPublicRemoteOf refuses a push URL or insteadOf rewrite to a fork while accepting garrytan/g-harness-evals', () => {
    const repo = join(tmp, 'pub-remote-check');
    execFileSync('git', ['init', '-q', repo]);
    g(repo, 'remote', 'add', 'origin', 'https://github.com/garrytan/g-harness-evals.git');
    expect(checkPublicRemoteOf(repo, 'origin').length).toBeGreaterThan(0);
    g(repo, 'remote', 'set-url', '--push', 'origin', FORK);
    expect(() => checkPublicRemoteOf(repo, 'origin')).toThrow(/^HE-SEALED-013 the public checkout remote URL/);
  });

  test('split publicBare (main only) and custodyBare (custody only): seal, open, mismatch guard, and liveSharersCurrent stay cleanly separated', async () => {
    const splitDir = join(tmp, 'split-e2e');
    const publicBare = join(splitDir, 'public.git');
    const custodyBare = join(splitDir, 'custody.git');
    const pubRepo = join(splitDir, 'public-checkout');
    const splitCustody = join(splitDir, 'custody-clone');
    const plain = join(splitDir, 'plain');
    const work = join(splitDir, 'work');
    const identityPath = join(splitDir, 'drive', 'identity.age-key');
    mkdirSync(work, { recursive: true });
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', publicBare]);
    execFileSync('git', ['init', '-q', '--bare', custodyBare]);
    mkdirSync(pubRepo, { recursive: true });
    g(pubRepo, 'init', '-q', '-b', 'main');
    g(pubRepo, 'config', 'user.email', 'split-test@example.invalid');
    g(pubRepo, 'config', 'user.name', 'split test');
    g(pubRepo, 'remote', 'add', 'origin', publicBare);
    for (const p of ['world/seed/world.json', 'world/seed/MANIFEST.json', 'tasks/multiuser/_shared/preamble.md']) {
      mkdirSync(dirname(join(pubRepo, p)), { recursive: true });
      copyFileSync(join(ROOT, p), join(pubRepo, p));
    }
    mkdirSync(join(pubRepo, 'docs', 'benchmarks'), { recursive: true });
    writeFileSync(join(pubRepo, 'docs', 'benchmarks', 'preregistrations.json'), JSON.stringify({ schema_version: 1, experiments: [] }, null, 2) + '\n');
    writeFileSync(join(pubRepo, '.gitignore'), 'results/\n');

    const identity = await generateX25519Identity();
    const recipient = await identityToRecipient(identity);
    const idText = identityFileText(identity, recipient, '2026-12-01T00:00:00Z');
    mkdirSync(dirname(identityPath), { recursive: true });
    writeFileSync(identityPath, idText);
    mkdirSync(join(pubRepo, 'sealed'), { recursive: true });
    writeFileSync(join(pubRepo, 'sealed', 'recipient.txt'), recipient + '\n');
    g(pubRepo, 'add', '-A');
    g(pubRepo, 'commit', '-q', '-m', 'public init');
    g(pubRepo, 'push', '-q', 'origin', 'HEAD:main');

    // Initialize custodyBare with ONLY refs/heads/custody (no refs/heads/main at all!)
    const seedCustody = join(splitDir, 'custody-seed');
    mkdirSync(seedCustody, { recursive: true });
    g(seedCustody, 'init', '-q', '-b', 'custody');
    g(seedCustody, 'config', 'user.email', 'split-test@example.invalid');
    g(seedCustody, 'config', 'user.name', 'split test');
    writeFileSync(join(seedCustody, 'README.md'), 'synthetic split custody branch\n');
    mkdirSync(join(seedCustody, 'escrow'));
    writeFileSync(join(seedCustody, 'escrow', 'identity.age'), await encryptEscrow(idText, ENV_VALUE, 10));
    g(seedCustody, 'add', '-A');
    g(seedCustody, 'commit', '-q', '-m', 'custody: escrow');
    g(seedCustody, 'push', '-q', custodyBare, 'HEAD:refs/heads/custody');

    const gh = fakeGh(join(splitDir, 'gh-bin'), 'true');
    const env = { UBICLOUD_API_KEY: ENV_VALUE };

    // 1. Seal with custodyUrl: custodyBare creates splitCustody pointing ONLY to custodyBare
    writePlaintext(plain);
    // Ensure custody clone gets test git identity after first init by pre-creating through custodyClone
    const initialized = custodyClone({ dir: splitCustody, repo: pubRepo, custodyUrl: custodyBare });
    g(initialized, 'config', 'user.email', 'split-test@example.invalid');
    g(initialized, 'config', 'user.name', 'split test');
    await sealSet({ repo: pubRepo, set: SET, tasks: join(plain, 'heldout'), slice: join(plain, 'slice.json'), corpus: join(plain, 'corpus'), custody: splitCustody, custodyUrl: custodyBare, recipient, gh });

    // publicBare MUST have zero refs/heads/custody, and custodyBare MUST have zero refs/heads/main
    expect(g(publicBare, 'for-each-ref', '--format=%(refname)')).toBe('refs/heads/main');
    expect(g(custodyBare, 'for-each-ref', '--format=%(refname)')).toBe('refs/heads/custody');

    // 2. Commit manifest + preregistration to publicBare main, then openRun across the split repos
    const mp = join(pubRepo, 'tasks', 'multiuser', SET, 'heldout', 'MANIFEST.json');
    const m = JSON.parse(readFileSync(mp, 'utf8'));
    const runId = 'split-repo-open-1';
    const cand = candidate('split-cand-1');
    Object.assign(m, { opening_budget: 2, alpha_per_opening: 0.025, status: 'open', openings: [{ run_id: runId, status: 'planned', label: 'confirmatory', candidate_sha256: cand }], exposures: [] });
    writeFileSync(mp, JSON.stringify(m, null, 2) + '\n');
    const runDir = join(pubRepo, 'docs', 'benchmarks', runId);
    mkdirSync(runDir, { recursive: true });
    writeFileSync(join(runDir, 'PREREGISTRATION.md'), `# ${runId}\n`);
    writeFileSync(join(runDir, 'prereg.json'), JSON.stringify(preregFor({ runId, dir: runId, label: 'confirmatory', candidate: cand }), null, 2) + '\n');
    const regPath = join(pubRepo, 'docs', 'benchmarks', 'preregistrations.json');
    const reg = JSON.parse(readFileSync(regPath, 'utf8'));
    reg.experiments.push({ id: runId, preregistration: `docs/benchmarks/${runId}/PREREGISTRATION.md`, results: [`docs/benchmarks/${runId}/sealed-results/**`] });
    writeFileSync(regPath, JSON.stringify(reg, null, 2) + '\n');
    g(pubRepo, 'add', '-A');
    g(pubRepo, 'commit', '-q', '-m', 'preregister split-repo-open-1');
    g(pubRepo, 'push', '-q', 'origin', 'HEAD:main');
    // Unset origin's fetch refspec and delete refs/remotes/origin/main so openRun must fetch refs/heads/main via refs/sealed/open-main-<pid>
    spawnSync('git', ['config', '--unset-all', 'remote.origin.fetch'], { cwd: pubRepo });
    spawnSync('git', ['update-ref', '-d', 'refs/remotes/origin/main'], { cwd: pubRepo });

    const opened = await openRun({
      repo: pubRepo,
      prereg: `docs/benchmarks/${runId}/prereg.json`,
      custody: splitCustody,
      custodyUrl: custodyBare,
      identityPath,
      env,
      gh,
      out: join(work, 'opened-root'),
      log: () => undefined,
    });
    expect(opened.opening).toBe(1);
    expect(opened.receipt.access.custody_ref).toBe('refs/heads/custody');
    expect(readAccessLog(splitCustody).some((e) => e.event === 'opened' && e.run_id === runId)).toBe(true);
    expect(g(publicBare, 'for-each-ref', '--format=%(refname)')).toBe('refs/heads/main');
    expect(g(pubRepo, 'for-each-ref', '--format=%(refname)', 'refs/sealed/')).toBe('');

    // 3. Passing a mismatched custodyUrl against an existing custody clone is refused with HE-SEALED-013
    expect(() => custodyClone({ dir: splitCustody, repo: pubRepo, custodyUrl: bare })).toThrow(/^HE-SEALED-013 --custody .* points to .*, not --custody-url/);

    // 4. An existing custody clone pointed at garrytan/g-harness-evals is refused with HE-SEALED-013
    const badCustody = join(splitDir, 'bad-custody');
    initCustodyClone(badCustody, custodyBare, pubRepo);
    g(badCustody, 'remote', 'set-url', 'origin', 'https://github.com/garrytan/g-harness-evals.git');
    expect(() => custodyClone({ dir: badCustody, repo: pubRepo })).toThrow(/^HE-SEALED-013 the custody remote URL/);

    // 5. liveSharersCurrent with publicMainUrl reads main from publicBare even though custodyBare has no main branch,
    //    detects a live sharer on publicBare main absent from a stale checkout, and refuses insteadOf rewrites of publicBare
    const cleanCheck = liveSharersCurrent(SET, pubRepo, splitCustody, 'origin', { publicMainUrl: publicBare });
    expect(cleanCheck.live).toEqual([]);
    expect(cleanCheck.unknown).toEqual([]);

    // Push a live successor manifest onto publicBare main via a second checkout while pubRepo stays stale
    const pub2 = join(splitDir, 'public-checkout-2');
    execFileSync('git', ['clone', '-q', publicBare, pub2]);
    g(pub2, 'config', 'user.email', 'split-test@example.invalid');
    g(pub2, 'config', 'user.name', 'split test');
    const succDir = join(pub2, 'tasks', 'multiuser', 'vsyn2', 'heldout');
    mkdirSync(succDir, { recursive: true });
    writeFileSync(join(succDir, 'MANIFEST.json'), JSON.stringify({ ...m, task_set: 'vsyn2', status: 'open', openings: [] }, null, 2) + '\n');
    g(pub2, 'add', '-A');
    g(pub2, 'commit', '-q', '-m', 'add live sharer vsyn2 on public main');
    g(pub2, 'push', '-q', 'origin', 'HEAD:main');

    const withSharer = liveSharersCurrent(SET, pubRepo, splitCustody, 'origin', { publicMainUrl: publicBare });
    expect(withSharer.live).toEqual(['vsyn2']);

    // An insteadOf rule in pubRepo rewriting publicBare is refused with HE-SEALED-013
    g(pubRepo, 'config', `url.${bare}.insteadOf`, publicBare);
    try {
      expect(() => liveSharersCurrent(SET, pubRepo, splitCustody, 'origin', { publicMainUrl: publicBare })).toThrow(/^HE-SEALED-013 the public checkout .* rewrites the public remote URL/);
    } finally {
      g(pubRepo, 'config', '--unset', `url.${bare}.insteadOf`);
    }

    // 6. Real release.ts CLI subprocess against the split local pair using --custody-url and --public-main-url (no API override)
    const cliRel = spawnSync(
      'bun',
      [join(ROOT, 'scripts', 'sealed', 'release.ts'), '--task-set', SET, '--retire', '--repo', pubRepo, '--custody', splitCustody, '--custody-url', custodyBare, '--public-main-url', publicBare, '--identity', identityPath],
      { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, UBICLOUD_API_KEY: ENV_VALUE } },
    );
    expect(cliRel.status).toBe(2);
    expect(cliRel.stderr).toContain('shares its world slice or corpus with vsyn2');

    // 7. file:// comparison does not strip .git (distinct dirs refused) while file://<dir> matches <dir>
    const bareNoDotGit = join(splitDir, 'custody');
    execFileSync('git', ['init', '-q', '--bare', bareNoDotGit]);
    expect(() => custodyClone({ dir: splitCustody, repo: pubRepo, custodyUrl: `file://${bareNoDotGit}` })).toThrow(/^HE-SEALED-013 --custody .* points to .*, not --custody-url/);
    expect(custodyClone({ dir: splitCustody, repo: pubRepo, custodyUrl: `file://${custodyBare}` })).toBe(splitCustody);

    // 8. --custody-url validates the exact custodyRemote used by non-open callers (e.g., --remote upstream)
    g(splitCustody, 'remote', 'add', 'upstream', bare);
    try {
      expect(() => custodyClone({ dir: splitCustody, repo: pubRepo, custodyUrl: custodyBare, custodyRemote: 'upstream' })).toThrow(/^HE-SEALED-013 --custody .* \(upstream\) points to .*, not --custody-url/);
    } finally {
      g(splitCustody, 'remote', 'remove', 'upstream');
    }
    const freshUpstream = join(splitDir, 'fresh-upstream');
    custodyClone({ dir: freshUpstream, repo: pubRepo, custodyUrl: custodyBare, custodyRemote: 'upstream' });
    expect(g(freshUpstream, 'remote')).toBe('upstream');
  }, 120_000);

  test('sealed/main-repo.txt pins one authoritative main repo, ignores untracked files, ignores push URLs, and blocks derived-public insteadOf hijacks', () => {
    expect(parseMainRepoAuthority(null)).toBe('garrytan/harness-evals');
    expect(parseMainRepoAuthority('garrytan/harness-evals\n')).toBe('garrytan/harness-evals');
    expect(parseMainRepoAuthority('garrytan/g-harness-evals\n')).toBe('garrytan/g-harness-evals');
    expect(() => parseMainRepoAuthority('someone/fork\n')).toThrow(/^HE-SEALED-013 sealed\/main-repo\.txt/);
    expect(() => parseMainRepoAuthority('')).toThrow(/^HE-SEALED-013 sealed\/main-repo\.txt/);

    const repo = join(tmp, 'authority-repo');
    mkdirSync(repo, { recursive: true });
    g(repo, 'init', '-q', '-b', 'main');
    g(repo, 'config', 'user.email', 'auth-test@example.invalid');
    g(repo, 'config', 'user.name', 'auth test');
    writeFileSync(join(repo, 'README.md'), 'init\n');
    g(repo, 'add', 'README.md');
    g(repo, 'commit', '-q', '-m', 'init');

    // Untracked sealed/main-repo.txt is ignored (committed tree defaults to garrytan/harness-evals)
    mkdirSync(join(repo, 'sealed'), { recursive: true });
    writeFileSync(join(repo, 'sealed', 'main-repo.txt'), 'garrytan/g-harness-evals\n');
    expect(readMainRepoAuthority(repo, 'HEAD')).toBe('garrytan/harness-evals');

    // Commit garrytan/harness-evals (pre-cutover): fetch from g-harness-evals is refused
    writeFileSync(join(repo, 'sealed', 'main-repo.txt'), 'garrytan/harness-evals\n');
    g(repo, 'add', 'sealed/main-repo.txt');
    g(repo, 'commit', '-q', '-m', 'pin harness-evals');
    expect(readMainRepoAuthority(repo, 'HEAD')).toBe('garrytan/harness-evals');
    g(repo, 'remote', 'add', 'origin', 'https://github.com/garrytan/g-harness-evals.git');
    expect(() => checkMainRepoRemoteOf(repo, 'origin', 'garrytan/harness-evals')).toThrow(/^HE-SEALED-013 .* fetches garrytan\/g-harness-evals, but sealed\/main-repo\.txt/);

    // Flip committed sealed/main-repo.txt to garrytan/g-harness-evals (post-cutover):
    // fetch from g-harness-evals passes even with a different allowed pushurl, while fetch from harness-evals is refused
    writeFileSync(join(repo, 'sealed', 'main-repo.txt'), 'garrytan/g-harness-evals\n');
    g(repo, 'add', 'sealed/main-repo.txt');
    g(repo, 'commit', '-q', '-m', 'cutover to g-harness-evals');
    expect(readMainRepoAuthority(repo, 'HEAD')).toBe('garrytan/g-harness-evals');
    g(repo, 'remote', 'set-url', '--push', 'origin', 'https://github.com/garrytan/harness-evals.git');
    expect(checkMainRepoRemoteOf(repo, 'origin', 'garrytan/g-harness-evals').length).toBeGreaterThan(0);
    g(repo, 'remote', 'set-url', 'origin', 'https://github.com/garrytan/harness-evals.git');
    expect(() => checkMainRepoRemoteOf(repo, 'origin', 'garrytan/g-harness-evals')).toThrow(/^HE-SEALED-013 .* fetches garrytan\/harness-evals, but sealed\/main-repo\.txt/);

    // liveSharersCurrent refuses an insteadOf rule rewriting the derived garrytan/g-harness-evals URL before any git fetch
    const netClone = clone();
    g(netClone, 'remote', 'set-url', 'origin', 'https://github.com/garrytan/harness-evals.git');
    const expandedCustody = g(netClone, 'remote', 'get-url', 'origin');
    const derivedPub = publicUrlFromCustodyUrl(expandedCustody, netClone)!;
    expect(derivedPub).toContain('garrytan/g-harness-evals');
    g(repo, 'config', `url.${bare}.insteadOf`, derivedPub);
    try {
      expect(() => liveSharersCurrent(SET, repo, netClone, 'origin')).toThrow(/^HE-SEALED-013 the public checkout .* rewrites the public remote URL/);
    } finally {
      g(repo, 'config', '--unset', `url.${bare}.insteadOf`);
    }
  });

  test('initCustodyClone refuses an existing directory without deleting it, and seal.ts failure logs redact --custody-url credentials', () => {
    const existing = join(tmp, 'preexisting-dir');
    mkdirSync(existing, { recursive: true });
    const sentinel = join(existing, 'keep-me.txt');
    writeFileSync(sentinel, 'do not delete\n');
    expect(() => initCustodyClone(existing, bare)).toThrow(/^HE-SEALED-011 .* exists/);
    expect(readFileSync(sentinel, 'utf8')).toBe('do not delete\n');

    // seal.ts failure log redacts credentials in --custody-url
    const fakeHome = join(tmp, 'seal-log-home');
    mkdirSync(fakeHome, { recursive: true });
    const credUrl = `https://user:super-secret-seal-tok${AT}github.com/someone/fork.git?api_key=qs-seal-secret`;
    const r = spawnSync(
      'bun',
      [join(ROOT, 'scripts', 'sealed', 'seal.ts'), '--kind', 'repo', '--task-set', 'v0.1', '--tasks', tmp, '--custody-url', credUrl, '--repo', ROOT],
      { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: fakeHome } },
    );
    expect(r.status).toBe(2);
    expect(r.stderr).not.toContain('super-secret-seal-tok');
    expect(r.stderr).not.toContain('qs-seal-secret');
    const logDir = join(fakeHome, '.capy', 'work', 'custody', 'logs');
    const logs = readdirSync(logDir).filter((n) => n.startsWith('seal-'));
    expect(logs.length).toBe(1);
    const body = readFileSync(join(logDir, logs[0]!), 'utf8');
    expect(body).not.toContain('super-secret-seal-tok');
    expect(body).not.toContain('qs-seal-secret');
    expect(body).toContain('(query/fragment redacted)');
  });

  test('Pass-2 hardening: network custody forbids local --public-main-url, custodyClone blocks network-to-local insteadOf & redacts cRemote, and unknown --flag=... values are redacted', () => {
    // 1. Network custody clone + local --public-main-url is refused before any fetch
    const netClone = clone();
    g(netClone, 'remote', 'set-url', 'origin', 'https://github.com/garrytan/harness-evals.git');
    const localMain = join(tmp, 'local-main-bypass.git');
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', localMain]);
    const pubCheckout = join(tmp, 'net-custody-pub-checkout');
    mkdirSync(pubCheckout, { recursive: true });
    g(pubCheckout, 'init', '-q', '-b', 'main');
    expect(() => liveSharersCurrent(SET, pubCheckout, netClone, 'origin', { publicMainUrl: localMain }))
      .toThrow(/^HE-SEALED-013 --public-main-url must name a network repository/);

    // 2. custodyClone refuses a network-to-local insteadOf rewrite of --custody-url (existing clone and fresh clone)
    const hijackClone = clone();
    g(hijackClone, 'remote', 'set-url', 'origin', bare);
    g(hijackClone, 'config', `url.${bare}.insteadOf`, 'https://github.com/garrytan/harness-evals.git');
    expect(() => custodyClone({ dir: hijackClone, repo: pubCheckout, custodyUrl: 'https://github.com/garrytan/harness-evals.git' }))
      .toThrow(/^HE-SEALED-013 .* was rewritten to a local destination/);

    // 2b. Fresh initCustodyClone refuses a global network-to-local insteadOf BEFORE syncing or leaving the directory behind
    const globalCfg = join(tmp, 'hijack-global.gitconfig');
    const traceFile = join(tmp, 'hijack-git.trace');
    writeFileSync(globalCfg, `[url "${bare}"]\n\tinsteadOf = https://github.com/garrytan/harness-evals.git\n`);
    const freshHijackDir = join(tmp, 'fresh-hijack-custody');
    const prevGlobal = process.env.GIT_CONFIG_GLOBAL;
    const prevTrace = process.env.GIT_TRACE;
    process.env.GIT_CONFIG_GLOBAL = globalCfg;
    process.env.GIT_TRACE = traceFile;
    try {
      expect(() => initCustodyClone(freshHijackDir, 'https://github.com/garrytan/harness-evals.git', pubCheckout))
        .toThrow(/^HE-SEALED-013 custody URL .* was rewritten to a local destination/);
      expect(existsSync(freshHijackDir)).toBe(false);
      const trace = existsSync(traceFile) ? readFileSync(traceFile, 'utf8') : '';
      expect(trace).not.toContain('git-upload-pack');
      expect(trace).not.toContain('built-in: git fetch');
      expect(trace).not.toContain('--exit-code');
    } finally {
      if (prevGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL;
      else process.env.GIT_CONFIG_GLOBAL = prevGlobal;
      if (prevTrace === undefined) delete process.env.GIT_TRACE;
      else process.env.GIT_TRACE = prevTrace;
    }

    // 3. custodyClone mismatch error asserts HE-SEALED-013 and redacts credentials in custodyRemote (independent of git config)
    const credRemote = `https://user:secret-cremote-tok${AT}github.com/garrytan/harness-evals.git`;
    const mismatchClone = clone();
    let mismatchErr = '';
    try {
      custodyClone({ dir: mismatchClone, repo: pubCheckout, custodyUrl: bare, custodyRemote: credRemote });
    } catch (e) {
      mismatchErr = e instanceof Error ? e.message : String(e);
    }
    expect(mismatchErr).toMatch(/^HE-SEALED-013 --custody .* points to .*, not --custody-url/);
    expect(mismatchErr).not.toContain('secret-cremote-tok');

    // 3b. open.ts redacts credentials from --remote when HEAD is stale relative to fetched main
    const staleBare = join(tmp, 'open-redact-bare.git');
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', staleBare]);
    const staleWork = join(tmp, 'open-redact-work');
    mkdirSync(staleWork, { recursive: true });
    g(staleWork, 'init', '-q', '-b', 'main');
    g(staleWork, 'config', 'user.email', 'open-redact@example.invalid');
    g(staleWork, 'config', 'user.name', 'open redact');
    writeFileSync(join(staleWork, 'README.md'), 'v1\n');
    g(staleWork, 'add', 'README.md');
    g(staleWork, 'commit', '-q', '-m', 'v1');
    g(staleWork, 'push', '-q', staleBare, 'HEAD:main');
    writeFileSync(join(staleWork, 'README.md'), 'v2\n');
    g(staleWork, 'add', 'README.md');
    g(staleWork, 'commit', '-q', '-m', 'v2');
    g(staleWork, 'push', '-q', staleBare, 'HEAD:main');
    g(staleWork, 'checkout', '-q', 'HEAD~1');
    const ghBinDir = dirname(fakeGh(join(tmp, 'open-redact-gh'), 'true'));
    const credOpenRemote = `https://user:open-secret-tok${AT}github.com/garrytan/g-harness-evals.git`;
    g(staleWork, 'config', `url.${staleBare}.insteadOf`, credOpenRemote);
    const openCli = spawnSync('bun', [join(ROOT, 'scripts', 'sealed', 'open.ts'), '--repo', staleWork, '--prereg', 'docs/benchmarks/x/prereg.json', '--remote', credOpenRemote], {
      encoding: 'utf8',
      env: { PATH: `${ghBinDir}:${process.env.PATH}`, HOME: process.env.HOME },
    });
    expect(openCli.status).toBe(2);
    expect(openCli.stderr).toMatch(/HE-SEALED-006 .* not .*\/main .* open checks the ledger at current main/);
    expect(openCli.stderr).not.toContain('open-secret-tok');

    // 4. safeFlagName and CLI parsers redact unknown --flag=secret values across keygen, seal, rekey, compare-backups
    expect(safeFlagName(`--custody-url=https://u:pw-hidden${AT}github.com/garrytan/harness-evals.git`)).toBe('--custody-url=<redacted>');
    expect(safeFlagName('--bogus')).toBe('--bogus');
    const eqArg = `--custody-url=https://u:eq-secret-tok${AT}github.com/garrytan/harness-evals.git?k=eq-qs-secret`;
    for (const script of ['keygen.ts', 'seal.ts', 'rekey.ts', 'compare-backups.ts']) {
      const r = spawnSync('bun', [join(ROOT, 'scripts', 'sealed', script), eqArg], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH, HOME: process.env.HOME },
      });
      expect(r.status).toBe(2);
      expect(r.stderr).not.toContain('eq-secret-tok');
      expect(r.stderr).not.toContain('eq-qs-secret');
      expect(r.stderr).toContain('--custody-url=<redacted>');
    }
  });
});
