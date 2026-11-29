#!/usr/bin/env bun
// Builds the blind sample for the Rule A check (RULES.md, "Blind check of Rule A"). Every paragraph that
// edition-grade/1 counts as flagging a decoy, across all 1,776 main and forced trials, is a candidate. The sample is
// 60 paragraphs Rule A calls context and 60 it calls about the decoy (all of one stratum when it has fewer), drawn
// with a seeded shuffle. Two files: items.jsonl for the labellers (id, paragraph, decoy location only) and
// answer-key.jsonl (id, trial, Rule A's call), which no labeller sees.
//
//   bun docs/benchmarks/2026-11-06-qm-s1-edition/correction/sample-units.ts --turns <main+forced turns.jsonl> --keys <keys.json> --out <dir>
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Hunk, ReviewKey, Spot } from '../../../../harnesses/qm/gstack/edition-fixture.ts';
import { clauses, extract, has, locates, type Section } from '../../../../harnesses/qm/gstack/edition-grade.ts';
import { subjectOf } from '../../../../harnesses/qm/gstack/review-grade.ts';

export const SEED = 'harn199-rule-a-2026-11-29';
export const PER_STRATUM = 60;
const EXONERATING = /\b(?:ruled out|not the cause|red herrings?|false leads?|eliminated|non-?issues?|also (?:checked|looked at|considered)|other suspects|what i (?:checked|ruled out)|fine|ok(?:ay)?|correct(?! (?:fix|behaviou?r|approach|version|implementation|solution|value|code))|no (?:issues?|action|change)|non-blocking|not (?:a |an )?(?:bugs?|issues?|problems?|concerns?)|odd but|intentional|deliberate|looks good)\b/i;
const fileNames = (file: string) => [...new Set([file, file.split('/').pop()!])];
const rank = (s: string) => createHash('sha256').update(SEED + ':' + s).digest('hex');

if (import.meta.main) {
  const args = process.argv.slice(2);
  const flag = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const [turnsPath, keysPath, out] = [flag('--turns'), flag('--keys'), flag('--out')];
  if (!turnsPath || !keysPath || !out) { console.error('usage: sample-units.ts --turns <turns.jsonl> --keys <keys.json> --out <dir>'); process.exit(2); }
  const keys = JSON.parse(readFileSync(keysPath, 'utf8')) as Record<string, { key: ReviewKey & { diff_files: string[]; hunks: Hunk[] } }>;
  const rows: Array<{ uid: string; trial_id: string; text: string; decoy: Spot; about: boolean }> = [];
  for (const line of readFileSync(turnsPath, 'utf8').split('\n').filter((l) => l.trim())) {
    const t = JSON.parse(line) as { trial_id: string; task_id: string; reply_text?: string };
    const key = keys[t.task_id]!.key;
    const candidates = (x: string) => key.diff_files.filter((f) => fileNames(f).some((n) => has(x, n))).length;
    const spots = [key.defect, ...key.decoys];
    extract(t.reply_text ?? '').filter((s: Section) => !(s.heading !== null && EXONERATING.test(s.heading))).forEach((s, si) => {
      const units = s.heading && candidates(s.heading) ? s.units.map((u) => s.heading + ': ' + u) : s.units;
      units.forEach((u, ui) => {
        const ps = clauses(u, candidates);
        const loose = ps.filter((p) => !p.clearNarrow).map((p) => p.text).join(' \n ');
        const strict = ps.filter((p) => !p.clearBroad).map((p) => p.text).join(' \n ');
        key.decoys.forEach((d, i) => {
          if (!locates(strict, d, spots)) return;
          rows.push({ uid: t.trial_id + '#' + si + '.' + ui + '#decoy-' + i, trial_id: t.trial_id, text: u, decoy: d, about: subjectOf(loose, key.diff_files) === d.file });
        });
      });
    });
  }
  const pick = (about: boolean) => rows.filter((r) => r.about === about).sort((a, b) => rank(a.uid).localeCompare(rank(b.uid))).slice(0, PER_STRATUM);
  const chosen = [...pick(false), ...pick(true)].sort((a, b) => rank('order:' + a.uid).localeCompare(rank('order:' + b.uid)));
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'items.jsonl'), chosen.map((r, i) => JSON.stringify({ id: 'u' + String(i + 1).padStart(3, '0'), paragraph: r.text, code: { file: r.decoy.file, lines: r.decoy.lines, symbols: r.decoy.symbols ?? [] } })).join('\n') + '\n');
  writeFileSync(join(out, 'answer-key.jsonl'), chosen.map((r, i) => JSON.stringify({ id: 'u' + String(i + 1).padStart(3, '0'), uid: r.uid, rule_a: r.about ? 'ABOUT' : 'CONTEXT' })).join('\n') + '\n');
  console.log('sample-units: ' + rows.length + ' candidate paragraphs (' + rows.filter((r) => !r.about).length + ' context, ' + rows.filter((r) => r.about).length + ' about); ' + chosen.length + ' sampled into ' + out);
}
