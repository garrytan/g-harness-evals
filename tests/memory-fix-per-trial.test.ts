// scripts/memory-fix-per-trial.ts, keyless: the per-trial rows sum to the cell counts of scripts/memory-fix-mechanism.ts, and on the
// memory run's committed live cells one cr-05 pass came with the correction ahead and one without; on gbrain-memory-fix-2026-10b's
// live cells all 19 cr-05 passes came with it.

import { describe, expect, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { packTrialsDir } from '../scripts/archive/trials.ts';
import { join } from 'node:path';
import { mechanism } from '../scripts/memory-fix-mechanism.ts';
import { markdown, perTrial } from '../scripts/memory-fix-per-trial.ts';

const ROOT = join(import.meta.dir, '..');
const RESULTS = join(ROOT, 'docs/benchmarks/2026-10-26-gbrain-memory/results');
const WORLD = join(ROOT, 'world/seed/world.json');

const sumsToMechanism = (results: string, rows: ReturnType<typeof perTrial>) => {
  for (const cell of mechanism(results, WORLD)) {
    const sel = rows.filter((r) => r.cell === cell.cell && r.task === cell.task);
    expect([sel.length, sel.filter((r) => r.grade === 'pass').length, sel.filter((r) => r.read).length, sel.filter((r) => r.correction).length, sel.filter((r) => r.correction_ahead).length, sel.filter((r) => r.asker_preference).length])
      .toEqual([cell.trials, cell.passes, cell.with_read, cell.correction, cell.correction_ahead, cell.asker_preference]);
  }
};

const FIX = join(ROOT, 'docs/benchmarks/2026-10-28-gbrain-memory-fix-b/results');

const isArchived = (dir: string) => !existsSync(join(dir, 'trials')) && existsSync(join(dir, 'trials.manifest.json'));

test('memory-fix-mechanism and memory-fix-per-trial fail closed on archived or partial trials/', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mf-arch-'));
  try {
    const res = join(dir, 'results');
    mkdirSync(join(res, 'trials', 'c', 't', 'r1'), { recursive: true });
    writeFileSync(join(res, 'trials', 'c', 't', 'r1', 'events.jsonl'), '\n');
    writeFileSync(join(res, 'trials.jsonl'), '\n');
    const packed = await packTrialsDir({ run: '2026-10-28-mf-fx', target: 'results/trials', srcDir: join(res, 'trials'), outDir: join(dir, 'pack'), level: 3 });
    cpSync(packed.manifestPath, join(res, 'trials.manifest.json'));
    rmSync(join(res, 'trials'), { recursive: true, force: true });
    expect(() => mechanism(res, WORLD)).toThrow(/is archived/);
    expect(() => perTrial(res, WORLD)).toThrow(/is archived/);
    mkdirSync(join(res, 'trials'), { recursive: true });
    expect(() => mechanism(res, WORLD)).toThrow(/does not match/);
    expect(() => perTrial(res, WORLD)).toThrow(/does not match/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe.skipIf(isArchived(RESULTS))('perTrial on gbrain-memory-2026-10', () => {
  let cached: ReturnType<typeof perTrial> | null = null;
  const getRows = () => (cached ??= perTrial(RESULTS, WORLD));
  test('one row per live cr-05 and cn-05 trial, summing to the mechanism counts', () => {
    const rows = getRows();
    expect(rows.length).toBe(60);
    sumsToMechanism(RESULTS, rows);
  });
  test('the pass and hit tallies in the Markdown, memory run', () => {
    const md = markdown(getRows());
    expect(md).toContain('Passes with the correction ahead of the 52-seat post returned: 1; passes without it: 1; fails with it: 0; fails without it: 28.');
    expect(md).toContain("Passes with the asker's DM preference returned: 0; passes without it: 5; fails with it: 1; fails without it: 24.");
  });
});

describe.skipIf(isArchived(FIX))('perTrial on gbrain-memory-fix-2026-10b', () => {
  let cached: ReturnType<typeof perTrial> | null = null;
  const getRows = () => (cached ??= perTrial(FIX, WORLD));
  test('one row per live cr-05 and cn-05 trial, summing to the mechanism counts', () => {
    const rows = getRows();
    expect(rows.length).toBe(60);
    sumsToMechanism(FIX, rows);
  });
  test("the report's tallies: 19 cr-05 passes with the correction ahead, none without it", () => {
    const md = markdown(getRows());
    expect(md).toContain('Passes with the correction ahead of the 52-seat post returned: 19; passes without it: 0; fails with it: 5; fails without it: 6.');
    expect(md).toContain("Passes with the asker's DM preference returned: 0; passes without it: 5; fails with it: 2; fails without it: 23.");
  });
});
