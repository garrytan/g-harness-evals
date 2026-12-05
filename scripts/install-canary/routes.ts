// internal-task: gbrain's install route for each harness, read from INSTALL_FOR_AGENTS.md at the tag under test. This file holds
// selectors, never commands: a marker in the doc and the fenced block after it (or an inline command the doc names), so the
// canary runs what the doc at that tag tells an agent to run. Selectors resolve in 3-tier priority:
//   1. stable HTML comment markers (<!-- install-canary:<id> -->), supporting fenced blocks or inline backtick commands
//   2. D8 layout (v0.60.803.0+) headings and compact inline bullets
//   3. pre-D8 layout (v0.60.761.0 and earlier) for historical tag checks
// Each selector's baseline sha256 is recorded in EXPECTED so a changed block is reported (doc_route: changed); a missing
// route part makes the run INCOMPLETE.
import { createHash } from 'node:crypto';

export type Harness = 'claude-code' | 'codex' | 'openclaw' | 'hermes';
export const HARNESSES: Harness[] = ['claude-code', 'codex', 'openclaw', 'hermes'];
export type Step = 'bun' | 'binary' | 'setup';

/** One way to find a route part in the doc:
 *  - kind 'marker': an HTML comment marker (<!-- install-canary:<id> -->) followed by a fenced block or inline backtick command
 *  - kind 'inline-backtick': an inline backtick command on the same line after marker
 *  - inline: a fixed command the doc names in prose when marker is present (pre-block OpenClaw)
 *  - default: the nth fenced block after marker before the next Markdown heading */
export interface Selector { id: string; marker: string; nth?: number; inline?: string; kind?: 'marker' | 'inline-backtick' }
/** A route part: the first selector that yields commands from the doc wins (an explicit Tier 1 marker is authoritative). */
export interface Part { name: string; alternatives: Selector[] }

export const BUN: Part = { name: 'bun-default', alternatives: [
  { id: 'marker:step1-default', marker: '<!-- install-canary:step1-default -->', kind: 'marker' },
  { id: 'step1-default-d8', marker: '**Default (Bun 1.4.4+' },
  { id: 'step1-default', marker: 'Default path (Bun' },
] };
export const SETUP_CC: Part = { name: 'setup', alternatives: [
  { id: 'marker:step3-claude-code-codex', marker: '<!-- install-canary:step3-claude-code-codex -->', kind: 'marker' },
  { id: 'step3-claude-code-codex-d8', marker: '**Claude Code or Codex**' },
  { id: 'step3-claude-code-codex', marker: '**If you are Claude Code or Codex**' },
] };
export const INIT: Part = { name: 'init', alternatives: [
  { id: 'marker:step3-otherwise', marker: '<!-- install-canary:step3-otherwise -->', kind: 'marker' },
  { id: 'step3-otherwise-d8', marker: '**Other harnesses:**', kind: 'inline-backtick' },
  { id: 'step3-otherwise', marker: '## Step 3: Create the Brain', nth: 1 },
] };
export const HERMES_BINARY: Part = { name: 'release-binary', alternatives: [
  { id: 'marker:release-binary', marker: '<!-- install-canary:release-binary -->', kind: 'marker' },
  { id: 'release-binary', marker: '<a id="release-binary"></a>' },
] };
export const HERMES_REGISTER: Part = { name: 'register', alternatives: [
  { id: 'marker:if-hermes', marker: '<!-- install-canary:if-hermes -->', kind: 'marker' },
  { id: 'if-hermes-d8', marker: '- **Hermes:**', kind: 'inline-backtick' },
  { id: 'if-hermes', marker: '**If you are Hermes:**' },
] };
export const OPENCLAW_REGISTER: Part = { name: 'register', alternatives: [
  { id: 'marker:if-openclaw', marker: '<!-- install-canary:if-openclaw -->', kind: 'marker' },
  { id: 'if-openclaw-d8', marker: '- **OpenClaw:**' },
  { id: 'if-openclaw', marker: '**If you are OpenClaw:**' },
  { id: 'inline-setup-openclaw', marker: 'per-turn rule that `gbrain setup openclaw` installs', inline: 'gbrain setup openclaw' },
] };

/** Baseline block sha256s: v0.60.806.0 (D8 + HTML marker baselines), v0.60.761.0 (pre-D8), and inline OpenClaw at v0.60.757.0. */
export const EXPECTED: Record<string, string> = {
  // Tier 1 HTML comment markers (pinned to v0.60.806.0 commands)
  'marker:step1-default': 'd06f4b4e271a4dbfa0002c5c11475c47aa55a0251596419a4f3f0989845f6be3',
  'marker:step3-claude-code-codex': '14ca41730c07288cd1308ab08c94b076862d0827ab6c6fec14e360070d025c00',
  'marker:step3-otherwise': 'c4755ac20b6eb644818215f596fc262d4896afc82f9f4084e684c1f0ef3eec71',
  'marker:release-binary': '816995ace84a42b3a859f652a9f19368288ca1347289f8e830b26b313e28dce7',
  'marker:if-hermes': '663f1aef8b0578c3403965c1bae21457ba0d7ab1617a2ca20e2b5606999fecc2',
  'marker:if-openclaw': 'ca9b52e9ada882b422b2fa50edd41f794f6b4ac2b07321396689cad54455e988',
  // Tier 2 D8 layout (v0.60.803.0-v0.60.806.0)
  'step1-default-d8': 'd06f4b4e271a4dbfa0002c5c11475c47aa55a0251596419a4f3f0989845f6be3',
  'step3-claude-code-codex-d8': '14ca41730c07288cd1308ab08c94b076862d0827ab6c6fec14e360070d025c00',
  'step3-otherwise-d8': 'c4755ac20b6eb644818215f596fc262d4896afc82f9f4084e684c1f0ef3eec71',
  'if-hermes-d8': '663f1aef8b0578c3403965c1bae21457ba0d7ab1617a2ca20e2b5606999fecc2',
  'if-openclaw-d8': 'ca9b52e9ada882b422b2fa50edd41f794f6b4ac2b07321396689cad54455e988',
  // Tier 3 pre-D8 layout (v0.60.761.0 and earlier)
  'step1-default': 'ae568b42c72c2e56cbc5ecbc33c87673018622a46a742ca0f6059e52a122b5fa',
  'step3-claude-code-codex': '9677ca624dbe6a55fa9e118230e17dd830c47ab88a782b44eeeb5d285ba2128c',
  'step3-otherwise': 'adbb6a5df33f7d9d35e1ce9c8051e603848d39390e19f5f0e59b404384ad78fa',
  'release-binary': '816995ace84a42b3a859f652a9f19368288ca1347289f8e830b26b313e28dce7',
  'if-hermes': '663f1aef8b0578c3403965c1bae21457ba0d7ab1617a2ca20e2b5606999fecc2',
  'if-openclaw': 'c64549b503764d2c6d0d9c1b9f85f2dd5612ffdb8a50e9687c5a3e927357f13d',
  'inline-setup-openclaw': '95cc1bc489b19577335d40fa3bcac2a6be1fe2799408e7956c15d9414a836de0',
};

const HEADING_RE = /^[ ]{0,3}#{1,6}(?:\s|$)/;
const CANARY_MARKER_RE = /<!--\s*install-canary:[^>]+-->/;
const FENCE_OPEN_RE = /^([ \t]*)(`{3,})(?:bash|sh|shell)?[ \t]*$/i;
const ANCHOR_ONLY_RE = /^\s*<a\s+[^>]*>\s*<\/a>\s*$/i;
const HTML_COMMENT_ONLY_RE = /^\s*<!--.*-->\s*$/;
const LIST_ITEM_INDENT_RE = /^([ ]*)(?:[-*+]|\d+\.)\s/;
const BLOCK_INTRO_RE = /:(?:\*{1,2}|_{1,2})?\s*$/;

interface FenceState { bq: number; char: '`' | '~'; len: number }

function parseFenceOpen(line: string): FenceState | null {
  const m = /^([ \t]*(?:>[ \t]*)*)[ \t]*(`{3,}|~{3,})(.*)$/.exec(line);
  if (!m) return null;
  const char = m[2]![0] as '`' | '~';
  if (char === '`' && m[3]!.includes('`')) return null;
  const bq = (m[1]!.match(/>/g) ?? []).length;
  return { bq, char, len: m[2]!.length };
}

function isFenceClose(line: string, open: FenceState): boolean {
  const m = /^([ \t]*(?:>[ \t]*)*)[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(line);
  if (!m) return false;
  const bq = (m[1]!.match(/>/g) ?? []).length;
  return bq >= open.bq && m[2]![0] === open.char && m[2]!.length >= open.len;
}

/** Finds an HTML comment marker outside fenced code blocks (backticks/tildes of any length >= 3, including blockquoted fences),
 *  multi-line HTML comments, and inline backtick code spans (allowing optional spaces inside `<!-- ... -->`). */
export function findHtmlMarker(doc: string, marker: string): { index: number; length: number } | null {
  const m = /^<!--\s*install-canary:([^\s>]+)\s*-->$/.exec(marker);
  const re = m ? new RegExp('<!--\\s*install-canary:' + m[1]!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*-->') : null;
  let offset = 0;
  let fence: FenceState | null = null;
  let inComment = false;
  for (const rawLine of doc.split('\n')) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (fence) {
      const lineBq = (/^[ \t]*(?:>[ \t]*)*/.exec(line)![0].match(/>/g) ?? []).length;
      if (fence.bq > 0 && lineBq < fence.bq) {
        fence = null;
      } else {
        if (isFenceClose(line, fence)) fence = null;
        offset += rawLine.length + 1;
        continue;
      }
    }
    let workLine = line;
    if (inComment) {
      const closeAt = workLine.indexOf('-->');
      if (closeAt < 0) { offset += rawLine.length + 1; continue; }
      inComment = false;
      workLine = ' '.repeat(closeAt + 3) + workLine.slice(closeAt + 3);
    }
    const opened = parseFenceOpen(workLine);
    if (opened) {
      fence = opened;
      offset += rawLine.length + 1;
      continue;
    }
    const unquoted = workLine.replace(/`+[^`\r\n]*`+/g, (s) => ' '.repeat(s.length));
    if (re) {
      const hit = re.exec(unquoted);
      if (hit) return { index: offset + hit.index, length: hit[0].length };
    } else {
      const idx = unquoted.indexOf(marker);
      if (idx >= 0) return { index: offset + idx, length: marker.length };
    }
    const openAt = unquoted.lastIndexOf('<!--');
    if (openAt >= 0 && unquoted.indexOf('-->', openAt + 4) < 0) inComment = true;
    offset += rawLine.length + 1;
  }
  return null;
}

/** Hermes's release-binary route exists in the doc from v0.60.757.0; before that the doc sends Hermes down the Bun route. */
export const hasReleaseBinary = (doc: string) => HERMES_BINARY.alternatives.some((s) =>
  s.kind === 'marker' ? findHtmlMarker(doc, s.marker) !== null : doc.includes(s.marker));

/** The parts the canary runs for a harness, and (Hermes with a release-binary route only) the probe parts run in their own
 *  trial, whose refusal is recorded and never fails the release. */
export function routeParts(harness: Harness, doc: string): { route: Part[]; probe: Part[] | null } {
  if (harness === 'claude-code' || harness === 'codex') return { route: [BUN, SETUP_CC], probe: null };
  if (harness === 'openclaw') return { route: [BUN, INIT, OPENCLAW_REGISTER], probe: null };
  return hasReleaseBinary(doc) ? { route: [HERMES_BINARY, HERMES_REGISTER], probe: [BUN] } : { route: [BUN, INIT, HERMES_REGISTER], probe: null };
}

function readFence(lines: string[], openIdx: number): { end: number; body: string[] } | null {
  const open = FENCE_OPEN_RE.exec(lines[openIdx]!);
  if (!open) return null;
  const indent = open[1]!;
  const closeRe = new RegExp('^[ \\t]*`{' + open[2]!.length + ',}[ \\t]*$');
  const end = lines.findIndex((l, j) => j > openIdx && closeRe.test(l));
  if (end < 0) return null;
  const body = lines.slice(openIdx + 1, end).map((l) => {
    const trimmedRight = l.replace(/\s+$/, '');
    if (!indent) return trimmedRight;
    if (trimmedRight.startsWith(indent)) return trimmedRight.slice(indent.length);
    return trimmedRight.replace(/^[ \t]+/, (m) => m.slice(indent.length));
  }).filter((l) => l.trim() !== '' && !/^\s*#/.test(l));
  return { end, body };
}

/** First non-empty single-backtick inline code span on a line (ignoring fenced delimiters and Markdown link labels `[`name`](...)`). */
export function inlineBacktick(line: string): string | null {
  const cleaned = line.replace(/\[`[^`\r\n]+`\]\([^)\r\n]*\)/g, '');
  const m = /(?<!`)`([^`\r\n]+)`(?!`)/.exec(cleaned);
  const cmd = m?.[1]?.trim() ?? '';
  return cmd ? cmd : null;
}

/** Inline backtick command on the same line immediately after marker. */
export function inlineBacktickAfter(doc: string, marker: string): string[] | null {
  const at = doc.indexOf(marker);
  if (at < 0) return null;
  const restOfLine = doc.slice(at + marker.length).split(/\r?\n/, 1)[0] ?? '';
  const cmd = inlineBacktick(restOfLine);
  return cmd ? [cmd] : null;
}

/** Looks immediately after a lead-in paragraph/list-item at leadIdx for an attached fenced shell block, stopping at headings,
 *  another canary marker, a new list item, an anchor, an unindented fence when inside a list item, or a blank line unless the
 *  lead-in ends with a colon introducing a block. Returns undefined when no fence belongs to the lead-in, or a string[] when matched. */
function scanAttachedFence(lines: string[], leadIdx: number, listIndent: number): string[] | undefined {
  for (let j = leadIdx + 1; j < lines.length; j++) {
    const l = lines[j]!;
    if (HEADING_RE.test(l) || CANARY_MARKER_RE.test(l) || LIST_ITEM_INDENT_RE.test(l) || ANCHOR_ONLY_RE.test(l)) return undefined;
    if (listIndent >= 0 && parseFenceOpen(l) && /^([ ]*)/.exec(l)![1]!.length <= listIndent) return undefined;
    const fence = readFence(lines, j);
    if (fence) return fence.body;
    if (parseFenceOpen(l)) return undefined;
    if (l.trim() === '') {
      let k = j + 1;
      while (k < lines.length && (lines[k]!.trim() === '' || (!CANARY_MARKER_RE.test(lines[k]!) && HTML_COMMENT_ONLY_RE.test(lines[k]!)))) k++;
      if (k < lines.length && BLOCK_INTRO_RE.test(lines[j - 1]!)) {
        if (listIndent >= 0 && /^([ ]*)/.exec(lines[k]!)![1]!.length <= listIndent) return undefined;
        const afterBlank = readFence(lines, k);
        if (afterBlank) return afterBlank.body;
      }
      return undefined;
    }
  }
  return undefined;
}

/** Extracts route lines right after an HTML comment marker (<!-- install-canary:<id> -->) outside code spans and fences:
 *  either the fenced shell/plain block attached to that marker (before the next heading, marker, or sibling list item)
 *  or, when no fenced block precedes the next blank line/heading/marker, an inline backtick command on the immediately
 *  following non-empty line (or remainder of the same line after the marker). */
export function markerBlockAfter(doc: string, marker: string): string[] | null {
  const found = findHtmlMarker(doc, marker);
  if (!found) return null;
  const lineStart = doc.lastIndexOf('\n', found.index) + 1;
  const beforeMarker = doc.slice(lineStart, found.index);
  const markerListMatch = LIST_ITEM_INDENT_RE.exec(beforeMarker);
  const markerListIndent = markerListMatch ? markerListMatch[1]!.length : -1;
  const lines = doc.slice(found.index + found.length).split(/\r?\n/);
  const sameLine = lines[0]!.trim();

  if (sameLine) {
    if (HEADING_RE.test(sameLine) || CANARY_MARKER_RE.test(sameLine)) return null;
    const inlineCmd = inlineBacktick(sameLine);
    const attached = scanAttachedFence(lines, 0, markerListIndent);
    if (attached !== undefined) return attached.length ? attached : null;
    return inlineCmd ? [inlineCmd] : null;
  }

  let firstIdx = -1;
  let sawBlank = false;
  for (let i = 1; i < lines.length; i++) {
    const l = lines[i]!;
    if (HEADING_RE.test(l) || CANARY_MARKER_RE.test(l)) return null;
    if (l.trim() === '') { sawBlank = true; continue; }
    if (ANCHOR_ONLY_RE.test(l) || HTML_COMMENT_ONLY_RE.test(l)) continue;
    if (markerListIndent >= 0) {
      const nextItem = LIST_ITEM_INDENT_RE.exec(l);
      if (nextItem && nextItem[1]!.length <= markerListIndent) return null;
      const lineIndent = /^([ ]*)/.exec(l)![1]!.length;
      if (sawBlank && lineIndent <= markerListIndent) return null;
      if (parseFenceOpen(l) && lineIndent <= markerListIndent) return null;
    }
    firstIdx = i;
    break;
  }
  if (firstIdx < 0) return null;

  const direct = readFence(lines, firstIdx);
  if (direct) return direct.body.length ? direct.body : null;
  if (parseFenceOpen(lines[firstIdx]!)) return null;

  const firstInline = inlineBacktick(lines[firstIdx]!);
  const leadListMatch = markerListIndent >= 0 ? null : LIST_ITEM_INDENT_RE.exec(lines[firstIdx]!);
  const leadListIndent = markerListIndent >= 0 ? markerListIndent : (leadListMatch ? leadListMatch[1]!.length : -1);
  const attached = scanAttachedFence(lines, firstIdx, leadListIndent);
  if (attached !== undefined) return attached.length ? attached : null;
  return firstInline ? [firstInline] : null;
}

/** The lines of the nth fenced block after marker before the next Markdown heading (or the end of the matched list item when
 *  the matched line is a list bullet), or null when missing. Blank lines and whole-line comments are dropped; a comment after
 *  a command stays, as written. Indented blocks inside list items are dedented. */
export function blockAfter(doc: string, marker: string, nth = 0): string[] | null {
  const at = doc.indexOf(marker);
  if (at < 0) return null;
  const lineStart = doc.lastIndexOf('\n', at) + 1;
  const lines = doc.slice(lineStart).split(/\r?\n/);
  const listMatch = LIST_ITEM_INDENT_RE.exec(lines[0]!);
  const listIndent = listMatch ? listMatch[1]!.length : -1;
  let seen = -1;
  let sawBlank = false;
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim() === '') { sawBlank = true; continue; }
    if (HEADING_RE.test(line)) return null;
    if (listIndent >= 0) {
      const nextItem = LIST_ITEM_INDENT_RE.exec(line);
      if (nextItem && nextItem[1]!.length <= listIndent) return null;
      const lineIndent = /^([ ]*)/.exec(line)![1]!.length;
      if (sawBlank && lineIndent <= listIndent) return null;
      if (parseFenceOpen(line) && lineIndent <= listIndent) return null;
    }
    const fence = readFence(lines, i);
    if (fence) {
      seen++;
      if (seen < nth) { i = fence.end; sawBlank = false; continue; }
      return fence.body;
    }
    const nonShell = parseFenceOpen(line);
    if (nonShell) {
      const end = lines.findIndex((l, j) => j > i && isFenceClose(l, nonShell));
      if (end < 0) return null;
      i = end;
      sawBlank = false;
    }
  }
  return null;
}

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** The channel a run tests: a release tag (refs in the doc swapped for the tag), or stable (the doc as written). */
export type Channel = { kind: 'tag'; tag: string } | { kind: 'stable' };

/** The two substitutions the canary makes, and only for a tag: #stable and releases/latest/download name the tag instead. Codex
 *  runs Claude Code's setup line with codex in its place, as the doc says. */
export function substitute(line: string, harness: Harness, channel: Channel): string {
  let out = line;
  if (channel.kind === 'tag') out = out.replaceAll('github:garrytan/gbrain#stable', 'github:garrytan/gbrain#' + channel.tag)
    .replaceAll('/releases/latest/download/', '/releases/download/' + channel.tag + '/');
  if (harness === 'codex') out = out.replace(/\bgbrain setup claude-code\b/g, 'gbrain setup codex');
  return out;
}

export function stepOf(line: string): Step {
  if (/bun\.sh\/install|^export PATH=/.test(line)) return 'bun';
  if (/bun install -g|\/releases\/|^chmod |--version\b/.test(line)) return 'binary';
  return 'setup';
}

export interface RouteLine { part: string; selector: string; step: Step; doc_line: string; command: string }
export interface Resolved { selector: string; part: string; found: boolean; sha256: string | null; changed: boolean }
export interface Route { lines: RouteLine[]; resolved: Resolved[]; missing: string[] }

function extractSelector(doc: string, sel: Selector): string[] | null {
  if (sel.inline) return doc.includes(sel.marker) ? [sel.inline] : null;
  if (sel.kind === 'marker') return markerBlockAfter(doc, sel.marker);
  if (sel.kind === 'inline-backtick') return inlineBacktickAfter(doc, sel.marker);
  return blockAfter(doc, sel.marker, sel.nth ?? 0);
}

export function resolveParts(parts: Part[], doc: string, harness: Harness, channel: Channel): Route {
  const lines: RouteLine[] = [];
  const resolved: Resolved[] = [];
  const missing: string[] = [];
  for (const part of parts) {
    let hit: { sel: Selector; body: string[] } | null = null;
    for (const sel of part.alternatives) {
      if (sel.kind === 'marker' && findHtmlMarker(doc, sel.marker) !== null) {
        const body = markerBlockAfter(doc, sel.marker);
        if (body?.length) hit = { sel, body };
        break;
      }
      const body = extractSelector(doc, sel);
      if (body?.length) { hit = { sel, body }; break; }
    }
    if (!hit) { missing.push(part.name); resolved.push({ selector: part.alternatives.map((s) => s.id).join('|'), part: part.name, found: false, sha256: null, changed: false }); continue; }
    const digest = sha256(hit.body.join('\n') + '\n');
    resolved.push({ selector: hit.sel.id, part: part.name, found: true, sha256: digest, changed: !!EXPECTED[hit.sel.id] && EXPECTED[hit.sel.id] !== digest });
    for (const docLine of hit.body) {
      const command = substitute(docLine, harness, channel);
      lines.push({ part: part.name, selector: hit.sel.id, step: stepOf(command), doc_line: docLine, command });
    }
  }
  return { lines, resolved, missing };
}

/** The route under test and the probe (if any) for a harness at a doc. */
export function resolveRoute(harness: Harness, doc: string, channel: Channel): { route: Route; probe: Route | null } {
  const { route, probe } = routeParts(harness, doc);
  return { route: resolveParts(route, doc, harness, channel), probe: probe ? resolveParts(probe, doc, harness, channel) : null };
}
