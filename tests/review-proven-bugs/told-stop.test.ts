// Told-arm exposure stop watcher and arm-scoped container sweep (internal-task WP2), keyless.
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SessionRecord } from '../../scripts/review-proven-bugs/rig/record.ts';
import { containersForArm, evaluateToldStop, isArmContainer, readArmSessions, sessionWidenedMatched, sweepArmContainers } from '../../scripts/review-proven-bugs/rig/told-stop.ts';

const tmp = mkdtempSync(join(tmpdir(), 'rpb-told-stop-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const sess = (o: Partial<SessionRecord['exposure']>): Pick<SessionRecord, 'exposure'> => ({
  exposure: {
    skill_opened: true,
    skill_open_how: 'slash command /review',
    first_step_matched: false,
    first_step_matched_strict: false,
    first_step_matched_widened: false,
    first_step: null,
    readers_started: [],
    readers_returned: [],
    readers_refused: 0,
    second_model: null,
    note: null,
    ...o,
  },
});

describe('evaluateToldStop (widened marker)', () => {
  test('H4-told r2 shape: 4 sessions opened with base-branch detection (strict 0, widened 4) does NOT stop', () => {
    const sessions = [
      sess({ first_step_matched_strict: false, first_step_matched_widened: true, first_step: 'git remote get-url origin; git branch --show-current' }),
      sess({ first_step_matched_strict: false, first_step_matched_widened: true, first_step: 'git branch --show-current && git fetch origin master' }),
      sess({ first_step_matched_strict: false, first_step_matched_widened: true, first_step: 'git remote get-url origin; git branch --show-current' }),
      sess({ first_step_matched_strict: false, first_step_matched_widened: true, first_step: 'git rev-parse --verify origin/main' }),
    ];
    const d = evaluateToldStop(sessions, { arm: 'H4-told' });
    expect(d).toMatchObject({ stop: false, reason: null, checked: 4, opened: 4, matched_widened: 4, matched_strict: 0 });
  });

  test('pre-E1 session records without first_step_matched_widened fall back to testing first_step against the widened marker', () => {
    const legacy = {
      exposure: {
        skill_opened: true,
        skill_open_how: 'slash command /review',
        first_step_matched: false,
        first_step: 'git remote get-url origin 2>/dev/null; echo "---"; git branch --show-current',
        readers_started: [],
        readers_returned: [],
        readers_refused: 0,
        second_model: null,
        note: null,
      },
    };
    expect(sessionWidenedMatched(legacy)).toBe(true);
    expect(evaluateToldStop([legacy, legacy, legacy, legacy], { arm: 'H4-told' })).toMatchObject({ stop: false, matched_widened: 4, matched_strict: 0 });
  });

  test('stops when 0 of the first 4 sessions match the widened marker or 0 opened', () => {
    const nonMatch = sess({ first_step_matched_strict: false, first_step_matched_widened: false, first_step: 'cat README.md' });
    expect(evaluateToldStop([nonMatch, nonMatch, nonMatch], { arm: 'H4-told' }).stop).toBe(false);
    const d1 = evaluateToldStop([nonMatch, nonMatch, nonMatch, nonMatch], { arm: 'H4-told' });
    expect(d1).toMatchObject({ stop: true, opened: 4, matched_widened: 0, matched_strict: 0 });
    expect(d1.reason).toContain('TOLD STOP: H4-told first 4 sessions: skill opened 4, first_step_matched_widened 0');

    const unopened = sess({ skill_opened: false, first_step_matched_strict: false, first_step_matched_widened: false });
    const d2 = evaluateToldStop([unopened, unopened, unopened, unopened], { arm: 'H2-told' });
    expect(d2).toMatchObject({ stop: true, opened: 0, matched_widened: 0 });
  });
});

describe('arm-scoped container sweep (regression for r2 H4-plain autoclip kill)', () => {
  const running = [
    'he-rpb-pilot-h4-told-mx462g2nuvv',
    'he-rpb-pilot-h4-plain-mx462nfnn8i',
    'he-rpb-pilot-h1-told-mx40jzphn33',
    'he-rpb-pilot-h4-told-mx462g2nuvv-core-1',
    'unrelated-h4-told-helper',
  ];

  test('matches only containers of the watched arm, never the next arm', () => {
    expect(isArmContainer('he-rpb-pilot-h4-told-mx462g2nuvv', 'H4-told')).toBe(true);
    expect(isArmContainer('he-rpb-pilot-h4-plain-mx462nfnn8i', 'H4-told')).toBe(false);
    expect(isArmContainer('he-rpb-pilot-h1-told-mx40jzphn33', 'H4-told')).toBe(false);
    expect(isArmContainer('unrelated-h4-told-helper', 'H4-told')).toBe(false);
    expect(containersForArm(running, 'H4-told')).toEqual([
      'he-rpb-pilot-h4-told-mx462g2nuvv',
      'he-rpb-pilot-h4-told-mx462g2nuvv-core-1',
    ]);
    expect(containersForArm(running, 'H4-plain')).toEqual(['he-rpb-pilot-h4-plain-mx462nfnn8i']);
  });

  test('sweepArmContainers kills only the watched arm containers and leaves H4-plain autoclip untouched', () => {
    const killed: string[][] = [];
    const swept = sweepArmContainers('H4-told', { list: () => running, kill: (xs) => killed.push(xs) });
    expect(swept).toEqual(['he-rpb-pilot-h4-told-mx462g2nuvv', 'he-rpb-pilot-h4-told-mx462g2nuvv-core-1']);
    expect(killed).toEqual([['he-rpb-pilot-h4-told-mx462g2nuvv', 'he-rpb-pilot-h4-told-mx462g2nuvv-core-1']]);

    const noneKilled: string[][] = [];
    expect(sweepArmContainers('H2-told', { list: () => running, kill: (xs) => noneKilled.push(xs) })).toEqual([]);
    expect(noneKilled).toEqual([]);
  });

  test('readArmSessions reads only the requested arm under results/sessions/<arm>/', () => {
    const r = join(tmp, 'results');
    const mk = (arm: string, unit: string, opened: boolean, widened: boolean) => {
      const dir = join(r, 'sessions', arm, 'p1', unit);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'session.json'), JSON.stringify({ arm_id: arm, unit, ...sess({ skill_opened: opened, first_step_matched_widened: widened }) }));
    };
    mk('H4-told', 'u1', true, true);
    mk('H4-told', 'u2', true, true);
    mk('H4-plain', 'u1', false, false);
    const got = readArmSessions(r, 'H4-told');
    expect(got.map((x) => x.record.unit)).toEqual(['u1', 'u2']);
  });
});

describe('counted mode disables told-stop (Item 6)', () => {
  test('evaluateToldStop returns stop=false when counted=true even with 0 opens and 0 matches', () => {
    const bad = sess({ skill_opened: false, first_step_matched_strict: false, first_step_matched_widened: false, first_step: 'cat README.md' });
    expect(evaluateToldStop([bad, bad, bad, bad], { arm: 'H4-told' }).stop).toBe(true);
    expect(evaluateToldStop([bad, bad, bad, bad], { arm: 'H4-told', counted: true })).toMatchObject({
      arm: 'H4-told',
      checked: 0,
      stop: false,
      reason: null,
    });
  });

  test('told-stop CLI exits 0 with stop=false when --counted is passed', () => {
    const { spawnSync } = require('node:child_process');
    const { resolve } = require('node:path');
    const ROOT = resolve(import.meta.dir, '..', '..');
    const r = join(tmp, 'results-counted');
    for (let i = 1; i <= 4; i++) {
      const dir = join(r, 'sessions', 'H4-told', 'p1', 'u' + i);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'session.json'), JSON.stringify({ arm_id: 'H4-told', unit: 'u' + i, ...sess({ skill_opened: false, first_step_matched_widened: false }) }));
    }
    const pilotCli = spawnSync(process.execPath, [join(ROOT, 'scripts/review-proven-bugs/rig/told-stop.ts'), '--arm', 'H4-told', '--results', r], { encoding: 'utf8', env: { PATH: process.execPath.replace(/\/[^/]+$/, '') + ':/usr/local/bin:/usr/bin:/bin', HOME: tmp } });
    expect(pilotCli.status).toBe(3);
    const countedCli = spawnSync(process.execPath, [join(ROOT, 'scripts/review-proven-bugs/rig/told-stop.ts'), '--arm', 'H4-told', '--results', r, '--counted'], { encoding: 'utf8', env: { PATH: process.execPath.replace(/\/[^/]+$/, '') + ':/usr/local/bin:/usr/bin:/bin', HOME: tmp } });
    expect(countedCli.status).toBe(0);
    expect(JSON.parse(countedCli.stdout)).toMatchObject({ stop: false, reason: null });
  });
});
