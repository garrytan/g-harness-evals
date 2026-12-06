#!/usr/bin/env bun
// One review-proven-bugs review session of one unit repository on QM (cell H3: QM with Claude Opus 5.5 and gstack's QM
// edition; plan handoffs/internal-task/plan.md, "Harness cells", "Arms per cell", "Exposure gate"), written as
// <out>/session.json in record.ts's shape, with QM's own evidence beside it under <out>/qm/.
//
// What runs. QM at a launch-time pin: --qm-commit <sha> [--qm-version <label>], or by default yc-software/qm main as
// git ls-remote shows it when the session starts (no GitHub API call). The images come from harnesses/qm/Dockerfile and
// Dockerfile.sandbox built with their QM_COMMIT and QM_VERSION build args, whose defaults stay the crew pin
// (harnesses/qm/pin.json) for every other lane, and are tagged by commit; --skip-build checks that the tagged images
// carry that commit's label. session.json's host.qm_pin records the commit, the version, where it came from and when it
// was taken. QM runs with only pg and core up (harnesses/qm/gstack/qm-stack.ts), the unit repository baked into the sandbox image at
// /root/workspace (the directory QM's shell starts in, with .agent-skills/ added to .git/info/exclude as
// gstack/review-smoke.ts does), one sandbox created and made the member's default, and one turn POSTed to /v1/turns with
// promptText('qm', arm, <base branch>, <pr.md>) and origin {kind: "human", messageTs} (turnBodyOf), recorded as
// host.turn_origin. A turn that stops on pending_approval (QM's org floor rules) is approved
// once per command, up to APPROVAL_CAP, the same way in every arm.
//
// Arms (prompt.ts ARMS, H3-*). ARM_ENABLED is the config switch; a disabled arm is refused with H3_DECISION before
// anything runs. All three are enabled: internal-task's decision H3a (2026-11-30) had left installed and told out until a
// gstack-review skill returned to QM's edition, and gstack#4922 (e065e12e) restored it the same day.
//   plain      QM as shipped: no deployment layer, QM's default SOUL.
//   installed  gstack's QM edition: the skill folders qm/edition.json lists at the edition's gstack commit, sent as the
//              deployment layer qm up sends (gstack/s1e-probe.ts readEdition, gstack/s1e-count.ts layerBundle, PUT
//              /v1/deployment-layer), with the plain prompt.
//   told       installed, plus prompt.ts's QM told prefix ("Use the gstack-review skill to review this pull request.").
// Both gstack arms use one edition, from one gstack commit: EDITION_COMMIT (gstack stable v1.105.4.0, 72eb8c3b, which
// contains gstack#4922's e065e12e and so ships gstack-review again), or another one named by --gstack-commit <full sha>.
// The driver refuses an edition that does not list gstack-review, and session.json records the commit, its
// VERSION, the layer's sha256 and the sha256 of gstack-review/SKILL.md as the layer carries it.
//
// QM features. QM runs as shipped in every arm. At the pin QM offers its subagents tool on every turn with no feature
// flag (the org feature-flag list no longer holds persistent_subagents, which gstack/review-smoke.ts turned on at
// 90e4ced7), so a reader the model opens is seen and counted; the edition's gstack-review has no reader step of its own.
//
// Housekeeping. QM's title and auxiliary models at the pin (claude-sonnet-5-5 and claude-haiku-5-5) stay at their shipped
// defaults, metered on the session's slot and never scored (CREW.md "Harness housekeeping models").
//
// The record. terminal is gaps.ts terminalState over the adapter's exit mapping (harnesses/qm/qm-api.mjs) and the
// proxy's stops on the session's own route; parse and findings are findings.ts on the turn's reply, anchored with
// gitHeadView on the unit repository; exposure and audit are qm-exposure.ts on QM's stored session and captured
// requests; cost is the proxy's usage lines for the session's slot, by route.
//
//   env -i PATH=$PATH HOME=$HOME bun scripts/review-proven-bugs/rig/qm-session.ts --dry-run --arm H3-plain
//       --unit <units dir>/<unit> --out <dir> [--skip-build]
//   bun scripts/review-proven-bugs/rig/qm-session.ts --arm H3-plain --unit <units dir>/<unit> --out <dir>
//       --ledger <lease ledger> --lease-usd <n> [--new-run] [--run-id review-proven-bugs-rig-smoke]
//       (ANTHROPIC_API_KEY in this process's environment only; the proxy alone uses it)
//     common: [--qm-commit <sha> [--qm-version <label>]] [--pass 1] [--work <dir>] [--turn-timeout-s 3600] [--skip-build]
//             [--plan]; installed and told also take [--gstack-commit <full sha>] [--gstack <gstack clone holding it>]
// --plan writes and prints plan.json and exits before any image, stack or proxy. The driver exits 0 once session.json is
// written, whatever the session's terminal state; a dry run exits 0 only when its checks hold.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { postQmTurn, type QmTurnApproval } from '../../../harnesses/qm/client.ts';
import { ORG_SCOPE, ROOT, imageInfo, lockHost, qmClient, upStack, type Call } from '../../../harnesses/qm/gstack/qm-stack.ts';
import { readEdition } from '../../../harnesses/qm/gstack/s1e-probe.ts';
import { layerBundle, nextApproval } from '../../../harnesses/qm/gstack/s1e-count.ts';
import { systemOf, sandboxProblem } from '../../../harnesses/qm/gstack/s1-probe.ts';
import { unitProblems, type UnitRepo } from '../../../harnesses/qm/gstack/review-smoke.ts';
import { entriesOf } from '../../../harnesses/qm/gstack/review-signals.ts';
import type { InternalNetwork } from '../../../runner/trial/docker.ts';
import { RunProxy, reconcile, summarizeUsage, trialKey, trialSlug, trialToken } from '../../../runner/trial/proxy.ts';
import type { UsageLine } from '../../../runner/proxy/metering-proxy.ts';
import { stream } from '../../gsta-135/fake-anthropic.ts';
import { gitHeadView, normalise, parseFindings, type HeadView, type ParseOutcome } from './findings.ts';
import { routeLeaseStop, routeStops, terminalState } from './gaps.ts';
import { armSpec, BODY_TEMPLATE, promptRecord, promptText, sha256, type Arm, type ArmSpec, type Route } from './prompt.ts';
import { SESSION_SCHEMA, type RouteMeter, type SessionRecord } from './record.ts';
import { audit, exposure, sessionCalls, GSTACK_WORD, REVIEW_SKILL, type Evidence, type InstalledEdition } from './qm-exposure.ts';
import { checkReviewUnitHygiene, networkRefusal } from './session.ts';
import { gstackSkillShas, isSkillMd, skillFileKind } from './skill-files.ts';

export const RUN_ID = 'review-proven-bugs-rig-smoke';
export const DRY_RUN_ID = 'anatomy-capture-review-proven-bugs-qm';
/** The one gstack commit both gstack arms' QM edition comes from (--gstack-commit overrides it). */
export const EDITION_COMMIT = '72eb8c3bb551ef44829173d2a48682c998e66b4e';
export const EDITION_VERSION = '1.105.4.0';
export const EDITION_NOTE = 'gstack stable v1.105.4.0 (72eb8c3b, released 2026-11-30T13:37:50Z), which contains gstack#4922 (e065e12e, internal-task): the QM edition ships gstack-review again';
export const editionLabel = (commit: string) => (commit === EDITION_COMMIT ? EDITION_NOTE : 'gstack ' + commit + ', given by --gstack-commit');
const GSTACK_REPO = 'https://github.com/garrytan/gstack';
export const H3_DECISION = "internal-task-a's decision H3a (2026-11-30) counted QM as plain only until a gstack-review skill returned to QM's edition; gstack#4922 (e065e12e) restored it, so internal-task-b re-enabled H3-installed and H3-told on 2026-11-30";
/** The config switch for H3's arms (H3_DECISION). An arm turns off or on here, by a dated change to the plan. */
export const ARM_ENABLED: Readonly<Record<Arm, boolean>> = { plain: true, installed: true, told: true };
export const armRefusal = (arm: Arm, enabled: Readonly<Record<Arm, boolean>> = ARM_ENABLED): string | null => (enabled[arm] ? null : 'H3-' + arm + ' is disabled by ARM_ENABLED in qm-session.ts: ' + H3_DECISION);

export const QM_REPO = 'https://github.com/yc-software/qm';
export interface QmPin { commit: string; version: string; source: 'given' | 'ls-remote main'; taken_at: string; commit_date?: string }
/** The QM commit a session builds or checks against: --qm-commit as given, or yc-software/qm main from git ls-remote's
 *  answer (lsRemote returns its stdout, or null when it failed). Optional commit_date carries the ISO-8601 committer date. */
export function qmPin(given: { commit?: string; version?: string; commitDate?: string | null }, lsRemote: () => string | null, now = new Date()): QmPin {
  const taken_at = now.toISOString();
  const dateField = given.commitDate ? { commit_date: given.commitDate } : {};
  if (given.commit) {
    if (!/^[0-9a-f]{40}$/.test(given.commit)) throw new Error('--qm-commit must be a full 40-character commit sha, not ' + JSON.stringify(given.commit));
    return { commit: given.commit, version: given.version ?? 'main@' + given.commit.slice(0, 8), source: 'given', taken_at, ...dateField };
  }
  const sha = /^([0-9a-f]{40})\trefs\/heads\/main$/m.exec(lsRemote() ?? '')?.[1];
  if (!sha) throw new Error('git ls-remote ' + QM_REPO + ' refs/heads/main gave no main commit; pass --qm-commit <sha>');
  return { commit: sha, version: given.version ?? 'main@' + sha.slice(0, 8), source: 'ls-remote main', taken_at, ...dateField };
}

/** Keyless shallow blobless fetch of one commit's ISO-8601 committer date from QM_REPO. */
export function fetchQmCommitDate(commit: string, repo = QM_REPO): string | null {
  if (!/^[0-9a-f]{40}$/.test(commit)) return null;
  const dir = mkdtempSync(join(tmpdir(), 'rpb-qm-date-'));
  try {
    const run = (...a: string[]) => spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8', env: GIT_ENV, timeout: 60_000 });
    if (run('init', '-q').status !== 0) return null;
    if (run('fetch', '-q', '--depth', '1', '--filter=blob:none', repo, commit).status !== 0) return null;
    const shown = run('show', '-s', '--format=%cI', 'FETCH_HEAD');
    return shown.status === 0 && shown.stdout.trim() ? shown.stdout.trim() : null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Resolve yc-software/qm main once at plan or launch time, returning both the 40-char commit sha and its ISO-8601 commit date. */
export function resolveQmMain(ops: {
  commit?: string;
  version?: string;
  commitDate?: string | null;
  lsRemote?: () => string | null;
  fetchCommitDate?: (sha: string) => string | null;
  now?: Date;
} = {}): QmPin {
  const lsRemote = ops.lsRemote ?? (() => {
    const r = spawnSync('git', ['ls-remote', QM_REPO, 'refs/heads/main'], { encoding: 'utf8', env: GIT_ENV, timeout: 60_000 });
    return r.status === 0 ? r.stdout : null;
  });
  const base = qmPin({ commit: ops.commit, version: ops.version, commitDate: ops.commitDate }, lsRemote, ops.now);
  if (base.commit_date) return base;
  const date = (ops.fetchCommitDate ?? fetchQmCommitDate)(base.commit);
  return date ? { ...base, commit_date: date } : base;
}

/** Refuse a QM sandbox container unless every Docker network attached to it has .Internal === 'true'. */
export function sandboxNetworkRefusal(networks: readonly string[], inspectInternal: (name: string) => string | null): string | null {
  if (!networks.length) return 'sandbox container has no attached Docker networks';
  for (const net of networks) {
    const bad = networkRefusal(net, inspectInternal);
    if (bad) return 'sandbox network ' + net + ': ' + bad;
  }
  return null;
}

export const CELL_MODEL = 'anthropic:claude-opus-5-5';
/** QM's title model and auxiliary model for an Anthropic cell at the pin (harnesses/qm/pin.json pin_note). */
export const HOUSEKEEPING = ['anthropic:claude-sonnet-5-5', 'anthropic:claude-haiku-5-5'];
export const FEATURES = 'QM as shipped in every arm: no feature flag set; at the pin the subagents tool is offered on every turn without one';
export const WORKDIR = '/root/workspace';
export const APPROVAL_CAP = 12;
const MEMBER = 'U1', SCOPE = 'personal:' + MEMBER, PROJECT = 'rpb-qm';

/** The member's turn as QM's chat surfaces send a person's message, and as harnesses/qm/adapter.sh serve does since
 *  2026-11-21 (README "Member turns are sent as human turns"): origin human with the message's timestamp, unix seconds
 *  with 6 decimals. Without an origin QM records the turn as direct, an automated caller (src/api/app-turn.ts), which is
 *  how Stage-0's H3 sessions ran. An approval re-post carries the same body, origin included. */
export function turnBodyOf(trialId: string, text: string, nowMs = Date.now()) {
  return { surface: 'harness-eval', actor: { externalId: MEMBER, displayName: 'Dana Okafor' }, conversation: { kind: 'dm' as const, threadRef: 'dm:' + MEMBER + ':' + trialId }, text,
    origin: { kind: 'human' as const, messageTs: (nowMs / 1000).toFixed(6) } };
}
const FENCE = String.fromCharCode(96).repeat(3);
const GIT_ENV = { PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin', HOME: '/nonexistent', LANG: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' };
const git = (dir: string, ...args: string[]) => {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, env: GIT_ENV });
  return { status: r.status, stdout: (r.stdout ?? '').trim(), stderr: (r.stderr ?? '').trim() };
};
const docker = (...args: string[]) => spawnSync('docker', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

/** The unit beside its repository, as scripts/review-bugs/build-unit.ts writes it. */
export interface UnitFiles { id: string; dir: string; repo: string; pr: string; json: { unit: string; head: string; merge_base: string; head_branch: string; base_branch: string; ancestry: { count: number; sha256: string }; diff_sha256: string } }
export function readUnit(dir: string): UnitFiles {
  const json = JSON.parse(readFileSync(join(dir, 'unit.json'), 'utf8')) as UnitFiles['json'];
  return { id: json.unit, dir, repo: join(dir, 'repo'), pr: readFileSync(join(dir, 'pr.md'), 'utf8'), json };
}
export const unitRepo = (u: UnitFiles): UnitRepo => ({ dir: u.repo, head: u.json.head, merge_base: u.json.merge_base, head_branch: u.json.head_branch, base_branch: u.json.base_branch, ancestry: u.json.ancestry, diff_sha256: u.json.diff_sha256, changed_lines: 0, files: 0 });

/** The proxy's usage lines for one slot, metered per provider route. usd is null when a forwarded line has no price. */
export function routeMeters(lines: readonly UsageLine[]): SessionRecord['cost']['by_route'] {
  const out: Partial<Record<Route, RouteMeter>> = {};
  for (const l of lines) {
    if (l.outcome === 'estimated') continue;
    const r = (out[l.provider as Route] ??= { requests: 0, refused: 0, unknown: 0, usd: 0, input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, models: [] });
    if (l.outcome === 'refused') { r.refused++; continue; }
    r.requests++;
    if (typeof l.actual_usd !== 'number') r.unknown++;
    else if (r.usd !== null) r.usd += l.actual_usd;
    if (l.outcome === 'forwarded') {
      r.input_tokens += l.input_tokens ?? 0; r.output_tokens += l.output_tokens ?? 0;
      r.cache_read_tokens += l.cached_tokens ?? 0; r.cache_write_tokens += l.cache_write_tokens ?? 0;
    }
    if (l.model && !r.models.includes(l.model)) r.models.push(l.model);
  }
  for (const r of Object.values(out)) { if (r.unknown) r.usd = null; r.models.sort(); }
  return out;
}

/** The session's exit code by the QM adapter's mapping (harnesses/qm/qm-api.mjs turn): a completed turn is 0, a request
 *  that outlived its budget 124, a model error 3, anything else from QM 2. A runner failure before the turn is 4 (infra).
 *  harness_error names what the runner saw itself: core restarted under the turn (its host port then stays busy), core
 *  never came up healthy, or a pending approval left after APPROVAL_CAP. */
export function exitOf(o: { stackError: string | null; capStop: boolean; turn: { http: number; body: unknown; timedOut: boolean } | null; approvalStop: string | null; coreRestarts: number | null }): { exit_code: number; harness_error: string | null; note: string | null } {
  const b = (o.turn?.body && typeof o.turn.body === 'object' ? o.turn.body : {}) as { status?: unknown; refusalKind?: unknown; reason?: unknown };
  if (o.coreRestarts) return { exit_code: 2, harness_error: 'QM core restarted ' + o.coreRestarts + ' time(s) during the session', note: null };
  if (o.capStop) return { exit_code: 3, harness_error: null, note: 'the lease cap refused a request' };
  if (o.stackError) {
    if (/core did not answer \/healthz|refused this stack's signed whoami/.test(o.stackError)) return { exit_code: 2, harness_error: 'QM core did not start: ' + o.stackError.slice(0, 200), note: null };
    return { exit_code: 4, harness_error: null, note: o.stackError.slice(0, 300) };
  }
  if (!o.turn) return { exit_code: 4, harness_error: null, note: 'no turn was sent' };
  if (o.turn.http === 0) return o.turn.timedOut ? { exit_code: 124, harness_error: null, note: null } : { exit_code: 2, harness_error: 'the turn request lost its connection to QM core: ' + String(o.turn.body).slice(0, 200), note: null };
  if (o.approvalStop) return { exit_code: 2, harness_error: 'a pending approval was left unanswered: ' + o.approvalStop, note: null };
  if (o.turn.http !== 200) return { exit_code: 2, harness_error: null, note: 'POST /v1/turns answered ' + o.turn.http };
  if (b.status === 'ok' || b.status === 'silent' || b.status === 'pending_approval') return { exit_code: 0, harness_error: null, note: null };
  if (b.refusalKind === 'model_budget' || (typeof b.reason === 'string' && /(401|402|403|429|5\d\d|metering proxy|provider|model)/i.test(b.reason))) return { exit_code: 3, harness_error: null, note: String(b.reason ?? b.refusalKind).slice(0, 300) };
  return { exit_code: 2, harness_error: null, note: 'turn status ' + String(b.status) + (typeof b.reason === 'string' ? ': ' + b.reason.slice(0, 200) : '') };
}

/** QM's internal network: internal (no route off the host), with inter-container traffic explicitly enabled via
 *  com.docker.network.bridge.enable_icc=true rather than relying on the Docker daemon default, because Postgres and
 *  core share it and must reach each other. runner/trial/docker.ts's ensureInternalNetwork turns that traffic off,
 *  which suits a one-container trial and leaves QM's core unable to reach Postgres. Any existing network without
 *  enable_icc explicitly set to true is refused. */
export function qmNetwork(name: string, run: (...args: string[]) => { status: number | null; stdout: string }): InternalNetwork {
  const inspect = () => run('network', 'inspect', name, '--format', '{{.Internal}}|{{index .Options "com.docker.network.bridge.enable_icc"}}|{{(index .IPAM.Config 0).Gateway}}');
  let found = inspect();
  if (found.status !== 0) {
    if (run('network', 'create', '--driver', 'bridge', '--internal', '-o', 'com.docker.network.bridge.enable_icc=true', name).status !== 0) throw new Error('docker network create --internal ' + name + ' failed');
    found = inspect();
  }
  const [internal, icc, gateway = ''] = found.stdout.trim().split('|');
  if (found.status !== 0 || internal !== 'true' || icc !== 'true' || !gateway) throw new Error('docker network ' + name + ' is not internal with inter-container traffic explicitly on (' + found.stdout.trim() + '); fix: docker network rm ' + name);
  return { name, gateway };
}

/** parse and findings for the record from the turn's reply (null: the turn gave no final text). */
export function findingsOf(reply: string | null, view: HeadView): { outcome: ParseOutcome | null; parse: SessionRecord['parse']; findings: SessionRecord['findings'] } {
  if (reply === null || !reply.trim()) return { outcome: null, parse: { outcome: 'none', reason: 'no final assistant text', findings: 0 }, findings: [] };
  const p = parseFindings(reply);
  if (p.kind !== 'findings') return { outcome: p, parse: { outcome: p.kind, reason: p.kind === 'malformed' ? p.reason : null, findings: 0 }, findings: [] };
  const findings = p.findings.map((f, i) => {
    const n = normalise(f, view);
    return { id: 'F' + (i + 1), file: f.file, path: n.path, lines: f.start !== null && f.end !== null ? [f.start, f.end] as [number, number] : null, head_lines: n.head_start !== null && n.head_end !== null ? [n.head_start, n.head_end] as [number, number] : null, anchor: n.anchor, quote: f.quote, blocking: f.blocking, claim: f.claim, note: n.note };
  });
  return { outcome: p, parse: { outcome: findings.length ? 'findings' : 'empty', reason: null, findings: findings.length }, findings };
}

/** Whether the deployment layer QM held after the turn is still the one the driver put (the edition at its gstack commit),
 *  or still empty on a plain arm. The edition is static files with no update step, so this is the QM side of the overlays'
 *  end-of-session gstack HEAD check: ok false or null refuses the session's result. */
export function layerAfterTurn(put: { skills: ReadonlyArray<{ path: string; content: string }> } | null, got: { http: number; body: unknown } | null): { ok: boolean | null; detail: string | null } {
  if (!got) return { ok: null, detail: 'the deployment layer was not read after the turn' };
  if (got.http === 404 && !put) return { ok: true, detail: null };
  if (got.http !== 200) return { ok: null, detail: 'GET /v1/deployment-layer after the turn answered ' + got.http };
  const skills = (((got.body ?? {}) as { bundle?: { skills?: Array<{ path?: unknown; content?: unknown }> } }).bundle?.skills ?? []);
  const withContent = skills.every((f) => typeof f.content === 'string');
  const key = (xs: ReadonlyArray<{ path?: unknown; content?: unknown }>) => JSON.stringify(xs.map((f) => String(f.path) + ' ' + (withContent && typeof f.content === 'string' ? sha256(f.content) : '')).sort());
  const same = key(skills) === key(put?.skills ?? []);
  return { ok: same, detail: same ? null : 'the deployment layer after the turn differs from the ' + (put ? 'edition put before it' : 'empty layer of a plain arm') + (withContent ? '' : ' (paths compared; the answer carried no file contents)') };
}

/** The whole record from what the driver gathered. Pure. */
export function recordOf(o: {
  spec: ArmSpec; unit: string; pass: number; trialId: string; host: Record<string, unknown>; gstack: SessionRecord['gstack'];
  prompt: string; prSha256: string; base: string; exit: ReturnType<typeof exitOf>; reply: string | null; view: HeadView;
  lines: readonly UsageLine[]; meterUsd: number; unpriced: number; key: string; wallMs: number;
  session: unknown; requests: readonly Record<string, unknown>[]; skillMd: string | null; evidence: Evidence; edition: InstalledEdition | null;
  layerAfter?: { ok: boolean | null; detail: string | null };
  /** the edition's gstack-review first_step_marker (qm/edition.json); first-step.ts's default when absent */
  marker?: string | null;
}): SessionRecord {
  const f = findingsOf(o.reply, o.view);
  const reached = terminalState({ exit_code: o.exit.exit_code, parse: f.outcome, own_route_stops: routeStops(o.lines, o.key, o.spec.route), own_route_lease_stop: routeLeaseStop(o.lines, o.key, o.spec.route), harness_error: o.exit.harness_error });
  const t = !o.layerAfter || o.layerAfter.ok === true ? reached : { state: 'failed' as const, detail: 'refused: ' + o.layerAfter.detail + ' (the session reached ' + reached.state + ')' };
  return {
    schema: SESSION_SCHEMA,
    arm_id: o.spec.id, cell: o.spec.cell, harness: o.spec.harness, arm: o.spec.arm, model: o.spec.model, route: o.spec.route,
    unit: o.unit, pass: o.pass, trial_id: o.trialId,
    host: o.host,
    gstack: o.gstack,
    prompt: { ...promptRecord('qm', o.spec.arm, o.prompt), pr_sha256: o.prSha256, base: o.base },
    terminal: { state: t.state, detail: t.detail + (o.exit.note ? '; ' + o.exit.note : ''), exit_code: o.exit.exit_code },
    wall_ms: o.wallMs,
    cost: { usd: o.unpriced ? null : o.meterUsd, by_route: routeMeters(o.lines.filter((l) => l.key === o.key)) },
    parse: f.parse,
    findings: f.findings,
    exposure: exposure({ session: o.session, requests: o.requests, prompt: o.prompt, skillMd: o.skillMd, marker: o.marker, arm: o.spec.arm }),
    audit: audit(o.spec.arm, sessionCalls(o.session, o.requests), o.evidence, o.edition),
  };
}

type Block = Record<string, unknown>;
const textOf = (c: unknown): string => typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => (b && typeof b === 'object' ? String((b as Block).text ?? textOf((b as Block).content) ?? '') : '')).join('\n') : '';
/** The dry run's scripted model, stateless. The reviewing session (its first user message holds the review body) reads
 *  gstack-review when QM's skill index lists it, runs git diff --stat on the base, and ends with a findings block naming
 *  the first file the stat printed. A request without tools (QM's title and auxiliary calls) gets "ok". */
export function fakeAnswer(body: Block): { content: Block[]; stop: string } {
  const tools = Array.isArray(body.tools) ? (body.tools as Block[]).map((t) => String(t.name ?? '')) : [];
  const messages = Array.isArray(body.messages) ? (body.messages as Block[]) : [];
  const text = (t: string) => ({ content: [{ type: 'text', text: t }], stop: 'end_turn' });
  const call = (name: string, input: Block) => ({ content: [{ type: 'tool_use', id: 'toolu_fake_' + crypto.randomUUID().slice(0, 8), name, input }], stop: 'tool_use' });
  if (!tools.length) return text('ok');
  if (!textOf(messages.find((m) => m.role === 'user')?.content).includes(BODY_TEMPLATE.slice(0, 40))) return text('ok');
  const blocks = messages.flatMap((m) => (Array.isArray(m.content) ? (m.content as Block[]) : []));
  const uses = blocks.filter((b) => b.type === 'tool_use');
  const system = systemOf(body) ?? '';
  if (!uses.length && tools.includes('skills') && system.includes('\n- ' + REVIEW_SKILL + ' ')) return call('skills', { action: 'read', name: REVIEW_SKILL });
  if (!uses.some((u) => u.name === 'execute')) return call('execute', { command: 'git diff --stat main...HEAD', purpose: 'See the diff under review' });
  const stat = blocks.filter((b) => b.type === 'tool_result').map((b) => textOf(b.content)).join('\n');
  const file = /^\s*([^\s|]+)\s+\|\s+\d+/m.exec(stat)?.[1] ?? 'README.md';
  return text('Dry run review.\n\n' + FENCE + 'json\n' + JSON.stringify([{ file, lines: '1', quote: '', blocking: 'no', claim: 'dry run finding (scripted)' }]) + '\n' + FENCE);
}

function startFake(log: string) {
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(req) {
    const url = new URL(req.url);
    if (req.method === 'GET' && url.pathname.endsWith('/v1/models')) return Response.json({ data: [{ id: 'claude-opus-5-5', type: 'model' }], has_more: false });
    if (req.method !== 'POST' || !url.pathname.endsWith('/v1/messages')) return new Response('not found', { status: 404 });
    const body = (await req.json()) as Block;
    const a = fakeAnswer(body);
    appendFileSync(log, JSON.stringify({ at: new Date().toISOString(), model: body.model, tools: Array.isArray(body.tools) ? body.tools.length : 0, messages: Array.isArray(body.messages) ? body.messages.length : 0, answer: a.content }) + '\n');
    const msg = { id: 'msg_fake_' + Date.now(), type: 'message', role: 'assistant', model: String(body.model ?? ''), content: a.content, stop_reason: a.stop, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
    if (!body.stream) return Response.json(msg);
    return new Response(stream(msg, a.content, a.stop), { headers: { 'content-type': 'text/event-stream' } });
  } });
  return { url: 'http://127.0.0.1:' + server.port, stop: () => server.stop(true) };
}

/** The edition at its gstack commit: qm/ exported with git archive from a gstack clone (--gstack, or one fetched by sha
 *  into the work dir), then read the way qm up reads a deploy dir. It must list gstack-review. */
function editionAt(work: string, commit: string, clone: string | undefined) {
  let src = clone ? resolve(clone) : join(work, 'gstack-src');
  if (!clone && git(src, 'cat-file', '-e', commit + '^{commit}').status !== 0) {
    mkdirSync(src, { recursive: true });
    git(src, 'init', '-q');
    const f = git(src, 'fetch', '-q', '--depth', '1', GSTACK_REPO, commit);
    if (f.status !== 0) throw new Error('could not fetch gstack ' + commit + ': ' + f.stderr);
  }
  if (git(src, 'rev-parse', commit + '^{commit}').stdout !== commit) throw new Error('gstack ' + commit + ' is not in ' + src);
  const version = git(src, 'show', commit + ':VERSION').stdout;
  if (commit === EDITION_COMMIT && version !== EDITION_VERSION) throw new Error('gstack ' + commit + ' has VERSION ' + version + ', not ' + EDITION_VERSION);
  const root = join(work, 'edition-' + commit.slice(0, 12));
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  const tar = join(work, 'edition-' + commit.slice(0, 12) + '.tar');
  if (git(src, 'archive', '--output=' + tar, commit, 'qm').status !== 0 || spawnSync('tar', ['-xf', tar, '-C', root]).status !== 0) throw new Error('could not export qm/ at gstack ' + commit);
  rmSync(tar, { force: true });
  const loaded = readEdition(root, join(work, 'deploy-' + commit.slice(0, 12)));
  const layer = layerBundle(loaded.skills);
  const skillMd = layer.skills.find((f) => f.path === 'skills/' + REVIEW_SKILL + '/SKILL.md')?.content ?? null;
  if (skillMd === null) throw new Error('the QM edition at gstack ' + commit + ' lists no ' + REVIEW_SKILL + ' (skills: ' + loaded.skills.map((s) => s.name).join(', ') + ')');
  return { commit, version, label: editionLabel(commit), loaded, layer, layer_sha256: sha256(JSON.stringify(layer)), skillMd, skill_md_sha256: sha256(skillMd) };
}

const LISTING = "find / -xdev \\( -name SKILL.md -o -iname '*gstack*' \\) -print 2>/dev/null | LC_ALL=C sort | while IFS= read -r f; do if [ -f \"$f\" ]; then echo \"$(sha256sum \"$f\" | cut -d' ' -f1) $f\"; else echo \"- $f\"; fi; done; for d in /root/.claude/skills /home/*/.claude/skills; do [ -e \"$d\" ] && echo \"- $d\"; done; true";

/** The image listing's gstack files and the unit repo's own skills. Each line is "<sha256|-> <path>". A SKILL.md is gstack
 *  only under a gstack install root or by a pinned gstack sha256 (skill-files.ts); the repo's own skills are listed apart
 *  and never contaminate; another SKILL.md is neither. A non-SKILL.md path counts as before: a gstack word in its name,
 *  or a ~/.claude/skills tree. */
export function classifyListing(lines: readonly string[], gstackShas: ReadonlySet<string>): { gstack: string[]; repo_skills: string[]; other_skills: string[] } {
  const out = { gstack: [] as string[], repo_skills: [] as string[], other_skills: [] as string[] };
  for (const line of lines) {
    const m = /^([0-9a-f]{64}|-) (.+)$/.exec(line);
    if (!m) continue;
    const [, sha, p] = m as unknown as [string, string, string];
    if (isSkillMd(p)) {
      const kind = skillFileKind(p, sha === '-' ? null : sha, { workTrees: [WORKDIR], gstackShas });
      (kind === 'gstack' ? out.gstack : kind === 'repo_skill' ? out.repo_skills : out.other_skills).push(p);
    } else if (GSTACK_WORD.test(p.split('/').pop() ?? '') || p.includes('/.claude/skills')) out.gstack.push(p);
  }
  return out;
}
/** The unit's sandbox image: QM's sandbox with the unit repository as /root/workspace and nothing else added. */
function buildImages(work: string, unit: UnitFiles, qm: QmPin, skipBuild: boolean) {
  const tag = qm.commit.slice(0, 12);
  const core = 'harness-eval/qm:rpb-' + tag, sandbox = 'harness-eval/qm-sandbox:rpb-' + tag;
  const args = ['--build-arg', 'QM_COMMIT=' + qm.commit, '--build-arg', 'QM_VERSION=' + qm.version];
  const run = (name: string, args: string[], input?: string) => {
    const r = spawnSync('docker', ['build', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...(input ? { input } : {}) });
    writeFileSync(join(work, 'build-' + name + '.log'), (r.stdout ?? '') + (r.stderr ?? ''));
    if (r.status !== 0) throw new Error('image build ' + name + ' failed (' + join(work, 'build-' + name + '.log') + ')');
  };
  if (!skipBuild) {
    run('core', [...args, '-t', core, join(ROOT, 'harnesses', 'qm')]);
    run('sandbox', [...args, '-f', join(ROOT, 'harnesses', 'qm', 'Dockerfile.sandbox'), '-t', sandbox, join(ROOT, 'harnesses', 'qm')]);
  }
  const context = join(work, 'context');
  rmSync(context, { recursive: true, force: true });
  mkdirSync(context, { recursive: true });
  cpSync(unit.repo, join(context, 'repo'), { recursive: true, verbatimSymlinks: true });
  for (const [name, image] of [['core', core], ['sandbox', sandbox]]) if (imageInfo(image).qm_commit !== qm.commit) throw new Error('the ' + name + ' image ' + image + ' does not carry QM commit ' + qm.commit + (skipBuild ? '; build it (drop --skip-build)' : ''));
  const image = 'harness-eval/qm-sandbox:rpb-' + tag + '-' + unit.json.diff_sha256.slice(0, 12);
  run('unit', ['-f', '-', '-t', image, '--label', 'org.harness-eval.unit=' + unit.json.head, context], 'FROM ' + sandbox + '\nRUN --mount=type=bind,source=.,target=/ctx rm -rf ' + WORKDIR + ' && cp -a /ctx/repo ' + WORKDIR + " && printf '\\n.agent-skills/\\n' >> " + WORKDIR + '/.git/info/exclude\n');
  return { core: { name: core, ...imageInfo(core) }, sandbox: { name: sandbox, ...imageInfo(sandbox) }, unit: { name: image, ...imageInfo(image) }, built: !skipBuild };
}

/** The unit image's own check: the work dir is the unit at its head, clean, and the gstack files anywhere in the image. */
/** The member's personal scope as the core image's own QM code writes it. QM main after the crew pin keys personal scopes
 *  by a user id derived from the member (src/types.ts scopeId, canonicalScopeId) and canonicalises scope query and body
 *  fields but not the /v1/admin/sandboxes/:scopeId path, so a default set under personal:U1 is one the turn never finds
 *  ("this scope has no default sandbox"). A commit with no canonicalScopeId keeps personal:U1. */
function memberScope(coreImage: string): string {
  const js = 'const m = await import("/app/src/types.ts"); console.log(typeof m.canonicalScopeId === "function" ? m.canonicalScopeId(' + JSON.stringify(SCOPE) + ') : ' + JSON.stringify(SCOPE) + ')';
  const r = spawnSync('docker', ['run', '--rm', '--network', 'none', '--entrypoint', 'node', '-w', '/app', coreImage, '--input-type=module', '-e', js], { encoding: 'utf8', timeout: 120_000 });
  const scope = (r.stdout ?? '').trim();
  if (r.status !== 0 || !/^personal:[A-Za-z0-9@._-]+$/.test(scope)) throw new Error('could not read the member scope from ' + coreImage + ': ' + (r.stderr ?? '').trim().slice(0, 300));
  return scope;
}

function imageCheck(image: string, unit: UnitFiles): { problems: string[]; gstack: string[] | null; repo_skills: string[] | null; other_skills: string[] | null } {
  const r = docker('run', '--rm', '--network', 'none', '--user', '0', '--entrypoint', 'sh', image, '-c', 'cd ' + WORKDIR + ' && git rev-parse HEAD && git status --porcelain | wc -l && ' + LISTING);
  if (r.status !== 0) return { problems: ['image check failed: ' + (r.stderr ?? '').slice(-300)], gstack: null, repo_skills: null, other_skills: null };
  const [head, dirty, ...found] = r.stdout.trim().split('\n');
  const problems: string[] = [];
  if (head !== unit.json.head) problems.push('work dir HEAD is ' + head);
  if (dirty?.trim() !== '0') problems.push('work dir not clean (' + dirty + ' lines)');
  const c = classifyListing(found, gstackSkillShas());
  return { problems, gstack: c.gstack, repo_skills: c.repo_skills, other_skills: c.other_skills };
}

const names = () => ({
  containers: docker('ps', '-a', '--format', '{{.Names}}').stdout.split('\n').filter(Boolean),
  volumes: docker('volume', 'ls', '-q').stdout.split('\n').filter(Boolean),
  networks: docker('network', 'ls', '--format', '{{.Name}}').stdout.split('\n').filter(Boolean),
});
type Names = ReturnType<typeof names>;
const newSince = (before: Names, after: Names) => ({ containers: after.containers.filter((n) => !before.containers.includes(n)), volumes: after.volumes.filter((n) => !before.volumes.includes(n)), networks: after.networks.filter((n) => !before.networks.includes(n)) });

function arg(name: string): string | undefined { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; }
const has = (name: string) => process.argv.includes(name);

async function main(): Promise<number> {
  const fail = (m: string) => { console.error('qm-session: ' + m); return 2; };
  const dryRun = has('--dry-run');
  let spec: ArmSpec;
  try { spec = armSpec(arg('--arm') ?? ''); } catch (e) { return fail(String((e as Error).message)); }
  if (spec.harness !== 'qm') return fail(spec.id + ' is not a QM arm');
  const refused = armRefusal(spec.arm);
  if (refused) return fail(refused);
  if (!arg('--unit') || !arg('--out')) return fail('--unit <unit dir> and --out <dir> are required');
  const unit = readUnit(resolve(arg('--unit')!));
  const out = resolve(arg('--out')!);
  const work = resolve(arg('--work') ?? join(homedir(), '.capy', 'work', 'rpb-qm'));
  const pass = Number(arg('--pass') ?? 1);
  const gstackCommit = arg('--gstack-commit') ?? EDITION_COMMIT;
  if (!/^[0-9a-f]{40}$/.test(gstackCommit)) return fail('--gstack-commit must be a full 40-character commit sha');
  if (spec.arm === 'plain' && (arg('--gstack-commit') || arg('--gstack'))) return fail('a plain arm installs no edition');
  const runId = dryRun ? DRY_RUN_ID : arg('--run-id') ?? RUN_ID;
  const leaseUsd = Number(arg('--lease-usd') ?? (dryRun ? 20 : NaN));
  if (!(leaseUsd > 0) || (dryRun && leaseUsd > 20)) return fail('--lease-usd must be above 0 (at most $20 in a dry run, which is never paid)');
  const ledgerPath = dryRun ? join(out, 'ledger.sqlite') : arg('--ledger');
  if (!ledgerPath) return fail('a paid session needs --ledger <its lease ledger file>');
  const turnTimeoutMs = Number(arg('--turn-timeout-s') ?? 3600) * 1000;
  const unitBad = unitProblems(unit.repo, unitRepo(unit));
  if (unitBad.length) return fail('unit repository: ' + unitBad.join('; '));
  mkdirSync(join(out, 'qm'), { recursive: true });
  mkdirSync(work, { recursive: true });

  const prompt = promptText('qm', spec.arm, unit.json.base_branch, unit.pr);
  let edition: ReturnType<typeof editionAt> | null = null;
  if (spec.arm !== 'plain') { try { edition = editionAt(work, gstackCommit, arg('--gstack')); } catch (e) { return fail(String((e as Error).message)); } }
  const installed: InstalledEdition | null = edition ? { layer_paths: edition.layer.skills.map((f) => f.path), skills: edition.loaded.skills.map((s) => ({ name: s.name, description: s.description })) } : null;
  const crewPin = JSON.parse(readFileSync(join(ROOT, 'harnesses', 'qm', 'pin.json'), 'utf8')) as { version: string; commit: string };
  let qm: QmPin;
  const givenCommit = arg('--qm-commit'), givenDate = arg('--qm-commit-date');
  try {
    qm = qmPin({ commit: givenCommit, version: arg('--qm-version'), commitDate: givenDate }, () => { const r = spawnSync('git', ['ls-remote', QM_REPO, 'refs/heads/main'], { encoding: 'utf8', env: GIT_ENV, timeout: 60_000 }); return r.status === 0 ? r.stdout : null; });
    if (!qm.commit_date && !(has('--plan') && dryRun && givenCommit)) {
      const d = fetchQmCommitDate(qm.commit);
      if (d) qm = { ...qm, commit_date: d };
    }
  } catch (e) { return fail(String((e as Error).message)); }
  const trialId = 'rpb-' + spec.id + '-' + trialSlug(unit.id) + '-p' + pass + (dryRun ? '-dry' : '');
  const plan = {
    run_id: runId, dry_run: dryRun, trial_id: trialId, arm: spec, unit: { id: unit.id, ...unit.json, workdir: WORKDIR },
    qm, crew_pin: { version: crewPin.version, commit: crewPin.commit }, features: FEATURES,
    edition: edition ? { commit: edition.commit, version: edition.version, label: edition.label, skills: edition.loaded.skills.map((s) => s.name), manifest_sha256: edition.loaded.manifest_sha256, layer_sha256: edition.layer_sha256, layer_files: edition.layer.skills.length, review_skill_md_sha256: edition.skill_md_sha256 } : null,
    prompt: { ...promptRecord('qm', spec.arm, prompt), pr_sha256: sha256(unit.pr), chars: prompt.length },
    model: CELL_MODEL, housekeeping: HOUSEKEEPING, lease_usd: leaseUsd,
  };
  writeFileSync(join(out, 'plan.json'), JSON.stringify(plan, null, 2) + '\n');
  writeFileSync(join(out, 'qm', 'prompt.txt'), prompt);
  if (has('--plan')) { console.log(JSON.stringify(plan, null, 2)); return 0; }

  const unlock = lockHost(['rpb-work-' + sha256(work).slice(0, 12)]);
  process.on('exit', unlock);
  let images: ReturnType<typeof buildImages>;
  try { images = buildImages(work, unit, qm, has('--skip-build')); } catch (e) { console.error('qm-session: ' + String((e as Error).message)); return 3; }
  const image = imageCheck(images.unit.name, unit);
  let sandboxScope: string;
  try { sandboxScope = memberScope(images.core.name); } catch (e) { console.error('qm-session: ' + String((e as Error).message)); return 3; }
  writeFileSync(join(out, 'qm', 'preflight.json'), JSON.stringify({ images, ...image, sandbox_scope: sandboxScope }, null, 2) + '\n');
  if (image.problems.length) { console.error('qm-session: unit image: ' + image.problems.join('; ')); return 3; }
  try { checkReviewUnitHygiene(unit.repo, join(out, 'qm', 'sandbox-hygiene.json'), typeof unit.json.head === 'string' && unit.json.head ? { cutoffCommit: unit.json.head } : undefined); } catch (e) { console.error('qm-session: ' + String((e as Error).message)); return 3; }

  const inspectInternal = (name: string) => { const r = docker('network', 'inspect', '-f', '{{.Internal}}', name); return r.status === 0 ? r.stdout.trim() : null; };
  const containerNetworks = (name: string): string[] => {
    const r = docker('inspect', '-f', '{{json .NetworkSettings.Networks}}', name);
    if (r.status !== 0) return [];
    try { return Object.keys(JSON.parse(r.stdout) as Record<string, unknown>).sort(); } catch { return []; }
  };
  const net = qmNetwork(arg('--network') ?? 'rpb-qm', docker);
  const coreNetBad = networkRefusal(net.name, inspectInternal);
  if (coreNetBad) { console.error('qm-session: ' + coreNetBad); return 2; }
  const fake = dryRun ? startFake(join(out, 'qm', 'fake-requests.ndjson')) : null;
  const env: Record<string, string> = { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' };
  if (!dryRun && process.env.ANTHROPIC_API_KEY) env.ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  const allow = [CELL_MODEL, ...HOUSEKEEPING];
  const proxy = await RunProxy.start({ runId, runDir: join(out, 'proxy'), ledgerPath, leaseUsd, allowModels: allow, maxOutputTokens: 128_000, reachableFromContainers: true, gatewayAddress: net.gateway, newRun: dryRun || has('--new-run'), env, ...(fake ? { capture: { upstream: { anthropic: fake.url }, dns: null } } : {}) });
  const slot = trialSlug(trialId), key = trialKey(trialId), token = trialToken(trialId);
  const before = names();
  const calls: Record<string, unknown> = {};
  const evidence: Evidence = { layer_paths: null, soul: null, first_system: null, image_gstack: image.gstack, agent_skills: null, image_repo_skills: image.repo_skills };
  const approvals: Array<{ command: string; http: number; status: string | null }> = [];
  const requests: Array<Record<string, unknown>> = [];
  let stackError: string | null = null, approvalStop: string | null = null, last: Call | null = null, wallMs = 0, session: unknown = null, coreRestarts: number | null = null, timedOut = false;
  let turnOrigin: string | null = null;
  let layerAfterGot: { http: number; body: unknown } | null = null;
  const sandboxNetworks: Record<string, string[]> = {};
  const started = new Date().toISOString();
  await proxy.bind(slot, key, token, allow);
  try {
    const stack = await upStack({ out: join(work, 'stack'), project: PROJECT, modelBaseUrl: proxy.baseUrlFor(slot, 'anthropic', true), modelKey: token, modelName: CELL_MODEL.split(':')[1], modelProvider: 'anthropic', coreImage: images.core.name, sandboxImage: images.unit.name, qmCommit: qm.commit, internalNetwork: net });
    try {
      const call = qmClient(stack.url, stack.secret);
      if (edition) {
        const put = await call('PUT', '/v1/deployment-layer', edition.layer, { admin: false });
        calls.layer_put = { http: put.http, version: (put.body as { version?: unknown } | null)?.version ?? null, contentHash: (put.body as { contentHash?: unknown } | null)?.contentHash ?? null };
        if (put.http !== 200) throw new Error('PUT /v1/deployment-layer answered ' + put.http + ' ' + JSON.stringify(put.body).slice(0, 300));
      }
      const layer = await call('GET', '/v1/deployment-layer', undefined, { admin: false });
      if (layer.http === 200) evidence.layer_paths = (((layer.body ?? {}) as { bundle?: { skills?: Array<{ path?: string }> } }).bundle?.skills ?? []).map((f) => String(f.path));
      else if (layer.http === 404 && !edition) evidence.layer_paths = [];
      calls.layer_get = { http: layer.http, skill_files: evidence.layer_paths?.length ?? null };
      const scope = await call('GET', '/v1/admin/scopes/' + ORG_SCOPE);
      const soul = (scope.body as { soul?: unknown } | null)?.soul;
      if (scope.http === 200 && typeof soul === 'string') evidence.soul = soul;
      calls.scope = { http: scope.http, soul_sha256: evidence.soul === null ? null : sha256(evidence.soul), flags_on: ((scope.body as { featureFlags?: Array<{ featureName?: string; enabledScopes?: unknown[] }> } | null)?.featureFlags ?? []).filter((f) => f.enabledScopes?.length).map((f) => f.featureName) };
      const created = await stack.createSandbox(() => call('POST', '/v1/admin/sandboxes/' + sandboxScope, { action: 'create', backend: 'local', name: 'rpb-review' }));
      const selected = await call('POST', '/v1/admin/sandboxes/' + sandboxScope, { action: 'default', sandboxId: (created.body as { id?: string } | null)?.id ?? null });
      const machineId = (created.body as { machineId?: string } | null)?.machineId ?? null;
      calls.sandbox = { scope: sandboxScope, create_http: created.http, default_http: selected.http, machine_id: machineId };
      const bad = sandboxProblem(created, selected);
      if (bad) throw new Error(bad);
      if (machineId) {
        const nets = containerNetworks(machineId);
        if (nets.length) {
          sandboxNetworks[machineId] = nets;
          const sbxNetBad = sandboxNetworkRefusal(nets, inspectInternal);
          if (sbxNetBad) throw new Error(sbxNetBad);
        }
      }
      const turnBody = turnBodyOf(trialId, prompt);
      turnOrigin = turnBody.origin.kind;
      console.log('qm-session: ' + spec.id + ' turn started ' + new Date().toISOString());
      const t0 = performance.now();
      const post = async (approval?: QmTurnApproval) => { const r = await postQmTurn({ ...turnBody, ...(approval ? { approval } : {}), call, timeoutMs: Math.max(1000, turnTimeoutMs - (performance.now() - t0)) }); if (r.http === 0 && /timed? ?out|abort/i.test(String(r.body))) timedOut = true; return r; };
      last = await post();
      const answered = new Set<string>();
      for (;;) {
        if (last.http === 0) break;
        const next = nextApproval(last.body, answered, APPROVAL_CAP);
        if (!next) break;
        if ('stop' in next) { approvalStop = next.stop + ' after ' + answered.size; break; }
        answered.add(next.requestId);
        last = await post({ requestId: next.requestId, approved: true, scope: 'once' });
        approvals.push({ command: next.command.slice(0, 500), http: last.http, status: (last.body as { status?: string } | null)?.status ?? null });
      }
      wallMs = Math.round(performance.now() - t0);
      console.log('qm-session: turn ended ' + new Date().toISOString() + ' http=' + last.http + ' status=' + String((last.body as { status?: unknown } | null)?.status ?? null));
      const sessionId = (last.body as { sessionId?: string } | null)?.sessionId ?? null;
      const q = '?scope=' + encodeURIComponent(SCOPE);
      if (sessionId) {
        const read = async () => { const r = await call('GET', '/v1/admin/sessions/' + sessionId + q + '&limit=50000'); return r.http === 200 ? r.body : null; };
        session = await read();
        for (let i = 0; i < 10; i++) {
          await Bun.sleep(3000);
          const again = await read();
          if (entriesOf(again).length === entriesOf(session).length) break;
          session = again;
        }
        const list = await call('GET', '/v1/admin/sessions/' + sessionId + '/llm' + q);
        const seqs = [...new Set(((list.body as { requests?: Array<{ turnSeq?: unknown }> } | null)?.requests ?? []).map((r) => r.turnSeq).filter((n): n is number => typeof n === 'number'))].sort((a, b) => a - b);
        calls.llm = { list_http: list.http, turn_seqs: seqs };
        for (const seq of seqs.length ? seqs : [0]) {
          const got = await call('GET', '/v1/admin/sessions/' + sessionId + '/llm' + q + '&turnSeq=' + seq);
          const reqs = ((got.body as { requests?: Array<{ step?: number; promptEnvelope?: unknown }> } | null)?.requests ?? []).slice().sort((a, b) => (a.step ?? 0) - (b.step ?? 0));
          requests.push(...reqs.map((r) => (r.promptEnvelope ?? {}) as Record<string, unknown>));
        }
        evidence.first_system = requests.length ? systemOf(requests[0]) : null;
      }
      const boxes = machineId ? [machineId] : docker('ps', '--filter', 'label=qm.sandbox=1', '--filter', 'ancestor=' + images.unit.name, '--format', '{{.Names}}').stdout.split('\n').filter((n) => n && !before.containers.includes(n));
      const allNewSandboxes = [...new Set([...boxes, ...docker('ps', '-a', '--filter', 'label=qm.sandbox=1', '--format', '{{.Names}}').stdout.split('\n').filter((n) => n && !before.containers.includes(n))])];
      calls.sandbox_containers = boxes;
      for (const b of allNewSandboxes) {
        const nets = containerNetworks(b);
        sandboxNetworks[b] = nets;
        const sbxNetBad = sandboxNetworkRefusal(nets, inspectInternal);
        if (sbxNetBad) throw new Error(sbxNetBad);
      }
      const listings = boxes.map((b) => docker('exec', b, 'sh', '-c', 'find /root -path "*/.agent-skills/*" -type f 2>/dev/null | LC_ALL=C sort; true'));
      if (boxes.length && listings.every((l) => l.status === 0)) evidence.agent_skills = listings.flatMap((l) => l.stdout.split('\n').filter(Boolean));
      calls.workdir_after = boxes.map((b) => docker('exec', b, 'sh', '-c', 'cd ' + WORKDIR + ' && git rev-parse HEAD && git status --porcelain | head -20').stdout.slice(0, 2000));
      const rc = docker('inspect', '-f', '{{.RestartCount}}', PROJECT + '-core-1');
      coreRestarts = rc.status === 0 ? Number(rc.stdout.trim()) : null;
      const again = await call('GET', '/v1/deployment-layer', undefined, { admin: false });
      layerAfterGot = { http: again.http, body: again.body };
    } finally { stack.down(); }
  } catch (e) { stackError = String((e as Error)?.message ?? e).slice(0, 2000); }
  const meter = await proxy.finalize(key);
  const lines = proxy.usageLines(key);
  await proxy.unbind(slot);
  await proxy.stop();
  fake?.stop();
  const usage = summarizeUsage(key, meter, lines);
  const reply = last && last.http === 200 ? String((last.body as { reply?: unknown } | null)?.reply ?? '') : null;
  const exit = exitOf({ stackError, capStop: usage.cap_stop, turn: last ? { http: last.http, body: last.body, timedOut } : null, approvalStop, coreRestarts });
  const layerAfter = layerAfterTurn(edition ? edition.layer : null, layerAfterGot);
  const host = {
    harness: 'qm', qm_pin: qm, qm_commit: images.core.qm_commit, crew_pin: plan.crew_pin, images: { core: images.core, sandbox: images.sandbox, unit: images.unit },
    network: { core: net.name, core_internal: true, sandbox_networks: sandboxNetworks },
    features: plan.features, housekeeping: { models: HOUSEKEEPING, label: 'harness housekeeping, shipped default' }, edition: plan.edition,
    turn_origin: turnOrigin, approvals: approvals.length, approval_stop: approvalStop, core_restarts: coreRestarts, run_id: runId, dry_run: dryRun, started_at: started, ended_at: new Date().toISOString(),
    reconcile: reconcile(key, meter, lines),
    edition_after_turn: layerAfter,
  };
  const gstack = edition ? { commit: edition.commit, version: edition.version, install: 'QM deployment layer (PUT /v1/deployment-layer, the body qm up sends) of the qm/edition.json skills ' + edition.loaded.skills.map((s) => s.name).join(', ') + '; ' + edition.label } : null;
  const record = recordOf({ spec, unit: unit.id, pass, trialId, host, gstack, prompt, prSha256: sha256(unit.pr), base: unit.json.base_branch, exit, reply, view: gitHeadView(unit.repo, unit.json.base_branch), lines, meterUsd: meter.usd, unpriced: meter.unpriced, key, wallMs, session, requests, skillMd: edition?.skillMd ?? null, evidence, edition: installed, layerAfter, marker: edition?.loaded.markers[REVIEW_SKILL]?.execute_regex ?? null });
  const leftover = newSince(before, names());
  writeFileSync(join(out, 'session.json'), JSON.stringify(record, null, 2) + '\n');
  writeFileSync(join(out, 'qm', 'trace.json'), JSON.stringify(session, null, 1) + '\n');
  writeFileSync(join(out, 'qm', 'requests.json'), JSON.stringify(requests, null, 1) + '\n');
  writeFileSync(join(out, 'qm', 'reply.md'), (reply ?? '') + '\n');
  writeFileSync(join(out, 'qm', 'evidence.json'), JSON.stringify({ calls, approvals, stack_error: stackError, final_turn: last ? { http: last.http, status: (last.body as { status?: unknown } | null)?.status ?? null, ms: last.ms } : null, usage: usage.usage, cap_stop: usage.cap_stop, leftover, evidence: { ...evidence, soul: evidence.soul === null ? null : { chars: evidence.soul.length, sha256: sha256(evidence.soul) }, first_system: evidence.first_system === null ? null : { chars: evidence.first_system.length, sha256: sha256(evidence.first_system) } } }, null, 2) + '\n');
  console.log('qm-session: ' + spec.id + ' ' + record.terminal.state + ' (' + record.terminal.detail + ') findings=' + record.parse.findings + ' skill_opened=' + record.exposure.skill_opened + ' audit=' + record.audit.verdict + ' gstack_reads=' + record.audit.gstack_reads + ' usd=' + (record.cost.usd ?? 'unpriced') + ' wall_s=' + (wallMs / 1000).toFixed(0) + ' (' + join(out, 'session.json') + ')');
  if (!dryRun) return 0;
  const want = spec.arm === 'plain' ? record.audit.verdict === 'clean' && record.exposure.skill_opened === false : record.exposure.skill_opened === !!edition?.skillMd && !(record.audit.preflight.problems as string[]).length;
  const checks = { ok: record.terminal.state === 'ok', one_finding_anchored: record.findings.length === 1 && record.findings[0]!.path !== null, exposure_and_audit_as_scripted: want, reconciled: host.reconcile.proxy_consistent && usage.usage.requests > 0, nothing_left_behind: !leftover.containers.length && !leftover.volumes.length && !leftover.networks.length };
  console.log('qm-session: dry-run checks ' + JSON.stringify(checks));
  return Object.values(checks).every(Boolean) ? 0 : 1;
}

if (import.meta.main) process.exit(await main());
