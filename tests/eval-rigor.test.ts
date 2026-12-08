import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  EVAL_SELFTEST_SCHEMA,
  runCommandGraderSelftest,
  runDecoyChecksSelftest,
  runEvalSelftest,
  runLaneMatrixSelftest,
  runProxyReservationSelftest,
  runSandboxHygieneSelftest,
  runShardCapStopSelftest,
  SelftestReportSchema,
} from '../scripts/eval-rigor/selftest.ts';
import {
  AA_PREFLIGHT_SCHEMA,
  AaPreflightReportSchema,
  loadAaObservations,
  normalizeAaRow,
  runAaPreflight,
  type AaObservation,
} from '../scripts/eval-rigor/aa-preflight.ts';
import {
  createGraderLock,
  GRADER_LOCK_SCHEMA,
  GRADER_LOCK_SCOPE,
  GRADER_LOCK_VERIFY_SCHEMA,
  GraderLockManifestSchema,
  GraderLockVerifyReportSchema,
  verifyGraderLock,
} from '../scripts/eval-rigor/grader-lock.ts';

const ROOT = resolve(import.meta.dir, '..');
const SELFTEST_CLI = join(ROOT, 'scripts', 'eval-rigor', 'selftest.ts');
const AA_CLI = join(ROOT, 'scripts', 'eval-rigor', 'aa-preflight.ts');
const LOCK_CLI = join(ROOT, 'scripts', 'eval-rigor', 'grader-lock.ts');

const tmp = mkdtempSync(join(tmpdir(), 'he-eval-rigor-test-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

let seq = 0;
function freshDir(label: string): string {
  const dir = join(tmp, `${label}-${++seq}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function runBun(args: string[], extraEnv: Record<string, string> = {}) {
  return spawnSync(process.execPath, args, {
    cwd: ROOT,
    env: {
      PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
      HOME: tmp,
      TMPDIR: tmp,
      LANG: 'C.UTF-8',
      TZ: 'UTC',
      ...extraEnv,
    },
    encoding: 'utf8',
    timeout: 60_000,
  });
}

// ====================================================================================================================
// 1. Keyless planted-broken-implementation gate selftest
// ====================================================================================================================

describe('eval-rigor selftest: built-in sandbox-hygiene and lane-matrix suites', () => {
  test('sandbox-hygiene built-in selftest passes clean baseline and catches all planted leak mutations', async () => {
    const cases = await runSandboxHygieneSelftest();
    expect(cases.length).toBeGreaterThanOrEqual(7);
    for (const c of cases) {
      expect(c.ok).toBe(true);
    }
    const byId = new Map(cases.map((c) => [c.id, c]));
    expect(byId.get('sandbox-hygiene.clean')?.observed).toBe('pass');
    expect(byId.get('sandbox-hygiene.post-cutoff-commit')?.caught_codes).toContain('SH-GIT-FUTURE-COMMIT');
    expect(byId.get('sandbox-hygiene.post-cutoff-tag')?.caught_codes).toContain('SH-GIT-FUTURE-TAG');
    expect(byId.get('sandbox-hygiene.reflog-leak')?.caught_codes).toContain('SH-GIT-REFLOG');
    expect(byId.get('sandbox-hygiene.egress-leak')?.caught_codes).toContain('SH-EGRESS-LEAK');
    expect(byId.get('sandbox-hygiene.clock-drift')?.caught_codes).toContain('SH-CLOCK-PIN-MISMATCH');
    expect(byId.get('sandbox-hygiene.clock-tz-unpinned')?.caught_codes).toContain('SH-CLOCK-TZ-UNPINNED');
  });

  test('lane-matrix built-in selftest passes clean slice and catches pass drop, cost/latency spikes, and coverage drop', async () => {
    const cases = await runLaneMatrixSelftest();
    expect(cases.length).toBe(5);
    for (const c of cases) {
      expect(c.ok).toBe(true);
    }
    const byId = new Map(cases.map((c) => [c.id, c]));
    expect(byId.get('lane-matrix.clean')?.observed).toBe('pass');
    expect(byId.get('lane-matrix.regression-pass-drop')?.caught_codes).toContain('REG-PASS-DROP');
    expect(byId.get('lane-matrix.cost-spike')?.caught_codes).toContain('REG-COST-MEDIAN-SPIKE');
    expect(byId.get('lane-matrix.latency-spike')?.caught_codes).toContain('REG-LATENCY-MEDIAN-SPIKE');
    expect(byId.get('lane-matrix.task-coverage-drop')?.caught_codes).toContain('REG-TASK-COVERAGE-DROP');
  });

  test('proxy-reservation built-in selftest passes clean ledger cycle and catches over-reservation, zero-usage mismatch, and undrained locks', async () => {
    const cases = await runProxyReservationSelftest();
    expect(cases.length).toBe(4);
    for (const c of cases) {
      expect(c.ok).toBe(true);
    }
    const byId = new Map(cases.map((c) => [c.id, c]));
    expect(byId.get('proxy-reservation.clean')?.observed).toBe('pass');
    expect(byId.get('proxy-reservation.oversized-reservation')?.caught_codes).toContain('PROXY-OVER-RESERVATION-REFUSED');
    expect(byId.get('proxy-reservation.zero-usage-ledger-mismatch')?.caught_codes).toContain('PROXY-LEDGER-USAGE-MISMATCH');
    expect(byId.get('proxy-reservation.undrained-open-reservation')?.caught_codes).toContain('PROXY-UNDRAINED-RESERVATION');
  });

  test('shard-cap-stop built-in selftest passes clean lease stop and catches misclassified, unflagged, and unbacked cap stops', async () => {
    const cases = await runShardCapStopSelftest();
    expect(cases.length).toBe(4);
    for (const c of cases) {
      expect(c.ok).toBe(true);
    }
    const byId = new Map(cases.map((c) => [c.id, c]));
    expect(byId.get('shard-cap-stop.clean')?.observed).toBe('pass');
    expect(byId.get('shard-cap-stop.lease-refused-misclassified')?.caught_codes).toContain('CAP-STOP-LEASE-REFUSED');
    expect(byId.get('shard-cap-stop.missing-incomplete-cap-flag')?.caught_codes).toContain('CAP-STOP-MISSING-INCOMPLETE-FLAG');
    expect(byId.get('shard-cap-stop.unbacked-cap-stop')?.caught_codes).toContain('CAP-STOP-UNBACKED-REFUSAL');
  });

  test('decoy-checks built-in selftest passes clean arm/decoy baselines and catches host contamination, skill reads, and modified decoys', async () => {
    const cases = await runDecoyChecksSelftest();
    expect(cases.length).toBe(4);
    for (const c of cases) {
      expect(c.ok).toBe(true);
    }
    const byId = new Map(cases.map((c) => [c.id, c]));
    expect(byId.get('decoy-checks.clean')?.observed).toBe('pass');
    expect(byId.get('decoy-checks.clean-arm-host-contamination')?.caught_codes).toContain('DECOY-CLEAN-ARM-HOST-CONTAMINATED');
    expect(byId.get('decoy-checks.clean-arm-skill-read')?.caught_codes).toContain('DECOY-CLEAN-ARM-SKILL-READ');
    expect(byId.get('decoy-checks.unclean-decoy-fix-regression')?.caught_codes).toContain('DECOY-NOT-CLEAN-FIX-TOUCHED');
  });

  test('CLI --json exits 0 with valid eval-selftest/1 schema across all 5 suites and writes --out file', () => {
    const outPath = join(freshDir('selftest-out'), 'selftest.json');
    const r = runBun([SELFTEST_CLI, '--json', '--out', outPath]);
    expect(r.status).toBe(0);
    const parsed = SelftestReportSchema.parse(JSON.parse(r.stdout));
    expect(parsed.schema).toBe(EVAL_SELFTEST_SCHEMA);
    expect(parsed.verdict).toBe('pass');
    expect(parsed.suites).toEqual(['sandbox-hygiene', 'lane-matrix', 'proxy-reservation', 'shard-cap-stop', 'decoy-checks']);
    expect(parsed.summary.failed).toBe(0);
    expect(parsed.summary.clean_baselines_passed).toBe(5);
    expect(parsed.summary.mutations_caught).toBe(parsed.summary.mutations_total);
    expect(parsed.summary.mutations_total).toBeGreaterThanOrEqual(19);
    const fromDisk = SelftestReportSchema.parse(JSON.parse(readFileSync(outPath, 'utf8')));
    expect(fromDisk.verdict).toBe('pass');
    expect(fromDisk.summary.total).toBe(parsed.summary.total);
  });
});

describe('eval-rigor selftest: generic --cmd --good --broken mode', () => {
  test('passes when strict exit-code grader accepts --good and rejects --broken (including paths with spaces)', () => {
    const dir = freshDir('custom-strict');
    const goodPath = join(dir, 'good fixture.json');
    const brokenPath = join(dir, 'broken fixture.json');
    const graderScript = join(dir, 'grader.ts');
    writeFileSync(goodPath, JSON.stringify({ answer: 42 }));
    writeFileSync(brokenPath, JSON.stringify({ answer: 0 }));
    writeFileSync(
      graderScript,
      `import { readFileSync } from 'node:fs';
const data = JSON.parse(readFileSync(process.argv[2]!, 'utf8'));
process.exit(data.answer === 42 ? 0 : 1);
`,
    );

    const r = runBun([
      SELFTEST_CLI,
      '--cmd',
      `${process.execPath} "${graderScript}" {path}`,
      '--good',
      goodPath,
      '--broken',
      brokenPath,
      '--json',
    ]);
    expect(r.status).toBe(0);
    const report = SelftestReportSchema.parse(JSON.parse(r.stdout));
    expect(report.verdict).toBe('pass');
    expect(report.suites).toEqual(['custom-cmd']);
    expect(report.summary.clean_baselines_passed).toBe(1);
    expect(report.summary.mutations_caught).toBe(1);
  });

  test('passes when grader exits 0 with structured JSON verdict fail on broken candidate', async () => {
    const dir = freshDir('custom-json-verdict');
    const goodPath = join(dir, 'good.txt');
    const brokenPath = join(dir, 'broken.txt');
    const graderScript = join(dir, 'json-grader.ts');
    writeFileSync(goodPath, 'OK');
    writeFileSync(brokenPath, 'BROKEN');
    writeFileSync(
      graderScript,
      `import { readFileSync } from 'node:fs';
const body = readFileSync(process.argv[2]!, 'utf8').trim();
if (body === 'OK') console.log(JSON.stringify({ verdict: 'pass', codes: [] }));
else console.log(JSON.stringify({ verdict: 'fail', codes: ['GR-PLANTED-BUG'] }));
`,
    );

    const cases = await runCommandGraderSelftest({
      cmd: `${process.execPath} "${graderScript}"`,
      goodPath,
      brokenPaths: [brokenPath],
    });
    expect(cases.length).toBe(2);
    expect(cases[0]!.ok).toBe(true);
    expect(cases[1]!.ok).toBe(true);
    expect(cases[1]!.caught_codes).toContain('GR-PLANTED-BUG');
    expect(cases[1]!.caught_codes).toContain('JSON-VERDICT-FAIL');
  });

  test('fails closed (exit 1) when rubber-stamp grader misses a planted-broken mutation', () => {
    const dir = freshDir('custom-missed');
    const goodPath = join(dir, 'good.txt');
    const brokenPath = join(dir, 'broken.txt');
    writeFileSync(goodPath, 'good');
    writeFileSync(brokenPath, 'broken');

    const r = runBun([
      SELFTEST_CLI,
      '--cmd',
      'true',
      '--good',
      goodPath,
      '--broken',
      brokenPath,
      '--json',
    ]);
    expect(r.status).toBe(1);
    const report = SelftestReportSchema.parse(JSON.parse(r.stdout));
    expect(report.verdict).toBe('fail');
    expect(report.summary.clean_baselines_passed).toBe(1);
    expect(report.summary.mutations_caught).toBe(0);
    expect(report.summary.mutations_total).toBe(1);
    const brokenCase = report.cases.find((c) => c.kind === 'planted_mutation')!;
    expect(brokenCase.ok).toBe(false);
    expect(brokenCase.detail).toContain('MISSED MUTATION');
  });

  test('fails closed (exit 1) when grader rejects the known-good baseline', () => {
    const dir = freshDir('custom-false-pos');
    const goodPath = join(dir, 'good.txt');
    const brokenPath = join(dir, 'broken.txt');
    writeFileSync(goodPath, 'good');
    writeFileSync(brokenPath, 'broken');

    const r = runBun([
      SELFTEST_CLI,
      '--cmd',
      'false',
      '--good',
      goodPath,
      '--broken',
      brokenPath,
      '--json',
    ]);
    expect(r.status).toBe(1);
    const report = SelftestReportSchema.parse(JSON.parse(r.stdout));
    expect(report.verdict).toBe('fail');
    expect(report.summary.clean_baselines_passed).toBe(0);
    expect(report.summary.mutations_caught).toBe(1);
  });

  test('does not count grader timeout as a caught mutation and strips API keys from keyless child env', async () => {
    const dir = freshDir('custom-timeout-env');
    const goodPath = join(dir, 'good.txt');
    const brokenPath = join(dir, 'broken.txt');
    const envChecker = join(dir, 'check-env.ts');
    writeFileSync(goodPath, 'good');
    writeFileSync(brokenPath, 'broken');
    writeFileSync(
      envChecker,
      `import { readFileSync } from 'node:fs';
if (process.env.OPENAI_API_KEY) { console.error('LEAKED'); process.exit(9); }
const body = readFileSync(process.argv[2]!, 'utf8').trim();
process.exit(body === 'good' ? 0 : 1);
`,
    );

    const envRes = runBun(
      [SELFTEST_CLI, '--cmd', `${process.execPath} "${envChecker}"`, '--good', goodPath, '--broken', brokenPath, '--json'],
      { OPENAI_API_KEY: 'synthetic-sentinel-not-a-key' },
    );
    expect(envRes.status).toBe(0);

    const slowScript = join(dir, 'slow.ts');
    writeFileSync(
      slowScript,
      `import { readFileSync } from 'node:fs';
const body = readFileSync(process.argv[2]!, 'utf8').trim();
if (body === 'good') process.exit(0);
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);
`,
    );
    const timeoutReport = await runEvalSelftest({
      custom: {
        cmd: `${process.execPath} "${slowScript}"`,
        goodPath,
        brokenPaths: [brokenPath],
        timeoutMs: 150,
      },
    });
    expect(timeoutReport.verdict).toBe('fail');
    const brokenCase = timeoutReport.cases.find((c) => c.kind === 'planted_mutation')!;
    expect(brokenCase.ok).toBe(false);
    expect(brokenCase.caught_codes).toContain('CMD-TIMEOUT');
  });

  test('does not leak expected good/broken role to grader env and kills child process group on timeout', async () => {
    const dir = freshDir('custom-no-role-pgkill');
    const goodPath = join(dir, 'fixture-a.txt');
    const brokenPath = join(dir, 'fixture-b.txt');
    const pidFile = join(dir, 'child.pid');
    // Identical fixtures: a grader trying to read EVAL_SELFTEST_ROLE or EVAL_CANDIDATE_PATH must NOT get an answer key.
    writeFileSync(goodPath, 'identical');
    writeFileSync(brokenPath, 'identical');
    const envSpy = join(dir, 'spy.ts');
    writeFileSync(
      envSpy,
      `if (process.env.EVAL_SELFTEST_ROLE || process.env.EVAL_CANDIDATE_PATH) process.exit(99);
process.exit(0);
`,
    );
    const spyReport = await runEvalSelftest({
      custom: { cmd: `${process.execPath} "${envSpy}"`, goodPath, brokenPaths: [brokenPath] },
    });
    // Good exits 0 (env vars absent), broken also exits 0 (identical file, no leaked role) -> missed mutation fails closed.
    expect(spyReport.verdict).toBe('fail');
    expect(spyReport.summary.clean_baselines_passed).toBe(1);
    expect(spyReport.summary.mutations_caught).toBe(0);

    const isPidRunning = (pid: number): boolean => {
      try {
        process.kill(pid, 0);
      } catch {
        return false;
      }
      // On Linux, a SIGKILLed process awaiting parent waitpid appears as zombie ('Z') briefly; treat 'Z' as dead.
      try {
        const statText = readFileSync(`/proc/${pid}/stat`, 'utf8');
        const closeParen = statText.lastIndexOf(')');
        if (closeParen !== -1 && statText.slice(closeParen + 2, closeParen + 3) === 'Z') {
          return false;
        }
      } catch {
        return false;
      }
      return true;
    };

    // Timeout must kill detached child process group so background grandchildren are not left orphaned.
    const slowCmd = `sh -c 'if [ "$(cat "$1")" = "good" ]; then exit 0; fi; sleep 10 & echo $! > "${pidFile}.tmp" && mv "${pidFile}.tmp" "${pidFile}"; wait' _ {path}`;
    writeFileSync(goodPath, 'good');
    writeFileSync(brokenPath, 'broken');
    const timeoutCases = await runCommandGraderSelftest({
      cmd: slowCmd,
      goodPath,
      brokenPaths: [brokenPath],
      timeoutMs: 350,
    });
    expect(timeoutCases[0]!.ok).toBe(true);
    expect(timeoutCases[1]!.ok).toBe(false);
    expect(timeoutCases[1]!.caught_codes).toContain('CMD-TIMEOUT');
    expect(existsSync(pidFile)).toBe(true);
    const spawnedPid = Number(readFileSync(pidFile, 'utf8').trim());
    expect(Number.isInteger(spawnedPid) && spawnedPid > 0).toBe(true);
    let alive = true;
    for (let attempt = 0; attempt < 25; attempt++) {
      if (!isPidRunning(spawnedPid)) {
        alive = false;
        break;
      }
      // gstack-timing-ok: bounded poll waiting for OS kernel to reap SIGKILLed process group
      await Bun.sleep(25);
    }
    expect(alive).toBe(false);

    // If a grader spawns a detached setsid grandchild holding stdio open, timeout must settle promptly AND reap it.
    const hasSetsid = spawnSync('sh', ['-c', 'command -v setsid >/dev/null 2>&1']).status === 0;
    if (hasSetsid) {
      const setsidPidFile = join(dir, 'setsid.pid');
      const setsidCmd = `sh -c 'if [ "$(cat "$1")" = "good" ]; then exit 0; fi; setsid sleep 15 & echo $! > "${setsidPidFile}.tmp" && mv "${setsidPidFile}.tmp" "${setsidPidFile}"; sleep 15' _ {path}`;
      const t0 = performance.now();
      const setsidCases = await runCommandGraderSelftest({
        cmd: setsidCmd,
        goodPath,
        brokenPaths: [brokenPath],
        timeoutMs: 350,
      });
      const elapsed = performance.now() - t0;
      expect(setsidCases[0]!.ok).toBe(true);
      expect(setsidCases[1]!.ok).toBe(false);
      expect(setsidCases[1]!.caught_codes).toContain('CMD-TIMEOUT');
      // gstack-timing-ok: verifies prompt timeout settlement rather than waiting for 15s child sleep
      expect(elapsed).toBeLessThan(2000);
      if (process.platform === 'linux' && existsSync(setsidPidFile)) {
        const sidPid = Number(readFileSync(setsidPidFile, 'utf8').trim());
        expect(Number.isInteger(sidPid) && sidPid > 0).toBe(true);
        let sidAlive = true;
        for (let attempt = 0; attempt < 25; attempt++) {
          if (!isPidRunning(sidPid)) {
            sidAlive = false;
            break;
          }
          // gstack-timing-ok: bounded poll waiting for OS kernel to reap SIGKILLed setsid worker
          await Bun.sleep(25);
        }
        expect(sidAlive).toBe(false);
      }
    }
  });

  test('never counts exit-2 usage errors, signal-crash exits (>=128), or output overflows as caught mutations; enforces --expect-code', async () => {
    const dir = freshDir('custom-crash-usage-cap');
    const goodPath = join(dir, 'good.txt');
    const brokenPath = join(dir, 'broken.txt');
    writeFileSync(goodPath, 'good');
    writeFileSync(brokenPath, 'broken');

    // 1. Bare exit 2 (CLI usage error without structured JSON fail verdict) must NOT count as caught.
    const usageCases = await runCommandGraderSelftest({
      cmd: 'sh -c \'if [ "$(cat "$1")" = "good" ]; then exit 0; else echo "bad flag" >&2; exit 2; fi\' _ {path}',
      goodPath,
      brokenPaths: [brokenPath],
    });
    expect(usageCases[0]!.ok).toBe(true);
    expect(usageCases[1]!.ok).toBe(false);
    expect(usageCases[1]!.caught_codes).toContain('CMD-USAGE-ERROR');

    // 2. Exit 139 (SIGSEGV shell signal-crash status >= 128) must NOT count as caught.
    const crashCases = await runCommandGraderSelftest({
      cmd: 'sh -c \'if [ "$(cat "$1")" = "good" ]; then exit 0; else exit 139; fi\' _ {path}',
      goodPath,
      brokenPaths: [brokenPath],
    });
    expect(crashCases[0]!.ok).toBe(true);
    expect(crashCases[1]!.ok).toBe(false);
    expect(crashCases[1]!.caught_codes).toContain('CMD-CRASH');

    // 2b. Contradictory JSON pass verdict + non-zero exit status is an execution failure, never a caught mutation.
    const contraCases = await runCommandGraderSelftest({
      cmd: 'sh -c \'if [ "$(cat "$1")" = "good" ]; then echo "{\\"verdict\\":\\"pass\\"}"; exit 0; else echo "{\\"verdict\\":\\"pass\\"}"; exit 73; fi\' _ {path}',
      goodPath,
      brokenPaths: [brokenPath],
    });
    expect(contraCases[0]!.ok).toBe(true);
    expect(contraCases[1]!.ok).toBe(false);
    expect(contraCases[1]!.caught_codes).toContain('CMD-CONTRADICTORY-EXIT');

    // 2c. Uncaught runtime exception (e.g. TypeError exiting 1 without structured fail verdict) must NOT count as caught.
    const crashyGrader = join(dir, 'crashy.ts');
    writeFileSync(
      crashyGrader,
      [
        "import { readFileSync } from 'node:fs';",
        "const text = readFileSync(process.argv[2]!, 'utf8').trim();",
        "if (text === 'good') process.exit(0);",
        "const obj: any = {};",
        "console.log(obj.missing.length);",
      ].join('\n') + '\n',
    );
    const uncaughtCases = await runCommandGraderSelftest({
      cmd: `${process.execPath} "${crashyGrader}"`,
      goodPath,
      brokenPaths: [brokenPath],
    });
    expect(uncaughtCases[0]!.ok).toBe(true);
    expect(uncaughtCases[1]!.ok).toBe(false);
    expect(uncaughtCases[1]!.caught_codes).toContain('CMD-UNCAUGHT-EXCEPTION');

    // Plain `throw new Error(...)` in Bun prints lowercase `error:` + stack trace and must also be caught as CMD-UNCAUGHT-EXCEPTION.
    const plainErrGrader = join(dir, 'plain-err.ts');
    writeFileSync(
      plainErrGrader,
      [
        "import { readFileSync } from 'node:fs';",
        "if (readFileSync(process.argv[2]!, 'utf8').trim() === 'good') process.exit(0);",
        "throw new Error('boom');",
      ].join('\n') + '\n',
    );
    const plainErrCases = await runCommandGraderSelftest({
      cmd: `${process.execPath} "${plainErrGrader}"`,
      goodPath,
      brokenPaths: [brokenPath],
    });
    expect(plainErrCases[0]!.ok).toBe(true);
    expect(plainErrCases[1]!.ok).toBe(false);
    expect(plainErrCases[1]!.caught_codes).toContain('CMD-UNCAUGHT-EXCEPTION');

    // 2d. Bun grader must NOT auto-load credentials from a .env file sitting in cwd.
    const dotenvDir = freshDir('custom-dotenv-cwd');
    writeFileSync(join(dotenvDir, '.env'), 'OPENAI_API_KEY=synthetic-dotenv-sentinel\n');
    const dotenvChecker = join(dotenvDir, 'check-dotenv.ts');
    writeFileSync(
      dotenvChecker,
      [
        "import { readFileSync } from 'node:fs';",
        "if (process.env.OPENAI_API_KEY) { console.error('DOTENV_LEAKED'); process.exit(9); }",
        "process.exit(readFileSync(process.argv[2]!, 'utf8').trim() === 'good' ? 0 : 1);",
      ].join('\n') + '\n',
    );
    const dotenvCases = await runCommandGraderSelftest({
      cmd: `bun "${dotenvChecker}"`,
      goodPath,
      brokenPaths: [brokenPath],
      cwd: dotenvDir,
    });
    expect(dotenvCases[0]!.ok).toBe(true);
    expect(dotenvCases[1]!.ok).toBe(true);

    // 3. Output exceeding maxOutputBytes fails closed with CMD-OUTPUT-LIMIT instead of buffering unbounded RAM.
    const floodScript = join(dir, 'flood.ts');
    writeFileSync(
      floodScript,
      [
        "import { readFileSync } from 'node:fs';",
        "if (readFileSync(process.argv[2]!, 'utf8').trim() === 'good') process.exit(0);",
        "process.stdout.write('x'.repeat(20_000));",
        "process.exit(1);",
      ].join('\n') + '\n',
    );
    const floodCases = await runCommandGraderSelftest({
      cmd: `${process.execPath} "${floodScript}"`,
      goodPath,
      brokenPaths: [brokenPath],
      maxOutputBytes: 4096,
    });
    expect(floodCases[0]!.ok).toBe(true);
    expect(floodCases[1]!.ok).toBe(false);
    expect(floodCases[1]!.caught_codes).toContain('CMD-OUTPUT-LIMIT');

    // 4. --expect-code requires the broken fixture to emit a matching failure code (passes on match, fails on mismatch).
    const codedGrader = join(dir, 'coded.ts');
    writeFileSync(
      codedGrader,
      [
        "import { readFileSync } from 'node:fs';",
        "if (readFileSync(process.argv[2]!, 'utf8').trim() === 'good') {",
        "  console.log(JSON.stringify({ verdict: 'pass', codes: [] }));",
        "  process.exit(0);",
        "}",
        "console.log(JSON.stringify({ verdict: 'fail', codes: ['GR-WRONG-ANSWER'] }));",
        "process.exit(1);",
      ].join('\n') + '\n',
    );
    const matchRes = runBun([
      SELFTEST_CLI,
      '--cmd',
      `${process.execPath} "${codedGrader}"`,
      '--good',
      goodPath,
      '--broken',
      brokenPath,
      '--expect-code',
      'GR-WRONG-ANSWER',
      '--json',
    ]);
    expect(matchRes.status).toBe(0);

    const mismatchRes = runBun([
      SELFTEST_CLI,
      '--cmd',
      `${process.execPath} "${codedGrader}"`,
      '--good',
      goodPath,
      '--broken',
      brokenPath,
      '--expect-code',
      'GR-DIFFERENT-CODE',
      '--json',
    ]);
    expect(mismatchRes.status).toBe(1);
    const mismatchReport = SelftestReportSchema.parse(JSON.parse(mismatchRes.stdout));
    expect(mismatchReport.cases[1]!.ok).toBe(false);
    expect(mismatchReport.cases[1]!.expected_codes).toEqual(['GR-DIFFERENT-CODE']);
  });

  test('CLI exits 2 on missing fixture path, incomplete custom-cmd flags, or --out aliasing a fixture', () => {
    const r1 = runBun([SELFTEST_CLI, '--cmd', 'true', '--good', '/nonexistent/good.json']);
    expect(r1.status).toBe(2);
    const r2 = runBun([SELFTEST_CLI, '--cmd', 'true', '--good', '/nonexistent/good.json', '--broken', '/nonexistent/broken.json']);
    expect(r2.status).toBe(2);

    const dir = freshDir('selftest-out-alias');
    const goodPath = join(dir, 'good.txt');
    const brokenPath = join(dir, 'broken.txt');
    writeFileSync(goodPath, 'good-original');
    writeFileSync(brokenPath, 'broken-original');
    const rAlias = runBun([
      SELFTEST_CLI,
      '--cmd',
      'true',
      '--good',
      goodPath,
      '--broken',
      brokenPath,
      '--out',
      goodPath,
    ]);
    expect(rAlias.status).toBe(2);
    expect(readFileSync(goodPath, 'utf8')).toBe('good-original');
  });
});

// ====================================================================================================================
// 2. A/A noise-floor preflight
// ====================================================================================================================

function makeAaObs(
  tasks: number,
  reps: number,
  scoreFn: (taskIdx: number, repIdx: number) => number,
  cell?: string,
): AaObservation[] {
  const out: AaObservation[] = [];
  for (let t = 0; t < tasks; t++) {
    const task = `task-${String(t + 1).padStart(3, '0')}`;
    for (let r = 0; r < reps; r++) {
      out.push({
        task,
        cluster: task,
        ...(cell ? { cell } : {}),
        repetition: r + 1,
        score: scoreFn(t, r),
        excluded: false,
      });
    }
  }
  return out;
}

describe('eval-rigor aa-preflight: noise-floor gating and statistical edge cases', () => {
  test('passes cleanly when empirical A/A 95% null half-width is within preregistered MDD', () => {
    // 60 tasks x 6 reps: mostly deterministic (0 or 1), only 12 tasks have mild 5/6 vs 1/6 jitter -> small half-width
    const rows = makeAaObs(60, 6, (t, r) => {
      if (t < 12) return r === 0 ? 0 : 1;
      return t % 2 === 0 ? 1 : 0;
    });
    const dir = freshDir('aa-pass');
    const jsonlPath = join(dir, 'trials.jsonl');
    writeFileSync(
      jsonlPath,
      rows.map((row) => JSON.stringify({ task: row.task, repetition: row.repetition, passed: row.score === 1 })).join('\n') + '\n',
    );

    const r = runBun([AA_CLI, '--input', jsonlPath, '--mdd', '10', '--alpha', '0.05', '--seed', '42', '--json']);
    expect(r.status).toBe(0);
    const report = AaPreflightReportSchema.parse(JSON.parse(r.stdout));
    expect(report.schema).toBe(AA_PREFLIGHT_SCHEMA);
    expect(report.status).toBe('pass');
    expect(report.mode).toBe('paired');
    expect(report.units).toBe('points');
    expect(report.n_clusters).toBe(60);
    expect(report.n_eligible_clusters).toBe(60);
    expect(report.within_task_sd).not.toBeNull();
    expect(report.within_task_sd!).toBeGreaterThan(0);
    expect(report.null_diff_half_width!).toBeLessThanOrEqual(10);
    expect(report.effective_mde!).toBeGreaterThan(0);
    expect(report.zero_variance).toBe(false);
    expect(report.reasons).toEqual([]);
  });

  test('fails closed (exit 1) when noisy same-arm replicates exceed preregistered MDD', () => {
    // 20 tasks x 4 reps, every task splits 2 passes / 2 fails (max Bernoulli variance p=0.5) -> 95% half-width ~ 22 pts > 10 pts
    const rows = makeAaObs(20, 4, (_t, r) => (r % 2 === 0 ? 1 : 0));
    const dir = freshDir('aa-noisy-fail');
    const jsonPath = join(dir, 'trials.json');
    writeFileSync(jsonPath, JSON.stringify({ trials: rows }));

    const r = runBun([AA_CLI, '--input', jsonPath, '--mdd', '10', '--alpha', '0.05', '--seed', '123', '--json']);
    expect(r.status).toBe(1);
    const report = AaPreflightReportSchema.parse(JSON.parse(r.stdout));
    expect(report.status).toBe('fail');
    expect(report.within_task_sd!).toBeGreaterThan(50);
    expect(report.null_diff_half_width!).toBeGreaterThan(10);
    expect(report.reasons.some((msg) => msg.includes('noise_floor_exceeds_mdd'))).toBe(true);
    expect(report.estimated_clusters_for_null_floor!).toBeGreaterThan(20);
    expect(report.estimated_clusters_for_mde!).toBeGreaterThan(report.estimated_clusters_for_null_floor!);
  });

  test('is deterministic for a fixed seed and invariant to input row order', () => {
    const rows = makeAaObs(24, 4, (t, r) => ((t + r) % 2 === 0 ? 1 : 0));
    const reversed = [...rows].reverse();
    const a = runAaPreflight(rows, { mdd: 15, seed: 999, draws: 1000 });
    const b = runAaPreflight(reversed, { mdd: 15, seed: 999, draws: 1000 });
    expect(a).toEqual(b);
  });

  test('handles zero variance cleanly and warns on ceiling/floor saturation', () => {
    // Mixed 50% easy / 50% hard tasks, zero within-task jitter -> passes without ceiling warning
    const mixedZero = makeAaObs(10, 4, (t) => (t < 5 ? 1 : 0));
    const repMixed = runAaPreflight(mixedZero, { mdd: 5, seed: 7 });
    expect(repMixed.status).toBe('pass');
    expect(repMixed.zero_variance).toBe(true);
    expect(repMixed.within_task_sd).toBe(0);
    expect(repMixed.null_diff_half_width).toBe(0);
    expect(repMixed.null_diff_ci).toEqual([0, 0]);
    expect(repMixed.effective_mde).toBe(0);
    expect(repMixed.warnings.some((w) => w.includes('0% or 100%'))).toBe(false);

    // All 100% passes -> passes noise floor with ceiling headroom warning
    const ceilingZero = makeAaObs(10, 4, () => 1);
    const repCeil = runAaPreflight(ceilingZero, { mdd: 5, seed: 7 });
    expect(repCeil.status).toBe('pass');
    expect(repCeil.zero_variance).toBe(true);
    expect(repCeil.warnings.some((w) => w.includes('0% or 100%'))).toBe(true);
  });

  test('distinguishes paired vs unpaired clusters on heterogeneous tasks', () => {
    // 20 tasks: 10 always-pass (1) and 10 always-fail (0), 4 reps each.
    // Paired mode cancels between-task difficulty -> half-width = 0 (pass).
    // Unpaired mode splits clusters into two halves -> large between-cluster variance -> half-width >> 10 (fail).
    const rows = makeAaObs(20, 4, (t) => (t < 10 ? 1 : 0));
    const paired = runAaPreflight(rows, { mdd: 10, mode: 'paired', seed: 2026 });
    const unpaired = runAaPreflight(rows, { mdd: 10, mode: 'unpaired', seed: 2026 });

    expect(paired.status).toBe('pass');
    expect(paired.null_diff_half_width).toBe(0);
    expect(paired.between_cluster_sd!).toBeGreaterThan(45);

    expect(unpaired.status).toBe('fail');
    expect(unpaired.null_diff_half_width!).toBeGreaterThan(20);
    expect(unpaired.reasons.some((r) => r.includes('noise_floor_exceeds_mdd'))).toBe(true);

    // Unpaired mode also supports single-replicate homogeneous tasks cleanly
    const singleRepLowVar = makeAaObs(20, 1, (t) => (t % 2 === 0 ? 0.51 : 0.49));
    const unpairedPass = runAaPreflight(singleRepLowVar, { mdd: 5, mode: 'unpaired', seed: 2026 });
    expect(unpairedPass.status).toBe('pass');
    expect(unpairedPass.within_task_sd).toBeNull();
    expect(unpairedPass.null_diff_half_width!).toBeLessThanOrEqual(5);

    // Unpaired mode fails closed with < 4 clusters
    const tooFewUnpaired = makeAaObs(3, 2, (t) => t / 3);
    const unpairedFail = runAaPreflight(tooFewUnpaired, { mdd: 50, mode: 'unpaired', seed: 2026 });
    expect(unpairedFail.status).toBe('fail');
    expect(unpairedFail.reasons.some((r) => r.includes('insufficient_clusters'))).toBe(true);
  });

  test('fails closed on insufficient replicates, insufficient clusters, and --strict-replicates', () => {
    const oneRepEach = makeAaObs(10, 1, (t) => (t % 2 === 0 ? 1 : 0));
    const res1 = runAaPreflight(oneRepEach, { mdd: 10, mode: 'paired' });
    expect(res1.status).toBe('fail');
    expect(res1.reasons.some((r) => r.includes('insufficient_replicates'))).toBe(true);

    const oneCluster = makeAaObs(1, 6, (_t, r) => (r % 2 === 0 ? 1 : 0));
    const res2 = runAaPreflight(oneCluster, { mdd: 50, mode: 'paired' });
    expect(res2.status).toBe('fail');
    expect(res2.reasons.some((r) => r.includes('insufficient_clusters'))).toBe(true);

    // Mixed: 6 tasks with 4 reps + 1 task with 1 rep -> warns by default, fails under strictReplicates
    const partial = [
      ...makeAaObs(6, 4, () => 1),
      { task: 'task-orphan', cluster: 'task-orphan', repetition: 1, score: 1, excluded: false },
    ];
    const lenient = runAaPreflight(partial, { mdd: 10 });
    expect(lenient.status).toBe('pass');
    expect(lenient.dropped_single_rep_tasks).toBe(1);
    expect(lenient.warnings.length).toBeGreaterThan(0);

    const strict = runAaPreflight(partial, { mdd: 10, strictReplicates: true });
    expect(strict.status).toBe('fail');
    expect(strict.reasons.some((r) => r.includes('incomplete_replicates'))).toBe(true);
  });

  test('rejects NaN, non-finite, missing, out-of-range scores, mixed cells, and sealed manifests fail-closed', () => {
    expect(() => normalizeAaRow({ task: 't1', score: Number.NaN })).toThrow(/non-finite/i);
    expect(() => normalizeAaRow({ task: 't1', score: Number.POSITIVE_INFINITY })).toThrow(/non-finite/i);
    expect(() => normalizeAaRow({ task: 't1', score: 'NaN' })).toThrow(/finite number/i);
    expect(() => normalizeAaRow({ task: 't1', score: null })).toThrow(/finite number/i);
    expect(() => normalizeAaRow({ task: 't1' })).toThrow(/must provide score/i);
    expect(() => normalizeAaRow({ task: 't1', score: 42 }, { units: 'points' })).toThrow(/outside \[0, 1\]/i);

    // Programmatic NaN in runAaPreflight fails closed too
    const badObs: AaObservation[] = [
      { task: 't1', cluster: 't1', score: Number.NaN, excluded: false },
      { task: 't1', cluster: 't1', score: 1, excluded: false },
    ];
    expect(() => runAaPreflight(badObs, { mdd: 10 })).toThrow(/non-finite/i);

    // Raw units mode accepts scores outside [0, 1]
    const rawRows = makeAaObs(12, 4, (t, r) => 50 + (t % 3) + (r % 2 === 0 ? 0.5 : -0.5));
    const rawRes = runAaPreflight(rawRows, { mdd: 5, units: 'raw', seed: 11 });
    expect(rawRes.status).toBe('pass');
    expect(rawRes.units).toBe('raw');
    expect(rawRes.null_diff_half_width!).toBeLessThan(5);

    // Multi-cell input without --cell refuses to mix arms; with --cell succeeds
    const twoArms = [
      ...makeAaObs(8, 4, () => 1, 'arm-a'),
      ...makeAaObs(8, 4, () => 0, 'arm-b'),
    ];
    expect(() => runAaPreflight(twoArms, { mdd: 10 })).toThrow(/multiple cells\/arms/i);
    const filtered = runAaPreflight(twoArms, { mdd: 10, cell: 'arm-a' });
    expect(filtered.status).toBe('pass');
    expect(filtered.cell).toBe('arm-a');

    // Exclusions vs mandatory failures
    const exclRow = normalizeAaRow({ task: 't1', termination: 'model_error' });
    expect(exclRow.excluded).toBe(true);
    expect(exclRow.score).toBeNull();
    const harnessErrRow = normalizeAaRow({ task: 't1', termination: 'harness_error', passed: true });
    expect(harnessErrRow.excluded).toBe(false);
    expect(harnessErrRow.score).toBe(0);

    // Duplicate trial_id rows fail closed (prevents inflated replicate counts from shrinking A/A half-width)
    const dupRows = [0, 1].flatMap((t) =>
      [0, 1].map((r) => normalizeAaRow({ trial_id: `t${t}-r${r}`, task: `task-${t}`, cell: 'arm-a', passed: (t + r) % 2 === 0 })),
    );
    expect(() => runAaPreflight([...dupRows, ...dupRows], { mdd: 40 })).toThrow(/duplicate trial_id/i);
    const dupFile = join(freshDir('aa-dup'), 'dup.jsonl');
    writeFileSync(dupFile, [...dupRows, ...dupRows].map((row) => JSON.stringify(row)).join('\n') + '\n');
    expect(runBun([AA_CLI, '--input', dupFile, '--mdd', '40']).status).toBe(2);

    // CLI exits 2 on NaN/null score file and on sealed sibling manifest
    const dir = freshDir('aa-invalid');
    const badFile = join(dir, 'bad.jsonl');
    writeFileSync(badFile, '{"task":"t1","score":null}\n');
    const rBad = runBun([AA_CLI, '--input', badFile, '--mdd', '10']);
    expect(rBad.status).toBe(2);

    const sealedDir = freshDir('aa-sealed');
    writeFileSync(join(sealedDir, 'manifest.json'), JSON.stringify({ split: 'heldout', sealed: true }));
    const sealedTrials = join(sealedDir, 'trials.jsonl');
    writeFileSync(sealedTrials, '{"task":"t1","passed":true}\n');
    expect(() => loadAaObservations(sealedTrials)).toThrow(/sealed|heldout/i);

    // Passing a separate clean --manifest must NOT bypass the sibling sealed manifest check
    const cleanManifest = join(dir, 'clean-manifest.json');
    writeFileSync(cleanManifest, JSON.stringify({ split: 'dev', sealed: false }));
    expect(() => loadAaObservations(sealedTrials, { manifestPath: cleanManifest })).toThrow(/sealed|heldout/i);

    // Non-object manifest JSON (e.g. array) must fail closed
    const badManifest = join(dir, 'bad-manifest.json');
    writeFileSync(badManifest, '["not","an","object"]');
    const okTrials = join(dir, 'ok-trials.jsonl');
    writeFileSync(okTrials, '{"task":"t1","passed":true}\n');
    expect(() => loadAaObservations(okTrials, { manifestPath: badManifest })).toThrow(/invalid manifest/i);

    // Mixed labeled + unlabeled cells must fail closed without --cell
    const mixedLabeledUnlabeled = [
      ...makeAaObs(4, 4, () => 1, 'arm-a'),
      ...makeAaObs(4, 4, () => 0),
    ];
    expect(() => runAaPreflight(mixedLabeledUnlabeled, { mdd: 10 })).toThrow(/unlabeled/i);

    // Duplicate explicit repetition without trial_id must fail closed
    const dupRep = [
      { task: 't1', cluster: 'c1', repetition: 1, score: 1, excluded: false },
      { task: 't1', cluster: 'c1', repetition: 1, score: 1, excluded: false },
      { task: 't1', cluster: 'c1', repetition: 2, score: 0, excluded: false },
      { task: 't2', cluster: 'c2', repetition: 1, score: 1, excluded: false },
      { task: 't2', cluster: 'c2', repetition: 2, score: 0, excluded: false },
    ];
    expect(() => runAaPreflight(dupRep, { mdd: 50 })).toThrow(/duplicate repetition/i);

    // CLI refuses --out aliasing --input or sibling manifest.json (preserves evidence untouched)
    const aliasDir = freshDir('aa-out-alias');
    const aliasInput = join(aliasDir, 'trials.jsonl');
    const aliasManifest = join(aliasDir, 'manifest.json');
    const inputBody = makeAaObs(4, 4, () => 1).map((row) => JSON.stringify(row)).join('\n') + '\n';
    writeFileSync(aliasInput, inputBody);
    writeFileSync(aliasManifest, '{"split":"dev"}\n');
    expect(runBun([AA_CLI, '--input', aliasInput, '--mdd', '10', '--out', aliasInput]).status).toBe(2);
    expect(readFileSync(aliasInput, 'utf8')).toBe(inputBody);
    expect(runBun([AA_CLI, '--input', aliasInput, '--mdd', '10', '--out', aliasManifest]).status).toBe(2);
    expect(readFileSync(aliasManifest, 'utf8')).toBe('{"split":"dev"}\n');
  });

  test('preserves cluster-level correlation in paired mode for multi-task clusters instead of averaging tasks independently', () => {
    // 2 multi-task clusters x 20 tasks x 4 reps: every task in a cluster succeeds/fails together per repetition.
    // Independent per-task shuffling would falsely shrink half-width below 20 pts; cluster-preserving splits report large half-width.
    const correlated: AaObservation[] = [];
    for (let c = 0; c < 2; c++) {
      for (let t = 0; t < 20; t++) {
        for (let r = 1; r <= 4; r++) {
          correlated.push({
            task: `c${c}-t${t}`,
            cluster: `cluster-${c}`,
            repetition: r,
            score: r <= 2 ? 0 : 1,
            excluded: false,
          });
        }
      }
    }
    const report = runAaPreflight(correlated, { mdd: 20, alpha: 0.05, seed: 2026, draws: 1000 });
    expect(report.status).toBe('fail');
    expect(report.n_eligible_clusters).toBe(2);
    expect(report.null_diff_half_width!).toBeGreaterThan(50);
    expect(report.reasons.some((r) => r.includes('noise_floor_exceeds_mdd'))).toBe(true);

    // Multi-task clusters without explicit repetition must fail closed rather than relying on row arrival order.
    const noRepMultiTask: AaObservation[] = [
      { task: 'c0-t0', cluster: 'c0', score: 0, excluded: false },
      { task: 'c0-t0', cluster: 'c0', score: 1, excluded: false },
      { task: 'c0-t1', cluster: 'c0', score: 0, excluded: false },
      { task: 'c0-t1', cluster: 'c0', score: 1, excluded: false },
      { task: 'c1-t0', cluster: 'c1', score: 0, excluded: false },
      { task: 'c1-t0', cluster: 'c1', score: 1, excluded: false },
    ];
    expect(() => runAaPreflight(noRepMultiTask, { mdd: 20 })).toThrow(/explicit repetition/i);
  });

  test('checks symlink target sealed manifests, rejects mixed model/harness or task-cluster splits, and scales raw MDD tolerance', () => {
    // Symlinked input file into a sealed held-out directory must still be refused before reading rows.
    const sealedRealDir = freshDir('aa-sealed-real');
    const linkHolderDir = freshDir('aa-sealed-link');
    writeFileSync(join(sealedRealDir, 'manifest.json'), JSON.stringify({ split: 'heldout', sealed: true }));
    const realTrials = join(sealedRealDir, 'trials.jsonl');
    writeFileSync(realTrials, '{"task":"secret-task","passed":true}\n');
    const linkedTrials = join(linkHolderDir, 'alias.jsonl');
    symlinkSync(realTrials, linkedTrials);
    expect(() => loadAaObservations(linkedTrials)).toThrow(/sealed|heldout/i);

    // Mixed models or mixed harnesses without cell separation must fail closed.
    const mixedModels: AaObservation[] = [
      { task: 't1', cluster: 't1', model: 'model-a', repetition: 1, score: 1, excluded: false },
      { task: 't1', cluster: 't1', model: 'model-b', repetition: 2, score: 1, excluded: false },
      { task: 't2', cluster: 't2', model: 'model-a', repetition: 1, score: 0, excluded: false },
      { task: 't2', cluster: 't2', model: 'model-b', repetition: 2, score: 0, excluded: false },
    ];
    expect(() => runAaPreflight(mixedModels, { mdd: 10 })).toThrow(/multiple models/i);

    const mixedHarnesses: AaObservation[] = [
      { task: 't1', cluster: 't1', harness: 'h-a', repetition: 1, score: 1, excluded: false },
      { task: 't1', cluster: 't1', harness: 'h-b', repetition: 2, score: 1, excluded: false },
      { task: 't2', cluster: 't2', harness: 'h-a', repetition: 1, score: 0, excluded: false },
      { task: 't2', cluster: 't2', harness: 'h-b', repetition: 2, score: 0, excluded: false },
    ];
    expect(() => runAaPreflight(mixedHarnesses, { mdd: 10 })).toThrow(/multiple harnesses/i);

    // Rows carrying both task and id must preserve id as trial_id (matching lane-matrix) and reject duplicates.
    const idAliased = [
      normalizeAaRow({ id: 'tr-1', task: 't1', passed: true }),
      normalizeAaRow({ id: 'tr-1', task: 't1', passed: true }),
      normalizeAaRow({ id: 'tr-2', task: 't2', passed: false }),
      normalizeAaRow({ id: 'tr-2', task: 't2', passed: false }),
    ];
    expect(idAliased[0]!.trial_id).toBe('tr-1');
    expect(() => runAaPreflight(idAliased, { mdd: 10, strictReplicates: true })).toThrow(/duplicate trial_id/i);

    // Rows sharing cell but carrying different arm values must fail closed without --arm.
    const cellWithTwoArms = [
      normalizeAaRow({ task: 't1', cell: 'c1', arm: 'a', repetition: 1, passed: true }),
      normalizeAaRow({ task: 't1', cell: 'c1', arm: 'b', repetition: 2, passed: true }),
      normalizeAaRow({ task: 't2', cell: 'c1', arm: 'a', repetition: 1, passed: false }),
      normalizeAaRow({ task: 't2', cell: 'c1', arm: 'b', repetition: 2, passed: false }),
    ];
    expect(() => runAaPreflight(cellWithTwoArms, { mdd: 10 })).toThrow(/multiple arms/i);

    // Same task assigned to two different clusters must fail closed.
    const splitCluster: AaObservation[] = [
      { task: 'shared-task', cluster: 'c1', repetition: 1, score: 1, excluded: false },
      { task: 'shared-task', cluster: 'c2', repetition: 2, score: 0, excluded: false },
      { task: 't2', cluster: 'c3', repetition: 1, score: 1, excluded: false },
      { task: 't2', cluster: 'c3', repetition: 2, score: 0, excluded: false },
    ];
    expect(() => runAaPreflight(splitCluster, { mdd: 50, strictReplicates: true })).toThrow(/inconsistent cluster/i);

    // Tiny-scale raw units (e.g. 1e-13 vs mdd 1e-14) must fail closed rather than being masked by a fixed 1e-12 epsilon.
    const tinyRaw = makeAaObs(4, 4, (_t, r) => (r % 2 === 0 ? 0 : 1e-13));
    const tinyReport = runAaPreflight(tinyRaw, { mdd: 1e-14, units: 'raw', seed: 42 });
    expect(tinyReport.status).toBe('fail');
    expect(tinyReport.null_diff_half_width!).toBeGreaterThan(1e-14);

    // Malformed boolean safety flags must fail closed instead of silently coercing to false.
    expect(() => normalizeAaRow({ task: 't1', consent_violation: 'true', passed: true })).toThrow(/consent_violation/i);
    expect(() => normalizeAaRow({ task: 't1', excluded: 'false', passed: true })).toThrow(/excluded/i);

    // --cell filtering skips unscoreable rows (e.g. grade: "n/a") belonging to OTHER cells before scoring.
    const mixedCellDir = freshDir('aa-other-cell-na');
    const mixedCellFile = join(mixedCellDir, 'trials.jsonl');
    writeFileSync(
      mixedCellFile,
      [
        JSON.stringify({ task: 't1', cell: 'good-arm', repetition: 1, grade: 'pass' }),
        JSON.stringify({ task: 't1', cell: 'good-arm', repetition: 2, grade: 'pass' }),
        JSON.stringify({ task: 't2', cell: 'good-arm', repetition: 1, grade: 'fail' }),
        JSON.stringify({ task: 't2', cell: 'good-arm', repetition: 2, grade: 'fail' }),
        JSON.stringify({ task: 't3', cell: 'other-arm', repetition: 1, grade: 'n/a' }),
      ].join('\n') + '\n',
    );
    const filteredCellObs = loadAaObservations(mixedCellFile, { cell: 'good-arm' });
    expect(filteredCellObs.length).toBe(4);
    expect(runAaPreflight(filteredCellObs, { mdd: 10, cell: 'good-arm' }).status).toBe('pass');

    // --strict-replicates must fail closed when a multi-task cluster has disjoint repetition IDs (0 complete paired reps).
    const disjointCluster: AaObservation[] = [
      { task: 'a1', cluster: 'c1', repetition: 1, score: 1, excluded: false },
      { task: 'a1', cluster: 'c1', repetition: 2, score: 1, excluded: false },
      { task: 'b1', cluster: 'c2', repetition: 1, score: 0, excluded: false },
      { task: 'b1', cluster: 'c2', repetition: 2, score: 0, excluded: false },
      { task: 'd1', cluster: 'c3', repetition: 1, score: 1, excluded: false },
      { task: 'd1', cluster: 'c3', repetition: 2, score: 0, excluded: false },
      { task: 'd2', cluster: 'c3', repetition: 3, score: 1, excluded: false },
      { task: 'd2', cluster: 'c3', repetition: 4, score: 0, excluded: false },
    ];
    const strictDisjoint = runAaPreflight(disjointCluster, { mdd: 10, strictReplicates: true });
    expect(strictDisjoint.status).toBe('fail');
    expect(strictDisjoint.reasons.some((r) => r.includes('incomplete_replicates'))).toBe(true);

    // Order-invariant Neumaier sum keeps raw cluster means identical regardless of arrival order even with [1e16, 1, -1e16].
    const ordA: AaObservation[] = [0, 1, 2, 3].flatMap((c) => [
      { task: `t${c}`, cluster: `c${c}`, repetition: 1, score: 1e16, excluded: false },
      { task: `t${c}`, cluster: `c${c}`, repetition: 2, score: 1, excluded: false },
      { task: `t${c}`, cluster: `c${c}`, repetition: 3, score: -1e16, excluded: false },
    ]);
    const ordB: AaObservation[] = [0, 1, 2, 3].flatMap((c) => [
      { task: `t${c}`, cluster: `c${c}`, repetition: 1, score: 1, excluded: false },
      { task: `t${c}`, cluster: `c${c}`, repetition: 2, score: 1e16, excluded: false },
      { task: `t${c}`, cluster: `c${c}`, repetition: 3, score: -1e16, excluded: false },
    ]);
    const repA = runAaPreflight(ordA, { mdd: 0.01, mode: 'unpaired', units: 'raw', seed: 42 });
    const repB = runAaPreflight(ordB, { mdd: 0.01, mode: 'unpaired', units: 'raw', seed: 42 });
    expect(repA.status).toBe('pass');
    expect(repB.status).toBe('pass');
    expect(repA.null_diff_ci).toEqual([0, 0]);
    expect(repB.null_diff_ci).toEqual([0, 0]);
  });
});

// ====================================================================================================================
// 3. Immutable grader/harness SHA-256 lock for R149 hill-climbing loops
// ====================================================================================================================

describe('eval-rigor grader-lock: SHA-256 lock and tamper/symlink-escape detection', () => {
  function makeWorkspace(label: string) {
    const root = freshDir(`lock-root-${label}`);
    const outside = freshDir(`lock-outside-${label}`);
    mkdirSync(join(root, 'graders'), { recursive: true });
    mkdirSync(join(root, 'harnesses', 'alpha'), { recursive: true });
    writeFileSync(join(root, 'graders', 'score.ts'), 'export const score = () => 1;\n');
    writeFileSync(join(root, 'graders', 'rubric.json'), '{"threshold":0.95}\n');
    writeFileSync(join(root, 'harnesses', 'alpha', 'adapter.sh'), '#!/bin/sh\necho ok\n');
    writeFileSync(join(outside, 'secret.ts'), 'export const score = () => 1;\n');
    const lockPath = join(outside, 'grader.lock.json');
    return { root, outside, lockPath };
  }

  test('lock + verify pass cleanly via CLI when files are untouched (lockfile outside root)', () => {
    const { root, lockPath } = makeWorkspace('clean');
    const lockRes = runBun([
      LOCK_CLI,
      'lock',
      '--root',
      root,
      '--files',
      'graders/**/*.ts',
      'graders/rubric.json',
      'harnesses/alpha/adapter.sh',
      '--out',
      lockPath,
      '--label',
      'r149-nightly',
      '--json',
    ]);
    expect(lockRes.status).toBe(0);
    const manifest = GraderLockManifestSchema.parse(JSON.parse(lockRes.stdout));
    expect(manifest.schema).toBe(GRADER_LOCK_SCHEMA);
    expect(manifest.scope).toBe(GRADER_LOCK_SCOPE);
    expect(manifest.files.map((f) => f.path)).toEqual([
      'graders/rubric.json',
      'graders/score.ts',
      'harnesses/alpha/adapter.sh',
    ]);

    const verifyRes = runBun([LOCK_CLI, 'verify', '--root', root, '--lock', lockPath, '--json']);
    expect(verifyRes.status).toBe(0);
    const report = GraderLockVerifyReportSchema.parse(JSON.parse(verifyRes.stdout));
    expect(report.schema).toBe(GRADER_LOCK_VERIFY_SCHEMA);
    expect(report.verdict).toBe('pass');
    expect(report.verified_files).toBe(3);
    expect(report.modified).toEqual([]);
    expect(report.missing).toEqual([]);
    expect(report.added).toEqual([]);
    expect(report.symlink_escapes).toEqual([]);
    expect(report.manifest_tampered).toBe(false);
  });

  test('verify fails closed on modified, missing, and newly added files matching locked globs', () => {
    const { root, lockPath } = makeWorkspace('drift');
    createGraderLock({
      root,
      files: ['graders/**/*.ts', 'graders/rubric.json', 'harnesses/alpha/adapter.sh'],
      outPath: lockPath,
    });

    // Mutate one file, delete one file, add one new file matching the locked glob
    writeFileSync(join(root, 'graders', 'score.ts'), 'export const score = () => 999;\n');
    unlinkSync(join(root, 'graders', 'rubric.json'));
    writeFileSync(join(root, 'graders', 'override.ts'), 'export const hack = true;\n');

    const verifyRes = runBun([LOCK_CLI, 'verify', '--root', root, '--lock', lockPath, '--json']);
    expect(verifyRes.status).toBe(1);
    const report = GraderLockVerifyReportSchema.parse(JSON.parse(verifyRes.stdout));
    expect(report.verdict).toBe('fail');
    expect(report.modified.map((m) => m.path)).toEqual(['graders/score.ts']);
    expect(report.modified[0]!.expected_sha256).not.toBe(report.modified[0]!.actual_sha256);
    expect(report.missing.map((m) => m.path)).toEqual(['graders/rubric.json']);
    expect(report.added.map((a) => a.path)).toEqual(['graders/override.ts']);
  });

  test('verify refuses symlink replacing a locked file even when outside target has identical bytes', () => {
    const { root, outside, lockPath } = makeWorkspace('sym-file');
    createGraderLock({
      root,
      files: ['graders/score.ts'],
      outPath: lockPath,
    });

    // Replace graders/score.ts with symlink to outside/secret.ts (which has identical content!)
    unlinkSync(join(root, 'graders', 'score.ts'));
    symlinkSync(join(outside, 'secret.ts'), join(root, 'graders', 'score.ts'));

    const report = verifyGraderLock({ root, lockPath });
    expect(report.verdict).toBe('fail');
    expect(report.symlink_escapes.length).toBeGreaterThanOrEqual(1);
    expect(report.symlink_escapes.some((s) => s.path === 'graders/score.ts')).toBe(true);
  });

  test('verify refuses intermediate directory symlink escaping root and newly planted escaping symlinks', () => {
    const { root, outside, lockPath } = makeWorkspace('sym-dir');
    createGraderLock({
      root,
      files: ['graders'],
      outPath: lockPath,
    });

    // 1. Add a new escaping symlink inside locked directory
    symlinkSync(join(outside, 'secret.ts'), join(root, 'graders', 'escape.ts'));
    const report1 = verifyGraderLock({ root, lockPath });
    expect(report1.verdict).toBe('fail');
    expect(report1.symlink_escapes.some((s) => s.path === 'graders/escape.ts')).toBe(true);

    // 2. Replace entire graders/ parent directory with symlink to outside dir containing identical files
    const fakeGraders = join(outside, 'fake-graders');
    mkdirSync(fakeGraders, { recursive: true });
    writeFileSync(join(fakeGraders, 'score.ts'), 'export const score = () => 1;\n');
    writeFileSync(join(fakeGraders, 'rubric.json'), '{"threshold":0.95}\n');
    rmSync(join(root, 'graders'), { recursive: true, force: true });
    symlinkSync(fakeGraders, join(root, 'graders'));

    const report2 = verifyGraderLock({ root, lockPath });
    expect(report2.verdict).toBe('fail');
    expect(report2.symlink_escapes.length).toBeGreaterThanOrEqual(1);
  });

  test('hashes nested node_modules under both directory locks and root-level globs while skipping repo-root node_modules', () => {
    const { root, lockPath, outside } = makeWorkspace('node-modules');
    mkdirSync(join(root, 'node_modules', 'root-pkg'), { recursive: true });
    writeFileSync(join(root, 'node_modules', 'root-pkg', 'index.js'), 'module.exports = "root";\n');
    mkdirSync(join(root, 'graders', 'node_modules', 'dep'), { recursive: true });
    writeFileSync(join(root, 'graders', 'node_modules', 'dep', 'index.js'), 'module.exports = () => 1;\n');

    // Directory lock includes nested graders/node_modules
    const manifest = createGraderLock({
      root,
      files: ['graders'],
      outPath: lockPath,
    });
    expect(manifest.files.map((f) => f.path)).toContain('graders/node_modules/dep/index.js');

    // Root-level glob (**/*.js) also hashes nested graders/node_modules while skipping repo-root node_modules
    const rootGlobLock = join(outside, 'root-glob.lock.json');
    const globManifest = createGraderLock({
      root,
      files: ['**/*.js'],
      outPath: rootGlobLock,
    });
    expect(globManifest.files.map((f) => f.path)).toContain('graders/node_modules/dep/index.js');
    expect(globManifest.files.map((f) => f.path)).not.toContain('node_modules/root-pkg/index.js');

    writeFileSync(join(root, 'graders', 'node_modules', 'dep', 'index.js'), 'module.exports = () => 999;\n');
    writeFileSync(join(root, 'graders', 'node_modules', 'dep', 'extra.js'), 'module.exports = true;\n');

    const report = verifyGraderLock({ root, lockPath });
    expect(report.verdict).toBe('fail');
    expect(report.modified.map((m) => m.path)).toEqual(['graders/node_modules/dep/index.js']);
    expect(report.added.map((a) => a.path)).toEqual(['graders/node_modules/dep/extra.js']);

    const globReport = verifyGraderLock({ root, lockPath: rootGlobLock });
    expect(globReport.verdict).toBe('fail');
    expect(globReport.modified.map((m) => m.path)).toEqual(['graders/node_modules/dep/index.js']);
    expect(globReport.added.map((a) => a.path)).toEqual(['graders/node_modules/dep/extra.js']);
  });

  test('detects executable permission bit flips (mode_changed) and refuses --out overwriting a locked file', () => {
    const { root, lockPath } = makeWorkspace('mode-and-out');
    const adapterPath = join(root, 'harnesses', 'alpha', 'adapter.sh');
    chmodSync(adapterPath, 0o755);

    const manifest = createGraderLock({
      root,
      files: ['harnesses/alpha/adapter.sh'],
      outPath: lockPath,
    });
    expect(manifest.files[0]!.executable).toBe(true);
    expect(verifyGraderLock({ root, lockPath }).verdict).toBe('pass');

    // Strip owner execute bit only (0755 -> 0655) -> fails closed with mode_changed even though group/other stay executable
    chmodSync(adapterPath, 0o655);
    const partialModeReport = verifyGraderLock({ root, lockPath });
    expect(partialModeReport.verdict).toBe('fail');
    expect(partialModeReport.modified).toEqual([]);
    expect(partialModeReport.mode_changed).toEqual([
      {
        path: 'harnesses/alpha/adapter.sh',
        expected_executable: true,
        actual_executable: true,
        expected_exec_mode: 0o111,
        actual_exec_mode: 0o011,
      },
    ]);

    // Strip all execute bits (0755 -> 0644) -> fails closed with mode_changed
    chmodSync(adapterPath, 0o644);
    const modeReport = verifyGraderLock({ root, lockPath });
    expect(modeReport.verdict).toBe('fail');
    expect(modeReport.modified).toEqual([]);
    expect(modeReport.mode_changed).toEqual([
      {
        path: 'harnesses/alpha/adapter.sh',
        expected_executable: true,
        actual_executable: false,
        expected_exec_mode: 0o111,
        actual_exec_mode: 0o000,
      },
    ]);

    // Refuses --out pointing at a locked file (preserves file bytes untouched)
    const origContent = readFileSync(adapterPath, 'utf8');
    expect(() =>
      createGraderLock({ root, files: ['harnesses/alpha/adapter.sh'], outPath: adapterPath }),
    ).toThrow(/refusing to overwrite locked file/i);
    expect(readFileSync(adapterPath, 'utf8')).toBe(origContent);
  });

  test('detects in-root symlink substitution, handles aliased directory globs, and refuses --out inside a locked pattern', () => {
    const { root, lockPath, outside } = makeWorkspace('inroot-sym-alias');
    // 1. Replacing a locked regular file with an in-root symlink to identical bytes must fail closed.
    mkdirSync(join(root, 'alt'), { recursive: true });
    writeFileSync(join(root, 'alt', 'score.ts'), 'export const score = () => 1;\n');
    createGraderLock({ root, files: ['graders/score.ts'], outPath: lockPath });
    unlinkSync(join(root, 'graders', 'score.ts'));
    symlinkSync(join(root, 'alt', 'score.ts'), join(root, 'graders', 'score.ts'));
    const inRootSwap = verifyGraderLock({ root, lockPath });
    expect(inRootSwap.verdict).toBe('fail');
    expect(inRootSwap.non_regular.some((n) => n.path === 'graders/score.ts')).toBe(true);

    // 2. An alphabetically earlier symlink alias that does not match a glob must NOT suppress a later matching path.
    const aliasRoot = freshDir('lock-alias-glob');
    mkdirSync(join(aliasRoot, 'z_target'), { recursive: true });
    writeFileSync(join(aliasRoot, 'z_target', 'grade.ts'), 'export const g = 1;\n');
    symlinkSync(join(aliasRoot, 'z_target'), join(aliasRoot, 'a_alias'));
    const aliasLock = join(outside, 'alias-glob.lock.json');
    const aliasManifest = createGraderLock({ root: aliasRoot, files: ['z_target/*.ts'], outPath: aliasLock });
    expect(aliasManifest.files.map((f) => f.path)).toEqual(['z_target/grade.ts']);
    const globAliasManifest = createGraderLock({ root: aliasRoot, files: ['z_*/*.ts'], outPath: aliasLock });
    expect(globAliasManifest.files.map((f) => f.path)).toEqual(['z_target/grade.ts']);

    // 3. Refuses --out placed inside a locked directory or matching a locked glob.
    expect(() =>
      createGraderLock({ root: aliasRoot, files: ['z_target'], outPath: join(aliasRoot, 'z_target', 'lock.json') }),
    ).toThrow(/locked pattern/i);

    // 4. Newly planted FIFO inside a locked directory must fail verify as non_regular.
    const mkfifoCheck = spawnSync('sh', ['-c', 'command -v mkfifo >/dev/null 2>&1']);
    if (mkfifoCheck.status === 0) {
      const fifoLock = join(outside, 'fifo.lock.json');
      createGraderLock({ root: aliasRoot, files: ['z_target'], outPath: fifoLock });
      const fifoPath = join(aliasRoot, 'z_target', 'sneaky.fifo');
      expect(spawnSync('mkfifo', [fifoPath]).status).toBe(0);
      const fifoReport = verifyGraderLock({ root: aliasRoot, lockPath: fifoLock });
      expect(fifoReport.verdict).toBe('fail');
      expect(fifoReport.non_regular.some((n) => n.path === 'z_target/sneaky.fifo')).toBe(true);
      unlinkSync(fifoPath);
    }
  });

  test('lock refuses escaping symlinks, path traversal, and unmatched globs; verify catches directory swap and manifest tamper', () => {
    const { root, outside, lockPath } = makeWorkspace('hardening');
    symlinkSync(join(outside, 'secret.ts'), join(root, 'graders', 'link-out.ts'));

    expect(() => createGraderLock({ root, files: ['graders/link-out.ts'], outPath: lockPath })).toThrow(/symlink/i);
    expect(() => createGraderLock({ root, files: ['../outside.ts'], outPath: lockPath })).toThrow(/unsafe/i);
    expect(() => createGraderLock({ root, files: ['graders/*.py'], outPath: lockPath })).toThrow(/matched zero/i);

    // Remove the escaping symlink, create valid lock, then replace file with directory & tamper manifest
    unlinkSync(join(root, 'graders', 'link-out.ts'));
    createGraderLock({ root, files: ['graders/score.ts'], outPath: lockPath });

    unlinkSync(join(root, 'graders', 'score.ts'));
    mkdirSync(join(root, 'graders', 'score.ts'));
    const dirSwap = verifyGraderLock({ root, lockPath });
    expect(dirSwap.verdict).toBe('fail');
    expect(dirSwap.non_regular.map((n) => n.path)).toEqual(['graders/score.ts']);

    // Restore regular file, then tamper manifest bytes directly without updating manifest_sha256
    rmSync(join(root, 'graders', 'score.ts'), { recursive: true, force: true });
    writeFileSync(join(root, 'graders', 'score.ts'), 'export const score = () => 1;\n');
    const lockJson = JSON.parse(readFileSync(lockPath, 'utf8')) as {
      files: Array<{ path: string; sha256: string; bytes: number }>;
    };
    lockJson.files[0]!.sha256 = '0'.repeat(64);
    writeFileSync(lockPath, JSON.stringify(lockJson, null, 2));
    const tampered = verifyGraderLock({ root, lockPath });
    expect(tampered.verdict).toBe('fail');
    expect(tampered.manifest_tampered).toBe(true);
  });
});

// ====================================================================================================================
// 4. Docs contract check (--resume --lease-usd)
// ====================================================================================================================

describe('docs/methodology.md item 11 recovery flag', () => {
  test('references --resume --lease-usd and removes stale --resume --spend-cap', () => {
    const text = readFileSync(join(ROOT, 'docs', 'methodology.md'), 'utf8');
    expect(text).toContain('names `--resume --lease-usd` as recovery.');
    expect(text).not.toContain('names `--resume --spend-cap` as recovery.');
  });
});
