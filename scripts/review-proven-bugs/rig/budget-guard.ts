#!/usr/bin/env bun
// The review rig's budget guard (internal-task WP2): the start rule before a session and the watcher during one, on the ledger's
// settled spend plus a stated bound on what is in flight (runner/ledger/budget-ledger.ts ledgerTotals / LedgerRunStatus
// and stopReached), never on committed_usd. committed_usd counts every open request at its whole reservation (128,000
// output tokens), so in Stage-0 the $20 start rule fired at $16 "committed" with about $9 settled, and the $24.75 watcher
// at $29.5 with $14.5 settled.
//
// exposure = settled_usd + in_flight_bound, where settled_usd is main's LedgerRunStatus.settled_usd (reconciled plus
// charged reservations) and in_flight_bound is a parameter:
//   <usd>     a fixed dollar bound, for example the most one session can hold at once
//   largest   the largest single reservation in flight now (max_inflight_reserved_usd)
//   all       every reservation in flight now (inflight_reserved_usd, what committed_usd adds)
// The watcher stops when exposure reaches the hard stop (via budget-ledger.ts stopReached). The start rule also refuses a
// session when the guard's session limit is reached (sessions with an open request, by the proxy's trial key, optionally
// only keys matching a pattern), and counts the next session's largest single reservation when it is above the in-flight
// bound.
//
// Stage-0b runs under C1 (internal-task, 2026-11-30): settled spend plus the largest single in-flight reservation stays under a
// $20 hard stop, and told sessions run one at a time: --mode c1.
//
// After Stage-0b (internal-task, 2026-11-30: "Use the size the reader actually requests (a realistic max_tokens) or a per-arm
// lease, so a guard sized by one request's 128k worst case can't stop a counted run partway"):
//   requested  an in-flight bound: the sum of all currently open requests sized by what each asked for. The proxy already
//              reserves a request's own output limit when it states one (metering-proxy.ts injects the lease's cap only
//              when it states none), so a reservation is kept as it is except on a REQUESTED_OUTPUT route, a client that
//              states no output limit (Codex CLI), where the cap's share is replaced by the route's stated output bound.
//              Stage-0b's stop was one: gstack's gpt-6.2-astra reader (codex exec) reserved $7.65 (128,000 output tokens
//              at $40/M plus its body's bytes at the cache-write rate) and settled at $0.13.
//   per-arm    a lease per arm sized to that arm's budget: the guard stops only on the arm's settled spend plus a stated
//              per-arm in-flight bound (dollars, or requested). --mode per-arm --arm-budget-usd <n> --in-flight-bound <b>
//              [--told], read on the arm's own run id. The proxy's lease cap stays above the budget by perArmLeaseUsd's
//              headroom, so the proxy never refuses a request the guard lets through.
//
//   bun scripts/review-proven-bugs/rig/budget-guard.ts --ledger <ledger.sqlite> [--run-id <id> ...]
//     (--mode c1 | --mode per-arm --arm-budget-usd <n> --in-flight-bound <usd|requested> [--told]
//      | --hard-stop-usd <n> --in-flight-bound <usd|largest|all|requested> [--max-sessions <n>] [--sessions-matching <re>])
//     [--start [--next-reservation-usd <n>]]
// Prints one JSON line. Exit 0: go on (or start); 3: stop (or do not start); 64: usage or no ledger.
import { existsSync } from 'node:fs';
import { BudgetRun, ledgerPaths, ledgerTotals, readLedger, stopReached, type LedgerEntry, type LedgerRunStatus } from '../../../runner/ledger/budget-ledger.ts';
import { canonicalLookup, priceOnDate } from '../../../runner/pricing/model-pricing.ts';

export type InFlightBound = number | 'largest' | 'all' | 'requested';

/** Routes whose client states no output limit, so the proxy reserves the lease's whole cap on each request, with the
 *  output bound the guard counts instead. Every openai request in the review arms comes from Codex CLI (H2's own calls,
 *  and gstack's second-model reader, codex exec, in H1 and H4), which sends no max_output_tokens. 16,384 tokens is 11x
 *  the largest output of Stage-0b's 119 Codex requests (1,444 on gpt-6.2-sol; 308 on gpt-6.2-astra). A request that
 *  writes more bills up to (its output - 16,384) x the output rate above what the guard counted. */
export const REQUESTED_OUTPUT: Readonly<Record<string, number>> = { 'openai:gpt-6.2-sol': 16_384, 'openai:gpt-6.2-astra': 16_384 };

/** Conservative bytes-per-input-token ratio for Codex CLI JSON request bodies on REQUESTED_OUTPUT routes. The metering
 *  proxy reserves 1 JSON byte as 1 input token (metering-proxy.ts Buffer.byteLength + 64), which inflates input by ~4.6x
 *  and falsely trips OpenAI's 272k long-prompt cliff at ~65k real tokens ($13.15-$28.31 reserved vs $0.05-$0.38 actual).
 *  Across all 3,411 pilot Codex requests (602 gpt-6.2-astra, 2,809 gpt-6.2-sol), empirical bytes/token ranged from 3.90
 *  to 5.67 (median 4.62), 0 crossed 272k real tokens, and pricing ceil(bytes / 4) + 16,384 output stays >= 2.4x above
 *  actual spend on every request while still charging long-prompt rates when estimated real input exceeds 272k tokens. */
export const REQUESTED_BYTES_PER_TOKEN = 4;

/** One open reservation sized by what its request actually asks for. On a REQUESTED_OUTPUT route whose reservation holds
 *  the lease's whole output cap, we invert metering-proxy.ts's byte-level reservationUsd to recover body bytes, estimate
 *  real input tokens at REQUESTED_BYTES_PER_TOKEN, select short vs long-prompt rates on those estimated input tokens, and
 *  price the output share at the route's bound. Anything else keeps its reservation (its own stated limit or small cap). */
export function requestedUsd(e: Pick<LedgerEntry, 'description' | 'reserved_usd' | 'created_at'>, capTokens: number | null): number {
  const model = /^\S+/.exec(e.description)?.[0] ?? '';
  const bound = REQUESTED_OUTPUT[model];
  const row = canonicalLookup(model);
  if (bound === undefined || !row || !capTokens || capTokens <= bound) return e.reserved_usd;
  const rates = priceOnDate(row, e.created_at ? new Date(e.created_at) : new Date());
  const shortIn = Math.max(rates.cache_write ?? 0, rates.input);
  const shortOut = rates.output;
  if (!(shortIn > 0)) return e.reserved_usd;
  const lp = rates.long_prompt;
  let bodyBytes: number;
  if (lp) {
    const longIn = Math.max(lp.cache_write ?? 0, lp.input);
    const longOut = lp.output;
    const longFloor = (lp.threshold_tokens * longIn + capTokens * longOut) / 1e6;
    if (longIn > 0 && e.reserved_usd > longFloor) bodyBytes = (e.reserved_usd * 1e6 - capTokens * longOut) / longIn;
    else if (e.reserved_usd >= (capTokens * shortOut) / 1e6) bodyBytes = (e.reserved_usd * 1e6 - capTokens * shortOut) / shortIn;
    else return e.reserved_usd;
  } else {
    if (e.reserved_usd < (capTokens * shortOut) / 1e6) return e.reserved_usd;
    bodyBytes = (e.reserved_usd * 1e6 - capTokens * shortOut) / shortIn;
  }
  const estInputTokens = Math.ceil(Math.max(0, bodyBytes) / REQUESTED_BYTES_PER_TOKEN);
  const useLong = !!lp && estInputTokens > lp.threshold_tokens;
  const effIn = useLong ? Math.max(lp!.cache_write ?? 0, lp!.input) : shortIn;
  const effOut = useLong ? lp!.output : shortOut;
  return (estInputTokens * effIn + bound * effOut) / 1e6;
}

export type GuardSpend = Pick<
  LedgerRunStatus,
  'settled_usd' | 'measured_usd' | 'inflight_reserved_usd' | 'max_inflight_reserved_usd'
> & {
  in_flight_requests: number;
  in_flight_sessions: string[];
  /** Sum of requestedUsd across all currently open requests. Used by the 'requested' in-flight bound. */
  requested_inflight_usd: number;
  /** Largest single open request's requestedUsd (diagnostic). */
  requested_largest_usd: number;
};

export type GuardSpendInput = Pick<
  GuardSpend,
  'settled_usd' | 'inflight_reserved_usd' | 'max_inflight_reserved_usd' | 'in_flight_sessions'
> & { requested_inflight_usd?: number; requested_largest_usd?: number };

const sessionTag = (description: string) => /\[([^\]]+)\]\s*$/.exec(description)?.[1] ?? null;

/** Ledger totals (settled_usd, measured_usd, inflight_reserved_usd, max_inflight_reserved_usd) over every run or the
 *  named ones, plus open session counts and both the sum and largest of open requests sized by requestedUsd against
 *  each request's run cap. */
export function guardSpend(o: { ledgerPath: string; runIds?: readonly string[] | null }): GuardSpend {
  const snap = readLedger(o.ledgerPath);
  const entries = o.runIds?.length ? snap.entries.filter((e) => o.runIds!.includes(e.run_id)) : snap.entries;
  const totals = ledgerTotals({ ...snap, entries });
  const open = entries.filter((e) => e.actual_usd === null);
  const caps = new Map<string, number | null>();
  const cap = (run: string) => { if (!caps.has(run)) caps.set(run, BudgetRun.leaseMaxOutputTokens(o.ledgerPath, run)); return caps.get(run)!; };
  const openRequested = open.map((e) => requestedUsd(e, cap(e.run_id)));
  return {
    settled_usd: totals.settled_usd,
    measured_usd: totals.measured_usd,
    inflight_reserved_usd: totals.inflight_reserved_usd,
    max_inflight_reserved_usd: totals.max_inflight_reserved_usd,
    in_flight_requests: open.length,
    in_flight_sessions: [...new Set(open.map((e) => sessionTag(e.description) ?? 'untagged'))].sort(),
    requested_inflight_usd: openRequested.reduce((a, b) => a + b, 0),
    requested_largest_usd: openRequested.reduce((m, x) => Math.max(m, x), 0),
  };
}
export interface GuardOptions { hardStopUsd: number; inFlightBound: InFlightBound; maxSessions: number | null; sessionsMatching: RegExp | null }

/** C1: settled + the largest single in-flight reservation under $20; told sessions one at a time. */
export const C1: GuardOptions = { hardStopUsd: 20, inFlightBound: 'largest', maxSessions: 1, sessionsMatching: /-told-/ };

export interface GuardDecision { stop: boolean; reason: string | null; exposure_usd: number; bound_usd: number; sessions_in_flight: string[]; split: GuardSpendInput }

/** Per-arm lease mode: the arm's budget is the hard stop, the in-flight bound is stated per arm, and told arms run one
 *  session at a time. */
export function perArm(budgetUsd: number, inFlightBound: number | 'requested', told: boolean): GuardOptions {
  if (!(budgetUsd > 0)) throw new Error('an arm budget must be a positive dollar amount');
  return { hardStopUsd: budgetUsd, inFlightBound, maxSessions: told ? 1 : null, sessionsMatching: told ? /-told-/ : null };
}

/** The proxy lease cap for an arm: its budget plus room for the reservations the proxy holds at their worst case while
 *  the guard counts them smaller (concurrent requests x the largest worst-case reservation), so the proxy's lease never
 *  refuses a request the guard allows. */
export const perArmLeaseUsd = (budgetUsd: number, worstReservationUsd: number, concurrent: number) => budgetUsd + worstReservationUsd * concurrent;

export function boundUsd(split: Pick<GuardSpend, 'inflight_reserved_usd' | 'max_inflight_reserved_usd'> & { requested_inflight_usd?: number; requested_largest_usd?: number }, bound: InFlightBound): number {
  if (bound === 'requested') {
    if (split.requested_inflight_usd !== undefined) return split.requested_inflight_usd;
    if (split.requested_largest_usd !== undefined) return split.requested_largest_usd;
    throw new Error("the requested bound needs guardSpend's requested_inflight_usd");
  }
  return bound === 'largest' ? split.max_inflight_reserved_usd : bound === 'all' ? split.inflight_reserved_usd : bound;
}

/** The watcher's decision (start: false) or the start rule's (start: true, with the next session's expected
 *  reservation when known). Under 'requested', open requests sum together with nextReservationUsd at start so up to 8
 *  concurrent requests cannot exceed the hard stop; other modes take max(bound, nextReservationUsd). */
export function guard(split: GuardSpendInput, o: GuardOptions, start: { nextReservationUsd: number } | false = false): GuardDecision {
  const currentBound = boundUsd(split, o.inFlightBound);
  const bound = start
    ? (o.inFlightBound === 'requested' ? currentBound + start.nextReservationUsd : Math.max(currentBound, start.nextReservationUsd))
    : currentBound;
  const exposure = split.settled_usd + bound;
  const sessions = split.in_flight_sessions.filter((s) => !o.sessionsMatching || o.sessionsMatching.test(s));
  const base = { exposure_usd: exposure, bound_usd: bound, sessions_in_flight: sessions, split };
  if (stopReached({ settled_usd: exposure }, o.hardStopUsd)) return { ...base, stop: true, reason: 'settled $' + split.settled_usd.toFixed(4) + ' + in-flight bound $' + bound.toFixed(4) + ' reaches the $' + o.hardStopUsd.toFixed(2) + ' hard stop' };
  if (start && o.maxSessions !== null && sessions.length >= o.maxSessions) return { ...base, stop: true, reason: sessions.length + ' session(s) still in flight (' + sessions.join(', ') + '); the limit is ' + o.maxSessions + ' at a time' };
  return { ...base, stop: false, reason: null };
}

export function parseBound(v: string): InFlightBound {
  if (v === 'largest' || v === 'all' || v === 'requested') return v;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new Error('--in-flight-bound must be largest, all, requested or a dollar amount, not ' + JSON.stringify(v));
  return n;
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const many = (k: string) => argv.flatMap((a, i) => (a === k && argv[i + 1] !== undefined ? [argv[i + 1]!] : []));
  const one = (k: string) => many(k).at(-1);
  const usage = (m: string): never => { console.error('budget-guard: ' + m); process.exit(64); };
  const ledger = one('--ledger') ?? usage('--ledger <ledger.sqlite> is required');
  if (!existsSync(ledgerPaths(ledger).ledger)) usage('no ledger at ' + ledger + '; a guard never reads a missing ledger as $0');
  let o: GuardOptions;
  if (one('--mode') === 'c1') o = C1;
  else if (one('--mode') === 'per-arm') {
    let bound: InFlightBound;
    try { bound = parseBound(one('--in-flight-bound') ?? usage('--mode per-arm needs --in-flight-bound <usd|requested>')); } catch (e) { usage((e as Error).message); }
    if (bound! === 'largest' || bound! === 'all') usage('--mode per-arm takes a stated dollar bound or requested, not ' + bound!);
    try { o = perArm(Number(one('--arm-budget-usd')), bound! as number | 'requested', argv.includes('--told')); } catch (e) { usage((e as Error).message); }
  } else if (one('--mode') !== undefined) usage('--mode must be c1 or per-arm');
  else {
    const stop = Number(one('--hard-stop-usd'));
    if (!(stop > 0)) usage('--hard-stop-usd <dollars> is required without --mode');
    let bound: InFlightBound;
    try { bound = parseBound(one('--in-flight-bound') ?? usage('--in-flight-bound is required without --mode')); } catch (e) { usage((e as Error).message); }
    const max = one('--max-sessions');
    if (max !== undefined && !(Number.isSafeInteger(Number(max)) && Number(max) > 0)) usage('--max-sessions takes a positive whole number, not ' + JSON.stringify(max));
    o = { hardStopUsd: stop, inFlightBound: bound!, maxSessions: max === undefined ? null : Number(max), sessionsMatching: one('--sessions-matching') ? new RegExp(one('--sessions-matching')!) : null };
  }
  const next = Number(one('--next-reservation-usd') ?? 0);
  if (!(Number.isFinite(next) && next >= 0)) usage('--next-reservation-usd takes dollars, not ' + JSON.stringify(one('--next-reservation-usd')));
  const start = argv.includes('--start') ? { nextReservationUsd: next } : false;
  const known = new Set(readLedger(ledger).runs.map((r) => r.run_id));
  const unknown = many('--run-id').filter((id) => !known.has(id));
  if (unknown.length) usage('no run ' + unknown.join(', ') + ' in ' + ledger + '; a guard never reads an unknown run as $0');
  const d = guard(guardSpend({ ledgerPath: ledger, runIds: many('--run-id') }), o!, start);
  console.log(JSON.stringify({ stop: d.stop, reason: d.reason, exposure_usd: d.exposure_usd, bound_usd: d.bound_usd, sessions_in_flight: d.sessions_in_flight, ...d.split, mode: one('--mode') ?? 'custom', in_flight_bound: o!.inFlightBound, hard_stop_usd: o!.hardStopUsd, start: !!start }));
  process.exit(d.stop ? 3 : 0);
}
