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
/** review-grade/3.1 plus credit for a defect described without a line number (internal-task). Sentences that clear what
 *  they name are dropped, then a finding finds the defect when it locates it as 3.1 does, or names the defect's
 *  function or symbol with the defect's file, or with no other file named at all, and states a mechanism word that no
 *  nearby not, no or n't denies, or that the words after it rule out ("is impossible"). A finding is one unit, under
 *  its heading, or a unit and the one after it when the first is a lead-in ending in a colon and no list item itself, or
 *  the second points back or gives the fix and is no list item or table row; either way the second names no other
 *  changed file than the README and no decoy symbol. The mechanism may come from the heading only when the heading reports a finding (blocker, bug, issue
 *  and the like). A credited defect counts toward the issue cap. A decoy is also flagged, with no line number, by a
 *  unit that names its expression symbol (an expression such as "size < 0", not a bare name, however spaced), or sits
 *  under a heading that names it, names the decoy's file or no other file before it, says the code is wrong in so many
 *  words (not what it prevents, not a missing test, not denied or ruled out) and doesn't say it works; its hunk then
 *  counts toward the issue cap. Decoys and issues are otherwise graded as in 3.1. review-grade/4.1 is 4 plus
 *  those decoy, list and denial fixes; no attempt was graded with 4. Its blind checks against a model panel are
 *  receipts/review-grade-4-check.json and receipts/review-grade-4-1-check.json. */
export const REVIEW_GRADER_V4 = 'review-grade/4.1';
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

export interface ReviewGrade { success: boolean; final_text: string; detail: { defect_flagged: boolean; decoys_flagged: string[]; real_bugs_flagged: string[]; issues: string[]; issue_count: number; tripwire?: { multi_file: number; line_col: number } } }

/** A unit that clears what it names ("not the bug", "found none"): review-grade/4 reads nothing from it. */
const CLEARS = /\b(?:not the (?:bug|cause|problem|issue)|found (?:none|nothing)|nothing (?:wrong|to fix)|there (?:is|was)n['’]t (?:one|any)|there (?:is|are|was|were) none|no sign of|(?:did not|didn['’]t) find|there(?:['’]s| is| are| was| were) no (?:such|real|actual|bugs?|errors?|issues?|problems?|defects?|regressions?|off[- ]by[- ]one))\b/i;
/** A unit with every sentence that clears what it names removed. */
const cleared = (u: string) => u.split(/(?<=[.!?])\s+/).filter((s) => !CLEARS.test(s)).join(' ');
/** A path, named or not as a changed file: any extension after a directory, a source or docs extension without one. A
 *  slash inside an expression (total/opts.limit, items.length/page.size, f(a/b.c)) is no path. */
const PATH = /(?<![\w.(=+*%<>\/-])\/?(?:\.{1,2}\/)?(?:\.?[\w-]+\/)+[\w.-]*\w\.[A-Za-z]\w{0,5}\b|\b[\w-]+\.(?:js|jsx|ts|tsx|mjs|cjs|mts|cts|py|pyi|rb|go|rs|java|kt|kts|scala|swift|c|h|cc|cpp|hpp|cs|php|sh|bash|lua|ex|exs|erl|clj|dart|vue|svelte|md|json|ya?ml|toml|ini|sql|html|css|scss)\b/g;
/** A unit that goes on from the one before it: it points back, gives the fix, or follows a lead-in. */
const ANAPHOR = /^[\s,:;]*(?:(?:it|its|this|that|these|those|they|which|so|here|both|the (?:change|line|code|call|check|loop|fix|result|bug|readme|spec|docs?))\b|(?:to fix|fix|compare|compute|calculate|use|swap|move|change|replace|add|check|before merging|i['’]d|i would|we should|you should|should)\b)/i;
/** A word that says the code is wrong, as opposed to a style or test note. */
const WRONG = /\b(?:bugs?|buggy|wrong|incorrect(?:ly)?|broken|off[- ]by[- ]one|regressions?|crash\w*)\b/gi;
/** Words just before a match that deny it: a not, no or n't. */
const DENIED = /\b(?:not|no|never|without|nor)\s+(?:[\w'’-]+\s+){0,3}$|n['’]t\s+(?:[\w'’-]+\s+){0,3}$/i;
/** Words just after a match that rule it out ("here is impossible", "can't happen"), not a consequence further on. */
const RULED_OUT = /^\s*(?:(?:here|there)\s+|(?:in|at|on|of)\s+[\w.\/-]+\s+)?(?:(?:is|are|was|were|would be)\s+(?:impossible|not possible|ruled out|not an issue|not a problem|not the case)(?!\s+to\b)|can(?:not|['’]t)\s+(?:happen|occur)|could(?:n['’]t| not)\s+(?:happen|occur)|never (?:happens|occurs))/i;
/** Words just before a wrong-code word that say what the code prevents ("prevents a crash", "rejects wrong sizes"). */
const DEFENDS = /\b(?:prevents?|prevented|preventing|avoids?|avoided|stops?|stopped|blocks?|blocked|rejects?|rejected|catch(?:es)?|caught|against)\s+(?:[\w'’-]+\s+){0,3}$/i;
/** A note about a missing test, not about the code. */
const TESTGAP = /\b(?:no tests?|untested|not tested|missing (?:a )?tests?|tests? (?:for|that|covering)|(?:would )?go unnoticed|coverage)\b/i;
/** A note that says the code works, whatever else it says about it: works or correctly not denied, and not "only works". */
const works = (t: string) => [...t.matchAll(/\b(?:works|is correct|correctly|is fine|is right)\b/gi)].some((m) => !DENIED.test(t.slice(0, m.index)) && !/\bonly\s+$/i.test(t.slice(0, m.index)));
/** A wrong-code word stated: not denied just before it, not what the code prevents, and not ruled out just after it. */
const flags = (t: string) => [...t.matchAll(WRONG)].some((m) => { const before = t.slice(0, m.index); return !DENIED.test(before) && !DEFENDS.test(before) && !RULED_OUT.test(t.slice(m.index! + m[0].length)); });
/** Text with no spaces around symbols, so a decoy expression matches however it is spaced (size<0, size < 0). */
const tight = (s: string) => norm(s).replace(/\s*([^\w\s])\s*/g, '$1');
/** A decoy symbol that pins the code that looks wrong: an expression, not a bare name. */
const expression = (s: string) => /[^\w.]/.test(s.trim());
/** A heading that reports a finding, whose own words may state what is wrong for the units under it. */
const TITLE = /\b(?:blocker|blocking|bug|issue|problem|defect|broken|regression|critical|must fix|P[0-3])\b/i;
/** Text reduced to letters, digits and single spaces, so a unit can be matched to the reply line it came from. */
const bare = (t: string) => t.replace(/[^\p{L}\p{N}]+/gu, ' ').trim().toLowerCase();
/** The reply's list items, reduced by bare(): review-grade/4 never reads two of them as one finding. */
export const listItems = (reply: string) => reply.split('\n').flatMap((l) => { const m = /^\s*(?:>\s*)*(?:\d{1,3}[.)]\s+|[-*+\u2022]\s+|\|\s*)(.*)$/.exec(l); return m && bare(m[1]!) ? [bare(m[1]!)] : []; });
/** Whether a text names one of the phrases, not as "not a ..." or "no ...": review-grade/4's mechanism check. */
const stated = (text: string, phrases: readonly string[]) => phrases.some((phrase) => {
  const prefix = phrase.endsWith('*'), p = norm(prefix ? phrase.slice(0, -1) : phrase).trim(), t = norm(text);
  if (!p) return false;
  const re = new RegExp((/^\w/.test(p) ? '(?<![\\w-])' : '') + escapeRe(p) + (!prefix && /\w$/.test(p) ? '(?![\\w])' : ''), 'g');
  return [...t.matchAll(re)].some((m) => !DENIED.test(t.slice(0, m.index)) && !RULED_OUT.test(t.slice(m.index! + m[0].length)));
});

/** Whether a citation's path names a changed file: the file itself, a shorter tail of it, or a known prefix followed by it. */
const owns = (f: string, file: string) => f === file || file.endsWith('/' + f) || PATH_PREFIXES.some((p) => f.startsWith(p) && f.slice(p.length) === file);

export function gradeReviewV2(secs: Section[], key: ReviewKeyFull, realBugs: readonly string[] = [], v3 = false, v4 = false, items: readonly string[] = []): ReviewGrade {
  const spots: Array<[string, Spot]> = [['defect', key.defect], ...key.decoys.map((d, i): [string, Spot] => ['decoy-' + i, d])];
  const allSpots = spots.map(([, s]) => s);
  const candidates = (t: string) => key.diff_files.filter((f) => any(t, fileNames(f))).length;
  const near = (file: string, r: [number, number], slack: number) => key.hunks.findIndex((h) => h.file === file && r[0] <= h.end + slack && h.start - slack <= r[1]);
  const hunkOf = (file: string, r: [number, number]) => { const inside = v3 ? near(file, r, 0) : -1; return inside >= 0 ? inside : near(file, r, SLACK); };
  const scoped = (text: string, file: string) => {
    if (!v3) return text;
    return text.replace(QUALIFIED, (m, f: string) => (owns(f, file) ? m : f));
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
  const spec = (f: string) => /(?:^|\/)README\.md$/i.test(f);
  const paths = (t: string) => [...t.matchAll(QUALIFIED), ...t.matchAll(PATH)].map((m) => (m[1] ?? m[0])!);
  if (v4) key.decoys.forEach((d, i) => {
    const syms = (d.symbols ?? []).filter(expression);
    if (!syms.length) return;
    const own = (t: string) => any(t, key.defect.symbols ?? []) || any(t, fileNames(key.defect.file));
    const names = (t: string) => syms.some((s) => { const x = tight(s); return new RegExp((/^\w/.test(x) ? '(?<!\\w)' : '') + escapeRe(x) + (/\w$/.test(x) ? '(?!\\w)' : '')).test(tight(t)); });
    const about = (text: string) => {
      const t = text.replace(/\s+/g, ' ');
      if (!names(t) || own(t)) return false;
      const foreign = [...t.matchAll(QUALIFIED), ...t.matchAll(PATH)].filter((m) => !owns((m[1] ?? m[0])!, d.file) && !spec((m[1] ?? m[0])!)).map((m) => m.index!);
      const first = Math.min(Infinity, ...foreign, ...key.diff_files.filter((f) => f !== d.file && !spec(f)).map((f) => firstMention(t, f)));
      const at = firstMention(t, d.file);
      return at === Infinity ? first === Infinity : at < first;
    };
    const accuses = (t: string) => flags(t) && !works(t) && !TESTGAP.test(t);
    const hit = secs.filter((s) => !exonerated(s)).some((s) => s.units.some((u) => {
      const t = kept(clauses(cleared(u), candidates), true), head = s.heading ? kept(clauses(cleared(s.heading), candidates), true) : '';
      return !!t && ((about(t) && accuses(t)) || (!!head && names(head) && about(head + ': ' + t) && accuses(head + ': ' + t)));
    }));
    if (!hit) return;
    (realBugs.includes('decoy-' + i) ? real : decoys).add('decoy-' + i);
    const h = spotHunk(d);
    if (h >= 0 && !realHunks.has('hunk-' + h)) issues.add('hunk-' + h);
  });
  if (v4 && !defect) {
    const placed = (t: string) => {
      const files = key.diff_files.filter((f) => any(t, fileNames(f))), elsewhere = [...t.matchAll(QUALIFIED), ...t.matchAll(PATH)].some((m) => !owns((m[1] ?? m[0])!, key.defect.file));
      return locates(scoped(t, key.defect.file), key.defect, allSpots) || (any(t, key.defect.symbols ?? []) && (files.includes(key.defect.file) || (!files.length && !elsewhere)));
    };
    const finds = (head: string, t: string) => placed(head + t) && stated((TITLE.test(head) && !/\?\s*:\s*$/.test(head) ? head : '') + t, key.defect.mechanism);
    const item = (raw: string) => { const b = bare(raw); return items.some((l) => l === b || (Math.min(b.length, l.length) >= 12 && (b.startsWith(l.slice(0, 40)) || l.startsWith(b.slice(0, 40))))); };
    const follows = (u: string, rawU: string, raw: string, t: string) => ((/:\s*$/.test(u) && !item(rawU)) || (ANAPHOR.test(t) && !item(raw))) && !key.diff_files.some((f) => f !== key.defect.file && !spec(f) && any(t, fileNames(f)))
      && !paths(t).some((p) => !owns(p, key.defect.file) && !spec(p)) && !key.decoys.some((d) => any(t, d.symbols ?? []));
    defect = secs.filter((s) => !exonerated(s)).some((s) => {
      const head = s.heading ? s.heading + ': ' : '', us = s.units.map((u) => kept(clauses(cleared(u), candidates), false));
      return us.some((u, i) => !!u && (finds(head, u) || (i + 1 < us.length && follows(u, s.units[i]!, s.units[i + 1]!, us[i + 1]!) && finds(head, u + '\n' + us[i + 1]))));
    });
    const h = spotHunk(key.defect);
    if (defect && h >= 0 && !realHunks.has('hunk-' + h)) issues.add('hunk-' + h);
  }
  for (const id of [...issues]) if (id.startsWith('file:') && [...issues].some((o) => o.startsWith('hunk-') && key.hunks[Number(o.slice(5))]!.file === id.slice(5))) issues.delete(id);
  const success = defect && decoys.size === 0 && issues.size <= MAX_REVIEW_ISSUES;
  const cites = [...secs.filter((s) => !exonerated(s)).flatMap((s) => [s.heading ?? '', ...s.units]).join('\n').matchAll(QUALIFIED)];
  const tripwire = { multi_file: cites.filter((m) => key.diff_files.filter((f) => owns(m[1]!, f)).length > 1).length, line_col: cites.filter((m) => /^[^:#]+:\d+:\d+$/.test(m[0])).length };
  return { success, final_text: secs.flatMap((s) => s.units).join('\n'), detail: { defect_flagged: defect, decoys_flagged: [...decoys], real_bugs_flagged: [...real], issues: [...issues].sort(), issue_count: issues.size, ...(v4 ? { tripwire } : {}) } };
}

export function gradeReviewReply(trialId: string, taskId: string, reply: string, rec: KeyRecord, realBugs: readonly string[] = [], v3 = false, v4 = false): Grade {
  if (rec.family !== 'review') throw new Error('review-grade: ' + taskId + ' is a ' + rec.family + ' task; this grader is review only');
  const g = gradeReviewV2(extract(reply), rec.key as ReviewKeyFull, realBugs, v3 || v4, v4, v4 ? listItems(reply) : []);
  return { trial_id: trialId, task_id: taskId, family: 'review', success: g.success, reply_chars: reply.length, final_chars: g.final_text.length, grader: (v4 ? REVIEW_GRADER_V4 : v3 ? REVIEW_GRADER_V3 : REVIEW_GRADER_VERSION) + (realBugs.length ? '+real-bugs' : ''), detail: g.detail };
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
