// review-proven-bugs rig: which SKILL.md files count as gstack (rig/skill-files.ts), in QM's image listing and audit
// (qm-session.ts classifyListing, qm-exposure.ts) and in the Claude Code and Codex audit (session.ts). Keyless. The case
// is Stage-0's false positive: reth ships .agents/skills/reth-rust-style/SKILL.md, and H3-plain was called contaminated.
import { describe, expect, test } from 'bun:test';
import { gstackSkillShas, skillFileKind } from '../../scripts/review-proven-bugs/rig/skill-files.ts';
import { classifyListing } from '../../scripts/review-proven-bugs/rig/qm-session.ts';
import { audit as qmAudit, sessionCalls, type Evidence } from '../../scripts/review-proven-bugs/rig/qm-exposure.ts';
import { audit as ccAudit } from '../../scripts/review-proven-bugs/rig/session.ts';
import { armSpec } from '../../scripts/review-proven-bugs/rig/prompt.ts';

const RETH = '.agents/skills/reth-rust-style/SKILL.md';
const QM_REVIEW_SHA = '3da20730d15aefee8c2ec473685fcebe9e943b8b654ad7ad80f9f48fceedc1bb';
const OTHER_SHA = 'a'.repeat(64);
const shas = gstackSkillShas();
const opts = { workTrees: ['/root/workspace'], gstackShas: shas };

describe('skillFileKind', () => {
  test('the pinned reader map lists every gstack SKILL.md, the QM edition gstack-review among them', () => {
    expect(shas.size).toBe(71);
    expect(shas.has(QM_REVIEW_SHA)).toBe(true);
  });
  test("a repo's own skills are repo skills, inside the work tree or relative to it", () => {
    for (const p of ['/root/workspace/' + RETH, RETH, './skills/foo/SKILL.md', '/root/workspace/.claude/skills/x/SKILL.md']) expect(skillFileKind(p, OTHER_SHA, opts)).toBe('repo_skill');
  });
  test('gstack install roots and listed gstack hashes are gstack; any other SKILL.md is neither', () => {
    expect(skillFileKind('/opt/gstack/review/SKILL.md', OTHER_SHA, opts)).toBe('gstack');
    expect(skillFileKind('/root/.claude/skills/gstack/review/SKILL.md', null, opts)).toBe('gstack');
    expect(skillFileKind('/root/workspace/.agent-skills/a/gstack-review/SKILL.md', null, opts)).toBe('gstack');
    expect(skillFileKind('/usr/lib/node_modules/thing/SKILL.md', OTHER_SHA, opts)).toBe('other');
    expect(skillFileKind('/root/.claude/skills/other/SKILL.md', OTHER_SHA, opts)).toBe('other');
    expect(skillFileKind('/root/workspace/vendor/copied/SKILL.md', QM_REVIEW_SHA, opts)).toBe('gstack');
    expect(skillFileKind('/root/workspace/' + RETH, QM_REVIEW_SHA, opts)).toBe('gstack');
  });
});

describe('QM: the reth unit', () => {
  const listing = [OTHER_SHA + ' /root/workspace/' + RETH, OTHER_SHA + ' /usr/share/doc/tool/SKILL.md', '- /root/workspace/docs/gstack-notes'];
  test('the image listing puts the repo skill apart and calls nothing else gstack but a gstack-named path', () => {
    expect(classifyListing(listing, shas)).toEqual({ gstack: ['/root/workspace/docs/gstack-notes'], repo_skills: ['/root/workspace/' + RETH], other_skills: ['/usr/share/doc/tool/SKILL.md'] });
    expect(classifyListing([OTHER_SHA + ' /root/workspace/' + RETH], shas).gstack).toEqual([]);
    expect(classifyListing([QM_REVIEW_SHA + ' /root/workspace/' + RETH, '- /root/.claude/skills'], shas).gstack).toEqual(['/root/workspace/' + RETH, '/root/.claude/skills']);
  });
  test('a plain arm whose image holds and whose model reads the repo skill is clean, with the read recorded', () => {
    const c = classifyListing([OTHER_SHA + ' /root/workspace/' + RETH], shas);
    const ev: Evidence = { layer_paths: [], soul: 'You are QM.', first_system: 'You are QM.', image_gstack: c.gstack, agent_skills: [], image_repo_skills: c.repo_skills };
    const t = { entries: [
      { seq: 1, type: 'tool_call', payload: { callId: 'a', tool: 'files', wire: { argumentsJson: JSON.stringify({ action: 'read', path: '/root/workspace/' + RETH }) } } },
      { seq: 2, type: 'tool_result', payload: { callId: 'a', result: '# reth style' } },
      { seq: 3, type: 'tool_call', payload: { callId: 'b', tool: 'execute', wire: { argumentsJson: JSON.stringify({ command: 'cat ' + RETH }) } } },
      { seq: 4, type: 'tool_result', payload: { callId: 'b', result: '# reth style\n[exit 0]' } },
    ] };
    const a = qmAudit('plain', sessionCalls(t, []), ev, null);
    expect(a.verdict).toBe('clean');
    expect(a.gstack_reads).toBe(0);
    expect(a.repo_skill_reads).toEqual(['files read /root/workspace/' + RETH, 'execute read ' + RETH]);
    expect(a.preflight.image_repo_skill_files).toEqual(['/root/workspace/' + RETH]);
    expect(qmAudit('plain', sessionCalls(t, []), { ...ev, image_gstack: ['/opt/gstack/review/SKILL.md'] }, null).verdict).toBe('contaminated');
  });
});

test('Claude Code and Codex: a read of the repo skill is recorded and leaves the plain arm clean', () => {
  const inputs = [JSON.stringify({ name: 'Read', input: { file_path: '/workspace/' + RETH } }), JSON.stringify({ name: 'exec_command', input: { cmd: 'cat ' + RETH } })];
  const a = ccAudit(armSpec('H1-plain'), inputs, { gstack_absent: true });
  expect(a.verdict).toBe('clean');
  expect(a.repo_skill_reads).toEqual([RETH, '/workspace/' + RETH]);
  expect(ccAudit(armSpec('H1-plain'), [...inputs, 'cat ~/.claude/skills/gstack-review/SKILL.md'], { gstack_absent: true }).verdict).toBe('contaminated');
});
