// review-proven-bugs: no session can run off the pinned gstack (internal-task's check, 2026-11-30), keyless.
// - The overlay wrappers answer gstack's config with update_check=false and auto_upgrade=false, run the counted adapter
//   instead of exec'ing it, and record gstack's HEAD at the end (review-rig-lib.sh, run here with stubs).
// - session.ts refuses a session off the internal network, and refuses the result when the recorded HEAD is missing or is
//   not the image's pinned commit; qm-session.ts refuses it when QM's deployment layer changed under the turn.
// - GSTACK_REF in both overlay Dockerfiles is a label, and the build installs GSTACK_COMMIT by sha.
import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { GSTACK_PIN, gstackPinCheck, imageRefusal, networkRefusal, pinTerminal } from '../../scripts/review-proven-bugs/rig/session.ts';
import { layerAfterTurn } from '../../scripts/review-proven-bugs/rig/qm-session.ts';
import { armSpec } from '../../scripts/review-proven-bugs/rig/prompt.ts';

const ROOT = resolve(import.meta.dir, '..', '..');
const tmp = mkdtempSync(join(tmpdir(), 'rpb-pin-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const PIN = '72eb8c3bb551ef44829173d2a48682c998e66b4e';
const GIT_ENV = { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: tmp, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };

function fakeGstack(dir: string) {
  const g = (...a: string[]) => { const r = spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8', env: GIT_ENV }); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
  mkdirSync(join(dir, 'bin'), { recursive: true });
  spawnSync('git', ['init', '-q', dir], { env: GIT_ENV });
  writeFileSync(join(dir, 'bin', 'gstack-config'), '#!/bin/sh\necho "$@" >> "$CONFIG_LOG"\n');
  chmodSync(join(dir, 'bin', 'gstack-config'), 0o755);
  g('add', '.'); g('commit', '-q', '-m', 'pinned');
  const first = g('rev-parse', 'HEAD');
  g('commit', '-q', '--allow-empty', '-m', 'later release');
  const later = g('rev-parse', 'HEAD');
  g('checkout', '-q', first);
  return { first, later, g };
}

function runWrapper(name: string, realAdapter: string, gstack: boolean) {
  const dir = join(tmp, name);
  const logs = join(dir, 'logs'), state = join(dir, 'state'), gs = join(dir, 'gstack');
  mkdirSync(logs, { recursive: true }); mkdirSync(state, { recursive: true });
  const repo = gstack ? fakeGstack(gs) : null;
  const real = join(dir, 'adapter.real.sh');
  writeFileSync(real, '#!/bin/bash\n' + realAdapter.replaceAll('$LATER', repo?.later ?? '') + '\n');
  chmodSync(real, 0o755);
  const script = '. ' + join(ROOT, 'harnesses/_gstack/wrapper-lib.sh') + ' && . ' + join(ROOT, 'harnesses/_gstack/review-rig-lib.sh') + (gstack ? ' && rr_first_run_answers' : '') + ' && rr_handoff_and_record --flag';
  const r = spawnSync('bash', ['-c', script], { encoding: 'utf8', env: { ...GIT_ENV, HE_LOG_DIR: logs, HE_SESSION_STATE_DIR: state, HE_TIME_BUDGET_S: '300', HE_TRIAL_ID: name, GSTACK_DIR: gs, GSTACK_WRAP_REAL: real, GSTACK_STATE_ROOT: join(state, 'gstack'), CONFIG_LOG: join(dir, 'config.log') } });
  return { r, logs, repo, dir };
}

describe('overlay wrapper', () => {
  test('first-run answers turn the update check and auto-upgrade off', () => {
    const w = runWrapper('answers', 'exit 0', true);
    expect(w.r.status).toBe(0);
    expect(readFileSync(join(w.dir, 'config.log'), 'utf8').split('\n').filter(Boolean)).toEqual(['set telemetry off', 'set update_check false', 'set auto_upgrade false', 'set routing_declined true']);
  });
  test('the counted adapter runs with its arguments and exit code, and the HEAD it ended at is recorded', () => {
    const w = runWrapper('same', 'echo "args $*" > "$HE_LOG_DIR/real.txt"; exit 7', true);
    expect(w.r.status).toBe(7);
    expect(readFileSync(join(w.logs, 'real.txt'), 'utf8')).toBe('args --flag\n');
    expect(readFileSync(join(w.logs, 'gstack-head-end.txt'), 'utf8').trim()).toBe(w.repo!.first);
    expect(readFileSync(join(w.logs, 'gstack-register.log'), 'utf8')).toContain('gstack HEAD at the end of the session: ' + w.repo!.first);
  });
  test('a checkout that moved during the session is recorded as moved; a plain image records none', () => {
    const w = runWrapper('moved', 'git -C "$GSTACK_DIR" checkout -q $LATER', true);
    expect(readFileSync(join(w.logs, 'gstack-head-end.txt'), 'utf8').trim()).toBe(w.repo!.later);
    const p = runWrapper('plain', 'exit 0', false);
    expect(readFileSync(join(p.logs, 'gstack-head-end.txt'), 'utf8').trim()).toBe('none');
  });
  test('both overlay adapters end with the recording handoff, not exec', () => {
    for (const h of ['claude-code', 'codex']) {
      const a = readFileSync(join(ROOT, 'harnesses', h, 'gstack', 'adapter.sh'), 'utf8');
      expect(a.trim().split('\n').at(-1)).toBe('rr_handoff_and_record "$@"');
      expect(a).not.toMatch(/^wrap_handoff/m);
    }
  });
});

describe('session.ts', () => {
  const logs = (name: string, head: string | null) => { const d = join(tmp, 'logs-' + name); mkdirSync(d, { recursive: true }); if (head !== null) writeFileSync(join(d, 'gstack-head-end.txt'), head + '\n'); return d; };
  test('imageRefusal and gstackPinCheck compare image label and end HEAD to frozen GSTACK_PIN', () => {
    const other = 'a'.repeat(40);
    expect(GSTACK_PIN).toBe(PIN);
    expect(imageRefusal({ overlay: 'claude-code', commit: PIN } as any, armSpec('H1-told'))).toBeNull();
    expect(imageRefusal({ overlay: 'claude-code', commit: other } as any, armSpec('H1-told'))).toContain('frozen gstack pin ' + PIN);
    expect(gstackPinCheck(armSpec('H1-told'), PIN, logs('ok', PIN))).toMatchObject({ ok: true, expected: PIN, pinned: PIN, head_end: PIN, note: null });
    // Even if end HEAD matches a non-frozen image label, comparing against frozen GSTACK_PIN fails.
    expect(gstackPinCheck(armSpec('H1-told'), other, logs('wrong-img', other))).toMatchObject({ ok: false, detail: 'image gstack commit is ' + other + ', not frozen pin ' + PIN });
    expect(gstackPinCheck(armSpec('H2-installed'), PIN, logs('moved', other))).toMatchObject({ ok: false, detail: 'gstack ended at ' + other + ', not frozen pin ' + PIN });
  });
  test('missing end HEAD or pin mismatch on installed/told yields rig_pin_mismatch (not a scored gap); plain arms keep timeout', () => {
    const d = logs('killed', null);
    writeFileSync(join(d, 'gstack-register.log'), '2026-11-30T21:00:00Z gstack-wrap[t] claude-code overlay: gstack 1.105.4.0 at ' + PIN + ' bun 1.4.4\n');
    const missing = gstackPinCheck(armSpec('H1-told'), PIN, d);
    expect(missing).toMatchObject({ ok: false, head_start: PIN, head_end: null });
    expect(missing.detail).toContain('gstack end HEAD is missing');
    expect(missing.detail).toContain(PIN);

    const timeout = { state: 'timeout' as const, detail: 'exit 124' };
    expect(pinTerminal(timeout, missing).state).toBe('rig_pin_mismatch');
    expect(pinTerminal(timeout, gstackPinCheck(armSpec('H2-installed'), PIN, logs('killed-nolog', null))).state).toBe('rig_pin_mismatch');
    expect(pinTerminal(timeout, gstackPinCheck(armSpec('H1-told'), PIN, logs('moved2', 'b'.repeat(40)))).state).toBe('rig_pin_mismatch');
    expect(pinTerminal(timeout, gstackPinCheck(armSpec('H1-told'), 'c'.repeat(40), logs('wrong-img2', 'c'.repeat(40)))).state).toBe('rig_pin_mismatch');
    expect(pinTerminal(timeout, gstackPinCheck(armSpec('H1-told'), PIN, logs('ok-timeout', PIN)))).toEqual(timeout);

    // Plain arms carry no gstack: missing or 'none' end HEAD is ok; a gstack checkout on a plain arm is rig_pin_mismatch.
    expect(pinTerminal(timeout, gstackPinCheck(armSpec('H1-plain'), null, logs('plain-killed', null)))).toEqual(timeout);
    expect(gstackPinCheck(armSpec('H1-plain'), null, logs('plain', 'none')).ok).toBe(true);
    expect(gstackPinCheck(armSpec('H1-plain'), null, logs('plain2', PIN)).ok).toBe(false);
    expect(pinTerminal(timeout, gstackPinCheck(armSpec('H1-plain'), null, logs('plain2', PIN))).state).toBe('rig_pin_mismatch');
  });
  test('only an internal docker network runs a session', () => {
    expect(networkRefusal(null, () => 'true')).toContain('no --network');
    expect(networkRefusal('bridge', () => 'false')).toContain('not internal');
    expect(networkRefusal('rpb-net', () => null)).toContain('unreadable');
    expect(networkRefusal('rpb-net', () => 'true')).toBeNull();
  });
});

test('qm-session.ts: the deployment layer after the turn must be the edition put before it, or empty on a plain arm', () => {
  const put = { skills: [{ path: 'skills/gstack-review/SKILL.md', content: 'body' }, { path: 'skills/gstack-review/scripts/diff-base.sh', content: 'sh' }] };
  expect(layerAfterTurn(put, { http: 200, body: { bundle: { skills: [...put.skills].reverse() } } })).toEqual({ ok: true, detail: null });
  expect(layerAfterTurn(put, { http: 200, body: { bundle: { skills: [{ ...put.skills[0]!, content: 'changed' }, put.skills[1]] } } }).ok).toBe(false);
  expect(layerAfterTurn(put, { http: 200, body: { bundle: { skills: put.skills.map((f) => ({ path: f.path })) } } }).ok).toBe(true);
  expect(layerAfterTurn(put, { http: 500, body: null }).ok).toBeNull();
  expect(layerAfterTurn(put, null).ok).toBeNull();
  expect(layerAfterTurn(null, { http: 404, body: null }).ok).toBe(true);
  expect(layerAfterTurn(null, { http: 200, body: { bundle: { skills: put.skills } } }).ok).toBe(false);
});

test('GSTACK_REF is a label next to its comment, and the build installs GSTACK_COMMIT by sha', () => {
  for (const h of ['claude-code', 'codex']) {
    const d = readFileSync(join(ROOT, 'harnesses', h, 'gstack', 'Dockerfile'), 'utf8');
    expect(d).toMatch(/# GSTACK_REF is a label only[^\n]*\n#[^\n]*\n(?:#[^\n]*\n)*ARG GSTACK_REF=stable/);
    expect(d).toContain('git fetch --depth 1 origin "${GSTACK_COMMIT}"');
    expect(d).toContain('test "$(git rev-parse HEAD)" = "${GSTACK_COMMIT}"');
  }
});
