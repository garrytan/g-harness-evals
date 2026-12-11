#!/usr/bin/env bun
/**
 * The review rig's smoke for the Claude Code and Codex cells (H1, H2, H4): one session per arm on one unit, through one
 * metering proxy in lease mode on the run's internal docker network, then a table of what each session showed. QM's arms
 * run through qm-session.ts.
 *
 *   bun scripts/review-proven-bugs/rig/smoke.ts --unit-dir <units>/<unit dir> --out <dir> --run-id review-proven-bugs-rig-smoke \
 *     --ledger <ledger.sqlite> --lease-usd <cap|auto> [--arms H1-plain,H1-installed,...] [--new-run] [--time-budget 3600] [--fake]
 *
 * --fake runs keyless: the proxy forwards to scripts/frontier-harbor/fake-upstream.ts (capture mode, dummy provider keys),
 * which answers every call with one short text, so a session ends unparseable but every step around it (images, wrapper,
 * gstack setup, the second model's login, the proxy binding, the readers) runs. Without --fake the provider keys must be
 * in this process's environment; only the proxy process reads them.
 *
 * Images: harness-eval/<harness>:rpb-none for plain arms and harness-eval/<harness>:rpb-<pin8> otherwise (the overlay
 * Dockerfiles under harnesses/claude-code/gstack and harnesses/codex/gstack). Claude Code arms run with
 * --security-opt seccomp=unconfined, apparmor=unconfined and systempaths=unconfined (the second-model reader's bubblewrap
 * needs them; an Ubuntu 24.04 host also needs kernel.apparmor_restrict_unprivileged_userns=0), the same for every arm of
 * the cell. Each slot is bound with the arm's own model and its second-model reader's models.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chatPrice, reservationUsd } from '../../../runner/ledger/budget-ledger.ts';
import { RunProxy, trialKey, trialSlug, trialToken } from '../../../runner/trial/proxy.ts';
import { ensureInternalNetwork } from '../../../runner/trial/docker.ts';
import { ARMS, armSpec, type ArmSpec, type Route } from './prompt.ts';
import { GSTACK_PIN, runSession, SessionError } from './session.ts';
import type { SessionRecord } from './record.ts';

export { GSTACK_PIN };
/** The models a slot may call on each route beside the arm's own: the second-model reader picks its own (gstack's Codex
 *  default is gpt-6.3-astra; gpt-6.2-astra kept for pinned older images; Claude Code's CLI default and its small-fast model on the Codex host). */
export const SECOND_MODELS: Readonly<Record<Route, string[]>> = {
  openai: ['openai:gpt-6.3-astra', 'openai:gpt-6.2-astra', 'openai:gpt-6.2-sol'],
  anthropic: ['anthropic:claude-opus-5-5', 'anthropic:claude-sonnet-5-5', 'anthropic:claude-haiku-5-5'],
  openrouter: [],
};
/** The models a harness's own subagents may pick on the arm's route, left at the vendor's choice (R116): every model the
 *  pinned Codex CLI's bundled catalog lists (0.172.0, `codex debug models`, visibility list) that has a price row, the
 *  newest GPT-6.2 ids first. gpt-6.1-terra and gpt-6-sol are listed but unpriced, so the proxy refuses them. At 0.165.0
 *  the catalog predated GPT-6.2 and spawn_agent picked gpt-6-astra and gpt-6.1-sol (H2-told smoke, 2026-11-29). Every arm
 *  of the cell gets the same list. */
export const HARNESS_MODELS: Readonly<Record<'claude-code' | 'codex', string[]>> = {
  'claude-code': [],
  codex: ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6-astra', 'gpt-6.1-sol', 'gpt-6-luna', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna', 'gpt-5.5'].map((m) => 'openai:' + m),
};
export const CLAUDE_SECURITY_OPTS = ['seccomp=unconfined', 'apparmor=unconfined', 'systempaths=unconfined'];

/** Multi-subagent Codex $review fans out 5-6 parallel subagents each reserving against the proxy's 128k output cap. */
export const CODEX_REVIEW_CONCURRENCY = 6;
/** Explicit reservation headroom floor ($25) for multi-subagent Codex review runs (H2-installed / H2-told). */
export const CODEX_REVIEW_HEADROOM_USD = 25;
/** Proxy output cap and per-request prompt allowance used when sizing permitted slot-model reservations. */
export const SMOKE_MAX_OUTPUT_TOKENS = 128_000;
export const SMOKE_INPUT_ALLOWANCE_TOKENS = 100_000;

export const imageFor = (a: ArmSpec, pin = GSTACK_PIN) => 'harness-eval/' + a.harness + ':rpb-' + (a.arm === 'plain' ? 'none' : pin.slice(0, 8));
export const slotModels = (a: ArmSpec) => [...new Set([a.route + ':' + a.model, ...(a.harness === 'qm' ? [] : HARNESS_MODELS[a.harness]), ...a.second_routes.flatMap((r) => SECOND_MODELS[r])])];

/** Largest single-call proxy reservation among the models `a` may invoke at `maxOutputTokens` and `inputTokens`. */
export function slotWorstReservationUsd(a: ArmSpec, maxOutputTokens = SMOKE_MAX_OUTPUT_TOKENS, inputTokens = SMOKE_INPUT_ALLOWANCE_TOKENS, at = new Date()): number {
  const models = a.arm === 'plain'
    ? [...new Set([a.route + ':' + a.model, ...(a.harness === 'qm' ? [] : HARNESS_MODELS[a.harness])])]
    : slotModels(a);
  let maxUsd = 0;
  for (const m of models) {
    const p = chatPrice(m, at);
    if (!p) continue;
    const [provider, ...rest] = m.split(':');
    const usd = reservationUsd({
      provider: provider!,
      model: rest.join(':'),
      kind: 'chat',
      input: p.input,
      output: p.output,
      cache_read: p.cache_read,
      cache_write: p.cache_write,
      cacheWritePremium: p.cache_write !== undefined && p.cache_write > p.input,
      ...(provider === 'anthropic' ? { cacheWrite1h: true } : {}),
      inputTokens,
      maxOutputTokens,
      ...(p.long ? { long: p.long } : {}),
    });
    if (usd > maxUsd) maxUsd = usd;
  }
  return Math.ceil(maxUsd * 100) / 100;
}

/** Worst-case single reservation, max concurrent in-flight requests, and required concurrent reservation headroom for an arm. */
export function armReservationHeadroom(a: ArmSpec): { worstUsd: number; concurrent: number; headroomUsd: number } {
  const told = a.arm === 'told', reader = a.arm !== 'plain';
  const floorWorst = reader && a.second_routes.includes('openai') ? 29 : a.route === 'openrouter' ? 0.1 : 5;
  const worstUsd = Math.max(slotWorstReservationUsd(a), floorWorst);
  const concurrent = told ? 8 : reader ? (a.harness === 'codex' ? CODEX_REVIEW_CONCURRENCY : 4) : 2;
  const raw = Math.ceil(worstUsd * concurrent * 100) / 100;
  const headroomUsd = a.harness === 'codex' && reader ? Math.max(raw, CODEX_REVIEW_HEADROOM_USD) : raw;
  return { worstUsd, concurrent, headroomUsd };
}

/** Recommended smoke lease for `arms`: expected single-PR spend plus the largest arm's concurrent reservation headroom
 *  (sizing from all permitted slot models at the proxy's 128k cap and ensuring at least +$25 headroom for Codex review arms). */
export function reviewSmokeLeaseUsd(arms: readonly ArmSpec[], expectedSpendUsd?: number): { leaseUsd: number; expectedSpendUsd: number; headroomUsd: number } {
  const expected = expectedSpendUsd ?? arms.reduce((sum, a) => sum + (a.arm === 'told' ? 5 : a.arm === 'installed' ? 2 : 1), 0);
  if (!Number.isFinite(expected) || expected < 0) throw new Error('expectedSpendUsd must be a non-negative finite number');
  const headroomUsd = arms.reduce((max, a) => Math.max(max, armReservationHeadroom(a).headroomUsd), 0);
  return { leaseUsd: Math.max(1, Math.ceil(expected + headroomUsd)), expectedSpendUsd: expected, headroomUsd };
}

/** Parse and validate `--lease-usd <cap|auto>` before any network or upstream resource starts. */
export function parseSmokeLeaseUsd(argv: readonly string[], arms: readonly ArmSpec[], fake: boolean): { leaseUsd: number; warning: string | null } {
  const sized = reviewSmokeLeaseUsd(arms);
  const leaseIdx = argv.lastIndexOf('--lease-usd');
  if (leaseIdx < 0) {
    throw new Error('missing --lease-usd (recommended $' + sized.leaseUsd.toFixed(2) + ' for ' + arms.map((a) => a.id).join(',') + '; pass an explicit dollar cap or --lease-usd auto)');
  }
  const raw = argv[leaseIdx + 1];
  if (raw === undefined || raw.startsWith('--')) {
    throw new Error('missing value for --lease-usd (pass a positive dollar cap or --lease-usd auto; recommended $' + sized.leaseUsd.toFixed(2) + ')');
  }
  const leaseUsd = raw === 'auto' ? sized.leaseUsd : Number(raw);
  if (!Number.isFinite(leaseUsd) || leaseUsd <= 0) throw new Error('invalid --lease-usd');
  const warning = !fake && leaseUsd < sized.headroomUsd
    ? 'smoke: warning: --lease-usd $' + leaseUsd.toFixed(2) + ' is below concurrent reservation headroom $' + sized.headroomUsd.toFixed(2) + ' for ' + arms.map((a) => a.id).join(',') + ' (recommended $' + sized.leaseUsd.toFixed(2) + ')'
    : null;
  return { leaseUsd, warning };
}

/** One line per session for the report. */
export function summaryRow(s: SessionRecord) {
  const e = s.exposure;
  return { arm: s.arm_id, terminal: s.terminal.state, parse: s.parse.outcome + ' ' + s.parse.findings, usd: s.cost.usd === null ? 'unpriced' : s.cost.usd.toFixed(4),
    by_route: Object.fromEntries(Object.entries(s.cost.by_route).map(([r, m]) => [r, { requests: m!.requests, refused: m!.refused, usd: m!.usd, models: m!.models }])),
    skill_opened: e.skill_opened, how: e.skill_open_how, first_step_matched: e.first_step_matched ?? null, first_step_matched_strict: e.first_step_matched_strict ?? null, first_step_matched_widened: e.first_step_matched_widened ?? null, readers_started: e.readers_started, readers_returned: e.readers_returned,
    second_model: e.second_model, audit: s.audit.verdict + ' (' + s.audit.gstack_reads + ' gstack refs)', wall_s: Math.round(s.wall_ms / 1000) };
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const flag = (n: string, d?: string) => { const i = argv.lastIndexOf(n); const v = i >= 0 ? argv[i + 1] : d; if (v === undefined) { console.error('missing ' + n); process.exit(64); } return v; };
  const fake = argv.includes('--fake');
  const arms = flag('--arms', ARMS.filter((a) => a.harness !== 'qm').map((a) => a.id).join(',')).split(',').map(armSpec);
  if (arms.some((a) => a.harness === 'qm')) { console.error('QM arms run through qm-session.ts'); process.exit(64); }
  const out = resolve(flag('--out'));
  const runId = flag('--run-id');
  const ledgerPath = resolve(flag('--ledger'));
  const unitDir = resolve(flag('--unit-dir'));
  const timeBudget = Number(flag('--time-budget', '3600'));
  if (!Number.isFinite(timeBudget) || timeBudget <= 0) { console.error('invalid --time-budget'); process.exit(64); }
  let leaseUsd: number;
  try {
    const parsed = parseSmokeLeaseUsd(argv, arms, fake);
    leaseUsd = parsed.leaseUsd;
    if (parsed.warning) console.error(parsed.warning);
  } catch (e) {
    console.error((e as Error).message);
    process.exit(64);
  }
  mkdirSync(out, { recursive: true });
  const net = await ensureInternalNetwork('rpb-smoke');
  let fakeProc: ReturnType<typeof spawn> | null = null;
  const upstream = fake ? 'http://' + net.gateway + ':18799' : null;
  if (fake) fakeProc = spawn(process.execPath, ['scripts/frontier-harbor/fake-upstream.ts', '--listen', net.gateway + ':18799', '--log', join(out, 'fake-requests.jsonl')], { stdio: 'ignore', cwd: resolve(import.meta.dir, '../../..') });
  const proxy = await RunProxy.start({ runId, runDir: join(out, 'proxy'), ledgerPath, leaseUsd,
    allowModels: [...new Set(arms.flatMap(slotModels))], maxOutputTokens: 128000, reachableFromContainers: true, gatewayAddress: net.gateway, newRun: argv.includes('--new-run'),
    ...(fake ? { capture: { upstream: { anthropic: upstream!, openai: upstream! }, dns: null }, upstream: { openrouter: upstream + '/openrouter' } } : {}) });
  const rows: unknown[] = [];
  try {
    for (const a of arms) {
      const trialId = 'rpb-smoke-' + a.id.toLowerCase() + '-' + Date.now().toString(36);
      const slot = trialSlug(trialId), key = trialKey(trialId), token = trialToken(trialId);
      await proxy.bind(slot, key, token, slotModels(a));
      try {
        const rec = runSession({ arm: a, unitDir, pass: 1, image: imageFor(a), baseUrl: proxy.baseUrlFor(slot, a.route), apiKey: token, out: join(out, a.id), trialId,
          timeBudget, network: net.name, hostGateway: net.gateway, securityOpts: a.harness === 'claude-code' ? CLAUDE_SECURITY_OPTS : [], usageLogs: [proxy.usageLog] });
        rows.push(summaryRow(rec));
      } catch (e) {
        rows.push({ arm: a.id, refused: e instanceof SessionError ? e.message : String(e) });
      } finally {
        await proxy.unbind(slot);
        await proxy.finalize(key).catch(() => null);
      }
      writeFileSync(join(out, 'summary.json'), JSON.stringify(rows, null, 2) + '\n');
      console.log(JSON.stringify(rows.at(-1)));
    }
  } finally {
    await proxy.stop();
    fakeProc?.kill();
  }
}
