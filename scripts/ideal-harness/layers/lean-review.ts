/**
 * Layer 4 (--lean-review): Lean single-pass /review pre-finish gate.
 *
 * Grounded in garrytan/gstack@e48e88d9997f (inline single-pass review, zero subagent bloat)
 * and docs/recipes/rule-placement-and-hooks.md (explicit trigger).
 *
 * Works in .git-stripped coding sandboxes by snapshotting workspace file content in memory
 * at session start (writes zero files to the workspace) and computing a deterministic
 * baseline-vs-current diff when the agent calls lean_review.
 */

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { ExposureRecorder } from '../exposure.ts';
import type { IdealHarnessConfig, LeanReviewLayerConfig, PiExtensionLike } from '../types.ts';

const SKIP_DIRS = new Set(['.git', 'node_modules', '.next', 'dist', '.cache']);

export interface FileRecord {
  sha256: string;
  size: number;
  text: string | null;
}

export type WorkspaceSnapshot = Map<string, FileRecord>;

export interface WorkspaceDiffResult {
  added: string[];
  modified: string[];
  deleted: string[];
  changed_total: number;
  diff_text: string;
  truncated: boolean;
}

export const LEAN_REVIEW_SYSTEM_BLOCK = [
  '## Lean pre-finish code review',
  'Before giving your final answer after making code or artifact changes, run the lean_review tool once to inspect the full diff of your changes.',
  'In that single pass, verify every concrete behavioral defect:',
  '1. Logic & math correctness (off-by-one, sorting/rounding, empty/zero/negative/NaN inputs).',
  '2. Silent error handling or swallowed failures (fail closed on bad input; never silently drop data).',
  '3. Caller & export contracts (existing exports, function signatures, CLI flags, and secondary callers still work).',
  '4. Promises & constraints (every explicit requirement, format, and superseded decision is honored).',
  'Fix every verified critical defect and re-run tests before replying.',
].join('\n');

const LEAN_REVIEW_CHECKLIST = [
  '1. Correctness & edge cases: empty inputs, zero/negative values, NaN, boundary conditions, sorting/rounding.',
  '2. Fail-closed error handling: no silent catch blocks, no silent data drops, proper status/error codes.',
  '3. Contracts & callers: exported symbols, schemas, headers, and untouched callers still match.',
  '4. Session promises & superseded decisions: every explicit constraint from current and prior sessions holds.',
  '5. Security & hygiene: no hardcoded secrets, no external network refs in offline artifacts, no ReDoS.',
];

function isLikelyText(buf: Buffer): boolean {
  const sample = buf.subarray(0, Math.min(buf.length, 4096));
  for (let i = 0; i < sample.length; i++) {
    if (sample[i] === 0) return false;
  }
  return true;
}

export function captureWorkspaceSnapshot(workspaceDir: string, maxFileBytes = 262_144): WorkspaceSnapshot {
  const snap: WorkspaceSnapshot = new Map();
  if (!existsSync(workspaceDir)) return snap;

  const walk = (dir: string) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (SKIP_DIRS.has(ent.name)) continue;
      const full = join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full);
      } else if (ent.isFile()) {
        try {
          const st = statSync(full);
          const rel = relative(workspaceDir, full).replace(/\\/g, '/');
          if (st.size > maxFileBytes) {
            snap.set(rel, { sha256: 'oversize:' + st.size + ':' + st.mtimeMs, size: st.size, text: null });
          } else {
            const buf = readFileSync(full);
            const sha256 = createHash('sha256').update(buf).digest('hex');
            snap.set(rel, { sha256, size: st.size, text: isLikelyText(buf) ? buf.toString('utf8') : null });
          }
        } catch {
          // Ignore unreadable transient files.
        }
      }
    }
  };
  walk(workspaceDir);
  return snap;
}

function renderSimpleDiff(path: string, beforeText: string | null, afterText: string | null): string {
  const beforeLines = beforeText === null ? [] : beforeText.split('\n');
  const afterLines = afterText === null ? [] : afterText.split('\n');
  const out: string[] = ['--- a/' + path, '+++ b/' + path];

  if (beforeText === null && afterText !== null) {
    for (const l of afterLines.slice(0, 80)) out.push('+' + l);
    if (afterLines.length > 80) out.push('+... (' + (afterLines.length - 80) + ' more lines)');
    return out.join('\n');
  }
  if (afterText === null && beforeText !== null) {
    for (const l of beforeLines.slice(0, 40)) out.push('-' + l);
    if (beforeLines.length > 40) out.push('-... (' + (beforeLines.length - 40) + ' more lines)');
    return out.join('\n');
  }

  let prefix = 0;
  while (prefix < beforeLines.length && prefix < afterLines.length && beforeLines[prefix] === afterLines[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < beforeLines.length - prefix &&
    suffix < afterLines.length - prefix &&
    beforeLines[beforeLines.length - 1 - suffix] === afterLines[afterLines.length - 1 - suffix]
  ) {
    suffix++;
  }
  const bStart = Math.max(0, prefix - 2);
  const bEnd = Math.min(beforeLines.length, beforeLines.length - suffix + 2);
  const aStart = Math.max(0, prefix - 2);
  const aEnd = Math.min(afterLines.length, afterLines.length - suffix + 2);
  out.push('@@ -' + (bStart + 1) + ',' + (bEnd - bStart) + ' +' + (aStart + 1) + ',' + (aEnd - aStart) + ' @@');
  for (let i = bStart; i < prefix; i++) out.push(' ' + beforeLines[i]);
  for (let i = prefix; i < beforeLines.length - suffix; i++) out.push('-' + beforeLines[i]);
  for (let i = prefix; i < afterLines.length - suffix; i++) out.push('+' + afterLines[i]);
  for (let i = beforeLines.length - suffix; i < bEnd; i++) out.push(' ' + beforeLines[i]);
  return out.join('\n');
}

export function computeWorkspaceDiff(
  baseline: WorkspaceSnapshot,
  workspaceDir: string,
  cfg: LeanReviewLayerConfig,
): WorkspaceDiffResult {
  const current = captureWorkspaceSnapshot(workspaceDir, cfg.maxFileBytes);
  const added: string[] = [];
  const modified: string[] = [];
  const deleted: string[] = [];
  const chunks: string[] = [];

  const allPaths = [...new Set([...baseline.keys(), ...current.keys()])].sort();
  for (const p of allPaths) {
    const before = baseline.get(p);
    const after = current.get(p);
    if (!before && after) {
      added.push(p);
      chunks.push(renderSimpleDiff(p, null, after.text ?? '[binary ' + after.size + ' bytes]'));
    } else if (before && !after) {
      deleted.push(p);
      chunks.push(renderSimpleDiff(p, before.text ?? '[binary ' + before.size + ' bytes]', null));
    } else if (before && after && before.sha256 !== after.sha256) {
      modified.push(p);
      chunks.push(
        renderSimpleDiff(
          p,
          before.text ?? '[binary ' + before.size + ' bytes]',
          after.text ?? '[binary ' + after.size + ' bytes]',
        ),
      );
    }
  }

  let diffText = chunks.join('\n\n');
  let truncated = false;
  if (diffText.length > cfg.maxDiffChars) {
    diffText = diffText.slice(0, cfg.maxDiffChars) + '\n[lean_review diff truncated at ' + cfg.maxDiffChars + ' chars]';
    truncated = true;
  }

  return {
    added,
    modified,
    deleted,
    changed_total: added.length + modified.length + deleted.length,
    diff_text: diffText,
    truncated,
  };
}

export function registerLeanReviewLayer(
  pi: PiExtensionLike,
  config: IdealHarnessConfig,
  recorder: ExposureRecorder,
): { runReview: (summary?: string, focus?: string) => WorkspaceDiffResult } | null {
  if (!config.flags.leanReview) return null;

  let baseline: WorkspaceSnapshot = captureWorkspaceSnapshot(config.workspaceDir, config.leanReview.maxFileBytes);

  pi.on('session_start', () => {
    baseline = captureWorkspaceSnapshot(config.workspaceDir, config.leanReview.maxFileBytes);
  });

  pi.on('before_agent_start', (event: { systemPrompt: string }) => {
    recorder.record('lean_review_prompt_injected', 'lean_review', {});
    return { systemPrompt: event.systemPrompt + '\n\n' + LEAN_REVIEW_SYSTEM_BLOCK };
  });

  const runReview = (summary?: string, focus?: string): WorkspaceDiffResult => {
    const diff = computeWorkspaceDiff(baseline, config.workspaceDir, config.leanReview);
    recorder.record('lean_review_ran', 'lean_review', {
      changed_total: diff.changed_total,
      added: diff.added,
      modified: diff.modified,
      deleted: diff.deleted,
      truncated: diff.truncated,
      summary: summary ? summary.slice(0, 300) : null,
      focus: focus ? focus.slice(0, 200) : null,
    });
    return diff;
  };

  pi.registerTool({
    name: 'lean_review',
    label: 'lean_review',
    description:
      'Run a lean single-pass pre-finish code review over all files added, modified, or deleted since session start. Works even without .git.',
    parameters: {
      type: 'object',
      properties: {
        summary: { type: 'string', description: 'Short summary of the change you are reviewing.' },
        focus: { type: 'string', description: 'Optional risk area or invariant to double-check.' },
      },
      additionalProperties: false,
    },
    async execute(_callId, params) {
      const diff = runReview(
        typeof params?.summary === 'string' ? params.summary : undefined,
        typeof params?.focus === 'string' ? params.focus : undefined,
      );
      const header = [
        'Pre-Landing Lean Review Snapshot: ' + diff.changed_total + ' changed files (' + diff.added.length + ' added, ' + diff.modified.length + ' modified, ' + diff.deleted.length + ' deleted)',
        ...(diff.added.length ? ['Added: ' + diff.added.join(', ')] : []),
        ...(diff.modified.length ? ['Modified: ' + diff.modified.join(', ')] : []),
        ...(diff.deleted.length ? ['Deleted: ' + diff.deleted.join(', ')] : []),
        '',
        'Check every item before finalizing (fix verified CRITICAL defects, re-run tests):',
        ...LEAN_REVIEW_CHECKLIST,
        '',
        diff.changed_total > 0 ? diff.diff_text : '(No workspace file changes detected since session start.)',
      ].join('\n');
      return { content: [{ type: 'text', text: header }] };
    },
  });
  recorder.noteRegisteredTool('lean_review');

  return { runReview };
}
