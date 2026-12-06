#!/usr/bin/env bun
/**
 * One review-proven-bugs session on Claude Code or Codex (cells H1, H2 and H4; QM runs through qm-session.ts): one unit
 * repo, one arm, one pass, run through harnesses/run-trial.sh on a review-rig overlay image, with the metering proxy as the
 * only network the container has. Writes <out>/session.json in record.ts's shape beside run-trial.sh's <out>/trial/.
 *
 *   bun scripts/review-proven-bugs/rig/session.ts --arm H1-told --unit-dir <units>/<unit dir> --pass 1 \
 *     --image harness-eval/claude-code:rpb-72eb8c3b --base-url http://host.docker.internal:<port>/<slot>/anthropic \
 *     --api-key "$token" --usage-log <proxy usage ndjson> --out <dir> [--trial-id <slot>] [--time-budget 3600] \
 *     [--network <internal net> --host-gateway <gateway ip>] [--security-opt seccomp=unconfined ...]
 *
 * Built on harness-evals' own harness adapters rather than gstack-evals' review-units rig: run-trial.sh already runs every
 * host (Claude Code and Codex in-container, QM as a compose stack) behind runner/proxy in lease mode, so one runner and
 * one meter serve all four cells, and the old rig, which hard-codes the claude host and its own upstream URLs, could run
 * neither Codex nor harness-evals' proxy (review-real-bugs rig/README.md, "C2 route" and "Metering").
 *
 * The session:
 * - The unit dir is build-unit.ts's layout: repo/ (head checked out, base branch main), pr.md and unit.json. The repo must
 *   pass harness-review.ts's checkUnitRepo and ship no hook, MCP config or review skill of its own (shippedConfig).
 * - The image decides the arm: its org.harness-eval.gstack.overlay label must be the arm's harness, its commit label none
 *   on a plain arm and a 40-character gstack commit on installed and told.
 * - The prompt is prompt.ts's promptText; instruction.md is excluded from git so git status stays clean.
 * - Findings: the final assistant text (Claude Code: the stream-json result record; Codex: the last agent_message of the
 *   run), parsed by findings.ts and anchored to head lines with gitHeadView.
 * - Exposure (exposure.ts readers plus this file's additions): the review skill opened, the readers each launch covers
 *   (reader map), which started and returned, and the second-model reader's requests on its own proxy route with the
 *   OUTSIDE_STATUS line gstack prints.
 * - Audit: every tool call whose input names a gstack path; a plain session is clean only when the wrapper's preflight
 *   found no gstack and no call named one.
 * - Cost: the proxy usage lines of the slot's trial key, per provider route.
 *
 * Exit codes: 0 the session ran (whatever its outcome); 2 a refusal before any model request; 64 usage.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { checkUnitRepo, imageLabels, readUsage, type ImageLabels } from '../../review-bugs/harness-review.ts';
import { loadReaderMap, readClaudeCode, readCodex, readersOf, ADVERSARIAL, ExposureGap, type ReaderMap, type SessionRead } from '../../review-bugs/exposure.ts';
import { gitHeadView, normalise, parseFindings, type ParseOutcome } from './findings.ts';
import { routeLeaseStop, routeStops, terminalState, type TerminalState } from './gaps.ts';
import { armSpec, promptRecord, promptText, sha256, toldPrefix, type ArmSpec, type Route } from './prompt.ts';
import { SESSION_SCHEMA, type RouteMeter, type SessionRecord } from './record.ts';
import { skillFileKind } from './skill-files.ts';
import { firstStep, firstStepBoth, REVIEW_FIRST_STEP_MARKER, REVIEW_FIRST_STEP_MARKER_STRICT } from './first-step.ts';
import { checkGitHistory, formatSandboxHygieneSummary, SANDBOX_HYGIENE_SCHEMA, SandboxHygieneReportSchema, type SandboxHygieneReport } from '../../sandbox-hygiene/check-sandbox.ts';

const ROOT = resolve(import.meta.dir, '../../..');
export const GSTACK_PIN = '72eb8c3bb551ef44829173d2a48682c998e66b4e';
export const READER_MAP = join(import.meta.dir, 'reader-map-gstack-72eb8c3b.json');

export class SessionError extends Error {
  constructor(public code: 'E_RPB_UNIT' | 'E_RPB_IMAGE' | 'E_RPB_OUT' | 'E_RPB_USAGE', message: string) { super(code + ' ' + message); }
}

/**
 * Verifies a review unit repository holds zero post-cutoff commits, branches, tags, remote-tracking refs,
 * stash/special refs, reflogs, or unreachable objects before a review trial starts, and optionally writes
 * sandbox-hygiene.json. Throws SessionError('E_RPB_UNIT', ...) on any leak finding.
 */
export function checkReviewUnitHygiene(unitRepo: string, outPath?: string, opts?: { cutoffCommit?: string; cutoffTimestamp?: string | number }): SandboxHygieneReport {
  const gitResult = checkGitHistory({
    repoDir: unitRepo,
    cutoffCommit: opts?.cutoffCommit ?? 'HEAD',
    cutoffTimestamp: opts?.cutoffTimestamp,
  });
  const report = SandboxHygieneReportSchema.parse({
    schema: SANDBOX_HYGIENE_SCHEMA,
    verdict: gitResult.status === 'pass' ? 'pass' : 'fail',
    checked_at: new Date().toISOString(),
    target: { kind: 'workspace', path: resolve(unitRepo), repo_dir: gitResult.repo_dir },
    checks: {
      git_history: gitResult,
      clock: { status: 'skipped', tz: null, utc_offset_minutes: null, pinned_timestamp: null, observed_timestamp: null, clock_source: null, skew_seconds: null, max_skew_seconds: 60, findings: [] },
      egress: { status: 'skipped', docker_networks: [], blocked_probes: [], allowed_probes: [], findings: [] },
    },
    findings: gitResult.findings,
  });
  if (outPath) {
    mkdirSync(resolve(outPath, '..'), { recursive: true });
    writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n');
  }
  if (report.verdict !== 'pass') {
    throw new SessionError('E_RPB_UNIT', 'unit repository failed sandbox hygiene: ' + formatSandboxHygieneSummary(report));
  }
  return report;
}

/** Files a unit repo must not ship (plan, "Units" 5): executable hooks, MCP configs, Codex config, a review skill or command. */
export function shippedConfig(repo: string): string[] {
  const found: string[] = [];
  for (const f of ['.mcp.json', '.codex', '.cursor/mcp.json', '.claude/settings.local.json']) if (existsSync(join(repo, f))) found.push(f);
  const settings = join(repo, '.claude', 'settings.json');
  if (existsSync(settings) && /"hooks"|"mcpServers"|"apiKeyHelper"/.test(readFileSync(settings, 'utf8'))) found.push('.claude/settings.json (hooks or MCP)');
  for (const d of ['.claude/skills', '.claude/commands', '.agents/skills']) {
    if (!existsSync(join(repo, d))) continue;
    for (const e of readdirSync(join(repo, d))) if (/review/i.test(e)) found.push(d + '/' + e);
  }
  return found;
}

/** Why an image cannot run an arm, or null. Installed and told arms must carry the frozen GSTACK_PIN commit. */
export function imageRefusal(labels: ImageLabels, arm: ArmSpec, expectedPin: string = GSTACK_PIN): string | null {
  if (labels.overlay !== arm.harness) return 'the image is the ' + (labels.overlay ?? 'unlabelled') + ' overlay, not ' + arm.harness + "'s (label org.harness-eval.gstack.overlay)";
  if (arm.arm === 'plain' && labels.commit !== 'none') return 'a plain arm needs the image built with GSTACK_COMMIT=none, and this one carries gstack ' + (labels.commit ?? 'unlabelled');
  if (arm.arm !== 'plain') {
    if (!/^[0-9a-f]{40}$/.test(labels.commit ?? '')) return 'an installed or told arm needs an image built at a 40-character gstack commit, and this one says ' + (labels.commit ?? 'unlabelled');
    if (labels.commit !== expectedPin) return 'an installed or told arm needs frozen gstack pin ' + expectedPin + ', and this image carries ' + labels.commit;
  }
  return null;
}

/** Why a session's docker network cannot run a review session, or null. Every arm runs on the run's internal network
 *  (docker network create --internal; smoke.ts ensureInternalNetwork), whose only reachable host is the metering proxy, so
 *  neither the leak canary's GitHub reads nor a gstack self-update can leave the container. internal is docker network
 *  inspect's .Internal answer, or null when the inspect failed. */
export function networkRefusal(network: string | null, internal: (name: string) => string | null): string | null {
  if (!network) return 'no --network given; a review session runs only on the run\'s internal docker network, never the default bridge';
  const v = internal(network);
  return v === 'true' ? null : 'the docker network ' + network + ' is not internal (docker network inspect .Internal is ' + (v ?? 'unreadable') + ')';
}
const inspectInternal = (name: string) => { const r = spawnSync('docker', ['network', 'inspect', '-f', '{{.Internal}}', name], { encoding: 'utf8' }); return r.status === 0 ? r.stdout.trim() : null; };

/** Verify both the image's gstack commit label and the session-end gstack HEAD recorded by the overlay wrapper
 *  (review-rig-lib.sh rr_handoff_and_record) against the frozen GSTACK_PIN. On installed and told arms, a mismatch in
 *  either the image label or end HEAD, OR a missing end HEAD, fails the check (yielding rig_pin_mismatch in pinTerminal,
 *  handled as a rig failure: rerun once, excluded from scorer inputs, never a scored gap). */
export function gstackPinCheck(arm: ArmSpec, imageCommit: string | null, logs: string, expectedPin: string = GSTACK_PIN): { expected: string | null; pinned: string | null; head_start: string | null; head_end: string | null; ok: boolean; detail: string | null; note: string | null } {
  const file = join(logs, 'gstack-head-end.txt');
  const end = existsSync(file) ? readFileSync(file, 'utf8').trim() || null : null;
  const reg = join(logs, 'gstack-register.log');
  const start = existsSync(reg) ? /overlay: gstack \S+ at ([0-9a-f]{40})/.exec(readFileSync(reg, 'utf8'))?.[1] ?? null : null;
  const expected = arm.arm === 'plain' ? null : expectedPin;
  const base = { expected, pinned: imageCommit, head_start: start, head_end: end };
  if (arm.arm === 'plain') return end === null || end === 'none' ? { ...base, ok: true, detail: null, note: null } : { ...base, ok: false, detail: 'a plain arm ended with a gstack checkout at ' + end, note: null };
  if (imageCommit !== expectedPin) return { ...base, ok: false, detail: 'image gstack commit is ' + (imageCommit ?? 'missing') + ', not frozen pin ' + expectedPin, note: null };
  if (end === null) return { ...base, ok: false, detail: 'gstack end HEAD is missing (expected frozen pin ' + expectedPin + ', start head ' + (start ?? 'unknown') + ')', note: null };
  return end === expectedPin ? { ...base, ok: true, detail: null, note: null } : { ...base, ok: false, detail: 'gstack ended at ' + end + ', not frozen pin ' + expectedPin, note: null };
}

/** The terminal state after the pin check: rig_pin_mismatch (a rig failure, rerun once and excluded from scorer inputs)
 *  whenever the pin check fails; otherwise the state the session reached. */
export function pinTerminal(reached: ReturnType<typeof terminalState>, pin: ReturnType<typeof gstackPinCheck>): { state: TerminalState; detail: string } {
  if (!pin.ok) return { state: 'rig_pin_mismatch', detail: 'rig_pin_mismatch: ' + pin.detail + ' (the session reached ' + reached.state + ')' };
  return pin.note ? { ...reached, detail: reached.detail + '; ' + pin.note } : reached;
}

export interface SessionOptions {
  arm: ArmSpec; unitDir: string; pass: number; image: string; baseUrl: string; apiKey: string; out: string; trialId: string;
  timeBudget: number; network: string | null; hostGateway: string | null; securityOpts: string[]; usageLogs: string[]; readerMap?: string;
}

export interface Unit { id: string; repo: string; base: string; pr: string; json: Record<string, any> }

export function readUnit(dir: string): Unit {
  const file = join(dir, 'unit.json');
  if (!existsSync(file) || !existsSync(join(dir, 'repo')) || !existsSync(join(dir, 'pr.md'))) throw new SessionError('E_RPB_UNIT', dir + ' is not a build-unit.ts unit dir (unit.json, repo/ and pr.md)');
  const json = JSON.parse(readFileSync(file, 'utf8'));
  return { id: json.unit, repo: join(dir, 'repo'), base: json.base_branch ?? 'main', pr: readFileSync(join(dir, 'pr.md'), 'utf8'), json };
}

const scrubbed = () => ({ PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin', HOME: process.env.HOME ?? '/tmp' });

/** run-trial.sh's task dir: the prompt as instruction.md, the unit repo as workspace/, a grader that always passes (a review
 *  session is scored from its findings, never by run-trial.sh's grade). */
export function prepareTask(unit: Unit, text: string, taskDir: string, trialId: string, timeBudget: number) {
  mkdirSync(join(taskDir, 'grader'), { recursive: true });
  writeFileSync(join(taskDir, 'instruction.md'), text);
  writeFileSync(join(taskDir, 'task.toml'), 'id = "rpb-' + trialId + '"\nslice = "review-proven-bugs"\ntime_budget_s = ' + timeBudget + '\n');
  writeFileSync(join(taskDir, 'grader', 'check.sh'), '#!/bin/sh\n# A review session has no world grade: its findings are scored.\nexit 0\n', { mode: 0o755 });
  const ws = join(taskDir, 'workspace');
  cpSync(unit.repo, ws, { recursive: true, verbatimSymlinks: true });
  mkdirSync(join(ws, '.git', 'info'), { recursive: true });
  appendFileSync(join(ws, '.git', 'info', 'exclude'), '\n/instruction.md\n');
  writeFileSync(join(ws, 'instruction.md'), text);
  const st = spawnSync('git', ['-C', ws, 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8', env: scrubbed() });
  rmSync(join(ws, 'instruction.md'));
  if (st.status !== 0 || st.stdout !== '') throw new SessionError('E_RPB_UNIT', 'the copied work tree is not clean with instruction.md in place: ' + (st.stdout || st.stderr).slice(0, 200));
}

// ---- reading the session back ---------------------------------------------------------------------------------------

const jsonl = (file: string): Array<Record<string, any>> => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').flatMap((l) => { try { return l.trim() ? [JSON.parse(l)] : []; } catch { return []; } }) : []);

/** The final assistant text of a run: Claude Code's last result record, Codex's last agent_message. */
export function finalText(harness: ArmSpec['harness'], logs: string): string | null {
  if (harness === 'claude-code') {
    const r = jsonl(join(logs, 'run.claude.jsonl')).filter((m) => m.type === 'result').at(-1);
    return typeof r?.result === 'string' ? r.result : null;
  }
  const items = jsonl(join(logs, 'run.codex.jsonl')).map((e) => e.item ?? {}).filter((i) => i.type === 'agent_message' && typeof i.text === 'string');
  return items.at(-1)?.text ?? null;
}

/** Every tool call's input text in the main transcript and every reader's, for the audit. */
export function toolInputs(harness: ArmSpec['harness'], trialOut: string): string[] {
  if (harness === 'claude-code') {
    return jsonl(join(trialOut, 'logs', 'run.claude.jsonl')).flatMap((m) => (m.type === 'assistant' && Array.isArray(m.message?.content) ? m.message.content : []))
      .filter((b: any) => b?.type === 'tool_use').map((b: any) => JSON.stringify({ name: b.name, input: b.input }));
  }
  const root = join(trialOut, 'state', 'codex', 'sessions');
  const walk = (d: string): string[] => (existsSync(d) ? readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : e.name.endsWith('.jsonl') ? [join(d, e.name)] : [])) : []);
  return walk(root).flatMap((f) => jsonl(f)).map((l) => l.payload ?? {}).filter((p) => p.type === 'function_call' || p.type === 'custom_tool_call')
    .map((p) => JSON.stringify({ name: p.name, input: p.arguments ?? p.input }));
}

/** A tool input that names a gstack path, helper or skill (the audit's rule: names, never prose). */
export const GSTACK_REF = /(?:\/opt\/gstack|\.gstack\/|skills\/gstack|gstack-[a-z][a-z-]*|\bgstack\/(?:bin|review|lib)|\$GSTACK_(?:ROOT|BIN))/;

/** The container's work tree (run-trial.sh mounts the unit copy at /workspace). */
export const WORK_TREES = ['/workspace'];
/** SKILL.md paths of the unit repo's own skills that tool inputs name (repo_skill_read, skill-files.ts): recorded, never
 *  contamination. */
export function repoSkillReads(inputs: readonly string[]): string[] {
  const out = new Set<string>();
  for (const t of inputs) for (const m of t.matchAll(/[\w./~-]*SKILL\.md/g)) if (skillFileKind(m[0], null, { workTrees: WORK_TREES, gstackShas: new Set() }) === 'repo_skill') out.add(m[0]);
  return [...out].sort();
}

export function audit(arm: ArmSpec, inputs: string[], preflight: Record<string, any> | null): SessionRecord['audit'] {
  const hits = inputs.filter((t) => GSTACK_REF.test(t));
  const base = { gstack_reads: hits.length, examples: hits.slice(0, 5).map((h) => h.slice(0, 240)), preflight: preflight ?? { missing: true }, repo_skill_reads: repoSkillReads(inputs) };
  if (arm.arm !== 'plain') return { ...base, verdict: 'not-applicable' };
  if (!preflight) return { ...base, verdict: 'unobservable' };
  return { ...base, verdict: preflight.gstack_absent === true && hits.length === 0 ? 'clean' : 'contaminated' };
}

/** The proxy's meter of one trial key, per route. usd is null on a route with an unpriced line. */
export function meter(lines: readonly Record<string, any>[], key: string): SessionRecord['cost'] {
  const by: Partial<Record<Route, RouteMeter>> = {};
  const unpriced = new Set<RouteMeter>();
  for (const l of lines) {
    if (l.key !== key) continue;
    const r = (by[l.provider as Route] ??= { requests: 0, refused: 0, unknown: 0, usd: 0, input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, models: [] });
    if (l.model && !r.models.includes(l.model)) r.models.push(l.model);
    if (l.outcome === 'refused') { r.refused++; continue; }
    r.requests++;
    if (l.outcome !== 'forwarded' || typeof l.actual_usd !== 'number' || l.usage_unknown || l.charged_reservation) { r.unknown++; if (typeof l.actual_usd === 'number') r.usd! += l.actual_usd; else unpriced.add(r); continue; }
    r.usd! += l.actual_usd;
    r.input_tokens += l.input_tokens ?? 0; r.output_tokens += l.output_tokens ?? 0;
    r.cache_read_tokens += l.cached_tokens ?? 0; r.cache_write_tokens += l.cache_write_tokens ?? 0;
  }
  for (const r of Object.values(by)) if (r!.unknown && (r!.usd === 0 || unpriced.has(r!))) r!.usd = null;
  const total = Object.values(by).reduce<number | null>((a, r) => (a === null || r!.usd === null ? null : a + r!.usd), 0);
  return { usd: total, by_route: by };
}

const OUTSIDE = /OUTSIDE_STATUS: ([a-z_]+)/g;
const CODEX_MODE = /CODEX_MODE: ([a-z_ ()]+)/;

/** Exposure from the session's own logs. The second-model reader counts when it made a request on its route. */
export function exposure(arm: ArmSpec, trialOut: string, map: ReaderMap, cost: SessionRecord['cost']): SessionRecord['exposure'] {
  const logs = join(trialOut, 'logs');
  let read: SessionRead | null = null, note: string | null = null;
  try { read = arm.harness === 'claude-code' ? readClaudeCode(join(logs, 'run.claude.jsonl')) : readCodex(trialOut); }
  catch (e) { note = e instanceof ExposureGap ? e.code + ' ' + e.detail : (e as Error).message; }
  const raw = arm.harness === 'claude-code' ? (existsSync(join(logs, 'run.claude.jsonl')) ? readFileSync(join(logs, 'run.claude.jsonl'), 'utf8') : '') : toolOutputsCodex(trialOut);
  let skill = read?.skill ?? { opened: false, locator: null, how: null };
  if (!skill.opened && arm.harness === 'codex') skill = codexSkillOpen(trialOut);
  if (!skill.opened && arm.harness === 'claude-code') skill = claudeSkillOpen(arm, join(logs, 'run.claude.jsonl'));
  const second = arm.second_routes[0] ?? null;
  const statuses = [...raw.matchAll(OUTSIDE)].map((m) => m[1]!);
  const codexMode = CODEX_MODE.exec(raw)?.[1]?.trim() ?? null;
  const started = read ? read.launches.filter((l) => l.started) : null;
  const children = arm.harness === 'codex' ? codexChildren(trialOut) : [];
  const named = (prompt: string, task: string | null = null) => (readersOf(prompt, map).length ? readersOf(prompt, map) : [task ? 'task:' + task : 'other']);
  const checkStep = skill.opened || arm.arm === 'plain';
  const stepLocator = skill.opened ? skill.locator : null;
  const cmds = checkStep ? (arm.harness === 'claude-code' ? claudeCommands(join(logs, 'run.claude.jsonl'), stepLocator) : codexCommands(trialOut, stepLocator)) : [];
  const step = checkStep ? firstStepBoth(cmds, REVIEW_FIRST_STEP_MARKER_STRICT, GSTACK_REF) : { first_step: null, first_step_matched: false, first_step_matched_strict: false, first_step_matched_widened: false };
  const hasObs = !!(read || skill.opened);
  return {
    skill_opened: hasObs ? skill.opened : null, skill_open_how: skill.how,
    first_step_matched: hasObs ? step.first_step_matched : null,
    first_step_matched_strict: hasObs ? step.first_step_matched_strict : null,
    first_step_matched_widened: hasObs ? step.first_step_matched_widened : null,
    first_step: step.first_step,
    readers_started: children.length ? children.flatMap((c) => named(c.prompt, c.task)) : started ? started.flatMap((l) => named(l.prompt)) : null,
    readers_returned: children.length ? children.filter((c) => c.returned).flatMap((c) => named(c.prompt, c.task)) : started ? started.filter((l) => l.returned).flatMap((l) => named(l.prompt)) : null,
    readers_refused: read ? read.launches.filter((l) => !l.started).length : null,
    second_model: second ? { route: second, requests: cost.by_route[second]?.requests ?? 0, outside_status: statuses.at(-1) ?? (codexMode ? 'CODEX_MODE ' + codexMode : null) } : null,
    note: [note, read?.note, children.length ? 'codex subagent models: ' + children.map((c) => c.model ?? 'unknown').join(', ') : null].filter(Boolean).join('; ') || null,
  };
}

const lineOf = (locator: string | null) => Number(/line (\d+)/.exec(locator ?? '')?.[1] ?? 0);

/** Main-agent Bash commands in a Claude Code transcript from locator onward (or from the start when locator is null). */
export function claudeCommands(transcript: string, locator: string | null): string[] {
  const from = lineOf(locator);
  return jsonl(transcript).flatMap((l, i) => (i + 1 >= from && l.type === 'assistant' && !l.parent_tool_use_id && Array.isArray(l.message?.content) ? l.message.content : []))
    .filter((c: any) => c?.type === 'tool_use' && c.name === 'Bash').map((c: any) => String(c.input?.command ?? ''));
}

/** Claude Code's first step after the open: the main agent's Bash commands after the open's transcript line, gstack's own
 *  preamble and helpers (GSTACK_REF) skipped unless they match the marker (first-step.ts). */
export function claudeFirstStep(transcript: string, locator: string | null, marker = REVIEW_FIRST_STEP_MARKER) {
  return firstStep(claudeCommands(transcript, locator), marker, GSTACK_REF);
}

/** The shell commands in one Codex code-mode exec call, in order: Codex 0.172.0 runs a shell command as JavaScript in a
 *  custom_tool_call named exec, `tools.exec_command({cmd: <string literal>})`, several to a call under Promise.allSettled.
 *  Each cmd's string, template or quoted literal is read as written, with ${name} in a template filled from the call's own
 *  const, let or var string declarations (const p="<gstack skill dir>"); a cmd that is not a literal is skipped. */
export function execCommands(input: string): string[] {
  const out: string[] = [];
  const vars = new Map<string, string>();
  for (const d of input.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/g)) vars.set(d[1]!, d[2]!.slice(1, -1));
  const fill = (s: string) => s.replace(/\$\{\s*([A-Za-z_$][\w$]*)\s*\}/g, (all, n) => vars.get(n) ?? all);
  for (const m of input.matchAll(/exec_command\(\s*\{\s*cmd\s*:\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)/g)) {
    const lit = m[1]!;
    if (lit.startsWith('"')) { try { out.push(JSON.parse(lit)); } catch { out.push(lit.slice(1, -1)); } }
    else out.push(fill(lit.slice(1, -1).replace(/\\(['`\\])/g, '$1').replace(/\\n/g, '\n')));
  }
  return out;
}

/** Main-thread shell commands in a Codex rollout from locator onward (or from the start when locator is null). */
export function codexCommands(trialOut: string, locator: string | null): string[] {
  const main = codexRollouts(trialOut).find((f) => !jsonl(f).find((l) => l.type === 'session_meta')?.payload?.parent_thread_id);
  if (!main) return [];
  const from = lineOf(locator);
  return jsonl(main).flatMap((l, i) => {
    const p = l.payload ?? {};
    if (i + 1 >= from && l.type === 'response_item' && p.type === 'custom_tool_call' && p.name === 'exec') return execCommands(String(p.input ?? ''));
    if (i + 1 < from || l.type !== 'response_item' || p.type !== 'function_call' || !/^(exec_command|shell|local_shell)$/.test(p.name ?? '')) return [];
    let a: any = {};
    try { a = JSON.parse(p.arguments ?? '{}'); } catch { return [String(p.arguments ?? '')]; }
    const cmd = a.cmd ?? a.command;
    return [Array.isArray(cmd) ? cmd.join(' ') : String(cmd ?? '')];
  });
}

/** Codex's first step after the open: the main thread's shell calls after the open's rollout line, the same skip rule.
 *  A shell call is a function_call (exec_command, shell, local_shell) or a code-mode exec custom_tool_call (execCommands). */
export function codexFirstStep(trialOut: string, locator: string | null, marker = REVIEW_FIRST_STEP_MARKER) {
  return firstStep(codexCommands(trialOut, locator), marker, GSTACK_REF);
}

function codexRollouts(trialOut: string): string[] {
  const root = join(trialOut, 'state', 'codex', 'sessions');
  const walk = (d: string): string[] => (existsSync(d) ? readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : /^rollout-.*\.jsonl$/.test(e.name) ? [join(d, e.name)] : [])) : []);
  return walk(root).sort();
}

function toolOutputsCodex(trialOut: string): string {
  return codexRollouts(trialOut).flatMap((f) => jsonl(f)).map((l) => l.payload ?? {}).filter((p) => /_output$/.test(p.type ?? '')).map((p) => (typeof p.output === 'string' ? p.output : JSON.stringify(p.output ?? ''))).join('\n');
}

/** Codex's subagents from their own rollouts (parent_thread_id set). From Codex 0.172.0 the task a subagent gets is an
 *  encrypted agent_message payload (and the parent's spawn_agent arguments are encrypted too), so its prompt here is what
 *  can be read: the user messages, the task's name (the agent_message recipient, /root/<name>) and its own tool calls,
 *  which name the checklist it reads. returned means its last task ended with a message and no error. */
export function codexChildren(trialOut: string): { prompt: string; task: string | null; returned: boolean; model: string | null }[] {
  return codexRollouts(trialOut).flatMap((f) => {
    const lines = jsonl(f);
    if (!lines.find((l) => l.type === 'session_meta')?.payload?.parent_thread_id) return [];
    const items = lines.filter((l) => l.type === 'response_item').map((l) => l.payload ?? {});
    const task = items.find((p) => p.type === 'agent_message' && typeof p.recipient === 'string')?.recipient?.split('/').at(-1) ?? null;
    const prompt = items.filter((p) => (p.type === 'message' && p.role === 'user') || p.type === 'agent_message' || p.type === 'function_call' || p.type === 'custom_tool_call')
      .map((p) => (p.type === 'function_call' ? String(p.arguments ?? '') : p.type === 'custom_tool_call' ? String(p.input ?? '') : JSON.stringify(p.content ?? ''))).join('\n');
    const done = lines.filter((l) => l.payload?.type === 'task_complete').at(-1)?.payload;
    const model = lines.filter((l) => l.payload?.type === 'thread_settings_applied').at(-1)?.payload?.thread_settings?.model ?? null;
    return [{ prompt, task, returned: !!done?.last_agent_message && !done?.error, model }];
  });
}

/** Codex's other two ways of opening the skill: a $review mention, which Codex answers by putting the skill body in the
 *  turn's input, and the skill's preamble handshake (gstack-skill-start --skill review answered with SKILL_START_PROTO:),
 *  the signal review-real-bugs had to add because the open itself never showed (stage 1, amendment 2). */
export function codexSkillOpen(trialOut: string): { opened: boolean; locator: string | null; how: string | null } {
  for (const f of codexRollouts(trialOut)) {
    const lines = jsonl(f);
    if (lines.find((l) => l.type === 'session_meta')?.payload?.parent_thread_id) continue;
    const outputs = new Map<string, string>();
    for (const l of lines) { const p = l.payload ?? {}; if (/_output$/.test(p.type ?? '') && p.call_id) outputs.set(p.call_id, typeof p.output === 'string' ? p.output : JSON.stringify(p.output ?? '')); }
    for (const [i, l] of lines.entries()) {
      const p = l.payload ?? {};
      if (l.type === 'response_item' && p.type === 'message' && p.role !== 'assistant' && /# Pre-Landing PR Review/.test(JSON.stringify(p.content ?? ''))) return { opened: true, locator: f.split('/').at(-1) + ' line ' + (i + 1), how: 'skill body in the turn input ($review)' };
      const input = String(p.arguments ?? p.input ?? '');
      if ((p.type === 'function_call' || p.type === 'custom_tool_call') && /gstack-skill-start[\s\\"']+--skill[\s=\\"']+review\b/.test(input) && /SKILL_START_PROTO: /.test(outputs.get(p.call_id) ?? '')) return { opened: true, locator: f.split('/').at(-1) + ' line ' + (i + 1), how: 'review skill preamble: gstack-skill-start --skill review' };
    }
  }
  return { opened: false, locator: null, how: null };
}

/** Claude Code's ways of opening the skill that leave no Skill tool call: a prompt that starts with /review, which the CLI
 *  expands from the installed skill before the first request when its init record lists review among the slash commands
 *  (stream-json never shows the expanded prompt), and a tool call that reads or runs a file of the installed review skill
 *  (its sections, specialists, checklist or SKILL.md). */
export const CLAUDE_REVIEW_FILE = /skills\/(?:gstack\/review|review)\/(?:SKILL\.md|sections\/|specialists\/|checklist)/;
export function claudeSkillOpen(arm: ArmSpec, transcript: string): { opened: boolean; locator: string | null; how: string | null } {
  const lines = existsSync(transcript) ? jsonl(transcript) : [];
  const init = lines.find((l) => l.type === 'system' && l.subtype === 'init');
  if (arm.arm === 'told' && toldPrefix(arm.harness).startsWith('/review ') && Array.isArray(init?.slash_commands) && init.slash_commands.includes('review'))
    return { opened: true, locator: 'run.claude.jsonl line ' + (lines.indexOf(init) + 1), how: 'slash command /review, listed in the init record' };
  for (const [i, l] of lines.entries()) {
    if (l.type !== 'assistant' || l.parent_tool_use_id) continue;
    for (const c of l.message?.content ?? []) if (c.type === 'tool_use' && CLAUDE_REVIEW_FILE.test(JSON.stringify(c.input ?? {})))
      return { opened: true, locator: 'run.claude.jsonl line ' + (i + 1), how: c.name + ' of a review skill file' };
  }
  return { opened: false, locator: null, how: null };
}

// ---- the session ----------------------------------------------------------------------------------------------------

export function runSession(o: SessionOptions): SessionRecord {
  const unit = readUnit(o.unitDir);
  checkUnitRepo(unit.repo, unit.base);
  const shipped = shippedConfig(unit.repo);
  if (shipped.length) throw new SessionError('E_RPB_UNIT', unit.id + ' ships ' + shipped.join(', ') + '; the unit builder strips hooks and MCP configs and excludes repos with their own review skill');
  const hygiene = checkReviewUnitHygiene(unit.repo, undefined, typeof unit.json.head === 'string' && unit.json.head ? { cutoffCommit: unit.json.head } : undefined);
  const netRefusal = networkRefusal(o.network, inspectInternal);
  if (netRefusal) throw new SessionError('E_RPB_USAGE', netRefusal);
  const labels = imageLabels(o.image);
  const refusal = imageRefusal(labels, o.arm);
  if (refusal) throw new SessionError('E_RPB_IMAGE', o.image + ': ' + refusal);
  const loaded = loadReaderMap(o.readerMap ?? READER_MAP);
  if ('problem' in loaded) throw new SessionError('E_RPB_USAGE', 'reader map: ' + loaded.problem);
  if (existsSync(o.out) && readdirSync(o.out).length) throw new SessionError('E_RPB_OUT', o.out + ' is not empty; one session per directory, never reused');
  mkdirSync(o.out, { recursive: true });
  writeFileSync(join(o.out, 'sandbox-hygiene.json'), JSON.stringify(hygiene, null, 2) + '\n');
  const text = promptText(o.arm.harness, o.arm.arm, unit.base, unit.pr);
  const taskDir = join(o.out, 'task'), trialOut = join(o.out, 'trial');
  prepareTask(unit, text, taskDir, o.trialId, o.timeBudget);
  const args = ['harnesses/run-trial.sh', '--harness', o.arm.harness, '--image', o.image, '--task', taskDir, '--trial-id', o.trialId, '--out', trialOut,
    '--base-url', o.baseUrl, '--api-key', o.apiKey, '--model', o.arm.model, '--time-budget', String(o.timeBudget),
    '--env', 'TZ=UTC',
    ...(o.network ? ['--network', o.network] : []), ...(o.hostGateway ? ['--host-gateway', o.hostGateway] : []), ...o.securityOpts.flatMap((s) => ['--security-opt', s])];
  const started = Date.now();
  const r = spawnSync('bash', args, { cwd: ROOT, encoding: 'utf8', env: scrubbed(), timeout: (o.timeBudget + 900) * 1000, maxBuffer: 1 << 28 });
  const wallMs = Date.now() - started;
  writeFileSync(join(o.out, 'run-trial.log'), (r.stdout ?? '') + (r.stderr ?? ''));
  let exitCode = -1;
  try { exitCode = JSON.parse(readFileSync(join(trialOut, 'result.json'), 'utf8')).exit_code; } catch { exitCode = r.status ?? -1; }
  const logs = join(trialOut, 'logs');
  const final = finalText(o.arm.harness, logs);
  const parse: ParseOutcome | null = final === null ? null : parseFindings(final);
  const view = gitHeadView(unit.repo, unit.base);
  const findings = parse?.kind === 'findings' ? parse.findings.map((f, i) => normalise(f, view)).map((f, i) => ({ id: 'p' + o.pass + '-' + (i + 1), file: f.file, path: f.path,
    lines: f.start !== null && f.end !== null ? [f.start, f.end] as [number, number] : null, head_lines: f.head_start !== null && f.head_end !== null ? [f.head_start, f.head_end] as [number, number] : null,
    anchor: f.anchor, quote: f.quote, blocking: f.blocking, claim: f.claim, note: f.note })) : [];
  const usage = readUsage(o.usageLogs.filter((p) => existsSync(p)));
  const key = 'trial-token:' + o.trialId;
  const cost = meter(usage, key);
  const preflightFile = join(logs, 'rr-preflight.json');
  const preflight = existsSync(preflightFile) ? JSON.parse(readFileSync(preflightFile, 'utf8')) : null;
  const regLog = existsSync(join(logs, 'gstack-register.log')) ? readFileSync(join(logs, 'gstack-register.log'), 'utf8') : '';
  const wrapperFail = /FAIL: (.*)/.exec(regLog)?.[1] ?? null;
  const pin = gstackPinCheck(o.arm, o.arm.arm === 'plain' ? null : labels.commit, logs);
  const reached = terminalState({ exit_code: exitCode, parse, own_route_stops: routeStops(usage, key, o.arm.route), own_route_lease_stop: routeLeaseStop(usage, key, o.arm.route), harness_error: wrapperFail ? 'overlay wrapper: ' + wrapperFail : null });
  const terminal = pinTerminal(reached, pin);
  const record: SessionRecord = {
    schema: SESSION_SCHEMA, arm_id: o.arm.id, cell: o.arm.cell, harness: o.arm.harness, arm: o.arm.arm, model: o.arm.model, route: o.arm.route,
    unit: unit.id, pass: o.pass, trial_id: o.trialId,
    host: { image: o.image, image_id: labels.id, labels, security_opts: o.securityOpts, network: o.network, base_url: o.baseUrl, gstack_pin: pin },
    gstack: o.arm.arm === 'plain' ? null : { commit: labels.commit!, version: /gstack (\S+) at/.exec(regLog)?.[1] ?? 'unknown', install: o.arm.harness === 'claude-code' ? './setup --host claude --no-browser' : './setup --host codex --no-browser' },
    prompt: { ...promptRecord(o.arm.harness, o.arm.arm, text), pr_sha256: sha256(unit.pr), base: unit.base },
    terminal: { ...terminal, exit_code: exitCode }, wall_ms: wallMs, cost,
    parse: { outcome: parse === null ? 'none' : parse.kind === 'findings' ? (parse.findings.length ? 'findings' : 'empty') : parse.kind, reason: parse?.kind === 'malformed' ? parse.reason : null, findings: findings.length },
    findings, exposure: exposure(o.arm, trialOut, loaded.map, cost), audit: audit(o.arm, toolInputs(o.arm.harness, trialOut), preflight),
  };
  writeFileSync(join(o.out, 'session.json'), JSON.stringify(record, null, 2) + '\n');
  return record;
}

// ---- CLI ------------------------------------------------------------------------------------------------------------

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const many = (k: string) => argv.flatMap((a, i) => (a === k && argv[i + 1] !== undefined ? [argv[i + 1]!] : []));
  const one = (k: string, fallback?: string) => { const v = many(k).at(-1) ?? fallback; if (v === undefined) { console.error('E_RPB_USAGE missing ' + k); process.exit(64); } return v; };
  try {
    const out = resolve(one('--out'));
    const rec = runSession({ arm: armSpec(one('--arm')), unitDir: resolve(one('--unit-dir')), pass: Number(one('--pass', '1')), image: one('--image'), baseUrl: one('--base-url'), apiKey: one('--api-key'),
      out, trialId: one('--trial-id', out.split('/').at(-1)!), timeBudget: Number(one('--time-budget', '3600')), network: many('--network').at(-1) ?? null, hostGateway: many('--host-gateway').at(-1) ?? null,
      securityOpts: many('--security-opt'), usageLogs: many('--usage-log').map((p) => resolve(p)) });
    console.log(JSON.stringify({ session: join(out, 'session.json'), terminal: rec.terminal, parse: rec.parse, usd: rec.cost.usd, skill_opened: rec.exposure.skill_opened, audit: rec.audit.verdict }));
  } catch (e) {
    if (e instanceof SessionError) { console.error(e.message); process.exit(e.code === 'E_RPB_USAGE' ? 64 : 2); }
    throw e;
  }
}
