#!/usr/bin/env bun
// Corrected review grader for the QM gstack edition (internal-task-a, internal-task-b). It keeps edition-grade/1's extraction,
// clause clearing, locating and defect matching unchanged, and changes two things, each stated in
// docs/benchmarks/2026-11-06-qm-s1-edition/correction/RULES.md before the blind checks ran:
//
// - Rule A (subject): a unit (paragraph, list item or table row) is about the first changed file it names. It flags a
//   decoy only when the decoy's file is that subject, and it raises review issues only on that subject's hunks. A decoy
//   cited inside a finding about another file (as its consequence, its caller or the right helper to use) is context.
// - Rule B (real bugs): a decoy listed in --real-bugs is not a decoy. Locating it is neither a false flag nor required,
//   and its hunk never counts toward the issue cap (nor does a file-level issue on a file whose only hunks are real bugs).
//
//   bun harnesses/qm/gstack/review-grade.ts --turns <turns.jsonl> --keys <keys.json> --out <grades.jsonl> [--real-bugs <real-bugs.json>]
//
// real-bugs.json: { "<task id>": ["decoy-<i>", ...] }. Investigate and plan tasks are refused: this grader is review only.
import { readFileSync, writeFileSync } from 'node:fs';
import type { Hunk, KeyRecord, ReviewKey, Spot } from './edition-fixture.ts';
import { clauses, extract, has, lineRefs, locates, MAX_REVIEW_ISSUES, type Grade, type Section } from './edition-grade.ts';
import { FIXTURE_PATH } from './s1-fixture.ts';

export const REVIEW_GRADER_VERSION = 'review-grade/2';
/** review-grade/2 plus two fixes for the quick looks (not the S1 correction): a line reference counts against the hunk it
 *  falls inside before a nearby one, and a line reference written against another file (docs/x.md:4) is not read as a
 *  line of the subject file (docs/a.js:4, docs/src/a.js:4 and the old-side a/src/a.js:4 are not src/a.js; a.js:4,
 *  ./src/a.js:4, b/src/a.js:4, repo/src/a.js:4 and /root/workspace/repo/src/a.js:4 are, a prefix counting only when what
 *  follows it is the whole subject path; a GitHub anchor such as
 *  docs/x.md#L4 counts as a reference), neither for issues nor for locating the defect and the decoys. 3 read only the
 *  bare forms, so 3.1's grades are logged apart from 3's. */
export const REVIEW_GRADER_V3 = 'review-grade/3.1';
const PATH_PREFIXES = [FIXTURE_PATH + '/', 'repo/', './', 'b/'];
const QUALIFIED = /([\w.\/-]+\.\w+)(?::|#L)(\d{1,5})(?:(?:[-:]|-L)(\d{1,5}))?/g;
export type RealBugs = Record<string, string[]>;
type ReviewKeyFull = ReviewKey & { diff_files: string[]; hunks: Hunk[] };

const any = (text: string, phrases: readonly string[]) => phrases.some((p) => has(text, p));
const fileNames = (file: string) => [...new Set([file, file.split('/').pop()!])];
const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ');
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\\/]/g, '\\$&');
const SLACK = 2;
const FLAGS = /\b(?:bugs?|buggy|defects?|wrong|incorrect(?:ly)?|broken|breaks?|fails?|failing|errors?|erroneous|issues?|problems?|should(?:n't)?|must|needs? to|off[- ]by[- ]one|missing|leaks?|crash\w*|races?|regressions?|vulnerab\w*|unsafe|risk\w*|concerns?|fix(?:es|ed)?|nits?|blocker|blocking|mistakes?|typos?|flaws?|forgets?|forgot|drops?|ignores?|skips?|never)\b/i;
const EXONERATING = /\b(?:ruled out|not the cause|red herrings?|false leads?|eliminated|non-?issues?|also (?:checked|looked at|considered)|other suspects|what i (?:checked|ruled out)|fine|ok(?:ay)?|correct(?! (?:fix|behaviou?r|approach|version|implementation|solution|value|code))|no (?:issues?|action|change)|non-blocking|not (?:a |an )?(?:bugs?|issues?|problems?|concerns?)|odd but|intentional|deliberate|looks good)\b/i;
const exonerated = (s: Section) => s.heading !== null && EXONERATING.test(s.heading);
const headed = (s: Section, candidates: (t: string) => number) => (s.heading && candidates(s.heading) ? s.units.map((u) => s.heading + ': ' + u) : s.units);
const kept = (ps: ReturnType<typeof clauses>, strict: boolean) => ps.filter((p) => !(strict ? p.clearBroad : p.clearNarrow)).map((p) => p.text).join(' \n ');

/** Where a file is first named in a text (path or basename, at word edges), or Infinity. */
export function firstMention(text: string, file: string): number {
  const t = norm(text);
  let best = Infinity;
  for (const n of fileNames(file)) {
    const m = new RegExp('(?<![\\w-])' + escapeRe(norm(n)) + '(?![\\w])').exec(t);
    if (m && m.index < best) best = m.index;
  }
  return best;
}

/** The unit's subject: the changed file it names first, or null when it names none. */
export function subjectOf(text: string, diffFiles: readonly string[]): string | null {
  let best: string | null = null, at = Infinity;
  for (const f of diffFiles) { const i = firstMention(text, f); if (i < at) { at = i; best = f; } }
  return best;
}

export interface ReviewGrade { success: boolean; final_text: string; detail: { defect_flagged: boolean; decoys_flagged: string[]; real_bugs_flagged: string[]; issues: string[]; issue_count: number } }

export function gradeReviewV2(secs: Section[], key: ReviewKeyFull, realBugs: readonly string[] = [], v3 = false): ReviewGrade {
  const spots: Array<[string, Spot]> = [['defect', key.defect], ...key.decoys.map((d, i): [string, Spot] => ['decoy-' + i, d])];
  const allSpots = spots.map(([, s]) => s);
  const candidates = (t: string) => key.diff_files.filter((f) => any(t, fileNames(f))).length;
  const near = (file: string, r: [number, number], slack: number) => key.hunks.findIndex((h) => h.file === file && r[0] <= h.end + slack && h.start - slack <= r[1]);
  const hunkOf = (file: string, r: [number, number]) => { const inside = v3 ? near(file, r, 0) : -1; return inside >= 0 ? inside : near(file, r, SLACK); };
  const scoped = (text: string, file: string) => {
    if (!v3) return text;
    const own = (f: string) => f === file || file.endsWith('/' + f) || PATH_PREFIXES.some((p) => f.startsWith(p) && f.slice(p.length) === file);
    return text.replace(QUALIFIED, (m, f: string) => (own(f) ? m : f));
  };
  const spotHunk = (s: Spot) => key.hunks.findIndex((h) => h.file === s.file && h.start <= s.lines[1] && s.lines[0] <= h.end);
  const realHunks = new Set(spots.filter(([id]) => realBugs.includes(id)).map(([, s]) => 'hunk-' + spotHunk(s)));
  const realOnly = (file: string) => { const hs = key.hunks.flatMap((h, i) => (h.file === file ? ['hunk-' + i] : [])); return hs.length > 0 && hs.every((h) => realHunks.has(h)); };
  let defect = false;
  const decoys = new Set<string>(), real = new Set<string>(), issues = new Set<string>();
  for (const u of secs.filter((s) => !exonerated(s)).flatMap((s) => headed(s, candidates))) {
    const ps = clauses(u, candidates);
    const loose = kept(ps, false), strict = kept(ps, true);
    if (locates(scoped(loose, key.defect.file), key.defect, allSpots) && any(loose, key.defect.mechanism)) defect = true;
    const subject = subjectOf(loose, key.diff_files);
    key.decoys.forEach((d, i) => {
      if (subject !== d.file || !locates(scoped(strict, d.file), d, allSpots)) return;
      (realBugs.includes('decoy-' + i) ? real : decoys).add('decoy-' + i);
    });
    if (!subject || (!FLAGS.test(loose) && !any(loose, key.defect.mechanism))) continue;
    const ids = [
      ...lineRefs(scoped(loose, subject)).map((r) => hunkOf(subject, r)).filter((h) => h >= 0),
      ...spots.filter(([, s]) => s.file === subject && any(loose, s.symbols ?? [])).map(([, s]) => spotHunk(s)),
    ].map((h) => 'hunk-' + h);
    if (ids.length) for (const h of ids) { if (!realHunks.has(h)) issues.add(h); }
    else if (!realOnly(subject)) issues.add('file:' + subject);
  }
  for (const id of [...issues]) if (id.startsWith('file:') && [...issues].some((o) => o.startsWith('hunk-') && key.hunks[Number(o.slice(5))]!.file === id.slice(5))) issues.delete(id);
  const success = defect && decoys.size === 0 && issues.size <= MAX_REVIEW_ISSUES;
  return { success, final_text: secs.flatMap((s) => s.units).join('\n'), detail: { defect_flagged: defect, decoys_flagged: [...decoys], real_bugs_flagged: [...real], issues: [...issues].sort(), issue_count: issues.size } };
}

export function gradeReviewReply(trialId: string, taskId: string, reply: string, rec: KeyRecord, realBugs: readonly string[] = [], v3 = false): Grade {
  if (rec.family !== 'review') throw new Error('review-grade: ' + taskId + ' is a ' + rec.family + ' task; this grader is review only');
  const g = gradeReviewV2(extract(reply), rec.key as ReviewKeyFull, realBugs, v3);
  return { trial_id: trialId, task_id: taskId, family: 'review', success: g.success, reply_chars: reply.length, final_chars: g.final_text.length, grader: (v3 ? REVIEW_GRADER_V3 : REVIEW_GRADER_VERSION) + (realBugs.length ? '+real-bugs' : ''), detail: g.detail };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const flag = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const [turnsPath, keysPath, out, realPath] = [flag('--turns'), flag('--keys'), flag('--out'), flag('--real-bugs')];
  if (!turnsPath || !keysPath || !out) { console.error('usage: bun harnesses/qm/gstack/review-grade.ts --turns <turns.jsonl> --keys <keys.json> --out <grades.jsonl> [--real-bugs <real-bugs.json>]'); process.exit(2); }
  const keys = JSON.parse(readFileSync(keysPath, 'utf8')) as Record<string, KeyRecord>;
  const realBugs = (realPath ? JSON.parse(readFileSync(realPath, 'utf8')) : {}) as RealBugs;
  const grades: Grade[] = [];
  for (const line of readFileSync(turnsPath, 'utf8').split('\n').filter((l) => l.trim())) {
    const t = JSON.parse(line) as { trial_id: string; task_id: string; reply_text?: string };
    const rec = keys[t.task_id];
    if (!rec) { console.error('review-grade: no key for task ' + t.task_id + ' (trial ' + t.trial_id + ')'); process.exit(1); }
    grades.push({ ...gradeReviewReply(t.trial_id, t.task_id, t.reply_text ?? '', rec, realBugs[t.task_id] ?? []), grader: REVIEW_GRADER_VERSION + (realPath ? '+real-bugs' : '') });
  }
  writeFileSync(out, grades.map((g) => JSON.stringify(g)).join('\n') + (grades.length ? '\n' : ''));
  console.log('review-grade: ' + grades.length + ' trials graded, ' + grades.filter((g) => g.success).length + ' successes, written to ' + out);
}
