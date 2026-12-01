// Vendors the inputs of the return-v1 build named in sources.json, inside docker containers (sandbox.ts): no host
// process runs or checks out upstream code, and no provider key, token or Capy drive reaches a container.
//
//   bun scripts/repo-tasks/return/fetch-sources.ts [--only <task slug or repo>]   trees for C0 and C1
//   bun scripts/repo-tasks/return/fetch-sources.ts --lock <repo>                   locks/<repo>.lock from locks/<repo>.in
//   either with --sources <file>: read and write the sources.json, upstream/ and locks/ beside that file instead of here
//
// For each task it fetches the upstream commits c0 (before the failed attempt) and c1 (before the later fix), writes
// upstream/<repo>-<sha 12>.tar.gz (the tree with the prune globs, symlinks and submodules dropped, gzipped so the
// suite's text scans never read third-party source as ours) and records each archive's sha256 in sources.json. A lock
// is compiled with uv (pinned by hash in fetch/tools.lock) for Python 3.12 with hashes. These are the only steps with
// network access; image builds install from the hashed locks, and every test runs with --network none.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { sha256, writeTar, type Tree } from '../delivery/lib.ts';
import { pruned } from '../delivery/fetch-sources.ts';
import { build, run } from './sandbox.ts';

const HERE = import.meta.dir;
const argOf = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const SOURCES = resolve(argOf('--sources') ?? join(HERE, 'sources.json'));
const BASE = dirname(SOURCES);
export const FETCH_IMAGE = 'harness-eval/return-fetch:1';

/** Reads a tar written by git archive: regular files only; pax headers are applied, links and folders skipped. */
export function readGitTar(buf: Buffer): Tree {
  const tree: Tree = new Map();
  let off = 0, paxPath: string | null = null;
  while (off + 512 <= buf.length) {
    const h = buf.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const str = (a: number, l: number) => h.subarray(a, a + l).toString('utf8').replace(/\0[\s\S]*$/, '');
    const name = str(0, 100), prefix = str(345, 155);
    const size = parseInt(str(124, 12).trim() || '0', 8), mode = parseInt(str(100, 8).trim() || '0', 8), type = str(156, 1) || '0';
    const data = buf.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
    if (type === 'x') {
      const m = /\d+ path=([^\n]*)\n/.exec(data.toString('utf8'));
      paxPath = m ? m[1] : null;
      continue;
    }
    if (type !== '0') { paxPath = null; continue; }
    const path = paxPath ?? (prefix ? prefix + '/' + name : name);
    paxPath = null;
    tree.set(path, { data: Buffer.from(data), mode: mode & 0o111 ? 0o755 : 0o644 });
  }
  return tree;
}

function fetchTree(url: string, sha: string, out: string): Tree {
  const script = 'set -e; cd /tmp; git init -q r; cd r; git fetch -q --depth 1 "$0" "$1"; git archive --format=tar "$1" > /out/tree.tar';
  const r = run({ image: FETCH_IMAGE, network: true, user: process.getuid!() + ':' + process.getgid!(), mounts: [[out, '/out', 'rw']], cmd: ['bash', '-c', script, url, sha], timeoutS: 1800 });
  if (r.status !== 0) throw new Error('fetch of ' + url + '@' + sha + ' failed: ' + r.stderr.slice(-1000));
  return readGitTar(readFileSync(join(out, 'tree.tar')));
}

if (import.meta.main) {
  const arg = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
  build(FETCH_IMAGE, join(HERE, 'fetch'));
  const lock = arg('--lock');
  if (lock) {
    const script = 'set -e; pip install -q --no-cache-dir --require-hashes --target /tmp/uv -r /fetch/tools.lock; PYTHONPATH=/tmp/uv python3 -m uv pip compile --quiet --no-header --generate-hashes --python-version 3.12 --python-platform x86_64-manylinux_2_28 --no-cache /work/locks/"$0".in -o /work/locks/"$0".lock';
    const r = run({ image: FETCH_IMAGE, network: true, user: process.getuid!() + ':' + process.getgid!(), mounts: [[BASE, '/work', 'rw'], [join(HERE, 'fetch'), '/fetch', 'ro']], cmd: ['bash', '-c', script, lock], timeoutS: 1800 });
    if (r.status !== 0) throw new Error('lock compile failed: ' + r.stderr.slice(-2000));
    console.log('LOCK: ' + lock);
    process.exit(0);
  }
  const only = arg('--only');
  const s = JSON.parse(readFileSync(SOURCES, 'utf8'));
  mkdirSync(join(BASE, 'upstream'), { recursive: true });
  for (const task of s.tasks) {
    if (only && only !== task.slug && only !== task.repo) continue;
    const r = s.repos[task.repo];
    const globs = [...s.prune, ...(r.prune ?? [])].filter((g: string) => !(r.keep ?? []).includes(g));
    for (const which of ['c0', 'c1'] as const) {
      const sha = task[which];
      const name = 'upstream/' + task.repo + '-' + sha.slice(0, 12) + '.tar.gz';
      const tmp = mkdtempSync(join(tmpdir(), 'return-src-'));
      try {
        const full = fetchTree(r.url, sha, tmp);
        const tree: Tree = new Map([...full].filter(([p]) => !pruned(p, globs)).sort(([a], [b]) => (a < b ? -1 : 1)));
        if (!tree.has(r.license_file)) throw new Error(task.slug + ': licence file missing at ' + which);
        const gz = gzipSync(writeTar(tree, ''), { level: 9 });
        writeFileSync(join(BASE, name), gz);
        task[which + '_archive'] = name;
        task[which + '_archive_sha256'] = sha256(gz);
        console.log('SOURCE: ' + task.slug + ' ' + which + '=' + sha.slice(0, 12) + ' files=' + tree.size + ' bytes=' + gz.length);
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    }
  }
  writeFileSync(SOURCES, JSON.stringify(s, null, 1) + '\n');
}
