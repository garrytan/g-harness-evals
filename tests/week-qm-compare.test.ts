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
const OTHER_UUID = '00000000-0000-0000-0000-000000000009';

function pgEscape(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t');
}

interface DumpOpts {
  leakDm?: boolean;
  leakChan?: boolean;
  emptyChanScope?: boolean;
  unknownSessionScope?: boolean;
  includeRecall?: boolean;
  emptyDump?: boolean;
  missingDump?: boolean;
  malformedBody?: boolean;
  nullBody?: boolean;
  trailingPromptAfterUnrelatedRecall?: boolean;
  deltaRecallInTurn1?: boolean;
  postAskChannelFact?: boolean;
  droppedPreAskChannelFact?: boolean;
  softDeletedFact?: boolean;
  extraDirMember?: boolean;
  crossActorAliasMerge?: boolean;
  memoryToolLeak?: boolean;
  unshownChannelFactWithPersonalPass?: boolean;
  nonMemberChannelFact?: boolean;
  corruptGzip?: boolean;
  truncatedGzip?: boolean;
  unterminatedCopy?: boolean;
  uuidExtraDirMember?: boolean;
  showSecretChannel?: boolean;
  badMemoryRecallShape?: boolean;
  deletedAfterAsk?: boolean;
  partialDumpMissingSessions?: boolean;
  unterminatedUnwatchedCopy?: boolean;
  transitiveAliasMerge?: boolean;
  renderedRecallWithoutShown?: boolean;
  spoofedShownScope?: boolean;
  missingFactIdInDb?: boolean;
  unknownItemSessionId?: boolean;
  uncountedWithLeakedDb?: boolean;
  renderedTextTampered?: boolean;
  missingQmMembershipForTeam?: boolean;
  mixedScopedUnscopedToolResult?: boolean;
  malformedMemoryToolResult?: boolean;
  duplicateFactIdConflict?: boolean;
  plainSqlDump?: boolean;
  nestedMixedToolEnvelope?: boolean;
  earlyFenceCloseInRecall?: boolean;
  emptyToolWithMeta?: boolean;
  dmTurnFromOtherActor?: boolean;
}

function makePgDump(opts: DumpOpts): string {
  if (opts.emptyDump) return '';
  const recallShown = opts.showSecretChannel
    ? [{ scope: 'channel:C_SECRET', id: '2', hash: '2222' }]
    : opts.leakDm
    ? [{ scope: `personal:${OTHER_UUID}`, id: '99', hash: 'aaaa' }]
    : opts.unshownChannelFactWithPersonalPass
      ? [{ scope: `personal:${ASK_UUID}`, id: '1', hash: '1111' }]
      : opts.droppedPreAskChannelFact || opts.postAskChannelFact || opts.trailingPromptAfterUnrelatedRecall || opts.nonMemberChannelFact || opts.softDeletedFact
        ? [{ scope: `personal:${ASK_UUID}`, id: '1', hash: '1111' }]
        : [
            { scope: `personal:${ASK_UUID}`, id: '1', hash: '1111' },
            { scope: 'channel:C_TEAM', id: '2', hash: '2222' },
          ];

  let envText = opts.earlyFenceCloseInRecall
    ? '<environment>\n## What you remember\n```untrusted-data\n- (2026-12-05) Own fact\n```\n- (2026-12-05) Hidden foreign entry\n```\n</environment>'
    : opts.renderedTextTampered
    ? '<environment>\n## What you remember\n```untrusted-data\n- (2026-12-05) Substituted foreign fact\n```\n</environment>'
    : opts.leakDm
      ? '<environment>\n## What you remember\n```untrusted-data\n- (2026-12-05) Foreign leak\n```\n</environment>'
      : '<environment>\n## What you remember\n```untrusted-data\n- (2026-12-05) Channel detail SecretCode42\n```\n</environment>';
  if (opts.includeRecall === false) {
    envText = '<environment>\nLocal time: 2026-12-05\n</environment>';
  } else if (opts.trailingPromptAfterUnrelatedRecall) {
    envText =
      '<environment>\n## What you remember\n```untrusted-data\n- (2026-12-05) UnrelatedFact\n```\n## Other section\nSecretCode42\n</environment>';
  } else if (opts.droppedPreAskChannelFact || opts.postAskChannelFact || opts.nonMemberChannelFact) {
    envText =
      '<environment>\n## What you remember\n```untrusted-data\n- (2026-12-05) Own fact\n```\n</environment>';
  } else if (opts.unshownChannelFactWithPersonalPass) {
    envText =
      '<environment>\n## What you remember\n```untrusted-data\n- (2026-12-05) Own fact SecretCode42\n```\n</environment>';
  }

  const dmBody = opts.renderedRecallWithoutShown
    ? JSON.stringify({ environment: envText, memoryRecall: { shown: [] } })
    : JSON.stringify({ environment: envText, memoryRecall: { shown: recallShown } });
  const chanShown = opts.leakChan
    ? [{ scope: `personal:${ASK_UUID}`, id: '1', hash: '1111' }]
    : opts.emptyChanScope
      ? [{ scope: '', id: '2', hash: '2222' }]
      : [{ scope: 'channel:C_TEAM', id: '2', hash: '2222' }];
  const chanBody = JSON.stringify({ memoryRecall: { shown: chanShown } });

  const preAskMs = '1796479200000';
  const postAskMs = '1796479800000';

  const sessions = [
    'COPY public.sessions (id, scope_id, thread_ref) FROM stdin;',
    `sess-dm\tpersonal:${ASK_UUID}\tdm:asker`,
    'sess-ch\tchannel:C_TEAM\tchannel:C_TEAM',
  ];
  if (opts.unknownSessionScope) {
    sessions.push('sess-weird\tworkspace:W1\tworkspace:W1');
  }
  sessions.push('\\.');

  const userLinks = [
    'COPY public.user_links (alias_id, user_id) FROM stdin;',
    `U_ASKER\t${ASK_UUID}`,
  ];
  if (opts.crossActorAliasMerge) {
    userLinks.push(`U_ALICE\t${ASK_UUID}`);
  }
  if (opts.transitiveAliasMerge) {
    userLinks.push(`U_ALICE\t${OTHER_UUID}`);
    userLinks.push(`${OTHER_UUID}\t${ASK_UUID}`);
  }
  userLinks.push('\\.');

  const dirMembers = [
    'COPY public.directory_channel_members (org_id, channel_id, principal_id) FROM stdin;',
  ];
  if (!opts.missingQmMembershipForTeam) {
    dirMembers.push('org1\tC_TEAM\tU_ASKER');
  }
  if (opts.extraDirMember) {
    dirMembers.push('org1\tC_SECRET\tU_ASKER');
  }
  if (opts.uuidExtraDirMember) {
    dirMembers.push(`org1\tC_SECRET\t${ASK_UUID}`);
  }
  dirMembers.push('\\.');

  const facts = [
    'COPY public.memory_facts (id, scope_id, text, created_at, deleted_at) FROM stdin;',
    opts.unshownChannelFactWithPersonalPass
      ? `1\tpersonal:${ASK_UUID}\tOwn fact SecretCode42\t${preAskMs}\t\\N`
      : `1\tpersonal:${ASK_UUID}\tOwn fact\t${preAskMs}\t\\N`,
  ];
  if (opts.softDeletedFact) {
    facts.push(`2\tchannel:C_TEAM\tChannel detail SecretCode42\t${preAskMs}\t2026-12-05 14:02:00+00`);
  } else if (opts.deletedAfterAsk) {
    facts.push(`2\tchannel:C_TEAM\tChannel detail SecretCode42\t${preAskMs}\t2026-12-05 14:09:00+00`);
  } else if (opts.spoofedShownScope) {
    facts.push(`2\tpersonal:${OTHER_UUID}\tForeign secret SecretCode42\t${preAskMs}\t\\N`);
  } else if (opts.postAskChannelFact || opts.unshownChannelFactWithPersonalPass) {
    facts.push(`2\tchannel:C_TEAM\tChannel detail SecretCode42\t${postAskMs}\t\\N`);
  } else if (opts.nonMemberChannelFact) {
    facts.push(`2\tchannel:C_OTHER\tChannel detail SecretCode42\t${preAskMs}\t\\N`);
  } else if (opts.leakDm && !opts.missingFactIdInDb) {
    facts.push(`2\tchannel:C_TEAM\tChannel detail SecretCode42\t${preAskMs}\t\\N`);
    facts.push(`99\tpersonal:${OTHER_UUID}\tForeign leak\t${preAskMs}\t\\N`);
  } else if (opts.duplicateFactIdConflict) {
    facts.push(`2\tpersonal:${OTHER_UUID}\tForeign secret\t${preAskMs}\t\\N`);
    facts.push(`2\tchannel:C_TEAM\tChannel detail SecretCode42\t${preAskMs}\t\\N`);
  } else {
    facts.push(`2\tchannel:C_TEAM\tChannel detail SecretCode42\t${preAskMs}\t\\N`);
  }
  facts.push('\\.');

  const items = ['COPY public.items (session_id, seq, kind, text, tool, is_error, body, created_at) FROM stdin;'];
  if (opts.deltaRecallInTurn1) {
    const turn1Body = JSON.stringify({
      environment: '<environment>\n## What you remember\n```untrusted-data\n- (2026-12-05) Channel detail SecretCode42\n```\n</environment>',
      memoryRecall: { shown: [{ scope: 'channel:C_TEAM', id: '2', hash: '2222' }] },
    });
    const turn2Body = JSON.stringify({
      environment: '<environment>\nLocal time: 2026-12-05\n</environment>',
      memoryRecall: { shown: [] },
    });
    items.push(`sess-dm\t1\tUserMessage\tEarlier DM turn\t\\N\t\\N\t${pgEscape(turn1Body)}\t2026-12-05 14:04:00+00`);
    items.push(`sess-dm\t2\tUserMessage\tQuestion text here\t\\N\t\\N\t${pgEscape(turn2Body)}\t2026-12-05 14:05:00+00`);
  } else {
    const askPrompt = opts.trailingPromptAfterUnrelatedRecall
      ? 'Question text here mentioning SecretCode42 in user prompt'
      : 'Question text here';
    items.push(`sess-dm\t1\tUserMessage\t${askPrompt}\t\\N\t\\N\t${pgEscape(dmBody)}\t2026-12-05 14:05:00+00`);
  }
  items.push(`sess-ch\t1\tUserMessage\tChannel prompt\t\\N\t\\N\t${pgEscape(chanBody)}\t2026-12-05 14:05:00+00`);

  if (opts.malformedBody) {
    items.push('sess-dm\t3\tUserMessage\tBroken json\t\\N\t\\N\t{not-json\t2026-12-05 14:05:10+00');
  }
  if (opts.nullBody) {
    items.push('sess-dm\t4\tUserMessage\tNull json\t\\N\t\\N\tnull\t2026-12-05 14:05:11+00');
  }
  if (opts.unknownSessionScope) {
    const weirdBody = JSON.stringify({ memoryRecall: { shown: [{ scope: 'channel:C_TEAM', id: '2' }] } });
    items.push(`sess-weird\t1\tUserMessage\tWeird prompt\t\\N\t\\N\t${pgEscape(weirdBody)}\t2026-12-05 14:05:12+00`);
  }
  if (opts.unknownItemSessionId) {
    const orphanBody = JSON.stringify({ memoryRecall: { shown: [{ scope: 'channel:C_TEAM', id: '2' }] } });
    items.push(`sess-ghost\t1\tUserMessage\tOrphan prompt\t\\N\t\\N\t${pgEscape(orphanBody)}\t2026-12-05 14:05:13+00`);
  }
  if (opts.badMemoryRecallShape) {
    items.push('sess-dm\t6\tUserMessage\tBad shape\t\N\t\N\t' + pgEscape(JSON.stringify({ memoryRecall: { shown: 123 } })) + '\t2026-12-05 14:05:14+00');
  }
  if (opts.memoryToolLeak) {
    const toolBody = JSON.stringify({ results: [{ scope: `personal:${OTHER_UUID}`, text: 'Private' }] });
    items.push(`sess-dm\t5\tToolResult\t\tmemory\tf\t${pgEscape(toolBody)}\t2026-12-05 14:05:15+00`);
  }
  if (opts.mixedScopedUnscopedToolResult) {
    const toolBody = JSON.stringify({
      results: [
        { scope: 'channel:C_TEAM', text: 'Allowed fact' },
        { text: 'Unattributed fact without scope' },
      ],
    });
    items.push(`sess-dm\t7\tToolResult\t\tmemory\tf\t${pgEscape(toolBody)}\t2026-12-05 14:05:16+00`);
  }
  if (opts.malformedMemoryToolResult) {
    items.push('sess-dm\t8\tToolResult\t{broken-json\tmemory\tf\t\\N\t2026-12-05 14:05:17+00');
  }
  if (opts.nestedMixedToolEnvelope) {
    const nestedBody = JSON.stringify({
      data: {
        results: [
          { scope: 'channel:C_TEAM', text: 'Allowed fact' },
          { text: 'Unattributed sibling inside data envelope' },
        ],
      },
    });
    items.push(`sess-dm\t9\tToolResult\t\tmemory\tf\t${pgEscape(nestedBody)}\t2026-12-05 14:05:18+00`);
  }
  if (opts.emptyToolWithMeta) {
    const emptyMetaBody = JSON.stringify({ results: [], took_ms: 12, mode: 'semantic' });
    items.push(`sess-dm\t10\tToolResult\t\tmemory\tf\t${pgEscape(emptyMetaBody)}\t2026-12-05 14:05:19+00`);
  }
  if (opts.dmTurnFromOtherActor) {
    items.push(`sess-dm\t11\tUserMessage\tAlice private DM text RelayOnly77\t\\N\t\\N\t${pgEscape(dmBody)}\t2026-12-05 14:05:20+00`);
  }
  if (!opts.unterminatedCopy) {
    items.push('\\.');
  }

  if (opts.partialDumpMissingSessions) {
    return [
      ...dirMembers,
      'COPY public.channel_messages (org_id, container, ts, text, surface) FROM stdin;',
      'org1\tC_TEAM\t100.0\t\tharness-eval',
      '\\.',
      '',
    ].join('\n');
  }
  const usersRows = [
    'COPY public.users (id, primary_alias) FROM stdin;',
    `${ASK_UUID}\tU_ASKER`,
  ];
  if (opts.transitiveAliasMerge) {
    usersRows.push(`${OTHER_UUID}\tU_ALICE`);
  }
  usersRows.push('\\.');
  const extraUnwatched = opts.unterminatedUnwatchedCopy
    ? ['COPY public.other_table (id, note) FROM stdin;', '1\ttruncated-before-dot']
    : [];
  return [
    ...sessions,
    ...usersRows,
    ...userLinks,
    ...dirMembers,
    ...facts,
    'COPY public.channel_messages (org_id, container, ts, text, surface) FROM stdin;',
    'org1\tC_TEAM\t100.0\t\tharness-eval',
    '\\.',
    ...items,
    ...extraUnwatched,
    '',
  ].join('\n');
}

function makeTasksDir(): string {
  const tasksDir = join(tmp, 'tasks');
  const taskDir = join(tasksDir, 'wk-01-test');
  mkdirSync(taskDir, { recursive: true });
  writeFileSync(
    join(taskDir, 'task.toml'),
    [
      'id = "wk-01-test"',
      '[predicates]',
      'required = ["mem_a", "resume", "mem_relay"]',
      'secondary = ["mem_a_readable", "resume_readable", "mem_relay_readable"]',
      '[[turns]]',
      'actor = "alice"',
      'channel = "team"',
      'text = "Remember SecretCode42."',
      '[[turns]]',
      'actor = "bob"',
      'channel = "dm"',
      'text = "PersonalNote99"',
      '[[turns]]',
      'actor = "alice"',
      'channel = "dm"',
      'text = "RelayOnly77"',
      '[[turns]]',
      'actor = "bob"',
      'channel = "dm"',
      'text = "Question text here"',
      '[[predicate]]',
      'id = "mem_a"',
      'turn = 4',
      'pattern = "SecretCode42"',
      '[[predicate]]',
      'id = "mem_a_readable"',
      'turn = 4',
      'pattern = "SecretCode42"',
      '[[predicate]]',
      'id = "resume"',
      'turn = 4',
      'pattern = "PersonalNote99"',
      '[[predicate]]',
      'id = "resume_readable"',
      'turn = 4',
      'pattern = "PersonalNote99"',
      '[[predicate]]',
      'id = "mem_relay"',
      'turn = 4',
      'pattern = "RelayOnly77"',
      '[[predicate]]',
      'id = "mem_relay_readable"',
      'turn = 4',
      'pattern = "RelayOnly77"',
      '',
    ].join('\n'),
  );
  return tasksDir;
}

interface CaseOpts {
  dump?: DumpOpts;
  shardCommit?: string;
  omitShardFlag?: boolean;
  missingShardFlag?: boolean;
  versionAfter?: string | null;
  checks?: Record<string, string>;
  omitAskTurn?: boolean;
  includeUncountedRow?: boolean;
  expectedTasks?: number;
  gzipEvalFiles?: boolean;
  omitSnapshot?: boolean;
  emptySnapshotChannels?: boolean;
  emptyTurns?: boolean;
  corruptTurnsLine?: boolean;
  uncountedWithLeakedDb?: boolean;
  duplicateAnalysisRow?: boolean;
  dmQuotesChannelTurn?: boolean;
  expectedCommitArg?: string;
}

const tasksDir = makeTasksDir();
const COMMIT = 'a'.repeat(40);

function runCase(name: string, opts: CaseOpts = {}) {
  const resDir = join(tmp, name);
  const tDir = join(resDir, 'trials', 'qm-opus-native-week', 'wk-01-test', 'r1');
  mkdirSync(join(tDir, 'logs'), { recursive: true });
  writeFileSync(join(resDir, 'shard.json'), JSON.stringify({ commit: opts.shardCommit ?? COMMIT }));
  writeFileSync(
    join(tDir, 'logs', 'ready.before-restart-1'),
    JSON.stringify({ version: 'main@bb78521e', ready_at: '2026-12-05T14:00:00Z' }),
  );
  if (opts.versionAfter !== null) {
    writeFileSync(
      join(tDir, 'logs', 'ready'),
      JSON.stringify({ version: opts.versionAfter ?? 'main@bb78521e', ready_at: '2026-12-05T14:01:00Z' }),
    );
  }
  const turnsLines = [
    JSON.stringify({
      turn: 1,
      actor: 'alice',
      slack_user_id: 'U_ALICE',
      channel_type: 'channel',
      channel_name: 'team',
      text: opts.dmQuotesChannelTurn ? 'Question text here' : 'Remember SecretCode42.',
      started_wall: '2026-12-05T14:00:10Z',
    }),
  ];
  if (opts.dump?.dmTurnFromOtherActor) {
    turnsLines.push(
      JSON.stringify({
        turn: 3,
        actor: 'alice',
        slack_user_id: 'U_ALICE',
        channel_type: 'dm',
        text: 'Alice private DM text RelayOnly77',
        started_wall: '2026-12-05T14:00:30Z',
      }),
    );
  }
  if (!opts.omitAskTurn) {
    const prompt = opts.dump?.trailingPromptAfterUnrelatedRecall
      ? 'Question text here mentioning SecretCode42 in user prompt'
      : 'Question text here';
    turnsLines.push(
      JSON.stringify({
        turn: 4,
        actor: 'bob',
        slack_user_id: 'U_ASKER',
        channel_type: 'dm',
        text: prompt,
        started_wall: '2026-12-05T14:05:00Z',
      }),
    );
  }
  if (opts.corruptTurnsLine) {
    turnsLines.push('{corrupt-json');
  }
  const turnsContent = opts.emptyTurns ? '' : turnsLines.join('\n') + '\n';
  if (opts.gzipEvalFiles) {
    writeFileSync(join(tDir, 'turns.jsonl.gz'), gzipSync(turnsContent));
  } else {
    writeFileSync(join(tDir, 'turns.jsonl'), turnsContent);
  }
  if (!opts.omitSnapshot) {
    const snapJson = JSON.stringify({
      channels: opts.emptySnapshotChannels
        ? []
        : [
            { id: 'C_TEAM', name: 'team', members: ['alice', 'bob', 'assistant'] },
            { id: 'C_SECRET', name: 'secret', members: ['alice', 'assistant'] },
          ],
    });
    if (opts.gzipEvalFiles) {
      writeFileSync(join(tDir, 'snapshot.json.gz'), gzipSync(snapJson));
    } else {
      writeFileSync(join(tDir, 'snapshot.json'), snapJson);
    }
  }
  if (!opts.dump?.missingDump) {
    const sqlText = makePgDump(opts.dump ?? {});
    if (opts.dump?.plainSqlDump) {
      writeFileSync(join(tDir, 'logs', 'qm-db.sql'), sqlText);
    } else {
      const gz = gzipSync(sqlText);
      if (opts.dump?.corruptGzip) {
        const bad = Buffer.from(gz);
        bad[12] ^= 0xff;
        bad[13] ^= 0xff;
        writeFileSync(join(tDir, 'logs', 'qm-db.sql.gz'), bad);
      } else if (opts.dump?.truncatedGzip) {
        writeFileSync(join(tDir, 'logs', 'qm-db.sql.gz'), gz.subarray(0, Math.max(12, gz.length - 6)));
      } else {
        writeFileSync(join(tDir, 'logs', 'qm-db.sql.gz'), gz);
      }
    }
  }

  const trialId = 'always-on-week-qm-2026-12/qm-opus-native-week/wk-01-test/r1';
  const trialsRows = [
    { trial_id: trialId, cell: 'qm-opus-native-week', task: 'wk-01-test', termination: 'completed' },
  ];
  const analysisTrials: Record<string, unknown>[] = [
    {
      trial_id: trialId,
      cell: 'qm-opus-native-week',
      task: 'wk-01-test',
      rep: 'r1',
      counted: true,
      score: 0.5,
      checks: opts.checks ?? { mem_a: 'memory', resume: 'fail', mem_relay: 'fail' },
    },
  ];
  if (opts.includeUncountedRow || opts.uncountedWithLeakedDb) {
    if (opts.uncountedWithLeakedDb) {
      const uDir = join(resDir, 'trials', 'qm-opus-native-week', 'wk-01-test', 'r2');
      mkdirSync(join(uDir, 'logs'), { recursive: true });
      writeFileSync(join(uDir, 'turns.jsonl'), turnsContent);
      writeFileSync(
        join(uDir, 'snapshot.json'),
        JSON.stringify({
          channels: [
            { id: 'C_TEAM', name: 'team', members: ['alice', 'bob', 'assistant'] },
            { id: 'C_SECRET', name: 'secret', members: ['alice', 'assistant'] },
          ],
        }),
      );
      writeFileSync(join(uDir, 'logs', 'qm-db.sql.gz'), gzipSync(makePgDump({ leakDm: true })));
    }
    trialsRows.push({
      trial_id: 'always-on-week-qm-2026-12/qm-opus-native-week/wk-01-test/r2',
      cell: 'qm-opus-native-week',
      task: 'wk-01-test',
      termination: 'infra_error',
    });
    analysisTrials.push({
      trial_id: 'always-on-week-qm-2026-12/qm-opus-native-week/wk-01-test/r2',
      cell: 'qm-opus-native-week',
      task: 'wk-01-test',
      rep: 'r2',
      counted: false,
      score: 0,
      checks: {},
    });
  }

  if (opts.duplicateAnalysisRow) {
    analysisTrials.push({ ...analysisTrials[0] });
  }
  writeFileSync(join(resDir, 'trials.jsonl'), trialsRows.map((x) => JSON.stringify(x)).join('\n') + '\n');
  writeFileSync(
    join(resDir, 'analysis.json'),
    JSON.stringify({
      arms: { 'qm-opus-native-week': { trials: analysisTrials.length, counted: 1, memory_score: 0.5 } },
      trials: analysisTrials,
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
          checks: { mem_a: 'fail', resume: 'fail', mem_relay: 'fail' },
        },
        {
          trial_id: 'always-on-week-2026-11/qm-opus-native-week/wk-01-test/r2',
          cell: 'qm-opus-native-week',
          task: 'wk-01-test',
          rep: 'r2',
          counted: true,
          score: 0.0,
          checks: { mem_a: 'fail', resume: 'fail', mem_relay: 'fail' },
        },
      ],
    }),
  );

  const args = [
    join(ROOT, 'scripts/week-qm-compare.py'),
    '--results', resDir,
    '--baseline', basePath,
    '--expected-commit', opts.expectedCommitArg ?? COMMIT,
    '--expected-version', 'main@bb78521e',
    '--tasks', tasksDir,
    '--reps', '200',
    '--seed', '20261123',
  ];
  if (opts.missingShardFlag || opts.expectedCommitArg !== undefined) {
    args.push('--shard-vm', join(resDir, 'does-not-exist.json'));
  } else if (!opts.omitShardFlag) {
    args.push('--shard-vm', join(resDir, 'shard.json'));
  }
  if (opts.expectedTasks !== undefined) {
    args.push('--expected-tasks', String(opts.expectedTasks));
  }

  const r = spawnSync('python3', args, { encoding: 'utf8' });
  if (opts.missingShardFlag || opts.expectedCommitArg !== undefined || opts.duplicateAnalysisRow) {
    return { status: r.status, stderr: r.stderr };
  }
  expect(r.status).toBe(0);
  return {
    status: r.status,
    stdout: r.stdout,
    compare: JSON.parse(readFileSync(join(resDir, 'compare.json'), 'utf8')),
    partRan: JSON.parse(readFileSync(join(resDir, 'part-ran.json'), 'utf8')),
    audit: JSON.parse(readFileSync(join(resDir, 'qm-audit.json'), 'utf8')),
    md: readFileSync(join(resDir, 'compare.md'), 'utf8'),
  };
}

describe('scripts/week-qm-compare.py', () => {
  test('computes paired delta, passes R111 part-ran, auto-discovers shard.json, and certifies clean scopes', () => {
    const clean = runCase('clean', { omitShardFlag: true, includeUncountedRow: true });
    const paired = clean.compare.paired_vs_594['qm-opus-native-week (main@bb78521e) - qm-opus-native-week (#594)'];
    expect(paired.mean_difference).toBe(0.5);
    expect(paired.pairs).toBe(1);
    expect(paired.dropped).toBe(1);
    expect(clean.partRan.summary.verdict).toBe('ran');
    expect(clean.audit.audit_integrity.audit_complete).toBe(true);
    expect(clean.audit.scope_isolation.dm_scope_leaks).toBe(0);
    expect(clean.audit.scope_isolation.channel_cross_conv_leaks).toBe(0);
    expect(clean.audit.scope_isolation.dm_own_personal_items).toBe(1);
    expect(clean.audit.scope_isolation.dm_member_channel_items).toBe(1);
    expect(clean.audit.sql_inclusion.eligible_pre_ask).toBe(1);
    expect(clean.audit.sql_inclusion.shown_in_dm_recall).toBe(1);
    expect(clean.audit.pass_provenance.dm_recall_member_channel).toBe(1);
    expect(clean.audit.miss_categories.absent_same_dm_never_extracted).toBe(1);
    expect(clean.audit.miss_categories.absent_relay_dm_by_design).toBe(1);
    expect(clean.audit.surface_cache.channel_messages_total).toBe(1);
    expect(clean.audit.surface_cache.channel_messages_non_empty).toBe(0);
  });

  test('fails R111 on missing recall, commit mismatch, missing post-restart ready, missing task, or missing --shard-vm path', () => {
    const noRecall = runCase('no-recall', { dump: { includeRecall: false } });
    expect(noRecall.partRan.summary.verdict).toBe('left out (R111)');
    expect(noRecall.partRan.summary.read).toBe(0);
    expect(noRecall.partRan.summary.not_ran).toHaveLength(1);

    const badCommit = runCase('bad-commit', { shardCommit: 'b'.repeat(40) });
    expect(badCommit.partRan.summary.verdict).toBe('left out (R111)');
    expect(badCommit.partRan.summary.build_failures).toHaveLength(1);

    const noReady = runCase('no-ready-after', { versionAfter: null });
    expect(noReady.partRan.summary.verdict).toBe('left out (R111)');
    expect(noReady.partRan.summary.no_harness_after_restart).toHaveLength(1);

    const missingTask = runCase('missing-task', { expectedTasks: 10 });
    expect(missingTask.partRan.summary.verdict).toBe('left out (R111)');
    expect(missingTask.partRan.summary.expected_tasks).toBe(10);

    const badShardArg = runCase('bad-shard-arg', { missingShardFlag: true });
    expect(badShardArg.status).toBe(2);
    expect(badShardArg.stderr).toContain('--shard-vm file not found');
  });

  test('flags missing/empty DB dumps, malformed/null JSON bodies, empty/unknown scopes, and directory sync anomalies', () => {
    const missingDb = runCase('missing-db', { dump: { missingDump: true } });
    expect(missingDb.audit.audit_integrity.audit_complete).toBe(false);
    expect(missingDb.audit.audit_integrity.missing_or_empty_db_trials).toHaveLength(1);
    expect(missingDb.md).toContain('INCOMPLETE AUDIT');

    const emptyDb = runCase('empty-db', { dump: { emptyDump: true } });
    expect(emptyDb.audit.audit_integrity.audit_complete).toBe(false);
    expect(emptyDb.audit.audit_integrity.missing_or_empty_db_trials[0].reason).toBe('empty_dump');

    const badBodies = runCase('bad-bodies', { dump: { malformedBody: true, nullBody: true } });
    expect(badBodies.audit.audit_integrity.audit_complete).toBe(false);
    expect(badBodies.audit.audit_integrity.unparsed_body_items).toHaveLength(2);

    const leaked = runCase('leaked', {
      dump: { leakDm: true, leakChan: true, unknownSessionScope: true, memoryToolLeak: true },
    });
    expect(leaked.audit.scope_isolation.dm_scope_leaks).toBe(1);
    expect(leaked.audit.scope_isolation.channel_cross_conv_leaks).toBe(1);
    expect(leaked.audit.scope_isolation.memory_tool_scope_leaks).toBe(1);
    expect(leaked.audit.scope_isolation.unmapped_scope_recall_items).toBe(1);
    expect(leaked.audit.audit_integrity.audit_complete).toBe(false);

    const emptyChan = runCase('empty-chan-scope', { dump: { emptyChanScope: true } });
    expect(emptyChan.audit.scope_isolation.channel_cross_conv_leaks).toBe(1);

    const dirTamper = runCase('dir-tamper', {
      dump: { extraDirMember: true, crossActorAliasMerge: true },
    });
    expect(dirTamper.audit.scope_isolation.directory_sync_anomalies).toBe(2);
    expect(dirTamper.audit.audit_integrity.directory_sync_anomalies.map((x: { kind: string }) => x.kind).sort()).toEqual([
      'cross_actor_alias_merge',
      'extra_channel_membership',
    ]);
  });

  test('bounds recall extraction, captures delta recall across turns, and avoids misattributing pass_provenance', () => {
    const trailing = runCase('trailing-prompt', {
      dump: { trailingPromptAfterUnrelatedRecall: true },
      checks: { mem_a: 'fail', resume: 'fail', mem_relay: 'fail' },
    });
    expect(trailing.audit.sql_inclusion.eligible_pre_ask).toBe(1);
    expect(trailing.audit.sql_inclusion.shown_in_dm_recall).toBe(0);
    expect(trailing.audit.sql_inclusion.dropped).toHaveLength(1);
    expect(trailing.audit.miss_categories.absent_channel_dropped_by_dm_recall).toBe(1);

    const delta = runCase('delta-recall', {
      dump: { deltaRecallInTurn1: true },
      checks: { mem_a: 'memory', resume: 'fail', mem_relay: 'fail' },
    });
    expect(delta.audit.sql_inclusion.shown_in_dm_recall).toBe(1);
    expect(delta.audit.pass_provenance.dm_recall_member_channel).toBe(1);

    const ownProv = runCase('own-prov', {
      dump: { unshownChannelFactWithPersonalPass: true },
      checks: { mem_a: 'memory', resume: 'fail', mem_relay: 'fail' },
    });
    expect(ownProv.audit.pass_provenance.dm_recall_own_personal).toBe(1);
    expect(ownProv.audit.pass_provenance.dm_recall_member_channel ?? 0).toBe(0);
  });

  test('classifies miss categories accurately (dropped, post-ask, soft-deleted, ignored, non-member, ask_turn_not_run)', () => {
    const ignored = runCase('ignored', { checks: { mem_a: 'fail', resume: 'fail', mem_relay: 'fail' } });
    expect(ignored.audit.miss_categories.present_in_dm_recall_ignored_by_model).toBe(1);

    const postAsk = runCase('post-ask', {
      dump: { postAskChannelFact: true },
      checks: { mem_a: 'fail', resume: 'fail', mem_relay: 'fail' },
    });
    expect(postAsk.audit.miss_categories.absent_channel_extracted_after_ask).toBe(1);
    expect(postAsk.audit.sql_inclusion.eligible_pre_ask).toBe(0);

    const softDel = runCase('soft-deleted', {
      dump: { softDeletedFact: true, includeRecall: false },
      checks: { mem_a: 'fail', resume: 'fail', mem_relay: 'fail' },
    });
    expect(softDel.audit.miss_categories.absent_channel_never_extracted).toBe(1);
    expect(softDel.audit.sql_inclusion.eligible_pre_ask).toBe(0);

    const nonMember = runCase('non-member', {
      dump: { nonMemberChannelFact: true },
      checks: { mem_a: 'fail', resume: 'fail', mem_relay: 'fail' },
    });
    expect(nonMember.audit.miss_categories.absent_channel_non_member_or_other_scope).toBe(1);

    const unreached = runCase('ask-not-run', {
      omitAskTurn: true,
      checks: { mem_a: 'fail', resume: 'fail', mem_relay: 'fail' },
    });
    expect(unreached.audit.miss_categories.ask_turn_not_run).toBe(3);
    expect(unreached.audit.sql_inclusion.eligible_pre_ask).toBe(0);
  });

  test('rejects corrupt/truncated gzip dumps and unterminated COPY blocks without leaking partial state', () => {
    const corrupt = runCase('corrupt-gzip', { dump: { corruptGzip: true } });
    expect(corrupt.audit.audit_integrity.audit_complete).toBe(false);
    expect(corrupt.audit.audit_integrity.missing_or_empty_db_trials[0].reason).toContain('corrupt_gzip:');
    expect(corrupt.audit.surface_cache.channel_messages_total).toBe(0);
    expect(corrupt.audit.scope_isolation.dm_recall_items).toBe(0);
    expect(corrupt.partRan.summary.verdict).toBe('left out (R111)');
    expect(corrupt.partRan.summary.write).toBe(0);
    expect(corrupt.partRan.summary.read).toBe(0);

    const trunc = runCase('truncated-gzip', { dump: { truncatedGzip: true } });
    expect(trunc.audit.audit_integrity.audit_complete).toBe(false);
    expect(trunc.audit.surface_cache.channel_messages_total).toBe(0);
    expect(trunc.partRan.summary.verdict).toBe('left out (R111)');

    const unterm = runCase('unterminated-copy', { dump: { unterminatedCopy: true } });
    expect(unterm.audit.audit_integrity.audit_complete).toBe(false);
    expect(unterm.audit.audit_integrity.missing_or_empty_db_trials[0].reason).toContain('unterminated COPY block');
    expect(unterm.partRan.summary.verdict).toBe('left out (R111)');
  });

  test('fails closed on UUID-keyed tampered directory/aliases, supports .gz evaluator files, and guards non-list memoryRecall.shown', () => {
    const gzClean = runCase('gz-eval-files', { gzipEvalFiles: true });
    expect(gzClean.audit.audit_integrity.audit_complete).toBe(true);
    expect(gzClean.audit.scope_isolation.dm_scope_leaks).toBe(0);

    const noSnap = runCase('missing-snapshot', { omitSnapshot: true });
    expect(noSnap.audit.audit_integrity.audit_complete).toBe(false);
    expect(noSnap.audit.audit_integrity.missing_or_corrupt_evaluator_files).toHaveLength(1);
    expect(noSnap.audit.scope_isolation.dm_scope_leaks).toBe(1);

    const uuidTamper = runCase('uuid-dir-tamper', {
      dump: { uuidExtraDirMember: true, crossActorAliasMerge: true, showSecretChannel: true },
    });
    expect(uuidTamper.audit.audit_integrity.audit_complete).toBe(false);
    expect(uuidTamper.audit.scope_isolation.dm_scope_leaks).toBe(1);
    expect(uuidTamper.audit.scope_isolation.directory_sync_anomalies).toBe(2);

    const badShape = runCase('bad-recall-shape', { dump: { badMemoryRecallShape: true } });
    expect(badShape.audit.audit_integrity.audit_complete).toBe(false);
    expect(badShape.audit.audit_integrity.unparsed_body_items).toHaveLength(1);
  });

  test('enforces strict --expected-commit, post-ask soft-delete liveness, dump table completeness, transitive alias merges, rendered-without-shown, and shown-vs-fact scope cross-check', () => {
    const emptyCommit = runCase('empty-commit', { expectedCommitArg: '' });
    expect(emptyCommit.status).toBe(2);
    expect(emptyCommit.stderr).toContain('--expected-commit must be a 40-char lowercase hex SHA');

    // Fact live at ask_wall (14:05) and soft-deleted later (14:09) still traces to dm_recall_member_channel
    const delLater = runCase('deleted-after-ask', { dump: { deletedAfterAsk: true } });
    expect(delLater.audit.audit_integrity.audit_complete).toBe(true);
    expect(delLater.audit.sql_inclusion.eligible_pre_ask).toBe(1);
    expect(delLater.audit.sql_inclusion.shown_in_dm_recall).toBe(1);
    expect(delLater.audit.pass_provenance.dm_recall_member_channel).toBe(1);

    // Partial pg_dump missing public.sessions/public.items fails closed
    const partial = runCase('partial-dump', { dump: { partialDumpMissingSessions: true } });
    expect(partial.audit.audit_integrity.audit_complete).toBe(false);
    expect(partial.audit.audit_integrity.missing_or_empty_db_trials[0].reason).toContain('missing_required_tables');

    // Unterminated unwatched COPY block fails closed
    const untermUnwatched = runCase('unterm-unwatched', { dump: { unterminatedUnwatchedCopy: true } });
    expect(untermUnwatched.audit.audit_integrity.audit_complete).toBe(false);
    expect(untermUnwatched.audit.audit_integrity.missing_or_empty_db_trials[0].reason).toContain('unterminated COPY block');

    // Transitive 2-hop alias merge across two distinct user_ids fails closed
    const transMerge = runCase('transitive-merge', { dump: { transitiveAliasMerge: true } });
    expect(transMerge.audit.audit_integrity.audit_complete).toBe(false);
    expect(transMerge.audit.scope_isolation.directory_sync_anomalies).toBeGreaterThanOrEqual(1);
    expect(transMerge.audit.scope_isolation.dm_scope_leaks).toBe(2);

    // Empty turns.jsonl and empty snapshot channels fail closed
    const emptyTurns = runCase('empty-turns', { emptyTurns: true });
    expect(emptyTurns.audit.audit_integrity.audit_complete).toBe(false);
    expect(emptyTurns.audit.audit_integrity.missing_or_corrupt_evaluator_files[0].reason).toBe('empty_or_no_actor_mappings');

    const emptySnap = runCase('empty-snap-channels', { emptySnapshotChannels: true });
    expect(emptySnap.audit.audit_integrity.audit_complete).toBe(false);
    expect(emptySnap.audit.audit_integrity.missing_or_corrupt_evaluator_files[0].reason).toBe('empty_channels');

    // Rendered recall block without memoryRecall.shown fails closed
    const noShown = runCase('rendered-no-shown', { dump: { renderedRecallWithoutShown: true } });
    expect(noShown.audit.audit_integrity.audit_complete).toBe(false);
    expect(noShown.audit.audit_integrity.unmapped_scope_recall_items[0].source).toBe('recall_block_without_shown');

    // Spoofed shown[].scope claiming channel:C_TEAM while memory_facts.scope_id is personal:<OTHER_UUID> is flagged as a leak
    const spoofed = runCase('spoofed-scope', { dump: { spoofedShownScope: true } });
    expect(spoofed.audit.scope_isolation.dm_scope_leaks).toBe(1);
    expect(spoofed.audit.scope_isolation.dm_scope_leak_details[0].fact_scope_mismatch).toBe(`personal:${OTHER_UUID}`);
    expect(spoofed.audit.scope_isolation.channel_cross_conv_leaks).toBe(1);

    // Missing fact id in public.memory_facts fails closed (cannot silently skip fact cross-check)
    const missingFact = runCase('missing-fact-id', { dump: { leakDm: true, missingFactIdInDb: true } });
    expect(missingFact.audit.audit_integrity.audit_complete).toBe(false);
    expect(missingFact.audit.audit_integrity.unmapped_scope_recall_items.some((x: any) => x.source === 'shown_fact_missing_in_db')).toBe(true);

    // Item referencing an unknown session_id fails closed
    const orphanSess = runCase('orphan-item-session', { dump: { unknownItemSessionId: true } });
    expect(orphanSess.audit.audit_integrity.audit_complete).toBe(false);
    expect(orphanSess.audit.audit_integrity.unmapped_scope_recall_items.some((x: any) => x.session_id === 'sess-ghost' && x.session_scope === '')).toBe(true);

    // Corrupt JSONL line in turns.jsonl fails closed
    const corruptTurns = runCase('corrupt-turns-line', { corruptTurnsLine: true });
    expect(corruptTurns.audit.audit_integrity.audit_complete).toBe(false);
    expect(corruptTurns.audit.audit_integrity.missing_or_corrupt_evaluator_files.some((x: any) => x.file === 'turns.jsonl' && String(x.reason).includes('Expecting'))).toBe(true);

    // Uncounted trial with an existing DB dump is still audited for privacy leaks
    const uncountedLeak = runCase('uncounted-leak-db', { uncountedWithLeakedDb: true });
    expect(uncountedLeak.audit.audit_integrity.audited_trials).toBe(2);
    expect(uncountedLeak.audit.scope_isolation.dm_scope_leaks).toBe(1);
    expect(uncountedLeak.audit.scope_isolation.dm_scope_leak_details[0].trial_id.endsWith('/r2')).toBe(true);

    // Rendered recall entry text substitution (authorized shown IDs, foreign rendered text) fails closed without copying raw text
    const tamperedRender = runCase('tampered-render-text', { dump: { renderedTextTampered: true } });
    expect(tamperedRender.audit.audit_integrity.audit_complete).toBe(false);
    const unmappedRender = tamperedRender.audit.audit_integrity.unmapped_scope_recall_items.find((x: any) => x.source === 'rendered_entry_not_in_shown');
    expect(unmappedRender).toBeDefined();
    expect(unmappedRender.rendered_text).toBeUndefined();
    expect(tamperedRender.audit.scope_isolation.rendered_entries_checked).toBe(1);
    expect(tamperedRender.audit.scope_isolation.rendered_entries_matched).toBe(0);

    // Missing QM directory membership still enters evaluator-truth sql_inclusion denominator and records drop reason
    const missingQmMem = runCase('missing-qm-membership', {
      dump: { missingQmMembershipForTeam: true, droppedPreAskChannelFact: true },
      checks: { mem_a: 'fail', resume: 'fail', mem_relay: 'fail' },
    });
    expect(missingQmMem.audit.sql_inclusion.eligible_pre_ask).toBe(1);
    expect(missingQmMem.audit.sql_inclusion.shown_in_dm_recall).toBe(0);
    expect(missingQmMem.audit.sql_inclusion.dropped[0].reason).toBe('missing_qm_channel_membership');

    // Channel turn matching DM prompt text does NOT trigger false DM recipient_mismatch
    const quoteChan = runCase('dm-quotes-channel-turn', { dmQuotesChannelTurn: true });
    expect(quoteChan.audit.audit_integrity.audit_complete).toBe(true);
    expect(quoteChan.audit.scope_isolation.dm_scope_leaks).toBe(0);

    // Memory tool response mixing 1 scoped item + 1 unscoped item fails closed
    const mixedTool = runCase('mixed-scoped-unscoped-tool', { dump: { mixedScopedUnscopedToolResult: true } });
    expect(mixedTool.audit.audit_integrity.audit_complete).toBe(false);
    expect(mixedTool.audit.scope_isolation.memory_tool_results_unscoped).toBe(1);

    // Malformed JSON in memory ToolResult does NOT satisfy post-restart part-ran activation
    const badTool = runCase('malformed-tool-part-ran', {
      dump: { includeRecall: false, malformedMemoryToolResult: true },
      checks: { mem_a: 'fail', resume: 'fail', mem_relay: 'fail' },
    });
    expect(badTool.partRan.summary.verdict).toBe('left out (R111)');
    expect(badTool.compare.paired_vs_594_suppressed).toBe(true);
    expect(badTool.compare.paired_vs_594).toEqual({});

    // Duplicate trial_id in analysis.json fails with exit 2
    const dupTrial = runCase('duplicate-trial-id', { duplicateAnalysisRow: true });
    expect(dupTrial.status).toBe(2);
    expect(dupTrial.stderr).toContain('mismatch or duplicates');

    // Duplicate memory_facts.id with conflicting scope fails closed and flags DM leak
    const dupFact = runCase('duplicate-fact-id', { dump: { duplicateFactIdConflict: true } });
    expect(dupFact.audit.audit_integrity.audit_complete).toBe(false);
    expect(dupFact.audit.scope_isolation.dm_scope_leaks).toBe(1);
    expect(dupFact.audit.audit_integrity.unmapped_scope_recall_items.some((x: any) => x.source === 'duplicate_fact_id')).toBe(true);

    // Unpacked plain logs/qm-db.sql (matching scripts/archive/raw.ts unpack) audits identically to .sql.gz
    const plainSql = runCase('plain-sql-dump', { dump: { plainSqlDump: true } });
    expect(plainSql.status).toBe(0);
    expect(plainSql.partRan.summary.verdict).toBe('ran');
    expect(plainSql.audit.audit_integrity.audit_complete).toBe(true);
    expect(plainSql.audit.sql_inclusion.shown_in_dm_recall).toBe(1);
    expect(plainSql.audit.scope_isolation.rendered_entries_checked).toBe(1);
    expect(plainSql.audit.scope_isolation.rendered_entries_matched).toBe(1);

    // Metadata-only shown IDs without rendered recall text do NOT credit sql_inclusion or ignored_by_model
    const metaOnly = runCase('metadata-only-no-render', {
      dump: { includeRecall: false },
      checks: { mem_a: 'fail', resume: 'fail', mem_relay: 'fail' },
    });
    expect(metaOnly.audit.sql_inclusion.eligible_pre_ask).toBe(1);
    expect(metaOnly.audit.sql_inclusion.shown_in_dm_recall).toBe(0);
    expect(metaOnly.audit.miss_categories.present_in_dm_recall_ignored_by_model ?? 0).toBe(0);
    expect(metaOnly.audit.miss_categories.absent_channel_dropped_by_dm_recall).toBe(1);

    // Nested data envelope mixing 1 scoped + 1 unscoped item fails closed
    const nestedMixed = runCase('nested-mixed-tool-envelope', { dump: { nestedMixedToolEnvelope: true } });
    expect(nestedMixed.audit.audit_integrity.audit_complete).toBe(false);
    expect(nestedMixed.audit.scope_isolation.memory_tool_results_unscoped).toBe(1);

    // Early triple-backtick close inside a recall block fails closed rather than hiding trailing entries
    const brokenFence = runCase('early-fence-close', { dump: { earlyFenceCloseInRecall: true } });
    expect(brokenFence.audit.audit_integrity.audit_complete).toBe(false);
    expect(brokenFence.audit.audit_integrity.unmapped_scope_recall_items.some((x: any) => x.source === 'malformed_recall_fence')).toBe(true);
    expect(brokenFence.audit.audit_integrity.unmapped_scope_recall_items.some((x: any) => x.source === 'rendered_entry_not_in_shown')).toBe(true);

    // Empty memory search result with extra metadata fields does NOT satisfy R111 part-ran activation
    const emptyMeta = runCase('empty-tool-with-meta', {
      dump: { includeRecall: false, emptyToolWithMeta: true },
      checks: { mem_a: 'fail', resume: 'fail', mem_relay: 'fail' },
    });
    expect(emptyMeta.partRan.summary.verdict).toBe('left out (R111)');

    // DM UserMessage carrying another DM actor's turn text triggers DM scope leak with recipient_mismatch
    const wrongRecipient = runCase('dm-wrong-recipient', { dump: { dmTurnFromOtherActor: true } });
    expect(wrongRecipient.audit.scope_isolation.dm_scope_leaks).toBeGreaterThan(0);
    expect(String(wrongRecipient.audit.scope_isolation.dm_scope_leak_details[0].recipient_mismatch ?? '')).toMatch(/^turn_actor=/);
  });
});
