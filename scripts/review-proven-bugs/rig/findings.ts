// The findings list every review-proven-bugs session ends with (findings-suffix.txt), its parser, and the normaliser that
// anchors each finding to head lines (plan decision F).
//
// parseFindings reads the last fenced json block of the session's final assistant text, with the fence reader vendored
// in scripts/review-bugs/rig-findings.ts (gstack-evals src/trial/review/findings.ts, MIT), and returns one outcome:
//   findings   a JSON array whose items each name a file and a claim, possibly empty (an empty array is a real zero)
//   missing    no fenced json block in the final text
//   malformed  the last json block does not parse, is not an array, or an item has no file, no claim or an unreadable
//              blocking or lines value
// missing and malformed are the "unparseable" gap (gaps.ts). An item may be lenient where the meaning is plain: blocking
// as yes/no, true/false or y/n; lines as "12-20", "12", 12, [12, 20], {start, end} or the start_line/end_line or line
// fields the older rig asked for.
//
// normalise maps each finding to head lines of the unit repo (head = the PR's head commit):
//   file   ./, a/ and b/ prefixes, the container work paths and a leading / come off; a path the head tree lacks is
//          matched by its unique suffix among the tree's files, else it stays unresolved
//   lines  kept when the range lies inside the head file and the quote, if any, is found within 3 lines of it
//   quote  when the range is missing, outside the file, or the quote is not near it: the head line holding the quote
//          (whitespace collapsed), nearest to the given start when it occurs more than once
//   diff_position  when the range is outside the file and no quote matches: the number read as a GitHub diff position
//          (lines counted from 1 after the file's first @@ header in git diff base...head), mapped to the head line of that
//          added or context line
// anchor says which rule placed it: lines, quote, diff_position, file_only (a resolved file and no usable range) or
// unanchored (no resolved file).
import { spawnSync } from 'node:child_process';
import { fencedBlocks } from '../../review-bugs/rig-findings.ts';

export interface RawFinding { file: string; start: number | null; end: number | null; quote: string | null; blocking: boolean; claim: string }
export type ParseOutcome =
  | { kind: 'findings'; findings: RawFinding[] }
  | { kind: 'missing' }
  | { kind: 'malformed'; reason: string };

const YES = new Set(['yes', 'y', 'true']);
const NO = new Set(['no', 'n', 'false']);

function readBlocking(v: unknown): boolean | null {
  if (typeof v === 'boolean') return v;
  if (typeof v !== 'string') return null;
  const s = v.trim().toLowerCase();
  return YES.has(s) ? true : NO.has(s) ? false : null;
}

const whole = (v: unknown): number | null => {
  const n = typeof v === 'string' && /^\s*\d+\s*$/.test(v) ? Number(v) : v;
  return Number.isSafeInteger(n) && (n as number) >= 1 ? (n as number) : null;
};

/** A line range from any of the shapes the suffix or the older rig asked for; undefined when present but unreadable. */
export function readLines(f: Record<string, unknown>): { start: number | null; end: number | null } | undefined {
  const v = f.lines ?? f.line_range ?? null;
  let start: number | null = null, end: number | null = null;
  if (v !== null) {
    if (typeof v === 'number' || (typeof v === 'string' && /^\s*\d+\s*$/.test(v))) start = end = whole(v);
    else if (typeof v === 'string') {
      const m = /^\s*L?(\d+)\s*(?:-|–|to|:|\.\.)\s*L?(\d+)\s*$/i.exec(v);
      if (!m) return undefined;
      start = Number(m[1]); end = Number(m[2]);
    } else if (Array.isArray(v) && v.length >= 1 && v.length <= 2) { start = whole(v[0]); end = whole(v[v.length - 1]); }
    else if (v && typeof v === 'object') { const o = v as Record<string, unknown>; start = whole(o.start); end = whole(o.end ?? o.start); }
    else return undefined;
    if (start === null || end === null) return undefined;
  } else {
    start = whole(f.start_line ?? f.line ?? null);
    end = whole(f.end_line ?? null) ?? start;
    if ((f.start_line ?? f.line ?? null) !== null && start === null) return undefined;
  }
  if (start !== null && end !== null && end < start) [start, end] = [end, start];
  return { start, end };
}

export function parseFindings(finalText: string): ParseOutcome {
  const block = fencedBlocks(finalText).filter((b) => b.info.toLowerCase() === 'json').at(-1);
  if (!block) return { kind: 'missing' };
  let value: unknown;
  try { value = JSON.parse(block.body); } catch (e) { return { kind: 'malformed', reason: 'the json block does not parse: ' + (e as Error).message }; }
  if (!Array.isArray(value)) return { kind: 'malformed', reason: 'the json block is not an array' };
  const findings: RawFinding[] = [];
  for (const [i, item] of value.entries()) {
    const at = 'item ' + i;
    if (item === null || typeof item !== 'object' || Array.isArray(item)) return { kind: 'malformed', reason: at + ' is not an object' };
    const f = item as Record<string, unknown>;
    if (typeof f.file !== 'string' || !f.file.trim()) return { kind: 'malformed', reason: at + ': file is not a path' };
    if (typeof f.claim !== 'string' || !f.claim.trim()) return { kind: 'malformed', reason: at + ': claim is not text' };
    const blocking = readBlocking(f.blocking);
    if (blocking === null) return { kind: 'malformed', reason: at + ': blocking is not yes or no' };
    const lines = readLines(f);
    if (lines === undefined) return { kind: 'malformed', reason: at + ': lines is not a line range' };
    const quote = typeof f.quote === 'string' && f.quote.trim() ? f.quote : null;
    findings.push({ file: f.file.trim(), start: lines.start, end: lines.end, quote, blocking, claim: f.claim.trim() });
  }
  return { kind: 'findings', findings };
}

// ---- normaliser -------------------------------------------------------------------------------------------------------

export type Anchor = 'lines' | 'quote' | 'diff_position' | 'file_only' | 'unanchored';
export interface Finding extends RawFinding { path: string | null; head_start: number | null; head_end: number | null; anchor: Anchor; note: string | null }

/** What the normaliser reads from the unit repo. */
export interface HeadView { files: readonly string[]; read(path: string): string | null; diff(path: string): string | null }

export const WORK_PREFIXES = ['/workspace/', '/root/workspace/repo/', '/root/workspace/', '/home/user/workspace/'];

export function resolvePath(file: string, files: readonly string[]): string | null {
  let p = file.trim().replace(/^`|`$/g, '');
  for (const w of WORK_PREFIXES) if (p.startsWith(w)) p = p.slice(w.length);
  p = p.replace(/:\d+(?:-\d+)?$/, '');
  while (p.startsWith('./')) p = p.slice(2);
  if (/^[ab]\//.test(p) && !files.includes(p)) p = p.slice(2);
  p = p.replace(/^\/+/, '');
  if (files.includes(p)) return p;
  const tail = files.filter((f) => f.endsWith('/' + p));
  return tail.length === 1 ? tail[0]! : null;
}

const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

/** 1-based head lines holding the quote (whitespace collapsed); a quote of several lines matches on its first line. */
export function quoteLines(text: string, quote: string): number[] {
  const q = squash(quote.split(/\r?\n/).find((l) => l.trim()) ?? '');
  if (q.length < 4) return [];
  return text.split('\n').flatMap((l, i) => (squash(l).includes(q) ? [i + 1] : []));
}

/** The head line of a GitHub diff position in one file's unified diff, or null for a removed line, a header or past the end. */
export function diffPositionLine(diff: string, position: number): number | null {
  const lines = diff.split('\n');
  const first = lines.findIndex((l) => l.startsWith('@@'));
  if (first < 0) return null;
  let head = 0, pos = 0;
  for (let i = first; i < lines.length; i++) {
    const l = lines[i]!;
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l);
    if (h) { head = Number(h[1]); if (i > first) pos++; if (pos === position) return null; continue; }
    if (l.startsWith('\\')) continue;
    pos++;
    if (l.startsWith('-')) { if (pos === position) return null; continue; }
    if (pos === position) return head;
    head++;
  }
  return null;
}

export function normalise(f: RawFinding, view: HeadView): Finding {
  const path = resolvePath(f.file, view.files);
  const base = { ...f, path };
  if (path === null) return { ...base, head_start: null, head_end: null, anchor: 'unanchored', note: 'no file ' + JSON.stringify(f.file) + ' at head' };
  const text = view.read(path) ?? '';
  const count = text.endsWith('\n') ? text.split('\n').length - 1 : text.split('\n').length;
  const nearest = (hits: number[], to: number | null) => hits.reduce((a, b) => (to !== null && Math.abs(b - to) < Math.abs(a - to) ? b : a));
  const hits = f.quote ? quoteLines(text, f.quote) : [];
  const inFile = f.start !== null && f.end !== null && f.end <= count;
  if (inFile && (!f.quote || hits.some((h) => h >= f.start! - 3 && h <= f.end! + 3) || !hits.length))
    return { ...base, head_start: f.start, head_end: f.end, anchor: 'lines', note: f.quote && !hits.length ? 'quote not found at head' : null };
  if (hits.length) {
    const at = nearest(hits, f.start);
    const span = f.start !== null && f.end !== null ? f.end - f.start : 0;
    return { ...base, head_start: at, head_end: Math.min(at + span, count), anchor: 'quote', note: f.start === null ? null : 'range ' + f.start + '-' + f.end + (inFile ? ' does not hold the quote' : ' is outside the file (' + count + ' lines)') };
  }
  if (f.start !== null) {
    const diff = view.diff(path);
    const a = diff ? diffPositionLine(diff, f.start) : null;
    const b = diff && f.end !== null ? diffPositionLine(diff, f.end) : null;
    if (a !== null) return { ...base, head_start: a, head_end: b !== null && b >= a ? b : a, anchor: 'diff_position', note: 'range ' + f.start + '-' + f.end + ' read as diff positions' };
  }
  return { ...base, head_start: null, head_end: null, anchor: 'file_only', note: f.start === null ? 'no line range' : 'range ' + f.start + '-' + f.end + ' is outside the file (' + count + ' lines) and matched no diff position' };
}

/** A HeadView over a git work tree: files and text at head, and git diff base...head per file with no context lines
 *  beyond git's default 3. */
export function gitHeadView(repo: string, base: string, head = 'HEAD'): HeadView {
  const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: process.env.HOME ?? '/tmp' };
  const git = (...args: string[]) => { const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', env, maxBuffer: 1 << 28 }); return r.status === 0 ? r.stdout : null; };
  const files = (git('ls-tree', '-r', '--name-only', '-z', head) ?? '').split('\0').filter(Boolean);
  const cache = new Map<string, string | null>();
  return {
    files,
    read: (p) => { if (!cache.has(p)) cache.set(p, git('show', head + ':' + p)); return cache.get(p)!; },
    diff: (p) => git('diff', '--no-color', '--no-ext-diff', base + '...' + head, '--', p),
  };
}
