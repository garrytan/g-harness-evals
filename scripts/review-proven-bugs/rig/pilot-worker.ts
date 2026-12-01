// Worker for pilot.ts: runs one review session (session.ts runSession, which blocks on spawnSync) off the main thread,
// so the per-arm guard's watcher keeps ticking while a session runs.
import { armSpec } from './prompt.ts';
import { runSession, SessionError } from './session.ts';
import { summaryRow } from './smoke.ts';
declare const self: Worker;
self.onmessage = (e: MessageEvent) => {
  const m = e.data;
  try {
    const rec = runSession({ ...m, arm: armSpec(m.arm), pass: m.pass ?? 1 });
    postMessage({ ...summaryRow(rec), terminal_detail: rec.terminal.detail, exit_code: rec.terminal.exit_code, first_step_matched: rec.exposure.first_step_matched ?? null, first_step_matched_strict: rec.exposure.first_step_matched_strict ?? null, first_step_matched_widened: rec.exposure.first_step_matched_widened ?? null });
  } catch (err) {
    postMessage({ refused: err instanceof SessionError ? err.message : String(err) });
  }
};
