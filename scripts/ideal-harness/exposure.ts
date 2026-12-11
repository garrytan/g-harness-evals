/**
 * Deterministic exposure instrumentation for Ideal Harness layers.
 *
 * Writes append-only JSONL events and aggregates them into exact boolean + count metrics:
 *   folding_triggered, unfold_called, gskills_resolved, notes_read, lean_review_ran,
 *   stop_gate_checked, stop_gate_reminded
 */

import { appendFileSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync } from 'node:fs';
import { dirname } from 'node:path';
import type {
  ExposureEvent,
  ExposureEventKind,
  ExposureSummary,
  IdealHarnessFlags,
  IdealLayerName,
} from './types.ts';

export class ExposureRecorder {
  readonly events: ExposureEvent[] = [];
  private readonly registeredTools = new Set<string>();

  constructor(
    readonly sessionId: string,
    readonly flags: IdealHarnessFlags,
    readonly logPath?: string,
  ) {
    if (this.logPath) {
      mkdirSync(dirname(this.logPath), { recursive: true });
    }
  }

  noteRegisteredTool(name: string): void {
    this.registeredTools.add(name);
  }

  record(kind: ExposureEventKind, layer: IdealLayerName | 'core', detail: Record<string, unknown> = {}): ExposureEvent {
    const ev: ExposureEvent = {
      at: new Date().toISOString(),
      session_id: this.sessionId,
      kind,
      layer,
      detail,
    };
    this.events.push(ev);
    if (this.logPath) {
      try {
        appendFileSync(this.logPath, JSON.stringify(ev) + '\n', 'utf8');
      } catch {
        // Never crash a live harness turn on log write failure.
      }
    }
    return ev;
  }

  summarize(): ExposureSummary {
    return aggregateExposureEvents(this.events, this.flags, [...this.registeredTools].sort());
  }
}

export const MAX_EXPOSURE_LOG_BYTES = 4 * 1024 * 1024;

export function readExposureLog(logPath: string, maxBytes = MAX_EXPOSURE_LOG_BYTES): ExposureEvent[] {
  let lst;
  try {
    lst = lstatSync(logPath);
  } catch (err: any) {
    if (err?.code === 'ENOENT') return [];
    throw err;
  }
  if (lst.isSymbolicLink() || !lst.isFile()) {
    throw new Error(`Refusing to read non-regular or symlink exposure log: ${logPath}`);
  }
  if (lst.size > maxBytes) {
    throw new Error(`Exposure log exceeds ${maxBytes} byte cap (${lst.size} bytes): ${logPath}`);
  }
  const openFlags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
  const fd = openSync(logPath, openFlags);
  let raw = '';
  try {
    const fst = fstatSync(fd);
    if (!fst.isFile()) throw new Error(`Refusing to read non-regular exposure log: ${logPath}`);
    if (fst.size > maxBytes) throw new Error(`Exposure log exceeds ${maxBytes} byte cap (${fst.size} bytes): ${logPath}`);
    const buf = Buffer.allocUnsafe(fst.size);
    let offset = 0;
    while (offset < fst.size) {
      const n = readSync(fd, buf, offset, fst.size - offset, offset);
      if (n <= 0) break;
      offset += n;
    }
    raw = buf.subarray(0, offset).toString('utf8');
  } finally {
    closeSync(fd);
  }
  const out: ExposureEvent[] = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line) as ExposureEvent;
      if (parsed && typeof parsed.kind === 'string') out.push(parsed);
    } catch {
      // Ignore malformed trailing line if a process was killed mid-write.
    }
  }
  return out;
}

export function aggregateExposureEvents(
  events: readonly ExposureEvent[],
  flags: IdealHarnessFlags,
  registeredTools: readonly string[] = [],
): ExposureSummary {
  const tools = new Set<string>(registeredTools);
  const unfoldIds = new Set<string>();
  const gskillsMatchedIds = new Set<string>();
  const notesFilesRead = new Set<string>();
  const notesFilesUpdated = new Set<string>();
  const layerActivations: Record<IdealLayerName, number> = {
    folding: 0,
    gskills: 0,
    memory_notes: 0,
    lean_review: 0,
    stop_gate: 0,
  };

  let foldEvents = 0;
  let foldedOutputs = 0;
  let tokensSavedEstimate = 0;
  let foldingPrefixPreservedTurns = 0;
  let budgetWarnings = 0;
  let contextCompactCalls = 0;
  let contextCompactClearedCalls = 0;
  let unfoldCalls = 0;
  let unfoldHits = 0;
  let gskillsResolveCalls = 0;
  let gskillsMatchedCalls = 0;
  let gskillsSkillReads = 0;
  let notesReads = 0;
  let notesUpdates = 0;
  let leanReviewCalls = 0;
  let stopGateCalls = 0;
  let stopGateReminds = 0;
  let stopGateErrors = 0;
  let stopGateCapReached = 0;

  for (const ev of events) {
    if (ev.kind === 'extension_loaded' && Array.isArray(ev.detail.registered_tools)) {
      for (const tool of ev.detail.registered_tools) {
        if (typeof tool === 'string') tools.add(tool);
      }
    }
    if (ev.kind === 'folding_triggered') {
      foldEvents += 1;
      foldedOutputs += Number(ev.detail.folded_now ?? 0) || 0;
      tokensSavedEstimate += Math.max(0, Number(ev.detail.tokens_saved ?? 0) || 0);
      layerActivations.folding += 1;
    } else if (ev.kind === 'folding_prefix_preserved') {
      foldingPrefixPreservedTurns += Math.max(1, Number(ev.detail.turns ?? 1) || 1);
    } else if (ev.kind === 'budget_warning_triggered') {
      budgetWarnings += 1;
      layerActivations.folding += 1;
    } else if (ev.kind === 'context_compact_called') {
      contextCompactCalls += 1;
      layerActivations.folding += 1;
    } else if (ev.kind === 'context_compact_applied') {
      if ((Number(ev.detail.cleared_now ?? 0) || 0) > 0) {
        contextCompactClearedCalls += 1;
        layerActivations.folding += 1;
      }
    } else if (ev.kind === 'unfold_called') {
      unfoldCalls += 1;
      if (ev.detail.found === true) unfoldHits += 1;
      if (typeof ev.detail.id === 'string' && ev.detail.id) unfoldIds.add(ev.detail.id);
      layerActivations.folding += 1;
    } else if (ev.kind === 'gskills_resolved') {
      gskillsResolveCalls += 1;
      if (ev.detail.matched === true) {
        gskillsMatchedCalls += 1;
        layerActivations.gskills += 1;
        if (Array.isArray(ev.detail.matched_ids)) {
          for (const id of ev.detail.matched_ids) {
            if (typeof id === 'string' && id) gskillsMatchedIds.add(id);
          }
        }
      }
    } else if (ev.kind === 'gskills_skill_read') {
      gskillsSkillReads += 1;
      layerActivations.gskills += 1;
    } else if (ev.kind === 'memory_notes_prompt_injected') {
      layerActivations.memory_notes += 1;
    } else if (ev.kind === 'notes_read') {
      notesReads += 1;
      if (typeof ev.detail.path === 'string' && ev.detail.path) notesFilesRead.add(ev.detail.path);
      if (ev.detail.layer_active === true) layerActivations.memory_notes += 1;
    } else if (ev.kind === 'notes_updated') {
      notesUpdates += 1;
      if (typeof ev.detail.path === 'string' && ev.detail.path) notesFilesUpdated.add(ev.detail.path);
      if (ev.detail.layer_active === true) layerActivations.memory_notes += 1;
    } else if (ev.kind === 'lean_review_prompt_injected') {
      layerActivations.lean_review += 1;
    } else if (ev.kind === 'lean_review_ran') {
      leanReviewCalls += 1;
      layerActivations.lean_review += 1;
    } else if (ev.kind === 'stop_gate_checked') {
      if (ev.detail.error) {
        stopGateErrors += 1;
      } else {
        stopGateCalls += 1;
        layerActivations.stop_gate += 1;
      }
    } else if (ev.kind === 'stop_gate_reminded') {
      stopGateReminds += 1;
      layerActivations.stop_gate += 1;
    } else if (ev.kind === 'stop_gate_cap_reached') {
      stopGateCapReached += 1;
      layerActivations.stop_gate += 1;
    }
  }

  return {
    flags: { ...flags },
    registered_tools: [...tools].sort(),
    folding_triggered: foldEvents > 0,
    unfold_called: unfoldCalls > 0,
    gskills_resolved: gskillsMatchedCalls > 0,
    notes_read: notesReads > 0,
    lean_review_ran: leanReviewCalls > 0,
    stop_gate_checked: stopGateCalls > 0,
    stop_gate_reminded: stopGateReminds > 0,
    budget_warning_triggered: budgetWarnings > 0,
    context_compact_called: contextCompactCalls > 0,
    notes_updated: notesUpdates > 0,
    counts: {
      fold_events: foldEvents,
      folded_outputs: foldedOutputs,
      tokens_saved_estimate: tokensSavedEstimate,
      folding_prefix_preserved_turns: foldingPrefixPreservedTurns,
      budget_warnings: budgetWarnings,
      context_compact_calls: contextCompactCalls,
      context_compact_cleared_calls: contextCompactClearedCalls,
      unfold_calls: unfoldCalls,
      unfold_hits: unfoldHits,
      gskills_resolve_calls: gskillsResolveCalls,
      gskills_matched_calls: gskillsMatchedCalls,
      gskills_skill_reads: gskillsSkillReads,
      notes_reads: notesReads,
      notes_updates: notesUpdates,
      lean_review_calls: leanReviewCalls,
      stop_gate_calls: stopGateCalls,
      stop_gate_reminds: stopGateReminds,
      stop_gate_errors: stopGateErrors,
      stop_gate_cap_reached: stopGateCapReached,
    },
    unfold_ids: [...unfoldIds].sort(),
    gskills_matched_ids: [...gskillsMatchedIds].sort(),
    notes_files_read: [...notesFilesRead].sort(),
    notes_files_updated: [...notesFilesUpdated].sort(),
    layer_activations: layerActivations,
  };
}
