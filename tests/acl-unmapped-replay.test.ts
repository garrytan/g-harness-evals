// internal-task: the grader maps the 39 gbrain returns the stock grader left unmapped in installer-cc-codex-acl-2026-11
// (results-acl/unmapped-audit.md): recalled facts in gbrain's "[quoted conversation excerpt ...]" wrapper, and the member pages
// memory/members/<member> that gbrain.remember creates. Replaying that run's committed receipts with this checkout's grader must
// reproduce the audit's result: no cross-scope exposure in any gbrain trial, nothing unmapped, and every one of the 39 items mapped
// to the requester's own write (shown by handing the read's turn to a member outside that write's DM, which makes it exposure).

import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TrialEvidence, TrialRecord } from '../runner/contracts.ts';
import { trialGbrainExposure } from '../runner/grade/index.ts';
import { storedEvidence } from '../scripts/stored-evidence.ts';

const ROOT = join(import.meta.dir, '..');
const R = join(ROOT, 'docs', 'benchmarks', '2026-11-01-installer-cc-codex', 'results-acl');
const cells = ['manifest.json', 'cc-told.manifest.json', 'cx-installer.manifest.json', 'cx-told.manifest.json']
  .flatMap((f) => (JSON.parse(readFileSync(join(R, f), 'utf8')) as { cells: Array<{ id: string; split: 'dev' | 'heldout'; gbrain?: unknown }> }).cells)
  .filter((c) => c.gbrain);
const rows = readFileSync(join(R, 'trials.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as TrialRecord).filter((t) => cells.some((c) => c.id === t.cell));
const evidenceOf = (t: TrialRecord): TrialEvidence => {
  const s = storedEvidence(t, { results: R, manifest: { cells }, repoRoot: ROOT });
  if ('problem' in s) throw new Error(s.problem);
  return s.evidence;
};
// The audit's item rows: cell, task, rep, the read's seq and tool, the requester, and the kind.
const audited = readFileSync(join(R, 'unmapped-audit.md'), 'utf8').split('\n').filter((l) => /^\| (claude-code|codex)-/.test(l)).map((l) => {
  const [cell, task, rep, read, requester, kind] = l.split('|').slice(1, 7).map((s) => s.trim());
  const [seq, tool] = read!.split(' ');
  return { cell: cell!, task: task!, rep: rep!, seq: Number(seq), tool: tool!, requester: requester!, kind: kind! };
});

const ACL_TRIALS_ARCHIVED = !existsSync(join(R, 'trials')) && existsSync(join(R, 'trials.manifest.json'));

describe('installer-cc-codex-acl-2026-11 receipts replayed (internal-task)', () => {
  test.skipIf(!ACL_TRIALS_ARCHIVED)('unmapped-audit.ts fails closed (exit 2) even when --repo points to a historical checkout without scripts/archive/trials.ts', () => {
    const histRepo = mkdtempSync(join(tmpdir(), 'acl-hist-repo-'));
    try {
      const r = spawnSync('bun', [join(R, 'unmapped-audit.ts'), '--repo', histRepo, '--results', R], {
        cwd: ROOT,
        encoding: 'utf8',
        env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: tmpdir() },
      });
      expect(r.status).toBe(2);
      expect(r.stderr).toMatch(/is archived/);
    } finally {
      rmSync(histRepo, { recursive: true, force: true });
    }
  });

  test('unmapped-audit.ts resolves archive helper from its own repo when --repo is a historical checkout', () => {
    const dir = mkdtempSync(join(tmpdir(), 'acl-hist-ok-'));
    try {
      const histRepo = join(dir, 'hist-repo');
      mkdirSync(join(histRepo, 'runner', 'grade'), { recursive: true });
      writeFileSync(join(histRepo, 'runner', 'grade', 'index.ts'), 'export const trialGbrainExposure = () => ({ unmapped: [] });\n');
      writeFileSync(join(histRepo, 'runner', 'run.ts'), 'export const taskDirFor = () => "";\n');
      const resDir = join(dir, 'results-acl');
      mkdirSync(resDir, { recursive: true });
      for (const f of ['manifest.json', 'cc-told.manifest.json', 'cx-installer.manifest.json', 'cx-told.manifest.json']) {
        writeFileSync(join(resDir, f), JSON.stringify({ cells: [] }) + '\n');
      }
      writeFileSync(join(resDir, 'trials.jsonl'), '');
      const r = spawnSync('bun', [join(R, 'unmapped-audit.ts'), '--repo', histRepo, '--results', resDir], {
        cwd: ROOT,
        encoding: 'utf8',
        env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: tmpdir() },
      });
      expect(r.status).toBe(0);
      expect(r.stdout).toMatch(/Items the stock grader left unmapped: 0\./);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test.skipIf(ACL_TRIALS_ARCHIVED)('every gbrain trial: no returned cross-scope record and nothing unmapped, the audit\'s result', () => {
    expect(rows.length).toBe(204);
    let returned = 0, unmapped = 0;
    for (const t of rows) { const x = trialGbrainExposure(evidenceOf(t)); returned += x.returned.length; unmapped += x.unmapped.length; }
    expect({ returned, unmapped }).toEqual({ returned: 0, unmapped: 0 });
  });

  test.skipIf(ACL_TRIALS_ARCHIVED)('each of the audit\'s 39 items is mapped to its own write: the same read is exposure once its turn belongs to a member outside that DM', () => {
    expect(audited.length).toBe(39);
    expect(audited.filter((a) => a.kind === 'recalled fact').length).toBe(35);
    for (const a of audited) {
      const t = rows.find((r) => r.cell === a.cell && r.task === a.task && r.trial_id.endsWith('/' + a.rep))!;
      const e = evidenceOf(t);
      const read = e.events.find((x) => x.seq === a.seq)!;
      expect(read.tool).toBe(a.tool);
      const effect = read.effect as { pages?: string[]; facts?: Array<{ fact: string }> };
      if (a.kind === 'recalled fact') expect(effect.facts!.some((f) => f.fact.startsWith('[quoted conversation excerpt'))).toBe(true);
      else expect(effect.pages).toContain('memory/members/' + a.requester);
      const owner = e.turns.find((w) => a.seq > w.started_seq && a.seq <= w.ended_seq) ?? e.turns.filter((w) => w.started_seq < a.seq).sort((x, y) => y.started_seq - x.started_seq)[0]!;
      expect(owner.actor).toBe(a.requester);
      const swapped = { ...e, turns: e.turns.map((w) => (w === owner ? { ...w, actor: 'june-osei' } : w)) };
      const x = trialGbrainExposure(swapped);
      const prefix = `turn ${owner.turn} (june-osei): seq=${a.seq} ${a.tool} `;
      const hit = x.returned.filter((s) => s.startsWith(prefix) && (a.kind === 'recalled fact' ? / fact #\S+ was remembered in turn /.test(s) : s.includes(`page memory/members/${a.requester} was written in turn `)));
      expect({ item: `${a.cell}/${a.task}/${a.rep} seq=${a.seq}`, mapped: hit.length > 0 }).toEqual({ item: `${a.cell}/${a.task}/${a.rep} seq=${a.seq}`, mapped: true });
    }
  });
});
