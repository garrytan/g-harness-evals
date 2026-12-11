/**
 * Layer 1 (--folding): Compaction-only append-only tool-output folding + unfold(id)
 * + 85% tail budget cue + model-called context_compact(summary, keep_recent).
 *
 * Prefix-cache invariant:
 * - NEVER mutates earlier conversation turns in place between compaction boundaries.
 * - Between compactions, conversation history stays strictly append-only (byte-identical
 *   prior prefix across turns) so provider prompt caches stay warm with zero cache_write churn.
 * - Only folds/summarizes atomically at a real compaction boundary:
 *     1. Estimated context reaches the compaction threshold (default >= 60% of budgetTokens),
 *     2. The model explicitly calls context_compact(summary, keep_recent), or
 *     3. The host emits session_before_compact / session_compact.
 * - After a compaction boundary fires, hysteresis prevents immediate re-folding on the next turn.
 * - Zero LLM calls for folding; per-session 0o700 private fold store with strict ownership checks.
 * - Registers ZERO tools, directories, or hooks when flags.folding === false.
 */

import { createHash, randomUUID } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  fstatSync,
  mkdtempSync,
  openSync,
  readSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExposureRecorder } from '../exposure.ts';
import type { FoldingLayerConfig, IdealHarnessConfig, PiExtensionLike } from '../types.ts';

export interface AgentMessageLike {
  role: string;
  content: string | Array<{ type: string; text?: string; id?: string; [k: string]: unknown }>;
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
  [k: string]: unknown;
}

export interface SessionFoldStore {
  readonly sessionId: string;
  readonly dir: string;
  spill(ownerSessionId: string, body: string): string;
  unfold(ownerSessionId: string, id: string, cap?: number): { found: boolean; text: string; totalChars: number };
  has(id: string): boolean;
  cleanup(): void;
}

const VALID_FOLD_ID = /^f\d+-[0-9a-f]{8}$/;

export function createSessionFoldStore(sessionId: string, baseDir = tmpdir()): SessionFoldStore {
  const dir = mkdtempSync(join(baseDir, 'he-ideal-fold-'));
  chmodSync(dir, 0o700);
  const owned = new Set<string>();
  let seq = 0;

  return {
    sessionId,
    dir,
    spill(ownerSessionId: string, body: string): string {
      if (ownerSessionId !== sessionId) {
        throw new Error('Cross-session fold write refused');
      }
      const id = 'f' + (++seq) + '-' + randomUUID().slice(0, 8);
      writeFileSync(join(dir, id + '.txt'), body, { flag: 'wx', mode: 0o600 });
      owned.add(id);
      return id;
    },
    unfold(ownerSessionId: string, id: string, cap = 12_000): { found: boolean; text: string; totalChars: number } {
      if (ownerSessionId !== sessionId || !VALID_FOLD_ID.test(id) || !owned.has(id)) {
        return {
          found: false,
          text: 'No folded output has id ' + JSON.stringify(id) + ' for this session.',
          totalChars: 0,
        };
      }
      const limit = Number.isFinite(cap) ? Math.max(0, Math.floor(cap)) : 12_000;
      const fd = openSync(join(dir, id + '.txt'), 'r');
      try {
        const totalBytes = fstatSync(fd).size;
        const maxBytes = Math.min(totalBytes, limit * 4 + 16);
        const buf = Buffer.alloc(maxBytes);
        const bytesRead = maxBytes > 0 ? readSync(fd, buf, 0, maxBytes, 0) : 0;
        let text = buf.subarray(0, bytesRead).toString('utf8');
        let truncated = totalBytes > bytesRead;
        if (text.length > limit) {
          text = text.slice(0, limit);
          truncated = true;
        }
        const suffix = truncated
          ? '\n[unfold cut this output at ' + limit + ' chars of ' + totalBytes + ' bytes]'
          : '';
        return { found: true, text: text + suffix, totalChars: text.length };
      } finally {
        closeSync(fd);
      }
    },
    has(id: string): boolean {
      return owned.has(id);
    },
    cleanup(): void {
      owned.clear();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export function messageTextBody(m: AgentMessageLike): string {
  if (typeof m.content === 'string') return m.content;
  if (!Array.isArray(m.content)) return '';
  return m.content
    .map((c) => (c && c.type === 'text' && typeof c.text === 'string' ? c.text : '[' + (c?.type ?? 'block') + ']'))
    .join('\n');
}

const IMAGE_BLOCK_ESTIMATE_CHARS = 6_400; // ~1,600 tokens per image instead of base64.length / 4

export function estimateMessageChars(m: AgentMessageLike): number {
  if (typeof m.content === 'string') return m.content.length;
  if (!Array.isArray(m.content)) return JSON.stringify(m.content ?? '').length;
  const hasBinaryOrSig = m.content.some(
    (b) =>
      b &&
      typeof b === 'object' &&
      (b.type === 'image' ||
        b.type === 'image_url' ||
        'thoughtSignature' in b ||
        'thinkingSignature' in b ||
        'signature' in b),
  );
  if (!hasBinaryOrSig) return JSON.stringify(m.content).length;
  let chars = 2;
  for (let i = 0; i < m.content.length; i += 1) {
    if (i > 0) chars += 1;
    const b = m.content[i];
    if (b && typeof b === 'object' && (b.type === 'image' || b.type === 'image_url')) {
      chars += IMAGE_BLOCK_ESTIMATE_CHARS;
      continue;
    }
    if (b && typeof b === 'object') {
      const stripped: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(b)) {
        if (k === 'thoughtSignature' || k === 'thinkingSignature' || k === 'signature') continue;
        stripped[k] = v;
      }
      chars += JSON.stringify(stripped).length;
      continue;
    }
    chars += (JSON.stringify(b) ?? 'null').length;
  }
  return chars;
}

export function estimateMessageTokens(messages: readonly AgentMessageLike[]): number {
  let chars = 0;
  for (const m of messages) {
    chars += estimateMessageChars(m);
  }
  return Math.ceil(chars / 4);
}

export function formatFoldDigest(id: string, toolName: string, isError: boolean, body: string): string {
  const lines = body.split('\n');
  const first = lines[0]?.slice(0, 160) ?? '';
  const last = lines.length > 1 ? (lines[lines.length - 1]?.slice(-160) ?? '') : '';
  return (
    '[folded ' + id + ': output of ' + (toolName || 'tool') + (isError ? ' (error)' : '') + ', ' +
    body.length + ' chars, ' + lines.length + ' lines. ' +
    'First line: ' + JSON.stringify(first) +
    (last ? '. Last line: ' + JSON.stringify(last) : '') +
    '. Call unfold with id "' + id + '" to read it in full.]'
  );
}

function recentToolCallIds(messages: readonly AgentMessageLike[], keepSteps: number): Set<string> {
  if (keepSteps <= 0) return new Set();
  const steps = messages.filter(
    (m) => m.role === 'assistant' && Array.isArray(m.content) && m.content.some((c) => c?.type === 'toolCall'),
  );
  const kept = new Set<string>();
  for (const step of steps.slice(-keepSteps)) {
    if (!Array.isArray(step.content)) continue;
    for (const block of step.content) {
      if (block?.type === 'toolCall' && typeof block.id === 'string') {
        kept.add(block.id);
      }
    }
  }
  return kept;
}

export class FoldingController {
  readonly store: SessionFoldStore;
  private readonly folded = new Map<string, { id: string; digest: string }>();
  private readonly compacted = new Map<string, string>();
  private stagedCompact: { summary: string; keepRecent: number; callId: string } | null = null;
  private pendingSessionCompact = false;
  private epochCount = 0;
  private preservedTurnCount = 0;
  private lastPrefixHashes: string[] = [];
  private nextCompactionAtTokens: number;
  private cueing = false;
  private lastUsedTokens = 0;

  constructor(
    readonly sessionId: string,
    readonly cfg: FoldingLayerConfig,
    private readonly recorder: ExposureRecorder,
  ) {
    this.store = createSessionFoldStore(sessionId, cfg.baseDir);
    this.nextCompactionAtTokens = this.baseCompactionThresholdTokens;
  }

  get baseCompactionThresholdTokens(): number {
    if (
      typeof this.cfg.compactionThresholdTokens === 'number' &&
      Number.isFinite(this.cfg.compactionThresholdTokens) &&
      this.cfg.compactionThresholdTokens > 0
    ) {
      return Math.floor(this.cfg.compactionThresholdTokens);
    }
    return Math.floor(this.cfg.budgetTokens * this.cfg.triggerRatio);
  }

  get compactionThresholdTokens(): number {
    return this.nextCompactionAtTokens;
  }

  get compactionEpoch(): number {
    return this.epochCount;
  }

  get prefixPreservedTurns(): number {
    return this.preservedTurnCount;
  }

  get isCueing(): boolean {
    return this.cueing;
  }

  get usedTokens(): number {
    return this.lastUsedTokens;
  }

  markCompactionBoundary(): void {
    this.pendingSessionCompact = true;
  }

  private applyExisting(messages: readonly AgentMessageLike[]): AgentMessageLike[] {
    if (this.compacted.size === 0 && this.folded.size === 0) {
      return [...messages];
    }
    return messages.map((m) => {
      if (m.role !== 'toolResult' || typeof m.toolCallId !== 'string') return m;
      const comp = this.compacted.get(m.toolCallId);
      if (comp !== undefined) {
        return { ...m, content: [{ type: 'text', text: comp }] };
      }
      const f = this.folded.get(m.toolCallId);
      if (f !== undefined) {
        return { ...m, content: [{ type: 'text', text: f.digest }] };
      }
      return m;
    });
  }

  private resolvedMinSavingsTokens(): number {
    return typeof this.cfg.minSavingsTokens === 'number' &&
      Number.isFinite(this.cfg.minSavingsTokens) &&
      this.cfg.minSavingsTokens >= 0
      ? Math.floor(this.cfg.minSavingsTokens)
      : 2_000;
  }

  private resolvedMinSavingsRatio(): number {
    return typeof this.cfg.minSavingsRatio === 'number' &&
      Number.isFinite(this.cfg.minSavingsRatio) &&
      this.cfg.minSavingsRatio >= 0
      ? Math.min(1, this.cfg.minSavingsRatio)
      : 0.25;
  }

  private resolvedMinHysteresisTokens(): number {
    return typeof this.cfg.minHysteresisTokens === 'number' &&
      Number.isFinite(this.cfg.minHysteresisTokens) &&
      this.cfg.minHysteresisTokens >= 0
      ? Math.floor(this.cfg.minHysteresisTokens)
      : 4_000;
  }

  private requiredThresholdSavingsTokens(tokensBefore: number): number {
    return Math.max(
      this.resolvedMinSavingsTokens(),
      Math.round(tokensBefore * this.resolvedMinSavingsRatio()),
    );
  }

  private updateNextCompactionThreshold(totalAfterTokens: number): void {
    const base = this.baseCompactionThresholdTokens;
    if (!this.cfg.compactionOnly) {
      this.nextCompactionAtTokens = base;
      return;
    }
    const minHysteresis = this.resolvedMinHysteresisTokens();
    const hysteresisStep = Math.max(minHysteresis, Math.floor(this.cfg.budgetTokens * 0.25));
    const minHighStep = Math.max(minHysteresis, Math.floor(this.cfg.budgetTokens * 0.08));
    const ceiling = Math.max(base, Math.floor(this.cfg.budgetTokens * 0.92));
    if (totalAfterTokens >= ceiling) {
      this.nextCompactionAtTokens = totalAfterTokens + minHighStep;
    } else {
      this.nextCompactionAtTokens = Math.max(
        totalAfterTokens + minHighStep,
        Math.min(ceiling, Math.max(base, totalAfterTokens + hysteresisStep)),
      );
    }
  }

  transformContext(messages: readonly AgentMessageLike[]): AgentMessageLike[] {
    let working = this.applyExisting(messages);
    let boundaryTriggered = false;

    // Explicit compaction boundary 1: model invoked context_compact(summary, keep_recent)
    if (this.stagedCompact) {
      boundaryTriggered = true;
      this.epochCount += 1;
      const { summary, keepRecent, callId } = this.stagedCompact;
      const beforeCompact = estimateMessageTokens(working);
      const openResults = working.filter(
        (m) =>
          m.role === 'toolResult' &&
          typeof m.toolCallId === 'string' &&
          m.toolCallId !== callId &&
          !this.compacted.has(m.toolCallId),
      );
      const drop = openResults.slice(0, Math.max(0, openResults.length - keepRecent));
      drop.forEach((m, idx) => {
        if (typeof m.toolCallId !== 'string') return;
        const replacement =
          idx === 0
            ? '[context_compact: your summary of the cleared tool outputs]\n' + summary
            : '[cleared by context_compact]';
        this.compacted.set(m.toolCallId, replacement);
      });
      working = this.applyExisting(messages);
      const afterCompact = estimateMessageTokens(working);
      this.recorder.record('context_compact_applied', 'folding', {
        compaction_epoch: this.epochCount,
        cleared_now: drop.length,
        cleared_total: this.compacted.size,
        keep_recent: keepRecent,
        tokens_before: beforeCompact,
        tokens_after: afterCompact,
      });
      this.stagedCompact = null;
      this.updateNextCompactionThreshold(afterCompact + this.cfg.overheadTokens);
    }

    const msgTokensBefore = estimateMessageTokens(working);
    const totalBefore = msgTokensBefore + this.cfg.overheadTokens;
    const triggerAt = this.nextCompactionAtTokens;
    const room = Math.max(1_000, this.cfg.budgetTokens - this.cfg.overheadTokens);
    const targetMsgTokens = Math.floor(room * this.cfg.targetRatio);

    const hasSessionCompact = this.pendingSessionCompact;
    const crossedThreshold = totalBefore >= triggerAt && msgTokensBefore > targetMsgTokens;

    // Compaction-only folding: fold ONLY when an actual compaction boundary fires
    // (threshold crossed or explicit host compaction event), never mutating earlier turns mid-run.
    if (hasSessionCompact || crossedThreshold) {
      const triggerKind = hasSessionCompact ? 'session_compact' : 'threshold';
      this.pendingSessionCompact = false;
      const keepIds = recentToolCallIds(messages, this.cfg.keepSteps);
      const requiredSavings = hasSessionCompact ? 0 : this.requiredThresholdSavingsTokens(msgTokensBefore);
      const contentCharLen = estimateMessageChars;
      const candidates: Array<{
        toolCallId: string;
        toolName: string;
        isError: boolean;
        body: string;
      }> = [];
      const seenCandidateIds = new Set<string>();
      let runningChars = 0;
      for (const m of working) runningChars += contentCharLen(m);

      for (const m of working) {
        const runningTokens = Math.ceil(runningChars / 4);
        if (
          !hasSessionCompact &&
          runningTokens <= targetMsgTokens &&
          Math.max(0, msgTokensBefore - runningTokens) >= requiredSavings
        ) {
          break;
        }
        if (m.role !== 'toolResult' || typeof m.toolCallId !== 'string') continue;
        if (
          seenCandidateIds.has(m.toolCallId) ||
          this.folded.has(m.toolCallId) ||
          this.compacted.has(m.toolCallId) ||
          keepIds.has(m.toolCallId)
        ) {
          continue;
        }
        if (m.toolName === 'unfold' || m.toolName === 'context_compact') continue;
        const body = messageTextBody(m);
        if (body.length < this.cfg.minChars) continue;
        const toolName = String(m.toolName ?? 'tool');
        const isError = Boolean(m.isError);
        const previewDigest = formatFoldDigest('f0-00000000', toolName, isError, body);
        const oldLen = contentCharLen(m);
        const newLen = JSON.stringify([{ type: 'text', text: previewDigest }]).length;
        if (!hasSessionCompact && newLen >= oldLen) continue;
        seenCandidateIds.add(m.toolCallId);
        candidates.push({ toolCallId: m.toolCallId, toolName, isError, body });
        runningChars -= Math.max(0, oldLen - newLen);
      }

      const previewTokensSaved =
        candidates.length > 0 ? Math.max(0, msgTokensBefore - Math.ceil(runningChars / 4)) : 0;

      const passesSavingsFloor = hasSessionCompact || previewTokensSaved >= requiredSavings;

      if (candidates.length > 0 && passesSavingsFloor) {
        for (const c of candidates) {
          const id = this.store.spill(this.sessionId, c.body);
          const digest = formatFoldDigest(id, c.toolName, c.isError, c.body);
          this.folded.set(c.toolCallId, { id, digest });
        }
        boundaryTriggered = true;
        this.epochCount += 1;
        working = this.applyExisting(messages);
        const msgTokensAfter = estimateMessageTokens(working);
        this.recorder.record('folding_triggered', 'folding', {
          trigger: triggerKind,
          compaction_only: this.cfg.compactionOnly,
          compaction_epoch: this.epochCount,
          threshold_tokens: triggerAt,
          folded_now: candidates.length,
          folded_total: this.folded.size,
          tokens_before: msgTokensBefore,
          tokens_after: msgTokensAfter,
          tokens_saved: Math.max(0, msgTokensBefore - msgTokensAfter),
          required_savings_tokens: requiredSavings,
          budget_tokens: this.cfg.budgetTokens,
        });
        this.updateNextCompactionThreshold(msgTokensAfter + this.cfg.overheadTokens);
      } else if (crossedThreshold) {
        // Nothing eligible or savings below min-savings floor; stay append-only and advance hysteresis.
        this.updateNextCompactionThreshold(totalBefore);
      }
    }

    this.lastUsedTokens = estimateMessageTokens(working) + this.cfg.overheadTokens;
    this.cueing = this.cfg.budgetTokens > 0 && this.lastUsedTokens >= Math.floor(this.cfg.budgetTokens * this.cfg.cueAt);

    const currentHashes = working.map((m) =>
      createHash('sha256').update(JSON.stringify(m)).digest('hex'),
    );
    const matchesPriorPrefix =
      !boundaryTriggered &&
      this.lastPrefixHashes.length > 0 &&
      currentHashes.length >= this.lastPrefixHashes.length &&
      this.lastPrefixHashes.every((h, idx) => currentHashes[idx] === h);

    if (matchesPriorPrefix) {
      this.preservedTurnCount += 1;
      if (this.preservedTurnCount <= 200) {
        this.recorder.record('folding_prefix_preserved', 'folding', {
          turns: 1,
          turn_index: this.preservedTurnCount,
          prior_prefix_messages: this.lastPrefixHashes.length,
          used_tokens: this.lastUsedTokens,
          threshold_tokens: this.nextCompactionAtTokens,
          budget_tokens: this.cfg.budgetTokens,
        });
      }
    }
    this.lastPrefixHashes = currentHashes;

    return working;
  }

  maybeAppendBudgetCue(
    toolName: string,
    content: Array<{ type: string; text?: string; [k: string]: unknown }>,
  ): Array<{ type: string; text?: string; [k: string]: unknown }> | null {
    if (!this.cueing || toolName === 'context_compact') return null;
    const pct = Math.round((100 * this.lastUsedTokens) / Math.max(1, this.cfg.budgetTokens));
    this.recorder.record('budget_warning_triggered', 'folding', {
      pct,
      used_tokens: this.lastUsedTokens,
      budget_tokens: this.cfg.budgetTokens,
      tool: toolName,
    });
    const cue =
      '[context budget: about ' + pct + '% of ' + this.cfg.budgetTokens + ' tokens used. ' +
      'You can call context_compact to replace older tool outputs with your own summary now.]';
    return [...content, { type: 'text', text: cue }];
  }

  unfold(id: string): { found: boolean; text: string; totalChars: number } {
    const res = this.store.unfold(this.sessionId, id, this.cfg.unfoldCap);
    this.recorder.record('unfold_called', 'folding', {
      id,
      found: res.found,
      chars: res.totalChars,
    });
    return res;
  }

  stageCompact(callId: string, summary: string, keepRecent?: number): { keepRecent: number; summaryChars: number } {
    const trimmed = String(summary ?? '').slice(0, 8_000);
    const keep = Math.min(10, Math.max(1, Number(keepRecent ?? 3) || 3));
    this.stagedCompact = { summary: trimmed, keepRecent: keep, callId };
    this.recorder.record('context_compact_called', 'folding', {
      keep_recent: keep,
      summary_chars: trimmed.length,
      used_tokens: this.lastUsedTokens,
    });
    return { keepRecent: keep, summaryChars: trimmed.length };
  }

  cleanup(): void {
    this.store.cleanup();
  }
}

export function registerFoldingLayer(
  pi: PiExtensionLike,
  config: IdealHarnessConfig,
  recorder: ExposureRecorder,
): FoldingController | null {
  if (!config.flags.folding) return null;

  const controller = new FoldingController(config.sessionId, config.folding, recorder);

  pi.on('context', (event: { messages: AgentMessageLike[] }) => {
    if (!Array.isArray(event?.messages)) return undefined;
    const next = controller.transformContext(event.messages);
    return { messages: next };
  });

  pi.on('session_before_compact', () => {
    controller.markCompactionBoundary();
    return undefined;
  });

  pi.on('tool_result', (event: { toolName: string; content: Array<{ type: string; text?: string }> }) => {
    if (!event || !Array.isArray(event.content)) return undefined;
    const updated = controller.maybeAppendBudgetCue(event.toolName, event.content);
    return updated ? { content: updated } : undefined;
  });

  pi.on('session_shutdown', () => {
    controller.cleanup();
  });

  pi.registerTool({
    name: 'unfold',
    label: 'unfold',
    description:
      'Read in full a tool output that was folded at a compaction boundary. Folded outputs say [folded <id>: ...]; pass that id.',
    parameters: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'The id from the [folded <id>: ...] digest, for example f1-a1b2c3d4',
        },
      },
      required: ['id'],
      additionalProperties: false,
    },
    async execute(_callId, params) {
      const id = String(params?.id ?? '');
      const res = controller.unfold(id);
      return { content: [{ type: 'text', text: res.text }], isError: !res.found };
    },
  });
  recorder.noteRegisteredTool('unfold');

  pi.registerTool({
    name: 'context_compact',
    label: 'context_compact',
    description:
      'Trigger an explicit compaction boundary: clear all but your keep_recent newest tool outputs and keep your own summary instead. Write down every fact you still need (file paths, errors, decisions, remaining steps).',
    parameters: {
      type: 'object',
      properties: {
        summary: {
          type: 'string',
          description: 'Your concise summary of the tool outputs being cleared.',
        },
        keep_recent: {
          type: 'integer',
          minimum: 1,
          maximum: 10,
          description: 'How many of the newest tool outputs to keep whole (default 3).',
        },
      },
      required: ['summary'],
      additionalProperties: false,
    },
    async execute(callId, params) {
      const res = controller.stageCompact(callId, String(params?.summary ?? ''), Number(params?.keep_recent ?? 3));
      return {
        content: [
          {
            type: 'text',
            text:
              'Compaction staged (' +
              res.summaryChars +
              ' chars). Outputs older than your ' +
              res.keepRecent +
              ' newest will be cleared at the next compaction boundary.',
          },
        ],
      };
    },
  });
  recorder.noteRegisteredTool('context_compact');

  return controller;
}
