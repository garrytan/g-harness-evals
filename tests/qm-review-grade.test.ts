import { describe, expect, test } from 'bun:test';
import { extract } from '../harnesses/qm/gstack/edition-grade.ts';
import { gradeReviewV2, subjectOf } from '../harnesses/qm/gstack/review-grade.ts';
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
