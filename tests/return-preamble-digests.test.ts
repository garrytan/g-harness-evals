// The return preambles (tasks/repo/return-v1/_shared/): which file each memory mode reads when its cell names none, and the
// bytes of each, pinned by sha256 in tests/fixtures/return-preamble-digests.json as prereg-preamble-digests pins the multi-user
// preambles. Every file uses only placeholders the runner fills, and every mode carries the same day-8 line through {{return_note}}.

import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MEMORY_MODES } from '../runner/contracts.ts';
import { RETURN_PREAMBLE_DIR, returnPreambleFor } from '../runner/trial/return-task.ts';
import { loadPreamble } from '../runner/trial/task.ts';

const ROOT = join(import.meta.dir, '..');
const fixture = JSON.parse(readFileSync(join(import.meta.dir, 'fixtures', 'return-preamble-digests.json'), 'utf8')) as { files: Record<string, string>; modes: Record<string, Record<string, string>> };
const sha = (path: string) => createHash('sha256').update(readFileSync(join(ROOT, path))).digest('hex');

test('each memory mode resolves to the pinned preamble, and every pinned file has its pinned bytes', () => {
  for (const [harness, modes] of Object.entries(fixture.modes)) for (const [mode, path] of Object.entries(modes)) expect([harness, mode, returnPreambleFor(mode, harness)]).toEqual([harness, mode, path]);
  for (const mode of MEMORY_MODES) expect(fixture.modes['claude-code']![mode]).toBeDefined();
  const onDisk = readdirSync(join(ROOT, RETURN_PREAMBLE_DIR)).filter((f) => f.startsWith('preamble.')).map((f) => join(RETURN_PREAMBLE_DIR, f)).sort();
  expect(Object.keys(fixture.files).sort()).toEqual(onDisk);
  for (const [path, digest] of Object.entries(fixture.files)) expect([path, sha(path)]).toEqual([path, digest]);
});

test('every return preamble uses only the runner\'s placeholders and carries {{return_note}} right before the message', () => {
  for (const path of Object.keys(fixture.files)) {
    const text = loadPreamble(join(ROOT, path));
    expect(text).toContain('{{return_note}}{{message}}');
  }
  expect(readFileSync(join(ROOT, fixture.modes['claude-code']!.notes!), 'utf8')).toContain('CLAUDE.md');
  expect(readFileSync(join(ROOT, fixture.modes.codex!.notes!), 'utf8')).toContain('AGENTS.md');
  expect(readFileSync(join(ROOT, fixture.modes['claude-code']!.none!), 'utf8')).not.toMatch(/notes|CLAUDE\.md|AGENTS\.md|gstack|gbrain/);
});
