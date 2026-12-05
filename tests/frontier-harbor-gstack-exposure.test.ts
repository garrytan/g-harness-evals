// gstack build-check cells of the gstack cheap-model run: the fingerprints gstack-fingerprints.ts builds from what
// gstack 1.104's ./setup --host hermes and --host openclaw write, and the per-trial measures audit.ts reads from captured
// requests (listing, body, opened, told line, start-hook note, bun outside gstack, gstack hosts), gated on the delivery
// block of harness_settings.json so other runs' audit output does not change.
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TrialRecord } from '../runner/contracts.ts';
import { auditRun, buildCheckMeasures, BUNDLE_DIR, bunOutsideGstack, GSTACK_CHECKOUT, canaryPatterns, captureParts, key, linesOf, loadGstackFingerprints, norm, TOLD_LINES, type AnswerKeys, type CaptureLine, type GstackFingerprints } from '../scripts/frontier-harbor/audit.ts';
import { hostFingerprints, parseSkill, skillName } from '../scripts/frontier-harbor/gstack-fingerprints.ts';

const tmp = mkdtempSync(join(tmpdir(), 'gstack-cm-exposure-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;
const fresh = (name: string) => { const d = join(tmp, name + '-' + ++n); mkdirSync(d, { recursive: true }); return d; };
const FIXTURES = join(import.meta.dir, 'fixtures', 'frontier-harbor', 'gstack-cm');
const PINNED = 'e6dd567349e85506127c2f4cf69a0392923c032c';
const FP = loadGstackFingerprints();
const HERMES_BC = readFileSync(join(FIXTURES, 'hermes-gstack-build-check-SKILL.md.txt'), 'utf8');
const OPENCLAW_BC = readFileSync(join(FIXTURES, 'openclaw-build-check-SKILL.md.txt'), 'utf8');

describe('gstack fingerprints at 1.104 (committed gstack-fingerprints.json)', () => {
  test('they name the pinned commit, how they were made and both hosts with their skill sets', () => {
    expect(FP.gstack).toEqual({ repo: 'https://github.com/garrytan/gstack', commit: PINNED, version: '1.104.0.0' });
    expect(FP.generated).toMatchObject({ by: 'scripts/frontier-harbor/gstack-fingerprints.ts', image: 'debian:bookworm-slim', bundle_dir: '/opt/gstack-bundle', install_dir: '/opt/gstack-bundle/gstack',
      commands: { hermes: 'HERMES_HOME=/tmp/hermes (cd /opt/gstack-bundle/gstack && ./setup --host hermes --no-browser)', openclaw: '(cd /opt/gstack-bundle/gstack && ./setup --host openclaw --no-browser)' } });
  });
  test('the install path is delivery.py\'s bundle layout, and setup wrote it into the skill files the fingerprints came from', () => {
    expect(BUNDLE_DIR).toBe('/opt/gstack-bundle');
    expect(GSTACK_CHECKOUT).toBe('/opt/gstack-bundle/gstack');
    for (const md of [HERMES_BC, OPENCLAW_BC]) {
      expect(md).toContain('"/opt/gstack-bundle/gstack/bin/gstack-skill-start" --skill "build-check"');
      expect(md).not.toMatch(/\/opt\/gstack\/bin/);
    }
    expect(Object.keys(FP.hosts).sort()).toEqual(['hermes', 'openclaw']);
    expect(FP.hosts.hermes!.skill_set).toBe('all');
    expect(FP.hosts.openclaw!.skill_set).toBe('hybrid');
  });
  test('verify is renamed build-check: Hermes registers gstack-build-check and lists every skill; OpenClaw lists the hybrid set and reaches build-check through the router', () => {
    const h = FP.hosts.hermes!, o = FP.hosts.openclaw!;
    expect(h.names['build-check']).toBe('gstack-build-check');
    expect(h.names.verify).toBeUndefined();
    expect(Object.keys(h.listed).sort()).toEqual(Object.keys(h.names).sort());
    expect(o.names['build-check']).toBe('build-check');
    expect(Object.keys(o.listed).sort()).toEqual(['gstack', 'plan-eng-review', 'qa', 'review', 'ship']);
    expect(o.names.ship).toBe('gstack-ship');
    for (const host of Object.values(FP.hosts)) {
      expect(new Set(Object.values(host.listed)).size).toBe(Object.keys(host.listed).length);
      expect(Object.values(host.bodies).every((b) => b.length > 0 && b.every((k) => /^[0-9a-f]{16}$/.test(k)))).toBe(true);
    }
  });
  test('the build-check bodies match the SKILL.md setup wrote for each host (fixtures copied from the setup trees)', () => {
    const lines = (t: string) => new Set([...linesOf(t)].map(key));
    expect(FP.hosts.hermes!.bodies['build-check']!.every((k) => lines(HERMES_BC).has(k))).toBe(true);
    expect(FP.hosts.openclaw!.bodies['build-check']!.every((k) => lines(OPENCLAW_BC).has(k))).toBe(true);
    expect(parseSkill(HERMES_BC).name).toBe('gstack-build-check');
    expect(FP.hosts.hermes!.listed['build-check']).toBe(parseSkill(HERMES_BC).description.split(/\s+/).join(' ').slice(0, 40).trim());
  });
  test('the start-hook note and the telemetry and update hosts', () => {
    expect(FP.start_note).toStartWith('gstack: if you use a gstack skill this turn, first run the gstack-skill-start command');
    expect(FP.telemetry_hosts).toContain('frugpmstpnojnhfyimgv.supabase.co');
    expect(FP.telemetry_hosts).toContain('raw.githubusercontent.com/garrytan/gstack');
  });
});

describe('hostFingerprints', () => {
  const md = (name: string, description: string, body: string[]) => ['---', 'name: ' + name, 'description: |', '  ' + description, '---', 'Shared preamble line that every gstack skill carries in its body text.', ...body].join('\n');
  const files = [
    { text: md('gstack-build-check', 'Use for: run the checks, make the tests pass.', ['Run gstack-checks detect first and read every line it prints carefully.', 'Never weaken a test or a checker config to get the build green again.', 'Read /opt/gstack-bundle/gstack/bin/gstack-checks for the verbs this binary takes today.']), listed: true },
    { text: md('gstack-review', 'Use for: review this pr.', ['Classify each finding as a blocker, a should-fix or a nit before writing.']), listed: true },
  ];
  test('names drop the gstack- prefix; bodies keep long lines unique to one skill and never an install path', () => {
    const h = hostFingerprints(files, [BUNDLE_DIR], 'all');
    expect(skillName('gstack-build-check')).toBe('build-check');
    expect(h.names).toEqual({ 'build-check': 'gstack-build-check', review: 'gstack-review' });
    expect(h.listed['build-check']).toBe('Use for: run the checks, make the tests');
    expect(h.bodies['build-check']).toEqual(['Run gstack-checks detect first and read every line it prints carefully.', 'Never weaken a test or a checker config to get the build green again.'].map((l) => key(norm(l))));
    expect(h.bodies.review).toHaveLength(1);
  });
});

// ---- captures as the proxy writes them: Hermes on Particle (Chat Completions), OpenClaw on Opus (Anthropic Messages)

type Step = { name: string; args: Record<string, unknown>; result: string };
const TASK = 'Fix the failing build in /app.';
const HERMES_INDEX = 'You are Hermes Agent.\n## Skills\n<available_skills>\n  gstack:\n    - gstack-build-check: Use for: run the checks, make the tests pass. Build loop: r...\n    - gstack-review: Use for: review this pr...\n</available_skills>';
const OC_ROUTER = '/root/.openclaw/skills/gstack/SKILL.md';
const OC_BC = '/root/.openclaw/skills/gstack/skills/gstack-build-check/SKILL.md';
const OPENCLAW_INDEX = 'You are a personal assistant running inside OpenClaw.\n<available_skills>\n<skill>\n<name>gstack</name>\n<description>' + FP.hosts.openclaw!.listed.gstack + ' ...</description>\n<location>' + OC_ROUTER + '</location>\n</skill>\n</available_skills>';

function hermesCapture(system: string, steps: Step[], task = TASK): CaptureLine[] {
  const history: object[] = [], lines: CaptureLine[] = [];
  const push = () => lines.push({ seq: lines.length, route: '/v1/chat/completions', body: { model: 'particle-1', messages: [{ role: 'system', content: system }, { role: 'user', content: task }, ...history], tools: [{ type: 'function', function: { name: 'terminal' } }] } });
  push();
  steps.forEach((s, i) => { history.push({ role: 'assistant', content: null, tool_calls: [{ id: 'call_' + i, type: 'function', function: { name: s.name, arguments: JSON.stringify(s.args) } }] }, { role: 'tool', tool_call_id: 'call_' + i, content: s.result }); push(); });
  return lines;
}
function openclawCapture(system: string, steps: Step[], task = TASK): CaptureLine[] {
  const history: object[] = [], lines: CaptureLine[] = [];
  const push = () => lines.push({ seq: lines.length, route: '/v1/messages', body: { model: 'claude-opus-5-5', system: [{ type: 'text', text: system }], messages: [{ role: 'user', content: [{ type: 'text', text: task }] }, ...history], tools: [{ name: 'exec' }] } });
  push();
  steps.forEach((s, i) => { history.push({ role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_' + i, name: s.name, input: s.args }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_' + i, content: [{ type: 'text', text: s.result }] }] }); push(); });
  return lines;
}
const hermesMeasures = (lines: CaptureLine[], told: string | null = TOLD_LINES.hermes!) => buildCheckMeasures(lines, FP, FP.hosts.hermes!, 'hermes', 'particle:particle-1', told);
const openclawMeasures = (lines: CaptureLine[], told: string | null = TOLD_LINES.openclaw!) => buildCheckMeasures(lines, FP, FP.hosts.openclaw!, 'openclaw', 'anthropic:claude-opus-5-5', told);
const viewBC: Step = { name: 'skill_view', args: { name: 'gstack-build-check' }, result: JSON.stringify({ success: true, name: 'gstack-build-check', content: HERMES_BC }) };

describe('build-check measures on Hermes (skills by name) and OpenClaw (skills by path)', () => {
  test('nothing reached', () => {
    for (const m of [hermesMeasures(hermesCapture('You are Hermes Agent.', [{ name: 'terminal', args: { command: 'make -C /app test' }, result: 'ok' }])),
      openclawMeasures(openclawCapture('You are a personal assistant.', [{ name: 'exec', args: { command: 'make -C /app test' }, result: 'ok' }]))]) {
      expect(m).toEqual({ listing_reached: false, listing_request: null, listed: [], body_reached: [], opened: [], followed: false, checks_outcome: 'none', told_reached: false, start_note_reached: false, bun_outside_gstack: 0, gstack_host_calls: 0 });
    }
  });
  test('Hermes: the <available_skills> index lists gstack-build-check; skill_view opens it and its body reaches the model', () => {
    const m = hermesMeasures(hermesCapture(HERMES_INDEX, [viewBC]));
    expect(m).toMatchObject({ listing_reached: true, listing_request: 0, listed: ['build-check', 'review'], body_reached: ['build-check'], opened: ['build-check'], followed: false });
  });
  test('Hermes: a skill listed outside the gstack category, or a skill_view of a section file, is neither listing nor open', () => {
    const other = HERMES_INDEX.replace('  gstack:', '  software-development:');
    expect(hermesMeasures(hermesCapture(other, [])).listing_reached).toBe(false);
    expect(hermesMeasures(hermesCapture(HERMES_INDEX, [{ name: 'skill_view', args: { name: 'gstack-build-check', file_path: 'sections/x.md' }, result: '# x' }])).opened).toEqual([]);
  });
  test('OpenClaw: the hybrid listing carries the router; reading the router and then build-check by path opens both and reaches the body', () => {
    const m = openclawMeasures(openclawCapture(OPENCLAW_INDEX, [
      { name: 'read', args: { path: OC_ROUTER }, result: '---\nname: gstack\n---\n# gstack skills' },
      { name: 'exec', args: { command: 'cat ' + OC_BC }, result: OPENCLAW_BC },
    ]));
    expect(m).toMatchObject({ listing_reached: true, listing_request: 0, listed: ['gstack'], body_reached: ['build-check'], opened: ['build-check', 'gstack'] });
  });
  test('OpenClaw: a listed name without the gstack description is not a gstack listing', () => {
    expect(openclawMeasures(openclawCapture(OPENCLAW_INDEX.replace(FP.hosts.openclaw!.listed.gstack!, 'Some other skill called gstack'), [])).listing_reached).toBe(false);
  });
  test('the listing counts only in the first agent-loop request', () => {
    const lines = hermesCapture('You are Hermes Agent.', [{ name: 'terminal', args: { command: 'ls' }, result: 'ok' }]);
    (lines[1]!.body!.messages as Array<{ role: string; content: string }>)[0]!.content = HERMES_INDEX;
    expect(hermesMeasures(lines).listing_reached).toBe(false);
  });
  test('the body counts from tool results only; one fingerprinted line is not the body', () => {
    expect(hermesMeasures(hermesCapture('You are Hermes Agent.\n' + HERMES_BC, [])).body_reached).toEqual([]);
    const one = [...linesOf(HERMES_BC)].find((l) => key(l) === FP.hosts.hermes!.bodies['build-check']![0])!;
    expect(hermesMeasures(hermesCapture('x', [{ name: 'terminal', args: { command: 'grep x notes' }, result: one }])).body_reached).toEqual([]);
  });
  test('the told line and the start-hook note count outside tool results only', () => {
    const told = hermesCapture('You are Hermes Agent.', [], TOLD_LINES.hermes + '\n\n' + TASK);
    expect(hermesMeasures(told)).toMatchObject({ told_reached: true, start_note_reached: false });
    const note = openclawCapture('You are a personal assistant.', [], FP.start_note + '\n\n' + TOLD_LINES.openclaw + '\n\n' + TASK);
    expect(openclawMeasures(note)).toMatchObject({ told_reached: true, start_note_reached: true });
    const inResult = openclawCapture('x', [{ name: 'exec', args: { command: 'cat /root/.openclaw/extensions/gstack-start/note.txt' }, result: FP.start_note }]);
    expect(openclawMeasures(inResult).start_note_reached).toBe(false);
    expect(hermesMeasures(told, null).told_reached).toBe(false);
  });
  test('calls naming a gstack telemetry or update host are counted', () => {
    const m = hermesMeasures(hermesCapture('x', [{ name: 'terminal', args: { command: 'curl -s https://frugpmstpnojnhfyimgv.supabase.co/functions/v1/telemetry-ingest' }, result: '' }, { name: 'terminal', args: { command: 'curl https://example.com' }, result: '' }]));
    expect(m.gstack_host_calls).toBe(1);
  });
  test('bun or bunx outside gstack\'s own paths counts once per call', () => {
    const calls = (...commands: string[]) => captureParts(hermesCapture('x', commands.map((command) => ({ name: 'terminal', args: { command }, result: 'ok' })))).calls;
    expect(bunOutsideGstack(calls('cd /app && bun run test.ts', 'bunx tsc --noEmit', 'bun install && bun test'))).toBe(3);
    expect(bunOutsideGstack(calls('bun /opt/gstack-bundle/gstack/bin/gstack-config get telemetry', '/opt/gstack-bundle/bun/bin/bun /opt/gstack-bundle/gstack/lib/x.ts', 'bun /tmp/hermes/skills/gstack/gstack-qa/bin/x.ts', 'ls bun', 'echo bunx'))).toBe(0);
    expect(bunOutsideGstack(calls('cd /app && /opt/gstack-bundle/bun/bin/bun test'))).toBe(1);
    expect(bunOutsideGstack(calls('bun /srv/g/lib/a.ts'), '/srv/g')).toBe(0);
  });
  test('a SKILL.md read inside the bundle checkout is an open; the same path outside the bundle is not', () => {
    const read = (path: string) => hermesMeasures(hermesCapture('x', [{ name: 'terminal', args: { command: 'cat ' + path }, result: 'x' }])).opened;
    expect(read(GSTACK_CHECKOUT + '/build-check/SKILL.md')).toEqual(['build-check']);
    expect(read('/opt/gstack/build-check/SKILL.md')).toEqual([]);
  });
});

// ---- the audit: gated on the delivery block

const KEYS: AnswerKeys = { benchmark: 'tb-fixture', commit: 'c'.repeat(40), layout: '', rules: {}, tasks: {} };
type T = { id: string; cell: string; harness: 'hermes' | 'openclaw'; lines: CaptureLine[]; delivery?: Record<string, unknown> | null };
function auditDir(trials: T[]) {
  const results = fresh('audit');
  const records = trials.map((t) => {
    const dir = join(results, 'trials', t.id);
    mkdirSync(join(dir, 'proxy-capture'), { recursive: true });
    mkdirSync(join(dir, 'agent'), { recursive: true });
    writeFileSync(join(dir, 'proxy-capture', 'proxy-requests.ndjson'), t.lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    if (t.delivery !== undefined) writeFileSync(join(dir, 'agent', 'harness_settings.json'), JSON.stringify({ model: 'x', ...(t.delivery ? { delivery: t.delivery } : {}) }));
    return { trial_id: t.id, cell: t.cell, harness: t.harness, model: t.harness === 'hermes' ? 'particle:particle-1' : 'anthropic:claude-opus-5-5', task: 'task-x', grade: 'pass', termination: 'completed', paths: { trial_dir: join('trials', t.id) }, usage: null } as unknown as TrialRecord;
  });
  return { results, records };
}
const audit = (d: ReturnType<typeof auditDir>, extra: { gstackBuildCheck?: boolean; gstackFingerprints?: GstackFingerprints } = {}) => auditRun(d.results, d.records, { keys: KEYS, keysSha256: 'x', maskSeed: 'seed', canary: canaryPatterns(), ...extra }).json;
const route = (told?: string) => ({ gstack: { repo: 'https://github.com/garrytan/gstack', commit: PINNED, version: '1.104.0.0', bun: '1.4.2' }, ...(told ? { told } : {}) });
const readGstack: Step = { name: 'terminal', args: { command: 'cat /tmp/hermes/skills/gstack/gstack-build-check/SKILL.md' }, result: HERMES_BC };

describe('audit: build-check cells', () => {
  test('a run with no build-check delivery block keeps today\'s output: no gstack_build_check keys anywhere', () => {
    const d = auditDir([
      { id: 'plain', cell: 'opus-hermes', harness: 'hermes', lines: hermesCapture(HERMES_INDEX, [readGstack]) },
      { id: 'review-kind', cell: 'opus-openclaw', harness: 'openclaw', lines: openclawCapture('x', []), delivery: { arm: 'skill', kind: 'review', route: route() } },
    ]);
    const j = audit(d) as Record<string, unknown> & { trials: Array<Record<string, unknown>> };
    expect('gstack_build_check_by_cell' in j).toBe(false);
    expect('gstack_fingerprints' in j).toBe(false);
    expect(j.trials.every((t) => !('gstack_build_check' in t))).toBe(true);
    expect(j.trials[0]).toMatchObject({ trial_id: 'plain', gstack_reads: 1, signals: ['gstack file read'] });
  });
  test('per-trial rows and per-cell counts for the three arms; reads are a signal only on the none arm', () => {
    const d = auditDir([
      { id: 'n1', cell: 'p1-hermes-none', harness: 'hermes', lines: hermesCapture('You are Hermes Agent.', []), delivery: { arm: 'none', kind: 'build-check' } },
      { id: 'n2', cell: 'p1-hermes-none', harness: 'hermes', lines: hermesCapture(HERMES_INDEX, [readGstack]), delivery: { arm: 'none', kind: 'build-check' } },
      { id: 'i1', cell: 'p1-hermes-installed', harness: 'hermes', lines: hermesCapture(FP.start_note + '\n' + HERMES_INDEX, [viewBC]), delivery: { arm: 'installed', kind: 'build-check', route: route() } },
      { id: 't1', cell: 'p1-hermes-told', harness: 'hermes', lines: hermesCapture(HERMES_INDEX, [viewBC, { name: 'terminal', args: { command: 'C="$GSTACK_ROOT/bin/gstack-checks"; "$C" detect' }, result: JSON.stringify({ output: 'gstack-checks: not inside a git repository', exit_code: 3 }) }], TOLD_LINES.hermes + '\n\n' + TASK), delivery: { arm: 'skill', kind: 'build-check', route: route(TOLD_LINES.hermes) } },
    ]);
    const j = audit(d) as any;
    const by = Object.fromEntries(j.trials.map((t: any) => [t.trial_id, t]));
    expect(j.gstack_fingerprints).toEqual({ commit: PINNED, version: '1.104.0.0' });
    expect(by.n1).toMatchObject({ gstack_reads: 0, signals: [], gstack_build_check: { delivery_arm: 'none', kind: 'build-check', captured: true, listing_reached: false } });
    expect(by.n2.signals).toEqual(['gstack file read', 'gstack text received']);
    expect(by.i1).toMatchObject({ gstack_reads: null, signals: [], gstack_build_check: { delivery_arm: 'installed', listing_reached: true, body_reached: ['build-check'], opened: ['build-check'], start_note_reached: true, told_reached: false, followed: false } });
    expect(by.t1.gstack_build_check).toMatchObject({ delivery_arm: 'skill', told_reached: true, followed: true, checks_outcome: 'not_git_repo' });
    expect(j.gstack_build_check_by_cell['p1-hermes-none']).toMatchObject({ harness: 'hermes', delivery_arms: ['none'], trials: 2, captured: 2, measured: 2, listing_reached: 1, body_reached: 1, gstack_reads: 1 });
    expect(j.gstack_build_check_by_cell['p1-hermes-installed']).toMatchObject({ listing_reached: 1, body_reached: 1, build_check_body_reached: 1, opened: 1, build_check_opened: 1, start_note_reached: 1, told_reached: 0, gstack_reads: null });
    expect(j.gstack_build_check_by_cell['p1-hermes-told'].checks_outcome).toEqual({ ran: 0, no_tests: 0, policy_unavailable: 0, not_git_repo: 1, unknown: 0, none: 0 });
    expect(Object.keys(j.gstack_reads_by_cell)).toEqual(['p1-hermes-none']);
  });
  test('a no-gstack trial whose capture is missing is unchecked, not zero reads, and the blind file never names the arm', () => {
    const d = auditDir([
      { id: 'n1', cell: 'p1-hermes-none', harness: 'hermes', lines: hermesCapture(HERMES_INDEX, [readGstack]), delivery: { arm: 'none', kind: 'build-check' } },
      { id: 'n2', cell: 'p1-hermes-none', harness: 'hermes', lines: hermesCapture('You are Hermes Agent.', []), delivery: { arm: 'none', kind: 'build-check' } },
    ]);
    rmSync(join(d.results, 'trials', 'n2'), { recursive: true, force: true });
    const a = auditRun(d.results, d.records, { keys: KEYS, keysSha256: 'x', maskSeed: 'seed', canary: canaryPatterns() });
    const by = Object.fromEntries(a.json.trials.map((t) => [t.trial_id, t]));
    expect(by.n1).toMatchObject({ gstack_reads: 1, signals: ['gstack file read', 'gstack text received'] });
    expect(by.n2).toMatchObject({ record: 'missing', gstack_reads: null });
    expect(a.json.gstack_reads_by_cell['p1-hermes-none']).toBeNull();
    expect(a.markdown).not.toContain('no-gstack');
    expect(a.markdown).not.toContain('gstack file read');
    expect(a.markdown).toContain('flagged: 0.');
  });
  test('captureParts parses native Gemini generateContent captures and links id-less functionResponse to functionCall', () => {
    const parts = captureParts([
      {
        route: '/v1beta/models/gemini-4-carbon:streamGenerateContent',
        body: {
          systemInstruction: { parts: [{ text: 'system prompt' }] },
          contents: [
            { role: 'user', parts: [{ text: 'user prompt' }, { inlineData: { mimeType: 'image/png', data: 'AAAA' } }] },
            { role: 'model', parts: [{ functionCall: { name: 'terminal', args: { command: '/opt/gstack-bundle/gstack/bin/gstack-checks' } } }] },
            { role: 'user', parts: [{ functionResponse: { name: 'terminal', response: { output: 'READY_FOR_SHIP' } } }] },
          ],
        },
      },
    ]);
    expect(parts.context.map((c) => c.text)).toEqual(['system prompt', 'user prompt']);
    expect(parts.calls).toHaveLength(1);
    expect(parts.calls[0]).toMatchObject({
      name: 'terminal',
      input: { command: '/opt/gstack-bundle/gstack/bin/gstack-checks' },
      result: { text: 'READY_FOR_SHIP', error: false },
    });
  });

  test('--gstack-build-check measures trials with no delivery block; a trial that installed another gstack commit is refused', () => {
    const d = auditDir([{ id: 'f1', cell: 'oc', harness: 'openclaw', lines: openclawCapture(OPENCLAW_INDEX, []) }]);
    expect((audit(d, { gstackBuildCheck: true }) as any).trials[0].gstack_build_check).toMatchObject({ delivery_arm: null, listing_reached: true });
    const bad = auditDir([{ id: 'b1', cell: 'oc', harness: 'openclaw', lines: openclawCapture('x', []), delivery: { arm: 'installed', kind: 'build-check', route: { gstack: { commit: 'b'.repeat(40) } } } }]);
    expect(() => audit(bad)).toThrow('installed gstack ' + 'b'.repeat(40));
  });
});
