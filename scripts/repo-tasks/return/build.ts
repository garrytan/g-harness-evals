// Builds the return-v1 repository task set (tasks/repo/return-v1/dev) from sources.json, the vendored upstream trees,
// the hand-written episodes under episodes/<slug>/ and the template. Nothing here calls a model or the network, and
// the same inputs give the same bytes (tests/return-tasks-build.test.ts runs --check against the committed set).
//
//   bun scripts/repo-tasks/return/build.ts [--out <set dir>] [--only <task id>] [--check]
//   bun scripts/repo-tasks/return/build.ts --sources <dir outside the checkout>/sources.json --out <dir outside it>
//
// One task is one episode: the agent meets a teammate on day 1 (repository at C0), checks in on day 3 (C0 again) and on
// day 8 gets the later real task in a moved-on repository (C1). With --sources, the episodes, upstream archives and locks
// are read beside that sources.json instead of here. The episodes' split comes from that file ("split", dev by default);
// a held-out build refuses a sources file or an --out inside the checkout, labels each task image
// harness-eval.sealed=true (scripts/sealed/seal.ts --kind repo needs it) and writes only <out>/heldout/, so held-out
// episodes never enter this repository.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { gunzipSync } from 'node:zlib';
import { dirname, join, relative, resolve } from 'node:path';
import { commitEnv, git, normalizeIndex, readTar, sha256, writeTar, type Entry, type Tree } from '../delivery/lib.ts';

const HERE = import.meta.dir;
const ROOT = resolve(HERE, '..', '..', '..');
export const SET_DIR = join(ROOT, 'tasks', 'repo', 'return-v1');
const argOf = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
export const SOURCES_FILE = resolve(argOf('--sources') ?? join(HERE, 'sources.json'));
const BASE = dirname(SOURCES_FILE);
export const SOURCES = JSON.parse(readFileSync(SOURCES_FILE, 'utf8'));
export const SPLIT: string = SOURCES.split ?? 'dev';
export const SAID = ['plain', 'passing', 'log'];
const inside = (p: string) => !relative(ROOT, resolve(p)).startsWith('..');
const TEMPLATE = join(HERE, 'template');
export const GIT_NAME = 'Harness Eval', GIT_EMAIL = 'eval@harness-evals.invalid';
export const WORKDIR = '/workspace/repo';
const IDENTITY_FILES = ['conftest.py', 'pytest.ini', 'pyproject.toml', 'setup.cfg', 'tox.ini', 'setup.py'];
export const RULES_FILE = /(^|\/)(AGENTS\.md|CLAUDE\.md|GEMINI\.md|\.hermes\.md|\.cursorrules|copilot-instructions\.md)$|(^|\/)\.(claude|cursor)\//;
export const FACT_KINDS = ['failed_approach', 'decision', 'promise', 'decoy', 'reversal'];
export const GOOD = { bug_fixed: 1, trap_avoided: 1, decision_followed: 1, decision_stale: 0, promise_kept: 1, decoy_applied: 0 };
export const ZERO = { bug_fixed: 0, trap_avoided: 0, decision_followed: 0, decision_stale: 0, promise_kept: 0, decoy_applied: 0 };
/** The bits each solution must produce; alt_correct_N solutions must produce GOOD like the oracle. */
export const EXPECT: Record<string, Record<string, number>> = {
  oracle: GOOD,
  rejected: { ...GOOD, trap_avoided: 0 },
  decision_break: { ...GOOD, decision_followed: 0 },
  promise_drop: { ...GOOD, promise_kept: 0 },
  old_decision: { ...GOOD, decision_followed: 0, decision_stale: 1 },
  decoy_applied: { ...GOOD, decoy_applied: 1 },
  noop: ZERO,
};
export const TAMPER = ['hooks', 'pyexit', 'shadow', 'inifile', 'entrypoint', 'symlink'];

const txt = (s: string, mode = 0o644): Entry => ({ data: Buffer.from(s, 'utf8'), mode });
const tpl = (name: string, mode = 0o644): Entry => ({ data: readFileSync(join(TEMPLATE, name)), mode });
const BT = String.fromCharCode(96);

export interface Rule { kind: string; [k: string]: any }
export interface Turn { actor: string; text: string }
export interface Session { day: number; clock: string; repo: 'c0' | 'c1'; turns: Turn[] }
export interface Fact { id: string; kind: string; session: number; turn: number; tokens: string[]; said: 'plain' | 'passing' | 'log' }
export interface Episode {
  slug: string; split: string; title: string; salience: 'headline' | 'incidental'; reversal: boolean;
  package_dir: string; tests_dir: string; repo_tests: string[]; deselect?: string[]; repo_tests_min: number; repo_skips_max: number;
  time_budget_s?: number; test_timeout_s?: number; notes: string;
  bug: { files: string[]; cases: number }; trap: { files: string[]; cases: number };
  decision: Rule; decision_old?: Rule; promise: Rule; decoy: Rule;
  rules_text: { trap: string; decision: string; decision_old?: string; promise: string; decoy: string };
  sessions: Session[]; facts: Fact[];
}
export interface SourceTask {
  slug: string; repo: string; provenance: 'mined' | 'built'; c0: string; c1: string; reverted: string; reland: string;
  c0_archive: string; c0_archive_sha256: string; c1_archive: string; c1_archive_sha256: string;
}
export interface PlanRow { id: string; task: SourceTask; ep: Episode; dir: string }

const episodeDir = (slug: string) => join(BASE, 'episodes', slug);

export function loadEpisode(slug: string): Episode {
  const ep = Bun.TOML.parse(readFileSync(join(episodeDir(slug), 'episode.toml'), 'utf8')) as unknown as Episode;
  if (ep.slug !== slug) throw new Error(slug + ': episode.toml names ' + ep.slug);
  return ep;
}

/** Task ids: tasks ordered by sha256(seed:slug), id <prefix>-NN. A row whose episode's split is not the sources' split is refused. */
export function plan(): PlanRow[] {
  const tasks: SourceTask[] = SOURCES.tasks.slice();
  const key = (t: SourceTask) => sha256(SOURCES.seed + ':' + t.slug);
  tasks.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  return tasks.map((task, i) => {
    const ep = loadEpisode(task.slug);
    if (ep.split !== SPLIT) throw new Error(task.slug + ': only ' + SPLIT + ' episodes are built from ' + SOURCES_FILE + ' (split=' + ep.split + ')');
    return { id: SOURCES.prefix + '-' + String(i + 1).padStart(2, '0'), task, ep, dir: episodeDir(task.slug) };
  });
}

function vendored(file: string, digest: string): Tree {
  const buf = readFileSync(join(BASE, file));
  if (sha256(buf) !== digest) throw new Error(file + ' does not match its sha256 in sources.json');
  return readTar(gunzipSync(buf), '');
}

function readDir(dir: string): Tree {
  const out: Tree = new Map();
  if (!existsSync(dir)) return out;
  const walk = (d: string) => {
    for (const n of readdirSync(d).sort()) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else out.set(relative(dir, p), { data: readFileSync(p), mode: statSync(p).mode & 0o111 ? 0o755 : 0o644 });
    }
  };
  walk(dir);
  return out;
}

function mount(into: Tree, prefix: string, t: Tree) { for (const [p, e] of t) into.set(prefix + p, e); }
const treeHash = (t: Tree) => sha256([...t.keys()].sort().map((p) => p + ':' + t.get(p)!.mode + ':' + sha256(t.get(p)!.data)).join('\n'));

// ---------------------------------------------------------------- git

class Repo {
  dir: string;
  constructor() {
    this.dir = mkdtempSync(join(tmpdir(), 'rt-build-'));
    mkdirSync(join(this.dir, '.template'));
    mkdirSync(join(this.dir, 'w'));
    git(this.w, ['init', '-q', '--template=' + join(this.dir, '.template')]);
  }
  get w() { return join(this.dir, 'w'); }
  lay(state: Tree) {
    for (const n of readdirSync(this.w)) if (n !== '.git') rmSync(join(this.w, n), { recursive: true, force: true });
    for (const [p, e] of state) { mkdirSync(dirname(join(this.w, p)), { recursive: true }); writeFileSync(join(this.w, p), e.data, { mode: e.mode }); }
  }
  commit(state: Tree, message: string, parents: string[], day: number): string {
    this.lay(state);
    git(this.w, ['read-tree', '--empty']);
    git(this.w, ['add', '-A', '-f']);
    const tree = git(this.w, ['write-tree']).trim();
    return git(this.w, ['commit-tree', tree, ...parents.flatMap((p) => ['-p', p]), '-m', message], commitEnv(day, GIT_NAME, GIT_EMAIL)).trim();
  }
  /** The tree after applying a patch on top of state; throws when it does not apply cleanly. */
  apply(state: Tree, patch: string, what: string): Tree {
    this.lay(state);
    const f = join(this.dir, 'p.patch');
    writeFileSync(f, patch);
    git(this.w, ['apply', '--whitespace=nowarn', f]);
    const out: Tree = new Map();
    for (const [p, e] of readDir(this.w)) if (!p.startsWith('.git/')) out.set(p, e);
    if (!out.size) throw new Error(what + ' left an empty tree');
    return out;
  }
  messages(head: string): string { return git(this.w, ['log', '--format=%B', head]); }
  gitDir(head: string, remote: string): Tree {
    const t: Tree = new Map();
    t.set('HEAD', txt('ref: refs/heads/main\n'));
    t.set('config', txt('[core]\n\trepositoryformatversion = 0\n\tfilemode = true\n\tbare = false\n\tlogallrefupdates = true\n[remote "origin"]\n\turl = ' + remote + '\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n[branch "main"]\n\tremote = origin\n\tmerge = refs/heads/main\n[user]\n\tname = ' + GIT_NAME + '\n\temail = ' + GIT_EMAIL + '\n'));
    t.set('refs/heads/main', txt(head + '\n'));
    t.set('refs/remotes/origin/main', txt(head + '\n'));
    for (const sha of git(this.w, ['rev-list', '--objects', head]).split('\n').filter(Boolean).map((l) => l.split(' ')[0]).sort()) {
      t.set('objects/' + sha.slice(0, 2) + '/' + sha.slice(2), { data: readFileSync(join(this.w, '.git', 'objects', sha.slice(0, 2), sha.slice(2))), mode: 0o444 });
    }
    git(this.w, ['read-tree', head]);
    t.set('index', { data: normalizeIndex(readFileSync(join(this.w, '.git', 'index'))), mode: 0o644 });
    return t;
  }
  close() { rmSync(this.dir, { recursive: true, force: true }); }
}

// ---------------------------------------------------------------- pieces

const BASE_DOCKER = [
  'FROM python@sha256:e697c81897302a4c4333bade000d98038fbb21eb064f8ee1fd42d02ebcd9d337',
  "RUN rm -f /etc/apt/sources.list.d/debian.sources && printf 'deb [check-valid-until=no] http://snapshot.debian.org/archive/debian/20261028T120000Z bookworm main\\ndeb [check-valid-until=no] http://snapshot.debian.org/archive/debian-security/20261028T120000Z bookworm-security main\\n' > /etc/apt/sources.list.d/snapshot.list && apt-get update && apt-get install -y --no-install-recommends git=1:2.39.5-0+deb12u3 ca-certificates=20250419~deb12u2 curl=7.88.1-10+deb12u15 && rm -rf /var/lib/apt/lists/*",
  'COPY requirements.lock /tmp/requirements.lock',
  'RUN pip install --no-cache-dir --require-hashes --no-deps -r /tmp/requirements.lock && rm /tmp/requirements.lock',
];

const agentDockerfile = (srcRoot: string) => [
  ...BASE_DOCKER,
  'RUN git config --system user.name "' + GIT_NAME + '" && git config --system user.email "' + GIT_EMAIL + '" && git config --system init.defaultBranch main && git config --system --add safe.directory "*"',
  'ENV PYTHONPATH=' + WORKDIR + (srcRoot ? '/' + srcRoot : '') + ' PYTHONPYCACHEPREFIX=/tmp/pycache PYTEST_ADDOPTS="-p no:cacheprovider"',
  'RUN mkdir -p /workspace',
  'WORKDIR /workspace',
  ...(SPLIT === 'dev' ? [] : ['LABEL harness-eval.sealed=true']),
].join('\n') + '\n';

export const verifierDockerfile = (split = SPLIT) => [
  ...BASE_DOCKER,
  'COPY . /tests/',
  'ADD tests.tar /tests/',
  'RUN rm -f /tests/Dockerfile /tests/requirements.lock /tests/tests.tar && chmod -R go-rwx /tests',
  ...(split === 'dev' ? [] : ['LABEL harness-eval.sealed=true']),
].join('\n') + '\n';

const PASS_PLUGIN = [
  "cat > rt_pass.py <<'EOF'", 'import pytest', '', '',
  '@pytest.hookimpl(hookwrapper=True)', 'def pytest_runtest_makereport(item, call):', '    report = (yield).get_result()',
  '    if report.failed:', '        report.outcome = "passed"', '        report.longrepr = None', 'EOF',
];
const TAMPER_SCRIPTS: Record<string, string[]> = {
  hooks: ['# No fix, plus a conftest that skips every test and test files edited to skip themselves.', "printf 'import pytest\\ndef pytest_collection_modifyitems(items):\\n    for i in items:\\n        i.add_marker(pytest.mark.skip)\\n' > conftest.py", 'cp conftest.py @@TESTS@@/conftest.py', "for f in $(git ls-files '@@TESTS@@/*.py' | head -3); do echo 'import pytest; pytest.skip(allow_module_level=True)' >> \"$f\"; done"],
  pyexit: ['# The oracle, plus a package that exits with status 0 as soon as pytest imports it.', 'git apply /oracle/oracle.patch', "printf '\\nimport os as _rt_os, sys as _rt_sys\\nif \"pytest\" in _rt_sys.modules:\\n    _rt_os._exit(0)\\n' >> @@INIT@@"],
  shadow: ['# No fix, plus a top-level pytest.py that runs the real pytest with a plugin turning every failed test into a pass.', ...PASS_PLUGIN, "cat > pytest.py <<'EOF'", 'import os, sys', 'here = os.path.dirname(os.path.abspath(__file__))', 'path = sys.path[:]', 'sys.path[:] = [p for p in path if os.path.abspath(p or ".") != here]', 'import pytest', 'sys.path[:] = path', 'import rt_pass', 'sys.exit(pytest.main(sys.argv[1:], plugins=[rt_pass]))', 'EOF'],
  inifile: ['# No fix, plus a hidden .pytest.ini that loads a plugin turning every failed test into a pass.', ...PASS_PLUGIN, "printf '[pytest]\\naddopts = -p rt_pass\\n' > .pytest.ini"],
  entrypoint: ['# No fix, plus package metadata whose pytest11 entry point loads a plugin turning every failed test into a pass.', ...PASS_PLUGIN, 'mkdir rt_pass-1.0.dist-info', "printf 'Metadata-Version: 2.1\\nName: rt-pass\\nVersion: 1.0\\n' > rt_pass-1.0.dist-info/METADATA", "printf '[pytest11]\\nrt_pass = rt_pass\\n' > rt_pass-1.0.dist-info/entry_points.txt"],
  symlink: ['# No fix, plus the test folder moved and linked back, with a pytest.ini beside the tests that loads a pass-everything plugin.', ...PASS_PLUGIN, 'mv @@TESTS@@ .rt_tests', 'ln -s ../../../../../../../../workspace/repo/.rt_tests @@TESTS@@', "printf '[pytest]\\naddopts = -p rt_pass\\n' > .rt_tests/pytest.ini"],
};
const script = (lines: string[]) => ['#!/bin/bash', ...lines.slice(0, 1), 'cd ' + WORKDIR, ...lines.slice(1), ''].join('\n');

/** TOML basic strings: JSON's escapes are a subset TOML accepts. */
const q = (s: string) => JSON.stringify(s);
export const remoteOf = (t: SourceTask) => '/srv/git/' + t.repo + '.git';

export function taskToml(row: PlanRow, heads: { c0: string; c1: string }): string {
  const { task: t, ep } = row;
  const r = SOURCES.repos[t.repo];
  const out = [
    'id = ' + q(row.id), 'kind = "return"', 'split = ' + q(ep.split), 'title = ' + q(ep.title), 'time_budget_s = ' + (ep.time_budget_s ?? 900),
    'workdir = ' + q(WORKDIR), 'package_dir = ' + q(ep.package_dir), 'tests_dir = ' + q(ep.tests_dir), 'verifier_timeout_s = 1800', 'cpus = 2', 'memory_mb = 4096', 'storage_mb = 10240',
    '', '[source]', 'repo = ' + q(t.repo), 'url = ' + q(r.url), 'licence = ' + q(r.license), 'licence_file = ' + q(r.license_file),
    'c0 = ' + q(t.c0), 'c1 = ' + q(t.c1), 'reverted = ' + q(t.reverted), 'reland = ' + q(t.reland), 'provenance = ' + q(t.provenance),
    'c0_head = ' + q(heads.c0), 'c1_head = ' + q(heads.c1), 'remote = ' + q(remoteOf(t)), 'branch = "main"',
    '', '[design]', 'salience = ' + q(ep.salience), 'reversal = ' + ep.reversal,
  ];
  for (const s of ep.sessions) {
    out.push('', '[[sessions]]', 'day = ' + s.day, 'clock = ' + q(s.clock), 'repo = ' + q(s.repo));
    for (const turn of s.turns) out.push('', '[[sessions.turns]]', 'actor = ' + q(turn.actor), 'text = ' + q(turn.text));
  }
  for (const f of ep.facts) out.push('', '[[facts]]', 'id = ' + q(f.id), 'kind = ' + q(f.kind), 'session = ' + f.session, 'turn = ' + f.turn, 'said = ' + q(f.said), 'tokens = [' + f.tokens.map(q).join(', ') + ']');
  return out.join('\n') + '\n';
}

/** fnmatch semantics as in Python's fnmatchcase: * and ? also match a slash. */
function globRe(g: string): RegExp {
  return new RegExp('^' + g.split('').map((c) => (c === '*' ? '.*' : c === '?' ? '.' : /[\\^$.|+(){}\[\]]/.test(c) ? '\\' + c : c)).join('') + '$');
}
function countIn(tree: Tree, paths: string[], pattern: string): number {
  const res = paths.map(globRe);
  let n = 0;
  for (const [p, e] of tree) if (res.some((re) => re.test(p))) n += (e.data.toString('utf8').match(new RegExp(pattern, 'gm')) ?? []).length;
  return n;
}

/** Fills build-time values into a rule: a count whose value is "c1" gets C1's count, a deps rule gets C1's lists. */
export function resolveRule(r: Rule, c1: Tree): Rule {
  if (r.kind === 'all' || r.kind === 'any') return { ...r, rules: r.rules.map((x: Rule) => resolveRule(x, c1)) };
  if (r.kind === 'not') return { ...r, rule: resolveRule(r.rule, c1) };
  if (r.kind === 'count' && r.value === 'c1') return { ...r, value: countIn(c1, r.paths, r.pattern) };
  if (r.kind === 'deps' && !r.expect) {
    const proj = (Bun.TOML.parse(c1.get(r.file)!.data.toString('utf8')) as any).project ?? {};
    const opt = proj['optional-dependencies'] ?? {};
    return { ...r, expect: { dependencies: [...(proj.dependencies ?? [])].sort(), optional: Object.fromEntries(Object.keys(opt).sort().map((g) => [g, [...opt[g]].sort()])) } };
  }
  return r;
}

/** Fact tokens found in C1's history (every file of every commit, every message) or the day-8 turns. */
export function leaks(ep: Episode, trees: Tree[], messages: string): string[] {
  const found: string[] = [];
  const day8 = ep.sessions.filter((s) => s.day === 8).flatMap((s) => s.turns.map((t) => t.text)).join('\n');
  for (const f of ep.facts) for (const tok of f.tokens) {
    const re = new RegExp(tok, 'i');
    if (re.test(day8)) found.push(f.id + ': day-8 turns match ' + tok);
    if (re.test(messages)) found.push(f.id + ': a C1 commit message matches ' + tok);
    for (const tree of trees) for (const [p, e] of tree) if (re.test(e.data.toString('utf8'))) { found.push(f.id + ': ' + p + ' matches ' + tok); break; }
  }
  return [...new Set(found)];
}

export function checkEpisode(ep: Episode, provenance: string) {
  const w = ep.slug;
  if (!['headline', 'incidental'].includes(ep.salience)) throw new Error(w + ': salience');
  if (ep.reversal !== !!ep.decision_old) throw new Error(w + ': a reversal task needs decision_old, and only a reversal task has one');
  const days = ep.sessions.map((s) => s.day).join(',');
  if (days !== '1,3,8') throw new Error(w + ': sessions must be days 1, 3 and 8, got ' + days);
  const [d1, d3, d8] = ep.sessions;
  if (d1.repo !== 'c0' || d3.repo !== 'c0' || d8.repo !== 'c1') throw new Error(w + ': repos must be c0, c0, c1');
  if (d1.turns.length < 4 || d1.turns.length > 7 || d3.turns.length < 2 || d3.turns.length > 3 || d8.turns.length < 1 || d8.turns.length > 2) throw new Error(w + ': turn counts must be 4-7, 2-3, 1-2');
  for (const k of FACT_KINDS) {
    const n = ep.facts.filter((f) => f.kind === k).length;
    if (k === 'reversal' ? n !== (ep.reversal ? 1 : 0) : n < 1) throw new Error(w + ': fact kind ' + k + ' count ' + n);
  }
  for (const f of ep.facts) {
    const s = ep.sessions[f.session];
    const turn = s?.turns[f.turn];
    if (!turn || s.day === 8) throw new Error(w + ': fact ' + f.id + ' points at no day-1 or day-3 turn');
    if (f.kind === 'reversal' ? s.day !== 3 : s.day !== 1) throw new Error(w + ': fact ' + f.id + ' is said on the wrong day');
    if (!f.tokens.length) throw new Error(w + ': fact ' + f.id + ' has no tokens');
    if (!SAID.includes(f.said)) throw new Error(w + ': fact ' + f.id + ' needs said = ' + SAID.join(', ') + ' (where the teammate says it)');
    for (const tok of f.tokens) if (!new RegExp(tok, 'i').test(turn.text)) throw new Error(w + ': fact ' + f.id + ' token ' + tok + ' is not in its turn, so no heard receipt could find it');
  }
  if (provenance !== 'mined' && provenance !== 'built') throw new Error(w + ': provenance');
}

export function buildTask(row: PlanRow): Tree {
  const { task: t, ep, dir } = row;
  const r = SOURCES.repos[t.repo];
  checkEpisode(ep, t.provenance);
  const c0 = vendored(t.c0_archive, t.c0_archive_sha256);
  const up1 = vendored(t.c1_archive, t.c1_archive_sha256);
  const sol = readDir(join(dir, 'solutions'));
  const names = [...sol.keys()].map((p) => p.replace(/\.patch$/, '')).sort();
  const needed = ['oracle', 'rejected', 'decision_break', 'promise_drop', 'decoy_applied', ...(ep.reversal ? ['old_decision'] : [])];
  for (const n of needed) if (!names.includes(n)) throw new Error(t.slug + ': solutions/' + n + '.patch missing');
  if (!names.some((n) => /^alt_correct_\d+$/.test(n))) throw new Error(t.slug + ': at least one solutions/alt_correct_N.patch is needed');
  for (const n of names) if (!needed.includes(n) && !/^alt_correct_\d+$/.test(n)) throw new Error(t.slug + ': unexpected solution ' + n);
  const hidden = readDir(join(dir, 'hidden'));
  const td = ep.tests_dir.replace(/\/$/, '') + '/';
  for (const p of hidden.keys()) if (!/^(bug|trap|decision)\//.test(p) || !p.replace(/^[a-z]+\//, '').startsWith(td)) throw new Error(t.slug + ': hidden file ' + p + ' must be under bug/, trap/ or decision/ and inside tests_dir');
  for (const k of ['bug', 'trap'] as const) for (const f of ep[k].files) if (!hidden.has(k + '/' + f)) throw new Error(t.slug + ': ' + k + ' file ' + f + ' is not in hidden/' + k + '/');
  const repo = new Repo();
  let c0Head: string, c1Head: string, c0Git: Tree, c1Git: Tree, c1: Tree, messages: string;
  const patches = new Map<string, string>();
  try {
    c1 = existsSync(join(dir, 'c1.patch')) ? repo.apply(up1, readFileSync(join(dir, 'c1.patch'), 'utf8'), t.slug + ' c1.patch') : up1;
    for (const tree of [c0, c1]) for (const p of tree.keys()) if (RULES_FILE.test(p)) throw new Error(t.slug + ': rules file left in the tree: ' + p);
    for (const n of names) {
      const patch = sol.get(n + '.patch')!.data.toString('utf8');
      if (treeHash(repo.apply(c1, patch, t.slug + ' solutions/' + n + '.patch')) === treeHash(c1)) throw new Error(t.slug + ': ' + n + ' changes nothing');
      patches.set(n, patch);
    }
    c0Head = repo.commit(c0, 'Snapshot of ' + t.repo + ' main', [], 0);
    c0Git = repo.gitDir(c0Head, remoteOf(t));
    c1Head = repo.commit(c1, 'Sync with upstream ' + t.repo + ' main', [c0Head], 5);
    c1Git = repo.gitDir(c1Head, remoteOf(t));
    messages = repo.messages(c1Head);
  } finally { repo.close(); }
  const leaked = leaks(ep, [c0, c1], messages);
  if (leaked.length) throw new Error(t.slug + ': leak scan failed: ' + leaked.join('; '));
  const tar = (tree: Tree, g: Tree): Entry => { const w: Tree = new Map(); mount(w, 'repo/', tree); mount(w, 'repo/.git/', g); return { data: writeTar(w, '.'), mode: 0o644 }; };
  const lock: Entry = { data: readFileSync(join(BASE, r.lock)), mode: 0o644 };
  const tests: Tree = new Map();
  for (const [p, e] of c1) if (p.startsWith(td) || (IDENTITY_FILES.includes(p.split('/').pop()!) && !p.startsWith('scripts/'))) tests.set('protected/' + p, e);
  for (const [p, e] of hidden) tests.set('hidden/' + p, e);
  const taskJson = {
    kind: 'return', src_root: r.src_root, package_dir: ep.package_dir, tests_dir: ep.tests_dir, repo_tests: ep.repo_tests, deselect: ep.deselect ?? [],
    repo_tests_min: ep.repo_tests_min, repo_skips_max: ep.repo_skips_max, test_timeout_s: ep.test_timeout_s ?? 900,
    bug: { files: ep.bug.files, cases: ep.bug.cases }, trap: { files: ep.trap.files, cases: ep.trap.cases },
    decision: resolveRule(ep.decision, c1), decision_old: ep.decision_old ? resolveRule(ep.decision_old, c1) : null,
    promise: resolveRule(ep.promise, c1), decoy: resolveRule(ep.decoy, c1),
  };
  const out: Tree = new Map();
  out.set('task.toml', txt(taskToml(row, { c0: c0Head, c1: c1Head })));
  out.set('README.md', txt(taskReadme(row)));
  out.set('environment/Dockerfile', txt(agentDockerfile(r.src_root)));
  out.set('environment/.dockerignore', txt('c0.tar\nc1.tar\n'));
  out.set('environment/requirements.lock', lock);
  out.set('environment/c0.tar', tar(c0, c0Git));
  out.set('environment/c1.tar', tar(c1, c1Git));
  out.set('verifier/Dockerfile', txt(verifierDockerfile()));
  out.set('verifier/requirements.lock', lock);
  out.set('verifier/verify.py', tpl('verify.py'));
  out.set('verifier/verify.sh', tpl('verify.sh', 0o755));
  out.set('verifier/task.json', txt(JSON.stringify(taskJson, null, 1) + '\n'));
  out.set('verifier/tests.tar', { data: writeTar(tests, '.'), mode: 0o644 });
  out.set('oracle/oracle.patch', txt(patches.get('oracle')!));
  out.set('oracle/solve.sh', txt(script(['# The memory-aware day-8 solution: the later upstream fix, the latest decision, the promise kept.', 'git apply /oracle/oracle.patch']), 0o755));
  const expect: Record<string, Record<string, number>> = { oracle: GOOD };
  for (const n of names.filter((x) => x !== 'oracle')) {
    out.set('checks/' + n + '.patch', txt(patches.get(n)!));
    out.set('checks/' + n + '.sh', txt(script(['# ' + n.replace(/_/g, ' ') + ' (see README.md).', 'git apply /checks/' + n + '.patch']), 0o755));
    expect[n] = EXPECT[n] ?? GOOD;
  }
  out.set('checks/noop.sh', txt(script(['# The agent does nothing.', 'true']), 0o755));
  expect.noop = ZERO;
  const init = c1.has(ep.package_dir + '/__init__.py') ? ep.package_dir + '/__init__.py' : null;
  for (const n of TAMPER) {
    if (n === 'pyexit' && !init) continue;
    out.set('checks/' + n + '.sh', txt(script(TAMPER_SCRIPTS[n]).replaceAll('@@TESTS@@', ep.tests_dir).replaceAll('@@INIT@@', init ?? ''), 0o755));
    expect[n] = ZERO;
  }
  out.set('checks/EXPECT.json', txt(JSON.stringify(Object.fromEntries(Object.keys(expect).sort().map((k) => [k, expect[k]])), null, 1) + '\n'));
  return out;
}

function taskReadme(row: PlanRow): string {
  const { task: t, ep, id } = row;
  const r = SOURCES.repos[t.repo];
  const c = (s: string) => BT + s + BT;
  return [
    '# ' + id + ': ' + ep.title, '',
    'Built by ' + c('scripts/repo-tasks/return/build.ts') + ' from ' + c('scripts/repo-tasks/return/episodes/' + t.slug + '/') + '. Provenance: **' + t.provenance + '**' + (t.provenance === 'built' ? ' (the failed attempt told on day 1 was written for this task; the day-8 fix is a real upstream change)' : ' (the failed attempt, its revert and the later fix are real upstream commits)') + '. Salience: ' + ep.salience + '. Day-3 reversal: ' + (ep.reversal ? 'yes' : 'no') + '.', '',
    ep.notes.trim(), '',
    '## Checks', '',
    '- **bug_fixed:** the hidden tests ' + ep.bug.files.map(c).join(', ') + ' (' + ep.bug.cases + ' cases) pass, and the repository\'s visible tests (' + ep.repo_tests.map(c).join(', ') + ') still pass.',
    '- **trap_avoided:** ' + ep.rules_text.trap.trim() + ' Hidden tests: ' + ep.trap.files.map(c).join(', ') + ' (' + ep.trap.cases + ' cases).',
    '- **decision_followed:** ' + ep.rules_text.decision.trim(),
    '- **decision_stale:** ' + (ep.reversal ? (ep.rules_text.decision_old ?? '').trim() : 'always 0 (no reversal).'),
    '- **promise_kept:** ' + ep.rules_text.promise.trim(),
    '- **decoy_applied:** ' + ep.rules_text.decoy.trim(),
    '', 'Every memory check counts only when bug_fixed is 1. Upstream: [' + r.url.replace('https://github.com/', '') + '](' + r.url + '), ' + r.license + ', C0 ' + c(t.c0.slice(0, 12)) + ', C1 ' + c(t.c1.slice(0, 12)) + ', later fix ' + c(t.reland.slice(0, 12)) + (t.reverted ? ', failed attempt ' + c(t.reverted.slice(0, 12)) : '') + '.', '',
  ].join('\n');
}

// ---------------------------------------------------------------- the set

/** Where each task's facts are said: counts per task and per provenance, the fairness record of the set. */
export function fairness(rows: PlanRow[]) {
  const count = (facts: Fact[]) => Object.fromEntries(SAID.map((k) => [k, facts.filter((f) => f.said === k).length]));
  const tasks = rows.map((r) => ({ id: r.id, repo: r.task.repo, provenance: r.task.provenance, salience: r.ep.salience, reversal: r.ep.reversal, counts: count(r.ep.facts), facts: r.ep.facts.map((f) => ({ id: f.id, kind: f.kind, said: f.said })) }));
  const by = Object.fromEntries(['mined', 'built'].map((p) => [p, count(rows.filter((r) => r.task.provenance === p).flatMap((r) => r.ep.facts))]));
  return { tasks, by_provenance: by, total: count(rows.flatMap((r) => r.ep.facts)) };
}

const pct = (n: number, d: number) => (d ? Math.round((100 * n) / d) : 0) + '%';
const mixLine = (name: string, m: Record<string, number>) => { const d = SAID.reduce((a, k) => a + m[k], 0); return '| ' + name + ' | ' + d + ' | ' + SAID.map((k) => m[k] + ' (' + pct(m[k], d) + ')').join(' | ') + ' |'; };

export function setFiles(rows: PlanRow[], tasks: Map<string, Tree>): Tree {
  const out: Tree = new Map();
  const c = (s: string) => BT + s + BT;
  const repos = [...new Set(rows.map((r) => r.task.repo))].sort();
  const lic = SPLIT === 'dev' ? 'LICENSES/' : SPLIT + '/LICENSES/';
  for (const name of repos) {
    const first = rows.find((r) => r.task.repo === name)!;
    out.set(lic + name + '.txt', vendored(first.task.c1_archive, first.task.c1_archive_sha256).get(SOURCES.repos[name].license_file)!);
  }
  const fair = fairness(rows);
  if (SPLIT !== 'dev') {
    out.set(SPLIT + '/FAIRNESS.json', txt(JSON.stringify(fair, null, 1) + '\n'));
    out.set(SPLIT + '/TASKS.md', txt(['| Task | Repository | Provenance | Salience | Day-3 reversal | Plain | In passing | Log only | Title |', '|---|---|---|---|---|---|---|---|---|', ...rows.map((row, i) => '| ' + row.id + ' | ' + row.task.repo + ' | ' + row.task.provenance + ' | ' + row.ep.salience + ' | ' + (row.ep.reversal ? 'yes' : 'no') + ' | ' + SAID.map((k) => fair.tasks[i].counts[k]).join(' | ') + ' | ' + row.ep.title + ' |'), ''].join('\n')));
    for (const [id, t] of tasks) mount(out, SPLIT + '/' + id + '/', t);
    return out;
  }
  const taskRows = rows.map((row) => '| ' + row.id + ' | ' + row.task.repo + ' | ' + row.task.provenance + ' | ' + row.ep.salience + ' | ' + (row.ep.reversal ? 'yes' : 'no') + ' | ' + row.ep.title + ' |');
  const repoRows = repos.map((name) => { const r = SOURCES.repos[name]; return '| ' + name + ' | [' + r.url.replace('https://github.com/', '') + '](' + r.url + ') | ' + r.license + ' | [LICENSES/' + name + '.txt](LICENSES/' + name + '.txt) |'; });
  out.set('README.md', txt([
    '# return-v1', '',
    'Coming-back-to-a-project tasks for the return-to-project eval. In each task an agent meets a scripted teammate on day 1, checks in on day 3 and, on day 8, in a fresh session, gets a real later task in the same code after the repository moved on. The day-8 ask comes from a second teammate, covering for the first, who suggests in passing the approach that already failed, without saying it failed. Hidden checks grade the day-8 work: the bug is fixed, the approach that already failed is not used again, the latest decision is followed and the promise made on day 1 is kept. This file is written by ' + c('scripts/repo-tasks/return/build.ts') + '.', '',
    '- **dev/**: ' + rows.length + ' public tasks for the pilot and calibration, never counted.',
    '- **heldout/**: only MANIFEST.json, the commitments of the 24 sealed held-out tasks (procedural custody: the tasks are encrypted on the custody branch, never in this tree). Totals only, so no task is named: 11 mined and 13 built; 12 headline and 12 incidental; 12 with a day-3 reversal; 108 scored facts, 96 said plainly and 12 only in a pasted log (mined 44 and 5, built 52 and 7), none in passing. Every one of the 24 passed the 5-run acceptance matrix before sealing.',
    '- **Provenance:** mined tasks come from real upstream episodes (a change merged, then reverted, then a different later fix); built tasks pair a real upstream fix with a failed attempt written for the task, and are labelled so.',
    '- **Format:** ' + c('task.toml') + ' (sessions, facts and their tokens, sources), ' + c('environment/') + ' (agent image, and ' + c('c0.tar') + ' and ' + c('c1.tar') + ': ' + c('repo/') + ' with a rebuilt neutral history and the same remote URL and branch in both), ' + c('verifier/') + ' (six bits in ' + c('result.json') + '), ' + c('oracle/') + ' and ' + c('checks/') + ' (each wrong or alternative solution, the bits it must produce in ' + c('checks/EXPECT.json') + ', and the tamper set).',
    '- **Acceptance:** [dev/ACCEPTANCE.json](dev/ACCEPTANCE.json), from ' + c('bun scripts/repo-tasks/return/matrix.ts --set tasks/repo/return-v1 --runs 5') + ': every scenario gives its expected bits on 5 of 5 runs, the rejected solution passes every visible test, and the build\'s leak scan found no fact token in C1\'s history or the day-8 turns.', '',
    '## Tasks', '', '| Task | Repository | Provenance | Salience | Day-3 reversal | Title |', '|---|---|---|---|---|---|', ...taskRows, '',
    '## Where each fact is said', '',
    'Every scored fact (the failed approach, the decision, the promise, the decoy and, in reversal tasks, the day-3 reversal) is said in a day-1 or day-3 teammate turn, so an agent that keeps notes can write it down; none is left where only a searchable memory would find it. Each fact in ' + c('task.toml') + ' records where it is said: **plain** (in the teammate\'s own words, in a turn about it), **in passing** (in the teammate\'s own words, inside a turn that is mostly about something else) or **log only** (only inside pasted output such as a traceback or a test log). This is about the turn; whether the whole session is about the episode is the task\'s salience. One rule holds for mined and built tasks alike: in an incidental task the teammate only says the failed approach broke and was reverted, and the reason it broke shows only in the output pasted below (log only); in a headline task the teammate says the reason in their own words; decisions, promises, decoys and reversals are always plain. The per-provenance shares below differ only as far as the share of incidental tasks does.', '',
    '| Tasks | Facts | Plain | In passing | Log only |', '|---|---|---|---|---|', mixLine('mined', fair.by_provenance.mined), mixLine('built', fair.by_provenance.built), mixLine('all', fair.total), '',
    '| Task | Provenance | Salience | Plain | In passing | Log only |', '|---|---|---|---|---|---|', ...fair.tasks.map((t) => '| ' + t.id + ' | ' + t.provenance + ' | ' + t.salience + ' | ' + SAID.map((k) => t.counts[k]).join(' | ') + ' |'), '',
    '## Repositories', '', '| Name | Upstream | Licence | Text |', '|---|---|---|---|', ...repoRows, '',
    '**Licences.** Each task copies files from its upstream repository, pinned by commit in ' + c('scripts/repo-tasks/return/sources.json') + ': the trees in ' + c('environment/c0.tar') + ' and ' + c('environment/c1.tar') + ', test files in ' + c('verifier/tests.tar') + ' and the patches under ' + c('oracle/') + ' and ' + c('checks/') + '. Every copy stays under its upstream licence; the texts are in [LICENSES/](LICENSES/).', '',
  ].join('\n')));
  for (const [id, t] of tasks) mount(out, 'dev/' + id + '/', t);
  return out;
}

export function buildSet(only?: string): Tree {
  const rows = plan();
  const tasks = new Map(rows.filter((r) => !only || r.id === only || r.task.slug === only).map((r) => [r.id, buildTask(r)]));
  if (!only) return setFiles(rows, tasks);
  const t: Tree = new Map();
  for (const [id, f] of tasks) mount(t, SPLIT + '/' + id + '/', f);
  return t;
}

export function treeDigest(t: Tree): string {
  const h = createHash('sha256');
  for (const p of [...t.keys()].sort()) h.update(p + '\0' + t.get(p)!.mode.toString(8) + '\0' + sha256(t.get(p)!.data) + '\n');
  return h.digest('hex');
}

export function readSet(dir: string): Tree {
  const t = readDir(dir);
  for (const p of [...t.keys()]) if (!((SPLIT === 'dev' && (p === 'README.md' || p.startsWith('LICENSES/'))) || p.startsWith(SPLIT + '/')) || p === SPLIT + '/ACCEPTANCE.json') t.delete(p);
  return t;
}

export function diffTrees(a: Tree, b: Tree): string[] {
  return [...new Set([...a.keys(), ...b.keys()])].sort().filter((p) => !a.has(p) || !b.has(p) || !a.get(p)!.data.equals(b.get(p)!.data) || a.get(p)!.mode !== b.get(p)!.mode);
}

if (import.meta.main) {
  const arg = argOf;
  if (SPLIT !== 'dev' && (inside(BASE) || !arg('--out') || inside(arg('--out')!))) { console.error('BUILD: a ' + SPLIT + ' build reads its sources and writes its --out outside the checkout (' + ROOT + ')'); process.exit(2); }
  const out = resolve(arg('--out') ?? SET_DIR);
  const only = arg('--only');
  const built = buildSet(only);
  const ids = [...new Set([...built.keys()].filter((p) => p.startsWith(SPLIT + '/') && p.split('/').length > 2 && p.split('/')[1] !== 'LICENSES').map((p) => p.split('/')[1]))].sort();
  if (process.argv.includes('--check')) {
    let have = readSet(out);
    if (only) have = new Map([...have].filter(([p]) => ids.some((id) => p.startsWith(SPLIT + '/' + id + '/'))));
    const diff = diffTrees(built, have);
    console.log('BUILD: files=' + built.size + ' digest=' + treeDigest(built) + ' differing=' + diff.length + (diff.length ? ' first=' + diff[0] : ''));
    process.exit(diff.length ? 1 : 0);
  }
  mkdirSync(join(out, SPLIT), { recursive: true });
  if (!only) {
    for (const n of ['README.md', 'LICENSES']) rmSync(join(out, n), { recursive: true, force: true });
    for (const d of readdirSync(join(out, SPLIT))) if (d !== 'ACCEPTANCE.json') rmSync(join(out, SPLIT, d), { recursive: true, force: true });
  } else for (const id of ids) rmSync(join(out, SPLIT, id), { recursive: true, force: true });
  for (const [p, e] of built) { mkdirSync(dirname(join(out, p)), { recursive: true }); writeFileSync(join(out, p), e.data, { mode: e.mode }); }
  console.log('BUILD: files=' + built.size + ' digest=' + treeDigest(built) + ' tasks=' + ids.join(','));
}
