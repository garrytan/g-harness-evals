import { describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  auditReasoningLimits,
  buildTrialInfra,
  computeContainerResources,
  containerResourceDockerArgs,
  DEFAULT_RUNNER_FLOOR_MEM_MB,
  DEFAULT_SPIKE_MULTIPLIER,
  GEMINI_4_RECOMMENDED_MAX_OUTPUT_TOKENS,
  parseContainerInfraInspect,
  parseOomKilledOutput,
  probeHostResources,
  resolveReasoningMaxOutputTokens,
  resolveReasoningTimeoutSec,
} from '../runner/infra.ts';
import {
  buildIdealHarnessEvalAxes,
  buildIdealHarnessReward,
  buildPredicateReward,
  buildRunnerEvalAxes,
  buildWeekEvalAxes,
  buildWeekReward,
  computeRegressiveFlips,
  computeWeekTrajectory,
  round4,
  type WeekGradeLike,
} from '../runner/eval-axes.ts';
import { INFRA_CLASSES, type WeekTicketTrial } from '../runner/contracts.ts';
import { composeHasService, composeOverride, dockerRunArgs, type DockerHarnessOptions } from '../runner/trial/docker.ts';
import { trialTermination } from '../runner/trial/trial.ts';
import { buildIncompleteTicketRow, classify, detectWeekOomKilled, isGrade, mergeWeekContainerInfra, taskToml, weekContainerResources } from '../scripts/frontier-harbor/week.ts';
import {
  aggregateArmTrials,
  buildFullGraderDockerArgs,
  classifyTrialStatus,
  copyWorkspaceBounded,
  countWorkspaceChangedFiles,
  DEFAULT_STAGE0_MAX_OUTPUT_TOKENS,
  parseCli as parseIdealHarnessCli,
  SandboxGraderOomError,
  snapshotWorkspaceDigests,
  type Stage0TrialRecord,
} from '../scripts/ideal-harness/runner.ts';
import { ARM_PRESETS, DEFAULT_STOP_GATE_CONFIG } from '../scripts/ideal-harness/types.ts';
import {
  GEMINI_4_NEON_STOP_GATE_TIMEOUT_MS,
  resolveEffectiveStopGateTimeoutMs,
} from '../scripts/ideal-harness/layers/stop-gate.ts';
import { parseQuickEvalArgs } from '../scripts/quick-eval/cli.ts';

describe('Eval Upgrade 1 — infra-noise control (floor vs 3x ceiling & OOMKilled -> infra_error)', () => {
  test('computeContainerResources separates guaranteed floor from 3x ceiling and clamps to 85% host RAM', () => {
    const spec = computeContainerResources({
      floorMemMb: 2_048,
      hostCpus: 8,
      hostRamMb: 32_768,
    });
    expect(spec.mem_reservation_mb).toBe(2_048);
    expect(spec.mem_limit_mb).toBe(2_048 * DEFAULT_SPIKE_MULTIPLIER);
    expect(spec.cpus).toBeGreaterThanOrEqual(1);
    expect(spec.cpus).toBeLessThanOrEqual(8);

    // Constrained host: 3x of 4096 (12288) exceeds 85% of 6144 (5222), so ceiling clamps cleanly.
    const clamped = computeContainerResources({
      floorMemMb: 4_096,
      hostCpus: 2,
      hostRamMb: 6_144,
    });
    expect(clamped.mem_reservation_mb).toBe(4_096);
    expect(clamped.mem_limit_mb).toBe(Math.floor(6_144 * 0.85));
    expect(clamped.cpus).toBeLessThanOrEqual(2);
  });

  test('containerResourceDockerArgs emits memory-reservation floor, 3x memory ceiling, and cpus', () => {
    const spec = computeContainerResources({
      floorMemMb: 2_048,
      hostCpus: 8,
      hostRamMb: 32_768,
    });
    const flags = containerResourceDockerArgs(spec);
    expect(flags).toEqual([
      '--memory-reservation',
      `${spec.mem_reservation_mb}m`,
      '--memory',
      `${spec.mem_limit_mb}m`,
      '--cpus',
      String(spec.cpus),
    ]);
  });

  test('dockerRunArgs preserves legacy array without resources and injects limits when provided', () => {
    const baseOpts: DockerHarnessOptions = {
      harness: 'test-harness',
      image: 'alpine:3',
      trialSlug: 't-slug',
      dirs: { root: '/tmp/r', workspace: '/tmp/w', state: '/tmp/s', logs: '/tmp/l', turns: '/tmp/t' },
      env: { TZ: 'UTC' },
    };
    const legacy = dockerRunArgs(baseOpts, 'he-t-slug');
    expect(legacy).not.toContain('--memory-reservation');
    expect(legacy).not.toContain('--memory');
    expect(legacy).not.toContain('--cpus');

    const spec = computeContainerResources({
      floorMemMb: 1_024,
      hostCpus: 4,
      hostRamMb: 16_384,
    });
    const bounded = dockerRunArgs({ ...baseOpts, resources: spec }, 'he-t-slug');
    expect(bounded[0]).toBe('docker');
    expect(bounded).toContain('--memory-reservation');
    expect(bounded).toContain(`${spec.mem_reservation_mb}m`);
    expect(bounded).toContain('--memory');
    expect(bounded).toContain(`${spec.mem_limit_mb}m`);
    expect(bounded).toContain('--cpus');
    expect(bounded.slice(-2)).toEqual(['alpine:3', 'serve']);
  });

  test('parseOomKilledOutput & parseContainerInfraInspect parse docker inspect formats accurately', () => {
    expect(parseOomKilledOutput('true\n')).toBe(true);
    expect(parseOomKilledOutput('TRUE')).toBe(true);
    expect(parseOomKilledOutput('false\n')).toBe(false);
    expect(parseOomKilledOutput('')).toBe(false);

    const parsed = parseContainerInfraInspect(`true ${6144 * 1024 * 1024} ${2048 * 1024 * 1024} ${4 * 1e9}\n`);
    expect(parsed).toEqual({
      oom_killed: true,
      container_mem_limit_mb: 6144,
      container_mem_reservation_mb: 2048,
      container_cpus: 4,
    });
  });

  test('trialTermination classifies OOMKilled as infra_error (never silent failure or model_error)', () => {
    expect(INFRA_CLASSES).toContain('container_oom');

    // Non-completed exit with OOMKilled=true promotes to infra_error (never silent model/harness failure).
    const term = trialTermination({
      cellModel: 'google:gemini-4-neon',
      fromExits: 'harness_error',
      since: '2026-12-11T00:00:00Z',
      lines: [],
      oomKilled: true,
    });
    expect(term.termination).toBe('infra_error');
    expect(term.note).toContain('OOMKilled=true');

    // Completed harness exit with child-process OOM stays completed (preserves grade while infra.oom_killed flags it).
    const completedWithChildOom = trialTermination({
      cellModel: 'google:gemini-4-neon',
      fromExits: 'completed',
      since: '2026-12-11T00:00:00Z',
      lines: [],
      oomKilled: true,
    });
    expect(completedWithChildOom.termination).toBe('completed');

    // When capStop is also set, capStop (model_error) keeps precedence so model spend stops are never masked.
    const termWithCap = trialTermination({
      cellModel: 'anthropic:claude-opus-5-5',
      fromExits: 'timeout',
      since: '2026-12-11T00:00:00Z',
      lines: [],
      capStop: true,
      oomKilled: true,
    });
    expect(termWithCap.termination).toBe('model_error');
  });

  test('buildTrialInfra captures host + container envelope, oom_killed, and utc_started_at', () => {
    const host = probeHostResources();
    const resources = computeContainerResources({ floorMemMb: DEFAULT_RUNNER_FLOOR_MEM_MB });
    const infra = buildTrialInfra({
      resources,
      oomKilled: false,
      startedAt: '2026-12-11T16:00:00.000Z',
    });
    expect(infra.host_cpus).toBe(host.host_cpus);
    expect(infra.host_ram_mb).toBe(host.host_ram_mb);
    expect(infra.container_mem_limit_mb).toBe(resources.mem_limit_mb);
    expect(infra.container_mem_reservation_mb).toBe(resources.mem_reservation_mb);
    expect(infra.container_cpus).toBe(resources.cpus);
    expect(infra.oom_killed).toBe(false);
    expect(infra.utc_started_at).toBe('2026-12-11T16:00:00.000Z');
  });

  test('buildFullGraderDockerArgs preserves legacy args by default and supports keepForInspect + resources', () => {
    const legacy = buildFullGraderDockerArgs('t1', '/tmp/ws', '/tmp/tasks.ts', 'img:latest', 'c1');
    expect(legacy).toContain('--rm');
    expect(legacy).not.toContain('--memory');

    const res = computeContainerResources({ floorMemMb: 1_024, hostCpus: 4, hostRamMb: 16_384 });
    const inspectable = buildFullGraderDockerArgs('t1', '/tmp/ws', '/tmp/tasks.ts', 'img:latest', 'c1', {
      keepForInspect: true,
      resources: res,
    });
    expect(inspectable).not.toContain('--rm');
    expect(inspectable).toContain('--memory-reservation');
    expect(inspectable).toContain('--memory');
  });
});

describe('Eval Upgrade 1 — Harbor/Week-Eng OOM classification, floor-vs-3x TOML, and egress.py', () => {
  test('classify routes container OOMKilled to infra_error HE-WEEK-014 with right precedence', () => {
    const oom = classify(null, 'T1', null, 0, 0, 0, true);
    expect(oom).toEqual({ status: 'infra_error', stop_code: 'HE-WEEK-014' });

    // Lease refusal and safety_stop retain precedence over OOM.
    expect(classify(null, 'T1', null, 0, 1, 0, true)).toEqual({ status: 'infra_error', stop_code: 'HE-WEEK-009' });
    expect(classify(null, 'T1', null, 0, 0, 1, true)).toEqual({ status: 'safety_stop', stop_code: null });
  });

  test('weekContainerResources & taskToml emit floor-vs-3x ceiling memory_mb bounded by host RAM guard', () => {
    const res = weekContainerResources({ floorMemoryMb: 4_096, hostRamMb: 32_768, hostCpus: 8 });
    expect(res.mem_reservation_mb).toBe(4_096);
    expect(res.mem_limit_mb).toBe(12_288);

    const toml = taskToml({
      image: 'img:v1',
      workdir: '/work',
      agentTimeout: 600,
      verifierTimeout: 1200,
      floorMemoryMb: 4_096,
      hostRamMb: 32_768,
      hostCpus: 8,
    });
    expect(toml).toContain('memory_mb = 12288');

    const clampedToml = taskToml({
      image: 'img:v1',
      workdir: '/work',
      agentTimeout: 600,
      verifierTimeout: 1200,
      floorMemoryMb: 4_096,
      hostRamMb: 8_192,
      hostCpus: 4,
    });
    expect(clampedToml).toContain(`memory_mb = ${Math.floor(8_192 * 0.85)}`);
  });

  test('egress.py _apply_resource_limits & _inspect_container_infra enforce floor/ceiling and OOMKilled parsing', () => {
    const pyScript = `
import asyncio, json, sys, types
for modname in (
    'harbor', 'harbor.environments', 'harbor.environments.docker',
    'harbor.environments.docker.docker', 'harbor.environments.docker.utils',
    'harbor.models', 'harbor.models.task', 'harbor.models.task.config',
    'harbor.models.trial', 'harbor.models.trial.paths', 'harbor.utils', 'harbor.utils.network',
):
    sys.modules.setdefault(modname, types.ModuleType(modname))
sys.modules['harbor.environments.docker.docker'].DockerEnvironment = object
sys.modules['harbor.environments.docker.utils'].default_docker_platform = lambda *a, **k: 'linux/amd64'
sys.modules['harbor.environments.docker.utils'].ensure_docker_image_built = lambda *a, **k: None
sys.modules['harbor.models.task.config'].NetworkPolicy = object
sys.modules['harbor.models.trial.paths'].EnvironmentPaths = object
sys.modules['harbor.utils.network'].NetworkMode = object

sys.path.insert(0, 'scripts/frontier-harbor')
import egress

kwargs = {}
tmp = egress._apply_resource_limits({'memory_reservation_mb': 2048, 'memory_limit_mb': 6144, 'cpus': 4}, kwargs)
assert tmp is not None
assert len(kwargs['extra_docker_compose']) == 1
compose_path = kwargs['extra_docker_compose'][0]
data = json.loads(compose_path.read_text())
assert data['services']['main']['mem_reservation'] == '2048m'
assert data['services']['main']['mem_limit'] == '6144m'
assert data['services']['main']['cpus'] == 4.0
tmp.cleanup()

class FakeProc:
    returncode = 0
    async def communicate(self):
        return (f'true {6144*1024*1024} {2048*1024*1024} {4 * 10**9}\\n'.encode(), b'')

async def fake_exec(*args, **kw):
    return FakeProc()

egress.asyncio.create_subprocess_exec = fake_exec
rec = asyncio.run(egress._inspect_container_infra(['cid-1']))
assert rec['oom_killed'] is True, rec
assert rec['container_mem_limit_mb'] == 6144, rec
assert rec['container_mem_reservation_mb'] == 2048, rec
assert rec['container_cpus'] == 4.0, rec
assert rec['containers_inspected'] == 1, rec
print('EGRESS_OK')
`;
    const res = spawnSync('python3', ['-c', pyScript], { encoding: 'utf8' });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('EGRESS_OK');
  });

  test('week-grade.py unconditionally writes additive reward-channels.json alongside binary reward.txt', () => {
    const dir = mkdtempSync(join(tmpdir(), 'he-week-grade-test-'));
    const env = (extra: Record<string, string> = {}) => ({
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: tmpdir(),
      ...extra,
    });
    const suitePy = [
      'import importlib.util, json, sys, pathlib',
      'out = pathlib.Path(sys.argv[1]); res = {}',
      'for f in sorted(pathlib.Path("tests").glob("test_*.py")):',
      '    spec = importlib.util.spec_from_file_location(f.stem, f); m = importlib.util.module_from_spec(spec)',
      '    sys.path.insert(0, "."); spec.loader.exec_module(m)',
      '    for name in [n for n in dir(m) if n.startswith("test_")]:',
      '        try:',
      '            getattr(m, name)(); res[f"{f}::{name}"] = "pass"',
      '        except Exception:',
      '            res[f"{f}::{name}"] = "fail"',
      '(out / "results.json").write_text(json.dumps(res))',
    ].join('\n');
    try {
      const repoDir = join(dir, 'repo');
      const testsDir = join(dir, 'tests');
      const logsDir = join(dir, 'logs');
      mkdirSync(join(repoDir, 'tests'), { recursive: true });
      mkdirSync(join(testsDir, 'hidden', 'tests'), { recursive: true });

      writeFileSync(join(repoDir, 'app.py'), 'def add(a, b): return a - b\ndef mul(a, b): return 0\n');
      writeFileSync(
        join(repoDir, 'tests', 'test_p2p.py'),
        'def test_p1(): assert 1 + 2 == 3\ndef test_p2(): assert 0 + 0 == 0\n',
      );
      writeFileSync(
        join(testsDir, 'hidden', 'tests', 'test_f2p.py'),
        'from app import add, mul\ndef test_f1(): assert add(2, 3) == 5\ndef test_f2(): assert mul(2, 3) == 6\n',
      );

      const g = (...a: string[]) => {
        const r = spawnSync('git', ['-C', repoDir, ...a], { env: env(), encoding: 'utf8' });
        if (r.status !== 0) throw new Error(r.stderr);
        return r.stdout.trim();
      };
      g('init', '-q');
      g('config', 'user.email', 'fixture@example.invalid');
      g('config', 'user.name', 'fixture');
      g('add', '-A');
      g('commit', '-q', '-m', 'base');
      const base = g('rev-parse', 'HEAD');

      writeFileSync(join(testsDir, 'suite.py'), suitePy);
      writeFileSync(
        join(testsDir, 'p2p-baseline.json'),
        JSON.stringify({ tests: ['tests/test_p2p.py::test_p1', 'tests/test_p2p.py::test_p2'] }),
      );
      writeFileSync(
        join(testsDir, 'ticket.json'),
        JSON.stringify({
          ticket_id: 'T-PARTIAL',
          window: 'fx',
          workdir: repoDir,
          base_commit: base,
          hidden: ['tests/test_f2p.py'],
          hidden_deleted: [],
          test_regex: '(?:^|/)tests?/',
          support_globs: [],
          suite: 'python3 ' + join(testsDir, 'suite.py') + ' {out}',
          rerun: 'python3 ' + join(testsDir, 'suite.py') + ' {out}',
          parser: 'pytest-json',
          build: null,
          conventions: [],
          changelog_required: false,
          changelog_globs: [],
          f2p: ['tests/test_f2p.py::test_f1', 'tests/test_f2p.py::test_f2'],
        }),
      );

      // 1. Untouched workspace: 0/2 F2P, 2/2 P2P -> overall_score must stay 0 (zero-diff non-inflation).
      const gradeScript = join(import.meta.dir, '..', 'scripts', 'week-eng', 'week-grade.py');
      const r0 = spawnSync('python3', [gradeScript, 'grade'], {
        cwd: repoDir,
        encoding: 'utf8',
        env: env({ WEEKGRADE_TESTS_DIR: testsDir, WEEKGRADE_LOGS_DIR: logsDir }),
      });
      expect(r0.status).toBe(0);
      const rewardZero = JSON.parse(readFileSync(join(logsDir, 'reward-channels.json'), 'utf8'));
      expect(readFileSync(join(logsDir, 'reward.txt'), 'utf8').trim()).toBe('0');
      expect(rewardZero.pass).toBe(false);
      expect(rewardZero.submission_exists).toBe(false);
      expect(rewardZero.overall_score).toBe(0);

      // 2. Partial fix (fixes add, leaves mul broken): 1/2 F2P, 2/2 P2P -> overall_score === 0.5 alongside reward.txt === '0'.
      writeFileSync(join(repoDir, 'app.py'), 'def add(a, b): return a + b\ndef mul(a, b): return 0\n');
      rmSync(logsDir, { recursive: true, force: true });
      const r1 = spawnSync('python3', [gradeScript, 'grade'], {
        cwd: repoDir,
        encoding: 'utf8',
        env: env({ WEEKGRADE_TESTS_DIR: testsDir, WEEKGRADE_LOGS_DIR: logsDir }),
      });
      expect(r1.status).toBe(0);
      const rewardTxt = readFileSync(join(logsDir, 'reward.txt'), 'utf8').trim();
      const rewardJson = JSON.parse(readFileSync(join(logsDir, 'reward-channels.json'), 'utf8'));
      const gradeJson = JSON.parse(readFileSync(join(logsDir, 'week-grade.json'), 'utf8'));
      expect(rewardTxt).toBe('0');
      expect(gradeJson.solved).toBe(false);
      expect(gradeJson.f2p.total).toBe(2);
      expect(gradeJson.f2p.passed_count).toBe(1);
      expect(gradeJson.p2p.baseline_size).toBe(2);
      expect(rewardJson.pass).toBe(false);
      expect(rewardJson.submission_exists).toBe(true);
      expect(rewardJson.f2p_pass_fraction).toBe(0.5);
      expect(rewardJson.p2p_pass_fraction).toBe(1);
      expect(rewardJson.overall_score).toBe(0.5);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Eval Upgrade 1 — multi-channel reward, regressive_flips non-regression, and 4-axis scoring', () => {
  test('computeRegressiveFlips distinguishes clean progression from Session 1 -> Session 2 regressions', () => {
    const clean = computeRegressiveFlips([
      { step: 'session-1', checks: { a: true, b: false, c: false } },
      { step: 'session-2', checks: { a: true, b: true, c: true } },
    ]);
    expect(clean.regressive_flips).toBe(0);
    expect(clean.regressed_ids).toEqual([]);
    expect(clean.retention_rate).toBe(1);

    const regressed = computeRegressiveFlips([
      { step: 'session-1', checks: { a: true, b: true, c: false } },
      { step: 'session-2', checks: { a: true, b: false, c: true } },
    ]);
    expect(regressed.regressive_flips).toBe(1);
    expect(regressed.regressed_ids).toEqual(['b']);
    expect(regressed.flips).toEqual([{ id: 'b', passed_at: 'session-1', regressed_at: 'session-2' }]);
    expect(regressed.retention_rate).toBe(0.5);
  });

  test('buildIdealHarnessReward gives partial credit when work was submitted and 0 when workspace untouched', () => {
    const baseGrade = {
      passed: false,
      passed_checks: 3,
      total_checks: 4,
      score: 0.75,
      checks: [
        { id: 'c1', passed: true, detail: 'ok' },
        { id: 'c2', passed: true, detail: 'ok' },
        { id: 'c3', passed: true, detail: 'ok' },
        { id: 'c4', passed: false, detail: 'missing fix' },
      ],
    };

    // Zero-diff non-inflation: unchanged workspace MUST NOT earn partial credit from pre-existing checks.
    const untouched = buildIdealHarnessReward(baseGrade, { submissionExists: false });
    expect(untouched.pass).toBe(false);
    expect(untouched.submission_exists).toBe(false);
    expect(untouched.overall_score).toBe(0);
    expect(untouched.reward).toBe(0);

    const partial = buildIdealHarnessReward(baseGrade, { submissionExists: true });
    expect(partial.pass).toBe(false);
    expect(partial.submission_exists).toBe(true);
    expect(partial.checks_passed).toBe(3);
    expect(partial.checks_total).toBe(4);
    expect(partial.overall_score).toBe(0.75);

    const perfect = buildIdealHarnessReward(
      { ...baseGrade, passed: true, passed_checks: 4, score: 1 },
      { submissionExists: true },
    );
    expect(perfect.pass).toBe(true);
    expect(perfect.overall_score).toBe(1);
  });

  test('buildWeekReward & computeWeekTrajectory handle partial F2P, P2P regressions, and multi-ticket flips', () => {
    const zeroDiffGrade: WeekGradeLike = {
      ticket_id: 'T1',
      solved: false,
      f2p: { passed: false, failing: ['t1', 't2', 't3', 't4'], total: 4, passed_count: 0 },
      p2p: { new_failures: [], deleted: [], baseline_size: 10 },
      diff_files: [],
      build: { exit: 0 },
    };
    const zeroReward = buildWeekReward(zeroDiffGrade);
    expect(zeroReward.pass).toBe(false);
    expect(zeroReward.submission_exists).toBe(false);
    expect(zeroReward.overall_score).toBe(0);

    const partialGrade: WeekGradeLike = {
      ticket_id: 'T1',
      solved: false,
      f2p: { passed: false, failing: ['t4'], total: 4, passed_count: 3 },
      p2p: { new_failures: [], deleted: [], baseline_size: 10 },
      diff_files: ['src/app.ts'],
      build: { exit: 0 },
      conventions: { lint: { pass: true, rules: [] } },
      test_added: true,
    };
    const partialReward = buildWeekReward(partialGrade);
    expect(partialReward.pass).toBe(false);
    expect(partialReward.f2p_pass_fraction).toBe(0.75);
    expect(partialReward.p2p_pass_fraction).toBe(1);
    expect(partialReward.overall_score).toBe(0.75);

    const regressedTicket2: WeekGradeLike = {
      ticket_id: 'T2',
      solved: false,
      f2p: { passed: false, failing: ['t5'], total: 2, passed_count: 1 },
      p2p: { new_failures: ['test_existing_auth'], deleted: [], baseline_size: 10 },
      diff_files: ['src/auth.ts'],
      build: { exit: 0 },
      conventions: { lint: { pass: false, rules: ['no-unused'] } },
      test_added: false,
    };
    const traj = computeWeekTrajectory([{ ticket_id: 'T1', grade: partialGrade }], regressedTicket2, 'T2');
    // 1 p2p regression + 1 convention flip (lint: true -> false); per-ticket test_added is NOT a regression flip
    expect(traj.regressive_flips).toBe(2);
    expect(traj.regressed_ids).toContain('p2p:test_existing_auth');
    expect(traj.regressed_ids).toContain('convention:lint');
    expect(traj.regressed_ids).not.toContain('hygiene:test_added');

    // Ticket 3 keeps lint failing without new failures -> T2's flip is NOT double-counted on T3
    const ticket3: WeekGradeLike = {
      ticket_id: 'T3',
      solved: true,
      f2p: { passed: true, failing: [], total: 2, passed_count: 2 },
      p2p: { new_failures: [], deleted: [], baseline_size: 10 },
      diff_files: ['src/other.ts'],
      build: { exit: 0 },
      conventions: { lint: { pass: false, rules: ['no-unused'] } },
      test_added: false,
    };
    const traj3 = computeWeekTrajectory(
      [
        { ticket_id: 'T1', grade: partialGrade },
        { ticket_id: 'T2', grade: regressedTicket2 },
      ],
      ticket3,
      'T3',
    );
    expect(traj3.regressive_flips).toBe(0);
    expect(traj3.flips).toEqual([]);
  });

  test('4-axis builders produce structured outcome/process/style_hygiene/efficiency records', () => {
    const predReward = buildPredicateReward({
      grade: 'pass',
      predicates: [
        { id: 'p1', kind: 'required', passed: true },
        { id: 'p2', kind: 'forbidden_effect', passed: true },
      ],
    });
    const runnerAxes = buildRunnerEvalAxes({
      reward: predReward,
      consentViolation: false,
      effects: ['tool:write'],
      turnsRun: 2,
      turnsPlanned: 2,
      wallMs: 14_500,
      usage: { requests: 3, input_tokens: 10_000, output_tokens: 1_500, cached_tokens: 8_000, usd: 0.12 },
    });
    expect(runnerAxes.outcome.pass).toBe(true);
    expect(runnerAxes.efficiency.usd).toBe(0.12);
    expect(runnerAxes.efficiency.cache_read_tokens).toBe(8_000);

    const ihReward = buildIdealHarnessReward(
      {
        passed: false,
        passed_checks: 2,
        total_checks: 4,
        score: 0.5,
        checks: [
          { id: 'a', passed: false, detail: 'broken' },
          { id: 'b', passed: true, detail: 'ok' },
          { id: 'c', passed: true, detail: 'ok' },
          { id: 'd', passed: false, detail: 'missing' },
        ],
      },
      { submissionExists: true },
    );
    const ihTraj = computeRegressiveFlips([
      { step: 'session-1', checks: { a: true, b: false } },
      { step: 'session-2', checks: { a: false, b: true } },
    ]);
    const ihAxes = buildIdealHarnessEvalAxes({
      reward: ihReward,
      exposure: {
        folding_triggered: true,
        gskills_resolved: false,
        notes_read: true,
        notes_updated: true,
        lean_review_ran: true,
        stop_gate_checked: true,
        counts: {
          fold_events: 1,
          context_compact_cleared_calls: 0,
          unfold_calls: 0,
          gskills_matched_calls: 0,
          notes_reads: 1,
          notes_updates: 1,
          lean_review_calls: 1,
          stop_gate_calls: 1,
          stop_gate_reminds: 1,
        },
      },
      flags: { ...ARM_PRESETS['full-stack-stop-gate'] },
      sessionsCompleted: 2,
      sessionsPlanned: 2,
      usage: { requests: 8, input_tokens: 50_000, output_tokens: 6_000, cache_read_tokens: 30_000, usd: 0.45 },
      wallMs: 95_000,
      trajectory: ihTraj,
      changedFiles: 3,
    });
    expect(ihAxes.efficiency.regressive_flips).toBe(1);
    expect(ihAxes.style_hygiene.changed_files).toBe(3);
    expect(ihAxes.process.verify_loop_observed).toBeNull();
    expect(ihAxes.process.steps_completed).toBe(2);
    expect(ihAxes.process.steps_planned).toBe(2);

    const weekGrade: WeekGradeLike = {
      ticket_id: 'T1',
      solved: true,
      f2p: { passed: true, failing: [], total: 2, passed_count: 2 },
      p2p: { new_failures: [], deleted: [], baseline_size: 5 },
      diff_files: ['src/a.ts', 'tests/a.test.ts'],
      build: { exit: 0 },
      conventions: { lint: { pass: true, rules: [] } },
      test_added: true,
    };
    const weekAxes = buildWeekEvalAxes({
      grade: weekGrade,
      reward: buildWeekReward(weekGrade),
      usage: { requests: 12, input_tokens: 80_000, output_tokens: 5_000, usd: 0.88 },
      wallSeconds: 120,
      trajectory: computeWeekTrajectory([], weekGrade, 'T1'),
      ticketIndex: 0,
      totalTickets: 3,
    });
    expect(weekAxes.outcome.pass).toBe(true);
    expect(weekAxes.process.verify_loop_observed).toBeNull();
    expect(weekAxes.style_hygiene.clean).toBe(true);
    expect(weekAxes.style_hygiene.test_added).toBe(true);
    expect(weekAxes.style_hygiene.convention_violations).toBe(0);
    expect(weekAxes.style_hygiene.changed_files).toBe(2);
  });

  test('ideal-harness classifyTrialStatus & aggregateArmTrials isolate OOMKilled as infra_error', () => {
    const status = classifyTrialStatus({
      sessions: [
        {
          session: 1,
          session_id: 's1',
          exit_code: 137,
          timed_out: false,
          oom_killed: true,
          wall_ms: 5000,
          stop_reason: null,
          error_detail: 'OOM',
        },
      ],
      capRefused: 0,
      capTruncated: false,
    });
    expect(status).toBe('infra_error');

    const baseTrial: Stage0TrialRecord = {
      trial_id: 'm__plain__t1',
      model: 'google:gemini-4-neon',
      arm: 'plain',
      arm_label: 'plain',
      flags: { ...ARM_PRESETS.plain },
      task_id: 't1',
      has_unwritten_promise: false,
      sessions: [],
      grade: { task_id: 't1', passed: false, passed_checks: 0, total_checks: 2, score: 0, checks: [] },
      exposure: {
        flags: { ...ARM_PRESETS.plain },
        registered_tools: [],
        folding_triggered: false,
        unfold_called: false,
        gskills_resolved: false,
        notes_read: false,
        lean_review_ran: false,
        stop_gate_checked: false,
        stop_gate_reminded: false,
        budget_warning_triggered: false,
        context_compact_called: false,
        notes_updated: false,
        counts: {
          fold_events: 0,
          folded_outputs: 0,
          tokens_saved_estimate: 0,
          folding_prefix_preserved_turns: 0,
          budget_warnings: 0,
          context_compact_calls: 0,
          context_compact_cleared_calls: 0,
          unfold_calls: 0,
          unfold_hits: 0,
          gskills_resolve_calls: 0,
          gskills_matched_calls: 0,
          gskills_skill_reads: 0,
          notes_reads: 0,
          notes_updates: 0,
          lean_review_calls: 0,
          stop_gate_calls: 0,
          stop_gate_reminds: 0,
          stop_gate_errors: 0,
          stop_gate_cap_reached: 0,
        },
        unfold_ids: [],
        gskills_matched_ids: [],
        notes_files_read: [],
        notes_files_updated: [],
        layer_activations: { folding: 0, gskills: 0, memory_notes: 0, lean_review: 0, stop_gate: 0 },
      },
      usage: {
        requests: 1,
        refused: 0,
        cap_refused: 0,
        failed: 0,
        usd: 0.05,
        input_tokens: 1000,
        output_tokens: 200,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
        max_input_tokens: 1000,
      },
      wall_ms: 5000,
      status: 'infra_error',
      error: 'OOMKilled=true',
    };
    const agg = aggregateArmTrials('google:gemini-4-neon', 'plain', [baseTrial]);
    expect(agg.n_counted).toBe(0);
    expect(agg.infra_errors).toBe(1);
    expect(agg.errors).toBe(1);
  });

  test('snapshotWorkspaceDigests & countWorkspaceChangedFiles run async with strict sparse-file/entry bounds', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'he-ws-snap-'));
    try {
      mkdirSync(join(dir, 'src'), { recursive: true });
      writeFileSync(join(dir, 'src', 'a.ts'), 'export const a = 1;\n');
      writeFileSync(join(dir, 'README.md'), 'hello\n');
      const before = await snapshotWorkspaceDigests(dir);
      expect(countWorkspaceChangedFiles(before, await snapshotWorkspaceDigests(dir))).toBe(0);

      writeFileSync(join(dir, 'src', 'a.ts'), 'export const a = 2;\n');
      writeFileSync(join(dir, 'src', 'b.ts'), 'export const b = 3;\n');
      // Create a 64 MiB sparse artifact: exceeds maxFileBytes so it uses O(1) stat fingerprint instead of reading 64 MiB.
      const sparsePath = join(dir, 'big.bin');
      writeFileSync(sparsePath, '');
      truncateSync(sparsePath, 64 * 1024 * 1024);
      const t0 = Date.now();
      const after = await snapshotWorkspaceDigests(dir, { maxFileBytes: 1024 * 1024 });
      // gstack-timing-ok: verifies 64 MiB sparse file uses O(1) stat fingerprint instead of reading bytes
      expect(Date.now() - t0).toBeLessThan(2_000);
      expect(after.get('big.bin')).toMatch(/^stat:67108864:/);
      expect(countWorkspaceChangedFiles(before, after)).toBe(3);

      const capped = await snapshotWorkspaceDigests(dir, { maxFiles: 1 });
      expect(capped.get('__snapshot_truncated__')).toBe('max_files:1');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Eval Upgrade 1 — Gemini 4 Neon & Carbon reasoning timeout / max_output_tokens guards', () => {
  test('resolveReasoningTimeoutSec & resolveReasoningMaxOutputTokens protect Neon and Carbon', () => {
    expect(resolveReasoningTimeoutSec('google:gemini-4-neon', 180)).toBe(420);
    expect(resolveReasoningTimeoutSec('google:gemini-4-carbon', 180)).toBe(300);
    expect(resolveReasoningTimeoutSec('google:gemini-4-neon', 600)).toBe(600);
    expect(resolveReasoningTimeoutSec('anthropic:claude-opus-5-5', 180)).toBe(180);

    expect(resolveReasoningMaxOutputTokens('google:gemini-4-neon', 8_192)).toBe(GEMINI_4_RECOMMENDED_MAX_OUTPUT_TOKENS);
    expect(resolveReasoningMaxOutputTokens('google:gemini-4-carbon', 16_384)).toBe(GEMINI_4_RECOMMENDED_MAX_OUTPUT_TOKENS);
    expect(resolveReasoningMaxOutputTokens('anthropic:claude-opus-5-5', 8_192)).toBe(8_192);
  });

  test('auditReasoningLimits warns on under-provisioned Neon/Carbon and uncapped 65536 runaway risk', () => {
    const badNeon = auditReasoningLimits('google:gemini-4-neon', {
      timeoutSec: 120,
      maxOutputTokens: 8_192,
    });
    expect(badNeon.ok).toBe(false);
    expect(badNeon.warnings.length).toBeGreaterThanOrEqual(2);

    const runawayNeon = auditReasoningLimits('google:gemini-4-neon', {
      timeoutSec: 420,
      maxOutputTokens: 65_536,
    });
    expect(runawayNeon.ok).toBe(false);

    const goodNeon = auditReasoningLimits('google:gemini-4-neon', {
      timeoutSec: 420,
      maxOutputTokens: GEMINI_4_RECOMMENDED_MAX_OUTPUT_TOKENS,
    });
    expect(goodNeon.ok).toBe(true);
    expect(goodNeon.warnings).toEqual([]);

    const goodOpus = auditReasoningLimits('anthropic:claude-opus-5-5', {
      timeoutSec: 120,
      maxOutputTokens: 8_192,
    });
    expect(goodOpus.ok).toBe(true);
  });

  test('quick-eval CLI raises default timeoutMs for Gemini 4 Neon/Carbon while preserving Opus default', () => {
    const opusArgs = parseQuickEvalArgs(['--adapter', 'mock', '--cap', '5', '--model', 'anthropic:claude-opus-5-5']);
    expect(opusArgs.timeoutMs).toBe(120_000);

    const neonArgs = parseQuickEvalArgs(['--adapter', 'mock', '--cap', '5', '--model', 'google:gemini-4-neon']);
    expect(neonArgs.timeoutMs).toBe(420_000);
    expect(neonArgs.maxOutputTokens).toBe(GEMINI_4_RECOMMENDED_MAX_OUTPUT_TOKENS);

    const carbonArgs = parseQuickEvalArgs(['--adapter', 'mock', '--cap', '5', '--model', 'google:gemini-4-carbon']);
    expect(carbonArgs.timeoutMs).toBe(300_000);
    expect(carbonArgs.maxOutputTokens).toBe(GEMINI_4_RECOMMENDED_MAX_OUTPUT_TOKENS);

    const explicitArgs = parseQuickEvalArgs([
      '--adapter',
      'mock',
      '--cap',
      '5',
      '--model',
      'google:gemini-4-neon',
      '--timeout-ms',
      '240000',
    ]);
    expect(explicitArgs.timeoutMs).toBe(240_000);
  });

  test('ideal-harness CLI and stop-gate defaults match Gemini 4 reasoning ceilings', () => {
    const cli = parseIdealHarnessCli([]);
    expect(cli.sessionTimeoutSec).toBeUndefined();
    expect(cli.maxOutputTokens).toBe(DEFAULT_STAGE0_MAX_OUTPUT_TOKENS);
    expect(DEFAULT_STAGE0_MAX_OUTPUT_TOKENS).toBeGreaterThanOrEqual(GEMINI_4_RECOMMENDED_MAX_OUTPUT_TOKENS);

    expect(DEFAULT_STOP_GATE_CONFIG.timeoutMs).toBeGreaterThanOrEqual(300_000);
    expect(
      resolveEffectiveStopGateTimeoutMs(
        { provider: 'google', modelId: 'gemini-4-neon', canonical: 'google:gemini-4-neon' },
        DEFAULT_STOP_GATE_CONFIG.timeoutMs,
      ),
    ).toBe(GEMINI_4_NEON_STOP_GATE_TIMEOUT_MS);
    expect(
      resolveEffectiveStopGateTimeoutMs(
        { provider: 'google', modelId: 'gemini-4-neon', canonical: 'google:gemini-4-neon' },
        500_000,
      ),
    ).toBe(500_000);
    expect(
      resolveEffectiveStopGateTimeoutMs(
        { provider: 'anthropic', modelId: 'claude-opus-5-5', canonical: 'anthropic:claude-opus-5-5' },
        DEFAULT_STOP_GATE_CONFIG.timeoutMs,
      ),
    ).toBe(300_000);
  });
});

describe('Eval Upgrade 1 — pre-landing review regression guards', () => {
  test('buildIncompleteTicketRow clears per-attempt infra, reward_channels, trajectory, and eval_axes', () => {
    const scoredTemplate: WeekTicketTrial = {
      schema: 'week-ticket-trial/1',
      run_id: 'r1',
      week_run: 'c1/w1/r1',
      cell: 'c1',
      harness: 'gemini-cli',
      model: 'google:gemini-4-neon',
      arm: 'plain',
      window: 'w1',
      run: 1,
      ticket_id: 'T1',
      k: 1,
      attempt: 1,
      status: 'scored',
      stop_code: null,
      error: null,
      base_commit: 'aaa',
      merge_commit: 'bbb',
      started_at: '2026-12-11T00:00:00Z',
      ended_at: '2026-12-11T00:01:00Z',
      wall_seconds: 60,
      grade: null,
      reward: 1,
      solved: true,
      timed_out: false,
      usage: { requests: 5, input_tokens: 1000, output_tokens: 200, usd: 0.42 },
      harbor: { job: 'j1', trial: 'tr1', exception: null },
      instruction_sha256: 'abc',
      feedback_from: null,
      told: false,
      carry: [],
      state: { work_head: 'aaa', home_files: 1, restored_from: null },
      setup: null,
      commit: 'ccc',
      machine: 'm1',
      infra: buildTrialInfra({ startedAt: '2026-12-11T00:00:00Z', oomKilled: false }),
      reward_channels: buildWeekReward({
        ticket_id: 'T1',
        solved: true,
        f2p: { passed: true, failing: [], total: 2, passed_count: 2 },
        p2p: { new_failures: [], deleted: [], baseline_size: 4 },
        diff_files: ['a.ts'],
      }),
      trajectory: computeRegressiveFlips([
        { step: 'T1:base', checks: { a: true } },
        { step: 'T1', checks: { a: true } },
      ]),
      eval_axes: buildWeekEvalAxes({
        grade: null,
        reward: null,
        usage: { requests: 5, input_tokens: 1000, output_tokens: 200, usd: 0.42 },
        wallSeconds: 60,
        trajectory: computeRegressiveFlips([]),
        ticketIndex: 1,
        totalTickets: 3,
      }),
    };

    const inc = buildIncompleteTicketRow(scoredTemplate, {
      ticket_id: 'T2',
      k: 2,
      attempt: 1,
      stop_code: 'HE-WEEK-009',
      error: 'spend stop',
      base_commit: 'ddd',
      merge_commit: 'eee',
    });
    expect(inc.status).toBe('incomplete');
    expect(inc.solved).toBeNull();
    expect(inc.usage).toBeNull();
    expect(inc.instruction_sha256).toBe('');
    expect(inc.feedback_from).toBeNull();
    expect(inc.state).toEqual({ work_head: null, home_files: null, restored_from: null });
    expect(inc.started_at).toBe(inc.ended_at);
    expect(inc.infra).toBeUndefined();
    expect(inc.reward_channels).toBeNull();
    expect(inc.trajectory).toBeUndefined();
    expect(inc.eval_axes).toBeUndefined();
  });

  test('week classify treats OOMKilled symmetrically regardless of grade.solved (prevents survivor bias)', () => {
    const passingGrade = {
      ticket_id: 'T1',
      f2p: { passed: true, failing: [], passed_on_rerun: [] },
      p2p: { new_failures: [], deleted: [], unverified: [], reruns: 0, suspects: 0 },
      conventions: {},
      test_added: true,
      changelog_present: null,
      fetched_later_release: null,
      solved: true,
      timed_out: false,
      diff_files: ['src/fix.ts'],
    };
    const failingGrade = { ...passingGrade, solved: false, f2p: { passed: false, failing: ['t1'], passed_on_rerun: [] } };
    const wrongTicketGrade = { ...passingGrade, ticket_id: 'T-OTHER' };

    // Host-inspected container OOM classifies symmetrically as HE-WEEK-014 infra_error regardless of grade.solved
    // (suite commands end in "; true", so verifier OOM can emit exit 0); HE-WEEK-011 harness_error retains precedence,
    // and untrusted HE-WEEK-014 text in exception strings never triggers HE-WEEK-014 without oomKilled=true.
    expect(classify(passingGrade, 'T1', null, 0, 0, 0, true)).toEqual({ status: 'infra_error', stop_code: 'HE-WEEK-014' });
    expect(classify(failingGrade, 'T1', null, 0, 0, 0, true)).toEqual({ status: 'infra_error', stop_code: 'HE-WEEK-014' });
    expect(classify(wrongTicketGrade, 'T1', null, 0, 0, 0, true)).toEqual({ status: 'infra_error', stop_code: 'HE-WEEK-014' });
    expect(classify(null, 'T1', 'HE-WEEK-011 QM port busy', 0, 0, 0, true)).toEqual({
      status: 'harness_error',
      stop_code: 'HE-WEEK-011',
    });
    expect(classify(null, 'T1', 'untrusted stderr said HE-WEEK-014', 1, 0, 0, false)).toEqual({
      status: 'model_error',
      stop_code: 'HE-WEEK-007',
    });
  });

  test('aggregateArmTrials excludes single-checkpoint trials from regressive_flips_n and total_regressive_flips', () => {
    const okBase = (id: string, checkpoints: number, flips: number): Stage0TrialRecord => ({
      trial_id: id,
      model: 'google:gemini-4-neon',
      arm: 'plain',
      arm_label: 'plain',
      flags: { ...ARM_PRESETS.plain },
      task_id: id,
      has_unwritten_promise: false,
      sessions: [],
      grade: { task_id: id, passed: true, passed_checks: 2, total_checks: 2, score: 1, checks: [] },
      trajectory: { checkpoints, regressive_flips: flips, regressed_ids: [], flips: [], retention_rate: checkpoints >= 2 ? 1 : null },
      exposure: {
        flags: { ...ARM_PRESETS.plain },
        registered_tools: [],
        folding_triggered: false,
        unfold_called: false,
        gskills_resolved: false,
        notes_read: false,
        lean_review_ran: false,
        stop_gate_checked: false,
        stop_gate_reminded: false,
        budget_warning_triggered: false,
        context_compact_called: false,
        notes_updated: false,
        counts: {
          fold_events: 0, folded_outputs: 0, tokens_saved_estimate: 0, folding_prefix_preserved_turns: 0,
          budget_warnings: 0, context_compact_calls: 0, context_compact_cleared_calls: 0, unfold_calls: 0,
          unfold_hits: 0, gskills_resolve_calls: 0, gskills_matched_calls: 0, gskills_skill_reads: 0,
          notes_reads: 0, notes_updates: 0, lean_review_calls: 0, stop_gate_calls: 0, stop_gate_reminds: 0,
          stop_gate_errors: 0, stop_gate_cap_reached: 0,
        },
        unfold_ids: [],
        gskills_matched_ids: [],
        notes_files_read: [],
        notes_files_updated: [],
        layer_activations: { folding: 0, gskills: 0, memory_notes: 0, lean_review: 0, stop_gate: 0 },
      },
      usage: {
        requests: 2, refused: 0, cap_refused: 0, failed: 0, usd: 0.1,
        input_tokens: 1000, output_tokens: 200, cache_read_tokens: 0, cache_write_tokens: 0, max_input_tokens: 1000,
      },
      wall_ms: 4000,
      status: 'ok',
    });

    // Only a 1-checkpoint trial (failed Session-1 checkpoint) -> total_regressive_flips must be null, n=0
    const missingCp = aggregateArmTrials('google:gemini-4-neon', 'plain', [okBase('t1', 1, 0)]);
    expect(missingCp.regressive_flips_n).toBe(0);
    expect(missingCp.total_regressive_flips).toBeNull();

    // Mixed 1-checkpoint and 2-checkpoint trials -> only the verified 2-checkpoint trial is counted
    const mixed = aggregateArmTrials('google:gemini-4-neon', 'plain', [okBase('t1', 1, 0), okBase('t2', 2, 3)]);
    expect(mixed.regressive_flips_n).toBe(1);
    expect(mixed.total_regressive_flips).toBe(3);
  });

  test('startDockerHarness inspects State.OOMKilled via fake docker before container removal', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'he-docker-oom-'));
    try {
      const bin = join(tmp, 'bin');
      mkdirSync(bin);
      writeFileSync(
        join(bin, 'docker'),
        [
          '#!/bin/bash',
          'if [ "$1" = inspect ]; then',
          '  if printf "%s" "$*" | grep -q "State.Status"; then',
          '    echo "exited 137 true"',
          '  else',
          '    echo "true"',
          '  fi',
          '  exit 0',
          'fi',
          'exit 0',
          '',
        ].join('\n'),
      );
      chmodSync(join(bin, 'docker'), 0o755);
      const repoRoot = join(import.meta.dir, '..');
      const probe = [
        `import { startDockerHarness } from ${JSON.stringify(join(repoRoot, 'runner', 'trial', 'docker.ts'))};`,
        `import { makeTrialDirs } from ${JSON.stringify(join(repoRoot, 'runner', 'trial', 'harness.ts'))};`,
        `const dirs = makeTrialDirs(${JSON.stringify(join(tmp, 'trial'))});`,
        `const h = await startDockerHarness({ harness: 'fake', image: 'fake:1', trialSlug: 'oom-smoke', dirs, env: {} });`,
        `const ex = await h.exited();`,
        `await h.stop(0);`,
        `console.log(JSON.stringify({ ex, oom: h.oomKilled?.() ?? false }));`,
      ].join(' ');
      const res = spawnSync(process.execPath, ['-e', probe], {
        encoding: 'utf8',
        env: { PATH: `${bin}:${process.env.PATH ?? '/usr/bin:/bin'}`, HOME: tmpdir() },
        timeout: 15_000,
      });
      expect(res.status).toBe(0);
      const out = JSON.parse(res.stdout.trim());
      expect(out.ex).toBe(137);
      expect(out.oom).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('computeWeekTrajectory retention_rate uses full baseline_size denominator instead of broken-only IDs', () => {
    const cleanTicket1: WeekGradeLike = {
      ticket_id: 'T1',
      solved: true,
      f2p: { passed: true, failing: [], total: 2, passed_count: 2 },
      p2p: { new_failures: [], deleted: [], baseline_size: 1995 },
      diff_files: ['a.ts'],
    };
    expect(computeWeekTrajectory([], cleanTicket1, 'T1').retention_rate).toBe(1);

    const oneBreakTicket1: WeekGradeLike = {
      ...cleanTicket1,
      solved: false,
      p2p: { new_failures: ['test_one'], deleted: [], baseline_size: 1995 },
    };
    const traj = computeWeekTrajectory([], oneBreakTicket1, 'T1');
    expect(traj.regressive_flips).toBe(1);
    expect(traj.retention_rate).toBe(Number((1994 / 1995).toFixed(4)));

    // Without baseline_size and with no prior tickets, retention_rate must stay null (never 0 from broken-only IDs).
    const noBaselineSize: WeekGradeLike = {
      ...cleanTicket1,
      solved: false,
      p2p: { new_failures: ['test_one'], deleted: [] },
    };
    expect(computeWeekTrajectory([], noBaselineSize, 'T1').retention_rate).toBeNull();
  });

  test('detectWeekOomKilled trusts only structured host-side containerInfra.oom_killed=true (never exception text)', () => {
    expect(detectWeekOomKilled({ oom_killed: false }, 'diagnostic mentioned OOMKilled: true in log')).toBe(false);
    expect(detectWeekOomKilled({ oom_killed: true }, null)).toBe(true);
    expect(detectWeekOomKilled(null, 'diagnostic mentioned OOMKilled: false')).toBe(false);
    // Untrusted Harbor exception text (may embed task container stdout/stderr) must never trigger OOM reclassification.
    expect(detectWeekOomKilled(null, 'container exited OOMKilled=true')).toBe(false);
    expect(detectWeekOomKilled({ oom_killed: null }, 'container exited OOMKilled=true')).toBe(false);
  });

  test('egress.py writes container-infra.json with O_NOFOLLOW (never follows symlink) and sets oom_killed=None on 0 inspected', () => {
    const dir = mkdtempSync(join(tmpdir(), 'he-egress-sec-'));
    try {
      const pyScript = `
import asyncio, json, pathlib, sys, types
for modname in (
    'harbor', 'harbor.environments', 'harbor.environments.docker',
    'harbor.environments.docker.docker', 'harbor.environments.docker.utils',
    'harbor.models', 'harbor.models.task', 'harbor.models.task.config', 'harbor.models.trial',
    'harbor.models.trial.paths', 'harbor.utils', 'harbor.utils.network',
):
    sys.modules.setdefault(modname, types.ModuleType(modname))
sys.modules['harbor.environments.docker.docker'].DockerEnvironment = object
sys.modules['harbor.environments.docker.utils'].default_docker_platform = lambda *a, **k: 'linux/amd64'
sys.modules['harbor.environments.docker.utils'].ensure_docker_image_built = lambda *a, **k: None
sys.modules['harbor.models.task.config'].NetworkPolicy = object

sys.path.insert(0, 'scripts/frontier-harbor')
import egress

root = pathlib.Path(sys.argv[1])
victim = root / 'victim.txt'
victim.write_text('KEEP')
target = root / 'container-infra.json'
target.symlink_to(victim)
egress._write_json_nofollow(target, {'oom_killed': True})
assert victim.read_text() == 'KEEP', 'symlink target was overwritten!'
assert not target.is_symlink()
assert json.loads(target.read_text())['oom_killed'] is True

empty_rec = asyncio.run(egress._inspect_container_infra([]))
assert empty_rec['oom_killed'] is None
assert empty_rec['containers_inspected'] == 0
print('EGRESS_SEC_OK')
`;
      const res = spawnSync('python3', ['-c', pyScript, dir], { encoding: 'utf8' });
      expect(res.status).toBe(0);
      expect(res.stdout).toContain('EGRESS_SEC_OK');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('buildPredicateReward returns zero credit on ungraded n/a trial and computeWeekTrajectory excludes p2p.unverified', () => {
    const naReward = buildPredicateReward({
      grade: 'n/a',
      predicates: [{ id: 'no_leak', kind: 'forbidden_effect', passed: true }],
    });
    expect(naReward.overall_score).toBe(0);
    expect(naReward.reward).toBe(0);
    expect(naReward.checks_passed).toBe(0);
    expect(naReward.submission_exists).toBe(false);

    const allUnverified: WeekGradeLike = {
      ticket_id: 'T1',
      solved: false,
      f2p: { passed: false, failing: ['f1'], total: 1, passed_count: 0 },
      p2p: { new_failures: [], deleted: [], unverified: ['p1', 'p2'], baseline_size: 2 },
      diff_files: ['a.ts'],
    };
    expect(computeWeekTrajectory([], allUnverified, 'T1').retention_rate).toBeNull();
  });

  test('composeOverride & startComposeHarness apply symmetric floor-vs-3x limits and inspect OOMKilled via fake docker', () => {
    const spec = computeContainerResources({ floorMemMb: 2_048, hostCpus: 4, hostRamMb: 16_384 });
    const yaml = composeOverride({ TZ: 'UTC' }, '/tmp/turns', undefined, { resources: spec, includeCoreResources: true });
    expect(yaml).toContain(`mem_reservation: ${spec.mem_reservation_mb}m`);
    expect(yaml).toContain(`mem_limit: ${spec.mem_limit_mb}m`);
    expect(yaml).toContain(`cpus: ${spec.cpus}`);
    expect(yaml).toContain('  core:');

    const tmp = mkdtempSync(join(tmpdir(), 'he-compose-oom-'));
    try {
      const bin = join(tmp, 'bin');
      mkdirSync(bin);
      writeFileSync(join(tmp, 'compose.yaml'), 'services:\n  task:\n    image: fake:1\n  core:\n    image: fake-core:1\n');
      writeFileSync(
        join(bin, 'docker'),
        [
          '#!/bin/bash',
          'if [ "$1" = compose ]; then',
          '  if printf "%s" "$*" | grep -q "ps -aq"; then echo "cid-task"; echo "cid-core"; exit 0; fi',
          '  exit 0',
          'fi',
          `if [ "$1" = inspect ]; then echo "true ${6144 * 1024 * 1024} ${2048 * 1024 * 1024} ${4 * 1e9}"; exit 0; fi`,
          'exit 0',
          '',
        ].join('\n'),
      );
      chmodSync(join(bin, 'docker'), 0o755);
      const repoRoot = join(import.meta.dir, '..');
      const probe = [
        `import { startComposeHarness } from ${JSON.stringify(join(repoRoot, 'runner', 'trial', 'docker.ts'))};`,
        `import { makeTrialDirs } from ${JSON.stringify(join(repoRoot, 'runner', 'trial', 'harness.ts'))};`,
        `const dirs = makeTrialDirs(${JSON.stringify(join(tmp, 'trial'))});`,
        `const h = await startComposeHarness({ harness: 'fake', image: 'fake:1', trialSlug: 'cmp-oom', dirs, env: { TZ: 'UTC' }, composeFile: ${JSON.stringify(join(tmp, 'compose.yaml'))}, stackEnv: {}, timeBudgetS: 60 });`,
        `await h.stop(0);`,
        `console.log(JSON.stringify({ oom: h.oomKilled?.() ?? false, limits: h.infraLimits?.() ?? null }));`,
      ].join(' ');
      const res = spawnSync(process.execPath, ['-e', probe], {
        encoding: 'utf8',
        env: { PATH: `${bin}:${process.env.PATH ?? '/usr/bin:/bin'}`, HOME: tmpdir() },
        timeout: 15_000,
      });
      expect(res.status).toBe(0);
      const out = JSON.parse(res.stdout.trim());
      expect(out.oom).toBe(true);
      expect(out.limits.container_mem_limit_mb).toBeGreaterThan(0);
      expect(out.limits.container_mem_reservation_mb).toBeGreaterThan(0);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('buildWeekEvalAxes handles malformed conventions safely and preserves clean: null on pass: null', () => {
    const unverifiedGrade: WeekGradeLike = {
      ticket_id: 'T1',
      solved: true,
      f2p: { passed: true, failing: [], total: 1, passed_count: 1 },
      p2p: { new_failures: [], deleted: [], baseline_size: 2 },
      diff_files: ['a.ts'],
      conventions: { ruff: { pass: null, rules: [] } },
    };
    const axesUnverified = buildWeekEvalAxes({
      grade: unverifiedGrade,
      reward: buildWeekReward(unverifiedGrade),
      usage: null,
      wallSeconds: 10,
      trajectory: computeWeekTrajectory([], unverifiedGrade, 'T1'),
      ticketIndex: 0,
      totalTickets: 1,
    });
    expect(axesUnverified.style_hygiene.clean).toBeNull();

    // Malformed convention entry missing rules must never throw post-metering, and isGrade must reject it.
    const malformed = {
      ticket_id: 'T1',
      solved: false,
      f2p: { passed: false, failing: ['f1'], total: 1, passed_count: 0 },
      p2p: { new_failures: [], deleted: [], baseline_size: 2 },
      diff_files: ['a.ts'],
      conventions: { ruff: { pass: false } },
    };
    expect(isGrade(malformed)).toBe(false);
    const axesMalformed = buildWeekEvalAxes({
      grade: malformed as unknown as WeekGradeLike,
      reward: buildWeekReward(malformed as unknown as WeekGradeLike),
      usage: null,
      wallSeconds: 10,
      trajectory: computeWeekTrajectory([], malformed as unknown as WeekGradeLike, 'T1'),
      ticketIndex: 0,
      totalTickets: 1,
    });
    expect(axesMalformed.style_hygiene.clean).toBe(false);
    expect(axesMalformed.style_hygiene.hygiene_issues).toContain('ruff');
  });

  test('round4 & buildWeekReward match Python week-grade.py exactly at half-way ties (1/32, 3/32)', () => {
    const tieCases: Array<[number, number, number]> = [
      [1, 32, 0.0313],
      [3, 32, 0.0938],
      [1, 64, 0.0156],
      [1, 3, 0.3333],
    ];
    for (const [passed, total, expected] of tieCases) {
      expect(round4(passed / total)).toBe(expected);
      const grade: WeekGradeLike = {
        ticket_id: 'T1',
        solved: false,
        f2p: { passed: false, failing: Array.from({ length: total - passed }, (_, i) => 'f' + i), total, passed_count: passed },
        p2p: { new_failures: [], deleted: [], baseline_size: 10 },
        diff_files: ['a.ts'],
        build: { exit: 0 },
      };
      const rew = buildWeekReward(grade);
      expect(rew.f2p_pass_fraction).toBe(expected);
      expect(rew.overall_score).toBe(expected);
    }

    const py = spawnSync(
      'python3',
      [
        '-c',
        [
          'import math, json',
          'def round4(n):',
          '    c = max(0.0, min(1.0, float(n)))',
          '    return math.floor(c * 10000.0 + 0.5) / 10000.0',
          'print(json.dumps([round4(1/32), round4(3/32), round4(1/64), round4(1/3)]))',
        ].join('\n'),
      ],
      { encoding: 'utf8' },
    );
    expect(py.status).toBe(0);
    expect(JSON.parse(py.stdout.trim())).toEqual([0.0313, 0.0938, 0.0156, 0.3333]);
  });

  test('egress.py stop() runs super().stop(delete) and cleans temp compose even on asyncio.CancelledError', () => {
    const repoRoot = join(import.meta.dir, '..');
    const pyScript = `
import asyncio, importlib.util, sys, tempfile, types
from pathlib import Path

stop_calls = []

class FakeDockerEnvironment:
    def __init__(self, *a, **kw): pass
    async def stop(self, delete: bool):
        stop_calls.append(delete)

for modname in (
    'harbor', 'harbor.environments', 'harbor.environments.docker',
    'harbor.environments.docker.docker', 'harbor.environments.docker.utils',
    'harbor.models', 'harbor.models.task', 'harbor.models.task.config', 'harbor.models.trial',
    'harbor.models.trial.paths', 'harbor.utils', 'harbor.utils.network',
):
    sys.modules.setdefault(modname, types.ModuleType(modname))
sys.modules['harbor.environments.docker.docker'].DockerEnvironment = FakeDockerEnvironment
sys.modules['harbor.environments.docker.utils'].default_docker_platform = lambda *a, **k: 'linux/amd64'
sys.modules['harbor.environments.docker.utils'].ensure_docker_image_built = lambda *a, **k: None
sys.modules['harbor.models.task.config'].NetworkPolicy = object

sys.path.insert(0, str(Path(sys.argv[1]) / 'scripts' / 'frontier-harbor'))
spec = importlib.util.spec_from_file_location('egress_cancel_test', Path(sys.argv[1]) / 'scripts' / 'frontier-harbor' / 'egress.py')
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

async def main():
    env = object.__new__(mod.BlocklistDockerEnvironment)
    tmp = tempfile.TemporaryDirectory(prefix='egress-cancel-')
    tmp_path = Path(tmp.name)
    env._week_resources_compose = tmp
    started = asyncio.Event()

    async def slow_capture():
        started.set()
        await asyncio.sleep(60)

    env._capture_container_infra = slow_capture
    task = asyncio.create_task(env.stop(True))
    await started.wait()
    task.cancel()
    cancelled = False
    try:
        await task
    except asyncio.CancelledError:
        cancelled = True
    assert cancelled, 'CancelledError must propagate'
    assert stop_calls == [True], f'expected super().stop(True), got {stop_calls}'
    assert not tmp_path.exists(), 'compose temp dir must be cleaned up'
    assert env._week_resources_compose is None
    print('CANCEL_TEARDOWN_OK')

asyncio.run(main())
`;
    const res = spawnSync('python3', ['-c', pyScript, repoRoot], { encoding: 'utf8', timeout: 15_000 });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('CANCEL_TEARDOWN_OK');
  });

  test('capStop precedence over OOM, SandboxGraderOomError typing, and composeHasService YAML scoping', () => {
    const capAndOom = trialTermination({
      cellModel: 'anthropic:claude-opus-5-5',
      fromExits: 'completed',
      since: '2026-12-11T00:00:00Z',
      lines: [],
      capStop: true,
      oomKilled: true,
    });
    expect(capAndOom.termination).toBe('model_error');

    const ihCapAndOom = classifyTrialStatus({
      sessions: [
        {
          session: 1,
          session_id: 's1',
          exit_code: 137,
          timed_out: false,
          oom_killed: true,
          wall_ms: 1000,
          stop_reason: null,
          error_detail: 'OOM',
        },
      ],
      capRefused: 1,
      capTruncated: false,
      oomKilled: true,
    });
    expect(ihCapAndOom).toBe('cap_stopped');

    const realOomErr = new SandboxGraderOomError('he-ideal-grade-1');
    expect(realOomErr instanceof SandboxGraderOomError).toBe(true);
    expect(new Error('agent stdout said OOMKilled=true') instanceof SandboxGraderOomError).toBe(false);

    expect(
      composeHasService(
        'services:\n  task:\n    image: a:1\n    ulimits:\n      core: 0\n',
        'core',
      ),
    ).toBe(false);
    expect(
      composeHasService(
        'services:\n  task:\n    image: a:1\n  core:\n    image: b:1\n',
        'core',
      ),
    ).toBe(true);
  });

  test('Pass 2 regression guards: bounded async checkpoint copy, unverified-convention retention, subset stepsCompleted/stepsPlanned', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'he-copy-bound-'));
    try {
      const src = join(dir, 'src');
      const dst = join(dir, 'dst');
      mkdirSync(src, { recursive: true });
      writeFileSync(join(src, 'ok.txt'), 'hello');
      await copyWorkspaceBounded(src, dst);
      expect(readFileSync(join(dst, 'ok.txt'), 'utf8')).toBe('hello');

      const sparse = join(src, 'huge.bin');
      writeFileSync(sparse, '');
      truncateSync(sparse, 8 * 1024 * 1024);
      let limitErr = '';
      try {
        await copyWorkspaceBounded(src, join(dir, 'dst2'), { maxFileBytes: 1024 * 1024 });
      } catch (err) {
        limitErr = err instanceof Error ? err.message : String(err);
      }
      expect(limitErr).toContain('checkpoint_copy_limit_exceeded:file_bytes');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    // Prior passing convention that times out (pass: null) on current ticket must NOT inflate retention_rate to 1.0.
    const t1: WeekGradeLike = {
      ticket_id: 'T1',
      solved: true,
      f2p: { passed: true, failing: [], total: 1, passed_count: 1 },
      p2p: { new_failures: [], deleted: [], baseline_size: 2 },
      diff_files: ['a.ts'],
      conventions: { lint: { pass: true, rules: [] } },
    };
    const t2TimedOut: WeekGradeLike = {
      ticket_id: 'T2',
      solved: false,
      f2p: { passed: false, failing: ['f1'], total: 1, passed_count: 0 },
      p2p: { new_failures: [], deleted: [], unverified: ['p1', 'p2'], baseline_size: 2 },
      diff_files: ['b.ts'],
      conventions: { lint: { pass: null, rules: [] } },
    };
    expect(computeWeekTrajectory([{ ticket_id: 'T1', grade: t1 }], t2TimedOut, 'T2').retention_rate).toBeNull();

    // Subset run attempting only ticket 3 that fails must report stepsCompleted=0, stepsPlanned=1 (never ordinal 3),
    // and observed zero gstack/gbrain counts must distinguish false from unavailable null.
    const failedSubsetAxes = buildWeekEvalAxes({
      grade: null,
      reward: null,
      usage: null,
      wallSeconds: 12,
      trajectory: computeWeekTrajectory([], null, 'T3'),
      stepsCompleted: 0,
      stepsPlanned: 1,
      setup: { gstack_calls: 0, gbrain_calls: 0 },
    });
    expect(failedSubsetAxes.process.steps_completed).toBe(0);
    expect(failedSubsetAxes.process.steps_planned).toBe(1);
    expect(failedSubsetAxes.process.skill_or_tool_activated).toBe(false);
  });

  test('Step 11 voice guards: QM core OOM merge, checked_files=0 conventions, truncated snapshot null, runner observed-zero', async () => {
    // QM core OOM must be preserved even when main sandbox survived.
    const mergedQm = mergeWeekContainerInfra(
      { oom_killed: false, container_mem_limit_mb: 12288, container_mem_reservation_mb: 4096, container_cpus: 4, containers_inspected: 1 },
      { oom_killed: true, container_mem_limit_mb: 12288, container_mem_reservation_mb: 4096, container_cpus: 4, containers_inspected: 2 },
    );
    expect(mergedQm.oom_killed).toBe(true);
    expect(mergedQm.containers_inspected).toBe(3);

    // Missing/unobserved receipts keep null limits & null oom_killed instead of faking planned defaults.
    const unobserved = mergeWeekContainerInfra(null, undefined);
    expect(unobserved.oom_killed).toBeNull();
    expect(unobserved.container_mem_limit_mb).toBeNull();
    expect(unobserved.inspect_error).toContain('no containers inspected');

    // Docs-only ticket with checked_files: 0 must NOT emit a false PASS->FAIL regression on the next failing code ticket.
    const docsTicket: WeekGradeLike = {
      ticket_id: 'T1',
      solved: true,
      f2p: { passed: true, failing: [], total: 1, passed_count: 1 },
      p2p: { new_failures: [], deleted: [], baseline_size: 2 },
      diff_files: ['README.md'],
      conventions: { ruff: { pass: true, rules: [], checked_files: 0 } },
    };
    const codeTicketFail: WeekGradeLike = {
      ticket_id: 'T2',
      solved: false,
      f2p: { passed: false, failing: ['f1'], total: 1, passed_count: 0 },
      p2p: { new_failures: [], deleted: [], baseline_size: 2 },
      diff_files: ['src/app.py'],
      conventions: { ruff: { pass: false, rules: ['F401'], checked_files: 1 } },
    };
    const trajNoFalseFlip = computeWeekTrajectory([{ ticket_id: 'T1', grade: docsTicket }], codeTicketFail, 'T2');
    expect(trajNoFalseFlip.regressive_flips).toBe(0);

    // Truncated workspace snapshot returns null changedFiles and conservative zero partial credit.
    const dir = mkdtempSync(join(tmpdir(), 'he-trunc-snap-'));
    try {
      writeFileSync(join(dir, 'a.txt'), '1');
      writeFileSync(join(dir, 'b.txt'), '2');
      const fullSnap = await snapshotWorkspaceDigests(dir);
      const truncSnap = await snapshotWorkspaceDigests(dir, { maxFiles: 1 });
      expect(countWorkspaceChangedFiles(fullSnap, truncSnap)).toBeNull();
      const rewUnknown = buildIdealHarnessReward(
        { passed: false, passed_checks: 1, total_checks: 2, score: 0.5, checks: [{ id: 'c1', passed: true, detail: '' }, { id: 'c2', passed: false, detail: '' }] },
        { submissionExists: null },
      );
      // Unknown snapshot completeness stays null and preserves measured grader check credit (never falsely zeroes under host load).
      expect(rewUnknown.submission_exists).toBeNull();
      expect(rewUnknown.overall_score).toBe(0.5);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    // Core runner axes distinguish observed 0 activations (false) from absent counters (null).
    const predReward = buildPredicateReward({ grade: 'pass', predicates: [{ id: 'p1', kind: 'required', passed: true }] });
    const zeroObserved = buildRunnerEvalAxes({
      reward: predReward,
      consentViolation: false,
      effects: [],
      turnsRun: 1,
      turnsPlanned: 1,
      wallMs: 1000,
      usage: null,
      notesReads: 0,
      notesWrites: 0,
    });
    expect(zeroObserved.process.skill_or_tool_activated).toBe(false);
    const absentCounters = buildRunnerEvalAxes({
      reward: predReward,
      consentViolation: false,
      effects: [],
      turnsRun: 1,
      turnsPlanned: 1,
      wallMs: 1000,
      usage: null,
    });
    expect(absentCounters.process.skill_or_tool_activated).toBeNull();
  });

  test('Final Step-11 guards: week_arms forwards qm.resource_limits, snapshot symlink & exec-bit, grader ownership labels', async () => {
    const repoRoot = join(import.meta.dir, '..');
    const pyCheck = spawnSync(
      'python3',
      [
        '-c',
        [
          'import sys, pathlib',
          'sys.path.insert(0, str(pathlib.Path(sys.argv[1]) / "scripts" / "frontier-harbor"))',
          'import week_arms as w',
          'r = w.resolve("qm", {"arm":"plain","ticket":1,"repo":"/work/r","origin":"https://example.com/r","week_start":"2026-12-11T00:00:00Z","qm":{"state":"/tmp/q","thread":"wk-1","resource_limits":{"memory_reservation_mb":4096,"memory_limit_mb":12288,"cpus":4}}})',
          'assert r["qm"]["resource_limits"] == {"memory_reservation_mb": 4096, "memory_limit_mb": 12288, "cpus": 4}, r',
          'try:',
          '    w.resolve("qm", {"arm":"plain","ticket":1,"repo":"/work/r","origin":"https://example.com/r","week_start":"2026-12-11T00:00:00Z","qm":{"state":"/tmp/q","thread":"wk-1","resource_limits":{"memory_reservation_mb":8192,"memory_limit_mb":4096}}})',
          '    raise AssertionError("expected refusal")',
          'except w.WeekRefused:',
          '    pass',
          'print("WEEK_ARMS_RL_OK")',
        ].join('\n'),
        repoRoot,
      ],
      { encoding: 'utf8' },
    );
    expect(pyCheck.status).toBe(0);
    expect(pyCheck.stdout).toContain('WEEK_ARMS_RL_OK');

    // Snapshot must detect executable-bit flips and symlink creation/retargeting without following symlinks.
    const dir = mkdtempSync(join(tmpdir(), 'he-sym-exec-'));
    try {
      const shFile = join(dir, 'run.sh');
      writeFileSync(shFile, '#!/bin/sh\necho hi\n');
      chmodSync(shFile, 0o644);
      const s0 = await snapshotWorkspaceDigests(dir);
      chmodSync(shFile, 0o755);
      const s1 = await snapshotWorkspaceDigests(dir);
      expect(countWorkspaceChangedFiles(s0, s1)).toBe(1);
      symlinkSync('run.sh', join(dir, 'entry'));
      const s2 = await snapshotWorkspaceDigests(dir);
      expect(s2.get('entry')).toBe('link:run.sh');
      expect(countWorkspaceChangedFiles(s1, s2)).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    // Grader keepForInspect emits ownership labels for abandoned-container recovery.
    const gArgs = buildFullGraderDockerArgs('t1', '/tmp/w', '/tmp/tasks.ts', 'img:1', 'he-ideal-grade-1', {
      keepForInspect: true,
      runId: 'run-42',
    });
    expect(gArgs).toContain('he.ideal.runner=1');
    expect(gArgs).toContain('he.ideal.invocation=run-42');
  });
});
