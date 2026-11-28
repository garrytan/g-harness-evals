// Value: protects=runner/run.ts preflight probes each keyword-only gbrain configuration on the split its cells' trials serve,
// so a held-out cell's tool count is read from the held-out brain; fails_when=the probe serves the dev brain for held-out cells,
// as it did when the owner-identity canary's sealed image listed 36 starter tools on its public dev brain (no owner) and 35 on
// the held-out brain its trials use, and preflight refused a run whose preregistration states 35; why_new=the probe took no
// split before; seam=keywordProbes, the grouping preflight runs; no_claim=the docker probe itself (runner/trial/gbrain.ts).
import { expect, test } from 'bun:test';
import { keywordProbes, type Cell } from '../runner/run.ts';

const cell = (id: string, split: 'dev' | 'heldout', gbrain: Record<string, unknown>) => ({ id, harness: 'claude-code', model: 'anthropic:claude-opus-5-5', slice: 'multiuser', split, repetitions: 1, ceiling: { input_tokens: 1, output_tokens: 1 }, gbrain }) as unknown as Cell;

test('keyword probes are grouped by surface, brain and split, and carry the split their cells serve', () => {
  const installer = { surface: 'starter', install: 'gbrain-installer', llm: 'proxy', extraction_model: 'anthropic:claude-haiku-5-5' };
  const probes = keywordProbes([
    cell('cc-opus-g', 'heldout', installer),
    cell('cc-opus-b', 'heldout', installer),
    cell('dev-g', 'dev', installer),
    cell('dev-company', 'dev', { surface: 'starter', brain: 'company' }),
    cell('semantic', 'heldout', { surface: 'starter', embeddings: 'openai:text-embedding-3-small' }),
  ]);
  expect(probes.map((p) => ({ label: p.label, surface: p.surface, split: p.split, cells: p.cells.map((c) => c.id) }))).toEqual([
    { label: 'starter/bot-visible/heldout', surface: 'starter', split: 'heldout', cells: ['cc-opus-g', 'cc-opus-b'] },
    { label: 'starter/bot-visible/dev', surface: 'starter', split: 'dev', cells: ['dev-g'] },
    { label: 'starter/company/dev', surface: 'starter', split: 'dev', cells: ['dev-company'] },
  ]);
});
