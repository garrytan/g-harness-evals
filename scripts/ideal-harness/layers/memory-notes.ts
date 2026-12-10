/**
 * Layer 3 (--memory-notes): Compact project-memory notes (AGENTS.md + notes/).
 *
 * Grounded in docs/recipes/project-memory-notes.md and docs/recipes/rule-placement-and-hooks.md:
 * - Places the compact session-continuity rule in the system prompt so it stays visible every turn.
 * - Never injects prompts or mutates the workspace when flags.memoryNotes === false.
 * - Counts confirmed notes_read / notes_updated ONLY on successful tool_result (recording attempts
 *   separately on tool_call, and verifying file mtime/size changes for shell writes).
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

export function extractMemoryPathsFromBash(
  command: string,
  cfg: MemoryNotesLayerConfig,
): { reads: string[]; writes: string[] } {
  const reads = new Set<string>();
  const writes = new Set<string>();
  const notesDir = cfg.notesDir.replace(/\/+$/, '');
  const escapedDir = notesDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const escapedAgents = cfg.agentsFile.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const filePattern = new RegExp('(?:\\b' + escapedAgents + '\\b|\\bCLAUDE\\.md\\b|\\b' + escapedDir + '/[A-Za-z0-9._/-]+)', 'g');
  const matches = command.match(filePattern) ?? [];
  if (matches.length === 0) return { reads: [], writes: [] };

  const isWriteCmd = /(?:>>?\s*|tee\b|cat\s*<<|python|node\s+-e|cp\b|mv\b)/.test(command);
  const isReadCmd = /\b(?:cat|head|tail|less|sed|awk|rg|grep|wc|ls|find)\b/.test(command);
  for (const m of matches) {
    if (isWriteCmd) writes.add(m);
    if (isReadCmd || !isWriteCmd) reads.add(m);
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
