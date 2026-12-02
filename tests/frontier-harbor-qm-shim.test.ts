// scripts/frontier-harbor/qm-docker-shim.sh, keyless, no Docker: the stand-in for the docker CLI inside QM core answers
// `docker inspect` in both forms QM has used to read a sandbox container. QM at the pin (77024e79) asks for
// "{{.State.Running}} {{.Image}}" and splits the answer on the space. QM main at 3a305695 asks for a JSON array of the
// running flag, the image and HostConfig.CapDrop, reads it with JSON.parse, and refuses a sandbox whose CapDrop lacks
// CAP_NET_RAW (containerState and ensureRunning, src/sandbox/local-sandbox.ts). The two format strings below are the calls
// as the shim logged them in real trials (qm-docker-shim-calls.log).
//
// Value: protects=a QM commit past the pin can adopt the Harbor task container as its sandbox, and the pinned commit still
// gets the answer it parses; fails_when=the JSON form gets the space-separated answer (QM throws "returned invalid
// container state" before any command reaches the task container), the array stops naming CAP_NET_RAW, or the old form
// changes; seam=the shim run under sh on a temporary state directory; no_claim=a real QM core, Docker or Harbor run, or
// that the task container has dropped NET_RAW (it has not: Harbor starts it, and the answer only lets QM adopt it).

import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SHIM = join(import.meta.dir, '..', 'scripts', 'frontier-harbor', 'qm-docker-shim.sh');
const PIN_FORM = '{{.State.Running}} {{.Image}}';
const JSON_FORM = '[{{json .State.Running}},{{json .Image}},{{json .HostConfig.CapDrop}}]';
const IMAGE = 'sha256:harbor-task-container';
const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

function shim() {
  const state = mkdtempSync(join(tmpdir(), 'he-qm-shim-'));
  dirs.push(state);
  const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', HE_QM_SHIM_STATE: state, HE_QM_SANDBOX_PORT: '8080' };
  const docker = (...args: string[]) => spawnSync('sh', [SHIM, ...args], { encoding: 'utf8', env });
  return { state, docker };
}

// What QM main does with the answer (containerState, src/sandbox/local-sandbox.ts at 3a305695).
function containerState(stdout: string) {
  const [running, imageId, dropped] = JSON.parse(stdout) as [boolean, string, string[] | null];
  return { running, imageId, rawSocketsDisabled: dropped?.includes('CAP_NET_RAW') ?? false };
}

describe('qm-docker-shim.sh inspect', () => {
  test('the pinned form keeps its space-separated answer', () => {
    const { docker } = shim();
    expect(docker('run', '-d', '--name', 'qm-sbx-a', 'harbor-task').status).toBe(0);
    expect(docker('inspect', '-f', PIN_FORM, 'qm-sbx-a').stdout).toBe(`true ${IMAGE}\n`);
    expect(docker('stop', 'qm-sbx-a').status).toBe(0);
    expect(docker('inspect', '-f', PIN_FORM, 'qm-sbx-a').stdout).toBe(`false ${IMAGE}\n`);
  });

  test('the JSON form parses as QM main parses it, running or stopped', () => {
    const { docker } = shim();
    expect(docker('run', '-d', '--name', 'qm-sbx-a', '--cap-drop=CAP_NET_RAW', 'harbor-task').status).toBe(0);
    const up = docker('inspect', '-f', JSON_FORM, 'qm-sbx-a');
    expect(up.status).toBe(0);
    expect(containerState(up.stdout)).toEqual({ running: true, imageId: IMAGE, rawSocketsDisabled: true });
    expect(docker('stop', 'qm-sbx-a').status).toBe(0);
    expect(containerState(docker('inspect', '-f', JSON_FORM, 'qm-sbx-a').stdout)).toEqual({ running: false, imageId: IMAGE, rawSocketsDisabled: true });
  });

  test('a container the shim never saw is gone in both forms, and every call is logged', () => {
    const { state, docker } = shim();
    for (const form of [PIN_FORM, JSON_FORM]) {
      const r = docker('inspect', '-f', form, 'qm-sbx-missing');
      expect(r.status).toBe(1);
      expect(r.stdout).toBe('');
    }
    expect(readFileSync(join(state, 'calls.log'), 'utf8')).toBe(`inspect -f ${PIN_FORM} qm-sbx-missing\ninspect -f ${JSON_FORM} qm-sbx-missing\n`);
  });
});
