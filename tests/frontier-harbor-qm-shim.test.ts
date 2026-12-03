// Frontier Harbor QM Docker shim, real CAP_NET_RAW drop and agents.py CapDrop recording, keyless:
//   - scripts/frontier-harbor/qm-docker-shim.sh: JSON containerState inspect format from yc-software/qm
//     src/sandbox/local-sandbox.ts at pin d700336b and main (3c8cb9fa+), truthful task-capdrop.json reporting
//     (fail-closed to null when absent or malformed), legacy space-separated format (77024e79), flag variations,
//     missing-argument rejection (including trailing flags after the object name), unknown/traversal rejection,
//     and qm-docker-shim-week.sh fallback.
//   - scripts/frontier-harbor/qm_harbor.py: QM_CAP_DROP, WEEK_CAP_DROP, parse_task_cap_drop, parse_task_cap_state,
//     parse_cap_bnd, has_dropped_net_raw, and net_raw_drop_problem.
//   - scripts/frontier-harbor/egress.py: optional cap_drop override on CapDropDockerEnvironment,
//     BlocklistDockerEnvironment, SourceBlocklistDockerEnvironment and WeekDockerEnvironment (non-QM defaults untouched).
//   - scripts/frontier-harbor/agents.py: FrontierQm._qm_start verifies HostConfig.CapDrop, Privileged, CapAdd, and
//     task /proc/self/status CapBnd before starting Postgres or QM core, mounts 0644 task-capdrop.json read-only at
//     /opt/he-qm/task-capdrop.json under umask 077, and never writes through week /data/shim.
//   - scripts/mcp-at-scale/listing-map.ts: jobEnvironment / writeJobs drops CAP_NET_RAW on QM cells only.
//
// Value: protects=QM frontier trials drop CAP_NET_RAW for real on QM task containers and report real HostConfig.CapDrop
// truthfully through qm-docker-shim.sh without breaking legacy inspect or non-QM container defaults; fails_when=the shim
// fakes CAP_NET_RAW, crashes QM's JSON.parse, accepts trailing flags with no value, or drops capabilities on non-QM cells;
// seam=the real shell shims, Python modules on the repo's Harbor stand-in, and writeJobs under env -i; no_claim=a live
// Docker daemon or paid QM run.

import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { CAP_DROP_ENVIRONMENT, EGRESS_ENVIRONMENT, jobEnvironment, QM_CAP_DROP, writeJobs } from '../scripts/mcp-at-scale/listing-map.ts';

const REPO = resolve(import.meta.dir, '..');
const SHIM = join(REPO, 'scripts/frontier-harbor/qm-docker-shim.sh');
const WEEK_SHIM = join(REPO, 'scripts/frontier-harbor/qm-docker-shim-week.sh');
const STUB = join(REPO, 'tests/fixtures/frontier-delivery/stub');
const FH = join(REPO, 'scripts/frontier-harbor');

const QM_JSON_FORMAT = '[{{json .State.Running}},{{json .Image}},{{json .HostConfig.CapDrop}}]';
const QM_LEGACY_FORMAT = '{{.State.Running}} {{.Image}}';
const IMAGE_ID = 'sha256:harbor-task-container';

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

function makeShimRunner() {
  const state = tempDir('he-qm-shim-');
  const run = (...args: string[]) =>
    spawnSync('/bin/sh', [SHIM, ...args], {
      encoding: 'utf8',
      env: {
        PATH: '/usr/bin:/bin',
        HE_QM_SHIM_STATE: state,
        HE_QM_SANDBOX_PORT: '58081',
      },
    });
  return { state, run };
}

function runPython(script: string, args: string[] = []) {
  return spawnSync('python3', ['-c', script, ...args], {
    cwd: REPO,
    encoding: 'utf8',
    env: {
      PATH: '/usr/bin:/bin',
      HOME: '/tmp',
      PYTHONDONTWRITEBYTECODE: '1',
    },
  });
}

// Mirrors parseContainerState / hasDroppedCapability in yc-software/qm src/sandbox/local-sandbox.ts
// at pinned commit d700336b9c5ec351ea1b10bcffe3ff8a1d3d7b6b and main (3c8cb9fa+).
function parseQmMainContainerState(stdout: string): {
  running: boolean;
  imageId: string | null;
  rawSocketsDisabled: boolean;
} {
  const parsed = JSON.parse(stdout.trim()) as unknown;
  if (!Array.isArray(parsed) || parsed.length < 3 || typeof parsed[0] !== 'boolean') {
    throw new Error(`unexpected containerState JSON: ${stdout}`);
  }
  const [running, image, capDrop] = parsed;
  const imageId = typeof image === 'string' && image.trim().length > 0 ? image.trim() : null;
  const dropped = Array.isArray(capDrop) ? capDrop.filter((c): c is string => typeof c === 'string') : [];
  const rawSocketsDisabled = dropped.some((c) => {
    const n = c.trim().toUpperCase().replace(/^CAP_/, '');
    return n === 'NET_RAW' || n === 'ALL';
  });
  return { running, imageId, rawSocketsDisabled };
}

describe('scripts/frontier-harbor/qm-docker-shim.sh inspect', () => {
  test('answers QM JSON inspect truthfully when task-capdrop.json records CAP_NET_RAW', () => {
    const { state, run } = makeShimRunner();
    expect(run('run', '-d', '--name', 'qm-sbx-1', IMAGE_ID).status).toBe(0);
    writeFileSync(join(state, 'task-capdrop.json'), '["CAP_NET_RAW"]\n');

    const res = run('inspect', '-f', QM_JSON_FORMAT, 'qm-sbx-1');
    expect(res.status, res.stderr).toBe(0);
    expect(JSON.parse(res.stdout)).toEqual([true, IMAGE_ID, ['CAP_NET_RAW']]);
    expect(parseQmMainContainerState(res.stdout)).toEqual({
      running: true,
      imageId: IMAGE_ID,
      rawSocketsDisabled: true,
    });

    expect(run('stop', 'qm-sbx-1').status).toBe(0);
    const stopped = run('inspect', '-f', QM_JSON_FORMAT, 'qm-sbx-1');
    expect(stopped.status, stopped.stderr).toBe(0);
    expect(JSON.parse(stopped.stdout)).toEqual([false, IMAGE_ID, ['CAP_NET_RAW']]);
    expect(parseQmMainContainerState(stopped.stdout)).toEqual({
      running: false,
      imageId: IMAGE_ID,
      rawSocketsDisabled: true,
    });

    expect(run('start', 'qm-sbx-1').status).toBe(0);
    const restarted = run('inspect', '-f', QM_JSON_FORMAT, 'qm-sbx-1');
    expect(restarted.status, restarted.stderr).toBe(0);
    expect(JSON.parse(restarted.stdout)).toEqual([true, IMAGE_ID, ['CAP_NET_RAW']]);
  });

  test('fails closed (rawSocketsDisabled=false) when task-capdrop.json is absent, null, empty, or malformed', () => {
    const { state, run } = makeShimRunner();
    expect(run('run', '-d', '--name', 'qm-sbx-truth', IMAGE_ID).status).toBe(0);

    // Absent task-capdrop.json -> null (never fakes CAP_NET_RAW)
    const absent = run('inspect', '-f', QM_JSON_FORMAT, 'qm-sbx-truth');
    expect(absent.status, absent.stderr).toBe(0);
    expect(JSON.parse(absent.stdout)).toEqual([true, IMAGE_ID, null]);
    expect(parseQmMainContainerState(absent.stdout).rawSocketsDisabled).toBe(false);

    // Explicit null -> null
    writeFileSync(join(state, 'task-capdrop.json'), 'null\n');
    const explicitNull = run('inspect', '-f', QM_JSON_FORMAT, 'qm-sbx-truth');
    expect(explicitNull.status, explicitNull.stderr).toBe(0);
    expect(JSON.parse(explicitNull.stdout)).toEqual([true, IMAGE_ID, null]);
    expect(parseQmMainContainerState(explicitNull.stdout).rawSocketsDisabled).toBe(false);

    // Empty array -> []
    writeFileSync(join(state, 'task-capdrop.json'), '[]\n');
    const emptyArr = run('inspect', '-f', QM_JSON_FORMAT, 'qm-sbx-truth');
    expect(emptyArr.status, emptyArr.stderr).toBe(0);
    expect(JSON.parse(emptyArr.stdout)).toEqual([true, IMAGE_ID, []]);
    expect(parseQmMainContainerState(emptyArr.stdout).rawSocketsDisabled).toBe(false);

    // Empty, whitespace, truncated, bracketed invalid, newline/NUL-in-string, and non-JSON whitespace -> null
    for (const bad of [
      '',
      '   \n',
      '["CAP_NET_RAW"\n',
      'garbage\n',
      '[invalid]\n',
      '[""]\n',
      '[123]\n',
      '["CAP_NET_RAW",]\n',
      '["CAP_NET_\nRAW"]\n',
      '["CAP_NET_\rRAW"]\n',
      '["CAP_NET_\0RAW"]\n',
      '[\0"CAP_NET_RAW"]\n',
      '[\v"CAP_NET_RAW"]\n',
      'nu\nll\n',
    ]) {
      writeFileSync(join(state, 'task-capdrop.json'), bad);
      const r = run('inspect', '-f', QM_JSON_FORMAT, 'qm-sbx-truth');
      expect(r.status, `bad=${JSON.stringify(bad)}`).toBe(0);
      expect(JSON.parse(r.stdout)).toEqual([true, IMAGE_ID, null]);
      expect(parseQmMainContainerState(r.stdout).rawSocketsDisabled).toBe(false);
    }

    // Valid multi-line JSON array with spaces/tabs/CRLF outside quotes is accepted
    writeFileSync(join(state, 'task-capdrop.json'), '[\r\n\t"CAP_NET_RAW",\n  "CAP_MKNOD"\r\n]\n');
    const multiline = run('inspect', '-f', QM_JSON_FORMAT, 'qm-sbx-truth');
    expect(multiline.status, multiline.stderr).toBe(0);
    expect(JSON.parse(multiline.stdout)).toEqual([true, IMAGE_ID, ['CAP_NET_RAW', 'CAP_MKNOD']]);

    // Outer whitespace around valid array -> trimmed cleanly
    writeFileSync(join(state, 'task-capdrop.json'), '  ["CAP_NET_RAW"]  \r\n');
    const padded = run('inspect', '-f', QM_JSON_FORMAT, 'qm-sbx-truth');
    expect(padded.status, padded.stderr).toBe(0);
    expect(JSON.parse(padded.stdout)).toEqual([true, IMAGE_ID, ['CAP_NET_RAW']]);
  });

  test('supports --format, --format=, -f=, -f<fmt>, --type, and -- end-of-options', () => {
    const { state, run } = makeShimRunner();
    expect(run('run', '-d', '--name', 'qm-sbx-flags', IMAGE_ID).status).toBe(0);
    writeFileSync(join(state, 'task-capdrop.json'), '["CAP_NET_RAW"]\n');

    const cases: string[][] = [
      ['inspect', '--format', QM_JSON_FORMAT, 'qm-sbx-flags'],
      ['inspect', `--format=${QM_JSON_FORMAT}`, 'qm-sbx-flags'],
      ['inspect', `-f=${QM_JSON_FORMAT}`, 'qm-sbx-flags'],
      ['inspect', `-f${QM_JSON_FORMAT}`, 'qm-sbx-flags'],
      ['inspect', '--type', 'container', '-f', QM_JSON_FORMAT, 'qm-sbx-flags'],
      ['inspect', '--type=container', '--format', QM_JSON_FORMAT, '--', 'qm-sbx-flags'],
    ];

    for (const argv of cases) {
      const res = run(...argv);
      expect(res.status, `argv=${argv.join(' ')} stderr=${res.stderr}`).toBe(0);
      expect(JSON.parse(res.stdout)).toEqual([true, IMAGE_ID, ['CAP_NET_RAW']]);
    }
  });

  test('preserves legacy space-separated output for older format strings and bare inspect', () => {
    const { state, run } = makeShimRunner();
    expect(run('run', '-d', '--name', 'qm-sbx-legacy', IMAGE_ID).status).toBe(0);
    writeFileSync(join(state, 'task-capdrop.json'), '["CAP_NET_RAW"]\n');

    const running = run('inspect', '-f', QM_LEGACY_FORMAT, 'qm-sbx-legacy');
    expect(running.status, running.stderr).toBe(0);
    expect(running.stdout.trim()).toBe(`true ${IMAGE_ID}`);

    const bare = run('inspect', 'qm-sbx-legacy');
    expect(bare.status, bare.stderr).toBe(0);
    expect(bare.stdout.trim()).toBe(`true ${IMAGE_ID}`);

    expect(run('stop', 'qm-sbx-legacy').status).toBe(0);
    const stopped = run('inspect', '--format', QM_LEGACY_FORMAT, 'qm-sbx-legacy');
    expect(stopped.status, stopped.stderr).toBe(0);
    expect(stopped.stdout.trim()).toBe(`false ${IMAGE_ID}`);
  });

  test('rejects unknown objects, path traversal names, and missing flag arguments (before or after name)', () => {
    const { run } = makeShimRunner();
    expect(run('run', '-d', '--name', 'qm-sbx-known', IMAGE_ID).status).toBe(0);

    for (const badArgs of [
      ['inspect', '-f', QM_JSON_FORMAT, 'does-not-exist'],
      ['inspect', '-f', QM_JSON_FORMAT, ''],
      ['inspect', '-f', QM_JSON_FORMAT, '.'],
      ['inspect', '-f', QM_JSON_FORMAT, '..'],
      ['inspect', '-f', QM_JSON_FORMAT, '../known'],
      ['inspect', '-f', QM_JSON_FORMAT, 'a/b'],
    ]) {
      const res = run(...badArgs);
      expect(res.status, `args=${JSON.stringify(badArgs)}`).toBe(1);
      expect(res.stderr).toContain('Error: No such object:');
    }

    for (const missingValArgs of [
      ['inspect', '-f'],
      ['inspect', '--format'],
      ['inspect', '--type'],
      ['inspect', 'qm-sbx-known', '-f'],
      ['inspect', 'qm-sbx-known', '--format'],
      ['inspect', 'qm-sbx-known', '--type'],
    ]) {
      const res = run(...missingValArgs);
      expect(res.status, `args=${JSON.stringify(missingValArgs)}`).toBe(1);
      expect(res.stderr).toContain('flag needs an argument:');
    }

    const emptyFmt = run('inspect', '-f', '');
    expect(emptyFmt.status).toBe(1);
    expect(emptyFmt.stderr).toContain('Error: No such object:');
  });

  test('week shim fallback to qm-docker-shim.sh on --format still reports task-capdrop.json truthfully', () => {
    const d = tempDir('he-qm-week-fallback-');
    const bin = join(d, 'bin');
    const state = join(d, 'state');
    mkdirSync(bin, { recursive: true });
    copyFileSync(WEEK_SHIM, join(bin, 'docker'));
    copyFileSync(SHIM, join(bin, 'docker-base'));
    chmodSync(join(bin, 'docker'), 0o755);
    chmodSync(join(bin, 'docker-base'), 0o755);

    const runWeek = (...args: string[]) =>
      spawnSync('/bin/sh', [join(bin, 'docker'), ...args], {
        encoding: 'utf8',
        env: { PATH: '/usr/bin:/bin', HE_QM_SHIM_STATE: state, HE_QM_SANDBOX_PORT: '58081' },
      });

    expect(runWeek('run', '-d', '--name', 'wk-sbx', IMAGE_ID).status).toBe(0);

    // --format falls through week shim's exact-string pattern to docker-base (qm-docker-shim.sh)
    const absent = runWeek('inspect', '--format', QM_JSON_FORMAT, 'wk-sbx');
    expect(absent.status, absent.stderr).toBe(0);
    expect(JSON.parse(absent.stdout)).toEqual([true, IMAGE_ID, null]);

    for (const bad of ['[invalid]\n', '["CAP_NET_\nRAW"]\n', '["CAP_NET_\0RAW"]\n']) {
      writeFileSync(join(state, 'task-capdrop.json'), bad);
      const badWeek = runWeek('inspect', '-f', QM_JSON_FORMAT, 'wk-sbx');
      expect(badWeek.status, badWeek.stderr).toBe(0);
      expect(JSON.parse(badWeek.stdout)).toEqual([true, IMAGE_ID, null]);
    }

    // Week exact-format path rejects traversal names just like the base shim
    const travWeek = runWeek('inspect', '-f', QM_JSON_FORMAT, '../known/wk-sbx');
    expect(travWeek.status).toBe(1);
    expect(travWeek.stderr).toContain('No such object');

    writeFileSync(join(state, 'task-capdrop.json'), '["CAP_NET_RAW"]\n');
    const present = runWeek('inspect', '--format', QM_JSON_FORMAT, 'wk-sbx');
    expect(present.status, present.stderr).toBe(0);
    expect(JSON.parse(present.stdout)).toEqual([true, IMAGE_ID, ['CAP_NET_RAW']]);

    // Read-only task-capdrop.json beside the shim takes precedence over writable state/task-capdrop.json
    writeFileSync(join(bin, 'task-capdrop.json'), 'null\n');
    const roWeek = runWeek('inspect', '-f', QM_JSON_FORMAT, 'wk-sbx');
    expect(roWeek.status, roWeek.stderr).toBe(0);
    expect(JSON.parse(roWeek.stdout)).toEqual([true, IMAGE_ID, null]);
    const roBase = runWeek('inspect', '--format', QM_JSON_FORMAT, 'wk-sbx');
    expect(roBase.status, roBase.stderr).toBe(0);
    expect(JSON.parse(roBase.stdout)).toEqual([true, IMAGE_ID, null]);
  });
});

describe('qm_harbor.py and egress.py real CAP_NET_RAW drop', () => {
  test('qm_harbor.py defines QM_CAP_DROP and validates HostConfig.CapDrop JSON', () => {
    const res = runPython(
      String.raw`import json, sys
sys.path.insert(0, sys.argv[1])
import qm_harbor as qm
assert qm.QM_CAP_DROP == ["CAP_NET_RAW"]
assert qm.WEEK_CAP_DROP == qm.QM_CAP_DROP
assert qm.parse_task_cap_drop('["CAP_NET_RAW"]\n') == ["CAP_NET_RAW"]
assert qm.parse_task_cap_drop('[]') == []
assert qm.parse_task_cap_drop('null\n') is None
assert qm.has_dropped_net_raw(["CAP_NET_RAW"]) is True
assert qm.has_dropped_net_raw(["NET_RAW"]) is True
assert qm.has_dropped_net_raw(["ALL"]) is True
assert qm.has_dropped_net_raw(["cap_net_raw"]) is True
assert qm.has_dropped_net_raw(None) is False
assert qm.has_dropped_net_raw([]) is False
assert qm.has_dropped_net_raw(["CAP_SYS_PTRACE"]) is False
assert qm.parse_task_cap_state('[["CAP_NET_RAW"],false,null]') == (["CAP_NET_RAW"], False, None)
assert qm.parse_cap_bnd("Name:\tsh\nCapBnd:\t000001fffffddfff\n") == 0x000001fffffddfff
assert qm.net_raw_drop_problem(["CAP_NET_RAW"], False, None, 0x000001fffffddfff) is None
assert "Privileged" in (qm.net_raw_drop_problem(["CAP_NET_RAW"], True, None, 0x000001fffffddfff) or "")
assert "CapAdd" in (qm.net_raw_drop_problem(["ALL"], False, ["NET_RAW"], 0x000001fffffddfff) or "")
assert "CapBnd" in (qm.net_raw_drop_problem(["CAP_NET_RAW"], False, None, 0x000001fffffdffff) or "")
for bad in ['', 'not-json', '{}', '"CAP_NET_RAW"', '[123]', '[""]']:
    try:
        qm.parse_task_cap_drop(bad)
    except ValueError:
        continue
    raise AssertionError(f"expected ValueError for {bad!r}")
print("OK")
`,
      [FH],
    );
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout.trim()).toBe('OK');
  });

  test('egress.py applies cap_drop compose overrides only when requested and cleans up on init error', () => {
    const res = runPython(
      String.raw`import json, sys, types
from pathlib import Path

# Lightweight harbor.environments.docker stub so egress.py can be tested without Harbor venv.
harbor = types.ModuleType("harbor")
h_env = types.ModuleType("harbor.environments")
h_env_d = types.ModuleType("harbor.environments.docker")
h_env_dd = types.ModuleType("harbor.environments.docker.docker")
h_env_du = types.ModuleType("harbor.environments.docker.utils")
h_mod = types.ModuleType("harbor.models")
h_mod_t = types.ModuleType("harbor.models.task")
h_mod_tc = types.ModuleType("harbor.models.task.config")

class FakeDockerEnvironment:
    def __init__(self, *args, fail_init=False, enable_egress=True, **kwargs):
        self.init_kwargs = kwargs
        self._enable_egress_control = enable_egress
        if fail_init:
            raise RuntimeError("boom")

h_env_dd.DockerEnvironment = FakeDockerEnvironment
h_env_du.default_docker_platform = lambda: None
h_env_du.ensure_docker_image_built = lambda **kw: None
h_mod_tc.NetworkPolicy = object

for name, mod in [
    ("harbor", harbor),
    ("harbor.environments", h_env),
    ("harbor.environments.docker", h_env_d),
    ("harbor.environments.docker.docker", h_env_dd),
    ("harbor.environments.docker.utils", h_env_du),
    ("harbor.models", h_mod),
    ("harbor.models.task", h_mod_t),
    ("harbor.models.task.config", h_mod_tc),
]:
    sys.modules[name] = mod

sys.path.insert(0, sys.argv[1])
import egress

# Non-QM default: no cap_drop override added
plain_bl = egress.BlocklistDockerEnvironment()
assert "extra_docker_compose" not in plain_bl.init_kwargs
assert plain_bl._cap_drop_compose is None

# QM egress cell: CAP_NET_RAW compose override added
qm_bl = egress.BlocklistDockerEnvironment(cap_drop=["CAP_NET_RAW"])
files = qm_bl.init_kwargs["extra_docker_compose"]
assert len(files) == 1
assert json.loads(Path(files[0]).read_text()) == {"services": {"main": {"cap_drop": ["CAP_NET_RAW"]}}}
qm_bl._cap_drop_compose.cleanup()

# QM plain Docker cell (non-egress): CapDropDockerEnvironment adds compose override
qm_plain = egress.CapDropDockerEnvironment(cap_drop=["CAP_NET_RAW"])
pfiles = qm_plain.init_kwargs["extra_docker_compose"]
assert len(pfiles) == 1
assert json.loads(Path(pfiles[0]).read_text()) == {"services": {"main": {"cap_drop": ["CAP_NET_RAW"]}}}
qm_plain._cap_drop_compose.cleanup()

# Cleanup on super().__init__ failure leaves no temp dir behind
seen_path = []
orig_apply = egress._apply_cap_drop
def spy_apply(*a, **k):
    tmp = orig_apply(*a, **k)
    if tmp is not None:
        seen_path.append(Path(tmp.name))
    return tmp
egress._apply_cap_drop = spy_apply
try:
    try:
        egress.CapDropDockerEnvironment(cap_drop=["CAP_NET_RAW"], fail_init=True)
        raise AssertionError("expected boom")
    except RuntimeError as exc:
        assert "boom" in str(exc)
    assert len(seen_path) == 1 and not seen_path[0].exists()
finally:
    egress._apply_cap_drop = orig_apply

# Invalid cap_drop values rejected loudly
for bad in ["CAP_NET_RAW", ["cap_net_raw"], [""], [1]]:
    try:
        egress.BlocklistDockerEnvironment(cap_drop=bad)
        raise AssertionError(f"expected error for {bad!r}")
    except RuntimeError as exc:
        assert "HE-FRONTIER-004 cap_drop must be a list of capability names" in str(exc)

# WeekDockerEnvironment keeps HE-WEEK-001 error message
try:
    egress.WeekDockerEnvironment(week={"repo": "/w", "base_commit": "abc", "install": "true", "cap_drop": ["bad"]})
    raise AssertionError("expected HE-WEEK-001")
except RuntimeError as exc:
    assert "HE-WEEK-001 week.cap_drop must be a list of capability names" in str(exc)

print("OK")
`,
      [FH],
    );
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout.trim()).toBe('OK');
  });
});

describe('agents.py FrontierQm._qm_start CapDrop enforcement and read-only mount', () => {
  test('enforces CAP_NET_RAW before starting Postgres/core, mounts task-capdrop.json read-only under umask 077, and never touches week /data/shim', () => {
    const scratch = tempDir('he-qm-agents-');
    const res = runPython(
      String.raw`import asyncio, json, os, stat, sys
from pathlib import Path

os.umask(0o077)
sys.path[:0] = [sys.argv[1], sys.argv[2]]
import agents

class Res:
    def __init__(self, stdout="", rc=0):
        self.stdout, self.stderr, self.return_code = stdout, "", rc

class FakeEnv:
    session_id = "trial-qm-capdrop-1"
    def __init__(self, cap_bnd="000001fffffddfff", bnd_rc=0):
        self.cap_bnd = cap_bnd
        self.bnd_rc = bnd_rc
    async def exec(self, command="", **kw):
        if "CapBnd" in command:
            return Res(f"CapBnd:\t{self.cap_bnd}\n" if self.cap_bnd is not None else "", rc=self.bnd_rc)
        if "agent.mjs" in command or "daemon" in command or "pid" in command:
            return Res('{"ok":true}\n')
        return Res("")

def make_agent(logs_dir: Path, docker_fn, week=None):
    a = agents.FrontierQm.__new__(agents.FrontierQm)
    a.logs_dir = logs_dir
    a._frontier_model = "anthropic:claude-opus-5-5"
    a._frontier_checks = {}
    a._frontier_week = week
    a._frontier_week_record = {}
    a._qm_slot = {"token": "tok-test", "base_url": "http://proxy.invalid/t/anthropic"}
    a._qm_secrets = []
    a._qm_names = []
    a._qm_core = ""
    a._qm_dir = None
    a._qm_main = lambda env: asyncio.sleep(0, result="main-cid-123")
    a._qm_target = lambda env: asyncio.sleep(0, result="target-cid-456")
    a.exec_as_root = lambda env, command="": asyncio.sleep(0, result=Res(""))
    a._docker = docker_fn
    async def fake_qm_call(kind, *args, **kw):
        if kind == "health":
            return {"http": 200}
        if kind == "admin" and args[0] == "POST":
            return {"http": 201, "body": {"id": "sbx-1"}}
        return {"http": 200, "body": {}}
    a._qm_call = fake_qm_call
    return a

async def main():
    # 1. Non-week FrontierQm mounts task-capdrop.json read-only in /opt/he-qm and adds no host /data/shim bind
    calls = []
    async def ok_docker(*args, **kw):
        calls.append(args)
        if args[0] == "inspect":
            return 0, '[["CAP_NET_RAW"],false,null]\n', ""
        if args[0] == "exec" and "psql" in args:
            return 2, "", "psql: error: fe_sendauth: no password supplied"
        if args[0] == "cp":
            Path(args[2]).write_text("inspect -f ...\n")
        return 0, "", ""

    logs = Path(sys.argv[3]) / "ok"
    logs.mkdir(parents=True)
    a = make_agent(logs, ok_docker)
    await a._qm_start(FakeEnv())

    assert a._frontier_checks["qm_task_cap_drop"] == ["CAP_NET_RAW"]
    mounts_dir = a._qm_dir / "mounts"
    cap_file = mounts_dir / "task-capdrop.json"
    assert cap_file.read_text() == '["CAP_NET_RAW"]\n'
    assert stat.S_IMODE(mounts_dir.stat().st_mode) == 0o755
    assert stat.S_IMODE(cap_file.stat().st_mode) == 0o644
    core_runs = [c for c in calls if c[0] == "run" and f"{mounts_dir}:/opt/he-qm:ro" in c]
    assert len(core_runs) == 1, f"expected read-only mount on core docker run, got {calls}"
    assert not any("/data/shim" in arg for arg in core_runs[0]), f"unexpected host /data/shim mount: {core_runs[0]}"
    await a._qm_stop(FakeEnv())
    assert not a._qm_dir.exists()

    # 2. Week restart: host never touches or chmods week/data/shim even if a symlink points to a sentinel dir
    week_state = Path(sys.argv[3]) / "week-state"
    (week_state / "data").mkdir(parents=True)
    sentinel = Path(sys.argv[3]) / "sentinel-dir"
    sentinel.mkdir(mode=0o700)
    sentinel.chmod(0o700)
    (week_state / "data" / "shim").symlink_to(sentinel)
    week_calls = []
    async def week_docker(*args, **kw):
        week_calls.append(args)
        if args[0] == "ps":
            return 0, "", ""
        if args[0] == "inspect":
            return 0, '[["CAP_NET_RAW"],false,null]\n', ""
        if args[0] == "exec" and "psql" in args:
            return 2, "", "psql: error: fe_sendauth: no password supplied"
        if args[0] == "exec" and "node" in args:
            return 3, "", ""
        if args[0] == "cp":
            Path(args[2]).write_text("inspect -f ...\n")
        return 0, "", ""

    logs_w = Path(sys.argv[3]) / "week-ok"
    logs_w.mkdir(parents=True)
    w = make_agent(logs_w, week_docker, week={"ticket": 2, "qm": {"state": str(week_state), "thread": "wk-1"}})
    w._qm_week_db = lambda: asyncio.sleep(0, result="sessions=1")
    await w._qm_start(FakeEnv())
    assert stat.S_IMODE(sentinel.stat().st_mode) == 0o700, "symlink target mode must remain untouched"
    assert list(sentinel.iterdir()) == [], "host must never write through week/data/shim symlink"
    assert (w._qm_dir / "mounts" / "task-capdrop.json").read_text() == '["CAP_NET_RAW"]\n'
    await w._qm_stop(FakeEnv())

    # 3. Missing CAP_NET_RAW, Privileged=true, CapAdd=[NET_RAW], or CapBnd retaining bit 13 fail fast before docker run
    bad_cases = [
        ('[null,false,null]\n', "000001fffffddfff", 0, "does not drop CAP_NET_RAW"),
        ('[[],false,null]\n', "000001fffffddfff", 0, "does not drop CAP_NET_RAW"),
        ('[["CAP_SYS_PTRACE"],false,null]\n', "000001fffffddfff", 0, "does not drop CAP_NET_RAW"),
        ('[["CAP_NET_RAW"],true,null]\n', "000001fffffddfff", 0, "Privileged"),
        ('[["ALL"],false,["NET_RAW"]]\n', "000001fffffddfff", 0, "CapAdd"),
        ('[["CAP_NET_RAW"],false,null]\n', "000001fffffdffff", 0, "CapBnd"),
        ('[["CAP_NET_RAW"],false,null]\n', None, 1, "could not read task container CapBnd"),
    ]
    for idx, (cap_json, cap_bnd, bnd_rc, expect_msg) in enumerate(bad_cases):
        seen = []
        async def missing_cap_docker(*args, _cj=cap_json, _seen=seen, **kw):
            _seen.append(args)
            if args[0] == "inspect":
                return 0, _cj, ""
            return 0, "", ""
        logs_m = Path(sys.argv[3]) / f"missing-{idx}"
        logs_m.mkdir(parents=True)
        m = make_agent(logs_m, missing_cap_docker)
        try:
            await m._qm_start(FakeEnv(cap_bnd=cap_bnd, bnd_rc=bnd_rc))
            raise AssertionError(f"expected HE-QM-002 for case {idx}")
        except RuntimeError as exc:
            assert expect_msg in str(exc), f"case {idx}: expected {expect_msg!r} in {exc!r}"
        assert not any(c[0] == "run" for c in seen), f"docker run must not execute for case {idx}: {seen}"

    # 4. Inspect failure raises HE-QM-002
    async def bad_docker(*args, **kw):
        if args[0] == "inspect":
            return 0, "not-json", ""
        return 0, "", ""
    logs_bad = Path(sys.argv[3]) / "bad"
    logs_bad.mkdir(parents=True)
    b = make_agent(logs_bad, bad_docker)
    try:
        await b._qm_start(FakeEnv())
        raise AssertionError("expected HE-QM-002")
    except RuntimeError as exc:
        assert "HE-QM-002 could not read the task container's dropped capabilities" in str(exc)

asyncio.run(main())
print("OK")
`,
      [STUB, FH, scratch],
    );
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout.trim()).toBe('OK');
  });
});

describe('mcp-at-scale jobEnvironment drops CAP_NET_RAW on QM cells only', () => {
  test('qm gets cap_drop under both plain and egress modes; non-QM cells stay unchanged', () => {
    expect(jobEnvironment({ egress: true, harness: 'qm' })).toEqual({
      import_path: EGRESS_ENVIRONMENT,
      delete: true,
      kwargs: { cap_drop: [...QM_CAP_DROP] },
    });
    expect(jobEnvironment({ egress: false, harness: 'qm' })).toEqual({
      import_path: CAP_DROP_ENVIRONMENT,
      delete: true,
      kwargs: { cap_drop: [...QM_CAP_DROP] },
    });
    expect(jobEnvironment({ egress: true, harness: 'codex' })).toEqual({
      import_path: EGRESS_ENVIRONMENT,
      delete: true,
    });
    expect(jobEnvironment({ egress: false, harness: 'codex' })).toEqual({
      import_path: 'harbor.environments.docker.docker:DockerEnvironment',
      delete: true,
    });

    const outPlain = tempDir('he-qm-mcp-plain-');
    writeJobs({ out: outPlain, variants: ['qm', 'codex'], rungs: ['30'], brokerPort: 8791, requestId: 'listing' });
    const qmPlainCfg = JSON.parse(readFileSync(join(outPlain, 'configs', 'qm__r30.json'), 'utf8'));
    const codexPlainCfg = JSON.parse(readFileSync(join(outPlain, 'configs', 'codex__r30.json'), 'utf8'));
    expect(qmPlainCfg.environment).toEqual({
      import_path: CAP_DROP_ENVIRONMENT,
      delete: true,
      kwargs: { cap_drop: ['CAP_NET_RAW'] },
    });
    expect(codexPlainCfg.environment).toEqual({
      import_path: 'harbor.environments.docker.docker:DockerEnvironment',
      delete: true,
    });

    const outEgress = tempDir('he-qm-mcp-egress-');
    writeJobs({ out: outEgress, variants: ['qm', 'codex'], rungs: ['30'], brokerPort: 8791, requestId: 'listing', egress: true });
    const qmEgressCfg = JSON.parse(readFileSync(join(outEgress, 'configs', 'qm__r30.json'), 'utf8'));
    const codexEgressCfg = JSON.parse(readFileSync(join(outEgress, 'configs', 'codex__r30.json'), 'utf8'));
    expect(qmEgressCfg.environment).toEqual({
      import_path: EGRESS_ENVIRONMENT,
      delete: true,
      kwargs: { cap_drop: ['CAP_NET_RAW'] },
    });
    expect(codexEgressCfg.environment).toEqual({
      import_path: EGRESS_ENVIRONMENT,
      delete: true,
    });
  });
});
