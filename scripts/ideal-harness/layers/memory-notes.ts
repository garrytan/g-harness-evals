/**
 * Layer 3 (--memory-notes): Compact project-memory notes (AGENTS.md + notes/).
 *
 * Grounded in docs/recipes/project-memory-notes.md and docs/recipes/rule-placement-and-hooks.md:
 * - Places the compact session-continuity rule in the system prompt so it stays visible every turn.
 * - Never injects prompts or mutates the workspace when flags.memoryNotes === false.
 * - Counts confirmed notes_read / notes_updated ONLY on successful tool_result (recording attempts
 *   separately on tool_call, and verifying file mtime/size changes for shell writes).
 * - Excludes directory-listing / metadata commands (ls, find, stat, tree, test, mkdir, rm, touch)
 *   so inspecting filenames never inflates notes_read exposure.
 */

import { existsSync, readdirSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import type { ExposureRecorder } from '../exposure.ts';
import type { IdealHarnessConfig, MemoryNotesLayerConfig, PiExtensionLike } from '../types.ts';

export function buildMemoryNotesPromptBlock(cfg: MemoryNotesLayerConfig): string {
  const n = cfg.notesDir.replace(/\/+$/, '');
  return [
    '## Session continuity (project memory notes)',
    'This work spans multiple independent sessions and you will not keep this chat transcript in the next session.',
    '1. At the start of a session, before editing code, check and read ' + cfg.agentsFile + ' and any files under ' + n + '/ (' + n + '/decisions.md, ' + n + '/failed.md, ' + n + '/open-work.md) if they exist.',
    '2. Before finishing a session, keep ' + cfg.agentsFile + ' and ' + n + '/ up to date with:',
    '   - ' + n + '/decisions.md: dated decisions, explicitly marking superseded rules so stale behavior stops.',
    '   - ' + n + '/failed.md: approaches tried or warned against, the exact constraint/error, and why not to repeat them.',
    '   - ' + n + '/open-work.md: explicit promises made to teammates, required fields/contracts, and next verification checks.',
  ].join('\n');
}

export function normalizeMemoryNotePath(
  rawPath: string,
  workspaceDir: string,
  cfg: MemoryNotesLayerConfig,
): string | null {
  if (!rawPath || typeof rawPath !== 'string') return null;
  const cleaned = rawPath.trim().replace(/^['"]|['"]$/g, '');
  if (!cleaned) return null;
  const abs = isAbsolute(cleaned) ? resolve(cleaned) : resolve(workspaceDir, cleaned);
  const rel = relative(resolve(workspaceDir), abs).replace(/\\/g, '/');
  if (rel.startsWith('..')) return null;
  const notesPrefix = cfg.notesDir.replace(/\/+$/, '') + '/';
  if (rel === cfg.agentsFile || rel === 'CLAUDE.md' || rel.startsWith(notesPrefix)) {
    return rel;
  }
  return null;
}

const CONTENT_READ_CMD_RE =
  /\b(?:cat|head|tail|less|more|sed|awk|rg|grep|egrep|fgrep|nl|bat|jq|python3?|node|bun)\b/;
const WRITE_CMD_RE = /(?:>>?\s*|\btee\b|\bcat\s*<<|\bpython3?\b|\bnode\s+-e|\bbun\s+-e|\bcp\b|\bmv\b|\bsed\s+-i)/;
const NON_READ_META_CMD_RE = /^\s*(?:ls|find|stat|tree|wc|file|du|test|\[|mkdir|rm|rmdir|touch|chmod|chown|dirname|basename|realpath|readlink)\b/;
const SEARCH_CMD_RE = /^\s*(?:grep|egrep|fgrep|rg)\b/;

export function splitShellSegments(command: string): string[] {
  const segments: string[] = [];
  let cur = '';
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (inSingle) {
      cur += ch;
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      cur += ch;
      if (ch === '\\' && i + 1 < command.length) {
        cur += command[++i];
        continue;
      }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (ch === '\\' && i + 1 < command.length) {
      const next = command[++i];
      if (next !== '\n') {
        cur += ch + next;
      }
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      cur += ch;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      cur += ch;
      continue;
    }
    const two = command.slice(i, i + 2);
    if (two === '&&' || two === '||' || two === '|&') {
      segments.push(cur);
      cur = '';
      i += 1;
      continue;
    }
    if (ch === '|' || ch === ';' || ch === '\n') {
      segments.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.length > 0) segments.push(cur);
  return segments;
}

export function tokenizeShellSegment(seg: string): string[] {
  const tokens: string[] = [];
  let cur = '';
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < seg.length; i++) {
    const ch = seg[i];
    if (inSingle) {
      cur += ch;
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      cur += ch;
      if (ch === '\\' && i + 1 < seg.length) {
        cur += seg[++i];
        continue;
      }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (ch === '\\' && i + 1 < seg.length) {
      cur += ch + seg[++i];
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      cur += ch;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      cur += ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (cur.length > 0) {
        tokens.push(cur);
        cur = '';
      }
      continue;
    }
    cur += ch;
  }
  if (cur.length > 0) tokens.push(cur);
  return tokens;
}

function stripQuotedTextForOperatorScan(seg: string): string {
  let out = '';
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < seg.length; i++) {
    const ch = seg[i];
    if (inSingle) {
      if (ch === "'") {
        inSingle = false;
        out += "'";
      }
      continue;
    }
    if (inDouble) {
      if (ch === '\\' && i + 1 < seg.length) {
        i += 1;
        continue;
      }
      if (ch === '"') {
        inDouble = false;
        out += '"';
      }
      continue;
    }
    if (ch === '\\' && i + 1 < seg.length) {
      i += 1;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      out += "'";
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      out += '"';
      continue;
    }
    out += ch;
  }
  return out;
}

function stripSearchPatternToken(seg: string): string {
  const tokens = tokenizeShellSegment(seg);
  if (tokens.length < 2) return seg;
  const out: string[] = [tokens[0]];
  let hasExplicitPattern = false;
  let patternConsumed = false;
  for (let i = 1; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === '--') {
      out.push(t);
      if (!hasExplicitPattern && !patternConsumed && i + 1 < tokens.length) {
        patternConsumed = true;
        i += 1;
      }
      continue;
    }
    if (t === '-e' || t === '--regexp') {
      hasExplicitPattern = true;
      i += 1;
      continue;
    }
    if (t.startsWith('-e') || t.startsWith('--regexp=')) {
      hasExplicitPattern = true;
      continue;
    }
    if (t === '-f' || t === '--file') {
      hasExplicitPattern = true;
      out.push(t);
      if (i + 1 < tokens.length) out.push(tokens[++i]);
      continue;
    }
    if (t.startsWith('-f') && t.length > 2) {
      hasExplicitPattern = true;
      out.push('-f', t.slice(2));
      continue;
    }
    if (t.startsWith('--file=')) {
      hasExplicitPattern = true;
      out.push('--file', t.slice('--file='.length));
      continue;
    }
    if (t === '-m' || t === '-A' || t === '-B' || t === '-C' || t === '-g' || t === '--glob' || t === '-t' || t === '--type') {
      out.push(t);
      if (i + 1 < tokens.length) out.push(tokens[++i]);
      continue;
    }
    if (t.startsWith('-') && t.length > 1) {
      out.push(t);
      continue;
    }
    if (!hasExplicitPattern && !patternConsumed) {
      patternConsumed = true;
      continue;
    }
    out.push(t);
  }
  return out.join(' ');
}

export function extractMemoryPathsFromBash(
  command: string,
  cfg: MemoryNotesLayerConfig,
): { reads: string[]; writes: string[] } {
  const reads = new Set<string>();
  const writes = new Set<string>();
  const notesDir = cfg.notesDir.replace(/\/+$/, '');
  const escapedDir = notesDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const escapedAgents = cfg.agentsFile.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const filePattern = new RegExp(
    '(?:\\b' + escapedAgents + '\\b|\\bCLAUDE\\.md\\b|\\b' + escapedDir + '/[A-Za-z0-9._/-]+)',
    'g',
  );

  // Strip heredoc bodies before segment splitting so prose inside "cat <<'EOF' > notes/a.md"
  // mentioning another note path (e.g. "Read more context in notes/open-work.md") is never treated as a read command.
  const lines = command.split('\n');
  const commandLines: string[] = [];
  let activeDelimiter: { tag: string; stripTabs: boolean } | null = null;
  for (const line of lines) {
    if (activeDelimiter) {
      const candidate = activeDelimiter.stripTabs ? line.replace(/^\t+/, '') : line;
      if (candidate.trimEnd() === activeDelimiter.tag) {
        activeDelimiter = null;
      }
      continue;
    }
    commandLines.push(line);
    const hd = line.match(/<<(-?)\s*(?:'([A-Za-z0-9_]+)'|"([A-Za-z0-9_]+)"|([A-Za-z0-9_]+))/);
    if (hd) {
      activeDelimiter = { tag: hd[2] || hd[3] || hd[4], stripTabs: hd[1] === '-' };
    }
  }

  // Split shell compound commands into quote-aware segments so quoted pipes/semicolons
  // (e.g. grep -E 'decision|todo' notes/open-work.md or awk 'BEGIN{a=1;b=2}...' notes/decisions.md)
  // stay intact while "ls notes/a.md && cat notes/b.md" still isolates ls/find from cat.
  const segments = splitShellSegments(commandLines.join('\n'));
  for (const seg of segments) {
    const trimmed = seg.trim();
    if (!trimmed) continue;
    const unquoted = stripQuotedTextForOperatorScan(trimmed);
    const isWriteSeg = WRITE_CMD_RE.test(unquoted);
    const isMetaOnlySeg = NON_READ_META_CMD_RE.test(unquoted);
    const isReadSeg = !isMetaOnlySeg && (CONTENT_READ_CMD_RE.test(unquoted) || /<\s*['"]?[^<\s]/.test(unquoted));
    const readScanTarget = SEARCH_CMD_RE.test(unquoted) ? stripSearchPatternToken(trimmed) : trimmed;
    const readMatches = new Set(readScanTarget.match(filePattern) ?? []);
    const matches = [...new Set([...(trimmed.match(filePattern) ?? []), ...readMatches])];
    if (matches.length === 0) continue;

    // Special case: "cat << 'EOF' > notes/x.md" is a write, not a read of notes/x.md.
    const isPureHereDocWrite = /\bcat\s*<</.test(unquoted) && />/.test(unquoted);

    for (const m of matches) {
      if (isWriteSeg) writes.add(m);
      if (isReadSeg && !isPureHereDocWrite && readMatches.has(m)) {
        // Avoid treating a pure output redirection target (e.g. "echo hi >> notes/open-work.md") as a read.
        const escapedM = m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const redirRe = new RegExp(`>>?\\s*['"]?${escapedM}['"]?(?:\\s|$)`);
        const stripRedirRe = new RegExp(`>>?\\s*['"]?${escapedM}['"]?`, 'g');
        const remainRe = new RegExp(`(?:^|[^>>])\\s['"]?${escapedM}\\b`);
        const onlyWriteTarget = redirRe.test(trimmed) && !remainRe.test(trimmed.replace(stripRedirRe, ''));
        if (!onlyWriteTarget) {
          reads.add(m);
        }
      }
    }
  }
  return { reads: [...reads], writes: [...writes] };
}

function statSignature(absPath: string): string | null {
  try {
    const st = statSync(absPath);
    if (!st.isFile()) return null;
    return `${st.size}:${Math.round(st.mtimeMs)}`;
  } catch {
    return null;
  }
}

function snapshotMemoryFiles(
  workspaceDir: string,
  cfg: MemoryNotesLayerConfig,
  extraRelPaths: readonly string[] = [],
): Map<string, string> {
  const out = new Map<string, string>();
  const candidates = new Set<string>([cfg.agentsFile, 'CLAUDE.md', ...extraRelPaths]);
  const notesAbs = resolve(workspaceDir, cfg.notesDir);
  if (existsSync(notesAbs)) {
    const walk = (dir: string) => {
      try {
        for (const ent of readdirSync(dir, { withFileTypes: true })) {
          const full = join(dir, ent.name);
          if (ent.isDirectory()) {
            walk(full);
          } else if (ent.isFile()) {
            const rel = relative(resolve(workspaceDir), full).replace(/\\/g, '/');
            candidates.add(rel);
          }
        }
      } catch {
        // Ignore transient directory errors.
      }
    };
    walk(notesAbs);
  }
  for (const rel of candidates) {
    const sig = statSignature(resolve(workspaceDir, rel));
    if (sig !== null) out.set(rel, sig);
  }
  return out;
}

interface PendingNoteCall {
  tool: 'read' | 'write' | 'edit' | 'bash';
  readPaths: string[];
  writePaths: string[];
  preSnapshot?: Map<string, string>;
}

export function registerMemoryNotesLayer(
  pi: PiExtensionLike,
  config: IdealHarnessConfig,
  recorder: ExposureRecorder,
): { active: boolean } {
  const active = config.flags.memoryNotes;

  if (active) {
    const block = buildMemoryNotesPromptBlock(config.memoryNotes);
    pi.on('before_agent_start', (event: { systemPrompt: string }) => {
      recorder.record('memory_notes_prompt_injected', 'memory_notes', {
        agents_file: config.memoryNotes.agentsFile,
        notes_dir: config.memoryNotes.notesDir,
      });
      return { systemPrompt: event.systemPrompt + '\n\n' + block };
    });
  }

  if (active || config.observePassiveNotes) {
    const pending = new Map<string, PendingNoteCall>();

    pi.on('tool_call', (event: { toolCallId?: string; toolName?: string; input?: Record<string, unknown> }) => {
      if (!event?.toolName || !event.input) return undefined;
      const callId = typeof event.toolCallId === 'string' && event.toolCallId ? event.toolCallId : '';

      if (event.toolName === 'read') {
        const hit = normalizeMemoryNotePath(String(event.input.path ?? ''), config.workspaceDir, config.memoryNotes);
        if (hit) {
          recorder.record('notes_read_attempted', 'memory_notes', { path: hit, tool: 'read', layer_active: active });
          if (callId) pending.set(callId, { tool: 'read', readPaths: [hit], writePaths: [] });
        }
      } else if (event.toolName === 'write' || event.toolName === 'edit') {
        const hit = normalizeMemoryNotePath(String(event.input.path ?? ''), config.workspaceDir, config.memoryNotes);
        if (hit) {
          recorder.record('notes_updated_attempted', 'memory_notes', { path: hit, tool: event.toolName, layer_active: active });
          if (callId) pending.set(callId, { tool: event.toolName, readPaths: [], writePaths: [hit] });
        }
      } else if (event.toolName === 'bash' && typeof event.input.command === 'string') {
        const { reads, writes } = extractMemoryPathsFromBash(event.input.command, config.memoryNotes);
        if (reads.length > 0 || writes.length > 0) {
          for (const p of reads) {
            recorder.record('notes_read_attempted', 'memory_notes', { path: p, tool: 'bash', layer_active: active });
          }
          for (const p of writes) {
            recorder.record('notes_updated_attempted', 'memory_notes', { path: p, tool: 'bash', layer_active: active });
          }
          if (callId) {
            pending.set(callId, {
              tool: 'bash',
              readPaths: reads,
              writePaths: writes,
              preSnapshot: snapshotMemoryFiles(config.workspaceDir, config.memoryNotes, [...reads, ...writes]),
            });
          }
        }
      }
      return undefined;
    });

    pi.on(
      'tool_result',
      (event: {
        toolCallId?: string;
        toolName?: string;
        input?: Record<string, unknown>;
        isError?: boolean;
      }) => {
        const callId = typeof event?.toolCallId === 'string' ? event.toolCallId : '';
        const tracked = callId ? pending.get(callId) : undefined;
        if (callId) pending.delete(callId);

        if (event?.isError === true) return undefined;

        const toolName = event?.toolName ?? tracked?.tool;
        if (toolName === 'read') {
          const hit =
            tracked?.readPaths[0] ??
            (event?.input ? normalizeMemoryNotePath(String(event.input.path ?? ''), config.workspaceDir, config.memoryNotes) : null);
          if (hit && existsSync(resolve(config.workspaceDir, hit))) {
            recorder.record('notes_read', 'memory_notes', { path: hit, tool: 'read', layer_active: active });
          }
        } else if (toolName === 'write' || toolName === 'edit') {
          const hit =
            tracked?.writePaths[0] ??
            (event?.input ? normalizeMemoryNotePath(String(event.input.path ?? ''), config.workspaceDir, config.memoryNotes) : null);
          if (hit && existsSync(resolve(config.workspaceDir, hit))) {
            recorder.record('notes_updated', 'memory_notes', { path: hit, tool: toolName, layer_active: active });
          }
        } else if (toolName === 'bash') {
          const readPaths = tracked?.readPaths ?? [];
          const writePaths = tracked?.writePaths ?? [];
          if (readPaths.length === 0 && writePaths.length === 0) return undefined;
          const postSnapshot = snapshotMemoryFiles(config.workspaceDir, config.memoryNotes, [...readPaths, ...writePaths]);
          for (const p of readPaths) {
            if (postSnapshot.has(p)) {
              recorder.record('notes_read', 'memory_notes', { path: p, tool: 'bash', layer_active: active });
            }
          }
          if (writePaths.length > 0) {
            const pre = tracked?.preSnapshot ?? new Map<string, string>();
            for (const [rel, sig] of postSnapshot.entries()) {
              if (pre.get(rel) !== sig) {
                recorder.record('notes_updated', 'memory_notes', { path: rel, tool: 'bash', layer_active: active });
              }
            }
          }
        }
        return undefined;
      },
    );
  }

  return { active };
}
