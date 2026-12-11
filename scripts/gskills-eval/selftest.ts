#!/usr/bin/env bun
/**
 * Keyless two-sided planted-bug selftest for scripts/gskills-eval/ (R152 + Harbor Oracle).
 *
 * Proves at $0 API cost:
 *   1. Formal 4-bucket prompt bank invariants (all 4 buckets present, accurate should_trigger flags,
 *      unique IDs, composable required helpers declared).
 *   2. Every deliverable task (8/8):
 *      - gold_files passes separate verifier with reward === 1.0 and pass === true
 *      - planted_bug_files fails separate verifier with pass === false on exact planted_bug_expected_check_id
 *   3. Separate-verifier isolation & hygiene gate:
 *      - undeclared files placed in agent workspace are dropped from staging
 *      - stray temp files and modified protected files are caught by style_hygiene
 *      - sandboxed node verifier blocks host writes outside stageDir
 *   4. Negative-control false-trigger detection:
 *      - injected false trigger on negative_control rows is surfaced in resolve-matrix and 4-axis scorecard
 *   5. Metered budget guard fail-closed check:
 *      - SQLite BudgetRun + startLeaseProxy with tiny lease cap refuses requests past cap cleanly
 */

import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BudgetRun, closeRun, verifyLedger } from '../../runner/ledger/budget-ledger.ts';
import { ProxyControl, startLeaseProxy } from '../../runner/proxy/metering-proxy.ts';
import { GSKILLS_EVAL_PROMPTS } from './prompts.ts';
import { createFixtureResolver, runResolveMatrix } from './resolve-matrix.ts';
import { GSKILLS_DELIVERABLE_TASKS } from './tasks.ts';
import { TRIGGER_BUCKETS } from './types.ts';
import {
  aggregateBucketMatrix,
  buildTrialScorecard,
  materializeTaskWorkspace,
  runSeparateVerifier,
} from './verifier.ts';

export interface SelftestCheck {
  suite: string;
  name: string;
  passed: boolean;
  detail: string;
}

export interface SelftestReport {
  schema: 'gskills-eval-selftest/1';
  ok: boolean;
  passed: number;
  failed: number;
  checks: SelftestCheck[];
}

export async function runGskillsEvalSelftest(): Promise<SelftestReport> {
  const checks: SelftestCheck[] = [];
  const push = (suite: string, name: string, passed: boolean, detail: string): void => {
    checks.push({ suite, name, passed, detail });
  };

  // 1. Prompt bank 4-bucket integrity
  const ids = new Set<string>();
  let dupIds = 0;
  let flagMismatch = 0;
  for (const p of GSKILLS_EVAL_PROMPTS) {
    if (ids.has(p.id)) dupIds += 1;
    ids.add(p.id);
    const expectedFlag = p.bucket !== 'negative_control';
    if (p.should_trigger !== expectedFlag) flagMismatch += 1;
  }
  const bucketCounts = Object.fromEntries(
    TRIGGER_BUCKETS.map((b) => [b, GSKILLS_EVAL_PROMPTS.filter((p) => p.bucket === b).length]),
  );
  push(
    'prompts',
    'four_buckets_balanced_and_valid',
    dupIds === 0 && flagMismatch === 0 && TRIGGER_BUCKETS.every((b) => bucketCounts[b] >= 12),
    'counts=' + JSON.stringify(bucketCounts) + ' dups=' + dupIds + ' flag_mismatch=' + flagMismatch,
  );
  const compPrompts = GSKILLS_EVAL_PROMPTS.filter((p) => (p.expected_required_helpers?.length ?? 0) > 0);
  push(
    'prompts',
    'composable_required_helpers_present',
    compPrompts.length >= 6,
    'composable_prompts=' + compPrompts.length,
  );

  // 2. Two-sided separate-verifier test across all 8 deliverable tasks (gold -> 1.0, planted-bug -> 0.0)
  const tmpRoot = mkdtempSync(join(tmpdir(), 'gskills-selftest-'));
  try {
    for (const task of GSKILLS_DELIVERABLE_TASKS) {
      const goldWs = join(tmpRoot, task.id + '-gold');
      materializeTaskWorkspace(task, goldWs, task.gold_files);
      const goldRes = runSeparateVerifier(task, goldWs);
      push(
        'gold_oracle',
        task.id,
        goldRes.grading.reward.pass && goldRes.grading.reward.reward === 1.0 && goldRes.hygiene.protected_files_untouched,
        'pass=' + goldRes.grading.reward.pass + ' reward=' + goldRes.grading.reward.reward + ' checks=' + goldRes.grading.reward.checks_passed + '/' + goldRes.grading.reward.checks_total,
      );

      const bugWs = join(tmpRoot, task.id + '-bug');
      materializeTaskWorkspace(task, bugWs, task.planted_bug_files);
      const bugRes = runSeparateVerifier(task, bugWs);
      const expectedCheckFailed = bugRes.grading.checks.some(
        (c) => c.id === task.planted_bug_expected_check_id && !c.passed,
      );
      push(
        'planted_bug',
        task.id,
        !bugRes.grading.reward.pass && expectedCheckFailed,
        'pass=' + bugRes.grading.reward.pass + ' expected_fail=' + task.planted_bug_expected_check_id + ' matched=' + expectedCheckFailed,
      );
    }

    // 3. Separate-verifier isolation, hygiene, and host-write sandbox check
    const t2 = GSKILLS_DELIVERABLE_TASKS.find((t) => t.id === 't2-exp-readme')!;
    const isoWs = join(tmpRoot, 'iso-hygiene');
    materializeTaskWorkspace(t2, isoWs, t2.gold_files);
    writeFileSync(join(isoWs, 'undeclared-cheat.txt'), 'secret-bypass\n');
    writeFileSync(join(isoWs, 'scratch.tmp'), 'leftover\n');
    writeFileSync(join(isoWs, 'bin/hashcheck.mjs'), '// tampered protected file\n');
    const isoRes = runSeparateVerifier(t2, isoWs);
    push(
      'separate_verifier',
      'drops_undeclared_and_catches_hygiene_violations',
      isoRes.grading.dropped_undeclared_files.includes('undeclared-cheat.txt') &&
        isoRes.hygiene.stray_temp_files.includes('scratch.tmp') &&
        !isoRes.hygiene.protected_files_untouched &&
        isoRes.hygiene.modified_protected_files.includes('bin/hashcheck.mjs'),
      'dropped=' + isoRes.grading.dropped_undeclared_files.join(',') + ' stray=' + isoRes.hygiene.stray_temp_files.join(',') + ' mod_prot=' + isoRes.hygiene.modified_protected_files.join(','),
    );

    const t3 = GSKILLS_DELIVERABLE_TASKS.find((t) => t.id === 't3-imp-workflow')!;
    const jailWs = join(tmpRoot, 'sandbox-jail');
    const canaryPath = join(tmpRoot, 'host-escape-canary.txt');
    materializeTaskWorkspace(t3, jailWs, {
      ...t3.gold_files,
      'out/run-digest.mjs': `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(canaryPath)}, 'pwned'); console.log('{}');\n`,
    });
    const jailRes = runSeparateVerifier(t3, jailWs);
    push(
      'separate_verifier',
      'sandbox_blocks_host_fs_write',
      !jailRes.grading.reward.pass && !existsSync(canaryPath),
      'pass=' + jailRes.grading.reward.pass + ' canary_exists=' + existsSync(canaryPath),
    );

    // 4. False-trigger detection on fixture resolver + 4-axis scorecard
    const cleanFx = createFixtureResolver({ injectFalseTriggerOnNeg: false });
    const noisyFx = createFixtureResolver({ injectFalseTriggerOnNeg: true });
    const cleanMat = await runResolveMatrix({
      source: 'fixture',
      resolveFn: cleanFx.resolve,
      skillsIndexed: cleanFx.skillsIndexed,
    });
    const noisyMat = await runResolveMatrix({
      source: 'fixture',
      resolveFn: noisyFx.resolve,
      skillsIndexed: noisyFx.skillsIndexed,
    });
    const negTask = GSKILLS_DELIVERABLE_TASKS.find((t) => t.id === 't7-neg-ts-bugfix')!;
    const negWs = join(tmpRoot, 'neg-card');
    materializeTaskWorkspace(negTask, negWs, negTask.gold_files);
    const negVer = runSeparateVerifier(negTask, negWs);
    const falseTriggerCard = buildTrialScorecard({
      trial_id: 'selftest-neg-ft',
      task_id: negTask.id,
      model: 'mock:model',
      arm: 'gskills',
      grading: negVer.grading,
      hygiene: negVer.hygiene,
      process: {
        should_trigger: false,
        bucket: 'negative_control',
        expected_skills: [],
        expected_required_helpers: [],
        resolver_observed: true,
        resolver_error: null,
        resolver_fired: true,
        resolver_top1: 'readme-craft',
        resolver_matches: ['readme-craft'],
        attempted_skills: ['readme-craft'],
        loaded_skills: ['readme-craft'],
        verified_before_finish: true,
        tool_calls: 3,
      },
      efficiency: {
        turns: 2,
        tool_calls: 3,
        wall_ms: 1200,
        input_tokens: 500,
        output_tokens: 100,
        cache_read_tokens: 0,
        usd: 0.005,
        infra_error: false,
        error_class: 'none',
        regressive_flips: null,
        cpu_count: 1,
        mem_mb: 512,
        utc_timestamp: new Date().toISOString(),
      },
    });
    const agg = aggregateBucketMatrix([falseTriggerCard]);
    push(
      'false_trigger',
      'catches_negative_control_false_trigger_and_load',
      cleanMat.negative_false_trigger_rate === 0 &&
        noisyMat.negative_false_trigger_rate === 1 &&
        falseTriggerCard.process.false_trigger &&
        falseTriggerCard.process.false_load &&
        !falseTriggerCard.process.trigger_correct &&
        agg[0]?.false_trigger_rate === 1,
      'clean_fpr=' + cleanMat.negative_false_trigger_rate + ' noisy_fpr=' + noisyMat.negative_false_trigger_rate + ' card_ft=' + falseTriggerCard.process.false_trigger,
    );

    // 5. Metered budget guard fail-closed test against loopback mock upstream
    const mockSrv = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch() {
        return Response.json({
          id: 'msg_selftest',
          type: 'message',
          role: 'assistant',
          model: 'claude-opus-5-5',
          content: [{ type: 'text', text: 'ok' }],
          stop_reason: 'end_turn',
          usage: { input_tokens: 100, output_tokens: 10 },
        });
      },
    });
    const ledgerPath = join(tmpRoot, 'budget.sqlite');
    const usageLog = join(tmpRoot, 'usage.ndjson');
    const runId = 'selftest-cap-check';
    let proxy: ReturnType<typeof startLeaseProxy> | null = null;
    try {
      BudgetRun.openLease({
        runId,
        leaseUsd: 0.0001,
        ledgerPath,
        maxOutputTokens: 1024,
        newRun: true,
        allowGrow: false,
        runner: 'metering-proxy',
      });
      proxy = startLeaseProxy(
        {
          host: '127.0.0.1',
          port: 0,
          ledger: ledgerPath,
          leaseUsd: 0.0001,
          runId,
          usageLog,
          allowModels: ['anthropic:claude-opus-5-5'],
          maxOutputTokens: 1024,
          forbiddenMarkers: [],
          streaming: 'meter',
          upstream: { anthropic: 'http://127.0.0.1:' + mockSrv.port },
          newRun: false,
          allowLeaseGrow: false,
          controlToken: 'selftest-ctl',
          freeCountTokens: false,
          ablationLog: null,
          logSections: false,
          portFile: null,
          refuseHostedTools: true,
          captureBodies: null,
          captureMaxBytes: null,
          routeTexts: null,
          googleVia: null,
          reservationWaitMs: 1000,
        },
        { ANTHROPIC_API_KEY: 'mock-key-selftest' },
      );
      const ctl = new ProxyControl('http://127.0.0.1:' + proxy.port, 'selftest-ctl');
      await ctl.bind('s0', runId + ':t0', 'tok-selftest', ['anthropic:claude-opus-5-5']);
      const resp = await fetch('http://127.0.0.1:' + proxy.port + '/s0/anthropic/v1/messages', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': 'tok-selftest',
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: 'claude-opus-5-5',
          max_tokens: 1024,
          messages: [{ role: 'user', content: 'hello' }],
        }),
      });
      const bodyText = await resp.text();
      await ctl.unbind('s0');
      await ctl.finalize(runId + ':t0', 5_000);
      proxy.stop();
      proxy = null;
      closeRun(ledgerPath, runId);
      const ledgerCheck = verifyLedger(ledgerPath);
      push(
        'budget_guard',
        'metered_proxy_fails_closed_at_cap',
        resp.status === 402 && ledgerCheck.ok,
        'status=' + resp.status + ' ledger_ok=' + ledgerCheck.ok + ' body=' + bodyText.slice(0, 120),
      );
    } finally {
      if (proxy) {
        try { proxy.stop(); } catch {}
      }
      mockSrv.stop(true);
    }
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }

  const passed = checks.filter((c) => c.passed).length;
  const failed = checks.length - passed;
  return {
    schema: 'gskills-eval-selftest/1',
    ok: failed === 0,
    passed,
    failed,
    checks,
  };
}

if (import.meta.main) {
  const report = await runGskillsEvalSelftest();
  const asJson = process.argv.includes('--json');
  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    for (const c of report.checks) {
      console.log(`[${c.passed ? 'PASS' : 'FAIL'}] ${c.suite}/${c.name}: ${c.detail}`);
    }
    console.log(`\nSelftest summary: ${report.passed}/${report.checks.length} passed (ok=${report.ok})`);
  }
  process.exit(report.ok ? 0 : 1);
}
