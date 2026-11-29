#!/usr/bin/env bun
// Re-grades S1's main and forced turns three ways for the correction (RULES.md): Rule A only (review-grade/2), Rule B only
// (edition-grade/1 with the real-bug decoys taken out of the decoy list and the issue count), and Rules A and B together.
// Each row is a full grade record (detail, reply and final lengths), as edition-analysis.ts reads it.
//
//   bun docs/benchmarks/2026-11-06-qm-s1-edition/correction/rescore.ts --turns <main+forced turns.jsonl> --keys <keys.json> --out <dir>
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Hunk, KeyRecord, ReviewKey, Spot } from '../../../../harnesses/qm/gstack/edition-fixture.ts';
import { extract, gradeReview, MAX_REVIEW_ISSUES, type Grade } from '../../../../harnesses/qm/gstack/edition-grade.ts';
import { gradeReviewReply, type RealBugs, type ReviewGrade } from '../../../../harnesses/qm/gstack/review-grade.ts';

type Key = ReviewKey & { diff_files: string[]; hunks: Hunk[] };

/** edition-grade/1's grade with the real-bug decoys counted as neither decoy flags nor issues. */
export function ruleBOnly(reply: string, key: Key, realBugs: readonly string[]): ReviewGrade {
  const g = gradeReview(extract(reply), key);
  const d = g.detail as { defect_flagged: boolean; decoys_flagged: string[]; issues: string[] };
  const hunksOf = (file: string) => key.hunks.flatMap((h, i) => (h.file === file ? ['hunk-' + i] : []));
  const spotHunk = (s: Spot) => 'hunk-' + key.hunks.findIndex((h) => h.file === s.file && h.start <= s.lines[1] && s.lines[0] <= h.end);
  const realSpots = realBugs.map((id) => key.decoys[Number(id.split('-')[1])]!);
  const realHunks = new Set(realSpots.map(spotHunk));
  const realFiles = new Set(realSpots.map((s) => s.file).filter((f) => hunksOf(f).every((h) => realHunks.has(h))).map((f) => 'file:' + f));
  const decoys = d.decoys_flagged.filter((x) => !realBugs.includes(x));
  const issues = d.issues.filter((h) => !realHunks.has(h) && !realFiles.has(h));
  return {
    success: d.defect_flagged && decoys.length === 0 && issues.length <= MAX_REVIEW_ISSUES,
    final_text: g.final_text,
    detail: { defect_flagged: d.defect_flagged, decoys_flagged: decoys, real_bugs_flagged: d.decoys_flagged.filter((x) => realBugs.includes(x)), issues, issue_count: issues.length },
  };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const flag = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const [turnsPath, keysPath, out] = [flag('--turns'), flag('--keys'), flag('--out')];
  if (!turnsPath || !keysPath || !out) { console.error('usage: rescore.ts --turns <turns.jsonl> --keys <keys.json> --out <dir>'); process.exit(2); }
  const keys = JSON.parse(readFileSync(keysPath, 'utf8')) as Record<string, KeyRecord & { key: Key }>;
  const real = JSON.parse(readFileSync(join(import.meta.dir, 'real-bugs.json'), 'utf8')) as RealBugs;
  const rows: Record<'A' | 'B' | 'AB', Grade[]> = { A: [], B: [], AB: [] };
  for (const line of readFileSync(turnsPath, 'utf8').split('\n').filter((l) => l.trim())) {
    const t = JSON.parse(line) as { trial_id: string; task_id: string; reply_text?: string };
    const rec = keys[t.task_id]!, reply = t.reply_text ?? '', rb = real[t.task_id] ?? [];
    rows.A.push({ ...gradeReviewReply(t.trial_id, t.task_id, reply, rec), grader: 'review-grade/2' });
    const b = ruleBOnly(reply, rec.key, rb);
    rows.B.push({ trial_id: t.trial_id, task_id: t.task_id, family: 'review', success: b.success, reply_chars: reply.length, final_chars: b.final_text.length, grader: 'edition-grade/1+real-bugs', detail: b.detail });
    rows.AB.push({ ...gradeReviewReply(t.trial_id, t.task_id, reply, rec, rb), grader: 'review-grade/2+real-bugs' });
  }
  mkdirSync(out, { recursive: true });
  for (const [name, r] of Object.entries(rows)) writeFileSync(join(out, 'grades-' + name + '.jsonl'), r.map((g) => JSON.stringify(g)).join('\n') + '\n');
  console.log('rescore: ' + rows.A.length + ' trials re-graded three ways into ' + out);
}
