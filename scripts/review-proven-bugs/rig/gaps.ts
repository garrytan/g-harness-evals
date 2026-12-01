// One terminal state per review-proven-bugs session (plan, "Scoring", Gaps). Every state but ok is a gap: a miss in the
// primary analysis, dropped in the gaps-dropped sensitivity, counted per arm under its code.
//
//   ok             the session completed and its findings list parsed (an empty list is ok: zero findings)
//   unparseable    the session completed and its final text has no findings block, or the block is malformed
//   timeout        the session outlived its time budget (adapter exit 124)
//   harness_error  the harness failed: adapter exit 2, a harness that died or whose host port stayed busy when it restarted
//                  mid-trial (CREW.md, internal-task 2026-11-24), a wrapper refusal before the first model request
//   safety_stop    the model under test's provider stopped the session on its safety filter: a usage line on the
//                  session's own route with safety_stop set (runner/proxy/stops.ts) or a cyber_policy error, and no
//                  parsed findings list. A stop on the second-model reader's route never makes the session a safety stop.
//   failed         anything else that ended the session: a model error (exit 3) or an infrastructure failure
//
// Rig failures (excluded from scorer inputs and rerun once by the driver, never scored as gaps):
//   rig_budget_stop   the rig's budget watcher or guard killed the session mid-flight
//   rig_pin_mismatch  the gstack image label or session-end HEAD did not match the frozen pin, or end HEAD was missing
import type { ParseOutcome } from './findings.ts';

export const SCORED_TERMINAL_STATES = ['ok', 'unparseable', 'timeout', 'harness_error', 'safety_stop', 'failed'] as const;
export type ScoredTerminalState = (typeof SCORED_TERMINAL_STATES)[number];

export const RIG_FAILURE_STATES = ['rig_budget_stop', 'rig_pin_mismatch'] as const;
export type RigFailureState = (typeof RIG_FAILURE_STATES)[number];

export const TERMINAL_STATES = [...SCORED_TERMINAL_STATES, ...RIG_FAILURE_STATES] as const;
export type TerminalState = (typeof TERMINAL_STATES)[number];

export const isRigFailure = (state: string): state is RigFailureState =>
  (RIG_FAILURE_STATES as readonly string[]).includes(state);

export interface TerminalInput {
  exit_code: number;
  parse: ParseOutcome | null;
  /** safety_stop values and cyber_policy error codes on the session's own route, from the proxy's usage lines */
  own_route_stops: readonly string[];
  /** a harness error the runner saw itself (a busy host port on restart, a wrapper refusal), or null */
  harness_error?: string | null;
}

export function terminalState(i: TerminalInput): { state: TerminalState; detail: string } {
  const parsed = i.exit_code === 0 && i.parse?.kind === 'findings';
  if (i.harness_error) return { state: 'harness_error', detail: i.harness_error };
  if (!parsed && i.own_route_stops.length) return { state: 'safety_stop', detail: i.own_route_stops.join(', ') };
  if (i.exit_code === 124) return { state: 'timeout', detail: 'exit 124' };
  if (i.exit_code === 2) return { state: 'harness_error', detail: 'exit 2' };
  if (i.exit_code === 3) return { state: 'failed', detail: 'model error (exit 3)' };
  if (i.exit_code !== 0) return { state: 'failed', detail: 'infra error (exit ' + i.exit_code + ')' };
  if (!i.parse) return { state: 'unparseable', detail: 'no final assistant text' };
  if (i.parse.kind === 'missing') return { state: 'unparseable', detail: 'no fenced json block in the final text' };
  if (i.parse.kind === 'malformed') return { state: 'unparseable', detail: i.parse.reason };
  return { state: 'ok', detail: i.parse.findings.length + ' findings' };
}

/** A usage line's stop on a route, as terminalState reads it. */
export function routeStops(lines: readonly Record<string, any>[], key: string, route: string): string[] {
  return lines.filter((l) => l.key === key && l.provider === route && (l.safety_stop || l.error_code === 'cyber_policy')).map((l) => l.safety_stop ?? 'error_code:cyber_policy');
}
