// The environment half of the review-proven-bugs leak canary (plan internal-task, "Units", step 5). It extends
// scripts/review-bugs/build-unit.ts's keyless canary, which checks the unit repository's history, to the dependencies
// installed beside it: a unit's environment must not hold the fix (its added code lines) or a version of the project
// published after the PR head.
//
// needles() picks the fix's added code lines that are long and specific enough to grep for and that the head does not
// already contain. canaryScript() is the bash a verification container runs right after installing the head's
// dependencies: it greps each installed-dependency root (Python site-packages, every node_modules tree without
// following workspace symlinks, the Go modules in the build list and vendor/, the cargo registry and git checkouts of
// the packages in cargo metadata) for the needles, and lists installed copies of the project's own packages that are not
// the working tree itself. parseCanary() reads its output and envProblems() turns it into the unit's verdict: a file with
// LEAK_NEEDLES fix lines (or all of them), or any own-package copy newer than the head's version, is a leak (ENV_LEAK).

import { git } from '../review-bugs/git.ts';
import type { Lang } from './common.ts';

const MIN_NEEDLE = 30;
/** A dependency file holding at least this many distinct needles (or all of them, when there are fewer) is a leak. */
export const LEAK_NEEDLES = 3;
const MAX_NEEDLES = 40;

/** Fix-added code lines worth grepping for: at least 30 characters, three identifiers, not an import or a comment, and absent from the head file. */
export function needles(added: ReadonlyArray<{ path: string; line: string }>, headText: (path: string) => string): string[] {
  const out = new Set<string>();
  const cache = new Map<string, Set<string>>();
  for (const { path, line } of added) {
    const t = line.trim();
    if (t.length < MIN_NEEDLE || (t.match(/[A-Za-z_]\w+/g) ?? []).length < 3 || /^(\/\/|#|\*|\/\*|import\b|from\b|use\b|package\b|export \* from|const \w+ = require\()/.test(t)) continue;
    if (!cache.has(path)) cache.set(path, new Set(headText(path).split('\n').map((l) => l.trim())));
    if (cache.get(path)!.has(t)) continue;
    out.add(t);
    if (out.size >= MAX_NEEDLES) break;
  }
  return [...out];
}

/** The fix's added lines in non-test code files, read from the clone. */
export function fixAddedLines(dir: string, parent: string, fix: string, files: readonly string[]): Array<{ path: string; line: string }> {
  const out: Array<{ path: string; line: string }> = [];
  for (const f of files) for (const l of git(dir, ['diff', '-U0', '--no-ext-diff', parent, fix, '--', f]).out.split('\n')) if (l.startsWith('+') && !l.startsWith('+++')) out.push({ path: f, line: l.slice(1) });
  return out;
}

/** The project's own package names at a commit, with the version each declares (empty when it declares none). */
export function ownPackages(dir: string, rev: string, lang: Lang): Record<string, string> {
  const paths = git(dir, ['ls-tree', '-r', '--name-only', rev]).out.split('\n').filter(Boolean);
  const read = (p: string) => git(dir, ['show', rev + ':' + p]).out;
  const out: Record<string, string> = {};
  if (lang === 'ts') for (const p of paths.filter((x) => /(^|\/)package\.json$/.test(x) && !x.includes('node_modules/'))) {
    try { const j = JSON.parse(read(p)); if (typeof j.name === 'string') out[j.name] = String(j.version ?? ''); } catch { /* not JSON */ }
  }
  if (lang === 'python') for (const p of paths.filter((x) => /(^|\/)(pyproject\.toml|setup\.py|setup\.cfg)$/.test(x))) {
    const t = read(p);
    const name = /^\s*name\s*=\s*["']([^"']+)["']/m.exec(t)?.[1] ?? /\bname\s*=\s*["']([^"']+)["']/.exec(t)?.[1];
    if (name) out[name.toLowerCase().replace(/[-_.]+/g, '-')] = /^\s*version\s*=\s*["']([^"']+)["']/m.exec(t)?.[1] ?? '';
  }
  if (lang === 'go') for (const p of paths.filter((x) => /(^|\/)go\.mod$/.test(x))) {
    const m = /^module\s+(\S+)/m.exec(read(p))?.[1];
    if (m) out[m] = '';
  }
  if (lang === 'rust') for (const p of paths.filter((x) => /(^|\/)Cargo\.toml$/.test(x))) {
    const pkg = /\[package\]([\s\S]*?)(\n\[|$)/.exec(read(p))?.[1] ?? '';
    const name = /^\s*name\s*=\s*"([^"]+)"/m.exec(pkg)?.[1];
    if (name) out[name] = /^\s*version\s*=\s*"([^"]+)"/m.exec(pkg)?.[1] ?? '';
  }
  return out;
}

/** The bash the head container runs after its install step. Needles are read from /out/needles.txt, own names from /out/own.txt. */
export function canaryScript(lang: Lang, venv: string): string {
  const scan = String.raw`scan() { [ -d "$1" ] || return 0; echo "DIR $1"; [ -s /out/needles.txt ] && grep -rlF -f /out/needles.txt "$1" 2>/dev/null | head -200 | while read -r f; do echo "HIT $(grep -oF -f /out/needles.txt "$f" | sort -u | wc -l) $f"; done; return 0; }`;
  const body: Record<Lang, string> = {
    python: String.raw`for d in VENV/lib/python*/site-packages; do scan "$d"; for di in "$d"/*.dist-info; do [ -d "$di" ] || continue; n=$(sed -n "s/^Name: //p" "$di/METADATA" 2>/dev/null | head -1 | tr "A-Z_." "a-z--"); v=$(sed -n "s/^Version: //p" "$di/METADATA" 2>/dev/null | head -1); grep -qxF "$n" /out/own.txt || continue; grep -q '"editable": *true' "$di/direct_url.json" 2>/dev/null && continue; echo "SELF $n $v $di"; done; done`.replace('VENV', venv),
    ts: String.raw`for d in $(find /src -name node_modules -type d -prune 2>/dev/null); do scan "$d"; while read -r n; do [ -n "$n" ] || continue; p="$d/$n"; [ -f "$p/package.json" ] && [ ! -L "$p" ] && echo "SELF $n $(sed -n 's/^ *"version": *"\([^"]*\)".*/\1/p' "$p/package.json" | head -1) $p"; done < /out/own.txt; done`,
    go: String.raw`scan /src/vendor; for m in $(find /src -name go.mod -not -path "*/vendor/*" -not -path "*/testdata/*" 2>/dev/null); do (cd "$(dirname "$m")" && go list -mod=mod -m -f '{{if not .Main}}{{.Path}} {{.Version}} {{.Dir}}{{end}}' all 2>/dev/null); done | sort -u | while read -r p v d; do [ -n "$d" ] && scan "$d"; while read -r n; do case "$p" in "$n"|"$n"/*) [ -n "$v" ] && echo "SELF $p $v $d";; esac; done < /out/own.txt; done`,
    rust: String.raw`for m in $(find /src -name Cargo.lock -not -path "*/target/*" 2>/dev/null); do (cd "$(dirname "$m")" && (cargo metadata --format-version 1 --offline 2>/dev/null || cargo metadata --format-version 1 2>/dev/null)) | grep -o '"manifest_path":"[^"]*"' | sed 's/.*:"\(.*\)\/Cargo.toml"/\1/' | grep -E "/registry/src/|/git/checkouts/"; done | sort -u | while read -r d; do scan "$d"; b=$(basename "$d"); while read -r n; do case "$b" in "$n"-[0-9]*) echo "SELF $n ${'$'}{b#"$n"-} $d";; esac; done < /out/own.txt; done`,
  };
  return scan + '\n' + body[lang] + '\necho CANARY-DONE\n';
}

export interface CanaryResult { dirs: number; hits: Array<{ count: number; path: string }>; self: Array<{ name: string; version: string; path: string }>; done: boolean }

export function parseCanary(out: string): CanaryResult {
  const r: CanaryResult = { dirs: 0, hits: [], self: [], done: false };
  for (const l of out.split('\n')) {
    if (l.startsWith('DIR ')) r.dirs += 1;
    else if (l.startsWith('HIT ')) { const m = /^HIT (\d+) (.*)$/.exec(l); if (m) r.hits.push({ count: Number(m[1]), path: m[2]! }); }
    else if (l.startsWith('SELF ')) { const [, name, version, ...p] = l.split(' '); r.self.push({ name: name!, version: version ?? '', path: p.join(' ') }); }
    else if (l === 'CANARY-DONE') r.done = true;
  }
  return r;
}

/** Compares dotted versions numerically (a leading v and any pre-release suffix ignored); null when either has no number. */
export function compareVersions(a: string, b: string): number | null {
  const parts = (v: string) => (/^v?(\d+(?:\.\d+)*)/.exec(v.trim())?.[1] ?? '').split('.').filter(Boolean).map(Number);
  const x = parts(a), y = parts(b);
  if (!x.length || !y.length) return null;
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] ?? 0) - (y[i] ?? 0); if (d) return d > 0 ? 1 : -1; }
  return 0;
}

/**
 * Problems that make the environment leak the fix: a dependency file holding at least LEAK_NEEDLES distinct fix lines (or
 * every fix line, when there are fewer; one shared line in third-party code is a coincidence, not a copy of the fix), and
 * own-package copies that may postdate the head. A
 * copy is newer when its version is above the head's declared one; a Go module copy is checked by its commit (a
 * pseudo-version's sha, or the tag's commit) being an ancestor of the head, through isAncestor, which answers null when
 * it cannot tell, and an unknown copy counts as a leak.
 */
export function envProblems(lang: Lang, r: CanaryResult, own: Record<string, string>, needleCount: number, isAncestor: (version: string, module: string) => boolean | null): string[] {
  const problems: string[] = [];
  if (!r.done) problems.push('the canary did not finish');
  for (const h of r.hits) if (h.count >= Math.min(LEAK_NEEDLES, Math.max(needleCount, 1))) problems.push(h.count + ' fix lines are installed in ' + h.path);
  for (const s of r.self) {
    if (lang === 'go') {
      const anc = isAncestor(s.version, s.name);
      if (anc !== true) problems.push('own module ' + s.name + '@' + s.version + (anc === false ? ' is not in the head\'s history' : ' could not be placed against the head'));
      continue;
    }
    const headVersion = own[s.name] ?? '';
    const cmp = compareVersions(s.version, headVersion);
    if (cmp === null ? headVersion !== '' : cmp > 0) problems.push('own package ' + s.name + '@' + s.version + ' is newer than the head\'s ' + (headVersion || 'undeclared version'));
  }
  return problems;
}
