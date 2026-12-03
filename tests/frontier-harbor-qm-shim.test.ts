// Keyless unit tests for scripts/frontier-harbor/qm-docker-shim.sh (no Docker required).
// Verifies both docker inspect formats used by yc-software/qm src/sandbox/local-sandbox.ts:
// - Current pin (d700336b) and main (3c8cb9fa+): JSON array [running, image, CapDrop] parsed with JSON.parse,
//   where ensureRunning requires CAP_NET_RAW in CapDrop.
// - Legacy pin (77024e79): space-separated "<running> <image_id>".
//
// Value: protects=QM at d700336b and main can inspect and adopt the shared Harbor task container through the docker
// shim while legacy inspect callers keep the space-separated format, and malformed or missing-object calls fail cleanly;
// fails_when=the JSON inspect format returns non-JSON (QM throws "returned invalid container state"), CapDrop omits
// CAP_NET_RAW, legacy inspect output drifts, or missing/flag-only invocations falsely succeed;
// seam=qm-docker-shim.sh invoked under /bin/sh with an allowlisted env and a temporary HE_QM_SHIM_STATE directory;
// no_claim=a real Docker daemon, QM core container, or dropping NET_RAW on the Harbor task container itself
// (the container keeps Docker default capabilities for cross-harness parity).

import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SHIM = join(import.meta.dir, '..', 'scripts', 'frontier-harbor', 'qm-docker-shim.sh');
const IMAGE_ID = 'sha256:harbor-task-container';
const LEGACY_FORMAT = '{{.State.Running}} {{.Image}}';
const JSON_FORMAT = '[{{json .State.Running}},{{json .Image}},{{json .HostConfig.CapDrop}}]';

const tempDirs: string[] = [];
afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

function createShimHarness() {
  const stateDir = mkdtempSync(join(tmpdir(), 'he-qm-shim-test-'));
  tempDirs.push(stateDir);
  const env = {
    PATH: '/usr/bin:/bin',
    HE_QM_SHIM_STATE: stateDir,
    HE_QM_SANDBOX_PORT: '58081',
  };
  const docker = (...args: string[]) =>
    spawnSync('/bin/sh', [SHIM, ...args], { encoding: 'utf8', env });
  const callsLog = () => readFileSync(join(stateDir, 'calls.log'), 'utf8');
  return { stateDir, docker, callsLog };
}

/** Matches containerState + ensureRunning in yc-software/qm src/sandbox/local-sandbox.ts (d700336b and 3c8cb9fa). */
function parseQmContainerState(stdout: string, name: string) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch (cause) {
    throw new Error(`docker inspect ${name} returned invalid container state: ${stdout}`, { cause });
  }
  const [running, imageId, droppedCapabilities] = parsed as [boolean, string, string[] | null];
  const rawSocketsDisabled = droppedCapabilities?.includes('CAP_NET_RAW') ?? false;
  return { running, imageId, droppedCapabilities, rawSocketsDisabled };
}

function assertQmEnsureRunning(stdout: string, name: string) {
  const state = parseQmContainerState(stdout, name);
  if (!state.rawSocketsDisabled) {
    throw new Error(`local sandbox container ${name} retains NET_RAW and must be provisioned again before use`);
  }
  return state;
}

describe('qm-docker-shim.sh inspect', () => {
  test('JSON CapDrop format returns valid JSON array accepted by QM containerState and ensureRunning', () => {
    const { docker } = createShimHarness();
    expect(docker('run', '-d', '--name', 'qm-sbx-1', '--cap-drop=CAP_NET_RAW', 'harbor-task').status).toBe(0);

    const img = docker('image', 'inspect', '-f', '{{.Id}}', 'harbor-task');
    expect(img.status).toBe(0);
    const up = docker('inspect', '-f', JSON_FORMAT, 'qm-sbx-1');
    expect(up.status).toBe(0);
    expect(up.stderr).toBe('');
    expect(up.stdout).toBe(JSON.stringify([true, IMAGE_ID, ['CAP_NET_RAW']]) + '\n');
    const state = assertQmEnsureRunning(up.stdout, 'qm-sbx-1');
    expect(state).toEqual({
      running: true,
      imageId: IMAGE_ID,
      droppedCapabilities: ['CAP_NET_RAW'],
      rawSocketsDisabled: true,
    });
    expect(state.imageId).toBe(img.stdout.trim());
  });

  test('JSON CapDrop format tracks stopped, restarted, and removed container states', () => {
    const { docker } = createShimHarness();
    expect(docker('run', '-d', '--name', 'qm-sbx-lifecycle', 'harbor-task').status).toBe(0);

    expect(docker('stop', '-t', '2', 'qm-sbx-lifecycle').status).toBe(0);
    const stopped = docker('inspect', '-f', JSON_FORMAT, 'qm-sbx-lifecycle');
    expect(stopped.status).toBe(0);
    expect(stopped.stdout).toBe(JSON.stringify([false, IMAGE_ID, ['CAP_NET_RAW']]) + '\n');
    expect(assertQmEnsureRunning(stopped.stdout, 'qm-sbx-lifecycle')).toEqual({
      running: false,
      imageId: IMAGE_ID,
      droppedCapabilities: ['CAP_NET_RAW'],
      rawSocketsDisabled: true,
    });

    expect(docker('start', 'qm-sbx-lifecycle').status).toBe(0);
    const restarted = docker('inspect', '-f', JSON_FORMAT, 'qm-sbx-lifecycle');
    expect(restarted.status).toBe(0);
    expect(parseQmContainerState(restarted.stdout, 'qm-sbx-lifecycle').running).toBe(true);

    expect(docker('rm', '-f', 'qm-sbx-lifecycle').status).toBe(0);
    const gone = docker('inspect', '-f', JSON_FORMAT, 'qm-sbx-lifecycle');
    expect(gone.status).toBe(1);
    expect(gone.stdout).toBe('');
    expect(gone.stderr).toContain('Error: No such object: qm-sbx-lifecycle');
  });

  test('JSON CapDrop format works across --format, --format=, -f=, attached -f, --type, and -- flag forms', () => {
    const { docker } = createShimHarness();
    expect(docker('run', '-d', '--name', 'qm-sbx-flags', 'harbor-task').status).toBe(0);

    const invocations: string[][] = [
      ['inspect', '--format', JSON_FORMAT, 'qm-sbx-flags'],
      ['inspect', `--format=${JSON_FORMAT}`, 'qm-sbx-flags'],
      ['inspect', `-f=${JSON_FORMAT}`, 'qm-sbx-flags'],
      ['inspect', `-f${JSON_FORMAT}`, 'qm-sbx-flags'],
      ['inspect', '--type', 'container', '-f', JSON_FORMAT, 'qm-sbx-flags'],
      ['inspect', '--type=container', '-s', '--format', JSON_FORMAT, 'qm-sbx-flags'],
      ['inspect', '-f', JSON_FORMAT, '--', 'qm-sbx-flags'],
      ['inspect', '-f', LEGACY_FORMAT, '-f', JSON_FORMAT, 'qm-sbx-flags'],
    ];

    for (const args of invocations) {
      const res = docker(...args);
      expect(res.status, args.join(' ')).toBe(0);
      expect(res.stdout, args.join(' ')).toBe(`[true,"${IMAGE_ID}",["CAP_NET_RAW"]]\n`);
      expect(JSON.parse(res.stdout)).toEqual([true, IMAGE_ID, ['CAP_NET_RAW']]);
    }
  });

  test('legacy inspect format preserves space-separated true|false <image_id> output', () => {
    const { docker } = createShimHarness();
    expect(docker('run', '-d', '--name', 'qm-sbx-legacy', 'harbor-task').status).toBe(0);

    expect(docker('inspect', '-f', LEGACY_FORMAT, 'qm-sbx-legacy').stdout).toBe(`true ${IMAGE_ID}\n`);
    expect(docker('inspect', '--format', LEGACY_FORMAT, 'qm-sbx-legacy').stdout).toBe(`true ${IMAGE_ID}\n`);
    expect(docker('inspect', 'qm-sbx-legacy').stdout).toBe(`true ${IMAGE_ID}\n`);
    expect(docker('inspect', '-f', '{{.State.Running}}', 'qm-sbx-legacy').stdout).toBe(`true ${IMAGE_ID}\n`);
    expect(docker('inspect', '-s', 'qm-sbx-legacy').stdout).toBe(`true ${IMAGE_ID}\n`);
    expect(docker('inspect', '-f', JSON_FORMAT, '-f', LEGACY_FORMAT, 'qm-sbx-legacy').stdout).toBe(`true ${IMAGE_ID}\n`);

    expect(docker('stop', 'qm-sbx-legacy').status).toBe(0);
    expect(docker('inspect', '-f', LEGACY_FORMAT, 'qm-sbx-legacy').stdout).toBe(`false ${IMAGE_ID}\n`);
  });

  test('matching only inspects the format string, not the container name, and rejects missing or invalid targets', () => {
    const { docker } = createShimHarness();
    const trickyName = 'qm-sbx.HostConfig.CapDrop';
    expect(docker('run', '-d', '--name', trickyName, 'harbor-task').status).toBe(0);

    const legacyOnTricky = docker('inspect', '-f', LEGACY_FORMAT, trickyName);
    expect(legacyOnTricky.status).toBe(0);
    expect(legacyOnTricky.stdout).toBe(`true ${IMAGE_ID}\n`);

    const jsonOnTricky = docker('inspect', '-f', JSON_FORMAT, trickyName);
    expect(jsonOnTricky.status).toBe(0);
    expect(JSON.parse(jsonOnTricky.stdout)).toEqual([true, IMAGE_ID, ['CAP_NET_RAW']]);

    const badInvocations: string[][] = [
      ['inspect'],
      ['inspect', '-f'],
      ['inspect', '-f', JSON_FORMAT],
      ['inspect', '--format=' + JSON_FORMAT],
      ['inspect', '--type', 'container'],
      ['inspect', '-f', JSON_FORMAT, '../running/' + trickyName],
      ['inspect', '-f', JSON_FORMAT, '.'],
      ['inspect', '-f', JSON_FORMAT, '..'],
      ['inspect', '-f', JSON_FORMAT, 'qm-sbx-missing'],
      ['inspect', '-f', LEGACY_FORMAT, 'qm-sbx-missing'],
    ];

    for (const args of badInvocations) {
      const res = docker(...args);
      expect(res.status, args.join(' ')).toBe(1);
      expect(res.stdout, args.join(' ')).toBe('');
      expect(res.stderr, args.join(' ')).toContain('Error: No such object:');
    }
  });

  test('logs every inspect invocation and keeps JSON output strictly valid with special characters in format args', () => {
    const { docker, callsLog } = createShimHarness();
    expect(docker('run', '-d', '--name', 'qm-sbx-esc', 'harbor-task').status).toBe(0);

    const noisyFmt = '[{{json .State.Running}},{{json .Image}},{{json .HostConfig.CapDrop}}] /* \"quoted\" \\n */';
    const res = docker('inspect', '-f', noisyFmt, 'qm-sbx-esc');
    expect(res.status).toBe(0);
    expect(res.stdout).toBe(`[true,"${IMAGE_ID}",["CAP_NET_RAW"]]\n`);
    expect(() => JSON.parse(res.stdout)).not.toThrow();

    const missing = docker('inspect', '-f', JSON_FORMAT, 'qm-sbx-absent');
    expect(missing.status).toBe(1);

    const logLines = callsLog().trim().split('\n');
    expect(logLines).toContain(`inspect -f ${noisyFmt} qm-sbx-esc`);
    expect(logLines).toContain(`inspect -f ${JSON_FORMAT} qm-sbx-absent`);
  });
});
