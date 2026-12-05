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
//                  parsed findings list, unless a later HTTP 402 proxy lease refusal ended the session instead. A stop
//                  on the second-model reader's route never makes the session a safety stop.
//   failed         anything else that ended the session: a terminal HTTP 402 proxy lease stop, a model error (exit 3),
//                  or an infrastructure failure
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
  /** terminal HTTP 402 proxy lease refusal on the session's own route, or null */
  own_route_lease_stop?: string | null;
  /** a harness error the runner saw itself (a busy host port on restart, a wrapper refusal), or null */
  harness_error?: string | null;
}

export function terminalState(i: TerminalInput): { state: TerminalState; detail: string } {
  const parsed = i.exit_code === 0 && i.parse?.kind === 'findings';
  if (i.harness_error) return { state: 'harness_error', detail: i.harness_error };
  if (!parsed && i.own_route_lease_stop && i.exit_code !== 124) return { state: 'failed', detail: i.own_route_lease_stop };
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

const isSafetyStop = (l: Record<string, any>) => Boolean(l.safety_stop || l.error_code === 'cyber_policy');
const isProxyLeaseStop = (l: Record<string, any>) => l.outcome === 'refused' && l.status === 402;
const isForwardedSuccess = (l: Record<string, any>) =>
  l.outcome === 'forwarded' && (l.status === undefined || (l.status >= 200 && l.status < 300)) && !isSafetyStop(l);

const lineAtMs = (l: Record<string, any>): number => (typeof l.at === 'string' ? Date.parse(l.at) : Number.NaN);

/** Whether event `a` started after event `b`. Metering-proxy lines stamp `at` at request arrival while logging on
 *  completion, so an already-in-flight request settling after a 402 has `a.at < b.at` and is not treated as recovery. */
function startedAfter(a: Record<string, any>, aIdx: number, b: Record<string, any>, bIdx: number): boolean {
  const aAt = lineAtMs(a);
  const bAt = lineAtMs(b);
  if (Number.isFinite(aAt) && Number.isFinite(bAt) && aAt !== bAt) return aAt > bAt;
  return aIdx > bIdx;
}

function lastOwnStopIndices(own: readonly Record<string, any>[]): { lastSafety: number; lastLease: number } {
  let lastSafety = -1;
  let lastLease = -1;
  for (let idx = 0; idx < own.length; idx++) {
    const line = own[idx]!;
    if (isSafetyStop(line) && (lastSafety < 0 || startedAfter(line, idx, own[lastSafety]!, lastSafety))) lastSafety = idx;
    if (isProxyLeaseStop(line) && (lastLease < 0 || startedAfter(line, idx, own[lastLease]!, lastLease))) lastLease = idx;
  }
  return { lastSafety, lastLease };
}

/** Terminal HTTP 402 proxy lease refusal on a route, or null if none occurred, a later safety stop superseded it, or a
 *  new own-route forwarded success started after the refusal (indicating the session recovered). */
export function routeLeaseStop(lines: readonly Record<string, any>[], key: string, route: string): string | null {
  const own = lines.filter((l) => l.key === key && l.provider === route);
  const { lastSafety, lastLease } = lastOwnStopIndices(own);
  if (lastLease < 0) return null;
  const leaseLine = own[lastLease]!;
  if (lastSafety >= 0 && startedAfter(own[lastSafety]!, lastSafety, leaseLine, lastLease)) return null;
  if (own.some((l, idx) => isForwardedSuccess(l) && startedAfter(l, idx, leaseLine, lastLease))) return null;
  const reason = typeof leaseLine.reason === 'string' && leaseLine.reason.trim() ? leaseLine.reason.trim() : null;
  return reason ? 'proxy lease stop (HTTP 402): ' + reason : 'proxy lease stop (HTTP 402)';
}

/** A usage line's safety stops on a route, as terminalState reads them. Earlier stops superseded by a terminal HTTP 402
 *  proxy lease refusal are omitted so a recovered subagent cyber_policy error cannot mask a terminal lease stop. */
export function routeStops(lines: readonly Record<string, any>[], key: string, route: string): string[] {
  if (routeLeaseStop(lines, key, route) !== null) return [];
  const own = lines.filter((l) => l.key === key && l.provider === route);
  const { lastSafety, lastLease } = lastOwnStopIndices(own);
  if (lastSafety < 0) return [];
  if (lastLease >= 0 && startedAfter(own[lastSafety]!, lastSafety, own[lastLease]!, lastLease)) {
    return own
      .filter((l, idx) => isSafetyStop(l) && startedAfter(l, idx, own[lastLease]!, lastLease))
      .map((l) => l.safety_stop ?? 'error_code:cyber_policy');
  }
  return own.filter(isSafetyStop).map((l) => l.safety_stop ?? 'error_code:cyber_policy');
}
