import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import registerGskillsEvalExtension from '../scripts/gskills-eval/pi-extension.ts';
import { GSKILLS_EVAL_PROMPTS } from '../scripts/gskills-eval/prompts.ts';
import {
  createFixtureResolver,
  createGskillsCoreResolver,
  formatResolveMatrixMarkdown,
  runResolveMatrix,
} from '../scripts/gskills-eval/resolve-matrix.ts';
import {
  buildPiModelsConfig,
  classifyTrialErrorClass,
  parsePiTranscriptAndTrace,
} from '../scripts/gskills-eval/runner.ts';
import { runGskillsEvalSelftest } from '../scripts/gskills-eval/selftest.ts';
import {
  decodeQrSvg,
  GSKILLS_DELIVERABLE_TASKS,
  parseCronFieldValues,
} from '../scripts/gskills-eval/tasks.ts';
import { TRIGGER_BUCKETS } from '../scripts/gskills-eval/types.ts';
import {
  aggregateBucketMatrix,
  buildTrialScorecard,
  computePairedRegressiveFlips,
  materializeTaskWorkspace,
  runSeparateVerifier,
  wilsonInterval,
} from '../scripts/gskills-eval/verifier.ts';

describe('gskills-eval 4-bucket / 4-axis suite', () => {
  test('prompt bank covers all 4 OpenAI buckets with consistent should_trigger flags', () => {
    expect(GSKILLS_EVAL_PROMPTS.length).toBe(48);
    for (const bucket of TRIGGER_BUCKETS) {
      const subset = GSKILLS_EVAL_PROMPTS.filter((p) => p.bucket === bucket);
      expect(subset.length).toBe(12);
      for (const row of subset) {
        expect(row.should_trigger).toBe(bucket !== 'negative_control');
        if (row.should_trigger) expect(row.expected_skills.length).toBeGreaterThan(0);
        else expect(row.expected_skills.length).toBe(0);
      }
    }
  });

  test('deliverable tasks span all 4 buckets and emit reward.json + grading.json via separate verifier', () => {
    expect(GSKILLS_DELIVERABLE_TASKS.length).toBe(8);
    for (const bucket of TRIGGER_BUCKETS) {
      expect(GSKILLS_DELIVERABLE_TASKS.filter((t) => t.bucket === bucket).length).toBe(2);
    }

    const dir = mkdtempSync(join(tmpdir(), 'gskills-test-ver-'));
    try {
      const task = GSKILLS_DELIVERABLE_TASKS[0];
      const ws = join(dir, 'ws');
      const out = join(dir, 'out');
      materializeTaskWorkspace(task, ws, task.gold_files);
      const { grading, hygiene } = runSeparateVerifier(task, ws, out);
      expect(grading.verifier_mode).toBe('separate');
      expect(grading.reward.pass).toBe(true);
      expect(grading.reward.reward).toBe(1.0);
      expect(grading.reward.submission_exists).toBe(true);
      expect(hygiene.hygiene_score).toBe(1.0);
      expect(existsSync(join(out, 'reward.json'))).toBe(true);
      expect(existsSync(join(out, 'grading.json'))).toBe(true);
      const rewardFile = JSON.parse(readFileSync(join(out, 'reward.json'), 'utf8'));
      expect(rewardFile.pass).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('separate verifier rejects both leaf and parent-directory symlink traversal outside workspace', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gskills-test-sym-'));
    try {
      // 1. Leaf symlink
      const outside = join(dir, 'outside.txt');
      writeFileSync(outside, 'secret-outside');
      const ws1 = join(dir, 'ws1');
      const t2 = GSKILLS_DELIVERABLE_TASKS.find((t) => t.id === 't2-exp-readme')!;
      materializeTaskWorkspace(t2, ws1);
      rmSync(join(ws1, 'README.md'), { force: true });
      symlinkSync(outside, join(ws1, 'README.md'));
      const res1 = runSeparateVerifier(t2, ws1);
      expect(res1.grading.reward.pass).toBe(false);
      expect(res1.grading.missing_deliverables).toContain('README.md');

      // 2. Parent-directory symlink escape (out -> externalDir containing regular files)
      const extDir = join(dir, 'ext-out');
      mkdirSync(extDir, { recursive: true });
      const t1 = GSKILLS_DELIVERABLE_TASKS.find((t) => t.id === 't1-exp-qr')!;
      writeFileSync(join(extDir, 'badge.svg'), t1.gold_files['out/badge.svg']);
      writeFileSync(join(extDir, 'meta.json'), t1.gold_files['out/meta.json']);
      const ws2 = join(dir, 'ws2');
      materializeTaskWorkspace(t1, ws2);
      symlinkSync(extDir, join(ws2, 'out'));
      const res2 = runSeparateVerifier(t1, ws2);
      expect(res2.grading.reward.pass).toBe(false);
      expect(res2.grading.missing_deliverables).toEqual(t1.deliverables);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('QR decoder verifies real scannable Level-H SVG and rejects non-QR decoy SVG', () => {
    const t1 = GSKILLS_DELIVERABLE_TASKS.find((t) => t.id === 't1-exp-qr')!;
    const good = decodeQrSvg(t1.gold_files['out/badge.svg']);
    expect(good.ok).toBe(true);
    expect(good.level).toBe('H');
    expect(good.border).toBeGreaterThanOrEqual(4);
    expect(good.payload).toBe('https://example.org/checkin');

    const bad = decodeQrSvg(t1.planted_bug_files['out/badge.svg']);
    expect(bad.ok).toBe(false);
  });

  test('cron verifier enforces CRON_TZ=UTC, parsed hour sets off 02:xx, and flock -n', () => {
    expect([...(parseCronFieldValues('0,2,4', 0, 23) ?? [])]).toEqual([0, 2, 4]);
    expect([...(parseCronFieldValues('1-3', 0, 23) ?? [])]).toEqual([1, 2, 3]);
    expect(parseCronFieldValues('60', 0, 59)).toBeNull();

    const dir = mkdtempSync(join(tmpdir(), 'gskills-test-cron-'));
    try {
      const t5 = GSKILLS_DELIVERABLE_TASKS.find((t) => t.id === 't5-ctx-cron-audit')!;
      // Range 1-4 includes hour 2 -> must fail cron_off_dst_2am_gap; missing -n on flock -> must fail flock check
      const ws = join(dir, 'ws');
      materializeTaskWorkspace(t5, ws, {
        ...t5.gold_files,
        'out/crontab.fixed': [
          'PATH=/usr/local/bin:/usr/bin:/bin',
          '15 1-4 * * * /usr/bin/flock /var/lock/a.lock /usr/local/bin/node /opt/app/nightly-backup.mjs >> /var/log/a.log 2>&1',
          '0 4 * * * /usr/bin/flock -n /var/lock/b.lock /opt/app/vacuum-index.sh >> /var/log/b.log 2>&1',
          '*/5 * * * * /usr/bin/flock -n /var/lock/c.lock /opt/app/sync-metrics.sh >> /var/log/c.log 2>&1',
        ].join('\n') + '\n',
      });
      const res = runSeparateVerifier(t5, ws);
      expect(res.grading.reward.pass).toBe(false);
      const failedIds = res.grading.checks.filter((c) => !c.passed).map((c) => c.id);
      expect(failedIds).toContain('cron_declares_path_and_utc_tz');
      expect(failedIds).toContain('cron_off_dst_2am_gap');
      expect(failedIds).toContain('cron_flock_overlap_guards');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('standalone resolve-matrix fails closed when brain-modes.json is absent', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gskills-test-nobm-'));
    try {
      mkdirSync(join(dir, 'lib/core'), { recursive: true });
      mkdirSync(join(dir, 'skills'), { recursive: true });
      writeFileSync(join(dir, 'lib/core/resolver.js'), 'export {};\n');
      await expect(
        createGskillsCoreResolver({ repoDir: dir, mode: 'standalone', topGate: 0.6, topK: 3 }),
      ).rejects.toThrow(/brain-modes\.json/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('offline resolve-matrix computes recall, false-trigger rate, and markdown summary', async () => {
    const fx = createFixtureResolver({ injectFalseTriggerOnNeg: false });
    const report = await runResolveMatrix({
      source: 'fixture',
      resolveFn: fx.resolve,
      skillsIndexed: fx.skillsIndexed,
    });
    expect(report.total_prompts).toBe(48);
    expect(report.positive_top3_recall).toBe(1);
    expect(report.negative_false_trigger_rate).toBe(0);
    expect(report.required_helper_recall).toBe(1);
    const md = formatResolveMatrixMarkdown(report);
    expect(md).toContain('negative_control');
    expect(md).toContain('contextual_noisy');
  });

  test('transcript parser resets verified_before_finish after later edits and ignores forged trace skill loads', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gskills-test-tr-'));
    try {
      const tracePath = join(dir, 'trace.jsonl');
      writeFileSync(
        tracePath,
        [
          JSON.stringify({ event: 'resolve', fired: true, top1: 'qr-code', suggestions: [{ id: 'qr-code', score: 9.2 }] }),
          // Forged tool_call in agent-writable trace file should NOT be trusted for loaded_skills
          JSON.stringify({ event: 'tool_call', tool: 'read', loaded_skill: 'forged-skill' }),
        ].join('\n') + '\n',
      );
      const writeCheckWrite = [
        JSON.stringify({
          type: 'message_end',
          message: {
            role: 'assistant',
            stopReason: 'toolUse',
            content: [
              { type: 'toolCall', name: 'read', arguments: { path: '/opt/gskills-repo/skills/qr-code/SKILL.md' } },
              { type: 'toolCall', name: 'write', arguments: { path: 'out/badge.svg' } },
            ],
          },
        }),
        JSON.stringify({
          type: 'message_end',
          message: {
            role: 'assistant',
            stopReason: 'toolUse',
            content: [{ type: 'toolCall', name: 'bash', arguments: { command: 'ls out/' } }],
          },
        }),
        JSON.stringify({
          type: 'message_end',
          message: {
            role: 'assistant',
            stopReason: 'stop',
            content: [{ type: 'toolCall', name: 'write', arguments: { path: 'out/badge.svg' } }],
          },
        }),
      ].join('\n');
      const parsed = parsePiTranscriptAndTrace(writeCheckWrite, tracePath);
      expect(parsed.resolver_observed).toBe(true);
      expect(parsed.resolver_error).toBeNull();
      expect(parsed.loaded_skills).toEqual(['qr-code']);
      expect(parsed.verified_before_finish).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('classifyTrialErrorClass, paired regressive flips, and bucket denominator exclusions work cleanly', () => {
    expect(
      classifyTrialErrorClass({
        arm: 'gskills', executed: true, capRefused: 0, oomKilled: false, timedOut: false,
        exitCode: 0, stopReason: 'stop', resolverObserved: true, resolverError: null, outcomePass: true,
      }),
    ).toBe('none');
    expect(
      classifyTrialErrorClass({
        arm: 'gskills', executed: true, capRefused: 0, oomKilled: false, timedOut: false,
        exitCode: 0, stopReason: 'stop', resolverObserved: false, resolverError: 'import failed', outcomePass: true,
      }),
    ).toBe('harness_error');
    expect(
      classifyTrialErrorClass({
        arm: 'plain', executed: false, capRefused: 0, oomKilled: false, timedOut: false,
        exitCode: 0, stopReason: null, resolverObserved: false, resolverError: null, outcomePass: false,
      }),
    ).toBe('cap_stopped');

    const dir = mkdtempSync(join(tmpdir(), 'gskills-test-agg-'));
    try {
      const task = GSKILLS_DELIVERABLE_TASKS[0];
      const goldWs = join(dir, 'g');
      const bugWs = join(dir, 'b');
      materializeTaskWorkspace(task, goldWs, task.gold_files);
      materializeTaskWorkspace(task, bugWs, task.planted_bug_files);
      const vPass = runSeparateVerifier(task, goldWs);
      const vFail = runSeparateVerifier(task, bugWs);

      const mkCard = (id: string, arm: 'plain' | 'gskills', ver: typeof vPass, executed: boolean, err: any) =>
        buildTrialScorecard({
          trial_id: id,
          task_id: task.id,
          model: 'anthropic:claude-opus-5-5',
          arm,
          executed,
          grading: ver.grading,
          hygiene: ver.hygiene,
          process: {
            should_trigger: true,
            bucket: 'explicit',
            expected_skills: ['qr-code'],
            expected_required_helpers: [],
            resolver_observed: arm === 'gskills',
            resolver_error: null,
            resolver_fired: arm === 'gskills',
            resolver_top1: arm === 'gskills' ? 'qr-code' : null,
            resolver_matches: arm === 'gskills' ? ['qr-code'] : [],
            loaded_skills: arm === 'gskills' ? ['qr-code'] : [],
            verified_before_finish: true,
            tool_calls: 2,
          },
          efficiency: {
            turns: 1,
            tool_calls: 2,
            wall_ms: 1000,
            input_tokens: 100,
            output_tokens: 50,
            cache_read_tokens: 0,
            usd: 0.01,
            infra_error: err === 'infra_error',
            error_class: err,
            regressive_flips: null,
            cpu_count: 4,
            mem_mb: 8192,
            utc_timestamp: '2026-12-11T00:00:00Z',
          },
        });

      const plainPass = mkCard('p1', 'plain', vPass, true, 'none');
      const gskillsRegress = mkCard('g1', 'gskills', vFail, true, 'model_failure');
      const capSkipped = mkCard('g2', 'gskills', vFail, false, 'cap_stopped');
      const oomTrial = mkCard('g3', 'gskills', vFail, true, 'infra_error');

      const cards = [plainPass, gskillsRegress, capSkipped, oomTrial];
      computePairedRegressiveFlips(cards);
      expect(gskillsRegress.efficiency.regressive_flips).toBe(1);
      expect(plainPass.efficiency.regressive_flips).toBe(0);
      expect(capSkipped.efficiency.regressive_flips).toBeNull();

      const gAgg = aggregateBucketMatrix([gskillsRegress, capSkipped, oomTrial]);
      expect(gAgg[0].n_planned).toBe(3);
      expect(gAgg[0].n).toBe(1);
      expect(gAgg[0].cap_stopped_count).toBe(1);
      expect(gAgg[0].infra_error_count).toBe(1);
      expect(gAgg[0].regressive_flips_total).toBe(1);
      expect(wilsonInterval(1, 1)[1]).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('Pi model config caps Gemini 4 Neon maxTokens at 24576 and Anthropic at 10240', () => {
    const g = buildPiModelsConfig('google:gemini-4-neon', 'http://127.0.0.1:9000/s0', 65536);
    const gModels = ((g.json.providers as any)['eval-google'].models as any[])[0];
    expect(gModels.maxTokens).toBe(24576);
    const a = buildPiModelsConfig('anthropic:claude-opus-5-5', 'http://127.0.0.1:9000/s0', 24576);
    expect((a.json.providers as any).anthropic.modelOverrides['claude-opus-5-5'].maxTokens).toBe(10240);
  });

  test('pi-extension registers before_agent_start and tool_call handlers cleanly', async () => {
    const handlers = new Map<string, Array<(...args: any[]) => any>>();
    registerGskillsEvalExtension({
      on(event: string, fn: (...args: any[]) => any) {
        const list = handlers.get(event) ?? [];
        list.push(fn);
        handlers.set(event, list);
      },
    });
    expect(handlers.has('before_agent_start')).toBe(true);
    expect(handlers.has('tool_call')).toBe(true);
    const before = handlers.get('before_agent_start')![0];
    expect(await before({ prompt: '   ', systemPrompt: 'base' })).toBeUndefined();
  });

  test('keyless two-sided planted-bug selftest passes all checks', async () => {
    const report = await runGskillsEvalSelftest();
    expect(report.ok).toBe(true);
    expect(report.failed).toBe(0);
    expect(report.passed).toBeGreaterThanOrEqual(22);
  });
});
