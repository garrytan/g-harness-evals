#!/usr/bin/env bun
// Rule A's blind check (RULES.md): Cohen's kappa between Rule A's call and the majority label of the model panel
// (Gemini 4 Neon, Gemini 4 Carbon, GPT-6.2 Astra), raw agreement per stratum, and agreement between panellists.
//
//   bun docs/benchmarks/2026-11-06-qm-s1-edition/correction/panel-kappa.ts
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = join(import.meta.dir, 'rule-a-panel');
const read = (f: string) => new Map(readFileSync(join(dir, f), 'utf8').split('\n').filter((l) => l.trim()).map((l) => { const j = JSON.parse(l); return [j.id as string, j]; }));
const key = read('answer-key.jsonl');
const panel = { neon: read('labels-neon.jsonl'), carbon: read('labels-carbon.jsonl'), astra: read('labels-astra.jsonl') };
const ids = [...key.keys()].sort();
const items = read('items.jsonl');
const LABELS = ['ABOUT', 'CONTEXT'];
const problems = [
  ...Object.entries({ items, ...panel }).filter(([, m]) => m.size !== ids.length || ids.some((id) => !m.has(id))).map(([n]) => n + ' does not hold exactly the answer key ids'),
  ...Object.entries(panel).filter(([, m]) => [...m.values()].some((j) => !LABELS.includes(j.label))).map(([n]) => n + ' has a label other than ABOUT or CONTEXT'),
  ...LABELS.filter((s) => ids.filter((id) => key.get(id).rule_a === s).length !== 60).map((s) => 'the ' + s + ' stratum does not hold the 60 items RULES.md fixes'),
];
if (problems.length) { console.error('panel-kappa: ' + problems.join('; ')); process.exit(1); }

export function kappa(a: string[], b: string[]): { agreement: number; kappa: number } {
  const n = a.length, po = a.filter((x, i) => x === b[i]).length / n;
  const pe = [...new Set([...a, ...b])].reduce((s, c) => s + (a.filter((x) => x === c).length / n) * (b.filter((x) => x === c).length / n), 0);
  return { agreement: po, kappa: (po - pe) / (1 - pe) };
}

const rule = ids.map((id) => key.get(id).rule_a as string);
const labels = Object.fromEntries(Object.entries(panel).map(([n, m]) => [n, ids.map((id) => m.get(id).label as string)]));
const majority = ids.map((_, i) => { const v = Object.values(labels).map((l) => l[i]!); return v.filter((x) => x === 'ABOUT').length * 2 > v.length ? 'ABOUT' : 'CONTEXT'; });
const result = {
  items: ids.length,
  rule_vs_majority: kappa(rule, majority),
  rule_vs_each: Object.fromEntries(Object.entries(labels).map(([n, l]) => [n, kappa(rule, l)])),
  panel_pairs: { neon_astra: kappa(labels.neon!, labels.astra!), neon_carbon: kappa(labels.neon!, labels.carbon!), carbon_astra: kappa(labels.carbon!, labels.astra!) },
  panel_unanimous: ids.filter((_, i) => new Set(Object.values(labels).map((l) => l[i])).size === 1).length,
  strata: Object.fromEntries(['CONTEXT', 'ABOUT'].map((s) => { const at = rule.map((r, i) => (r === s ? i : -1)).filter((i) => i >= 0); return [s, { items: at.length, majority_agrees: at.filter((i) => majority[i] === s).length }]; })),
  disagreements: ids.map((id, i) => ({ id, uid: key.get(id).uid as string, rule_a: rule[i], panel: majority[i] })).filter((d) => d.rule_a !== d.panel),
  pass: false,
};
result.pass = result.rule_vs_majority.kappa >= 0.6;
writeFileSync(join(dir, 'panel-result.json'), JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify({ ...result, disagreements: result.disagreements.length }, null, 2));
