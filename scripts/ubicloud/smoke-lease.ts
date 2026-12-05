// The default smoke lease for vm-shard.sh, derived from what the metering proxy reserves.
//
// The proxy reserves a call's worst case against the lease before forwarding: the prompt's input tokens plus the output
// cap (--max-output-tokens, 128000 by default) at the model's list price (runner/ledger/budget-ledger.ts, reservationUsd).
// A lease below one reservation refuses the smoke's first call, so the smoke fails before any model is reached
// (gbrain-memory-2026-10's first fan-out: a $0.50 lease against a $1.42 Sonnet reservation, six VMs, exit 4).
//
// Usage: bun scripts/ubicloud/smoke-lease.ts --prereg <prereg.json> --cells a,b [--max-output-tokens 128000] [--concurrency <k>] [--headroom-usd <usd>]
// Prints one figure in dollars: the sum of per-cell single-call allowances across the named harness cells (covering
// prior smoked trials settled on the shared lease) plus the largest concurrent in-flight burst k * R (where k comes
// from HARNESS_CONCURRENCY: OpenClaw 2, Codex 2, others 1, or an explicit --concurrency override) plus any explicit
// --headroom-usd, rounded up to the next $0.50 and never under $1. Exit 2 when a cell's model has no list price; the
// proxy would refuse it too.
//
// callReservationUsd and harnessConcurrency are also imported by scripts/ubicloud/wave2-admit.ts, which sizes wave-2
// leases from the same per-call reservation and harness concurrency table.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type * as Ledger from '../../runner/ledger/budget-ledger.ts';

export const INPUT_ALLOWANCE_TOKENS = 50_000;
/** scripts/run-shard.sh's --max-output-tokens default, which vm-shard.sh passes to the smoke and the shard. */
export const SHARD_MAX_OUTPUT_TOKENS = 128_000;
/** Default max concurrent in-flight model reservations held by each harness during a trial (GST-1715). */
export const HARNESS_CONCURRENCY: Readonly<Record<string, number>> = {
  openclaw: 2,
  codex: 2,
};
export const DEFAULT_HARNESS_CONCURRENCY = 1;

export interface SmokeLeaseCell {
  id: string;
  model?: string;
  harness?: string;
  harness_mode?: string;
}

export interface SmokeLeaseDetail {
  id: string;
  model: string;
  harness: string;
  concurrency: number;
  reservationUsd: number;
  neededUsd: number;
}

/** Max concurrent in-flight reservations for `harness`, honoring an explicit positive integer override when provided. */
export function harnessConcurrency(harness?: string | null, override?: number | null): number {
  if (override !== undefined && override !== null) {
    if (!Number.isSafeInteger(override) || override < 1) throw new Error(`smoke-lease: concurrency must be a positive integer, got ${override}`);
    return override;
  }
  const key = (harness ?? '').trim().toLowerCase();
  return HARNESS_CONCURRENCY[key] ?? DEFAULT_HARNESS_CONCURRENCY;
}

/** What the proxy reserves for one call to `model` (provider:model) at INPUT_ALLOWANCE_TOKENS input tokens and `maxOutputTokens`
 *  output tokens, through the ledger's own chatPrice and reservationUsd, with input at the dearest rate priceRequest can apply:
 *  the cache-write rate when it is above input, and for Anthropic the 1-hour cache write, at the rates of the UTC day of `at`; null when the proxy has no price for the model. */
export function callReservationUsd(ledger: Pick<typeof Ledger, 'chatPrice' | 'reservationUsd'>, model: string, maxOutputTokens: number, at = new Date()): number | null {
  const price = model ? ledger.chatPrice(model, at) : undefined;
  if (!price) return null;
  const [provider, ...rest] = model.split(':');
  return ledger.reservationUsd({
    provider: provider!, model: rest.join(':'), kind: 'chat', input: price.input, output: price.output, cache_read: price.cache_read, cache_write: price.cache_write,
    cacheWritePremium: price.cache_write !== undefined && price.cache_write > price.input, ...(provider === 'anthropic' ? { cacheWrite1h: true } : {}),
    inputTokens: INPUT_ALLOWANCE_TOKENS, maxOutputTokens, ...(price.long ? { long: price.long } : {}),
  });
}

/** Derive the smoke lease in dollars across `cells` (excluding scripted cells): the sum of per-cell spend allowances
 *  (one reservation per smoked trial on the shared lease) plus the peak `k * R` concurrent in-flight reservation burst
 *  plus optional `headroomUsd`, rounded up to $0.50 (floor $1). */
export function smokeLeaseUsd(
  ledger: Pick<typeof Ledger, 'chatPrice' | 'reservationUsd'>,
  cells: readonly SmokeLeaseCell[],
  opts: { maxOutputTokens?: number; concurrency?: number; headroomUsd?: number; at?: Date } = {},
): { leaseUsd: number; details: SmokeLeaseDetail[] } {
  const maxOutputTokens = opts.maxOutputTokens ?? SHARD_MAX_OUTPUT_TOKENS;
  const headroomUsd = opts.headroomUsd ?? 0;
  if (!Number.isFinite(maxOutputTokens) || maxOutputTokens < 0) throw new Error(`smoke-lease: invalid maxOutputTokens ${maxOutputTokens}`);
  if (!Number.isFinite(headroomUsd) || headroomUsd < 0) throw new Error(`smoke-lease: headroomUsd must be non-negative, got ${headroomUsd}`);
  if (opts.concurrency !== undefined) harnessConcurrency(null, opts.concurrency);

  const active = cells.filter(c => c.harness !== 'scripted' && c.harness_mode !== 'scripted');
  const details: SmokeLeaseDetail[] = [];
  let spendAllowance = 0;
  let peakConcurrent = 0;
  for (const cell of active) {
    const reservation = callReservationUsd(ledger, cell.model ?? '', maxOutputTokens, opts.at);
    if (reservation === null) throw new Error(`smoke-lease: no list price for ${cell.model ?? 'no model'} (cell ${cell.id}); the proxy would refuse its calls too`);
    const k = harnessConcurrency(cell.harness, opts.concurrency);
    const concurrentUsd = reservation * k;
    const needed = reservation + concurrentUsd;
    details.push({ id: cell.id, model: cell.model ?? '', harness: cell.harness ?? '', concurrency: k, reservationUsd: reservation, neededUsd: needed });
    spendAllowance += reservation;
    peakConcurrent = Math.max(peakConcurrent, concurrentUsd);
  }
  const total = Math.round((spendAllowance + peakConcurrent + headroomUsd) * 1e6) / 1e6;
  const leaseUsd = Math.max(1, Math.ceil(total / 0.5) * 0.5);
  return { leaseUsd, details };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  let badFlag = false;
  const flag = (name: string): string | undefined => {
    const i = args.lastIndexOf(name);
    if (i < 0) return undefined;
    const v = args[i + 1];
    if (v === undefined || v.startsWith('--')) { badFlag = true; return undefined; }
    return v;
  };
  const preregPath = flag('--prereg');
  const cellIds = flag('--cells')?.split(',').filter(Boolean) ?? [];
  const maxOutputTokens = Number(flag('--max-output-tokens') ?? SHARD_MAX_OUTPUT_TOKENS);
  const concurrencyRaw = flag('--concurrency');
  const concurrency = concurrencyRaw === undefined ? undefined : Number(concurrencyRaw);
  const headroomRaw = flag('--headroom-usd');
  const headroomUsd = headroomRaw === undefined ? 0 : Number(headroomRaw);
  if (
    badFlag
    || !preregPath
    || cellIds.length === 0
    || !Number.isFinite(maxOutputTokens)
    || maxOutputTokens < 0
    || (concurrency !== undefined && (!Number.isSafeInteger(concurrency) || concurrency < 1))
    || !Number.isFinite(headroomUsd)
    || headroomUsd < 0
  ) {
    console.error('smoke-lease: usage: --prereg <prereg.json> --cells a,b [--max-output-tokens <n>] [--concurrency <k>] [--headroom-usd <usd>]');
    process.exit(2);
  }

  // Resolved from the working directory so the pinned checkout's own price table answers, whatever commit this file came from.
  // chatPrice and reservationUsd are the proxy's own lookup and formula (priceRequest in budget-ledger.ts), so a model the
  // proxy prices (its overrides, the harness rows, a dated snapshot id) gets a figure here, and one it refuses is refused here.
  // callReservationUsd already prices the input at the dearest cache-write rate the proxy applies.
  const ledger = await import(resolve(process.cwd(), 'runner/ledger/budget-ledger.ts')) as typeof Ledger;
  const prereg = JSON.parse(readFileSync(preregPath, 'utf8')) as { cells: SmokeLeaseCell[] };
  const cells = prereg.cells.filter(c => cellIds.includes(c.id));

  try {
    const { leaseUsd, details } = smokeLeaseUsd(ledger, cells, { maxOutputTokens, concurrency, headroomUsd });
    for (const d of details) {
      console.error(`smoke-lease: ${d.id} ${d.model} (${d.harness || 'default'}, concurrency ${d.concurrency}): one call reserves up to $${d.reservationUsd.toFixed(2)} (${INPUT_ALLOWANCE_TOKENS} input tokens, ${maxOutputTokens} output tokens; 1+${d.concurrency} reservations -> $${d.neededUsd.toFixed(2)})`);
    }
    if (headroomUsd > 0) console.error(`smoke-lease: adding explicit reservation headroom +$${headroomUsd.toFixed(2)}`);
    console.log(leaseUsd.toFixed(2));
  } catch (e) {
    console.error((e as Error).message);
    process.exit(2);
  }
}
