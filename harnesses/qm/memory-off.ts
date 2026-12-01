// The QM config pi-memory-off: QM as shipped with its own memory switched off through its deployment settings, for the
// return-to-project plan tasks (tasks/multiuser/return/README.md). No QM code changes.
//
// QM reads three settings at startup (src/config.ts; parsers in src/memory/policy.ts):
//   MEMORY_RECALL=off   no notebook scope is recalled into a turn (recallMemoryScopes returns none), so no memory block;
//   MEMORY_CAPTURE=off  no post-turn capture (settle.ts) and no writable notebook (turn-context.ts gives the turn no write scope);
//   MEMORY_CARD=off     no brain cards (main from 2026-11-24; ignored by the 77024e79 pin, which has no cards).
// With recall and capture off a turn gets no memoryAccess at all, so the agent's memory tool has no notebook to read or
// write. Checked in QM at 77024e79 (harnesses/qm/pin.json) and at main 03346a71 (2026-11-29).
//
// The runner gives core these through the compose override's core environment (coreEnv in runner/trial/trial.ts), so
// compose.yaml, and every other config's stack, is unchanged. prepare.sh refuses pi-memory-off unless recall and capture
// arrive as off, so a path that does not set them (harnesses/run-trial.sh) stops instead of running with memory on.

export const MEMORY_OFF_CONFIG_NAME = 'pi-memory-off';
export const QM_MEMORY_OFF_CORE_ENV: Readonly<Record<string, string>> = { MEMORY_RECALL: 'off', MEMORY_CAPTURE: 'off', MEMORY_CARD: 'off' };

/** The core environment a QM cell's config adds: the memory-off settings for pi-memory-off, nothing for any other cell. */
export const qmMemoryOffEnv = (cell: { harness: string; config?: string }): Record<string, string> =>
  cell.harness === 'qm' && cell.config === MEMORY_OFF_CONFIG_NAME ? { ...QM_MEMORY_OFF_CORE_ENV } : {};
