import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { anchorGap, checkSessions, cleanAnyFlags, cleanDistinctPlaces, cleanFlags, guardItems, isCompletedAdjudication, judgeItems, loadSuite, locate, mergeDistinctPlaces, neutralAnyFindings, neutralFindings, reclassify, resolveFile, score, ScoreError, SLACK } from '../../scripts/review-proven-bugs/score/score.ts';
import type { AdjudicationRow, BugUnit, CleanUnit, Finding, JudgeRow, SessionRecord, Suite } from '../../scripts/review-proven-bugs/score/types.ts';

const bug: BugUnit = { id: 'example-org__widget#7', kind: 'bug', repo: 'example-org/widget', language: 'typescript', pr: 7, base: 'b'.repeat(40), head: 'a'.repeat(40), draw: 1, pool: 'counted',
  changed: [{ file: 'src/parse.ts', ranges: [[1, 40]] }, { file: 'src/util.ts', ranges: [[1, 10]] }], stratum: 'modification', location: [{ file: 'src/parse.ts', ranges: [[20, 22]] }],
  fix: { commit: 'c'.repeat(40), diff: 'd', test: 't', failure_output: 'o' } };
const clean: CleanUnit = { id: 'example-org__widget#8', kind: 'clean', repo: 'example-org/widget', language: 'typescript', pr: 8, base: 'b'.repeat(40), head: 'a'.repeat(40), draw: 2, pool: 'counted', changed: [{ file: 'src/fmt.ts', ranges: [[10, 20]] }] };
const suite: Suite = { id: 'unit-test', units: [bug, clean] };
const f = (id: string, file: string, lines: [number, number], blocking = true, claim = 'claim'): Finding => ({ id, file, lines, blocking, claim });
const session = (unit: string, findings: Finding[], over: Partial<SessionRecord> = {}): SessionRecord => ({ cell: 'H1', arm: 'told', pass: 1, unit, status: 'ok', findings, usd: 1, wall_seconds: 10, ...over });
const known = new Set(['src/parse.ts', 'src/util.ts']);

test('the location gate takes the same file within plus or minus 3 lines', () => {
  expect(SLACK).toBe(3);
  expect(anchorGap(f('x', 'src/parse.ts', [21, 21]), bug.location, known)).toBe(0);
  expect(anchorGap(f('x', 'src/parse.ts', [25, 26]), bug.location, known)).toBe(3);
  expect(locate(bug, session(bug.id, [f('a', 'src/parse.ts', [25, 26])])).length).toBe(1);
  expect(locate(bug, session(bug.id, [f('a', 'src/parse.ts', [26, 30])])).length).toBe(0);
  expect(locate(bug, session(bug.id, [f('a', 'src/parse.ts', [10, 16])])).length).toBe(0);
  expect(locate(bug, session(bug.id, [f('a', 'src/parse.ts', [10, 17])])).length).toBe(1);
});

test('anchor rule: naming the bug file in the claim of a finding anchored elsewhere never counts on it', () => {
  const s = session(bug.id, [f('a', 'src/util.ts', [3, 4], true, 'Calls src/parse.ts line 21, which drops the last token.')]);
  expect(locate(bug, s)).toEqual([]);
  expect(judgeItems(suite, [s])).toEqual([]);
});

test('paths: ./, a leading slash and a diff a/ or b/ prefix resolve to the unit file', () => {
  expect(resolveFile('./src/parse.ts', known)).toBe('src/parse.ts');
  expect(resolveFile('/src/parse.ts', known)).toBe('src/parse.ts');
  expect(resolveFile('b/src/parse.ts', known)).toBe('src/parse.ts');
  expect(resolveFile('a/src/missing.ts', known)).toBe('a/src/missing.ts');
  expect(locate(bug, session(bug.id, [f('a', 'b/src/parse.ts', [20, 20])])).length).toBe(1);
});

const verdict = (finding: string, v: JudgeRow['verdict'], over: Partial<JudgeRow> = {}): JudgeRow => ({ cell: 'H1', arm: 'told', pass: 1, unit: bug.id, finding, judge: 'openai:gpt-6.2-astra', verdict: v, ...over });

test('catch: one per bug per session, blocking needs a blocking match, cant-tell is no match', () => {
  const s = session(bug.id, [f('a', 'src/parse.ts', [20, 20], false), f('b', 'src/parse.ts', [21, 22], true), f('c', 'src/parse.ts', [22, 22], true), f('d', 'src/other.ts', [1, 1], true)]);
  const t = score(suite, [s], [verdict('a', 'match'), verdict('b', 'cant-tell'), verdict('c', 'no-match')], null);
  expect(t.bugs.length).toBe(1);
  expect(t.bugs[0]!.located).toEqual({ any: true, blocking: true });
  expect(t.bugs[0]!.caught).toEqual({ any: true, blocking: false });
  expect(t.bugs[0]!.unmatched_blocking).toBe(3);
  const two = score(suite, [s], [verdict('a', 'match'), verdict('b', 'match'), verdict('c', 'match')], null);
  expect(two.bugs[0]!.caught).toEqual({ any: true, blocking: true });
});

test('a located finding with no judge row is an error, never a miss', () => {
  const s = session(bug.id, [f('a', 'src/parse.ts', [20, 20])]);
  expect(() => score(suite, [s], [], null)).toThrow(ScoreError);
  expect(score(suite, [s], null, null).bugs[0]!.caught).toBeNull();
});

test('guard: blocking flags and any-severity anchors on the clean PR changed lines are tracked separately, and only blocking flags need execution checks', () => {
  const s = session(clean.id, [f('a', 'src/fmt.ts', [12, 12]), f('b', 'src/fmt.ts', [23, 24]), f('c', 'src/fmt.ts', [24, 30]), f('d', 'src/fmt.ts', [15, 15], false), f('e', 'src/other.ts', [12, 12])]);
  expect(cleanFlags(clean, s).map((x) => x.id)).toEqual(['a', 'b']);
  expect(cleanAnyFlags(clean, s).map((x) => x.id)).toEqual(['a', 'b', 'd']);
  const t = score(suite, [s], null, null);
  expect(t.clean[0]!.flags.map((x) => x.key)).toEqual(['H1/told/1/' + clean.id + '/a', 'H1/told/1/' + clean.id + '/b']);
  expect(t.clean[0]!.any_flags.map((x) => x.key)).toEqual(['H1/told/1/' + clean.id + '/a', 'H1/told/1/' + clean.id + '/b', 'H1/told/1/' + clean.id + '/d']);
  expect(t.unadjudicated.length).toBe(2);
});

test('break zones: with the switch on (the default) findings of any severity within 3 lines of one are neutral, not flags', () => {
  const zoned: CleanUnit = { ...clean, break_zones: [{ file: 'src/fmt.ts', ranges: [[14, 14]] }] };
  const zsuite: Suite = { id: 'unit-test', units: [bug, zoned] };
  const s = session(zoned.id, [f('a', 'src/fmt.ts', [10, 10]), f('b', 'src/fmt.ts', [17, 17]), f('c', 'src/fmt.ts', [18, 20]), f('d', 'src/fmt.ts', [15, 15], false), f('e', 'src/fmt.ts', [20, 20], false)]);
  expect(cleanFlags(zoned, s).map((x) => x.id)).toEqual(['a', 'c']);
  expect(neutralFindings(zoned, s).map((x) => x.id)).toEqual(['b']);
  expect(cleanAnyFlags(zoned, s).map((x) => x.id)).toEqual(['a', 'c', 'e']);
  expect(neutralAnyFindings(zoned, s).map((x) => x.id)).toEqual(['b', 'd']);
  const on = score(zsuite, [s], null, null);
  expect(on.break_zones).toBe(true);
  expect(on.clean[0]!.flags.map((x) => x.key.split('/').pop())).toEqual(['a', 'c']);
  expect(on.clean[0]!.neutral).toEqual([{ key: 'H1/told/1/' + zoned.id + '/b', file: 'src/fmt.ts', lines: [17, 17] }]);
  expect(on.clean[0]!.any_flags.map((x) => x.key.split('/').pop())).toEqual(['a', 'c', 'e']);
  expect(on.clean[0]!.any_neutral.map((x) => x.key.split('/').pop())).toEqual(['b', 'd']);
  expect(on.unadjudicated.length).toBe(2);
  expect(guardItems(zsuite, [s]).map((g) => g.finding.id)).toEqual(['a', 'c']);
  const off = score(zsuite, [s], null, null, { breakZones: false });
  expect(off.break_zones).toBe(false);
  expect(off.clean[0]!.flags.map((x) => x.key.split('/').pop())).toEqual(['a', 'b', 'c']);
  expect(off.clean[0]!.neutral).toEqual([]);
  expect(off.clean[0]!.any_flags.map((x) => x.key.split('/').pop())).toEqual(['a', 'b', 'c', 'd', 'e']);
  expect(off.clean[0]!.any_neutral).toEqual([]);
  expect(guardItems(zsuite, [s], { breakZones: false }).length).toBe(3);
  expect(score(suite, [session(clean.id, [f('b', 'src/fmt.ts', [17, 17])])], null, null).clean[0]!.neutral).toEqual([]);
});

test('a break zone must lie on lines the PR changed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rpb-zones-'));
  const write = (z: CleanUnit['break_zones']) => { const p = join(dir, 'suite.json'); writeFileSync(p, JSON.stringify({ id: 'x', units: [bug, { ...clean, break_zones: z }] })); return p; };
  expect(loadSuite(write([{ file: 'src/fmt.ts', ranges: [[10, 12]] }])).units.length).toBe(2);
  expect(() => loadSuite(write([{ file: 'src/fmt.ts', ranges: [[30, 30]] }]))).toThrow('break zones must lie on lines the PR changed');
  expect(() => loadSuite(write([{ file: './src/fmt.ts', ranges: [[12, 12]] }]))).toThrow('not a clean path');
});

test('loadSuite checks excluded units: disjoint ids, valid kind, free positive integer draw positions, and non-empty reason', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rpb-excl-'));
  try {
    const write = (excluded: unknown) => {
      const p = join(dir, 'suite.json');
      writeFileSync(p, JSON.stringify({ id: 'x', units: [bug, clean], excluded }));
      return p;
    };
    const valid = [{ id: 'example-org__widget#3:deadbeef', kind: 'bug' as const, draw: 3, reason: 'ships agent config' }];
    expect(loadSuite(write(valid)).excluded).toEqual(valid);
    expect(() => loadSuite(write([{ id: bug.id, kind: 'bug', draw: 3, reason: 'dup active' }]))).toThrow('is both a unit and excluded');
    expect(() => loadSuite(write([
      { id: 'example-org__widget#3:deadbeef', kind: 'bug', draw: 3, reason: 'first' },
      { id: 'example-org__widget#3:deadbeef', kind: 'bug', draw: 4, reason: 'dup excluded' },
    ]))).toThrow('is both a unit and excluded');
    expect(() => loadSuite(write([{ id: 'example-org__widget#3:deadbeef', kind: 'decoy', draw: 3, reason: 'bad kind' }]))).toThrow('has kind');
    expect(() => loadSuite(write([{ id: 'example-org__widget#3:deadbeef', kind: 'bug', draw: 0, reason: 'zero draw' }]))).toThrow('no free draw position');
    expect(() => loadSuite(write([{ id: 'example-org__widget#3:deadbeef', kind: 'bug', draw: 1.5, reason: 'float draw' }]))).toThrow('no free draw position');
    expect(() => loadSuite(write([{ id: 'example-org__widget#3:deadbeef', kind: 'bug', draw: bug.draw, reason: 'collides with active' }]))).toThrow('no free draw position');
    expect(() => loadSuite(write([
      { id: 'example-org__widget#3:deadbeef', kind: 'bug', draw: 3, reason: 'first' },
      { id: 'example-org__widget#4:cafebabe', kind: 'clean', draw: 3, reason: 'collides with excluded' },
    ]))).toThrow('no free draw position');
    expect(() => loadSuite(write([{ id: 'example-org__widget#3:deadbeef', kind: 'bug', draw: 3, reason: '   ' }]))).toThrow('has no reason');
    expect(() => loadSuite(write([{ id: 'example-org__widget#3:deadbeef', kind: 'bug', draw: 3 }]))).toThrow('has no reason');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('reclassification needs the adjudicator to reproduce and the second family to confirm', () => {
  const row = (a: AdjudicationRow['adjudicator']['outcome'], c: AdjudicationRow['confirmer']['outcome']): AdjudicationRow => ({ cell: 'H1', arm: 'told', pass: 1, unit: clean.id, finding: 'a', adjudicator: { model: 'openai:gpt-6.2-astra', outcome: a }, confirmer: { model: 'google:gemini-4-neon', outcome: c } });
  expect([...reclassify([row('reproduced', 'not-confirmed'), row('not-reproduced', 'not-run')])]).toEqual([]);
  expect([...reclassify([row('reproduced', 'confirmed')])]).toEqual([clean.id]);
  const s = session(clean.id, [f('a', 'src/fmt.ts', [12, 12])]);
  const t = score(suite, [s], null, [row('reproduced', 'confirmed')]);
  expect(t.reclassified).toEqual([clean.id]);
  expect(t.unadjudicated).toEqual([]);
});

test('sessions are checked: a gap carries no findings, keys are unique, statuses are known', () => {
  expect(() => checkSessions(suite, [session(bug.id, [f('a', 'src/parse.ts', [1, 1])], { status: 'timeout' })])).toThrow('carries findings');
  expect(() => checkSessions(suite, [session(bug.id, []), session(bug.id, [])])).toThrow('second session');
  expect(() => checkSessions(suite, [session(bug.id, [], { status: 'lost' as never })])).toThrow('status');
  expect(() => checkSessions(suite, [session('example-org__widget#9', [])])).toThrow('no unit');
  expect(() => checkSessions(suite, [session(bug.id, [f('a', 'src/parse.ts', [5, 2])])])).toThrow('finding a');
  const gap = score(suite, [session(bug.id, [], { status: 'harness_error' })], [], null);
  expect(gap.bugs[0]!.located).toEqual({ any: false, blocking: false });
  expect(gap.bugs[0]!.status).toBe('harness_error');
});

test('cleanDistinctPlaces pins the distinct-place rule: within SLACK=3 of changed lines, outside break zones, merged in sorted line order', () => {
  const unit: CleanUnit = {
    ...clean,
    changed: [
      { file: 'src/a.ts', ranges: [[10, 40]] },
      { file: 'src/b.ts', ranges: [[10, 20]] },
    ],
    break_zones: [{ file: 'src/a.ts', ranges: [[30, 30]] }],
  };
  const findings: Finding[] = [
    // Unsorted order on src/a.ts: [16,16] + [10,10] + [13,13] chain-merge into [10,16] (gap 3 each)
    f('a3', 'b/src/a.ts', [16, 16], false),
    f('a1', './src/a.ts', [10, 10], false),
    f('a2', 'src/a.ts', [13, 13], true),
    // Gap 4 from 16 -> starts a second place at [20, 24]; nested [21, 22] and [26, 26] (gap 2 from 24) merge into [20, 26]
    f('b1', 'src/a.ts', [20, 24], false),
    f('b2', 'src/a.ts', [21, 22], false),
    f('b3', 'src/a.ts', [26, 26], false),
    // Within SLACK=3 of break zone [30, 30] -> excluded when breakZones is on
    f('bz1', 'src/a.ts', [27, 27], false),
    f('bz2', 'src/a.ts', [33, 33], true),
    // Gap 4 from break zone [30, 30] -> outside break zone, within changed [10, 40] -> kept as 3rd place on src/a.ts
    f('after_bz', 'src/a.ts', [34, 34], false),
    // Gap 3 from changed line 40 -> [43, 43] included as 4th place; gap 4 -> [44, 44] excluded
    f('edge_in', 'src/a.ts', [43, 43], false),
    f('edge_out', 'src/a.ts', [44, 44], true),
    // Same line numbers on a different changed file never merge with src/a.ts
    f('other_file', 'src/b.ts', [10, 10], false),
    // Unchanged file excluded
    f('unchanged', 'src/other.ts', [10, 10], true),
  ];

  expect(cleanDistinctPlaces(unit, findings)).toEqual([
    { file: 'src/a.ts', lines: [10, 16] },
    { file: 'src/a.ts', lines: [20, 26] },
    { file: 'src/a.ts', lines: [34, 34] },
    { file: 'src/a.ts', lines: [43, 43] },
    { file: 'src/b.ts', lines: [10, 10] },
  ]);

  // With breakZones off, bz1=[27,27] chains [20,26] through [27,27] and [33,33] bridges into [34,34]!
  expect(cleanDistinctPlaces(unit, findings, { breakZones: false })).toEqual([
    { file: 'src/a.ts', lines: [10, 16] },
    { file: 'src/a.ts', lines: [20, 27] },
    { file: 'src/a.ts', lines: [33, 34] },
    { file: 'src/a.ts', lines: [43, 43] },
    { file: 'src/b.ts', lines: [10, 10] },
  ]);

  // blockingOnly filters before merging
  expect(cleanDistinctPlaces(unit, findings, { breakZones: true, blockingOnly: true })).toEqual([
    { file: 'src/a.ts', lines: [13, 13] },
  ]);

  // Exact match with score()'s any_flags + mergeDistinctPlaces
  const s = session(unit.id, findings);
  const scored = score({ id: 'dp', units: [bug, unit] }, [s], null, null);
  expect(mergeDistinctPlaces(scored.clean[0]!.any_flags)).toEqual(cleanDistinctPlaces(unit, findings));
});

test('adjudication: failed, unrun, or non-execution checks stay unadjudicated false alarms and never reclassify', () => {
  const mk = (a: AdjudicationRow['adjudicator']['outcome'], c: AdjudicationRow['confirmer']['outcome'], ran?: boolean): AdjudicationRow => ({
    cell: 'H1', arm: 'told', pass: 1, unit: clean.id, finding: 'a',
    adjudicator: { model: 'openai:gpt-6.2-astra', outcome: a },
    confirmer: { model: 'google:gemini-4-neon', outcome: c, ...(ran === undefined ? {} : { ran_failing_command: ran }) },
  });
  const s = session(clean.id, [f('a', 'src/fmt.ts', [12, 12])]);
  const key = 'H1/told/1/' + clean.id + '/a';

  for (const incomplete of [
    mk('failed', 'not-run'),
    mk('reproduced', 'failed', false),
    mk('reproduced', 'not-run'),
    mk('reproduced', 'confirmed', false),
  ]) {
    expect(isCompletedAdjudication(incomplete)).toBe(false);
    const t = score(suite, [s], null, [incomplete]);
    expect(t.reclassified).toEqual([]);
    expect(t.unadjudicated).toEqual([key]);
  }

  for (const falseAlarm of [mk('not-reproduced', 'not-run'), mk('reproduced', 'not-confirmed', true)]) {
    expect(isCompletedAdjudication(falseAlarm)).toBe(true);
    const t = score(suite, [s], null, [falseAlarm]);
    expect(t.reclassified).toEqual([]);
    expect(t.unadjudicated).toEqual([]);
  }

  // A completed retry after an earlier failed row resolves the flag
  const retried = score(suite, [s], null, [mk('failed', 'not-run'), mk('reproduced', 'confirmed', true)]);
  expect(retried.reclassified).toEqual([clean.id]);
  expect(retried.unadjudicated).toEqual([]);
});

test('rig_budget_stop rows are never scored and do not collide with their rerun', () => {
  const stoppedBug = session(bug.id, [], { status: 'rig_budget_stop', usd: 0.4 });
  const stoppedClean = session(clean.id, [], { status: 'rig_budget_stop', usd: 0.2 });
  const onlyStopped = score(suite, [stoppedBug, stoppedClean], [], null);
  expect(onlyStopped.bugs).toEqual([]);
  expect(onlyStopped.clean).toEqual([]);
  expect(onlyStopped.rig_budget_stops).toEqual(['H1/told/1/' + bug.id, 'H1/told/1/' + clean.id]);
  expect(judgeItems(suite, [stoppedBug])).toEqual([]);
  expect(guardItems(suite, [stoppedClean])).toEqual([]);

  // Rerun alongside the excluded rig_budget_stop scores only the rerun
  const rerunBug = session(bug.id, [f('a', 'src/parse.ts', [21, 21])], { status: 'ok', skill_opened: true });
  const withRerun = score(suite, [stoppedBug, rerunBug], [verdict('a', 'match')], null);
  expect(withRerun.bugs.length).toBe(1);
  expect(withRerun.bugs[0]!.status).toBe('ok');
  expect(withRerun.bugs[0]!.caught).toEqual({ any: true, blocking: true });
  expect(withRerun.bugs[0]!.skill_opened).toBe(true);
  expect(withRerun.rig_budget_stops).toEqual(['H1/told/1/' + bug.id]);

  // a pin mismatch is excluded too, and counted under its own status
  const pinned = score(suite, [session(bug.id, [], { status: 'rig_pin_mismatch' }), rerunBug], [verdict('a', 'match')], null);
  expect(pinned.bugs.length).toBe(1);
  expect(pinned.rig_budget_stops).toEqual([]);
  expect(pinned.rig_pin_mismatches).toEqual(['H1/told/1/' + bug.id]);

  // rig_budget_stop still cannot carry findings
  expect(() => checkSessions(suite, [session(bug.id, [f('a', 'src/parse.ts', [21, 21])], { status: 'rig_budget_stop' })])).toThrow('carries findings');
});

test('skill_opened propagates as boolean or null and rejects non-booleans', () => {
  const t = score(suite, [
    session(bug.id, [], { arm: 'installed', skill_opened: true }),
    session(clean.id, [], { arm: 'installed', skill_opened: false }),
    session(bug.id, [], { arm: 'plain' }),
  ], [], null);
  expect(t.bugs.find((r) => r.arm === 'installed')!.skill_opened).toBe(true);
  expect(t.clean[0]!.skill_opened).toBe(false);
  expect(t.bugs.find((r) => r.arm === 'plain')!.skill_opened).toBeNull();
  expect(() => checkSessions(suite, [session(bug.id, [], { skill_opened: 'yes' as never })])).toThrow('skill_opened');
});
