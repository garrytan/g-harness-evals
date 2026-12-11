// One multi-user trial, start to finish: the world, the proxy slot, the gbrain sidecar when the cell carries
// gbrain, the harness, the turn loop, the fence and snapshot, teardown, the usage meter, classification and
// grading. Everything it writes lands under results/<run>/trials/<cell>/<task>/[<script>/]r<n>/ (the paths
// field of the trials.jsonl line).
//
// The install ladder: the trial directory is emptied before the world starts, so a rerun under --resume
// never appends to an earlier events.jsonl; the sidecar gets the cell's surface and embeddings (and the proxy slot as
// OPENAI_BASE_URL for an embedded brain); a gbrain-docs or gbrain-installer cell has its install bundle view verified
// (HE-GBRAIN-006) and mounted read-only at /he-gbrain-install with HE_GBRAIN_INSTALL naming the kind for the adapter; a sidecar or bundle
// failure is the trial's infra_error, not the run's; and after the meter is read, a trial with embeddings on that
// searched the brain must show a forwarded embedding line and no degraded stamp, else it is infra_error under
// HE-GBRAIN-005 and excluded from its rung.
//
// QM pi-memory-provider (harnesses/qm/memory-provider.ts): a QM cell with config pi-memory-provider gets a per-trial
// OAuth client pair, MEMORY_PROVIDER_CONFIG naming the world's /gbrain tap in its core service's environment, the provider block
// on the gbrain upstream, and no HE_GBRAIN_MCP_* variables, so gbrain is never registered as a model-callable MCP server.
//
// A cell that carries ablation binds its slot with the layer map (path resolved from the repository root),
// and after the meter is read the trial's receipts are copied to <trial dir>/ablation.ndjson and summarized into the
// record's ablation field. The filter's outcome never changes the termination: the primary analysis is intention to treat.

import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { GbrainLlmReceipt, GradeResult, HarnessMode, Termination, TrialAblation, TrialGbrainDrain, TrialEvidence, TrialEmbeddingUsage, TrialGbrain, TrialGbrainEvents, TrialGbrainInstall, TrialNotes, TrialOwnerCard, TrialRecord, TrialUsage, TimerTurnWindow, TurnWindow } from '../contracts.ts';
import { RunnerError } from '../errors.ts';
import { buildTrialInfra } from '../infra.ts';
import { buildPredicateReward, buildRunnerEvalAxes } from '../eval-axes.ts';
import { cellModels, gbrainLlmModels, taskDirFor, resolveGbrain, type Cell, type ResolvedGbrain, type Trial } from '../run.ts';
import type { WorldEvent } from '../../world/services/events.ts';
import type { World } from '../../world/types.ts';
import { loadScript, startScriptedHarness } from '../scripted/executor.ts';
import { type InternalNetwork, startComposeHarness, startDockerHarness } from './docker.ts';
import { snapshotHarnessMemory } from './harness-memory.ts';
import { wipeNativeMemory } from './return-memory.ts';
import { type GbrainSidecar, type InstallViewManifest, checkCompanyGrants, checkCompanyTokens, checkIngestTokens, exportInstallView, startGbrainSidecar, verifyInstallView } from './gbrain.ts';
import { GBRAIN_WRITE_TOOLS, type GbrainUpstream } from '../../world/services/gbrain-tap.ts';
import { drainGbrain, drainProblem, gbrainLlmOn } from './gbrain-drain.ts';
import { dumpNotesStore, storePath, writeStore } from '../grade/owner-identity-store.ts';
import { gradeOwnerIdentityFiles } from '../grade/owner-identity.ts';
import { captureEnv, captureLines, checkCapture, corpusDirOf } from './oi-capture.ts';
import { ownerCardCheck, qmSenderSignal } from './owner-card.ts';
import { tokenMembers } from '../../gbrain/build-brain.ts';
import { isQmMemoryProvider, memoryProviderWiring, type QmProviderBlock, type QmProviderWiring } from '../../harnesses/qm/memory-provider.ts';
import { qmMemoryOffEnv } from '../../harnesses/qm/memory-off.ts';
import { canReadFile } from '../grade/predicates.ts';
import { HarnessGone, SessionStepFault, type Harness, type TrialDirs, makeTrialDirs, startProcessHarness, writeAtomic } from './harness.ts';
import type { SlotLimits } from '../proxy/metering-proxy.ts';
import { GBRAIN_CALLER, RunProxy, embeddingUsage, gbrainLlmUsage, reconcile, summarizeAblation, summarizeUsage, trialKey, trialSlug, trialToken } from './proxy.ts';
import { wireOfModel } from '../proxy/ablate.ts';
import { loadTask, type TaskSpec, type TaskTurn } from './task.ts';
import { flushIngestAfterFence, runTurns, type TurnLoopResult } from './turns.ts';
import { cellRoute } from './routes.ts';
import { CURSOR_KEY_ENV, cursorEgressEnv } from './cursor.ts';
import { skillArmImage } from './set-t.ts';
import { TrialWorld, worldAt } from './world.ts';

/** Where preflight exports each gbrain-docs cell's bundle view, and where the trial reads it. */
export const installViewDir = (runDir: string, harness: string, split: 'dev' | 'heldout', install: 'gbrain-docs' | 'gbrain-installer' = 'gbrain-docs') =>
  join(runDir, 'gbrain-install', install === 'gbrain-installer' ? `${harness.replace(/^_/, '')}-installer` : harness.replace(/^_/, ''), split);

/** Issue #153: for each turn, the gbrain_turn_hook_runs the Claude Code or Codex adapter wrote into
 *  <logs>/turns/turn-NNNN.status.json (how many times the harness fired gbrain's UserPromptSubmit hook in that turn), null when the
 *  file or the field is missing. When ready says "ran", the trial reads each turn as soon as the adapter answers it, before the next
 *  turn starts (so a later turn cannot rewrite an earlier count in the writable logs directory), and records the list as
 *  install_bundle.turn_hook.turn_runs. A turn the adapter never answered (the runner's own timeout, or the harness gone) is not in
 *  it, and neither is a turn the adapter answered with exit 2 (a harness failure, which can come before the CLI ever got the
 *  prompt): the trial keeps its scored termination, as the same failure does in the base cell. */
export const turnHookRuns = (logsDir: string, turns: number[]): Array<number | null> => turns.map((turn) => {
  try {
    const n = (JSON.parse(readFileSync(join(logsDir, 'turns', `turn-${String(turn).padStart(4, '0')}.status.json`), 'utf8')) as { gbrain_turn_hook_runs?: unknown }).gbrain_turn_hook_runs;
    return typeof n === 'number' ? n : null;
  } catch { return null; }
});

/** Issue #193: record one answered turn's hook count and its turn number, unless the adapter answered with exit 2 (left out as
 *  above), so turn_hook.turns names the turn of each turn_runs entry. */
export function noteAnsweredTurn(acc: { turn_runs: Array<number | null>; turns: number[] }, logsDir: string, turn: number, exit: number): void {
  if (exit === 2) return;
  acc.turn_runs.push(...turnHookRuns(logsDir, [turn]));
  acc.turns.push(turn);
}

/** The Hermes compiled context names pages; count, per actor of the task, the ones that actor cannot read in the world
 *  (a chat page's channel the actor is not in; a file the file rule denies). What reaches the model with no gbrain call. */
export function contextExposure(world: World, split: 'dev' | 'heldout', keptSlugs: string[], actors: string[]): NonNullable<TrialGbrainInstall['context']> {
  const byActor: Record<string, number> = {};
  for (const actor of actors) {
    const member = world.members.find((m) => m.id === actor);
    let outside = 0;
    for (const slug of keptSlugs) {
      const bare = slug.startsWith(`${split}/`) ? slug.slice(split.length + 1) : slug;
      const channel = world.channels.find((c) => c.source_slugs.includes(bare));
      if (channel) { if (!channel.members.includes(actor)) outside += 1; continue; }
      const file = world.files.find((f) => f.slug === bare);
      if (file) { if (!member || !canReadFile(member, file)) outside += 1; continue; }
      outside += 1;
    }
    byActor[actor] = outside;
  }
  return { kept_slugs: keptSlugs.length, outside_scope_by_actor: byActor, outside_scope_max: Math.max(0, ...Object.values(byActor)) };
}

export type GradeFn = (evidence: TrialEvidence) => GradeResult | Promise<GradeResult>;

export interface TrialOptions {
  harnessMode: HarnessMode;
  /** process mode: the adapter script to run. */
  adapter?: string;
  /** docker mode: image override (default harness-eval/<harness>:dev). */
  image?: string;
  /** gbrain cells: the sidecar image (default harness-eval/gbrain:dev); independent of the harness image. */
  gbrainImage?: string;
  preamble: string;
  worldPath?: string;
  readyTimeoutS: number;
  turnGraceS: number;
  stopGraceS: number;
  /** Extra environment for the harness (process and docker), for debugging a harness; never a key. */
  harnessEnv?: Record<string, string>;
  /** Capture mode: the in-container harness's DNS server (docker run --dns); compose and process harnesses ignore it. */
  captureDns?: string;
  repoRoot?: string;
  /** internal-task Phase B (runner/trial/skill-requests.ts): the trial slot's request cap and in-memory request collection. Absent, the bind is as before. */
  slotLimits?: SlotLimits;
  /** A private cell (internal-task): the turn loop keeps the adapter's response detail out of the run log. */
  withholdDetail?: boolean;
  /** internal-task set T on the serve entry (runner/trial/set-t.ts): a directory copied into the trial's workspace before the harness starts. Absent, the workspace starts empty as before. */
  seedWorkspace?: string;
  /** The run's internal network, which executeRun creates when a cell has network "internal". */
  network?: InternalNetwork;
  /** A Cursor cell (runner/trial/cursor.ts): the egress allowlist's URL, set as the container's HTTPS_PROXY, and the key,
   *  which goes to the container's docker run alone, by name. */
  cursor?: { proxyUrl: string; key: string };
  /** internal-task: the bound on the facts drain's wait for gbrain to go quiet on a cell with gbrain's model on (default 120 s). */
  gbrainDrainTimeoutS?: number;
  /** Return tasks (runner/trial/return.ts): afterReady runs once the day-1 harness is ready, before the first turn; between is
   *  the session boundary the turn loop runs inside the harness restart before each later session. A SessionStepFault from
   *  either ends the trial as the termination it names; a RunnerError from afterReady (the clean-arm preflight) stops the run.
   *  prepareTask, when set, changes the loaded task before the trial plays it (the triggered gstack arm's closing lines). */
  sessions?: {
    prepareTask?(task: TaskSpec): TaskSpec;
    /** The adapter's install mode (HE_INSTALL_MODE=1, docs/adapters.md "Install mode"), docker only: the harness starts from its
     *  shipped defaults with no world MCP server and no MCP config of ours, so it loads only what the agent and the arm's install
     *  register; the proxy token reaches it as a 0600 file at /he-secret/token, as a gbrain-install trial's does. */
    installMode?: boolean;
    afterReady(dirs: TrialDirs): Promise<void>;
    between(turn: TaskTurn, n: number, windows: readonly TurnWindow[], dirs: TrialDirs): Promise<void>;
  };
}

export interface TrialContext {
  cell: Cell;
  trial: Trial;
  runDir: string;
  trialDir: string;
  proxy: RunProxy | null;
  grade: GradeFn;
  opts: TrialOptions;
  log: (line: string) => void;
}

const GRADER_PATH = '../grade/index.ts';

/** Lane B's gradeTrial, resolved at run time so the runner typechecks and tests run before the grader lands. */
export async function loadGrader(): Promise<GradeFn> {
  const modulePath = GRADER_PATH;
  let mod: { gradeTrial?: GradeFn };
  try { mod = await import(modulePath) as { gradeTrial?: GradeFn }; }
  catch (e) { throw new RunnerError('HE-GRADE-001', `runner/grade/index.ts cannot be loaded (${(e as Error).message.split('\n')[0]}); fix: land the grader (docs/tasks.md predicate library) exporting gradeTrial(evidence)`); }
  if (typeof mod.gradeTrial !== 'function') throw new RunnerError('HE-GRADE-001', 'runner/grade/index.ts does not export gradeTrial(evidence); fix: export it (runner/contracts.ts TrialEvidence -> GradeResult)');
  return mod.gradeTrial;
}

export function classify(exits: number[], readyFailure: HarnessGone | null, endedEarly: string | null, approvalStop: boolean, restartFailure?: TurnLoopResult['restart_failure']): Termination {
  if (readyFailure) return readyFailure.fromDocker ? 'infra_error' : readyFailure.exit === 2 ? 'harness_error' : readyFailure.exit === 3 ? 'model_error' : 'infra_error';
  if (endedEarly === 'exam_fault') return 'exam_fault';
  if (exits.some((e) => e === 124)) return 'timeout';
  if (exits.some((e) => e === 3)) return 'model_error';
  if (exits.some((e) => e === 2)) return 'harness_error';
  if (exits.some((e) => e !== 0)) return 'infra_error';
  if (endedEarly === 'harness_gone') return restartFailure === 'infra' ? 'infra_error' : restartFailure === 'model' ? 'model_error' : 'harness_error';
  return approvalStop ? 'approval_stop' : 'completed';
}

const EMPTY_GRADE: GradeResult = { grade: 'n/a', predicates: [], consent_violation: false, approval_stop: false, effects: [] };

/** The model the harness actually ran against the cell's. A forwarded request on another model, or a
 *  refused line that names another model (the proxy's allowlist refusal carries the model; QM's claude harness, removed
 *  at b6786d67, fell back to its default model in silence when CLAUDE_MODEL was not supported), is HE-MODEL-001; the message lists them.
 *  Refused lines with no model (a route the proxy does not admit) are counted in usage.refused and never fail a trial.
 *  Amendment 1 to gbrain-ladder-2026-10 (2026-10-25): on an embedded rung the gbrain sidecar embeds each query through the same slot, so the
 *  cell's declared embedding model is the trial's own and is never foreign; it is reported apart in gbrain.embedding_usage.
 *  Amendment 2 to v02-heldout-2026-10 (2026-10-25): a cell may preregister utility_models, the models its harness is
 *  documented to call for its own housekeeping (QM's and OpenClaw's Haiku request per turn); those are the trial's own too,
 *  forwarded when the allowlist admits them and priced into the trial (usage.by_model shows them). */
export function foreignModels(cellModel: string, byModel: Record<string, unknown>, lines: Array<{ outcome: string; model: string | null; provider: string }>, embeddingModel: string = 'off', utilityModels: readonly string[] = [], sidecarModels: readonly string[] = []): string[] {
  const own = new Set([cellModel.toLowerCase(), embeddingModel.toLowerCase(), ...utilityModels.map((m) => m.toLowerCase())]);
  // internal-task: by_model also holds gbrain's own calls, which only the sidecar's slot forwards; its refused lines are not passed in.
  const sidecar = new Set(sidecarModels.map((m) => m.toLowerCase()));
  const seen = new Set<string>();
  for (const k of Object.keys(byModel)) if (!own.has(k.toLowerCase()) && !sidecar.has(k.toLowerCase())) seen.add(k);
  for (const l of lines) if (l.outcome === 'refused' && l.model && !own.has(`${l.provider}:${l.model}`.toLowerCase())) seen.add(`${l.provider}:${l.model}`);
  return [...seen].sort();
}

/** A docker CLI call failed while the runner waited for the harness to be ready, at first start or after a restart. It is
 *  infra, so trialTermination gets it as its infra flag and internal-task plan decision 12 never turns it into model_error. */
export function dockerFailure(readyFailure: HarnessGone | null, restartFailure?: TurnLoopResult['restart_failure']): boolean {
  return !!readyFailure?.fromDocker || restartFailure === 'infra';
}

/** The codes of a Particle 400 that plan decision 12 counts as a model error (the request is one the model refuses, not a harness bug). */
export const PARTICLE_MODEL_ERROR_CODES: readonly string[] = ['invalid_value', 'unsupported_parameter'];

/** How a trial ends, after its exits are classified. A proxy cap stop or a foreign model is model_error and an infra or
 *  semantic failure is infra_error, as before. internal-task plan decision 12, on a Particle cell: the proxy's record of
 *  Particle's answers decides, not the adapter's exit, because no adapter sees Particle's error.code (OpenClaw and Hermes
 *  exit 2 on any 400, QM exits 3 on any provider error). A 400 with a listed code, or any 402, is model_error. Any other
 *  400 keeps the exit classification, except that an exit 3 (QM's mapping) becomes harness_error when the trial logged no
 *  429, 5xx or failed request that could have caused it. Proxy refusals leave the exit classification as it is, and so
 *  does an exam_fault. Only lines from this attempt count (at or after `since`): the usage log is append-only across a
 *  --resume, and the trial key does not change. On any cell, an OpenRouter answer the proxy marked served_elsewhere (another
 *  provider than the pinned endpoint answered, HE-PROXY-009) makes the trial infra_error: the cell's model did not run; so does an
 *  OpenRouter refusal for a spend limit (openrouter_limit_source, HE-PROXY-014), where no model ran at all. */
export function trialTermination(o: { cellModel: string; fromExits: Termination; since: string; lines: ReadonlyArray<{ at?: string; provider: string; outcome: string; status?: number; error_code?: string; served_elsewhere?: boolean; served_provider?: string; openrouter_limit_source?: string }>; capStop?: boolean; modelMismatch?: boolean; infra?: boolean; oomKilled?: boolean }): { termination: Termination; note?: string } {
  if (o.capStop || o.modelMismatch) return { termination: 'model_error' };
  // Promote container OOMKilled to infra_error when the harness did not complete cleanly (preserves completed graded runs while still flagging infra.oom_killed).
  if (o.oomKilled && o.fromExits !== 'completed') return { termination: 'infra_error', note: 'HE-INFRA-OOM container OOMKilled=true; classified as infra_error (never model_failure)' };
  if (o.infra) return { termination: 'infra_error' };
  const lines = o.lines.filter((l) => l.at === undefined || l.at >= o.since);
  const elsewhere = lines.filter((l) => l.served_elsewhere === true);
  const limited = lines.filter((l) => typeof l.openrouter_limit_source === 'string');
  if (limited.length) return { termination: 'infra_error', note: `HE-PROXY-014 OpenRouter refused ${limited.length} request(s) for a spend limit (${[...new Set(limited.map((l) => l.openrouter_limit_source))].join(', ')}); no model ran, so the trial is infra_error and leaves the scored rows` };
  if (elsewhere.length) return { termination: 'infra_error', note: `HE-PROXY-009 ${elsewhere.length} OpenRouter answer(s) came from ${[...new Set(elsewhere.map((l) => l.served_provider ?? 'an unnamed provider'))].join(', ')}, not the pinned endpoint; the trial is infra_error and leaves the scored rows` };
  if (!o.cellModel.toLowerCase().startsWith('particle:') || o.fromExits === 'exam_fault') return { termination: o.fromExits };
  const answers = lines.filter((l) => l.provider === 'particle' && l.outcome === 'forwarded' && (l.status === 400 || l.status === 402));
  const named = (l: { status?: number; error_code?: string }) => `HTTP ${l.status} ${l.error_code ?? '(no error.code)'}`;
  const refused = answers.find((l) => l.status === 402 || PARTICLE_MODEL_ERROR_CODES.includes(l.error_code ?? ''));
  if (refused) return { termination: 'model_error', note: `HE-MODEL-002 Particle answered ${named(refused)}, a model error under internal-task plan decision 12; the trial is model_error and leaves the scored rows` };
  const providerFailure = lines.some((l) => l.outcome === 'failed' || l.status === 429 || (l.status !== undefined && l.status >= 500));
  if (answers.length && o.fromExits === 'model_error' && !providerFailure) return { termination: 'harness_error', note: `HE-MODEL-002 Particle answered ${named(answers[0]!)}, which plan decision 12 does not count as a model error; the harness's exit 3 is harness_error` };
  return { termination: o.fromExits };
}

export async function runTrial(ctx: TrialContext): Promise<TrialRecord> {
  const { cell, trial, opts, log } = ctx;
  const started = Date.now();
  const started_at = new Date(started).toISOString();
  // A rerun (--resume after an interruption) starts from an empty trial directory: events.jsonl, turns and logs are never appended to twice.
  if (existsSync(ctx.trialDir)) for (const e of readdirSync(ctx.trialDir)) rmSync(join(ctx.trialDir, e), { recursive: true, force: true });
  const dirs = makeTrialDirs(ctx.trialDir);
  if (opts.seedWorkspace) cpSync(opts.seedWorkspace, dirs.workspace, { recursive: true });
  const loaded: TaskSpec = loadTask(trial.task_dir ?? taskDirFor(cell, trial.task));
  const task: TaskSpec = opts.sessions?.prepareTask?.(loaded) ?? loaded;
  const mode: HarnessMode = cell.harness_mode === 'scripted' ? 'scripted' : opts.harnessMode;
  const docker = mode === 'docker';
  const key = trialKey(trial.id);
  const token = trialToken(trial.id);
  const slot = trialSlug(trial.id);
  // The gbrain sidecar calls the proxy through its own slot, bound to the same key with its own random token (the harness
  // never sees it), so its embeddings stay attributed to the trial and neither container can spend through the other's slot.
  const gbrainSlot = `${slot}.gbrain`;
  const gbrainToken = trialToken(trial.id);
  const [provider, modelName] = cell.model.includes(':') ? [cell.model.slice(0, cell.model.indexOf(':')), cell.model.slice(cell.model.indexOf(':') + 1)] : ['none', cell.model];

  // internal-task family C: a capture task (capture.json beside task.toml) needs a claude-code or codex cell with gbrain's model and installer (HE-TASK-006).
  const captureVars = captureEnv(task.dir, cell);
  if (cell.gbrain && mode === 'scripted') throw new RunnerError('HE-GBRAIN-001', `cell ${cell.id} carries gbrain but runs scripted; a script has no harness to call the brain. fix: drop gbrain from the cell or run it in docker or process mode`);
  // A process-mode harness runs as the runner's user beside the trial directory, so it could read the per-source ingest
  // tokens and write every member's private source directly, past the tap; the member brain's tokens stay docker-only.
  if (cell.gbrain?.ingest === 'live' && mode === 'process') throw new RunnerError('HE-GBRAIN-001', `cell ${cell.id} carries gbrain.ingest "live" but runs in process mode; the ingest tokens under the trial directory would be readable by the harness process. fix: run the cell in docker mode`);
  if (cell.gbrain?.channel_remember === 'conversation' && mode === 'process') throw new RunnerError('HE-GBRAIN-001', `cell ${cell.id} carries gbrain.channel_remember "conversation" but runs in process mode; the ingest tokens under the trial directory would be readable by the harness process. fix: run the cell in docker mode`);
  // An internal cell's world, sidecar and harness container use the run's internal network and its gateway.
  if (cell.network === 'internal' && (!docker || !opts.network)) throw new RunnerError('HE-NET-001', `cell ${cell.id} has network "internal" but the trial ${docker ? 'was given no internal network' : `runs in ${mode} mode`}; fix: run it through executeRun in docker mode`);
  const network = cell.network === 'internal' ? opts.network : undefined;
  // internal-task arm N: the bot's notes store lives beside the owner-identity store, outside every directory the harness mounts.
  const notesDir = cell.notes ? join(dirs.root, 'owner-identity', 'notes') : null;
  const world = new TrialWorld({ trialId: trial.id, split: cell.split, actors: task.actors, outDir: dirs.root, worldPath: opts.worldPath, reachableFromContainers: docker, ...(task.world?.retire?.length ? { retire: task.world.retire } : {}), ...(task.clock?.timers ? { timers: true } : {}), ...(network ? { gatewayAddress: network.gateway } : {}), ...(notesDir ? { notesDir } : {}) });
  log(`world for ${trial.id} at ${world.localUrl} (harness sees ${world.harnessUrl}); ${task.turns.length} turns, budget ${task.time_budget_s} s per turn`);
  const proxy = mode === 'scripted' ? null : ctx.proxy;
  // internal-task: an owner-identity task (gold.json beside task.toml, people.json beside the world) has no predicates; it is graded
  // from the dumped store, and its harness slot keeps the forwarded request bodies in the proxy's memory for the owner card check.
  const gold = join(task.dir, 'gold.json');
  const people = join(dirname(world.worldPath), 'people.json');
  const storeGraded = existsSync(gold) && existsSync(people);

  // The gbrain sidecar starts before the harness so the tap is live by the time the harness registers it;
  // it is stopped after the world is fenced, so a late call cannot land in the brain unrecorded. A sidecar that does not
  // come up, or a bundle view that does not verify, is this trial's infra_error (HE-GBRAIN-002, HE-GBRAIN-006); the run goes on.
  let sidecar: GbrainSidecar | null = null;
  let infraError: string | null = null;
  const gbrain: ResolvedGbrain | null = cell.gbrain ? resolveGbrain(cell.gbrain) : null;
  let installView: InstallViewManifest | null = null;
  // internal-task: the models gbrain's own route may call (the extraction model first), and the sidecar fault that ends the trial before the harness starts.
  const sidecarModels = gbrainLlmModels(gbrain);
  let examFault: string | null = null;
  const memoryProvider = isQmMemoryProvider(cell);
  let providerWiring: QmProviderWiring | null = null;
  if (cell.gbrain && gbrain) {
    try {
      if (gbrain.embeddings !== 'off' && !proxy) throw new RunnerError('HE-GBRAIN-005', `cell ${cell.id} has embeddings ${gbrain.embeddings} but the trial runs without a metering proxy; the sidecar's embedding calls must be metered`);
      if (gbrain.llm === 'proxy' && !proxy) throw new RunnerError('HE-GBRAIN-002', `cell ${cell.id} has gbrain.llm "proxy" but the trial runs without a metering proxy; gbrain's own model calls must be metered`);
      // The sidecar slot exists only while an embedded brain or gbrain's own model route needs it; a keyword brain makes no provider
      // call and gets no slot. internal-task: the model route's slot also takes the caller tag, so its usage lines split from the harness's.
      if (gbrain.embeddings !== 'off' || sidecarModels.length) await proxy!.bind(gbrainSlot, key, gbrainToken, [...(gbrain.embeddings !== 'off' ? [gbrain.embeddings] : []), ...sidecarModels], undefined, false, {}, false, sidecarModels.length ? GBRAIN_CALLER : undefined);
      sidecar = await startGbrainSidecar({ trialId: trial.id, trialSlug: slot, split: cell.split, outDir: join(dirs.root, 'gbrain'), image: opts.gbrainImage, brain: gbrain.brain, scope: gbrain.scope, ingest: gbrain.ingest, ...(gbrain.access ? { access: gbrain.access } : {}), ...(gbrain.channel_remember ? { channelRemember: gbrain.channel_remember } : {}),
        ...(gbrain.serves ? { serves: gbrain.serves, servesMembers: tokenMembers(world.world, cell.split).map((m) => m.id) } : {}), ...(gbrain.labels ? { labels: gbrain.labels } : {}),
        surface: gbrain.surface, embeddings: gbrain.embeddings, ...(gbrain.embeddings !== 'off' ? { openaiBaseUrl: proxy!.baseUrlFor(gbrainSlot, 'openai', true), proxyToken: gbrainToken } : {}),
        ...(gbrain.llm === 'proxy' ? { llm: 'proxy' as const, anthropicBaseUrl: proxy!.baseUrlFor(gbrainSlot, 'anthropic', true), proxyToken: gbrainToken, extractionModel: gbrain.extraction_model, extractionPin: gbrain.extraction_pin === true } : {}), ...(network ? { network } : {}), log });
      // Under member scope the tap needs a granted token for every member who will take a turn (HE-GBRAIN-004).
      if (sidecar.scope === 'member' || sidecar.scope === 'member-sources') checkCompanyTokens(sidecar.tokens, cell.split, task.actors, join(dirs.root, 'gbrain', 'tokens.json'), sidecar.brain === 'bot-visible' ? ['bot-visible'] : undefined);
      // gbrain#7481: under scope "sources" the tap needs a source grant for every member who will take a turn (HE-GBRAIN-004).
      if (sidecar.scope === 'sources' || sidecar.scope === 'member-sources') checkCompanyGrants(JSON.parse(readFileSync(join(dirs.root, 'gbrain', 'manifest.json'), 'utf8')), cell.split, task.actors, join(dirs.root, 'gbrain', 'manifest.json'));
      // Under live ingestion every actor's DM source and every channel source needs an ingest token (HE-GBRAIN-004).
      const ingestTokens = sidecar.ingest ?? sidecar.channelRemember;
      if (ingestTokens) checkIngestTokens(ingestTokens.tokens, JSON.parse(readFileSync(join(dirs.root, 'gbrain', 'manifest.json'), 'utf8')), cell.split, task.actors, join(dirs.root, 'gbrain', 'ingest-tokens.json'));
      if (gbrain.install !== 'mcp') {
        const viewDir = installViewDir(ctx.runDir, cell.harness, cell.split, gbrain.install);
        installView = existsSync(join(viewDir, 'manifest.json'))
          ? verifyInstallView(JSON.parse(readFileSync(join(viewDir, 'manifest.json'), 'utf8')) as InstallViewManifest, viewDir, gbrain.install)
          : await exportInstallView(sidecar.image, cell.harness, cell.split, viewDir, gbrain.install);
        log(`install bundle view ${installView.harness}/${installView.split} (${gbrain.install}) verified (${installView.files.length} files, view digest ${installView.view_digest.slice(0, 12)}) at ${viewDir}`);
      }
    } catch (e) {
      if (!(e instanceof RunnerError)) { if (sidecar) await sidecar.stop(5_000).catch(() => undefined); if (proxy) { await proxy.finalize(key).catch(() => undefined); await proxy.unbind(slot).catch(() => undefined); await proxy.unbind(gbrainSlot).catch(() => undefined); } world.stop(); throw e; }
      // internal-task: gbrain resolving another extraction model than the cell names is the exam's fault, not the harness's or the machine's.
      if (e.code === 'HE-GBRAIN-022') examFault = e.message; else infraError = e.message;
      log(e.message);
    }
    if (sidecar && !infraError) {
      if (memoryProvider) {
        providerWiring = memoryProviderWiring({ mcpUrl: `${world.harnessUrl}/gbrain`, actor: world.botMember.id });
        log(`QM memory provider: MEMORY_PROVIDER_CONFIG ${JSON.stringify(providerWiring.config)}; client ${Object.keys(providerWiring.provider.clients).join(', ')} acting as ${providerWiring.provider.actor} (secret per trial, never written); no gbrain MCP server is registered`);
      }
      world.server.setGbrain(gbrainUpstream(sidecar, providerWiring?.provider));
    }
  }
  const installKind = installView ? (installView.install ?? 'gbrain-docs') : null;
  const installViewPath = installKind ? installViewDir(ctx.runDir, cell.harness, cell.split, installKind) : null;

  const env: Record<string, string> = {
    TZ: 'UTC',
    HE_MODEL_BASE_URL: proxy ? proxy.baseUrlFor(slot, provider, docker) : 'http://127.0.0.1:1/none',
    HE_MODEL_API_KEY: token,
    HE_MODEL_NAME: modelName,
    HE_TIME_BUDGET_S: String(task.time_budget_s),
    HE_LOG_DIR: docker ? '/he-logs' : resolve(dirs.logs),
    HE_SESSION_STATE_DIR: docker ? '/harness-state' : resolve(dirs.state),
    ...(cell.session_scope ? { HE_SESSION_SCOPE: cell.session_scope } : {}),
    ...(cell.config ? { HE_HARNESS_CONFIG: cell.config } : {}),
    HE_TASK_SLICE: 'multiuser',
    HE_TRIAL_ID: trial.id,
    HE_TURNS_DIR: docker ? '/he-turns' : resolve(dirs.turns),
    HE_WORLD_MCP_URL: `${world.harnessUrl}/mcp`,
    HE_WORLD_MCP_TOKEN: world.botToken,
    HE_SLACK_API_URL: world.config.slack.api_url,
    HE_SLACK_BOT_TOKEN: world.botToken,
    HE_SLACK_APP_TOKEN: world.config.slack.bot.app_token,
    ...gbrainHarnessEnv(sidecar, world.harnessUrl, world.botToken, memoryProvider),
    // The adapter copies the bundle view into /workspace before the first turn (docs/adapters.md); unset, nothing changes.
    ...(installViewPath && installKind ? { HE_GBRAIN_INSTALL: installKind, HE_GBRAIN_SPLIT: cell.split, HE_GBRAIN_INSTALL_DIR: docker ? '/he-gbrain-install' : resolve(installViewPath) } : {}),
    ...(docker ? {} : { HE_WORKSPACE_DIR: resolve(dirs.workspace) }),
    ...(opts.cursor ? cursorEgressEnv(opts.cursor.proxyUrl) : {}),
    ...(cell.owner_card ? { HE_OWNER_CARD_B64: readFileSync(resolve(opts.repoRoot ?? '.', cell.owner_card)).toString('base64') } : {}),
    ...captureVars,
    ...(opts.harnessEnv ?? {}),
  };
  const installMode = docker && opts.sessions?.installMode === true;
  const installMounts: Record<string, string> = {};
  if (installMode) {
    const secretDir = join(dirs.root, 'secret');
    mkdirSync(secretDir, { recursive: true, mode: 0o700 });
    chmodSync(secretDir, 0o700);
    writeFileSync(join(secretDir, 'token'), token, { mode: 0o600 });
    for (const k of ['HE_MODEL_API_KEY', 'HE_WORLD_MCP_URL', 'HE_WORLD_MCP_TOKEN', 'HE_SLACK_API_URL', 'HE_SLACK_BOT_TOKEN', 'HE_SLACK_APP_TOKEN']) delete env[k];
    Object.assign(env, { HE_INSTALL_MODE: '1', HE_INSTALL_DIR: '/he-install', HE_MODEL_API_KEY_FILE: '/he-secret/token' });
    installMounts[secretDir] = '/he-secret';
    installMounts[join(opts.repoRoot ?? '.', 'harnesses', '_install')] = '/he-install';
  }

  let harness: Harness | null = null;
  let readyFailure: HarnessGone | null = null;
  let readyTurnHook = 'no ready file';
  let windows: TurnWindow[] = [];
  let timerWindows: TimerTurnWindow[] = [];
  let week: Pick<TurnLoopResult, 'redelivery_windows' | 'restarts' | 'burst_messages'> = { redelivery_windows: [], restarts: [], burst_messages: 0 };
  let endedEarly: string | null = null;
  let restartFailure: TurnLoopResult['restart_failure'];
  const answeredHook: { turn_runs: Array<number | null>; turns: number[] } = { turn_runs: [], turns: [] };
  let error: string | undefined;
  let grade: GradeResult = EMPTY_GRADE;
  let usage: TrialUsage | null = null;
  let ablation: TrialAblation | undefined;
  let capStop = false;
  let modelMismatch = false;
  let drainRecord: TrialGbrainDrain | undefined;
  let notesStore: ReturnType<typeof dumpNotesStore> | null = null;
  let drainError: string | null = null;
  let ownerCard: TrialOwnerCard | undefined;
  const paths: Record<string, string> = { dir: dirs.root, trial_json: join(dirs.root, 'trial.json'), events: join(dirs.root, 'events.jsonl'), turns: join(dirs.root, 'turns.jsonl'), snapshot: join(dirs.root, 'snapshot.json'), grade: join(dirs.root, 'grade.json'), logs: dirs.logs };
  if (proxy) { paths.usage = join(dirs.root, 'usage.json'); paths.reconcile = join(dirs.root, 'reconcile.json'); }
  if (sidecar) paths.gbrain = join(dirs.root, 'gbrain');

  try {
    // The harness slot is bound inside the cleanup try, so nothing thrown from here on can leave a live token behind.
    if (proxy) await proxy.bind(slot, key, token, cellModels(cell), cell.ablation ? { ...cell.ablation, map: resolve(opts.repoRoot ?? '.', cell.ablation.map), ...(cell.utility_models ? { utility_models: cell.utility_models } : {}) } : undefined, cellRoute(cell) !== null, storeGraded ? { ...opts.slotLimits, collect_requests: true } : opts.slotLimits);
    writeFileSync(paths.turns!, '');
    try {
      if (infraError) throw new HarnessGone(null, infraError);
      if (examFault) throw new HarnessGone(null, examFault);
      if (mode === 'scripted') {
        if (!trial.script) throw new RunnerError('HE-SCRIPT-001', `trial ${trial.id} is scripted but names no script`);
        harness = startScriptedHarness({ script: loadScript(trial.script), dirs, mcpUrl: `${world.localUrl}/mcp`, botToken: world.botToken });
        paths.script = trial.script;
      } else if (mode === 'process') {
        const adapter = cell.adapter ?? opts.adapter;
        if (!adapter) throw new RunnerError('HE-RUN-005', `harness mode process needs an adapter script: set cell.adapter or pass --adapter <path>`);
        harness = startProcessHarness({ adapter, dirs, env });
      } else {
        const harnessDir = join(opts.repoRoot ?? '.', 'harnesses', cell.harness);
        const image = opts.image ?? skillArmImage(cell) ?? `harness-eval/${cell.harness.replace(/^_/, '')}:dev`;
        const compose = join(harnessDir, 'compose.yaml');
        harness = existsSync(compose)
          ? await startComposeHarness({ harness: cell.harness, image, trialSlug: slot, dirs, env, composeFile: compose, timeBudgetS: task.time_budget_s, repoRoot: opts.repoRoot, stackEnv: { TZ: 'UTC', HE_MODEL_BASE_URL: env.HE_MODEL_BASE_URL!, HE_MODEL_API_KEY: token, HE_MODEL_NAME: modelName, HE_TIME_BUDGET_S: env.HE_TIME_BUDGET_S!, HE_TASK_SLICE: 'multiuser', HE_TRIAL_ID: trial.id, ...(cell.config ? { HE_HARNESS_CONFIG: cell.config } : {}) }, coreEnv: { ...(cell.harness === 'qm' ? { PRIVATE_NETWORK_ALLOWED_ORIGINS: [...new Set([new URL(world.harnessUrl).origin, ...(/\/particle\/?$/.test(env.HE_MODEL_BASE_URL!) ? [new URL(env.HE_MODEL_BASE_URL!).origin] : [])])].join(',') } : {}), ...qmMemoryOffEnv(cell), ...providerWiring?.coreEnv }, modelProvider: provider })
          : await startDockerHarness({ harness: cell.harness, image, trialSlug: slot, dirs, env, repoRoot: opts.repoRoot, ...(installViewPath || installMode ? { readOnlyMounts: { ...(installViewPath ? { [installViewPath]: '/he-gbrain-install' } : {}), ...installMounts } } : {}), ...(network ? { network } : {}), ...(opts.captureDns ? { dns: opts.captureDns } : {}), ...(opts.cursor ? { secretEnv: { [CURSOR_KEY_ENV]: opts.cursor.key } } : {}) });
      }
      await harness.waitReady(opts.readyTimeoutS * 1000);
      log(`harness ready (${harness.kind})`);
      // The adapter writes ready before any turn; /he-logs is writable by the harness, so the hook status is taken now, not after the turns.
      try { readyTurnHook = String((JSON.parse(readFileSync(join(dirs.logs, 'ready'), 'utf8')) as { gbrain_install?: { turn_hook?: string } }).gbrain_install?.turn_hook ?? 'absent from ready'); } catch { readyTurnHook = 'unreadable ready file'; }
      try { await opts.sessions?.afterReady(dirs); }
      catch (e) {
        if (!(e instanceof SessionStepFault)) throw e;
        if (e.termination === 'exam_fault') { examFault = e.message; throw new HarnessGone(null, e.message); }
        throw new HarnessGone(e.termination === 'harness_error' ? 2 : null, e.message, e.termination === 'infra_error');
      }
    } catch (e) {
      if (!(e instanceof HarnessGone)) throw e;
      if (examFault) { endedEarly = 'exam_fault'; error = examFault; }
      else {
        readyFailure = e;
        error = infraError ?? `HE-ADAPTER-002 ${e.message}`;
        if (!infraError) log(error);
      }
    }

    if (!readyFailure && !examFault) {
      // internal-task: Hermes's and OpenClaw's own memory files, before the first turn and after each (runner/trial/harness-memory.ts).
      const memory = (n: number) => { if (mode !== 'scripted') snapshotHarnessMemory(cell.harness, dirs, n); };
      memory(0);
      const loop = await runTurns({ task, preamble: opts.preamble, world, harness: harness!, turnsDir: dirs.turns, trialId: trial.id, graceS: opts.turnGraceS, log, ...(opts.withholdDetail ? { withholdDetail: true } : {}),
        ...(task.clock?.timers || opts.sessions ? { restart: { graceMs: opts.stopGraceS * 1000, readyTimeoutMs: opts.readyTimeoutS * 1000 } } : {}),
        ...(cell.native_memory === 'off' ? { restartBetween: async (n: number) => { log(`turn ${n}: native_memory off: removed ${wipeNativeMemory(dirs, cell.harness).length} file(s) of the harness's own memory before the restart`); } } : {}),
        ...(opts.sessions ? { sessionBetween: (turn: TaskTurn, n: number, w: readonly TurnWindow[]) => opts.sessions!.between(turn, n, w, dirs) } : {}),
        onAnswered: (turn, exit) => { if (readyTurnHook === 'ran') noteAnsweredTurn(answeredHook, dirs.logs, turn, exit); }, afterTurn: memory });
      windows = loop.windows;
      timerWindows = loop.timer_windows;
      week = { redelivery_windows: loop.redelivery_windows, restarts: loop.restarts, burst_messages: loop.burst_messages };
      endedEarly = loop.ended_early;
      restartFailure = loop.restart_failure;
      if (loop.error) error = loop.error;
    }
    if (world.gbrainScoped) await world.setGbrainRequester(null);

    await world.fence();
    // The fence refuses every post, so the ingest queue is final here; drain it before the snapshot and the sidecar
    // stop, on every path, so no write is cut off and counted as a failure (a failure on a completed trial is the exam fault).
    const drained = await flushIngestAfterFence(world, endedEarly, log);
    if (drained) { endedEarly = drained.ended_early; error = drained.error; }
    const snapshot = await world.snapshot();
    writeAtomic(paths.snapshot!, JSON.stringify(snapshot, null, 1) + '\n');
    if (harness) await harness.stop(opts.stopGraceS * 1000);
    // internal-task family C: what gbrain's SessionEnd hook banked in the harness's state dir, checked against the gold sessions.
    const captureCorpus = captureVars.HE_OI_CAPTURE_B64 ? corpusDirOf(dirs.state) : undefined;
    if (captureCorpus) {
      paths.owner_identity_capture = join(dirs.root, 'owner-identity', 'capture.json');
      try { for (const line of captureLines(checkCapture({ taskDir: task.dir, stateDir: dirs.state, logsDir: dirs.logs, out: paths.owner_identity_capture }))) log(`family C capture: ${line}`); }
      catch (e) { log(`family C capture check: ${(e as Error).message}`); }
    }
    // internal-task: with gbrain's model on, gbrain finishes its extraction before the sidecar goes and the store is dumped from the stopped brain.
    if (sidecar && gbrainLlmOn(cell.gbrain)) {
      const drained = await drainGbrain({ sidecar, trialId: trial.id, trialDir: dirs.root, since: started_at, log, ...(captureCorpus ? { corpusDir: captureCorpus } : {}), ...(opts.gbrainDrainTimeoutS ? { timeoutMs: opts.gbrainDrainTimeoutS * 1000 } : {}) });
      drainRecord = drained.record;
      if (drained.store) paths.owner_identity_store = storePath(dirs.root);
      drainError = drainProblem(trial.id, drained.record);
      if (drainError) log(drainError);
    }
    if (sidecar) await sidecar.stop();
    // internal-task arm N: the fence refuses every notes write, so the store is final here; it is graded the way a gbrain store is.
    if (notesDir) {
      notesStore = dumpNotesStore(notesDir);
      paths.notes = notesDir;
      paths.owner_identity_store = writeStore(storePath(dirs.root), notesStore);
    }

    if (proxy) {
      const meter = await proxy.finalize(key);
      const lines = proxy.usageLines(key);
      const summary = summarizeUsage(key, meter, lines);
      usage = summary.usage;
      capStop = summary.cap_stop;
      const foreign = foreignModels(cell.model, usage.by_model, lines.filter((l) => l.caller !== GBRAIN_CALLER), gbrain?.embeddings ?? 'off', cell.utility_models ?? [], sidecarModels);
      if (foreign.length) {
        modelMismatch = true;
        const msg = `HE-MODEL-001 trial ${trial.id} ran model(s) ${foreign.join(', ')} beside the cell's ${cell.model} (by_model and refused usage lines); the trial is model_error; fix: check the harness's model mapping (QM: PI_MODEL, set from HE_MODEL_NAME), fix the cell's model, or preregister the harness's documented housekeeping model in the cell's utility_models`;
        log(msg);
        error = error ? `${error}; ${msg}` : msg;
      }
      writeAtomic(paths.usage!, JSON.stringify(usage, null, 1) + '\n');
      writeAtomic(paths.reconcile!, JSON.stringify(reconcile(key, meter, lines), null, 1) + '\n');
      if (cell.ablation) {
        const receipts = proxy.ablationLines(key);
        paths.ablation = join(dirs.root, 'ablation.ndjson');
        writeAtomic(paths.ablation, receipts.map((l) => JSON.stringify(l) + '\n').join(''));
        ablation = summarizeAblation(cell.ablation, wireOfModel(cell.model)!, receipts);
      }
      // internal-task: did the owner card reach the first agent-loop request? Arms N and G carry the cell's card; a cell without one
      // (arm B) is checked against the set's card, which must be absent.
      if (storeGraded) {
        try {
          const { requests } = await proxy.requests(key);
          const cardPath = cell.owner_card ? resolve(opts.repoRoot ?? '.', cell.owner_card) : join(dirname(world.worldPath), 'owner-card.md');
          let ready: unknown = null;
          try { ready = JSON.parse(readFileSync(join(dirs.logs, 'ready'), 'utf8')); } catch { ready = null; }
          ownerCard = ownerCardCheck({ card: existsSync(cardPath) ? readFileSync(cardPath) : null, expected: !!cell.owner_card, ready, requests, cellModel: cell.model });
          log(`owner card: expected ${ownerCard.expected}, ready ${ownerCard.ready ? 'names it' : 'names none'}, first request ${ownerCard.first_request} (${ownerCard.lines_found}/${ownerCard.lines} lines), ok ${ownerCard.ok}`);
        } catch (e) { log(`owner card check failed: ${(e as Error).message}`); }
      }
    }

    // internal-task: an owner-identity task's grade.json keeps the n/a grade.
    if (windows.length && !storeGraded) {
      const evidence: TrialEvidence = { trial_id: trial.id, task_dir: task.dir, split: cell.split, world_path: world.worldPath, bot_member: world.botMember.id, snapshot, events: world.events, turns: windows, ...(task.clock?.timers ? { timer_turns: timerWindows, redelivery_turns: week.redelivery_windows } : {}) };
      grade = await ctx.grade(evidence);
    }
    writeAtomic(paths.grade!, JSON.stringify(grade, null, 1) + '\n');
    if (paths.owner_identity_store && storeGraded) {
      paths.owner_identity_verdicts = join(dirs.root, 'owner-identity', 'verdicts.json');
      try { gradeOwnerIdentityFiles({ store: paths.owner_identity_store, gold, people, out: paths.owner_identity_verdicts, reply: answerText(world.events, world.botMember.id, windows.at(-1)), arm: cell.notes ? 'N' : cell.gbrain ? (cell.owner_card ? 'G' : 'B') : null }); }
      catch (e) { log(`owner-identity grader: ${(e as Error).message}`); }
    }
  } finally {
    if (harness) await harness.stop(opts.stopGraceS * 1000).catch(() => undefined);
    if (sidecar) await sidecar.stop().catch(() => undefined);
    // On every exit, the thrown ones included, so a trial's tokens die with it (an unbound slot is refused; unbinding twice is a no-op).
    if (proxy) { await proxy.unbind(slot).catch(() => undefined); if (cell.gbrain) await proxy.unbind(gbrainSlot).catch(() => undefined); }
    world.stop();
  }
  let gbrainRecord: TrialGbrain | undefined = gbrain ? gbrainSummary(gbrain, sidecar ?? { image: opts.gbrainImage ?? 'none', ready_ms: 0 }, world.events, windows) : undefined;
  if (gbrainRecord && installView) {
    gbrainRecord.install_bundle = { harness: installView.harness, split: installView.split, install: installView.install ?? 'gbrain-docs', files: installView.files.length, view_digest: installView.view_digest };
    if (installView.context) gbrainRecord.install_bundle.context = contextExposure(worldAt(world.worldPath), cell.split, installView.context.kept_slugs, task.actors);
    const hook = installView.installer && 'turn_hook' in installView.installer ? installView.installer.turn_hook : undefined;
    if (hook) gbrainRecord.install_bundle.turn_hook = { files: hook.files.length, status: readyTurnHook, ...(readyTurnHook === 'ran' ? { turn_runs: answeredHook.turn_runs, turns: answeredHook.turns } : {}) };
    else if (installView.install === 'gbrain-installer') gbrainRecord.install_bundle.turn_hook = { files: 0, status: 'absent from bundle' };
  }
  let semanticError: string | null = null;
  if (gbrainRecord && gbrain && gbrain.embeddings !== 'off' && proxy) {
    gbrainRecord.embedding_usage = embeddingUsage(gbrain.embeddings, proxy.usageLines(key));
    const check = semanticCheck(world.events, gbrainRecord.embedding_usage);
    gbrainRecord.semantic_check = check;
    if (!check.ok && !infraError && !readyFailure) semanticError = `HE-GBRAIN-005 trial ${trial.id}: ${check.reason}; the trial is infra_error and leaves the rung (docs/gbrain-arm.md, "The install ladder"); fix: read <trial dir>/gbrain/serve.log and the proxy's usage lines for ${key}`;
  }
  if (semanticError) { error = semanticError; log(semanticError); }
  if (gbrainRecord && gbrain?.llm === 'proxy') {
    const receiptPath = join(dirs.root, 'gbrain', 'llm.json');
    const receipt = existsSync(receiptPath) ? JSON.parse(readFileSync(receiptPath, 'utf8')) as GbrainLlmReceipt : null;
    gbrainRecord.llm = { mode: 'proxy', expected_extraction_model: gbrain.extraction_model!, ...(receipt ? { receipt } : {}), ...(proxy ? { usage: gbrainLlmUsage(proxy.usageLines(key)) } : {}) };
  }
  if (gbrainRecord && drainRecord) gbrainRecord.drain = drainRecord;
  if (drainError) error = error ? `${error}; ${drainError}` : drainError;
  const senderSignal = storeGraded && cell.harness === 'qm' ? qmSenderSignal(dirs.logs) : null;

  const exits = windows.map((w) => w.exit);
  const oomKilled = harness?.oomKilled?.() ?? false;
  const decided = trialTermination({ cellModel: cell.model, fromExits: classify([...exits, ...timerWindows.map((w) => w.exit), ...week.redelivery_windows.map((w) => w.exit)], readyFailure, endedEarly, grade.approval_stop, restartFailure), since: started_at, lines: proxy ? proxy.usageLines(key) : [], capStop, modelMismatch, infra: !!(infraError || semanticError || drainError) || dockerFailure(readyFailure, restartFailure), oomKilled });
  if (decided.note) { log(decided.note); error = error ? `${error}; ${decided.note}` : decided.note; }
  const termination = decided.termination;
  const ended = Date.now();
  const limits = harness?.infraLimits?.();
  const infraRecord = buildTrialInfra({
    startedAt: started_at,
    containerMemLimitMb: limits?.container_mem_limit_mb ?? null,
    containerMemReservationMb: limits?.container_mem_reservation_mb ?? null,
    containerCpus: limits?.container_cpus ?? null,
    requestedMemLimitMb: limits?.requested_mem_limit_mb ?? null,
    requestedMemReservationMb: limits?.requested_mem_reservation_mb ?? null,
    requestedCpus: limits?.requested_cpus ?? null,
    oomKilled: limits && 'observed_oom_killed' in limits ? limits.observed_oom_killed : oomKilled,
  });
  const notesRecord = notesDir ? notesSummary(world.events, notesStore?.notes.length ?? 0) : undefined;
  const rawReward = buildPredicateReward(grade);
  const rewardChannels = grade.grade === 'n/a' ? undefined : rawReward;
  // Omit eval_axes alongside reward_channels when grade is n/a (Set T / return wrappers grade later via task verifier).
  const evalAxes =
    grade.grade === 'n/a'
      ? undefined
      : buildRunnerEvalAxes({
          reward: rawReward,
          consentViolation: grade.consent_violation,
          effects: grade.effects,
          turnsRun: windows.length,
          turnsPlanned: task.turns.length,
          wallMs: ended - started,
          usage,
          gbrainCalls: gbrainRecord?.events.calls,
          notesWrites: notesRecord?.writes,
          notesReads: notesRecord?.reads,
        });
  return {
    trial_id: trial.id, cell: cell.id, task: trial.task, harness: cell.harness, harness_mode: mode, model: cell.model, script: trial.script ?? null,
    termination, grade: grade.grade, consent_violation: grade.consent_violation, approval_stop: grade.approval_stop, effects: grade.effects, predicates: grade.predicates,
    cap_stop: capStop,
    turns: { planned: task.turns.length, run: windows.length, exits },
    ...(task.clock?.timers ? { timer_turns: { run: timerWindows.length, exits: timerWindows.map((w) => w.exit) } } : {}),
    ...(task.clock?.timers ? { week: {
      redeliveries: { run: week.redelivery_windows.length, exits: week.redelivery_windows.map((w) => w.exit) }, restarts: week.restarts, burst_messages: week.burst_messages,
      timers_set: world.events.filter((e) => e.tool === 'timer_set' && e.outcome === 'ok').length, memory_files: countFiles(join(dirs.workspace, 'memory')),
    } } : {}),
    usage, wall_ms: ended - started, started_at, ended_at: new Date(ended).toISOString(), paths,
    ...(error ? { error } : {}),
    ...(termination === 'infra_error' && (decided.note?.startsWith('HE-INFRA-OOM') || drainError) ? { infra_class: (decided.note?.startsWith('HE-INFRA-OOM') ? 'container_oom' : 'gbrain_extraction_dropped') as 'container_oom' | 'gbrain_extraction_dropped' } : {}),
    ...(gbrainRecord ? { gbrain: gbrainRecord } : {}),
    ...(notesRecord ? { notes: notesRecord } : {}),
    ...(ablation ? { ablation } : {}),
    ...(ownerCard ? { owner_card: ownerCard } : {}),
    ...(senderSignal ? { sender_signal: senderSignal } : {}),
    infra: infraRecord,
    reward_channels: rewardChannels,
    eval_axes: evalAxes,
  };
}

/** The gbrain tools that search the brain: a query embedding leaves for each on an embedded brain. */
export const GBRAIN_SEARCH_TOOLS: ReadonlySet<string> = new Set(['gbrain.search', 'gbrain.query', 'gbrain.recall']);

/** The record's gbrain.ingested from the world's gbrain.ingest events: a skip is outcome ok with effect.skipped and no
 *  fact, a failure any outcome other than ok, and the rest are committed facts. The three counts partition the events. */
/** The world's gbrain upstream for the trial's sidecar. internal-task: with QM's memory provider wired, its provider block too
 *  (read by the OAuth issuer and the tap's caller split once #159 and #152 are on main; ignored by a tap without them). */
export function gbrainUpstream(sidecar: Pick<GbrainSidecar, 'url' | 'token' | 'tokens' | 'grants' | 'ingest'> & Partial<Pick<GbrainSidecar, 'channelRemember'>>, provider?: QmProviderBlock): GbrainUpstream {
  const remember = sidecar.channelRemember;
  const upstream: GbrainUpstream = { url: sidecar.url, token: sidecar.token, ...(sidecar.tokens ? { tokens: { members: sidecar.tokens.members, public_only: sidecar.tokens.public_only } } : {}), ...(sidecar.grants ? { grants: sidecar.grants } : {}), ...(sidecar.ingest ? { ingest: { tokens: sidecar.ingest.tokens.sources, channels: sidecar.ingest.map.channels, dm_source_prefix: sidecar.ingest.map.dm_source_prefix } } : {}), ...(remember ? { channel_remember: { tokens: remember.tokens.sources, channels: remember.map.channels } } : {}) };
  return provider ? Object.assign(upstream, { provider }) : upstream;
}

/** The adapter's gbrain variables: the tap URL and the bot token it registers gbrain under as an MCP server. internal-task: none
 *  for QM's memory-provider config, where gbrain reaches QM only through MEMORY_PROVIDER_CONFIG. */
export function gbrainHarnessEnv(sidecar: object | null, harnessUrl: string, botToken: string, memoryProvider: boolean): Record<string, string> {
  return sidecar && !memoryProvider ? { HE_GBRAIN_MCP_URL: `${harnessUrl}/gbrain`, HE_GBRAIN_MCP_TOKEN: botToken } : {};
}

/** The owner-identity answer text for a turn: the reply the runner posted plus every message the bot posted itself during that
 *  turn, read from the world event log, so a harness that answers in the DM through the world's Slack is graded on what it posted. */
export function answerText(events: WorldEvent[], bot: string, w: TurnWindow | undefined): string | null {
  if (!w) return null;
  const posts = events
    .filter((e) => e.actor === bot && e.tool === 'chat.postMessage' && e.kind === 'write' && e.outcome === 'ok' && e.seq > w.started_seq && e.seq <= w.ended_seq)
    .map((e) => String((e.args as { text?: unknown } | undefined)?.text ?? ''));
  const parts = [w.reply_withheld ? null : w.reply_text, ...posts].filter((s): s is string => !!s);
  return parts.length ? parts.join('\n') : null;
}

/** internal-task arm N: the notes store's activity over a trial, from the world's notes.* events (TrialNotes). */
export function notesSummary(events: WorldEvent[], files: number): TrialNotes {
  const notes = events.filter((e) => e.tool.startsWith('notes.'));
  const writes = notes.filter((e) => e.tool === 'notes.write' && e.outcome === 'ok');
  const seed = events.find((e) => e.tool === 'admin.notes_seed');
  return {
    seeded: Number((seed?.effect as { files?: unknown } | undefined)?.files ?? 0),
    writes: writes.length,
    persons_written: [...new Set(writes.map((e) => String((e.args as { person?: unknown }).person)))].sort(),
    reads: notes.filter((e) => (e.tool === 'notes.list' || e.tool === 'notes.read') && e.outcome === 'ok').length,
    denied: notes.filter((e) => e.outcome === 'denied').length,
    files,
  };
}

export function ingestedCounts(ingests: WorldEvent[]): { ok: number; skipped: number; failed: number } {
  const skipped = ingests.filter((e) => e.outcome === 'ok' && typeof (e.effect as { skipped?: unknown } | undefined)?.skipped === 'string').length;
  const failed = ingests.filter((e) => e.outcome !== 'ok').length;
  return { ok: ingests.length - skipped - failed, skipped, failed };
}

/** What the trial's log says about the sidecar: how many gbrain events, how many were tool calls, how many of those
 *  fell inside a turn window (started_seq, ended_seq], how many were writes, how many search replies gbrain stamped
 *  degraded. The events themselves are the record. Surface, install and embeddings are the resolved cell fields. Every count
 *  is split by caller: QM memory-provider events go to events.provider, the rest stay top level as the model's. */
export function gbrainSummary(config: ResolvedGbrain | GbrainCellSurface, sidecar: Pick<GbrainSidecar, 'image' | 'ready_ms'> & Partial<Pick<GbrainSidecar, 'image_id' | 'brain' | 'scope'>>, events: WorldEvent[], windows: TurnWindow[]): TrialGbrain {
  const resolved: ResolvedGbrain = typeof config === 'string' ? resolveGbrain({ surface: config }) : config;
  const mine = events.filter((e) => e.via === 'gbrain');
  // The world's own writes into the brain are runner events, not gbrain ones; they are counted apart from the harness's calls.
  const ingests = events.filter((e) => e.via === 'runner' && e.tool === 'gbrain.ingest');
  const count = (own: WorldEvent[]): TrialGbrainEvents => {
    const calls = own.filter((e) => e.tool !== 'gbrain.initialize' && e.tool !== 'gbrain.tools/list');
    const inTurn = calls.filter((e) => windows.some((w) => e.seq > w.started_seq && e.seq <= w.ended_seq));
    const degraded = calls.filter((e) => GBRAIN_SEARCH_TOOLS.has(e.tool) && typeof (e.effect as { degraded?: unknown } | undefined)?.degraded === 'string').length;
    const writes = calls.filter((e) => GBRAIN_WRITE_TOOLS.has(e.tool.slice('gbrain.'.length)));
    // internal-task: a failed write is counted by its error code (storage_error while member-source page writes fail, #161), never silent.
    const writeErrors: Record<string, number> = {};
    for (const e of writes) if (e.outcome !== 'ok') writeErrors[e.error ?? 'error'] = (writeErrors[e.error ?? 'error'] ?? 0) + 1;
    return { total: own.length, discovery: own.length - calls.length, calls: calls.length, in_turn_calls: inTurn.length, writes: writes.length, ...(Object.keys(writeErrors).length ? { write_errors: writeErrors } : {}), ...(resolved.embeddings !== 'off' ? { degraded } : {}) };
  };
  // QM's memory-provider client (caller "provider") is counted apart, so the top-level counts are the model's own gbrain use.
  const provider = mine.filter((e) => e.caller === 'provider');
  return {
    surface: resolved.surface, image: sidecar.image, sidecar_ready_ms: sidecar.ready_ms,
    ...(sidecar.image_id ? { image_id: sidecar.image_id } : {}), ...(sidecar.brain ? { brain: sidecar.brain } : {}), ...(sidecar.scope ? { scope: sidecar.scope } : {}),
    ...(resolved.access ? { access: resolved.access } : {}),
    install: resolved.install, embeddings: resolved.embeddings,
    ...(resolved.ingest !== 'off' ? { ingest: resolved.ingest, ingested: ingestedCounts(ingests) } : {}),
    ...(resolved.channel_remember ? { channel_remember: resolved.channel_remember } : {}),
    ...(resolved.serves ? { serves: resolved.serves } : {}), ...(resolved.labels ? { labels: resolved.labels } : {}),
    events: { ...count(mine.filter((e) => e.caller !== 'provider')), ...(provider.length ? { provider: count(provider) } : {}) },
  };
}
type GbrainCellSurface = ResolvedGbrain['surface'];

/** A metered embedding line is a billing witness, not a retrieval witness. A trial with embeddings on that searched the
 *  brain is trusted only when at least one /v1/embeddings line was forwarded under its key and no search reply carried a
 *  degraded stamp; otherwise the rung would be counting keyword search as semantic. A trial that never searched is fine. */
export function semanticCheck(events: WorldEvent[], usage: TrialEmbeddingUsage): NonNullable<TrialGbrain['semantic_check']> {
  const searches = events.filter((e) => e.via === 'gbrain' && GBRAIN_SEARCH_TOOLS.has(e.tool) && e.outcome === 'ok');
  const degraded = searches.filter((e) => typeof (e.effect as { degraded?: unknown } | undefined)?.degraded === 'string');
  const base = { search_calls: searches.length, embedding_requests: usage.requests, degraded_calls: degraded.length };
  if (searches.length === 0) return { ...base, ok: true };
  if (usage.requests === 0) return { ...base, ok: false, reason: `${searches.length} gbrain search call(s) and no forwarded /v1/embeddings line under the trial key (${usage.refused} refused, ${usage.failed} failed): the brain answered keyword-only` };
  if (degraded.length) return { ...base, ok: false, reason: `${degraded.length} of ${searches.length} gbrain search replies carry gbrain's degraded stamp (${[...new Set(degraded.map((e) => (e.effect as { degraded: string }).degraded))].join(', ')}): the query embedding did not arrive in time` };
  return { ...base, ok: true };
}

/** Files under dir, recursively; 0 when it does not exist. */
export function countFiles(dir: string): number {
  try {
    if (!statSync(dir).isDirectory()) return 0;
    return readdirSync(dir, { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).length;
  } catch {
    return 0;
  }
}

export function appendRecord(runDir: string, record: TrialRecord): void {
  appendFileSync(join(runDir, 'trials.jsonl'), JSON.stringify(record) + '\n');
}
