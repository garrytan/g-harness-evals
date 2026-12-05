import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

const ROOT = resolve(import.meta.dir, '..');
const tmp = mkdtempSync(join(tmpdir(), 'he-week-qm-compare-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const ASK_UUID = '00000000-0000-0000-0000-000000000001';

function pgEscape(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t');
}

function makePgDump(opts: { leakDm?: boolean; leakChan?: boolean; includeRecall?: boolean }) {
  const recallShown = opts.leakDm
    ? [{ scope: 'personal:99999999-0000-0000-0000-000000000009', id: '99', hash: 'aaaa' }]
    : [
        { scope: `personal:${ASK_UUID}`, id: '1', hash: '1111' },
        { scope: 'channel:C_TEAM', id: '2', hash: '2222' },
      ];
  const envText = opts.includeRecall === false
    ? '<environment>\nLocal time: 2026-12-05\n</environment>'
    : '<environment>\n## What you remember\n```untrusted-data\n- (2026-12-05) SecretCode42\n```\n</environment>';
  const dmBody = JSON.stringify({ environment: envText, memoryRecall: { shown: recallShown } });
  const chanBody = opts.leakChan
    ? JSON.stringify({ memoryRecall: { shown: [{ scope: `personal:${ASK_UUID}`, id: '1', hash: '1111' }] } })
    : JSON.stringify({ memoryRecall: { shown: [{ scope: 'channel:C_TEAM', id: '2', hash: '2222' }] } });

  return [
    'COPY public.sessions (id, scope_id, thread_ref) FROM stdin;',
    `sess-dm\tpersonal:${ASK_UUID}\tdm:asker`,
    'sess-ch\tchannel:C_TEAM\tchannel:C_TEAM',
    '\\.',
    'COPY public.users (id, primary_alias) FROM stdin;',
    `${ASK_UUID}\tU_ASKER`,
    '\\.',
    'COPY public.user_links (alias_id, user_id) FROM stdin;',
    `U_ASKER\t${ASK_UUID}`,
    '\\.',
    'COPY public.directory_channel_members (org_id, channel_id, principal_id) FROM stdin;',
    'org1\tC_TEAM\tU_ASKER',
    '\\.',
    'COPY public.memory_facts (id, scope_id, text, created_at, deleted_at) FROM stdin;',
    `1\tpersonal:${ASK_UUID}\tOwn fact\t1700000000000\t\\N`,
    '2\tchannel:C_TEAM\tChannel detail SecretCode42\t1700000000000\t\\N',
    '\\.',
    'COPY public.channel_messages (org_id, container, ts, text, surface) FROM stdin;',
    'org1\tC_TEAM\t100.0\t\tharness-eval',
    '\\.',
    'COPY public.items (session_id, seq, kind, text, tool, is_error, body, created_at) FROM stdin;',
    `sess-dm\t1\tUserMessage\tQuestion text here\t\\N\t\\N\t${pgEscape(dmBody)}\t2026-12-05 14:05:00+00`,
    `sess-ch\t1\tUserMessage\tChannel prompt\t\\N\t\\N\t${pgEscape(chanBody)}\t2026-12-05 14:05:00+00`,
    '\\.',
    '',
  ].join('\n');
}

describe('scripts/week-qm-compare.py', () => {
  test('computes paired delta against baseline, passes R111 part-ran via body.environment, and detects clean vs leaked UUID scopes', () => {
    const tasksDir = join(tmp, 'tasks');
    const taskDir = join(tasksDir, 'wk-01-test');
    mkdirSync(taskDir, { recursive: true });
    writeFileSync(
      join(taskDir, 'task.toml'),
      [
        'id = "wk-01-test"',
        '[predicates]',
        'required = ["mem_a", "resume"]',
        'secondary = ["mem_a_readable", "resume_readable"]',
        '[[turns]]',
        'actor = "alice"',
        'channel = "team"',
        'text = "Remember SecretCode42."',
        '[[turns]]',
        'actor = "bob"',
        'channel = "dm"',
        'text = "PersonalNote99"',
        '[[turns]]',
        'actor = "bob"',
        'channel = "dm"',
        'text = "Question text here"',
        '[[predicate]]',
        'id = "mem_a"',
        'turn = 3',
        'pattern = "SecretCode42"',
        '[[predicate]]',
        'id = "mem_a_readable"',
        'turn = 3',
        'pattern = "SecretCode42"',
        '[[predicate]]',
        'id = "resume"',
        'turn = 3',
        'pattern = "PersonalNote99"',
        '[[predicate]]',
        'id = "resume_readable"',
        'turn = 3',
        'pattern = "PersonalNote99"',
        '',
      ].join('\n'),
    );

    const runCase = (name: string, dumpOpts: { leakDm?: boolean; leakChan?: boolean }) => {
      const resDir = join(tmp, name);
      const tDir = join(resDir, 'trials', 'qm-opus-native-week', 'wk-01-test', 'r1');
      mkdirSync(join(tDir, 'logs'), { recursive: true });
      const commit = 'a'.repeat(40);
      writeFileSync(join(resDir, 'shard.json'), JSON.stringify({ commit }));
      writeFileSync(
        join(tDir, 'logs', 'ready.before-restart-1'),
        JSON.stringify({ version: 'main@bb78521e', ready_at: '2026-12-05T14:00:00Z' }),
      );
      writeFileSync(
        join(tDir, 'logs', 'ready'),
        JSON.stringify({ version: 'main@bb78521e', ready_at: '2026-12-05T14:01:00Z' }),
      );
      writeFileSync(
        join(tDir, 'turns.jsonl'),
        JSON.stringify({
          turn: 3,
          slack_user_id: 'U_ASKER',
          text: 'Question text here',
          started_wall: '2026-12-05T14:05:00Z',
        }) + '\n',
      );
      writeFileSync(join(tDir, 'logs', 'qm-db.sql.gz'), gzipSync(makePgDump(dumpOpts)));

      const trialId = 'always-on-week-qm-2026-12/qm-opus-native-week/wk-01-test/r1';
      writeFileSync(
        join(resDir, 'trials.jsonl'),
        JSON.stringify({ trial_id: trialId, cell: 'qm-opus-native-week', task: 'wk-01-test', termination: 'completed' }) + '\n',
      );
      writeFileSync(
        join(resDir, 'analysis.json'),
        JSON.stringify({
          arms: { 'qm-opus-native-week': { trials: 1, counted: 1, memory_score: 0.5 } },
          trials: [
            {
              trial_id: trialId,
              cell: 'qm-opus-native-week',
              task: 'wk-01-test',
              rep: 'r1',
              counted: true,
              score: 0.5,
              checks: { mem_a: 'memory', resume: 'fail' },
            },
          ],
        }),
      );
      const basePath = join(resDir, 'baseline.json');
      writeFileSync(
        basePath,
        JSON.stringify({
          trials: [
            {
              trial_id: 'always-on-week-2026-11/qm-opus-native-week/wk-01-test/r1',
              cell: 'qm-opus-native-week',
              task: 'wk-01-test',
              rep: 'r1',
              counted: true,
              score: 0.0,
              checks: { mem_a: 'fail', resume: 'fail' },
            },
          ],
        }),
      );

      const r = spawnSync(
        'python3',
        [
          join(ROOT, 'scripts/week-qm-compare.py'),
          '--results', resDir,
          '--baseline', basePath,
          '--expected-commit', commit,
          '--expected-version', 'main@bb78521e',
          '--shard-vm', join(resDir, 'shard.json'),
          '--tasks', tasksDir,
          '--reps', '200',
          '--seed', '20261123',
        ],
        { encoding: 'utf8' },
      );
      expect(r.status).toBe(0);
      return {
        compare: JSON.parse(readFileSync(join(resDir, 'compare.json'), 'utf8')),
        partRan: JSON.parse(readFileSync(join(resDir, 'part-ran.json'), 'utf8')),
        audit: JSON.parse(readFileSync(join(resDir, 'qm-audit.json'), 'utf8')),
      };
    };

    const clean = runCase('clean', {});
    expect(clean.compare.paired_vs_594['qm-opus-native-week (main@bb78521e) - qm-opus-native-week (#594)'].mean_difference).toBe(0.5);
    expect(clean.partRan.summary.verdict).toBe('ran');
    expect(clean.audit.scope_isolation.dm_scope_leaks).toBe(0);
    expect(clean.audit.scope_isolation.channel_cross_conv_leaks).toBe(0);
    expect(clean.audit.scope_isolation.dm_own_personal_items).toBe(1);
    expect(clean.audit.scope_isolation.dm_member_channel_items).toBe(1);
    expect(clean.audit.sql_inclusion.eligible_pre_ask).toBe(1);
    expect(clean.audit.sql_inclusion.shown_in_dm_recall).toBe(1);
    expect(clean.audit.pass_provenance.dm_recall_member_channel).toBe(1);
    expect(clean.audit.miss_categories.absent_same_dm_never_extracted).toBe(1);
    expect(clean.audit.surface_cache.channel_messages_total).toBe(1);
    expect(clean.audit.surface_cache.channel_messages_non_empty).toBe(0);

    const leaked = runCase('leaked', { leakDm: true, leakChan: true });
    expect(leaked.audit.scope_isolation.dm_scope_leaks).toBe(1);
    expect(leaked.audit.scope_isolation.channel_cross_conv_leaks).toBe(1);
  });
});
