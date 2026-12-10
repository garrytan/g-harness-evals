/**
 * Layer 3 (--memory-notes): Compact project-memory notes (AGENTS.md + notes/).
 *
 * Grounded in docs/recipes/project-memory-notes.md and docs/recipes/rule-placement-and-hooks.md:
 * - Places the compact session-continuity rule in the system prompt so it stays visible every turn.
 * - Never injects prompts or mutates the workspace when flags.memoryNotes === false.
 * - Provides deterministic read/write observation for AGENTS.md and notes/*.md.
 */

import { isAbsolute, relative, resolve } from 'node:path';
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
    pi.on('tool_call', (event: { toolName?: string; input?: Record<string, unknown> }) => {
      if (!event?.toolName || !event.input) return undefined;
      if (event.toolName === 'read') {
        const hit = normalizeMemoryNotePath(String(event.input.path ?? ''), config.workspaceDir, config.memoryNotes);
        if (hit) {
          recorder.record('notes_read', 'memory_notes', { path: hit, tool: 'read', layer_active: active });
        }
      } else if (event.toolName === 'write' || event.toolName === 'edit') {
        const hit = normalizeMemoryNotePath(String(event.input.path ?? ''), config.workspaceDir, config.memoryNotes);
        if (hit) {
          recorder.record('notes_updated', 'memory_notes', { path: hit, tool: event.toolName, layer_active: active });
        }
      } else if (event.toolName === 'bash' && typeof event.input.command === 'string') {
        const { reads, writes } = extractMemoryPathsFromBash(event.input.command, config.memoryNotes);
        for (const p of reads) {
          recorder.record('notes_read', 'memory_notes', { path: p, tool: 'bash', layer_active: active });
        }
        for (const p of writes) {
          recorder.record('notes_updated', 'memory_notes', { path: p, tool: 'bash', layer_active: active });
        }
      }
      return undefined;
    });
  }

  return { active };
}
