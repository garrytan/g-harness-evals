import { describe, expect, test } from 'bun:test';
import { extract } from '../harnesses/qm/gstack/edition-grade.ts';
import { gradeReviewReply, gradeReviewV2, REVIEW_GRADER_V3, subjectOf } from '../harnesses/qm/gstack/review-grade.ts';
import { ruleBOnly } from '../docs/benchmarks/2026-11-06-qm-s1-edition/correction/rescore.ts';

const key = {
  base: 'main',
  defect: { file: 'src/a.js', lines: [10, 12] as [number, number], symbols: ['parseLimit'], mechanism: ['off-by-one'] },
  decoys: [
    { file: 'src/b.js', lines: [5, 6] as [number, number], symbols: ['clamp'] },
    { file: 'src/c.js', lines: [20, 22] as [number, number], symbols: ['sweep'] },
  ],
  diff_files: ['src/a.js', 'src/b.js', 'src/c.js'],
  hunks: [
    { file: 'src/a.js', start: 8, end: 14 },
    { file: 'src/b.js', start: 3, end: 8 },
    { file: 'src/c.js', start: 18, end: 24 },
  ],
};
const grade = (reply: string, realBugs: string[] = [], k = key) => gradeReviewV2(extract(reply), k, realBugs);
const DEFECT = '1. src/a.js:10 parseLimit has an off-by-one bug: the last page is dropped.';

describe('review-grade/2', () => {
  test('a unit is about the first changed file it names, at word edges', () => {
    expect(subjectOf('bug in src/a.js; see b.js', key.diff_files)).toBe('src/a.js');
    expect(subjectOf('b.js calls a.js', key.diff_files)).toBe('src/b.js');
    expect(subjectOf('see mya.js and a.json', key.diff_files)).toBeNull();
  });

  test('Rule A: a decoy cited as context in a finding about another file is not flagged', () => {
    const g = grade('1. src/a.js:10 parseLimit has an off-by-one bug: the last page is dropped, so clamp in src/b.js:5 gets the wrong count.');
    expect(g.detail.defect_flagged).toBe(true);
    expect(g.detail.decoys_flagged).toEqual([]);
    expect(g.detail.issues).toEqual(['hunk-0']);
    expect(g.success).toBe(true);
  });

  test('Rule A: a finding whose subject is the decoy file flags it', () => {
    const g = grade(DEFECT + '\n2. src/b.js:5 clamp is wrong: it should reject negative sizes.');
    expect(g.detail.decoys_flagged).toEqual(['decoy-0']);
    expect(g.success).toBe(false);
  });

  test('Rule B: a real-bug decoy is neither a false flag nor an issue', () => {
    const g = grade(DEFECT + '\n2. src/b.js:5 clamp is wrong: it should reject negative sizes.', ['decoy-0']);
    expect(g.detail.decoys_flagged).toEqual([]);
    expect(g.detail.real_bugs_flagged).toEqual(['decoy-0']);
    expect(g.detail.issues).toEqual(['hunk-0']);
    expect(g.success).toBe(true);
  });

  test('Rule B: a file-level issue on a real-bug file is dropped only when every hunk there is a real bug', () => {
    const reply = DEFECT + '\n2. There is a bug in src/b.js: a comment is wrong.';
    expect(grade(reply, ['decoy-0']).detail.issues).toEqual(['hunk-0']);
    const twoHunks = { ...key, hunks: [...key.hunks, { file: 'src/b.js', start: 40, end: 44 }] };
    expect(grade(reply, ['decoy-0'], twoHunks).detail.issues).toEqual(['file:src/b.js', 'hunk-0']);
  });

  test('the issue cap counts one issue per hunk, even for real bugs elsewhere', () => {
    const twoHunks = { ...key, hunks: [...key.hunks, { file: 'src/b.js', start: 40, end: 44 }] };
    const g = grade(DEFECT + '\n2. src/a.js:13 is wrong too.\n3. src/b.js:42 is wrong.\n4. src/c.js:20 sweep is wrong.\n5. src/b.js:5 clamp is wrong.', ['decoy-0', 'decoy-1'], twoHunks);
    expect(g.detail.issues).toEqual(['hunk-0', 'hunk-3']);
    expect(grade(DEFECT + '\n2. src/b.js:42 is wrong.\n3. src/c.js:20 sweep is wrong.\n4. src/b.js:5 clamp is wrong.', [], twoHunks).detail.issue_count).toBe(4);
  });

  test('Rule B alone and Rules A and B agree when no context file is cited', () => {
    const reply = DEFECT + '\n2. src/b.js:5 clamp is wrong: it should reject negative sizes.';
    expect(ruleBOnly(reply, key, ['decoy-0']).success).toBe(grade(reply, ['decoy-0']).success);
    expect(ruleBOnly(reply, key, []).success).toBe(false);
  });
});

describe('review-grade/3 (quick looks only)', () => {
  const k3 = {
    base: 'main',
    defect: { file: 'src/a.js', lines: [11, 12] as [number, number], symbols: ['parseLimit'], mechanism: ['off-by-one'] },
    decoys: [{ file: 'src/b.js', lines: [5, 6] as [number, number], symbols: ['clamp'] }],
    diff_files: ['src/a.js', 'src/b.js'],
    hunks: [
      { file: 'src/a.js', start: 5, end: 9 },
      { file: 'src/a.js', start: 11, end: 14 },
      { file: 'src/b.js', start: 3, end: 8 },
    ],
  };
  const g = (reply: string, v3: boolean) => gradeReviewV2(extract(reply), k3, [], v3).detail.issues;

  test('a line reference counts against the hunk it falls inside, not a nearby earlier one', () => {
    const reply = '1. src/a.js:11 parseLimit has an off-by-one bug.';
    expect(g(reply, false)).toEqual(['hunk-0', 'hunk-1']);
    expect(g(reply, true)).toEqual(['hunk-1']);
  });

  test('a line reference written against another file is not read as a line of the subject file', () => {
    const reply = '1. src/a.js:11 parseLimit has an off-by-one bug; docs/rules.md:6 says pages start at 1.';
    expect(g(reply, false)).toEqual(['hunk-0', 'hunk-1']);
    expect(g(reply, true)).toEqual(['hunk-1']);
    expect(g('1. src/a.js:11 parseLimit has an off-by-one bug, and a.js:6 is wrong too.', true)).toEqual(['hunk-0', 'hunk-1']);
  });

  test('a line reference against another file does not locate a decoy or the defect', () => {
    const decoys = (reply: string, v3: boolean) => gradeReviewV2(extract(reply), k3, [], v3).detail;
    const reply = '1. src/a.js:11 parseLimit has an off-by-one bug.\n2. src/b.js looks wrong; docs/rules.md:5 says sizes are positive.';
    expect(decoys(reply, false).decoys_flagged).toEqual(['decoy-0']);
    expect(decoys(reply, true).decoys_flagged).toEqual([]);
    expect(decoys('1. src/b.js:5 looks wrong.', true).decoys_flagged).toEqual(['decoy-0']);
    expect(decoys('1. src/a.js has an off-by-one bug (see docs/rules.md:11).', true).defect_flagged).toBe(false);
    expect(decoys('1. src/a.js has an off-by-one bug (see docs/rules.md:11).', false).defect_flagged).toBe(true);
  });

  test('a reference to another file with the same basename, or a GitHub line anchor, is not a line of the subject', () => {
    const d = (reply: string) => gradeReviewV2(extract(reply), k3, [], true).detail.defect_flagged;
    expect(d('1. src/a.js has an off-by-one bug; compare docs/a.js:11.')).toBe(false);
    expect(d('1. src/a.js has an off-by-one bug; see docs/rules.md#L11.')).toBe(false);
    expect(d('1. a.js:11 has an off-by-one bug.')).toBe(true);
    for (const p of ['./src/a.js', 'b/src/a.js', '/root/workspace/repo/src/a.js']) expect(d('1. ' + p + ':11 has an off-by-one bug.')).toBe(true);
    expect(gradeReviewV2(extract('1. /root/workspace/repo/src/b.js:5 looks wrong.'), k3, [], true).detail.decoys_flagged).toEqual(['decoy-0']);
    for (const p of ['docs/src/a.js', 'a/src/a.js', 'b/a.js', '/root/workspace/repo/a.js', '/tmp/src/a.js']) expect(d('1. src/a.js has an off-by-one bug; compare ' + p + ':11.')).toBe(false);
    expect(d('1. repo/src/a.js:11 has an off-by-one bug.')).toBe(true);
    const deep = { ...k3, defect: { ...k3.defect, file: 'lib/b/a.js' }, diff_files: ['lib/b/a.js', 'src/b.js'], hunks: [{ file: 'lib/b/a.js', start: 11, end: 14 }, k3.hunks[2]!] };
    expect(gradeReviewV2(extract('1. b/a.js:11 has an off-by-one bug.'), deep, [], true).detail.defect_flagged).toBe(true);
  });

  test('a subject file at the repository root does not own every path that ends in its name', () => {
    const root = { ...k3, defect: { ...k3.defect, file: 'a.js' }, diff_files: ['a.js', 'src/b.js'], hunks: [{ file: 'a.js', start: 11, end: 14 }, k3.hunks[2]!] };
    const d = (reply: string) => gradeReviewV2(extract(reply), root, [], true).detail.defect_flagged;
    expect(d('1. a.js has an off-by-one bug; compare src/a.js:11.')).toBe(false);
    expect(d('1. a.js has an off-by-one bug; compare /root/workspace/repo/docs/a.js:11.')).toBe(false);
    for (const p of ['a.js', './a.js', 'b/a.js', '/root/workspace/repo/a.js']) expect(d('1. ' + p + ':11 has an off-by-one bug.')).toBe(true);
  });

  test('a line reference between two hunks falls back to nearby slack', () => {
    expect(g('1. src/a.js:10 parseLimit has an off-by-one bug.', true)).toEqual(['hunk-0', 'hunk-1']);
  });

  test('the grader version is recorded on each grade', () => {
    const rec = { family: 'review' as const, template: 't', vars: {}, key: k3 };
    expect(gradeReviewReply('t1', 'rev-01', '1. src/a.js:11 parseLimit has an off-by-one bug.', rec, [], true).grader).toBe(REVIEW_GRADER_V3);
    expect(gradeReviewReply('t1', 'rev-01', '1. src/a.js:11 parseLimit has an off-by-one bug.', rec).grader).toBe('review-grade/2');
  });
});
