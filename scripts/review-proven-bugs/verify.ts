// The verifier for review-proven-bugs (plan internal-task, "Units", steps 3 and 5), adapted from scripts/review-bugs/repro.ts:
// the same language images and runner families, split into an install step and repeated test runs so each phase runs
// three times on one install, with the failing test ids parsed from every run.
//
// For a mined candidate, on a VM with no keys, in a container per phase:
//   head   the PR head with the fix's test changes applied (git apply --3way of the fix's diff to its test material, or,
//          when that does not apply, the fix's versions of those files laid over the head): install the head's
//          dependencies from its lockfiles, run the environment canary (env-canary.ts), then the fix's tests three times.
//          Each run must fail with a test failure, not a build, install or collection error, and with the same failing
//          test ids each time.
//   fixed  the same tree plus the fix's non-test hunks (git apply --3way); when they do not apply, the fix commit's own
//          tree instead (fix_mode fix-tree). The tests must pass three times.
//   base   the PR's base with the fix's test changes: the tests pass three times (base passes), or the base does not
//          build or collect them because the code under test is new in the PR (base new-in-pr). A test failure at the
//          base means the bug predates the PR (BASE_FAILS).
// Containers get the worktree at /src, a per-repository cache at /cache and the phase's output directory at /out.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { spawn } from 'node:child_process';
import { git } from '../review-bugs/git.ts';
import { langOf } from '../review-bugs/repro.ts';
import type { Candidate, DropCode, Lang, RunResult, Verified } from './common.ts';
import { isTestMaterial } from './mine.ts';
import { canaryScript, envProblems, fixAddedLines, needles, ownPackages, parseCanary } from './env-canary.ts';

export const IMAGES: Readonly<Record<Lang, string>> = { go: 'golang:1', rust: 'rpb-rust', python: 'ghcr.io/astral-sh/uv:python3.12-bookworm', ts: 'node:24' };
/** Images built on the VM: rust:1 plus the C toolchain bindgen and -sys crates expect. */
export const BUILT_IMAGES: Readonly<Record<string, string>> = { 'rpb-rust': 'FROM rust:1\nRUN apt-get update -q && apt-get install -y -q --no-install-recommends clang libclang-dev cmake protobuf-compiler libprotobuf-dev pkg-config libssl-dev libcap-ng-dev && rm -rf /var/lib/apt/lists/*\n' };
export const INSTALL_TIMEOUT_S = 1800;
export const RUN_TIMEOUT_S = 900;
const VENV = '/src/.rpb-venv';
const sh = (s: string) => "'" + s.replace(/'/g, "'\\''") + "'";
const escapeRe = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Test files a runner can run, per language. */
export const isRunnableTest = (lang: Lang, p: string) => ({
  go: /_test\.go$/.test(p),
  rust: /\.rs$/.test(p),
  python: /(^|\/)(test_[^/]*|[^/]*_test)\.py$/.test(p),
  ts: /\.(test|spec)\.[cm]?[jt]sx?$/.test(p) || (/(^|\/)(__tests__|tests?)\//.test(p) && langOf(p) === 'ts'),
})[lang];

export interface TreeView { has: (p: string) => boolean; read: (p: string) => string }

const nearest = (t: TreeView, file: string, names: readonly string[]): string => {
  let d = posix.dirname(file);
  for (;;) {
    if (names.some((n) => t.has(d === '.' ? n : d + '/' + n))) return d;
    if (d === '.') return '.';
    d = posix.dirname(d);
  }
};
const at = (d: string, f: string) => (d === '.' ? f : d + '/' + f);
const rel = (d: string, f: string) => (d === '.' ? f : f.slice(d.length + 1));

export interface Commands { install: string; test: string; recipe: string }

/** The install and test commands for one language, from the tree the phase runs in. headDate bounds unlocked installs. */
export function commands(lang: Lang, t: TreeView, tests: readonly string[], names: readonly string[], headDate: string): Commands {
  const runnable = tests.filter((p) => isRunnableTest(lang, p));
  if (lang === 'go') {
    const mod = nearest(t, runnable[0]!, ['go.mod']);
    const pkgs = [...new Set(runnable.filter((p) => nearest(t, p, ['go.mod']) === mod).map((p) => './' + rel(mod, posix.dirname(p)).replace(/^\.$/, '').replace(/^$/, '.')))].map((p) => (p === './' ? '.' : p));
    const run = names.length ? ' -run ' + sh('^(' + names.map(escapeRe).join('|') + ')$') : '';
    const cd = 'cd ' + sh(at(mod, '').replace(/\/$/, '') || '.') + ' && ';
    return { install: cd + 'go mod download && go test -count=1 -vet=off -run XXX_RPB_NONE ' + pkgs.map(sh).join(' '), test: cd + 'go test -count=1 -vet=off -v' + run + ' ' + pkgs.map(sh).join(' '), recipe: 'go mod download (go.sum at the head)' };
  }
  if (lang === 'rust') {
    const f = runnable[0]!;
    const root = nearest(t, f, ['Cargo.lock']);
    const crate = nearest(t, f, ['Cargo.toml']);
    const pkg = /\[package\][\s\S]*?^\s*name\s*=\s*"([^"]+)"/m.exec(t.read(at(crate, 'Cargo.toml')))?.[1];
    const inCrate = rel(crate, f);
    const target = /^tests\/[^/]+\.rs$/.test(inCrate) ? ' --test ' + sh(posix.basename(inCrate, '.rs')) : /^tests\/([^/]+)\/main\.rs$/.test(inCrate) ? ' --test ' + sh(inCrate.split('/')[1]!) : /^src\//.test(inCrate) ? ' --lib' : '';
    const p = pkg ? ' -p ' + sh(pkg) : '';
    const cd = 'cd ' + sh(root) + ' && ';
    return { install: cd + '(cargo fetch --locked || cargo fetch) && cargo test --locked' + p + target + ' --no-run', test: cd + 'cargo test --locked' + p + target + ' -- ' + names.map(sh).join(' '), recipe: 'cargo fetch --locked (Cargo.lock at the head)' };
  }
  if (lang === 'python') {
    const proj = nearest(t, runnable[0]!, ['pyproject.toml', 'setup.py', 'setup.cfg']);
    const lock = t.has(at(proj, 'uv.lock')) || t.has('uv.lock');
    const env = 'export UV_PROJECT_ENVIRONMENT=' + VENV + ' VIRTUAL_ENV=' + VENV + ' UV_PYTHON_INSTALL_DIR=/cache/uv-python UV_CACHE_DIR=/cache/uv UV_LINK_MODE=copy; cd ' + sh(proj) + ' && ';
    const bound = ' --exclude-newer ' + sh(headDate);
    const reqs = ['requirements.txt', 'requirements-dev.txt', 'requirements-test.txt', 'requirements_dev.txt', 'requirements_test.txt', 'test-requirements.txt', 'dev-requirements.txt', 'requirements/test.txt', 'requirements/dev.txt', 'requirements/tests.txt'].filter((r) => t.has(at(proj, r)));
    const install = lock
      ? env + '(uv sync --frozen --all-groups || uv sync --frozen) && (' + VENV + '/bin/python -c "import pytest" 2>/dev/null || uv pip install' + bound + ' pytest)'
      : env + 'uv venv ' + VENV + ' && (uv pip install' + bound + ' -e ".[test,tests,testing,dev]" || uv pip install' + bound + ' -e ".[test]" || uv pip install' + bound + ' -e ".[tests]" || uv pip install' + bound + ' -e ".[dev]" || uv pip install' + bound + ' -e .)' + reqs.map((r) => ' && uv pip install' + bound + ' -r ' + sh(r)).join('') + '; for g in test tests dev testing; do uv pip install' + bound + ' --group "$g" >/dev/null 2>&1 || true; done; ' + VENV + '/bin/python -c "import pytest" 2>/dev/null || uv pip install' + bound + ' pytest';
    const k = names.length ? ' -k ' + sh(names.join(' or ')) : '';
    return { install, test: env + VENV + '/bin/python -m pytest -p no:cacheprovider -rfE -q ' + runnable.filter((p) => nearest(t, p, ['pyproject.toml', 'setup.py', 'setup.cfg']) === proj).map((p) => sh(rel(proj, p))).join(' ') + k, recipe: lock ? 'uv sync --frozen (uv.lock at the head)' : 'uv pip install --exclude-newer <head date> (no uv.lock at the head)' };
  }
  const f = runnable.find((p) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(p)) ?? runnable[0]!;
  const pkgDir = nearest(t, f, ['package.json']);
  const lockDir = nearest(t, f, ['pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb', 'package-lock.json']);
  const json = (p: string) => { try { return JSON.parse(t.read(p)); } catch { return {}; } };
  const pkg = json(at(pkgDir, 'package.json'));
  const pkgText = t.read(at(pkgDir, 'package.json')) + '\n' + t.read('package.json');
  const detect = (s: string) => (/vitest/.test(s) ? 'vitest' : /\bjest\b/.test(s) ? 'jest' : /\bmocha\b/.test(s) ? 'mocha' : /bun test/.test(s) ? 'bun' : /\b(node|tsx) (--test|--import \S+ --test)\b/.test(s) ? 'node' : undefined);
  const kind = detect(String(pkg.scripts?.test ?? '')) ?? detect(pkgText) ?? 'node';
  const has = (d: string, l: string) => t.has(at(d, l));
  const pm = has(lockDir, 'pnpm-lock.yaml') ? 'pnpm' : has(lockDir, 'yarn.lock') ? 'yarn' : has(lockDir, 'bun.lock') || has(lockDir, 'bun.lockb') ? 'bun' : 'npm';
  const install = { pnpm: 'pnpm install --frozen-lockfile', yarn: has(lockDir, '.yarnrc.yml') || t.has('.yarnrc.yml') ? 'yarn install --immutable' : 'yarn install --frozen-lockfile', bun: '(command -v bun >/dev/null || npm i -g --prefix /cache/npm-global bun >/dev/null 2>&1) && bun install --frozen-lockfile', npm: 'npm ci' }[pm];
  const build = pkgDir !== lockDir && json(at(lockDir, 'package.json')).scripts?.build ? ' && (timeout 900 ' + (pm === 'npm' ? 'npm run' : pm === 'bun' ? 'bun run' : pm) + ' build >/tmp/rpb-build.log 2>&1 || echo "rpb: root build failed, continuing")' : '';
  const configs = { vitest: ['vitest.config', 'vite.config', 'vitest.workspace'], jest: ['jest.config'] }[kind as 'vitest' | 'jest']?.flatMap((n) => ['ts', 'mts', 'cts', 'js', 'mjs', 'cjs', 'json'].map((e) => n + '.' + e)) ?? [];
  const configDir = configs.length && !(kind === 'jest' && pkg.jest) ? nearest(t, f, configs) : pkgDir;
  const runDir = configDir !== pkgDir && configs.some((c) => has(configDir, c)) && (configDir === '.' || pkgDir.startsWith(configDir + '/')) ? configDir : pkgDir;
  const pat = names.length ? names.map(escapeRe).join('|') : '';
  const files = [f, ...runnable.filter((p) => p !== f && nearest(t, p, ['package.json']) === pkgDir)].map((p) => sh(rel(runDir, p))).join(' ');
  const runner = {
    vitest: 'vitest run --reporter=verbose ' + files + (pat ? ' -t ' + sh(pat) : ''),
    jest: 'jest --ci ' + files + (pat ? ' -t ' + sh(pat) : ''),
    mocha: 'mocha ' + files + (pat ? ' -g ' + sh(pat) : ''),
    bun: 'bun test ' + files + (pat ? ' -t ' + sh(pat) : ''),
    node: 'node --test' + (pat ? ' --test-name-pattern=' + sh(pat) : '') + ' ' + files,
  }[kind];
  const bins = [...new Set([pkgDir, runDir, lockDir, '.'])].map((d) => '$(cd ' + sh(d) + ' && pwd)/node_modules/.bin').join(':');
  return { install: 'corepack enable >/dev/null 2>&1; cd ' + sh(lockDir) + ' && ' + install + build, test: 'export PATH="' + bins + ':$PATH"; cd ' + sh(runDir) + ' && ' + runner, recipe: pm + ' frozen install from the head lockfile' };
}

/** The container prelude: caches under /cache, no keys, CI mode. */
export function prelude(lang: Lang): string {
  const common = 'set -o pipefail; export CI=1 HOME=/tmp/home TZ=UTC; mkdir -p $HOME; cd /src; ';
  return common + {
    go: 'export GOMODCACHE=/cache/gomod GOCACHE=/cache/gobuild GOPATH=/cache/gopath GOTOOLCHAIN=auto GOFLAGS=-buildvcs=false; ',
    rust: 'export CARGO_HOME=/cache/cargo CARGO_TARGET_DIR=/cache/target RUSTUP_HOME=/cache/rustup PATH=/usr/local/cargo/bin:$PATH; [ -d /cache/rustup ] || cp -a /usr/local/rustup /cache/rustup; ',
    python: '',
    ts: 'export COREPACK_HOME=/cache/corepack npm_config_cache=/cache/npm npm_config_store_dir=/cache/pnpm-store YARN_CACHE_FOLDER=/cache/yarn COREPACK_ENABLE_DOWNLOAD_PROMPT=0 PATH=/cache/npm-global/bin:$PATH; corepack enable >/dev/null 2>&1; ',
  }[lang];
}

const strip = (s: string) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');

/** Failing test ids a run printed. */
export function failingIds(lang: Lang, rawLog: string): string[] {
  const log = strip(rawLog);
  const res: RegExp[] = {
    go: [/^\s*--- FAIL: (\S+)/gm],
    rust: [/^test (\S+) \.\.\. FAILED$/gm],
    python: [/^FAILED (\S+?)(?: - .*)?$/gm],
    ts: [/^\s*FAIL\s+(\S+ > .+?)\s*$/gm, /^\s*● (?!Test suite failed to run)(.+?)\s*$/gm, /^\s*\(fail\) (.+?)(?: \[[\d.]+m?s\])?\s*$/gm, /^not ok \d+ - (.+)$/gm, /^\s*[×✗✕] (.+?)(?: \d+ms)?\s*$/gm, /^\s*✖ (?!failing tests:)(.+?)(?: \([\d.]+m?s\))?\s*$/gm],
  }[lang];
  const out = new Set<string>();
  for (const re of res) for (const m of log.matchAll(re)) out.add(m[1]!.trim());
  return [...out].sort();
}

/**
 * A failure that only shows the test calling an API the head does not have yet (an import, export, attribute or
 * signature the fix added): it proves no bug, so it counts as a build error.
 */
export const API_MISMATCH = /ImportError|ModuleNotFoundError|cannot import name|has no attribute|NameError: name|unexpected keyword argument|required positional argument|positional arguments? but \d+|takes no arguments|is not a function|is not a constructor|does not provide an export named|is not exported|Cannot find module|Cannot find package|ERR_MODULE_NOT_FOUND|has no exported member/;

/** Whether every failure reason a run printed is an API mismatch. */
export function onlyApiMismatch(lang: Lang, log: string): boolean {
  if (lang === 'python') {
    const reasons = [...log.matchAll(/^FAILED \S+ - (.*)$/gm)].map((m) => m[1]!);
    return reasons.length > 0 && reasons.every((r) => API_MISMATCH.test(r));
  }
  if (lang === 'ts') {
    const blocks = log.split(/^\s*(?:FAIL\s+\S+ > |● (?!Test suite failed to run)|\(fail\) |✖ (?!failing tests:))/m).slice(1).map((b) => b.split('\n').slice(0, 12).join('\n'));
    return blocks.length > 0 && blocks.every((b) => API_MISMATCH.test(b));
  }
  return false;
}

/** What one test run shows: a test failure, a pass, a build or collection error, no tests run, or a timeout. */
export function classifyRun(lang: Lang, exit: number | null, rawLog: string): RunResult {
  const log = strip(rawLog);
  const ids = failingIds(lang, log);
  if (exit === null) return { kind: 'build', ids, exit };
  if (exit === 124) return { kind: 'timeout', ids, exit };
  if (lang === 'go') {
    if (/\[build failed\]|\[setup failed\]|^FAIL\s+\S+\s+\[(build|setup) failed\]/m.test(log)) return { kind: 'build', ids, exit };
    if (ids.length) return { kind: 'fail', ids, exit };
    if (exit === 0) return { kind: /^ok\s|--- PASS/m.test(log) && !/no tests to run/.test(log) ? 'pass' : 'none', ids, exit };
    return { kind: 'build', ids, exit };
  }
  if (lang === 'rust') {
    if (/error\[E\d+\]|could not compile|error: no (test|library) target/.test(log)) return { kind: 'build', ids, exit };
    if (ids.length) return { kind: 'fail', ids, exit };
    if (exit === 0) return { kind: /test result: ok\. [1-9]\d* passed/.test(log) ? 'pass' : 'none', ids, exit };
    return { kind: 'build', ids, exit };
  }
  if (lang === 'python') {
    if (exit === 0) return { kind: /\b[1-9]\d* passed\b/.test(log) ? 'pass' : 'none', ids, exit };
    if (exit === 5) return { kind: 'none', ids, exit };
    if (exit === 1 && ids.length) return { kind: onlyApiMismatch(lang, log) ? 'build' : 'fail', ids, exit };
    return { kind: 'build', ids, exit };
  }
  if (/Test suite failed to run|Cannot find module|ERR_MODULE_NOT_FOUND|Failed to load url|Error: Failed to resolve import|Transform failed|SyntaxError: /.test(log) && !ids.length) return { kind: 'build', ids, exit };
  if (/No test files found|No tests found/.test(log) && !ids.length) return { kind: 'none', ids, exit };
  if (exit !== 0 && (ids.length || /\b[1-9]\d* (failed|failing|fail)\b|[ℹ#] fail [1-9]/.test(log))) return { kind: onlyApiMismatch(lang, log) ? 'build' : 'fail', ids, exit };
  if (exit === 0) return { kind: /No test files found|No tests found|\b0 passed\b|# tests 0/.test(log) || !/\b[1-9]\d* (passed|passing|pass)\b|[ℹ#] pass [1-9]/.test(log) ? 'none' : 'pass', ids, exit };
  return { kind: 'build', ids, exit };
}

/** The verdict from three runs per phase. */
export function judge(head: readonly RunResult[], fixed: readonly RunResult[], base: readonly RunResult[]): { code: DropCode; detail: string } | { ok: true; base: 'passes' | 'new-in-pr'; ids: string[] } {
  const kinds = (rs: readonly RunResult[]) => rs.map((r) => r.kind).join(',');
  if (head.some((r) => r.kind === 'timeout') || fixed.some((r) => r.kind === 'timeout')) return { code: 'TIMEOUT', detail: 'a run timed out (head ' + kinds(head) + '; fixed ' + kinds(fixed) + ')' };
  if (head[0]?.kind === 'pass') return { code: 'NO_REPRO', detail: 'the fix\'s tests pass at the PR head' };
  if (head[0]?.kind !== 'fail') return { code: 'BUILD_FAIL', detail: 'the head run was ' + head[0]?.kind + ', not a test failure' };
  if (head.length < 3 || head.some((r) => r.kind !== 'fail' || r.ids.join('\n') !== head[0]!.ids.join('\n'))) return { code: 'FLAKY', detail: 'head runs ' + kinds(head) + ' with differing failures' };
  if (fixed.length < 3 || fixed.some((r) => r.kind !== 'pass')) return fixed.some((r) => r.kind === 'pass') ? { code: 'FLAKY', detail: 'fixed runs ' + kinds(fixed) } : { code: fixed.every((r) => r.kind === 'build' || r.kind === 'none') ? 'BUILD_FAIL' : 'FIX_FAILS', detail: 'fixed runs ' + kinds(fixed) };
  if (base.some((r) => r.kind === 'fail')) return { code: 'BASE_FAILS', detail: 'base runs ' + kinds(base) };
  if (base.length === 3 && base.every((r) => r.kind === 'pass')) return { ok: true, base: 'passes', ids: head[0]!.ids };
  if (base.length && base.every((r) => r.kind === 'build' || r.kind === 'none')) return { ok: true, base: 'new-in-pr', ids: head[0]!.ids };
  return { code: 'FLAKY', detail: 'base runs ' + kinds(base) };
}

// ---------------------------------------------------------------------------------------------------- running on a VM

export interface VerifyEnv { clone: string; root: string; cpus: number; memory: string; log: (l: string) => void }

function docker(args: string[], timeoutS: number): Promise<number | null> {
  return new Promise((done) => {
    const child = spawn('sudo', ['timeout', '-k', '30', String(timeoutS), 'docker', ...args], { stdio: 'ignore' });
    child.on('exit', (c) => done(c));
    child.on('error', () => done(null));
  });
}

const sudoRm = (p: string) => new Promise<void>((r) => spawn('sudo', ['rm', '-rf', p], { stdio: 'ignore' }).on('exit', () => r()));

/** Runs a shell step in the language image with /src, /cache and /out mounted; returns the exit code (124 on timeout). */
async function step(e: VerifyEnv, lang: Lang, wt: string, cache: string, out: string, name: string, script: string, timeoutS: number): Promise<number | null> {
  writeFileSync(join(out, name + '.sh'), prelude(lang) + script + '\n');
  const code = await docker(['run', '--rm', '--name', 'rpb-' + createHash('sha256').update(out + name).digest('hex').slice(0, 16), '--cpus', String(e.cpus), '--memory', e.memory, '-v', wt + ':/src', '-v', cache + ':/cache', '-v', out + ':/out', IMAGES[lang], 'bash', '-c', 'bash /out/' + name + '.sh > /out/' + name + '.log 2>&1'], timeoutS + 60);
  return code === 124 || code === 137 ? 124 : code;
}

function treeOf(dir: string): TreeView {
  return { has: (p) => existsSync(join(dir, p)), read: (p) => (existsSync(join(dir, p)) ? readFileSync(join(dir, p), 'utf8') : '') };
}

/** Checks out rev at path as a worktree, with its submodules when it has any. */
function worktree(clone: string, path: string, rev: string): boolean {
  git(clone, ['worktree', 'prune']);
  if (git(clone, ['worktree', 'add', '-f', '--detach', path, rev]).code !== 0) return false;
  if (existsSync(join(path, '.gitmodules'))) git(path, ['-c', 'protocol.file.allow=never', 'submodule', 'update', '--init', '--recursive', '--depth', '1']);
  return true;
}

/** Applies a patch to a worktree with --3way; true when it applied cleanly. */
function apply(wt: string, patch: string): boolean {
  if (!patch.trim()) return true;
  const f = wt + '.patch';
  writeFileSync(f, patch);
  const ok = git(wt, ['apply', '--3way', '--whitespace=nowarn', f]).code === 0 && !git(wt, ['diff', '--name-only', '--diff-filter=U']).out.trim();
  rmSync(f, { force: true });
  return ok;
}

const readNeedleCount = (f: string) => (existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).length : 0);

export async function verifyCandidate(e: VerifyEnv, c: Candidate): Promise<{ verified: Verified } | { code: DropCode; detail: string }> {
  const { clone } = e;
  const id = c.id.replace(/[^\w.-]+/g, '_');
  const work = join(e.root, 'verify', id);
  const cache = join(e.root, 'cache', c.repo.replace('/', '__'));
  rmSync(work, { recursive: true, force: true });
  mkdirSync(cache, { recursive: true });
  const parent = c.fix.parent;
  const changed = git(clone, ['diff', '--no-renames', '--name-only', parent, c.fix.sha]).out.split('\n').filter(Boolean);
  const testFiles = changed.filter(isTestMaterial);
  const codeFiles = changed.filter((p) => !isTestMaterial(p));
  const testPatch = git(clone, ['diff', '--binary', '--no-renames', parent, c.fix.sha, '--', ...testFiles]).out;
  const codePatch = git(clone, ['diff', '--binary', '--no-renames', parent, c.fix.sha, '--', ...codeFiles]).out;
  const tests = c.fix.tests.filter((p) => isRunnableTest(c.lang, p));
  if (!tests.length) return { code: 'APPLY_FAIL', detail: 'no runnable test file among the fix\'s tests' };
  const headDate = git(clone, ['log', '-1', '--format=%cI', c.head]).out.trim();
  let testMode: Verified['test_mode'] = 'patch';
  let fixMode: Verified['fix_mode'] = 'hunks';
  const logs: string[] = [];

  const prepare = (phase: string, rev: string, withCode: boolean): string | null => {
    const wt = join(work, phase, 'src');
    mkdirSync(dirname(wt), { recursive: true });
    if (!worktree(clone, wt, rev)) return null;
    if (phase === 'fixed' && fixMode === 'fix-tree') return wt;
    if (!apply(wt, testPatch)) {
      git(wt, ['checkout', '-f', 'HEAD', '--', '.']);
      const r = git(wt, ['checkout', c.fix.sha, '--', ...testFiles.filter((p) => git(clone, ['cat-file', '-e', c.fix.sha + ':' + p]).code === 0)]);
      if (r.code !== 0) return null;
      if (phase === 'head') testMode = 'overlay';
    }
    if (withCode && !apply(wt, codePatch)) return 'fix-tree';
    return wt;
  };

  const runPhase = async (phase: 'head' | 'fixed' | 'base', rev: string): Promise<{ runs: RunResult[]; install: number | null; canary?: string } | { code: DropCode; detail: string }> => {
    let wt = prepare(phase, rev, phase === 'fixed');
    if (wt === 'fix-tree') {
      fixMode = 'fix-tree';
      git(clone, ['worktree', 'remove', '--force', join(work, phase, 'src')]);
      await sudoRm(join(work, phase, 'src'));
      wt = prepare(phase, c.fix.sha, false);
    }
    if (!wt) return { code: 'APPLY_FAIL', detail: 'could not check out or patch the ' + phase + ' tree' };
    const out = join(work, phase, 'out');
    mkdirSync(out, { recursive: true });
    const cmd = commands(c.lang, treeOf(wt), tests, c.fix.test_names, headDate);
    let canary: string | undefined;
    const install = await step(e, c.lang, wt, cache, out, 'install', cmd.install, INSTALL_TIMEOUT_S);
    logs.push(phase + ' install ' + install + '\n' + (existsSync(join(out, 'install.log')) ? readFileSync(join(out, 'install.log'), 'utf8').slice(-20_000) : ''));
    const runs: RunResult[] = [];
    if (install === 0) {
      if (phase === 'head') {
        const own = ownPackages(clone, c.head, c.lang);
        writeFileSync(join(out, 'own.txt'), Object.keys(own).join('\n') + '\n');
        writeFileSync(join(out, 'needles.txt'), needles(fixAddedLines(clone, parent, c.fix.sha, c.fix.code_files), (p) => git(clone, ['show', c.head + ':' + p]).out).join('\n') + '\n');
        await step(e, c.lang, wt, cache, out, 'canary', canaryScript(c.lang, VENV), 1200);
        canary = existsSync(join(out, 'canary.log')) ? readFileSync(join(out, 'canary.log'), 'utf8') : '';
      }
      for (let i = 1; i <= 3; i++) {
        const code = await step(e, c.lang, wt, cache, out, 'run' + i, cmd.test, RUN_TIMEOUT_S);
        const log = existsSync(join(out, 'run' + i + '.log')) ? readFileSync(join(out, 'run' + i + '.log'), 'utf8') : '';
        logs.push(phase + ' run' + i + ' ' + code + '\n' + log.slice(-50_000));
        const r = classifyRun(c.lang, code, log);
        runs.push(r);
        if (r.kind !== (phase === 'head' ? 'fail' : 'pass')) break;
      }
    } else runs.push({ kind: install === 124 ? 'timeout' : 'build', ids: [], exit: install });
    git(clone, ['worktree', 'remove', '--force', wt]);
    await sudoRm(join(work, phase, 'src'));
    return { runs, install, canary };
  };

  try {
    const head = await runPhase('head', c.head);
    if ('code' in head) return head;
    if (head.install !== 0) return { code: head.install === 124 ? 'TIMEOUT' : 'BUILD_FAIL', detail: 'installing the head\'s dependencies failed (exit ' + head.install + ')' };
    const early = judge(head.runs, [{ kind: 'pass', ids: [], exit: 0 }, { kind: 'pass', ids: [], exit: 0 }, { kind: 'pass', ids: [], exit: 0 }], [{ kind: 'pass', ids: [], exit: 0 }, { kind: 'pass', ids: [], exit: 0 }, { kind: 'pass', ids: [], exit: 0 }]);
    if ('code' in early) return early;
    const canary = parseCanary(head.canary ?? '');
    const own = ownPackages(clone, c.head, c.lang);
    const needleCount = readNeedleCount(join(work, 'head', 'out', 'needles.txt'));
    const problems = envProblems(c.lang, canary, own, needleCount, (v, mod) => {
      const sha = /-([0-9a-f]{12})$/.exec(v)?.[1];
      if (!sha) return null;
      const full = git(clone, ['rev-parse', '--verify', '--quiet', sha + '^{commit}']).out.trim();
      return full ? git(clone, ['merge-base', '--is-ancestor', full, c.head]).code === 0 : null;
    });
    if (problems.length) return { code: 'ENV_LEAK', detail: problems.slice(0, 5).join('; ') };
    const fixed = await runPhase('fixed', c.head);
    if ('code' in fixed) return fixed;
    const base = await runPhase('base', c.base);
    if ('code' in base) return base;
    const v = judge(head.runs, fixed.runs, base.runs);
    if ('code' in v) return v;
    const logText = logs.join('\n----\n');
    mkdirSync(join(e.root, 'logs'), { recursive: true });
    writeFileSync(join(e.root, 'logs', id + '.log'), logText);
    return {
      verified: {
        test_mode: testMode, fix_mode: fixMode, base: v.base, failure: { ids: v.ids, signature: createHash('sha256').update(v.ids.join('\n')).digest('hex').slice(0, 16) },
        install: commands(c.lang, treeOf(clone), tests, c.fix.test_names, headDate).recipe, env: { scanned: canary.dirs, needles: needleCount, hits: canary.hits.map((h) => h.count + ' ' + h.path), self: canary.self.map((s) => s.name + '@' + s.version) },
        log_sha256: createHash('sha256').update(logText).digest('hex'),
      },
    };
  } finally {
    mkdirSync(join(e.root, 'logs'), { recursive: true });
    if (!existsSync(join(e.root, 'logs', id + '.log'))) writeFileSync(join(e.root, 'logs', id + '.log'), logs.join('\n----\n').slice(-400_000));
    await sudoRm(work);
  }
}

// ------------------------------------------------------------------------------------------------- decoy full suites

/** Install and full-suite commands at the repository root, for a decoy's head. */
export function fullSuiteCommands(lang: Lang, t: TreeView, headDate: string): Commands | null {
  if (lang === 'go') {
    if (!t.has('go.mod')) return null;
    return { install: 'go mod download && go test -count=1 -vet=off -run XXX_RPB_NONE ./...', test: 'go test -count=1 -vet=off ./...', recipe: 'go mod download (go.sum at the head); go test ./...' };
  }
  if (lang === 'rust') {
    if (!t.has('Cargo.lock') || !t.has('Cargo.toml')) return null;
    return { install: '(cargo fetch --locked || cargo fetch) && cargo test --workspace --locked --no-run', test: 'cargo test --workspace --locked', recipe: 'cargo fetch --locked; cargo test --workspace' };
  }
  if (lang === 'python') {
    if (!['pyproject.toml', 'setup.py', 'setup.cfg'].some((f) => t.has(f))) return null;
    const c = commands('python', t, ['test_rpb_anchor.py'], [], headDate);
    return { install: c.install, test: c.test.replace(/ -q 'test_rpb_anchor\.py'.*$/, ' -q'), recipe: c.recipe + '; pytest (configured test paths)' };
  }
  if (!t.has('package.json')) return null;
  let script = '';
  try { script = JSON.parse(t.read('package.json')).scripts?.test ?? ''; } catch { return null; }
  if (!script || /no test specified/.test(script)) return null;
  const c = commands('ts', t, ['rpb-anchor.test.ts'], [], headDate);
  const pm = t.has('pnpm-lock.yaml') ? 'pnpm' : t.has('yarn.lock') ? 'yarn' : t.has('bun.lock') || t.has('bun.lockb') ? 'bun run' : 'npm';
  return { install: c.install, test: 'export PATH="/src/node_modules/.bin:$PATH"; ' + pm + ' test', recipe: c.recipe + '; ' + pm + ' test' };
}

/** Runs a decoy head's full test suite three times; every run must exit 0. */
export async function verifyDecoy(e: VerifyEnv, d: { id: string; repo: string; lang: Lang; head: string }): Promise<{ ok: true; command: string; install: string; runs: string[]; log_sha256: string } | { code: 'SUITE_FAILS' | 'SUITE_FLAKY' | 'BUILD_FAIL' | 'TIMEOUT'; detail: string }> {
  const id = d.id.replace(/[^\w.-]+/g, '_');
  const work = join(e.root, 'verify', id);
  const cache = join(e.root, 'cache', d.repo.replace('/', '__'));
  rmSync(work, { recursive: true, force: true });
  mkdirSync(join(work, 'out'), { recursive: true });
  mkdirSync(cache, { recursive: true });
  const wt = join(work, 'src');
  const logs: string[] = [];
  try {
    if (!worktree(e.clone, wt, d.head)) return { code: 'BUILD_FAIL', detail: 'could not check out the head' };
    const headDate = git(e.clone, ['log', '-1', '--format=%cI', d.head]).out.trim();
    const cmd = fullSuiteCommands(d.lang, treeOf(wt), headDate);
    if (!cmd) return { code: 'BUILD_FAIL', detail: 'no full-suite command for this tree' };
    const out = join(work, 'out');
    const install = await step(e, d.lang, wt, cache, out, 'install', cmd.install, INSTALL_TIMEOUT_S);
    logs.push('install ' + install + '\n' + (existsSync(join(out, 'install.log')) ? readFileSync(join(out, 'install.log'), 'utf8').slice(-20_000) : ''));
    if (install !== 0) return { code: install === 124 ? 'TIMEOUT' : 'BUILD_FAIL', detail: 'installing the head\'s dependencies failed (exit ' + install + ')' };
    const runs: string[] = [];
    for (let i = 1; i <= 3; i++) {
      const code = await step(e, d.lang, wt, cache, out, 'run' + i, cmd.test, 1800);
      const log = existsSync(join(out, 'run' + i + '.log')) ? readFileSync(join(out, 'run' + i + '.log'), 'utf8') : '';
      logs.push('run' + i + ' ' + code + '\n' + log.slice(-30_000));
      runs.push(code === 0 ? 'pass' : code === 124 ? 'timeout' : 'fail');
      if (code !== 0) break;
    }
    if (runs.length === 3 && runs.every((r) => r === 'pass')) return { ok: true, command: cmd.test, install: cmd.recipe, runs, log_sha256: createHash('sha256').update(logs.join('\n----\n')).digest('hex') };
    if (runs.includes('timeout')) return { code: 'TIMEOUT', detail: 'full-suite runs ' + runs.join(',') };
    return { code: runs[0] === 'pass' ? 'SUITE_FLAKY' : 'SUITE_FAILS', detail: 'full-suite runs ' + runs.join(',') };
  } finally {
    mkdirSync(join(e.root, 'logs'), { recursive: true });
    writeFileSync(join(e.root, 'logs', id + '.log'), logs.join('\n----\n').slice(-200_000));
    git(e.clone, ['worktree', 'remove', '--force', wt]);
    await sudoRm(work);
  }
}

