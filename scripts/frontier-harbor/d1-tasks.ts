#!/usr/bin/env bun
// The D1 context run's task list (internal-task): the 80 SWE-rebench July 2026 tasks with the largest mean input tokens per
// request in frontier-shootout-2026-11's Opus 5.5 Pi cell (s15, two attempts each), a measure taken in another run before
// any D1 trial. Ties break by task id. --check recomputes the list and exits 1 if the committed file differs.
//
//   bun scripts/frontier-harbor/d1-tasks.ts [--check] [--out <file>]
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const SOURCE = 'docs/benchmarks/2026-11-16-frontier-shootout/results/shards/s15/trials.jsonl';
const OUT = 'docs/benchmarks/2026-11-30-context-folding/tasks.json';
const N = 80;
const arg = (n: string) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : undefined; };

export function build(text: string) {
  const per = new Map<string, number[]>();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const r = JSON.parse(line);
    const u = r.usage ?? {};
    if (!u.requests) continue;
    per.set(r.task, [...(per.get(r.task) ?? []), u.input_tokens / u.requests]);
  }
  const ranked = [...per].map(([task, xs]) => ({ task, mean: xs.reduce((a, b) => a + b, 0) / xs.length }))
    .sort((a, b) => b.mean - a.mean || (a.task < b.task ? -1 : 1));
  const kept = ranked.slice(0, N);
  return {
    schema: 'frontier-harbor-source/1',
    note: 'D1 context run: the ' + N + ' SWE-rebench July 2026 tasks with the largest mean input tokens per request in frontier-shootout-2026-11 cell swe-opus-pi (s15). Built by scripts/frontier-harbor/d1-tasks.ts. A cell task_list of the swe-rebench-07-2026 source; every task is pinned in pin-swe-rebench-07-2026.json.',
    source: { name: 'swe-rebench-07-2026' },
    derived_from: { file: SOURCE, sha256: createHash('sha256').update(text).digest('hex'), tasks: per.size },
    smallest_mean_input_tokens_per_request: Math.floor(kept[kept.length - 1].mean),
    task_selection: { tasks: Object.fromEntries(kept.map((k) => [k.task, { mean_input_tokens_per_request: Math.round(k.mean) }])) },
  };
}

if (import.meta.main) {
  const out = arg('--out') ?? OUT;
  const body = JSON.stringify(build(readFileSync(SOURCE, 'utf8')), null, 2) + '\n';
  if (process.argv.includes('--check')) {
    if (readFileSync(out, 'utf8') !== body) { console.error('HE-CONTEXT-004 ' + out + ' is not what d1-tasks.ts builds from ' + SOURCE); process.exit(1); }
    console.log('d1 tasks: ok');
  } else { writeFileSync(out, body); console.log('wrote ' + out); }
}
