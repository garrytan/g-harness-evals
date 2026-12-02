// Long paths in sealed bundles and trial archives (internal-task): packTar writes a POSIX pax 'x' path header for a path ustar's
// name and prefix fields cannot hold (gbrain's 106-character managed-roots file names), unpackTar applies it and checks
// the path it sets, archives with no long path keep their bytes, trial-bundle caps count files and not pax headers, and
// export skips the links in a trial's state or workspace and refuses any other link in raw results.
import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { packTar, paxRecord, safeRelPath, sha256, unpackTar } from '../runner/heldout/sealed.ts';
import { packBundleArchive, readBundleArchive } from '../runner/archive.ts';
import { walk } from '../scripts/seal-heldout.ts';
import { rawEntries } from '../scripts/sealed/export.ts';

const tmps: string[] = [];
afterAll(() => { for (const d of tmps) rmSync(d, { recursive: true, force: true }); });
const scratch = () => { const d = mkdtempSync(join(tmpdir(), 'he-pax-t-')); tmps.push(d); return d; };
const enc = (s: string) => new TextEncoder().encode(s);
const text = (b: Uint8Array) => new TextDecoder().decode(b);

const MANAGED = 'gbrain/brain-after/.gbrain/persistence/managed-roots/' + '0f8fad5b-d9cb-469f-a165-70867728950e.' + 'ab'.repeat(32) + '.json';
const DEEP = Array.from({ length: 5 }, (_, i) => String(i).repeat(60)).join('/') + '/leaf.txt';

/** One raw header block, for archives packTar never writes. */
function rawHeader(name: string, type: string, size: number): Uint8Array {
  const h = new Uint8Array(512);
  const put = (s: string, at: number) => h.set(enc(s), at);
  put(name, 0); put('0000644\0', 100); put('0000000\0', 108); put('0000000\0', 116);
  put(size.toString(8).padStart(11, '0') + '\0', 124); put('00000000000\0', 136); put('        ', 148); put(type, 156); put('ustar\0', 257); put('00', 263);
  let sum = 0; for (const b of h) sum += b;
  put(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  return h;
}
const padded = (b: Uint8Array) => { const out = new Uint8Array(Math.ceil(b.length / 512) * 512); out.set(b); return out; };
const concat = (...parts: Uint8Array[]) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };
/** A pax 'x' header carrying the given record text, then one regular file named fallback with body x. */
const paxTar = (records: string, fallback = 'fallback.txt') => concat(rawHeader('PaxHeader/f', 'x', enc(records).length), padded(enc(records)), rawHeader(fallback, '0', 1), padded(enc('x')), new Uint8Array(1024));

describe('pax path headers', () => {
  test('a 106-character file name and a path over 255 characters round-trip, and other entries are unaffected', () => {
    expect(MANAGED.split('/').at(-1)!.length).toBe(106);
    expect(DEEP.length).toBeGreaterThan(255);
    const entries = [{ path: 'a/short.txt', data: enc('short') }, { path: MANAGED, data: enc('{"root":1}') }, { path: DEEP, data: enc('deep'), exec: true }];
    const tar = packTar(entries);
    expect(sha256(packTar([...entries].reverse()))).toBe(sha256(tar));
    expect(unpackTar(tar).map((e) => [e.path, text(e.data), e.exec === true])).toEqual([[DEEP, 'deep', true], ['a/short.txt', 'short', false], [MANAGED, '{"root":1}', false]]);
  });

  test('the ustar header after a pax header keeps a printable ASCII fallback name of at most 100 bytes', () => {
    const tar = packTar([{ path: MANAGED, data: enc('m') }]);
    expect(String.fromCharCode(tar[156]!)).toBe('x');
    const size = parseInt(text(tar.subarray(124, 135)), 8);
    expect(text(tar.subarray(512, 512 + size))).toBe(paxRecord('path', MANAGED));
    const next = tar.subarray(1024, 1536);
    expect(String.fromCharCode(next[156]!)).toBe('0');
    const field = (at: number, len: number) => text(next.subarray(at, at + len)).replace(/\0.*$/s, '');
    expect(field(0, 100)).toBe(MANAGED.split('/').at(-1)!.slice(0, 100));
    expect(field(345, 155)).toBe('gbrain/brain-after/.gbrain/persistence/managed-roots');
    expect(field(0, 100)).toMatch(/^[\x20-\x7e]{1,100}$/);
  });

  test('GNU tar reads the long paths packTar writes', () => {
    if (!Bun.which('tar')) return;
    const d = scratch();
    writeFileSync(join(d, 'b.tar'), packTar([{ path: MANAGED, data: enc('m') }, { path: DEEP, data: enc('d') }]));
    const r = spawnSync('tar', ['-tf', join(d, 'b.tar')], { encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(r.stdout.trim().split('\n').sort()).toEqual([DEEP, MANAGED].sort());
  });

  test('the record length counts its own digits across the 99 to 101 and 999 to 1001 boundaries', () => {
    for (const n of [88, 89, 90, 91, 92, 988, 989, 990, 991, 992]) {
      const r = paxRecord('path', 'p'.repeat(n));
      expect(Number(r.split(' ')[0])).toBe(enc(r).length);
    }
    expect(enc(paxRecord('path', 'p'.repeat(90))).length).toBe(99);
    expect(enc(paxRecord('path', 'p'.repeat(91))).length).toBe(101);
    expect(enc(paxRecord('path', 'p'.repeat(989))).length).toBe(999);
    expect(enc(paxRecord('path', 'p'.repeat(990))).length).toBe(1001);
    const pathOf = (n: number) => { let s = ''; while (s.length + 100 < n) s += 'p'.repeat(99) + '/'; return s + 'q'.repeat(n - s.length); };
    for (const n of [90, 91, 989, 990]) {
      expect(pathOf(n).length).toBe(n);
      expect(unpackTar(paxTar(paxRecord('path', pathOf(n))))[0]!.path).toBe(pathOf(n));
    }
  });

  test('the path a pax header sets is checked after it replaces the header name', () => {
    for (const p of ['../escape.txt', '/etc/passwd', 'a/../../b', 'a//b', './a', 'a\0b', 'a\x01b', 'a\\b', 'caf\u00e9.txt', 'x'.repeat(241), ('y'.repeat(99) + '/').repeat(10) + 'z'.repeat(25)]) {
      expect(() => unpackTar(paxTar(paxRecord('path', p)))).toThrow(/unsafe path/);
    }
    expect(unpackTar(paxTar(paxRecord('path', 'ok/name.txt'), '../fallback'))[0]!.path).toBe('ok/name.txt');
  });

  test('a bundle path is at most 1024 characters with no segment over 240, so release and every extractor can write it', () => {
    expect(safeRelPath('x'.repeat(240))).toBe(true);
    expect(safeRelPath('x'.repeat(241))).toBe(false);
    expect(safeRelPath(('y'.repeat(99) + '/').repeat(10) + 'z'.repeat(24))).toBe(true);
    expect(safeRelPath(('y'.repeat(99) + '/').repeat(10) + 'z'.repeat(25))).toBe(false);
    expect(() => packTar([{ path: ('y'.repeat(99) + '/').repeat(10) + 'z'.repeat(25), data: enc('x') }])).toThrow(/unsafe path/);
  });

  test('trial-bundle caps count files and their bytes, not pax headers', () => {
    const e = { path: MANAGED, data: Uint8Array.of(1) };
    expect(readBundleArchive(packBundleArchive([e]), { maxEntries: 1, maxBytes: 1 })).toEqual([e]);
    expect(() => readBundleArchive(packBundleArchive([e, { path: 'b.txt', data: Uint8Array.of(2) }]), { maxEntries: 1, maxBytes: 10 })).toThrow(/more than 1 files/);
    const twelve = Array.from({ length: 12 }, (_, i) => ({ path: 'p'.repeat(106) + String(i).padStart(2, '0'), data: Uint8Array.of(i) }));
    expect(readBundleArchive(packBundleArchive(twelve), { maxEntries: 12, maxBytes: 12 })).toEqual(twelve);
    const longest = Array.from({ length: 3 }, (_, i) => ({ path: ('q'.repeat(99) + '/').repeat(10) + 'r'.repeat(23) + i, data: Uint8Array.of(i) }));
    expect(readBundleArchive(packBundleArchive(longest), { maxEntries: 3, maxBytes: 3 })).toEqual(longest);
  });

  test('the trial-bundle header scan refuses two pax headers in a row or an oversized one before walking the rest', () => {
    const empty = rawHeader('PaxHeader/f', 'x', 0);
    expect(() => readBundleArchive(gzipSync(concat(empty, empty, new Uint8Array(1024))), { maxEntries: 1, maxBytes: 1 })).toThrow(/two pax headers in a row/);
    expect(() => readBundleArchive(gzipSync(concat(rawHeader('PaxHeader/f', 'x', 8193), new Uint8Array(8704), new Uint8Array(1024))), { maxEntries: 1, maxBytes: 1 })).toThrow(/over 8192 bytes/);
  });

  test('malformed, oversized, repeated, dangling and unsupported pax headers are refused', () => {
    const good = paxRecord('path', 'a.txt');
    expect(() => unpackTar(paxTar(good.replace(/^\d+/, (d) => String(Number(d) + 1))))).toThrow(/malformed pax/);
    expect(() => unpackTar(paxTar('5 path=a.txt\n'))).toThrow(/malformed pax/);
    expect(() => unpackTar(paxTar('path=a.txt\n'))).toThrow(/malformed pax/);
    expect(() => unpackTar(paxTar(good + good))).toThrow(/sets path twice/);
    for (const key of ['size', 'linkpath', 'GNU.sparse.map', 'hdrcharset']) expect(() => unpackTar(paxTar(good + paxRecord(key, '1')))).toThrow(/never uses/);
    expect(unpackTar(paxTar(paxRecord('mtime', '0') + good))[0]!.path).toBe('a.txt');
    expect(() => unpackTar(paxTar(paxRecord('uid', '0') + paxRecord('uid', '0') + good))).toThrow(/sets a key twice/);
    const bom = '\ufeff';
    expect(() => unpackTar(paxTar(paxRecord(bom + 'path', 'a.txt'), 'dup.txt'))).toThrow(/never uses/);
    expect(() => unpackTar(paxTar(bom + good))).toThrow(/malformed pax/);
    expect(() => unpackTar(paxTar('', bom + 'a.txt'))).toThrow(/unsafe path/);
    const big = 'a/'.repeat(4100) + 'b';
    expect(() => unpackTar(paxTar(paxRecord('path', big)))).toThrow(/cap/);
    const dangling = concat(rawHeader('PaxHeader/f', 'x', enc(good).length), padded(enc(good)), new Uint8Array(1024));
    expect(() => unpackTar(dangling)).toThrow(/no entry after it/);
    const twice = concat(rawHeader('PaxHeader/f', 'x', enc(good).length), padded(enc(good)), paxTar(good));
    expect(() => unpackTar(twice)).toThrow(/two pax headers/);
    const truncated = concat(rawHeader('PaxHeader/f', 'x', 600), padded(enc(good)));
    expect(() => unpackTar(truncated)).toThrow(/truncated/);
    const global = concat(rawHeader('PaxHeader/g', 'g', enc(good).length), padded(enc(good)), rawHeader('a.txt', '0', 1), padded(enc('x')), new Uint8Array(1024));
    expect(() => unpackTar(global)).toThrow(/not a regular file/);
    const one = paxTar(paxRecord('path', 'dup.txt'));
    expect(() => unpackTar(concat(one.subarray(0, one.length - 1024), one))).toThrow(/duplicate/);
  });

  test('archives whose paths fit ustar keep their bytes and unpack as before', () => {
    const entries = [
      { path: 'a/one.txt', data: enc('one') },
      { path: 'x'.repeat(100), data: enc('hundred') },
      { path: 'a/' + 'x'.repeat(120) + '/y.txt', data: enc('long') },
      { path: 'p/'.repeat(70) + 'z'.repeat(100), data: enc('split'), exec: true },
      { path: 'tasks/multiuser/s/heldout/t1/task.toml', data: new Uint8Array(1500).fill(65) },
    ];
    const tar = packTar(entries);
    expect(sha256(tar)).toBe('40ed3b975b147d4beaa24d07488283b4350905518721b995c12ada12c03ff98f');
    for (let at = 0; at < tar.length; at += 512) expect(tar[at + 156] === 'x'.charCodeAt(0) && text(tar.subarray(at + 257, at + 262)) === 'ustar').toBe(false);
    expect(unpackTar(tar).map((e) => e.path)).toEqual([...entries].map((e) => e.path).sort());
  });
});

describe('raw results for export', () => {
  const TRIAL = 'trials/cell/task/r1';
  const MANAGED_RAW = `${TRIAL}/${MANAGED}`;
  const rawDir = () => {
    const raw = scratch();
    writeFileSync(join(raw, 'trials.jsonl'), '');
    mkdirSync(join(raw, MANAGED_RAW, '..'), { recursive: true });
    writeFileSync(join(raw, MANAGED_RAW), '{"root":1}');
    for (const d of ['state/codex/tmp/arg0', 'workspace/plugin-skills']) mkdirSync(join(raw, TRIAL, d), { recursive: true });
    symlinkSync('/opt/harness/lib/codex', join(raw, TRIAL, 'state/codex/tmp/arg0/apply_patch'));
    symlinkSync('/usr/local/lib/skills', join(raw, TRIAL, 'workspace/plugin-skills/skill'));
    return raw;
  };

  test('dangling links in a trial\'s state and workspace are skipped and a 106-character gbrain file name packs and unpacks', () => {
    const raw = rawDir();
    const entries = rawEntries(raw);
    expect(entries.map((e) => e.path).sort()).toEqual(['trials.jsonl', MANAGED_RAW]);
    expect(unpackTar(packTar(entries)).map((e) => [e.path, text(e.data)])).toEqual([['trials.jsonl', ''], [MANAGED_RAW, '{"root":1}']]);
  });

  test('FIFO pipes and Unix sockets under a trial\'s state directory are skipped without error', () => {
    const raw = rawDir();
    const stateTmp = join(raw, TRIAL, 'state', 'tmp');
    mkdirSync(stateTmp, { recursive: true });
    expect(spawnSync('mkfifo', [join(stateTmp, 'pipe.fifo')]).status).toBe(0);
    expect(spawnSync('python3', ['-c', 'import socket,sys; s=socket.socket(socket.AF_UNIX); s.bind(sys.argv[1])', join(stateTmp, 'ipc.sock')]).status).toBe(0);
    const entries = rawEntries(raw);
    expect(entries.map((e) => e.path).sort()).toEqual(['trials.jsonl', MANAGED_RAW]);
  });

  test('return/baseline-state snapshots are pruned without descending, while sibling return artifacts and a task named baseline-state stay archived', () => {
    const raw = rawDir();
    const outside = scratch();
    writeFileSync(join(outside, 'tool-bin'), 'binary');
    const retDir = join(raw, TRIAL, 'return');
    const baseline = join(retDir, 'baseline-state');
    const locked = join(baseline, 'home', 'unreadable');
    mkdirSync(join(baseline, 'home', '.local', 'bin'), { recursive: true });
    mkdirSync(locked, { recursive: true });
    writeFileSync(join(retDir, 'return.json'), '{"sessions":[]}');
    writeFileSync(join(baseline, 'home', '.local', 'bin', 'cached-file'), 'snapshot');
    symlinkSync('/nonexistent/runtime/tool', join(baseline, 'home', '.local', 'bin', 'dangling-tool'));
    symlinkSync(join(outside, 'tool-bin'), join(baseline, 'home', '.local', 'bin', 'live-tool'));
    // Scripted 5-segment trial root (trials/<cell>/<task>/<script>/r<n>/return/baseline-state) is pruned too.
    const scripted = 'trials/cell/task/s1/r1';
    mkdirSync(join(raw, scripted, 'return', 'baseline-state', 'home'), { recursive: true });
    writeFileSync(join(raw, scripted, 'return', 'return.json'), '{"scripted":true}');
    writeFileSync(join(raw, scripted, 'return', 'baseline-state', 'home', 'snap'), 'x');
    // A task literally named baseline-state keeps its receipts; only its own return/baseline-state is skipped.
    const namedTask = 'trials/cell/baseline-state/r1';
    mkdirSync(join(raw, namedTask, 'return', 'baseline-state'), { recursive: true });
    writeFileSync(join(raw, namedTask, 'turns.jsonl'), '{"turn":1}\n');
    writeFileSync(join(raw, namedTask, 'return', 'return.json'), '{"named":true}');
    writeFileSync(join(raw, namedTask, 'return', 'baseline-state', 'snap'), 'drop');
    chmodSync(locked, 0o000);
    try {
      const entries = rawEntries(raw);
      expect(entries.map((e) => e.path).sort()).toEqual([
        `${namedTask}/return/return.json`,
        `${namedTask}/turns.jsonl`,
        MANAGED_RAW,
        `${TRIAL}/return/return.json`,
        `${scripted}/return/return.json`,
        'trials.jsonl',
      ].sort());
    } finally {
      chmodSync(locked, 0o755);
    }
  });

  test('a link export would have to archive is refused, live or dangling, and never followed', () => {
    const outside = scratch();
    writeFileSync(join(outside, 'trials.jsonl'), '{"trial":1}\n');
    const linked = rawDir();
    rmSync(join(linked, 'trials.jsonl'));
    symlinkSync(join(outside, 'trials.jsonl'), join(linked, 'trials.jsonl'));
    expect(() => rawEntries(linked)).toThrow(/HE-SEALED-007 raw results hold a symbolic link outside a trial's state or workspace/);
    const pending = rawDir();
    mkdirSync(join(outside, 'staging'));
    symlinkSync(join(outside, 'staging'), join(pending, 'export-pending'));
    expect(() => rawEntries(pending)).toThrow(/symbolic link outside/);
    const dangling = rawDir();
    symlinkSync('/nonexistent/view', join(dangling, TRIAL, 'gbrain', 'linked.json'));
    expect(() => rawEntries(dangling)).toThrow(/symbolic link outside/);
    const err = (() => { try { rawEntries(dangling); return ''; } catch (e) { return (e as Error).message; } })();
    expect(err).not.toContain('linked.json');
    const retSibling = rawDir();
    mkdirSync(join(retSibling, TRIAL, 'return'), { recursive: true });
    symlinkSync('/nonexistent/return-secret', join(retSibling, TRIAL, 'return', 'linked-return.json'));
    expect(() => rawEntries(retSibling)).toThrow(/HE-SEALED-007 raw results hold a symbolic link outside a trial's state or workspace/);
    const topBaseline = rawDir();
    mkdirSync(join(topBaseline, 'baseline-state'), { recursive: true });
    symlinkSync('/nonexistent/top', join(topBaseline, 'baseline-state', 'link'));
    expect(() => rawEntries(topBaseline)).toThrow(/HE-SEALED-007 raw results hold a symbolic link outside a trial's state or workspace/);
  });
});

describe('walk', () => {
  test('with onLink, every live or dangling link goes to it and is never followed; without it, a live file link resolves as before', () => {
    const d = scratch();
    const outside = scratch();
    writeFileSync(join(outside, 'secret.txt'), 'outside');
    mkdirSync(join(outside, 'dir'));
    writeFileSync(join(outside, 'dir', 'inner.txt'), 'outside');
    mkdirSync(join(d, 'sub', 'deeper'), { recursive: true });
    writeFileSync(join(d, 'a.txt'), 'a');
    writeFileSync(join(d, 'sub', 'b.txt'), 'b');
    writeFileSync(join(d, 'sub', 'deeper', 'c.txt'), 'c');
    symlinkSync(join(d, 'missing'), join(d, 'dangling'));
    symlinkSync(join(outside, 'secret.txt'), join(d, 'sub', 'live-file'));
    symlinkSync(join(outside, 'dir'), join(d, 'sub', 'live-dir'));
    symlinkSync('b.txt', join(d, 'sub', 'relative'));
    const links: string[] = [];
    expect(walk(d, (p) => links.push(p.slice(d.length + 1))).map((p) => p.slice(d.length + 1))).toEqual(['a.txt', 'sub/b.txt', 'sub/deeper/c.txt']);
    expect(links).toEqual(['dangling', 'sub/live-dir', 'sub/live-file', 'sub/relative']);
    rmSync(join(d, 'dangling'));
    expect(walk(d).map((p) => p.slice(d.length + 1))).toEqual(['a.txt', 'sub/b.txt', 'sub/deeper/c.txt', 'sub/live-file', 'sub/relative']);
  });

  test('with skipDir, matching directories are pruned before readdirSync without visiting children or links inside them', () => {
    const d = scratch();
    const pruned = join(d, 'pruned');
    const kept = join(d, 'kept');
    mkdirSync(join(pruned, 'nested'), { recursive: true });
    mkdirSync(kept, { recursive: true });
    writeFileSync(join(kept, 'ok.txt'), 'ok');
    writeFileSync(join(pruned, 'nested', 'skip.txt'), 'skip');
    symlinkSync('/nonexistent/inside-pruned', join(pruned, 'nested', 'link'));
    chmodSync(pruned, 0o000);
    try {
      const links: string[] = [];
      const seen = walk(d, (p) => links.push(p), (p) => p === pruned);
      expect(seen.map((p) => p.slice(d.length + 1))).toEqual(['kept/ok.txt']);
      expect(links).toEqual([]);
    } finally {
      chmodSync(pruned, 0o755);
    }
  });
});
