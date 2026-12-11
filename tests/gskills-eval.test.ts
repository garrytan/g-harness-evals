import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GSKILLS_EVAL_PROMPTS } from '../scripts/gskills-eval/prompts.ts';
import {
  createFixtureResolver,
  formatResolveMatrixMarkdown,
  runResolveMatrix,
} from '../scripts/gskills-eval/resolve-matrix.ts';
import registerGskillsEvalExtension from '../scripts/gskills-eval/pi-extension.ts';
import { buildPiModelsConfig, parsePiTranscriptAndTrace } from '../scripts/gskills-eval/runner.ts';
import { runGskillsEvalSelftest } from '../scripts/gskills-eval/selftest.ts';
import { GSKILLS_DELIVERABLE_TASKS } from '../scripts/gskills-eval/tasks.ts';
import { TRIGGER_BUCKETS } from '../scripts/gskills-eval/types.ts';
import {
  aggregateBucketMatrix,
  buildTrialScorecard,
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
        if (row.should_trigger) {
          expect(row.expected_skills.length).toBeGreaterThan(0);
        } else {
          expect(row.expected_skills.length).toBe(0);
        }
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

  test('separate verifier rejects symlink traversal outside workspace', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gskills-test-sym-'));
    try {
      const outside = join(dir, 'outside.txt');
      writeFileSync(outside, 'secret-outside');
      const ws = join(dir, 'ws');
      const task = GSKILLS_DELIVERABLE_TASKS.find((t) => t.id === 't2-exp-readme')!;
      materializeTaskWorkspace(task, ws);
      rmSync(join(ws, 'README.md'), { force: true });
      symlinkSync(outside, join(ws, 'README.md'));
      const res = runSeparateVerifier(task, ws);
      expect(res.grading.reward.pass).toBe(false);
      expect(res.grading.missing_deliverables).toContain('README.md');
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

  test('4-axis scorecard and transcript parser capture resolver fires, skill loads, and verify loop', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gskills-test-tr-'));
    try {
      const tracePath = join(dir, 'trace.jsonl');
      writeFileSync(
        tracePath,
        [
          JSON.stringify({ event: 'resolve', fired: true, top1: 'qr-code', suggestions: [{ id: 'qr-code', score: 9.2 }] }),
          JSON.stringify({ event: 'tool_call', tool: 'read', loaded_skill: 'qr-code' }),
        ].join('\n') + '\n',
      );
      const fakeStdout = [
        JSON.stringify({
          type: 'message_end',
          message: {
            role: 'assistant',
            stopReason: 'toolUse',
            content: [{ type: 'toolCall', name: 'write', arguments: { path: 'out/badge.svg' } }],
          },
        }),
        JSON.stringify({
          type: 'message_end',
          message: {
            role: 'assistant',
            stopReason: 'stop',
            content: [{ type: 'toolCall', name: 'bash', arguments: { command: 'ls out/' } }],
          },
        }),
      ].join('\n');
      const parsed = parsePiTranscriptAndTrace(fakeStdout, tracePath);
      expect(parsed.turns).toBe(2);
      expect(parsed.tool_calls).toBe(2);
      expect(parsed.resolver_fired).toBe(true);
      expect(parsed.loaded_skills).toEqual(['qr-code']);
      expect(parsed.verified_before_finish).toBe(true);

      const task = GSKILLS_DELIVERABLE_TASKS[0];
      const ws = join(dir, 'ws');
      materializeTaskWorkspace(task, ws, task.gold_files);
      const ver = runSeparateVerifier(task, ws);
      const card = buildTrialScorecard({
        trial_id: 'tr-1',
        task_id: task.id,
        model: 'anthropic:claude-opus-5-5',
        arm: 'gskills',
        grading: ver.grading,
        hygiene: ver.hygiene,
        process: {
          should_trigger: true,
          bucket: 'explicit',
          expected_skills: ['qr-code'],
          expected_required_helpers: [],
          resolver_fired: parsed.resolver_fired,
          resolver_top1: parsed.resolver_top1,
          resolver_matches: parsed.resolver_matches,
          loaded_skills: parsed.loaded_skills,
          verified_before_finish: parsed.verified_before_finish,
          tool_calls: parsed.tool_calls,
        },
        efficiency: {
          turns: parsed.turns,
          tool_calls: parsed.tool_calls,
          wall_ms: 4200,
          input_tokens: 1200,
          output_tokens: 300,
          cache_read_tokens: 400,
          usd: 0.02,
          infra_error: false,
          error_class: 'none',
          regressive_flips: 0,
          cpu_count: 4,
          mem_mb: 16384,
          utc_timestamp: '2026-12-11T00:00:00Z',
        },
      });
      expect(card.process.trigger_correct).toBe(true);
      expect(card.outcome.pass).toBe(true);
      const agg = aggregateBucketMatrix([card]);
      expect(agg.length).toBe(1);
      expect(agg[0].pass_rate).toBe(1);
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
    // Empty prompt is a clean no-op
    expect(await before({ prompt: '   ', systemPrompt: 'base' })).toBeUndefined();
  });

  test('keyless two-sided planted-bug selftest passes all checks', async () => {
    const report = await runGskillsEvalSelftest();
    expect(report.ok).toBe(true);
    expect(report.failed).toBe(0);
    expect(report.passed).toBeGreaterThanOrEqual(21);
  });
});
